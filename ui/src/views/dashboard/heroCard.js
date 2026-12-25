import { store } from '../../state.js';
import { t } from '../../i18n/index.js';
import { icon } from '../../icons.js';
import { esc, proxyDisplayName } from '../../utils.js';
import { proxyHealthPillHtml } from '../../dom.js';

export function renderHeroCardHtml() {
  const defProxy = store.effectiveDefaultProxy;
  const status = store.engineStatus || (store.engineEnabled ? 'running' : 'stopped');
  const running = status === 'running';
  const busy = status === 'starting';
  const pillCls = running ? 'pill-proxy' : (status === 'failed' || status === 'disconnected') ? 'pill-block' : 'pill-warn';
  const dotCls = running ? 'active' : 'paused';
  const statusLabelKey = status === 'running'
    ? 'status.running'
    : status === 'starting'
      ? 'status.starting'
      : status === 'disconnected'
        ? 'status.disconnected'
        : status === 'failed'
          ? 'status.failed'
          : 'status.paused';
  const endpointText = defProxy
    ? (defProxy.type === 'chain'
      ? `CHAIN · ${defProxy.chain?.length || 0}`
      : `${defProxy.type.toUpperCase()} · ${defProxy.host}:${defProxy.port}`)
    : t('dash.noProxy');

  const mainValue = defProxy
    ? (defProxy.health?.exitIp || proxyDisplayName(defProxy))
    : t('dash.noProxy');

  const healthPill = defProxy
    ? proxyHealthPillHtml(defProxy, store.testingProxyIds.has(defProxy.id), { compact: true })
    : '';

  return `
    <div class="dash-hero-top">
      <span class="pill ${pillCls}" style="height:22px;gap:6px;flex-shrink:0" title="${esc(store.engineError || '')}">
        <span class="status-dot ${dotCls}" style="width:7px;height:7px"></span>
        <span>${esc(t(statusLabelKey))}</span>
      </span>
      <span class="mono cell-ellipsis" style="font-size:11.5px;color:var(--text-tertiary)">
        ${esc(endpointText)}
      </span>
    </div>

    <div class="dash-hero-main">
      <div class="dash-hero-info">
        <div class="dash-hero-value ${defProxy?.health?.exitIp ? 'mono' : ''} cell-ellipsis">${esc(mainValue)}</div>
        <div class="dash-hero-pills">
          ${defProxy?.health?.exitRegion ? `<span class="pill pill-neutral" style="height:20px;font-size:10.5px">${icon('globe', 11)} ${esc(defProxy.health.exitRegion)}</span>` : ''}
          ${healthPill}
          ${!defProxy ? `
            <button class="btn btn-primary btn-sm" data-dash-action="add-proxy" style="height:24px">
              ${icon('plus', 12)} ${esc(t('dash.addProxyNow'))}
            </button>
          ` : ''}
        </div>
      </div>

      <button
        class="dash-power-btn ${running ? '' : 'paused'}"
        data-dash-action="toggle-engine"
        ${busy ? 'disabled' : ''}
        title="${esc(running ? t('overview.pauseBtn') : t('overview.resumeBtn'))}"
        aria-label="${esc(running ? t('overview.pauseBtn') : t('overview.resumeBtn'))}"
      >
        ${icon(running ? 'pause' : 'play', 20)}
      </button>
    </div>

    <div class="dash-hero-foot">
      <div style="display:flex;align-items:center;gap:6px;min-width:0">
        <span class="card-sub cell-ellipsis" style="font-size:11.5px">
          ${defProxy
            ? esc(defProxy.health?.exitIp ? proxyDisplayName(defProxy) : (defProxy.health?.checkedAt || t('dash.clickToTest')))
            : esc(t('dash.defaultProxy'))}
        </span>
      </div>
      <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
        ${defProxy ? `
          <button class="btn btn-ghost btn-icon sm" data-dash-action="test-default" title="${esc(t('dash.testNow'))}">
            ${icon('zap', 13)}
          </button>
        ` : ''}
        <button class="btn btn-ghost btn-sm" data-dash-action="go-proxies" style="height:24px;padding:0 6px;font-size:11.5px">
          ${esc(t('proxies.title'))} ${icon('chevronRight', 12)}
        </button>
      </div>
    </div>
  `;
}

export function renderTrafficCardHtml() {
  let proxyCount = 0;
  let directCount = 0;
  let blockCount = 0;
  for (const c of store.connections) {
    if (c.routeKind === 'proxy') proxyCount++;
    else if (c.routeKind === 'block') blockCount++;
    else directCount++;
  }
  const total = Math.max(1, proxyCount + directCount + blockCount);

  return `
    <div class="dash-metric-head">
      <span class="card-sub" style="font-weight:600">${esc(t('dash.trafficSplit'))}</span>
      <span class="pill pill-neutral num" style="height:20px;font-size:10.5px">${store.connections.length}</span>
    </div>

    <div class="dash-metric-counts">
      <button class="dash-stat-btn" data-dash-action="jump-focused">
        <span class="dash-stat-num num" style="color:var(--proxy-fg)">${proxyCount}</span>
        <span class="dash-stat-lbl">${esc(t('dash.proxyCount'))}</span>
      </button>
      <button class="dash-stat-btn" data-dash-action="jump-focused">
        <span class="dash-stat-num num" style="color:var(--block-fg)">${blockCount}</span>
        <span class="dash-stat-lbl">${esc(t('dash.blockCount'))}</span>
      </button>
      <button class="dash-stat-btn" data-dash-action="jump-direct">
        <span class="dash-stat-num num" style="color:var(--direct-fg)">${directCount}</span>
        <span class="dash-stat-lbl">${esc(t('dash.directCount'))}</span>
      </button>
    </div>

    <div class="split-bar" style="height:7px">
      <div class="split-seg-proxy" style="width:${(proxyCount / total) * 100}%"></div>
      <div class="split-seg-block" style="width:${(blockCount / total) * 100}%"></div>
      <div class="split-seg-direct" style="width:${(directCount / total) * 100}%"></div>
    </div>
  `;
}

export function renderRulesCardHtml() {
  const activeRules = store.rules.filter((r) => r.enabled).length;
  const totalRules = store.rules.length;

  return `
    <div class="dash-metric-head">
      <span class="card-sub" style="font-weight:600">${esc(t('dash.activeRules'))}</span>
      <button class="btn btn-ghost btn-sm" data-dash-action="sim-rule" style="height:24px;padding:0 6px;font-size:11.5px">
        ${icon('flask', 12)} ${esc(t('rules.testMatch'))}
      </button>
    </div>

    <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px">
      <div style="display:flex;align-items:baseline;gap:6px">
        <span style="font-family:var(--font-display);font-size:24px;font-weight:700;line-height:1" class="num">${activeRules}</span>
        <span class="card-sub num" style="font-size:12px">/ ${totalRules}</span>
      </div>
      <button class="btn btn-ghost btn-sm" data-dash-action="go-rules" style="height:24px;padding:0 6px;font-size:11.5px">
        ${esc(t('nav.rules'))} ${icon('chevronRight', 12)}
      </button>
    </div>

    <div class="dash-metric-actions">
      <button class="btn btn-sm" data-dash-action="add-rule" style="height:26px;flex:1;justify-content:center">
        ${icon('plus', 12)} ${esc(t('dash.addRule'))}
      </button>
      <button class="btn btn-sm" data-dash-action="open-templates" style="height:26px;flex:1;justify-content:center">
        ${icon('sparkles', 12)} ${esc(t('rules.fromTemplate'))}
      </button>
    </div>
  `;
}
