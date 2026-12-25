import { createBridge } from './bridge/protocol.js';
import { store } from './state.js';
import { t, resolveLocale } from './i18n/index.js';
import { downloadJson, proxyDisplayName, uid } from './utils.js';
import { mountSidebar, updateSidebar } from './components/sidebar.js';
import { renderInspector } from './components/inspector.js';
import {
  openProfilePopover,
  openAppPickerModal,
  openTemplatesModal,
  openSimulatorModal,
} from './components/modal.js';
import { showToast, closeContextMenu } from './components/toast.js';
import { mountDashboard, updateDashboard } from './views/dashboard/index.js';
import { mountConnections, updateConnections } from './views/connections.js';
import { mountRules, updateRules } from './views/rules.js';
import { mountProxies, updateProxies } from './views/proxies.js';
import { mountActivity, updateActivity } from './views/activity.js';
import { mountSettings, updateSettings } from './views/settings.js';

const bridge = createBridge();

function showUndoToast(message, onUndo) {
  showToast(message, {
    actionLabel: t('common.undo'),
    onAction: async () => {
      await onUndo();
      showToast(t('toast.restored'));
      store.notify('all');
    },
  });
}

const VIEWS = {
  overview: { mount: mountDashboard, update: updateDashboard },
  connections: { mount: mountConnections, update: updateConnections },
  rules: { mount: mountRules, update: updateRules },
  proxies: { mount: mountProxies, update: updateProxies },
  activity: { mount: mountActivity, update: updateActivity },
  settings: { mount: mountSettings, update: updateSettings },
};

const actions = {
  navigate(navId) {
    store.activeNav = navId;
    store.inspector = null;
    store.notify('all');
  },

  closeInspector() {
    store.inspector = null;
    store.selectedConnId = null;
    store.notify('all');
  },

  toggleSidebar() {
    store.sidebarExpanded = !store.sidebarExpanded;
    store.persistPrefs();
    updateSidebar();
  },

  setLanguage(pref) {
    store.language = pref;
    store.persistPrefs();
    store.applyAppearance();
    store.notify('all');
  },

  setTheme(pref) {
    store.theme = pref;
    store.persistPrefs();
    store.applyAppearance();
    store.notify('all');
  },

  setAccent(pref) {
    store.accent = pref;
    store.persistPrefs();
    store.applyAppearance();
    store.notify('all');
  },

  showToast(msg, opts) {
    showToast(msg, opts);
  },

  async toggleEngine() {
    const next = !store.engineEnabled;
    await bridge.setEngineEnabled(next);
    store.engineEnabled = next;
    store.notify('all');
  },

  async updateSetting(key, value) {
    await bridge.updateSetting(key, value);
    store[key] = value;
    store.notify('all');
  },

  toggleHideSystemNoise() {
    store.hideSystemNoise = !store.hideSystemNoise;
    store.persistPrefs();
    store.notify('all');
  },

  muteProcessInView(processName) {
    if (!store.mutedProcesses.includes(processName)) {
      store.mutedProcesses = [...store.mutedProcesses, processName];
      store.persistPrefs();
    }
    store.hideSystemNoise = true;
    showToast(t('toast.mutedProcess', { name: processName }));
    store.notify('all');
  },

  unmuteProcessInView(processName) {
    store.mutedProcesses = store.mutedProcesses.filter((p) => p !== processName);
    store.persistPrefs();
    store.notify('all');
  },

  // Profiles
  openProfilePopover(rect) { openProfilePopover(rect, actions); },

  async switchProfile(name) {
    const res = await bridge.switchProfile(name);
    if (!res) return;
    Object.assign(store, res);
    store.selectedRuleIds.clear();
    store.inspector = null;
    showToast(t('toast.profileSwitched', { name }));
    store.notify('all');
  },

  async createProfile(name, duplicateFrom = null) {
    const res = await bridge.createProfile(name, duplicateFrom);
    if (!res) return;
    Object.assign(store, res);
    store.selectedRuleIds.clear();
    store.notify('all');
  },

  async deleteProfile(name) {
    const res = await bridge.deleteProfile(name);
    if (!res) return;
    Object.assign(store, res);
    store.selectedRuleIds.clear();
    store.notify('all');
  },

  exportActiveProfile() {
    downloadJson(`${store.activeProfile}.pbprofile.json`, {
      name: store.activeProfile,
      proxies: store.proxies,
      defaultProxyId: store.defaultProxyId,
      rules: store.rules,
      dnsEnabled: store.dnsEnabled,
      trafficLogging: store.trafficLogging,
      autoClearLogs: store.autoClearLogs,
      logFilters: store.logFilters,
    });
    showToast(t('toast.exported'));
  },

  // Connections
  selectConnection(id) {
    store.selectedConnId = id;
    store.inspector = { type: 'connection', id };
    store.notify('all');
  },

  togglePauseConnections() {
    store.connPaused = !store.connPaused;
    if (!store.connPaused && store.connQueued.length > 0) {
      this.flushQueuedConnections();
    } else {
      store.notify('view');
    }
  },

  flushQueuedConnections() {
    if (store.connQueued.length === 0) return;
    store.connections = [...store.connections, ...store.connQueued].slice(store.autoClearLogs ? -500 : -4000);
    store.connQueued = [];
    store.notify('connections');
  },

  clearConnections() {
    store.connections = [];
    store.connQueued = [];
    if (store.inspector?.type === 'connection') store.inspector = null;
    bridge.clearConnections?.();
    store.notify('all');
  },

  copyConnectionText(c) {
    const line = `[${c.timestamp}] [${c.protocol}] ${c.process} -> ${c.destination}:${c.port} -> ${c.routeLabel}`;
    navigator.clipboard?.writeText(line).catch(() => {});
    showToast(t('common.copied'));
  },

  copyAllConnections(list) {
    const text = list.map((c) => `[${c.timestamp}] [${c.protocol}] ${c.process} -> ${c.destination}:${c.port} -> ${c.routeLabel}`).join('\n');
    navigator.clipboard?.writeText(text).catch(() => {});
    showToast(t('common.copied'));
  },

  openLogFiltersDrawer() {
    store.inspector = { type: 'logFilters' };
    store.notify('inspector');
  },

  async updateLogFilters(filters) {
    store.logFilters = filters;
    await bridge.saveLogFilters(filters);
    store.notify('all');
  },

  async quickRuleFromConnection(conn, action) {
    const newRule = {
      id: uid(),
      name: `${conn.process.replace(/^com\.[^.]+\./, '')} (${action === 'DEFAULT' ? 'Proxy' : action})`,
      processNames: conn.process,
      targetHosts: '*',
      targetPorts: '*',
      protocol: 'BOTH',
      action,
      enabled: true,
      includeLocalhost: false,
    };
    store.rules = [newRule, ...store.rules];
    await bridge.saveRules(store.rules);
    showToast(t('toast.ruleCreated', { name: newRule.name }));
    store.notify('all');
  },

  openRuleEditorFromConnection(conn) {
    store.activeNav = 'rules';
    store.inspector = {
      type: 'rule',
      id: null,
      draft: {
        id: uid(),
        name: conn.process.replace(/^com\.[^.]+\./, ''),
        processNames: conn.process,
        targetHosts: conn.destination,
        targetPorts: String(conn.port),
        protocol: conn.protocol || 'TCP',
        action: store.proxies.length ? 'DEFAULT' : 'DIRECT',
        enabled: true,
        includeLocalhost: false,
        showAdvanced: false,
      },
    };
    store.notify('all');
  },

  // Rules
  openRuleEditor(ruleId) {
    store.inspector = { type: 'rule', id: ruleId };
    store.notify('all');
  },

  async saveRule(rule) {
    const idx = store.rules.findIndex((r) => r.id === rule.id);
    if (idx >= 0) store.rules[idx] = rule;
    else store.rules = [...store.rules, rule];
    await bridge.saveRules(store.rules);
    store.inspector = null;
    showToast(t('toast.ruleSaved'));
    store.notify('all');
  },

  async toggleRule(id) {
    store.rules = store.rules.map((r) => r.id === id ? { ...r, enabled: !r.enabled } : r);
    await bridge.saveRules(store.rules);
    store.notify('all');
  },

  async deleteRule(id) {
    const prevRules = [...store.rules];
    store.rules = store.rules.filter((r) => r.id !== id);
    store.selectedRuleIds.delete(id);
    if (store.inspector?.type === 'rule' && store.inspector?.id === id) store.inspector = null;
    await bridge.saveRules(store.rules);
    showUndoToast(t('toast.ruleDeleted'), async () => {
      store.rules = prevRules;
      await bridge.saveRules(store.rules);
    });
    store.notify('all');
  },

  async reorderRules(fromId, toId) {
    const list = [...store.rules];
    const fromIdx = list.findIndex((r) => r.id === fromId);
    const toIdx = list.findIndex((r) => r.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    store.rules = list;
    await bridge.saveRules(store.rules);
    store.notify('all');
  },

  async batchToggleRules(enabled) {
    store.rules = store.rules.map((r) => store.selectedRuleIds.has(r.id) ? { ...r, enabled } : r);
    await bridge.saveRules(store.rules);
    store.notify('all');
  },

  async batchDeleteRules() {
    const prevRules = [...store.rules];
    const count = store.selectedRuleIds.size;
    store.rules = store.rules.filter((r) => !store.selectedRuleIds.has(r.id));
    store.selectedRuleIds.clear();
    await bridge.saveRules(store.rules);
    showUndoToast(t('toast.rulesBatchDeleted', { count }), async () => {
      store.rules = prevRules;
      await bridge.saveRules(store.rules);
    });
    store.notify('all');
  },

  exportAllRules() {
    downloadJson('ProxyBridge-Rules.json', store.rules);
    showToast(t('toast.exported'));
  },

  exportSelectedRules() {
    const selected = store.rules.filter((r) => store.selectedRuleIds.has(r.id));
    downloadJson('ProxyBridge-Rules.json', selected);
    showToast(t('toast.exported'));
  },

  async importRulesFile(file) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) return;
      const normalized = parsed.map((r) => ({
        id: uid(),
        name: r.name || '',
        processNames: r.processNames || '*',
        targetHosts: r.targetHosts || '*',
        targetPorts: r.targetPorts || '*',
        protocol: r.protocol || 'TCP',
        action: r.action || 'DIRECT',
        enabled: r.enabled ?? true,
        includeLocalhost: Boolean(r.includeLocalhost),
      }));
      store.rules = [...store.rules, ...normalized];
      await bridge.saveRules(store.rules);
      showToast(t('toast.ruleSaved'));
      store.notify('all');
    } catch { /* ignore invalid json */ }
  },

  async addTemplateRule(tplRule) {
    const newRule = { ...tplRule, id: uid() };
    store.rules = [...store.rules, newRule];
    await bridge.saveRules(store.rules);
    showToast(t('toast.templateAdded', { name: newRule.name }));
    store.notify('all');
  },

  openTemplatesModal() { openTemplatesModal(actions); },
  openSimulatorModal() { openSimulatorModal(); },
  openAppPickerModal(onConfirm) { openAppPickerModal(actions, onConfirm); },
  listRunningApps() { return bridge.listRunningApps(); },
  pickAppFile() { return bridge.pickAppFile?.(); },

  // Proxies & Chains
  openProxyEditor(id) {
    store.inspector = { type: 'proxy', id };
    store.notify('all');
  },

  openChainEditor(id) {
    store.inspector = { type: 'chain', id };
    store.notify('all');
  },

  async saveProxy(proxy) {
    const idx = store.proxies.findIndex((p) => p.id === proxy.id);
    if (idx >= 0) store.proxies[idx] = proxy;
    else {
      store.proxies = [...store.proxies, proxy];
      if (!store.defaultProxyId) store.defaultProxyId = proxy.id;
    }
    await bridge.saveProxies(store.proxies, store.defaultProxyId);
    store.inspector = null;
    showToast(t('toast.proxySaved'));
    store.notify('all');
  },

  async deleteProxy(id) {
    const prevProxies = [...store.proxies];
    const prevDefaultId = store.defaultProxyId;
    store.proxies = store.proxies.filter((p) => p.id !== id);
    if (store.defaultProxyId === id) store.defaultProxyId = store.proxies[0]?.id || null;
    if (store.inspector?.id === id) store.inspector = null;
    await bridge.saveProxies(store.proxies, store.defaultProxyId);
    showUndoToast(t('toast.proxyDeleted'), async () => {
      store.proxies = prevProxies;
      store.defaultProxyId = prevDefaultId;
      await bridge.saveProxies(store.proxies, store.defaultProxyId);
    });
    store.notify('all');
  },

  async setDefaultProxy(id) {
    store.defaultProxyId = id;
    await bridge.saveProxies(store.proxies, store.defaultProxyId);
    const p = store.proxies.find((x) => x.id === id);
    if (p) showToast(t('toast.defaultChanged', { name: proxyDisplayName(p) }));
    store.notify('all');
  },

  async testProxy(proxy, openDrawer = false, targetHost = 'www.google.com', targetPort = 80) {
    store.testingProxyIds.add(proxy.id);
    if (openDrawer) {
      store.inspector = { type: 'checker', id: proxy.id, targetHost, targetPort, result: null };
    }
    store.notify('all');

    const result = await bridge.testProxy(proxy, targetHost, targetPort, {
      checkExitIp: store.exitIpCheckEnabled,
      exitIpEndpoint: store.exitIpEndpoint,
    });
    store.testingProxyIds.delete(proxy.id);
    store.proxies = store.proxies.map((p) => p.id === proxy.id ? { ...p, health: result } : p);
    if (store.inspector?.type === 'checker' && store.inspector?.id === proxy.id) {
      store.inspector.result = result;
    }
    store.notify('all');
  },

  async testAllProxies() {
    const targets = store.proxies.filter((p) => p.type !== 'chain');
    if (targets.length === 0) return;
    store.testingAll = true;
    targets.forEach((p) => store.testingProxyIds.add(p.id));
    store.notify('all');

    await Promise.all(targets.map(async (p) => {
      const res = await bridge.testProxy(p, 'www.google.com', 80, {
        checkExitIp: store.exitIpCheckEnabled,
        exitIpEndpoint: store.exitIpEndpoint,
      });
      store.testingProxyIds.delete(p.id);
      store.proxies = store.proxies.map((x) => x.id === p.id ? { ...x, health: res } : x);
      store.notify('view');
    }));

    store.testingAll = false;
    showToast(t('toast.testAllDone'));
    store.notify('all');
  },

  // Activity
  clearActivityLogs() {
    store.activityLogs = [];
    bridge.clearActivityLogs?.();
    store.notify('all');
  },

  copyActivityLogs(list) {
    const text = list.map((l) => `[${l.timestamp}] [${l.level}] ${l.message}`).join('\n');
    navigator.clipboard?.writeText(text).catch(() => {});
    showToast(t('common.copied'));
  },

  async checkUpdates() {
    const res = await bridge.checkUpdates();
    showToast(res.isUpdateAvailable ? `New version ${res.latestVersion} available` : t('settings.upToDate'));
  },
};

// Reactive Mount / Update Lifecycle Controller
let sidebarMounted = false;
let mountedNav = null;
let mountedLocale = null;

function render(scope = 'all') {
  const viewRoot = document.getElementById('view-root');
  if (!viewRoot) return;

  const currentLocale = resolveLocale(store.language);
  const localeChanged = mountedLocale !== currentLocale;

  if (!sidebarMounted || localeChanged) {
    mountSidebar(actions);
    sidebarMounted = true;
  } else {
    updateSidebar();
  }

  if (scope === 'inspector') {
    renderInspector(actions);
    return;
  }

  const nav = store.activeNav;
  const view = VIEWS[nav];
  if (!view) return;

  const needsMount = mountedNav !== nav || localeChanged;
  if (needsMount) {
    view.mount(viewRoot, actions);
    mountedNav = nav;
    mountedLocale = currentLocale;
  } else if (scope === 'connections') {
    if (nav === 'overview' || nav === 'connections') view.update(viewRoot, actions);
  } else if (scope === 'activity') {
    if (nav === 'activity' || nav === 'settings' || nav === 'overview') view.update(viewRoot, actions);
  } else {
    view.update(viewRoot, actions);
  }

  if (scope === 'all') {
    renderInspector(actions);
  }
}

store.subscribe(render);

window.addEventListener('resize', closeContextMenu);

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (store.theme === 'system') {
    store.applyAppearance();
    render('all');
  }
});

// Live bridge events
function ingestConnections(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  if (store.activeNav === 'connections' && (store.connPaused || store.connHoverFrozen)) {
    store.connQueued.push(...items);
    if (store.connPaused) {
      const badge = document.querySelector('#conn-pause-btn .seg-count');
      if (badge) badge.textContent = `+${store.connQueued.length}`;
    }
    return;
  }
  const max = store.autoClearLogs ? 500 : 4000;
  store.connections = [...store.connections, ...items].slice(-max);
  store.notify('connections');
}

bridge.subscribe((event, payload) => {
  if (event === 'connection') {
    ingestConnections([payload]);
  } else if (event === 'connections_batch') {
    ingestConnections(payload);
  } else if (event === 'activity') {
    store.activityLogs = [...store.activityLogs, payload].slice(-500);
    store.notify('activity');
  } else if (event === 'state_patch' && payload && typeof payload === 'object') {
    Object.assign(store, payload);
    store.notify('all');
  }
});

async function bootstrap() {
  store.applyAppearance();
  const initial = await bridge.getInitialState();
  Object.assign(store, initial);
  render('all');
}

bootstrap();
