use std::fs;
use std::path::Path;

use tauri::AppHandle;

use crate::utils::logging::console_log;
use crate::utils::paths::{resolve_storage_root, OWNED_STORAGE_DIRS};

pub(super) fn rebase_owned_path(raw: &str, new_root: &Path) -> String {
    let slashed = raw.replace('\\', "/");
    let lower = slashed.to_lowercase();
    for dir in OWNED_STORAGE_DIRS {
        let with_child = format!("/{dir}/");
        if let Some(at) = lower.rfind(&with_child) {
            return new_root
                .join(&slashed[at + 1..])
                .to_string_lossy()
                .to_string();
        }
        let whole_dir = format!("/{dir}");
        if lower.ends_with(&whole_dir) {
            return new_root.join(dir).to_string_lossy().to_string();
        }
    }
    raw.to_string()
}

pub(super) fn rebase_manifest_value(value: &mut serde_json::Value, new_root: &Path) {
    match value {
        serde_json::Value::String(path) => *path = rebase_owned_path(path, new_root),
        serde_json::Value::Array(items) => {
            for item in items {
                rebase_manifest_value(item, new_root);
            }
        }
        serde_json::Value::Object(map) => {
            for item in map.values_mut() {
                rebase_manifest_value(item, new_root);
            }
        }
        _ => {}
    }
}

pub(super) fn rebase_manifest_file(path: &Path, new_root: &Path) -> Result<bool, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let Ok(mut manifest) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Ok(false);
    };
    let original = manifest.clone();
    rebase_manifest_value(&mut manifest, new_root);
    if manifest == original {
        return Ok(false);
    }
    let serialized = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, serialized).map_err(|e| e.to_string())?;
    fs::rename(&temp, path).map_err(|e| e.to_string())?;
    Ok(true)
}

pub(super) fn rebase_storage_manifests_sync(storage_root: &Path) -> Result<usize, String> {
    let episodes = storage_root.join("episodes_storage");
    let Ok(entries) = fs::read_dir(episodes) else {
        return Ok(0);
    };
    let mut changed = 0;
    for entry in entries.flatten() {
        for name in ["manifest.json", "sync_preview.json"] {
            let manifest = entry.path().join(name);
            if manifest.is_file() {
                match rebase_manifest_file(&manifest, storage_root) {
                    Ok(true) => changed += 1,
                    Ok(false) => {}
                    Err(err) => console_log(
                        "SETTINGS|rebase",
                        &format!("could not repair {}: {err}", manifest.display()),
                    ),
                }
            }
        }
    }
    Ok(changed)
}

pub(super) fn rebase_path_from_root(raw: &str, old_root: &Path, new_root: &Path) -> String {
    let slashed = raw.replace('\\', "/");
    let old_slashed = old_root.to_string_lossy().replace('\\', "/");
    let old_trimmed = old_slashed.trim_end_matches('/');
    let normalize = |path: &str| {
        let value = path.replace('\\', "/");
        let value = value.trim_end_matches('/').to_string();
        if cfg!(windows) || cfg!(target_os = "macos") {
            value.to_lowercase()
        } else {
            value
        }
    };
    if normalize(&slashed) == normalize(old_trimmed) {
        return new_root.to_string_lossy().to_string();
    }
    let prefix = format!("{old_trimmed}/");
    if normalize(&slashed).starts_with(&normalize(&prefix)) {
        return new_root
            .join(&slashed[prefix.len()..])
            .to_string_lossy()
            .to_string();
    }
    raw.to_string()
}

fn scene_scout_table_exists(conn: &rusqlite::Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

pub(super) fn rebase_scene_scout_database(
    path: &Path,
    old_root: &Path,
    new_root: &Path,
) -> Result<bool, String> {
    let mut conn = rusqlite::Connection::open(path).map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut changed = false;
    for (table, id_column, path_column) in [
        ("processed_videos", "id", "filepath"),
        ("media_roots", "rowid", "root_path"),
        ("image_embeddings", "rowid", "filepath"),
        ("index_queue", "id", "path"),
    ] {
        if !scene_scout_table_exists(&tx, table) {
            continue;
        }
        let mut updates = Vec::new();
        {
            let mut stmt = tx
                .prepare(&format!("SELECT {id_column}, {path_column} FROM {table}"))
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| {
                    let id: i64 = row.get(0)?;
                    let path: String = row.get(1)?;
                    Ok((id, path))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (id, old_path) = row.map_err(|e| e.to_string())?;
                let mut new_path = rebase_path_from_root(&old_path, old_root, new_root);
                if table == "media_roots" && new_path != old_path {
                    new_path = new_path.replace('\\', "/");
                }
                if new_path != old_path {
                    updates.push((id, new_path));
                }
            }
        }
        for (id, new_path) in updates {
            if table == "media_roots" {
                let updated = tx
                    .execute(
                        "UPDATE OR IGNORE media_roots SET root_path = ?1 WHERE rowid = ?2",
                        rusqlite::params![new_path, id],
                    )
                    .map_err(|e| format!("Failed to rebase {} in {}: {e}", path.display(), table))?;
                if updated == 0 {
                    tx.execute("DELETE FROM media_roots WHERE rowid = ?1", rusqlite::params![id])
                        .map_err(|e| format!("Failed to deduplicate {} in {}: {e}", path.display(), table))?;
                }
            } else {
                tx.execute(
                    &format!("UPDATE {table} SET {path_column} = ?1 WHERE {id_column} = ?2"),
                    rusqlite::params![new_path, id],
                )
                .map_err(|e| format!("Failed to rebase {} in {}: {e}", path.display(), table))?;
            }
            changed = true;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(changed)
}

pub(super) fn rebase_scene_scout_databases(
    staged_root: &Path,
    old_root: &Path,
    new_root: &Path,
) -> Result<usize, String> {
    let directory = staged_root.join("amverge-scene-scout");
    let Ok(entries) = fs::read_dir(directory) else {
        return Ok(0);
    };
    let mut changed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let supported = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| matches!(ext.to_lowercase().as_str(), "scoutdb" | "db" | "scdb" | "sqlite" | "sqlite3"))
            .unwrap_or(false);
        if supported && rebase_scene_scout_database(&path, old_root, new_root)? {
            changed += 1;
        }
    }
    Ok(changed)
}

#[tauri::command]
pub async fn rebase_storage_manifests(
    app: AppHandle,
    custom_episodes_path: Option<String>,
) -> Result<usize, String> {
    let root = resolve_storage_root(&app, custom_episodes_path.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || rebase_storage_manifests_sync(&root))
        .await
        .map_err(|e| format!("Manifest path repair failed: {e}"))?
}

