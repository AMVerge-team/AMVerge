//! fast read-only `rusqlite` queries for scene scout schema v4 databases
//!
//! avoids spawning python cli subprocesses on startup and sidebar refreshes (<1 ms
//! vs 300-1500 ms). returns `none` for pre-v4 or unreadable files so callers fall
//! back seamlessly to `amverge scout ... --json`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use super::types::{ScoutDatabase, ScoutVideo};

const DEFAULT_MODEL_VERSION: &str = "google/siglip2-so400m-patch16-naflex";
const SUPPORTED_SUFFIXES: &[&str] = &[".scoutdb", ".db", ".scdb", ".sqlite", ".sqlite3"];
const LISTED_SUFFIXES: &[&str] = &["scoutdb", "db", "scdb", "sqlite", "sqlite3"];

/// Extracts the final path component across both `/` and `\` separators so Windows-authored
/// `.scoutdb` entries display clean filenames on macOS/Linux (and vice versa).
pub(super) fn cross_os_file_name(path: &str) -> String {
    let trimmed = path.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return path.to_string();
    }
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(path)
        .to_string()
}

fn sanitize_db_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_underscore = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            out.push(ch);
            last_underscore = false;
        } else if !last_underscore {
            out.push('_');
            last_underscore = true;
        }
    }
    let trimmed = out.trim_matches(|c| matches!(c, '.' | '_' | '-'));
    let clipped: String = trimmed.chars().take(64).collect();
    if clipped.is_empty() {
        "database".to_string()
    } else {
        clipped
    }
}

fn has_supported_suffix(s: &str) -> bool {
    let low = s.to_lowercase();
    SUPPORTED_SUFFIXES.iter().any(|suf| low.ends_with(suf))
}

fn is_explicit_path(s: &str) -> bool {
    Path::new(s).is_absolute() || s.contains('/') || s.contains('\\')
}

pub(super) fn resolve_db_path(raw: &str, root: &Path) -> PathBuf {
    if is_explicit_path(raw) {
        let mut p = PathBuf::from(raw);
        if p.is_file() {
            return std::fs::canonicalize(&p).unwrap_or(p);
        }
        if !has_supported_suffix(raw) {
            p.set_extension("scoutdb");
        }
        return std::fs::canonicalize(&p).unwrap_or(p);
    }

    // Bare filenames with a supported suffix (e.g. "anime.scoutdb") resolve under `root`, never CWD.
    if has_supported_suffix(raw) && raw != "." && raw != ".." {
        let in_root = root.join(raw);
        if in_root.is_file() {
            return std::fs::canonicalize(&in_root).unwrap_or(in_root);
        }
        let candidate = PathBuf::from(raw);
        if candidate.is_file() {
            return std::fs::canonicalize(&candidate).unwrap_or(candidate);
        }
        return in_root;
    }

    let filename = format!("{}.scoutdb", sanitize_db_name(raw));
    let joined = root.join(filename);
    std::fs::canonicalize(&joined).unwrap_or(joined)
}

pub(super) fn strip_verbatim_prefix(p: PathBuf) -> String {
    let s = p.to_string_lossy().to_string();
    #[cfg(windows)]
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    s
}

fn open_ro(path: &Path) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));
    Ok(conn)
}

enum DbInfoRead {
    Found(Box<ScoutDatabase>),
    NotScoutDb,
    BusyOrError,
}

fn table_set(conn: &Connection) -> Result<HashSet<String>, rusqlite::Error> {
    let mut set = HashSet::new();
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    for row in rows {
        set.insert(row?);
    }
    Ok(set)
}

fn column_set(conn: &Connection, table: &str) -> Result<HashSet<String>, rusqlite::Error> {
    let mut set = HashSet::new();
    let sql = format!("PRAGMA table_info(\"{table}\")");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
    for row in rows {
        set.insert(row?);
    }
    Ok(set)
}

fn is_legit_scene_scout_schema(
    conn: &Connection,
    tables: &HashSet<String>,
    uv: i64,
) -> Result<bool, rusqlite::Error> {
    let has_v4_tables = [
        "processed_videos",
        "scenes",
        "video_embeddings",
        "db_metadata",
        "preprocessing_configs",
    ]
    .iter()
    .all(|t| tables.contains(*t));

    if has_v4_tables {
        let pv = column_set(conn, "processed_videos")?;
        let sc = column_set(conn, "scenes")?;
        let ve = column_set(conn, "video_embeddings")?;
        if pv.contains("filepath")
            && ["video_id", "scene_index", "start_time_ms", "end_time_ms"]
                .iter()
                .all(|c| sc.contains(*c))
            && ["video_id", "embeddings"].iter().all(|c| ve.contains(*c))
        {
            return Ok(true);
        }
    }

    if uv > 4 && tables.contains("db_metadata") && tables.contains("processed_videos") {
        let pv = column_set(conn, "processed_videos")?;
        if pv.contains("filepath") {
            return Ok(true);
        }
    }

    if tables.contains("scene_embeddings") {
        let se = column_set(conn, "scene_embeddings")?;
        if ["scene_index", "start_time_ms", "end_time_ms", "embedding"]
            .iter()
            .all(|c| se.contains(*c))
            && (se.contains("video_id") || se.contains("filepath"))
        {
            return Ok(true);
        }
    }

    if tables.contains("processed_videos") {
        let pv = column_set(conn, "processed_videos")?;
        if pv.contains("filepath")
            && (pv.contains("modified_at")
                || pv.contains("model_version")
                || pv.contains("scene_count"))
        {
            return Ok(true);
        }
    }

    Ok(false)
}

fn open_v4_ro(path: &Path) -> Option<Connection> {
    if !path.is_file() {
        return None;
    }
    let conn = open_ro(path).ok()?;
    let user_version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).ok()?;
    if user_version > 4 {
        return None;
    }
    let tables = table_set(&conn).ok()?;
    let has_v4_core = ["processed_videos", "scenes", "video_embeddings", "db_metadata", "preprocessing_configs"]
        .iter()
        .all(|t| tables.contains(*t));
    if !has_v4_core {
        return None;
    }
    Some(conn)
}

pub(super) fn validate_database_file(path: &str) -> Result<ScoutDatabase, String> {
    let candidate = Path::new(path);
    let name = candidate.file_name().and_then(|s| s.to_str()).unwrap_or(path);
    if !candidate.is_file() {
        return Err(format!("{name} is not a valid Scene Scout database."));
    }
    match read_database_info_file_any(candidate) {
        DbInfoRead::Found(db) => Ok(*db),
        DbInfoRead::NotScoutDb | DbInfoRead::BusyOrError => {
            Err(format!("{name} is not a valid Scene Scout database."))
        }
    }
}

pub(super) fn try_read_database_info_v4(raw: &str, root: &str) -> Option<ScoutDatabase> {
    let resolved = resolve_db_path(raw, Path::new(root));
    match read_database_info_file_any(&resolved) {
        DbInfoRead::Found(db) => Some(*db),
        DbInfoRead::NotScoutDb | DbInfoRead::BusyOrError => None,
    }
}

fn classify_sqlite_error(err: &rusqlite::Error) -> DbInfoRead {
    match err {
        rusqlite::Error::SqliteFailure(sqlite_err, _)
            if matches!(
                sqlite_err.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            ) =>
        {
            DbInfoRead::BusyOrError
        }
        rusqlite::Error::SqliteFailure(sqlite_err, _)
            if matches!(
                sqlite_err.code,
                rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt
            ) =>
        {
            DbInfoRead::NotScoutDb
        }
        _ => DbInfoRead::NotScoutDb,
    }
}

fn read_database_info_file_any(path: &Path) -> DbInfoRead {
    if !path.is_file() {
        return DbInfoRead::NotScoutDb;
    }
    let conn = match open_ro(path) {
        Ok(c) => c,
        Err(ref e) => return classify_sqlite_error(e),
    };
    let tables = match table_set(&conn) {
        Ok(t) => t,
        Err(ref e) => return classify_sqlite_error(e),
    };
    let uv: i64 = match conn.query_row("PRAGMA user_version", [], |r| r.get(0)) {
        Ok(v) => v,
        Err(ref e) => return classify_sqlite_error(e),
    };
    match is_legit_scene_scout_schema(&conn, &tables, uv) {
        Ok(true) => {}
        Ok(false) => return DbInfoRead::NotScoutDb,
        Err(ref e) => return classify_sqlite_error(e),
    }

    let size_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("database")
        .to_string();

    let mut meta: HashMap<String, String> = HashMap::new();
    if tables.contains("db_metadata") {
        if let Ok(mut stmt) = conn.prepare("SELECT key, value FROM db_metadata") {
            if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                for pair in rows.flatten() {
                    meta.insert(pair.0, pair.1);
                }
            }
        }
    }

    let mut media_roots: Vec<String> = Vec::new();
    if tables.contains("media_roots") {
        if let Ok(mut stmt) = conn.prepare("SELECT root_path FROM media_roots ORDER BY root_path") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                media_roots.extend(rows.flatten());
            }
        }
    }

    let has_v4_core = ["processed_videos", "scenes", "video_embeddings", "db_metadata", "preprocessing_configs"]
        .iter()
        .all(|t| tables.contains(*t));

    let (schema_version, schema_status) = if uv > 4 {
        (Some(uv as u32), "unsupported_newer".to_string())
    } else if has_v4_core {
        let sv = meta
            .get("schema_version")
            .and_then(|v| v.parse::<u32>().ok())
            .or(Some(4));
        (sv, "ready".to_string())
    } else {
        let inferred = if uv > 0 {
            uv as u32
        } else if tables.contains("scene_embeddings") {
            3
        } else if tables.contains("index_queue") {
            2
        } else {
            1
        };
        (Some(inferred), "needs_upgrade".to_string())
    };

    let mut video_count: u64 = 0;
    let mut scene_count: u64 = 0;
    let mut model_version = DEFAULT_MODEL_VERSION.to_string();

    if tables.contains("processed_videos") {
        let has_scene_count_col: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('processed_videos') WHERE name = 'scene_count'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);

        if has_scene_count_col {
            if let Ok((vc, sc)) = conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(scene_count), 0) FROM processed_videos",
                [],
                |r| {
                    let vc: i64 = r.get(0)?;
                    let sc: i64 = r.get(1)?;
                    Ok((vc.max(0) as u64, sc.max(0) as u64))
                },
            ) {
                video_count = vc;
                scene_count = sc;
            }
        } else {
            video_count = conn
                .query_row("SELECT COUNT(*) FROM processed_videos", [], |r| r.get::<_, i64>(0))
                .map(|v| v.max(0) as u64)
                .unwrap_or(0);
            if tables.contains("scenes") {
                scene_count = conn
                    .query_row("SELECT COUNT(*) FROM scenes", [], |r| r.get::<_, i64>(0))
                    .map(|v| v.max(0) as u64)
                    .unwrap_or(0);
            } else if tables.contains("scene_embeddings") {
                scene_count = conn
                    .query_row("SELECT COUNT(*) FROM scene_embeddings", [], |r| r.get::<_, i64>(0))
                    .map(|v| v.max(0) as u64)
                    .unwrap_or(0);
            }
        }

        if tables.contains("preprocessing_configs") {
            model_version = conn
                .query_row(
                    "SELECT pc.model_id FROM processed_videos pv JOIN preprocessing_configs pc ON pc.id = pv.config_id LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .or_else(|_| conn.query_row("SELECT model_id FROM preprocessing_configs LIMIT 1", [], |r| r.get(0)))
                .unwrap_or_else(|_| DEFAULT_MODEL_VERSION.to_string());
        } else if let Ok(mv) = conn.query_row("SELECT model_version FROM processed_videos LIMIT 1", [], |r| r.get::<_, String>(0)) {
            if !mv.is_empty() {
                model_version = mv;
            }
        }
    }

    let mut queue_pending_count: u64 = 0;
    let mut queue_failed_count: u64 = 0;
    if tables.contains("index_queue") {
        let has_status_col: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM pragma_table_info('index_queue') WHERE name = 'status'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if has_status_col {
            if let Ok((pend, fail)) = conn.query_row(
                "SELECT COALESCE(SUM(CASE WHEN status IN ('pending', 'processing') THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0)
                 FROM index_queue",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            ) {
                queue_pending_count = pend.max(0) as u64;
                queue_failed_count = fail.max(0) as u64;
            }
        } else if let Ok(total) = conn.query_row("SELECT COUNT(*) FROM index_queue", [], |r| r.get::<_, i64>(0)) {
            queue_pending_count = total.max(0) as u64;
        }
    }

    let clean_path = strip_verbatim_prefix(std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()));

    DbInfoRead::Found(Box::new(ScoutDatabase {
        name: stem,
        path: clean_path,
        video_count,
        scene_count,
        size_bytes,
        model_version,
        created_at: meta.remove("created_at"),
        database_id: meta.remove("database_id"),
        schema_version,
        schema_status,
        created_by_app: meta.remove("created_by_app"),
        created_by_version: meta.remove("created_by_version"),
        updated_by_app: meta.remove("updated_by_app"),
        updated_by_version: meta.remove("updated_by_version"),
        updated_at: meta.remove("updated_at"),
        media_roots,
        queue_pending_count,
        queue_failed_count,
    }))
}

pub(super) fn try_list_databases_v4(root: &str) -> Option<Vec<ScoutDatabase>> {
    let dir = Path::new(root);
    if !dir.is_dir() {
        return Some(Vec::new());
    }
    let entries = std::fs::read_dir(dir).ok()?;
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let is_apple_double = p
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("._"));
            !is_apple_double
                && p.is_file()
                && p.extension()
                    .and_then(|ext| ext.to_str())
                    .map(|ext| LISTED_SUFFIXES.contains(&ext.to_lowercase().as_str()))
                    .unwrap_or(false)
        })
        .collect();
    paths.sort();

    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(paths.len());
    for p in paths {
        let canon = std::fs::canonicalize(&p).unwrap_or_else(|_| p.clone());
        if !seen.insert(canon) {
            continue;
        }
        match read_database_info_file_any(&p) {
            DbInfoRead::Found(info) => out.push(*info),
            DbInfoRead::NotScoutDb => {}
            // Fall back to the CLI instead of silently omitting a locked/busy database
            DbInfoRead::BusyOrError => return None,
        }
    }
    Some(out)
}

pub(super) fn try_read_videos_v4(raw: &str, root: &str) -> Option<Vec<ScoutVideo>> {
    let resolved = resolve_db_path(raw, Path::new(root));
    if !resolved.is_file() {
        return None;
    }
    let conn = open_v4_ro(&resolved)?;
    let mut ranges_by_video: HashMap<i64, Vec<[u64; 2]>> = HashMap::new();
    if let Ok(mut scene_stmt) = conn.prepare(
        "SELECT video_id, start_time_ms, end_time_ms FROM scenes ORDER BY video_id, scene_index",
    ) {
        if let Ok(scene_rows) = scene_stmt.query_map([], |r| {
            let vid: i64 = r.get(0)?;
            let s_ms: i64 = r.get(1)?;
            let e_ms: i64 = r.get(2)?;
            Ok((vid, [s_ms.max(0) as u64, e_ms.max(0) as u64]))
        }) {
            for row in scene_rows.flatten() {
                ranges_by_video.entry(row.0).or_default().push(row.1);
            }
        }
    }
    let mut stmt = conn
        .prepare(
            "SELECT v.id, v.filepath, COALESCE(NULLIF(TRIM(v.status), ''), 'completed'),
                    COALESCE(v.modified_at, 0.0), COALESCE(v.scene_count, 0),
                    pc.model_id, pc.detector, pc.sampling_strategy, pc.sampling_config,
                    v.file_size, v.content_fingerprint, v.duration_ms, v.fps, v.width, v.height
             FROM processed_videos v
             LEFT JOIN preprocessing_configs pc ON pc.id = v.config_id
             ORDER BY v.id DESC",
        )
        .ok()?;

    let rows = stmt
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let filepath: String = r.get(1)?;
            let name = cross_os_file_name(&filepath);
            let scene_count: i64 = r.get(4)?;
            let raw_cfg: Option<String> = r.get(8)?;
            let sampling_config = raw_cfg.and_then(|s| serde_json::from_str(&s).ok());
            let file_size: Option<i64> = r.get(9)?;
            let width: Option<i64> = r.get(13)?;
            let height: Option<i64> = r.get(14)?;

            Ok(ScoutVideo {
                id,
                filepath,
                name,
                scene_count: scene_count.max(0) as u64,
                status: r.get(2)?,
                modified_at: r.get(3)?,
                model_id: r.get(5)?,
                detector: r.get(6)?,
                sampling_strategy: r.get(7)?,
                sampling_config,
                file_size: file_size.and_then(|n| u64::try_from(n).ok()),
                content_fingerprint: r.get(10)?,
                duration_ms: r.get(11)?,
                fps: r.get(12)?,
                width: width.and_then(|n| u32::try_from(n).ok()),
                height: height.and_then(|n| u32::try_from(n).ok()),
                scene_ranges: ranges_by_video.remove(&id).unwrap_or_default(),
            })
        })
        .ok()?;

    let mut videos = Vec::new();
    for v in rows {
        videos.push(v.ok()?);
    }
    Some(videos)
}

/// Reads every v4 database natively, returning `(resolved, unresolved)` so a single legacy pre-v4 DB
/// never strips rich v4 metadata from the rest of the batch.
pub(super) fn try_read_videos_batch_v4(
    root: &str,
    databases: &[String],
) -> (HashMap<String, Vec<ScoutVideo>>, Vec<String>) {
    let mut out = HashMap::with_capacity(databases.len());
    let mut unresolved = Vec::new();
    for raw in databases {
        let resolved = resolve_db_path(raw, Path::new(root));
        if !resolved.is_file() {
            out.insert(raw.clone(), Vec::new());
            continue;
        }
        if let Some(videos) = try_read_videos_v4(raw, root) {
            out.insert(raw.clone(), videos);
        } else {
            unresolved.push(raw.clone());
        }
    }
    (out, unresolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_v4_fixture(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE db_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE media_roots (root_path TEXT PRIMARY KEY, added_at TEXT NOT NULL);
             CREATE TABLE preprocessing_configs (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 model_id TEXT NOT NULL,
                 detector TEXT NOT NULL,
                 sampling_strategy TEXT NOT NULL,
                 sampling_config TEXT NOT NULL
             );
             CREATE TABLE scenes (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 video_id INTEGER NOT NULL,
                 scene_index INTEGER NOT NULL,
                 start_time_ms INTEGER NOT NULL,
                 end_time_ms INTEGER NOT NULL
             );
             CREATE TABLE video_embeddings (
                 video_id INTEGER PRIMARY KEY,
                 scene_count INTEGER NOT NULL,
                 vector_count INTEGER NOT NULL,
                 dim INTEGER NOT NULL,
                 dtype TEXT NOT NULL,
                 embeddings BLOB NOT NULL,
                 scene_map BLOB
             );
             CREATE TABLE processed_videos (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 filepath TEXT UNIQUE NOT NULL,
                 modified_at REAL NOT NULL,
                 status TEXT NOT NULL,
                 scene_count INTEGER NOT NULL,
                 config_id INTEGER,
                 file_size INTEGER,
                 content_fingerprint TEXT,
                 duration_ms INTEGER,
                 fps REAL,
                 width INTEGER,
                 height INTEGER
             );
             INSERT INTO db_metadata VALUES ('database_id', '11111111-2222-3333-4444-555555555555');
             INSERT INTO db_metadata VALUES ('schema_version', '4');
             INSERT INTO db_metadata VALUES ('created_by_app', 'amverge');
             INSERT INTO db_metadata VALUES ('created_by_version', '2.0.5');
             INSERT INTO db_metadata VALUES ('created_at', '2026-11-24T00:00:00Z');
             INSERT INTO media_roots VALUES ('D:/Anime/Frieren', '2026-11-24T00:00:00Z');
             INSERT INTO preprocessing_configs VALUES (1, 'google/siglip2-so400m-patch16-naflex', 'precut', 'first_or_midpoint_v1', '{\"frames_per_scene\":1}');
             INSERT INTO processed_videos VALUES (1, 'D:/Anime/Frieren/ep01.mkv', 100.0, 'completed', 420, 1, 500000, 'blake2b_sample_v1:abcd', 1440000, 23.976, 1920, 1080);
             PRAGMA user_version = 4;",
        )
        .unwrap();
    }

    #[test]
    fn reads_v4_database_info_and_videos_natively() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("frieren.scoutdb");
        create_v4_fixture(&db);

        let root = tmp.path().to_string_lossy().to_string();
        let listed = try_list_databases_v4(&root).expect("v4 listing should succeed");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "frieren");
        assert_eq!(listed[0].video_count, 1);
        assert_eq!(listed[0].scene_count, 420);
        assert_eq!(listed[0].created_by_app.as_deref(), Some("amverge"));
        assert_eq!(listed[0].media_roots, vec!["D:/Anime/Frieren"]);

        let videos = try_read_videos_v4(db.to_str().unwrap(), &root).expect("v4 videos should succeed");
        assert_eq!(videos.len(), 1);
        assert_eq!(videos[0].name, "ep01.mkv");
        assert_eq!(videos[0].detector.as_deref(), Some("precut"));
        assert_eq!(videos[0].width, Some(1920));
    }

    #[test]
    fn reads_legacy_v3_and_v5_metadata_without_mutation() {
        let tmp = tempfile::tempdir().unwrap();
        let db3 = tmp.path().join("old_v3.scoutdb");
        let conn = Connection::open(&db3).unwrap();
        conn.execute_batch(
            "CREATE TABLE processed_videos (id INTEGER PRIMARY KEY, filepath TEXT UNIQUE, model_version TEXT);
             CREATE TABLE scene_embeddings (id INTEGER PRIMARY KEY, video_id INTEGER, scene_index INTEGER);
             INSERT INTO processed_videos VALUES (1, 'D:/ep1.mkv', 'google/siglip2-so400m-patch16-naflex');
             INSERT INTO scene_embeddings VALUES (1, 1, 0);
             PRAGMA user_version = 3;",
        )
        .unwrap();
        drop(conn);

        let db5 = tmp.path().join("future_v5.scoutdb");
        let conn5 = Connection::open(&db5).unwrap();
        conn5
            .execute_batch(
                "CREATE TABLE db_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE processed_videos (id INTEGER PRIMARY KEY, filepath TEXT UNIQUE, scene_count INTEGER DEFAULT 0);
                 INSERT INTO db_metadata VALUES ('schema_version', '5'), ('updated_by_app', 'scene-scout'), ('updated_by_version', '1.5.0');
                 PRAGMA user_version = 5;",
            )
            .unwrap();
        drop(conn5);

        let root = tmp.path().to_string_lossy().to_string();
        let listed = try_list_databases_v4(&root).expect("mixed root listing should succeed natively");
        assert_eq!(listed.len(), 2);

        let v5 = listed.iter().find(|d| d.name == "future_v5").unwrap();
        assert_eq!(v5.schema_status, "unsupported_newer");
        assert_eq!(v5.schema_version, Some(5));
        assert_eq!(v5.updated_by_app.as_deref(), Some("scene-scout"));
        assert_eq!(v5.updated_by_version.as_deref(), Some("1.5.0"));

        let v3 = listed.iter().find(|d| d.name == "old_v3").unwrap();
        assert_eq!(v3.schema_status, "needs_upgrade");
        assert_eq!(v3.schema_version, Some(3));
        assert_eq!(v3.video_count, 1);
        assert_eq!(v3.scene_count, 1);

        assert!(try_read_videos_v4(db3.to_str().unwrap(), &root).is_none());
        assert!(try_read_videos_v4(db5.to_str().unwrap(), &root).is_none());
    }

    #[test]
    fn treats_null_or_blank_video_status_as_completed() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("null_status.scoutdb");
        create_v4_fixture(&db);
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "ALTER TABLE processed_videos RENAME TO pv_old;
                 CREATE TABLE processed_videos (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     filepath TEXT UNIQUE NOT NULL,
                     modified_at REAL NOT NULL,
                     status TEXT,
                     scene_count INTEGER NOT NULL,
                     config_id INTEGER,
                     file_size INTEGER,
                     content_fingerprint TEXT,
                     duration_ms INTEGER,
                     fps REAL,
                     width INTEGER,
                     height INTEGER
                 );
                 INSERT INTO processed_videos VALUES (1, 'D:/Anime/Frieren/ep01.mkv', 100.0, NULL, 420, 1, NULL, NULL, NULL, NULL, NULL, NULL);
                 INSERT INTO processed_videos VALUES (2, 'D:/Anime/Frieren/ep02.mkv', 101.0, '  ', 300, 1, NULL, NULL, NULL, NULL, NULL, NULL);
                 DROP TABLE pv_old;",
            )
            .unwrap();
        }
        let root = tmp.path().to_string_lossy().to_string();
        let videos = try_read_videos_v4(db.to_str().unwrap(), &root).expect("v4 videos should read");
        assert_eq!(videos.len(), 2);
        assert!(videos.iter().all(|v| v.status == "completed"));
    }

    #[test]
    fn validates_supported_scene_scout_extensions_and_rejects_invalid_files() {
        let tmp = tempfile::tempdir().unwrap();

        for ext in ["scoutdb", "db", "scdb", "sqlite", "sqlite3"] {
            let db = tmp.path().join(format!("valid.{ext}"));
            create_v4_fixture(&db);
            let info = validate_database_file(db.to_str().unwrap())
                .unwrap_or_else(|e| panic!("expected .{ext} fixture to validate: {e}"));
            assert_eq!(info.schema_status, "ready");
            assert_eq!(info.video_count, 1);
            assert_eq!(info.scene_count, 420);
        }

        let legacy = tmp.path().join("legacy.scoutdb");
        let legacy_conn = Connection::open(&legacy).unwrap();
        legacy_conn
            .execute_batch(
                "CREATE TABLE processed_videos (id INTEGER PRIMARY KEY, filepath TEXT UNIQUE, model_version TEXT);
                 CREATE TABLE scene_embeddings (
                     id INTEGER PRIMARY KEY,
                     video_id INTEGER,
                     scene_index INTEGER,
                     start_time_ms INTEGER,
                     end_time_ms INTEGER,
                     embedding BLOB
                 );
                 PRAGMA user_version = 3;",
            )
            .unwrap();
        drop(legacy_conn);
        let legacy_info =
            validate_database_file(legacy.to_str().unwrap()).expect("legacy v3 should validate");
        assert_eq!(legacy_info.schema_status, "needs_upgrade");

        let fake_text = tmp.path().join("fake.scoutdb");
        std::fs::write(&fake_text, "not a sqlite database").unwrap();
        assert!(validate_database_file(fake_text.to_str().unwrap()).is_err());

        let unrelated = tmp.path().join("other.db");
        let other_conn = Connection::open(&unrelated).unwrap();
        other_conn.execute_batch("CREATE TABLE foo (id INTEGER);").unwrap();
        drop(other_conn);
        assert!(validate_database_file(unrelated.to_str().unwrap()).is_err());

        let generic_scenes = tmp.path().join("generic_scenes.db");
        let gs_conn = Connection::open(&generic_scenes).unwrap();
        gs_conn
            .execute_batch("CREATE TABLE scenes (id INTEGER PRIMARY KEY, name TEXT);")
            .unwrap();
        drop(gs_conn);
        assert!(validate_database_file(generic_scenes.to_str().unwrap()).is_err());

        let missing = tmp.path().join("missing.scoutdb");
        assert!(validate_database_file(missing.to_str().unwrap()).is_err());
        assert!(validate_database_file(tmp.path().to_str().unwrap()).is_err());
    }

    #[test]
    fn lists_sqlite_extensions_and_resolves_bare_filenames_under_root() {
        let tmp = tempfile::tempdir().unwrap();
        let db_sqlite = tmp.path().join("anime.sqlite");
        let db_sqlite3 = tmp.path().join("clips.sqlite3");
        create_v4_fixture(&db_sqlite);
        create_v4_fixture(&db_sqlite3);

        let root_str = tmp.path().to_string_lossy().to_string();
        let listed = try_list_databases_v4(&root_str).expect("should list sqlite/sqlite3");
        let names: HashSet<String> = listed.into_iter().map(|d| d.name).collect();
        assert!(names.contains("anime"));
        assert!(names.contains("clips"));

        let resolved = resolve_db_path("anime.sqlite", tmp.path());
        assert_eq!(resolved, std::fs::canonicalize(&db_sqlite).unwrap());
        let missing = resolve_db_path("not_created_yet.scoutdb", tmp.path());
        assert_eq!(missing, tmp.path().join("not_created_yet.scoutdb"));
    }

    #[test]
    fn reads_v4_videos_with_null_modified_at_and_scene_count_and_windows_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("nullable.scoutdb");
        create_v4_fixture(&db);
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "ALTER TABLE processed_videos RENAME TO pv_old;
                 CREATE TABLE processed_videos (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     filepath TEXT UNIQUE NOT NULL,
                     modified_at REAL,
                     status TEXT,
                     scene_count INTEGER,
                     config_id INTEGER,
                     file_size INTEGER,
                     content_fingerprint TEXT,
                     duration_ms INTEGER,
                     fps REAL,
                     width INTEGER,
                     height INTEGER
                 );
                 INSERT INTO processed_videos VALUES (1, 'D:\\Anime\\Frieren\\ep01.mkv', NULL, NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL);
                 DROP TABLE pv_old;",
            )
            .unwrap();
        }
        let root = tmp.path().to_string_lossy().to_string();
        let videos = try_read_videos_v4(db.to_str().unwrap(), &root).expect("null columns should default cleanly");
        assert_eq!(videos.len(), 1);
        assert_eq!(videos[0].name, "ep01.mkv");
        assert_eq!(videos[0].modified_at, 0.0);
        assert_eq!(videos[0].scene_count, 0);
    }

    #[test]
    fn batch_read_keeps_v4_metadata_when_legacy_db_is_present() {
        let tmp = tempfile::tempdir().unwrap();
        let v4_db = tmp.path().join("modern.scoutdb");
        create_v4_fixture(&v4_db);
        let v3_db = tmp.path().join("legacy.scoutdb");
        {
            let conn = Connection::open(&v3_db).unwrap();
            conn.execute_batch(
                "CREATE TABLE processed_videos (id INTEGER PRIMARY KEY, filepath TEXT UNIQUE);
                 CREATE TABLE scene_embeddings (id INTEGER PRIMARY KEY, video_id INTEGER);
                 PRAGMA user_version = 3;",
            )
            .unwrap();
        }
        let root = tmp.path().to_string_lossy().to_string();
        let (resolved, unresolved) = try_read_videos_batch_v4(
            &root,
            &[
                v4_db.to_string_lossy().to_string(),
                v3_db.to_string_lossy().to_string(),
            ],
        );
        assert_eq!(resolved.len(), 1);
        assert_eq!(
            resolved[&v4_db.to_string_lossy().to_string()][0].detector.as_deref(),
            Some("precut")
        );
        assert_eq!(unresolved, vec![v3_db.to_string_lossy().to_string()]);
    }

    #[test]
    fn skips_thumbs_db_corrupt_files_and_appledouble_entries_without_falling_back() {
        let tmp = tempfile::tempdir().unwrap();
        let valid_db = tmp.path().join("frieren.scoutdb");
        create_v4_fixture(&valid_db);

        // Windows Explorer Thumbs.db (OLE Compound File header, not SQLite)
        std::fs::write(
            tmp.path().join("Thumbs.db"),
            b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1not a sqlite database at all",
        )
        .unwrap();

        // macOS AppleDouble resource fork (non-SQLite bytes)
        std::fs::write(
            tmp.path().join("._foo.scoutdb"),
            b"\x00\x05\x16\x07\x00\x02\x00\x00Mac OS X        ",
        )
        .unwrap();

        // AppleDouble prefix must be skipped even if its contents happen to be valid SQLite
        create_v4_fixture(&tmp.path().join("._valid_shadow.scoutdb"));

        // Corrupt SQLite file (valid header prefix + garbage page payload)
        let mut corrupt = b"SQLite format 3\0".to_vec();
        corrupt.extend_from_slice(&[0xFF; 4096]);
        std::fs::write(tmp.path().join("broken.sqlite"), &corrupt).unwrap();

        let root = tmp.path().to_string_lossy().to_string();
        let listed = try_list_databases_v4(&root)
            .expect("non-SQLite/AppleDouble/corrupt files must not force CLI fallback");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "frieren");

        assert!(matches!(
            classify_sqlite_error(&rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
                None,
            )),
            DbInfoRead::BusyOrError
        ));
        assert!(matches!(
            classify_sqlite_error(&rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_LOCKED),
                None,
            )),
            DbInfoRead::BusyOrError
        ));
        assert!(matches!(
            classify_sqlite_error(&rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_NOTADB),
                None,
            )),
            DbInfoRead::NotScoutDb
        ));
        assert!(matches!(
            classify_sqlite_error(&rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
                None,
            )),
            DbInfoRead::NotScoutDb
        ));
    }
}
