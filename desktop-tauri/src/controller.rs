use crate::config_sync::{validate_config, SyncPayload};
use crate::engine::EngineClient;
use crate::models::{
    ActivityLog, AppSettings, ConnectionLog, EngineStateInfo, LogFilter, ProfileSnapshot,
    ProxyConfig, ProxyRule, ProxyTestResult, RunningApp, StorageNotice,
};
use crate::profile_store::ProfileStore;
use chrono::Local;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

pub struct AppController {
    pub store: ProfileStore,
    pub engine: EngineClient,
    tx_lock: Mutex<()>,
    pub settings: Mutex<AppSettings>,
    pub active: Mutex<ProfileSnapshot>,
    pub engine_state: Mutex<EngineStateInfo>,
    pub storage_notices: Mutex<Vec<StorageNotice>>,
    pub connections: Arc<Mutex<Vec<ConnectionLog>>>,
    pub activity_logs: Arc<Mutex<Vec<ActivityLog>>>,
    pub health_cache: Mutex<HashMap<String, ProxyTestResult>>,
    active_profile_read_only: Mutex<bool>,
}

impl AppController {
    pub fn initialize(
        store: ProfileStore,
        engine: EngineClient,
        connections: Arc<Mutex<Vec<ConnectionLog>>>,
        activity_logs: Arc<Mutex<Vec<ActivityLog>>>,
    ) -> Self {
        let mut notices = store.drain_warnings();
        let (mut settings, settings_notice) = store.load_settings_checked();
        let mut recovery = settings_notice.is_some();
        if let Some(n) = settings_notice {
            notices.push(n);
        }

        // On Linux when connected, synchronize run_at_startup with the daemon's real StartAtBoot flag.
        let daemon_boot_state = match engine.load_daemon_boot_state() {
            Ok(state) => state,
            Err(message) => {
                recovery = true;
                notices.push(StorageNotice { level: "ERROR".into(), message, backup_path: None });
                None
            }
        };
        if let Some((ref daemon_active, daemon_boot)) = daemon_boot_state {
            if settings.run_at_startup != daemon_boot {
                settings.run_at_startup = daemon_boot;
            }
            if !daemon_active.is_empty()
                && (store.created_default || settings.active_profile != *daemon_active)
            {
                recovery = true;
                notices.push(StorageNotice {
                    level: "WARN".into(),
                    message: format!(
                        "Linux service boot profile ('{daemon_active}') differs from desktop profile ('{}'). Service unchanged. Explicitly select a valid profile to apply.",
                        settings.active_profile
                    ),
                    backup_path: None,
                });
            }
        }

        // An absent or unreadable active profile is not permission to replace a live service.
        let (active, read_only_recovery) = match store.load_profile_checked(&settings.active_profile) {
            Ok(snap) => (snap, recovery),
            Err(message) => {
                notices.push(StorageNotice { level: "ERROR".into(), message, backup_path: None });
                (ProfileSnapshot::empty(&settings.active_profile), true)
            }
        };

        let mut initial_engine_state = engine.status();
        if !read_only_recovery && engine.is_connected() {
            let payload = SyncPayload::from_snapshot(&active);
            match engine.sync_config(&payload) {
                Ok(()) => {
                    // Startup reads the boot store. Only an explicit save or switch writes it.
                    match engine.start() {
                        Ok(st) => initial_engine_state = st,
                        Err(err) => {
                            initial_engine_state = engine.status();
                            if initial_engine_state.error.is_none() {
                                initial_engine_state.error = Some(err);
                            }
                        }
                    }
                }
                Err(err) => {
                    initial_engine_state = EngineStateInfo::failed(true, err);
                }
            }
        }

        // Emit storage notices into activity logs so they are visible in Activity Logs too.
        if let Ok(mut logs) = activity_logs.lock() {
            for (idx, n) in notices.iter().enumerate() {
                logs.push(ActivityLog {
                    id: 900_000 + idx as u64,
                    timestamp: Local::now().format("%H:%M:%S").to_string(),
                    level: n.level.clone(),
                    message: match &n.backup_path {
                        Some(p) => format!("{} (backup: {p})", n.message),
                        None => n.message.clone(),
                    },
                });
            }
        }

        Self {
            store,
            engine,
            tx_lock: Mutex::new(()),
            settings: Mutex::new(settings),
            active: Mutex::new(active),
            engine_state: Mutex::new(initial_engine_state),
            storage_notices: Mutex::new(notices),
            connections,
            activity_logs,
            health_cache: Mutex::new(HashMap::new()),
            active_profile_read_only: Mutex::new(read_only_recovery),
        }
    }

    pub fn update_engine_state(&self, st: EngineStateInfo) {
        if let Ok(mut g) = self.engine_state.lock() {
            *g = st;
        }
    }

    pub fn engine_state_json(st: &EngineStateInfo) -> serde_json::Value {
        serde_json::json!({
            "engineStatus": st.status,
            "engineConnected": st.connected,
            "engineEnabled": st.engine_enabled,
            "engineError": st.error,
        })
    }

    pub fn profile_state_json(&self) -> serde_json::Value {
        let snap = self.active.lock().unwrap().clone();
        let health = self.health_cache.lock().unwrap().clone();
        let st = self.engine_state.lock().unwrap().clone();
        let notices = self.storage_notices.lock().unwrap().clone();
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
            "engineStatus": st.status,
            "engineConnected": st.connected,
            "engineEnabled": st.engine_enabled,
            "engineError": st.error,
            "activeProfile": snap.name,
            "profiles": self.store.list_profiles(),
            "proxies": proxies_json,
            "defaultProxyId": snap.default_proxy_id,
            "rules": snap.rules,
            "dnsEnabled": snap.dns_enabled,
            "trafficLogging": snap.traffic_logging,
            "autoClearLogs": snap.auto_clear_logs,
            "logFilters": snap.log_filters,
            "storageNotices": notices,
        })
    }

    pub fn initial_state_json(&self) -> serde_json::Value {
        let mut base = self.profile_state_json();
        let settings = self.settings.lock().unwrap().clone();
        let conns = self.connections.lock().unwrap().clone();
        let logs = self.activity_logs.lock().unwrap().clone();
        if let Some(obj) = base.as_object_mut() {
            obj.insert("version".into(), serde_json::json!(env!("CARGO_PKG_VERSION")));
            obj.insert("platform".into(), serde_json::json!(self.engine.platform_name()));
            obj.insert("exitIpCheckEnabled".into(), serde_json::json!(settings.exit_ip_check_enabled));
            obj.insert("exitIpEndpoint".into(), serde_json::json!(settings.exit_ip_endpoint));
            obj.insert("runAtStartup".into(), serde_json::json!(settings.run_at_startup));
            obj.insert("runAtStartupSupported".into(), serde_json::json!(self.engine.supports_boot()));
            obj.insert("closeToTray".into(), serde_json::json!(settings.close_to_tray));
            obj.insert("connections".into(), serde_json::to_value(conns).unwrap_or(serde_json::json!([])));
            obj.insert("activityLogs".into(), serde_json::to_value(logs).unwrap_or(serde_json::json!([])));
        }
        base
    }

    fn require_writable_active(&self) -> Result<(), String> {
        if *self.active_profile_read_only.lock().unwrap() {
            return Err("Recovery mode: explicitly select or create a valid profile before applying changes.".into());
        }
        Ok(())
    }

    fn commit_profile_tx(&self, prev: &ProfileSnapshot, candidate: &ProfileSnapshot) -> Result<(), String> {
        validate_config(
            &candidate.proxies,
            candidate.default_proxy_id.as_deref(),
            &candidate.rules,
        )?;
        self.require_writable_active()?;

        if !self.engine.is_connected() {
            let reason = self
                .engine_state
                .lock()
                .ok()
                .and_then(|s| s.error.clone())
                .unwrap_or_else(|| "Engine service is not connected.".into());
            return Err(format!("Cannot apply configuration: {reason}"));
        }

        let cand_payload = SyncPayload::from_snapshot(candidate);
        let prev_payload = SyncPayload::from_snapshot(prev);

        // 1. Validate & atomically apply to engine first (engine rolls itself back on failure).
        self.engine.sync_config(&cand_payload)?;

        // 2. Persist to desktop profile store atomically.
        if let Err(disk_err) = self.store.save_profile(candidate) {
            let rb = self.engine.sync_config(&prev_payload);
            return Err(match rb {
                Ok(()) => format!("Failed to save profile to disk ({disk_err}). Rolled back engine to previous valid configuration."),
                Err(rb_err) => format!("Failed to save profile to disk ({disk_err}). CRITICAL: engine rollback also failed ({rb_err})."),
            });
        }

        // 3. Mirror confirmed profile to Linux daemon store (no-op on Windows) so boot always matches.
        let run_at_startup = self.settings.lock().unwrap().run_at_startup;
        if let Err(daemon_err) = self.engine.persist_daemon_profile(candidate, run_at_startup) {
            let disk_rb = self.store.save_profile(prev);
            let eng_rb = self.engine.sync_config(&prev_payload);
            let mut details = vec![format!("Failed to sync profile to Linux service store ({daemon_err})")];
            if let Err(e) = &disk_rb {
                details.push(format!("CRITICAL: disk rollback failed ({e})"));
            }
            if let Err(e) = &eng_rb {
                details.push(format!("CRITICAL: engine rollback failed ({e})"));
            }
            if disk_rb.is_ok() && eng_rb.is_ok() {
                details.push("Rolled back to previous valid configuration.".into());
            }
            return Err(details.join(". "));
        }

        // 4. All steps succeeded — commit in-memory snapshot.
        *self.active.lock().unwrap() = candidate.clone();
        Ok(())
    }

    pub fn save_rules(&self, rules: Vec<ProxyRule>) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        let prev = self.active.lock().unwrap().clone();
        let mut candidate = prev.clone();
        candidate.rules = rules;
        self.commit_profile_tx(&prev, &candidate)?;
        Ok(self.profile_state_json())
    }

    pub fn save_proxies(
        &self,
        proxies: Vec<ProxyConfig>,
        default_proxy_id: Option<String>,
    ) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        let prev = self.active.lock().unwrap().clone();
        let mut candidate = prev.clone();
        candidate.proxies = proxies;
        candidate.default_proxy_id = default_proxy_id;
        self.commit_profile_tx(&prev, &candidate)?;
        Ok(self.profile_state_json())
    }

    pub fn save_log_filters(&self, filters: Vec<LogFilter>) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        self.require_writable_active()?;
        let mut candidate = self.active.lock().unwrap().clone();
        candidate.log_filters = filters;
        self.store.save_profile(&candidate)?;
        *self.active.lock().unwrap() = candidate;
        Ok(self.profile_state_json())
    }

    pub fn set_engine_enabled(&self, enabled: bool) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        if enabled { self.require_writable_active()?; }
        if enabled && !self.engine.is_connected() {
            let st = match self.engine.reconnect() {
                Ok(_) => {
                    let active = self.active.lock().unwrap().clone();
                    let payload = SyncPayload::from_snapshot(&active);
                    if let Err(e) = self.engine.sync_config(&payload) {
                        let failed = EngineStateInfo::failed(true, e.clone());
                        self.update_engine_state(failed);
                        return Err(e);
                    }
                    self.engine.persist_daemon_profile(&active, self.settings.lock().unwrap().run_at_startup)?;
                    self.engine.start().map_err(|e| {
                        self.update_engine_state(self.engine.status());
                        e
                    })?
                }
                Err(e) => {
                    self.update_engine_state(self.engine.status());
                    return Err(e);
                }
            };
            self.update_engine_state(st.clone());
            return Ok(Self::engine_state_json(&st));
        }

        match self.engine.set_enabled(enabled) {
            Ok(st) => {
                self.update_engine_state(st.clone());
                Ok(Self::engine_state_json(&st))
            }
            Err(e) => {
                self.update_engine_state(self.engine.status());
                Err(e)
            }
        }
    }

    pub fn refresh_engine_status(&self, reconnect: bool) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        if reconnect {
            self.require_writable_active()?;
            self.engine.reconnect().map_err(|e| {
                self.update_engine_state(self.engine.status());
                e
            })?;
            let active = self.active.lock().unwrap().clone();
            let payload = SyncPayload::from_snapshot(&active);
            if let Err(e) = self.engine.sync_config(&payload) {
                let st = EngineStateInfo::failed(self.engine.is_connected(), e.clone());
                self.update_engine_state(st);
                return Err(e);
            }
            self.engine.persist_daemon_profile(&active, self.settings.lock().unwrap().run_at_startup)?;
            let st = self.engine.start().map_err(|e| {
                self.update_engine_state(self.engine.status());
                e
            })?;
            self.update_engine_state(st);
            Ok(self.profile_state_json())
        } else {
            let st = self.engine.status();
            self.update_engine_state(st);
            Ok(self.profile_state_json())
        }
    }

    pub fn update_setting(&self, key: String, value: serde_json::Value) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        match key.as_str() {
            "dnsEnabled" => {
                let v = value.as_bool().ok_or_else(|| "dnsEnabled must be a boolean".to_string())?;
                let prev = self.active.lock().unwrap().clone();
                let mut candidate = prev.clone();
                candidate.dns_enabled = v;
                self.commit_profile_tx(&prev, &candidate)?;
            }
            "trafficLogging" => {
                let v = value.as_bool().ok_or_else(|| "trafficLogging must be a boolean".to_string())?;
                let prev = self.active.lock().unwrap().clone();
                let mut candidate = prev.clone();
                candidate.traffic_logging = v;
                self.commit_profile_tx(&prev, &candidate)?;
            }
            "autoClearLogs" => {
                let v = value.as_bool().ok_or_else(|| "autoClearLogs must be a boolean".to_string())?;
                self.require_writable_active()?;
                let mut candidate = self.active.lock().unwrap().clone();
                candidate.auto_clear_logs = v;
                self.store.save_profile(&candidate)?;
                *self.active.lock().unwrap() = candidate;
            }
            "exitIpCheckEnabled" => {
                let v = value.as_bool().ok_or_else(|| "exitIpCheckEnabled must be a boolean".to_string())?;
                let mut candidate = self.settings.lock().unwrap().clone();
                candidate.exit_ip_check_enabled = v;
                self.store.save_settings(&candidate)?;
                *self.settings.lock().unwrap() = candidate;
            }
            "exitIpEndpoint" => {
                let s = value.as_str().ok_or_else(|| "exitIpEndpoint must be a string".to_string())?;
                let clean = s.trim();
                let mut candidate = self.settings.lock().unwrap().clone();
                candidate.exit_ip_endpoint = if clean.is_empty() {
                    "https://api.ip.sb/geoip".to_string()
                } else {
                    clean.to_string()
                };
                self.store.save_settings(&candidate)?;
                *self.settings.lock().unwrap() = candidate;
            }
            "runAtStartup" => {
                let v = value.as_bool().ok_or_else(|| "runAtStartup must be a boolean".to_string())?;
                if !self.engine.supports_boot() {
                    return Err(format!(
                        "Launch at startup is not yet supported on {}.",
                        self.engine.platform_name()
                    ));
                }
                let prev_settings = self.settings.lock().unwrap().clone();
                let active_snap = self.active.lock().unwrap().clone();
                self.require_writable_active()?;
                self.engine.set_boot(v, Some(&active_snap))?;
                let mut candidate = prev_settings.clone();
                candidate.run_at_startup = v;
                if let Err(disk_err) = self.store.save_settings(&candidate) {
                    let rb = self.engine.set_boot(prev_settings.run_at_startup, Some(&active_snap));
                    return Err(match rb {
                        Ok(()) => format!("Failed to save startup setting ({disk_err}). Rolled back service setting."),
                        Err(rb_err) => format!("Failed to save startup setting ({disk_err}). CRITICAL: rollback failed ({rb_err})."),
                    });
                }
                *self.settings.lock().unwrap() = candidate;
            }
            "closeToTray" => {
                let v = value.as_bool().ok_or_else(|| "closeToTray must be a boolean".to_string())?;
                let mut candidate = self.settings.lock().unwrap().clone();
                candidate.close_to_tray = v;
                self.store.save_settings(&candidate)?;
                *self.settings.lock().unwrap() = candidate;
            }
            other => {
                return Err(format!("Unknown setting key '{other}'."));
            }
        }
        Ok(serde_json::json!({ "ok": true }))
    }

    fn apply_switched_profile(&self, next: ProfileSnapshot) -> Result<serde_json::Value, String> {
        validate_config(&next.proxies, next.default_proxy_id.as_deref(), &next.rules)?;
        let prev = self.active.lock().unwrap().clone();
        let prev_settings = self.settings.lock().unwrap().clone();

        let recovering = *self.active_profile_read_only.lock().unwrap();
        if !self.engine.is_connected() {
            return Err("Reconnect the service before switching profiles.".into());
        }
        let mut next_settings = prev_settings.clone();
        next_settings.active_profile = next.name.clone();
        self.store.save_settings(&next_settings)?;
        let mut applied = false;
        let result = self.engine.sync_config(&SyncPayload::from_snapshot(&next)).and_then(|_| {
            applied = true;
            self.engine.persist_daemon_profile(&next, prev_settings.run_at_startup)
        });
        if let Err(mut error) = result {
            if let Err(e) = self.store.save_settings(&prev_settings) {
                error.push_str(&format!(". Settings rollback failed: {e}"));
            }
            if applied {
                if recovering {
                    error.push_str(". Runtime changed but boot persistence failed. Recovery snapshot was not applied.");
                } else if let Err(e) = self.engine.sync_config(&SyncPayload::from_snapshot(&prev)) {
                    error.push_str(&format!(". Runtime rollback failed: {e}"));
                }
            }
            return Err(error);
        }

        *self.active.lock().unwrap() = next;
        *self.settings.lock().unwrap() = next_settings;
        *self.active_profile_read_only.lock().unwrap() = false;
        Ok(self.profile_state_json())
    }

    pub fn switch_profile(&self, name: String) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        let snap = self.store.load_profile_checked(&name)?;
        self.apply_switched_profile(snap)
    }

    pub fn create_profile(
        &self,
        name: String,
        duplicate_from: Option<String>,
    ) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        let snap = self.store.create_profile(&name, duplicate_from.as_deref())?;
        match self.apply_switched_profile(snap) {
            Ok(val) => Ok(val),
            Err(e) => {
                // Clean up newly created profile if switching failed? Better to preserve created profile and report error.
                Err(format!("Profile created, but switching failed: {e}"))
            }
        }
    }

    pub fn rename_profile(&self, old_name: String, new_name: String) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        if self.active.lock().unwrap().name != old_name {
            self.store.rename_profile(&old_name, &new_name)?;
            return Ok(self.profile_state_json());
        }
        self.require_writable_active()?;
        let copy = self.store.create_profile(&new_name, Some(&old_name))?;
        if let Err(e) = self.apply_switched_profile(copy) {
            return match self.store.delete_profile(new_name.trim()) {
                Ok(_) => Err(e),
                Err(cleanup) => Err(format!("{e}. Could not remove copy: {cleanup}")),
            };
        }
        self.store.delete_profile(&old_name)
            .map_err(|e| format!("Switched to renamed copy, original retained: {e}"))?;
        Ok(self.profile_state_json())
    }

    pub fn delete_profile(&self, name: String) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        let prev = self.active.lock().unwrap().clone();
        if prev.name == name {
            self.require_writable_active()?;
            let next = self.store.list_profiles().into_iter().find(|n| n != &name)
                .ok_or("Cannot delete the last profile")?;
            self.apply_switched_profile(self.store.load_profile_checked(&next)?)?;
            if let Err(e) = self.store.delete_profile(&name) {
                self.apply_switched_profile(prev).map_err(|rb| format!("{e}. Switch rollback failed: {rb}"))?;
                return Err(e);
            }
        } else {
            self.store.delete_profile(&name)?;
        }
        Ok(self.profile_state_json())
    }

    pub fn import_profile(&self, json_string: String) -> Result<serde_json::Value, String> {
        let _guard = self.tx_lock.lock().map_err(|_| "Transaction lock poisoned".to_string())?;
        let snap = self.store.import_profile_json(&json_string)?;
        self.apply_switched_profile(snap)
    }

    pub fn handle_app_quit(&self) {
        if self.require_writable_active().is_err() { return; }
        let keep_daemon_running =
            self.engine.supports_boot() && self.settings.lock().map(|s| s.run_at_startup).unwrap_or(false);
        if !keep_daemon_running {
            let _ = self.engine.stop();
        }
    }

    pub fn list_running_apps(&self) -> Vec<RunningApp> {
        self.engine.list_running_apps()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::EngineBackend;
    use crate::models::EngineStatus;
    use std::fs;
    use std::path::PathBuf;
    use std::thread;

    fn temp_dir(tag: &str) -> PathBuf {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let p = std::env::temp_dir().join(format!("pb_ctrl_test_{}_{}_{}", tag, std::process::id(), nonce));
        fs::create_dir(&p).unwrap();
        p
    }

    struct MockEngine {
        state: Mutex<EngineStateInfo>,
        supports_boot: bool,
        fail_sync: Mutex<Option<String>>,
        fail_persist: Mutex<bool>,
        last_synced: Mutex<Option<SyncPayload>>,
        daemon_profile: Mutex<Option<(String, bool)>>,
        stopped_count: Mutex<usize>,
    }

    impl MockEngine {
        fn new(supports_boot: bool) -> Arc<Self> {
            Arc::new(Self {
                state: Mutex::new(EngineStateInfo::stopped(true, None)),
                supports_boot,
                fail_sync: Mutex::new(None),
                fail_persist: Mutex::new(false),
                last_synced: Mutex::new(None),
                daemon_profile: Mutex::new(None),
                stopped_count: Mutex::new(0),
            })
        }
    }

    impl EngineBackend for MockEngine {
        fn platform_name(&self) -> &'static str { if self.supports_boot { "Linux" } else { "Windows" } }
        fn status(&self) -> EngineStateInfo { self.state.lock().unwrap().clone() }
        fn is_connected(&self) -> bool { self.state.lock().unwrap().connected }
        fn reconnect(&self) -> Result<EngineStateInfo, String> {
            let st = EngineStateInfo::stopped(true, None);
            *self.state.lock().unwrap() = st.clone();
            Ok(st)
        }
        fn start(&self) -> Result<EngineStateInfo, String> {
            let st = EngineStateInfo::running();
            *self.state.lock().unwrap() = st.clone();
            Ok(st)
        }
        fn stop(&self) -> Result<EngineStateInfo, String> {
            *self.stopped_count.lock().unwrap() += 1;
            let st = EngineStateInfo::stopped(true, None);
            *self.state.lock().unwrap() = st.clone();
            Ok(st)
        }
        fn set_enabled(&self, enabled: bool) -> Result<EngineStateInfo, String> {
            if enabled { self.start() } else { self.stop() }
        }
        fn set_dns(&self, _e: bool) -> Result<(), String> { Ok(()) }
        fn set_traffic_logging(&self, _e: bool) -> Result<(), String> { Ok(()) }
        fn supports_boot(&self) -> bool { self.supports_boot }
        fn set_boot(&self, enabled: bool, active_profile: Option<&ProfileSnapshot>) -> Result<(), String> {
            if !self.supports_boot {
                return Err("Launch at startup is not yet implemented on Windows.".into());
            }
            if let Some(p) = active_profile {
                *self.daemon_profile.lock().unwrap() = Some((p.name.clone(), enabled));
            }
            Ok(())
        }
        fn persist_daemon_profile(&self, snap: &ProfileSnapshot, start_at_boot: bool) -> Result<(), String> {
            if *self.fail_persist.lock().unwrap() { return Err("injected store failure".into()); }
            if self.supports_boot {
                *self.daemon_profile.lock().unwrap() = Some((snap.name.clone(), start_at_boot));
            }
            Ok(())
        }
        fn load_daemon_boot_state(&self) -> Result<Option<(String, bool)>, String> {
            Ok(self.daemon_profile.lock().unwrap().clone())
        }
        fn sync_config(&self, payload: &SyncPayload) -> Result<(), String> {
            if let Some(ref e) = *self.fail_sync.lock().unwrap() {
                return Err(e.clone());
            }
            *self.last_synced.lock().unwrap() = Some(payload.clone());
            Ok(())
        }
        fn clear_connections(&self) -> Result<(), String> { Ok(()) }
        fn list_running_apps(&self) -> Vec<RunningApp> { vec![] }
    }

    fn rule(id: &str, name: &str, action: &str) -> ProxyRule {
        ProxyRule {
            id: id.into(),
            name: name.into(),
            process_names: "*".into(),
            target_hosts: "example.com".into(),
            target_ports: "443".into(),
            protocol: "TCP".into(),
            action: action.into(),
            enabled: true,
            include_localhost: false,
        }
    }

    #[test]
    fn save_rules_engine_failure_preserves_previous_config() {
        let dir = temp_dir("engfail");
        let store = ProfileStore::open_in(dir.clone());
        let eng = MockEngine::new(true);
        let ctrl = AppController::initialize(
            store,
            EngineClient::from_backend(eng.clone()),
            Arc::new(Mutex::new(vec![])),
            Arc::new(Mutex::new(vec![])),
        );

        ctrl.save_rules(vec![rule("r1", "Initial", "DIRECT")]).unwrap();
        *eng.fail_sync.lock().unwrap() = Some("daemon rejected rule".into());
        let err = ctrl.save_rules(vec![rule("r2", "Broken", "BLOCK")]).unwrap_err();
        assert!(err.contains("daemon rejected rule"));
        assert_eq!(ctrl.active.lock().unwrap().rules[0].id, "r1");
        let reloaded = ctrl.store.load_profile_checked("Default").unwrap();
        assert_eq!(reloaded.rules[0].id, "r1");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn windows_startup_toggle_returns_error_and_does_not_persist_true() {
        let dir = temp_dir("winboot");
        let store = ProfileStore::open_in(dir.clone());
        let eng = MockEngine::new(false);
        let ctrl = AppController::initialize(
            store,
            EngineClient::from_backend(eng),
            Arc::new(Mutex::new(vec![])),
            Arc::new(Mutex::new(vec![])),
        );
        let err = ctrl
            .update_setting("runAtStartup".into(), serde_json::json!(true))
            .unwrap_err();
        assert!(err.contains("not yet supported"));
        assert!(!ctrl.settings.lock().unwrap().run_at_startup);
        assert!(!ctrl.store.load_settings_checked().0.run_at_startup);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn linux_boot_recovery_keeps_confirmed_profile_and_skips_stop_on_quit() {
        let dir = temp_dir("linuxboot");
        let store = ProfileStore::open_in(dir.clone());
        let eng = MockEngine::new(true);
        let ctrl = AppController::initialize(
            store,
            EngineClient::from_backend(eng.clone()),
            Arc::new(Mutex::new(vec![])),
            Arc::new(Mutex::new(vec![])),
        );
        ctrl.save_rules(vec![rule("r1", "KeepOnBoot", "BLOCK")]).unwrap();
        ctrl.update_setting("runAtStartup".into(), serde_json::json!(true)).unwrap();
        assert_eq!(*eng.daemon_profile.lock().unwrap(), Some(("Default".into(), true)));
        ctrl.handle_app_quit();
        assert_eq!(*eng.stopped_count.lock().unwrap(), 0);
        assert_eq!(ctrl.engine_state.lock().unwrap().status, EngineStatus::Running);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_saves_stay_consistent() {
        let dir = temp_dir("concurrent");
        let store = ProfileStore::open_in(dir.clone());
        let eng = MockEngine::new(true);
        let ctrl = Arc::new(AppController::initialize(
            store,
            EngineClient::from_backend(eng.clone()),
            Arc::new(Mutex::new(vec![])),
            Arc::new(Mutex::new(vec![])),
        ));
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let c = Arc::clone(&ctrl);
                thread::spawn(move || {
                    c.save_rules(vec![rule(&format!("r{i}"), &format!("Rule{i}"), "DIRECT")])
                        .unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        let mem_id = ctrl.active.lock().unwrap().rules[0].id.clone();
        let disk_id = ctrl.store.load_profile_checked("Default").unwrap().rules[0].id.clone();
        let eng_id = eng.last_synced.lock().unwrap().as_ref().unwrap().rules[0].id.clone();
        assert_eq!(mem_id, disk_id);
        assert_eq!(mem_id, eng_id);
        let _ = fs::remove_dir_all(&dir);
    }

    fn isolated(dir: &PathBuf, eng: &Arc<MockEngine>) -> AppController {
        AppController::initialize(ProfileStore::open_in(dir.clone()), EngineClient::from_backend(eng.clone()),
            Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(vec![])))
    }

    #[test]
    fn persistence_failure_restores_runtime_disk_and_restart() {
        let dir = temp_dir("persist");
        let eng = MockEngine::new(true);
        let ctrl = isolated(&dir, &eng);
        ctrl.save_rules(vec![rule("keep", "Keep", "BLOCK")]).unwrap();
        *eng.fail_persist.lock().unwrap() = true;
        let err = ctrl.save_rules(vec![rule("bad", "Bad", "DIRECT")]).unwrap_err();
        assert!(err.contains("injected store failure"));
        assert_eq!(ctrl.active.lock().unwrap().rules[0].id, "keep");
        assert_eq!(eng.last_synced.lock().unwrap().as_ref().unwrap().rules[0].id, "keep");
        assert_eq!(ctrl.store.load_profile_checked("Default").unwrap().rules[0].id, "keep");
        drop(ctrl);
        let restarted = isolated(&dir, &eng);
        assert_eq!(restarted.active.lock().unwrap().rules[0].id, "keep");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn filesystem_failure_and_failed_delete_preserve_active_data() {
        let dir = temp_dir("disk");
        let eng = MockEngine::new(true);
        let ctrl = isolated(&dir, &eng);
        ctrl.save_rules(vec![rule("keep", "Keep", "BLOCK")]).unwrap();
        ctrl.store.create_profile("Other", None).unwrap();
        // Force ENOTDIR on the actual write path, without touching real user data.
        let profiles = dir.join("profiles");
        let held = dir.join("held");
        fs::rename(&profiles, &held).unwrap();
        fs::write(&profiles, "blocked").unwrap();
        assert!(ctrl.save_rules(vec![]).unwrap_err().contains("Failed to save profile"));
        assert_eq!(eng.last_synced.lock().unwrap().as_ref().unwrap().rules[0].id, "keep");
        fs::remove_file(&profiles).unwrap();
        fs::rename(&held, &profiles).unwrap();
        *eng.fail_sync.lock().unwrap() = Some("injected switch failure".into());
        assert!(ctrl.delete_profile("Default".into()).unwrap_err().contains("injected switch failure"));
        assert_eq!(ctrl.store.load_settings_checked().0.active_profile, "Default");
        assert_eq!(ctrl.store.load_profile_checked("Default").unwrap().rules[0].id, "keep");
        assert_eq!(ctrl.active.lock().unwrap().name, "Default");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unreadable_active_never_clears_or_stops_service() {
        let dir = temp_dir("recovery");
        let eng = MockEngine::new(true);
        let _ = ProfileStore::open_in(dir.clone());
        let path = dir.join("profiles").join(crate::profile_store::encode_profile_filename("Default"));
        fs::write(&path, "{").unwrap();
        *eng.state.lock().unwrap() = EngineStateInfo::running();
        let ctrl = isolated(&dir, &eng);
        assert!(ctrl.refresh_engine_status(true).is_err());
        assert!(ctrl.save_rules(vec![]).is_err());
        ctrl.handle_app_quit();
        assert_eq!(*eng.stopped_count.lock().unwrap(), 0);
        assert!(eng.last_synced.lock().unwrap().is_none());
        assert!(eng.daemon_profile.lock().unwrap().is_none());
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
        fs::remove_dir_all(dir).unwrap();
    }
}
