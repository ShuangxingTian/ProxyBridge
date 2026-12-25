import { store } from '../../state.js';
import { t } from '../../i18n/index.js';
import { icon } from '../../icons.js';
import { esc } from '../../utils.js';
import { patchHtml } from '../../dom.js';
import { renderHealthStripHtml } from './healthStrip.js';
import { renderHeroCardHtml, renderTrafficCardHtml, renderRulesCardHtml } from './heroCard.js';
import { renderControlStripHtml } from './controlStrip.js';
import { collectUnproxiedApps, renderActivityPanelHtml } from './activityPanel.js';
import { renderAppRulesPanelHtml } from './appRulesPanel.js';

function patchSlot(root, key, selector, html, hideWhenEmpty = false) {
  const cache = root._dashKeys || (root._dashKeys = {});
  patchHtml(root.querySelector(selector), html, cache, key, { hideWhenEmpty });
}

export function mountDashboard(root, actions) {
  root._dashKeys = {};
  root._dashUnproxied = new Map();

  root.innerHTML = `
    <div class="dash-header">
      <h1 class="view-title" style="font-size:19px">${esc(t('dash.title'))}</h1>
    </div>

    <div class="dash-layout" id="dash-scroll-container">
      <div class="dash-health-slot" id="dash-health-slot" hidden></div>

      <div class="dash-row-top">
        <div class="dash-hero" id="dash-hero-card"></div>
        <div class="dash-metric" id="dash-traffic-card"></div>
        <div class="dash-metric" id="dash-rules-card"></div>
      </div>

      <div class="dash-controls" id="dash-controls-strip"></div>

      <div class="dash-row-bottom">
        <div class="card-panel" style="height:100%">
          <div class="card-panel-head">
            <div class="segmented" style="height:28px;padding:2px">
              <button class="seg-btn" data-dash-tab="focused" id="dash-tab-focused" style="height:24px;padding:0 10px;font-size:11.5px"></button>
              <button class="seg-btn" data-dash-tab="unproxied" id="dash-tab-unproxied" style="height:24px;padding:0 10px;font-size:11.5px"></button>
            </div>
            <button class="btn btn-ghost btn-sm" data-dash-action="go-conn" style="height:24px;padding:0 6px;font-size:11.5px">
              ${esc(t('dash.viewAll'))} ${icon('chevronRight', 12)}
            </button>
          </div>
          <div class="card-panel-body" id="dash-activity-body"></div>
        </div>

        <div class="card-panel" style="height:100%">
          <div class="card-panel-head">
            <div style="display:flex;align-items:center;gap:6px;min-width:0">
              <h3 class="card-title">${esc(t('dash.perAppTitle'))}</h3>
              <span class="pill pill-neutral num" id="dash-app-count" style="height:19px;font-size:10.5px">0</span>
            </div>
            <div style="display:flex;align-items:center;gap:2px;flex-shrink:0">
              <button class="btn btn-ghost btn-sm" data-dash-action="open-templates" style="height:24px;padding:0 6px;font-size:11.5px">
                ${icon('sparkles', 12)} ${esc(t('rules.fromTemplate'))}
              </button>
              <button class="btn btn-ghost btn-sm" data-dash-action="go-rules" style="height:24px;padding:0 6px;font-size:11.5px">
                ${esc(t('nav.rules'))} ${icon('chevronRight', 12)}
              </button>
            </div>
          </div>
          <div class="card-panel-body" id="dash-perapp-body"></div>
        </div>
      </div>
    </div>
  `;

  root.onclick = async (e) => {
    const tabBtn = e.target.closest('[data-dash-tab]');
    if (tabBtn) {
      store.dashConnTab = tabBtn.dataset.dashTab;
      updateDashboard(root);
      return;
    }

    const actionBtn = e.target.closest('[data-dash-action]');
    if (actionBtn) {
      const act = actionBtn.dataset.dashAction;
      if (act === 'toggle-engine') return actions.toggleEngine();
      if (act === 'retry-engine') return actions.refreshEngineStatus(true);
      if (act === 'refresh-engine') return actions.refreshEngineStatus(false);
      if (act === 'add-proxy') return actions.openProxyEditor(null);
      if (act === 'add-rule') return actions.openRuleEditor(null);
      if (act === 'open-templates') return actions.openTemplatesModal();
      if (act === 'open-profile') return actions.openProfilePopover(actionBtn.getBoundingClientRect());
      if (act === 'toggle-dns') return actions.updateSetting('dnsEnabled', !store.dnsEnabled);
      if (act === 'toggle-logging') return actions.updateSetting('trafficLogging', !store.trafficLogging);
      if (act === 'go-proxies') return actions.navigate('proxies');
      if (act === 'go-rules') return actions.navigate('rules');
      if (act === 'go-conn') return actions.navigate('connections');
      if (act === 'jump-focused') { store.connSegment = 'focused'; return actions.navigate('connections'); }
      if (act === 'jump-direct') { store.connSegment = 'direct'; return actions.navigate('connections'); }
      if (act === 'sim-rule') return actions.openSimulatorModal();
      if (act === 'test-default') {
        const dp = store.effectiveDefaultProxy;
        if (dp) actions.testProxy(dp, true);
        return;
      }
      if (act === 'fix-dns') {
        await actions.updateSetting('dnsEnabled', true);
        actions.showToast(t('toast.dnsEnabled'));
        return;
      }
      if (act === 'fix-activity') return actions.navigate('activity');
      if (act === 'fix-proxy') {
        const p = store.proxies.find((x) => x.id === actionBtn.dataset.proxyId);
        if (p) actions.testProxy(p, true);
        return;
      }
    }

    const ruleToggle = e.target.closest('[data-dash-rule-toggle]');
    if (ruleToggle) {
      e.stopPropagation();
      actions.toggleRule(ruleToggle.dataset.dashRuleToggle);
      return;
    }

    const ruleTile = e.target.closest('[data-dash-rule]');
    if (ruleTile) {
      actions.navigate('rules');
      actions.openRuleEditor(ruleTile.dataset.dashRule);
      return;
    }

    const pullBtn = e.target.closest('[data-dash-pull]');
    if (pullBtn) {
      const sample = root._dashUnproxied?.get(pullBtn.dataset.dashPull);
      if (sample) actions.quickRuleFromConnection(sample, 'DEFAULT');
      return;
    }

    const connRow = e.target.closest('[data-dash-conn]');
    if (connRow) {
      const id = Number(connRow.dataset.dashConn);
      actions.navigate('connections');
      actions.selectConnection(id);
    }
  };

  updateDashboard(root);
}

export function updateDashboard(root) {
  const healthHtml = renderHealthStripHtml();
  const healthEl = root.querySelector('#dash-health-slot');
  if (healthEl) healthEl.style.display = healthHtml ? 'flex' : 'none';
  patchSlot(root, 'health', '#dash-health-slot', healthHtml, true);

  patchSlot(root, 'hero', '#dash-hero-card', renderHeroCardHtml());
  patchSlot(root, 'traffic', '#dash-traffic-card', renderTrafficCardHtml());
  patchSlot(root, 'rules', '#dash-rules-card', renderRulesCardHtml());
  patchSlot(root, 'controls', '#dash-controls-strip', renderControlStripHtml());

  const focusedCount = store.connections.filter((c) => c.routeKind !== 'direct').length;
  const unproxiedMap = collectUnproxiedApps();
  root._dashUnproxied = unproxiedMap;

  const tabFocused = root.querySelector('#dash-tab-focused');
  const tabUnproxied = root.querySelector('#dash-tab-unproxied');
  if (tabFocused) {
    tabFocused.classList.toggle('active', store.dashConnTab !== 'unproxied');
    tabFocused.textContent = `${t('dash.tabProxied')} ${focusedCount}`;
  }
  if (tabUnproxied) {
    tabUnproxied.classList.toggle('active', store.dashConnTab === 'unproxied');
    tabUnproxied.textContent = `${t('dash.tabUnproxied')} ${unproxiedMap.size}`;
  }

  patchSlot(root, 'activity', '#dash-activity-body', renderActivityPanelHtml(unproxiedMap));

  const appCount = store.rules.filter((r) => r.processNames && r.processNames.trim() !== '*').length;
  const appBadge = root.querySelector('#dash-app-count');
  if (appBadge) appBadge.textContent = String(appCount);

  patchSlot(root, 'perApp', '#dash-perapp-body', renderAppRulesPanelHtml());
}
