import { createBridge } from './bridge/protocol.js';
import { store } from './state.js';
import { t, resolveLocale } from './i18n/index.js';
import { downloadJson } from './utils.js';
import { createActions, applyEnginePatch, applyProfileState } from './actions.js';
import { mountSidebar, updateSidebar } from './components/sidebar.js';
import { renderInspector } from './components/inspector.js';
import {
  openProfilePopover,
  openAppPickerModal,
  openTemplatesModal,
  openSimulatorModal,
} from './components/modal.js';
import { showToast, closeContextMenu } from './components/toast.js';
import { mountDashboard, updateDashboard } from './views/dashboard/index.js';
import { mountConnections, updateConnections } from './views/connections.js';
import { mountRules, updateRules } from './views/rules.js';
import { mountProxies, updateProxies } from './views/proxies.js';
import { mountActivity, updateActivity } from './views/activity.js';
import { mountSettings, updateSettings } from './views/settings.js';

const bridge = createBridge();

const VIEWS = {
  overview: { mount: mountDashboard, update: updateDashboard },
  connections: { mount: mountConnections, update: updateConnections },
  rules: { mount: mountRules, update: updateRules },
  proxies: { mount: mountProxies, update: updateProxies },
  activity: { mount: mountActivity, update: updateActivity },
  settings: { mount: mountSettings, update: updateSettings },
};

const actions = createActions({
  bridge,
  store,
  t,
  showToast,
  updateSidebar,
  downloadJson,
  copyText: (text) => navigator.clipboard?.writeText(text).catch(() => {}),
  openProfilePopover,
  openAppPickerModal,
  openTemplatesModal,
  openSimulatorModal,
});

// Reactive Mount / Update Lifecycle Controller
let sidebarMounted = false;
let mountedNav = null;
let mountedLocale = null;

function render(scope = 'all') {
  const viewRoot = document.getElementById('view-root');
  if (!viewRoot) return;

  const currentLocale = resolveLocale(store.language);
  const localeChanged = mountedLocale !== currentLocale;

  if (!sidebarMounted || localeChanged) {
    mountSidebar(actions);
    sidebarMounted = true;
  } else {
    updateSidebar();
  }

  if (scope === 'inspector') {
    renderInspector(actions);
    return;
  }

  const nav = store.activeNav;
  const view = VIEWS[nav];
  if (!view) return;

  const needsMount = mountedNav !== nav || localeChanged;
  if (needsMount) {
    view.mount(viewRoot, actions);
    mountedNav = nav;
    mountedLocale = currentLocale;
  } else if (scope === 'connections') {
    if (nav === 'overview' || nav === 'connections') view.update(viewRoot, actions);
  } else if (scope === 'activity') {
    if (nav === 'activity' || nav === 'settings' || nav === 'overview') view.update(viewRoot, actions);
  } else {
    view.update(viewRoot, actions);
  }

  if (scope === 'all') {
    renderInspector(actions);
  }
}

store.subscribe(render);

window.addEventListener('resize', closeContextMenu);

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (store.theme === 'system') {
    store.applyAppearance();
    render('all');
  }
});

// Live bridge events
function ingestConnections(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  if (store.activeNav === 'connections' && (store.connPaused || store.connHoverFrozen)) {
    store.connQueued.push(...items);
    if (store.connPaused) {
      const badge = document.querySelector('#conn-pause-btn .seg-count');
      if (badge) badge.textContent = `+${store.connQueued.length}`;
    }
    return;
  }
  const max = store.autoClearLogs ? 500 : 4000;
  store.connections = [...store.connections, ...items].slice(-max);
  store.notify('connections');
}

bridge.subscribe((event, payload) => {
  if (event === 'connection') {
    ingestConnections([payload]);
  } else if (event === 'connections_batch') {
    ingestConnections(payload);
  } else if (event === 'activity') {
    store.activityLogs = [...store.activityLogs, payload].slice(-500);
    store.notify('activity');
  } else if (event === 'state_patch' && payload && typeof payload === 'object') {
    Object.assign(store, payload);
    applyEnginePatch(store, payload);
    store.notify('all');
  }
});

async function bootstrap() {
  store.applyAppearance();
  const initial = await bridge.getInitialState();
  applyProfileState(store, initial);
  applyEnginePatch(store, initial);
  if (Array.isArray(store.storageNotices) && store.storageNotices.length > 0) {
    showToast(store.storageNotices[0].message);
  }
  render('all');
}

bootstrap();
