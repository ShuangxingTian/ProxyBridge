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
    <div class="sidebar-toggle-row">
      <button
        class="rail-btn"
        id="btn-sidebar-toggle"
        data-tooltip="${esc(t('sidebar.expand'))}"
        aria-label="${esc(t('sidebar.expand'))}"
      >
        <span class="nav-icon">${icon('panelLeft', 16)}</span>
        <span class="rail-label" style="font-weight:650;color:var(--text-primary)">${esc(t('appName'))}</span>
      </button>
    </div>

    <nav class="sidebar-nav">
      ${navItems.map((item) => `
        <button class="rail-btn" data-nav="${item.id}" data-tooltip="${esc(item.label)}" aria-label="${esc(item.label)}">
          <span class="nav-icon">${icon(item.icon, 16)}</span>
          <span class="rail-label">${esc(item.label)}</span>
          ${item.id === 'overview' ? '<span class="nav-status-dot" id="sb-engine-dot" hidden></span>' : ''}
          ${item.hasBadge ? `<span class="nav-badge" id="sb-badge-${item.id}" hidden></span>` : ''}
        </button>
      `).join('')}
    </nav>

    <div class="sidebar-footer">
      <button class="rail-btn" id="btn-quick-theme" data-tooltip="${esc(t('settings.theme'))}" aria-label="${esc(t('settings.theme'))}">
        <span class="nav-icon" id="sb-theme-icon"></span>
        <span class="rail-label" id="sb-theme-label"></span>
      </button>
      <button class="rail-btn" data-nav="settings" data-tooltip="${esc(t('nav.settings'))}" aria-label="${esc(t('nav.settings'))}">
        <span class="nav-icon">${icon('settings', 16)}</span>
        <span class="rail-label">${esc(t('nav.settings'))}</span>
      </button>
    </div>
  `;

  el.querySelector('#btn-sidebar-toggle')?.addEventListener('click', () => {
    actions.toggleSidebar();
  });

  el.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => actions.navigate(btn.dataset.nav));
  });

  el.querySelector('#btn-quick-theme')?.addEventListener('click', () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    actions.setTheme(isDark ? 'light' : 'dark');
  });

  updateSidebar();
}

export function updateSidebar() {
  const el = document.getElementById('sidebar');
  if (!el) return;

  const expanded = Boolean(store.sidebarExpanded);
  el.classList.toggle('expanded', expanded);

  const toggleBtn = el.querySelector('#btn-sidebar-toggle');
  if (toggleBtn) {
    const tip = expanded ? t('sidebar.collapse') : t('sidebar.expand');
    toggleBtn.setAttribute('data-tooltip', tip);
    toggleBtn.setAttribute('aria-label', tip);
  }

  el.querySelectorAll('[data-nav]').forEach((btn) => {
    const id = btn.dataset.nav;
    const active = id === 'settings'
      ? (store.activeNav === 'settings' || store.activeNav === 'activity')
      : (store.activeNav === id);
    btn.classList.toggle('active', active);
  });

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

  const engineStatus = store.engineStatus || (store.engineEnabled ? 'running' : 'stopped');
  const engineDot = el.querySelector('#sb-engine-dot');
  const overviewBtn = el.querySelector('[data-nav="overview"]');
  const isEngineErr = engineStatus === 'disconnected' || engineStatus === 'failed';
  if (engineDot) {
    engineDot.classList.toggle('error', isEngineErr);
    engineDot.classList.toggle('warn', engineStatus === 'stopped');
    engineDot.hidden = !isEngineErr && engineStatus !== 'stopped';
  }
  if (overviewBtn) {
    const tip = isEngineErr
      ? t('sidebar.engineIssue', { error: store.engineError || engineStatus })
      : t('nav.overview');
    overviewBtn.setAttribute('data-tooltip', tip);
    overviewBtn.setAttribute('aria-label', tip);
  }

  // Theme button sits above Settings; single icon matching current mode
  const isDark = document.documentElement.dataset.theme === 'dark';
  const themeIcon = el.querySelector('#sb-theme-icon');
  const themeLabel = el.querySelector('#sb-theme-label');
  const themeBtn = el.querySelector('#btn-quick-theme');
  const nextIcon = icon(isDark ? 'moon' : 'sun', 16);
  const labelText = t(isDark ? 'settings.themeDark' : 'settings.themeLight');
  if (themeIcon && themeIcon.innerHTML !== nextIcon) themeIcon.innerHTML = nextIcon;
  if (themeLabel) themeLabel.textContent = labelText;
  if (themeBtn) {
    themeBtn.setAttribute('data-tooltip', labelText);
    themeBtn.setAttribute('aria-label', labelText);
  }
}
