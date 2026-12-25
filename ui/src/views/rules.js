import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon } from '../icons.js';
import { esc } from '../utils.js';
import { openContextMenu } from '../components/toast.js';
import { patchHtml, resolveRuleActionMeta } from '../dom.js';

export function mountRules(root, actions) {
  root._rulesCache = {};
  root._draggedRuleId = null;

  root.innerHTML = `
    <div class="view-header">
      <div class="view-title-group">
        <h1 class="view-title">${esc(t('rules.title'))}</h1>
        <p class="view-subtitle">${esc(t('rules.subtitle'))}</p>
      </div>
      <div class="view-actions">
        <button class="btn" id="rules-sim-btn">
          ${icon('flask', 13)} <span>${esc(t('rules.testMatch'))}</span>
        </button>
        <button class="btn btn-primary" id="rules-add-btn">
          ${icon('plus', 14)} <span>${esc(t('rules.add'))}</span>
        </button>
        <button class="btn btn-ghost btn-icon" id="rules-more-btn" title="${esc(t('common.more'))}">
          ${icon('more', 16)}
        </button>
      </div>
    </div>

    <div class="view-fixed-body">
      <div class="toolbar-row">
        <div class="segmented">
          ${['all', 'proxy', 'direct', 'block'].map((f) => {
            const labelKey = f === 'all' ? 'rules.filterAll' : f === 'proxy' ? 'rules.filterProxy' : f === 'direct' ? 'rules.filterDirect' : 'rules.filterBlock';
            return `<button class="seg-btn" data-rfilter="${f}">${esc(t(labelKey))}</button>`;
          }).join('')}
        </div>

        <div class="search-box" style="margin-left:auto">
          <span class="search-icon">${icon('search', 14)}</span>
          <input
            type="text"
            class="input"
            id="rule-search-input"
            value="${esc(store.ruleSearch)}"
            placeholder="${esc(t('rules.searchPlaceholder'))}"
          />
          <button class="search-clear" id="rule-search-clear" ${store.ruleSearch ? '' : 'hidden'}>${icon('x', 13)}</button>
        </div>
      </div>

      <div class="list-surface" id="rules-list-container"></div>
      <div id="rules-batch-slot" style="display:flex;justify-content:center"></div>
      <input type="file" id="rules-file-input" accept=".json" style="display:none" />
    </div>
  `;

  root.querySelector('#rules-add-btn')?.addEventListener('click', () => actions.openRuleEditor(null));
  root.querySelector('#rules-sim-btn')?.addEventListener('click', () => actions.openSimulatorModal());

  const fileInput = root.querySelector('#rules-file-input');
  fileInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) actions.importRulesFile(file);
    e.target.value = '';
  });

  root.querySelector('#rules-more-btn')?.addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    openContextMenu(rect.right - 215, rect.bottom + 4, [
      { label: t('rules.fromTemplate'), icon: 'sparkles', onClick: () => actions.openTemplatesModal() },
      { divider: true },
      { label: t('rules.import'), icon: 'download', onClick: () => fileInput?.click() },
      { label: t('rules.exportAll'), icon: 'upload', onClick: () => actions.exportAllRules() },
    ]);
  });

  root.querySelectorAll('[data-rfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.ruleFilter = btn.dataset.rfilter;
      updateRules(root);
    });
  });

  const searchInput = root.querySelector('#rule-search-input');
  const searchClear = root.querySelector('#rule-search-clear');
  searchInput?.addEventListener('input', (e) => {
    store.ruleSearch = e.target.value;
    if (searchClear) searchClear.hidden = !store.ruleSearch;
    updateRules(root);
  });
  searchClear?.addEventListener('click', () => {
    store.ruleSearch = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
    }
    searchClear.hidden = true;
    updateRules(root);
  });

  // Delegated interactions inside list container
  const listContainer = root.querySelector('#rules-list-container');
  listContainer?.addEventListener('click', (e) => {
    if (e.target.closest('#rules-empty-add')) return actions.openRuleEditor(null);
    if (e.target.closest('#rules-empty-tpl')) return actions.openTemplatesModal();

    const toggleBtn = e.target.closest('[data-rule-toggle]');
    if (toggleBtn) { e.stopPropagation(); return actions.toggleRule(toggleBtn.dataset.ruleToggle); }

    const editBtn = e.target.closest('[data-rule-edit]');
    if (editBtn) { e.stopPropagation(); return actions.openRuleEditor(editBtn.dataset.ruleEdit); }

    const delBtn = e.target.closest('[data-rule-del]');
    if (delBtn) { e.stopPropagation(); return actions.deleteRule(delBtn.dataset.ruleDel); }

    if (e.target.closest('input, button')) return;
    const row = e.target.closest('[data-rule-id]');
    if (row) actions.openRuleEditor(row.dataset.ruleId);
  });

  listContainer?.addEventListener('change', (e) => {
    if (e.target.id === 'rules-select-all') {
      const visible = root._visibleRules || [];
      if (e.target.checked) visible.forEach((r) => store.selectedRuleIds.add(r.id));
      else store.selectedRuleIds.clear();
      updateRules(root);
      return;
    }
    const chk = e.target.closest('[data-rule-check]');
    if (chk) {
      const id = chk.dataset.ruleCheck;
      if (chk.checked) store.selectedRuleIds.add(id);
      else store.selectedRuleIds.delete(id);
      updateRules(root);
    }
  });

  // Delegated Drag-and-Drop reordering
  listContainer?.addEventListener('dragstart', (e) => {
    const row = e.target.closest('[data-rule-id][draggable="true"]');
    if (!row) return;
    root._draggedRuleId = row.dataset.ruleId;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', root._draggedRuleId);
  });
  listContainer?.addEventListener('dragend', () => {
    root._draggedRuleId = null;
    listContainer.querySelectorAll('.rule-row').forEach((r) => r.classList.remove('dragging', 'drag-over'));
  });
  listContainer?.addEventListener('dragover', (e) => {
    const row = e.target.closest('[data-rule-id][draggable="true"]');
    if (!row || !root._draggedRuleId || row.dataset.ruleId === root._draggedRuleId) return;
    e.preventDefault();
    listContainer.querySelectorAll('.rule-row').forEach((r) => r.classList.toggle('drag-over', r === row));
  });
  listContainer?.addEventListener('dragleave', (e) => {
    const row = e.target.closest('[data-rule-id]');
    if (row) row.classList.remove('drag-over');
  });
  listContainer?.addEventListener('drop', (e) => {
    const row = e.target.closest('[data-rule-id][draggable="true"]');
    if (!row) return;
    e.preventDefault();
    row.classList.remove('drag-over');
    if (root._draggedRuleId && root._draggedRuleId !== row.dataset.ruleId) {
      actions.reorderRules(root._draggedRuleId, row.dataset.ruleId);
    }
  });

  // Delegated batch bar actions
  const batchSlot = root.querySelector('#rules-batch-slot');
  batchSlot?.addEventListener('click', (e) => {
    if (e.target.closest('#batch-enable')) return actions.batchToggleRules(true);
    if (e.target.closest('#batch-disable')) return actions.batchToggleRules(false);
    if (e.target.closest('#batch-export')) return actions.exportSelectedRules();
    if (e.target.closest('#batch-delete')) return actions.batchDeleteRules();
    if (e.target.closest('#batch-clear')) {
      store.selectedRuleIds.clear();
      updateRules(root);
    }
  });

  updateRules(root);
}

export function updateRules(root) {
  root.querySelectorAll('[data-rfilter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.rfilter === store.ruleFilter);
  });

  const q = store.ruleSearch.trim().toLowerCase();
  const filtered = store.rules.filter((r) => {
    const meta = resolveRuleActionMeta(r, store.proxies, store.defaultProxyId);
    const labelText = meta.fullText || meta.text;
    if (store.ruleFilter !== 'all' && meta.kind !== store.ruleFilter) return false;
    if (!q) return true;
    return (
      (r.name || '').toLowerCase().includes(q) ||
      (r.processNames || '').toLowerCase().includes(q) ||
      (r.targetHosts || '').toLowerCase().includes(q) ||
      (r.targetPorts || '').toLowerCase().includes(q) ||
      labelText.toLowerCase().includes(q)
    );
  });
  root._visibleRules = filtered;

  const canDrag = !q && store.ruleFilter === 'all';
  const allSelected = filtered.length > 0 && filtered.every((r) => store.selectedRuleIds.has(r.id));

  const listHtml = filtered.length === 0 ? `
    <div class="empty-state">
      <div class="empty-icon">${icon('rules', 22)}</div>
      <div style="font-size:14px;font-weight:600;color:var(--text-primary)">${esc(t('rules.emptyTitle'))}</div>
      <div style="font-size:12.5px">${esc(t('rules.emptyDesc'))}</div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-primary btn-sm" id="rules-empty-add">${icon('plus', 13)} ${esc(t('rules.add'))}</button>
        <button class="btn btn-sm" id="rules-empty-tpl">${icon('sparkles', 13)} ${esc(t('rules.fromTemplate'))}</button>
      </div>
    </div>
  ` : `
    <div class="list-head rule-grid">
      <span></span>
      <input type="checkbox" class="checkbox" id="rules-select-all" ${allSelected ? 'checked' : ''} />
      <span>${esc(t('rules.colOn'))}</span>
      <span>${esc(t('rules.colOrder'))}</span>
      <span>${esc(t('rules.colRule'))}</span>
      <span>${esc(t('rules.colTarget'))}</span>
      <span>${esc(t('rules.colProto'))}</span>
      <span>${esc(t('rules.colAction'))}</span>
      <span></span>
    </div>
    <div class="list-scroll" id="rules-list-scroll">
      ${filtered.map((r) => {
        const realIdx = store.rules.findIndex((x) => x.id === r.id);
        const meta = resolveRuleActionMeta(r, store.proxies, store.defaultProxyId);
        const labelText = meta.fullText || meta.text;
        const isSelected = store.inspector?.type === 'rule' && store.inspector?.id === r.id;
        const hosts = (!r.targetHosts || r.targetHosts === '*') ? t('rules.any') : r.targetHosts;
        const ports = (!r.targetPorts || r.targetPorts === '*') ? '' : ` : ${r.targetPorts}`;
        return `
          <div
            class="rule-row rule-grid ${!r.enabled ? 'disabled-rule' : ''} ${isSelected ? 'selected' : ''}"
            data-rule-id="${esc(r.id)}"
            draggable="${canDrag ? 'true' : 'false'}"
          >
            <span class="drag-handle" style="${canDrag ? '' : 'opacity:0.2;cursor:default'}">${icon('grip', 14)}</span>
            <input type="checkbox" class="checkbox" data-rule-check="${esc(r.id)}" ${store.selectedRuleIds.has(r.id) ? 'checked' : ''} />
            <button class="switch ${r.enabled ? 'on' : ''}" data-rule-toggle="${esc(r.id)}" style="transform:scale(0.86);transform-origin:left"></button>
            <span class="mono" style="font-size:11.5px;color:var(--text-tertiary)">${realIdx + 1}</span>
            <div style="min-width:0">
              <div style="font-size:12.5px;font-weight:600;color:var(--text-primary)" class="cell-ellipsis">
                ${esc(r.name || r.processNames || t('rules.any'))}
              </div>
              <div class="mono cell-ellipsis" style="font-size:11px;color:var(--text-secondary)">
                ${esc(!r.processNames || r.processNames === '*' ? t('rules.any') : r.processNames)}
              </div>
            </div>
            <div class="mono cell-ellipsis" style="font-size:12px;color:var(--text-secondary)" title="${esc(hosts + ports)}">
              ${esc(hosts)}${esc(ports)}${r.includeLocalhost ? ' + localhost' : ''}
            </div>
            <span><span class="pill pill-neutral mono" style="height:20px;font-size:10.5px">${esc(r.protocol)}</span></span>
            <div class="cell-ellipsis"><span class="pill ${meta.cls}">${esc(labelText)}</span></div>
            <div style="display:flex;align-items:center;justify-content:flex-end;gap:2px">
              <button class="btn btn-ghost btn-icon sm row-more-btn" data-rule-edit="${esc(r.id)}" title="${esc(t('proxies.edit'))}">
                ${icon('edit', 13)}
              </button>
              <button class="btn btn-ghost btn-icon sm row-more-btn" data-rule-del="${esc(r.id)}" title="${esc(t('proxies.delete'))}" style="color:var(--block-fg)">
                ${icon('trash', 13)}
              </button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  const cache = root._rulesCache || (root._rulesCache = {});
  patchHtml(root.querySelector('#rules-list-container'), listHtml, cache, 'list', { scrollTarget: '#rules-list-scroll' });

  const selectedCount = store.selectedRuleIds.size;
  const batchHtml = selectedCount > 0 ? `
    <div class="batch-bar">
      <span style="font-size:12.5px;font-weight:600;color:var(--text-primary)">${esc(t('rules.batchSelected', { count: selectedCount }))}</span>
      <button class="btn btn-sm" id="batch-enable">${esc(t('rules.batchEnable'))}</button>
      <button class="btn btn-sm" id="batch-disable">${esc(t('rules.batchDisable'))}</button>
      <button class="btn btn-sm" id="batch-export">${icon('upload', 12)} ${esc(t('rules.batchExport'))}</button>
      <button class="btn btn-sm btn-danger" id="batch-delete">${icon('trash', 12)} ${esc(t('rules.batchDelete'))}</button>
      <button class="btn btn-ghost btn-icon sm" id="batch-clear">${icon('x', 13)}</button>
    </div>
  ` : '';
  patchHtml(root.querySelector('#rules-batch-slot'), batchHtml, cache, 'batch');
}
