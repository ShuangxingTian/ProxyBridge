import { store } from '../../state.js';
import { t } from '../../i18n/index.js';
import { icon } from '../../icons.js';
import { esc, isHostnamePattern, proxyDisplayName } from '../../utils.js';

export function buildHealthIssues() {
  const issues = [];
  const status = store.engineStatus || (store.engineEnabled ? 'running' : 'stopped');
  if (status === 'disconnected') {
    issues.push({
      id: 'engine_disconnected',
      action: 'retry-engine',
      text: t('dash.engineDisconnected', { error: store.engineError || 'IPC unavailable' }),
      btnLabel: t('dash.engineRetry'),
    });
  } else if (status === 'failed') {
    issues.push({
      id: 'engine_failed',
      action: 'retry-engine',
      text: t('dash.engineFailed', { error: store.engineError || 'Unknown error' }),
      btnLabel: t('dash.engineRetry'),
    });
  }

  if (Array.isArray(store.storageNotices)) {
    for (let i = 0; i < store.storageNotices.length; i++) {
      const n = store.storageNotices[i];
      if (!n || !n.message) continue;
      issues.push({
        id: `storage_${i}`,
        action: 'fix-activity',
        text: n.backupPath ? `${n.message} (${n.backupPath})` : n.message,
        btnLabel: t('overview.viewLogs'),
      });
    }
  }

  const dnsRuleCount = store.rules.filter((r) => r.enabled && isHostnamePattern(r.targetHosts)).length;
  if (!store.dnsEnabled && dnsRuleCount > 0) {
    issues.push({
      id: 'dns',
      action: 'fix-dns',
      text: t('dash.healthDns', { count: dnsRuleCount }),
      btnLabel: t('ruleEdit.enableDnsNow'),
    });
  }

  const defProxy = store.effectiveDefaultProxy;
  const downProxyIds = new Set();
  for (const r of store.rules) {
    if (!r.enabled || r.action === 'DIRECT' || r.action === 'BLOCK') continue;
    const target = r.action === 'DEFAULT'
      ? defProxy
      : store.proxies.find((p) => p.id === r.action);
    if (target && target.health?.status === 'error' && !downProxyIds.has(target.id)) {
      downProxyIds.add(target.id);
      issues.push({
        id: `proxy_${target.id}`,
        action: 'fix-proxy',
        proxyId: target.id,
        text: t('dash.healthProxyDown', { name: proxyDisplayName(target) }),
        btnLabel: t('dash.testNow'),
      });
    }
  }

  const warnCount = store.activityLogs.filter((l) => l.level === 'ERROR' || l.level === 'WARN').length;
  if (warnCount > 0) {
    issues.push({
      id: 'activity',
      action: 'fix-activity',
      text: t('dash.healthActivityWarn', { count: warnCount }),
      btnLabel: t('overview.viewLogs'),
    });
  }
  return issues;
}

export function renderHealthStripHtml() {
  const issues = buildHealthIssues();
  if (issues.length === 0) return '';
  return issues.map((issue) => `
    <div class="callout callout-warn" style="align-items:center;padding:7px 12px">
      <span style="display:flex;align-items:center;gap:8px;min-width:0">
        ${icon('alert', 14)}
        <span>${esc(issue.text)}</span>
      </span>
      <button class="btn btn-sm" data-dash-action="${esc(issue.action)}" ${issue.proxyId ? `data-proxy-id="${esc(issue.proxyId)}"` : ''}>${esc(issue.btnLabel)}</button>
    </div>
  `).join('');
}
