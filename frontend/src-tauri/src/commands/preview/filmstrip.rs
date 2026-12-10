use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::process::apply_no_window;

fn filmstrip_cache_dir(app: &AppHandle, subdir: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve cache dir: {e}"))?
        .join(subdir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create {subdir} dir: {e}"))?;
    Ok(dir)
}

/// Generates a horizontal tiled JPEG filmstrip (`tile=Nx1`) for a clip range, cached in app cache.
#[tauri::command]
pub async fn generate_clip_filmstrip(
    app: AppHandle,
    video_path: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
    frame_count: Option<u32>,
) -> Result<String, String> {
    if !PathBuf::from(&video_path).is_file() {
        return Err("Video file not found".to_string());
    }

    let count = frame_count.unwrap_or(10).clamp(4, 24);
    let mut hasher = DefaultHasher::new();
    "filmstrip_v1".hash(&mut hasher);
    video_path.hash(&mut hasher);
    start_sec.map(|s| (s * 1000.0).round() as u64).hash(&mut hasher);
    end_sec.map(|s| (s * 1000.0).round() as u64).hash(&mut hasher);
    count.hash(&mut hasher);
    let hash = hasher.finish();

    let cache_dir = filmstrip_cache_dir(&app, "filmstrips")?;
    let out_path = cache_dir.join(format!("fs_{hash:016x}.jpg"));
    if let Ok(meta) = std::fs::metadata(&out_path) {
        if meta.is_file() && meta.len() > 0 {
            return Ok(out_path.to_string_lossy().to_string());
        }
    }

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;
    let tmp_path = cache_dir.join(format!("fs_{hash:016x}.tmp.jpg"));
    let out_clone = tmp_path.clone();
    let vpath = video_path.clone();

    let output = tokio::task::spawn_blocking(move || {
        // determine duration for fps calculation
        let dur = match (start_sec, end_sec) {
            (Some(s), Some(e)) if e > s => e - s,
            _ => {
                let mut probe = Command::new(&ffprobe);
                apply_no_window(&mut probe);
                probe.args([
                    "-v", "error",
                    "-show_entries", "format=duration",
                    "-of", "csv=p=0",
                    &vpath,
                ]);
                probe
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .output()
                    .ok()
                    .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<f64>().ok())
                    .filter(|d| d.is_finite() && *d > 0.05)
                    .unwrap_or(3.0)
            }
        };

        // slight oversample (+1) ensures tile=Nx1 always fills all N slots on VFR/short clips
        let fps = ((count as f64) + 1.0) / dur.max(0.1);
        let vf = format!("fps={fps:.4},scale=-2:72:flags=fast_bilinear,tile={count}x1");

        let mut cmd = Command::new(&ffmpeg);
        apply_no_window(&mut cmd);
        cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
        if let Some(s) = start_sec {
            if s > 0.0 {
                cmd.args(["-ss", &format!("{s:.3}")]);
            }
        }
        cmd.args(["-i", &vpath]);
        if let (Some(s), Some(e)) = (start_sec, end_sec) {
            if e > s {
                cmd.args(["-t", &format!("{:.3}", e - s)]);
            }
        }
        let out_str = out_clone.to_str().ok_or("Invalid filmstrip path")?;
        cmd.args(["-vf", &vf, "-frames:v", "1", "-q:v", "5", out_str]);
        cmd.stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("Failed to run ffmpeg: {e}"))
    })
    .await
    .map_err(|e| format!("filmstrip task panicked: {e}"))??;

    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!(
            "Filmstrip failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let _ = std::fs::remove_file(&out_path);
    if let Err(_) = std::fs::rename(&tmp_path, &out_path) {
        std::fs::copy(&tmp_path, &out_path).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&tmp_path);
    }

    Ok(out_path.to_string_lossy().to_string())
}

/// Extracts a single JPEG poster frame at `time_sec` for a split or trimmed clip tile.
#[tauri::command]
pub async fn extract_clip_thumbnail(
    app: AppHandle,
    video_path: String,
    time_sec: f64,
) -> Result<String, String> {
    if !PathBuf::from(&video_path).is_file() {
        return Err("Video file not found".to_string());
    }

    let t = time_sec.max(0.0);
    let mut hasher = DefaultHasher::new();
    "clip_thumb_v1".hash(&mut hasher);
    video_path.hash(&mut hasher);
    ((t * 1000.0).round() as u64).hash(&mut hasher);
    let hash = hasher.finish();

    let cache_dir = filmstrip_cache_dir(&app, "clip_thumbs")?;
    let out_path = cache_dir.join(format!("th_{hash:016x}.jpg"));
    if let Ok(meta) = std::fs::metadata(&out_path) {
        if meta.is_file() && meta.len() > 0 {
            return Ok(out_path.to_string_lossy().to_string());
        }
    }

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let tmp_path = cache_dir.join(format!("th_{hash:016x}.tmp.jpg"));
    let out_clone = tmp_path.clone();
    let vpath = video_path.clone();

    let output = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffmpeg);
        apply_no_window(&mut cmd);
        let out_str = out_clone.to_str().ok_or("Invalid thumbnail path")?;
        cmd.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{t:.3}"),
            "-i",
            &vpath,
            "-frames:v",
            "1",
            "-vf",
            "scale=-2:'min(360,ih)'",
            "-q:v",
            "4",
            out_str,
        ]);
        cmd.stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("Failed to run ffmpeg: {e}"))
    })
    .await
    .map_err(|e| format!("thumb task panicked: {e}"))??;

    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!(
            "Thumbnail extract failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let _ = std::fs::remove_file(&out_path);
    if let Err(_) = std::fs::rename(&tmp_path, &out_path) {
        std::fs::copy(&tmp_path, &out_path).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&tmp_path);
    }

    Ok(out_path.to_string_lossy().to_string())
}

/// Exports a single full-resolution frame at `timestamp_sec` from `source_path` to `output_path`.
#[tauri::command]
pub async fn export_video_frame(
    app: AppHandle,
    source_path: String,
    timestamp_sec: f64,
    output_path: String,
) -> Result<String, String> {
    if !PathBuf::from(&source_path).is_file() {
        return Err("Source video file not found".to_string());
    }

    let t = if timestamp_sec.is_finite() && timestamp_sec > 0.0 {
        timestamp_sec
    } else {
        0.0
    };

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let src = source_path.clone();
    let out = output_path.clone();

    let output = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffmpeg);
        apply_no_window(&mut cmd);
        cmd.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{t:.3}"),
            "-i",
            &src,
            "-frames:v",
            "1",
            "-q:v",
            "1",
            &out,
        ]);
        cmd.stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("Failed to run ffmpeg: {e}"))
    })
    .await
    .map_err(|e| format!("export_video_frame task panicked: {e}"))??;

    if !output.status.success() {
        return Err(format!(
            "Frame export failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    Ok(output_path)
}
