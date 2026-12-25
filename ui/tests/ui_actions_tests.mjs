// Operational UI regression tests against real ui/src/actions.js (runnable in JSC and Node).
// Tests: save failure rollback + draft preservation, sequential saves, concurrent save serialization,
// profile switching while editing, engine lifecycle transitions, and unsupported startup toggle.
import { createActions } from '../src/actions.js';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (!cond) {
    failed++;
    const msg = `FAIL ${name}${detail ? ` (${detail})` : ''}`;
    if (typeof print === 'function') print(msg); else console.error(msg);
  } else {
    passed++;
  }
}

function makeHarness() {
  const toasts = [];
  const notifies = [];
  const store = {
    engineStatus: 'running',
    engineConnected: true,
    engineEnabled: true,
    engineError: null,
    activeProfile: 'Default',
    profiles: ['Default', 'Work'],
    proxies: [{ id: 'p1', name: 'Local', type: 'socks5', host: '127.0.0.1', port: 1080 }],
    defaultProxyId: 'p1',
    rules: [{ id: 'r1', name: 'Old', processNames: '*', targetHosts: '*', targetPorts: '*', protocol: 'TCP', action: 'DIRECT', enabled: true }],
    selectedRuleIds: new Set(['r1']),
    inspector: null,
    runAtStartup: false,
    runAtStartupSupported: false,
    notify(scope) { notifies.push(scope); },
  };
  const callOrder = [];
  const bridge = {
    saveRulesImpl: async () => ({ ok: true }),
    saveProxiesImpl: async () => ({ ok: true }),
    switchProfileImpl: async (name) => ({ activeProfile: name, profiles: ['Default', 'Work'], rules: [], proxies: [], defaultProxyId: null, engineEnabled: true }),
    setEngineEnabledImpl: async (enabled) => ({ engineEnabled: enabled, engineConnected: true, engineStatus: enabled ? 'running' : 'stopped', engineError: null }),
    refreshEngineStatusImpl: async () => ({ engineEnabled: true, engineConnected: true, engineStatus: 'running', engineError: null }),
    updateSettingImpl: async () => ({ ok: true }),
    saveRules(rules) { callOrder.push(`saveRules:${rules.map((r) => r.id).join(',')}`); return this.saveRulesImpl(rules); },
    saveProxies(proxies, defId) { callOrder.push(`saveProxies:${defId}`); return this.saveProxiesImpl(proxies, defId); },
    switchProfile(name) { callOrder.push(`switchProfile:${name}`); return this.switchProfileImpl(name); },
    setEngineEnabled(enabled) { return this.setEngineEnabledImpl(enabled); },
    refreshEngineStatus(reconnect) { return this.refreshEngineStatusImpl(reconnect); },
    updateSetting(k, v) { return this.updateSettingImpl(k, v); },
  };
  const t = (key, params = {}) => params.error ? `${key}:${params.error}` : key;
  const actions = createActions({
    bridge,
    store,
    t,
    showToast: (msg) => toasts.push(msg),
  });
  return { store, bridge, actions, toasts, notifies, callOrder };
}

// 1. Save rule failure rolls back, preserves inspector & draft, emits error toast & inline error
{
  const h = makeHarness();
  const draft = { id: 'r2', name: 'DraftRule', processNames: 'curl', targetHosts: 'example.com', targetPorts: '443', protocol: 'TCP', action: 'BLOCK', enabled: true };
  h.store.inspector = { type: 'rule', id: null, draft };
  let releaseSave;
  h.bridge.saveRulesImpl = async () => {
    await new Promise((resolve) => { releaseSave = resolve; });
    throw new Error('disk full');
  };

  const pendingSave = h.actions.saveRule({ ...draft });
  await Promise.resolve();
  check('rule_saving_sets_busy_flags', h.store.savingRouting === true && h.store.inspector.saving === true && h.store.inspector.error === null);
  releaseSave();
  await pendingSave;
  check('rule_fail_clears_busy_flags', h.store.savingRouting === false && h.store.inspector.saving === false);
  check('rule_fail_sets_inspector_error', h.store.inspector.error === 'disk full');
  check('rule_fail_keeps_old_rules', h.store.rules.length === 1 && h.store.rules[0].id === 'r1');
  check('rule_fail_keeps_inspector_open', h.store.inspector !== null && h.store.inspector.draft === draft);
  check('rule_fail_preserves_draft_input', h.store.inspector.draft.name === 'DraftRule');
  check('rule_fail_shows_error_toast', h.toasts.some((m) => m.includes('disk full')));

  // 2. Subsequent save succeeds and closes inspector
  h.bridge.saveRulesImpl = async () => ({ ok: true });
  await h.actions.saveRule({ ...draft });
  check('rule_retry_commits', h.store.rules.length === 2 && h.store.rules[1].id === 'r2');
  check('rule_retry_closes_inspector', h.store.inspector === null && h.store.savingRouting === false);
}

// 3. Proxy save failure rolls back proxies & defaultProxyId and keeps draft open
{
  const h = makeHarness();
  const draft = { id: 'p2', name: 'NewProxy', type: 'socks5', host: '10.0.0.1', port: 1080 };
  h.store.inspector = { type: 'proxy', id: null, draft };
  h.bridge.saveProxiesImpl = async () => ({ ok: false, error: 'extension refused' });

  await h.actions.saveProxy(draft);
  check('proxy_fail_clears_busy_and_sets_error', h.store.savingRouting === false && h.store.inspector.saving === false && h.store.inspector.error === 'extension refused');
  check('proxy_fail_keeps_old_proxies', h.store.proxies.length === 1 && h.store.defaultProxyId === 'p1');
  check('proxy_fail_keeps_inspector_open', h.store.inspector !== null && h.store.inspector.draft.name === 'NewProxy');
  check('proxy_fail_shows_error_toast', h.toasts.some((m) => m.includes('extension refused')));
}

// 4. Overlapping/concurrent saves serialize cleanly without dropping the second save
{
  const h = makeHarness();
  let releaseFirst;
  const firstPending = new Promise((resolve) => { releaseFirst = resolve; });
  let count = 0;
  h.bridge.saveRulesImpl = async (rules) => {
    count++;
    if (count === 1) {
      await firstPending;
      throw new Error('first failed');
    }
    return { ok: true, rules };
  };

  const p1 = h.actions.saveRule({ id: 'r_first', name: 'First', processNames: '*', targetHosts: '*', targetPorts: '*', protocol: 'TCP', action: 'DIRECT', enabled: true });
  const p2 = h.actions.saveRule({ id: 'r_second', name: 'Second', processNames: '*', targetHosts: '*', targetPorts: '*', protocol: 'TCP', action: 'BLOCK', enabled: true });
  releaseFirst();
  await Promise.all([p1, p2]);

  check('concurrent_saves_serialized_order', h.callOrder[0].includes('r_first') && h.callOrder[1].includes('r_second'));
  check('concurrent_second_save_wins_after_first_fail', h.store.rules.some((r) => r.id === 'r_second') && !h.store.rules.some((r) => r.id === 'r_first'));
}

// 5. Switching profile while editing: failed switch preserves current profile and draft
{
  const h = makeHarness();
  const draft = { id: 'r_edit', name: 'Editing' };
  h.store.inspector = { type: 'rule', id: null, draft };
  h.bridge.switchProfileImpl = async () => { throw new Error('corrupted profile'); };

  await h.actions.switchProfile('Work');
  check('switch_fail_keeps_active_profile', h.store.activeProfile === 'Default');
  check('switch_fail_keeps_draft', h.store.inspector?.draft?.name === 'Editing');
  check('switch_fail_keeps_selection', h.store.selectedRuleIds.has('r1'));
  check('switch_fail_toast', h.toasts.some((m) => m.includes('corrupted profile')));

  h.bridge.switchProfileImpl = async (name) => ({ activeProfile: name, profiles: ['Default', 'Work'], rules: [], proxies: [], defaultProxyId: null, engineEnabled: true });
  await h.actions.switchProfile('Work');
  check('switch_ok_updates_profile', h.store.activeProfile === 'Work');
  check('switch_ok_closes_inspector', h.store.inspector === null);
}

// 6. Engine disconnect, failed start, reconnect recovery, and unsupported startup toggle
{
  const h = makeHarness();
  h.bridge.setEngineEnabledImpl = async () => { throw new Error('service not running'); };
  await h.actions.toggleEngine();
  check('engine_toggle_fail_sets_failed_status', h.store.engineStatus === 'failed' && h.store.engineEnabled === true);
  check('engine_toggle_fail_records_error', h.store.engineError === 'service not running');

  h.bridge.refreshEngineStatusImpl = async () => { throw new Error('socket missing'); };
  await h.actions.refreshEngineStatus(true);
  check('refresh_fail_sets_disconnected', h.store.engineStatus === 'disconnected' && h.store.engineConnected === false && h.store.engineEnabled === false);

  h.bridge.refreshEngineStatusImpl = async () => ({ engineStatus: 'running', engineConnected: true, engineEnabled: true, engineError: null });
  await h.actions.refreshEngineStatus(true);
  check('refresh_ok_recovers_running', h.store.engineStatus === 'running' && h.store.engineConnected === true && h.store.engineEnabled === true && h.store.engineError === null);

  h.bridge.updateSettingImpl = async () => { throw new Error('unsupported on Windows'); };
  await h.actions.updateSetting('runAtStartup', true);
  check('startup_unsupported_rolls_back', h.store.runAtStartup === false && h.toasts.some((m) => m.includes('unsupported')));
}

const summary = failed === 0
  ? `ui actions regression tests: ALL PASS (${passed} checks)`
  : `ui actions regression tests: ${failed} FAILED`;
if (typeof print === 'function') print(summary); else console.log(summary);
if (failed > 0) throw new Error(`${failed} test(s) failed`);
