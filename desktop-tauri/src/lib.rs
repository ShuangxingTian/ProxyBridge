mod engine;
#[cfg(target_os = "linux")]
mod ipc_linux;
#[cfg(windows)]
mod ipc_windows;
mod models;
mod profile_store;
mod proxy_tester;

use engine::EngineClient;
use models::{
    ActivityLog, AppSettings, ConnectionLog, LogFilter, PickedApp, ProfileSnapshot, ProxyConfig,
    ProxyRule, ProxyTestResult, RunningApp, UpdateInfo,
};
use profile_store::ProfileStore;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WindowEvent};

struct AppState {
    store: ProfileStore,
    engine: EngineClient,
    settings: Mutex<AppSettings>,
    active: Mutex<ProfileSnapshot>,
    engine_enabled: Mutex<bool>,
    connections: Arc<Mutex<Vec<ConnectionLog>>>,
    activity_logs: Arc<Mutex<Vec<ActivityLog>>>,
    health_cache: Mutex<HashMap<String, ProxyTestResult>>,
}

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
        let script = format!("window.__PROXYBRIDGE_ON_MESSAGE__ && window.__PROXYBRIDGE_ON_MESSAGE__({});", json);
        let _ = win.eval(&script);
    }
}

fn profile_state_json(state: &AppState) -> serde_json::Value {
    let snap = state.active.lock().unwrap().clone();
    let health = state.health_cache.lock().unwrap().clone();
    let proxies_json: Vec<serde_json::Value> = snap
        .proxies
        .into_iter()
        .map(|mut p| {
            if let Some(h) = health.get(&p.id) {
                p.health = Some(h.clone());
            }
            serde_json::to_value(p).unwrap_or(serde_json::Value::Null)
        })
        .collect();
    serde_json::json!({
        "engineEnabled": *state.engine_enabled.lock().unwrap(),
        "activeProfile": snap.name,
        "profiles": state.store.list_profiles(),
        "proxies": proxies_json,
        "defaultProxyId": snap.default_proxy_id,
        "rules": snap.rules,
        "dnsEnabled": snap.dns_enabled,
        "trafficLogging": snap.traffic_logging,
        "autoClearLogs": snap.auto_clear_logs,
        "logFilters": snap.log_filters,
    })
}

fn sync_active_to_engine(state: &AppState) {
    let snap = state.active.lock().unwrap().clone();
    let enabled = *state.engine_enabled.lock().unwrap();
    state.engine.set_dns(snap.dns_enabled);
    state.engine.set_traffic_logging(snap.traffic_logging);
    state.engine.sync_proxies(&snap.proxies, snap.default_proxy_id.as_deref());
    state.engine.sync_rules(&snap.rules, snap.default_proxy_id.as_deref());
    state.engine.set_enabled(enabled);
}

#[tauri::command]
fn pb_get_initial_state(state: State<'_, Arc<AppState>>) -> serde_json::Value {
    let mut base = profile_state_json(&state);
    let settings = state.settings.lock().unwrap().clone();
    let conns = state.connections.lock().unwrap().clone();
    let logs = state.activity_logs.lock().unwrap().clone();
    if let Some(obj) = base.as_object_mut() {
        obj.insert("version".into(), serde_json::json!(env!("CARGO_PKG_VERSION")));
        obj.insert("platform".into(), serde_json::json!(state.engine.platform_name()));
        obj.insert("exitIpCheckEnabled".into(), serde_json::json!(settings.exit_ip_check_enabled));
        obj.insert("exitIpEndpoint".into(), serde_json::json!(settings.exit_ip_endpoint));
        obj.insert("runAtStartup".into(), serde_json::json!(settings.run_at_startup));
        obj.insert("closeToTray".into(), serde_json::json!(settings.close_to_tray));
        obj.insert("connections".into(), serde_json::to_value(conns).unwrap_or(serde_json::json!([])));
        obj.insert("activityLogs".into(), serde_json::to_value(logs).unwrap_or(serde_json::json!([])));
    }
    base
}

#[tauri::command]
fn pb_set_engine_enabled(enabled: bool, state: State<'_, Arc<AppState>>) -> serde_json::Value {
    *state.engine_enabled.lock().unwrap() = enabled;
    state.engine.set_enabled(enabled);
    serde_json::json!({ "engineEnabled": enabled })
}

#[tauri::command]
fn pb_update_setting(key: String, value: serde_json::Value, state: State<'_, Arc<AppState>>) -> serde_json::Value {
    let mut snap = state.active.lock().unwrap();
    let mut settings = state.settings.lock().unwrap();
    match key.as_str() {
        "dnsEnabled" => {
            let v = value.as_bool().unwrap_or(true);
            snap.dns_enabled = v;
            state.engine.set_dns(v);
            let _ = state.store.save_profile(&snap);
        }
        "trafficLogging" => {
            let v = value.as_bool().unwrap_or(true);
            snap.traffic_logging = v;
            state.engine.set_traffic_logging(v);
            let _ = state.store.save_profile(&snap);
        }
        "autoClearLogs" => {
            snap.auto_clear_logs = value.as_bool().unwrap_or(true);
            let _ = state.store.save_profile(&snap);
        }
        "exitIpCheckEnabled" => {
            settings.exit_ip_check_enabled = value.as_bool().unwrap_or(true);
            let _ = state.store.save_settings(&settings);
        }
        "exitIpEndpoint" => {
            if let Some(s) = value.as_str() {
                let clean = s.trim();
                settings.exit_ip_endpoint = if clean.is_empty() {
                    "https://api.ip.sb/geoip".to_string()
                } else {
                    clean.to_string()
                };
                let _ = state.store.save_settings(&settings);
            }
        }
        "runAtStartup" => {
            let v = value.as_bool().unwrap_or(false);
            settings.run_at_startup = v;
            state.engine.set_boot(v);
            let _ = state.store.save_settings(&settings);
        }
        "closeToTray" => {
            settings.close_to_tray = value.as_bool().unwrap_or(true);
            let _ = state.store.save_settings(&settings);
        }
        _ => {}
    }
    serde_json::json!({ "ok": true })
}

#[tauri::command]
fn pb_switch_profile(name: String, state: State<'_, Arc<AppState>>) -> serde_json::Value {
    let profiles = state.store.list_profiles();
    if !profiles.iter().any(|p| p == &name) {
        return serde_json::Value::Null;
    }
    let snap = state.store.load_profile(&name);
    *state.active.lock().unwrap() = snap;
    {
        let mut settings = state.settings.lock().unwrap();
        settings.active_profile = name;
        let _ = state.store.save_settings(&settings);
    }
    sync_active_to_engine(&state);
    profile_state_json(&state)
}

#[tauri::command]
fn pb_create_profile(
    name: String,
    #[allow(non_snake_case)] duplicateFrom: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> serde_json::Value {
    let Some(snap) = state.store.create_profile(&name, duplicateFrom.as_deref()) else {
        return serde_json::Value::Null;
    };
    let created_name = snap.name.clone();
    *state.active.lock().unwrap() = snap;
    {
        let mut settings = state.settings.lock().unwrap();
        settings.active_profile = created_name;
        let _ = state.store.save_settings(&settings);
    }
    sync_active_to_engine(&state);
    profile_state_json(&state)
}

#[tauri::command]
fn pb_rename_profile(
    #[allow(non_snake_case)] oldName: String,
    #[allow(non_snake_case)] newName: String,
    state: State<'_, Arc<AppState>>,
) -> serde_json::Value {
    let Some(profiles) = state.store.rename_profile(&oldName, &newName) else {
        return serde_json::Value::Null;
    };
    let mut snap = state.active.lock().unwrap();
    if snap.name == oldName {
        snap.name = newName.trim().to_string();
        let mut settings = state.settings.lock().unwrap();
        settings.active_profile = snap.name.clone();
        let _ = state.store.save_settings(&settings);
    }
    serde_json::json!({ "activeProfile": snap.name, "profiles": profiles })
}

#[tauri::command]
fn pb_delete_profile(name: String, state: State<'_, Arc<AppState>>) -> serde_json::Value {
    let Some(remaining) = state.store.delete_profile(&name) else {
        return serde_json::Value::Null;
    };
    let need_switch = state.active.lock().unwrap().name == name;
    if need_switch {
        if let Some(next) = remaining.first() {
            let snap = state.store.load_profile(next);
            *state.active.lock().unwrap() = snap;
            let mut settings = state.settings.lock().unwrap();
            settings.active_profile = next.clone();
            let _ = state.store.save_settings(&settings);
            sync_active_to_engine(&state);
        }
    }
    profile_state_json(&state)
}

#[tauri::command]
fn pb_import_profile(
    #[allow(non_snake_case)] jsonString: String,
    state: State<'_, Arc<AppState>>,
) -> serde_json::Value {
    let Some(snap) = state.store.import_profile_json(&jsonString) else {
        return serde_json::Value::Null;
    };
    let imported_name = snap.name.clone();
    *state.active.lock().unwrap() = snap;
    {
        let mut settings = state.settings.lock().unwrap();
        settings.active_profile = imported_name;
        let _ = state.store.save_settings(&settings);
    }
    sync_active_to_engine(&state);
    profile_state_json(&state)
}

#[tauri::command]
fn pb_save_rules(rules: Vec<ProxyRule>, state: State<'_, Arc<AppState>>) -> serde_json::Value {
    let default_id = {
        let mut snap = state.active.lock().unwrap();
        snap.rules = rules.clone();
        let _ = state.store.save_profile(&snap);
        snap.default_proxy_id.clone()
    };
    state.engine.sync_rules(&rules, default_id.as_deref());
    serde_json::json!({ "ok": true })
}

#[tauri::command]
fn pb_save_proxies(
    proxies: Vec<ProxyConfig>,
    #[allow(non_snake_case)] defaultProxyId: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> serde_json::Value {
    let rules = {
        let mut snap = state.active.lock().unwrap();
        snap.proxies = proxies.clone();
        snap.default_proxy_id = defaultProxyId.clone();
        let _ = state.store.save_profile(&snap);
        snap.rules.clone()
    };
    state.engine.sync_proxies(&proxies, defaultProxyId.as_deref());
    state.engine.sync_rules(&rules, defaultProxyId.as_deref());
    serde_json::json!({ "ok": true })
}

#[tauri::command]
fn pb_save_log_filters(filters: Vec<LogFilter>, state: State<'_, Arc<AppState>>) -> serde_json::Value {
    let mut snap = state.active.lock().unwrap();
    snap.log_filters = filters;
    let _ = state.store.save_profile(&snap);
    serde_json::json!({ "ok": true })
}

#[tauri::command]
async fn pb_test_proxy(
    proxy: ProxyConfig,
    #[allow(non_snake_case)] targetHost: Option<String>,
    #[allow(non_snake_case)] targetPort: Option<u16>,
    #[allow(non_snake_case)] checkExitIp: Option<bool>,
    #[allow(non_snake_case)] exitIpEndpoint: Option<String>,
    state: State<'_, Arc<AppState>>,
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
fn pb_list_running_apps(state: State<'_, Arc<AppState>>) -> Vec<RunningApp> {
    state.engine.list_running_apps()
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
fn pb_clear_connections(state: State<'_, Arc<AppState>>) -> serde_json::Value {
    state.connections.lock().unwrap().clear();
    state.engine.clear_connections();
    serde_json::json!({ "ok": true })
}

#[tauri::command]
fn pb_clear_activity(state: State<'_, Arc<AppState>>) -> serde_json::Value {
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
            let mut settings = store.load_settings();
            let profiles = store.list_profiles();
            if !profiles.iter().any(|p| p == &settings.active_profile) {
                settings.active_profile = profiles
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "Default".to_string());
                let _ = store.save_settings(&settings);
            }
            let active = store.load_profile(&settings.active_profile);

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
                push_event(&app_for_log, "activity", &serde_json::to_value(entry).unwrap_or_default());
            });

            let engine = EngineClient::connect(on_conn, on_log);
            let connected = engine.is_connected();
            let app_state = Arc::new(AppState {
                store,
                engine,
                settings: Mutex::new(settings),
                active: Mutex::new(active),
                engine_enabled: Mutex::new(connected),
                connections,
                activity_logs,
                health_cache: Mutex::new(HashMap::new()),
            });
            sync_active_to_engine(&app_state);
            if connected {
                let started = app_state.engine.start();
                if !started {
                    if let Ok(mut e) = app_state.engine_enabled.lock() {
                        *e = false;
                    }
                }
            }
            app.manage(app_state.clone());

            // System Tray Icon & Quick Control Menu
            let open_item = MenuItem::with_id(app, "open", "Open ProxyBridge", true, None::<&str>)?;
            let toggle_item = MenuItem::with_id(app, "toggle", "Pause / Resume Proxy", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit ProxyBridge", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &toggle_item, &sep, &quit_item])?;

            let tray_state = app_state.clone();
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
                        let next = {
                            let mut e = tray_state.engine_enabled.lock().unwrap();
                            *e = !*e;
                            *e
                        };
                        tray_state.engine.set_enabled(next);
                        push_event(app, "state_patch", &serde_json::json!({ "engineEnabled": next }));
                    }
                    "quit" => {
                        tray_state.engine.stop();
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
                if let Ok(win_icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png")) {
                    let _ = win.set_icon(win_icon);
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let close_to_tray = window
                    .app_handle()
                    .state::<Arc<AppState>>()
                    .settings
                    .lock()
                    .map(|s| s.close_to_tray)
                    .unwrap_or(false);
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    window.app_handle().state::<Arc<AppState>>().engine.stop();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            pb_get_initial_state,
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
