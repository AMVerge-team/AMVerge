//! Direct `rusqlite` queue storage and single-pass recursive video discovery for Scene Scout v4 databases.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::iter::Peekable;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::str::Chars;
use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::AppHandle;

use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::process::{apply_no_window, output_bound};

use super::cli::scout_root;
use super::db_read::{cross_os_file_name, resolve_db_path, strip_verbatim_prefix};
use super::types::{ScoutEnqueueResult, ScoutQueueItem};

const MAX_SCAN_DEPTH: usize = 16;
const PRECUT_MAX_BYTES: u64 = 100 * 1024 * 1024;
const PRECUT_MAX_DURATION_SECS: f64 = 12.0;
const PRECUT_MAX_KEYFRAMES: usize = 2;
const PRECUT_PROBE_CONCURRENCY: usize = 8;

/// Shared supported extensions matching Scene Scout standalone and AMVerge.
const QUEUE_VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "avi", "mov", "mkv", "flv", "wmv", "webm", "ts", "m2ts", "mts", "mpg", "mpeg", "vob",
    "m4v", "f4v", "3gp", "ogv", "mxf",
];

const ADDITIVE_COLUMNS: &[(&str, &str)] = &[
    ("status", "TEXT NOT NULL DEFAULT 'pending'"),
    ("detector", "TEXT"),
    ("position", "INTEGER NOT NULL DEFAULT 0"),
    ("source_folder", "TEXT"),
    ("error", "TEXT"),
    ("force_reprocess", "BOOLEAN NOT NULL DEFAULT 0"),
];

fn is_supported_video(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| QUEUE_VIDEO_EXTENSIONS.iter().any(|v| v.eq_ignore_ascii_case(ext)))
}

fn take_number(chars: &mut Peekable<Chars>) -> u128 {
    let mut n: u128 = 0;
    while let Some(d) = chars.peek().and_then(|c| c.to_digit(10)) {
        n = n.saturating_mul(10).saturating_add(d as u128);
        chars.next();
    }
    n
}

fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (a.peek().copied(), b.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let ord = take_number(&mut a).cmp(&take_number(&mut b));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                let ord = x.cmp(&y);
                if ord != Ordering::Equal {
                    return ord;
                }
                a.next();
                b.next();
            }
        }
    }
}

fn normalize_path_str(raw: &str) -> String {
    let p = Path::new(raw);
    let canon = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    strip_verbatim_prefix(canon)
}

/// Canonical deduplication key: preserves case sensitivity on Linux while normalizing case and
/// slashes consistently on Windows and macOS across `completed_paths`, `index_queue`, and scans.
fn path_dedupe_key(raw: &str) -> String {
    let norm = normalize_path_str(raw);
    if cfg!(any(windows, target_os = "macos")) {
        norm_slash_path(&norm).to_lowercase()
    } else {
        norm_slash_path(&norm)
    }
}

fn normalize_detector(raw: Option<&str>) -> Option<String> {
    let val = raw?.trim().to_ascii_lowercase();
    match val.as_str() {
        "transnetv2" | "transnetv2_gpu" | "accurate" | "ai" => Some("transnetv2".to_string()),
        "keyframe" | "keyframe_detection" | "fast" => Some("keyframe".to_string()),
        "single_scene" | "skip" | "skip_detection" => Some("single_scene".to_string()),
        "reuse_scenes" | "reuse_cuts" | "reuse" | "existing_cuts" => {
            Some("reuse_scenes".to_string())
        }
        _ => None,
    }
}

fn file_display_name(path: &str) -> String {
    cross_os_file_name(path)
}

fn norm_slash_path(raw: &str) -> String {
    let mut s = raw.replace('\\', "/").trim().to_string();
    while s.contains("//") && !s.starts_with("//") {
        s = s.replace("//", "/");
    }
    if s.len() > 1 {
        s = s.trim_end_matches('/').to_string();
    }
    s
}

fn record_media_root(conn: &Connection, folder_path: &str) {
    let has_table: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='media_roots'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if !has_table {
        return;
    }
    let norm = norm_slash_path(folder_path);
    let parts: Vec<&str> = norm.split('/').filter(|p| !p.is_empty()).collect();
    // skip bare filesystem roots (`/` or Windows `C:`), while permitting top-level Unix folders like `/Anime`
    if parts.is_empty() || (parts.len() == 1 && parts[0].ends_with(':')) {
        return;
    }
    let _ = conn.execute(
        "INSERT OR IGNORE INTO media_roots (root_path, added_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))",
        params![norm],
    );
}

fn open_rw(path: &Path) -> Result<Connection, String> {
    if !path.is_file() {
        return Err(format!("Database file not found: {}", path.display()));
    }
    let conn = Connection::open(path).map_err(|e| format!("Failed to open database: {e}"))?;
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|e| format!("Failed to configure busy_timeout: {e}"))?;
    // Verify schema version BEFORE enabling WAL or mutating tables so legacy v1-v3 DBs stay untouched until upgraded.
    let uv: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| format!("Failed reading database schema version: {e}"))?;
    if uv < 4 {
        return Err(format!(
            "Database uses legacy schema v{uv} and must be upgraded to v4 before modifying its queue."
        ));
    }
    if uv > 4 {
        return Err(format!(
            "Database uses unsupported schema v{uv} (expected v4)."
        ));
    }
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )
    .map_err(|e| format!("Failed to configure SQLite WAL pragmas: {e}"))?;
    Ok(conn)
}

fn ensure_queue_columns(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS index_queue (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT UNIQUE NOT NULL,
            is_directory BOOLEAN NOT NULL DEFAULT 0,
            recursive BOOLEAN NOT NULL DEFAULT 1,
            added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            status TEXT NOT NULL DEFAULT 'pending',
            detector TEXT,
            position INTEGER NOT NULL DEFAULT 0,
            source_folder TEXT,
            error TEXT,
            force_reprocess BOOLEAN NOT NULL DEFAULT 0
        );",
    )
    .map_err(|e| format!("Failed to ensure index_queue table: {e}"))?;

    let mut cols = HashSet::new();
    {
        let mut stmt = conn
            .prepare("PRAGMA table_info(index_queue)")
            .map_err(|e| format!("Failed to inspect index_queue columns: {e}"))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| format!("Failed to read index_queue columns: {e}"))?;
        cols.extend(rows.flatten());
    }

    for (col_name, col_def) in ADDITIVE_COLUMNS {
        if !cols.contains(*col_name) {
            let sql = format!("ALTER TABLE index_queue ADD COLUMN {col_name} {col_def}");
            conn.execute(&sql, [])
                .map_err(|e| format!("Failed adding column {col_name} to index_queue: {e}"))?;
        }
    }

    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_index_queue_status_pos ON index_queue(status, position, id)",
        [],
    )
    .map_err(|e| format!("Failed creating index_queue index: {e}"))?;
    Ok(())
}

fn collect_dir_videos(
    dir: &Path,
    depth: usize,
    recursive: bool,
    out: &mut Vec<PathBuf>,
    skipped_unsupported: &mut u64,
) {
    if depth > MAX_SCAN_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut entries_with_type: Vec<(PathBuf, bool)> = entries
        .flatten()
        .filter_map(|e| {
            let is_symlink = e.file_type().ok()?.is_symlink();
            Some((e.path(), is_symlink))
        })
        .collect();
    entries_with_type.sort_by(|(a, _), (b, _)| {
        natural_cmp(
            &a.to_string_lossy().to_lowercase(),
            &b.to_string_lossy().to_lowercase(),
        )
    });
    for (path, is_symlink) in entries_with_type {
        if path.is_dir() {
            // never recurse into symlinked directories (avoids cycles), but allow symlinked video files below
            if recursive && !is_symlink {
                collect_dir_videos(&path, depth + 1, true, out, skipped_unsupported);
            }
        } else if path.is_file() {
            if is_supported_video(&path) {
                out.push(path);
            } else {
                *skipped_unsupported += 1;
            }
        }
    }
}

/// Single-pass discovery returning `(video_path, source_folder_opt)`, folder roots, and skipped count.
fn scan_video_paths(inputs: &[String], recursive: bool) -> (Vec<(String, Option<String>)>, Vec<String>, u64) {
    let mut seen: HashSet<String> = HashSet::new();
    let mut discovered: Vec<(String, Option<String>)> = Vec::new();
    let mut root_folders: Vec<String> = Vec::new();
    let mut skipped_unsupported: u64 = 0;

    for raw in inputs {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = Path::new(trimmed);
        if !p.exists() {
            skipped_unsupported += 1;
            continue;
        }
        let canon = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        if canon.is_file() {
            if is_supported_video(&canon) {
                let norm = strip_verbatim_prefix(canon);
                if seen.insert(path_dedupe_key(&norm)) {
                    discovered.push((norm, None));
                }
            } else {
                skipped_unsupported += 1;
            }
        } else if canon.is_dir() {
            let root_str = strip_verbatim_prefix(canon.clone());
            root_folders.push(root_str.clone());
            let mut dir_videos: Vec<PathBuf> = Vec::new();
            collect_dir_videos(&canon, 0, recursive, &mut dir_videos, &mut skipped_unsupported);
            for vp in dir_videos {
                let norm = strip_verbatim_prefix(fs::canonicalize(&vp).unwrap_or(vp));
                if seen.insert(path_dedupe_key(&norm)) {
                    discovered.push((norm, Some(root_str.clone())));
                }
            }
        }
    }

    (discovered, root_folders, skipped_unsupported)
}

fn expand_legacy_directory_rows(conn: &Connection) -> Result<usize, String> {
    let mut dir_rows: Vec<(i64, String, bool, Option<String>, bool)> = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, path, recursive, detector, force_reprocess
                 FROM index_queue
                 WHERE is_directory = 1
                 ORDER BY position ASC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, bool>(2).unwrap_or(true),
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, bool>(4).unwrap_or(false),
                ))
            })
            .map_err(|e| e.to_string())?;
        dir_rows.extend(rows.flatten());
    }

    if dir_rows.is_empty() {
        return Ok(0);
    }

    let mut existing_paths: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn
            .prepare("SELECT path FROM index_queue WHERE is_directory = 0")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        for qp in rows.flatten() {
            existing_paths.insert(path_dedupe_key(&qp));
        }
    }

    let mut next_pos: i64 = conn
        .query_row("SELECT COALESCE(MAX(position), 0) FROM index_queue", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0)
        + 1;

    let mut expanded = 0usize;
    for (row_id, dir_path, recursive, detector, force_reprocess) in dir_rows {
        let (discovered, roots, _) = scan_video_paths(&[dir_path], recursive);
        for root in roots {
            record_media_root(conn, &root);
        }
        let canon_det = normalize_detector(detector.as_deref());
        for (vp, src_folder) in discovered {
            let key = path_dedupe_key(&vp);
            if existing_paths.contains(&key) {
                continue;
            }
            conn.execute(
                "INSERT OR IGNORE INTO index_queue
                    (path, is_directory, recursive, status, detector, position, source_folder, error, force_reprocess)
                 VALUES (?, 0, ?, 'pending', ?, ?, ?, NULL, ?)",
                params![
                    vp,
                    if recursive { 1 } else { 0 },
                    canon_det,
                    next_pos,
                    src_folder,
                    if force_reprocess { 1 } else { 0 },
                ],
            )
            .map_err(|e| e.to_string())?;
            existing_paths.insert(key);
            next_pos += 1;
            expanded += 1;
        }
        conn.execute("DELETE FROM index_queue WHERE id = ?", params![row_id])
            .map_err(|e| e.to_string())?;
    }

    Ok(expanded)
}

fn read_all_queue_items(conn: &Connection) -> Result<Vec<ScoutQueueItem>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, path, status, detector, position, source_folder, error, force_reprocess, added_at
             FROM index_queue
             ORDER BY
                 CASE status WHEN 'processing' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                 position ASC,
                 id ASC",
        )
        .map_err(|e| format!("Failed querying queue items: {e}"))?;

    let rows = stmt
        .query_map([], |r| {
            let path: String = r.get(1)?;
            let name = file_display_name(&path);
            Ok(ScoutQueueItem {
                id: r.get(0)?,
                path,
                name,
                status: r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "pending".to_string()),
                detector: r.get(3)?,
                position: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                source_folder: r.get(5)?,
                error: r.get(6)?,
                force_reprocess: r.get::<_, bool>(7).unwrap_or(false),
                added_at: r.get(8)?,
            })
        })
        .map_err(|e| format!("Failed mapping queue items: {e}"))?;

    Ok(rows.flatten().collect())
}

fn list_queue_sync(db_path: &Path) -> Result<Vec<ScoutQueueItem>, String> {
    let conn = open_rw(db_path)?;
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| e.to_string())?;
    let res = (|| -> Result<Vec<ScoutQueueItem>, String> {
        ensure_queue_columns(&conn)?;
        expand_legacy_directory_rows(&conn)?;
        read_all_queue_items(&conn)
    })();
    match res {
        Ok(items) => {
            conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
            Ok(items)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

fn probe_duration_secs_sync(ffprobe: &Path, video_path: &str) -> Option<f64> {
    let mut cmd = Command::new(ffprobe);
    apply_no_window(&mut cmd);
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        video_path,
    ]);
    let output = output_bound(&mut cmd).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let secs = text.trim().parse::<f64>().ok()?;
    if secs.is_finite() && secs > 0.0 {
        Some(secs)
    } else {
        None
    }
}

fn probe_keyframe_count_sync(ffprobe: &Path, video_path: &str) -> Option<usize> {
    let mut cmd = Command::new(ffprobe);
    apply_no_window(&mut cmd);
    cmd.args([
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "packet=flags",
        "-of",
        "csv=p=0",
        video_path,
    ]);
    let output = output_bound(&mut cmd).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let count = text
        .lines()
        .filter(|line| line.trim_start().starts_with('K'))
        .count();
    if count > 0 {
        Some(count)
    } else {
        None
    }
}

fn is_precut_metrics(secs: Option<f64>, keyframes: Option<usize>) -> bool {
    matches!(
        (secs, keyframes),
        (Some(s), Some(k))
            if s.is_finite()
                && s > 0.0
                && s <= PRECUT_MAX_DURATION_SECS
                && k > 0
                && k <= PRECUT_MAX_KEYFRAMES
    )
}

fn probe_precut_clip_sync(ffprobe: &Path, video_path: &str) -> bool {
    let Some(secs) = probe_duration_secs_sync(ffprobe, video_path) else {
        return false;
    };
    if secs > PRECUT_MAX_DURATION_SECS {
        return false;
    }
    let keyframes = probe_keyframe_count_sync(ffprobe, video_path);
    is_precut_metrics(Some(secs), keyframes)
}

fn detect_precut_clips_with<F>(
    discovered: &[(String, Option<String>)],
    library_set: &HashSet<String>,
    probe_is_precut: F,
) -> HashSet<String>
where
    F: Fn(&str) -> bool + Sync,
{
    let candidates: Vec<(String, String)> = discovered
        .iter()
        .filter_map(|(vp, _)| {
            let key = path_dedupe_key(vp);
            if library_set.contains(&key) {
                return None;
            }
            let size = fs::metadata(vp).ok()?.len();
            if size >= PRECUT_MAX_BYTES {
                return None;
            }
            Some((vp.clone(), key))
        })
        .collect();

    if candidates.is_empty() {
        return HashSet::new();
    }

    let workers = PRECUT_PROBE_CONCURRENCY.min(candidates.len());
    let next_idx = AtomicUsize::new(0);
    let detected = Mutex::new(HashSet::new());

    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let idx = next_idx.fetch_add(1, AtomicOrdering::Relaxed);
                let Some((vp, key)) = candidates.get(idx) else {
                    break;
                };
                if probe_is_precut(vp) {
                    if let Ok(mut guard) = detected.lock() {
                        guard.insert(key.clone());
                    }
                }
            });
        }
    });

    detected.into_inner().unwrap_or_default()
}

fn enqueue_sync_with_probe<F>(
    db_path: &Path,
    paths: Vec<String>,
    recursive: bool,
    detector: Option<String>,
    force_reprocess: bool,
    library_paths: Option<Vec<String>>,
    probe_is_precut: Option<F>,
) -> Result<ScoutEnqueueResult, String>
where
    F: Fn(&str) -> bool + Sync,
{
    let (discovered, root_folders, skipped_unsupported) = scan_video_paths(&paths, recursive);
    let canon_det = normalize_detector(detector.as_deref());
    let library_set: HashSet<String> = library_paths
        .unwrap_or_default()
        .into_iter()
        .filter(|p| !p.trim().is_empty())
        .map(|p| path_dedupe_key(&p))
        .collect();

    // Probe candidate short clips before opening the SQLite write transaction.
    let precut_set: HashSet<String> = match probe_is_precut {
        Some(f) if canon_det.as_deref() != Some("single_scene") => {
            detect_precut_clips_with(&discovered, &library_set, f)
        }
        _ => HashSet::new(),
    };

    let mut conn = open_rw(db_path)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to begin transaction: {e}"))?;

    ensure_queue_columns(&tx)?;
    expand_legacy_directory_rows(&tx)?;

    for rf in &root_folders {
        record_media_root(&tx, rf);
    }

    let mut completed_paths: HashSet<String> = HashSet::new();
    {
        let mut stmt = tx
            .prepare("SELECT filepath FROM processed_videos WHERE COALESCE(NULLIF(TRIM(status), ''), 'completed') = 'completed'")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        for fp in rows.flatten() {
            completed_paths.insert(path_dedupe_key(&fp));
        }
    }

    let mut existing_queue: HashMap<String, (i64, String)> = HashMap::new();
    {
        let mut stmt = tx
            .prepare("SELECT path, id, status FROM index_queue")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "pending".to_string()),
                ))
            })
            .map_err(|e| e.to_string())?;
        for (qp, qid, qst) in rows.flatten() {
            existing_queue.insert(path_dedupe_key(&qp), (qid, qst));
        }
    }

    let mut next_pos: i64 = tx
        .query_row("SELECT COALESCE(MAX(position), 0) FROM index_queue", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0)
        + 1;

    let mut added: u64 = 0;
    let mut reindexed: u64 = 0;
    let mut skipped_already_indexed: u64 = 0;
    let mut skipped_already_indexed_paths: Vec<String> = Vec::new();
    let mut skipped_duplicates: u64 = 0;

    let auto_reindex_all_files = !force_reprocess
        && root_folders.is_empty()
        && !discovered.is_empty()
        && discovered
            .iter()
            .all(|(vp, _)| completed_paths.contains(&path_dedupe_key(vp)));
    let allow_reindex = force_reprocess || auto_reindex_all_files;

    {
        let mut insert_stmt = tx
            .prepare(
                "INSERT OR IGNORE INTO index_queue
                    (path, is_directory, recursive, status, detector, position, source_folder, error, force_reprocess)
                 VALUES (?, 0, ?, 'pending', ?, ?, ?, NULL, ?)",
            )
            .map_err(|e| e.to_string())?;
        let mut retry_stmt = tx
            .prepare(
                "UPDATE index_queue
                 SET status = 'pending',
                     error = NULL,
                     detector = COALESCE(?, detector),
                     force_reprocess = MAX(force_reprocess, ?),
                     source_folder = COALESCE(?, source_folder)
                 WHERE id = ?",
            )
            .map_err(|e| e.to_string())?;

        for (vp, src_folder) in discovered {
            let key = path_dedupe_key(&vp);
            let already_indexed = completed_paths.contains(&key);
            if !allow_reindex && already_indexed {
                skipped_already_indexed += 1;
                skipped_already_indexed_paths.push(vp);
                continue;
            }
            let item_force_reprocess = already_indexed && allow_reindex;
            let has_existing_cuts = item_force_reprocess || library_set.contains(&key);
            let item_det = if has_existing_cuts {
                Some("reuse_scenes".to_string())
            } else if precut_set.contains(&key) {
                Some("single_scene".to_string())
            } else {
                canon_det.clone()
            };
            if let Some((qid, qst)) = existing_queue.get(&key) {
                if qst == "failed" {
                    retry_stmt
                        .execute(params![
                            item_det,
                            if item_force_reprocess { 1 } else { 0 },
                            src_folder,
                            qid
                        ])
                        .map_err(|e| e.to_string())?;
                    added += 1;
                    if item_force_reprocess {
                        reindexed += 1;
                    }
                } else {
                    skipped_duplicates += 1;
                }
                continue;
            }

            let inserted = insert_stmt
                .execute(params![
                    vp,
                    if recursive { 1 } else { 0 },
                    item_det,
                    next_pos,
                    src_folder,
                    if item_force_reprocess { 1 } else { 0 },
                ])
                .map_err(|e| e.to_string())?;
            existing_queue.insert(key, (-1, "pending".to_string()));
            if inserted > 0 {
                next_pos += 1;
                added += 1;
                if item_force_reprocess {
                    reindexed += 1;
                }
            } else {
                skipped_duplicates += 1;
            }
        }
    }

    let items = read_all_queue_items(&tx)?;
    tx.commit().map_err(|e| format!("Failed committing queue changes: {e}"))?;

    Ok(ScoutEnqueueResult {
        added,
        skipped_already_indexed,
        skipped_duplicates,
        skipped_unsupported,
        reindexed,
        skipped_already_indexed_paths,
        items,
    })
}

fn enqueue_sync(
    db_path: &Path,
    paths: Vec<String>,
    recursive: bool,
    detector: Option<String>,
    force_reprocess: bool,
    library_paths: Option<Vec<String>>,
    ffprobe_path: Option<PathBuf>,
) -> Result<ScoutEnqueueResult, String> {
    let probe = ffprobe_path
        .as_deref()
        .map(|fp| move |vp: &str| probe_precut_clip_sync(fp, vp));
    enqueue_sync_with_probe(
        db_path,
        paths,
        recursive,
        detector,
        force_reprocess,
        library_paths,
        probe,
    )
}

fn claim_next_sync(db_path: &Path) -> Result<Option<ScoutQueueItem>, String> {
    let mut conn = open_rw(db_path)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    ensure_queue_columns(&tx)?;
    expand_legacy_directory_rows(&tx)?;

    let row = tx
        .query_row(
            "SELECT id, path, detector, position, source_folder, force_reprocess, added_at
             FROM index_queue
             WHERE status = 'pending' AND is_directory = 0
             ORDER BY position ASC, id ASC
             LIMIT 1",
            [],
            |r| {
                let path: String = r.get(1)?;
                Ok(ScoutQueueItem {
                    id: r.get(0)?,
                    name: file_display_name(&path),
                    path,
                    status: "processing".to_string(),
                    detector: r.get(2)?,
                    position: r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                    source_folder: r.get(4)?,
                    error: None,
                    force_reprocess: r.get::<_, bool>(5).unwrap_or(false),
                    added_at: r.get(6)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some(ref item) = row {
        tx.execute(
            "UPDATE index_queue SET status = 'processing', error = NULL WHERE id = ?",
            params![item.id],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(row)
}

#[tauri::command]
pub async fn scout_queue_list(
    app: AppHandle,
    database: String,
    custom_path: Option<String>,
) -> Result<Vec<ScoutQueueItem>, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    tokio::task::spawn_blocking(move || list_queue_sync(&db_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_enqueue(
    app: AppHandle,
    database: String,
    paths: Vec<String>,
    recursive: Option<bool>,
    detector: Option<String>,
    force_reprocess: Option<bool>,
    library_paths: Option<Vec<String>>,
    custom_path: Option<String>,
) -> Result<ScoutEnqueueResult, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    let rec = recursive.unwrap_or(true);
    let force = force_reprocess.unwrap_or(false);
    let ffprobe_path = resolve_bundled_tool(&app, "ffprobe").ok();
    tokio::task::spawn_blocking(move || {
        enqueue_sync(&db_path, paths, rec, detector, force, library_paths, ffprobe_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_remove(
    app: AppHandle,
    database: String,
    item_ids: Vec<i64>,
    custom_path: Option<String>,
) -> Result<u64, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    tokio::task::spawn_blocking(move || -> Result<u64, String> {
        if item_ids.is_empty() {
            return Ok(0);
        }
        let mut conn = open_rw(&db_path)?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        ensure_queue_columns(&tx)?;
        let mut removed: u64 = 0;
        {
            let mut stmt = tx
                .prepare("DELETE FROM index_queue WHERE id = ?")
                .map_err(|e| e.to_string())?;
            for id in item_ids {
                removed += stmt.execute(params![id]).map_err(|e| e.to_string())? as u64;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_clear(
    app: AppHandle,
    database: String,
    failed_only: Option<bool>,
    custom_path: Option<String>,
) -> Result<u64, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    let only_failed = failed_only.unwrap_or(false);
    tokio::task::spawn_blocking(move || -> Result<u64, String> {
        let mut conn = open_rw(&db_path)?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        ensure_queue_columns(&tx)?;
        let sql = if only_failed {
            "DELETE FROM index_queue WHERE status = 'failed'"
        } else {
            "DELETE FROM index_queue WHERE status != 'processing'"
        };
        let count = tx.execute(sql, []).map_err(|e| e.to_string())? as u64;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn update_detector_sync(
    db_path: &Path,
    item_ids: Vec<i64>,
    detector: Option<String>,
) -> Result<u64, String> {
    if item_ids.is_empty() {
        return Ok(0);
    }
    let canon = normalize_detector(detector.as_deref());
    let mut conn = open_rw(db_path)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    ensure_queue_columns(&tx)?;
    let mut updated: u64 = 0;
    {
        let mut stmt = tx
            .prepare("UPDATE index_queue SET detector = ? WHERE id = ? AND status != 'processing'")
            .map_err(|e| e.to_string())?;
        for id in item_ids {
            updated += stmt.execute(params![canon, id]).map_err(|e| e.to_string())? as u64;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(updated)
}

#[tauri::command]
pub async fn scout_queue_update_detector(
    app: AppHandle,
    database: String,
    item_ids: Vec<i64>,
    detector: Option<String>,
    custom_path: Option<String>,
) -> Result<u64, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    tokio::task::spawn_blocking(move || update_detector_sync(&db_path, item_ids, detector))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_reorder(
    app: AppHandle,
    database: String,
    ordered_ids: Vec<i64>,
    custom_path: Option<String>,
) -> Result<bool, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    tokio::task::spawn_blocking(move || -> Result<bool, String> {
        let mut conn = open_rw(&db_path)?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        ensure_queue_columns(&tx)?;
        {
            let mut stmt = tx
                .prepare("UPDATE index_queue SET position = ? WHERE id = ?")
                .map_err(|e| e.to_string())?;
            for (idx, id) in ordered_ids.iter().enumerate() {
                stmt.execute(params![(idx + 1) as i64, id])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_retry_failed(
    app: AppHandle,
    database: String,
    item_ids: Option<Vec<i64>>,
    custom_path: Option<String>,
) -> Result<u64, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    tokio::task::spawn_blocking(move || -> Result<u64, String> {
        let mut conn = open_rw(&db_path)?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        ensure_queue_columns(&tx)?;
        let count: u64 = if let Some(ids) = item_ids.filter(|v| !v.is_empty()) {
            let mut n = 0u64;
            let mut stmt = tx
                .prepare("UPDATE index_queue SET status = 'pending', error = NULL WHERE status = 'failed' AND id = ?")
                .map_err(|e| e.to_string())?;
            for id in ids {
                n += stmt.execute(params![id]).map_err(|e| e.to_string())? as u64;
            }
            n
        } else {
            tx.execute(
                "UPDATE index_queue SET status = 'pending', error = NULL WHERE status = 'failed'",
                [],
            )
            .map_err(|e| e.to_string())? as u64
        };
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_claim_next(
    app: AppHandle,
    database: String,
    custom_path: Option<String>,
) -> Result<Option<ScoutQueueItem>, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    tokio::task::spawn_blocking(move || claim_next_sync(&db_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_mark_item(
    app: AppHandle,
    database: String,
    item_id: i64,
    status: String,
    error: Option<String>,
    custom_path: Option<String>,
) -> Result<bool, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_path = resolve_db_path(&database, Path::new(&root));
    tokio::task::spawn_blocking(move || -> Result<bool, String> {
        let mut conn = open_rw(&db_path)?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        ensure_queue_columns(&tx)?;
        let changed = match status.as_str() {
            "completed" | "delete" => tx
                .execute("DELETE FROM index_queue WHERE id = ?", params![item_id])
                .map_err(|e| e.to_string())?,
            "pending" => tx
                .execute(
                    "UPDATE index_queue SET status = 'pending', error = NULL WHERE id = ?",
                    params![item_id],
                )
                .map_err(|e| e.to_string())?,
            "failed" => {
                let err_msg: String = error
                    .unwrap_or_else(|| "Unknown error".to_string())
                    .chars()
                    .take(1000)
                    .collect();
                tx.execute(
                    "UPDATE index_queue SET status = 'failed', error = ? WHERE id = ?",
                    params![err_msg, item_id],
                )
                .map_err(|e| e.to_string())?
            }
            other => return Err(format!("Unsupported queue item status: {other}")),
        };
        tx.commit().map_err(|e| e.to_string())?;
        Ok(changed > 0)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scout_queue_reset_stale(
    app: AppHandle,
    databases: Vec<String>,
    custom_path: Option<String>,
) -> Result<u64, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    tokio::task::spawn_blocking(move || -> Result<u64, String> {
        let mut total = 0u64;
        for db in databases {
            let db_path = resolve_db_path(&db, Path::new(&root));
            if !db_path.is_file() {
                continue;
            }
            if let Ok(mut conn) = open_rw(&db_path) {
                if let Ok(tx) =
                    conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                {
                    let has_table: bool = tx
                        .query_row(
                            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='index_queue'",
                            [],
                            |r| r.get(0),
                        )
                        .unwrap_or(false);
                    if has_table && ensure_queue_columns(&tx).is_ok() {
                        if let Ok(n) = tx.execute(
                            "UPDATE index_queue SET status = 'pending' WHERE status = 'processing'",
                            [],
                        ) {
                            if tx.commit().is_ok() {
                                total += n as u64;
                            }
                        }
                    }
                }
            }
        }
        Ok(total)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_test_db(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE db_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE media_roots (root_path TEXT PRIMARY KEY, added_at TEXT NOT NULL);
             CREATE TABLE preprocessing_configs (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id TEXT NOT NULL, detector TEXT NOT NULL, sampling_strategy TEXT NOT NULL, sampling_config TEXT NOT NULL);
             CREATE TABLE processed_videos (id INTEGER PRIMARY KEY AUTOINCREMENT, filepath TEXT UNIQUE NOT NULL, modified_at REAL NOT NULL, status TEXT NOT NULL DEFAULT 'completed', scene_count INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE index_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL, is_directory BOOLEAN NOT NULL DEFAULT 0, recursive BOOLEAN NOT NULL DEFAULT 1, added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
             PRAGMA user_version = 4;",
        )
        .unwrap();
    }

    #[test]
    fn enqueue_recursive_skip_indexed_claim_and_reset_stale() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("test.scoutdb");
        create_test_db(&db);

        let media = tmp.path().join("media");
        let sub = media.join("nested");
        fs::create_dir_all(&sub).unwrap();
        let ep1 = media.join("01.MP4");
        let ep2 = sub.join("02.mkv");
        let txt = sub.join("notes.txt");
        fs::write(&ep1, b"a").unwrap();
        fs::write(&ep2, b"b").unwrap();
        fs::write(&txt, b"c").unwrap();

        let ep1_norm = normalize_path_str(ep1.to_str().unwrap());
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute(
                "INSERT INTO processed_videos (filepath, modified_at, status, scene_count) VALUES (?, 1.0, 'completed', 5)",
                params![ep1_norm],
            )
            .unwrap();
        }

        // Non-recursive finds only ep1 (already indexed -> skipped)
        let res_nonrec = enqueue_sync(
            &db,
            vec![media.to_string_lossy().to_string()],
            false,
            Some("transnetv2_gpu".into()),
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(res_nonrec.added, 0);
        assert_eq!(res_nonrec.skipped_already_indexed, 1);

        // Recursive finds ep2 (added) and skips ep1 + notes.txt
        let res_rec = enqueue_sync(
            &db,
            vec![media.to_string_lossy().to_string()],
            true,
            Some("keyframe_detection".into()),
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(res_rec.added, 1);
        assert_eq!(res_rec.skipped_already_indexed, 1);
        assert_eq!(res_rec.skipped_unsupported, 1);
        assert_eq!(res_rec.items.len(), 1);
        assert_eq!(res_rec.items[0].detector.as_deref(), Some("keyframe"));

        // Claim sets status=processing; resetting stale returns it to pending
        let claimed = claim_next_sync(&db).unwrap().unwrap();
        assert_eq!(claimed.status, "processing");
        assert!(claim_next_sync(&db).unwrap().is_none());

        let conn = open_rw(&db).unwrap();
        let reset = conn
            .execute("UPDATE index_queue SET status = 'pending' WHERE status = 'processing'", [])
            .unwrap();
        assert_eq!(reset, 1);
        drop(conn);

        let listed = list_queue_sync(&db).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].status, "pending");
    }

    #[test]
    fn expands_legacy_directory_rows_on_list() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("legacy_dir.scoutdb");
        create_test_db(&db);

        let dir = tmp.path().join("Season");
        fs::create_dir_all(&dir).unwrap();
        let ep = dir.join("ep.mp4");
        fs::write(&ep, b"x").unwrap();

        {
            let conn = Connection::open(&db).unwrap();
            conn.execute(
                "INSERT INTO index_queue (path, is_directory, recursive) VALUES (?, 1, 1)",
                params![dir.to_string_lossy().to_string()],
            )
            .unwrap();
        }

        let items = list_queue_sync(&db).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0].path.to_lowercase(),
            normalize_path_str(ep.to_str().unwrap()).to_lowercase()
        );
    }

    #[test]
    fn enqueue_skips_videos_with_null_or_blank_status() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("null_status_queue.scoutdb");
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE db_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE media_roots (root_path TEXT PRIMARY KEY, added_at TEXT NOT NULL);
                 CREATE TABLE preprocessing_configs (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id TEXT NOT NULL, detector TEXT NOT NULL, sampling_strategy TEXT NOT NULL, sampling_config TEXT NOT NULL);
                 CREATE TABLE processed_videos (id INTEGER PRIMARY KEY AUTOINCREMENT, filepath TEXT UNIQUE NOT NULL, modified_at REAL NOT NULL, status TEXT, scene_count INTEGER NOT NULL DEFAULT 0);
                 CREATE TABLE index_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL, is_directory BOOLEAN NOT NULL DEFAULT 0, recursive BOOLEAN NOT NULL DEFAULT 1, added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
                 PRAGMA user_version = 4;",
            )
            .unwrap();
        }
        let dir = tmp.path().join("media");
        fs::create_dir_all(&dir).unwrap();
        let ep1 = dir.join("01.mkv");
        let ep2 = dir.join("02.mkv");
        fs::write(&ep1, b"a").unwrap();
        fs::write(&ep2, b"b").unwrap();
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute(
                "INSERT INTO processed_videos (filepath, modified_at, status, scene_count) VALUES (?, 1.0, NULL, 5)",
                params![normalize_path_str(ep1.to_str().unwrap())],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO processed_videos (filepath, modified_at, status, scene_count) VALUES (?, 1.0, ' ', 5)",
                params![normalize_path_str(ep2.to_str().unwrap())],
            )
            .unwrap();
        }
        let res = enqueue_sync(
            &db,
            vec![dir.to_string_lossy().to_string()],
            false,
            Some("keyframe_detection".into()),
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(res.added, 0);
        assert_eq!(res.skipped_already_indexed, 2);
    }

    #[test]
    fn normalize_detector_supports_reuse_aliases() {
        for raw in ["reuse_scenes", "REUSE_CUTS", "reuse", "existing_cuts"] {
            assert_eq!(normalize_detector(Some(raw)).as_deref(), Some("reuse_scenes"));
        }
    }

    #[test]
    fn enqueue_defaults_reindex_and_library_items_to_reuse_scenes_and_allows_override() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("reuse_queue.scoutdb");
        create_test_db(&db);

        let dir = tmp.path().join("media");
        fs::create_dir_all(&dir).unwrap();
        let ep_indexed = dir.join("01_indexed.mkv");
        let ep_library = dir.join("02_library.mkv");
        let ep_new = dir.join("03_new.mkv");
        fs::write(&ep_indexed, b"a").unwrap();
        fs::write(&ep_library, b"b").unwrap();
        fs::write(&ep_new, b"c").unwrap();

        let indexed_norm = normalize_path_str(ep_indexed.to_str().unwrap());
        let lib_norm = normalize_path_str(ep_library.to_str().unwrap());
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute(
                "INSERT INTO processed_videos (filepath, modified_at, status, scene_count) VALUES (?, 1.0, 'completed', 12)",
                params![indexed_norm],
            )
            .unwrap();
        }

        let res = enqueue_sync(
            &db,
            vec![dir.to_string_lossy().to_string()],
            false,
            Some("transnetv2_gpu".into()),
            true,
            Some(vec![lib_norm]),
            None,
        )
        .unwrap();
        assert_eq!(res.added, 3);
        assert_eq!(res.reindexed, 1);

        let by_name = |needle: &str| {
            res.items
                .iter()
                .find(|i| i.name == needle)
                .unwrap()
                .clone()
        };
        let item_indexed = by_name("01_indexed.mkv");
        let item_library = by_name("02_library.mkv");
        let item_new = by_name("03_new.mkv");

        assert!(item_indexed.force_reprocess);
        assert_eq!(item_indexed.detector.as_deref(), Some("reuse_scenes"));

        assert!(!item_library.force_reprocess);
        assert_eq!(item_library.detector.as_deref(), Some("reuse_scenes"));

        assert!(!item_new.force_reprocess);
        assert_eq!(item_new.detector.as_deref(), Some("transnetv2"));

        // Overriding a reuse_scenes row persists each detector cleanly and can revert to reuse_scenes
        for next in ["transnetv2", "keyframe", "single_scene", "reuse_scenes"] {
            let updated = update_detector_sync(&db, vec![item_library.id], Some(next.into())).unwrap();
            assert_eq!(updated, 1);
            let listed = list_queue_sync(&db).unwrap();
            let row = listed.iter().find(|i| i.id == item_library.id).unwrap();
            assert_eq!(row.detector.as_deref(), Some(next));
        }
    }

    #[test]
    fn precut_metrics_requires_duration_and_keyframe_limits() {
        assert!(is_precut_metrics(Some(12.0), Some(1)));
        assert!(is_precut_metrics(Some(12.0), Some(2)));
        assert!(!is_precut_metrics(Some(6.0), Some(3)));
        assert!(!is_precut_metrics(Some(12.1), Some(1)));
        assert!(!is_precut_metrics(Some(5.0), Some(0)));
        assert!(!is_precut_metrics(Some(5.0), None));
        assert!(!is_precut_metrics(None, Some(1)));
    }

    #[test]
    fn detect_precut_clips_respects_duration_keyframes_library_and_probe_errors() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("clips");
        fs::create_dir_all(&dir).unwrap();
        let boundary = dir.join("01_boundary_12s_2kf.mp4");
        let many_kf = dir.join("02_short_3kf.mp4");
        let longer = dir.join("03_longer_12_1s.mp4");
        let library = dir.join("04_library_5s.mp4");
        let broken = dir.join("05_probe_failed.mp4");
        for f in [&boundary, &many_kf, &longer, &library, &broken] {
            fs::write(f, b"clip").unwrap();
        }

        let boundary_norm = normalize_path_str(boundary.to_str().unwrap());
        let many_kf_norm = normalize_path_str(many_kf.to_str().unwrap());
        let longer_norm = normalize_path_str(longer.to_str().unwrap());
        let library_norm = normalize_path_str(library.to_str().unwrap());
        let broken_norm = normalize_path_str(broken.to_str().unwrap());

        let discovered = vec![
            (boundary_norm.clone(), None),
            (many_kf_norm.clone(), None),
            (longer_norm.clone(), None),
            (library_norm.clone(), None),
            (broken_norm.clone(), None),
        ];
        let mut library_set = HashSet::new();
        library_set.insert(path_dedupe_key(&library_norm));

        let probed = Mutex::new(Vec::<String>::new());
        let detected = detect_precut_clips_with(&discovered, &library_set, |vp| {
            probed.lock().unwrap().push(vp.to_string());
            if vp == boundary_norm {
                is_precut_metrics(Some(12.0), Some(2))
            } else if vp == many_kf_norm {
                is_precut_metrics(Some(6.0), Some(3))
            } else if vp == longer_norm {
                is_precut_metrics(Some(12.1), Some(1))
            } else if vp == library_norm {
                is_precut_metrics(Some(5.0), Some(1))
            } else {
                is_precut_metrics(None, None)
            }
        });

        assert!(detected.contains(&path_dedupe_key(&boundary_norm)));
        assert!(!detected.contains(&path_dedupe_key(&many_kf_norm)));
        assert!(!detected.contains(&path_dedupe_key(&longer_norm)));
        assert!(!detected.contains(&path_dedupe_key(&library_norm)));
        assert!(!detected.contains(&path_dedupe_key(&broken_norm)));
        assert!(!probed.into_inner().unwrap().contains(&library_norm));
    }

    #[test]
    fn enqueue_auto_detects_precut_clips_without_overriding_existing_cuts() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("precut_queue.scoutdb");
        create_test_db(&db);

        let dir = tmp.path().join("media");
        fs::create_dir_all(&dir).unwrap();
        let ep_indexed_short = dir.join("01_indexed_short.mp4");
        let ep_new_short = dir.join("02_new_short.mp4");
        let ep_new_short_multicut = dir.join("03_new_short_multicut.mp4");
        let ep_new_long = dir.join("04_new_long.mp4");
        for f in [
            &ep_indexed_short,
            &ep_new_short,
            &ep_new_short_multicut,
            &ep_new_long,
        ] {
            fs::write(f, b"x").unwrap();
        }

        let indexed_norm = normalize_path_str(ep_indexed_short.to_str().unwrap());
        let short_norm = normalize_path_str(ep_new_short.to_str().unwrap());
        let short_multicut_norm = normalize_path_str(ep_new_short_multicut.to_str().unwrap());
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute(
                "INSERT INTO processed_videos (filepath, modified_at, status, scene_count) VALUES (?, 1.0, 'completed', 4)",
                params![indexed_norm],
            )
            .unwrap();
        }

        let res = enqueue_sync_with_probe(
            &db,
            vec![dir.to_string_lossy().to_string()],
            false,
            Some("transnetv2_gpu".into()),
            true,
            None,
            Some(|vp: &str| {
                if vp == indexed_norm || vp == short_norm {
                    is_precut_metrics(Some(6.5), Some(1))
                } else if vp == short_multicut_norm {
                    is_precut_metrics(Some(6.5), Some(3))
                } else {
                    is_precut_metrics(Some(45.0), Some(10))
                }
            }),
        )
        .unwrap();

        let by_name = |needle: &str| res.items.iter().find(|i| i.name == needle).unwrap().clone();
        assert_eq!(by_name("01_indexed_short.mp4").detector.as_deref(), Some("reuse_scenes"));
        assert_eq!(by_name("02_new_short.mp4").detector.as_deref(), Some("single_scene"));
        assert_eq!(by_name("03_new_short_multicut.mp4").detector.as_deref(), Some("transnetv2"));
        assert_eq!(by_name("04_new_long.mp4").detector.as_deref(), Some("transnetv2"));
    }

    #[test]
    fn open_rw_refuses_legacy_v3_db_without_converting_to_wal() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("legacy_v3.scoutdb");
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "PRAGMA journal_mode = DELETE;
                 CREATE TABLE processed_videos (id INTEGER PRIMARY KEY, filepath TEXT UNIQUE);
                 CREATE TABLE index_queue (id INTEGER PRIMARY KEY, path TEXT UNIQUE);
                 PRAGMA user_version = 3;",
            )
            .unwrap();
        }
        let err = open_rw(&db).unwrap_err();
        assert!(err.contains("legacy schema v3"), "unexpected err: {err}");
        assert!(!tmp.path().join("legacy_v3.scoutdb-wal").exists());

        let conn = Connection::open(&db).unwrap();
        let mode: String = conn.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
        assert_ne!(mode.to_lowercase(), "wal");
    }

    #[test]
    fn enqueue_deduplicates_unnormalized_existing_queue_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("dedupe.scoutdb");
        create_test_db(&db);

        let dir = tmp.path().join("media");
        fs::create_dir_all(&dir).unwrap();
        let ep = dir.join("ep01.mkv");
        fs::write(&ep, b"x").unwrap();

        // Store an unnormalized relative-segment form in index_queue (e.g. media/./ep01.mkv)
        let unnormalized = format!("{}/./ep01.mkv", dir.to_string_lossy());
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute(
                "INSERT INTO index_queue (path, is_directory, recursive) VALUES (?, 0, 1)",
                params![unnormalized],
            )
            .unwrap();
        }

        let res = enqueue_sync(
            &db,
            vec![ep.to_string_lossy().to_string()],
            false,
            None,
            false,
            None,
            None,
        )
        .unwrap();
        assert_eq!(res.added, 0);
        assert_eq!(res.skipped_duplicates, 1);
        assert_eq!(res.items.len(), 1);
    }

    #[test]
    fn record_media_root_accepts_top_level_unix_dir_and_rejects_roots() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("roots.scoutdb");
        create_test_db(&db);
        let conn = open_rw(&db).unwrap();

        record_media_root(&conn, "/");
        record_media_root(&conn, "C:/");
        record_media_root(&conn, "/Anime");

        let mut stmt = conn.prepare("SELECT root_path FROM media_roots").unwrap();
        let roots: Vec<String> = stmt
            .query_map([], |r| r.get(0))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(roots, vec!["/Anime"]);
    }

    #[cfg(unix)]
    #[test]
    fn collect_dir_videos_includes_symlinked_files_and_skips_symlinked_dirs() {
        use std::os::unix::fs::symlink;

        let tmp = tempfile::tempdir().unwrap();
        let real_dir = tmp.path().join("real");
        let scan_dir = tmp.path().join("scan");
        fs::create_dir_all(&real_dir).unwrap();
        fs::create_dir_all(&scan_dir).unwrap();

        let real_vid = real_dir.join("ep01.mkv");
        fs::write(&real_vid, b"x").unwrap();
        symlink(&real_vid, scan_dir.join("link_ep01.mkv")).unwrap();
        symlink(&scan_dir, scan_dir.join("loop_dir")).unwrap();

        let mut out = Vec::new();
        let mut skipped = 0u64;
        collect_dir_videos(&scan_dir, 0, true, &mut out, &mut skipped);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].file_name().unwrap(), "link_ep01.mkv");
    }
}
