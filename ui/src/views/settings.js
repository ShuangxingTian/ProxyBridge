import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon } from '../icons.js';
import { esc } from '../utils.js';
import { patchHtml, setText } from '../dom.js';

export function mountSettings(root, actions) {
  root._settingsCache = {};

  root.innerHTML = `
    <div class="view-header">
      <div class="view-title-group">
        <h1 class="view-title">${esc(t('settings.title'))}</h1>
        <p class="view-subtitle">${esc(t('settings.subtitle'))}</p>
      </div>
    </div>

    <div class="view-scroll" style="max-width:780px">
      <div class="settings-group">
        <div class="settings-group-title">${esc(t('settings.appearanceGroup'))}</div>
        <div class="card" style="padding:0;overflow:hidden">
          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('settings.language'))}</div>
              <div class="settings-row-desc">${esc(t('settings.languageDesc'))}</div>
            </div>
            <div class="segmented">
              <button class="seg-btn" data-set-lang="system">${esc(t('settings.langSystem'))}</button>
              <button class="seg-btn" data-set-lang="zh-CN">${esc(t('settings.langZh'))}</button>
              <button class="seg-btn" data-set-lang="en">${esc(t('settings.langEn'))}</button>
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('settings.theme'))}</div>
              <div class="settings-row-desc">${esc(t('settings.themeDesc'))}</div>
            </div>
            <div class="segmented">
              <button class="seg-btn" data-set-theme="system">${esc(t('settings.themeSystem'))}</button>
              <button class="seg-btn" data-set-theme="light">${esc(t('settings.themeLight'))}</button>
              <button class="seg-btn" data-set-theme="dark">${esc(t('settings.themeDark'))}</button>
            </div>
          </div>

          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('settings.accent'))}</div>
              <div class="settings-row-desc">${esc(t('settings.accentDesc'))}</div>
            </div>
            <div class="segmented">
              <button class="seg-btn" data-set-accent="warm">${esc(t('settings.accentWarm'))}</button>
              <button class="seg-btn" data-set-accent="blue">${esc(t('settings.accentBlue'))}</button>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-title">${esc(t('settings.engineGroup'))}</div>
        <div class="card" style="padding:0;overflow:hidden">
          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('overview.dnsTitle'))}</div>
              <div class="settings-row-desc">${esc(t('overview.dnsDesc'))}</div>
            </div>
            <button class="switch" id="set-sw-dns"></button>
          </div>
          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('overview.loggingTitle'))}</div>
              <div class="settings-row-desc">${esc(t('overview.loggingDesc'))}</div>
            </div>
            <button class="switch" id="set-sw-log"></button>
          </div>
          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('settings.autoClear'))}</div>
              <div class="settings-row-desc">${esc(t('settings.autoClearDesc'))}</div>
            </div>
            <button class="switch" id="set-sw-autoclear"></button>
          </div>
          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('settings.exitIpCheck'))}</div>
              <div class="settings-row-desc">${esc(t('settings.exitIpCheckDesc'))}</div>
            </div>
            <button class="switch" id="set-sw-exitip"></button>
          </div>
          <div class="settings-row" id="set-exitip-endpoint-row">
            <div style="flex:1;min-width:0">
              <div class="settings-row-title">${esc(t('settings.exitIpEndpoint'))}</div>
              <div class="settings-row-desc">${esc(t('settings.exitIpEndpointDesc'))}</div>
            </div>
            <input class="input mono" id="set-exitip-endpoint" style="width:240px;flex-shrink:0" placeholder="https://api.ip.sb/geoip" />
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-title">${esc(t('settings.systemGroup'))}</div>
        <div class="card" style="padding:0;overflow:hidden">
          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('settings.startup'))}</div>
              <div class="settings-row-desc" id="set-sw-startup-desc">${esc(t('settings.startupDesc'))}</div>
            </div>
            <button class="switch" id="set-sw-startup"></button>
          </div>
          <div class="settings-row">
            <div>
              <div class="settings-row-title">${esc(t('settings.closeToTray'))}</div>
              <div class="settings-row-desc">${esc(t('settings.closeToTrayDesc'))}</div>
            </div>
            <button class="switch" id="set-sw-tray"></button>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-title">${esc(t('settings.noiseGroup'))}</div>
        <div class="card">
          <div class="card-sub" style="margin-bottom:10px">${esc(t('settings.noiseDesc'))}</div>
          <div id="set-muted-chips" style="display:flex;flex-wrap:wrap;gap:6px"></div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-title">${esc(t('settings.diagGroup'))}</div>
        <div class="card" style="padding:0;overflow:hidden">
          <div class="settings-row" id="set-open-activity" style="cursor:pointer">
            <div>
              <div class="settings-row-title" style="display:flex;align-items:center;gap:8px">
                <span>${esc(t('settings.activityLogs'))}</span>
                <span class="pill pill-warn num" id="set-alert-pill" hidden>0</span>
              </div>
              <div class="settings-row-desc">${esc(t('settings.activityLogsDesc'))}</div>
            </div>
            <button class="btn btn-sm">${esc(t('overview.viewLogs'))} ${icon('chevronRight', 13)}</button>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-title">${esc(t('settings.aboutGroup'))}</div>
        <div class="card" style="padding:0;overflow:hidden">
          <div class="settings-row">
            <div>
              <div class="settings-row-title">ProxyBridge</div>
              <div class="settings-row-desc mono">${esc(t('settings.version'))} ${esc(store.version)} · ${esc(store.platform)} · MIT License</div>
            </div>
            <button class="btn btn-sm" id="set-check-update">${icon('refresh', 12)} ${esc(t('settings.checkUpdate'))}</button>
          </div>
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-set-lang]').forEach((b) => {
    b.addEventListener('click', () => actions.setLanguage(b.dataset.setLang));
  });
  root.querySelectorAll('[data-set-theme]').forEach((b) => {
    b.addEventListener('click', () => actions.setTheme(b.dataset.setTheme));
  });
  root.querySelectorAll('[data-set-accent]').forEach((b) => {
    b.addEventListener('click', () => actions.setAccent(b.dataset.setAccent));
  });

  root.querySelector('#set-sw-dns')?.addEventListener('click', () => actions.updateSetting('dnsEnabled', !store.dnsEnabled));
  root.querySelector('#set-sw-log')?.addEventListener('click', () => actions.updateSetting('trafficLogging', !store.trafficLogging));
  root.querySelector('#set-sw-autoclear')?.addEventListener('click', () => actions.updateSetting('autoClearLogs', !store.autoClearLogs));
  root.querySelector('#set-sw-exitip')?.addEventListener('click', () => actions.updateSetting('exitIpCheckEnabled', !store.exitIpCheckEnabled));
  root.querySelector('#set-exitip-endpoint')?.addEventListener('change', (e) => {
    const val = e.target.value.trim() || 'https://api.ip.sb/geoip';
    actions.updateSetting('exitIpEndpoint', val);
  });
  root.querySelector('#set-sw-startup')?.addEventListener('click', () => {
    if (store.runAtStartupSupported === false) return;
    actions.updateSetting('runAtStartup', !store.runAtStartup);
  });
  root.querySelector('#set-sw-tray')?.addEventListener('click', () => actions.updateSetting('closeToTray', !store.closeToTray));
  root.querySelector('#set-open-activity')?.addEventListener('click', () => actions.navigate('activity'));
  root.querySelector('#set-check-update')?.addEventListener('click', () => actions.checkUpdates());

  root.querySelector('#set-muted-chips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-unmute-proc]');
    if (btn) actions.unmuteProcessInView(btn.dataset.unmuteProc);
  });

  updateSettings(root);
}

export function updateSettings(root) {
  root.querySelectorAll('[data-set-lang]').forEach((b) => {
    b.classList.toggle('active', b.dataset.setLang === store.language);
  });
  root.querySelectorAll('[data-set-theme]').forEach((b) => {
    b.classList.toggle('active', b.dataset.setTheme === store.theme);
  });
  root.querySelectorAll('[data-set-accent]').forEach((b) => {
    b.classList.toggle('active', b.dataset.setAccent === store.accent);
  });

  const setSw = (id, on) => root.querySelector(id)?.classList.toggle('on', Boolean(on));
  setSw('#set-sw-dns', store.dnsEnabled);
  setSw('#set-sw-log', store.trafficLogging);
  setSw('#set-sw-autoclear', store.autoClearLogs);
  setSw('#set-sw-exitip', store.exitIpCheckEnabled);
  const endpointRow = root.querySelector('#set-exitip-endpoint-row');
  if (endpointRow) endpointRow.hidden = !store.exitIpCheckEnabled;
  const endpointInput = root.querySelector('#set-exitip-endpoint');
  if (endpointInput && document.activeElement !== endpointInput) {
    endpointInput.value = store.exitIpEndpoint || 'https://api.ip.sb/geoip';
  }
  const startupSupported = store.runAtStartupSupported !== false;
  const startupSw = root.querySelector('#set-sw-startup');
  if (startupSw) {
    startupSw.disabled = !startupSupported;
    startupSw.classList.toggle('on', Boolean(startupSupported && store.runAtStartup));
  }
  const startupDesc = root.querySelector('#set-sw-startup-desc');
  if (startupDesc) {
    setText(startupDesc, startupSupported ? t('settings.startupDesc') : t('settings.startupUnsupportedDesc'));
  }
  setSw('#set-sw-tray', store.closeToTray);

  const alertCount = store.activityLogs.filter((l) => l.level === 'ERROR' || l.level === 'WARN').length;
  const pill = root.querySelector('#set-alert-pill');
  if (pill) {
    pill.hidden = alertCount === 0;
    setText(pill, alertCount);
  }

  const chipsHtml = store.mutedProcesses.map((proc) => `
    <span class="pill pill-neutral mono" style="height:26px;padding:0 8px 0 10px;gap:6px">
      <span>${esc(proc)}</span>
      <button class="btn-ghost" data-unmute-proc="${esc(proc)}" style="border:none;padding:0;cursor:pointer;display:inline-flex;color:var(--text-tertiary)">
        ${icon('x', 12)}
      </button>
    </span>
  `).join('');
  patchHtml(root.querySelector('#set-muted-chips'), chipsHtml, root._settingsCache || (root._settingsCache = {}), 'muted');
}
