// Executable JS tests run under macOS JavaScriptCore (`jsc -m ui/tests/reliability_tests.mjs`)
// or Node.js (`node ui/tests/reliability_tests.mjs`).
// Loads tests/shared_rule_cases.json directly (zero duplicated rule tables).
import { evaluateRuleMatch, matchHostPattern, matchPatternList } from '../src/utils.js';
import enDict from '../src/i18n/en.js';
import zhDict from '../src/i18n/zh-CN.js';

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

async function loadJson(relPath) {
  if (typeof readFile === 'function') {
    return JSON.parse(readFile(relPath));
  }
  const fs = await import('node:fs');
  return JSON.parse(fs.readFileSync(relPath, 'utf8'));
}

const suite = await loadJson('tests/shared_rule_cases.json');

for (const tc of suite.matchCases) {
  const hostOk = matchHostPattern(tc.domains[0] ?? tc.ip, tc.pattern);
  const portOk = matchPatternList(String(tc.port), tc.ports);
  check(`shared/${tc.id}`, (hostOk && portOk) === tc.expect, `got ${hostOk && portOk}, expected ${tc.expect}`);
}

const proxies = [{ id: 'p1', name: 'Local', type: 'socks5', host: '127.0.0.1', port: 1080 }];
for (const pc of suite.priorityCases) {
  const rules = pc.rules.map((r, i) => ({
    id: `r${i + 1}`,
    processNames: '*',
    targetHosts: r.hosts,
    targetPorts: r.ports,
    protocol: r.proto,
    action: r.action,
    enabled: r.enabled,
  }));
  const hit = evaluateRuleMatch(rules, proxies, 'p1', {
    process: 'test',
    host: pc.sample.domains[0] ?? pc.sample.ip,
    port: String(pc.sample.port),
    protocol: pc.sample.proto,
  });
  check(`priority/${pc.id}`, hit.matched && hit.index + 1 === pc.expectRule && hit.rule.action === pc.expectAction);
}

// UDP rule honors host & port filters
const udpRules = [
  { id: 'r1', processNames: '*', targetHosts: '8.8.8.8', targetPorts: '53', protocol: 'UDP', action: 'BLOCK', enabled: true },
];
check('udp_host_port_hit', evaluateRuleMatch(udpRules, proxies, 'p1', { process: 'dns', host: '8.8.8.8', port: '53', protocol: 'UDP' }).route.kind === 'block');
check('udp_host_port_miss', evaluateRuleMatch(udpRules, proxies, 'p1', { process: 'dns', host: '1.1.1.1', port: '53', protocol: 'UDP' }).route.kind === 'direct');

// Missing proxy action in simulator does not silently substitute another proxy
const missingProxyRules = [
  { id: 'r1', processNames: '*', targetHosts: '*', targetPorts: '*', protocol: 'TCP', action: 'deleted_proxy', enabled: true },
];
const resMissing = evaluateRuleMatch(missingProxyRules, proxies, 'p1', { process: 'curl', host: 'example.com', port: '443', protocol: 'TCP' });
check('missing_proxy_does_not_substitute_p1', resMissing.route.proxy === null);

// i18n dictionary key parity (en vs zh-CN)
const enKeys = Object.keys(enDict).sort();
const zhKeys = Object.keys(zhDict).sort();
const missingInZh = enKeys.filter((k) => !(k in zhDict));
const missingInEn = zhKeys.filter((k) => !(k in enDict));
check('i18n_en_zh_key_parity', missingInZh.length === 0 && missingInEn.length === 0, `missingInZh=[${missingInZh.join(',')}] missingInEn=[${missingInEn.join(',')}]`);

const summary = failed === 0
  ? `ui reliability tests: ALL PASS (${passed} checks)`
  : `ui reliability tests: ${failed} FAILED`;
if (typeof print === 'function') print(summary); else console.log(summary);
if (failed > 0) throw new Error(`${failed} test(s) failed`);
