// Preview mask editor: outline with move, resize and rotate handles for a
// clip mask, plus the Pen tool that draws a custom outline with clicks.
import { $, clamp, round, on, emit, isTypingTarget } from './util.js';
import { state, getClip, beginGesture, endGesture, live, commit } from './state.js';
import { normalizeMask, maskFramePoints, maskIsActive } from './masks.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MASK_KINDS = new Set(['video', 'image', 'solid', 'compound', 'text']);
const HANDLE_ANGLES = [
  ['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0],
  ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0],
];

let stageEl = null;
let layerEl = null;
let svgEl = null;
let polyEl = null;
let rotLineEl = null;
let handlesEl = null;
let penLineEl = null;
let penCloseEl = null;
let penDotsEl = null;
let penHitEl = null;
let queued = false;
let dragging = false;
let pen = null; // { clipId, points: [{x,y}] (frame 0..1), hover: {x,y}|null }

function svgEl_(tag) {
  return document.createElementNS(SVG_NS, tag);
}

/** Clip that can take a mask right now (single selection, not playing, no modal). */
export function maskTargetClip() {
  if (!state.ready || !state.project || state.playing) return null;
  const clip = getClip(state.selectedClipId);
  if (!clip || !MASK_KINDS.has(clip.kind)) return null;
  if ((state.selectedClipIds || []).length > 1) return null;
  if (document.body.classList.contains('ft-active')) return null;
  if (document.querySelector('.modal-backdrop')) return null;
  const launcher = $('#launcher-root');
  if (launcher && !launcher.classList.contains('hidden')) return null;
  return clip;
}

/** True while the preview should show mask handles instead of the clip transform box. */
export function isMaskEditing() {
  if (pen) return true;
  const clip = maskTargetClip();
  return !!(clip && clip.mask && clip.mask.enabled !== false);
}

export function penState() {
  return pen ? { active: true, clipId: pen.clipId, count: pen.points.length } : { active: false, clipId: null, count: 0 };
}

/** Start drawing a new pen outline on a clip. The old mask stays until the path closes. */
export function startPenMask(clipId) {
  const clip = getClip(clipId);
  if (!clip) return false;
  pen = { clipId, points: [], hover: null };
  emit('mask-pen', { drawing: true, clipId, count: 0 });
  queueMaskUpdate();
  return true;
}

export function cancelPenMask() {
  if (!pen) return;
  pen = null;
  emit('mask-pen', { drawing: false, clipId: null, count: 0 });
  queueMaskUpdate();
}

/** Close the pen path with the current points (needs 3 or more). */
export function finishPenMask() {
  return finishPen();
}

function finishPen() {
  if (!pen) return false;
  const pts = pen.points.slice();
  const clipId = pen.clipId;
  if (pts.length < 3) {
    cancelPenMask();
    return false;
  }
  pen = null;
  commit('Draw mask', () => {
    const clip = getClip(clipId);
    if (!clip) return;
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const w = Math.max(0.04, maxX - minX);
    const h = Math.max(0.04, maxY - minY);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const local = pts.map((p) => ({
      x: round(clamp((p.x - cx) / w, -0.5, 0.5), 4),
      y: round(clamp((p.y - cy) / h, -0.5, 0.5), 4),
    }));
    clip.mask = normalizeMask({
      shape: 'pen',
      points: local,
      x: round((cx - 0.5) * 100, 2),
      y: round((cy - 0.5) * 100, 2),
      width: round(w * 100, 2),
      height: round(h * 100, 2),
      rotation: 0,
      feather: clip.mask && clip.mask.shape === 'pen' ? clip.mask.feather : 0,
      inverted: clip.mask && clip.mask.shape === 'pen' ? clip.mask.inverted : false,
    });
  });
  emit('mask-pen', { drawing: false, clipId, count: 0 });
  queueMaskUpdate();
  return true;
}

function stageSize() {
  const rect = stageEl.getBoundingClientRect();
  return { rect, W: Math.max(1, rect.width), H: Math.max(1, rect.height) };
}

function maskBox(mask, W, H) {
  const cx = W / 2 + (mask.x / 100) * W;
  const cy = H / 2 + (mask.y / 100) * H;
  const hw = Math.max(1, (mask.width / 100) * W * 0.5);
  const hh = Math.max(1, (mask.height / 100) * H * 0.5);
  const a = (mask.rotation * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const at = (lx, ly) => ({ x: cx + lx * ca - ly * sa, y: cy + lx * sa + ly * ca });
  return { cx, cy, hw, hh, ca, sa, at };
}

function renderOverlay() {
  if (!layerEl) return;
  const clip = pen ? getClip(pen.clipId) : maskTargetClip();
  const mask = clip && clip.mask;
  const drawing = !!pen;
  const showShape = !!(mask && maskIsActive(mask));
  if (!clip || (!drawing && !(mask && mask.enabled !== false && (showShape || mask.shape === 'pen')))) {
    layerEl.classList.add('hidden');
    layerEl.classList.remove('is-pen');
    handlesEl.innerHTML = '';
    penDotsEl.innerHTML = '';
    polyEl.style.display = 'none';
    rotLineEl.style.display = 'none';
    penLineEl.setAttribute('points', '');
    penCloseEl.setAttribute('points', '');
    return;
  }
  layerEl.classList.remove('hidden');
  layerEl.classList.toggle('is-pen', drawing);
  const { W, H } = stageSize();
  svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
  handlesEl.innerHTML = '';
  rotLineEl.style.display = 'none';

  if (showShape) {
    const pts = maskFramePoints(mask, W, H);
    polyEl.setAttribute('points', pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' '));
    polyEl.style.display = '';
    polyEl.style.pointerEvents = drawing ? 'none' : 'all';
  } else {
    polyEl.style.display = 'none';
  }

  if (!drawing && showShape) {
    const g = maskBox(mask, W, H);
    for (const [name, sx, sy] of HANDLE_ANGLES) {
      const p = g.at(sx * g.hw, sy * g.hh);
      const c = svgEl_('circle');
      c.setAttribute('cx', p.x.toFixed(2));
      c.setAttribute('cy', p.y.toFixed(2));
      c.setAttribute('r', '6');
      c.setAttribute('class', `pv-mask-handle pv-mask-${name}`);
      c.addEventListener('pointerdown', (e) => startMaskDrag('resize', e, { sx, sy }));
      handlesEl.appendChild(c);
    }
    const top = g.at(0, -g.hh);
    const rot = g.at(0, -g.hh - 26);
    rotLineEl.setAttribute('x1', top.x.toFixed(2));
    rotLineEl.setAttribute('y1', top.y.toFixed(2));
    rotLineEl.setAttribute('x2', rot.x.toFixed(2));
    rotLineEl.setAttribute('y2', rot.y.toFixed(2));
    rotLineEl.style.display = '';
    const rc = svgEl_('circle');
    rc.setAttribute('cx', rot.x.toFixed(2));
    rc.setAttribute('cy', rot.y.toFixed(2));
    rc.setAttribute('r', '7');
    rc.setAttribute('class', 'pv-mask-handle pv-mask-rotate');
    rc.addEventListener('pointerdown', (e) => startMaskDrag('rotate', e, null));
    handlesEl.appendChild(rc);
    if (mask.shape === 'pen') {
      maskFramePoints(mask, W, H).forEach((p, idx) => {
        const v = svgEl_('circle');
        v.setAttribute('cx', p.x.toFixed(2));
        v.setAttribute('cy', p.y.toFixed(2));
        v.setAttribute('r', '5');
        v.setAttribute('class', 'pv-mask-vertex');
        v.addEventListener('pointerdown', (e) => startMaskDrag('vertex', e, idx));
        handlesEl.appendChild(v);
      });
    }
  }

  // Pen drawing preview: placed points, rubber-band line to the cursor and a
  // closing hint back to the first point.
  penDotsEl.innerHTML = '';
  if (drawing) {
    const pts = pen.points.map((p) => ({ x: p.x * W, y: p.y * H }));
    const hover = pen.hover ? { x: clamp(pen.hover.x, 0, 1) * W, y: clamp(pen.hover.y, 0, 1) * H } : null;
    const line = hover ? [...pts, hover] : pts;
    penLineEl.setAttribute('points', line.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
    penCloseEl.setAttribute('points', hover && pts.length >= 2 ? `${hover.x.toFixed(1)},${hover.y.toFixed(1)} ${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}` : '');
    pts.forEach((p, i) => {
      const d = svgEl_('circle');
      d.setAttribute('cx', p.x.toFixed(1));
      d.setAttribute('cy', p.y.toFixed(1));
      d.setAttribute('r', i === 0 && pts.length >= 3 ? '6.5' : '4.5');
      d.setAttribute('class', `pv-mask-pen-dot${i === 0 && pts.length >= 3 ? ' is-first' : ''}`);
      penDotsEl.appendChild(d);
    });
  } else {
    penLineEl.setAttribute('points', '');
    penCloseEl.setAttribute('points', '');
  }
}

function queueMaskUpdate() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (dragging) return;
    if (pen && state.playing) {
      pen = null;
      emit('mask-pen', { drawing: false, clipId: null, count: 0 });
    }
    renderOverlay();
  });
}

function startMaskDrag(mode, e, handle) {
  const clip = pen ? null : maskTargetClip();
  const mask = clip && clip.mask;
  if (!clip || !mask || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const { rect, W, H } = stageSize();
  // Rotation angles are measured in client (viewport) space, so the mask
  // centre has to be converted from stage-local pixels with the stage offset.
  const stageLeft = rect.left, stageTop = rect.top;
  const base = {
    x: mask.x, y: mask.y, width: mask.width, height: mask.height, rotation: mask.rotation,
    points: (mask.points || []).map((p) => ({ x: p.x, y: p.y })),
  };
  const box = maskBox(base, W, H);
  const sx0 = e.clientX, sy0 = e.clientY;
  const startVertex = mode === 'vertex' ? maskFramePoints(base, W, H)[handle] : null;
  let began = false;
  const label = mode === 'move' ? 'Move mask' : mode === 'rotate' ? 'Rotate mask' : mode === 'vertex' ? 'Edit pen point' : 'Resize mask';
  const onMove = (ev) => {
    if (!began) {
      if (Math.hypot(ev.clientX - sx0, ev.clientY - sy0) < 2) return;
      began = true;
      dragging = true;
      beginGesture(label);
      layerEl.classList.add('is-dragging');
    }
    const dx = ev.clientX - sx0, dy = ev.clientY - sy0;
    if (mode === 'move') {
      live(() => {
        mask.x = round(clamp(base.x + (dx / W) * 100, -150, 150), 2);
        mask.y = round(clamp(base.y + (dy / H) * 100, -150, 150), 2);
      });
    } else if (mode === 'rotate') {
      const ccx = box.cx + stageLeft, ccy = box.cy + stageTop;
      const a0 = Math.atan2(sy0 - ccy, sx0 - ccx);
      const a1 = Math.atan2(ev.clientY - ccy, ev.clientX - ccx);
      let next = base.rotation + ((a1 - a0) * 180) / Math.PI;
      if (ev.shiftKey) next = Math.round(next / 15) * 15;
      while (next > 180) next -= 360;
      while (next < -180) next += 360;
      live(() => { mask.rotation = round(next, 1); });
    } else if (mode === 'vertex') {
      if (!startVertex || !mask.points || !mask.points[handle]) return;
      // Pointer delta in the mask's unrotated local axes.
      const lx = dx * box.ca + dy * box.sa;
      const ly = -dx * box.sa + dy * box.ca;
      const sx = Math.max(1, (base.width / 100) * W);
      const sy = Math.max(1, (base.height / 100) * H);
      live(() => {
        const p = mask.points[handle];
        if (!p) return;
        p.x = round(clamp(base.points[handle].x + lx / sx, -0.5, 0.5), 4);
        p.y = round(clamp(base.points[handle].y + ly / sy, -0.5, 0.5), 4);
      });
    } else {
      // Resize around the mask centre: drag a side or a corner (Shift keeps proportions).
      const lx = dx * box.ca + dy * box.sa;
      const ly = -dx * box.sa + dy * box.ca;
      let nw = base.width + (handle.sx ? (2 * handle.sx * lx * 100) / W : 0);
      let nh = base.height + (handle.sy ? (2 * handle.sy * ly * 100) / H : 0);
      if (ev.shiftKey && handle.sx && handle.sy) {
        const ratio = base.width / Math.max(0.01, base.height);
        if (Math.abs(nw - base.width) >= Math.abs(nh - base.height)) nh = nw / ratio;
        else nw = nh * ratio;
      }
      nw = clamp(nw, 2, 400);
      nh = clamp(nh, 2, 400);
      live(() => {
        if (handle.sx) mask.width = round(nw, 2);
        if (handle.sy) mask.height = round(nh, 2);
      });
    }
    renderOverlay();
  };
  const finish = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    if (began) {
      dragging = false;
      layerEl.classList.remove('is-dragging');
      endGesture();
    }
    dragging = false;
    queueMaskUpdate();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

function bindPenEvents() {
  penHitEl.addEventListener('pointerdown', (e) => {
    if (!pen || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const { rect, W, H } = stageSize();
    const x = clamp((e.clientX - rect.left) / W, 0, 1);
    const y = clamp((e.clientY - rect.top) / H, 0, 1);
    const pts = pen.points;
    if (pts.length >= 3) {
      const first = pts[0];
      if (Math.hypot((x - first.x) * W, (y - first.y) * H) <= 12) { finishPen(); return; }
    }
    const last = pts[pts.length - 1];
    if (last && Math.hypot((last.x - x) * W, (last.y - y) * H) < 4) return;
    pts.push({ x: round(x, 5), y: round(y, 5) });
    emit('mask-pen', { drawing: true, clipId: pen.clipId, count: pts.length });
    renderOverlay();
  });
  penHitEl.addEventListener('pointermove', (e) => {
    if (!pen) return;
    const { rect, W, H } = stageSize();
    pen.hover = {
      x: clamp((e.clientX - rect.left) / W, 0, 1),
      y: clamp((e.clientY - rect.top) / H, 0, 1),
    };
    renderOverlay();
  });
  penHitEl.addEventListener('pointerleave', () => {
    if (!pen) return;
    pen.hover = null;
    renderOverlay();
  });
  penHitEl.addEventListener('dblclick', (e) => {
    if (!pen) return;
    e.preventDefault();
    e.stopPropagation();
    finishPen();
  });
  window.addEventListener('keydown', (e) => {
    if (!pen || isTypingTarget(e.target)) return;
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      finishPen();
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      cancelPenMask();
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault(); e.stopPropagation();
      if (pen.points.length) {
        pen.points.pop();
        emit('mask-pen', { drawing: true, clipId: pen.clipId, count: pen.points.length });
        renderOverlay();
      } else cancelPenMask();
    }
  }, true);
}

export function initMaskEditor() {
  stageEl = $('#preview-stage');
  if (!stageEl) return;
  layerEl = document.createElement('div');
  layerEl.id = 'pv-mask-layer';
  layerEl.className = 'pv-mask-layer hidden';
  layerEl.innerHTML = `
    <svg class="pv-mask-svg" aria-hidden="true">
      <polygon class="pv-mask-shape" style="display:none"></polygon>
      <line class="pv-mask-rotate-line" style="display:none"></line>
      <g class="pv-mask-handles"></g>
      <polyline class="pv-mask-pen-close"></polyline>
      <polyline class="pv-mask-pen-line"></polyline>
      <g class="pv-mask-pen-dots"></g>
    </svg>
    <div class="pv-mask-pen-hit"></div>`;
  stageEl.appendChild(layerEl);
  svgEl = layerEl.querySelector('.pv-mask-svg');
  polyEl = layerEl.querySelector('.pv-mask-shape');
  rotLineEl = layerEl.querySelector('.pv-mask-rotate-line');
  handlesEl = layerEl.querySelector('.pv-mask-handles');
  penCloseEl = layerEl.querySelector('.pv-mask-pen-close');
  penLineEl = layerEl.querySelector('.pv-mask-pen-line');
  penDotsEl = layerEl.querySelector('.pv-mask-pen-dots');
  penHitEl = layerEl.querySelector('.pv-mask-pen-hit');
  polyEl.addEventListener('pointerdown', (e) => startMaskDrag('move', e, null));
  bindPenEvents();
  on('boot', queueMaskUpdate);
  on('selection', queueMaskUpdate);
  on('change', queueMaskUpdate);
  on('playhead', queueMaskUpdate);
  on('playing', queueMaskUpdate);
  on('ui', queueMaskUpdate);
  on('gesture-end', queueMaskUpdate);
  on('mask-pen', queueMaskUpdate);
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(() => queueMaskUpdate());
    ro.observe(stageEl);
  }
  queueMaskUpdate();
}
