use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

fn default_exit_endpoint() -> String {
    "https://api.ip.sb/geoip".to_string()
}

fn default_star() -> String {
    "*".to_string()
}

fn default_proto() -> String {
    "TCP".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "type")]
    pub proxy_type: String, // "socks5" | "http" | "chain"
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default = "default_true")]
    pub send_domain: bool,
    #[serde(default)]
    pub chain: Option<Vec<String>>,
    #[serde(default)]
    pub health: Option<ProxyTestResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRule {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_star")]
    pub process_names: String,
    #[serde(default = "default_star")]
    pub target_hosts: String,
    #[serde(default = "default_star")]
    pub target_ports: String,
    #[serde(default = "default_proto")]
    pub protocol: String, // "TCP" | "UDP" | "BOTH"
    #[serde(default = "default_direct")]
    pub action: String, // "DIRECT" | "BLOCK" | "DEFAULT" | proxy id
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub include_localhost: bool,
}

fn default_direct() -> String {
    "DIRECT".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogFilter {
    pub id: String,
    #[serde(default)]
    pub include: bool,
    #[serde(default = "default_star")]
    pub process: String,
    #[serde(default = "default_star")]
    pub destination: String,
    #[serde(default = "default_star")]
    pub port: String,
    #[serde(default = "default_any")]
    pub proto: String,
    #[serde(default = "default_any")]
    pub action: String,
}

fn default_any() -> String {
    "ANY".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionLog {
    pub id: u64,
    pub timestamp: String,
    pub protocol: String,
    pub process: String,
    pub destination: String,
    pub port: String,
    pub route_kind: String, // "proxy" | "direct" | "block"
    pub route_label: String,
    pub matched_rule_id: Option<String>,
    pub matched_rule_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityLog {
    pub id: u64,
    pub timestamp: String,
    pub level: String, // "INFO" | "WARN" | "ERROR"
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSnapshot {
    pub name: String,
    #[serde(default)]
    pub proxies: Vec<ProxyConfig>,
    #[serde(default)]
    pub default_proxy_id: Option<String>,
    #[serde(default)]
    pub rules: Vec<ProxyRule>,
    #[serde(default = "default_true")]
    pub dns_enabled: bool,
    #[serde(default = "default_true")]
    pub traffic_logging: bool,
    #[serde(default = "default_true")]
    pub auto_clear_logs: bool,
    #[serde(default)]
    pub log_filters: Vec<LogFilter>,
}

impl ProfileSnapshot {
    pub fn empty(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            proxies: Vec::new(),
            default_proxy_id: None,
            rules: Vec::new(),
            dns_enabled: true,
            traffic_logging: true,
            auto_clear_logs: true,
            log_filters: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_profile_name", alias = "ActiveProfileName")]
    pub active_profile: String,
    #[serde(default = "default_true")]
    pub exit_ip_check_enabled: bool,
    #[serde(default = "default_exit_endpoint")]
    pub exit_ip_endpoint: String,
    #[serde(default, alias = "StartWithWindows")]
    pub run_at_startup: bool,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
}

fn default_profile_name() -> String {
    "Default".to_string()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            active_profile: default_profile_name(),
            exit_ip_check_enabled: true,
            exit_ip_endpoint: default_exit_endpoint(),
            run_at_startup: false,
            close_to_tray: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningApp {
    pub name: String,
    pub process: String,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedApp {
    pub name: String,
    pub process: String,
    pub patterns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestStep {
    pub key: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub status: String, // "ok" | "warn" | "error"
    pub latency_ms: Option<u32>,
    pub udp_supported: bool,
    pub exit_ip: Option<String>,
    pub exit_region: Option<String>,
    pub checked_at: String,
    pub steps: Vec<ProxyTestStep>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineStatus {
    Disconnected,
    Starting,
    Running,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStateInfo {
    pub status: EngineStatus,
    pub connected: bool,
    pub engine_enabled: bool,
    pub error: Option<String>,
}

impl EngineStateInfo {
    pub fn disconnected(error: impl Into<String>) -> Self {
        Self {
            status: EngineStatus::Disconnected,
            connected: false,
            engine_enabled: false,
            error: Some(error.into()),
        }
    }

    pub fn starting() -> Self {
        Self {
            status: EngineStatus::Starting,
            connected: true,
            engine_enabled: false,
            error: None,
        }
    }

    pub fn running() -> Self {
        Self {
            status: EngineStatus::Running,
            connected: true,
            engine_enabled: true,
            error: None,
        }
    }

    pub fn stopped(connected: bool, error: Option<String>) -> Self {
        Self {
            status: EngineStatus::Stopped,
            connected,
            engine_enabled: false,
            error,
        }
    }

    pub fn failed(connected: bool, error: impl Into<String>) -> Self {
        Self {
            status: EngineStatus::Failed,
            connected,
            engine_enabled: false,
            error: Some(error.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageNotice {
    pub level: String, // "WARN" | "ERROR"
    pub message: String,
    pub backup_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub is_update_available: bool,
    pub latest_version: String,
    pub download_url: Option<String>,
    pub error: Option<String>,
}
