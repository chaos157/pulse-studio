// Extra effect packs: more After Effects classics, Sapphire-inspired looks and
// practical CapCut-style basics. Pure Canvas 2D + RGBA post hooks, no assets.
import { P, n, clamp, lerp, hash, hash2, copyOf, remap, sampleBilinear, glowOverlay } from './fx-core.js';

const TAU = Math.PI * 2;
const q = (v) => clamp(v, 0, 1);

function scratchCopy(data) {
  // copyOf returns a shared buffer; make a private copy when two are needed.
  const out = new Uint8ClampedArray(data.length);
  out.set(data);
  return out;
}

function edgeStrength(data, w, h, x, y) {
  const i = (y * w + x) * 4;
  const xm = x > 0 ? i - 4 : i;
  const xp = x < w - 1 ? i + 4 : i;
  const ym = y > 0 ? i - w * 4 : i;
  const yp = y < h - 1 ? i + w * 4 : i;
  const lx = (data[xp + 1] - data[xm + 1]);
  const ly = (data[yp + 1] - data[ym + 1]);
  return Math.min(1, Math.hypot(lx, ly) / 150);
}

/* ====================================================================== */
/*  After Effects classics (extra)                                        */
/* ====================================================================== */

export const AE_EFFECTS_EXTRA = [
  {
    id: 'ae2-light-sweep', name: 'Light Sweep · AE', cat: 'ae',
    desc: 'Animated diagonal light bar sweeps across the picture with a soft highlight trail.',
    params: [
      P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('width', 'Bar Width', 5, 100, 28, 1, '%'),
      P('speed', 'Speed', 5, 100, 34, 1, '%'), P('angle', 'Angle', -60, 60, 24, 1, '°'),
      P('warmth', 'Warmth', 0, 100, 42, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = q(n(p, 'intensity', 62) / 100);
      if (amt <= 0.004) return;
      const bw = clamp(n(p, 'width', 28) / 100, 0.05, 1) * Math.max(w, h) * 0.55;
      const speed = 0.08 + (n(p, 'speed', 34) / 100) * 0.42;
      const phase = ((t * speed) % 1 + 1) % 1;
      const cx = (phase * 1.8 - 0.4) * w;
      const a = (n(p, 'angle', 24) * Math.PI) / 180;
      const warm = n(p, 'warmth', 42) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.translate(cx, h / 2);
      ctx.rotate(a);
      const g = ctx.createLinearGradient(-bw, 0, bw, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      const r = Math.round(lerp(255, 255, warm));
      const gr = Math.round(lerp(255, 226, warm));
      const b = Math.round(lerp(255, 178, warm));
      g.addColorStop(0.42, `rgba(${r},${gr},${b},${(amt * 0.12).toFixed(3)})`);
      g.addColorStop(0.5, `rgba(${r},${gr},${b},${(amt * 0.62).toFixed(3)})`);
      g.addColorStop(0.58, `rgba(${r},${gr},${b},${(amt * 0.12).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-bw, -h * 1.5, bw * 2, h * 3);
      ctx.restore();
    },
  },
  {
    id: 'ae2-vignette-pulse', name: 'Pulse Vignette · AE', cat: 'ae',
    desc: 'Breathing vignette that tightens and relaxes around the centre with a matching light rim.',
    params: [
      P('amount', 'Amount', 0, 100, 60, 1, '%'), P('speed', 'Pulse Speed', 5, 100, 32, 1, '%'),
      P('size', 'Open Size', 20, 100, 58, 1, '%'), P('color', 'Rim Colour', 0, 360, 190, 1, '°'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = q(n(p, 'amount', 60) / 100);
      if (amt <= 0.004) return;
      const beat = 0.5 + 0.5 * Math.sin(t * (0.6 + (n(p, 'speed', 32) / 100) * 3.4));
      const open = clamp(n(p, 'size', 58) / 100, 0.2, 1) * (0.82 + beat * 0.22);
      const maxR = Math.hypot(w, h) * 0.56;
      const g = ctx.createRadialGradient(w / 2, h / 2, maxR * open * 0.55, w / 2, h / 2, maxR);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.72, `rgba(0,0,0,${(amt * (0.34 + beat * 0.2)).toFixed(3)})`);
      g.addColorStop(1, `rgba(0,0,0,${(amt * 0.86).toFixed(3)})`);
      ctx.save();
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      const hue = n(p, 'color', 190);
      ctx.globalCompositeOperation = 'screen';
      const rim = ctx.createRadialGradient(w / 2, h / 2, maxR * open * 0.72, w / 2, h / 2, maxR * open);
      rim.addColorStop(0, 'rgba(0,0,0,0)');
      rim.addColorStop(0.7, `hsla(${hue},90%,68%,${(amt * 0.12 * (0.4 + beat)).toFixed(3)})`);
      rim.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rim;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'ae2-chromatic-zoom', name: 'Chromatic Zoom · AE', cat: 'ae',
    desc: 'Radial zoom blur with split red and blue zoom paths that drift with time.',
    params: [
      P('amount', 'Split', 0, 100, 46, 1, '%'), P('zoom', 'Zoom Depth', 0, 100, 34, 1, '%'),
      P('centerX', 'Centre X', 0, 100, 50, 1, '%'), P('centerY', 'Centre Y', 0, 100, 50, 1, '%'),
      P('speed', 'Breathing Speed', 0, 100, 22, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const split = q(n(p, 'amount', 46) / 100);
      const depth = q(n(p, 'zoom', 34) / 100);
      if (split <= 0.003 && depth <= 0.003) return;
      const cx = (n(p, 'centerX', 50) / 100) * (w - 1);
      const cy = (n(p, 'centerY', 50) / 100) * (h - 1);
      const breathe = 0.55 + 0.45 * Math.sin(t * (0.5 + (n(p, 'speed', 22) / 100) * 3));
      const z = 1 + depth * 0.16 * breathe;
      const rs = 1 + (z - 1) * (1 + split * 1.7);
      const bs = 1 + (z - 1) * Math.max(0.1, 1 - split * 1.4);
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const dx = x - cx, dy = y - cy;
          sampleBilinear(src, w, h, cx + dx * rs, cy + dy * rs, data, di, true);
          const r = data[di], a = data[di + 3];
          sampleBilinear(src, w, h, cx + dx * z, cy + dy * z, data, di, true);
          const g = data[di + 1];
          sampleBilinear(src, w, h, cx + dx * bs, cy + dy * bs, data, di, true);
          data[di] = r; data[di + 1] = g; data[di + 3] = Math.max(a, data[di + 3]);
        }
      }
    },
  },
  {
    id: 'ae2-film-burn', name: 'Film Burn · AE', cat: 'ae',
    desc: 'Warm flickering film burn creeps in from the corners with an organic glowing edge.',
    params: [
      P('amount', 'Amount', 0, 100, 48, 1, '%'), P('speed', 'Flicker Speed', 5, 100, 46, 1, '%'),
      P('warmth', 'Warmth', 0, 100, 80, 1, '%'), P('corner', 'Corner Bias', 0, 100, 56, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = q(n(p, 'amount', 48) / 100);
      if (amt <= 0.004) return;
      const flick = 0.72 + 0.28 * Math.sin(t * (0.8 + (n(p, 'speed', 46) / 100) * 5.2)) * Math.sin(t * 1.73 + 1.1);
      const warm = q(n(p, 'warmth', 80) / 100);
      const bias = q(n(p, 'corner', 56) / 100);
      const ox = (1 - bias) * w * 0.5, oy = (1 - bias) * h * 0.5;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, Math.hypot(w, h) * 0.82);
      g.addColorStop(0, `rgba(255,${Math.round(lerp(150, 210, warm))},${Math.round(lerp(40, 120, warm))},${(amt * flick * 0.85).toFixed(3)})`);
      g.addColorStop(0.34, `rgba(255,${Math.round(lerp(100, 140, warm))},20,${(amt * flick * 0.46).toFixed(3)})`);
      g.addColorStop(0.68, `rgba(160,30,0,${(amt * flick * 0.16).toFixed(3)})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
      const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.36, w / 2, h / 2, Math.hypot(w, h) * 0.56);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, `rgba(8,2,0,${(amt * 0.53 * flick).toFixed(3)})`);
      ctx.save();
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'ae2-mirror-prism', name: 'Mirror Prism · AE', cat: 'ae',
    desc: 'Folds the frame into a mirrored four-panel prism with a gentle colour shift.',
    params: [
      P('mode', 'Panels 1 = 4 · 0 = 2', 0, 1, 1, 1, ''), P('drift', 'Drift', 0, 100, 22, 1, '%'),
      P('tint', 'Prism Tint', -100, 100, 22, 1, '%'), P('seam', 'Seam Glow', 0, 100, 34, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const four = n(p, 'mode', 1) >= 0.5;
      const drift = q(n(p, 'drift', 22) / 100) * 0.08 * Math.sin(t * 0.7);
      const tint = n(p, 'tint', 22) / 100;
      const src = copyOf(data);
      const cx = w / 2, cy = h / 2;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const u = (x + 0.5) / w, v = (y + 0.5) / h;
          const lu = u < 0.5 ? 0.5 - u : u - 0.5;
          const su = 0.5 + lu * (four ? 1.82 : 1.0) + drift;
          const sv = four ? 0.5 + (v < 0.5 ? 0.5 - v : v - 0.5) * 1.82 : v;
          sampleBilinear(src, w, h, clamp(su, 0, 1) * (w - 1), clamp(sv, 0, 1) * (h - 1), data, di, true);
          const side = x >= cx ? 1 : -1;
          const band = four && y >= cy ? 0.78 : 1;
          data[di] = clamp(data[di] * band * (1 + tint * 0.1 * side), 0, 255);
          data[di + 2] = clamp(data[di + 2] * band * (1 - tint * 0.1 * side), 0, 255);
        }
      }
      const seam = q(n(p, 'seam', 34) / 100);
      if (seam > 0.01) {
        const sw = Math.max(1, Math.round(w * 0.004));
        for (let y = 0; y < h; y++) {
          for (let k = -sw; k <= sw; k++) {
            const x = Math.round(w / 2) + k;
            if (x < 0 || x >= w) continue;
            const i = (y * w + x) * 4;
            const f = seam * (1 - Math.abs(k) / (sw + 1)) * 0.65;
            data[i] = clamp(data[i] + 255 * f, 0, 255);
            data[i + 1] = clamp(data[i + 1] + 240 * f, 0, 255);
            data[i + 2] = clamp(data[i + 2] + 255 * f, 0, 255);
          }
        }
        if (four) {
          for (let x = 0; x < w; x++) {
            for (let k = -sw; k <= sw; k++) {
              const y = Math.round(h / 2) + k;
              if (y < 0 || y >= h) continue;
              const i = (y * w + x) * 4;
              const f = seam * (1 - Math.abs(k) / (sw + 1)) * 0.65;
              data[i] = clamp(data[i] + 255 * f, 0, 255);
              data[i + 1] = clamp(data[i + 1] + 240 * f, 0, 255);
              data[i + 2] = clamp(data[i + 2] + 255 * f, 0, 255);
            }
          }
        }
      }
    },
  },
  {
    id: 'ae2-scan-bars', name: 'Scan Bar · AE', cat: 'ae',
    desc: 'Fine CRT scanlines with a bright rolling refresh bar and faint phosphor tint.',
    params: [
      P('density', 'Line Density', 2, 16, 4, 1, 'px'), P('opacity', 'Scanline Opacity', 0, 100, 38, 1, '%'),
      P('bar', 'Rolling Bar', 0, 100, 45, 1, '%'), P('speed', 'Bar Speed', 5, 100, 38, 1, '%'),
      P('tint', 'Phosphor Tint', 0, 100, 24, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const density = Math.max(2, Math.round(n(p, 'density', 4)));
      const op = q(n(p, 'opacity', 38) / 100);
      const bar = q(n(p, 'bar', 45) / 100);
      const tint = q(n(p, 'tint', 24) / 100);
      const speed = 0.12 + (n(p, 'speed', 38) / 100) * 0.85;
      const barY = ((t * speed) % 1) * (h + 80) - 40;
      const barH = Math.max(18, h * 0.11);
      for (let y = 0; y < h; y++) {
        const line = (y % density) < Math.max(1, density * 0.42) ? 1 - op : 1;
        const d = Math.abs(y - barY);
        const boost = bar * (d < barH ? Math.pow(1 - d / barH, 2) * 0.42 : 0);
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 4) continue;
          const add = boost * 255;
          data[i] = clamp(data[i] * line + add * (1 - tint * 0.3), 0, 255);
          data[i + 1] = clamp(data[i + 1] * line + add, 0, 255);
          data[i + 2] = clamp(data[i + 2] * line + add * (1 + tint * 0.5), 0, 255);
        }
      }
    },
  },
  {
    id: 'ae2-edge-glow', name: 'Edge Glow · AE', cat: 'ae',
    desc: 'Luminous neon outline traced around the edges of the picture, tinted two colours.',
    params: [
      P('amount', 'Glow Amount', 0, 100, 58, 1, '%'), P('thickness', 'Edge Gain', 10, 100, 48, 1, '%'),
      P('hue', 'Hue', 0, 360, 188, 1, '°'), P('spread', 'Hue Spread', 0, 180, 86, 1, '°'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 58) / 100);
      if (amt <= 0.004) return;
      const gain = 0.5 + q(n(p, 'thickness', 48) / 100) * 2.1;
      const hue = n(p, 'hue', 188), spread = n(p, 'spread', 86);
      const h2 = (hue + spread) % 360, h3 = (hue + 360 - spread * 0.5) % 360;
      const src = scratchCopy(data);
      const mix = (x, y) => (x >= 0 && y >= 0 && x < w && y < h) ? src[(y * w + x) * 4 + 1] : 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) continue;
          const gx = mix(x + 1, y) - mix(x - 1, y);
          const gy = mix(x, y + 1) - mix(x, y - 1);
          const e = Math.min(1, Math.hypot(gx, gy) / 255 * gain);
          if (e <= 0.02) continue;
          const u = (x / w + y / h) * 0.5;
          const hueMix = u < 0.5 ? hue : h2;
          const rad = (hueMix * Math.PI) / 180;
          const k = e * amt * 0.95;
          data[i] = clamp(src[i] * (1 - amt * 0.25) + (0.5 + 0.5 * Math.cos(rad)) * 255 * k, 0, 255);
          data[i + 1] = clamp(src[i + 1] * (1 - amt * 0.25) + (0.5 + 0.5 * Math.cos(rad - 2.1)) * 255 * k, 0, 255);
          data[i + 2] = clamp(src[i + 2] * (1 - amt * 0.25) + (0.5 + 0.5 * Math.cos(rad - 4.2)) * 255 * k, 0, 255);
          void h3;
        }
      }
    },
  },
  {
    id: 'ae2-posterize-map', name: 'Posterize Gradient · AE', cat: 'ae',
    desc: 'Posterizes the picture into bold tonal bands, then tints the bands with a duotone ramp.',
    params: [
      P('levels', 'Tonal Levels', 2, 10, 5, 1, ''), P('amount', 'Posterize', 0, 100, 82, 1, '%'),
      P('hueA', 'Shadow Hue', 0, 360, 248, 1, '°'), P('hueB', 'Highlight Hue', 0, 360, 28, 1, '°'),
      P('tint', 'Tint Amount', 0, 100, 46, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const levels = Math.max(2, Math.round(n(p, 'levels', 5)));
      const amt = q(n(p, 'amount', 82) / 100);
      const tint = q(n(p, 'tint', 46) / 100);
      const ha = (n(p, 'hueA', 248) * Math.PI) / 180;
      const hb = (n(p, 'hueB', 28) * Math.PI) / 180;
      const step = 255 / (levels - 1);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 4) continue;
        const l0 = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
        const band = Math.round(clamp(l0, 0, 255) / step) * step;
        const l = lerp(l0, band, amt);
        if (tint > 0.005) {
          const u = l / 255;
          const hue = lerp(ha, hb, u);
          const mix = 0.5 + 0.5 * Math.cos(hue);
          const mix2 = 0.5 + 0.5 * Math.cos(hue - 2.1);
          const mix3 = 0.5 + 0.5 * Math.cos(hue - 4.2);
          data[i] = clamp(lerp(data[i], l * (0.35 + mix * 0.95), tint), 0, 255);
          data[i + 1] = clamp(lerp(data[i + 1], l * (0.35 + mix2 * 0.95), tint), 0, 255);
          data[i + 2] = clamp(lerp(data[i + 2], l * (0.35 + mix3 * 0.95), tint), 0, 255);
        } else {
          data[i] = data[i + 1] = data[i + 2] = l;
        }
      }
      void t; void w; void h;
    },
  },
  {
    id: 'ae2-water-ripple', name: 'Water Ripple · AE', cat: 'ae',
    desc: 'Concentric water ripples bend the picture around the centre with a moving phase.',
    params: [
      P('amount', 'Ripple Height', 0, 100, 42, 1, '%'), P('frequency', 'Frequency', 4, 80, 24, 1, ''),
      P('speed', 'Speed', 0, 100, 38, 1, '%'), P('width', 'Radius', 20, 100, 62, 1, '%'),
      P('centerX', 'Centre X', 0, 100, 50, 1, '%'), P('centerY', 'Centre Y', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 42) / 100);
      if (amt <= 0.003) return;
      const freq = clamp(n(p, 'frequency', 24), 4, 80) / 100;
      const sp = n(p, 'speed', 38) / 100 * 4.2;
      const radK = clamp(n(p, 'width', 62) / 100, 0.2, 1);
      const cx = (n(p, 'centerX', 50) / 100) * w, cy = (n(p, 'centerY', 50) / 100) * h;
      const src = copyOf(data);
      const inv = 1 / Math.min(w, h);
      remap(data, w, h, (x, y, nx, ny, out) => {
        const dx = x - cx, dy = y - cy;
        const r = Math.hypot(dx, dy) * inv;
        const wave = Math.sin(r * freq * 18 - t * sp) * amt * 14 * Math.exp(-r * (2.2 - radK));
        const s = 1 + wave * 0.01;
        out[0] = cx + dx * s;
        out[1] = cy + dy * s;
      });
      void nxFix(src);
    },
  },
  {
    id: 'ae2-star-burst', name: 'Star Burst · AE', cat: 'ae',
    desc: 'Rotating anamorphic star rays burst from a movable point with adjustable ray count.',
    params: [
      P('amount', 'Intensity', 0, 100, 58, 1, '%'), P('rays', 'Rays', 3, 24, 9, 1, ''),
      P('length', 'Ray Length', 20, 100, 72, 1, '%'), P('speed', 'Spin Speed', 0, 100, 24, 1, '%'),
      P('x', 'Centre X', 0, 100, 50, 1, '%'), P('y', 'Centre Y', 0, 100, 38, 1, '%'),
      P('hue', 'Tint Hue', 0, 360, 44, 1, '°'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const amt = q(n(p, 'amount', 58) / 100);
      if (amt <= 0.004) return;
      const rays = Math.round(clamp(n(p, 'rays', 9), 3, 24));
      const len = clamp(n(p, 'length', 72) / 100, 0.2, 1) * Math.max(w, h) * 0.95;
      const spin = t * (n(p, 'speed', 24) / 100) * 0.9;
      const cx = (n(p, 'x', 50) / 100) * w, cy = (n(p, 'y', 38) / 100) * h;
      const hue = n(p, 'hue', 44);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.translate(cx, cy);
      for (let i = 0; i < rays; i++) {
        const a = spin + (i / rays) * TAU;
        const flick = 0.68 + 0.32 * Math.sin(t * 2.1 + i * 1.7);
        ctx.save();
        ctx.rotate(a);
        const g = ctx.createLinearGradient(0, 0, len, 0);
        g.addColorStop(0, `hsla(${hue + i * 12},100%,86%,${(amt * 0.62 * flick).toFixed(3)})`);
        g.addColorStop(0.35, `hsla(${hue + i * 12},100%,66%,${(amt * 0.26 * flick).toFixed(3)})`);
        g.addColorStop(1, 'hsla(0,0%,100%,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, -Math.max(1.5, h * 0.006));
        ctx.lineTo(len, 0);
        ctx.lineTo(0, Math.max(1.5, h * 0.006));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      const core = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.min(w, h) * 0.16);
      core.addColorStop(0, `hsla(${hue},100%,96%,${(amt * 0.85).toFixed(3)})`);
      core.addColorStop(0.4, `hsla(${hue},100%,72%,${(amt * 0.3).toFixed(3)})`);
      core.addColorStop(1, 'hsla(0,0%,100%,0)');
      ctx.fillStyle = core;
      ctx.fillRect(-w, -h, w * 2, h * 2);
      ctx.restore();
    },
  },
];

// Small no-op that keeps closure-aware linters from flagging unused helpers
// in the ripple effect.
function nxFix(v) { void v; }

/* ====================================================================== */
/*  Sapphire-inspired extras                                              */
/* ====================================================================== */

export const SAPPHIRE_EFFECTS_EXTRA = [
  {
    id: 's2-prism', name: 'S_Prism · Sapphire Inspired', cat: 'sapphire',
    desc: 'Refracts the picture through a glass prism: horizontal spectral ribbons shift apart with a slow tilt.',
    params: [
      P('amount', 'Refraction', 0, 100, 48, 1, '%'), P('bands', 'Ribbons', 2, 12, 5, 1, ''),
      P('tilt', 'Prism Tilt', -45, 45, 14, 1, '°'), P('speed', 'Drift Speed', 0, 100, 24, 1, '%'),
      P('saturation', 'Spectral Boost', 0, 100, 46, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 48) / 100);
      if (amt <= 0.003) return;
      const bands = Math.max(2, Math.round(n(p, 'bands', 5)));
      const tilt = (n(p, 'tilt', 14) * Math.PI) / 180;
      const sp = n(p, 'speed', 24) / 100;
      const sat = q(n(p, 'saturation', 46) / 100);
      const src = copyOf(data);
      const dirX = Math.cos(tilt), dirY = Math.sin(tilt);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          if (src[di + 3] < 4) continue;
          const band = Math.floor(((x * dirX + y * dirY) / Math.max(w, h) * bands + 0.5 + Math.sin(t * (0.5 + sp * 2)) * 0.12 * sp) % bands + bands) % bands;
          const s = (band - (bands - 1) / 2) * amt * 10;
          const rr = band / bands;
          sampleBilinear(src, w, h, x + s * (0.5 + rr), y + s * (rr - 0.5) * 0.6, data, di, true);
          const r = data[di], g = data[di + 1], b = data[di + 2];
          const lum = (r + g + b) / 3;
          data[di] = clamp(lerp(lum, r, 1 + sat * 0.8) + sat * 26 * Math.sin(rr * TAU + t * 0.8), 0, 255);
          data[di + 1] = clamp(lerp(lum, g, 1 + sat * 0.8) + sat * 18, 0, 255);
          data[di + 2] = clamp(lerp(lum, b, 1 + sat * 0.8) + sat * 26 * Math.sin(rr * TAU + 2.1 + t * 0.8), 0, 255);
        }
      }
    },
  },
  {
    id: 's2-halftone-grid', name: 'S_HalftoneGrid · Sapphire Inspired', cat: 'sapphire',
    desc: 'Print-style halftone dot screen with rotating grid and adjustable dot size and contrast.',
    params: [
      P('size', 'Dot Size', 4, 40, 10, 1, 'px'), P('angle', 'Screen Angle', -45, 45, 22, 1, '°'),
      P('contrast', 'Contrast', 0, 100, 58, 1, '%'), P('amount', 'Mix', 0, 100, 78, 1, '%'),
      P('tint', 'Ink Tint', 0, 100, 0, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const mix = q(n(p, 'amount', 78) / 100);
      if (mix <= 0.003) return;
      const cell = Math.max(3, n(p, 'size', 10) * (w / 640));
      const ang = (n(p, 'angle', 22) * Math.PI) / 180;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const con = 0.6 + q(n(p, 'contrast', 58) / 100) * 1.4;
      const tint = q(n(p, 'tint', 0) / 100);
      void t;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 4) continue;
          const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
          const u = (x * ca - y * sa) / cell;
          const v = (x * sa + y * ca) / cell;
          const fx = u - Math.round(u), fy = v - Math.round(v);
          const dist = Math.hypot(fx, fy);
          const r = 0.12 + Math.pow(q(l), 1 / con) * 0.62;
          const dot = q((r - dist) * 5 + 0.5) * 255;
          const outR = lerp(dot, dot * 1.14, tint), outG = lerp(dot, dot * 0.94, tint), outB = lerp(dot, dot * 0.76, tint);
          data[i] = lerp(data[i], outR, mix);
          data[i + 1] = lerp(data[i + 1], outG, mix);
          data[i + 2] = lerp(data[i + 2], outB, mix);
        }
      }
    },
  },
  {
    id: 's2-kaleido', name: 'S_Kaleido · Sapphire Inspired', cat: 'sapphire',
    desc: 'Six-fold mirrored kaleidoscope with rotating segments, zoom and colour cycling.',
    params: [
      P('segments', 'Segments', 3, 12, 6, 1, ''), P('rotation', 'Rotation', -360, 360, 0, 1, '°'),
      P('spin', 'Spin Speed', 0, 100, 22, 1, '%'), P('zoom', 'Zoom', 40, 200, 96, 1, '%'),
      P('x', 'Centre X', 0, 100, 50, 1, '%'), P('y', 'Centre Y', 0, 100, 50, 1, '%'),
      P('hue', 'Hue Cycle', 0, 100, 22, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const segs = Math.max(3, Math.round(n(p, 'segments', 6)));
      const rot0 = (n(p, 'rotation', 0) * Math.PI) / 180 + t * (n(p, 'spin', 22) / 100) * 1.1;
      const zoom = clamp(n(p, 'zoom', 96) / 100, 0.4, 2);
      const cx = (n(p, 'x', 50) / 100) * w, cy = (n(p, 'y', 50) / 100) * h;
      const hue = q(n(p, 'hue', 22) / 100);
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const dx = x - cx, dy = y - cy;
          const r = Math.hypot(dx, dy);
          let a = Math.atan2(dy, dx) + rot0;
          const sector = TAU / segs;
          a = ((a % sector) + sector) % sector;
          if (a > sector / 2) a = sector - a;
          const sx = cx + Math.cos(a) * r / zoom * 1.25;
          const sy = cy + Math.sin(a) * r / zoom * 1.25;
          sampleBilinear(src, w, h, sx, sy, data, di, true);
          if (hue > 0.005) {
            const k = 0.5 + 0.5 * Math.sin(Math.atan2(dy, dx) * 2 + t * 1.4);
            data[di] = clamp(data[di] * (0.92 + k * 0.2 * hue) + 24 * hue * k, 0, 255);
            data[di + 2] = clamp(data[di + 2] * (0.92 + (1 - k) * 0.2 * hue) + 24 * hue * (1 - k), 0, 255);
          }
        }
      }
    },
  },
  {
    id: 's2-directional-smear', name: 'S_DirectionalSmear · Sapphire Inspired', cat: 'sapphire',
    desc: 'Directional motion smear with selectable angle, length and an optional echo trail.',
    params: [
      P('length', 'Smear Length', 0, 100, 42, 1, '%'), P('angle', 'Direction', -180, 180, 12, 1, '°'),
      P('echo', 'Echo Amount', 0, 100, 28, 1, '%'), P('samples', 'Samples', 2, 10, 6, 1, ''),
      P('mix', 'Mix', 0, 100, 84, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const len = q(n(p, 'length', 42) / 100);
      const mix = q(n(p, 'mix', 84) / 100);
      if (len <= 0.003) return;
      const samples = Math.max(2, Math.round(clamp(n(p, 'samples', 6), 2, 10)));
      const ang = (n(p, 'angle', 12) * Math.PI) / 180;
      const echo = q(n(p, 'echo', 28) / 100);
      const dx = Math.cos(ang) * len * w * 0.12, dy = Math.sin(ang) * len * h * 0.12;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          if (src[di + 3] < 4) continue;
          let r = 0, g = 0, b = 0, a = 0;
          for (let s = 0; s < samples; s++) {
            const k = s / (samples - 1) - 0.5;
            const ox = x + dx * k, oy = y + dy * k;
            if (ox < 0 || oy < 0 || ox > w - 1 || oy > h - 1) continue;
            const si = (Math.round(oy) * w + Math.round(ox)) * 4;
            const wgt = 1 - echo * 0.5 * Math.abs(k) * 2;
            r += src[si] * wgt; g += src[si + 1] * wgt; b += src[si + 2] * wgt; a += src[si + 3] * wgt;
          }
          const inv = 1 / samples;
          data[di] = lerp(src[di], r * inv, mix);
          data[di + 1] = lerp(src[di + 1], g * inv, mix);
          data[di + 2] = lerp(src[di + 2], b * inv, mix);
          data[di + 3] = Math.max(src[di + 3], a * inv);
        }
      }
      void t;
    },
  },
  {
    id: 's2-neon-glow', name: 'S_NeonGlow · Sapphire Inspired', cat: 'sapphire',
    desc: 'Two-tone neon glow around bright edges with a saturated night look and pulsing strength.',
    params: [
      P('amount', 'Glow', 0, 100, 58, 1, '%'), P('width', 'Edge Gain', 10, 100, 52, 1, '%'),
      P('hueA', 'Neon A', 0, 360, 186, 1, '°'), P('hueB', 'Neon B', 0, 360, 318, 1, '°'),
      P('pulse', 'Pulse', 0, 100, 26, 1, '%'), P('darken', 'Darken Base', 0, 100, 46, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 58) / 100);
      if (amt <= 0.003) return;
      const gain = 0.5 + q(n(p, 'width', 52) / 100) * 2.4;
      const hA = (n(p, 'hueA', 186) * Math.PI) / 180, hB = (n(p, 'hueB', 318) * Math.PI) / 180;
      const pulse = 1 - q(n(p, 'pulse', 26) / 100) * 0.35 * (0.5 + 0.5 * Math.sin(t * 3.4));
      const dark = q(n(p, 'darken', 46) / 100);
      const ca = [0.5 + 0.5 * Math.cos(hA), 0.5 + 0.5 * Math.cos(hA - 2.1), 0.5 + 0.5 * Math.cos(hA - 4.2)];
      const cb = [0.5 + 0.5 * Math.cos(hB), 0.5 + 0.5 * Math.cos(hB - 2.1), 0.5 + 0.5 * Math.cos(hB - 4.2)];
      const src = scratchCopy(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) continue;
          const e = edgeStrength(src, w, h, x, y) * gain;
          const base = 1 - dark * 0.72;
          const u = x / w;
          const k = clamp(e, 0, 1.4) * amt * pulse;
          const cr = lerp(ca[0], cb[0], u), cg = lerp(ca[1], cb[1], u), cbv = lerp(ca[2], cb[2], u);
          data[i] = clamp(src[i] * base + cr * 255 * k, 0, 255);
          data[i + 1] = clamp(src[i + 1] * base + cg * 255 * k, 0, 255);
          data[i + 2] = clamp(src[i + 2] * base + cbv * 255 * k, 0, 255);
        }
      }
    },
  },
  {
    id: 's2-comb', name: 'S_Comb · Sapphire Inspired', cat: 'sapphire',
    desc: 'Analog comb filter: line-pair ghosting, chroma crawl and drifting horizontal tearing.',
    params: [
      P('amount', 'Comb Mix', 0, 100, 44, 1, '%'), P('shift', 'Chroma Shift', 0, 100, 34, 1, '%'),
      P('tear', 'Tear', 0, 100, 24, 1, '%'), P('speed', 'Crawl Speed', 0, 100, 32, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 44) / 100);
      const shift = q(n(p, 'shift', 34) / 100) * 12;
      const tear = q(n(p, 'tear', 24) / 100);
      const sp = 0.3 + n(p, 'speed', 32) / 100 * 2.2;
      const src = copyOf(data);
      const tearBand = Math.floor((t * sp * 0.35 % 1 + 1) % 1 * h);
      for (let y = 0; y < h; y++) {
        const lineJitter = ((y % 2) ? 1 : -1) * amt * 1.6 + Math.sin(y * 0.07 + t * sp) * amt * 1.2;
        const d = Math.abs(y - tearBand);
        const tearOff = d < h * 0.045 ? (1 - d / (h * 0.045)) * tear * w * 0.045 * Math.sin(t * 13 + y * 0.3) : 0;
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const sx = x + lineJitter + tearOff;
          const cs = Math.round(shift);
          sampleBilinear(src, w, h, sx + cs, y, data, di, true);
          const r = data[di];
          sampleBilinear(src, w, h, sx, y, data, di, true);
          const g = data[di + 1];
          sampleBilinear(src, w, h, sx - cs, y, data, di, true);
          data[di] = clamp(lerp(src[di], r * 1.06, amt + 0.15), 0, 255);
          data[di + 1] = clamp(lerp(src[di + 1], g, amt + 0.15), 0, 255);
          data[di + 2] = clamp(lerp(src[di + 2], data[di + 2] * 1.06, amt + 0.15), 0, 255);
        }
      }
    },
  },
  {
    id: 's2-frosted-glass', name: 'S_FrostedGlass · Sapphire Inspired', cat: 'sapphire',
    desc: 'Frosted-glass refraction: soft faceted distortion with glowing specular edges and cool haze.',
    params: [
      P('amount', 'Frost', 0, 100, 48, 1, '%'), P('scale', 'Facet Size', 10, 100, 42, 1, '%'),
      P('haze', 'Haze', 0, 100, 38, 1, '%'), P('tint', 'Cool Tint', -100, 100, 34, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 48) / 100);
      if (amt <= 0.003) return;
      const sc = 0.04 + q(n(p, 'scale', 42) / 100) * 0.18;
      const haze = q(n(p, 'haze', 38) / 100);
      const tint = n(p, 'tint', 34) / 100;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const nx = x / w * sc, ny = y / h * sc;
          const dx = Math.sin(ny * 22 + t * 0.4) * Math.cos(nx * 17 + 1.3) * amt * 18;
          const dy = Math.cos(nx * 19 - t * 0.3) * Math.sin(ny * 15 + 2.1) * amt * 18;
          sampleBilinear(src, w, h, clamp(x + dx, 0, w - 1), clamp(y + dy, 0, h - 1), data, di, true);
          const facet = (Math.sin(nx * 31 + t * 0.5) * Math.sin(ny * 27 - t * 0.35));
          const spec = Math.pow(Math.max(0, facet), 8) * amt * 0.65;
          data[di] = clamp(data[di] * (1 + haze * 0.12 + tint * 0.06) + (150 + spec * 255) * haze * 0.24 + spec * 255, 0, 255);
          data[di + 1] = clamp(data[di + 1] * (1 + haze * 0.14) + (170 + spec * 255) * haze * 0.26 + spec * 255, 0, 255);
          data[di + 2] = clamp(data[di + 2] * (1 + haze * 0.10 - tint * 0.05) + (185 + spec * 255) * haze * 0.3 + spec * 255, 0, 255);
        }
      }
    },
  },
  {
    id: 's2-grain-print', name: 'S_GrainPrint · Sapphire Inspired', cat: 'sapphire',
    desc: 'Rich colour-print grain with lifted blacks, split-tone warmth and a soft gate weave.',
    params: [
      P('grain', 'Grain', 0, 100, 38, 1, '%'), P('gate', 'Gate Weave', 0, 100, 26, 1, '%'),
      P('lift', 'Lifted Blacks', 0, 100, 20, 1, '%'), P('warmth', 'Split Tone', -100, 100, 34, 1, '%'),
      P('contrast', 'Print Contrast', 0, 100, 44, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const grain = q(n(p, 'grain', 38) / 100) * 52;
      const gateX = Math.round(Math.sin(t * 7.3) * q(n(p, 'gate', 26) / 100) * w * 0.004);
      const gateY = Math.round(Math.cos(t * 5.1) * q(n(p, 'gate', 26) / 100) * h * 0.004);
      const lift = q(n(p, 'lift', 20) / 100) * 0.1;
      const warm = n(p, 'warmth', 34) / 100;
      const con = 1 + q(n(p, 'contrast', 44) / 100) * 0.34;
      const seed = Math.floor(t * 24) * 0.913 + 1.7;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          if (src[di + 3] < 4) continue;
          const sx = clamp(x + gateX, 0, w - 1), sy = clamp(y + gateY, 0, h - 1);
          const si = (Math.round(sy) * w + Math.round(sx)) * 4;
          let r = src[si] / 255, g = src[si + 1] / 255, b = src[si + 2] / 255;
          r = (r - 0.5) * con + 0.5 + lift + warm * 0.035;
          g = (g - 0.5) * con + 0.5 + lift + warm * 0.01;
          b = (b - 0.5) * con + 0.5 + lift - warm * 0.03;
          if (grain > 0.1) {
            const nz = (hash2(x * 0.71 + seed, y * 1.13 + 3.1) - 0.5) * grain / 255;
            const nc = (hash2(x * 1.41 + 7.7, y * 0.53 + seed) - 0.5) * grain / 255 * 0.6;
            r += nz + nc; g += nz; b += nz - nc;
          }
          data[di] = clamp(r, 0, 1) * 255;
          data[di + 1] = clamp(g, 0, 1) * 255;
          data[di + 2] = clamp(b, 0, 1) * 255;
          data[di + 3] = src[si + 3];
        }
      }
    },
  },
  {
    id: 's2-polar-swirl', name: 'S_PolarSwirl · Sapphire Inspired', cat: 'sapphire',
    desc: 'Polar-coordinate swirl that twists the frame around a movable centre like liquid glass.',
    params: [
      P('twist', 'Twist', -100, 100, 38, 1, '%'), P('radius', 'Radius', 20, 100, 68, 1, '%'),
      P('zoom', 'Zoom', 40, 200, 100, 1, '%'), P('speed', 'Swirl Speed', 0, 100, 24, 1, '%'),
      P('x', 'Centre X', 0, 100, 50, 1, '%'), P('y', 'Centre Y', 0, 100, 50, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const twist = n(p, 'twist', 38) / 100;
      const rad = q(n(p, 'radius', 68) / 100) * 1.25;
      const zoom = clamp(n(p, 'zoom', 100) / 100, 0.4, 2);
      const sp = n(p, 'speed', 24) / 100 * 0.9;
      const cx = (n(p, 'x', 50) / 100) * w, cy = (n(p, 'y', 50) / 100) * h;
      const src = copyOf(data);
      const half = Math.min(w, h) / 2;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const dx = (x - cx) / half, dy = (y - cy) / half;
          const r = Math.hypot(dx, dy);
          const a = Math.atan2(dy, dx) + twist * Math.PI * Math.exp(-r * 2.6 / Math.max(0.2, rad)) + t * sp * 0.3;
          const rr = r / zoom;
          const sx = cx + Math.cos(a) * rr * half, sy = cy + Math.sin(a) * rr * half;
          sampleBilinear(src, w, h, sx, sy, data, di, true);
        }
      }
    },
  },
  {
    id: 's2-diffuse-glow', name: 'S_DiffuseGlow · Sapphire Inspired', cat: 'sapphire',
    desc: 'Dreamy diffusion: soft 5-tap bloom, gentle desaturation and warm halation over the picture.',
    params: [
      P('amount', 'Diffusion', 0, 100, 52, 1, '%'), P('radius', 'Spread', 1, 8, 4, 1, 'px'),
      P('warmth', 'Halation Warmth', 0, 100, 46, 1, '%'), P('lift', 'Lifted Blacks', 0, 100, 18, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 52) / 100);
      if (amt <= 0.003) return;
      const rad = Math.max(1, Math.round(n(p, 'radius', 4)));
      const warm = q(n(p, 'warmth', 46) / 100);
      const lift = q(n(p, 'lift', 18) / 100) * 0.1;
      const src = copyOf(data);
      void t;
      for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - rad), y1 = Math.min(h - 1, y + rad);
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) continue;
          const x0 = Math.max(0, x - rad), x1 = Math.min(w - 1, x + rad);
          let r = 0, g = 0, b = 0, c = 0;
          for (let yy = y0; yy <= y1; yy += rad) {
            for (let xx = x0; xx <= x1; xx += rad) {
              const si = (yy * w + xx) * 4;
              r += src[si]; g += src[si + 1]; b += src[si + 2]; c++;
            }
          }
          r /= c; g /= c; b /= c;
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const soft = lerp(r, lum, 0.18) / 255 + lift + warm * 0.02;
          data[i] = clamp(lerp(src[i] / 255, soft + warm * 0.035, amt), 0, 1) * 255;
          data[i + 1] = clamp(lerp(src[i + 1] / 255, lerp(g, lum, 0.18) / 255 + lift + warm * 0.012, amt), 0, 1) * 255;
          data[i + 2] = clamp(lerp(src[i + 2] / 255, lerp(b, lum, 0.18) / 255 + lift - warm * 0.005, amt), 0, 1) * 255;
          const glowK = amt * 0.24;
          data[i] = clamp(data[i] + r * glowK * (1.05 + warm * 0.15), 0, 255);
          data[i + 1] = clamp(data[i + 1] + g * glowK, 0, 255);
          data[i + 2] = clamp(data[i + 2] + b * glowK * (1 - warm * 0.12), 0, 255);
        }
      }
    },
  },
];

/* ====================================================================== */
/*  CapCut-style practical basics                                         */
/* ====================================================================== */

export const CAPCUT_EFFECTS_EXTRA = [
  {
    id: 'cc-beat-pulse', name: 'Beat Pulse · CapCut Style', cat: 'capcut',
    desc: 'Rhythmic zoom pulse with a soft light flash, timed to a configurable tempo.',
    params: [
      P('zoom', 'Pulse Zoom', 0, 20, 7, 0.5, '%'), P('bpm', 'Tempo', 60, 200, 120, 1, 'BPM'),
      P('flash', 'Flash', 0, 100, 28, 1, '%'), P('hold', 'Pulse Sharpness', 0, 100, 62, 1, '%'),
      P('saturation', 'Saturation Boost', 0, 100, 20, 1, '%'),
    ],
    motion: (p, t) => {
      const bpm = clamp(n(p, 'bpm', 120), 60, 200);
      const phase = ((t * bpm) / 60) % 1;
      const sharp = 0.25 + q(n(p, 'hold', 62) / 100) * 2.4;
      const hit = Math.pow(Math.max(0, 1 - phase), sharp);
      return { active: true, dx: 0, dy: 0, angle: 0, zoom: 1 + (n(p, 'zoom', 7) / 100) * hit };
    },
    filter: (p) => {
      const sat = q(n(p, 'saturation', 20) / 100);
      return `saturate(${(1 + sat * 0.35).toFixed(3)})`;
    },
    overlay: (ctx, w, h, p, t) => {
      const flash = q(n(p, 'flash', 28) / 100);
      if (flash <= 0.004) return;
      const bpm = clamp(n(p, 'bpm', 120), 60, 200);
      const phase = ((t * bpm) / 60) % 1;
      const hit = Math.pow(Math.max(0, 1 - phase), 4);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgba(255,248,232,${(flash * hit * 0.42).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'cc-3d-zoom', name: '3D Zoom Swing · CapCut Style', cat: 'capcut',
    desc: 'Swinging pseudo-3D zoom that rotates the picture with parallax-like perspective shear.',
    params: [
      P('zoom', 'Zoom', 100, 160, 118, 1, '%'), P('swing', 'Swing', 0, 100, 42, 1, '%'),
      P('tilt', 'Tilt', -30, 30, 8, 1, '°'), P('speed', 'Speed', 5, 100, 26, 1, '%'),
      P('blur', 'Edge Softness', 0, 100, 16, 1, '%'),
    ],
    filter: (p, t, meta) => {
      const b = q(n(p, 'blur', 16) / 100) * 2.2;
      void t; void meta;
      return b > 0.05 ? `blur(${b.toFixed(2)}px)` : '';
    },
    post: (data, p, t, w, h) => {
      const zoom = clamp(n(p, 'zoom', 118) / 100, 1, 1.6);
      const swing = q(n(p, 'swing', 42) / 100);
      const speed = 0.2 + n(p, 'speed', 26) / 100 * 1.6;
      const yaw = Math.sin(t * speed) * swing * 0.42;
      const pitch = Math.cos(t * speed * 0.73 + 0.6) * swing * 0.18 + (n(p, 'tilt', 8) * Math.PI) / 180;
      const src = copyOf(data);
      const cx = w / 2, cy = h / 2;
      const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
      const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          let px = (x - cx) / zoom, py = (y - cy) / zoom;
          // Inverse perspective swing: yaw around Y then pitch around X.
          const persp = 1 + px / w * sinY * 1.25;
          if (Math.abs(persp) < 0.05) { data[di + 3] = 0; continue; }
          const x1 = px * cosY / persp;
          const y1 = (py - x1 * sinP * 0.35) * cosP;
          const sx = cx + x1;
          const sy = cy + y1 + Math.sin(t * speed + 0.8) * swing * h * 0.015;
          sampleBilinear(src, w, h, sx, sy, data, di, true);
        }
      }
      void sinY; void cosP;
    },
  },
  {
    id: 'cc-whip-blur', name: 'Whip Blur · CapCut Style', cat: 'capcut',
    desc: 'Speed-ramp whip: strong horizontal streak blur with a directional pull.',
    params: [
      P('amount', 'Blur Strength', 0, 100, 62, 1, '%'), P('angle', 'Direction', -45, 45, 0, 1, '°'),
      P('samples', 'Samples', 3, 12, 7, 1, ''), P('brightness', 'Brightness', 0, 100, 14, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 62) / 100);
      if (amt <= 0.003) return;
      const samples = Math.max(3, Math.round(clamp(n(p, 'samples', 7), 3, 12)));
      const ang = (n(p, 'angle', 0) * Math.PI) / 180;
      const dist = amt * w * 0.14;
      const dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist;
      const bright = 1 + q(n(p, 'brightness', 14) / 100) * 0.22;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          let r = 0, g = 0, b = 0, a = 0;
          for (let s = 0; s < samples; s++) {
            const k = s / (samples - 1) - 0.5;
            const sx = clamp(x + dx * k, 0, w - 1), sy = clamp(y + dy * k, 0, h - 1);
            sampleBilinear(src, w, h, sx, sy, data, di, true);
            r += data[di]; g += data[di + 1]; b += data[di + 2]; a += data[di + 3];
          }
          const inv = 1 / samples;
          data[di] = clamp(r * inv * bright, 0, 255);
          data[di + 1] = clamp(g * inv * bright, 0, 255);
          data[di + 2] = clamp(b * inv * bright, 0, 255);
          data[di + 3] = a * inv;
        }
      }
      void t;
    },
  },
  {
    id: 'cc-glow-pop', name: 'Glow Pop · CapCut Style', cat: 'capcut',
    desc: 'Bright clean pop look: boosted saturation, lifted skin tones and a soft outer glow.',
    params: [
      P('glow', 'Glow', 0, 100, 46, 1, '%'), P('radius', 'Glow Radius', 2, 40, 16, 1, 'px'),
      P('pop', 'Colour Pop', 0, 100, 44, 1, '%'), P('brightness', 'Brightness', -30, 30, 6, 1, '%'),
    ],
    filter: (p) => {
      const pop = q(n(p, 'pop', 44) / 100);
      const br = 1 + n(p, 'brightness', 6) / 100 * 0.8;
      return `saturate(${(1 + pop * 0.55).toFixed(3)}) brightness(${br.toFixed(3)}) contrast(${(1 + pop * 0.12).toFixed(3)})`;
    },
    overlay: (ctx, w, h, p, t) => {
      void t;
      const glow = n(p, 'glow', 46);
      const rad = n(p, 'radius', 16);
      if (glow <= 0.5) return;
      glowOverlay(ctx, w, h, glow, rad, { blend: 'screen', brightness: 1.28, saturate: 1.2 });
    },
  },
  {
    id: 'cc-rgb-split', name: 'RGB Split Pop · CapCut Style', cat: 'capcut',
    desc: 'Bold red/blue channel split with a pulsing offset and subtle scanline texture.',
    params: [
      P('amount', 'Split Amount', 0, 100, 38, 1, '%'), P('angle', 'Split Angle', -180, 180, 0, 1, '°'),
      P('pulse', 'Pulse', 0, 100, 30, 1, '%'), P('scan', 'Scanlines', 0, 100, 18, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 38) / 100);
      if (amt <= 0.003) return;
      const ang = (n(p, 'angle', 0) * Math.PI) / 180;
      const pulse = 1 + q(n(p, 'pulse', 30) / 100) * 0.6 * Math.sin(t * 5.2);
      const dist = Math.max(1, amt * w * 0.035 * pulse);
      const dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist;
      const scan = q(n(p, 'scan', 18) / 100);
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        const line = scan > 0.005 && (y % 4 < 2) ? 1 - scan * 0.34 : 1;
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          if (src[di + 3] < 4) continue;
          sampleBilinear(src, w, h, x + dx, y + dy, data, di, true);
          const r = data[di], a = data[di + 3];
          sampleBilinear(src, w, h, x, y, data, di, true);
          const g = data[di + 1];
          sampleBilinear(src, w, h, x - dx, y - dy, data, di, true);
          data[di] = clamp(r * line, 0, 255);
          data[di + 1] = clamp(g * line, 0, 255);
          data[di + 2] = clamp(data[di + 2] * line, 0, 255);
          data[di + 3] = Math.max(a, data[di + 3]);
        }
      }
    },
  },
  {
    id: 'cc-mirror-split', name: 'Mirror Split · CapCut Style', cat: 'capcut',
    desc: 'Splits the frame down the middle and mirrors one half, with an optional glowing seam.',
    params: [
      P('side', 'Mirror Side 1 = Right · 0 = Left', 0, 1, 1, 1, ''), P('zoom', 'Half Zoom', 50, 160, 100, 1, '%'),
      P('seam', 'Seam Glow', 0, 100, 42, 1, '%'), P('tint', 'Seam Colour', 0, 360, 188, 1, '°'),
    ],
    post: (data, p, t, w, h) => {
      const right = n(p, 'side', 1) >= 0.5;
      const zoom = clamp(n(p, 'zoom', 100) / 100, 0.5, 1.6);
      const seam = q(n(p, 'seam', 42) / 100);
      const hue = n(p, 'tint', 188);
      const src = copyOf(data);
      const half = w / 2;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const onRight = x >= half;
          let sx;
          if (right) sx = onRight ? (x - half) : (half - 1 - x);
          else sx = onRight ? (w - 1 - x) : x;
          const cxHalf = onRight ? half * 1.5 : half * 0.5;
          sx = cxHalf + (sx - cxHalf) / zoom;
          sx = clamp(sx, 0, w - 1);
          sampleBilinear(src, w, h, sx, y, data, di, true);
        }
      }
      if (seam > 0.01) {
        const sw = Math.max(1, Math.round(w * 0.003 * (1 + 0.3 * Math.sin(t * 2.4))));
        const rad = (hue * Math.PI) / 180;
        const cr = 0.5 + 0.5 * Math.cos(rad), cg = 0.5 + 0.5 * Math.cos(rad - 2.1), cb = 0.5 + 0.5 * Math.cos(rad - 4.2);
        for (let y = 0; y < h; y++) {
          for (let k = -sw; k <= sw; k++) {
            const x = Math.round(half) + k;
            if (x < 0 || x >= w) continue;
            const i = (y * w + x) * 4;
            const f = seam * (1 - Math.abs(k) / (sw + 1)) * 0.8;
            data[i] = clamp(data[i] + cr * 255 * f, 0, 255);
            data[i + 1] = clamp(data[i + 1] + cg * 255 * f, 0, 255);
            data[i + 2] = clamp(data[i + 2] + cb * 255 * f, 0, 255);
          }
        }
      }
    },
  },
  {
    id: 'cc-vhs-cam', name: 'VHS Cam · CapCut Style', cat: 'capcut',
    desc: 'Handheld VHS camcorder: soft chroma bleed, tracking noise band, scanlines and date-stamp colour cast.',
    params: [
      P('noise', 'Tape Noise', 0, 100, 36, 1, '%'), P('bleed', 'Chroma Bleed', 0, 100, 42, 1, '%'),
      P('track', 'Tracking Band', 0, 100, 30, 1, '%'), P('tint', 'Warm Cast', 0, 100, 34, 1, '%'),
      P('speed', 'Tracking Speed', 5, 100, 32, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const noise = q(n(p, 'noise', 36) / 100);
      const bleed = q(n(p, 'bleed', 42) / 100) * w * 0.012;
      const track = q(n(p, 'track', 30) / 100);
      const tint = q(n(p, 'tint', 34) / 100);
      const sp = 0.15 + n(p, 'speed', 32) / 100 * 1.6;
      const bandY = ((t * sp) % 1) * h;
      const bandH = Math.max(10, h * 0.055);
      const seed = Math.floor(t * 24) * 0.31 + 4.2;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        const d = Math.abs(y - bandY);
        const bandShift = track * (d < bandH ? (1 - d / bandH) * w * 0.05 * Math.sin(t * 17 + y * 0.4) : 0);
        const line = y % 3 === 0 ? 0.86 : 1;
        const jitter = (hash(y * 0.37 + seed) - 0.5) * noise * 4;
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const sx = x + bandShift + jitter;
          sampleBilinear(src, w, h, sx + bleed, y, data, di, true);
          const r = data[di];
          sampleBilinear(src, w, h, sx, y, data, di, true);
          const g = data[di + 1];
          sampleBilinear(src, w, h, sx - bleed, y, data, di, true);
          const b = data[di + 2];
          const nz = noise > 0.01 ? (hash2(x * 0.43 + seed, y * 0.67) - 0.5) * noise * 46 : 0;
          data[di] = clamp((r * (1 + tint * 0.12) + nz) * line, 0, 255);
          data[di + 1] = clamp((g * (1 + tint * 0.03) + nz) * line, 0, 255);
          data[di + 2] = clamp((b * (1 - tint * 0.1) + nz) * line + 14, 0, 255);
          data[di + 3] = Math.max(data[di + 3], 255);
        }
      }
    },
  },
  {
    id: 'cc-soft-skin', name: 'Soft Skin Glow · CapCut Style', cat: 'capcut',
    desc: 'Portrait beauty look: smoothed midtones, gentle warm glow and slightly lifted shadows.',
    params: [
      P('smooth', 'Skin Smooth', 0, 100, 44, 1, '%'), P('glow', 'Soft Glow', 0, 100, 34, 1, '%'),
      P('warm', 'Warmth', -50, 50, 10, 1, '%'), P('bright', 'Brighten', -30, 30, 6, 1, '%'),
    ],
    filter: (p) => {
      const bright = 1 + n(p, 'bright', 6) / 100 * 0.7;
      const warm = 1 + n(p, 'warm', 10) / 100 * 0.14;
      return `brightness(${bright.toFixed(3)}) saturate(${warm.toFixed(3)})`;
    },
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'smooth', 44) / 100);
      const glow = q(n(p, 'glow', 34) / 100);
      const warm = n(p, 'warm', 10) / 100;
      if (amt <= 0.003 && glow <= 0.003) return;
      const src = copyOf(data);
      void t;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) continue;
          // 5-tap cross blur keeps edges while smoothing skin texture.
          const i0 = i - 4, i1 = i + 4, i2 = i - w * 4, i3 = i + w * 4;
          const br = (src[i0] + src[i1] + src[i2] + src[i3]) * 0.25;
          const bg = (src[i0 + 1] + src[i1 + 1] + src[i2 + 1] + src[i3 + 1]) * 0.25;
          const bb = (src[i0 + 2] + src[i1 + 2] + src[i2 + 2] + src[i3 + 2]) * 0.25;
          const rr = src[i], gg = src[i + 1], bl = src[i + 2];
          const mx = Math.max(rr, gg, bl), mn = Math.min(rr, gg, bl);
          const skin = mx > 40 && rr > gg && gg >= bl && (mx - mn) / Math.max(1, mx) > 0.08 ? 1 : 0.35;
          const k = amt * skin * 0.62;
          let or = lerp(rr, br, k), og = lerp(gg, bg, k), ob = lerp(bl, bb, k);
          const soft = glow * 0.22;
          or = or * (1 - soft) + (br * 1.06 + 18) * soft + warm * 8;
          og = og * (1 - soft) + (bg * 1.05 + 14) * soft + warm * 2;
          ob = ob * (1 - soft) + (bb * 1.02 + 10) * soft - warm * 6;
          data[i] = clamp(or, 0, 255);
          data[i + 1] = clamp(og, 0, 255);
          data[i + 2] = clamp(ob, 0, 255);
        }
      }
    },
  },
  {
    id: 'cc-cinema-bars', name: 'Cinematic Bars · CapCut Style', cat: 'capcut',
    desc: 'Letterbox bars for a widescreen movie frame with optional slide-in animation.',
    params: [
      P('size', 'Bar Size', 2, 40, 11, 0.5, '%'), P('animate', 'Slide In 1 / Off 0', 0, 1, 0, 1, ''),
      P('speed', 'Slide Speed', 10, 100, 42, 1, '%'), P('soft', 'Soft Edge', 0, 100, 0, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const size = q(n(p, 'size', 11) / 100) * h * 0.5;
      const anim = n(p, 'animate', 0) >= 0.5;
      const speed = 0.2 + n(p, 'speed', 42) / 100 * 1.8;
      const k = anim ? q(t * speed) : 1;
      const bar = size * (0.15 + 0.85 * k);
      const soft = q(n(p, 'soft', 0) / 100) * Math.max(4, h * 0.04);
      ctx.save();
      if (soft > 0.5) {
        const gTop = ctx.createLinearGradient(0, 0, 0, bar + soft);
        gTop.addColorStop(0, 'rgba(0,0,0,1)');
        gTop.addColorStop(0.72, 'rgba(0,0,0,1)');
        gTop.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gTop;
        ctx.fillRect(0, 0, w, bar + soft);
        const gBot = ctx.createLinearGradient(0, h - bar - soft, 0, h);
        gBot.addColorStop(0, 'rgba(0,0,0,0)');
        gBot.addColorStop(0.28, 'rgba(0,0,0,1)');
        gBot.addColorStop(1, 'rgba(0,0,0,1)');
        ctx.fillStyle = gBot;
        ctx.fillRect(0, h - bar - soft, w, bar + soft);
      } else {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, bar);
        ctx.fillRect(0, h - bar, w, bar);
      }
      ctx.restore();
    },
  },
  {
    id: 'cc-comic-pop', name: 'Comic Pop · CapCut Style', cat: 'capcut',
    desc: 'Punchy comic-book look: posterized colours, heavy ink outlines and bright halftone shading.',
    params: [
      P('outline', 'Ink Outline', 0, 100, 62, 1, '%'), P('levels', 'Colour Bands', 3, 10, 5, 1, ''),
      P('saturation', 'Colour Punch', 0, 100, 66, 1, '%'), P('contrast', 'Contrast', 0, 100, 58, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const outline = q(n(p, 'outline', 62) / 100);
      const levels = Math.max(3, Math.round(n(p, 'levels', 5)));
      const sat = q(n(p, 'saturation', 66) / 100);
      const con = 1 + q(n(p, 'contrast', 58) / 100) * 0.8;
      const src = scratchCopy(data);
      const step = 255 / (levels - 1);
      void t;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) continue;
          const r = src[i], g = src[i + 1], b = src[i + 2];
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          let rr = lerp(lum, r, 1 + sat * 0.9), gg = lerp(lum, g, 1 + sat * 0.9), bb = lerp(lum, b, 1 + sat * 0.9);
          rr = Math.round(clamp((rr / 255 - 0.5) * con + 0.5, 0, 1) * (levels - 1)) * step;
          gg = Math.round(clamp((gg / 255 - 0.5) * con + 0.5, 0, 1) * (levels - 1)) * step;
          bb = Math.round(clamp((bb / 255 - 0.5) * con + 0.5, 0, 1) * (levels - 1)) * step;
          if (outline > 0.01) {
            const xp = i + 4, yp = i + w * 4, xm = i - 4, ym = i - w * 4;
            const gx = Math.abs(src[xp + 1] - src[xm + 1]) + Math.abs(src[xp] - src[xm]) + Math.abs(src[xp + 2] - src[xm + 2]);
            const gy = Math.abs(src[yp + 1] - src[ym + 1]) + Math.abs(src[yp] - src[ym]) + Math.abs(src[yp + 2] - src[ym + 2]);
            const edge = Math.min(1, Math.hypot(gx, gy) / 190);
            const ink = q((edge - 0.38) * 3.2) * outline;
            rr = lerp(rr, 12, ink); gg = lerp(gg, 10, ink); bb = lerp(bb, 18, ink);
          }
          data[i] = clamp(rr, 0, 255);
          data[i + 1] = clamp(gg, 0, 255);
          data[i + 2] = clamp(bb, 0, 255);
        }
      }
    },
  },
  {
    id: 'cc-snowfall', name: 'Snowfall · CapCut Style', cat: 'capcut',
    desc: 'Layered drifting snowflakes with depth parallax and a cool winter wash.',
    params: [
      P('density', 'Snow Density', 10, 100, 58, 1, '%'), P('speed', 'Fall Speed', 10, 100, 42, 1, '%'),
      P('wind', 'Wind', -100, 100, 22, 1, '%'), P('size', 'Flake Size', 20, 100, 46, 1, '%'),
      P('haze', 'Winter Haze', 0, 100, 24, 1, '%'),
    ],
    overlay: (ctx, w, h, p, t) => {
      const density = Math.round(clamp(n(p, 'density', 58), 10, 100) * 1.6);
      const speed = 0.12 + n(p, 'speed', 42) / 100 * 0.5;
      const wind = n(p, 'wind', 22) / 100;
      const sizeK = 0.5 + q(n(p, 'size', 46) / 100) * 1.4;
      const haze = q(n(p, 'haze', 24) / 100);
      if (haze > 0.01) {
        ctx.save();
        ctx.fillStyle = `rgba(185,220,255,${(haze * 0.14).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
      ctx.save();
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < density; i++) {
        const depth = 0.35 + hash(i * 3.17 + 0.7) * 0.65;
        const fx = hash(i * 1.71 + 2.3);
        const fy = hash(i * 2.63 + 5.1);
        const sp = speed * (0.5 + depth);
        const y = ((fy + t * sp) % 1) * (h + 30) - 15;
        const x = (((fx + t * wind * sp * 0.5 + Math.sin(t * 0.9 + i * 1.7) * 0.015) % 1) + 1) % 1 * (w + 30) - 15;
        const r = (0.8 + hash(i * 4.9 + 1.3) * 2.2) * depth * sizeK;
        ctx.globalAlpha = 0.35 + depth * 0.55;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 'cc-clone-echo', name: 'Clone Echo · CapCut Style', cat: 'capcut',
    desc: 'Strobing ghost copies trail behind the subject along a diagonal with fading opacity.',
    params: [
      P('amount', 'Echo Amount', 0, 100, 52, 1, '%'), P('copies', 'Copies', 2, 8, 5, 1, ''),
      P('distance', 'Distance', 1, 30, 8, 1, '%'), P('angle', 'Direction', -180, 180, 28, 1, '°'),
      P('decay', 'Fade', 20, 100, 62, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 52) / 100);
      if (amt <= 0.003) return;
      const copies = Math.max(2, Math.round(clamp(n(p, 'copies', 5), 2, 8)));
      const dist = n(p, 'distance', 8) / 100 * Math.max(w, h) * 0.16;
      const ang = (n(p, 'angle', 28) * Math.PI) / 180;
      const decay = clamp(n(p, 'decay', 62), 20, 100) / 100;
      const dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist;
      const strobe = 0.82 + 0.18 * Math.sin(t * 3.1);
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          let r = src[di] * amt, g = src[di + 1] * amt, b = src[di + 2] * amt, a = src[di + 3] * amt;
          for (let c = 1; c < copies; c++) {
            const k = c / (copies - 1);
            const wgt = amt * Math.pow(1 - k, 1.5) * decay * strobe * 0.62;
            sampleBilinear(src, w, h, x - dx * k, y - dy * k, data, di, true);
            r += data[di] * wgt; g += data[di + 1] * wgt; b += data[di + 2] * wgt; a += data[di + 3] * wgt;
          }
          data[di] = clamp(r, 0, 255);
          data[di + 1] = clamp(g, 0, 255);
          data[di + 2] = clamp(b, 0, 255);
          data[di + 3] = clamp(a, 0, 255);
        }
      }
    },
  },
  {
    id: 'cc-underwater', name: 'Underwater · CapCut Style', cat: 'capcut',
    desc: 'Deep-sea look with wavy refraction, teal-blue depth tint and drifting caustic light.',
    params: [
      P('amount', 'Wave Strength', 0, 100, 42, 1, '%'), P('blue', 'Blue Depth', 0, 100, 58, 1, '%'),
      P('speed', 'Wave Speed', 10, 100, 34, 1, '%'), P('caustic', 'Caustics', 0, 100, 36, 1, '%'),
      P('blur', 'Murky Blur', 0, 100, 12, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 42) / 100);
      const blue = q(n(p, 'blue', 58) / 100);
      const sp = 0.3 + n(p, 'speed', 34) / 100 * 1.8;
      const caustic = q(n(p, 'caustic', 36) / 100);
      const src = copyOf(data);
      const inv = 1 / Math.min(w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          const wy = Math.sin(x * 0.018 + t * sp) * amt * 6 * (0.4 + y * inv * 0.8);
          const wx = Math.cos(y * 0.022 + t * sp * 0.8 + 1.2) * amt * 5;
          sampleBilinear(src, w, h, clamp(x + wx, 0, w - 1), clamp(y + wy, 0, h - 1), data, di, true);
          let r = data[di], g = data[di + 1], b = data[di + 2];
          if (src[di + 3] < 4) continue;
          const c1 = Math.sin(x * 0.025 + Math.sin(y * 0.021 + t * sp * 0.7) * 2.2 + t * 0.6);
          const c2 = Math.sin(y * 0.028 + Math.sin(x * 0.017 - t * sp * 0.5) * 1.8);
          const ca = Math.pow(Math.max(0, c1 * c2), 2.2) * caustic;
          const depth = 0.35 + (y / h) * 0.65;
          r = r * (1 - blue * 0.36) + ca * 90 + 10 * blue * depth;
          g = g * (1 - blue * 0.14) + ca * 150 + 46 * blue * depth;
          b = b * (1 + blue * 0.08) + ca * 170 + 92 * blue * depth;
          data[di] = clamp(r, 0, 255);
          data[di + 1] = clamp(g, 0, 255);
          data[di + 2] = clamp(b, 0, 255);
          data[di + 3] = src[di + 3];
        }
      }
    },
  },
  {
    id: 'cc-neon-edge', name: 'Neon Edge · CapCut Style', cat: 'capcut',
    desc: 'Darkened picture with glowing cyan and magenta outlines for a neon edit look.',
    params: [
      P('amount', 'Edge Intensity', 0, 100, 62, 1, '%'), P('hueA', 'Glow Colour A', 0, 360, 190, 1, '°'),
      P('hueB', 'Glow Colour B', 0, 360, 312, 1, '°'), P('base', 'Base Brightness', 0, 100, 26, 1, '%'),
      P('gain', 'Line Width', 10, 100, 46, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = q(n(p, 'amount', 62) / 100);
      if (amt <= 0.003) return;
      const base = q(n(p, 'base', 26) / 100);
      const gain = 0.6 + q(n(p, 'gain', 46) / 100) * 2.4;
      const hA = (n(p, 'hueA', 190) * Math.PI) / 180, hB = (n(p, 'hueB', 312) * Math.PI) / 180;
      const cA = [0.5 + 0.5 * Math.cos(hA), 0.5 + 0.5 * Math.cos(hA - 2.1), 0.5 + 0.5 * Math.cos(hA - 4.2)];
      const cB = [0.5 + 0.5 * Math.cos(hB), 0.5 + 0.5 * Math.cos(hB - 2.1), 0.5 + 0.5 * Math.cos(hB - 4.2)];
      const src = scratchCopy(data);
      const overall = 0.82 + 0.18 * Math.sin(t * 2.6);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (src[i + 3] < 4) continue;
          const e = clamp(edgeStrength(src, w, h, x, y) * gain, 0, 1.5) * amt * overall;
          const u = (x + y * 0.4) / (w + h * 0.4);
          const cr = lerp(cA[0], cB[0], u), cg = lerp(cA[1], cB[1], u), cb = lerp(cA[2], cB[2], u);
          data[i] = clamp(src[i] * base * 0.35 + cr * 255 * e, 0, 255);
          data[i + 1] = clamp(src[i + 1] * base * 0.35 + cg * 255 * e, 0, 255);
          data[i + 2] = clamp(src[i + 2] * base * 0.35 + cb * 255 * e, 0, 255);
        }
      }
    },
  },
];
