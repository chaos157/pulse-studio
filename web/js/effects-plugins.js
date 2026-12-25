// Plugin-inspired looks: Twixtor-style speed ramping, Glitchify, Magic Bullet
// Looks and Deep Glow. These are original real-time approximations for the
// canvas engine — no third-party plugin binaries or OFX code are used.
import { P, n, clamp, lerp, copyOf, sampleBilinear, remap, glowOverlay, getTmp, hash, hash2 } from './fx-core.js';

const TAU = Math.PI * 2;

function speedWarpOverlay(ctx, w, h, p, t) {
  const speed = clamp(n(p, 'speed', 65) / 100, 0, 1);
  if (speed <= 0.01) return;
  const cx = w / 2, cy = h / 2;
  const streaks = Math.max(0, Math.round(n(p, 'streaks', 18)));
  const alpha = clamp(speed * 0.42, 0, 1);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < streaks; i++) {
    const a = (i / Math.max(1, streaks)) * TAU + Math.sin(i * 3.7 + t * 2) * 0.18;
    const reach = Math.hypot(w, h) * 0.55;
    const inner = reach * (0.18 + 0.2 * hash(i + 2));
    const outer = inner + reach * (0.25 + speed * 0.5) * (0.5 + 0.5 * hash(i * 2.1 + 5));
    const g = ctx.createLinearGradient(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner, cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, `rgba(205,235,255,${(alpha * 0.25).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = Math.max(1, (w / 640) * (1.2 + hash(i * 4.3) * 2.4));
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
    ctx.stroke();
  }
  ctx.restore();
}

function glitchPost(data, p, t, w, h) {
  const intensity = clamp(n(p, 'intensity', 48) / 100, 0, 1);
  if (intensity <= 0.004) return;
  const speed = n(p, 'speed', 45) / 100;
  const blocks = Math.max(1, Math.round(n(p, 'blocks', 7)));
  const rgb = clamp(n(p, 'rgb', 55) / 100, 0, 1);
  const scan = clamp(n(p, 'scanlines', 30) / 100, 0, 1);
  const seed = Math.floor(t * (6 + speed * 28));
  let rng = seed * 9301 + 49297;
  const rand = () => { rng = (rng * 9301 + 49297) % 233280; return rng / 233280; };
  const rowShift = new Int16Array(h);
  for (let y = 0; y < h; y++) rowShift[y] = 0;
  for (let b = 0; b < blocks; b++) {
    const y0 = Math.floor(rand() * h);
    const bh = Math.max(2, Math.floor((0.02 + rand() * 0.12) * h));
    const shift = Math.round((rand() - 0.5) * 2 * intensity * w * 0.22);
    for (let y = y0; y < Math.min(h, y0 + bh); y++) rowShift[y] = shift;
  }
  const src = copyOf(data);
  const rgbShift = Math.round(intensity * rgb * (w / 640) * 16);
  const bandTint = new Float32Array(h).fill(1);
  for (let y = 0; y < h; y++) {
    if (scan > 0.01 && (y + seed) % 7 < 2) bandTint[y] = 1 - scan * 0.16;
  }
  for (let y = 0; y < h; y++) {
    const shift = rowShift[y];
    const tint = bandTint[y];
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4;
      const sx = x + shift;
      sampleBilinear(src, w, h, sx + rgbShift, y, data, di, true);
      const r = data[di];
      sampleBilinear(src, w, h, sx, y, data, di, true);
      const g = data[di + 1], a = data[di + 3];
      sampleBilinear(src, w, h, sx - rgbShift, y, data, di, true);
      data[di] = r * tint;
      data[di + 1] = g * tint;
      data[di + 2] = data[di + 2] * tint;
      data[di + 3] = a;
    }
  }
  // Random bright dropped-signal blocks.
  const drops = Math.floor(intensity * 3 + rand() * 2);
  for (let d = 0; d < drops; d++) {
    if (rand() > 0.55) continue;
    const bx = Math.floor(rand() * w * 0.8), by = Math.floor(rand() * h * 0.85);
    const bw = Math.floor((0.04 + rand() * 0.14) * w), bh = Math.max(2, Math.floor((0.01 + rand() * 0.04) * h));
    const col = rand() > 0.5 ? [120, 245, 255] : [255, 85, 190];
    const k = 0.35 + rand() * 0.4;
    for (let y = by; y < Math.min(h, by + bh); y++) {
      for (let x = bx; x < Math.min(w, bx + bw); x++) {
        const i = (y * w + x) * 4;
        data[i] = lerp(data[i], col[0], k);
        data[i + 1] = lerp(data[i + 1], col[1], k);
        data[i + 2] = lerp(data[i + 2], col[2], k);
      }
    }
  }
}

export const PLUGIN_EFFECTS = [
  {
    id: 'tw-speed-warp', previewOnly: true, name: 'Speed Warp · Twixtor Inspired', cat: 'plugins',
    desc: 'Twixtor-style speed-ramp look with directional smear, radial warp streaks and frame-blend softness. Stylised approximation, not optical-flow retiming.',
    params: [
      P('speed', 'Speed Ramp', 0, 100, 64, 1, '%'), P('warp', 'Frame Warp', 0, 100, 28, 1, '%'),
      P('blur', 'Motion Blur', 0, 100, 22, 1, '%'), P('streaks', 'Warp Streaks', 0, 40, 18, 1, ''),
      P('saturation', 'Saturation', -50, 50, 6, 1, '%'),
    ],
    filter: (p, t, meta) => {
      const b = n(p, 'blur', 22);
      const s = n(p, 'saturation', 6);
      return `blur(${(b * (((meta && meta.w) || 640) / 640) * 0.11).toFixed(2)}px) saturate(${(1 + s / 100 * 0.5).toFixed(3)})`;
    },
    post: (data, p, t, w, h) => {
      const warp = n(p, 'warp', 28) / 100;
      if (warp <= 0.004) return;
      const speed = n(p, 'speed', 64) / 100;
      const half = Math.min(w, h) / 2;
      const amp = warp * 0.28;
      const dir = Math.sin(t * (0.4 + speed * 2.2)) * 0.75;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const r = Math.hypot(nx, ny);
        const z = 1 + dir * amp * (0.35 + r * r);
        const bend = Math.sin(nx * 4.1 + t * 1.3) * amp * 0.22;
        out[0] = w / 2 + (nx * z) * half;
        out[1] = h / 2 + (ny * z + bend * Math.sin(ny * 3.2)) * half;
      });
    },
    overlay: (ctx, w, h, p, t) => speedWarpOverlay(ctx, w, h, p, t),
  },
  {
    id: 'glitchify', name: 'Glitchify · Plugin Inspired', cat: 'plugins',
    desc: 'Digital glitch engine: block row displacement, RGB channel tearing, scanning line flicker and dropped-signal colour blocks.',
    params: [
      P('intensity', 'Intensity', 0, 100, 48, 1, '%'), P('blocks', 'Glitch Blocks', 1, 24, 7, 1, ''),
      P('speed', 'Glitch Speed', 0, 100, 45, 1, '%'), P('rgb', 'RGB Split', 0, 100, 55, 1, '%'),
      P('scanlines', 'Scanline Flicker', 0, 100, 30, 1, '%'),
    ],
    post: (data, p, t, w, h) => glitchPost(data, p, t, w, h),
  },
  {
    id: 'magic-bullet-look', name: 'Magic Bullet Look · Plugin Inspired', cat: 'plugins',
    desc: 'Colourist-style blockbuster grade with teal-orange split toning, filmic contrast, saturation, mojo glow and vignette.',
    params: [
      P('mojo', 'Mojo (Glow)', 0, 100, 38, 1, '%'), P('contrast', 'Contrast', -50, 100, 26, 1, '%'),
      P('saturation', 'Saturation', -100, 100, 14, 1, '%'), P('warmth', 'Warmth', -100, 100, 24, 1, '%'),
      P('teal', 'Teal Shadows', 0, 100, 34, 1, '%'), P('vignette', 'Vignette', 0, 100, 28, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const contrast = 1 + n(p, 'contrast', 26) / 100 * 0.72;
      const sat = 1 + n(p, 'saturation', 14) / 100 * 0.7;
      const warm = n(p, 'warmth', 24) / 100;
      const teal = n(p, 'teal', 34) / 100;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 4) continue;
        let r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
        r = (r - 0.5) * contrast + 0.5; g = (g - 0.5) * contrast + 0.5; b = (b - 0.5) * contrast + 0.5;
        const sh = (1 - clamp(l, 0, 1)) ** 2;
        const hi = clamp(l, 0, 1) ** 1.6;
        r += warm * 0.1 * hi - teal * 0.085 * sh;
        g += warm * 0.018 * hi + teal * 0.035 * sh;
        b += -warm * 0.09 * hi + teal * 0.1 * sh;
        const fl = 0.008 * Math.sin((data[i] + data[i + 1] + data[i + 2]) * 0.07);
        r += fl; b -= fl;
        data[i] = clamp(r, 0, 1) * 255;
        data[i + 1] = clamp(g, 0, 1) * 255;
        data[i + 2] = clamp(b, 0, 1) * 255;
      }
    },
    overlay: (ctx, w, h, p) => {
      const mojo = n(p, 'mojo', 38);
      if (mojo > 0.2) glowOverlay(ctx, w, h, mojo, 58, { blend: 'screen', brightness: 1.14, saturate: 1.12, tint: 'rgba(255,214,170,1)' });
      const v = clamp(n(p, 'vignette', 28) / 100, 0, 1);
      if (v > 0.005) {
        const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.32, w / 2, h / 2, Math.hypot(w, h) * 0.56);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(0.65, 'rgba(0,0,0,0)');
        g.addColorStop(1, `rgba(0,0,0,${(v * 0.72).toFixed(3)})`);
        ctx.save(); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); ctx.restore();
      }
    },
  },
  {
    id: 'deep-glow', name: 'Deep Glow · Plugin Inspired', cat: 'plugins',
    desc: 'Multi-scale deep bloom with hot core, wide soft falloff, optional threshold-like tint and subtle lens brightness lift.',
    params: [
      P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('radius', 'Radius', 5, 100, 48, 1, '%'),
      P('spread', 'Wide Spread', 0, 100, 55, 1, '%'), P('tint', 'Tint Warmth', 0, 100, 22, 1, '%'),
      P('pulse', 'Pulse', 0, 100, 0, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const pulse = 1 + (n(p, 'pulse', 0) / 100) * 0.35 * Math.sin(t * 2.4);
      const amt = clamp(n(p, 'intensity', 62) / 100 * pulse, 0, 1.4) * 100;
      if (amt <= 0.3) return;
      const spread = n(p, 'spread', 55);
      const warm = n(p, 'tint', 22) / 100;
      const tint = warm > 0.02 ? `rgba(255,${Math.round(240 - warm * 45)},${Math.round(228 - warm * 95)},1)` : '';
      // Wide base bloom, then a tighter hot core bloom.
      glowOverlay(ctx, w, h, amt * (0.55 + spread / 220), n(p, 'radius', 48) * (0.85 + spread / 90), { tint, blend: 'screen', brightness: 1.2, saturate: 1.12 });
      const tmp = getTmp(w, h, 1);
      tmp.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = clamp(amt / 100 * 0.55, 0, 1);
      ctx.filter = `blur(${Math.max(0.5, (w / 640) * (1 + n(p, 'radius', 48) * 0.02))}px) brightness(1.22)`;
      ctx.drawImage(tmp, 0, 0, w, h);
      ctx.restore();
    },
  },
];
