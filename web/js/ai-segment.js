// Local AI background segmentation. Runs the U²-Netp ONNX model on-device
// through ONNX Runtime Web (WebAssembly). Nothing leaves the computer.
// The model and runtime are bundled in /static/vendor.

const SIZE = 320;
const MODEL_URL = '/static/vendor/u2netp.onnx';
const WASM_PATH = '/static/vendor/';
const MAX_CACHE = 96;
const pendingKeys = new Set();
const queue = [];
const cache = new Map(); // key -> Float32Array(320*320)
const lastByContext = new Map(); // context -> last computed matte (held while the next time step computes)
const matteWaiters = new Map(); // cache key -> [resolve...] awaiting the next computed matte
let session = null;
let sessionPromise = null;
let processing = false;
let listener = null;
let status = 'idle'; // idle | loading | ready | error
let lastError = '';

export function setAiMatteListener(fn) {
  listener = typeof fn === 'function' ? fn : null;
}

export function aiModelStatus() {
  return { status, error: lastError, ready: !!session, cached: cache.size };
}

function ensureSession() {
  if (session) return Promise.resolve(session);
  if (sessionPromise) return sessionPromise;
  status = 'loading';
  sessionPromise = (async () => {
    if (typeof window.ort === 'undefined' && typeof globalThis.ort === 'undefined') {
      throw new Error('AI runtime not loaded');
    }
    const ort = window.ort || globalThis.ort;
    ort.env.wasm.wasmPaths = WASM_PATH;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    const resp = await fetch(MODEL_URL);
    if (!resp.ok) throw new Error(`AI model unavailable (${resp.status})`);
    const buf = await resp.arrayBuffer();
    const sess = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    session = sess;
    status = 'ready';
    return sess;
  })().catch((err) => {
    status = 'error';
    lastError = String(err && err.message ? err.message : err);
    sessionPromise = null;
    throw err;
  });
  return sessionPromise;
}

function snapshotBuffer(buf) {
  const c = document.createElement('canvas');
  c.width = buf.width; c.height = buf.height;
  c.getContext('2d').drawImage(buf, 0, 0);
  return c;
}

function smoothMask(src) {
  // Small separable 3x3 box blur removes speckle without smearing the matte.
  const out = new Float32Array(src.length);
  const tmp = new Float32Array(src.length);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      const a = src[y * SIZE + Math.max(0, x - 1)];
      const b = src[i];
      const c = src[y * SIZE + Math.min(SIZE - 1, x + 1)];
      tmp[i] = (a + b * 2 + c) * 0.25;
    }
  }
  for (let y = 0; y < SIZE; y++) {
    const y0 = Math.max(0, y - 1) * SIZE, y1 = y * SIZE, y2 = Math.min(SIZE - 1, y + 1) * SIZE;
    for (let x = 0; x < SIZE; x++) {
      out[y1 + x] = (tmp[y0 + x] + tmp[y1 + x] * 2 + tmp[y2 + x]) * 0.25;
    }
  }
  return out;
}

async function runInference(snap) {
  const ort = window.ort || globalThis.ort;
  const sess = await ensureSession();
  // Draw the frame into the 320x320 model input (stretched; the matte is mapped back).
  const c = document.createElement('canvas');
  c.width = SIZE; c.height = SIZE;
  const cctx = c.getContext('2d', { willReadFrequently: true });
  cctx.drawImage(snap, 0, 0, SIZE, SIZE);
  const img = cctx.getImageData(0, 0, SIZE, SIZE).data;
  const plane = SIZE * SIZE;
  const input = new Float32Array(plane * 3);
  for (let i = 0, p = 0; i < img.length; i += 4, p++) {
    input[p] = (img[i] / 255 - 0.485) / 0.229;
    input[plane + p] = (img[i + 1] / 255 - 0.456) / 0.224;
    input[plane * 2 + p] = (img[i + 2] / 255 - 0.406) / 0.225;
  }
  const feeds = { [sess.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) };
  const out = await sess.run(feeds);
  const pred = out[sess.outputNames[0]].data;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < pred.length; i++) {
    const v = pred[i];
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  const span = Math.max(1e-6, mx - mn);
  const norm = new Float32Array(pred.length);
  for (let i = 0; i < pred.length; i++) {
    const v = (pred[i] - mn) / span;
    norm[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return smoothMask(norm);
}

function enqueue(job) {
  queue.push(job);
  if (queue.length > 8) {
    // Drop the oldest queued jobs if the editor is scrubbing quickly.
    const dropped = queue.splice(0, queue.length - 8);
    for (const j of dropped) { pendingKeys.delete(j.key); settleMatteWaiters(j.key); }
  }
  pump();
}

async function pump() {
  if (processing) return;
  processing = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      const mask = await runInference(job.snap);
      cache.set(job.key, mask);
      if (job.ctx) lastByContext.set(job.ctx, mask);
      while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      pendingKeys.delete(job.key);
      settleMatteWaiters(job.key);
      if (listener) { try { listener(job.key); } catch (_) { /* ignore */ } }
    } catch (err) {
      pendingKeys.delete(job.key);
      status = 'error';
      lastError = String(err && err.message ? err.message : err);
      settleMatteWaiters(job.key);
      if (listener) { try { listener(job.key, err); } catch (_) { /* ignore */ } }
    }
  }
  processing = false;
}

/**
 * Return the cached AI matte for this clip context/source time. On a cache miss
 * queue inference and hold the context's previous matte so playback does not
 * flash frames while the next time step computes. `contextId` must include the
 * asset and all source-mapping settings (in-point, speed, reverse, time remap).
 */
export function getAiMatte(buf, contextId, timeKey) {
  const key = `${contextId}|${timeKey}`;
  const hit = cache.get(key);
  if (hit) {
    lastByContext.set(contextId, hit);
    return hit;
  }
  if (!pendingKeys.has(key)) {
    pendingKeys.add(key);
    enqueue({ key, ctx: contextId, snap: snapshotBuffer(buf) });
  }
  return lastByContext.get(contextId) || null;
}

function settleMatteWaiters(key) {
  const list = matteWaiters.get(key);
  if (!list) return;
  matteWaiters.delete(key);
  for (const fn of list) { try { fn(); } catch (_) { /* ignore */ } }
}

/**
 * Resolve when the AI matte for this clip context and source time is cached.
 * Used by export prerendering so every exported frame includes the computed
 * background-removal matte instead of racing the async inference.
 */
export function waitForAiMatte(contextId, timeKey, timeoutMs = 12000) {
  const key = `${contextId}|${timeKey}`;
  if (cache.has(key)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer = 0;
    const done = () => {
      clearTimeout(timer);
      const list = matteWaiters.get(key);
      if (list) {
        const i = list.indexOf(done);
        if (i >= 0) list.splice(i, 1);
        if (!list.length) matteWaiters.delete(key);
      }
      resolve(cache.has(key));
    };
    timer = setTimeout(done, timeoutMs);
    const list = matteWaiters.get(key) || [];
    list.push(done);
    matteWaiters.set(key, list);
  });
}

/**
 * Run the local U²-Netp salient-subject model on a frame canvas right now and
 * return the subject centre (0..1 coordinates) plus matte strength. Used by
 * AI Auto Center to find the main subject instead of guessing from edges.
 * Returns null when the model is unavailable or the matte has no clear subject.
 */
export async function aiSubjectCentre(snap) {
  if (!snap || !(snap.width > 0) || !(snap.height > 0)) return null;
  let mask;
  try {
    mask = await runInference(snap);
  } catch (_) {
    return null;
  }
  let total = 0, sx = 0, sy = 0, peak = 0, strong = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const v = mask[y * SIZE + x];
      if (v > peak) peak = v;
      const w = v > 0.55 ? (v - 0.55) / 0.45 : 0;
      if (w > 0) {
        strong += 1;
        total += w;
        sx += (x + 0.5) * w;
        sy += (y + 0.5) * w;
      }
    }
  }
  const coverage = strong / (SIZE * SIZE);
  if (peak < 0.5 || total <= 1e-6 || coverage < 0.004 || coverage > 0.92) return null;
  return {
    x: sx / total / SIZE,
    y: sy / total / SIZE,
    coverage,
    strength: Math.min(1, total / (SIZE * SIZE * 0.05)),
  };
}

/** Apply an AI matte to RGBA pixels with threshold, feather and green-spill cleanup. */
export function applyAiMatteToBuffer(buf, matte, params = {}) {
  if (!matte) return false;
  const w = buf.width, h = buf.height;
  const ctx = buf.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const thr = Math.min(0.92, Math.max(0, Number(params.threshold ?? 35) / 100));
  const feather = 0.015 + Math.min(1, Math.max(0, Number(params.feather ?? 30) / 100)) * 0.35;
  const lo = Math.max(0, thr - feather * 0.45);
  const hi = Math.min(1, thr + feather);
  const inv = 1 / Math.max(1e-5, hi - lo);
  const spill = Math.min(1, Math.max(0, Number(params.spill ?? 40) / 100));
  const sx = SIZE / w, sy = SIZE / h;
  for (let y = 0; y < h; y++) {
    const my = Math.min(SIZE - 1, Math.max(0, Math.floor((y + 0.5) * sy)));
    const mrow = my * SIZE;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a0 = data[i + 3];
      if (a0 < 3) continue;
      const mx = Math.min(SIZE - 1, Math.max(0, Math.floor((x + 0.5) * sx)));
      const v = matte[mrow + mx];
      let k = (v - lo) * inv;
      k = k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k);
      data[i + 3] = a0 * k;
      if (spill > 0.01 && k < 0.98) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        // Near transparent edges, pull green spill toward the other channels.
        if (g > Math.max(r, b)) data[i + 1] = g + (Math.max(r, b) - g) * spill * (1 - k);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return true;
}

export function clearAiMatteCache() {
  for (const key of Array.from(matteWaiters.keys())) settleMatteWaiters(key);
  cache.clear();
  lastByContext.clear();
  pendingKeys.clear();
  queue.length = 0;
}
