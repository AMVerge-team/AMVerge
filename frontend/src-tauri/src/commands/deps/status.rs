use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::utils::logging::console_log;
use crate::utils::process::apply_no_window;
use crate::utils::sidecar::{
    ai_env_dir, ai_env_python, ai_env_ready, bundled_cli_version, cli_models_dir_for_app,
    default_ai_root, dev_python_exe, resolve_ai_location, scout_model_dir_for_app, uv_binary,
    uv_cache_dir, uv_python_dir,
};

use super::packs::{has_required_dist, GPU_DECODE_MIN_COMPUTE, PACKS};

/// `absent` claims there is no gpu; `unknown` admits the probe could not run
#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GpuProbe {
    Detected,
    Absent,
    Unknown,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AiEnvStatus {
    /// the runtime venv exists and has an interpreter
    pub env_ready: bool,
    /// `uv` is available, so installs are possible at all
    pub uv_available: bool,
    /// pack id -> installed
    pub packs: HashMap<String, bool>,
    /// "cuda" / "cpu" / null when torch is absent
    pub torch_variant: Option<String>,
    pub torch_version: Option<String>,
    /// amverge version inside the ai env, and the one the sidecar was built with
    pub env_cli_version: Option<String>,
    pub bundled_cli_version: Option<String>,
    /// positively detected. false also covers "could not tell" - see `gpu_probe`
    pub gpu_available: bool,
    /// "detected" / "absent" / "unknown"
    pub gpu_probe: GpuProbe,
    /// the gpu can run the cuda 13 build nelux needs (turing or newer)
    pub gpu_decode_supported: bool,
    /// nelux is installed, so this env is on the gpu-decode profile
    pub gpu_decode_installed: bool,
    /// `major.minor` of the env's interpreter, null when there is no env
    pub env_python_version: Option<String>,
    /// the env could not be inspected: pack fields unreliable, gpu fields still good
    pub status_error: Option<String>,
    /// apple silicon mps needs no special wheel, so this can hold when `gpu_available` doesn't
    pub mps_available: bool,
    /// the ai venv: torch and every pack's packages
    pub env_size_bytes: u64,
    /// the standalone python interpreter uv downloaded for that venv
    pub python_size_bytes: u64,
    /// depth / upscale weights the cli downloads into its own config folder
    pub models_size_bytes: u64,
    /// scene scout's siglip 2 checkpoint in the shared hugging face cache
    pub scout_model_size_bytes: u64,
    /// dev builds run against the cli checkout's venv and never provision this
    pub managed: bool,
    /// active folder where ai runtime/models/HF cache live (or will be placed on first install)
    pub ai_root_path: String,
    /// where ai storage defaults for this install location (e.g. `<install_dir>/ai`)
    pub ai_default_path: String,
    /// non-null when the user chose a custom ai location in settings > storage
    pub ai_custom_path: Option<String>,
    /// auto-recommended torch backend for this machine ("cuda" | "rocm" | "xpu" | "mps" | "cpu")
    pub recommended_backend: String,
    /// human-readable detected gpu name when available
    pub gpu_name: Option<String>,
}

pub(crate) fn apply_uv_env(cmd: &mut Command, python_dir: &Path, cache_dir: &Path) {
    cmd.env("UV_PYTHON_INSTALL_DIR", python_dir);
    cmd.env("UV_CACHE_DIR", cache_dir);
    cmd.env("UV_PYTHON_PREFERENCE", "only-managed");
    cmd.env("UV_PYTHON_DOWNLOADS", "automatic");
    cmd.env("UV_NO_CONFIG", "1");
    cmd.env("UV_CONCURRENT_DOWNLOADS", "8");
}

/// interpreters and wheel cache live in app data, so uninstalling leaves nothing behind
pub(crate) fn uv_command(app: &AppHandle) -> Result<Command, String> {
    let uv = uv_binary(app)?;
    if !uv.is_file() {
        return Err(format!(
            "The uv installer is missing ({}). Reinstall AMVerge to restore it.",
            uv.display()
        ));
    }
    let mut cmd = Command::new(uv);
    // below normal priority: unpacking torch pegs every core, and the window must still get cpu first
    crate::utils::process::apply_low_priority(&mut cmd);
    crate::utils::sidecar::sanitize_python_env(&mut cmd);
    #[cfg(not(windows))]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    apply_uv_env(&mut cmd, &uv_python_dir(app)?, &uv_cache_dir(app)?);
    Ok(cmd)
}

/// Verify that `amverge.cli` and `rich.console` are actually importable (catches partial/corrupted
/// site-packages where `.dist-info` still exists for `uv pip list`).
pub(crate) fn verify_amverge_import(python: &Path) -> Result<(), String> {
    let mut cmd = Command::new(python);
    crate::utils::process::apply_no_window(&mut cmd);
    crate::utils::sidecar::sanitize_python_env(&mut cmd);
    let out = cmd
        .args(["-c", "import rich.console, amverge.cli"])
        .output()
        .map_err(|e| format!("Failed to run python import check: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    let detail = stderr
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .map(|line| line.trim().to_string())
        .unwrap_or_else(|| format!("exit code {:?}", out.status.code()));
    Err(detail)
}

/// interpreter to inspect: the ai env, else (dev) the cli checkout's venv
pub(crate) fn status_python(app: &AppHandle) -> Option<PathBuf> {
    if ai_env_ready(app) {
        return ai_env_python(app).ok();
    }
    if cfg!(debug_assertions) {
        let dev = dev_python_exe().ok()?;
        if dev.is_file() {
            return Some(dev);
        }
    }
    None
}

/// `uv pip list --format json` against `python`, as {name -> version}
pub(crate) fn installed_distributions(
    app: &AppHandle,
    python: &Path,
) -> Result<HashMap<String, String>, String> {
    let mut cmd = uv_command(app)?;
    let output = cmd
        .arg("pip")
        .arg("list")
        .arg("--format")
        .arg("json")
        .arg("--python")
        .arg(python)
        .output()
        .map_err(|e| format!("Failed to run uv pip list: {e}"))?;

    if !output.status.success() {
        // a venv that can't be listed counts as empty, so the ui offers a reinstall
        return Ok(HashMap::new());
    }

    let parsed: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("uv pip list returned invalid JSON: {e}"))?;

    let mut map = HashMap::new();
    if let Some(items) = parsed.as_array() {
        for item in items {
            let name = item.get("name").and_then(|v| v.as_str());
            let version = item.get("version").and_then(|v| v.as_str());
            if let (Some(name), Some(version)) = (name, version) {
                map.insert(name.to_lowercase(), version.to_string());
            }
        }
    }
    Ok(map)
}

/// how much `nvidia-smi` is willing to run for before we give up on it
const NVIDIA_SMI_TIMEOUT: Duration = Duration::from_secs(10);

/// what one `nvidia-smi -l` attempt told us
enum SmiOutcome {
    /// ran and named at least one gpu
    Listed,
    /// ran cleanly and named none
    Empty,
    /// the executable is not at this location
    NotFound,
    /// present but unquestionable (blocked, timed out, driver mismatch)
    Failed(String),
}

/// path first, then the driver's install locations: a gui process may not inherit path
fn nvidia_smi_candidates() -> Vec<PathBuf> {
    #[allow(unused_mut)]
    let mut out = vec![PathBuf::from("nvidia-smi")];

    #[cfg(windows)]
    {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        out.push(
            PathBuf::from(system_root)
                .join("System32")
                .join("nvidia-smi.exe"),
        );
        for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Ok(dir) = std::env::var(var) {
                out.push(
                    PathBuf::from(dir)
                        .join("NVIDIA Corporation")
                        .join("NVSMI")
                        .join("nvidia-smi.exe"),
                );
            }
        }
    }

    out
}

fn run_nvidia_smi(exe: &Path) -> SmiOutcome {
    let mut cmd = Command::new(exe);
    apply_no_window(&mut cmd);
    cmd.arg("-L").stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return SmiOutcome::NotFound,
        Err(e) => return SmiOutcome::Failed(e.to_string()),
    };

    // std has no timeout and a wedged nvidia-smi would hang the call; `-l` output never fills a pipe buffer
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() > NVIDIA_SMI_TIMEOUT {
                    let _ = child.kill();
                    return SmiOutcome::Failed("timed out".to_string());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return SmiOutcome::Failed(e.to_string()),
        }
    }

    let output = match child.wait_with_output() {
        Ok(output) => output,
        Err(e) => return SmiOutcome::Failed(e.to_string()),
    };
    if !output.status.success() {
        return SmiOutcome::Failed(format!("exited with {}", output.status));
    }

    if String::from_utf8_lossy(&output.stdout)
        .lines()
        .any(|line| line.trim_start().starts_with("GPU "))
    {
        SmiOutcome::Listed
    } else {
        SmiOutcome::Empty
    }
}

/// picks the cuda vs cpu torch wheel, so a wrong answer costs all gpu acceleration
pub(crate) fn nvidia_gpu_probe() -> GpuProbe {
    let mut driver_present = false;
    let mut last_failure = String::new();

    for exe in nvidia_smi_candidates() {
        // a bare name is resolved through path; anything else we can check for
        let on_path = exe.parent().map(|p| p.as_os_str().is_empty()).unwrap_or(true);
        if !on_path && !exe.is_file() {
            continue;
        }

        match run_nvidia_smi(&exe) {
            SmiOutcome::Listed => {
                console_log("DEPS|gpu", &format!("NVIDIA GPU found via {}", exe.display()));
                return GpuProbe::Detected;
            }
            SmiOutcome::Empty => {
                driver_present = true;
                console_log(
                    "DEPS|gpu",
                    &format!("{} ran and listed no GPU", exe.display()),
                );
            }
            SmiOutcome::NotFound => {}
            SmiOutcome::Failed(detail) => {
                driver_present = true;
                last_failure = format!("{} ({})", detail, exe.display());
                console_log(
                    "DEPS|gpu",
                    &format!("nvidia-smi failed: {last_failure}"),
                );
            }
        }
    }

    if driver_present && !last_failure.is_empty() {
        console_log(
            "DEPS|gpu",
            "nvidia-smi is installed but unusable, so GPU support is undetermined",
        );
        return GpuProbe::Unknown;
    }

    console_log(
        "DEPS|gpu",
        "nvidia-smi not found in PATH or any driver install location",
    );
    GpuProbe::Absent
}

#[cfg(test)]
mod nvidia_probe_tests {
    use super::*;

    #[test]
    fn path_lookup_is_tried_first() {
        let candidates = nvidia_smi_candidates();
        assert_eq!(candidates[0], PathBuf::from("nvidia-smi"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_has_absolute_fallbacks() {
        // the whole point of the fix: path alone is not enough
        assert!(
            nvidia_smi_candidates().len() > 1,
            "windows must fall back to the driver's install locations"
        );
    }

    /// the fallback that rescues a machine whose path lacks nvidia-smi
    #[cfg(windows)]
    #[test]
    fn absolute_system32_path_can_be_questioned() {
        let exe = PathBuf::from(std::env::var("SystemRoot").unwrap_or("C:\\Windows".to_string()))
            .join("System32")
            .join("nvidia-smi.exe");
        if !exe.is_file() {
            return; // no NVIDIA driver here, nothing to assert
        }
        assert!(
            matches!(run_nvidia_smi(&exe), SmiOutcome::Listed | SmiOutcome::Empty),
            "an installed nvidia-smi should answer when called by absolute path"
        );
    }

    #[test]
    fn missing_executable_is_not_a_failure() {
        // notfound, never failed: absent is evidence, unrunnable is not
        let outcome = run_nvidia_smi(Path::new("amverge-no-such-binary-xyz"));
        assert!(matches!(outcome, SmiOutcome::NotFound));
    }
}

/// e.g. 8.9. asked of the driver, since it decides which torch we may install
fn nvidia_compute_capability() -> Option<f32> {
    for exe in nvidia_smi_candidates() {
        let on_path = exe.parent().map(|p| p.as_os_str().is_empty()).unwrap_or(true);
        if !on_path && !exe.is_file() {
            continue;
        }

        let mut cmd = Command::new(&exe);
        apply_no_window(&mut cmd);
        let output = cmd
            .args(["--query-gpu=compute_cap", "--format=csv,noheader"])
            .output()
            .ok()?;
        if !output.status.success() {
            continue;
        }
        // the highest, for a machine with more than one card
        let best = String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| line.trim().parse::<f32>().ok())
            .fold(f32::NAN, f32::max);
        if best.is_finite() {
            return Some(best);
        }
    }
    None
}

/// `major.minor` of the env's interpreter, so a profile switch knows to rebuild
pub(crate) fn env_python_version_of(python: &Path) -> Option<String> {
    let mut cmd = Command::new(python);
    apply_no_window(&mut cmd);
    crate::utils::sidecar::sanitize_python_env(&mut cmd);
    let output = cmd
        .args([
            "-c",
            "import sys; print('%d.%d' % sys.version_info[:2])",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!version.is_empty()).then_some(version)
}

/// mps ships in the ordinary wheel, so the target tells us all we need
pub(crate) fn mps_available() -> bool {
    cfg!(all(target_os = "macos", target_arch = "aarch64"))
}

pub(crate) fn parse_torch_variant(version: &str, mps: bool) -> &'static str {
    if version.contains("+cu") {
        "cuda"
    } else if version.contains("+rocm") {
        "rocm"
    } else if version.contains("+xpu") {
        "xpu"
    } else if mps && !version.contains("+cpu") {
        "mps"
    } else {
        "cpu"
    }
}

pub(crate) fn nvidia_gpu_name() -> Option<String> {
    for exe in nvidia_smi_candidates() {
        let on_path = exe.parent().map(|p| p.as_os_str().is_empty()).unwrap_or(true);
        if !on_path && !exe.is_file() {
            continue;
        }
        let mut cmd = Command::new(&exe);
        apply_no_window(&mut cmd);
        let Ok(output) = cmd.arg("-L").output() else { continue };
        if !output.status.success() {
            continue;
        }
        if let Some(line) = String::from_utf8_lossy(&output.stdout)
            .lines()
            .find(|l| l.trim_start().starts_with("GPU "))
        {
            // "GPU 0: NVIDIA GeForce RTX 4070 (UUID: ...)" -> "NVIDIA GeForce RTX 4070"
            let after_colon = line.split_once(':').map(|x| x.1).unwrap_or(line);
            let clean = after_colon
                .split(" (UUID:")
                .next()
                .unwrap_or(after_colon)
                .trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

/// Map an AMD Radeon display adapter description and PCI device ID to a TheRock `device-gfx*` extra.
/// Returns `None` for non-AMD or unsupported legacy adapters (Polaris/Vega/HD/FirePro) so CPU fallback stays intact.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn amd_rocm_gfx_extra_for_adapter(desc: &str, matching_device_id: Option<&str>) -> Option<&'static str> {
    let lower = desc.trim().to_ascii_lowercase();
    let dev_upper = matching_device_id.unwrap_or("").to_ascii_uppercase();
    let is_amd_vendor = dev_upper.contains("VEN_1002");
    if !is_amd_vendor && !lower.contains("amd") && !lower.contains("radeon") {
        return None;
    }

    // Check verified AMD PCI Device IDs first (gated on VEN_1002 so other vendors sharing a device
    // hex code can never false-match). This is unambiguous even when DriverDesc is generic
    // "AMD Radeon(TM) Graphics" on APUs, and disambiguates Krackan 1 vs Krackan 2 840M/820M.
    if is_amd_vendor {
        // RDNA4: Navi 48 -> gfx1201, Navi 44 -> gfx1200
        if ["DEV_7550", "DEV_7551", "DEV_7552"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1201");
        }
        if dev_upper.contains("DEV_7590") {
            return Some("device-gfx1200");
        }
        // RDNA3.5: Strix Halo -> gfx1151, Strix Point -> gfx1150, Krackan -> gfx1152, Krackan2 -> gfx1153
        if dev_upper.contains("DEV_1586") {
            return Some("device-gfx1151");
        }
        if dev_upper.contains("DEV_150E") {
            return Some("device-gfx1150");
        }
        if dev_upper.contains("DEV_1114") {
            return Some("device-gfx1152");
        }
        if dev_upper.contains("DEV_1902") {
            return Some("device-gfx1153");
        }
        // RDNA3: Navi 31 -> gfx1100, Navi 32 -> gfx1101, Navi 33 -> gfx1102, Phoenix/Hawk Point -> gfx1103
        if ["DEV_7448", "DEV_7449", "DEV_744A", "DEV_744B", "DEV_744C", "DEV_745E"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1100");
        }
        if ["DEV_7460", "DEV_7461", "DEV_7470", "DEV_747E"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1101");
        }
        if ["DEV_73F0", "DEV_7480", "DEV_7483", "DEV_7489", "DEV_7499", "DEV_749F"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1102");
        }
        if ["DEV_15BF", "DEV_15C8", "DEV_1900", "DEV_1901"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1103");
        }
        // RDNA2: Navi 21 -> gfx1030, Navi 22 -> gfx1031, Navi 23 -> gfx1032, Navi 24 -> gfx1034, Rembrandt -> gfx1035
        if ["DEV_73A1", "DEV_73A3", "DEV_73A5", "DEV_73AF", "DEV_73BF"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1030");
        }
        if dev_upper.contains("DEV_73DF") {
            return Some("device-gfx1031");
        }
        if ["DEV_73E1", "DEV_73E3", "DEV_73EF", "DEV_73FF"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1032");
        }
        if ["DEV_7421", "DEV_7422", "DEV_7423", "DEV_7424", "DEV_743F"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1034");
        }
        if ["DEV_1681", "DEV_164D"]
            .iter()
            .any(|id| dev_upper.contains(id))
        {
            return Some("device-gfx1035");
        }
    }

    // Reject legacy AMD families before matching marketing numbers (e.g. Radeon HD 7900 / 6800 / 5700,
    // FirePro V7900, RX Vega 64, RX 580/480 Polaris) so unsupported hardware stays on safe CPU fallback.
    if lower.contains(" hd ")
        || lower.contains("firepro")
        || lower.contains("mobility radeon")
        || lower.contains("vega")
        || lower.contains(" r5 ")
        || lower.contains(" r7 ")
        || lower.contains(" r9 ")
    {
        return None;
    }

    // RDNA4 (Navi 48 -> gfx1201, Navi 44 -> gfx1200)
    if lower.contains("9070") || lower.contains("r9700") || lower.contains("r9600") {
        return Some("device-gfx1201");
    }
    if lower.contains("9060") || lower.contains("9050") {
        return Some("device-gfx1200");
    }

    // RDNA3.5 (Strix/Gorgon Halo, Strix/Gorgon Point, Krackan)
    if lower.contains("8065s")
        || lower.contains("8060s")
        || lower.contains("8050s")
        || lower.contains("8040s")
    {
        return Some("device-gfx1151");
    }
    if lower.contains("890m") || lower.contains("880m") {
        return Some("device-gfx1150");
    }
    if lower.contains("860m") || lower.contains("840m") {
        return Some("device-gfx1152");
    }
    if lower.contains("820m") {
        return Some("device-gfx1153");
    }

    // RDNA3 (RX 7000 / PRO W7000 / 700M)
    if lower.contains("7900") || lower.contains("w7900") || lower.contains("w7800") {
        return Some("device-gfx1100");
    }
    // Check Navi 33 mobile RX 7700S before Navi 32 desktop RX 7700 / 7700 XT
    if lower.contains("7700s")
        || lower.contains("7650")
        || lower.contains("7600")
        || lower.contains("w7600")
        || lower.contains("w7500")
        || lower.contains("w7400")
    {
        return Some("device-gfx1102");
    }
    if lower.contains("7800")
        || lower.contains("7700")
        || lower.contains("w7700")
        || lower.contains("v710")
    {
        return Some("device-gfx1101");
    }
    if lower.contains("780m") || lower.contains("760m") || lower.contains("740m") {
        return Some("device-gfx1103");
    }

    // RDNA2 (RX 6000 / PRO W6000 / 600M - wheels available on stable.repo.amd.com/rocm/whl-next/)
    // Check Navi 23 mobile RX 6800S / 6700S and Navi 22 mobile RX 6800M / 6850M before desktop 6800 / 6700
    if lower.contains("6800s")
        || lower.contains("6700s")
        || lower.contains("6650")
        || lower.contains("6600")
        || lower.contains("w6600")
    {
        return Some("device-gfx1032");
    }
    if lower.contains("6850m")
        || lower.contains("6800m")
        || lower.contains("6750")
        || lower.contains("6700")
    {
        return Some("device-gfx1031");
    }
    if lower.contains("6950")
        || lower.contains("6900")
        || lower.contains("6800")
        || lower.contains("w6800")
        || lower.contains("v620")
    {
        return Some("device-gfx1030");
    }
    if lower.contains("6550")
        || lower.contains("6500")
        || lower.contains("6400")
        || lower.contains("6300")
    {
        return Some("device-gfx1034");
    }
    if lower.contains("680m") || lower.contains("660m") {
        return Some("device-gfx1035");
    }

    // RDNA1 (RX 5000 - wheels available on stable.repo.amd.com/rocm/whl-next/)
    if lower.contains("5700") || lower.contains("5600") {
        return Some("device-gfx1010");
    }
    if lower.contains("5500") || lower.contains("5300") || lower.contains("w5500") {
        return Some("device-gfx1012");
    }

    None
}

#[cfg_attr(not(windows), allow(dead_code))]
fn rocm_extra_rank(extra: &str) -> (u8, u8) {
    let is_discrete: u8 = if matches!(
        extra,
        "device-gfx1150"
            | "device-gfx1151"
            | "device-gfx1152"
            | "device-gfx1153"
            | "device-gfx1103"
            | "device-gfx1035"
    ) {
        0
    } else {
        1
    };
    let gen: u8 = if extra.starts_with("device-gfx12") {
        4
    } else if extra.starts_with("device-gfx115") {
        3
    } else if extra.starts_with("device-gfx110") {
        2
    } else if extra.starts_with("device-gfx103") {
        1
    } else {
        0
    };
    (is_discrete, gen)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_reg_sz_value<'a>(trimmed: &'a str, key: &str) -> Option<&'a str> {
    let rest = trimmed.strip_prefix(key)?;
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let (_, val) = rest.split_once("REG_SZ")?;
    let val = val.trim();
    (!val.is_empty()).then_some(val)
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn parse_windows_display_registry_for_rocm(stdout: &str) -> Option<(String, &'static str)> {
    let mut current_desc: Option<String> = None;
    let mut current_dev_id: Option<String> = None;
    let mut best: Option<((u8, u8), String, &'static str)> = None;

    let flush_adapter = |desc: Option<String>,
                         dev_id: Option<String>,
                         best: &mut Option<((u8, u8), String, &'static str)>| {
        let Some(name) = desc else { return };
        let Some(extra) = amd_rocm_gfx_extra_for_adapter(&name, dev_id.as_deref()) else {
            return;
        };
        let rank = rocm_extra_rank(extra);
        match best {
            None => *best = Some((rank, name, extra)),
            Some((prev_rank, _, _)) if rank > *prev_rank => {
                *best = Some((rank, name, extra));
            }
            _ => {}
        }
    };

    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("HKEY_") {
            flush_adapter(current_desc.take(), current_dev_id.take(), &mut best);
            continue;
        }
        if let Some(val) = parse_reg_sz_value(trimmed, "DriverDesc") {
            current_desc = Some(val.to_string());
        } else if let Some(val) = parse_reg_sz_value(trimmed, "MatchingDeviceId") {
            current_dev_id = Some(val.to_string());
        }
    }
    flush_adapter(current_desc, current_dev_id, &mut best);

    best.map(|(_, name, extra)| (name, extra))
}

#[cfg(windows)]
pub(crate) fn windows_amd_rocm_probe() -> Option<(String, &'static str)> {
    let mut cmd = Command::new("reg");
    apply_no_window(&mut cmd);
    cmd.args([
        "query",
        r"HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}",
        "/s",
    ]);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }

    parse_windows_display_registry_for_rocm(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(not(windows))]
pub(crate) fn windows_amd_rocm_probe() -> Option<(String, &'static str)> {
    None
}

/// AMD ROCm probe: Linux checks `/dev/kfd` + AMD DRM vendor; Windows checks supported Radeon display adapters.
pub(crate) fn rocm_gpu_probe() -> Option<String> {
    #[cfg(windows)]
    {
        if let Some((name, _)) = windows_amd_rocm_probe() {
            return Some(name);
        }
    }
    #[cfg(target_os = "linux")]
    {
        if !Path::new("/dev/kfd").exists() {
            return None;
        }
        if let Ok(entries) = std::fs::read_dir("/sys/class/drm") {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.starts_with("card") || name.contains('-') {
                    continue;
                }
                let vendor_path = entry.path().join("device").join("vendor");
                if let Ok(vendor) = std::fs::read_to_string(vendor_path) {
                    if vendor.trim().eq_ignore_ascii_case("0x1002") {
                        return Some("AMD GPU (ROCm)".to_string());
                    }
                }
            }
        }
    }
    None
}

/// Intel Arc / Xe XPU probe (Windows display registry / Linux DRM + render node).
pub(crate) fn intel_xpu_probe() -> Option<String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("reg");
        apply_no_window(&mut cmd);
        cmd.args([
            "query",
            r"HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}",
            "/s",
            "/v",
            "DriverDesc",
        ]);
        if let Ok(output) = cmd.output() {
            if output.status.success() {
                for line in String::from_utf8_lossy(&output.stdout).lines() {
                    let trimmed = line.trim();
                    if let Some((_, val)) = trimmed.split_once("REG_SZ") {
                        let desc = val.trim();
                        let lower = desc.to_ascii_lowercase();
                        if lower.contains("intel")
                            && (lower.contains("arc")
                                || lower.contains("xe")
                                || lower.contains("iris")
                                || lower.contains("graphics"))
                        {
                            return Some(desc.to_string());
                        }
                    }
                }
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        let has_render = std::fs::read_dir("/dev/dri")
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with("renderD"));
        if has_render {
            if let Ok(entries) = std::fs::read_dir("/sys/class/drm") {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if !name.starts_with("card") || name.contains('-') {
                        continue;
                    }
                    let vendor_path = entry.path().join("device").join("vendor");
                    if let Ok(vendor) = std::fs::read_to_string(vendor_path) {
                        if vendor.trim().eq_ignore_ascii_case("0x8086") {
                            return Some("Intel Arc / Xe (XPU)".to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

/// Recommended PyTorch backend for this machine.
pub(crate) fn detect_recommended_backend() -> (&'static str, GpuProbe, Option<String>) {
    let nvidia_probe = nvidia_gpu_probe();
    if nvidia_probe == GpuProbe::Detected {
        return ("cuda", nvidia_probe, nvidia_gpu_name());
    }
    if let Some(name) = rocm_gpu_probe() {
        return ("rocm", nvidia_probe, Some(name));
    }
    if let Some(name) = intel_xpu_probe() {
        return ("xpu", nvidia_probe, Some(name));
    }
    if mps_available() {
        return ("mps", nvidia_probe, Some("Apple Silicon (MPS)".to_string()));
    }
    ("cpu", nvidia_probe, None)
}

/// the cli's weights folder for the active ai location
pub(crate) fn cli_models_dir(app: &AppHandle) -> Option<PathBuf> {
    cli_models_dir_for_app(app)
}

/// where transformers keeps siglip 2 for the active ai location
pub(crate) fn scout_model_dir(app: &AppHandle) -> Option<PathBuf> {
    scout_model_dir_for_app(app)
}

/// total size under `path`; symlinks aren't followed, so hf snapshots aren't counted twice
pub(crate) fn dir_size_bytes(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            total += dir_size_bytes(&entry.path());
        } else {
            total += meta.len();
        }
    }
    total
}

pub(crate) fn compute_status(app: &AppHandle) -> Result<AiEnvStatus, String> {
    let uv_available = uv_binary(app).map(|p| p.is_file()).unwrap_or(false);
    let env_ready = ai_env_ready(app);

    let mut packs: HashMap<String, bool> =
        PACKS.iter().map(|p| (p.id.to_string(), false)).collect();
    let mut torch_version = None;
    let mut torch_variant = None;
    let mut env_cli_version = None;
    let mut status_error = None;
    let mut gpu_decode_installed = false;
    let mut env_python_version = None;

    if let Some(python) = status_python(app) {
        env_python_version = env_python_version_of(&python);
        // reported, not propagated: a `?` here made a broken uv look like a missing gpu
        match installed_distributions(app, &python) {
            Ok(installed) => {
                for pack in PACKS {
                    let ok = pack
                        .requires
                        .iter()
                        .all(|dist| has_required_dist(&installed, dist));
                    packs.insert(pack.id.to_string(), ok);
                }
                torch_version = installed.get("torch").cloned();
                let mps = mps_available();
                torch_variant = torch_version
                    .as_ref()
                    .map(|v| parse_torch_variant(v, mps).to_string());
                env_cli_version = installed.get("amverge").cloned();
                gpu_decode_installed = installed.contains_key("nelux");
                if env_cli_version.is_some() {
                    if let Err(e) = verify_amverge_import(&python) {
                        console_log("DEPS|status", &format!("corrupted ai env: {e}"));
                        for installed_flag in packs.values_mut() {
                            *installed_flag = false;
                        }
                        gpu_decode_installed = false;
                        status_error = Some(format!(
                            "AI environment is corrupted ({e}). Remove and reinstall the AI environment in Settings > Storage."
                        ));
                    }
                }
            }
            Err(e) => {
                console_log("DEPS|status", &format!("could not read packages: {e}"));
                status_error = Some(e);
            }
        }
    }

    let env_size_bytes = if env_ready {
        ai_env_dir(app).map(|dir| dir_size_bytes(&dir)).unwrap_or(0)
    } else {
        0
    };
    // everything else the ai features put on disk, which the old total left out
    let python_size_bytes = uv_python_dir(app).map(|dir| dir_size_bytes(&dir)).unwrap_or(0);
    let models_size_bytes = cli_models_dir(app).map(|dir| dir_size_bytes(&dir)).unwrap_or(0);
    let scout_model_size_bytes = scout_model_dir(app).map(|dir| dir_size_bytes(&dir)).unwrap_or(0);
    let ai_location = resolve_ai_location(app).ok();
    let ai_root_path = ai_location
        .as_ref()
        .map(|l| l.root.to_string_lossy().to_string())
        .unwrap_or_default();
    let ai_default_path = default_ai_root(app)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| ai_root_path.clone());
    let ai_custom_path = ai_location
        .and_then(|l| l.custom_path)
        .map(|p| p.to_string_lossy().to_string());

    let (recommended_backend, gpu_probe, gpu_name) = detect_recommended_backend();
    let gpu_available = recommended_backend != "cpu";

    Ok(AiEnvStatus {
        env_ready,
        uv_available,
        packs,
        torch_variant,
        torch_version,
        env_cli_version,
        bundled_cli_version: bundled_cli_version(app),
        gpu_available,
        gpu_probe,
        gpu_decode_supported: nvidia_compute_capability()
            .map(|cap| cap >= GPU_DECODE_MIN_COMPUTE)
            .unwrap_or(false),
        gpu_decode_installed,
        env_python_version,
        status_error,
        mps_available: mps_available(),
        env_size_bytes,
        python_size_bytes,
        models_size_bytes,
        scout_model_size_bytes,
        managed: !cfg!(debug_assertions),
        ai_root_path,
        ai_default_path,
        ai_custom_path,
        recommended_backend: recommended_backend.to_string(),
        gpu_name,
    })
}

#[cfg(test)]
mod disk_usage_tests {
    use super::*;
    use crate::utils::sidecar::{legacy_cli_models_dir, legacy_scout_model_dir};

    /// prints what settings > storage would report here; ignored since it reads real user folders
    #[test]
    #[ignore]
    fn print_disk_usage_on_this_machine() {
        let gb = |bytes: u64| bytes as f64 / (1024.0 * 1024.0 * 1024.0);
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let legacy = PathBuf::from(appdata).join("app.amverge");
            println!("pyenv        {:.2} GB", gb(dir_size_bytes(&legacy.join("pyenv"))));
            println!("python       {:.2} GB", gb(dir_size_bytes(&legacy.join("python"))));
        }
        let models = legacy_cli_models_dir().unwrap();
        println!("models       {:.2} GB  {}", gb(dir_size_bytes(&models)), models.display());
        let scout = legacy_scout_model_dir().unwrap();
        println!("scout model  {:.2} GB  {}", gb(dir_size_bytes(&scout)), scout.display());
    }

    #[test]
    fn parses_multi_vendor_torch_variants() {
        assert_eq!(parse_torch_variant("2.11.0+cu128", false), "cuda");
        assert_eq!(parse_torch_variant("2.14.0+cu130", false), "cuda");
        assert_eq!(parse_torch_variant("2.6.0+rocm6.2", false), "rocm");
        assert_eq!(parse_torch_variant("2.15.0+rocm10.2.0", false), "rocm");
        assert_eq!(parse_torch_variant("2.11.0+xpu", false), "xpu");
        assert_eq!(parse_torch_variant("2.11.0", true), "mps");
        assert_eq!(parse_torch_variant("2.11.0+cpu", true), "cpu");
        assert_eq!(parse_torch_variant("2.11.0", false), "cpu");
    }

    #[test]
    fn maps_windows_amd_adapters_to_therock_gfx_extras() {
        // RDNA4
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 9060 XT", Some("PCI\\VEN_1002&DEV_7590")),
            Some("device-gfx1200")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 9070 XT", Some("PCI\\VEN_1002&DEV_7550")),
            Some("device-gfx1201")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon AI PRO R9700", Some("PCI\\VEN_1002&DEV_7551")),
            Some("device-gfx1201")
        );

        // RDNA3.5 (including 8065S, 820M -> gfx1153, and PCI ID disambiguation for Krackan1 vs Krackan2)
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon 8065S Graphics", Some("PCI\\VEN_1002&DEV_1586")),
            Some("device-gfx1151")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon(TM) Graphics", Some("PCI\\VEN_1002&DEV_150E")),
            Some("device-gfx1150")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon 820M Graphics", None),
            Some("device-gfx1153")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon 840M Graphics", Some("PCI\\VEN_1002&DEV_1114")),
            Some("device-gfx1152")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon 840M Graphics", Some("PCI\\VEN_1002&DEV_1902")),
            Some("device-gfx1153")
        );

        // RDNA3 (including RX 7700S -> Navi 33 gfx1102, not Navi 32 gfx1101)
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 7900 XTX", Some("PCI\\VEN_1002&DEV_744C")),
            Some("device-gfx1100")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 7800 XT", Some("PCI\\VEN_1002&DEV_747E")),
            Some("device-gfx1101")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 7700S", None),
            Some("device-gfx1102")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon(TM) Graphics", Some("PCI\\VEN_1002&DEV_15BF")),
            Some("device-gfx1103")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon(TM) Graphics", Some("PCI\\VEN_1002&DEV_1901")),
            Some("device-gfx1103")
        );

        // RDNA2 (desktop + mobile Navi 22/23 disambiguation + PCI IDs)
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 6650 XT", Some("PCI\\VEN_1002&DEV_73EF")),
            Some("device-gfx1032")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 6800S", None),
            Some("device-gfx1032")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 6700S", None),
            Some("device-gfx1032")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 6800M", None),
            Some("device-gfx1031")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 6850M XT", None),
            Some("device-gfx1031")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX 6800 XT", Some("PCI\\VEN_1002&DEV_73BF")),
            Some("device-gfx1030")
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon(TM) Graphics", Some("PCI\\VEN_1002&DEV_1681")),
            Some("device-gfx1035")
        );
        // Non-AMD vendor sharing a hex device ID must not false-match AMD
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("Intel(R) Arc Graphics", Some("PCI\\VEN_8086&DEV_7590")),
            None
        );

        // Unsupported legacy AMD adapters and non-AMD cards must return None (safe CPU fallback)
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon(TM) Graphics", Some("PCI\\VEN_1002&DEV_164E")),
            None
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("Radeon RX 580 Series", Some("PCI\\VEN_1002&DEV_67DF")),
            None
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon RX Vega 64", Some("PCI\\VEN_1002&DEV_687F")),
            None
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD Radeon HD 7900 Series", Some("PCI\\VEN_1002&DEV_6798")),
            None
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("AMD FirePro V7900", Some("PCI\\VEN_1002&DEV_6704")),
            None
        );
        assert_eq!(
            amd_rocm_gfx_extra_for_adapter("NVIDIA GeForce RTX 4070", Some("PCI\\VEN_10DE&DEV_2786")),
            None
        );
    }

    #[test]
    fn parses_windows_display_registry_preferring_discrete_and_newer_amd_gpu() {
        let reg_output = r"
HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0000
    DriverDesc    REG_SZ    AMD Radeon 780M Graphics
    MatchingDeviceId    REG_SZ    PCI\VEN_1002&DEV_15BF&SUBSYS_00000000

HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0001
    DriverDesc    REG_SZ    AMD Radeon RX 6650 XT
    MatchingDeviceId    REG_SZ    PCI\VEN_1002&DEV_73EF&SUBSYS_00000000

HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0002
    DriverDesc    REG_SZ    AMD Radeon RX 9060 XT
    MatchingDeviceId    REG_SZ    PCI\VEN_1002&DEV_7590&SUBSYS_00000000
    FakeDriverDesc    REG_SZ    Radeon RX 580 Series

HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0002\UMD
    OtherKey    REG_SZ    1
";
        assert_eq!(
            parse_windows_display_registry_for_rocm(reg_output),
            Some(("AMD Radeon RX 9060 XT".to_string(), "device-gfx1200"))
        );

        let unsupported_only = r"
HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0000
    DriverDesc    REG_SZ    Radeon RX 580 Series
    MatchingDeviceId    REG_SZ    PCI\VEN_1002&DEV_67DF
";
        assert_eq!(parse_windows_display_registry_for_rocm(unsupported_only), None);
    }

    #[test]
    fn onnxruntime_directml_satisfies_onnxruntime_pack_requirements() {
        let mut installed = HashMap::new();
        installed.insert("torch".to_string(), "2.15.0+rocm10.2.0".to_string());
        installed.insert("spandrel".to_string(), "0.4.2".to_string());
        installed.insert("onnxruntime-directml".to_string(), "1.24.4".to_string());
        installed.insert("opencv-python-headless".to_string(), "4.11.0".to_string());

        let upscale = super::super::packs::pack_by_id("upscale").unwrap();
        assert!(upscale.requires.iter().all(|d| has_required_dist(&installed, d)));
        assert!(!has_required_dist(&installed, "scipy"));
    }

    #[test]
    fn uv_env_enables_automatic_python_downloads_and_isolates_config() {
        let mut cmd = Command::new("uv");
        apply_uv_env(
            &mut cmd,
            Path::new("/tmp/amverge-python"),
            Path::new("/tmp/amverge-cache"),
        );
        let envs: HashMap<String, Option<String>> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().to_string(),
                    v.map(|val| val.to_string_lossy().to_string()),
                )
            })
            .collect();
        assert_eq!(
            envs.get("UV_PYTHON_PREFERENCE").and_then(|v| v.as_deref()),
            Some("only-managed")
        );
        assert_eq!(
            envs.get("UV_PYTHON_DOWNLOADS").and_then(|v| v.as_deref()),
            Some("automatic")
        );
        assert_eq!(
            envs.get("UV_NO_CONFIG").and_then(|v| v.as_deref()),
            Some("1")
        );
    }
}
