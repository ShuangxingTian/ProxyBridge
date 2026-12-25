// Platform-independent configuration validation and atomic sync helpers.
// Used by both Linux (Unix socket batch) and Windows (Named Pipe add-before-delete) IPC clients.
use crate::models::{ProfileSnapshot, ProxyConfig, ProxyRule};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone)]
pub struct SyncPayload {
    pub proxies: Vec<ProxyConfig>,
    pub default_proxy_id: Option<String>,
    pub rules: Vec<ProxyRule>,
    pub dns_enabled: bool,
    pub traffic_logging: bool,
}

impl SyncPayload {
    pub fn from_snapshot(snap: &ProfileSnapshot) -> Self {
        Self {
            proxies: snap.proxies.clone(),
            default_proxy_id: snap.default_proxy_id.clone(),
            rules: snap.rules.clone(),
            dns_enabled: snap.dns_enabled,
            traffic_logging: snap.traffic_logging,
        }
    }
}

fn has_control_char(s: &str) -> bool {
    s.bytes().any(|b| b < 0x20 || b == 0x7F)
}

fn validate_port_list(ports: &str, rule_label: &str) -> Result<(), String> {
    let trimmed = ports.trim();
    if trimmed.is_empty() || trimmed == "*" {
        return Ok(());
    }
    for raw in trimmed.split(|c| c == ';' || c == ',') {
        let tok = raw.trim();
        if tok.is_empty() {
            continue;
        }
        if tok == "*" {
            continue;
        }
        if let Some((start_s, end_s)) = tok.split_once('-') {
            let start = start_s
                .trim()
                .parse::<u16>()
                .ok()
                .filter(|&p| p >= 1)
                .ok_or_else(|| format!("Rule '{rule_label}': invalid port range start in '{tok}'"))?;
            let end = end_s
                .trim()
                .parse::<u16>()
                .ok()
                .filter(|&p| p >= 1)
                .ok_or_else(|| format!("Rule '{rule_label}': invalid port range end in '{tok}'"))?;
            if start > end {
                return Err(format!(
                    "Rule '{rule_label}': port range '{tok}' has start > end"
                ));
            }
        } else {
            let p = tok
                .parse::<u16>()
                .ok()
                .filter(|&v| v >= 1)
                .ok_or_else(|| format!("Rule '{rule_label}': invalid port '{tok}' (expected 1-65535)"))?;
            let _ = p;
        }
    }
    Ok(())
}

/// Validates proxies, chains, default proxy reference, and rules BEFORE any IPC mutation happens.
pub fn validate_config(
    proxies: &[ProxyConfig],
    default_proxy_id: Option<&str>,
    rules: &[ProxyRule],
) -> Result<(), String> {
    let mut by_id: HashMap<&str, &ProxyConfig> = HashMap::new();
    let mut seen_ids: HashSet<&str> = HashSet::new();

    for (idx, p) in proxies.iter().enumerate() {
        let label = if p.name.trim().is_empty() {
            format!("#{}", idx + 1)
        } else {
            p.name.trim().to_string()
        };
        if p.id.trim().is_empty() {
            return Err(format!("Proxy '{label}' has an empty id"));
        }
        if !seen_ids.insert(p.id.as_str()) {
            return Err(format!("Duplicate proxy id '{}' ({label})", p.id));
        }
        if has_control_char(&p.id)
            || has_control_char(&p.name)
            || has_control_char(&p.host)
            || has_control_char(&p.username)
            || has_control_char(&p.password)
        {
            return Err(format!("Proxy '{label}' contains control characters"));
        }
        let kind = p.proxy_type.to_ascii_lowercase();
        match kind.as_str() {
            "socks5" | "http" => {
                let host = p.host.trim();
                if host.is_empty() || host.chars().any(char::is_whitespace) {
                    return Err(format!(
                        "Proxy '{label}' has an empty or invalid host '{}'",
                        p.host
                    ));
                }
                if p.port == 0 {
                    return Err(format!(
                        "Proxy '{label}' has invalid port 0 (expected 1-65535)"
                    ));
                }
            }
            "chain" => {}
            other => {
                return Err(format!(
                    "Proxy '{label}' has unsupported type '{other}' (expected socks5, http, or chain)"
                ));
            }
        }
        by_id.insert(p.id.as_str(), p);
    }

    // Validate chain hops: never silently drop missing or invalid nodes.
    for (idx, p) in proxies.iter().enumerate() {
        if !p.proxy_type.trim().eq_ignore_ascii_case("chain") {
            continue;
        }
        let label = if p.name.trim().is_empty() {
            format!("chain #{}", idx + 1)
        } else {
            p.name.trim().to_string()
        };
        let hops = p
            .chain
            .as_deref()
            .ok_or_else(|| format!("Chain '{label}' is missing its hop list"))?;
        if hops.len() < 2 || hops.len() > 6 {
            return Err(format!(
                "Chain '{label}' must contain between 2 and 6 proxy hops (found {})",
                hops.len()
            ));
        }
        for (hidx, hop_id) in hops.iter().enumerate() {
            let target = by_id.get(hop_id.as_str()).ok_or_else(|| {
                format!(
                    "Chain '{label}' hop #{} references missing proxy id '{hop_id}'",
                    hidx + 1
                )
            })?;
            if target.proxy_type.trim().eq_ignore_ascii_case("chain") {
                return Err(format!(
                    "Chain '{label}' hop #{} references another chain '{hop_id}' (nested chains are not supported)",
                    hidx + 1
                ));
            }
        }
    }

    if let Some(def_id) = default_proxy_id.map(str::trim).filter(|s| !s.is_empty()) {
        if !by_id.contains_key(def_id) {
            return Err(format!(
                "Default proxy id '{def_id}' does not match any configured proxy"
            ));
        }
    }

    for (idx, r) in rules.iter().enumerate() {
        let label = if r.name.trim().is_empty() {
            format!("#{}", idx + 1)
        } else {
            r.name.trim().to_string()
        };
        if has_control_char(&r.name)
            || has_control_char(&r.process_names)
            || has_control_char(&r.target_hosts)
            || has_control_char(&r.target_ports)
            || has_control_char(&r.action)
        {
            return Err(format!("Rule '{label}' contains control characters"));
        }
        let proto = r.protocol.trim().to_ascii_uppercase();
        if !matches!(proto.as_str(), "TCP" | "UDP" | "BOTH") {
            return Err(format!(
                "Rule '{label}' has invalid protocol '{}' (expected TCP, UDP, or BOTH)",
                r.protocol
            ));
        }
        validate_port_list(&r.target_ports, &label)?;
        let action = r.action.trim();
        match action {
            "DIRECT" | "BLOCK" | "DEFAULT" => {}
            proxy_id => {
                if !by_id.contains_key(proxy_id) {
                    return Err(format!(
                        "Rule '{label}' references missing proxy id '{proxy_id}'"
                    ));
                }
            }
        }
    }

    Ok(())
}

pub fn is_ip_token(token: &str) -> bool {
    let has_colon = token.contains(':');
    let mut has_digit_or_star = false;
    for c in token.chars() {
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
    has_digit_or_star || has_colon
}

/// Splits unified target_hosts string into (ip_hosts, domains) matching Windows/profile/profile.c PB_HostsSplit.
pub fn split_hosts_and_domains(merged: &str) -> (String, String) {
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
    let hosts_out = if ips.is_empty() {
        "*".to_string()
    } else {
        ips.join(";")
    };
    let doms_out = if domains.is_empty() {
        "*".to_string()
    } else {
        domains.join(";")
    };
    (hosts_out, doms_out)
}

/// Resolves the effective default proxy ID (explicit default if present, else first proxy).
pub fn resolve_default_proxy_id<'a>(
    proxies: &'a [ProxyConfig],
    default_proxy_id: Option<&'a str>,
) -> Option<&'a str> {
    if let Some(id) = default_proxy_id.map(str::trim).filter(|s| !s.is_empty()) {
        if proxies.iter().any(|p| p.id == id) {
            return Some(id);
        }
    }
    proxies.first().map(|p| p.id.as_str())
}

// =============================================================================
// Only one request may mutate runtime state. Older daemons reject this command
// before any clear/add calls. Never fall back to a destructive first batch.
pub trait LinuxBatchTransport {
    fn rpc(&self, cmd: &str, args: &[&str]) -> Result<Vec<String>, String>;
}

pub fn apply_linux_batch<T: LinuxBatchTransport>(transport: &T, p: &SyncPayload) -> Result<(), String> {
    validate_config(&p.proxies, p.default_proxy_id.as_deref(), &p.rules)?;
    let mut snap = ProfileSnapshot::empty("Runtime");
    snap.proxies = p.proxies.clone();
    snap.default_proxy_id = p.default_proxy_id.clone();
    snap.rules = p.rules.clone();
    snap.dns_enabled = p.dns_enabled;
    snap.traffic_logging = p.traffic_logging;
    let data = crate::profile_store::export_pbprofile_json(&snap)?;
    transport.rpc("profile.replace", &[&data])
        .map_err(|e| format!("Profile replacement failed (requires updated Linux service): {e}"))?;
    Ok(())
}

// =============================================================================
// Windows add-before-delete atomic sync
// =============================================================================

#[derive(Debug, Clone, Default)]
pub struct WindowsAppliedState {
    pub proxy_ids: Vec<u32>,
    pub proxy_map: HashMap<String, u32>,
    pub rule_ids: Vec<u32>,
}

pub trait WindowsPipeTransport {
    fn add_proxy(
        &self,
        ptype: u32,
        host: &str,
        port: u16,
        user: Option<&str>,
        pass: Option<&str>,
        send_domain: bool,
    ) -> Result<u32, String>;
    fn delete_proxy(&self, id: u32) -> Result<(), String>;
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
    ) -> Result<u32, String>;
    fn disable_rule(&self, id: u32) -> Result<(), String>;
    fn rule_transaction(&self, mode: u32) -> Result<(), String>;
    fn set_traffic_logging(&self, enabled: bool) -> Result<(), String>;
}

/// Validates and applies proxies and rules on Windows using add-before-delete so that any
/// failure leaves the previous active configuration untouched in the service.
pub fn apply_windows_atomic<T: WindowsPipeTransport>(
    transport: &T,
    candidate: &SyncPayload,
    current: &WindowsAppliedState,
) -> Result<WindowsAppliedState, String> {
    validate_config(
        &candidate.proxies,
        candidate.default_proxy_id.as_deref(),
        &candidate.rules,
    )?;

    let mut new_proxy_map: HashMap<String, u32> = HashMap::new();
    let mut added_proxy_ids: Vec<u32> = Vec::new();
    let mut added_rule_ids: Vec<u32> = Vec::new();

    transport.rule_transaction(1)?;
    let rollback = |transport: &T, _rules: &[u32], proxies: &[u32]| -> Result<(), String> {
        let mut errs = Vec::new();
        if let Err(e) = transport.rule_transaction(3) { errs.push(e); }
        for &pid in proxies.iter().rev() {
            if let Err(e) = transport.delete_proxy(pid) {
                errs.push(format!("delete_proxy({pid}): {e}"));
            }
        }
        if errs.is_empty() {
            Ok(())
        } else {
            Err(errs.join("; "))
        }
    };

    // 1. Add ordinary proxies first
    for p in candidate
        .proxies
        .iter()
        .filter(|p| !p.proxy_type.eq_ignore_ascii_case("chain"))
    {
        let ptype = if p.proxy_type.eq_ignore_ascii_case("socks5") {
            1u32
        } else {
            0u32
        };
        let user = if p.username.is_empty() {
            None
        } else {
            Some(p.username.as_str())
        };
        let pass = if p.password.is_empty() {
            None
        } else {
            Some(p.password.as_str())
        };
        match transport.add_proxy(ptype, p.host.trim(), p.port, user, pass, p.send_domain) {
            Ok(id) if id > 0 => {
                new_proxy_map.insert(p.id.clone(), id);
                added_proxy_ids.push(id);
            }
            Ok(_) => {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Service rejected proxy '{}'", p.name),
                    rb,
                ));
            }
            Err(e) => {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Failed to add proxy '{}': {e}", p.name),
                    rb,
                ));
            }
        }
    }

    // 2. Add chain proxies (all hops guaranteed present in new_proxy_map)
    for p in candidate
        .proxies
        .iter()
        .filter(|p| p.proxy_type.eq_ignore_ascii_case("chain"))
    {
        let hops = match p.chain.as_ref() {
            Some(h) => h,
            None => {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Chain '{}' is missing hop list", p.name),
                    rb,
                ));
            }
        };
        let mut hop_ids = Vec::with_capacity(hops.len());
        for h in hops {
            match new_proxy_map.get(h) {
                Some(&hid) => hop_ids.push(hid.to_string()),
                None => {
                    let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                    return Err(format_win_rollback_err(
                        format!("Chain '{}' references missing hop proxy '{h}'", p.name),
                        rb,
                    ));
                }
            }
        }
        match transport.add_proxy(2, &hop_ids.join(","), 0, None, None, true) {
            Ok(id) if id > 0 => {
                new_proxy_map.insert(p.id.clone(), id);
                added_proxy_ids.push(id);
            }
            Ok(_) => {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Service rejected chain '{}'", p.name),
                    rb,
                ));
            }
            Err(e) => {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Failed to add chain '{}': {e}", p.name),
                    rb,
                ));
            }
        }
    }

    // 3. Add all new rules
    let def_cfg = resolve_default_proxy_id(&candidate.proxies, candidate.default_proxy_id.as_deref())
        .and_then(|id| new_proxy_map.get(id).copied())
        .unwrap_or(0);

    for (idx, r) in candidate.rules.iter().enumerate() {
        let rlabel = if r.name.trim().is_empty() {
            format!("#{}", idx + 1)
        } else {
            r.name.trim().to_string()
        };
        let proto = match r.protocol.trim().to_ascii_uppercase().as_str() {
            "TCP" => 0u32,
            "UDP" => 1u32,
            _ => 2u32,
        };
        let (action, cfg_id) = match r.action.trim() {
            "DIRECT" => (1u32, 0u32),
            "BLOCK" => (2u32, 0u32),
            "DEFAULT" => (0u32, def_cfg),
            id => match new_proxy_map.get(id) {
                Some(&mid) => (0u32, mid),
                None => {
                    let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                    return Err(format_win_rollback_err(
                        format!("Rule '{rlabel}' references unregistered proxy '{id}'"),
                        rb,
                    ));
                }
            },
        };
        let (hosts_str, domains_str) = split_hosts_and_domains(&r.target_hosts);
        let rid = match transport.add_rule(
            &r.process_names,
            &hosts_str,
            &r.target_ports,
            &domains_str,
            proto,
            action,
            cfg_id,
            r.include_localhost,
        ) {
            Ok(id) if id > 0 => id,
            Ok(_) => {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Service rejected rule '{rlabel}'"),
                    rb,
                ));
            }
            Err(e) => {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Failed to add rule '{rlabel}': {e}"),
                    rb,
                ));
            }
        };
        added_rule_ids.push(rid);
        if !r.enabled {
            if let Err(e) = transport.disable_rule(rid) {
                let rb = rollback(transport, &added_rule_ids, &added_proxy_ids);
                return Err(format_win_rollback_err(
                    format!("Failed to disable rule '{rlabel}': {e}"),
                    rb,
                ));
            }
        }
    }

    if let Err(e) = transport.set_traffic_logging(candidate.traffic_logging)
        .and_then(|_| transport.rule_transaction(2)) {
        return Err(format_win_rollback_err(e, rollback(transport, &added_rule_ids, &added_proxy_ids)));
    }
    // Publication retired all old rules under one exclusive lock. Keep IDs of
    // unreferenced proxies whose cleanup needs retrying on the next update.
    let mut retry = Vec::new();
    for &pid in current.proxy_ids.iter().rev() {
        if let Err(e) = transport.delete_proxy(pid) {
            eprintln!("ProxyBridge: cleanup of proxy {pid} deferred: {e}");
            retry.push(pid);
        }
    }
    retry.reverse();
    retry.extend(added_proxy_ids);
    let added_proxy_ids = retry;

    Ok(WindowsAppliedState {
        proxy_ids: added_proxy_ids,
        proxy_map: new_proxy_map,
        rule_ids: added_rule_ids,
    })
}

fn format_win_rollback_err(err: String, rb: Result<(), String>) -> String {
    match rb {
        Ok(()) => format!("{err}. Rolled back partial changes; previous configuration remains active."),
        Err(rb_err) => format!("{err}. CRITICAL: partial rollback also failed ({rb_err})."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn mk_proxy(id: &str, name: &str, ptype: &str, host: &str, port: u16) -> ProxyConfig {
        ProxyConfig {
            id: id.into(),
            name: name.into(),
            proxy_type: ptype.into(),
            host: host.into(),
            port,
            username: String::new(),
            password: String::new(),
            send_domain: true,
            chain: None,
            health: None,
        }
    }

    fn mk_chain(id: &str, name: &str, hops: Vec<&str>) -> ProxyConfig {
        ProxyConfig {
            id: id.into(),
            name: name.into(),
            proxy_type: "chain".into(),
            host: String::new(),
            port: 0,
            username: String::new(),
            password: String::new(),
            send_domain: true,
            chain: Some(hops.into_iter().map(String::from).collect()),
            health: None,
        }
    }

    fn mk_rule(id: &str, name: &str, action: &str, enabled: bool) -> ProxyRule {
        ProxyRule {
            id: id.into(),
            name: name.into(),
            process_names: "*".into(),
            target_hosts: "example.com".into(),
            target_ports: "443".into(),
            protocol: "TCP".into(),
            action: action.into(),
            enabled,
            include_localhost: false,
        }
    }

    struct MockLinux {
        calls: RefCell<Vec<String>>,
        next_id: RefCell<u32>,
        fail_on_call: RefCell<Option<(String, usize)>>,
        seen_counts: RefCell<HashMap<String, usize>>,
    }

    impl MockLinux {
        fn new() -> Self {
            Self {
                calls: RefCell::new(Vec::new()),
                next_id: RefCell::new(1),
                fail_on_call: RefCell::new(None),
                seen_counts: RefCell::new(HashMap::new()),
            }
        }
        fn fail_nth(&self, cmd: &str, n: usize) {
            *self.fail_on_call.borrow_mut() = Some((cmd.to_string(), n));
        }
    }

    impl LinuxBatchTransport for MockLinux {
        fn rpc(&self, cmd: &str, args: &[&str]) -> Result<Vec<String>, String> {
            self.calls
                .borrow_mut()
                .push(format!("{cmd}({})", args.join(",")));
            let mut counts = self.seen_counts.borrow_mut();
            let c = counts.entry(cmd.to_string()).or_insert(0);
            *c += 1;
            if let Some((ref fcmd, fnth)) = *self.fail_on_call.borrow() {
                if fcmd == cmd && *c == fnth {
                    return Err(format!("injected failure on {cmd} #{fnth}"));
                }
            }
            if cmd == "proxy.add" || cmd == "rule.add" {
                let mut id = self.next_id.borrow_mut();
                let out = *id;
                *id += 1;
                return Ok(vec![out.to_string()]);
            }
            Ok(vec![])
        }
    }

    #[test]
    fn rejects_chain_with_missing_hop_before_any_rpc() {
        let p1 = mk_proxy("p1", "A", "socks5", "127.0.0.1", 1080);
        let chain = mk_chain("c1", "BrokenChain", vec!["p1", "missing_hop"]);
        let payload = SyncPayload {
            proxies: vec![p1, chain],
            default_proxy_id: Some("p1".into()),
            rules: vec![],
            dns_enabled: true,
            traffic_logging: true,
        };
        let mock = MockLinux::new();
        let err = apply_linux_batch(&mock, &payload).unwrap_err();
        assert!(err.contains("missing_hop"));
        assert!(mock.calls.borrow().is_empty());
    }

    #[test]
    fn rejects_nested_chain_and_short_chain_and_dangling_rule() {
        let p1 = mk_proxy("p1", "A", "socks5", "127.0.0.1", 1080);
        let p2 = mk_proxy("p2", "B", "http", "127.0.0.1", 8080);
        let c1 = mk_chain("c1", "C1", vec!["p1", "p2"]);
        let c_nested = mk_chain("c2", "C2", vec!["c1", "p2"]);
        assert!(validate_config(&[p1.clone(), p2.clone(), c1, c_nested], None, &[]).is_err());

        let c_short = mk_chain("c_short", "Short", vec!["p1"]);
        assert!(validate_config(&[p1.clone(), c_short], None, &[]).is_err());

        let bad_rule = mk_rule("r1", "Bad", "nonexistent", true);
        assert!(validate_config(&[p1], None, &[bad_rule]).unwrap_err().contains("nonexistent"));
    }

    #[test]
    fn first_sync_failure_never_sends_destructive_fallback() {
        let cand = SyncPayload {
            proxies: vec![
                mk_proxy("p1", "New1", "socks5", "127.0.0.1", 1080),
                mk_proxy("p2", "New2", "http", "127.0.0.1", 8080),
                mk_chain("c1", "NewChain", vec!["p1", "p2"]),
            ],
            default_proxy_id: Some("p1".into()),
            rules: vec![
                mk_rule("r1", "Rule1", "c1", true),
                mk_rule("r2", "Rule2", "p2", true),
            ],
            dns_enabled: false,
            traffic_logging: false,
        };
        let mock = MockLinux::new();
        mock.fail_nth("profile.replace", 1);
        assert!(apply_linux_batch(&mock, &cand).unwrap_err().contains("injected failure"));
        let calls = mock.calls.borrow();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].starts_with("profile.replace("));
    }

    struct MockWin {
        log: RefCell<Vec<String>>,
        next_id: RefCell<u32>,
        fail_add_proxy_at: Option<usize>,
        fail_add_rule_at: Option<usize>,
        add_proxy_count: RefCell<usize>,
        add_rule_count: RefCell<usize>,
    }

    impl MockWin {
        fn new() -> Self {
            Self {
                log: RefCell::new(Vec::new()),
                next_id: RefCell::new(100),
                fail_add_proxy_at: None,
                fail_add_rule_at: None,
                add_proxy_count: RefCell::new(0),
                add_rule_count: RefCell::new(0),
            }
        }
    }

    impl WindowsPipeTransport for MockWin {
        fn add_proxy(&self, _t: u32, host: &str, _p: u16, _u: Option<&str>, _pw: Option<&str>, _sd: bool) -> Result<u32, String> {
            let mut c = self.add_proxy_count.borrow_mut();
            *c += 1;
            if self.fail_add_proxy_at == Some(*c) {
                return Err("pipe error on add_proxy".into());
            }
            let mut id = self.next_id.borrow_mut();
            let out = *id;
            *id += 1;
            self.log.borrow_mut().push(format!("add_proxy:{out}:{host}"));
            Ok(out)
        }
        fn delete_proxy(&self, id: u32) -> Result<(), String> {
            self.log.borrow_mut().push(format!("del_proxy:{id}"));
            Ok(())
        }
        fn add_rule(&self, _p: &str, _h: &str, _pt: &str, _d: &str, _pr: u32, _a: u32, _cfg: u32, _lh: bool) -> Result<u32, String> {
            let mut c = self.add_rule_count.borrow_mut();
            *c += 1;
            if self.fail_add_rule_at == Some(*c) {
                return Err("pipe error on add_rule".into());
            }
            let mut id = self.next_id.borrow_mut();
            let out = *id;
            *id += 1;
            self.log.borrow_mut().push(format!("add_rule:{out}"));
            Ok(out)
        }
        fn disable_rule(&self, id: u32) -> Result<(), String> {
            self.log.borrow_mut().push(format!("disable_rule:{id}"));
            Ok(())
        }
        fn rule_transaction(&self, id: u32) -> Result<(), String> {
            self.log.borrow_mut().push(format!("transaction:{id}"));
            Ok(())
        }
        fn set_traffic_logging(&self, _e: bool) -> Result<(), String> {
            Ok(())
        }
    }

    #[test]
    fn windows_add_before_delete_and_rollback_on_rule_failure() {
        let current = WindowsAppliedState {
            proxy_ids: vec![1],
            proxy_map: HashMap::from([("old".to_string(), 1)]),
            rule_ids: vec![10],
        };
        let cand = SyncPayload {
            proxies: vec![mk_proxy("p1", "New", "socks5", "127.0.0.1", 1080)],
            default_proxy_id: Some("p1".into()),
            rules: vec![
                mk_rule("r1", "R1", "p1", true),
                mk_rule("r2", "R2", "p1", true),
            ],
            dns_enabled: true,
            traffic_logging: true,
        };
        let mut mock = MockWin::new();
        mock.fail_add_rule_at = Some(2);
        let err = apply_windows_atomic(&mock, &cand, &current).unwrap_err();
        assert!(err.contains("Rolled back"));
        let log = mock.log.borrow();
        // Old rule 10 and old proxy 1 must NEVER be deleted on failure
        assert!(!log.iter().any(|l| l == "del_rule:10" || l == "del_proxy:1"));
        // New rule 101 and new proxy 100 MUST be rolled back
        assert!(log.iter().any(|l| l == "transaction:3"));
        assert!(!log.iter().any(|l| l == "transaction:2"));
        assert!(log.iter().any(|l| l == "del_proxy:100"));
    }

    #[test]
    fn windows_atomic_switch_adds_new_before_deleting_old() {
        let current = WindowsAppliedState {
            proxy_ids: vec![1],
            proxy_map: HashMap::from([("old".to_string(), 1)]),
            rule_ids: vec![10],
        };
        let cand = SyncPayload {
            proxies: vec![mk_proxy("p1", "New", "socks5", "127.0.0.1", 1080)],
            default_proxy_id: Some("p1".into()),
            rules: vec![mk_rule("r1", "R1", "p1", false)],
            dns_enabled: true,
            traffic_logging: true,
        };
        let mock = MockWin::new();
        let next = apply_windows_atomic(&mock, &cand, &current).unwrap();
        assert_eq!(next.proxy_ids.len(), 1);
        assert_eq!(next.rule_ids.len(), 1);
        let log = mock.log.borrow();
        let add_rule_pos = log.iter().position(|l| l.starts_with("add_rule:")).unwrap();
        let commit = log.iter().position(|l| l == "transaction:2").unwrap();
        let cleanup = log.iter().position(|l| l == "del_proxy:1").unwrap();
        assert!(add_rule_pos < commit && commit < cleanup);
    }
}
