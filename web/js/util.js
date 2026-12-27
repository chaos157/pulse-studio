// Shared helpers, icons, event bus, and small DOM utilities.

export const bus = new EventTarget();
export function emit(name, detail = null) {
  bus.dispatchEvent(new CustomEvent(name, { detail }));
}
export function on(name, fn) {
  bus.addEventListener(name, (e) => fn(e.detail));
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}
export function lerp(a, b, t) {
  return a + (b - a) * t;
}
export function round(v, digits = 2) {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
}
export function uid(prefix = 'id') {
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${r}`;
}
export function deepClone(obj) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(obj);
    } catch (_) {
      /* fall through */
    }
  }
  return JSON.parse(JSON.stringify(obj));
}
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
export function pad2(n) {
  return String(Math.floor(n)).padStart(2, '0');
}
export function fmtTC(seconds, fps = 30) {
  const s = Math.max(0, seconds || 0);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const f = Math.floor((s - Math.floor(s)) * fps);
  return `${pad2(m)}:${pad2(sec)}:${pad2(f)}`;
}
export function fmtClock(seconds) {
  const s = Math.max(0, seconds || 0);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${pad2(sec)}`;
}
export function fmtDur(seconds) {
  const s = Math.max(0, seconds || 0);
  if (s < 60) return `${s.toFixed(s % 1 ? 1 : 0)}s`;
  const m = Math.floor(s / 60);
  return `${m}:${pad2(Math.floor(s % 60))}`;
}
export function fmtBytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}
export function hexToRgb(hex) {
  const h = String(hex || '#000000').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6);
  return {
    r: parseInt(full.slice(0, 2), 16) || 0,
    g: parseInt(full.slice(2, 4), 16) || 0,
    b: parseInt(full.slice(4, 6), 16) || 0,
  };
}
export function hexToRgba(hex, alpha = 1) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r},${g},${b},${clamp(alpha, 0, 1)})`;
}
export function safeFilePart(text) {
  return String(text || 'file').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'file';
}

/** Fetch wrapper for the local Rust API. */
export async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const opts = { method, headers: { ...headers } };
  if (body !== undefined && body !== null) {
    if (raw) {
      opts.body = body;
    } else {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    throw new Error(`Cannot reach the local Pulse Studio service (${err.message})`);
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = { raw: text };
    }
  }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `${res.status} ${res.statusText}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

export function toast(message, type = 'info', ms = 3400) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  const ic = type === 'error' ? 'alert' : type === 'success' ? 'checkCircle' : 'info';
  node.innerHTML = `<span class="toast-ic">${icon(ic)}</span><span class="toast-text">${escapeHtml(message)}</span>`;
  root.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 280);
  }, ms);
}

export function downloadBlob(filename, textOrBlob, mime = 'application/json') {
  const blob = textOrBlob instanceof Blob ? textOrBlob : new Blob([textOrBlob], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function pickFile(accept = '', multiple = false) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      input.remove();
      resolve(multiple ? files : files[0] || null);
    });
    document.body.appendChild(input);
    input.click();
  });
}

export function readTextFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsText(file);
  });
}

/** Format a keyboard event into a portable binding string. */
export function eventCombo(e) {
  const key = e.key;
  if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Dead'].includes(key)) return '';
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  let k = key;
  if (k === ' ') k = 'Space';
  else if (k.length === 1) k = k.toUpperCase();
  else if (k === 'Escape') k = 'Esc';
  else if (k === '+') k = '=';
  const special = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace', 'Enter', 'Tab', 'Home', 'End', 'PageUp', 'PageDown'];
  if (mods.length && !special.includes(k) && k.length > 1) {
    /* keep named keys like Ctrl+B */
  }
  return [...mods, k].join('+');
}

export function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/* ---------------- Icons (inline SVG, 24x24, stroke-based) ---------------- */
const P = {
  media: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3V9Z"/>',
  audio: '<path d="M9 18V5l10-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  text: '<path d="M5 7V4h14v3M12 4v16M9 20h6"/>',
  effects: '<path d="m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z"/><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/><path d="m5 14 .6 1.7L7.3 16l-1.7.6L5 18.3l-.6-1.7L2.7 16l1.7-.3L5 14Z"/>',
  transitions: '<path d="M4 7h14l-3.5-3.5M20 17H6l3.5 3.5"/>',
  animations: '<path d="M3 13h4l2.2-7 4 12 2.2-7H21"/><circle cx="12" cy="12" r="9.2" opacity=".3"/>',
  color: '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2.2-.9 2.2-2 0-.8-.5-1.3-.5-2 0-1 .8-1.8 1.9-1.8H18a3 3 0 0 0 3-3C21 7.3 17 3 12 3Z"/><circle cx="7.6" cy="11.5" r="1"/><circle cx="10.2" cy="7.8" r="1"/><circle cx="14.6" cy="7.8" r="1"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="3"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M8 14h8"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6v1"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0-6 6v1"/>',
  play: '<path d="m8 5 11 7-11 7V5Z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3.2"/>',
  skipBack: '<path d="M6 5v14M19 6l-9 6 9 6V6Z"/>',
  skipForward: '<path d="M18 5v14M5 6l9 6-9 6V6Z"/>',
  split: '<circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M8.3 8.2 20 19M8.3 15.8 20 5"/>',
  freeze: '<path d="M12 2v20M4 6.5l16 11M20 6.5l-16 11M9 4l3 2 3-2M9 20l3-2 3 2M4.3 10l1 2.8-1.3 2.7M19.7 10l-1 2.8 1.3 2.7"/>',
  beat: '<path d="M3 12h3l2-6 4 12 2-8 2 2h5"/>',
  scene: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M8 5v5M14 5v5M3 15h18M8 15v4M14 15v4"/>',
  adjustment: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18V3Z" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 6c.5-.2 1-.3 1.4-.3 6 0 9.5 6.3 9.5 6.3a17 17 0 0 1-2.6 3.4M6.2 7.5A16.6 16.6 0 0 0 2.5 12S6 18.3 12 18.3c1.6 0 3-.4 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 7.5-2"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5ZM15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5ZM16 9.5l5 5M21 9.5l-5 5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  diamond: '<path d="m12 3.5 8.5 8.5-8.5 8.5L3.5 12 12 3.5Z"/>',
  graph: '<path d="M4 20V4M4 20h16"/><path d="M4 17c4.5 0 5.5-12 9.5-12s3.5 8.5 6.5 3"/>',
  download: '<path d="M12 3v12m0 0-5-5m5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  upload: '<path d="M12 16V4m0 0L7 9m5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  export: '<path d="M12 15V3m0 0L7 8m5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  replace: '<path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6M11 8v6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/>',
  fit: '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>',
  check: '<path d="m4.5 12.5 5 5L19.5 6.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.7 2.7L16 9"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/>',
  alert: '<path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5M12 17h.01"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  chevronLeft: '<path d="m15 6-6 6 6 6"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  save: '<path d="M5 3h11l3 3v15H5V3Z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-3.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15M20 20v-5h-5"/>',
  loop: '<path d="M17 2.5 20.5 6 17 9.5M3.5 11V9a3 3 0 0 1 3-3h14M7 21.5 3.5 18 7 14.5M20.5 13v2a3 3 0 0 1-3 3h-14"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4H6Z"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.5"/>',
  frame: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10Z"/>',
  star: '<path d="m12 3 2.7 5.8 6.3.8-4.6 4.3 1.2 6.2L12 17.1 6.4 20l1.2-6.2L3 9.6l6.3-.8L12 3Z"/>',
  waveform: '<path d="M3 12h2M7 7v10M11 4v16M15 8v8M19 10v4M21 12h1"/>',
  fullscreen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  command: '<path d="M8 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3H8Z"/>',
  sparkle: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  scissors: '<path d="M6 4l12 14M18 4 6 18"/><circle cx="5" cy="19" r="2.3"/><circle cx="19" cy="19" r="2.3"/>',
  speed: '<path d="M5 17a8 8 0 1 1 14 0"/><path d="m12 13 4-4"/><circle cx="12" cy="14" r="1.5" fill="currentColor" stroke="none"/>',
  crop: '<path d="M7 3v14h14M3 7h14v14"/>',
  marker: '<path d="M6 3v18M6 4h11l-2.5 4L17 12H6"/>',
  paste: '<rect x="5" y="5" width="14" height="16" rx="2.5"/><path d="M9 5V3.8h6V5M9 10h6M9 14h6"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1.5a2 2 0 0 0 2-2c0-1.7 1.3-3 3-3H19a2 2 0 0 0 2-2c0-5.5-4-11-9-11Z"/>',
  mask: '<rect x="3" y="4" width="18" height="16" rx="3" stroke-dasharray="3.2 2.6"/><circle cx="12" cy="12" r="4.2"/>',
  pen: '<path d="M4 20l1-4.2L16.2 4.6a2.2 2.2 0 0 1 3.1 3.1L8.1 19 4 20Z"/><path d="M14.4 6.4l3.2 3.2"/>',
  guide: '<path d="M12 6.5C10.3 5.2 8.2 4.5 5.5 4.5H3v13h2.5c2.7 0 4.8.7 6.5 2 1.7-1.3 3.8-2 6.5-2H21v-13h-2.5c-2.7 0-4.8.7-6.5 2Z"/><path d="M12 6.5v13"/>',
};

export function icon(name, cls = '') {
  const body = P[name] || P.info;
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
