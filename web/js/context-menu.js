// Reusable in-app context menu. Built on demand so timeline, marker and media
// handlers can call showContextMenu(x, y, items) from any module.
import { icon, escapeHtml } from './util.js';

let menuEl = null;
let closeBound = false;
let onCloseCb = null;
let openedAt = 0;

function bindClose() {
  if (closeBound) return;
  closeBound = true;
  window.addEventListener('pointerdown', (e) => {
    if (menuEl && !menuEl.contains(e.target)) closeContextMenu();
  }, true);
  window.addEventListener('resize', () => closeContextMenu());
  window.addEventListener('blur', () => closeContextMenu());
  // Close when the page scrolls behind the menu, but ignore scroll events
  // that arrive right after opening (focus changes and pending scrolls from
  // clicking a partly hidden row must not dismiss the menu immediately).
  document.addEventListener('scroll', (e) => {
    if (!menuEl) return;
    if (performance.now() - openedAt < 320) return;
    if (!menuEl.contains(e.target)) closeContextMenu();
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!menuEl) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeContextMenu(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      const btns = Array.from(menuEl.querySelectorAll('.cf-ctx-item:not(:disabled)'));
      if (!btns.length) return;
      const at = btns.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? (at + 1) % btns.length : (at - 1 + btns.length) % btns.length;
      btns[next].focus();
    }
  }, true);
}

export function closeContextMenu() {
  if (!menuEl) return;
  menuEl.remove();
  menuEl = null;
  const cb = onCloseCb;
  onCloseCb = null;
  if (typeof cb === 'function') { try { cb(); } catch (_) { /* ignore */ } }
}

export function isContextMenuOpen() { return !!menuEl; }

/**
 * Show a context menu at viewport position (x, y).
 * Items: { label, icon, shortcut, onClick, disabled, danger, checked } or { separator: true } or { heading }.
 */
export function showContextMenu(x, y, items = [], opts = {}) {
  closeContextMenu();
  bindClose();
  const list = items.filter((it) => it && (it.separator || it.heading || it.label));
  if (!list.length) return;
  const el = document.createElement('div');
  el.className = 'cf-ctx-menu';
  el.setAttribute('role', 'menu');
  el.setAttribute('tabindex', '-1');
  if (opts.menuClass) el.classList.add(opts.menuClass);
  let lastWasSep = true;
  for (const it of list) {
    if (it.separator) {
      if (lastWasSep) continue;
      const sep = document.createElement('div');
      sep.className = 'cf-ctx-sep';
      sep.setAttribute('role', 'separator');
      el.appendChild(sep);
      lastWasSep = true;
      continue;
    }
    lastWasSep = false;
    if (it.heading) {
      const h = document.createElement('div');
      h.className = 'cf-ctx-heading';
      h.textContent = it.heading;
      el.appendChild(h);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cf-ctx-item${it.danger ? ' danger' : ''}${it.checked ? ' checked' : ''}`;
    btn.setAttribute('role', 'menuitem');
    btn.disabled = !!it.disabled;
    btn.innerHTML = `<span class="cf-ctx-ic">${it.icon ? icon(it.icon) : (it.checked ? icon('check') : '')}</span><span class="cf-ctx-label">${escapeHtml(it.label)}</span>${it.shortcut ? `<span class="cf-ctx-key">${escapeHtml(it.shortcut)}</span>` : ''}${it.badge ? `<span class="cf-ctx-badge">${escapeHtml(it.badge)}</span>` : ''}`;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.disabled) return;
      closeContextMenu();
      try { if (typeof it.onClick === 'function') it.onClick(e); } catch (err) { console.error('[Pulse] context action failed', err); }
    });
    el.appendChild(btn);
  }
  // Remove a trailing separator.
  while (el.lastElementChild && el.lastElementChild.classList.contains('cf-ctx-sep')) el.lastElementChild.remove();
  el.style.visibility = 'hidden';
  document.body.appendChild(el);
  menuEl = el;
  onCloseCb = opts.onClose || null;
  const rect = el.getBoundingClientRect();
  const pad = 8;
  let px = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  let py = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
  if (py < pad) py = pad;
  el.style.left = `${px}px`;
  el.style.top = `${py}px`;
  el.style.visibility = 'visible';
  openedAt = performance.now();
  el.focus({ preventScroll: true });
  return el;
}
