mod config_sync;
mod controller;
mod engine;
#[cfg(target_os = "linux")]
mod ipc_linux;
#[cfg(windows)]
mod ipc_windows;
mod models;
mod profile_store;
mod proxy_tester;

use controller::AppController;
use engine::EngineClient;
use models::{
    ActivityLog, ConnectionLog, EngineStateInfo, LogFilter, PickedApp, ProxyConfig, ProxyRule,
    ProxyTestResult, RunningApp, UpdateInfo,
};
use profile_store::ProfileStore;
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WindowEvent};

fn push_event(app: &AppHandle, event: &str, payload: &serde_json::Value) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let msg = serde_json::json!({
        "type": "event",
        "event": event,
        "payload": payload,
    });
    if let Ok(json) = serde_json::to_string(&msg) {
        let script = format!(
            "window.__PROXYBRIDGE_ON_MESSAGE__ && window.__PROXYBRIDGE_ON_MESSAGE__({json});"
        );
        let _ = win.eval(&script);
    }
}

#[tauri::command]
fn pb_get_initial_state(state: State<'_, Arc<AppController>>) -> serde_json::Value {
    state.initial_state_json()
}

#[tauri::command]
fn pb_refresh_engine_status(
    reconnect: Option<bool>,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.refresh_engine_status(reconnect.unwrap_or(false))
}

#[tauri::command]
fn pb_set_engine_enabled(
    enabled: bool,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.set_engine_enabled(enabled)
}

#[tauri::command]
fn pb_update_setting(
    key: String,
    value: serde_json::Value,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.update_setting(key, value)
}

#[tauri::command]
fn pb_switch_profile(
    name: String,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.switch_profile(name)
}

#[tauri::command]
fn pb_create_profile(
    name: String,
    #[allow(non_snake_case)] duplicateFrom: Option<String>,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.create_profile(name, duplicateFrom)
}

#[tauri::command]
fn pb_rename_profile(
    #[allow(non_snake_case)] oldName: String,
    #[allow(non_snake_case)] newName: String,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.rename_profile(oldName, newName)
}

#[tauri::command]
fn pb_delete_profile(
    name: String,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.delete_profile(name)
}

#[tauri::command]
fn pb_import_profile(
    #[allow(non_snake_case)] jsonString: String,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.import_profile(jsonString)
}

#[tauri::command]
fn pb_save_rules(
    rules: Vec<ProxyRule>,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.save_rules(rules)
}

#[tauri::command]
fn pb_save_proxies(
    proxies: Vec<ProxyConfig>,
    #[allow(non_snake_case)] defaultProxyId: Option<String>,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.save_proxies(proxies, defaultProxyId)
}

#[tauri::command]
fn pb_save_log_filters(
    filters: Vec<LogFilter>,
    state: State<'_, Arc<AppController>>,
) -> Result<serde_json::Value, String> {
    state.save_log_filters(filters)
}

#[tauri::command]
async fn pb_test_proxy(
    proxy: ProxyConfig,
    #[allow(non_snake_case)] targetHost: Option<String>,
    #[allow(non_snake_case)] targetPort: Option<u16>,
    #[allow(non_snake_case)] checkExitIp: Option<bool>,
    #[allow(non_snake_case)] exitIpEndpoint: Option<String>,
    state: State<'_, Arc<AppController>>,
) -> Result<ProxyTestResult, String> {
    let settings = state.settings.lock().unwrap().clone();
    let host = targetHost.unwrap_or_else(|| "www.google.com".to_string());
    let port = targetPort.unwrap_or(80);
    let check_ip = checkExitIp.unwrap_or(settings.exit_ip_check_enabled);
    let endpoint = exitIpEndpoint.unwrap_or(settings.exit_ip_endpoint);
    let pid = proxy.id.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        proxy_tester::test_proxy(&proxy, &host, port, check_ip, &endpoint)
    })
    .await
    .map_err(|e| e.to_string())?;

    state.health_cache.lock().unwrap().insert(pid, result.clone());
    Ok(result)
}

#[tauri::command]
fn pb_list_running_apps(state: State<'_, Arc<AppController>>) -> Vec<RunningApp> {
    state.list_running_apps()
}

#[tauri::command]
fn pb_pick_app_file() -> Option<PickedApp> {
    let file = rfd::FileDialog::new().pick_file()?;
    let name = file
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("app")
        .to_string();
    let exe = file
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&name)
        .to_string();
    let full = file.to_string_lossy().to_string();
    Some(PickedApp {
        name,
        process: exe.clone(),
        patterns: vec![exe, full],
    })
}

#[tauri::command]
fn pb_clear_connections(state: State<'_, Arc<AppController>>) -> Result<serde_json::Value, String> {
    state.connections.lock().unwrap().clear();
    state.engine.clear_connections()?;
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
fn pb_clear_activity(state: State<'_, Arc<AppController>>) -> serde_json::Value {
    state.activity_logs.lock().unwrap().clear();
    serde_json::json!({ "ok": true })
}

#[tauri::command]
fn pb_check_updates() -> UpdateInfo {
    UpdateInfo {
        is_update_available: false,
        latest_version: env!("CARGO_PKG_VERSION").to_string(),
        download_url: None,
        error: None,
    }
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let store = ProfileStore::open();
            let connections = Arc::new(Mutex::new(Vec::<ConnectionLog>::new()));
            let activity_logs = Arc::new(Mutex::new(Vec::<ActivityLog>::new()));

            let conn_buf = Arc::clone(&connections);
            let app_for_conn = app.handle().clone();
            let on_conn = Arc::new(move |entry: ConnectionLog| {
                if let Ok(mut list) = conn_buf.lock() {
                    list.push(entry.clone());
                    if list.len() > 4000 {
                        let drain = list.len() - 3200;
                        list.drain(0..drain);
                    }
                }
                push_event(&app_for_conn, "connections_batch", &serde_json::json!([entry]));
            });

            let log_buf = Arc::clone(&activity_logs);
            let app_for_log = app.handle().clone();
            let on_log = Arc::new(move |entry: ActivityLog| {
                if let Ok(mut list) = log_buf.lock() {
                    list.push(entry.clone());
                    if list.len() > 500 {
                        let drain = list.len() - 400;
                        list.drain(0..drain);
                    }
                }
                push_event(
                    &app_for_log,
                    "activity",
                    &serde_json::to_value(entry).unwrap_or_default(),
                );
            });

            let app_for_status = app.handle().clone();
            let on_status = Arc::new(move |st: EngineStateInfo| {
                if let Some(ctrl) = app_for_status.try_state::<Arc<AppController>>() {
                    ctrl.update_engine_state(st.clone());
                }
                push_event(
                    &app_for_status,
                    "state_patch",
                    &AppController::engine_state_json(&st),
                );
            });

            let engine = EngineClient::connect(on_conn, on_log, on_status);
            let controller = Arc::new(AppController::initialize(
                store,
                engine,
                connections,
                activity_logs,
            ));
            app.manage(controller.clone());

            // System Tray Icon & Quick Control Menu
            let open_item = MenuItem::with_id(app, "open", "Open ProxyBridge", true, None::<&str>)?;
            let toggle_item =
                MenuItem::with_id(app, "toggle", "Pause / Resume Proxy", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit ProxyBridge", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &toggle_item, &sep, &quit_item])?;

            let tray_ctrl = controller.clone();
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("ProxyBridge")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "toggle" => {
                        let currently_enabled = tray_ctrl
                            .engine_state
                            .lock()
                            .map(|s| s.engine_enabled)
                            .unwrap_or(false);
                        let target = !currently_enabled;
                        match tray_ctrl.set_engine_enabled(target) {
                            Ok(patch) => push_event(app, "state_patch", &patch),
                            Err(err) => {
                                let st = tray_ctrl.engine_state.lock().unwrap().clone();
                                push_event(app, "state_patch", &AppController::engine_state_json(&st));
                                let entry = ActivityLog {
                                    id: chrono::Utc::now().timestamp_millis() as u64,
                                    timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                                    level: "ERROR".into(),
                                    message: format!("Tray toggle failed: {err}"),
                                };
                                push_event(app, "activity", &serde_json::to_value(entry).unwrap_or_default());
                            }
                        }
                    }
                    "quit" => {
                        tray_ctrl.handle_app_quit();
                        app.exit(0);
                    }
                    _ => {}
                });
            if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png")) {
                tray_builder = tray_builder.icon(icon);
            } else if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            if let Some(win) = app.get_webview_window("main") {
                if let Ok(win_icon) =
                    tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png"))
                {
                    let _ = win.set_icon(win_icon);
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let ctrl = window.app_handle().state::<Arc<AppController>>();
                let close_to_tray = ctrl
                    .settings
                    .lock()
                    .map(|s| s.close_to_tray)
                    .unwrap_or(false);
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    ctrl.handle_app_quit();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            pb_get_initial_state,
            pb_refresh_engine_status,
            pb_set_engine_enabled,
            pb_update_setting,
            pb_switch_profile,
            pb_create_profile,
            pb_rename_profile,
            pb_delete_profile,
            pb_import_profile,
            pb_save_rules,
            pb_save_proxies,
            pb_save_log_filters,
            pb_test_proxy,
            pb_list_running_apps,
            pb_pick_app_file,
            pb_clear_connections,
            pb_clear_activity,
            pb_check_updates,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ProxyBridge desktop application");
}
