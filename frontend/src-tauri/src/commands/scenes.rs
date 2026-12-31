use std::fs;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::payloads::{
    ClipReadyPayload, InitialClipsPayload, PairResultPayload, Phase1CompletePayload,
    ProgressPayload, ReencodeProgressPayload, ThumbnailReadyPayload,
};
use crate::state::{ActiveSidecar, SidecarProc};
use crate::utils::logging::{
    console_log, emit_console_log, sanitize_for_console, sanitize_line_with_known_paths,
};
use crate::utils::paths::{
    clear_files_in_dir, dir_name_only, file_name_only, resolve_episodes_storage_dir,
    sanitize_episode_cache_id,
};
use crate::utils::process::{
    bind_to_app_lifetime, kill_process_tree, kill_process_tree_async, read_lossy_line_sync,
};
use crate::utils::sidecar::{
    amverge_ai_command, amverge_command, amverge_exe_name, parse_progress_line,
};

/// cap in-memory stderr capture for `detect_scenes` so verbose FFmpeg/Python runs don't grow RAM unboundedly
const STDERR_TAIL_BYTES: usize = 256 * 1024;

fn now_unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Minimal FIPS 180-4 SHA-1 producing the 12-hex-char prefix used by `amverge.core.infra.ipc.build_video_cache_prefix`.
fn sha1_hex_12(input: &str) -> String {
    let mut data = input.as_bytes().to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_be_bytes());

    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    for chunk in data.chunks(64) {
        let mut w = [0u32; 80];
        for (slot, word) in w.iter_mut().take(16).zip(chunk.chunks(4)) {
            *slot = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    format!("{h0:08x}{:04x}", h1 >> 16)
}

#[cfg(any(windows, test))]
fn strip_windows_verbatim_prefix(raw: &str) -> std::borrow::Cow<'_, str> {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        std::borrow::Cow::Owned(format!(r"\\{rest}"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        std::borrow::Cow::Borrowed(rest)
    } else {
        std::borrow::Cow::Borrowed(raw)
    }
}

/// Matches `amverge.core.infra.ipc.build_video_cache_prefix(input_video)` (`scenes_<sha1[:12]>`).
fn video_cache_prefix(video_path: &Path) -> Option<String> {
    let resolved = fs::canonicalize(video_path).ok()?;
    let meta = fs::metadata(&resolved).ok()?;
    #[cfg(unix)]
    let mtime_ns: i128 = {
        use std::os::unix::fs::MetadataExt;
        (meta.mtime() as i128) * 1_000_000_000 + (meta.mtime_nsec() as i128)
    };
    #[cfg(windows)]
    let mtime_ns: i128 = {
        use std::os::windows::fs::MetadataExt;
        (meta.last_write_time() as i128 - 116_444_736_000_000_000i128) * 100
    };
    let resolved_raw = resolved.to_string_lossy();
    #[cfg(windows)]
    let resolved_str = strip_windows_verbatim_prefix(&resolved_raw);
    #[cfg(not(windows))]
    let resolved_str = resolved_raw.as_ref();

    let fingerprint = format!("{resolved_str}|{}|{mtime_ns}", meta.len());
    Some(format!("scenes_{}", sha1_hex_12(&fingerprint)))
}

fn has_exact_transnet_cache(output_dir: &Path, video_path: &Path) -> bool {
    let Some(prefix) = video_cache_prefix(video_path) else {
        return false;
    };
    output_dir
        .join(format!("{prefix}_transnet_secs.npy"))
        .is_file()
        && output_dir
            .join(format!("{prefix}_transnet_frames.npy"))
            .is_file()
}

/// Cleans an episode-owned directory before (re-)detecting scenes, including stale `scenes/` and `thumbnails/` subdirs.
fn prepare_episode_output_dir(output_dir: &Path, preserve_cache: bool) {
    if preserve_cache {
        if let Ok(entries) = fs::read_dir(output_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && path.extension().and_then(|e| e.to_str()) != Some("npy") {
                    let _ = fs::remove_file(path);
                }
            }
        }
    } else {
        clear_files_in_dir(output_dir);
    }

    // Remove stale cut/thumbnail subdirectories without following symlinks outside the episode dir.
    for subdir_name in ["scenes", "thumbnails"] {
        let subdir = output_dir.join(subdir_name);
        if let Ok(meta) = fs::symlink_metadata(&subdir) {
            if meta.file_type().is_dir() {
                let _ = fs::remove_dir_all(&subdir);
            }
        }
    }
}

/// Parses `CLIP_READY|<scene_index>|<clip_path>|<clip_mode>` safely even when `clip_path` contains `|`.
fn parse_clip_ready_line(rest: &str) -> Option<(u32, Option<String>, String)> {
    let (idx_str, after_idx) = rest.split_once('|')?;
    let (raw_path, raw_mode) = after_idx.rsplit_once('|')?;
    let scene_index = idx_str.trim().parse::<u32>().ok()?;
    let trimmed_path = raw_path.trim();
    let clip_path = if trimmed_path.is_empty() {
        None
    } else {
        Some(trimmed_path.to_string())
    };
    Some((scene_index, clip_path, raw_mode.trim().to_string()))
}

fn is_backend_event_or_diag_line(line: &str) -> bool {
    let t = line.trim();
    t.is_empty()
        || t.starts_with("[diag]")
        || t.starts_with("PROGRESS|")
        || t.starts_with("INITIAL_CLIPS_READY|")
        || t.starts_with("CLIP_READY|")
        || t.starts_with("THUMBNAIL_READY|")
        || t.starts_with("PAIR_RESULT|")
        || t.starts_with("REENCODE_PROGRESS|")
        || t == "PHASE1_COMPLETE"
        || t == "PROCESSING_COMPLETE"
}

/// Builds the error string when `detect_scenes` exits non-zero, falling back to stdout if stderr had no diagnostics.
fn format_detect_scenes_error(stderr: &str, stdout: &str, status_desc: &str) -> String {
    let has_meaningful_stderr = stderr.lines().any(|l| !is_backend_event_or_diag_line(l));
    if has_meaningful_stderr {
        return stderr.to_string();
    }
    let trimmed_stdout = stdout.trim();
    if !trimmed_stdout.is_empty() {
        if stderr.trim().is_empty() {
            return trimmed_stdout.to_string();
        }
        return format!("{stderr}\n{trimmed_stdout}");
    }
    if !stderr.trim().is_empty() {
        stderr.to_string()
    } else {
        format!("Scene detection failed ({status_desc}).")
    }
}

/// RAII guard for a `SidecarProc` entry in `ActiveSidecar`: ensures early `?` or task drop removes, kills, and reaps it.
struct SidecarProcGuard<'a> {
    state: &'a ActiveSidecar,
    pid: u32,
}

impl<'a> SidecarProcGuard<'a> {
    fn register(state: &'a ActiveSidecar, pid: u32, proc: SidecarProc) -> Self {
        if let Ok(mut procs) = state.procs.lock() {
            procs.insert(pid, proc);
        }
        Self { state, pid }
    }

    fn take(&self) -> Result<Option<SidecarProc>, String> {
        Ok(self
            .state
            .procs
            .lock()
            .map_err(|e| e.to_string())?
            .remove(&self.pid))
    }
}

impl Drop for SidecarProcGuard<'_> {
    fn drop(&mut self) {
        let leftover = self
            .state
            .procs
            .lock()
            .ok()
            .and_then(|mut procs| procs.remove(&self.pid));
        if let Some(SidecarProc { mut child, .. }) = leftover {
            let pid = self.pid;
            let _ = std::thread::Builder::new()
                .name("reap-sidecar".into())
                .spawn(move || {
                    let _ = kill_process_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                });
        }
    }
}

fn write_manifest_atomic(output_dir: &Path, manifest: &Value) -> Result<PathBuf, String> {
    let manifest_path = output_dir.join("manifest.json");
    let temp_path = output_dir.join(format!("manifest.{}.tmp", uuid::Uuid::new_v4().simple()));
    let serialized = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("Failed to serialize manifest: {e}"))?;

    fs::write(&temp_path, serialized)
        .map_err(|e| format!("Failed to write temporary manifest: {e}"))?;

    if let Err(e) = fs::rename(&temp_path, &manifest_path) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Failed to finalize manifest file: {e}"));
    }

    Ok(manifest_path)
}

fn build_manifest_from_backend_payload(
    backend_stdout: &str,
    video_path: &str,
    output_dir: &Path,
    episode_cache_id: Option<&str>,
    scene_detection_method: Option<&str>,
    import_method: Option<&str>,
) -> Result<Value, String> {
    let backend_payload: Value = serde_json::from_str(backend_stdout)
        .map_err(|e| format!("Backend output is not valid JSON: {e}"))?;

    let scenes = backend_payload
        .get("scenes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let scene_count = scenes.len();

    // the clip list comes from the final scenes, since INITIAL_CLIPS_READY carries null paths
    let source_name = Path::new(video_path)
        .file_name()
        .and_then(|x| x.to_str())
        .unwrap_or(video_path)
        .to_string();

    let derived_initial_clips = scenes
        .iter()
        .enumerate()
        .map(|(idx, scene)| {
            let scene_index = scene
                .get("scene_index")
                .and_then(|v| v.as_u64())
                .unwrap_or(idx as u64);

            let start_sec = scene
                .get("start_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let end_sec = scene
                .get("end_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or(start_sec);

            let clip_path = scene.get("clip_path").cloned().unwrap_or(Value::Null);
            let clip_mode = scene
                .get("clip_mode")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            // the jpg poster in video mode; never the source video, which an <img> reads whole
            let thumbnail = scene
                .get("thumbnail")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let thumbnail_ready = scene
                .get("thumbnail_ready")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);

            json!({
                "scene_index": scene_index,
                "start_sec": start_sec,
                "end_sec": end_sec,
                "path": video_path,
                "thumbnail": thumbnail,
                "thumbnail_ready": thumbnail_ready,
                "original_file": source_name,
                "original_path": video_path,
                "clip_path": clip_path,
                "clip_mode": clip_mode,
            })
        })
        .collect::<Vec<Value>>();

    let manifest = json!({
        "schemaVersion": "1.0.0",
        "manifestId": format!("{}", uuid::Uuid::new_v4()),
        "createdAtUnix": now_unix_seconds(),
        "source": {
            "videoPath": video_path,
            "episodeCacheId": episode_cache_id,
            "outputDir": output_dir,
            "sceneDetectionMethod": scene_detection_method.unwrap_or("transnetv2_gpu"),
            "importMethod": import_method.unwrap_or("video_files"),
        },
        "summary": {
            "sceneCount": scene_count,
            "initialClipCount": derived_initial_clips.len(),
        },
        "initialClips": derived_initial_clips,
        "scenes": scenes,
        "backendPayload": backend_payload,
    });

    Ok(manifest)
}

/// a manifest from INITIAL_CLIPS_READY, written before any cut
fn build_preliminary_manifest(
    initial_clips_json: &str,
    video_path: &str,
    output_dir: &Path,
    episode_cache_id: Option<&str>,
    scene_detection_method: Option<&str>,
    import_method: Option<&str>,
) -> Result<Value, String> {
    let initial_clips: Vec<Value> = serde_json::from_str(initial_clips_json)
        .map_err(|e| format!("INITIAL_CLIPS payload is not valid JSON: {e}"))?;

    let scenes = initial_clips
        .iter()
        .map(|c| {
            json!({
                "scene_index": c.get("scene_index").cloned().unwrap_or(Value::Null),
                "start_sec": c.get("start_sec").cloned().unwrap_or(Value::Null),
                "end_sec": c.get("end_sec").cloned().unwrap_or(Value::Null),
                "clip_path": Value::Null,
                "clip_mode": "",
            })
        })
        .collect::<Vec<Value>>();

    Ok(json!({
        "schemaVersion": "1.0.0",
        "manifestId": format!("{}", uuid::Uuid::new_v4()),
        "createdAtUnix": now_unix_seconds(),
        "preliminary": true,
        "source": {
            "videoPath": video_path,
            "episodeCacheId": episode_cache_id,
            "outputDir": output_dir,
            "sceneDetectionMethod": scene_detection_method.unwrap_or("transnetv2_gpu"),
            "importMethod": import_method.unwrap_or("video_files"),
        },
        "summary": {
            "sceneCount": scenes.len(),
            "initialClipCount": initial_clips.len(),
        },
        "initialClips": initial_clips,
        "scenes": scenes,
    }))
}

#[tauri::command]
pub async fn detect_scenes(
    app: AppHandle,
    sidecar_state: State<'_, ActiveSidecar>,
    video_path: String,
    episode_cache_id: Option<String>,
    custom_path: Option<String>,
    scene_detection_method: Option<String>,
    import_method: Option<String>,
    preserve_scene_cache: Option<bool>,
    quiet: Option<bool>,
) -> Result<String, String> {
    let video_name = file_name_only(&video_path);

    let base_dir = resolve_episodes_storage_dir(&app, custom_path.as_deref())?;

    let has_episode_dir = episode_cache_id.is_some();
    let output_dir = if let Some(raw_id) = episode_cache_id.as_deref() {
        let id = sanitize_episode_cache_id(raw_id)?;
        base_dir.join(id)
    } else {
        base_dir
    };

    std::fs::create_dir_all(&output_dir).map_err(|e| e.to_string())?;
    let preserve_cache = preserve_scene_cache.unwrap_or(false);
    // never wipe the shared episodes_storage root when no per-episode folder was provided
    if has_episode_dir {
        prepare_episode_output_dir(&output_dir, preserve_cache);
    }
    let output_dir_str = output_dir.to_string_lossy().to_string();

    console_log(
        "SCENE|start",
        &format!(
            "video={video_name} output_dir={}",
            dir_name_only(&output_dir)
        ),
    );

    let output_dir_base = dir_name_only(&output_dir);

    let method = scene_detection_method
        .clone()
        .unwrap_or_else(|| "transnetv2_gpu".to_string());
    let has_cached_npy =
        preserve_cache && has_exact_transnet_cache(&output_dir, Path::new(&video_path));
    // transnetv2 needs the ai env unless the matching video's .npy scene cache already exists; every other method runs on the sidecar
    let needs_ai = method == "transnetv2_gpu" && !has_cached_npy;

    let mut cmd = if needs_ai {
        amverge_ai_command(&app)?
    } else {
        amverge_command(&app)?
    };

    console_log(
        "SCENE|spawn",
        &format!(
            "mode={} exe={} ai={needs_ai} args=[backend,{video_name},{output_dir_base}]",
            if cfg!(debug_assertions) { "dev" } else { "prod" },
            amverge_exe_name()
        ),
    );

    // run with writable output_dir as cwd rather than the read-only installed app directory
    cmd.current_dir(&output_dir);

    // the cli picks copy vs re-encode per scene (keyframe-bounded scenes copy, the rest re-encode);
    // `--` ensures video paths beginning with `-` are never parsed as CLI flags
    let mut child = cmd
        .arg("backend")
        .arg("--")
        .arg(&video_path)
        .arg(&output_dir_str)
        .arg(&method)
        .arg(import_method.clone().unwrap_or_else(|| "video_files".to_string()))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn amverge backend: {e}"))?;

    let child_pid = child.id();
    bind_to_app_lifetime(child_pid);
    console_log("SCENE|pid", &format!("pid={}", child_pid));

    let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;

    let sidecar_guard = SidecarProcGuard::register(
        &sidecar_state,
        child_pid,
        SidecarProc {
            episode_cache_id: episode_cache_id.clone(),
            child,
        },
    );

    let stderr_accum = Arc::new(Mutex::new(String::new()));
    let app_for_stderr = app.clone();
    let app_for_stdout = app.clone();
    let stderr_accum_for_thread = Arc::clone(&stderr_accum);

    // cloned so the stderr thread can write the preliminary manifest
    let output_dir_for_thread = output_dir.clone();
    let video_path_for_thread = video_path.clone();
    let episode_cache_id_for_thread = episode_cache_id.clone();
    let scene_method_for_thread = scene_detection_method.clone();
    let import_method_for_thread = import_method.clone();
    let quiet = quiet.unwrap_or(false);

    let stderr_handle = tokio::task::spawn_blocking(move || {
        let mut reader = BufReader::new(stderr);
        let mut buf = Vec::new();

        while let Ok(Some(line)) = read_lossy_line_sync(&mut reader, &mut buf) {
            let sanitized = sanitize_for_console(&line);

            if let Ok(mut acc) = stderr_accum_for_thread.lock() {
                acc.push_str(&line);
                acc.push('\n');
                if acc.len() > STDERR_TAIL_BYTES {
                    let mut cut = acc.len() - STDERR_TAIL_BYTES;
                    while !acc.is_char_boundary(cut) {
                        cut += 1;
                    }
                    acc.drain(..cut);
                }
            }

            if let Some((percent, message)) = parse_progress_line(&line) {
                if !quiet {
                    let _ = app_for_stderr.emit(
                        "scene_progress",
                        ProgressPayload { percent, message },
                    );
                }
            } else if let Some(clips_json) = line.strip_prefix("INITIAL_CLIPS_READY|") {
                let _ = app_for_stderr.emit(
                    "initial_clips_ready",
                    InitialClipsPayload {
                        clips_json: clips_json.to_string(),
                        episode_cache_id: episode_cache_id_for_thread.clone(),
                    },
                );
                // a preliminary manifest as soon as scenes are known
                match build_preliminary_manifest(
                    clips_json,
                    &video_path_for_thread,
                    &output_dir_for_thread,
                    episode_cache_id_for_thread.as_deref(),
                    scene_method_for_thread.as_deref(),
                    import_method_for_thread.as_deref(),
                ) {
                    Ok(m) => {
                        let _ = write_manifest_atomic(&output_dir_for_thread, &m);
                    }
                    Err(e) => console_log(
                        "SCENE|manifest",
                        &format!("preliminary manifest skipped: {e}"),
                    ),
                }
            } else if line.trim() == "PHASE1_COMPLETE" {
                let _ = app_for_stderr.emit(
                    "phase1_complete",
                    Phase1CompletePayload {
                        episode_cache_id: episode_cache_id_for_thread.clone(),
                    },
                );
            } else if let Some(rest) = line.strip_prefix("REENCODE_PROGRESS|") {
                // REENCODE_PROGRESS|<done>|<total>
                let parts: Vec<&str> = rest.splitn(2, '|').collect();
                if parts.len() == 2 {
                    if let (Ok(done), Ok(total)) =
                        (parts[0].trim().parse::<u32>(), parts[1].trim().parse::<u32>())
                    {
                        let _ = app_for_stderr
                            .emit(
                                "reencode_progress",
                                ReencodeProgressPayload {
                                    done,
                                    total,
                                    episode_cache_id: episode_cache_id_for_thread.clone(),
                                },
                            );
                    }
                }
            } else if let Some(pos_str) = line.strip_prefix("THUMBNAIL_READY|") {
                if let Ok(position) = pos_str.trim().parse::<u32>() {
                    let _ = app_for_stderr.emit(
                        "thumbnail_ready",
                        ThumbnailReadyPayload {
                            position,
                            episode_cache_id: episode_cache_id_for_thread.clone(),
                        },
                    );
                }
            } else if let Some(rest) = line.strip_prefix("CLIP_READY|") {
                // CLIP_READY|<scene_index>|<clip_path>|<clip_mode>
                if let Some((scene_index, clip_path, clip_mode)) = parse_clip_ready_line(rest) {
                    let _ = app_for_stderr.emit(
                        "clip_ready",
                        ClipReadyPayload {
                            scene_index,
                            clip_path,
                            clip_mode,
                            episode_cache_id: episode_cache_id_for_thread.clone(),
                        },
                    );
                }
            } else if let Some(rest) = line.strip_prefix("PAIR_RESULT|") {
                let parts: Vec<&str> = rest.splitn(3, '|').collect();
                if parts.len() == 3 {
                    if let (Ok(pos_a), Ok(pos_b)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
                        let should_merge = parts[2].trim() == "1";
                        let _ = app_for_stderr.emit(
                            "pair_result",
                            PairResultPayload { pos_a, pos_b, should_merge },
                        );
                    }
                }
            } else if line.trim() == "PROCESSING_COMPLETE" {
                let _ = app_for_stderr.emit("processing_complete", ());
            } else {
                emit_console_log(&app_for_stderr, "python", "log", &sanitized);
            }
        }
    });

    let stdout_string = tokio::task::spawn_blocking(move || {
        let mut reader = BufReader::new(stdout);
        let mut raw = Vec::new();
        reader
            .read_to_end(&mut raw)
            .map(|_| String::from_utf8_lossy(&raw).into_owned())
    })
    .await
    .map_err(|e| format!("stdout thread panicked: {e}"))?
    .map_err(|e| format!("Failed reading stdout: {e}"))?;

    let _ = stderr_handle.await;

    // an abort already took this process out of the map
    let child_for_wait = sidecar_guard.take()?;

    let Some(SidecarProc { child: mut child_for_wait, .. }) = child_for_wait else {
        return Err("Scene detection was canceled.".to_string());
    };

    let status = tokio::task::spawn_blocking(move || child_for_wait.wait())
        .await
        .map_err(|e| format!("wait thread panicked: {e}"))?
        .map_err(|e| format!("Failed waiting for python: {e}"))?;

    console_log(
        "SCENE|end",
        &format!("video={video_name} status={}", status),
    );

    if !status.success() {
        let err = stderr_accum
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "Python failed (stderr lock poisoned)".to_string());

        console_log(
            "ERROR|detect_scenes",
            &format!("video={video_name} exit={status}"),
        );
        console_log("ERROR|detect_scenes", "backend_stderr_dump_begin");
        for l in err.lines() {
            let sanitized = sanitize_line_with_known_paths(
                l,
                &video_path,
                &video_name,
                &output_dir_str,
                &output_dir_base,
            );
            if !is_backend_event_or_diag_line(&sanitized) {
                emit_console_log(&app_for_stdout, "python", "log", &sanitized);
            }
        }
        console_log("ERROR|detect_scenes", "backend_stderr_dump_end");
        return Err(format_detect_scenes_error(
            &err,
            &stdout_string,
            &status.to_string(),
        ));
    }

    let manifest = build_manifest_from_backend_payload(
        &stdout_string,
        &video_path,
        &output_dir,
        episode_cache_id.as_deref(),
        scene_detection_method.as_deref(),
        import_method.as_deref(),
    )?;
    let manifest_path = write_manifest_atomic(&output_dir, &manifest)?;
    console_log(
        "SCENE|manifest",
        &format!("wrote={}", manifest_path.to_string_lossy()),
    );

    Ok(stdout_string)
}

#[tauri::command]
pub async fn load_episode_manifest(
    app: AppHandle,
    episode_cache_id: String,
    custom_path: Option<String>,
) -> Result<String, String> {
    let base_dir = resolve_episodes_storage_dir(&app, custom_path.as_deref())?;

    let id = sanitize_episode_cache_id(&episode_cache_id)?;
    let manifest_path = base_dir.join(id).join("manifest.json");

    let content = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read manifest '{}': {e}", manifest_path.to_string_lossy()))?;

    // validate json shape at read time so frontend always receives parseable content
    let _: Value = serde_json::from_str(&content)
        .map_err(|e| format!("Manifest is not valid JSON: {e}"))?;

    Ok(content)
}

#[tauri::command]
pub async fn abort_detect_scenes(
    sidecar_state: State<'_, ActiveSidecar>,
    episode_cache_id: Option<String>,
) -> Result<(), String> {
    // out of the map first, so detect_scenes' wait path sees it gone and reports a cancel
    let procs = sidecar_state.take_procs(episode_cache_id.as_deref());

    if procs.is_empty() {
        console_log("ABORT", "no active sidecar to kill");
        return Ok(());
    }

    let mut first_error: Option<String> = None;
    for (pid, SidecarProc { mut child, .. }) in procs {
        console_log("ABORT", &format!("killing process group pid={pid}"));

        // kill every matching process tree rather than aborting the loop on the first error
        match kill_process_tree_async(pid).await {
            Ok(result) => {
                if result.status.success() {
                    console_log("ABORT", &format!("killed process group pid={pid} ok"));
                } else {
                    let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
                    console_log("ABORT", &format!("kill process group pid={pid} failed: {stderr}"));
                }
            }
            Err(e) => {
                console_log("ABORT", &format!("kill process group pid={pid} error: {e}"));
                if first_error.is_none() {
                    first_error = Some(e);
                }
            }
        }

        // reap the Child handle off the async runtime so killed sidecars never linger as zombies
        let _ = tokio::task::spawn_blocking(move || {
            let _ = child.kill();
            let _ = child.wait();
        })
        .await;
    }

    if let Some(err) = first_error {
        return Err(err);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_prefix_matches_fips_vector() {
        // SHA-1("abc") = a9993e364706816aba3e25717850c26c9cd0d89d
        assert_eq!(sha1_hex_12("abc"), "a9993e364706");
        assert_eq!(sha1_hex_12(""), "da39a3ee5e6b");
    }

    #[test]
    fn clip_ready_parser_preserves_pipes_in_clip_path() {
        let (idx, path, mode) =
            parse_clip_ready_line("12|/Users/test/Episode 1 | Cut/scene_012.mp4|copy").unwrap();
        assert_eq!(idx, 12);
        assert_eq!(
            path.as_deref(),
            Some("/Users/test/Episode 1 | Cut/scene_012.mp4")
        );
        assert_eq!(mode, "copy");

        let (idx_empty, path_empty, mode_empty) = parse_clip_ready_line("3||failed").unwrap();
        assert_eq!(idx_empty, 3);
        assert_eq!(path_empty, None);
        assert_eq!(mode_empty, "failed");
    }

    #[test]
    fn prepare_episode_output_dir_cleans_subdirs_and_respects_preserve_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::create_dir_all(dir.join("scenes")).unwrap();
        fs::create_dir_all(dir.join("thumbnails")).unwrap();
        fs::write(dir.join("scenes/old.mp4"), b"x").unwrap();
        fs::write(dir.join("thumbnails/old.jpg"), b"y").unwrap();
        fs::write(dir.join("manifest.json"), b"{}").unwrap();
        fs::write(dir.join("scenes_abc_transnet_secs.npy"), b"npy").unwrap();

        prepare_episode_output_dir(dir, true);
        assert!(!dir.join("scenes").exists());
        assert!(!dir.join("thumbnails").exists());
        assert!(!dir.join("manifest.json").exists());
        assert!(dir.join("scenes_abc_transnet_secs.npy").is_file());

        prepare_episode_output_dir(dir, false);
        assert!(!dir.join("scenes_abc_transnet_secs.npy").exists());
    }

    #[test]
    fn format_detect_scenes_error_falls_back_to_stdout_when_stderr_has_only_diag() {
        let msg = format_detect_scenes_error(
            "[diag] scene backend via AMVerge CLI\n",
            "Install with: pip install amverge[ml]\n",
            "exit status: 1",
        );
        assert!(msg.contains("pip install amverge[ml]"));
    }

    #[test]
    fn exact_transnet_cache_ignores_unrelated_npy_files() {
        let tmp = tempfile::tempdir().unwrap();
        let video = tmp.path().join("ep01.mp4");
        fs::write(&video, b"video-data").unwrap();
        let out = tmp.path().join("out");
        fs::create_dir_all(&out).unwrap();

        // Stale unrelated .npy files must NOT trick detect_scenes into skipping the AI env
        fs::write(out.join("scenes_000000000000_transnet_secs.npy"), b"1").unwrap();
        fs::write(out.join("scenes_000000000000_transnet_frames.npy"), b"2").unwrap();
        assert!(!has_exact_transnet_cache(&out, &video));

        // Exact prefix for this video hits
        let prefix = video_cache_prefix(&video).unwrap();
        fs::write(out.join(format!("{prefix}_transnet_secs.npy")), b"1").unwrap();
        fs::write(out.join(format!("{prefix}_transnet_frames.npy")), b"2").unwrap();
        assert!(has_exact_transnet_cache(&out, &video));
    }

    #[test]
    fn strip_windows_verbatim_prefix_restores_unc_and_drive_paths() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\nas\anime\ep01.mkv"),
            r"\\nas\anime\ep01.mkv"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Videos\ep01.mkv"),
            r"C:\Videos\ep01.mkv"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\nas\anime\ep01.mkv"),
            r"\\nas\anime\ep01.mkv"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"C:\Videos\ep01.mkv"),
            r"C:\Videos\ep01.mkv"
        );
    }
}
