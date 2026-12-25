//! community events: browsing is public, hosting needs a discord session whose token stays in rust

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::auth::{discard_rejected_session_async, session_token_async};
use super::backend::{api_base_url, api_url, http_client};

const HYETTA_EVENTS_URL: &str = "https://hyetta.net/api/events";
/// the grid waits on this fetch, so a slow hyetta can't hold it for the client's full 20s
const HYETTA_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsResponse {
    pub ok: bool,
    pub message: Option<String>,
    pub events: Vec<Value>,
    /// seconds left on the submit cooldown, set by `fetch_my_events`
    pub submit_cooldown_seconds: Option<u64>,
    /// a hosting ban with its reason, length and whether the user was told
    pub ban: Option<HostBan>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostBan {
    pub banned: bool,
    pub banned_until: Option<String>,
    pub ban_is_permanent: bool,
    pub ban_reason: Option<String>,
    /// false while the user still has to be shown the one-shot notice
    pub notice_seen: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventMutationResponse {
    pub ok: bool,
    pub message: Option<String>,
    pub event: Option<Value>,
    /// set on a cooldown refusal so the app starts the same countdown
    pub retry_after_seconds: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoUploadUrlResponse {
    pub ok: bool,
    pub message: Option<String>,
    pub upload_url: Option<String>,
    pub public_url: Option<String>,
    pub content_type: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiVideoUploadUrlBody {
    upload_url: Option<String>,
    public_url: Option<String>,
    content_type: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventSubmission {
    pub title: String,
    pub description: String,
    pub discord_invite_url: String,
    /// the event's page if it is also on hyetta; the server checks the host
    pub hyetta_url: Option<String>,
    /// optional youtube or direct video url for the host's announcement video
    pub announcement_video_url: Option<String>,
    pub prize_pool: Option<String>,
    /// "contest" or "hour"; the server rejects anything else back to "contest"
    pub event_type: Option<String>,
    /// the name shown publicly; empty hosts anonymously. moderators still see the account
    pub host_name: Option<String>,
    /// 1-24, only meaningful for an hour contest. the server validates the range
    pub duration_hours: Option<u32>,
    pub starts_at: String,
    pub ends_at: String,
    pub thumbnail: Option<EventThumbnailPayload>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventThumbnailPayload {
    pub mime_type: String,
    pub data_base64: String,
}

#[derive(Debug, Deserialize)]
struct ApiEventsBody {
    events: Option<Vec<Value>>,
    message: Option<String>,
    #[serde(rename = "submitCooldownSeconds")]
    submit_cooldown_seconds: Option<u64>,
    ban: Option<HostBan>,
}

#[derive(Debug, Deserialize)]
struct ApiEventBody {
    event: Option<Value>,
    message: Option<String>,
    #[serde(rename = "retryAfterSeconds")]
    retry_after_seconds: Option<u64>,
}

fn validate_event_id(event_id: &str) -> Result<&str, String> {
    let trimmed = event_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid event identifier.".to_string());
    }
    Ok(trimmed)
}

/// makes the api's relative thumbnail links absolute, since only rust knows the host
fn absolutize_thumbnails(base: &str, events: &mut [Value]) {
    for event in events.iter_mut() {
        let Some(object) = event.as_object_mut() else {
            continue;
        };

        let relative = match object.get("thumbnailUrl").and_then(|v| v.as_str()) {
            Some(url) if url.starts_with('/') && !url.starts_with("//") => url.to_string(),
            _ => continue,
        };

        object.insert(
            "thumbnailUrl".to_string(),
            Value::String(format!("{base}{relative}")),
        );
    }
}

async fn require_session() -> Result<String, String> {
    session_token_async()
        .await
        .ok_or_else(|| "Sign in with Discord to continue.".to_string())
}

async fn read_events(url: String, token: Option<String>) -> Result<EventsResponse, String> {
    let client = http_client()?;
    let had_token = token.is_some();
    let mut request = client.get(url);

    if let Some(token) = token {
        request = request.bearer_auth(token);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Could not reach AMVerge: {e}"))?;

    let status = response.status();
    let parsed = response.json::<ApiEventsBody>().await.ok();

    if !status.is_success() {
        if had_token && status == reqwest::StatusCode::UNAUTHORIZED {
            discard_rejected_session_async().await;
            return Ok(EventsResponse {
                ok: false,
                message: Some("Your sign-in has expired. Sign in with Discord again.".to_string()),
                events: Vec::new(),
                submit_cooldown_seconds: None,
                ban: None,
            });
        }

        let message = parsed
            .and_then(|body| body.message)
            .unwrap_or_else(|| format!("Events request failed with HTTP {}.", status.as_u16()));

        return Ok(EventsResponse {
            ok: false,
            message: Some(message),
            events: Vec::new(),
            submit_cooldown_seconds: None,
            ban: None,
        });
    }

    let cooldown = parsed.as_ref().and_then(|body| body.submit_cooldown_seconds);
    // only a live ban is worth carrying; the server sends the row either way
    let ban = parsed
        .as_ref()
        .and_then(|body| body.ban.clone())
        .filter(|ban| ban.banned);
    let mut events = parsed.and_then(|body| body.events).unwrap_or_default();
    absolutize_thumbnails(&api_base_url()?, &mut events);

    Ok(EventsResponse {
        ok: true,
        message: None,
        events,
        submit_cooldown_seconds: cooldown,
        ban,
    })
}

/// `scope` is "active" or "past"; anything else is rejected by the api
#[tauri::command]
pub async fn fetch_events(scope: Option<String>) -> Result<EventsResponse, String> {
    let scope = match scope.as_deref() {
        Some("past") => "past",
        _ => "active",
    };

    read_events(api_url(&format!("/api/events?scope={scope}"))?, None).await
}

/// hyetta's public events, raw; the webview date-filters and maps them onto its own event shape
#[tauri::command]
pub async fn fetch_hyetta_events() -> Result<Vec<Value>, String> {
    let response = http_client()?
        .get(HYETTA_EVENTS_URL)
        .timeout(HYETTA_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("Could not reach Hyetta: {e}"))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("Hyetta events request failed with HTTP {}.", status.as_u16()));
    }

    let body = response
        .json::<ApiEventsBody>()
        .await
        .map_err(|e| format!("Could not read Hyetta events: {e}"))?;

    Ok(body.events.unwrap_or_default())
}

/// the signed-in host's own events, including ones still awaiting review
#[tauri::command]
pub async fn fetch_my_events() -> Result<EventsResponse, String> {
    let token = require_session().await?;
    read_events(api_url("/api/events/mine")?, Some(token)).await
}

async fn send_submission(
    url: String,
    method: reqwest::Method,
    submission: EventSubmission,
) -> Result<EventMutationResponse, String> {
    let token = require_session().await?;
    let client = http_client()?;

    let response = client
        .request(method, url)
        .bearer_auth(token)
        .json(&submission)
        .send()
        .await
        .map_err(|e| format!("Could not reach AMVerge: {e}"))?;

    let status = response.status();
    let parsed = response.json::<ApiEventBody>().await.ok();
    let retry_after = parsed.as_ref().and_then(|body| body.retry_after_seconds);

    if !status.is_success() {
        // a refused token fails every later request, so drop it and ask to sign in again
        if status == reqwest::StatusCode::UNAUTHORIZED {
            discard_rejected_session_async().await;
            return Ok(EventMutationResponse {
                ok: false,
                message: Some("Your sign-in has expired. Sign in with Discord again.".to_string()),
                event: None,
                retry_after_seconds: None,
            });
        }

        return Ok(EventMutationResponse {
            ok: false,
            message: Some(
                parsed
                    .and_then(|body| body.message)
                    .unwrap_or_else(|| format!("Request failed with HTTP {}.", status.as_u16())),
            ),
            event: None,
            retry_after_seconds: retry_after,
        });
    }

    let mut event = parsed.and_then(|body| body.event);
    if let (Some(ev), Ok(base)) = (event.as_mut(), api_base_url()) {
        absolutize_thumbnails(&base, std::slice::from_mut(ev));
    }

    Ok(EventMutationResponse {
        ok: true,
        message: None,
        event,
        retry_after_seconds: None,
    })
}

#[tauri::command]
pub async fn submit_event_request(
    submission: EventSubmission,
) -> Result<EventMutationResponse, String> {
    send_submission(api_url("/api/events")?, reqwest::Method::POST, submission).await
}

async fn post_or_delete(url: String, method: reqwest::Method) -> Result<EventMutationResponse, String> {
    let token = require_session().await?;
    let client = http_client()?;

    let response = client
        .request(method, url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Could not reach AMVerge: {e}"))?;

    let status = response.status();
    let parsed = response.json::<ApiEventBody>().await.ok();
    let retry_after = parsed.as_ref().and_then(|body| body.retry_after_seconds);

    if !status.is_success() {
        // a refused token fails every later request, so drop it and ask to sign in again
        if status == reqwest::StatusCode::UNAUTHORIZED {
            discard_rejected_session_async().await;
            return Ok(EventMutationResponse {
                ok: false,
                message: Some("Your sign-in has expired. Sign in with Discord again.".to_string()),
                event: None,
                retry_after_seconds: None,
            });
        }

        return Ok(EventMutationResponse {
            ok: false,
            message: Some(
                parsed
                    .and_then(|body| body.message)
                    .unwrap_or_else(|| format!("Request failed with HTTP {}.", status.as_u16())),
            ),
            event: None,
            retry_after_seconds: retry_after,
        });
    }

    Ok(EventMutationResponse {
        ok: true,
        message: None,
        event: None,
        retry_after_seconds: None,
    })
}

/// removes one of the host's own events. the server refuses a live approved one
#[tauri::command]
pub async fn delete_event_request(event_id: String) -> Result<EventMutationResponse, String> {
    let id = validate_event_id(&event_id)?;
    post_or_delete(
        api_url(&format!("/api/events/{id}"))?,
        reqwest::Method::DELETE,
    )
    .await
}

/// marks a denial as seen so its notice is shown once, not on every launch
#[tauri::command]
pub async fn acknowledge_event_denial(event_id: String) -> Result<EventMutationResponse, String> {
    let id = validate_event_id(&event_id)?;
    post_or_delete(
        api_url(&format!("/api/events/{id}/denial-seen"))?,
        reqwest::Method::POST,
    )
    .await
}

/// marks the ban notice seen so it is shown once, not on every launch
#[tauri::command]
pub async fn acknowledge_ban_notice() -> Result<EventMutationResponse, String> {
    post_or_delete(api_url("/api/events/ban-notice-seen")?, reqwest::Method::POST).await
}

#[tauri::command]
pub async fn acknowledge_event_approval(event_id: String) -> Result<EventMutationResponse, String> {
    let id = validate_event_id(&event_id)?;
    post_or_delete(
        api_url(&format!("/api/events/{id}/approval-seen"))?,
        reqwest::Method::POST,
    )
    .await
}

#[tauri::command]
pub async fn update_event_request(
    event_id: String,
    submission: EventSubmission,
) -> Result<EventMutationResponse, String> {
    let id = validate_event_id(&event_id)?;
    send_submission(
        api_url(&format!("/api/events/{id}"))?,
        reqwest::Method::PATCH,
        submission,
    )
    .await
}

/// requests a short-lived presigned r2 put url for an announcement video
#[tauri::command]
pub async fn request_event_video_upload_url(
    content_type: String,
    size_bytes: u64,
) -> Result<VideoUploadUrlResponse, String> {
    let token = require_session().await?;
    let client = http_client()?;

    let response = client
        .post(api_url("/api/events/video-upload-url")?)
        .bearer_auth(token)
        .json(&serde_json::json!({
            "contentType": content_type,
            "sizeBytes": size_bytes,
        }))
        .send()
        .await
        .map_err(|e| format!("Could not reach AMVerge: {e}"))?;

    let status = response.status();
    let parsed = response.json::<ApiVideoUploadUrlBody>().await.ok();

    if !status.is_success() {
        if status == reqwest::StatusCode::UNAUTHORIZED {
            discard_rejected_session_async().await;
            return Ok(VideoUploadUrlResponse {
                ok: false,
                message: Some("Your sign-in has expired. Sign in with Discord again.".to_string()),
                upload_url: None,
                public_url: None,
                content_type: None,
            });
        }

        return Ok(VideoUploadUrlResponse {
            ok: false,
            message: Some(
                parsed
                    .and_then(|body| body.message)
                    .unwrap_or_else(|| format!("Video upload request failed with HTTP {}.", status.as_u16())),
            ),
            upload_url: None,
            public_url: None,
            content_type: None,
        });
    }

    let Some(body) = parsed else {
        return Ok(VideoUploadUrlResponse {
            ok: false,
            message: Some("Invalid response from video upload endpoint.".to_string()),
            upload_url: None,
            public_url: None,
            content_type: None,
        });
    };

    Ok(VideoUploadUrlResponse {
        ok: true,
        message: None,
        upload_url: body.upload_url,
        public_url: body.public_url,
        content_type: body.content_type,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn submission_keeps_the_hyetta_link_on_its_way_to_the_api() {
        let submission: EventSubmission = serde_json::from_value(serde_json::json!({
            "title": "t",
            "description": "d",
            "discordInviteUrl": "https://discord.gg/x",
            "hyettaUrl": "https://hyetta.net/event/67",
            "startsAt": "2026-01-01T00:00:00Z",
            "endsAt": "2026-01-02T00:00:00Z",
        }))
        .unwrap();

        let sent = serde_json::to_value(&submission).unwrap();
        assert_eq!(sent["hyettaUrl"], "https://hyetta.net/event/67");
    }

    #[test]
    fn rejects_event_id_path_traversal_and_query_injection() {
        assert_eq!(validate_event_id("evt_123-abc").unwrap(), "evt_123-abc");
        assert!(validate_event_id("").is_err());
        assert!(validate_event_id("../admin").is_err());
        assert!(validate_event_id("123/denial-seen").is_err());
        assert!(validate_event_id("123?admin=1").is_err());
        assert!(validate_event_id("123%2f456").is_err());
    }

    #[test]
    fn rewrites_only_relative_thumbnail_urls() {
        let mut events = vec![
            serde_json::json!({ "thumbnailUrl": "/api/events/1/thumbnail" }),
            serde_json::json!({ "thumbnailUrl": Value::Null }),
            serde_json::json!({ "thumbnailUrl": "https://cdn.example/x.png" }),
            serde_json::json!({ "thumbnailUrl": "//cdn.example/proto.png" }),
        ];

        absolutize_thumbnails("https://api.amverge.app", &mut events);

        assert_eq!(
            events[0]["thumbnailUrl"],
            "https://api.amverge.app/api/events/1/thumbnail"
        );
        assert_eq!(events[1]["thumbnailUrl"], Value::Null);
        assert_eq!(events[2]["thumbnailUrl"], "https://cdn.example/x.png");
        assert_eq!(events[3]["thumbnailUrl"], "//cdn.example/proto.png");
    }
}
