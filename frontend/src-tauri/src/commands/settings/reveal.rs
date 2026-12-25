use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn percent_decode_uri_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(decoded) = u8::from_str_radix(hex, 16) {
                    out.push(decoded);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn clean_input_path(file_path: &str) -> String {
    let trimmed = file_path.trim().trim_matches('"').trim();
    let without_uri = if let Some(rest) = trimmed.strip_prefix("file://localhost/") {
        format!("/{}", percent_decode_uri_path(rest))
    } else if let Some(rest) = trimmed.strip_prefix("file:///") {
        format!("/{}", percent_decode_uri_path(rest))
    } else if let Some(rest) = trimmed.strip_prefix("file://") {
        let decoded = percent_decode_uri_path(rest);
        if cfg!(windows) {
            return format!(r"\\{}", decoded.replace('/', "\\"));
        }
        return format!("//{decoded}");
    } else {
        return trimmed.to_string();
    };

    // File URIs for Windows drive letters carry a leading slash (e.g. "/C:/video.mkv").
    let bytes = without_uri.as_bytes();
    if bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        without_uri[1..].to_string()
    } else {
        without_uri
    }
}

fn resolve_existing_path(file_path: &str) -> Result<(PathBuf, bool), String> {
    let clean = clean_input_path(file_path);
    if clean.is_empty() {
        return Err("Cannot reveal an empty path".to_string());
    }

    let raw_path = PathBuf::from(&clean);
    if !raw_path.exists() {
        return Err(format!("Target file or directory does not exist on disk: {clean}"));
    }

    let is_raw_dir = raw_path.is_dir();
    let canonical = fs::canonicalize(&raw_path).unwrap_or(raw_path);
    let is_dir = is_raw_dir || canonical.is_dir();
    Ok((canonical, is_dir))
}

#[cfg(any(target_os = "windows", test))]
fn format_windows_path(path: &Path) -> String {
    let lossy = path.to_string_lossy();
    let stripped = if let Some(rest) = lossy.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = lossy.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        lossy.into_owned()
    };
    stripped.replace('/', "\\")
}

#[cfg(any(all(unix, not(target_os = "macos")), test))]
fn path_to_file_uri(path: &Path) -> String {
    use std::fmt::Write;
    let path_str = path.to_string_lossy();
    let mut uri = String::from("file://");
    for &byte in path_str.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/') {
            uri.push(byte as char);
        } else {
            let _ = write!(uri, "%{byte:02X}");
        }
    }
    uri
}

#[cfg(target_os = "windows")]
fn reveal_platform(path: &Path, is_dir: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let path_string = format_windows_path(path);
    let mut cmd = Command::new("explorer");
    if is_dir {
        // Command::arg handles spaces and trailing backslashes (e.g. drive roots like G:\).
        cmd.arg(&path_string);
    } else {
        // raw_arg: arg() would quote "/select,...", which explorer.exe can't parse.
        cmd.raw_arg(format!("/select,\"{path_string}\""));
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn reveal_platform(path: &Path, is_dir: bool) -> Result<(), String> {
    let mut cmd = Command::new("open");
    if !is_dir {
        cmd.arg("-R");
    }
    let status = cmd
        .arg("--")
        .arg(path)
        .status()
        .map_err(|e| format!("Failed to open Finder: {e}"))?;
    if !status.success() {
        return Err(format!("Finder exited with status {status}"));
    }
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn spawn_xdg_open_detached(target: &Path) -> Result<(), String> {
    let mut child = Command::new("xdg-open")
        .arg(target)
        .spawn()
        .map_err(|e| format!("Failed to open file manager: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn reveal_platform(path: &Path, is_dir: bool) -> Result<(), String> {
    if is_dir {
        return spawn_xdg_open_detached(path);
    }

    let uri = path_to_file_uri(path);
    let dbus_ok = Command::new("dbus-send")
        .args([
            "--session",
            "--dest=org.freedesktop.FileManager1",
            "--type=method_call",
            "--print-reply",
            "--reply-timeout=1500",
            "/org/freedesktop/FileManager1",
            "org.freedesktop.FileManager1.ShowItems",
            &format!("array:string:{uri}"),
            "string:",
        ])
        .output()
        .is_ok_and(|out| out.status.success());

    if dbus_ok {
        return Ok(());
    }

    let parent = path.parent().unwrap_or(path);
    spawn_xdg_open_detached(parent)
}

#[cfg(not(any(target_os = "windows", unix)))]
fn reveal_platform(path: &Path, is_dir: bool) -> Result<(), String> {
    let target = if is_dir { path } else { path.parent().unwrap_or(path) };
    Command::new("xdg-open")
        .arg(target)
        .spawn()
        .map_err(|e| format!("Failed to open file manager: {e}"))?;
    Ok(())
}

fn reveal_in_file_manager_sync(file_path: &str) -> Result<(), String> {
    let (path, is_dir) = resolve_existing_path(file_path)?;
    reveal_platform(&path, is_dir)
}

#[tauri::command]
pub async fn reveal_in_file_manager(file_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || reveal_in_file_manager_sync(&file_path))
        .await
        .map_err(|e| format!("Reveal task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_input_path_strips_quotes_whitespace_and_file_uris() {
        assert_eq!(clean_input_path("  \"C:\\Videos\\test.mkv\"  "), "C:\\Videos\\test.mkv");
        assert_eq!(clean_input_path("file:///C:/Videos/test.mkv"), "C:/Videos/test.mkv");
        assert_eq!(clean_input_path("file://localhost/D:/clips/ep01.mp4"), "D:/clips/ep01.mp4");
        assert_eq!(clean_input_path("file:///home/user/videos/test.mkv"), "/home/user/videos/test.mkv");
    }

    #[test]
    fn format_windows_path_strips_extended_prefixes_and_normalizes_slashes() {
        assert_eq!(
            format_windows_path(Path::new(r"\\?\C:\Users\mark\test.scoutdb")),
            r"C:\Users\mark\test.scoutdb"
        );
        assert_eq!(
            format_windows_path(Path::new(r"\\?\UNC\nas\media\clip.mp4")),
            r"\\nas\media\clip.mp4"
        );
        assert_eq!(
            format_windows_path(Path::new("G:/AI/episodes/ep01.mkv")),
            r"G:\AI\episodes\ep01.mkv"
        );
    }

    #[test]
    fn path_to_file_uri_encodes_spaces_brackets_and_unicode() {
        assert_eq!(
            path_to_file_uri(Path::new("/home/mark/[VCB-Studio] Episode 01 (★).mkv")),
            "file:///home/mark/%5BVCB-Studio%5D%20Episode%2001%20%28%E2%98%85%29.mkv"
        );
    }

    #[test]
    fn clean_input_path_decodes_percent_escapes_and_handles_unc_uris() {
        assert_eq!(
            clean_input_path("file:///Users/fir4s/My%20Videos/%5BSub%5D%20Ep+01%20(%E2%98%85).mkv"),
            "/Users/fir4s/My Videos/[Sub] Ep+01 (★).mkv"
        );
        assert_eq!(
            clean_input_path("file:///C%3A/My%20Clips/100%25.mp4"),
            "C:/My Clips/100%.mp4"
        );
        let unc = clean_input_path("file://nas/media/My%20Clip.mp4");
        if cfg!(windows) {
            assert_eq!(unc, r"\\nas\media\My Clip.mp4");
        } else {
            assert_eq!(unc, "//nas/media/My Clip.mp4");
        }
    }

    #[test]
    fn resolve_existing_path_rejects_missing_or_empty_paths() {
        assert!(resolve_existing_path("   ").is_err());
        assert!(resolve_existing_path("Z:/__amverge_nonexistent_path_test__/missing.mkv").is_err());
    }
}
