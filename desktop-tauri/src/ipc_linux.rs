// Linux Unix Socket IPC client matching Linux/src/pb_ipc.h.
use crate::config_sync::{apply_linux_batch, LinuxBatchTransport, SyncPayload};
use crate::engine::EngineBackend;
use crate::models::{ActivityLog, ConnectionLog, EngineStateInfo, EngineStatus, ProfileSnapshot, RunningApp};
use crate::profile_store;
use chrono::Local;
use std::collections::{HashMap, HashSet};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

const SOCKET_PATH: &str = "/run/proxybridge/ctl.sock";
const PB_IPC_MAX_FRAME: usize = 8 << 20;

fn encode_frame(fields: &[&str]) -> Vec<u8> {
    let mut payload = Vec::with_capacity(64);
    payload.extend_from_slice(&(fields.len() as u16).to_be_bytes());
    for f in fields {
        let b = f.as_bytes();
        payload.extend_from_slice(&(b.len() as u32).to_be_bytes());
        payload.extend_from_slice(b);
    }
    let mut frame = Vec::with_capacity(4 + payload.len());
    frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(&payload);
    frame
}

fn recv_frame(stream: &mut UnixStream) -> Option<Vec<String>> {
    let mut len_buf = [0u8; 4];
    stream.read_exact(&mut len_buf).ok()?;
    let plen = u32::from_be_bytes(len_buf) as usize;
    if plen < 2 || plen > PB_IPC_MAX_FRAME {
        return None;
    }
    let mut payload = vec![0u8; plen];
    stream.read_exact(&mut payload).ok()?;
    let nfields = u16::from_be_bytes([payload[0], payload[1]]) as usize;
    let mut pos = 2usize;
    let mut out = Vec::with_capacity(nfields);
    for _ in 0..nfields {
        if pos + 4 > payload.len() {
            return None;
        }
        let flen = u32::from_be_bytes([
            payload[pos],
            payload[pos + 1],
            payload[pos + 2],
            payload[pos + 3],
        ]) as usize;
        pos += 4;
        if pos + flen > payload.len() {
            return None;
        }
        out.push(String::from_utf8_lossy(&payload[pos..pos + flen]).to_string());
        pos += flen;
    }
    Some(out)
}

fn verify_peer_is_root(stream: &UnixStream) -> bool {
    unsafe {
        let mut cred: libc::ucred = std::mem::zeroed();
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        let rc = libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            &mut cred as *mut _ as *mut libc::c_void,
            &mut len,
        );
        rc == 0 && cred.uid == 0
    }
}

struct PendingReply {
    ok: bool,
    fields: Vec<String>,
}

struct PendingState {
    replies: HashMap<String, PendingReply>,
    disconnected: bool,
}

struct HandshakeInfo {
    stream: UnixStream,
    running: bool,
    enabled: bool,
}

pub struct LinuxIpc {
    writer: Arc<Mutex<Option<UnixStream>>>,
    pending: Arc<(Mutex<PendingState>, Condvar)>,
    next_id: AtomicU64,
    state: Arc<Mutex<EngineStateInfo>>,
    on_conn: Arc<dyn Fn(ConnectionLog) + Send + Sync>,
    on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
    on_status: Arc<dyn Fn(EngineStateInfo) + Send + Sync>,
    log_seq: Arc<AtomicU64>,
    conn_seq: Arc<AtomicU64>,
    reader_generation: Arc<AtomicU64>,
}

impl LinuxIpc {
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
        let pending = Arc::new((
            Mutex::new(PendingState {
                replies: HashMap::new(),
                disconnected: false,
            }),
            Condvar::new(),
        ));
        let writer = Arc::new(Mutex::new(None));
        let state = Arc::new(Mutex::new(EngineStateInfo::disconnected(
            "Connecting to ProxyBridge Linux service...",
        )));
        let log_seq = Arc::new(AtomicU64::new(1));
        let conn_seq = Arc::new(AtomicU64::new(1));
        let reader_generation = Arc::new(AtomicU64::new(0));

        let ipc = Self {
            writer,
            pending,
            next_id: AtomicU64::new(2),
            state,
            on_conn,
            on_log,
            on_status,
            log_seq,
            conn_seq,
            reader_generation,
        };

        if let Err(err) = ipc.establish_connection() {
            Self::emit_log(&ipc.on_log, &ipc.log_seq, "ERROR", err.clone());
            ipc.set_state(EngineStateInfo::disconnected(err));
        }

        ipc
    }

    fn establish_connection(&self) -> Result<EngineStateInfo, String> {
        let generation = self.reader_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let hs = Self::open_and_handshake()?;
        let reader = hs
            .stream
            .try_clone()
            .map_err(|e| format!("Failed to duplicate IPC socket handle: {e}"))?;

        {
            let mut g = self
                .writer
                .lock()
                .map_err(|_| "IPC writer lock poisoned".to_string())?;
            *g = Some(hs.stream);
        }
        {
            let (mu, cv) = &*self.pending;
            let mut p = mu
                .lock()
                .map_err(|_| "IPC pending lock poisoned".to_string())?;
            p.replies.clear();
            p.disconnected = false;
            cv.notify_all();
        }

        let initial_state = if hs.running && hs.enabled {
            EngineStateInfo::running()
        } else {
            EngineStateInfo::stopped(true, None)
        };
        self.set_state(initial_state.clone());

        Self::emit_log(
            &self.on_log,
            &self.log_seq,
            "INFO",
            format!(
                "Connected to ProxyBridge Linux service (running={}, enabled={}).",
                hs.running, hs.enabled
            ),
        );

        let pend_clone = Arc::clone(&self.pending);
        let writer_clone = Arc::clone(&self.writer);
        let state_clone = Arc::clone(&self.state);
        let on_conn = Arc::clone(&self.on_conn);
        let on_log = Arc::clone(&self.on_log);
        let on_status = Arc::clone(&self.on_status);
        let log_seq = Arc::clone(&self.log_seq);
        let conn_seq = Arc::clone(&self.conn_seq);
        let alive_flag = Arc::clone(&self.reader_generation);

        thread::spawn(move || {
            let mut reader = reader;
            while let Some(fields) = recv_frame(&mut reader) {
                if alive_flag.load(Ordering::SeqCst) != generation { return; }
                if fields.len() >= 2 && fields[0] == "e" {
                    let ts = Local::now().format("%H:%M:%S").to_string();
                    if fields[1] == "log" && fields.len() >= 3 {
                        let msg = fields[2].clone();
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
                    } else if fields[1] == "conn" && fields.len() >= 8 {
                        let proc_name = fields[2].clone();
                        let dest = fields[4].clone();
                        let port = fields[5].clone();
                        let proto = fields[6].clone();
                        let info = fields[7].clone();
                        let upper = info.to_uppercase();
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
                            protocol: proto,
                            process: proc_name,
                            destination: dest,
                            port,
                            route_kind: route_kind.into(),
                            route_label: info,
                            matched_rule_id: None,
                            matched_rule_name: None,
                        });
                    }
                } else if fields.len() >= 3 && fields[0] == "r" {
                    let id = fields[1].clone();
                    let ok = fields[2] == "ok";
                    let rest = fields[3..].to_vec();
                    let (mu, cv) = &*pend_clone;
                    if let Ok(mut st) = mu.lock() {
                        st.replies.insert(id, PendingReply { ok, fields: rest });
                        cv.notify_all();
                    }
                }
            }

            // Reader hit EOF / error: wake all waiting RPCs and mark disconnected if this is still the active socket.
            if let Ok(mut wg) = writer_clone.lock() {
                if alive_flag.load(Ordering::SeqCst) != generation { return; }
                let lost_active = wg.take().is_some();
                let (mu, cv) = &*pend_clone;
                if let Ok(mut st) = mu.lock() {
                    st.disconnected = true;
                    cv.notify_all();
                }
                if lost_active {
                    let msg = "Lost connection to ProxyBridge Linux service.".to_string();
                    let next = EngineStateInfo::disconnected(msg.clone());
                    if let Ok(mut sg) = state_clone.lock() {
                        *sg = next.clone();
                    }
                    Self::emit_log(&on_log, &log_seq, "ERROR", msg);
                    on_status(next);
                }
            }
        });

        Ok(initial_state)
    }

    fn open_and_handshake() -> Result<HandshakeInfo, String> {
        let mut stream = UnixStream::connect(SOCKET_PATH).map_err(|e| match e.kind() {
            ErrorKind::NotFound => format!(
                "ProxyBridge Linux service is not running or not installed ({SOCKET_PATH} not found)."
            ),
            ErrorKind::PermissionDenied => format!(
                "Permission denied connecting to {SOCKET_PATH}. Add your user to the 'proxybridge' group and try again."
            ),
            ErrorKind::ConnectionRefused => format!(
                "ProxyBridge Linux service refused connection at {SOCKET_PATH}. Ensure the daemon is running."
            ),
            _ => format!("Failed to connect to {SOCKET_PATH}: {e}"),
        })?;

        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

        if !verify_peer_is_root(&stream) {
            return Err("Refused connection to untrusted IPC peer (service is not running as root).".into());
        }

        stream
            .write_all(&encode_frame(&["q", "1", "hello", "1"]))
            .map_err(|e| format!("Failed to send hello handshake to ProxyBridge service: {e}"))?;
        let rsp = recv_frame(&mut stream)
            .ok_or_else(|| "ProxyBridge service closed the connection during handshake.".to_string())?;
        if rsp.len() < 3 || rsp[0] != "r" {
            return Err("ProxyBridge service returned a malformed handshake response.".into());
        }
        if rsp[2] != "ok" {
            let reason = rsp.get(3).cloned().unwrap_or_else(|| "unknown error".into());
            return Err(format!("ProxyBridge service rejected handshake: {reason}"));
        }

        // Daemon hello response: ["r", id, "ok", version, running("0"|"1"), enabled("0"|"1")]
        let running = rsp.get(4).map(|s| s == "1").unwrap_or(false);
        let enabled = rsp.get(5).map(|s| s == "1").unwrap_or(true);

        // Clear read timeout for the long-lived event reader thread.
        let _ = stream.set_read_timeout(None);

        Ok(HandshakeInfo {
            stream,
            running,
            enabled,
        })
    }

    fn mark_disconnected(&self, reason: impl Into<String>) {
        let msg = reason.into();
        if let Ok(mut wg) = self.writer.lock() {
            self.reader_generation.fetch_add(1, Ordering::SeqCst);
            if let Some(old) = wg.take() { let _ = old.shutdown(std::net::Shutdown::Both); }
        }
        let (mu, cv) = &*self.pending;
        if let Ok(mut st) = mu.lock() {
            st.disconnected = true;
            cv.notify_all();
        }
        self.set_state(EngineStateInfo::disconnected(msg));
    }

    fn rpc_call(&self, cmd: &str, args: &[&str]) -> Result<Vec<String>, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        let mut fields = Vec::with_capacity(3 + args.len());
        fields.push("q");
        fields.push(&id);
        fields.push(cmd);
        fields.extend_from_slice(args);
        let frame = encode_frame(&fields);

        {
            let mut guard = self
                .writer
                .lock()
                .map_err(|_| "IPC writer lock poisoned".to_string())?;
            let Some(s) = guard.as_mut() else {
                return Err("Not connected to ProxyBridge Linux service.".into());
            };
            if let Err(e) = s.write_all(&frame) {
                let _ = s.shutdown(std::net::Shutdown::Both);
                *guard = None;
                let msg = format!("IPC write failed during '{cmd}': {e}");
                self.set_state(EngineStateInfo::disconnected(msg.clone()));
                return Err(msg);
            }
        }

        let (mu, cv) = &*self.pending;
        let guard = mu
            .lock()
            .map_err(|_| "IPC pending lock poisoned".to_string())?;
        let deadline = Duration::from_secs(5);
        let (mut st, timeout_res) = cv
            .wait_timeout_while(guard, deadline, |m| {
                !m.replies.contains_key(&id) && !m.disconnected
            })
            .map_err(|_| "IPC wait lock poisoned".to_string())?;

        if let Some(reply) = st.replies.remove(&id) {
            if reply.ok {
                return Ok(reply.fields);
            }
            let reason = reply
                .fields
                .first()
                .cloned()
                .unwrap_or_else(|| "daemon returned error".into());
            return Err(format!("{cmd} failed: {reason}"));
        }

        if st.disconnected {
            return Err(format!(
                "Lost connection to ProxyBridge service while waiting for '{cmd}'."
            ));
        }

        if timeout_res.timed_out() {
            return Err(format!("Timed out waiting for response to '{cmd}'."));
        }

        Err(format!("No response received for '{cmd}'."))
    }
}

impl LinuxBatchTransport for LinuxIpc {
    fn rpc(&self, cmd: &str, args: &[&str]) -> Result<Vec<String>, String> {
        self.rpc_call(cmd, args)
    }
}

impl EngineBackend for LinuxIpc {
    fn platform_name(&self) -> &'static str {
        "Linux"
    }

    fn status(&self) -> EngineStateInfo {
        self.state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| EngineStateInfo::failed(false, "Engine state lock poisoned"))
    }

    fn is_connected(&self) -> bool {
        self.writer.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    fn reconnect(&self) -> Result<EngineStateInfo, String> {
        if let Ok(mut wg) = self.writer.lock() {
            self.reader_generation.fetch_add(1, Ordering::SeqCst);
            if let Some(old) = wg.take() { let _ = old.shutdown(std::net::Shutdown::Both); }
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
                .unwrap_or_else(|| "Not connected to ProxyBridge Linux service.".into());
            return Err(err);
        }
        self.set_state(EngineStateInfo::starting());
        match self.rpc_call("engine.start", &[]) {
            Ok(_) => {
                if let Err(e) = self.rpc_call("cfg.enabled", &["1"]) {
                    let st = EngineStateInfo::failed(self.is_connected(), e.clone());
                    self.set_state(st);
                    return Err(e);
                }
                Self::emit_log(
                    &self.on_log,
                    &self.log_seq,
                    "INFO",
                    "ProxyBridge Linux eBPF engine started.",
                );
                Ok(self.set_state(EngineStateInfo::running()))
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
            return Err("Not connected to ProxyBridge Linux service.".into());
        }
        match self.rpc_call("engine.stop", &[]) {
            Ok(_) => {
                Self::emit_log(
                    &self.on_log,
                    &self.log_seq,
                    "INFO",
                    "ProxyBridge Linux engine stopped.",
                );
                Ok(self.set_state(EngineStateInfo::stopped(true, None)))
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

    fn set_enabled(&self, enabled: bool) -> Result<EngineStateInfo, String> {
        if !self.is_connected() {
            return Err("Not connected to ProxyBridge Linux service.".into());
        }
        if enabled {
            let cur = self.status();
            if cur.status != EngineStatus::Running {
                return self.start();
            }
            match self.rpc_call("cfg.enabled", &["1"]) {
                Ok(_) => Ok(self.set_state(EngineStateInfo::running())),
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
        } else {
            match self.rpc_call("cfg.enabled", &["0"]) {
                Ok(_) => Ok(self.set_state(EngineStateInfo::stopped(true, None))),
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
    }

    fn set_dns(&self, enabled: bool) -> Result<(), String> {
        self.rpc_call("cfg.dns", &[if enabled { "1" } else { "0" }])
            .map(|_| ())
    }

    fn set_traffic_logging(&self, enabled: bool) -> Result<(), String> {
        self.rpc_call("cfg.logging", &[if enabled { "1" } else { "0" }])
            .map(|_| ())
    }

    fn supports_boot(&self) -> bool {
        true
    }

    fn set_boot(&self, enabled: bool, active_profile: Option<&ProfileSnapshot>) -> Result<(), String> {
        if !self.is_connected() {
            return Err("Not connected to ProxyBridge Linux service.".into());
        }
        if let Some(snap) = active_profile {
            return self.persist_daemon_profile(snap, enabled);
        }
        self.rpc_call("boot.set", &[if enabled { "1" } else { "0" }])
            .map(|_| ())
    }

    fn persist_daemon_profile(&self, snap: &ProfileSnapshot, start_at_boot: bool) -> Result<(), String> {
        if !self.is_connected() {
            return Err("Not connected to ProxyBridge Linux service.".into());
        }
        let pbprofile = profile_store::export_pbprofile_json(snap)?;
        let settings = self.rpc_call("store.settings.get", &[])?;
        if settings.len() != 3 { return Err("Incomplete boot settings".into()); }
        let boot = if start_at_boot { "1" } else { "0" };
        // If the pointer and boot flag already match, the atomic file replacement
        // alone commits the snapshot. Never introduce a second failure point.
        let switching = settings[0] != snap.name || settings[2] != boot;
        let old = if switching && self.rpc_call("store.list", &[])?.contains(&snap.name) {
            Some(self.rpc_call("store.get", &[&snap.name])?.into_iter().next()
                .ok_or("Missing previous service profile")?)
        } else { None };
        self.rpc_call("store.put", &[&snap.name, &pbprofile])?;
        if switching {
            if let Err(e) = self.rpc_call("store.settings.set", &[&snap.name, &settings[1], boot]) {
                let restore = match old {
                    Some(data) => self.rpc_call("store.put", &[&snap.name, &data]),
                    None => self.rpc_call("store.delete", &[&snap.name]),
                };
                let pointer = self.rpc_call("store.settings.set", &[&settings[0], &settings[1], &settings[2]]);
                if restore.is_err() || pointer.is_err() {
                    return Err(format!("{e}. Service rollback uncertain: {:?}, {:?}", restore.err(), pointer.err()));
                }
                return Err(e);
            }
        }
        Ok(())
    }

    fn load_daemon_boot_state(&self) -> Result<Option<(String, bool)>, String> {
        if !self.is_connected() {
            return Ok(None);
        }
        let rsp = self.rpc_call("store.settings.get", &[])?;
        if rsp.len() != 3 { return Err("Incomplete boot settings".into()); }
        let active = rsp.first().cloned().unwrap_or_default();
        let boot = rsp.get(2).map(|v| v == "1").unwrap_or(false);
        Ok(Some((active, boot)))
    }

    fn sync_config(&self, payload: &SyncPayload) -> Result<(), String> {
        if !self.is_connected() {
            let err = self
                .status()
                .error
                .unwrap_or_else(|| "Not connected to ProxyBridge Linux service.".into());
            return Err(err);
        }
        apply_linux_batch(self, payload)
    }

    fn clear_connections(&self) -> Result<(), String> {
        if !self.is_connected() {
            return Ok(());
        }
        self.rpc_call("cfg.clearLogs", &[]).map(|_| ())
    }

    fn list_running_apps(&self) -> Vec<RunningApp> {
        list_running_apps_linux()
    }
}

pub fn list_running_apps_linux() -> Vec<RunningApp> {
    let mut apps = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(entries) = std::fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(pid_s) = name.to_str() else {
                continue;
            };
            let Ok(pid) = pid_s.parse::<u32>() else {
                continue;
            };
            let comm_path = entry.path().join("comm");
            if let Ok(comm) = std::fs::read_to_string(comm_path) {
                let proc_name = comm.trim().to_string();
                if !proc_name.is_empty() && seen.insert(proc_name.clone()) {
                    apps.push(RunningApp {
                        name: proc_name.clone(),
                        process: proc_name,
                        pid,
                    });
                }
            }
        }
    }
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    apps
}
