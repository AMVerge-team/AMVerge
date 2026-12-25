//! the app's name and art from discord's public endpoints, so the settings preview draws what discord draws

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::activity::{APP_ID, DEFAULT_LARGE_TEXT};

const API: &str = "https://discord.com/api";
const CDN: &str = "https://cdn.discordapp.com";
const TIMEOUT: Duration = Duration::from_secs(8);

static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn http_client() -> Result<&'static reqwest::Client, String> {
    if let Some(client) = HTTP_CLIENT.get() {
        return Ok(client);
    }
    let built = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(HTTP_CLIENT.get_or_init(|| built))
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct DiscordAppInfo {
    pub name: String,
    /// asset key (`amverge_logo`, `edit_icon_new`, …) → cdn url
    pub assets: HashMap<String, String>,
    /// the application icon, used when an activity names no asset
    pub icon: Option<String>,
}

/// offline is not a failure: the preview falls back to the bundled logo
pub(super) async fn fetch() -> Result<DiscordAppInfo, String> {
    let http = http_client()?;

    let rpc_resp = http
        .get(format!("{API}/v10/applications/{APP_ID}/rpc"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !rpc_resp.status().is_success() {
        return Err(format!(
            "Discord app info request failed ({})",
            rpc_resp.status()
        ));
    }
    let rpc: Value = rpc_resp.json().await.map_err(|e| e.to_string())?;

    let mut info = DiscordAppInfo {
        name: rpc
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_LARGE_TEXT)
            .to_string(),
        assets: HashMap::new(),
        icon: rpc
            .get("icon")
            .and_then(Value::as_str)
            .map(|hash| format!("{CDN}/app-icons/{APP_ID}/{hash}.png?size=160")),
    };

    // a second public listing; without it the small badge just drops
    if let Ok(resp) = http
        .get(format!("{API}/v9/oauth2/applications/{APP_ID}/assets"))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(assets) = resp.json::<Value>().await {
                for asset in assets.as_array().unwrap_or(&Vec::new()) {
                    let (Some(name), Some(id)) = (
                        asset.get("name").and_then(Value::as_str),
                        asset.get("id").and_then(Value::as_str),
                    ) else {
                        continue;
                    };
                    info.assets.insert(
                        name.to_string(),
                        format!("{CDN}/app-assets/{APP_ID}/{id}.png?size=160"),
                    );
                }
            }
        }
    }

    Ok(info)
}
