use crate::models::{ActivityLog, ConnectionLog, ProxyConfig, ProxyRule, RunningApp};
use std::sync::Arc;

#[cfg(windows)]
use crate::ipc_windows as platform;
#[cfg(target_os = "linux")]
use crate::ipc_linux as platform;

pub struct EngineClient {
    #[cfg(windows)]
    inner: platform::WindowsIpc,
    #[cfg(target_os = "linux")]
    inner: platform::LinuxIpc,
}

impl EngineClient {
    pub fn connect(
        on_conn: Arc<dyn Fn(ConnectionLog) + Send + Sync>,
        on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
    ) -> Self {
        #[cfg(windows)]
        {
            return Self { inner: platform::WindowsIpc::connect(on_conn, on_log) };
        }
        #[cfg(target_os = "linux")]
        {
            return Self { inner: platform::LinuxIpc::connect(on_conn, on_log) };
        }
        #[cfg(not(any(windows, target_os = "linux")))]
        {
            let _ = (on_conn, on_log);
            Self {}
        }
    }

    pub fn platform_name(&self) -> &'static str {
        #[cfg(windows)] { "Windows" }
        #[cfg(target_os = "linux")] { "Linux" }
        #[cfg(not(any(windows, target_os = "linux")))] { "Desktop" }
    }

    pub fn is_connected(&self) -> bool {
        #[cfg(windows)]
        { return self.inner.is_connected(); }
        #[cfg(not(windows))]
        { true }
    }

    pub fn start(&self) -> bool {
        #[cfg(windows)]
        { return self.inner.start(); }
        #[cfg(not(windows))]
        { true }
    }

    pub fn set_enabled(&self, enabled: bool) {
        #[cfg(any(windows, target_os = "linux"))]
        self.inner.set_enabled(enabled);
        #[cfg(not(any(windows, target_os = "linux")))]
        let _ = enabled;
    }

    pub fn set_dns(&self, enabled: bool) {
        #[cfg(target_os = "linux")]
        self.inner.set_dns(enabled);
        #[cfg(not(target_os = "linux"))]
        let _ = enabled;
    }

    pub fn set_traffic_logging(&self, enabled: bool) {
        #[cfg(any(windows, target_os = "linux"))]
        self.inner.set_traffic_logging(enabled);
        #[cfg(not(any(windows, target_os = "linux")))]
        let _ = enabled;
    }

    pub fn set_boot(&self, enabled: bool) {
        #[cfg(target_os = "linux")]
        self.inner.set_boot(enabled);
        #[cfg(not(target_os = "linux"))]
        let _ = enabled;
    }

    pub fn clear_connections(&self) {
        #[cfg(windows)]
        self.inner.clear_connections();
    }

    pub fn sync_proxies(&self, proxies: &[ProxyConfig], default_proxy_id: Option<&str>) {
        #[cfg(windows)]
        {
            let _ = default_proxy_id;
            self.inner.sync_proxies(proxies);
        }
        #[cfg(target_os = "linux")]
        self.inner.sync_proxies(proxies, default_proxy_id);
        #[cfg(not(any(windows, target_os = "linux")))]
        let _ = (proxies, default_proxy_id);
    }

    pub fn sync_rules(&self, rules: &[ProxyRule], default_proxy_id: Option<&str>) {
        #[cfg(windows)]
        self.inner.sync_rules(rules, default_proxy_id);
        #[cfg(target_os = "linux")]
        {
            let _ = default_proxy_id;
            self.inner.sync_rules(rules);
        }
        #[cfg(not(any(windows, target_os = "linux")))]
        let _ = (rules, default_proxy_id);
    }

    pub fn list_running_apps(&self) -> Vec<RunningApp> {
        #[cfg(windows)]
        { platform::list_running_apps_windows() }
        #[cfg(target_os = "linux")]
        { platform::list_running_apps_linux() }
        #[cfg(not(any(windows, target_os = "linux")))]
        { Vec::new() }
    }

    pub fn stop(&self) {
        #[cfg(any(windows, target_os = "linux"))]
        self.inner.stop();
    }
}
