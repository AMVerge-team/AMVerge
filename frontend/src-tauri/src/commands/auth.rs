//! discord sign-in for event hosts

use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use super::backend::{api_base_url, api_url, http_client, read_config_var};

const BUILD_DISCORD_APP_CLIENT_ID: Option<&str> = option_env!("AMVERGE_DISCORD_APP_CLIENT_ID");

const KEYRING_SERVICE: &str = "AMVerge";
const KEYRING_ACCOUNT: &str = "discord-session";

/// how long the loopback listener waits for the browser before freeing the port
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

/// per-connection read deadline so speculative browser preconnects cannot stall the listener
const CONNECTION_READ_TIMEOUT: Duration = Duration::from_secs(5);

/// cap on the callback request read; a browser redirect is a few hundred bytes
const MAX_CALLBACK_REQUEST_BYTES: usize = 8 * 1024;

/// Discord matches redirect_uri exactly (no any-port loopback), so each port must be registered as `http://127.0.0.1:<port>/callback`
const CALLBACK_PORTS: [u16; 3] = [53421, 53422, 53423];

async fn bind_callback_listener() -> Result<(TcpListener, u16), String> {
    let mut last_error = None;

    for port in CALLBACK_PORTS {
        match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => return Ok((listener, port)),
            Err(e) => last_error = Some(e),
        }
    }

    Err(match last_error {
        Some(e) => format!("Could not open the sign-in listener on any allowed port: {e}"),
        None => "No sign-in callback ports are configured.".to_string(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordUser {
    pub id: String,
    pub username: String,
    pub avatar_hash: Option<String>,
}

impl DiscordUser {
    /// the webview can load discord's cdn: only `connect-src` is locked down
    pub fn avatar_url(&self) -> Option<String> {
        if self.id.is_empty() || !self.id.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let hash = self.avatar_hash.as_deref()?.trim();
        if hash.is_empty()
            || !hash
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return None;
        }
        Some(format!(
            "https://cdn.discordapp.com/avatars/{}/{hash}.png?size=64",
            self.id
        ))
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordProfile {
    pub id: String,
    pub username: String,
    pub avatar_url: Option<String>,
}

impl From<&DiscordUser> for DiscordProfile {
    fn from(user: &DiscordUser) -> Self {
        DiscordProfile {
            id: user.id.clone(),
            username: user.username.clone(),
            avatar_url: user.avatar_url(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredSession {
    token: String,
    user: DiscordUser,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LoginResult {
    ok: bool,
    message: Option<String>,
    profile: Option<DiscordProfile>,
}

#[derive(Default)]
pub struct DiscordAuthState {
    pending: Mutex<Option<JoinHandle<()>>>,
}

impl DiscordAuthState {
    fn set_pending(&self, handle: JoinHandle<()>) {
        let previous = match self.pending.lock() {
            Ok(mut guard) => guard.replace(handle),
            Err(_) => None,
        };

        // a second login abandons the first, so its listener must free the port
        if let Some(previous) = previous {
            previous.abort();
        }
    }

    fn take_pending(&self) -> Option<JoinHandle<()>> {
        self.pending.lock().ok().and_then(|mut guard| guard.take())
    }
}

/// the credential is scoped to its api host, so dev and release builds never present each other's token
fn keyring_account() -> String {
    match api_base_url() {
        Ok(base) => format!("{KEYRING_ACCOUNT}@{base}"),
        Err(_) => KEYRING_ACCOUNT.to_string(),
    }
}

fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, &keyring_account())
        .map_err(|e| format!("Credential store is unavailable: {e}"))
}

fn load_session_sync() -> Option<StoredSession> {
    let entry = keyring_entry().ok()?;
    let raw = entry.get_password().ok()?;
    serde_json::from_str::<StoredSession>(&raw).ok()
}

fn save_session_sync(session: &StoredSession) -> Result<(), String> {
    let raw = serde_json::to_string(session)
        .map_err(|e| format!("Failed to serialize session: {e}"))?;
    keyring_entry()?
        .set_password(&raw)
        .map_err(|e| format!("Failed to store session: {e}"))
}

fn clear_session_sync() {
    if let Ok(entry) = keyring_entry() {
        // a missing entry is the desired end state either way
        let _ = entry.delete_credential();
    }
}

/// drops a session the server refused (other deployment, rotated secret), off the Tokio worker
pub async fn discard_rejected_session_async() {
    let _ = tokio::task::spawn_blocking(clear_session_sync).await;
}

/// bearer token for the authenticated event routes, read off the Tokio worker
pub async fn session_token_async() -> Option<String> {
    tokio::task::spawn_blocking(|| load_session_sync().map(|session| session.token))
        .await
        .ok()
        .flatten()
}

fn random_token() -> String {
    // two v4 uuids give 32 random bytes; hex stays inside the pkce verifier charset
    format!(
        "{}{}",
        hex::encode(uuid::Uuid::new_v4().as_bytes()),
        hex::encode(uuid::Uuid::new_v4().as_bytes())
    )
}

fn code_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn percent_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(*byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

#[derive(Debug, PartialEq, Eq)]
enum CallbackPayload {
    Authorized { code: String, state: String },
    Denied { error: String, state: Option<String> },
}

/// `code`/`state` or `error` from a GET of `/callback`; anything else is ignored so a stray probe can't log in
fn parse_callback(request: &str) -> Option<CallbackPayload> {
    let request_line = request.lines().next()?;
    let mut parts = request_line.split_whitespace();

    if parts.next()? != "GET" {
        return None;
    }

    let target = parts.next()?;
    let (path, query) = target.split_once('?')?;
    if path != "/callback" {
        return None;
    }

    let mut code = None;
    let mut state = None;
    let mut error = None;

    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        match key {
            "code" => code = Some(decode_component(value)),
            "state" => state = Some(decode_component(value)),
            "error" => error = Some(decode_component(value)),
            _ => {}
        }
    }

    if let Some(error) = error {
        return Some(CallbackPayload::Denied { error, state });
    }

    Some(CallbackPayload::Authorized {
        code: code?,
        state: state?,
    })
}

async fn read_callback_request<S: AsyncRead + Unpin>(stream: &mut S) -> std::io::Result<String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while buf.len() < MAX_CALLBACK_REQUEST_BYTES {
        let remaining = MAX_CALLBACK_REQUEST_BYTES - buf.len();
        let to_read = remaining.min(chunk.len());
        let n = stream.read(&mut chunk[..to_read]).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.windows(2).any(|w| w == b"\n\n") {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn decode_component(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;

    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(byte) => {
                        out.push(byte);
                        i += 3;
                    }
                    Err(_) => {
                        out.push(bytes[i]);
                        i += 1;
                    }
                }
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }

    String::from_utf8_lossy(&out).into_owned()
}

fn browser_response(status_line: &str, title: &str, detail: &str) -> String {
    // static strings only; nothing from the request is echoed back
    let body = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>AMVerge</title>\
<style>body{{background:#111;color:#eee;font-family:system-ui,sans-serif;display:flex;\
align-items:center;justify-content:center;height:100vh;margin:0}}\
div{{text-align:center}}h1{{font-weight:400}}p{{color:#aaa}}</style></head>\
<body><div><h1>{title}</h1><p>{detail}</p></div></body></html>"
    );

    format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExchangeResponse {
    session_token: Option<String>,
    user: Option<DiscordUser>,
    message: Option<String>,
}

async fn exchange_code(
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<StoredSession, String> {
    let endpoint = api_url("/api/auth/discord/exchange")?;
    let client = http_client()?;

    let response = client
        .post(endpoint)
        .json(&serde_json::json!({
            "client": "app",
            "code": code,
            "codeVerifier": verifier,
            "redirectUri": redirect_uri,
        }))
        .send()
        .await
        .map_err(|e| format!("Could not reach AMVerge to complete sign-in: {e}"))?;

    let status = response.status();
    let parsed = response.json::<ExchangeResponse>().await.ok();

    if !status.is_success() {
        return Err(parsed
            .and_then(|body| body.message)
            .unwrap_or_else(|| format!("Sign-in failed with HTTP {}.", status.as_u16())));
    }

    let parsed = parsed.ok_or_else(|| "AMVerge returned an unreadable response.".to_string())?;
    let token = parsed
        .session_token
        .ok_or_else(|| "AMVerge did not return a session token.".to_string())?;
    let user = parsed
        .user
        .ok_or_else(|| "AMVerge did not return a Discord profile.".to_string())?;

    Ok(StoredSession { token, user })
}

#[derive(Debug, PartialEq, Eq)]
enum CallbackAction {
    IgnoreMismatch { title: &'static str, body: &'static str },
    Cancel(String),
    Exchange { code: String },
}

fn evaluate_callback(callback: CallbackPayload, expected_state: &str) -> CallbackAction {
    match callback {
        CallbackPayload::Denied { error, state } => {
            if state.as_deref() != Some(expected_state) {
                return CallbackAction::IgnoreMismatch {
                    title: "Ignored",
                    body: "Sign-in state did not match.",
                };
            }
            let msg = if error == "access_denied" {
                "Discord sign-in was canceled.".to_string()
            } else {
                "Discord declined the sign-in request. Try again.".to_string()
            };
            CallbackAction::Cancel(msg)
        }
        CallbackPayload::Authorized { code, state } => {
            // A stray local probe with a wrong state must not abort the user's real login.
            if state != expected_state {
                return CallbackAction::IgnoreMismatch {
                    title: "Sign-in failed",
                    body: "The sign-in request did not match. Try again from AMVerge.",
                };
            }
            CallbackAction::Exchange { code }
        }
    }
}

/// starts the login and returns the authorize url; the result arrives as a `discord-login` event
#[tauri::command]
pub async fn begin_discord_login(
    app: AppHandle,
    auth: tauri::State<'_, DiscordAuthState>,
) -> Result<String, String> {
    let client_id = read_config_var(
        "AMVERGE_DISCORD_APP_CLIENT_ID",
        BUILD_DISCORD_APP_CLIENT_ID,
    )
    .ok_or_else(|| "Discord sign-in is not configured on this build.".to_string())?;

    // Release any prior loopback listener before binding so rapid retries don't exhaust the 3 ports.
    if let Some(previous) = auth.take_pending() {
        previous.abort();
        let _ = tokio::time::timeout(Duration::from_millis(250), previous).await;
    }

    // bind first: the port is part of the redirect uri
    let (listener, port) = bind_callback_listener().await?;

    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let verifier = random_token();
    let expected_state = random_token();

    let authorize_url = format!(
        "https://discord.com/oauth2/authorize?client_id={}&response_type=code&redirect_uri={}&scope=identify&state={}&code_challenge={}&code_challenge_method=S256&prompt=consent",
        percent_encode(&client_id),
        percent_encode(&redirect_uri),
        percent_encode(&expected_state),
        percent_encode(&code_challenge(&verifier)),
    );

    let task_app = app.clone();
    let task_redirect = redirect_uri.clone();

    let handle = tokio::spawn(async move {
        let outcome = tokio::time::timeout(LOGIN_TIMEOUT, async {
            loop {
                let (mut stream, _) = match listener.accept().await {
                    Ok(accepted) => accepted,
                    Err(e) => return Err(format!("Sign-in listener failed: {e}")),
                };

                let request = match tokio::time::timeout(
                    CONNECTION_READ_TIMEOUT,
                    read_callback_request(&mut stream),
                )
                .await
                {
                    Ok(Ok(req)) if !req.is_empty() => req,
                    _ => {
                        let _ = stream.shutdown().await;
                        continue;
                    }
                };

                let Some(callback) = parse_callback(&request) else {
                    // favicon requests and port scans land here; keep waiting
                    let _ = stream
                        .write_all(
                            browser_response("200 OK", "AMVerge", "Waiting for Discord.")
                                .as_bytes(),
                        )
                        .await;
                    let _ = stream.shutdown().await;
                    continue;
                };

                match evaluate_callback(callback, &expected_state) {
                    CallbackAction::IgnoreMismatch { title, body } => {
                        let _ = stream
                            .write_all(browser_response("400 Bad Request", title, body).as_bytes())
                            .await;
                        let _ = stream.shutdown().await;
                        continue;
                    }
                    CallbackAction::Cancel(msg) => {
                        let _ = stream
                            .write_all(
                                browser_response(
                                    "200 OK",
                                    "Sign-in canceled",
                                    "You can close this tab and return to AMVerge.",
                                )
                                .as_bytes(),
                            )
                            .await;
                        let _ = stream.shutdown().await;
                        return Err(msg);
                    }
                    CallbackAction::Exchange { code } => {
                        let result = exchange_code(&code, &verifier, &task_redirect).await;

                        let page = match &result {
                            Ok(_) => browser_response(
                                "200 OK",
                                "Signed in",
                                "You can close this tab and return to AMVerge.",
                            ),
                            Err(_) => browser_response(
                                "200 OK",
                                "Sign-in failed",
                                "Return to AMVerge and try again.",
                            ),
                        };
                        let _ = stream.write_all(page.as_bytes()).await;
                        let _ = stream.shutdown().await;

                        return result;
                    }
                }
            }
        })
        .await;

        let payload = match outcome {
            Ok(Ok(session)) => {
                let profile = DiscordProfile::from(&session.user);
                let save_res = tokio::task::spawn_blocking(move || save_session_sync(&session))
                    .await
                    .map_err(|e| format!("Failed to store session: {e}"))
                    .and_then(|r| r);
                match save_res {
                    Ok(()) => LoginResult {
                        ok: true,
                        message: None,
                        profile: Some(profile),
                    },
                    Err(message) => LoginResult {
                        ok: false,
                        message: Some(message),
                        profile: None,
                    },
                }
            }
            Ok(Err(message)) => LoginResult {
                ok: false,
                message: Some(message),
                profile: None,
            },
            Err(_) => LoginResult {
                ok: false,
                message: Some("Sign-in timed out. Try again.".to_string()),
                profile: None,
            },
        };

        let _ = task_app.emit("discord-login", payload);
    });

    auth.set_pending(handle);

    Ok(authorize_url)
}

/// frees the loopback listener when the user backs out of the login
#[tauri::command]
pub fn cancel_discord_login(auth: tauri::State<'_, DiscordAuthState>) {
    if let Some(handle) = auth.take_pending() {
        handle.abort();
    }
}

#[tauri::command]
pub async fn discord_session() -> Option<DiscordProfile> {
    tokio::task::spawn_blocking(|| {
        load_session_sync().map(|session| DiscordProfile::from(&session.user))
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn discord_logout(auth: tauri::State<'_, DiscordAuthState>) -> Result<(), String> {
    if let Some(handle) = auth.take_pending() {
        handle.abort();
    }
    let _ = tokio::task::spawn_blocking(clear_session_sync).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_callback_request() {
        let request = "GET /callback?code=abc&state=xyz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert_eq!(
            parse_callback(request),
            Some(CallbackPayload::Authorized {
                code: "abc".to_string(),
                state: "xyz".to_string()
            })
        );
    }

    #[test]
    fn parses_access_denied_callback() {
        let request = "GET /callback?error=access_denied&state=xyz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert_eq!(
            parse_callback(request),
            Some(CallbackPayload::Denied {
                error: "access_denied".to_string(),
                state: Some("xyz".to_string()),
            })
        );
    }

    #[test]
    fn rejects_other_paths_and_methods() {
        assert!(parse_callback("GET /favicon.ico?code=a&state=b HTTP/1.1\r\n").is_none());
        assert!(parse_callback("POST /callback?code=a&state=b HTTP/1.1\r\n").is_none());
        assert!(parse_callback("GET /callback HTTP/1.1\r\n").is_none());
    }

    #[test]
    fn decodes_percent_escapes() {
        let request = "GET /callback?code=a%2Bb&state=c%20d HTTP/1.1\r\n";
        assert_eq!(
            parse_callback(request),
            Some(CallbackPayload::Authorized {
                code: "a+b".to_string(),
                state: "c d".to_string()
            })
        );
    }

    #[test]
    fn validates_discord_avatar_url_components() {
        let ok = DiscordUser {
            id: "123456789".to_string(),
            username: "u".to_string(),
            avatar_hash: Some("a_bc123".to_string()),
        };
        assert_eq!(
            ok.avatar_url().as_deref(),
            Some("https://cdn.discordapp.com/avatars/123456789/a_bc123.png?size=64")
        );
        let bad_id = DiscordUser {
            id: "../evil".to_string(),
            username: "u".to_string(),
            avatar_hash: Some("abc".to_string()),
        };
        assert!(bad_id.avatar_url().is_none());
        let bad_hash = DiscordUser {
            id: "12345".to_string(),
            username: "u".to_string(),
            avatar_hash: Some("abc?x=1".to_string()),
        };
        assert!(bad_hash.avatar_url().is_none());
    }

    #[test]
    fn derives_the_documented_pkce_challenge() {
        // rfc 7636 appendix b
        assert_eq!(
            code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[tokio::test]
    async fn read_callback_request_handles_split_tcp_chunks() {
        let (mut client, mut server) = tokio::io::duplex(64);
        let writer = tokio::spawn(async move {
            client.write_all(b"GET /callback?code=123").await.unwrap();
            tokio::time::sleep(Duration::from_millis(10)).await;
            client.write_all(b"&state=456 HTTP/1.1\r\n\r\n").await.unwrap();
        });
        let req = read_callback_request(&mut server).await.unwrap();
        writer.await.unwrap();
        assert_eq!(
            parse_callback(&req),
            Some(CallbackPayload::Authorized {
                code: "123".to_string(),
                state: "456".to_string()
            })
        );
    }

    #[test]
    fn stateless_or_mismatched_denied_callbacks_are_ignored_without_aborting_login() {
        let stateless = parse_callback(
            "GET /callback?error=access_denied HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .unwrap();
        assert_eq!(
            evaluate_callback(stateless, "expected-state"),
            CallbackAction::IgnoreMismatch {
                title: "Ignored",
                body: "Sign-in state did not match.",
            }
        );

        let mismatched = parse_callback(
            "GET /callback?error=access_denied&state=wrong HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .unwrap();
        assert_eq!(
            evaluate_callback(mismatched, "expected-state"),
            CallbackAction::IgnoreMismatch {
                title: "Ignored",
                body: "Sign-in state did not match.",
            }
        );

        let matching = parse_callback(
            "GET /callback?error=access_denied&state=expected-state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .unwrap();
        assert_eq!(
            evaluate_callback(matching, "expected-state"),
            CallbackAction::Cancel("Discord sign-in was canceled.".to_string())
        );

        let mismatched_auth = parse_callback(
            "GET /callback?code=abc&state=wrong HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .unwrap();
        assert_eq!(
            evaluate_callback(mismatched_auth, "expected-state"),
            CallbackAction::IgnoreMismatch {
                title: "Sign-in failed",
                body: "The sign-in request did not match. Try again from AMVerge.",
            }
        );

        let matching_auth = parse_callback(
            "GET /callback?code=abc&state=expected-state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .unwrap();
        assert_eq!(
            evaluate_callback(matching_auth, "expected-state"),
            CallbackAction::Exchange {
                code: "abc".to_string()
            }
        );
    }
}
