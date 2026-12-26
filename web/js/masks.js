// Clip masks: premade shapes or a custom Pen outline, with feather.
//
// Every mask lives in a local unit square (x and y from -0.5 to 0.5). The
// mask box is placed on the frame with x/y offsets (% of the frame, like
// props.x / props.y), width and height (% of the frame) and a rotation in
// degrees around the mask centre. The same geometry drives the preview, the
// preview handles and the browser-rendered export frames.

export const MASK_SHAPES = [
  { id: 'rect', label: 'Rectangle', premade: true },
  { id: 'rounded', label: 'Rounded', premade: true },
  { id: 'ellipse', label: 'Ellipse', premade: true },
  { id: 'triangle', label: 'Triangle', premade: true },
  { id: 'diamond', label: 'Diamond', premade: true },
  { id: 'star', label: 'Star', premade: true },
  { id: 'heart', label: 'Heart', premade: true },
  { id: 'hexagon', label: 'Hexagon', premade: true },
  { id: 'pen', label: 'Pen', premade: false },
];

export const MASK_SHAPE_IDS = MASK_SHAPES.map((s) => s.id);

export function maskShapeLabel(id) {
  const s = MASK_SHAPES.find((x) => x.id === id);
  return s ? s.label : 'Mask';
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function clampNum(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/* ---------------- Built-in shape outlines (local unit square) ---------------- */

function ring(count, fn) {
  const pts = [];
  for (let i = 0; i < count; i++) pts.push(fn((i / count) * Math.PI * 2));
  return pts;
}

function roundedRectPoints(r = 0.16, seg = 6) {
  const pts = [];
  const corner = (cx, cy, a0) => {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2);
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
  };
  corner(0.5 - r, -0.5 + r, -Math.PI / 2);
  corner(0.5 - r, 0.5 - r, 0);
  corner(-0.5 + r, 0.5 - r, Math.PI / 2);
  corner(-0.5 + r, -0.5 + r, Math.PI);
  return pts;
}

function starPoints(points = 5, inner = 0.42) {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const r = (i % 2 === 0 ? 0.5 : 0.5 * inner);
    pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return pts;
}

function heartPoints(count = 56) {
  const raw = [];
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
    raw.push({ x, y });
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of raw) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const sx = 1 / Math.max(1e-6, maxX - minX);
  const sy = 1 / Math.max(1e-6, maxY - minY);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return raw.map((p) => ({ x: (p.x - cx) * sx, y: (p.y - cy) * sy }));
}

const SHAPE_POINTS = {
  rect: [{ x: -0.5, y: -0.5 }, { x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }],
  rounded: roundedRectPoints(),
  ellipse: ring(64, (a) => ({ x: Math.cos(a) * 0.5, y: Math.sin(a) * 0.5 })),
  triangle: [{ x: 0, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }],
  diamond: [{ x: 0, y: -0.5 }, { x: 0.5, y: 0 }, { x: 0, y: 0.5 }, { x: -0.5, y: 0 }],
  star: starPoints(),
  heart: heartPoints(),
  hexagon: ring(6, (a) => ({ x: Math.cos(a) * 0.5, y: Math.sin(a) * 0.5 })),
};

/* ---------------- Mask data ---------------- */

export function normalizeMask(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const shape = MASK_SHAPE_IDS.includes(src.shape) ? src.shape : 'ellipse';
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const points = Array.isArray(src.points)
    ? src.points
      .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map((p) => ({ x: round4(clampNum(Number(p.x), -0.5, 0.5)), y: round4(clampNum(Number(p.y), -0.5, 0.5)) }))
    : [];
  return {
    enabled: src.enabled !== false,
    shape,
    x: round4(clampNum(num(src.x, 0), -150, 150)),
    y: round4(clampNum(num(src.y, 0), -150, 150)),
    width: round4(clampNum(num(src.width, 70), 2, 400)),
    height: round4(clampNum(num(src.height, 70), 2, 400)),
    rotation: round4(clampNum(num(src.rotation, 0), -360, 360)),
    feather: round4(clampNum(num(src.feather, 0), 0, 100)),
    inverted: !!src.inverted,
    points,
  };
}

/** A fresh mask for a premade shape (or an empty pen mask that is ready to draw). */
export function defaultMask(shape = 'ellipse') {
  const id = MASK_SHAPE_IDS.includes(shape) ? shape : 'ellipse';
  const wide = id === 'triangle' || id === 'star' || id === 'heart';
  return normalizeMask({
    shape: id,
    x: 0, y: 0,
    width: 70,
    height: wide ? 70 : 70,
    rotation: 0, feather: 0, inverted: false,
    points: [],
  });
}

/** True when the mask actually cuts the picture (a pen mask needs 3+ points). */
export function maskIsActive(mask) {
  if (!mask || mask.enabled === false) return false;
  if (mask.shape === 'pen') return Array.isArray(mask.points) && mask.points.length >= 3;
  return true;
}

/** Local outline points (unit square) for the mask's shape or pen path. */
export function maskLocalPoints(mask) {
  if (!mask) return [];
  if (mask.shape === 'pen') return (mask.points || []).map((p) => ({ x: p.x, y: p.y }));
  return SHAPE_POINTS[mask.shape] || SHAPE_POINTS.ellipse;
}

/**
 * Outline points in frame pixels for a frame of `w` x `h`.
 * `pad` shifts the origin (used when drawing into a padded scratch canvas).
 */
export function maskFramePoints(mask, w, h, pad = 0) {
  if (!mask) return [];
  const m = mask.shape && mask.x !== undefined ? mask : normalizeMask(mask);
  const cx = w / 2 + (m.x / 100) * w + pad;
  const cy = h / 2 + (m.y / 100) * h + pad;
  const sx = (m.width / 100) * w;
  const sy = (m.height / 100) * h;
  const a = (m.rotation * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const out = [];
  for (const p of maskLocalPoints(m)) {
    const px = p.x * sx, py = p.y * sy;
    out.push({ x: cx + px * ca - py * sa, y: cy + px * sa + py * ca });
  }
  return out;
}

/** Build the mask outline on a 2D context. Returns false when there is no outline yet. */
export function traceMaskPath(ctx, mask, w, h, pad = 0) {
  const pts = maskFramePoints(mask, w, h, pad);
  if (pts.length < 3) return false;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  return true;
}

/** Blur radius in pixels for the mask feather at 0..100. */
export function maskFeatherPx(mask, w, h) {
  const f = clampNum(Number(mask && mask.feather) || 0, 0, 100);
  if (f <= 0.01) return 0;
  return (f / 100) * 0.14 * Math.max(w, h);
}

/* ---------------- Rendering ---------------- */

let maskScratch = null;

function maskCanvas(w, h) {
  if (!maskScratch) maskScratch = document.createElement('canvas');
  if (maskScratch.width !== w || maskScratch.height !== h) {
    maskScratch.width = w;
    maskScratch.height = h;
  }
  return maskScratch;
}

/**
 * Cut a rendered clip buffer with the mask. Runs after effects and color, so
 * the mask also shapes the graded and effect-processed picture.
 */
export function applyMaskToCanvas(buf, mask) {
  if (!buf || !maskIsActive(mask)) return;
  const w = buf.width, h = buf.height;
  if (!w || !h) return;
  const m = mask.width !== undefined && mask.points !== undefined ? mask : normalizeMask(mask);
  const fpx = maskFeatherPx(m, w, h);
  const pad = Math.ceil(fpx * 3);
  const cw = w + pad * 2, ch = h + pad * 2;
  const mc = maskCanvas(cw, ch);
  const mctx = mc.getContext('2d');
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.globalCompositeOperation = 'source-over';
  mctx.globalAlpha = 1;
  mctx.clearRect(0, 0, cw, ch);
  mctx.filter = fpx > 0.05 ? `blur(${fpx.toFixed(2)}px)` : 'none';
  mctx.fillStyle = '#ffffff';
  if (traceMaskPath(mctx, m, w, h, pad)) mctx.fill();
  mctx.filter = 'none';
  const ctx = buf.getContext('2d');
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = m.inverted ? 'destination-out' : 'destination-in';
  ctx.drawImage(mc, pad, pad, w, h, 0, 0, w, h);
  ctx.restore();
}
