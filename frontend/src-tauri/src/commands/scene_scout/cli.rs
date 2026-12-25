//! running one-shot `amverge scout ... --json` commands and reading what they print

use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::BufReader;

use super::types::{ScoutIndexProgress, ScoutVideo};

use crate::utils::logging::{console_log, emit_console_log, sanitize_for_console};
use crate::utils::paths::resolve_scene_scout_storage_dir;
use crate::utils::process::{apply_no_window, bind_to_app_lifetime, read_lossy_line_async};
use crate::utils::sidecar::{
    ai_env_python, amverge_ai_command, amverge_exe_name, apply_ai_env_vars, dev_python_exe,
};

/// tail of a child's stderr kept for error reporting; older lines are already in the console
const STDERR_TAIL_BYTES: usize = 64 * 1024;

/// the storage root from settings, created up front so a storage move has a folder to carry
pub(super) fn scout_root(app: &AppHandle, custom_path: Option<&str>) -> Result<String, String> {
    let dir = resolve_scene_scout_storage_dir(app, custom_path)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create Scene Scout folder: {e}"))?;
    Ok(dir.to_string_lossy().to_string())
}

/// streams a child's stderr to the console (minus progress churn) and keeps its tail for errors
pub(super) fn forward_stderr(
    app: &AppHandle,
    stderr: tokio::process::ChildStderr,
) -> (tokio::task::JoinHandle<()>, Arc<Mutex<String>>) {
    let app = app.clone();
    let accum = Arc::new(Mutex::new(String::new()));
    let task_accum = Arc::clone(&accum);
    let handle = tokio::task::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut buf = Vec::new();
        while let Ok(Some(line)) = read_lossy_line_async(&mut reader, &mut buf).await {
            let sanitized = sanitize_for_console(&line);
            // only scene detection prints these during indexing; json lines carry every later stage
            if let Some(percent) = sanitized.strip_prefix("PROGRESS|").and_then(|rest| rest.split('|').next()).and_then(|p| p.parse().ok()) {
                let _ = app.emit("scout_progress", ScoutIndexProgress { stage: "detecting".into(), done: percent, total: 100, video: None });
            }
            if sanitized.trim().is_empty()
                || sanitized.starts_with("PROGRESS|")
                || sanitized.contains("Loading weights:")
                || sanitized.contains("Loading checkpoint shards:")
                || sanitized.contains("Fetching ")
            {
                continue;
            }
            if let Ok(mut acc) = task_accum.lock() {
                acc.push_str(&sanitized);
                acc.push('\n');
                // the daemon lives all session, so the buffer must not grow with it
                if acc.len() > STDERR_TAIL_BYTES {
                    let mut cut = acc.len() - STDERR_TAIL_BYTES;
                    while !acc.is_char_boundary(cut) {
                        cut += 1;
                    }
                    acc.drain(..cut);
                }
            }
            emit_console_log(&app, "python", "log", &sanitized);
        }
    });
    (handle, accum)
}

/// `amverge scout <args> --json` from the ai env, plus its args for the log
pub(super) fn scout_command(app: &AppHandle, args: &[&str]) -> Result<(std::process::Command, String), String> {
    let mut cmd = amverge_ai_command(app)?;
    cmd.arg("scout").args(args).arg("--json").stderr(Stdio::piped());
    let argv: Vec<&str> = std::iter::once("scout").chain(args.iter().copied()).chain(["--json"]).collect();
    Ok((cmd, argv.join(",")))
}

pub(super) fn scout_spawn_log(verb: &str, argv: &str) {
    console_log(
        "SCOUT|spawn",
        &format!(
            "verb={verb} mode={} exe={} ai=true args=[{argv}]",
            if cfg!(debug_assertions) { "dev" } else { "prod" },
            amverge_exe_name()
        ),
    );
}

/// spawns a scout command with piped stdout, bound to the app's lifetime
pub(super) fn spawn_scout(
    app: &AppHandle,
    verb: &str,
    args: &[&str],
) -> Result<(tokio::process::Child, u32), String> {
    let (cmd, argv) = scout_command(app, args)?;
    scout_spawn_log(verb, &argv);
    let child = tokio::process::Command::from(cmd)
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to run the AMVerge CLI: {e}"))?;
    let pid = child.id().unwrap_or_default();
    bind_to_app_lifetime(pid);
    Ok((child, pid))
}

fn last_stderr_error_line(stderr: &str) -> Option<String> {
    stderr
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("[diag]"))
        .map(str::to_string)
}

fn parse_scout_json_output<T: for<'de> Deserialize<'de>>(
    verb: &str,
    stdout: &str,
    stderr: &str,
    success: bool,
    status_desc: &str,
) -> Result<T, String> {
    // a dependency warning can land on stdout ahead of the document, so take the last non-empty line
    let line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .map(str::trim)
        .unwrap_or_default();

    // surface structured CLI `{"error": "..."}` payloads before deserializing T so errors
    // (like `needs_upgrade`, `database not found`, or `delete-video` failures) are never masked
    if !line.is_empty() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
            if let Some(err_msg) = val
                .get("error")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Err(err_msg.to_string());
            }
        }
    }

    if !success {
        return Err(last_stderr_error_line(stderr).unwrap_or_else(|| {
            format!("Scene Scout {verb} failed ({status_desc}). Check the console for details.")
        }));
    }

    if line.is_empty() {
        return Err(last_stderr_error_line(stderr).unwrap_or_else(|| {
            format!("Scene Scout {verb} failed. Check the console for details.")
        }));
    }

    serde_json::from_str::<T>(line).map_err(|e| format!("Could not read Scene Scout output: {e}"))
}

/// runs a scout command that prints a single json document and parses it
pub(super) async fn scout_json<T: for<'de> Deserialize<'de>>(app: &AppHandle, args: &[&str]) -> Result<T, String> {
    let verb = args.first().copied().unwrap_or("scout");
    let (mut child, _) = spawn_scout(app, verb, args)?;
    let stderr = child.stderr.take().ok_or("Scene Scout produced no stderr stream.")?;
    let (stderr_task, stderr_accum) = forward_stderr(app, stderr);

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("Failed to run the AMVerge CLI: {e}"))?;
    let _ = stderr_task.await;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr_text = stderr_accum.lock().map(|s| s.clone()).unwrap_or_default();
    parse_scout_json_output(
        verb,
        &stdout,
        &stderr_text,
        output.status.success(),
        &output.status.to_string(),
    )
}

/// what a streaming `--json` run printed: its final `{"done": true}` document and any `{"error"}` line
#[derive(Default)]
pub(super) struct JsonRun {
    pub done: Option<serde_json::Value>,
    pub error: Option<String>,
}

/// reads a streaming run's stdout to the end, handing every other json line to `on_progress`
pub(super) async fn read_json_lines_from<R: tokio::io::AsyncRead + Unpin>(
    stdout: R,
    mut on_progress: impl FnMut(serde_json::Value),
) -> JsonRun {
    let mut run = JsonRun::default();
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    while let Ok(Some(line)) = read_lossy_line_async(&mut reader, &mut buf).await {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
            continue;
        };
        if let Some(message) = value.get("error").and_then(|v| v.as_str()) {
            run.error = Some(message.to_string());
        } else if value.get("done").and_then(|v| v.as_bool()) == Some(true) {
            run.done = Some(value);
        } else {
            on_progress(value);
        }
    }
    run
}

pub(super) async fn read_json_lines(
    stdout: tokio::process::ChildStdout,
    on_progress: impl FnMut(serde_json::Value),
) -> JsonRun {
    read_json_lines_from(stdout, on_progress).await
}

/// a json file in the temp folder for a cli argument, deleted when dropped
pub(super) struct TempFile(std::path::PathBuf);

impl TempFile {
    pub fn write_json(prefix: &str, value: &impl Serialize) -> Result<Self, String> {
        let id = uuid::Uuid::new_v4().simple();
        let path = std::env::temp_dir().join(format!("{prefix}_{}_{id}.json", std::process::id()));
        let body = serde_json::to_vec(value).map_err(|e| format!("Could not write {prefix}: {e}"))?;
        std::fs::write(&path, body).map_err(|e| format!("Could not write {prefix}: {e}"))?;
        Ok(Self(path))
    }

    pub fn path_str(&self) -> &str {
        self.0.to_str().unwrap_or_default()
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// read `processed_videos` across one or more databases in a single stdlib-only
/// `python -s` pass (~14 ms for 7 dbs vs spawning n full Typer/Rich cli processes)
pub(super) async fn fast_list_videos_batch(
    app: &AppHandle,
    root: &str,
    databases: &[String],
) -> Option<std::collections::HashMap<String, Vec<ScoutVideo>>> {
    if databases.is_empty() {
        return Some(std::collections::HashMap::new());
    }

    let py_exe = if cfg!(debug_assertions) {
        dev_python_exe().ok().filter(|p| p.is_file())
    } else {
        ai_env_python(app).ok().filter(|p| p.is_file())
    }?;

    const PY_SCRIPT: &str = r#"import json, os, re, sqlite3, sys
from pathlib import Path
root = Path(sys.argv[1]).expanduser().resolve()
SUFS = {'.scoutdb', '.db', '.scdb', '.sqlite', '.sqlite3'}
UNSAFE = re.compile(r'[^A-Za-z0-9._-]+')
def resolve_db(s):
    low = s.lower()
    if '/' in s or '\\' in s or Path(s).is_absolute():
        p = Path(s).expanduser()
        if p.is_file():
            return p.resolve()
        if p.suffix.lower() not in SUFS:
            p = p.with_suffix('.scoutdb')
        return p.resolve()
    if any(low.endswith(x) for x in SUFS):
        in_root = root / s
        if in_root.is_file():
            return in_root.resolve()
        p = Path(s).expanduser()
        return p.resolve() if p.is_file() else in_root
    stem = UNSAFE.sub('_', s.strip()).strip('._-')[:64] or 'database'
    return root / f'{stem}.scoutdb'

def basename_any_os(fp):
    cleaned = str(fp).rstrip('/\\')
    if not cleaned:
        return str(fp)
    return cleaned.replace('\\', '/').rsplit('/', 1)[-1]

out = {}
had_error = False
for raw in sys.argv[2:]:
    p = resolve_db(raw)
    if not p.is_file():
        out[raw] = []
        continue
    conn = None
    try:
        conn = sqlite3.connect(str(p), timeout=5.0)
        uv = conn.execute('PRAGMA user_version').fetchone()[0]
        if uv and uv > 4:
            had_error = True
            continue
        pv_cols = {r[1] for r in conn.execute('PRAGMA table_info(processed_videos)').fetchall()}
        if 'scene_count' in pv_cols:
            rows = conn.execute(
                "SELECT id, filepath, COALESCE(NULLIF(TRIM(status), ''), 'completed'), COALESCE(modified_at, 0.0), COALESCE(scene_count, 0) "
                'FROM processed_videos ORDER BY id DESC'
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT v.id, v.filepath, COALESCE(NULLIF(TRIM(v.status), ''), 'completed'), COALESCE(v.modified_at, 0.0), COUNT(s.id) "
                'FROM processed_videos v LEFT JOIN scene_embeddings s ON s.video_id = v.id '
                'GROUP BY v.id ORDER BY v.id DESC'
            ).fetchall()
        out[raw] = [{
            'id': r[0],
            'filepath': r[1],
            'name': basename_any_os(r[1]),
            'sceneCount': max(0, int(r[4] or 0)),
            'status': r[2],
            'modifiedAt': float(r[3] or 0.0),
        } for r in rows]
    except Exception:
        had_error = True
    finally:
        if conn is not None:
            conn.close()
if had_error:
    sys.exit(1)
print(json.dumps(out, separators=(',', ':')))"#;

    let mut std_cmd = std::process::Command::new(py_exe);
    apply_no_window(&mut std_cmd);
    crate::utils::sidecar::sanitize_python_env(&mut std_cmd);
    apply_ai_env_vars(app, &mut std_cmd);
    std_cmd
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .arg("-S")
        .arg("-c")
        .arg(PY_SCRIPT)
        .arg(root)
        .args(databases)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let child = tokio::process::Command::from(std_cmd).spawn().ok()?;
    let pid = child.id().unwrap_or_default();
    bind_to_app_lifetime(pid);
    let output = child.wait_with_output().await.ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout.lines().rev().find(|l| !l.trim().is_empty())?;
    serde_json::from_str(line).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::types::{DatabaseEnvelope, DeletedEnvelope, ResultsEnvelope};

    #[test]
    fn scout_json_surfaces_error_key_even_when_shape_matches_deleted_envelope() {
        let err = parse_scout_json_output::<DeletedEnvelope>(
            "delete-video",
            r#"{"deleted":false,"error":"database not found at /x.scoutdb"}"#,
            "",
            false,
            "exit status: 1",
        )
        .err()
        .expect("must return error instead of Ok(false)");
        assert!(err.contains("database not found"));
    }

    #[test]
    fn scout_json_surfaces_needs_upgrade_error_cleanly() {
        let err = parse_scout_json_output::<DatabaseEnvelope>(
            "open",
            r#"{"error":"Database requires upgrade to v4","schemaStatus":"needs_upgrade"}"#,
            "",
            false,
            "exit status: 1",
        )
        .err()
        .expect("must return CLI error");
        assert!(err.contains("requires upgrade"));
    }

    #[test]
    fn scout_json_fails_on_nonzero_exit_without_json_error() {
        let err = parse_scout_json_output::<ResultsEnvelope>(
            "search",
            "UserWarning: something",
            "[diag] boot\nRuntimeError: model missing\n",
            false,
            "exit status: 1",
        )
        .err()
        .expect("must fail on non-zero exit");
        assert!(err.contains("RuntimeError: model missing"));
    }

    #[test]
    fn scout_json_ignores_null_error_field_on_success() {
        let parsed = parse_scout_json_output::<ResultsEnvelope>(
            "search",
            r#"{"results":[],"error":null}"#,
            "",
            true,
            "exit status: 0",
        )
        .expect("valid success payload with null error should parse");
        assert!(parsed.results.is_empty());
    }

    #[tokio::test]
    async fn read_json_lines_survives_non_utf8_noise_before_done_document() {
        let raw: &[u8] = b"bad \xff\xfe bytes\n{\"stage\":\"indexing\",\"done\":1,\"total\":2}\n{\"done\":true,\"scenes\":9}\n";
        let mut progress_count = 0usize;
        let run = read_json_lines_from(std::io::Cursor::new(raw), |_| {
            progress_count += 1;
        })
        .await;
        assert_eq!(progress_count, 1);
        assert_eq!(
            run.done.as_ref().and_then(|v| v.get("scenes")).and_then(|v| v.as_u64()),
            Some(9)
        );
    }
}
