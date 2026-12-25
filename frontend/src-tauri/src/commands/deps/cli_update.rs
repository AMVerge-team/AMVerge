//! keeps the ai env's amverge on the newest patch of the bundled major.minor

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::commands::scene_scout::SceneScoutWorkerState;
use crate::state::ActiveInstall;
use crate::utils::logging::console_log;
use crate::utils::sidecar::{ai_env_python, ai_env_ready, bundled_cli_version, uv_cache_dir};

use super::install::{
    restore_preserved_onnxruntime_alt, rocm_win_torch_spec, run_uv_step_with_lock_retry,
};
#[cfg(windows)]
use super::packs::TORCH_ROCM_WIN_INDEX;
use super::packs::{
    has_required_dist, preserved_onnxruntime_alt, NELUX_PIN_GPU_DECODE, PACKS, TORCH_PIN_GPU_DECODE,
};
use super::status::{installed_distributions, uv_command, windows_amd_rocm_probe};

/// Preserve Windows ROCm torch/torchvision versions and their `[device-gfx*]` extra across CLI updates
/// so `uv pip install amverge[...]==X` never strips device wheels or drifts onto PyPI CPU torch.
pub(crate) fn rocm_win_update_pins(
    installed_dists: &std::collections::HashMap<String, String>,
    detected_gfx_extra: Option<&str>,
) -> Vec<String> {
    let Some(torch_ver) = installed_dists.get("torch").filter(|v| v.contains("+rocm")) else {
        return Vec::new();
    };

    // Prefer a single concrete installed `amd-torch-device-gfxNNNN` dist (ignoring shared family
    // umbrella packages like `gfx12-0`, `gfx110x`, `gfx115x`). If multiple concrete device packages
    // are installed (e.g. from `device-all`), prefer hardware detection rather than picking an
    // arbitrary architecture alphabetically.
    let concrete_extras: Vec<String> = installed_dists
        .keys()
        .filter_map(|name| {
            let suffix = name.strip_prefix("amd-torch-device-")?;
            if suffix.contains('-') || suffix.ends_with('x') {
                return None;
            }
            Some(format!("device-{suffix}"))
        })
        .collect();
    let installed_extra = (concrete_extras.len() == 1).then(|| concrete_extras[0].clone());

    let gfx_extra = installed_extra
        .as_deref()
        .or(detected_gfx_extra)
        .unwrap_or("device-all");

    let mut pins = vec![rocm_win_torch_spec("torch", torch_ver, gfx_extra)];
    if let Some(tv_ver) = installed_dists
        .get("torchvision")
        .filter(|v| v.contains("+rocm"))
    {
        pins.push(rocm_win_torch_spec("torchvision", tv_ver, gfx_extra));
    }
    pins
}

const PYPI_JSON: &str = "https://pypi.org/pypi/amverge/json";

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CliUpdateResult {
    /// "updated", "uptodate", "skipped" or "failed"
    pub status: String,
    pub installed: Option<String>,
    pub latest: Option<String>,
    pub message: Option<String>,
}

impl CliUpdateResult {
    fn new(status: &str, installed: Option<String>, latest: Option<String>, message: Option<String>) -> Self {
        Self { status: status.to_string(), installed, latest, message }
    }
}

/// `x.y.z` only; pre-releases and anything unusual are never auto-installed
fn parse_version(version: &str) -> Option<(u64, u64, u64)> {
    let mut parts = version.trim().split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// the range new pack installs accept: the bundled release up to, not including, the next minor
pub(crate) fn compatible_spec(bundled: &str) -> String {
    match parse_version(bundled) {
        Some((major, minor, _)) => format!(">={bundled},<{major}.{}", minor + 1),
        None => format!("=={bundled}"),
    }
}

/// newest non-yanked release in `series` (major, minor) from pypi's `releases` map
fn newest_in_series(releases: &serde_json::Map<String, serde_json::Value>, series: (u64, u64)) -> Option<String> {
    releases
        .iter()
        .filter_map(|(version, files)| {
            let parsed = parse_version(version)?;
            if (parsed.0, parsed.1) != series {
                return None;
            }
            // a release with no files, or only yanked ones, cannot be installed
            let usable = files.as_array().is_some_and(|list| {
                list.iter().any(|f| !f.get("yanked").and_then(|y| y.as_bool()).unwrap_or(false))
            });
            usable.then(|| (parsed, version.clone()))
        })
        .max_by_key(|(parsed, _)| *parsed)
        .map(|(_, version)| version)
}

async fn fetch_releases() -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("http client: {e}"))?;
    let body: serde_json::Value = client
        .get(PYPI_JSON)
        .send()
        .await
        .map_err(|e| format!("pypi request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("pypi request failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("pypi response unreadable: {e}"))?;
    body.get("releases")
        .and_then(|r| r.as_object())
        .cloned()
        .ok_or_else(|| "pypi response has no releases".to_string())
}

/// checks pypi and, when a newer compatible patch exists, upgrades the ai env's cli in place
#[tauri::command]
pub async fn update_ai_cli(
    app: AppHandle,
    install_state: State<'_, ActiveInstall>,
    worker_state: State<'_, SceneScoutWorkerState>,
) -> Result<CliUpdateResult, String> {
    if cfg!(debug_assertions) {
        return Ok(CliUpdateResult::new("skipped", None, None, Some("dev builds run the CLI checkout".into())));
    }
    if !ai_env_ready(&app) {
        return Ok(CliUpdateResult::new("skipped", None, None, Some("no AI environment".into())));
    }
    let Some(bundled) = bundled_cli_version(&app) else {
        return Ok(CliUpdateResult::new("skipped", None, None, Some("bundled CLI version unknown".into())));
    };
    let Some((major, minor, _)) = parse_version(&bundled) else {
        return Ok(CliUpdateResult::new("skipped", None, None, Some(format!("unrecognised bundled version {bundled}"))));
    };

    let python = ai_env_python(&app)?;
    let app_for_read = app.clone();
    let python_for_read = python.clone();
    let installed_dists = tokio::task::spawn_blocking(move || installed_distributions(&app_for_read, &python_for_read))
        .await
        .map_err(|e| format!("status task panicked: {e}"))??;
    let installed = installed_dists.get("amverge").cloned();

    let releases = match fetch_releases().await {
        Ok(r) => r,
        // offline or pypi down: nothing to do, try again next launch
        Err(e) => return Ok(CliUpdateResult::new("skipped", installed, None, Some(e))),
    };
    let Some(latest) = newest_in_series(&releases, (major, minor)) else {
        return Ok(CliUpdateResult::new("upToDate", installed, None, Some(format!("no {major}.{minor}.x release on PyPI"))));
    };

    let installed_parsed = installed.as_deref().and_then(parse_version);
    if installed_parsed.is_some_and(|v| Some(v) >= parse_version(&latest)) {
        return Ok(CliUpdateResult::new("upToDate", installed, Some(latest), None));
    }

    // shares the pack install slot, so it never fights an install over the same venv
    let state = install_state.inner().clone();
    if state.begin().is_err() {
        return Ok(CliUpdateResult::new("skipped", installed, Some(latest), Some("a dependency install is running".into())));
    }

    worker_state.stop_daemon("the CLI update").await;

    console_log(
        "DEPS|cli-update",
        &format!("updating amverge {} -> {latest}", installed.as_deref().unwrap_or("none")),
    );

    // keep every pack (and gpu decode) already in the env in the same resolution
    let mut extras: Vec<&str> = PACKS
        .iter()
        .filter(|p| p.requires.iter().all(|dist| has_required_dist(&installed_dists, dist)))
        .map(|p| p.extra)
        .collect();
    let has_nelux = installed_dists.contains_key("nelux");
    if has_nelux {
        extras.push("nelux");
    }
    let onnx_alt = preserved_onnxruntime_alt(&installed_dists);
    let rocm_win_pins = if cfg!(windows) {
        let detected = windows_amd_rocm_probe().map(|(_, extra)| extra);
        rocm_win_update_pins(&installed_dists, detected)
    } else {
        Vec::new()
    };
    let spec = if extras.is_empty() {
        format!("amverge=={latest}")
    } else {
        format!("amverge[{}]=={latest}", extras.join(","))
    };

    let app_for_task = app.clone();
    let state_for_task = state.clone();
    let python_for_task = python.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let build = || -> Result<std::process::Command, String> {
            let mut cmd = uv_command(&app_for_task)?;
            cmd.arg("pip").arg("install").arg("--python").arg(&python_for_task).arg(&spec);
            // also repairs an env that took a nelux built for a newer torch
            if has_nelux {
                cmd.arg(TORCH_PIN_GPU_DECODE).arg(NELUX_PIN_GPU_DECODE);
            }
            #[cfg(windows)]
            if !rocm_win_pins.is_empty() {
                for pin in &rocm_win_pins {
                    cmd.arg(pin);
                }
                cmd.arg("--extra-index-url").arg(TORCH_ROCM_WIN_INDEX);
            }
            #[cfg(not(windows))]
            let _ = &rocm_win_pins;
            Ok(cmd)
        };
        let mut result = run_uv_step_with_lock_retry(&app_for_task, &state_for_task, "cli", build, "CLI update");
        if result.is_ok() {
            result = restore_preserved_onnxruntime_alt(
                &app_for_task,
                &state_for_task,
                "cli",
                &python_for_task,
                onnx_alt.as_ref(),
            );
        }
        // same as pack installs: the wheel cache is a second copy of every download
        if let Ok(cache) = uv_cache_dir(&app_for_task) {
            let _ = std::fs::remove_dir_all(cache);
        }
        result
    })
    .await
    .map_err(|e| format!("update task panicked: {e}"));
    state.finish();

    if let Err(e) = outcome.and_then(|r| r) {
        console_log("DEPS|cli-update", &format!("failed, keeping {}: {e}", installed.as_deref().unwrap_or("none")));
        return Ok(CliUpdateResult::new("failed", installed, Some(latest), Some(e)));
    }

    let after = installed_distributions(&app, &python)
        .ok()
        .and_then(|d| d.get("amverge").cloned());
    console_log("DEPS|cli-update", &format!("now on amverge {}", after.as_deref().unwrap_or("unknown")));
    Ok(CliUpdateResult::new("updated", installed, after.or(Some(latest)), None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn releases(json: &str) -> serde_json::Map<String, serde_json::Value> {
        serde_json::from_str::<serde_json::Value>(json).unwrap().as_object().unwrap().clone()
    }

    #[test]
    fn picks_newest_patch_in_series_only() {
        let r = releases(r#"{
            "0.8.0": [{"yanked": false}], "0.8.2": [{"yanked": false}], "0.8.10": [{"yanked": false}],
            "0.9.0": [{"yanked": false}], "0.8.11rc1": [{"yanked": false}]
        }"#);
        assert_eq!(newest_in_series(&r, (0, 8)).as_deref(), Some("0.8.10"));
    }

    #[test]
    fn skips_yanked_and_empty_releases() {
        let r = releases(r#"{"0.8.1": [{"yanked": false}], "0.8.2": [{"yanked": true}], "0.8.3": []}"#);
        assert_eq!(newest_in_series(&r, (0, 8)).as_deref(), Some("0.8.1"));
    }

    #[test]
    fn compatible_spec_stops_before_next_minor() {
        assert_eq!(compatible_spec("0.8.0"), ">=0.8.0,<0.9");
        assert_eq!(compatible_spec("1.2.3"), ">=1.2.3,<1.3");
        assert_eq!(compatible_spec("0.8.0rc1"), "==0.8.0rc1");
    }

    #[test]
    fn rocm_win_update_pins_preserve_installed_device_extra_and_versions() {
        let mut dists = std::collections::HashMap::new();
        dists.insert("torch".to_string(), "2.15.0+rocm10.2.0".to_string());
        dists.insert("torchvision".to_string(), "0.29.2+rocm10.2.0".to_string());
        // umbrella package must be ignored in favor of the concrete device package
        dists.insert("amd-torch-device-gfx12-0".to_string(), "2.15.0+rocm10.2.0".to_string());
        dists.insert("amd-torch-device-gfx1200".to_string(), "2.15.0+rocm10.2.0".to_string());

        assert_eq!(
            rocm_win_update_pins(&dists, Some("device-gfx1100")),
            vec![
                "torch[device-gfx1200]==2.15.0+rocm10.2.0",
                "torchvision[device-gfx1200]==0.29.2+rocm10.2.0",
            ]
        );

        // falls back to detected adapter extra when device dist isn't listed
        dists.remove("amd-torch-device-gfx1200");
        dists.remove("torchvision");
        assert_eq!(
            rocm_win_update_pins(&dists, Some("device-gfx1201")),
            vec!["torch[device-gfx1201]==2.15.0+rocm10.2.0"]
        );

        // multiple concrete device dists (e.g. device-all) prefer hardware detection over alphabetical order
        let mut multi = std::collections::HashMap::new();
        multi.insert("torch".to_string(), "2.15.0+rocm10.2.0".to_string());
        multi.insert("amd-torch-device-gfx1010".to_string(), "2.15.0+rocm10.2.0".to_string());
        multi.insert("amd-torch-device-gfx1200".to_string(), "2.15.0+rocm10.2.0".to_string());
        assert_eq!(
            rocm_win_update_pins(&multi, Some("device-gfx1200")),
            vec!["torch[device-gfx1200]==2.15.0+rocm10.2.0"]
        );
        assert_eq!(
            rocm_win_update_pins(&multi, None),
            vec!["torch[device-all]==2.15.0+rocm10.2.0"]
        );

        // non-ROCm torch produces no Windows ROCm pins
        dists.insert("torch".to_string(), "2.11.0+cu128".to_string());
        assert!(rocm_win_update_pins(&dists, Some("device-gfx1201")).is_empty());
    }
}
