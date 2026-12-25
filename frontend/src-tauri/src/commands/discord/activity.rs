//! the activity payload: what the ui asks for, and the json discord receives

use serde::Deserialize;
use serde_json::{json, Value};

/// public by design: it identifies the app; only a client secret is sensitive
pub(super) const APP_ID: &str = "1497922104065134823";

pub(super) const DEFAULT_LARGE_IMAGE: &str = "amverge_logo";
pub(super) const DEFAULT_LARGE_TEXT: &str = "AMVerge";

/// where the card's links go (art and first line)
const DISCORD_URL: &str = "https://discord.gg/bmXjTgsAaN";
const WEBSITE_URL: &str = "https://amverge.app/";

/// discord rejects a line shorter than 2 characters and truncates past 128
const TEXT_MIN: usize = 2;
const TEXT_MAX: usize = 128;

/// what the ui asks to show; unknown fields are ignored so the payload can grow
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct PresenceUpdate {
    #[serde(default)]
    pub details: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub large_image: Option<String>,
    #[serde(default)]
    pub large_text: Option<String>,
    #[serde(default)]
    pub small_image: Option<String>,
    #[serde(default)]
    pub small_text: Option<String>,
    #[serde(default = "yes")]
    pub links: bool,
    #[serde(default = "yes")]
    pub show_elapsed: bool,
}

fn yes() -> bool {
    true
}

/// discord wants 2..=128 chars, cut on a char boundary so the frame stays valid utf-8
fn clamp_text(value: Option<&String>) -> Option<String> {
    let text = value?.trim();
    if text.chars().count() < TEXT_MIN {
        return None;
    }
    if text.chars().count() <= TEXT_MAX {
        return Some(text.to_string());
    }
    Some(text.chars().take(TEXT_MAX).collect())
}

/// kept in one place so the preview and what friends see cannot diverge
pub(super) fn build_activity(update: &PresenceUpdate, started_at: u64) -> Value {
    let large_image = update
        .large_image
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_LARGE_IMAGE);
    let large_text = clamp_text(update.large_text.as_ref())
        .unwrap_or_else(|| DEFAULT_LARGE_TEXT.to_string());

    let mut assets = json!({
        "large_image": large_image,
        "large_text": large_text,
    });
    if update.links {
        // art sends to the server, text sends to the site
        assets["large_url"] = json!(DISCORD_URL);
    }
    // a small icon without its tooltip renders as a bare dot: pair or omit
    if let (Some(image), Some(text)) = (
        update
            .small_image
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        clamp_text(update.small_text.as_ref()),
    ) {
        assets["small_image"] = json!(image);
        assets["small_text"] = json!(text);
        if update.links {
            assets["small_url"] = json!(DISCORD_URL);
        }
    }

    let mut activity = json!({ "assets": assets });
    // each url is attached only with the text it makes clickable
    if let Some(details) = clamp_text(update.details.as_ref()) {
        activity["details"] = json!(details);
        if update.links {
            activity["details_url"] = json!(WEBSITE_URL);
        }
    }
    if let Some(state) = clamp_text(update.state.as_ref()) {
        // no url: the first line already links, two read as clutter
        activity["state"] = json!(state);
    }
    if update.show_elapsed {
        // seconds since the epoch, not milliseconds
        activity["timestamps"] = json!({ "start": started_at });
    }
    activity
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn omits_small_url_when_small_asset_absent() {
        let update = PresenceUpdate {
            details: Some("Editing".into()),
            links: true,
            show_elapsed: false,
            ..Default::default()
        };
        let act = build_activity(&update, 100);
        let assets = act["assets"].as_object().unwrap();
        assert_eq!(assets.get("large_url").and_then(Value::as_str), Some(DISCORD_URL));
        assert!(assets.get("small_url").is_none(), "small_url should not be set without small_image/small_text");
    }

    #[test]
    fn includes_small_url_only_when_small_pair_and_links_enabled() {
        let update = PresenceUpdate {
            small_image: Some("edit_icon".into()),
            small_text: Some("Editing".into()),
            links: true,
            show_elapsed: false,
            ..Default::default()
        };
        let act = build_activity(&update, 100);
        let assets = act["assets"].as_object().unwrap();
        assert_eq!(assets.get("small_image").and_then(Value::as_str), Some("edit_icon"));
        assert_eq!(assets.get("small_text").and_then(Value::as_str), Some("Editing"));
        assert_eq!(assets.get("small_url").and_then(Value::as_str), Some(DISCORD_URL));
    }

    #[test]
    fn clamps_large_text_and_falls_back_when_too_short() {
        let too_short = PresenceUpdate {
            large_text: Some("x".into()),
            ..Default::default()
        };
        assert_eq!(
            build_activity(&too_short, 0)["assets"]["large_text"].as_str(),
            Some(DEFAULT_LARGE_TEXT)
        );

        let too_long = PresenceUpdate {
            large_text: Some("a".repeat(200)),
            ..Default::default()
        };
        let clamped = build_activity(&too_long, 0)["assets"]["large_text"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(clamped.chars().count(), TEXT_MAX);
    }
}
