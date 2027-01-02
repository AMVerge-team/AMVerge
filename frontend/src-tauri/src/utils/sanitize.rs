use std::net::Ipv6Addr;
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

fn is_hard_path_terminator(c: char) -> bool {
    matches!(
        c,
        '\n' | '\r' | '\t' | '"' | '\'' | '<' | '>' | '|' | '}' | ',' | ';'
    )
}

fn is_path_terminator(c: char) -> bool {
    c.is_whitespace() || is_hard_path_terminator(c) || matches!(c, ')' | ']')
}

fn starts_new_path_or_url(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() {
        return false;
    }
    if b[0] == b'/' || (b.len() >= 2 && b[0] == b'\\' && b[1] == b'\\') {
        return true;
    }
    if b.len() >= 3
        && b[0].is_ascii_alphabetic()
        && b[1] == b':'
        && (b[2] == b'\\' || b[2] == b'/')
    {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("file://")
}

fn is_prose_stop_word(word: &str) -> bool {
    matches!(
        word.to_ascii_lowercase().as_str(),
        "and"
            | "or"
            | "from"
            | "to"
            | "in"
            | "at"
            | "with"
            | "for"
            | "plus"
            | "into"
            | "on"
            | "by"
            | "via"
            | "vs"
            | "is"
            | "was"
            | "were"
            | "are"
            | "failed"
            | "crashed"
            | "error"
            | "during"
            | "while"
            | "when"
            | "after"
            | "before"
    )
}

fn has_known_file_extension(token: &str) -> bool {
    let trimmed = token.trim_end_matches(['.', ':', '!', '?']);
    let Some((_, ext)) = trimmed.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mkv"
            | "mp4"
            | "mov"
            | "avi"
            | "webm"
            | "ts"
            | "m2ts"
            | "flv"
            | "wmv"
            | "mp3"
            | "wav"
            | "flac"
            | "aac"
            | "ogg"
            | "m4a"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "bmp"
            | "srt"
            | "ass"
            | "ssa"
            | "vtt"
            | "json"
            | "log"
            | "txt"
            | "db"
            | "sqlite"
            | "exe"
            | "dll"
            | "dylib"
            | "so"
            | "app"
            | "ps1"
            | "jsx"
            | "py"
            | "aep"
            | "prproj"
            | "drp"
            | "zip"
            | "7z"
            | "tar"
            | "gz"
            | "onnx"
            | "pth"
            | "pt"
            | "ckpt"
            | "safetensors"
            | "bin"
    )
}

fn should_continue_path_across_space(
    rest_after_space: &str,
    allow_backslash: bool,
    allow_slash: bool,
    seen_sep: bool,
    bracket_depth: usize,
    paren_depth: usize,
) -> bool {
    if rest_after_space.is_empty()
        || rest_after_space.starts_with(' ')
        || starts_new_path_or_url(rest_after_space)
    {
        return false;
    }

    let first_ch = rest_after_space.chars().next().unwrap();
    if is_hard_path_terminator(first_ch)
        || (first_ch == ']' && bracket_depth == 0)
        || (first_ch == ')' && paren_depth == 0)
    {
        return false;
    }

    let mut look_end = 0;
    let mut b_depth = bracket_depth;
    let mut p_depth = paren_depth;
    for (idx, ch) in rest_after_space.char_indices() {
        if is_hard_path_terminator(ch) {
            break;
        }
        if ch == '[' {
            b_depth += 1;
        } else if ch == ']' {
            if b_depth == 0 {
                break;
            }
            b_depth -= 1;
        } else if ch == '(' {
            p_depth += 1;
        } else if ch == ')' {
            if p_depth == 0 {
                break;
            }
            p_depth -= 1;
        }
        look_end = idx + ch.len_utf8();
        if look_end >= 200 {
            break;
        }
    }
    let slice = &rest_after_space[..look_end];
    let first_word = slice.split(' ').next().unwrap_or("");
    if is_prose_stop_word(first_word) {
        return false;
    }

    // Check whether a path separator appears before any stop-word or new path root.
    let mut word_offset = 0usize;
    let mut words_checked = 0usize;
    for word in slice.split(' ') {
        if word.is_empty() {
            break;
        }
        if words_checked > 0
            && (is_prose_stop_word(word) || starts_new_path_or_url(&slice[word_offset..]))
        {
            break;
        }
        if (allow_backslash && word.contains('\\')) || (allow_slash && word.contains('/')) {
            return true;
        }
        if seen_sep && words_checked < 16 && has_known_file_extension(word) {
            return true;
        }
        words_checked += 1;
        word_offset += word.len() + 1;
        if words_checked >= 16 {
            break;
        }
    }

    false
}

fn scan_path_end(
    input: &str,
    start: usize,
    initial_end: usize,
    allow_backslash: bool,
    allow_slash: bool,
) -> (usize, usize) {
    let bytes = input.as_bytes();
    let open_quote = if start > 0 && matches!(bytes[start - 1], b'"' | b'\'') {
        Some(bytes[start - 1] as char)
    } else {
        None
    };
    let escaped_quote = open_quote.is_some() && start >= 2 && bytes[start - 2] == b'\\';

    let mut end = initial_end;
    let mut sep_count = input[start..initial_end]
        .chars()
        .filter(|&c| (allow_backslash && c == '\\') || (allow_slash && c == '/'))
        .count();
    let mut bracket_depth = 0usize;
    let mut paren_depth = 0usize;

    while end < bytes.len() {
        let ch = input[end..].chars().next().unwrap();
        if let Some(q) = open_quote {
            if matches!(ch, '\n' | '\r' | '\t') {
                break;
            }
            if escaped_quote && ch == '\\' {
                let mut bs = 0usize;
                while end + bs < bytes.len() && bytes[end + bs] == b'\\' {
                    bs += 1;
                }
                if end + bs < bytes.len() && bytes[end + bs] == q as u8 {
                    if bs % 2 == 1 && bs % 4 == 1 {
                        if allow_backslash {
                            sep_count += bs - 1;
                        }
                        end += bs - 1;
                        break;
                    }
                    if bs % 2 == 0 {
                        if allow_backslash {
                            sep_count += bs;
                        }
                        end += bs;
                        break;
                    }
                    if allow_backslash {
                        sep_count += bs;
                    }
                    end += bs + 1;
                    continue;
                }
                if allow_backslash {
                    sep_count += bs;
                }
                end += bs;
                continue;
            }
            if ch == q {
                break;
            }
            if (allow_backslash && ch == '\\') || (allow_slash && ch == '/') {
                sep_count += 1;
            }
            end += ch.len_utf8();
            continue;
        }

        if ch == ' ' {
            let after_space = &input[end + 1..];
            if should_continue_path_across_space(
                after_space,
                allow_backslash,
                allow_slash,
                sep_count > 0,
                bracket_depth,
                paren_depth,
            ) {
                end += 1;
                continue;
            }
            break;
        }

        if ch == '[' {
            bracket_depth += 1;
            end += 1;
            continue;
        }
        if ch == ']' {
            if bracket_depth > 0 {
                bracket_depth -= 1;
                end += 1;
                continue;
            }
            break;
        }
        if ch == '(' {
            paren_depth += 1;
            end += 1;
            continue;
        }
        if ch == ')' {
            if paren_depth > 0 {
                paren_depth -= 1;
                end += 1;
                continue;
            }
            break;
        }

        if is_path_terminator(ch) {
            break;
        }
        if (allow_backslash && ch == '\\') || (allow_slash && ch == '/') {
            sep_count += 1;
        }
        end += ch.len_utf8();
    }

    (end, sep_count)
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
            let (end, _) = scan_path_end(input, i, i + 2, true, false);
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
            let allow_backslash = bytes[i + 2] == b'\\';
            let allow_slash = bytes[i + 2] == b'/';
            let (end, _) = scan_path_end(input, i, i + 3, allow_backslash, allow_slash);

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
                let (end, total_slashes) = scan_path_end(input, i, i + 1, false, true);
                let slash_count = total_slashes.saturating_sub(1);

                let segment = &input[i..end];
                let lower_seg = segment.to_ascii_lowercase();
                if lower_seg.starts_with("/users/") || lower_seg.starts_with("/home/") {
                    out.push_str("<HOME_USER>");
                    i = end;
                    continue;
                }

                // Remaining Unix absolute paths with at least two segments (e.g. /mnt/anime/ep1.mkv, /Volumes/Drive/file)
                // Avoid scrubbing short API paths like `/api/crash-reports`
                if slash_count >= 1
                    && segment.len() > 3
                    && !lower_seg.starts_with("/api/")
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

fn is_ipv6_candidate_char(b: u8) -> bool {
    b.is_ascii_hexdigit() || matches!(b, b':' | b'.')
}

fn looks_like_real_ipv6(addr: &str) -> bool {
    let colon_count = addr.bytes().filter(|&b| b == b':').count();
    if colon_count < 2 {
        return false;
    }
    if addr.parse::<Ipv6Addr>().is_err() {
        return false;
    }
    // Avoid scrubbing bare `::` or Rust/C++ hex-only scoped identifiers like `db::add`.
    let has_digit = addr.bytes().any(|b| b.is_ascii_digit());
    colon_count >= 3 || has_digit
}

fn scrub_ipv6(input: &str) -> String {
    if !input.contains(':') {
        return input.to_string();
    }

    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        let prev_boundary = i == 0
            || (!bytes[i - 1].is_ascii_alphanumeric() && !matches!(bytes[i - 1], b'_' | b':'));
        if prev_boundary && (bytes[i].is_ascii_hexdigit() || bytes[i] == b':') {
            let mut end = i;
            while end < bytes.len() && is_ipv6_candidate_char(bytes[end]) {
                end += 1;
            }
            // Optional RFC 6874 zone identifier like `%en0`
            let mut zone_end = end;
            if zone_end < bytes.len() && bytes[zone_end] == b'%' {
                zone_end += 1;
                while zone_end < bytes.len()
                    && (bytes[zone_end].is_ascii_alphanumeric()
                        || matches!(bytes[zone_end], b'_' | b'-' | b'.'))
                {
                    zone_end += 1;
                }
            }
            let next_boundary = zone_end == bytes.len()
                || (!bytes[zone_end].is_ascii_alphanumeric()
                    && !matches!(bytes[zone_end], b'_' | b':'));
            let core = &input[i..end];
            if next_boundary && looks_like_real_ipv6(core) {
                out.push_str("<IP>");
                i = zone_end;
                continue;
            }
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

fn is_url_scheme_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-')
}

fn is_url_authority_hard_terminator(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '"' | '`' | '<' | '>' | '[' | ']' | '{' | '}' | '|' | '/' | '?' | '#' | '\\'
        )
}

// single-pass linear utf-8-safe url userinfo scrub running before secret/email passes with local @ tracking
fn scrub_url_credentials(input: &str) -> String {
    if !input.contains("://") || !input.contains('@') {
        return input.to_string();
    }

    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut last = 0usize;
    let mut search = 0usize;

    while let Some(rel) = input[search..].find("://") {
        let sep = search + rel;
        let auth_start = sep + 3;
        search = auth_start;

        let scheme_floor = last.max(sep.saturating_sub(32));
        let mut scheme_start = sep;
        while scheme_start > scheme_floor && is_url_scheme_char(bytes[scheme_start - 1]) {
            scheme_start -= 1;
        }
        if scheme_start == sep || !bytes[scheme_start].is_ascii_alphabetic() {
            continue;
        }
        if input[..scheme_start]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_alphanumeric() || c == '_')
        {
            continue;
        }

        let opened_by_single_quote = scheme_start > 0 && bytes[scheme_start - 1] == b'\'';
        let mut auth_end = auth_start;
        let mut paren_depth = 0usize;
        let mut last_at: Option<usize> = None;
        for (off, ch) in input[auth_start..].char_indices() {
            if is_url_authority_hard_terminator(ch) {
                break;
            }
            if opened_by_single_quote && ch == '\'' {
                break;
            }
            if ch == '(' {
                paren_depth += 1;
            } else if ch == ')' {
                if paren_depth == 0 {
                    break;
                }
                paren_depth -= 1;
            } else if ch == '@' {
                last_at = Some(auth_start + off);
            }
            auth_end = auth_start + off + ch.len_utf8();
        }
        search = auth_end;

        let Some(at_abs) = last_at else {
            continue;
        };
        if at_abs == auth_start {
            continue;
        }
        let host_start = at_abs + 1;
        let valid_host_start = bytes
            .get(host_start)
            .is_some_and(|&b| b.is_ascii_alphanumeric() || b == b'[');
        if !valid_host_start {
            continue;
        }

        out.push_str(&input[last..auth_start]);
        out.push_str("<REDACTED_SECRET>");
        last = at_abs;
    }

    if last == 0 {
        return input.to_string();
    }
    out.push_str(&input[last..]);
    out
}

fn match_json_secret_key(rem_lower: &str) -> Option<(usize, bool, bool, u8)> {
    const JSON_SECRET_NAMES: &[&str] = &[
        "authorization",
        "x-amverge-api-key",
        "x-amverge-signature",
        "session_token",
        "sessiontoken",
        "access_token",
        "accesstoken",
        "refresh_token",
        "refreshtoken",
        "signing_secret",
        "signingsecret",
        "client_secret",
        "clientsecret",
        "private_key",
        "privatekey",
        "api_key",
        "apikey",
        "api-key",
        "password",
        "passwd",
        "secret",
        "token",
    ];

    let bytes = rem_lower.as_bytes();
    let (escaped, quote, name_start) = if bytes.len() >= 2
        && bytes[0] == b'\\'
        && matches!(bytes[1], b'"' | b'\'')
    {
        (true, bytes[1], 2usize)
    } else if matches!(bytes.first().copied(), Some(b'"' | b'\'')) {
        (false, bytes[0], 1usize)
    } else {
        return None;
    };

    let after_open = &rem_lower[name_start..];
    for &name in JSON_SECRET_NAMES {
        if after_open.starts_with(name) {
            let mut p = name_start + name.len();
            if escaped {
                if bytes.get(p) != Some(&b'\\') || bytes.get(p + 1) != Some(&quote) {
                    continue;
                }
                p += 2;
            } else {
                if bytes.get(p) != Some(&quote) {
                    continue;
                }
                p += 1;
            }
            while p < bytes.len() && matches!(bytes[p], b' ' | b'\t' | b'\r' | b'\n') {
                p += 1;
            }
            if bytes.get(p) == Some(&b':') {
                return Some((p + 1, name == "authorization", escaped, quote));
            }
        }
    }
    None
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
        "session_token=",
        "sessiontoken=",
        "access_token=",
        "accesstoken=",
        "refresh_token=",
        "refreshtoken=",
        "signing_secret=",
        "api_key=",
        "apikey=",
        "api-key=",
        "token=",
        "secret=",
        "password=",
        "passwd=",
    ];

    const TOKEN_PREFIXES: &[&str] = &["sk-", "ghp_", "gho_", "xoxb-", "xoxp-", "eyJ"];

    while i < bytes.len() {
        let rem_lower = &lower[i..];

        if let Some((key_len, key_is_auth, escaped, key_quote)) = match_json_secret_key(rem_lower) {
            result.push_str(&input[i..i + key_len]);
            i += key_len;
            while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\r' | b'\n') {
                result.push(bytes[i] as char);
                i += 1;
            }
            if escaped {
                if i + 1 < bytes.len() && bytes[i] == b'\\' && bytes[i + 1] == key_quote {
                    result.push('\\');
                    result.push(key_quote as char);
                    i += 2;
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
                    let mut val_end = i;
                    let mut close_end = i;
                    while i < bytes.len() {
                        if matches!(bytes[i], b'\n' | b'\r') || bytes[i] == key_quote {
                            val_end = i;
                            close_end = i;
                            break;
                        }
                        if bytes[i] == b'\\' {
                            let mut bs = 0usize;
                            while i + bs < bytes.len() && bytes[i + bs] == b'\\' {
                                bs += 1;
                            }
                            if i + bs < bytes.len() && bytes[i + bs] == key_quote {
                                if bs % 2 == 1 {
                                    if bs % 4 == 1 {
                                        val_end = i + bs - 1;
                                        close_end = i + bs + 1;
                                        break;
                                    }
                                    i += bs + 1;
                                    val_end = i;
                                    close_end = i;
                                    continue;
                                }
                                val_end = i + bs;
                                close_end = val_end;
                                break;
                            }
                            if bs % 2 == 1
                                && i + bs < bytes.len()
                                && !matches!(bytes[i + bs], b'\n' | b'\r')
                            {
                                let next_ch = input[i + bs..].chars().next().unwrap();
                                i += bs + next_ch.len_utf8();
                            } else {
                                i += bs;
                            }
                            val_end = i;
                            close_end = i;
                            continue;
                        }
                        let ch = input[i..].chars().next().unwrap();
                        i += ch.len_utf8();
                        val_end = i;
                        close_end = i;
                    }
                    if val_end > val_start {
                        result.push_str("<REDACTED_SECRET>");
                    }
                    if close_end > val_end {
                        result.push_str(&input[val_end..close_end]);
                    }
                    i = close_end;
                }
            } else if i < bytes.len() && matches!(bytes[i], b'"' | b'\'') {
                let val_quote = bytes[i];
                result.push(val_quote as char);
                i += 1;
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
                while i < bytes.len() && !matches!(bytes[i], b'\n' | b'\r') {
                    if bytes[i] == b'\\' {
                        if i + 1 < bytes.len() && !matches!(bytes[i + 1], b'\n' | b'\r') {
                            let next_ch = input[i + 1..].chars().next().unwrap();
                            i += 1 + next_ch.len_utf8();
                            continue;
                        }
                        i += 1;
                        break;
                    }
                    if bytes[i] == val_quote {
                        break;
                    }
                    let ch = input[i..].chars().next().unwrap();
                    i += ch.len_utf8();
                }
                if i > val_start {
                    result.push_str("<REDACTED_SECRET>");
                }
                if i < bytes.len() && bytes[i] == val_quote {
                    result.push(val_quote as char);
                    i += 1;
                }
            }
            continue;
        }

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
            if input[i..].starts_with("[REDACTED_SECRET]") {
                i += "[REDACTED_SECRET]".len();
            } else if input[i..].starts_with("<REDACTED_SECRET>") {
                i += "<REDACTED_SECRET>".len();
            } else {
                while i < bytes.len() {
                    let ch = input[i..].chars().next().unwrap();
                    if !is_secret_value_char(ch) {
                        break;
                    }
                    i += ch.len_utf8();
                }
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
    if needle.chars().count() < 3 {
        return input.to_string();
    }
    if needle.is_ascii() {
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
        return out;
    }

    let needle_folded: Vec<char> = needle.chars().flat_map(char::to_lowercase).collect();
    if needle_folded.is_empty() {
        return input.to_string();
    }
    // Map each lowercased char back to its original UTF-8 byte span in `input` so
    // length-changing Unicode casefolds (e.g. `İ` -> `i\u{307}`) never misalign slices.
    let mut folded_chars: Vec<(char, usize, usize)> = Vec::with_capacity(input.len());
    for (byte_idx, ch) in input.char_indices() {
        let byte_end = byte_idx + ch.len_utf8();
        for lower_ch in ch.to_lowercase() {
            folded_chars.push((lower_ch, byte_idx, byte_end));
        }
    }
    if folded_chars.len() < needle_folded.len() {
        return input.to_string();
    }

    let mut out = String::with_capacity(input.len());
    let mut last_byte = 0usize;
    let mut pos = 0usize;
    while pos + needle_folded.len() <= folded_chars.len() {
        let matches = folded_chars[pos..pos + needle_folded.len()]
            .iter()
            .zip(needle_folded.iter())
            .all(|((fc, _, _), nc)| fc == nc);
        if matches {
            let match_start = folded_chars[pos].1;
            let match_end = folded_chars[pos + needle_folded.len() - 1].2;
            if match_start >= last_byte {
                out.push_str(&input[last_byte..match_start]);
                out.push_str(replacement);
                last_byte = match_end;
                pos += needle_folded.len();
                continue;
            }
        }
        pos += 1;
    }
    if last_byte == 0 {
        return input.to_string();
    }
    out.push_str(&input[last_byte..]);
    out
}

fn scrub_env_identities(input: &str) -> String {
    let mut out = input.to_string();
    for var in ["USER", "USERNAME", "COMPUTERNAME", "HOSTNAME"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if trimmed.chars().count() >= 3 {
                out = replace_case_insensitive(&out, trimmed, "<USER>");
            }
        }
    }
    out
}

/// Scrubs PII, local filesystem paths, usernames, emails, IPv4/IPv6 addresses,
/// and bearer/API secrets from crash report text and logs.
pub fn sanitize_text(input: &str) -> String {
    let s = scrub_url_credentials(input);
    let s = scrub_secrets(&s);
    let s = scrub_file_uris(&s);
    let s = scrub_windows_paths(&s);
    let s = scrub_unix_paths(&s);
    let s = scrub_emails(&s);
    let s = scrub_ipv4(&s);
    let s = scrub_ipv6(&s);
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

    #[test]
    fn scrubs_paths_containing_spaces_without_eating_surrounding_prose() {
        let win = r#"Failed to open C:\Users\John Doe\My Videos\Episode 01.mkv during export"#;
        assert_eq!(sanitize_text(win), "Failed to open <WIN_USER> during export");

        let mac = "Error reading /Users/jane/Library/Application Support/AMVerge/My Clips/ep 01.mp4 at frame 12";
        assert_eq!(sanitize_text(mac), "Error reading <HOME_USER> at frame 12");

        let quoted = r#"Open "/users/Jane Doe/My Folder/clip name" failed"#;
        assert_eq!(sanitize_text(quoted), r#"Open "<HOME_USER>" failed"#);

        let unc = r#"Read \\File Server\Anime Archive\Show Ep 01.mkv failed"#;
        assert_eq!(sanitize_text(unc), "Read <UNC_PATH> failed");
    }

    #[test]
    fn scrubs_json_secrets_and_ipv6_without_breaking_rust_paths_or_timestamps() {
        let json = r#"{"token": "tok_secret_123", "apiKey": "key_456", "password": "pw!", "authorization": "Bearer abc999"}"#;
        let out = sanitize_text(json);
        assert!(!out.contains("tok_secret_123"));
        assert!(!out.contains("key_456"));
        assert!(!out.contains("pw!"));
        assert!(!out.contains("abc999"));
        assert!(out.contains(r#""token": "<REDACTED_SECRET>""#));
        assert!(out.contains(r#""authorization": "Bearer <REDACTED_SECRET>""#));

        let net = "Connect [2001:db8::1]:443 or fe80::1%en0 at 12:34:56 in std::io::Error and db::add";
        let net_out = sanitize_text(net);
        assert_eq!(
            net_out,
            "Connect [<IP>]:443 or <IP> at 12:34:56 in std::io::Error and db::add"
        );
    }

    #[test]
    fn scrubs_non_ascii_env_identities_safely() {
        assert_eq!(
            replace_case_insensitive("Crash for Müller and MÜLLER", "Müller", "<USER>"),
            "Crash for <USER> and <USER>"
        );
        assert_eq!(
            replace_case_insensitive("User 山田太郎 failed", "山田太郎", "<USER>"),
            "User <USER> failed"
        );
        assert_eq!(
            replace_case_insensitive("Host İSTANBUL down", "istanbul", "<USER>"),
            "Host İSTANBUL down"
        );
    }

    #[test]
    fn scrubs_url_credentials_with_subdelims_long_userinfo_and_preserves_host_and_at_paths() {
        let long_pw = "x".repeat(520);
        let long_pct = "%2A".repeat(180);
        let long_url = format!(
            "long=https://synthuser:{long_pw}@localhost:8123/api longpct=git+https://synthuser:{long_pct}@host.invalid/index"
        );
        assert_eq!(
            sanitize_text(&long_url),
            "long=https://<REDACTED_SECRET>@localhost:8123/api longpct=git+https://<REDACTED_SECRET>@host.invalid/index"
        );

        let input = concat!(
            "local=http://synthuser:synthpass123@localhost:3128/api/bug-reports ",
            "ip=https://synthuser:synthpass123@192.0.2.50:8080/simple/torch/ ",
            "v6=socks5://synthuser:synthpass123@[2001:db8::1]:1080 ",
            "nopass=https://synth_pat_999999@proxy.example.com/index/ ",
            "pct=https://synth%20user:p%40ss%21word@proxy.example.com:8080/api ",
            "atpw=https://synthuser:p@ssword@proxy.example.com:8443/upload ",
            "sub=https://who:p;a(x),can't=1@localhost:8001/api ",
            "tokparam=https://synthuser:token=xyz@localhost/path ",
            "utf8=épisode https://müller:ab,c;päss@proxy.example.com:443/β ",
            "tok=git+https://synthuser:ghp_synthToken1234567890@proxy.example.com/org/repo.git ",
            "pre=https://[REDACTED_SECRET]@proxy.example.com:8080/ok ",
            "path=https://cdn.amverge.app/users/@editor/avatar.png ",
            "query=https://example.invalid/path?tag=@desk ",
            "frag=https://api.amverge.app/docs#section@v2 ",
            "paren=(http://localhost:1420),synth@example.com"
        );
        let out = sanitize_text(input);
        assert_eq!(
            out,
            concat!(
                "local=http://<REDACTED_SECRET>@localhost:3128/api/bug-reports ",
                "ip=https://<REDACTED_SECRET>@<IP>:8080/simple/torch/ ",
                "v6=socks5://<REDACTED_SECRET>@[<IP>]:1080 ",
                "nopass=https://<REDACTED_SECRET>@proxy.example.com/index/ ",
                "pct=https://<REDACTED_SECRET>@proxy.example.com:8080/api ",
                "atpw=https://<REDACTED_SECRET>@proxy.example.com:8443/upload ",
                "sub=https://<REDACTED_SECRET>@localhost:8001/api ",
                "tokparam=https://<REDACTED_SECRET>@localhost/path ",
                "utf8=épisode https://<REDACTED_SECRET>@proxy.example.com:443/β ",
                "tok=git+https://<REDACTED_SECRET>@proxy.example.com/org/repo.git ",
                "pre=https://[REDACTED_SECRET]@proxy.example.com:8080/ok ",
                "path=https://cdn.amverge.app/users/@editor/avatar.png ",
                "query=https://example.invalid/path?tag=@desk ",
                "frag=https://api.amverge.app/docs#section@v2 ",
                "paren=(http://localhost:1420),<EMAIL>"
            )
        );
        assert_eq!(sanitize_text(&out), out);
    }

    #[test]
    fn scrubs_nested_json_spacing_escaped_quotes_long_paths_and_brackets() {
        let nested = r#"{"line":"{\"password\":\"SYNTH_VAL\",\"note\":\"sample\"}"}"#;
        assert_eq!(
            sanitize_text(nested),
            r#"{"line":"{\"password\":\"<REDACTED_SECRET>\",\"note\":\"sample\"}"}"#
        );

        let unclosed_nested = format!("{}{}\nNote: ok", r#"{"line":"{\"token\":\""#, "a".repeat(2048));
        assert_eq!(
            sanitize_text(&unclosed_nested),
            format!("{}{}\nNote: ok", r#"{"line":"{\"token\":\""#, "<REDACTED_SECRET>")
        );

        let multiline = "{\"password\":\n  \"SYNTH_VAL\", \"ok\": 1}";
        assert_eq!(
            sanitize_text(multiline),
            "{\"password\":\n  \"<REDACTED_SECRET>\", \"ok\": 1}"
        );

        let unicode_prefix = "İ {\"token\":\"SYNTH_VAL\"}";
        assert_eq!(
            sanitize_text(unicode_prefix),
            "İ {\"token\":\"<REDACTED_SECRET>\"}"
        );

        let esc_quote = r#"{"token":"test\"SYNTH_VAL","note":"sample"}"#;
        assert_eq!(
            sanitize_text(esc_quote),
            r#"{"token":"<REDACTED_SECRET>","note":"sample"}"#
        );

        let long_unix = "failed /Users/anon/temp/this one very long folder SYNTH_VAL.mkv\nNote: ok";
        assert_eq!(sanitize_text(long_unix), "failed <HOME_USER>\nNote: ok");

        let long_win = "C:\\Video\\this one very long folder SYNTH_VAL.mkv\nNote: ok";
        assert_eq!(sanitize_text(long_win), "<PATH>\nNote: ok");

        let long_file = "file:///home/user/this one very long folder SYNTH_VAL.mkv\nNote: ok";
        assert_eq!(sanitize_text(long_file), "<HOME_USER>\nNote: ok");

        let win_comma = r#"failed on "C:\Temp\first, SYNTH_VAL.mp4" during export"#;
        assert_eq!(sanitize_text(win_comma), r#"failed on "<PATH>" during export"#);

        let quoted_brackets = r#""/Users/fake/[01] SYNTH_VAL.mkv" (exit 1)"#;
        assert_eq!(sanitize_text(quoted_brackets), r#""<HOME_USER>" (exit 1)"#);

        let unquoted_brackets = "Failed to open /Users/fake/[01] SYNTH_VAL.mkv during export";
        assert_eq!(sanitize_text(unquoted_brackets), "Failed to open <HOME_USER> during export");

        let outer_brackets = "media=[/media/usb/[01] clip.mp4]";
        assert_eq!(sanitize_text(outer_brackets), "media=[<MEDIA_PATH>]");

        let pre_redacted_kv = "api?token=[REDACTED_SECRET] [token=[REDACTED_SECRET]]";
        assert_eq!(
            sanitize_text(pre_redacted_kv),
            "api?token=<REDACTED_SECRET> [token=<REDACTED_SECRET>]"
        );
    }
}
