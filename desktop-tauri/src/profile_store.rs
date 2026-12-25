use crate::models::{AppSettings, LogFilter, ProfileSnapshot, ProxyConfig, ProxyRule};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

pub struct ProfileStore {
    root: PathBuf,
    profiles_dir: PathBuf,
}

fn strip_bom(raw: &str) -> &str {
    raw.strip_prefix('\u{feff}').unwrap_or(raw)
}

fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("data.json");
    let tmp_path = path.with_file_name(format!("{}.tmp", file_name));
    fs::write(&tmp_path, content).map_err(|e| e.to_string())?;
    if let Err(err) = fs::rename(&tmp_path, path) {
        // On Windows, fs::rename may fail if the destination already exists.
        if path.exists() {
            let _ = fs::remove_file(path);
            fs::rename(&tmp_path, path).map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                e.to_string()
            })?;
        } else {
            let _ = fs::remove_file(&tmp_path);
            return Err(err.to_string());
        }
    }
    Ok(())
}

fn json_str<'a>(obj: &'a Value, key: &str, default: &'a str) -> &'a str {
    obj.get(key).and_then(Value::as_str).unwrap_or(default)
}

fn json_bool(obj: &Value, key: &str, default: bool) -> bool {
    obj.get(key).and_then(Value::as_bool).unwrap_or(default)
}

fn json_u32(obj: &Value, key: &str, default: u32) -> u32 {
    obj.get(key)
        .and_then(|v| {
            v.as_u64()
                .map(|n| n as u32)
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u32>().ok()))
        })
        .unwrap_or(default)
}

fn merge_hosts_and_domains(hosts: &str, domains: &str) -> String {
    let h = hosts.trim();
    let d = domains.trim();
    let h_any = h.is_empty() || h == "*";
    let d_any = d.is_empty() || d == "*";
    match (h_any, d_any) {
        (true, true) => "*".to_string(),
        (false, true) => h.to_string(),
        (true, false) => d.to_string(),
        (false, false) => format!("{}; {}", h, d),
    }
}

fn convert_legacy_pbprofile(raw: &str, fallback_name: &str) -> Option<ProfileSnapshot> {
    let root: Value = serde_json::from_str(strip_bom(raw)).ok()?;
    if !root.is_object() {
        return None;
    }

    let name = {
        let n = json_str(&root, "Name", "").trim();
        if n.is_empty() {
            fallback_name.to_string()
        } else {
            n.to_string()
        }
    };

    let old_global_localhost = json_bool(&root, "LocalhostViaProxy", false);
    let traffic_logging = json_bool(&root, "IsTrafficLoggingEnabled", true);
    let auto_clear_logs = json_bool(&root, "AutoClearConnectionLogs", true);
    let raw_default_id = json_u32(&root, "DefaultProxyConfigId", 0);

    let mut proxies = Vec::new();
    if let Some(arr) = root.get("ProxyConfigs").and_then(Value::as_array) {
        for (idx, item) in arr.iter().enumerate() {
            if !item.is_object() {
                continue;
            }
            let num_id = json_u32(item, "Id", (idx + 1) as u32);
            let id = format!("proxy_{}", num_id);
            let proxy_type = json_str(item, "Type", "SOCKS5").trim().to_ascii_lowercase();
            let port_u32 = json_u32(item, "Port", 1080);
            let port = u16::try_from(port_u32).unwrap_or(1080);
            let chain = item.get("Chain").and_then(Value::as_array).map(|hops| {
                hops.iter()
                    .filter_map(|h| {
                        h.as_u64()
                            .map(|n| format!("proxy_{}", n))
                            .or_else(|| h.as_str().map(|s| format!("proxy_{}", s.trim())))
                    })
                    .collect::<Vec<String>>()
            });
            proxies.push(ProxyConfig {
                id,
                name: json_str(item, "Name", "").to_string(),
                proxy_type,
                host: json_str(item, "Host", "").to_string(),
                port,
                username: json_str(item, "Username", "").to_string(),
                password: json_str(item, "Password", "").to_string(),
                send_domain: json_bool(item, "SendDomainToProxy", true),
                chain,
                health: None,
            });
        }
    }

    let default_proxy_id = if raw_default_id > 0 {
        let candidate = format!("proxy_{}", raw_default_id);
        if proxies.iter().any(|p| p.id == candidate) {
            Some(candidate)
        } else {
            proxies.first().map(|p| p.id.clone())
        }
    } else {
        proxies.first().map(|p| p.id.clone())
    };

    let mut rules = Vec::new();
    if let Some(arr) = root.get("ProxyRules").and_then(Value::as_array) {
        for (idx, item) in arr.iter().enumerate() {
            if !item.is_object() {
                continue;
            }
            let target_hosts = merge_hosts_and_domains(
                json_str(item, "TargetHosts", "*"),
                json_str(item, "TargetDomains", "*"),
            );
            let raw_action = json_str(item, "Action", "PROXY").trim().to_ascii_uppercase();
            let cfg_id = json_u32(item, "ProxyConfigId", 0);
            let action = match raw_action.as_str() {
                "DIRECT" => "DIRECT".to_string(),
                "BLOCK" => "BLOCK".to_string(),
                "DEFAULT" => "DEFAULT".to_string(),
                _ => {
                    if cfg_id == 0 {
                        "DEFAULT".to_string()
                    } else {
                        let mapped = format!("proxy_{}", cfg_id);
                        if default_proxy_id.as_deref() == Some(mapped.as_str()) {
                            "DEFAULT".to_string()
                        } else if proxies.iter().any(|p| p.id == mapped) {
                            mapped
                        } else {
                            "DEFAULT".to_string()
                        }
                    }
                }
            };
            let protocol = json_str(item, "Protocol", "TCP").trim().to_ascii_uppercase();
            rules.push(ProxyRule {
                id: format!("rule_legacy_{}", idx + 1),
                name: json_str(item, "Name", "ProxyBridge Rule").to_string(),
                process_names: json_str(item, "ProcessName", "*").to_string(),
                target_hosts,
                target_ports: json_str(item, "TargetPorts", "*").to_string(),
                protocol,
                action,
                enabled: json_bool(item, "IsEnabled", true),
                include_localhost: json_bool(item, "LocalhostViaProxy", old_global_localhost),
            });
        }
    }

    let mut log_filters = Vec::new();
    if let Some(arr) = root.get("LogFilters").and_then(Value::as_array) {
        for (idx, item) in arr.iter().enumerate() {
            if !item.is_object() {
                continue;
            }
            let mode = json_str(item, "Mode", "Include");
            let process = json_str(item, "ProcessName", "");
            let dest = json_str(item, "Ip", "");
            let port = json_str(item, "Port", "");
            let proto = json_str(item, "Protocol", "All");
            let action = json_str(item, "Action", "All");
            log_filters.push(LogFilter {
                id: format!("filter_legacy_{}", idx + 1),
                include: mode.eq_ignore_ascii_case("include"),
                process: if process.is_empty() { "*".to_string() } else { process.to_string() },
                destination: if dest.is_empty() { "*".to_string() } else { dest.to_string() },
                port: if port.is_empty() { "*".to_string() } else { port.to_string() },
                proto: if proto.eq_ignore_ascii_case("all") { "ANY".to_string() } else { proto.to_ascii_uppercase() },
                action: if action.eq_ignore_ascii_case("all") { "ANY".to_string() } else { action.to_ascii_uppercase() },
            });
        }
    }

    Some(ProfileSnapshot {
        name,
        proxies,
        default_proxy_id,
        rules,
        dns_enabled: true,
        traffic_logging,
        auto_clear_logs,
        log_filters,
    })
}

impl ProfileStore {
    pub fn open() -> Self {
        let base = dirs::config_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ProxyBridge");
        let profiles_dir = base.join("profiles");
        let _ = fs::create_dir_all(&profiles_dir);
        let store = Self {
            root: base,
            profiles_dir,
        };
        store.migrate_legacy_pbprofiles();
        if store.list_profiles().is_empty() {
            let _ = store.save_profile(&ProfileSnapshot::empty("Default"));
        }
        store
    }

    fn settings_path(&self) -> PathBuf {
        self.root.join("settings.json")
    }

    fn legacy_settings_path(&self) -> Option<PathBuf> {
        #[cfg(target_os = "linux")]
        {
            return dirs::config_dir().map(|d| d.join("proxybridge").join("settings.json"));
        }
        #[cfg(not(target_os = "linux"))]
        {
            None
        }
    }

    fn legacy_profiles_dirs(&self) -> Vec<PathBuf> {
        #[allow(unused_mut)]
        let mut dirs_to_scan = vec![self.profiles_dir.clone()];
        #[cfg(target_os = "linux")]
        {
            if let Some(d) = dirs::config_dir() {
                let lower = d.join("proxybridge").join("profiles");
                if lower != self.profiles_dir && lower.exists() {
                    dirs_to_scan.push(lower);
                }
            }
        }
        dirs_to_scan
    }

    fn migrate_legacy_pbprofiles(&self) {
        for dir in self.legacy_profiles_dirs() {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("pbprofile") {
                    continue;
                }
                let fallback_name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Default");
                let Ok(raw) = fs::read_to_string(&path) else {
                    continue;
                };
                let Some(legacy) = convert_legacy_pbprofile(&raw, fallback_name) else {
                    continue;
                };
                let target = self.profile_path(&legacy.name);
                let should_write = if !target.exists() {
                    true
                } else {
                    // Recover legacy data if an earlier v4.4.0 launch created an empty Default.json
                    let legacy_has_data = !legacy.proxies.is_empty() || !legacy.rules.is_empty();
                    if legacy_has_data {
                        fs::read_to_string(&target)
                            .ok()
                            .and_then(|s| serde_json::from_str::<ProfileSnapshot>(strip_bom(&s)).ok())
                            .map(|cur| cur.proxies.is_empty() && cur.rules.is_empty())
                            .unwrap_or(false)
                    } else {
                        false
                    }
                };
                if should_write {
                    let _ = self.save_profile(&legacy);
                }
            }
        }
    }

    fn sanitize_name(name: &str) -> String {
        name.chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
                _ => c,
            })
            .collect::<String>()
            .trim()
            .to_string()
    }

    fn profile_path(&self, name: &str) -> PathBuf {
        self.profiles_dir
            .join(format!("{}.json", Self::sanitize_name(name)))
    }

    pub fn load_settings(&self) -> AppSettings {
        let primary = self.settings_path();
        let path = if primary.exists() {
            primary.clone()
        } else if let Some(legacy) = self.legacy_settings_path().filter(|p| p.exists()) {
            legacy
        } else {
            return AppSettings::default();
        };

        let Ok(raw) = fs::read_to_string(&path) else {
            return AppSettings::default();
        };
        match serde_json::from_str::<AppSettings>(strip_bom(&raw)) {
            Ok(settings) => settings,
            Err(_) => {
                // Preserve corrupted or incompatible settings file instead of silently overwriting it
                if path == primary {
                    let bak = primary.with_file_name("settings.json.bak");
                    if !bak.exists() {
                        let _ = fs::copy(&primary, &bak);
                    }
                }
                AppSettings::default()
            }
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        write_atomic(&self.settings_path(), &json)
    }

    pub fn list_profiles(&self) -> Vec<String> {
        let mut names = Vec::new();
        if let Ok(entries) = fs::read_dir(&self.profiles_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) == Some("json") {
                    if let Ok(raw) = fs::read_to_string(&path) {
                        if let Ok(p) = serde_json::from_str::<ProfileSnapshot>(strip_bom(&raw)) {
                            names.push(p.name);
                            continue;
                        }
                    }
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        names.push(stem.to_string());
                    }
                }
            }
        }
        names.sort();
        names
    }

    pub fn load_profile(&self, name: &str) -> ProfileSnapshot {
        let path = self.profile_path(name);
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(mut snap) = serde_json::from_str::<ProfileSnapshot>(strip_bom(&raw)) {
                snap.name = name.to_string();
                return snap;
            }
        }
        ProfileSnapshot::empty(name)
    }

    pub fn save_profile(&self, snap: &ProfileSnapshot) -> Result<(), String> {
        let json = serde_json::to_string_pretty(snap).map_err(|e| e.to_string())?;
        write_atomic(&self.profile_path(&snap.name), &json)
    }

    pub fn create_profile(&self, raw_name: &str, duplicate_from: Option<&str>) -> Option<ProfileSnapshot> {
        let name = raw_name.trim();
        if name.is_empty() || self.list_profiles().iter().any(|n| n == name) {
            return None;
        }
        let mut snap = match duplicate_from {
            Some(src) if !src.trim().is_empty() => self.load_profile(src),
            _ => ProfileSnapshot::empty(name),
        };
        snap.name = name.to_string();
        self.save_profile(&snap).ok()?;
        Some(snap)
    }

    pub fn rename_profile(&self, old_name: &str, new_raw: &str) -> Option<Vec<String>> {
        let new_name = new_raw.trim();
        if new_name.is_empty() || old_name == new_name {
            return None;
        }
        let list = self.list_profiles();
        if !list.iter().any(|n| n == old_name) || list.iter().any(|n| n == new_name) {
            return None;
        }
        let mut snap = self.load_profile(old_name);
        snap.name = new_name.to_string();
        self.save_profile(&snap).ok()?;
        let _ = fs::remove_file(self.profile_path(old_name));
        Some(self.list_profiles())
    }

    pub fn delete_profile(&self, name: &str) -> Option<Vec<String>> {
        let list = self.list_profiles();
        if list.len() <= 1 || !list.iter().any(|n| n == name) {
            return None;
        }
        let _ = fs::remove_file(self.profile_path(name));
        Some(self.list_profiles())
    }

    pub fn import_profile_json(&self, json_str: &str) -> Option<ProfileSnapshot> {
        let mut snap: ProfileSnapshot = serde_json::from_str(strip_bom(json_str)).ok()?;
        let base = if snap.name.trim().is_empty() {
            "Imported".to_string()
        } else {
            snap.name.trim().to_string()
        };
        let existing = self.list_profiles();
        let mut candidate = base.clone();
        let mut idx = 2;
        while existing.iter().any(|n| n == &candidate) {
            candidate = format!("{} ({})", base, idx);
            idx += 1;
        }
        snap.name = candidate;
        self.save_profile(&snap).ok()?;
        Some(snap)
    }
}
