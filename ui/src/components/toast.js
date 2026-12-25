import { esc } from '../utils.js';
import { icon } from '../icons.js';

export function showToast(message, options = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const { actionLabel, onAction, duration } = options;
  const hasAction = Boolean(actionLabel && typeof onAction === 'function');
  const ms = duration ?? (hasAction ? 5000 : 2400);

  const el = document.createElement('div');
  el.className = 'toast';

  const msgSpan = document.createElement('span');
  msgSpan.textContent = message;
  el.appendChild(msgSpan);

  let removed = false;
  const dismiss = () => {
    if (removed) return;
    removed = true;
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease';
    setTimeout(() => el.remove(), 200);
  };

  if (hasAction) {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.textContent = actionLabel;
    btn.addEventListener('click', () => {
      onAction();
      dismiss();
    });
    el.appendChild(btn);
  }

  root.appendChild(el);
  setTimeout(dismiss, ms);
}

export function closeContextMenu() {
  const root = document.getElementById('context-menu-root');
  if (!root) return;
  root.classList.remove('open');
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = '';
}

/**
 * Displays a clean context menu clamped inside the viewport.
 * items: [{ label, icon?, danger?, divider?, onClick }]
 */
export function openContextMenu(x, y, items) {
  const root = document.getElementById('context-menu-root');
  if (!root) return;

  const menuHtml = items.map((item, idx) => {
    if (item.divider) return '<div class="menu-divider"></div>';
    return `
      <button class="menu-item ${item.danger ? 'danger' : ''}" data-ctx-idx="${idx}">
        ${item.icon ? icon(item.icon, 14) : ''}
        <span>${esc(item.label)}</span>
      </button>
    `;
  }).join('');

  root.innerHTML = `<div class="context-menu" id="active-ctx-menu">${menuHtml}</div>`;
  root.classList.add('open');
  root.setAttribute('aria-hidden', 'false');

  const menu = document.getElementById('active-ctx-menu');
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 12);
  const top = Math.min(y, window.innerHeight - rect.height - 12);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;

  root.onclick = (e) => {
    const btn = e.target.closest('[data-ctx-idx]');
    if (btn) {
      const idx = Number(btn.dataset.ctxIdx);
      closeContextMenu();
      items[idx]?.onClick?.();
      return;
    }
    if (e.target === root) closeContextMenu();
  };
}
