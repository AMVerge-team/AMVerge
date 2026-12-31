use std::collections::{BTreeSet, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tauri::{AppHandle, Emitter, Manager, State};
use tokio::task::JoinSet;

#[cfg(unix)]
use std::os::unix::process::CommandExt;

use crate::state::{ActiveFfmpegPids, PreviewProxyLocks, ProxyLockMap, WebpFingerprintCache};
use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::logging::console_log;
use crate::utils::paths::{file_name_only, resolve_episodes_storage_dir, sanitize_episode_cache_id};
use crate::utils::process::{apply_no_window, bind_to_app_lifetime};

use super::cache::{prune_webp_dir_in_background, touch};
use super::fingerprint::{
    cached_fingerprint, preview_cache_key_with_fingerprint, sanitize_scene_time_window,
    FingerprintCache,
};
use super::types::{
    SceneWebpBatchItem, SceneWebpBatchResult, SceneWebpJob, SceneWebpReadyPayload, SceneWebpResult,
};

pub(crate) const SCENE_WEBP_MAX_CONCURRENCY: usize = 8;
/// Minimum byte length of a RIFF WEBP container header ("RIFF" + 4B size + "WEBP").
const MIN_WEBP_BYTES: u64 = 12;

struct PidGuard {
    pids: Arc<Mutex<Vec<u32>>>,
    pid: u32,
}

impl Drop for PidGuard {
    fn drop(&mut self) {
        if let Ok(mut list) = self.pids.lock() {
            list.retain(|p| *p != self.pid);
        }
    }
}

pub(crate) fn is_valid_webp_file(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut header = [0u8; 12];
    file.read_exact(&mut header).is_ok()
        && &header[0..4] == b"RIFF"
        && &header[8..12] == b"WEBP"
}

pub(crate) fn scene_webp_concurrency() -> usize {
    std::thread::available_parallelism()
        .map(|n| (n.get() / 2).max(2))
        .unwrap_or(2)
        .min(SCENE_WEBP_MAX_CONCURRENCY)
}

fn resolve_scene_webp_cache_base_path(
    app: &AppHandle,
    episode_cache_id: Option<&str>,
    custom_path: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(raw_id) = episode_cache_id {
        let id = sanitize_episode_cache_id(raw_id)?;
        let episode_dir = resolve_episodes_storage_dir(app, custom_path)?.join(id);
        // a deleted episode's encodes still in flight must not recreate its folder
        if !episode_dir.is_dir() {
            return Err("Episode was deleted".to_string());
        }
        Ok(episode_dir.join("scenes"))
    } else {
        Ok(app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("preview_webp_cache"))
    }
}

pub(crate) fn resolve_scene_webp_cache_base(
    app: &AppHandle,
    episode_cache_id: Option<&str>,
    custom_path: Option<&str>,
) -> Result<PathBuf, String> {
    let base = resolve_scene_webp_cache_base_path(app, episode_cache_id, custom_path)?;
    std::fs::create_dir_all(&base)
        .map_err(|e| format!("Failed to create WebP cache directory '{}': {e}", base.display()))?;
    Ok(base)
}

fn publish_file(tmp_path: &Path, dest_path: &Path, label: &str) -> Result<(), String> {
    if std::fs::rename(tmp_path, dest_path).is_ok() {
        return Ok(());
    }
    match std::fs::remove_file(dest_path) {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to remove existing {label}: {e}")),
    }
    if let Err(e) = std::fs::rename(tmp_path, dest_path) {
        std::fs::copy(tmp_path, dest_path)
            .map_err(|copy_err| format!("Failed to publish {label} (rename={e}, copy={copy_err})"))?;
        let _ = std::fs::remove_file(tmp_path);
    }
    Ok(())
}

fn touch_cache_pair(webp_path: &Path, poster_jpg_path: &Path) {
    touch(webp_path);
    if poster_jpg_path.is_file() {
        touch(poster_jpg_path);
    }
}

pub(crate) async fn generate_scene_webp_inner(
    app: AppHandle,
    proxy_locks: ProxyLockMap,
    ffmpeg_pids: Arc<Mutex<Vec<u32>>>,
    fingerprint_cache: FingerprintCache,
    scene_id: String,
    source_path: String,
    start: f64,
    end: f64,
    fps: Option<u32>,
    episode_cache_id: Option<String>,
    custom_path: Option<String>,
    kind: Option<String>,
) -> Result<SceneWebpResult, String> {
    let is_poster = kind.as_deref() == Some("poster");
    let frame_rate = fps.unwrap_or(8).clamp(1, 24);
    let (safe_start, safe_end, duration) = sanitize_scene_time_window(start, end);

    let input_path = PathBuf::from(&source_path);
    let app_for_prep = app.clone();
    let fp_cache_for_prep = fingerprint_cache.clone();
    let input_for_prep = input_path.clone();
    let ep_for_prep = episode_cache_id.clone();
    let custom_for_prep = custom_path.clone();

    let (base, key) = tokio::task::spawn_blocking(move || -> Result<(PathBuf, String), String> {
        if !input_for_prep.is_file() {
            return Err(format!(
                "Scene source is missing or not a file: {}",
                input_for_prep.display()
            ));
        }
        let fingerprint = cached_fingerprint(&fp_cache_for_prep, &input_for_prep)?;
        let key = preview_cache_key_with_fingerprint(
            &fingerprint,
            safe_start,
            safe_end,
            frame_rate,
            is_poster,
        );
        let base = resolve_scene_webp_cache_base(
            &app_for_prep,
            ep_for_prep.as_deref(),
            custom_for_prep.as_deref(),
        )?;
        Ok((base, key))
    })
    .await
    .map_err(|e| format!("WebP prep task panicked: {e}"))??;

    let prefix = if is_poster { "poster" } else { "scene" };
    let webp_path = base.join(format!("{prefix}_{key}.webp"));
    let poster_jpg_path = webp_path.with_extension("jpg");

    let lock_key = webp_path.to_string_lossy().to_string();
    let clip_lock = {
        let mut map = proxy_locks.lock().await;
        map.retain(|_, v| Arc::strong_count(v) > 1);
        map.entry(lock_key)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = clip_lock.lock().await;

    let is_global_cache = episode_cache_id.is_none();
    let webp_check = webp_path.clone();
    let poster_check = poster_jpg_path.clone();
    let cache_hit = tokio::task::spawn_blocking(move || {
        let has_webp = is_valid_webp_file(&webp_check);
        let has_companion = is_poster || poster_check.is_file();
        if has_webp && has_companion {
            if is_global_cache {
                touch_cache_pair(&webp_check, &poster_check);
            }
            true
        } else {
            false
        }
    })
    .await
    .unwrap_or(false);

    if cache_hit {
        return Ok(SceneWebpResult {
            scene_id,
            path: webp_path.to_string_lossy().to_string(),
            duration,
            cached: true,
        });
    }

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let vf = if is_poster {
        "scale=-2:240:flags=fast_bilinear".to_string()
    } else {
        format!("fps={frame_rate},scale=-2:240:flags=fast_bilinear")
    };

    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let pid_self = std::process::id();
    let webp_tmp_path = base.join(format!("{prefix}_{key}.{pid_self}.{nonce}.tmp.webp"));
    let poster_tmp_path = base.join(format!("{prefix}_{key}.{pid_self}.{nonce}.tmp.jpg"));

    let ffmpeg_clone = ffmpeg.clone();
    let input = input_path.clone();
    let output = webp_tmp_path.clone();
    let poster_output = poster_tmp_path.clone();
    let final_webp = webp_path.clone();
    let final_poster = poster_jpg_path.clone();
    let pids = ffmpeg_pids.clone();

    let encode_started = Instant::now();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let write_companion_jpg = !is_poster && !final_poster.is_file();
        let mut cmd = Command::new(&ffmpeg_clone);
        apply_no_window(&mut cmd);
        #[cfg(not(windows))]
        cmd.process_group(0);
        const PRE_SEEK_OFFSET: f64 = 0.5;
        let pre_seek = (safe_start - PRE_SEEK_OFFSET).max(0.0);
        let post_seek = safe_start - pre_seek;

        cmd.args(["-y"]);
        if pre_seek > 0.0 {
            cmd.args(["-ss", &format!("{pre_seek:.3}")]);
        }
        cmd.arg("-i");
        cmd.arg(&input);
        cmd.args(["-ss", &format!("{post_seek:.3}")]);
        if is_poster {
            cmd.args([
                "-frames:v",
                "1",
                "-an",
                "-vf",
                &vf,
                "-c:v",
                "libwebp",
                "-threads",
                "2",
                "-lossless",
                "0",
                "-compression_level",
                "4",
                "-q:v",
                "70",
            ]);
            cmd.arg(&output);
        } else {
            cmd.args(["-t", &format!("{duration:.3}")]);
            cmd.args([
                "-an",
                "-vf",
                &vf,
                "-c:v",
                "libwebp",
                "-threads",
                "2",
                "-lossless",
                "0",
                "-compression_level",
                "0",
                "-q:v",
                "48",
                "-loop",
                "0",
            ]);
            cmd.arg(&output);
            if write_companion_jpg {
                // output options only bind to the next output, so the jpg needs its own seek
                cmd.args(["-ss", &format!("{post_seek:.3}")]);
                cmd.args([
                    "-frames:v",
                    "1",
                    "-an",
                    "-vf",
                    "scale=-2:240:flags=fast_bilinear",
                    "-q:v",
                    "4",
                    "-update",
                    "1",
                ]);
                cmd.arg(&poster_output);
            }
        }

        let child = cmd
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to run ffmpeg: {e}"))?;
        let pid = child.id();
        bind_to_app_lifetime(pid);
        if let Ok(mut l) = pids.lock() {
            l.push(pid);
        }
        let _pid_guard = PidGuard { pids, pid };
        let ffmpeg_output = child
            .wait_with_output()
            .map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;

        if !ffmpeg_output.status.success() {
            let _ = std::fs::remove_file(&output);
            let _ = std::fs::remove_file(&poster_output);
            let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "FFmpeg WebP generation failed".to_string()
            } else {
                format!("FFmpeg WebP generation failed: {stderr}")
            });
        }

        if !is_valid_webp_file(&output) {
            let _ = std::fs::remove_file(&output);
            let _ = std::fs::remove_file(&poster_output);
            return Err("WebP generation produced an invalid file".to_string());
        }

        publish_file(&output, &final_webp, "WebP")?;

        if write_companion_jpg && poster_output.is_file() {
            let _ = publish_file(&poster_output, &final_poster, "WebP poster");
        } else {
            let _ = std::fs::remove_file(&poster_output);
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("ffmpeg task panicked: {e}"))??;

    if is_global_cache {
        prune_webp_dir_in_background(base);
    }

    console_log(
        "WEBP|ready",
        &format!(
            "scene={} encode_ms={} path={}",
            scene_id,
            encode_started.elapsed().as_millis(),
            file_name_only(&webp_path.to_string_lossy())
        ),
    );

    Ok(SceneWebpResult {
        scene_id,
        path: webp_path.to_string_lossy().to_string(),
        duration,
        cached: false,
    })
}

pub(crate) async fn run_scene_webp_job(
    app: AppHandle,
    proxy_locks: ProxyLockMap,
    ffmpeg_pids: Arc<Mutex<Vec<u32>>>,
    fingerprint_cache: FingerprintCache,
    job: SceneWebpJob,
) -> Result<SceneWebpResult, String> {
    generate_scene_webp_inner(
        app,
        proxy_locks,
        ffmpeg_pids,
        fingerprint_cache,
        job.scene_id,
        job.source_path,
        job.start,
        job.end,
        job.fps,
        job.episode_cache_id,
        job.custom_path,
        job.kind,
    )
    .await
}

pub(crate) fn list_dir_file_sizes(dir: &Path) -> HashMap<String, u64> {
    let mut map = HashMap::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    if let Some(name) = entry.file_name().to_str() {
                        map.insert(name.to_string(), meta.len());
                    }
                }
            }
        }
    }
    map
}

pub(crate) fn lookup_scene_webp_cache_item(
    app: &AppHandle,
    fingerprint_cache: &FingerprintCache,
    dir_cache: &mut HashMap<String, HashMap<String, u64>>,
    job: SceneWebpJob,
) -> SceneWebpBatchItem {
    let scene_id = job.scene_id.clone();
    let is_poster = job.kind.as_deref() == Some("poster");
    let frame_rate = job.fps.unwrap_or(8).clamp(1, 24);
    let (safe_start, safe_end, duration) = sanitize_scene_time_window(job.start, job.end);

    let source = PathBuf::from(&job.source_path);
    if !source.is_file() {
        return SceneWebpBatchItem {
            scene_id,
            path: None,
            duration: Some(duration),
            cached: false,
            error: Some(format!("Scene source is missing or not a file: {}", source.display())),
        };
    }

    let base = match resolve_scene_webp_cache_base_path(
        app,
        job.episode_cache_id.as_deref(),
        job.custom_path.as_deref(),
    ) {
        Ok(base) => base,
        Err(error) => {
            return SceneWebpBatchItem {
                scene_id,
                path: None,
                duration: Some(duration),
                cached: false,
                error: Some(error),
            }
        }
    };

    if !base.is_dir() {
        return SceneWebpBatchItem {
            scene_id,
            path: None,
            duration: Some(duration),
            cached: false,
            error: None,
        };
    }

    let fingerprint = match cached_fingerprint(fingerprint_cache, &source) {
        Ok(fp) => fp,
        Err(error) => {
            return SceneWebpBatchItem {
                scene_id,
                path: None,
                duration: Some(duration),
                cached: false,
                error: Some(error),
            }
        }
    };

    let key = preview_cache_key_with_fingerprint(
        &fingerprint,
        safe_start,
        safe_end,
        frame_rate,
        is_poster,
    );
    let prefix = if is_poster { "poster" } else { "scene" };
    let file_name = format!("{prefix}_{key}.webp");
    let poster_name = format!("{prefix}_{key}.jpg");
    let cache_path = base.join(&file_name);

    let base_key = base.to_string_lossy().to_string();
    let dir_entries = dir_cache
        .entry(base_key)
        .or_insert_with(|| list_dir_file_sizes(&base));
    let has_webp = dir_entries
        .get(&file_name)
        .is_some_and(|&len| len >= MIN_WEBP_BYTES);
    let has_companion = is_poster
        || dir_entries
            .get(&poster_name)
            .is_some_and(|&len| len > 0);
    let exists = has_webp && has_companion;

    SceneWebpBatchItem {
        scene_id,
        path: if exists {
            Some(cache_path.to_string_lossy().to_string())
        } else {
            None
        },
        duration: Some(duration),
        cached: exists,
        error: None,
    }
}

pub(crate) fn batch_item_from_result(
    scene_id: String,
    result: Result<SceneWebpResult, String>,
) -> SceneWebpBatchItem {
    match result {
        Ok(ok) => SceneWebpBatchItem {
            scene_id: ok.scene_id,
            path: Some(ok.path),
            duration: Some(ok.duration),
            cached: ok.cached,
            error: None,
        },
        Err(error) => SceneWebpBatchItem {
            scene_id,
            path: None,
            duration: None,
            cached: false,
            error: Some(error),
        },
    }
}

#[tauri::command]
pub async fn generate_scene_webp(
    app: AppHandle,
    proxy_locks: State<'_, PreviewProxyLocks>,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    fingerprint_cache: State<'_, WebpFingerprintCache>,
    scene_id: String,
    source_path: String,
    start: f64,
    end: f64,
    fps: Option<u32>,
    episode_cache_id: Option<String>,
    custom_path: Option<String>,
    kind: Option<String>,
) -> Result<SceneWebpResult, String> {
    run_scene_webp_job(
        app.clone(),
        proxy_locks.inner.clone(),
        ffmpeg_pids.pids.clone(),
        fingerprint_cache.inner.clone(),
        SceneWebpJob {
            scene_id,
            source_path,
            start,
            end,
            fps,
            episode_cache_id,
            custom_path,
            kind,
        },
    )
    .await
}

#[tauri::command]
pub async fn generate_scene_webp_batch(
    app: AppHandle,
    proxy_locks: State<'_, PreviewProxyLocks>,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    fingerprint_cache_state: State<'_, WebpFingerprintCache>,
    jobs: Vec<SceneWebpJob>,
) -> Result<SceneWebpBatchResult, String> {
    let proxy_locks = proxy_locks.inner.clone();
    let ffmpeg_pids = ffmpeg_pids.pids.clone();
    let fingerprint_cache: FingerprintCache = fingerprint_cache_state.inner.clone();

    // each unique source is fingerprinted once, off the async runtime
    {
        let unique_sources: BTreeSet<String> =
            jobs.iter().map(|job| job.source_path.clone()).collect();
        let cache = fingerprint_cache.clone();
        let _ = tokio::task::spawn_blocking(move || {
            for source in unique_sources {
                let path = PathBuf::from(&source);
                if path.is_file() {
                    let _ = cached_fingerprint(&cache, &path);
                }
            }
        })
        .await;
    }

    let concurrency = scene_webp_concurrency().max(1);
    let mut items: Vec<SceneWebpBatchItem> = Vec::with_capacity(jobs.len());
    let mut set: JoinSet<(String, Result<SceneWebpResult, String>)> = JoinSet::new();
    let mut iter = jobs.into_iter();

    macro_rules! spawn_next {
        () => {{
            if let Some(job) = iter.next() {
                let scene_id = job.scene_id.clone();
                let app = app.clone();
                let proxy_locks = proxy_locks.clone();
                let ffmpeg_pids = ffmpeg_pids.clone();
                let fingerprint_cache = fingerprint_cache.clone();
                set.spawn(async move {
                    let result =
                        run_scene_webp_job(app, proxy_locks, ffmpeg_pids, fingerprint_cache, job)
                            .await;
                    (scene_id, result)
                });
            }
        }};
    }

    for _ in 0..concurrency {
        spawn_next!();
    }

    while let Some(joined) = set.join_next().await {
        match joined {
            Ok((scene_id, result)) => {
                if let Ok(ok) = &result {
                    let _ = app.emit(
                        "scene_webp_ready",
                        SceneWebpReadyPayload {
                            scene_id: ok.scene_id.clone(),
                            path: ok.path.clone(),
                        },
                    );
                }
                items.push(batch_item_from_result(scene_id, result));
            }
            Err(e) => console_log("ERROR|webp_batch", &format!("encode task failed: {e}")),
        }
        spawn_next!();
    }

    Ok(SceneWebpBatchResult { items })
}

#[tauri::command]
pub async fn lookup_scene_webp_cache_batch(
    app: AppHandle,
    fingerprint_cache_state: State<'_, WebpFingerprintCache>,
    jobs: Vec<SceneWebpJob>,
) -> Result<SceneWebpBatchResult, String> {
    let started = Instant::now();
    let requested = jobs.len();
    let episode_hint = jobs
        .first()
        .and_then(|job| job.episode_cache_id.clone())
        .unwrap_or_else(|| "none".to_string());

    let app_for_lookup = app.clone();
    let shared_fingerprints = fingerprint_cache_state.inner.clone();
    let (items, unique_sources): (Vec<SceneWebpBatchItem>, usize) =
        tokio::task::spawn_blocking(move || {
            let unique_sources = jobs
                .iter()
                .map(|j| j.source_path.as_str())
                .collect::<BTreeSet<_>>()
                .len();
            let mut dir_cache: HashMap<String, HashMap<String, u64>> = HashMap::new();
            let items: Vec<SceneWebpBatchItem> = jobs
                .into_iter()
                .map(|job| {
                    lookup_scene_webp_cache_item(
                        &app_for_lookup,
                        &shared_fingerprints,
                        &mut dir_cache,
                        job,
                    )
                })
                .collect();
            (items, unique_sources)
        })
        .await
        .map_err(|e| format!("cache lookup task panicked: {e}"))?;

    let hits = items.iter().filter(|item| item.path.is_some()).count();
    let misses = requested.saturating_sub(hits);
    let sample_hit = items
        .iter()
        .find_map(|item| item.path.as_deref())
        .map(file_name_only)
        .unwrap_or_else(|| "none".to_string());
    let sample_error = items
        .iter()
        .find_map(|item| item.error.as_deref())
        .unwrap_or("none");

    console_log(
        "WEBP|cache_lookup",
        &format!(
            "episode={} requested={} hits={} misses={} unique_sources={} elapsed_ms={} sample_hit={} sample_error={}",
            episode_hint,
            requested,
            hits,
            misses,
            unique_sources,
            started.elapsed().as_millis(),
            sample_hit,
            sample_error,
        ),
    );

    Ok(SceneWebpBatchResult { items })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    #[test]
    fn validates_small_webp_header_without_rejecting_dark_frames() {
        let tmp = tempfile::tempdir().unwrap();
        let small_valid = tmp.path().join("dark.webp");
        let mut bytes = b"RIFF\x20\x00\x00\x00WEBPVP8 ".to_vec();
        bytes.extend_from_slice(&[0u8; 24]);
        std::fs::write(&small_valid, &bytes).unwrap();
        assert!(is_valid_webp_file(&small_valid));

        let bad = tmp.path().join("corrupt.webp");
        std::fs::write(&bad, b"not a webp").unwrap();
        assert!(!is_valid_webp_file(&bad));
    }

    #[test]
    fn touch_cache_pair_refreshes_companion_poster_mtime() {
        let tmp = tempfile::tempdir().unwrap();
        let webp = tmp.path().join("scene_abc.webp");
        let jpg = tmp.path().join("scene_abc.jpg");
        let old_time = SystemTime::now() - Duration::from_secs(600);
        for p in [&webp, &jpg] {
            std::fs::write(p, b"RIFF0000WEBPxxxx").unwrap();
            std::fs::File::options().write(true).open(p).unwrap().set_modified(old_time).unwrap();
        }
        let jpg_before = std::fs::metadata(&jpg).unwrap().modified().unwrap();
        touch_cache_pair(&webp, &jpg);
        let jpg_after = std::fs::metadata(&jpg).unwrap().modified().unwrap();
        assert!(jpg_after > jpg_before);
    }
}
