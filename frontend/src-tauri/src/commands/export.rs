use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::payloads::{PassLogPayload, PassPreviewPayload, PassProgressPayload, ProgressPayload};
use crate::state::{ActiveFfmpegPids, ExportAbortState};
use crate::utils::logging::{
    console_log, emit_console_log, emit_rust_error, sanitize_for_console,
};
use crate::utils::paths::file_name_only;
use crate::utils::sidecar::{
    amverge_ai_command, amverge_command, amverge_exe_name, parse_progress_line, run_cli_process,
};

mod audio;
mod hardware;
mod ops;
mod types;

pub use types::{
    ExportOptionsPayload, GpuEncoderCapabilitiesPayload, NvidiaEncoderDetectionPayload,
};

/// one clip to export: a whole pre-cut file, or a source range the cli exports in the chosen mode
#[derive(serde::Deserialize, serde::Serialize)]
pub(crate) struct ClipSpec {
    input: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    start_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    end_sec: Option<f64>,
    /// the number a separate export's "####" becomes; the cli uses the position when absent
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scene_index: Option<u32>,
}

/// per-session keyframe scans the cli reuses across exports; wiped on launch and exit
fn keyframe_cache_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_cache_dir().ok().map(|dir| dir.join("export_keyframes"))
}

pub fn clear_keyframe_cache(app: &AppHandle) {
    if let Some(dir) = keyframe_cache_dir(app) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

struct ExportAbortGuard {
    abort_requested: Arc<std::sync::atomic::AtomicBool>,
    active_pids: Arc<Mutex<Vec<u32>>>,
}

impl Drop for ExportAbortGuard {
    fn drop(&mut self) {
        self.abort_requested.store(false, Ordering::SeqCst);
        if let Ok(mut lock) = self.active_pids.lock() {
            lock.clear();
        }
    }
}

/// rejects separators or parent refs in the final component, so a merge name can't traverse
fn validate_save_path_filename(path: &std::path::Path) -> Result<(), String> {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Output path has no file name component.".to_string())?;
    if file_name.is_empty() || file_name == "." || file_name == ".." {
        return Err("Output file name is invalid.".into());
    }
    if file_name.contains('/') || file_name.contains('\\') || file_name.contains('\0') {
        return Err("Output file name contains invalid characters.".into());
    }
    Ok(())
}

fn normalize_save_path(save_path: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::from(save_path);
    if path.extension().is_none() {
        path.set_extension("mp4");
    }
    if let Some(parent) = path.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    Ok(path)
}

/// checks whether cli help output advertises a specific option token
fn help_advertises_flag(text: &str, flag: &str) -> bool {
    text.split(|c: char| c.is_whitespace() || matches!(c, ',' | '/' | '|' | '[' | ']' | '(' | ')'))
        .any(|token| {
            token
                .strip_prefix(flag)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('='))
        })
}

type CliHelpCacheKey = (PathBuf, Option<SystemTime>);

static CLI_GPU_BACKEND_FLAG_CACHE: OnceLock<Mutex<HashMap<CliHelpCacheKey, bool>>> =
    OnceLock::new();

/// caches whether the resolved cli binary accepts `--gpu-backend` on `export`
fn cli_supports_gpu_backend_sync(mut help_cmd: std::process::Command) -> bool {
    let exe = PathBuf::from(help_cmd.get_program());
    let modified = std::fs::metadata(&exe).and_then(|m| m.modified()).ok();
    let key = (exe, modified);
    let cache = CLI_GPU_BACKEND_FLAG_CACHE.get_or_init(|| Mutex::new(HashMap::new()));

    if let Ok(guard) = cache.lock() {
        if let Some(&supported) = guard.get(&key) {
            return supported;
        }
    }

    help_cmd
        .args(["export", "--help"])
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .env("COLUMNS", "200")
        .env_remove("FORCE_COLOR")
        .env_remove("CLICOLOR_FORCE");

    let output = match crate::utils::process::output_bound(&mut help_cmd) {
        Ok(out) if out.status.success() => out,
        _ => return false,
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let supported = help_advertises_flag(&stdout, "--gpu-backend")
        || help_advertises_flag(&stderr, "--gpu-backend");

    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, supported);
    }
    supported
}

/// the cli `--codec`: stream copy for remux, the profile's codec for encode
fn codec_for(options: Option<&ExportOptionsPayload>) -> String {
    match options {
        Some(o) if o.workflow().contains("remux") => "copy".to_string(),
        Some(o) => o.codec.clone(),
        None => "copy".to_string(),
    }
}

/// a concise message from the cli's structured preflight error, falling back to `message`
fn cli_error_message(error: &serde_json::Map<String, Value>) -> String {
    if let Some(message) = error.get("message").and_then(Value::as_str) {
        return message.to_string();
    }
    if error.get("code").and_then(Value::as_str) == Some("copy_container_incompatible") {
        let stream = error.get("stream_type").and_then(Value::as_str).unwrap_or("stream");
        let index = error.get("stream_index").and_then(Value::as_str).unwrap_or("?");
        let codec = error.get("codec").and_then(Value::as_str).unwrap_or("unknown codec");
        let container = error.get("container").and_then(Value::as_str).unwrap_or("this container");
        return format!(
            "Cannot stream-copy {stream} stream {index} ({codec}) into {container}. Choose a compatible container or re-encode that stream."
        );
    }
    "Export failed".to_string()
}

#[tauri::command]
pub async fn export_audio_clip(
    app: AppHandle,
    source_path: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    output_path: String,
    format: String,
) -> Result<String, String> {
    audio::export_audio_clip_inner(app, source_path, start_sec, end_sec, output_path, format).await
}

#[tauri::command]
pub async fn export_vocals_clip(
    app: AppHandle,
    source_path: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    output_path: String,
    format: String,
) -> Result<String, String> {
    audio::export_vocals_clip_inner(app, source_path, start_sec, end_sec, output_path, format).await
}

/// exports the selected clips with `amverge export --ipc`, forwarding progress; returns the produced paths
#[tauri::command]
pub async fn export_clips(
    app: AppHandle,
    abort_state: State<'_, ExportAbortState>,
    clips: Vec<ClipSpec>,
    save_path: String,
    merge_enabled: bool,
    export_options: Option<ExportOptionsPayload>,
    audio_track: Option<u32>,
    audio_language: Option<String>,
) -> Result<Vec<String>, String> {
    abort_state.abort_requested.store(false, Ordering::SeqCst);
    if let Ok(mut lock) = abort_state.pids.lock() {
        lock.clear();
    }
    let abort_requested = abort_state.abort_requested.clone();
    let active_pids = abort_state.pids.clone();
    let _abort_guard = ExportAbortGuard {
        abort_requested: abort_requested.clone(),
        active_pids: active_pids.clone(),
    };

    if clips.is_empty() {
        return Ok(Vec::new());
    }

    // every input must still exist; the working folder can be wiped after import
    {
        let mut missing: Vec<String> = Vec::new();
        for clip in &clips {
            if !std::path::Path::new(&clip.input).exists() {
                missing.push(file_name_only(&clip.input));
                if missing.len() >= 3 {
                    break;
                }
            }
        }
        if !missing.is_empty() {
            return Err(format!(
                "Source clip(s) no longer exist on disk: {}. Re-import the episode and try again.",
                missing.join(", ")
            ));
        }
    }

    let normalized_save_path = normalize_save_path(&save_path)?;
    validate_save_path_filename(&normalized_save_path)?;

    let out_dir = normalized_save_path
        .parent()
        .ok_or("Invalid save path")?
        .to_string_lossy()
        .to_string();
    let stem = normalized_save_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Invalid filename")?
        .to_string();
    let container = normalized_save_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4")
        .to_ascii_lowercase();

    let is_audio_only = export_options
        .as_ref()
        .map(|o| o.workflow() == "audio_only")
        .unwrap_or(false)
        || container == "mp3"
        || container == "wav";

    if is_audio_only {
        let fmt = if container == "wav" { "wav" } else { "mp3" };
        let ffmpeg = crate::utils::ffmpeg::resolve_bundled_tool(&app, "ffmpeg")?;
        let total = clips.len();
        let mut outputs: Vec<String> = Vec::with_capacity(total);

        for (idx, clip) in clips.iter().enumerate() {
            if abort_requested.load(Ordering::SeqCst) {
                return Err("Export canceled.".to_string());
            }

            let out_path = if total == 1 {
                normalized_save_path.clone()
            } else {
                let num = clip.scene_index.unwrap_or(idx as u32);
                PathBuf::from(&out_dir).join(format!("{stem}_{num:04}.{fmt}"))
            };
            let out_str = out_path.to_string_lossy().to_string();

            let pct = ((idx as f64 / total.max(1) as f64) * 100.0).round() as u8;
            let _ = app.emit(
                "scene_progress",
                ProgressPayload {
                    percent: pct,
                    message: format!("Exporting audio {}/{}", idx + 1, total),
                },
            );

            let ff = ffmpeg.clone();
            let src = clip.input.clone();
            let s_sec = clip.start_sec;
            let e_sec = clip.end_sec;
            let out_clone = out_str.clone();
            let fmt_str = fmt.to_string();

            let produced = tokio::task::spawn_blocking(move || {
                audio::run_ffmpeg_audio_extract(&ff, &src, s_sec, e_sec, &out_clone, &fmt_str)
            })
            .await
            .map_err(|e| format!("Audio export task failed: {e}"))??;

            outputs.push(produced);
        }

        let _ = app.emit(
            "scene_progress",
            ProgressPayload {
                percent: 100,
                message: "Audio export complete".to_string(),
            },
        );
        console_log("EXPORT|end", &format!("ok audio files={}", outputs.len()));
        return Ok(outputs);
    }

    let codec = codec_for(export_options.as_ref());
    let audio = export_options
        .as_ref()
        .map(|o| o.audio_mode.clone())
        .unwrap_or_else(|| "copy".to_string());
    // remux profiles set hardware_mode="cpu" in the ui because pure remuxing
    // doesn't encode; pass "auto" when codec=="copy" so --exact-copy can use nvenc
    let hardware = if codec == "copy" {
        "auto".to_string()
    } else {
        export_options
            .as_ref()
            .map(|o| o.hardware_mode.clone())
            .unwrap_or_else(|| "auto".to_string())
    };
    let workers = export_options
        .as_ref()
        .map(|o| o.parallel_exports())
        .unwrap_or(1)
        .max(1);
    let gpu_backend = if hardware == "cpu" {
        None
    } else {
        export_options
            .as_ref()
            .and_then(|o| o.normalized_gpu_backend())
    };
    let cli_gpu_backend = match gpu_backend {
        Some(backend) => {
            let help_cmd = amverge_command(&app)?;
            let supported =
                tokio::task::spawn_blocking(move || cli_supports_gpu_backend_sync(help_cmd))
                    .await
                    .unwrap_or(false);
            supported.then_some(backend)
        }
        None => None,
    };

    console_log(
        "EXPORT|start",
        &format!(
            "clips={} merge={} codec={codec} audio={audio} hw={hardware} dest={}",
            clips.len(),
            merge_enabled,
            file_name_only(&save_path)
        ),
    );

    // the cli reads the input clip list from a temp json file
    let inputs_path = std::env::temp_dir().join(format!("amverge_export_{}.json", std::process::id()));
    std::fs::write(
        &inputs_path,
        serde_json::to_string(&clips).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("Failed to write export input list: {e}"))?;
    let inputs_path_str = inputs_path.to_string_lossy().to_string();

    let mut cmd = amverge_command(&app)?;
    cmd.arg("export")
        .arg("--inputs-json")
        .arg(&inputs_path_str)
        .arg("--output")
        .arg(&out_dir)
        .arg("--name")
        .arg(&stem)
        .arg("--container")
        .arg(&container)
        .arg("--codec")
        .arg(&codec)
        .arg("--audio")
        .arg(&audio)
        .arg("--hardware")
        .arg(&hardware)
        .arg("--workers")
        .arg(workers.to_string());
    if let Some(backend) = cli_gpu_backend {
        cmd.arg("--gpu-backend").arg(backend);
    }
    if let Some(language) = audio_language.as_deref().filter(|l| !l.is_empty()) {
        cmd.arg("--audio-language").arg(language);
    }
    if let Some(track) = audio_track {
        cmd.arg("--audio-track").arg(track.to_string());
    }
    if merge_enabled {
        cmd.arg("--merge");
    } else if clips.len() == 1 && !stem.contains("####") {
        // solo-clip save dialogs pass an exact target filename, never a #### pattern
        cmd.arg("--exact-name");
    }
    if codec == "copy" {
        // neighbouring scenes in one keyframe interval would otherwise export the same frames
        // or bleed unselected scenes into a merged stream copy
        cmd.arg("--exact-copy");
        if let Some(dir) = keyframe_cache_dir(&app) {
            cmd.arg("--keyframe-cache-dir").arg(dir);
        }
    }
    cmd.arg("--ipc");

    console_log(
        "EXPORT|spawn",
        &format!("exe={} merge={merge_enabled} workers={workers}", amverge_exe_name()),
    );

    let app_for_err = app.clone();
    let output = run_cli_process(cmd, "amverge CLI", Some(&active_pids), move |line| {
        if let Some((percent, message)) = parse_progress_line(line) {
            let _ = app_for_err.emit("scene_progress", ProgressPayload { percent, message });
        } else if let Some(rest) = line.strip_prefix("CLIP_READY|") {
            let mut parts = rest.splitn(3, '|').skip(1);
            let path = parts.next().unwrap_or("");
            let mode = match parts.next().unwrap_or("") {
                "reencode" => "re-encoded",
                "copy" => "stream copy",
                other => other,
            };
            emit_console_log(&app_for_err, "python", "log", &format!("✓ {} · {mode}", file_name_only(path)));
        } else if !line.trim().is_empty() {
            emit_console_log(&app_for_err, "python", "log", &sanitize_for_console(line));
        }
    })
    .await?;

    let _ = std::fs::remove_file(&inputs_path);

    if abort_requested.load(Ordering::SeqCst) {
        return Err("Export canceled.".to_string());
    }

    if let Ok(payload) = serde_json::from_str::<Value>(output.stdout.trim()) {
        if let Some(err) = payload.get("error").and_then(|e| e.as_object()) {
            let msg = cli_error_message(err);
            emit_rust_error(&app, "commands/export.rs:export_clips", &msg);
            return Err(msg);
        }
        let outputs: Vec<String> = payload
            .get("outputs")
            .and_then(|o| o.as_array())
            .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
            .unwrap_or_default();
        if output.status.success() {
            console_log("EXPORT|end", &format!("ok files={}", outputs.len()));
            return Ok(outputs);
        }
    }

    let err = output.stderr.trim().to_string();
    console_log("ERROR|export_clips", &format!("exit={}", output.status));
    Err(if err.is_empty() {
        format!("Export failed ({})", output.status)
    } else {
        err
    })
}

/// a pass's cli subcommand and whether it needs the ai env
fn pass_cli_command(pass: &str) -> Result<(&'static str, bool), String> {
    match pass {
        "depth" => Ok(("depth-map", true)),
        "upscale" => Ok(("upscale", true)),
        other => Err(format!("Unknown export pass: {other}")),
    }
}

/// runs one post-export pass, streaming progress, preview frames and log lines; `abort_export` stops it
#[tauri::command]
pub async fn run_export_pass(
    app: AppHandle,
    abort_state: State<'_, ExportAbortState>,
    pass: String,
    input_path: String,
    output_path: String,
    args: Vec<String>,
    delete_input: Option<bool>,
) -> Result<String, String> {
    let (cli_cmd, needs_ai) = pass_cli_command(&pass)?;

    if !std::path::Path::new(&input_path).exists() {
        return Err(format!("Pass input no longer exists: {}", file_name_only(&input_path)));
    }
    if let Some(parent) = std::path::Path::new(&output_path).parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }

    abort_state.abort_requested.store(false, Ordering::SeqCst);
    let abort_requested = abort_state.abort_requested.clone();
    let active_pids = abort_state.pids.clone();

    let mut cmd = if needs_ai {
        amverge_ai_command(&app)?
    } else {
        amverge_command(&app)?
    };
    cmd.arg(cli_cmd)
        .arg(&input_path)
        .arg("--output")
        .arg(&output_path)
        .arg("--ipc");
    for a in &args {
        cmd.arg(a);
    }

    console_log(
        "PASS|spawn",
        &format!("pass={pass} in={} out={}", file_name_only(&input_path), file_name_only(&output_path)),
    );

    let app_for_err = app.clone();
    let pass_for_err = pass.clone();
    let label = format!("amverge {cli_cmd}");
    let output = run_cli_process(cmd, &label, Some(&active_pids), move |line| {
        if let Some((percent, message)) = parse_progress_line(line) {
            let _ = app_for_err.emit(
                "pass_progress",
                PassProgressPayload { pass: pass_for_err.clone(), percent, message },
            );
        } else if let Some(rest) = line.strip_prefix("PREVIEW_FRAME|") {
            let parts: Vec<&str> = rest.splitn(3, '|').collect();
            if parts.len() == 3 {
                if let Ok(seq) = parts[2].trim().parse::<u64>() {
                    let _ = app_for_err.emit(
                        "pass_preview",
                        PassPreviewPayload {
                            pass: pass_for_err.clone(),
                            path: parts[1].to_string(),
                            seq,
                        },
                    );
                }
            }
        } else if !line.trim().is_empty() {
            let sanitized = sanitize_for_console(line);
            let _ = app_for_err.emit(
                "pass_log",
                PassLogPayload { pass: pass_for_err.clone(), line: sanitized.clone() },
            );
            console_log("PASS|cli", &sanitized);
        }
    })
    .await?;

    if abort_requested.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(&output_path);
        return Err("Pass canceled.".to_string());
    }

    if output.status.success() && std::path::Path::new(&output_path).exists() {
        if delete_input.unwrap_or(false) {
            let _ = std::fs::remove_file(&input_path);
        }
        console_log("PASS|end", &format!("pass={pass} ok"));
        return Ok(output_path);
    }

    let lines: Vec<&str> = output
        .stderr
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with("PROGRESS|") && !l.starts_with("PREVIEW_FRAME|"))
        .collect();
    let err = lines.join("\n");
    console_log("ERROR|run_export_pass", &format!("pass={pass} exit={}", output.status));
    Err(if err.is_empty() { format!("{pass} pass failed ({})", output.status) } else { err })
}

#[tauri::command]
pub async fn detect_nvidia_encoder_profile() -> Result<NvidiaEncoderDetectionPayload, String> {
    hardware::detect_nvidia_encoder_profile_inner().await
}

#[tauri::command]
pub async fn detect_gpu_encoder_capabilities(
    app: AppHandle,
) -> Result<GpuEncoderCapabilitiesPayload, String> {
    let ffmpeg = crate::utils::ffmpeg::resolve_bundled_tool(&app, "ffmpeg")?;
    hardware::detect_gpu_encoder_capabilities_inner(ffmpeg).await
}

#[tauri::command]
pub async fn fast_merge(
    app: AppHandle,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    clips: Vec<String>,
    output_path: String,
) -> Result<String, String> {
    ops::fast_merge_inner(app, ffmpeg_pids.pids.clone(), clips, output_path).await
}

#[tauri::command]
pub async fn fast_split(
    app: AppHandle,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    input_path: String,
    split_time: f64,
    output_path1: String,
    output_path2: String,
    thumb_path2: String,
) -> Result<(), String> {
    ops::fast_split_inner(
        app,
        ffmpeg_pids.pids.clone(),
        input_path,
        split_time,
        output_path1,
        output_path2,
        thumb_path2,
    )
    .await
}

#[tauri::command]
pub async fn abort_export(abort_state: State<'_, ExportAbortState>) -> Result<String, String> {
    ops::abort_export_inner(abort_state).await
}

/// a temp folder for the per-clip parts of a merged export, so the user's folder only receives merged results
#[tauri::command]
pub async fn create_export_staging_dir() -> Result<String, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);

    let dir = std::env::temp_dir().join(format!("amverge_merge_{}_{}", std::process::id(), stamp));
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create staging folder: {e}"))?;

    Ok(dir.to_string_lossy().to_string())
}

/// removes a staging folder, refusing anything that isn't ours in the temp directory
#[tauri::command]
pub async fn delete_export_staging_dir(dir: String) -> Result<(), String> {
    let path = std::path::PathBuf::from(&dir);

    let is_ours = path.starts_with(std::env::temp_dir())
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("amverge_merge_"));

    if !is_ours {
        return Err("Refusing to remove a folder outside export staging.".to_string());
    }

    if path.exists() {
        let _ = std::fs::remove_dir_all(&path);
    }

    Ok(())
}

/// first free `base`, `base (1)`, ... where no `{name}{suffix}.{extension}` exists for any suffix
#[tauri::command]
pub async fn unique_export_base_name(
    dir: String,
    base: String,
    extension: String,
    suffixes: Vec<String>,
) -> Result<String, String> {
    let dir_path = std::path::PathBuf::from(&dir);
    let taken = |name: &str| {
        std::iter::once("").chain(suffixes.iter().map(String::as_str)).any(|suffix| {
            dir_path.join(format!("{name}{suffix}.{extension}")).exists()
        })
    };

    if !taken(&base) {
        return Ok(base);
    }
    (1..10_000)
        .map(|n| format!("{base} ({n})"))
        .find(|name| !taken(name))
        .ok_or_else(|| "Could not find a free export file name.".to_string())
}

/// outside the export folder the user picked
#[tauri::command]
pub async fn delete_export_intermediates(dir: String, paths: Vec<String>) -> Result<(), String> {
    let dir_path = std::path::PathBuf::from(&dir);

    for candidate in paths {
        let path = std::path::PathBuf::from(&candidate);
        if path.parent() != Some(dir_path.as_path()) {
            continue;
        }
        let _ = std::fs::remove_file(&path);
    }

    Ok(())
}

#[cfg(test)]
mod staging_tests {
    use serde_json::json;

    #[test]
    fn formats_structured_copy_container_error_for_the_ui() {
        let error = json!({
            "code": "copy_container_incompatible",
            "stream_type": "audio",
            "stream_index": "1",
            "codec": "opus",
            "container": "mov"
        });
        assert_eq!(
            super::cli_error_message(error.as_object().unwrap()),
            "Cannot stream-copy audio stream 1 (opus) into mov. Choose a compatible container or re-encode that stream."
        );
    }

    /// mirrors the guard in `delete_export_staging_dir`
    fn is_ours(path: &std::path::Path) -> bool {
        path.starts_with(std::env::temp_dir())
            && path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("amverge_merge_"))
    }

    #[test]
    fn accepts_only_our_own_staging_folders() {
        let ours = std::env::temp_dir().join("amverge_merge_123_456");
        assert!(is_ours(&ours), "a folder we created must be removable");

        // anything else must be refused, however it is dressed up
        for bad in [
            std::env::temp_dir().join("something_else"),
            std::env::temp_dir(),
            std::path::PathBuf::from(r"C:\Windows"),
            std::path::PathBuf::from("/"),
            std::path::PathBuf::from(r"D:\Videosmverge_merge_123"),
        ] {
            assert!(!is_ours(&bad), "must refuse {}", bad.display());
        }
    }

    #[test]
    fn created_dir_is_ours_and_removable() {
        let dir = std::env::temp_dir().join(format!("amverge_merge_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("part_0000.mp4"), b"x").unwrap();

        assert!(is_ours(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(!dir.exists(), "staging folder and its contents are gone");
    }

    #[test]
    fn normalizes_gpu_backend_options() {
        let make = |gpu_backend: Option<&str>| super::ExportOptionsPayload {
            profile_id: "p".to_string(),
            workflow: "video_encode".to_string(),
            editor_target: "none".to_string(),
            codec: "h264_high".to_string(),
            audio_mode: "aac".to_string(),
            hardware_mode: "auto".to_string(),
            gpu_backend: gpu_backend.map(str::to_string),
            parallel_exports: 1,
        };

        assert_eq!(make(None).normalized_gpu_backend(), None);
        assert_eq!(make(Some("")).normalized_gpu_backend(), None);
        assert_eq!(make(Some("auto")).normalized_gpu_backend(), None);
        assert_eq!(make(Some("AUTO")).normalized_gpu_backend(), None);
        assert_eq!(make(Some("unknown")).normalized_gpu_backend(), None);
        assert_eq!(make(Some(" NVIDIA ")).normalized_gpu_backend(), Some("nvidia"));
        assert_eq!(make(Some("amd")).normalized_gpu_backend(), Some("amd"));
        assert_eq!(make(Some("intel")).normalized_gpu_backend(), Some("intel"));
        assert_eq!(make(Some("videotoolbox")).normalized_gpu_backend(), Some("videotoolbox"));
        assert_eq!(make(Some("vaapi")).normalized_gpu_backend(), Some("vaapi"));
    }

    #[test]
    fn detects_gpu_backend_flag_in_cli_help() {
        let legacy_help = "│ --hardware  <str>  auto · gpu · cpu │\n│ --workers  <int>  Parallel clip exports │";
        assert!(!super::help_advertises_flag(legacy_help, "--gpu-backend"));

        let new_help = "│ --hardware  <str>  auto · gpu · cpu │\n│ --gpu-backend  <str>  Preferred GPU backend │";
        assert!(super::help_advertises_flag(new_help, "--gpu-backend"));

        let unrelated = "│ --gpu-backend-extra  <str> │";
        assert!(!super::help_advertises_flag(unrelated, "--gpu-backend"));
    }

    #[cfg(unix)]
    #[test]
    fn caches_cli_gpu_backend_help_probe_per_binary() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let counter_file = dir.path().join("calls.txt");
        let legacy_bin = dir.path().join("amverge_legacy");
        let modern_bin = dir.path().join("amverge_modern");

        std::fs::write(
            &legacy_bin,
            format!("#!/bin/sh\necho x >> \"{}\"\necho \"--hardware --workers\"\n", counter_file.display()),
        )
        .unwrap();
        std::fs::write(
            &modern_bin,
            format!("#!/bin/sh\necho x >> \"{}\"\necho \"--hardware --gpu-backend --workers\"\n", counter_file.display()),
        )
        .unwrap();
        for bin in [&legacy_bin, &modern_bin] {
            let mut perms = std::fs::metadata(bin).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(bin, perms).unwrap();
        }

        assert!(!super::cli_supports_gpu_backend_sync(std::process::Command::new(&legacy_bin)));
        assert!(!super::cli_supports_gpu_backend_sync(std::process::Command::new(&legacy_bin)));
        assert!(super::cli_supports_gpu_backend_sync(std::process::Command::new(&modern_bin)));
        assert!(super::cli_supports_gpu_backend_sync(std::process::Command::new(&modern_bin)));

        let calls = std::fs::read_to_string(&counter_file).unwrap();
        assert_eq!(calls.lines().count(), 2, "each binary should be probed once and cached");
    }
}
