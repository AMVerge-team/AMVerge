#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod payloads;
mod state;
mod utils;

use state::{
    ActiveCharacterScan, ActiveFfmpegPids, ActiveInstall, ActiveResume, ActiveSidecar,
    AiComputeDeviceState, DiscordRPCState, EditorImportAbortState, ExportAbortState,
    PreviewProxyLocks, PreviewTranscodeSlots, WebpFingerprintCache,
};
use utils::process::kill_process_tree;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

#[cfg(target_os = "linux")]
fn sanitize_appimage_python_env() {
    let Ok(appdir_os) = std::env::var("APPDIR") else {
        return;
    };
    let appdir = appdir_os.trim();
    if appdir.is_empty() {
        return;
    }

    // AppImage's AppRun exports PYTHONHOME/PYTHONPATH pointing into the read-only mount,
    // which crashes AMVerge's managed Python 3.12 runtime during Py_Initialize (missing `encodings`).
    // Keep LD_LIBRARY_PATH untouched on the main process so WebKitGTK retains bundled libraries.
    if let Ok(python_home) = std::env::var("PYTHONHOME") {
        match utils::sidecar::strip_prefixed_env_entries(&python_home, appdir, ':') {
            Some(cleaned) => unsafe {
                std::env::set_var("PYTHONHOME", cleaned);
            },
            None => unsafe {
                std::env::remove_var("PYTHONHOME");
            },
        }
    }

    if let Ok(python_path) = std::env::var("PYTHONPATH") {
        match utils::sidecar::strip_prefixed_env_entries(&python_path, appdir, ':') {
            Some(cleaned) => unsafe {
                std::env::set_var("PYTHONPATH", cleaned);
            },
            None => unsafe {
                std::env::remove_var("PYTHONPATH");
            },
        }
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    {
        sanitize_appimage_python_env();

        // on linux (especially inside vms or setups with mesa zink / nvidia), webkitgtk's
        // dma-buf renderer conflicts with video playback and causes crashes/error_code=4
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            unsafe {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
        }
    }

    let _ = dotenvy::dotenv();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(PreviewProxyLocks::default())
        .manage(PreviewTranscodeSlots::default())
        .manage(WebpFingerprintCache::default())
        .manage(ActiveSidecar::default())
        .manage(DiscordRPCState::default())
        .manage(EditorImportAbortState::default())
        .manage(ExportAbortState::default())
        .manage(ActiveFfmpegPids::default())
        .manage(ActiveResume::default())
        .manage(ActiveCharacterScan::default())
        .manage(ActiveInstall::default())
        .manage(AiComputeDeviceState::default())
        .manage(commands::auth::DiscordAuthState::default())
        .manage(crate::commands::scene_scout::SceneScoutWorkerState::default())
        .manage(crate::commands::scene_scout::ActiveScoutIndex::default())
        .invoke_handler(tauri::generate_handler![
            commands::bug_report::submit_bug_report,
            commands::bug_report::submit_crash_report,
            commands::bug_report::take_pending_rust_panic,
            commands::github::fetch_github_contributors,
            commands::github::fetch_translation_credits,
            commands::auth::begin_discord_login,
            commands::auth::cancel_discord_login,
            commands::auth::discord_session,
            commands::auth::discord_logout,
            commands::events::fetch_events,
            commands::events::fetch_hyetta_events,
            commands::events::fetch_my_events,
            commands::events::submit_event_request,
            commands::events::update_event_request,
            commands::events::request_event_video_upload_url,
            commands::events::delete_event_request,
            commands::events::acknowledge_event_denial,
            commands::events::acknowledge_ban_notice,
            commands::events::acknowledge_event_approval,
            commands::system_specs::detect_pc_specs,
            commands::deps::ai_env_status,
            commands::deps::list_ai_compute_devices,
            commands::deps::set_ai_compute_device,
            commands::deps::install_ai_pack,
            commands::deps::abort_ai_install,
            commands::deps::uninstall_ai_pack,
            commands::deps::remove_ai_env,
            commands::deps::move_ai_storage_to_new_dir,
            commands::deps::update_ai_cli,
            commands::models::list_models,
            commands::models::download_model,
            commands::models::delete_model,
            commands::notifications::fetch_startup_notification,
            commands::scenes::detect_scenes,
            commands::scenes::load_episode_manifest,
            commands::scenes::abort_detect_scenes,
            commands::plain_import::list_plain_import_videos,
            commands::plain_import::plain_import_target_dir,
            commands::plain_import::import_plain_videos,
            commands::plain_import::abort_plain_import,
            commands::export::export_clips,
            commands::export::export_audio_clip,
            commands::export::export_vocals_clip,
            commands::export::run_export_pass,
            commands::export::abort_export,
            commands::export::delete_export_intermediates,
            commands::export::create_export_staging_dir,
            commands::export::delete_export_staging_dir,
            commands::export::unique_export_base_name,
            commands::tools::tools_prepare_input,
            commands::tools::tools_generated_output,
            commands::tools::tools_export_result,
            commands::tools::tools_video_size,
            commands::tools::tools_snapshot_live_frame,
            commands::tools::tools_encode_live_frame,
            commands::scene_resume::resume_episode_clips,
            commands::scene_resume::abort_resume_episode,
            commands::export::detect_nvidia_encoder_profile,
            commands::export::detect_gpu_encoder_capabilities,
            commands::export::fast_merge,
            commands::export::fast_split,
            commands::extension_sync::write_app_theme,
            commands::extension_sync::write_app_paths_sync,
            commands::extension_sync::write_active_episode_sync,
            commands::extension_sync::clear_active_episode_sync,
            commands::extension_sync::read_extension_sync_theme,
            commands::extension_sync::list_extension_sync_episodes,
            commands::extension_sync::clear_extension_sync,
            commands::editor_import::send_scene_to_after_effects,
            commands::editor_import::import_media_to_editor,
            commands::editor_import::abort_editor_import,
            commands::editor_import::davinci_resolve::detect_davinci_resolve,
            commands::editor_import::davinci_resolve::import_clips_to_davinci,
            commands::editor_import::davinci_resolve::add_clips_to_davinci_timeline,
            commands::preview::check_video_codec,
            commands::preview::get_audio_streams,
            commands::preview::probe_export_source_streams,
            commands::preview::hover_preview_error,
            commands::preview::ensure_preview_proxy,
            commands::preview::ensure_merged_preview,
            commands::preview::detect_skip_ranges,
            commands::preview::ensure_merged_range_preview,
            commands::preview::generate_clip_filmstrip,
            commands::preview::extract_clip_thumbnail,
            commands::preview::export_video_frame,
            commands::preview::ensure_scene_range_preview,
            commands::preview::generate_scene_webp,
            commands::preview::generate_scene_webp_batch,
            commands::preview::lookup_scene_webp_cache_batch,
            commands::preview::preview_cache_size,
            commands::preview::clear_preview_cache,
            commands::cache::delete_episode_cache,
            commands::cache::clear_episode_panel_cache,
            commands::scenepacks::materialize_scenepack_clips,
            commands::scenepacks::delete_scenepack_clip_files,
            commands::scenepacks::save_scenepack_thumbnail,
            commands::scenepacks::delete_scenepack_storage,
            commands::scenepacks::clear_scenepacks_storage,
            commands::characters::scan_episode_characters,
            commands::characters::abort_character_scan,
            commands::characters::list_episode_characters,
            commands::characters::merge_characters,
            commands::characters::delete_characters,
            commands::characters::rename_character,
            commands::characters::suggest_character_names,
            commands::characters::auto_name_characters,
            commands::settings::save_background_image,
            commands::settings::crop_and_save_image,
            commands::settings::crop_and_save_profile_icon,
            commands::settings::delete_profile_icon_file,
            commands::settings::reveal_in_file_manager,
            commands::settings::move_storage_to_new_dir,
            commands::settings::finalize_storage_move,
            commands::settings::rebase_storage_manifests,
            commands::settings::get_storage_breakdown,
            commands::settings::path_exists,
            commands::migration::v1_migration_source,
            commands::migration::import_v1_files,
            commands::scene_scout::scout_list_databases,
            commands::scene_scout::scout_default_dir,
            commands::scene_scout::scout_database_info,
            commands::scene_scout::scout_validate_database,
            commands::scene_scout::scout_open_database,
            commands::scene_scout::scout_create_database,
            commands::scene_scout::scout_delete_database,
            commands::scene_scout::scout_list_videos,
            commands::scene_scout::scout_list_videos_batch,
            commands::scene_scout::scout_delete_video,
            commands::scene_scout::scout_status,
            commands::scene_scout::scout_search,
            commands::scene_scout::scout_save_temp_query_image,
            commands::scene_scout::scout_add_video,
            commands::scene_scout::abort_scout_index,
            commands::scene_scout::scout_unload_model,
            commands::scene_scout::scout_prewarm,
            commands::scene_scout::extract_scout_thumbnail_memory,
            commands::scene_scout::scout_generate_thumbnails,
            commands::scene_scout::scout_relink_database,
            commands::scene_scout::scout_upgrade_database,
            commands::scene_scout::scout_queue_list,
            commands::scene_scout::scout_queue_enqueue,
            commands::scene_scout::scout_queue_remove,
            commands::scene_scout::scout_queue_clear,
            commands::scene_scout::scout_queue_update_detector,
            commands::scene_scout::scout_queue_reorder,
            commands::scene_scout::scout_queue_retry_failed,
            commands::scene_scout::scout_queue_claim_next,
            commands::scene_scout::scout_queue_mark_item,
            commands::scene_scout::scout_queue_reset_stale,
            commands::settings::get_default_episodes_dir,
            commands::discord::start_discord_rpc,
            commands::discord::update_discord_rpc,
            commands::discord::stop_discord_rpc,
            commands::discord::discord_rpc_status,
            commands::discord::discord_rpc_app_info,
        ])
        .setup(|app| {
            commands::bug_report::init_rust_panic_hook(app.handle());
            // the preview cache only grows while the app runs, so it is brought under its cap on launch
            commands::preview::cache::prune_in_background(app.handle());
            commands::migration::remove_v1_data_in_background(app.handle());
            // leftovers from a crash, since exit normally clears it
            commands::export::clear_keyframe_cache(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error building app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let _ = commands::extension_sync::clear_active_episode_sync(app.clone());
                kill_all_child_processes(app);
                commands::export::clear_keyframe_cache(app);
            }
        });
}

/// ensures exit cleanup runs at most once even if triggered repeatedly
static EXIT_CLEANUP_RAN: AtomicBool = AtomicBool::new(false);

/// empties a tracked pid list, so each pid is killed exactly once
fn drain_pids(pids: &std::sync::Mutex<Vec<u32>>) -> Vec<u32> {
    pids.lock().unwrap_or_else(|p| p.into_inner()).drain(..).collect()
}

/// takes a single tracked pid, leaving the slot empty
fn take_pid(pid: &std::sync::Mutex<Option<u32>>) -> Option<u32> {
    pid.lock().unwrap_or_else(|p| p.into_inner()).take()
}

fn kill_all_child_processes(app: &tauri::AppHandle) {
    if EXIT_CLEANUP_RAN.swap(true, Ordering::SeqCst) {
        return;
    }

    let mut pids: Vec<u32> = Vec::new();

    // active export ffmpeg processes
    let export_state = app.state::<ExportAbortState>();
    export_state.abort_requested.store(true, Ordering::SeqCst);
    pids.extend(drain_pids(&export_state.pids));

    // signal any in-flight editor import (DaVinci Resolve / NLE) to stop retrying
    app.state::<EditorImportAbortState>()
        .abort_requested
        .store(true, Ordering::SeqCst);

    // untracked ffmpeg processes (merge, split, proxy, models) and a running episode resume
    let resume = app.state::<ActiveResume>();
    resume.cancel_requested.store(true, Ordering::SeqCst);
    pids.extend(drain_pids(&app.state::<ActiveFfmpegPids>().pids));
    pids.extend(drain_pids(&resume.pids));

    // python sidecar (scene detection) process groups; retain Child handles so we reap them after kill
    let sidecar_procs = app.state::<ActiveSidecar>().take_procs(None);
    pids.extend(sidecar_procs.iter().map(|(pid, _)| *pid));

    // an in-flight dependency install (uv + its download children)
    let install = app.state::<ActiveInstall>();
    install.cancel();
    pids.extend(take_pid(&install.pid));

    // an in-flight anime character scan
    let char_scan = app.state::<ActiveCharacterScan>();
    char_scan.cancel_requested.store(true, Ordering::SeqCst);
    pids.extend(take_pid(&char_scan.pid));

    // active scene scout indexing / thumbnail processes
    let scout_index = app.state::<crate::commands::scene_scout::ActiveScoutIndex>();
    pids.extend(scout_index.abort_all());

    for pid in pids {
        let _ = kill_process_tree(pid);
    }

    // reap killed sidecars so no zombie entries linger during shutdown
    for (_, mut proc) in sidecar_procs {
        let _ = proc.child.kill();
        let _ = proc.child.wait();
    }

    // clear the presence first so no ghost "playing amverge" stays on the profile
    commands::discord::shutdown(app);

    // kill active scene scout daemon worker process group even if its async mutex is contended
    let scout_worker = app.state::<crate::commands::scene_scout::SceneScoutWorkerState>();
    scout_worker.kill_on_exit();
}
