//! scene scout: thin wrappers over `amverge scout ...`

mod cli;
mod db_read;
mod queue;
mod types;
mod worker;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager, State};

use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::logging::{console_log, emit_console_log, sanitize_for_console};
use crate::utils::paths::file_name_only;
use crate::utils::process::{
    apply_no_window, bind_to_app_lifetime, kill_process_tree_async, output_bound,
};
use cli::{
    fast_list_videos_batch, forward_stderr, read_json_lines, scout_json, scout_root, spawn_scout,
    TempFile,
};
use db_read::{
    try_list_databases_v4, try_read_database_info_v4, try_read_videos_batch_v4, try_read_videos_v4,
    validate_database_file,
};
use worker::{emit_loading_model, ensure_worker, normalize_compute_device};

pub use queue::*;
pub use types::*;
pub use worker::SceneScoutWorkerState;

/// what an aborted scout run returns; the frontend treats it as a stop, not a failure
pub const SCOUT_CANCELED: &str = "Canceled.";

/// every active foreground scout run (add episode, generate thumbnails), tracked with per-run cancel
/// flags so overlapping jobs never clobber one another or leak PIDs on early `?` returns
#[derive(Default, Clone)]
pub struct ActiveScoutIndex {
    runs: Arc<Mutex<HashMap<u32, Arc<AtomicBool>>>>,
}

struct ScoutIndexGuard {
    runs: Arc<Mutex<HashMap<u32, Arc<AtomicBool>>>>,
    pid: u32,
    canceled: Arc<AtomicBool>,
}

impl ScoutIndexGuard {
    fn was_canceled(&self) -> bool {
        self.canceled.load(Ordering::SeqCst)
    }
}

impl Drop for ScoutIndexGuard {
    fn drop(&mut self) {
        if self.pid != 0 {
            if let Ok(mut runs) = self.runs.lock() {
                // remove only if this guard's cancel flag is still the registered one for `pid`
                let same_run = runs
                    .get(&self.pid)
                    .is_some_and(|flag| Arc::ptr_eq(flag, &self.canceled));
                if same_run {
                    runs.remove(&self.pid);
                }
            }
        }
    }
}

impl ActiveScoutIndex {
    fn register(&self, pid: u32) -> ScoutIndexGuard {
        let canceled = Arc::new(AtomicBool::new(false));
        if pid != 0 {
            if let Ok(mut runs) = self.runs.lock() {
                runs.insert(pid, Arc::clone(&canceled));
            }
        }
        ScoutIndexGuard {
            runs: Arc::clone(&self.runs),
            pid,
            canceled,
        }
    }

    /// marks every active scout run as canceled and drains their PIDs for killing
    pub fn abort_all(&self) -> Vec<u32> {
        let Ok(mut runs) = self.runs.lock() else {
            return Vec::new();
        };
        let mut pids = Vec::with_capacity(runs.len());
        for (pid, flag) in runs.drain() {
            flag.store(true, Ordering::SeqCst);
            pids.push(pid);
        }
        pids
    }
}

/// stats for one database by path
#[tauri::command]
pub fn scout_default_dir(app: AppHandle, custom_path: Option<String>) -> Result<String, String> {
    let dir = crate::utils::paths::resolve_scene_scout_storage_dir(&app, custom_path.as_deref())?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn scout_validate_database(path: String) -> Result<ScoutDatabase, String> {
    tokio::task::spawn_blocking(move || validate_database_file(&path))
        .await
        .map_err(|e| format!("Database validation failed: {e}"))?
}

#[tauri::command]
pub async fn scout_database_info(
    app: AppHandle,
    path: String,
    custom_path: Option<String>,
) -> Result<ScoutDatabase, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let path_cl = path.clone();
    let root_cl = root.clone();
    if let Ok(Some(db)) = tokio::task::spawn_blocking(move || try_read_database_info_v4(&path_cl, &root_cl)).await {
        return Ok(db);
    }
    let envelope: DatabaseEnvelope = scout_json(&app, &["info", &path, "--root", &root]).await?;
    Ok(envelope.database)
}

#[tauri::command]
pub async fn scout_open_database(
    app: AppHandle,
    path: String,
    custom_path: Option<String>,
) -> Result<ScoutDatabase, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let envelope: DatabaseEnvelope = scout_json(&app, &["open", &path, "--root", &root]).await?;
    Ok(envelope.database)
}

#[tauri::command]
pub async fn scout_upgrade_database(
    app: AppHandle,
    path: String,
    backup: bool,
    custom_path: Option<String>,
) -> Result<ScoutUpgradeResult, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let backup_flag = if backup { "--backup" } else { "--no-backup" };
    scout_json(
        &app,
        &["upgrade", &path, backup_flag, "--yes", "--root", &root],
    )
    .await
}

#[tauri::command]
pub async fn scout_list_databases(app: AppHandle, custom_path: Option<String>) -> Result<Vec<ScoutDatabase>, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let root_cl = root.clone();
    if let Ok(Some(dbs)) = tokio::task::spawn_blocking(move || try_list_databases_v4(&root_cl)).await {
        return Ok(dbs);
    }
    let envelope: DatabasesEnvelope = scout_json(&app, &["databases", "--root", &root]).await?;
    Ok(envelope.databases)
}

#[tauri::command]
pub async fn scout_create_database(
    app: AppHandle,
    name: String,
    custom_path: Option<String>,
) -> Result<ScoutDatabase, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let envelope: DatabaseEnvelope = scout_json(&app, &["create", &name, "--root", &root]).await?;
    Ok(envelope.database)
}

#[tauri::command]
pub async fn scout_delete_database(app: AppHandle, name: String, custom_path: Option<String>) -> Result<bool, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let envelope: DeletedEnvelope = scout_json(&app, &["delete", &name, "--root", &root]).await?;
    Ok(envelope.deleted)
}

#[tauri::command]
pub async fn scout_list_videos(
    app: AppHandle,
    database: String,
    custom_path: Option<String>,
) -> Result<Vec<ScoutVideo>, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let db_cl = database.clone();
    let root_cl = root.clone();
    if let Ok(Some(videos)) = tokio::task::spawn_blocking(move || try_read_videos_v4(&db_cl, &root_cl)).await {
        return Ok(videos);
    }
    if let Some(mut map) = fast_list_videos_batch(&app, &root, std::slice::from_ref(&database)).await {
        if let Some(videos) = map.remove(&database) {
            return Ok(videos);
        }
    }
    let envelope: VideosEnvelope = scout_json(&app, &["videos", &database, "--root", &root]).await?;
    Ok(envelope.videos)
}

#[tauri::command]
pub async fn scout_list_videos_batch(
    app: AppHandle,
    databases: Vec<String>,
    custom_path: Option<String>,
) -> Result<std::collections::HashMap<String, Vec<ScoutVideo>>, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let dbs_cl = databases.clone();
    let root_cl = root.clone();
    let (mut out, unresolved) =
        tokio::task::spawn_blocking(move || try_read_videos_batch_v4(&root_cl, &dbs_cl))
            .await
            .map_err(|e| format!("scout_list_videos_batch task panicked: {e}"))?;

    if unresolved.is_empty() {
        return Ok(out);
    }

    if let Some(fallback_map) = fast_list_videos_batch(&app, &root, &unresolved).await {
        out.extend(fallback_map);
        return Ok(out);
    }

    for db in unresolved {
        let v = scout_json::<VideosEnvelope>(&app, &["videos", &db, "--root", &root])
            .await
            .map(|e| e.videos)
            .unwrap_or_default();
        out.insert(db, v);
    }
    Ok(out)
}

#[tauri::command]
pub async fn scout_delete_video(
    app: AppHandle,
    database: String,
    video_id: i64,
    custom_path: Option<String>,
) -> Result<bool, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let video_id = video_id.to_string();
    let envelope: DeletedEnvelope =
        scout_json(&app, &["delete-video", &database, "--id", &video_id, "--root", &root]).await?;
    Ok(envelope.deleted)
}

#[tauri::command]
pub async fn scout_status(app: AppHandle, custom_path: Option<String>) -> Result<ScoutStatus, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    scout_json(&app, &["status", "--root", &root]).await
}

/// relinks missing video files in a database using stored media roots and content fingerprints
#[tauri::command]
pub async fn scout_relink_database(
    app: AppHandle,
    database: String,
    search_dirs: Vec<String>,
    custom_path: Option<String>,
    verify_hash: Option<bool>,
) -> Result<ScoutRelinkResult, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let mut argv: Vec<String> = vec!["relink".into(), database];
    argv.extend(search_dirs);
    argv.extend(["--root".into(), root]);
    if verify_hash == Some(false) {
        argv.push("--no-verify-hash".into());
    }
    let borrowed: Vec<&str> = argv.iter().map(String::as_str).collect();
    let res: ScoutRelinkResult = scout_json(&app, &borrowed).await?;
    if let Some(err) = res.error {
        return Err(err);
    }
    Ok(res)
}

/// fills in missing thumbnails and redoes low-resolution ones
#[tauri::command]
pub async fn scout_generate_thumbnails(
    app: AppHandle,
    active_index: State<'_, ActiveScoutIndex>,
    database: String,
    custom_path: Option<String>,
    report_progress: Option<bool>,
    missing_only: Option<bool>,
) -> Result<ScoutGenerateThumbnailsResult, String> {
    let report_progress = report_progress.unwrap_or(false);
    let missing_only = missing_only.unwrap_or(false);
    let root = scout_root(&app, custom_path.as_deref())?;
    let mut args = vec!["generate-thumbnails", "--db", &database, "--root", &root];
    if missing_only {
        args.push("--missing-only");
    }
    let (mut child, child_pid) = spawn_scout(&app, "generate-thumbnails", &args)?;
    let run_guard = report_progress.then(|| active_index.register(child_pid));

    let stderr = child.stderr.take().ok_or("Scene Scout produced no stderr stream.")?;
    let (stderr_task, _) = forward_stderr(&app, stderr);
    let stdout = child.stdout.take().ok_or("Scene Scout produced no output stream.")?;

    let run = read_json_lines(stdout, |value| {
        if !report_progress {
            return;
        }
        if let Ok(progress) = serde_json::from_value::<ScoutIndexProgress>(value) {
            let _ = app.emit("scout_progress", progress);
        }
    })
    .await;

    let status = child.wait().await.map_err(|e| format!("Thumbnail generation failed to finish: {e}"))?;
    let _ = stderr_task.await;

    // a stop is a pause: finished episodes are saved, and the next run skips them
    if run_guard.as_ref().is_some_and(ScoutIndexGuard::was_canceled) {
        console_log("SCOUT|abort", "generate-thumbnails paused");
        return Err(SCOUT_CANCELED.to_string());
    }
    drop(run_guard);

    if let Some(message) = run.error {
        return Err(message);
    }
    match run.done.and_then(|done| serde_json::from_value(done).ok()) {
        Some(result) if status.success() => Ok(result),
        _ => Err(format!("Thumbnail generation stopped ({status}). Check the console for details.")),
    }
}

#[tauri::command]
pub async fn scout_search(
    app: AppHandle,
    args: ScoutSearchArgs,
    custom_path: Option<String>,
    worker_state: State<'_, SceneScoutWorkerState>,
) -> Result<Vec<ScoutHit>, String> {
    let root = scout_root(&app, custom_path.as_deref())?;

    let requested_device = normalize_compute_device(args.compute_device.as_deref());

    if args.keep_model_in_memory.unwrap_or(true) {
        let gpu_standby = args.gpu_standby.unwrap_or(true);
        let session = {
            let mut worker_guard = worker_state.inner.lock().await;
            let handle = ensure_worker(
                &app,
                &mut worker_guard,
                &root,
                gpu_standby,
                requested_device.as_deref(),
                true,
                false,
            )
            .await;
            worker_state.sync_active_pid(&worker_guard);
            handle
        };
        if let Some(session) = session {
            let req = serde_json::json!({
                "action": "search",
                "query": args.query,
                "image": args.image,
                "text_weight": args.text_weight,
                "databases": args.databases,
                "videos": args.videos,
                "exclude_videos": args.exclude_videos,
                "top_k": args.top_k.unwrap_or(24),
                "threshold": args.threshold.unwrap_or(-1.0),
                "include_thumbnails": args.include_thumbnails.unwrap_or(true),
                "skip_edges_ms": args.skip_edges_ms.unwrap_or(0),
                "hide_similar": args.hide_similar.unwrap_or(false),
                "similar_threshold": args.similar_threshold.unwrap_or(0.90),
                "device": requested_device,
                "flow_from": args.flow_from.as_ref().map(|f| serde_json::json!({
                    "path": f.path,
                    "start_ms": f.start_ms,
                    "end_ms": f.end_ms,
                })),
            });

            let app_clone = app.clone();
            let reply = session
                .send_request_streaming(req, move |val| {
                    if let Ok(progress) = serde_json::from_value::<ScoutIndexProgress>(val) {
                        let _ = app_clone.emit("scout_progress", progress);
                    }
                })
                .await;
            match reply {
                Ok(resp) => {
                    if let Some(err) = resp.get("error").and_then(|v| v.as_str()) {
                        return Err(err.to_string());
                    }
                    let results = resp.get("results").ok_or("Missing results in daemon response")?;
                    return serde_json::from_value(results.clone())
                        .map_err(|e| format!("Failed to parse daemon search results: {e}"));
                }
                Err(e) => {
                    console_log("SCOUT|daemon", &format!("daemon request failed: {e}, falling back to CLI"));
                    let old_session = {
                        let mut worker_guard = worker_state.inner.lock().await;
                        if worker_guard
                            .as_ref()
                            .is_some_and(|s| s.handle.pid == session.pid && !s.handle.is_alive())
                        {
                            let taken = worker_guard.take();
                            worker_state.clear_active_pid();
                            taken
                        } else {
                            None
                        }
                    };
                    if let Some(mut old) = old_session {
                        old.shutdown().await;
                    }
                }
            }
        }
    }

    emit_loading_model(&app);

    let mut argv: Vec<String> = vec!["search".into()];
    // a flow search may have no text; the clip's last frame stands in for it
    if !args.query.trim().is_empty() {
        argv.push(args.query.clone());
    }
    argv.extend([
        "--root".into(),
        root,
        "--top-k".into(),
        args.top_k.unwrap_or(24).to_string(),
        "--threshold".into(),
        args.threshold.unwrap_or(-1.0).to_string(),
    ]);
    if let Some(img) = args.image.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        argv.extend(["--image".into(), img.to_string()]);
        if !args.query.trim().is_empty() {
            if let Some(w) = args.text_weight {
                argv.extend(["--text-weight".into(), w.to_string()]);
            }
        }
    }
    if let Some(flow) = &args.flow_from {
        argv.extend(["--flow-from".into(), flow.path.clone()]);
        if let Some(ms) = flow.start_ms {
            argv.extend(["--flow-start-ms".into(), ms.to_string()]);
        }
        if let Some(ms) = flow.end_ms {
            argv.extend(["--flow-end-ms".into(), ms.to_string()]);
        }
    }
    for name in &args.databases {
        argv.extend(["--db".into(), name.clone()]);
    }
    for video in &args.videos {
        argv.extend(["--video".into(), video.clone()]);
    }
    for ex_video in &args.exclude_videos {
        argv.extend(["--exclude-video".into(), ex_video.clone()]);
    }
    if args.include_thumbnails == Some(false) {
        argv.push("--no-thumbnails".into());
    }
    if let Some(ms) = args.skip_edges_ms.filter(|ms| *ms > 0) {
        argv.extend(["--skip-edges-ms".into(), ms.to_string()]);
    }
    if args.hide_similar == Some(true) {
        argv.push("--hide-similar".into());
        if let Some(t) = args.similar_threshold {
            argv.extend(["--similar-threshold".into(), t.to_string()]);
        }
    }
    if let Some(dev) = &requested_device {
        argv.extend(["--device".into(), dev.clone()]);
    }

    let borrowed: Vec<&str> = argv.iter().map(String::as_str).collect();
    let envelope: ResultsEnvelope = scout_json(&app, &borrowed).await?;
    match envelope.error {
        Some(error) => Err(error),
        None => Ok(envelope.results),
    }
}

#[tauri::command]
pub async fn scout_unload_model(
    _app: AppHandle,
    _custom_path: Option<String>,
    worker_state: State<'_, SceneScoutWorkerState>,
) -> Result<bool, String> {
    let taken = {
        let mut guard = worker_state.inner.lock().await;
        let s = guard.take();
        worker_state.clear_active_pid();
        s
    };
    let Some(mut session) = taken else {
        return Ok(false);
    };
    console_log("SCOUT|daemon", "unloading model and terminating daemon");
    session.shutdown().await;
    Ok(true)
}

#[tauri::command]
pub async fn scout_prewarm(
    app: AppHandle,
    custom_path: Option<String>,
    compute_device: Option<String>,
    gpu_standby: Option<bool>,
    worker_state: State<'_, SceneScoutWorkerState>,
) -> Result<bool, String> {
    let root = scout_root(&app, custom_path.as_deref())?;
    let requested_device = normalize_compute_device(compute_device.as_deref());
    let standby = gpu_standby.unwrap_or(true);
    let mut worker_guard = worker_state.inner.lock().await;
    let handle = ensure_worker(
        &app,
        &mut worker_guard,
        &root,
        standby,
        requested_device.as_deref(),
        false,
        standby,
    )
    .await;
    worker_state.sync_active_pid(&worker_guard);
    Ok(handle.is_some())
}

/// probes a clip's duration in milliseconds via ffprobe (format then stream fallback) for single-scene indexing
async fn probe_duration_ms(app: &AppHandle, video_path: &str) -> Result<u64, String> {
    let ffprobe = resolve_bundled_tool(app, "ffprobe")?;
    let path_owned = video_path.to_string();
    tokio::task::spawn_blocking(move || -> Result<u64, String> {
        for entries in ["format=duration", "stream=duration"] {
            let mut cmd = std::process::Command::new(&ffprobe);
            apply_no_window(&mut cmd);
            cmd.args([
                "-v",
                "error",
                "-show_entries",
                entries,
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                &path_owned,
            ]);
            let Ok(output) = output_bound(&mut cmd) else {
                continue;
            };
            if !output.status.success() {
                continue;
            }
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                if let Ok(secs) = line.trim().parse::<f64>() {
                    if secs.is_finite() && secs > 0.0 {
                        return Ok((secs * 1000.0).round().max(100.0) as u64);
                    }
                }
            }
        }
        Err(format!(
            "Could not probe duration for '{}' (single-scene indexing requires a readable video duration).",
            file_name_only(&path_owned)
        ))
    })
    .await
    .map_err(|e| format!("ffprobe duration task panicked: {e}"))?
}

/// indexes a video, streaming progress to the webview as `scout_progress`
#[tauri::command]
pub async fn scout_add_video(
    app: AppHandle,
    database: String,
    video_path: String,
    detector: Option<String>,
    custom_path: Option<String>,
    keep_model_in_memory: Option<bool>,
    gpu_standby: Option<bool>,
    // an episode already cut on home: its [start_ms, end_ms] ranges, so the cli skips detection
    scenes: Option<Vec<[u64; 2]>>,
    episode_cache_id: Option<String>,
    episodes_custom_path: Option<String>,
    merge_short: Option<bool>,
    indexing_quality: Option<String>,
    compute_device: Option<String>,
    queue_item_id: Option<i64>,
    source_folder: Option<String>,
    append: Option<bool>,
    active_index: State<'_, ActiveScoutIndex>,
    worker_state: State<'_, SceneScoutWorkerState>,
) -> Result<u64, String> {
    let requested_device = normalize_compute_device(compute_device.as_deref());
    let root = scout_root(&app, custom_path.as_deref())?;
    let method = detector.unwrap_or_else(|| "keyframe_detection".to_string());
    let quality = indexing_quality
        .map(|q| q.trim().to_ascii_lowercase())
        .filter(|q| matches!(q.as_str(), "instant" | "fast" | "balanced" | "thorough"))
        .unwrap_or_else(|| "balanced".to_string());
    let video_name = file_name_only(&video_path);
    let db_name = file_name_only(&database);
    let mut scenes = scenes.filter(|s| !s.is_empty());
    if scenes.is_none() && method == "single_scene" {
        let dur_ms = probe_duration_ms(&app, &video_path).await?;
        scenes = Some(vec![[0, dur_ms]]);
    }
    let scene_cache_dir = if let Some(raw_id) = episode_cache_id.as_deref() {
        let base_dir = crate::utils::paths::resolve_episodes_storage_dir(&app, episodes_custom_path.as_deref())?;
        let id = crate::utils::paths::sanitize_episode_cache_id(raw_id)?;
        let dir = base_dir.join(id);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Some(dir.to_string_lossy().to_string())
    } else {
        None
    };
    let merge_short = merge_short.unwrap_or(false);

    console_log(
        "SCOUT|start",
        &match &scenes {
            Some(s) => format!("verb=add video={video_name} db={db_name} precut={} scenes", s.len()),
            None => format!("verb=add video={video_name} db={db_name} detector={method}"),
        },
    );

    let emit_progress = |value: serde_json::Value| {
        if let Ok(mut progress) = serde_json::from_value::<ScoutIndexProgress>(value) {
            progress.video = Some(video_path.clone());
            let _ = app.emit("scout_progress", progress);
        }
    };

    if keep_model_in_memory.unwrap_or(true) {
        let gpu_standby = gpu_standby.unwrap_or(true);
        let session = {
            let mut worker_guard = worker_state.inner.lock().await;
            let handle = ensure_worker(
                &app,
                &mut worker_guard,
                &root,
                gpu_standby,
                requested_device.as_deref(),
                false,
                false,
            )
            .await;
            worker_state.sync_active_pid(&worker_guard);
            handle
        };
        if let Some(session) = session {
            let child_pid = session.pid;
            console_log("SCOUT|pid", &format!("pid={child_pid}"));
            let run_guard = active_index.register(child_pid);

            let req = serde_json::json!({
                "action": "add",
                "video": video_path,
                "database": database,
                "detector": method,
                "scenes": scenes,
                "merge_short": merge_short,
                "scene_cache_dir": scene_cache_dir,
                "indexing_quality": quality,
                "device": requested_device,
                "queue_item_id": queue_item_id,
                "source_folder": source_folder,
                "append": append.unwrap_or(false),
            });
            let res = session.send_request_streaming(req, emit_progress).await;
            let was_canceled = run_guard.was_canceled();
            drop(run_guard);

            match res {
                Ok(resp) => {
                    if let Some(err) = resp.get("error").and_then(|v| v.as_str()) {
                        console_log("ERROR|scout_add_video", &format!("video={video_name} db={db_name} error={err}"));
                        return Err(err.to_string());
                    }
                    let scenes = resp.get("scenes").and_then(|v| v.as_u64()).unwrap_or(0);
                    console_log("SCOUT|end", &format!("verb=add video={video_name} scenes={scenes}"));
                    return Ok(scenes);
                }
                Err(e) => {
                    let old_session = {
                        let mut worker_guard = worker_state.inner.lock().await;
                        if worker_guard.as_ref().is_some_and(|s| s.handle.pid == session.pid) {
                            let taken = worker_guard.take();
                            worker_state.clear_active_pid();
                            taken
                        } else {
                            None
                        }
                    };
                    if let Some(mut old) = old_session {
                        old.shutdown().await;
                    }
                    // an abort kills the daemon too; that is a stop, not a reason to index again on the cli
                    if was_canceled {
                        console_log("SCOUT|abort", &format!("add canceled video={video_name}"));
                        return Err(SCOUT_CANCELED.to_string());
                    }
                    console_log("SCOUT|daemon", &format!("daemon indexing failed: {e}, falling back to CLI"));
                }
            }
        }
    }

    // the cli takes pre-cut ranges as a file, deleted when this returns
    let scenes_file = scenes.as_ref().map(|ranges| TempFile::write_json("scout_scenes", ranges)).transpose()?;
    let mut args = vec![
        "add",
        video_path.as_str(),
        "--db",
        database.as_str(),
        "--root",
        root.as_str(),
        "--detector",
        method.as_str(),
        "--quality",
        quality.as_str(),
    ];
    if let Some(file) = &scenes_file {
        args.extend(["--scenes-json", file.path_str()]);
    }
    if merge_short {
        args.push("--merge-short");
    }
    if let Some(cache_dir) = &scene_cache_dir {
        args.extend(["--scene-cache-dir", cache_dir.as_str()]);
    }
    if let Some(dev) = &requested_device {
        args.extend(["--device", dev.as_str()]);
    }
    let queue_id_str = queue_item_id.map(|id| id.to_string());
    if let Some(qid) = &queue_id_str {
        args.extend(["--queue-item-id", qid.as_str()]);
    }
    if let Some(sf) = &source_folder {
        args.extend(["--source-folder", sf.as_str()]);
    }
    if append.unwrap_or(false) {
        args.push("--append");
    }
    let (mut child, child_pid) = spawn_scout(&app, "add", &args)?;
    console_log("SCOUT|pid", &format!("pid={child_pid}"));
    let run_guard = active_index.register(child_pid);

    let stderr = child.stderr.take().ok_or("Indexing produced no stderr stream.")?;
    let (stderr_task, stderr_accum) = forward_stderr(&app, stderr);
    let stdout = child.stdout.take().ok_or("Indexing produced no output stream.")?;

    let run = read_json_lines(stdout, emit_progress).await;
    let scenes = run.done.as_ref().and_then(|v| v.get("scenes")).and_then(|v| v.as_u64()).unwrap_or(0);

    let status = child.wait().await.map_err(|e| format!("Indexing failed to finish: {e}"))?;
    let _ = stderr_task.await;
    let was_canceled = run_guard.was_canceled();
    drop(run_guard);

    if was_canceled {
        console_log("SCOUT|abort", &format!("add canceled video={video_name}"));
        return Err(SCOUT_CANCELED.to_string());
    }
    if let Some(message) = run.error {
        console_log("ERROR|scout_add_video", &format!("video={video_name} db={db_name} error={message}"));
        return Err(message);
    }
    if !status.success() {
        let dump = stderr_accum.lock().map(|s| s.clone()).unwrap_or_default();
        console_log("ERROR|scout_add_video", &format!("video={video_name} exit={status}"));
        console_log("ERROR|scout_add_video", "backend_stderr_dump_begin");
        for line in dump.lines() {
            let sanitized = sanitize_for_console(line);
            if !sanitized.trim().is_empty() {
                emit_console_log(&app, "python", "log", &sanitized);
            }
        }
        console_log("ERROR|scout_add_video", "backend_stderr_dump_end");
        return Err(format!("Indexing {video_name} failed. Check the console for details."));
    }

    console_log("SCOUT|end", &format!("verb=add video={video_name} status={status} scenes={scenes}"));
    Ok(scenes)
}

#[tauri::command]
pub async fn abort_scout_index(active_index: State<'_, ActiveScoutIndex>) -> Result<(), String> {
    let pids = active_index.abort_all();
    if pids.is_empty() {
        console_log("SCOUT|abort", "no active scout indexing process to kill");
        return Ok(());
    }

    // killed without the daemon lock, which a daemon add holds until the daemon dies
    let mut first_error: Option<String> = None;
    for pid in pids {
        console_log("SCOUT|abort", &format!("killing indexing process tree pid={pid}"));
        match kill_process_tree_async(pid).await {
            Ok(result) => {
                if result.status.success() {
                    console_log("SCOUT|abort", &format!("killed scout indexing pid={pid} ok"));
                } else {
                    let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
                    console_log("SCOUT|abort", &format!("kill scout indexing pid={pid} failed: {stderr}"));
                }
            }
            Err(e) => {
                console_log("SCOUT|abort", &format!("kill scout indexing pid={pid} error: {e}"));
                if first_error.is_none() {
                    first_error = Some(e);
                }
            }
        }
    }
    if let Some(err) = first_error {
        return Err(err);
    }
    Ok(())
}

/// one 240p jpeg frame of a video as a data url, for hits whose database has no stored thumbnail
#[tauri::command]
pub async fn extract_scout_thumbnail_memory(
    app: AppHandle,
    video_path: String,
    timestamp_sec: f64,
) -> Result<Option<String>, String> {
    if !timestamp_sec.is_finite() {
        return Ok(None);
    }
    let input_path = std::path::PathBuf::from(&video_path);
    if !input_path.is_file() {
        return Ok(None);
    }

    let ffmpeg = crate::utils::ffmpeg::resolve_bundled_tool(&app, "ffmpeg")?;
    let seek_time = timestamp_sec.max(0.0);

    tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
        use base64::Engine;
        let mut cmd = std::process::Command::new(&ffmpeg);
        crate::utils::process::apply_no_window(&mut cmd);
        #[cfg(not(windows))]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }

        cmd.args(["-y", "-ss", &format!("{seek_time:.3}"), "-i"]);
        cmd.arg(&input_path);
        cmd.args([
            "-frames:v",
            "1",
            "-an",
            "-vf",
            "scale=-2:240:flags=fast_bilinear",
            "-f",
            "image2",
            "-c:v",
            "mjpeg",
            "-q:v",
            "5",
            "pipe:1",
        ]);
        cmd.stdin(std::process::Stdio::null());
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::null());

        // spawned rather than .output() so it can be bound like every other ffmpeg
        let child = cmd.spawn().map_err(|e| e.to_string())?;
        bind_to_app_lifetime(child.id());
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if output.status.success() && !output.stdout.is_empty() {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&output.stdout);
            Ok(Some(format!("data:image/jpeg;base64,{encoded}")))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|e| format!("Thumbnail extraction task panicked: {e}"))?
}

/// Validates and writes a pasted clipboard image into the app cache so the CLI/daemon can embed it.
#[tauri::command]
pub async fn scout_save_temp_query_image(
    app: AppHandle,
    bytes: Vec<u8>,
    extension: String,
) -> Result<String, String> {
    const MAX_BYTES: usize = 50 * 1024 * 1024;
    if bytes.is_empty() {
        return Err("Clipboard image is empty.".to_string());
    }
    if bytes.len() > MAX_BYTES {
        return Err("Reference image exceeds the 50 MB size limit.".to_string());
    }

    let ext = extension.trim().trim_start_matches('.').to_ascii_lowercase();
    let safe_ext = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif" => ext,
        _ => {
            return Err(
                "Unsupported image format. Supported formats: PNG, JPG, JPEG, WebP, BMP, GIF."
                    .to_string(),
            )
        }
    };

    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Could not resolve cache directory: {e}"))?;
    let query_dir = cache_dir.join("scene_scout_query");
    tokio::fs::create_dir_all(&query_dir)
        .await
        .map_err(|e| format!("Could not create query image cache directory: {e}"))?;

    // Prune stale pasted query images (> 5 min old) without deleting active concurrent searches.
    const STALE_QUERY_IMAGE_AGE: Duration = Duration::from_secs(300);
    let now = SystemTime::now();
    if let Ok(mut entries) = tokio::fs::read_dir(&query_dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            if entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with("pasted_"))
            {
                let is_stale = entry
                    .metadata()
                    .await
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|mtime| now.duration_since(mtime).ok())
                    .is_some_and(|age| age > STALE_QUERY_IMAGE_AGE);
                if is_stale {
                    let _ = tokio::fs::remove_file(entry.path()).await;
                }
            }
        }
    }

    let stamp = now
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let uniq = uuid::Uuid::new_v4().simple();
    let dest = query_dir.join(format!("pasted_{stamp}_{uniq}.{safe_ext}"));
    tokio::fs::write(&dest, &bytes)
        .await
        .map_err(|e| format!("Could not save reference image: {e}"))?;

    Ok(dest.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_scout_index_tracks_overlapping_runs_and_cleans_up_on_drop() {
        let active = ActiveScoutIndex::default();
        let g1 = active.register(1001);
        let g2 = active.register(1002);

        // Dropping g1 leaves g2 registered
        drop(g1);
        let remaining = active.abort_all();
        assert_eq!(remaining, vec![1002]);
        assert!(g2.was_canceled());
    }

    #[test]
    fn active_scout_index_abort_marks_all_concurrent_runs_canceled() {
        let active = ActiveScoutIndex::default();
        let g1 = active.register(2001);
        let g2 = active.register(2002);

        let mut aborted = active.abort_all();
        aborted.sort_unstable();
        assert_eq!(aborted, vec![2001, 2002]);
        assert!(g1.was_canceled());
        assert!(g2.was_canceled());

        // Starting a third run after abort does not clear earlier runs' cancel flags
        let g3 = active.register(2003);
        assert!(g1.was_canceled());
        assert!(!g3.was_canceled());
    }
}
