//! wire types: camelcase, matching the cli's json and `frontend/src/features/sceneScout/types.ts`

use serde::{Deserialize, Serialize};

fn default_schema_status() -> String {
    "ready".to_string()
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutDatabase {
    pub name: String,
    pub path: String,
    pub video_count: u64,
    pub scene_count: u64,
    pub size_bytes: u64,
    pub model_version: String,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub database_id: Option<String>,
    #[serde(default)]
    pub schema_version: Option<u32>,
    #[serde(default = "default_schema_status")]
    pub schema_status: String,
    #[serde(default)]
    pub created_by_app: Option<String>,
    #[serde(default)]
    pub created_by_version: Option<String>,
    #[serde(default)]
    pub updated_by_app: Option<String>,
    #[serde(default)]
    pub updated_by_version: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub media_roots: Vec<String>,
    #[serde(default)]
    pub queue_pending_count: u64,
    #[serde(default)]
    pub queue_failed_count: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutQueueItem {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub status: String,
    #[serde(default)]
    pub detector: Option<String>,
    pub position: i64,
    #[serde(default)]
    pub source_folder: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    pub force_reprocess: bool,
    #[serde(default)]
    pub added_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutEnqueueResult {
    pub added: u64,
    pub skipped_already_indexed: u64,
    pub skipped_duplicates: u64,
    pub skipped_unsupported: u64,
    #[serde(default)]
    pub reindexed: u64,
    #[serde(default)]
    pub skipped_already_indexed_paths: Vec<String>,
    pub items: Vec<ScoutQueueItem>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutVideo {
    pub id: i64,
    pub filepath: String,
    pub name: String,
    pub scene_count: u64,
    pub status: String,
    #[serde(default)]
    pub modified_at: f64,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub detector: Option<String>,
    #[serde(default)]
    pub sampling_strategy: Option<String>,
    #[serde(default)]
    pub sampling_config: Option<serde_json::Value>,
    #[serde(default)]
    pub file_size: Option<u64>,
    #[serde(default)]
    pub content_fingerprint: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub fps: Option<f64>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub scene_ranges: Vec<[u64; 2]>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutHit {
    pub video_path: String,
    pub scene_index: i64,
    pub start_ms: i64,
    pub end_ms: i64,
    pub start_sec: f64,
    pub end_sec: f64,
    pub score: f64,
    pub database: String,
    #[serde(default)]
    pub thumbnail_b64: Option<String>,
    /// `{start, end}` motion tags; absent for scenes indexed without motion
    #[serde(default)]
    pub motion: Option<serde_json::Value>,
    #[serde(default)]
    pub score_kind: Option<String>,
    #[serde(default)]
    pub text_score: Option<f64>,
    #[serde(default)]
    pub image_score: Option<f64>,
}

/// the clip a flow search continues: a whole file, or a range inside one
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoutFlowFrom {
    pub path: String,
    #[serde(default)]
    pub start_ms: Option<i64>,
    #[serde(default)]
    pub end_ms: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutStatus {
    pub model_available: bool,
    pub model_version: String,
    #[serde(default)]
    pub device: Option<String>,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub decode_backends: Vec<String>,
    pub root: String,
    pub database_count: u64,
}

/// a progress line from the cli, forwarded to the webview as `scout_progress`
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutIndexProgress {
    pub stage: String,
    pub done: u64,
    pub total: u64,
    #[serde(default)]
    pub video: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutGenerateThumbnailsResult {
    pub done: bool,
    pub generated: u64,
    pub database: String,
}

/// search options, mirroring the app's search settings dropdown
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoutSearchArgs {
    pub query: String,
    #[serde(default)]
    pub databases: Vec<String>,
    #[serde(default)]
    pub videos: Vec<String>,
    #[serde(default)]
    pub exclude_videos: Vec<String>,
    #[serde(default)]
    pub top_k: Option<u32>,
    #[serde(default)]
    pub threshold: Option<f64>,
    #[serde(default)]
    pub include_thumbnails: Option<bool>,
    /// leave out scenes this close to their episode's start or end
    #[serde(default)]
    pub skip_edges_ms: Option<u64>,
    #[serde(default)]
    pub hide_similar: Option<bool>,
    #[serde(default)]
    pub similar_threshold: Option<f64>,
    #[serde(default)]
    pub keep_model_in_memory: Option<bool>,
    #[serde(default)]
    pub gpu_standby: Option<bool>,
    #[serde(default)]
    pub compute_device: Option<String>,
    /// rank scenes by how much they look like this clip's last frame
    #[serde(default)]
    pub flow_from: Option<ScoutFlowFrom>,
    #[serde(default)]
    pub image: Option<String>,
    #[serde(default)]
    pub text_weight: Option<f64>,
}

#[derive(Deserialize)]
pub(super) struct DatabaseEnvelope {
    pub database: ScoutDatabase,
}

#[derive(Deserialize)]
pub(super) struct DatabasesEnvelope {
    pub databases: Vec<ScoutDatabase>,
}

#[derive(Deserialize)]
pub(super) struct DeletedEnvelope {
    pub deleted: bool,
}

#[derive(Deserialize)]
pub(super) struct VideosEnvelope {
    pub videos: Vec<ScoutVideo>,
}

#[derive(Deserialize)]
pub(super) struct ResultsEnvelope {
    pub results: Vec<ScoutHit>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutRelinkUpdatedItem {
    pub id: i64,
    pub old_path: String,
    pub new_path: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutRelinkResult {
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub checked: u64,
    #[serde(default)]
    pub missing: u64,
    #[serde(default)]
    pub relinked: u64,
    #[serde(default)]
    pub unresolved: u64,
    #[serde(default)]
    pub updated: Vec<ScoutRelinkUpdatedItem>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScoutUpgradeResult {
    pub database: ScoutDatabase,
    #[serde(default)]
    pub backup_path: Option<String>,
}
