//! Anime character recognition commands wrapping `amverge characters ...`.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, BufReader};

use crate::state::ActiveCharacterScan;
use crate::utils::logging::{console_log, emit_console_log, sanitize_for_console};
use crate::utils::process::{bind_to_app_lifetime, kill_process_tree_async, output_bound};
use crate::utils::sidecar::amverge_ai_command;

const STDERR_TAIL_BYTES: usize = 32 * 1024;

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

struct PidSlotGuard<'a> {
    slot: &'a Mutex<Option<u32>>,
    pid: u32,
}

impl Drop for PidSlotGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.slot.lock() {
            if *guard == Some(self.pid) {
                *guard = None;
            }
        }
    }
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterScanSceneInput {
    pub clip_id: String,
    pub start_sec: f64,
    pub end_sec: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_path: Option<String>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterScanEpisodeInput {
    pub episode_id: String,
    pub episode_name: String,
    pub source_path: String,
    pub scenes: Vec<CharacterScanSceneInput>,
}

#[derive(Serialize)]
struct CharacterScanInputDoc<'a> {
    episodes: &'a [CharacterScanEpisodeInput],
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterSceneItem {
    pub episode_id: String,
    #[serde(default)]
    pub episode_name: String,
    #[serde(default)]
    pub source_path: String,
    pub clip_id: String,
    #[serde(default)]
    pub clip_path: Option<String>,
    #[serde(default)]
    pub thumb_path: Option<String>,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default)]
    pub end_sec: f64,
    #[serde(default)]
    pub duration_sec: f64,
    #[serde(default)]
    pub quality: f64,
    #[serde(default)]
    pub face_scale: f64,
    #[serde(default)]
    pub solo: bool,
    #[serde(default)]
    pub score: f64,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterCluster {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub thumbnail_path: Option<String>,
    #[serde(default)]
    pub scene_count: usize,
    #[serde(default)]
    pub total_duration_sec: f64,
    #[serde(default)]
    pub avg_quality: f64,
    #[serde(default)]
    pub scenes: Vec<CharacterSceneItem>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterScanResult {
    pub db_path: String,
    #[serde(default)]
    pub characters: Vec<CharacterCluster>,
    #[serde(default)]
    pub total_tracks: Option<usize>,
    #[serde(default)]
    pub total_scenes: Option<usize>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterNameSuggestion {
    pub character_id: String,
    pub suggested_name: String,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub portrait_url: Option<String>,
}

#[derive(Deserialize)]
struct SuggestNamesResponse {
    #[serde(default)]
    suggestions: Vec<CharacterNameSuggestion>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterProgressPayload {
    pub stage: String,
    pub current: usize,
    pub total: usize,
    pub percent: u8,
    pub message: String,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CharacterPreviewPayload {
    pub thumb_path: String,
    #[serde(default)]
    pub episode_name: String,
    #[serde(default)]
    pub scene_index: usize,
    #[serde(default)]
    pub total_scenes: usize,
    #[serde(default)]
    pub faces_found: usize,
    #[serde(default)]
    pub tracks_found: usize,
    #[serde(default)]
    pub quality: f64,
}

/// Deterministic cache scope key: single sanitized episode ID for 1 episode,
/// or a 24-char SHA-256 hex digest of sorted unique episode IDs for multi-episode scans.
pub(crate) fn compute_scope_key(episode_ids: &[String]) -> Result<String, String> {
    let mut ids: Vec<&str> = episode_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Err("No episode IDs provided.".to_string());
    }
    if ids.len() == 1 {
        let single = ids[0];
        let is_safe_ascii = single.len() <= 64
            && !single.contains("..")
            && single
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
        let trimmed = single.trim_matches(|c| c == '.' || c == '_' || c == '-');
        if is_safe_ascii && !trimmed.is_empty() && trimmed == single {
            return Ok(single.to_string());
        }
    }
    let mut hasher = Sha256::new();
    for (idx, id) in ids.iter().enumerate() {
        if idx > 0 {
            hasher.update(b"\n");
        }
        hasher.update(id.as_bytes());
    }
    let digest = hex::encode(hasher.finalize());
    Ok(digest[..24].to_string())
}

fn characters_base_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Could not resolve app cache directory: {e}"))?
        .join("characters"))
}

fn characters_paths(app: &AppHandle, scope_key: &str) -> Result<(PathBuf, PathBuf), String> {
    let base = characters_base_dir(app)?;
    let db_path = base.join(format!("{scope_key}.db"));
    let thumbs_dir = base.join("thumbs").join(scope_key);
    Ok((db_path, thumbs_dir))
}

fn validate_characters_db_path_in_dir(
    base_dir: &Path,
    raw_db_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_db_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Invalid character database path.".to_string());
    }

    let candidate = Path::new(trimmed);
    let is_db_ext = candidate
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("db"));
    if !is_db_ext {
        return Err("Character database path must reference a .db file.".to_string());
    }

    let canonical_base = std::fs::canonicalize(base_dir)
        .map_err(|_| "Character database directory does not exist.".to_string())?;
    let canonical_db = std::fs::canonicalize(candidate)
        .map_err(|_| "Character database not found.".to_string())?;

    if !canonical_db.is_file() || !canonical_db.starts_with(&canonical_base) {
        return Err("Character database path is outside the allowed cache directory.".to_string());
    }

    Ok(canonical_db)
}

fn validate_characters_db_path(app: &AppHandle, raw_db_path: &str) -> Result<String, String> {
    let base = characters_base_dir(app)?;
    let validated = validate_characters_db_path_in_dir(&base, raw_db_path)?;
    Ok(validated.to_string_lossy().to_string())
}

async fn read_lossy_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<Option<String>> {
    buf.clear();
    let n = reader.read_until(b'\n', buf).await?;
    if n == 0 {
        return Ok(None);
    }
    while matches!(buf.last(), Some(b'\n' | b'\r')) {
        buf.pop();
    }
    Ok(Some(String::from_utf8_lossy(buf).into_owned()))
}

fn forward_stderr(
    app: &AppHandle,
    stderr: tokio::process::ChildStderr,
) -> (tokio::task::JoinHandle<()>, Arc<Mutex<String>>) {
    let app = app.clone();
    let accum = Arc::new(Mutex::new(String::new()));
    let task_accum = Arc::clone(&accum);
    let handle = tokio::task::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut buf = Vec::with_capacity(256);
        while let Ok(Some(line)) = read_lossy_line(&mut reader, &mut buf).await {
            let sanitized = sanitize_for_console(&line);
            if sanitized.trim().is_empty() {
                continue;
            }
            if let Ok(mut acc) = task_accum.lock() {
                acc.push_str(&sanitized);
                acc.push('\n');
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

fn clean_stderr_line(line: &str) -> String {
    line.trim()
        .trim_matches(|c: char| matches!(c, '│' | '┃' | '║') || c.is_whitespace())
        .to_string()
}

fn is_box_border_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return true;
    }
    trimmed.chars().all(|c| {
        matches!(
            c,
            '┌' | '─' | '┬' | '┐' | '│' | '└' | '┴' | '┘' | '├' | '┼' | '┤'
                | '╭' | '╮' | '╰' | '╯' | '━' | '═' | '┃' | '║'
        ) || c.is_whitespace()
    })
}

fn last_stderr_line(accum: &Arc<Mutex<String>>) -> String {
    accum
        .lock()
        .ok()
        .and_then(|s| {
            s.lines()
                .rev()
                .filter(|l| !is_box_border_line(l))
                .map(clean_stderr_line)
                .find(|l| !l.is_empty())
        })
        .unwrap_or_default()
}

/// Runs a one-shot `amverge characters <args> --json` command and deserializes its JSON output.
async fn run_characters_json<T: for<'de> Deserialize<'de>>(
    app: &AppHandle,
    args: &[&str],
) -> Result<T, String> {
    let verb = args.first().copied().unwrap_or("characters");
    let mut std_cmd = amverge_ai_command(app)?;
    std_cmd
        .arg("characters")
        .args(args)
        .arg("--json")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    console_log("CHARACTERS|spawn", &format!("verb={verb}"));

    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to run AMVerge CLI: {e}"))?;
    let pid = child.id().unwrap_or_default();
    bind_to_app_lifetime(pid);

    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Character CLI produced no stderr stream.".to_string())?;
    let (stderr_task, stderr_accum) = forward_stderr(app, stderr);

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("Failed to run AMVerge CLI: {e}"))?;
    let _ = stderr_task.await;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or_default();

    if !output.status.success() || line.trim().is_empty() {
        // Check if CLI returned a structured {"error": ...} JSON object on stdout
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
            if let Some(err_msg) = val.get("error").and_then(|v| v.as_str()) {
                return Err(err_msg.to_string());
            }
        }
        let err = last_stderr_line(&stderr_accum);
        return Err(if err.is_empty() {
            format!("Character command '{verb}' failed ({}).", output.status)
        } else {
            err
        });
    }

    serde_json::from_str::<T>(line)
        .map_err(|e| format!("Could not parse character CLI output: {e}"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SkipChapterKind {
    OpEd,
    ShortSegment,
}

fn has_prefix_with_boundary(text: &str, prefix: &str) -> bool {
    let Some(rest) = text.strip_prefix(prefix) else {
        return false;
    };
    rest.is_empty()
        || rest
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_digit() || matches!(c, ' ' | '-' | ':' | '_' | '/' | '#'))
}

fn matches_op_ed_suffix(rest: &str) -> bool {
    let tail = rest.trim_start_matches(|c: char| {
        c.is_whitespace() || matches!(c, '-' | ':' | '_' | '/' | '#' | '(' | '[')
    });
    if tail.is_empty() {
        return true;
    }
    if tail.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        return true;
    }
    const ALLOWED_QUALIFIERS: &[&str] = &[
        "theme",
        "credit",
        "credits",
        "song",
        "sequence",
        "title",
        "animation",
        "movie",
        "video",
        "op",
        "ed",
        "ver",
        "version",
        "nc",
        "creditless",
    ];
    ALLOWED_QUALIFIERS
        .iter()
        .any(|q| has_prefix_with_boundary(tail, q))
}

fn classify_skip_chapter(title: &str) -> Option<SkipChapterKind> {
    let t = title.trim().to_ascii_lowercase();
    if t.is_empty() {
        return None;
    }

    if matches!(
        t.as_str(),
        "op" | "opening"
            | "ed"
            | "ending"
            | "credits"
            | "end credits"
            | "staff credits"
            | "theme song"
            | "intro"
            | "outro"
            | "op/ed"
    ) || t.contains("opening credits")
        || t.contains("ending credits")
        || t.contains("end credits")
        || t.contains("staff credits")
        || title.contains("オープニング")
        || title.contains("エンディング")
        || has_prefix_with_boundary(&t, "op")
        || has_prefix_with_boundary(&t, "ed")
        || t.strip_prefix("opening").is_some_and(|rest| {
            rest.is_empty()
                || (rest
                    .chars()
                    .next()
                    .is_some_and(|c| !c.is_ascii_alphanumeric())
                    && matches_op_ed_suffix(rest))
        })
        || t.strip_prefix("ending").is_some_and(|rest| {
            rest.is_empty()
                || (rest
                    .chars()
                    .next()
                    .is_some_and(|c| !c.is_ascii_alphanumeric())
                    && matches_op_ed_suffix(rest))
        })
    {
        return Some(SkipChapterKind::OpEd);
    }

    if matches!(
        t.as_str(),
        "preview"
            | "next"
            | "next episode"
            | "next time"
            | "episode preview"
            | "teaser"
            | "recap"
            | "previously"
            | "previously on"
            | "eyecatch"
            | "eye catch"
            | "eye-catch"
            | "sponsor"
            | "sponsors"
            | "commercial"
            | "cm"
    ) || has_prefix_with_boundary(&t, "preview")
        || has_prefix_with_boundary(&t, "next episode")
        || has_prefix_with_boundary(&t, "next time")
        || has_prefix_with_boundary(&t, "teaser")
        || has_prefix_with_boundary(&t, "recap")
        || has_prefix_with_boundary(&t, "previously on")
        || has_prefix_with_boundary(&t, "eyecatch")
        || has_prefix_with_boundary(&t, "eye catch")
        || has_prefix_with_boundary(&t, "eye-catch")
        || has_prefix_with_boundary(&t, "sponsor")
        || t.contains("next episode")
        || t.contains("episode preview")
        || t.contains("eyecatch")
        || t.contains("eye-catch")
        || title.contains("次回予告")
        || title.contains("予告")
        || title.contains("アイキャッチ")
        || title.contains("提供")
    {
        return Some(SkipChapterKind::ShortSegment);
    }

    None
}

fn extract_skip_chapter_ranges(json: &serde_json::Value) -> Vec<(f64, f64)> {
    let Some(chapters) = json.get("chapters").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut ranges = Vec::new();
    for ch in chapters {
        let title = ch
            .get("tags")
            .and_then(|t| t.get("title").or_else(|| t.get("TITLE")))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let Some(kind) = classify_skip_chapter(title) else {
            continue;
        };
        let start = ch
            .get("start_time")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<f64>().ok());
        let end = ch
            .get("end_time")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<f64>().ok());
        if let (Some(s), Some(e)) = (start, end) {
            if !s.is_finite() || !e.is_finite() || s < 0.0 || e <= s {
                continue;
            }
            let duration = e - s;
            let in_bounds = match kind {
                SkipChapterKind::OpEd => (20.0..=180.0).contains(&duration),
                SkipChapterKind::ShortSegment => (5.0..=90.0).contains(&duration),
            };
            if in_bounds {
                ranges.push((s, e));
            }
        }
    }
    ranges
}

fn probe_skip_chapter_ranges(app: &AppHandle, source_path: &str) -> Vec<(f64, f64)> {
    if source_path.is_empty() || !std::path::Path::new(source_path).is_file() {
        return Vec::new();
    }
    let Ok(ffprobe) = crate::utils::ffmpeg::resolve_bundled_tool(app, "ffprobe") else {
        return Vec::new();
    };
    let mut cmd = std::process::Command::new(ffprobe);
    crate::utils::process::apply_no_window(&mut cmd);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_chapters",
        "-i",
        source_path,
    ]);
    let Ok(out) = output_bound(&mut cmd) else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return Vec::new();
    };
    extract_skip_chapter_ranges(&json)
}

#[tauri::command]
pub async fn scan_episode_characters(
    app: AppHandle,
    state: State<'_, ActiveCharacterScan>,
    episodes: Vec<CharacterScanEpisodeInput>,
    mode: String,
    embedder: Option<String>,
    skip_op_ed: Option<bool>,
) -> Result<CharacterScanResult, String> {
    if episodes.is_empty() {
        return Err("Select at least one episode to scan.".to_string());
    }

    let episode_ids: Vec<String> = episodes.iter().map(|e| e.episode_id.clone()).collect();
    let scope_key = compute_scope_key(&episode_ids)?;
    let (db_path, thumbs_dir) = characters_paths(&app, &scope_key)?;

    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create character cache directory: {e}"))?;
    }
    std::fs::create_dir_all(&thumbs_dir)
        .map_err(|e| format!("Failed to create character thumbnails directory: {e}"))?;

    let should_skip_op_ed = skip_op_ed.unwrap_or(false);
    let filtered_episodes: Vec<CharacterScanEpisodeInput> = if should_skip_op_ed {
        let app_for_probe = app.clone();
        tokio::task::spawn_blocking(move || {
            episodes
                .into_iter()
                .map(|mut ep| {
                    let ranges = probe_skip_chapter_ranges(&app_for_probe, &ep.source_path);
                    if !ranges.is_empty() {
                        let before = ep.scenes.len();
                        let kept: Vec<CharacterScanSceneInput> = ep
                            .scenes
                            .iter()
                            .filter(|sc| {
                                let mid = 0.5 * (sc.start_sec + sc.end_sec);
                                !ranges.iter().any(|(s, e)| mid >= *s && mid <= *e)
                            })
                            .cloned()
                            .collect();
                        if !kept.is_empty() {
                            console_log(
                                "CHARACTERS|skip_op_ed",
                                &format!(
                                    "episode={} skipped={} kept={}",
                                    ep.episode_name,
                                    before.saturating_sub(kept.len()),
                                    kept.len()
                                ),
                            );
                            ep.scenes = kept;
                        }
                    }
                    ep
                })
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|e| format!("Failed to probe episode chapters: {e}"))?
    } else {
        episodes
    };

    let tmp_input = std::env::temp_dir().join(format!(
        "amverge_chars_scan_{}_{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let doc = CharacterScanInputDoc {
        episodes: &filtered_episodes,
    };
    let body = serde_json::to_vec(&doc).map_err(|e| format!("Failed to serialize scan input: {e}"))?;
    std::fs::write(&tmp_input, body)
        .map_err(|e| format!("Failed to write temporary scan input: {e}"))?;
    let _tmp_input_guard = TempFileGuard(tmp_input.clone());

    let scan_mode = if mode == "full" { "full" } else { "fast" };
    let scan_embedder = match embedder.as_deref() {
        Some("dinov2") => "dinov2",
        _ => "ccip",
    };
    let db_str = db_path.to_string_lossy().to_string();
    let thumbs_str = thumbs_dir.to_string_lossy().to_string();
    let tmp_str = tmp_input.to_string_lossy().to_string();

    // Abort any lingering previous scan before starting a new one
    let prev_pid = state.pid.lock().ok().and_then(|mut slot| slot.take());
    if let Some(prev_pid) = prev_pid {
        let _ = kill_process_tree_async(prev_pid).await;
    }
    state.cancel_requested.store(false, Ordering::SeqCst);

    let mut std_cmd = amverge_ai_command(&app)?;
    std_cmd
        .arg("characters")
        .arg("scan")
        .arg(format!("--input-json={tmp_str}"))
        .arg(format!("--db={db_str}"))
        .arg(format!("--thumbs-dir={thumbs_str}"))
        .arg(format!("--mode={scan_mode}"))
        .arg(format!("--embedder={scan_embedder}"))
        .arg("--ipc")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    console_log(
        "CHARACTERS|scan_start",
        &format!(
            "scope={scope_key} episodes={} mode={scan_mode} embedder={scan_embedder}",
            filtered_episodes.len()
        ),
    );

    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start character scan: {e}"))?;
    let pid = child.id().unwrap_or_default();
    bind_to_app_lifetime(pid);
    if let Ok(mut slot) = state.pid.lock() {
        *slot = Some(pid);
    }
    let _pid_guard = PidSlotGuard {
        slot: &state.pid,
        pid,
    };

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Character scan produced no stdout stream.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Character scan produced no stderr stream.".to_string())?;
    let (stderr_task, stderr_accum) = forward_stderr(&app, stderr);

    let mut reader = BufReader::new(stdout);
    let mut line_buf = Vec::with_capacity(1024);
    let mut current_stage = "initializing".to_string();
    let mut last_current: usize = 0;
    let mut last_total: usize = 0;
    let mut last_percent: u8 = 0;
    let mut parsed_result: Option<CharacterScanResult> = None;
    let mut ipc_error: Option<String> = None;

    while let Ok(Some(line)) = read_lossy_line(&mut reader, &mut line_buf).await {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("STAGE|") {
            let mut parts = rest.splitn(2, '|');
            let stage = parts.next().unwrap_or("").trim().to_string();
            let message = parts.next().unwrap_or("").trim().to_string();
            if !stage.is_empty() {
                current_stage = stage.clone();
            }
            let _ = app.emit(
                "characters_progress",
                CharacterProgressPayload {
                    stage: current_stage.clone(),
                    current: last_current,
                    total: last_total,
                    percent: last_percent,
                    message,
                },
            );
        } else if let Some(rest) = trimmed.strip_prefix("PROGRESS|") {
            let mut parts = rest.splitn(4, '|');
            let current = parts
                .next()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(0);
            let total = parts
                .next()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(0);
            let percent = parts
                .next()
                .and_then(|s| s.trim().parse::<f64>().ok())
                .map(|v| v.clamp(0.0, 100.0).round() as u8)
                .unwrap_or(0);
            let message = parts.next().unwrap_or("").trim().to_string();
            last_current = current;
            last_total = total;
            last_percent = percent;
            let _ = app.emit(
                "characters_progress",
                CharacterProgressPayload {
                    stage: current_stage.clone(),
                    current,
                    total,
                    percent,
                    message,
                },
            );
        } else if let Some(json_str) = trimmed.strip_prefix("PREVIEW|") {
            if let Ok(preview) = serde_json::from_str::<CharacterPreviewPayload>(json_str) {
                let _ = app.emit("characters_preview", preview);
            }
        } else if let Some(json_str) = trimmed.strip_prefix("RESULT|") {
            match serde_json::from_str::<CharacterScanResult>(json_str) {
                Ok(res) => parsed_result = Some(res),
                Err(e) => {
                    ipc_error = Some(format!("Failed to parse character scan result: {e}"));
                }
            }
        } else if let Some(err_msg) = trimmed.strip_prefix("ERROR|") {
            ipc_error = Some(err_msg.trim().to_string());
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Character scan process error: {e}"))?;
    let _ = stderr_task.await;
    drop(_pid_guard);
    drop(_tmp_input_guard);

    if state.cancel_requested.load(Ordering::SeqCst) {
        console_log("CHARACTERS|scan_canceled", &format!("scope={scope_key}"));
        return Err("Character scan canceled.".to_string());
    }

    if let Some(err) = ipc_error {
        console_log("ERROR|scan_episode_characters", &sanitize_for_console(&err));
        return Err(err);
    }

    if let Some(result) = parsed_result {
        console_log(
            "CHARACTERS|scan_done",
            &format!("scope={scope_key} characters={}", result.characters.len()),
        );
        return Ok(result);
    }

    let stderr_msg = last_stderr_line(&stderr_accum);
    let msg = if stderr_msg.is_empty() {
        format!("Character scan failed ({status}).")
    } else {
        stderr_msg
    };
    console_log("ERROR|scan_episode_characters", &sanitize_for_console(&msg));
    Err(msg)
}

#[tauri::command]
pub async fn abort_character_scan(state: State<'_, ActiveCharacterScan>) -> Result<(), String> {
    state.cancel_requested.store(true, Ordering::SeqCst);
    let pid = state.pid.lock().map_err(|e| e.to_string())?.take();
    if let Some(pid) = pid {
        console_log("CHARACTERS|abort", &format!("killing pid={pid}"));
        let _ = kill_process_tree_async(pid).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn list_episode_characters(
    app: AppHandle,
    episode_ids: Vec<String>,
) -> Result<Option<CharacterScanResult>, String> {
    if episode_ids.is_empty() {
        return Ok(None);
    }
    let scope_key = compute_scope_key(&episode_ids)?;
    let (db_path, _) = characters_paths(&app, &scope_key)?;
    if !db_path.is_file() {
        return Ok(None);
    }
    let db_arg = format!("--db={}", db_path.to_string_lossy());
    let res: CharacterScanResult = run_characters_json(&app, &["list", &db_arg]).await?;
    Ok(Some(res))
}

#[tauri::command]
pub async fn merge_characters(
    app: AppHandle,
    db_path: String,
    target_id: String,
    source_ids: Vec<String>,
) -> Result<CharacterScanResult, String> {
    if source_ids.is_empty() {
        return Err("Select at least one source character to merge.".to_string());
    }
    let db_path = validate_characters_db_path(&app, &db_path)?;
    let db_arg = format!("--db={db_path}");
    let target_arg = format!("--target={target_id}");
    let sources_arg = format!("--sources={}", source_ids.join(","));
    run_characters_json(&app, &["merge", &db_arg, &target_arg, &sources_arg]).await
}

#[tauri::command]
pub async fn delete_characters(
    app: AppHandle,
    db_path: String,
    character_ids: Vec<String>,
) -> Result<CharacterScanResult, String> {
    if character_ids.is_empty() {
        return Err("No character IDs provided.".to_string());
    }
    let db_path = validate_characters_db_path(&app, &db_path)?;
    let db_arg = format!("--db={db_path}");
    let ids_arg = format!("--ids={}", character_ids.join(","));
    run_characters_json(&app, &["delete", &db_arg, &ids_arg]).await
}

#[tauri::command]
pub async fn rename_character(
    app: AppHandle,
    db_path: String,
    character_id: String,
    name: String,
) -> Result<CharacterScanResult, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Character name cannot be empty.".to_string());
    }
    let db_path = validate_characters_db_path(&app, &db_path)?;
    let db_arg = format!("--db={db_path}");
    let id_arg = format!("--id={character_id}");
    let name_arg = format!("--name={trimmed}");
    run_characters_json(&app, &["rename", &db_arg, &id_arg, &name_arg]).await
}

#[tauri::command]
pub async fn suggest_character_names(
    app: AppHandle,
    db_path: String,
    anime_title: String,
) -> Result<Vec<CharacterNameSuggestion>, String> {
    let trimmed = anime_title.trim();
    if trimmed.is_empty() {
        return Err("Enter an anime title to search cast names.".to_string());
    }
    let db_path = validate_characters_db_path(&app, &db_path)?;
    let db_arg = format!("--db={db_path}");
    let anime_arg = format!("--anime={trimmed}");
    let res: SuggestNamesResponse =
        run_characters_json(&app, &["suggest-names", &db_arg, &anime_arg]).await?;
    Ok(res.suggestions)
}

#[tauri::command]
pub async fn auto_name_characters(
    app: AppHandle,
    db_path: String,
) -> Result<Vec<CharacterNameSuggestion>, String> {
    let db_path = validate_characters_db_path(&app, &db_path)?;
    let db_arg = format!("--db={db_path}");
    let res: SuggestNamesResponse = run_characters_json(&app, &["auto-name", &db_arg]).await?;
    Ok(res.suggestions)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_episode_uses_sanitized_id() {
        let key = compute_scope_key(&["ep_01-abc".to_string()]).unwrap();
        assert_eq!(key, "ep_01-abc");
    }

    #[test]
    fn multi_episode_scope_key_is_order_independent() {
        let a = compute_scope_key(&["ep_2".to_string(), "ep_1".to_string()]).unwrap();
        let b = compute_scope_key(&["ep_1".to_string(), "ep_2".to_string()]).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.len(), 24);
    }

    #[test]
    fn empty_episode_ids_returns_error() {
        assert!(compute_scope_key(&[]).is_err());
    }

    #[test]
    fn preview_payload_deserializes_from_camel_case_json() {
        let json = r#"{"thumbPath":"/tmp/head_01.jpg","episodeName":"Ep 01","sceneIndex":42,"totalScenes":422,"facesFound":118,"tracksFound":64,"quality":0.87}"#;
        let payload: CharacterPreviewPayload = serde_json::from_str(json).unwrap();
        assert_eq!(payload.thumb_path, "/tmp/head_01.jpg");
        assert_eq!(payload.episode_name, "Ep 01");
        assert_eq!(payload.scene_index, 42);
        assert_eq!(payload.total_scenes, 422);
        assert_eq!(payload.faces_found, 118);
        assert_eq!(payload.tracks_found, 64);
        assert!((payload.quality - 0.87).abs() < 1e-6);
    }

    #[test]
    fn non_ascii_single_episode_ids_do_not_collide() {
        let a = compute_scope_key(&["進撃の巨人_01".to_string()]).unwrap();
        let b = compute_scope_key(&["鬼滅の刃_01".to_string()]).unwrap();
        assert_ne!(a, b);
        assert_eq!(a.len(), 24);
        assert_eq!(b.len(), 24);
    }

    #[test]
    fn traversal_single_episode_id_hashes_safely() {
        let key = compute_scope_key(&["../evil".to_string()]).unwrap();
        assert_eq!(key.len(), 24);
        assert!(!key.contains('.'));
        assert!(!key.contains('/'));
    }

    #[test]
    fn validate_characters_db_path_confines_to_base_dir() {
        let dir = tempfile::tempdir().unwrap();
        let chars_dir = dir.path().join("characters");
        std::fs::create_dir_all(&chars_dir).unwrap();
        let valid_db = chars_dir.join("ep_01.db");
        std::fs::write(&valid_db, b"sqlite").unwrap();

        let outside_db = dir.path().join("outside.db");
        std::fs::write(&outside_db, b"sqlite").unwrap();

        let non_db = chars_dir.join("notes.txt");
        std::fs::write(&non_db, b"text").unwrap();

        assert!(validate_characters_db_path_in_dir(&chars_dir, valid_db.to_str().unwrap()).is_ok());
        assert!(validate_characters_db_path_in_dir(&chars_dir, outside_db.to_str().unwrap()).is_err());
        assert!(validate_characters_db_path_in_dir(&chars_dir, non_db.to_str().unwrap()).is_err());
        assert!(validate_characters_db_path_in_dir(
            &chars_dir,
            chars_dir.join("../outside.db").to_str().unwrap()
        )
        .is_err());
        assert!(validate_characters_db_path_in_dir(&chars_dir, "").is_err());
    }

    #[test]
    fn skip_chapter_classifier_avoids_story_titles_and_enforces_duration_bounds() {
        let json = serde_json::json!({
            "chapters": [
                { "start_time": "0.0", "end_time": "90.0", "tags": { "title": "OP 1" } },
                { "start_time": "90.0", "end_time": "600.0", "tags": { "title": "Opening Battle" } },
                { "start_time": "600.0", "end_time": "645.0", "tags": { "title": "Opening" } },
                { "start_time": "645.0", "end_time": "1200.0", "tags": { "title": "Opening" } },
                { "start_time": "1200.0", "end_time": "1290.0", "tags": { "title": "Ending Scene" } },
                { "start_time": "1290.0", "end_time": "1380.0", "tags": { "title": "ED" } },
                { "start_time": "1380.0", "end_time": "1395.0", "tags": { "title": "Next Episode Preview" } },
                { "start_time": "1395.0", "end_time": "1397.0", "tags": { "title": "Preview" } },
                { "start_time": "1397.0", "end_time": "1410.0", "tags": { "title": "OP" } }
            ]
        });
        let ranges = extract_skip_chapter_ranges(&json);
        assert_eq!(
            ranges,
            vec![(0.0, 90.0), (600.0, 645.0), (1290.0, 1380.0), (1380.0, 1395.0)]
        );
    }

    #[tokio::test]
    async fn read_lossy_line_survives_non_utf8_bytes_without_aborting_stream() {
        let raw: &[u8] = b"STAGE|scan|Caf\xe9\r\nRESULT|ok\n";
        let mut reader = BufReader::new(raw);
        let mut buf = Vec::new();
        let first = read_lossy_line(&mut reader, &mut buf).await.unwrap().unwrap();
        let second = read_lossy_line(&mut reader, &mut buf).await.unwrap().unwrap();
        let eof = read_lossy_line(&mut reader, &mut buf).await.unwrap();
        assert_eq!(first, "STAGE|scan|Caf\u{FFFD}");
        assert_eq!(second, "RESULT|ok");
        assert!(eof.is_none());
    }
}
