//! Place the source at the composition playhead without rendering an intermediate clip.
#[cfg(any(windows, test))]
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

#[tauri::command]
pub async fn send_scene_to_after_effects(
    video_path: String,
    start_sec: f64,
    end_sec: f64,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (video_path, start_sec, end_sec);
        Err("Sending a scene to After Effects requires Windows.".into())
    }
    #[cfg(windows)]
    {
        use super::{apply_no_window, resolve_afterfx_executable, script_runtime_dir};
        use std::{io::Write, path::Path};

        let source = Path::new(&video_path);
        if !source.is_absolute() || !source.is_file() {
            return Err("The source video could not be found.".into());
        }
        let script = scene_script(&video_path, start_sec, end_sec)?;
        let exe = resolve_afterfx_executable().ok_or("After Effects was not found.")?;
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
        let mut cmd = std::process::Command::new(exe);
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
}

#[cfg(test)]
mod tests {
    use super::*;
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
        let file = "D:\\映像\\clip's\u{2028}scene.mkv";
        let script = scene_script(file, 8102.219, 8107.683).unwrap();
        assert!(!script.contains('\u{2028}'));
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
