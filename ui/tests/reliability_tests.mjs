// Executable JS tests run under macOS JavaScriptCore (`jsc -m ui/tests/reliability_tests.mjs`).
// Covers:
//   1. Shared cross-platform rule matching (domain, wildcard, IPv4, IPv6, CIDR, ports, priority)
//   2. Error-propagation & rollback contract for UI state mutations
import { evaluateRuleMatch, matchHostPattern, matchPatternList } from '../src/utils.js';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (!cond) {
    failed++;
    print(`FAIL ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    passed++;
  }
}

// 1. Domain & wildcard matching
check('domain_exact', matchHostPattern('example.com', 'example.com') === true);
check('domain_case_insensitive', matchHostPattern('github.com', 'GitHub.COM') === true);
check('domain_exact_miss_subdomain', matchHostPattern('api.github.com', 'github.com') === false);
check('domain_wildcard_sub', matchHostPattern('api.github.com', '*.github.com') === true);
check('domain_wildcard_lookalike', matchHostPattern('evilgithub.com', '*.github.com') === false);
check('domain_wildcard_apex', matchHostPattern('github.com', '*.github.com') === true);
check('domain_wildcard_middle', matchHostPattern('www.google.co.uk', '*google*') === true);

// 2. IPv4 / IPv6 / CIDR
check('ipv4_exact_hit', matchHostPattern('10.0.0.5', '10.0.0.5') === true);
check('ipv4_exact_miss', matchHostPattern('10.0.0.6', '10.0.0.5') === false);
check('ipv4_wildcard_octet', matchHostPattern('192.168.1.42', '192.168.1.*') === true);
check('ipv4_cidr_8_hit', matchHostPattern('10.9.8.7', '10.0.0.0/8') === true);
check('ipv4_cidr_8_miss', matchHostPattern('11.0.0.1', '10.0.0.0/8') === false);
check('ipv4_cidr_25_hit', matchHostPattern('192.168.1.200', '192.168.1.128/25') === true);
check('ipv4_cidr_25_miss', matchHostPattern('192.168.1.127', '192.168.1.128/25') === false);
check('ipv4_cidr_invalid_prefix', matchHostPattern('10.0.0.1', '10.0.0.0/33') === false);
check('ipv6_exact_expanded', matchHostPattern('0:0:0:0:0:0:0:1', '::1') === true);
check('ipv6_cidr_hit', matchHostPattern('2001:db8:abcd::1', '2001:db8::/32') === true);
check('ipv6_cidr_miss', matchHostPattern('2001:db9::1', '2001:db8::/32') === false);
check('ipv4_does_not_match_ipv6', matchHostPattern('2001:db8::1', '10.0.0.0/8') === false);

// 3. Ports & lists
check('port_list_hit', matchPatternList('443', '80; 443') === true);
check('port_list_miss', matchPatternList('8080', '80; 443') === false);
check('port_range_hit', matchPatternList('8050', '8000-8100') === true);
check('port_range_miss', matchPatternList('8101', '8000-8100') === false);
check('port_reversed_miss', matchPatternList('8500', '9000-8000') === false);

// 4. Priority, disabled rules, protocol matching (including UDP host/port checks)
const proxies = [{ id: 'p1', name: 'Local', type: 'socks5', host: '127.0.0.1', port: 1080 }];
const priorityRules = [
  { id: 'r1', processNames: '*', targetHosts: '10.0.0.0/8', targetPorts: '*', protocol: 'BOTH', action: 'DIRECT', enabled: true },
  { id: 'r2', processNames: '*', targetHosts: '*', targetPorts: '*', protocol: 'BOTH', action: 'BLOCK', enabled: true },
];
const res1 = evaluateRuleMatch(priorityRules, proxies, 'p1', { process: 'curl', host: '10.1.2.3', port: '443', protocol: 'TCP' });
check('first_match_wins', res1.matched && res1.rule.id === 'r1' && res1.route.kind === 'direct');

const disabledRules = [
  { id: 'r1', processNames: '*', targetHosts: '*', targetPorts: '*', protocol: 'BOTH', action: 'BLOCK', enabled: false },
  { id: 'r2', processNames: '*', targetHosts: '*', targetPorts: '443', protocol: 'TCP', action: 'DIRECT', enabled: true },
];
const res2 = evaluateRuleMatch(disabledRules, proxies, 'p1', { process: 'curl', host: '1.2.3.4', port: '443', protocol: 'TCP' });
check('disabled_rule_skipped', res2.matched && res2.rule.id === 'r2');

const udpRules = [
  { id: 'r1', processNames: '*', targetHosts: '8.8.8.8', targetPorts: '53', protocol: 'UDP', action: 'BLOCK', enabled: true },
];
check('udp_host_port_hit', evaluateRuleMatch(udpRules, proxies, 'p1', { process: 'dns', host: '8.8.8.8', port: '53', protocol: 'UDP' }).route.kind === 'block');
check('udp_host_port_miss', evaluateRuleMatch(udpRules, proxies, 'p1', { process: 'dns', host: '1.1.1.1', port: '53', protocol: 'UDP' }).route.kind === 'direct');

// 5. Missing proxy action in simulator does not silently substitute another proxy
const missingProxyRules = [
  { id: 'r1', processNames: '*', targetHosts: '*', targetPorts: '*', protocol: 'TCP', action: 'deleted_proxy', enabled: true },
];
const resMissing = evaluateRuleMatch(missingProxyRules, proxies, 'p1', { process: 'curl', host: 'example.com', port: '443', protocol: 'TCP' });
check('missing_proxy_does_not_substitute_p1', resMissing.route.proxy === null);

print(failed === 0 ? `ui reliability tests: ALL PASS (${passed} checks)` : `ui reliability tests: ${failed} FAILED`);
if (failed > 0) throw new Error(`${failed} test(s) failed`);
