use std::path::{Path, PathBuf};
use std::process::Command;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use super::cache::{prune_clip_thumbs_in_background, prune_filmstrips_in_background};
use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::process::{apply_no_window, output_bound};

fn filmstrip_cache_dir(app: &AppHandle, subdir: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve cache dir: {e}"))?
        .join(subdir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create {subdir} dir: {e}"))?;
    Ok(dir)
}

fn file_meta_stamp(path: &Path) -> (u64, u128) {
    match std::fs::metadata(path) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            (m.len(), mtime)
        }
        Err(_) => (0, 0),
    }
}

fn stable_hash_hex(parts: &[String]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part.as_bytes());
        hasher.update(b"\0");
    }
    hex::encode(hasher.finalize())[..16].to_string()
}

fn unique_tmp_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    dir.join(format!(
        "{stem}.{}.{}.tmp.{ext}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ))
}

fn publish_temp_file(tmp_path: &Path, out_path: &Path) -> Result<(), String> {
    if std::fs::rename(tmp_path, out_path).is_ok() {
        return Ok(());
    }
    let _ = std::fs::remove_file(out_path);
    if std::fs::rename(tmp_path, out_path).is_ok() {
        return Ok(());
    }
    let copy_res = std::fs::copy(tmp_path, out_path).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(tmp_path);
    copy_res.map(|_| ())
}

fn sanitize_non_negative_time(value: f64) -> Result<f64, String> {
    if !value.is_finite() {
        return Err("Timestamp must be a finite number".to_string());
    }
    Ok(value.max(0.0))
}

fn sanitize_optional_range(
    start_sec: Option<f64>,
    end_sec: Option<f64>,
) -> Result<Option<(f64, f64)>, String> {
    match (start_sec, end_sec) {
        (None, None) => Ok(None),
        (Some(s), Some(e)) => {
            if !s.is_finite() || !e.is_finite() || s < 0.0 || e <= s {
                return Err(format!("Invalid clip range: {s}..{e}"));
            }
            Ok(Some((s, e)))
        }
        (Some(s), None) => {
            if !s.is_finite() || s < 0.0 {
                return Err(format!("Invalid start timestamp: {s}"));
            }
            Ok(None)
        }
        (None, Some(e)) => {
            if !e.is_finite() || e <= 0.0 {
                return Err(format!("Invalid end timestamp: {e}"));
            }
            Ok(None)
        }
    }
}

fn file_non_empty(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0)
}

fn run_single_frame_ffmpeg(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    seek_sec: f64,
    scale_filter: Option<&str>,
    quality: &str,
) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(ffmpeg);
    apply_no_window(&mut cmd);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if seek_sec > 0.0 {
        cmd.args(["-ss", &format!("{seek_sec:.3}")]);
    }
    cmd.arg("-i").arg(source);
    cmd.args(["-frames:v", "1", "-an"]);
    if let Some(vf) = scale_filter {
        cmd.args(["-vf", vf]);
    }
    cmd.args(["-q:v", quality, "-update", "1"]).arg(output);
    output_bound(&mut cmd).map_err(|e| format!("Failed to run ffmpeg: {e}"))
}

fn run_eof_frame_ffmpeg(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    scale_filter: Option<&str>,
    quality: &str,
) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(ffmpeg);
    apply_no_window(&mut cmd);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-sseof", "-0.1", "-i"]);
    cmd.arg(source);
    cmd.args(["-frames:v", "1", "-an"]);
    if let Some(vf) = scale_filter {
        cmd.args(["-vf", vf]);
    }
    cmd.args(["-q:v", quality, "-update", "1"]).arg(output);
    output_bound(&mut cmd).map_err(|e| format!("Failed to run ffmpeg: {e}"))
}

fn export_video_frame_sync(
    ffmpeg: &Path,
    source_path: &Path,
    timestamp_sec: f64,
    output_path: &Path,
) -> Result<(), String> {
    if !source_path.is_file() {
        return Err("Source video file not found".to_string());
    }
    if output_path.as_os_str().is_empty() {
        return Err("Output path is empty".to_string());
    }
    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create output directory: {e}"))?;
        }
    }

    let t = sanitize_non_negative_time(timestamp_sec)?;
    let _ = std::fs::remove_file(output_path);

    let output = run_single_frame_ffmpeg(ffmpeg, source_path, output_path, t, None, "1")?;
    if output.status.success() && file_non_empty(output_path) {
        return Ok(());
    }

    // Seeking to/past EOF causes FFmpeg to exit 0 without emitting a frame; fall back to the final frame.
    if t > 0.0 {
        let _ = std::fs::remove_file(output_path);
        let fallback = run_eof_frame_ffmpeg(ffmpeg, source_path, output_path, None, "1")?;
        if fallback.status.success() && file_non_empty(output_path) {
            return Ok(());
        }
    }

    let _ = std::fs::remove_file(output_path);
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if stderr.is_empty() {
        Err("Frame export produced no output frame.".to_string())
    } else {
        Err(format!("Frame export failed: {stderr}"))
    }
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
    let source_path = PathBuf::from(&video_path);
    if !source_path.is_file() {
        return Err("Video file not found".to_string());
    }

    let range = sanitize_optional_range(start_sec, end_sec)?;
    let validated_start = start_sec.map(sanitize_non_negative_time).transpose()?;
    let count = frame_count.unwrap_or(10).clamp(4, 24);
    let (file_len, file_mtime) = file_meta_stamp(&source_path);

    let hash = stable_hash_hex(&[
        "filmstrip_v2".to_string(),
        video_path.clone(),
        file_len.to_string(),
        file_mtime.to_string(),
        validated_start.map(|s| (s * 1000.0).round() as u64).unwrap_or(u64::MAX).to_string(),
        range.map(|(_, e)| (e * 1000.0).round() as u64).unwrap_or(u64::MAX).to_string(),
        count.to_string(),
    ]);

    let cache_dir = filmstrip_cache_dir(&app, "filmstrips")?;
    let out_path = cache_dir.join(format!("fs_{hash}.jpg"));
    if file_non_empty(&out_path) {
        return Ok(out_path.to_string_lossy().to_string());
    }

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;
    let tmp_path = unique_tmp_path(&cache_dir, &format!("fs_{hash}"), "jpg");
    let out_clone = tmp_path.clone();
    let vpath = source_path.clone();

    let output = tokio::task::spawn_blocking(move || {
        let dur = match range {
            Some((s, e)) => e - s,
            None => {
                let mut probe = Command::new(&ffprobe);
                apply_no_window(&mut probe);
                probe
                    .args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", "-i"])
                    .arg(&vpath);
                output_bound(&mut probe)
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
        if let Some(s) = validated_start {
            if s > 0.0 {
                cmd.args(["-ss", &format!("{s:.3}")]);
            }
        }
        cmd.arg("-i").arg(&vpath);
        if let Some((s, e)) = range {
            cmd.args(["-t", &format!("{:.3}", e - s)]);
        }
        cmd.args(["-vf", &vf, "-frames:v", "1", "-an", "-q:v", "5", "-update", "1"])
            .arg(&out_clone);
        output_bound(&mut cmd).map_err(|e| format!("Failed to run ffmpeg: {e}"))
    })
    .await
    .map_err(|e| format!("filmstrip task panicked: {e}"))??;

    if !output.status.success() || !file_non_empty(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!(
            "Filmstrip failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    publish_temp_file(&tmp_path, &out_path)?;
    prune_filmstrips_in_background(cache_dir);
    Ok(out_path.to_string_lossy().to_string())
}

/// Extracts a single JPEG poster frame at `time_sec` for a split or trimmed clip tile.
#[tauri::command]
pub async fn extract_clip_thumbnail(
    app: AppHandle,
    video_path: String,
    time_sec: f64,
) -> Result<String, String> {
    let source_path = PathBuf::from(&video_path);
    if !source_path.is_file() {
        return Err("Video file not found".to_string());
    }

    let t = sanitize_non_negative_time(time_sec)?;
    let (file_len, file_mtime) = file_meta_stamp(&source_path);
    let hash = stable_hash_hex(&[
        "clip_thumb_v2".to_string(),
        video_path.clone(),
        file_len.to_string(),
        file_mtime.to_string(),
        ((t * 1000.0).round() as u64).to_string(),
    ]);

    let cache_dir = filmstrip_cache_dir(&app, "clip_thumbs")?;
    let out_path = cache_dir.join(format!("th_{hash}.jpg"));
    if file_non_empty(&out_path) {
        return Ok(out_path.to_string_lossy().to_string());
    }

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let tmp_path = unique_tmp_path(&cache_dir, &format!("th_{hash}"), "jpg");
    let out_clone = tmp_path.clone();
    let vpath = source_path.clone();

    let output = tokio::task::spawn_blocking(move || {
        let scale = Some("scale=-2:'min(360,ih)'");
        let first = run_single_frame_ffmpeg(&ffmpeg, &vpath, &out_clone, t, scale, "4")?;
        if first.status.success() && file_non_empty(&out_clone) {
            return Ok(first);
        }
        if t > 0.0 {
            let _ = std::fs::remove_file(&out_clone);
            let fallback = run_eof_frame_ffmpeg(&ffmpeg, &vpath, &out_clone, scale, "4")?;
            if fallback.status.success() && file_non_empty(&out_clone) {
                return Ok(fallback);
            }
        }
        Ok::<_, String>(first)
    })
    .await
    .map_err(|e| format!("thumb task panicked: {e}"))??;

    if !output.status.success() || !file_non_empty(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!(
            "Thumbnail extract failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    publish_temp_file(&tmp_path, &out_path)?;
    prune_clip_thumbs_in_background(cache_dir);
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
    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let src = PathBuf::from(&source_path);
    let out = PathBuf::from(&output_path);

    tokio::task::spawn_blocking(move || export_video_frame_sync(&ffmpeg, &src, timestamp_sec, &out))
        .await
        .map_err(|e| format!("export_video_frame task panicked: {e}"))??;

    Ok(output_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Stdio;

    fn ffmpeg_on_path() -> bool {
        Command::new("ffmpeg")
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    #[test]
    fn rejects_non_finite_timestamps_and_invalid_ranges() {
        assert!(sanitize_non_negative_time(f64::NAN).is_err());
        assert!(sanitize_non_negative_time(f64::INFINITY).is_err());
        assert_eq!(sanitize_non_negative_time(-2.5).unwrap(), 0.0);
        assert_eq!(sanitize_non_negative_time(1.25).unwrap(), 1.25);

        assert!(sanitize_optional_range(Some(0.0), Some(f64::INFINITY)).is_err());
        assert!(sanitize_optional_range(Some(5.0), Some(5.0)).is_err());
        assert!(sanitize_optional_range(Some(-1.0), Some(2.0)).is_err());
        assert_eq!(sanitize_optional_range(Some(1.0), Some(3.0)).unwrap(), Some((1.0, 3.0)));
    }

    #[test]
    fn export_video_frame_handles_eof_seek_parent_dirs_and_percent_filenames() {
        if !ffmpeg_on_path() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("sample.mp4");
        let status = Command::new("ffmpeg")
            .args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=160x90:rate=24", "-pix_fmt", "yuv420p"])
            .arg(&src)
            .status()
            .unwrap();
        assert!(status.success());

        // Past-EOF timestamp must fall back to the last frame and write a real non-empty PNG inside a new parent dir.
        let out = tmp.path().join("nested/Mob_100%done.png");
        export_video_frame_sync(Path::new("ffmpeg"), &src, 5.0, &out).unwrap();
        assert!(file_non_empty(&out), "expected non-empty PNG at {}", out.display());
    }
}
