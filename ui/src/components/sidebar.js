import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon } from '../icons.js';
import { esc, isSystemNoiseProcess } from '../utils.js';
import { setText } from '../dom.js';

export function mountSidebar(actions) {
  const el = document.getElementById('sidebar');
  if (!el) return;

  const navItems = [
    { id: 'overview', icon: 'overview', label: t('nav.overview'), hasBadge: false },
    { id: 'connections', icon: 'connections', label: t('nav.connections'), hasBadge: true },
    { id: 'rules', icon: 'rules', label: t('nav.rules'), hasBadge: true },
    { id: 'proxies', icon: 'proxies', label: t('nav.proxies'), hasBadge: true },
  ];

  el.innerHTML = `
    <div class="sidebar-brand">
      <div class="brand-mark">
        <div class="brand-logo">${icon('logo', 15)}</div>
        <span class="brand-name">${esc(t('appName'))}</span>
      </div>
      <button class="btn btn-ghost btn-icon sm" id="btn-tray-preview" title="${esc(t('tray.preview'))}">
        ${icon('tray', 14)}
      </button>
    </div>

    <div class="sidebar-status-card">
      <div class="status-left">
        <span class="status-dot" id="sb-status-dot"></span>
        <div style="min-width:0">
          <div class="status-title" id="sb-status-title"></div>
          <div class="status-sub" id="sb-status-sub"></div>
        </div>
      </div>
      <button
        class="switch"
        id="sidebar-engine-toggle"
        role="switch"
        aria-checked="true"
      ></button>
    </div>

    <button class="profile-trigger" id="sidebar-profile-trigger">
      <div class="profile-trigger-meta">
        <span class="profile-trigger-label">${esc(t('profile.label'))}</span>
        <span class="profile-trigger-name" id="sb-profile-name"></span>
      </div>
      <span style="color:var(--text-tertiary);display:inline-flex">${icon('chevronDown', 14)}</span>
    </button>

    <nav class="sidebar-nav">
      ${navItems.map((item) => `
        <button class="nav-item" data-nav="${item.id}">
          <span class="nav-icon">${icon(item.icon, 15)}</span>
          <span>${esc(item.label)}</span>
          ${item.hasBadge ? `<span class="nav-badge" id="sb-badge-${item.id}" hidden></span>` : ''}
        </button>
      `).join('')}
    </nav>

    <div class="sidebar-footer">
      <button class="nav-item" data-nav="settings" style="flex:1;width:auto">
        <span class="nav-icon">${icon('settings', 15)}</span>
        <span>${esc(t('nav.settings'))}</span>
        <span class="settings-alert-dot" id="sb-settings-dot" hidden aria-label="Warnings"></span>
      </button>
      <button class="btn btn-ghost btn-icon" id="btn-quick-theme" title="${esc(t('settings.theme'))}" aria-label="${esc(t('settings.theme'))}"></button>
    </div>
  `;

  el.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => actions.navigate(btn.dataset.nav));
  });

  el.querySelector('#sidebar-engine-toggle')?.addEventListener('click', () => {
    actions.toggleEngine();
  });

  el.querySelector('#sidebar-profile-trigger')?.addEventListener('click', (e) => {
    actions.openProfilePopover(e.currentTarget.getBoundingClientRect());
  });

  el.querySelector('#btn-quick-theme')?.addEventListener('click', () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    actions.setTheme(isDark ? 'light' : 'dark');
  });

  el.querySelector('#btn-tray-preview')?.addEventListener('click', (e) => {
    actions.openTrayPreview(e.currentTarget.getBoundingClientRect());
  });

  updateSidebar();
}

export function updateSidebar() {
  const el = document.getElementById('sidebar');
  if (!el) return;

  // Engine status card
  const dot = el.querySelector('#sb-status-dot');
  if (dot) {
    dot.classList.toggle('active', store.engineEnabled);
    dot.classList.toggle('paused', !store.engineEnabled);
  }
  const stTitle = el.querySelector('#sb-status-title');
  if (stTitle) stTitle.textContent = store.engineEnabled ? t('status.running') : t('status.paused');
  const stSub = el.querySelector('#sb-status-sub');
  if (stSub) stSub.textContent = store.engineEnabled ? t('status.runningSub') : t('status.pausedSub');

  const sw = el.querySelector('#sidebar-engine-toggle');
  if (sw) {
    sw.classList.toggle('on', store.engineEnabled);
    sw.setAttribute('aria-checked', String(store.engineEnabled));
    sw.title = store.engineEnabled ? t('overview.pauseBtn') : t('overview.resumeBtn');
  }

  // Active profile
  const profName = el.querySelector('#sb-profile-name');
  if (profName) profName.textContent = store.activeProfile;

  // Nav active states
  el.querySelectorAll('[data-nav]').forEach((btn) => {
    const id = btn.dataset.nav;
    const active = id === 'settings'
      ? (store.activeNav === 'settings' || store.activeNav === 'activity')
      : (store.activeNav === id);
    btn.classList.toggle('active', active);
  });

  // Badges
  const focusedCount = store.connections.filter((c) => {
    if (c.routeKind === 'direct') return false;
    if (store.hideSystemNoise && isSystemNoiseProcess(c.process, store.mutedProcesses)) return false;
    return true;
  }).length;
  const activeRuleCount = store.rules.filter((r) => r.enabled).length;
  const proxyCount = store.proxies.length;

  const setBadge = (id, count) => {
    const b = el.querySelector(`#sb-badge-${id}`);
    if (!b) return;
    b.hidden = count <= 0;
    if (count > 0) setText(b, count);
  };
  setBadge('connections', focusedCount);
  setBadge('rules', activeRuleCount);
  setBadge('proxies', proxyCount);

  // Settings warning dot
  const hasAlertLogs = store.activityLogs.some((l) => l.level === 'ERROR' || l.level === 'WARN');
  const dotEl = el.querySelector('#sb-settings-dot');
  if (dotEl) dotEl.hidden = !hasAlertLogs;

  // Single theme button: matches current mode (Sun = Light, Moon = Dark)
  const isDark = document.documentElement.dataset.theme === 'dark';
  const themeBtn = el.querySelector('#btn-quick-theme');
  if (themeBtn) {
    const nextIcon = icon(isDark ? 'moon' : 'sun', 15);
    if (themeBtn.innerHTML !== nextIcon) themeBtn.innerHTML = nextIcon;
    themeBtn.title = t(isDark ? 'settings.themeDark' : 'settings.themeLight');
  }
}
