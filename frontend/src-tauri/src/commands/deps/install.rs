use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use tauri::AppHandle;

use crate::state::ActiveInstall;
use crate::utils::logging::{console_log, sanitize_for_console};
use crate::utils::sidecar::{
    ai_env_dir, ai_env_python, ai_env_ready, bundled_cli_version, ensure_ai_location_dirs,
    resolve_ai_location, runtime_dir, uv_cache_dir,
};

#[cfg(not(target_os = "macos"))]
use super::packs::TORCH_CPU_INDEX;
#[cfg(not(windows))]
use super::packs::TORCH_ROCM_INDEX;
#[cfg(windows)]
use super::packs::TORCH_ROCM_WIN_INDEX;
use super::packs::{
    has_required_dist, installed_dist_names_for, preserved_onnxruntime_alt, Pack,
    AI_ENV_PYTHON_VERSION, AI_ENV_PYTHON_VERSION_GPU_DECODE, NELUX_PIN_GPU_DECODE, PACKS,
    TORCHVISION_PIN_ROCM_WIN, TORCH_CUDA_INDEX, TORCH_CUDA_INDEX_GPU_DECODE, TORCH_FAMILY,
    TORCH_PIN_GPU_DECODE, TORCH_PIN_ROCM_WIN, TORCH_XPU_INDEX,
};
use super::progress::{emit_log, emit_progress, report_uv_progress, DiskWatcher, LiveStatus};
use super::status::{
    detect_recommended_backend, env_python_version_of, installed_distributions, mps_available,
    parse_torch_variant, uv_command, windows_amd_rocm_probe,
};

pub(crate) fn torch_index_for_backend(
    target_backend: &str,
    want_nelux: bool,
    on_cuda13: bool,
) -> Option<&'static str> {
    match target_backend {
        "cuda" => Some(if want_nelux || on_cuda13 {
            TORCH_CUDA_INDEX_GPU_DECODE
        } else {
            TORCH_CUDA_INDEX
        }),
        #[cfg(windows)]
        "rocm" => Some(TORCH_ROCM_WIN_INDEX),
        #[cfg(not(windows))]
        "rocm" => Some(TORCH_ROCM_INDEX),
        "xpu" => Some(TORCH_XPU_INDEX),
        #[cfg(not(target_os = "macos"))]
        "cpu" => Some(TORCH_CPU_INDEX),
        _ => None,
    }
}

pub(crate) fn rocm_win_torch_spec(package: &str, version_pin: &str, gfx_extra: &str) -> String {
    format!("{package}[{gfx_extra}]=={version_pin}")
}

pub(crate) fn rocm_win_package_specs(gfx_extra: &str, include_torchvision: bool) -> Vec<String> {
    let mut specs = vec![rocm_win_torch_spec("torch", TORCH_PIN_ROCM_WIN, gfx_extra)];
    if include_torchvision {
        specs.push(rocm_win_torch_spec(
            "torchvision",
            TORCHVISION_PIN_ROCM_WIN,
            gfx_extra,
        ));
    }
    specs
}

/// Restore `onnxruntime-directml` / `onnxruntime-gpu` when `amverge`'s metadata pulls plain
/// `onnxruntime` over `site-packages/onnxruntime/` during a pack install or CLI update.
pub(crate) fn restore_preserved_onnxruntime_alt(
    app: &AppHandle,
    install_state: &ActiveInstall,
    pack_id: &str,
    python: &std::path::Path,
    preserved: Option<&(&'static str, String)>,
) -> Result<(), String> {
    let Some((alt_name, alt_ver)) = preserved else {
        return Ok(());
    };
    let after = installed_distributions(app, python)?;
    if !after.contains_key("onnxruntime") {
        return Ok(());
    }
    console_log(
        "DEPS|onnx",
        &format!("restoring {alt_name}=={alt_ver} after uv pulled conflicting onnxruntime"),
    );
    let build_uninstall = || -> Result<Command, String> {
        let mut cmd = uv_command(app)?;
        cmd.arg("pip")
            .arg("uninstall")
            .arg("--python")
            .arg(python)
            .arg("onnxruntime");
        Ok(cmd)
    };
    run_uv_step_with_lock_retry(
        app,
        install_state,
        pack_id,
        build_uninstall,
        "Removing conflicting onnxruntime",
    )?;
    let alt_spec = format!("{alt_name}=={alt_ver}");
    let build_reinstall = || -> Result<Command, String> {
        let mut cmd = uv_command(app)?;
        cmd.arg("pip")
            .arg("install")
            .arg("--python")
            .arg(python)
            .arg("--reinstall-package")
            .arg(alt_name)
            .arg(&alt_spec);
        Ok(cmd)
    };
    run_uv_step_with_lock_retry(
        app,
        install_state,
        pack_id,
        build_reinstall,
        "Restoring onnxruntime acceleration",
    )
}

pub(crate) fn resolve_install_backend(
    gpu: bool,
    want_nelux: bool,
    explicit_backend: Option<&str>,
    recommended_backend: &str,
) -> String {
    if want_nelux {
        return "cuda".to_string();
    }
    if let Some(b) = explicit_backend.map(|s| s.trim().to_ascii_lowercase()) {
        if matches!(b.as_str(), "cuda" | "rocm" | "xpu" | "mps" | "cpu") {
            return b;
        }
    }
    if !gpu {
        return "cpu".to_string();
    }
    if matches!(recommended_backend, "cuda" | "rocm" | "xpu" | "mps") {
        recommended_backend.to_string()
    } else {
        "cuda".to_string()
    }
}

pub(crate) fn torch_variant_matches(torch_version: &str, target_backend: &str, mps: bool) -> bool {
    parse_torch_variant(torch_version, mps) == target_backend
}

pub(crate) fn run_uv_step(
    app: &AppHandle,
    install_state: &ActiveInstall,
    pack: &str,
    mut cmd: Command,
    step_label: &str,
) -> Result<(), String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start {step_label}: {e}"))?;
    crate::utils::process::bind_to_app_lifetime(child.id());
    if let Ok(mut lock) = install_state.pid.lock() {
        *lock = Some(child.id());
    }

    let stdout_handle = child.stdout.take().map(|stdout| {
        let app = app.clone();
        let pack = pack.to_string();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    emit_log(&app, &pack, &sanitize_for_console(trimmed));
                }
            }
        })
    });

    let mut tail: Vec<String> = Vec::new();
    let track_progress = step_label == "Package install";
    let live = Arc::new(Mutex::new(LiveStatus::new()));
    // stops itself when dropped at the end of this step
    let _watcher = match (track_progress, uv_cache_dir(app), ai_env_dir(app)) {
        (true, Ok(cache), Ok(env)) => Some(DiskWatcher::spawn(app.clone(), pack.to_string(), live.clone(), cache, env)),
        _ => None,
    };
    if let Some(stderr) = child.stderr.take() {
        let mut reader = BufReader::new(stderr);
        let mut buf = Vec::new();

        while let Ok(n) = reader.read_until(b'\n', &mut buf) {
            if n == 0 {
                break;
            }
            let raw = String::from_utf8_lossy(&buf);
            for segment in raw.split(|c| c == '\r' || c == '\n') {
                let trimmed = segment.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let sanitized = sanitize_for_console(trimmed);
                console_log("DEPS|uv", &sanitized);
                emit_log(app, pack, &sanitized);

                if track_progress {
                    report_uv_progress(app, pack, &sanitized, &live);
                }

                tail.push(sanitized);
                if tail.len() > 12 {
                    tail.remove(0);
                }
            }
            buf.clear();
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for {step_label}: {e}"))?;
    if let Some(handle) = stdout_handle {
        let _ = handle.join();
    }
    if let Ok(mut lock) = install_state.pid.lock() {
        *lock = None;
    }

    if status.success() {
        return Ok(());
    }
    if install_state.canceled() {
        return Err("Install canceled.".to_string());
    }

    let detail = tail.join("\n");
    Err(if detail.is_empty() {
        format!("{step_label} failed ({status})")
    } else {
        format!("{step_label} failed ({status}):\n{detail}")
    })
}

// waits before each retry; uv keeps finished downloads in its cache, so a retry resumes rather than restarts
const FILE_LOCK_RETRY_DELAYS_SECS: &[u64] = &[5, 15, 30];

// antivirus scanning a freshly unpacked file makes uv's rename of its temp folder fail on windows
pub(crate) fn is_transient_file_lock(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    error.contains("os error 32")
        || error.contains("being used by another process")
        || (error.contains("os error 5") && error.contains("failed to rename"))
}

fn file_lock_message(app: &AppHandle, error: &str) -> String {
    let folder = runtime_dir(app)
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|_| "the AMVerge runtime folder".to_string());
    format!(
        "Windows kept one of the downloaded files locked, usually because antivirus software was \
         scanning it. Your downloads are kept, so Try again continues where this left off. If it \
         keeps happening, add an antivirus exclusion for {folder}.\n\n{error}"
    )
}

/// runs a uv step, rebuilding and rerunning it when a windows file lock (not a real failure) stops it
pub(crate) fn run_uv_step_with_lock_retry(
    app: &AppHandle,
    install_state: &ActiveInstall,
    pack: &str,
    build: impl Fn() -> Result<Command, String>,
    step_label: &str,
) -> Result<(), String> {
    let mut retries = FILE_LOCK_RETRY_DELAYS_SECS.iter();
    loop {
        let error = match run_uv_step(app, install_state, pack, build()?, step_label) {
            Ok(()) => return Ok(()),
            Err(error) => error,
        };
        if install_state.canceled() || !is_transient_file_lock(&error) {
            return Err(error);
        }
        let Some(&delay) = retries.next() else {
            return Err(file_lock_message(app, &error));
        };

        let attempt = FILE_LOCK_RETRY_DELAYS_SECS.len() - retries.len() + 1;
        let total = FILE_LOCK_RETRY_DELAYS_SECS.len() + 1;
        let note = format!(
            "A downloaded file was locked by another program (often antivirus). Retrying in {delay}s, attempt {attempt} of {total}..."
        );
        console_log("DEPS|retry", &format!("{step_label}: file lock, retry {attempt}/{total} in {delay}s"));
        emit_log(app, pack, &note);
        emit_progress(app, pack, "packages", 10, true, &note);

        for _ in 0..(delay * 4) {
            if install_state.canceled() {
                return Err("Install canceled.".to_string());
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    }
}

pub(crate) fn install_ai_pack_inner(
    app: &AppHandle,
    install_state: &ActiveInstall,
    pack: &Pack,
    gpu: bool,
    gpu_decode: Option<bool>,
    backend: Option<&str>,
) -> Result<(), String> {
    let ai_loc = resolve_ai_location(app)?;
    ensure_ai_location_dirs(&ai_loc)?;
    let env_dir = ai_env_dir(app)?;
    let python = ai_env_python(app)?;

    let has_nelux = installed_distributions(app, &python)
        .map(|d| d.contains_key("nelux"))
        .unwrap_or(false);
    let want_nelux = gpu_decode.unwrap_or(has_nelux);
    let (recommended_backend, _, _) = detect_recommended_backend();
    let target_backend = resolve_install_backend(gpu, want_nelux, backend, recommended_backend);
    let mps = mps_available();

    console_log(
        "DEPS|install",
        &format!(
            "pack={} gpu={gpu} backend={target_backend} gpu_decode={want_nelux} (was {has_nelux})",
            pack.id
        ),
    );

    let wanted_python = if want_nelux {
        AI_ENV_PYTHON_VERSION_GPU_DECODE
    } else {
        AI_ENV_PYTHON_VERSION
    };

    // 1. provision the venv (uv downloads a standalone cpython the first time).
    let existing_python = if ai_env_ready(app) {
        env_python_version_of(&python)
    } else {
        None
    };

    // turning gpu decode off only removes nelux; a full rebuild re-fetched gigabytes for nothing
    if gpu_decode == Some(false) && existing_python.is_some() {
        if has_nelux {
            emit_progress(app, pack.id, "packages", 50, true, "Removing GPU decode...");
            let mut cmd = uv_command(app)?;
            cmd.arg("pip")
                .arg("uninstall")
                .arg("--python")
                .arg(&python)
                .arg("nelux");
            run_uv_step(app, install_state, pack.id, cmd, "Removing GPU decode")?;
        }
        emit_progress(app, pack.id, "done", 100, false, "GPU decode removed.");
        return Ok(());
    }
    let needs_rebuild = match existing_python.as_deref() {
        None => true,
        Some(found) => want_nelux && found != AI_ENV_PYTHON_VERSION_GPU_DECODE,
    };

    // read before the rebuild empties the env, or every other pack gets dropped
    let packs_to_keep: Vec<&'static str> = if needs_rebuild && existing_python.is_some() {
        let before = installed_distributions(app, &python).unwrap_or_default();
        PACKS
            .iter()
            .filter(|p| p.requires.iter().all(|dist| has_required_dist(&before, dist)))
            .map(|p| p.extra)
            .collect()
    } else {
        Vec::new()
    };

    if needs_rebuild {
        if let Some(found) = existing_python.as_deref() {
            console_log(
                "DEPS|install",
                &format!("rebuilding env: on Python {found}, need {wanted_python}"),
            );
        }
        emit_progress(
            app,
            pack.id,
            "python",
            2,
            false,
            "Preparing the Python environment...",
        );
        let mut cmd = uv_command(app)?;
        cmd.arg("venv")
            .arg(&env_dir)
            .arg("--python")
            .arg(wanted_python);
        if existing_python.is_some() {
            cmd.arg("--clear");
        }
        run_uv_step(app, install_state, pack.id, cmd, "Environment setup")?;
    }
    if install_state.canceled() {
        return Err("Install canceled.".to_string());
    }

    // 2. pack and torch in one resolution: splitting them let pypi win and install cpu torch
    let installed = installed_distributions(app, &python)?;
    let onnx_alt = preserved_onnxruntime_alt(&installed);
    let variant_matches = installed
        .get("torch")
        .map(|v| torch_variant_matches(v, &target_backend, mps))
        .unwrap_or(false);

    // install the target pack together with everything already installed as one spec
    let mut extras: Vec<&str> = PACKS
        .iter()
        .filter(|p| p.requires.iter().all(|dist| has_required_dist(&installed, dist)))
        .map(|p| p.extra)
        .collect();
    // whatever the rebuild wiped goes back in the same resolution
    for extra in &packs_to_keep {
        if !extras.contains(extra) {
            extras.push(extra);
        }
    }
    for extra in pack.extra.split(',') {
        if !extras.contains(&extra) {
            extras.push(extra);
        }
    }
    if want_nelux {
        extras.push("nelux");
    }

    // newest compatible patch, not just the bundled one, so a fresh install starts with every fix
    let spec = match bundled_cli_version(app) {
        Some(version) => format!("amverge[{}]{}", extras.join(","), super::cli_update::compatible_spec(&version)),
        None => format!("amverge[{}]", extras.join(",")),
    };

    emit_progress(
        app,
        pack.id,
        "packages",
        10,
        true,
        &format!(
            "Downloading {} and PyTorch ({})...",
            pack.id,
            match target_backend.as_str() {
                "cuda" => "CUDA GPU build, ~2.7 GB",
                "rocm" if cfg!(windows) => "ROCm GPU build, ~1.7 GB",
                "rocm" => "ROCm GPU build, ~3.2 GB",
                "xpu" => "Intel XPU GPU build, ~2.2 GB",
                "mps" => "Apple Silicon MPS build, ~350 MB",
                _ => "CPU build, ~300 MB",
            }
        ),
    );

    let rocm_win_extra = if cfg!(windows) && target_backend == "rocm" {
        Some(
            windows_amd_rocm_probe()
                .map(|(_, extra)| extra)
                .unwrap_or("device-all"),
        )
    } else {
        None
    };

    let include_torchvision = extras.contains(&"depth") || installed.contains_key("torchvision");

    let build_install = || -> Result<Command, String> {
        let mut cmd = uv_command(app)?;
        cmd.arg("pip")
            .arg("install")
            .arg("--python")
            .arg(&python)
            .arg(&spec);

        // always pin torch to the selected index; on windows rocm use TheRock's [device-gfx*] extra
        if let Some(gfx_extra) = rocm_win_extra {
            for pkg_spec in rocm_win_package_specs(gfx_extra, include_torchvision) {
                cmd.arg(pkg_spec);
            }
        } else {
            cmd.arg("torch");
            if include_torchvision {
                cmd.arg("torchvision");
            }
        }

        if want_nelux {
            cmd.arg(TORCH_PIN_GPU_DECODE).arg(NELUX_PIN_GPU_DECODE);
        }

        let on_cuda13 = installed
            .get("torch")
            .map(|v| v.contains("+cu13"))
            .unwrap_or(false);
        if let Some(index_url) = torch_index_for_backend(&target_backend, want_nelux, on_cuda13) {
            cmd.arg("--extra-index-url").arg(index_url);
        }

        // a cpu torch satisfies every constraint, so uv reports "no changes" without this
        if !variant_matches {
            for dist in TORCH_FAMILY {
                if installed.contains_key(*dist) {
                    cmd.arg("--reinstall-package").arg(dist);
                }
            }
        }

        // reinstalling a pack over an older install: uv sees the pack's compiled deps as already
        // satisfied and leaves them at whatever build was there before. a wheel compiled against the
        // numpy 1.x abi keeps importing (numpy only warns) until a later pack bumps numpy to 2.x, and
        // then the user sees "a module that was compiled using NumPy 1.x cannot be run in NumPy 2.x".
        // --upgrade scoped to the pack's own deps refreshes those stale wheels; torch stays out of
        // this set so the pinned index build is the one that resolves.
        let reinstalling = pack.requires.iter().all(|d| has_required_dist(&installed, d));
        if reinstalling {
            // only the pack's own compiled deps; --upgrade alone would also move torch off its index
            for dist in pack.requires {
                if !TORCH_FAMILY.contains(dist) {
                    for actual in installed_dist_names_for(&installed, dist) {
                        cmd.arg("--upgrade-package").arg(actual);
                    }
                }
            }
        }
        Ok(cmd)
    };

    run_uv_step_with_lock_retry(app, install_state, pack.id, build_install, "Package install")?;
    restore_preserved_onnxruntime_alt(app, install_state, pack.id, &python, onnx_alt.as_ref())?;

    // uv only warns about an extra the wheel lacks, so the step can "succeed" installing nothing; verify
    let after = installed_distributions(app, &python)?;
    let missing: Vec<&str> = pack
        .requires
        .iter()
        .copied()
        .filter(|dist| !has_required_dist(&after, dist))
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "The installed AMVerge CLI ({}) does not provide the [{}] extra, so {} could not be \
             installed. This feature needs a newer CLI release.",
            bundled_cli_version(app).unwrap_or_else(|| "unknown".to_string()),
            pack.extra,
            missing.join(", ")
        ));
    }

    // verify non-PyPI GPU wheels actually resolved to the requested GPU build rather than CPU
    if matches!(target_backend.as_str(), "cuda" | "rocm" | "xpu") {
        let torch_version = after.get("torch").cloned().unwrap_or_default();
        if !torch_variant_matches(&torch_version, &target_backend, mps) {
            return Err(format!(
                "PyTorch resolved to the {} build ({torch_version}), so {} would run without {} GPU \
                 acceleration. This usually means no matching wheel exists for the version this \
                 pack requires.",
                parse_torch_variant(&torch_version, mps).to_uppercase(),
                pack.id,
                target_backend.to_uppercase(),
            ));
        }
    }

    // verify amverge.cli and rich.console actually import (catches partial/corrupted site-packages)
    super::status::verify_amverge_import(&python).map_err(|e| {
        format!(
            "Install finished but the AI environment failed verification ({e}). \
             Remove and reinstall the AI environment in Settings > Storage."
        )
    })?;

    // 4. drop the wheel cache, a second copy of every download (torch alone is gigabytes)
    emit_progress(app, pack.id, "cleanup", 95, false, "Cleaning up...");
    if let Ok(cache) = uv_cache_dir(app) {
        let _ = std::fs::remove_dir_all(cache);
    }

    let _ = crate::commands::extension_sync::write_app_paths_file(app, None);
    emit_progress(app, pack.id, "cleanup", 100, false, "Done.");
    console_log("DEPS|install", &format!("pack={} ok", pack.id));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_transient_file_lock;

    #[test]
    fn retries_windows_file_locks_from_uv() {
        let colorama = r"Package install failed (exit code: 2):
error: Failed to download `colorama==0.4.6`
  Caused by: Failed to write to the distribution cache
  Caused by: failed to rename file from C:\Users\x\AppData\Local\AMVerge\runtime\uv-cache\.tmpGj0w7y to C:\Users\x\AppData\Local\AMVerge\runtime\uv-cache\archive-v0\oBKusLaeVd56XREc: The process cannot access the file because it is being used by another process. (os error 32)";
        let hf_xet = r"error: Failed to download `hf-xet==1.8.0`
  Caused by: failed to rename file from C:\a\uv-cache\.tmpGJX499 to C:\a\uv-cache\archive-v0\Tb1c1_f6XcneHE0g: The process cannot access the file because it is being used by another process. (os error 32)";
        let access_denied_rename = r"Caused by: failed to rename file from C:\a\.tmp1 to C:\a\archive-v0\b: Access is denied. (os error 5)";
        assert!(is_transient_file_lock(colorama));
        assert!(is_transient_file_lock(hf_xet));
        assert!(is_transient_file_lock(access_denied_rename));
    }

    #[test]
    fn does_not_retry_real_failures() {
        assert!(!is_transient_file_lock(r"error: Failed to fetch: `https://pypi.org/simple/torch/`
  Caused by: dns error: No such host is known. (os error 11001)"));
        assert!(!is_transient_file_lock("error: No solution found when resolving dependencies"));
        assert!(!is_transient_file_lock(r"error: failed to create directory C:\Program Files\x: Access is denied. (os error 5)"));
        assert!(!is_transient_file_lock("Install canceled."));
    }

    #[test]
    fn selects_wheel_index_by_backend() {
        use super::{
            resolve_install_backend, rocm_win_package_specs, rocm_win_torch_spec,
            torch_index_for_backend, torch_variant_matches,
        };

        assert_eq!(resolve_install_backend(true, false, None, "rocm"), "rocm");
        assert_eq!(resolve_install_backend(true, false, None, "xpu"), "xpu");
        assert_eq!(resolve_install_backend(true, false, Some("cuda"), "xpu"), "cuda");
        assert_eq!(resolve_install_backend(false, false, None, "cuda"), "cpu");
        assert_eq!(resolve_install_backend(true, true, None, "cuda"), "cuda");

        assert!(torch_index_for_backend("cuda", false, false).unwrap().contains("cu128"));
        assert!(torch_index_for_backend("cuda", true, false).unwrap().contains("cu130"));
        assert!(torch_index_for_backend("rocm", false, false).unwrap().contains("rocm"));
        #[cfg(windows)]
        assert!(torch_index_for_backend("rocm", false, false).unwrap().contains("whl-next"));
        assert!(torch_index_for_backend("xpu", false, false).unwrap().contains("xpu"));
        assert!(torch_index_for_backend("mps", false, false).is_none());
        #[cfg(not(target_os = "macos"))]
        assert!(torch_index_for_backend("cpu", false, false).unwrap().contains("cpu"));
        #[cfg(target_os = "macos")]
        assert!(torch_index_for_backend("cpu", false, false).is_none());

        assert_eq!(
            rocm_win_torch_spec("torch", "2.15.0+rocm10.2.0", "device-gfx1200"),
            "torch[device-gfx1200]==2.15.0+rocm10.2.0"
        );
        assert_eq!(
            rocm_win_package_specs("device-gfx1200", false),
            vec!["torch[device-gfx1200]==2.15.0+rocm10.2.0"]
        );
        assert_eq!(
            rocm_win_package_specs("device-gfx1200", true),
            vec![
                "torch[device-gfx1200]==2.15.0+rocm10.2.0",
                "torchvision[device-gfx1200]==0.29.2+rocm10.2.0",
            ]
        );
        assert!(torch_variant_matches("2.11.0+xpu", "xpu", false));
        assert!(torch_variant_matches("2.6.0+rocm6.2", "rocm", false));
        assert!(torch_variant_matches("2.15.0+rocm10.2.0", "rocm", false));
        assert!(!torch_variant_matches("2.11.0+cpu", "xpu", false));
    }
}
