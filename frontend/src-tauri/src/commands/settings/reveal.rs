#[cfg(target_os = "windows")]
use std::fs;
use std::path::PathBuf;
use std::process::Command;

#[cfg(target_os = "windows")]
#[tauri::command]
pub fn reveal_in_file_manager(file_path: String) -> Result<(), String> {
    let clean = file_path.trim().trim_matches('"');
    let raw_path = PathBuf::from(clean);
    if !raw_path.exists() {
        return Err(format!("Target file or directory does not exist on disk: {clean}"));
    }

    let path = fs::canonicalize(&raw_path).unwrap_or(raw_path.clone());
    // strip windows extended-length path prefix "\\?\" as explorer.exe does not recognize it
    let lossy = path.to_string_lossy();
    let path_string = match lossy.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => lossy.trim_start_matches(r"\\?\").to_string(),
    }
    .replace('/', "\\");

    let is_dir = raw_path.is_dir() || path.is_dir();

    // raw_arg: arg() would quote "/select,...", which explorer can't parse
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new("explorer");
    if is_dir {
        cmd.raw_arg(format!("\"{path_string}\""));
    } else {
        cmd.raw_arg(format!("/select,\"{path_string}\""));
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to open Explorer: {e}"))?;

    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn reveal_in_file_manager(file_path: String) -> Result<(), String> {
    let raw = PathBuf::from(file_path.trim());
    let target = if raw.is_dir() {
        raw
    } else {
        raw.parent()
            .map(|p| p.to_path_buf())
            .unwrap_or(raw)
    };

    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    Command::new(opener)
        .arg(target)
        .spawn()
        .map_err(|e| format!("Failed to open file manager: {e}"))?;

    Ok(())
}

