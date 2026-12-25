import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon, appAvatar, appDisplayMeta } from '../icons.js';
import {
  esc,
  isHostnamePattern,
  parseProxyUrl,
  proxyDisplayName,
  uid,
} from '../utils.js';
import { showToast } from './toast.js';

export function renderInspector(actions) {
  const el = document.getElementById('inspector');
  if (!el) return;

  const insp = store.inspector;
  if (!insp) {
    el.classList.remove('open');
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '';
    return;
  }

  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');

  switch (insp.type) {
    case 'connection': renderConnectionDetail(el, insp.id, actions); break;
    case 'rule': renderRuleEditor(el, insp, actions); break;
    case 'proxy': renderProxyEditor(el, insp, actions); break;
    case 'chain': renderChainEditor(el, insp, actions); break;
    case 'checker': renderChecker(el, insp, actions); break;
    case 'logFilters': renderLogFilters(el, actions); break;
    default:
      store.inspector = null;
      el.classList.remove('open');
      el.innerHTML = '';
  }
}

function inspectorErrorHtml(insp) {
  if (!insp?.error) return '';
  return `
    <div class="callout callout-danger" id="insp-error-banner" role="alert">
      <span style="display:flex;align-items:flex-start;gap:8px;min-width:0">
        ${icon('alert', 14)}
        <span style="word-break:break-word">${esc(insp.error)}</span>
      </span>
    </div>
  `;
}

function clearInspectorError(el, insp) {
  if (!insp?.error) return;
  insp.error = null;
  const banner = el.querySelector('#insp-error-banner');
  if (banner) banner.remove();
}

function drawerShell(title, bodyHtml, footerHtml = '') {
  return `
    <div class="inspector-inner">
      <div class="inspector-header">
        <h2 class="inspector-title">${esc(title)}</h2>
        <button class="btn btn-ghost btn-icon sm" id="insp-close-btn">${icon('x', 15)}</button>
      </div>
      <div class="inspector-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="inspector-footer">${footerHtml}</div>` : ''}
    </div>
  `;
}

// 1. Connection Detail + Matched Rule Attribution + Quick Rule Creation
function renderConnectionDetail(el, connId, actions) {
  const conn = store.connections.find((c) => c.id === connId);
  if (!conn) {
    actions.closeInspector();
    return;
  }
  const meta = appDisplayMeta(conn.process);
  const matchedRule = conn.matchedRuleId ? store.rules.find((r) => r.id === conn.matchedRuleId) : null;
  const routeCls = conn.routeKind === 'block' ? 'pill-block' : conn.routeKind === 'proxy' ? 'pill-proxy' : 'pill-direct';

  const body = `
    <div style="display:flex;align-items:center;gap:12px">
      ${appAvatar(conn.process)}
      <div style="min-width:0">
        <div style="font-size:14.5px;font-weight:650">${esc(meta.short)}</div>
        <div class="mono selectable" style="font-size:11.5px;color:var(--text-secondary);word-break:break-all">${esc(conn.process)}</div>
      </div>
    </div>

    <div class="card" style="padding:12px 14px">
      <div class="kv-list">
        <div class="kv-item">
          <span class="kv-key">${esc(t('conn.colRoute'))}</span>
          <span class="kv-val"><span class="pill ${routeCls}">${esc(conn.routeLabel)}</span></span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${esc(t('conn.colTarget'))}</span>
          <span class="kv-val mono selectable">${esc(conn.destination)}:${esc(conn.port)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${esc(t('conn.colProto'))}</span>
          <span class="kv-val mono">${esc(conn.protocol)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${esc(t('conn.colTime'))}</span>
          <span class="kv-val mono">${esc(conn.timestamp)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">${esc(t('conn.detailRule'))}</span>
          <span class="kv-val">
            ${matchedRule
              ? `<button class="btn btn-sm" id="insp-jump-rule">${esc(matchedRule.name || matchedRule.processNames)} ${icon('chevronRight', 12)}</button>`
              : `<span style="color:var(--text-secondary)">${esc(t('conn.detailNoRule'))}</span>`}
          </span>
        </div>
      </div>
    </div>

    <div style="display:flex;flex-direction:column;gap:8px">
      <div style="font-size:12px;font-weight:600;color:var(--text-secondary)">${esc(t('conn.detailQuickActions'))}</div>
      <button class="btn" id="insp-q-proxy" style="justify-content:flex-start">${icon('shield', 14)} ${esc(t('conn.ctxProxy'))}</button>
      <button class="btn" id="insp-q-direct" style="justify-content:flex-start">${icon('arrowRight', 14)} ${esc(t('conn.ctxDirect'))}</button>
      <button class="btn btn-danger" id="insp-q-block" style="justify-content:flex-start">${icon('ban', 14)} ${esc(t('conn.ctxBlock'))}</button>
      <button class="btn btn-primary" id="insp-q-custom" style="justify-content:flex-start">${icon('edit', 14)} ${esc(t('conn.ctxCustomRule'))}</button>
      <button class="btn btn-ghost" id="insp-q-mute" style="justify-content:flex-start">${icon('eyeOff', 14)} ${esc(t('conn.ctxMuteNoise'))}</button>
    </div>
  `;

  el.innerHTML = drawerShell(t('conn.detailTitle'), body);
  el.querySelector('#insp-close-btn')?.addEventListener('click', () => actions.closeInspector());
  el.querySelector('#insp-jump-rule')?.addEventListener('click', () => {
    actions.navigate('rules');
    actions.openRuleEditor(matchedRule.id);
  });
  el.querySelector('#insp-q-proxy')?.addEventListener('click', () => actions.quickRuleFromConnection(conn, 'DEFAULT'));
  el.querySelector('#insp-q-direct')?.addEventListener('click', () => actions.quickRuleFromConnection(conn, 'DIRECT'));
  el.querySelector('#insp-q-block')?.addEventListener('click', () => actions.quickRuleFromConnection(conn, 'BLOCK'));
  el.querySelector('#insp-q-custom')?.addEventListener('click', () => actions.openRuleEditorFromConnection(conn));
  el.querySelector('#insp-q-mute')?.addEventListener('click', () => {
    actions.muteProcessInView(conn.process);
    actions.closeInspector();
  });
}

// 2. Rule Editor Drawer (Progressive Disclosure + Inline One-Click Conflict Fixes)
function renderRuleEditor(el, insp, actions) {
  const existing = insp.id ? store.rules.find((r) => r.id === insp.id) : null;
  const draft = insp.draft || {
    id: existing?.id || uid(),
    name: existing?.name ?? '',
    processNames: existing?.processNames ?? '*',
    targetHosts: existing?.targetHosts ?? '*',
    targetPorts: existing?.targetPorts ?? '*',
    protocol: existing?.protocol ?? 'TCP',
    action: existing?.action ?? (store.proxies.length ? 'DEFAULT' : 'DIRECT'),
    enabled: existing?.enabled ?? true,
    includeLocalhost: existing?.includeLocalhost ?? false,
    showAdvanced: existing?.includeLocalhost ?? false,
  };
  insp.draft = draft;

  const hasHostname = isHostnamePattern(draft.targetHosts);
  const dnsConflict = hasHostname && !store.dnsEnabled;
  const chosenProxy = draft.action === 'DEFAULT'
    ? store.effectiveDefaultProxy
    : store.proxies.find((p) => p.id === draft.action);
  const udpConflict = (draft.protocol === 'UDP' || draft.protocol === 'BOTH')
    && chosenProxy && chosenProxy.type !== 'socks5';
  const firstSocks5 = store.proxies.find((p) => p.type === 'socks5');

  const defProxy = store.effectiveDefaultProxy;
  const isSaving = Boolean(insp.saving || store.savingRouting);

  const body = `
    ${inspectorErrorHtml(insp)}
    ${!existing ? `
      <div class="callout callout-accent" style="align-items:center;padding:8px 12px">
        <span style="font-size:12px;color:var(--text-secondary)">${esc(t('tpl.subtitle'))}</span>
        <button class="btn btn-sm" id="re-from-tpl">${icon('sparkles', 12)} ${esc(t('ruleEdit.fromTemplate'))}</button>
      </div>
    ` : ''}

    <div class="field">
      <label class="field-label">${esc(t('ruleEdit.name'))}</label>
      <input class="input" id="re-name" value="${esc(draft.name)}" placeholder="${esc(t('ruleEdit.namePlaceholder'))}" />
    </div>

    <div class="field">
      <div class="field-label">
        <span>${esc(t('ruleEdit.app'))}</span>
        <button class="btn btn-sm" id="re-choose-app">${icon('sparkles', 12)} ${esc(t('ruleEdit.chooseApp'))}</button>
      </div>
      <input class="input mono" id="re-proc" value="${esc(draft.processNames)}" placeholder="${esc(t('ruleEdit.appPlaceholder'))}" />
    </div>

    <div class="field">
      <label class="field-label">${esc(t('ruleEdit.hosts'))}</label>
      <input class="input mono" id="re-hosts" value="${esc(draft.targetHosts)}" placeholder="${esc(t('ruleEdit.hostsPlaceholder'))}" />
      ${dnsConflict ? `
        <div class="callout callout-warn" style="margin-top:4px">
          <span>${esc(t('ruleEdit.dnsOffWarn'))}</span>
          <button class="btn btn-sm" id="re-fix-dns">${esc(t('ruleEdit.enableDnsNow'))}</button>
        </div>
      ` : ''}
    </div>

    <div class="field">
      <label class="field-label">${esc(t('ruleEdit.ports'))}</label>
      <input class="input mono" id="re-ports" value="${esc(draft.targetPorts)}" placeholder="${esc(t('ruleEdit.portsPlaceholder'))}" />
    </div>

    <div class="field">
      <label class="field-label">${esc(t('ruleEdit.proto'))}</label>
      <div class="segmented" style="width:100%">
        ${['TCP', 'UDP', 'BOTH'].map((pr) => `
          <button class="seg-btn ${draft.protocol === pr ? 'active' : ''}" data-re-proto="${pr}" style="flex:1;justify-content:center">${pr}</button>
        `).join('')}
      </div>
    </div>

    <div class="field">
      <label class="field-label">${esc(t('ruleEdit.action'))}</label>
      <select class="select" id="re-action">
        <option value="DIRECT" ${draft.action === 'DIRECT' ? 'selected' : ''}>DIRECT</option>
        <option value="BLOCK" ${draft.action === 'BLOCK' ? 'selected' : ''}>BLOCK</option>
        ${store.proxies.length > 0 ? `
          <option value="DEFAULT" ${draft.action === 'DEFAULT' ? 'selected' : ''}>${esc(t('rules.defaultProxyAction', { name: defProxy ? proxyDisplayName(defProxy) : '-' }))}</option>
          ${store.proxies.map((p) => `
            <option value="${esc(p.id)}" ${draft.action === p.id ? 'selected' : ''}>${esc(proxyDisplayName(p))} (${p.type.toUpperCase()})</option>
          `).join('')}
        ` : ''}
      </select>
      ${udpConflict ? `
        <div class="callout callout-warn" style="margin-top:4px">
          <span>${esc(t('ruleEdit.udpWarn'))}</span>
          ${firstSocks5 ? `<button class="btn btn-sm" id="re-fix-socks5">${esc(t('ruleEdit.switchSocks5'))}</button>` : ''}
        </div>
      ` : ''}
    </div>

    <div class="collapsible">
      <button class="collapsible-trigger" id="re-adv-toggle">
        <span>${esc(t('ruleEdit.advanced'))}</span>
        <span>${icon(draft.showAdvanced ? 'chevronDown' : 'chevronRight', 14)}</span>
      </button>
      ${draft.showAdvanced ? `
        <div class="collapsible-body">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
            <div>
              <div style="font-size:12.5px;font-weight:550">${esc(t('ruleEdit.includeLocalhost'))}</div>
              <div class="field-hint" style="margin-top:3px">${esc(t('ruleEdit.includeLocalhostHint'))}</div>
            </div>
            <button class="switch ${draft.includeLocalhost ? 'on accent' : ''}" id="re-localhost-sw"></button>
          </div>
        </div>
      ` : ''}
    </div>
  `;

  const footer = `
    <button class="btn" id="re-cancel" ${isSaving ? 'disabled' : ''}>${esc(t('ruleEdit.cancel'))}</button>
    <button class="btn btn-primary" id="re-save" ${isSaving ? 'disabled' : ''}>${esc(isSaving ? t('common.saving') : t('ruleEdit.save'))}</button>
  `;

  el.innerHTML = drawerShell(existing ? t('ruleEdit.editTitle') : t('ruleEdit.addTitle'), body, footer);

  el.querySelector('#insp-close-btn')?.addEventListener('click', () => actions.closeInspector());
  el.querySelector('#re-cancel')?.addEventListener('click', () => actions.closeInspector());
  el.querySelector('#re-from-tpl')?.addEventListener('click', () => actions.openTemplatesModal());

  el.querySelector('#re-name')?.addEventListener('input', (e) => { draft.name = e.target.value; clearInspectorError(el, insp); });
  el.querySelector('#re-proc')?.addEventListener('input', (e) => { draft.processNames = e.target.value; clearInspectorError(el, insp); });
  el.querySelector('#re-ports')?.addEventListener('input', (e) => { draft.targetPorts = e.target.value; clearInspectorError(el, insp); });
  el.querySelector('#re-hosts')?.addEventListener('input', (e) => {
    const prevWarn = isHostnamePattern(draft.targetHosts);
    draft.targetHosts = e.target.value;
    clearInspectorError(el, insp);
    if (prevWarn !== isHostnamePattern(draft.targetHosts)) renderInspector(actions);
  });

  el.querySelectorAll('[data-re-proto]').forEach((b) => {
    b.addEventListener('click', () => {
      draft.protocol = b.dataset.reProto;
      clearInspectorError(el, insp);
      renderInspector(actions);
    });
  });

  el.querySelector('#re-action')?.addEventListener('change', (e) => {
    draft.action = e.target.value;
    clearInspectorError(el, insp);
    renderInspector(actions);
  });

  el.querySelector('#re-adv-toggle')?.addEventListener('click', () => {
    draft.showAdvanced = !draft.showAdvanced;
    renderInspector(actions);
  });

  el.querySelector('#re-localhost-sw')?.addEventListener('click', () => {
    draft.includeLocalhost = !draft.includeLocalhost;
    renderInspector(actions);
  });

  el.querySelector('#re-fix-dns')?.addEventListener('click', async () => {
    await actions.updateSetting('dnsEnabled', true);
    showToast(t('toast.dnsEnabled'));
    renderInspector(actions);
  });

  el.querySelector('#re-fix-socks5')?.addEventListener('click', () => {
    if (firstSocks5) {
      draft.action = firstSocks5.id;
      renderInspector(actions);
    }
  });

  el.querySelector('#re-choose-app')?.addEventListener('click', () => {
    actions.openAppPickerModal((pickedProcesses, firstDisplayName) => {
      const existingList = draft.processNames === '*' ? [] : draft.processNames.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
      const merged = Array.from(new Set([...existingList, ...pickedProcesses]));
      draft.processNames = merged.join('; ') || '*';
      if (!draft.name.trim() && firstDisplayName) draft.name = firstDisplayName;
      renderInspector(actions);
    });
  });

  el.querySelector('#re-save')?.addEventListener('click', () => {
    actions.saveRule({
      id: draft.id,
      name: draft.name.trim(),
      processNames: draft.processNames.trim() || '*',
      targetHosts: draft.targetHosts.trim() || '*',
      targetPorts: draft.targetPorts.trim() || '*',
      protocol: draft.protocol,
      action: draft.action,
      enabled: draft.enabled,
      includeLocalhost: draft.includeLocalhost,
    });
  });
}

// 3. Proxy Editor Drawer (Smart Paste URL + Progressive Disclosure)
function renderProxyEditor(el, insp, actions) {
  const existing = insp.id ? store.proxies.find((p) => p.id === insp.id) : null;
  const draft = insp.draft || {
    id: existing?.id || uid(),
    name: existing?.name ?? '',
    type: existing?.type ?? 'socks5',
    host: existing?.host ?? '',
    port: existing?.port ? String(existing.port) : '1080',
    username: existing?.username ?? '',
    password: existing?.password ?? '',
    sendDomain: existing?.sendDomain ?? true,
    showAdvanced: false,
    pasteText: '',
  };
  insp.draft = draft;

  const portNum = Number(draft.port);
  const valid = draft.host.trim().length > 0 && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
  const isSaving = Boolean(insp.saving || store.savingRouting);

  const body = `
    ${inspectorErrorHtml(insp)}
    <div class="callout callout-accent" style="flex-direction:column;gap:8px">
      <div style="font-weight:600;display:flex;align-items:center;gap:6px">
        ${icon('clipboard', 14)} ${esc(t('proxyEdit.pasteTitle'))}
      </div>
      <div class="field-row" style="width:100%">
        <input class="input mono" id="pe-paste-input" value="${esc(draft.pasteText)}" placeholder="${esc(t('proxyEdit.pastePlaceholder'))}" />
        <button class="btn btn-sm" id="pe-paste-btn">${esc(t('proxyEdit.pasteBtn'))}</button>
      </div>
    </div>

    <div class="field">
      <label class="field-label">${esc(t('proxyEdit.name'))}</label>
      <input class="input" id="pe-name" value="${esc(draft.name)}" placeholder="${esc(t('proxyEdit.namePlaceholder'))}" />
    </div>

    <div class="field">
      <label class="field-label">${esc(t('proxyEdit.type'))}</label>
      <div class="segmented" style="width:100%">
        <button class="seg-btn ${draft.type === 'socks5' ? 'active' : ''}" data-pe-type="socks5" style="flex:1;justify-content:center">SOCKS5</button>
        <button class="seg-btn ${draft.type === 'http' ? 'active' : ''}" data-pe-type="http" style="flex:1;justify-content:center">HTTP</button>
      </div>
    </div>

    <div class="field-row">
      <div class="field" style="flex:2">
        <label class="field-label">${esc(t('proxyEdit.host'))}</label>
        <input class="input mono" id="pe-host" value="${esc(draft.host)}" placeholder="127.0.0.1" />
      </div>
      <div class="field" style="flex:1">
        <label class="field-label">${esc(t('proxyEdit.port'))}</label>
        <input class="input mono" id="pe-port" value="${esc(draft.port)}" placeholder="1080" />
      </div>
    </div>

    <div class="field">
      <label class="field-label">${esc(t('proxyEdit.auth'))}</label>
      <div class="field-row">
        <input class="input" id="pe-user" value="${esc(draft.username)}" placeholder="${esc(t('proxyEdit.username'))}" />
        <input class="input" type="password" id="pe-pass" value="${esc(draft.password)}" placeholder="${esc(t('proxyEdit.password'))}" />
      </div>
    </div>

    <div class="collapsible">
      <button class="collapsible-trigger" id="pe-adv-toggle">
        <span>${esc(t('proxyEdit.advanced'))}</span>
        <span>${icon(draft.showAdvanced ? 'chevronDown' : 'chevronRight', 14)}</span>
      </button>
      ${draft.showAdvanced ? `
        <div class="collapsible-body">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
            <div>
              <div style="font-size:12.5px;font-weight:550">${esc(t('proxyEdit.sendDomain'))}</div>
              <div class="field-hint" style="margin-top:3px">${esc(t('proxyEdit.sendDomainHint'))}</div>
            </div>
            <button class="switch ${draft.sendDomain ? 'on' : ''}" id="pe-dns-sw"></button>
          </div>
        </div>
      ` : ''}
    </div>
  `;

  const footer = `
    <button class="btn" id="pe-cancel" ${isSaving ? 'disabled' : ''}>${esc(t('common.cancel'))}</button>
    <button class="btn btn-primary" id="pe-save" ${(valid && !isSaving) ? '' : 'disabled'}>${esc(isSaving ? t('common.saving') : t('proxyEdit.save'))}</button>
  `;

  el.innerHTML = drawerShell(existing ? t('proxyEdit.editTitle') : t('proxyEdit.addTitle'), body, footer);

  el.querySelector('#insp-close-btn')?.addEventListener('click', () => actions.closeInspector());
  el.querySelector('#pe-cancel')?.addEventListener('click', () => actions.closeInspector());

  const updateSaveBtn = () => {
    const p = Number(draft.port);
    const ok = draft.host.trim().length > 0 && Number.isInteger(p) && p >= 1 && p <= 65535;
    const btn = el.querySelector('#pe-save');
    if (btn) btn.disabled = !ok || Boolean(insp.saving || store.savingRouting);
  };

  el.querySelector('#pe-paste-input')?.addEventListener('input', (e) => { draft.pasteText = e.target.value; });
  el.querySelector('#pe-paste-btn')?.addEventListener('click', async () => {
    let text = draft.pasteText.trim();
    if (!text && navigator.clipboard?.readText) {
      try { text = (await navigator.clipboard.readText()).trim(); } catch { /* ignore */ }
    }
    const parsed = parseProxyUrl(text, draft.type);
    if (!parsed) {
      showToast(t('toast.pasteInvalid'));
      return;
    }
    draft.type = parsed.type;
    draft.host = parsed.host;
    draft.port = String(parsed.port);
    draft.username = parsed.username;
    draft.password = parsed.password;
    draft.pasteText = '';
    showToast(t('toast.pasteSuccess'));
    renderInspector(actions);
  });

  el.querySelector('#pe-name')?.addEventListener('input', (e) => { draft.name = e.target.value; clearInspectorError(el, insp); });
  el.querySelector('#pe-host')?.addEventListener('input', (e) => { draft.host = e.target.value; clearInspectorError(el, insp); updateSaveBtn(); });
  el.querySelector('#pe-port')?.addEventListener('input', (e) => { draft.port = e.target.value; clearInspectorError(el, insp); updateSaveBtn(); });
  el.querySelector('#pe-user')?.addEventListener('input', (e) => { draft.username = e.target.value; clearInspectorError(el, insp); });
  el.querySelector('#pe-pass')?.addEventListener('input', (e) => { draft.password = e.target.value; clearInspectorError(el, insp); });

  el.querySelectorAll('[data-pe-type]').forEach((b) => {
    b.addEventListener('click', () => {
      draft.type = b.dataset.peType;
      clearInspectorError(el, insp);
      renderInspector(actions);
    });
  });

  el.querySelector('#pe-adv-toggle')?.addEventListener('click', () => {
    draft.showAdvanced = !draft.showAdvanced;
    renderInspector(actions);
  });
  el.querySelector('#pe-dns-sw')?.addEventListener('click', () => {
    draft.sendDomain = !draft.sendDomain;
    renderInspector(actions);
  });

  el.querySelector('#pe-save')?.addEventListener('click', () => {
    actions.saveProxy({
      id: draft.id,
      name: draft.name.trim(),
      type: draft.type,
      host: draft.host.trim(),
      port: Number(draft.port),
      username: draft.username.trim(),
      password: draft.password,
      sendDomain: draft.sendDomain,
      health: existing?.health || null,
    });
  });
}

// 4. Proxy Chain Editor Drawer
function renderChainEditor(el, insp, actions) {
  const existing = insp.id ? store.proxies.find((p) => p.id === insp.id) : null;
  const ordinary = store.proxies.filter((p) => p.type !== 'chain');
  const draft = insp.draft || {
    id: existing?.id || uid(),
    name: existing?.name ?? '',
    hops: existing?.chain ? [...existing.chain] : [],
  };
  insp.draft = draft;

  const canSave = draft.hops.length >= 2 && draft.hops.length <= 6;
  const isSaving = Boolean(insp.saving || store.savingRouting);

  const body = `
    ${inspectorErrorHtml(insp)}
    <div class="field-hint">${esc(t('chainEdit.desc'))}</div>

    <div class="field">
      <label class="field-label">${esc(t('proxyEdit.name'))}</label>
      <input class="input" id="ce-name" value="${esc(draft.name)}" placeholder="Office → HK Chain" />
    </div>

    <div class="field">
      <label class="field-label">
        <span>${esc(t('chainEdit.hops'))}</span>
        <span class="mono" style="color:var(--text-tertiary)">${draft.hops.length} / 6</span>
      </label>

      <div style="display:flex;flex-direction:column;gap:6px">
        ${draft.hops.map((hid, idx) => {
          const hop = ordinary.find((x) => x.id === hid);
          return `
            <div class="card" style="padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px">
              <div style="display:flex;align-items:center;gap:8px;min-width:0">
                <span class="pill pill-chain mono" style="height:20px">${idx + 1}</span>
                <span class="cell-ellipsis" style="font-weight:550">${esc(hop ? proxyDisplayName(hop) : 'Missing')}</span>
              </div>
              <div style="display:flex;gap:2px">
                <button class="btn btn-ghost btn-icon sm" data-hop-up="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
                <button class="btn btn-ghost btn-icon sm" data-hop-down="${idx}" ${idx === draft.hops.length - 1 ? 'disabled' : ''}>↓</button>
                <button class="btn btn-ghost btn-icon sm" data-hop-del="${idx}" style="color:var(--block-fg)">${icon('trash', 12)}</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      ${ordinary.length < 2 ? `
        <div class="callout callout-warn">${esc(t('chainEdit.needTwo'))}</div>
      ` : draft.hops.length < 6 ? `
        <select class="select" id="ce-add-hop" style="margin-top:4px">
          <option value="">${esc(t('chainEdit.addHop'))}</option>
          ${ordinary.map((p) => `<option value="${esc(p.id)}">${esc(proxyDisplayName(p))} (${p.type.toUpperCase()})</option>`).join('')}
        </select>
      ` : ''}
    </div>
  `;

  const footer = `
    <button class="btn" id="ce-cancel" ${isSaving ? 'disabled' : ''}>${esc(t('common.cancel'))}</button>
    <button class="btn btn-primary" id="ce-save" ${(canSave && !isSaving) ? '' : 'disabled'}>${esc(isSaving ? t('common.saving') : t('proxyEdit.save'))}</button>
  `;

  el.innerHTML = drawerShell(existing ? t('chainEdit.editTitle') : t('chainEdit.addTitle'), body, footer);

  el.querySelector('#insp-close-btn')?.addEventListener('click', () => actions.closeInspector());
  el.querySelector('#ce-cancel')?.addEventListener('click', () => actions.closeInspector());
  el.querySelector('#ce-name')?.addEventListener('input', (e) => { draft.name = e.target.value; clearInspectorError(el, insp); });

  el.querySelector('#ce-add-hop')?.addEventListener('change', (e) => {
    if (e.target.value) {
      draft.hops.push(e.target.value);
      clearInspectorError(el, insp);
      renderInspector(actions);
    }
  });

  el.querySelectorAll('[data-hop-up]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.hopUp);
    [draft.hops[i - 1], draft.hops[i]] = [draft.hops[i], draft.hops[i - 1]];
    renderInspector(actions);
  }));
  el.querySelectorAll('[data-hop-down]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.hopDown);
    [draft.hops[i + 1], draft.hops[i]] = [draft.hops[i], draft.hops[i + 1]];
    renderInspector(actions);
  }));
  el.querySelectorAll('[data-hop-del]').forEach((b) => b.addEventListener('click', () => {
    draft.hops.splice(Number(b.dataset.hopDel), 1);
    renderInspector(actions);
  }));

  el.querySelector('#ce-save')?.addEventListener('click', () => {
    actions.saveProxy({
      id: draft.id,
      name: draft.name.trim(),
      type: 'chain',
      host: '',
      port: 0,
      username: '',
      password: '',
      sendDomain: true,
      chain: draft.hops,
      health: existing?.health || null,
    });
  });
}

// 5. Structured 4-Step Proxy Connectivity Diagnostics Drawer
function renderChecker(el, insp, actions) {
  const proxy = store.proxies.find((p) => p.id === insp.id);
  if (!proxy) { actions.closeInspector(); return; }
  const isTesting = store.testingProxyIds.has(proxy.id);
  const res = insp.result || proxy.health;
  const targetHost = insp.targetHost || 'www.google.com';
  const targetPort = insp.targetPort || '80';

  const body = `
    <div class="card" style="padding:12px 14px">
      <div style="font-size:14px;font-weight:650">${esc(proxyDisplayName(proxy))}</div>
      <div class="mono" style="font-size:12px;color:var(--text-secondary);margin-top:3px">
        ${esc(proxy.type.toUpperCase())} · ${esc(proxy.host)}:${proxy.port}
      </div>
    </div>

    <div class="field">
      <label class="field-label">${esc(t('checker.target'))}</label>
      <div class="field-row">
        <input class="input mono" id="chk-host" value="${esc(targetHost)}" style="flex:2" />
        <input class="input mono" id="chk-port" value="${esc(targetPort)}" style="flex:0.7" />
        <button class="btn btn-primary btn-sm" id="chk-run" ${isTesting ? 'disabled' : ''}>
          ${icon('zap', 12)} ${esc(isTesting ? t('proxies.testing') : t('checker.retest'))}
        </button>
      </div>
    </div>

    <div style="display:flex;flex-direction:column;gap:8px">
      ${isTesting ? `
        <div class="card" style="padding:18px;text-align:center;color:var(--text-secondary)">
          ${esc(t('proxies.testing'))}
        </div>
      ` : (res?.steps || []).map((st) => `
        <div class="card" style="padding:11px 13px;display:flex;align-items:flex-start;gap:10px">
          <span style="color:${st.ok ? 'var(--proxy-fg)' : 'var(--block-fg)'};margin-top:1px;display:inline-flex">
            ${icon(st.ok ? 'check' : 'x', 15)}
          </span>
          <div style="min-width:0">
            <div style="font-size:12.5px;font-weight:600">${esc(t('checker.' + st.key))}</div>
            <div class="mono" style="font-size:11.5px;color:var(--text-secondary);margin-top:2px;word-break:break-word">${esc(st.detail)}</div>
          </div>
        </div>
      `).join('')}
    </div>
  `;

  el.innerHTML = drawerShell(t('checker.title'), body);
  el.querySelector('#insp-close-btn')?.addEventListener('click', () => actions.closeInspector());
  el.querySelector('#chk-host')?.addEventListener('input', (e) => { insp.targetHost = e.target.value; });
  el.querySelector('#chk-port')?.addEventListener('input', (e) => { insp.targetPort = e.target.value; });
  el.querySelector('#chk-run')?.addEventListener('click', () => {
    actions.testProxy(proxy, true, insp.targetHost || 'www.google.com', Number(insp.targetPort) || 80);
  });
}

// 6. Recording Log Filters Drawer
function renderLogFilters(el, actions) {
  const filters = store.logFilters;

  const body = `
    <div class="field-hint">${esc(t('logFilter.desc', { profile: store.activeProfile }))}</div>

    <div>
      <button class="btn btn-primary btn-sm" id="lf-add-btn">
        ${icon('plus', 13)} ${esc(t('logFilter.add'))}
      </button>
    </div>

    ${filters.length === 0 ? `
      <div class="card" style="padding:20px;text-align:center;color:var(--text-secondary);font-size:12.5px">
        ${esc(t('logFilter.empty'))}
      </div>
    ` : `
      <div style="display:flex;flex-direction:column;gap:10px">
        ${filters.map((f, idx) => `
          <div class="card" style="padding:12px;display:flex;flex-direction:column;gap:8px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
              <select class="select" data-lf-inc="${idx}" style="width:110px">
                <option value="false" ${!f.include ? 'selected' : ''}>${esc(t('logFilter.exclude'))}</option>
                <option value="true" ${f.include ? 'selected' : ''}>${esc(t('logFilter.include'))}</option>
              </select>
              <select class="select" data-lf-proto="${idx}" style="width:88px">
                ${['ANY', 'TCP', 'UDP'].map((p) => `<option value="${p}" ${f.proto === p ? 'selected' : ''}>${p}</option>`).join('')}
              </select>
              <button class="btn btn-ghost btn-icon sm" data-lf-del="${idx}" style="color:var(--block-fg)">${icon('trash', 13)}</button>
            </div>
            <input class="input mono" data-lf-proc="${idx}" value="${esc(f.process)}" placeholder="Process (*)" />
            <div class="field-row">
              <input class="input mono" data-lf-dest="${idx}" value="${esc(f.destination)}" placeholder="Destination (*)" style="flex:2" />
              <input class="input mono" data-lf-port="${idx}" value="${esc(f.port)}" placeholder="Port (*)" style="flex:0.9" />
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;

  el.innerHTML = drawerShell(t('logFilter.title'), body);
  el.querySelector('#insp-close-btn')?.addEventListener('click', () => actions.closeInspector());

  el.querySelector('#lf-add-btn')?.addEventListener('click', () => {
    actions.updateLogFilters([
      ...filters,
      { id: uid(), include: false, process: '*', destination: '*', port: '*', proto: 'ANY', action: 'ANY' },
    ]);
  });

  el.querySelectorAll('[data-lf-del]').forEach((b) => b.addEventListener('click', () => {
    const next = filters.filter((_, i) => i !== Number(b.dataset.lfDel));
    actions.updateLogFilters(next);
  }));

  const bindField = (selector, prop, transform = (v) => v) => {
    el.querySelectorAll(selector).forEach((input) => {
      input.addEventListener('change', (e) => {
        const idx = Number(Object.values(input.dataset)[0]);
        const next = filters.map((item, i) => i === idx ? { ...item, [prop]: transform(e.target.value) } : item);
        actions.updateLogFilters(next);
      });
    });
  };
  bindField('[data-lf-inc]', 'include', (v) => v === 'true');
  bindField('[data-lf-proto]', 'proto');
  bindField('[data-lf-proc]', 'process');
  bindField('[data-lf-dest]', 'destination');
  bindField('[data-lf-port]', 'port');
}
