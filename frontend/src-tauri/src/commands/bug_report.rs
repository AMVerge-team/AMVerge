use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use super::backend::{http_client, read_config_var};
use crate::utils::logging::emit_rust_warn;
use crate::utils::sanitize::{probe_video_error_meta, sanitize_text, VideoErrorMeta};

type HmacSha256 = Hmac<Sha256>;

const MAX_SCREENSHOT_COUNT: usize = 5;
const MAX_SCREENSHOT_RAW_BYTES: usize = 8 * 1024 * 1024;
const MAX_SCREENSHOT_BASE64_BYTES: usize = 12 * 1024 * 1024;
const MAX_TOTAL_SCREENSHOT_BASE64_BYTES: usize = 25 * 1024 * 1024;

const BUILD_BUG_REPORT_API_URL: Option<&str> = option_env!("AMVERGE_BUG_REPORT_API_URL");
const BUILD_CRASH_REPORT_API_URL: Option<&str> = option_env!("AMVERGE_CRASH_REPORT_API_URL");
const BUILD_BUG_REPORT_API_KEY: Option<&str> = option_env!("AMVERGE_BUG_REPORT_API_KEY");
const BUILD_BUG_REPORT_KEY_ID: Option<&str> = option_env!("AMVERGE_BUG_REPORT_KEY_ID");
const BUILD_BUG_REPORT_SIGNING_SECRET: Option<&str> =
    option_env!("AMVERGE_BUG_REPORT_SIGNING_SECRET");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BugReportRequest {
    pub bug_type: String,
    pub issue_text: String,
    pub pc_specs: Option<String>,
    pub contact: Option<String>,
    pub video_reference: Option<String>,
    pub screenshot_names: Vec<String>,
    pub screenshots: Option<Vec<ScreenshotAttachment>>,
    pub console_logs: Option<String>,
    pub console_log_count: Option<usize>,
    pub redaction_applied: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotAttachment {
    pub name: String,
    pub mime_type: String,
    pub size_bytes: usize,
    pub data_base64: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BugReportResponse {
    pub ok: bool,
    pub message: String,
    pub report_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DashboardBugReportPayload {
    bug_type: String,
    issue_text: String,
    pc_specs: Option<String>,
    contact: Option<String>,
    video_reference: Option<String>,
    video_url: Option<String>,
    screenshot_names: Vec<String>,
    screenshots: Vec<ScreenshotAttachment>,
    console_logs: Option<String>,
    console_log_count: Option<usize>,
    redaction_applied: bool,
    app_version: String,
    app_identifier: String,
    os: String,
    arch: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DashboardSubmitResponse {
    message: Option<String>,
    report_id: Option<String>,
}

fn normalize_optional_string(value: Option<String>) -> Option<String> {
    value.and_then(|v| {
        let t = v.trim();
        if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        }
    })
}

fn sanitize_attachment_filename(raw: &str) -> String {
    let basename = raw
        .trim()
        .rsplit(['/', '\\'])
        .find(|seg| !seg.trim().is_empty())
        .unwrap_or("screenshot");
    let cleaned = sanitize_text(basename).trim().to_string();
    if cleaned.is_empty() {
        "screenshot".to_string()
    } else {
        cleaned
    }
}

fn validate_and_sanitize_screenshots(
    screenshots: Vec<ScreenshotAttachment>,
) -> Result<Vec<ScreenshotAttachment>, String> {
    if screenshots.len() > MAX_SCREENSHOT_COUNT {
        return Err(format!(
            "You can attach up to {MAX_SCREENSHOT_COUNT} screenshots per bug report."
        ));
    }

    let mut total_base64_bytes = 0usize;
    let mut sanitized = Vec::with_capacity(screenshots.len());
    for mut att in screenshots {
        if !att
            .mime_type
            .trim()
            .to_ascii_lowercase()
            .starts_with("image/")
        {
            return Err("Only image files are allowed for screenshots.".to_string());
        }
        if att.size_bytes > MAX_SCREENSHOT_RAW_BYTES
            || att.data_base64.len() > MAX_SCREENSHOT_BASE64_BYTES
        {
            return Err("One or more screenshots exceed the 8MB limit.".to_string());
        }
        total_base64_bytes = total_base64_bytes.saturating_add(att.data_base64.len());
        if total_base64_bytes > MAX_TOTAL_SCREENSHOT_BASE64_BYTES {
            return Err("Total screenshot attachment size exceeds the limit.".to_string());
        }
        att.name = sanitize_attachment_filename(&att.name);
        sanitized.push(att);
    }

    Ok(sanitized)
}

fn resolve_signing_config(
    key_id: Option<String>,
    signing_secret: Option<String>,
    label: &str,
) -> Result<Option<(String, String)>, String> {
    match (key_id, signing_secret) {
        (Some(id), Some(secret)) => Ok(Some((id, secret))),
        (None, None) => Ok(None),
        _ => Err(format!(
            "Incomplete signing configuration for {label}: both key ID and signing secret must be configured together."
        )),
    }
}

async fn post_signed_dashboard_json<T: Serialize>(
    endpoint: &str,
    api_key: &str,
    payload: &T,
    label: &str,
) -> Result<(reqwest::StatusCode, Option<DashboardSubmitResponse>), String> {
    let client = http_client()?;

    let raw_body = serde_json::to_string(payload)
        .map_err(|e| format!("Failed to serialize {label} payload: {e}"))?;

    let key_id = read_config_var("AMVERGE_BUG_REPORT_KEY_ID", BUILD_BUG_REPORT_KEY_ID);
    let signing_secret = read_config_var(
        "AMVERGE_BUG_REPORT_SIGNING_SECRET",
        BUILD_BUG_REPORT_SIGNING_SECRET,
    );
    let signing = resolve_signing_config(key_id, signing_secret, label)?;

    let mut request_builder = client
        .post(endpoint)
        .header("content-type", "application/json")
        .header("x-amverge-api-key", api_key);

    if let Some((key_id, signing_secret)) = signing {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| format!("System clock is invalid: {e}"))?
            .as_secs();
        let ts_str = timestamp.to_string();

        let mut mac = HmacSha256::new_from_slice(signing_secret.as_bytes())
            .map_err(|e| format!("Invalid signing secret: {e}"))?;
        mac.update(ts_str.as_bytes());
        mac.update(b".");
        mac.update(raw_body.as_bytes());
        let signature = hex::encode(mac.finalize().into_bytes());

        request_builder = request_builder
            .header("x-amverge-key-id", key_id)
            .header("x-amverge-timestamp", ts_str)
            .header("x-amverge-signature", signature);
    }

    let response = request_builder
        .body(raw_body)
        .send()
        .await
        .map_err(|e| format!("Failed to submit {label}: {e}"))?;

    let status = response.status();
    let parsed = response.json::<DashboardSubmitResponse>().await.ok();
    Ok((status, parsed))
}

#[tauri::command]
pub async fn submit_bug_report(
    app: AppHandle,
    request: BugReportRequest,
) -> Result<BugReportResponse, String> {
    let endpoint = read_config_var("AMVERGE_BUG_REPORT_API_URL", BUILD_BUG_REPORT_API_URL)
        .ok_or_else(|| "Bug report endpoint is not configured on this build.".to_string())?;

    let api_key = read_config_var("AMVERGE_BUG_REPORT_API_KEY", BUILD_BUG_REPORT_API_KEY)
        .ok_or_else(|| "Bug report API key is not configured on this build.".to_string())?;

    let _ = request.redaction_applied;
    let bug_type = request.bug_type.trim().to_string();
    let issue_text = sanitize_text(request.issue_text.trim());
    if issue_text.is_empty() {
        return Ok(BugReportResponse {
            ok: false,
            message: "Issue description is required.".to_string(),
            report_id: None,
        });
    }

    let video_reference = normalize_optional_string(request.video_reference).map(|v| sanitize_text(&v));
    let console_logs = normalize_optional_string(request.console_logs).map(|v| sanitize_text(&v));
    if console_logs.is_none() {
        return Ok(BugReportResponse {
            ok: false,
            message: "Console logs are required for bug reports.".to_string(),
            report_id: None,
        });
    }

    let screenshots = match validate_and_sanitize_screenshots(request.screenshots.unwrap_or_default()) {
        Ok(valid) => valid,
        Err(message) => {
            return Ok(BugReportResponse {
                ok: false,
                message,
                report_id: None,
            });
        }
    };

    let screenshot_names: Vec<String> = if !screenshots.is_empty() {
        screenshots.iter().map(|s| s.name.clone()).collect()
    } else {
        request
            .screenshot_names
            .iter()
            .take(MAX_SCREENSHOT_COUNT)
            .map(|n| sanitize_attachment_filename(n))
            .collect()
    };

    let payload = DashboardBugReportPayload {
        bug_type,
        issue_text,
        pc_specs: normalize_optional_string(request.pc_specs).map(|v| sanitize_text(&v)),
        contact: normalize_optional_string(request.contact),
        video_reference: video_reference.clone(),
        video_url: video_reference,
        screenshot_names,
        screenshots,
        console_logs,
        console_log_count: request.console_log_count,
        redaction_applied: true,
        app_version: app.package_info().version.to_string(),
        app_identifier: app.package_info().name.clone(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    };

    let (status, parsed) =
        post_signed_dashboard_json(&endpoint, &api_key, &payload, "bug report").await?;

    if !status.is_success() {
        let message = parsed
            .as_ref()
            .and_then(|b| b.message.clone())
            .unwrap_or_else(|| format!("Bug report endpoint returned HTTP {}.", status.as_u16()));

        return Ok(BugReportResponse {
            ok: false,
            message,
            report_id: None,
        });
    }

    let message = parsed
        .as_ref()
        .and_then(|b| b.message.clone())
        .unwrap_or_else(|| "Bug report submitted successfully.".to_string());

    let report_id = parsed.and_then(|b| b.report_id);

    Ok(BugReportResponse {
        ok: true,
        message,
        report_id,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportRequest {
    pub category: String,
    pub error_message: String,
    pub stack_trace: Option<String>,
    pub console_logs: Option<String>,
    pub video_path: Option<String>,
    pub fingerprint: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportResponse {
    pub ok: bool,
    pub skipped: bool,
    pub message: String,
    pub report_id: Option<String>,
    pub fingerprint: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DashboardCrashReportPayload {
    category: String,
    fingerprint: String,
    error_message: String,
    stack_trace: Option<String>,
    console_logs: Option<String>,
    video_meta: Option<VideoErrorMeta>,
    app_version: String,
    app_identifier: String,
    os: String,
    arch: String,
}

fn derive_crash_report_endpoint(bug_url: &str) -> Option<String> {
    let mut url = reqwest::Url::parse(bug_url.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return None;
    }
    let trimmed_path = url.path().trim_end_matches('/');
    let new_path = if let Some(base) = trimmed_path.strip_suffix("/api/bug-reports") {
        format!("{base}/api/crash-reports")
    } else if let Some(base) = trimmed_path.strip_suffix("/bug-reports") {
        format!("{base}/api/crash-reports")
    } else {
        format!("{trimmed_path}/api/crash-reports")
    };
    url.set_path(&new_path);
    Some(url.to_string())
}

fn resolve_crash_report_endpoint() -> Option<String> {
    if let Some(explicit) =
        read_config_var("AMVERGE_CRASH_REPORT_API_URL", BUILD_CRASH_REPORT_API_URL)
    {
        let parsed = reqwest::Url::parse(explicit.trim()).ok()?;
        if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() {
            return Some(parsed.to_string());
        }
        return None;
    }
    let bug_url = read_config_var("AMVERGE_BUG_REPORT_API_URL", BUILD_BUG_REPORT_API_URL)?;
    derive_crash_report_endpoint(&bug_url)
}

fn normalize_fingerprint_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        // Normalize 0x... hex literals so addresses/pointers don't fracture crash buckets.
        if i + 2 < bytes.len()
            && bytes[i] == b'0'
            && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X')
            && bytes[i + 2].is_ascii_hexdigit()
        {
            out.push_str("<hex>");
            i += 2;
            while i < bytes.len() && bytes[i].is_ascii_hexdigit() {
                i += 1;
            }
            continue;
        }

        // Collapse digit runs (line/column numbers, timestamps, frame counts, PIDs).
        if bytes[i].is_ascii_digit() {
            out.push_str("<n>");
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            continue;
        }

        let ch = text[i..].chars().next().unwrap();
        out.push(ch.to_ascii_lowercase());
        i += ch.len_utf8();
    }

    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_top_stack_frame(sanitized_stack: Option<&str>) -> Option<String> {
    let stack = sanitized_stack?;
    for raw_line in stack.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        // Skip JS error header lines like `Error: something went wrong`
        if !line.starts_with("at ") && !line.contains('@') && !line.contains("::") {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.contains("crashreporter") || lower.contains("errorboundary") {
            continue;
        }
        return Some(normalize_fingerprint_text(line));
    }
    None
}

fn compute_crash_fingerprint(
    category: &str,
    sanitized_error: &str,
    sanitized_stack: Option<&str>,
) -> String {
    let normalized = normalize_fingerprint_text(sanitized_error);
    let mut hasher = Sha256::new();
    hasher.update(category.trim().to_ascii_lowercase().as_bytes());
    hasher.update(b"::");
    hasher.update(normalized.as_bytes());
    if let Some(frame) = extract_top_stack_frame(sanitized_stack) {
        hasher.update(b"::");
        hasher.update(frame.as_bytes());
    }
    hex::encode(hasher.finalize())
}

static PENDING_PANIC_FILE: OnceLock<PathBuf> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPanicReport {
    pub category: String,
    pub error_message: String,
    pub stack_trace: Option<String>,
}

pub fn init_rust_panic_hook(app: &AppHandle) {
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = PENDING_PANIC_FILE.set(dir.join("pending_rust_panic.json"));
    }

    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "Rust panic".to_string()
        };

        let location = info
            .location()
            .map(|l| format!(" at {}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_default();
        let thread_name = std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_string();

        let backtrace = std::backtrace::Backtrace::force_capture();
        let report = PendingPanicReport {
            category: "rust_panic".to_string(),
            error_message: sanitize_text(&format!("[thread:{thread_name}] {payload}{location}")),
            stack_trace: Some(sanitize_text(&backtrace.to_string())),
        };

        if let Some(path) = PENDING_PANIC_FILE.get() {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_string(&report) {
                let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
                if std::fs::write(&tmp, &json).is_ok() && std::fs::rename(&tmp, path).is_err() {
                    let _ = std::fs::remove_file(path);
                    if std::fs::rename(&tmp, path).is_err() {
                        let _ = std::fs::remove_file(&tmp);
                        let _ = std::fs::write(path, &json);
                    }
                }
            }
        }

        previous_hook(info);
    }));
}

#[tauri::command]
pub fn take_pending_rust_panic(app: AppHandle) -> Option<PendingPanicReport> {
    let path = PENDING_PANIC_FILE
        .get()
        .cloned()
        .or_else(|| app.path().app_data_dir().ok().map(|d| d.join("pending_rust_panic.json")))?;

    let raw = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    serde_json::from_str::<PendingPanicReport>(&raw).ok()
}

#[tauri::command]
pub async fn submit_crash_report(
    app: AppHandle,
    request: CrashReportRequest,
) -> Result<CrashReportResponse, String> {
    let category = {
        let c = request.category.trim();
        if c.is_empty() {
            "runtime_error".to_string()
        } else {
            c.to_string()
        }
    };

    let sanitized_error = sanitize_text(request.error_message.trim());
    if sanitized_error.is_empty() {
        return Ok(CrashReportResponse {
            ok: false,
            skipped: true,
            message: "Error message is empty.".to_string(),
            report_id: None,
            fingerprint: String::new(),
        });
    }

    let sanitized_stack = normalize_optional_string(request.stack_trace).map(|s| sanitize_text(&s));
    let sanitized_logs = normalize_optional_string(request.console_logs).map(|s| sanitize_text(&s));

    let fingerprint = normalize_optional_string(request.fingerprint).unwrap_or_else(|| {
        compute_crash_fingerprint(&category, &sanitized_error, sanitized_stack.as_deref())
    });

    let Some(endpoint) = resolve_crash_report_endpoint() else {
        return Ok(CrashReportResponse {
            ok: false,
            skipped: true,
            message: "Crash report endpoint is not configured on this build.".to_string(),
            report_id: None,
            fingerprint,
        });
    };

    let Some(api_key) = read_config_var("AMVERGE_BUG_REPORT_API_KEY", BUILD_BUG_REPORT_API_KEY) else {
        return Ok(CrashReportResponse {
            ok: false,
            skipped: true,
            message: "Crash report API key is not configured on this build.".to_string(),
            report_id: None,
            fingerprint,
        });
    };

    // Probe only whitelisted technical codec metadata and discard `video_path` immediately.
    let video_meta = match normalize_optional_string(request.video_path) {
        Some(path) => {
            let app_handle = app.clone();
            tokio::task::spawn_blocking(move || probe_video_error_meta(&app_handle, &path))
                .await
                .ok()
                .flatten()
        }
        None => None,
    };

    let payload = DashboardCrashReportPayload {
        category,
        fingerprint: fingerprint.clone(),
        error_message: sanitized_error,
        stack_trace: sanitized_stack,
        console_logs: sanitized_logs,
        video_meta,
        app_version: app.package_info().version.to_string(),
        app_identifier: app.package_info().name.clone(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    };

    let (status, parsed) = match post_signed_dashboard_json(&endpoint, &api_key, &payload, "crash report").await {
        Ok(res) => res,
        Err(err) => {
            emit_rust_warn(&app, "commands/bug_report.rs:submit_crash_report", &err);
            return Err(err);
        }
    };

    if !status.is_success() {
        let message = parsed
            .as_ref()
            .and_then(|b| b.message.clone())
            .unwrap_or_else(|| format!("Crash report endpoint returned HTTP {}.", status.as_u16()));
        emit_rust_warn(&app, "commands/bug_report.rs:submit_crash_report", &message);

        return Ok(CrashReportResponse {
            ok: false,
            skipped: false,
            message,
            report_id: None,
            fingerprint,
        });
    }

    let message = parsed
        .as_ref()
        .and_then(|b| b.message.clone())
        .unwrap_or_else(|| "Crash report submitted.".to_string());

    let report_id = parsed.and_then(|b| b.report_id);

    Ok(CrashReportResponse {
        ok: true,
        skipped: false,
        message,
        report_id,
        fingerprint,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprint_normalizes_numbers_and_hex_and_uses_stack_frame() {
        let stack_a = "Error: FFmpeg failed\n    at exportClips (app://localhost/assets/useExport.js:120:14)";
        let stack_b = "Error: FFmpeg failed\n    at probeVideo (app://localhost/assets/App.js:598:9)";

        let fp1 = compute_crash_fingerprint(
            "export_error",
            "FFmpeg failed at frame 142 (0x7FF8A1B0)",
            Some(stack_a),
        );
        let fp2 = compute_crash_fingerprint(
            "export_error",
            "FFmpeg failed at frame 9999 (0x1234ABCD)",
            Some(stack_a),
        );
        let fp3 = compute_crash_fingerprint(
            "export_error",
            "FFmpeg failed at frame 142 (0x7FF8A1B0)",
            Some(stack_b),
        );

        assert_eq!(fp1, fp2);
        assert_ne!(fp1, fp3);
    }

    #[test]
    fn derive_crash_endpoint_preserves_query_and_rewrites_path() {
        assert_eq!(
            derive_crash_report_endpoint("https://dash.amverge.com/api/bug-reports?env=prod"),
            Some("https://dash.amverge.com/api/crash-reports?env=prod".to_string())
        );
        assert_eq!(
            derive_crash_report_endpoint("https://dash.amverge.com/v1/bug-reports/"),
            Some("https://dash.amverge.com/v1/api/crash-reports".to_string())
        );
        assert_eq!(
            derive_crash_report_endpoint("https://dash.amverge.com/"),
            Some("https://dash.amverge.com/api/crash-reports".to_string())
        );
        assert_eq!(derive_crash_report_endpoint("file:///etc/passwd"), None);
    }

    #[test]
    fn resolve_signing_config_fails_closed_when_partial() {
        assert!(resolve_signing_config(None, None, "bug report").unwrap().is_none());
        assert!(resolve_signing_config(Some("k1".into()), Some("s1".into()), "bug report")
            .unwrap()
            .is_some());
        assert!(resolve_signing_config(Some("k1".into()), None, "bug report").is_err());
        assert!(resolve_signing_config(None, Some("s1".into()), "bug report").is_err());
    }

    #[test]
    fn screenshot_validation_enforces_caps_and_strips_paths() {
        let make_att = |name: &str, size_bytes: usize, b64_len: usize| ScreenshotAttachment {
            name: name.to_string(),
            mime_type: "image/png".to_string(),
            size_bytes,
            data_base64: "A".repeat(b64_len),
        };

        let ok = validate_and_sanitize_screenshots(vec![make_att(
            r"C:\Users\Alice\Desktop\shot.png",
            1024,
            100,
        )])
        .unwrap();
        assert_eq!(ok[0].name, "shot.png");

        let too_many = (0..6).map(|i| make_att(&format!("s{i}.png"), 10, 16)).collect();
        assert!(validate_and_sanitize_screenshots(too_many).is_err());

        let too_big = vec![make_att("huge.png", MAX_SCREENSHOT_RAW_BYTES + 1, 16)];
        assert!(validate_and_sanitize_screenshots(too_big).is_err());

        let bad_mime = vec![ScreenshotAttachment {
            name: "bad.txt".to_string(),
            mime_type: "text/plain".to_string(),
            size_bytes: 10,
            data_base64: "AAAA".to_string(),
        }];
        assert!(validate_and_sanitize_screenshots(bad_mime).is_err());
    }
}
