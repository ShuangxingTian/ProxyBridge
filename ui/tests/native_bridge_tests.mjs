// Only the native transport is simulated. Use the real bridge and simulator.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBridge } from '../src/bridge/protocol.js';
import { evaluateRuleMatch } from '../src/utils.js';

const cases = JSON.parse(readFileSync(new URL('../../tests/shared_rule_cases.json', import.meta.url)));
for (const item of cases.matchCases) {
  const result = evaluateRuleMatch([{
    enabled: true, processNames: '*', protocol: item.proto, targetHosts: item.pattern,
    targetPorts: item.ports, action: 'BLOCK',
  }], [], null, { process: 'test', protocol: item.proto, host: item.domains[0] ?? item.ip, port: item.port });
  assert.equal(result.matched, item.expect, item.id);
}
for (const item of cases.priorityCases) {
  const rules = item.rules.map(r => ({ ...r, protocol: r.proto, processNames: '*', targetHosts: r.hosts, targetPorts: r.ports }));
  const hit = evaluateRuleMatch(rules, [], null, { process: 'test', host: item.sample.ip, port: item.sample.port, protocol: item.sample.proto });
  assert.equal(hit.index + 1, item.expectRule, item.id);
  assert.equal(hit.rule.action, item.expectAction, item.id);
}
globalThis.window = { __TAURI_INTERNALS__: { invoke: async (cmd) => {
  if (cmd === 'pb_save_rules') throw new Error('disk full');
  if (cmd === 'pb_save_proxies') return { ok: false };
  if (cmd === 'pb_switch_profile') return null;
  return { ok: true };
} } };
const tauri = createBridge();
await assert.rejects(tauri.saveRules([]), /disk full/);
await assert.rejects(tauri.saveProxies([], null), /save_proxies failed/);
await assert.rejects(tauri.switchProfile('bad'), /switch_profile failed/);
assert.equal((await tauri.saveLogFilters([])).ok, true);
const queue = [];
globalThis.window = { webkit: { messageHandlers: { proxybridge: { postMessage(message) { queue.push(message); } } } } };
const mac = createBridge();
const save = mac.saveRules([]);
const update = mac.saveProxies([], null);
window.__PROXYBRIDGE_ON_MESSAGE__({ type: 'response', id: queue[1].id, error: 'extension refused proxies' });
window.__PROXYBRIDGE_ON_MESSAGE__({ type: 'response', id: queue[0].id, result: { ok: false, error: 'invalid rules' } });
await Promise.all([
  assert.rejects(save, /invalid rules/),
  assert.rejects(update, /extension refused proxies/),
]);
