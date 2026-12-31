//! ai model weights: a thin bridge over `amverge models --json`, which owns the registries and the download logic

use std::io::Read;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::state::ActiveFfmpegPids;
use crate::utils::logging::console_log;
use crate::utils::paths::STORAGE_MOVE_LOCK;
use crate::utils::process::{bind_to_app_lifetime, read_lossy_line_sync, PidListGuard};
use crate::utils::sidecar::{amverge_ai_command, amverge_exe_name};

/// serializes model downloads and deletions so concurrent calls never race on the same weights
static MODEL_MUTATION_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// rejects empty keys, CLI flags (leading `-`), whitespace, path separators, or control characters
fn validate_model_key(raw: &str) -> Result<&str, String> {
    if raw.is_empty() || raw.len() > 128 || raw != raw.trim() {
        return Err("Invalid model key.".to_string());
    }
    if raw.starts_with('-') {
        return Err(format!("Invalid model key '{raw}': must not start with '-'."));
    }
    let valid = raw
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '+'));
    if !valid {
        return Err(format!("Invalid model key '{raw}'."));
    }
    Ok(raw)
}

struct RunModelsOutput {
    stdout: String,
    stderr_lines: Vec<String>,
    success: bool,
    status_desc: String,
}

/// one model row from the cli
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub key: String,
    pub name: String,
    pub method: String,
    #[serde(default)]
    pub file: String,
    #[serde(default)]
    pub size_bytes: u64,
    pub downloaded: bool,
    /// short human name for the variant, e.g. "small"
    #[serde(default)]
    pub label: String,
    /// one line on the trade-off this variant makes
    #[serde(default)]
    pub summary: String,
}

/// the `amverge models --json` listing payload (depth, upscale, vocals, characters)
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsListPayload {
    #[serde(default)]
    pub depth: Vec<ModelInfo>,
    #[serde(default)]
    pub upscale: Vec<ModelInfo>,
    #[serde(default)]
    pub vocals: Vec<ModelInfo>,
    #[serde(default)]
    pub characters: Vec<ModelInfo>,
}

/// result of a download/delete action
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsActionResult {
    pub ok: bool,
    pub action: String,
    pub key: String,
    pub message: String,
}

/// the cli wraps a single action's result in `{"result": {...}}`
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelsActionResultEnvelope {
    result: ModelsActionResult,
}

/// runs `amverge models <args>`, returning lossily-decoded stdout/stderr and exit status
fn run_models(app: &AppHandle, args: &[&str]) -> Result<RunModelsOutput, String> {
    let mut cmd = amverge_ai_command(app)?;
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start amverge models: {e}"))?;
    let pid = child.id();
    bind_to_app_lifetime(pid);
    let _pid_guard = PidListGuard::register(app.state::<ActiveFfmpegPids>().pids.clone(), pid);

    let stdout_arc = Arc::new(Mutex::new(String::new()));
    let stderr_arc = Arc::new(Mutex::new(Vec::new()));

    let stdout_thread = child.stdout.take().map(|mut out| {
        let arc = stdout_arc.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = out.read_to_end(&mut bytes);
            let s = String::from_utf8_lossy(&bytes).into_owned();
            if let Ok(mut g) = arc.lock() {
                *g = s;
            }
        })
    });

    let stderr_thread = child.stderr.take().map(|err| {
        let arc = stderr_arc.clone();
        std::thread::spawn(move || {
            let mut lines = Vec::new();
            let mut reader = std::io::BufReader::new(err);
            let mut buf = Vec::new();
            while let Ok(Some(line)) = read_lossy_line_sync(&mut reader, &mut buf) {
                let t = line.trim().to_string();
                if !t.is_empty() {
                    console_log("MODELS", &t);
                    lines.push(t);
                }
            }
            if let Ok(mut g) = arc.lock() {
                *g = lines;
            }
        })
    });

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for amverge models: {e}"))?;
    if let Some(h) = stdout_thread {
        let _ = h.join();
    }
    if let Some(h) = stderr_thread {
        let _ = h.join();
    }

    let stdout = stdout_arc.lock().map(|g| g.clone()).unwrap_or_default();
    let stderr_lines = stderr_arc.lock().map(|g| g.clone()).unwrap_or_default();

    Ok(RunModelsOutput {
        stdout,
        stderr_lines,
        success: status.success(),
        status_desc: status.to_string(),
    })
}

fn format_models_failure(out: &RunModelsOutput) -> String {
    let stderr_text = out.stderr_lines.join("\n");
    let detail = if !stderr_text.trim().is_empty() {
        stderr_text
    } else {
        out.stdout.trim().chars().take(300).collect::<String>()
    };
    format!(
        "amverge {} failed ({}): {}",
        amverge_exe_name(),
        out.status_desc,
        detail
    )
}

/// the json payload from the last lines of stdout, since the ml stack prints notices on import
fn parse_models_json<T: serde::de::DeserializeOwned>(stdout: &str) -> Result<T, String> {
    if let Ok(parsed) = serde_json::from_str::<T>(stdout.trim()) {
        return Ok(parsed);
    }

    for line in stdout.lines().rev() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        if let Ok(parsed) = serde_json::from_str::<T>(trimmed) {
            return Ok(parsed);
        }
    }

    Err(format!(
        "amverge models returned no readable JSON. Output was: {}",
        stdout.trim().chars().take(300).collect::<String>()
    ))
}

fn decode_models_list(out: &RunModelsOutput) -> Result<ModelsListPayload, String> {
    if !out.success {
        return Err(format_models_failure(out));
    }
    parse_models_json::<ModelsListPayload>(&out.stdout).map_err(|parse_err| {
        if out.stderr_lines.is_empty() {
            parse_err
        } else {
            format!("{parse_err}\nStderr: {}", out.stderr_lines.join("\n"))
        }
    })
}

fn decode_models_action(out: &RunModelsOutput) -> Result<ModelsActionResult, String> {
    match parse_models_json::<ModelsActionResultEnvelope>(&out.stdout) {
        Ok(envelope) if out.success || !envelope.result.ok => Ok(envelope.result),
        Ok(_) => Err(format_models_failure(out)),
        Err(parse_err) => {
            if !out.success {
                Err(format_models_failure(out))
            } else if out.stderr_lines.is_empty() {
                Err(parse_err)
            } else {
                Err(format!("{parse_err}\nStderr: {}", out.stderr_lines.join("\n")))
            }
        }
    }
}

/// list all depth + upscale models with their download status and size
#[tauri::command]
pub async fn list_models(app: AppHandle) -> Result<ModelsListPayload, String> {
    let app_for_task = app.clone();
    tokio::task::spawn_blocking(move || -> Result<ModelsListPayload, String> {
        let out = run_models(&app_for_task, &["models", "--json"])?;
        decode_models_list(&out)
    })
    .await
    .map_err(|e| format!("list_models task panicked: {e}"))?
}

/// download one model weight by key
#[tauri::command]
pub async fn download_model(app: AppHandle, key: String) -> Result<ModelsActionResult, String> {
    validate_model_key(&key)?;
    let _mutation_guard = MODEL_MUTATION_LOCK.lock().await;
    let _storage_guard = STORAGE_MOVE_LOCK.try_lock().map_err(|_| {
        "Wait for the storage move to finish before downloading models.".to_string()
    })?;
    let app_for_task = app.clone();
    tokio::task::spawn_blocking(move || -> Result<ModelsActionResult, String> {
        let out = run_models(&app_for_task, &["models", "--json", "--download", &key])?;
        decode_models_action(&out)
    })
    .await
    .map_err(|e| format!("download_model task panicked: {e}"))?
}

/// delete one model weight by key
#[tauri::command]
pub async fn delete_model(app: AppHandle, key: String) -> Result<ModelsActionResult, String> {
    validate_model_key(&key)?;
    let _mutation_guard = MODEL_MUTATION_LOCK.lock().await;
    let _storage_guard = STORAGE_MOVE_LOCK.try_lock().map_err(|_| {
        "Wait for the storage move to finish before deleting models.".to_string()
    })?;
    let app_for_task = app.clone();
    tokio::task::spawn_blocking(move || -> Result<ModelsActionResult, String> {
        let out = run_models(&app_for_task, &["models", "--json", "--delete", &key])?;
        decode_models_action(&out)
    })
    .await
    .map_err(|e| format!("delete_model task panicked: {e}"))?
}

#[cfg(test)]
mod models_json_tests {
    use super::*;

    #[test]
    fn reads_clean_json() {
        let payload: ModelsListPayload =
            parse_models_json(r#"{"depth":[],"upscale":[{"key":"shufflecugan","name":"ShuffleCUGAN","method":"ml","downloaded":false,"scales":[2,4]}]}"#).unwrap();
        assert!(payload.depth.is_empty());
        assert_eq!(payload.upscale[0].key, "shufflecugan");
    }

    #[test]
    fn reads_json_after_library_noise() {
        // the ml stack prints on import, so the payload is only the last line
        let stdout = concat!(
            "xFormers not available\n",
            "UserWarning: torch was compiled without flash attention\n",
            r#"{"result":{"ok":true,"action":"download","key":"vits","message":"Downloaded: vits"}}"#,
            "\n",
        );

        let envelope: ModelsActionResultEnvelope = parse_models_json(stdout).unwrap();
        assert!(envelope.result.ok);
        assert_eq!(envelope.result.key, "vits");
    }

    #[test]
    fn reads_json_followed_by_trailing_noise() {
        let stdout = concat!(
            r#"{"result":{"ok":true,"action":"delete","key":"vitb","message":"Deleted: vitb"}}"#,
            "\nSome trailing chatter\n",
        );

        let envelope: ModelsActionResultEnvelope = parse_models_json(stdout).unwrap();
        assert_eq!(envelope.result.action, "delete");
    }

    #[test]
    fn error_quotes_the_output_when_nothing_parses() {
        let result = parse_models_json::<ModelsListPayload>("Traceback (most recent call last):");
        let message = result.err().expect("must fail");
        assert!(message.contains("Traceback"), "error should quote the output: {message}");
    }

    #[test]
    fn validate_model_key_rejects_flags_and_unsafe_chars() {
        assert!(validate_model_key("vits").is_ok());
        assert!(validate_model_key("rife-v4.26").is_ok());
        assert!(validate_model_key("artcnn_c4f32").is_ok());

        assert!(validate_model_key("").is_err());
        assert!(validate_model_key("--delete").is_err());
        assert!(validate_model_key("-v").is_err());
        assert!(validate_model_key(" vits").is_err());
        assert!(validate_model_key("../evil").is_err());
        assert!(validate_model_key("key with space").is_err());
    }

    #[test]
    fn nonzero_exit_with_stdout_warning_preserves_stderr_traceback() {
        let out = RunModelsOutput {
            stdout: "UserWarning: xFormers not available\n".to_string(),
            stderr_lines: vec!["RuntimeError: CUDA out of memory".to_string()],
            success: false,
            status_desc: "exit status: 1".to_string(),
        };
        let list_err = decode_models_list(&out).err().expect("must fail");
        assert!(list_err.contains("CUDA out of memory"), "lost stderr: {list_err}");

        let action_err = decode_models_action(&out).err().expect("must fail");
        assert!(action_err.contains("CUDA out of memory"), "lost stderr: {action_err}");
    }

    #[test]
    fn nonzero_exit_with_structured_not_ok_action_preserves_payload() {
        let out = RunModelsOutput {
            stdout: r#"{"result":{"ok":false,"action":"download","key":"bad","message":"Unknown key: bad"}}"#.to_string(),
            stderr_lines: vec![],
            success: false,
            status_desc: "exit status: 1".to_string(),
        };
        let res = decode_models_action(&out).expect("structured ok:false should decode");
        assert!(!res.ok);
        assert_eq!(res.message, "Unknown key: bad");
    }
}
