use std::time::{SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use super::backend::{http_client, read_config_var};
use crate::utils::sanitize::{probe_video_error_meta, sanitize_text, VideoErrorMeta};

type HmacSha256 = Hmac<Sha256>;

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

async fn post_signed_dashboard_json<T: Serialize>(
    endpoint: &str,
    api_key: &str,
    payload: &T,
    label: &str,
) -> Result<(reqwest::StatusCode, Option<DashboardSubmitResponse>), String> {
    let client = http_client()?;

    let raw_body = serde_json::to_string(payload)
        .map_err(|e| format!("Failed to serialize {label} payload: {e}"))?;

    let mut request_builder = client
        .post(endpoint)
        .header("content-type", "application/json")
        .header("x-amverge-api-key", api_key)
        .body(raw_body.clone());

    let key_id = read_config_var("AMVERGE_BUG_REPORT_KEY_ID", BUILD_BUG_REPORT_KEY_ID);
    let signing_secret = read_config_var(
        "AMVERGE_BUG_REPORT_SIGNING_SECRET",
        BUILD_BUG_REPORT_SIGNING_SECRET,
    );

    if let (Some(key_id), Some(signing_secret)) = (key_id, signing_secret) {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| format!("System clock is invalid: {e}"))?
            .as_secs();
        let signed_payload = format!("{timestamp}.{raw_body}");

        let mut mac = HmacSha256::new_from_slice(signing_secret.as_bytes())
            .map_err(|e| format!("Invalid signing secret: {e}"))?;
        mac.update(signed_payload.as_bytes());
        let signature = hex::encode(mac.finalize().into_bytes());

        request_builder = request_builder
            .header("x-amverge-key-id", key_id)
            .header("x-amverge-timestamp", timestamp.to_string())
            .header("x-amverge-signature", signature);
    }

    let response = request_builder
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

    let bug_type = request.bug_type.trim().to_string();
    let issue_text = request.issue_text.trim().to_string();
    if issue_text.is_empty() {
        return Ok(BugReportResponse {
            ok: false,
            message: "Issue description is required.".to_string(),
            report_id: None,
        });
    }

    let video_reference = normalize_optional_string(request.video_reference);
    let console_logs = normalize_optional_string(request.console_logs);
    if console_logs.is_none() {
        return Ok(BugReportResponse {
            ok: false,
            message: "Console logs are required for bug reports.".to_string(),
            report_id: None,
        });
    }

    let payload = DashboardBugReportPayload {
        bug_type,
        issue_text,
        pc_specs: normalize_optional_string(request.pc_specs),
        contact: normalize_optional_string(request.contact),
        video_reference: video_reference.clone(),
        video_url: video_reference,
        screenshot_names: request.screenshot_names,
        screenshots: request.screenshots.unwrap_or_default(),
        console_logs,
        console_log_count: request.console_log_count,
        redaction_applied: request.redaction_applied.unwrap_or(false),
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

fn resolve_crash_report_endpoint() -> Option<String> {
    if let Some(explicit) = read_config_var("AMVERGE_CRASH_REPORT_API_URL", BUILD_CRASH_REPORT_API_URL) {
        return Some(explicit);
    }
    let bug_url = read_config_var("AMVERGE_BUG_REPORT_API_URL", BUILD_BUG_REPORT_API_URL)?;
    let trimmed = bug_url.trim_end_matches('/');
    if let Some(base) = trimmed.strip_suffix("/api/bug-reports") {
        Some(format!("{base}/api/crash-reports"))
    } else if let Some(base) = trimmed.strip_suffix("/bug-reports") {
        Some(format!("{base}/api/crash-reports"))
    } else {
        Some(format!("{trimmed}/api/crash-reports"))
    }
}

fn compute_crash_fingerprint(category: &str, sanitized_error: &str) -> String {
    let normalized = sanitized_error
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(category.trim().to_ascii_lowercase().as_bytes());
    hasher.update(b"::");
    hasher.update(normalized.as_bytes());
    hex::encode(hasher.finalize())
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

    let fingerprint = normalize_optional_string(request.fingerprint)
        .unwrap_or_else(|| compute_crash_fingerprint(&category, &sanitized_error));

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

    let sanitized_stack = normalize_optional_string(request.stack_trace).map(|s| sanitize_text(&s));
    let sanitized_logs = normalize_optional_string(request.console_logs).map(|s| sanitize_text(&s));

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

    let (status, parsed) =
        post_signed_dashboard_json(&endpoint, &api_key, &payload, "crash report").await?;

    if !status.is_success() {
        let message = parsed
            .as_ref()
            .and_then(|b| b.message.clone())
            .unwrap_or_else(|| format!("Crash report endpoint returned HTTP {}.", status.as_u16()));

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
