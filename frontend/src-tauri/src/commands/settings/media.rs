use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use image::DynamicImage;
use tauri::{AppHandle, Manager};

use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::logging::console_log;
use crate::utils::process::apply_no_window;

/// copying or converting a video can take a while, so it never runs on the main thread
#[tauri::command]
pub async fn save_background_image(app: tauri::AppHandle, source_path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || save_background_media(&app, &source_path))
        .await
        .map_err(|e| e.to_string())?
}

fn save_background_media(app: &AppHandle, source_path: &str) -> Result<String, String> {
    let source = Path::new(source_path);
    if !source.exists() {
        return Err("Selected file does not exist.".to_string());
    }

    let backgrounds_dir = backgrounds_dir(app)?;
    let extension = source
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("png")
        .to_lowercase();

    let saved = if is_video_extension(&extension) && !webview_plays_video(app, source_path, &extension) {
        let destination = new_background_path(&backgrounds_dir, "mp4");
        transcode_background_video(app, source_path, &destination)?
    } else {
        let destination = new_background_path(&backgrounds_dir, &extension);
        fs::copy(source, &destination).map_err(|e| format!("Failed to copy background: {e}"))?;
        destination.to_string_lossy().to_string()
    };

    remove_old_backgrounds(&backgrounds_dir, Path::new(&saved));
    Ok(saved)
}

fn backgrounds_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {e}"))?
        .join("backgrounds");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create backgrounds directory: {e}"))?;
    Ok(dir)
}

/// a fresh name per pick: the webview may still be playing the old file, which windows refuses to overwrite
fn new_background_path(dir: &Path, ext: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    dir.join(format!("background-{stamp}.{ext}"))
}

/// earlier backgrounds go; one the webview still holds open is skipped and cleared on a later pick
fn remove_old_backgrounds(dir: &Path, keep: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_background = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("background"));
        if is_background && path != keep {
            let _ = fs::remove_file(&path);
        }
    }
}

/// webview2 plays these straight from the file; anything else (avi, prores, hevc...) is converted once
fn webview_plays_video(app: &AppHandle, source_path: &str, extension: &str) -> bool {
    const CONTAINERS: &[&str] = &["mp4", "m4v", "webm", "mov"];
    const CODECS: &[&str] = &["h264", "vp8", "vp9", "av1"];
    if !CONTAINERS.contains(&extension) {
        return false;
    }
    let Ok(ffprobe) = resolve_bundled_tool(app, "ffprobe") else { return false };
    let mut cmd = Command::new(&ffprobe);
    apply_no_window(&mut cmd);
    cmd.args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "default=nk=1:nw=1"])
        .arg(source_path);
    crate::utils::process::output_bound(&mut cmd)
        .map(|out| CODECS.contains(&String::from_utf8_lossy(&out.stdout).trim()))
        .unwrap_or(false)
}

/// silent, faststart h264 any webview plays; shared by converted and cropped video backgrounds
const BACKGROUND_VIDEO_ARGS: &[&str] = &[
    "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
];

fn transcode_background_video(app: &AppHandle, source_path: &str, destination: &Path) -> Result<String, String> {
    let ffmpeg = resolve_bundled_tool(app, "ffmpeg")?;
    let mut cmd = Command::new(&ffmpeg);
    apply_no_window(&mut cmd);
    // yuv420p needs even dimensions
    cmd.arg("-y")
        .arg("-i")
        .arg(source_path)
        .args(["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"])
        .args(BACKGROUND_VIDEO_ARGS)
        .arg(destination);
    run_background_ffmpeg(&mut cmd, &ffmpeg, destination)
}

fn run_background_ffmpeg(cmd: &mut Command, ffmpeg: &Path, destination: &Path) -> Result<String, String> {
    let output = crate::utils::process::output_bound(cmd)
        .map_err(|e| format!("Failed to run ffmpeg ({}): {e}", ffmpeg.display()))?;

    if !output.status.success() {
        // ffmpeg's full output goes to the console; the ui only gets one line
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        console_log("ERROR|background", &stderr);
        return Err("Could not process that image or video. Check the console for details.".to_string());
    }

    Ok(destination.to_string_lossy().to_string())
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct CropData {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: i32,
    pub flip_h: bool,
    pub flip_v: bool,
}

fn is_no_transform(crop: &CropData) -> bool {
    crop.x == 0.0 && crop.y == 0.0 && crop.rotation == 0 && !crop.flip_h && !crop.flip_v
}

fn is_video_extension(ext: &str) -> bool {
    matches!(
        ext,
        "mp4" | "webm" | "mov" | "mkv" | "avi" | "m4v"
    )
}

fn build_ffmpeg_filter(crop: &CropData) -> String {
    let mut steps: Vec<String> = Vec::new();

    match crop.rotation.rem_euclid(360) {
        90 => steps.push("transpose=1".to_string()),
        180 => {
            steps.push("transpose=1".to_string());
            steps.push("transpose=1".to_string());
        }
        270 => steps.push("transpose=2".to_string()),
        _ => {}
    }

    if crop.flip_h {
        steps.push("hflip".to_string());
    }

    if crop.flip_v {
        steps.push("vflip".to_string());
    }

    let x = crop.x.round().max(0.0) as i64;
    let y = crop.y.round().max(0.0) as i64;
    let w = crop.width.round().max(1.0) as i64;
    let h = crop.height.round().max(1.0) as i64;
    steps.push(format!("crop={w}:{h}:{x}:{y}"));

    steps.join(",")
}

fn run_ffmpeg_transform(
    app: &AppHandle,
    source_path: &str,
    destination: &Path,
    crop: &CropData,
    preserve_gif_animation: bool,
) -> Result<String, String> {
    let ffmpeg = resolve_bundled_tool(app, "ffmpeg")?;
    let mut cmd = Command::new(&ffmpeg);
    apply_no_window(&mut cmd);

    let base_filter = build_ffmpeg_filter(crop);

    cmd.arg("-y").arg("-i").arg(source_path);

    if preserve_gif_animation {
        let gif_filter = format!(
            "{base_filter},split[s0][s1];[s0]palettegen=reserve_transparent=on[p];[s1][p]paletteuse=dither=sierra2_4a"
        );
        cmd.arg("-vf")
            .arg(gif_filter)
            .arg("-loop")
            .arg("0")
            .arg(destination);
    } else {
        cmd.arg("-vf").arg(base_filter).args(BACKGROUND_VIDEO_ARGS).arg(destination);
    }

    run_background_ffmpeg(&mut cmd, &ffmpeg, destination)
}

fn sanitize_icon_id(input: &str) -> String {
    let sanitized: String = input
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();

    if sanitized.is_empty() {
        "profile".to_string()
    } else {
        sanitized
    }
}

fn run_native_crop(
    source_path: &str,
    destination: &Path,
    crop: &CropData,
) -> Result<String, String> {
    let mut img = image::open(source_path).map_err(|e| format!("Failed to open image: {e}"))?;

    let rotation = crop.rotation.rem_euclid(360);
    img = match rotation {
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    };

    if crop.flip_h {
        img = img.fliph();
    }

    if crop.flip_v {
        img = img.flipv();
    }

    let img_width = img.width() as i64;
    let img_height = img.height() as i64;
    if img_width <= 0 || img_height <= 0 {
        return Err("Invalid image dimensions".to_string());
    }

    let x = crop.x.round().max(0.0) as i64;
    let y = crop.y.round().max(0.0) as i64;
    let w = crop.width.round().max(1.0) as i64;
    let h = crop.height.round().max(1.0) as i64;

    let x = x.min(img_width - 1);
    let y = y.min(img_height - 1);
    let max_w = img_width - x;
    let max_h = img_height - y;
    let crop_w = w.min(max_w).max(1);
    let crop_h = h.min(max_h).max(1);

    let cropped = img.crop_imm(x as u32, y as u32, crop_w as u32, crop_h as u32);

    let ext = destination
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    if ext == "jpg" || ext == "jpeg" {
        let rgb: DynamicImage = if cropped.color().has_alpha() {
            DynamicImage::ImageRgb8(cropped.to_rgb8())
        } else {
            cropped
        };

        let mut output_file = fs::File::create(destination)
            .map_err(|e| format!("Failed to create output file: {e}"))?;
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output_file, 95);
        encoder
            .encode_image(&rgb)
            .map_err(|e| format!("Failed to write JPEG: {e}"))?;
    } else {
        cropped
            .save(destination)
            .map_err(|e| format!("Failed to save image: {e}"))?;
    }

    Ok(destination.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn crop_and_save_image(
    app: tauri::AppHandle,
    source_path: String,
    crop: CropData,
) -> Result<String, String> {
    let backgrounds_dir = backgrounds_dir(&app)?;

    let ext = Path::new(&source_path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    let destination = if ext == "gif" {
        new_background_path(&backgrounds_dir, "gif")
    } else if is_video_extension(&ext) {
        new_background_path(&backgrounds_dir, "mp4")
    } else {
        new_background_path(&backgrounds_dir, "jpg")
    };

    let source_path_for_worker = source_path.clone();
    let app_for_worker = app.clone();
    let saved = tokio::task::spawn_blocking(move || {
        let source_ext = Path::new(&source_path_for_worker)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let destination_ext = destination
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let can_direct_copy = is_no_transform(&crop) && source_ext == destination_ext;

        if can_direct_copy {
            fs::copy(&source_path_for_worker, &destination).map_err(|e| e.to_string())?;
            return Ok::<String, String>(destination.to_string_lossy().to_string());
        }

        if source_ext == "gif" {
            return run_ffmpeg_transform(
                &app_for_worker,
                &source_path_for_worker,
                &destination,
                &crop,
                true,
            );
        }

        if is_video_extension(&source_ext) {
            return run_ffmpeg_transform(
                &app_for_worker,
                &source_path_for_worker,
                &destination,
                &crop,
                false,
            );
        }

        run_native_crop(&source_path_for_worker, &destination, &crop)
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Ok(saved) = &saved {
        remove_old_backgrounds(&backgrounds_dir, Path::new(saved));
    }
    saved
}

#[tauri::command]
pub async fn crop_and_save_profile_icon(
    app: tauri::AppHandle,
    source_path: String,
    icon_id: String,
    crop: CropData,
) -> Result<String, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {e}"))?;

    let icons_dir = app_data_dir.join("profile_icons");
    fs::create_dir_all(&icons_dir)
        .map_err(|e| format!("Failed to create profile icons directory: {e}"))?;

    let ext = Path::new(&source_path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let safe_icon_id = sanitize_icon_id(&icon_id);
    let destination = if ext == "gif" {
        icons_dir.join(format!("{safe_icon_id}.gif"))
    } else {
        icons_dir.join(format!("{safe_icon_id}.png"))
    };

    let source_path_for_worker = source_path.clone();
    tokio::task::spawn_blocking(move || {
        let source_ext = Path::new(&source_path_for_worker)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let destination_ext = destination
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let can_direct_copy = is_no_transform(&crop) && source_ext == destination_ext;

        if can_direct_copy {
            fs::copy(&source_path_for_worker, &destination).map_err(|e| e.to_string())?;
            return Ok::<String, String>(destination.to_string_lossy().to_string());
        }

        run_native_crop(&source_path_for_worker, &destination, &crop)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn delete_profile_icon_file(app: tauri::AppHandle, icon_path: String) -> Result<(), String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {e}"))?;
    let icons_dir = app_data_dir.join("profile_icons");

    let requested_path = PathBuf::from(icon_path);
    if !requested_path.exists() {
        return Ok(());
    }

    let canonical_icons_dir = fs::canonicalize(&icons_dir).unwrap_or(icons_dir);
    let canonical_requested_path = fs::canonicalize(&requested_path)
        .map_err(|e| format!("Failed to resolve icon path: {e}"))?;

    if !canonical_requested_path.starts_with(&canonical_icons_dir) {
        return Err("Refusing to delete icon outside profile_icons directory.".to_string());
    }

    fs::remove_file(&canonical_requested_path)
        .map_err(|e| format!("Failed to delete profile icon file: {e}"))?;

    Ok(())
}

