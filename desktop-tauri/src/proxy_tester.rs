use crate::models::{ProxyConfig, ProxyTestResult, ProxyTestStep};
use chrono::Local;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

const DEFAULT_EXIT_ENDPOINT: &str = "https://api.ip.sb/geoip";

fn now_hms() -> String {
    Local::now().format("%H:%M:%S").to_string()
}

pub fn test_proxy(
    config: &ProxyConfig,
    target_host: &str,
    target_port: u16,
    check_exit_ip: bool,
    exit_ip_endpoint: &str,
) -> ProxyTestResult {
    let checked_at = now_hms();
    let is_socks5 = config.proxy_type.eq_ignore_ascii_case("socks5");
    let has_auth = !config.username.is_empty() && !config.password.is_empty();
    let target = target_host.trim();
    let mut steps = Vec::new();

    // Step 1: Connect to proxy server
    let Some((mut stream, connect_ms)) = open_tcp(&config.host, config.port, 5) else {
        steps.push(ProxyTestStep {
            key: "step1".into(),
            ok: false,
            detail: format!("Could not connect to {}:{}", config.host, config.port),
        });
        steps.push(ProxyTestStep {
            key: "step2".into(),
            ok: false,
            detail: "Skipped — proxy unreachable".into(),
        });
        steps.push(ProxyTestStep {
            key: "step3".into(),
            ok: false,
            detail: "—".into(),
        });
        if is_socks5 {
            steps.push(ProxyTestStep {
                key: "step4".into(),
                ok: false,
                detail: "—".into(),
            });
        }
        if check_exit_ip {
            steps.push(ProxyTestStep {
                key: "step5".into(),
                ok: false,
                detail: "—".into(),
            });
        }
        return ProxyTestResult {
            status: "error".into(),
            latency_ms: None,
            udp_supported: false,
            exit_ip: None,
            exit_region: None,
            checked_at,
            steps,
        };
    };

    steps.push(ProxyTestStep {
        key: "step1".into(),
        ok: true,
        detail: format!(
            "TCP connected to {}:{} ({} ms)",
            config.host, config.port, connect_ms
        ),
    });

    // Step 2: Tunnel through proxy to target
    let (connected, step2_detail) = if is_socks5 {
        match socks5_handshake(&mut stream, config, has_auth) {
            Ok(()) => match socks5_connect(&mut stream, target, target_port) {
                Ok(()) => {
                    let req = format!(
                        "GET / HTTP/1.0\r\nHost: {}\r\nConnection: close\r\n\r\n",
                        target
                    );
                    let _ = stream.write_all(req.as_bytes());
                    let mut buf = [0u8; 512];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let first = String::from_utf8_lossy(&buf[..n])
                        .lines()
                        .next()
                        .unwrap_or("connected")
                        .to_string();
                    (
                        true,
                        format!("{} via SOCKS5 → {}:{}", first, target, target_port),
                    )
                }
                Err(reason) => (false, format!("SOCKS5 CONNECT failed: {}", reason)),
            },
            Err(reason) => (false, format!("SOCKS5 handshake failed: {}", reason)),
        }
    } else {
        match http_connect(&mut stream, config, target, target_port) {
            Ok(line) => (
                true,
                format!("{} via HTTP → {}:{}", line, target, target_port),
            ),
            Err(line) => (false, format!("HTTP CONNECT failed: {}", line)),
        }
    };
    drop(stream);

    steps.push(ProxyTestStep {
        key: "step2".into(),
        ok: connected,
        detail: step2_detail,
    });

    // Step 3: Fresh latency measurement
    let latency_ms = open_tcp(&config.host, config.port, 5).map(|(_, ms)| ms);
    steps.push(match latency_ms {
        Some(ms) => ProxyTestStep {
            key: "step3".into(),
            ok: true,
            detail: format!("{} ms round-trip", ms),
        },
        None => ProxyTestStep {
            key: "step3".into(),
            ok: false,
            detail: "Could not measure latency".into(),
        },
    });

    // Step 4: SOCKS5 UDP ASSOCIATE support
    let mut udp_supported = false;
    if is_socks5 {
        if let Some((mut s4, _)) = open_tcp(&config.host, config.port, 5) {
            if socks5_handshake(&mut s4, config, has_auth).is_ok() {
                match socks5_udp_associate(&mut s4) {
                    Ok(relay) => {
                        udp_supported = true;
                        steps.push(ProxyTestStep {
                            key: "step4".into(),
                            ok: true,
                            detail: format!("UDP ASSOCIATE granted (relay {})", relay),
                        });
                    }
                    Err(reason) => steps.push(ProxyTestStep {
                        key: "step4".into(),
                        ok: false,
                        detail: format!("UDP ASSOCIATE rejected: {}", reason),
                    }),
                }
            } else {
                steps.push(ProxyTestStep {
                    key: "step4".into(),
                    ok: false,
                    detail: "Handshake failed".into(),
                });
            }
        } else {
            steps.push(ProxyTestStep {
                key: "step4".into(),
                ok: false,
                detail: "Could not connect to proxy".into(),
            });
        }
    } else {
        steps.push(ProxyTestStep {
            key: "step4".into(),
            ok: false,
            detail: "HTTP proxies carry TCP only (UDP falls back to Direct)".into(),
        });
    }

    // Step 5: Optional Exit IP & Region check (only on explicit user click)
    let mut exit_ip = None;
    let mut exit_region = None;
    if check_exit_ip {
        if connected {
            let endpoint = if exit_ip_endpoint.trim().is_empty() {
                DEFAULT_EXIT_ENDPOINT
            } else {
                exit_ip_endpoint.trim()
            };
            match fetch_exit_ip_http_via_proxy(config, endpoint) {
                Some((ip, region)) => {
                    let display = match &region {
                        Some(r) => format!("{} · {}", r, ip),
                        None => ip.clone(),
                    };
                    exit_ip = Some(ip);
                    exit_region = region;
                    steps.push(ProxyTestStep {
                        key: "step5".into(),
                        ok: true,
                        detail: display,
                    });
                }
                None => steps.push(ProxyTestStep {
                    key: "step5".into(),
                    ok: false,
                    detail: format!("Configure an HTTP endpoint or verify proxy supports {}", endpoint),
                }),
            }
        } else {
            steps.push(ProxyTestStep {
                key: "step5".into(),
                ok: false,
                detail: "Skipped — tunnel failed".into(),
            });
        }
    }

    let status = if !connected {
        "error"
    } else if latency_ms.unwrap_or(0) > 150 {
        "warn"
    } else {
        "ok"
    };

    ProxyTestResult {
        status: status.into(),
        latency_ms,
        udp_supported,
        exit_ip,
        exit_region,
        checked_at,
        steps,
    }
}

fn open_tcp(host: &str, port: u16, timeout_secs: u64) -> Option<(TcpStream, u32)> {
    let addr = format!("{}:{}", host, port).to_socket_addrs().ok()?.next()?;
    let timeout = Duration::from_secs(timeout_secs);
    let start = Instant::now();
    let stream = TcpStream::connect_timeout(&addr, timeout).ok()?;
    let ms = start.elapsed().as_millis() as u32;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    Some((stream, ms))
}

fn socks5_handshake(stream: &mut TcpStream, config: &ProxyConfig, has_auth: bool) -> Result<(), String> {
    let greeting: &[u8] = if has_auth {
        &[0x05, 0x02, 0x00, 0x02]
    } else {
        &[0x05, 0x01, 0x00]
    };
    stream.write_all(greeting).map_err(|e| e.to_string())?;
    let mut resp = [0u8; 2];
    stream.read_exact(&mut resp).map_err(|e| e.to_string())?;
    if resp[0] != 0x05 {
        return Err("invalid SOCKS5 version".into());
    }
    match resp[1] {
        0x00 => Ok(()),
        0x02 => {
            let u = config.username.as_bytes();
            let p = config.password.as_bytes();
            if u.len() > 255 || p.len() > 255 {
                return Err("credentials too long".into());
            }
            let mut req = Vec::with_capacity(3 + u.len() + p.len());
            req.push(0x01);
            req.push(u.len() as u8);
            req.extend_from_slice(u);
            req.push(p.len() as u8);
            req.extend_from_slice(p);
            stream.write_all(&req).map_err(|e| e.to_string())?;
            let mut ar = [0u8; 2];
            stream.read_exact(&mut ar).map_err(|e| e.to_string())?;
            if ar[1] == 0x00 {
                Ok(())
            } else {
                Err("authentication rejected".into())
            }
        }
        _ => Err("unsupported auth method".into()),
    }
}

fn socks5_connect(stream: &mut TcpStream, host: &str, port: u16) -> Result<(), String> {
    let hb = host.as_bytes();
    let len = hb.len().min(255);
    let mut req = Vec::with_capacity(7 + len);
    req.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, len as u8]);
    req.extend_from_slice(&hb[..len]);
    req.push((port >> 8) as u8);
    req.push((port & 0xFF) as u8);
    stream.write_all(&req).map_err(|e| e.to_string())?;
    let mut head = [0u8; 4];
    stream.read_exact(&mut head).map_err(|e| e.to_string())?;
    if head[0] != 0x05 || head[1] != 0x00 {
        return Err(format!("REP=0x{:02x}", head[1]));
    }
    let _ = read_bound_addr(stream, head[3])?;
    Ok(())
}

fn socks5_udp_associate(stream: &mut TcpStream) -> Result<String, String> {
    let req = [0x05u8, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
    stream.write_all(&req).map_err(|e| e.to_string())?;
    let mut head = [0u8; 4];
    stream.read_exact(&mut head).map_err(|e| e.to_string())?;
    if head[0] != 0x05 || head[1] != 0x00 {
        return Err(format!("REP=0x{:02x}", head[1]));
    }
    read_bound_addr(stream, head[3])
}

fn read_bound_addr(stream: &mut TcpStream, atyp: u8) -> Result<String, String> {
    let host = match atyp {
        0x01 => {
            let mut a = [0u8; 4];
            stream.read_exact(&mut a).map_err(|e| e.to_string())?;
            format!("{}.{}.{}.{}", a[0], a[1], a[2], a[3])
        }
        0x04 => {
            let mut a = [0u8; 16];
            stream.read_exact(&mut a).map_err(|e| e.to_string())?;
            let mut parts = Vec::with_capacity(8);
            for i in (0..16).step_by(2) {
                parts.push(format!("{:x}", u16::from_be_bytes([a[i], a[i + 1]])));
            }
            parts.join(":")
        }
        0x03 => {
            let mut l = [0u8; 1];
            stream.read_exact(&mut l).map_err(|e| e.to_string())?;
            let mut d = vec![0u8; l[0] as usize];
            stream.read_exact(&mut d).map_err(|e| e.to_string())?;
            String::from_utf8_lossy(&d).to_string()
        }
        _ => return Err("bad address type".into()),
    };
    let mut p = [0u8; 2];
    stream.read_exact(&mut p).map_err(|e| e.to_string())?;
    Ok(format!("{}:{}", host, u16::from_be_bytes(p)))
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 0x3F) as usize] as char } else { '=' });
    }
    out
}

fn http_connect(stream: &mut TcpStream, config: &ProxyConfig, host: &str, port: u16) -> Result<String, String> {
    let target = if host.contains(':') { format!("[{}]", host) } else { host.to_string() };
    let mut req = format!("CONNECT {}:{} HTTP/1.1\r\nHost: {}:{}\r\n", target, port, target, port);
    if !config.username.is_empty() && !config.password.is_empty() {
        let cred = base64_encode(format!("{}:{}", config.username, config.password).as_bytes());
        req.push_str(&format!("Proxy-Authorization: Basic {}\r\n", cred));
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 1024];
    let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
    let resp = String::from_utf8_lossy(&buf[..n]);
    let first = resp.lines().next().unwrap_or("no response").to_string();
    if first.contains(" 200") {
        Ok(first)
    } else {
        Err(first)
    }
}

// Lightweight exit IP lookup over HTTP through the proxy (zero extra TLS dependency in core binary).
fn fetch_exit_ip_http_via_proxy(config: &ProxyConfig, endpoint: &str) -> Option<(String, Option<String>)> {
    let (scheme_stripped, _) = if let Some(rest) = endpoint.strip_prefix("http://") {
        (rest, 80u16)
    } else if let Some(rest) = endpoint.strip_prefix("https://") {
        // Fallback to plain HTTP ip-api/ip.sb isn't guaranteed for arbitrary HTTPS endpoints without TLS;
        // try direct http://ip-api.com/json when the default HTTPS endpoint is passed, or parse plain HTTP endpoints.
        if endpoint == DEFAULT_EXIT_ENDPOINT {
            ("ip-api.com/json", 80u16)
        } else {
            (rest, 80u16)
        }
    } else {
        (endpoint, 80u16)
    };
    let (host_port, path) = match scheme_stripped.find('/') {
        Some(idx) => (&scheme_stripped[..idx], &scheme_stripped[idx..]),
        None => (scheme_stripped, "/"),
    };
    let (host, port) = match host_port.rsplit_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().unwrap_or(80)),
        None => (host_port, 80),
    };

    let (mut stream, _) = open_tcp(&config.host, config.port, 5)?;
    let has_auth = !config.username.is_empty() && !config.password.is_empty();
    if config.proxy_type.eq_ignore_ascii_case("socks5") {
        socks5_handshake(&mut stream, config, has_auth).ok()?;
        socks5_connect(&mut stream, host, port).ok()?;
    } else {
        http_connect(&mut stream, config, host, port).ok()?;
    }
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: ProxyBridge\r\nConnection: close\r\n\r\n",
        path, host
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut raw = Vec::new();
    let _ = stream.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw);
    let body = text.split("\r\n\r\n").nth(1).unwrap_or(&text);
    let json: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
    let ip = json
        .get("ip")
        .or_else(|| json.get("query"))
        .and_then(|v| v.as_str())?
        .to_string();
    let code = json
        .get("country_code")
        .or_else(|| json.get("countryCode"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let country = json
        .get("country")
        .or_else(|| json.get("regionName"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let region = if !country.is_empty() && !code.is_empty() && country != code {
        Some(format!("{} {}", country, code))
    } else if !country.is_empty() {
        Some(country.to_string())
    } else if !code.is_empty() {
        Some(code.to_string())
    } else {
        None
    };
    Some((ip, region))
}
