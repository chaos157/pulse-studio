// Sapphire-inspired effect pack. These are original, lightweight real-time
// approximations built for Pulse Studio's canvas engine — they are not
// GenArts / Boris FX Sapphire OFX plugins and do not load OFX binaries.
import { P, n, clamp, lerp, copyOf, remap, sampleBilinear, getTmp, glowOverlay, hash, hash2, grayscaleArray, edgeMap, boxBlurGray } from './fx-core.js';

const TAU = Math.PI * 2;
const smooth = (v) => { const k = clamp(v, 0, 1); return k * k * (3 - 2 * k); };
const hsv = (h, s, v) => {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), u = v * (1 - (1 - f) * s);
  let r, g, b;
  if (i === 0) { r = v; g = u; b = p; } else if (i === 1) { r = q; g = v; b = p; } else if (i === 2) { r = p; g = v; b = u; }
  else if (i === 3) { r = p; g = q; b = v; } else if (i === 4) { r = u; g = p; b = v; } else { r = v; g = p; b = q; }
  return [r * 255, g * 255, b * 255];
};

function wipeGeom(p, t, w, h) {
  const speed = Math.max(0.02, n(p, 'speed', 28) / 100);
  const spread = clamp(n(p, 'spread', 82) / 100, 0.15, 1);
  const phase = ((t * speed + n(p, 'phase', 0) / 100) % 1 + 1) % 1;
  const prog = smooth(clamp(phase / spread, 0, 1));
  const maxR = Math.hypot(w, h) * 0.78 * clamp(n(p, 'completion', 110) / 100, 0.1, 1.4);
  return {
    cx: (n(p, 'centerX', 50) / 100) * w,
    cy: (n(p, 'centerY', 50) / 100) * h,
    radius: prog * maxR,
    feather: Math.max(2, n(p, 'feather', 12) / 100 * Math.min(w, h) * 0.45),
    phase,
  };
}

function blurMoCurvesOverlay(ctx, w, h, p, t) {
  const mix = clamp(n(p, 'mix', 76) / 100, 0, 1);
  const samples = Math.max(2, Math.min(18, Math.round(n(p, 'samples', 9))));
  const length = (n(p, 'length', 26) / 100) * Math.max(w, h) * 0.22;
  if (mix <= 0.01 || length <= 0.05) return;
  const angle = (n(p, 'angle', 0) * Math.PI) / 180;
  const curve = (n(p, 'curve', 26) / 100) * 1.6;
  const spin = Math.sin(t * 0.35) * (n(p, 'wobble', 0) / 100) * 0.4;
  const snap = getTmp(w, h, 1);
  snap.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 1; i <= samples; i++) {
    const k = i / samples;
    const a = angle + spin + curve * k * k;
    // Curved trail: each sample bends further away from the main direction.
    const dist = length * k;
    const dx = Math.cos(angle + spin + curve * k) * dist;
    const dy = Math.sin(a) * dist;
    ctx.globalAlpha = (mix * 0.42) / samples * (1.2 - k * 0.6);
    ctx.drawImage(snap, dx, dy, w, h);
  }
  ctx.restore();
}

function timeSlicePost(data, p, t, w, h) {
  const slices = Math.max(2, Math.round(n(p, 'slices', 14)));
  const shift = (n(p, 'shift', 26) / 100) * w * 0.55;
  const speed = n(p, 'speed', 35) / 100;
  const angle = (n(p, 'angle', 0) * Math.PI) / 180;
  const chroma = (n(p, 'chroma', 18) / 100) * 0.12;
  if (shift <= 0.01) return;
  const src = copyOf(data);
  const step = Math.max(1, Math.round(h / slices));
  const ca = Math.cos(angle), sa = Math.sin(angle);
  for (let y = 0; y < h; y++) {
    const block = Math.floor(y / step);
    const seed = hash(block * 7.13 + 1.7);
    const wave = Math.sin(t * speed * TAU * 0.45 + block * 1.91 + seed * 3.1);
    const off = wave * shift * (0.35 + seed * 0.65);
    const ox = ca * off, oy = sa * off;
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4;
      sampleBilinear(src, w, h, x + ox, y + oy, data, di, true);
      if (chroma > 0.005) {
        const cd = shift * chroma + 1;
        const cr = ca * cd, cs = sa * cd;
        const r = (sampleBilinear(src, w, h, x + ox + cr, y + oy + cs, data, di, true), data[di]);
        sampleBilinear(src, w, h, x + ox - cr, y + oy - cs, data, di, true);
        data[di] = r;
      }
    }
  }
}

export const SAPPHIRE_EFFECTS = [
  {
    id: 's-shake', name: 'S_Shake · Sapphire Inspired', cat: 'sapphire',
    desc: 'Camera shake with independently adjustable horizontal amplitude, speed, vertical amount and roll. Real-time canvas motion; export uses the Shake motion profile.',
    params: [
      P('amplitude', 'Amplitude', 0, 100, 42, 1, '%'), P('speed', 'Speed', 1, 40, 11, 0.5, ''),
      P('vertical', 'Vertical Amount', 0, 100, 85, 1, '%'), P('rotation', 'Rotation', 0, 100, 28, 1, '%'),
    ],
    motion: (p, t) => {
      const amp = n(p, 'amplitude', 42) / 100;
      if (amp <= 0.002) return { active: false };
      const speed = n(p, 'speed', 11);
      const vert = n(p, 'vertical', 85) / 100;
      const rot = n(p, 'rotation', 28) / 100;
      const env = 0.62 + 0.38 * Math.sin(t * 2.15 + 0.7);
      const ph = t * speed * 2.3;
      return {
        active: true,
        dx: (Math.sin(ph) + 0.48 * Math.sin(ph * 2.17 + 1.2) + 0.22 * Math.sin(ph * 3.71 + 0.4)) * amp * 34 * env,
        dy: (Math.cos(ph * 1.31) + 0.45 * Math.sin(ph * 1.73 + 0.5)) * amp * vert * 28 * env,
        angle: Math.sin(ph * 0.77 + 0.6) * rot * 0.02 * env,
        zoom: 1 + 0.012 * amp * Math.sin(ph * 1.1),
      };
    },
  },
  {
    id: 's-blurmocurves', name: 'S_BlurMoCurves · Sapphire Inspired', cat: 'sapphire',
    desc: 'Curved directional motion-blur trail with rotational drift and adjustable sample quality.',
    params: [
      P('length', 'Trail Length', 0, 100, 26, 1, '%'), P('angle', 'Direction', 0, 360, 12, 1, '°'),
      P('curve', 'Curve', -100, 100, 34, 1, '%'), P('samples', 'Samples', 2, 18, 9, 1, ''),
      P('mix', 'Mix', 0, 100, 76, 1, '%'), P('wobble', 'Drift', 0, 100, 0, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => blurMoCurvesOverlay(ctx, w, h, p, t),
  },
  {
    id: 's-timeslice', name: 'S_TimeSlice · Sapphire Inspired', cat: 'sapphire',
    desc: 'Temporal slice displacement: horizontal bands sample offset moments with optional RGB splitting.',
    params: [
      P('slices', 'Slices', 2, 60, 14, 1, ''), P('shift', 'Slice Shift', 0, 100, 26, 1, '%'),
      P('speed', 'Speed', 0, 100, 35, 1, '%'), P('angle', 'Angle', 0, 360, 0, 1, '°'),
      P('chroma', 'RGB Split', 0, 100, 18, 1, '%'),
    ],
    post: (data, p, t, w, h) => timeSlicePost(data, p, t, w, h),
  },
  {
    id: 's-wipecircle', previewOnly: true, name: 'S_WipeCircle · Sapphire Inspired', cat: 'sapphire',
    desc: 'Looping circular alpha wipe with feather, center offset and time controls. Reveals the layer through a growing circle.',
    params: [
      P('speed', 'Speed', 2, 100, 30, 1, '%'), P('spread', 'Wipe Spread', 15, 100, 82, 1, '%'),
      P('feather', 'Feather', 0, 100, 12, 1, '%'), P('centerX', 'Center X', 0, 100, 50, 1, '%'),
      P('centerY', 'Center Y', 0, 100, 50, 1, '%'), P('completion', 'Completion', 10, 140, 110, 1, '%'),
      P('phase', 'Phase', 0, 100, 0, 1, '%'), P('ring', 'Ring Glow', 0, 100, 35, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const g = wipeGeom(p, t, w, h);
      const f = g.feather;
      for (let y = 0; y < h; y++) {
        const dy = y - g.cy;
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 1) continue;
          const d = Math.hypot(x - g.cx, dy);
          data[i + 3] = data[i + 3] * smooth((g.radius - d) / f + 0.5);
        }
      }
    },
    overlay: (ctx, w, h, p, t) => {
      const ringAmt = clamp(n(p, 'ring', 35) / 100, 0, 1);
      const g = wipeGeom(p, t, w, h);
      if (!ringAmt || g.radius <= 1 || g.phase > 0.999) return;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = `rgba(140,210,255,${(ringAmt * 0.45).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.005);
      ctx.shadowColor = 'rgba(120,190,255,0.8)';
      ctx.shadowBlur = Math.min(w, h) * 0.025;
      ctx.beginPath();
      ctx.arc(g.cx, g.cy, g.radius, 0, TAU);
      ctx.stroke();
      ctx.restore();
    },
  },
  {
    id: 's-textureflux', previewOnly: true, name: 'S_TextureFlux · Sapphire Inspired', cat: 'sapphire',
    desc: 'Liquid texture flux that flows the image through animated sine fields with a swirl component.',
    params: [
      P('amount', 'Flux Amount', 0, 100, 16, 1, '%'), P('scale', 'Flow Scale', 5, 100, 36, 1, '%'),
      P('speed', 'Speed', 0, 100, 32, 1, '%'), P('swirl', 'Swirl', 0, 100, 22, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = (n(p, 'amount', 16) / 100) * 0.42;
      if (amt <= 0.001) return;
      const sc = 1 + (n(p, 'scale', 36) / 100) * 5.5;
      const sp = n(p, 'speed', 32) / 100;
      const swirl = (n(p, 'swirl', 22) / 100) * 0.35;
      const half = Math.min(w, h) / 2;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const dx = Math.sin(ny * sc + t * sp * 3.1) * amt + Math.sin(nx * sc * 0.63 - t * sp * 2.3 + 1.2) * amt * 0.55;
        const dy = Math.cos(nx * sc * 1.07 - t * sp * 2.7) * amt + Math.sin(ny * sc * 1.31 + t * sp * 1.9 + 0.4) * amt * 0.55;
        let px = nx + dx * 2.1, py = ny + dy * 2.1;
        if (swirl > 0.002) {
          const r = Math.hypot(px, py);
          const ang = Math.sin(t * sp * 1.7 + r * 3.2) * swirl * (1 - clamp(r * 0.35, 0, 0.8));
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const rx = px * ca - py * sa, ry = px * sa + py * ca;
          px = rx; py = ry;
        }
        out[0] = w / 2 + px * half;
        out[1] = h / 2 + py * half;
      });
    },
  },
  {
    id: 's-texturefolded', previewOnly: true, name: 'S_TextureFolded · Sapphire Inspired', cat: 'sapphire',
    desc: 'Folds and mirrors the image into kaleidoscopic tiles with rotation, zoom and animated drift.',
    params: [
      P('folds', 'Folds', 1, 12, 3, 1, ''), P('zoom', 'Zoom', 25, 200, 100, 1, '%'),
      P('angle', 'Angle', 0, 360, 0, 1, '°'), P('shiftX', 'Drift X', -50, 50, 0, 1, '%'),
      P('shiftY', 'Drift Y', -50, 50, 0, 1, '%'), P('speed', 'Drift Speed', 0, 100, 18, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const folds = clamp(n(p, 'folds', 3), 1, 12);
      const zoom = clamp(n(p, 'zoom', 100) / 100, 0.1, 3);
      const ang = (n(p, 'angle', 0) * Math.PI) / 180;
      const sp = n(p, 'speed', 18) / 100;
      const sx = n(p, 'shiftX', 0) / 100 + Math.sin(t * sp * 2.1) * sp * 0.35;
      const sy = n(p, 'shiftY', 0) / 100 + Math.cos(t * sp * 1.7) * sp * 0.35;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const tri = (v) => { const m = ((v % 2) + 2) % 2; return m > 1 ? 2 - m : m; };
      remap(data, w, h, (x, y, nx, ny, out) => {
        const px = (x + 0.5) / w - 0.5, py = (y + 0.5) / h - 0.5;
        const rx = (px * ca - py * sa) * zoom * folds + 0.5 + sx;
        const ry = (px * sa + py * ca) * zoom * folds + 0.5 + sy;
        out[0] = tri(rx) * (w - 1);
        out[1] = tri(ry) * (h - 1);
      });
    },
  },
  {
    id: 's-glow', name: 'S_Glow · Sapphire Inspired', cat: 'sapphire',
    desc: 'Soft optical bloom that lifts highlights with adjustable threshold-like intensity and radius.',
    params: [
      P('intensity', 'Intensity', 0, 100, 55, 1, '%'), P('radius', 'Radius', 5, 100, 46, 1, '%'),
      P('warmth', 'Warmth', 0, 100, 25, 1, '%'),
    ],
    overlay: (ctx, w, h, p) => {
      const intensity = n(p, 'intensity', 55);
      const warm = n(p, 'warmth', 25) / 100;
      const tint = warm > 0.02 ? `rgba(255,${Math.round(235 - warm * 80)},${Math.round(215 - warm * 130)},1)` : '';
      glowOverlay(ctx, w, h, intensity, n(p, 'radius', 46), { tint, blend: 'screen', brightness: 1.2, saturate: 1.1 });
    },
  },
  {
    id: 's-edge-rays', name: 'S_Edge Rays · Sapphire Inspired', cat: 'sapphire',
    desc: 'Light rays radiating from a movable point with soft falloff and slow rotation.',
    params: [
      P('intensity', 'Intensity', 0, 100, 46, 1, '%'), P('length', 'Ray Length', 15, 100, 58, 1, '%'),
      P('rays', 'Rays', 4, 40, 18, 1, ''), P('speed', 'Rotation Speed', 0, 100, 14, 1, '%'),
      P('x', 'Center X', 0, 100, 50, 1, '%'), P('y', 'Center Y', 0, 100, 45, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = clamp(n(p, 'intensity', 46) / 100, 0, 1);
      if (amt <= 0.005) return;
      const count = Math.max(3, Math.round(n(p, 'rays', 18)));
      const len = (n(p, 'length', 58) / 100) * Math.hypot(w, h);
      const cx = (n(p, 'x', 50) / 100) * w, cy = (n(p, 'y', 45) / 100) * h;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.translate(cx, cy);
      ctx.rotate(t * (n(p, 'speed', 14) / 100) * 0.9);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * TAU + (hash(i + 3) - 0.5) * 0.35;
        const l = len * (0.45 + 0.55 * hash(i * 2.3 + 7));
        const spread = 0.015 + 0.035 * hash(i * 5.1 + 1);
        const g = ctx.createLinearGradient(0, 0, Math.cos(a) * l, Math.sin(a) * l);
        g.addColorStop(0, `rgba(255,240,214,${(amt * 0.5).toFixed(3)})`);
        g.addColorStop(0.35, `rgba(255,204,148,${(amt * 0.2).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,160,90,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a - spread) * l, Math.sin(a - spread) * l);
        ctx.lineTo(Math.cos(a + spread) * l, Math.sin(a + spread) * l);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 's-rainbow', name: 'S_Rainbow · Sapphire Inspired', cat: 'sapphire',
    desc: 'Animated spectral rainbow wash screened over the highlights with adjustable bands, angle and speed.',
    params: [
      P('amount', 'Amount', 0, 100, 42, 1, '%'), P('bands', 'Bands', 0.2, 6, 1, 0.1, ''),
      P('angle', 'Angle', 0, 360, 35, 1, '°'), P('speed', 'Flow Speed', 0, 100, 20, 1, '%'),
      P('saturation', 'Saturation', 0, 100, 82, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = n(p, 'amount', 42) / 100;
      if (amt <= 0.002) return;
      const bands = n(p, 'bands', 1);
      const ang = (n(p, 'angle', 35) * Math.PI) / 180;
      const sp = n(p, 'speed', 20) / 100;
      const sat = n(p, 'saturation', 82) / 100;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const scale = 1 / Math.max(1, w * Math.abs(ca) + h * Math.abs(sa));
      for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i += 4) {
          if (data[i + 3] < 4) continue;
          const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
          const hue = (x * ca + y * sa) * scale * bands + t * sp * 0.3;
          const c = hsv(hue, sat, 1);
          const k = amt * (0.22 + 0.78 * l) * 0.85;
          data[i] = clamp(data[i] + c[0] * k, 0, 255);
          data[i + 1] = clamp(data[i + 1] + c[1] * k, 0, 255);
          data[i + 2] = clamp(data[i + 2] + c[2] * k, 0, 255);
        }
      }
    },
  },
  {
    id: 's-distortchroma', name: 'S_DistortChroma · Sapphire Inspired', cat: 'sapphire',
    desc: 'Radial chromatic distortion that pulls red and blue channels apart toward the frame edges.',
    params: [
      P('amount', 'Amount', 0, 100, 30, 1, '%'), P('edges', 'Edge Focus', 0, 100, 65, 1, '%'),
      P('zoom', 'Radial Offset', 0, 100, 20, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = n(p, 'amount', 30) / 100;
      if (amt <= 0.002) return;
      const edge = n(p, 'edges', 65) / 100;
      const k0 = amt * (w / 640) * 26;
      const zoom = (n(p, 'zoom', 20) / 100) * amt * 0.08;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const dx = x - w / 2, dy = y - h / 2;
          const rn = Math.hypot(dx, dy) / (Math.hypot(w, h) / 2);
          const k = k0 * (1 - edge + edge * rn * 1.6);
          const g = src[di + 1], a = src[di + 3];
          sampleBilinear(src, w, h, w / 2 + dx * (1 + k / Math.max(w, 1) * 4) + (dx / (Math.hypot(dx, dy) + 1)) * k, h / 2 + dy * (1 + k / Math.max(h, 1) * 4) + (dy / (Math.hypot(dx, dy) + 1)) * k, data, di, true);
          const r = data[di];
          sampleBilinear(src, w, h, w / 2 + dx * (1 - zoom) - (dx / (Math.hypot(dx, dy) + 1)) * k, h / 2 + dy * (1 - zoom) - (dy / (Math.hypot(dx, dy) + 1)) * k, data, di, true);
          data[di] = r;
          data[di + 1] = g;
          data[di + 3] = a;
        }
      }
    },
  },
  {
    id: 's-pixelsort', previewOnly: true, name: 'S_PixelSort · Sapphire Inspired', cat: 'sapphire',
    desc: 'Sorts bright pixel runs by luminance along rows or columns for classic glitch-sort streaks.',
    params: [
      P('threshold', 'Brightness Threshold', 5, 100, 62, 1, '%'), P('direction', 'Horizontal 0 / Vertical 1', 0, 1, 0, 1, ''),
      P('reverse', 'Reverse Order 0 / 1', 0, 1, 0, 1, ''), P('amount', 'Strength', 0, 100, 100, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amount = n(p, 'amount', 100) / 100;
      if (amount <= 0.01) return;
      const threshold = 255 * (1 - clamp(n(p, 'threshold', 62) / 100, 0.02, 1) * 0.82);
      const vertical = n(p, 'direction', 0) >= 0.5;
      const reverse = n(p, 'reverse', 0) >= 0.5;
      const lines = vertical ? w : h;
      const len = vertical ? h : w;
      const stride = vertical ? w * 4 : 4;
      const step = vertical ? 4 : w * 4;
      for (let line = 0; line < lines; line++) {
        let run = [];
        const flush = () => {
          if (run.length > 1) {
            run.sort((a, b) => reverse ? b.l - a.l : a.l - b.l);
            const take = Math.max(1, Math.round(run.length * amount));
            // Blend sorted pixels over the original run (amount = how much of the run is sorted).
            for (let j = 0; j < take; j++) {
              const idx = run[j].i;
              data[idx] = lerp(data[idx], run[j].r, amount);
              data[idx + 1] = lerp(data[idx + 1], run[j].g, amount);
              data[idx + 2] = lerp(data[idx + 2], run[j].b, amount);
              data[idx + 3] = lerp(data[idx + 3], run[j].a, amount);
            }
          }
          run = [];
        };
        for (let k = 0; k < len; k++) {
          const idx = line * stride + k * step;
          if (idx < 0 || idx + 3 >= data.length) continue;
          const l = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
          if (l >= threshold && data[idx + 3] > 8) run.push({ i: idx, l, r: data[idx], g: data[idx + 1], b: data[idx + 2], a: data[idx + 3] });
          else flush();
        }
        flush();
      }
    },
  },
  {
    id: 's-emboss', name: 'S_Emboss · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Relief emboss that lights edges from a chosen angle for a chiselled, metallic or stone-like look.',
    params: [
      P('angle', 'Light Angle', 0, 360, 45, 1, '°'), P('depth', 'Relief Depth', 1, 100, 30, 1, '%'),
      P('amount', 'Amount', 0, 100, 85, 1, '%'), P('contrast', 'Edge Contrast', 10, 300, 120, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 85) / 100, 0, 1);
      if (amt < 0.004) return;
      const ang = (n(p, 'angle', 45) * Math.PI) / 180;
      const depth = Math.max(0.5, (n(p, 'depth', 30) / 100) * Math.min(w, h) * 0.035);
      const dx = Math.cos(ang) * depth, dy = Math.sin(ang) * depth;
      const con = n(p, 'contrast', 120) / 100;
      const src = copyOf(data);
      const pa = new Uint8ClampedArray(4), pb = new Uint8ClampedArray(4);
      const lumAt = (x, y) => {
        sampleBilinear(src, w, h, clamp(x, 0, w - 1), clamp(y, 0, h - 1), pa, 0, true);
        return (0.2126 * pa[0] + 0.7152 * pa[1] + 0.0722 * pa[2]) / 255;
      };
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) { data[i + 3] = src[i + 3]; continue; }
          const l1 = lumAt(x + dx, y + dy);
          const l2 = lumAt(x - dx, y - dy);
          const e = 128 + (l1 - l2) * 420 * con;
          const v = clamp(e, 0, 255);
          data[i] = lerp(src[i], clamp(v * 0.98, 0, 255), amt);
          data[i + 1] = lerp(src[i + 1], clamp(v * 1.0, 0, 255), amt);
          data[i + 2] = lerp(src[i + 2], clamp(v * 1.04, 0, 255), amt);
          data[i + 3] = src[i + 3];
        }
      }
      void pb;
    },
  },
  {
    id: 's-solarize', name: 'S_Solarize · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Solarisation curve with soft threshold and per-channel balance for bold poster-style colour shifts.',
    params: [
      P('threshold', 'Threshold', 0, 100, 55, 1, '%'), P('softness', 'Softness', 0, 100, 18, 1, '%'),
      P('amount', 'Amount', 0, 100, 100, 1, '%'), P('tint', 'Colour Tint', 0, 100, 22, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 100) / 100, 0, 1);
      if (amt < 0.004) return;
      const th = (n(p, 'threshold', 55) / 100) * 255;
      const soft = Math.max(1, (n(p, 'softness', 18) / 100) * 140);
      const tint = n(p, 'tint', 22) / 100;
      const src = copyOf(data);
      for (let i = 0; i < data.length; i += 4) {
        if (src[i + 3] < 4) continue;
        for (let c = 0; c < 3; c++) {
          const v = src[i + c];
          const k = smooth((v - (th - soft)) / (soft * 2));
          let out = lerp(v, 255 - v, k);
          if (tint > 0.01) {
            const hueShift = c === 0 ? 1 + tint * 0.35 : c === 1 ? 1 - tint * 0.12 : 1 + tint * 0.48;
            out = clamp(out * hueShift, 0, 255);
          }
          data[i + c] = lerp(src[i + c], out, amt);
        }
      }
    },
  },
  {
    id: 's-halftone', name: 'S_Halftone · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Print-style halftone dots: brightness becomes dot size per grid cell, in monochrome or colour dots on dark paper.',
    params: [
      P('cell', 'Dot Size', 2, 24, 8, 1, 'px'), P('contrast', 'Contrast', 0, 100, 50, 1, '%'),
      P('mode', 'Colour Dots 1 / Mono 0', 0, 1, 1, 1, ''), P('amount', 'Amount', 0, 100, 100, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const cell = Math.max(2, Math.round(n(p, 'cell', 8) * (w / 640) * 1.6));
      const con = 0.65 + (n(p, 'contrast', 50) / 100) * 1.1;
      const colored = n(p, 'mode', 1) >= 0.5;
      const amt = clamp(n(p, 'amount', 100) / 100, 0, 1);
      if (amt < 0.004) return;
      const src = copyOf(data);
      const px = new Uint8ClampedArray(4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) { data[i + 3] = 0; continue; }
          const cx = (Math.floor(x / cell) + 0.5) * cell;
          const cy = (Math.floor(y / cell) + 0.5) * cell;
          const sx = clamp(cx, 0, w - 1), sy = clamp(cy, 0, h - 1);
          sampleBilinear(src, w, h, sx, sy, px, 0, true);
          const l0 = (0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2]) / 255;
          const l = clamp((l0 - 0.5) * con + 0.5, 0, 1);
          const rad = cell * 0.62 * Math.sqrt(l);
          const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          const dot = clamp((rad - dist) / Math.max(0.75, cell * 0.12) + 0.5, 0, 1);
          let r, g, b;
          if (colored) {
            const paper = 12, pr = 9, pb = 20;
            r = lerp(paper + pr, px[0], dot);
            g = lerp(paper, px[1], dot);
            b = lerp(paper + pb, px[2], dot);
          } else {
            const v = 248 - dot * 232;
            r = g = b = v;
          }
          data[i] = lerp(src[i], r, amt);
          data[i + 1] = lerp(src[i + 1], g, amt);
          data[i + 2] = lerp(src[i + 2], b, amt);
          data[i + 3] = src[i + 3];
        }
      }
    },
  },
  {
    id: 's-kaleido', name: 'S_Kaleidoscope · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Mirrored kaleidoscope with adjustable segment count, rotation, zoom and center point.',
    params: [
      P('segments', 'Segments', 2, 16, 6, 1, ''), P('angle', 'Rotation', 0, 360, 0, 1, '°'),
      P('zoom', 'Zoom', 40, 160, 95, 1, '%'), P('centerX', 'Center X', 0, 100, 50, 1, '%'),
      P('centerY', 'Center Y', 0, 100, 50, 1, '%'), P('speed', 'Spin Speed', 0, 100, 10, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const segs = Math.max(2, Math.round(n(p, 'segments', 6)));
      const rot = (n(p, 'angle', 0) * Math.PI) / 180 + t * (n(p, 'speed', 10) / 100) * 0.5;
      const zoom = clamp(n(p, 'zoom', 95) / 100, 0.2, 2.5);
      const cx = (n(p, 'centerX', 50) / 100) * w, cy = (n(p, 'centerY', 50) / 100) * h;
      const half = Math.min(w, h) / 2;
      const sector = TAU / segs;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const dx = (x - cx) / half, dy = (y - cy) / half;
        const r = Math.hypot(dx, dy);
        let a = Math.atan2(dy, dx) - rot;
        let wa = ((a % sector) + sector) % sector;
        if (wa > sector / 2) wa = sector - wa;
        const rr = r / zoom;
        out[0] = clamp(cx + Math.cos(wa) * rr * half, 0, w - 1);
        out[1] = clamp(cy + Math.sin(wa) * rr * half, 0, h - 1);
      });
    },
  },
  {
    id: 's-wave', name: 'S_Wave · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Liquid ripple distortion that waves the picture with adjustable amplitude, wavelength and flow speed.',
    params: [
      P('amplitude', 'Amplitude', 0, 100, 28, 1, '%'), P('wavelength', 'Wavelength', 10, 100, 32, 1, '%'),
      P('speed', 'Flow Speed', 0, 100, 26, 1, '%'), P('direction', 'Vertical Ripple 1 / Horizontal 0', 0, 1, 0, 1, ''),
    ],
    post: (data, p, t, w, h) => {
      const amp = (n(p, 'amplitude', 28) / 100) * Math.min(w, h) * 0.085;
      if (amp < 0.08) return;
      const wl = Math.max(8, (n(p, 'wavelength', 32) / 100) * Math.min(w, h) * 1.15);
      const sp = (n(p, 'speed', 26) / 100) * 3.2;
      const vertical = n(p, 'direction', 0) >= 0.5;
      const src = copyOf(data);
      const k = TAU / wl;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const wx = Math.sin(y * k + t * sp) * amp + Math.sin(y * k * 0.53 - x * k * 0.31 + t * sp * 0.7) * amp * 0.4;
          const wy = Math.cos(x * k * 1.05 + t * sp * 0.85) * amp * 0.8 + Math.sin(x * k * 0.47 + y * k * 0.29 - t * sp * 0.6) * amp * 0.35;
          const dx = vertical ? wy : wx;
          const dy = vertical ? wx : wy;
          sampleBilinear(src, w, h, x + dx, y + dy, data, di, true);
        }
      }
    },
  },
  {
    id: 's-glint', name: 'S_Glint · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Star-filter glints: bright multi-ray sparkles and a hot core placed over highlights or a chosen position.',
    params: [
      P('x', 'Glint X', 0, 100, 50, 1, '%'), P('y', 'Glint Y', 0, 100, 38, 1, '%'),
      P('rays', 'Rays', 4, 16, 8, 1, ''), P('length', 'Ray Length', 5, 100, 42, 1, '%'),
      P('brightness', 'Brightness', 0, 100, 78, 1, '%'), P('spin', 'Spin Speed', 0, 100, 10, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = clamp(n(p, 'brightness', 78) / 100, 0, 1);
      if (amt < 0.004) return;
      const cx = (n(p, 'x', 50) / 100) * w, cy = (n(p, 'y', 38) / 100) * h;
      const rays = Math.max(4, Math.round(n(p, 'rays', 8)));
      const len = (n(p, 'length', 42) / 100) * Math.hypot(w, h) * 0.55;
      const spin = t * (n(p, 'spin', 10) / 100) * 0.6;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      // Soft halo + hot core.
      const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.min(w, h) * 0.26);
      halo.addColorStop(0, `rgba(255,250,235,${(amt * 0.95).toFixed(3)})`);
      halo.addColorStop(0.25, `rgba(255,225,170,${(amt * 0.42).toFixed(3)})`);
      halo.addColorStop(1, 'rgba(255,190,110,0)');
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(cx, cy, Math.min(w, h) * 0.26, 0, TAU); ctx.fill();
      ctx.translate(cx, cy);
      ctx.rotate(spin);
      for (let i = 0; i < rays; i++) {
        const long = i % 2 === 0;
        const a = (i / rays) * TAU;
        const l = len * (long ? 1 : 0.48) * (0.72 + 0.28 * hash(i * 3.7 + 2.1));
        const spread = (long ? 0.016 : 0.024) + 0.02 * hash(i + 5.3);
        const g = ctx.createLinearGradient(0, 0, Math.cos(a) * l, Math.sin(a) * l);
        g.addColorStop(0, `rgba(255,248,232,${(amt * 0.85).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(255,220,160,${(amt * 0.25).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,200,120,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a - spread) * l, Math.sin(a - spread) * l);
        ctx.lineTo(Math.cos(a + spread) * l, Math.sin(a + spread) * l);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 's-underwater', name: 'S_Underwater · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Underwater refraction: the picture sways through liquid waves and sinks into a cool blue-green depth tint.',
    params: [
      P('amount', 'Wave Amount', 0, 100, 38, 1, '%'), P('speed', 'Flow Speed', 0, 100, 30, 1, '%'),
      P('scale', 'Wave Size', 10, 100, 40, 1, '%'), P('tint', 'Blue Depth', 0, 100, 45, 1, '%'),
      P('brightness', 'Brightness', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = (clamp(n(p, 'amount', 38), 0, 100) / 100) * Math.min(w, h) * 0.05;
      if (amt > 0.05) {
        const sc = 1.2 + (clamp(n(p, 'scale', 40), 10, 100) / 100) * 5.2;
        const sp = (clamp(n(p, 'speed', 30), 0, 100) / 100) * 2.2;
        remap(data, w, h, (x, y, nx, ny, out) => {
          const waveX = Math.sin(ny * sc + t * sp) * 0.6 + Math.sin(nx * sc * 0.7 - t * sp * 0.8 + 1.3) * 0.4;
          const waveY = Math.cos(nx * sc * 0.9 + t * sp * 0.9) * 0.5 + Math.sin(ny * sc * 1.3 - t * sp * 1.1) * 0.5;
          out[0] = clamp(x + waveX * amt * (1 + 0.35 * ny), 0, w - 1);
          out[1] = clamp(y + waveY * amt * 0.75, 0, h - 1);
        });
      }
      const tint = clamp(n(p, 'tint', 45), 0, 100) / 100;
      const bright = 0.85 + (clamp(n(p, 'brightness', 50), 0, 100) / 100) * 0.3;
      if (tint > 0.004 || Math.abs(bright - 1) > 0.01) {
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 4) continue;
          data[i] = clamp(data[i] * (1 - tint * 0.36) * bright + tint * 14, 0, 255);
          data[i + 1] = clamp(data[i + 1] * (1 - tint * 0.06) * bright + tint * 26, 0, 255);
          data[i + 2] = clamp(data[i + 2] * (1 + tint * 0.16) * bright + tint * 24, 0, 255);
        }
      }
    },
  },
  {
    id: 's-lensflare', name: 'S_LensFlare · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Anamorphic lens flare: a hot core, long horizontal blue streak, soft halo and coloured ghost discs along the lens axis.',
    params: [
      P('x', 'Flare X', 0, 100, 72, 1, '%'), P('y', 'Flare Y', 0, 100, 26, 1, '%'),
      P('brightness', 'Brightness', 0, 100, 76, 1, '%'), P('size', 'Size', 5, 100, 42, 1, '%'),
      P('streak', 'Streak Length', 0, 100, 62, 1, '%'), P('ghosts', 'Ghost Discs', 0, 100, 52, 1, '%'),
      P('flicker', 'Flicker', 0, 100, 12, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = clamp(n(p, 'brightness', 76) / 100, 0, 1);
      if (amt <= 0.003) return;
      const cx = clamp(n(p, 'x', 72), 0, 100) / 100 * w;
      const cy = clamp(n(p, 'y', 26), 0, 100) / 100 * h;
      const R = Math.max(8, (clamp(n(p, 'size', 42), 5, 100) / 100) * Math.min(w, h) * 0.42);
      const streak = clamp(n(p, 'streak', 62), 0, 100) / 100;
      const ghosts = clamp(n(p, 'ghosts', 52), 0, 100) / 100;
      const flick = 1 - (clamp(n(p, 'flicker', 12), 0, 100) / 100) * 0.3 * (0.5 + 0.5 * Math.sin(t * 19.0 + Math.sin(t * 5.3) * 2));
      const a = amt * flick;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 3.4);
      halo.addColorStop(0, `rgba(255,236,205,${(a * 0.34).toFixed(3)})`);
      halo.addColorStop(0.45, `rgba(255,190,120,${(a * 0.12).toFixed(3)})`);
      halo.addColorStop(1, 'rgba(255,160,90,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, w, h);
      if (streak > 0.01) {
        const halfLen = Math.max(w * 0.2, R * 6.2 * streak);
        const th = Math.max(1.4, R * 0.085);
        ctx.save();
        ctx.translate(cx, cy);
        const sg = ctx.createLinearGradient(-halfLen, 0, halfLen, 0);
        sg.addColorStop(0, 'rgba(80,150,255,0)');
        sg.addColorStop(0.32, `rgba(96,170,255,${(a * 0.2).toFixed(3)})`);
        sg.addColorStop(0.5, `rgba(190,230,255,${(a * 0.86).toFixed(3)})`);
        sg.addColorStop(0.68, `rgba(96,170,255,${(a * 0.2).toFixed(3)})`);
        sg.addColorStop(1, 'rgba(80,150,255,0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.ellipse(0, 0, halfLen, th, 0, 0, TAU);
        ctx.fill();
        const sg2 = ctx.createLinearGradient(-halfLen * 0.55, 0, halfLen * 0.55, 0);
        sg2.addColorStop(0, 'rgba(255,255,255,0)');
        sg2.addColorStop(0.5, `rgba(255,255,255,${(a * 0.8).toFixed(3)})`);
        sg2.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = sg2;
        ctx.beginPath();
        ctx.ellipse(0, 0, halfLen * 0.55, Math.max(1, th * 0.34), 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      core.addColorStop(0, `rgba(255,252,240,${(a * 0.98).toFixed(3)})`);
      core.addColorStop(0.3, `rgba(255,230,190,${(a * 0.6).toFixed(3)})`);
      core.addColorStop(1, 'rgba(255,180,110,0)');
      ctx.fillStyle = core;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
      if (ghosts > 0.01) {
        const dx = w / 2 - cx, dy = h / 2 - cy;
        const defs = [
          [0.45, 0.1, '150,205,255', 0.34], [0.85, 0.16, '255,160,210', 0.24],
          [1.25, 0.07, '150,255,220', 0.3], [1.7, 0.2, '255,200,130', 0.2],
          [2.15, 0.13, '140,170,255', 0.24], [-0.35, 0.09, '255,170,140', 0.26],
        ];
        for (let i = 0; i < defs.length; i++) {
          const g = defs[i];
          const gx = cx + dx * g[0], gy = cy + dy * g[0];
          const gr = R * g[1] * (1 + 0.12 * Math.sin(t * 1.4 + i * 1.9));
          if (gr < 0.5) continue;
          const rg = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
          rg.addColorStop(0, `rgba(${g[2]},${(a * ghosts * g[3] * 1.25).toFixed(3)})`);
          rg.addColorStop(0.72, `rgba(${g[2]},${(a * ghosts * g[3] * 0.5).toFixed(3)})`);
          rg.addColorStop(1, `rgba(${g[2]},0)`);
          ctx.fillStyle = rg;
          ctx.beginPath(); ctx.arc(gx, gy, gr, 0, TAU); ctx.fill();
        }
      }
      ctx.restore();
    },
  },
  {
    id: 's-zoomblur', name: 'S_ZoomBlur · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Radial zoom blur that streaks the picture outward from a movable center; more samples give smoother streaks.',
    params: [
      P('amount', 'Blur Amount', 0, 100, 58, 1, '%'), P('centerX', 'Center X', 0, 100, 50, 1, '%'),
      P('centerY', 'Center Y', 0, 100, 50, 1, '%'), P('samples', 'Samples', 3, 16, 9, 1, ''),
    ],
    overlay: (ctx, w, h, p) => {
      const amt = clamp(n(p, 'amount', 58) / 100, 0, 1);
      if (amt <= 0.004) return;
      const samples = Math.max(2, Math.min(16, Math.round(n(p, 'samples', 9))));
      const cx = clamp(n(p, 'centerX', 50), 0, 100) / 100 * w;
      const cy = clamp(n(p, 'centerY', 50), 0, 100) / 100 * h;
      const snap = getTmp(w, h, 1);
      snap.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
      const maxZoom = 1 + amt * 0.62;
      const baseAlpha = Math.min(0.92, 0.35 + amt * 0.55);
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      for (let i = samples; i >= 1; i--) {
        const k = i / samples;
        const s = 1 + (maxZoom - 1) * k;
        ctx.globalAlpha = baseAlpha;
        ctx.drawImage(snap, cx * (1 - s), cy * (1 - s), w * s, h * s);
      }
      ctx.restore();
    },
  },
  {
    id: 's-directionblur', name: 'S_DirectionBlur · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Linear directional blur that smears the picture along a chosen angle, like fast pan or whip motion.',
    params: [
      P('length', 'Length', 0, 100, 34, 1, '%'), P('angle', 'Direction', 0, 360, 0, 1, '°'),
      P('samples', 'Samples', 3, 21, 11, 1, ''), P('mix', 'Mix', 0, 100, 85, 1, '%'),
    ],
    overlay: (ctx, w, h, p) => {
      const len = (clamp(n(p, 'length', 34), 0, 100) / 100) * Math.max(w, h) * 0.16;
      const mix = clamp(n(p, 'mix', 85) / 100, 0, 1);
      if (len < 0.25 || mix <= 0.004) return;
      const samples = Math.max(2, Math.min(21, Math.round(n(p, 'samples', 11))));
      const ang = (n(p, 'angle', 0) * Math.PI) / 180;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const snap = getTmp(w, h, 1);
      snap.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.05 + mix * 0.32;
      for (let i = 0; i < samples; i++) {
        const k = (i / (samples - 1) - 0.5) * len;
        ctx.drawImage(snap, ca * k, sa * k, w, h);
      }
      ctx.restore();
    },
  },
  {
    id: 's-caustics', name: 'S_Caustics · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Animated caustic light network: bright water-refraction filaments shimmer across the picture with a cool tint.',
    params: [
      P('intensity', 'Intensity', 0, 100, 46, 1, '%'), P('scale', 'Scale', 10, 100, 44, 1, '%'),
      P('speed', 'Speed', 0, 100, 30, 1, '%'), P('tint', 'Cool Tint', 0, 100, 55, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'intensity', 46) / 100, 0, 1);
      if (amt <= 0.003) return;
      const sc = 1.6 + (clamp(n(p, 'scale', 44), 10, 100) / 100) * 7.5;
      const sp = (clamp(n(p, 'speed', 30), 0, 100) / 100) * 1.9;
      const tint = clamp(n(p, 'tint', 55), 0, 100) / 100;
      const kr = 0.72 + tint * 0.28, kg = 1 - tint * 0.12;
      const inv = 1 / Math.max(w, h);
      for (let y = 0; y < h; y++) {
        const v = y * inv * sc;
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 4) continue;
          const u = x * inv * sc;
          const f1 = Math.sin(u * 3.1 + Math.sin(v * 2.3 + t * sp) * 1.9 + t * sp * 0.7);
          const f2 = Math.sin(v * 3.4 + Math.sin(u * 2.7 - t * sp * 0.8) * 1.7 - t * sp * 0.5);
          const f3 = Math.sin((u + v) * 2.2 - t * sp * 1.1 + Math.sin((u - v) * 1.9 + t * sp * 0.6));
          const ridge = Math.pow(1 - Math.min(1, Math.abs(f1 * f2 + f3 * 0.35)), 3.2);
          const k = amt * ridge * 255;
          data[i] = clamp(data[i] + k * kr, 0, 255);
          data[i + 1] = clamp(data[i + 1] + k * kg, 0, 255);
          data[i + 2] = clamp(data[i + 2] + k, 0, 255);
        }
      }
    },
  },
  {
    id: 's-filmeffect', name: 'S_FilmEffect · Sapphire Inspired', cat: 'sapphire',
    desc: 'Film print look: gentle contrast, warm highlights, lifted fade, animated grain and a soft vignette. Approximated in MP4 export.',
    params: [
      P('contrast', 'Contrast', 0, 100, 45, 1, '%'), P('saturation', 'Saturation', -100, 100, -12, 1, '%'),
      P('grain', 'Grain', 0, 100, 22, 1, '%'), P('vignette', 'Vignette', 0, 100, 35, 1, '%'),
      P('warmth', 'Warmth', -100, 100, 18, 1, '%'), P('fade', 'Fade', 0, 100, 8, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const con = 1 + clamp(n(p, 'contrast', 45), 0, 100) / 100 * 0.5;
      const sat = clamp(1 + n(p, 'saturation', -12) / 100, 0, 3);
      const fade = clamp(n(p, 'fade', 8), 0, 100) / 100;
      const warm = clamp(n(p, 'warmth', 18), -100, 100) / 100;
      const grain = clamp(n(p, 'grain', 22), 0, 100) / 100 * 34;
      const vig = clamp(n(p, 'vignette', 35), 0, 100) / 100;
      const seed = Math.floor(t * 24) * 0.731 + 3.17;
      const lift = fade * 0.055;
      const cx = w / 2, cy = h / 2, inv = 1 / Math.hypot(cx, cy);
      for (let y = 0, i = 0; y < h; y++) {
        const dy = (y - cy) * inv;
        for (let x = 0; x < w; x++, i += 4) {
          if (data[i + 3] < 4) continue;
          let r = (data[i] / 255 - 0.5) * con * sat + 0.5 + lift + 0.03 + warm * 0.07;
          let g = (data[i + 1] / 255 - 0.5) * con * sat + 0.5 + lift + 0.015 + warm * 0.015;
          let b = (data[i + 2] / 255 - 0.5) * con * sat + 0.5 + lift - warm * 0.06;
          if (vig > 0.004) {
            const d = Math.hypot((x - cx) * inv, dy);
            const k = 1 - vig * 0.85 * Math.pow(clamp((d - 0.35) / 0.65, 0, 1), 1.8);
            r *= k; g *= k; b *= k;
          }
          if (grain > 0.05) {
            const nz = (hash(x * 1.31 + seed * 17.7 + y * 0.17) - 0.5) * grain / 255;
            r += nz; g += nz; b += nz;
          }
          data[i] = clamp(r, 0, 1) * 255;
          data[i + 1] = clamp(g, 0, 1) * 255;
          data[i + 2] = clamp(b, 0, 1) * 255;
        }
      }
    },
  },
  {
    id: 's-vignette', name: 'S_Vignette · Sapphire Inspired', cat: 'sapphire',
    desc: 'Soft darkening toward the frame edges with adjustable size, feather and oval-to-circle roundness. Approximated in MP4 export.',
    params: [
      P('amount', 'Amount', 0, 100, 55, 1, '%'), P('size', 'Size', 10, 100, 55, 1, '%'),
      P('softness', 'Softness', 0, 100, 55, 1, '%'), P('roundness', 'Roundness (oval to circle)', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 55) / 100, 0, 1);
      if (amt <= 0.003) return;
      const size = clamp(n(p, 'size', 55) / 100, 0.1, 1);
      const soft = clamp(n(p, 'softness', 55) / 100, 0.02, 1);
      const round = clamp(n(p, 'roundness', 50) / 100, 0, 1);
      const squash = 0.6 + round * 0.4;
      const landscape = w >= h;
      const r0 = 0.15 + size * 0.6;
      const span = 0.12 + soft * 0.8;
      for (let y = 0, i = 0; y < h; y++) {
        let dy = ((y + 0.5) / h - 0.5) * 2;
        if (landscape) dy *= squash;
        for (let x = 0; x < w; x++, i += 4) {
          if (data[i + 3] < 4) continue;
          let dx = ((x + 0.5) / w - 0.5) * 2;
          if (!landscape) dx *= squash;
          const d = Math.hypot(dx, dy);
          const k = 1 - amt * 0.92 * smooth(clamp((d - r0) / span, 0, 1));
          data[i] *= k; data[i + 1] *= k; data[i + 2] *= k;
        }
      }
    },
  },
  {
    id: 's-tile', name: 'S_Tile · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Tiles the picture into a grid of copies with optional mirror flipping, tile zoom and horizontal or vertical shift.',
    params: [
      P('columns', 'Columns', 1, 12, 3, 1, ''), P('rows', 'Rows', 1, 12, 3, 1, ''),
      P('mirror', 'Mirror Tiles 1 / Repeat 0', 0, 1, 1, 1, ''), P('zoom', 'Tile Zoom', 50, 200, 100, 1, '%'),
      P('shiftX', 'Shift X', -100, 100, 0, 1, '%'), P('shiftY', 'Shift Y', -100, 100, 0, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const cols = Math.max(1, Math.round(clamp(n(p, 'columns', 3), 1, 12)));
      const rows = Math.max(1, Math.round(clamp(n(p, 'rows', 3), 1, 12)));
      const mirror = n(p, 'mirror', 1) >= 0.5;
      const zoom = clamp(n(p, 'zoom', 100) / 100, 0.5, 2);
      const sxOff = n(p, 'shiftX', 0) / 100;
      const syOff = n(p, 'shiftY', 0) / 100;
      const fold = mirror
        ? (v) => { const m = ((v % 2) + 2) % 2; return m > 1 ? 2 - m : m; }
        : (v) => ((v % 1) + 1) % 1;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const u = fold(((x + 0.5) / w) * cols + sxOff * cols);
        const v = fold(((y + 0.5) / h) * rows + syOff * rows);
        out[0] = clamp((u - 0.5) / zoom + 0.5, 0, 1) * (w - 1);
        out[1] = clamp((v - 0.5) / zoom + 0.5, 0, 1) * (h - 1);
      });
    },
  },

  /* ---------------- Extended Sapphire pack (Beta 0.1.1) ---------------- */
  {
    id: 's3-glowdarks', name: 'S_GlowDarks · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Adds a soft coloured glow that grows out of the dark areas of the picture, with threshold, radius, hue and pulsing intensity.',
    params: [
      P('amount', 'Amount', 0, 100, 55, 1, '%'), P('threshold', 'Dark Threshold', 0, 100, 35, 1, '%'),
      P('radius', 'Glow Radius', 1, 100, 40, 1, '%'), P('hue', 'Glow Hue', 0, 360, 200, 1, '°'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = clamp(n(p, 'amount', 55) / 100, 0, 1);
      if (amt <= 0.01) return;
      const rad = clamp(n(p, 'radius', 40), 1, 100);
      const thr = clamp(n(p, 'threshold', 35) / 100, 0, 1);
      const hue = ((n(p, 'hue', 200) / 360) % 1 + 1) % 1;
      const pulse = 1 + 0.07 * Math.sin(t * 1.4);
      const k = w / 640;
      const tmp = getTmp(w, h, 2);
      const tc = tmp.getContext('2d');
      tc.save();
      tc.filter = `invert(1) brightness(${(1.02 - thr * 0.35).toFixed(3)}) contrast(${(1.05 + thr * 0.85).toFixed(3)}) blur(${Math.max(0.4, rad * k * 0.4).toFixed(2)}px)`;
      tc.drawImage(ctx.canvas, 0, 0, w, h);
      tc.restore();
      const [rr, gg, bb] = hsv(hue, 0.62, 1).map((v) => Math.round(v));
      tc.save();
      tc.globalCompositeOperation = 'multiply';
      tc.fillStyle = `rgb(${rr},${gg},${bb})`;
      tc.fillRect(0, 0, w, h);
      tc.restore();
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = clamp(amt * 0.8 * pulse, 0, 1);
      ctx.filter = 'none';
      ctx.drawImage(tmp, 0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 's3-blurchannels', name: 'S_BlurChannels · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Blurs the red, green and blue channels separately along one direction, creating chromatic streaks and colour fringes.',
    params: [
      P('red', 'Red Blur', 0, 100, 20, 1, '%'), P('green', 'Green Blur', 0, 100, 0, 1, '%'),
      P('blue', 'Blue Blur', 0, 100, 35, 1, '%'), P('angle', 'Direction', 0, 360, 25, 1, '°'),
    ],
    post: (data, p, t, w, h) => {
      const amps = [clamp(n(p, 'red', 20), 0, 100) / 100, clamp(n(p, 'green', 0), 0, 100) / 100, clamp(n(p, 'blue', 35), 0, 100) / 100];
      if (!(amps[0] > 0.005 || amps[1] > 0.005 || amps[2] > 0.005)) return;
      const angle = (n(p, 'angle', 25) * Math.PI) / 180;
      const ca = Math.cos(angle), sa = Math.sin(angle);
      const maxLen = Math.max(w, h) * 0.085;
      const src = copyOf(data);
      for (let c = 0; c < 3; c++) {
        const a = amps[c];
        if (a <= 0.005) continue;
        const len = a * maxLen;
        const taps = Math.max(3, Math.round(4 + a * 9));
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4 + c;
            let sum = 0;
            for (let k = 0; k < taps; k++) {
              const off = (k / (taps - 1) - 0.5) * len;
              const fx = clamp(x + ca * off, 0, w - 1);
              const fy = clamp(y + sa * off, 0, h - 1);
              sum += src[((fy | 0) * w + (fx | 0)) * 4 + c];
            }
            data[i] = sum / taps;
          }
        }
      }
    },
  },
  {
    id: 's3-sharpen', name: 'S_Sharpen · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Unsharp sharpening with adjustable amount and radius. Crisps edges and fine detail without a blur filter.',
    params: [
      P('amount', 'Amount', 0, 100, 55, 1, '%'), P('radius', 'Radius', 1, 8, 2, 1, 'px'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 55) / 100, 0, 1);
      if (amt <= 0.004) return;
      const r = clamp(Math.round(n(p, 'radius', 2)), 1, 8);
      const k = amt * 1.9;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        const yu = Math.max(0, y - r), yd = Math.min(h - 1, y + r);
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) continue;
          const xl = Math.max(0, x - r), xr = Math.min(w - 1, x + r);
          const iL = (y * w + xl) * 4, iR = (y * w + xr) * 4, iU = (yu * w + x) * 4, iD = (yd * w + x) * 4;
          for (let c = 0; c < 3; c++) {
            const center = src[i + c];
            const avg = (src[iL + c] + src[iR + c] + src[iU + c] + src[iD + c]) * 0.25;
            data[i + c] = clamp(center + (center - avg) * k, 0, 255);
          }
        }
      }
    },
  },
  {
    id: 's3-warpchroma', name: 'S_WarpChroma · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Splits red and blue away from green along a rotating colour wheel, giving animated rainbow chromatic edges.',
    params: [
      P('amount', 'Amount', 0, 100, 40, 1, '%'), P('frequency', 'Frequency', 5, 100, 45, 1, '%'),
      P('speed', 'Speed', 0, 100, 30, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 40) / 100, 0, 1);
      if (amt <= 0.005) return;
      const freq = 1 + (clamp(n(p, 'frequency', 45), 5, 100) / 100) * 5;
      const sp = (clamp(n(p, 'speed', 30), 0, 100) / 100) * 1.4;
      const src = copyOf(data);
      const cx = w / 2, cy = h / 2;
      const maxOff = amt * Math.min(w, h) * 0.1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 4) continue;
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          const ang = Math.atan2(dy, dx);
          const waveR = Math.sin(ang * freq + t * sp * TAU);
          const waveB = Math.sin(ang * freq * 1.37 - t * sp * TAU + 1.1);
          const dr = (0.3 + waveR * 0.7) * maxOff;
          const db = (0.3 + waveB * 0.7) * maxOff;
          data[i] = sampleChan(src, w, h, x + Math.cos(ang) * dr, y + Math.sin(ang) * dr, 0);
          data[i + 2] = sampleChan(src, w, h, x - Math.cos(ang) * db, y - Math.sin(ang) * db, 2);
        }
      }
    },
  },
  {
    id: 's3-grain', name: 'S_Grain · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Animated film grain with grain size, mono-to-colour mix and separate strength in the shadows and highlights.',
    params: [
      P('amount', 'Amount', 0, 100, 35, 1, '%'), P('size', 'Grain Size', 1, 8, 2, 1, 'px'),
      P('color', 'Colour Mix', 0, 100, 25, 1, '%'), P('shadows', 'Shadow Strength', 0, 100, 55, 1, '%'),
      P('highlights', 'Highlight Strength', 0, 100, 30, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 35) / 100, 0, 1);
      if (amt <= 0.004) return;
      const size = Math.max(1, Math.round(n(p, 'size', 2)));
      const color = clamp(n(p, 'color', 25) / 100, 0, 1);
      const sh = clamp(n(p, 'shadows', 55) / 100, 0, 1);
      const hi = clamp(n(p, 'highlights', 30) / 100, 0, 1);
      const frame = Math.floor(t * 24);
      const strength = amt * 110;
      for (let y = 0; y < h; y++) {
        const by = Math.floor(y / size);
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 4) continue;
          const bx = Math.floor(x / size);
          const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
          const wgt = sh * (1 - l) + hi * l;
          if (wgt <= 0.004) continue;
          const n1 = hash2(bx * 1.13 + frame * 0.71 + 3.3, by * 1.71 + frame * 0.29 + 7.9) - 0.5;
          const n2 = hash2(bx * 2.31 + frame * 0.37 + 11.1, by * 1.17 + frame * 0.53 + 2.2) - 0.5;
          const n3 = hash2(bx * 0.77 + frame * 0.91 + 5.5, by * 2.03 + frame * 0.13 + 4.4) - 0.5;
          const g = n1 * strength * wgt;
          const cAmp = strength * wgt * color * 0.55;
          data[i] = clamp(data[i] + g + (n2 - n1) * cAmp, 0, 255);
          data[i + 1] = clamp(data[i + 1] + g + (n3 - n2) * cAmp, 0, 255);
          data[i + 2] = clamp(data[i + 2] + g + (n1 - n3) * cAmp, 0, 255);
        }
      }
    },
  },
  {
    id: 's3-rays', name: 'S_Rays · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Radial light rays that fan out from bright areas around a movable centre, with ray count, length and drift controls.',
    params: [
      P('amount', 'Amount', 0, 100, 55, 1, '%'), P('length', 'Ray Length', 5, 100, 45, 1, '%'),
      P('rays', 'Ray Count', 3, 32, 12, 1, ''), P('speed', 'Drift Speed', 0, 100, 20, 1, '%'),
      P('centerX', 'Center X', 0, 100, 50, 1, '%'), P('centerY', 'Center Y', 0, 100, 50, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = clamp(n(p, 'amount', 55) / 100, 0, 1);
      if (amt <= 0.01) return;
      const cx = (clamp(n(p, 'centerX', 50), 0, 100) / 100) * w;
      const cy = (clamp(n(p, 'centerY', 50), 0, 100) / 100) * h;
      const len = clamp(n(p, 'length', 45), 5, 100) / 100 * 0.42;
      const rays = Math.max(3, Math.round(clamp(n(p, 'rays', 12), 3, 32)));
      const spin = t * (clamp(n(p, 'speed', 20), 0, 100) / 100) * 0.8;
      const snap = getTmp(w, h, 1);
      snap.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.filter = 'none';
      for (let i = 0; i < rays; i++) {
        const k = (i + 0.5) / rays;
        const zoom = 1 + len * k;
        const a = spin + Math.sin(k * 9 + t * 0.8) * 0.012;
        ctx.globalAlpha = clamp((amt * 0.62) / rays * (1.3 - k * 0.7), 0, 1);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(a * k);
        ctx.scale(zoom, zoom);
        ctx.translate(-cx, -cy);
        ctx.drawImage(snap, 0, 0, w, h);
        ctx.restore();
      }
      ctx.restore();
    },
  },
  {
    id: 's3-cartoon', name: 'S_Cartoon · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Comic-book look: flattens colours into posterized bands, boosts saturation and inks dark outlines around edges.',
    params: [
      P('levels', 'Colour Levels', 2, 12, 5, 1, ''), P('edge', 'Ink Outline', 0, 100, 55, 1, '%'),
      P('smooth', 'Smoothing', 0, 100, 30, 1, '%'), P('saturation', 'Saturation', -100, 100, 30, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const levels = Math.max(2, Math.round(clamp(n(p, 'levels', 5), 2, 12)));
      const edge = clamp(n(p, 'edge', 55) / 100, 0, 1);
      const sm = clamp(n(p, 'smooth', 30) / 100, 0, 1);
      const sat = 1 + (clamp(n(p, 'saturation', 30), -100, 100) / 100) * 0.8;
      const gray = grayscaleArray(data, w, h);
      let edges = null;
      if (edge > 0.01) {
        const g = sm > 0.02 ? boxBlurGray(gray, w, h, Math.max(1, Math.round(sm * 4))) : gray;
        edges = edgeMap(g, w, h);
      }
      const step = 255 / (levels - 1);
      const q = (v) => Math.round(clamp(v, 0, 255) / step) * step;
      for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i += 4) {
          if (data[i + 3] < 4) continue;
          let rr = data[i], gg = data[i + 1], bb = data[i + 2];
          const l = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
          rr = q(l + (rr - l) * sat);
          gg = q(l + (gg - l) * sat);
          bb = q(l + (bb - l) * sat);
          if (edges) {
            const e = clamp(edges[y * w + x] / 110, 0, 1) * edge;
            const k = 1 - e * 0.92;
            rr *= k; gg *= k; bb *= k;
          }
          data[i] = rr; data[i + 1] = gg; data[i + 2] = bb;
        }
      }
    },
  },
  {
    id: 's3-vortex', name: 'S_Vortex · Sapphire Inspired', cat: 'sapphire', previewOnly: true,
    desc: 'Twists and pinches the picture around a movable centre like a slow whirlpool, with swirl, pinch, radius and speed controls.',
    params: [
      P('swirl', 'Swirl', -100, 100, 55, 1, '%'), P('pinch', 'Pinch', -100, 100, 20, 1, '%'),
      P('radius', 'Radius', 10, 100, 65, 1, '%'), P('speed', 'Speed', 0, 100, 25, 1, '%'),
      P('centerX', 'Center X', 0, 100, 50, 1, '%'), P('centerY', 'Center Y', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const swirl = clamp(n(p, 'swirl', 55), -100, 100) / 100;
      const pinch = clamp(n(p, 'pinch', 20), -100, 100) / 100;
      const radius = clamp(n(p, 'radius', 65), 10, 100) / 100 * 0.95;
      const rot = Math.sin(t * (clamp(n(p, 'speed', 25), 0, 100) / 100) * 0.9) * swirl * 1.8;
      if (Math.abs(rot) < 0.002 && Math.abs(pinch) < 0.002) return;
      const cx = (clamp(n(p, 'centerX', 50), 0, 100) / 100) * w, cy = (clamp(n(p, 'centerY', 50), 0, 100) / 100) * h;
      const half = Math.min(w, h) / 2;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const dx = (x + 0.5 - cx) / half, dy = (y + 0.5 - cy) / half;
        const r = Math.hypot(dx, dy);
        const k = clamp(1 - r / radius, 0, 1);
        if (k <= 0) { out[0] = x; out[1] = y; return; }
        const a = rot * k * k;
        const sc = 1 + pinch * k * 0.45;
        const ca = Math.cos(a), sa = Math.sin(a);
        const sx = (dx * ca - dy * sa) / sc, sy = (dx * sa + dy * ca) / sc;
        out[0] = cx + sx * half - 0.5;
        out[1] = cy + sy * half - 0.5;
      });
    },
  },
];

/** Bilinear sample of one colour channel (0 = R, 1 = G, 2 = B). */
function sampleChan(src, w, h, fx, fy, c) {
  fx = clamp(fx, 0, w - 1);
  fy = clamp(fy, 0, h - 1);
  const x0 = fx | 0, y0 = fy | 0;
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const i00 = (y0 * w + x0) * 4 + c, i10 = (y0 * w + x1) * 4 + c, i01 = (y1 * w + x0) * 4 + c, i11 = (y1 * w + x1) * 4 + c;
  const top = src[i00] + (src[i10] - src[i00]) * tx;
  const bot = src[i01] + (src[i11] - src[i01]) * tx;
  return top + (bot - top) * ty;
}
