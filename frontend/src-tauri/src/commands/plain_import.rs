//! no-detection import: each video enters the library as it is, one clip per file, with a poster frame

use std::cmp::Ordering;
use std::ffi::OsStr;
use std::fs;
use std::io::{Read, Write};
use std::iter::Peekable;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::str::Chars;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::payloads::ProgressPayload;
use crate::utils::ffmpeg::resolve_bundled_tool;
use crate::utils::logging::console_log;
use crate::utils::paths::{
    file_name_only, resolve_episodes_storage_dir, resolve_source_videos_dir, sanitize_episode_cache_id,
};
use crate::utils::process::{apply_no_window, bind_to_app_lifetime};

// mirrors VIDEO_EXTENSIONS in src/utils/videoExtensions.ts
const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mkv", "mov", "webm", "avi", "m4v", "ts"];
const MAX_FOLDER_DEPTH: usize = 16;
/// the clip mode a whole source video carries (the cli writes "copy", "reencode" or "failed")
const SOURCE_CLIP_MODE: &str = "source";
/// what `import_plain_videos` rejects with when stopped before anything was imported (the webview matches it)
const CANCELED: &str = "Import canceled.";
/// set by the progress window's stop button; read between files and between copy chunks
static ABORT: AtomicBool = AtomicBool::new(false);

/// one imported video, which the webview turns into a clip
#[derive(Serialize, Debug)]
pub struct PlainClip {
    pub path: String,
    pub name: String,
    pub duration_sec: f64,
    pub thumbnail: String,
    /// true when the file now lives in the app's source folder
    pub moved: bool,
}

fn is_video(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| VIDEO_EXTENSIONS.iter().any(|v| v.eq_ignore_ascii_case(e)))
}

fn take_number(chars: &mut Peekable<Chars>) -> u128 {
    let mut n: u128 = 0;
    while let Some(d) = chars.peek().and_then(|c| c.to_digit(10)) {
        n = n.saturating_mul(10).saturating_add(d as u128);
        chars.next();
    }
    n
}

/// "clip 2" before "clip 10", so a folder of numbered clips keeps its order
fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (a.peek().copied(), b.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let ord = take_number(&mut a).cmp(&take_number(&mut b));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                let ord = x.cmp(&y);
                if ord != Ordering::Equal {
                    return ord;
                }
                a.next();
                b.next();
            }
        }
    }
}

/// every video under `dir`; symlinks are skipped and the depth is capped so a loop cannot trap the walk
fn collect_videos(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_FOLDER_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| !t.is_symlink()).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    paths.sort_by(|a, b| natural_cmp(&a.to_string_lossy().to_lowercase(), &b.to_string_lossy().to_lowercase()));
    for path in paths {
        if path.is_dir() {
            collect_videos(&path, depth + 1, out);
        } else if is_video(&path) {
            out.push(path);
        }
    }
}

fn dedupe_key(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

/// the videos among `inputs`: files as given, folders searched recursively, each file once
fn list_videos(inputs: &[String]) -> Vec<String> {
    let mut found: Vec<PathBuf> = Vec::new();
    for raw in inputs {
        let path = PathBuf::from(raw);
        if path.is_dir() {
            collect_videos(&path, 0, &mut found);
        } else if path.is_file() && is_video(&path) {
            found.push(path);
        }
    }
    let mut seen = std::collections::HashSet::new();
    found.retain(|p| seen.insert(dedupe_key(p)));
    found.into_iter().map(|p| p.to_string_lossy().to_string()).collect()
}

/// a path in `dir` that does not exist yet: the file's own name, else "name (1).ext", "name (2).ext"
fn unique_destination(dir: &Path, file_name: &OsStr) -> PathBuf {
    let first = dir.join(file_name);
    if !first.exists() {
        return first;
    }
    let as_path = Path::new(file_name);
    let stem = as_path.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
    let ext = as_path.extension().and_then(|e| e.to_str());
    for n in 1..10_000 {
        let name = match ext {
            Some(ext) => format!("{stem} ({n}).{ext}"),
            None => format!("{stem} ({n})"),
        };
        let candidate = dir.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    let unique = uuid::Uuid::new_v4().simple().to_string();
    match ext {
        Some(ext) => dir.join(format!("{stem}_{unique}.{ext}")),
        None => dir.join(format!("{stem}_{unique}")),
    }
}

/// copies in chunks so a multi-gigabyte move reports progress; a failed copy leaves no partial file behind
fn copy_with_progress(
    source: &Path,
    dest: &Path,
    abort: &AtomicBool,
    on_frac: &mut dyn FnMut(f64),
) -> Result<(), String> {
    let result = (|| -> Result<(), String> {
        let mut input = fs::File::open(source).map_err(|e| format!("could not open the source: {e}"))?;
        let total = input.metadata().map_err(|e| e.to_string())?.len();
        let mut output = fs::File::create(dest).map_err(|e| format!("could not create the copy: {e}"))?;
        let mut buffer = vec![0u8; 8 * 1024 * 1024];
        let mut done: u64 = 0;
        let mut last_percent: i64 = -1;
        loop {
            if abort.load(AtomicOrdering::SeqCst) {
                return Err(CANCELED.to_string());
            }
            let read = input.read(&mut buffer).map_err(|e| format!("read failed: {e}"))?;
            if read == 0 {
                break;
            }
            output.write_all(&buffer[..read]).map_err(|e| format!("write failed: {e}"))?;
            done += read as u64;
            if total > 0 {
                let percent = (done * 100 / total) as i64;
                if percent != last_percent {
                    last_percent = percent;
                    on_frac(done as f64 / total as f64);
                }
            }
        }
        output.sync_all().map_err(|e| format!("could not flush the copy: {e}"))?;
        let copied = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
        if copied != total {
            return Err(format!("the copy is {copied} bytes, expected {total}"));
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(dest);
    }
    result
}

/// moves a video into `dest_dir`: a rename when it can, else a verified copy and then deleting the original
fn move_into(
    source: &Path,
    dest_dir: &Path,
    abort: &AtomicBool,
    on_frac: &mut dyn FnMut(f64),
) -> Result<PathBuf, String> {
    // a file already in the app's folder stays where it is
    if source.starts_with(dest_dir) {
        on_frac(1.0);
        return Ok(source.to_path_buf());
    }
    fs::create_dir_all(dest_dir).map_err(|e| format!("could not create {}: {e}", dest_dir.display()))?;
    let file_name = source.file_name().ok_or("the source has no file name")?;
    let dest = unique_destination(dest_dir, file_name);
    if fs::rename(source, &dest).is_ok() {
        on_frac(1.0);
        return Ok(dest);
    }
    // a different drive cannot rename
    copy_with_progress(source, &dest, abort, on_frac)?;
    if let Err(e) = fs::remove_file(source) {
        let _ = fs::remove_file(&dest);
        return Err(format!("copied, but the original could not be removed: {e}"));
    }
    Ok(dest)
}

fn probe_duration_sec(ffprobe: &Path, video: &Path) -> f64 {
    let mut cmd = Command::new(ffprobe);
    apply_no_window(&mut cmd);
    cmd.args(["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1"])
        .arg(video)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    let Ok(output) = cmd.output() else { return 0.0 };
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|secs| secs.is_finite() && *secs > 0.0)
        .unwrap_or(0.0)
}

fn extract_poster(ffmpeg: &Path, video: &Path, out: &Path, seek_sec: f64) -> bool {
    let mut cmd = Command::new(ffmpeg);
    apply_no_window(&mut cmd);
    cmd.args(["-y", "-v", "error", "-ss", &format!("{seek_sec:.3}"), "-i"])
        .arg(video)
        .args(["-frames:v", "1", "-an", "-vf", "scale=-2:360", "-q:v", "4"])
        .arg(out)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let Ok(child) = cmd.spawn() else { return false };
    bind_to_app_lifetime(child.id());
    child.wait_with_output().map(|o| o.status.success()).unwrap_or(false)
        && fs::metadata(out).map(|m| m.len() > 0).unwrap_or(false)
}

fn now_unix_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// the same manifest shape a detected episode gets, so the folder counts as an episode folder
fn write_manifest(episode_dir: &Path, episode_id: &str, clips: &[PlainClip]) -> Result<(), String> {
    let initial_clips: Vec<Value> = clips
        .iter()
        .enumerate()
        .map(|(i, c)| {
            json!({
                "scene_index": i,
                "start_sec": 0.0,
                "end_sec": c.duration_sec,
                "path": c.path,
                "thumbnail": c.thumbnail,
                "thumbnail_ready": true,
                "original_file": c.name,
                "original_path": c.path,
                "clip_path": c.path,
                "clip_mode": SOURCE_CLIP_MODE,
            })
        })
        .collect();
    let scenes: Vec<Value> = clips
        .iter()
        .enumerate()
        .map(|(i, c)| {
            json!({
                "scene_index": i,
                "start_sec": 0.0,
                "end_sec": c.duration_sec,
                "clip_path": c.path,
                "clip_mode": SOURCE_CLIP_MODE,
            })
        })
        .collect();
    let manifest = json!({
        "schemaVersion": "1.0.0",
        "manifestId": uuid::Uuid::new_v4().to_string(),
        "createdAtUnix": now_unix_seconds(),
        "source": {
            "videoPath": clips.first().map(|c| c.path.as_str()).unwrap_or(""),
            "episodeCacheId": episode_id,
            "outputDir": episode_dir,
            "sceneDetectionMethod": "none",
            "importMethod": "video_files",
        },
        "summary": { "sceneCount": clips.len(), "initialClipCount": clips.len() },
        "initialClips": initial_clips,
        "scenes": scenes,
    });
    let text = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    let temp = episode_dir.join("manifest.json.tmp");
    fs::write(&temp, text).map_err(|e| format!("could not write the manifest: {e}"))?;
    fs::rename(&temp, episode_dir.join("manifest.json")).map_err(|e| format!("could not save the manifest: {e}"))
}

struct PlainImportJob<'a> {
    episode_id: &'a str,
    episode_dir: &'a Path,
    source_dir: &'a Path,
    ffmpeg: &'a Path,
    ffprobe: &'a Path,
    videos: &'a [String],
    move_to_storage: bool,
}

/// stopping keeps what is already imported; it only fails when nothing was
fn run_plain_import(
    job: &PlainImportJob,
    abort: &AtomicBool,
    emit: &mut dyn FnMut(u8, String),
) -> Result<Vec<PlainClip>, String> {
    let thumbs_dir = job.episode_dir.join("thumbnails");
    fs::create_dir_all(&thumbs_dir).map_err(|e| format!("Could not create the episode folder: {e}"))?;
    let total = job.videos.len().max(1);
    let mut clips = Vec::with_capacity(job.videos.len());

    for (index, raw) in job.videos.iter().enumerate() {
        if abort.load(AtomicOrdering::SeqCst) {
            break;
        }
        let name = file_name_only(raw);
        let position = format!("{}/{}", index + 1, total);
        let percent_at = |frac: f64| -> u8 {
            (((index as f64 + frac) / total as f64) * 100.0).floor().clamp(0.0, 99.0) as u8
        };

        let mut path = PathBuf::from(raw);
        let mut moved = false;
        if job.move_to_storage {
            emit(percent_at(0.0), format!("Moving {name} ({position})"));
            let result = move_into(&path, job.source_dir, abort, &mut |frac| {
                emit(percent_at(frac * 0.8), format!("Moving {name} ({position})"))
            });
            match result {
                Ok(dest) => {
                    path = dest;
                    moved = true;
                }
                Err(_) if abort.load(AtomicOrdering::SeqCst) => break,
                // a file that cannot move still imports, from where it is
                Err(error) => console_log("PLAIN|move", &format!("kept {name} in place: {error}")),
            }
        }

        emit(percent_at(0.8), format!("Reading {name} ({position})"));
        let duration = probe_duration_sec(job.ffprobe, &path);
        let poster = thumbs_dir.join(format!("{index:04}.jpg"));
        let seek = (duration * 0.25).min(3.0);
        let made = extract_poster(job.ffmpeg, &path, &poster, seek)
            || (seek > 0.0 && extract_poster(job.ffmpeg, &path, &poster, 0.0));
        clips.push(PlainClip {
            path: path.to_string_lossy().to_string(),
            name,
            duration_sec: duration,
            thumbnail: if made { poster.to_string_lossy().to_string() } else { String::new() },
            moved,
        });
    }

    if clips.is_empty() {
        let _ = fs::remove_dir_all(job.episode_dir);
        return Err(CANCELED.to_string());
    }
    write_manifest(job.episode_dir, job.episode_id, &clips)?;
    Ok(clips)
}

/// stops an import after the file it is on (a copy in progress is dropped, the original left alone)
#[tauri::command]
pub fn abort_plain_import() {
    ABORT.store(true, AtomicOrdering::SeqCst);
}

/// the videos among the dropped or picked paths: folders are searched, anything else is ignored
#[tauri::command]
pub async fn list_plain_import_videos(paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || list_videos(&paths))
        .await
        .map_err(|e| format!("list_plain_import_videos task panicked: {e}"))
}

/// where "move to storage" puts the source videos, for the prompt that asks first
#[tauri::command]
pub fn plain_import_target_dir(app: AppHandle, custom_path: Option<String>) -> Result<String, String> {
    Ok(resolve_source_videos_dir(&app, custom_path.as_deref())?.to_string_lossy().to_string())
}

/// brings videos into the library as they are: one clip each, a poster frame, and optionally the file moved into the app's folder
#[tauri::command]
pub async fn import_plain_videos(
    app: AppHandle,
    episode_cache_id: String,
    paths: Vec<String>,
    move_to_storage: bool,
    custom_path: Option<String>,
) -> Result<Vec<PlainClip>, String> {
    let id = sanitize_episode_cache_id(&episode_cache_id)?;
    let episode_dir = resolve_episodes_storage_dir(&app, custom_path.as_deref())?.join(&id);
    let source_dir = resolve_source_videos_dir(&app, custom_path.as_deref())?;
    let ffmpeg = resolve_bundled_tool(&app, "ffmpeg")?;
    let ffprobe = resolve_bundled_tool(&app, "ffprobe")?;
    console_log(
        "PLAIN|start",
        &format!("videos={} move={move_to_storage}", paths.len()),
    );
    ABORT.store(false, AtomicOrdering::SeqCst);

    tauri::async_runtime::spawn_blocking(move || {
        let job = PlainImportJob {
            episode_id: &id,
            episode_dir: &episode_dir,
            source_dir: &source_dir,
            ffmpeg: &ffmpeg,
            ffprobe: &ffprobe,
            videos: &paths,
            move_to_storage,
        };
        let result = run_plain_import(&job, &ABORT, &mut |percent, message| {
            let _ = app.emit("scene_progress", ProgressPayload { percent, message });
        });
        match &result {
            Ok(clips) => console_log("PLAIN|end", &format!("ok clips={}", clips.len())),
            Err(error) => console_log("PLAIN|end", &format!("failed: {error}")),
        }
        result
    })
    .await
    .map_err(|e| format!("import_plain_videos task panicked: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path, bytes: &[u8]) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    fn names(paths: &[String]) -> Vec<String> {
        paths.iter().map(|p| file_name_only(p)).collect()
    }

    fn go() -> AtomicBool {
        AtomicBool::new(false)
    }

    #[test]
    fn natural_order_puts_clip_2_before_clip_10() {
        let mut files = vec!["clip 10.mp4", "clip 2.mp4", "clip 1.mp4", "Clip 3.mp4"];
        files.sort_by(|a, b| natural_cmp(&a.to_lowercase(), &b.to_lowercase()));
        assert_eq!(files, vec!["clip 1.mp4", "clip 2.mp4", "Clip 3.mp4", "clip 10.mp4"]);
    }

    #[test]
    fn lists_videos_in_folders_and_skips_everything_else() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(&root.join("b.mp4"), b"x");
        touch(&root.join("a.txt"), b"x");
        touch(&root.join("sub/c.MKV"), b"x");
        touch(&root.join("sub/deeper/d.mov"), b"x");
        touch(&root.join("sub/notes.md"), b"x");

        let found = list_videos(&[root.to_string_lossy().to_string()]);
        assert_eq!(names(&found), vec!["b.mp4", "c.MKV", "d.mov"]);
    }

    #[test]
    fn a_file_picked_twice_imports_once() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(&root.join("one.mp4"), b"x");
        touch(&root.join("two.webm"), b"x");

        let found = list_videos(&[
            root.join("one.mp4").to_string_lossy().to_string(),
            root.to_string_lossy().to_string(),
            root.join("missing.mp4").to_string_lossy().to_string(),
            root.join("one.mp4").to_string_lossy().to_string(),
        ]);
        assert_eq!(names(&found), vec!["one.mp4", "two.webm"]);
    }

    #[test]
    fn unique_destination_never_picks_an_existing_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(unique_destination(root, OsStr::new("a.mp4")), root.join("a.mp4"));
        touch(&root.join("a.mp4"), b"x");
        assert_eq!(unique_destination(root, OsStr::new("a.mp4")), root.join("a (1).mp4"));
        touch(&root.join("a (1).mp4"), b"x");
        assert_eq!(unique_destination(root, OsStr::new("a.mp4")), root.join("a (2).mp4"));
    }

    #[test]
    fn move_into_moves_the_file_and_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let storage = dir.path().join("amverge-source-videos");
        let first = dir.path().join("from1/clip.mp4");
        let second = dir.path().join("from2/clip.mp4");
        touch(&first, b"first");
        touch(&second, b"second");

        let a = move_into(&first, &storage, &go(), &mut |_| {}).unwrap();
        let b = move_into(&second, &storage, &go(), &mut |_| {}).unwrap();
        assert_eq!(a, storage.join("clip.mp4"));
        assert_eq!(b, storage.join("clip (1).mp4"));
        assert!(!first.exists() && !second.exists(), "the originals are gone");
        assert_eq!(fs::read(&a).unwrap(), b"first");
        assert_eq!(fs::read(&b).unwrap(), b"second");
    }

    #[test]
    fn a_file_already_in_storage_stays_put() {
        let dir = tempfile::tempdir().unwrap();
        let storage = dir.path().join("amverge-source-videos");
        let inside = storage.join("sub/clip.mp4");
        touch(&inside, b"x");

        assert_eq!(move_into(&inside, &storage, &go(), &mut |_| {}).unwrap(), inside);
        assert!(inside.exists());
        assert!(!storage.join("clip.mp4").exists(), "no duplicate was made");
    }

    #[test]
    fn copy_with_progress_copies_every_byte_and_reports_completion() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("big.mp4");
        // bigger than one 8 MB chunk, so the loop runs more than once
        let bytes: Vec<u8> = (0..(9 * 1024 * 1024 + 123)).map(|i| (i % 251) as u8).collect();
        touch(&source, &bytes);
        let dest = dir.path().join("copy.mp4");

        let mut last = 0.0;
        copy_with_progress(&source, &dest, &go(), &mut |frac| last = frac).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), bytes);
        assert!((last - 1.0).abs() < 1e-9, "progress ended at {last}");
    }

    #[test]
    fn a_missing_source_leaves_no_partial_copy() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("copy.mp4");
        assert!(copy_with_progress(&dir.path().join("nope.mp4"), &dest, &go(), &mut |_| {}).is_err());
        assert!(!dest.exists());
    }

    #[test]
    fn stopping_a_copy_drops_the_partial_file_and_keeps_the_original() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("from/big.mp4");
        touch(&source, &vec![7u8; 9 * 1024 * 1024]);
        let storage = dir.path().join("amverge-source-videos");

        let stopped = AtomicBool::new(true);
        // a rename would succeed on the same drive, so the copy path is exercised directly
        let dest = storage.join("big.mp4");
        fs::create_dir_all(&storage).unwrap();
        let err = copy_with_progress(&source, &dest, &stopped, &mut |_| {}).unwrap_err();
        assert_eq!(err, CANCELED);
        assert!(!dest.exists(), "no partial copy is left behind");
        assert!(source.exists(), "the original is untouched");
    }

    #[test]
    fn stopping_before_anything_is_imported_fails_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let episode_dir = dir.path().join("episodes_storage/show_ab12cd34");
        let videos = vec![dir.path().join("a.mp4").to_string_lossy().to_string()];
        let job = PlainImportJob {
            episode_id: "show_ab12cd34",
            episode_dir: &episode_dir,
            source_dir: &dir.path().join("amverge-source-videos"),
            ffmpeg: Path::new("ffmpeg"),
            ffprobe: Path::new("ffprobe"),
            videos: &videos,
            move_to_storage: false,
        };
        let stopped = AtomicBool::new(true);
        assert_eq!(run_plain_import(&job, &stopped, &mut |_, _| {}).unwrap_err(), CANCELED);
        assert!(!episode_dir.exists(), "the empty episode folder is removed");
    }

    fn ffmpeg_available() -> bool {
        Command::new("ffmpeg").arg("-version").stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }

    fn make_video(path: &Path, seconds: u32) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let status = Command::new("ffmpeg")
            .args(["-y", "-v", "error", "-f", "lavfi", "-i"])
            .arg(format!("testsrc=duration={seconds}:size=320x180:rate=24"))
            .args(["-pix_fmt", "yuv420p"])
            .arg(path)
            .status()
            .unwrap();
        assert!(status.success());
    }

    #[test]
    fn imports_real_videos_as_one_episode_moving_only_when_asked() {
        if !ffmpeg_available() {
            eprintln!("skipped: ffmpeg is not on PATH");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        make_video(&root.join("in/clip 2.mp4"), 2);
        make_video(&root.join("in/nested/clip 10.mp4"), 3);
        let videos = list_videos(&[root.join("in").to_string_lossy().to_string()]);
        assert_eq!(names(&videos), vec!["clip 2.mp4", "clip 10.mp4"]);

        let episode_dir = root.join("episodes_storage/show_ab12cd34");
        let source_dir = root.join("amverge-source-videos");
        let mut messages: Vec<(u8, String)> = Vec::new();

        // kept in place
        let job = PlainImportJob {
            episode_id: "show_ab12cd34",
            episode_dir: &episode_dir,
            source_dir: &source_dir,
            ffmpeg: Path::new("ffmpeg"),
            ffprobe: Path::new("ffprobe"),
            videos: &videos,
            move_to_storage: false,
        };
        let clips = run_plain_import(&job, &go(), &mut |p, m| messages.push((p, m))).unwrap();
        assert_eq!(clips.len(), 2);
        assert!(clips.iter().all(|c| !c.moved));
        assert_eq!(clips[0].path, videos[0], "an unmoved clip points at the original file");
        assert!(Path::new(&videos[0]).exists() && Path::new(&videos[1]).exists());
        assert!((clips[0].duration_sec - 2.0).abs() < 0.2, "got {}", clips[0].duration_sec);
        assert!((clips[1].duration_sec - 3.0).abs() < 0.2, "got {}", clips[1].duration_sec);
        for clip in &clips {
            assert!(fs::metadata(&clip.thumbnail).unwrap().len() > 0, "poster for {}", clip.name);
        }
        assert!(!source_dir.exists(), "nothing is copied to storage unless asked");
        assert!(messages.iter().all(|(p, _)| *p <= 99));

        let manifest: Value = serde_json::from_str(&fs::read_to_string(episode_dir.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["source"]["sceneDetectionMethod"], "none");
        assert_eq!(manifest["initialClips"].as_array().unwrap().len(), 2);
        assert_eq!(manifest["initialClips"][0]["clip_path"], videos[0].as_str());
        assert!(!episode_dir.join("manifest.json.tmp").exists());

        // moved into storage
        let job = PlainImportJob { move_to_storage: true, ..job };
        let moved = run_plain_import(&job, &go(), &mut |_, _| {}).unwrap();
        assert!(moved.iter().all(|c| c.moved));
        assert_eq!(moved[0].path, source_dir.join("clip 2.mp4").to_string_lossy());
        assert_eq!(moved[1].path, source_dir.join("clip 10.mp4").to_string_lossy());
        assert!(!Path::new(&videos[0]).exists() && !Path::new(&videos[1]).exists(), "the originals moved");
        assert!(Path::new(&moved[0].path).exists() && Path::new(&moved[1].path).exists());
        assert!(fs::metadata(&moved[1].thumbnail).unwrap().len() > 0);
    }
}
