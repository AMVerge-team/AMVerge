use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use tauri::{AppHandle, Emitter, State};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

use super::cache::{preview_cache_dir, prune_in_background, touch};
use crate::state::{ActiveFfmpegPids, PreviewProxyLocks, PreviewTranscodeSlots};
use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::logging::console_log;
use crate::utils::paths::file_name_only;
use crate::utils::process::{apply_no_window, bind_to_app_lifetime, output_bound};

/// codecs chromium (webview2) decodes on its own; hevc also needs the system extension
const BROWSER_CODECS: &[&str] = &["h264", "hevc", "vp8", "vp9", "av1"];

fn cached_preview(path: &Path, track_usage: bool) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    if track_usage {
        touch(path);
    }
    Some(path.to_string_lossy().into_owned())
}

fn parse_ffprobe_time(val: Option<&serde_json::Value>) -> Option<f64> {
    match val? {
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        serde_json::Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        _ => None,
    }
}

/// Difference `video_stream.start_time - format.start_time` (in seconds) so input-side
/// `ffmpeg -ss` lands on the video's clock even when another stream starts earlier.
fn probe_seek_origin_cached(ffprobe: &Path, video_path: &str) -> f64 {
    static CACHE: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));

    let cache_key = match std::fs::metadata(video_path) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            format!("{video_path}:{}:{mtime}", m.len())
        }
        Err(_) => video_path.to_string(),
    };

    if let Ok(map) = cache.lock() {
        if let Some(&val) = map.get(&cache_key) {
            return val;
        }
    }

    let mut cmd = Command::new(ffprobe);
    apply_no_window(&mut cmd);
    cmd.args([
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "format=start_time:stream=start_time",
        "-of",
        "json",
        video_path,
    ]);

    let origin = output_bound(&mut cmd)
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| serde_json::from_slice::<serde_json::Value>(&out.stdout).ok())
        .and_then(|json| {
            let video_start = parse_ffprobe_time(
                json.get("streams")
                    .and_then(|s| s.get(0))
                    .and_then(|s| s.get("start_time")),
            )?;
            let format_start = parse_ffprobe_time(
                json.get("format").and_then(|f| f.get("start_time")),
            )?;
            let diff = video_start - format_start;
            if diff.is_finite() { Some(diff) } else { None }
        })
        .unwrap_or(0.0);

    if let Ok(mut map) = cache.lock() {
        if map.len() >= 256 {
            map.clear();
        }
        map.insert(cache_key, origin);
    }
    origin
}

#[derive(serde::Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct VideoCodecInfo {
    pub hevc: bool,
    /// false for codecs no webview can show (xvid, mpeg-2, prores...), which always need a proxy
    pub browser_playable: bool,
}

const PLAYABLE_FALLBACK: VideoCodecInfo = VideoCodecInfo { hevc: false, browser_playable: true };

#[tauri::command]
pub async fn check_video_codec(app: AppHandle, video_path: String) -> Result<VideoCodecInfo, String> {
    if video_path.trim().is_empty() {
        return Err("video_path is empty".to_string());
    }

    // a moved or deleted source just takes the safe direct-play path instead of an ffprobe error
    if !Path::new(&video_path).is_file() {
        return Ok(PLAYABLE_FALLBACK);
    }

    let video_name = file_name_only(&video_path);

    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;
    let ffprobe_name = ffprobe
        .file_name()
        .and_then(|x| x.to_str())
        .unwrap_or("ffprobe.exe")
        .to_string();

    let ffprobe_output = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffprobe);
        apply_no_window(&mut cmd);
        cmd.args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "default=nk=1:nw=1",
            &video_path,
        ]);
        output_bound(&mut cmd)
            .map_err(|e| format!("Failed to run ffprobe ({}): {e}", ffprobe.display()))
    })
    .await
    .map_err(|e| format!("ffprobe task panicked: {e}"))??;

    if !ffprobe_output.status.success() {
        let stderr = String::from_utf8_lossy(&ffprobe_output.stderr)
            .trim()
            .to_string();

        if !stderr.is_empty() {
            console_log(
                "ERROR|check_video_codec",
                &format!("{ffprobe_name} failed for {video_name}: {stderr}"),
            );
        } else {
            console_log(
                "ERROR|check_video_codec",
                &format!("{ffprobe_name} failed for {video_name}"),
            );
        }

        return Err(if stderr.is_empty() {
            "ffprobe failed".to_string()
        } else {
            format!("ffprobe failed: {stderr}")
        });
    }

    let codec = String::from_utf8_lossy(&ffprobe_output.stdout)
        .trim()
        .to_ascii_lowercase();

    Ok(VideoCodecInfo {
        hevc: codec == "hevc",
        browser_playable: BROWSER_CODECS.contains(&codec.as_str()),
    })
}

#[tauri::command]
pub async fn hover_preview_error(
    clip_id: String,
    clip_path: String,
    error_code: Option<u16>,
) -> Result<(), String> {
    let clip_id = clip_id.replace('\n', " ").replace('\r', " ");
    let clip_path = clip_path.replace('\n', " ").replace('\r', " ");
    println!(
        "hover_preview_error|clip_id={}|clip_path={}|error_code={:?}",
        clip_id, clip_path, error_code
    );

    Ok(())
}

#[tauri::command]
pub async fn ensure_preview_proxy(
    app: AppHandle,
    proxy_locks: State<'_, PreviewProxyLocks>,
    transcode_slots: State<'_, PreviewTranscodeSlots>,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    clip_path: String,
    audio_stream_index: Option<u32>,
    transcode_video: Option<bool>,
    preview_height: Option<u32>,
    preview_crf: Option<u32>,
    in_cache: Option<bool>,
    cache_only: Option<bool>,
) -> Result<String, String> {
    let in_cache = in_cache.unwrap_or(false);
    let transcode_video = transcode_video.unwrap_or(true);
    let preview_height = preview_height.unwrap_or(480).clamp(144, 2160);
    let preview_crf = preview_crf.unwrap_or(32).clamp(0, 51);
    let audio_suffix = audio_stream_index
        .map(|idx| format!("a{idx}"))
        .unwrap_or_else(|| "na".to_string());
    let mode_suffix = if transcode_video {
        format!("x264_{preview_height}p{preview_crf}")
    } else {
        "copy".to_string()
    };
    let input_path = PathBuf::from(&clip_path);
    if !input_path.exists() {
        return Err(format!("Clip not found: {}", input_path.display()));
    }

    // app-owned clips keep their proxy beside them
    let (parent, stem) = if in_cache {
        (preview_cache_dir(&app)?, cache_stem(&input_path))
    } else {
        let parent = input_path
            .parent()
            .ok_or("Invalid clip path (no parent directory)")?
            .to_path_buf();
        let stem = input_path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .ok_or("Invalid clip filename")?;
        (parent, stem)
    };

    let proxy_path = parent.join(format!("{stem}.{audio_suffix}.{mode_suffix}.preview.mp4"));
    let proxy_tmp_path = parent.join(format!("{stem}.{audio_suffix}.{mode_suffix}.preview.tmp.mp4"));

    if cache_only.unwrap_or(false) {
        return Ok(cached_preview(&proxy_path, in_cache).unwrap_or_default());
    }

    let clip_key = format!("{}::{audio_suffix}::{mode_suffix}", clip_path);
    let clip_lock = {
        let mut map = proxy_locks.inner.lock().await;
        map.retain(|_, v| Arc::strong_count(v) > 1);
        map.entry(clip_key)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = clip_lock.lock().await;

    if let Some(path) = cached_preview(&proxy_path, in_cache) {
        return Ok(path);
    }

    // cached previews never need to wait behind an encode of a different clip
    let encode_threads = transcode_slots.threads_per_encode;
    let _transcode_slot = if transcode_video {
        Some(
            transcode_slots
                .semaphore
                .clone()
                .acquire_owned()
                .await
                .map_err(|e| format!("Preview transcode queue closed: {e}"))?,
        )
    } else {
        None
    };

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    console_log(
        "PROXY|start",
        &format!(
            "clip={} ffmpeg={}",
            file_name_only(&clip_path),
            ffmpeg.display()
        ),
    );
    let _ = std::fs::remove_file(&proxy_tmp_path);

    let ffmpeg_clone = ffmpeg.clone();
    let input = input_path.clone();
    let output = proxy_tmp_path.clone();
    let pids = ffmpeg_pids.pids.clone();

    let ffmpeg_output = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffmpeg_clone);
        apply_no_window(&mut cmd);
        #[cfg(not(windows))]
        cmd.process_group(0);
        cmd.arg("-y");
        if transcode_video {
            cmd.args(["-threads:v", &encode_threads.to_string(), "-filter_threads", "1"]);
        }
        cmd.arg("-i");
        cmd.arg(&input);
        cmd.args(["-map", "0:v:0"]);

        if let Some(audio_index) = audio_stream_index {
            cmd.args(["-map", &format!("0:a:{audio_index}?")]);
        }

        if transcode_video {
            cmd.args(["-c:v", "libx264"]);
            cmd.args([
                "-vf",
                &format!("scale=-2:'min({preview_height},ih)'"),
            ]);
            cmd.args(["-g", "1"]);
            cmd.args(["-preset", "ultrafast"]);
            cmd.args(["-threads", &encode_threads.to_string()]);
            cmd.args(["-crf", &preview_crf.to_string()]);
            cmd.args(["-pix_fmt", "yuv420p"]);

            if audio_stream_index.is_none() {
                cmd.args(["-map", "0:a?"]);
            }
            cmd.args(["-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000"]);
        } else {
            cmd.args(["-c:v", "copy"]);
            if audio_stream_index.is_some() {
                cmd.args(["-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000"]);
            } else {
                cmd.args(["-an"]);
            }
        }

        cmd.args(["-movflags", "+faststart"]);
        cmd.arg(&output);

        let child = cmd
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to run ffmpeg: {e}"))?;
        let pid = child.id();
        bind_to_app_lifetime(pid);
        if let Ok(mut l) = pids.lock() { l.push(pid); }
        let result = child.wait_with_output().map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;
        if let Ok(mut l) = pids.lock() { l.retain(|p| *p != pid); }
        Ok::<std::process::Output, String>(result)
    })
    .await
    .map_err(|e| format!("ffmpeg task panicked: {e}"))??;

    if !ffmpeg_output.status.success() {
        let _ = std::fs::remove_file(&proxy_tmp_path);
        let mut stderr = String::from_utf8_lossy(&ffmpeg_output.stderr).to_string();

        let in_full = input_path.to_string_lossy().to_string();
        let in_base = file_name_only(&in_full);
        if in_full != in_base {
            stderr = stderr.replace(&in_full, &in_base);
        }
        let out_full = proxy_tmp_path.to_string_lossy().to_string();
        let out_base = file_name_only(&out_full);
        if out_full != out_base {
            stderr = stderr.replace(&out_full, &out_base);
        }
        stderr = stderr.trim().to_string();

        if !stderr.is_empty() {
            console_log("ERROR|proxy", &stderr);
        } else {
            console_log("ERROR|proxy", "FFmpeg proxy encode failed");
        }
        return Err(if stderr.is_empty() {
            "FFmpeg proxy encode failed".to_string()
        } else {
            format!("FFmpeg proxy encode failed: {stderr}")
        });
    }

    let meta = std::fs::metadata(&proxy_tmp_path).map_err(|e| e.to_string())?;
    if meta.len() == 0 {
        let _ = std::fs::remove_file(&proxy_tmp_path);
        return Err("Proxy encode produced empty file".to_string());
    }

    match std::fs::remove_file(&proxy_path) {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to remove existing proxy: {e}")),
    }

    if let Err(e) = std::fs::rename(&proxy_tmp_path, &proxy_path) {
        std::fs::copy(&proxy_tmp_path, &proxy_path)
            .map_err(|copy_err| format!("Failed to publish proxy (rename={e}, copy={copy_err})"))?;
        let _ = std::fs::remove_file(&proxy_tmp_path);
    }

    let final_path = proxy_path.to_string_lossy().to_string();
    console_log(
        "PROXY|end",
        &format!("ok proxy={}", file_name_only(&final_path)),
    );
    if in_cache {
        prune_in_background(&app);
    }
    Ok(final_path)
}

/// a cache name for a picked file: its path, size and change time, so an edited file gets a fresh preview
fn cache_stem(path: &Path) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    if let Ok(meta) = std::fs::metadata(path) {
        meta.len().hash(&mut hasher);
        if let Ok(modified) = meta.modified() {
            modified.hash(&mut hasher);
        }
    }
    format!("file-{:016x}", hasher.finish())
}

/// a small x264 preview of `[start_sec, end_sec)` of a source, for scout tiles
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewEncodeProgress {
    key: String,
    percent: f64,
    message: String,
}

fn emit_preview_progress(app: &AppHandle, key: Option<&str>, percent: f64, message: &str) {
    if let Some(k) = key {
        let _ = app.emit(
            "preview_encode_progress",
            PreviewEncodeProgress {
                key: k.to_string(),
                percent: percent.clamp(0.0, 100.0),
                message: message.to_string(),
            },
        );
    }
}

fn run_ffmpeg_with_progress(
    mut cmd: Command,
    pids: &Arc<Mutex<Vec<u32>>>,
    app: &AppHandle,
    progress_key: Option<&str>,
    label: &str,
    total_duration_sec: f64,
) -> Result<std::process::Output, String> {
    use std::io::{BufRead, BufReader, Read};

    if progress_key.is_some() {
        cmd.args(["-progress", "pipe:1", "-nostats"]);
    }

    let mut child = cmd
        .stdout(if progress_key.is_some() { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to run ffmpeg: {e}"))?;

    let pid = child.id();
    bind_to_app_lifetime(pid);
    if let Ok(mut l) = pids.lock() {
        l.push(pid);
    }

    let stderr_handle = child.stderr.take().map(|mut err| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.read_to_end(&mut buf);
            buf
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        let mut last_pct: i32 = -1;
        let denom_us = (total_duration_sec.max(0.1) * 1_000_000.0).max(1.0);
        for line in reader.lines().map_while(Result::ok) {
            let us_val = if let Some(rest) = line.strip_prefix("out_time_us=") {
                rest.trim().parse::<f64>().ok()
            } else if let Some(rest) = line.strip_prefix("out_time_ms=") {
                // ffmpeg's -progress out_time_ms is actually microseconds on modern builds
                rest.trim().parse::<f64>().ok()
            } else {
                None
            };
            if let Some(us) = us_val {
                let pct = ((us / denom_us) * 100.0).clamp(0.0, 99.0);
                let pct_i = pct.round() as i32;
                if pct_i != last_pct {
                    last_pct = pct_i;
                    emit_preview_progress(
                        app,
                        progress_key,
                        pct,
                        &format!("{label} ({pct_i}%)"),
                    );
                }
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;
    if let Ok(mut l) = pids.lock() {
        l.retain(|p| *p != pid);
    }
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    Ok(std::process::Output {
        status,
        stdout: Vec::new(),
        stderr,
    })
}

#[tauri::command]
pub async fn ensure_scene_range_preview(
    app: AppHandle,
    proxy_locks: State<'_, PreviewProxyLocks>,
    transcode_slots: State<'_, PreviewTranscodeSlots>,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    video_path: String,
    start_sec: f64,
    end_sec: f64,
    preview_height: Option<u32>,
    preview_crf: Option<u32>,
    cache_only: Option<bool>,
    progress_key: Option<String>,
) -> Result<String, String> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let input_path = PathBuf::from(&video_path);
    if !input_path.is_file() {
        return Err(format!("Video not found: {}", file_name_only(&video_path)));
    }
    if !(end_sec > start_sec) || start_sec < 0.0 {
        return Err(format!("Invalid range {start_sec}..{end_sec}"));
    }

    let preview_height = preview_height.unwrap_or(480).clamp(144, 2160);
    let preview_crf = preview_crf.unwrap_or(32).clamp(0, 51);

    // milliseconds keep the cache key stable against float noise in the times
    let start_ms = (start_sec * 1000.0).round() as u64;
    let end_ms = (end_sec * 1000.0).round() as u64;
    let mut hasher = DefaultHasher::new();
    "range_v2".hash(&mut hasher);
    video_path.hash(&mut hasher);
    start_ms.hash(&mut hasher);
    end_ms.hash(&mut hasher);
    preview_height.hash(&mut hasher);
    preview_crf.hash(&mut hasher);
    let hash = hasher.finish();

    let cache_dir = preview_cache_dir(&app)?;
    let preview_path = cache_dir.join(format!("{hash:016x}.mp4"));
    let preview_tmp_path = cache_dir.join(format!("{hash:016x}.tmp.mp4"));

    if cache_only.unwrap_or(false) {
        return Ok(cached_preview(&preview_path, true).unwrap_or_default());
    }

    let lock_key = preview_path.to_string_lossy().to_string();
    let clip_lock = {
        let mut map = proxy_locks.inner.lock().await;
        map.retain(|_, v| Arc::strong_count(v) > 1);
        map.entry(lock_key)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = clip_lock.lock().await;

    if let Some(path) = cached_preview(&preview_path, true) {
        return Ok(path);
    }

    // same slot pool as the clip proxies, so a grid of scout tiles cannot run more encodes than an episode grid
    let encode_threads = transcode_slots.threads_per_encode;
    let _transcode_slot = transcode_slots
        .semaphore
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| format!("Preview transcode queue closed: {e}"))?;

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let ffprobe = resolve_bundled_tool(&app, "ffprobe").ok();
    let _ = std::fs::remove_file(&preview_tmp_path);

    let input = input_path.clone();
    let probe_video_path = video_path.clone();
    let output = preview_tmp_path.clone();
    let pids = ffmpeg_pids.pids.clone();
    let duration = end_sec - start_sec;
    let cut_duration = if duration > 0.06 { duration - 0.002 } else { duration };
    let app_clone = app.clone();
    let p_key = progress_key.clone();

    emit_preview_progress(&app, p_key.as_deref(), 2.0, "Re-encoding clip…");

    let ffmpeg_output = tokio::task::spawn_blocking(move || {
        let seek_origin = ffprobe
            .as_deref()
            .map(|probe| probe_seek_origin_cached(probe, &probe_video_path))
            .unwrap_or(0.0);
        let seek_start = (start_sec + seek_origin).max(0.0);

        let run = |hw_decode: bool| -> Result<std::process::Output, String> {
            let mut cmd = Command::new(&ffmpeg);
            apply_no_window(&mut cmd);
            #[cfg(not(windows))]
            cmd.process_group(0);
            // decoding the (often 10-bit hevc) source is most of the cost on a weak cpu; the gpu does it at a fixed cost
            if hw_decode {
                cmd.args(["-hwaccel", "auto"]);
            }
            // input-side seek is frame accurate when re-encoding and skips decoding everything before the scene
            cmd.args(["-y", "-threads:v", &encode_threads.to_string(), "-filter_threads", "1"]);
            cmd.args(["-ss", &format!("{seek_start:.6}"), "-i"]);
            cmd.arg(&input);
            cmd.args(["-t", &format!("{cut_duration:.6}")]);
            cmd.args(["-fps_mode", "passthrough"]);
            cmd.args(["-map", "0:v:0", "-map", "0:a:0?"]);
            cmd.args(["-c:v", "libx264"]);
            cmd.args(["-vf", &format!("scale=-2:'min({preview_height},ih)'")]);
            // a half-second gop keeps scrubbing snappy at a third of all-intra's size
            cmd.args(["-g", "12"]);
            cmd.args(["-preset", "ultrafast"]);
            cmd.args(["-threads", &encode_threads.to_string()]);
            cmd.args(["-crf", &preview_crf.to_string()]);
            cmd.args(["-pix_fmt", "yuv420p"]);
            cmd.args(["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]);
            cmd.args(["-movflags", "+faststart"]);
            cmd.arg(&output);

            run_ffmpeg_with_progress(
                cmd,
                &pids,
                &app_clone,
                p_key.as_deref(),
                "Re-encoding clip",
                cut_duration,
            )
        };
        // a driver that can't decode this stream fails the hardware run; software always can
        match run(true) {
            Ok(out) if out.status.success() => Ok(out),
            _ => run(false),
        }
    })
    .await
    .map_err(|e| format!("ffmpeg task panicked: {e}"))??;

    if !ffmpeg_output.status.success() {
        let _ = std::fs::remove_file(&preview_tmp_path);
        let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr).trim().to_string();
        let tail: String = stderr.chars().rev().take(600).collect::<Vec<_>>().into_iter().rev().collect();
        console_log("ERROR|range_preview", &format!("{}: {tail}", file_name_only(&video_path)));
        return Err("FFmpeg range preview failed".to_string());
    }

    let meta = std::fs::metadata(&preview_tmp_path).map_err(|e| e.to_string())?;
    if meta.len() == 0 {
        let _ = std::fs::remove_file(&preview_tmp_path);
        return Err("Range preview produced empty file".to_string());
    }

    if let Err(e) = std::fs::rename(&preview_tmp_path, &preview_path) {
        std::fs::copy(&preview_tmp_path, &preview_path)
            .map_err(|copy_err| format!("Failed to publish range preview (rename={e}, copy={copy_err})"))?;
        let _ = std::fs::remove_file(&preview_tmp_path);
    }

    prune_in_background(&app);
    Ok(preview_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn ensure_merged_preview(
    app: AppHandle,
    proxy_locks: State<'_, PreviewProxyLocks>,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    srcs: Vec<String>,
    audio_stream_index: Option<u32>,
) -> Result<String, String> {
    if srcs.is_empty() {
        return Err("srcs is empty".to_string());
    }
    if srcs.len() == 1 {
        return Ok(srcs[0].clone());
    }

    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    srcs.hash(&mut hasher);
    audio_stream_index.hash(&mut hasher);
    let hash = hasher.finish();

    let first_path = PathBuf::from(&srcs[0]);
    let parent = first_path
        .parent()
        .ok_or("Invalid src path (no parent directory)")?;
    let stem = first_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Invalid src filename")?;

    let preview_path = parent.join(format!("{stem}.merged.{hash:016x}.preview.mp4"));
    let preview_tmp_path = parent.join(format!("{stem}.merged.{hash:016x}.preview.tmp.mp4"));
    let list_path = parent.join(format!("{stem}.merged.{hash:016x}.concat.txt"));

    let lock_key = preview_path.to_string_lossy().to_string();
    let clip_lock = {
        let mut map = proxy_locks.inner.lock().await;
        map.retain(|_, v| Arc::strong_count(v) > 1);
        map.entry(lock_key)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = clip_lock.lock().await;

    if let Ok(meta) = std::fs::metadata(&preview_path) {
        if meta.is_file() && meta.len() > 0 {
            return Ok(preview_path.to_string_lossy().to_string());
        }
    }

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;

    let content: String = srcs
        .iter()
        .map(|s| format!("file '{}'\n", s.replace('\'', "'\\''")))
        .collect();
    std::fs::write(&list_path, &content)
        .map_err(|e| format!("Failed to write concat list: {e}"))?;

    let _ = std::fs::remove_file(&preview_tmp_path);

    let ffmpeg_clone = ffmpeg.clone();
    let list_clone = list_path.clone();
    let output_clone = preview_tmp_path.clone();
    let pids = ffmpeg_pids.pids.clone();

    let ffmpeg_result = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffmpeg_clone);
        apply_no_window(&mut cmd);
        #[cfg(not(windows))]
        cmd.process_group(0);
        let list_str = list_clone.to_str().ok_or_else(|| "Invalid list path".to_string())?;
        let out_str = output_clone.to_str().ok_or_else(|| "Invalid output path".to_string())?;
        cmd.args(["-y", "-f", "concat", "-safe", "0", "-i", list_str, "-map", "0:v:0"]);
        if let Some(audio_index) = audio_stream_index {
            cmd.args(["-map", &format!("0:a:{audio_index}?")]);
            cmd.args(["-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000"]);
        } else {
            cmd.args(["-c", "copy"]);
        }
        cmd.arg(out_str);

        let child = cmd
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to run ffmpeg: {e}"))?;
        let pid = child.id();
        bind_to_app_lifetime(pid);
        if let Ok(mut l) = pids.lock() { l.push(pid); }
        let result = child.wait_with_output().map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;
        if let Ok(mut l) = pids.lock() { l.retain(|p| *p != pid); }
        Ok::<std::process::Output, String>(result)
    })
    .await
    .map_err(|e| format!("ffmpeg task panicked: {e}"))?;

    let _ = std::fs::remove_file(&list_path);
    let ffmpeg_output = ffmpeg_result?;

    if !ffmpeg_output.status.success() {
        let _ = std::fs::remove_file(&preview_tmp_path);
        let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr)
            .trim()
            .to_string();
        console_log(
            "ERROR|merged_preview",
            &if stderr.is_empty() {
                "FFmpeg merged preview failed".to_string()
            } else {
                stderr.clone()
            },
        );
        return Err(if stderr.is_empty() {
            "FFmpeg merged preview failed".to_string()
        } else {
            format!("FFmpeg merged preview failed: {stderr}")
        });
    }

    let meta = std::fs::metadata(&preview_tmp_path).map_err(|e| e.to_string())?;
    if meta.len() == 0 {
        let _ = std::fs::remove_file(&preview_tmp_path);
        return Err("Merged preview produced empty file".to_string());
    }

    match std::fs::remove_file(&preview_path) {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to remove existing merged preview: {e}")),
    }

    if let Err(e) = std::fs::rename(&preview_tmp_path, &preview_path) {
        std::fs::copy(&preview_tmp_path, &preview_path).map_err(|copy_err| {
            format!("Failed to publish merged preview (rename={e}, copy={copy_err})")
        })?;
        let _ = std::fs::remove_file(&preview_tmp_path);
    }

    let final_path = preview_path.to_string_lossy().to_string();
    Ok(final_path)
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePreviewSegment {
    pub path: String,
    pub start_sec: Option<f64>,
    pub end_sec: Option<f64>,
}

fn probe_video_duration(ffprobe: &std::path::Path, path: &str) -> Option<f64> {
    let mut cmd = Command::new(ffprobe);
    apply_no_window(&mut cmd);
    cmd.args([
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=duration",
        "-of", "csv=p=0",
        path,
    ]);
    if let Ok(out) = cmd.stdout(Stdio::piped()).stderr(Stdio::null()).output() {
        if out.status.success() {
            if let Ok(d) = String::from_utf8_lossy(&out.stdout).trim().parse::<f64>() {
                if d.is_finite() && d > 0.0 {
                    return Some(d);
                }
            }
        }
    }
    None
}

fn probe_audio_stream_count(ffprobe: &std::path::Path, path: &str) -> u32 {
    let mut cmd = Command::new(ffprobe);
    apply_no_window(&mut cmd);
    cmd.args([
        "-v", "error",
        "-select_streams", "a",
        "-show_entries", "stream=index",
        "-of", "csv=p=0",
        path,
    ]);
    match cmd.stdout(Stdio::piped()).stderr(Stdio::null()).output() {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter(|l| !l.trim().is_empty())
            .count() as u32,
        _ => 0,
    }
}

#[tauri::command]
pub async fn ensure_merged_range_preview(
    app: AppHandle,
    proxy_locks: State<'_, PreviewProxyLocks>,
    transcode_slots: State<'_, PreviewTranscodeSlots>,
    ffmpeg_pids: State<'_, ActiveFfmpegPids>,
    segments: Vec<MergePreviewSegment>,
    audio_stream_index: Option<u32>,
    preview_height: Option<u32>,
    preview_crf: Option<u32>,
    progress_key: Option<String>,
) -> Result<String, String> {
    if segments.is_empty() {
        return Err("segments is empty".to_string());
    }

    for seg in &segments {
        if !PathBuf::from(&seg.path).is_file() {
            return Err(format!("Clip file not found: {}", file_name_only(&seg.path)));
        }
    }

    let preview_height = preview_height.unwrap_or(480).clamp(144, 2160);
    let preview_crf = preview_crf.unwrap_or(30).clamp(0, 51);

    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    "merged_range_v4".hash(&mut hasher);
    for seg in &segments {
        seg.path.hash(&mut hasher);
        seg.start_sec.map(|s| (s * 1000.0).round() as u64).hash(&mut hasher);
        seg.end_sec.map(|s| (s * 1000.0).round() as u64).hash(&mut hasher);
    }
    audio_stream_index.hash(&mut hasher);
    preview_height.hash(&mut hasher);
    preview_crf.hash(&mut hasher);
    let hash = hasher.finish();

    let cache_dir = preview_cache_dir(&app)?;
    let preview_path = cache_dir.join(format!("m_{hash:016x}.mp4"));
    let preview_tmp_path = cache_dir.join(format!("m_{hash:016x}.tmp.mp4"));

    let lock_key = preview_path.to_string_lossy().to_string();
    let clip_lock = {
        let mut map = proxy_locks.inner.lock().await;
        map.retain(|_, v| Arc::strong_count(v) > 1);
        map.entry(lock_key)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = clip_lock.lock().await;

    if let Some(hit) = cached_preview(&preview_path, true) {
        return Ok(hit);
    }

    let _slot = transcode_slots
        .semaphore
        .acquire()
        .await
        .map_err(|_| "Preview transcode queue closed".to_string())?;

    if let Some(hit) = cached_preview(&preview_path, true) {
        return Ok(hit);
    }

    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;
    let _ = std::fs::remove_file(&preview_tmp_path);

    let output_clone = preview_tmp_path.clone();
    let pids = ffmpeg_pids.pids.clone();
    let segs_clone = segments.clone();
    let app_clone = app.clone();
    let p_key = progress_key.clone();

    emit_preview_progress(&app, p_key.as_deref(), 2.0, "Checking segments…");

    let ffmpeg_output = tokio::task::spawn_blocking(move || {
        use std::collections::HashMap;
        let mut audio_counts: HashMap<String, u32> = HashMap::new();
        let mut video_durations: HashMap<String, Option<f64>> = HashMap::new();
        for seg in &segs_clone {
            audio_counts
                .entry(seg.path.clone())
                .or_insert_with(|| probe_audio_stream_count(&ffprobe, &seg.path));
            if seg.start_sec.is_none() || seg.end_sec.is_none() {
                video_durations
                    .entry(seg.path.clone())
                    .or_insert_with(|| probe_video_duration(&ffprobe, &seg.path));
            }
        }
        let total_dur_sec: f64 = segs_clone
            .iter()
            .map(|seg| match (seg.start_sec, seg.end_sec) {
                (Some(s), Some(e)) if e > s => e - s,
                _ => video_durations.get(&seg.path).and_then(|d| *d).unwrap_or(1.0),
            })
            .sum::<f64>()
            .max(0.1);
        emit_preview_progress(&app_clone, p_key.as_deref(), 8.0, "Combining clips…");
        let any_has_audio = audio_counts.values().any(|&c| c > 0);
        let requested_audio = audio_stream_index.unwrap_or(0);

        let mut cmd = Command::new(&ffmpeg);
        apply_no_window(&mut cmd);
        #[cfg(not(windows))]
        cmd.process_group(0);
        cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);

        let mut filter_parts: Vec<String> = Vec::with_capacity(segs_clone.len() * 2 + 1);
        let mut concat_inputs = String::new();

        for (idx, seg) in segs_clone.iter().enumerate() {
            let ranged = match (seg.start_sec, seg.end_sec) {
                (Some(s), Some(e)) if e > s && s >= 0.0 => Some((s, e)),
                _ => None,
            };

            if let Some((start, _)) = ranged {
                let coarse = (start - 2.0).max(0.0);
                if coarse > 0.0 {
                    cmd.args(["-ss", &format!("{coarse:.3}")]);
                }
            }
            cmd.args(["-i", &seg.path]);

            let v_chain = if let Some((start, end)) = ranged {
                let coarse = (start - 2.0).max(0.0);
                let fine = (start - coarse).max(0.0);
                let dur = (end - start).max(0.05);
                format!(
                    "[{idx}:v:0]trim=start={fine:.6}:duration={dur:.6},setpts=PTS-STARTPTS,scale=-2:'min({preview_height},ih)':flags=fast_bilinear,setsar=1,format=yuv420p[v{idx}]"
                )
            } else {
                format!(
                    "[{idx}:v:0]setpts=PTS-STARTPTS,scale=-2:'min({preview_height},ih)':flags=fast_bilinear,setsar=1,format=yuv420p[v{idx}]"
                )
            };
            filter_parts.push(v_chain);
            concat_inputs.push_str(&format!("[v{idx}]"));

            if any_has_audio {
                let count = *audio_counts.get(&seg.path).unwrap_or(&0);
                let a_chain = if count > 0 {
                    let a_idx = if requested_audio < count { requested_audio } else { 0 };
                    if let Some((start, end)) = ranged {
                        let coarse = (start - 2.0).max(0.0);
                        let fine = (start - coarse).max(0.0);
                        let dur = (end - start).max(0.05);
                        format!(
                            "[{idx}:a:{a_idx}]atrim=start={fine:.6}:duration={dur:.6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo[a{idx}]"
                        )
                    } else if let Some(v_dur) = video_durations.get(&seg.path).and_then(|d| *d) {
                        format!(
                            "[{idx}:a:{a_idx}]apad,atrim=duration={v_dur:.6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo[a{idx}]"
                        )
                    } else {
                        format!(
                            "[{idx}:a:{a_idx}]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo[a{idx}]"
                        )
                    }
                } else {
                    let dur = ranged
                        .map(|(s, e)| (e - s).max(0.05))
                        .or_else(|| video_durations.get(&seg.path).and_then(|d| *d))
                        .unwrap_or(0.1);
                    format!("anullsrc=r=48000:cl=stereo,atrim=duration={dur:.6},asetpts=PTS-STARTPTS[a{idx}]")
                };
                filter_parts.push(a_chain);
                concat_inputs.push_str(&format!("[a{idx}]"));
            }
        }

        let n = segs_clone.len();
        if any_has_audio {
            filter_parts.push(format!("{concat_inputs}concat=n={n}:v=1:a=1[vout][aout]"));
        } else {
            filter_parts.push(format!("{concat_inputs}concat=n={n}:v=1:a=0[vout]"));
        }

        let filter_complex = filter_parts.join(";");
        let out_str = output_clone.to_str().ok_or_else(|| "Invalid output path".to_string())?;
        cmd.args(["-filter_complex", &filter_complex, "-map", "[vout]"]);
        if any_has_audio {
            cmd.args(["-map", "[aout]", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]);
        } else {
            cmd.arg("-an");
        }
        cmd.args([
            "-dn", "-sn",
            "-map_chapters", "-1",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-crf", &preview_crf.to_string(),
            "-g", "12",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            out_str,
        ]);

        run_ffmpeg_with_progress(
            cmd,
            &pids,
            &app_clone,
            p_key.as_deref(),
            "Combining clips",
            total_dur_sec,
        )
    })
    .await
    .map_err(|e| format!("ffmpeg task panicked: {e}"))??;

    if !ffmpeg_output.status.success() {
        let _ = std::fs::remove_file(&preview_tmp_path);
        let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr).trim().to_string();
        console_log(
            "ERROR|merged_range_preview",
            &if stderr.is_empty() { "FFmpeg merged range preview failed".to_string() } else { stderr.clone() },
        );
        return Err(if stderr.is_empty() {
            "FFmpeg merged range preview failed".to_string()
        } else {
            format!("FFmpeg merged range preview failed: {stderr}")
        });
    }

    let meta = std::fs::metadata(&preview_tmp_path).map_err(|e| e.to_string())?;
    if meta.len() == 0 {
        let _ = std::fs::remove_file(&preview_tmp_path);
        return Err("Merged range preview produced empty file".to_string());
    }

    let _ = std::fs::remove_file(&preview_path);
    if let Err(e) = std::fs::rename(&preview_tmp_path, &preview_path) {
        std::fs::copy(&preview_tmp_path, &preview_path).map_err(|copy_err| {
            format!("Failed to publish merged range preview (rename={e}, copy={copy_err})")
        })?;
        let _ = std::fs::remove_file(&preview_tmp_path);
    }

    prune_in_background(&app);
    Ok(preview_path.to_string_lossy().to_string())
}
