// Windows Named Pipe IPC client matching Windows/src/service/pb_proto.h (protocol v6).
use crate::config_sync::{apply_windows_atomic, SyncPayload, WindowsAppliedState, WindowsPipeTransport};
use crate::engine::EngineBackend;
use crate::models::{ActivityLog, ConnectionLog, EngineStateInfo, ProfileSnapshot, RunningApp};
use chrono::Local;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY,
    ERROR_SERVICE_DOES_NOT_EXIST, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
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
const PBOP_RULE_TRANSACTION: u32 = 20;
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
    fn write_msg(&self, data: &[u8]) -> Result<(), u32> {
        let mut written = 0u32;
        let ok = unsafe { WriteFile(self.0, data.as_ptr(), data.len() as u32, &mut written, null_mut()) };
        if ok != 0 && written as usize == data.len() {
            Ok(())
        } else {
            Err(unsafe { GetLastError() })
        }
    }

    fn read_msg(&self, buf: &mut [u8]) -> Result<usize, u32> {
        let mut read = 0u32;
        let ok = unsafe { ReadFile(self.0, buf.as_mut_ptr(), buf.len() as u32, &mut read, null_mut()) };
        if ok != 0 && read > 0 {
            Ok(read as usize)
        } else {
            Err(unsafe { GetLastError() })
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

fn try_start_service() -> Result<(), String> {
    let svc_name = wide(SERVICE_NAME);
    unsafe {
        let scm = OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT);
        if scm.is_null() {
            let err = GetLastError();
            return Err(format!("Failed to open Service Control Manager (Win32 error {err})."));
        }
        let svc = OpenServiceW(scm, svc_name.as_ptr(), SERVICE_START | SERVICE_QUERY_STATUS);
        if svc.is_null() {
            let err = GetLastError();
            CloseServiceHandle(scm);
            return if err == ERROR_SERVICE_DOES_NOT_EXIST {
                Err("ProxyBridgeSvc service is not installed. Run the installer as Administrator.".into())
            } else if err == ERROR_ACCESS_DENIED {
                Err("Access denied opening ProxyBridgeSvc service (Win32 error 5).".into())
            } else {
                Err(format!("Failed to open ProxyBridgeSvc service (Win32 error {err})."))
            };
        }
        let started = StartServiceW(svc, 0, null());
        let start_err = if started == 0 { GetLastError() } else { 0 };
        // ERROR_SERVICE_ALREADY_RUNNING (1056) is fine; continue waiting/checking status.
        if started == 0 && start_err != 1056 {
            CloseServiceHandle(svc);
            CloseServiceHandle(scm);
            return Err(format!(
                "Failed to start ProxyBridgeSvc service (Win32 error {start_err})."
            ));
        }
        let mut st: SERVICE_STATUS = std::mem::zeroed();
        let mut running = false;
        for _ in 0..50 {
            if QueryServiceStatus(svc, &mut st) == 0 {
                let err = GetLastError();
                CloseServiceHandle(svc);
                CloseServiceHandle(scm);
                return Err(format!(
                    "Failed to query ProxyBridgeSvc status (Win32 error {err})."
                ));
            }
            if st.dwCurrentState == SERVICE_RUNNING {
                running = true;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        CloseServiceHandle(svc);
        CloseServiceHandle(scm);
        if running {
            Ok(())
        } else {
            Err("Timed out waiting for ProxyBridgeSvc service to reach RUNNING state.".into())
        }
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

struct PbWriter(Vec<u8>);
impl PbWriter {
    fn new() -> Self {
        Self(Vec::with_capacity(256))
    }
    fn u32(&mut self, v: u32) {
        self.0.extend_from_slice(&v.to_le_bytes());
    }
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

struct PbReader<'a> {
    buf: &'a [u8],
    pos: usize,
}
impl<'a> PbReader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }
    fn u32(&mut self) -> Option<u32> {
        if self.pos + 4 > self.buf.len() {
            return None;
        }
        let b = [
            self.buf[self.pos],
            self.buf[self.pos + 1],
            self.buf[self.pos + 2],
            self.buf[self.pos + 3],
        ];
        self.pos += 4;
        Some(u32::from_le_bytes(b))
    }
    fn str(&mut self) -> Option<String> {
        let len = self.u32()?;
        if len == PB_NULL_STR {
            return Some(String::new());
        }
        let n = len as usize;
        if self.pos + n > self.buf.len() {
            return None;
        }
        let s = String::from_utf8_lossy(&self.buf[self.pos..self.pos + n]).to_string();
        self.pos += n;
        Some(s)
    }
}

pub struct WindowsIpc {
    ctl: Arc<Mutex<Option<PipeHandle>>>,
    applied: Mutex<WindowsAppliedState>,
    started: std::sync::atomic::AtomicBool,
    generation: Arc<AtomicU64>,
    state: Arc<Mutex<EngineStateInfo>>,
    on_conn: Arc<dyn Fn(ConnectionLog) + Send + Sync>,
    on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
    on_status: Arc<dyn Fn(EngineStateInfo) + Send + Sync>,
    log_seq: Arc<AtomicU64>,
    conn_seq: Arc<AtomicU64>,
}

impl WindowsIpc {
    fn emit_log(
        on_log: &Arc<dyn Fn(ActivityLog) + Send + Sync>,
        log_seq: &Arc<AtomicU64>,
        level: &str,
        message: impl Into<String>,
    ) {
        let ts = Local::now().format("%H:%M:%S").to_string();
        let id = log_seq.fetch_add(1, Ordering::Relaxed);
        on_log(ActivityLog {
            id,
            timestamp: ts,
            level: level.to_string(),
            message: message.into(),
        });
    }

    fn set_state(&self, next: EngineStateInfo) -> EngineStateInfo {
        if let Ok(mut g) = self.state.lock() {
            *g = next.clone();
        }
        (self.on_status)(next.clone());
        next
    }

    pub fn connect(
        on_conn: Arc<dyn Fn(ConnectionLog) + Send + Sync>,
        on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
        on_status: Arc<dyn Fn(EngineStateInfo) + Send + Sync>,
    ) -> Self {
        let ipc = Self {
            ctl: Arc::new(Mutex::new(None)),
            started: std::sync::atomic::AtomicBool::new(false),
            generation: Arc::new(AtomicU64::new(0)),
            applied: Mutex::new(WindowsAppliedState::default()),
            state: Arc::new(Mutex::new(EngineStateInfo::disconnected(
                "Connecting to ProxyBridgeSvc...",
            ))),
            on_conn,
            on_log,
            on_status,
            log_seq: Arc::new(AtomicU64::new(1)),
            conn_seq: Arc::new(AtomicU64::new(1)),
        };

        if let Err(err) = ipc.establish_connection() {
            Self::emit_log(&ipc.on_log, &ipc.log_seq, "ERROR", err.clone());
            ipc.set_state(EngineStateInfo::disconnected(err));
        }

        ipc
    }

    fn establish_connection(&self) -> Result<EngineStateInfo, String> {
        let mut ctl_res = open_pipe(PIPE_CTL, GENERIC_READ | GENERIC_WRITE);
        if ctl_res.as_ref().err().copied() == Some(ERROR_FILE_NOT_FOUND) {
            try_start_service()?;
            ctl_res = open_pipe(PIPE_CTL, GENERIC_READ | GENERIC_WRITE);
        }

        let ctl_pipe = ctl_res.map_err(|err| {
            let reason = if err == ERROR_ACCESS_DENIED {
                "Access denied opening ProxyBridgeSvc pipe. Re-sign in or run the installer as administrator."
            } else if err == ERROR_FILE_NOT_FOUND {
                "ProxyBridgeSvc service is not running or not installed."
            } else if err == ERROR_PIPE_BUSY {
                "ProxyBridgeSvc is busy (another ProxyBridge window may already be open)."
            } else {
                "Failed to connect to ProxyBridgeSvc."
            };
            format!("{reason} (Win32 error {err})")
        })?;

        // CRITICAL: pb_service.c waits for PIPE_EVT to connect BEFORE entering ServeClient() to read PBOP_HELLO.
        let evt_pipe = open_pipe(PIPE_EVT, GENERIC_READ).map_err(|err| {
            format!("Failed to open ProxyBridgeEvt pipe (Win32 error {err}).")
        })?;

        let generation = self.generation.clone();
        let session = generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.started.store(false, Ordering::SeqCst);
        {
            let mut g = self
                .ctl
                .lock()
                .map_err(|_| "IPC pipe lock poisoned".to_string())?;
            *g = Some(ctl_pipe);
        }
        if let Ok(mut app) = self.applied.lock() {
            *app = WindowsAppliedState::default();
        }

        let mut hello = PbWriter::new();
        hello.u32(PBOP_HELLO);
        hello.u32(1);
        let proto_res = self
            .exchange(&hello.0)
            .and_then(|rsp| {
                let mut reader = PbReader::new(&rsp);
                let version = reader.u32().ok_or("Truncated HELLO response")?;
                if reader.u32() != Some(1) { return Err("Update ProxyBridgeSvc and its DLL for transactional rules".into()); }
                Ok(version)
            });

        match proto_res {
            Ok(v) if v == PB_PROTO_VERSION => {}
            Ok(v) => {
                if let Ok(mut g) = self.ctl.lock() {
                    *g = None;
                }
                return Err(format!(
                    "ProxyBridgeSvc protocol mismatch (expected v{PB_PROTO_VERSION}, got v{v})."
                ));
            }
            Err(e) => {
                if let Ok(mut g) = self.ctl.lock() {
                    *g = None;
                }
                return Err(format!("ProxyBridgeSvc handshake failed: {e}"));
            }
        }

        Self::emit_log(
            &self.on_log,
            &self.log_seq,
            "INFO",
            "Connected to ProxyBridgeSvc (protocol v6).",
        );

        let ctl_clone = Arc::clone(&self.ctl);
        let state_clone = Arc::clone(&self.state);
        let on_conn = Arc::clone(&self.on_conn);
        let on_log = Arc::clone(&self.on_log);
        let on_status = Arc::clone(&self.on_status);
        let log_seq = Arc::clone(&self.log_seq);
        let conn_seq = Arc::clone(&self.conn_seq);

        thread::spawn(move || {
            let mut buf = vec![0u8; PB_MSG_MAX];
            while let Ok(n) = evt_pipe.read_msg(&mut buf) {
                if n < 4 {
                    continue;
                }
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
                            let id = log_seq.fetch_add(1, Ordering::Relaxed);
                            on_log(ActivityLog {
                                id,
                                timestamp: ts,
                                level: level.into(),
                                message: msg,
                            });
                        }
                    }
                    Some(PBEVT_CONN) => {
                        let (Some(proc_name), Some(_pid), Some(ip), Some(port), Some(info)) =
                            (r.str(), r.u32(), r.str(), r.u32(), r.str())
                        else {
                            continue;
                        };
                        let upper = info.to_uppercase();
                        let proto = if upper.contains("UDP") { "UDP" } else { "TCP" };
                        let route_kind = if upper.contains("BLOCK") {
                            "block"
                        } else if upper.starts_with("DIRECT") {
                            "direct"
                        } else {
                            "proxy"
                        };
                        let id = conn_seq.fetch_add(1, Ordering::Relaxed);
                        on_conn(ConnectionLog {
                            id,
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

            let mut lost = false;
            if let Ok(mut g) = ctl_clone.lock() {
                if generation.load(Ordering::SeqCst) != session { return; }
                if g.is_some() {
                    *g = None;
                    lost = true;
                }
            }
            if lost {
                let msg = "Lost connection to ProxyBridgeSvc.".to_string();
                let next = EngineStateInfo::disconnected(msg.clone());
                if let Ok(mut sg) = state_clone.lock() {
                    *sg = next.clone();
                }
                Self::emit_log(&on_log, &log_seq, "ERROR", msg);
                on_status(next);
            }
        });

        let st = EngineStateInfo::stopped(true, None);
        self.set_state(st.clone());
        Ok(st)
    }

    fn exchange(&self, req: &[u8]) -> Result<Vec<u8>, String> {
        let mut guard = self
            .ctl
            .lock()
            .map_err(|_| "IPC pipe lock poisoned".to_string())?;
        let Some(pipe) = guard.as_ref() else {
            return Err("Not connected to ProxyBridgeSvc.".into());
        };
        if let Err(err) = pipe.write_msg(req) {
            *guard = None;
            let msg = format!("Failed to write to ProxyBridgeSvc pipe (Win32 error {err}).");
            drop(guard);
            self.set_state(EngineStateInfo::disconnected(msg.clone()));
            return Err(msg);
        }
        let mut rsp = vec![0u8; PB_MSG_MAX];
        match pipe.read_msg(&mut rsp) {
            Ok(n) if n >= 4 => {
                rsp.truncate(n);
                Ok(rsp)
            }
            Ok(n) => {
                *guard = None;
                let msg = format!("Truncated response ({n} bytes) from ProxyBridgeSvc.");
                drop(guard);
                self.set_state(EngineStateInfo::disconnected(msg.clone()));
                Err(msg)
            }
            Err(err) => {
                *guard = None;
                let msg = format!("Failed to read from ProxyBridgeSvc pipe (Win32 error {err}).");
                drop(guard);
                self.set_state(EngineStateInfo::disconnected(msg.clone()));
                Err(msg)
            }
        }
    }

    fn exchange_u32(&self, req: &[u8]) -> Result<u32, String> {
        let rsp = self.exchange(req)?;
        PbReader::new(&rsp)
            .u32()
            .ok_or_else(|| "Malformed u32 response from ProxyBridgeSvc.".into())
    }
}

impl WindowsPipeTransport for WindowsIpc {
    fn add_proxy(
        &self,
        ptype: u32,
        host: &str,
        port: u16,
        user: Option<&str>,
        pass: Option<&str>,
        send_domain: bool,
    ) -> Result<u32, String> {
        let mut w = PbWriter::new();
        w.u32(PBOP_ADD_PROXY);
        w.u32(ptype);
        w.str_opt(Some(host));
        w.u32(port as u32);
        w.str_opt(user);
        w.str_opt(pass);
        w.u32(if send_domain { 1 } else { 0 });
        self.exchange_u32(&w.0)
    }

    fn delete_proxy(&self, id: u32) -> Result<(), String> {
        let mut w = PbWriter::new();
        w.u32(PBOP_DELETE_PROXY);
        w.u32(id);
        let ret = self.exchange_u32(&w.0)?;
        if ret != 0 {
            Ok(())
        } else {
            Err(format!("Service refused deleting proxy {id}"))
        }
    }

    fn add_rule(
        &self,
        process_names: &str,
        hosts: &str,
        ports: &str,
        domains: &str,
        proto: u32,
        action: u32,
        proxy_cfg_id: u32,
        include_localhost: bool,
    ) -> Result<u32, String> {
        let mut w = PbWriter::new();
        w.u32(PBOP_ADD_RULE);
        w.str_opt(Some(process_names));
        w.str_opt(Some(hosts));
        w.str_opt(Some(ports));
        w.str_opt(Some(domains));
        w.u32(proto);
        w.u32(action);
        w.u32(proxy_cfg_id);
        w.u32(if include_localhost { 1 } else { 0 });
        self.exchange_u32(&w.0)
    }

    fn disable_rule(&self, id: u32) -> Result<(), String> {
        let mut w = PbWriter::new();
        w.u32(PBOP_DISABLE_RULE);
        w.u32(id);
        let ret = self.exchange_u32(&w.0)?;
        if ret != 0 {
            Ok(())
        } else {
            Err(format!("Service refused disabling rule {id}"))
        }
    }

    fn rule_transaction(&self, mode: u32) -> Result<(), String> {
        let mut w = PbWriter::new();
        w.u32(PBOP_RULE_TRANSACTION);
        w.u32(mode);
        if self.exchange_u32(&w.0)? == 0 { return Err(format!("Rule transaction {mode} rejected")); }
        Ok(())
    }

    fn set_traffic_logging(&self, enabled: bool) -> Result<(), String> {
        let mut w = PbWriter::new();
        w.u32(PBOP_SET_TRAFFIC_LOG);
        w.u32(if enabled { 1 } else { 0 });
        self.exchange(&w.0).map(|_| ())
    }
}

impl EngineBackend for WindowsIpc {
    fn platform_name(&self) -> &'static str {
        "Windows"
    }

    fn status(&self) -> EngineStateInfo {
        self.state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| EngineStateInfo::failed(false, "Engine state lock poisoned"))
    }

    fn is_connected(&self) -> bool {
        self.ctl.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    fn reconnect(&self) -> Result<EngineStateInfo, String> {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.started.store(false, Ordering::SeqCst);
        if let Ok(mut g) = self.ctl.lock() {
            *g = None;
        }
        match self.establish_connection() {
            Ok(st) => Ok(st),
            Err(err) => {
                Self::emit_log(&self.on_log, &self.log_seq, "ERROR", err.clone());
                self.set_state(EngineStateInfo::disconnected(err.clone()));
                Err(err)
            }
        }
    }

    fn start(&self) -> Result<EngineStateInfo, String> {
        if !self.is_connected() {
            let err = self
                .status()
                .error
                .unwrap_or_else(|| "Not connected to ProxyBridgeSvc.".into());
            return Err(err);
        }
        if self.started.load(Ordering::SeqCst) { return self.set_enabled(true); }
        self.set_state(EngineStateInfo::starting());
        let mut w = PbWriter::new();
        w.u32(PBOP_START);
        match self.exchange_u32(&w.0) {
            Ok(ret) if ret != 0 => {
                self.started.store(true, Ordering::SeqCst);
                let mut ew = PbWriter::new();
                ew.u32(PBOP_SET_ENABLED);
                ew.u32(1);
                if let Err(e) = self.exchange(&ew.0) {
                    let st = EngineStateInfo::failed(self.is_connected(), e.clone());
                    self.set_state(st);
                    return Err(e);
                }
                Self::emit_log(
                    &self.on_log,
                    &self.log_seq,
                    "INFO",
                    "ProxyBridge WinDivert engine started.",
                );
                Ok(self.set_state(EngineStateInfo::running()))
            }
            Ok(_) => {
                let msg = "ProxyBridgeSvc failed to start WinDivert engine. Check Activity Logs and driver installation.".to_string();
                Self::emit_log(&self.on_log, &self.log_seq, "ERROR", msg.clone());
                self.set_state(EngineStateInfo::failed(self.is_connected(), msg.clone()));
                Err(msg)
            }
            Err(err) => {
                Self::emit_log(&self.on_log, &self.log_seq, "ERROR", err.clone());
                let next = if self.is_connected() {
                    EngineStateInfo::failed(true, err.clone())
                } else {
                    EngineStateInfo::disconnected(err.clone())
                };
                self.set_state(next);
                Err(err)
            }
        }
    }

    fn stop(&self) -> Result<EngineStateInfo, String> {
        if !self.is_connected() {
            return Err("Not connected to ProxyBridgeSvc.".into());
        }
        let mut w = PbWriter::new();
        w.u32(PBOP_STOP);
        match self.exchange_u32(&w.0) {
            Ok(0) => return Err("Service rejected engine stop".into()),
            Ok(_) => {
                self.started.store(false, Ordering::SeqCst);
                Self::emit_log(
                    &self.on_log,
                    &self.log_seq,
                    "INFO",
                    "ProxyBridge WinDivert engine stopped.",
                );
                Ok(self.set_state(EngineStateInfo::stopped(true, None)))
            }
            Err(err) => {
                let next = if self.is_connected() {
                    EngineStateInfo::failed(true, err.clone())
                } else {
                    EngineStateInfo::disconnected(err.clone())
                };
                self.set_state(next);
                Err(err)
            }
        }
    }

    fn set_enabled(&self, enabled: bool) -> Result<EngineStateInfo, String> {
        if !self.is_connected() {
            return Err("Not connected to ProxyBridgeSvc.".into());
        }
        if enabled && !self.started.load(Ordering::SeqCst) {
            return self.start();
        }
        let mut w = PbWriter::new();
        w.u32(PBOP_SET_ENABLED);
        w.u32(if enabled { 1 } else { 0 });
        match self.exchange(&w.0) {
            Ok(_) => {
                let st = if enabled {
                    EngineStateInfo::running()
                } else {
                    EngineStateInfo::stopped(true, None)
                };
                Ok(self.set_state(st))
            }
            Err(err) => {
                let next = if self.is_connected() {
                    EngineStateInfo::failed(true, err.clone())
                } else {
                    EngineStateInfo::disconnected(err.clone())
                };
                self.set_state(next);
                Err(err)
            }
        }
    }

    fn set_dns(&self, _enabled: bool) -> Result<(), String> {
        // Windows WinDivert service handles DNS matching implicitly; keep call non-failing.
        Ok(())
    }

    fn set_traffic_logging(&self, enabled: bool) -> Result<(), String> {
        WindowsPipeTransport::set_traffic_logging(self, enabled)
    }

    fn supports_boot(&self) -> bool {
        false
    }

    fn set_boot(&self, _enabled: bool, _active_profile: Option<&ProfileSnapshot>) -> Result<(), String> {
        Err("Launch at startup is not yet implemented on Windows.".into())
    }

    fn persist_daemon_profile(&self, _snap: &ProfileSnapshot, _start_at_boot: bool) -> Result<(), String> {
        Ok(())
    }

    fn load_daemon_boot_state(&self) -> Result<Option<(String, bool)>, String> {
        Ok(None)
    }

    fn sync_config(&self, payload: &SyncPayload) -> Result<(), String> {
        if !self.is_connected() {
            let err = self
                .status()
                .error
                .unwrap_or_else(|| "Not connected to ProxyBridgeSvc.".into());
            return Err(err);
        }
        let current = self
            .applied
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let next = apply_windows_atomic(self, payload, &current)?;
        if !self.is_connected() { return Err("Disconnected during proxy cleanup".into()); }
        if let Ok(mut g) = self.applied.lock() {
            *g = next;
        }
        Ok(())
    }

    fn clear_connections(&self) -> Result<(), String> {
        if !self.is_connected() {
            return Ok(());
        }
        let mut w = PbWriter::new();
        w.u32(PBOP_CLEAR_CONN_LOGS);
        self.exchange(&w.0).map(|_| ())
    }

    fn list_running_apps(&self) -> Vec<RunningApp> {
        list_running_apps_windows()
    }
}

pub fn list_running_apps_windows() -> Vec<RunningApp> {
    let mut apps = Vec::new();
    let mut seen = std::collections::HashSet::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return apps;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if !name.is_empty() && seen.insert(name.to_lowercase()) {
                    apps.push(RunningApp {
                        name: name.clone(),
                        process: name,
                        pid: entry.th32ProcessID,
                    });
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    apps
}
