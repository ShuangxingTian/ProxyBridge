import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon, appAvatar, appDisplayMeta } from '../icons.js';
import { esc, evaluateRuleMatch, proxyDisplayName } from '../utils.js';

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.classList.remove('open');
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = '';
}

export function closePopover() {
  const root = document.getElementById('popover-root');
  if (!root) return;
  root.classList.remove('open');
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = '';
}

function showModal(title, bodyHtml, footerHtml = '') {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true">
      <div class="modal-header">
        <h3 style="margin:0;font-size:15px;font-weight:650">${esc(title)}</h3>
        <button class="btn btn-ghost btn-icon sm" id="modal-close-x">${icon('x', 15)}</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
    </div>
  `;
  root.classList.add('open');
  root.setAttribute('aria-hidden', 'false');
  root.onclick = (e) => { if (e.target === root) closeModal(); };
  root.querySelector('#modal-close-x')?.addEventListener('click', closeModal);
  return root;
}

// 1. Profile Switcher Popover (Anchored to Sidebar)
export function openProfilePopover(anchorRect, actions) {
  const root = document.getElementById('popover-root');
  root.innerHTML = `
    <div class="popover-card" id="profile-popover" style="left:${anchorRect.left}px;top:${anchorRect.bottom + 6}px;width:${anchorRect.width}px">
      ${store.profiles.map((name) => `
        <button class="menu-item" data-pop-profile="${esc(name)}" style="justify-content:space-between">
          <span class="cell-ellipsis" style="font-weight:${name === store.activeProfile ? '600' : '450'}">${esc(name)}</span>
          ${name === store.activeProfile ? `<span style="color:var(--accent);display:inline-flex">${icon('check', 14)}</span>` : ''}
        </button>
      `).join('')}
      <div class="menu-divider"></div>
      <button class="menu-item" id="pop-manage-profiles">
        ${icon('settings', 14)} <span>${esc(t('profile.manage'))}</span>
      </button>
    </div>
  `;
  root.classList.add('open');
  root.setAttribute('aria-hidden', 'false');
  root.onclick = (e) => { if (e.target === root) closePopover(); };

  root.querySelectorAll('[data-pop-profile]').forEach((b) => {
    b.addEventListener('click', () => {
      closePopover();
      actions.switchProfile(b.dataset.popProfile);
    });
  });

  root.querySelector('#pop-manage-profiles')?.addEventListener('click', () => {
    closePopover();
    openProfileManagerModal(actions);
  });
}

// 2. Profile Manager Modal (Replaces legacy NSAlert!)
export function openProfileManagerModal(actions) {
  const render = () => {
    const body = `
      <div class="field-row">
        <input class="input" id="pm-new-name" placeholder="${esc(t('profile.placeholder'))}" />
        <button class="btn btn-primary" id="pm-create-btn">${icon('plus', 13)} ${esc(t('profile.new'))}</button>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px">
        ${store.profiles.map((name) => {
          const active = name === store.activeProfile;
          return `
            <div class="card" style="padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px">
              <div style="display:flex;align-items:center;gap:8px;min-width:0">
                <span style="font-weight:600" class="cell-ellipsis">${esc(name)}</span>
                ${active ? `<span class="pill pill-proxy">${esc(t('profile.activeBadge'))}</span>` : ''}
              </div>
              <div style="display:flex;align-items:center;gap:4px">
                ${!active ? `<button class="btn btn-sm" data-pm-use="${esc(name)}">${esc(t('common.confirm'))}</button>` : ''}
                <button class="btn btn-ghost btn-sm" data-pm-dup="${esc(name)}">${esc(t('profile.duplicate'))}</button>
                <button class="btn btn-ghost btn-icon sm" data-pm-del="${esc(name)}" ${store.profiles.length <= 1 ? 'disabled' : ''} style="color:var(--block-fg)">
                  ${icon('trash', 13)}
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    const footer = `
      <button class="btn" id="pm-export">${icon('upload', 13)} ${esc(t('profile.export'))}</button>
      <button class="btn btn-primary" id="pm-done">${esc(t('common.close'))}</button>
    `;

    const root = showModal(t('profile.manage'), body, footer);
    root.querySelector('#pm-done')?.addEventListener('click', closeModal);
    root.querySelector('#pm-export')?.addEventListener('click', () => actions.exportActiveProfile());
    root.querySelector('#pm-create-btn')?.addEventListener('click', async () => {
      const val = root.querySelector('#pm-new-name')?.value?.trim();
      if (!val) return;
      await actions.createProfile(val);
      render();
    });
    root.querySelectorAll('[data-pm-use]').forEach((b) => b.addEventListener('click', async () => {
      await actions.switchProfile(b.dataset.pmUse);
      render();
    }));
    root.querySelectorAll('[data-pm-dup]').forEach((b) => b.addEventListener('click', async () => {
      const src = b.dataset.pmDup;
      await actions.createProfile(`${src} Copy`, src);
      render();
    }));
    root.querySelectorAll('[data-pm-del]').forEach((b) => b.addEventListener('click', async () => {
      await actions.deleteProfile(b.dataset.pmDel);
      render();
    }));
  };
  render();
}

// 3. Visual App Picker Modal (Running Apps / Recent Connections / Browse)
export async function openAppPickerModal(actions, onConfirm) {
  const running = await actions.listRunningApps();
  const recentSet = new Map();
  for (const c of store.connections) {
    if (!recentSet.has(c.process)) {
      recentSet.set(c.process, { name: appDisplayMeta(c.process).short, process: c.process });
    }
  }
  const recent = Array.from(recentSet.values());
  let tab = 'running';
  const selected = new Set();

  const render = () => {
    const list = tab === 'running' ? running : recent;
    const body = `
      <div class="segmented" style="width:100%">
        <button class="seg-btn ${tab === 'running' ? 'active' : ''}" data-ap-tab="running" style="flex:1;justify-content:center">${esc(t('picker.tabRunning'))}</button>
        <button class="seg-btn ${tab === 'recent' ? 'active' : ''}" data-ap-tab="recent" style="flex:1;justify-content:center">${esc(t('picker.tabRecent'))}</button>
        <button class="seg-btn ${tab === 'browse' ? 'active' : ''}" data-ap-tab="browse" style="flex:1;justify-content:center">${esc(t('picker.tabBrowse'))}</button>
      </div>

      ${tab === 'browse' ? `
        <div class="card" style="padding:20px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px">
          <div class="empty-icon">${icon('folder', 22)}</div>
          <div class="card-sub" style="max-width:360px">${esc(t('picker.browseDesc'))}</div>
          <button class="btn btn-primary btn-sm" id="ap-browse-sim">${esc(t('picker.browseBtn'))}</button>
        </div>
      ` : `
        <div style="display:flex;flex-direction:column;gap:6px;max-height:320px;overflow-y:auto">
          ${list.map((app) => {
            const checked = selected.has(app.process);
            return `
              <div class="card" data-ap-item="${esc(app.process)}" style="padding:9px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;${checked ? 'box-shadow:0 0 0 1.5px var(--accent)' : ''}">
                <div style="display:flex;align-items:center;gap:10px;min-width:0">
                  ${appAvatar(app.process, 'sm')}
                  <div style="min-width:0">
                    <div style="font-size:13px;font-weight:600">${esc(app.name)}</div>
                    <div class="mono cell-ellipsis" style="font-size:11px;color:var(--text-secondary)">${esc(app.process)}</div>
                  </div>
                </div>
                <input type="checkbox" class="checkbox" ${checked ? 'checked' : ''} style="pointer-events:none" />
              </div>
            `;
          }).join('')}
        </div>
      `}
    `;

    const footer = `
      <button class="btn" id="ap-cancel">${esc(t('common.cancel'))}</button>
      <button class="btn btn-primary" id="ap-confirm" ${selected.size === 0 ? 'disabled' : ''}>
        ${esc(t('picker.confirm', { count: selected.size }))}
      </button>
    `;

    const root = showModal(t('picker.title'), body, footer);
    root.querySelector('#ap-cancel')?.addEventListener('click', closeModal);
    root.querySelectorAll('[data-ap-tab]').forEach((b) => b.addEventListener('click', () => {
      tab = b.dataset.apTab;
      render();
    }));
    root.querySelectorAll('[data-ap-item]').forEach((row) => row.addEventListener('click', () => {
      const proc = row.dataset.apItem;
      if (selected.has(proc)) selected.delete(proc);
      else selected.add(proc);
      render();
    }));
    root.querySelector('#ap-browse-sim')?.addEventListener('click', async () => {
      const picked = await actions.pickAppFile?.();
      if (picked?.patterns?.length) {
        for (const p of picked.patterns) selected.add(p);
        tab = 'running';
        render();
      } else if (picked?.process) {
        selected.add(picked.process);
        tab = 'running';
        render();
      }
    });
    root.querySelector('#ap-confirm')?.addEventListener('click', () => {
      const arr = Array.from(selected);
      const firstObj = [...running, ...recent].find((x) => x.process === arr[0]);
      closeModal();
      onConfirm(arr, firstObj?.name || '');
    });
  };
  render();
}

// 4. Quick Rule Templates Modal
const RULE_TEMPLATES = [
  {
    id: 'tpl_dev',
    nameZh: '开发工具走默认代理',
    nameEn: 'Dev Tools via Default Proxy',
    descZh: 'VS Code、Cursor、git、curl、Docker 自动走默认代理',
    descEn: 'Route VS Code, Cursor, git, curl, Docker via Default Proxy',
    rule: {
      name: 'Dev Tools',
      processNames: 'com.microsoft.VSCode; Cursor; git; curl; com.docker.docker',
      targetHosts: '*',
      targetPorts: '*',
      protocol: 'TCP',
      action: 'DEFAULT',
      enabled: true,
      includeLocalhost: false,
    },
  },
  {
    id: 'tpl_lan',
    nameZh: '局域网与私网网段直连',
    nameEn: 'LAN & Private Networks Direct',
    descZh: '192.168.* / 10.* / 172.16.* 始终直连，避免内网访问失败',
    descEn: 'Keep 192.168.*, 10.*, 172.16.* direct so local devices work smoothly',
    rule: {
      name: 'LAN Direct',
      processNames: '*',
      targetHosts: '192.168.*; 10.*; 172.16.*',
      targetPorts: '*',
      protocol: 'BOTH',
      action: 'DIRECT',
      enabled: true,
      includeLocalhost: false,
    },
  },
  {
    id: 'tpl_browser',
    nameZh: '主流浏览器走默认代理',
    nameEn: 'Browsers via Default Proxy',
    descZh: 'Chrome、Edge、Firefox 的 TCP/UDP 流量统一走默认代理',
    descEn: 'Route Chrome, Edge, and Firefox TCP/UDP through Default Proxy',
    rule: {
      name: 'Browsers',
      processNames: '*chrome*; *msedge*; *firefox*',
      targetHosts: '*',
      targetPorts: '80; 443',
      protocol: 'BOTH',
      action: 'DEFAULT',
      enabled: true,
      includeLocalhost: false,
    },
  },
  {
    id: 'tpl_block_telemetry',
    nameZh: '屏蔽常见遥测上报',
    nameEn: 'Block Telemetry & Crash Reporters',
    descZh: '拦截 telemetry-agent 与 *.telemetry.* 域名请求',
    descEn: 'Block telemetry-agent and *.telemetry.* reporting endpoints',
    rule: {
      name: 'Block Telemetry',
      processNames: '*telemetry*',
      targetHosts: '*.telemetry.*',
      targetPorts: '*',
      protocol: 'BOTH',
      action: 'BLOCK',
      enabled: true,
      includeLocalhost: false,
    },
  },
];

export function openTemplatesModal(actions) {
  const isZh = document.documentElement.lang === 'zh-CN';
  const body = `
    <div class="field-hint">${esc(t('tpl.subtitle'))}</div>
    <div style="display:flex;flex-direction:column;gap:10px">
      ${RULE_TEMPLATES.map((tpl) => `
        <div class="card" style="padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px">
          <div style="min-width:0">
            <div style="font-size:13.5px;font-weight:600">${esc(isZh ? tpl.nameZh : tpl.nameEn)}</div>
            <div class="card-sub" style="margin-top:2px">${esc(isZh ? tpl.descZh : tpl.descEn)}</div>
          </div>
          <button class="btn btn-primary btn-sm" data-tpl-add="${tpl.id}">${icon('plus', 12)} ${esc(t('tpl.addBtn'))}</button>
        </div>
      `).join('')}
    </div>
  `;
  const root = showModal(t('tpl.title'), body);
  root.querySelectorAll('[data-tpl-add]').forEach((b) => {
    b.addEventListener('click', () => {
      const tpl = RULE_TEMPLATES.find((x) => x.id === b.dataset.tplAdd);
      if (tpl) {
        actions.addTemplateRule({
          ...tpl.rule,
          name: isZh ? tpl.nameZh : tpl.nameEn,
        });
        closeModal();
      }
    });
  });
}

// 5. Rule Match Simulator Modal ("Why did it route here?")
export function openSimulatorModal() {
  const sample = {
    process: 'com.microsoft.VSCode',
    host: 'api.github.com',
    port: '443',
    protocol: 'TCP',
  };

  const renderResultHtml = () => {
    const res = evaluateRuleMatch(store.rules, store.proxies, store.defaultProxyId, sample);
    const pillCls = res.route.kind === 'block' ? 'pill-block' : res.route.kind === 'proxy' ? 'pill-proxy' : 'pill-direct';
    return `
      <div class="callout ${res.matched ? 'callout-proxy' : 'callout-accent'}" style="flex-direction:column;gap:8px;margin-top:4px">
        <div style="display:flex;align-items:center;justify-content:space-between;width:100%">
          <span style="font-weight:650">${esc(t('sim.resultTitle'))}</span>
          <span class="pill ${pillCls}">${esc(res.route.label)}</span>
        </div>
        <div style="font-size:12.5px">
          ${res.matched
            ? esc(t('sim.matchedRule', { order: res.index + 1, name: res.rule.name || res.rule.processNames }))
            : esc(t('sim.noMatch'))}
        </div>
      </div>
    `;
  };

  const body = `
    <div class="field-hint">${esc(t('sim.subtitle'))}</div>
    <div class="field">
      <label class="field-label">${esc(t('sim.process'))}</label>
      <input class="input mono" id="sim-proc" value="${esc(sample.process)}" />
    </div>
    <div class="field-row">
      <div class="field" style="flex:2">
        <label class="field-label">${esc(t('sim.host'))}</label>
        <input class="input mono" id="sim-host" value="${esc(sample.host)}" />
      </div>
      <div class="field" style="flex:0.8">
        <label class="field-label">${esc(t('sim.port'))}</label>
        <input class="input mono" id="sim-port" value="${esc(sample.port)}" />
      </div>
      <div class="field" style="flex:0.9">
        <label class="field-label">${esc(t('sim.proto'))}</label>
        <select class="select" id="sim-proto">
          <option value="TCP" selected>TCP</option>
          <option value="UDP">UDP</option>
        </select>
      </div>
    </div>
    <div id="sim-result-box">${renderResultHtml()}</div>
  `;

  const root = showModal(t('sim.title'), body, `<button class="btn btn-primary" id="sim-close">${esc(t('common.close'))}</button>`);
  root.querySelector('#sim-close')?.addEventListener('click', closeModal);

  const updateResult = () => {
    const box = root.querySelector('#sim-result-box');
    if (box) box.innerHTML = renderResultHtml();
  };

  root.querySelector('#sim-proc')?.addEventListener('input', (e) => { sample.process = e.target.value; updateResult(); });
  root.querySelector('#sim-host')?.addEventListener('input', (e) => { sample.host = e.target.value; updateResult(); });
  root.querySelector('#sim-port')?.addEventListener('input', (e) => { sample.port = e.target.value; updateResult(); });
  root.querySelector('#sim-proto')?.addEventListener('change', (e) => { sample.protocol = e.target.value; updateResult(); });
}

// 6. Menu Bar / System Tray Quick Control Center Popover Preview
export function openTrayPreviewPopover(anchorRect, actions) {
  const root = document.getElementById('popover-root');
  const def = store.effectiveDefaultProxy;

  root.innerHTML = `
    <div class="popover-card" style="left:${Math.min(anchorRect.left, window.innerWidth - 295)}px;top:${anchorRect.bottom + 8}px;width:280px;padding:12px;display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;align-items:center;justify-content:space-between">
        <div style="display:flex;align-items:center;gap:8px">
          <span class="status-dot ${store.engineEnabled ? 'active' : 'paused'}"></span>
          <div>
            <div style="font-size:13px;font-weight:650">ProxyBridge</div>
            <div style="font-size:11px;color:var(--text-secondary)">${esc(store.engineEnabled ? t('status.running') : t('status.paused'))}</div>
          </div>
        </div>
        <button class="switch ${store.engineEnabled ? 'on' : ''}" id="tray-engine-sw"></button>
      </div>

      <div class="menu-divider" style="margin:0"></div>

      <div class="field" style="gap:4px">
        <span style="font-size:11px;color:var(--text-tertiary);font-weight:600">${esc(t('profile.label'))}</span>
        <select class="select" id="tray-profile-sel" style="height:28px;font-size:12px">
          ${store.profiles.map((p) => `<option value="${esc(p)}" ${p === store.activeProfile ? 'selected' : ''}>${esc(p)}</option>`).join('')}
        </select>
      </div>

      ${store.proxies.length > 0 ? `
        <div class="field" style="gap:4px">
          <span style="font-size:11px;color:var(--text-tertiary);font-weight:600">${esc(t('overview.defaultProxy'))}</span>
          <div style="display:flex;flex-direction:column;gap:3px">
            ${store.proxies.slice(0, 4).map((p) => `
              <button class="menu-item" data-tray-proxy="${esc(p.id)}" style="justify-content:space-between;padding:5px 8px">
                <span class="cell-ellipsis" style="font-weight:${p.id === def?.id ? '600' : '450'}">${esc(proxyDisplayName(p))}</span>
                ${p.health?.latencyMs ? `<span class="mono" style="font-size:11px;color:var(--proxy-fg)">${p.health.latencyMs}ms</span>` : ''}
              </button>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 2px">
        <span style="font-size:12px">${esc(t('overview.dnsTitle'))}</span>
        <button class="switch ${store.dnsEnabled ? 'on' : ''}" id="tray-dns-sw" style="transform:scale(0.88)"></button>
      </div>

      <div class="menu-divider" style="margin:0"></div>

      <div style="display:flex;justify-content:space-between;gap:6px">
        <button class="btn btn-sm" id="tray-open" style="flex:1">${esc(t('tray.openMain'))}</button>
        <button class="btn btn-ghost btn-sm" id="tray-close">${esc(t('common.close'))}</button>
      </div>
    </div>
  `;

  root.classList.add('open');
  root.setAttribute('aria-hidden', 'false');
  root.onclick = (e) => { if (e.target === root) closePopover(); };

  root.querySelector('#tray-engine-sw')?.addEventListener('click', async () => {
    await actions.toggleEngine();
    openTrayPreviewPopover(anchorRect, actions);
  });
  root.querySelector('#tray-dns-sw')?.addEventListener('click', async () => {
    await actions.updateSetting('dnsEnabled', !store.dnsEnabled);
    openTrayPreviewPopover(anchorRect, actions);
  });
  root.querySelector('#tray-profile-sel')?.addEventListener('change', async (e) => {
    await actions.switchProfile(e.target.value);
    openTrayPreviewPopover(anchorRect, actions);
  });
  root.querySelectorAll('[data-tray-proxy]').forEach((b) => b.addEventListener('click', async () => {
    await actions.setDefaultProxy(b.dataset.trayProxy);
    openTrayPreviewPopover(anchorRect, actions);
  }));
  root.querySelector('#tray-open')?.addEventListener('click', () => { closePopover(); actions.navigate('overview'); });
  root.querySelector('#tray-close')?.addEventListener('click', closePopover);
}
