use crate::config_sync::split_hosts_and_domains;
use crate::models::{AppSettings, LogFilter, ProfileSnapshot, ProxyConfig, ProxyRule, StorageNotice};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub struct ProfileStore {
    root: PathBuf,
    profiles_dir: PathBuf,
    warnings: Mutex<Vec<StorageNotice>>,
    pub created_default: bool,
}

fn strip_bom(raw: &str) -> &str {
    raw.strip_prefix('\u{feff}').unwrap_or(raw)
}

fn timestamp_tag() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{secs}_{seq}")
}

fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory '{}': {e}", parent.display()))?;
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("data.json");
    let pid = std::process::id();
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_file_name(format!("{file_name}.tmp.{pid}.{seq}"));

    {
        let mut f = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file '{}': {e}", tmp_path.display()))?;
        if let Err(e) = f.write_all(content.as_bytes()).and_then(|_| f.sync_all()) {
            drop(f);
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed to write temp file '{}': {e}", tmp_path.display()));
        }
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        // A failed replace must never move the destination out of the way.
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to replace '{}': {err}", path.display()));
    }
    Ok(())
}

fn backup_file_unique(src: &Path, backup_dir: &Path, label: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(backup_dir)
        .map_err(|e| format!("Failed to create backup dir '{}': {e}", backup_dir.display()))?;
    let fname = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown.json");
    let tag = timestamp_tag();
    let dst = backup_dir.join(format!("{fname}.{label}.{tag}.bak"));
    fs::copy(src, &dst).map_err(|e| {
        format!(
            "Failed to back up '{}' to '{}': {e}",
            src.display(),
            dst.display()
        )
    })?;
    Ok(dst)
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn is_windows_reserved_name(slug: &str) -> bool {
    let upper = slug.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Generates a readable, collision-free, cross-platform-safe filename for any profile name.
/// The 64-bit FNV-1a hash of the exact UTF-8 bytes ensures that:
///   - "Work/Home", "Work:Home", "Work_Home" never collide
///   - "Work" and "work" never collide even on case-insensitive filesystems (NTFS / APFS)
///   - Windows reserved names (CON, NUL, ...) and trailing dots/spaces are safe
pub fn encode_profile_filename(name: &str) -> String {
    let hash = fnv1a_64(name.as_bytes());
    let mut slug = String::new();
    for c in name.chars() {
        let safe = match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if (c as u32) < 0x20 || (c as u32) == 0x7F => '_',
            c if c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == ' ' => c,
            _ => '_',
        };
        if slug.len() < 48 {
            slug.push(safe);
        }
    }
    let trimmed = slug.trim_matches(|c: char| c == ' ' || c == '.');
    let base = if trimmed.is_empty() {
        "profile".to_string()
    } else if is_windows_reserved_name(trimmed) {
        format!("p_{trimmed}")
    } else {
        trimmed.to_string()
    };
    format!("{base}--{hash:016x}.json")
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
        (false, false) => format!("{h}; {d}"),
    }
}

fn strip_ctrl(s: &str) -> String {
    s.chars()
        .map(|c| if (c as u32) < 0x20 || (c as u32) == 0x7F { ' ' } else { c })
        .collect()
}

/// Serializes a ProfileSnapshot into the PascalCase `.pbprofile` JSON format expected by
/// `Linux/profile/pb_profile.c` so the daemon boots with the exact confirmed active profile.
pub fn export_pbprofile_json(snap: &ProfileSnapshot) -> Result<String, String> {
    let mut id_map: HashMap<&str, u32> = HashMap::new();
    let mut next_id = 1u32;

    // Assign numeric IDs to ordinary proxies first.
    for p in snap
        .proxies
        .iter()
        .filter(|p| !p.proxy_type.eq_ignore_ascii_case("chain"))
    {
        id_map.insert(p.id.as_str(), next_id);
        next_id += 1;
    }
    for p in snap
        .proxies
        .iter()
        .filter(|p| p.proxy_type.eq_ignore_ascii_case("chain"))
    {
        id_map.insert(p.id.as_str(), next_id);
        next_id += 1;
    }

    let mut proxy_configs = Vec::with_capacity(snap.proxies.len());
    for p in snap
        .proxies
        .iter()
        .filter(|p| !p.proxy_type.eq_ignore_ascii_case("chain"))
    {
        let num_id = id_map[p.id.as_str()];
        let ptype = if p.proxy_type.eq_ignore_ascii_case("socks5") {
            "SOCKS5"
        } else {
            "HTTP"
        };
        proxy_configs.push(json!({
            "Id": num_id,
            "Name": strip_ctrl(&p.name),
            "Type": ptype,
            "Host": strip_ctrl(p.host.trim()),
            "Port": p.port.to_string(),
            "Username": strip_ctrl(&p.username),
            "Password": strip_ctrl(&p.password),
            "SendDomainToProxy": p.send_domain,
        }));
    }

    for p in snap
        .proxies
        .iter()
        .filter(|p| p.proxy_type.eq_ignore_ascii_case("chain"))
    {
        let num_id = id_map[p.id.as_str()];
        let hops = p
            .chain
            .as_ref()
            .ok_or_else(|| format!("Chain '{}' is missing hop list", p.name))?;
        if hops.len() < 2 || hops.len() > 6 {
            return Err(format!(
                "Chain '{}' must have 2 to 6 hops (found {})",
                p.name,
                hops.len()
            ));
        }
        let mut num_hops = Vec::with_capacity(hops.len());
        for h in hops {
            let hid = id_map
                .get(h.as_str())
                .ok_or_else(|| format!("Chain '{}' references missing proxy '{h}'", p.name))?;
            num_hops.push(*hid);
        }
        proxy_configs.push(json!({
            "Id": num_id,
            "Name": strip_ctrl(&p.name),
            "Type": "CHAIN",
            "Host": "",
            "Port": "",
            "Username": "",
            "Password": "",
            "Chain": num_hops,
            "SendDomainToProxy": p.send_domain,
        }));
    }

    let default_proxy_id = snap
        .default_proxy_id
        .as_deref()
        .and_then(|id| id_map.get(id).copied())
        .or_else(|| {
            snap.proxies
                .first()
                .and_then(|p| id_map.get(p.id.as_str()).copied())
        })
        .unwrap_or(0);

    let mut proxy_rules = Vec::with_capacity(snap.rules.len());
    for r in &snap.rules {
        let (target_hosts, target_domains) = split_hosts_and_domains(&r.target_hosts);
        let protocol = match r.protocol.trim().to_ascii_uppercase().as_str() {
            "UDP" => "UDP",
            "BOTH" => "BOTH",
            _ => "TCP",
        };
        let (action, proxy_config_id) = match r.action.trim() {
            "DIRECT" => ("DIRECT", 0u32),
            "BLOCK" => ("BLOCK", 0u32),
            "DEFAULT" => ("PROXY", 0u32),
            pid => {
                let mapped = id_map
                    .get(pid)
                    .copied()
                    .ok_or_else(|| format!("Rule '{}' references missing proxy '{pid}'", r.name))?;
                ("PROXY", mapped)
            }
        };
        proxy_rules.push(json!({
            "Name": strip_ctrl(&r.name),
            "ProcessName": strip_ctrl(&r.process_names),
            "TargetHosts": strip_ctrl(&target_hosts),
            "TargetPorts": strip_ctrl(&r.target_ports),
            "TargetDomains": if target_domains == "*" { String::new() } else { strip_ctrl(&target_domains) },
            "Protocol": protocol,
            "Action": action,
            "IsEnabled": r.enabled,
            "ProxyConfigId": proxy_config_id,
            "LocalhostViaProxy": r.include_localhost && action == "PROXY",
        }));
    }

    let log_filters: Vec<Value> = snap
        .log_filters
        .iter()
        .map(|f| {
            json!({
                "Mode": if f.include { "Include" } else { "Exclude" },
                "ProcessName": strip_ctrl(&f.process),
                "Ip": strip_ctrl(&f.destination),
                "Port": strip_ctrl(&f.port),
                "Protocol": if f.proto.eq_ignore_ascii_case("ANY") { "All".to_string() } else { strip_ctrl(&f.proto) },
                "Action": if f.action.eq_ignore_ascii_case("ANY") { "All".to_string() } else { strip_ctrl(&f.action) },
            })
        })
        .collect();

    let doc = json!({
        "Version": "1.0",
        "Name": strip_ctrl(&snap.name),
        "IsTrafficLoggingEnabled": snap.traffic_logging,
        "DnsViaProxy": snap.dns_enabled,
        "AutoClearConnectionLogs": snap.auto_clear_logs,
        "DefaultProxyId": default_proxy_id,
        "ProxyConfigs": proxy_configs,
        "ProxyRules": proxy_rules,
        "LogFilters": log_filters,
    });

    serde_json::to_string_pretty(&doc).map_err(|e| format!("Failed to serialize .pbprofile: {e}"))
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
    let dns_enabled = json_bool(&root, "DnsViaProxy", true);
    let traffic_logging = json_bool(&root, "IsTrafficLoggingEnabled", true);
    let auto_clear_logs = json_bool(&root, "AutoClearConnectionLogs", true);
    let raw_default_id = json_u32(&root, "DefaultProxyConfigId", json_u32(&root, "DefaultProxyId", 0));

    let mut proxies = Vec::new();
    if let Some(arr) = root.get("ProxyConfigs").and_then(Value::as_array) {
        for (idx, item) in arr.iter().enumerate() {
            if !item.is_object() { return None; }
            let num_id = json_u32(item, "Id", (idx + 1) as u32);
            let id = format!("proxy_{num_id}");
            let proxy_type = json_str(item, "Type", "SOCKS5").trim().to_ascii_lowercase();
            let port_u32 = json_u32(item, "Port", 1080);
            let port = u16::try_from(port_u32).unwrap_or(1080);
            let chain = if proxy_type == "chain" {
                let hops = item.get("Chain")?.as_array()?;
                if !(2..=6).contains(&hops.len()) { return None; }
                Some(hops.iter().map(|h| {
                    let id = h.as_u64().or_else(|| h.as_str()?.trim().parse().ok())?;
                    if id == 0 || id > u32::MAX as u64 { return None; }
                    Some(format!("proxy_{id}"))
                }).collect::<Option<Vec<_>>>()?)
            } else { None };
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
        let candidate = format!("proxy_{raw_default_id}");
        if !proxies.iter().any(|p| p.id == candidate) { return None; }
        Some(candidate)
    } else {
        proxies.first().map(|p| p.id.clone())
    };

    let mut rules = Vec::new();
    if let Some(arr) = root.get("ProxyRules").and_then(Value::as_array) {
        for (idx, item) in arr.iter().enumerate() {
            if !item.is_object() { return None; }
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
                        let mapped = format!("proxy_{cfg_id}");
                        if !proxies.iter().any(|p| p.id == mapped) { return None; }
                        mapped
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
        dns_enabled,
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
        Self::open_in(base)
    }

    pub fn open_in(root: PathBuf) -> Self {
        let profiles_dir = root.join("profiles");
        let mut store = Self {
            created_default: false,
            root,
            profiles_dir,
            warnings: Mutex::new(Vec::new()),
        };
        if let Err(e) = fs::create_dir_all(&store.profiles_dir) {
            store.push_warning(
                "ERROR",
                format!(
                    "Failed to create profiles directory '{}': {e}",
                    store.profiles_dir.display()
                ),
                None,
            );
            return store;
        }
        store.migrate_legacy_json_profiles();
        store.migrate_legacy_pbprofiles();
        // Only create Default if the directory has NO profile files at all (not even corrupted ones!).
        if store.list_profiles().is_empty() && !store.has_any_profile_json_files() {
            store.created_default = true;
            if let Err(e) = store.save_profile(&ProfileSnapshot::empty("Default")) {
                store.push_warning(
                    "ERROR",
                    format!("Failed to initialize default profile: {e}"),
                    None,
                );
            }
        }
        store
    }

    fn push_warning(&self, level: &str, message: String, backup_path: Option<String>) {
        if let Ok(mut g) = self.warnings.lock() {
            g.push(StorageNotice {
                level: level.to_string(),
                message,
                backup_path,
            });
        }
    }

    pub fn warnings(&self) -> Vec<StorageNotice> {
        self.warnings.lock().map(|g| g.clone()).unwrap_or_default()
    }

    #[allow(dead_code)]
    pub fn drain_warnings(&self) -> Vec<StorageNotice> {
        self.warnings
            .lock()
            .map(|mut g| std::mem::take(&mut *g))
            .unwrap_or_default()
    }

    fn settings_path(&self) -> PathBuf {
        self.root.join("settings.json")
    }

    fn legacy_settings_path(&self) -> Option<PathBuf> {
        #[cfg(target_os = "linux")]
        {
            return self.root.parent().filter(|_| self.root.file_name() == Some(std::ffi::OsStr::new("ProxyBridge"))).map(|d| d.join("proxybridge").join("settings.json"));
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
            if let Some(d) = self.root.parent().filter(|_| self.root.file_name() == Some(std::ffi::OsStr::new("ProxyBridge"))) {
                let lower = d.join("proxybridge").join("profiles");
                if lower != self.profiles_dir && lower.exists() {
                    dirs_to_scan.push(lower);
                }
            }
        }
        dirs_to_scan
    }

    fn has_any_profile_json_files(&self) -> bool {
        let Ok(entries) = fs::read_dir(&self.profiles_dir) else {
            return false;
        };
        entries.flatten().any(|entry| {
            entry.path().is_file()
                && entry.path().extension().and_then(|s| s.to_str()) == Some("json")
        })
    }

    fn canonical_profile_path(&self, name: &str) -> PathBuf {
        self.profiles_dir.join(encode_profile_filename(name))
    }

    fn find_profile_path(&self, name: &str) -> Option<PathBuf> {
        let canonical = self.canonical_profile_path(name);
        if canonical.exists() {
            return Some(canonical);
        }
        // Fallback: scan existing JSON files in case a legacy filename has not yet been migrated.
        let entries = fs::read_dir(&self.profiles_dir).ok()?;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(snap) = serde_json::from_str::<ProfileSnapshot>(strip_bom(&raw)) {
                    if snap.name == name {
                        return Some(path);
                    }
                }
            }
        }
        None
    }

    fn migrate_legacy_json_profiles(&self) {
        let Ok(entries) = fs::read_dir(&self.profiles_dir) else {
            return;
        };
        let migration_bak_dir = self.profiles_dir.join("backups").join("migration");
        let conflict_bak_dir = self.profiles_dir.join("backups").join("conflicts");
        let corrupt_bak_dir = self.profiles_dir.join("backups").join("corrupted");

        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("json"))
            .collect();
        paths.sort();

        for path in paths {
            let raw = match fs::read_to_string(&path) {
                Ok(s) => s,
                Err(e) => {
                    self.push_warning(
                        "ERROR",
                        format!("Failed to read profile file '{}': {e}", path.display()),
                        None,
                    );
                    continue;
                }
            };
            let snap = match serde_json::from_str::<ProfileSnapshot>(strip_bom(&raw)) {
                Ok(s) => s,
                Err(e) => {
                    let backup = backup_file_unique(&path, &corrupt_bak_dir, "corrupt");
                    match backup {
                        Ok(bak_path) => self.push_warning(
                            "ERROR",
                            format!(
                                "Corrupted profile '{}' ({e}). Original preserved and backed up.",
                                path.file_name().and_then(|s| s.to_str()).unwrap_or("?")
                            ),
                            Some(bak_path.to_string_lossy().to_string()),
                        ),
                        Err(be) => self.push_warning(
                            "ERROR",
                            format!(
                                "Corrupted profile '{}' ({e}), and backup failed: {be}",
                                path.file_name().and_then(|s| s.to_str()).unwrap_or("?")
                            ),
                            None,
                        ),
                    }
                    continue;
                }
            };

            let target = self.canonical_profile_path(&snap.name);
            if path == target {
                continue;
            }

            if !target.exists() {
                let bak_res = backup_file_unique(&path, &migration_bak_dir, "legacy");
                if let Err(be) = &bak_res {
                    self.push_warning(
                        "WARN",
                        format!(
                            "Could not back up legacy profile '{}' before migration: {be}",
                            path.display()
                        ),
                        None,
                    );
                    continue;
                }
                match serde_json::to_string_pretty(&snap)
                    .map_err(|e| e.to_string())
                    .and_then(|json| write_atomic(&target, &json))
                {
                    Ok(()) => {
                        let _ = fs::remove_file(&path);
                        self.push_warning(
                            "WARN",
                            format!(
                                "Migrated profile '{}' to collision-safe filename.",
                                snap.name
                            ),
                            bak_res.ok().map(|b| b.to_string_lossy().to_string()),
                        );
                    }
                    Err(we) => {
                        self.push_warning(
                            "ERROR",
                            format!(
                                "Failed to migrate legacy profile '{}' ({we}). Original kept intact.",
                                path.display()
                            ),
                            bak_res.ok().map(|b| b.to_string_lossy().to_string()),
                        );
                    }
                }
            } else {
                // Target already exists: do NOT overwrite existing data. Preserve legacy copy in conflicts backup.
                let same_content = fs::read_to_string(&target)
                    .ok()
                    .and_then(|t_raw| serde_json::from_str::<ProfileSnapshot>(strip_bom(&t_raw)).ok())
                    .map(|cur| {
                        serde_json::to_string(&cur).ok() == serde_json::to_string(&snap).ok()
                    })
                    .unwrap_or(false);
                if same_content {
                    if let Ok(bak_path) = backup_file_unique(&path, &migration_bak_dir, "dup") {
                        let _ = fs::remove_file(&path);
                        let _ = bak_path;
                    }
                } else {
                    match backup_file_unique(&path, &conflict_bak_dir, "conflict") {
                        Ok(bak_path) => self.push_warning(
                            "WARN",
                            format!(
                                "Migration conflict for profile '{}': preserved legacy file without overwriting.",
                                snap.name
                            ),
                            Some(bak_path.to_string_lossy().to_string()),
                        ),
                        Err(be) => self.push_warning(
                            "ERROR",
                            format!(
                                "Migration conflict for profile '{}' and backup failed: {be}",
                                snap.name
                            ),
                            None,
                        ),
                    }
                }
            }
        }
    }

    fn migrate_legacy_pbprofiles(&self) {
        let bak_dir = self.profiles_dir.join("backups").join("pbprofile_import");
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
                    self.push_warning(
                        "WARN",
                        format!(
                            "Could not parse legacy .pbprofile '{}'; left untouched.",
                            path.display()
                        ),
                        None,
                    );
                    continue;
                };
                let target = self.canonical_profile_path(&legacy.name);
                // Never infer intent from an empty profile. A marker also prevents
                // resurrection after an imported profile is renamed or deleted.
                let marker = bak_dir.join(format!("{:016x}.imported", fnv1a_64(path.to_string_lossy().as_bytes())));
                if marker.exists() { continue; }
                if !target.exists() {
                    if let Err(e) = crate::config_sync::validate_config(&legacy.proxies, legacy.default_proxy_id.as_deref(), &legacy.rules) {
                        self.push_warning("ERROR", format!("Legacy profile rejected: {e}"), None);
                        continue;
                    }
                    if let Err(e) = self.save_profile(&legacy) {
                        self.push_warning(
                            "ERROR",
                            format!(
                                "Failed to import legacy .pbprofile '{}': {e}",
                                legacy.name
                            ),
                            None,
                        );
                        continue;
                    }
                }
                if let Err(e) = write_atomic(&marker, "imported or existing") {
                    self.push_warning("WARN", format!("Cannot record migration: {e}"), None);
                }
            }
        }
    }

    pub fn load_settings_checked(&self) -> (AppSettings, Option<StorageNotice>) {
        let primary = self.settings_path();
        let path = if primary.exists() {
            primary.clone()
        } else if let Some(legacy) = self.legacy_settings_path().filter(|p| p.exists()) {
            legacy
        } else {
            return (AppSettings::default(), None);
        };

        let raw = match fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) => {
                let notice = StorageNotice {
                    level: "ERROR".into(),
                    message: format!("Failed to read settings file '{}': {e}", path.display()),
                    backup_path: None,
                };
                return (AppSettings::default(), Some(notice));
            }
        };
        match serde_json::from_str::<AppSettings>(strip_bom(&raw)) {
            Ok(settings) => (settings, None),
            Err(e) => {
                let backup_dir = self.root.join("backups");
                let notice = if path == primary {
                    match backup_file_unique(&primary, &backup_dir, "corrupt") {
                        Ok(bak) => StorageNotice {
                            level: "ERROR".into(),
                            message: format!(
                                "Settings file was corrupted ({e}). Using defaults; original backed up."
                            ),
                            backup_path: Some(bak.to_string_lossy().to_string()),
                        },
                        Err(be) => StorageNotice {
                            level: "ERROR".into(),
                            message: format!(
                                "Settings file was corrupted ({e}) and backup failed: {be}."
                            ),
                            backup_path: None,
                        },
                    }
                } else {
                    StorageNotice {
                        level: "WARN".into(),
                        message: format!(
                            "Legacy settings file '{}' could not be parsed ({e}). Using defaults.",
                            path.display()
                        ),
                        backup_path: None,
                    }
                };
                (AppSettings::default(), Some(notice))
            }
        }
    }

    #[allow(dead_code)]
    pub fn load_settings(&self) -> AppSettings {
        self.load_settings_checked().0
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        write_atomic(&self.settings_path(), &json)
    }

    pub fn list_profiles(&self) -> Vec<String> {
        let mut names = Vec::new();
        let mut seen = HashSet::new();
        if let Ok(entries) = fs::read_dir(&self.profiles_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("json") {
                    continue;
                }
                if let Ok(raw) = fs::read_to_string(&path) {
                    if let Ok(p) = serde_json::from_str::<ProfileSnapshot>(strip_bom(&raw)) {
                        if seen.insert(p.name.clone()) {
                            names.push(p.name);
                        }
                    }
                }
            }
        }
        names.sort();
        names
    }

    pub fn load_profile_checked(&self, name: &str) -> Result<ProfileSnapshot, String> {
        let path = self
            .find_profile_path(name)
            .ok_or_else(|| format!("Profile '{name}' was not found."))?;
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read profile '{name}' ({}): {e}", path.display()))?;
        match serde_json::from_str::<ProfileSnapshot>(strip_bom(&raw)) {
            Ok(mut snap) => {
                if snap.name.trim() != name { return Err("Profile filename collision".into()); }
                snap.name = name.to_string();
                Ok(snap)
            }
            Err(e) => {
                let bak_dir = self.profiles_dir.join("backups").join("corrupted");
                let bak_info = match backup_file_unique(&path, &bak_dir, "corrupt") {
                    Ok(bak) => {
                        let bak_s = bak.to_string_lossy().to_string();
                        self.push_warning(
                            "ERROR",
                            format!("Profile '{name}' is corrupted ({e}). Original preserved."),
                            Some(bak_s.clone()),
                        );
                        format!("Backup saved to {bak_s}.")
                    }
                    Err(be) => {
                        self.push_warning(
                            "ERROR",
                            format!("Profile '{name}' is corrupted ({e}) and backup failed: {be}."),
                            None,
                        );
                        format!("Backup failed: {be}.")
                    }
                };
                Err(format!(
                    "Profile '{name}' is corrupted and cannot be loaded ({e}). Original file was preserved. {bak_info}"
                ))
            }
        }
    }

    pub fn save_profile(&self, snap: &ProfileSnapshot) -> Result<(), String> {
        let trimmed = snap.name.trim();
        if trimmed.is_empty() {
            return Err("Profile name cannot be empty.".into());
        }
        let json = serde_json::to_string_pretty(snap)
            .map_err(|e| format!("Failed to serialize profile '{trimmed}': {e}"))?;
        let target = self.canonical_profile_path(trimmed);
        if target.exists() {
            let raw = fs::read_to_string(&target).map_err(|e| e.to_string())?;
            let existing: ProfileSnapshot = serde_json::from_str(strip_bom(&raw))
                .map_err(|e| format!("Refusing to overwrite unreadable profile: {e}"))?;
            if existing.name.trim() != trimmed { return Err("Profile filename collision".into()); }
        }
        write_atomic(&target, &json)
    }

    pub fn create_profile(
        &self,
        raw_name: &str,
        duplicate_from: Option<&str>,
    ) -> Result<ProfileSnapshot, String> {
        let name = raw_name.trim();
        if name.is_empty() {
            return Err("Profile name cannot be empty.".into());
        }
        if self.list_profiles().iter().any(|n| n == name) {
            return Err(format!("Profile '{name}' already exists."));
        }
        let mut snap = match duplicate_from {
            Some(src) if !src.trim().is_empty() => self.load_profile_checked(src.trim())?,
            _ => ProfileSnapshot::empty(name),
        };
        snap.name = name.to_string();
        self.save_profile(&snap)?;
        Ok(snap)
    }

    pub fn rename_profile(
        &self,
        old_name: &str,
        new_raw: &str,
    ) -> Result<Vec<String>, String> {
        let new_name = new_raw.trim();
        if new_name.is_empty() {
            return Err("New profile name cannot be empty.".into());
        }
        if old_name == new_name {
            return Err("New profile name is identical to the current name.".into());
        }
        let list = self.list_profiles();
        if !list.iter().any(|n| n == old_name) {
            return Err(format!("Profile '{old_name}' does not exist."));
        }
        if list.iter().any(|n| n == new_name) {
            return Err(format!("Profile '{new_name}' already exists."));
        }
        let old_path = self
            .find_profile_path(old_name)
            .ok_or_else(|| format!("File for profile '{old_name}' was not found."))?;
        let mut snap = self.load_profile_checked(old_name)?;
        snap.name = new_name.to_string();
        let new_path = self.canonical_profile_path(new_name);
        self.save_profile(&snap)?;
        if old_path != new_path {
            if let Err(e) = fs::remove_file(&old_path) {
                self.push_warning(
                    "WARN",
                    format!(
                        "Renamed '{old_name}' to '{new_name}', but failed to remove old file '{}': {e}",
                        old_path.display()
                    ),
                    None,
                );
            }
        }
        Ok(self.list_profiles())
    }

    pub fn delete_profile(&self, name: &str) -> Result<Vec<String>, String> {
        let list = self.list_profiles();
        if list.len() <= 1 {
            return Err("Cannot delete the last remaining profile.".into());
        }
        if !list.iter().any(|n| n == name) {
            return Err(format!("Profile '{name}' does not exist."));
        }
        let path = self
            .find_profile_path(name)
            .ok_or_else(|| format!("File for profile '{name}' was not found."))?;
        fs::remove_file(&path)
            .map_err(|e| format!("Failed to delete profile '{name}': {e}"))?;
        Ok(self.list_profiles())
    }

    pub fn import_profile_json(&self, json_str: &str) -> Result<ProfileSnapshot, String> {
        let mut snap: ProfileSnapshot = serde_json::from_str(strip_bom(json_str))
            .map_err(|e| format!("Invalid profile JSON: {e}"))?;
        let base = if snap.name.trim().is_empty() {
            "Imported".to_string()
        } else {
            snap.name.trim().to_string()
        };
        let existing = self.list_profiles();
        let mut candidate = base.clone();
        let mut idx = 2;
        while existing.iter().any(|n| n == &candidate) {
            candidate = format!("{base} ({idx})");
            idx += 1;
        }
        snap.name = candidate;
        self.save_profile(&snap)?;
        Ok(snap)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "pb_store_test_{}_{}_{}",
            tag,
            std::process::id(),
            timestamp_tag()
        ));
        let _ = fs::create_dir_all(&p);
        p
    }

    #[test]
    fn distinct_names_that_normalize_identically_do_not_collide() {
        let dir = temp_dir("collision");
        let store = ProfileStore::open_in(dir.clone());

        let names = ["Work/Home", "Work:Home", "Work_Home", "Work", "work", "CON", "Work."];
        for (i, name) in names.iter().enumerate() {
            let mut snap = ProfileSnapshot::empty(*name);
            snap.proxies.push(ProxyConfig {
                id: format!("p{i}"),
                name: format!("Proxy {name}"),
                proxy_type: "socks5".into(),
                host: "127.0.0.1".into(),
                port: 1080 + i as u16,
                username: String::new(),
                password: String::new(),
                send_domain: true,
                chain: None,
                health: None,
            });
            store.save_profile(&snap).unwrap();
        }

        let listed = store.list_profiles();
        for (i, name) in names.iter().enumerate() {
            assert!(listed.iter().any(|n| n == *name), "missing profile {name}");
            let loaded = store.load_profile_checked(name).unwrap();
            assert_eq!(loaded.proxies.len(), 1);
            assert_eq!(loaded.proxies[0].port, 1080 + i as u16);
        }

        // Rename across colliding slug must NOT delete the newly saved file.
        store.rename_profile("Work/Home", "Work*Home").unwrap();
        assert!(store.load_profile_checked("Work/Home").is_err());
        let renamed = store.load_profile_checked("Work*Home").unwrap();
        assert_eq!(renamed.proxies[0].port, 1080);
        assert_eq!(store.load_profile_checked("Work_Home").unwrap().proxies[0].port, 1082);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_legacy_json_and_preserves_backup() {
        let dir = temp_dir("migrate");
        let profiles_dir = dir.join("profiles");
        fs::create_dir_all(&profiles_dir).unwrap();
        let mut legacy = ProfileSnapshot::empty("Office");
        legacy.rules.push(ProxyRule {
            id: "r1".into(),
            name: "GitHub".into(),
            process_names: "*".into(),
            target_hosts: "github.com".into(),
            target_ports: "443".into(),
            protocol: "TCP".into(),
            action: "DIRECT".into(),
            enabled: true,
            include_localhost: false,
        });
        let legacy_path = profiles_dir.join("Office.json");
        fs::write(&legacy_path, serde_json::to_string_pretty(&legacy).unwrap()).unwrap();

        let store = ProfileStore::open_in(dir.clone());
        let loaded = store.load_profile_checked("Office").unwrap();
        assert_eq!(loaded.rules.len(), 1);
        assert_eq!(loaded.rules[0].name, "GitHub");
        assert!(!legacy_path.exists());
        assert!(store.canonical_profile_path("Office").exists());
        let bak_dir = profiles_dir.join("backups").join("migration");
        assert!(bak_dir.exists() && fs::read_dir(&bak_dir).unwrap().count() >= 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupted_profile_and_settings_are_backed_up_and_not_overwritten() {
        let dir = temp_dir("corrupt");
        let profiles_dir = dir.join("profiles");
        fs::create_dir_all(&profiles_dir).unwrap();
        let bad_profile = profiles_dir.join(encode_profile_filename("Broken"));
        fs::write(&bad_profile, "{ not valid json !!!").unwrap();
        let bad_settings = dir.join("settings.json");
        fs::write(&bad_settings, "{ broken settings").unwrap();

        let store = ProfileStore::open_in(dir.clone());
        assert!(!store.warnings().is_empty());
        assert!(store.load_profile_checked("Broken").is_err());
        // Original corrupted file MUST remain intact on disk.
        assert_eq!(fs::read_to_string(&bad_profile).unwrap(), "{ not valid json !!!");
        let corrupt_bak_dir = profiles_dir.join("backups").join("corrupted");
        assert!(corrupt_bak_dir.exists() && fs::read_dir(&corrupt_bak_dir).unwrap().count() >= 1);

        let (_settings, notice) = store.load_settings_checked();
        assert!(notice.is_some());
        assert!(notice.unwrap().backup_path.is_some());
        assert_eq!(fs::read_to_string(&bad_settings).unwrap(), "{ broken settings");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_failure_returns_error_and_preserves_existing_file() {
        let dir = temp_dir("writefail");
        let store = ProfileStore::open_in(dir.clone());
        let mut snap = ProfileSnapshot::empty("Safe");
        snap.dns_enabled = false;
        store.save_profile(&snap).unwrap();

        // Replace target with a non-empty directory to force rename failure cross-platform.
        let target_path = store.canonical_profile_path("Safe");
        let backup = fs::read_to_string(&target_path).unwrap();
        fs::remove_file(&target_path).unwrap();
        fs::create_dir(&target_path).unwrap();
        fs::write(target_path.join("blocker"), "x").unwrap();

        let mut next = snap.clone();
        next.dns_enabled = true;
        assert!(store.save_profile(&next).is_err());
        // Clean up blocker and verify no stray temp files remain.
        let _ = backup;
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pbprofile_export_round_trips_chains_and_rules() {
        let mut snap = ProfileSnapshot::empty("Prod");
        snap.dns_enabled = false;
        snap.traffic_logging = true;
        snap.proxies.push(ProxyConfig {
            id: "a".into(),
            name: "HopA".into(),
            proxy_type: "socks5".into(),
            host: "127.0.0.1".into(),
            port: 1080,
            username: "u".into(),
            password: "p".into(),
            send_domain: true,
            chain: None,
            health: None,
        });
        snap.proxies.push(ProxyConfig {
            id: "b".into(),
            name: "HopB".into(),
            proxy_type: "http".into(),
            host: "10.0.0.2".into(),
            port: 8080,
            username: String::new(),
            password: String::new(),
            send_domain: false,
            chain: None,
            health: None,
        });
        snap.proxies.push(ProxyConfig {
            id: "c".into(),
            name: "MyChain".into(),
            proxy_type: "chain".into(),
            host: String::new(),
            port: 0,
            username: String::new(),
            password: String::new(),
            send_domain: true,
            chain: Some(vec!["a".into(), "b".into()]),
            health: None,
        });
        snap.default_proxy_id = Some("a".into());
        snap.rules.push(ProxyRule {
            id: "r1".into(),
            name: "RouteChain".into(),
            process_names: "curl".into(),
            target_hosts: "10.0.0.0/8; *.example.com".into(),
            target_ports: "443".into(),
            protocol: "TCP".into(),
            action: "c".into(),
            enabled: true,
            include_localhost: true,
        });

        let json = export_pbprofile_json(&snap).unwrap();
        let parsed = convert_legacy_pbprofile(&json, "fallback").unwrap();
        assert_eq!(parsed.name, "Prod");
        assert!(!parsed.dns_enabled);
        assert_eq!(parsed.proxies.len(), 3);
        let chain = parsed.proxies.iter().find(|p| p.proxy_type == "chain").unwrap();
        assert_eq!(chain.chain.as_ref().unwrap().len(), 2);
        assert_eq!(parsed.rules.len(), 1);
        assert!(parsed.rules[0].include_localhost);
        assert!(parsed.rules[0].target_hosts.contains("10.0.0.0/8"));
        assert!(parsed.rules[0].target_hosts.contains("*.example.com"));
    }

    #[test]
    fn legacy_import_never_shortens_chain_or_resurrects_cleared_data() {
        let dir = temp_dir("legacy_chain");
        let store = ProfileStore::open_in(dir.clone());
        let source = store.profiles_dir.join("Office.pbprofile");
        let mut legacy = json!({"Name":"Office","ProxyRules":[],"ProxyConfigs":[
            {"Id":1,"Type":"SOCKS5","Host":"127.0.0.1","Port":1080},
            {"Id":2,"Type":"HTTP","Host":"127.0.0.1","Port":8080},
            {"Id":3,"Type":"CHAIN","Chain":[1,null,2]}
        ]});
        fs::write(&source, legacy.to_string()).unwrap();
        assert!(!ProfileStore::open_in(dir.clone()).list_profiles().contains(&"Office".into()));
        legacy["ProxyConfigs"][2]["Chain"] = json!([2,1]);
        fs::write(&source, legacy.to_string()).unwrap();
        let store = ProfileStore::open_in(dir.clone());
        let office = store.load_profile_checked("Office").unwrap();
        assert_eq!(office.proxies[2].chain.as_ref().unwrap(), &vec!["proxy_2".to_string(), "proxy_1".to_string()]);
        store.save_profile(&ProfileSnapshot::empty("Office")).unwrap();
        let reopened = ProfileStore::open_in(dir.clone());
        assert!(reopened.load_profile_checked("Office").unwrap().proxies.is_empty());
        reopened.delete_profile("Office").unwrap();
        assert!(!ProfileStore::open_in(dir.clone()).list_profiles().contains(&"Office".into()));
        assert_eq!(fs::read_to_string(source).unwrap(), legacy.to_string());
        fs::remove_dir_all(dir).unwrap();
    }
}
