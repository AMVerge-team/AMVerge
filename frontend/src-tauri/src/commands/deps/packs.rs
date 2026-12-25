/// every pack shares this env (gpu decode needs 3.13, below)
pub(crate) const AI_ENV_PYTHON_VERSION: &str = "3.12";

/// cuda wheel index used when an nvidia gpu is present
pub(crate) const TORCH_CUDA_INDEX: &str = "https://download.pytorch.org/whl/cu128";

/// cpu-only wheel index (prevents pypi from pulling linux/default cuda torch + nvidia-* deps)
#[cfg(not(target_os = "macos"))]
pub(crate) const TORCH_CPU_INDEX: &str = "https://download.pytorch.org/whl/cpu";

/// rocm wheel index used on linux amd gpus when `/dev/kfd` is present
#[cfg(not(windows))]
pub(crate) const TORCH_ROCM_INDEX: &str = "https://download.pytorch.org/whl/rocm6.2";

/// rocm wheel index used on windows amd gpus (TheRock multi-arch python 3.12 wheels)
#[cfg(windows)]
pub(crate) const TORCH_ROCM_WIN_INDEX: &str = "https://stable.repo.amd.com/rocm/whl-next/";

/// pinned windows rocm torch/torchvision release matching python 3.12 on `stable.repo.amd.com/rocm/whl-next/`
pub(crate) const TORCH_PIN_ROCM_WIN: &str = "2.15.0+rocm10.2.0";
pub(crate) const TORCHVISION_PIN_ROCM_WIN: &str = "0.29.2+rocm10.2.0";

/// Alternative distribution names that provide the same importable package.
/// On Windows, `onnxruntime-directml` (and `onnxruntime-gpu`) replace `onnxruntime`
/// in site-packages while exposing the same `onnxruntime` module.
pub(crate) fn dist_alternatives(dist: &str) -> &'static [&'static str] {
    if dist.eq_ignore_ascii_case("onnxruntime") {
        &["onnxruntime", "onnxruntime-directml", "onnxruntime-gpu"]
    } else {
        &[]
    }
}

pub(crate) fn has_required_dist(
    installed: &std::collections::HashMap<String, String>,
    dist: &str,
) -> bool {
    let lower = dist.to_lowercase();
    if installed.contains_key(&lower) {
        return true;
    }
    dist_alternatives(&lower)
        .iter()
        .any(|alt| installed.contains_key(*alt))
}

pub(crate) fn installed_dist_names_for<'a>(
    installed: &std::collections::HashMap<String, String>,
    dist: &'a str,
) -> Vec<&'a str> {
    let alts = dist_alternatives(dist);
    if !alts.is_empty() {
        return alts
            .iter()
            .copied()
            .filter(|alt| installed.contains_key(*alt))
            .collect();
    }
    if installed.contains_key(&dist.to_lowercase()) {
        vec![dist]
    } else {
        Vec::new()
    }
}

/// If an alternative `onnxruntime` package (`onnxruntime-directml` / `onnxruntime-gpu`) is installed
/// without plain `onnxruntime`, return `(dist_name, version)` so installs/updates can restore it if
/// `amverge` metadata pulls plain `onnxruntime` over `site-packages/onnxruntime/`.
pub(crate) fn preserved_onnxruntime_alt(
    installed: &std::collections::HashMap<String, String>,
) -> Option<(&'static str, String)> {
    if installed.contains_key("onnxruntime") {
        return None;
    }
    for &alt in &["onnxruntime-directml", "onnxruntime-gpu"] {
        if let Some(ver) = installed.get(alt) {
            return Some((alt, ver.clone()));
        }
    }
    None
}

/// intel xpu wheel index used on intel arc / xe gpus (windows & linux)
pub(crate) const TORCH_XPU_INDEX: &str = "https://download.pytorch.org/whl/xpu";

// gpu decode (Nelux/NVDEC): opt-in, because cu130 drops every pre-turing gpu

/// nelux ships no wheels below this
pub(crate) const AI_ENV_PYTHON_VERSION_GPU_DECODE: &str = "3.13";

/// the only index carrying a torch new enough for nelux (cu128 stops at 2.11)
pub(crate) const TORCH_CUDA_INDEX_GPU_DECODE: &str = "https://download.pytorch.org/whl/cu130";

/// pinned, not a floor: nelux checks torch's minor on import and refuses a mismatch
pub(crate) const TORCH_PIN_GPU_DECODE: &str = "torch==2.14.*";

/// built for torch 2.14; 0.21 fixed a read_frame deadlock 0.18 hit at random on long 10-bit hevc
/// its metadata names no torch, so move both pins together
pub(crate) const NELUX_PIN_GPU_DECODE: &str = "nelux==0.21.*";

/// turing; read from `nvidia-smi --query-gpu=compute_cap`, so no torch needed
pub(crate) const GPU_DECODE_MIN_COMPUTE: f32 = 7.5;

/// both from the cuda index: torchvision is abi-locked to its torch build
pub(crate) const TORCH_FAMILY: &[&str] = &["torch", "torchvision"];

/// one ai capability: its amverge extra, and the distributions that prove it
pub(crate) struct Pack {
    pub(crate) id: &'static str,
    pub(crate) extra: &'static str,
    /// distribution names (as `uv pip list` reports them) that must all be present
    pub(crate) requires: &'static [&'static str],
}

pub(crate) const PACKS: &[Pack] = &[
    Pack {
        id: "ml",
        extra: "ml",
        requires: &["torch", "transnetv2-pytorch"],
    },
    Pack {
        id: "depth",
        extra: "depth",
        // the model code is vendored in amverge (>= 0.10), so it has no distribution of its own
        requires: &["torch", "torchvision", "opencv-python-headless"],
    },
    Pack {
        id: "scout",
        extra: "scout",
        requires: &["torch", "transformers", "pillow"],
    },
    Pack {
        id: "upscale",
        extra: "upscale",
        requires: &["torch", "spandrel", "onnxruntime", "opencv-python-headless"],
    },
    Pack {
        id: "vocals",
        extra: "vocals",
        requires: &["onnxruntime", "scipy"],
    },
    Pack {
        id: "characters",
        extra: "characters",
        requires: &["onnxruntime", "pillow", "opencv-python-headless"],
    },
];

pub(crate) static ALL_PACK: Pack = Pack {
    id: "all",
    extra: "ml,depth,scout,upscale,vocals,characters",
    requires: &[
        "torch",
        "torchvision",
        "transnetv2-pytorch",
        "transformers",
        "pillow",
        "spandrel",
        "onnxruntime",
        "scipy",
        "opencv-python-headless",
    ],
};

pub(crate) fn pack_by_id(id: &str) -> Result<&'static Pack, String> {
    if id == "all" {
        return Ok(&ALL_PACK);
    }
    PACKS
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("Unknown AI pack: {id}"))
}
