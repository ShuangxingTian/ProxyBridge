// Core utility helpers: escaping, proxy URL parsing, rule matching, noise detection & aggregation

export function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function uid() {
  return 'id_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function nowTimeStr() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

// Default OS background direct-traffic noise patterns (view-level only, never alters routing)
export const DEFAULT_SYSTEM_NOISE = [
  'com.apple.mDNSResponder',
  'com.apple.mobileassetd',
  'com.apple.appstorecomponentsd',
  'com.apple.trustd',
  'com.apple.translationd',
  'com.apple.nsurlsessiond',
  'com.apple.cloudd',
  'System',
  'svchost.exe',
  'SearchHost.exe',
];

export function isSystemNoiseProcess(processName, mutedList = DEFAULT_SYSTEM_NOISE) {
  const lower = String(processName || '').toLowerCase();
  return mutedList.some((p) => lower === p.toLowerCase() || wildcardMatch(lower, p.toLowerCase()));
}

export function wildcardMatch(text, pattern) {
  if (!pattern || pattern.trim() === '' || pattern.trim() === '*') return true;
  const escaped = pattern.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.');
  try {
    return new RegExp('^' + escaped + '$', 'i').test(text);
  } catch {
    return false;
  }
}

function parseIpv4Bytes(text) {
  const parts = String(text || '').trim().split('.');
  if (parts.length !== 4) return null;
  const out = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function parseIpv6Bytes(text) {
  const raw = String(text || '').trim().toLowerCase();
  if (!raw.includes(':')) return null;
  const halves = raw.split('::');
  if (halves.length > 2) return null;
  const parseGroupList = (s) => {
    if (!s) return [];
    const tokens = s.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Bytes(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = parseGroupList(halves[0]);
  const right = halves.length === 2 ? parseGroupList(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;
  const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
  const groups = [...left, ...new Array(missing).fill(0), ...right];
  const bytes = [];
  for (const g of groups) {
    bytes.push((g >> 8) & 0xff, g & 0xff);
  }
  return bytes;
}

function parseIpBytes(text) {
  return parseIpv4Bytes(text) || parseIpv6Bytes(text);
}

function prefixEqual(a, b, bits) {
  if (!a || !b || a.length !== b.length) return false;
  if (!Number.isInteger(bits) || bits < 0 || bits > a.length * 8) return false;
  const whole = Math.floor(bits / 8);
  for (let i = 0; i < whole; i++) {
    if (a[i] !== b[i]) return false;
  }
  const rest = bits % 8;
  if (rest === 0) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return (a[whole] & mask) === (b[whole] & mask);
}

export function matchHostPattern(value, pattern) {
  const pat = String(pattern || '').trim();
  if (!pat || pat === '*') return true;
  const val = String(value || '').trim();
  if (pat.includes('/')) {
    const slash = pat.indexOf('/');
    const netStr = pat.slice(0, slash);
    const bitsStr = pat.slice(slash + 1);
    if (!/^\d+$/.test(bitsStr)) return false;
    const netBytes = parseIpBytes(netStr);
    const valBytes = parseIpBytes(val);
    if (!netBytes || !valBytes) return false;
    return prefixEqual(valBytes, netBytes, Number(bitsStr));
  }
  const patIp = parseIpBytes(pat);
  if (patIp) {
    const valIp = parseIpBytes(val);
    if (!valIp || valIp.length !== patIp.length) return false;
    return prefixEqual(valIp, patIp, patIp.length * 8);
  }
  if (pat.startsWith('*.') && val.toLowerCase() === pat.slice(2).toLowerCase()) {
    return true;
  }
  return wildcardMatch(val, pat);
}

export function matchPatternList(value, listStr) {
  if (!listStr || listStr.trim() === '' || listStr.trim() === '*') return true;
  const parts = listStr.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.some((pat) => {
    if (pat.includes('-') && /^\d+\s*-\s*\d+$/.test(pat)) {
      const [lo, hi] = pat.split('-').map((n) => parseInt(n.trim(), 10));
      const num = parseInt(value, 10);
      return !Number.isNaN(num) && lo <= hi && num >= lo && num <= hi;
    }
    return matchHostPattern(String(value || ''), pat);
  });
}

export function isHostnamePattern(hostsStr) {
  if (!hostsStr || hostsStr.trim() === '' || hostsStr.trim() === '*') return false;
  const parts = hostsStr.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  return parts.some((p) => /[a-zA-Z]/.test(p) && p !== 'localhost');
}

export function evaluateRuleMatch(rules, proxies, defaultProxyId, sample) {
  const { process = '', host = '', port = '', protocol = 'TCP' } = sample;
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (!r.enabled) continue;
    const protoOk = r.protocol === 'BOTH' || r.protocol.toUpperCase() === protocol.toUpperCase();
    if (!protoOk) continue;
    if (!matchPatternList(process, r.processNames)) continue;
    if (!matchPatternList(host, r.targetHosts)) continue;
    if (!matchPatternList(String(port), r.targetPorts)) continue;
    const route = resolveActionLabel(r.action, proxies, defaultProxyId);
    return { matched: true, index: i, rule: r, route };
  }
  return {
    matched: false,
    index: -1,
    rule: null,
    route: { kind: 'direct', label: 'DIRECT', proxy: null },
  };
}

export function resolveEffectiveDefaultProxy(proxies, defaultProxyId) {
  if (!proxies || proxies.length === 0) return null;
  return proxies.find((p) => p.id === defaultProxyId) || proxies[0];
}

export function proxyDisplayName(proxy) {
  if (!proxy) return '';
  if (proxy.type === 'chain') {
    const count = proxy.chain?.length || 0;
    return proxy.name ? `${proxy.name}` : `Chain (${count} hops)`;
  }
  const addr = `${proxy.host}:${proxy.port}`;
  return proxy.name ? `${proxy.name}` : `${proxy.type.toUpperCase()} ${addr}`;
}

export function resolveActionLabel(action, proxies, defaultProxyId) {
  if (action === 'BLOCK') return { kind: 'block', label: 'BLOCK', proxy: null };
  if (action === 'DIRECT') return { kind: 'direct', label: 'DIRECT', proxy: null };
  if (action === 'DEFAULT') {
    const eff = resolveEffectiveDefaultProxy(proxies, defaultProxyId);
    if (!eff) return { kind: 'direct', label: 'DIRECT', proxy: null };
    return { kind: 'proxy', label: proxyDisplayName(eff), proxy: eff };
  }
  const found = proxies.find((p) => p.id === action);
  if (!found) return { kind: 'direct', label: 'DIRECT', proxy: null };
  return { kind: 'proxy', label: proxyDisplayName(found), proxy: found };
}

// Parses socks5://user:pass@host:1080, http://host:8080, or host:port
export function parseProxyUrl(raw, fallbackType = 'socks5') {
  const str = String(raw || '').trim();
  if (!str) return null;
  let type = fallbackType;
  let rest = str;
  const schemeMatch = rest.match(/^(socks5h?|https?):\/\//i);
  if (schemeMatch) {
    const s = schemeMatch[1].toLowerCase();
    type = s.startsWith('socks5') ? 'socks5' : 'http';
    rest = rest.slice(schemeMatch[0].length);
  }
  rest = rest.replace(/\/.*$/, '');
  let username = '';
  let password = '';
  const atIdx = rest.lastIndexOf('@');
  if (atIdx !== -1) {
    const auth = rest.slice(0, atIdx);
    rest = rest.slice(atIdx + 1);
    const colon = auth.indexOf(':');
    if (colon !== -1) {
      username = decodeURIComponent(auth.slice(0, colon));
      password = decodeURIComponent(auth.slice(colon + 1));
    } else {
      username = decodeURIComponent(auth);
    }
  }
  let host = '';
  let portStr = '';
  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close === -1) return null;
    host = rest.slice(1, close);
    portStr = rest.slice(close + 1).replace(/^:/, '');
  } else {
    const lastColon = rest.lastIndexOf(':');
    if (lastColon === -1) return null;
    host = rest.slice(0, lastColon);
    portStr = rest.slice(lastColon + 1);
  }
  const port = Number(portStr);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { type, host, port, username, password };
}

// Collapse consecutive identical connections into a single row with repeat count
export function collapseTimelineConnections(items) {
  const out = [];
  for (const item of items) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.process === item.process &&
      prev.destination === item.destination &&
      prev.port === item.port &&
      prev.protocol === item.protocol &&
      prev.routeKind === item.routeKind &&
      prev.routeLabel === item.routeLabel
    ) {
      prev.repeatCount += 1;
      prev.latestTime = item.timestamp;
    } else {
      out.push({ ...item, repeatCount: 1, latestTime: item.timestamp });
    }
  }
  return out;
}

// Group connections by app/process for zero-spam grouped card view
export function groupConnectionsByApp(items) {
  const map = new Map();
  for (const item of items) {
    let g = map.get(item.process);
    if (!g) {
      g = {
        process: item.process,
        items: [],
        proxyCount: 0,
        directCount: 0,
        blockCount: 0,
        hosts: new Set(),
        latestTime: item.timestamp,
      };
      map.set(item.process, g);
    }
    g.items.push(item);
    if (item.routeKind === 'proxy') g.proxyCount++;
    else if (item.routeKind === 'block') g.blockCount++;
    else g.directCount++;
    if (g.hosts.size < 4) g.hosts.add(item.destination);
    g.latestTime = item.timestamp;
  }
  // Sort: apps with proxied/blocked hits first, then by total volume
  return Array.from(map.values()).sort((a, b) => {
    const aKey = (a.proxyCount + a.blockCount > 0 ? 1 : 0);
    const bKey = (b.proxyCount + b.blockCount > 0 ? 1 : 0);
    if (aKey !== bKey) return bKey - aKey;
    return b.items.length - a.items.length;
  });
}

export function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
