import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon, appAvatar, appDisplayMeta } from '../icons.js';
import {
  esc,
  isSystemNoiseProcess,
  collapseTimelineConnections,
  groupConnectionsByApp,
} from '../utils.js';
import { openContextMenu } from '../components/toast.js';
import { patchHtml, routeBadgeHtml, setText } from '../dom.js';

function buildConnContextItems(conn, actions) {
  return [
    { label: t('conn.ctxProxy'), icon: 'shield', onClick: () => actions.quickRuleFromConnection(conn, 'DEFAULT') },
    { label: t('conn.ctxDirect'), icon: 'arrowRight', onClick: () => actions.quickRuleFromConnection(conn, 'DIRECT') },
    { label: t('conn.ctxBlock'), icon: 'ban', danger: true, onClick: () => actions.quickRuleFromConnection(conn, 'BLOCK') },
    { divider: true },
    { label: t('conn.ctxCustomRule'), icon: 'edit', onClick: () => actions.openRuleEditorFromConnection(conn) },
    { label: t('conn.ctxMuteNoise'), icon: 'eyeOff', onClick: () => actions.muteProcessInView(conn.process) },
    { divider: true },
    { label: t('conn.ctxCopy'), icon: 'copy', onClick: () => actions.copyConnectionText(conn) },
  ];
}

function getFilteredConnections() {
  let hiddenNoiseCount = 0;
  const baseList = [];
  for (const c of store.connections) {
    const isNoise = isSystemNoiseProcess(c.process, store.mutedProcesses);
    if (store.hideSystemNoise && isNoise && c.routeKind === 'direct') {
      hiddenNoiseCount++;
      continue;
    }
    baseList.push(c);
  }

  let focusedCount = 0;
  let directCount = 0;
  for (const c of baseList) {
    if (c.routeKind === 'direct') directCount++;
    else focusedCount++;
  }
  const allCount = baseList.length;

  const q = store.connSearch.trim().toLowerCase();
  const filtered = baseList.filter((c) => {
    if (store.connSegment === 'focused' && c.routeKind === 'direct') return false;
    if (store.connSegment === 'direct' && c.routeKind !== 'direct') return false;
    if (!q) return true;
    return (
      c.process.toLowerCase().includes(q) ||
      c.destination.toLowerCase().includes(q) ||
      String(c.port).includes(q) ||
      c.protocol.toLowerCase().includes(q) ||
      c.routeLabel.toLowerCase().includes(q) ||
      (c.matchedRuleName || '').toLowerCase().includes(q)
    );
  });

  return {
    hiddenNoiseCount,
    focusedCount,
    directCount,
    allCount,
    ordered: [...filtered].reverse(),
  };
}

export function mountConnections(root, actions) {
  root._connCache = {};
  root._connOrdered = [];

  root.innerHTML = `
    <div class="view-header">
      <div class="view-title-group">
        <h1 class="view-title">${esc(t('conn.title'))}</h1>
        <p class="view-subtitle">${esc(t('conn.subtitle'))}</p>
      </div>
      <div class="view-actions">
        <button class="btn" id="conn-pause-btn"></button>
        <button class="btn btn-ghost" id="conn-clear-btn">
          ${icon('trash', 13)}
          <span>${esc(t('conn.clear'))}</span>
        </button>
        <button class="btn btn-ghost btn-icon" id="conn-more-btn" title="${esc(t('common.more'))}">
          ${icon('more', 16)}
        </button>
      </div>
    </div>

    <div class="view-fixed-body">
      <div class="toolbar-row">
        <div class="segmented" role="tablist">
          <button class="seg-btn" data-seg="focused">
            <span>${esc(t('conn.tabFocused'))}</span>
            <span class="seg-count" id="conn-cnt-focused">0</span>
          </button>
          <button class="seg-btn" data-seg="all">
            <span>${esc(t('conn.tabAll'))}</span>
            <span class="seg-count" id="conn-cnt-all">0</span>
          </button>
          <button class="seg-btn" data-seg="direct">
            <span>${esc(t('conn.tabDirect'))}</span>
            <span class="seg-count" id="conn-cnt-direct">0</span>
          </button>
        </div>

        <div class="segmented">
          <button class="seg-btn" data-vmode="timeline">
            ${icon('list', 13)}
            <span>${esc(t('conn.modeTimeline'))}</span>
          </button>
          <button class="seg-btn" data-vmode="grouped">
            ${icon('layers', 13)}
            <span>${esc(t('conn.modeGrouped'))}</span>
          </button>
        </div>

        <button class="btn btn-sm" id="conn-hide-noise-btn">
          ${icon('eyeOff', 13)}
          <span>${esc(t('conn.hideNoise'))}</span>
          <span class="seg-count" id="conn-noise-cnt" hidden>0</span>
        </button>

        <div class="search-box" style="margin-left:auto">
          <span class="search-icon">${icon('search', 14)}</span>
          <input
            type="text"
            class="input"
            id="conn-search-input"
            value="${esc(store.connSearch)}"
            placeholder="${esc(t('conn.searchPlaceholder'))}"
          />
          <button class="search-clear" id="conn-search-clear" ${store.connSearch ? '' : 'hidden'}>${icon('x', 13)}</button>
        </div>
      </div>

      <div id="conn-banners-slot"></div>

      <div class="list-surface" id="conn-list-surface">
        <div class="list-head conn-grid" id="conn-table-head">
          <span>${esc(t('conn.colTime'))}</span>
          <span>${esc(t('conn.colApp'))}</span>
          <span>${esc(t('conn.colTarget'))}</span>
          <span>${esc(t('conn.colProto'))}</span>
          <span>${esc(t('conn.colRoute'))}</span>
          <span></span>
        </div>
        <div class="list-scroll" id="conn-list-scroll"></div>
      </div>
    </div>
  `;

  // Persistent input & toolbar bindings
  const searchInput = root.querySelector('#conn-search-input');
  const searchClear = root.querySelector('#conn-search-clear');
  searchInput?.addEventListener('input', (e) => {
    store.connSearch = e.target.value;
    if (searchClear) searchClear.hidden = !store.connSearch;
    updateConnections(root);
  });
  searchClear?.addEventListener('click', () => {
    store.connSearch = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
    }
    searchClear.hidden = true;
    updateConnections(root);
  });

  root.querySelectorAll('[data-seg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.connSegment = btn.dataset.seg;
      updateConnections(root);
    });
  });

  root.querySelectorAll('[data-vmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.connViewMode = btn.dataset.vmode;
      updateConnections(root);
    });
  });

  root.querySelector('#conn-hide-noise-btn')?.addEventListener('click', () => actions.toggleHideSystemNoise());
  root.querySelector('#conn-pause-btn')?.addEventListener('click', () => actions.togglePauseConnections());
  root.querySelector('#conn-clear-btn')?.addEventListener('click', () => actions.clearConnections());
  root.querySelector('#conn-more-btn')?.addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const filterLabel = store.logFilters.length > 0
      ? `${t('conn.logFilters')} (${store.logFilters.length})`
      : t('conn.logFilters');
    openContextMenu(rect.right - 215, rect.bottom + 4, [
      { label: filterLabel, icon: 'filter', onClick: () => actions.openLogFiltersDrawer() },
      { label: t('conn.copyText'), icon: 'copy', onClick: () => actions.copyAllConnections(root._connOrdered || []) },
    ]);
  });

  // Hover-freeze so clicking/right-clicking a row never jumps out from under the cursor
  const listSurface = root.querySelector('#conn-list-surface');
  listSurface?.addEventListener('mouseenter', () => { store.connHoverFrozen = true; });
  listSurface?.addEventListener('mouseleave', () => {
    store.connHoverFrozen = false;
    if (!store.connPaused && store.connQueued.length > 0) actions.flushQueuedConnections();
  });

  // Delegated banner clicks
  const banners = root.querySelector('#conn-banners-slot');
  banners?.addEventListener('click', (e) => {
    if (e.target.closest('#conn-banner-edit-filters')) actions.openLogFiltersDrawer();
    if (e.target.closest('#conn-banner-resume')) actions.togglePauseConnections();
  });

  // Delegated list interactions
  const scrollEl = root.querySelector('#conn-list-scroll');
  scrollEl?.addEventListener('click', (e) => {
    if (e.target.closest('#conn-empty-switch-direct')) {
      store.connSegment = 'direct';
      updateConnections(root);
      return;
    }

    const moreBtn = e.target.closest('[data-conn-more]');
    if (moreBtn) {
      e.stopPropagation();
      const row = moreBtn.closest('[data-conn-id]');
      const conn = row && store.connections.find((c) => c.id === Number(row.dataset.connId));
      if (!conn) return;
      const rect = moreBtn.getBoundingClientRect();
      openContextMenu(rect.right - 200, rect.bottom + 4, buildConnContextItems(conn, actions));
      return;
    }

    const groupMore = e.target.closest('[data-group-more]');
    if (groupMore) {
      e.stopPropagation();
      const hdr = groupMore.closest('[data-app-group]');
      const sample = hdr && store.connections.find((c) => c.process === hdr.dataset.appGroup);
      if (!sample) return;
      const rect = groupMore.getBoundingClientRect();
      openContextMenu(rect.right - 200, rect.bottom + 4, buildConnContextItems(sample, actions));
      return;
    }

    const grpHdr = e.target.closest('[data-app-group]');
    if (grpHdr) {
      const proc = grpHdr.dataset.appGroup;
      if (store.expandedAppGroups.has(proc)) store.expandedAppGroups.delete(proc);
      else store.expandedAppGroups.add(proc);
      updateConnections(root);
      return;
    }

    const row = e.target.closest('[data-conn-id]');
    if (row) {
      actions.selectConnection(Number(row.dataset.connId));
    }
  });

  scrollEl?.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('[data-conn-id]');
    if (!row) return;
    const conn = store.connections.find((c) => c.id === Number(row.dataset.connId));
    if (!conn) return;
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, buildConnContextItems(conn, actions));
  });

  updateConnections(root);
}

export function updateConnections(root) {
  const { hiddenNoiseCount, focusedCount, directCount, allCount, ordered } = getFilteredConnections();
  root._connOrdered = ordered;

  // Pause button
  const pauseBtn = root.querySelector('#conn-pause-btn');
  if (pauseBtn) {
    pauseBtn.classList.toggle('btn-active-tint', store.connPaused);
    pauseBtn.innerHTML = `
      ${icon(store.connPaused ? 'play' : 'pause', 13)}
      <span>${esc(store.connPaused ? t('conn.resume') : t('conn.pause'))}</span>
      ${store.connPaused && store.connQueued.length > 0 ? `<span class="seg-count">+${store.connQueued.length}</span>` : ''}
    `;
  }

  // Segmented buttons & counts
  root.querySelectorAll('[data-seg]').forEach((b) => {
    b.classList.toggle('active', b.dataset.seg === store.connSegment);
  });
  setText(root.querySelector('#conn-cnt-focused'), focusedCount);
  setText(root.querySelector('#conn-cnt-all'), allCount);
  setText(root.querySelector('#conn-cnt-direct'), directCount);

  root.querySelectorAll('[data-vmode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.vmode === store.connViewMode);
  });

  // Hide system noise button
  const noiseBtn = root.querySelector('#conn-hide-noise-btn');
  if (noiseBtn) noiseBtn.classList.toggle('btn-active-tint', store.hideSystemNoise);
  const noiseCnt = root.querySelector('#conn-noise-cnt');
  if (noiseCnt) {
    noiseCnt.hidden = !(store.hideSystemNoise && hiddenNoiseCount > 0);
    noiseCnt.textContent = String(hiddenNoiseCount);
  }

  // Sync search input value if externally changed
  const searchInput = root.querySelector('#conn-search-input');
  if (searchInput && document.activeElement !== searchInput && searchInput.value !== store.connSearch) {
    searchInput.value = store.connSearch;
  }
  const searchClear = root.querySelector('#conn-search-clear');
  if (searchClear) searchClear.hidden = !store.connSearch;

  // Banners
  const bannersHtml = [
    store.logFilters.length > 0 ? `
      <div class="status-banner warn">
        <span style="display:flex;align-items:center;gap:7px">
          ${icon('filter', 14)}
          <span>${esc(t('conn.filterActiveBanner', { count: store.logFilters.length }))}</span>
        </span>
        <button class="btn btn-sm" id="conn-banner-edit-filters">${esc(t('conn.editFilters'))}</button>
      </div>
    ` : '',
    store.connPaused ? `
      <div class="status-banner info">
        <span style="display:flex;align-items:center;gap:7px">
          ${icon('pause', 14)}
          <span>${esc(t('conn.pausedBanner', { count: store.connQueued.length }))}</span>
        </span>
        <button class="btn btn-sm" id="conn-banner-resume">${esc(t('conn.resume'))}</button>
      </div>
    ` : '',
  ].join('');
  patchHtml(root.querySelector('#conn-banners-slot'), bannersHtml, root._connCache || (root._connCache = {}), 'banners');

  const head = root.querySelector('#conn-table-head');
  if (head) head.style.display = store.connViewMode === 'timeline' ? 'grid' : 'none';

  const scrollEl = root.querySelector('#conn-list-scroll');
  if (!scrollEl) return;

  let bodyHtml = '';
  if (ordered.length === 0) {
    bodyHtml = renderEmptyConnections();
  } else if (store.connViewMode === 'timeline') {
    bodyHtml = collapseTimelineConnections(ordered).map((c) => renderTimelineRow(c)).join('');
  } else {
    bodyHtml = groupConnectionsByApp(ordered).map((g) => renderGroupedAppCard(g)).join('');
  }

  patchHtml(scrollEl, bodyHtml, root._connCache || (root._connCache = {}), 'list');
}

function renderEmptyConnections() {
  if (store.connSegment === 'focused' && !store.connSearch) {
    return `
      <div class="empty-state">
        <div class="empty-icon">${icon('shield', 22)}</div>
        <div style="font-size:14px;font-weight:600;color:var(--text-primary)">${esc(t('conn.emptyFocused'))}</div>
        <div style="max-width:420px;font-size:12.5px">${esc(t('conn.emptyFocusedHint'))}</div>
        <button class="btn btn-sm" id="conn-empty-switch-direct" style="margin-top:6px">${esc(t('conn.switchDirect'))}</button>
      </div>
    `;
  }
  return `
    <div class="empty-state">
      <div class="empty-icon">${icon('connections', 22)}</div>
      <div style="font-size:14px;font-weight:600;color:var(--text-primary)">${esc(t('conn.emptyGeneric'))}</div>
    </div>
  `;
}

function renderTimelineRow(c) {
  const meta = appDisplayMeta(c.process);
  const selected = store.selectedConnId === c.id && store.inspector?.type === 'connection';
  return `
    <div class="conn-row conn-grid ${c.routeKind === 'direct' ? 'is-direct' : ''} ${selected ? 'selected' : ''}" data-conn-id="${c.id}">
      <span class="mono" style="font-size:11.5px;color:var(--text-tertiary)">${esc(c.latestTime || c.timestamp)}</span>
      <div class="conn-app-cell" title="${esc(c.process)}">
        ${appAvatar(c.process, 'sm')}
        <div style="min-width:0">
          <div style="font-size:12.5px;font-weight:580;color:var(--text-primary)" class="cell-ellipsis">${esc(meta.short)}</div>
          ${c.matchedRuleName ? `<div style="font-size:10.5px;color:var(--text-tertiary)" class="cell-ellipsis">${esc(c.matchedRuleName)}</div>` : ''}
        </div>
      </div>
      <div class="conn-host-cell">
        <span class="mono cell-ellipsis" style="font-size:12px;color:var(--text-primary)" title="${esc(c.destination)}:${esc(c.port)}">
          ${esc(c.destination)}<span style="color:var(--text-tertiary)">:${esc(c.port)}</span>
        </span>
        ${c.repeatCount > 1 ? `<span class="dup-pill num">×${c.repeatCount}</span>` : ''}
      </div>
      <span><span class="pill pill-neutral mono" style="height:20px;font-size:10.5px">${esc(c.protocol)}</span></span>
      <div class="cell-ellipsis">${routeBadgeHtml(c.routeKind, c.routeLabel)}</div>
      <button class="btn btn-ghost btn-icon sm row-more-btn" data-conn-more title="Actions">
        ${icon('more', 14)}
      </button>
    </div>
  `;
}

function renderGroupedAppCard(g) {
  const meta = appDisplayMeta(g.process);
  const expanded = store.expandedAppGroups.has(g.process);
  const collapsedChildren = expanded ? collapseTimelineConnections(g.items) : [];
  return `
    <div class="app-group-card">
      <div class="app-group-header" data-app-group="${esc(g.process)}">
        <span style="color:var(--text-tertiary);display:inline-flex">
          ${icon(expanded ? 'chevronDown' : 'chevronRight', 14)}
        </span>
        ${appAvatar(g.process)}
        <div class="app-group-meta">
          <div class="app-group-name">
            <span>${esc(meta.short)}</span>
            <span class="mono" style="font-size:11px;color:var(--text-tertiary);font-weight:400">${esc(g.process)}</span>
          </div>
          <div class="app-group-hosts mono">${esc(Array.from(g.hosts).join(' · '))}</div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
          ${g.proxyCount > 0 ? `<span class="pill pill-proxy num">${esc(t('overview.proxyCount'))} ${g.proxyCount}</span>` : ''}
          ${g.blockCount > 0 ? `<span class="pill pill-block num">${esc(t('overview.blockCount'))} ${g.blockCount}</span>` : ''}
          ${g.directCount > 0 ? `<span class="pill pill-direct num">${esc(t('overview.directCount'))} ${g.directCount}</span>` : ''}
          <button class="btn btn-ghost btn-icon sm" data-group-more title="Actions">${icon('more', 14)}</button>
        </div>
      </div>
      ${expanded ? `
        <div class="app-group-children">
          ${collapsedChildren.map((c) => renderTimelineRow(c)).join('')}
        </div>
      ` : ''}
    </div>
  `;
}
