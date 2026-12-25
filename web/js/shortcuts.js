// Shortcut menu: rebind built-in actions and build custom actions (chains of commands).
import { $, $$, escapeHtml, icon, on, emit, toast, eventCombo, isTypingTarget, api, uid, clamp } from './util.js';
import {
  state, setRightTab, addAdjustmentClip, addTextClip, splitSelectedAtPlayhead, freezeFrameAtPlayhead,
  duplicateSelectedClip, deleteSelectedClip, deleteSelectedKeyframes, selectedKfObjects, undo, redo,
  canUndo, canRedo, saveProjectFile, autoBeatMarks, autoCutOnSceneChanges, projectDuration,
  copySelectedClips, cutSelectedClips, pasteClips, selectAllClips, addMarkerAtPlayhead,
} from './state.js';
import { togglePlay, stepFrames, seekTo, setLoop } from './preview.js';
import { revealKeyframesToggle, toggleKeyframesPanel } from './keyframes.js';
import { zoomTimelineBy, fitTimeline } from './timeline.js';
import { isModalOpen, openModal, closeModal } from './modals.js';
import { openExportModal } from './export-modal.js';
import { isLauncherOpen } from './launcher.js';

function toggleSnap() {
  state.snapEnabled = state.snapEnabled === false;
  emit('ui', { snap: true });
  toast(`Timeline snapping ${state.snapEnabled ? 'on' : 'off'}`, 'info', 1200);
}

/* ---------------- Action registry ---------------- */

export const SHORTCUT_ACTIONS = [
  // Playback
  { id: 'playPause', label: 'Play / Pause', group: 'Playback', combo: 'Space', desc: 'Start or pause real-time preview playback.', run: () => togglePlay() },
  { id: 'prevFrame', label: 'Previous Frame', group: 'Playback', combo: 'ArrowLeft', desc: 'Step the playhead back one frame.', run: () => stepFrames(-1) },
  { id: 'nextFrame', label: 'Next Frame', group: 'Playback', combo: 'ArrowRight', desc: 'Step the playhead forward one frame.', run: () => stepFrames(1) },
  { id: 'jumpStart', label: 'Go to Start', group: 'Playback', combo: 'Home', desc: 'Jump the playhead to the beginning of the timeline.', run: () => seekTo(0) },
  { id: 'jumpEnd', label: 'Go to End', group: 'Playback', combo: 'End', desc: 'Jump the playhead to the end of the timeline.', run: () => seekTo(projectDuration()) },
  { id: 'toggleLoop', label: 'Toggle Preview Loop', group: 'Playback', combo: 'L', desc: 'Loop playback when the playhead reaches the end.', run: () => { setLoop(!state.loop); } },
  // Editing
  { id: 'splitClip', label: 'Split Clip at Playhead', group: 'Editing', combo: 'Ctrl+B', desc: 'Cut the selected clip (or the clip under the playhead) into two clips.', run: () => { splitSelectedAtPlayhead(); } },
  { id: 'freezeFrame', label: 'Freeze Frame (Keep Original)', group: 'Editing', combo: 'F', desc: 'Duplicate the current frame into a 2 s still and keep the original clip.', run: () => { freezeFrameAtPlayhead(); } },
  { id: 'deleteSelected', label: 'Delete Selected Keyframe / Clip', group: 'Editing', combo: 'Delete', desc: 'Deletes selected keyframes when keyframes are selected, otherwise deletes every selected clip.', run: () => { if (selectedKfObjects().length) deleteSelectedKeyframes(); else if (state.selectedClipId || (state.selectedClipIds || []).length) deleteSelectedClip(); } },
  { id: 'duplicateClip', label: 'Duplicate Clip', group: 'Editing', combo: 'Ctrl+D', desc: 'Duplicate the selected clip(s) with effects and keyframes.', run: () => { duplicateSelectedClip(); } },
  { id: 'cutClip', label: 'Cut Clip', group: 'Editing', combo: 'Ctrl+X', desc: 'Cut the selected clip(s) to the Pulse Studio clipboard.', run: () => { cutSelectedClips(); } },
  { id: 'copyClip', label: 'Copy Clip', group: 'Editing', combo: 'Ctrl+C', desc: 'Copy the selected clip(s) and their effects/keyframes.', run: () => { copySelectedClips(); } },
  { id: 'pasteClip', label: 'Paste Clip at Playhead', group: 'Editing', combo: 'Ctrl+V', desc: 'Paste copied clips starting at the playhead onto compatible tracks.', run: () => { pasteClips(); } },
  { id: 'selectAllClips', label: 'Select All Clips', group: 'Editing', combo: 'Ctrl+A', desc: 'Select every clip on the timeline.', run: () => { selectAllClips(); } },
  { id: 'addText', label: 'Add Text Clip', group: 'Editing', combo: 'T', desc: 'Add a text clip at the playhead and edit it in Properties.', run: () => { addTextClip('title'); toast('Text clip added — edit it in Properties'); } },
  { id: 'addAdjustment', label: 'Add Adjustment Layer', group: 'Editing', combo: 'Ctrl+Shift+A', desc: 'Add an adjustment layer that grades every track below it.', run: () => { addAdjustmentClip(); } },
  { id: 'autoBeat', label: 'Auto Beat Marks', group: 'Editing', combo: 'B', desc: 'Detect beats in the selected or first audio clip and add automatic beat marks to the marker track only.', run: () => { autoBeatMarks(); } },
  { id: 'addMarker', label: 'Add Marker at Playhead', group: 'Editing', combo: 'M', desc: 'Add a manual marker to the marker track at the playhead (right-click a marker to delete it).', run: () => { addMarkerAtPlayhead('marker'); } },
  { id: 'addManualBeat', label: 'Add Manual Beat at Playhead', group: 'Editing', combo: 'Shift+B', desc: 'Add a manual beat mark to the marker track at the playhead for hand-placed beat marking.', run: () => { addMarkerAtPlayhead('beat'); } },
  { id: 'autoSceneCut', label: 'Auto Cut on Scene Changes', group: 'Editing', combo: 'Shift+X', desc: 'Detect scene changes in the selected video clip and split it automatically.', run: () => { autoCutOnSceneChanges(); } },
  // Keyframes & panels
  { id: 'showKeyframes', label: 'Show / Hide Keyframe Track', group: 'Keyframes & Panels', combo: 'U', desc: 'Reveal or hide the keyframe track directly under the selected clip\'s track.', run: () => { revealKeyframesToggle(); } },
  { id: 'openColorTab', label: 'Open Color Correction Tab', group: 'Keyframes & Panels', combo: 'Shift+C', desc: 'Switch the right panel to the Color Correction tab.', run: () => setRightTab('color') },
  { id: 'openEffectsTab', label: 'Open Effects Library', group: 'Keyframes & Panels', combo: 'Shift+E', desc: 'Open the Effects tab in the left library.', run: () => emit('left-tab-request', 'effects') },
  { id: 'openTransitionsTab', label: 'Open Transitions Library', group: 'Keyframes & Panels', combo: 'Shift+T', desc: 'Open the Transitions tab in the left library.', run: () => emit('left-tab-request', 'transitions') },
  { id: 'openAnimationsTab', label: 'Open Animations Library', group: 'Keyframes & Panels', combo: 'Shift+A', desc: 'Open the Animations tab in the left library.', run: () => emit('left-tab-request', 'animations') },
  { id: 'openMediaTab', label: 'Open Media Pool', group: 'Keyframes & Panels', combo: 'Shift+M', desc: 'Open the Media tab in the left library.', run: () => emit('left-tab-request', 'media') },
  // Timeline & view
  { id: 'zoomIn', label: 'Zoom Timeline In', group: 'Timeline & View', combo: '=', desc: 'Make timeline clips wider.', run: () => zoomTimelineBy(1.25) },
  { id: 'zoomOut', label: 'Zoom Timeline Out', group: 'Timeline & View', combo: '-', desc: 'Make timeline clips narrower to see more time.', run: () => zoomTimelineBy(0.8) },
  { id: 'zoomFit', label: 'Fit Timeline to Window', group: 'Timeline & View', combo: '0', desc: 'Zoom the timeline so every clip fits on screen.', run: () => fitTimeline() },
  { id: 'toggleSnap', label: 'Toggle Timeline Snapping', group: 'Timeline & View', combo: 'N', desc: 'Turn snapping to clip edges, the playhead and beat marks on or off.', run: () => toggleSnap() },
  // Project
  { id: 'undo', label: 'Undo', group: 'Project', combo: 'Ctrl+Z', desc: 'Undo the last edit.', run: () => { if (canUndo()) undo(); else toast('Nothing to undo', 'info', 1100); } },
  { id: 'redo', label: 'Redo', group: 'Project', combo: 'Ctrl+Y', desc: 'Redo the last undone edit.', run: () => { if (canRedo()) redo(); else toast('Nothing to redo', 'info', 1100); } },
  { id: 'saveProject', label: 'Save Project (.cpjf)', group: 'Project', combo: 'Ctrl+S', desc: 'Save the project as a .cpjf file. Opens the Save dialog the first time; later presses overwrite the same file silently.', run: async () => { await saveProjectFile(); } },
  { id: 'saveProjectAs', label: 'Save Project As… (.cpjf)', group: 'Project', combo: 'Ctrl+Shift+S', desc: 'Save the project to a new .cpjf file and continue working from that path.', run: async () => { await saveProjectFile({ saveAs: true }); } },
  { id: 'exportVideo', label: 'Export Video…', group: 'Project', combo: 'Ctrl+E', desc: 'Open the video export dialog.', run: () => openExportModal() },
  { id: 'openShortcuts', label: 'Open Shortcut Menu', group: 'Project', combo: 'F1', desc: 'Open this shortcut manager.', run: () => openShortcutsModal() },
];

const ACTION_GROUPS = ['Playback', 'Editing', 'Keyframes & Panels', 'Timeline & View', 'Project'];
const actionMap = new Map(SHORTCUT_ACTIONS.map((a) => [a.id, a]));

/* ---------------- Config & persistence ---------------- */

let config = { version: 1, bindings: {}, custom: [] };
let saveTimer = 0;
let initialized = false;

function defaultBindings() {
  const out = {};
  for (const a of SHORTCUT_ACTIONS) out[a.id] = a.combo || '';
  return out;
}

function normalizeConfig(raw) {
  const bindings = defaultBindings();
  const custom = [];
  if (raw && typeof raw === 'object') {
    const rb = raw.bindings;
    if (rb && typeof rb === 'object') {
      for (const a of SHORTCUT_ACTIONS) {
        if (typeof rb[a.id] === 'string') bindings[a.id] = rb[a.id];
      }
    }
    if (Array.isArray(raw.custom)) {
      for (const c of raw.custom) {
        if (!c || typeof c !== 'object' || !c.id || !c.name) continue;
        const steps = Array.isArray(c.steps) ? c.steps.filter((s) => actionMap.has(s)) : [];
        if (!steps.length) continue;
        custom.push({
          id: String(c.id),
          name: String(c.name).slice(0, 60),
          combo: typeof c.combo === 'string' ? c.combo : '',
          description: String(c.description || '').slice(0, 180),
          steps,
        });
      }
    }
  }
  return { version: 1, bindings, custom };
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await api('/api/shortcuts', { method: 'POST', body: config });
    } catch (err) {
      toast(`Could not save shortcuts: ${err.message}`, 'error');
    }
  }, 300);
}

function findOwner(combo) {
  if (!combo) return null;
  for (const a of SHORTCUT_ACTIONS) if (config.bindings[a.id] === combo) return { type: 'builtin', id: a.id, name: a.label };
  for (const c of config.custom) if (c.combo === combo) return { type: 'custom', id: c.id, name: c.name };
  return null;
}

/** Assign a combo to a built-in action, moving any conflicting binding off the combo. */
function assignBuiltin(actionId, combo) {
  if (combo) {
    const owner = findOwner(combo);
    if (owner && !(owner.type === 'builtin' && owner.id === actionId)) {
      if (owner.type === 'builtin') config.bindings[owner.id] = '';
      else {
        const c = config.custom.find((x) => x.id === owner.id);
        if (c) c.combo = '';
      }
      toast(`Shortcut moved from “${owner.name}”`, 'info', 2000);
    }
  }
  config.bindings[actionId] = combo || '';
  persist();
}

function resolveConflictForCustom(combo, selfId) {
  if (!combo) return;
  const owner = findOwner(combo);
  if (!owner || (owner.type === 'custom' && owner.id === selfId)) return;
  if (owner.type === 'builtin') config.bindings[owner.id] = '';
  else {
    const c = config.custom.find((x) => x.id === owner.id);
    if (c) c.combo = '';
  }
  toast(`Shortcut moved from “${owner.name}”`, 'info', 2000);
}

function resetAllDefaults() {
  config.bindings = defaultBindings();
  persist();
}

function comboHtml(combo, recording) {
  if (recording) return `<span class="combo-recording"><span class="rec-dot"></span>Press keys…</span>`;
  if (!combo) return `<span class="combo-unset">Not set</span>`;
  return combo.split('+').map((part) => `<kbd>${escapeHtml(part === ' ' ? 'Space' : part)}</kbd>`).join('<span class="combo-plus">+</span>');
}

/* ---------------- Action dispatch ---------------- */

function runAction(id) {
  const action = actionMap.get(id);
  if (!action) return;
  try {
    const res = action.run();
    if (res && typeof res.catch === 'function') {
      res.catch((err) => toast(err.message || 'Shortcut action failed', 'error'));
    }
  } catch (err) {
    console.warn('Shortcut action failed', id, err);
    toast(`Shortcut action failed: ${err.message}`, 'error');
  }
}

function runCombo(combo) {
  if (!combo) return false;
  const owner = findOwner(combo);
  if (!owner) return false;
  if (owner.type === 'builtin') runAction(owner.id);
  else {
    const c = config.custom.find((x) => x.id === owner.id);
    if (c) for (const step of c.steps) runAction(step);
  }
  return true;
}

// Spacebar is reserved for playback everywhere in the editor: capture phase,
// ignores buttons/cards that happen to have focus, and never triggers them.
function onSpaceCapture(e) {
  if (e.code !== 'Space' && e.key !== ' ') return;
  if (e.repeat) return;
  if (!state.ready) return;
  if (isModalOpen() || isLauncherOpen()) return;
  if (document.body.classList.contains('capturing-shortcut')) return;
  if (isTypingTarget(e.target)) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
  togglePlay();
}

function onGlobalKeydown(e) {
  if (!state.ready || isModalOpen() || isLauncherOpen()) return;
  const target = e.target;
  if (isTypingTarget(target)) return;
  const interactive = target && target.closest ? target.closest('button, [role="button"], [role="tab"], a') : null;
  if (interactive && (e.key === ' ' || e.key === 'Enter')) return;
  const combo = eventCombo(e);
  if (!combo) return;
  if (runCombo(combo)) {
    e.preventDefault();
    e.stopPropagation();
  }
}

export function initShortcuts(bootShortcuts) {
  if (initialized) return;
  initialized = true;
  config = normalizeConfig(bootShortcuts || null);
  window.addEventListener('keydown', onSpaceCapture, true);
  window.addEventListener('keydown', onGlobalKeydown);
  // If the bootstrap did not include shortcuts, try loading them once.
  if (!bootShortcuts) {
    api('/api/shortcuts').then((data) => {
      if (data && typeof data === 'object') config = normalizeConfig(data);
    }).catch(() => {});
  }
}

export function getShortcutsConfig() {
  return JSON.parse(JSON.stringify(config));
}

/* ---------------- Shortcut menu UI ---------------- */

let modalRef = null;
let captureHandler = null;
const ui = { query: '', recording: null, editor: null };

function stripModifierKeys(key) {
  return ['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Dead'].includes(key);
}

function stopRecording(rerender = true) {
  if (captureHandler) {
    window.removeEventListener('keydown', captureHandler, true);
    captureHandler = null;
  }
  ui.recording = null;
  document.body.classList.remove('capturing-shortcut');
  if (rerender) renderShortcutsBody();
}

function startRecording(target) {
  if (captureHandler) {
    window.removeEventListener('keydown', captureHandler, true);
    captureHandler = null;
  }
  ui.recording = target;
  document.body.classList.add('capturing-shortcut');
  captureHandler = (e) => {
    if (stripModifierKeys(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') {
      stopRecording(true);
      return;
    }
    const combo = eventCombo(e);
    if (!combo) return;
    const current = ui.recording;
    stopRecording(false);
    if (!current) return;
    if (current.type === 'builtin') {
      assignBuiltin(current.id, combo);
      renderShortcutsBody();
    } else if (current.type === 'draft' && ui.editor) {
      ui.editor.combo = combo;
      renderShortcutsBody();
    } else if (current.type === 'custom') {
      finishCustomRecording(combo, current);
    }
  };
  window.addEventListener('keydown', captureHandler, true);
  renderShortcutsBody();
}

function openEditor(custom = null) {
  stopRecording(false);
  ui.editor = custom
    ? { id: custom.id, name: custom.name, combo: custom.combo || '', description: custom.description || '', steps: custom.steps.slice(), isNew: false }
    : { id: null, name: '', combo: '', description: '', steps: [], isNew: true };
  renderShortcutsBody();
  requestAnimationFrame(() => {
    const inp = $('#sc-ed-name');
    if (inp) inp.focus();
  });
}

function cancelEditor() {
  stopRecording(false);
  ui.editor = null;
  renderShortcutsBody();
}

function saveDraft() {
  const d = ui.editor;
  if (!d) return;
  const name = d.name.trim();
  if (!name) { toast('Give your custom action a name first.', 'info'); const el = $('#sc-ed-name'); if (el) el.focus(); return; }
  if (!d.steps.length) { toast('Add at least one step to your custom action.', 'info'); return; }
  if (d.id) {
    const c = config.custom.find((x) => x.id === d.id);
    if (!c) { toast('That custom action no longer exists.', 'error'); ui.editor = null; renderShortcutsBody(); return; }
    resolveConflictForCustom(d.combo, d.id);
    c.name = name.slice(0, 60);
    c.combo = d.combo || '';
    c.description = d.description.trim().slice(0, 180);
    c.steps = d.steps.slice();
  } else {
    const id = uid('custom');
    resolveConflictForCustom(d.combo, id);
    config.custom.push({ id, name: name.slice(0, 60), combo: d.combo || '', description: d.description.trim().slice(0, 180), steps: d.steps.slice() });
  }
  persist();
  stopRecording(false);
  ui.editor = null;
  toast(`Custom shortcut “${name}” saved`, 'success', 2000);
  renderShortcutsBody();
}

function deleteCustom(id) {
  const c = config.custom.find((x) => x.id === id);
  if (!c) return;
  config.custom = config.custom.filter((x) => x.id !== id);
  if (ui.editor && ui.editor.id === id) { stopRecording(false); ui.editor = null; }
  persist();
  toast(`Custom shortcut “${c.name}” deleted`, 'info', 1800);
  renderShortcutsBody();
}

function draftStepLabel(stepId) {
  const a = actionMap.get(stepId);
  return a ? a.label : stepId;
}

function renderDraftSteps(listEl) {
  const d = ui.editor;
  if (!d) return;
  listEl.innerHTML = '';
  if (!d.steps.length) {
    const empty = document.createElement('div');
    empty.className = 'sc-steps-empty';
    empty.textContent = 'No steps yet — pick a command above and click Add Step.';
    listEl.appendChild(empty);
    return;
  }
  d.steps.forEach((stepId, i) => {
    const a = actionMap.get(stepId);
    const row = document.createElement('div');
    row.className = 'sc-step-row';
    row.innerHTML = `
      <span class="sc-step-num">${i + 1}</span>
      <span class="sc-step-text"><strong>${escapeHtml(a ? a.label : stepId)}</strong><span>${escapeHtml(a ? `${a.group} · ${a.desc || ''}` : 'Unknown action')}</span></span>
      <span class="sc-step-btns">
        <button type="button" class="icon-btn" data-step-act="up" title="Move step up" ${i === 0 ? 'disabled' : ''}>${icon('chevronDown', 'rot-up')}</button>
        <button type="button" class="icon-btn" data-step-act="down" title="Move step down" ${i === d.steps.length - 1 ? 'disabled' : ''}>${icon('chevronDown')}</button>
        <button type="button" class="icon-btn danger" data-step-act="remove" title="Remove step">${icon('close')}</button>
      </span>`;
    row.querySelectorAll('[data-step-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.stepAct;
        if (act === 'up' && i > 0) { [d.steps[i - 1], d.steps[i]] = [d.steps[i], d.steps[i - 1]]; }
        else if (act === 'down' && i < d.steps.length - 1) { [d.steps[i + 1], d.steps[i]] = [d.steps[i], d.steps[i + 1]]; }
        else if (act === 'remove') { d.steps.splice(i, 1); }
        renderDraftSteps(listEl);
      });
    });
    listEl.appendChild(row);
  });
}

function renderEditor() {
  const d = ui.editor;
  const wrap = document.createElement('div');
  wrap.className = 'sc-editor';
  const recordingCombo = ui.recording && ui.recording.type === 'draft';
  wrap.innerHTML = `
    <div class="sc-editor-head">
      <span class="sc-editor-title">${icon('sparkle')}${d.isNew ? 'New Custom Action' : 'Edit Custom Action'}</span>
      <span class="sc-editor-sub">Choose a shortcut and chain built-in commands — they run top to bottom.</span>
    </div>
    <div class="sc-editor-grid">
      <div class="field">
        <label class="field-label" for="sc-ed-name">Action name</label>
        <input id="sc-ed-name" class="text-input" type="text" maxlength="60" placeholder="e.g. Freeze + Split at playhead" spellcheck="false" value="${escapeHtml(d.name)}">
      </div>
      <div class="field">
        <span class="field-label">Shortcut</span>
        <div class="sc-combo-edit">
          <button type="button" class="combo-btn ${recordingCombo ? 'recording' : ''}" id="sc-ed-combo" title="Click, then press the keys you want to use">${comboHtml(d.combo, recordingCombo)}</button>
          <button type="button" class="btn btn-ghost btn-xs" id="sc-ed-clear" title="Remove the shortcut from this custom action">Clear</button>
        </div>
      </div>
    </div>
    <div class="field">
      <label class="field-label" for="sc-ed-desc">Description <em>optional</em></label>
      <input id="sc-ed-desc" class="text-input" type="text" maxlength="180" placeholder="What does this custom action do?" spellcheck="false" value="${escapeHtml(d.description)}">
    </div>
    <div class="field">
      <span class="field-label">Action sequence</span>
      <div class="sc-step-add">
        <select class="ctl-select" id="sc-ed-step-select" aria-label="Choose a command to add"></select>
        <button type="button" class="btn btn-primary btn-sm" id="sc-ed-add-step">${icon('plus')}<span>Add Step</span></button>
      </div>
      <div class="sc-steps-list" id="sc-ed-steps"></div>
    </div>
    <div class="sc-editor-actions">
      <button type="button" class="btn btn-ghost" id="sc-ed-cancel">Cancel</button>
      <button type="button" class="btn btn-primary" id="sc-ed-save">${icon('check')}<span>Save Custom Action</span></button>
    </div>`;

  const nameInput = $('#sc-ed-name', wrap);
  const descInput = $('#sc-ed-desc', wrap);
  const comboBtn = $('#sc-ed-combo', wrap);
  const stepSelect = $('#sc-ed-step-select', wrap);
  const stepsList = $('#sc-ed-steps', wrap);

  for (const inp of [nameInput, descInput]) {
    inp.addEventListener('input', () => {
      if (inp === nameInput) d.name = inp.value; else d.description = inp.value;
    });
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); saveDraft(); }
    });
  }
  comboBtn.addEventListener('click', () => {
    if (ui.recording && ui.recording.type === 'draft') stopRecording(true);
    else startRecording({ type: 'draft' });
  });
  $('#sc-ed-clear', wrap).addEventListener('click', () => { stopRecording(false); d.combo = ''; renderShortcutsBody(); });

  // Step select grouped by action group (openShortcuts excluded so a custom action can't loop recursively).
  for (const g of ACTION_GROUPS) {
    const og = document.createElement('optgroup');
    og.label = g;
    for (const a of SHORTCUT_ACTIONS) {
      if (a.group !== g || a.id === 'openShortcuts') continue;
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = `${a.label} — ${a.desc || ''}`;
      og.appendChild(opt);
    }
    if (og.children.length) stepSelect.appendChild(og);
  }
  stepSelect.addEventListener('keydown', (e) => e.stopPropagation());
  $('#sc-ed-add-step', wrap).addEventListener('click', () => {
    if (stepSelect.value) {
      d.steps.push(stepSelect.value);
      renderDraftSteps(stepsList);
    }
  });
  $('#sc-ed-cancel', wrap).addEventListener('click', cancelEditor);
  $('#sc-ed-save', wrap).addEventListener('click', saveDraft);
  renderDraftSteps(stepsList);
  return wrap;
}

function renderShortcutsBody() {
  const scroll = $('#sc-scroll');
  if (!scroll) return;
  const st = scroll.scrollTop;
  scroll.innerHTML = '';
  const q = ui.query.trim().toLowerCase();
  const matches = (text) => !q || text.toLowerCase().includes(q);

  // Built-in actions grouped by area.
  let totalBuiltin = 0;
  let totalCustom = 0;
  for (const group of ACTION_GROUPS) {
    const list = SHORTCUT_ACTIONS.filter((a) => a.group === group && matches(`${a.label} ${a.desc || ''} ${a.group} ${config.bindings[a.id] || ''}`));
    if (!list.length) continue;
    totalBuiltin += list.length;
    const sec = document.createElement('div');
    sec.className = 'sc-group';
    sec.innerHTML = `<div class="sc-group-head"><span class="sc-group-title">${escapeHtml(group)}</span><span class="sc-group-count">${list.length}</span></div>`;
    for (const a of list) {
      const combo = config.bindings[a.id] || '';
      const isRecording = ui.recording && ui.recording.type === 'builtin' && ui.recording.id === a.id;
      const modified = combo !== (a.combo || '');
      const row = document.createElement('div');
      row.className = `sc-row ${isRecording ? 'is-recording' : ''} ${!combo ? 'is-unset' : ''}`;
      row.dataset.action = a.id;
      row.innerHTML = `
        <div class="sc-row-info"><strong>${escapeHtml(a.label)}</strong><span>${escapeHtml(a.desc || '')}</span></div>
        <div class="sc-row-keys">
          <button type="button" class="combo-btn ${isRecording ? 'recording' : ''}" data-combo-type="builtin" data-id="${escapeHtml(a.id)}" title="Click, then press the keys you want to use. Esc cancels.">${comboHtml(combo, isRecording)}</button>
          ${modified ? `<button type="button" class="icon-btn sc-reset-btn" data-reset-id="${escapeHtml(a.id)}" title="Reset to default${a.combo ? ` (${escapeHtml(a.combo)})` : ' (unbound)'}">${icon('refresh')}</button>` : ''}
        </div>`;
      row.querySelector('.combo-btn').addEventListener('click', () => {
        if (isRecording) stopRecording(true);
        else startRecording({ type: 'builtin', id: a.id });
      });
      const resetBtn = row.querySelector('.sc-reset-btn');
      if (resetBtn) resetBtn.addEventListener('click', () => {
        stopRecording(false);
        config.bindings[a.id] = a.combo || '';
        persist();
        renderShortcutsBody();
      });
      sec.appendChild(row);
    }
    scroll.appendChild(sec);
  }

  // Custom actions section.
  const customSec = document.createElement('div');
  customSec.className = 'sc-custom';
  customSec.innerHTML = `
    <div class="sc-custom-head">
      <div><span class="sc-group-title">${icon('sparkle')}Custom Actions</span><span class="sc-custom-sub">Run a chain of commands with one shortcut</span></div>
      <button type="button" class="btn btn-primary btn-sm" id="sc-new-custom">${icon('plus')}<span>New Custom Action</span></button>
    </div>`;
  if (ui.editor) customSec.appendChild(renderEditor());
  const listWrap = document.createElement('div');
  listWrap.className = 'sc-custom-list';
  const filteredCustom = config.custom.filter((c) => matches(`${c.name} ${c.description || ''} ${c.steps.map(draftStepLabel).join(' ')} ${c.combo || ''}`));
  if (!filteredCustom.length) {
    const empty = document.createElement('div');
    empty.className = 'sc-custom-empty';
    empty.innerHTML = `${icon('sparkle')}<div><strong>${config.custom.length ? 'No custom actions match your search' : 'No custom actions yet'}</strong><span>${config.custom.length ? 'Try a different search.' : 'Combine your favourite commands into one shortcut — for example Freeze Frame → Split Clip → Save Project.'}</span></div>`;
    listWrap.appendChild(empty);
  }
  for (const c of filteredCustom) {
    totalCustom += 1;
    const rec = ui.recording && ui.recording.type === 'custom' && ui.recording.id === c.id;
    const row = document.createElement('div');
    row.className = `sc-row sc-custom-row ${rec ? 'is-recording' : ''} ${!c.combo ? 'is-unset' : ''} ${ui.editor && ui.editor.id === c.id ? 'is-editing' : ''}`;
    const stepsHtml = c.steps.slice(0, 5).map((s) => `<span class="sc-step-pill">${escapeHtml(draftStepLabel(s))}</span>`).join(`<span class="sc-step-arrow">→</span>`) + (c.steps.length > 5 ? `<span class="sc-step-more">+${c.steps.length - 5} more</span>` : '');
    row.innerHTML = `
      <div class="sc-row-info">
        <strong>${escapeHtml(c.name)}</strong>
        ${c.description ? `<span>${escapeHtml(c.description)}</span>` : ''}
        <div class="sc-step-pills">${stepsHtml}</div>
      </div>
      <div class="sc-row-keys">
        <button type="button" class="combo-btn ${rec ? 'recording' : ''}" data-combo-type="custom" data-id="${escapeHtml(c.id)}" title="Click, then press the keys you want to use. Esc cancels.">${comboHtml(c.combo, rec)}</button>
        <button type="button" class="icon-btn" data-edit-id="${escapeHtml(c.id)}" title="Edit custom action">${icon('sliders')}</button>
        <button type="button" class="icon-btn danger" data-del-id="${escapeHtml(c.id)}" title="Delete custom action">${icon('trash')}</button>
      </div>`;
    row.querySelector('.combo-btn').addEventListener('click', () => {
      if (rec) stopRecording(true);
      else startRecording({ type: 'custom', id: c.id });
    });
    row.querySelector('[data-edit-id]').addEventListener('click', () => {
      const live = config.custom.find((x) => x.id === c.id);
      if (!live) return;
      ui.editor = { id: live.id, name: live.name, combo: live.combo || '', description: live.description || '', steps: live.steps.slice(), isNew: false };
      stopRecording(false);
      renderShortcutsBody();
      const ed = $('.sc-editor');
      if (ed) ed.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    row.querySelector('[data-del-id]').addEventListener('click', () => deleteCustom(c.id));
    listWrap.appendChild(row);
  }
  customSec.appendChild(listWrap);
  scroll.appendChild(customSec);

  if (q && !totalBuiltin && !filteredCustom.length) {
    scroll.innerHTML = `<div class="lib-empty">${icon('search')}<strong>No shortcuts match “${escapeHtml(ui.query.trim())}”</strong><span>Try another name, key or description.</span></div>`;
  }
  scroll.scrollTop = st;
  const newBtn = $('#sc-new-custom');
  if (newBtn) {
    newBtn.disabled = !!ui.editor;
    newBtn.addEventListener('click', () => openEditor(null));
  }
}

function finishCustomRecording(combo, target) {
  if (target.type === 'custom') {
    const c = config.custom.find((x) => x.id === target.id);
    if (c) {
      resolveConflictForCustom(combo, c.id);
      c.combo = combo;
      persist();
      toast(`Shortcut updated for “${c.name}”`, 'success', 1800);
    }
    renderShortcutsBody();
    return true;
  }
  return false;
}

function openShortcutsModalInternal() {
  stopRecording(false);
  ui.query = '';
  ui.editor = null;
  const wrap = document.createElement('div');
  wrap.className = 'sc-modal';
  wrap.innerHTML = `
    <div class="sc-top">
      <div class="lib-search"><span class="lib-search-ic">${icon('search')}</span><input type="text" id="sc-search" placeholder="Search actions, shortcuts or custom actions…" spellcheck="false" autocomplete="off"><button type="button" class="lib-search-clear hidden" id="sc-search-clear" title="Clear search" aria-label="Clear search">${icon('close')}</button></div>
      <span class="sc-top-hint">${icon('info')}Click a shortcut, then press the keys you want</span>
    </div>
    <div class="sc-scroll" id="sc-scroll"></div>`;
  const searchInput = $('#sc-search', wrap);
  const clearBtn = $('#sc-search-clear', wrap);
  searchInput.addEventListener('input', () => {
    ui.query = searchInput.value;
    clearBtn.classList.toggle('hidden', !searchInput.value);
    renderShortcutsBody();
  });
  searchInput.addEventListener('keydown', (e) => e.stopPropagation());
  clearBtn.addEventListener('click', () => { searchInput.value = ''; ui.query = ''; clearBtn.classList.add('hidden'); renderShortcutsBody(); searchInput.focus(); });

  const foot = document.createElement('div');
  foot.className = 'modal-actions sc-foot';
  foot.innerHTML = `
    <button type="button" class="btn btn-ghost btn-sm" id="sc-reset-all" title="Restore every built-in shortcut to its default key">${icon('refresh')}<span>Reset Built-in Shortcuts</span></button>
    <span class="sc-foot-spacer"></span>
    <button type="button" class="btn btn-primary" id="sc-done">${icon('check')}<span>Done</span></button>`;
  foot.querySelector('#sc-reset-all').addEventListener('click', () => {
    stopRecording(false);
    resetAllDefaults();
    toast('Built-in shortcuts reset to defaults', 'success', 1800);
    renderShortcutsBody();
  });
  foot.querySelector('#sc-done').addEventListener('click', () => closeModal());

  modalRef = openModal({
    title: 'Keyboard Shortcuts', iconName: 'keyboard',
    subtitle: 'Rebind built-in actions or create your own custom shortcuts that run a chain of commands',
    width: 840, content: wrap, footer: foot,
    onClose: () => { stopRecording(false); modalRef = null; ui.editor = null; },
  });
  renderShortcutsBody();
}

export function openShortcutsModal() {
  openShortcutsModalInternal();
}

