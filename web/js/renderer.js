// Real-time Canvas compositor: keyframes, color correction, effects,
// transitions, text and adjustment layers.
import { clamp, lerp, hexToRgba } from './util.js';
import { hash2 } from './fx-core.js';
import { effectById, defaultParams } from './effects.js';
import { defaultTransitionParams, transitionById } from './transitions.js';
import { getAiMatte, applyAiMatteToBuffer } from './ai-segment.js';
import { applyMaskToCanvas, maskIsActive } from './masks.js';

export const DEFAULT_COLOR = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, tint: 0, saturation: 0, vibrance: 0, hue: 0,
  sharpen: 0, clarity: 0, fade: 0, grain: 0, vignette: 0,
  gradient: 0, gradientAngle: 45, gradientColor: '#ff7a59', gradientColor2: '#1fd6c2',
};

export const COLOR_GROUPS = [
  {
    id: 'light', label: 'Light',
    controls: [
      { key: 'exposure', label: 'Exposure', min: -100, max: 100, def: 0, step: 1 },
      { key: 'contrast', label: 'Contrast', min: -100, max: 100, def: 0, step: 1 },
      { key: 'highlights', label: 'Highlights', min: -100, max: 100, def: 0, step: 1 },
      { key: 'shadows', label: 'Shadows', min: -100, max: 100, def: 0, step: 1 },
      { key: 'whites', label: 'Whites', min: -100, max: 100, def: 0, step: 1 },
      { key: 'blacks', label: 'Blacks', min: -100, max: 100, def: 0, step: 1 },
    ],
  },
  {
    id: 'color', label: 'Color',
    controls: [
      { key: 'temperature', label: 'Temperature', min: -100, max: 100, def: 0, step: 1 },
      { key: 'tint', label: 'Tint', min: -100, max: 100, def: 0, step: 1 },
      { key: 'saturation', label: 'Saturation', min: -100, max: 100, def: 0, step: 1 },
      { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, def: 0, step: 1 },
      { key: 'hue', label: 'Hue', min: -180, max: 180, def: 0, step: 1, unit: '°' },
    ],
  },
  {
    id: 'detail', label: 'Detail & Texture',
    controls: [
      { key: 'sharpen', label: 'Sharpen', min: 0, max: 100, def: 0, step: 1 },
      { key: 'clarity', label: 'Clarity', min: -100, max: 100, def: 0, step: 1 },
      { key: 'fade', label: 'Fade', min: 0, max: 100, def: 0, step: 1 },
      { key: 'grain', label: 'Grain', min: 0, max: 100, def: 0, step: 1 },
    ],
  },
  {
    id: 'focus', label: 'Vignette & Gradient',
    controls: [
      { key: 'vignette', label: 'Vignette', min: -100, max: 100, def: 0, step: 1 },
      { key: 'gradient', label: 'Gradient', min: 0, max: 100, def: 0, step: 1 },
      { key: 'gradientAngle', label: 'Gradient Angle', min: 0, max: 360, def: 45, step: 1, unit: '°' },
    ],
  },
];

export const PROP_DEFS = {
  x: { label: 'Position X', min: -100, max: 100, def: 0, step: 0.5, unit: '%' },
  y: { label: 'Position Y', min: -100, max: 100, def: 0, step: 0.5, unit: '%' },
  scale: { label: 'Scale', min: 10, max: 300, def: 100, step: 0.5, unit: '%' },
  rotation: { label: 'Rotation', min: -360, max: 360, def: 0, step: 0.5, unit: '°' },
  opacity: { label: 'Opacity', min: 0, max: 100, def: 100, step: 1, unit: '%' },
  blur: { label: 'Blur', min: 0, max: 100, def: 0, step: 1 },
  fontSize: { label: 'Font Size', min: 12, max: 240, def: 72, step: 1, unit: 'px' },
  letterSpacing: { label: 'Letter Spacing', min: -20, max: 120, def: 0, step: 0.5, unit: 'px' },
  tile: { label: 'Motion Tile', min: 10, max: 100, def: 0, step: 1, unit: '%' },
  tileScale: { label: 'Tile Scale', min: 25, max: 200, def: 100, step: 1, unit: '%' },
  tileOffsetX: { label: 'Tile Offset X', min: -100, max: 100, def: 0, step: 1, unit: '%' },
  tileOffsetY: { label: 'Tile Offset Y', min: -100, max: 100, def: 0, step: 1, unit: '%' },
  z: { label: 'Layer Depth (3D)', min: -100, max: 100, def: 0, step: 1, unit: '' },
  camX: { label: 'Camera Pan X', min: -100, max: 100, def: 0, step: 1, unit: '%' },
  camY: { label: 'Camera Pan Y', min: -100, max: 100, def: 0, step: 1, unit: '%' },
  camZ: { label: 'Camera Dolly', min: -100, max: 100, def: 0, step: 1, unit: '' },
  camZoom: { label: 'Camera Zoom', min: 10, max: 400, def: 100, step: 1, unit: '%' },
  camRotX: { label: 'Camera Tilt (X)', min: -80, max: 80, def: 0, step: 1, unit: '°' },
  camRotY: { label: 'Camera Orbit (Y)', min: -80, max: 80, def: 0, step: 1, unit: '°' },
  camRotZ: { label: 'Camera Roll (Z)', min: -180, max: 180, def: 0, step: 1, unit: '°' },
};

const BLEND_MODES = { normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', 'soft-light': 'soft-light', lighten: 'lighten', darken: 'darken', 'hard-light': 'hard-light' };

/** Solve a CSS-style cubic-bezier curve y for a given x (0..1). */
export function cubicBezier(points, x) {
  const p = Array.isArray(points) && points.length === 4 ? points : [0.45, 0, 0.55, 1];
  const x1 = clamp(Number(p[0]) || 0, 0, 1);
  const y1 = Number(p[1]) || 0;
  const x2 = clamp(Number(p[2]) || 0, 0, 1);
  const y2 = Number(p[3]) || 0;
  if (Math.abs(x1 - y1) < 1e-6 && Math.abs(x2 - y2) < 1e-6) return clamp(x, 0, 1);
  const target = clamp(x, 0, 1);
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  let lo = 0, hi = 1, t = target;
  for (let i = 0; i < 26; i++) {
    const u = 1 - t;
    const xt = ((ax * t + bx) * t + cx) * t;
    if (Math.abs(xt - target) < 1e-5) break;
    if (xt < target) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  const u = 1 - t;
  return 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
}

export function sortKeyframes(list) {
  return list.slice().sort((a, b) => a.t - b.t);
}

/** Evaluate a time-remap curve: clip-local seconds -> source media seconds. */
export function evalTimeRemapAt(remap, local) {
  const keys = remap && Array.isArray(remap.keys) ? remap.keys.slice().sort((a, b) => a.t - b.t) : [];
  if (keys.length < 2) return null;
  if (local <= keys[0].t) return keys[0].value;
  const last = keys[keys.length - 1];
  if (local >= last.t) return last.value;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (local >= a.t && local <= b.t) {
      const span = b.t - a.t;
      if (span <= 1e-6) return b.value;
      const k = (local - a.t) / span;
      return lerp(a.value, b.value, k);
    }
  }
  return last.value;
}

export function evalKeyframes(kfs, local) {
  if (!Array.isArray(kfs) || !kfs.length) return null;
  const arr = kfs.length > 1 ? sortKeyframes(kfs) : kfs;
  if (local <= arr[0].t) return arr[0].value;
  const last = arr[arr.length - 1];
  if (local >= last.t) return last.value;
  for (let i = 0; i < arr.length - 1; i++) {
    const a = arr[i], b = arr[i + 1];
    if (local >= a.t && local <= b.t) {
      const span = b.t - a.t;
      if (span <= 1e-7) return b.value;
      const p = (local - a.t) / span;
      const e = cubicBezier(a.points || [0.45, 0, 0.55, 1], p);
      return lerp(a.value, b.value, e);
    }
  }
  return last.value;
}

/** Evaluate a dotted path like `props.scale`, `color.exposure`, `fx.<id>.<key>`. */
export function evalPath(clip, path, local, fallback) {
  const kfs = clip && clip.keyframes ? clip.keyframes[path] : null;
  if (Array.isArray(kfs) && kfs.length) {
    const v = evalKeyframes(kfs, local);
    if (v !== null && Number.isFinite(v)) return v;
  }
  const base = getBasePath(clip, path);
  if (base !== undefined && Number.isFinite(base)) return base;
  return fallback;
}

export function getBasePath(clip, path) {
  if (!clip) return undefined;
  const parts = path.split('.');
  if (parts[0] === 'props') return clip.props ? clip.props[parts[1]] : undefined;
  if (parts[0] === 'color') return clip.color ? clip.color[parts[1]] : undefined;
  if (parts[0] === 'fx') {
    const inst = (clip.effects || []).find((e) => e.id === parts[1]);
    if (!inst) return undefined;
    if (inst.params && inst.params[parts[2]] !== undefined) return inst.params[parts[2]];
    const def = effectById(inst.effectId);
    const pd = def && def.params.find((p) => p.key === parts[2]);
    return pd ? pd.def : undefined;
  }
  return undefined;
}

export function setBasePath(clip, path, value) {
  const parts = path.split('.');
  if (parts[0] === 'props') { clip.props = clip.props || {}; clip.props[parts[1]] = value; return; }
  if (parts[0] === 'color') { clip.color = clip.color || {}; clip.color[parts[1]] = value; return; }
  if (parts[0] === 'fx') {
    const inst = (clip.effects || []).find((e) => e.id === parts[1]);
    if (inst) { inst.params = inst.params || {}; inst.params[parts[2]] = value; }
  }
}

export function resolveProps(clip, local) {
  const out = {};
  for (const key of ['x', 'y', 'scale', 'rotation', 'opacity', 'blur', 'fontSize', 'letterSpacing', 'tile', 'tileScale', 'tileOffsetX', 'tileOffsetY', 'z']) {
    out[key] = evalPath(clip, 'props.' + key, local, PROP_DEFS[key].def);
  }
  out.is3D = !!(clip.props && clip.props.is3D);
  out.tileMirror = !(clip.props && clip.props.tileMirror === false);
  out.z = evalPath(clip, 'props.z', local, 0);
  out.flipH = !!(clip.props && clip.props.flipH);
  out.flipV = !!(clip.props && clip.props.flipV);
  out.invert = !!(clip.props && clip.props.invert);
  out.solidColor = (clip.props && clip.props.solidColor) || '#ff5b5b';
  out.fit = (clip.props && clip.props.fit) || 'cover';
  out.blend = (clip.props && clip.props.blend) || 'normal';
  return out;
}

export function resolveColor(clip, local) {
  const out = {};
  for (const g of COLOR_GROUPS) for (const c of g.controls) out[c.key] = evalPath(clip, 'color.' + c.key, local, c.def);
  out.gradientColor = (clip.color && clip.color.gradientColor) || DEFAULT_COLOR.gradientColor;
  out.gradientColor2 = (clip.color && clip.color.gradientColor2) || DEFAULT_COLOR.gradientColor2;
  return out;
}

export function collectEffects(clip, local) {
  const list = [];
  for (const inst of clip.effects || []) {
    if (inst.enabled === false) continue;
    const def = effectById(inst.effectId);
    if (!def) continue;
    const params = {};
    for (const pd of def.params) {
      const fallback = inst.params && inst.params[pd.key] !== undefined ? inst.params[pd.key] : pd.def;
      if (pd.type === 'color') params[pd.key] = fallback;
      else if (pd.type === 'text') params[pd.key] = fallback;
      else params[pd.key] = evalPath(clip, `fx.${inst.id}.${pd.key}`, local, fallback);
    }
    list.push({ inst, def, params });
  }
  return list;
}

/** Merge enabled plain Transform effects with the clip transform (offset, scale, rotation, opacity, blur, skew). */
export function resolveFxTransform(clip, local) {
  const m = { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, blur: 0, skew: 0, skewDirection: 0 };
  for (const inst of clip.effects || []) {
    if (inst.enabled === false) continue;
    const def = effectById(inst.effectId);
    if (!def || def.id !== 'transform') continue;
    const get = (key, defVal) => {
      const base = inst.params && inst.params[key] !== undefined ? inst.params[key] : defVal;
      return evalPath(clip, `fx.${inst.id}.${key}`, local, base);
    };
    m.x += Number(get('x', 0)) || 0;
    m.y += Number(get('y', 0)) || 0;
    m.scale *= Math.max(0.01, (Number(get('scale', 100)) || 100) / 100);
    m.rotation += Number(get('rotation', 0)) || 0;
    m.opacity *= clamp((Number(get('opacity', 100)) || 0) / 100, 0, 1);
    m.blur += Math.max(0, Number(get('blur', 0)) || 0);
    const sk = Number(get('skew', 0)) || 0;
    if (Math.abs(sk) > 0.01) {
      m.skew += sk;
      m.skewDirection = Number(get('skewDirection', 0)) || 0;
    }
  }
  return m;
}

/** Combine enabled motion effects (shake family) into one canvas transform. */
function collectMotion(activeFx, local, w, h) {
  let active = false, dx = 0, dy = 0, angle = 0, zoom = 1;
  for (const f of activeFx) {
    if (typeof f.def.motion !== 'function') continue;
    try {
      const m = f.def.motion(f.params, local, { w, h });
      if (m && m.active) {
        active = true;
        dx += m.dx || 0;
        dy += m.dy || 0;
        angle += m.angle || 0;
        zoom *= m.zoom || 1;
      }
    } catch (err) {
      console.warn('Effect motion failed', f.inst.effectId, err);
    }
  }
  return { active, dx, dy, angle, zoom };
}

function applyCanvasMotion(ctx, w, h, m) {
  if (!m || !m.active) return;
  ctx.translate(w / 2 + m.dx, h / 2 + m.dy);
  ctx.rotate(m.angle);
  ctx.scale(m.zoom, m.zoom);
  ctx.translate(-w / 2, -h / 2);
}

function colorCss(co, props, activeFx, w) {
  const parts = [];
  const exp = clamp(1 + (co.exposure / 100) * 0.5, 0.05, 3);
  const con = clamp(1 + (co.contrast / 100) * 0.85 + (co.clarity / 100) * 0.12, 0.05, 4);
  const satv = clamp(1 + (co.saturation / 100) * 0.85 + (co.vibrance / 100) * 0.14, 0, 4);
  if (Math.abs(exp - 1) > 0.002) parts.push(`brightness(${exp.toFixed(3)})`);
  if (Math.abs(con - 1) > 0.002) parts.push(`contrast(${con.toFixed(3)})`);
  if (Math.abs(satv - 1) > 0.002) parts.push(`saturate(${satv.toFixed(3)})`);
  if (Math.abs(co.hue) > 0.2) parts.push(`hue-rotate(${co.hue.toFixed(1)}deg)`);
  if (props && props.blur > 0.2) parts.push(`blur(${(props.blur * 0.055 * (w / 640)).toFixed(2)}px)`);
  if (props && props.invert) parts.push('invert(1)');
  for (const f of activeFx) {
    if (typeof f.def.filter === 'function') {
      try {
        const s = f.def.filter(f.params, localTimeRef, { w, h: w * 0.5625 });
        if (s) parts.push(s);
      } catch (err) {
        console.warn('Effect filter failed', f.inst.effectId, err);
      }
    }
  }
  return parts.join(' ');
}

// Small module-scoped value used only so filter hooks can read animation time
// without changing every effect signature.
let localTimeRef = 0;

function needsColorPost(co) {
  return Math.abs(co.temperature) > 0.2 || Math.abs(co.tint) > 0.2 || Math.abs(co.highlights) > 0.2 || Math.abs(co.shadows) > 0.2 ||
    Math.abs(co.whites) > 0.2 || Math.abs(co.blacks) > 0.2 || co.fade > 0.2 || co.grain > 0.2;
}

function colorPost(data, w, h, co, seed) {
  const temp = co.temperature / 100, tint = co.tint / 100, hi = co.highlights / 100, sh = co.shadows / 100;
  const wh = co.whites / 100, bl = co.blacks / 100, fd = co.fade / 100, gr = co.grain / 100;
  const needs = needsColorPost(co);
  const needGrain = gr > 0.002;
  if (!needs && !needGrain) return;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (data[i + 3] < 4) continue;
      let r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
      if (Math.abs(temp) > 0.002 || Math.abs(tint) > 0.002) {
        r += temp * 0.11 + tint * 0.04;
        g += temp * 0.012 - tint * 0.085;
        b += -temp * 0.11 + tint * 0.05;
      }
      if (Math.abs(sh) > 0.002 || Math.abs(hi) > 0.002 || Math.abs(wh) > 0.002 || Math.abs(bl) > 0.002) {
        const l = clamp(0.2126 * r + 0.7152 * g + 0.0722 * b, 0, 1);
        const shd = Math.pow(1 - l, 2.2);
        const hlt = Math.pow(l, 2.2);
        let l2 = l + sh * shd * 0.42 + hi * hlt * 0.32;
        l2 += wh * Math.pow(Math.max(0, (l - 0.45) / 0.55), 2) * 0.24 + bl * shd * 0.18;
        const d = l2 - l;
        r += d; g += d; b += d;
      }
      if (fd > 0.002) {
        const lift = fd * 0.32;
        r = r * (1 - lift) + 0.135 * lift;
        g = g * (1 - lift) + 0.14 * lift;
        b = b * (1 - lift) + 0.16 * lift;
      }
      if (needGrain) {
        const n = (hash2(x * 1.31 + seed * 17.7, y * 1.73 + seed * 9.1) - 0.5) * gr * 0.15;
        r += n; g += n; b += n;
      }
      data[i] = clamp(r, 0, 1) * 255;
      data[i + 1] = clamp(g, 0, 1) * 255;
      data[i + 2] = clamp(b, 0, 1) * 255;
    }
  }
}

function detailPass(data, w, h, co) {
  const amount = Math.max(0, co.sharpen) * 1.15 + Math.max(0, co.clarity) * 0.55;
  if (amount < 0.5) return;
  const src = new Uint8ClampedArray(data);
  const k = clamp(amount / 100, 0, 2.2) * 1.1;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      if (src[i + 3] < 4) continue;
      for (let c = 0; c < 3; c++) {
        const center = src[i + c];
        const avg = (src[i - 4 + c] + src[i + 4 + c] + src[i - w * 4 + c] + src[i + w * 4 + c]) * 0.25;
        data[i + c] = clamp(center + (center - avg) * k, 0, 255);
      }
    }
  }
}

function colorOverlays(ctx, w, h, co) {
  if (Math.abs(co.vignette) > 0.3) {
    const amt = Math.abs(co.vignette) / 100;
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.32, w / 2, h / 2, Math.hypot(w, h) * 0.56);
    if (co.vignette > 0) {
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.62, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${(0.88 * amt).toFixed(3)})`);
    } else {
      g.addColorStop(0, `rgba(255,255,255,${(0.36 * amt).toFixed(3)})`);
      g.addColorStop(0.55, `rgba(255,255,255,${(0.12 * amt).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
    }
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
  if (co.gradient > 0.4) {
    const a = (co.gradientAngle * Math.PI) / 180;
    const cx = w / 2, cy = h / 2;
    const len = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / 2;
    const x0 = cx - Math.cos(a) * len, y0 = cy - Math.sin(a) * len;
    const x1 = cx + Math.cos(a) * len, y1 = cy + Math.sin(a) * len;
    const alpha = clamp(co.gradient / 100, 0, 1) * 0.62;
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, hexToRgba(co.gradientColor, alpha));
    g.addColorStop(0.5, hexToRgba(co.gradientColor, alpha * 0.18));
    g.addColorStop(1, hexToRgba(co.gradientColor2, alpha));
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
}

function applyEffectsAndColor(buf, w, h, co, activeFx, local) {
  const ctx = buf.getContext('2d', { willReadFrequently: true });
  const posts = activeFx.filter((f) => typeof f.def.post === 'function');
  const overlays = activeFx.filter((f) => typeof f.def.overlay === 'function');
  const colorPx = needsColorPost(co) || co.grain > 0.2;
  const detail = Math.max(0, co.sharpen) * 1.15 + Math.max(0, co.clarity) * 0.55 >= 0.5;
  if (posts.length || colorPx || detail) {
    const img = ctx.getImageData(0, 0, w, h);
    const data = img.data;
    colorPost(data, w, h, co, local);
    for (const f of posts) {
      try { f.def.post(data, f.params, local, w, h); } catch (err) { console.warn('Effect post failed', f.inst.effectId, err); }
    }
    detailPass(data, w, h, co);
    ctx.putImageData(img, 0, 0);
  }
  colorOverlays(ctx, w, h, co);
  for (const f of overlays) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    try { f.def.overlay(ctx, w, h, f.params, local); } catch (err) { console.warn('Effect overlay failed', f.inst.effectId, err); }
    ctx.restore();
  }
}

function drawCover(ctx, source, sw, sh, w, h, fit = 'cover') {
  if (!source || !sw || !sh) return;
  const srcAspect = sw / sh, dstAspect = w / h;
  let cw = sw, ch = sh, sx = 0, sy = 0;
  if (fit === 'contain') {
    const scale = Math.min(w / sw, h / sh);
    const dw = sw * scale, dh = sh * scale;
    ctx.drawImage(source, (w - dw) / 2 - w / 2, (h - dh) / 2 - h / 2, dw, dh);
    return;
  }
  if (fit === 'width') {
    const dh = sh * (w / sw);
    ctx.drawImage(source, 0, 0, sw, sh, -w / 2, -dh / 2, w, dh);
    return;
  }
  if (fit === 'height') {
    const dw = sw * (h / sh);
    ctx.drawImage(source, 0, 0, sw, sh, -dw / 2, -h / 2, dw, h);
    return;
  }
  if (srcAspect > dstAspect) { cw = sh * dstAspect; sx = (sw - cw) / 2; }
  else { ch = sw / dstAspect; sy = (sh - ch) / 2; }
  ctx.drawImage(source, sx, sy, cw, ch, -w / 2, -h / 2, w, h);
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawTextContent(ctx, w, h, clip, props, local = 0) {
  const P = clip.props || {};
  const rawText = String(P.text ?? 'Your text');
  const fontPx = Math.max(8, (props.fontSize || 72) * (h / 1080));
  const weight = P.bold === false ? 500 : 800;
  const family = P.fontFamily || "'Segoe UI', 'Inter', system-ui, sans-serif";
  ctx.font = `${weight} ${fontPx}px ${family}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const spacing = Number(props.letterSpacing) || 0;
  const spacingPx = spacing * (h / 1080);
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${spacingPx.toFixed(2)}px`;
  const lines = rawText.split('\n');
  const lineH = fontPx * 1.18;
  const totalH = lineH * lines.length;
  if (P.box) {
    let maxW = 0;
    for (const line of lines) maxW = Math.max(maxW, ctx.measureText(line.replace(/\*/g, '') || ' ').width);
    const padX = fontPx * 0.45, padY = fontPx * 0.28;
    ctx.save();
    ctx.fillStyle = hexToRgba(P.boxColor || '#000000', clamp(P.boxOpacity ?? 0.55, 0, 1));
    roundRect(ctx, -maxW / 2 - padX, -totalH / 2 - padY, maxW + padX * 2, totalH + padY * 2, fontPx * 0.22);
    ctx.fill();
    ctx.restore();
  }
  const baseFill = P.color || '#ffffff';
  ctx.fillStyle = baseFill;
  const accent = P.accentColor || '#ff3b4e';
  const dur = Math.max(0.1, Number(clip.duration) || 1);
  const t = clamp(local, 0, dur);
  const anims = new Set((clip.animations || []).map((a) => a.animId));
  const baseFilter = ctx.filter && ctx.filter !== 'none' ? ctx.filter : '';
  const filterFor = (blurPx) => {
    if (!(blurPx > 0.05)) return baseFilter || 'none';
    const b = `blur(${blurPx.toFixed(2)}px)`;
    return baseFilter ? `${baseFilter} ${b}` : b;
  };
  const hash = (n) => { const x = Math.sin(n * 12.9898 + 4.1414) * 43758.5453; return x - Math.floor(x); };
  const easeOut = (k) => 1 - Math.pow(1 - clamp(k, 0, 1), 3);
  const plain = (s) => String(s).replace(/\*/g, '');
  const parseRich = (line) => {
    const out = [];
    String(line).split('*').forEach((part, pi) => {
      const isAcc = pi % 2 === 1;
      for (const seg of part.split(/(\s+)/)) {
        if (!seg) continue;
        const sp = /^\s+$/.test(seg);
        out.push({ text: seg, space: sp, accent: isAcc && !sp });
      }
    });
    return out;
  };
  const lineWidth = (toks) => toks.reduce((sum, tk) => sum + ctx.measureText(tk.text).width, 0);
  const drawTokenLine = (toks, cx, y, opts = {}) => {
    const total = lineWidth(toks);
    ctx.save();
    ctx.translate(cx, y);
    if (opts.scale && opts.scale !== 1) ctx.scale(opts.scale, opts.scale);
    ctx.filter = filterFor(opts.blur || 0);
    if (opts.alpha != null) ctx.globalAlpha *= opts.alpha;
    ctx.textAlign = 'left';
    let x = -total / 2;
    for (let i = 0; i < toks.length; i++) {
      const tk = toks[i];
      const w = ctx.measureText(tk.text).width;
      if (!tk.space) {
        const col = opts.tokenFn ? opts.tokenFn(tk, i) : (tk.accent ? accent : (opts.baseColor || baseFill));
        if (col) {
          ctx.fillStyle = col;
          const sh = opts.shadow ? opts.shadow(tk, i) : null;
          if (sh) { ctx.shadowColor = sh; ctx.shadowBlur = fontPx * (opts.shadowSize || 0.38); }
          else { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; }
          ctx.fillText(tk.text, x, 0);
          if (sh) ctx.fillText(tk.text, x, 0);
        }
      }
      x += w;
    }
    ctx.restore();
  };

  // Reference-style kinetic typography modes (one text-look animation at a time).
  const MODES = [
    ['text-kinetic-stack', 'stack'], ['text-editorial-stack', 'editorial'], ['text-word-build', 'build'],
    ['text-glitch-swap', 'phrases'], ['text-word-swap', 'word-swap'], ['text-scramble-decode', 'decode'],
    ['text-glow-breathe', 'glow'], ['text-flicker-on', 'flicker'], ['text-rgb-split', 'chroma'],
    ['text-ghost-echo', 'ghost'], ['text-wave-glow', 'wave'], ['text-slam-lines', 'slam'],
    ['text-line-mask-rise', 'mask'], ['text-tracking-words', 'tracking'], ['text-letter-pop', 'letter-pop'],
    ['text-karaoke-fill', 'karaoke'],
  ];
  let mode = '';
  for (const [id, m] of MODES) if (anims.has(id)) { mode = m; break; }
  if (!mode) {
    mode = anims.has('text-typewriter') ? 'typewriter'
      : (anims.has('text-fade-up-words') || anims.has('text-push-up-words')) ? 'words-up'
      : anims.has('text-fade-on-words') ? 'words-fade' : '';
  }

  /* ---- Word Build Pop: words pop in one after another and stay visible ---- */
  if (mode === 'build') {
    const rich = lines.map(parseRich);
    const words = [];
    rich.forEach((toks, li) => toks.forEach((tk, ti) => { if (!tk.space) words.push({ li, ti }); }));
    const nW = Math.max(1, words.length);
    const reveal = Math.max(0.5, Math.min(dur * 0.64, 6));
    const slot = reveal / nW;
    const idxOf = new Map(words.map((w, i) => [`${w.li}:${w.ti}`, i]));
    let y = -totalH / 2 + lineH / 2;
    for (let li = 0; li < rich.length; li++) {
      const toks = rich[li];
      const fullW = lineWidth(toks);
      ctx.save();
      ctx.textAlign = 'left';
      let x = -fullW / 2;
      for (let ti = 0; ti < toks.length; ti++) {
        const tk = toks[ti];
        const tw = ctx.measureText(tk.text).width;
        if (!tk.space) {
          const wi = idxOf.get(`${li}:${ti}`) || 0;
          const k = clamp((t - wi * slot) / Math.max(0.16, Math.min(0.42, slot * 1.6)), 0, 1);
          if (k > 0) {
            const e = easeOut(k);
            const pop = 1 + 0.26 * Math.sin(Math.PI * k) * (1 - k * 0.35);
            const sc = (0.74 + 0.26 * e) * pop;
            ctx.save();
            ctx.translate(x + tw / 2, y + (1 - e) * fontPx * 0.3);
            ctx.scale(sc, sc);
            ctx.globalAlpha *= Math.min(1, e * 1.5);
            ctx.filter = filterFor((1 - e) * fontPx * 0.12);
            ctx.fillStyle = tk.accent ? accent : baseFill;
            ctx.shadowColor = tk.accent ? accent : 'rgba(210,230,255,0.3)';
            ctx.shadowBlur = tk.accent ? fontPx * 0.42 : fontPx * 0.14;
            ctx.textAlign = 'center';
            ctx.fillText(tk.text, 0, 0);
            ctx.restore();
          }
        }
        x += tw;
      }
      ctx.restore();
      y += lineH;
    }
    return;
  }

  /* ---- Kinetic Stack / Editorial Stack: lines reveal one by one, old lines dim ---- */
  if (mode === 'stack' || mode === 'editorial') {
    const rich = lines.map(parseRich);
    const n = rich.length;
    const lineDelay = n > 1 ? Math.min(Math.max(0.18, (dur * 0.4) / n), 0.55) : 0;
    const lineDur = Math.max(0.26, Math.min(0.7, dur * 0.3));
    for (let i = 0; i < n; i++) {
      const k = clamp((t - i * lineDelay) / lineDur, 0, 1);
      if (k <= 0) continue;
      const e = easeOut(k);
      const nextStart = i < n - 1 ? (i + 1) * lineDelay : Infinity;
      const dimK = mode === 'editorial' ? clamp((t - nextStart) / 0.24, 0, 1) : clamp((t - nextStart) / 0.3, 0, 1) * 0.15;
      const alpha = e * (1 - dimK * (mode === 'editorial' ? 0.68 : 1));
      const sc = (0.92 + 0.08 * e) * (1 + 0.035 * Math.sin(Math.PI * k) * (k < 1 ? 1 : 0)) * (mode === 'editorial' ? 1 - 0.03 * dimK : 1);
      const y = -totalH / 2 + lineH / 2 + i * lineH + (1 - e) * fontPx * 0.42;
      drawTokenLine(rich[i], 0, y, {
        alpha, scale: sc, blur: (1 - e) * fontPx * 0.16,
        tokenFn: (tk) => tk.accent ? accent : baseFill,
        shadow: (tk) => tk.accent ? accent : 'rgba(205,230,255,0.28)',
        shadowSize: 0.38,
      });
    }
    return;
  }

  /* ---- Glitch Phrase Swap / Word Slot Swap: phrases separated by | swap in place ---- */
  if (mode === 'phrases' || mode === 'word-swap') {
    const rawPhrases = rawText.split('|').map((s) => s.trim()).filter(Boolean);
    const phrases = rawPhrases.length ? rawPhrases : [rawText];
    const n = phrases.length;
    const seg = dur / n;
    const idx = Math.min(n - 1, Math.floor(t / seg));
    const localIn = t - idx * seg;
    const swapDur = Math.min(0.24, seg * 0.45);
    const showingSwap = idx > 0 && localIn < swapDur;
    const q = showingSwap ? localIn / swapDur : 1;
    const renderPhrase = (phrase, opts) => {
      const plines = plain(phrase).split('\n');
      const ph = lineH * plines.length;
      ctx.save();
      ctx.translate(opts.x || 0, opts.y || 0);
      ctx.globalAlpha *= opts.alpha != null ? opts.alpha : 1;
      ctx.filter = filterFor(opts.blur || 0);
      ctx.textAlign = 'center';
      ctx.fillStyle = opts.color || baseFill;
      if (opts.glowColor) { ctx.shadowColor = opts.glowColor; ctx.shadowBlur = fontPx * (opts.glowSize || 0.42); }
      else { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; }
      let py = -ph / 2 + lineH / 2;
      for (const line of plines) {
        ctx.fillText(line, 0, py);
        if (opts.glowColor) ctx.fillText(line, 0, py);
        py += lineH;
      }
      ctx.restore();
    };
    if (mode === 'phrases') {
      const burst = hash(Math.floor(t * 26) + idx * 7);
      const glitch = showingSwap || hash(Math.floor(t * 18)) > 0.86;
      const amp = showingSwap ? (1 - q) + 0.35 : 0.22;
      const dx = fontPx * 0.075 * amp * (0.6 + burst * 0.8);
      const jx = glitch ? (hash(Math.floor(t * 40)) - 0.5) * fontPx * 0.16 * amp : 0;
      const jy = glitch ? (hash(Math.floor(t * 40) + 9) - 0.5) * fontPx * 0.06 * amp : 0;
      if (showingSwap) {
        const outQ = easeOut(q);
        renderPhrase(phrases[idx - 1], {
          y: -outQ * fontPx * 0.55, x: -outQ * fontPx * 0.12, alpha: (1 - outQ) * 0.75,
          blur: outQ * fontPx * 0.12, color: '#ff3355', glowColor: 'rgba(255,60,90,0.5)', glowSize: 0.3,
        });
      }
      renderPhrase(phrases[idx], { x: -dx + jx, y: jy, alpha: 0.85, color: '#ff2d55' });
      renderPhrase(phrases[idx], { x: dx + jx, y: -jy, alpha: 0.8, color: '#22e6ff' });
      const inQ = showingSwap ? easeOut(q) : 1;
      renderPhrase(phrases[idx], {
        x: jx, y: jy + (1 - inQ) * fontPx * 0.25, alpha: 1, blur: (1 - inQ) * fontPx * 0.1,
        color: '#ffffff', glowColor: showingSwap ? 'rgba(255,255,255,0.7)' : 'rgba(190,225,255,0.65)', glowSize: 0.38,
      });
    } else {
      const e = showingSwap ? easeOut(q) : 1;
      if (showingSwap) renderPhrase(phrases[idx - 1], { y: -e * fontPx * 0.7, alpha: 1 - e, blur: e * fontPx * 0.14 });
      renderPhrase(phrases[idx], { y: (1 - e) * fontPx * 0.7, alpha: e, blur: (1 - e) * fontPx * 0.14, glowColor: 'rgba(210,230,255,0.6)', glowSize: 0.36 });
    }
    return;
  }

  /* ---- Scramble Decode: characters decode left to right from random glyphs ---- */
  if (mode === 'decode') {
    const plines = plain(rawText).split('\n');
    const pool = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#$%&@!?<>/|=+';
    const settle = Math.max(0.35, Math.min(dur * 0.55, 2.6));
    const flatLen = plain(rawText).replace(/\n/g, '').length;
    ctx.save();
    ctx.textAlign = 'left';
    let g = 0;
    let y = -totalH / 2 + lineH / 2;
    for (const line of plines) {
      const chars = Array.from(line);
      const lw = ctx.measureText(line).width;
      let x = -lw / 2;
      for (const ch of chars) {
        const cw = ctx.measureText(ch).width;
        if (ch !== ' ') {
          const start = (g / Math.max(1, flatLen)) * settle * 0.68;
          const k = clamp((t - start) / Math.max(0.12, settle * 0.3), 0, 1);
          const real = k >= 1;
          const wait = start - t;
          let shown = '';
          if (real) shown = ch;
          else if (wait < 0.32) shown = pool[Math.floor(hash(g * 17 + Math.floor(t * 28)) * pool.length)];
          if (shown) {
            const fresh = 1 - k;
            ctx.save();
            ctx.globalAlpha *= real ? 1 : 0.9;
            ctx.filter = filterFor(fresh * fontPx * 0.12);
            ctx.fillStyle = real ? baseFill : '#ff3b4e';
            ctx.shadowColor = fresh > 0.3 ? '#ff2d55' : 'rgba(200,230,255,0.5)';
            ctx.shadowBlur = fontPx * (fresh > 0.3 ? 0.36 * fresh : 0.18);
            ctx.fillText(shown, x, y);
            ctx.restore();
          }
        }
        x += cw;
        g += 1;
      }
      y += lineH;
    }
    ctx.restore();
    return;
  }

  /* ---- Bloom Glow Breathe / Neon Flicker On ---- */
  if (mode === 'glow' || mode === 'flicker') {
    const plines = plain(rawText).split('\n');
    const focus = 1 - easeOut(clamp(t / 0.7, 0, 1));
    const breathe = 0.5 + 0.5 * Math.sin(t * (mode === 'glow' ? 2.6 : 6.2));
    let flick = 1;
    if (mode === 'flicker') {
      const step = Math.floor(t * 22);
      flick = t < 0.75 ? (hash(step * 3.7) > 0.42 ? 1 : 0.25) : (hash(step * 1.3) > 0.08 ? 1 : 0.72);
    }
    const sc = 1 + 0.012 * Math.sin(t * 2.1) * (mode === 'glow' ? 1 : 0.4) + focus * 0.03;
    ctx.save();
    ctx.scale(sc, sc);
    ctx.globalAlpha *= flick;
    ctx.filter = filterFor(focus * fontPx * 0.16);
    const gcol = mode === 'flicker' ? accent : 'rgba(215,235,255,0.92)';
    const gsize = fontPx * (mode === 'glow' ? 0.34 + 0.3 * breathe : 0.38 + 0.2 * breathe);
    ctx.textAlign = 'center';
    let y = -totalH / 2 + lineH / 2;
    for (const line of plines) {
      ctx.save();
      ctx.shadowColor = gcol;
      ctx.shadowBlur = gsize;
      ctx.fillStyle = mode === 'flicker' ? baseFill : '#f4f8ff';
      ctx.fillText(line, 0, y);
      ctx.fillText(line, 0, y);
      ctx.fillText(line, 0, y);
      ctx.restore();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(line, 0, y);
      y += lineH;
    }
    ctx.restore();
    return;
  }

  /* ---- RGB Split Glitch / Echo Ghost Trail ---- */
  if (mode === 'chroma' || mode === 'ghost') {
    const plines = plain(rawText).split('\n');
    const step = Math.floor(t * 9);
    const burst = hash(step * 1.7) > 0.6 ? 1 : 0.35;
    const amp = fontPx * (mode === 'chroma' ? 0.055 : 0.04) * burst * (0.7 + 0.5 * Math.sin(t * 11));
    const jx = hash(step * 3.1) > 0.72 ? (hash(step * 5.3) - 0.5) * fontPx * 0.12 : 0;
    const jy = hash(step * 7.9) > 0.8 ? (hash(step * 2.2) - 0.5) * fontPx * 0.05 : 0;
    const drawPass = (ox, oy, col, alpha, blurPx, glowCol) => {
      ctx.save();
      ctx.translate(ox, oy);
      ctx.globalAlpha *= alpha;
      ctx.filter = filterFor(blurPx || 0);
      ctx.fillStyle = col;
      ctx.textAlign = 'center';
      ctx.shadowColor = glowCol || 'transparent';
      ctx.shadowBlur = glowCol ? fontPx * 0.3 : 0;
      let y = -totalH / 2 + lineH / 2;
      for (const line of plines) { ctx.fillText(line, 0, y); y += lineH; }
      ctx.restore();
    };
    if (mode === 'ghost') {
      for (let g = 3; g >= 1; g--) drawPass(-amp * (g + 0.6) * 1.8, 0, '#22e6ff', 0.16 / g, g * fontPx * 0.03, null);
      drawPass(amp * 1.2, 0, '#ff2d55', 0.35, 0, null);
    } else {
      drawPass(-amp + jx, jy, '#ff2d55', 0.8, 0, null);
      drawPass(amp + jx, -jy, '#22e6ff', 0.8, 0, null);
    }
    drawPass(jx, jy, baseFill, 1, 0, 'rgba(210,230,255,0.45)');
    return;
  }

  /* ---- Wave Glow Letters: per-letter sine wave with neon bloom ---- */
  if (mode === 'wave') {
    const plines = plain(rawText).split('\n');
    const glowCol = P.accentColor || '#a8ff2e';
    const fillCol = P.color || '#f2ffd6';
    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = fillCol;
    ctx.shadowColor = glowCol;
    ctx.shadowBlur = fontPx * 0.45;
    let g = 0;
    let y = -totalH / 2 + lineH / 2;
    for (const line of plines) {
      const chars = Array.from(line);
      const widths = chars.map((ch) => ctx.measureText(ch).width);
      const total = widths.reduce((a, b) => a + b, 0);
      let x = -total / 2;
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        if (ch !== ' ') {
          const wy = Math.sin(t * 3.6 + g * 0.52) * fontPx * 0.11;
          const rot = Math.cos(t * 3.6 + g * 0.52) * 0.09;
          ctx.save();
          ctx.translate(x + widths[i] / 2, y + wy);
          ctx.rotate(rot);
          ctx.fillText(ch, -widths[i] / 2, 0);
          ctx.fillText(ch, -widths[i] / 2, 0);
          ctx.restore();
        }
        x += widths[i];
        g += 1;
      }
      y += lineH;
    }
    ctx.restore();
    return;
  }

  /* ---- Slam Impact Lines: lines stamp in one by one with scale + shake ---- */
  if (mode === 'slam') {
    const rich = lines.map(parseRich);
    const n = rich.length;
    const delay = n > 1 ? Math.min(0.3, Math.max(0.12, (dur * 0.32) / n)) : 0;
    for (let i = 0; i < n; i++) {
      const k = clamp((t - i * delay) / 0.15, 0, 1);
      if (k <= 0) continue;
      const e = 1 - Math.pow(1 - k, 4);
      const sc = 1.65 - 0.65 * e;
      const shakeAmp = (1 - e) * fontPx * 0.07;
      const sh = Math.floor(t * 48) + i * 13;
      const sx = (hash(sh * 1.3) - 0.5) * 2 * shakeAmp;
      const sy = (hash(sh * 2.1) - 0.5) * 2 * shakeAmp;
      const y = -totalH / 2 + lineH / 2 + i * lineH + sy;
      drawTokenLine(rich[i], sx, y, {
        alpha: Math.min(1, k * 1.6), scale: sc, blur: (1 - e) * fontPx * 0.1,
        tokenFn: (tk) => tk.accent ? accent : baseFill,
        shadow: (tk) => tk.accent ? accent : 'rgba(210,230,255,0.3)',
        shadowSize: 0.4,
      });
    }
    return;
  }

  /* ---- Line Mask Rise: each line slides out from behind its own mask ---- */
  if (mode === 'mask') {
    const rich = lines.map(parseRich);
    const n = rich.length;
    const lineDelay = n > 1 ? Math.min(0.26, Math.max(0.1, (dur * 0.3) / n)) : 0;
    const lineDur = Math.max(0.28, Math.min(0.6, dur * 0.3));
    for (let i = 0; i < n; i++) {
      const k = clamp((t - i * lineDelay) / lineDur, 0, 1);
      if (k <= 0) continue;
      const e = easeOut(k);
      const y = -totalH / 2 + lineH / 2 + i * lineH;
      ctx.save();
      ctx.beginPath();
      ctx.rect(-w / 2, y - lineH * 0.58, w, lineH * 1.16);
      ctx.clip();
      drawTokenLine(rich[i], 0, y + (1 - e) * lineH * 0.92, {
        alpha: Math.min(1, k * 1.5), scale: 1, blur: 0,
        tokenFn: (tk) => tk.accent ? accent : baseFill,
        shadow: (tk) => tk.accent ? accent : null,
      });
      ctx.restore();
    }
    return;
  }

  /* ---- Tracking In Words: words arrive from wide tracking and settle ---- */
  if (mode === 'tracking') {
    const rich = lines.map(parseRich);
    const words = [];
    rich.forEach((toks, li) => toks.forEach((tk, ti) => { if (!tk.space) words.push({ li, ti }); }));
    const reveal = Math.max(0.5, Math.min(dur * 0.58, 5));
    const slot = reveal / Math.max(1, words.length);
    const idxOf = new Map(words.map((w, i) => [`${w.li}:${w.ti}`, i]));
    let y = -totalH / 2 + lineH / 2;
    for (let li = 0; li < rich.length; li++) {
      const toks = rich[li];
      const settledW = lineWidth(toks);
      ctx.save();
      ctx.textAlign = 'left';
      let x = -settledW / 2;
      for (let ti = 0; ti < toks.length; ti++) {
        const tk = toks[ti];
        const tw = ctx.measureText(tk.text).width;
        if (!tk.space) {
          const wi = idxOf.get(`${li}:${ti}`) || 0;
          const k = clamp((t - wi * slot) / Math.max(0.2, slot * 1.4), 0, 1);
          const e = easeOut(k);
          if (k > 0) {
            const extra = (1 - e) * fontPx * 0.34;
            ctx.save();
            if ('letterSpacing' in ctx) ctx.letterSpacing = `${(spacingPx + extra).toFixed(2)}px`;
            ctx.globalAlpha *= e;
            ctx.filter = filterFor((1 - e) * fontPx * 0.12);
            ctx.fillStyle = tk.accent ? accent : baseFill;
            ctx.shadowColor = tk.accent ? accent : 'rgba(205,230,255,0.25)';
            ctx.shadowBlur = tk.accent ? fontPx * 0.4 : fontPx * 0.15;
            ctx.fillText(tk.text, x - extra * 0.25, y);
            ctx.restore();
          }
        }
        x += tw;
      }
      ctx.restore();
      y += lineH;
    }
    return;
  }

  /* ---- Letter Pop: letters bounce in one after another ---- */
  if (mode === 'letter-pop') {
    const rich = lines.map(parseRich);
    const charsByLine = rich.map((toks) => {
      const arr = [];
      for (const tk of toks) for (const ch of Array.from(tk.text)) arr.push({ ch, accent: tk.accent, space: tk.space });
      return arr;
    });
    const nC = Math.max(1, charsByLine.flat().filter((c) => !c.space).length);
    const reveal = Math.max(0.55, Math.min(dur * 0.45, 3.4));
    const slot = reveal / nC;
    let seen = 0;
    let y = -totalH / 2 + lineH / 2;
    for (let li = 0; li < charsByLine.length; li++) {
      const arr = charsByLine[li];
      const widths = arr.map((c) => ctx.measureText(c.ch).width);
      const total = widths.reduce((a, b) => a + b, 0);
      let x = -total / 2;
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        if (!c.space) {
          const k = clamp((t - seen * slot) / Math.max(0.14, Math.min(0.36, slot * 1.5)), 0, 1);
          seen += 1;
          if (k > 0) {
            const e = easeOut(k);
            const pop = 1 + 0.32 * Math.sin(Math.PI * k) * (1 - 0.35 * k);
            const sc = (0.45 + 0.55 * e) * pop;
            ctx.save();
            ctx.translate(x + widths[i] / 2, y - (1 - e) * fontPx * 0.3);
            ctx.scale(sc, sc);
            ctx.globalAlpha *= Math.min(1, k * 1.6);
            ctx.filter = filterFor((1 - e) * fontPx * 0.1);
            ctx.fillStyle = c.accent ? accent : baseFill;
            ctx.shadowColor = c.accent ? accent : 'rgba(210,230,255,0.35)';
            ctx.shadowBlur = c.accent ? fontPx * 0.5 : fontPx * 0.2;
            ctx.textAlign = 'center';
            ctx.fillText(c.ch, 0, 0);
            ctx.restore();
          }
        }
        x += widths[i];
      }
      y += lineH;
    }
    return;
  }

  /* ---- Karaoke Fill: dim words light up one by one ---- */
  if (mode === 'karaoke') {
    const rich = lines.map(parseRich);
    const words = [];
    rich.forEach((toks) => toks.forEach((tk) => { if (!tk.space) words.push(tk); }));
    const nW = Math.max(1, words.length);
    const progress = clamp(t / Math.max(0.1, dur * 0.82), 0, 1);
    const spoken = progress * (nW + 0.6);
    let wIdx = 0;
    let y = -totalH / 2 + lineH / 2;
    for (let li = 0; li < rich.length; li++) {
      const toks = rich[li];
      const fullW = lineWidth(toks);
      ctx.save();
      ctx.textAlign = 'left';
      let x = -fullW / 2;
      for (const tk of toks) {
        const tw = ctx.measureText(tk.text).width;
        if (!tk.space) {
          const active = clamp(spoken - wIdx, 0, 1);
          const hot = active >= 0.5;
          ctx.save();
          ctx.translate(x + tw / 2, y);
          const sc = 1 + 0.08 * Math.sin(Math.PI * active);
          ctx.scale(sc, sc);
          ctx.globalAlpha *= 0.34 + 0.66 * active;
          ctx.fillStyle = hot ? (tk.accent ? accent : baseFill) : baseFill;
          if (hot) { ctx.shadowColor = tk.accent ? accent : 'rgba(200,230,255,0.5)'; ctx.shadowBlur = fontPx * 0.28; }
          ctx.textAlign = 'center';
          ctx.fillText(tk.text, 0, 0);
          ctx.restore();
          wIdx += 1;
        }
        x += tw;
      }
      ctx.restore();
      y += lineH;
    }
    return;
  }

  if (mode === 'words-up' || mode === 'words-fade') {
    // Kinetic word reveal: every word eases in on a stagger while keeping the line centered.
    const baseAlpha = ctx.globalAlpha;
    const baseTxt = plain(rawText);
    const stagger = Math.min(0.11, Math.max(0.035, (dur * 0.34) / Math.max(1, baseTxt.split(/\s+/).filter(Boolean).length)));
    const perWord = Math.max(0.35, Math.min(0.9, dur * 0.4));
    ctx.textAlign = 'left';
    let y = -totalH / 2 + lineH / 2;
    let wordIndex = 0;
    for (const line of baseTxt.split('\n')) {
      const tokens = line.split(/(\s+)/).filter((s) => s.length);
      const fullW = ctx.measureText(line || ' ').width;
      let cursor = -fullW / 2;
      for (const token of tokens) {
        const tw = ctx.measureText(token).width;
        if (/^\s+$/.test(token)) { cursor += tw; continue; }
        const delay = wordIndex * stagger;
        const k = clamp((local - delay) / perWord, 0, 1);
        const e = 1 - Math.pow(1 - k, 3);
        const lift = mode === 'words-up' ? (1 - e) * fontPx * 0.52 : 0;
        ctx.globalAlpha = baseAlpha * e;
        if (e > 0.001) ctx.fillText(token, cursor, y + lift);
        cursor += tw;
        wordIndex += 1;
      }
      y += lineH;
    }
    ctx.globalAlpha = baseAlpha;
    return;
  }

  if (mode === 'typewriter') {
    // Typewriter reveals characters left-to-right while holding the finished layout centered.
    const baseTxt = plain(rawText);
    const tlines = baseTxt.split('\n');
    const totalChars = tlines.reduce((n, l) => n + l.length, 0);
    const reveal = Math.max(0.25, Math.min(dur * 0.62, 2.8));
    let remaining = Math.ceil(clamp(local / reveal, 0, 1) * totalChars);
    ctx.textAlign = 'left';
    let y = -totalH / 2 + lineH / 2;
    for (const line of tlines) {
      const fullW = ctx.measureText(line || ' ').width;
      const shown = line.slice(0, clamp(remaining, 0, line.length));
      remaining -= line.length;
      if (shown) ctx.fillText(shown, -fullW / 2, y);
      y += lineH;
    }
    return;
  }

  let y = -totalH / 2 + lineH / 2;
  for (const line of lines) {
    ctx.fillText(plain(line), 0, y);
    y += lineH;
  }
}

function getClipSource(clip, local, env) {
  if (!env) return null;
  if (clip.kind === 'video' || clip.freeze) {
    if (typeof env.prepareClip === 'function') env.prepareClip(clip, local);
    const video = typeof env.getVideo === 'function' ? env.getVideo(clip.id) : null;
    // getVideo returns either the live <video> element (ready) or the last
    // decoded frame snapshot as a <canvas> while a seek is still running.
    const isSnapshot = !!(video && video.tagName === 'CANVAS');
    if (video && (isSnapshot || video.readyState >= 2)) {
      return { source: video, sw: video.videoWidth || video.width || 16, sh: video.videoHeight || video.height || 9 };
    }
    const meta = env.getAssetMeta ? env.getAssetMeta(clip.assetId) : null;
    const fallback = env.getImage ? env.getImage(clip.assetId) : null;
    if (fallback && fallback.complete && fallback.naturalWidth) return { source: fallback, sw: fallback.naturalWidth, sh: fallback.naturalHeight };
    if (meta && meta.width) return null;
    return null;
  }
  const img = env.getImage ? env.getImage(clip.assetId) : null;
  if (img && img.complete && img.naturalWidth) return { source: img, sw: img.naturalWidth, sh: img.naturalHeight };
  if (img && img.width) return { source: img, sw: img.width, sh: img.height };
  return null;
}

/* ---------------- 3D camera ---------------- */

/** Resolve the active 3D Camera layer (if any) at a timeline time. */
export function getActiveCamera(project, time) {
  if (!project || !Array.isArray(project.tracks)) return null;
  for (const tr of project.tracks) {
    if (!tr || tr.hidden || tr.kind !== 'camera') continue;
    for (const c of tr.clips || []) {
      if (!c || c.kind !== 'camera') continue;
      if (time < c.start - 1e-4 || time >= c.start + c.duration - 1e-4) continue;
      if (c.props && c.props.camEnabled === false) return null;
      const local = clamp(time - c.start, 0, c.duration);
      return {
        x: evalPath(c, 'props.camX', local, 0),
        y: evalPath(c, 'props.camY', local, 0),
        z: evalPath(c, 'props.camZ', local, 0),
        zoom: evalPath(c, 'props.camZoom', local, 100),
        rotX: evalPath(c, 'props.camRotX', local, 0),
        rotY: evalPath(c, 'props.camRotY', local, 0),
        rotZ: evalPath(c, 'props.camRotZ', local, 0),
      };
    }
  }
  return null;
}

/**
 * Apply the camera to a 3D-enabled layer only. Layers without `is3D` return
 * the base transform unchanged, so the camera never moves 2D clips.
 * `base` is { x, y (pixels), scale (factor), rotation (degrees) }.
 */
export function cameraLayerTransform(props, cam, w, h, base) {
  if (!props || !props.is3D || !cam) return base;
  // Orbit camera around the point of interest (the z = 0 plane centre).
  // Every layer is placed in a 3D world measured on a 960x540 reference frame
  // (so preview and every export size share the same geometry). The camera
  // sits at distance `dist` on the +Z side, orbits by yaw (Orbit) and pitch
  // (Tilt), trucks by Pan X/Y, dollies with camZ and zooms with camZoom. A
  // layer's centre is projected through the pinhole model; the layer plane is
  // foreshortened by cos(yaw) horizontally and cos(pitch) vertically, so Tilt
  // and Orbit also turn layers that sit exactly on the pivot plane.
  const zUnits = clamp(Number(props.z) || 0, -100, 100) * 4;
  const dist = Math.max(140, 1000 - clamp(Number(cam.z) || 0, -100, 100) * 4);
  const zoom = clamp(Number(cam.zoom ?? 100) || 100, 10, 400) / 100;
  const yaw = (clamp(Number(cam.rotY) || 0, -80, 80) * Math.PI) / 180;
  const pitch = (clamp(Number(cam.rotX) || 0, -80, 80) * Math.PI) / 180;
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  // World position of the layer centre relative to the camera pivot.
  const x0 = base.x * (960 / w);
  const y0 = base.y * (540 / h);
  // Camera-space coordinates (right, up, depth in front of the camera).
  // Pan trucks the camera along its right/up axes, so it subtracts after the
  // rotation has placed the layer in camera space.
  const xc = x0 * cy - zUnits * sy - (Number(cam.x) || 0) * 9.6;
  const yc = (x0 * sy + zUnits * cy) * sp + y0 * cp - (Number(cam.y) || 0) * 5.4;
  const zc = dist - x0 * sy * cp + y0 * sp - zUnits * cy * cp;
  const depth = (1000 * zoom) / Math.max(140, zc);
  return {
    x: xc * depth * (w / 960),
    y: yc * depth * (h / 540),
    scale: base.scale * depth,
    scaleX: base.scale * depth * Math.max(0.15, cy),
    scaleY: base.scale * depth * Math.max(0.15, cp),
    rotation: base.rotation + (Number(cam.rotZ) || 0),
  };
}

/* ---------------- Content painting & motion tile ---------------- */

/** Paint the raw content of a clip, centred on the current canvas origin. */
function paintClipContent(ctx, clip, local, props, env, w, h) {
  if (clip.kind === 'text') {
    const P = clip.props || {};
    const needShadow = P.shadow !== false;
    const prevFilter = ctx.filter;
    if (needShadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = Math.max(2, 10 * (h / 1080));
      ctx.shadowOffsetY = Math.max(1, 4 * (h / 1080));
    }
    drawTextContent(ctx, w, h, clip, props, local);
    ctx.filter = prevFilter;
  } else if (clip.kind === 'solid') {
    ctx.fillStyle = props.solidColor || '#ff5b5b';
    ctx.fillRect(-w / 2, -h / 2, w, h);
  } else if (clip.kind === 'compound' && clip.compound && clip.compound.project) {
    // Each nesting depth gets its own scratch buffer so nested compounds
    // never overwrite the frame their parent compound is still drawing.
    const depth = (env && env.compoundDepth) || 0;
    const child = getScratch(`compoundChild@${depth}`, w, h);
    const cctx = child.getContext('2d');
    cctx.setTransform(1, 0, 0, 1, 0, 0);
    cctx.globalAlpha = 1;
    cctx.globalCompositeOperation = 'source-over';
    cctx.filter = 'none';
    cctx.clearRect(0, 0, w, h);
    const childEnv = env ? { ...env, inCompound: true, compoundDepth: depth + 1 } : env;
    if (env && typeof env.getCamera === 'function') childEnv.outerCamera = () => env.getCamera();
    renderProjectFrame(child, clip.compound.project, clamp(local, 0, clip.duration), childEnv);
    ctx.drawImage(child, -w / 2, -h / 2, w, h);
  } else {
    const src = getClipSource(clip, local, env);
    if (src) drawCover(ctx, src.source, src.sw, src.sh, w, h, props.fit);
  }
}

/** Repeat the rendered clip in a mirrored tile grid (Transform > Motion Tile). */
function drawMotionTile(ctx, src, w, h, props) {
  const amt = clamp((Number(props.tile) || 0) / 100, 0, 1);
  const n = clamp(2 + Math.round(amt * 4), 2, 6);
  const ts = clamp((Number(props.tileScale) || 100) / 100, 0.25, 2);
  const tw = (w / n) * ts;
  const th = (h / n) * ts;
  const ox = ((Number(props.tileOffsetX) || 0) / 100) * tw;
  const oy = ((Number(props.tileOffsetY) || 0) / 100) * th;
  const mirror = props.tileMirror !== false;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2 - 2, -h / 2 - 2, w + 4, h + 4);
  ctx.clip();
  const c0 = Math.floor((-w / 2 - ox) / tw) - 1;
  const c1 = Math.ceil((w / 2 - ox) / tw) + 1;
  const r0 = Math.floor((-h / 2 - oy) / th) - 1;
  const r1 = Math.ceil((h / 2 - oy) / th) + 1;
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const x0 = col * tw + ox;
      const y0 = row * th + oy;
      ctx.save();
      ctx.translate(x0 + tw / 2, y0 + th / 2);
      const flipX = mirror && (Math.abs(col) % 2 === 1);
      const flipY = mirror && (Math.abs(row) % 2 === 1);
      if (flipX) ctx.scale(-1, 1);
      if (flipY) ctx.scale(1, -1);
      ctx.drawImage(src, -tw / 2, -th / 2, tw, th);
      ctx.restore();
    }
  }
  ctx.restore();
}

/** Render one clip (not adjustment or transition) into a cleared buffer. */
export function renderClipToBuffer(buf, clip, local, env) {
  const w = buf.width, h = buf.height;
  const ctx = buf.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.clearRect(0, 0, w, h);
  if (clip.kind === 'adjustment' || clip.kind === 'camera') return;

  const props = resolveProps(clip, local);
  const tfx = resolveFxTransform(clip, local);
  const co = resolveColor(clip, local);
  const activeFx = collectEffects(clip, local);
  localTimeRef = local;
  const motion = collectMotion(activeFx, local, w, h);
  const css = colorCss(co, { ...props, blur: (props.blur || 0) + tfx.blur }, activeFx, w);

  ctx.save();
  if (css) ctx.filter = css;
  applyCanvasMotion(ctx, w, h, motion);
  const camera = env && typeof env.getCamera === 'function' ? env.getCamera() : null;
  const base = cameraLayerTransform(props, camera, w, h, {
    x: ((props.x + tfx.x) / 100) * w,
    y: ((props.y + tfx.y) / 100) * h,
    scale: Math.max(0.01, (props.scale / 100) * (tfx.scale / 100)),
    rotation: props.rotation + tfx.rotation,
  });
  ctx.translate(w / 2 + base.x, h / 2 + base.y);
  ctx.rotate((base.rotation * Math.PI) / 180);
  ctx.scale(base.scaleX ?? base.scale, base.scaleY ?? base.scale);
  if (Math.abs(tfx.skew) > 0.01) {
    // Skew along an axis: rotate to the axis, shear X, rotate back.
    const k = clamp(tfx.skew / 100, -1, 1);
    const a = (tfx.skewDirection * Math.PI) / 180;
    ctx.rotate(a);
    ctx.transform(1, 0, k, 1, 0, 0);
    ctx.rotate(-a);
  }
  if (props.flipH) ctx.scale(-1, 1);
  if (props.flipV) ctx.scale(1, -1);
  const tileOn = (Number(props.tile) || 0) > 0.5 && clip.kind !== 'adjustment' && clip.kind !== 'camera';
  if (tileOn) {
    const srcBuf = getScratch(sdKey(env, 'tileSrc'), w, h);
    const sctx = srcBuf.getContext('2d');
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = 'source-over';
    sctx.filter = 'none';
    sctx.clearRect(0, 0, w, h);
    sctx.save();
    sctx.translate(w / 2, h / 2);
    paintClipContent(sctx, clip, local, props, env, w, h);
    sctx.restore();
    // Draw the un-tiled content into its own buffer before tiling so the
    // tile grid uses clean pixels (no filter recursion or self-copy).
    drawMotionTile(ctx, srcBuf, w, h, props);
  } else {
    paintClipContent(ctx, clip, local, props, env, w, h);
  }
  ctx.restore();
  ctx.filter = 'none';
  // Local AI segmentation: apply a cached matte, or request one for this frame.
  for (const f of activeFx) {
    if (f.inst && f.inst.effectId === 'bg-remove-ai') {
      const matte = getAiMatte(buf, aiMatteContext(clip), aiMatteSourceKey(clip, local));
      if (matte) applyAiMatteToBuffer(buf, matte, f.params);
    }
  }
  applyEffectsAndColor(buf, w, h, co, activeFx, local);
  // Masks cut the finished layer (after effects and color), so the shape also
  // clips the graded and effect-processed picture.
  if (maskIsActive(clip.mask)) applyMaskToCanvas(buf, clip.mask);
}

// AI matte cache identity: asset + every setting that changes which source
// frame is visible. Replacing media, trimming, reversing or remapping then
// never reuses a stale matte.
export function aiMatteContext(clip) {
  const remap = clip.timeRemap && clip.timeRemap.enabled && Array.isArray(clip.timeRemap.keys)
    ? clip.timeRemap.keys.map((k) => `${Number(k.t).toFixed(3)}:${Number(k.value).toFixed(3)}`).join(',')
    : '';
  return [clip.id, clip.assetId || 'none', clip.kind || '', clip.freeze ? 'freeze' : '', Number(clip.inPoint) || 0, Number(clip.speed) || 1, clip.reverse ? 'rev' : 'fwd', remap].join('|');
}

export function aiMatteSourceKey(clip, local) {
  if (clip.kind !== 'video') return 'still';
  if (clip.freeze) return `f${(Math.round((Number(clip.inPoint) || 0) * 8) / 8).toFixed(3)}`;
  const dur = Number(clip.duration) || 0;
  const clamped = Math.max(0, Math.min(dur, local));
  const spd = Number(clip.speed) || 1;
  let st = null;
  if (clip.timeRemap && clip.timeRemap.enabled && Array.isArray(clip.timeRemap.keys) && clip.timeRemap.keys.length >= 2) {
    st = evalTimeRemapAt(clip.timeRemap, clamped);
  }
  if (st == null) {
    const inPoint = Number(clip.inPoint) || 0;
    st = clip.reverse ? inPoint + (dur - clamped) * spd : inPoint + clamped * spd;
  }
  return (Math.round(st * 8) / 8).toFixed(3);
}

export function createBuffer(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function compositeBuffer(ctx, buf, opacity = 1, blend = 'normal') {
  if (opacity <= 0.001) return;
  ctx.save();
  ctx.globalAlpha = clamp(opacity, 0, 1);
  ctx.globalCompositeOperation = BLEND_MODES[blend] || 'source-over';
  ctx.drawImage(buf, 0, 0);
  ctx.restore();
}

function sdKey(env, name) {
  const d = (env && env.compoundDepth) || 0;
  return d ? `${name}@${d}` : name;
}

function adjustmentBuffer(w, h, mainCanvas, clip, local, env) {
  const buf = getScratch(sdKey(env, 'adjust'), w, h);
  const ctx = buf.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.clearRect(0, 0, w, h);
  const props = resolveProps(clip, local);
  const co = resolveColor(clip, local);
  const activeFx = collectEffects(clip, local);
  localTimeRef = local;
  const motion = collectMotion(activeFx, local, w, h);
  const css = colorCss(co, props, activeFx, w);
  ctx.save();
  if (css) ctx.filter = css;
  applyCanvasMotion(ctx, w, h, motion);
  ctx.drawImage(mainCanvas, 0, 0, w, h);
  ctx.restore();
  ctx.filter = 'none';
  applyEffectsAndColor(buf, w, h, co, activeFx, local);
  return { buf, opacity: clamp(props.opacity / 100, 0, 1) };
}

const scratch = {};
function getScratch(key, w, h) {
  let c = scratch[key];
  if (!c) { c = createBuffer(w, h); scratch[key] = c; }
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return c;
}

function transitionAt(clips, time) {
  for (let i = 0; i < clips.length - 1; i++) {
    const a = clips[i], b = clips[i + 1];
    const tr = a.transitionOut;
    if (!tr || !tr.id) continue;
    const boundary = a.start + a.duration;
    if (Math.abs(b.start - boundary) > 0.35) continue;
    const d = clamp(Number(tr.duration) || 0.8, 0.12, Math.min(a.duration, b.duration) * 1.5);
    const half = d / 2;
    if (time >= boundary - half - 1e-5 && time <= boundary + half + 1e-5) {
      return { a, b, tr, p: clamp((time - (boundary - half)) / d, 0, 1) };
    }
  }
  return null;
}

/** Draw a complete project frame onto a preview canvas. */
export function renderProjectFrame(canvas, project, time, env) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  if (project.transparent) {
    ctx.clearRect(0, 0, w, h);
  } else {
    ctx.fillStyle = project.background || '#07090d';
    ctx.fillRect(0, 0, w, h);
  }
  const tracks = project.tracks || [];
  // A 3D Camera only moves layers whose own 3D Layer switch is on. Compound
  // clips inherit the outer frame's camera for their 3D child layers.
  const ownCamera = getActiveCamera(project, time);
  const camera = ownCamera || (env && typeof env.outerCamera === 'function' ? env.outerCamera() : null);
  const frameEnv = env ? { ...env, getCamera: () => camera } : env;
  // Tracks are stored top-to-bottom; composite from bottom to top so
  // adjustment layers act on everything drawn below them.
  for (let ti = tracks.length - 1; ti >= 0; ti--) {
    const track = tracks[ti];
    if (!track || track.hidden) continue;
    if (track.kind === 'audio' || track.kind === 'camera') continue;
    const clips = (track.clips || []).slice().sort((a, b) => a.start - b.start);
    if (!clips.length) continue;

    if (track.kind === 'adjustment') {
      for (const clip of clips) {
        if (time >= clip.start && time < clip.start + clip.duration) {
          const local = clamp(time - clip.start, 0, clip.duration);
          const { buf, opacity } = adjustmentBuffer(w, h, canvas, clip, local, frameEnv);
          compositeBuffer(ctx, buf, opacity, 'normal');
        }
      }
      continue;
    }

    const trans = transitionAt(clips, time);
    if (trans && trans.tr.id) {
      const def = transitionById(trans.tr.id);
      if (def) {
        const bufA = getScratch(sdKey(frameEnv, 'transA'), w, h);
        const bufB = getScratch(sdKey(frameEnv, 'transB'), w, h);
        // Both clips keep advancing through the transition window. Media
        // handles beyond the cut play when the source has them; otherwise
        // the available edge frame holds. The transition is an overlay over
        // the tail of clip A and the head of clip B (centred on the cut).
        const localA = clamp(time - trans.a.start, -0.5, trans.a.duration + 0.5);
        const localB = clamp(time - trans.b.start, -0.5, trans.b.duration + 0.5);
        renderClipToBuffer(bufA, trans.a, localA, frameEnv);
        renderClipToBuffer(bufB, trans.b, localB, frameEnv);
        const params = { ...defaultTransitionParams(def), ...(trans.tr.params || {}) };
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.filter = 'none';
        try { def.render(ctx, bufA, bufB, w, h, trans.p, params); } catch (err) { console.warn('Transition failed', def.id, err); ctx.drawImage(trans.p < 0.5 ? bufA : bufB, 0, 0); }
        ctx.restore();
        continue;
      }
    }

    // Main track magnet: never show the empty background. If other tracks run
    // longer than the main track, hold the last main frame instead of a gap.
    if (track.kind === 'main' && project.mainMagnet) {
      const hasActive = clips.some((c) => time >= c.start - 1e-5 && time < c.start + c.duration - 1e-5);
      if (!hasActive) {
        let hold = null;
        for (const c of clips) if (c.start <= time + 1e-5) hold = c;
        if (!hold) hold = clips[0];
        if (hold) {
          const local = time < hold.start ? 0 : clamp(time - hold.start, 0, hold.duration);
          const buf = getScratch(sdKey(frameEnv, 'layer'), w, h);
          renderClipToBuffer(buf, hold, local, frameEnv);
          const props = resolveProps(hold, local);
          const fxOpacity = resolveFxTransform(hold, local).opacity / 100;
          compositeBuffer(ctx, buf, clamp(props.opacity / 100, 0, 1) * fxOpacity, props.blend);
        }
        continue;
      }
    }

    for (const clip of clips) {
      if (time < clip.start - 1e-5 || time >= clip.start + clip.duration - 1e-5) {
        // Include a clip at the exact end only when it's the last frame of the timeline.
        continue;
      }
      const local = clamp(time - clip.start, 0, clip.duration);
      const buf = getScratch(sdKey(frameEnv, 'layer'), w, h);
      renderClipToBuffer(buf, clip, local, frameEnv);
      const props = resolveProps(clip, local);
      const fxOpacity = resolveFxTransform(clip, local).opacity / 100;
      compositeBuffer(ctx, buf, clamp(props.opacity / 100, 0, 1) * fxOpacity, props.blend);
    }
  }
}

/* ---------------- Card previews (effects, transitions, animations) ---------------- */

function previewClip(image, extra = {}) {
  return {
    id: 'preview-clip', kind: 'image', assetId: 'preview-asset', inPoint: 0, speed: 1, duration: 4, start: 0,
    props: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, blur: 0, fontFamily: '', flipH: false, flipV: false, fit: 'cover', blend: 'normal' },
    color: { ...DEFAULT_COLOR }, effects: [], keyframes: {}, ...extra,
  };
}

function imageEnv(image) {
  const w = (image && (image.naturalWidth || image.width)) || 16;
  const h = (image && (image.naturalHeight || image.height)) || 9;
  return {
    getImage: () => image,
    getVideo: () => null,
    prepareClip: () => {},
    getAssetMeta: () => ({ kind: 'image', width: w, height: h }),
  };
}

export function renderEffectCard(canvas, image, def, time = 0.7) {
  if (!image) return;
  const w = canvas.width, h = canvas.height;
  const buf = getScratch('card', w, h);
  const clip = previewClip(image, { effects: [{ id: 'card-fx', effectId: def.id, enabled: true, params: defaultParams(def) }] });
  renderClipToBuffer(buf, clip, time, imageEnv(image));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(buf, 0, 0);
}

export function renderTransitionCard(canvas, imageA, imageB, def, p = 0.55) {
  if (!imageA || !imageB) return;
  const w = canvas.width, h = canvas.height;
  const bufA = getScratch('cardA', w, h);
  const bufB = getScratch('cardB', w, h);
  const baseClip = previewClip(imageA);
  renderClipToBuffer(bufA, baseClip, 0, imageEnv(imageA));
  renderClipToBuffer(bufB, previewClip(imageB), 0, imageEnv(imageB));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  try { def.render(ctx, bufA, bufB, w, h, clamp(p, 0, 1), defaultTransitionParams(def)); } catch (err) { console.warn('Transition card failed', def.id, err); ctx.drawImage(bufA, 0, 0); }
  ctx.restore();
}

export function renderAnimationCard(canvas, image, def, localTime, duration = 2.4) {
  if (!image) return;
  const w = canvas.width, h = canvas.height;
  const buf = getScratch('card', w, h);
  const keyframes = {};
  for (const k of def.build(duration)) {
    (keyframes[k.path] = keyframes[k.path] || []).push({
      id: 'card-kf', t: k.t, value: k.value, points: k.ease || [0.45, 0, 0.55, 1], easeName: k.easeName || 'Ease In Out',
    });
  }
  for (const key of Object.keys(keyframes)) keyframes[key].sort((a, b) => a.t - b.t);
  let clip;
  if (def.cat === 'text') {
    // Text animation previews render a dummy text clip with the animation attached.
    const base = previewClip(image, { duration, keyframes });
    clip = {
      ...base, kind: 'text', assetId: null,
      animations: [{ id: 'card-anim', animId: def.id, name: def.name }],
      props: {
        ...base.props, text: def.id === 'text-slow-fade-on' || def.id === 'text-fade-out-slow' ? 'Slow\nFade' : 'FADE UP\nWORDS',
        fontSize: 44, fontFamily: '', bold: true, shadow: false, box: false, color: '#ffffff', letterSpacing: 2,
      },
    };
  } else {
    clip = previewClip(image, { duration, keyframes });
  }
  renderClipToBuffer(buf, clip, localTime, imageEnv(image));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#141923');
  bg.addColorStop(1, '#0a0c11');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(buf, 0, 0);
}

export function suggestedAnimationTime(def, duration = 2.4) {
  if (def.cat === 'in') return Math.min(0.55, duration * 0.32);
  if (def.cat === 'out') return duration - Math.min(0.55, duration * 0.32);
  if (def.cat === 'loop') return duration * 0.25;
  return duration * 0.42;
}
