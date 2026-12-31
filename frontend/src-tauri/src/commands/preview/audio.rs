use std::process::Command;

use tauri::AppHandle;

use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::process::{apply_no_window, output_bound};

use super::types::{ExportSourceStreams, PreviewAudioStream};

pub(crate) fn normalize_language_label(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "jpn" | "ja" => "Japanese".to_string(),
        "eng" | "en" => "English".to_string(),
        "spa" | "es" => "Spanish".to_string(),
        "fra" | "fre" | "fr" => "French".to_string(),
        "deu" | "ger" | "de" => "German".to_string(),
        "ita" | "it" => "Italian".to_string(),
        "por" | "pt" => "Portuguese".to_string(),
        "rus" | "ru" => "Russian".to_string(),
        "kor" | "ko" => "Korean".to_string(),
        "zho" | "chi" | "zh" => "Chinese".to_string(),
        "ara" | "ar" => "Arabic".to_string(),
        "hin" | "hi" => "Hindi".to_string(),
        "tha" | "th" => "Thai".to_string(),
        "vie" | "vi" => "Vietnamese".to_string(),
        "ind" | "id" => "Indonesian".to_string(),
        "tur" | "tr" => "Turkish".to_string(),
        "pol" | "pl" => "Polish".to_string(),
        "nld" | "dut" | "nl" => "Dutch".to_string(),
        "swe" | "sv" => "Swedish".to_string(),
        "nor" | "no" => "Norwegian".to_string(),
        "dan" | "da" => "Danish".to_string(),
        "fin" | "fi" => "Finnish".to_string(),
        "ukr" | "uk" => "Ukrainian".to_string(),
        "ces" | "cze" | "cs" => "Czech".to_string(),
        "ron" | "rum" | "ro" => "Romanian".to_string(),
        "hun" | "hu" => "Hungarian".to_string(),
        "und" | "unknown" | "none" => "Unknown".to_string(),
        _ => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                "Unknown".to_string()
            } else {
                trimmed.to_string()
            }
        }
    }
}

fn find_tag_ci<'a>(
    tags: Option<&'a serde_json::Map<String, serde_json::Value>>,
    key: &str,
) -> &'a str {
    tags.and_then(|map| {
        map.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .and_then(|(_, v)| v.as_str())
    })
    .unwrap_or("")
}

#[tauri::command]
pub async fn get_audio_streams(app: AppHandle, video_path: String) -> Result<Vec<PreviewAudioStream>, String> {
    if video_path.trim().is_empty() {
        return Err("video_path is empty".to_string());
    }

    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;

    let ffprobe_output = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffprobe);
        apply_no_window(&mut cmd);
        cmd.args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index:stream_tags=language,title",
            "-of",
            "json",
            "-i",
            &video_path,
        ]);
        output_bound(&mut cmd)
            .map_err(|e| format!("Failed to run ffprobe ({}): {e}", ffprobe.display()))
    })
    .await
    .map_err(|e| format!("ffprobe task panicked: {e}"))??;

    if !ffprobe_output.status.success() {
        let stderr = String::from_utf8_lossy(&ffprobe_output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "ffprobe failed while reading audio streams".to_string()
        } else {
            format!("ffprobe failed while reading audio streams: {stderr}")
        });
    }

    let parsed: serde_json::Value = serde_json::from_slice(&ffprobe_output.stdout)
        .map_err(|e| format!("Failed to parse ffprobe json: {e}"))?;

    let streams = parsed
        .get("streams")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut out: Vec<PreviewAudioStream> = Vec::with_capacity(streams.len());
    for (audio_order_index, stream) in streams.into_iter().enumerate() {
        let tags = stream.get("tags").and_then(|v| v.as_object());
        let language_raw = find_tag_ci(tags, "language");
        let title = find_tag_ci(tags, "title").trim().to_string();

        let language = normalize_language_label(language_raw);
        // no trailing track number; the title already tells same-language tracks apart
        let label = if title.is_empty() {
            language.clone()
        } else {
            format!("{} - {}", language, title)
        };

        out.push(PreviewAudioStream {
            audio_stream_index: audio_order_index as u32,
            label,
            language_label: language.clone(),
            title: title.clone(),
            language: language_raw.trim().to_lowercase(),
        });
    }

    Ok(out)
}

/// probes source streams before a remux export so the ui picks sensible defaults
#[tauri::command]
pub async fn probe_export_source_streams(
    app: AppHandle,
    video_path: String,
) -> Result<ExportSourceStreams, String> {
    if video_path.trim().is_empty() {
        return Err("video_path is empty".to_string());
    }

    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;
    let ffprobe_output = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffprobe);
        apply_no_window(&mut cmd);
        cmd.args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_name,codec_type:stream_disposition=attached_pic",
            "-of",
            "json",
            "-i",
            &video_path,
        ]);
        output_bound(&mut cmd)
            .map_err(|e| format!("Failed to run ffprobe ({}): {e}", ffprobe.display()))
    })
    .await
    .map_err(|e| format!("ffprobe task panicked: {e}"))??;

    if !ffprobe_output.status.success() {
        let stderr = String::from_utf8_lossy(&ffprobe_output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "ffprobe failed while reading export streams".to_string()
        } else {
            format!("ffprobe failed while reading export streams: {stderr}")
        });
    }

    let parsed: serde_json::Value = serde_json::from_slice(&ffprobe_output.stdout)
        .map_err(|e| format!("Failed to parse ffprobe json: {e}"))?;
    Ok(parse_export_source_streams(&parsed))
}

fn parse_export_source_streams(parsed: &serde_json::Value) -> ExportSourceStreams {
    let streams = parsed
        .get("streams")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut video_codec = None;
    let mut audio_codecs = Vec::new();
    for stream in streams {
        let codec = stream
            .get("codec_name")
            .and_then(|v| v.as_str())
            .map(str::to_ascii_lowercase);
        let is_attached_pic = stream
            .get("disposition")
            .and_then(|d| d.get("attached_pic"))
            .and_then(|v| v.as_i64())
            == Some(1);
        match stream.get("codec_type").and_then(|v| v.as_str()) {
            Some("video") if !is_attached_pic && video_codec.is_none() => video_codec = codec,
            Some("audio") => {
                if let Some(codec) = codec {
                    audio_codecs.push(codec);
                }
            }
            _ => {}
        }
    }
    ExportSourceStreams {
        video_codec,
        audio_codecs,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_und_and_reads_tags_case_insensitively() {
        assert_eq!(normalize_language_label("und"), "Unknown");
        assert_eq!(normalize_language_label("UND"), "Unknown");
        assert_eq!(normalize_language_label("jpn"), "Japanese");

        let val = serde_json::json!({ "LANGUAGE": "eng", "Title": "Commentary" });
        let map = val.as_object();
        assert_eq!(find_tag_ci(map, "language"), "eng");
        assert_eq!(find_tag_ci(map, "title"), "Commentary");
    }

    #[test]
    fn skips_attached_pic_cover_art_when_picking_video_codec() {
        let parsed = serde_json::json!({
            "streams": [
                { "codec_type": "video", "codec_name": "mjpeg", "disposition": { "attached_pic": 1 } },
                { "codec_type": "video", "codec_name": "hevc", "disposition": { "attached_pic": 0 } },
                { "codec_type": "audio", "codec_name": "aac" }
            ]
        });
        let result = parse_export_source_streams(&parsed);
        assert_eq!(result.video_codec.as_deref(), Some("hevc"));
        assert_eq!(result.audio_codecs, vec!["aac"]);
    }
}
