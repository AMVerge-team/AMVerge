use serde::Serialize;
use tauri::AppHandle;

use super::backend::{http_client, read_config_var};
use crate::utils::logging::{console_log, emit_rust_warn};

const BUILD_NOTIFICATIONS_API_URL: Option<&str> = option_env!("AMVERGE_NOTIFICATIONS_API_URL");
const BUILD_ADMIN_API_URL: Option<&str> = option_env!("VITE_ADMIN_API_URL");
const BUILD_API_BASE_URL: Option<&str> = option_env!("AMVERGE_API_BASE_URL");
const BUILD_BUG_REPORT_API_URL: Option<&str> = option_env!("AMVERGE_BUG_REPORT_API_URL");
const BUILD_NOTIFICATIONS_API_KEY: Option<&str> = option_env!("AMVERGE_NOTIFICATIONS_API_KEY");
const BUILD_BUG_REPORT_API_KEY: Option<&str> = option_env!("AMVERGE_BUG_REPORT_API_KEY");

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupNotification {
    pub id: String,
    pub target_version: Option<String>,
    pub title: String,
    pub body_markdown: String,
    pub banner_image_url: Option<String>,
    pub created_at: Option<String>,
}

fn resolve_notifications_endpoint(base: &str, app_version: Option<&str>) -> Result<String, String> {
    let mut url = reqwest::Url::parse(base)
        .map_err(|e| format!("Invalid notifications URL `{base}`: {e}"))?;

    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(format!("Notifications URL must use http or https: `{base}`"));
    }

    let current_path = url.path().trim_end_matches('/').to_string();
    if current_path.is_empty() || current_path == "/" {
        url.set_path("/api/notifications/startup");
    } else if !current_path.ends_with("/api/notifications/startup") {
        let next = format!("{}/api/notifications/startup", current_path);
        url.set_path(&next);
    }

    if let Some(version) = app_version {
        let trimmed = version.trim();
        if !trimmed.is_empty() {
            url.query_pairs_mut().append_pair("version", trimmed);
        }
    }
    Ok(url.into())
}

fn same_origin_host(a: &str, b: &str) -> bool {
    let (Ok(ua), Ok(ub)) = (reqwest::Url::parse(a), reqwest::Url::parse(b)) else {
        return false;
    };
    ua.scheme() == ub.scheme()
        && ua.host_str().is_some()
        && ua.host_str() == ub.host_str()
        && ua.port_or_known_default() == ub.port_or_known_default()
}

fn get_string(value: &serde_json::Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(v) = value.get(*key) {
            if let Some(s) = v.as_str() {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            } else if !v.is_null() {
                let as_text = v.to_string();
                if !as_text.is_empty() {
                    return Some(as_text.trim_matches('"').to_string());
                }
            }
        }
    }
    None
}

fn get_bool(value: &serde_json::Value, keys: &[&str], default_value: bool) -> bool {
    for key in keys {
        if let Some(v) = value.get(*key) {
            if let Some(b) = v.as_bool() {
                return b;
            }
            if let Some(s) = v.as_str() {
                let lowered = s.trim().to_ascii_lowercase();
                if lowered == "true" || lowered == "1" {
                    return true;
                }
                if lowered == "false" || lowered == "0" {
                    return false;
                }
            }
        }
    }
    default_value
}

fn normalize_version_for_match(version: &str) -> String {
    version
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string()
}

fn extract_notification_rows(parsed_json: &serde_json::Value) -> Vec<serde_json::Value> {
    if let Some(array) = parsed_json.get("notifications").and_then(|v| v.as_array()) {
        array.clone()
    } else if let Some(array) = parsed_json
        .get("data")
        .and_then(|v| v.get("notifications"))
        .and_then(|v| v.as_array())
    {
        array.clone()
    } else if let Some(object) = parsed_json.get("notification") {
        if object.is_null() {
            Vec::new()
        } else {
            vec![object.clone()]
        }
    } else if parsed_json.is_object()
        && parsed_json.get("id").is_some()
        && parsed_json.get("title").is_some()
    {
        vec![parsed_json.clone()]
    } else if let Some(array) = parsed_json.as_array() {
        array.clone()
    } else {
        Vec::new()
    }
}

fn parse_notification_row(row: &serde_json::Value) -> Option<StartupNotification> {
    let id = get_string(row, &["id"])?;
    let title = get_string(row, &["title"])?;
    let body_markdown = get_string(row, &["bodyMarkdown", "body_markdown"])?;

    Some(StartupNotification {
        id,
        target_version: get_string(row, &["targetVersion", "target_version"]),
        title,
        body_markdown,
        banner_image_url: get_string(row, &["bannerImageUrl", "banner_image_url"]),
        created_at: get_string(row, &["createdAt", "created_at"]),
    })
}

#[tauri::command]
pub async fn fetch_startup_notification(app: AppHandle) -> Result<Option<StartupNotification>, String> {
    let base_url = read_config_var("AMVERGE_NOTIFICATIONS_API_URL", BUILD_NOTIFICATIONS_API_URL)
        .or_else(|| read_config_var("VITE_ADMIN_API_URL", BUILD_ADMIN_API_URL))
        .or_else(|| read_config_var("AMVERGE_API_BASE_URL", BUILD_API_BASE_URL))
        .ok_or_else(|| "Startup notifications URL is not configured.".to_string())?;

    let app_version = app.package_info().version.to_string();
    let app_version_norm = normalize_version_for_match(&app_version);

    // Try version-scoped endpoint first, falling back to unversioned only if that fails.
    let endpoint_candidates: Vec<String> = vec![
        resolve_notifications_endpoint(&base_url, Some(&app_version))?,
        resolve_notifications_endpoint(&base_url, None)?,
    ];

    let client = http_client()?;

    let bug_report_url = read_config_var("AMVERGE_BUG_REPORT_API_URL", BUILD_BUG_REPORT_API_URL);
    let api_key = read_config_var("AMVERGE_NOTIFICATIONS_API_KEY", BUILD_NOTIFICATIONS_API_KEY)
        .or_else(|| {
            // Only reuse the bug-report API key when targeting the same host/origin.
            let same_host = bug_report_url
                .as_deref()
                .is_some_and(|bug_url| same_origin_host(&base_url, bug_url));
            if same_host {
                read_config_var("AMVERGE_BUG_REPORT_API_KEY", BUILD_BUG_REPORT_API_KEY)
            } else {
                None
            }
        });

    let mut rows: Vec<serde_json::Value> = Vec::new();
    let mut last_error: Option<String> = None;

    for endpoint in endpoint_candidates {
        console_log("NOTIFY|fetch", &format!("version={app_version} endpoint={endpoint}"));

        let mut request = client.get(&endpoint).header("accept", "application/json");
        if let Some(key) = &api_key {
            request = request.header("x-amverge-api-key", key);
        }

        let response = match request.send().await {
            Ok(r) => r,
            Err(e) => {
                last_error = Some(format!("Failed to fetch startup notifications: {e}"));
                continue;
            }
        };

        if !response.status().is_success() {
            last_error = Some(format!(
                "Notifications endpoint returned HTTP {}",
                response.status().as_u16()
            ));
            continue;
        }

        let raw = match response.text().await {
            Ok(text) => text,
            Err(e) => {
                last_error = Some(format!("Failed to read notifications response body: {e}"));
                continue;
            }
        };

        let parsed_json: serde_json::Value = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(e) => {
                let snippet: String = raw.chars().take(220).collect();
                last_error = Some(format!(
                    "Failed to parse notifications response: {e}. Body starts with: {snippet}"
                ));
                continue;
            }
        };

        // A valid 200 JSON payload succeeds even when there are no active notifications.
        last_error = None;
        rows = extract_notification_rows(&parsed_json);
        break;
    }

    if rows.is_empty() {
        if let Some(err) = last_error {
            emit_rust_warn(&app, "commands/notifications.rs:fetch_startup_notification", &err);
            return Err(err);
        }
        return Ok(None);
    }

    console_log("NOTIFY|rows", &format!("count={}", rows.len()));

    let matching = rows.into_iter().find_map(|row| {
        let is_active = get_bool(&row, &["isActive", "is_active"], true);
        if !is_active {
            return None;
        }

        let target_version = get_string(&row, &["targetVersion", "target_version"]);
        if target_version.as_deref().is_some_and(|v| {
            let target_norm = normalize_version_for_match(v);
            !target_norm.is_empty() && target_norm != app_version_norm
        }) {
            return None;
        }

        parse_notification_row(&row)
    });

    match matching {
        Some(notification) => {
            console_log(
                "NOTIFY|found",
                &format!("id={} version={app_version}", notification.id),
            );
            Ok(Some(notification))
        }
        None => {
            console_log("NOTIFY|none", &format!("version={app_version}"));
            Ok(None)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_object_is_not_treated_as_a_notification_row() {
        assert!(extract_notification_rows(&serde_json::json!({})).is_empty());
        assert!(extract_notification_rows(&serde_json::json!({ "ok": true })).is_empty());
        assert_eq!(
            extract_notification_rows(&serde_json::json!({ "id": "1", "title": "Hi", "bodyMarkdown": "x" })).len(),
            1
        );
    }

    #[test]
    fn same_origin_host_guards_api_key_fallback() {
        assert!(same_origin_host(
            "https://api.amverge.app/api/notifications",
            "https://api.amverge.app/api/bug-reports"
        ));
        assert!(!same_origin_host(
            "https://evil.example/api/notifications",
            "https://api.amverge.app/api/bug-reports"
        ));
    }
}
