// Shared helpers for the real-time effect engine.
// Effect definitions declare `filter`, `post`, and/or `overlay` hooks.
//   filter(p, t, meta) -> CSS filter string added to the source draw
//   post(data, p, t, w, h) -> mutates RGBA pixels in place
//   overlay(ctx, w, h, p, t) -> draws on top of the processed frame

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
export const lerp = (a, b, t) => a + (b - a) * t;

export function P(key, label, min, max, def, step = 1, unit = '') {
  return { key, label, min, max, def, step, unit };
}

export function n(p, key, def) {
  const v = p ? Number(p[key]) : NaN;
  return Number.isFinite(v) ? v : def;
}

export function hash(i) {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

export function hash2(x, y) {
  const v = Math.sin(x * 127.1 + y * 311.7 + 17.3) * 43758.5453123;
  return v - Math.floor(v);
}

let scratch = new Uint8ClampedArray(0);
export function copyOf(data) {
  if (scratch.length !== data.length) scratch = new Uint8ClampedArray(data.length);
  scratch.set(data);
  return scratch;
}

const tmpCanvases = [];
export function getTmp(w, h, slot = 0) {
  let c = tmpCanvases[slot];
  if (!c) {
    c = document.createElement('canvas');
    tmpCanvases[slot] = c;
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.clearRect(0, 0, w, h);
  return c;
}

/** Blurred, screened copy of the current canvas for glow / bloom / halation. */
export function glowOverlay(ctx, w, h, amount, radius, opts = {}) {
  const { tint = '', blend = 'screen', brightness = 1.22, saturate = 1.15 } = opts;
  const k = w / 640;
  const tmp = getTmp(w, h, 0);
  const tctx = tmp.getContext('2d');
  tctx.save();
  tctx.filter = `blur(${Math.max(0.2, radius * k * 0.45)}px) brightness(${brightness}) saturate(${saturate})`;
  tctx.drawImage(ctx.canvas, 0, 0, w, h);
  tctx.restore();
  if (tint) {
    tctx.save();
    tctx.globalCompositeOperation = 'source-atop';
    tctx.globalAlpha = 0.7;
    tctx.fillStyle = tint;
    tctx.fillRect(0, 0, w, h);
    tctx.restore();
  }
  ctx.save();
  ctx.globalCompositeOperation = blend;
  ctx.globalAlpha = clamp(amount / 100, 0, 1);
  ctx.filter = 'none';
  ctx.drawImage(tmp, 0, 0, w, h);
  ctx.restore();
}

/** Sample a pixel from `src` with bilinear filtering into data[di..di+3]. */
export function sampleBilinear(src, w, h, fx, fy, data, di, transparent = true) {
  if (!Number.isFinite(fx) || !Number.isFinite(fy) || fx < 0 || fy < 0 || fx > w - 1 || fy > h - 1) {
    if (transparent) {
      data[di] = 0;
      data[di + 1] = 0;
      data[di + 2] = 0;
      data[di + 3] = 0;
    } else {
      data[di] = 0;
      data[di + 1] = 0;
      data[di + 2] = 0;
      data[di + 3] = 255;
    }
    return;
  }
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  for (let c = 0; c < 4; c++) {
    const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * tx;
    const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * tx;
    data[di + c] = top + (bot - top) * ty;
  }
}

/**
 * Remap pixels. `fn(x, y, nx, ny, out)` receives pixel coords and normalized
 * coordinates (center = 0, half the shorter side = 1) and writes source pixel
 * coordinates into out[0], out[1]. Setting out[0] = NaN clears the pixel.
 */
export function remap(data, w, h, fn) {
  const src = copyOf(data);
  const half = Math.min(w, h) / 2;
  const out = [0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5 - w / 2) / half;
      const ny = (y + 0.5 - h / 2) / half;
      fn(x, y, nx, ny, out);
      sampleBilinear(src, w, h, out[0], out[1], data, (y * w + x) * 4, true);
    }
  }
}

/** Shift red and blue channels along an angle. */
export function rgbShift(data, w, h, amount, angleDeg = 0) {
  const src = copyOf(data);
  const k = (amount * w) / 640 * 0.065;
  const a = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(a) * k;
  const dy = Math.sin(a) * k;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const rx = clamp(Math.round(x + dx), 0, w - 1);
      const ry = clamp(Math.round(y + dy), 0, h - 1);
      const bx = clamp(Math.round(x - dx), 0, w - 1);
      const by = clamp(Math.round(y - dy), 0, h - 1);
      data[i] = src[(ry * w + rx) * 4];
      data[i + 1] = src[i + 1];
      data[i + 2] = src[(by * w + bx) * 4 + 2];
    }
  }
}

export function grayscaleArray(data, w, h) {
  const out = new Float32Array(w * h);
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    out[j] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  return out;
}

/** Sobel edge magnitude from a grayscale array (0..255). */
export function edgeMap(gray, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const tl = gray[i - w - 1], tc = gray[i - w], tr = gray[i - w + 1];
      const ml = gray[i - 1], mr = gray[i + 1];
      const bl = gray[i + w - 1], bc = gray[i + w], br = gray[i + w + 1];
      const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      out[i] = Math.min(255, Math.hypot(gx, gy));
    }
  }
  return out;
}

export function boxBlurGray(gray, w, h, radius) {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += gray[y * w + clamp(k, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / win;
      const add = gray[y * w + clamp(x + r + 1, 0, w - 1)];
      const sub = gray[y * w + clamp(x - r, 0, w - 1)];
      sum += add - sub;
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[clamp(k, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      const add = tmp[clamp(y + r + 1, 0, h - 1) * w + x];
      const sub = tmp[clamp(y - r, 0, h - 1) * w + x];
      sum += add - sub;
    }
  }
  return out;
}

/** Interpolate a color from an array of [stop, r, g, b] entries. */
export function lutAt(stops, x) {
  const v = clamp(x, 0, 1);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (v >= a[0] && v <= b[0]) {
      const k = (v - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [lerp(a[1], b[1], k), lerp(a[2], b[2], k), lerp(a[3], b[3], k)];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

export const PALETTES = {
  thermal: [
    [0, 6, 4, 24],
    [0.22, 62, 12, 120],
    [0.42, 190, 28, 76],
    [0.62, 250, 98, 22],
    [0.8, 255, 200, 40],
    [1, 255, 255, 235],
  ],
  xray: [
    [0, 3, 8, 20],
    [0.35, 12, 62, 108],
    [0.7, 88, 186, 226],
    [1, 238, 252, 255],
  ],
  matrix: [
    [0, 2, 8, 5],
    [0.35, 8, 58, 24],
    [0.7, 36, 186, 82],
    [0.92, 150, 255, 170],
    [1, 235, 255, 236],
  ],
  comic: [
    [0, 8, 10, 26],
    [0.25, 44, 54, 148],
    [0.5, 38, 166, 214],
    [0.75, 250, 96, 112],
    [1, 255, 236, 170],
  ],
};

export function heartPath(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.32);
  ctx.bezierCurveTo(x, y, x - s * 0.6, y - s * 0.1, x - s * 0.6, y - s * 0.45);
  ctx.bezierCurveTo(x - s * 0.6, y - s * 0.85, x - s * 0.1, y - s * 0.85, x, y - s * 0.5);
  ctx.bezierCurveTo(x + s * 0.1, y - s * 0.85, x + s * 0.6, y - s * 0.85, x + s * 0.6, y - s * 0.45);
  ctx.bezierCurveTo(x + s * 0.6, y - s * 0.1, x, y, x, y + s * 0.32);
  ctx.closePath();
}

export function drawStar(ctx, x, y, r, points = 4, inner = 0.28) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const a = (i * Math.PI) / points - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * inner;
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

export function radialPulse(ctx, w, h, cx, cy, radius, stops) {
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  for (const [pos, color] of stops) g.addColorStop(pos, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

/** Deterministic color noise pass (film grain / static). */
export function noisePass(data, w, h, amount, seed, colored = false, grayBase = false) {
  const amp = amount * 1.9;
  const s = Math.floor(seed * 31);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (grayBase) {
        const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        data[i] = data[i + 1] = data[i + 2] = l;
      }
      const base = hash2(x * 1.13 + s, y * 1.71 + s * 0.37);
      if (colored) {
        data[i] += (hash2(x + s, y * 3.1) - 0.5) * amp;
        data[i + 1] += (hash2(x * 2.7, y + s * 1.3) - 0.5) * amp;
        data[i + 2] += (hash2(x * 1.9 + s * 2.1, y * 1.3) - 0.5) * amp;
      } else {
        const d = (base - 0.5) * amp;
        data[i] += d;
        data[i + 1] += d;
        data[i + 2] += d;
      }
    }
  }
}
