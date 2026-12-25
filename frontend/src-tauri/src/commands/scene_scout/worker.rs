//! the long-lived `amverge scout daemon`, which keeps siglip 2 loaded between searches

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use super::cli::forward_stderr;
use super::types::ScoutIndexProgress;
use crate::utils::logging::console_log;
use crate::utils::process::{
    bind_to_app_lifetime, kill_process_tree, kill_process_tree_async, read_lossy_line_async,
};
use crate::utils::sidecar::amverge_ai_command;

struct PendingCleanup {
    id: u64,
    pending: Arc<Mutex<HashMap<u64, mpsc::UnboundedSender<serde_json::Value>>>>,
}

impl Drop for PendingCleanup {
    fn drop(&mut self) {
        if let Ok(mut map) = self.pending.lock() {
            map.remove(&self.id);
        }
    }
}

#[derive(Clone)]
pub struct SceneScoutWorkerHandle {
    pub pid: u32,
    pub root: String,
    pub gpu_standby: bool,
    pub compute_device: Option<String>,
    stdin: Arc<tokio::sync::Mutex<tokio::process::ChildStdin>>,
    pending: Arc<Mutex<HashMap<u64, mpsc::UnboundedSender<serde_json::Value>>>>,
    next_id: Arc<AtomicU64>,
    alive: Arc<AtomicBool>,
}

/// checks liveness and registers a pending waiter atomically under `pending.lock()` so a
/// concurrent reader EOF (`alive = false` -> `pending.clear()`) can never cause a permanent hang
fn try_register_pending(
    pending: &Mutex<HashMap<u64, mpsc::UnboundedSender<serde_json::Value>>>,
    alive: &AtomicBool,
    id: u64,
    tx: mpsc::UnboundedSender<serde_json::Value>,
) -> Result<(), String> {
    let mut map = pending
        .lock()
        .map_err(|_| "Daemon pending map poisoned".to_string())?;
    if !alive.load(Ordering::SeqCst) {
        return Err("Daemon connection closed unexpectedly".to_string());
    }
    map.insert(id, tx);
    Ok(())
}

impl SceneScoutWorkerHandle {
    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    fn register_pending(
        &self,
        id: u64,
        tx: mpsc::UnboundedSender<serde_json::Value>,
    ) -> Result<(), String> {
        try_register_pending(&self.pending, &self.alive, id, tx)
    }

    async fn write_line(&self, req: &serde_json::Value) -> Result<(), String> {
        let mut line = serde_json::to_string(req).map_err(|e| e.to_string())?;
        line.push('\n');
        let mut stdin = self.stdin.lock().await;
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("Failed to write to daemon stdin: {e}"))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("Failed to flush daemon stdin: {e}"))
    }

    /// sends one request without holding the session lock across the response stream
    pub async fn send_request_streaming<F>(
        &self,
        mut req: serde_json::Value,
        mut on_progress: F,
    ) -> Result<serde_json::Value, String>
    where
        F: FnMut(serde_json::Value),
    {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, mut rx) = mpsc::unbounded_channel();
        self.register_pending(id, tx)?;
        let _cleanup = PendingCleanup { id, pending: Arc::clone(&self.pending) };

        req["id"] = serde_json::json!(id);
        self.write_line(&req).await?;

        while let Some(resp) = rx.recv().await {
            if resp.get("status").and_then(|v| v.as_str()) == Some("progress") {
                on_progress(resp);
                continue;
            }
            return Ok(resp);
        }
        Err("Daemon connection closed unexpectedly".to_string())
    }
}

pub struct SceneScoutWorkerSession {
    pub child: tokio::process::Child,
    pub handle: SceneScoutWorkerHandle,
}

impl SceneScoutWorkerSession {
    pub async fn shutdown(&mut self) {
        self.handle.alive.store(false, Ordering::SeqCst);
        if let Ok(mut map) = self.handle.pending.lock() {
            map.clear();
        }
        let _ = tokio::time::timeout(
            Duration::from_millis(200),
            self.handle
                .write_line(&serde_json::json!({"action": "shutdown"})),
        )
        .await;
        if tokio::time::timeout(Duration::from_millis(500), self.child.wait())
            .await
            .is_err()
        {
            if self.handle.pid != 0 {
                let _ = kill_process_tree_async(self.handle.pid).await;
            }
            let _ = self.child.kill().await;
            let _ = tokio::time::timeout(Duration::from_millis(500), self.child.wait()).await;
        }
    }
}

#[derive(Default)]
pub struct SceneScoutWorkerState {
    pub inner: Arc<tokio::sync::Mutex<Option<SceneScoutWorkerSession>>>,
    /// lock-free mirror of the running daemon's pid so app exit can kill its process group even if `inner` is contended
    active_pid: Arc<AtomicU32>,
}

impl SceneScoutWorkerState {
    pub(super) fn sync_active_pid(&self, session: &Option<SceneScoutWorkerSession>) {
        let pid = session.as_ref().map(|s| s.handle.pid).unwrap_or(0);
        self.active_pid.store(pid, Ordering::SeqCst);
    }

    pub(super) fn clear_active_pid(&self) {
        self.active_pid.store(0, Ordering::SeqCst);
    }

    /// windows cannot change files a running daemon has loaded, so the ai env's installers stop it first
    pub async fn stop_daemon(&self, reason: &str) {
        let taken = {
            let mut guard = self.inner.lock().await;
            let s = guard.take();
            self.clear_active_pid();
            s
        };
        if let Some(mut session) = taken {
            console_log("SCOUT|daemon", &format!("stopping the daemon for {reason}"));
            session.shutdown().await;
        }
    }

    /// synchronous best-effort shutdown for `RunEvent::Exit`: kills the entire daemon process group
    /// even when `inner` is held by an in-flight async task
    pub fn kill_on_exit(&self) {
        let mut pid = self.active_pid.swap(0, Ordering::SeqCst);
        if let Ok(mut guard) = self.inner.try_lock() {
            if let Some(mut session) = guard.take() {
                if pid == 0 {
                    pid = session.handle.pid;
                }
                session.handle.alive.store(false, Ordering::SeqCst);
                let _ = session.child.start_kill();
            }
        }
        if pid != 0 {
            let _ = kill_process_tree(pid);
        }
    }
}

pub(super) fn normalize_compute_device(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "auto" {
        None
    } else {
        Some(trimmed)
    }
}

fn spawn_scout_worker(
    app: &AppHandle,
    root: &str,
    gpu_standby: bool,
    compute_device: Option<&str>,
    prewarm_standby: bool,
) -> Result<SceneScoutWorkerSession, String> {
    console_log(
        "SCOUT|daemon",
        &format!(
            "spawning daemon root={root} standby={gpu_standby} prewarm_standby={prewarm_standby} device={}",
            compute_device.unwrap_or("auto")
        ),
    );

    let mut cmd = amverge_ai_command(app)?;
    cmd.args(["scout", "daemon", "--root", root]);
    if let Some(dev) = compute_device {
        cmd.args(["--device", dev]);
    }
    if !gpu_standby {
        cmd.args(["--idle-seconds", "0"]);
    }
    if prewarm_standby && gpu_standby {
        cmd.arg("--prewarm-standby");
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = tokio::process::Command::from(cmd)
        .spawn()
        .map_err(|e| format!("Failed to spawn scout daemon: {e}"))?;
    let pid = child.id().unwrap_or_default();
    if pid != 0 {
        bind_to_app_lifetime(pid);
    }

    let stdin = child.stdin.take().ok_or("Failed to open daemon stdin")?;
    let stdout = child.stdout.take().ok_or("Failed to open daemon stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to open daemon stderr")?;
    forward_stderr(app, stderr);

    let pending: Arc<Mutex<HashMap<u64, mpsc::UnboundedSender<serde_json::Value>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let alive = Arc::new(AtomicBool::new(true));

    let pending_reader = Arc::clone(&pending);
    let alive_reader = Arc::clone(&alive);
    tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        while let Ok(Some(line)) = read_lossy_line_async(&mut reader, &mut buf).await {
            let Ok(resp) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let Some(id) = resp.get("id").and_then(|v| v.as_u64()) else {
                continue;
            };
            let is_progress = resp.get("status").and_then(|v| v.as_str()) == Some("progress");
            let sender = if let Ok(mut map) = pending_reader.lock() {
                if is_progress {
                    map.get(&id).cloned()
                } else {
                    map.remove(&id)
                }
            } else {
                None
            };
            if let Some(tx) = sender {
                let _ = tx.send(resp);
            }
        }
        alive_reader.store(false, Ordering::SeqCst);
        if let Ok(mut map) = pending_reader.lock() {
            map.clear();
        }
    });

    let handle = SceneScoutWorkerHandle {
        pid,
        root: root.to_string(),
        gpu_standby,
        compute_device: compute_device.map(str::to_string),
        stdin: Arc::new(tokio::sync::Mutex::new(stdin)),
        pending,
        next_id: Arc::new(AtomicU64::new(0)),
        alive,
    };

    Ok(SceneScoutWorkerSession { child, handle })
}

/// tells the webview the model is about to load, which opens its loading card
pub(super) fn emit_loading_model(app: &AppHandle) {
    let _ = app.emit(
        "scout_progress",
        ScoutIndexProgress { stage: "loading_model".into(), done: 0, total: 1, video: None },
    );
}

fn worker_config_matches(
    is_alive: bool,
    cur_root: &str,
    cur_gpu_standby: bool,
    cur_device: &Option<String>,
    root: &str,
    gpu_standby: bool,
    normalized_device: &Option<String>,
) -> bool {
    is_alive
        && cur_root == root
        && cur_gpu_standby == gpu_standby
        && cur_device == normalized_device
}

/// returns a cloneable handle to the running daemon, spawning or respawning as needed
pub(super) async fn ensure_worker(
    app: &AppHandle,
    guard: &mut Option<SceneScoutWorkerSession>,
    root: &str,
    gpu_standby: bool,
    compute_device: Option<&str>,
    announce_loading: bool,
    prewarm_standby: bool,
) -> Option<SceneScoutWorkerHandle> {
    let normalized = normalize_compute_device(compute_device);
    let mismatch = guard.as_ref().is_none_or(|session| {
        !worker_config_matches(
            session.handle.is_alive(),
            &session.handle.root,
            session.handle.gpu_standby,
            &session.handle.compute_device,
            root,
            gpu_standby,
            &normalized,
        )
    });
    if mismatch {
        if announce_loading {
            emit_loading_model(app);
        }
        if let Some(mut old) = guard.take() {
            old.shutdown().await;
        }
        match spawn_scout_worker(app, root, gpu_standby, normalized.as_deref(), prewarm_standby) {
            Ok(session) => *guard = Some(session),
            Err(e) => console_log("SCOUT|daemon", &format!("failed to spawn daemon: {e}, falling back to CLI")),
        }
    }
    guard.as_ref().map(|session| session.handle.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_config_matches_detects_gpu_standby_toggle() {
        assert!(worker_config_matches(
            true,
            "/data",
            true,
            &None,
            "/data",
            true,
            &None
        ));
        assert!(!worker_config_matches(
            true,
            "/data",
            true,
            &None,
            "/data",
            false,
            &None
        ));
        assert!(!worker_config_matches(
            false,
            "/data",
            true,
            &None,
            "/data",
            true,
            &None
        ));
    }

    #[test]
    fn register_pending_rejects_after_alive_cleared_without_leaking_entry() {
        let pending: Mutex<HashMap<u64, mpsc::UnboundedSender<serde_json::Value>>> =
            Mutex::new(HashMap::new());
        let alive = AtomicBool::new(false);
        let (tx, _rx) = mpsc::unbounded_channel();

        let err = try_register_pending(&pending, &alive, 1, tx).unwrap_err();
        assert!(err.contains("closed unexpectedly"));
        assert!(pending.lock().unwrap().is_empty());

        // When alive is true, registration inserts cleanly
        alive.store(true, Ordering::SeqCst);
        let (tx2, _rx2) = mpsc::unbounded_channel();
        try_register_pending(&pending, &alive, 2, tx2).expect("live daemon should register");
        assert!(pending.lock().unwrap().contains_key(&2));
    }
}
