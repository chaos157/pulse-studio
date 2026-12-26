import { P, n, clamp, lerp, hash, hash2, copyOf, remap, grayscaleArray, edgeMap, glowOverlay, lutAt, boxBlurGray, sampleBilinear, getTmp } from './fx-core.js';

const TAU = Math.PI * 2;

function blurPx(v, w) {
  return `blur(${Math.max(0, v * (w / 640) * 0.22).toFixed(2)}px)`;
}

function radialRemap(data, w, h, fn) {
  remap(data, w, h, (x, y, nx, ny, out) => {
    const r = Math.hypot(nx, ny);
    if (r < 0.0001) {
      out[0] = x; out[1] = y; return;
    }
    const rs = fn(r);
    const half = Math.min(w, h) / 2;
    out[0] = w / 2 + (nx / r) * rs * half;
    out[1] = h / 2 + (ny / r) * rs * half;
  });
}

function smoothRange(a, b, x) {
  const t = clamp((x - a) / Math.max(1e-6, b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function hsvToRgb255(h, s, v) {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), u = v * (1 - (1 - f) * s);
  let r, g, b;
  switch (i % 6) {
    case 0: r = v; g = u; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = u; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = u; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
  return [r * 255, g * 255, b * 255];
}

function glowDisc(ctx, x, y, r, rgb, alpha) {
  if (alpha <= 0.001 || r <= 0.1) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  const c = `${rgb[0]},${rgb[1]},${rgb[2]}`;
  g.addColorStop(0, `rgba(${c},${alpha.toFixed(3)})`);
  g.addColorStop(0.6, `rgba(${c},${(alpha * 0.42).toFixed(3)})`);
  g.addColorStop(1, `rgba(${c},0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function flareStreak(ctx, cx, cy, angle, len, thick, rgb, alpha) {
  if (alpha <= 0.001 || len <= 0.1) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const c = `${rgb[0]},${rgb[1]},${rgb[2]}`;
  const g = ctx.createLinearGradient(-len, 0, len, 0);
  g.addColorStop(0, `rgba(${c},0)`);
  g.addColorStop(0.43, `rgba(${c},${(alpha * 0.5).toFixed(3)})`);
  g.addColorStop(0.5, `rgba(255,255,255,${alpha.toFixed(3)})`);
  g.addColorStop(0.57, `rgba(${c},${(alpha * 0.5).toFixed(3)})`);
  g.addColorStop(1, `rgba(${c},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(-len, -thick / 2, len * 2, thick);
  ctx.restore();
}

function lensFlareOverlay(ctx, w, h, p, t) {
  const bright = clamp(n(p, 'brightness', 72) / 100, 0, 1);
  if (bright <= 0.002) return;
  const size = clamp(n(p, 'size', 46) / 100, 0.05, 1.5);
  const cx = clamp(n(p, 'x', 68) / 100, 0, 1) * w;
  const cy = clamp(n(p, 'y', 30) / 100, 0, 1) * h;
  const ghosts = clamp(n(p, 'ghosts', 55) / 100, 0, 1);
  const flick = clamp(n(p, 'flicker', 18) / 100, 0, 1);
  const fb = 1 - flick * 0.35 * (0.5 + 0.5 * Math.sin(t * 21.3 + Math.sin(t * 6.1) * 2.2));
  const R = Math.max(10, size * h * 0.55);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const dx = w / 2 - cx, dy = h / 2 - cy;
  const gDefs = [
    [0.35, 0.18, [110, 190, 255], 0.5], [0.62, 0.11, [255, 150, 215], 0.42],
    [1.15, 0.24, [115, 255, 205], 0.32], [1.55, 0.12, [255, 195, 110], 0.48], [2.05, 0.2, [145, 165, 255], 0.36],
  ];
  for (let i = 0; i < gDefs.length; i++) {
    const gd = gDefs[i];
    glowDisc(ctx, cx + dx * gd[0], cy + dy * gd[0], R * gd[1] * (1 + 0.18 * Math.sin(t * 1.6 + i * 1.7)), gd[2], bright * ghosts * fb * gd[3]);
  }
  glowDisc(ctx, cx, cy, R * 2.1, [255, 205, 140], bright * fb * 0.38);
  glowDisc(ctx, cx, cy, R * 0.78, [255, 248, 225], bright * fb * 0.82);
  const ring = ctx.createRadialGradient(cx, cy, R * 1.1, cx, cy, R * 1.38);
  ring.addColorStop(0, 'rgba(255,200,140,0)');
  ring.addColorStop(0.5, `rgba(255,225,180,${(0.14 * bright * fb).toFixed(3)})`);
  ring.addColorStop(1, 'rgba(255,200,140,0)');
  ctx.fillStyle = ring;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 1.45, 0, TAU);
  ctx.fill();
  flareStreak(ctx, cx, cy, 0, R * 5.2, Math.max(1.4, R * 0.055), [170, 220, 255], bright * fb * 0.92);
  flareStreak(ctx, cx, cy, Math.PI / 2, R * 2.6, Math.max(1.1, R * 0.045), [255, 240, 210], bright * fb * 0.72);
  flareStreak(ctx, cx, cy, Math.PI / 4, R * 1.9, Math.max(1, R * 0.035), [255, 215, 175], bright * fb * 0.5);
  flareStreak(ctx, cx, cy, -Math.PI / 4, R * 1.9, Math.max(1, R * 0.035), [190, 225, 255], bright * fb * 0.5);
  ctx.restore();
}

function lightBurstOverlay(ctx, w, h, p, t) {
  const a = clamp(n(p, 'intensity', 70) / 100, 0, 1);
  if (a <= 0.002) return;
  const cx = clamp(n(p, 'x', 50) / 100, 0, 1) * w;
  const cy = clamp(n(p, 'y', 42) / 100, 0, 1) * h;
  const lenPct = clamp(n(p, 'length', 58) / 100, 0.1, 1.5);
  const rayWidth = clamp(n(p, 'width', 22) / 100, 0.02, 1);
  const speed = clamp(n(p, 'speed', 30), 0, 100) / 100;
  const twist = n(p, 'twist', 0) * Math.PI / 180;
  const maxLen = Math.hypot(w, h) * 0.75 * lenPct;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 22; i++) {
    const ang = (i / 22) * TAU + t * speed * 0.55 + twist + Math.sin(t * (0.7 + speed * 1.5) + i * 1.7) * 0.05;
    const len = maxLen * (0.55 + 0.45 * hash(i * 3.7 + 1.1));
    const spread = 0.018 + rayWidth * 0.075 * hash(i * 5.1 + 2.2);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, len);
    g.addColorStop(0, `rgba(255,250,232,${(0.55 * a).toFixed(3)})`);
    g.addColorStop(0.35, `rgba(255,214,150,${(0.26 * a).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,170,90,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang - spread) * len, cy + Math.sin(ang - spread) * len);
    ctx.lineTo(cx + Math.cos(ang + spread) * len, cy + Math.sin(ang + spread) * len);
    ctx.closePath();
    ctx.fill();
  }
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxLen * 0.45);
  core.addColorStop(0, `rgba(255,255,248,${(0.95 * a).toFixed(3)})`);
  core.addColorStop(0.25, `rgba(255,230,190,${(0.45 * a).toFixed(3)})`);
  core.addColorStop(1, 'rgba(255,180,110,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function spotlightOverlay(ctx, w, h, p) {
  const amt = clamp(n(p, 'intensity', 65) / 100, 0, 1);
  if (amt <= 0.002) return;
  const cx = clamp(n(p, 'x', 50) / 100, 0, 1) * w;
  const cy = clamp(n(p, 'y', 50) / 100, 0, 1) * h;
  const R = Math.max(16, clamp(n(p, 'radius', 46) / 100, 0.05, 1.5) * Math.max(w, h) * 0.7);
  const feather = clamp(n(p, 'feather', 55) / 100, 0.02, 1);
  const warm = clamp(n(p, 'warmth', 25) / 100, 0, 1);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1.15, 1);
  const dark = ctx.createRadialGradient(0, 0, R * (0.35 + feather * 0.5), 0, 0, R * (1.15 + feather * 0.9));
  dark.addColorStop(0, 'rgba(0,0,0,0)');
  dark.addColorStop(0.55, `rgba(0,0,0,${(0.28 * amt).toFixed(3)})`);
  dark.addColorStop(1, `rgba(0,0,0,${(0.72 * amt).toFixed(3)})`);
  ctx.fillStyle = dark;
  ctx.fillRect(-w * 2, -h * 3, w * 4, h * 6);
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.translate(cx, cy);
  ctx.scale(1.15, 1);
  const rC = Math.round(lerp(215, 255, warm));
  const gC = Math.round(lerp(235, 236, warm));
  const bC = Math.round(lerp(255, 196, warm));
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.15);
  light.addColorStop(0, `rgba(${rC},${gC},${bC},${(0.36 * amt).toFixed(3)})`);
  light.addColorStop(0.55, `rgba(${rC},${gC},${bC},${(0.14 * amt).toFixed(3)})`);
  light.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = light;
  ctx.fillRect(-w * 2, -h * 3, w * 4, h * 6);
  ctx.restore();
}

function leaveColorPost(data, p) {
  const target = clamp(n(p, 'hue', 28), 0, 360);
  const tol = (clamp(n(p, 'tolerance', 26), 0, 100) / 100) * 160 + 2;
  const soft = (clamp(n(p, 'softness', 45), 0, 100) / 100) * 140 + 1;
  const amt = clamp(n(p, 'amount', 100), 0, 100) / 100;
  if (amt <= 0.002) return;
  const src = copyOf(data);
  for (let i = 0; i < data.length; i += 4) {
    if (src[i + 3] < 4) continue;
    const r = src[i] / 255, g = src[i + 1] / 255, b = src[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (d <= 0.004) continue;
    let h;
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    const raw = Math.abs(h - target);
    const dist = Math.min(raw, 360 - raw);
    const keep = 1 - smoothRange(tol, tol + soft, dist);
    const sat = 1 - amt * (1 - keep);
    data[i] = clamp((l + (r - l) * sat) * 255, 0, 255);
    data[i + 1] = clamp((l + (g - l) * sat) * 255, 0, 255);
    data[i + 2] = clamp((l + (b - l) * sat) * 255, 0, 255);
  }
}

function photoFilterPost(data, p) {
  const temp = clamp(n(p, 'temperature', 42), -100, 100) / 100;
  const density = clamp(n(p, 'density', 55), 0, 100) / 100;
  const preserve = clamp(n(p, 'luminosity', 80), 0, 100) / 100;
  const tr = temp * 0.21 * density, tg = temp * 0.055 * density, tb = -temp * 0.19 * density;
  if (Math.abs(tr) + Math.abs(tg) + Math.abs(tb) < 0.0005) return;
  const src = copyOf(data);
  for (let i = 0; i < data.length; i += 4) {
    if (src[i + 3] < 4) continue;
    let r = src[i] / 255, g = src[i + 1] / 255, b = src[i + 2] / 255;
    const l0 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = clamp(r + tr * (0.35 + 0.65 * (1 - r)), 0, 1);
    g = clamp(g + tg * (0.35 + 0.65 * (1 - g)), 0, 1);
    b = clamp(b + tb * (0.35 + 0.65 * (1 - b)), 0, 1);
    const l1 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const fix = (l0 - l1) * preserve;
    data[i] = clamp((r + fix) * 255, 0, 255);
    data[i + 1] = clamp((g + fix) * 255, 0, 255);
    data[i + 2] = clamp((b + fix) * 255, 0, 255);
  }
}

function motionTilePost(data, p, t, w, h) {
  const ow = clamp(n(p, 'width', 50), 10, 100) / 100;
  const oh = clamp(n(p, 'height', 50), 10, 100) / 100;
  const sc = clamp(n(p, 'scale', 100), 25, 200) / 100;
  const tw = Math.max(8, w * ow * sc);
  const th = Math.max(8, h * oh * sc);
  const ox = (n(p, 'offsetX', 0) / 100) * w;
  const oy = (n(p, 'offsetY', 0) / 100) * h;
  const mirror = n(p, 'mirror', 1) >= 0.5;
  const wrap = (v) => {
    if (mirror) {
      let m = (((v + 0.5) % 2) + 2) % 2;
      if (m > 1) m = 2 - m;
      return m;
    }
    return (((v + 0.5) % 1) + 1) % 1;
  };
  remap(data, w, h, (x, y, nx, ny, out) => {
    const u = (x + 0.5 - w / 2 - ox) / tw;
    const v = (y + 0.5 - h / 2 - oy) / th;
    out[0] = wrap(u) * w;
    out[1] = wrap(v) * h;
  });
}

function coloramaPost(data, p, t) {
  const cycles = clamp(n(p, 'cycles', 3), 1, 8);
  const speed = clamp(n(p, 'speed', 35), 0, 100) / 100;
  const sat = clamp(n(p, 'saturation', 85), 0, 100) / 100;
  const amt = clamp(n(p, 'amount', 75), 0, 100) / 100;
  const phase = n(p, 'phase', 0) / 360;
  if (amt <= 0.002) return;
  const shift = t * speed * 0.8 + phase;
  const src = copyOf(data);
  for (let i = 0; i < data.length; i += 4) {
    if (src[i + 3] < 4) continue;
    const l = (0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]) / 255;
    const rgb = hsvToRgb255(shift + l * cycles, sat, 1);
    const val = 0.32 + 0.68 * l;
    data[i] = lerp(src[i], rgb[0] * val, amt);
    data[i + 1] = lerp(src[i + 1], rgb[1] * val, amt);
    data[i + 2] = lerp(src[i + 2], rgb[2] * val, amt);
  }
}

function vegasPost(data, p, t, w, h) {
  const width = clamp(n(p, 'width', 3), 1, 8);
  const intensity = clamp(n(p, 'intensity', 75), 0, 100) / 100;
  if (intensity <= 0.002) return;
  const speed = clamp(n(p, 'speed', 45), 0, 100) / 100;
  const length = clamp(n(p, 'length', 55), 10, 100);
  const detail = clamp(n(p, 'amount', 55), 0, 100) / 100;
  const src = copyOf(data);
  const gray = grayscaleArray(src, w, h);
  const edges = edgeMap(gray, w, h);
  const glow = boxBlurGray(edges, w, h, Math.max(1, Math.round(width * (w / 640) * 1.5)));
  const dashFreq = 0.6 + 6.5 * (1 - length / 100);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (src[i + 3] < 4) continue;
      const j = y * w + x;
      const e = clamp(edges[j] / 95, 0, 1);
      const gl = clamp(glow[j] / 60, 0, 1);
      if (e < 0.02 && gl < 0.02) continue;
      const flow = (x / w) * 2.2 + (y / h) * 1.7 - t * (0.35 + speed * 1.4);
      const dash = clamp(0.6 + 0.4 * Math.sin(flow * dashFreq * TAU), 0.12, 1);
      const light = clamp((e * detail * 1.15 + gl * (1 - detail * 0.45)) * intensity * dash, 0, 1);
      const hue = flow * 0.35 + t * 0.12 * speed + 0.55;
      const rgb = hsvToRgb255(hue, 0.85, 1);
      data[i] = 255 - (255 - src[i]) * (255 - rgb[0] * light) / 255;
      data[i + 1] = 255 - (255 - src[i + 1]) * (255 - rgb[1] * light) / 255;
            data[i + 2] = 255 - (255 - src[i + 2]) * (255 - rgb[2] * light) / 255;
    }
  }
}

function blackWhitePost(data, p) {
  const amt = clamp(n(p, 'amount', 100) / 100, 0, 1);
  if (amt <= 0.004) return;
  // Six colour-range sliders drive how strongly each hue family feeds the
  // grayscale mix (reds/yellows/magentas brighten warm, cyans/blues cool).
  const wr = (n(p, 'reds', 40) + n(p, 'yellows', 60) + n(p, 'magentas', 80)) / 100;
  const wg = (n(p, 'yellows', 60) + n(p, 'greens', 40) + n(p, 'cyans', 60)) / 100;
  const wb = (n(p, 'cyans', 60) + n(p, 'blues', 20) + n(p, 'magentas', 80)) / 100;
  const kr = 0.2126 * wr / 1.5, kg = 0.7152 * wg / 1.5, kb = 0.0722 * wb / 1.5;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 4) continue;
    const g = clamp(kr * data[i] + kg * data[i + 1] + kb * data[i + 2], 0, 255);
    data[i] = lerp(data[i], g, amt);
    data[i + 1] = lerp(data[i + 1], g, amt);
    data[i + 2] = lerp(data[i + 2], g, amt);
  }
}

function levelsPost(data, p) {
  const amt = clamp(n(p, 'amount', 100) / 100, 0, 1);
  if (amt <= 0.004) return;
  const ib = clamp(n(p, 'inputBlack', 0), 0, 99) / 100;
  const iw = Math.max(clamp(n(p, 'inputWhite', 100), 1, 100) / 100, ib + 0.01);
  const ob = clamp(n(p, 'outputBlack', 0), 0, 100) / 100;
  const ow = clamp(n(p, 'outputWhite', 100), 0, 100) / 100;
  const gamma = clamp(n(p, 'gamma', 1), 0.1, 3);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    const x = Math.pow(clamp((v / 255 - ib) / (iw - ib), 0, 1), 1 / gamma);
    lut[v] = lerp(v, (ob + x * (ow - ob)) * 255, amt);
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 4) continue;
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
}

function thresholdPost(data, p) {
  const amt = clamp(n(p, 'amount', 100) / 100, 0, 1);
  if (amt <= 0.004) return;
  const lv = clamp(n(p, 'level', 50), 0, 100) / 100;
  const soft = Math.max(0.004, (clamp(n(p, 'softness', 8), 0, 100) / 100) * 0.5);
  const lo = lv - soft, hi = lv + soft;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    lut[v] = lerp(v, smoothRange(lo, hi, v / 255) * 255, amt);
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 4) continue;
    const l = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    const out = lut[clamp(l, 0, 255)];
    data[i] = out; data[i + 1] = out; data[i + 2] = out;
  }
}

function repetilePost(data, p, w, h) {
  const cx = Math.max(1, Math.round(clamp(n(p, 'cellsX', 3), 1, 12)));
  const cy = Math.max(1, Math.round(clamp(n(p, 'cellsY', 3), 1, 12)));
  const mirror = clamp(Math.round(n(p, 'mirror', 3)), 0, 3);
  const offX = n(p, 'offsetX', 0) / 100;
  const offY = n(p, 'offsetY', 0) / 100;
  const scale = clamp(n(p, 'scale', 100) / 100, 0.4, 2);
  const foldUnit = (v) => { const m = ((v % 2) + 2) % 2; return m > 1 ? 2 - m : m; };
  const frac = (v) => ((v % 1) + 1) % 1;
  const fx = (mirror & 1) ? foldUnit : frac;
  const fy = (mirror & 2) ? foldUnit : frac;
  remap(data, w, h, (x, y, nx, ny, out) => {
    const u = fx(((x + 0.5) / w) * cx + offX * cx);
    const v = fy(((y + 0.5) / h) * cy + offY * cy);
    out[0] = clamp((u - 0.5) / scale + 0.5, 0, 1) * (w - 1);
    out[1] = clamp((v - 0.5) / scale + 0.5, 0, 1) * (h - 1);
  });
}

function roughenEdgesPost(data, p, t, w, h) {
  const amt = clamp(n(p, 'amount', 55) / 100, 0, 1);
  if (amt <= 0.004) return;
  // Only pixels inside the rough border band are touched, so full-frame clips
  // stay cheap; the noise tears the frame edge into an animated ragged matte.
  const rough = Math.max(1.5, amt * Math.min(w, h) * 0.11);
  const span = Math.min(rough, Math.floor(Math.min(w, h) / 2));
  const freq = 2.2 + (1 - clamp(n(p, 'scale', 28) / 100, 0, 1)) * 9;
  const tPhase = t * (clamp(n(p, 'speed', 15), 0, 100) / 100) * 1.6;
  const invW = freq / w, invH = freq / h;
  const vnoise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi * 12.9898 + yi * 78.233 + 3.7);
    const b = hash((xi + 1) * 12.9898 + yi * 78.233 + 3.7);
    const c = hash(xi * 12.9898 + (yi + 1) * 78.233 + 3.7);
    const d = hash((xi + 1) * 12.9898 + (yi + 1) * 78.233 + 3.7);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  for (let y = 0; y < h; y++) {
    const distY = Math.min(y, h - 1 - y);
    if (distY > span) continue;
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const distX = Math.min(x, w - 1 - x);
      if (distX > span) continue;
      const i = row + x * 4;
      if (data[i + 3] < 4) continue;
      const limit = Math.min(distX, distY) / rough;
      const cut = vnoise(x * invW + 7.3, y * invH + 13.1 + tPhase) * 0.95 + 0.04;
      if (limit >= cut) continue;
      const eat = smoothRange(0, 1, clamp((cut - limit) * 5, 0, 1));
      data[i + 3] = data[i + 3] * (1 - eat);
    }
  }
}

function waveWorldPost(data, p, t, w, h) {
  const amp = (clamp(n(p, 'height', 40), 0, 100) / 100) * Math.min(w, h) * 0.075;
  if (amp < 0.08) return;
  const wl = Math.max(8, (clamp(n(p, 'width', 45), 10, 100) / 100) * Math.min(w, h) * 0.85);
  const sp = (clamp(n(p, 'speed', 35), 0, 100) / 100) * 2.4;
  const turb = clamp(n(p, 'turbulence', 30), 0, 100) / 100;
  const k = TAU / wl;
  const invH = 1 / Math.max(1, h - 1);
  remap(data, w, h, (x, y, nx, ny, out) => {
    const persp = 0.3 + 0.7 * (y * invH);
    const w1 = Math.sin(x * k * 0.8 + t * sp + Math.sin(y * k * 0.55 - t * sp * 0.7) * turb * 2.3);
    const w2 = Math.cos(y * k * 1.1 - t * sp * 0.85 + Math.sin(x * k * 0.5 + t * sp * 0.55) * turb * 2.1);
    const w3 = Math.sin(x * k * 0.35 + t * sp * 0.6);
    out[0] = clamp(x + w1 * amp * 0.65 * persp, 0, w - 1);
    out[1] = clamp(y + (w2 * 0.7 + w3 * 0.3) * amp * persp, 0, h - 1);
  });
}

function rainfallOverlay(ctx, w, h, p, t) {
  const amt = clamp(n(p, 'amount', 55) / 100, 0, 1);
  const op = clamp(n(p, 'opacity', 55) / 100, 0, 1);
  if (amt <= 0.004 || op <= 0.004) return;
  const spd = 0.5 + (clamp(n(p, 'speed', 45), 0, 100) / 100) * 1.6;
  const wind = clamp(n(p, 'wind', 18), -100, 100) / 100;
  const len = (0.035 + (clamp(n(p, 'length', 35), 5, 100) / 100) * 0.12) * h;
  const count = Math.round(36 + amt * 140);
  const slant = wind * 0.5;
  const baseW = Math.max(1, (w / 640) * 1.25);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.lineCap = 'round';
  const wrapW = w + 160;
  const fallSpan = h + len * (1 + Math.abs(slant) * 1.6) + 12;
  for (let i = 0; i < count; i++) {
    const s1 = hash(i * 3.17 + 1.3), s2 = hash(i * 7.71 + 5.9), s3 = hash(i * 1.93 + 9.1);
    const scale = 0.7 + s3 * 0.6;
    const y = ((s2 * fallSpan + t * spd * scale * h * 1.15) % fallSpan) - len;
    const x = ((s1 * wrapW + y * slant * 1.15) % wrapW + wrapW) % wrapW - 80;
    const L = len * (0.55 + s3 * 0.85);
    const dx = slant * L;
    const a = op * (0.28 + 0.72 * s1);
    ctx.strokeStyle = `rgba(198,224,255,${(a * 0.55).toFixed(3)})`;
    ctx.lineWidth = baseW * (0.6 + s3 * 0.9);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + L);
    ctx.stroke();
    ctx.strokeStyle = `rgba(236,246,255,${(a * 0.8).toFixed(3)})`;
    ctx.lineWidth = baseW * (0.5 + s3 * 0.6);
    ctx.beginPath();
    ctx.moveTo(x + dx * 0.62, y + L * 0.62);
    ctx.lineTo(x + dx, y + L);
    ctx.stroke();
  }
  ctx.restore();
}

function snowfallOverlay(ctx, w, h, p, t) {
  const amt = clamp(n(p, 'amount', 50) / 100, 0, 1);
  const op = clamp(n(p, 'opacity', 80) / 100, 0, 1);
  if (amt <= 0.004 || op <= 0.004) return;
  const spd = 0.25 + (clamp(n(p, 'speed', 30), 0, 100) / 100) * 1.1;
  const wind = clamp(n(p, 'wind', 12), -100, 100) / 100;
  const sizeK = 0.6 + (clamp(n(p, 'size', 35), 1, 100) / 100) * 2.6;
  const count = Math.round(40 + amt * 150);
  const k = w / 640;
  const wrapW = w + 100;
  const fall = h + 28;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < count; i++) {
    const s1 = hash(i * 4.13 + 0.7), s2 = hash(i * 9.31 + 2.9), s3 = hash(i * 2.57 + 6.1);
    const depth = 0.35 + s3 * 0.9;
    const r = Math.max(0.7, (0.7 + s3 * sizeK) * k);
    const y = ((s2 * fall + t * spd * depth * h * 0.85) % fall) - 14;
    const sway = Math.sin(t * (0.7 + s1 * 1.4) + i * 1.7) * (6 + s3 * 16) * k;
    const x = ((s1 * wrapW + wind * (18 + s1 * 30) * k + sway + y * wind * 0.35) % wrapW + wrapW) % wrapW - 50;
    const a = op * (0.35 + 0.65 * s3) * (0.65 + 0.35 * depth);
    ctx.fillStyle = `rgba(240,247,255,${a.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    if (r > 1.6 * k) {
      ctx.fillStyle = `rgba(255,255,255,${(a * 0.35).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.5, 0, TAU);
      ctx.fill();
    }
  }
  ctx.restore();
}

function starBurstOverlay(ctx, w, h, p, t) {
  const a = clamp(n(p, 'brightness', 75) / 100, 0, 1);
  if (a <= 0.003) return;
  const cx = clamp(n(p, 'x', 50), 0, 100) / 100 * w;
  const cy = clamp(n(p, 'y', 45), 0, 100) / 100 * h;
  const rays = Math.max(4, Math.round(clamp(n(p, 'rays', 18), 4, 44)));
  const lenPct = clamp(n(p, 'length', 55), 5, 100) / 100;
  const widthK = clamp(n(p, 'width', 30), 5, 100) / 100;
  const twist = (clamp(n(p, 'twist', 35), 0, 100) / 100) * 0.9;
  const spin = t * (0.12 + (clamp(n(p, 'speed', 20), 0, 100) / 100) * 0.7);
  const maxLen = Math.hypot(w, h) * 0.62 * lenPct;
  const pulse = 0.86 + 0.14 * Math.sin(t * 3.1 + 0.8);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const bed = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxLen * 0.55);
  bed.addColorStop(0, `rgba(255,246,226,${(a * 0.55 * pulse).toFixed(3)})`);
  bed.addColorStop(0.35, `rgba(255,206,140,${(a * 0.2 * pulse).toFixed(3)})`);
  bed.addColorStop(1, 'rgba(255,170,90,0)');
  ctx.fillStyle = bed;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < rays; i++) {
    const baseA = (i / rays) * TAU + spin;
    const ang = baseA + twist * Math.sin(baseA * 2.0 + t * 0.9 + i * 0.7);
    const len = maxLen * (i % 2 === 0 ? 1 : 0.55) * (0.62 + 0.38 * hash(i * 2.7 + 3.1));
    const spread = 0.012 + widthK * 0.06 * (0.4 + hash(i * 5.3 + 1.9));
    const g = ctx.createLinearGradient(cx, cy, cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
    g.addColorStop(0, `rgba(255,250,236,${(a * 0.72 * pulse).toFixed(3)})`);
    g.addColorStop(0.45, `rgba(255,214,150,${(a * 0.24 * pulse).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,180,100,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang - spread) * len, cy + Math.sin(ang - spread) * len);
    ctx.lineTo(cx + Math.cos(ang + spread) * len, cy + Math.sin(ang + spread) * len);
    ctx.closePath();
    ctx.fill();
  }
  const coreR = Math.max(8, maxLen * 0.14);
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
  core.addColorStop(0, `rgba(255,255,250,${(a * pulse).toFixed(3)})`);
  core.addColorStop(0.4, `rgba(255,236,200,${(a * 0.55 * pulse).toFixed(3)})`);
  core.addColorStop(1, 'rgba(255,200,130,0)');
  ctx.fillStyle = core;
  ctx.beginPath(); ctx.arc(cx, cy, coreR, 0, TAU); ctx.fill();
  const dots = Math.min(14, Math.round(rays * 0.5));
  for (let i = 0; i < dots; i++) {
    const ang = (i / dots) * TAU - spin * 0.6 + hash(i + 8.2) * 0.4;
    const rr = maxLen * (0.35 + 0.3 * hash(i * 3.3 + 1.1));
    const dx = cx + Math.cos(ang) * rr, dy = cy + Math.sin(ang) * rr;
    const rad = Math.max(1.2, maxLen * 0.02 * (0.6 + hash(i * 1.7 + 4.2)));
    const tw = 0.55 + 0.45 * Math.sin(t * 4.3 + i * 2.1);
    const dg = ctx.createRadialGradient(dx, dy, 0, dx, dy, rad * 3);
    dg.addColorStop(0, `rgba(255,248,230,${(a * 0.8 * tw).toFixed(3)})`);
    dg.addColorStop(1, 'rgba(255,210,150,0)');
    ctx.fillStyle = dg;
    ctx.beginPath(); ctx.arc(dx, dy, rad * 3, 0, TAU); ctx.fill();
  }
  ctx.restore();
}

function lightningOverlay(ctx, w, h, p, t) {
  const amt = clamp(n(p, 'brightness', 80) / 100, 0, 1);
  if (amt <= 0.003) return;
  const ox = clamp(n(p, 'x', 50), 0, 100) / 100 * w;
  const oy = clamp(n(p, 'y', 12), 0, 100) / 100 * h;
  const ang = (n(p, 'angle', 80) * Math.PI) / 180;
  const len = (0.25 + (clamp(n(p, 'length', 62), 10, 100) / 100) * 0.85) * Math.hypot(w, h) * 0.82;
  const branches = clamp(n(p, 'branches', 45), 0, 100) / 100;
  const speed = clamp(n(p, 'speed', 30), 0, 100) / 100;
  const baseW = Math.max(1, (w / 640) * (1.0 + (clamp(n(p, 'width', 30), 5, 100) / 100) * 3.2));
  // A fresh bolt pattern several times a second gives the flicker of lightning.
  const beat = Math.floor(t * (5 + speed * 6));
  const jitter = (seed) => (hash(seed + beat * 13.37) - 0.5) * 2;
  const flash = 0.55 + 0.45 * (1 - ((t * (5 + speed * 6)) % 1));
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const px = -sa, py = ca;
  const segs = 16;
  const pts = [];
  const roll = Math.min(w, h) * 0.085;
  for (let i = 0; i <= segs; i++) {
    const k = i / segs;
    const off = (i === 0 || i === segs) ? 0 : (0.35 + 0.65 * Math.sin(Math.PI * k)) * jitter(i * 3.7 + 1.1) * roll;
    const along = len * k * (0.85 + 0.15 * jitter(i * 1.3 + 9.2));
    pts.push([ox + ca * along + px * off, oy + sa * along + py * off]);
  }
  const stroke = (points, width, style, alpha) => {
    ctx.strokeStyle = style;
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.stroke();
  };
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  stroke(pts, baseW * 7.5, 'rgb(86,128,255)', amt * flash * 0.2);
  stroke(pts, baseW * 3.6, 'rgb(120,180,255)', amt * flash * 0.42);
  stroke(pts, baseW * 1.2, 'rgb(235,244,255)', amt * flash * 0.95);
  const forkCount = Math.round(2 + branches * 6);
  const forkRoll = Math.min(w, h) * 0.035;
  for (let b = 0; b < forkCount; b++) {
    const startIdx = 2 + Math.floor(hash(b * 5.3 + beat * 0.7) * (segs - 4));
    const forkAng = ang + (b % 2 === 0 ? 1 : -1) * (0.35 + hash(b * 2.1 + 4.4) * 0.75);
    const flen = len * (0.14 + hash(b * 7.9 + 2.2) * 0.26);
    const fx = Math.cos(forkAng), fy = Math.sin(forkAng);
    const fpx = -fy, fpy = fx;
    const base = pts[startIdx];
    const fpts = [[base[0], base[1]]];
    const fsegs = 6;
    for (let i = 1; i <= fsegs; i++) {
      const k = i / fsegs;
      const off = i === fsegs ? 0 : jitter(b * 17.1 + i * 4.3 + 2.9) * forkRoll * Math.sin(Math.PI * k);
      fpts.push([base[0] + fx * flen * k + fpx * off, base[1] + fy * flen * k + fpy * off]);
    }
    const fa = amt * flash * (0.4 + 0.4 * hash(b * 3.3 + 6.6));
    stroke(fpts, baseW * 3.2, 'rgb(96,140,255)', fa * 0.35);
    stroke(fpts, baseW * 0.95, 'rgb(215,232,255)', fa * 0.85);
  }
  const glowR = Math.min(w, h) * 0.3;
  const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, glowR);
  g.addColorStop(0, `rgba(190,215,255,${(amt * flash * 0.28).toFixed(3)})`);
  g.addColorStop(1, 'rgba(90,130,255,0)');
  ctx.globalAlpha = 1;
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}


export const AE_EFFECTS = [
  {
    id: 'ae-gaussian', name: 'Gaussian Blur · AE', cat: 'ae',
    desc: 'Classic After Effects Gaussian Blur with adjustable softness.',
    params: [P('blur', 'Blurriness', 0, 100, 26, 1, ''), P('dimensions', 'Strength', 0, 100, 50, 1, '%')],
    filter: (p, t, { w = 640 } = {}) => blurPx(n(p, 'blur', 26) * (0.35 + n(p, 'dimensions', 50) / 100 * 1.3), w),
  },
  {
    id: 'ae-glow', previewOnly: true, name: 'Glow · AE', cat: 'ae',
    desc: 'Threshold-style highlight bloom with radius and intensity.',
    params: [P('intensity', 'Glow Intensity', 0, 100, 60, 1, '%'), P('radius', 'Glow Radius', 0, 100, 52, 1, ''), P('brightness', 'Highlight Boost', 0, 100, 45, 1, '%')],
    filter: (p) => `brightness(${(1 + n(p, 'brightness', 45) / 100 * 0.1).toFixed(3)}) contrast(1.08)`,
    overlay: (ctx, w, h, p) => glowOverlay(ctx, w, h, n(p, 'intensity', 60), n(p, 'radius', 52), { brightness: 1.34, saturate: 1.2 }),
  },
  {
    id: 'ae-drop-shadow', name: 'Drop Shadow · AE', cat: 'ae',
    desc: 'Offset, soft-edged shadow cast behind the layer.',
    params: [P('opacity', 'Opacity', 0, 100, 62, 1, '%'), P('distance', 'Distance', 0, 100, 35, 1, ''), P('softness', 'Softness', 0, 100, 40, 1, ''), P('direction', 'Direction', 0, 360, 45, 1, '°')],
    filter: (p, t, { w = 640 } = {}) => {
      const k = w / 640;
      const a = (n(p, 'direction', 45) * Math.PI) / 180;
      const dist = n(p, 'distance', 35) * k * 0.45;
      const dx = Math.cos(a) * dist;
      const dy = Math.sin(a) * dist;
      const blur = Math.max(0.1, n(p, 'softness', 40) * k * 0.35);
      return `drop-shadow(${dx.toFixed(2)}px ${dy.toFixed(2)}px ${blur.toFixed(2)}px rgba(0,0,0,${(n(p, 'opacity', 62) / 100).toFixed(3)}))`;
    },
  },
  {
    id: 'ae-stroke', previewOnly: true, name: 'Stroke Outline · AE', cat: 'ae',
    desc: 'Crisp contour lines drawn around edges in the layer.',
    params: [P('width', 'Stroke Width', 1, 10, 2, 1, ''), P('opacity', 'Opacity', 0, 100, 82, 1, '%')],
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const gray = grayscaleArray(src, w, h);
      const edges = edgeMap(gray, w, h);
      const width = n(p, 'width', 2);
      const opacity = n(p, 'opacity', 82) / 100;
      for (let j = 0, i = 0; j < edges.length; j++, i += 4) {
        const e = clamp((edges[j] / 110) * width * opacity, 0, 1);
        data[i] = clamp(lerp(src[i], 245, e), 0, 255);
        data[i + 1] = clamp(lerp(src[i + 1], 248, e), 0, 255);
        data[i + 2] = clamp(lerp(src[i + 2], 255, e), 0, 255);
      }
    },
  },
  {
    id: 'ae-exposure', previewOnly: true, name: 'Exposure · AE', cat: 'ae',
    desc: 'Photographic exposure, gamma and offset controls.',
    params: [P('exposure', 'Exposure', -100, 100, 22, 1, ''), P('gamma', 'Gamma', 40, 220, 100, 1, '%'), P('offset', 'Offset', -50, 50, 0, 1, '')],
    filter: (p) => {
      const e = n(p, 'exposure', 22) / 100;
      const off = n(p, 'offset', 0) / 100;
      return `brightness(${(1 + e * 0.55 + off * 0.25).toFixed(3)}) contrast(${(1 + off * 0.3).toFixed(3)})`;
    },
    post: (data, p) => {
      const g = clamp(n(p, 'gamma', 100) / 100, 0.4, 2.2);
      if (Math.abs(g - 1) < 0.01) return;
      const lut = new Uint8ClampedArray(256);
      for (let i = 0; i < 256; i++) lut[i] = Math.pow(i / 255, 1 / g) * 255;
      for (let i = 0; i < data.length; i += 4) {
        data[i] = lut[data[i]]; data[i + 1] = lut[data[i + 1]]; data[i + 2] = lut[data[i + 2]];
      }
    },
  },
  {
    id: 'ae-lumetri', name: 'Lumetri Look · AE', cat: 'ae',
    desc: 'Fast color grade with contrast, saturation and temperature.',
    params: [P('contrast', 'Contrast', -100, 100, 18, 1, ''), P('saturation', 'Saturation', -100, 100, 12, 1, ''), P('temperature', 'Temperature', -100, 100, 18, 1, '')],
    filter: (p) => {
      const c = 1 + n(p, 'contrast', 18) / 100 * 0.6;
      const s = Math.max(0, 1 + n(p, 'saturation', 12) / 100);
      const t = n(p, 'temperature', 18) / 100;
      return `contrast(${c.toFixed(3)}) saturate(${s.toFixed(3)}) sepia(${Math.max(0, t * 0.25).toFixed(3)}) hue-rotate(${(-t * 14).toFixed(1)}deg)`;
    },
  },
  {
    id: 'ae-fractal-noise', previewOnly: true, name: 'Fractal Noise · AE', cat: 'ae',
    desc: 'Procedural cloud turbulence blended into the layer.',
    params: [P('scale', 'Scale', 5, 100, 38, 1, '%'), P('complexity', 'Complexity', 1, 6, 3, 1, ''), P('amount', 'Blend', 0, 100, 52, 1, '%'), P('speed', 'Evolution Speed', 0, 100, 30, 1, '')],
    post: (data, p, t, w, h) => {
      const sc = 1 + (n(p, 'scale', 38) / 100) * 6;
      const oct = Math.max(1, Math.round(n(p, 'complexity', 3)));
      const amt = n(p, 'amount', 52) / 100;
      const sp = n(p, 'speed', 30) / 100;
      const src = copyOf(data);
      for (let y = 0, i = 0; y < h; y++) {
        const ny = (y / h) * sc;
        for (let x = 0; x < w; x++, i += 4) {
          if (src[i + 3] < 4) continue;
          const nx = (x / w) * sc;
          let noise = 0, amp = 0.55, freq = 1;
          for (let o = 0; o < oct; o++) {
            const a = Math.sin(nx * freq * 2.2 + Math.sin(ny * freq * 1.7 + t * sp * 1.4) * 1.3 + o * 1.7);
            const b = Math.cos(ny * freq * 1.9 + Math.sin(nx * freq * 1.3 - t * sp * 1.1) * 1.2 + o * 2.3);
            noise += (a * b * 0.5 + 0.5) * amp;
            amp *= 0.5;
            freq *= 2.05;
          }
          const nv = clamp(noise * 1.15, 0, 1);
          const m = (nv - 0.5) * 1.8;
          for (let c = 0; c < 3; c++) {
            const base = src[i + c];
            const lit = clamp(base + m * 150, 0, 255);
            data[i + c] = lerp(base, lit, amt);
          }
        }
      }
    },
  },
  {
    id: 'ae-turbulent-displace', previewOnly: true, name: 'Turbulent Displace · AE', cat: 'ae',
    desc: 'Organic turbulence pushes pixels around the frame.',
    params: [P('amount', 'Amount', 0, 100, 36, 1, ''), P('size', 'Size', 5, 100, 42, 1, '%'), P('evolution', 'Evolution', 0, 100, 40, 1, '')],
    post: (data, p, t, w, h) => {
      const amp = (n(p, 'amount', 36) / 100) * h * 0.075;
      const sc = 1.5 + (n(p, 'size', 42) / 100) * 7;
      const evo = n(p, 'evolution', 40) / 100;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const dx = Math.sin(ny * sc + t * evo * 2.1) * Math.cos(nx * sc * 1.4 - t * evo * 1.6);
        const dy = Math.sin(nx * sc * 2.2 + t * evo * 1.8 + 1.3) * Math.cos(ny * sc * 0.8 + t * evo * 1.2);
        out[0] = x + dx * amp;
        out[1] = y + dy * amp;
      });
    },
  },
  {
    id: 'ae-optics-compensation', previewOnly: true, name: 'Optics Compensation · AE', cat: 'ae',
    desc: 'Corrects or exaggerates barrel lens distortion.',
    params: [P('amount', 'Field of View', -80, 100, 48, 1, '%')],
    post: (data, p, t, w, h) => {
      const k = clamp(n(p, 'amount', 48) / 100, -0.8, 1.4);
      radialRemap(data, w, h, (r) => (k >= 0 ? r * (1 + k * (1 - Math.min(1, r))) : r * (1 + k * (1 - Math.min(1, r * r)))));
    },
  },
  {
    id: 'ae-polar-coordinates', previewOnly: true, name: 'Polar Coordinates · AE', cat: 'ae',
    desc: 'Radial polar projection wrapped into a rectangle.',
    params: [P('rotation', 'Rotation', 0, 360, 0, 1, '°'), P('zoom', 'Zoom', 0, 100, 44, 1, '%')],
    post: (data, p, t, w, h) => {
      const rot = (n(p, 'rotation', 0) * Math.PI) / 180;
      const zoom = 0.45 + (n(p, 'zoom', 44) / 100) * 0.55;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const r = Math.hypot(nx, ny);
        let ang = Math.atan2(ny, nx) + rot;
        ang = ((ang % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        out[0] = (ang / (Math.PI * 2)) * w * 1.15;
        out[1] = clamp(r * zoom, 0, 1.05) * h;
      });
    },
  },
  {
    id: 'ae-cc-light-sweep', previewOnly: true, name: 'CC Light Sweep · AE', cat: 'ae',
    desc: 'Moving specular band of light sweeping across the layer.',
    params: [P('intensity', 'Intensity', 0, 100, 68, 1, '%'), P('width', 'Width', 5, 100, 26, 1, '%'), P('speed', 'Speed', 0, 100, 42, 1, ''), P('direction', 'Direction', -60, 60, 28, 1, '°')],
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'intensity', 68) / 100;
      const bw = (n(p, 'width', 26) / 100) * w * 0.5;
      const sp = n(p, 'speed', 42) / 100;
      const phase = ((t * sp * 0.5) % 1.5) - 0.25;
      const cx = phase * (w + bw * 2) - bw;
      ctx.save();
      ctx.globalCompositeOperation = 'add';
      ctx.translate(cx, h / 2);
      ctx.rotate((n(p, 'direction', 28) * Math.PI) / 180);
      const g = ctx.createLinearGradient(-bw, 0, bw, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.45, `rgba(255,255,255,${(0.16 * a).toFixed(3)})`);
      g.addColorStop(0.5, `rgba(255,255,255,${(0.82 * a).toFixed(3)})`);
      g.addColorStop(0.55, `rgba(255,255,255,${(0.16 * a).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-bw, -(w + h) * 1.5, bw * 2, (w + h) * 3);
      ctx.restore();
    },
  },
  {
    id: 'ae-cc-light-rays', previewOnly: true, name: 'CC Light Rays · AE', cat: 'ae',
    desc: 'Radiating light rays with soft additive glow.',
    params: [P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('radius', 'Source X', 0, 100, 50, 1, '%'), P('y', 'Source Y', 0, 100, 30, 1, '%')],
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'intensity', 62) / 100;
      const cx = (n(p, 'radius', 50) / 100) * w;
      const cy = (n(p, 'y', 30) / 100) * h;
      const len = Math.hypot(w, h) * 0.65;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 16; i++) {
        const ang = (i / 16) * Math.PI * 2 + Math.sin(t * 0.4 + i) * 0.08;
        const spread = 0.035 + hash(i * 3.1) * 0.055;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(ang - spread) * len, cy + Math.sin(ang - spread) * len);
        ctx.lineTo(cx + Math.cos(ang + spread) * len, cy + Math.sin(ang + spread) * len);
        ctx.closePath();
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, len);
        g.addColorStop(0, `rgba(255,248,220,${(0.6 * a).toFixed(3)})`);
        g.addColorStop(0.55, `rgba(255,214,160,${(0.18 * a).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,190,120,0)');
        ctx.fillStyle = g;
        ctx.fill();
      }
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, len * 0.35);
      g.addColorStop(0, `rgba(255,250,235,${(0.8 * a).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,220,160,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'ae-cc-radial-blur', previewOnly: true, name: 'CC Radial Fast Blur · AE', cat: 'ae',
    desc: 'Fast zooming radial blur for dramatic speed effects.',
    params: [P('amount', 'Amount', 0, 100, 55, 1, '%'), P('center', 'Center Brightness', 0, 100, 40, 1, '%')],
    filter: (p) => `brightness(${(1 + n(p, 'center', 40) / 100 * 0.1).toFixed(3)}) contrast(1.05)`,
    post: (data, p, t, w, h) => {
      const k = clamp(n(p, 'amount', 55) / 100, 0, 1.4) * 0.2;
      const src = copyOf(data);
      const cx = w / 2, cy = h / 2;
      const steps = 8;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let r = 0, g = 0, b = 0, al = 0;
          for (let s = 0; s < steps; s++) {
            const sc = 1 - k * (s / (steps - 1));
            const sx = clamp(Math.round(cx + (x - cx) * sc), 0, w - 1);
            const sy = clamp(Math.round(cy + (y - cy) * sc), 0, h - 1);
            const j = (sy * w + sx) * 4;
            r += src[j]; g += src[j + 1]; b += src[j + 2]; al += src[j + 3];
          }
          const i = (y * w + x) * 4;
          data[i] = r / steps; data[i + 1] = g / steps; data[i + 2] = b / steps; data[i + 3] = al / steps;
        }
      }
    },
  },
  {
    id: 'ae-cc-vignette', previewOnly: true, name: 'CC Vignette · AE', cat: 'ae',
    desc: 'Soft dark spotlight falloff at the edges of the layer.',
    params: [P('amount', 'Amount', 0, 100, 62, 1, '%'), P('feather', 'Feather', 0, 100, 55, 1, '%')],
    overlay: (ctx, w, h, p) => {
      const amt = clamp(n(p, 'amount', 62) / 100, 0, 1);
      const feather = clamp(n(p, 'feather', 55) / 100, 0, 1);
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * (0.1 + feather * 0.35), w / 2, h / 2, Math.hypot(w, h) * 0.56);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.45, `rgba(0,0,0,${(0.2 * amt).toFixed(3)})`);
      g.addColorStop(1, `rgba(0,0,0,${(0.96 * amt).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  },
  {
    id: 'ae-cc-glass', previewOnly: true, name: 'CC Glass · AE', cat: 'ae',
    desc: 'Blocks of glassy refraction with specular streaks.',
    params: [P('refraction', 'Refraction', 0, 100, 52, 1, '%'), P('glare', 'Highlight', 0, 100, 56, 1, '%')],
    post: (data, p, t, w, h) => {
      const amt = (n(p, 'refraction', 52) / 100) * w * 0.03;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const bx = Math.floor((nx + 2) * 3.4);
        const by = Math.floor((ny + 2) * 3.4);
        const sx = (hash(bx * 4.1 + by * 9.7) - 0.5) * 2 * amt;
        const sy = (hash(bx * 6.3 + by * 3.1 + 3) - 0.5) * 2 * amt;
        out[0] = x + sx;
        out[1] = y + sy + Math.sin(nx * 10) * amt * 0.2;
      });
    },
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'glare', 56) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, `rgba(255,255,255,${(0.32 * a).toFixed(3)})`);
      g.addColorStop(0.18, 'rgba(255,255,255,0)');
      g.addColorStop(0.55, 'rgba(255,255,255,0)');
      g.addColorStop(0.68, `rgba(220,240,255,${(0.24 * a).toFixed(3)})`);
      g.addColorStop(0.76, 'rgba(255,255,255,0)');
      g.addColorStop(1, `rgba(255,255,255,${(0.16 * a).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'ae-shatter', previewOnly: true, name: 'Shatter · AE', cat: 'ae',
    desc: 'Slices the layer into flying shards with glass seams.',
    params: [P('pieces', 'Pieces', 3, 12, 6, 1, ''), P('offset', 'Offset', 0, 100, 38, 1, '%'), P('speed', 'Speed', 0, 100, 25, 1, '')],
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const cols = Math.max(2, Math.round(n(p, 'pieces', 6)));
      const rows = Math.max(2, Math.round(cols * (h / w) * 1.15));
      const cw = w / cols, ch = h / rows;
      const gap = n(p, 'offset', 38);
      const step = Math.floor(t * (1 + n(p, 'speed', 25) / 100 * 4));
      data.fill(0);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const id = r * 11.3 + c * 5.9;
          const dx = Math.round((hash(id + step * 2.3) - 0.5) * gap * cw * 0.14);
          const dy = Math.round((hash(id * 2.7 + step * 1.9) - 0.5) * gap * ch * 0.14);
          const x0 = Math.round(c * cw), y0 = Math.round(r * ch);
          const x1 = Math.round((c + 1) * cw), y1 = Math.round((r + 1) * ch);
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
              const sx = clamp(x + dx, 0, w - 1), sy = clamp(y + dy, 0, h - 1);
              const si = (sy * w + sx) * 4, di = (y * w + x) * 4;
              data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2]; data[di + 3] = src[si + 3];
            }
          }
        }
      }
    },
    overlay: (ctx, w, h, p) => {
      const cols = Math.max(2, Math.round(n(p, 'pieces', 6)));
      const rows = Math.max(2, Math.round(cols * (h / w) * 1.15));
      ctx.save();
      ctx.strokeStyle = 'rgba(235,245,255,0.2)';
      ctx.lineWidth = Math.max(1, w / 640);
      for (let r = 0; r < rows; r++) {
        ctx.beginPath(); ctx.moveTo(0, (r * h) / rows); ctx.lineTo(w, (r * h) / rows); ctx.stroke();
      }
      for (let c = 0; c < cols; c++) {
        ctx.beginPath(); ctx.moveTo((c * w) / cols, 0); ctx.lineTo((c * w) / cols, h); ctx.stroke();
      }
      ctx.restore();
    },
  },
  {
    id: 'ae-mosaic-blocks', previewOnly: true, name: 'Mosaic Blocks · AE', cat: 'ae',
    desc: 'Classic After Effects Mosaic with sharp square blocks.',
    params: [P('size', 'Horizontal Blocks', 2, 80, 20, 1, ''), P('aspect', 'Vertical Scale', 20, 200, 100, 1, '%')],
    post: (data, p, t, w, h) => {
      const block = Math.max(2, Math.round((n(p, 'size', 20) * w) / 640 * 1.9));
      const sy = Math.max(1, Math.round(block * (n(p, 'aspect', 100) / 100)));
      for (let by = 0; by < h; by += sy) {
        for (let bx = 0; bx < w; bx += block) {
          const si = (by * w + bx) * 4;
          const r = data[si], g = data[si + 1], b = data[si + 2], a = data[si + 3];
          for (let y = by; y < Math.min(h, by + sy); y++) {
            for (let x = bx; x < Math.min(w, bx + block); x++) {
              const i = (y * w + x) * 4;
              data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
            }
          }
        }
      }
    },
  },
  {
    id: 'ae-venetian-blinds', previewOnly: true, name: 'Venetian Blinds · AE', cat: 'ae',
    desc: 'Transition-style horizontal blinds cutting across the layer.',
    params: [P('width', 'Blind Width', 4, 80, 20, 1, '%'), P('opacity', 'Darkness', 0, 100, 66, 1, '%'), P('angle', 'Angle', -45, 45, 0, 1, '°')],
    overlay: (ctx, w, h, p) => {
      const slat = Math.max(2, (n(p, 'width', 20) / 100) * h * 0.12);
      const alpha = n(p, 'opacity', 66) / 100;
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate((n(p, 'angle', 0) * Math.PI) / 180);
      ctx.fillStyle = `rgba(3,5,10,${(alpha * 0.9).toFixed(3)})`;
      const span = Math.hypot(w, h);
      for (let y = -span / 2; y < span / 2; y += slat * 2) ctx.fillRect(-span / 2, y, span, slat);
      ctx.restore();
    },
  },
  {
    id: 'ae-tint', previewOnly: true, name: 'Tint · AE', cat: 'ae',
    desc: 'Maps luminance between deep navy and warm sand tones.',
    params: [P('amount', 'Amount', 0, 100, 80, 1, '%'), P('contrast', 'Contrast', 0, 100, 35, 1, '%')],
    post: (data, p, t, w, h) => {
      const s = clamp(n(p, 'amount', 80) / 100, 0, 1);
      const c = 0.75 + n(p, 'contrast', 35) / 100 * 0.7;
      const src = copyOf(data);
      for (let i = 0; i < data.length; i += 4) {
        let l = (0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]) / 255;
        l = clamp((l - 0.5) * c + 0.5, 0, 1);
        data[i] = lerp(src[i], lerp(10, 255, l), s);
        data[i + 1] = lerp(src[i + 1], lerp(27, 216, l), s);
        data[i + 2] = lerp(src[i + 2], lerp(47, 166, l), s);
      }
    },
  },
  {
    id: 'ae-lens-flare', previewOnly: true, name: 'Lens Flare · AE', cat: 'ae',
    desc: 'Animated lens flare with a hot core, anamorphic streaks and colored ghost reflections.',
    params: [
      P('brightness', 'Brightness', 0, 100, 72, 1, '%'), P('size', 'Flare Size', 10, 100, 46, 1, '%'),
      P('x', 'Light X', 0, 100, 68, 1, '%'), P('y', 'Light Y', 0, 100, 30, 1, '%'),
      P('ghosts', 'Ghosts', 0, 100, 55, 1, '%'), P('flicker', 'Flicker', 0, 100, 18, 1, ''),
    ],
    overlay: (ctx, w, h, p, t) => lensFlareOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae-cc-light-burst', previewOnly: true, name: 'CC Light Burst 2.5 · AE', cat: 'ae',
    desc: 'Explosive radial light burst with rotating rays, hot core and adjustable ray width.',
    params: [
      P('intensity', 'Intensity', 0, 100, 70, 1, '%'), P('length', 'Ray Length', 10, 100, 58, 1, '%'),
      P('width', 'Ray Width', 2, 100, 22, 1, '%'), P('x', 'Center X', 0, 100, 50, 1, '%'),
      P('y', 'Center Y', 0, 100, 42, 1, '%'), P('speed', 'Rotation Speed', 0, 100, 30, 1, ''),
      P('twist', 'Angle Offset', 0, 360, 0, 1, '°'),
    ],
    overlay: (ctx, w, h, p, t) => lightBurstOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae-cc-spotlight', previewOnly: true, name: 'CC Spotlight · AE', cat: 'ae',
    desc: 'Theatrical spotlight pool that dims the surroundings and lights the chosen area.',
    params: [
      P('intensity', 'Intensity', 0, 100, 65, 1, '%'), P('radius', 'Spot Size', 10, 100, 46, 1, '%'),
      P('feather', 'Feather', 0, 100, 55, 1, '%'), P('x', 'Center X', 0, 100, 50, 1, '%'),
      P('y', 'Center Y', 0, 100, 50, 1, '%'), P('warmth', 'Warmth', 0, 100, 25, 1, '%'),
    ],
    overlay: (ctx, w, h, p) => spotlightOverlay(ctx, w, h, p),
  },
  {
    id: 'ae-leave-color', previewOnly: true, name: 'Leave Color · AE', cat: 'ae',
    desc: 'Keeps one chosen hue in full color and desaturates everything else around it.',
    params: [
      P('hue', 'Keep Hue', 0, 360, 28, 1, '°'), P('tolerance', 'Tolerance', 0, 100, 26, 1, '%'),
      P('softness', 'Softness', 0, 100, 45, 1, '%'), P('amount', 'Desaturate Others', 0, 100, 100, 1, '%'),
    ],
    post: (data, p) => leaveColorPost(data, p),
  },
  {
    id: 'ae-photo-filter', name: 'Photo Filter · AE', cat: 'ae',
    desc: 'Warming or cooling photographic filter with density and luminosity preservation.',
    params: [
      P('temperature', 'Warming / Cooling', -100, 100, 42, 1, ''), P('density', 'Density', 0, 100, 55, 1, '%'),
      P('luminosity', 'Preserve Luminosity', 0, 100, 80, 1, '%'),
    ],
    post: (data, p) => photoFilterPost(data, p),
  },
  {
    id: 'ae-motion-tile', previewOnly: true, name: 'Motion Tile · AE', cat: 'ae',
    desc: 'Repeats the layer in a grid of smaller tiles with mirrored seams and offset controls.',
    params: [
      P('width', 'Output Width', 10, 100, 50, 1, '%'), P('height', 'Output Height', 10, 100, 50, 1, '%'),
      P('scale', 'Tile Scale', 25, 200, 100, 1, '%'), P('offsetX', 'Tile Offset X', -50, 50, 0, 1, '%'),
      P('offsetY', 'Tile Offset Y', -50, 50, 0, 1, '%'), P('mirror', 'Mirror Edges (0 / 1)', 0, 1, 1, 1, ''),
    ],
    post: (data, p, t, w, h) => motionTilePost(data, p, t, w, h),
  },
  {
    id: 'ae-colorama', previewOnly: true, name: 'Colorama · AE', cat: 'ae',
    desc: 'Cycling rainbow color map driven by the brightness of the image, with animated flow.',
    params: [
      P('cycles', 'Color Cycles', 1, 8, 3, 1, ''), P('speed', 'Cycle Speed', 0, 100, 35, 1, ''),
      P('saturation', 'Saturation', 0, 100, 85, 1, '%'), P('amount', 'Blend', 0, 100, 75, 1, '%'),
      P('phase', 'Phase', 0, 360, 0, 1, '°'),
    ],
    post: (data, p, t, w, h) => coloramaPost(data, p, t, w, h),
  },
  {
    id: 'ae-vegas', previewOnly: true, name: 'Vegas · AE', cat: 'ae',
    desc: 'Animated neon marquee lines that trace the edges of the layer with flowing color dashes.',
    params: [
      P('width', 'Glow Width', 1, 8, 3, 1, 'px'), P('intensity', 'Intensity', 0, 100, 75, 1, '%'),
      P('speed', 'Flow Speed', 0, 100, 45, 1, ''), P('length', 'Dash Length', 10, 100, 55, 1, '%'),
      P('amount', 'Edge Detail', 0, 100, 55, 1, '%'),
    ],
    post: (data, p, t, w, h) => vegasPost(data, p, t, w, h),
  },
  {
    id: 'ae-color-balance', previewOnly: true, name: 'Color Balance · AE', cat: 'ae',
    desc: 'Shadow, midtone and highlight colour balancing with independent red, green and blue tonal ranges.',
    params: [
      P('shadowRed', 'Shadows Red', -100, 100, 0, 1, ''), P('shadowBlue', 'Shadows Blue', -100, 100, 0, 1, ''),
      P('midGreen', 'Midtones Green', -100, 100, 0, 1, ''), P('highRed', 'Highlights Red', -100, 100, 8, 1, ''),
      P('highBlue', 'Highlights Blue', -100, 100, -6, 1, ''), P('preserve', 'Preserve Luminosity', 0, 100, 75, 1, '%'),
    ],
    post: (data, p, w, h) => {
      void w; void h;
      const sr = n(p, 'shadowRed', 0) / 100, sb = n(p, 'shadowBlue', 0) / 100, mg = n(p, 'midGreen', 0) / 100;
      const hr = n(p, 'highRed', 8) / 100, hb = n(p, 'highBlue', -6) / 100, pres = n(p, 'preserve', 75) / 100;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 4) continue;
        const r0 = data[i], g0 = data[i + 1], b0 = data[i + 2];
        const l = clamp((0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0) / 255, 0, 1);
        const ws = (1 - l) * (1 - l), wm = 4 * l * (1 - l), wh = l * l;
        let r = r0 + ws * sr * 82 + wh * hr * 82;
        let g = g0 + wm * mg * 70;
        let b = b0 + ws * sb * 82 + wh * hb * 82;
        if (pres > 0.01) {
          const l1 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const k = (l * 255 - l1) * pres;
          r += k; g += k; b += k;
        }
        data[i] = clamp(r, 0, 255); data[i + 1] = clamp(g, 0, 255); data[i + 2] = clamp(b, 0, 255);
      }
    },
  },
  {
    id: 'ae-soft-vignette', previewOnly: true, name: 'Soft Vignette · AE', cat: 'ae',
    desc: 'Elliptical, feathered vignette with movable centre, size, feather curve and soft edge roll-off.',
    params: [
      P('amount', 'Amount', 0, 100, 56, 1, '%'), P('size', 'Size', 20, 140, 78, 1, '%'),
      P('feather', 'Feather', 0, 100, 62, 1, '%'), P('softness', 'Softness', 0, 100, 50, 1, '%'),
      P('x', 'Centre X', 0, 100, 50, 1, '%'), P('y', 'Centre Y', 0, 100, 50, 1, '%'),
    ],
    overlay: (ctx, w, h, p) => {
      const amt = clamp(n(p, 'amount', 56) / 100, 0, 1);
      if (amt <= 0.004) return;
      const size = clamp(n(p, 'size', 78) / 100, 0.1, 1.6);
      const feather = clamp(n(p, 'feather', 62) / 100, 0.02, 1);
      const soft = clamp(n(p, 'softness', 50) / 100, 0, 1);
      const rx = w * 0.72 * size, ry = h * 0.72 * size;
      const inner = Math.max(0.02, 1 - feather);
      ctx.save();
      ctx.translate((n(p, 'x', 50) / 100) * w, (n(p, 'y', 50) / 100) * h);
      ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0, 0, inner * 0.25, 0, 0, 1.36);
      const mid = inner + (1 - inner) * lerp(0.35, 0.68, soft);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(inner * 0.98, 'rgba(0,0,0,0)');
      g.addColorStop(clamp(mid, 0, 0.95), `rgba(0,0,0,${(amt * 0.28).toFixed(3)})`);
      g.addColorStop(1, `rgba(0,0,0,${amt.toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(-3, -3, 6, 6);
      ctx.restore();
    },
  },
  {
    id: 'ae-chromatic-echo', previewOnly: true, name: 'Chromatic Echo · AE', cat: 'ae',
    desc: 'Spectral RGB echo trails: red and blue channels split along an angle with stacked decaying echoes.',
    params: [
      P('distance', 'Echo Distance', 0, 100, 20, 1, '%'), P('echoes', 'Echoes', 1, 8, 3, 1, ''),
      P('angle', 'Angle', 0, 360, 18, 1, '°'), P('falloff', 'Falloff', 0, 100, 62, 1, '%'),
      P('shift', 'Spectral Twist', 0, 100, 18, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const dist = (n(p, 'distance', 20) / 100) * (w / 640) * 26;
      if (dist <= 0.05) return;
      const echoes = Math.max(1, Math.round(n(p, 'echoes', 3)));
      const ang = (n(p, 'angle', 18) + Math.sin(t * 0.7) * n(p, 'shift', 18) * 0.6) * Math.PI / 180;
      const fall = clamp(n(p, 'falloff', 62) / 100, 0, 0.95);
      const dx = Math.cos(ang), dy = Math.sin(ang);
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          if (src[di + 3] < 4) continue;
          let rs = 0, bs = 0, ws = 0;
          for (let k = 1; k <= echoes; k++) {
            const wgt = Math.pow(1 - Math.min(0.95, (k - 1) / (echoes + 1) * fall), 1.2);
            sampleBilinear(src, w, h, x + dx * dist * k, y + dy * dist * k, data, di, true);
            rs += data[di] * wgt;
            sampleBilinear(src, w, h, x - dx * dist * k, y - dy * dist * k, data, di, true);
            bs += data[di + 2] * wgt;
            ws += wgt;
          }
          data[di] = clamp(rs / Math.max(0.001, ws), 0, 255);
          data[di + 1] = src[di + 1];
          data[di + 2] = clamp(bs / Math.max(0.001, ws), 0, 255);
          data[di + 3] = src[di + 3];
        }
      }
    },
  },
  {
    id: 'ae-radial-shadow', previewOnly: true, name: 'Radial Shadow · AE', cat: 'ae',
    desc: 'Soft cast shadow behind the layer silhouette with distance, angle, softness and opacity controls.',
    params: [
      P('opacity', 'Opacity', 0, 100, 62, 1, '%'), P('softness', 'Softness', 0, 100, 40, 1, '%'),
      P('distance', 'Distance', 0, 100, 18, 1, '%'), P('angle', 'Angle', 0, 360, 135, 1, '°'),
      P('spread', 'Spread', 0, 100, 35, 1, '%'),
    ],
    overlay: (ctx, w, h, p) => {
      const op = clamp(n(p, 'opacity', 62) / 100, 0, 1);
      if (op <= 0.004) return;
      const soft = clamp(n(p, 'softness', 40) / 100, 0, 1);
      const dist = (n(p, 'distance', 18) / 100) * Math.max(w, h) * 0.16;
      const ang = (n(p, 'angle', 135) * Math.PI) / 180;
      const spread = clamp(n(p, 'spread', 35) / 100, 0, 1);
      const snap = getTmp(w, h, 1);
      snap.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
      ctx.save();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.shadowColor = `rgba(0,0,0,${op.toFixed(3)})`;
      ctx.shadowBlur = Math.max(0.5, soft * Math.min(w, h) * 0.09);
      ctx.shadowOffsetX = Math.cos(ang) * (dist + spread * Math.min(w, h) * 0.025);
      ctx.shadowOffsetY = Math.sin(ang) * (dist + spread * Math.min(w, h) * 0.025);
      ctx.drawImage(snap, 0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'ae-mosaic', previewOnly: true, name: 'Mosaic · AE', cat: 'ae',
    desc: 'Crisp square-tile mosaic with adjustable horizontal and vertical tile counts plus tile gaps.',
    params: [
      P('horizontal', 'Horizontal Tiles', 2, 80, 16, 1, ''), P('vertical', 'Vertical Tiles', 2, 60, 10, 1, ''),
      P('gap', 'Tile Gap', 0, 100, 12, 1, '%'), P('mirror', 'Mirror Tiles 0 / 1', 0, 1, 0, 1, ''),
    ],
    post: (data, p, t, w, h) => {
      const cols = Math.max(2, Math.round(n(p, 'horizontal', 16)));
      const rows = Math.max(2, Math.round(n(p, 'vertical', 10)));
      const gap = clamp(n(p, 'gap', 12) / 100, 0, 1);
      const mirror = n(p, 'mirror', 0) >= 0.5;
      const src = copyOf(data);
      const bw = w / cols, bh = h / rows;
      for (let ry = 0; ry < rows; ry++) {
        for (let cx = 0; cx < cols; cx++) {
          const x0 = Math.round(cx * bw), x1 = Math.round((cx + 1) * bw);
          const y0 = Math.round(ry * bh), y1 = Math.round((ry + 1) * bh);
          const sx = mirror && (cx + ry) % 2 ? (cols - 1 - cx + 0.5) * bw : (cx + 0.5) * bw;
          const sy = mirror && ry % 2 ? (rows - 1 - ry + 0.5) * bh : (ry + 0.5) * bh;
          const gapPx = gap * Math.min(bw, bh) * 0.18;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const di = (y * w + x) * 4;
              if (gapPx > 0.2 && (x - x0 < gapPx || x1 - 1 - x < gapPx || y - y0 < gapPx || y1 - 1 - y < gapPx)) {
                data[di] = 4; data[di + 1] = 5; data[di + 2] = 8; data[di + 3] = src[di + 3] > 0 ? Math.max(src[di + 3], 128) : src[di + 3];
              } else {
                sampleBilinear(src, w, h, sx, sy, data, di, true);
              }
            }
          }
        }
      }
    },
  },
  {
    id: 'ae-find-edges', previewOnly: true, name: 'Find Edges · AE', cat: 'ae',
    desc: 'Sobel edge detection that turns the layer into glowing sketch lines with invert, gain and blend controls.',
    params: [
      P('gain', 'Edge Gain', 10, 300, 100, 1, '%'), P('invert', 'Invert 0 / 1', 0, 1, 0, 1, ''),
      P('blend', 'Blend with Original', 0, 100, 100, 1, '%'), P('softness', 'Line Softness', 0, 100, 20, 1, '%'),
      P('color', 'Edge Boost', 0, 100, 30, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const gain = n(p, 'gain', 100) / 100;
      const invert = n(p, 'invert', 0) >= 0.5;
      const blend = clamp(n(p, 'blend', 100) / 100, 0, 1);
      const soft = clamp(n(p, 'softness', 20) / 100, 0, 1);
      const boost = clamp(n(p, 'color', 30) / 100, 0, 1);
      const gray = grayscaleArray(data, w, h);
      const edges = edgeMap(gray, w, h);
      const blur = soft > 0.02 ? boxBlurGray(edges, w, h, Math.max(1, Math.round(soft * Math.min(w, h) * 0.008))) : null;
      const map = blur || edges;
      const gainN = gain * (1 + soft * 1.6);
      for (let i = 0, j = 0; i < data.length; i += 4, j++) {
        if (data[i + 3] < 4) continue;
        let l = clamp(map[j] * gainN, 0, 255);
        if (invert) l = 255 - l;
        const r = lerp(data[i], l * (1 + boost * 0.18), blend);
        const g = lerp(data[i + 1], l, blend);
        const b = lerp(data[i + 2], l * (1 + boost * 0.55), blend);
        data[i] = clamp(r, 0, 255); data[i + 1] = clamp(g, 0, 255); data[i + 2] = clamp(b, 0, 255);
      }
    },
  },
  {
    id: 'ae-bulge', name: 'Bulge · AE', cat: 'ae', previewOnly: true,
    desc: 'Radial lens bulge that magnifies (or pinches) the center of the layer with adjustable radius and center point.',
    params: [
      P('amount', 'Bulge Amount', -100, 100, 55, 1, '%'), P('radius', 'Radius', 10, 100, 42, 1, '%'),
      P('centerX', 'Center X', 0, 100, 50, 1, '%'), P('centerY', 'Center Y', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = n(p, 'amount', 55) / 100;
      if (Math.abs(amt) < 0.004) return;
      const cx = (n(p, 'centerX', 50) / 100) * w, cy = (n(p, 'centerY', 50) / 100) * h;
      const rad = Math.max(0.04, (n(p, 'radius', 42) / 100) * 1.15);
      const half = Math.min(w, h) / 2;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const dx = (x - cx) / half, dy = (y - cy) / half;
        const r = Math.hypot(dx, dy);
        const s = 1 - amt * 0.62 * Math.exp(-(r * r) / (rad * rad));
        out[0] = clamp(cx + dx * s * half, 0, w - 1);
        out[1] = clamp(cy + dy * s * half, 0, h - 1);
      });
    },
  },
  {
    id: 'ae-twirl', name: 'Twirl · AE', cat: 'ae', previewOnly: true,
    desc: 'Swirls the layer around a center point with a smooth radial falloff — great for transitions and dreamy motion.',
    params: [
      P('angle', 'Twirl Angle', -720, 720, 120, 1, '°'), P('radius', 'Radius', 10, 100, 48, 1, '%'),
      P('centerX', 'Center X', 0, 100, 50, 1, '%'), P('centerY', 'Center Y', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const twist = (n(p, 'angle', 120) * Math.PI) / 180;
      if (Math.abs(twist) < 0.002) return;
      const cx = (n(p, 'centerX', 50) / 100) * w, cy = (n(p, 'centerY', 50) / 100) * h;
      const rad = Math.max(0.04, (n(p, 'radius', 48) / 100) * 1.2);
      const half = Math.min(w, h) / 2;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const dx = (x - cx) / half, dy = (y - cy) / half;
        const r = Math.hypot(dx, dy);
        const a = twist * Math.exp(-(r * r) / (rad * rad));
        const ca = Math.cos(a), sa = Math.sin(a);
        out[0] = clamp(cx + (dx * ca - dy * sa) * half, 0, w - 1);
        out[1] = clamp(cy + (dx * sa + dy * ca) * half, 0, h - 1);
      });
    },
  },
  {
    id: 'ae-scatter', name: 'Scatter · AE', cat: 'ae', previewOnly: true,
    desc: 'Shatters pixels into scattered grain by randomly displacing each pixel inside a radius — adds a hand-drawn, dissolved look.',
    params: [
      P('amount', 'Scatter', 1, 40, 6, 1, 'px'),
      P('speed', 'Animation Speed', 0, 100, 16, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const r = Math.max(0, n(p, 'amount', 6) * (w / 640) * 1.6);
      if (r < 0.05) return;
      const seed = Math.floor(t * (n(p, 'speed', 16) / 100) * 24);
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          if (src[di + 3] < 4) continue;
          const h1 = hash2(x * 0.137 + seed * 3.17 + 1.3, y * 0.211 + seed * 1.71 + 5.2);
          const h2 = hash2(x * 0.071 + 11.4, y * 0.163 + seed * 2.23 + 3.9);
          const ang = h1 * TAU;
          const dist = Math.sqrt(h2) * r;
          sampleBilinear(src, w, h, x + Math.cos(ang) * dist, y + Math.sin(ang) * dist, data, di, true);
        }
      }
    },
  },
  {
    id: 'ae-minimax', name: 'Minimax · AE', cat: 'ae', previewOnly: true,
    desc: 'Erode (darken) or dilate (brighten) the layer with a circular channel radius — thickens or thins edges, text and mattes.',
    params: [
      P('radius', 'Channel Radius', 1, 8, 2, 1, 'px'), P('mode', 'Erode 0 / Dilate 1', 0, 1, 1, 1, ''),
      P('amount', 'Amount', 0, 100, 100, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const r = Math.max(1, Math.round(n(p, 'radius', 2) * (w / 640) * 2));
      const amt = clamp(n(p, 'amount', 100) / 100, 0, 1);
      if (amt < 0.004) return;
      const dilate = n(p, 'mode', 1) >= 0.5;
      const src = copyOf(data);
      const tmp = new Uint8ClampedArray(src.length);
      const step = Math.max(1, Math.ceil(r / 2));
      const pick = (a, b) => (dilate ? (a > b ? a : b) : (a < b ? a : b));
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          let r0 = src[i], g0 = src[i + 1], b0 = src[i + 2];
          for (let k = -r; k <= r; k += step) {
            const xx = clamp(x + k, 0, w - 1);
            const j = (y * w + xx) * 4;
            if (src[j + 3] < 8) continue;
            r0 = pick(r0, src[j]); g0 = pick(g0, src[j + 1]); b0 = pick(b0, src[j + 2]);
          }
          tmp[i] = r0; tmp[i + 1] = g0; tmp[i + 2] = b0; tmp[i + 3] = src[i + 3];
        }
      }
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) { data[i + 3] = src[i + 3]; continue; }
          let r0 = tmp[i], g0 = tmp[i + 1], b0 = tmp[i + 2];
          for (let k = -r; k <= r; k += step) {
            const yy = clamp(y + k, 0, h - 1);
            const j = (yy * w + x) * 4;
            if (tmp[j + 3] < 8) continue;
            r0 = pick(r0, tmp[j]); g0 = pick(g0, tmp[j + 1]); b0 = pick(b0, tmp[j + 2]);
          }
          data[i] = lerp(src[i], r0, amt);
          data[i + 1] = lerp(src[i + 1], g0, amt);
          data[i + 2] = lerp(src[i + 2], b0, amt);
          data[i + 3] = Math.max(src[i + 3], tmp[i + 3]);
        }
      }
    },
  },
  {
    id: 'ae-add-grain', name: 'Add Grain · AE', cat: 'ae', previewOnly: true,
    desc: 'Animated film grain with size, colour and speed controls, added over the layer like the After Effects grain effect.',
    params: [
      P('amount', 'Grain Amount', 0, 100, 24, 1, '%'), P('size', 'Grain Size', 1, 6, 1, 1, 'px'),
      P('speed', 'Animation Speed', 0, 100, 35, 1, '%'), P('colored', 'Coloured 0 / 1', 0, 1, 0, 1, ''),
    ],
    post: (data, p, t, w, h) => {
      const amt = n(p, 'amount', 24) / 100;
      if (amt <= 0.004) return;
      const size = Math.max(1, Math.round(n(p, 'size', 1)));
      const colored = n(p, 'colored', 0) >= 0.5;
      const frame = Math.floor(t * (n(p, 'speed', 35) / 100) * 24);
      const strength = amt * 95;
      for (let y = 0; y < h; y++) {
        const by = Math.floor(y / size);
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 4) continue;
          const bx = Math.floor(x / size);
          const n1 = hash2(bx * 1.31 + frame * 0.73 + 7.1, by * 1.17 + frame * 0.31 + 2.7) - 0.5;
          if (colored) {
            const n2 = hash2(bx * 2.03 + 3.3, by * 1.57 + frame * 0.47 + 9.4) - 0.5;
            const n3 = hash2(bx * 0.89 + 5.1, by * 2.11 + frame * 0.61 + 1.9) - 0.5;
            data[i] = clamp(data[i] + n1 * strength, 0, 255);
            data[i + 1] = clamp(data[i + 1] + n2 * strength, 0, 255);
            data[i + 2] = clamp(data[i + 2] + n3 * strength, 0, 255);
          } else {
            const g = n1 * strength;
            data[i] = clamp(data[i] + g, 0, 255);
            data[i + 1] = clamp(data[i + 1] + g, 0, 255);
            data[i + 2] = clamp(data[i + 2] + g, 0, 255);
          }
        }
      }
    },
  },
  {
    id: 'ae-gradient-ramp', name: 'Gradient Ramp · AE', cat: 'ae', previewOnly: true,
    desc: 'Maps layer luminance through a four-stop colour ramp (shadows, mids, highlights) with blend amount.',
    params: [
      { key: 'c1', label: 'Shadow Colour', type: 'color', def: '#0b1026' },
      { key: 'c2', label: 'Low-Mid Colour', type: 'color', def: '#3b2f7a' },
      { key: 'c3', label: 'High-Mid Colour', type: 'color', def: '#ff7a59' },
      { key: 'c4', label: 'Highlight Colour', type: 'color', def: '#ffe8b0' },
      P('amount', 'Blend with Original', 0, 100, 85, 1, '%'), P('contrast', 'Contrast', 0, 100, 45, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const hx = (hex, fb) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '')); if (!m) return fb; const v = parseInt(m[1], 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; };
      const stops = [hx(p && p.c1, [11, 16, 38]), hx(p && p.c2, [59, 47, 122]), hx(p && p.c3, [255, 122, 89]), hx(p && p.c4, [255, 232, 176])];
      const amt = clamp(n(p, 'amount', 85) / 100, 0, 1);
      const con = 0.7 + (n(p, 'contrast', 45) / 100) * 1.1;
      const src = copyOf(data);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 4) continue;
        const l = clamp(((0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]) / 255 - 0.5) * con + 0.5, 0, 1);
        const pos = l * 3;
        const seg = Math.min(2, Math.floor(pos));
        const k = pos - seg;
        const c0 = stops[seg], c1 = stops[seg + 1];
        data[i] = lerp(src[i], lerp(c0[0], c1[0], k), amt);
        data[i + 1] = lerp(src[i + 1], lerp(c0[1], c1[1], k), amt);
        data[i + 2] = lerp(src[i + 2], lerp(c0[2], c1[2], k), amt);
      }
    },
  },
  {
    id: 'ae-offset', name: 'Offset · AE', cat: 'ae', previewOnly: true,
    desc: 'Shifts the layer horizontally and vertically; wrap turns the image into a seamless repeating tile, otherwise edges stay transparent.',
    params: [
      P('shiftX', 'Shift X', -100, 100, 0, 1, '%'), P('shiftY', 'Shift Y', -100, 100, 0, 1, '%'),
      P('wrap', 'Wrap 1 / Transparent 0', 0, 1, 1, 1, ''),
    ],
    post: (data, p, t, w, h) => {
      const dx = (n(p, 'shiftX', 0) / 100) * w, dy = (n(p, 'shiftY', 0) / 100) * h;
      if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
      const wrap = n(p, 'wrap', 1) >= 0.5;
      remap(data, w, h, (x, y, nx, ny, out) => {
        let sx = x - dx, sy = y - dy;
        if (wrap) {
          sx = ((sx % w) + w) % w;
          sy = ((sy % h) + h) % h;
          out[0] = Math.min(w - 0.001, sx); out[1] = Math.min(h - 0.001, sy);
        } else {
          out[0] = sx; out[1] = sy;
        }
      });
    },
  },
  {
    id: 'ae-mirror', name: 'Mirror · AE', cat: 'ae', previewOnly: true,
    desc: 'Reflects one side of the layer across a movable axis to build symmetrical compositions.',
    params: [
      P('mode', 'Reflection (0 L→R · 1 R→L · 2 T→B · 3 B→T)', 0, 3, 0, 1, ''),
      P('center', 'Reflection Center', 0, 100, 50, 1, '%'), P('blend', 'Mirror Blend', 0, 100, 100, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const mode = clamp(Math.round(n(p, 'mode', 0)), 0, 3);
      const center = n(p, 'center', 50) / 100;
      const amt = clamp(n(p, 'blend', 100) / 100, 0, 1);
      if (amt <= 0.004) return;
      const src = copyOf(data);
      const horizontal = mode < 2;
      const axis = center * (horizontal ? w : h);
      const tmpPx = new Uint8ClampedArray(4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          let sx = x, sy = y, reflect = false;
          if (mode === 0 && x > axis) { sx = 2 * axis - x; reflect = true; }
          else if (mode === 1 && x < axis) { sx = 2 * axis - x; reflect = true; }
          else if (mode === 2 && y > axis) { sy = 2 * axis - y; reflect = true; }
          else if (mode === 3 && y < axis) { sy = 2 * axis - y; reflect = true; }
          if (!reflect) continue;
          sampleBilinear(src, w, h, sx, sy, tmpPx, 0, true);
          for (let c = 0; c < 4; c++) data[di + c] = lerp(src[di + c], tmpPx[c], amt);
        }
      }
    },
  },
  {
    id: 'ae-threshold', name: 'Threshold · AE', cat: 'ae', previewOnly: true,
    desc: 'Cuts brightness into pure black and white around a level, with softness and amount for a stamped, high-contrast graphic look.',
    params: [
      P('level', 'Level', 0, 100, 50, 1, '%'), P('softness', 'Softness', 0, 100, 8, 1, '%'),
      P('amount', 'Amount', 0, 100, 100, 1, '%'),
    ],
    post: (data, p) => thresholdPost(data, p),
  },
  {
    id: 'ae-levels', name: 'Levels · AE', cat: 'ae',
    desc: 'Input and output black/white points plus midtone gamma for precise tonal control. Approximated in MP4 export.',
    params: [
      P('inputBlack', 'Input Black', 0, 100, 0, 1, '%'), P('inputWhite', 'Input White', 1, 100, 100, 1, '%'),
      P('gamma', 'Gamma', 0.1, 3, 1, 0.05, ''), P('outputBlack', 'Output Black', 0, 100, 0, 1, '%'),
      P('outputWhite', 'Output White', 0, 100, 100, 1, '%'), P('amount', 'Amount', 0, 100, 100, 1, '%'),
    ],
    post: (data, p) => levelsPost(data, p),
  },
  {
    id: 'ae-black-white', name: 'Black & White · AE', cat: 'ae',
    desc: 'Colour-range grayscale mix: six sliders (reds, yellows, greens, cyans, blues, magentas) decide how bright each colour becomes. Approximated in MP4 export.',
    params: [
      P('reds', 'Reds', 0, 200, 40, 1, '%'), P('yellows', 'Yellows', 0, 200, 60, 1, '%'),
      P('greens', 'Greens', 0, 200, 40, 1, '%'), P('cyans', 'Cyans', 0, 200, 60, 1, '%'),
      P('blues', 'Blues', 0, 200, 20, 1, '%'), P('magentas', 'Magentas', 0, 200, 80, 1, '%'),
      P('amount', 'Amount', 0, 100, 100, 1, '%'),
    ],
    post: (data, p) => blackWhitePost(data, p),
  },
  {
    id: 'ae-cc-rainfall', name: 'CC Rainfall · AE', cat: 'ae', previewOnly: true,
    desc: 'Falling rain streaks with speed, wind slant, streak length, density and brightness controls.',
    params: [
      P('amount', 'Density', 0, 100, 55, 1, '%'), P('speed', 'Speed', 0, 100, 45, 1, '%'),
      P('wind', 'Wind', -100, 100, 18, 1, '%'), P('length', 'Streak Length', 5, 100, 35, 1, '%'),
      P('opacity', 'Opacity', 0, 100, 55, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => rainfallOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae-cc-snowfall', name: 'CC Snowfall · AE', cat: 'ae', previewOnly: true,
    desc: 'Drifting snowflakes with depth parallax, sway, wind, flake size, density and opacity controls.',
    params: [
      P('amount', 'Density', 0, 100, 50, 1, '%'), P('speed', 'Speed', 0, 100, 30, 1, '%'),
      P('wind', 'Wind', -100, 100, 12, 1, '%'), P('size', 'Flake Size', 1, 100, 35, 1, '%'),
      P('opacity', 'Opacity', 0, 100, 80, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => snowfallOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae-cc-star-burst', name: 'CC Star Burst · AE', cat: 'ae', previewOnly: true,
    desc: 'Radial star of light rays with curved fan twist, pulsing core, twinkling sparkle ring and movable center.',
    params: [
      P('x', 'Center X', 0, 100, 50, 1, '%'), P('y', 'Center Y', 0, 100, 45, 1, '%'),
      P('rays', 'Rays', 4, 44, 18, 1, ''), P('length', 'Ray Length', 5, 100, 55, 1, '%'),
      P('width', 'Ray Width', 5, 100, 30, 1, '%'), P('twist', 'Twist', 0, 100, 35, 1, '%'),
      P('brightness', 'Brightness', 0, 100, 75, 1, '%'), P('speed', 'Rotation Speed', 0, 100, 20, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => starBurstOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae-cc-repetile', name: 'CC Repetile · AE', cat: 'ae', previewOnly: true,
    desc: 'Repeats the picture across a grid of cells with optional horizontal/vertical mirroring, offsets and tile scale.',
    params: [
      P('cellsX', 'Cells Horizontal', 1, 12, 3, 1, ''), P('cellsY', 'Cells Vertical', 1, 12, 3, 1, ''),
      P('mirror', 'Mirror (0 none · 1 H · 2 V · 3 HV)', 0, 3, 3, 1, ''),
      P('offsetX', 'Offset X', -100, 100, 0, 1, '%'), P('offsetY', 'Offset Y', -100, 100, 0, 1, '%'),
      P('scale', 'Tile Scale', 40, 200, 100, 1, '%'),
    ],
    post: (data, p, t, w, h) => repetilePost(data, p, w, h),
  },
  {
    id: 'ae-roughen-edges', name: 'Roughen Edges · AE', cat: 'ae', previewOnly: true,
    desc: 'Tears the layer border into an animated ragged matte using noise, like burnt paper or a rough cutout edge.',
    params: [
      P('amount', 'Border Roughness', 0, 100, 55, 1, '%'), P('scale', 'Noise Scale', 2, 100, 28, 1, '%'),
      P('speed', 'Boil Speed', 0, 100, 15, 1, '%'),
    ],
    post: (data, p, t, w, h) => roughenEdgesPost(data, p, t, w, h),
  },
  {
    id: 'ae-wave-world', name: 'Wave World · AE', cat: 'ae', previewOnly: true,
    desc: 'Liquid surface refraction with wave height, width, speed and turbulence; distortion grows stronger toward the bottom.',
    params: [
      P('height', 'Wave Height', 0, 100, 40, 1, '%'), P('width', 'Wave Width', 10, 100, 45, 1, '%'),
      P('speed', 'Speed', 0, 100, 35, 1, '%'), P('turbulence', 'Turbulence', 0, 100, 30, 1, '%'),
    ],
    post: (data, p, t, w, h) => waveWorldPost(data, p, t, w, h),
  },
  {
    id: 'ae-cc-lightning', name: 'CC Lightning · AE', cat: 'ae', previewOnly: true,
    desc: 'Flickering blue-white lightning bolt with branching forks, glow passes and origin, angle, length and branch controls.',
    params: [
      P('x', 'Origin X', 0, 100, 50, 1, '%'), P('y', 'Origin Y', 0, 100, 12, 1, '%'),
      P('angle', 'Direction', 0, 360, 80, 1, '°'), P('length', 'Length', 10, 100, 62, 1, '%'),
      P('branches', 'Branches', 0, 100, 45, 1, '%'), P('width', 'Bolt Width', 5, 100, 30, 1, '%'),
      P('speed', 'Flicker Speed', 0, 100, 30, 1, '%'), P('brightness', 'Brightness', 0, 100, 80, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => lightningOverlay(ctx, w, h, p, t),
  },

  /* ---------------- Extended AE pack (Beta 0.1.1) ---------------- */
  {
    id: 'ae3-cc-toner', name: 'CC Toner · AE', cat: 'ae', previewOnly: true,
    desc: 'Maps the picture onto three tones: dark, mid and light colours. The classic After Effects duotone / tritone look.',
    params: [
      { key: 'darkColor', label: 'Dark Tone', type: 'color', def: '#0a1030' },
      { key: 'midColor', label: 'Mid Tone', type: 'color', def: '#e25b2a' },
      { key: 'lightColor', label: 'Light Tone', type: 'color', def: '#fff2c8' },
      P('amount', 'Amount', 0, 100, 100, 1, '%'), P('contrast', 'Contrast', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 100) / 100, 0, 1);
      if (amt <= 0.005) return;
      const con = 0.7 + (clamp(n(p, 'contrast', 50), 0, 100) / 100) * 1.0;
      const d = hexRgb(p && p.darkColor, [10, 16, 48]);
      const m = hexRgb(p && p.midColor, [226, 91, 42]);
      const l = hexRgb(p && p.lightColor, [255, 242, 200]);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 4) continue;
        const lum = clamp(((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255 - 0.5) * con + 0.5, 0, 1);
        let a, b, k;
        if (lum < 0.5) { a = d; b = m; k = lum * 2; } else { a = m; b = l; k = (lum - 0.5) * 2; }
        const rr = a[0] + (b[0] - a[0]) * k, gg = a[1] + (b[1] - a[1]) * k, bb = a[2] + (b[2] - a[2]) * k;
        data[i] = data[i] * (1 - amt) + rr * amt;
        data[i + 1] = data[i + 1] * (1 - amt) + gg * amt;
        data[i + 2] = data[i + 2] * (1 - amt) + bb * amt;
      }
    },
  },
  {
    id: 'ae3-cc-page-turn', name: 'CC Page Turn · AE', cat: 'ae', previewOnly: true,
    desc: 'Curls the layer away from any corner like a turning magazine page: a folded flap, cast shadow and a blank paper back.',
    params: [
      P('progress', 'Progress', 0, 100, 45, 1, '%'), P('corner', 'Corner 0 TL · 1 TR · 2 BL · 3 BR', 0, 3, 3, 1, ''),
      P('shadow', 'Cast Shadow', 0, 100, 55, 1, '%'), P('shine', 'Curl Shine', 0, 100, 45, 1, '%'),
      { key: 'backColor', label: 'Paper Back', type: 'color', def: '#f4f0e6' },
    ],
    post: (data, p, t, w, h) => pageTurnPost(data, p, w, h),
  },
  {
    id: 'ae3-cc-ball-action', name: 'CC Ball Action · AE', cat: 'ae', previewOnly: true,
    desc: 'Rebuilds the picture out of shaded spheres sampled from the image, with grid count, ball size, scatter and lighting controls.',
    params: [
      P('grid', 'Grid Columns', 4, 60, 22, 1, ''), P('size', 'Ball Size', 20, 150, 100, 1, '%'),
      P('scatter', 'Scatter', 0, 100, 20, 1, '%'), P('shading', 'Shading', 0, 100, 65, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => ballActionOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae3-cc-bubbles', name: 'CC Bubbles · AE', cat: 'ae', previewOnly: true,
    desc: 'Rising transparent bubbles that magnify the picture inside them, with density, size, speed, refraction and opacity controls.',
    params: [
      P('density', 'Density', 0, 100, 45, 1, '%'), P('size', 'Bubble Size', 5, 100, 45, 1, '%'),
      P('speed', 'Rise Speed', 0, 100, 35, 1, '%'), P('refraction', 'Refraction', 0, 100, 55, 1, '%'),
      P('opacity', 'Opacity', 0, 100, 60, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => bubblesOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae3-cc-force-motion-blur', name: 'CC Force Motion Blur · AE', cat: 'ae', previewOnly: true,
    desc: 'Strong directional motion blur along any angle with shutter length and sample quality, like the AE Force Motion Blur effect.',
    params: [
      P('angle', 'Direction', 0, 360, 0, 1, '°'), P('shutter', 'Shutter Length', 0, 100, 50, 1, '%'),
      P('samples', 'Samples', 2, 24, 10, 1, ''),
    ],
    post: (data, p, t, w, h) => forceMotionBlurPost(data, p, w, h),
  },
  {
    id: 'ae3-cc-image-wipe', name: 'CC Image Wipe · AE', cat: 'ae', previewOnly: true,
    desc: 'Wipes the layer in or out along any angle with soft feathered edges. The wiped-away part turns transparent so lower tracks show through.',
    params: [
      P('progress', 'Progress', 0, 100, 50, 1, '%'), P('angle', 'Angle', 0, 360, 0, 1, '°'),
      P('feather', 'Feather', 0, 100, 15, 1, '%'),
    ],
    post: (data, p, t, w, h) => imageWipePost(data, p, w, h),
  },
  {
    id: 'ae3-four-color-gradient', name: '4-Color Gradient · AE', cat: 'ae', previewOnly: true,
    desc: 'Blends four corner colours over the layer with soft radial falloff, global opacity and optional slow drift animation.',
    params: [
      { key: 'cTL', label: 'Top Left', type: 'color', def: '#ff3b4e' },
      { key: 'cTR', label: 'Top Right', type: 'color', def: '#ffb347' },
      { key: 'cBL', label: 'Bottom Left', type: 'color', def: '#2e8bff' },
      { key: 'cBR', label: 'Bottom Right', type: 'color', def: '#39e6a8' },
      P('opacity', 'Opacity', 0, 100, 55, 1, '%'), P('drift', 'Drift', 0, 100, 0, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => fourColorGradientOverlay(ctx, w, h, p, t),
  },
  {
    id: 'ae3-ellipse', name: 'Ellipse · AE', cat: 'ae', previewOnly: true,
    desc: 'Draws a soft-edged ellipse ring, filled disc or outline frame over the layer with position, size, thickness, colour and softness.',
    params: [
      P('x', 'Center X', 0, 100, 50, 1, '%'), P('y', 'Center Y', 0, 100, 50, 1, '%'),
      P('width', 'Width', 2, 200, 55, 1, '%'), P('height', 'Height', 2, 200, 35, 1, '%'),
      P('thickness', 'Outline Width', 0, 100, 9, 1, '%'), P('fill', 'Fill Opacity', 0, 100, 0, 1, '%'),
      P('softness', 'Softness', 0, 100, 8, 1, '%'), P('rotation', 'Rotation', -180, 180, 0, 1, '°'),
      { key: 'color', label: 'Colour', type: 'color', def: '#ffffff' }, P('opacity', 'Opacity', 0, 100, 90, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => ellipseOverlay(ctx, w, h, p, t),
  },
];

/* ---------------- Extended AE helpers ---------------- */

function hexRgb(hex, fb) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return fb;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function pageTurnPost(data, p, w, h) {
  const prog = clamp(n(p, 'progress', 45) / 100, 0, 1);
  if (prog <= 0.002) return;
  const corner = Math.round(clamp(n(p, 'corner', 3), 0, 3));
  const shadow = clamp(n(p, 'shadow', 55) / 100, 0, 1);
  const shine = clamp(n(p, 'shine', 45) / 100, 0, 1);
  const bg = hexRgb(p && p.backColor, [244, 240, 230]);
  const dirs = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
  let [nx, ny] = dirs[corner];
  const nl = Math.hypot(nx, ny);
  nx /= nl; ny /= nl;
  const ox = nx > 0 ? 0 : w, oy = ny > 0 ? 0 : h;
  const diag = Math.hypot(w, h);
  const d = (1 - prog) * diag; // fold distance from the opposite corner
  const flapStart = 2 * d - diag; // outer edge of the folded flap
  const shadowW = Math.max(1, shadow * 0.14 * diag);
  const src = copyOf(data);
  const tmp = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const pv = (x + 0.5 - ox) * nx + (y + 0.5 - oy) * ny;
      const s = pv - d;
      if (s >= 0) {
        // Corner area the page has left: blank paper back with a soft roll shade.
        const shade = 1 - 0.22 * shine * clamp(s / Math.max(1, diag * 0.35), 0, 1);
        data[i] = bg[0] * shade; data[i + 1] = bg[1] * shade; data[i + 2] = bg[2] * shade; data[i + 3] = src[i + 3];
      } else if (pv > flapStart) {
        // Folded flap: the lifted part mirrored across the fold line.
        sampleBilinear(src, w, h, x - 2 * s * nx, y - 2 * s * ny, tmp, 0, true);
        const edge = clamp((pv - flapStart) / Math.max(1e-6, d - flapStart), 0, 1);
        const shade = 0.58 + 0.42 * edge + 0.18 * shine * Math.sin(edge * Math.PI);
        data[i] = clamp(tmp[0] * shade + bg[0] * 0.18, 0, 255);
        data[i + 1] = clamp(tmp[1] * shade + bg[1] * 0.18, 0, 255);
        data[i + 2] = clamp(tmp[2] * shade + bg[2] * 0.18, 0, 255);
        data[i + 3] = tmp[3];
      } else {
        // Flat page: soft cast shadow just outside the flap edge.
        const gap = flapStart - pv;
        if (gap < shadowW) {
          const k = 1 - shadow * 0.5 * (1 - gap / shadowW);
          data[i] = src[i] * k; data[i + 1] = src[i + 1] * k; data[i + 2] = src[i + 2] * k;
        }
      }
    }
  }
}

function ballActionOverlay(ctx, w, h, p, t) {
  const grid = Math.max(4, Math.round(clamp(n(p, 'grid', 22), 4, 60)));
  const size = clamp(n(p, 'size', 100), 20, 150) / 100;
  const scatter = clamp(n(p, 'scatter', 20), 0, 100) / 100;
  const shade = clamp(n(p, 'shading', 65), 0, 100) / 100;
  const cols = grid;
  const rows = Math.max(3, Math.round((grid * h) / w));
  const cw = w / cols, ch = h / rows;
  const r = Math.min(cw, ch) * 0.5 * size;
  const snap = getTmp(w, h, 1);
  const sc = snap.getContext('2d', { willReadFrequently: true });
  sc.drawImage(ctx.canvas, 0, 0, w, h);
  let src;
  try { src = sc.getImageData(0, 0, w, h).data; } catch (_) { return; }
  ctx.save();
  ctx.fillStyle = '#05070b';
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  for (let ry = 0; ry < rows; ry++) {
    for (let cx = 0; cx < cols; cx++) {
      const sx = Math.min(w - 1, Math.floor(((cx + 0.5) / cols) * w));
      const sy = Math.min(h - 1, Math.floor(((ry + 0.5) / rows) * h));
      const i = (sy * w + sx) * 4;
      const R = src[i], G = src[i + 1], B = src[i + 2];
      const jx = (hash(cx * 7.1 + ry * 3.3 + 1.7) - 0.5) * scatter * cw * 0.7;
      const jy = (hash(ry * 5.7 + cx * 1.9 + 4.2) - 0.5) * scatter * ch * 0.7;
      const px = (cx + 0.5) * cw + jx;
      const py = (ry + 0.5) * ch + jy;
      const rr = Math.max(1, r * (0.75 + 0.5 * hash(cx * 2.3 + ry * 9.1 + 7.7)));
      const g = ctx.createRadialGradient(px - rr * 0.35, py - rr * 0.35, rr * 0.08, px, py, rr);
      const hi = (c) => Math.min(255, Math.round(c + (255 - c) * 0.55 * shade));
      const lo = (c) => Math.round(c * (1 - 0.82 * shade));
      g.addColorStop(0, `rgb(${hi(R)},${hi(G)},${hi(B)})`);
      g.addColorStop(0.55, `rgb(${R},${G},${B})`);
      g.addColorStop(1, `rgb(${lo(R)},${lo(G)},${lo(B)})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, rr, 0, TAU);
      ctx.fill();
    }
  }
  ctx.restore();
}

function bubblesOverlay(ctx, w, h, p, t) {
  const density = clamp(n(p, 'density', 45), 0, 100) / 100;
  const size = clamp(n(p, 'size', 45), 5, 100) / 100;
  const speed = clamp(n(p, 'speed', 35), 0, 100) / 100;
  const refr = clamp(n(p, 'refraction', 55), 0, 100) / 100;
  const op = clamp(n(p, 'opacity', 60), 0, 100) / 100;
  const count = Math.max(1, Math.round(4 + density * 26));
  const snap = getTmp(w, h, 1);
  snap.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
  const minSide = Math.min(w, h);
  ctx.save();
  ctx.filter = 'none';
  for (let i = 0; i < count; i++) {
    const base = hash(i * 13.7 + 2.1);
    const r = (0.025 + base * 0.09 * (0.4 + size * 1.4)) * minSide;
    const period = 1 + hash(i * 5.3 + 9.1) * 0.8;
    const phase = (hash(i * 3.1 + 4.4) + t * speed * 0.06 * period) % 1;
    const x = (hash(i * 7.9 + 1.3) * 1.2 - 0.1) * w + Math.sin(t * 0.9 + i * 1.7) * r * 0.6;
    const y = h + r - phase * (h + r * 2);
    // Refracted picture inside the bubble.
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.clip();
    const k = 1 + refr * 0.55;
    ctx.translate(x, y);
    ctx.scale(k, k);
    ctx.drawImage(snap, -x, -y, w, h);
    ctx.restore();
    // Sphere shading, rim and highlight.
    ctx.save();
    ctx.globalAlpha = op;
    const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.12)');
    g.addColorStop(0.72, 'rgba(190,230,255,0.05)');
    g.addColorStop(0.92, 'rgba(255,255,255,0.4)');
    g.addColorStop(1, 'rgba(255,255,255,0.06)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = Math.max(1, r * 0.06);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x - r * 0.32, y - r * 0.32, r * 0.2, 0, TAU);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function forceMotionBlurPost(data, p, w, h) {
  const len = (clamp(n(p, 'shutter', 50), 0, 100) / 100) * Math.max(w, h) * 0.12;
  if (len < 0.2) return;
  const samples = Math.max(2, Math.round(clamp(n(p, 'samples', 10), 2, 24)));
  const angle = (n(p, 'angle', 0) * Math.PI) / 180;
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const src = copyOf(data);
  const acc = [0, 0, 0, 0], tmp = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (src[i + 3] < 4) continue;
      acc[0] = 0; acc[1] = 0; acc[2] = 0; acc[3] = 0;
      for (let k = 0; k < samples; k++) {
        const off = (k / (samples - 1) - 0.5) * len;
        sampleBilinear(src, w, h, x + dx * off, y + dy * off, tmp, 0, true);
        acc[0] += tmp[0]; acc[1] += tmp[1]; acc[2] += tmp[2]; acc[3] += tmp[3];
      }
      data[i] = acc[0] / samples;
      data[i + 1] = acc[1] / samples;
      data[i + 2] = acc[2] / samples;
      data[i + 3] = acc[3] / samples;
    }
  }
}

function imageWipePost(data, p, w, h) {
  const prog = clamp(n(p, 'progress', 50) / 100, 0, 1);
  const feather = clamp(n(p, 'feather', 15), 0, 100) / 100;
  const angle = (n(p, 'angle', 0) * Math.PI) / 180;
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const denom = Math.max(1e-6, Math.abs(ca) * w * 0.5 + Math.abs(sa) * h * 0.5);
  const fw = 0.02 + feather * 1.1;
  const edge = -1 - fw / 2 + prog * (2 + fw);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const pv = ((x + 0.5 - w / 2) * ca + (y + 0.5 - h / 2) * sa) / denom;
      const k = clamp((edge - pv) / fw + 0.5, 0, 1);
      if (k >= 1) continue;
      data[(y * w + x) * 4 + 3] *= k;
    }
  }
}

function fourColorGradientOverlay(ctx, w, h, p, t) {
  const op = clamp(n(p, 'opacity', 55) / 100, 0, 1);
  if (op <= 0.01) return;
  const cols = [
    hexRgb(p && p.cTL, [255, 59, 78]), hexRgb(p && p.cTR, [255, 179, 71]),
    hexRgb(p && p.cBL, [46, 139, 255]), hexRgb(p && p.cBR, [57, 230, 168]),
  ];
  const corners = [[0, 0], [w, 0], [0, h], [w, h]];
  const drift = clamp(n(p, 'drift', 0), 0, 100) / 100;
  const rad = Math.hypot(w, h) * 0.9;
  ctx.save();
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 4; i++) {
    let cx = corners[i][0], cy = corners[i][1];
    if (drift > 0.01) {
      cx += Math.sin(t * 0.8 + i * 1.7) * w * 0.12 * drift;
      cy += Math.cos(t * 0.7 + i * 2.3) * h * 0.12 * drift;
    }
    const c = cols[i];
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, `rgba(${c[0]},${c[1]},${c[2]},0.95)`);
    g.addColorStop(0.55, `rgba(${c[0]},${c[1]},${c[2]},0.35)`);
    g.addColorStop(1, `rgba(${c[0]},${c[1]},${c[2]},0)`);
    ctx.globalAlpha = op * (i === 0 ? 0.62 : 0.46);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

function ellipseOverlay(ctx, w, h, p, t) {
  const op = clamp(n(p, 'opacity', 90) / 100, 0, 1);
  if (op <= 0.01) return;
  const cx = (clamp(n(p, 'x', 50), 0, 100) / 100) * w;
  const cy = (clamp(n(p, 'y', 50), 0, 100) / 100) * h;
  const rx = Math.max(1, (clamp(n(p, 'width', 55), 2, 200) / 100) * w * 0.5);
  const ry = Math.max(1, (clamp(n(p, 'height', 35), 2, 200) / 100) * h * 0.5);
  const stroke = Math.max(0, (clamp(n(p, 'thickness', 9), 0, 100) / 100) * Math.min(w, h) * 0.5);
  const fill = clamp(n(p, 'fill', 0), 0, 100) / 100;
  const soft = (clamp(n(p, 'softness', 8), 0, 100) / 100) * Math.min(w, h) * 0.12;
  const col = hexRgb(p && p.color, [255, 255, 255]);
  ctx.save();
  ctx.filter = soft > 0.3 ? `blur(${soft.toFixed(2)}px)` : 'none';
  ctx.globalAlpha = op;
  ctx.translate(cx, cy);
  ctx.rotate((clamp(n(p, 'rotation', 0), -180, 180) * Math.PI) / 180);
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
  if (fill > 0.005) {
    ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${fill})`;
    ctx.fill();
  }
  if (stroke > 0.3) {
    ctx.strokeStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
    ctx.lineWidth = stroke;
    ctx.stroke();
  }
  ctx.restore();
}
