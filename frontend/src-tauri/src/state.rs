use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::Mutex as AsyncMutex;

/// one running `amverge backend` and the episode it imports
pub struct SidecarProc {
    pub episode_cache_id: Option<String>,
    pub child: std::process::Child,
}

/// every running scene detection by pid; a batch can overlap two, which a single slot lost track of
#[derive(Default)]
pub struct ActiveSidecar {
    pub procs: Mutex<HashMap<u32, SidecarProc>>,
}

impl ActiveSidecar {
    /// removes and returns `episode`'s running sidecar handles (or all when `none`) so callers can kill and reap them
    pub fn take_procs(&self, episode: Option<&str>) -> Vec<(u32, SidecarProc)> {
        let mut procs = self.procs.lock().unwrap_or_else(|p| p.into_inner());
        let pids: Vec<u32> = procs
            .iter()
            .filter(|(_, p)| episode.is_none() || p.episode_cache_id.as_deref() == episode)
            .map(|(pid, _)| *pid)
            .collect();
        let mut taken = Vec::with_capacity(pids.len());
        for pid in pids {
            if let Some(proc) = procs.remove(&pid) {
                taken.push((pid, proc));
            }
        }
        taken
    }
}

/// the in-flight ai dependency install (a uv process tree), shared with the blocking task
#[derive(Default, Clone)]
pub struct ActiveInstall {
    pub pid: Arc<Mutex<Option<u32>>>,
    running: Arc<AtomicBool>,
    cancel_requested: Arc<AtomicBool>,
}

impl ActiveInstall {
    /// claims the install slot; a second install would fight over the same venv
    pub fn begin(&self) -> Result<(), String> {
        if self.running.swap(true, Ordering::SeqCst) {
            return Err("Another dependency install is already running.".to_string());
        }
        self.cancel_requested.store(false, Ordering::SeqCst);
        Ok(())
    }

    pub fn finish(&self) {
        self.running.store(false, Ordering::SeqCst);
        self.cancel_requested.store(false, Ordering::SeqCst);
    }

    pub fn cancel(&self) {
        self.cancel_requested.store(true, Ordering::SeqCst);
    }

    pub fn canceled(&self) -> bool {
        self.cancel_requested.load(Ordering::SeqCst)
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }
}

/// per-output-path locks that serialize duplicate proxy/WebP encode requests
pub type ProxyLockMap = Arc<AsyncMutex<HashMap<String, Arc<AsyncMutex<()>>>>>;

#[derive(Default)]
pub struct PreviewProxyLocks {
    pub inner: ProxyLockMap,
}

/// caps how many preview proxies may run libx264 at the same time
pub struct PreviewTranscodeSlots {
    pub semaphore: Arc<tokio::sync::Semaphore>,
    pub threads_per_encode: usize,
}

impl Default for PreviewTranscodeSlots {
    fn default() -> Self {
        // one grid encode and, on larger machines, room for the focused preview
        let parallelism = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        let permits = (parallelism / 4).clamp(1, 2);
        Self {
            semaphore: Arc::new(tokio::sync::Semaphore::new(permits)),
            threads_per_encode: (parallelism / (permits * 3)).clamp(1, 2),
        }
    }
}

/// rich presence lives with its worker thread now, an ipc connection rather than a child process
pub use crate::commands::discord::DiscordRPCState;

#[derive(Default)]
pub struct EditorImportAbortState {
    pub abort_requested: AtomicBool,
}

#[derive(Default)]
pub struct ExportAbortState {
    pub abort_requested: Arc<AtomicBool>,
    pub pids: Arc<Mutex<Vec<u32>>>,
}

/// the in-flight resume of a paused video-mode episode (`resume_episode_clips`)
#[derive(Default)]
pub struct ActiveResume {
    pub cancel_requested: AtomicBool,
    pub pids: Arc<Mutex<Vec<u32>>>,
}

/// the in-flight anime character scan (`scan_episode_characters`)
#[derive(Default)]
pub struct ActiveCharacterScan {
    pub cancel_requested: AtomicBool,
    pub pid: Arc<Mutex<Option<u32>>>,
}

#[derive(Default)]
pub struct ActiveFfmpegPids {
    pub pids: Arc<Mutex<Vec<u32>>>,
}

#[derive(Default)]
pub struct WebpFingerprintCache {
    pub inner: Arc<Mutex<HashMap<String, String>>>,
}

/// active AI compute device override ("auto", "cpu", "cuda:0", "cuda:1", etc.)
pub struct AiComputeDeviceState(pub Mutex<String>);

impl Default for AiComputeDeviceState {
    fn default() -> Self {
        Self(Mutex::new("auto".to_string()))
    }
}
