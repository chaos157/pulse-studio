// AI Face Track: draw a box around a face, click the nose to set the tracking
// point, choose X / Y / X+Y, then track frame by frame. Tracking runs until
// the clip ends or the user presses Stop. It writes position keyframes so the
// tracked nose stays at its starting point (face stabilisation).
import { $, clamp, round, icon, toast, uid, on, emit } from './util.js';
import {
  state, getClip, getClipTrack, getAsset, commit, beginGesture, endGesture, afterMutate, setFaceTrackData,
} from './state.js';
import { evalPath, PROP_DEFS } from './renderer.js';
import { seekTo, sourceTimeForClip } from './preview.js';

const SAMPLE_W = 192;
let layerEl = null;
let shadeEl = null;
let boxEl = null;
let noseEl = null;
let panelEl = null;
let statusEl = null;
let optXEl = null, optYEl = null, startBtn = null, stopBtn = null, closeBtn = null, resetBtn = null;
let activeClipId = null;
let phase = 'idle'; // idle | box | nose | ready | tracking | done
let box = null; // normalized {x,y,w,h}
let nose = null; // normalized {x,y} tracking point (nose)
let axes = { x: true, y: true };
let stopRequested = false;
let runToken = 0;
let dragState = null;

function clip() { return activeClipId ? getClip(activeClipId) : null; }

function renderOverlay() {
  if (!layerEl) return;
  if (!activeClipId || phase === 'idle') {
    layerEl.classList.add('hidden');
    document.body.classList.remove('ft-active');
    return;
  }
  layerEl.classList.remove('hidden');
  document.body.classList.add('ft-active');
  boxEl.classList.toggle('hidden', !box);
  if (box) {
    boxEl.style.left = `${(box.x * 100).toFixed(2)}%`;
    boxEl.style.top = `${(box.y * 100).toFixed(2)}%`;
    boxEl.style.width = `${(box.w * 100).toFixed(2)}%`;
    boxEl.style.height = `${(box.h * 100).toFixed(2)}%`;
  }
  noseEl.classList.toggle('hidden', !nose);
  if (nose) {
    noseEl.style.left = `${(nose.x * 100).toFixed(2)}%`;
    noseEl.style.top = `${(nose.y * 100).toFixed(2)}%`;
  }
  optXEl.checked = axes.x;
  optYEl.checked = axes.y;
  optXEl.disabled = phase === 'tracking';
  optYEl.disabled = phase === 'tracking';
  startBtn.classList.toggle('hidden', phase === 'tracking' || phase === 'box' || phase === 'nose');
  startBtn.disabled = !(box && nose);
  startBtn.innerHTML = `${icon('sparkle')}<span>${phase === 'done' || phase === 'ready' && clip() && clip().faceTrack ? 'Re-track' : 'Start Tracking'}</span>`;
  stopBtn.classList.toggle('hidden', phase !== 'tracking');
  resetBtn.classList.toggle('hidden', phase === 'tracking');
  closeBtn.classList.toggle('hidden', phase === 'idle');
  shadeEl.style.pointerEvents = phase === 'box' || phase === 'nose' ? 'auto' : 'none';
  shadeEl.style.cursor = phase === 'nose' ? 'crosshair' : phase === 'box' ? 'crosshair' : 'default';
  if (!statusEl.dataset.locked) {
    if (phase === 'box') statusEl.textContent = 'Step 1 — drag a box around the face in the preview.';
    else if (phase === 'nose') statusEl.textContent = 'Step 2 — click on the nose inside the box to set the tracking point.';
    else if (phase === 'ready') statusEl.textContent = 'Step 3 — choose X, Y or both, then press Start Tracking.';
    else if (phase === 'done') statusEl.textContent = clip() && clip().faceTrack && clip().faceTrack.summary ? clip().faceTrack.summary : 'Tracking finished.';
    else if (phase === 'tracking') statusEl.textContent = 'Tracking frame by frame…';
  }
}

function pointNorm(e) {
  const r = shadeEl.getBoundingClientRect();
  return { x: clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1), y: clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1) };
}

function setPhase(next) {
  phase = next;
  if (next !== 'tracking') statusEl.dataset.locked = '';
  renderOverlay();
}

function closeOverlay(silent = true) {
  stopRequested = true;
  runToken += 1;
  if (phase === 'tracking') {
    endGesture();
    afterMutate('edit', { label: 'AI Face Track' });
  }
  activeClipId = null; phase = 'idle'; box = null; nose = null; dragState = null;
  if (statusEl) statusEl.dataset.locked = '';
  renderOverlay();
  void silent;
}

export function stopFaceTracking() {
  if (phase === 'tracking') stopRequested = true;
}

/** Open the face-track overlay for a video clip. */
export function startFaceTrackSetup(clipId = state.selectedClipId) {
  const target = getClip(clipId);
  if (!target) { toast('Select a video clip first.', 'info'); return false; }
  if (target.kind !== 'video' || !target.assetId) { toast('AI Face Track works on video clips with a face in the frame.', 'info'); return false; }
  const asset = getAsset(target.assetId);
  if (!asset) { toast('The clip media is missing.', 'error'); return false; }
  if (phase === 'tracking') stopRequested = true;
  // Jump into the clip so the preview shows the face to select.
  if (state.playhead < target.start || state.playhead > target.start + target.duration - 0.02) seekTo(target.start);
  activeClipId = target.id;
  box = null; nose = null; axes = { x: true, y: true }; stopRequested = false;
  statusEl.dataset.locked = '';
  phase = 'box';
  renderOverlay();
  toast('Face Track: drag a box around the face, then click the nose.', 'info', 3200);
  return true;
}

/* ---------------- Frame analysis helpers ---------------- */

function waitEvent(el, name, timeout = 700) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (done) return; done = true; el.removeEventListener(name, on); clearTimeout(timer); resolve(ok); };
    const on = () => finish(true);
    const timer = setTimeout(() => finish(false), timeout);
    el.addEventListener(name, on, { once: true });
  });
}

function toGray(imgData) {
  const d = imgData.data, n = d.length / 4;
  const g = new Float32Array(n);
  for (let i = 0, p = 0; p < n; i += 4, p++) g[p] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  return g;
}

function extractPatch(gray, w, h, cx, cy, r) {
  const size = r * 2 + 1;
  const out = new Float32Array(size * size);
  let sum = 0, n = 0;
  for (let dy = -r; dy <= r; dy++) {
    const yy = Math.round(cy) + dy;
    for (let dx = -r; dx <= r; dx++) {
      const xx = Math.round(cx) + dx;
      const v = (xx >= 0 && yy >= 0 && xx < w && yy < h) ? gray[yy * w + xx] : 0;
      out[n++] = v; sum += v;
    }
  }
  const mean = sum / Math.max(1, n);
  let norm = 0;
  for (let i = 0; i < n; i++) { out[i] -= mean; norm += out[i] * out[i]; }
  norm = Math.sqrt(norm);
  if (norm > 1e-4) for (let i = 0; i < n; i++) out[i] /= norm;
  return out;
}

function ncc(template, gray, w, h, cx, cy, r) {
  const size = r * 2 + 1;
  let sum = 0, sumSq = 0, dot = 0, n = 0;
  const rcx = Math.round(cx), rcy = Math.round(cy);
  for (let dy = -r; dy <= r; dy++) {
    const yy = rcy + dy;
    for (let dx = -r; dx <= r; dx++, n++) {
      const xx = rcx + dx;
      const v = (xx >= 0 && yy >= 0 && xx < w && yy < h) ? gray[yy * w + xx] : 0;
      sum += v; sumSq += v * v; dot += v * template[n];
    }
  }
  const mean = sum / n;
  const varv = sumSq - n * mean * mean;
  if (varv <= 1e-3) return -1;
  // template is zero-mean unit norm; dot of centered window with template:
  let centeredDot = dot;
  // template sums to ~0, so subtracting mean from the window barely changes the dot.
  return centeredDot / Math.sqrt(varv);
}

function findNose(template, gray, w, h, px, py, r, searchR) {
  let bestX = px, bestY = py, bestScore = -Infinity;
  const coarse = 2;
  for (let dy = -searchR; dy <= searchR; dy += coarse) {
    for (let dx = -searchR; dx <= searchR; dx += coarse) {
      const x = px + dx, y = py + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const s = ncc(template, gray, w, h, x, y, r) - Math.hypot(dx, dy) * 0.0007;
      if (s > bestScore) { bestScore = s; bestX = x; bestY = y; }
    }
  }
  const bx = bestX, by = bestY;
  for (let dy = -coarse; dy <= coarse; dy++) {
    for (let dx = -coarse; dx <= coarse; dx++) {
      const x = clamp(bx + dx, 0, w - 1), y = clamp(by + dy, 0, h - 1);
      const s = ncc(template, gray, w, h, x, y, r) - Math.hypot(x - px, y - py) * 0.0007;
      if (s > bestScore) { bestScore = s; bestX = x; bestY = y; }
    }
  }
  return { x: bestX, y: bestY, score: bestScore };
}

async function grabFrame(video, canvas, cctx, target) {
  const maxT = Math.max(0, (video.duration || 0) - 0.03);
  const t = clamp(target, 0, maxT);
  if (Math.abs(video.currentTime - t) > 0.012) {
    const p = waitEvent(video, 'seeked', 900);
    try { video.currentTime = t; } catch (_) { /* ignore */ }
    await p;
  } else if (video.readyState < 2) {
    await waitEvent(video, 'loadeddata', 500);
  }
  cctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return toGray(cctx.getImageData(0, 0, canvas.width, canvas.height));
}

function putKey(clipObj, path, t, value, easePoints) {
  const arr = clipObj.keyframes[path] || [];
  const near = arr.find((k) => Math.abs(k.t - t) <= 0.001);
  const item = { id: uid('kf'), t: round(t, 4), value: round(value, 3), points: easePoints || [0, 0, 1, 1], easeName: easePoints ? 'Ease In Out' : 'Linear' };
  if (near) { near.t = item.t; near.value = item.value; near.points = item.points; near.easeName = item.easeName; }
  else arr.push(item);
  arr.sort((a, b) => a.t - b.t);
  clipObj.keyframes[path] = arr;
}

async function runTracking(token) {
  const c = clip();
  if (!c) { closeOverlay(); return; }
  const asset = getAsset(c.assetId);
  if (!asset) { toast('Clip media missing.', 'error'); closeOverlay(); return; }
  const fps = Math.max(1, state.project.fps || 30);
  const startLocal = clamp(state.playhead - c.start, 0, Math.max(0, c.duration - 1 / fps));
  const nose0 = { x: nose.x, y: nose.y };
  const nosePixel = { x: nose0.x * SAMPLE_W, y: nose0.y * (SAMPLE_W * ((asset.height || 1080) / Math.max(1, asset.width || 1920))) };
  const sampleH = Math.max(16, Math.round(SAMPLE_W * ((asset.height || state.project.height || 1080) / Math.max(1, asset.width || state.project.width || 1920))));
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  video.src = `/api/media/file/${encodeURIComponent(asset.id)}`;
  Object.assign(video.style, { position: 'fixed', left: '-9999px', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(video);
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_W; canvas.height = sampleH;
  const cctx = canvas.getContext('2d', { willReadFrequently: true });
  statusEl.dataset.locked = '1';
  statusEl.textContent = 'Loading video for tracking…';
  try {
    if (video.readyState < 1) await waitEvent(video, 'loadedmetadata', 6000);
    if (token !== runToken || stopRequested) return;
    const first = await grabFrame(video, canvas, cctx, sourceTimeForClip(c, startLocal));
    const r = Math.max(5, Math.round(Math.min(SAMPLE_W, sampleH) * 0.065));
    const searchR = Math.max(8, Math.round(Math.min(SAMPLE_W, sampleH) * 0.16));
    const p0 = { x: clamp(nosePixel.x, 0, SAMPLE_W - 1), y: clamp(nosePixel.y, 0, sampleH - 1) };
    const template = extractPatch(first, SAMPLE_W, sampleH, p0.x, p0.y, r);

    const propBaseX = Number(evalPath(c, 'props.x', startLocal, PROP_DEFS.x.def)) || 0;
    const propBaseY = Number(evalPath(c, 'props.y', startLocal, PROP_DEFS.y.def)) || 0;
    beginGesture('AI Face Track');
    // Keep keys before the tracked range, replace everything inside it.
    if (axes.x) c.keyframes['props.x'] = (c.keyframes['props.x'] || []).filter((k) => k.t < startLocal - 0.02);
    if (axes.y) c.keyframes['props.y'] = (c.keyframes['props.y'] || []).filter((k) => k.t < startLocal - 0.02);
    if (axes.x) putKey(c, 'props.x', startLocal, propBaseX);
    if (axes.y) putKey(c, 'props.y', startLocal, propBaseY);

    const frame0 = Math.round(startLocal * fps);
    const totalFrames = Math.max(1, Math.floor((c.duration - 1e-4) * fps) - frame0);
    let curX = p0.x, curY = p0.y;
    let nx = p0.x / SAMPLE_W, ny = p0.y / sampleH;
    setFaceTrackData(c.id, { box: { ...box }, nose: { ...nose0 }, startNose: { ...nose0 }, axes: { ...axes }, frames: 0, progress: 0 });
    afterMutate('gesture', { live: true, faceTrack: true });
    renderOverlay();
    let doneFrames = 0;
    for (let df = 1; df <= totalFrames; df++) {
      if (token !== runToken || stopRequested) break;
      const local = (frame0 + df) / fps;
      if (local >= c.duration - 1e-4) break;
      const target = sourceTimeForClip(c, local);
      const gray = await grabFrame(video, canvas, cctx, target);
      if (token !== runToken || stopRequested) break;
      const found = findNose(template, gray, SAMPLE_W, sampleH, curX, curY, r, searchR);
      curX = found.x; curY = found.y;
      nx = curX / SAMPLE_W; ny = curY / sampleH;
      const dxN = nx - nose0.x;
      const dyN = ny - nose0.y;
      if (axes.x) putKey(c, 'props.x', local, propBaseX - dxN * 100);
      if (axes.y) putKey(c, 'props.y', local, propBaseY - dyN * 100);
      doneFrames += 1;
      setFaceTrackData(c.id, { box: { ...box }, nose: { x: nx, y: ny }, startNose: { ...nose0 }, axes: { ...axes }, frames: doneFrames, progress: doneFrames / Math.max(1, totalFrames) });
      nose = { x: nx, y: ny };
      statusEl.textContent = `Tracking frame ${frame0 + df + 1} / ${frame0 + totalFrames + 1} · score ${(found.score * 100).toFixed(0)}% · press Stop to finish early`;
      renderOverlay();
      state.playhead = clamp(c.start + local, 0, Math.max(0, state.project.tracks.flatMap((t) => t.clips).reduce((m, x) => Math.max(m, x.start + x.duration), 0)));
      emit('playhead', { fromPlayback: false });
      afterMutate('gesture', { live: true, faceTrack: true });
      await new Promise((res) => setTimeout(res, 0));
    }
    if (token !== runToken) return;
    const stopped = stopRequested;
    const trackedEnd = (frame0 + doneFrames) / fps;
    if (axes.x) c.keyframes['props.x'].sort((a, b) => a.t - b.t);
    if (axes.y) c.keyframes['props.y'].sort((a, b) => a.t - b.t);
    const summary = `${stopped ? 'Stopped' : 'Finished'} — tracked ${doneFrames + 1} frame${doneFrames === 0 ? '' : 's'} to ${trackedEnd.toFixed(2)}s.`;
    setFaceTrackData(c.id, { ...(c.faceTrack || {}), box: { ...box }, nose: { x: nx, y: ny }, startNose: { ...nose0 }, axes: { ...axes }, frames: doneFrames + 1, progress: 1, stopped, summary });
    endGesture();
    afterMutate('edit', { label: 'AI Face Track', faceTrackDone: true });
    if (c.faceTrack) c.faceTrack.summary = summary;
    stopRequested = false;
    phase = 'done';
    statusEl.dataset.locked = '';
    renderOverlay();
    statusEl.textContent = summary;
    toast(summary, 'success', 3000);
  } catch (err) {
    if (token === runToken) {
      endGesture();
      afterMutate('edit', { label: 'AI Face Track' });
      phase = 'ready';
      statusEl.dataset.locked = '';
      renderOverlay();
      toast(`Face tracking failed: ${err.message}`, 'error', 3500);
    }
  } finally {
    video.pause(); video.removeAttribute('src'); video.load(); video.remove();
  }
}

function beginTracking() {
  if (!box || !nose) { toast('Draw a face box and click the nose first.', 'info'); return; }
  if (!axes.x && !axes.y) { toast('Choose Track X, Track Y, or both.', 'info'); return; }
  const trackClip = clip();
  if (!trackClip) { closeOverlay(); return; }
  if (phase === 'done') {
    // Re-track from the original box + nose selection, starting at the clip start.
    if (trackClip.faceTrack && trackClip.faceTrack.startNose) nose = { ...trackClip.faceTrack.startNose };
    if (state.playhead > trackClip.start + 0.02) seekTo(trackClip.start);
  } else if (state.playhead < trackClip.start || state.playhead > trackClip.start + trackClip.duration) {
    seekTo(trackClip.start);
  }
  stopRequested = false;
  runToken += 1;
  const token = runToken;
  setFaceTrackData(activeClipId, null);
  statusEl.dataset.locked = '1';
  phase = 'tracking';
  statusEl.textContent = 'Tracking frame by frame…';
  renderOverlay();
  runTracking(token);
}

function resetSelection() {
  if (phase === 'tracking') return;
  box = null; nose = null;
  setFaceTrackData(activeClipId, null);
  setPhase('box');
}

export function initFaceTrack() {
  const stage = $('#preview-stage');
  if (!stage) return;
  layerEl = document.createElement('div');
  layerEl.id = 'ft-layer';
  layerEl.className = 'ft-layer hidden';
  layerEl.innerHTML = `
    <div class="ft-shade" id="ft-shade"></div>
    <div class="ft-box hidden" id="ft-box"><span class="ft-box-corner tl"></span><span class="ft-box-corner tr"></span><span class="ft-box-corner bl"></span><span class="ft-box-corner br"></span></div>
    <div class="ft-nose hidden" id="ft-nose"><span></span></div>
    <div class="ft-panel" id="ft-panel">
      <div class="ft-panel-head"><span class="ft-panel-title">${icon('sparkle')}<span>AI Face Track</span></span><button type="button" class="icon-btn ft-close" id="ft-close" title="Close face tracker" aria-label="Close face tracker">${icon('close')}</button></div>
      <div class="ft-status" id="ft-status">Drag a box around the face in the preview.</div>
      <div class="ft-note">Template matching on the source frame. Best on untrimmed, untransformed clips that fill the frame; scale, rotation or crop can reduce accuracy.</div>
      <div class="ft-options">
        <label class="ft-check"><input type="checkbox" id="ft-opt-x" checked><span>Track X</span></label>
        <label class="ft-check"><input type="checkbox" id="ft-opt-y" checked><span>Track Y</span></label>
      </div>
      <div class="ft-actions">
        <button type="button" class="btn btn-ghost btn-xs" id="ft-reset">${icon('refresh')}<span>Redo Box</span></button>
        <button type="button" class="btn btn-primary btn-xs" id="ft-start">${icon('sparkle')}<span>Start Tracking</span></button>
        <button type="button" class="btn btn-danger btn-xs hidden" id="ft-stop">${icon('pause')}<span>Stop</span></button>
      </div>
    </div>`;
  stage.appendChild(layerEl);
  shadeEl = layerEl.querySelector('#ft-shade');
  boxEl = layerEl.querySelector('#ft-box');
  noseEl = layerEl.querySelector('#ft-nose');
  panelEl = layerEl.querySelector('#ft-panel');
  statusEl = layerEl.querySelector('#ft-status');
  optXEl = layerEl.querySelector('#ft-opt-x');
  optYEl = layerEl.querySelector('#ft-opt-y');
  startBtn = layerEl.querySelector('#ft-start');
  stopBtn = layerEl.querySelector('#ft-stop');
  closeBtn = layerEl.querySelector('#ft-close');
  resetBtn = layerEl.querySelector('#ft-reset');

  shadeEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    if (phase === 'box') {
      const p = pointNorm(e);
      dragState = { sx: p.x, sy: p.y };
      box = { x: p.x, y: p.y, w: 0, h: 0 };
      renderOverlay();
      const onMove = (ev) => {
        if (!dragState) return;
        const q = pointNorm(ev);
        box = { x: Math.min(dragState.sx, q.x), y: Math.min(dragState.sy, q.y), w: Math.abs(q.x - dragState.sx), h: Math.abs(q.y - dragState.sy) };
        renderOverlay();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        dragState = null;
        if (box && box.w >= 0.04 && box.h >= 0.04) {
          nose = null;
          phase = 'nose';
          renderOverlay();
        } else {
          box = null; renderOverlay();
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    } else if (phase === 'nose' && box) {
      const p = pointNorm(e);
      const pad = 0.04;
      if (p.x < box.x - pad || p.x > box.x + box.w + pad || p.y < box.y - pad || p.y > box.y + box.h + pad) {
        toast('Click the nose inside the face box.', 'info', 1800);
        return;
      }
      nose = p;
      phase = 'ready';
      renderOverlay();
    }
  });

  optXEl.addEventListener('change', () => { axes.x = optXEl.checked; });
  optYEl.addEventListener('change', () => { axes.y = optYEl.checked; });
  startBtn.addEventListener('click', (e) => { e.stopPropagation(); beginTracking(); });
  stopBtn.addEventListener('click', (e) => { e.stopPropagation(); stopFaceTracking(); });
  resetBtn.addEventListener('click', (e) => { e.stopPropagation(); resetSelection(); });
  closeBtn.addEventListener('click', (e) => { e.stopPropagation(); closeOverlay(); });
  panelEl.addEventListener('pointerdown', (e) => e.stopPropagation());

  on('selection', () => {
    if (!activeClipId) return;
    if (phase === 'tracking') return;
    if (state.selectedClipId !== activeClipId || !clip()) closeOverlay();
  });
  on('playing', (d) => {
    if (d && d.playing && activeClipId && phase !== 'tracking') closeOverlay();
  });
  on('change', (d) => {
    if (!activeClipId) return;
    const reason = d && d.reason;
    if ((reason === 'load' || reason === 'undo' || reason === 'redo') && phase !== 'tracking') closeOverlay();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeClipId && !document.querySelector('.modal-backdrop')) {
      e.stopPropagation();
      closeOverlay();
    }
  });
}
