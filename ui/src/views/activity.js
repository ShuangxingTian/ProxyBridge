import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon } from '../icons.js';
import { esc } from '../utils.js';
import { patchHtml } from '../dom.js';

function getFilteredLogs() {
  const q = store.activitySearch.trim().toLowerCase();
  return store.activityLogs
    .filter((l) => {
      if (store.activityLevel !== 'ALL' && l.level !== store.activityLevel) return false;
      if (!q) return true;
      return l.message.toLowerCase().includes(q) || l.level.toLowerCase().includes(q) || l.timestamp.includes(q);
    })
    .slice()
    .reverse();
}

export function mountActivity(root, actions) {
  root._actCache = {};
  root._actFiltered = [];

  root.innerHTML = `
    <div class="view-header">
      <div class="view-title-group">
        <h1 class="view-title">${esc(t('activity.title'))}</h1>
        <p class="view-subtitle">${esc(t('activity.subtitle'))}</p>
      </div>
      <div class="view-actions">
        <button class="btn" id="act-back-settings">${esc(t('common.backToSettings'))}</button>
        <button class="btn" id="act-copy-btn">${icon('copy', 13)} ${esc(t('activity.copyReport'))}</button>
        <button class="btn btn-ghost" id="act-clear-btn">${icon('trash', 13)} ${esc(t('activity.clear'))}</button>
      </div>
    </div>

    <div class="view-fixed-body">
      <div class="toolbar-row">
        <div class="segmented">
          ${['ALL', 'INFO', 'WARN', 'ERROR'].map((lv) => `
            <button class="seg-btn" data-act-lv="${lv}">${lv}</button>
          `).join('')}
        </div>
        <div class="search-box" style="margin-left:auto">
          <span class="search-icon">${icon('search', 14)}</span>
          <input
            type="text"
            class="input"
            id="act-search-input"
            value="${esc(store.activitySearch)}"
            placeholder="${esc(t('activity.searchPlaceholder'))}"
          />
          <button class="search-clear" id="act-search-clear" ${store.activitySearch ? '' : 'hidden'}>${icon('x', 13)}</button>
        </div>
      </div>

      <div class="list-surface">
        <div class="list-scroll selectable" id="act-list-scroll"></div>
      </div>
    </div>
  `;

  root.querySelector('#act-back-settings')?.addEventListener('click', () => actions.navigate('settings'));
  root.querySelector('#act-clear-btn')?.addEventListener('click', () => actions.clearActivityLogs());
  root.querySelector('#act-copy-btn')?.addEventListener('click', () => actions.copyActivityLogs(root._actFiltered || []));

  root.querySelectorAll('[data-act-lv]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.activityLevel = btn.dataset.actLv;
      updateActivity(root);
    });
  });

  const searchInput = root.querySelector('#act-search-input');
  const searchClear = root.querySelector('#act-search-clear');
  searchInput?.addEventListener('input', (e) => {
    store.activitySearch = e.target.value;
    if (searchClear) searchClear.hidden = !store.activitySearch;
    updateActivity(root);
  });
  searchClear?.addEventListener('click', () => {
    store.activitySearch = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
    }
    searchClear.hidden = true;
    updateActivity(root);
  });

  updateActivity(root);
}

export function updateActivity(root) {
  root.querySelectorAll('[data-act-lv]').forEach((b) => {
    b.classList.toggle('active', b.dataset.actLv === store.activityLevel);
  });

  const filtered = getFilteredLogs();
  root._actFiltered = filtered;

  const html = filtered.length === 0 ? `
    <div class="empty-state">
      <div class="empty-icon">${icon('activity', 22)}</div>
      <div class="card-sub">${esc(t('conn.emptyGeneric'))}</div>
    </div>
  ` : filtered.map((l) => {
    const cls = l.level === 'ERROR' ? 'pill-block' : l.level === 'WARN' ? 'pill-warn' : 'pill-info';
    return `
      <div class="activity-row">
        <span class="mono" style="font-size:11.5px;color:var(--text-tertiary)">${esc(l.timestamp)}</span>
        <span><span class="pill ${cls} mono" style="height:20px;font-size:10.5px">${esc(l.level)}</span></span>
        <span style="color:var(--text-primary);word-break:break-word">${esc(l.message)}</span>
      </div>
    `;
  }).join('');

  patchHtml(root.querySelector('#act-list-scroll'), html, root._actCache || (root._actCache = {}), 'list');
}
