// CapCut-style transform box directly on the preview canvas: drag to move,
// corner handles to scale, top handle to rotate. Edits use the same props.*
// paths as the inspector, so keyframes and undo work identically.
import { $, clamp, round, on } from './util.js';
import { state, getClip, getClipTrack, clipLocalTime, setPathValue, beginGesture, endGesture } from './state.js';
import { evalPath, PROP_DEFS } from './renderer.js';
import { isMaskEditing } from './mask-editor.js';

let stageEl = null;
let layerEl = null;
let boxEl = null;
let queued = false;
let dragging = false;

function currentClip() {
  if (!state.ready || !state.project || state.playing) return null;
  const clip = getClip(state.selectedClipId);
  if (!clip) return null;
  if (clip.kind === 'audio' || clip.kind === 'adjustment') return null;
  if ((state.selectedClipIds || []).length > 1) return null;
  const t = state.playhead;
  if (t < clip.start - 0.001 || t > clip.start + clip.duration + 0.001) return null;
  if (document.body.classList.contains('ft-active')) return null;
  if (isMaskEditing()) return null;
  if (document.querySelector('.modal-backdrop')) return null;
  const launcher = $('#launcher-root');
  if (launcher && !launcher.classList.contains('hidden')) return null;
  return clip;
}

function prop(clip, key, local) {
  const d = PROP_DEFS[key] || { def: 0 };
  return Number(evalPath(clip, `props.${key}`, local, d.def)) || 0;
}

function boxGeometry(clip, local) {
  const rect = stageEl.getBoundingClientRect();
  const W = Math.max(1, rect.width), H = Math.max(1, rect.height);
  const x = prop(clip, 'x', local), y = prop(clip, 'y', local);
  const scale = clamp(prop(clip, 'scale', local), 5, 400) / 100;
  const rotation = prop(clip, 'rotation', local);
  const baseW = clip.kind === 'text' ? 0.62 : 0.72;
  const baseH = clip.kind === 'text' ? 0.34 : 0.72;
  const bw = Math.max(36, W * baseW * scale);
  const bh = Math.max(28, H * baseH * scale);
  const cx = W / 2 + (x / 100) * W;
  const cy = H / 2 + (y / 100) * H;
  return { left: cx - bw / 2, top: cy - bh / 2, width: bw, height: bh, cx, cy, rotation, rect };
}

function updateGizmo() {
  queued = false;
  if (!layerEl || !boxEl) return;
  const clip = currentClip();
  if (!clip) {
    layerEl.classList.add('hidden');
    layerEl.dataset.clipId = '';
    return;
  }
  if (dragging) return;
  layerEl.classList.remove('hidden');
  layerEl.dataset.clipId = clip.id;
  const local = clipLocalTime(clip);
  const g = boxGeometry(clip, local);
  boxEl.style.left = `${g.left.toFixed(2)}px`;
  boxEl.style.top = `${g.top.toFixed(2)}px`;
  boxEl.style.width = `${g.width.toFixed(2)}px`;
  boxEl.style.height = `${g.height.toFixed(2)}px`;
  boxEl.style.transform = `rotate(${g.rotation.toFixed(2)}deg)`;
  const tag = boxEl.querySelector('.pv-gizmo-tag');
  if (tag) tag.textContent = clip.name;
  const info = boxEl.querySelector('.pv-gizmo-info');
  if (info) info.textContent = `${Math.round(prop(clip, 'scale', local))}% · X ${Math.round(prop(clip, 'x', local))} · Y ${Math.round(prop(clip, 'y', local))}`;
}

export function queueGizmoUpdate() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(updateGizmo);
}

function startDrag(mode, e) {
  const clip = currentClip();
  if (!clip || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const local = clipLocalTime(clip);
  const g = boxGeometry(clip, local);
  const baseX = prop(clip, 'x', local), baseY = prop(clip, 'y', local);
  const baseScale = prop(clip, 'scale', local), baseRot = prop(clip, 'rotation', local);
  const sx = e.clientX, sy = e.clientY;
  const centerX = g.rect.left + g.cx, centerY = g.rect.top + g.cy;
  const startDist = Math.max(8, Math.hypot(sx - centerX, sy - centerY));
  const startAngle = Math.atan2(sy - centerY, sx - centerX) * 180 / Math.PI;
  let began = false;
  const label = mode === 'move' ? 'Move in preview' : mode === 'scale' ? 'Scale in preview' : 'Rotate in preview';
  const onMove = (ev) => {
    if (!began) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 2) return;
      began = true;
      dragging = true;
      beginGesture(label);
      layerEl.classList.add('is-dragging');
    }
    if (mode === 'move') {
      const dx = ((ev.clientX - sx) / g.rect.width) * 100;
      const dy = ((ev.clientY - sy) / g.rect.height) * 100;
      setPathValue(clip.id, 'props.x', round(clamp(baseX + dx, -100, 100), 2));
      setPathValue(clip.id, 'props.y', round(clamp(baseY + dy, -100, 100), 2));
    } else if (mode === 'scale') {
      const dist = Math.max(8, Math.hypot(ev.clientX - centerX, ev.clientY - centerY));
      const next = clamp(baseScale * (dist / startDist), 10, 300);
      setPathValue(clip.id, 'props.scale', round(next, 2));
    } else if (mode === 'rotate') {
      const ang = Math.atan2(ev.clientY - centerY, ev.clientX - centerX) * 180 / Math.PI;
      let next = baseRot + (ang - startAngle);
      while (next > 180) next -= 360;
      while (next < -180) next += 360;
      setPathValue(clip.id, 'props.rotation', round(clamp(next, -360, 360), 2));
    }
    // Live geometry update while dragging.
    const curLocal = clipLocalTime(clip);
    const ng = boxGeometry(clip, curLocal);
    boxEl.style.left = `${ng.left.toFixed(2)}px`;
    boxEl.style.top = `${ng.top.toFixed(2)}px`;
    boxEl.style.width = `${ng.width.toFixed(2)}px`;
    boxEl.style.height = `${ng.height.toFixed(2)}px`;
    boxEl.style.transform = `rotate(${ng.rotation.toFixed(2)}deg)`;
    const info = boxEl.querySelector('.pv-gizmo-info');
    if (info) info.textContent = `${Math.round(prop(clip, 'scale', curLocal))}% · X ${Math.round(prop(clip, 'x', curLocal))} · Y ${Math.round(prop(clip, 'y', curLocal))}`;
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
    queueGizmoUpdate();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

export function initPreviewGizmo() {
  stageEl = $('#preview-stage');
  if (!stageEl) return;
  layerEl = document.createElement('div');
  layerEl.id = 'pv-gizmo-layer';
  layerEl.className = 'pv-gizmo-layer hidden';
  layerEl.innerHTML = `
    <div class="pv-gizmo-box" id="pv-gizmo-box">
      <div class="pv-gizmo-tag"></div>
      <div class="pv-gizmo-info"></div>
      <button type="button" class="pv-gizmo-handle pv-gizmo-rotate" data-gizmo="rotate" title="Drag to rotate" aria-label="Rotate clip"></button>
      <button type="button" class="pv-gizmo-handle pv-gizmo-scale pv-tl" data-gizmo="scale" title="Drag to scale" aria-label="Scale clip"></button>
      <button type="button" class="pv-gizmo-handle pv-gizmo-scale pv-tr" data-gizmo="scale" title="Drag to scale" aria-label="Scale clip"></button>
      <button type="button" class="pv-gizmo-handle pv-gizmo-scale pv-bl" data-gizmo="scale" title="Drag to scale" aria-label="Scale clip"></button>
      <button type="button" class="pv-gizmo-handle pv-gizmo-scale pv-br" data-gizmo="scale" title="Drag to scale" aria-label="Scale clip"></button>
    </div>`;
  stageEl.appendChild(layerEl);
  boxEl = layerEl.querySelector('.pv-gizmo-box');
  boxEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.pv-gizmo-handle')) return;
    startDrag('move', e);
  });
  for (const h of layerEl.querySelectorAll('.pv-gizmo-handle')) {
    h.addEventListener('pointerdown', (e) => startDrag(h.dataset.gizmo, e));
  }
  on('boot', queueGizmoUpdate);
  on('selection', queueGizmoUpdate);
  on('change', queueGizmoUpdate);
  on('playhead', queueGizmoUpdate);
  on('playing', queueGizmoUpdate);
  on('ui', queueGizmoUpdate);
  on('gesture-end', queueGizmoUpdate);
  if ('ResizeObserver' in window && stageEl) {
    const ro = new ResizeObserver(() => queueGizmoUpdate());
    ro.observe(stageEl);
  }
  queueGizmoUpdate();
}
