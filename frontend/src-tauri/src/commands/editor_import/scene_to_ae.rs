//! Place the source at the composition playhead without rendering an intermediate clip.
#[cfg(any(target_os = "windows", target_os = "macos", test))]
fn scene_script(video_path: &str, start_sec: f64, end_sec: f64) -> Result<String, String> {
    if !start_sec.is_finite() || !end_sec.is_finite() || start_sec < 0.0 || end_sec <= start_sec {
        return Err("Invalid scene range.".into());
    }
    let job = serde_json::json!({
        "path": video_path,
        "start": start_sec,
        "end": end_sec
    });
    let args = job
        .to_string()
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    Ok(format!(
        "\u{feff}{}({args});",
        include_str!("scene_to_ae.jsx").trim_end()
    ))
}

#[cfg(any(target_os = "macos", test))]
fn macos_applescript(app_path: &std::path::Path) -> Result<String, String> {
    let app_str = app_path
        .to_str()
        .ok_or_else(|| "After Effects path is not valid UTF-8.".to_string())?;
    if app_str.is_empty()
        || app_str.contains('\0')
        || app_str.contains('\r')
        || app_str.contains('\n')
    {
        return Err("After Effects path contains invalid characters.".into());
    }
    let escaped = app_str.replace('\\', "\\\\").replace('"', "\\\"");
    Ok(format!(
        "on run argv\n\
         \tset scriptFile to POSIX file (item 1 of argv)\n\
         \ttell application \"{escaped}\" to DoScriptFile scriptFile\n\
         end run"
    ))
}

#[cfg(any(target_os = "macos", test))]
fn format_macos_osascript_error(stderr: &str, stdout: &str) -> String {
    let details = if !stderr.trim().is_empty() {
        stderr.trim()
    } else if !stdout.trim().is_empty() {
        stdout.trim()
    } else {
        "Unknown After Effects AppleScript error."
    };
    if details.contains("-1743") {
        format!(
            "Failed to send scene to After Effects: {details} \
             Allow AMVerge to control After Effects in System Settings > Privacy & Security > Automation."
        )
    } else {
        format!("Failed to send scene to After Effects: {details}")
    }
}

#[tauri::command]
pub async fn send_scene_to_after_effects(
    video_path: String,
    start_sec: f64,
    end_sec: f64,
) -> Result<(), String> {
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (video_path, start_sec, end_sec);
        Err("Sending a scene to After Effects requires Windows or macOS.".into())
    }
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        use super::{resolve_afterfx_executable, script_runtime_dir};
        use std::{io::Write, path::Path};

        let source = Path::new(&video_path);
        if !source.is_absolute() || !source.is_file() {
            return Err("The source video could not be found.".into());
        }
        let script = scene_script(&video_path, start_sec, end_sec)?;
        let app = resolve_afterfx_executable().ok_or("After Effects was not found.")?;
        let dir = script_runtime_dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut file = tempfile::Builder::new()
            .prefix("amverge_scene_")
            .suffix(".jsx")
            .tempfile_in(dir)
            .map_err(|e| e.to_string())?;
        file.write_all(script.as_bytes())
            .map_err(|e| e.to_string())?;
        let path = file.into_temp_path();

        #[cfg(target_os = "windows")]
        {
            use super::apply_no_window;

            let mut cmd = std::process::Command::new(app);
            apply_no_window(&mut cmd);
            let mut child = tokio::process::Command::from(cmd)
                .arg("-r")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to launch After Effects: {e}"))?;
            // AfterFX can forward -r to an existing instance and exit before it reads the file.
            tauri::async_runtime::spawn(async move {
                let _ = child.wait().await;
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                drop(path);
            });
            Ok(())
        }

        #[cfg(target_os = "macos")]
        {
            let applescript = macos_applescript(&app)?;
            let script_path = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
            let output = tokio::process::Command::new("/usr/bin/osascript")
                .arg("-e")
                .arg(&applescript)
                .arg("--")
                .arg(&script_path)
                .output()
                .await
                .map_err(|e| format!("Failed to launch After Effects: {e}"))?;
            drop(path);
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                let stdout = String::from_utf8_lossy(&output.stdout);
                return Err(format_macos_osascript_error(&stderr, &stdout));
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::editor_import::executables::{
        adobe_version_sort_key, find_latest_macos_afterfx_in, normalize_macos_afterfx_override,
    };
    use std::fs;
    use std::path::Path;

    #[test]
    fn rejects_invalid_scene_ranges() {
        for (start, end) in [
            (-1., 1.),
            (1., 1.),
            (2., 1.),
            (0., f64::NAN),
            (0., f64::INFINITY),
        ] {
            assert!(scene_script("source.mkv", start, end).is_err());
        }
    }

    #[test]
    fn preserves_unicode_and_fractional_seconds_as_data() {
        for file in [
            "D:\\映像\\clip's\u{2028}scene.mkv",
            "/Users/editor/映像/100% clip's\u{2029}scene.mkv",
        ] {
            let script = scene_script(file, 8102.219, 8107.683).unwrap();
            assert!(!script.contains('\u{2028}'));
            assert!(!script.contains('\u{2029}'));
            assert!(script.contains("job.path.replace(/%/g, \"%25\")"));
            let args = script
                .lines()
                .last()
                .unwrap()
                .strip_prefix("})(")
                .unwrap()
                .strip_suffix(");")
                .unwrap();
            let job: serde_json::Value = serde_json::from_str(args).unwrap();
            assert_eq!(job["path"], file);
            assert_eq!(job["start"], 8102.219);
            assert_eq!(job["end"], 8107.683);
        }
    }

    #[test]
    fn sorts_adobe_versions_numerically_with_stable_over_beta() {
        assert!(
            adobe_version_sort_key("Adobe After Effects 2026.app")
                > adobe_version_sort_key("Adobe After Effects CC 2019.app")
        );
        assert!(
            adobe_version_sort_key("Adobe After Effects 2027")
                > adobe_version_sort_key("Adobe After Effects 2026")
        );
        assert!(
            adobe_version_sort_key("Adobe After Effects CC 2015.3")
                > adobe_version_sort_key("Adobe After Effects CC 2015")
        );
        assert!(
            adobe_version_sort_key("Adobe After Effects 2027.app")
                > adobe_version_sort_key("Adobe After Effects 2027 (Beta).app")
        );
    }

    #[test]
    fn discovers_newest_macos_afterfx_and_skips_render_engine() {
        let root1 = tempfile::tempdir().unwrap();
        let root2 = tempfile::tempdir().unwrap();

        fs::create_dir_all(
            root1
                .path()
                .join("Adobe After Effects CC 2019/Adobe After Effects CC 2019.app"),
        )
        .unwrap();
        fs::create_dir_all(
            root1
                .path()
                .join("Adobe After Effects 2026/Adobe After Effects 2026.app"),
        )
        .unwrap();
        fs::create_dir_all(
            root1
                .path()
                .join("Adobe After Effects 2027/Adobe After Effects Render Engine 2027.app"),
        )
        .unwrap();
        let newest = root2
            .path()
            .join("Adobe After Effects 2027/Adobe After Effects 2027.app");
        fs::create_dir_all(&newest).unwrap();

        let found =
            find_latest_macos_afterfx_in(&[root1.path().to_path_buf(), root2.path().to_path_buf()]);
        assert_eq!(found.as_deref(), Some(newest.as_path()));
    }

    #[test]
    fn normalizes_macos_afterfx_override_paths() {
        let dir = tempfile::tempdir().unwrap();
        let version_dir = dir.path().join("Adobe After Effects 2027");
        let bundle = version_dir.join("Adobe After Effects 2027.app");
        let binary = bundle.join("Contents/MacOS/After Effects");
        fs::create_dir_all(binary.parent().unwrap()).unwrap();
        fs::write(&binary, b"").unwrap();
        fs::create_dir_all(version_dir.join("Adobe After Effects Render Engine 2027.app")).unwrap();

        assert_eq!(
            normalize_macos_afterfx_override(&bundle).as_deref(),
            Some(bundle.as_path())
        );
        assert_eq!(
            normalize_macos_afterfx_override(&binary).as_deref(),
            Some(bundle.as_path())
        );
        assert_eq!(
            normalize_macos_afterfx_override(&version_dir).as_deref(),
            Some(bundle.as_path())
        );
        assert_eq!(normalize_macos_afterfx_override(Path::new("")), None);
    }

    #[test]
    fn builds_safe_applescript_and_formats_tcc_errors() {
        let script = macos_applescript(Path::new(
            "/Applications/Adobe After Effects 2027/Adobe After Effects 2027.app",
        ))
        .unwrap();
        assert!(script.contains("DoScriptFile scriptFile"));
        assert!(script.contains("POSIX file (item 1 of argv)"));
        assert!(macos_applescript(Path::new("/Bad\nPath.app")).is_err());

        let escaped = macos_applescript(Path::new("/Apps/AE \"2027\"\\Test.app")).unwrap();
        assert!(escaped.contains("tell application \"/Apps/AE \\\"2027\\\"\\\\Test.app\""));

        let tcc = format_macos_osascript_error(
            "execution error: Not authorized to send Apple events. (-1743)",
            "",
        );
        assert!(tcc.contains("Automation"));
    }
}
