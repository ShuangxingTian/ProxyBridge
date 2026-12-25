import { createMockBridge } from './mockBridge.js';

/**
 * Unified BridgeClient adapter.
 * Auto-detects runtime host:
 *   1) macOS WKWebView host (window.webkit.messageHandlers.proxybridge)
 *   2) Windows / Linux Tauri v2 host (window.__TAURI_INTERNALS__)
 *   3) Standalone browser preview (mockBridge)
 */
function createNativeBridge(kind) {
  const listeners = new Set();
  const pending = new Map();
  let reqId = 1;

  // Host shells call window.__PROXYBRIDGE_ON_MESSAGE__(msg) for responses & pushed events
  window.__PROXYBRIDGE_ON_MESSAGE__ = (msg) => {
    if (msg.type === 'response' && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error));
      else resolve(msg.result);
    } else if (msg.type === 'event') {
      listeners.forEach((fn) => fn(msg.event, msg.payload));
    }
  };

  function invoke(method, params = {}) {
    if (kind === 'tauri') {
      return window.__TAURI_INTERNALS__.invoke(`pb_${method}`, params);
    }
    return new Promise((resolve, reject) => {
      const id = reqId++;
      pending.set(id, { resolve, reject });
      window.webkit.messageHandlers.proxybridge.postMessage({ id, method, params });
    });
  }

  return {
    mode: kind,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getInitialState: () => invoke('get_initial_state'),
    setEngineEnabled: (enabled) => invoke('set_engine_enabled', { enabled }),
    updateSetting: (key, value) => invoke('update_setting', { key, value }),
    switchProfile: (name) => invoke('switch_profile', { name }),
    createProfile: (name, duplicateFrom) => invoke('create_profile', { name, duplicateFrom }),
    renameProfile: (oldName, newName) => invoke('rename_profile', { oldName, newName }),
    deleteProfile: (name) => invoke('delete_profile', { name }),
    saveRules: (rules) => invoke('save_rules', { rules }),
    saveProxies: (proxies, defaultProxyId) => invoke('save_proxies', { proxies, defaultProxyId }),
    saveLogFilters: (filters) => invoke('save_log_filters', { filters }),
    testProxy: (proxy, targetHost, targetPort, options = {}) => invoke('test_proxy', {
      proxy,
      targetHost,
      targetPort,
      checkExitIp: options.checkExitIp ?? true,
      exitIpEndpoint: options.exitIpEndpoint ?? 'https://api.ip.sb/geoip',
    }),
    listRunningApps: () => invoke('list_running_apps'),
    pickAppFile: () => invoke('pick_app_file'),
    clearConnections: () => invoke('clear_connections'),
    clearActivityLogs: () => invoke('clear_activity'),
    importProfileData: (jsonString) => invoke('import_profile', { jsonString }),
    checkUpdates: () => invoke('check_updates'),
  };
}

export function createBridge() {
  if (typeof window !== 'undefined') {
    if (window.webkit?.messageHandlers?.proxybridge) return createNativeBridge('macos-wkwebview');
    if (window.__TAURI_INTERNALS__) return createNativeBridge('tauri');
  }
  return createMockBridge();
}
