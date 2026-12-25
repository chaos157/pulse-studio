// AI Face Tracker Studio: a dedicated interface (detached from the preview)
// that detects faces with the bundled YuNet ONNX model or lets you draw a box
// around a head, set the track point on the nose, then follows both the point
// and the box frame by frame. Tracking can drive X, Y, X+Y, Rotation and Scale
// keyframes on the clip. Everything runs locally in WebAssembly.
import { clamp, round, icon, toast, uid, escapeHtml } from './util.js';
import {
  state, getClip, getAsset, commit, beginGesture, endGesture, afterMutate, setFaceTrackData, projectDuration,
} from './state.js';
import { evalPath, PROP_DEFS } from './renderer.js';
import { seekTo, sourceTimeForClip } from './preview.js';
import { openModal, closeModal } from './modals.js';

const YUNET_URL = '/static/vendor/face_detection_yunet_2023mar.onnx';
const WASM_PATH = '/static/vendor/';
const CANVAS_W = 960;
const CANVAS_H = 540;
const QUALITY_W = { fast: 160, balanced: 224, high: 288 };

let yunet = null;
let yunetPromise = null;

async function getYunet() {
  if (yunet) return yunet;
  if (yunetPromise) return yunetPromise;
  yunetPromise = (async () => {
    const ort = window.ort || globalThis.ort;
    if (!ort) throw new Error('AI runtime not loaded');
    ort.env.wasm.wasmPaths = WASM_PATH;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    const resp = await fetch(YUNET_URL);
    if (!resp.ok) throw new Error(`Face model unavailable (${resp.status})`);
    const buf = await resp.arrayBuffer();
    const sess = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    yunet = { ort, sess };
    return yunet;
  })().catch((err) => {
    yunetPromise = null;
    throw err;
  });
  return yunetPromise;
}

/* ---------------- YuNet face detection ---------------- */

const detCanvases = new Map(); // input size -> { c, ctx }
function detectCanvas(S) {
  let e = detCanvases.get(S);
  if (!e) {
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    e = { c, ctx: c.getContext('2d', { willReadFrequently: true }) };
    detCanvases.set(S, e);
  }
  return e;
}

function outOf(res, key, stride) {
  if (res[`${key}_${stride}`]) return res[`${key}_${stride}`];
  const name = Object.keys(res).find((k) => new RegExp(`(^|_)${key}_${stride}$`).test(k) || k === `${key}${stride}`);
  return name ? res[name] : null;
}

function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / Math.max(1e-6, a.w * a.h + b.w * b.h - inter);
}

function clampFace(f) {
  const x1 = clamp(f.x, 0, 1), y1 = clamp(f.y, 0, 1);
  const x2 = clamp(f.x + f.w, 0, 1), y2 = clamp(f.y + f.h, 0, 1);
  const w = Math.min(1, Math.max(0.005, x2 - x1)), h = Math.min(1, Math.max(0.005, y2 - y1));
  return {
    x: Math.min(x1, 1 - w), y: Math.min(y1, 1 - h), w, h, score: f.score, landmarks: f.landmarks || [],
  };
}

/**
 * Run YuNet on a region of the source frame (pixel rectangle rx, ry, rw, rh)
 * resized into an S x S letterboxed input. Output boxes and landmarks are
 * returned in full-frame normalized coordinates. Using a region lets small
 * faces be detected and refined at a much higher effective resolution.
 */
async function runYunetRegion(source, sw, sh, rx, ry, rw, rh, S, scoreThresh) {
  if (!(rw > 4 && rh > 4)) return [];
  const { ort, sess } = await getYunet();
  const { ctx } = detectCanvas(S);
  const scale = Math.min(S / rw, S / rh);
  const dw = rw * scale, dh = rh * scale;
  const dx = (S - dw) / 2, dy = (S - dh) / 2;
  ctx.fillStyle = 'rgb(114,114,114)';
  ctx.fillRect(0, 0, S, S);
  try { ctx.drawImage(source, rx, ry, rw, rh, dx, dy, dw, dh); } catch (_) { return []; }
  const px = ctx.getImageData(0, 0, S, S).data;
  const n = S * S;
  const data = new Float32Array(n * 3);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    // YuNet expects BGR channel order, values 0..255, letterboxed to S x S.
    data[i] = px[p + 2];
    data[n + i] = px[p + 1];
    data[2 * n + i] = px[p];
  }
  const inName = sess.inputNames && sess.inputNames[0] ? sess.inputNames[0] : 'input';
  const feeds = { [inName]: new ort.Tensor('float32', data, [1, 3, S, S]) };
  const res = await sess.run(feeds);
  const cands = [];
  for (const stride of [8, 16, 32]) {
    const clsT = outOf(res, 'cls', stride);
    const objT = outOf(res, 'obj', stride);
    const bboxT = outOf(res, 'bbox', stride);
    const kpsT = outOf(res, 'kps', stride);
    if (!clsT || !objT || !bboxT) continue;
    const cols = S / stride;
    const cls = clsT.data, obj = objT.data, bbox = bboxT.data, kps = kpsT ? kpsT.data : null;
    const total = cols * cols;
    for (let idx = 0; idx < total; idx++) {
      const score = Math.sqrt(Math.max(0, cls[idx]) * Math.max(0, obj[idx]));
      if (!(score >= scoreThresh)) continue;
      const cx = (idx % cols + bbox[idx * 4]) * stride;
      const cy = (Math.floor(idx / cols) + bbox[idx * 4 + 1]) * stride;
      const bw = Math.exp(bbox[idx * 4 + 2]) * stride;
      const bh = Math.exp(bbox[idx * 4 + 3]) * stride;
      if (!(bw > 2 && bh > 2)) continue;
      // Input pixel -> source region -> full-frame normalized coordinates.
      const x1 = rx + ((cx - bw / 2 - dx) / dw) * rw;
      const y1 = ry + ((cy - bh / 2 - dy) / dh) * rh;
      const wpx = (bw / dw) * rw, hpx = (bh / dh) * rh;
      const landmarks = [];
      if (kps) {
        for (let k = 0; k < 5; k++) {
          const lx = (kps[idx * 10 + k * 2] + (idx % cols)) * stride;
          const ly = (kps[idx * 10 + k * 2 + 1] + Math.floor(idx / cols)) * stride;
          landmarks.push({
            x: (rx + ((lx - dx) / dw) * rw) / sw,
            y: (ry + ((ly - dy) / dh) * rh) / sh,
          });
        }
      }
      const box = clampFace({ x: x1 / sw, y: y1 / sh, w: wpx / sw, h: hpx / sh, score, landmarks });
      if (box.w < 0.012 || box.h < 0.012) continue;
      cands.push(box);
    }
  }
  return cands;
}

/** Sort candidates by score and merge duplicates from overlapping passes. */
function mergeFaces(cands, limit = 8) {
  cands.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const cnd of cands) {
    if (kept.some((k) => {
      if (iou(k, cnd) > 0.35) return true;
      // Same face found in two passes with slightly different box size.
      const ix = Math.min(k.x + k.w, cnd.x + cnd.w) - Math.max(k.x, cnd.x);
      const iy = Math.min(k.y + k.h, cnd.y + cnd.h) - Math.max(k.y, cnd.y);
      if (ix <= 0 || iy <= 0) return false;
      return (ix * iy) / Math.max(1e-9, Math.min(k.w * k.h, cnd.w * cnd.h)) > 0.72;
    })) continue;
    kept.push(cnd);
    if (kept.length >= limit) break;
  }
  return kept;
}

/**
 * Detect faces in the current video frame.
 *
 * Manual Detect Faces (`thorough: true`, the default) runs a large full-frame
 * pass, four overlapping tile passes for small faces, and a tight high-
 * resolution refinement pass per face so boxes and the five landmarks are
 * accurate. Tracking passes `focus` (the previous face box): a padded crop
 * around that face is re-detected at high resolution, falling back to a full-
 * frame pass when the face leaves the crop or is lost.
 */
export async function detectFacesInVideo(video, scoreThresh = 0.55, opts = {}) {
  const vw = video.videoWidth || video.width || 0, vh = video.videoHeight || video.height || 0;
  if (!vw || !vh) return [];
  const thorough = opts.thorough !== false;
  const focus = opts.focus || null;
  const maxFaces = Math.max(1, Number(opts.maxFaces) || 8);
  const results = [];
  if (focus) {
    const side = Math.max(focus.w * vw, focus.h * vh) * 2.15;
    const cx = (focus.x + focus.w / 2) * vw, cy = (focus.y + focus.h / 2) * vh;
    const rx = Math.max(0, Math.min(vw - side, cx - side / 2));
    const ry = Math.max(0, Math.min(vh - side, cy - side / 2));
    const rw = Math.min(vw - rx, side), rh = Math.min(vh - ry, side);
    try {
      const hits = await runYunetRegion(video, vw, vh, rx, ry, rw, rh, 640, Math.max(0.25, scoreThresh - 0.12));
      results.push(...hits);
    } catch (_) { /* fall through to the full-frame pass */ }
    if (results.length) return mergeFaces(results, maxFaces).map((f, i) => ({ ...f, name: `Person ${i + 1}` }));
  }
  // The bundled YuNet model has a fixed 640 x 640 input. Extra accuracy comes
  // from resolution on the face: overlapping tile crops and per-face crops
  // below make small faces much larger than they are in the full frame.
  results.push(...await runYunetRegion(video, vw, vh, 0, 0, vw, vh, 640, scoreThresh));
  if (thorough) {
    // 2x2 overlapping tiles: a face that is small in the full frame becomes
    // large inside a tile and is detected with clearly higher confidence.
    const tw = vw * 0.6, th = vh * 0.6;
    const stepX = vw - tw, stepY = vh - th;
    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        try {
          results.push(...await runYunetRegion(video, vw, vh, tx * stepX, ty * stepY, tw, th, 640, Math.max(0.35, scoreThresh + 0.05)));
        } catch (_) { /* a single failed tile must not lose the others */ }
      }
    }
  }
  let kept = mergeFaces(results, maxFaces);
  if (thorough) {
    // Tight crop refinement per face: the face fills most of the 640 input, so
    // the box edges and landmarks snap to the real features instead of a
    // coarse grid cell.
    const refined = [];
    for (const f of kept) {
      const side = Math.max(f.w * vw, f.h * vh) * 2.2;
      const cx = (f.x + f.w / 2) * vw, cy = (f.y + f.h / 2) * vh;
      const rx = Math.max(0, Math.min(Math.max(0, vw - 16), cx - side / 2));
      const ry = Math.max(0, Math.min(Math.max(0, vh - 16), cy - side / 2));
      const rw = Math.min(vw - rx, side), rh = Math.min(vh - ry, side);
      let best = f, bestGain = -1;
      try {
        const ref = await runYunetRegion(video, vw, vh, rx, ry, rw, rh, 640, 0.25);
        for (const c of ref) {
          const v = iou(f, c);
          const gain = v * 0.55 + c.score * 0.45;
          if (v > 0.45 && gain > bestGain) { bestGain = gain; best = c; }
        }
      } catch (_) { /* keep the coarse box */ }
      refined.push({ ...best, score: Math.max(f.score, best.score) });
    }
    kept = mergeFaces(refined.concat(kept), maxFaces);
  }
  return kept.map((f, i) => ({ ...f, name: `Person ${i + 1}` }));
}

function featurePoint(face, feature) {
  const lm = face.landmarks || [];
  if (feature === 'eyes' && lm.length >= 2) return { x: (lm[0].x + lm[1].x) / 2, y: (lm[0].y + lm[1].y) / 2 };
  if (feature === 'mouth' && lm.length >= 5) return { x: (lm[3].x + lm[4].x) / 2, y: (lm[3].y + lm[4].y) / 2 };
  if (feature === 'centre' || lm.length < 3) return { x: face.x + face.w / 2, y: face.y + face.h / 2 };
  return { x: lm[2].x, y: lm[2].y };
}

function eyeAngleAndSpan(face) {
  const lm = face.landmarks || [];
  if (lm.length < 2) return null;
  const dx = lm[1].x - lm[0].x;
  const dy = (lm[1].y - lm[0].y) * ((state.project && state.project.width) || 16) / Math.max(1, (state.project && state.project.height) || 9);
  return { angle: Math.atan2(dy, dx) * 180 / Math.PI, span: Math.hypot(dx, dy) };
}

/* ---------------- Frame analysis helpers ---------------- */

function waitEvent(el, name, timeout = 1200) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (done) return; done = true; el.removeEventListener(name, on); clearTimeout(timer); resolve(ok); };
    const on = () => finish(true);
    const timer = setTimeout(() => finish(false), timeout);
    el.addEventListener(name, on, { once: true });
  });
}

async function seekVideo(video, t) {
  const maxT = Math.max(0, (video.duration || 0) - 0.02);
  const target = clamp(Number(t) || 0, 0, maxT);
  if (video.readyState < 1) await waitEvent(video, 'loadedmetadata', 6000);
  if (Math.abs(video.currentTime - target) > 0.008) {
    const p = waitEvent(video, 'seeked', 1500);
    try { video.currentTime = target; } catch (_) { /* ignore */ }
    await p;
  } else if (video.readyState < 2) {
    await waitEvent(video, 'loadeddata', 800);
  }
}

function toGray(imgData) {
  const d = imgData.data, n = d.length / 4;
  const g = new Float32Array(n);
  for (let i = 0, p = 0; p < n; p++, i += 4) g[p] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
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

/** Zero-mean unit-norm patch sampled with rotation/scale around (cx, cy). */
function samplePatch(gray, w, h, cx, cy, r, angleDeg, scale) {
  const size = r * 2 + 1;
  const out = new Float32Array(size * size);
  const a = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  let sum = 0, n = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const rx = (dx * ca + dy * sa) * scale;
      const ry = (-dx * sa + dy * ca) * scale;
      const sx = cx + rx, sy = cy + ry;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const fx = sx - x0, fy = sy - y0;
      const at = (xx, yy) => (xx >= 0 && yy >= 0 && xx < w && yy < h) ? gray[yy * w + xx] : 0;
      const v = at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy) + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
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
  return dot / Math.sqrt(varv);
}

function findPoint(template, gray, w, h, px, py, r, searchR) {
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

function dotUnit(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

function putKey(c, path, t, value) {
  const arr = c.keyframes[path] || [];
  const near = arr.find((k) => Math.abs(k.t - t) <= 0.001);
  const item = { id: uid('kf'), t: round(t, 4), value: round(value, 3), points: [0, 0, 1, 1], easeName: 'Linear' };
  if (near) { near.t = item.t; near.value = item.value; near.points = item.points; near.easeName = item.easeName; }
  else arr.push(item);
  arr.sort((a, b) => a.t - b.t);
  c.keyframes[path] = arr;
}

/* ---------------- Studio session ---------------- */

let S = null;

const AXES_LABEL = { both: 'X + Y', x: 'X only', y: 'Y only' };
const FEATURE_LABEL = { nose: 'Nose', eyes: 'Eyes midpoint', mouth: 'Mouth centre', centre: 'Face centre' };
const FEATURE_SHORT = { nose: 'Nose', eyes: 'Eyes', mouth: 'Mouth', centre: 'Face centre' };

function clip() { return S && S.clipId ? getClip(S.clipId) : null; }

function targetLabel() {
  if (!S) return '';
  const feat = S.selected >= 0 && S.faces[S.selected] ? (S.feature === 'nose' && S.manual ? 'Nose' : FEATURE_SHORT[S.feature] || 'Nose') : 'Nose (manual)';
  const extras = [];
  if (S.rotation) extras.push('Rotation');
  if (S.scale) extras.push('Scale');
  return `${feat} · ${AXES_LABEL[S.axesMode] || 'X + Y'}${extras.length ? ' · ' + extras.join(' + ') : ''}`;
}

function setStatus(text) {
  if (S && S.el && S.el.status) S.el.status.textContent = text;
}

function setHint(text) {
  if (S && S.el && S.el.hint) {
    S.el.hint.textContent = text || '';
    S.el.hint.classList.toggle('hidden', !text);
  }
}

function updateHeader() {
  if (!S || !S.el) return;
  S.el.target.textContent = targetLabel();
  S.el.zoom.textContent = `${Math.round(S.zoom * 100)}%`;
  if (S.el.progress) S.el.progress.style.width = `${Math.round((S.progress || 0) * 100)}%`;
  const c = clip();
  const tracked = !!(c && c.faceTrack && c.faceTrack.frames);
  if (S.el.trackBtn) {
    S.el.trackBtn.innerHTML = `${icon('sparkle')}<span>${tracked ? 'Re-track' : 'Start Tracking'}</span>`;
    S.el.trackBtn.disabled = S.tracking || !(S.box && S.point);
  }
  if (S.el.stopBtn) S.el.stopBtn.classList.toggle('hidden', !S.tracking);
  // axes segmented state
  for (const b of S.el.axesBtns) b.classList.toggle('active', b.dataset.axes === S.axesMode);
  if (S.el.rotEl) S.el.rotEl.checked = !!S.rotation;
  if (S.el.scaleEl) S.el.scaleEl.checked = !!S.scale;
  for (const b of S.el.toolBtns) b.classList.toggle('active', b.dataset.tool === S.tool);
  if (S.el.panBtn) S.el.panBtn.classList.toggle('active', S.panMode);
  if (S.el.undoBtn) S.el.undoBtn.disabled = !S.undo.length;
  if (S.el.time) S.el.time.textContent = `${S.localStart.toFixed(2)}s / ${(clip() ? clip().duration : 0).toFixed(2)}s`;
  if (S.el.scrub && document.activeElement !== S.el.scrub) S.el.scrub.value = String(S.localStart);
}

/* ---------------- Canvas view ---------------- */

function videoView() {
  const vw = (S.video.videoWidth) || 16, vh = (S.video.videoHeight) || 9;
  const sc = Math.min(CANVAS_W / vw, CANVAS_H / vh);
  const w = vw * sc, h = vh * sc;
  return { dx: (CANVAS_W - w) / 2, dy: (CANVAS_H - h) / 2, dw: w, dh: h };
}

function normToCanvas(u, v) {
  const view = videoView();
  return { x: view.dx + u * view.dw, y: view.dy + v * view.dh };
}

function canvasToNorm(e) {
  const cv = S.el.canvas;
  const r = cv.getBoundingClientRect();
  const mx = ((e.clientX - r.left) / Math.max(1, r.width)) * CANVAS_W;
  const my = ((e.clientY - r.top) / Math.max(1, r.height)) * CANVAS_H;
  // undo zoom/pan around canvas centre (same transform as drawStudio)
  const cx = CANVAS_W / 2, cy = CANVAS_H / 2;
  const xz = (mx - cx - S.panX) / S.zoom + cx;
  const yz = (my - cy - S.panY) / S.zoom + cy;
  const view = videoView();
  return { x: clamp((xz - view.dx) / view.dw, 0, 1), y: clamp((yz - view.dy) / view.dh, 0, 1) };
}

function drawRotatedBox(ctx, box, angleDeg, opts = {}) {
  const p0 = normToCanvas(box.x, box.y);
  const p1 = normToCanvas(box.x + box.w, box.y + box.h);
  const w = p1.x - p0.x, h = p1.y - p0.y;
  const cx = (p0.x + p1.x) / 2, cy = (p0.y + p1.y) / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(((angleDeg || 0) * Math.PI) / 180);
  ctx.lineJoin = 'round';
  ctx.lineWidth = opts.lineWidth || 3;
  ctx.strokeStyle = opts.color || '#fbbf24';
  ctx.fillStyle = opts.fill || 'rgba(251, 191, 36, 0.08)';
  if (opts.dash) ctx.setLineDash(opts.dash);
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);
  // corner accents
  if (!opts.dash) {
    ctx.lineWidth = 4;
    const c = Math.min(22, w * 0.18, h * 0.18);
    ctx.beginPath();
    ctx.moveTo(-w / 2, -h / 2 + c); ctx.lineTo(-w / 2, -h / 2); ctx.lineTo(-w / 2 + c, -h / 2);
    ctx.moveTo(w / 2 - c, -h / 2); ctx.lineTo(w / 2, -h / 2); ctx.lineTo(w / 2, -h / 2 + c);
    ctx.moveTo(w / 2, h / 2 - c); ctx.lineTo(w / 2, h / 2); ctx.lineTo(w / 2 - c, h / 2);
    ctx.moveTo(-w / 2 + c, h / 2); ctx.lineTo(-w / 2, h / 2); ctx.lineTo(-w / 2, h / 2 - c);
    ctx.stroke();
  }
  ctx.restore();
}

function drawCross(ctx, pt, color = '#facc15', label = '') {
  const p = normToCanvas(pt.x, pt.y);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(p.x - 15, p.y); ctx.lineTo(p.x + 15, p.y);
  ctx.moveTo(p.x, p.y - 15); ctx.lineTo(p.x, p.y + 15);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
  ctx.fill();
  if (label) {
    ctx.font = '700 12px "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(8,12,18,0.82)';
    const tw = ctx.measureText(label).width;
    ctx.fillRect(p.x + 14, p.y - 26, tw + 12, 20);
    ctx.fillStyle = color;
    ctx.fillText(label, p.x + 20, p.y - 12);
  }
  ctx.restore();
}

function drawLabel(ctx, text, x, y, color) {
  ctx.save();
  ctx.font = '700 13px "Segoe UI", sans-serif';
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(6,10,16,0.86)';
  ctx.fillRect(x, y - 22, tw + 14, 21);
  ctx.fillStyle = color;
  ctx.fillText(text, x + 7, y - 7);
  ctx.restore();
}

function drawStudio() {
  if (!S || !S.el || !S.el.canvas) return;
  const cv = S.el.canvas;
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#070b11';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  if (!S.video || S.video.readyState < 2) return;
  const cx = CANVAS_W / 2, cy = CANVAS_H / 2;
  ctx.save();
  ctx.translate(cx + S.panX, cy + S.panY);
  ctx.scale(S.zoom, S.zoom);
  ctx.translate(-cx, -cy);
  const view = videoView();
  try { ctx.drawImage(S.video, view.dx, view.dy, view.dw, view.dh); } catch (_) { /* frame not ready */ }
  // subtle dim so overlays read clearly
  ctx.fillStyle = 'rgba(4,8,14,0.14)';
  ctx.fillRect(view.dx, view.dy, view.dw, view.dh);

  // detected faces (cyan for unselected, yellow for selected)
  if (!S.tracking && S.faces.length) {
    for (let i = 0; i < S.faces.length; i++) {
      const f = S.faces[i];
      const sel = i === S.selected;
      drawRotatedBox(ctx, f, 0, sel ? { color: '#fbbf24', fill: 'rgba(251,191,36,0.10)' } : { color: '#22d3ee', fill: 'rgba(34,211,238,0.05)', lineWidth: 2 });
      if (!sel) {
        const p = normToCanvas(f.x, f.y);
        drawLabel(ctx, f.name || `Person ${i + 1}`, p.x, p.y, '#67e8f9');
      }
    }
  }

  // manual drag preview
  if (!S.tracking && S.dragBox) {
    const cs = getComputedStyle(document.documentElement);
    const acc = cs.getPropertyValue('--accent').trim() || '#ff5434';
    drawRotatedBox(ctx, S.dragBox, 0, { color: acc, fill: `rgba(${cs.getPropertyValue('--accent-rgb').trim() || '255, 84, 52'}, 0.1)`, dash: [8, 6] });
  }

  // live tracking box + point
  if (S.tracking && S.liveBox) {
    drawRotatedBox(ctx, S.liveBox, S.liveRot || 0, { color: '#fbbf24', fill: 'rgba(251,191,36,0.08)' });
    const p = normToCanvas(S.liveBox.x, S.liveBox.y);
    drawLabel(ctx, 'Tracking…', p.x, p.y, '#fde68a');
    if (S.livePoint) drawCross(ctx, S.livePoint, '#facc15', 'Track point');
  } else if (!S.tracking && S.box) {
    if (S.selected < 0) drawRotatedBox(ctx, S.box, 0, { color: '#fbbf24', fill: 'rgba(251,191,36,0.08)' });
    if (S.selected >= 0) {
      const f = S.faces[S.selected];
      if (f) {
        const p = normToCanvas(f.x, f.y);
        drawLabel(ctx, `${f.name} · ${Math.round((f.score || 0) * 100)}%`, p.x, p.y, '#fde68a');
      }
    }
    if (S.point) drawCross(ctx, S.point, '#facc15', S.selected >= 0 ? `${FEATURE_SHORT[S.feature]} point` : 'Nose point');
  }
  // ruler frame
  ctx.strokeStyle = `rgba(${getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '255, 84, 52'}, 0.25)`;
  ctx.lineWidth = 2;
  ctx.strokeRect(view.dx, view.dy, view.dw, view.dh);
  ctx.restore();
}

function renderThumbs() {
  if (!S || !S.el || !S.el.thumbs) return;
  const host = S.el.thumbs;
  host.innerHTML = '';
  if (!S.faces.length) {
    const empty = document.createElement('div');
    empty.className = 'fs-thumbs-empty';
    empty.innerHTML = `${icon('sparkle')}<span>${S.detectError ? 'AI detection unavailable — use Draw Box + Set Nose Point.' : 'No faces detected yet. Click Detect Faces or draw a box manually.'}</span>`;
    host.appendChild(empty);
    return;
  }
  S.faces.forEach((f, i) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `fs-thumb${i === S.selected ? ' active' : ''}`;
    card.title = `Select ${f.name} (${Math.round((f.score || 0) * 100)}% confidence)`;
    const cvs = document.createElement('canvas');
    cvs.width = 116; cvs.height = 84;
    const g = cvs.getContext('2d');
    try {
      if (S.video && S.video.readyState >= 2) {
        const vw = S.video.videoWidth, vh = S.video.videoHeight;
        const pad = 0.03;
        const sx = clamp((f.x - pad), 0, 1) * vw, sy = clamp((f.y - pad), 0, 1) * vh;
        const sw = clamp(f.w + pad * 2, 0.02, 1) * vw, sh = clamp(f.h + pad * 2, 0.02, 1) * vh;
        g.drawImage(S.video, sx, sy, Math.min(sw, vw - sx), Math.min(sh, vh - sy), 0, 0, cvs.width, cvs.height);
      }
    } catch (_) { /* ignore */ }
    const name = document.createElement('span');
    name.textContent = f.name || `Person ${i + 1}`;
    card.appendChild(cvs);
    card.appendChild(name);
    card.addEventListener('click', () => selectFace(i));
    host.appendChild(card);
  });
}

/* ---------------- Selection & manual tools ---------------- */

function pushUndo() {
  if (!S) return;
  S.undo.push({ box: S.box ? { ...S.box } : null, point: S.point ? { ...S.point } : null, selected: S.selected, manual: S.manual });
  if (S.undo.length > 40) S.undo.shift();
}

function selectFace(i) {
  if (!S || S.tracking) return;
  const f = S.faces[i];
  if (!f) return;
  pushUndo();
  S.selected = i;
  S.manual = false;
  S.box = { x: f.x, y: f.y, w: f.w, h: f.h };
  S.point = featurePoint(f, S.feature);
  S.tool = 'select';
  setHint('');
  setStatus(`Selected ${f.name} — ${Math.round((f.score || 0) * 100)}% confidence. Pick the axes (and Rotation / Scale if wanted), then Start Tracking.`);
  drawStudio();
  renderThumbs();
  updateHeader();
}

function refreshSelectedFeature() {
  if (!S) return;
  if (S.selected >= 0 && S.faces[S.selected]) {
    S.point = featurePoint(S.faces[S.selected], S.feature);
  }
}

function undoLast() {
  if (!S || S.tracking) return;
  const prev = S.undo.pop();
  if (!prev) return;
  S.box = prev.box; S.point = prev.point; S.selected = prev.selected; S.manual = prev.manual;
  S.tool = 'select';
  setHint('');
  drawStudio(); renderThumbs(); updateHeader();
}

function setTool(tool) {
  if (!S || S.tracking) return;
  S.tool = tool;
  S.panMode = false;
  if (tool === 'box') setHint('Draw Box: drag a rectangle around the head in the frame.');
  else if (tool === 'nose') setHint('Set Nose Point: click the nose (or track feature) inside the box.');
  else setHint('');
  updateHeader();
}

async function detectFaces(showToast = false) {
  if (!S || S.tracking) return;
  S.detectError = '';
  setStatus('Detecting faces with the local AI model…');
  try {
    await seekVideo(S.video, S.videoTime());
    let faces = await detectFacesInVideo(S.video);
    if (!faces.length) {
      // Second chance at a lower confidence for dim, small or partly hidden faces.
      faces = await detectFacesInVideo(S.video, 0.4, { thorough: true });
    }
    if (!S) return;
    S.faces = faces;
    if (S.selected >= 0 && !S.faces[S.selected]) { S.selected = -1; }
    setStatus(faces.length
      ? `Detected ${faces.length} face${faces.length > 1 ? 's' : ''}. Click a face box or thumbnail to select it, or use Draw Box for a manual track.`
      : 'No faces detected in this frame. Use Draw Box + Set Nose Point for a manual track, or move the start frame.');
    if (showToast) toast(faces.length ? `${faces.length} face${faces.length > 1 ? 's' : ''} detected` : 'No faces detected', faces.length ? 'success' : 'info', 2000);
  } catch (err) {
    S.detectError = String(err && err.message ? err.message : err);
    S.faces = [];
    setStatus(`AI detection could not run (${S.detectError}). Manual tracking still works: Draw Box, then Set Nose Point.`);
  }
  if (!S) return;
  drawStudio();
  renderThumbs();
  updateHeader();
}

/* ---------------- Tracking ---------------- */

async function runTracking(token) {
  const c = clip();
  if (!c || !S) return;
  const asset = getAsset(c.assetId);
  if (!asset) { toast('Clip media missing.', 'error'); if (S) { S.tracking = false; S.stopRequested = false; } return; }
  const fps = Math.max(1, state.project.fps || 30);
  const startLocal = clamp(S.localStart, 0, Math.max(0, c.duration - 1 / fps));
  const box0 = { ...S.box };
  const p0n = { ...S.point };
  const axes = { x: S.axesMode === 'both' || S.axesMode === 'x', y: S.axesMode === 'both' || S.axesMode === 'y' };
  const wantRot = !!S.rotation, wantScale = !!S.scale;
  const autoFace = S.selected >= 0 && S.faces[S.selected];
  const initFace = autoFace ? { ...S.faces[S.selected], landmarks: (S.faces[S.selected].landmarks || []).map((p) => ({ ...p })) } : null;
  const eye0 = initFace ? eyeAngleAndSpan(initFace) : null;

  const SW = QUALITY_W[S.quality] || QUALITY_W.balanced;
  const SH = Math.max(16, Math.round(SW * ((asset.height || state.project.height || 1080) / Math.max(1, asset.width || state.project.width || 1920))));
  const gcv = document.createElement('canvas');
  gcv.width = SW; gcv.height = SH;
  const gctx = gcv.getContext('2d', { willReadFrequently: true });
  const grabGray = async (targetTime) => {
    await seekVideo(S.video, targetTime);
    gctx.drawImage(S.video, 0, 0, SW, SH);
    return toGray(gctx.getImageData(0, 0, SW, SH));
  };

  beginGesture('AI Face Track');
  const baseX = Number(evalPath(c, 'props.x', startLocal, PROP_DEFS.x.def)) || 0;
  const baseY = Number(evalPath(c, 'props.y', startLocal, PROP_DEFS.y.def)) || 0;
  const baseRot = Number(evalPath(c, 'props.rotation', startLocal, PROP_DEFS.rotation.def)) || 0;
  const baseScale = Number(evalPath(c, 'props.scale', startLocal, PROP_DEFS.scale.def)) || 100;
  const written = [];
  if (axes.x) written.push('props.x');
  if (axes.y) written.push('props.y');
  if (wantRot) written.push('props.rotation');
  if (wantScale) written.push('props.scale');
  for (const path of written) c.keyframes[path] = (c.keyframes[path] || []).filter((k) => k.t < startLocal - 0.02);
  if (axes.x) putKey(c, 'props.x', startLocal, baseX);
  if (axes.y) putKey(c, 'props.y', startLocal, baseY);
  if (wantRot) putKey(c, 'props.rotation', startLocal, baseRot);
  if (wantScale) putKey(c, 'props.scale', startLocal, baseScale);

  const frame0 = Math.round(startLocal * fps);
  const totalFrames = Math.max(0, Math.floor((c.duration - 1e-4) * fps) - frame0);
  S.progress = 0;
  let doneFrames = 0;
  let curX = p0n.x * SW, curY = p0n.y * SH;
  let livePoint = { ...p0n };
  let smPoint = { x: p0n.x, y: p0n.y };
  let liveBox = { ...box0 };
  let liveRot = 0; // face rotation relative to start (degrees)
  let scaleFactor = 1;
  let rotDelta = 0;
  // Display/written estimates are smoothed so discrete step refinements do not
  // jitter the exported keyframes.
  let smoothScale = 1, smoothRot = 0;
  let prevFaceBox = initFace ? { x: initFace.x, y: initFace.y, w: initFace.w, h: initFace.h } : null;
  let first = null;
  try {
    first = await grabGray(sourceTimeForClip(c, startLocal));
    if ((!S || token !== S.token)) { endGesture(); return; }
    const r = Math.max(5, Math.round(Math.min(SW, SH) * 0.065));
    const searchR = Math.max(8, Math.round(Math.min(SW, SH) * 0.16));
    let template = extractPatch(first, SW, SH, curX, curY, r);
    // Rotation/scale refinement uses a wider canonical patch than translation
    // matching so slow size/angle changes move enough edge pixels to measure.
    const warpR = Math.max(r, Math.round(Math.min(SW, SH) * 0.16));
    let warpTemplate = (wantRot || wantScale) && !autoFace ? samplePatch(first, SW, SH, curX, curY, warpR, 0, 1) : null;

    const meta = {
      mode: autoFace ? 'ai' : 'manual', version: 2, box: { ...box0 }, nose: { ...p0n }, startNose: { ...p0n },
      axes, axesMode: S.axesMode, rotation: wantRot, scale: wantScale, feature: S.feature, quality: S.quality,
      frames: 1, progress: 0,
    };
    setFaceTrackData(c.id, meta);
    S.liveBox = { ...liveBox };
    S.livePoint = { ...livePoint };
    S.liveRot = 0;
    setStatus(`Tracking frame 1 / ${totalFrames + 1}…`);
    drawStudio();

    for (let df = 1; df <= totalFrames; df++) {
      if ((!S || token !== S.token) || S.stopRequested) break;
      const local = (frame0 + df) / fps;
      if (local >= c.duration - 1e-4) break;
      const targetTime = sourceTimeForClip(c, local);
      const gray = await grabGray(targetTime);
      if ((!S || token !== S.token)) { endGesture(); return; }
      if (S.stopRequested) break;

      let found = false;
      let matchScore = 0;
      if (autoFace) {
        // AI re-detection: follow the same person by nearest box overlap/centre.
        try {
          // High-resolution re-detection inside a padded crop around the previous
          // face box; falls back to a full-frame pass if the crop misses.
          const faces = await detectFacesInVideo(S.video, 0.5, { thorough: false, focus: prevFaceBox });
          let best = null, bestCost = Infinity;
          const padX = prevFaceBox.w * 0.85, padY = prevFaceBox.h * 0.85;
          for (const f of faces) {
            const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
            const px = prevFaceBox.x + prevFaceBox.w / 2, py = prevFaceBox.y + prevFaceBox.h / 2;
            const cost = Math.hypot(cx - px, cy - py) + (1 - iou(f, prevFaceBox)) * 0.3;
            const near = Math.abs(cx - px) < Math.max(0.1, padX) * 1.6 && Math.abs(cy - py) < Math.max(0.1, padY) * 1.6;
            if (near && cost < bestCost) { best = f; bestCost = cost; }
          }
          if (best) {
            prevFaceBox = { x: best.x, y: best.y, w: best.w, h: best.h };
            livePoint = featurePoint(best, S.feature);
            liveBox = { ...prevFaceBox };
            matchScore = best.score;
            found = true;
            const eye = eyeAngleAndSpan(best);
            if (eye && eye0 && eye0.span > 1e-4) {
              const rawRot = eye.angle - eye0.angle;
              const rawScale = eye.span / eye0.span;
              rotDelta = rotDelta * 0.35 + rawRot * 0.65;
              scaleFactor = clamp(scaleFactor * 0.35 + rawScale * 0.65, 0.35, 3);
            } else {
              rotDelta = 0; scaleFactor = 1;
            }
            // Keep the NCC template fresh so a lost detection can fall back smoothly.
            curX = clamp(livePoint.x * SW, 0, SW - 1);
            curY = clamp(livePoint.y * SH, 0, SH - 1);
            template = extractPatch(gray, SW, SH, curX, curY, r);
          }
        } catch (_) { /* fall back to template matching below */ }
      }
      if (!found) {
        // Manual / fallback: follow the nose patch with normalised cross-correlation.
        const res = findPoint(template, gray, SW, SH, curX, curY, r, searchR);
        curX = res.x; curY = res.y; matchScore = Math.max(0, res.score);
        if (autoFace) {
          // Face detector dropped this frame: move the last box with the tracked point.
          const pn = { x: curX / SW, y: curY / SH };
          const dxm = pn.x - livePoint.x, dym = pn.y - livePoint.y;
          liveBox = { x: clamp(liveBox.x + dxm, -0.1, 1), y: clamp(liveBox.y + dym, -0.1, 1), w: liveBox.w, h: liveBox.h };
          livePoint = pn;
        } else {
          livePoint = { x: curX / SW, y: curY / SH };
          if ((wantRot || wantScale) && res.score > 0.25) {
            // Refine total rotation/scale against a fixed canonical template.
            // The template is NOT refreshed after each accepted step: if it
            // followed the current warp, slow scale/rotation drift would be
            // baked into the template and never accumulate into a measurable
            // correlation gain. It is re-anchored in canonical space only when
            // the match degrades (pose/appearance change).
            if (!warpTemplate) warpTemplate = samplePatch(first, SW, SH, curX, curY, warpR, 0, 1);
            let basePatch = samplePatch(gray, SW, SH, curX, curY, warpR, rotDelta, scaleFactor);
            let baseCorr = dotUnit(basePatch, warpTemplate);
            if (baseCorr < 0.25) {
              warpTemplate = basePatch;
              baseCorr = 1;
            }
            const sCands = wantScale ? [scaleFactor / 1.05, scaleFactor, scaleFactor * 1.05] : [scaleFactor];
            // Stage 1: best scale step at the current rotation.
            let bestNoRotS = scaleFactor, bestNoRotCorr = baseCorr;
            for (const sc of sCands) {
              if (Math.abs(sc - scaleFactor) < 1e-9) continue;
              const corr = dotUnit(samplePatch(gray, SW, SH, curX, curY, warpR, rotDelta, sc), warpTemplate);
              if (corr > bestNoRotCorr) { bestNoRotCorr = corr; bestNoRotS = sc; }
            }
            // Stage 2: rotation is only accepted when it adds a clear gain on
            // top of the best rotation-free match (separate dead-zone keeps a
            // non-rotating target at 0 degrees).
            let bestS = bestNoRotS, bestA = rotDelta, bestCorr = bestNoRotCorr;
            if (wantRot) {
              for (const sc of sCands) {
                for (const da of [rotDelta - 4, rotDelta + 4]) {
                  const corr = dotUnit(samplePatch(gray, SW, SH, curX, curY, warpR, da, sc), warpTemplate);
                  if (corr > bestCorr) { bestCorr = corr; bestS = sc; bestA = da; }
                }
              }
            }
            if (bestCorr > 0.35) {
              if (bestCorr > bestNoRotCorr + 0.02) {
                scaleFactor = clamp(bestS, 0.4, 2.8);
                rotDelta = clamp(bestA, -75, 75);
              } else if (bestNoRotS !== scaleFactor && bestNoRotCorr > baseCorr + 0.006) {
                scaleFactor = clamp(bestNoRotS, 0.4, 2.8);
              }
            }
          } else if (res.score > 0.45) {
            template = extractPatch(gray, SW, SH, curX, curY, r);
          }
          const bcx = box0.x + box0.w / 2 + (livePoint.x - p0n.x);
          const bcy = box0.y + box0.h / 2 + (livePoint.y - p0n.y);
          const bw = box0.w * scaleFactor, bh = box0.h * scaleFactor;
          liveBox = { x: bcx - bw / 2, y: bcy - bh / 2, w: bw, h: bh };
        }
        // Smooth rotation/scale for manual estimates.
        liveRot = rotDelta;
      } else {
        liveRot = rotDelta;
      }

      smoothScale += (scaleFactor - smoothScale) * 0.25;
      smoothRot += (rotDelta - smoothRot) * 0.25;
      liveRot = smoothRot;
      // Adaptive low-pass on the tracked point: steady against detector and
      // matcher jitter while the subject barely moves, quickly responsive when
      // it moves fast across the frame (the alpha rises with the step size).
      {
        const ex = livePoint.x - smPoint.x, ey = livePoint.y - smPoint.y;
        const err = Math.hypot(ex, ey);
        const aMin = autoFace ? 0.4 : 0.5;
        const a = clamp(aMin + err * 14, aMin, 0.92);
        smPoint.x = clamp(smPoint.x + ex * a, 0, 1);
        smPoint.y = clamp(smPoint.y + ey * a, 0, 1);
        livePoint = { x: smPoint.x, y: smPoint.y };
      }
      const dxN = livePoint.x - p0n.x;
      const dyN = livePoint.y - p0n.y;
      if (axes.x) putKey(c, 'props.x', local, baseX - dxN * 100);
      if (axes.y) putKey(c, 'props.y', local, baseY - dyN * 100);
      if (wantRot) putKey(c, 'props.rotation', local, baseRot - smoothRot);
      if (wantScale) putKey(c, 'props.scale', local, clamp(baseScale / smoothScale, 5, 1000));

      doneFrames += 1;
      S.liveBox = { ...liveBox };
      S.livePoint = { ...livePoint };
      S.liveRot = liveRot;
      S.progress = doneFrames / Math.max(1, totalFrames);
      setFaceTrackData(c.id, {
        ...meta, box: { ...box0 }, nose: { ...p0n }, axes, axesMode: S.axesMode, rotation: wantRot, scale: wantScale,
        frames: doneFrames + 1, progress: S.progress, lastBox: { ...liveBox }, lastPoint: { ...livePoint },
        rotDelta: smoothRot, scaleFactor: smoothScale,
      });
      setStatus(`Tracking frame ${frame0 + df + 1} / ${frame0 + totalFrames + 1} · match ${Math.round(clamp(matchScore, 0, 1) * 100)}%${autoFace ? ' · AI face' : ''} · press Stop to finish early`);
      drawStudio();
      updateHeader();
      if (df % 3 === 0) afterMutate('gesture', { live: true, faceTrack: true });
      await new Promise((res) => setTimeout(res, 0));
    }
    if ((!S || token !== S.token)) { endGesture(); return; }
    for (const path of written) if (c.keyframes[path]) c.keyframes[path].sort((a, b) => a.t - b.t);
    const stopped = S.stopRequested;
    const trackedEnd = (frame0 + doneFrames) / fps;
    const parts = [];
    if (axes.x && axes.y) parts.push('X + Y'); else if (axes.x) parts.push('X'); else if (axes.y) parts.push('Y');
    if (wantRot) parts.push('Rotation');
    if (wantScale) parts.push('Scale');
    const summary = `Face track: ${autoFace ? 'AI' : 'Manual'} · ${doneFrames + 1} frame${doneFrames === 0 ? '' : 's'} · ${parts.join(' + ')} · ${stopped ? 'stopped' : 'tracked'} to ${trackedEnd.toFixed(2)}s`;
    const doneMeta = {
      mode: autoFace ? 'ai' : 'manual', version: 2, box: { ...box0 }, nose: { ...livePoint }, startNose: { ...p0n },
      lastBox: { ...liveBox }, lastPoint: { ...livePoint }, axes, axesMode: S.axesMode, rotation: wantRot, scale: wantScale,
      feature: S.feature, quality: S.quality, rotDelta: smoothRot, scaleFactor: smoothScale, frames: doneFrames + 1, progress: 1, stopped,
      trackedFrom: startLocal, trackedTo: trackedEnd, paths: written, summary,
    };
    setFaceTrackData(c.id, doneMeta);
    endGesture();
    afterMutate('edit', { label: 'AI Face Track', faceTrackDone: true });
    S.tracking = false;
    S.stopRequested = false;
    S.box = { ...box0 };
    S.point = { ...p0n };
    S.liveBox = null; S.livePoint = null;
    S.progress = 1;
    setStatus(summary);
    toast(summary, 'success', 3200);
    try { await seekVideo(S.video, S.videoTime()); } catch (_) { /* ignore */ }
    if (S) { drawStudio(); updateHeader(); renderThumbs(); S.el.trackBtn.disabled = false; }
  } catch (err) {
    if (S && token === S.token) {
      endGesture();
      afterMutate('edit', { label: 'AI Face Track' });
      S.tracking = false;
      S.stopRequested = false;
      setStatus(`Tracking failed: ${err && err.message ? err.message : err}`);
      toast(`Face tracking failed: ${err && err.message ? err.message : err}`, 'error', 3500);
      drawStudio(); updateHeader();
    }
  }
}

function startTracking() {
  if (!S || S.tracking) return;
  const c = clip();
  if (!c) return;
  if (!S.box || !S.point) { toast('Select a detected face, or draw a box and set the nose point first.', 'info', 2400); return; }
  if (!S.axesMode) { toast('Choose X, Y or X + Y tracking.', 'info'); return; }
  if (state.playhead < c.start || state.playhead > c.start + c.duration - 0.02) seekTo(c.start);
  S.stopRequested = false;
  S.token += 1;
  const token = S.token;
  S.tracking = true;
  S.progress = 0;
  S.liveBox = { ...S.box };
  S.livePoint = { ...S.point };
  S.liveRot = 0;
  setHint('');
  setStatus('Starting tracker…');
  updateHeader();
  runTracking(token);
}

function stopTracking() {
  if (!S || !S.tracking) return;
  S.stopRequested = true;
  setStatus('Stopping after this frame…');
}

function clearTrack() {
  if (!S || S.tracking) return;
  const c = clip();
  if (!c) return;
  if (!c.faceTrack && !['props.x', 'props.y', 'props.rotation', 'props.scale'].some((p) => (c.keyframes[p] || []).length)) {
    toast('This clip has no face track to clear.', 'info', 1800);
    return;
  }
  const ok = window.confirm('Clear the face track and remove its X, Y, Rotation and Scale keyframes from this clip?');
  if (!ok) return;
  commit('Clear face track', () => {
    c.faceTrack = null;
    for (const p of ['props.x', 'props.y', 'props.rotation', 'props.scale']) delete c.keyframes[p];
  });
  S.selected = -1; S.box = null; S.point = null; S.manual = true; S.tool = 'box';
  S.liveBox = null; S.livePoint = null;
  setStatus('Face track cleared. Detect faces or draw a new box to track again.');
  setHint('');
  drawStudio(); renderThumbs(); updateHeader();
}

/* ---------------- Modal ---------------- */

export function openFaceStudio(clipId = state.selectedClipId) {
  const c = getClip(clipId);
  if (!c) { toast('Select a video clip first.', 'info'); return false; }
  if (c.kind !== 'video' || !c.assetId) { toast('AI Face Tracker works on video clips.', 'info'); return false; }
  const asset = getAsset(c.assetId);
  if (!asset) { toast('The clip media is missing.', 'error'); return false; }
  if (S && S.tracking) return false;

  const wrap = document.createElement('div');
  wrap.className = 'fs-studio';
  wrap.innerHTML = `
    <div class="fs-top">
      <div class="fs-card"><span class="fs-card-label">SOURCE</span><span class="fs-card-val" id="fs-source">${escapeHtml(c.name)}</span></div>
      <div class="fs-card"><span class="fs-card-label">TARGET</span><span class="fs-card-val" id="fs-target">Nose · X + Y</span></div>
    </div>
    <div class="fs-toolbar">
      <div class="fs-tools">
        <button type="button" class="btn btn-primary btn-sm" id="fs-detect">${icon('sparkle')}<span>Detect Faces</span></button>
        <button type="button" class="btn btn-ghost btn-sm" id="fs-tool-box" data-tool="box">${icon('plus')}<span>Draw Box</span></button>
        <button type="button" class="btn btn-ghost btn-sm" id="fs-tool-nose" data-tool="nose">${icon('marker')}<span>Set Nose Point</span></button>
        <button type="button" class="btn btn-ghost btn-sm" id="fs-undo">${icon('refresh')}<span>Undo</span></button>
        <button type="button" class="btn btn-ghost btn-sm" id="fs-fit">Fit</button>
        <button type="button" class="btn btn-ghost btn-sm" id="fs-pan">Pan</button>
      </div>
      <span class="fs-zoom" id="fs-zoom">100%</span>
    </div>
    <div class="fs-viewport" id="fs-viewport">
      <canvas id="fs-canvas" width="${CANVAS_W}" height="${CANVAS_H}" aria-label="Face tracker preview"></canvas>
      <div class="fs-hint hidden" id="fs-hint"></div>
      <div class="fs-model-note" id="fs-model-note">${icon('sparkle')}<span>YuNet face model runs locally — no footage leaves this computer.</span></div>
    </div>
    <div class="fs-status" id="fs-status">Loading face model…</div>
    <div class="fs-thumbs" id="fs-thumbs"></div>
    <div class="fs-options">
      <div class="fs-opt-group">
        <span class="fs-opt-label">Axes</span>
        <div class="fs-seg" id="fs-axes">
          <button type="button" data-axes="both" class="active">X + Y</button>
          <button type="button" data-axes="x">X Axis</button>
          <button type="button" data-axes="y">Y Axis</button>
        </div>
      </div>
      <div class="fs-opt-group">
        <span class="fs-opt-label">Also track</span>
        <label class="fs-check"><input type="checkbox" id="fs-rot"><span>Rotation</span></label>
        <label class="fs-check"><input type="checkbox" id="fs-scale"><span>Scale</span></label>
      </div>
      <div class="fs-opt-group">
        <span class="fs-opt-label">Quality</span>
        <select id="fs-quality" class="ctl-select">
          <option value="fast">Fast</option>
          <option value="balanced" selected>Balanced</option>
          <option value="high">High</option>
        </select>
      </div>
      <div class="fs-opt-group">
        <span class="fs-opt-label">Tracked feature</span>
        <select id="fs-feature" class="ctl-select">
          <option value="nose" selected>Nose</option>
          <option value="eyes">Eyes midpoint</option>
          <option value="mouth">Mouth centre</option>
          <option value="centre">Face centre</option>
        </select>
      </div>
    </div>
    <div class="fs-scrub">
      <span class="fs-opt-label">Start frame</span>
      <input type="range" id="fs-scrub" class="ctl-slider" min="0" max="${Math.max(0.01, c.duration - 0.05).toFixed(2)}" step="0.01" value="0">
      <span class="fs-time" id="fs-time">0.00s</span>
    </div>
    <div class="fs-progress"><div class="fs-progress-bar" id="fs-progress-bar"></div></div>`;

  const foot = document.createElement('div');
  foot.className = 'modal-actions fs-foot';
  foot.innerHTML = `
    <button type="button" class="btn btn-primary" id="fs-track">${icon('sparkle')}<span>Start Tracking</span></button>
    <button type="button" class="btn btn-ghost hidden" id="fs-stop">Stop</button>
    <button type="button" class="btn btn-ghost" id="fs-clear">Clear Track</button>
    <span class="fs-foot-spacer"></span>
    <button type="button" class="btn btn-ghost" id="fs-done">Done</button>`;

  const maxLocal = Math.max(0, c.duration - 0.05);
  const existing = c.faceTrack && c.faceTrack.version === 2 ? c.faceTrack : null;
  const startLocal = clamp(existing && Number.isFinite(existing.trackedFrom) ? existing.trackedFrom : (state.playhead - c.start), 0, maxLocal);

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = `/api/media/file/${encodeURIComponent(asset.id)}`;
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none;';
  document.body.appendChild(video);

  S = {
    clipId: c.id, assetId: asset.id, video, el: {},
    faces: [], selected: -1,
    box: existing && existing.box ? { ...existing.box } : null,
    point: existing && existing.nose ? { ...existing.nose } : null,
    manual: !existing || existing.mode !== 'ai',
    axesMode: existing && existing.axesMode ? existing.axesMode : (existing && existing.axes ? (existing.axes.x && existing.axes.y ? 'both' : existing.axes.x ? 'x' : 'y') : 'both'),
    rotation: !!(existing && existing.rotation),
    scale: !!(existing && existing.scale),
    feature: existing && existing.feature ? existing.feature : 'nose',
    quality: existing && existing.quality ? existing.quality : 'balanced',
    zoom: 1, panX: 0, panY: 0, panMode: false, tool: 'select',
    undo: [], dragBox: null, drag: null,
    tracking: false, stopRequested: false, token: 0, progress: 0,
    liveBox: null, livePoint: null, liveRot: 0,
    localStart: startLocal, detectError: '',
    videoTime: () => {
      const cc = clip();
      return cc ? sourceTimeForClip(cc, S.localStart) : 0;
    },
  };
  S.el.canvas = wrap.querySelector('#fs-canvas');
  S.el.target = wrap.querySelector('#fs-target');
  S.el.zoom = wrap.querySelector('#fs-zoom');
  S.el.hint = wrap.querySelector('#fs-hint');
  S.el.status = wrap.querySelector('#fs-status');
  S.el.thumbs = wrap.querySelector('#fs-thumbs');
  S.el.progress = wrap.querySelector('#fs-progress-bar');
  S.el.time = wrap.querySelector('#fs-time');
  S.el.scrub = wrap.querySelector('#fs-scrub');
  S.el.trackBtn = foot.querySelector('#fs-track');
  S.el.stopBtn = foot.querySelector('#fs-stop');
  S.el.undoBtn = wrap.querySelector('#fs-undo');
  S.el.panBtn = wrap.querySelector('#fs-pan');
  S.el.rotEl = wrap.querySelector('#fs-rot');
  S.el.scaleEl = wrap.querySelector('#fs-scale');
  S.el.axesBtns = Array.from(wrap.querySelectorAll('#fs-axes button'));
  S.el.toolBtns = Array.from(wrap.querySelectorAll('[data-tool]'));
  S.el.scrub.max = String(Math.max(0.01, maxLocal).toFixed(2));
  S.el.scrub.value = String(startLocal.toFixed(2));
  S.el.undoBtn.disabled = true;
  S.el.trackBtn.disabled = true;

  // ---- events ----
  const onVideoReady = async () => {
    if (!S) return;
    try { await seekVideo(video, S.videoTime()); } catch (_) { /* ignore */ }
    if (!S) return;
    drawStudio();
    renderThumbs();
    updateHeader();
    detectFaces(false);
  };
  if (video.readyState >= 2) onVideoReady(); else video.addEventListener('loadeddata', onVideoReady, { once: true });

  wrap.querySelector('#fs-detect').addEventListener('click', () => detectFaces(true));
  wrap.querySelector('#fs-tool-box').addEventListener('click', () => setTool(S.tool === 'box' ? 'select' : 'box'));
  wrap.querySelector('#fs-tool-nose').addEventListener('click', () => {
    if (!S.box) { toast('Draw a face box first (or select a detected face).', 'info', 2000); return; }
    setTool('nose');
  });
  wrap.querySelector('#fs-undo').addEventListener('click', undoLast);
  wrap.querySelector('#fs-fit').addEventListener('click', () => { S.zoom = 1; S.panX = 0; S.panY = 0; updateHeader(); drawStudio(); });
  wrap.querySelector('#fs-pan').addEventListener('click', () => {
    if (S.tracking) return;
    S.panMode = !S.panMode;
    if (S.panMode) { S.tool = 'select'; setHint('Pan: drag the frame to move around when zoomed in.'); }
    else setHint(S.tool === 'box' ? 'Draw Box: drag a rectangle around the head in the frame.' : S.tool === 'nose' ? 'Set Nose Point: click the nose inside the box.' : '');
    updateHeader();
  });
  wrap.querySelector('#fs-axes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-axes]');
    if (!b || S.tracking) return;
    S.axesMode = b.dataset.axes;
    updateHeader();
  });
  S.el.rotEl.addEventListener('change', () => { S.rotation = S.el.rotEl.checked; updateHeader(); });
  S.el.scaleEl.addEventListener('change', () => { S.scale = S.el.scaleEl.checked; updateHeader(); });
  wrap.querySelector('#fs-quality').addEventListener('change', (e) => { S.quality = e.target.value; });
  wrap.querySelector('#fs-feature').addEventListener('change', (e) => {
    S.feature = e.target.value;
    refreshSelectedFeature();
    updateHeader();
    drawStudio();
  });
  S.el.scrub.addEventListener('input', async () => {
    if (S.tracking) return;
    S.localStart = clamp(Number(S.el.scrub.value) || 0, 0, maxLocal);
    updateHeader();
    try { await seekVideo(video, S.videoTime()); } catch (_) { /* ignore */ }
    if (!S) return;
    drawStudio();
    setStatus('Frame moved. Click Detect Faces to find faces at this time, or use Draw Box.');
  });
  S.el.canvas.addEventListener('wheel', (e) => {
    if (S.tracking) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    S.zoom = clamp(S.zoom * factor, 0.75, 4);
    updateHeader();
    drawStudio();
  }, { passive: false });
  S.el.canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || S.tracking) return;
    e.preventDefault();
    S.el.canvas.setPointerCapture(e.pointerId);
    const pt = canvasToNorm(e);
    if (S.panMode) {
      S.drag = { type: 'pan', x: e.clientX, y: e.clientY, panX: S.panX, panY: S.panY };
      return;
    }
    if (S.tool === 'box') {
      pushUndo();
      S.drag = { type: 'box', sx: pt.x, sy: pt.y };
      S.dragBox = { x: pt.x, y: pt.y, w: 0, h: 0 };
      S.selected = -1;
      drawStudio();
      return;
    }
    if (S.tool === 'nose') {
      if (S.box) {
        const pad = 0.08;
        if (pt.x < S.box.x - pad || pt.x > S.box.x + S.box.w + pad || pt.y < S.box.y - pad || pt.y > S.box.y + S.box.h + pad) {
          toast('Click the nose/track point inside the face box.', 'info', 1800);
          return;
        }
      }
      pushUndo();
      S.point = pt;
      S.manual = true;
      S.tool = 'select';
      setHint('');
      setStatus('Track point set. Choose X / Y / X+Y (and Rotation / Scale), then Start Tracking.');
      drawStudio(); updateHeader();
      return;
    }
    // select tool: click inside a detected face box to choose it
    for (let i = 0; i < S.faces.length; i++) {
      const f = S.faces[i];
      const cx = (pt.x - f.x) / f.w, cy = (pt.y - f.y) / f.h;
      if (cx >= 0 && cx <= 1 && cy >= 0 && cy <= 1) { selectFace(i); return; }
    }
  });
  S.el.canvas.addEventListener('pointermove', (e) => {
    if (!S || !S.drag || S.tracking) return;
    if (S.drag.type === 'pan') {
      S.panX = S.drag.panX + (e.clientX - S.drag.x);
      S.panY = S.drag.panY + (e.clientY - S.drag.y);
      drawStudio();
    } else if (S.drag.type === 'box') {
      const pt = canvasToNorm(e);
      S.dragBox = {
        x: Math.min(S.drag.sx, pt.x), y: Math.min(S.drag.sy, pt.y),
        w: Math.abs(pt.x - S.drag.sx), h: Math.abs(pt.y - S.drag.sy),
      };
      drawStudio();
    }
  });
  const endDrag = (e) => {
    if (!S || !S.drag) return;
    if (S.drag.type === 'box') {
      const d = S.dragBox;
      S.drag = null;
      if (d && d.w >= 0.04 && d.h >= 0.04) {
        S.box = { ...d };
        S.manual = true;
        S.selected = -1;
        S.dragBox = null;
        S.tool = 'nose';
        setHint('Box set. Now click the nose (or track point) inside the box.');
        setStatus('Face box drawn. Click the nose inside the box to set the tracking point.');
        updateHeader();
      } else {
        S.dragBox = null;
        S.tool = 'select';
        setHint('');
      }
      drawStudio();
    } else {
      S.drag = null;
    }
  };
  S.el.canvas.addEventListener('pointerup', endDrag);
  S.el.canvas.addEventListener('pointercancel', endDrag);

  foot.querySelector('#fs-track').addEventListener('click', startTracking);
  foot.querySelector('#fs-stop').addEventListener('click', stopTracking);
  foot.querySelector('#fs-clear').addEventListener('click', clearTrack);
  foot.querySelector('#fs-done').addEventListener('click', () => closeModal());

  S.el.trackBtn = foot.querySelector('#fs-track');
  updateHeader();
  renderThumbs();

  openModal({
    title: 'AI Face Tracker', iconName: 'sparkle',
    subtitle: 'Detect faces automatically, or draw a box + nose point like After Effects',
    width: 880, className: 'fs-modal', content: wrap, footer: foot,
    onClose: () => {
      const cur = S;
      if (!cur) return;
      cur.stopRequested = true;
      cur.token += 1;
      cur.tracking = false;
      try { cur.video.pause(); cur.video.removeAttribute('src'); cur.video.load(); cur.video.remove(); } catch (_) { /* ignore */ }
      setTimeout(() => { if (S === cur) S = null; }, 120);
    },
  });
  // Make sure the legacy inline overlay is not shown.
  return true;
}
