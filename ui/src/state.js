import { DEFAULT_SYSTEM_NOISE, resolveEffectiveDefaultProxy } from './utils.js';
import { setLocalePreference } from './i18n/index.js';

const PREFS_KEY = 'proxybridge_ui_prefs_v1';

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch { /* ignore */ }
}

const saved = loadPrefs();

export const store = {
  // Core domain state (populated from BridgeClient)
  version: '4.4.1',
  platform: 'macOS',
  engineStatus: 'running', // 'disconnected' | 'starting' | 'running' | 'stopped' | 'failed'
  engineConnected: true,
  engineError: null,
  engineEnabled: true,
  savingRouting: false,
  activeProfile: 'Default',
  profiles: ['Default'],
  proxies: [],
  defaultProxyId: null,
  rules: [],
  dnsEnabled: true,
  trafficLogging: true,
  autoClearLogs: true,
  logFilters: [],
  exitIpCheckEnabled: true,
  exitIpEndpoint: 'https://api.ip.sb/geoip',
  runAtStartup: false,
  runAtStartupSupported: true,
  closeToTray: true,
  storageNotices: [],
  connections: [],
  activityLogs: [],

  // UI Preferences (persisted locally)
  language: saved.language || 'zh-CN', // 'system' | 'zh-CN' | 'en'
  theme: saved.theme || 'light',       // 'system' | 'light' | 'dark'
  accent: saved.accent || 'warm',      // 'warm' | 'blue'
  sidebarExpanded: saved.sidebarExpanded ?? false,

  // Navigation & Inspector State
  activeNav: 'overview', // overview | connections | rules | proxies | activity | settings
  dashConnTab: 'focused', // 'focused' | 'unproxied'
  inspector: null,       // null | { type: 'connection'|'rule'|'proxy'|'chain'|'checker'|'logFilters', id?, data? }

  // Connections Anti-Noise View State (confirmed strategy defaults!)
  connSegment: 'focused',        // 'focused' (Proxy & Block) | 'all' | 'direct'
  connViewMode: 'timeline',      // 'timeline' | 'grouped'
  hideSystemNoise: saved.hideSystemNoise ?? true,
  mutedProcesses: Array.isArray(saved.mutedProcesses) ? saved.mutedProcesses : [...DEFAULT_SYSTEM_NOISE],
  connSearch: '',
  connPaused: false,
  connHoverFrozen: false,
  connQueued: [],
  selectedConnId: null,
  expandedAppGroups: new Set(),

  // Rules View State
  ruleSearch: '',
  ruleFilter: 'all', // all | proxy | direct | block
  selectedRuleIds: new Set(),

  // Proxies View State
  testingProxyIds: new Set(),
  testingAll: false,

  // Activity View State
  activitySearch: '',
  activityLevel: 'ALL', // ALL | INFO | WARN | ERROR

  // Listeners
  _listeners: new Set(),

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  },

  notify(scope = 'all') {
    this._listeners.forEach((fn) => fn(scope));
  },

  persistPrefs() {
    savePrefs({
      language: this.language,
      theme: this.theme,
      accent: this.accent,
      sidebarExpanded: this.sidebarExpanded,
      hideSystemNoise: this.hideSystemNoise,
      mutedProcesses: this.mutedProcesses,
    });
  },

  applyAppearance() {
    setLocalePreference(this.language);
    let resolvedTheme = this.theme;
    if (resolvedTheme === 'system') {
      resolvedTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.dataset.accent = this.accent;
  },

  get effectiveDefaultProxy() {
    return resolveEffectiveDefaultProxy(this.proxies, this.defaultProxyId);
  },
};
