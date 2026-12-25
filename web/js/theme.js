// Theme engine: built-in themes, custom theme saving via /api/settings and a
// live theme editor modal with import/export.
import { $, icon, escapeHtml, toast } from './util.js';
import { state, saveSettings, normalizeSettings } from './state.js';
import { openModal, closeModal } from './modals.js';

export const THEME_COLOR_KEYS = [
  { key: 'bg', label: 'Background', hint: 'App and preview surround colour' },
  { key: 'panel', label: 'Panels', hint: 'Timeline, library and inspector surfaces' },
  { key: 'accent', label: 'Accent', hint: 'Buttons, highlights and active states' },
  { key: 'text', label: 'Text', hint: 'Main text colour' },
];

// The standard theme is Ember: black surfaces with the Pulse Studio logo orange.
// It is listed first so it is also the fallback when no theme is saved.
export const BUILTIN_THEMES = [
  { id: 'ember', name: 'Ember', builtin: true, colors: { bg: '#08090a', panel: '#111214', accent: '#ff5434', text: '#f5f1ee' } },
  { id: 'midnight', name: 'Midnight', builtin: true, colors: { bg: '#07090d', panel: '#10131a', accent: '#5eead4', text: '#e9eef5' } },
  { id: 'ocean', name: 'Ocean', builtin: true, colors: { bg: '#06101c', panel: '#0c1b2e', accent: '#38bdf8', text: '#e6f2ff' } },
  { id: 'violet', name: 'Violet', builtin: true, colors: { bg: '#0c0918', panel: '#16112a', accent: '#a78bfa', text: '#efeaff' } },
  { id: 'daylight', name: 'Daylight', builtin: true, colors: { bg: '#eef2f7', panel: '#ffffff', accent: '#0d9488', text: '#172030' } },
];

export const DEFAULT_THEME_ID = BUILTIN_THEMES[0].id;

const HEX = /^#[0-9a-f]{6}$/i;

function rgb(hex) {
  const h = HEX.test(String(hex || '')) ? hex.slice(1) : '000000';
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function toHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
function mix(a, b, t) {
  const A = rgb(a), B = rgb(b);
  return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}
function alpha(hex, a) {
  const [r, g, b] = rgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}
function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastRatio(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
const INK_DARK = '#140b07';
const INK_LIGHT = '#ffffff';
function sanitizeColors(c) {
  const src = c && typeof c === 'object' ? c : {};
  const d = BUILTIN_THEMES[0].colors;
  return {
    bg: HEX.test(src.bg || '') ? src.bg.toLowerCase() : d.bg,
    panel: HEX.test(src.panel || '') ? src.panel.toLowerCase() : d.panel,
    accent: HEX.test(src.accent || '') ? src.accent.toLowerCase() : d.accent,
    text: HEX.test(src.text || '') ? src.text.toLowerCase() : d.text,
  };
}

export function allThemes() {
  const custom = ((state.settings && state.settings.customThemes) || []).map((t) => ({ id: t.id, name: t.name, colors: sanitizeColors(t.colors), builtin: false }));
  return [...BUILTIN_THEMES, ...custom];
}

export function findTheme(id) {
  return allThemes().find((t) => t.id === id) || BUILTIN_THEMES[0];
}

/** Apply a set of {bg,panel,accent,text} colours as CSS tokens. */
export function applyThemeColors(rawColors, themeId = null) {
  const c = sanitizeColors(rawColors);
  const root = document.documentElement;
  const light = luminance(c.bg) > 0.42;
  const set = (k, v) => root.style.setProperty(k, v);
  set('--bg', c.bg);
  set('--bg-2', mix(c.bg, c.panel, 0.4));
  set('--panel', c.panel);
  set('--panel-2', mix(c.panel, c.text, 0.045));
  set('--panel-3', mix(c.panel, c.text, 0.085));
  set('--raise', mix(c.panel, c.text, 0.12));
  set('--border', alpha(c.text, 0.09));
  set('--border-2', alpha(c.text, 0.15));
  set('--border-strong', alpha(c.text, 0.24));
  set('--text', c.text);
  set('--text-2', mix(c.text, c.panel, 0.26));
  set('--muted', mix(c.text, c.panel, 0.44));
  set('--muted-2', mix(c.text, c.panel, 0.58));
  const [ar, ag, ab] = rgb(c.accent);
  set('--accent-rgb', `${ar}, ${ag}, ${ab}`);
  set('--accent', c.accent);
  // accent-2 is a lighter tint of the accent so every theme (and custom theme) keeps its hue family.
  set('--accent-2', mix(c.accent, '#ffffff', 0.3));
  set('--accent-strong', mix(c.accent, '#000000', 0.2));
  set('--accent-soft', alpha(c.accent, light ? 0.16 : 0.14));
  // Text on accent-coloured buttons: pick whichever ink has the higher contrast.
  set('--accent-ink', contrastRatio(c.accent, INK_LIGHT) >= contrastRatio(c.accent, INK_DARK) ? INK_LIGHT : INK_DARK);
  set('--shadow', `0 10px 30px ${alpha(light ? '#120c09' : '#000000', light ? 0.16 : 0.45)}`);
  set('--shadow-lg', `0 24px 64px ${alpha(light ? '#120c09' : '#000000', light ? 0.22 : 0.6)}`);
  root.setAttribute('data-theme-mode', light ? 'light' : 'dark');
  if (themeId) root.setAttribute('data-theme', themeId);
  root.style.colorScheme = light ? 'light' : 'dark';
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', light ? 'light dark' : 'dark');
}

export function applyTheme() {
  const theme = findTheme(state.settings && state.settings.theme);
  applyThemeColors(theme.colors, theme.id);
  return theme;
}

export async function setTheme(id) {
  if (!findTheme(id)) return false;
  await saveSettings({ theme: id }, { silent: true });
  applyTheme();
  return true;
}

export async function saveCustomTheme(input = {}) {
  const colors = sanitizeColors(input.colors);
  const name = String(input.name || 'My Theme').trim().slice(0, 40) || 'My Theme';
  const customThemes = ((state.settings.customThemes || []).map((t) => ({ ...t, colors: sanitizeColors(t.colors) })));
  let id = input.id;
  const at = id ? customThemes.findIndex((t) => t.id === id) : -1;
  if (at >= 0) {
    customThemes[at] = { id, name, colors };
  } else {
    id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    customThemes.push({ id, name, colors });
  }
  await saveSettings({ customThemes, theme: id, ...(input.activate === false ? {} : { theme: id }) }, { silent: true });
  state.settings = normalizeSettings(state.settings);
  applyTheme();
  return id;
}

export async function deleteCustomTheme(id) {
  const customThemes = (state.settings.customThemes || []).filter((t) => t.id !== id).map((t) => ({ ...t, colors: sanitizeColors(t.colors) }));
  const theme = state.settings.theme === id ? DEFAULT_THEME_ID : state.settings.theme;
  await saveSettings({ customThemes, theme }, { silent: true });
  applyTheme();
  return true;
}

function parseImportedThemes(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch (_) { return []; }
  }
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.themes) ? data.themes : (data && data.colors ? [data] : []));
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || !item.colors) continue;
    const colors = sanitizeColors(item.colors);
    const name = String(item.name || 'Imported Theme').trim().slice(0, 40) || 'Imported Theme';
    if (!HEX.test(item.colors.bg || '') || !HEX.test(item.colors.panel || '') || !HEX.test(item.colors.accent || '') || !HEX.test(item.colors.text || '')) continue;
    out.push({ name, colors });
  }
  return out;
}

/** Live theme editor: pick built-in/custom themes, tune colours, save, export and import. */
export function openThemeModal() {
  const wrap = document.createElement('div');
  wrap.className = 'theme-modal';
  let gridEl, nameInput, updateBtn, saveNewBtn, deleteBtn, previewNote, exportBtn, importBtn, importFile, colors = {};
  let selectedId = state.settings.theme || DEFAULT_THEME_ID;
  let liveChanged = false;

  const getSelected = () => findTheme(selectedId);

  function syncPickers() {
    const theme = getSelected();
    if (!liveChanged) colors = { ...theme.colors };
    for (const k of THEME_COLOR_KEYS) {
      const inp = wrap.querySelector(`[data-theme-color="${k.key}"]`);
      if (inp && document.activeElement !== inp) inp.value = colors[k.key];
      const txt = wrap.querySelector(`[data-theme-hex="${k.key}"]`);
      if (txt) txt.value = colors[k.key];
    }
    if (nameInput && document.activeElement !== nameInput) nameInput.value = theme.builtin ? `${theme.name} Custom` : theme.name;
    if (updateBtn) {
      updateBtn.disabled = !!theme.builtin;
      updateBtn.innerHTML = `${icon('save')}<span>${theme.builtin ? 'Built-in Theme (Save as New)' : 'Save Changes'}</span>`;
      updateBtn.title = theme.builtin ? 'Built-in themes are read-only. Use Save as New Theme.' : 'Update this custom theme with the picked colours.';
    }
    if (saveNewBtn) saveNewBtn.disabled = false;
    if (deleteBtn) deleteBtn.disabled = !!theme.builtin;
    if (previewNote) {
      previewNote.textContent = liveChanged ? 'Live preview active — not saved yet. Click Save Changes or Save as New Theme.' : (theme.builtin ? 'Built-in theme — edit the colours to create your own copy.' : 'Saved custom theme.');
      previewNote.classList.toggle('changed', liveChanged);
    }
    for (const card of gridEl.querySelectorAll('.theme-card')) card.classList.toggle('active', card.dataset.themeId === selectedId);
  }

  async function refreshGrid() {
    gridEl.innerHTML = '';
    for (const theme of allThemes()) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `theme-card${theme.id === selectedId ? ' active' : ''}`;
      card.dataset.themeId = theme.id;
      card.title = `Apply ${theme.name}`;
      card.innerHTML = `
        <span class="theme-swatch" style="background:${theme.colors.bg};border-color:${alpha(theme.colors.text, 0.16)}">
          <span class="theme-swatch-panel" style="background:${theme.colors.panel}"></span>
          <span class="theme-swatch-accent" style="background:${theme.colors.accent}"></span>
          <span class="theme-swatch-text" style="background:${theme.colors.text}"></span>
        </span>
        <span class="theme-card-name">${escapeHtml(theme.name)}</span>
        <span class="theme-card-tag">${theme.builtin ? 'Built-in' : 'Custom'}</span>`;
      card.addEventListener('click', async () => {
        selectedId = theme.id;
        liveChanged = false;
        await setTheme(theme.id);
        colors = { ...theme.colors };
        await refreshGrid();
        syncPickers();
        toast(`Theme “${theme.name}” applied`, 'success', 1300);
      });
      gridEl.appendChild(card);
    }
  }

  wrap.innerHTML = `
    <div class="theme-section-title">${icon('palette')}<span>Themes</span><span class="theme-section-hint">Click a theme to apply it instantly. Custom themes are saved to your settings file.</span></div>
    <div class="theme-grid"></div>
    <div class="theme-editor">
      <div class="theme-section-title">${icon('sliders')}<span>Customize</span></div>
      <div class="theme-colors">
        ${THEME_COLOR_KEYS.map((k) => `
          <label class="theme-color-row" title="${escapeHtml(k.hint)}">
            <span class="theme-color-label">${escapeHtml(k.label)}</span>
            <input type="color" class="color-swatch" data-theme-color="${k.key}" value="${BUILTIN_THEMES[0].colors[k.key]}" aria-label="${escapeHtml(k.label)} colour picker">
            <input type="text" class="text-input color-hex theme-hex" data-theme-hex="${k.key}" maxlength="7" spellcheck="false" value="${BUILTIN_THEMES[0].colors[k.key]}" aria-label="${escapeHtml(k.label)} hex value">
          </label>`).join('')}
      </div>
      <div class="theme-name-row">
        <label class="field-label" for="theme-name-input">Theme name</label>
        <input id="theme-name-input" class="text-input" type="text" maxlength="40" spellcheck="false" placeholder="My Theme">
      </div>
      <div class="theme-actions">
        <button type="button" class="btn btn-primary btn-sm" id="theme-save-update">${icon('save')}<span>Save Changes</span></button>
        <button type="button" class="btn btn-ghost btn-sm" id="theme-save-new">${icon('plus')}<span>Save as New Theme</span></button>
        <button type="button" class="btn btn-ghost btn-sm danger-text" id="theme-delete">${icon('trash')}<span>Delete Custom Theme</span></button>
      </div>
      <div class="theme-preview-note" id="theme-preview-note"></div>
      <div class="theme-transfer">
        <button type="button" class="btn btn-ghost btn-sm" id="theme-export">${icon('export')}<span>Export Custom Themes</span></button>
        <button type="button" class="btn btn-ghost btn-sm" id="theme-import">${icon('folder')}<span>Import Themes</span></button>
        <input type="file" id="theme-import-file" accept=".json,application/json" class="hidden">
      </div>
    </div>`;

  gridEl = wrap.querySelector('.theme-grid');
  nameInput = wrap.querySelector('#theme-name-input');
  updateBtn = wrap.querySelector('#theme-save-update');
  saveNewBtn = wrap.querySelector('#theme-save-new');
  deleteBtn = wrap.querySelector('#theme-delete');
  previewNote = wrap.querySelector('#theme-preview-note');
  exportBtn = wrap.querySelector('#theme-export');
  importBtn = wrap.querySelector('#theme-import');
  importFile = wrap.querySelector('#theme-import-file');

  function setColor(key, value) {
    if (!HEX.test(value || '')) return;
    colors = { ...colors, [key]: value.toLowerCase() };
    liveChanged = true;
    applyThemeColors(colors, selectedId);
    syncPickers();
  }

  for (const k of THEME_COLOR_KEYS) {
    const picker = wrap.querySelector(`[data-theme-color="${k.key}"]`);
    const hex = wrap.querySelector(`[data-theme-hex="${k.key}"]`);
    picker.addEventListener('input', () => setColor(k.key, picker.value));
    hex.addEventListener('input', () => {
      let v = hex.value.trim();
      if (!v.startsWith('#')) v = '#' + v;
      if (HEX.test(v)) setColor(k.key, v);
    });
    hex.addEventListener('blur', () => { hex.value = colors[k.key] || ''; });
    hex.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') hex.blur(); });
  }

  async function createTheme(activate = true) {
    const name = (nameInput.value || '').trim() || `My Theme ${((state.settings.customThemes || []).length + 1)}`;
    const existing = getSelected();
    if (!existing.builtin && (state.settings.customThemes || []).some((t) => t.name.toLowerCase() === name.toLowerCase() && t.id !== existing.id)) {
      toast('A custom theme already uses that name. Pick another name.', 'info');
      nameInput.focus();
      return;
    }
    const id = await saveCustomTheme({ name, colors, activate: true });
    await saveSettings({ theme: id }, { silent: true });
    state.settings = normalizeSettings(state.settings);
    selectedId = id;
    liveChanged = false;
    colors = { ...colors };
    await refreshGrid();
    syncPickers();
    toast(`Theme “${name}” saved`, 'success', 1800);
  }

  updateBtn.addEventListener('click', async () => {
    const theme = getSelected();
    if (theme.builtin) { await createTheme(true); return; }
    await saveCustomTheme({ id: theme.id, name: (nameInput.value || theme.name).trim() || theme.name, colors });
    liveChanged = false;
    selectedId = theme.id;
    await refreshGrid();
    syncPickers();
    toast(`Theme “${(nameInput.value || theme.name).trim() || theme.name}” updated`, 'success', 1700);
  });
  saveNewBtn.addEventListener('click', () => createTheme(true));
  deleteBtn.addEventListener('click', async () => {
    const theme = getSelected();
    if (theme.builtin) return;
    await deleteCustomTheme(theme.id);
    selectedId = state.settings.theme || DEFAULT_THEME_ID;
    liveChanged = false;
    colors = { ...findTheme(selectedId).colors };
    await refreshGrid();
    syncPickers();
    toast(`Custom theme “${theme.name}” deleted`, 'info', 1700);
  });
  nameInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); updateBtn.click(); } });

  exportBtn.addEventListener('click', () => {
    // 'cutflow.themes' is the existing theme-file format id, kept so older theme exports still import.
    const payload = { format: 'cutflow.themes', version: 1, exportedAt: new Date().toISOString(), themes: (state.settings.customThemes || []).map((t) => ({ name: t.name, colors: sanitizeColors(t.colors) })) };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pulse-themes.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    const count = payload.themes.length;
    toast(count ? `Exported ${count} custom theme${count === 1 ? '' : 's'} to pulse-themes.json` : 'No custom themes to export yet — exported an empty theme file.', count ? 'success' : 'info', 2400);
  });
  importBtn.addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files && importFile.files[0];
    importFile.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const list = parseImportedThemes(text);
      if (!list.length) { toast('No valid themes found in that file.', 'error'); return; }
      const customThemes = (state.settings.customThemes || []).map((t) => ({ ...t, colors: sanitizeColors(t.colors) }));
      for (const item of list) {
        const exists = customThemes.findIndex((t) => t.name.toLowerCase() === item.name.toLowerCase());
        if (exists >= 0) { customThemes[exists] = { ...customThemes[exists], colors: item.colors, name: item.name }; }
        else customThemes.push({ id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: item.name, colors: item.colors });
      }
      await saveSettings({ customThemes }, { silent: true });
      state.settings = normalizeSettings(state.settings);
      selectedId = customThemes[customThemes.length - 1].id;
      liveChanged = false;
      colors = { ...customThemes[customThemes.length - 1].colors };
      await refreshGrid();
      syncPickers();
      toast(`Imported ${list.length} theme${list.length === 1 ? '' : 's'}`, 'success', 1800);
    } catch (err) {
      toast(`Could not import themes: ${err.message}`, 'error', 4000);
    }
  });

  const m = openModal({
    title: 'Appearance & Themes', iconName: 'palette', width: 660,
    subtitle: 'Customize the look of Pulse Studio. Themes are saved automatically to your data folder.',
    content: wrap,
    className: 'theme-dialog',
    onClose: () => { applyTheme(); },
  });
  void m;
  (async () => {
    colors = { ...getSelected().colors };
    await refreshGrid();
    syncPickers();
  })();
  return { close: closeModal };
}

// Apply the saved theme as soon as this module loads, and again on settings updates.
applyTheme();
export function initTheme() {
  applyTheme();
}
