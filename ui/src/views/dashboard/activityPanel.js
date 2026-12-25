import { store } from '../../state.js';
import { t } from '../../i18n/index.js';
import { appAvatar, appDisplayMeta } from '../../icons.js';
import { esc, isSystemNoiseProcess, matchPatternList, proxyDisplayName } from '../../utils.js';

function formatRouteBadge(c) {
  const raw = String(c.routeLabel || '');
  if (c.routeKind === 'proxy') {
    const matched = store.proxies.find((p) => p.host && p.port && raw.includes(`${p.host}:${p.port}`));
    if (matched) return proxyDisplayName(matched);
    return raw.replace(/^Proxy\s+/i, '');
  }
  return raw;
}

export function collectUnproxiedApps() {
  const map = new Map();
  for (let i = store.connections.length - 1; i >= 0; i--) {
    const c = store.connections[i];
    if (c.routeKind !== 'direct') continue;
    if (isSystemNoiseProcess(c.process, store.mutedProcesses)) continue;
    if (map.has(c.process)) continue;
    const covered = store.rules.some(
      (r) => r.enabled && r.action !== 'DIRECT' && matchPatternList(c.process, r.processNames)
    );
    if (covered) continue;
    map.set(c.process, c);
    if (map.size >= 12) break;
  }
  return map;
}

export function renderActivityPanelHtml(unproxiedMap) {
  if (store.dashConnTab === 'unproxied') {
    const apps = Array.from(unproxiedMap.values());
    if (apps.length === 0) {
      return `
        <div class="empty-state" style="padding:36px 16px">
          <div class="card-sub">${esc(t('dash.unproxiedEmpty'))}</div>
        </div>
      `;
    }
    return apps.map((c) => {
      const meta = appDisplayMeta(c.process);
      return `
        <div class="settings-row" style="padding:9px 14px">
          <div style="display:flex;align-items:center;gap:10px;min-width:0">
            ${appAvatar(c.process, 'sm')}
            <div style="min-width:0">
              <div style="font-size:12.5px;font-weight:600;line-height:1.25" class="cell-ellipsis">${esc(meta.short)}</div>
              <div class="mono cell-ellipsis" style="font-size:11px;color:var(--text-tertiary);line-height:1.3">${esc(c.destination)}:${esc(c.port)}</div>
            </div>
          </div>
          <button class="btn btn-sm" data-dash-pull="${esc(c.process)}" style="flex-shrink:0;height:26px">
            ${esc(t('dash.pullToProxy'))}
          </button>
        </div>
      `;
    }).join('');
  }

  const recentFocused = store.connections
    .filter((c) => c.routeKind !== 'direct')
    .slice(-18)
    .reverse();

  if (recentFocused.length === 0) {
    return `
      <div class="empty-state" style="padding:36px 16px">
        <div class="card-sub">${esc(t('conn.emptyFocused'))}</div>
      </div>
    `;
  }

  return `
    <div class="dash-conn-head">
      <span>${esc(t('dash.colSource'))}</span>
      <span>${esc(t('dash.colTarget'))}</span>
      <span>${esc(t('dash.colProto'))}</span>
      <span style="text-align:right">${esc(t('dash.colRoute'))}</span>
    </div>
    ${recentFocused.map((c) => {
      const meta = appDisplayMeta(c.process);
      return `
        <div class="dash-conn-row" data-dash-conn="${c.id}">
          <div style="display:flex;align-items:center;gap:7px;min-width:0">
            ${appAvatar(c.process, 'sm')}
            <span class="cell-ellipsis" style="font-weight:550">${esc(meta.short)}</span>
          </div>
          <span class="mono cell-ellipsis" style="font-size:11.5px;color:var(--text-secondary)">${esc(c.destination)}:${esc(c.port)}</span>
          <span class="mono" style="font-size:11px;color:var(--text-tertiary)">${esc(c.protocol || 'TCP')}</span>
          <div style="display:flex;justify-content:flex-end;min-width:0">
            <span class="pill ${c.routeKind === 'block' ? 'pill-block' : 'pill-proxy'} dash-route-pill" title="${esc(c.routeLabel)}">${esc(formatRouteBadge(c))}</span>
          </div>
        </div>
      `;
    }).join('')}
  `;
}
