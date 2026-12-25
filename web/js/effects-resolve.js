// DaVinci Resolve-inspired colour page looks built for the real-time canvas
// engine: halation, prism blur, soft glow, film print emulation, mist,
// chromatic aberration, light rays and dreamy diffusion.
import { P, n, clamp, lerp, copyOf, rgbShift, glowOverlay, hash2, boxBlurGray } from './fx-core.js';

const TAU = Math.PI * 2;

function halationPost(data, p, t, w, h) {
  const amount = n(p, 'amount', 46) / 100;
  if (amount <= 0.002) return;
  const threshold = clamp(n(p, 'threshold', 68) / 100, 0.05, 0.98);
  const radius = Math.max(1, Math.round((n(p, 'radius', 42) / 100) * Math.min(w, h) * 0.035));
  const src = copyOf(data);
  const lum = new Float32Array(w * h);
  const t0 = threshold * 255;
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    const l = 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
    const hot = clamp((l - t0) / Math.max(1, 255 - t0), 0, 1);
    lum[j] = hot * hot * 255;
  }
  const blurred = boxBlurGray(lum, w, h, radius);
  const tintR = n(p, 'red', 78) / 100, tintG = n(p, 'orange', 34) / 100;
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    if (data[i + 3] < 4) continue;
    const b = blurred[j] / 255 * amount;
    data[i] = clamp(data[i] + b * 150 * tintR, 0, 255);
    data[i + 1] = clamp(data[i + 1] + b * 92 * tintG, 0, 255);
    data[i + 2] = clamp(data[i + 2] + b * 34 * (1 - tintG * 0.4), 0, 255);
  }
}

function filmLookPost(data, p, t, w, h) {
  const contrast = 1 + (n(p, 'contrast', 18) / 100) * 0.75;
  const fade = n(p, 'fade', 14) / 100;
  const grain = n(p, 'grain', 16) / 100;
  const temp = n(p, 'temperature', 14) / 100;
  const sat = 1 + n(p, 'saturation', -6) / 100 * 0.6;
  const teal = n(p, 'tealShadows', 16) / 100;
  const seed = Math.floor(t * 18);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (data[i + 3] < 4) continue;
      let r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
      // Film S-curve
      r = clamp((r - 0.5) * contrast + 0.5, 0, 1);
      g = clamp((g - 0.5) * contrast + 0.5, 0, 1);
      b = clamp((b - 0.5) * contrast + 0.5, 0, 1);
      const sh = (1 - l) * (1 - l);
      const hi = l * l;
      r += temp * 0.075 * (0.4 + hi) - teal * 0.055 * sh;
      g += temp * 0.012 + teal * 0.012 * sh;
      b += -temp * 0.07 * (0.4 + hi) + teal * 0.07 * sh;
      // Faded print toe lift
      r = r * (1 - fade * 0.18) + fade * 0.055;
      g = g * (1 - fade * 0.18) + fade * 0.06;
      b = b * (1 - fade * 0.18) + fade * 0.075;
      if (grain > 0.002) {
        const v = (hash2(x * 1.13 + seed, y * 1.71 + seed * 0.3) - 0.5) * grain * 0.075 * (0.5 + (1 - Math.abs(l - 0.5) * 2));
        r += v; g += v; b += v;
      }
      data[i] = clamp(r, 0, 1) * 255;
      data[i + 1] = clamp(g, 0, 1) * 255;
      data[i + 2] = clamp(b, 0, 1) * 255;
    }
  }
}

function lightRaysOverlay(ctx, w, h, p, t) {
  const amt = clamp(n(p, 'intensity', 55) / 100, 0, 1);
  if (amt <= 0.004) return;
  const cx = (n(p, 'x', 62) / 100) * w;
  const cy = (n(p, 'y', 34) / 100) * h;
  const len = (n(p, 'length', 62) / 100) * Math.hypot(w, h);
  const rays = Math.max(4, Math.round(n(p, 'rays', 22)));
  const spread = clamp(n(p, 'spread', 42) / 100, 0.02, 1);
  const rot = (n(p, 'rotation', 0) * Math.PI) / 180 + t * Math.sin(t * 0.2) * 0.02;
  const hue = (n(p, 'hue', 38) / 100) * 60;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.translate(cx, cy);
  for (let i = 0; i < rays; i++) {
    const a = ((i + 0.5) / rays - 0.5) * Math.PI * 2 * spread + rot;
    const l = len * (0.55 + 0.45 * Math.sin(i * 12.9 + 1.3) * Math.sin(i * 12.9 + 1.3));
    const width = 0.01 + 0.03 * Math.abs(Math.sin(i * 4.7));
    const g = ctx.createLinearGradient(0, 0, Math.cos(a) * l, Math.sin(a) * l);
    g.addColorStop(0, `hsla(${hue}, 85%, 78%, ${(amt * 0.5).toFixed(3)})`);
    g.addColorStop(0.45, `hsla(${hue - 12}, 85%, 64%, ${(amt * 0.2).toFixed(3)})`);
    g.addColorStop(1, `hsla(${hue - 20}, 85%, 55%, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a - width) * l, Math.sin(a - width) * l);
    ctx.lineTo(Math.cos(a + width) * l, Math.sin(a + width) * l);
    ctx.closePath();
    ctx.fill();
  }
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.min(w, h) * 0.2);
  core.addColorStop(0, `hsla(${hue}, 90%, 92%, ${(amt * 0.7).toFixed(3)})`);
  core.addColorStop(0.35, `hsla(${hue}, 90%, 72%, ${(amt * 0.25).toFixed(3)})`);
  core.addColorStop(1, `hsla(${hue}, 90%, 60%, 0)`);
  ctx.fillStyle = core;
  ctx.fillRect(-w, -h, w * 2, h * 2);
  ctx.restore();
}

export const RESOLVE_EFFECTS = [
  {
    id: 'dr-halation', name: 'Halation · Resolve Inspired', cat: 'resolve',
    desc: 'Warm red-orange film halation that glows around bright highlights using a luminance-threshold bloom pass.',
    params: [
      P('amount', 'Amount', 0, 100, 46, 1, '%'), P('threshold', 'Highlight Threshold', 5, 98, 68, 1, '%'),
      P('radius', 'Halation Radius', 5, 100, 42, 1, '%'), P('red', 'Red Tint', 0, 100, 78, 1, '%'),
      P('orange', 'Orange Spread', 0, 100, 34, 1, '%'),
    ],
    post: (data, p, t, w, h) => halationPost(data, p, w, h),
  },
  {
    id: 'dr-prism-blur', name: 'Prism Blur · Resolve Inspired', cat: 'resolve',
    desc: 'Prismatic lens diffusion: soft blur combined with rotated RGB separation for a spectral edge.',
    params: [
      P('blur', 'Blur', 0, 100, 18, 1, '%'), P('split', 'RGB Split', 0, 100, 32, 1, '%'),
      P('angle', 'Prism Angle', 0, 360, 24, 1, '°'), P('glow', 'Soft Glow', 0, 100, 24, 1, '%'),
    ],
    filter: (p, t, meta) => {
      const b = n(p, 'blur', 18);
      return b > 0.2 ? `blur(${(b * ((meta && meta.w) || 640) / 640 * 0.06).toFixed(2)}px) saturate(1.06)` : 'saturate(1.06)';
    },
    post: (data, p, t, w, h) => {
      const split = n(p, 'split', 32);
      if (split <= 0.2) return;
      rgbShift(data, w, h, split, n(p, 'angle', 24));
    },
    overlay: (ctx, w, h, p) => glowOverlay(ctx, w, h, n(p, 'glow', 24), 30, { blend: 'screen', brightness: 1.15, saturate: 1.2 }),
  },
  {
    id: 'dr-soft-glow', name: 'Soft Glow · Resolve Inspired', cat: 'resolve',
    desc: 'Filmic diffusion filter: gentle highlight bloom with a slight contrast lift and saturation roll-off.',
    params: [
      P('intensity', 'Intensity', 0, 100, 48, 1, '%'), P('radius', 'Spread', 5, 100, 52, 1, '%'),
      P('contrast', 'Contrast', -50, 100, 8, 1, '%'), P('saturation', 'Saturation', -50, 50, 4, 1, '%'),
      P('warmth', 'Warmth', 0, 100, 20, 1, '%'),
    ],
    filter: (p) => `contrast(${(1 + n(p, 'contrast', 8) / 100 * 0.35).toFixed(3)}) saturate(${(1 + n(p, 'saturation', 4) / 100 * 0.5).toFixed(3)})`,
    overlay: (ctx, w, h, p) => {
      const warm = n(p, 'warmth', 20) / 100;
      glowOverlay(ctx, w, h, n(p, 'intensity', 48), n(p, 'radius', 52), {
        blend: 'screen', brightness: 1.14, saturate: 1.08,
        tint: warm > 0.02 ? `rgba(255,${Math.round(240 - warm * 55)},${Math.round(224 - warm * 100)},1)` : '',
      });
    },
  },
  {
    id: 'dr-film-look', name: 'Film Look · Resolve Inspired', cat: 'resolve',
    desc: 'Print-film grade with an S-curve, teal shadows, warm highlights, faded toe lift and live film grain.',
    params: [
      P('contrast', 'Contrast', -50, 100, 18, 1, '%'), P('fade', 'Fade / Lift', 0, 100, 14, 1, '%'),
      P('grain', 'Film Grain', 0, 100, 16, 1, '%'), P('temperature', 'Warmth', -100, 100, 14, 1, '%'),
      P('saturation', 'Saturation', -100, 100, -6, 1, '%'), P('tealShadows', 'Teal Shadows', 0, 100, 16, 1, '%'),
    ],
    post: (data, p, t, w, h) => filmLookPost(data, p, t, w, h),
    overlay: (ctx, w, h, p) => {
      if (n(p, 'vignette', 0) <= 0.2) return;
      const amt = clamp(n(p, 'vignette', 0) / 100, 0, 1);
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.34, w / 2, h / 2, Math.hypot(w, h) * 0.55);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${(amt * 0.7).toFixed(3)})`);
      ctx.save(); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); ctx.restore();
    },
  },
  {
    id: 'dr-mist', name: 'Mist · Resolve Inspired', cat: 'resolve',
    desc: 'Atmospheric mist filter that lifts shadows and blooms highlights into a soft, hazy diffusion.',
    params: [
      P('intensity', 'Mist Amount', 0, 100, 44, 1, '%'), P('radius', 'Diffusion', 5, 100, 58, 1, '%'),
      P('lift', 'Shadow Lift', 0, 100, 22, 1, '%'), P('tint', 'Mist Warmth', 0, 100, 28, 1, '%'),
    ],
    filter: (p) => `contrast(${(1 - n(p, 'lift', 22) / 100 * 0.22).toFixed(3)}) brightness(${(1 + n(p, 'lift', 22) / 100 * 0.12).toFixed(3)})`,
    overlay: (ctx, w, h, p) => {
      const lift = n(p, 'lift', 22) / 100;
      ctx.save();
      ctx.fillStyle = `rgba(235,232,225,${(lift * 0.12).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
      const warm = n(p, 'tint', 28) / 100;
      glowOverlay(ctx, w, h, n(p, 'intensity', 44), n(p, 'radius', 58), {
        blend: 'screen', brightness: 1.1, saturate: 0.92,
        tint: `rgba(255,${Math.round(245 - warm * 30)},${Math.round(235 - warm * 60)},1)`,
      });
    },
  },
  {
    id: 'dr-chromatic-aberration', name: 'Chromatic Aberration · Resolve Inspired', cat: 'resolve',
    desc: 'Lens chromatic aberration with RGB channel offset, radial edge spread and optional softness.',
    params: [
      P('amount', 'Amount', 0, 100, 36, 1, '%'), P('angle', 'Angle', 0, 360, 0, 1, '°'),
      P('softness', 'Softness', 0, 100, 12, 1, '%'), P('glow', 'Highlight Bloom', 0, 100, 0, 1, '%'),
    ],
    filter: (p) => {
      const s = n(p, 'softness', 12);
      return s > 0.2 ? `blur(${(s * 0.018).toFixed(2)}px)` : '';
    },
    post: (data, p, t, w, h) => {
      const amt = n(p, 'amount', 36);
      if (amt <= 0.2) return;
      rgbShift(data, w, h, amt, n(p, 'angle', 0));
    },
    overlay: (ctx, w, h, p) => {
      const glow = n(p, 'glow', 0);
      if (glow > 0.2) glowOverlay(ctx, w, h, glow, 34, { blend: 'screen', brightness: 1.16, saturate: 1.1 });
    },
  },
  {
    id: 'dr-light-rays', name: 'Light Rays · Resolve Inspired', cat: 'resolve',
    desc: 'Volumetric sun rays radiating from a movable light source with hue, spread and length controls.',
    params: [
      P('intensity', 'Intensity', 0, 100, 56, 1, '%'), P('length', 'Ray Length', 15, 100, 62, 1, '%'),
      P('rays', 'Ray Count', 4, 48, 22, 1, ''), P('spread', 'Spread', 4, 100, 42, 1, '%'),
      P('x', 'Light X', 0, 100, 62, 1, '%'), P('y', 'Light Y', 0, 100, 34, 1, '%'),
      P('hue', 'Warmth', 0, 100, 38, 1, '%'), P('rotation', 'Rotation', 0, 360, 0, 1, '°'),
    ],
    overlay: (ctx, w, h, p, t) => lightRaysOverlay(ctx, w, h, p, t),
  },
  {
    id: 'dr-dreamy-blur', name: 'Dreamy Blur · Resolve Inspired', cat: 'resolve',
    desc: 'Vintage diffusion: soft focus blur with lifted saturation and a pearlescent highlight bloom.',
    params: [
      P('blur', 'Blur', 0, 100, 22, 1, '%'), P('bloom', 'Bloom', 0, 100, 46, 1, '%'),
      P('radius', 'Bloom Spread', 5, 100, 48, 1, '%'), P('saturation', 'Saturation', -50, 50, 8, 1, '%'),
      P('vignette', 'Soft Vignette', 0, 100, 18, 1, '%'),
    ],
    filter: (p, t, meta) => {
      const b = n(p, 'blur', 22);
      return `blur(${(b * (((meta && meta.w) || 640) / 640) * 0.065).toFixed(2)}px) saturate(${(1 + n(p, 'saturation', 8) / 100 * 0.55).toFixed(3)})`;
    },
    overlay: (ctx, w, h, p) => {
      glowOverlay(ctx, w, h, n(p, 'bloom', 46), n(p, 'radius', 48), { blend: 'screen', brightness: 1.18, saturate: 1.05, tint: 'rgba(255,238,242,1)' });
      const v = clamp(n(p, 'vignette', 18) / 100, 0, 1) * 0.55;
      if (v > 0.005) {
        const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) * 0.56);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, `rgba(0,0,0,${v.toFixed(3)})`);
        ctx.save(); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); ctx.restore();
      }
    },
  },
  {
    id: 'dr-color-warper', name: 'Color Warper · Resolve Inspired', cat: 'resolve',
    desc: 'Hue-vs-saturation warper that rotates and intensifies colours into stylised palettes in real time.',
    params: [
      P('hueShift', 'Hue Rotate', -180, 180, 0, 1, '°'), P('saturation', 'Saturation', -100, 100, 20, 1, '%'),
      P('warmth', 'Warm / Cool', -100, 100, 12, 1, ''), P('amount', 'Mix', 0, 100, 100, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const mix = n(p, 'amount', 100) / 100;
      if (mix <= 0.002) return;
      const hs = (n(p, 'hueShift', 0) * Math.PI) / 180;
      const sat = 1 + n(p, 'saturation', 20) / 100;
      const warm = n(p, 'warmth', 12) / 100;
      const cosA = Math.cos(hs), sinA = Math.sin(hs);
      // Rotation matrix around the luminance axis (Rodrigues) for hue rotate.
      const k = 1 / 3, s = sinA / Math.sqrt(3), c = cosA;
      const m00 = c + (1 - c) * k, m01 = (1 - c) * k - s, m02 = (1 - c) * k + s;
      const m10 = (1 - c) * k + s, m11 = c + (1 - c) * k, m12 = (1 - c) * k - s;
      const m20 = (1 - c) * k - s, m21 = (1 - c) * k + s, m22 = c + (1 - c) * k;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 4) continue;
        let r = data[i], g = data[i + 1], b = data[i + 2];
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const hr = m00 * r + m01 * g + m02 * b, hg = m10 * r + m11 * g + m12 * b, hb = m20 * r + m21 * g + m22 * b;
        let nr = l + (hr - l) * sat + warm * 22;
        let ng = l + (hg - l) * sat + warm * 5;
        let nb = l + (hb - l) * sat - warm * 22;
        data[i] = clamp(r + (nr - r) * mix, 0, 255);
        data[i + 1] = clamp(g + (ng - g) * mix, 0, 255);
        data[i + 2] = clamp(b + (nb - b) * mix, 0, 255);
      }
    },
  },
];
