use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::utils::process::apply_no_window;

use super::types::{GpuEncoderCapabilitiesPayload, NvidiaEncoderDetectionPayload};

#[cfg(target_os = "macos")]
const GPU_BACKEND_PRIORITY: [&str; 5] = ["videotoolbox", "nvidia", "amd", "intel", "vaapi"];
#[cfg(target_os = "linux")]
const GPU_BACKEND_PRIORITY: [&str; 5] = ["nvidia", "vaapi", "intel", "amd", "videotoolbox"];
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
const GPU_BACKEND_PRIORITY: [&str; 5] = ["nvidia", "amd", "intel", "videotoolbox", "vaapi"];
const NVIDIA_MAX_PARALLEL_EXPORTS: u8 = 12;
const VIDEOTOOLBOX_MAX_PARALLEL_EXPORTS: u8 = 4;
const OTHER_GPU_MAX_PARALLEL_EXPORTS: u8 = 1;

fn backend_encoder_name(backend: &str, family: &str) -> Option<&'static str> {
    match (backend, family) {
        ("nvidia", "h264") => Some("h264_nvenc"),
        ("nvidia", "h265") => Some("hevc_nvenc"),
        ("nvidia", "av1") => Some("av1_nvenc"),
        ("amd", "h264") => Some("h264_amf"),
        ("amd", "h265") => Some("hevc_amf"),
        ("amd", "av1") => Some("av1_amf"),
        ("intel", "h264") => Some("h264_qsv"),
        ("intel", "h265") => Some("hevc_qsv"),
        ("intel", "av1") => Some("av1_qsv"),
        ("videotoolbox", "h264") => Some("h264_videotoolbox"),
        ("videotoolbox", "h265") => Some("hevc_videotoolbox"),
        ("videotoolbox", "prores") => Some("prores_videotoolbox"),
        ("vaapi", "h264") => Some("h264_vaapi"),
        ("vaapi", "h265") => Some("hevc_vaapi"),
        ("vaapi", "av1") => Some("av1_vaapi"),
        _ => None,
    }
}

fn max_parallel_exports_for_backend(backend: &str, has_gpu_encoder: bool) -> u8 {
    if !has_gpu_encoder {
        return 1;
    }
    match backend {
        "nvidia" => NVIDIA_MAX_PARALLEL_EXPORTS,
        "videotoolbox" => VIDEOTOOLBOX_MAX_PARALLEL_EXPORTS,
        _ => OTHER_GPU_MAX_PARALLEL_EXPORTS,
    }
}

fn parse_available_video_encoders(stdout: &str) -> HashSet<String> {
    let mut encoders = HashSet::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let mut parts = trimmed.split_whitespace();
        let flags = parts.next().unwrap_or_default();
        let encoder = parts.next().unwrap_or_default();

        let looks_like_encoder_name = encoder
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_');

        if flags.len() == 6 && flags.contains('V') && looks_like_encoder_name {
            encoders.insert(encoder.to_string());
        }
    }

    encoders
}

fn collect_vaapi_render_devices(override_dev: Option<&str>, dri_dir: &Path) -> Vec<String> {
    let mut devices = Vec::new();
    if let Some(dev) = override_dev.map(str::trim).filter(|s| !s.is_empty()) {
        devices.push(dev.to_string());
    }
    let mut scanned: Vec<String> = std::fs::read_dir(dri_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            name.starts_with("renderD")
                .then(|| entry.path().to_string_lossy().into_owned())
        })
        .collect();
    scanned.sort();
    if scanned.is_empty() {
        let default_dev = dri_dir.join("renderD128");
        if default_dev.exists() {
            scanned.push(default_dev.to_string_lossy().into_owned());
        }
    }
    for dev in scanned {
        if !devices.contains(&dev) {
            devices.push(dev);
        }
    }
    devices
}

fn vaapi_render_devices() -> Vec<String> {
    let override_dev = std::env::var("AMVERGE_VAAPI_DEVICE").ok();
    collect_vaapi_render_devices(override_dev.as_deref(), Path::new("/dev/dri"))
}

fn build_encoder_probe_args<'a>(encoder: &'a str, vaapi_device: Option<&'a str>) -> Vec<&'a str> {
    let mut args = vec!["-hide_banner", "-loglevel", "error"];
    if let Some(device) = vaapi_device {
        args.extend(["-vaapi_device", device]);
    }
    args.extend([
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:r=1",
        "-frames:v",
        "1",
        "-an",
    ]);
    if vaapi_device.is_some() {
        args.extend(["-vf", "format=nv12,hwupload", "-c:v", encoder]);
    } else if encoder == "prores_videotoolbox" {
        args.extend(["-c:v", encoder]);
    } else {
        let pix_fmt = if encoder.ends_with("_qsv") { "nv12" } else { "yuv420p" };
        args.extend(["-c:v", encoder, "-pix_fmt", pix_fmt]);
    }
    args.extend(["-f", "null", "-"]);
    args
}

fn run_encoder_probe(ffmpeg_path: &Path, args: &[&str]) -> bool {
    let mut cmd = Command::new(ffmpeg_path);
    apply_no_window(&mut cmd);
    cmd.args(args);
    matches!(crate::utils::process::output_bound(&mut cmd), Ok(out) if out.status.success())
}

fn probe_encoder_available(ffmpeg_path: &Path, encoder: &str) -> bool {
    if encoder.ends_with("_vaapi") {
        return vaapi_render_devices()
            .iter()
            .any(|dev| run_encoder_probe(ffmpeg_path, &build_encoder_probe_args(encoder, Some(dev))));
    }
    run_encoder_probe(ffmpeg_path, &build_encoder_probe_args(encoder, None))
}

fn build_gpu_encoder_capabilities(
    available_video_encoders: HashSet<String>,
    mut probe: impl FnMut(&str) -> bool,
) -> GpuEncoderCapabilitiesPayload {
    let mut available_backends: Vec<&'static str> = Vec::new();
    let mut backend_encoders: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut h264_encoder: Option<String> = None;

    for backend in GPU_BACKEND_PRIORITY {
        let Some(encoder) = backend_encoder_name(backend, "h264") else {
            continue;
        };
        if !available_video_encoders.contains(encoder) {
            continue;
        }
        if probe(encoder) {
            if h264_encoder.is_none() {
                h264_encoder = Some(encoder.to_string());
            }
            available_backends.push(backend);
            backend_encoders.insert(backend.to_string(), vec![encoder.to_string()]);
        }
    }

    let preferred_backend = available_backends
        .first()
        .copied()
        .unwrap_or("none")
        .to_string();

    for &backend in &available_backends {
        for family in ["h265", "av1", "prores"] {
            let Some(name) = backend_encoder_name(backend, family) else {
                continue;
            };
            if available_video_encoders.contains(name) && probe(name) {
                backend_encoders
                    .entry(backend.to_string())
                    .or_default()
                    .push(name.to_string());
            }
        }
    }

    let select_probed_encoder = |family: &str| -> Option<String> {
        for &backend in &available_backends {
            let Some(name) = backend_encoder_name(backend, family) else {
                continue;
            };
            if backend_encoders
                .get(backend)
                .is_some_and(|list| list.iter().any(|enc| enc == name))
            {
                return Some(name.to_string());
            }
        }
        None
    };

    let h265_encoder = select_probed_encoder("h265");
    let av1_encoder = select_probed_encoder("av1");
    let prores_encoder = select_probed_encoder("prores");
    let has_gpu_encoder = h264_encoder.is_some()
        || h265_encoder.is_some()
        || av1_encoder.is_some()
        || prores_encoder.is_some();

    let max_parallel_exports =
        max_parallel_exports_for_backend(&preferred_backend, has_gpu_encoder);

    let mut available_video_encoders_sorted =
        available_video_encoders.into_iter().collect::<Vec<_>>();
    available_video_encoders_sorted.sort();

    GpuEncoderCapabilitiesPayload {
        has_gpu_encoder,
        preferred_backend,
        available_backends: available_backends.into_iter().map(str::to_string).collect(),
        available_video_encoders: available_video_encoders_sorted,
        backend_encoders,
        h264_encoder,
        h265_encoder,
        av1_encoder,
        prores_encoder,
        max_parallel_exports,
    }
}

#[cfg(any(not(target_os = "macos"), test))]
fn infer_nvidia_profile_from_name(gpu_name: &str) -> String {
    let name = gpu_name.trim().to_ascii_lowercase();
    if !name.contains("nvidia") {
        return "unsupported".to_string();
    }
    if name.contains("rtx 50") || name.contains("blackwell") {
        return "blackwell".to_string();
    }
    if name.contains("rtx 40")
        || name.contains(" ada")
        || name.contains(" l40")
        || name.contains(" l4")
    {
        return "ada".to_string();
    }
    if name.contains("rtx 30")
        || name.contains("rtx a2000")
        || name.contains("rtx a3000")
        || name.contains("rtx a4000")
        || name.contains("rtx a4500")
        || name.contains("rtx a5000")
        || name.contains("rtx a5500")
        || name.contains("rtx a6000")
        || name.contains("a10")
        || name.contains("a16")
        || name.contains("a2")
        || name.contains("a30")
        || name.contains("a40")
        || name.contains("ampere")
    {
        return "ampere".to_string();
    }
    if name.contains("rtx 20")
        || name.contains("gtx 16")
        || name.contains("titan rtx")
        || name.contains("quadro rtx")
        || name.contains("t4")
        || name.contains("turing")
    {
        return "turing".to_string();
    }
    if name.contains("gtx 10")
        || name.contains("p40")
        || name.contains("p4")
        || name.contains("pascal")
    {
        return "pascal".to_string();
    }
    if name.contains("gtx 9") || name.contains("maxwell") {
        return "maxwell_2".to_string();
    }
    "unknown".to_string()
}

pub(super) async fn detect_gpu_encoder_capabilities_inner(
    ffmpeg_path: PathBuf,
) -> Result<GpuEncoderCapabilitiesPayload, String> {
    let probe = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ffmpeg_path);
        apply_no_window(&mut cmd);
        let output = crate::utils::process::output_bound(cmd.args(["-hide_banner", "-encoders"]))?;

        if !output.status.success() {
            return Ok::<GpuEncoderCapabilitiesPayload, std::io::Error>(
                GpuEncoderCapabilitiesPayload::default(),
            );
        }

        let raw = String::from_utf8_lossy(&output.stdout);
        let available_video_encoders = parse_available_video_encoders(&raw);
        let capabilities = build_gpu_encoder_capabilities(available_video_encoders, |encoder| {
            probe_encoder_available(&ffmpeg_path, encoder)
        });

        Ok::<GpuEncoderCapabilitiesPayload, std::io::Error>(capabilities)
    })
    .await
    .map_err(|e| format!("ffmpeg encoder probe task panicked: {e}"))?;

    probe.map_err(|e| format!("Failed to probe ffmpeg encoders: {e}"))
}

#[cfg(not(target_os = "macos"))]
fn nvidia_smi_candidates() -> Vec<std::path::PathBuf> {
    #[allow(unused_mut)]
    let mut out = vec![std::path::PathBuf::from("nvidia-smi")];

    #[cfg(windows)]
    {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        out.push(
            std::path::PathBuf::from(system_root)
                .join("System32")
                .join("nvidia-smi.exe"),
        );
        for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Ok(dir) = std::env::var(var) {
                out.push(
                    std::path::PathBuf::from(dir)
                        .join("NVIDIA Corporation")
                        .join("NVSMI")
                        .join("nvidia-smi.exe"),
                );
            }
        }
    }

    out
}

#[cfg(target_os = "macos")]
pub(super) async fn detect_nvidia_encoder_profile_inner(
) -> Result<NvidiaEncoderDetectionPayload, String> {
    Ok(NvidiaEncoderDetectionPayload {
        has_nvidia_gpu: false,
        gpu_name: None,
        profile: "unsupported".to_string(),
    })
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn detect_nvidia_encoder_profile_inner(
) -> Result<NvidiaEncoderDetectionPayload, String> {
    let probe = tokio::task::spawn_blocking(|| {
        for exe in nvidia_smi_candidates() {
            let mut cmd = Command::new(&exe);
            apply_no_window(&mut cmd);
            if let Ok(output) = cmd
                .args(["--query-gpu=name", "--format=csv,noheader"])
                .output()
            {
                if output.status.success() {
                    return Some(output);
                }
            }
        }
        None
    })
    .await
    .map_err(|e| format!("nvidia-smi task panicked: {e}"))?;

    let output = match probe {
        Some(output) => output,
        None => {
            return Ok(NvidiaEncoderDetectionPayload {
                has_nvidia_gpu: false,
                gpu_name: None,
                profile: "unsupported".to_string(),
            });
        }
    };

    let raw = String::from_utf8_lossy(&output.stdout);
    let gpu_name = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.split(',').next().unwrap_or(line).trim().to_string());

    if let Some(name) = gpu_name {
        let profile = infer_nvidia_profile_from_name(&name);
        Ok(NvidiaEncoderDetectionPayload {
            has_nvidia_gpu: !matches!(profile.as_str(), "unsupported"),
            gpu_name: Some(name),
            profile,
        })
    } else {
        Ok(NvidiaEncoderDetectionPayload {
            has_nvidia_gpu: false,
            gpu_name: None,
            profile: "unsupported".to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encoder_set(names: &[&str]) -> HashSet<String> {
        names.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn cpu_only_host_does_not_fall_back_to_listed_backends() {
        let listed = encoder_set(&[
            "h264_nvenc",
            "hevc_nvenc",
            "av1_nvenc",
            "h264_amf",
            "h264_qsv",
            "h264_vaapi",
        ]);
        let caps = build_gpu_encoder_capabilities(listed, |_| false);

        assert!(!caps.has_gpu_encoder);
        assert_eq!(caps.preferred_backend, "none");
        assert!(caps.available_backends.is_empty());
        assert_eq!(caps.h264_encoder, None);
        assert_eq!(caps.h265_encoder, None);
        assert_eq!(caps.av1_encoder, None);
        assert_eq!(caps.max_parallel_exports, 1);
    }

    #[test]
    fn probes_h265_and_av1_before_advertising_them() {
        let listed = encoder_set(&["h264_nvenc", "hevc_nvenc", "av1_nvenc"]);
        let mut probed: Vec<String> = Vec::new();
        let caps = build_gpu_encoder_capabilities(listed, |enc| {
            probed.push(enc.to_string());
            matches!(enc, "h264_nvenc" | "hevc_nvenc")
        });

        assert!(caps.has_gpu_encoder);
        assert_eq!(caps.preferred_backend, "nvidia");
        assert_eq!(caps.available_backends, vec!["nvidia"]);
        assert_eq!(caps.h264_encoder.as_deref(), Some("h264_nvenc"));
        assert_eq!(caps.h265_encoder.as_deref(), Some("hevc_nvenc"));
        assert_eq!(caps.av1_encoder, None);
        assert_eq!(caps.max_parallel_exports, NVIDIA_MAX_PARALLEL_EXPORTS);
        assert_eq!(probed, vec!["h264_nvenc", "hevc_nvenc", "av1_nvenc"]);
    }

    #[test]
    fn av1_falls_through_to_secondary_validated_backend() {
        let listed = encoder_set(&[
            "h264_nvenc",
            "hevc_nvenc",
            "av1_nvenc",
            "h264_qsv",
            "hevc_qsv",
            "av1_qsv",
        ]);
        let caps = build_gpu_encoder_capabilities(listed, |enc| {
            matches!(
                enc,
                "h264_nvenc" | "hevc_nvenc" | "h264_qsv" | "hevc_qsv" | "av1_qsv"
            )
        });

        assert_eq!(caps.available_backends, vec!["nvidia", "intel"]);
        assert_eq!(caps.h264_encoder.as_deref(), Some("h264_nvenc"));
        assert_eq!(caps.h265_encoder.as_deref(), Some("hevc_nvenc"));
        assert_eq!(caps.av1_encoder.as_deref(), Some("av1_qsv"));
        assert_eq!(
            caps.backend_encoders.get("nvidia").map(Vec::as_slice),
            Some(&["h264_nvenc".to_string(), "hevc_nvenc".to_string()][..])
        );
        assert_eq!(
            caps.backend_encoders.get("intel").map(Vec::as_slice),
            Some(&["h264_qsv".to_string(), "hevc_qsv".to_string(), "av1_qsv".to_string()][..])
        );
    }

    #[test]
    fn videotoolbox_allows_parallel_exports_probes_prores_and_omits_av1() {
        assert_eq!(backend_encoder_name("videotoolbox", "av1"), None);
        assert_eq!(
            backend_encoder_name("videotoolbox", "prores"),
            Some("prores_videotoolbox")
        );
        let prores_args = build_encoder_probe_args("prores_videotoolbox", None);
        assert!(!prores_args.contains(&"-pix_fmt"));

        let listed = encoder_set(&[
            "h264_videotoolbox",
            "hevc_videotoolbox",
            "prores_videotoolbox",
            "av1_videotoolbox",
        ]);
        let caps = build_gpu_encoder_capabilities(listed, |enc| {
            matches!(
                enc,
                "h264_videotoolbox" | "hevc_videotoolbox" | "prores_videotoolbox"
            )
        });

        assert!(caps.has_gpu_encoder);
        assert_eq!(caps.preferred_backend, "videotoolbox");
        assert_eq!(caps.h264_encoder.as_deref(), Some("h264_videotoolbox"));
        assert_eq!(caps.h265_encoder.as_deref(), Some("hevc_videotoolbox"));
        assert_eq!(caps.prores_encoder.as_deref(), Some("prores_videotoolbox"));
        assert_eq!(caps.av1_encoder, None);
        assert_eq!(
            caps.backend_encoders.get("videotoolbox").map(Vec::as_slice),
            Some(
                &[
                    "h264_videotoolbox".to_string(),
                    "hevc_videotoolbox".to_string(),
                    "prores_videotoolbox".to_string(),
                ][..]
            )
        );
        assert_eq!(caps.max_parallel_exports, VIDEOTOOLBOX_MAX_PARALLEL_EXPORTS);
    }

    #[test]
    fn vaapi_probe_args_include_device_and_hwupload() {
        for encoder in ["h264_vaapi", "hevc_vaapi", "av1_vaapi"] {
            let args = build_encoder_probe_args(encoder, Some("/dev/dri/renderD128"));
            let has_device = args
                .windows(2)
                .any(|w| w[0] == "-vaapi_device" && w[1] == "/dev/dri/renderD128");
            let has_hwupload = args
                .windows(2)
                .any(|w| w[0] == "-vf" && w[1] == "format=nv12,hwupload");
            assert!(has_device, "{encoder} must pass -vaapi_device");
            assert!(has_hwupload, "{encoder} must pass -vf format=nv12,hwupload");
            assert!(!args.contains(&"-pix_fmt"), "{encoder} must not force software pix_fmt");
        }

        let nv_args = build_encoder_probe_args("h264_nvenc", None);
        assert!(!nv_args.contains(&"-vaapi_device"));
        assert!(nv_args.windows(2).any(|w| w[0] == "-pix_fmt" && w[1] == "yuv420p"));

        let qsv_args = build_encoder_probe_args("h264_qsv", None);
        assert!(qsv_args.windows(2).any(|w| w[0] == "-pix_fmt" && w[1] == "nv12"));
    }

    #[test]
    fn vaapi_device_override_takes_priority() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("renderD128"), b"").unwrap();
        std::fs::write(dir.path().join("renderD129"), b"").unwrap();
        let d128 = dir.path().join("renderD128").to_string_lossy().into_owned();
        let d129 = dir.path().join("renderD129").to_string_lossy().into_owned();

        assert_eq!(collect_vaapi_render_devices(Some(&d129), dir.path()), vec![d129.clone(), d128.clone()]);
        assert_eq!(collect_vaapi_render_devices(None, dir.path()), vec![d128, d129]);
    }

    #[test]
    fn infers_nvidia_architectures() {
        assert_eq!(infer_nvidia_profile_from_name("NVIDIA GeForce RTX 4090"), "ada");
        assert_eq!(infer_nvidia_profile_from_name("NVIDIA GeForce RTX 3080"), "ampere");
        assert_eq!(infer_nvidia_profile_from_name("Apple M4 Max"), "unsupported");
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn macos_skips_nvidia_smi() {
        let detected = detect_nvidia_encoder_profile_inner().await.unwrap();
        assert!(!detected.has_nvidia_gpu);
        assert_eq!(detected.gpu_name, None);
        assert_eq!(detected.profile, "unsupported");
    }
}
