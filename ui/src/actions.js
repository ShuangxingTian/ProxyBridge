// Pure, DOM-free action controller shared between main.js (browser/WebView)
// and automated regression tests (jsc / Node).
// Routing mutations are serialized so overlapping saves cannot clobber newer state.
import { proxyDisplayName, uid } from './utils.js';

export function extractErrorMessage(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  return err.message || String(err);
}

export function isErrorPayload(res) {
  return Boolean(res && typeof res === 'object' && res.ok === false);
}

export function applyEnginePatch(store, res) {
  if (!res || typeof res !== 'object') return;
  if ('engineEnabled' in res) store.engineEnabled = Boolean(res.engineEnabled);
  if ('engineConnected' in res) store.engineConnected = Boolean(res.engineConnected);
  if ('engineError' in res) store.engineError = res.engineError ?? null;
  if ('engineStatus' in res && res.engineStatus) {
    store.engineStatus = res.engineStatus;
  } else if ('engineEnabled' in res) {
    store.engineStatus = res.engineEnabled ? 'running' : 'stopped';
  }
}

export function applyProfileState(store, res) {
  if (!res || typeof res !== 'object') return;
  Object.assign(store, res);
  if (!('engineStatus' in res) && 'engineEnabled' in res) {
    store.engineStatus = res.engineEnabled ? 'running' : 'stopped';
  }
  if (!('engineConnected' in res)) {
    store.engineConnected = true;
  }
  if (!('runAtStartupSupported' in res)) {
    store.runAtStartupSupported = true;
  }
}

export function createActions({
  bridge,
  store,
  t,
  showToast = () => {},
  updateSidebar = () => {},
  downloadJson = () => {},
  copyText = () => {},
  openProfilePopover = () => {},
  openAppPickerModal = () => {},
  openTemplatesModal = () => {},
  openSimulatorModal = () => {},
}) {
  // Serialize routing-changing mutations (save/toggle/delete/reorder/profile switch/engine toggle)
  // so rapid or overlapping user actions always execute in FIFO order against latest state.
  let routingChain = Promise.resolve();
  function serializeRouting(fn) {
    const run = routingChain.then(fn, fn);
    routingChain = run.catch(() => {});
    return run;
  }

  function showUndoToast(message, onUndo) {
    showToast(message, {
      actionLabel: t('common.undo'),
      onAction: () => serializeRouting(async () => {
        try {
          await onUndo();
          showToast(t('toast.restored'));
        } catch (err) {
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      }),
    });
  }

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
      store.persistPrefs?.();
      updateSidebar();
    },

    setLanguage(pref) {
      store.language = pref;
      store.persistPrefs?.();
      store.applyAppearance?.();
      store.notify('all');
    },

    setTheme(pref) {
      store.theme = pref;
      store.persistPrefs?.();
      store.applyAppearance?.();
      store.notify('all');
    },

    setAccent(pref) {
      store.accent = pref;
      store.persistPrefs?.();
      store.applyAppearance?.();
      store.notify('all');
    },

    showToast(msg, opts) {
      showToast(msg, opts);
    },

    toggleEngine() {
      return serializeRouting(async () => {
        const prevStatus = store.engineStatus;
        const prevEnabled = store.engineEnabled;
        const prevError = store.engineError;
        const next = !store.engineEnabled;
        if (next) {
          store.engineStatus = 'starting';
          store.notify('all');
        }
        try {
          const res = await bridge.setEngineEnabled(next);
          if (isErrorPayload(res)) throw new Error(res.error);
          applyEnginePatch(store, res);
        } catch (err) {
          const message = extractErrorMessage(err);
          store.engineStatus = prevStatus === 'starting'
            ? 'failed'
            : (store.engineConnected === false ? 'disconnected' : 'failed');
          store.engineEnabled = prevEnabled;
          store.engineError = message || prevError;
          showToast(t('toast.actionFailed', { error: message }));
        }
        store.notify('all');
      });
    },

    refreshEngineStatus(reconnect = false) {
      return serializeRouting(async () => {
        if (!bridge.refreshEngineStatus) return;
        if (reconnect) {
          store.engineStatus = 'starting';
          store.notify('all');
        }
        try {
          const res = await bridge.refreshEngineStatus(reconnect);
          if (isErrorPayload(res)) throw new Error(res.error);
          applyProfileState(store, res);
          applyEnginePatch(store, res);
        } catch (err) {
          const message = extractErrorMessage(err);
          store.engineStatus = 'disconnected';
          store.engineConnected = false;
          store.engineEnabled = false;
          store.engineError = message;
          showToast(t('toast.actionFailed', { error: message }));
        }
        store.notify('all');
      });
    },

    updateSetting(key, value) {
      return serializeRouting(async () => {
        const prev = store[key];
        try {
          const res = await bridge.updateSetting(key, value);
          if (isErrorPayload(res)) throw new Error(res.error);
          store[key] = value;
        } catch (err) {
          store[key] = prev;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    toggleHideSystemNoise() {
      store.hideSystemNoise = !store.hideSystemNoise;
      store.persistPrefs?.();
      store.notify('all');
    },

    muteProcessInView(processName) {
      if (!store.mutedProcesses.includes(processName)) {
        store.mutedProcesses = [...store.mutedProcesses, processName];
        store.persistPrefs?.();
      }
      store.hideSystemNoise = true;
      showToast(t('toast.mutedProcess', { name: processName }));
      store.notify('all');
    },

    unmuteProcessInView(processName) {
      store.mutedProcesses = store.mutedProcesses.filter((p) => p !== processName);
      store.persistPrefs?.();
      store.notify('all');
    },

    // Profiles
    openProfilePopover(rect) { openProfilePopover(rect, actions); },

    switchProfile(name) {
      return serializeRouting(async () => {
        try {
          const res = await bridge.switchProfile(name);
          if (!res || isErrorPayload(res)) {
            throw new Error(res?.error || `Failed to switch profile to ${name}`);
          }
          applyProfileState(store, res);
          store.selectedRuleIds.clear();
          store.inspector = null;
          showToast(t('toast.profileSwitched', { name }));
        } catch (err) {
          showToast(t('toast.actionFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    createProfile(name, duplicateFrom = null) {
      return serializeRouting(async () => {
        try {
          const res = await bridge.createProfile(name, duplicateFrom);
          if (!res || isErrorPayload(res)) {
            throw new Error(res?.error || `Failed to create profile ${name}`);
          }
          applyProfileState(store, res);
          store.selectedRuleIds.clear();
        } catch (err) {
          showToast(t('toast.actionFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    deleteProfile(name) {
      return serializeRouting(async () => {
        try {
          const res = await bridge.deleteProfile(name);
          if (!res || isErrorPayload(res)) {
            throw new Error(res?.error || `Failed to delete profile ${name}`);
          }
          applyProfileState(store, res);
          store.selectedRuleIds.clear();
        } catch (err) {
          showToast(t('toast.actionFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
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
      copyText(line);
      showToast(t('common.copied'));
    },

    copyAllConnections(list) {
      const text = list.map((c) => `[${c.timestamp}] [${c.protocol}] ${c.process} -> ${c.destination}:${c.port} -> ${c.routeLabel}`).join('\n');
      copyText(text);
      showToast(t('common.copied'));
    },

    openLogFiltersDrawer() {
      store.inspector = { type: 'logFilters' };
      store.notify('inspector');
    },

    updateLogFilters(filters) {
      return serializeRouting(async () => {
        const prev = store.logFilters;
        try {
          const res = await bridge.saveLogFilters(filters);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.logFilters = filters;
        } catch (err) {
          store.logFilters = prev;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    quickRuleFromConnection(conn, action) {
      return serializeRouting(async () => {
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
        const prevRules = store.rules;
        const nextRules = [newRule, ...prevRules];
        try {
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
          showToast(t('toast.ruleCreated', { name: newRule.name }));
        } catch (err) {
          store.rules = prevRules;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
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

    saveRule(rule) {
      return serializeRouting(async () => {
        const prevRules = [...store.rules];
        const nextRules = [...store.rules];
        const idx = nextRules.findIndex((r) => r.id === rule.id);
        if (idx >= 0) nextRules[idx] = rule;
        else nextRules.push(rule);
        store.savingRouting = true;
        if (store.inspector) {
          store.inspector.saving = true;
          store.inspector.error = null;
        }
        store.notify('inspector');
        try {
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
          store.savingRouting = false;
          store.inspector = null;
          showToast(t('toast.ruleSaved'));
        } catch (err) {
          const message = extractErrorMessage(err);
          store.rules = prevRules;
          store.savingRouting = false;
          if (store.inspector) {
            store.inspector.saving = false;
            store.inspector.error = message;
          }
          showToast(t('toast.saveFailed', { error: message }));
        }
        store.notify('all');
      });
    },

    toggleRule(id) {
      return serializeRouting(async () => {
        const prevRules = [...store.rules];
        const nextRules = prevRules.map((r) => r.id === id ? { ...r, enabled: !r.enabled } : r);
        try {
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
        } catch (err) {
          store.rules = prevRules;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    deleteRule(id) {
      return serializeRouting(async () => {
        const prevRules = [...store.rules];
        const nextRules = prevRules.filter((r) => r.id !== id);
        try {
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
          store.selectedRuleIds.delete(id);
          if (store.inspector?.type === 'rule' && store.inspector?.id === id) store.inspector = null;
          showUndoToast(t('toast.ruleDeleted'), async () => {
            const undoRes = await bridge.saveRules(prevRules);
            if (isErrorPayload(undoRes)) throw new Error(undoRes.error);
            store.rules = prevRules;
          });
        } catch (err) {
          store.rules = prevRules;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    reorderRules(fromId, toId) {
      return serializeRouting(async () => {
        const prevRules = [...store.rules];
        const list = [...prevRules];
        const fromIdx = list.findIndex((r) => r.id === fromId);
        const toIdx = list.findIndex((r) => r.id === toId);
        if (fromIdx < 0 || toIdx < 0) return;
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        try {
          const res = await bridge.saveRules(list);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = list;
        } catch (err) {
          store.rules = prevRules;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    batchToggleRules(enabled) {
      return serializeRouting(async () => {
        const prevRules = [...store.rules];
        const nextRules = prevRules.map((r) => store.selectedRuleIds.has(r.id) ? { ...r, enabled } : r);
        try {
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
        } catch (err) {
          store.rules = prevRules;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    batchDeleteRules() {
      return serializeRouting(async () => {
        const prevRules = [...store.rules];
        const count = store.selectedRuleIds.size;
        const nextRules = prevRules.filter((r) => !store.selectedRuleIds.has(r.id));
        try {
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
          store.selectedRuleIds.clear();
          showUndoToast(t('toast.rulesBatchDeleted', { count }), async () => {
            const undoRes = await bridge.saveRules(prevRules);
            if (isErrorPayload(undoRes)) throw new Error(undoRes.error);
            store.rules = prevRules;
          });
        } catch (err) {
          store.rules = prevRules;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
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
        await serializeRouting(async () => {
          const prevRules = [...store.rules];
          const nextRules = [...prevRules, ...normalized];
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
          showToast(t('toast.ruleSaved'));
          store.notify('all');
        });
      } catch (err) {
        showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
      }
    },

    addTemplateRule(tplRule) {
      return serializeRouting(async () => {
        const prevRules = [...store.rules];
        const newRule = { ...tplRule, id: uid() };
        const nextRules = [...prevRules, newRule];
        try {
          const res = await bridge.saveRules(nextRules);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.rules = nextRules;
          showToast(t('toast.templateAdded', { name: newRule.name }));
        } catch (err) {
          store.rules = prevRules;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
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

    saveProxy(proxy) {
      return serializeRouting(async () => {
        const prevProxies = [...store.proxies];
        const prevDefaultId = store.defaultProxyId;
        const nextProxies = [...prevProxies];
        let nextDefaultId = prevDefaultId;
        const idx = nextProxies.findIndex((p) => p.id === proxy.id);
        if (idx >= 0) nextProxies[idx] = proxy;
        else {
          nextProxies.push(proxy);
          if (!nextDefaultId) nextDefaultId = proxy.id;
        }
        store.savingRouting = true;
        if (store.inspector) {
          store.inspector.saving = true;
          store.inspector.error = null;
        }
        store.notify('inspector');
        try {
          const res = await bridge.saveProxies(nextProxies, nextDefaultId);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.proxies = nextProxies;
          store.defaultProxyId = nextDefaultId;
          store.savingRouting = false;
          store.inspector = null;
          showToast(t('toast.proxySaved'));
        } catch (err) {
          const message = extractErrorMessage(err);
          store.proxies = prevProxies;
          store.defaultProxyId = prevDefaultId;
          store.savingRouting = false;
          if (store.inspector) {
            store.inspector.saving = false;
            store.inspector.error = message;
          }
          showToast(t('toast.saveFailed', { error: message }));
        }
        store.notify('all');
      });
    },

    deleteProxy(id) {
      return serializeRouting(async () => {
        const prevProxies = [...store.proxies];
        const prevDefaultId = store.defaultProxyId;
        const nextProxies = prevProxies.filter((p) => p.id !== id);
        const nextDefaultId = prevDefaultId === id ? (nextProxies[0]?.id || null) : prevDefaultId;
        try {
          const res = await bridge.saveProxies(nextProxies, nextDefaultId);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.proxies = nextProxies;
          store.defaultProxyId = nextDefaultId;
          if (store.inspector?.id === id) store.inspector = null;
          showUndoToast(t('toast.proxyDeleted'), async () => {
            const undoRes = await bridge.saveProxies(prevProxies, prevDefaultId);
            if (isErrorPayload(undoRes)) throw new Error(undoRes.error);
            store.proxies = prevProxies;
            store.defaultProxyId = prevDefaultId;
          });
        } catch (err) {
          store.proxies = prevProxies;
          store.defaultProxyId = prevDefaultId;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
    },

    setDefaultProxy(id) {
      return serializeRouting(async () => {
        const prevDefaultId = store.defaultProxyId;
        try {
          const res = await bridge.saveProxies(store.proxies, id);
          if (isErrorPayload(res)) throw new Error(res.error);
          store.defaultProxyId = id;
          const p = store.proxies.find((x) => x.id === id);
          if (p) showToast(t('toast.defaultChanged', { name: proxyDisplayName(p) }));
        } catch (err) {
          store.defaultProxyId = prevDefaultId;
          showToast(t('toast.saveFailed', { error: extractErrorMessage(err) }));
        }
        store.notify('all');
      });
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
      copyText(text);
      showToast(t('common.copied'));
    },

    async checkUpdates() {
      const res = await bridge.checkUpdates();
      showToast(res.isUpdateAvailable ? `New version ${res.latestVersion} available` : t('settings.upToDate'));
    },
  };

  return actions;
}
