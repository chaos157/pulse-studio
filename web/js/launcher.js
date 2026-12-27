// Launch screen: 10 recent projects, Create New Project setup dialog and
// native .cpjf Open Project picker. Shown on every app launch.
import { $, icon, escapeHtml, toast, on, emit } from './util.js';
import {
  state, ASPECTS, openProjectFile, createNewProject, refreshRecents, fileBaseName, listMediaFolders, cleanFolderName, setMediaFolder,
} from './state.js';
import { openModal, closeModal, isModalOpen } from './modals.js';
import { openGuide } from './guide.js';

let root = null;
let visible = false;
let busy = false;

export function isLauncherOpen() { return visible; }

function fmtAgo(ms) {
  const t = Number(ms) || 0;
  if (!t) return 'Unknown time';
  const diff = Math.max(0, Date.now() - t);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const d = Math.floor(hr / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  try { return new Date(t).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }); } catch (_) { return 'Unknown time'; }
}

function fmtDate(ms) {
  try { return new Date(Number(ms) || Date.now()).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; }
}

function setBusy(v, msg = '') {
  busy = v;
  root.classList.toggle('is-busy', v);
  const status = root.querySelector('.launcher-busy');
  if (status) status.innerHTML = v ? `<span class="spinner"></span><span>${escapeHtml(msg || 'Working…')}</span>` : '';
  for (const b of root.querySelectorAll('button')) b.disabled = v;
}

function renderRecents() {
  const list = root.querySelector('.launcher-recents-list');
  if (!list) return;
  const recents = Array.isArray(state.recents) ? state.recents.slice(0, 10) : [];
  const countEl = root.querySelector('.launcher-recents-count');
  if (countEl) countEl.textContent = `${recents.length} / 10`;
  if (!recents.length) {
    list.innerHTML = `<div class="launcher-empty">
      <span class="launcher-empty-ic">${icon('folder')}</span>
      <strong>No recent projects yet</strong>
      <span>Create a new project or open a <code>.cpjf</code> project file. Your 10 most recent projects will appear here.</span>
    </div>`;
    return;
  }
  list.innerHTML = '';
  recents.slice(0, 10).forEach((r, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'recent-card';
    btn.title = `Open ${r.path || r.name}`;
    const name = r.name || 'Untitled Project';
    const size = r.width && r.height ? `${r.width}×${r.height}` : '';
    const fps = r.fps ? `${r.fps} fps` : '';
    btn.innerHTML = `
      <span class="recent-index">${String(i + 1).padStart(2, '0')}</span>
      <span class="recent-main">
        <span class="recent-name">${escapeHtml(name)}</span>
        <span class="recent-path" title="${escapeHtml(r.path || '')}">${escapeHtml(r.path || '')}</span>
      </span>
      <span class="recent-meta">
        <span class="recent-time">${escapeHtml(fmtAgo(r.savedAt || r.openedAt))}</span>
        <span class="recent-stats">${escapeHtml([size, fps].filter(Boolean).join(' · '))}</span>
      </span>
      <span class="recent-go">${icon('chevronRight')}</span>`;
    btn.addEventListener('click', () => openRecent(r));
    list.appendChild(btn);
  });
}

async function openRecent(r) {
  if (busy) return;
  if (!r || !r.path) return;
  setBusy(true, `Opening “${r.name || fileBaseName(r.path)}”…`);
  const res = await openProjectFile(r.path);
  if (!res) {
    setBusy(false);
    await refreshRecents();
    renderRecents();
    return;
  }
  setBusy(false);
  hideLauncher();
}

function buildNewProjectModal() {
  const wrap = document.createElement('div');
  wrap.className = 'np-form';
  const aspectOptions = [...ASPECTS.map((a) => `<option value="${a.id}">${escapeHtml(a.label)} · ${a.width}×${a.height}</option>`), '<option value="custom">Custom…</option>'].join('');
  wrap.innerHTML = `
    <div class="np-field">
      <label class="field-label" for="np-name">Project name</label>
      <input id="np-name" class="text-input" type="text" maxlength="60" spellcheck="false" value="Untitled Project" placeholder="My New Project">
    </div>
    <div class="np-grid">
      <div class="np-field">
        <label class="field-label" for="np-aspect">Aspect ratio</label>
        <select id="np-aspect" class="text-input select-input">${aspectOptions}</select>
      </div>
      <div class="np-field">
        <label class="field-label" for="np-fps">Frame rate (fps)</label>
        <div class="np-inline">
          <select id="np-fps-preset" class="text-input select-input">
            <option value="24">24 · Cinema</option>
            <option value="25">25 · PAL</option>
            <option value="30" selected>30 · Standard</option>
            <option value="50">50 · Smooth</option>
            <option value="60">60 · High frame rate</option>
            <option value="custom">Custom…</option>
          </select>
          <input id="np-fps" class="text-input np-num hidden" type="number" min="1" max="120" step="0.01" value="30" aria-label="Custom frame rate">
        </div>
      </div>
      <div class="np-field">
        <label class="field-label" for="np-width">Width (px)</label>
        <input id="np-width" class="text-input np-num" type="number" min="16" max="7680" step="1" value="1920">
      </div>
      <div class="np-field">
        <label class="field-label" for="np-height">Height (px)</label>
        <input id="np-height" class="text-input np-num" type="number" min="16" max="7680" step="1" value="1080">
      </div>
      <div class="np-field">
        <label class="field-label" for="np-bg">Background colour</label>
        <div class="np-bg-row">
          <input id="np-bg-picker" type="color" class="color-swatch" value="#07090d" aria-label="Background colour picker">
          <input id="np-bg" class="text-input color-hex" type="text" maxlength="7" spellcheck="false" value="#07090d" aria-label="Background colour hex">
        </div>
      </div>
      <div class="np-field">
        <span class="field-label">Summary</span>
        <div class="np-summary" id="np-summary">1920 × 1080 · 30 fps · 16:9</div>
      </div>
    </div>
    <label class="np-check"><input type="checkbox" id="np-keep-media" checked> <span>Keep my current media pool in this new project (media files stay available in the Media tab)</span></label>
    <div class="np-hint">${icon('info')}<span>You can change the frame size, frame rate and background later from the project setup. Save the new project with <kbd>Ctrl</kbd>+<kbd>S</kbd> to write its <code>.cpjf</code> file.</span></div>`;

  const nameEl = wrap.querySelector('#np-name');
  const aspectEl = wrap.querySelector('#np-aspect');
  const fpsPreset = wrap.querySelector('#np-fps-preset');
  const fpsEl = wrap.querySelector('#np-fps');
  const widthEl = wrap.querySelector('#np-width');
  const heightEl = wrap.querySelector('#np-height');
  const bgPicker = wrap.querySelector('#np-bg-picker');
  const bgHex = wrap.querySelector('#np-bg');
  const summary = wrap.querySelector('#np-summary');
  const keepMedia = wrap.querySelector('#np-keep-media');
  let aspectMode = '16:9';

  function updateSummary() {
    const w = Math.round(Number(widthEl.value) || 0), h = Math.round(Number(heightEl.value) || 0);
    const fps = Number(fpsEl.value) || 0;
    const ratio = aspectMode === 'custom' ? 'Custom' : aspectEl.options[aspectEl.selectedIndex]?.textContent.split(' · ')[0] || aspectMode;
    summary.textContent = `${w || '—'} × ${h || '—'} · ${fps || '—'} fps · ${ratio}`;
  }
  function applyAspect() {
    const id = aspectEl.value;
    if (id === 'custom') {
      aspectMode = 'custom';
      widthEl.disabled = false; heightEl.disabled = false;
    } else {
      const a = ASPECTS.find((x) => x.id === id);
      if (a) {
        aspectMode = a.id;
        widthEl.value = String(a.width);
        heightEl.value = String(a.height);
        widthEl.disabled = true; heightEl.disabled = true;
      }
    }
    updateSummary();
  }
  aspectEl.addEventListener('change', applyAspect);
  [widthEl, heightEl, fpsEl].forEach((el) => el.addEventListener('input', updateSummary));
  fpsPreset.addEventListener('change', () => {
    if (fpsPreset.value === 'custom') {
      fpsEl.classList.remove('hidden');
      fpsEl.focus(); fpsEl.select();
    } else {
      fpsEl.classList.add('hidden');
      fpsEl.value = fpsPreset.value;
    }
    updateSummary();
  });
  bgPicker.addEventListener('input', () => { bgHex.value = bgPicker.value; });
  bgHex.addEventListener('input', () => { const v = bgHex.value.trim(); if (/^#[0-9a-f]{6}$/i.test(v)) bgPicker.value = v.toLowerCase(); });
  bgHex.addEventListener('blur', () => { if (!/^#[0-9a-f]{6}$/i.test(bgHex.value.trim())) bgHex.value = bgPicker.value; });
  [nameEl, bgHex].forEach((el) => el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); wrap.closest('.modal')?.querySelector('#np-create')?.click(); } }));
  applyAspect();

  const foot = document.createElement('div');
  foot.className = 'modal-actions np-actions';
  foot.innerHTML = `<button type="button" class="btn btn-ghost" id="np-back">Back</button><button type="button" class="btn btn-primary" id="np-create">${icon('plus')}<span>Create Project</span></button>`;
  const createBtn = foot.querySelector('#np-create');
  foot.querySelector('#np-back').addEventListener('click', () => closeModal());
  createBtn.addEventListener('click', () => {
    const w = Math.round(Number(widthEl.value) || 0);
    const h = Math.round(Number(heightEl.value) || 0);
    const fps = Number(fpsEl.value);
    if (!Number.isFinite(w) || w < 16 || w > 7680 || !Number.isFinite(h) || h < 16 || h > 7680) {
      toast('Enter a width and height between 16 and 7680 pixels.', 'error'); return;
    }
    if (!Number.isFinite(fps) || fps < 1 || fps > 120) { toast('Enter a frame rate between 1 and 120 fps.', 'error'); return; }
    const bg = /^#[0-9a-f]{6}$/i.test(bgHex.value.trim()) ? bgHex.value.trim().toLowerCase() : bgPicker.value;
    const aspect = aspectMode === 'custom' ? (ASPECTS.find((a) => a.width === w && a.height === h)?.id || 'custom') : aspectMode;
    // Keep the current media pool available unless the user opts out.
    const keep = keepMedia.checked;
    if (!keep) state.media = [];
    createNewProject({ name: nameEl.value, aspect, width: w, height: h, fps, background: bg });
    if (!keep) emit('media', { media: state.media });
    closeModal();
    hideLauncher();
    toast(`New project “${state.project.name}” created · ${w}×${h} @ ${fps} fps`, 'success', 2400);
  });
  wrap.querySelector('#np-name').focus();
  wrap.querySelector('#np-name').select();
  return { content: wrap, footer: foot };
}

export function openNewProjectDialog() {
  closeContextMenuSafe();
  const { content, footer } = buildNewProjectModal();
  openModal({
    title: 'Create New Project', iconName: 'plus', width: 600,
    subtitle: 'Set up the aspect ratio, resolution, frame rate, background colour and name.',
    content, footer, className: 'new-project-dialog',
  });
}

function closeContextMenuSafe() {
  try { import('./context-menu.js').then((m) => m.closeContextMenu()); } catch (_) { /* ignore */ }
}

async function handleOpenProject() {
  if (busy) return;
  setBusy(true, 'Choose a .cpjf project file…');
  try {
    const res = await openProjectFile(null);
    setBusy(false);
    if (res) hideLauncher();
    else { renderRecents(); }
  } catch (_) { setBusy(false); }
}

export function openLauncher() {
  if (!root) return;
  visible = true;
  root.classList.remove('hidden');
  document.body.classList.add('launcher-open');
  const app = $('#app');
  if (app) app.classList.add('launcher-blur');
  renderRecents();
  refreshRecents().then(renderRecents);
  requestAnimationFrame(() => root.classList.add('show'));
}

export function hideLauncher() {
  if (!root || !visible) return;
  visible = false;
  root.classList.remove('show');
  document.body.classList.remove('launcher-open');
  const app = $('#app');
  if (app) app.classList.remove('launcher-blur');
  setTimeout(() => { if (!visible && root) root.classList.add('hidden'); }, 260);
  closeContextMenuSafe();
}

function bindRoot() {
  root = $('#launcher-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'launcher-root';
    document.body.appendChild(root);
  }
  root.innerHTML = `
    <div class="launcher-bg" aria-hidden="true"><span class="launcher-orb orb-a"></span><span class="launcher-orb orb-b"></span><span class="launcher-grid"></span></div>
    <div class="launcher-shell" role="dialog" aria-modal="true" aria-label="Pulse Studio launcher">
      <header class="launcher-head">
        <div class="launcher-brand">
          <span class="launcher-logo" aria-hidden="true">
            <svg viewBox="280 312 464 400" width="40" height="35" fill="none">
              <path d="M406 340 H308 V439 M617 340 H715 V439 M406 683 H308 V583 M617 683 H715 V583" stroke="#ffffff" stroke-width="20" stroke-linecap="butt" stroke-linejoin="miter" />
              <path d="M306 512 H392 L424 448 L458 574 L510 368 L512 655 L564 448 L599 575 L628 512 H717" stroke="#ff5434" stroke-width="16" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <div class="launcher-title"><strong>Pulse <em>Studio</em></strong><span>Launch Center</span></div>
        </div>
        <div class="launcher-head-right">
          <span class="launcher-version">${escapeHtml(state.version ? `v${state.version} Beta` : '')}</span>
          <button type="button" class="btn btn-ghost btn-sm launcher-continue" id="launcher-continue">Continue to editor ${icon('chevronRight')}</button>
        </div>
      </header>
      <div class="launcher-body">
        <section class="launcher-recent" aria-label="Recent projects">
          <div class="launcher-section-head">
            <div><strong>Recent Projects</strong><span>Pick up where you left off — last 10 opened <code>.cpjf</code> files</span></div>
            <span class="launcher-recents-count">0 / 10</span>
          </div>
          <div class="launcher-recents-list"></div>
        </section>
        <aside class="launcher-side">
          <div class="launcher-welcome">
            <span class="launcher-kicker">Welcome back</span>
            <h1>What are we<br>editing today?</h1>
            <p>Start fresh with your own frame size, frame rate and background — or open an existing Pulse Studio project file.</p>
          </div>
          <div class="launcher-actions">
            <button type="button" class="launcher-action launcher-action-primary" id="launcher-new">
              <span class="launcher-action-ic">${icon('plus')}</span>
              <span class="launcher-action-text"><strong>Create New Project</strong><span>Set aspect ratio, resolution, fps and background colour</span></span>
              ${icon('chevronRight')}
            </button>
            <button type="button" class="launcher-action" id="launcher-open">
              <span class="launcher-action-ic">${icon('folder')}</span>
              <span class="launcher-action-text"><strong>Open Project</strong><span>Choose a <code>.cpjf</code> project file from disk</span></span>
              ${icon('chevronRight')}
            </button>
            <button type="button" class="launcher-action" id="launcher-guide">
              <span class="launcher-action-ic">${icon('guide')}</span>
              <span class="launcher-action-text"><strong>New here? Take the guided tour</strong><span>See how the editor is laid out and how to make your first video</span></span>
              ${icon('chevronRight')}
            </button>
          </div>
          <div class="launcher-busy" aria-live="polite"></div>
          <div class="launcher-foot">
            ${icon('info')}<span>Click a recent project card to open it. <kbd>Ctrl</kbd>+<kbd>S</kbd> inside the editor always saves your work as a <code>.cpjf</code> file.</span>
          </div>
        </aside>
      </div>
    </div>`;
  root.querySelector('#launcher-new').addEventListener('click', openNewProjectDialog);
  root.querySelector('#launcher-open').addEventListener('click', handleOpenProject);
  root.querySelector('#launcher-continue').addEventListener('click', hideLauncher);
  root.querySelector('#launcher-guide').addEventListener('click', () => { hideLauncher(); openGuide(); });
  root.addEventListener('contextmenu', (e) => e.preventDefault());
}

export function initLauncher() {
  bindRoot();
  on('recents', () => { if (visible) renderRecents(); });
  on('project-opened', () => { if (visible) hideLauncher(); });
  openLauncher();
}
