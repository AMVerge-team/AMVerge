//! capped, least-recently-used cache of playable previews for files the app does not own (scout ranges, flow picks)

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager};

use crate::utils::logging::console_log;

/// past this the least recently used previews are deleted
const MAX_CACHE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_WEBP_CACHE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_FILMSTRIP_CACHE_BYTES: u64 = 128 * 1024 * 1024;

/// a temp file this old belongs to an encode that died, not one still running
const STALE_TMP_AGE: Duration = Duration::from_secs(60 * 60);

struct ResetFlag(&'static AtomicBool);

impl Drop for ResetFlag {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub(crate) fn preview_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("No cache directory: {e}"))?
        .join("scene_range_previews");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create preview cache: {e}"))?;
    Ok(dir)
}

/// Ephemeral preview cache directories cleared by `clear_preview_cache` and
/// sized by `preview_cache_size`. Intentionally excludes `clip_thumbs` because
/// `extract_clip_thumbnail` paths are persisted directly into `episodes.json`.
fn all_preview_cache_dirs_for(
    primary: PathBuf,
    cache_root: Option<PathBuf>,
    data_root: Option<PathBuf>,
) -> Vec<PathBuf> {
    let mut dirs = vec![primary];
    if let Some(cache_root) = cache_root {
        dirs.push(cache_root.join("filmstrips"));
    }
    if let Some(data_root) = data_root {
        dirs.push(data_root.join("preview_webp_cache"));
    }
    dirs
}

fn all_preview_cache_dirs(app: &AppHandle) -> Result<Vec<PathBuf>, String> {
    Ok(all_preview_cache_dirs_for(
        preview_cache_dir(app)?,
        app.path().app_cache_dir().ok(),
        app.path().app_data_dir().ok(),
    ))
}

/// marks a cached preview as just used, so pruning keeps it longest
pub(crate) fn touch(path: &Path) {
    #[cfg(windows)]
    let opened = {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_WRITE_ATTRIBUTES succeeds even while WebView2 holds the file open for reading
        const FILE_WRITE_ATTRIBUTES: u32 = 0x0000_0100;
        std::fs::OpenOptions::new()
            .access_mode(FILE_WRITE_ATTRIBUTES)
            .open(path)
    };
    #[cfg(not(windows))]
    let opened = std::fs::File::open(path);

    if let Ok(file) = opened {
        let _ = file.set_modified(SystemTime::now());
    }
}

struct Entry {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    in_progress: bool,
}

fn entries(dir: &Path) -> Vec<Entry> {
    let Ok(read) = std::fs::read_dir(dir) else { return Vec::new() };
    read.flatten()
        .filter_map(|item| {
            let meta = item.metadata().ok().filter(|m| m.is_file())?;
            let path = item.path();
            let lossy = path.to_string_lossy();
            let in_progress = lossy.ends_with(".tmp.mp4")
                || lossy.ends_with(".tmp.webp")
                || lossy.ends_with(".tmp.jpg")
                || lossy.ends_with(".concat.txt");
            Some(Entry { size: meta.len(), modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), path, in_progress })
        })
        .collect()
}

fn total_size(dir: &Path) -> u64 {
    entries(dir).iter().map(|e| e.size).sum()
}

/// deletes dead temp files, then the least recently used previews until the folder fits the cap
fn prune(dir: &Path, max_bytes: u64) {
    let now = SystemTime::now();
    let mut total = 0u64;
    let mut done: Vec<Entry> = Vec::new();
    for entry in entries(dir) {
        let age = now.duration_since(entry.modified).unwrap_or_default();
        if entry.in_progress && age > STALE_TMP_AGE {
            let _ = std::fs::remove_file(&entry.path);
            continue;
        }
        total += entry.size;
        if !entry.in_progress {
            done.push(entry);
        }
    }
    if total <= max_bytes {
        return;
    }

    done.sort_by_key(|e| e.modified);
    let before = total;
    for entry in done {
        if total <= max_bytes {
            break;
        }
        // a preview the webview has open cannot be deleted on windows; it stays and the next one goes
        if std::fs::remove_file(&entry.path).is_ok() {
            total -= entry.size;
        }
    }
    console_log("PREVIEW|cache", &format!("pruned {} MB, {} MB left", (before - total) >> 20, total >> 20));
}

fn prune_dir_in_background(dir: PathBuf, max_bytes: u64, flag: &'static AtomicBool) {
    if flag.swap(true, Ordering::AcqRel) {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = ResetFlag(flag);
        prune(&dir, max_bytes);
    });
}

/// set while a prune runs, so a burst of new previews scans the folder once, not once each
static PRUNING: AtomicBool = AtomicBool::new(false);
static WEBP_PRUNING: AtomicBool = AtomicBool::new(false);
static FILMSTRIP_PRUNING: AtomicBool = AtomicBool::new(false);

/// prunes on a blocking thread without making the caller wait
pub(crate) fn prune_in_background(app: &AppHandle) {
    if let Ok(dir) = preview_cache_dir(app) {
        prune_dir_in_background(dir, MAX_CACHE_BYTES, &PRUNING);
    }
    if let Ok(data_dir) = app.path().app_data_dir() {
        let webp_dir = data_dir.join("preview_webp_cache");
        if webp_dir.is_dir() {
            prune_webp_dir_in_background(webp_dir);
        }
    }
}

pub(crate) fn prune_webp_dir_in_background(dir: PathBuf) {
    prune_dir_in_background(dir, MAX_WEBP_CACHE_BYTES, &WEBP_PRUNING);
}

pub(crate) fn prune_filmstrips_in_background(dir: PathBuf) {
    prune_dir_in_background(dir, MAX_FILMSTRIP_CACHE_BYTES, &FILMSTRIP_PRUNING);
}

fn clear_cache_dirs(dirs: &[PathBuf]) -> u64 {
    for dir in dirs {
        for entry in entries(dir).into_iter().filter(|e| !e.in_progress) {
            let _ = std::fs::remove_file(&entry.path);
        }
    }
    dirs.iter().map(|d| total_size(d)).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(dir: &Path, name: &str, bytes: usize, age_secs: u64) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, vec![0u8; bytes]).unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(age_secs)).unwrap();
        path
    }

    #[test]
    fn prunes_oldest_first_and_spares_running_encodes() {
        let dir = std::env::temp_dir().join(format!("amverge-cache-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let oldest = file(&dir, "a.mp4", 100, 300);
        let middle = file(&dir, "b.mp4", 100, 200);
        let newest = file(&dir, "c.mp4", 100, 100);
        let running = file(&dir, "d.tmp.mp4", 100, 10);
        let dead = file(&dir, "e.tmp.mp4", 100, 2 * 60 * 60);

        // 400 bytes count (the dead temp file is just removed), so two finished files must go
        prune(&dir, 250);

        assert!(!dead.exists(), "a temp file from a dead encode is removed");
        assert!(!oldest.exists() && !middle.exists(), "the least recently used go first");
        assert!(newest.exists(), "the newest preview stays");
        assert!(running.exists(), "an encode still running is never touched");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn touch_updates_mtime_and_reset_flag_recovers_after_panic() {
        let tmp = tempfile::tempdir().unwrap();
        let target = file(tmp.path(), "sample.mp4", 16, 600);
        let before = std::fs::metadata(&target).unwrap().modified().unwrap();
        touch(&target);
        let after = std::fs::metadata(&target).unwrap().modified().unwrap();
        assert!(after > before);

        static TEST_FLAG: AtomicBool = AtomicBool::new(true);
        let _ = std::panic::catch_unwind(|| {
            let _guard = ResetFlag(&TEST_FLAG);
            panic!("simulated prune panic");
        });
        assert!(!TEST_FLAG.load(Ordering::Acquire));
    }

    #[test]
    fn preview_cache_dirs_exclude_persisted_clip_thumbs() {
        let tmp = tempfile::tempdir().unwrap();
        let cache_root = tmp.path().join("cache");
        let data_root = tmp.path().join("data");
        let primary = cache_root.join("scene_range_previews");

        let dirs = all_preview_cache_dirs_for(
            primary.clone(),
            Some(cache_root.clone()),
            Some(data_root.clone()),
        );
        assert!(dirs.contains(&primary));
        assert!(dirs.contains(&cache_root.join("filmstrips")));
        assert!(dirs.contains(&data_root.join("preview_webp_cache")));
        assert!(
            !dirs.contains(&cache_root.join("clip_thumbs")),
            "clip_thumbs holds persisted trimmed/split thumbnails and must never be bulk-cleared"
        );
    }

    #[test]
    fn clear_cache_dirs_spares_active_concat_and_tmp_and_keeps_clip_thumbs() {
        let tmp = tempfile::tempdir().unwrap();
        let cache_root = tmp.path().join("cache");
        let data_root = tmp.path().join("data");
        let primary = cache_root.join("scene_range_previews");
        let filmstrips = cache_root.join("filmstrips");
        let clip_thumbs = cache_root.join("clip_thumbs");
        let webp_cache = data_root.join("preview_webp_cache");

        for d in [&primary, &filmstrips, &clip_thumbs, &webp_cache] {
            std::fs::create_dir_all(d).unwrap();
        }

        let finished_mp4 = file(&primary, "done.mp4", 120, 60);
        let active_tmp_mp4 = file(&primary, "merged_abc.tmp.mp4", 64, 5);
        let active_concat = file(&primary, "merged_abc.1234.concat.txt", 48, 5);
        let finished_strip = file(&filmstrips, "fs_deadbeef.jpg", 90, 60);
        let active_strip_tmp = file(&filmstrips, "fs_live.1.2.tmp.jpg", 32, 5);
        let finished_webp = file(&webp_cache, "scene_1.webp", 200, 60);
        let active_webp_tmp = file(&webp_cache, "scene_2.1.2.tmp.webp", 40, 5);
        let persisted_thumb = file(&clip_thumbs, "th_trimmed.jpg", 80, 600);

        let dirs = all_preview_cache_dirs_for(primary, Some(cache_root), Some(data_root));
        let remaining = clear_cache_dirs(&dirs);

        assert!(!finished_mp4.exists());
        assert!(!finished_strip.exists());
        assert!(!finished_webp.exists());
        assert!(active_tmp_mp4.exists(), "in-flight .tmp.mp4 must survive clear");
        assert!(active_concat.exists(), "active .concat.txt must survive clear");
        assert!(active_strip_tmp.exists(), "in-flight .tmp.jpg must survive clear");
        assert!(active_webp_tmp.exists(), "in-flight .tmp.webp must survive clear");
        assert!(persisted_thumb.exists(), "persisted clip_thumbs must never be deleted");
        assert_eq!(remaining, 64 + 48 + 32 + 40);
    }

    #[test]
    fn prune_spares_fresh_concat_list_and_removes_stale_concat_list() {
        let tmp = tempfile::tempdir().unwrap();
        let active_concat = file(tmp.path(), "merged_live.1.concat.txt", 100, 10);
        let stale_concat = file(tmp.path(), "merged_dead.2.concat.txt", 100, 2 * 60 * 60);
        let old_mp4 = file(tmp.path(), "old.mp4", 100, 300);

        prune(tmp.path(), 50);

        assert!(active_concat.exists(), "active concat list must not be evicted");
        assert!(!stale_concat.exists(), "stale concat list from crashed merge should be cleaned");
        assert!(!old_mp4.exists(), "finished preview over cap should be evicted");
    }
}

/// bytes the preview cache holds, for settings
#[tauri::command]
pub async fn preview_cache_size(app: AppHandle) -> Result<u64, String> {
    let dirs = all_preview_cache_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || dirs.iter().map(|d| total_size(d)).sum())
        .await
        .map_err(|e| format!("cache size task failed: {e}"))
}

/// deletes every finished preview and returns the bytes left (encodes still running, files in use)
#[tauri::command]
pub async fn clear_preview_cache(app: AppHandle) -> Result<u64, String> {
    let dirs = all_preview_cache_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || clear_cache_dirs(&dirs))
        .await
        .map_err(|e| format!("cache clear task failed: {e}"))
}
