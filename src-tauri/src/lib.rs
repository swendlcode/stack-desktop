pub mod commands;
pub mod core;
pub mod db;
pub mod error;
pub mod metadata;
pub mod models;
pub mod search;
pub mod server;
pub mod state;

#[cfg(target_os = "macos")]
use tauri::menu::{AboutMetadata, CheckMenuItem, Menu, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::{Emitter, Manager};
#[cfg(target_os = "macos")]
use tauri::Listener;
#[cfg(target_os = "macos")]
use tauri::Runtime;
#[cfg(target_os = "macos")]
use tauri_plugin_opener::OpenerExt;
use tauri::{WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::state::AppState;

#[tauri::command]
fn close_overlay(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("overlay") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn toggle_overlay(app: &tauri::AppHandle) {
    const LABEL: &str = "overlay";

    if let Some(win) = app.get_webview_window(LABEL) {
        let is_visible = win.is_visible().unwrap_or(false);
        if is_visible {
            let _ = win.hide();
        } else {
            let _ = win.set_visible_on_all_workspaces(true);
            let _ = win.set_always_on_top(true);
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("stack://overlay-opened", ());
        }
        return;
    }

    let win = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Stack Overlay")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        // Open wide enough to clear the lg breakpoint (1024px) so the sample
        // waveform column is visible out of the box. min stays compact so the
        // window can be stretched in/out left-to-right to show/hide waveforms.
        .min_inner_size(760.0, 560.0)
        .inner_size(1180.0, 780.0)
        .build();

    if let Ok(win) = win {
        let _ = win.set_visible_on_all_workspaces(true);
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("stack://overlay-opened", ());
    }
}

#[cfg(target_os = "macos")]
fn build_macos_menu<R: Runtime, M: Manager<R>>(manager: &M) -> tauri::Result<Menu<R>> {
    let app_menu = SubmenuBuilder::new(manager, "Stack")
        .about(Some(AboutMetadata {
            name: Some("Stack".into()),
            version: Some(env!("CARGO_PKG_VERSION").into()),
            short_version: Some("Desktop".into()),
            copyright: Some("Copyright 2026 Swendl".into()),
            website: Some("https://swendl.com".into()),
            website_label: Some("swendl.com".into()),
            credits: Some(
                "Stack is a local-first sample manager for producers.\n\
                 Organize samples, MIDI and presets with fast search and musical filters."
                    .into(),
            ),
            icon: manager.app_handle().default_window_icon().cloned(),
            ..Default::default()
        }))
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let file_menu = SubmenuBuilder::new(manager, "File")
        .close_window_with_text("Close Window")
        .build()?;

    let nav_browser = CheckMenuItem::with_id(
        manager,
        "navigate.browser",
        "Browser",
        true,
        true,
        Some("CmdOrCtrl+1"),
    )?;
    let nav_packs = CheckMenuItem::with_id(
        manager,
        "navigate.packs",
        "Packs",
        true,
        false,
        Some("CmdOrCtrl+2"),
    )?;
    let nav_favorites = CheckMenuItem::with_id(
        manager,
        "navigate.favorites",
        "Favorites",
        true,
        false,
        Some("CmdOrCtrl+3"),
    )?;
    let nav_presets = CheckMenuItem::with_id(
        manager,
        "navigate.presets",
        "Presets",
        true,
        false,
        Some("CmdOrCtrl+4"),
    )?;
    let nav_midi = CheckMenuItem::with_id(
        manager,
        "navigate.midi",
        "MIDI",
        true,
        false,
        Some("CmdOrCtrl+5"),
    )?;
    let nav_plugins = CheckMenuItem::with_id(
        manager,
        "navigate.plugins",
        "Plugins",
        true,
        false,
        Some("CmdOrCtrl+6"),
    )?;
    let nav_settings = CheckMenuItem::with_id(
        manager,
        "navigate.settings",
        "Settings",
        true,
        false,
        Some("CmdOrCtrl+,"),
    )?;
    let navigate_menu = SubmenuBuilder::new(manager, "Navigate")
        .item(&nav_browser)
        .item(&nav_packs)
        .item(&nav_favorites)
        .item(&nav_presets)
        .item(&nav_midi)
        .item(&nav_plugins)
        .separator()
        .item(&nav_settings)
        .build()?;

    let edit_menu = SubmenuBuilder::new(manager, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view_menu = SubmenuBuilder::new(manager, "View")
        .fullscreen_with_text("Toggle Full Screen")
        .build()?;

    let window_menu = SubmenuBuilder::new(manager, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    let help_focus_search = MenuItem::with_id(
        manager,
        "help.focus_search",
        "Focus Search",
        true,
        Some("CmdOrCtrl+F"),
    )?;
    let help_menu = SubmenuBuilder::new(manager, "Help")
        .item(&help_focus_search)
        .separator()
        .text("help.learn_swendl", "Learn about Swendl")
        .build()?;

    MenuBuilder::new(manager)
        .item(&app_menu)
        .item(&file_menu)
        .item(&navigate_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .item(&window_menu)
        .item(&help_menu)
        .build()
}

#[cfg(target_os = "macos")]
fn update_navigate_checks<R: Runtime>(app: &tauri::AppHandle<R>, page: &str) {
    let Some(menu) = app.menu() else {
        return;
    };
    for (id, active) in [
        ("navigate.browser", page == "browser"),
        ("navigate.packs", page == "packs" || page == "pack"),
        ("navigate.favorites", page == "favorites"),
        ("navigate.presets", page == "presets"),
        ("navigate.midi", page == "midi"),
        ("navigate.plugins", page == "plugins"),
        ("navigate.settings", page == "settings"),
    ] {
        if let Some(item) = menu.get(id) {
            if let Some(check) = item.as_check_menuitem() {
                let _ = check.set_checked(active);
            }
        }
    }
}

/// Start the log, and put it somewhere it can be read.
///
/// It is set up here rather than at the top of `run` because the app data
/// directory is what the path resolver knows and the resolver needs a handle.
/// Nothing of interest happens before this line: the audio device is not
/// opened until the first play.
fn init_tracing(app: &tauri::AppHandle) {
    use tauri::Manager;
    use tracing_subscriber::fmt::writer::MakeWriterExt;

    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| "stack_lib=info".into());

    match app.path().app_data_dir() {
        Ok(dir) => {
            // Both: the file is the only copy an installed app keeps, and
            // stdout is still where `npm run tauri dev` expects it.
            let writer = crate::core::audio_log::Maker::new(&dir).and(std::io::stdout);
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_ansi(false)
                .with_writer(writer)
                .init();
            tracing::info!(
                "stack {} starting on {}",
                app.package_info().version,
                std::env::consts::OS
            );
        }
        Err(_) => {
            tracing_subscriber::fmt().with_env_filter(filter).init();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        // Only registered shortcuts will reach this handler.
                        toggle_overlay(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            init_tracing(app.handle());

            let state = AppState::init(app.handle().clone())?;

            // Migration 010 adds `genre` and rebuilds the search index with
            // two extra columns, leaving it empty. Refill both from data we
            // already have rather than forcing a re-read of every file.
            {
                let pool = state.db.clone();
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let result = tauri::async_runtime::spawn_blocking(move || {
                        let mut did_work: Option<usize> = None;
                        if crate::core::genre_backfill::needs_rebuild(&pool)? {
                            did_work = crate::core::genre_backfill::run(&pool).map(Some)?;
                        }
                        // Migration 013: fill loop_type and drop the folder
                        // names that were masquerading as instruments.
                        if crate::core::loop_type_backfill::needs_backfill(&pool)? {
                            did_work = crate::core::loop_type_backfill::run(&pool).map(Some)?;
                        }
                        crate::error::Result::Ok(did_work)
                    })
                    .await;
                    match result {
                        Ok(Ok(Some(_))) => {
                            let _ = handle.emit("stack://reconcile-complete", ());
                        }
                        Ok(Err(e)) => tracing::warn!("genre backfill failed: {}", e),
                        Err(e) => tracing::warn!("genre backfill panicked: {}", e),
                        _ => {}
                    }
                });
            }

            // One-time repair of the cover-propagation bug: remove artwork
            // copies that were pushed into descendant folders, and the Finder
            // icons stamped alongside them.
            {
                let pool = state.db.clone();
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let data_dir = match handle.path().app_data_dir() {
                        Ok(d) => d,
                        Err(_) => return,
                    };
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        if crate::core::artwork_cleanup::needs_cleanup(&data_dir) {
                            if let Err(e) = crate::core::artwork_cleanup::run(&pool, &data_dir) {
                                tracing::warn!("artwork cleanup failed: {}", e);
                            }
                        }
                    })
                    .await;
                });
            }

            app.manage(state);

            // Expose the same UI + backend over HTTP so it can be opened in
            // any browser while the desktop app is running. Loopback-only
            // unless the user opts into LAN access, which forces token auth.
            {
                let cfg = {
                    let state = app.state::<AppState>();
                    let settings = state.settings.read();
                    crate::server::WebConfig::from_settings(&settings)
                };
                if let Ok(dir) = app.path().app_data_dir() {
                    crate::server::init_token(&dir);
                }
                crate::server::apply(app.handle().clone(), cfg);
            }

            // Register global overlay shortcut. We register both variants explicitly
            // to approximate "CmdOrCtrl+Shift+O" across platforms.
            let ctrl = Shortcut::new(
                Some(tauri_plugin_global_shortcut::Modifiers::CONTROL | tauri_plugin_global_shortcut::Modifiers::SHIFT),
                tauri_plugin_global_shortcut::Code::KeyO,
            );
            let cmd = Shortcut::new(
                Some(tauri_plugin_global_shortcut::Modifiers::META | tauri_plugin_global_shortcut::Modifiers::SHIFT),
                tauri_plugin_global_shortcut::Code::KeyO,
            );
            let _ = app.global_shortcut().register(ctrl);
            let _ = app.global_shortcut().register(cmd);

            #[cfg(target_os = "macos")]
            {
                let menu = build_macos_menu(app)?;
                app.set_menu(menu)?;
                update_navigate_checks(app.handle(), "browser");
                let app_handle = app.handle().clone();
                app.handle().listen("stack://active-page-changed", move |event| {
                    let trimmed = event.payload().trim_matches('"');
                    update_navigate_checks(&app_handle, trimmed);
                });
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            {
                let id = event.id().as_ref();
                if id == "help.learn_swendl" {
                    let _ = app.opener().open_url("https://swendl.com", None::<&str>);
                } else if id == "help.focus_search" {
                    let _ = app.emit("stack://menu-focus-search", ());
                } else if let Some(page) = id.strip_prefix("navigate.") {
                    let _ = app.emit("stack://menu-navigate", page);
                    update_navigate_checks(app, page);
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        })
        .invoke_handler(tauri::generate_handler![
            commands::library_commands::scan_folder,
            commands::library_commands::add_watched_folder,
            commands::library_commands::add_project_folder,
            commands::library_commands::detect_splice_library,
            commands::library_commands::add_splice_folder,
            commands::library_commands::remove_watched_folder,
            commands::library_commands::get_watched_folders,
            commands::library_commands::get_scan_progress,
            commands::library_commands::cancel_scan,
            commands::library_commands::run_reconciliation,
            commands::library_commands::clean_cache,
            commands::library_commands::hard_clean_cache,
            commands::library_commands::get_library_tree,
            commands::library_commands::get_folder_info,
            commands::library_commands::get_project_info,
            commands::library_commands::move_library_folder,
            commands::asset_commands::search_assets,
            commands::asset_commands::get_asset,
            commands::asset_commands::asset_exists,
            commands::asset_commands::toggle_favorite,
            commands::asset_commands::add_tag,
            commands::asset_commands::remove_tag,
            commands::asset_commands::rename_tag_everywhere,
            commands::asset_commands::remove_tag_everywhere,
            commands::asset_commands::increment_play_count,
            commands::asset_commands::get_waveform,
            commands::asset_commands::get_midi_notes,
            commands::asset_commands::get_facet_counts,
            commands::asset_commands::get_search_suggestions,
            commands::asset_commands::find_similar,
            commands::pack_commands::get_packs,
            commands::pack_commands::get_pack,
            commands::pack_commands::set_pack_color,
            commands::pack_commands::get_pack_assets,
            commands::pack_commands::get_pack_cover,
            commands::pack_commands::set_pack_artwork,
            commands::pack_commands::clear_pack_artwork,
            commands::pack_commands::get_pack_description,
            commands::pack_commands::set_pack_description,
            commands::pack_commands::delete_pack,
            commands::pack_commands::rescan_pack,
            commands::stack_commands::list_stacks,
            commands::stack_commands::create_stack,
            commands::stack_commands::rename_stack,
            commands::stack_commands::set_stack_color,
            commands::stack_commands::delete_stack,
            commands::stack_commands::add_asset_to_stack,
            commands::stack_commands::remove_asset_from_stack,
            commands::stack_commands::get_stack_assets,
            commands::player_commands::decode_audio,
            commands::player_commands::append_audio_log,
            commands::player_commands::audio_play,
            commands::player_commands::audio_prefetch,
            commands::player_commands::audio_stop,
            commands::player_commands::audio_pause,
            commands::player_commands::audio_resume,
            commands::player_commands::audio_seek,
            commands::player_commands::audio_set_volume,
            commands::player_commands::audio_set_loop,
            commands::player_commands::audio_state,
            commands::player_commands::audio_reopen_device,
            commands::player_commands::audio_test_tone,
            commands::player_commands::audio_play_midi,
            commands::editor_commands::editor_load,
            commands::editor_commands::editor_unload,
            commands::editor_commands::editor_reset,
            commands::editor_commands::editor_play,
            commands::editor_commands::editor_pause,
            commands::editor_commands::editor_stop,
            commands::editor_commands::editor_seek,
            commands::editor_commands::editor_set,
            commands::editor_commands::editor_reverse,
            commands::editor_commands::editor_normalize,
            commands::editor_commands::editor_delete_region,
            commands::editor_commands::editor_state,
            commands::editor_commands::editor_levels,
            commands::editor_commands::editor_waveform,
            commands::editor_commands::editor_export,
            commands::drag_commands::get_drag_icon,
            commands::drag_commands::get_drag_icon_for_pack,
            commands::drag_commands::save_export,
            commands::settings_commands::get_settings,
            commands::settings_commands::update_settings,
            commands::settings_commands::sync_autostart,
            commands::settings_commands::get_web_access_info,
            commands::plugin_commands::scan_plugins,
            commands::plugin_commands::find_plugin_leftovers,
            commands::plugin_commands::delete_plugin,
            commands::project_commands::open_project_in_daw,
            commands::project_commands::open_with_default_app,
            commands::url_image_commands::fetch_url_image,
            commands::update_commands::check_for_update,
            close_overlay,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
