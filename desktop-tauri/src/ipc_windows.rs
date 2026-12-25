// Windows Named Pipe IPC client matching Windows/src/service/pb_proto.h (protocol v6).
use crate::models::{ActivityLog, ConnectionLog, ProxyConfig, ProxyRule, RunningApp};
use chrono::Local;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::ptr::{null, null_mut};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY,
    GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, OPEN_EXISTING, SECURITY_IDENTIFICATION,
    SECURITY_SQOS_PRESENT,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Pipes::{SetNamedPipeHandleState, PIPE_READMODE_MESSAGE};
use windows_sys::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, StartServiceW,
    SC_MANAGER_CONNECT, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_START, SERVICE_STATUS,
};

const SERVICE_NAME: &str = "ProxyBridgeSvc";
const PIPE_CTL: &str = r"\\.\pipe\ProxyBridgeCtl";
const PIPE_EVT: &str = r"\\.\pipe\ProxyBridgeEvt";
const PB_PROTO_VERSION: u32 = 6;
const PB_MSG_MAX: usize = 64 * 1024;
const PB_NULL_STR: u32 = 0xFFFF_FFFF;

const PBOP_HELLO: u32 = 1;
const PBOP_ADD_PROXY: u32 = 2;
const PBOP_DELETE_PROXY: u32 = 4;
const PBOP_ADD_RULE: u32 = 6;
const PBOP_DISABLE_RULE: u32 = 8;
const PBOP_DELETE_RULE: u32 = 9;
const PBOP_SET_TRAFFIC_LOG: u32 = 13;
const PBOP_CLEAR_CONN_LOGS: u32 = 14;
const PBOP_START: u32 = 15;
const PBOP_STOP: u32 = 16;
const PBOP_SET_ENABLED: u32 = 17;

const PBEVT_LOG: u32 = 1;
const PBEVT_CONN: u32 = 2;

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

struct PipeHandle(HANDLE);
unsafe impl Send for PipeHandle {}

impl PipeHandle {
    fn write_msg(&self, data: &[u8]) -> bool {
        let mut written = 0u32;
        let ok = unsafe { WriteFile(self.0, data.as_ptr(), data.len() as u32, &mut written, null_mut()) };
        ok != 0 && written as usize == data.len()
    }

    fn read_msg(&self, buf: &mut [u8]) -> Option<usize> {
        let mut read = 0u32;
        let ok = unsafe { ReadFile(self.0, buf.as_mut_ptr(), buf.len() as u32, &mut read, null_mut()) };
        if ok != 0 && read > 0 {
            Some(read as usize)
        } else {
            None
        }
    }
}

impl Drop for PipeHandle {
    fn drop(&mut self) {
        if self.0 != INVALID_HANDLE_VALUE && !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
        }
    }
}

fn try_start_service() {
    let svc_name = wide(SERVICE_NAME);
    unsafe {
        let scm = OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT);
        if scm.is_null() {
            return;
        }
        let svc = OpenServiceW(scm, svc_name.as_ptr(), SERVICE_START | SERVICE_QUERY_STATUS);
        if !svc.is_null() {
            StartServiceW(svc, 0, null());
            let mut st: SERVICE_STATUS = std::mem::zeroed();
            for _ in 0..50 {
                if QueryServiceStatus(svc, &mut st) == 0 || st.dwCurrentState == SERVICE_RUNNING {
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
            CloseServiceHandle(svc);
        }
        CloseServiceHandle(scm);
    }
}

fn open_pipe(name: &str, access: u32) -> Result<PipeHandle, u32> {
    let wname = wide(name);
    let mut last_err = 0u32;
    for _ in 0..20 {
        let h = unsafe {
            CreateFileW(
                wname.as_ptr(),
                access,
                0,
                null(),
                OPEN_EXISTING,
                SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                null_mut(),
            )
        };
        if h != INVALID_HANDLE_VALUE {
            let mode = PIPE_READMODE_MESSAGE;
            unsafe { SetNamedPipeHandleState(h, &mode, null(), null()) };
            return Ok(PipeHandle(h));
        }
        last_err = unsafe { GetLastError() };
        if last_err != ERROR_PIPE_BUSY {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err(last_err)
}

fn is_ip_token(token: &str) -> bool {
    let mut has_colon = false;
    let mut has_digit_or_star = false;
    for c in token.chars() {
        if c == ':' {
            has_colon = true;
        }
        let digit = c.is_ascii_digit();
        let hex = c.is_ascii_hexdigit();
        let punct = matches!(c, '.' | '-' | '/' | '*' | ':');
        if digit || c == '*' {
            has_digit_or_star = true;
        }
        if !(digit || punct || (has_colon && hex)) {
            return false;
        }
    }
    has_digit_or_star
}

/// Splits unified target_hosts string into (ip_hosts, domains) matching Windows/profile/profile.c PB_HostsSplit.
fn split_hosts_and_domains(merged: &str) -> (String, String) {
    let mut ips = Vec::new();
    let mut domains = Vec::new();
    let mut saw_any = false;

    for part in merged.split(|c| c == ';' || c == ',') {
        let tok = part.trim();
        if tok.is_empty() {
            continue;
        }
        if tok == "*" {
            saw_any = true;
            continue;
        }
        if is_ip_token(tok) {
            ips.push(tok);
        } else {
            domains.push(tok);
        }
    }

    if saw_any || (ips.is_empty() && domains.is_empty()) {
        return ("*".to_string(), "*".to_string());
    }
    let hosts_out = if ips.is_empty() { "*".to_string() } else { ips.join(";") };
    let doms_out = if domains.is_empty() { "*".to_string() } else { domains.join(";") };
    (hosts_out, doms_out)
}

struct PbWriter(Vec<u8>);
impl PbWriter {
    fn new() -> Self { Self(Vec::with_capacity(256)) }
    fn u32(&mut self, v: u32) { self.0.extend_from_slice(&v.to_le_bytes()); }
    fn str_opt(&mut self, s: Option<&str>) {
        match s {
            None => self.u32(PB_NULL_STR),
            Some(v) => {
                let b = v.as_bytes();
                self.u32(b.len() as u32);
                self.0.extend_from_slice(b);
            }
        }
    }
}

struct PbReader<'a> { buf: &'a [u8], pos: usize }
impl<'a> PbReader<'a> {
    fn new(buf: &'a [u8]) -> Self { Self { buf, pos: 0 } }
    fn u32(&mut self) -> Option<u32> {
        if self.pos + 4 > self.buf.len() { return None; }
        let b = [self.buf[self.pos], self.buf[self.pos+1], self.buf[self.pos+2], self.buf[self.pos+3]];
        self.pos += 4;
        Some(u32::from_le_bytes(b))
    }
    fn str(&mut self) -> Option<String> {
        let len = self.u32()?;
        if len == PB_NULL_STR { return Some(String::new()); }
        let n = len as usize;
        if self.pos + n > self.buf.len() { return None; }
        let s = String::from_utf8_lossy(&self.buf[self.pos..self.pos + n]).to_string();
        self.pos += n;
        Some(s)
    }
}

pub struct WindowsIpc {
    ctl: Mutex<Option<PipeHandle>>,
    proxy_ids: Mutex<Vec<u32>>,
    proxy_map: Mutex<HashMap<String, u32>>,
    rule_ids: Mutex<Vec<u32>>,
    on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
}

impl WindowsIpc {
    fn emit_log(on_log: &Arc<dyn Fn(ActivityLog) + Send + Sync>, id: u64, level: &str, message: impl Into<String>) {
        let ts = Local::now().format("%H:%M:%S").to_string();
        on_log(ActivityLog {
            id,
            timestamp: ts,
            level: level.to_string(),
            message: message.into(),
        });
    }

    pub fn connect(
        on_conn: Arc<dyn Fn(ConnectionLog) + Send + Sync>,
        on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
    ) -> Self {
        let mut ctl_res = open_pipe(PIPE_CTL, GENERIC_READ | GENERIC_WRITE);
        if ctl_res.as_ref().err().copied() == Some(ERROR_FILE_NOT_FOUND) {
            try_start_service();
            ctl_res = open_pipe(PIPE_CTL, GENERIC_READ | GENERIC_WRITE);
        }

        let ctl = match ctl_res {
            Ok(ctl_pipe) => {
                // CRITICAL: pb_service.c waits for PIPE_EVT to connect BEFORE entering ServeClient() to read PBOP_HELLO.
                match open_pipe(PIPE_EVT, GENERIC_READ) {
                    Ok(evt_pipe) => {
                        let ipc_ctl = Some(ctl_pipe);
                        let temp = Self {
                            ctl: Mutex::new(ipc_ctl),
                            proxy_ids: Mutex::new(Vec::new()),
                            proxy_map: Mutex::new(HashMap::new()),
                            rule_ids: Mutex::new(Vec::new()),
                            on_log: Arc::clone(&on_log),
                        };

                        let mut hello = PbWriter::new();
                        hello.u32(PBOP_HELLO);
                        let proto_ok = temp
                            .exchange(&hello.0)
                            .and_then(|rsp| PbReader::new(&rsp).u32())
                            .map(|v| v == PB_PROTO_VERSION)
                            .unwrap_or(false);

                        if !proto_ok {
                            Self::emit_log(&on_log, 1, "ERROR", "ProxyBridgeSvc handshake failed (protocol mismatch or pipe closed).");
                            if let Ok(mut g) = temp.ctl.lock() {
                                *g = None;
                            }
                            return temp;
                        }

                        Self::emit_log(&on_log, 1, "INFO", "Connected to ProxyBridgeSvc (protocol v6).");

                        let on_log_evt = Arc::clone(&on_log);
                        thread::spawn(move || {
                            let mut buf = vec![0u8; PB_MSG_MAX];
                            let mut seq_conn = 1u64;
                            let mut seq_log = 100u64;
                            while let Some(n) = evt_pipe.read_msg(&mut buf) {
                                if n < 4 { continue; }
                                let mut r = PbReader::new(&buf[..n]);
                                let ts = Local::now().format("%H:%M:%S").to_string();
                                match r.u32() {
                                    Some(PBEVT_LOG) => {
                                        if let Some(msg) = r.str() {
                                            let upper = msg.to_uppercase();
                                            let level = if upper.contains("ERROR") || upper.contains("FAIL") {
                                                "ERROR"
                                            } else if upper.contains("WARN") {
                                                "WARN"
                                            } else {
                                                "INFO"
                                            };
                                            seq_log += 1;
                                            on_log_evt(ActivityLog { id: seq_log, timestamp: ts, level: level.into(), message: msg });
                                        }
                                    }
                                    Some(PBEVT_CONN) => {
                                        let (Some(proc_name), Some(_pid), Some(ip), Some(port), Some(info)) =
                                            (r.str(), r.u32(), r.str(), r.u32(), r.str()) else { continue };
                                        let upper = info.to_uppercase();
                                        let proto = if upper.contains("UDP") { "UDP" } else { "TCP" };
                                        let route_kind = if upper.contains("BLOCK") {
                                            "block"
                                        } else if upper.starts_with("DIRECT") {
                                            "direct"
                                        } else {
                                            "proxy"
                                        };
                                        seq_conn += 1;
                                        on_conn(ConnectionLog {
                                            id: seq_conn,
                                            timestamp: ts,
                                            protocol: proto.into(),
                                            process: proc_name,
                                            destination: ip,
                                            port: port.to_string(),
                                            route_kind: route_kind.into(),
                                            route_label: info,
                                            matched_rule_id: None,
                                            matched_rule_name: None,
                                        });
                                    }
                                    _ => {}
                                }
                            }
                        });

                        return temp;
                    }
                    Err(err) => {
                        Self::emit_log(&on_log, 1, "ERROR", format!("Failed to open ProxyBridgeEvt pipe (Win32 error {err})."));
                        drop(ctl_pipe);
                        None
                    }
                }
            }
            Err(err) => {
                let reason = if err == ERROR_ACCESS_DENIED {
                    "Access denied opening ProxyBridgeSvc pipe. Re-sign in or run the installer as administrator."
                } else if err == ERROR_FILE_NOT_FOUND {
                    "ProxyBridgeSvc service is not running or not installed."
                } else if err == ERROR_PIPE_BUSY {
                    "ProxyBridgeSvc is busy (another ProxyBridge window may already be open)."
                } else {
                    "Failed to connect to ProxyBridgeSvc."
                };
                Self::emit_log(&on_log, 1, "ERROR", format!("{reason} (Win32 error {err})"));
                None
            }
        };

        Self {
            ctl: Mutex::new(ctl),
            proxy_ids: Mutex::new(Vec::new()),
            proxy_map: Mutex::new(HashMap::new()),
            rule_ids: Mutex::new(Vec::new()),
            on_log,
        }
    }

    pub fn is_connected(&self) -> bool {
        self.ctl.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    fn exchange(&self, req: &[u8]) -> Option<Vec<u8>> {
        let mut guard = self.ctl.lock().ok()?;
        let pipe = guard.as_ref()?;
        if !pipe.write_msg(req) {
            *guard = None;
            return None;
        }
        let mut rsp = vec![0u8; PB_MSG_MAX];
        match pipe.read_msg(&mut rsp) {
            Some(n) if n >= 4 => { rsp.truncate(n); Some(rsp) }
            _ => { *guard = None; None }
        }
    }

    pub fn start(&self) -> bool {
        if !self.is_connected() {
            return false;
        }
        let mut w = PbWriter::new();
        w.u32(PBOP_START);
        let ok = self
            .exchange(&w.0)
            .and_then(|rsp| PbReader::new(&rsp).u32())
            .map(|ret| ret != 0)
            .unwrap_or(false);
        if ok {
            Self::emit_log(&self.on_log, 2, "INFO", "ProxyBridge WinDivert engine started.");
        } else {
            Self::emit_log(&self.on_log, 2, "ERROR", "ProxyBridgeSvc failed to start WinDivert engine.");
        }
        ok
    }

    pub fn set_enabled(&self, enabled: bool) {
        let mut w = PbWriter::new();
        w.u32(PBOP_SET_ENABLED);
        w.u32(if enabled { 1 } else { 0 });
        let _ = self.exchange(&w.0);
    }

    pub fn set_traffic_logging(&self, enabled: bool) {
        let mut w = PbWriter::new();
        w.u32(PBOP_SET_TRAFFIC_LOG);
        w.u32(if enabled { 1 } else { 0 });
        let _ = self.exchange(&w.0);
    }

    pub fn clear_connections(&self) {
        let mut w = PbWriter::new();
        w.u32(PBOP_CLEAR_CONN_LOGS);
        let _ = self.exchange(&w.0);
    }

    pub fn sync_proxies(&self, proxies: &[ProxyConfig]) {
        if !self.is_connected() { return; }
        let old_ids: Vec<u32> = self.proxy_ids.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default();
        for id in old_ids {
            let mut w = PbWriter::new();
            w.u32(PBOP_DELETE_PROXY);
            w.u32(id);
            let _ = self.exchange(&w.0);
        }
        let mut map = HashMap::new();
        let mut new_ids = Vec::new();
        // Register ordinary proxies first so chains can reference their integer IDs
        for p in proxies.iter().filter(|p| p.proxy_type != "chain") {
            let ptype = if p.proxy_type.eq_ignore_ascii_case("socks5") { 1u32 } else { 0u32 };
            let mut w = PbWriter::new();
            w.u32(PBOP_ADD_PROXY);
            w.u32(ptype);
            w.str_opt(Some(&p.host));
            w.u32(p.port as u32);
            w.str_opt(if p.username.is_empty() { None } else { Some(&p.username) });
            w.str_opt(if p.password.is_empty() { None } else { Some(&p.password) });
            w.u32(if p.send_domain { 1 } else { 0 });
            if let Some(rsp) = self.exchange(&w.0) {
                if let Some(id) = PbReader::new(&rsp).u32() {
                    if id > 0 { map.insert(p.id.clone(), id); new_ids.push(id); }
                }
            }
        }
        for p in proxies.iter().filter(|p| p.proxy_type == "chain") {
            let Some(hops) = &p.chain else { continue };
            let hop_ids: Vec<String> = hops.iter().filter_map(|h| map.get(h).map(|id| id.to_string())).collect();
            if hop_ids.len() < 2 { continue; }
            let mut w = PbWriter::new();
            w.u32(PBOP_ADD_PROXY);
            w.u32(2); // PROXY_TYPE_CHAIN
            w.str_opt(Some(&hop_ids.join(",")));
            w.u32(0);
            w.str_opt(None);
            w.str_opt(None);
            w.u32(1);
            if let Some(rsp) = self.exchange(&w.0) {
                if let Some(id) = PbReader::new(&rsp).u32() {
                    if id > 0 { map.insert(p.id.clone(), id); new_ids.push(id); }
                }
            }
        }
        if let Ok(mut g) = self.proxy_ids.lock() { *g = new_ids; }
        if let Ok(mut g) = self.proxy_map.lock() { *g = map; }
    }

    pub fn sync_rules(&self, rules: &[ProxyRule], default_proxy_id: Option<&str>) {
        if !self.is_connected() { return; }
        let old_ids: Vec<u32> = self.rule_ids.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default();
        for id in old_ids {
            let mut w = PbWriter::new();
            w.u32(PBOP_DELETE_RULE);
            w.u32(id);
            let _ = self.exchange(&w.0);
        }
        let pmap = self.proxy_map.lock().map(|g| g.clone()).unwrap_or_default();
        let def_cfg = default_proxy_id.and_then(|id| pmap.get(id).copied()).unwrap_or(0);
        let mut new_ids = Vec::new();
        for r in rules {
            let proto = match r.protocol.to_uppercase().as_str() {
                "TCP" => 0u32,
                "UDP" => 1u32,
                _ => 2u32,
            };
            let (action, cfg_id) = match r.action.as_str() {
                "DIRECT" => (1u32, 0u32),
                "BLOCK" => (2u32, 0u32),
                "DEFAULT" => (0u32, def_cfg),
                id => (0u32, pmap.get(id).copied().unwrap_or(0)),
            };
            let (hosts_str, domains_str) = split_hosts_and_domains(&r.target_hosts);
            let mut w = PbWriter::new();
            w.u32(PBOP_ADD_RULE);
            w.str_opt(Some(&r.process_names));
            w.str_opt(Some(&hosts_str));
            w.str_opt(Some(&r.target_ports));
            w.str_opt(Some(&domains_str));
            w.u32(proto);
            w.u32(action);
            w.u32(cfg_id);
            w.u32(if r.include_localhost { 1 } else { 0 });
            if let Some(rsp) = self.exchange(&w.0) {
                if let Some(id) = PbReader::new(&rsp).u32() {
                    if id > 0 {
                        if !r.enabled {
                            let mut dw = PbWriter::new();
                            dw.u32(PBOP_DISABLE_RULE);
                            dw.u32(id);
                            let _ = self.exchange(&dw.0);
                        }
                        new_ids.push(id);
                    }
                }
            }
        }
        if let Ok(mut g) = self.rule_ids.lock() { *g = new_ids; }
    }

    pub fn stop(&self) {
        let mut w = PbWriter::new();
        w.u32(PBOP_STOP);
        let _ = self.exchange(&w.0);
    }
}

pub fn list_running_apps_windows() -> Vec<RunningApp> {
    let mut apps = Vec::new();
    let mut seen = std::collections::HashSet::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE { return apps; }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if !name.is_empty() && seen.insert(name.to_lowercase()) {
                    apps.push(RunningApp {
                        name: name.clone(),
                        process: name,
                        pid: entry.th32ProcessID,
                    });
                }
                if Process32NextW(snap, &mut entry) == 0 { break; }
            }
        }
        CloseHandle(snap);
    }
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    apps
}
