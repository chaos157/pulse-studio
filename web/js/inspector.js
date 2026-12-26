// Right-side inspector: clip Properties, Color Correction, and per-effect settings tabs.
import { $, $$, clamp, round, escapeHtml, fmtDur, fmtTC, icon, on, emit, toast } from './util.js';
import {
  state, getSelectedClip, getClip, getClipTrack, getAsset, clipLocalTime, setPathValue, setClipField, defaultProps,
  beginGesture, endGesture, commit, openEffectTab, closeRightTab, setRightTab, removeEffect, removeAllEffects, toggleEffect,
  moveEffect, resetEffectParams, removeAnimationFromClip, setTransitionDuration, setTransitionParam,
  freezeFrameAtPlayhead, splitSelectedAtPlayhead, duplicateSelectedClip, deleteSelectedClip,
  addAdjustmentClip, toggleClipFlag, setVoiceAi, setTimeRemapEnabled, addTimeRemapKey, updateTimeRemapKey,
  deleteTimeRemapKey, resetTimeRemap, timeRemapActive, releaseCompoundClip,
} from './state.js';
import { PROP_DEFS, COLOR_GROUPS, DEFAULT_COLOR, evalPath } from './renderer.js';
import {
  makeValueControl, makeSelectControl, makeToggleControl, makeSegmentedControl, makeColorControl,
  makeButtonRow, sectionHeader, refreshControls,
} from './controls.js';
import { transitionById, defaultTransitionParams } from './transitions.js';
import { effectById, defaultParams, EFFECT_CATEGORIES } from './effects.js';
import { openPresetSaveModal, openReplaceMediaModal } from './modals.js';
import { toggleKeyframesPanel } from './keyframes.js';
import { autoCenterClip } from './ai-features.js';
import { openFaceStudio } from './face-studio.js';
import { MASK_SHAPES, defaultMask, normalizeMask, maskShapeLabel } from './masks.js';
import { startPenMask, cancelPenMask, finishPenMask, penState } from './mask-editor.js';

let tabsEl = null;
let bodyEl = null;
let lastSig = '';
let refreshQueued = false;
let refreshTimer = 0;

const KIND_META = {
  video: { label: 'Video clip', icon: 'media' },
  image: { label: 'Image clip', icon: 'media' },
  audio: { label: 'Audio clip', icon: 'audio' },
  text: { label: 'Text clip', icon: 'text' },
  adjustment: { label: 'Adjustment layer', icon: 'adjustment' },
  solid: { label: 'Solid layer', icon: 'palette' },
  compound: { label: 'Compound clip', icon: 'copy' },
  camera: { label: '3D Camera', icon: 'camera' },
};

function categoryLabel(catId) {
  const c = EFFECT_CATEGORIES.find((x) => x.id === catId);
  return c ? c.label : catId;
}

function evalProp(clip, key) {
  const d = PROP_DEFS[key] || { def: 0 };
  return evalPath(clip, `props.${key}`, clipLocalTime(clip), d.def);
}

function addSection(container, title, opts = {}) {
  const sec = document.createElement('section');
  sec.className = `insp-section ${opts.className || ''}`;
  sec.appendChild(sectionHeader(title, opts));
  if (opts.hint) {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = opts.hint;
    sec.appendChild(hint);
  }
  container.appendChild(sec);
  return sec;
}

function makeInlineField(opts) {
  const { label, getValue, onCommit, min = -100000, max = 100000, decimals = 2, unit = '', hint = '' } = opts;
  const el = document.createElement('div');
  el.className = 'insp-field';
  el.title = hint;
  el.innerHTML = `<span class="ctl-label">${escapeHtml(label)}</span><span class="insp-field-input"><input type="text" inputmode="decimal" class="ctl-num" spellcheck="false" autocomplete="off" aria-label="${escapeHtml(label)}"><span class="ctl-unit">${escapeHtml(unit)}</span></span>`;
  const inp = el.querySelector('input');
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    else if (e.key === 'Escape') { el._refresh(); inp.blur(); }
  });
  inp.addEventListener('focus', () => { try { inp.select(); } catch (_) { /* ignore */ } });
  inp.addEventListener('change', () => {
    let v = Number(String(inp.value).trim().replace(',', '.'));
    if (!Number.isFinite(v)) { el._refresh(); return; }
    v = round(clamp(v, min, max), 4);
    onCommit(v);
  });
  el._refresh = () => {
    const v = Number(getValue());
    if (document.activeElement !== inp) inp.value = String(round(Number.isFinite(v) ? v : 0, decimals));
  };
  el._refresh();
  return el;
}

/* Reset helpers: write defaults and drop the matching keyframes. */
function dropKeyframes(clip, prefixes) {
  const list = Array.isArray(prefixes) ? prefixes : [prefixes];
  for (const path of Object.keys(clip.keyframes || {})) {
    if (list.some((p) => (p.endsWith('.') ? path.startsWith(p) : path === p))) delete clip.keyframes[path];
  }
  state.selectedKfs = (state.selectedKfs || []).filter((s) => !(s.clipId === clip.id && list.some((p) => (p.endsWith('.') ? s.path.startsWith(p) : s.path === p))));
  if (!state.selectedKfs.length) state.graphOpen = false;
}

const TRANSFORM_RESET = {
  x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, blur: 0,
  flipH: false, flipV: false, invert: false, fit: 'cover', blend: 'normal',
  tile: 0, tileScale: 100, tileOffsetX: 0, tileOffsetY: 0, tileMirror: true,
  is3D: false, z: 0,
};

function resetTransform(clip) {
  commit('Reset transform', () => {
    const keys = clip.kind === 'adjustment' ? ['opacity'] : Object.keys(TRANSFORM_RESET);
    for (const k of keys) clip.props[k] = TRANSFORM_RESET[k];
    dropKeyframes(clip, keys.map((k) => `props.${k}`));
  });
  toast('Transform reset to defaults');
}

function addPropSlider(sec, clip, key, opts = {}) {
  const d = PROP_DEFS[key];
  const ctl = makeValueControl({
    label: opts.label || d.label, min: opts.min ?? d.min, max: opts.max ?? d.max, step: opts.step ?? d.step,
    unit: opts.unit ?? d.unit ?? '',
    getValue: () => evalPath(clip, `props.${key}`, clipLocalTime(clip), d.def),
    onChange: (v) => setPathValue(clip.id, `props.${key}`, v),
    keyframe: { clipId: clip.id, path: `props.${key}` },
    hint: opts.hint || `Animate ${d.label}: click the diamond to add a keyframe at the playhead.`,
  });
  sec.appendChild(ctl);
  return ctl;
}

/* ---------------- Tabs ---------------- */

function makeTabButton(opts) {
  const { key, label, iconName, closeKey = null, title = '', onClick } = opts;
  const el = document.createElement('div');
  el.className = `right-tab ${state.activeRightTab === key ? 'active' : ''}`;
  el.setAttribute('role', 'tab');
  el.setAttribute('aria-selected', state.activeRightTab === key ? 'true' : 'false');
  el.tabIndex = 0;
  el.title = title || label;
  el.dataset.key = key;
  el.innerHTML = `<span class="rt-ic">${icon(iconName)}</span><span class="rt-label">${escapeHtml(label)}</span>${closeKey ? `<button type="button" class="rt-close" title="Close tab" aria-label="Close ${escapeHtml(label)} tab">${icon('close')}</button>` : ''}`;
  el.addEventListener('click', (e) => {
    if (e.target.closest('.rt-close')) {
      e.stopPropagation();
      closeRightTab(closeKey || key);
      return;
    }
    onClick();
  });
  el.addEventListener('keydown', (e) => {
    if (e.target !== el) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
    if (closeKey && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); closeRightTab(closeKey); }
  });
  return el;
}

function renderTabs() {
  if (!tabsEl) return;
  tabsEl.innerHTML = '';
  tabsEl.appendChild(makeTabButton({
    key: 'properties', label: 'Properties', iconName: 'sliders',
    title: 'Clip properties, transform, text, animations & transition',
    onClick: () => setRightTab('properties'),
  }));
  tabsEl.appendChild(makeTabButton({
    key: 'color', label: 'Color', iconName: 'palette',
    title: 'Color correction & grading',
    onClick: () => setRightTab('color'),
  }));
  for (const tab of state.openEffectTabs) {
    const clip = getClip(tab.clipId);
    if (!clip) continue;
    const fx = clip.effects.find((f) => f.id === tab.fxId);
    if (!fx) continue;
    const def = effectById(fx.effectId);
    tabsEl.appendChild(makeTabButton({
      key: tab.key,
      label: def ? def.name : 'Effect',
      iconName: 'effects',
      closeKey: tab.key,
      title: `${def ? def.name : 'Effect'} settings · ${clip.name}`,
      onClick: () => openEffectTab(tab.clipId, tab.fxId),
    }));
  }
}

/* ---------------- Empty state ---------------- */

function renderEmptyState() {
  const el = document.createElement('div');
  el.className = 'insp-empty';
  el.innerHTML = `
    <div class="insp-empty-art">${icon('sliders')}</div>
    <strong>No clip selected</strong>
    <span>Select a clip on the timeline to edit its properties, color, effects and keyframes.</span>
    <div class="insp-empty-actions">
      <button type="button" class="btn btn-primary btn-sm" id="empty-add-adjust">${icon('adjustment')}<span>Add Adjustment Layer</span></button>
      <button type="button" class="btn btn-ghost btn-sm" id="empty-browse-effects">${icon('effects')}<span>Browse Effects</span></button>
    </div>
    <div class="insp-empty-tip">${icon('info')}<span>Tip: adjustment layers change the color and effects of every track below them in the timeline.</span></div>`;
  el.querySelector('#empty-add-adjust').addEventListener('click', () => addAdjustmentClip());
  el.querySelector('#empty-browse-effects').addEventListener('click', () => emit('left-tab-request', 'effects'));
  bodyEl.appendChild(el);
}

/* ---------------- Clip header & actions ---------------- */

function addClipHeader(clip) {
  const meta = KIND_META[clip.kind] || KIND_META.video;
  const asset = clip.assetId ? getAsset(clip.assetId) : null;
  const head = document.createElement('div');
  head.className = 'insp-clip-head';
  let thumbInner;
  if (asset && (asset.kind === 'video' || asset.kind === 'image')) {
    const src = asset.kind === 'video' ? `/api/media/thumb/${encodeURIComponent(asset.id)}` : `/api/media/file/${encodeURIComponent(asset.id)}`;
    thumbInner = `<img src="${src}" alt="" draggable="false">`;
  } else {
    const ic = clip.kind === 'audio' ? 'waveform' : clip.kind === 'text' ? 'text' : clip.kind === 'adjustment' ? 'adjustment' : clip.kind === 'solid' ? 'palette' : clip.kind === 'compound' ? 'copy' : clip.kind === 'camera' ? 'camera' : 'media';
    thumbInner = clip.kind === 'solid' ? `<span class="insp-thumb-ic insp-thumb-solid" style="background:${escapeHtml((clip.props && clip.props.solidColor) || '#ff5b5b')}"></span>` : `<span class="insp-thumb-ic">${icon(ic)}</span>`;
  }
  let metaLine = '';
  if (asset) {
    if (asset.kind === 'video') metaLine = `${asset.width || '?'}×${asset.height || '?'} · ${fmtDur(asset.duration || 0)}`;
    else if (asset.kind === 'audio') metaLine = `Audio · ${fmtDur(asset.duration || 0)}`;
    else metaLine = asset.width ? `${asset.width}×${asset.height}` : 'Image';
  } else if (clip.kind === 'text') metaLine = 'Editable text';
  else if (clip.kind === 'adjustment') metaLine = 'Affects tracks below it';
  else if (clip.kind === 'solid') metaLine = `Solid colour · ${String((clip.props && clip.props.solidColor) || '').toUpperCase()}`;
  else if (clip.kind === 'compound') metaLine = `${((clip.compound && clip.compound.project && clip.compound.project.tracks) || []).reduce((n, tr) => n + (tr.clips || []).length, 0)} nested layers`;
  else if (clip.kind === 'camera') metaLine = 'Moves 3D layers only';
  const range = `${fmtDur(clip.start)} → ${fmtDur(clip.start + clip.duration)}`;
  head.innerHTML = `
    <div class="insp-thumb insp-thumb-${clip.kind}">${thumbInner}</div>
    <div class="insp-clip-meta">
      <div class="insp-clip-name" title="${escapeHtml(clip.name)}">${escapeHtml(clip.name)}${clip.freeze ? `<span class="badge badge-blue">${icon('freeze')}Freeze</span>` : ''}</div>
      <div class="insp-clip-sub">${escapeHtml(meta.label)} · ${range}</div>
      <div class="insp-clip-asset">${escapeHtml(asset ? asset.name : metaLine)}</div>
    </div>
    <button type="button" class="btn btn-primary btn-sm insp-save-preset-btn" id="insp-save-preset" title="Save this clip, effect or its keyframes as a preset you can reuse and share">${icon('sparkle')}<span>Save Preset</span></button>`;
  head.querySelector('#insp-save-preset').addEventListener('click', () => openPresetSaveModal({ clipId: clip.id }));
  bodyEl.appendChild(head);

  // Quick action row.
  const actions = document.createElement('div');
  actions.className = 'insp-actions';
  const addAct = (id, iconName, label, title, onClick, opts = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = id;
    b.className = `insp-action ${opts.danger ? 'danger' : ''}`;
    b.title = title || label;
    b.innerHTML = `${icon(iconName)}<span>${escapeHtml(label)}</span>`;
    b.addEventListener('click', onClick);
    actions.appendChild(b);
  };
  const canReplace = clip.kind !== 'text' && clip.kind !== 'adjustment' && clip.kind !== 'solid' && clip.kind !== 'compound';
  if (canReplace) addAct('act-replace', 'replace', 'Replace', 'Replace this clip’s media with another item from the media pool', () => openReplaceMediaModal(clip.id));
  if ((clip.kind === 'video' || clip.kind === 'image') && !clip.freeze) {
    addAct('act-freeze', 'freeze', 'Freeze', 'Freeze the frame at the playhead: adds it as a 2 s still on a new track above; the original clip stays untouched', () => freezeFrameAtPlayhead());
  }
  addAct('act-split', 'split', 'Split', 'Split clip at the playhead (Ctrl+B)', () => splitSelectedAtPlayhead());
  addAct('act-dup', 'copy', 'Duplicate', 'Duplicate this clip onto a new track above the original (Ctrl+D)', () => duplicateSelectedClip());
  if (clip.kind !== 'audio') {
    addAct('act-reset', 'refresh', 'Reset', 'Reset this clip’s properties, colour and every effect to defaults (text content stays)', () => {
      const label = `Reset ${clip.name}`;
      commit(label, () => {
        const keepText = clip.kind === 'text' ? clip.props.text : undefined;
        clip.props = { ...defaultProps(clip.kind) };
        if (clip.kind === 'text') clip.props.text = keepText ?? 'Your text';
        if (clip.kind === 'solid') clip.props.solidColor = '#ff5b5b';
        clip.color = JSON.parse(JSON.stringify(DEFAULT_COLOR));
        for (const fx of clip.effects || []) {
          const d = effectById(fx.effectId);
          if (d) fx.params = defaultParams(d);
        }
        dropKeyframes(clip, ['props.', 'color.', 'fx.']);
      });
      toast('Properties, colour and effects reset');
    });
  }
  addAct('act-del', 'trash', 'Delete', 'Delete this clip (Delete)', () => deleteSelectedClip(), { danger: true });
  bodyEl.appendChild(actions);

  if (clip.freeze) {
    const banner = document.createElement('div');
    banner.className = 'insp-banner';
    banner.innerHTML = `${icon('freeze')}<span><strong>Freeze frame</strong> — this 2 second still sits on its own track above the original clip. The source clip is untouched and can be trimmed or moved freely.</span>`;
    bodyEl.appendChild(banner);
  }
  if (clip.kind === 'compound') {
    const banner = document.createElement('div');
    banner.className = 'insp-banner insp-banner-compound';
    banner.innerHTML = `${icon('copy')}<span><strong>Compound clip</strong> — nested layers are rendered inside this clip. In preview, the compound’s transform, effects and keyframes apply to the whole group; MP4 export flattens child layers and skips the compound’s own transform/effects.</span>`;
    bodyEl.appendChild(banner);
  }
}

/* ---------------- Properties: timeline fields ---------------- */

function addTimelineSection(clip, found) {
  const sec = addSection(bodyEl, 'Timeline', { icon: 'clock' });
  const grid = document.createElement('div');
  grid.className = 'insp-field-grid';
  grid.appendChild(makeInlineField({
    label: 'Start', unit: 's', decimals: 2, min: 0, max: 36000,
    getValue: () => clip.start,
    onCommit: (v) => commit('Move clip', () => { clip.start = round(v, 3); }, { coalesce: `start:${clip.id}` }),
    hint: 'Clip start time on the timeline (seconds).',
  }));
  grid.appendChild(makeInlineField({
    label: 'Duration', unit: 's', decimals: 2, min: 0.2, max: 3600,
    getValue: () => clip.duration,
    onCommit: (v) => commit('Set clip duration', () => { clip.duration = round(clamp(v, 0.2, 3600), 3); }, { coalesce: `dur:${clip.id}` }),
    hint: 'Clip length on the timeline (seconds). You can also drag the clip edges.',
  }));
  sec.appendChild(grid);
  if (clip.kind === 'video' || clip.kind === 'audio') {
    const speedCtl = makeValueControl({
      label: clip.freeze ? 'Speed (source clip)' : 'Speed',
      min: 0.25, max: 4, step: 0.05, decimals: 2, unit: '×', def: 1,
      getValue: () => clip.speed || 1,
      onChange: (v) => commit('Change clip speed', () => { clip.speed = round(v, 3); }, { coalesce: `speed:${clip.id}` }),
      onReset: () => commit('Reset clip speed', () => { clip.speed = 1; }),
      hint: 'Source playback speed inside this clip. Use Duration or drag the clip edge to change how long it plays.',
    });
    if (clip.freeze) speedCtl.classList.add('is-disabled');
    sec.appendChild(speedCtl);
    if (clip.kind === 'video' && !clip.freeze) {
      const row = document.createElement('div');
      row.className = 'insp-mini-actions';
      row.innerHTML = `<button type="button" class="btn btn-ghost btn-xs" id="speed-normal">Normal 1×</button><button type="button" class="btn btn-ghost btn-xs" id="speed-half">Slow 0.5×</button><button type="button" class="btn btn-ghost btn-xs" id="speed-fast">Fast 1.5×</button>`;
      row.querySelector('#speed-normal').addEventListener('click', () => commit('Change clip speed', () => { clip.speed = 1; }));
      row.querySelector('#speed-half').addEventListener('click', () => commit('Change clip speed', () => { clip.speed = 0.5; }));
      row.querySelector('#speed-fast').addEventListener('click', () => commit('Change clip speed', () => { clip.speed = 1.5; }));
      sec.appendChild(row);
    }
  } else if (clip.kind === 'image' || clip.kind === 'text' || clip.kind === 'solid') {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = clip.kind === 'solid'
      ? 'Solid layers work like infinite single-colour footage — drag either clip edge on the timeline to extend or shorten them freely.'
      : 'Stills can be stretched to any length — drag the clip edge on the timeline.';
    sec.appendChild(hint);
  }
  void found;
}

/* ---------------- Properties: Transform ---------------- */

/** Why a clip's Volume control cannot be used (empty when it can). Video
 * clips play without sound in preview and export when frozen, reversed,
 * time-remapped, detached or without a source audio track. */
function volumeUnavailableReason(clip) {
  if (clip.kind !== 'video') return '';
  const asset = clip.assetId ? getAsset(clip.assetId) : null;
  if (clip.freeze) return 'Freeze-frame clips are still frames and have no sound.';
  if (!(asset && asset.hasAudio)) return 'This video has no audio track.';
  if (clip.audioDetached) return 'This clip’s audio was extracted to a separate audio clip. Change the volume on that audio clip — this video clip stays silent.';
  if (clip.reverse) return 'Reverse video plays without sound. Turn off <strong>Reverse Video</strong> to control the volume of normal playback.';
  if (timeRemapActive(clip)) return 'Time-remapped video plays without sound. Turn off <strong>Enable Time Remap</strong> to control the volume of normal playback.';
  return '';
}

function addVolumeSection(clip) {
  const isVideo = clip.kind === 'video';
  const unavailable = volumeUnavailableReason(clip);
  const usable = !unavailable;
  const sec = addSection(bodyEl, 'Audio', {
    icon: 'volume',
    action: usable ? { label: 'Reset', icon: 'refresh', title: 'Reset volume to 100% and clear volume keyframes', onClick: () => {
      commit('Reset audio properties', () => { clip.props.volume = 100; dropKeyframes(clip, 'props.volume'); });
      toast('Audio properties reset');
    } } : undefined,
  });
  if (!usable) {
    // Silent video clips still get the section so it is clear where the
    // volume setting is, or why it is not available.
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = unavailable;
    sec.appendChild(hint);
    return;
  }
  sec.appendChild(makeValueControl({
    label: 'Volume', min: 0, max: 100, step: 1, unit: '%', def: 100,
    getValue: () => evalPath(clip, 'props.volume', clipLocalTime(clip), clip.props.volume ?? 100),
    onChange: (v) => setPathValue(clip.id, 'props.volume', v),
    keyframe: { clipId: clip.id, path: 'props.volume' },
    hint: isVideo
      ? 'Volume of the sound inside this video clip. Click ♦ to keyframe it; 0% mutes the sound. Used in preview and MP4 export.'
      : 'Clip volume. Click ♦ to keyframe it; Fade In / Fade Out animations add volume keyframes automatically.',
  }));
  const hint = document.createElement('div');
  hint.className = 'insp-hint';
  if (isVideo) {
    hint.innerHTML = `The sound built into the video follows this volume in preview and MP4 export. Right-click the clip and choose <strong>Extract Audio to Audio Layer</strong> to move the sound to its own audio clip. Press <kbd>U</kbd> to edit volume keyframes and ease curves.`;
  } else {
    hint.innerHTML = `Use <strong>Animations → In / Out</strong> (Fade In, Fade Out) to fade this audio automatically, then press <kbd>U</kbd> to fine-tune the volume keyframes and ease curves.`;
  }
  sec.appendChild(hint);
}

function addVoiceToolsSection(clip) {
  // AI voice tools: stereo centre/side separation (not neural source separation).
  const aiSec = addSection(bodyEl, 'AI Voice Tools', { icon: 'sparkle' });
  aiSec.appendChild(makeSegmentedControl({
    label: 'Voice processing',
    options: [
      { value: '', label: 'Off', title: 'No voice processing' },
      { value: 'isolate', label: 'Isolate Voice', title: 'Keep centre-panned voice, reduce stereo sides', icon: 'volume' },
      { value: 'remove', label: 'Remove Voice', title: 'Cancel centre-panned voice', icon: 'mute' },
    ],
    getValue: () => clip.voiceAi || '',
    onChange: (v) => setVoiceAi(clip.id, v),
    hint: 'Centre-channel stereo separation. Best on stereo recordings where the voice is centred. Preview uses Web Audio; MP4 export uses an equivalent FFmpeg channel matrix.',
  }));
  const aiHint = document.createElement('div');
  aiHint.className = 'insp-hint';
  aiHint.innerHTML = 'These tools use stereo centre/side separation (not a neural model). For best results use a stereo clip with the voice mixed in the centre.';
  aiSec.appendChild(aiHint);
}

function addTransformSection(clip) {
  if (clip.kind === 'audio') return;
  const sec = addSection(bodyEl, clip.kind === 'text' ? 'Transform' : 'Transform & Motion', {
    icon: 'crop',
    action: { label: 'Reset', icon: 'refresh', title: 'Reset all transform properties and delete their keyframes', onClick: () => resetTransform(clip) },
  });
  if (clip.kind === 'adjustment') {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = 'Adjustment layers apply their <strong>Color</strong> and <strong>Effects</strong> to every track below them in the timeline at the same time.';
    sec.appendChild(hint);
    addPropSlider(sec, clip, 'opacity', { hint: 'Strength of this adjustment layer. Click ♦ to keyframe it.' });
    return;
  }
  if (clip.kind === 'audio') return;
  addPropSlider(sec, clip, 'x');
  addPropSlider(sec, clip, 'y');
  addPropSlider(sec, clip, 'scale');
  addPropSlider(sec, clip, 'rotation');
  addPropSlider(sec, clip, 'opacity');
  addPropSlider(sec, clip, 'blur');
  // 3D layer switch: the 3D Camera moves only layers with this on.
  sec.appendChild(makeToggleControl({
    label: '3D Layer',
    hint: 'Turn this on so the 3D Camera moves this layer. 2D layers ignore the camera.',
    getValue: () => !!(clip.props && clip.props.is3D),
    onChange: (on) => commit(on ? 'Enable 3D Layer' : 'Disable 3D Layer', () => { clip.props.is3D = !!on; }),
  }));
  if (clip.props && clip.props.is3D) {
    addPropSlider(sec, clip, 'z', { hint: 'Depth of this layer: positive comes closer to the camera (grows and drifts more), negative moves away.' });
  }
  const toggles = document.createElement('div');
  toggles.className = 'insp-toggle-row';
  toggles.appendChild(makeToggleControl({
    label: 'Mirror Horizontal', hint: 'Mirror the clip left to right (Flip Horizontal)',
    getValue: () => !!clip.props.flipH, onChange: (on) => setClipField(clip.id, 'props.flipH', on),
  }));
  toggles.appendChild(makeToggleControl({
    label: 'Mirror Vertical', hint: 'Mirror the clip upside down (Flip Vertical)',
    getValue: () => !!clip.props.flipV, onChange: (on) => setClipField(clip.id, 'props.flipV', on),
  }));
  toggles.appendChild(makeToggleControl({
    label: 'Invert Colours', hint: 'Invert colors in real time (negative)',
    getValue: () => !!clip.props.invert, onChange: (on) => toggleClipFlag(clip.id, 'invert', 'Invert Colours'),
  }));
  if (clip.kind === 'video' && !clip.freeze) {
    toggles.appendChild(makeToggleControl({
      label: 'Reverse Video', hint: 'Play the source clip backwards (frame-accurate in preview and export)',
      getValue: () => !!clip.reverse, onChange: (on) => toggleClipFlag(clip.id, 'reverse', 'Reverse Video'),
    }));
  }
  sec.appendChild(toggles);
  const gizmoHint = document.createElement('div');
  gizmoHint.className = 'insp-hint';
  gizmoHint.innerHTML = 'Tip: in the preview you can drag the clip to move it, drag a corner to scale, and drag the top handle to rotate.';
  sec.appendChild(gizmoHint);
  if (clip.kind === 'video' || clip.kind === 'image') {
    const fitRow = makeSelectControl({
      label: 'Fit Mode',
      options: [{ value: 'cover', label: 'Fill frame (crop edges)' }, { value: 'contain', label: 'Fit inside (letterbox)' }],
      getValue: () => clip.props.fit || 'cover',
      onChange: (v) => setClipField(clip.id, 'props.fit', v),
      hint: 'How the media fills the project frame.',
    });
    sec.appendChild(fitRow);
  }
  const blendOpts = [
    { value: 'normal', label: 'Normal' }, { value: 'screen', label: 'Screen' }, { value: 'multiply', label: 'Multiply' },
    { value: 'overlay', label: 'Overlay' }, { value: 'soft-light', label: 'Soft Light' }, { value: 'lighten', label: 'Lighten' },
    { value: 'darken', label: 'Darken' }, { value: 'hard-light', label: 'Hard Light' },
  ];
  sec.appendChild(makeSelectControl({
    label: 'Blend Mode', options: blendOpts,
    getValue: () => clip.props.blend || 'normal',
    onChange: (v) => setClipField(clip.id, 'props.blend', v),
    hint: 'How this clip blends with the tracks underneath it.',
  }));

  // Motion Tile directly in Transform (keyframable like every other prop).
  const tileWrap = document.createElement('div');
  tileWrap.className = 'insp-subgroup';
  tileWrap.innerHTML = `<div class="insp-subgroup-title">Motion Tile</div>`;
  tileWrap.appendChild(makeValueControl({
    label: 'Tile Amount', min: 0, max: 100, step: 1, unit: '%', def: 0,
    getValue: () => evalProp(clip, 'tile'),
    onChange: (v) => setPathValue(clip.id, 'props.tile', v),
    keyframe: { clipId: clip.id, path: 'props.tile' },
    hint: 'Repeats the clip in a tile grid. 0% is off; higher values make smaller tiles. Click ♦ to animate it.',
  }));
  tileWrap.appendChild(makeValueControl({
    label: 'Tile Scale', min: 25, max: 200, step: 1, unit: '%', def: 100,
    getValue: () => evalProp(clip, 'tileScale'),
    onChange: (v) => setPathValue(clip.id, 'props.tileScale', v),
    keyframe: { clipId: clip.id, path: 'props.tileScale' },
    hint: 'Scales each repeated tile inside its cell.',
  }));
  tileWrap.appendChild(makeValueControl({
    label: 'Tile Offset X', min: -100, max: 100, step: 1, unit: '%', def: 0,
    getValue: () => evalProp(clip, 'tileOffsetX'),
    onChange: (v) => setPathValue(clip.id, 'props.tileOffsetX', v),
    keyframe: { clipId: clip.id, path: 'props.tileOffsetX' },
    hint: 'Slides the tile grid left/right. Animate it for an endless scrolling wall of tiles.',
  }));
  tileWrap.appendChild(makeValueControl({
    label: 'Tile Offset Y', min: -100, max: 100, step: 1, unit: '%', def: 0,
    getValue: () => evalProp(clip, 'tileOffsetY'),
    onChange: (v) => setPathValue(clip.id, 'props.tileOffsetY', v),
    keyframe: { clipId: clip.id, path: 'props.tileOffsetY' },
    hint: 'Slides the tile grid up/down.',
  }));
  tileWrap.appendChild(makeToggleControl({
    label: 'Mirror Edges', hint: 'Mirror every other tile so the seams join cleanly',
    getValue: () => !(clip.props && clip.props.tileMirror === false),
    onChange: (on) => commit('Motion Tile mirror', () => { clip.props.tileMirror = !!on; }),
  }));
  const tileHint = document.createElement('div');
  tileHint.className = 'insp-hint';
  tileHint.innerHTML = 'Motion Tile repeats this clip and joins the tiles with mirrored seams. Combine it with Scale and Rotation, or keyframe Tile Offset for a moving tile wall.';
  tileWrap.appendChild(tileHint);
  sec.appendChild(tileWrap);
}

/* ---------------- Properties: Mask ---------------- */

const MASK_KINDS = ['video', 'image', 'solid', 'compound', 'text'];

function commitMask(clip, label, fn, opts = {}) {
  commit(label, () => {
    if (!clip.mask) return;
    fn(clip.mask);
    clip.mask = normalizeMask(clip.mask);
  }, opts);
}

function maskShapeButton(clip, shapeId, active) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn btn-ghost btn-sm insp-mask-shape ${active ? 'active' : ''}`;
  b.dataset.shape = shapeId;
  const s = MASK_SHAPES.find((x) => x.id === shapeId);
  const label = shapeId === 'pen' ? (clip.mask && clip.mask.shape === 'pen' ? 'Redraw Pen' : 'Draw with Pen') : (s ? s.label : shapeId);
  b.innerHTML = `${icon(shapeId === 'pen' ? 'pen' : 'mask')}<span>${escapeHtml(label)}</span>`;
  b.title = shapeId === 'pen'
    ? 'Draw a custom mask outline on the preview: click to add points, then click the first point or press Enter to close it.'
    : `Mask the clip with a ${label.toLowerCase()} shape.`;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (shapeId === 'pen') { startPenMask(clip.id); return; }
    if (clip.mask && clip.mask.shape === shapeId) return;
    if (!clip.mask) {
      commit('Add mask', () => { clip.mask = defaultMask(shapeId); });
      toast(`${maskShapeLabel(shapeId)} mask added — drag it in the preview to move or resize it`, 'success', 2200);
      return;
    }
    commitMask(clip, 'Change mask shape', (m) => { m.shape = shapeId; }, {});
  });
  return b;
}

function addMaskSection(clip) {
  if (!MASK_KINDS.includes(clip.kind)) return;
  const mask = clip.mask;
  const drawing = penState();
  const penHere = !!(drawing.active && drawing.clipId === clip.id);
  const sec = addSection(bodyEl, 'Mask', {
    icon: 'mask',
    action: mask ? {
      label: 'Remove', icon: 'trash', className: 'danger-text', title: 'Remove the mask and show the whole clip again',
      onClick: () => {
        if (penHere) cancelPenMask();
        commit('Remove mask', () => { clip.mask = null; });
        toast('Mask removed');
      },
    } : null,
  });

  if (penHere) {
    const hint = document.createElement('div');
    hint.className = 'insp-hint insp-mask-pen-hint';
    hint.innerHTML = `<strong>Pen tool:</strong> click the preview to add points (${drawing.count} placed). Click the first point or press <kbd>Enter</kbd> to close the shape. <kbd>Backspace</kbd> removes the last point, <kbd>Esc</kbd> cancels.`;
    sec.appendChild(hint);
    const row = document.createElement('div');
    row.className = 'insp-mini-actions';
    row.innerHTML = `<button type="button" class="btn btn-primary btn-sm" id="mask-pen-finish" ${drawing.count < 3 ? 'disabled' : ''}>${icon('check')}<span>Finish Outline</span></button><button type="button" class="btn btn-ghost btn-sm" id="mask-pen-cancel">${icon('close')}<span>Cancel</span></button>`;
    row.querySelector('#mask-pen-finish').addEventListener('click', () => finishPenMask());
    row.querySelector('#mask-pen-cancel').addEventListener('click', () => cancelPenMask());
    sec.appendChild(row);
  }

  if (!mask) {
    if (!penHere) {
      const hint = document.createElement('div');
      hint.className = 'insp-hint';
      hint.innerHTML = 'Cut this clip into a shape. Pick a premade shape, or draw your own outline with the <strong>Pen</strong> tool on the preview. Every mask can be resized and feathered.';
      sec.appendChild(hint);
      const grid = document.createElement('div');
      grid.className = 'insp-mask-shapes';
      for (const s of MASK_SHAPES) grid.appendChild(maskShapeButton(clip, s.id, false));
      sec.appendChild(grid);
    }
    return;
  }

  // Shape switcher: premade shapes and the Pen tool.
  const chips = document.createElement('div');
  chips.className = 'insp-mask-shapes'; 
  for (const s of MASK_SHAPES) chips.appendChild(maskShapeButton(clip, s.id, mask.shape === s.id && !penHere));
  sec.appendChild(chips);

  if (mask.shape === 'pen' && !penHere) {
    const note = document.createElement('div');
    note.className = 'insp-hint';
    note.innerHTML = `Custom pen outline · ${(mask.points || []).length} points. Drag the round points in the preview to reshape it.`;
    sec.appendChild(note);
  }

  // Feather + invert.
  sec.appendChild(makeValueControl({
    label: 'Feather', min: 0, max: 100, step: 1, unit: '%', def: 0,
    getValue: () => (clip.mask ? clip.mask.feather : 0),
    onChange: (v) => commitMask(clip, 'Mask feather', (m) => { m.feather = v; }, { coalesce: `mask-feather:${clip.id}` }),
    hint: 'Softens the mask edge. 0% is a crisp cut; higher values blend the edge into the frame.',
  }));
  sec.appendChild(makeToggleControl({
    label: 'Invert Mask', hint: 'Cut out the inside of the shape and keep the rest of the clip',
    getValue: () => !!(clip.mask && clip.mask.inverted),
    onChange: (on) => commitMask(clip, on ? 'Invert mask' : 'Un-invert mask', (m) => { m.inverted = !!on; }),
  }));

  // Size, position and rotation (also draggable in the preview).
  sec.appendChild(makeValueControl({
    label: 'Width', min: 5, max: 300, step: 1, unit: '%', def: 70,
    getValue: () => (clip.mask ? clip.mask.width : 70),
    onChange: (v) => commitMask(clip, 'Mask width', (m) => { m.width = v; }, { coalesce: `mask-width:${clip.id}` }),
    hint: 'Mask width as a share of the frame. Drag the side handles in the preview for the same control.',
  }));
  sec.appendChild(makeValueControl({
    label: 'Height', min: 5, max: 300, step: 1, unit: '%', def: 70,
    getValue: () => (clip.mask ? clip.mask.height : 70),
    onChange: (v) => commitMask(clip, 'Mask height', (m) => { m.height = v; }, { coalesce: `mask-height:${clip.id}` }),
    hint: 'Mask height as a share of the frame. Drag the top or bottom handles in the preview for the same control.',
  }));
  sec.appendChild(makeValueControl({
    label: 'Position X', min: -100, max: 100, step: 0.5, unit: '%', def: 0,
    getValue: () => (clip.mask ? clip.mask.x : 0),
    onChange: (v) => commitMask(clip, 'Move mask', (m) => { m.x = v; }, { coalesce: `mask-x:${clip.id}` }),
    hint: 'Moves the mask left or right. You can also drag the shape inside the preview.',
  }));
  sec.appendChild(makeValueControl({
    label: 'Position Y', min: -100, max: 100, step: 0.5, unit: '%', def: 0,
    getValue: () => (clip.mask ? clip.mask.y : 0),
    onChange: (v) => commitMask(clip, 'Move mask', (m) => { m.y = v; }, { coalesce: `mask-y:${clip.id}` }),
    hint: 'Moves the mask up or down.',
  }));
  sec.appendChild(makeValueControl({
    label: 'Rotation', min: -180, max: 180, step: 0.5, unit: '°', def: 0,
    getValue: () => (clip.mask ? clip.mask.rotation : 0),
    onChange: (v) => commitMask(clip, 'Rotate mask', (m) => { m.rotation = v; }, { coalesce: `mask-rot:${clip.id}` }),
    hint: 'Rotates the mask around its centre. Drag the round knob in the preview to rotate freely.',
  }));

  const tip = document.createElement('div');
  tip.className = 'insp-hint';
  tip.innerHTML = 'The mask cuts the finished layer, so it clips the clip’s effects and colour too. In the preview: drag the shape to move it, drag a handle to resize it, drag the round knob to rotate it.';
  sec.appendChild(tip);
}

/* ---------------- Properties: 3D Camera ---------------- */

function addCameraSection(clip) {
  const sec = addSection(bodyEl, '3D Camera', {
    icon: 'camera',
    action: { label: 'Reset', icon: 'refresh', title: 'Reset every camera setting and delete camera keyframes', onClick: () => {
      const d = defaultProps('camera');
      commit('Reset 3D Camera', () => {
        for (const k of ['camX', 'camY', 'camZ', 'camZoom', 'camRotX', 'camRotY', 'camRotZ', 'camEnabled']) clip.props[k] = d[k];
        dropKeyframes(clip, ['props.camX', 'props.camY', 'props.camZ', 'props.camZoom', 'props.camRotX', 'props.camRotY', 'props.camRotZ']);
      });
      toast('3D Camera reset');
    } },
  });
  sec.appendChild(makeToggleControl({
    label: 'Camera Active', hint: 'Turn the camera off to compare the 2D result. Only layers with 3D Layer on are affected.',
    getValue: () => !(clip.props && clip.props.camEnabled === false),
    onChange: (on) => commit(on ? 'Enable 3D Camera' : 'Disable 3D Camera', () => { clip.props.camEnabled = !!on; }),
  }));
  const hint = document.createElement('div');
  hint.className = 'insp-hint';
  hint.innerHTML = 'The camera moves <strong>only layers with 3D Layer turned on</strong> (video, image, text, solid and compound clips). Open a clip’s Transform and switch on <strong>3D Layer</strong>, then set its depth. Every camera setting below can be keyframed with ♦.';
  sec.appendChild(hint);
  const defs = [
    ['camX', 'Pan X', 'Moves the camera left/right. 3D layers shift by their depth.'],
    ['camY', 'Pan Y', 'Moves the camera up/down. 3D layers shift by their depth.'],
    ['camZ', 'Dolly / Push In', 'Positive pushes the camera forward (layers grow, near layers grow more).'],
    ['camZoom', 'Zoom', 'Camera zoom (focal length).'],
    ['camRotX', 'Tilt (X Orbit)', 'Pitches the camera; near 3D layers drift vertically for parallax.'],
    ['camRotY', 'Orbit (Y Pan)', 'Swings the camera around; near 3D layers shift sideways for parallax.'],
    ['camRotZ', 'Roll (Z Rotation)', 'Rotates the camera and every 3D layer on screen.'],
  ];
  for (const [key, label, tip] of defs) {
    const pd = PROP_DEFS[key];
    const path = `props.${key}`;
    sec.appendChild(makeValueControl({
      label, min: pd.min, max: pd.max, step: pd.step, unit: pd.unit || '', def: pd.def,
      getValue: () => evalPath(clip, path, clipLocalTime(clip), pd.def),
      onChange: (v) => setPathValue(clip.id, path, v),
      keyframe: { clipId: clip.id, path },
      hint: `${tip} Click ♦ to keyframe at the playhead.`,
    }));
  }
  const note = document.createElement('div');
  note.className = 'insp-hint';
  note.innerHTML = 'Tip: keyframe Orbit or Tilt together with a clip’s depth to create a parallax move. Move the playhead to different times to animate the camera.';
  sec.appendChild(note);
}

/* ---------------- Properties: Text ---------------- */

const FONT_OPTIONS = [
  { value: "'Segoe UI', 'Inter', system-ui, sans-serif", label: 'Segoe UI / Inter (clean sans)' },
  { value: "Arial, Helvetica, sans-serif", label: 'Arial' },
  { value: "Verdana, Geneva, sans-serif", label: 'Verdana' },
  { value: "Tahoma, Geneva, sans-serif", label: 'Tahoma' },
  { value: "Georgia, 'Times New Roman', serif", label: 'Georgia (serif)' },
  { value: "'Times New Roman', Times, serif", label: 'Times New Roman' },
  { value: "Impact, 'Arial Black', sans-serif", label: 'Impact (display)' },
  { value: "'Trebuchet MS', sans-serif", label: 'Trebuchet MS' },
  { value: "'Courier New', monospace", label: 'Courier New (mono)' },
];

function addTextSection(clip) {
  const sec = addSection(bodyEl, 'Text', {
    icon: 'text',
    action: { label: 'Reset', icon: 'refresh', title: 'Reset text styling to defaults (your text content stays)', onClick: () => {
      const d = defaultProps('text');
      commit('Reset text styling', () => {
        const keepText = clip.props.text;
        for (const k of ['fontFamily', 'fontSize', 'color', 'accentColor', 'bold', 'shadow', 'box', 'boxColor', 'boxOpacity', 'letterSpacing']) clip.props[k] = d[k];
        clip.props.text = keepText;
        dropKeyframes(clip, ['props.fontSize', 'props.letterSpacing']);
      });
      toast('Text styling reset');
    } },
  });
  const field = document.createElement('div');
  field.className = 'insp-textarea-wrap';
  field.innerHTML = `<label class="ctl-label" for="insp-text-input">Text content</label><textarea id="insp-text-input" class="insp-textarea" rows="3" spellcheck="false" placeholder="Type your text…"></textarea>`;
  const ta = field.querySelector('textarea');
  ta.value = clip.props.text || '';
  ta.addEventListener('focus', () => beginGesture('Edit text'));
  ta.addEventListener('input', () => setClipField(clip.id, 'props.text', ta.value));
  ta.addEventListener('blur', () => endGesture());
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { ta.blur(); }
    e.stopPropagation();
  });
  sec.appendChild(field);

  sec.appendChild(makeSelectControl({
    label: 'Font', options: FONT_OPTIONS,
    getValue: () => clip.props.fontFamily || FONT_OPTIONS[0].value,
    onChange: (v) => setClipField(clip.id, 'props.fontFamily', v),
  }));
  // Add current family if custom.
  const fam = clip.props.fontFamily;
  if (fam && !FONT_OPTIONS.some((o) => o.value === fam)) {
    const sel = sec.querySelector('select');
    if (sel) { const opt = document.createElement('option'); opt.value = fam; opt.textContent = fam; sel.appendChild(opt); sel.value = fam; }
  }

  const fd = PROP_DEFS.fontSize;
  sec.appendChild(makeValueControl({
    label: 'Font Size', min: fd.min, max: fd.max, step: fd.step, unit: fd.unit,
    getValue: () => evalPath(clip, 'props.fontSize', clipLocalTime(clip), fd.def),
    onChange: (v) => setPathValue(clip.id, 'props.fontSize', v),
    keyframe: { clipId: clip.id, path: 'props.fontSize' },
    hint: 'Animate the font size with keyframes using the diamond.',
  }));

  sec.appendChild(makeColorControl({
    label: 'Text Color',
    getValue: () => clip.props.color || '#ffffff',
    onChange: (v) => setClipField(clip.id, 'props.color', v),
  }));

  sec.appendChild(makeColorControl({
    label: 'Accent Color',
    getValue: () => clip.props.accentColor || '#ff3b4e',
    onChange: (v) => setClipField(clip.id, 'props.accentColor', v),
  }));
  const kineticHint = document.createElement('div');
  kineticHint.className = 'insp-hint';
  kineticHint.innerHTML = 'Kinetic text looks (Animations → Text): wrap words in <strong>*stars*</strong> to paint them in the Accent Color (e.g. <code>RICK YOU CAN\'T\nAND EXPECT\n*THE GOOD GUY*</code>). For phrase-swap looks, separate phrases with <strong>|</strong> (e.g. <code>THE GOOD GUY|NOT ANYMORE</code>).';
  sec.appendChild(kineticHint);

  const styleRow = document.createElement('div');
  styleRow.className = 'insp-toggle-row';
  styleRow.appendChild(makeToggleControl({
    label: 'Bold', getValue: () => clip.props.bold !== false,
    onChange: (v) => setClipField(clip.id, 'props.bold', v),
  }));
  styleRow.appendChild(makeToggleControl({
    label: 'Shadow', getValue: () => clip.props.shadow !== false,
    onChange: (v) => setClipField(clip.id, 'props.shadow', v),
  }));
  styleRow.appendChild(makeToggleControl({
    label: 'Text Box', getValue: () => !!clip.props.box,
    onChange: (v) => setClipField(clip.id, 'props.box', v),
  }));
  sec.appendChild(styleRow);

  sec.appendChild(makeValueControl({
    label: 'Letter Spacing', min: -20, max: 120, step: 0.5, decimals: 1, unit: 'px',
    getValue: () => evalProp(clip, 'letterSpacing'),
    onChange: (v) => setPathValue(clip.id, 'props.letterSpacing', v),
    keyframe: { clipId: clip.id, path: 'props.letterSpacing' },
    hint: 'Letter spacing is animatable — use the diamond for tracking animations.',
  }));

  const boxWrap = document.createElement('div');
  boxWrap.className = 'insp-subgroup';
  boxWrap.innerHTML = `<div class="insp-subgroup-title">Text Box Style</div>`;
  boxWrap.appendChild(makeColorControl({
    label: 'Box Color', getValue: () => clip.props.boxColor || '#000000',
    onChange: (v) => setClipField(clip.id, 'props.boxColor', v),
  }));
  boxWrap.appendChild(makeValueControl({
    label: 'Box Opacity', min: 0, max: 1, step: 0.02, decimals: 2,
    getValue: () => clip.props.boxOpacity ?? 0.55,
    onChange: (v) => setClipField(clip.id, 'props.boxOpacity', v),
  }));
  sec.appendChild(boxWrap);
}

/* ---------------- Properties: Animations ---------------- */

function addAnimationsSection(clip) {
  const sec = addSection(bodyEl, 'Animations', {
    icon: 'animations',
    action: { label: 'Add Animation', icon: 'plus', onClick: () => emit('left-tab-request', 'animations') },
  });
  if ((clip.animations || []).length) {
    const resetAnim = document.createElement('button');
    resetAnim.type = 'button';
    resetAnim.className = 'btn btn-ghost btn-xs insp-inline-reset';
    resetAnim.id = 'anim-reset-all';
    resetAnim.title = 'Remove every animation and its keyframes from this clip';
    resetAnim.innerHTML = `${icon('refresh')}<span>Remove All Animations</span>`;
    resetAnim.addEventListener('click', () => {
      const ids = new Set((clip.animations || []).map((a) => a.id));
      commit('Reset animations', () => {
        clip.animations = [];
        for (const path of Object.keys(clip.keyframes || {})) {
          clip.keyframes[path] = clip.keyframes[path].filter((k) => !ids.has(k.animId));
          if (!clip.keyframes[path].length) delete clip.keyframes[path];
        }
      });
      toast('Animations removed');
    });
    sec.appendChild(resetAnim);
  }
  const anims = clip.animations || [];
  if (!anims.length) {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = `No animations yet. Open the <strong>Animations</strong> tab to add In, Out, Loop and Combo motion — all keyframes stay editable in the Ease Graph.`;
    sec.appendChild(hint);
    return;
  }
  const list = document.createElement('div');
  list.className = 'anim-list';
  for (const a of anims) {
    const chip = document.createElement('div');
    chip.className = 'anim-chip';
    chip.innerHTML = `<span class="anim-chip-ic">${icon('animations')}</span><span class="anim-chip-name">${escapeHtml(a.name)}</span><button type="button" class="anim-chip-x" title="Remove ${escapeHtml(a.name)}" aria-label="Remove ${escapeHtml(a.name)}">${icon('close')}</button>`;
    chip.querySelector('button').addEventListener('click', () => removeAnimationFromClip(clip.id, a.id));
    list.appendChild(chip);
  }
  sec.appendChild(list);
  const row = document.createElement('div');
  row.className = 'insp-mini-actions';
  row.innerHTML = `<button type="button" class="btn btn-ghost btn-xs" id="anim-show-kf">${icon('diamond')}<span>Show Keyframes (U)</span></button>`;
  row.querySelector('#anim-show-kf').addEventListener('click', () => toggleKeyframesPanel(true));
  sec.appendChild(row);
}

/* ---------------- Properties: Transition ---------------- */

function addTransitionSection(clip) {
  const sec = addSection(bodyEl, 'Transition', {
    icon: 'transitions',
    action: { label: 'Browse', icon: 'plus', onClick: () => emit('left-tab-request', 'transitions') },
  });
  const tr = clip.transitionOut;
  if (!tr || !tr.id) {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = 'No transition. Add one to blend the end of this clip into the next clip on the same track.';
    sec.appendChild(hint);
    return;
  }
  const def = transitionById(tr.id);
  if (!def) {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = `Unknown transition “${escapeHtml(tr.id)}”.`;
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'btn btn-ghost btn-sm'; rm.textContent = 'Remove transition';
    rm.addEventListener('click', () => commit('Remove transition', () => { clip.transitionOut = null; }));
    sec.appendChild(rm);
    return;
  }
  const title = document.createElement('div');
  title.className = 'insp-subgroup-title';
  title.innerHTML = `${icon('transitions')}${escapeHtml(def.name)}<span class="badge">${escapeHtml((def.cat || '').toString())}</span>`;
  sec.appendChild(title);
  if (def.desc) {
    const desc = document.createElement('div');
    desc.className = 'insp-hint';
    desc.textContent = def.desc;
    sec.appendChild(desc);
  }
  sec.appendChild(makeValueControl({
    label: 'Duration', min: 0.1, max: 3, step: 0.05, decimals: 2, unit: 's', def: 0.6,
    getValue: () => (clip.transitionOut ? clip.transitionOut.duration : 0.6),
    onChange: (v) => setTransitionDuration(clip.id, v),
    onReset: () => setTransitionDuration(clip.id, 0.6),
    hint: 'Transition length, centered on the cut point.',
  }));
  for (const pd of def.params || []) {
    sec.appendChild(makeValueControl({
      label: pd.label, min: pd.min, max: pd.max, step: pd.step ?? 1, unit: pd.unit || '', decimals: 0, def: pd.def,
      getValue: () => {
        const p = clip.transitionOut && clip.transitionOut.params ? clip.transitionOut.params[pd.key] : undefined;
        return p === undefined ? pd.def : p;
      },
      onChange: (v) => setTransitionParam(clip.id, pd.key, v),
      onReset: () => setTransitionParam(clip.id, pd.key, pd.def),
    }));
  }
  const row = document.createElement('div');
  row.className = 'insp-mini-actions';
  row.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" id="trans-reset" title="Reset transition duration and settings">${icon('refresh')}<span>Reset Transition</span></button><button type="button" class="btn btn-ghost btn-sm danger-text" id="trans-remove">${icon('trash')}<span>Remove Transition</span></button>`;
  row.querySelector('#trans-reset').addEventListener('click', () => {
    commit('Reset transition', () => { clip.transitionOut = { id: def.id, duration: 0.6, params: defaultTransitionParams(def) }; });
    toast(`${def.name} transition reset`);
  });
  row.querySelector('#trans-remove').addEventListener('click', () => commit('Remove transition', () => { clip.transitionOut = null; }));
  sec.appendChild(row);
  const note = document.createElement('div');
  note.className = 'insp-hint';
  note.innerHTML = 'Transitions render between two adjacent clips on the same track (next clip must start at this clip’s end).';
  sec.appendChild(note);
}

/* ---------------- Properties: Effects list ---------------- */

function addEffectsListSection(clip) {
  const sec = addSection(bodyEl, 'Effects', {
    icon: 'effects',
    action: { label: 'Add Effect', icon: 'plus', onClick: () => emit('left-tab-request', 'effects') },
  });
  const effects = clip.effects || [];
  if (!effects.length) {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = 'No effects on this clip yet. Add one from the <strong>Effects</strong> tab — each effect opens its own settings tab next to Properties.';
    sec.appendChild(hint);
    return;
  }
  const list = document.createElement('div');
  list.className = 'fx-list';
  effects.forEach((fx, index) => {
    const def = effectById(fx.effectId);
    if (!def) return;
    const keyCount = Object.entries(clip.keyframes || {}).reduce((n, [path, arr]) => n + (path.startsWith(`fx.${fx.id}.`) && Array.isArray(arr) ? arr.length : 0), 0);
    const row = document.createElement('div');
    row.className = `fx-item ${fx.enabled === false ? 'is-off' : ''}`;
    row.dataset.fxId = fx.id;
    row.innerHTML = `
      <button type="button" class="fx-item-main" title="Open ${escapeHtml(def.name)} settings${def.previewOnly ? ' (rendered frame by frame in MP4 export)' : ''}">
        <span class="fx-item-ic">${icon('effects')}</span>
        <span class="fx-item-text">
          <strong>${escapeHtml(def.name)}</strong>
          <span>${escapeHtml(categoryLabel(def.cat))}${def.previewOnly ? ' · <em class="fx-po-inline">Frame-rendered in export</em>' : ''}${keyCount ? ` · <em>${icon('diamond')} ${keyCount} keyframe${keyCount === 1 ? '' : 's'}</em>` : ''}${fx.enabled === false ? ' · Disabled' : ''}</span>
        </span>
      </button>
      <div class="fx-item-btns">
        <button type="button" class="icon-btn" data-act="toggle" title="${fx.enabled === false ? 'Enable effect' : 'Disable effect'}">${icon(fx.enabled === false ? 'eyeOff' : 'eye')}</button>
        <button type="button" class="icon-btn" data-act="up" title="Move effect earlier" ${index === 0 ? 'disabled' : ''}>${icon('chevronDown', 'rot-up')}</button>
        <button type="button" class="icon-btn" data-act="down" title="Move effect later" ${index === effects.length - 1 ? 'disabled' : ''}>${icon('chevronDown')}</button>
        <button type="button" class="icon-btn danger" data-act="remove" title="Remove effect">${icon('trash')}</button>
      </div>`;
    row.querySelector('.fx-item-main').addEventListener('click', () => openEffectTab(clip.id, fx.id));
    row.querySelector('[data-act="toggle"]').addEventListener('click', (e) => { e.stopPropagation(); toggleEffect(clip.id, fx.id); });
    row.querySelector('[data-act="up"]').addEventListener('click', (e) => { e.stopPropagation(); moveEffect(clip.id, fx.id, -1); });
    row.querySelector('[data-act="down"]').addEventListener('click', (e) => { e.stopPropagation(); moveEffect(clip.id, fx.id, 1); });
    row.querySelector('[data-act="remove"]').addEventListener('click', (e) => { e.stopPropagation(); removeEffect(clip.id, fx.id); });
    list.appendChild(row);
  });
  sec.appendChild(list);
  const clearRow = document.createElement('div');
  clearRow.className = 'insp-mini-actions';
  const clearAll = document.createElement('button');
  clearAll.type = 'button';
  clearAll.id = 'fx-clear-all';
  clearAll.className = 'btn btn-ghost btn-sm danger-text';
  clearAll.title = 'Remove every effect from this clip and delete all of their keyframes';
  clearAll.innerHTML = `${icon('trash')}<span>Remove All Effects (${effects.length})</span>`;
  clearAll.addEventListener('click', () => {
    const n = removeAllEffects(clip.id);
    if (n) toast(`Removed ${n} effect${n === 1 ? '' : 's'} from ${clip.name}`);
  });
  clearRow.appendChild(clearAll);
  const resetAll = document.createElement('button');
  resetAll.type = 'button';
  resetAll.id = 'fx-reset-all';
  resetAll.className = 'btn btn-ghost btn-sm';
  resetAll.title = 'Reset every effect on this clip to its default settings and delete effect keyframes';
  resetAll.innerHTML = `${icon('refresh')}<span>Reset All Effects</span>`;
  resetAll.addEventListener('click', () => {
    commit('Reset all effects', () => {
      for (const fx of clip.effects || []) {
        const d = effectById(fx.effectId);
        if (d) fx.params = defaultParams(d);
      }
      dropKeyframes(clip, 'fx.');
    });
    toast('All effects reset to defaults');
  });
  clearRow.appendChild(resetAll);
  sec.appendChild(clearRow);
  const hint = document.createElement('div');
  hint.className = 'insp-hint';
  hint.innerHTML = `Click an effect to open its settings tab. Effect order matters — effects are applied top to bottom.`;
  sec.appendChild(hint);
}

/* ---------------- Properties: Solid, Time Remap, AI Tools, Compound ---------------- */

function addSolidSection(clip) {
  const sec = addSection(bodyEl, 'Solid Colour', {
    icon: 'palette',
    action: { label: 'Reset', icon: 'refresh', title: 'Reset solid colour to the default red', onClick: () => {
      commit('Reset solid colour', () => { clip.props.solidColor = '#ff5b5b'; });
      toast('Solid colour reset');
    } },
  });
  sec.appendChild(makeColorControl({
    label: 'Colour',
    getValue: () => (clip.props && clip.props.solidColor) || '#ff5b5b',
    onChange: (v) => commit('Change solid colour', () => { clip.props.solidColor = String(v).toLowerCase(); }, { coalesce: `solid:${clip.id}` }),
  }));
  const hint = document.createElement('div');
  hint.className = 'insp-hint';
  hint.innerHTML = 'A solid is a single-colour picture layer that can be stretched infinitely. It supports transforms, keyframes, effects and transitions like normal footage.';
  sec.appendChild(hint);
}

function addTimeRemapSection(clip) {
  if (clip.kind !== 'video' || clip.freeze) return;
  const sec = addSection(bodyEl, 'Time Remap', { icon: 'speed' });
  const active = timeRemapActive(clip);
  sec.appendChild(makeToggleControl({
    label: 'Enable Time Remap', hint: 'Map timeline time to any source time with editable speed-ramp keys (like After Effects Time Remapping)',
    getValue: () => timeRemapActive(clip), onChange: (on) => setTimeRemapEnabled(clip.id, on),
  }));
  const hint = document.createElement('div');
  hint.className = 'insp-hint';
  hint.innerHTML = 'Each key pairs a <strong>clip time</strong> (seconds from the clip start) with a <strong>source time</strong> (seconds inside the video file). Steeper lines play faster, flat lines freeze, downward lines rewind.';
  sec.appendChild(hint);
  if (!clip.timeRemap || !clip.timeRemap.enabled) return;
  const keys = (clip.timeRemap.keys || []).slice().sort((a, b) => a.t - b.t);
  const list = document.createElement('div');
  list.className = 'trk-keys';
  keys.forEach((k, i) => {
    const row = document.createElement('div');
    row.className = 'trk-key-row';
    row.dataset.keyId = k.id;
    row.appendChild(makeInlineField({
      label: `Key ${i + 1} · Clip time`, unit: 's', decimals: 2, min: 0, max: 3600,
      getValue: () => k.t,
      onCommit: (v) => updateTimeRemapKey(clip.id, k.id, { t: v }),
      hint: 'Timeline time inside this clip where the key sits.',
    }));
    row.appendChild(makeInlineField({
      label: `Key ${i + 1} · Source time`, unit: 's', decimals: 2, min: 0, max: 100000,
      getValue: () => k.value,
      onCommit: (v) => updateTimeRemapKey(clip.id, k.id, { value: v }),
      hint: 'Time in the source video file that plays at this clip time.',
    }));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn trk-key-del';
    del.title = 'Delete time remap key';
    del.innerHTML = icon('trash');
    del.addEventListener('click', () => deleteTimeRemapKey(clip.id, k.id));
    row.appendChild(del);
    list.appendChild(row);
  });
  sec.appendChild(list);
  const actions = document.createElement('div');
  actions.className = 'insp-mini-actions';
  actions.innerHTML = `<button type="button" class="btn btn-ghost btn-xs" id="trk-add-key">${icon('plus')}<span>Add Key at Playhead</span></button><button type="button" class="btn btn-ghost btn-xs" id="trk-reset">${icon('refresh')}<span>Reset</span></button>`;
  actions.querySelector('#trk-add-key').addEventListener('click', () => {
    const local = round(clamp(state.playhead - clip.start, 0, clip.duration), 4);
    addTimeRemapKey(clip.id);
    toast(`Time remap key added at ${local.toFixed(2)}s`, 'success', 1600);
  });
  actions.querySelector('#trk-reset').addEventListener('click', () => resetTimeRemap(clip.id));
  sec.appendChild(actions);
  const note = document.createElement('div');
  note.className = 'insp-hint';
  note.innerHTML = 'Preview is frame-accurate (seeks per frame). MP4 export applies an FFmpeg <code>setpts</code> time-remap expression. Playback of remapped clips is stepped rather than real-time.';
  sec.appendChild(note);
}

function addAiToolsSection(clip) {
  const isVideo = clip.kind === 'video' && clip.assetId;
  const isImage = clip.kind === 'image' && clip.assetId;
  if (!isVideo && !isImage) return;
  const sec = addSection(bodyEl, 'AI Tools', { icon: 'sparkle' });
  const row = document.createElement('div');
  row.className = 'insp-mini-actions ai-tool-row';
  let html = `<button type="button" class="btn btn-ghost btn-sm" id="ai-auto-center">${icon('sparkle')}<span>AI Auto Center</span></button>`;
  if (isVideo && !clip.freeze) html += `<button type="button" class="btn btn-ghost btn-sm" id="ai-face-track">${icon('camera')}<span>AI Face Track…</span></button>`;
  row.innerHTML = html;
  row.querySelector('#ai-auto-center').addEventListener('click', () => { autoCenterClip(clip.id); });
  const ft = row.querySelector('#ai-face-track');
  if (ft) ft.addEventListener('click', () => { openFaceStudio(clip.id); });
  sec.appendChild(row);
  const hint = document.createElement('div');
  hint.className = 'insp-hint';
  hint.innerHTML = isVideo
    ? '<strong>AI Auto Center</strong> samples frames and creates position keys to centre the main subject. <strong>AI Face Tracker</strong> opens its own studio: auto-detect faces with AI or draw a box + nose point, then track X, Y, X+Y, Rotation and Scale.'
    : '<strong>AI Auto Center</strong> finds the main subject in the image and re-centres it with position values.';
  sec.appendChild(hint);
  if (clip.faceTrack && clip.faceTrack.frames) {
    const done = document.createElement('div');
    done.className = 'insp-banner';
    done.innerHTML = `${icon('sparkle')}<span>${escapeHtml(clip.faceTrack.summary || `Face track: ${clip.faceTrack.frames} frames`)}</span>`;
    sec.appendChild(done);
  }
}

function addCompoundSection(clip) {
  if (clip.kind !== 'compound') return;
  const sec = addSection(bodyEl, 'Compound Clip', { icon: 'copy' });
  const inner = (clip.compound && clip.compound.project) || { tracks: [] };
  const lines = [];
  for (const tr of inner.tracks || []) {
    for (const c of tr.clips || []) lines.push(`${tr.name}: ${c.name}`);
  }
  const hint = document.createElement('div');
  hint.className = 'insp-hint';
  hint.innerHTML = `Contains <strong>${lines.length}</strong> nested layer${lines.length === 1 ? '' : 's'} (${lines.length ? escapeHtml(lines.slice(0, 4).join(', ')) : 'empty'}${lines.length > 4 ? ', …' : ''}). Change the clip’s Transform and Effects to affect the whole compound. <em>MP4 export renders this compound frame by frame in the browser, so nested layers and the compound’s own transform/effects are included.</em>`;
  sec.appendChild(hint);
  const row = document.createElement('div');
  row.className = 'insp-mini-actions';
  row.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" id="compound-release">${icon('folder')}<span>Release Compound Clip</span></button>`;
  row.querySelector('#compound-release').addEventListener('click', () => releaseCompoundClip(clip.id));
  sec.appendChild(row);
}

/* ---------------- Properties pane ---------------- */

function renderProperties(clip) {
  const found = getClipTrack(clip.id);
  addClipHeader(clip);
  addTimelineSection(clip, found);
  if (clip.kind === 'camera') { addCameraSection(clip); return; }
  if (clip.kind === 'text') addTextSection(clip);
  if (clip.kind === 'solid') addSolidSection(clip);
  // Audio clips and videos show the same Volume control right below Timeline;
  // for videos it controls the sound embedded in the source footage.
  if (clip.kind === 'audio' || clip.kind === 'video') addVolumeSection(clip);
  if (clip.kind === 'audio') addVoiceToolsSection(clip);
  if (clip.kind === 'compound') addCompoundSection(clip);
  addTransformSection(clip);
  addMaskSection(clip);
  if (clip.kind === 'video') addTimeRemapSection(clip);
  addAiToolsSection(clip);
  addAnimationsSection(clip);
  if (clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'solid' || clip.kind === 'compound') addTransitionSection(clip);
  addEffectsListSection(clip);
}

/* ---------------- Color correction tab ---------------- */

function clearColorKeyframes(clip, keys) {
  const set = new Set(keys);
  for (const key of set) delete clip.keyframes[`color.${key}`];
  state.selectedKfs = (state.selectedKfs || []).filter((s) => !(s.clipId === clip.id && s.path.startsWith('color.') && set.has(s.path.split('.')[1])));
  if (!state.selectedKfs.length) state.graphOpen = false;
}

function renderColorTab(clip) {
  const head = document.createElement('div');
  head.className = 'insp-color-head';
  head.innerHTML = `
    <div class="insp-color-title"><span class="insp-color-ic">${icon('palette')}</span><div><strong>Color Correction</strong><span>${escapeHtml(clip.name)} · live in preview</span></div></div>
    <button type="button" class="btn btn-ghost btn-sm" id="color-reset-all" title="Reset every color setting on this clip">${icon('refresh')}<span>Reset All</span></button>`;
  head.querySelector('#color-reset-all').addEventListener('click', () => {
    commit('Reset color correction', () => {
      clip.color = { ...JSON.parse(JSON.stringify(DEFAULT_COLOR)) };
      for (const path of Object.keys(clip.keyframes || {})) if (path.startsWith('color.')) delete clip.keyframes[path];
      state.selectedKfs = (state.selectedKfs || []).filter((s) => !(s.clipId === clip.id && s.path.startsWith('color.')));
      if (!state.selectedKfs.length) state.graphOpen = false;
    });
    toast('Color settings reset');
  });
  bodyEl.appendChild(head);

  for (const group of COLOR_GROUPS) {
    const resetKeys = group.controls.map((c) => c.key);
    const sec = addSection(bodyEl, group.label, {
      icon: group.id === 'light' ? 'sparkle' : group.id === 'color' ? 'palette' : group.id === 'detail' ? 'sliders' : 'camera',
      action: {
        label: 'Reset', icon: 'refresh', title: `Reset ${group.label} settings`,
        onClick: () => {
          commit(`Reset ${group.label}`, () => {
            for (const c of group.controls) clip.color[c.key] = c.def;
            if (group.id === 'focus') {
              clip.color.gradientColor = DEFAULT_COLOR.gradientColor;
              clip.color.gradientColor2 = DEFAULT_COLOR.gradientColor2;
            }
            clearColorKeyframes(clip, resetKeys);
          });
        },
      },
      className: 'color-section',
    });
    for (const c of group.controls) {
      const path = `color.${c.key}`;
      sec.appendChild(makeValueControl({
        label: c.label, min: c.min, max: c.max, step: c.step ?? 1, unit: c.unit || '', def: c.def,
        getValue: () => evalPath(clip, path, clipLocalTime(clip), c.def),
        onChange: (v) => setPathValue(clip.id, path, v),
        keyframe: { clipId: clip.id, path },
        hint: `${c.label} — click ♦ to keyframe at the playhead.`,
      }));
    }
    if (group.id === 'focus') {
      sec.appendChild(makeColorControl({
        label: 'Gradient Color 1',
        getValue: () => (clip.color && clip.color.gradientColor) || DEFAULT_COLOR.gradientColor,
        onChange: (v) => setClipField(clip.id, 'color.gradientColor', v),
      }));
      sec.appendChild(makeColorControl({
        label: 'Gradient Color 2',
        getValue: () => (clip.color && clip.color.gradientColor2) || DEFAULT_COLOR.gradientColor2,
        onChange: (v) => setClipField(clip.id, 'color.gradientColor2', v),
      }));
    }
  }
  const tip = document.createElement('div');
  tip.className = 'insp-foot-tip';
  tip.innerHTML = `${icon('diamond')}<span>Every color slider has a diamond — click it to add a keyframe at the playhead. Press <kbd>U</kbd> to edit keyframes and their ease curves.</span>`;
  bodyEl.appendChild(tip);
}

/* ---------------- Effect settings tab ---------------- */

function renderEffectTab(tab) {
  const clip = getClip(tab.clipId);
  const fx = clip && (clip.effects || []).find((f) => f.id === tab.fxId);
  const def = fx && effectById(fx.effectId);
  if (!clip || !fx || !def) {
    const empty = document.createElement('div');
    empty.className = 'insp-empty';
    empty.innerHTML = `<div class="insp-empty-art">${icon('effects')}</div><strong>Effect not available</strong><span>It was removed from the clip or this tab belongs to a deleted clip.</span>`;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-ghost btn-sm'; b.innerHTML = `${icon('sliders')}<span>Back to Properties</span>`;
    b.addEventListener('click', () => setRightTab('properties'));
    empty.appendChild(b);
    bodyEl.appendChild(empty);
    return;
  }
  const head = document.createElement('div');
  head.className = 'fx-settings-head';
  head.innerHTML = `
    <div class="fx-settings-top">
      <span class="fx-settings-ic">${icon('effects')}</span>
      <div class="fx-settings-title"><strong>${escapeHtml(def.name)}</strong><span>${escapeHtml(clip.name)} · ${escapeHtml(categoryLabel(def.cat))}</span></div>
      <button type="button" class="icon-btn" id="fx-close-tab" title="Close effect tab">${icon('close')}</button>
    </div>
    <div class="fx-settings-desc">${escapeHtml(def.desc || 'Adjust the effect settings below.')}</div>
    ${def.previewOnly ? `<div class="fx-preview-note">${icon('info')}<span><strong>Frame-rendered in export</strong> — this effect is rendered frame by frame in the browser and is included in the exported MP4. Exports with it take a little longer. On an Adjustment layer it stays preview-only.</span></div>` : ''}`;
  head.querySelector('#fx-close-tab').addEventListener('click', () => closeRightTab(tab.key));
  bodyEl.appendChild(head);

  const tools = document.createElement('div');
  tools.className = 'fx-settings-tools';
  tools.appendChild(makeToggleControl({
    label: fx.enabled === false ? 'Effect disabled' : 'Effect enabled',
    getValue: () => fx.enabled !== false,
    onChange: () => toggleEffect(clip.id, fx.id),
    hint: 'Toggle this effect on or off without removing it.',
  }));
  const btnWrap = document.createElement('div');
  btnWrap.className = 'fx-tools-btns';
  const mk = (id, iconName, title, onClick, extra = '') => {
    const b = document.createElement('button');
    b.type = 'button'; b.id = id; b.className = `btn btn-ghost btn-xs ${extra}`; b.title = title; b.innerHTML = `${icon(iconName)}<span>${title}</span>`; b.addEventListener('click', onClick);
    return b;
  };
  const idx = clip.effects.findIndex((f) => f.id === fx.id);
  btnWrap.appendChild(mk('fx-move-up', 'chevronDown', 'Move Up', () => moveEffect(clip.id, fx.id, -1)));
  btnWrap.querySelector('#fx-move-up .ic').classList.add('rot-up');
  btnWrap.appendChild(mk('fx-move-down', 'chevronDown', 'Move Down', () => moveEffect(clip.id, fx.id, 1)));
  void idx;
  tools.appendChild(btnWrap);
  bodyEl.appendChild(tools);

  if (fx.enabled === false) {
    const warn = document.createElement('div');
    warn.className = 'insp-banner';
    warn.innerHTML = `${icon('eyeOff')}<span>This effect is disabled. Turn <strong>Effect enabled</strong> on to see it in the preview${def.previewOnly ? ' (frame-rendered in MP4 export).' : ' and export'}.</span>`;
    bodyEl.appendChild(warn);
  }

  const kfCount = (path) => ((clip.keyframes[path] || []).length);
  const strip = document.createElement('div');
  strip.className = 'fx-kf-strip';
  strip.innerHTML = `<span class="fx-kf-strip-text" id="fx-kf-count"></span><button type="button" class="btn btn-ghost btn-xs" id="fx-show-kf">${icon('diamond')}<span>Show Keyframes (U)</span></button>`;
  const countEl = strip.querySelector('#fx-kf-count');
  countEl._refresh = () => {
    const paths = def.params.map((p) => `fx.${fx.id}.${p.key}`);
    const total = paths.reduce((n, p) => n + kfCount(p), 0);
    const animated = paths.filter((p) => kfCount(p) > 0).length;
    countEl.innerHTML = total ? `${icon('diamond')}<strong>${total}</strong> keyframe${total === 1 ? '' : 's'} on ${animated} setting${animated === 1 ? '' : 's'}` : `No keyframes on this effect yet — click a ♦ diamond below to animate a setting.`;
    countEl.classList.toggle('has-kf', total > 0);
  };
  strip.querySelector('#fx-show-kf').addEventListener('click', () => toggleKeyframesPanel(true));
  bodyEl.appendChild(strip);

  const paramsSec = addSection(bodyEl, 'Effect Settings', { icon: 'sliders' });
  if (!def.params || !def.params.length) {
    const hint = document.createElement('div');
    hint.className = 'insp-hint';
    hint.innerHTML = 'This effect has no adjustable settings — it applies its built-in look. You can still animate the clip transform and color, or disable it above.';
    paramsSec.appendChild(hint);
  } else {
    for (const pd of def.params) {
      const path = `fx.${fx.id}.${pd.key}`;
      const step = pd.step ?? 1;
      if (pd.type === 'color') {
        paramsSec.appendChild(makeColorControl({
          label: pd.label,
          getValue: () => (fx.params && fx.params[pd.key]) || pd.def || '#00ff00',
          onChange: (v) => setClipField(clip.id, path, v, { coalesce: `fxcolor:${clip.id}:${pd.key}` }),
        }));
        continue;
      }
      paramsSec.appendChild(makeValueControl({
        label: pd.label, min: pd.min, max: pd.max, step, unit: pd.unit || '', def: pd.def,
        getValue: () => evalPath(clip, path, clipLocalTime(clip), pd.def),
        onChange: (v) => setPathValue(clip.id, path, v),
        keyframe: { clipId: clip.id, path },
        hint: `${pd.label} — click ♦ to keyframe at the playhead.`,
      }));
    }
  }

  const foot = document.createElement('div');
  foot.className = 'fx-tab-foot';
  foot.innerHTML = `
    <button type="button" class="btn btn-primary btn-sm" id="fx-save-preset">${icon('sparkle')}<span>Save Preset</span></button>
    <button type="button" class="btn btn-ghost btn-sm" id="fx-reset">${icon('refresh')}<span>Reset</span></button>
    <button type="button" class="btn btn-ghost btn-sm danger-text" id="fx-remove">${icon('trash')}<span>Remove Effect</span></button>
    ${(clip.effects || []).length > 1 ? `<button type="button" class="btn btn-ghost btn-sm danger-text" id="fx-remove-all-tab" title="Remove every effect from this clip">${icon('trash')}<span>Remove All Effects (${clip.effects.length})</span></button>` : ''}`;
  foot.querySelector('#fx-save-preset').addEventListener('click', () => openPresetSaveModal({ clipId: clip.id, fxId: fx.id }));
  foot.querySelector('#fx-reset').addEventListener('click', () => resetEffectParams(clip.id, fx.id));
  foot.querySelector('#fx-remove').addEventListener('click', () => removeEffect(clip.id, fx.id));
  const removeAllBtn = foot.querySelector('#fx-remove-all-tab');
  if (removeAllBtn) {
    removeAllBtn.addEventListener('click', () => {
      const n = removeAllEffects(clip.id);
      if (n) toast(`Removed ${n} effect${n === 1 ? '' : 's'} from ${clip.name}`);
    });
  }
  bodyEl.appendChild(foot);

  const tip = document.createElement('div');
  tip.className = 'insp-foot-tip';
  tip.innerHTML = `${icon('info')}<span>Saved presets can keep only the effect settings, or the effect plus its keyframes and graphs. Every effect setting is animatable.</span>`;
  bodyEl.appendChild(tip);
}

/* ---------------- Main render / refresh ---------------- */

let lastClipId = null;

function structureSig() {
  if (!state.ready || !state.project) return 'boot';
  const clip = getSelectedClip();
  if (!clip) return `none|${state.activeRightTab}`;
  const fxIds = (clip.effects || []).map((f) => `${f.id}:${f.effectId}:${f.enabled === false ? 0 : 1}`).join(',');
  const animIds = (clip.animations || []).map((a) => `${a.id}:${a.animId}`).join(',');
  const kfPaths = Object.keys(clip.keyframes || {}).sort().join(',');
  const trans = clip.transitionOut && clip.transitionOut.id ? clip.transitionOut.id : '';
  const tabs = state.openEffectTabs.map((t) => `${t.key}:${t.effectId}`).join(',');
  const trk = clip.timeRemap && clip.timeRemap.enabled ? `1:${(clip.timeRemap.keys || []).map((k) => k.id).join(',')}` : '0';
  const ft = clip.faceTrack ? `${clip.faceTrack.frames || 0}:${clip.faceTrack.summary || ''}` : '';
  const mk = clip.mask ? `${clip.mask.shape}:${(clip.mask.points || []).length}:${clip.mask.inverted ? 1 : 0}:${clip.mask.enabled === false ? 0 : 1}` : 'none';
  return [state.selectedClipId, state.activeRightTab, tabs, clip.kind, clip.name, clip.assetId || '', clip.freeze ? 1 : 0, clip.audioDetached ? 1 : 0, clip.showWaveform ? 1 : 0, (clip.markers || []).length, fxIds, animIds, kfPaths, trans, clip.reverse ? 1 : 0, clip.props && clip.props.invert ? 1 : 0, clip.props && clip.props.solidColor ? clip.props.solidColor : '', clip.voiceAi || '', trk, ft, clip.linkId || '', clip.groupId || '', clip.props && clip.props.is3D ? 1 : 0, mk].join('|');
}

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = 0;
    if (bodyEl) refreshControls(bodyEl);
  }, 65);
}

function renderInspector(force = false) {
  if (!tabsEl) tabsEl = $('#right-tabs');
  if (!bodyEl) bodyEl = $('#right-body');
  if (!bodyEl) return;
  if (state.project && state.selectedClipId && !getClip(state.selectedClipId)) state.selectedClipId = null;
  if (state.activeRightTab !== 'properties' && state.activeRightTab !== 'color' && !state.openEffectTabs.some((t) => t.key === state.activeRightTab)) {
    state.activeRightTab = 'properties';
  }
  renderTabs();
  const clip = getSelectedClip();
  const sig = structureSig();
  if (!force && sig === lastSig) {
    scheduleRefresh();
    return;
  }
  lastSig = sig;
  const sc = bodyEl.scrollTop;
  const keepScroll = clip && lastClipId === clip.id;
  lastClipId = clip ? clip.id : null;
  bodyEl.innerHTML = '';
  if (!state.ready || !state.project) {
    bodyEl.innerHTML = `<div class="lib-loading"><div class="spinner"></div><span>Loading editor…</span></div>`;
    return;
  }
  if (!clip) {
    renderEmptyState();
    bodyEl.scrollTop = 0;
    return;
  }
  if (state.activeRightTab === 'color') {
    renderColorTab(clip);
  } else if (state.activeRightTab === 'properties' || state.activeRightTab === 'color') {
    renderProperties(clip);
  } else {
    const tab = state.openEffectTabs.find((t) => t.key === state.activeRightTab);
    if (tab) renderEffectTab(tab); else renderProperties(clip);
  }
  bodyEl.scrollTop = keepScroll ? sc : 0;
  refreshControls(bodyEl);
}

export function refreshInspectorNow() {
  if (bodyEl) refreshControls(bodyEl);
}

export function initInspector() {
  tabsEl = $('#right-tabs');
  bodyEl = $('#right-body');
  renderInspector(true);
  on('boot', () => { lastSig = ''; lastClipId = null; renderInspector(true); });
  on('selection', () => { lastSig = ''; renderInspector(true); });
  on('ui', (d) => {
    if (d && d.rightTab) renderInspector(false);
  });
  on('change', (d) => {
    if (d && (d.reason === 'load' || d.reason === 'undo' || d.reason === 'redo')) {
      lastSig = '';
      renderInspector(true);
    } else {
      renderInspector(false);
    }
  });
  on('playhead', () => {
    if (!state.playing) scheduleRefresh();
    else scheduleRefresh();
  });
  on('gesture-end', () => { scheduleRefresh(); });
  on('mask-pen', () => { lastSig = ''; renderInspector(true); });
  on('kf-selection', () => { /* keyframe selection changes don't alter inspector fields */ });
}

