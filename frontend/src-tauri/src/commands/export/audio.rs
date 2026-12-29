use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::Value;
use tauri::{AppHandle, Emitter};

use crate::payloads::ProgressPayload;
use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::logging::{console_log, emit_console_log, sanitize_for_console};
use crate::utils::paths::file_name_only;
use crate::utils::process::apply_no_window;
use crate::utils::sidecar::{amverge_ai_command, parse_progress_line};

pub(super) fn run_ffmpeg_audio_extract(
    ffmpeg: &Path,
    source_path: &str,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    output_path: &str,
    format: &str,
) -> Result<String, String> {
    if !Path::new(source_path).exists() {
        return Err(format!(
            "Source file no longer exists: {}",
            file_name_only(source_path)
        ));
    }

    if let Some(parent) = Path::new(output_path).parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }

    let fmt = format.trim().to_ascii_lowercase();
    let is_wav = fmt == "wav";

    let mut args: Vec<String> = vec!["-y".to_string()];

    if let Some(start) = start_sec.filter(|v| v.is_finite() && *v > 0.0) {
        args.push("-ss".to_string());
        args.push(format!("{start:.6}"));
    }

    args.push("-i".to_string());
    args.push(source_path.to_string());

    if let Some(end) = end_sec.filter(|v| v.is_finite() && *v > 0.0) {
        if let Some(start) = start_sec.filter(|v| v.is_finite() && *v >= 0.0) {
            let duration = end - start;
            if duration > 0.0 {
                args.push("-t".to_string());
                args.push(format!("{duration:.6}"));
            }
        } else {
            args.push("-to".to_string());
            args.push(format!("{end:.6}"));
        }
    }

    args.push("-vn".to_string());

    if is_wav {
        args.extend(["-c:a".to_string(), "pcm_s16le".to_string()]);
    } else {
        args.extend([
            "-c:a".to_string(),
            "libmp3lame".to_string(),
            "-b:a".to_string(),
            "320k".to_string(),
        ]);
    }

    args.push(output_path.to_string());

    let mut cmd = Command::new(ffmpeg);
    apply_no_window(&mut cmd);

    let output = cmd
        .args(&args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to spawn ffmpeg: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        console_log("ERROR|export_audio_clip", stderr.trim());
        return Err("FFmpeg audio export failed. Check the console for details.".to_string());
    }

    Ok(output_path.to_string())
}

pub(super) async fn export_audio_clip_inner(
    app: AppHandle,
    source_path: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    output_path: String,
    format: String,
) -> Result<String, String> {
    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    console_log(
        "AUDIO_EXPORT|start",
        &format!(
            "in={} out={} fmt={format}",
            file_name_only(&source_path),
            file_name_only(&output_path)
        ),
    );

    let result = tokio::task::spawn_blocking(move || {
        run_ffmpeg_audio_extract(
            &ffmpeg,
            &source_path,
            start_sec,
            end_sec,
            &output_path,
            &format,
        )
    })
    .await
    .map_err(|e| format!("Audio export task failed: {e}"))??;

    console_log("AUDIO_EXPORT|end", &format!("ok out={}", file_name_only(&result)));
    Ok(result)
}

pub(super) async fn export_vocals_clip_inner(
    app: AppHandle,
    source_path: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    output_path: String,
    format: String,
) -> Result<String, String> {
    if !Path::new(&source_path).exists() {
        return Err(format!(
            "Source file no longer exists: {}",
            file_name_only(&source_path)
        ));
    }

    if let Some(parent) = Path::new(&output_path).parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }

    let fmt = if format.trim().eq_ignore_ascii_case("wav") {
        "wav"
    } else {
        "mp3"
    };

    let mut cmd = amverge_ai_command(&app)?;
    cmd.arg("vocals")
        .arg("extract")
        .arg("--input")
        .arg(&source_path)
        .arg("--output")
        .arg(&output_path);

    if let Some(start) = start_sec.filter(|v| v.is_finite() && *v >= 0.0) {
        cmd.arg("--start").arg(format!("{start:.6}"));
    }
    if let Some(end) = end_sec.filter(|v| v.is_finite() && *v > 0.0) {
        cmd.arg("--end").arg(format!("{end:.6}"));
    }

    cmd.arg("--format").arg(fmt).arg("--ipc");

    console_log(
        "VOCALS_EXPORT|spawn",
        &format!(
            "in={} out={} fmt={fmt}",
            file_name_only(&source_path),
            file_name_only(&output_path)
        ),
    );

    let app_for_out = app.clone();
    let app_for_err = app.clone();
    let handle_ipc_line = move |app_handle: &AppHandle, line: &str| {
        if let Some((percent, message)) = parse_progress_line(line) {
            let _ = app_handle.emit("vocals_progress", ProgressPayload { percent, message: message.clone() });
            if !message.trim().is_empty() {
                emit_console_log(app_handle, "python", "log", &sanitize_for_console(&message));
            }
        } else if let Some(rest) = line.trim().strip_prefix("STAGE|") {
            let msg = rest.splitn(2, '|').nth(1).unwrap_or(rest).trim();
            if !msg.is_empty() {
                let _ = app_handle.emit(
                    "vocals_progress",
                    ProgressPayload {
                        percent: 5,
                        message: msg.to_string(),
                    },
                );
                emit_console_log(app_handle, "python", "log", &sanitize_for_console(msg));
            }
        } else if !line.trim().is_empty() && !line.trim().starts_with("RESULT|") {
            emit_console_log(app_handle, "python", "log", &sanitize_for_console(line));
        }
    };
    let output = crate::utils::sidecar::run_cli_process_streaming(
        cmd,
        "amverge vocals",
        None,
        move |line| handle_ipc_line(&app_for_out, line),
        move |line| handle_ipc_line(&app_for_err, line),
    )
    .await?;

    let mut result_path: Option<String> = None;
    let mut ipc_error: Option<String> = None;

    for line in output.stdout.lines().chain(output.stderr.lines()) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("RESULT|") {
            if let Ok(val) = serde_json::from_str::<Value>(rest) {
                if let Some(out) = val.get("output").and_then(Value::as_str) {
                    result_path = Some(out.to_string());
                } else if let Some(out) = val.get("output_path").and_then(Value::as_str) {
                    result_path = Some(out.to_string());
                }
            }
        } else if let Some(rest) = trimmed.strip_prefix("ERROR|") {
            ipc_error = Some(rest.trim().to_string());
        }
    }

    if let Some(err) = ipc_error {
        console_log("ERROR|export_vocals_clip", &sanitize_for_console(&err));
        return Err(err);
    }

    if output.status.success() {
        let final_path = result_path.unwrap_or(output_path);
        console_log(
            "VOCALS_EXPORT|end",
            &format!("ok out={}", file_name_only(&final_path)),
        );
        return Ok(final_path);
    }

    let err = output
        .stderr
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with("PROGRESS|"))
        .collect::<Vec<_>>()
        .join("\n");
    console_log("ERROR|export_vocals_clip", &format!("exit={}", output.status));
    Err(if err.is_empty() {
        format!("Voiceline isolation failed ({})", output.status)
    } else {
        err
    })
}
