// Modal dialogs: generic modal host, save preset workflow, replace media picker, rename project.
import { $, $$, clamp, escapeHtml, round, fmtDur, icon, toast } from './util.js';
import {
  state, getClip, getClipTrack, getAsset, replaceClipMedia, importMediaPick, setProjectName,
  buildEffectPreset, buildKeyframesPreset, buildVideoPreset, saveLookPreset,
} from './state.js';
import { effectById } from './effects.js';
import { pathInfo } from './keyframes.js';

let activeModal = null;

export function isModalOpen() {
  return !!activeModal;
}

export function closeModal() {
  if (!activeModal) return;
  const m = activeModal;
  activeModal = null;
  m.backdrop.classList.remove('show');
  setTimeout(() => m.backdrop.remove(), 180);
  if (typeof m.onClose === 'function') m.onClose();
}

/**
 * Open a modal dialog.
 * opts: { title, iconName, subtitle, width, content (Node|string), footer (Node), onClose, className }
 */
export function openModal(opts = {}) {
  closeModal();
  const host = $('#modal-root') || document.body;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const modal = document.createElement('div');
  modal.className = `modal ${opts.className || ''}`;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.style.setProperty('--modal-w', `${opts.width || 520}px`);
  modal.innerHTML = `
    <div class="modal-head">
      <div class="modal-title-wrap">
        <span class="modal-icon">${icon(opts.iconName || 'sparkle')}</span>
        <div class="modal-title-text">
          <div class="modal-title">${escapeHtml(opts.title || '')}</div>
          ${opts.subtitle ? `<div class="modal-subtitle">${escapeHtml(opts.subtitle)}</div>` : ''}
        </div>
      </div>
      <button type="button" class="icon-btn modal-close-btn" title="Close (Esc)" aria-label="Close dialog">${icon('close')}</button>
    </div>
    <div class="modal-body"></div>
    <div class="modal-foot"></div>`;
  const body = modal.querySelector('.modal-body');
  if (typeof opts.content === 'string') body.innerHTML = opts.content;
  else if (opts.content) body.appendChild(opts.content);
  const foot = modal.querySelector('.modal-foot');
  if (opts.footer) foot.appendChild(opts.footer);
  else foot.classList.add('hidden');
  backdrop.appendChild(modal);
  host.appendChild(backdrop);

  modal.querySelector('.modal-close-btn').addEventListener('click', () => closeModal());
  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) closeModal(); });

  let closed = false;
  const rec = { backdrop, modal, body, close: () => closeModal(), onClose: opts.onClose };
  activeModal = rec;
  void closed;
  requestAnimationFrame(() => backdrop.classList.add('show'));
  return rec;
}

export function initModals() {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeModal) {
      if (document.body.classList.contains('capturing-shortcut')) return;
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    }
  }, true);
}

/* ---------------- Rename project ---------------- */

export function openRenameProjectModal() {
  if (!state.project) return;
  const wrap = document.createElement('div');
  wrap.className = 'form-stack';
  wrap.innerHTML = `<label class="field-label" for="rename-project-input">Project name</label>
    <input id="rename-project-input" class="text-input" type="text" maxlength="60" spellcheck="false" value="${escapeHtml(state.project.name || '')}">`;
  const input = wrap.querySelector('input');
  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `<button type="button" class="btn btn-ghost" id="rename-cancel">Cancel</button><button type="button" class="btn btn-primary" id="rename-save">${icon('check')}<span>Save Name</span></button>`;
  const save = () => {
    setProjectName(input.value);
    closeModal();
    toast('Project renamed');
  };
  foot.querySelector('#rename-cancel').addEventListener('click', () => closeModal());
  foot.querySelector('#rename-save').addEventListener('click', save);
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); save(); } });
  const m = openModal({ title: 'Rename Project', iconName: 'save', width: 420, content: wrap, footer: foot });
  requestAnimationFrame(() => { input.focus(); input.select(); });
  void m;
}

/* ---------------- Save preset modal ---------------- */

export function openPresetSaveModal(opts = {}) {
  const clip = getClip(opts.clipId) || (state.selectedClipId ? getClip(state.selectedClipId) : null);
  if (!clip) { toast('Select a clip first to save a preset.', 'info'); return; }
  const fx = opts.fxId ? (clip.effects || []).find((f) => f.id === opts.fxId) : null;
  const fxDef = fx ? effectById(fx.effectId) : null;
  if (opts.fxId && !fx) { toast('This effect is no longer on the clip.', 'error'); return; }
  const allKfPaths = Object.keys(clip.keyframes || {}).filter((p) => Array.isArray(clip.keyframes[p]) && clip.keyframes[p].length);
  const fxPaths = fx ? allKfPaths.filter((p) => p.startsWith(`fx.${fx.id}.`)) : allKfPaths;
  const hasKfs = fx ? fxPaths.length > 0 : allKfPaths.length > 0;

  const modes = [];
  if (fx) {
    modes.push({ id: 'effect-full', label: 'Effect + Keyframes & Graphs', desc: `Saves ${fxDef.name} settings together with all of its keyframes. Ease graphs are included automatically.`, icon: 'effects' });
    modes.push({ id: 'effect-only', label: 'Effect Settings Only', desc: `Saves only the ${fxDef.name} parameters. No keyframes or graphs are stored.`, icon: 'sliders' });
    if (hasKfs) modes.push({ id: 'keyframes-only', label: 'Keyframes Only (Graphs Included)', desc: 'Saves only keyframes — choose the lanes to include below. Each keyframe keeps its ease graph.', icon: 'diamond' });
  } else {
    if (clip.kind !== 'audio') {
      modes.push({ id: 'look', label: 'Clip / Video Look Preset', desc: 'Saves transform, color grade, effects, animations, keyframes and ease graphs of this clip.', icon: 'layers' });
    }
    if (hasKfs) modes.push({ id: 'keyframes-only', label: 'Keyframes Only (Graphs Included)', desc: 'Saves keyframes and their ease graphs. Choose the parameter lanes to include below.', icon: 'diamond' });
  }
  if (!modes.length) {
    toast(clip.kind === 'audio' ? 'Keyframe Volume or apply a fade animation first, then save the keyframes as a preset.' : 'Nothing to save yet.', 'info');
    return;
  }
  let mode = opts.mode && modes.some((m) => m.id === opts.mode) ? opts.mode : modes[0].id;

  const wrap = document.createElement('div');
  wrap.className = 'form-stack preset-save-form';
  const defaultName = fx ? `${fxDef.name} Preset` : clip.kind === 'audio' ? `${clip.name} Keyframes` : `${clip.name} Look`;
  wrap.innerHTML = `
    <div class="field">
      <label class="field-label" for="preset-name-input">Preset name</label>
      <input id="preset-name-input" class="text-input" type="text" maxlength="60" spellcheck="false" value="${escapeHtml(defaultName)}" placeholder="Name your preset…">
    </div>
    <div class="field">
      <span class="field-label">What should be saved?</span>
      <div class="preset-modes" id="preset-modes"></div>
    </div>
    <div class="preset-kf-picker hidden" id="preset-kf-picker">
      <div class="preset-kf-head"><span class="field-label">Keyframe lanes <em>graphs auto-included</em></span><button type="button" class="btn btn-ghost btn-xs" id="preset-kf-all">Select all</button></div>
      <div class="preset-kf-list" id="preset-kf-list"></div>
    </div>
    <div class="preset-summary" id="preset-summary"></div>`;

  const modesEl = $('#preset-modes', wrap);
  const pickerEl = $('#preset-kf-picker', wrap);
  const listEl = $('#preset-kf-list', wrap);
  const summaryEl = $('#preset-summary', wrap);
  const nameInput = $('#preset-name-input', wrap);

  // Default lane selection: selected keyframes' lanes when the user selected some, otherwise all.
  const selectedPaths = new Set((state.selectedKfs || []).filter((s) => s.clipId === clip.id).map((s) => s.path));
  const defaultChecked = new Set();
  for (const p of fxPaths) {
    if (selectedPaths.size ? selectedPaths.has(p) : true) defaultChecked.add(p);
  }
  if (!defaultChecked.size) fxPaths.forEach((p) => defaultChecked.add(p));

  for (const m of modes) {
    const label = document.createElement('label');
    label.className = 'preset-mode';
    label.dataset.mode = m.id;
    label.innerHTML = `<input type="radio" name="preset-mode" value="${m.id}" ${m.id === mode ? 'checked' : ''}><span class="preset-mode-ic">${icon(m.icon)}</span><span class="preset-mode-text"><strong>${escapeHtml(m.label)}</strong><span>${escapeHtml(m.desc)}</span></span>`;
    label.querySelector('input').addEventListener('change', () => {
      if (label.querySelector('input').checked) { mode = m.id; syncMode(); }
    });
    modesEl.appendChild(label);
  }

  function buildPicker() {
    listEl.innerHTML = '';
    for (const path of fxPaths) {
      const info = pathInfo(clip, path);
      const kfs = clip.keyframes[path];
      const row = document.createElement('label');
      row.className = 'preset-kf-row';
      row.innerHTML = `<input type="checkbox" data-path="${escapeHtml(path)}" ${defaultChecked.has(path) ? 'checked' : ''}><span class="preset-kf-name">${escapeHtml(info.label)}</span><span class="preset-kf-count">${kfs.length} key${kfs.length === 1 ? '' : 's'}</span><span class="preset-kf-graph">${icon('graph')}graph</span>`;
      row.querySelector('input').addEventListener('change', updateSummary);
      listEl.appendChild(row);
    }
    $('#preset-kf-all', wrap).addEventListener('click', () => {
      const boxes = $$('input[type="checkbox"]', listEl);
      const allOn = boxes.every((b) => b.checked);
      boxes.forEach((b) => { b.checked = !allOn; });
      updateSummary();
    });
  }

  function checkedPaths() {
    return $$('input[type="checkbox"]', listEl).filter((b) => b.checked).map((b) => b.dataset.path);
  }

  function syncMode() {
    for (const el of $$('.preset-mode', modesEl)) el.classList.toggle('active', el.dataset.mode === mode);
    const isKf = mode === 'keyframes-only';
    pickerEl.classList.toggle('hidden', !isKf);
    if (isKf && !listEl.children.length) buildPicker();
    updateSummary();
  }

  function updateSummary() {
    let text = '';
    if (mode === 'effect-full') {
      const count = fxPaths.reduce((n, p) => n + clip.keyframes[p].length, 0);
      text = count ? `${fxDef.name} + ${count} keyframe${count === 1 ? '' : 's'} and their ease graphs will be saved.` : `No keyframes on ${fxDef.name} yet — the effect settings will be saved. Add keyframes with the ♦ diamonds to include animation.`;
    } else if (mode === 'effect-only') {
      text = `${fxDef.name} settings only will be saved — no keyframes or graphs.`;
    } else if (mode === 'look') {
      const fxCount = (clip.effects || []).length;
      const animCount = (clip.animations || []).length;
      text = `Look preset: ${fxCount} effect${fxCount === 1 ? '' : 's'}, ${allKfPaths.length} animated lane${allKfPaths.length === 1 ? '' : 's'} (with graphs)${animCount ? `, ${animCount} animation${animCount === 1 ? '' : 's'}` : ''}, plus transform and color.`;
    } else if (mode === 'keyframes-only') {
      const paths = checkedPaths();
      const count = paths.reduce((n, p) => n + (clip.keyframes[p] || []).length, 0);
      text = paths.length ? `${count} keyframe${count === 1 ? '' : 's'} on ${paths.length} lane${paths.length === 1 ? '' : 's'} will be saved. Ease graphs are included automatically.` : 'Select at least one keyframe lane.';
    }
    summaryEl.textContent = text;
  }

  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `
    <button type="button" class="btn btn-ghost" id="preset-cancel">Cancel</button>
    <button type="button" class="btn btn-primary" id="preset-save-btn">${icon('save')}<span>Save Preset</span></button>`;
  const saveBtn = foot.querySelector('#preset-save-btn');
  foot.querySelector('#preset-cancel').addEventListener('click', () => closeModal());

  saveBtn.addEventListener('click', async () => {
    const name = nameInput.value.trim();
    if (!name) { toast('Give your preset a name first.', 'info'); nameInput.focus(); return; }
    let fields = null;
    if (mode === 'effect-full' || mode === 'effect-only') {
      fields = buildEffectPreset(clip.id, fx.id, mode === 'effect-full', name);
    } else if (mode === 'look') {
      fields = buildVideoPreset(clip.id, name);
    } else if (mode === 'keyframes-only') {
      const paths = checkedPaths();
      if (!paths.length) { toast('Select at least one keyframe lane (or switch to a look/effect preset).', 'info'); return; }
      const selected = [];
      for (const p of paths) for (const k of clip.keyframes[p] || []) selected.push({ clipId: clip.id, path: p, kfId: k.id });
      fields = buildKeyframesPreset(clip.id, selected, name);
      if (fields) fields.description = `Keyframes preset · ${selected.length} keyframe${selected.length === 1 ? '' : 's'} on ${paths.length} lane${paths.length === 1 ? '' : 's'} · graphs included`;
    }
    if (!fields) { toast('Could not build the preset from this clip.', 'error'); return; }
    saveBtn.disabled = true;
    saveBtn.innerHTML = `<span class="spinner spinner-sm"></span><span>Saving…</span>`;
    try {
      const saved = await saveLookPreset(fields);
      closeModal();
      toast(`Preset “${saved.name}” saved — find it in the Effects search bar`, 'success', 4000);
    } catch (err) {
      toast(`Could not save preset: ${err.message}`, 'error');
      saveBtn.disabled = false;
      saveBtn.innerHTML = `${icon('save')}<span>Save Preset</span>`;
    }
  });

  nameInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); }
  });

  syncMode();
  openModal({
    title: 'Save as Preset',
    iconName: 'sparkle',
    subtitle: fx ? `${fxDef.name} · on “${clip.name}”` : `From clip “${clip.name}”`,
    width: 560, content: wrap, footer: foot,
  });
  requestAnimationFrame(() => { nameInput.focus(); nameInput.select(); });
}

/* ---------------- Replace media picker ---------------- */

export function openReplaceMediaModal(clipId) {
  const found = getClipTrack(clipId);
  if (!found) { toast('Clip not found.', 'error'); return; }
  const clip = found.clip;
  if (clip.kind === 'text' || clip.kind === 'adjustment') { toast('Text and adjustment clips cannot be replaced with media.', 'info'); return; }
  const isAudio = found.track.kind === 'audio' || clip.kind === 'audio';

  const wrap = document.createElement('div');
  wrap.className = 'form-stack replace-modal';
  wrap.innerHTML = `
    <div class="replace-note">${icon('replace')}<span>Choose ${isAudio ? 'an audio file' : 'a video or image'} from your media pool. The clip keeps its timing, effects, color and keyframes.</span></div>
    <div class="replace-bar">
      <div class="lib-search"><span class="lib-search-ic">${icon('search')}</span><input type="text" id="replace-query" placeholder="Search media pool…" spellcheck="false" autocomplete="off"></div>
      <button type="button" class="btn btn-ghost btn-sm" id="replace-import">${icon('plus')}<span>Import Media</span></button>
    </div>
    <div class="replace-grid" id="replace-grid"></div>`;

  const grid = $('#replace-grid', wrap);
  const queryInput = $('#replace-query', wrap);

  function renderList() {
    const q = queryInput.value.trim().toLowerCase();
    const list = state.media.filter((a) => {
      if (isAudio ? a.kind !== 'audio' : a.kind === 'audio') return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
    grid.innerHTML = '';
    if (!list.length) {
      grid.innerHTML = `<div class="lib-empty">${icon('media')}<strong>No compatible media</strong><span>${isAudio ? 'Import an audio file to use here.' : 'Import a video or image to use here.'}</span></div>`;
      return;
    }
    for (const a of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `replace-card ${a.id === clip.assetId ? 'current' : ''}`;
      card.title = `Replace with ${a.name}`;
      const [c1, c2] = ['color-mix(in srgb, var(--accent) 55%, #1c1d20)', 'color-mix(in srgb, var(--accent) 22%, #141416)'];
      let thumb;
      if (a.kind === 'audio') thumb = `<div class="replace-thumb" style="--g1:${c1};--g2:${c2}">${icon('waveform')}</div>`;
      else if (a.kind === 'image') thumb = `<div class="replace-thumb"><img src="/api/media/file/${encodeURIComponent(a.id)}" alt="" loading="lazy"></div>`;
      else thumb = `<div class="replace-thumb"><img src="/api/media/thumb/${encodeURIComponent(a.id)}" alt="" loading="lazy"></div>`;
      card.innerHTML = `${thumb}<span class="replace-name">${escapeHtml(a.name)}</span><span class="replace-meta">${a.kind === 'image' ? 'Image' : fmtDur(a.duration || 0)}${a.id === clip.assetId ? ' · Current' : ''}</span>`;
      card.addEventListener('click', () => {
        if (replaceClipMedia(clip.id, a.id)) closeModal();
      });
      grid.appendChild(card);
    }
  }

  queryInput.addEventListener('input', renderList);
  queryInput.addEventListener('keydown', (e) => e.stopPropagation());
  $('#replace-import', wrap).addEventListener('click', async () => {
    await importMediaPick();
    renderList();
  });
  renderList();

  openModal({
    title: 'Replace Media',
    iconName: 'replace',
    subtitle: `${isAudio ? 'Audio clip' : 'Visual clip'} · “${clip.name}”`,
    width: 600, content: wrap,
  });
}
