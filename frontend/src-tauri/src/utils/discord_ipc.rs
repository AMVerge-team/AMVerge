//! minimal discord ipc client

use std::io::{ErrorKind, Read, Write};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;
const OP_PING: u32 = 3;
const OP_PONG: u32 = 4;

const PIPE_COUNT: u8 = 10;
/// a frame larger than this is a desync, not a message
const MAX_FRAME_LEN: u32 = 1024 * 1024;
/// frames read while waiting for a specific reply (pings, events we ignore)
const MAX_SKIPPED_FRAMES: usize = 32;
/// bounded wait for reads/writes so a stalled discord client cannot wedge the worker thread
const IPC_IO_TIMEOUT: Duration = Duration::from_secs(10);

pub const CLOSED: &str = "connection closed by Discord";

/// the discord account the client is signed in as, for the settings screen
#[derive(Debug, Clone, serde::Serialize)]
pub struct DiscordUser {
    pub username: Option<String>,
    pub global_name: Option<String>,
}

impl DiscordUser {
    /// what the account calls itself, the display name discord shows first
    pub fn label(&self) -> Option<String> {
        self.global_name
            .as_ref()
            .filter(|s| !s.is_empty())
            .or_else(|| self.username.as_ref().filter(|s| !s.is_empty()))
            .cloned()
    }

    /// the lowercase handle that identifies the account, unlike the display name
    pub fn handle(&self) -> Option<String> {
        self.username
            .as_ref()
            .filter(|s| !s.is_empty())
            .or_else(|| self.global_name.as_ref().filter(|s| !s.is_empty()))
            .cloned()
    }
}

enum Transport {
    #[cfg(windows)]
    Pipe(std::fs::File),
    #[cfg(unix)]
    Socket(std::os::unix::net::UnixStream),
}

#[cfg(any(unix, test))]
fn unix_socket_base_dirs_from(env_values: &[Option<String>]) -> Vec<String> {
    let mut dirs = Vec::new();
    for candidate in env_values
        .iter()
        .flatten()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .chain(std::iter::once("/tmp"))
    {
        if !dirs.iter().any(|existing: &String| existing == candidate) {
            dirs.push(candidate.to_string());
        }
    }
    dirs
}

#[cfg(unix)]
fn unix_socket_base_dirs() -> Vec<String> {
    let envs = [
        std::env::var("XDG_RUNTIME_DIR").ok(),
        std::env::var("TMPDIR").ok(),
        std::env::var("TMP").ok(),
        std::env::var("TEMP").ok(),
    ];
    unix_socket_base_dirs_from(&envs)
}

impl Transport {
    fn open(index: u8) -> std::io::Result<Self> {
        #[cfg(windows)]
        {
            let path = format!(r"\\?\pipe\discord-ipc-{index}");
            let file = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
            Ok(Transport::Pipe(file))
        }

        #[cfg(unix)]
        {
            // try every candidate runtime/temp directory (Linux XDG_RUNTIME_DIR, macOS TMPDIR, /tmp)
            // plus Flatpak/Snap subdirectories so a set/empty XDG_RUNTIME_DIR never masks TMPDIR
            let mut last =
                std::io::Error::new(ErrorKind::NotFound, "no discord socket");
            for base in unix_socket_base_dirs() {
                for sub in ["", "app/com.discordapp.Discord", "snap.discord"] {
                    let path = std::path::Path::new(&base)
                        .join(sub)
                        .join(format!("discord-ipc-{index}"));
                    match std::os::unix::net::UnixStream::connect(path) {
                        Ok(sock) => {
                            // a socket that never answers or stops draining must not wedge the worker
                            let _ = sock.set_read_timeout(Some(IPC_IO_TIMEOUT));
                            let _ = sock.set_write_timeout(Some(IPC_IO_TIMEOUT));
                            return Ok(Transport::Socket(sock));
                        }
                        Err(e) => last = e,
                    }
                }
            }
            Err(last)
        }
    }
}

impl Read for Transport {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            #[cfg(windows)]
            Transport::Pipe(f) => f.read(buf),
            #[cfg(unix)]
            Transport::Socket(s) => s.read(buf),
        }
    }
}

impl Write for Transport {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            #[cfg(windows)]
            Transport::Pipe(f) => f.write(buf),
            #[cfg(unix)]
            Transport::Socket(s) => s.write(buf),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            #[cfg(windows)]
            Transport::Pipe(f) => f.flush(),
            #[cfg(unix)]
            Transport::Socket(s) => s.flush(),
        }
    }
}

/// bytes readable on a named pipe, or `none` once it is broken
#[cfg(windows)]
fn peek_named_pipe(file: &std::fs::File) -> Option<u32> {
    use std::os::windows::io::AsRawHandle;

    #[link(name = "kernel32")]
    extern "system" {
        fn PeekNamedPipe(
            pipe: *mut std::ffi::c_void,
            buffer: *mut std::ffi::c_void,
            buffer_size: u32,
            bytes_read: *mut u32,
            total_available: *mut u32,
            bytes_left: *mut u32,
        ) -> i32;
    }

    let mut available: u32 = 0;
    // null buffer of size 0: ask how much is queued, copy nothing
    let ok = unsafe {
        PeekNamedPipe(
            file.as_raw_handle() as *mut std::ffi::c_void,
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            &mut available,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        None
    } else {
        Some(available)
    }
}

pub struct DiscordIpc {
    transport: Transport,
    /// bytes read from the pipe but not yet framed
    buf: Vec<u8>,
    pub user: Option<DiscordUser>,
}

impl DiscordIpc {
    /// `err` means "no discord here right now": retry later
    pub fn connect(app_id: &str) -> Result<Self, String> {
        let mut last = "Discord is not running".to_string();
        for index in 0..PIPE_COUNT {
            let transport = match Transport::open(index) {
                Ok(t) => t,
                Err(e) => {
                    last = e.to_string();
                    continue;
                }
            };
            let mut client = DiscordIpc {
                transport,
                buf: Vec::new(),
                user: None,
            };
            match client.handshake(app_id) {
                Ok(()) => return Ok(client),
                // the pipe exists but isn't a usable discord yet; try the next
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    fn handshake(&mut self, app_id: &str) -> Result<(), String> {
        self.write_frame(OP_HANDSHAKE, &json!({ "v": 1, "client_id": app_id }))?;
        let ready = self.read_until(|op, msg| {
            op == OP_FRAME
                && msg.get("cmd").and_then(Value::as_str) == Some("DISPATCH")
                && msg.get("evt").and_then(Value::as_str) == Some("READY")
        })?;
        self.user = ready
            .get("data")
            .and_then(|d| d.get("user"))
            .map(|u| DiscordUser {
                username: u.get("username").and_then(Value::as_str).map(String::from),
                global_name: u
                    .get("global_name")
                    .and_then(Value::as_str)
                    .map(String::from),
            });
        Ok(())
    }

    /// publish an activity, or clear the presence with `none`
    pub fn set_activity(&mut self, activity: Option<Value>) -> Result<(), String> {
        self.set_activity_raw(activity).map(|_| ())
    }

    /// returns discord's reply, the only way to see which fields it kept
    pub fn set_activity_raw(&mut self, activity: Option<Value>) -> Result<Value, String> {
        let nonce = uuid::Uuid::new_v4().to_string();
        self.write_frame(
            OP_FRAME,
            &json!({
                "cmd": "SET_ACTIVITY",
                // `pid` is mandatory; a null activity is how discord clears one
                "args": { "pid": std::process::id(), "activity": activity },
                "nonce": nonce,
            }),
        )?;
        let reply = self.read_until(|op, msg| {
            op == OP_FRAME && msg.get("nonce").and_then(Value::as_str) == Some(nonce.as_str())
        })?;
        if reply.get("evt").and_then(Value::as_str) == Some("ERROR") {
            let detail = reply
                .get("data")
                .and_then(|d| d.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("discord rejected the activity");
            return Err(detail.to_string());
        }
        Ok(reply)
    }

    /// clears the presence before the pipe dies, so nothing stale lingers
    pub fn close(&mut self) {
        let _ = self.set_activity(None);
        let _ = self.write_frame(OP_CLOSE, &json!({}));
        let _ = self.transport.flush();
    }

    fn write_frame(&mut self, op: u32, payload: &Value) -> Result<(), String> {
        let body = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
        let mut frame = Vec::with_capacity(8 + body.len());
        frame.extend_from_slice(&op.to_le_bytes());
        frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
        frame.extend_from_slice(&body);
        self.transport.write_all(&frame).map_err(|e| e.to_string())?;
        self.transport.flush().map_err(|e| e.to_string())
    }

    fn take_frame(&mut self) -> Result<Option<(u32, Value)>, String> {
        if self.buf.len() < 8 {
            return Ok(None);
        }
        let op = u32::from_le_bytes([self.buf[0], self.buf[1], self.buf[2], self.buf[3]]);
        let len = u32::from_le_bytes([self.buf[4], self.buf[5], self.buf[6], self.buf[7]]);
        if len > MAX_FRAME_LEN {
            return Err(format!("oversized frame ({len} bytes)"));
        }
        let total = 8 + len as usize;
        if self.buf.len() < total {
            return Ok(None);
        }
        let msg: Value = serde_json::from_slice(&self.buf[8..total]).unwrap_or(Value::Null);
        self.buf.drain(..total);
        Ok(Some((op, msg)))
    }

    fn fill(&mut self) -> Result<usize, String> {
        #[cfg(windows)]
        {
            // Named pipes opened via std::fs::File have no native read timeout; poll via
            // PeekNamedPipe until bytes arrive, the pipe breaks, or IPC_IO_TIMEOUT elapses.
            let deadline = Instant::now() + IPC_IO_TIMEOUT;
            loop {
                let Transport::Pipe(file) = &self.transport;
                match peek_named_pipe(file) {
                    None => return Err(CLOSED.to_string()),
                    Some(n) if n > 0 => break,
                    Some(_) => {
                        if Instant::now() >= deadline {
                            return Err("timed out waiting for Discord".to_string());
                        }
                        std::thread::sleep(Duration::from_millis(20));
                    }
                }
            }
        }

        let mut chunk = [0u8; 4096];
        loop {
            match self.transport.read(&mut chunk) {
                Ok(0) => return Err(CLOSED.to_string()),
                Ok(n) => {
                    self.buf.extend_from_slice(&chunk[..n]);
                    return Ok(n);
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) => return Err(e.to_string()),
            }
        }
    }

    fn read_frame(&mut self) -> Result<(u32, Value), String> {
        loop {
            if let Some(frame) = self.take_frame()? {
                return Ok(frame);
            }
            self.fill()?;
        }
    }

    /// services the pipe without blocking (answers pings, notices discord quitting); false once gone
    pub fn poll(&mut self) -> bool {
        loop {
            match self.fill_nonblocking() {
                Ok(0) => return true,
                Ok(_) => {}
                Err(_) => return false,
            }
            loop {
                match self.take_frame() {
                    Ok(Some((OP_PING, msg))) => {
                        if self.write_frame(OP_PONG, &msg).is_err() {
                            return false;
                        }
                    }
                    Ok(Some((OP_CLOSE, _))) => return false,
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(_) => return false,
                }
            }
        }
    }

    #[cfg(windows)]
    fn fill_nonblocking(&mut self) -> Result<usize, String> {
        let Transport::Pipe(file) = &self.transport;
        // peeknamedpipe looks without consuming or waiting; PIPE_NOWAIT would change every read
        let available = peek_named_pipe(file).ok_or(CLOSED)?;
        if available == 0 {
            return Ok(0);
        }
        self.fill()
    }

    #[cfg(unix)]
    fn fill_nonblocking(&mut self) -> Result<usize, String> {
        let Transport::Socket(sock) = &self.transport;
        sock.set_nonblocking(true).map_err(|e| e.to_string())?;
        let mut chunk = [0u8; 4096];
        let outcome = loop {
            match self.transport.read(&mut chunk) {
                Ok(0) => break Err(CLOSED.to_string()),
                Ok(n) => {
                    self.buf.extend_from_slice(&chunk[..n]);
                    break Ok(n);
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == ErrorKind::WouldBlock => break Ok(0),
                Err(e) => break Err(e.to_string()),
            }
        };
        // back to blocking: every other read here expects to wait
        let Transport::Socket(sock) = &self.transport;
        let _ = sock.set_nonblocking(false);
        outcome
    }

    fn read_until(&mut self, want: impl Fn(u32, &Value) -> bool) -> Result<Value, String> {
        let deadline = Instant::now() + IPC_IO_TIMEOUT;
        for _ in 0..MAX_SKIPPED_FRAMES {
            if Instant::now() >= deadline {
                return Err("timed out waiting for Discord".to_string());
            }
            let (op, msg) = self.read_frame()?;
            if op == OP_PING {
                self.write_frame(OP_PONG, &msg)?;
                continue;
            }
            if op == OP_CLOSE {
                let why = msg.get("message").and_then(Value::as_str).unwrap_or(CLOSED);
                return Err(why.to_string());
            }
            if want(op, &msg) {
                return Ok(msg);
            }
        }
        Err("no answer from Discord".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unix_socket_base_dirs_skips_empty_and_deduplicates() {
        let dirs = unix_socket_base_dirs_from(&[
            Some("   ".to_string()),
            Some("/var/folders/abc/T".to_string()),
            Some("/tmp".to_string()),
            Some("/var/folders/abc/T".to_string()),
        ]);
        assert_eq!(dirs, vec!["/var/folders/abc/T", "/tmp"]);
    }

    #[test]
    fn unix_socket_base_dirs_keeps_xdg_then_tmpdir_then_tmp() {
        let dirs = unix_socket_base_dirs_from(&[
            Some("/run/user/1000".to_string()),
            Some("/var/folders/mac".to_string()),
            None,
            None,
        ]);
        assert_eq!(dirs, vec!["/run/user/1000", "/var/folders/mac", "/tmp"]);
    }

    #[cfg(unix)]
    #[test]
    fn poll_replies_to_ping_and_detects_close_frame() {
        use std::os::unix::net::UnixStream;

        let (client_sock, mut server_sock) = UnixStream::pair().unwrap();
        client_sock
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        client_sock
            .set_write_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        server_sock
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();

        let mut client = DiscordIpc {
            transport: Transport::Socket(client_sock),
            buf: Vec::new(),
            user: None,
        };

        // Idle poll with no bytes stays alive
        assert!(client.poll());

        // Server sends OP_PING -> client poll replies with OP_PONG and stays alive
        let ping_body = br#"{"ping":1}"#;
        let mut ping_frame = Vec::new();
        ping_frame.extend_from_slice(&OP_PING.to_le_bytes());
        ping_frame.extend_from_slice(&(ping_body.len() as u32).to_le_bytes());
        ping_frame.extend_from_slice(ping_body);
        server_sock.write_all(&ping_frame).unwrap();

        assert!(client.poll());

        let mut header = [0u8; 8];
        server_sock.read_exact(&mut header).unwrap();
        let reply_op = u32::from_le_bytes(header[0..4].try_into().unwrap());
        let reply_len = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
        assert_eq!(reply_op, OP_PONG);
        let mut reply_body = vec![0u8; reply_len];
        server_sock.read_exact(&mut reply_body).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&reply_body).unwrap()["ping"], 1);

        // Server sends OP_CLOSE -> poll returns false
        let close_body = br#"{"message":"bye"}"#;
        let mut close_frame = Vec::new();
        close_frame.extend_from_slice(&OP_CLOSE.to_le_bytes());
        close_frame.extend_from_slice(&(close_body.len() as u32).to_le_bytes());
        close_frame.extend_from_slice(close_body);
        server_sock.write_all(&close_frame).unwrap();

        assert!(!client.poll());
    }
}
