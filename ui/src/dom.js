// Shared DOM patching and semantic badge helpers used across views & sidebar

import { t } from './i18n/index.js';
import { esc, proxyDisplayName, resolveActionLabel } from './utils.js';

/**
 * Patches an element's innerHTML only when the string fingerprint changes,
 * preserving its scrollTop and optionally hiding it when empty.
 */
export function patchHtml(el, html, cache, key, { hideWhenEmpty = false, scrollTarget } = {}) {
  if (!el) return;
  if (cache[key] === html) return;
  cache[key] = html;
  const scrollEl = scrollTarget ? el.querySelector(scrollTarget) : el;
  const prevScroll = scrollEl?.scrollTop || 0;
  if (hideWhenEmpty) el.hidden = !html;
  el.innerHTML = html;
  if (prevScroll) {
    const nextScrollEl = scrollTarget ? el.querySelector(scrollTarget) : el;
    if (nextScrollEl) nextScrollEl.scrollTop = prevScroll;
  }
}

export function setText(el, value) {
  if (!el) return;
  const str = String(value);
  if (el.textContent !== str) el.textContent = str;
}

export function routeBadgeHtml(kind, label) {
  const cls = kind === 'block' ? 'pill-block' : kind === 'proxy' ? 'pill-proxy' : 'pill-direct';
  return `<span class="pill ${cls}">${esc(label)}</span>`;
}

export function resolveRuleActionMeta(rule, proxies, defaultProxyId) {
  if (rule.action === 'BLOCK') return { cls: 'pill-block', text: 'BLOCK', kind: 'block' };
  if (rule.action === 'DIRECT') return { cls: 'pill-direct', text: 'DIRECT', kind: 'direct' };
  if (rule.action === 'DEFAULT') {
    const resolved = resolveActionLabel(rule.action, proxies, defaultProxyId);
    if (!resolved.proxy) return { cls: 'pill-warn', text: t('rules.defaultProxyNone'), kind: 'proxy' };
    return {
      cls: 'pill-proxy',
      text: proxyDisplayName(resolved.proxy),
      fullText: t('rules.defaultProxyAction', { name: proxyDisplayName(resolved.proxy) }),
      kind: 'proxy',
    };
  }
  const resolved = resolveActionLabel(rule.action, proxies, defaultProxyId);
  const isChain = resolved.proxy?.type === 'chain';
  return {
    cls: isChain ? 'pill-chain' : (resolved.kind === 'proxy' ? 'pill-proxy' : 'pill-direct'),
    text: resolved.label,
    fullText: resolved.label,
    kind: resolved.kind,
  };
}

export function ruleActionPillHtml(rule, proxies, defaultProxyId, { compactDefault = true } = {}) {
  const meta = resolveRuleActionMeta(rule, proxies, defaultProxyId);
  const label = compactDefault ? meta.text : (meta.fullText || meta.text);
  return `<span class="pill ${meta.cls}">${esc(label)}</span>`;
}

export function proxyHealthPillHtml(proxy, isTesting = false, { compact = false } = {}) {
  if (!proxy) return '';
  const style = compact ? ' style="height:20px;font-size:10.5px"' : '';
  if (isTesting) return `<span class="pill pill-info"${style}>${esc(t('proxies.testing'))}</span>`;
  const h = proxy.health;
  if (!h) return `<span class="pill pill-neutral"${style}>${esc(t('proxies.untested'))}</span>`;
  if (h.status === 'error') return `<span class="pill pill-block"${style}>${esc(t('proxies.timeout'))}</span>`;
  const cls = h.status === 'warn' ? 'pill-warn' : 'pill-proxy';
  return `<span class="pill ${cls} mono"${style}>${h.latencyMs} ms</span>`;
}
