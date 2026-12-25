import { evaluateRuleMatch, nowTimeStr, uid } from '../utils.js';

// Realistic interactive mock backend for standalone browser preview & UI development

const INITIAL_PROXIES = [
  {
    id: 'p_clash',
    name: 'Local Clash',
    type: 'socks5',
    host: '127.0.0.1',
    port: 7890,
    username: '',
    password: '',
    sendDomain: true,
    health: { status: 'ok', latencyMs: 14, udpSupported: true, exitIp: '45.142.120.88', exitRegion: '香港 HK', checkedAt: '23:06:10' },
  },
  {
    id: 'p_hk',
    name: 'HK Edge SOCKS5',
    type: 'socks5',
    host: 'hk-edge.internal.net',
    port: 1080,
    username: 'devuser',
    password: '••••••••',
    sendDomain: true,
    health: { status: 'ok', latencyMs: 36, udpSupported: true, exitIp: '103.88.46.19', exitRegion: '香港 HK', checkedAt: '23:06:10' },
  },
  {
    id: 'p_corp',
    name: 'Office HTTP Gateway',
    type: 'http',
    host: '10.20.0.5',
    port: 8080,
    username: '',
    password: '',
    sendDomain: true,
    health: { status: 'warn', latencyMs: 168, udpSupported: false, exitIp: '203.119.44.12', exitRegion: '新加坡 SG', checkedAt: '23:06:10' },
  },
  {
    id: 'p_chain_1',
    name: 'Office → HK Chain',
    type: 'chain',
    host: '',
    port: 0,
    username: '',
    password: '',
    sendDomain: true,
    chain: ['p_corp', 'p_hk'],
    health: { status: 'ok', latencyMs: 212, udpSupported: false, checkedAt: '23:06:10' },
  },
];

const INITIAL_RULES = [
  {
    id: 'r_lan',
    name: '局域网与私网直连 / LAN Direct',
    processNames: '*',
    targetHosts: '192.168.*; 10.*; 172.16.*',
    targetPorts: '*',
    protocol: 'BOTH',
    action: 'DIRECT',
    enabled: true,
    includeLocalhost: false,
  },
  {
    id: 'r_dev',
    name: '开发工具走代理 / Dev Tools',
    processNames: 'com.microsoft.VSCode; Cursor; git; curl',
    targetHosts: '*',
    targetPorts: '*',
    protocol: 'TCP',
    action: 'DEFAULT',
    enabled: true,
    includeLocalhost: false,
  },
  {
    id: 'r_chrome',
    name: 'Chrome 浏览器 / Google Chrome',
    processNames: 'com.google.Chrome; *chrome*',
    targetHosts: '*',
    targetPorts: '80; 443',
    protocol: 'BOTH',
    action: 'p_hk',
    enabled: true,
    includeLocalhost: false,
  },
  {
    id: 'r_tg',
    name: 'Telegram',
    processNames: 'ru.keepcoder.Telegram',
    targetHosts: '*',
    targetPorts: '*',
    protocol: 'BOTH',
    action: 'p_clash',
    enabled: true,
    includeLocalhost: false,
  },
  {
    id: 'r_telemetry',
    name: '拦截遥测上报 / Block Telemetry',
    processNames: 'telemetry-agent',
    targetHosts: '*.telemetry.example.com',
    targetPorts: '*',
    protocol: 'BOTH',
    action: 'BLOCK',
    enabled: true,
    includeLocalhost: false,
  },
  {
    id: 'r_corp',
    name: '内网链式转发 / Corp Chain',
    processNames: 'com.tinyspeck.slackmacgap',
    targetHosts: '*.corp.internal',
    targetPorts: '443',
    protocol: 'TCP',
    action: 'p_chain_1',
    enabled: false,
    includeLocalhost: false,
  },
];

const MOCK_PROFILES = {
  Default: {
    proxies: structuredClone(INITIAL_PROXIES),
    defaultProxyId: 'p_clash',
    rules: structuredClone(INITIAL_RULES),
    dnsEnabled: true,
    trafficLogging: true,
    autoClearLogs: true,
    logFilters: [],
  },
  'Work Office': {
    proxies: structuredClone(INITIAL_PROXIES.slice(0, 3)),
    defaultProxyId: 'p_corp',
    rules: structuredClone(INITIAL_RULES.slice(0, 3)),
    dnsEnabled: true,
    trafficLogging: true,
    autoClearLogs: true,
    logFilters: [
      { id: 'lf_1', include: false, process: '*mDNS*', destination: '*', port: '*', proto: 'UDP', action: 'DIRECT' },
    ],
  },
  'Clean Sandbox': {
    proxies: [],
    defaultProxyId: null,
    rules: [],
    dnsEnabled: true,
    trafficLogging: true,
    autoClearLogs: true,
    logFilters: [],
  },
};

export const MOCK_RUNNING_APPS = [
  { name: 'Google Chrome', process: 'com.google.Chrome', pid: 4128 },
  { name: 'Visual Studio Code', process: 'com.microsoft.VSCode', pid: 6301 },
  { name: 'Cursor', process: 'Cursor', pid: 7210 },
  { name: 'Safari', process: 'com.apple.Safari', pid: 2904 },
  { name: 'Telegram', process: 'ru.keepcoder.Telegram', pid: 5512 },
  { name: 'Docker Desktop', process: 'com.docker.docker', pid: 3482 },
  { name: 'Slack', process: 'com.tinyspeck.slackmacgap', pid: 8190 },
  { name: 'Steam', process: 'com.valvesoftware.steam', pid: 9012 },
  { name: 'git (CLI)', process: 'git', pid: 14820 },
  { name: 'curl (CLI)', process: 'curl', pid: 15002 },
];

const TRAFFIC_POOL = [
  { process: 'com.microsoft.VSCode', destination: 'api.github.com', port: '443', protocol: 'TCP' },
  { process: 'Cursor', destination: 'api.anthropic.com', port: '443', protocol: 'TCP' },
  { process: 'com.google.Chrome', destination: 'github.com', port: '443', protocol: 'TCP' },
  { process: 'com.google.Chrome', destination: 'claude.ai', port: '443', protocol: 'UDP' },
  { process: 'git', destination: 'github.com', port: '22', protocol: 'TCP' },
  { process: 'curl', destination: 'registry.npmjs.org', port: '443', protocol: 'TCP' },
  { process: 'ru.keepcoder.Telegram', destination: '149.154.167.91', port: '443', protocol: 'TCP' },
  { process: 'telemetry-agent', destination: 'metrics.telemetry.example.com', port: '443', protocol: 'TCP' },
  // Direct user apps (useful to inspect under Direct Only)
  { process: 'com.apple.Safari', destination: '192.168.1.1', port: '80', protocol: 'TCP' },
  { process: 'com.docker.docker', destination: 'hub.docker.com', port: '443', protocol: 'TCP' },
  { process: 'com.valvesoftware.steam', destination: '162.254.197.42', port: '27015', protocol: 'UDP' },
  // High-frequency OS background noise (demonstrates why Direct traffic spams!)
  { process: 'com.apple.mDNSResponder', destination: '224.0.0.251', port: '5353', protocol: 'UDP' },
  { process: 'com.apple.mobileassetd', destination: '17.253.18.199', port: '443', protocol: 'TCP' },
  { process: 'com.apple.appstorecomponentsd', destination: '23.205.88.162', port: '443', protocol: 'TCP' },
  { process: 'com.apple.trustd', destination: 'ocsp2.apple.com', port: '80', protocol: 'TCP' },
  { process: 'com.apple.cloudd', destination: 'gateway.icloud.com', port: '443', protocol: 'TCP' },
];

export function createMockBridge() {
  let activeProfile = 'Default';
  let engineEnabled = true;
  let runAtStartup = false;
  let closeToTray = true;
  let exitIpCheckEnabled = true;
  let exitIpEndpoint = 'https://api.ip.sb/geoip';
  let connSeq = 100;
  let actSeq = 1;
  const listeners = new Set();

  function emit(event, payload) {
    listeners.forEach((fn) => fn(event, payload));
  }

  function current() {
    return MOCK_PROFILES[activeProfile];
  }

  function buildConn(sample, offsetSec = 0) {
    const p = current();
    const d = new Date(Date.now() - offsetSec * 1000);
    const ts = [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0')).join(':');
    if (!engineEnabled) {
      return {
        id: ++connSeq,
        timestamp: ts,
        ...sample,
        routeKind: 'direct',
        routeLabel: 'DIRECT (Paused)',
        matchedRuleId: null,
        matchedRuleName: null,
      };
    }
    const res = evaluateRuleMatch(p.rules, p.proxies, p.defaultProxyId, {
      process: sample.process,
      host: sample.destination,
      port: sample.port,
      protocol: sample.protocol,
    });
    return {
      id: ++connSeq,
      timestamp: ts,
      ...sample,
      routeKind: res.route.kind,
      routeLabel: res.route.label,
      matchedRuleId: res.rule?.id || null,
      matchedRuleName: res.rule ? (res.rule.name || `#${res.index + 1}`) : null,
    };
  }

  // Seed realistic initial history (including direct noise so the anti-noise filter shines immediately)
  const initialConnections = [];
  const seedOrder = [0, 11, 11, 12, 1, 13, 2, 11, 7, 14, 3, 12, 8, 9, 4, 11, 15, 5, 6, 10, 11, 13, 1, 2];
  seedOrder.forEach((idx, i) => {
    initialConnections.push(buildConn(TRAFFIC_POOL[idx], (seedOrder.length - i) * 3));
  });

  const activityLogs = [
    { id: ++actSeq, timestamp: '23:01:12', level: 'INFO', message: 'ProxyBridge Transparent Proxy Extension activated (macOS 15+ NEProvider)' },
    { id: ++actSeq, timestamp: '23:01:13', level: 'INFO', message: 'System DNS proxy attached — domain matching and remote DNS enabled' },
    { id: ++actSeq, timestamp: '23:01:13', level: 'INFO', message: 'Loaded profile "Default" (4 proxies, 6 rules)' },
    { id: ++actSeq, timestamp: '23:04:40', level: 'WARN', message: 'Office HTTP Gateway (10.20.0.5:8080) latency elevated: 168 ms' },
    { id: ++actSeq, timestamp: '23:05:18', level: 'INFO', message: 'Rule sync complete: 5 active rules pushed to packet engine' },
  ];

  // Periodic realistic traffic generator
  setInterval(() => {
    const p = current();
    if (!p.trafficLogging) return;
    // Skew towards OS background noise (65%) vs real user traffic (35%) to mirror real machines
    const pickNoise = Math.random() < 0.62;
    const sample = pickNoise
      ? TRAFFIC_POOL[11 + Math.floor(Math.random() * 5)]
      : TRAFFIC_POOL[Math.floor(Math.random() * 11)];
    emit('connection', buildConn(sample, 0));
  }, 2200);

  return {
    mode: 'mock',
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async getInitialState() {
      const p = current();
      return {
        version: '3.2.0',
        platform: 'macOS (Mock Preview)',
        engineStatus: engineEnabled ? 'running' : 'stopped',
        engineConnected: true,
        engineError: null,
        engineEnabled,
        activeProfile,
        profiles: Object.keys(MOCK_PROFILES),
        proxies: structuredClone(p.proxies),
        defaultProxyId: p.defaultProxyId,
        rules: structuredClone(p.rules),
        dnsEnabled: p.dnsEnabled,
        trafficLogging: p.trafficLogging,
        autoClearLogs: p.autoClearLogs,
        logFilters: structuredClone(p.logFilters),
        exitIpCheckEnabled,
        exitIpEndpoint,
        runAtStartup,
        runAtStartupSupported: true,
        closeToTray,
        storageNotices: [],
        connections: initialConnections,
        activityLogs,
      };
    },
    async refreshEngineStatus() {
      return {
        engineStatus: engineEnabled ? 'running' : 'stopped',
        engineConnected: true,
        engineError: null,
        engineEnabled,
      };
    },
    async setEngineEnabled(enabled) {
      engineEnabled = enabled;
      const entry = {
        id: ++actSeq,
        timestamp: nowTimeStr(),
        level: enabled ? 'INFO' : 'WARN',
        message: enabled ? 'Proxy routing resumed' : 'Proxy routing paused — all connections bypassed to DIRECT',
      };
      activityLogs.push(entry);
      emit('activity', entry);
      return {
        engineStatus: engineEnabled ? 'running' : 'stopped',
        engineConnected: true,
        engineError: null,
        engineEnabled,
      };
    },
    async updateSetting(key, value) {
      const p = current();
      if (key === 'dnsEnabled') p.dnsEnabled = value;
      if (key === 'trafficLogging') p.trafficLogging = value;
      if (key === 'autoClearLogs') p.autoClearLogs = value;
      if (key === 'exitIpCheckEnabled') exitIpCheckEnabled = Boolean(value);
      if (key === 'exitIpEndpoint') exitIpEndpoint = String(value || 'https://api.ip.sb/geoip');
      if (key === 'runAtStartup') runAtStartup = value;
      if (key === 'closeToTray') closeToTray = value;
      const entry = {
        id: ++actSeq,
        timestamp: nowTimeStr(),
        level: 'INFO',
        message: `Updated setting ${key} = ${String(value)}`,
      };
      activityLogs.push(entry);
      emit('activity', entry);
      return { ok: true };
    },
    async switchProfile(name) {
      if (!MOCK_PROFILES[name]) return null;
      activeProfile = name;
      const p = current();
      const entry = {
        id: ++actSeq,
        timestamp: nowTimeStr(),
        level: 'INFO',
        message: `Switched profile to "${name}" (${p.proxies.length} proxies, ${p.rules.length} rules)`,
      };
      activityLogs.push(entry);
      emit('activity', entry);
      return {
        activeProfile,
        profiles: Object.keys(MOCK_PROFILES),
        proxies: structuredClone(p.proxies),
        defaultProxyId: p.defaultProxyId,
        rules: structuredClone(p.rules),
        dnsEnabled: p.dnsEnabled,
        trafficLogging: p.trafficLogging,
        autoClearLogs: p.autoClearLogs,
        logFilters: structuredClone(p.logFilters),
      };
    },
    async createProfile(name, duplicateFrom = null) {
      const clean = name.trim();
      if (!clean || MOCK_PROFILES[clean]) return null;
      if (duplicateFrom && MOCK_PROFILES[duplicateFrom]) {
        MOCK_PROFILES[clean] = structuredClone(MOCK_PROFILES[duplicateFrom]);
      } else {
        MOCK_PROFILES[clean] = {
          proxies: [],
          defaultProxyId: null,
          rules: [],
          dnsEnabled: true,
          trafficLogging: true,
          autoClearLogs: true,
          logFilters: [],
        };
      }
      return this.switchProfile(clean);
    },
    async renameProfile(oldName, newName) {
      const clean = newName.trim();
      if (!clean || !MOCK_PROFILES[oldName] || MOCK_PROFILES[clean]) return null;
      MOCK_PROFILES[clean] = MOCK_PROFILES[oldName];
      delete MOCK_PROFILES[oldName];
      if (activeProfile === oldName) activeProfile = clean;
      return { activeProfile, profiles: Object.keys(MOCK_PROFILES) };
    },
    async deleteProfile(name) {
      const keys = Object.keys(MOCK_PROFILES);
      if (keys.length <= 1 || !MOCK_PROFILES[name]) return null;
      delete MOCK_PROFILES[name];
      const next = Object.keys(MOCK_PROFILES)[0];
      return this.switchProfile(next);
    },
    async saveRules(rules) {
      current().rules = structuredClone(rules);
      const entry = {
        id: ++actSeq,
        timestamp: nowTimeStr(),
        level: 'INFO',
        message: `Synced ${rules.length} rules to engine (${rules.filter((r) => r.enabled).length} active)`,
      };
      activityLogs.push(entry);
      emit('activity', entry);
      return { ok: true };
    },
    async saveProxies(proxies, defaultProxyId) {
      current().proxies = structuredClone(proxies);
      current().defaultProxyId = defaultProxyId;
      return { ok: true };
    },
    async saveLogFilters(filters) {
      current().logFilters = structuredClone(filters);
      return { ok: true };
    },
    async testProxy(proxy, targetHost = 'www.google.com', targetPort = 80, options = {}) {
      const checkExitIp = options.checkExitIp ?? exitIpCheckEnabled;
      await new Promise((r) => setTimeout(r, 380 + Math.random() * 420));
      const isSocks = proxy.type === 'socks5';
      const unreachable = proxy.host.includes('dead') || proxy.host.includes('fail');
      if (unreachable) {
        return {
          status: 'error',
          latencyMs: null,
          udpSupported: false,
          exitIp: null,
          exitRegion: null,
          checkedAt: nowTimeStr(),
          steps: [
            { key: 'step1', ok: false, detail: `Could not connect to ${proxy.host}:${proxy.port} (timeout)` },
            { key: 'step2', ok: false, detail: 'Skipped — proxy unreachable' },
            { key: 'step3', ok: false, detail: '—' },
            ...(isSocks ? [{ key: 'step4', ok: false, detail: '—' }] : []),
            ...(checkExitIp ? [{ key: 'step5', ok: false, detail: '—' }] : []),
          ],
        };
      }
      const base = proxy.host === '127.0.0.1' ? 12 : proxy.type === 'http' ? 140 : 34;
      const ms = Math.round(base + Math.random() * 28);
      const status = ms > 150 ? 'warn' : 'ok';
      const exitMap = {
        p_clash: { ip: '45.142.120.88', region: '香港 HK' },
        p_hk: { ip: '103.88.46.19', region: '香港 HK' },
        p_corp: { ip: '203.119.44.12', region: '新加坡 SG' },
      };
      const exit = exitMap[proxy.id] || {
        ip: proxy.health?.exitIp || `198.51.100.${20 + (proxy.port % 200)}`,
        region: proxy.health?.exitRegion || '日本 JP',
      };
      return {
        status,
        latencyMs: ms,
        udpSupported: isSocks,
        exitIp: checkExitIp ? exit.ip : null,
        exitRegion: checkExitIp ? exit.region : null,
        checkedAt: nowTimeStr(),
        steps: [
          { key: 'step1', ok: true, detail: `TCP connected to ${proxy.host}:${proxy.port} (${Math.max(4, Math.round(ms * 0.45))} ms)` },
          { key: 'step2', ok: true, detail: `HTTP/1.1 200 OK via ${proxy.type.toUpperCase()} → ${targetHost}:${targetPort}` },
          { key: 'step3', ok: true, detail: `${ms} ms round-trip` },
          ...(isSocks
            ? [{ key: 'step4', ok: true, detail: `UDP ASSOCIATE granted (relay ${proxy.host}:${proxy.port})` }]
            : [{ key: 'step4', ok: false, detail: 'HTTP proxies carry TCP only (UDP falls back to Direct)' }]),
          ...(checkExitIp ? [{ key: 'step5', ok: true, detail: `${exit.region} · ${exit.ip}` }] : []),
        ],
      };
    },
    async listRunningApps() {
      return MOCK_RUNNING_APPS;
    },
    async pickAppFile() {
      return { name: 'Safari', patterns: ['com.apple.Safari', '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/*'] };
    },
    async clearConnections() {
      return { ok: true };
    },
    async clearActivityLogs() {
      return { ok: true };
    },
    async importProfileData(jsonString) {
      try {
        const obj = JSON.parse(jsonString);
        const name = (obj.name || 'Imported').trim() || 'Imported';
        MOCK_PROFILES[name] = {
          proxies: obj.proxies || obj.proxyConfigs || [],
          defaultProxyId: obj.defaultProxyId || null,
          rules: obj.rules || obj.proxyRules || [],
          dnsEnabled: obj.dnsEnabled ?? true,
          trafficLogging: obj.trafficLogging ?? obj.trafficLoggingEnabled ?? true,
          autoClearLogs: obj.autoClearLogs ?? obj.logAutoClear ?? true,
          logFilters: obj.logFilters || [],
        };
        return this.switchProfile(name);
      } catch {
        return null;
      }
    },
    async checkUpdates() {
      await new Promise((r) => setTimeout(r, 450));
      return { isUpdateAvailable: false, latestVersion: '3.2.0' };
    },
  };
}
