//! shared config for amverge backend calls; the csp blocks the webview, so every request goes out from here

use std::sync::OnceLock;
use std::time::Duration;

const BUILD_API_BASE_URL: Option<&str> = option_env!("AMVERGE_API_BASE_URL");

/// runtime environment first, build-time value as fallback (the `bug_report.rs` convention)
pub fn read_config_var(runtime_key: &str, build_fallback: Option<&str>) -> Option<String> {
    std::env::var(runtime_key)
        .ok()
        .and_then(|value| {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        })
        .or_else(|| {
            build_fallback.and_then(|value| {
                let trimmed = value.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            })
        })
}

fn validate_api_base(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("AMVerge API endpoint URL is invalid: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("AMVerge API endpoint must use http or https with a valid host.".to_string());
    }
    Ok(trimmed.to_string())
}

/// base url of the amverge api, without a trailing slash
pub fn api_base_url() -> Result<String, String> {
    let base = read_config_var("AMVERGE_API_BASE_URL", BUILD_API_BASE_URL)
        .ok_or_else(|| "AMVerge API endpoint is not configured on this build.".to_string())?;

    validate_api_base(&base)
}

pub fn api_url(path: &str) -> Result<String, String> {
    let base = api_base_url()?;
    Ok(format!("{base}{path}"))
}

/// shared connection-pooled HTTP client; cheap to clone (backed by `Arc`)
pub fn http_client() -> Result<reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .build()
                .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
        })
        .clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_api_base_url_scheme_and_host() {
        assert_eq!(
            validate_api_base("https://api.amverge.app/").unwrap(),
            "https://api.amverge.app"
        );
        assert_eq!(
            validate_api_base("http://127.0.0.1:8080/").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert!(validate_api_base("file:///etc/passwd").is_err());
        assert!(validate_api_base("ftp://example.com").is_err());
        assert!(validate_api_base("not-a-url").is_err());
    }

    #[test]
    fn http_client_builds_shared_pool() {
        assert!(http_client().is_ok());
        assert!(http_client().is_ok());
    }
}
