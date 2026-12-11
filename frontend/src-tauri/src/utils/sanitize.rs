use std::path::Path;
use std::process::Command;

use serde::Serialize;
use tauri::AppHandle;

use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::process::{apply_no_window, output_bound};

/// Whitelisted technical-only video metadata for crash reports.
/// NEVER includes file paths, filenames, or container/stream tags.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoErrorMeta {
    pub container: Option<String>,
    pub video_codec: Option<String>,
    pub pix_fmt: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub duration_sec: Option<f64>,
    pub audio_codec: Option<String>,
}

fn parse_ffprobe_f64(val: Option<&serde_json::Value>) -> Option<f64> {
    match val? {
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        serde_json::Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        _ => None,
    }
}

fn parse_ffprobe_fps(val: Option<&serde_json::Value>) -> Option<f64> {
    let raw = val?.as_str()?.trim();
    if raw.is_empty() || raw == "0/0" || raw == "N/A" {
        return None;
    }
    if let Some((num_s, den_s)) = raw.split_once('/') {
        let num = num_s.trim().parse::<f64>().ok()?;
        let den = den_s.trim().parse::<f64>().ok()?;
        if den > 0.0 && num > 0.0 {
            let fps = num / den;
            if fps.is_finite() && fps > 0.0 && fps < 1000.0 {
                return Some((fps * 1000.0).round() / 1000.0);
            }
        }
        return None;
    }
    raw.parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v > 0.0 && *v < 1000.0)
}

fn non_empty_str(val: Option<&serde_json::Value>) -> Option<String> {
    val.and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown"))
        .map(str::to_string)
}

/// Probes a video file with bundled `ffprobe` and returns strictly whitelisted
/// technical metadata (never filename, path, or tags).
pub fn probe_video_error_meta(app: &AppHandle, path: &str) -> Option<VideoErrorMeta> {
    let trimmed = path.trim();
    if trimmed.is_empty() || !Path::new(trimmed).is_file() {
        return None;
    }

    let ffprobe = resolve_bundled_tool(app, "ffprobe").ok()?;
    let mut cmd = Command::new(&ffprobe);
    apply_no_window(&mut cmd);
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format=format_name,duration:stream=codec_type,codec_name,pix_fmt,width,height,avg_frame_rate,r_frame_rate,duration",
        "-of",
        "json",
        trimmed,
    ]);

    let out = output_bound(&mut cmd).ok()?;
    if !out.status.success() {
        return None;
    }

    let json: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    let format = json.get("format");
    let streams = json.get("streams").and_then(|s| s.as_array());

    let container = non_empty_str(format.and_then(|f| f.get("format_name")));
    let mut duration_sec = parse_ffprobe_f64(format.and_then(|f| f.get("duration")))
        .map(|d| (d * 100.0).round() / 100.0);

    let mut video_codec = None;
    let mut pix_fmt = None;
    let mut width = None;
    let mut height = None;
    let mut fps = None;
    let mut audio_codec = None;

    if let Some(streams) = streams {
        for stream in streams {
            let codec_type = stream
                .get("codec_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if codec_type == "video" && video_codec.is_none() {
                video_codec = non_empty_str(stream.get("codec_name"));
                pix_fmt = non_empty_str(stream.get("pix_fmt"));
                width = stream
                    .get("width")
                    .and_then(|v| v.as_u64())
                    .and_then(|v| u32::try_from(v).ok());
                height = stream
                    .get("height")
                    .and_then(|v| v.as_u64())
                    .and_then(|v| u32::try_from(v).ok());
                fps = parse_ffprobe_fps(stream.get("avg_frame_rate"))
                    .or_else(|| parse_ffprobe_fps(stream.get("r_frame_rate")));
                if duration_sec.is_none() {
                    duration_sec = parse_ffprobe_f64(stream.get("duration"))
                        .map(|d| (d * 100.0).round() / 100.0);
                }
            } else if codec_type == "audio" && audio_codec.is_none() {
                audio_codec = non_empty_str(stream.get("codec_name"));
            }
        }
    }

    Some(VideoErrorMeta {
        container,
        video_codec,
        pix_fmt,
        width,
        height,
        fps,
        duration_sec,
        audio_codec,
    })
}

fn is_path_terminator(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '|' | ')' | ']' | '}' | ',' | ';')
}

fn scrub_file_uris(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    if !lower.contains("file://") {
        return input.to_string();
    }

    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        if lower[i..].starts_with("file://")
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
        {
            let mut after = i + "file://".len();
            if lower[after..].starts_with("localhost/") {
                after += "localhost".len();
            }
            // Windows drive URI: `file:///C:/...` -> leave `C:/...` for `scrub_windows_paths`
            if after + 3 < bytes.len()
                && bytes[after] == b'/'
                && bytes[after + 1].is_ascii_alphabetic()
                && bytes[after + 2] == b':'
                && (bytes[after + 3] == b'/' || bytes[after + 3] == b'\\')
            {
                i = after + 1;
                continue;
            }
            // Unix URI: `file:///Users/...` -> leave `/Users/...` for `scrub_unix_paths`
            if after < bytes.len() && bytes[after] == b'/' {
                i = after;
                continue;
            }
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn scrub_windows_paths(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        // Match UNC paths `\\Server\Share\...`
        if i + 4 < bytes.len()
            && bytes[i] == b'\\'
            && bytes[i + 1] == b'\\'
            && (bytes[i + 2].is_ascii_alphanumeric() || matches!(bytes[i + 2], b'_' | b'-' | b'.'))
            && (i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'\\'))
        {
            let mut end = i + 2;
            while end < bytes.len() {
                let ch = input[end..].chars().next().unwrap();
                if is_path_terminator(ch) {
                    break;
                }
                end += ch.len_utf8();
            }
            let segment = &input[i + 2..end];
            if let Some(sep) = segment.find('\\') {
                if sep > 0 && sep + 1 < segment.len() {
                    out.push_str("<UNC_PATH>");
                    i = end;
                    continue;
                }
            }
        }

        // Match `<Drive>:\` or `<Drive>:/`
        if i + 2 < bytes.len()
            && bytes[i].is_ascii_alphabetic()
            && bytes[i + 1] == b':'
            && (bytes[i + 2] == b'\\' || bytes[i + 2] == b'/')
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
        {
            // Find end of path token
            let mut end = i + 3;
            while end < bytes.len() {
                let ch = input[end..].chars().next().unwrap();
                if is_path_terminator(ch) {
                    break;
                }
                end += ch.len_utf8();
            }

            let segment = &input[i..end];
            let lower = segment.to_ascii_lowercase();
            if lower.len() >= 9 && (lower[2..].starts_with("\\users\\") || lower[2..].starts_with("/users/")) {
                out.push_str("<WIN_USER>");
            } else {
                out.push_str("<PATH>");
            }
            i = end;
            continue;
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn scrub_unix_paths(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'/' {
            // Skip URLs like http:// or https://
            let is_url_scheme = (i >= 1 && bytes[i - 1] == b':' && bytes.get(i + 1) == Some(&b'/'))
                || (i >= 2 && bytes[i - 1] == b'/' && bytes[i - 2] == b':');
            let prev_is_slash = i > 0 && bytes[i - 1] == b'/';
            let prev_ok = i == 0
                || matches!(
                    bytes[i - 1],
                    b' ' | b'\t' | b'\n' | b'\r' | b'"' | b'\'' | b'(' | b'[' | b'{' | b'=' | b':' | b','
                );

            if !is_url_scheme && !prev_is_slash && prev_ok {
                let mut end = i + 1;
                let mut slash_count = 0usize;
                while end < bytes.len() {
                    let ch = input[end..].chars().next().unwrap();
                    if is_path_terminator(ch) {
                        break;
                    }
                    if ch == '/' {
                        slash_count += 1;
                    }
                    end += ch.len_utf8();
                }

                let segment = &input[i..end];
                if segment.starts_with("/Users/") || segment.starts_with("/home/") {
                    out.push_str("<HOME_USER>");
                    i = end;
                    continue;
                }

                // Remaining Unix absolute paths with at least two segments (e.g. /mnt/anime/ep1.mkv, /Volumes/Drive/file)
                // Avoid scrubbing short API paths like `/api/crash-reports`
                if slash_count >= 1
                    && segment.len() > 3
                    && !segment.starts_with("/api/")
                {
                    out.push_str("<MEDIA_PATH>");
                    i = end;
                    continue;
                }
            }
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn is_email_local_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'%' | b'+' | b'-')
}

fn is_email_domain_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')
}

fn scrub_emails(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        if is_email_local_char(bytes[i]) {
            let start = i;
            while i < bytes.len() && is_email_local_char(bytes[i]) {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'@' && i > start {
                let at_pos = i;
                i += 1;
                let domain_start = i;
                while i < bytes.len() && is_email_domain_char(bytes[i]) {
                    i += 1;
                }
                let domain = &input[domain_start..i];
                if let Some(dot) = domain.rfind('.') {
                    let tld = &domain[dot + 1..];
                    if dot > 0 && tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_alphabetic()) {
                        out.push_str("<EMAIL>");
                        continue;
                    }
                }
                out.push_str(&input[start..at_pos]);
                i = at_pos;
                continue;
            }
            out.push_str(&input[start..i]);
            continue;
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn scrub_ipv4(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i].is_ascii_digit() && (i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'.')) {
            let start = i;
            let mut octets = 0usize;
            let mut valid = true;
            let mut pos = i;

            for part in 0..4 {
                let d_start = pos;
                while pos < bytes.len() && bytes[pos].is_ascii_digit() {
                    pos += 1;
                }
                let len = pos - d_start;
                if len == 0 || len > 3 {
                    valid = false;
                    break;
                }
                if input[d_start..pos].parse::<u16>().map_or(true, |v| v > 255) {
                    valid = false;
                    break;
                }
                octets += 1;
                if part < 3 {
                    if pos < bytes.len() && bytes[pos] == b'.' {
                        pos += 1;
                    } else {
                        valid = false;
                        break;
                    }
                }
            }

            let end_ok = pos == bytes.len() || (!bytes[pos].is_ascii_alphanumeric() && bytes[pos] != b'.');
            if valid && octets == 4 && end_ok {
                out.push_str("<IP>");
                i = pos;
                continue;
            }

            out.push(bytes[start] as char);
            i = start + 1;
            continue;
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn is_secret_value_char(c: char) -> bool {
    !c.is_whitespace() && !matches!(c, '"' | '\'' | ',' | ';' | ')' | ']' | '}')
}

fn scrub_secrets(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut i = 0;

    const SECRET_KEYS: &[&str] = &[
        "bearer ",
        "authorization:",
        "x-amverge-api-key:",
        "x-amverge-signature:",
        "api_key=",
        "apikey=",
        "api-key=",
        "token=",
        "access_token=",
        "secret=",
        "password=",
        "passwd=",
    ];

    const TOKEN_PREFIXES: &[&str] = &["sk-", "ghp_", "gho_", "xoxb-", "xoxp-", "eyJ"];

    while i < bytes.len() {
        let rem_lower = &lower[i..];
        let mut matched_key = None;
        for &key in SECRET_KEYS {
            if rem_lower.starts_with(key) {
                matched_key = Some(key.len());
                break;
            }
        }

        if let Some(key_len) = matched_key {
            let key_is_auth = rem_lower.starts_with("authorization:");
            result.push_str(&input[i..i + key_len]);
            i += key_len;
            while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'"' | b'\'') {
                result.push(bytes[i] as char);
                i += 1;
            }
            if key_is_auth {
                for scheme in ["bearer ", "basic ", "token "] {
                    if lower[i..].starts_with(scheme) {
                        result.push_str(&input[i..i + scheme.len()]);
                        i += scheme.len();
                        while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') {
                            result.push(bytes[i] as char);
                            i += 1;
                        }
                        break;
                    }
                }
            }
            let val_start = i;
            while i < bytes.len() {
                let ch = input[i..].chars().next().unwrap();
                if !is_secret_value_char(ch) {
                    break;
                }
                i += ch.len_utf8();
            }
            if i > val_start {
                result.push_str("<REDACTED_SECRET>");
            }
            continue;
        }

        let rem = &input[i..];
        let mut matched_prefix = false;
        if i == 0 || !bytes[i - 1].is_ascii_alphanumeric() {
            for &prefix in TOKEN_PREFIXES {
                if rem.starts_with(prefix) {
                    let mut end = i + prefix.len();
                    while end < bytes.len() {
                        let ch = input[end..].chars().next().unwrap();
                        if !is_secret_value_char(ch) {
                            break;
                        }
                        end += ch.len_utf8();
                    }
                    if end - i >= 12 {
                        result.push_str("<REDACTED_SECRET>");
                        i = end;
                        matched_prefix = true;
                        break;
                    }
                }
            }
        }
        if matched_prefix {
            continue;
        }

        let ch = input[i..].chars().next().unwrap();
        result.push(ch);
        i += ch.len_utf8();
    }

    result
}

fn replace_case_insensitive(input: &str, needle: &str, replacement: &str) -> String {
    if needle.len() < 3 {
        return input.to_string();
    }
    let needle_lower = needle.to_ascii_lowercase();
    let input_lower = input.to_ascii_lowercase();
    if !input_lower.contains(&needle_lower) {
        return input.to_string();
    }

    let mut out = String::with_capacity(input.len());
    let mut last = 0;
    for (idx, _) in input_lower.match_indices(&needle_lower) {
        if idx >= last {
            out.push_str(&input[last..idx]);
            out.push_str(replacement);
            last = idx + needle.len();
        }
    }
    out.push_str(&input[last..]);
    out
}

fn scrub_env_identities(input: &str) -> String {
    let mut out = input.to_string();
    for var in ["USER", "USERNAME", "COMPUTERNAME", "HOSTNAME"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if trimmed.len() >= 3 && trimmed.is_ascii() {
                out = replace_case_insensitive(&out, trimmed, "<USER>");
            }
        }
    }
    out
}

/// Scrubs PII, local filesystem paths, usernames, emails, IPv4 addresses,
/// and bearer/API secrets from crash report text and logs.
pub fn sanitize_text(input: &str) -> String {
    let s = scrub_secrets(input);
    let s = scrub_file_uris(&s);
    let s = scrub_windows_paths(&s);
    let s = scrub_unix_paths(&s);
    let s = scrub_emails(&s);
    let s = scrub_ipv4(&s);
    scrub_env_identities(&s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_windows_user_and_general_paths() {
        let input = r#"Failed to open C:\Users\Alice\Videos\ep01.mkv and D:\Anime\show.mp4"#;
        let out = sanitize_text(input);
        assert_eq!(out, "Failed to open <WIN_USER> and <PATH>");
        assert!(!out.contains("Alice"));
        assert!(!out.contains("ep01.mkv"));
    }

    #[test]
    fn scrubs_unix_home_and_media_paths() {
        let input = "Error in /Users/danut/Movies/clip.mov and /home/bob/work/a.mp4 and /mnt/drive/ep2.mkv";
        let out = sanitize_text(input);
        assert_eq!(out, "Error in <HOME_USER> and <HOME_USER> and <MEDIA_PATH>");
        assert!(!out.contains("danut"));
        assert!(!out.contains("bob"));
        assert!(!out.contains("ep2.mkv"));
    }

    #[test]
    fn scrubs_emails_and_ipv4() {
        let input = "Contact user.name+1@example.com from 192.168.1.42 or 10.0.0.1";
        let out = sanitize_text(input);
        assert_eq!(out, "Contact <EMAIL> from <IP> or <IP>");
    }

    #[test]
    fn scrubs_secrets_and_tokens() {
        let input = "Authorization: Bearer abc123secretToken api_key=my_secret_999 token=xyz987 sk-1234567890abcdef";
        let out = sanitize_text(input);
        assert!(!out.contains("abc123secretToken"));
        assert!(!out.contains("my_secret_999"));
        assert!(!out.contains("xyz987"));
        assert!(!out.contains("sk-1234567890abcdef"));
        assert!(out.contains("<REDACTED_SECRET>"));
    }

    #[test]
    fn scrubs_env_identity_helper() {
        let out = replace_case_insensitive("Host MY-PC-01 crashed for my-pc-01", "MY-PC-01", "<USER>");
        assert_eq!(out, "Host <USER> crashed for <USER>");
    }

    #[test]
    fn scrubs_file_uris_and_unc_paths() {
        let input = r#"Load file:///Users/alice/Movies/secret.mkv file:///C:/Users/Alice/Videos/clip.mp4 file:///mnt/nas/ep.mkv and \\NAS-01\Anime\ep01.mkv plus https://example.com/api/v1"#;
        let out = sanitize_text(input);
        assert_eq!(
            out,
            "Load <HOME_USER> <WIN_USER> <MEDIA_PATH> and <UNC_PATH> plus https://example.com/api/v1"
        );
        assert!(!out.contains("alice"));
        assert!(!out.contains("Alice"));
        assert!(!out.contains("NAS-01"));
    }
}
