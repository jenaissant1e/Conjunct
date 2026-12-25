// Lead-owned. Add setup work inside your module's `pub fn setup(app: &tauri::AppHandle)`.
mod paths;
mod automation;
mod browser;
mod control;
mod extend;
mod artifacts;
mod checkpoint;
mod engine;
mod git;
mod library;
#[cfg(debug_assertions)]
mod meter;
mod personas;
mod preview;
mod pty;
mod store;
mod transfer;
mod friends;
mod github;
mod helpers;
mod phone;
mod rankings;
mod release;
mod site;
mod updater;
mod vault;
mod workspace;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};

/// See `control`.
pub fn browser_tool() -> bool {
    control::serve()
}

/// While the window can't be seen, its page gives back the memory it can do without.
fn save_memory(app: &AppHandle, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL};
    use windows::core::Interface;
    static LOW: AtomicBool = AtomicBool::new(false);
    if LOW.swap(low, Ordering::Relaxed) == low {
        return;
    }
    let Some(v) = app.get_webview("main") else { return };
    let _ = v.with_webview(move |w| {
        // SAFETY: a live view on the thread that owns it. Older WebView2 versions don't offer this; then nothing changes.
        unsafe {
            if let Ok(c) = w.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_19>()) {
                let _ = c.SetMemoryUsageTargetLevel(if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL });
            }
        }
    });
}

fn show_window(app: &AppHandle) {
    // get_webview_window finds nothing while a browser tab is open
    if let Some(w) = app.get_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Conjunct", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Conjunct", true, None::<&str>)?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Conjunct")
        .menu(&Menu::with_items(app, &[&open, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app).map(|_| ())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("vcpreview", |ctx, req, out| {
            let label = ctx.webview_label().to_string();
            tauri::async_runtime::spawn(async move { out.respond(preview::serve(label, req).await) });
        })
        .setup(|app| {
            let window = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .title("Conjunct")
                .inner_size(1360.0, 860.0)
                .min_inner_size(920.0, 600.0)
                .decorations(false)
                .background_color(tauri::window::Color(11, 11, 12, 255))
                .data_directory(paths::data_dir().join("webview"))
                .center();
            // Lets the test scripts drive a debug build. Not compiled into the installed app.
            #[cfg(debug_assertions)]
            let window = match std::env::var("VISION_TEST_PORT").ok().and_then(|p| p.parse::<u16>().ok()) {
                Some(port) => window.additional_browser_args(&format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}")),
                None => window,
            };
            window.build()?;
            workspace::setup(app.handle());
            vault::setup(app.handle());
            automation::setup(app.handle());
            extend::add_own_skills();
            tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|w, e| {
            if w.label() == "main" && matches!(e, WindowEvent::Resized(_) | WindowEvent::Focused(_)) {
                save_memory(w.app_handle(), w.is_minimized().unwrap_or(false));
            }
            if let WindowEvent::CloseRequested { api, .. } = e {
                if w.label() == "main" && store::settings().keep_in_tray && automation::any_enabled() {
                    api.prevent_close();
                    let _ = w.hide();
                    save_memory(w.app_handle(), true);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(debug_assertions)]
            meter::memory_use,
            engine::providers_status,
            engine::provider_set_enabled,
            engine::provider_login,
            engine::provider_install,
            engine::apis::apis_list,
            engine::apis::costs_get,
            control::control_browsers,
            personas::personas_list,
            personas::persona_save,
            personas::persona_delete,
            engine::apis::api_models,
            engine::apis::api_save,
            engine::apis::api_remove,
            engine::models_list,
            engine::turn_start,
            engine::turn_cancel,
            engine::permission_reply,
            engine::quick_ask,
            engine::quota_get,
            engine::commands_list,
            engine::engine_warm,
            engine::rules_list,
            engine::agents_list,
            automation::automations_list,
            automation::automation_save,
            automation::automation_delete,
            automation::automation_run,
            automation::automation_stop,
            automation::automation_history,
            automation::automation_preview,
            library::diff_apply,
            library::diff_compute,
            library::preset_delete,
            library::preset_duplicate,
            library::preset_export,
            library::preset_import,
            library::preset_list,
            library::preset_save,
            library::queue_clear,
            library::queue_edit,
            library::queue_flush,
            library::queue_list,
            library::queue_promote,
            library::queue_push,
            library::queue_remove,
            library::queue_reorder,
            library::queue_settle,
            library::queue_status,
            library::core_read,
            library::core_write,
            library::core_backup,
            library::json_read,
            library::json_write,
            store::sessions_list,
            store::session_get,
            store::session_create,
            store::session_update,
            store::session_delete,
            store::session_truncate,
            store::session_revert,
            engine::session_compact,
            store::session_unrevert,
            store::session_partner,
            store::session_part,
            store::session_fork,
            store::sessions_search,
            store::session_export,
            store::settings_get,
            store::settings_set,
            store::usage_stats,
            store::profile_card_save,
            store::profile_video_save,
            helpers::helpers_list,
            helpers::helper_log,
            site::site_show,
            friends::friends_get,
            friends::friends_join,
            friends::friends_ask,
            friends::friends_accept,
            friends::friends_remove,
            friends::friends_status,
            friends::friends_leave,
            github::github_find,
            github::github_can_sign_in,
            github::github_on_this_pc,
            github::github_sign_in,
            github::github_sign_in_stop,
            github::github_sign_in_wait,
            phone::phone_set,
            phone::phone_link,
            phone::phone_answer,
            rankings::rankings_get,
            release::release_check,
            release::release_install,
            updater::app_info,
            updater::app_update,
            updater::reveal_path,
            workspace::projects_list,
            workspace::project_open,
            workspace::project_remove,
            workspace::fs_list,
            workspace::fs_read,
            workspace::fs_write,
            workspace::fs_create,
            workspace::fs_rename,
            workspace::fs_trash,
            workspace::fs_files,
            workspace::fs_search,
            workspace::attachments_inspect,
            workspace::attachment_paste,
            git::git_status,
            git::git_diff,
            git::git_stage,
            git::git_unstage,
            git::git_discard,
            git::git_commit,
            git::git_branches,
            git::git_checkout,
            git::git_log,
            git::git_init,
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            vault::vault_info,
            vault::vault_list,
            vault::vault_read,
            vault::vault_write,
            vault::vault_create,
            vault::vault_rename,
            vault::vault_delete,
            vault::vault_pin,
            vault::vault_search,
            vault::vault_graph,
            vault::tasks_get,
            vault::tasks_set,
            checkpoint::checkpoint_list,
            checkpoint::checkpoint_changes,
            checkpoint::checkpoint_restore,
            checkpoint::checkpoint_diff,
            checkpoint::checkpoint_restore_files,
            transfer::transfer_scan,
            transfer::transfer_import,
            transfer::transfer_import_file,
            transfer::transfer_export,
            git::worktree_list,
            git::worktree_merge,
            git::worktree_remove,
            artifacts::artifacts_list,
            artifacts::artifact_versions,
            artifacts::artifact_update,
            artifacts::artifact_delete,
            artifacts::artifact_save,
            extend::skills_list,
            extend::skill_read,
            extend::skill_save,
            extend::skill_delete,
            extend::skill_set_enabled,
            extend::plugins_list,
            extend::plugin_install,
            extend::plugin_set_enabled,
            extend::plugin_remove,
            extend::mcp_list,
            extend::mcp_save,
            extend::mcp_delete,
            extend::mcp_test,
            browser::browser_state,
            browser::browser_open,
            browser::browser_navigate,
            browser::browser_action,
            browser::browser_bounds,
            browser::browser_app_focus,
            browser::browser_fullscreen,
            browser::browser_zoom,
            browser::browser_find,
            browser::browser_shot,
            browser::browser_shot_save,
            browser::browser_pdf,
            browser::browser_device,
            browser::browser_dark,
            browser::browser_text,
            browser::browser_close,
            browser::browser_ai_stop,
            browser::browser_answer,
            browser::browser_site,
            browser::browser_rules,
            browser::browser_rule_set,
            browser::browser_site_clear,
            browser::browser_clear,
            browser::browser_history,
            browser::browser_history_delete,
            browser::browser_icons,
            browser::browser_bookmarks,
            browser::browser_bookmark_save,
            browser::browser_bookmark_delete,
            browser::browser_bookmarks_import,
            browser::browser_download,
            #[cfg(debug_assertions)]
            browser::browser_test_ai,
            preview::local_sites,
        ])
        .build(tauri::generate_context!())
        .expect("Conjunct could not start")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                pty::kill_all();
            }
        });
}
