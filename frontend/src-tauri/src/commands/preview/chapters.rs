use std::path::PathBuf;
use std::process::Command;
use tauri::AppHandle;

use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::process::{apply_no_window, output_bound};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkipRange {
    pub kind: String, // "op" | "ed" | "preview"
    pub start_sec: f64,
    pub end_sec: f64,
    pub title: String,
    pub source: String, // "chapter"
}

fn is_indexed_prefix(collapsed: &str, prefix: &str) -> bool {
    let Some(rest) = collapsed.strip_prefix(prefix) else {
        return false;
    };
    if rest.is_empty() {
        return true;
    }
    if let Some(after_space) = rest.strip_prefix(' ') {
        return after_space
            .split_whitespace()
            .next()
            .is_some_and(|tok| {
                tok.chars().all(|c| c.is_ascii_digit())
                    || matches!(tok, "i" | "ii" | "iii" | "iv" | "v" | "a" | "b" | "ver" | "version" | "theme" | "song" | "credits")
            });
    }
    rest.chars().all(|c| c.is_ascii_digit())
}

fn classify_chapter_title(raw: &str) -> Option<&'static str> {
    let cleaned = raw
        .trim()
        .to_lowercase()
        .replace(['_', '-', ':', '.', '(', ')', '[', ']', '/'], " ");
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }

    // exact or numbered matches for OP / Opening / Intro (avoids story titles like "Opening Scene")
    if matches!(
        collapsed.as_str(),
        "op" | "opening" | "op opening" | "opening op" | "opening theme" | "opening song" | "intro" | "opening credits"
    ) || is_indexed_prefix(&collapsed, "op")
        || is_indexed_prefix(&collapsed, "opening")
    {
        return Some("op");
    }

    // exact or numbered matches for ED / Ending / Outro / Credits (avoids "Ending Scene")
    if matches!(
        collapsed.as_str(),
        "ed" | "ending" | "ed ending" | "ending ed" | "ending theme" | "ending song" | "outro" | "credits" | "end credits" | "closing"
    ) || is_indexed_prefix(&collapsed, "ed")
        || is_indexed_prefix(&collapsed, "ending")
    {
        return Some("ed");
    }

    // preview / next episode / recap
    if matches!(
        collapsed.as_str(),
        "pv" | "preview" | "next episode" | "next time" | "recap" | "teaser"
    ) || collapsed.starts_with("next episode ")
        || is_indexed_prefix(&collapsed, "preview")
        || is_indexed_prefix(&collapsed, "pv")
    {
        return Some("preview");
    }

    None
}

#[tauri::command]
pub async fn detect_skip_ranges(
    app: AppHandle,
    video_path: String,
) -> Result<Vec<SkipRange>, String> {
    if !PathBuf::from(&video_path).is_file() {
        return Ok(Vec::new());
    }

    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;
    let path_clone = video_path.clone();

    let output = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffprobe);
        apply_no_window(&mut cmd);
        cmd.args([
            "-v", "error",
            "-show_chapters",
            "-of", "json",
            "-i", &path_clone,
        ]);
        output_bound(&mut cmd)
            .map_err(|e| format!("Failed to run ffprobe: {e}"))
    })
    .await
    .map_err(|e| format!("ffprobe task panicked: {e}"))??;

    if !output.status.success() {
        return Ok(Vec::new());
    }

    let json: serde_json::Value = match serde_json::from_slice(&output.stdout) {
        Ok(v) => v,
        Err(_) => return Ok(Vec::new()),
    };

    let Some(chapters) = json.get("chapters").and_then(|c| c.as_array()) else {
        return Ok(Vec::new());
    };

    let mut ranges = Vec::new();
    for ch in chapters {
        let title = ch
            .get("tags")
            .and_then(|t| t.get("title"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let Some(kind) = classify_chapter_title(&title) else {
            continue;
        };

        let start_sec = ch
            .get("start_time")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(-1.0);
        let end_sec = ch
            .get("end_time")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(-1.0);

        if !(end_sec > start_sec && start_sec >= 0.0) {
            continue;
        }
        let dur = end_sec - start_sec;
        // sanity-check duration so a mislabeled chapter never hides the whole episode
        let valid_dur = match kind {
            "preview" => (5.0..=90.0).contains(&dur),
            _ => (20.0..=180.0).contains(&dur),
        };
        if !valid_dur {
            continue;
        }

        ranges.push(SkipRange {
            kind: kind.to_string(),
            start_sec,
            end_sec,
            title,
            source: "chapter".to_string(),
        });
    }

    Ok(ranges)
}

#[cfg(test)]
mod tests {
    use super::classify_chapter_title;

    #[test]
    fn classifies_op_ed_variants_without_matching_story_scenes() {
        assert_eq!(classify_chapter_title("OP"), Some("op"));
        assert_eq!(classify_chapter_title("OP1"), Some("op"));
        assert_eq!(classify_chapter_title("OP/Opening"), Some("op"));
        assert_eq!(classify_chapter_title("Opening Theme"), Some("op"));
        assert_eq!(classify_chapter_title("ED2"), Some("ed"));
        assert_eq!(classify_chapter_title("Ending Credits"), Some("ed"));
        assert_eq!(classify_chapter_title("PV1"), Some("preview"));
        assert_eq!(classify_chapter_title("Opening Scene"), None);
        assert_eq!(classify_chapter_title("Ending Battle"), None);
    }
}
