import { store } from '../../state.js';
import { t } from '../../i18n/index.js';
import { icon } from '../../icons.js';
import { esc } from '../../utils.js';

export function renderControlStripHtml() {
  return `
    <button class="dash-ctrl-card dash-ctrl-btn" data-dash-action="open-profile" id="dash-profile-btn">
      <div class="dash-ctrl-left">
        <span class="dash-ctrl-icon">${icon('layers', 15)}</span>
        <div style="min-width:0">
          <div class="dash-ctrl-sub">${esc(t('profile.label'))}</div>
          <div class="dash-ctrl-title cell-ellipsis">${esc(store.activeProfile)}</div>
        </div>
      </div>
      <span style="color:var(--text-tertiary);display:inline-flex;flex-shrink:0">${icon('chevronDown', 14)}</span>
    </button>

    <div class="dash-ctrl-card">
      <div class="dash-ctrl-left">
        <span class="dash-ctrl-icon">${icon('globe', 15)}</span>
        <div style="min-width:0">
          <div class="dash-ctrl-title cell-ellipsis">${esc(t('overview.dnsTitle'))}</div>
          <div class="dash-ctrl-sub cell-ellipsis">${esc(t('dash.dnsSub'))}</div>
        </div>
      </div>
      <button
        class="switch ${store.dnsEnabled ? 'on' : ''}"
        data-dash-action="toggle-dns"
        role="switch"
        aria-checked="${store.dnsEnabled}"
      ></button>
    </div>

    <div class="dash-ctrl-card">
      <div class="dash-ctrl-left">
        <span class="dash-ctrl-icon">${icon('activity', 15)}</span>
        <div style="min-width:0">
          <div class="dash-ctrl-title cell-ellipsis">${esc(t('dash.trafficLogTitle'))}</div>
          <div class="dash-ctrl-sub cell-ellipsis">${esc(t('dash.trafficLogSub'))}</div>
        </div>
      </div>
      <button
        class="switch ${store.trafficLogging ? 'on' : ''}"
        data-dash-action="toggle-logging"
        role="switch"
        aria-checked="${store.trafficLogging}"
      ></button>
    </div>
  `;
}
