// Inline keyframe track (shown under the selected clip's track with U), free
// keyframe dragging/selection, and the full-timeline ease graph editor with
// curve presets, graph library saving, export and import.
import { $, $$, clamp, round, escapeHtml, fmtClock, fmtDur, icon, emit, on, toast } from './util.js';
import {
  state, getSelectedClip, getClip, getClipTrack, clipLocalTime, toggleKeyframe,
  selectKeyframe, setKeyframeSelection, clearKeyframeSelection, deleteSelectedKeyframes, selectedKfObjects,
  updateSelectedEase, setGraphOpen, addKeyframeOnLane, setPlayhead, projectDuration, keyframeLocalBounds,
  fitKeyframesToClipLength, beginGesture, endGesture, afterMutate, allGraphs, saveGraphPreset, deleteGraphPreset,
  exportGraphLibrary, importGraphLibrary,
} from './state.js';
import { cubicBezier, evalPath, PROP_DEFS, COLOR_GROUPS } from './renderer.js';
import { effectById } from './effects.js';
import { initGraphEditor, renderGraphEditor as renderGraphEditorV2 } from './graph-editor.js';

const ROW_H = 30;
let draggingKf = false;
let lastBoxDragAt = -1e9;

/* ---------------- Path helpers ---------------- */

export function pathInfo(clip, path) {
  const mFx = path.match(/^fx\.([^.]+)\.(.+)$/);
  if (mFx) {
    const inst = clip && (clip.effects || []).find((f) => f.id === mFx[1]);
    const def = inst && effectById(inst.effectId);
    const pd = def && def.params.find((p) => p.key === mFx[2]);
    return {
      label: `${def ? def.name : 'Effect'} · ${pd ? pd.label : mFx[2]}`,
      short: pd ? pd.label : mFx[2],
      unit: pd ? pd.unit || '' : '',
      def: pd ? pd.def : 0,
      kind: 'fx',
    };
  }
  const parts = path.split('.');
  if (parts[0] === 'props') {
    const key = parts[1];
    if (key === 'volume') return { label: 'Volume', short: 'Volume', unit: '%', def: 100, kind: 'prop' };
    const d = PROP_DEFS[key];
    return { label: d ? d.label : key, short: d ? d.label : key, unit: d ? d.unit || '' : '', def: d ? d.def : 0, kind: 'prop' };
  }
  if (parts[0] === 'color') {
    for (const g of COLOR_GROUPS) {
      const c = g.controls.find((x) => x.key === parts[1]);
      if (c) return { label: c.label, short: c.label, unit: c.unit || '', def: c.def, kind: 'color' };
    }
    return { label: parts[1], short: parts[1], unit: '', def: 0, kind: 'color' };
  }
  return { label: path, short: path, unit: '', def: 0, kind: 'other' };
}

function fmtVal(v, unit = '') {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const r = Math.round(n * 100) / 100;
  return `${r}${unit || ''}`;
}

function kfWhere(clip, kf) {
  if (kf.t < -1e-4) return 'before clip';
  if (kf.t > clip.duration + 1e-4) return 'after clip';
  return 'in clip';
}

function kfTitle(clip, path, kf, info) {
  return `${info.label}: ${fmtVal(kf.value, info.unit)} @ ${fmtClock(clip.start + kf.t)} (${kfWhere(clip, kf)}) · ${kf.easeName || 'Custom'}`;
}

/* ---------------- Keyframe track panel ---------------- */

export function toggleKeyframesPanel(force) {
  const next = typeof force === 'boolean' ? force : !state.showKeyframes;
  if (next && !getSelectedClip()) { toast('Select a clip to show its keyframes.', 'info'); return; }
  state.showKeyframes = next;
  if (!next) {
    state.graphOpen = false;
    if ((state.selectedKfs || []).length) {
      state.selectedKfs = [];
      emit('kf-selection', { selected: [] });
    }
  }
  emit('change', { reason: 'ui', keyframes: true });
  emit('ui', { keyframes: true, graph: true });
  if (next) {
    // Bring the freshly revealed child track into view (it can land below the fold).
    const area = $('#tl-kf-area');
    if (area && !area.classList.contains('hidden')) area.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

export function revealKeyframesToggle() {
  const clip = getSelectedClip();
  if (!clip) { toast('Select a clip first, then press U to show its keyframes.', 'info'); return; }
  toggleKeyframesPanel();
}

function buildHeadRow(clip, path, info) {
  const row = document.createElement('div');
  row.className = 'kf-head-row';
  row.dataset.path = path;
  row.innerHTML = `
    <span class="kf-path-label" title="${escapeHtml(info.label)}">${escapeHtml(info.label)}</span>
    <span class="kf-path-value"></span>
    <button type="button" class="kf-head-diamond" title="Toggle keyframe at playhead" aria-label="Toggle keyframe at playhead">${icon('diamond')}</button>`;
  const btn = row.querySelector('.kf-head-diamond');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleKeyframe(clip.id, path);
  });
  btn.addEventListener('dblclick', (e) => e.stopPropagation());
  return row;
}

export function updateKfHeadValues() {
  const clip = getSelectedClip();
  if (!clip) return;
  const heads = $('#tl-kf-heads');
  if (!heads) return;
  const t = round(clipLocalTime(clip), 3);
  for (const row of $$('.kf-head-row', heads)) {
    const path = row.dataset.path;
    const info = pathInfo(clip, path);
    const kfs = (clip.keyframes && clip.keyframes[path]) || [];
    const val = evalPath(clip, path, t, info.def);
    const valEl = row.querySelector('.kf-path-value');
    if (valEl) valEl.textContent = fmtVal(val, info.unit);
    const btn = row.querySelector('.kf-head-diamond');
    if (btn) {
      const at = kfs.some((k) => Math.abs(k.t - t) <= 0.035);
      btn.classList.toggle('at-key', at);
      btn.classList.toggle('animated', kfs.length > 0);
      btn.title = at ? 'Remove keyframe at playhead' : 'Add keyframe at playhead';
    }
  }
}

function refreshKfSelectionClasses() {
  const area = $('#tl-kf-area');
  if (!area) return;
  const clipId = area.dataset.clipId || state.selectedClipId || '';
  const sel = new Set((state.selectedKfs || []).map((s) => `${s.clipId}::${s.path}::${s.kfId}`));
  for (const node of $$('.kf-node', area)) {
    const key = `${clipId}::${node.dataset.path}::${node.dataset.kf}`;
    node.classList.toggle('selected', sel.has(key));
    node.classList.remove('selected-glow');
  }
  refreshSelectionSummary();
}

function refreshSelectionSummary() {
  const el = $('#kf-sel-count');
  if (!el) return;
  const n = (state.selectedKfs || []).length;
  el.textContent = n ? `${n} selected` : '';
  el.classList.toggle('hidden', n === 0);
}

function findKfNode(area, kfId) {
  if (!area) return null;
  for (const el of $$('.kf-node', area)) if (el.dataset.kf === kfId) return el;
  return null;
}

export function renderKeyframesPanel() {
  const heads = $('#tl-kf-heads');
  const area = $('#tl-kf-area');
  if (!heads || !area) return;
  if (!state.showKeyframes) {
    heads.classList.add('hidden');
    area.classList.add('hidden');
    heads.innerHTML = '';
    area.innerHTML = '';
    area.removeAttribute('data-clip-id');
    return;
  }
  heads.classList.remove('hidden');
  area.classList.remove('hidden');
  heads.innerHTML = '';
  area.innerHTML = '';
  const pps = state.timelineZoom || 70;
  const clip = getSelectedClip();
  const found = clip ? getClipTrack(clip.id) : null;

  // Put the keyframe track directly underneath the selected clip's track so
  // it reads as a child track of that layer.
  if (found) {
    const headHost = $('#tl-track-heads');
    const trackHost = $('#tl-tracks');
    const headRow = headHost ? Array.from(headHost.querySelectorAll('.tl-track-head')).find((el) => el.dataset.trackId === found.track.id) : null;
    const trackRow = trackHost ? Array.from(trackHost.children).find((el) => el.classList && el.classList.contains('tl-track') && el.dataset.trackId === found.track.id) : null;
    if (headRow && headRow.parentNode) headRow.insertAdjacentElement('afterend', heads);
    if (trackRow && trackRow.parentNode) trackRow.insertAdjacentElement('afterend', area);
  }
  area.dataset.clipId = clip ? clip.id : '';

  const paths = clip ? Object.keys(clip.keyframes || {}).filter((p) => Array.isArray(clip.keyframes[p]) && clip.keyframes[p].length) : [];
  const totalKf = paths.reduce((n, p) => n + clip.keyframes[p].length, 0);

  const headTop = document.createElement('div');
  headTop.className = 'kf-panel-head kf-heads-top';
  headTop.innerHTML = `<span class="kf-panel-title">${icon('diamond')}Keyframes<span class="kf-panel-count">${totalKf}</span></span><button type="button" class="icon-btn kf-close-btn" title="Hide keyframe track (U)">${icon('close')}</button>`;
  headTop.querySelector('.kf-close-btn').addEventListener('click', () => toggleKeyframesPanel(false));
  heads.appendChild(headTop);

  const areaTop = document.createElement('div');
  areaTop.className = 'kf-panel-head kf-area-top';
  const titleText = clip
    ? `<strong>${escapeHtml(clip.name)}</strong><span class="kf-sel-count hidden" id="kf-sel-count"></span><span class="kf-hint" title="Drag keyframes freely — even past the clip length. Keyframes snap to the clip start, middle and end (closest one) when you drag near them, and to the frame grid elsewhere. Hold Alt to drag without snapping.">${icon('diamond')}Drag freely · snaps to clip start / middle / end (closest) · Alt = no snap · Shift+click or box-select · double-click a lane to add</span><button type="button" class="btn btn-ghost btn-xs kf-fit-btn" id="kf-fit-clip" title="Adjust keyframes to clip length: move the first keyframe to the clip start, the last keyframe to the clip end, and scale the keys between them so every gap keeps the same relative size and the animation timing shape stays the same.">${icon('crop')}<span>Adjust Keyframes to Clip Length</span></button>`
    : `<span class="kf-hint">Select a clip to see its keyframes directly under its track</span>`;
  areaTop.innerHTML = titleText;
  const fitBtn = areaTop.querySelector('#kf-fit-clip');
  if (fitBtn) {
    fitBtn.disabled = totalKf === 0;
    fitBtn.addEventListener('click', (e) => { e.stopPropagation(); fitKeyframesToClipLength(clip.id); });
  }
  area.appendChild(areaTop);

  if (!clip) {
    const emptyHead = document.createElement('div');
    emptyHead.className = 'kf-empty-head';
    emptyHead.innerHTML = `<span>No clip selected</span>`;
    heads.appendChild(emptyHead);
    const emptyArea = document.createElement('div');
    emptyArea.className = 'kf-empty-area';
    emptyArea.innerHTML = `<span>${icon('diamond')}Select a clip, then press U to reveal its keyframe track.</span>`;
    area.appendChild(emptyArea);
    return;
  }

  // Highlight the selected clip's full media range behind all keyframe rows.
  const range = document.createElement('div');
  range.className = 'kf-clip-range';
  range.style.left = `${clip.start * pps}px`;
  range.style.width = `${Math.max(2, clip.duration * pps)}px`;
  range.style.top = '34px';
  range.innerHTML = `<span class="kf-clip-range-label">${icon('media')}<span>Clip length · ${fmtDur(clip.duration)}</span></span>`;
  area.appendChild(range);

  if (!paths.length) {
    const emptyHead = document.createElement('div');
    emptyHead.className = 'kf-empty-head';
    emptyHead.innerHTML = `<span>No keyframes yet</span>`;
    heads.appendChild(emptyHead);
    const emptyArea = document.createElement('div');
    emptyArea.className = 'kf-empty-area';
    emptyArea.innerHTML = `<span>${icon('diamond')}Click a diamond next to any slider or property, or add one from the lane after a keyframe exists.</span>`;
    area.appendChild(emptyArea);
    return;
  }

  const selectedSet = new Set((state.selectedKfs || []).map((s) => `${s.clipId}::${s.path}::${s.kfId}`));

  for (const path of paths) {
    const info = pathInfo(clip, path);
    heads.appendChild(buildHeadRow(clip, path, info));

    const row = document.createElement('div');
    row.className = 'kf-row';
    row.dataset.path = path;
    row.style.height = `${ROW_H}px`;

    const kfs = clip.keyframes[path];
    for (const kf of kfs) {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'kf-node';
      if (kf.animId) node.classList.add('anim');
      if (kf.t < -1e-4 || kf.t > clip.duration + 1e-4) node.classList.add('outside');
      if (selectedSet.has(`${clip.id}::${path}::${kf.id}`)) node.classList.add('selected');
      node.dataset.kf = kf.id;
      node.dataset.path = path;
      node.style.left = `${(clip.start + kf.t) * pps}px`;
      node.title = kfTitle(clip, path, kf, info);
      node.innerHTML = `<span class="kf-node-mark"></span>`;
      attachKfNodeDrag(node, clip.id, path, kf.id);
      row.appendChild(node);
    }

    row.addEventListener('click', (e) => {
      if (e.target.closest('.kf-node')) return;
      if (performance.now() - lastBoxDragAt < 160) return;
      const rect = area.getBoundingClientRect();
      const time = clamp((e.clientX - rect.left) / pps, 0, Math.max(0, projectDuration()));
      setPlayhead(time);
    });
    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('.kf-node')) return;
      e.preventDefault();
      const rect = area.getBoundingClientRect();
      const local = (e.clientX - rect.left) / pps - clip.start;
      const kf = addKeyframeOnLane(clip.id, path, local);
      if (kf) setPlayhead(clamp(clip.start + kf.t, 0, Math.max(0, projectDuration())));
    });
    area.appendChild(row);
  }
  updateKfHeadValues();
  refreshSelectionSummary();
}

/* ---------------- Free keyframe dragging ---------------- */

function attachKfNodeDrag(node, clipId, path, kfId) {
  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const clip = getClip(clipId);
    if (!clip) return;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const sel = state.selectedKfs || [];
    const isSelected = sel.some((s) => s.clipId === clipId && s.path === path && s.kfId === kfId);

    if (additive) {
      // Shift/Ctrl/Cmd + click toggles one individual keyframe.
      selectKeyframe(clipId, path, kfId, true);
      return;
    }
    if (!isSelected) selectKeyframe(clipId, path, kfId, false);

    let targets = selectedKfObjects().filter((o) => o.clipId === clipId);
    if (!targets.some((o) => o.kfId === kfId)) {
      const kf = (clip.keyframes[path] || []).find((k) => k.id === kfId);
      if (kf) targets = [{ clipId, path, kfId, kf, clip }];
    }
    if (!targets.length) return;
    const collapseOnClick = isSelected && sel.length > 1;
    const origins = targets.map((o) => ({ clipId: o.clipId, path: o.path, kf: o.kf, kfId: o.kfId, clip: o.clip, originT: o.kf.t }));
    const pps = state.timelineZoom || 70;
    const fps = state.project.fps || 30;
    const startX = e.clientX;
    let started = false;
    const area = $('#tl-kf-area');

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      if (!started && Math.abs(dx) < 3) return;
      if (!started) {
        started = true;
        draggingKf = true;
        beginGesture('Move keyframe');
        document.body.classList.add('kf-dragging');
      }
      let delta = dx / pps;
      // Never let a keyframe cross before the timeline start. There is no right
      // clamp: keyframes may move past the clip/media length into the timeline.
      let minDelta = -Infinity;
      for (const o of origins) minDelta = Math.max(minDelta, -(o.clip.start + o.originT));
      if (state.snapEnabled !== false && !ev.altKey) {
        const primary = origins.find((o) => o.kfId === kfId) || origins[0];
        const g0 = primary.clip.start + primary.originT;
        // Magnet targets: clip start, middle and end — snap to the closest one
        // when the dragged keyframe comes within ~9 px of it, otherwise snap
        // to the frame grid.
        const ppsNow = pps || 70;
        const middle = primary.clip.start + primary.clip.duration / 2;
        const anchors = [primary.clip.start, middle, primary.clip.start + primary.clip.duration];
        let best = null;
        let bestDist = Infinity;
        for (const a of anchors) {
          const d = Math.abs(g0 + delta - a);
          if (d < bestDist) { bestDist = d; best = a; }
        }
        const magnet = Math.max(0.06, 9 / ppsNow);
        if (best != null && bestDist <= magnet) delta = best - g0;
        else delta = Math.round((g0 + delta) * fps) / fps - g0;
      }
      delta = Math.max(minDelta, delta);
      for (const o of origins) {
        o.kf.t = round(o.originT + delta, 4);
        const el = findKfNode(area, o.kfId);
        if (el) {
          el.style.left = `${(o.clip.start + o.kf.t) * pps}px`;
          el.classList.toggle('outside', o.kf.t < -1e-4 || o.kf.t > o.clip.duration + 1e-4);
          const info = pathInfo(o.clip, o.path);
          el.title = kfTitle(o.clip, o.path, o.kf, info);
        }
      }
      afterMutate('gesture', { live: true, kfDrag: true });
      updateKfHeadValues();
    };
    const finish = (commitMove) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.body.classList.remove('kf-dragging');
      draggingKf = false;
      if (started) {
        if (!commitMove) {
          for (const o of origins) o.kf.t = o.originT;
        }
        const touched = new Set();
        for (const o of origins) touched.add(`${o.clipId}::${o.path}`);
        for (const key of touched) {
          const [cid, p] = key.split('::');
          const c = getClip(cid);
          if (c && c.keyframes[p]) c.keyframes[p].sort((a, b) => a.t - b.t);
        }
        endGesture();
      } else if (commitMove && collapseOnClick) {
        // A plain click on one member of a multi-selection collapses it to that keyframe.
        selectKeyframe(clipId, path, kfId, false);
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  });
}

/* ---------------- Box selection on empty lane space ---------------- */

function bindAreaInteractions() {
  const area = $('#tl-kf-area');
  if (!area || area.__kfBound) return;
  area.__kfBound = true;
  area.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.kf-node, button, input, select, .kf-area-top, .kf-empty-area')) return;
    const clip = getSelectedClip();
    if (!clip) return;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseSelection = (state.selectedKfs || []).slice();
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let marquee = null;

    const box = (ev) => ({
      x1: Math.min(startX, ev.clientX), y1: Math.min(startY, ev.clientY),
      x2: Math.max(startX, ev.clientX), y2: Math.max(startY, ev.clientY),
    });
    const hitNodes = (b) => {
      const hits = [];
      for (const node of $$('.kf-node', area)) {
        const r = node.getBoundingClientRect();
        if (r.right >= b.x1 && r.left <= b.x2 && r.bottom >= b.y1 && r.top <= b.y2) {
          hits.push({ clipId: clip.id, path: node.dataset.path, kfId: node.dataset.kf, node });
        }
      }
      return hits;
    };
    const onMove = (ev) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      moved = true;
      if (!marquee) {
        marquee = document.createElement('div');
        marquee.className = 'kf-marquee';
        area.appendChild(marquee);
      }
      const b = box(ev);
      const rect = area.getBoundingClientRect();
      marquee.style.left = `${b.x1 - rect.left}px`;
      marquee.style.top = `${b.y1 - rect.top}px`;
      marquee.style.width = `${b.x2 - b.x1}px`;
      marquee.style.height = `${b.y2 - b.y1}px`;
      const hitSet = new Set(hitNodes(b).map((h) => h.kfId));
      for (const node of $$('.kf-node', area)) node.classList.toggle('selected-glow', hitSet.has(node.dataset.kf));
    };
    const onUp = (ev) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (marquee) marquee.remove();
      for (const node of $$('.kf-node.selected-glow', area)) node.classList.remove('selected-glow');
      if (!moved) {
        // Clicking empty lane space clears the selection (Shift keeps it) and
        // the row click handler below moves the playhead.
        if (!additive && (state.selectedKfs || []).length) clearKeyframeSelection();
        return;
      }
      lastBoxDragAt = performance.now();
      const hits = hitNodes(box(ev)).map(({ clipId, path, kfId }) => ({ clipId, path, kfId }));
      if (additive) {
        const seen = new Set(baseSelection.map((s) => `${s.clipId}::${s.path}::${s.kfId}`));
        const merged = baseSelection.slice();
        for (const h of hits) {
          const key = `${h.clipId}::${h.path}::${h.kfId}`;
          if (!seen.has(key)) { seen.add(key); merged.push(h); }
        }
        setKeyframeSelection(merged, false);
      } else {
        setKeyframeSelection(hits, false);
      }
    };
    const onCancel = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (marquee) marquee.remove();
      for (const node of $$('.kf-node.selected-glow', area)) node.classList.remove('selected-glow');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  });
}

/* ---------------- Init ---------------- */

// Route graph rendering to the pan/zoom graph editor (graph-editor.js).
function renderGraphEditor(force = false) {
  renderGraphEditorV2(force);
}

export function initKeyframes() {
  bindAreaInteractions();
  initGraphEditor();
  on('kf-selection', () => { refreshKfSelectionClasses(); renderGraphEditor(); });
  on('ui', (d) => { if (d && (d.graph || d.keyframes)) renderGraphEditor(); });
  on('graphs', () => renderGraphEditor(true));
  on('playhead', () => { if (state.showKeyframes) updateKfHeadValues(); });
  on('change', (d) => {
    if (state.showKeyframes && !(d && d.kfDrag)) { updateKfHeadValues(); refreshSelectionSummary(); }
    renderGraphEditor();
  });
  on('selection', () => { renderGraphEditor(true); });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !state.graphOpen) return;
    if (document.querySelector('.modal-backdrop') || document.body.classList.contains('capturing-shortcut')) return;
    e.stopImmediatePropagation();
    setGraphOpen(false);
  });
}

/* ---------------- Ease graph editor (fills the timeline panel) ---------------- */

const GE = { padL: 42, padR: 22, padT: 20, padB: 28, Y_MIN: -1, Y_MAX: 2, W: 760, H: 420 };
let graphBuilt = false;
let graphSig = '';
let geRefs = {};
let dragHandle = -1;

function currentGraphPoints() {
  const objs = selectedKfObjects();
  const p = objs.length ? objs[0].kf.points : null;
  return Array.isArray(p) && p.length === 4 ? p.map(Number) : [0.45, 0, 0.55, 1];
}

function gx(x) { return GE.padL + x * (GE.W - GE.padL - GE.padR); }
function gy(y) { return GE.padT + ((GE.Y_MAX - y) / (GE.Y_MAX - GE.Y_MIN)) * (GE.H - GE.padT - GE.padB); }
function invX(px) { return (px - GE.padL) / (GE.W - GE.padL - GE.padR); }
function invY(py) { return GE.Y_MAX - ((py - GE.padT) / (GE.H - GE.padT - GE.padB)) * (GE.Y_MAX - GE.Y_MIN); }

function curveSvg(points, w = 48, h = 28) {
  const pts = Array.isArray(points) && points.length === 4 ? points : [0.45, 0, 0.55, 1];
  const mapX = (x) => 3 + x * (w - 6);
  const mapY = (y) => h - 3 - ((clamp(y, -0.6, 1.6) + 0.6) / 2.2) * (h - 6);
  let d = '';
  for (let i = 0; i <= 24; i++) {
    const x = i / 24;
    const y = cubicBezier(pts, x);
    d += `${i === 0 ? 'M' : 'L'}${mapX(x).toFixed(2)} ${mapY(y).toFixed(2)} `;
  }
  return `<svg class="ge-mini" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${d.trim()}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function drawGraph(canvas, points) {
  const ctx = canvas.getContext('2d');
  const W = GE.W, H = GE.H;
  const gw = W - GE.padL - GE.padR, gh = H - GE.padT - GE.padB;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg-2').trim() || '#0c0d0f';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#090b10';
  ctx.fillRect(GE.padL, GE.padT, gw, gh);

  // Grid
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const x = gx(i / 4);
    ctx.strokeStyle = i === 0 || i === 4 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.055)';
    ctx.beginPath(); ctx.moveTo(x, GE.padT); ctx.lineTo(x, GE.padT + gh); ctx.stroke();
  }
  for (const yv of [-1, -0.5, 0, 0.5, 1, 1.5, 2]) {
    const y = gy(yv);
    ctx.strokeStyle = Math.abs(yv) < 0.001 || Math.abs(yv - 1) < 0.001 ? 'rgba(255,255,255,0.17)' : 'rgba(255,255,255,0.055)';
    ctx.beginPath(); ctx.moveTo(GE.padL, y); ctx.lineTo(GE.padL + gw, y); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText('1.0', GE.padL - 8, gy(1));
  ctx.fillText('0.0', GE.padL - 8, gy(0));
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const tv of [0, 0.5, 1]) ctx.fillText(tv.toFixed(1), gx(tv), GE.padT + gh + 8);

  // Diagonal reference
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(gx(0), gy(0)); ctx.lineTo(gx(1), gy(1)); ctx.stroke();
  ctx.setLineDash([]);

  // Follow the active theme accent (standard theme: Pulse logo orange).
  const cs = getComputedStyle(document.documentElement);
  const accent = cs.getPropertyValue('--accent').trim() || '#ff5434';
  const accentRgb = cs.getPropertyValue('--accent-rgb').trim() || '255, 84, 52';
  const handleBg = cs.getPropertyValue('--bg-2').trim() || '#0c0d0f';
  ctx.save();
  ctx.beginPath(); ctx.rect(GE.padL, GE.padT, gw, gh); ctx.clip();
  // Curve glow + stroke
  const ptsPath = [];
  for (let i = 0; i <= 96; i++) {
    const x = i / 96;
    const y = cubicBezier(points, x);
    ptsPath.push([gx(x), gy(y)]);
  }
  if (ptsPath.length) {
    ctx.beginPath();
    ctx.moveTo(ptsPath[0][0], ptsPath[0][1]);
    for (let i = 1; i < ptsPath.length; i++) ctx.lineTo(ptsPath[i][0], ptsPath[i][1]);
    ctx.lineTo(ptsPath[ptsPath.length - 1][0], gy(0));
    ctx.lineTo(ptsPath[0][0], gy(0));
    ctx.closePath();
    ctx.fillStyle = `rgba(${accentRgb}, 0.07)`;
    ctx.fill();
  }
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.beginPath(); ptsPath.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.strokeStyle = `rgba(${accentRgb}, 0.18)`; ctx.lineWidth = 9; ctx.stroke();
  ctx.strokeStyle = accent; ctx.lineWidth = 3; ctx.stroke();

  const p0 = { x: gx(0), y: gy(0) }, p1 = { x: gx(1), y: gy(1) };
  const h1 = { x: gx(points[0]), y: gy(points[1]) }, h2 = { x: gx(points[2]), y: gy(points[3]) };
  ctx.strokeStyle = `rgba(${accentRgb}, 0.62)`; ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(h1.x, h1.y); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(h2.x, h2.y); ctx.stroke();
  ctx.fillStyle = '#e8eef5';
  for (const p of [p0, p1]) { ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2); ctx.fill(); }
  for (const [h, idx] of [[h1, 0], [h2, 1]]) {
    const active = dragHandle === idx;
    ctx.beginPath(); ctx.arc(h.x, h.y, active ? 10 : 8.5, 0, Math.PI * 2);
    ctx.fillStyle = handleBg; ctx.fill();
    ctx.lineWidth = active ? 3.2 : 2.6; ctx.strokeStyle = accent; ctx.stroke();
    ctx.beginPath(); ctx.arc(h.x, h.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = accent; ctx.fill();
  }
  ctx.restore();
}

function applyGraphPreset(g) {
  if (!g) return;
  if (!selectedKfObjects().length) { toast('Select a keyframe first.', 'info'); return; }
  updateSelectedEase(g.points, g.name);
}

function populateGraphList(container) {
  if (!container) return;
  container.innerHTML = '';
  const graphs = allGraphs();
  for (const g of graphs) {
    const item = document.createElement('div');
    item.className = 'ge-lib-item';
    item.dataset.id = g.id;
    item.innerHTML = `<button type="button" class="ge-lib-apply" title="Apply ${escapeHtml(g.name)} to the selected keyframes">${curveSvg(g.points)}<span class="ge-lib-name">${escapeHtml(g.name)}</span></button>${g.builtin ? '' : `<button type="button" class="ge-lib-del" title="Delete graph preset" aria-label="Delete ${escapeHtml(g.name)}">${icon('close')}</button>`}`;
    item.querySelector('.ge-lib-apply').addEventListener('click', () => applyGraphPreset(g));
    const del = item.querySelector('.ge-lib-del');
    if (del) {
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await deleteGraphPreset(g.id);
          toast(`Graph preset “${g.name}” deleted`);
        } catch (err) {
          toast(`Could not delete graph preset: ${err.message}`, 'error');
        }
      });
    }
    container.appendChild(item);
  }
}

function buildGraphDom(root) {
  root.innerHTML = `
    <div class="ge-head">
      <div class="ge-head-text">
        <span class="ge-title">${icon('graph')}Ease Graph Editor</span>
        <span class="ge-target" id="ge-target"></span>
      </div>
      <div class="ge-head-actions">
        <span class="ge-count" id="ge-count"></span>
        <button type="button" class="btn btn-ghost btn-sm ge-back-btn" id="ge-close" title="Close the graph editor and return to the timeline (Esc)">${icon('chevronLeft')}<span>Back to Timeline</span></button>
      </div>
    </div>
    <div class="ge-body">
      <div class="ge-main">
        <div class="ge-top">
          <label class="ge-label" for="ge-preset-select">Curve Preset</label>
          <select class="ctl-select ge-preset-select" id="ge-preset-select" aria-label="Curve preset"></select>
          <span class="ge-ease-name" id="ge-ease-name"></span>
        </div>
        <div class="ge-canvas-wrap"><canvas id="ge-canvas" width="${GE.W}" height="${GE.H}"></canvas></div>
        <div class="ge-fields">
          <label>X1<input type="number" id="ge-f0" step="0.01" min="0" max="1" aria-label="Handle 1 X"></label>
          <label>Y1<input type="number" id="ge-f1" step="0.01" min="-1" max="2" aria-label="Handle 1 Y"></label>
          <label>X2<input type="number" id="ge-f2" step="0.01" min="0" max="1" aria-label="Handle 2 X"></label>
          <label>Y2<input type="number" id="ge-f3" step="0.01" min="-1" max="2" aria-label="Handle 2 Y"></label>
          <div class="ge-fields-hint">${icon('info')}<span>Drag the round handles, type values, or pick a preset. Changes apply to every selected keyframe.</span></div>
        </div>
      </div>
      <aside class="ge-side">
        <div class="ge-side-block">
          <div class="ge-side-title">${icon('save')}<span>Save Preset to Library</span></div>
          <div class="ge-save-row">
            <input type="text" id="ge-preset-name" class="ge-name-input" placeholder="Name this curve preset…" maxlength="40" spellcheck="false" aria-label="Graph preset name">
            <button type="button" class="btn btn-primary btn-sm" id="ge-save">${icon('save')}<span>Save Preset</span></button>
          </div>
        </div>
        <div class="ge-actions">
          <span class="ge-lib-title">Graph Library <span class="ge-lib-count" id="ge-lib-count"></span></span>
          <div class="ge-action-btns">
            <button type="button" class="btn btn-ghost btn-xs" id="ge-export" title="Export your graph presets to a shareable JSON file">${icon('export')}<span>Export</span></button>
            <button type="button" class="btn btn-ghost btn-xs" id="ge-import" title="Import graph presets from a library file">${icon('upload')}<span>Import</span></button>
          </div>
        </div>
        <div class="ge-library" id="ge-library"></div>
        <div class="ge-side-hint">${icon('info')}<span>Built-in curves are always available. Your saved curves are stored in the graphs folder and can be exported or imported as library files.</span></div>
      </aside>
    </div>`;

  const canvasEl = $('#ge-canvas', root);
  const inputs = [$('#ge-f0', root), $('#ge-f1', root), $('#ge-f2', root), $('#ge-f3', root)];
  const presetSelect = $('#ge-preset-select', root);
  const easeLabel = $('#ge-ease-name', root);
  const targetEl = $('#ge-target', root);
  const countEl = $('#ge-count', root);
  const libraryEl = $('#ge-library', root);
  const libCountEl = $('#ge-lib-count', root);
  const nameInput = $('#ge-preset-name', root);
  const saveBtn = $('#ge-save', root);
  geRefs = { root, canvas: canvasEl, inputs, presetSelect, easeLabel, targetEl, countEl, libraryEl, libCountEl, nameInput, saveBtn };

  // Preset dropdown
  const graphs = allGraphs();
  presetSelect.innerHTML = `<option value="">Custom curve</option>` + graphs.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}${g.builtin ? '' : ' · custom'}</option>`).join('');
  presetSelect.addEventListener('change', () => {
    const g = allGraphs().find((x) => x.id === presetSelect.value);
    if (g) applyGraphPreset(g);
  });

  // Numeric fields
  inputs.forEach((inp) => {
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      else if (e.key === 'Escape') { refreshGraphEditor(); inp.blur(); }
    });
    inp.addEventListener('change', () => {
      const pts = currentGraphPoints();
      const next = pts.slice();
      inputs.forEach((el, i) => {
        let v = Number(el.value);
        if (!Number.isFinite(v)) v = pts[i];
        next[i] = round(clamp(v, i === 0 || i === 2 ? 0 : GE.Y_MIN, i === 0 || i === 2 ? 1 : GE.Y_MAX), 3);
      });
      updateSelectedEase(next, 'Custom', { coalesce: 'ge-input' });
    });
  });

  // Name field: Enter saves.
  nameInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); }
  });
  saveBtn.addEventListener('click', async () => {
    const name = nameInput.value.trim();
    if (!name) { toast('Type a name for your graph preset first.', 'info'); nameInput.focus(); return; }
    const pts = currentGraphPoints();
    saveBtn.disabled = true;
    try {
      await saveGraphPreset(name, pts);
      nameInput.value = '';
      toast(`Graph preset “${name}” saved to your library`, 'success');
    } catch (err) {
      toast(`Could not save graph preset: ${err.message}`, 'error');
    } finally {
      saveBtn.disabled = false;
    }
  });

  $('#ge-close', root).addEventListener('click', () => setGraphOpen(false));
  $('#ge-export', root).addEventListener('click', () => exportGraphLibrary());
  $('#ge-import', root).addEventListener('click', () => importGraphLibrary());

  // Handle dragging on the graph canvas.
  canvasEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const px = (e.clientX - rect.left) * (GE.W / Math.max(1, rect.width));
    const py = (e.clientY - rect.top) * (GE.H / Math.max(1, rect.height));
    const pts = currentGraphPoints();
    const h1 = { x: gx(pts[0]), y: gy(pts[1]) };
    const h2 = { x: gx(pts[2]), y: gy(pts[3]) };
    const d1 = Math.hypot(px - h1.x, py - h1.y);
    const d2 = Math.hypot(px - h2.x, py - h2.y);
    if (Math.min(d1, d2) > 56) return;
    const idx = d1 <= d2 ? 0 : 1;
    dragHandle = idx;
    drawGraph(canvasEl, pts);
    let started = false;
    const onMove = (ev) => {
      if (!started) { started = true; beginGesture('Edit ease curve'); }
      const r = canvasEl.getBoundingClientRect();
      const mx = (ev.clientX - r.left) * (GE.W / Math.max(1, r.width));
      const my = (ev.clientY - r.top) * (GE.H / Math.max(1, r.height));
      const x = round(clamp(invX(mx), 0, 1), 3);
      const y = round(clamp(invY(my), GE.Y_MIN, GE.Y_MAX), 3);
      const cur = currentGraphPoints();
      if (idx === 0) { cur[0] = x; cur[1] = y; } else { cur[2] = x; cur[3] = y; }
      updateSelectedEase(cur, 'Custom', { coalesce: 'ge-drag', silent: true });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragHandle = -1;
      if (started) endGesture();
      refreshGraphEditor();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  populateGraphList(libraryEl);
}

function refreshGraphEditor() {
  if (!graphBuilt || !geRefs.canvas) return;
  const objs = selectedKfObjects();
  if (!objs.length) return;
  const pts = currentGraphPoints();
  const first = objs[0];
  const info = pathInfo(first.clip, first.path);
  const name = first.kf.easeName || 'Custom';
  drawGraph(geRefs.canvas, pts);
  geRefs.inputs.forEach((inp, i) => {
    if (document.activeElement !== inp) inp.value = String(round(pts[i], 3));
  });
  geRefs.easeLabel.textContent = objs.length > 1 ? `${name} · ${objs.length} keyframes` : name;
  geRefs.easeLabel.title = `${name} — ${fmtVal(first.kf.value, info.unit)} at ${fmtClock(first.clip.start + first.kf.t)} (${kfWhere(first.clip, first.kf)})`;
  geRefs.targetEl.textContent = `${first.clip.name} · ${info.label}`;
  geRefs.targetEl.title = `${first.clip.name} · ${info.label}`;
  if (geRefs.countEl) geRefs.countEl.textContent = `${objs.length} keyframe${objs.length === 1 ? '' : 's'} selected`;
  if (geRefs.libCountEl) geRefs.libCountEl.textContent = String(allGraphs().length);
  const graphs = allGraphs();
  const match = graphs.find((g) => g.points.every((v, i) => Math.abs(Number(v) - Number(pts[i])) < 0.012));
  if (geRefs.presetSelect) {
    const val = match ? match.id : '';
    if (geRefs.presetSelect.value !== val) geRefs.presetSelect.value = val;
  }
  for (const item of $$('.ge-lib-item', geRefs.libraryEl)) {
    item.classList.toggle('active', !!match && item.dataset.id === match.id);
  }
}

// Legacy graph renderer (superseded by graph-editor.js; kept dormant).
function renderLegacyGraphEditor(force = false) {
  const root = $('#graph-editor');
  if (!root) return;
  const objs = selectedKfObjects();
  const show = !!(state.graphOpen && objs.length > 0);
  root.classList.toggle('hidden', !show);
  if (!show) {
    graphBuilt = false;
    graphSig = '';
    return;
  }
  const sig = objs.map((o) => `${o.clipId}:${o.path}:${o.kfId}`).join('|');
  if (graphBuilt && !force && sig === graphSig) {
    refreshGraphEditor();
    return;
  }
  graphSig = sig;
  graphBuilt = true;
  buildGraphDom(root);
  refreshGraphEditor();
}

/* ---------------- Keyboard deletions for keyframes ---------------- */

export function deleteKeyframesAction() {
  if (!selectedKfObjects().length) return false;
  return deleteSelectedKeyframes();
}

// Keep the unused drag flag observable for debugging/tests.
export function isDraggingKeyframe() { return draggingKf; }
