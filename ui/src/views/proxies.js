import { store } from '../state.js';
import { t } from '../i18n/index.js';
import { icon } from '../icons.js';
import { esc, proxyDisplayName } from '../utils.js';
import { patchHtml, proxyHealthPillHtml } from '../dom.js';

export function mountProxies(root, actions) {
  root._proxiesCache = {};

  root.innerHTML = `
    <div class="view-header">
      <div class="view-title-group">
        <h1 class="view-title">${esc(t('proxies.title'))}</h1>
        <p class="view-subtitle">${esc(t('proxies.subtitle'))}</p>
      </div>
      <div class="view-actions">
        <button class="btn" id="proxies-test-all"></button>
        <button class="btn" id="proxies-add-chain">
          ${icon('link', 13)} <span>${esc(t('proxies.addChain'))}</span>
        </button>
        <button class="btn btn-primary" id="proxies-add-btn">
          ${icon('plus', 14)} <span>${esc(t('proxies.addProxy'))}</span>
        </button>
      </div>
    </div>
    <div class="view-scroll" id="proxies-scroll"></div>
  `;

  root.querySelector('#proxies-add-btn')?.addEventListener('click', () => actions.openProxyEditor(null));
  root.querySelector('#proxies-add-chain')?.addEventListener('click', () => actions.openChainEditor(null));
  root.querySelector('#proxies-test-all')?.addEventListener('click', () => actions.testAllProxies());

  const scroll = root.querySelector('#proxies-scroll');
  scroll?.addEventListener('click', (e) => {
    if (e.target.closest('#proxies-empty-add')) return actions.openProxyEditor(null);

    const defBtn = e.target.closest('[data-proxy-default]');
    if (defBtn) { e.stopPropagation(); return actions.setDefaultProxy(defBtn.dataset.proxyDefault); }

    const testBtn = e.target.closest('[data-proxy-test]');
    if (testBtn) {
      e.stopPropagation();
      const p = store.proxies.find((x) => x.id === testBtn.dataset.proxyTest);
      if (p) actions.testProxy(p, true);
      return;
    }

    const editBtn = e.target.closest('[data-proxy-edit]');
    if (editBtn) {
      e.stopPropagation();
      const p = store.proxies.find((x) => x.id === editBtn.dataset.proxyEdit);
      if (p) p.type === 'chain' ? actions.openChainEditor(p.id) : actions.openProxyEditor(p.id);
      return;
    }

    const delBtn = e.target.closest('[data-proxy-del]');
    if (delBtn) { e.stopPropagation(); return actions.deleteProxy(delBtn.dataset.proxyDel); }

    if (e.target.closest('button')) return;
    const card = e.target.closest('[data-proxy-card]');
    if (card) {
      const p = store.proxies.find((x) => x.id === card.dataset.proxyCard);
      if (p) p.type === 'chain' ? actions.openChainEditor(p.id) : actions.openProxyEditor(p.id);
    }
  });

  updateProxies(root);
}

export function updateProxies(root) {
  const defId = store.effectiveDefaultProxy?.id;
  const ordinaryCount = store.proxies.filter((p) => p.type !== 'chain').length;

  const testAllBtn = root.querySelector('#proxies-test-all');
  if (testAllBtn) {
    testAllBtn.disabled = store.testingAll || ordinaryCount === 0;
    testAllBtn.innerHTML = `${icon('zap', 13)} <span>${esc(store.testingAll ? t('proxies.testing') : t('proxies.testAll'))}</span>`;
  }
  const addChainBtn = root.querySelector('#proxies-add-chain');
  if (addChainBtn) addChainBtn.disabled = ordinaryCount < 2;

  const html = store.proxies.length === 0 ? `
    <div class="card empty-state" style="min-height:300px">
      <div class="empty-icon">${icon('proxies', 22)}</div>
      <div style="font-size:14.5px;font-weight:600;color:var(--text-primary)">${esc(t('proxies.emptyTitle'))}</div>
      <div style="font-size:12.5px">${esc(t('proxies.emptyDesc'))}</div>
      <button class="btn btn-primary btn-sm" id="proxies-empty-add" style="margin-top:8px">
        ${icon('plus', 13)} ${esc(t('proxies.addProxy'))}
      </button>
    </div>
  ` : `
    <div class="proxy-grid">
      ${store.proxies.map((p) => {
        const isDef = p.id === defId;
        const isChain = p.type === 'chain';
        const typeBadgeCls = isChain ? 'pill-chain' : (p.type === 'socks5' ? 'pill-info' : 'pill-warn');
        const hops = isChain ? (p.chain || []).map((hid) => store.proxies.find((x) => x.id === hid)) : [];

        return `
          <div class="proxy-card ${isDef ? 'is-default' : ''}" data-proxy-card="${esc(p.id)}">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
              <div style="min-width:0">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span style="font-size:14px;font-weight:650;color:var(--text-primary)" class="cell-ellipsis">
                    ${esc(proxyDisplayName(p))}
                  </span>
                  ${isDef ? `<span class="pill pill-proxy" style="height:20px;font-size:10.5px">${icon('starFill', 10)} ${esc(t('proxies.defaultBadge'))}</span>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:6px;margin-top:6px;flex-wrap:wrap">
                  <span class="pill ${typeBadgeCls} mono" style="height:20px;font-size:10.5px">${esc(p.type.toUpperCase())}</span>
                  ${!isChain ? `
                    <span class="pill pill-neutral" style="height:20px;font-size:10.5px">
                      ${esc(p.health?.udpSupported || p.type === 'socks5' ? t('proxies.udpSupported') : t('proxies.udpUnsupported'))}
                    </span>
                  ` : ''}
                  ${p.username ? `<span class="pill pill-neutral" style="height:20px;font-size:10.5px">${icon('lock', 10)} ${esc(t('proxies.authYes'))}</span>` : ''}
                </div>
              </div>
              ${!isChain ? `
                <button class="btn-ghost" data-proxy-test="${esc(p.id)}" style="border:none;padding:0;cursor:pointer;background:transparent" title="${esc(t('proxies.test'))}">
                  ${proxyHealthPillHtml(p, store.testingProxyIds.has(p.id))}
                </button>
              ` : ''}
            </div>

            ${isChain ? `
              <div class="chain-visual">
                ${hops.map((h) => `
                  <span class="chain-hop-chip">${esc(h ? proxyDisplayName(h) : 'Missing')}</span>
                  <span style="color:var(--text-tertiary);display:inline-flex">${icon('arrowRight', 12)}</span>
                `).join('')}
                <span style="color:var(--text-secondary);font-weight:500">${esc(t('proxies.chainTarget'))}</span>
              </div>
            ` : `
              <div style="display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:var(--radius-sm);background:var(--bg-canvas);border:1px solid var(--border-hairline)">
                <div class="mono" style="font-size:12.5px;color:var(--text-secondary)">${esc(p.host)}:${p.port}</div>
                ${p.health?.exitIp ? `
                  <div class="mono" style="font-size:11.5px;color:var(--text-tertiary);display:flex;align-items:center;gap:5px">
                    ${icon('globe', 12)}
                    <span>${esc(t('proxies.exitIp'))}: ${esc(p.health.exitRegion ? `${p.health.exitRegion} · ` : '')}${esc(p.health.exitIp)}</span>
                  </div>
                ` : ''}
              </div>
            `}

            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:2px;border-top:1px solid var(--border-hairline)">
              <div style="display:flex;align-items:center;gap:4px">
                ${!isDef ? `
                  <button class="btn btn-ghost btn-sm" data-proxy-default="${esc(p.id)}">
                    ${icon('star', 12)} ${esc(t('proxies.setDefault'))}
                  </button>
                ` : `<span style="font-size:11.5px;color:var(--text-tertiary);padding-left:4px">${esc(p.health?.checkedAt || '')}</span>`}
              </div>
              <div style="display:flex;align-items:center;gap:4px">
                ${!isChain ? `
                  <button class="btn btn-ghost btn-sm" data-proxy-test="${esc(p.id)}">
                    ${icon('zap', 12)} ${esc(t('proxies.test'))}
                  </button>
                ` : ''}
                <button class="btn btn-ghost btn-icon sm" data-proxy-edit="${esc(p.id)}" title="${esc(t('proxies.edit'))}">
                  ${icon('edit', 13)}
                </button>
                <button class="btn btn-ghost btn-icon sm" data-proxy-del="${esc(p.id)}" title="${esc(t('proxies.delete'))}" style="color:var(--block-fg)">
                  ${icon('trash', 13)}
                </button>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  patchHtml(root.querySelector('#proxies-scroll'), html, root._proxiesCache || (root._proxiesCache = {}), 'list');
}
