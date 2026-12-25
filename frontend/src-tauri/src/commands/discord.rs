//! discord rich presence over the local ipc pipe, no sidecar

use std::sync::mpsc::{SendError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

mod activity;
mod app_info;
mod worker;

pub use activity::PresenceUpdate;
pub use app_info::DiscordAppInfo;

use worker::Cmd;

/// everything the settings screen needs to explain what discord is doing
#[derive(Debug, Clone, Default, Serialize)]
pub struct DiscordRpcStatus {
    pub enabled: bool,
    pub connected: bool,
    /// display name, for the settings screen
    pub user: Option<String>,
    /// the @handle, for anything the user hands to someone else
    pub user_handle: Option<String>,
    pub error: Option<String>,
    /// the exact activity that would be published, rendered by the preview so they can't drift
    pub activity: Option<Value>,
}

struct WorkerHandle {
    tx: Sender<Cmd>,
    join: JoinHandle<()>,
}

#[derive(Default)]
pub struct DiscordRPCState {
    worker: Mutex<Option<WorkerHandle>>,
    status: Arc<Mutex<DiscordRpcStatus>>,
    /// resolved once per run
    app_info: Mutex<Option<DiscordAppInfo>>,
}

impl DiscordRPCState {
    fn send(&self, cmd: Cmd) {
        let Ok(mut guard) = self.worker.lock() else {
            return;
        };
        if let Some(handle) = guard.as_ref() {
            if handle.tx.send(cmd).is_err() {
                // worker exited unexpectedly; drop stale handle so future calls respawn cleanly
                *guard = None;
            }
        }
    }

    /// sends `cmd` to an active worker, spawning (or respawning after exit/shutdown) via `spawn_fn`
    fn send_or_spawn<F>(&self, mut cmd: Cmd, spawn_fn: F) -> Result<(), String>
    where
        F: FnOnce(std::sync::mpsc::Receiver<Cmd>, Arc<Mutex<DiscordRpcStatus>>) -> Result<JoinHandle<()>, String>,
    {
        let mut guard = self.worker.lock().map_err(|e| e.to_string())?;
        if let Some(handle) = guard.as_ref() {
            match handle.tx.send(cmd) {
                Ok(()) => return Ok(()),
                Err(SendError(returned)) => {
                    // previous worker exited; clear the dead handle and respawn below
                    cmd = returned;
                    *guard = None;
                }
            }
        }
        let (tx, rx) = std::sync::mpsc::channel();
        let join = spawn_fn(rx, self.status.clone())?;
        let _ = tx.send(cmd);
        *guard = Some(WorkerHandle { tx, join });
        Ok(())
    }

    /// shuts down the worker if it was ever started; returns immediately (0ms) when inactive
    pub(crate) fn shutdown_worker(&self) {
        let handle = self.worker.lock().ok().and_then(|mut g| g.take());
        let Some(WorkerHandle { tx, join }) = handle else {
            return;
        };
        let _ = tx.send(Cmd::Shutdown);
        drop(tx);
        // give the worker a short bounded window to clear presence over the pipe, returning as soon as it finishes
        let deadline = Instant::now() + Duration::from_millis(150);
        while !join.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        if join.is_finished() {
            let _ = join.join();
        }
    }
}

/// runs even while presence is off, tracking what would be published for the preview
fn ensure_worker(app: &AppHandle, state: &DiscordRPCState, cmd: Cmd) -> Result<(), String> {
    let app_for_worker = app.clone();
    state.send_or_spawn(cmd, move |rx, status| {
        std::thread::Builder::new()
            .name("discord-rpc".into())
            .spawn(move || worker::run(app_for_worker, rx, status))
            .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub async fn start_discord_rpc(
    app: AppHandle,
    state: State<'_, DiscordRPCState>,
) -> Result<(), String> {
    ensure_worker(&app, &state, Cmd::Enable)
}

/// cheap and non-blocking: the worker owns the timing
#[tauri::command]
pub async fn update_discord_rpc(
    app: AppHandle,
    state: State<'_, DiscordRPCState>,
    data: Value,
) -> Result<(), String> {
    let update: PresenceUpdate = serde_json::from_value(data).map_err(|e| e.to_string())?;
    // accepted even with the presence off: the preview keeps up either way
    ensure_worker(&app, &state, Cmd::Set(Box::new(update)))
}

/// the worker stays alive, so flipping the setting back on costs nothing
#[tauri::command]
pub async fn stop_discord_rpc(state: State<'_, DiscordRPCState>) -> Result<(), String> {
    state.send(Cmd::Disable);
    Ok(())
}

/// the same payload arrives unprompted on the `discord_rpc_status` event
#[tauri::command]
pub async fn discord_rpc_status(
    state: State<'_, DiscordRPCState>,
) -> Result<DiscordRpcStatus, String> {
    state
        .status
        .lock()
        .map(|s| s.clone())
        .map_err(|e| e.to_string())
}

/// cached for the run: the art does not change under the user's feet
#[tauri::command]
pub async fn discord_rpc_app_info(
    state: State<'_, DiscordRPCState>,
) -> Result<DiscordAppInfo, String> {
    if let Some(cached) = state.app_info.lock().ok().and_then(|c| c.clone()) {
        return Ok(cached);
    }
    let info = app_info::fetch().await?;
    if let Ok(mut cache) = state.app_info.lock() {
        *cache = Some(info.clone());
    }
    Ok(info)
}

/// best-effort and time-boxed: a dead discord must not hold the window open, and an inactive rpc costs 0ms
pub fn shutdown(app: &AppHandle) {
    let state = app.state::<DiscordRPCState>();
    state.shutdown_worker();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn shutdown_when_never_started_does_not_sleep() {
        let state = DiscordRPCState::default();
        let start = Instant::now();
        state.shutdown_worker();
        assert!(
            start.elapsed() < Duration::from_millis(50),
            "inactive shutdown must not block, took {:?}",
            start.elapsed()
        );
    }

    #[test]
    fn dead_worker_is_respawned_on_next_command() {
        let state = DiscordRPCState::default();
        let spawns = Arc::new(AtomicUsize::new(0));

        // First worker exits immediately after receiving one command
        let s1 = Arc::clone(&spawns);
        state
            .send_or_spawn(Cmd::Enable, move |rx, _status| {
                s1.fetch_add(1, Ordering::SeqCst);
                Ok(std::thread::spawn(move || {
                    let _ = rx.recv();
                }))
            })
            .unwrap();

        // Wait until first worker finishes and drops its receiver
        let deadline = Instant::now() + Duration::from_secs(1);
        while Instant::now() < deadline {
            let finished = state
                .worker
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|w| w.join.is_finished());
            if finished {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }

        // Next command must detect the dead channel and spawn a second worker
        let s2 = Arc::clone(&spawns);
        let received = Arc::new(AtomicUsize::new(0));
        let r2 = Arc::clone(&received);
        state
            .send_or_spawn(Cmd::Disable, move |rx, _status| {
                s2.fetch_add(1, Ordering::SeqCst);
                Ok(std::thread::spawn(move || {
                    for cmd in rx {
                        if matches!(cmd, Cmd::Shutdown) {
                            break;
                        }
                        r2.fetch_add(1, Ordering::SeqCst);
                    }
                }))
            })
            .unwrap();

        state.shutdown_worker();
        assert_eq!(spawns.load(Ordering::SeqCst), 2);
        assert_eq!(received.load(Ordering::SeqCst), 1);
    }
}
