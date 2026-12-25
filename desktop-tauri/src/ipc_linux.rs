// Linux Unix Socket IPC client matching Linux/src/pb_ipc.h.
use crate::models::{ActivityLog, ConnectionLog, ProxyConfig, ProxyRule, RunningApp};
use chrono::Local;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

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
    if plen < 2 || plen > PB_IPC_MAX_FRAME { return None; }
    let mut payload = vec![0u8; plen];
    stream.read_exact(&mut payload).ok()?;
    let nfields = u16::from_be_bytes([payload[0], payload[1]]) as usize;
    let mut pos = 2usize;
    let mut out = Vec::with_capacity(nfields);
    for _ in 0..nfields {
        if pos + 4 > payload.len() { return None; }
        let flen = u32::from_be_bytes([payload[pos], payload[pos+1], payload[pos+2], payload[pos+3]]) as usize;
        pos += 4;
        if pos + flen > payload.len() { return None; }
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

pub struct LinuxIpc {
    writer: Mutex<Option<UnixStream>>,
    pending: Arc<(Mutex<HashMap<String, PendingReply>>, Condvar)>,
    next_id: AtomicU64,
    proxy_map: Mutex<HashMap<String, u32>>,
}

impl LinuxIpc {
    pub fn connect(
        on_conn: Arc<dyn Fn(ConnectionLog) + Send + Sync>,
        on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
    ) -> Self {
        let pending = Arc::new((Mutex::new(HashMap::new()), Condvar::new()));
        let writer_stream = Self::open_and_handshake(&pending, on_conn, on_log);
        let ipc = Self {
            writer: Mutex::new(writer_stream),
            pending,
            next_id: AtomicU64::new(2),
            proxy_map: Mutex::new(HashMap::new()),
        };
        if ipc.is_connected() {
            let _ = ipc.rpc("engine.start", &[]);
        }
        ipc
    }

    fn open_and_handshake(
        pending: &Arc<(Mutex<HashMap<String, PendingReply>>, Condvar)>,
        on_conn: Arc<dyn Fn(ConnectionLog) + Send + Sync>,
        on_log: Arc<dyn Fn(ActivityLog) + Send + Sync>,
    ) -> Option<UnixStream> {
        let mut stream = UnixStream::connect(SOCKET_PATH).ok()?;
        if !verify_peer_is_root(&stream) {
            return None;
        }
        // Synchronous hello handshake matching pb_client.c
        stream.write_all(&encode_frame(&["q", "1", "hello", "1"])).ok()?;
        let rsp = recv_frame(&mut stream)?;
        if rsp.len() < 3 || rsp[0] != "r" || rsp[2] != "ok" {
            return None;
        }

        let mut reader = stream.try_clone().ok()?;
        let pend_clone = Arc::clone(pending);
        thread::spawn(move || {
            let mut seq_conn = 1u64;
            let mut seq_log = 1u64;
            while let Some(fields) = recv_frame(&mut reader) {
                if fields.len() >= 2 && fields[0] == "e" {
                    let ts = Local::now().format("%H:%M:%S").to_string();
                    if fields[1] == "log" && fields.len() >= 3 {
                        let msg = fields[2].clone();
                        let level = if msg.contains("ERROR") || msg.contains("fail") { "ERROR" }
                            else if msg.contains("WARN") { "WARN" } else { "INFO" };
                        seq_log += 1;
                        on_log(ActivityLog { id: seq_log, timestamp: ts, level: level.into(), message: msg });
                    } else if fields[1] == "conn" && fields.len() >= 8 {
                        let proc_name = fields[2].clone();
                        let dest = fields[4].clone();
                        let port = fields[5].clone();
                        let proto = fields[6].clone();
                        let info = fields[7].clone();
                        let route_kind = if info.to_uppercase().contains("BLOCK") { "block" }
                            else if info.to_uppercase().starts_with("DIRECT") { "direct" } else { "proxy" };
                        seq_conn += 1;
                        on_conn(ConnectionLog {
                            id: seq_conn,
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
                    if let Ok(mut map) = mu.lock() {
                        map.insert(id, PendingReply { ok, fields: rest });
                        cv.notify_all();
                    }
                }
            }
        });

        Some(stream)
    }

    pub fn is_connected(&self) -> bool {
        self.writer.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    fn rpc(&self, cmd: &str, args: &[&str]) -> Option<Vec<String>> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        let mut fields = Vec::with_capacity(3 + args.len());
        fields.push("q");
        fields.push(&id);
        fields.push(cmd);
        fields.extend_from_slice(args);
        let frame = encode_frame(&fields);

        {
            let mut guard = self.writer.lock().ok()?;
            let s = guard.as_mut()?;
            if s.write_all(&frame).is_err() {
                *guard = None;
                return None;
            }
        }

        let (mu, cv) = &*self.pending;
        let mut map = mu.lock().ok()?;
        let deadline = std::time::Duration::from_secs(5);
        let (mut map, _) = cv.wait_timeout_while(map, deadline, |m| !m.contains_key(&id)).ok()?;
        let reply = map.remove(&id)?;
        if reply.ok { Some(reply.fields) } else { None }
    }

    pub fn set_enabled(&self, enabled: bool) {
        let _ = self.rpc("cfg.enabled", &[if enabled { "1" } else { "0" }]);
    }

    pub fn set_dns(&self, enabled: bool) {
        let _ = self.rpc("cfg.dns", &[if enabled { "1" } else { "0" }]);
    }

    pub fn set_traffic_logging(&self, enabled: bool) {
        let _ = self.rpc("cfg.logging", &[if enabled { "1" } else { "0" }]);
    }

    pub fn set_boot(&self, enabled: bool) {
        let _ = self.rpc("boot.set", &[if enabled { "1" } else { "0" }]);
    }

    pub fn sync_proxies(&self, proxies: &[ProxyConfig], default_proxy_id: Option<&str>) {
        if !self.is_connected() { return; }
        let _ = self.rpc("batch.begin", &[]);
        let _ = self.rpc("proxy.clear", &[]);
        let mut map = HashMap::new();

        for p in proxies.iter().filter(|p| p.proxy_type != "chain") {
            let t = if p.proxy_type.eq_ignore_ascii_case("socks5") { "1" } else { "0" };
            let port_s = p.port.to_string();
            let name = if p.name.is_empty() { &p.host } else { &p.name };
            if let Some(rsp) = self.rpc("proxy.add", &[name, t, &p.host, &port_s, &p.username, &p.password]) {
                if let Some(id_s) = rsp.first() {
                    if let Ok(id) = id_s.parse::<u32>() {
                        map.insert(p.id.clone(), id);
                        let _ = self.rpc("proxy.sendDomain", &[id_s, if p.send_domain { "1" } else { "0" }]);
                    }
                }
            }
        }
        for p in proxies.iter().filter(|p| p.proxy_type == "chain") {
            let Some(hops) = &p.chain else { continue };
            let hop_ids: Vec<String> = hops.iter().filter_map(|h| map.get(h).map(|id| id.to_string())).collect();
            if hop_ids.len() < 2 { continue; }
            let joined = hop_ids.join(",");
            let name = if p.name.is_empty() { "Chain" } else { &p.name };
            if let Some(rsp) = self.rpc("proxy.add", &[name, "2", &joined, "0", "", ""]) {
                if let Some(id_s) = rsp.first() {
                    if let Ok(id) = id_s.parse::<u32>() {
                        map.insert(p.id.clone(), id);
                    }
                }
            }
        }
        if let Some(def_id) = default_proxy_id.and_then(|k| map.get(k)) {
            let ds = def_id.to_string();
            let _ = self.rpc("proxy.default", &[&ds]);
        }
        let _ = self.rpc("batch.end", &[]);
        if let Ok(mut g) = self.proxy_map.lock() { *g = map; }
    }

    pub fn sync_rules(&self, rules: &[ProxyRule]) {
        if !self.is_connected() { return; }
        let pmap = self.proxy_map.lock().map(|g| g.clone()).unwrap_or_default();
        let _ = self.rpc("batch.begin", &[]);
        let _ = self.rpc("rule.clear", &[]);
        for r in rules {
            let proto = match r.protocol.to_uppercase().as_str() {
                "TCP" => "0",
                "UDP" => "1",
                _ => "2",
            };
            let (action, pid) = match r.action.as_str() {
                "DIRECT" => ("1", "0".to_string()),
                "BLOCK" => ("2", "0".to_string()),
                "DEFAULT" => ("0", "0".to_string()),
                k => ("0", pmap.get(k).copied().unwrap_or(0).to_string()),
            };
            if let Some(rsp) = self.rpc("rule.add", &[&r.process_names, &r.target_hosts, &r.target_ports, proto, action, &pid]) {
                if let Some(id_s) = rsp.first() {
                    if r.include_localhost {
                        let _ = self.rpc("rule.localhost", &[id_s, "1"]);
                    }
                    if !r.enabled {
                        let _ = self.rpc("rule.disable", &[id_s]);
                    }
                }
            }
        }
        let _ = self.rpc("batch.end", &[]);
    }

    pub fn stop(&self) {
        let _ = self.rpc("engine.stop", &[]);
    }
}

pub fn list_running_apps_linux() -> Vec<RunningApp> {
    let mut apps = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(entries) = std::fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(pid_s) = name.to_str() else { continue };
            let Ok(pid) = pid_s.parse::<u32>() else { continue };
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
