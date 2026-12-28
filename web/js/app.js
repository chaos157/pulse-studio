// Pulse Studio entry point: shell chrome, boot sequence, topbar wiring.
import { $, $$, icon, on, emit, toast, api, escapeHtml, clamp } from './util.js';
import {
  state, initStore, setAspect, setCustomAspect, setProjectName, undo, redo, canUndo, canRedo, saveProjectFile,
  newEmptyProject, loadDemoProject, openDataFolder, ASPECTS, debugStore, openProjectFile, aspectLabel,
  saveSettings, cleanupUnusedTracksNow, fileBaseName,
} from './state.js';
import { initPreview } from './preview.js';
import { initLibrary, setLeftTab } from './library.js';
import { initKeyframes } from './keyframes.js';
import { initInspector } from './inspector.js';
import { initTimeline } from './timeline.js';
import { initPreviewGizmo } from './preview-gizmo.js';
import { initMaskEditor } from './mask-editor.js';
import { initGuide, openGuide } from './guide.js';
import { initDownloader } from './downloader.js';
import { initFaceTrack } from './face-track.js';
import { initModals, openRenameProjectModal, openModal, closeModal } from './modals.js';
import { initShortcuts, openShortcutsModal } from './shortcuts.js';
import { openExportModal } from './export-modal.js';
import { initTheme, openThemeModal, findTheme } from './theme.js';
import { initLauncher, openLauncher, openNewProjectDialog, isLauncherOpen } from './launcher.js';
import { makeToggleControl } from './controls.js';

let menuOpen = false;
let saveStatusTimer = 0;

function setBtnContent(el, iconName, label, title) {
  if (!el) return;
  el.innerHTML = `${icon(iconName)}${label ? `<span class="top-btn-label">${label}</span>` : ''}`;
  if (title) el.title = title;
}

function fmtTime(ms) {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch (_) { return ''; }
}

function initChromeIcons() {
  // Topbar
  const undoBtn = $('#top-undo');
  if (undoBtn) { undoBtn.innerHTML = `${icon('undo')}<span class="top-btn-label">Undo</span>`; }
  const redoBtn = $('#top-redo');
  if (redoBtn) { redoBtn.innerHTML = `${icon('redo')}<span class="top-btn-label">Redo</span>`; }
  setBtnContent($('#top-shortcuts'), 'keyboard', 'Shortcuts', 'Keyboard shortcuts & custom actions (F1)');
  setBtnContent($('#top-guide'), 'guide', 'Guide', "Beginner's guide: how Pulse Studio works");
  setBtnContent($('#top-more'), 'more', '', 'Project menu');
  const exp = $('#top-export');
  if (exp) exp.innerHTML = `${icon('export')}<span>Export</span>`;
  const chipIc = $('#project-chip-ic');
  if (chipIc) chipIc.innerHTML = icon('media');
  const emptyIc = $('.preview-empty-ic');
  if (emptyIc) emptyIc.innerHTML = icon('media');

  // Preview transport icons (play button is kept up to date by preview.js)
  const prev = $('#btn-prev-frame');
  if (prev) prev.innerHTML = icon('skipBack');
  const next = $('#btn-next-frame');
  if (next) next.innerHTML = icon('skipForward');
  const loop = $('#btn-loop');
  if (loop) loop.innerHTML = icon('loop');
  const play = $('#btn-play');
  if (play && !play.innerHTML.trim()) play.innerHTML = icon('play');
  const zo = $('#btn-preview-zoom-out');
  if (zo) zo.innerHTML = icon('zoomOut');
  const zi = $('#btn-preview-zoom-in');
  if (zi) zi.innerHTML = icon('zoomIn');

  // Project menu
  const items = {
    save: ['save', 'Save Project (.cpjf) · Ctrl+S'],
    saveAs: ['save', 'Save Project As…'],
    open: ['folder', 'Open Project (.cpjf)…'],
    new: ['plus', 'New Project Setup…'],
    launcher: ['sparkle', 'Launch Center / Recent Projects'],
    rename: ['text', 'Rename Project…'],
    demo: ['sparkle', 'Load Demo Project'],
    export: ['export', 'Export Video…'],
    theme: ['palette', 'Appearance & Themes…'],
    settings: ['sliders', 'Editor Settings…'],
    folder: ['folder', 'Open Data Folder'],
    guide: ['guide', 'Beginner’s Guide'],
    shortcuts: ['keyboard', 'Keyboard Shortcuts…'],
  };
  for (const btn of $$('#project-menu [data-menu]')) {
    const cfg = items[btn.dataset.menu];
    if (cfg) btn.innerHTML = `${icon(cfg[0])}<span>${escapeHtml(cfg[1])}</span>`;
  }

  // Aspect options (presets + typed custom size).
  const sel = $('#project-aspect');
  if (sel) {
    sel.innerHTML = ASPECTS.map((a) => `<option value="${a.id}">${escapeHtml(a.label)} · ${a.width}×${a.height}</option>`).join('')
      + '<option value="custom">Custom…</option>';
  }
}

function updateProjectChrome() {
  if (!state.project) return;
  const name = state.project.name || 'Untitled Project';
  const lbl = $('#project-name-label');
  if (lbl) lbl.textContent = name;
  document.title = `${name} — Pulse Studio`;
  const sel = $('#project-aspect');
  if (sel) {
    const p = state.project;
    const preset = ASPECTS.find((a) => a.id === p.aspect && a.width === p.width && a.height === p.height);
    const customOpt = sel.querySelector('option[value="custom"]');
    if (customOpt) customOpt.textContent = preset ? 'Custom…' : `Custom · ${p.width}×${p.height}`;
    const target = preset ? preset.id : 'custom';
    if (sel.value !== target) sel.value = target;
  }
  const u = $('#top-undo');
  if (u) u.disabled = !canUndo();
  const r = $('#top-redo');
  if (r) r.disabled = !canRedo();
  const chip = $('#project-name-btn');
  if (chip) {
    const p = state.project;
    chip.title = `${p.width}×${p.height} · ${p.fps} fps · Background ${p.background}${state.projectPath ? `\n${state.projectPath}` : '\nNot saved as a .cpjf file yet'}`;
  }
}

function setSaveStatus(mode, text, title = '') {
  const dot = $('#save-dot');
  const label = $('#save-status-text');
  const wrap = $('#save-status');
  if (dot) dot.className = `save-dot save-dot-${mode}`;
  if (label) label.textContent = text;
  if (wrap) wrap.title = title || text;
}

function updateSaveStatusIdle() {
  const file = state.projectPath ? fileBaseName(state.projectPath) : '';
  if (state.lastSavedAt) {
    setSaveStatus('saved', `Saved ${fmtTime(state.lastSavedAt)}${file ? ` · ${file}` : ''}`, state.projectPath ? `Saved to ${state.projectPath}. Autosave keeps saving after every edit.` : 'Project saved to disk. Autosave keeps saving after every edit.');
  } else {
    setSaveStatus('idle', 'Autosave on', state.projectPath ? 'Autosave is on — Ctrl+S saves the .cpjf file.' : 'Autosave is on — press Ctrl+S to save this project as a .cpjf file.');
  }
}

function closeMenu() {
  if (!menuOpen) return;
  menuOpen = false;
  const menu = $('#project-menu');
  if (menu) menu.classList.add('hidden');
  const more = $('#top-more');
  if (more) more.setAttribute('aria-expanded', 'false');
}

function toggleMenu(force) {
  const menu = $('#project-menu');
  if (!menu) return;
  menuOpen = typeof force === 'boolean' ? force : !menuOpen;
  menu.classList.toggle('hidden', !menuOpen);
  const more = $('#top-more');
  if (more) more.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
}

/* ---------------- Custom aspect ratio ---------------- */

function openCustomAspectModal() {
  const p = state.project;
  const wrap = document.createElement('div');
  wrap.className = 'form-stack custom-aspect-form';
  wrap.innerHTML = `
    <div class="np-field">
      <label class="field-label" for="ca-width">Custom width (px)</label>
      <input id="ca-width" class="text-input np-num" type="number" min="16" max="7680" step="1" value="${p ? p.width : 1920}">
    </div>
    <div class="np-field">
      <label class="field-label" for="ca-height">Custom height (px)</label>
      <input id="ca-height" class="text-input np-num" type="number" min="16" max="7680" step="1" value="${p ? p.height : 1080}">
    </div>
    <div class="np-hint">${icon('info')}<span>Type any frame size from 16 to 7680 pixels. The aspect ratio is shown as <strong>Custom · W×H</strong> and the preview, canvas and video export all use these dimensions.</span></div>`;
  const wEl = wrap.querySelector('#ca-width'), hEl = wrap.querySelector('#ca-height');
  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `<button type="button" class="btn btn-ghost" id="ca-cancel">Cancel</button><button type="button" class="btn btn-primary" id="ca-apply">${icon('check')}<span>Apply Size</span></button>`;
  const apply = () => {
    const w = Math.round(Number(wEl.value) || 0), h = Math.round(Number(hEl.value) || 0);
    if (!Number.isFinite(w) || w < 16 || w > 7680 || !Number.isFinite(h) || h < 16 || h > 7680) {
      toast('Enter width and height between 16 and 7680 pixels.', 'error'); return;
    }
    setCustomAspect(w, h);
    closeModal();
    updateProjectChrome();
    toast(`Custom aspect ratio applied · ${Math.round(w)}×${Math.round(h)}`, 'success', 1800);
  };
  foot.querySelector('#ca-cancel').addEventListener('click', () => { closeModal(); updateProjectChrome(); });
  foot.querySelector('#ca-apply').addEventListener('click', apply);
  for (const el of [wEl, hEl]) el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); apply(); } });
  openModal({ title: 'Custom Aspect Ratio', iconName: 'frame', width: 420, subtitle: 'Type your own width and height values.', content: wrap, footer: foot, onClose: () => updateProjectChrome() });
  requestAnimationFrame(() => { wEl.focus(); wEl.select(); });
}

/* ---------------- Editor settings ---------------- */

function openSettingsModal() {
  const wrap = document.createElement('div');
  wrap.className = 'settings-modal';
  const theme = findTheme(state.settings.theme);
  wrap.innerHTML = `
    <section class="settings-sec">
      <div class="settings-sec-title">${icon('palette')}<span>Appearance</span></div>
      <div class="settings-row">
        <div class="settings-row-text"><strong>Theme</strong><span>Current theme: <em>${escapeHtml(theme.name)}</em>. Build and save your own custom themes.</span></div>
        <button type="button" class="btn btn-ghost btn-sm" id="settings-open-theme">${icon('palette')}<span>Customize Themes…</span></button>
      </div>
    </section>
    <section class="settings-sec">
      <div class="settings-sec-title">${icon('layers')}<span>Tracks</span></div>
      <div id="settings-track-toggle"></div>
      <div class="settings-row">
        <div class="settings-row-text"><strong>Delete unused tracks now</strong><span>Removes every empty unlocked custom track and the empty second audio track once. Core tracks (text, adjustment, overlay, main, audio 1) stay.</span></div>
        <button type="button" class="btn btn-ghost btn-sm" id="settings-clean-now">${icon('trash')}<span>Delete Unused Tracks</span></button>
      </div>
      <div class="settings-hint">${icon('info')}<span>When the switch is on, empty custom tracks and the empty second audio track are removed automatically after every edit. Locked tracks and tracks with clips are always kept.</span></div>
    </section>`;
  const toggleHost = wrap.querySelector('#settings-track-toggle');
  toggleHost.appendChild(makeToggleControl({
    label: 'Delete unused tracks automatically',
    getValue: () => !!state.settings.deleteUnusedTracks,
    onChange: async (v) => {
      await saveSettings({ deleteUnusedTracks: !!v });
      if (v) cleanupUnusedTracksNow();
      else toast('Automatic unused-track cleanup turned off', 'info', 1600);
    },
    hint: 'When on, empty unlocked custom tracks and an empty audio 2 track are removed automatically.',
  }));
  wrap.querySelector('#settings-open-theme').addEventListener('click', () => { closeModal(); openThemeModal(); });
  wrap.querySelector('#settings-clean-now').addEventListener('click', () => cleanupUnusedTracksNow());
  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `<button type="button" class="btn btn-primary" id="settings-done">${icon('check')}<span>Done</span></button>`;
  foot.querySelector('#settings-done').addEventListener('click', () => closeModal());
  openModal({ title: 'Editor Settings', iconName: 'sliders', width: 560, subtitle: 'Preferences are saved to settings.json in your Pulse Studio data folder.', content: wrap, footer: foot });
}

async function handleMenuAction(action) {
  closeMenu();
  switch (action) {
    case 'save': await saveProjectFile(); break;
    case 'saveAs': await saveProjectFile({ saveAs: true }); break;
    case 'open': await openProjectFile(null); break;
    case 'rename': openRenameProjectModal(); break;
    case 'new': openNewProjectDialog(); break;
    case 'launcher': openLauncher(); break;
    case 'theme': openThemeModal(); break;
    case 'settings': openSettingsModal(); break;
    case 'demo': loadDemoProject(); break;
    case 'export': openExportModal(); break;
    case 'folder': openDataFolder('data'); break;
    case 'guide': openGuide(); break;
    case 'shortcuts': openShortcutsModal(); break;
    default: break;
  }
}

function bindShell() {
  const onSafe = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };

  onSafe('#top-undo', 'click', () => undo());
  onSafe('#top-redo', 'click', () => redo());
  onSafe('#top-shortcuts', 'click', () => openShortcutsModal());
  onSafe('#top-guide', 'click', () => openGuide());
  onSafe('#top-export', 'click', () => openExportModal());
  onSafe('#project-name-btn', 'click', () => openRenameProjectModal());
  onSafe('#top-more', 'click', (e) => { e.stopPropagation(); toggleMenu(); });

  const menu = $('#project-menu');
  if (menu) {
    menu.addEventListener('click', (e) => {
      const item = e.target.closest('[data-menu]');
      if (item) handleMenuAction(item.dataset.menu);
    });
  }
  document.addEventListener('click', (e) => {
    if (menuOpen && !e.target.closest('.menu-wrap')) closeMenu();
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  const aspect = $('#project-aspect');
  if (aspect) aspect.addEventListener('change', () => {
    if (!state.ready) return;
    if (aspect.value === 'custom') { openCustomAspectModal(); return; }
    setAspect(aspect.value);
    toast(`Project aspect set to ${aspect.value}`);
    updateProjectChrome();
  });

  onSafe('#preview-empty-add', 'click', () => setLeftTab('media'));

  // State-driven chrome updates.
  on('boot', () => { updateProjectChrome(); updateSaveStatusIdle(); });
  on('project-opened', () => { updateProjectChrome(); updateSaveStatusIdle(); });
  on('change', (d) => {
    updateProjectChrome();
    if (!state.ready) return;
    const reason = d && d.reason;
    if (reason === 'load' || reason === 'selection' || reason === 'tab' || reason === 'ui') {
      if (reason === 'load') updateSaveStatusIdle();
      return;
    }
    if (!state.saving) {
      clearTimeout(saveStatusTimer);
      saveStatusTimer = setTimeout(() => {
        if (!state.saving) setSaveStatus('dirty', 'Saving soon…', 'Changes will save automatically in a moment. Ctrl+S saves the .cpjf file.');
      }, 120);
    }
  });
  on('saved', (d) => {
    if (!d) return;
    if (d.saving) {
      setSaveStatus('saving', 'Saving…', 'Writing project to disk…');
    } else if (d.savedAt) {
      const file = state.projectPath ? ` · ${fileBaseName(state.projectPath)}` : '';
      setSaveStatus('saved', `Saved ${fmtTime(d.savedAt)}${file}`, state.projectPath ? `Saved to ${state.projectPath}. Autosave keeps saving after every edit.` : 'Project saved to disk. Autosave keeps saving after every edit.');
    } else {
      updateSaveStatusIdle();
    }
  });
  on('selection', () => updateProjectChrome());
}

function showFatal(err) {
  console.error('[Pulse] startup failed', err);
  const lbl = $('#project-name-label');
  if (lbl) lbl.textContent = 'Startup error';
  setSaveStatus('error', 'Service unavailable');
  toast(`Could not start Pulse Studio: ${err.message || err}`, 'error', 8000);
}

async function start() {
  initChromeIcons();
  bindShell();

  // UI modules register their event listeners before data arrives.
  // The guide goes first: its capture keydown listener must run before every
  // other keydown listener so the editor stays quiet while the tour is open.
  initGuide();
  initPreview();
  initPreviewGizmo();
  initMaskEditor();
  initFaceTrack();
  initLibrary();
  initKeyframes();
  initInspector();
  initTimeline();
  initModals();
  initDownloader();

  window.addEventListener('error', (e) => {
    if (e && (e.error || e.message)) console.error('[Pulse] runtime error', e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('[Pulse] unhandled rejection', e.reason);
  });

  try {
    const boot = await api('/api/bootstrap');
    initShortcuts(boot && boot.shortcuts ? boot.shortcuts : null);
    await initStore(boot || {});
    debugStore();
    initTheme();
    initLauncher();
    emit('ui', { ready: true });
  } catch (err) {
    showFatal(err);
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
