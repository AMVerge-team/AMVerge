//! the long-lived `amverge scout daemon`, which keeps siglip 2 loaded between searches

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use super::cli::forward_stderr;
use super::types::ScoutIndexProgress;
use crate::utils::logging::console_log;
use crate::utils::process::bind_to_app_lifetime;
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
    pub compute_device: Option<String>,
    stdin: Arc<tokio::sync::Mutex<tokio::process::ChildStdin>>,
    pending: Arc<Mutex<HashMap<u64, mpsc::UnboundedSender<serde_json::Value>>>>,
    next_id: Arc<AtomicU64>,
    alive: Arc<AtomicBool>,
}

impl SceneScoutWorkerHandle {
    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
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
        if !self.is_alive() {
            return Err("Daemon connection closed unexpectedly".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, mut rx) = mpsc::unbounded_channel();
        {
            let mut map = self
                .pending
                .lock()
                .map_err(|_| "Daemon pending map poisoned".to_string())?;
            map.insert(id, tx);
        }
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
        let _ = self
            .handle
            .write_line(&serde_json::json!({"action": "shutdown"}))
            .await;
        let _ = self.child.kill().await;
    }
}

#[derive(Default)]
pub struct SceneScoutWorkerState {
    pub inner: Arc<tokio::sync::Mutex<Option<SceneScoutWorkerSession>>>,
}

impl SceneScoutWorkerState {
    /// windows cannot change files a running daemon has loaded, so the ai env's installers stop it first
    pub async fn stop_daemon(&self, reason: &str) {
        if let Some(mut session) = self.inner.lock().await.take() {
            console_log("SCOUT|daemon", &format!("stopping the daemon for {reason}"));
            session.shutdown().await;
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
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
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
    let mismatch = guard.as_ref().map_or(true, |session| {
        !session.handle.is_alive()
            || session.handle.root != root
            || session.handle.compute_device != normalized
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
