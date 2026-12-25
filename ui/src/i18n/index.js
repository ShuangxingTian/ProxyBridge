import zhCN from './zh-CN.js';
import en from './en.js';

const DICTS = { 'zh-CN': zhCN, en };

let currentPref = 'system'; // 'system' | 'zh-CN' | 'en'

export function resolveLocale(pref = currentPref) {
  if (pref === 'zh-CN' || pref === 'en') return pref;
  const nav = (navigator.language || 'zh-CN').toLowerCase();
  return nav.startsWith('zh') ? 'zh-CN' : 'en';
}

export function setLocalePreference(pref) {
  currentPref = pref || 'system';
  document.documentElement.lang = resolveLocale(currentPref);
}

export function getLocalePreference() {
  return currentPref;
}

export function t(key, params) {
  const loc = resolveLocale();
  const dict = DICTS[loc] || zhCN;
  let str = dict[key] ?? zhCN[key] ?? en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
  }
  return str;
}
