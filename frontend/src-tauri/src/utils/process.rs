use std::io::{BufRead, ErrorKind};
use std::process::Command;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncBufRead, AsyncBufReadExt};

/// reads one line lossily from a blocking buffered reader, retrying `EINTR` and surviving invalid UTF-8 bytes
pub fn read_lossy_line_sync<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<Option<String>> {
    buf.clear();
    loop {
        match reader.read_until(b'\n', buf) {
            Ok(0) => return Ok(None),
            Ok(_) => {
                if buf.ends_with(b"\n") {
                    buf.pop();
                    if buf.ends_with(b"\r") {
                        buf.pop();
                    }
                }
                return Ok(Some(String::from_utf8_lossy(buf).into_owned()));
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

/// reads one line lossily from an async buffered reader, retrying `EINTR` and surviving invalid UTF-8 bytes
pub async fn read_lossy_line_async<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<Option<String>> {
    buf.clear();
    loop {
        match reader.read_until(b'\n', buf).await {
            Ok(0) => return Ok(None),
            Ok(_) => {
                if buf.ends_with(b"\n") {
                    buf.pop();
                    if buf.ends_with(b"\r") {
                        buf.pop();
                    }
                }
                return Ok(Some(String::from_utf8_lossy(buf).into_owned()));
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

/// RAII registration for a PID in a shared `Vec<u32>`, guaranteeing removal on early `?` or panic
pub struct PidListGuard {
    pids: Arc<Mutex<Vec<u32>>>,
    pid: u32,
}

impl PidListGuard {
    pub fn register(pids: Arc<Mutex<Vec<u32>>>, pid: u32) -> Self {
        if pid != 0 {
            let mut list = pids.lock().unwrap_or_else(|p| p.into_inner());
            list.push(pid);
        }
        Self { pids, pid }
    }
}

impl Drop for PidListGuard {
    fn drop(&mut self) {
        if self.pid != 0 {
            let mut list = self.pids.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(pos) = list.iter().position(|&p| p == self.pid) {
                list.swap_remove(pos);
            }
        }
    }
}

/// Best-effort ensures a bundled binary has Unix execute bits set (`+x`). No-op on Windows.
pub fn ensure_executable(path: &std::path::Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            let mode = meta.permissions().mode();
            if mode & 0o111 == 0 {
                let _ = std::fs::set_permissions(
                    path,
                    std::fs::Permissions::from_mode(mode | 0o755),
                );
            }
        }
    }

    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub fn apply_no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// below normal priority (and no window): children inherit it, so the app and other jobs get the cpu first
pub fn apply_low_priority(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::BELOW_NORMAL_PRIORITY_CLASS;
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }

    #[cfg(not(windows))]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                libc::nice(10);
                Ok(())
            });
        }
    }
}

/// ties a child's whole tree to the app's lifetime via a kill-on-close job object (windows), so even a crash kills it; never used for editors or the updater
pub fn bind_to_app_lifetime(pid: u32) {
    #[cfg(windows)]
    app_job::assign(pid);

    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

/// `command::output()` with the child bound to the app's lifetime first, for short ffmpeg/ffprobe probes
pub fn output_bound(cmd: &mut Command) -> std::io::Result<std::process::Output> {
    use std::process::Stdio;
    let child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    bind_to_app_lifetime(child.id());
    child.wait_with_output()
}

#[cfg(windows)]
mod app_job {
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    /// never closed: windows closes it on exit, which kills the members
    struct Job(HANDLE);
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    fn job() -> Option<&'static Job> {
        static JOB: OnceLock<Option<Job>> = OnceLock::new();
        JOB.get_or_init(|| unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of_val(&info) as u32,
            );
            if ok == 0 {
                CloseHandle(handle);
                return None;
            }
            Some(Job(handle))
        })
        .as_ref()
    }

    /// best effort; returns whether the child is now in the job
    pub fn assign(pid: u32) -> bool {
        let Some(job) = job() else { return false };
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                return false;
            }
            let ok = AssignProcessToJobObject(job.0, process) != 0;
            CloseHandle(process);
            ok
        }
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn a_bound_child_joins_the_kill_on_close_job() {
            let mut child = std::process::Command::new("cmd")
                .args(["/C", "ping -n 3 127.0.0.1 >nul"])
                .spawn()
                .expect("spawn test child");
            let bound = super::assign(child.id());
            let _ = child.kill();
            assert!(bound, "child was not assigned to the app job");
        }
    }
}

/// name of the tool `kill_process_tree` runs, for error messages
#[cfg(windows)]
pub const KILL_TOOL: &str = "taskkill";
#[cfg(not(windows))]
pub const KILL_TOOL: &str = "kill";

/// force-kills `pid` and its tree (taskkill /f /t, or sigkill to the group with single-pid fallback); blocking
pub fn kill_process_tree(pid: u32) -> std::io::Result<std::process::Output> {
    if pid == 0 {
        return Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            "refusing to kill pid 0",
        ));
    }

    #[cfg(windows)]
    {
        let mut cmd = Command::new(KILL_TOOL);
        apply_no_window(&mut cmd);
        cmd.args(["/F", "/T", "/PID", &pid.to_string()]).output()
    }

    #[cfg(not(windows))]
    {
        // negative pid targets the process group (the child plus ffmpeg etc.)
        let group_res = Command::new(KILL_TOOL)
            .args(["-9", &format!("-{pid}")])
            .output();
        match group_res {
            Ok(out) if out.status.success() => Ok(out),
            // if `pid` was not spawned as a process group leader, `-pid` fails with ESRCH: fall back to `pid`
            Ok(_) => Command::new(KILL_TOOL)
                .args(["-9", &pid.to_string()])
                .output(),
            Err(e) => Err(e),
        }
    }
}

/// `kill_process_tree` off the async runtime, for commands that report the result
pub async fn kill_process_tree_async(pid: u32) -> Result<std::process::Output, String> {
    tokio::task::spawn_blocking(move || kill_process_tree(pid))
        .await
        .map_err(|e| format!("{KILL_TOOL} task panicked: {e}"))?
        .map_err(|e| format!("Failed to run {KILL_TOOL}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Cursor, Read};

    struct FailAfterOneChunk {
        sent: bool,
    }

    impl Read for FailAfterOneChunk {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if !self.sent {
                self.sent = true;
                let bytes = b"first line\n";
                buf[..bytes.len()].copy_from_slice(bytes);
                Ok(bytes.len())
            } else {
                Err(std::io::Error::new(ErrorKind::BrokenPipe, "simulated broken pipe"))
            }
        }
    }

    #[test]
    fn read_lossy_line_sync_survives_invalid_utf8_and_crlf() {
        let raw: &[u8] = b"ok\r\nbad \xff\xfe bytes\ntail";
        let mut reader = BufReader::new(Cursor::new(raw));
        let mut buf = Vec::new();

        assert_eq!(
            read_lossy_line_sync(&mut reader, &mut buf).unwrap().as_deref(),
            Some("ok")
        );
        let second = read_lossy_line_sync(&mut reader, &mut buf).unwrap().unwrap();
        assert!(second.starts_with("bad "));
        assert!(second.ends_with(" bytes"));
        assert!(second.contains('\u{FFFD}'));
        assert_eq!(
            read_lossy_line_sync(&mut reader, &mut buf).unwrap().as_deref(),
            Some("tail")
        );
        assert_eq!(read_lossy_line_sync(&mut reader, &mut buf).unwrap(), None);
    }

    #[test]
    fn read_lossy_line_sync_propagates_io_error_instead_of_looping() {
        let mut reader = BufReader::new(FailAfterOneChunk { sent: false });
        let mut buf = Vec::new();
        assert_eq!(
            read_lossy_line_sync(&mut reader, &mut buf).unwrap().as_deref(),
            Some("first line")
        );
        let err = read_lossy_line_sync(&mut reader, &mut buf).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::BrokenPipe);
    }

    #[tokio::test]
    async fn read_lossy_line_async_survives_invalid_utf8() {
        let raw: &[u8] = b"PROGRESS|50|ok\r\nerr \x80\xff msg\n{\"done\":true}";
        let mut reader = tokio::io::BufReader::new(Cursor::new(raw));
        let mut buf = Vec::new();

        assert_eq!(
            read_lossy_line_async(&mut reader, &mut buf).await.unwrap().as_deref(),
            Some("PROGRESS|50|ok")
        );
        let second = read_lossy_line_async(&mut reader, &mut buf).await.unwrap().unwrap();
        assert!(second.contains('\u{FFFD}'));
        assert!(second.ends_with(" msg"));
        assert_eq!(
            read_lossy_line_async(&mut reader, &mut buf).await.unwrap().as_deref(),
            Some("{\"done\":true}")
        );
        assert_eq!(read_lossy_line_async(&mut reader, &mut buf).await.unwrap(), None);
    }

    #[test]
    fn pid_list_guard_removes_pid_on_drop() {
        let list = Arc::new(Mutex::new(vec![111u32]));
        {
            let _guard = PidListGuard::register(Arc::clone(&list), 222);
            assert_eq!(*list.lock().unwrap(), vec![111, 222]);
        }
        assert_eq!(*list.lock().unwrap(), vec![111]);
    }

    #[test]
    fn kill_process_tree_rejects_pid_zero() {
        let err = kill_process_tree(0).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidInput);
    }

    #[cfg(unix)]
    #[test]
    fn kill_process_tree_kills_non_group_leader_fallback() {
        // Spawned without process_group(0), so `kill -9 -pid` fails with ESRCH and fallback kills `pid`.
        let mut child = Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("spawn sleep");
        let pid = child.id();
        let out = kill_process_tree(pid).expect("kill_process_tree should run");
        assert!(out.status.success(), "fallback single-pid kill should succeed");
        let status = child.wait().expect("reap killed child");
        assert!(!status.success());
    }
}
