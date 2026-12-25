// AI helper actions: auto-centre a clip on its main subject, and the Solid
// Layer colour picker dialog. Auto-centre analyses real frames from the asset
// (edge + colour contrast against the frame border) and creates transform keys.
import { $, clamp, round, escapeHtml, icon, toast, uid } from './util.js';
import { state, getClip, getClipTrack, getAsset, commit, addSolidClip, beginGesture, endGesture, autoCutOnSceneChanges } from './state.js';
import { sourceTimeForClip } from './preview.js';
import { evalPath } from './renderer.js';
import { aiSubjectCentre } from './ai-segment.js';
import { openModal, closeModal } from './modals.js';

function waitEvent(el, name, timeout = 900) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (done) return; done = true; el.removeEventListener(name, on); clearTimeout(timer); resolve(ok); };
    const on = () => finish(true);
    const timer = setTimeout(() => finish(false), timeout);
    el.addEventListener(name, on, { once: true });
  });
}

/**
 * Weighted centroid of visually salient pixels (0..1 coordinates), used when
 * the local AI model is unavailable. Contrast against the frame border, edge
 * energy and colourfulness are collected into a coarse cell grid; only the
 * strongest cells (the subject blob) contribute, so a spread-out background
 * cannot average the result back to the centre.
 */
function salientCentre(imgData, w, h) {
  const d = imgData.data;
  let br = 0, bg = 0, bb = 0, bn = 0;
  const edge = Math.max(2, Math.round(Math.min(w, h) * 0.06));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= edge && x < w - edge && y >= edge && y < h - edge) continue;
      const i = (y * w + x) * 4;
      br += d[i]; bg += d[i + 1]; bb += d[i + 2]; bn += 1;
    }
  }
  br /= Math.max(1, bn); bg /= Math.max(1, bn); bb /= Math.max(1, bn);
  const lum = (i) => (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
  const dist = (i) => {
    const dr = d[i] - br, dg = d[i + 1] - bg, db = d[i + 2] - bb;
    return Math.sqrt(dr * dr + dg * dg + db * db) / 441.7;
  };
  const cols = 24, rows = clamp(Math.round(24 * h / Math.max(1, w)), 8, 32);
  const cell = new Float64Array(cols * rows);
  for (let y = 1; y < h - 1; y++) {
    const cy = Math.min(rows - 1, Math.floor((y * rows) / h));
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      const cdist = dist(i);
      // Edge strength (luma gradient).
      const iL = i - 4, iR = i + 4, iU = i - w * 4, iD = i + w * 4;
      const gx = lum(iR) - lum(iL), gy = lum(iD) - lum(iU);
      const edgeW = Math.min(1, Math.hypot(gx, gy) * 4.5);
      const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
      const satW = ((mx - mn) / 255) * 0.45;
      const weight = Math.pow(cdist, 1.15) * 1.35 + edgeW * 0.9 + satW;
      if (weight <= 0.02) continue;
      const cx = Math.min(cols - 1, Math.floor((x * cols) / w));
      cell[cy * cols + cx] += weight;
    }
  }
  // Light 3x3 blur so a single noisy pixel cell cannot dominate.
  const sm = new Float64Array(cols * rows);
  let maxCell = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0, wsum = 0;
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr; if (rr < 0 || rr >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const cc = c + dc; if (cc < 0 || cc >= cols) continue;
          const k = dr === 0 && dc === 0 ? 2 : 1;
          sum += cell[rr * cols + cc] * k; wsum += k;
        }
      }
      const v = sum / Math.max(1, wsum);
      sm[r * cols + c] = v;
      if (v > maxCell) maxCell = v;
    }
  }
  if (maxCell <= 1e-6) return { x: 0.5, y: 0.5, strength: 0, method: 'salient' };
  const cut = maxCell * 0.35;
  let sx = 0, sy = 0, sw = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = sm[r * cols + c];
      if (v < cut) continue;
      const wgt = v * v;
      sx += ((c + 0.5) / cols) * wgt;
      sy += ((r + 0.5) / rows) * wgt;
      sw += wgt;
    }
  }
  if (sw <= 1e-9) return { x: 0.5, y: 0.5, strength: 0, method: 'salient' };
  return { x: sx / sw, y: sy / sw, strength: Math.min(1, maxCell / (w * h / (cols * rows) * 2.5)), method: 'salient' };
}

async function analyseImage(img, aspect, fit) {
  // Sample with the project's aspect ratio so offsets work for portrait and
  // square projects as well as 16:9.
  const A = clamp(Number(aspect) || 16 / 9, 0.2, 5);
  const w = A >= 1 ? 160 : Math.max(36, Math.round(160 * A));
  const h = A >= 1 ? Math.max(36, Math.round(160 / A)) : 160;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const sw = img.naturalWidth || img.videoWidth || img.width;
  const sh = img.naturalHeight || img.videoHeight || img.height;
  if (!sw || !sh) return null;
  const mode = String(fit || 'cover');
  if (mode === 'stretch') {
    ctx.drawImage(img, 0, 0, w, h);
  } else {
    // Cover crops to fill the frame like the preview; contain letterboxes.
    const cover = mode !== 'contain';
    const sc = cover ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh);
    const dw = sw * sc, dh = sh * sc;
    if (!cover) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  // Local U²-Netp AI matte finds the main subject; edge/contrast salience is
  // the fallback if the model is missing.
  try {
    const ai = await aiSubjectCentre(c);
    if (ai && Number.isFinite(ai.x) && Number.isFinite(ai.y)) return { x: ai.x, y: ai.y, strength: ai.strength, method: 'ai' };
  } catch (_) { /* fall back to contrast salience */ }
  return salientCentre(ctx.getImageData(0, 0, w, h), w, h);
}

/** Analyse a video or image clip and re-centre its subject with position keys. */
export async function autoCenterClip(clipId = state.selectedClipId) {
  const clip = getClip(clipId);
  if (!clip) { toast('Select a video or image clip first.', 'info'); return false; }
  if (clip.kind !== 'video' && clip.kind !== 'image') { toast('AI Auto Center works on video and image clips.', 'info'); return false; }
  const asset = clip.assetId ? getAsset(clip.assetId) : null;
  if (!asset) { toast('The clip media is missing.', 'error'); return false; }
  toast('AI Auto Center: finding the main subject with the local AI model…', 'info', 2000);
  const samples = [];
  const aspect = clamp((Number(state.project.width) || 1920) / Math.max(1, Number(state.project.height) || 1080), 0.2, 5);
  const fit = (clip.props && clip.props.fit) || 'cover';
  try {
    if (clip.kind === 'image') {
      const img = new Image();
      img.src = `/api/media/file/${encodeURIComponent(asset.id)}`;
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('image load failed')); });
      const centre = await analyseImage(img, aspect, fit);
      if (!centre) throw new Error('Could not read the image frame');
      samples.push({ t: 0, ...centre });
    } else {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.src = `/api/media/file/${encodeURIComponent(asset.id)}`;
      Object.assign(v.style, { position: 'fixed', left: '-9999px', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
      document.body.appendChild(v);
      try {
        if (v.readyState < 1) await waitEvent(v, 'loadedmetadata', 6000);
        const N = 5;
        const maxS = Math.max(0, (asset.duration || v.duration || 0) - 0.04);
        for (let i = 0; i < N; i++) {
          const local = round(clip.duration * (N === 1 ? 0 : i / (N - 1)), 4);
          const target = clamp(sourceTimeForClip(clip, local), 0, maxS);
          if (v.readyState >= 1) {
            if (Math.abs(v.currentTime - target) > 0.01) {
              const p = waitEvent(v, 'seeked', 1200);
              v.currentTime = target;
              await p;
            }
            if (v.readyState < 2) await waitEvent(v, 'loadeddata', 900);
          }
          const c = await analyseImage(v, aspect, fit);
          if (c) samples.push({ t: local, ...c });
        }
      } finally {
        v.pause(); v.removeAttribute('src'); v.load(); v.remove();
      }
    }
  } catch (err) {
    toast(`AI Auto Center failed: ${err.message}`, 'error', 3500);
    return false;
  }
  if (!samples.length) { toast('AI Auto Center could not read any frames.', 'error'); return false; }
  // Smooth the tracked subject centre with a small 3-tap filter.
  for (let i = 0; i < samples.length; i++) {
    const a = samples[Math.max(0, i - 1)], b = samples[i], c = samples[Math.min(samples.length - 1, i + 1)];
    b.sx = (a.x + b.x * 2 + c.x) / 4;
    b.sy = (a.y + b.y * 2 + c.y) / 4;
  }
  // The shift centres the subject inside the clip's own frame: the content
  // offset (subject - centre) is scaled by the layer scale, so scaled-down
  // picture-in-picture clips keep their layout and large zoomed clips get the
  // larger pixel correction they need.
  const deltas = samples.map((k) => {
    const sc = clamp(Number(evalPath(clip, 'props.scale', k.t, (clip.props && clip.props.scale) ?? 100)) || 100, 5, 1000) / 100;
    return {
      t: k.t,
      dx: -(k.sx - 0.5) * 100 * sc,
      dy: -(k.sy - 0.5) * 100 * sc,
    };
  });
  const mean = (arr) => arr.reduce((s, v) => s + v, 0) / Math.max(1, arr.length);
  const avgX = round(mean(deltas.map((d) => d.dx)), 2);
  const avgY = round(mean(deltas.map((d) => d.dy)), 2);
  const method = samples[0].method === 'ai' ? 'AI subject' : 'contrast';
  const lim = (v) => round(clamp(v, -90, 90), 2);
  commit('AI auto center clip', () => {
    clip.keyframes = clip.keyframes || {};
    const apply = (prop, keyPath, field, avg) => {
      const arr = clip.keyframes[keyPath] || [];
      const base = Number(clip.props[prop]) || 0;
      if (arr.length) {
        // Keep existing position animation: shift every key (and the base
        // value) by the average correction so the motion shape is unchanged.
        for (const k of arr) k.value = lim(Number(k.value) + avg);
        clip.props[prop] = lim(base + avg);
      } else if (samples.length > 1 && clip.kind === 'video') {
        clip.keyframes[keyPath] = deltas.map((d) => ({
          id: uid('kf'), t: round(d.t, 4), value: lim(base + d[field]), points: [0.45, 0, 0.55, 1], easeName: 'Ease In Out',
        }));
      } else {
        clip.props[prop] = lim(base + avg);
        delete clip.keyframes[keyPath];
      }
    };
    apply('x', 'props.x', 'dx', avgX);
    apply('y', 'props.y', 'dy', avgY);
  });
  toast(`AI Auto Center done (${samples.length} frame${samples.length === 1 ? '' : 's'}, ${method}) · X ${avgX >= 0 ? '+' : ''}${avgX}%, Y ${avgY >= 0 ? '+' : ''}${avgY}%`, 'success', 3200);
  return true;
}

const SOLID_SWATCHES = ['#ff5b5b', '#ff8a3d', '#ffb020', '#ffe66d', '#4ade80', '#14b8a6', '#38bdf8', '#6366f1', '#a855f7', '#f472b6', '#ffffff', '#94a3b8', '#1e293b', '#000000'];

/** Open the solid-layer dialog: pick a colour and duration, then create. */
export function openSolidModal() {
  if (!state.project) return;
  const wrap = document.createElement('div');
  wrap.className = 'solid-modal';
  wrap.innerHTML = `
    <div class="solid-preview-wrap">
      <div class="solid-preview" id="solid-preview" style="background:#ff5b5b"></div>
      <div class="solid-preview-side">
        <label class="field-label" for="solid-color">Solid colour</label>
        <div class="solid-color-row">
          <input type="color" id="solid-color" value="#ff5b5b" aria-label="Solid colour picker">
          <input type="text" id="solid-color-hex" class="text-input" value="#FF5B5B" maxlength="7" spellcheck="false" aria-label="Solid colour hex code">
        </div>
        <label class="field-label" for="solid-duration">Duration (seconds)</label>
        <input type="number" id="solid-duration" class="text-input" value="5" min="0.2" max="3600" step="0.5" aria-label="Solid duration">
        <div class="insp-hint">Solids work like single-colour footage. Drag the right edge on the timeline to extend them as long as you need.</div>
      </div>
    </div>
    <div class="solid-swatches" id="solid-swatches">
      ${SOLID_SWATCHES.map((c) => `<button type="button" class="solid-swatch" data-color="${c}" style="background:${c}" title="${c.toUpperCase()}" aria-label="Use colour ${c}"></button>`).join('')}
    </div>
    <div class="solid-note">${icon('sparkle')}<span>Solid layers support effects, transforms, keyframes and transitions like any other visual clip.</span></div>`;
  const picker = wrap.querySelector('#solid-color');
  const hex = wrap.querySelector('#solid-color-hex');
  const preview = wrap.querySelector('#solid-preview');
  const dur = wrap.querySelector('#solid-duration');
  let color = '#ff5b5b';
  const setColor = (raw, fromHex = false) => {
    let c = String(raw || '').trim();
    if (!/^#[0-9a-f]{6}$/i.test(c)) {
      if (/^[0-9a-f]{6}$/i.test(c)) c = `#${c}`;
      else return;
    }
    color = c.toLowerCase();
    picker.value = color;
    if (!fromHex) hex.value = color.toUpperCase();
    preview.style.background = color;
    for (const sw of wrap.querySelectorAll('.solid-swatch')) sw.classList.toggle('active', sw.dataset.color.toLowerCase() === color);
  };
  picker.addEventListener('input', () => setColor(picker.value));
  hex.addEventListener('input', () => setColor(hex.value, true));
  hex.addEventListener('blur', () => { hex.value = color.toUpperCase(); });
  for (const sw of wrap.querySelectorAll('.solid-swatch')) sw.addEventListener('click', () => setColor(sw.dataset.color));
  setColor(color);
  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `<button type="button" class="btn btn-ghost" id="solid-cancel">Cancel</button><button type="button" class="btn btn-primary" id="solid-create">${icon('plus')}<span>Create Solid Layer</span></button>`;
  foot.querySelector('#solid-cancel').addEventListener('click', () => closeModal());
  foot.querySelector('#solid-create').addEventListener('click', () => {
    const d = clamp(Number(dur.value) || 5, 0.2, 3600);
    closeModal();
    addSolidClip(color, { duration: d });
  });
  const modal = openModal({ title: 'Add Solid Layer', iconName: 'layers', subtitle: 'Pick a colour before the solid is created', width: 480, content: wrap, footer: foot });
  void modal;
  requestAnimationFrame(() => { try { picker.focus(); } catch (_) { /* ignore */ } });
}

/* ---------------- AI Scene Cutter (Luma Suite) ---------------- */

export function openSceneCutterModal() {
  if (!state.project) return;
  const clip = state.selectedClipId ? getClip(state.selectedClipId) : null;
  const videoClip = clip && clip.kind === 'video' && getAsset(clip.assetId) ? clip : null;
  const asset = videoClip ? getAsset(videoClip.assetId) : null;
  const wrap = document.createElement('div');
  wrap.className = 'scene-cutter';
  wrap.innerHTML = `
    <div class="sc-info">
      <span class="sc-info-ic">${icon('scene')}</span>
      <div>
        <div class="sc-info-title">${videoClip ? escapeHtml(videoClip.name) : 'No video clip selected'}</div>
        <div class="sc-info-sub">${asset ? `${escapeHtml(asset.name)} · ${Number(asset.duration || 0).toFixed(2)}s` : 'Select a video clip on the timeline first, then open Scene Cuts again.'}</div>
      </div>
    </div>
    <div class="sc-grid">
      <label class="sc-field">
        <span class="sc-label">Detection Threshold <b id="sc-threshold-val">18%</b></span>
        <input type="range" id="sc-threshold" class="ctl-slider" min="2" max="60" step="1" value="18">
        <span class="sc-hint">Lower finds more cuts; higher only keeps very strong changes.</span>
      </label>
      <label class="sc-field">
        <span class="sc-label">Minimum Gap Between Cuts</span>
        <div class="sc-inline"><input type="number" id="sc-mingap" class="text-input" min="0.1" max="5" step="0.05" value="0.4"><span class="sc-unit">seconds</span></div>
        <span class="sc-hint">Two cuts are never closer than this.</span>
      </label>
      <label class="sc-field">
        <span class="sc-label">Sample Every</span>
        <div class="sc-inline"><input type="number" id="sc-sample" class="text-input" min="0.05" max="2" step="0.05" value="0.25"><span class="sc-unit">seconds</span></div>
        <span class="sc-hint">Smaller samples are more accurate but scan slower.</span>
      </label>
    </div>
    <div class="sc-checks">
      <label class="sc-check"><input type="checkbox" id="sc-refine" checked><span>Refine each cut to the exact source frame</span></label>
      <label class="sc-check"><input type="checkbox" id="sc-split" checked><span>Split clip into separate pieces</span></label>
      <label class="sc-check"><input type="checkbox" id="sc-markers" checked><span>Add scene markers on the marker track</span></label>
    </div>
    <div class="sc-note">${icon('sparkle')}<span>Luma Suite algorithm: each frame is compared as a 40×24 grid (strong pixel changes + 64-bin colour histogram). A cut must pass the threshold, jump 1.5× over the frames before it, be a local peak, and stay cut in the next sample — so fades, pans and camera flashes are skipped.</span></div>`;
  const threshold = wrap.querySelector('#sc-threshold');
  const thresholdVal = wrap.querySelector('#sc-threshold-val');
  threshold.addEventListener('input', () => { thresholdVal.textContent = `${threshold.value}%`; });
  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `<button type="button" class="btn btn-ghost" id="sc-cancel">Cancel</button><button type="button" class="btn btn-primary" id="sc-detect" ${videoClip ? '' : 'disabled'}>${icon('scene')}<span>Detect Scene Cuts</span></button>`;
  foot.querySelector('#sc-cancel').addEventListener('click', () => closeModal());
  foot.querySelector('#sc-detect').addEventListener('click', () => {
    if (!videoClip) return;
    const opts = {
      threshold: clamp(Number(threshold.value) || 18, 2, 100),
      minGap: clamp(Number(wrap.querySelector('#sc-mingap').value) || 0.4, 0.03, 10),
      sample: clamp(Number(wrap.querySelector('#sc-sample').value) || 0.25, 0.05, 2),
      refine: wrap.querySelector('#sc-refine').checked,
      split: wrap.querySelector('#sc-split').checked,
      markers: wrap.querySelector('#sc-markers').checked,
    };
    closeModal();
    autoCutOnSceneChanges(opts);
  });
  openModal({ title: 'AI Scene Cutter', iconName: 'scene', subtitle: 'Luma Suite scene-change detection', width: 560, content: wrap, footer: foot });
}
