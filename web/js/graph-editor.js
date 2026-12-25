// Ease graph editor with timeline-style panning, wheel scrolling, zooming and
// vertical scaling. Curve presets and the graph library live in a side drawer
// that stays hidden until the Presets button is clicked.
import { $, $$, clamp, round, escapeHtml, fmtClock, icon, toast, hexToRgba } from './util.js';
import {
  state, selectedKfObjects, updateSelectedEase, setGraphOpen, allGraphs,
  saveGraphPreset, deleteGraphPreset, exportGraphLibrary, importGraphLibrary, beginGesture, endGesture,
} from './state.js';
import { cubicBezier, PROP_DEFS, COLOR_GROUPS } from './renderer.js';
import { effectById } from './effects.js';

const PAD = { l: 56, r: 24, t: 22, b: 36 };
const DEFAULT_VIEW = { xMin: -0.15, xMax: 1.15, yMin: -1.15, yMax: 2.15 };
const BASE_SPAN_X = DEFAULT_VIEW.xMax - DEFAULT_VIEW.xMin;
const BASE_SPAN_Y = DEFAULT_VIEW.yMax - DEFAULT_VIEW.yMin;
const MIN_SPAN_X = 0.12, MAX_SPAN_X = 5;
const MIN_SPAN_Y = 0.15, MAX_SPAN_Y = 8;
const X_CENTER_MIN = -1.8, X_CENTER_MAX = 2.8;
const Y_CENTER_MIN = -2.4, Y_CENTER_MAX = 3.4;
const GRID_STEPS = [0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20];

let gview = { ...DEFAULT_VIEW };
let geSize = { w: 760, h: 420 };
let graphBuilt = false;
let graphSig = '';
let geRefs = {};
let dragHandle = -1;
let presetsOpen = false;
let geRO = null;

/* ---------------- Path labels ---------------- */

function pathInfo(clip, path) {
  const mFx = path.match(/^fx\.([^.]+)\.(.+)$/);
  if (mFx) {
    const inst = clip && (clip.effects || []).find((f) => f.id === mFx[1]);
    const def = inst && effectById(inst.effectId);
    const pd = def && def.params.find((p) => p.key === mFx[2]);
    return { label: `${def ? def.name : 'Effect'} · ${pd ? pd.label : mFx[2]}`, unit: pd ? pd.unit || '' : '' };
  }
  const parts = path.split('.');
  if (parts[0] === 'props') {
    const key = parts[1];
    if (key === 'volume') return { label: 'Volume', unit: '%' };
    const d = PROP_DEFS[key];
    return { label: d ? d.label : key, unit: d ? d.unit || '' : '' };
  }
  if (parts[0] === 'color') {
    for (const g of COLOR_GROUPS) {
      const c = g.controls.find((x) => x.key === parts[1]);
      if (c) return { label: c.label, unit: c.unit || '' };
    }
  }
  return { label: path, unit: '' };
}

function fmtVal(v, unit = '') {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${Math.round(n * 100) / 100}${unit || ''}`;
}

function kfWhere(clip, kf) {
  if (kf.t < -1e-4) return 'before clip';
  if (kf.t > clip.duration + 1e-4) return 'after clip';
  return 'in clip';
}

/* ---------------- View maths ---------------- */

function plotRect() {
  return { x: PAD.l, y: PAD.t, w: Math.max(60, geSize.w - PAD.l - PAD.r), h: Math.max(60, geSize.h - PAD.t - PAD.b) };
}
function gx(x) { const p = plotRect(); return p.x + ((x - gview.xMin) / (gview.xMax - gview.xMin)) * p.w; }
function gy(y) { const p = plotRect(); return p.y + ((gview.yMax - y) / (gview.yMax - gview.yMin)) * p.h; }
function invX(px) { const p = plotRect(); return gview.xMin + ((px - p.x) / p.w) * (gview.xMax - gview.xMin); }
function invY(py) { const p = plotRect(); return gview.yMax - ((py - p.y) / p.h) * (gview.yMax - gview.yMin); }

function clampView(v) {
  const sx = clamp(v.xMax - v.xMin, MIN_SPAN_X, MAX_SPAN_X);
  const sy = clamp(v.yMax - v.yMin, MIN_SPAN_Y, MAX_SPAN_Y);
  const cx = clamp((v.xMin + v.xMax) / 2, X_CENTER_MIN, X_CENTER_MAX);
  const cy = clamp((v.yMin + v.yMax) / 2, Y_CENTER_MIN, Y_CENTER_MAX);
  return { xMin: cx - sx / 2, xMax: cx + sx / 2, yMin: cy - sy / 2, yMax: cy + sy / 2 };
}

function currentGraphPoints() {
  const objs = selectedKfObjects();
  const p = objs.length ? objs[0].kf.points : null;
  return Array.isArray(p) && p.length === 4 ? p.map(Number) : [0.45, 0, 0.55, 1];
}

function setGraphView(next) {
  gview = clampView({ ...gview, ...next });
  syncGraphToolbar();
  if (geRefs.canvas) drawGraph(geRefs.canvas, currentGraphPoints());
}

/** Pan the view like dragging the canvas: dragging right/down moves the content with the cursor. */
function panByPixels(dxPx, dyPx) {
  const p = plotRect();
  const dx = (dxPx / p.w) * (gview.xMax - gview.xMin);
  const dy = (dyPx / p.h) * (gview.yMax - gview.yMin);
  setGraphView({ xMin: gview.xMin - dx, xMax: gview.xMax - dx, yMin: gview.yMin + dy, yMax: gview.yMax + dy });
}

/** Horizontal wheel scroll (positive = toward later time, like the timeline). */
function scrollXByPixels(dxPx) {
  const p = plotRect();
  const dx = (dxPx / p.w) * (gview.xMax - gview.xMin);
  setGraphView({ xMin: gview.xMin + dx, xMax: gview.xMax + dx });
}

/** Vertical wheel scroll (positive = toward lower values, like scrolling down). */
function scrollYByPixels(dyPx) {
  const p = plotRect();
  const dy = (dyPx / p.h) * (gview.yMax - gview.yMin);
  setGraphView({ yMin: gview.yMin - dy, yMax: gview.yMax - dy });
}

function zoomAt(factorX, factorY, axNorm = 0.5, ayNorm = 0.5) {
  const sx = gview.xMax - gview.xMin, sy = gview.yMax - gview.yMin;
  const ax = gview.xMin + axNorm * sx;
  const ay = gview.yMin + ayNorm * sy;
  const nsx = clamp(sx / factorX, MIN_SPAN_X, MAX_SPAN_X);
  const nsy = clamp(sy / factorY, MIN_SPAN_Y, MAX_SPAN_Y);
  setGraphView({
    xMin: ax - axNorm * nsx, xMax: ax + (1 - axNorm) * nsx,
    yMin: ay - ayNorm * nsy, yMax: ay + (1 - ayNorm) * nsy,
  });
}

function fitView() {
  gview = { ...DEFAULT_VIEW };
  syncGraphToolbar();
  if (geRefs.canvas) drawGraph(geRefs.canvas, currentGraphPoints());
}

function syncGraphToolbar() {
  if (!geRefs.zoomLabel) return;
  const sx = gview.xMax - gview.xMin, sy = gview.yMax - gview.yMin;
  geRefs.zoomLabel.textContent = `X ${Math.round((BASE_SPAN_X / sx) * 100)}% · Y ${Math.round((BASE_SPAN_Y / sy) * 100)}%`;
  if (geRefs.scrollX) {
    const cx = (gview.xMin + gview.xMax) / 2;
    const val = Math.round(clamp((cx - X_CENTER_MIN) / (X_CENTER_MAX - X_CENTER_MIN), 0, 1) * 1000);
    if (document.activeElement !== geRefs.scrollX) geRefs.scrollX.value = String(val);
  }
  if (geRefs.scrollY) {
    const cy = (gview.yMin + gview.yMax) / 2;
    const val = Math.round(clamp((cy - Y_CENTER_MIN) / (Y_CENTER_MAX - Y_CENTER_MIN), 0, 1) * 1000);
    if (document.activeElement !== geRefs.scrollY) geRefs.scrollY.value = String(val);
  }
}

/* ---------------- Canvas rendering ---------------- */

function resizeGraphCanvas() {
  const canvas = geRefs.canvas, wrap = geRefs.wrap;
  if (!canvas || !wrap) return;
  const r = wrap.getBoundingClientRect();
  const cssW = Math.max(240, Math.floor(r.width));
  const cssH = Math.max(180, Math.floor(r.height));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  geSize = { w: cssW, h: cssH };
  const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
}

function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const get = (name, fb) => (cs.getPropertyValue(name) || '').trim() || fb;
  return {
    bg: get('--bg', '#07090d'), panel: get('--panel', '#10131a'), panel2: get('--panel-2', '#141821'),
    text: get('--text', '#f5f1ee'), muted: get('--muted', '#918f8e'), accent: get('--accent', '#ff5434'), accentRgb: get('--accent-rgb', '255, 84, 52'),
  };
}

function alphaColor(c, a) {
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) return hexToRgba(c, a);
  if (/^rgba?\(/i.test(c)) {
    const nums = c.replace(/rgba?\(|\)/g, '').split(',').map((s) => parseFloat(s));
    if (nums.length >= 3) return `rgba(${nums[0]},${nums[1]},${nums[2]},${a})`;
  }
  return `rgba(128,128,128,${a})`;
}

function gridStep(span) {
  const target = Math.abs(span) / 8;
  for (const s of GRID_STEPS) if (s >= target) return s;
  return 20;
}

function tickLabel(v) {
  const n = Math.abs(v) < 1e-9 ? 0 : Math.round(v * 1000) / 1000;
  return String(n);
}

function drawGraph(canvas, points) {
  if (!canvas || !canvas.width || !canvas.height) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = geSize.w, H = geSize.h;
  const col = themeColors();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = col.panel;
  ctx.fillRect(0, 0, W, H);
  const p = plotRect();
  ctx.fillStyle = col.bg;
  ctx.fillRect(p.x, p.y, p.w, p.h);

  const sx = gridStep(gview.xMax - gview.xMin), sy = gridStep(gview.yMax - gview.yMin);
  ctx.lineWidth = 1;
  ctx.font = '600 10.5px "Segoe UI", system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  // Vertical grid + X labels
  const xStart = Math.ceil(gview.xMin / sx - 1e-9) * sx;
  for (let xv = xStart, count = 0; xv <= gview.xMax + 1e-9 && count < 80; xv += sx, count++) {
    const px = gx(xv);
    if (px < p.x - 0.5 || px > p.x + p.w + 0.5) continue;
    const isAxis = Math.abs(xv) < 1e-9;
    ctx.strokeStyle = isAxis ? alphaColor(col.text, 0.24) : alphaColor(col.text, 0.07);
    ctx.beginPath(); ctx.moveTo(px, p.y); ctx.lineTo(px, p.y + p.h); ctx.stroke();
    ctx.fillStyle = alphaColor(col.muted, 0.9);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText(tickLabel(xv), px, p.y + p.h + 8);
  }
  // Horizontal grid + Y labels
  const yStart = Math.ceil(gview.yMin / sy - 1e-9) * sy;
  for (let yv = yStart, count = 0; yv <= gview.yMax + 1e-9 && count < 80; yv += sy, count++) {
    const py = gy(yv);
    if (py < p.y - 0.5 || py > p.y + p.h + 0.5) continue;
    const isZero = Math.abs(yv) < 1e-9, isOne = Math.abs(yv - 1) < 1e-9;
    ctx.strokeStyle = isOne ? alphaColor(col.text, 0.22) : isZero ? alphaColor(col.text, 0.2) : alphaColor(col.text, 0.07);
    ctx.beginPath(); ctx.moveTo(p.x, py); ctx.lineTo(p.x + p.w, py); ctx.stroke();
    ctx.fillStyle = alphaColor(col.muted, 0.95);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(tickLabel(yv), p.x - 8, py);
  }
  // Axis captions
  ctx.fillStyle = alphaColor(col.muted, 0.75);
  ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'right'; ctx.textBaseline = 'top';
  ctx.fillText('TIME / PROGRESS →', p.x + p.w - 6, p.y + p.h + 19);
  ctx.save();
  ctx.translate(14, p.y + 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'right'; ctx.textBaseline = 'top';
  ctx.fillText('← VALUE', 0, 0);
  ctx.restore();

  // Diagonal reference
  if (gview.xMin <= 1.05 && gview.xMax >= -0.05 && gview.yMax >= -0.05 && gview.yMin <= 1.05) {
    ctx.save();
    ctx.strokeStyle = alphaColor(col.text, 0.16);
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(gx(0), gy(0)); ctx.lineTo(gx(1), gy(1)); ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
  const ptsPath = [];
  for (let i = 0; i <= 120; i++) {
    const x = i / 120;
    ptsPath.push([gx(x), gy(cubicBezier(points, x))]);
  }
  // Soft fill under curve to bottom of plot
  ctx.beginPath();
  ctx.moveTo(ptsPath[0][0], p.y + p.h);
  for (const [x, y] of ptsPath) ctx.lineTo(x, y);
  ctx.lineTo(ptsPath[ptsPath.length - 1][0], p.y + p.h);
  ctx.closePath();
  ctx.fillStyle = alphaColor(col.accent, 0.09);
  ctx.fill();
  // Curve glow + stroke
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.beginPath(); ptsPath.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = alphaColor(col.accent, 0.18); ctx.lineWidth = 9; ctx.stroke();
  ctx.strokeStyle = col.accent; ctx.lineWidth = 3; ctx.stroke();

  // Endpoints and handles
  const p0 = { x: gx(0), y: gy(0) }, p1 = { x: gx(1), y: gy(1) };
  const h1 = { x: gx(points[0]), y: gy(points[1]) }, h2 = { x: gx(points[2]), y: gy(points[3]) };
  ctx.strokeStyle = alphaColor(col.accent, 0.65); ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(h1.x, h1.y); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(h2.x, h2.y); ctx.stroke();
  ctx.fillStyle = col.text;
  for (const pt of [p0, p1]) { ctx.beginPath(); ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2); ctx.fill(); }
  for (const [h, idx] of [[h1, 0], [h2, 1]]) {
    const active = dragHandle === idx;
    ctx.beginPath(); ctx.arc(h.x, h.y, active ? 10.5 : 8.5, 0, Math.PI * 2);
    ctx.fillStyle = col.panel; ctx.fill();
    ctx.lineWidth = active ? 3.2 : 2.6; ctx.strokeStyle = col.accent; ctx.stroke();
    ctx.beginPath(); ctx.arc(h.x, h.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = col.accent; ctx.fill();
  }
  ctx.restore();

  // Plot border
  ctx.strokeStyle = alphaColor(col.text, 0.16);
  ctx.lineWidth = 1;
  ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w - 1, p.h - 1);
}

/* ---------------- Presets & library ---------------- */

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

/* ---------------- DOM ---------------- */

function setPresetsOpen(open) {
  presetsOpen = !!open;
  if (geRefs.root) geRefs.root.classList.toggle('presets-open', presetsOpen);
  if (geRefs.presetsBtn) {
    geRefs.presetsBtn.classList.toggle('active', presetsOpen);
    geRefs.presetsBtn.setAttribute('aria-expanded', presetsOpen ? 'true' : 'false');
  }
  // The canvas column resizes when the drawer opens or closes.
  requestAnimationFrame(() => {
    if (!graphBuilt || !geRefs.canvas) return;
    resizeGraphCanvas();
    drawGraph(geRefs.canvas, currentGraphPoints());
  });
}

function buildGraphDom(root) {
  root.classList.toggle('presets-open', presetsOpen);
  const graphs = allGraphs();
  root.innerHTML = `
    <div class="ge-head">
      <div class="ge-head-text">
        <span class="ge-title">${icon('graph')}Ease Graph Editor</span>
        <span class="ge-target" id="ge-target"></span>
      </div>
      <div class="ge-head-actions">
        <span class="ge-count" id="ge-count"></span>
        <button type="button" class="btn btn-ghost btn-sm ge-presets-btn${presetsOpen ? ' active' : ''}" id="ge-presets-toggle" aria-expanded="${presetsOpen ? 'true' : 'false'}" title="Show or hide curve presets, the graph library and save/export tools">${icon('star')}<span>Presets</span></button>
        <button type="button" class="btn btn-ghost btn-sm ge-back-btn" id="ge-close" title="Close the graph editor and return to the timeline (Esc)">${icon('chevronLeft')}<span>Back to Timeline</span></button>
      </div>
    </div>
    <div class="ge-body">
      <div class="ge-main">
        <div class="ge-top">
          <span class="ge-ease-name" id="ge-ease-name"></span>
          <div class="ge-view-tools" role="group" aria-label="Graph view controls">
            <button type="button" class="icon-btn ge-zoom-btn" id="ge-zoom-out" title="Zoom out (Ctrl + wheel down)">${icon('zoomOut')}</button>
            <span class="ge-zoom-label" id="ge-zoom-label">X 100% · Y 100%</span>
            <button type="button" class="icon-btn ge-zoom-btn" id="ge-zoom-in" title="Zoom in (Ctrl + wheel up)">${icon('zoomIn')}</button>
            <button type="button" class="btn btn-ghost btn-xs ge-fit-btn" id="ge-fit" title="Fit the graph view (double-click canvas)">${icon('fit')}<span>Fit</span></button>
          </div>
        </div>
        <div class="ge-canvas-wrap" id="ge-canvas-wrap">
          <canvas id="ge-canvas" width="760" height="420" aria-label="Bezier ease curve canvas"></canvas>
          <span class="ge-pan-hint">${icon('info')}Drag empty space to pan · wheel scrolls · Ctrl+wheel zooms · Alt+wheel vertical scale · Shift+wheel vertical pan · double-click fits</span>
        </div>
        <div class="ge-scroll-row" aria-label="Graph scrollbars">
          <span class="ge-scroll-label">X</span>
          <input type="range" id="ge-scroll-x" class="ge-scroll-range" min="0" max="1000" step="1" value="500" aria-label="Pan graph horizontally">
          <span class="ge-scroll-label">Y</span>
          <input type="range" id="ge-scroll-y" class="ge-scroll-range" min="0" max="1000" step="1" value="500" aria-label="Pan graph vertically">
        </div>
        <div class="ge-fields">
          <label>X1<input type="number" id="ge-f0" step="0.01" min="0" max="1" aria-label="Handle 1 X"></label>
          <label>Y1<input type="number" id="ge-f1" step="0.01" min="-1" max="2" aria-label="Handle 1 Y"></label>
          <label>X2<input type="number" id="ge-f2" step="0.01" min="0" max="1" aria-label="Handle 2 X"></label>
          <label>Y2<input type="number" id="ge-f3" step="0.01" min="-1" max="2" aria-label="Handle 2 Y"></label>
          <div class="ge-fields-hint">${icon('info')}<span>Drag the round handles, type values, or open <strong>Presets</strong>. Changes apply to every selected keyframe.</span></div>
        </div>
      </div>
      <aside class="ge-side" aria-label="Graph presets and library">
        <div class="ge-side-head">
          <span class="ge-lib-title">${icon('star')}<span>Presets & Library</span></span>
          <button type="button" class="icon-btn" id="ge-presets-close" title="Hide presets" aria-label="Hide presets">${icon('close')}</button>
        </div>
        <div class="ge-side-scroll">
          <div class="ge-side-block">
            <div class="ge-side-title">${icon('graph')}<span>Curve Preset</span></div>
            <select class="ctl-select ge-preset-select" id="ge-preset-select" aria-label="Curve preset"><option value="">Custom curve</option>${graphs.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}${g.builtin ? '' : ' · custom'}</option>`).join('')}</select>
          </div>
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
        </div>
      </aside>
    </div>`;

  const canvasEl = $('#ge-canvas', root);
  const wrapEl = $('#ge-canvas-wrap', root);
  geRefs = {
    root, wrap: wrapEl, canvas: canvasEl,
    inputs: [$('#ge-f0', root), $('#ge-f1', root), $('#ge-f2', root), $('#ge-f3', root)],
    presetSelect: $('#ge-preset-select', root), easeLabel: $('#ge-ease-name', root),
    targetEl: $('#ge-target', root), countEl: $('#ge-count', root), libraryEl: $('#ge-library', root),
    libCountEl: $('#ge-lib-count', root), nameInput: $('#ge-preset-name', root), saveBtn: $('#ge-save', root),
    presetsBtn: $('#ge-presets-toggle', root), zoomLabel: $('#ge-zoom-label', root),
    scrollX: $('#ge-scroll-x', root), scrollY: $('#ge-scroll-y', root),
  };

  // Presets drawer toggle — hidden by default, only shown on demand.
  geRefs.presetsBtn.addEventListener('click', () => setPresetsOpen(!presetsOpen));
  $('#ge-presets-close', root).addEventListener('click', () => setPresetsOpen(false));
  $('#ge-close', root).addEventListener('click', () => setGraphOpen(false));

  // Preset dropdown, numeric fields, save preset, export/import.
  geRefs.presetSelect.addEventListener('change', () => {
    const g = allGraphs().find((x) => x.id === geRefs.presetSelect.value);
    if (g) applyGraphPreset(g);
  });
  geRefs.inputs.forEach((inp) => {
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      else if (e.key === 'Escape') { refreshGraphEditor(); inp.blur(); }
    });
    inp.addEventListener('change', () => {
      const pts = currentGraphPoints();
      const next = pts.slice();
      geRefs.inputs.forEach((el, i) => {
        let v = Number(el.value);
        if (!Number.isFinite(v)) v = pts[i];
        next[i] = round(clamp(v, i === 0 || i === 2 ? 0 : -1, i === 0 || i === 2 ? 1 : 2), 3);
      });
      updateSelectedEase(next, 'Custom', { coalesce: 'ge-input' });
    });
  });
  geRefs.nameInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); geRefs.saveBtn.click(); }
  });
  geRefs.saveBtn.addEventListener('click', async () => {
    const name = geRefs.nameInput.value.trim();
    if (!name) { toast('Type a name for your graph preset first.', 'info'); geRefs.nameInput.focus(); return; }
    geRefs.saveBtn.disabled = true;
    try {
      await saveGraphPreset(name, currentGraphPoints());
      geRefs.nameInput.value = '';
      toast(`Graph preset “${name}” saved to your library`, 'success');
    } catch (err) {
      toast(`Could not save graph preset: ${err.message}`, 'error');
    } finally { geRefs.saveBtn.disabled = false; }
  });
  $('#ge-export', root).addEventListener('click', () => exportGraphLibrary());
  $('#ge-import', root).addEventListener('click', () => importGraphLibrary());

  // View toolbar.
  $('#ge-zoom-in', root).addEventListener('click', () => zoomAt(1.25, 1.25));
  $('#ge-zoom-out', root).addEventListener('click', () => zoomAt(0.8, 0.8));
  $('#ge-fit', root).addEventListener('click', () => fitView());
  geRefs.scrollX.addEventListener('input', () => {
    const cx = X_CENTER_MIN + (Number(geRefs.scrollX.value) / 1000) * (X_CENTER_MAX - X_CENTER_MIN);
    const half = (gview.xMax - gview.xMin) / 2;
    setGraphView({ xMin: cx - half, xMax: cx + half });
  });
  geRefs.scrollY.addEventListener('input', () => {
    const cy = Y_CENTER_MIN + (Number(geRefs.scrollY.value) / 1000) * (Y_CENTER_MAX - Y_CENTER_MIN);
    const half = (gview.yMax - gview.yMin) / 2;
    setGraphView({ yMin: cy - half, yMax: cy + half });
  });

  // Wheel: plain scroll = pan X, Shift = pan Y, Ctrl/Cmd = zoom both, Alt = vertical scale.
  canvasEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * (geSize.w / Math.max(1, rect.width));
    const my = (e.clientY - rect.top) * (geSize.h / Math.max(1, rect.height));
    const p = plotRect();
    const ax = clamp((mx - p.x) / p.w, 0, 1);
    const ay = clamp((my - p.y) / p.h, 0, 1);
    if (e.ctrlKey || e.metaKey) {
      const f = Math.exp(-clamp(e.deltaY, -240, 240) * 0.0016);
      zoomAt(f, f, ax, ay);
    } else if (e.altKey) {
      // Scale only the value (Y) axis, anchored under the pointer.
      const f = Math.exp(-clamp(e.deltaY, -240, 240) * 0.0016);
      zoomAt(1, f, ax, ay);
    } else if (e.shiftKey) {
      scrollYByPixels(Math.abs(e.deltaY) > 1 ? e.deltaY : e.deltaX);
    } else {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      scrollXByPixels(delta);
    }
  }, { passive: false });

  // Pointer: drag handles, or drag empty canvas to pan.
  canvasEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const px = (e.clientX - rect.left) * (geSize.w / Math.max(1, rect.width));
    const py = (e.clientY - rect.top) * (geSize.h / Math.max(1, rect.height));
    const pts = currentGraphPoints();
    const h1 = { x: gx(pts[0]), y: gy(pts[1]) };
    const h2 = { x: gx(pts[2]), y: gy(pts[3]) };
    const d1 = Math.hypot(px - h1.x, py - h1.y);
    const d2 = Math.hypot(px - h2.x, py - h2.y);
    const HIT = 18;
    if (Math.min(d1, d2) <= HIT) {
      const idx = d1 <= d2 ? 0 : 1;
      dragHandle = idx;
      drawGraph(canvasEl, pts);
      let started = false;
      const onMove = (ev) => {
        if (!started) { started = true; beginGesture('Edit ease curve'); document.body.classList.add('ge-dragging-handle'); }
        const r = canvasEl.getBoundingClientRect();
        const mx = (ev.clientX - r.left) * (geSize.w / Math.max(1, r.width));
        const my = (ev.clientY - r.top) * (geSize.h / Math.max(1, r.height));
        const x = round(clamp(invX(mx), 0, 1), 3);
        const y = round(clamp(invY(my), -1, 2), 3);
        const cur = currentGraphPoints();
        if (idx === 0) { cur[0] = x; cur[1] = y; } else { cur[2] = x; cur[3] = y; }
        drawGraph(canvasEl, cur);
        updateSelectedEase(cur, 'Custom', { coalesce: 'ge-drag', silent: true });
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        document.body.classList.remove('ge-dragging-handle');
        dragHandle = -1;
        if (started) endGesture();
        refreshGraphEditor();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      return;
    }
    // Empty-space drag pans the viewport.
    let lastX = e.clientX, lastY = e.clientY, moved = false;
    canvasEl.classList.add('is-panning');
    const onMove = (ev) => {
      const dx = ev.clientX - lastX, dy = ev.clientY - lastY;
      lastX = ev.clientX; lastY = ev.clientY;
      if (!moved && Math.hypot(dx, dy) < 1) return;
      moved = true;
      panByPixels(dx, dy);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      canvasEl.classList.remove('is-panning');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  canvasEl.addEventListener('dblclick', (e) => { e.preventDefault(); fitView(); });
  canvasEl.addEventListener('contextmenu', (e) => e.preventDefault());

  populateGraphList(geRefs.libraryEl);
  if ('ResizeObserver' in window) {
    if (!geRO) {
      geRO = new ResizeObserver(() => {
        if (!graphBuilt || !geRefs.canvas || !geRefs.wrap) return;
        resizeGraphCanvas();
        drawGraph(geRefs.canvas, currentGraphPoints());
      });
    }
    geRO.disconnect();
    geRO.observe(wrapEl);
  }
  resizeGraphCanvas();
}

function refreshGraphEditor() {
  if (!graphBuilt || !geRefs.canvas) return;
  const objs = selectedKfObjects();
  if (!objs.length) return;
  resizeGraphCanvas();
  const pts = currentGraphPoints();
  const first = objs[0];
  const info = pathInfo(first.clip, first.path);
  const name = first.kf.easeName || 'Custom';
  drawGraph(geRefs.canvas, pts);
  syncGraphToolbar();
  geRefs.inputs.forEach((inp, i) => {
    if (document.activeElement !== inp) inp.value = String(round(pts[i], 3));
  });
  geRefs.easeLabel.textContent = objs.length > 1 ? `${name} · ${objs.length} keyframes` : name;
  geRefs.easeLabel.title = `${name} — ${fmtVal(first.kf.value, info.unit)} at ${fmtClock(first.clip.start + first.kf.t)} (${kfWhere(first.clip, first.kf)})`;
  geRefs.targetEl.textContent = `${first.clip.name} · ${info.label}`;
  geRefs.targetEl.title = `${first.clip.name} · ${info.label}`;
  if (geRefs.countEl) geRefs.countEl.textContent = `${objs.length} keyframe${objs.length === 1 ? '' : 's'} selected`;
  if (geRefs.libCountEl) geRefs.libCountEl.textContent = String(allGraphs().length);
  const match = allGraphs().find((g) => g.points.every((v, i) => Math.abs(Number(v) - Number(pts[i])) < 0.012));
  if (geRefs.presetSelect) {
    const val = match ? match.id : '';
    if (geRefs.presetSelect.value !== val) geRefs.presetSelect.value = val;
  }
  for (const item of $$('.ge-lib-item', geRefs.libraryEl)) {
    item.classList.toggle('active', !!match && item.dataset.id === match.id);
  }
}

export function renderGraphEditor(force = false) {
  const root = $('#graph-editor');
  if (!root) return;
  const objs = selectedKfObjects();
  const show = !!(state.graphOpen && objs.length > 0);
  root.classList.toggle('hidden', !show);
  if (!show) {
    graphBuilt = false;
    graphSig = '';
    presetsOpen = false;
    gview = { ...DEFAULT_VIEW };
    if (geRO) { geRO.disconnect(); }
    root.classList.remove('presets-open');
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

export function initGraphEditor() {
  window.addEventListener('resize', () => {
    if (!graphBuilt || !state.graphOpen || !geRefs.canvas) return;
    resizeGraphCanvas();
    drawGraph(geRefs.canvas, currentGraphPoints());
  });
}
