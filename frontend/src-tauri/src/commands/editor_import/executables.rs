use std::fs;
use std::path::{Path, PathBuf};

/// Version-aware sort key so numeric years/versions order naturally (e.g. `2026` > `CC 2019`)
/// and stable releases sort ahead of beta builds for the same version.
pub(crate) fn adobe_version_sort_key(name: &str) -> (Vec<u32>, bool, String) {
    let lower = name.to_ascii_lowercase();
    let stem = lower.strip_suffix(".app").unwrap_or(&lower);
    let mut nums = Vec::new();
    let mut current: Option<u32> = None;
    for ch in stem.chars() {
        if let Some(digit) = ch.to_digit(10) {
            current = Some(current.unwrap_or(0).saturating_mul(10).saturating_add(digit));
        } else if let Some(num) = current.take() {
            nums.push(num);
        }
    }
    if let Some(num) = current {
        nums.push(num);
    }
    let is_stable = !stem.contains("beta");
    (nums, is_stable, stem.to_string())
}

#[cfg(target_os = "windows")]
pub(crate) fn resolve_afterfx_executable() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("AMVERGE_AFTERFX_PATH") {
        let path = PathBuf::from(custom);
        if path.exists() {
            return Some(path);
        }
    }

    find_latest_adobe_executable(
        "Adobe After Effects",
        Path::new("Support Files").join("AfterFX.exe"),
    )
}

#[cfg(target_os = "macos")]
pub(crate) fn resolve_afterfx_executable() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("AMVERGE_AFTERFX_PATH") {
        if let Some(bundle) = normalize_macos_afterfx_override(Path::new(custom.trim())) {
            return Some(bundle);
        }
    }

    let mut roots = vec![PathBuf::from("/Applications")];
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() {
            roots.push(PathBuf::from(home).join("Applications"));
        }
    }
    find_latest_macos_afterfx_in(&roots)
}

#[cfg(any(target_os = "macos", test))]
fn is_macos_afterfx_bundle(path: &Path) -> bool {
    if !path.is_dir() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.starts_with("adobe after effects")
        && lower.ends_with(".app")
        && !lower.contains("render engine")
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn normalize_macos_afterfx_override(path: &Path) -> Option<PathBuf> {
    if path.as_os_str().is_empty() || !path.exists() {
        return None;
    }
    for ancestor in path.ancestors() {
        if ancestor.is_dir()
            && ancestor
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("app"))
                .unwrap_or(false)
        {
            return Some(ancestor.to_path_buf());
        }
    }
    find_latest_macos_afterfx_in(&[path.to_path_buf()])
}

fn path_version_key(path: &Path) -> (Vec<u32>, bool, String) {
    adobe_version_sort_key(path.file_name().and_then(|n| n.to_str()).unwrap_or_default())
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn find_latest_macos_afterfx_in(roots: &[PathBuf]) -> Option<PathBuf> {
    roots
        .iter()
        .filter_map(|root| fs::read_dir(root).ok())
        .flatten()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.is_dir()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.to_ascii_lowercase().starts_with("adobe after effects"))
        })
        .flat_map(|p| {
            if is_macos_afterfx_bundle(&p) {
                vec![p]
            } else {
                fs::read_dir(&p)
                    .ok()
                    .into_iter()
                    .flatten()
                    .filter_map(|c| c.ok().map(|c| c.path()))
                    .filter(|c| is_macos_afterfx_bundle(c))
                    .collect()
            }
        })
        .max_by(|a, b| path_version_key(a).cmp(&path_version_key(b)))
}

#[cfg(target_os = "windows")]
pub(crate) fn resolve_premier_pro_executable() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("AMVERGE_PREMIERE_PATH") {
        let path = PathBuf::from(custom);
        if path.exists() {
            return Some(path);
        }
    }

    find_latest_adobe_executable(
        "Adobe Premiere Pro",
        PathBuf::from("Adobe Premiere Pro.exe"),
    )
}

#[cfg(target_os = "windows")]
pub(crate) fn resolve_davinci_executable() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("AMVERGE_RESOLVE_PATH") {
        let path = PathBuf::from(custom);
        if path.exists() {
            return Some(path);
        }
    }

    let mut candidates = vec![
        PathBuf::from(r"C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe"),
        PathBuf::from(r"C:\Program Files\blackmagic design\DaVinci Resolve\Resolve.exe"),
    ];
    if let Ok(program_files) = std::env::var("ProgramFiles") {
        let pf = PathBuf::from(program_files)
            .join("Blackmagic Design")
            .join("DaVinci Resolve")
            .join("Resolve.exe");
        if !candidates.contains(&pf) {
            candidates.insert(0, pf);
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

#[cfg(target_os = "windows")]
pub(crate) fn find_latest_adobe_executable(
    prefix: &str,
    executable_relative_path: PathBuf,
) -> Option<PathBuf> {
    let bases = [
        PathBuf::from(r"C:\Program Files\Adobe"),
        PathBuf::from(r"C:\Program Files (x86)\Adobe"),
    ];

    let mut candidates: Vec<PathBuf> = bases
        .into_iter()
        .filter_map(|base| fs::read_dir(base).ok())
        .flatten()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_dir()
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|name| name.starts_with(prefix))
                    .unwrap_or(false)
        })
        .collect();

    candidates.sort_by(|a, b| path_version_key(a).cmp(&path_version_key(b)));

    for dir in candidates.into_iter().rev() {
        let exe = dir.join(&executable_relative_path);
        if exe.exists() {
            return Some(exe);
        }
    }

    None
}
