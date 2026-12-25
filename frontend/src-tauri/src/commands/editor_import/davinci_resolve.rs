use super::*;

// the resolve bridge lives in its own python file, readable and patchable on its own
const IMPORT_SCRIPT_TEMPLATE: &str = include_str!("resolve_import.py");
const RESULT_PREFIX: &str = "AMVERGE_RESULT:";

#[derive(serde::Serialize)]
pub struct DavinciDetection {
    pub installed: bool,
    pub path: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DavinciClipSpec {
    pub path: String,
    #[serde(default)]
    pub start_sec: Option<f64>,
    #[serde(default)]
    pub end_sec: Option<f64>,
    #[serde(default)]
    pub fallback_path: Option<String>,
    #[serde(default)]
    pub fallback_start_sec: Option<f64>,
    #[serde(default)]
    pub fallback_end_sec: Option<f64>,
    #[serde(default)]
    pub fallback_clips: Option<Vec<DavinciClipSpec>>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ResolvedDavinciClip {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_sec: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DavinciTimelineAddResult {
    pub placed_count: usize,
    pub requested_count: usize,
    pub timeline_name: String,
    pub timeline_created: bool,
    pub compound_created: bool,
    pub compound_name: Option<String>,
    pub warning: Option<String>,
    pub message: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ResolveScriptConfig<'a> {
    clips: &'a [ResolvedDavinciClip],
    append_to_timeline: bool,
    compound_clip: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    compound_clip_name: Option<&'a str>,
}

struct TempScriptGuard(PathBuf);

impl Drop for TempScriptGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// whether resolve is installed
#[tauri::command]
pub fn detect_davinci_resolve() -> DavinciDetection {
    match davinci_install_path() {
        Some(path) => DavinciDetection {
            installed: true,
            path: Some(path.to_string_lossy().to_string()),
        },
        None => DavinciDetection {
            installed: false,
            path: None,
        },
    }
}

/// sends exported clips to resolve's media pool and appends them to the timeline
#[tauri::command]
pub async fn import_clips_to_davinci(
    app: AppHandle,
    abort_state: State<'_, EditorImportAbortState>,
    clip_paths: Vec<String>,
) -> Result<String, String> {
    abort_state.abort_requested.store(false, Ordering::SeqCst);
    let normalized = normalize_editor_media_paths(clip_paths)?;

    import_clips_into_timeline(&app, &normalized, &abort_state.abort_requested).await
}

/// places original source clips directly on the open resolve timeline with in/out points (no export)
#[tauri::command]
pub async fn add_clips_to_davinci_timeline(
    app: AppHandle,
    abort_state: State<'_, EditorImportAbortState>,
    clips: Vec<DavinciClipSpec>,
    as_compound_clip: Option<bool>,
    compound_clip_name: Option<String>,
) -> Result<DavinciTimelineAddResult, String> {
    abort_state.abort_requested.store(false, Ordering::SeqCst);
    let resolved = resolve_davinci_clip_specs(clips)?;
    let requested = resolved.len();
    let compound = as_compound_clip.unwrap_or(false);
    let trimmed_name = compound_clip_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let raw_output = run_davinci_script(
        &app,
        &resolved,
        &abort_state.abort_requested,
        true,
        compound,
        trimmed_name,
        false,
    )
    .await?;

    Ok(parse_davinci_stdout(&raw_output, requested))
}

fn is_remote_url(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn validate_optional_range(
    start_sec: Option<f64>,
    end_sec: Option<f64>,
) -> Result<(Option<f64>, Option<f64>), String> {
    if let Some(s) = start_sec {
        if !s.is_finite() || s < 0.0 {
            return Err("Invalid clip start timestamp for DaVinci Resolve.".to_string());
        }
    }
    if let Some(e) = end_sec {
        if !e.is_finite() || e <= 0.0 {
            return Err("Invalid clip end timestamp for DaVinci Resolve.".to_string());
        }
    }
    if let (Some(s), Some(e)) = (start_sec, end_sec) {
        if e <= s {
            return Err("Clip end timestamp must be after start timestamp.".to_string());
        }
    }
    Ok((start_sec, end_sec))
}

pub(super) fn resolve_davinci_clip_specs(
    specs: Vec<DavinciClipSpec>,
) -> Result<Vec<ResolvedDavinciClip>, String> {
    if specs.is_empty() {
        return Err("No clips were selected for DaVinci Resolve.".to_string());
    }

    let mut resolved = Vec::with_capacity(specs.len());
    let mut missing = Vec::new();

    for spec in specs {
        let primary = spec.path.trim();
        let fallback = spec
            .fallback_path
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty());

        let has_local_fallback_clips = spec
            .fallback_clips
            .as_ref()
            .filter(|v| !v.is_empty())
            .map(|v| v.iter().all(|fb| !is_remote_url(fb.path.trim())))
            .unwrap_or(false);

        if primary.is_empty() && fallback.is_none() && !has_local_fallback_clips {
            return Err("A selected clip has no media path.".to_string());
        }

        if is_remote_url(primary)
            && fallback.map(is_remote_url).unwrap_or(true)
            && !has_local_fallback_clips
        {
            return Err("Remote demo clips cannot be added directly to DaVinci Resolve.".to_string());
        }

        if !primary.is_empty() && !is_remote_url(primary) && Path::new(primary).exists() {
            let (start_sec, end_sec) = validate_optional_range(spec.start_sec, spec.end_sec)?;
            resolved.push(ResolvedDavinciClip {
                path: primary.to_string(),
                start_sec,
                end_sec,
            });
            continue;
        }

        if let Some(fb_clips) = spec.fallback_clips.as_ref().filter(|v| !v.is_empty()) {
            let mut expanded = Vec::with_capacity(fb_clips.len());
            let mut all_exist = true;
            for fb in fb_clips {
                let fb_path = fb.path.trim();
                if fb_path.is_empty() || is_remote_url(fb_path) || !Path::new(fb_path).exists() {
                    all_exist = false;
                    break;
                }
                let (start_sec, end_sec) = validate_optional_range(fb.start_sec, fb.end_sec)?;
                expanded.push(ResolvedDavinciClip {
                    path: fb_path.to_string(),
                    start_sec,
                    end_sec,
                });
            }
            if all_exist {
                resolved.extend(expanded);
                continue;
            }
        }

        if let Some(fb) = fallback {
            if !is_remote_url(fb) && Path::new(fb).exists() {
                let (start_sec, end_sec) =
                    validate_optional_range(spec.fallback_start_sec, spec.fallback_end_sec)?;
                resolved.push(ResolvedDavinciClip {
                    path: fb.to_string(),
                    start_sec,
                    end_sec,
                });
                continue;
            }
        }

        if missing.len() < 5 {
            missing.push(if !primary.is_empty() {
                primary.to_string()
            } else {
                fallback.unwrap_or_default().to_string()
            });
        }
    }

    if !missing.is_empty() {
        return Err(format!(
            "Some source files are missing on disk: {}",
            missing.join(", ")
        ));
    }

    Ok(resolved)
}

fn davinci_install_path() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("AMVERGE_RESOLVE_PATH") {
        let path = PathBuf::from(custom);
        if path.exists() {
            return Some(path);
        }
    }

    #[cfg(target_os = "windows")]
    {
        resolve_davinci_executable()
    }

    #[cfg(target_os = "macos")]
    {
        // the installer uses its own folder; older or manual installs sit in /applications
        [
            "/Applications/DaVinci Resolve/DaVinci Resolve.app",
            "/Applications/DaVinci Resolve.app",
        ]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.exists())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let bin = PathBuf::from("/opt/resolve/bin/resolve");
        bin.exists().then_some(bin)
    }
}

#[cfg(any(target_os = "macos", test))]
fn macos_resolve_app_bundle(install: &Path) -> PathBuf {
    for ancestor in install.ancestors() {
        if ancestor
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("app"))
            .unwrap_or(false)
        {
            return ancestor.to_path_buf();
        }
    }
    install.to_path_buf()
}

/// resolve's official scripting env per platform (windows sets it inline in `run_python_script`)
#[cfg(not(target_os = "windows"))]
pub(super) fn apply_resolve_script_env(cmd: &mut std::process::Command) {
    let Some(install) = davinci_install_path() else {
        return;
    };

    #[cfg(target_os = "macos")]
    let (api_dir, lib_path) = {
        let bundle = macos_resolve_app_bundle(&install);
        (
            PathBuf::from(
                "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting",
            ),
            bundle.join("Contents/Libraries/Fusion/fusionscript.so"),
        )
    };

    #[cfg(all(unix, not(target_os = "macos")))]
    let (api_dir, lib_path) = {
        // install points at <root>/bin/resolve
        let root = install
            .parent()
            .and_then(|p| p.parent())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/opt/resolve"));
        (
            root.join("Developer/Scripting"),
            root.join("libs/Fusion/fusionscript.so"),
        )
    };

    cmd.env("RESOLVE_SCRIPT_API", &api_dir);
    cmd.env("RESOLVE_SCRIPT_LIB", &lib_path);

    let mut python_path = vec![api_dir.join("Modules").to_string_lossy().to_string()];
    if let Ok(existing) = std::env::var("PYTHONPATH") {
        if !existing.trim().is_empty() {
            python_path.insert(0, existing);
        }
    }
    cmd.env("PYTHONPATH", python_path.join(":"));
}

/// media pool only, used by the export-profile editor import path
pub(super) async fn import_into_davinci_resolve(
    app: &AppHandle,
    media_paths: &[String],
    abort_requested: &AtomicBool,
) -> Result<String, String> {
    let clips = paths_to_clips(media_paths);
    let raw = run_davinci_script(app, &clips, abort_requested, false, false, None, true).await?;
    Ok(strip_result_line(&raw))
}

/// media pool + append to the current or a new timeline, for post-export delivery
pub(super) async fn import_clips_into_timeline(
    app: &AppHandle,
    media_paths: &[String],
    abort_requested: &AtomicBool,
) -> Result<String, String> {
    let clips = paths_to_clips(media_paths);
    let raw = run_davinci_script(app, &clips, abort_requested, true, false, None, true).await?;
    Ok(strip_result_line(&raw))
}

fn paths_to_clips(media_paths: &[String]) -> Vec<ResolvedDavinciClip> {
    media_paths
        .iter()
        .map(|p| ResolvedDavinciClip {
            path: p.clone(),
            start_sec: None,
            end_sec: None,
        })
        .collect()
}

async fn run_davinci_script(
    app: &AppHandle,
    clips: &[ResolvedDavinciClip],
    abort_requested: &AtomicBool,
    append_to_timeline: bool,
    compound_clip: bool,
    compound_clip_name: Option<&str>,
    emit_progress: bool,
) -> Result<String, String> {
    let script_content = build_davinci_script(
        clips,
        append_to_timeline,
        compound_clip,
        compound_clip_name,
    );
    let script_path = write_temp_script("amverge_resolve_import", "py", &script_content)?;
    let _cleanup = TempScriptGuard(script_path.clone());
    let fallback_python = crate::utils::sidecar::ai_env_python(app)
        .ok()
        .filter(|p| p.is_file());

    #[cfg(target_os = "windows")]
    {
        let progress_app = emit_progress.then_some(app);
        emit_import_progress(progress_app, 98, "Preparing DaVinci Resolve auto-import...");
        let resolve_running = is_windows_process_running("Resolve.exe");
        if !resolve_running {
            if let Some(resolve_exe) = resolve_davinci_executable() {
                emit_import_progress(progress_app, 98, "Launching DaVinci Resolve...");
                spawn_editor_process(&resolve_exe, "DaVinci Resolve", "NLE|davinci")?;
            } else {
                return Err("DaVinci Resolve executable was not found.".to_string());
            }
        }

        let script_path_ref = &script_path;
        let fallback_python_ref = &fallback_python;
        run_windows_import_with_retries_async(
            progress_app,
            abort_requested,
            "NLE|davinci",
            "DaVinci Resolve",
            30,
            !resolve_running,
            Some("Resolve.exe"),
            "DaVinci Resolve was closed before the import could complete.",
            "DaVinci Resolve did not become ready for scripting in time.",
            || {
                let path_owned = script_path_ref.clone();
                let py_owned = fallback_python_ref.clone();
                async move {
                    tokio::task::spawn_blocking(move || {
                        run_python_script_with_fallback(&path_owned, py_owned.as_deref())
                    })
                    .await
                    .map_err(|e| format!("DaVinci Resolve bridge task failed: {e}"))?
                }
            },
        )
        .await
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (abort_requested, emit_progress);
        let path_owned = script_path.clone();
        tokio::task::spawn_blocking(move || {
            run_python_script_with_fallback(&path_owned, fallback_python.as_deref())
        })
        .await
        .map_err(|e| format!("DaVinci Resolve bridge task failed: {e}"))?
    }
}

pub(super) fn build_davinci_script(
    clips: &[ResolvedDavinciClip],
    append_to_timeline: bool,
    compound_clip: bool,
    compound_clip_name: Option<&str>,
) -> String {
    let config = ResolveScriptConfig {
        clips,
        append_to_timeline,
        compound_clip,
        compound_clip_name,
    };
    // Escape single quotes as \u0027 so r'''...''' in Python never breaks on paths containing '''.
    let config_json = serde_json::to_string(&config)
        .unwrap_or_else(|_| "{}".to_string())
        .replace('\'', "\\u0027");

    IMPORT_SCRIPT_TEMPLATE.replace("__AMVERGE_CONFIG_JSON__", &config_json)
}

pub(super) fn strip_result_line(stdout: &str) -> String {
    let lines: Vec<&str> = stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with(RESULT_PREFIX))
        .collect();
    if lines.is_empty() {
        "DaVinci Resolve import command sent.".to_string()
    } else {
        lines.join("\n")
    }
}

pub(super) fn parse_davinci_stdout(
    stdout: &str,
    requested_count: usize,
) -> DavinciTimelineAddResult {
    for line in stdout.lines().rev() {
        let trimmed = line.trim();
        if let Some(json_part) = trimmed.strip_prefix(RESULT_PREFIX) {
            if let Ok(parsed) = serde_json::from_str::<DavinciTimelineAddResult>(json_part) {
                return parsed;
            }
        }
    }

    let message = strip_result_line(stdout);
    DavinciTimelineAddResult {
        placed_count: requested_count,
        requested_count,
        timeline_name: String::new(),
        timeline_created: false,
        compound_created: false,
        compound_name: None,
        warning: None,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn resolves_original_source_and_falls_back_to_clip_path_when_missing() {
        let mut orig = tempfile::NamedTempFile::new().unwrap();
        writeln!(orig, "source").unwrap();
        let mut cut = tempfile::NamedTempFile::new().unwrap();
        writeln!(cut, "cut").unwrap();

        let orig_path = orig.path().to_string_lossy().to_string();
        let cut_path = cut.path().to_string_lossy().to_string();
        let missing_path = orig
            .path()
            .with_file_name("does_not_exist_amverge_252.mkv")
            .to_string_lossy()
            .to_string();

        let resolved = resolve_davinci_clip_specs(vec![
            DavinciClipSpec {
                path: orig_path.clone(),
                start_sec: Some(12.5),
                end_sec: Some(18.25),
                fallback_path: Some(cut_path.clone()),
                fallback_start_sec: Some(0.5),
                fallback_end_sec: Some(2.0),
                fallback_clips: None,
            },
            DavinciClipSpec {
                path: missing_path,
                start_sec: Some(40.0),
                end_sec: Some(45.0),
                fallback_path: Some(cut_path.clone()),
                fallback_start_sec: Some(1.0),
                fallback_end_sec: Some(3.5),
                fallback_clips: None,
            },
        ])
        .unwrap();

        assert_eq!(resolved.len(), 2);
        assert_eq!(resolved[0].path, orig_path);
        assert_eq!(resolved[0].start_sec, Some(12.5));
        assert_eq!(resolved[0].end_sec, Some(18.25));
        assert_eq!(resolved[1].path, cut_path);
        assert_eq!(resolved[1].start_sec, Some(1.0));
        assert_eq!(resolved[1].end_sec, Some(3.5));
    }

    #[test]
    fn expands_fallback_clips_when_contiguous_merged_original_is_missing() {
        let mut cut1 = tempfile::NamedTempFile::new().unwrap();
        writeln!(cut1, "cut1").unwrap();
        let mut cut2 = tempfile::NamedTempFile::new().unwrap();
        writeln!(cut2, "cut2").unwrap();
        let cut1_path = cut1.path().to_string_lossy().to_string();
        let cut2_path = cut2.path().to_string_lossy().to_string();
        let missing_orig = cut1
            .path()
            .with_file_name("missing_episode_amverge_252.mkv")
            .to_string_lossy()
            .to_string();

        let resolved = resolve_davinci_clip_specs(vec![DavinciClipSpec {
            path: missing_orig,
            start_sec: Some(10.0),
            end_sec: Some(19.5),
            fallback_path: None,
            fallback_start_sec: None,
            fallback_end_sec: None,
            fallback_clips: Some(vec![
                DavinciClipSpec {
                    path: cut1_path.clone(),
                    start_sec: None,
                    end_sec: None,
                    fallback_path: None,
                    fallback_start_sec: None,
                    fallback_end_sec: None,
                    fallback_clips: None,
                },
                DavinciClipSpec {
                    path: cut2_path.clone(),
                    start_sec: Some(0.5),
                    end_sec: Some(4.0),
                    fallback_path: None,
                    fallback_start_sec: None,
                    fallback_end_sec: None,
                    fallback_clips: None,
                },
            ]),
        }])
        .unwrap();

        assert_eq!(resolved.len(), 2);
        assert_eq!(resolved[0].path, cut1_path);
        assert_eq!(resolved[0].start_sec, None);
        assert_eq!(resolved[1].path, cut2_path);
        assert_eq!(resolved[1].start_sec, Some(0.5));
        assert_eq!(resolved[1].end_sec, Some(4.0));
    }

    #[test]
    fn rejects_empty_remote_missing_and_invalid_ranges() {
        assert!(resolve_davinci_clip_specs(vec![]).is_err());
        assert!(resolve_davinci_clip_specs(vec![DavinciClipSpec {
            path: "https://example.com/demo.mp4".into(),
            start_sec: Some(0.0),
            end_sec: Some(2.0),
            fallback_path: None,
            fallback_start_sec: None,
            fallback_end_sec: None,
            fallback_clips: None,
        }])
        .is_err());

        let file = tempfile::NamedTempFile::new().unwrap();
        let path = file.path().to_string_lossy().to_string();
        for (start, end) in [
            (Some(-1.0), Some(2.0)),
            (Some(3.0), Some(3.0)),
            (Some(4.0), Some(2.0)),
            (Some(f64::NAN), Some(2.0)),
            (Some(0.0), Some(f64::INFINITY)),
        ] {
            let err = resolve_davinci_clip_specs(vec![DavinciClipSpec {
                path: path.clone(),
                start_sec: start,
                end_sec: end,
                fallback_path: None,
                fallback_start_sec: None,
                fallback_end_sec: None,
                fallback_clips: None,
            }]);
            assert!(err.is_err(), "expected error for ({start:?}, {end:?})");
        }
    }

    #[test]
    fn escapes_triple_quotes_and_preserves_unicode_and_backslashes() {
        let weird_path = r"D:\映像\ep'''01\clip's.mkv";
        let script = build_davinci_script(
            &[ResolvedDavinciClip {
                path: weird_path.to_string(),
                start_sec: Some(10.125),
                end_sec: Some(14.75),
            }],
            true,
            true,
            Some("My '''Compound''' Clip"),
        );

        assert!(!script.contains("__AMVERGE_CONFIG_JSON__"));
        let line = script
            .lines()
            .find(|l| l.starts_with("CONFIG_JSON = r'''"))
            .unwrap();
        let raw_json = line
            .strip_prefix("CONFIG_JSON = r'''")
            .unwrap()
            .strip_suffix("'''")
            .unwrap();
        assert!(!raw_json.contains('\''));
        let parsed: serde_json::Value = serde_json::from_str(raw_json).unwrap();
        assert_eq!(parsed["clips"][0]["path"], weird_path);
        assert_eq!(parsed["clips"][0]["startSec"], 10.125);
        assert_eq!(parsed["clips"][0]["endSec"], 14.75);
        assert_eq!(parsed["appendToTimeline"], true);
        assert_eq!(parsed["compoundClip"], true);
        assert_eq!(parsed["compoundClipName"], "My '''Compound''' Clip");
    }

    #[test]
    fn parses_structured_result_and_strips_marker_for_string_callers() {
        let stdout = concat!(
            "Added 3 clip(s) to the DaVinci Resolve timeline 'Edit 1' as Compound Clip 'Ep 1'.\n",
            "AMVERGE_RESULT:{\"placedCount\":3,\"requestedCount\":3,\"timelineName\":\"Edit 1\",",
            "\"timelineCreated\":false,\"compoundCreated\":true,\"compoundName\":\"Ep 1\",",
            "\"warning\":null,\"message\":\"Added 3 clip(s) to the DaVinci Resolve timeline 'Edit 1' as Compound Clip 'Ep 1'.\"}\n"
        );

        let parsed = parse_davinci_stdout(stdout, 3);
        assert_eq!(parsed.placed_count, 3);
        assert_eq!(parsed.timeline_name, "Edit 1");
        assert!(parsed.compound_created);
        assert_eq!(parsed.compound_name.as_deref(), Some("Ep 1"));
        assert_eq!(parsed.warning, None);

        assert_eq!(
            strip_result_line(stdout),
            "Added 3 clip(s) to the DaVinci Resolve timeline 'Edit 1' as Compound Clip 'Ep 1'."
        );
    }

    #[test]
    fn normalizes_macos_resolve_binary_path_to_app_bundle() {
        let bin = Path::new("/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/MacOS/Resolve");
        assert_eq!(
            macos_resolve_app_bundle(bin),
            PathBuf::from("/Applications/DaVinci Resolve/DaVinci Resolve.app")
        );
        let app = Path::new("/Applications/DaVinci Resolve.app");
        assert_eq!(macos_resolve_app_bundle(app), PathBuf::from(app));
    }
}
