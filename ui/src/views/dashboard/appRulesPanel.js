import { store } from '../../state.js';
import { t } from '../../i18n/index.js';
import { appAvatar } from '../../icons.js';
import { esc } from '../../utils.js';
import { ruleActionPillHtml } from '../../dom.js';

export function renderAppRulesPanelHtml() {
  const appRules = store.rules.filter((r) => r.processNames && r.processNames.trim() !== '*');
  if (appRules.length === 0) {
    return `
      <div class="empty-state" style="padding:36px 16px">
        <div class="card-sub">${esc(t('dash.perAppEmpty'))}</div>
      </div>
    `;
  }

  return `
    <div class="dash-app-grid">
      ${appRules.map((r) => {
        const firstProc = r.processNames.split(/[;,]/)[0].trim();
        return `
          <div class="dash-app-tile" data-dash-rule="${esc(r.id)}">
            <div class="dash-app-tile-main">
              ${appAvatar(firstProc, 'sm')}
              <div class="dash-app-tile-meta">
                <div class="dash-app-tile-name cell-ellipsis" style="color:${r.enabled ? 'var(--text-primary)' : 'var(--text-tertiary)'}">
                  ${esc(r.name || firstProc)}
                </div>
                <div style="display:flex;align-items:center;min-width:0">
                  ${ruleActionPillHtml(r, store.proxies, store.defaultProxyId, { compactDefault: true })}
                </div>
              </div>
            </div>
            <button
              class="switch ${r.enabled ? 'on' : ''}"
              data-dash-rule-toggle="${esc(r.id)}"
              style="transform:scale(0.8);transform-origin:right;flex-shrink:0"
              aria-label="${esc(r.name || firstProc)}"
            ></button>
          </div>
        `;
      }).join('')}
    </div>
  `;
}
