import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon, appAvatar, appDisplayMeta } from '../icons.js';
import { esc, isHostnamePattern, isSystemNoiseProcess, matchPatternList, proxyDisplayName } from '../utils.js';
import { patchHtml, proxyHealthPillHtml, ruleActionPillHtml } from '../dom.js';

function buildHealthIssues() {
  const issues = [];
  const dnsRuleCount = store.rules.filter((r) => r.enabled && isHostnamePattern(r.targetHosts)).length;
  if (!store.dnsEnabled && dnsRuleCount > 0) {
    issues.push({
      id: 'dns',
      action: 'fix-dns',
      text: t('overview.healthDns', { count: dnsRuleCount }),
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
        text: t('overview.healthProxyDown', { name: proxyDisplayName(target) }),
        btnLabel: t('overview.testNow'),
      });
    }
  }
  const warnCount = store.activityLogs.filter((l) => l.level === 'ERROR' || l.level === 'WARN').length;
  if (warnCount > 0) {
    issues.push({
      id: 'activity',
      action: 'fix-activity',
      text: t('overview.healthActivityWarn', { count: warnCount }),
      btnLabel: t('overview.viewLogs'),
    });
  }
  return issues;
}

function setSlotIfChanged(root, slotKey, selector, html, hideWhenEmpty = false) {
  const cache = root._ovKeys || (root._ovKeys = {});
  patchHtml(root.querySelector(selector), html, cache, slotKey, { hideWhenEmpty });
}

export function mountOverview(root, actions) {
  root._ovKeys = {};
  root._ovUnproxied = new Map();

  root.innerHTML = `
    <div class="overview-header">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap">
        <h1 class="view-title" style="font-size:18.5px">${esc(t('overview.title'))}</h1>
        <div id="ov-header-status" style="display:flex;align-items:center;gap:8px;min-width:0"></div>
      </div>
      <div id="ov-header-action" style="flex-shrink:0"></div>
    </div>

    <div class="overview-layout" id="ov-scroll-container">
      <div id="ov-health-slot" style="display:flex;flex-direction:column;gap:6px;flex-shrink:0" hidden></div>
      <div id="ov-onboard-slot" style="flex-shrink:0" hidden></div>

      <div class="overview-metrics">
        <div class="overview-metric-card" id="ov-proxy-card"></div>
        <div class="overview-metric-card" id="ov-traffic-card"></div>
        <div class="overview-metric-card" id="ov-rules-card"></div>
      </div>

      <div class="overview-bottom-grid">
        <div class="card-panel" style="height:100%">
          <div class="card-panel-head">
            <h3 class="card-title">${esc(t('overview.perAppTitle'))}</h3>
            <button class="btn btn-ghost btn-sm" data-ov-action="go-rules">${esc(t('nav.rules'))} ${icon('chevronRight', 13)}</button>
          </div>
          <div class="card-panel-body" id="ov-perapp-body"></div>
        </div>

        <div class="overview-right-stack">
          <div class="card-panel overview-unproxied-panel">
            <div class="card-panel-head">
              <h3 class="card-title">${esc(t('overview.unproxiedTitle'))}</h3>
              <span class="pill pill-neutral num" id="ov-unproxied-count" hidden>0</span>
            </div>
            <div class="card-panel-body" id="ov-unproxied-body"></div>
          </div>

          <div class="card-panel" style="flex:1;min-height:0">
            <div class="card-panel-head">
              <h3 class="card-title">${esc(t('overview.recentProxied'))}</h3>
              <button class="btn btn-ghost btn-sm" data-ov-action="go-conn">${esc(t('overview.viewAll'))} ${icon('chevronRight', 13)}</button>
            </div>
            <div class="card-panel-body" id="ov-recent-body"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  root.onclick = async (e) => {
    const actionBtn = e.target.closest('[data-ov-action]');
    if (actionBtn) {
      const act = actionBtn.dataset.ovAction;
      if (act === 'toggle-engine') return actions.toggleEngine();
      if (act === 'add-proxy') return actions.openProxyEditor(null);
      if (act === 'add-rule') return actions.openRuleEditor(null);
      if (act === 'open-templates') return actions.openTemplatesModal();
      if (act === 'go-proxies') return actions.navigate('proxies');
      if (act === 'go-rules') return actions.navigate('rules');
      if (act === 'go-conn') return actions.navigate('connections');
      if (act === 'jump-focused') { store.connSegment = 'focused'; return actions.navigate('connections'); }
      if (act === 'jump-direct') { store.connSegment = 'direct'; return actions.navigate('connections'); }
      if (act === 'sim-rule') return actions.openSimulatorModal();
      if (act === 'test-default') {
        const dp = store.effectiveDefaultProxy;
        if (dp) actions.testProxy(dp, true);
        return;
      }
      if (act === 'fix-dns') {
        await actions.updateSetting('dnsEnabled', true);
        actions.showToast(t('toast.dnsEnabled'));
        return;
      }
      if (act === 'fix-activity') return actions.navigate('activity');
      if (act === 'fix-proxy') {
        const p = store.proxies.find((x) => x.id === actionBtn.dataset.proxyId);
        if (p) actions.testProxy(p, true);
        return;
      }
    }

    const ruleToggle = e.target.closest('[data-ov-rule-toggle]');
    if (ruleToggle) {
      e.stopPropagation();
      actions.toggleRule(ruleToggle.dataset.ovRuleToggle);
      return;
    }

    const ruleRow = e.target.closest('[data-ov-rule]');
    if (ruleRow) {
      actions.navigate('rules');
      actions.openRuleEditor(ruleRow.dataset.ovRule);
      return;
    }

    const pullBtn = e.target.closest('[data-ov-pull]');
    if (pullBtn) {
      const sample = root._ovUnproxied?.get(pullBtn.dataset.ovPull);
      if (sample) actions.quickRuleFromConnection(sample, 'DEFAULT');
      return;
    }

    const connRow = e.target.closest('[data-ov-conn]');
    if (connRow) {
      const id = Number(connRow.dataset.ovConn);
      actions.navigate('connections');
      actions.selectConnection(id);
    }
  };

  updateOverview(root);
}

export function updateOverview(root) {
  const defProxy = store.effectiveDefaultProxy;
  const activeRules = store.rules.filter((r) => r.enabled).length;
  const totalRules = store.rules.length;

  // 1. Compact Header Engine Status Pill & Action Button
  const statusPillHtml = `
    <span class="pill ${store.engineEnabled ? 'pill-proxy' : 'pill-warn'}" style="height:22px;gap:6px">
      <span class="status-dot ${store.engineEnabled ? 'active' : 'paused'}" style="width:7px;height:7px"></span>
      <span>${esc(store.engineEnabled ? t('overview.engineOn') : t('overview.enginePaused'))}</span>
    </span>
    <span style="font-size:12px;color:var(--text-tertiary)" class="cell-ellipsis">
      ${esc(store.activeProfile)}
    </span>
  `;
  setSlotIfChanged(root, 'headerStatus', '#ov-header-status', statusPillHtml);

  const headerActionHtml = `
    <button class="btn btn-sm ${store.engineEnabled ? '' : 'btn-primary'}" data-ov-action="toggle-engine">
      ${icon(store.engineEnabled ? 'pause' : 'play', 12)}
      <span>${esc(store.engineEnabled ? t('overview.pauseBtn') : t('overview.resumeBtn'))}</span>
    </button>
  `;
  setSlotIfChanged(root, 'headerAction', '#ov-header-action', headerActionHtml);

  // 2. Health Strip (compact, zero-footprint when healthy)
  const healthIssues = buildHealthIssues();
  const healthHtml = healthIssues.length > 0 ? healthIssues.map((issue) => `
    <div class="callout callout-warn" style="align-items:center;padding:7px 12px">
      <span style="display:flex;align-items:center;gap:8px;min-width:0">
        ${icon('alert', 14)}
        <span>${esc(issue.text)}</span>
      </span>
      <button class="btn btn-sm" data-ov-action="${esc(issue.action)}" ${issue.proxyId ? `data-proxy-id="${esc(issue.proxyId)}"` : ''}>${esc(issue.btnLabel)}</button>
    </div>
  `).join('') : '';
  const healthEl = root.querySelector('#ov-health-slot');
  if (healthEl) healthEl.style.display = healthHtml ? 'flex' : 'none';
  setSlotIfChanged(root, 'health', '#ov-health-slot', healthHtml, true);

  // 3. Onboarding Card (hidden when configured)
  const needsOnboarding = store.proxies.length === 0 || store.rules.length === 0;
  const onboardHtml = needsOnboarding ? `
    <div class="card" style="padding:13px 15px;border:1px solid var(--accent-border);background:linear-gradient(180deg, var(--accent-soft), var(--bg-card) 75%)">
      <div class="card-header" style="margin-bottom:8px">
        <div class="card-title" style="display:flex;align-items:center;gap:6px">
          <span style="color:var(--accent);display:inline-flex">${icon('sparkles', 14)}</span>
          ${esc(t('overview.onboardingTitle'))}
        </div>
        <div class="card-sub">${esc(t('overview.onboardingSub'))}</div>
      </div>
      <div class="bento-grid-2" style="margin-bottom:0;gap:10px">
        <div class="card" style="padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div style="min-width:0">
            <div style="font-weight:600;font-size:12.5px">${esc(t('overview.step1Title'))}</div>
            <div class="card-sub cell-ellipsis" style="font-size:11.5px">${esc(t('overview.step1Desc'))}</div>
          </div>
          <button class="btn btn-primary btn-sm" data-ov-action="add-proxy">${icon('plus', 12)} ${esc(t('proxies.addProxy'))}</button>
        </div>
        <div class="card" style="padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div style="min-width:0">
            <div style="font-weight:600;font-size:12.5px">${esc(t('overview.step2Title'))}</div>
            <div class="card-sub cell-ellipsis" style="font-size:11.5px">${esc(t('overview.step2Desc'))}</div>
          </div>
          <button class="btn btn-sm" data-ov-action="open-templates">${icon('sparkles', 12)} ${esc(t('rules.fromTemplate'))}</button>
        </div>
      </div>
    </div>
  ` : '';
  setSlotIfChanged(root, 'onboard', '#ov-onboard-slot', onboardHtml, true);

  // 4. Compact Metric Card 1: Default Proxy
  const proxyCardHtml = `
    <div class="overview-metric-head">
      <div style="display:flex;align-items:center;gap:6px;min-width:0">
        <span class="card-sub" style="font-weight:600;white-space:nowrap">${esc(t('overview.defaultProxy'))}</span>
        ${defProxy ? proxyHealthPillHtml(defProxy, store.testingProxyIds.has(defProxy.id), { compact: true }) : ''}
      </div>
      ${defProxy ? `
        <div style="display:flex;align-items:center;gap:2px;flex-shrink:0">
          <button class="btn btn-ghost btn-icon sm" data-ov-action="test-default" title="${esc(t('overview.testNow'))}">${icon('zap', 13)}</button>
          <button class="btn btn-ghost btn-sm" data-ov-action="go-proxies" style="height:24px;padding:0 6px;font-size:11.5px">${esc(t('proxies.title'))}</button>
        </div>
      ` : ''}
    </div>
    ${defProxy ? `
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0">
        <span style="font-size:15px;font-weight:650;color:var(--text-primary)" class="cell-ellipsis">${esc(proxyDisplayName(defProxy))}</span>
        <span class="mono" style="font-size:11.5px;color:var(--text-secondary);white-space:nowrap;flex-shrink:0">
          ${defProxy.type === 'chain'
            ? `CHAIN · ${defProxy.chain?.length || 0}`
            : `${defProxy.type.toUpperCase()} · ${esc(defProxy.host)}:${defProxy.port}`}
        </span>
      </div>
      <div class="mono cell-ellipsis" style="font-size:11.5px;color:var(--text-tertiary);display:flex;align-items:center;gap:5px;min-height:17px">
        ${defProxy.health?.exitIp
          ? `${icon('globe', 12)}<span>${esc(defProxy.health.exitRegion ? `${defProxy.health.exitRegion} · ` : '')}${esc(defProxy.health.exitIp)}</span>`
          : `<span>${esc(defProxy.health?.checkedAt || '')}</span>`}
      </div>
    ` : `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <span style="font-size:13.5px;font-weight:600;color:var(--text-secondary)">${esc(t('overview.noProxy'))}</span>
        <button class="btn btn-primary btn-sm" data-ov-action="add-proxy">${icon('plus', 12)} ${esc(t('overview.addProxyNow'))}</button>
      </div>
    `}
  `;
  setSlotIfChanged(root, 'proxyCard', '#ov-proxy-card', proxyCardHtml);

  // 5. Compact Metric Card 2: Live Traffic Mix
  let proxyCount = 0;
  let directCount = 0;
  let blockCount = 0;
  for (const c of store.connections) {
    if (c.routeKind === 'proxy') proxyCount++;
    else if (c.routeKind === 'block') blockCount++;
    else directCount++;
  }
  const totalConn = Math.max(1, proxyCount + directCount + blockCount);
  const trafficCardHtml = `
    <div class="overview-metric-head">
      <span class="card-sub" style="font-weight:600">${esc(t('overview.trafficSplit'))}</span>
      <span class="pill pill-neutral num" style="height:20px;font-size:10.5px">${store.connections.length}</span>
    </div>
    <div style="display:flex;align-items:baseline;gap:14px">
      <button class="btn-ghost" data-ov-action="jump-focused" style="border:none;padding:0;cursor:pointer;display:inline-flex;align-items:baseline;gap:4px">
        <span style="font-size:20px;font-weight:700;color:var(--proxy-fg)" class="num">${proxyCount}</span>
        <span style="font-size:11.5px;color:var(--text-secondary)">${esc(t('overview.proxyCount'))}</span>
      </button>
      <button class="btn-ghost" data-ov-action="jump-focused" style="border:none;padding:0;cursor:pointer;display:inline-flex;align-items:baseline;gap:4px">
        <span style="font-size:20px;font-weight:700;color:var(--block-fg)" class="num">${blockCount}</span>
        <span style="font-size:11.5px;color:var(--text-secondary)">${esc(t('overview.blockCount'))}</span>
      </button>
      <button class="btn-ghost" data-ov-action="jump-direct" style="border:none;padding:0;cursor:pointer;display:inline-flex;align-items:baseline;gap:4px">
        <span style="font-size:20px;font-weight:700;color:var(--direct-fg)" class="num">${directCount}</span>
        <span style="font-size:11.5px;color:var(--text-secondary)">${esc(t('overview.directCount'))}</span>
      </button>
    </div>
    <div class="split-bar" style="height:6px;margin-top:2px">
      <div class="split-seg-proxy" style="width:${(proxyCount / totalConn) * 100}%"></div>
      <div class="split-seg-block" style="width:${(blockCount / totalConn) * 100}%"></div>
      <div class="split-seg-direct" style="width:${(directCount / totalConn) * 100}%"></div>
    </div>
  `;
  setSlotIfChanged(root, 'trafficCard', '#ov-traffic-card', trafficCardHtml);

  // 6. Compact Metric Card 3: Active Rules
  const rulesCardHtml = `
    <div class="overview-metric-head">
      <span class="card-sub" style="font-weight:600">${esc(t('overview.activeRules'))}</span>
      <button class="btn btn-ghost btn-sm" data-ov-action="sim-rule" style="height:24px;padding:0 6px;font-size:11.5px">
        ${icon('flask', 12)} ${esc(t('rules.testMatch'))}
      </button>
    </div>
    <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px">
      <div style="display:flex;align-items:baseline;gap:6px">
        <span style="font-family:var(--font-display);font-size:22px;font-weight:700;line-height:1" class="num">${activeRules}</span>
        <span class="card-sub num" style="font-size:12px">/ ${totalRules}</span>
      </div>
      <button class="btn btn-sm" data-ov-action="go-rules" style="height:24px;padding:0 8px;font-size:11.5px">${esc(t('nav.rules'))} ${icon('chevronRight', 12)}</button>
    </div>
    <div class="card-sub cell-ellipsis" style="font-size:11.5px;color:var(--text-tertiary)">
      ${esc(t('overview.totalRules', { total: totalRules }))}
    </div>
  `;
  setSlotIfChanged(root, 'rulesCard', '#ov-rules-card', rulesCardHtml);

  // 7. Left Panel: Per-App Quick Routing
  const appRules = store.rules.filter((r) => r.processNames && r.processNames.trim() !== '*');
  const perAppHtml = appRules.length === 0 ? `
    <div class="empty-state" style="padding:36px 16px">
      <div class="card-sub">${esc(t('overview.perAppEmpty'))}</div>
    </div>
  ` : appRules.map((r) => {
    const firstProc = r.processNames.split(/[;,]/)[0].trim();
    return `
      <div class="settings-row" data-ov-rule="${esc(r.id)}" style="cursor:pointer;padding:10px 15px">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1">
          ${appAvatar(firstProc, 'sm')}
          <div style="min-width:0;flex:1">
            <div style="font-size:12.5px;font-weight:600;color:${r.enabled ? 'var(--text-primary)' : 'var(--text-tertiary)'}" class="cell-ellipsis">
              ${esc(r.name || firstProc)}
            </div>
            <div class="mono cell-ellipsis" style="font-size:11px;color:var(--text-tertiary)">
              ${esc(r.processNames)}
            </div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-shrink:0">
          ${ruleActionPillHtml(r, store.proxies, store.defaultProxyId, { compactDefault: true })}
          <button class="switch ${r.enabled ? 'on' : ''}" data-ov-rule-toggle="${esc(r.id)}" style="transform:scale(0.86);transform-origin:right"></button>
        </div>
      </div>
    `;
  }).join('');
  setSlotIfChanged(root, 'perApp', '#ov-perapp-body', perAppHtml);

  // 8. Right-Top Panel: Unproxied Active User Apps (single-line header + fits 3 complete rows cleanly)
  const unproxiedMap = new Map();
  for (let i = store.connections.length - 1; i >= 0; i--) {
    const c = store.connections[i];
    if (c.routeKind !== 'direct') continue;
    if (isSystemNoiseProcess(c.process, store.mutedProcesses)) continue;
    if (unproxiedMap.has(c.process)) continue;
    const coveredByRule = store.rules.some(
      (r) => r.enabled && r.action !== 'DIRECT' && matchPatternList(c.process, r.processNames)
    );
    if (coveredByRule) continue;
    unproxiedMap.set(c.process, c);
    if (unproxiedMap.size >= 6) break;
  }
  root._ovUnproxied = unproxiedMap;
  const unproxiedApps = Array.from(unproxiedMap.values());
  const cntBadge = root.querySelector('#ov-unproxied-count');
  if (cntBadge) {
    cntBadge.hidden = unproxiedApps.length === 0;
    cntBadge.textContent = String(unproxiedApps.length);
  }
  const unproxiedHtml = unproxiedApps.length === 0 ? `
    <div class="empty-state" style="padding:20px 16px">
      <div class="card-sub">${esc(t('overview.unproxiedEmpty'))}</div>
    </div>
  ` : unproxiedApps.map((c) => {
    const meta = appDisplayMeta(c.process);
    return `
      <div class="settings-row" style="padding:8px 15px">
        <div style="display:flex;align-items:center;gap:10px;min-width:0">
          ${appAvatar(c.process, 'sm')}
          <div style="min-width:0">
            <div style="font-size:12.5px;font-weight:600;line-height:1.25" class="cell-ellipsis">${esc(meta.short)}</div>
            <div class="mono cell-ellipsis" style="font-size:11px;color:var(--text-tertiary);line-height:1.3">${esc(c.destination)}:${esc(c.port)}</div>
          </div>
        </div>
        <button class="btn btn-sm" data-ov-pull="${esc(c.process)}" style="flex-shrink:0;height:26px">
          ${esc(t('overview.pullToProxy'))}
        </button>
      </div>
    `;
  }).join('');
  setSlotIfChanged(root, 'unproxied', '#ov-unproxied-body', unproxiedHtml);

  // 9. Right-Bottom Panel: Recent Proxied & Blocked Connections (up to 12 scrollable rows)
  const recentFocused = store.connections
    .filter((c) => c.routeKind !== 'direct')
    .slice(-12)
    .reverse();
  const recentHtml = recentFocused.length === 0 ? `
    <div class="empty-state" style="padding:24px 16px">
      <div class="card-sub">${esc(t('conn.emptyFocused'))}</div>
    </div>
  ` : recentFocused.map((c) => {
    const meta = appDisplayMeta(c.process);
    return `
      <div class="settings-row" data-ov-conn="${c.id}" style="cursor:pointer;padding:8px 15px">
        <div style="display:flex;align-items:center;gap:10px;min-width:0">
          ${appAvatar(c.process, 'sm')}
          <div style="min-width:0">
            <div style="font-size:12.5px;font-weight:600;line-height:1.25" class="cell-ellipsis">${esc(meta.short)}</div>
            <div class="mono cell-ellipsis" style="font-size:11px;color:var(--text-secondary);line-height:1.3">${esc(c.destination)}:${esc(c.port)}</div>
          </div>
        </div>
        <span class="pill ${c.routeKind === 'block' ? 'pill-block' : 'pill-proxy'}">${esc(c.routeLabel)}</span>
      </div>
    `;
  }).join('');
  setSlotIfChanged(root, 'recent', '#ov-recent-body', recentHtml);
}
