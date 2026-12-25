import { P, n, clamp, hash, hash2, copyOf, remap, rgbShift, noisePass, glowOverlay, getTmp } from './fx-core.js';

function drawScanlines(ctx, w, h, density, opacity, alphaScale = 1) {
  const step = Math.max(2, Math.round((16 - clamp(density, 1, 16)) * (h / 360) * 0.45 + 2));
  ctx.save();
  ctx.fillStyle = `rgba(0,0,0,${clamp((opacity / 100) * 0.62 * alphaScale, 0, 0.95).toFixed(3)})`;
  for (let y = 0; y < h; y += step) {
    ctx.fillRect(0, y, w, Math.max(1, step * 0.46));
  }
  ctx.restore();
}

function vignette(ctx, w, h, strength, softness = 0.5, color = '0,0,0') {
  const amt = clamp(strength / 100, 0, 1);
  const inner = Math.max(0.1, 1 - amt * 0.75 - softness * 0.1);
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35 * inner, w / 2, h / 2, Math.hypot(w, h) * 0.56);
  g.addColorStop(0, `rgba(${color},0)`);
  g.addColorStop(Math.min(0.92, Math.max(0.2, inner)), `rgba(${color},0)`);
  g.addColorStop(1, `rgba(${color},${(0.92 * amt).toFixed(3)})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function rowJitter(data, w, h, amp, seed, bottomOnly = false) {
  const src = copyOf(data);
  const startY = bottomOnly ? Math.round(h * 0.62) : 0;
  for (let y = startY; y < h; y++) {
    const band = Math.floor(y / Math.max(2, Math.round(h / 80)));
    let dx = (hash(band * 7.3 + seed * 13.1) - 0.5) * amp * 2;
    if (bottomOnly) dx += Math.sin((y - startY) * 0.12 + seed) * amp * 1.8;
    const ox = Math.round(dx);
    if (!ox) continue;
    for (let x = 0; x < w; x++) {
      const sx = clamp(x + ox, 0, w - 1);
      const si = (y * w + sx) * 4;
      const di = (y * w + x) * 4;
      data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2];
    }
  }
}

function pixelSort(data, w, h, density, t) {
  const src = copyOf(data);
  const step = Math.max(2, Math.round(h / (12 + density * 0.5)));
  const rowList = [];
  for (let y = 0; y < h; y += step) rowList.push(y);
  for (const y of rowList) {
    const span = w * (0.18 + hash(y * 5.17 + Math.floor(t * 1.5)) * 0.55);
    const start = Math.floor(hash(y * 2.31 + 4.2) * (w - span));
    const px = [];
    for (let x = start; x < start + span; x++) {
      const i = (y * w + x) * 4;
      px.push([src[i], src[i + 1], src[i + 2], src[i + 3], 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]]);
    }
    px.sort((a, b) => a[4] - b[4]);
    for (let k = 0; k < px.length; k++) {
      const i = (y * w + start + k) * 4;
      data[i] = px[k][0]; data[i + 1] = px[k][1]; data[i + 2] = px[k][2]; data[i + 3] = px[k][3];
    }
  }
}

function filmDustAndScratches(ctx, w, h, amount, t, seedShift = 0) {
  const cnt = Math.round(amount * 0.35);
  const sc = Math.floor(t * 8 + seedShift);
  ctx.save();
  for (let i = 0; i < cnt; i++) {
    const x = hash(i * 7.1 + sc * 3.7) * w;
    const y = hash(i * 3.9 + sc * 5.3) * h;
    const r = 0.6 + hash(i * 2.2) * 2.4 * (w / 640);
    ctx.fillStyle = hash(i * 9.7 + sc) > 0.45 ? 'rgba(10,8,6,0.55)' : 'rgba(255,248,225,0.5)';
    ctx.beginPath();
    ctx.ellipse(x, y, r * (0.6 + hash(i) * 1.4), r, hash(i * 4.1) * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  const scratches = Math.max(1, Math.round(amount / 22));
  for (let s = 0; s < scratches; s++) {
    const x = hash(s * 5.3 + sc * 1.7) * w;
    ctx.strokeStyle = `rgba(255,250,235,${(0.12 + hash(s + sc) * 0.28).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, w / 640);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.bezierCurveTo(x + (hash(s * 2.1 + sc) - 0.5) * 8, h * 0.33, x + (hash(s * 3.3 + sc) - 0.5) * 8, h * 0.66, x + (hash(s * 4.7 + sc) - 0.5) * 6, h);
    ctx.stroke();
  }
  ctx.restore();
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export const RETRO_EFFECTS = [
  {
    id: 'vhs', previewOnly: true, name: 'VHS', cat: 'retro',
    desc: 'Wobbly analog tape with chroma bleed, noise and scanlines.',
    params: [P('noise', 'Noise', 0, 100, 52, 1, '%'), P('tracking', 'Tracking', 0, 100, 45, 1, '%'), P('chroma', 'Chroma Bleed', 0, 100, 55, 1, '%')],
    filter: (p) => `saturate(${(1 + n(p, 'chroma', 55) / 100 * 0.28).toFixed(3)}) contrast(${(1 + n(p, 'noise', 52) / 100 * 0.08).toFixed(3)})`,
    post: (data, p, t, w, h) => {
      rgbShift(data, w, h, n(p, 'chroma', 55) * 0.55, 0);
      rowJitter(data, w, h, n(p, 'tracking', 45) / 100 * w * 0.014, Math.floor(t * 10));
      noisePass(data, w, h, (n(p, 'noise', 52) / 100) * 34, Math.floor(t * 24), true);
    },
    overlay: (ctx, w, h, p, t) => {
      drawScanlines(ctx, w, h, 5, 35 * (0.4 + n(p, 'noise', 52) / 100));
      const y = ((t * 0.12) % 1) * h;
      ctx.fillStyle = 'rgba(235,245,255,0.12)';
      ctx.fillRect(0, y, w, Math.max(1, h * 0.012));
    },
  },
  {
    id: 'crt', name: 'CRT', cat: 'retro',
    desc: 'Curved tube screen with phosphor glow and scanlines.',
    params: [P('strength', 'Strength', 0, 100, 60, 1, '%'), P('scanlines', 'Scanlines', 0, 100, 55, 1, '%')],
    filter: (p) => `contrast(${(1 + n(p, 'strength', 60) / 100 * 0.16).toFixed(3)}) saturate(${(1 + n(p, 'strength', 60) / 100 * 0.22).toFixed(3)})`,
    post: (data, p, t, w, h) => {
      const k = 0.22 + n(p, 'strength', 60) / 100 * 0.4;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const r = Math.hypot(nx, ny);
        const rs = r < 0.0001 ? 0 : r * (1 - k + k * r * r * 0.92);
        const half = Math.min(w, h) / 2;
        out[0] = r < 0.0001 ? x : w / 2 + ((nx / r) * rs * half) / 0.94;
        out[1] = r < 0.0001 ? y : h / 2 + ((ny / r) * rs * half) / 0.94;
      });
      rgbShift(data, w, h, n(p, 'strength', 60) * 0.18, 0);
    },
    overlay: (ctx, w, h, p) => {
      glowOverlay(ctx, w, h, 26, 40, { brightness: 1.2, saturate: 1.3 });
      drawScanlines(ctx, w, h, 9, n(p, 'scanlines', 55));
      vignette(ctx, w, h, 55, 0.3);
    },
  },
  {
    id: 'scanlines', name: 'Scanlines', cat: 'retro',
    desc: 'Clean horizontal display lines for a monitor look.',
    params: [P('density', 'Density', 2, 16, 7, 1, ''), P('opacity', 'Opacity', 0, 100, 42, 1, '%')],
    overlay: (ctx, w, h, p) => drawScanlines(ctx, w, h, n(p, 'density', 7), n(p, 'opacity', 42)),
  },
  {
    id: 'rgb-split', name: 'RGB Split', cat: 'retro',
    desc: 'Separates red and blue channels for a chromatic offset.',
    params: [P('amount', 'Amount', 0, 100, 38, 1, '%'), P('angle', 'Angle', 0, 360, 0, 1, '°')],
    post: (data, p, t, w, h) => rgbShift(data, w, h, n(p, 'amount', 38), n(p, 'angle', 0)),
  },
  {
    id: 'glitch', name: 'Glitch', cat: 'retro',
    desc: 'Digital tearing, datamosh slices and RGB separation.',
    params: [P('intensity', 'Intensity', 0, 100, 55, 1, '%'), P('speed', 'Speed', 0, 100, 55, 1, ''), P('rgb', 'RGB Split', 0, 100, 55, 1, '%')],
    post: (data, p, t, w, h) => {
      const inten = n(p, 'intensity', 55) / 100;
      const seed = Math.floor(t * (4 + n(p, 'speed', 55) / 100 * 14));
      const src = copyOf(data);
      const bands = 5 + Math.round(inten * 9);
      for (let b = 0; b < bands; b++) {
        if (hash(b * 3.3 + seed * 7.1) > 0.72) continue;
        const y0 = Math.floor(hash(b * 5.1 + seed * 2.9) * h);
        const bh = Math.max(2, Math.floor((0.02 + hash(b * 2.7 + seed) * 0.1) * h));
        const dx = Math.round((hash(b * 8.3 + seed * 3.7) - 0.5) * inten * w * 0.35);
        for (let y = y0; y < Math.min(h, y0 + bh); y++) {
          for (let x = 0; x < w; x++) {
            const sx = clamp(x + dx, 0, w - 1);
            const si = (y * w + sx) * 4;
            const di = (y * w + x) * 4;
            data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2];
          }
        }
      }
      rgbShift(data, w, h, n(p, 'rgb', 55) * inten, 0);
    },
    overlay: (ctx, w, h, p, t) => {
      const seed = Math.floor(t * 6);
      if (hash(seed * 5.7) > 0.36) {
        const y = hash(seed * 2.3) * h;
        ctx.fillStyle = 'rgba(70,240,255,0.28)';
        ctx.fillRect(hash(seed) * w * 0.5, y, w * (0.15 + hash(seed * 1.1) * 0.3), Math.max(2, h * 0.014));
      }
    },
  },
  {
    id: 'glitch-slice', name: 'Glitch Slice', cat: 'retro',
    desc: 'Chunky horizontal slices shift out of alignment.',
    params: [P('intensity', 'Intensity', 0, 100, 55, 1, '%'), P('slices', 'Slices', 3, 20, 7, 1, ''), P('speed', 'Speed', 0, 100, 40, 1, '')],
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const slices = Math.round(n(p, 'slices', 7));
      const seed = Math.floor(t * (2 + n(p, 'speed', 40) / 100 * 8));
      const amp = (n(p, 'intensity', 55) / 100) * w * 0.28;
      const sh = h / slices;
      for (let s = 0; s < slices; s++) {
        const dx = Math.round((hash(s * 4.3 + seed * 3.1) - 0.5) * amp);
        if (Math.abs(dx) < 2) continue;
        const y0 = Math.floor(s * sh);
        const y1 = Math.min(h, Math.floor((s + 1) * sh));
        for (let y = y0; y < y1; y++) {
          for (let x = 0; x < w; x++) {
            const si = (y * w + clamp(x + dx, 0, w - 1)) * 4;
            const di = (y * w + x) * 4;
            data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2];
          }
        }
      }
    },
  },
  {
    id: 'datamosh', previewOnly: true, name: 'Datamosh', cat: 'retro',
    desc: 'Smeared, corrupted bands dragged sideways.',
    params: [P('amount', 'Amount', 0, 100, 58, 1, '%'), P('speed', 'Speed', 0, 100, 35, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const amt = n(p, 'amount', 58) / 100;
      const sp = n(p, 'speed', 35) / 100;
      const tmp = getTmp(w, h, 1);
      tmp.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
      const seed = Math.floor(t * (1 + sp * 5));
      ctx.save();
      ctx.globalAlpha = 0.72;
      for (let b = 0; b < 7; b++) {
        if (hash(b * 4.7 + seed) > 0.55) continue;
        const y = hash(b * 2.3 + seed * 3) * h;
        const bh = h * (0.04 + hash(b * 6.1) * 0.12) * amt;
        const dx = (hash(b * 8.1 + seed * 1.7) - 0.5) * w * 0.45 * amt;
        ctx.drawImage(tmp, 0, clamp(y, 0, h - 1), w, bh, dx, y, w, bh);
      }
      ctx.restore();
    },
  },
  {
    id: 'pixel-sort', previewOnly: true, name: 'Pixel Sort', cat: 'retro',
    desc: 'Sorts brightness along scanlines for glitch-art streaks.',
    params: [P('density', 'Density', 0, 100, 42, 1, '%'), P('speed', 'Speed', 0, 100, 25, 1, '')],
    post: (data, p, t, w, h) => pixelSort(data, w, h, n(p, 'density', 42), t * (n(p, 'speed', 25) / 100)),
  },
  {
    id: 'old-film', name: 'Old Film', cat: 'retro',
    desc: 'Sepia silent-era stock with flicker, grain and scratches.',
    params: [P('amount', 'Amount', 0, 100, 62, 1, '%'), P('scratches', 'Scratches', 0, 100, 50, 1, '%'), P('grain', 'Grain', 0, 100, 44, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 62) / 100; return `sepia(${(a * 0.55).toFixed(3)}) contrast(${(1 + a * 0.25).toFixed(3)}) brightness(${(1 + a * 0.06).toFixed(3)})`; },
    post: (data, p, t, w, h) => {
      noisePass(data, w, h, n(p, 'grain', 44) * 0.5, Math.floor(t * 16), false);
      const flick = 1 + (hash(Math.floor(t * 14) * 3.3) - 0.5) * (n(p, 'amount', 62) / 100) * 0.2;
      for (let i = 0; i < data.length; i += 4) {
        data[i] *= flick; data[i + 1] *= flick; data[i + 2] *= flick;
      }
    },
    overlay: (ctx, w, h, p, t) => {
      filmDustAndScratches(ctx, w, h, n(p, 'scratches', 50), t, 2);
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.hypot(w, h) * 0.55);
      g.addColorStop(0, 'rgba(20,10,0,0)');
      g.addColorStop(1, `rgba(20,10,0,${(0.5 * n(p, 'amount', 62) / 100).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  },
  {
    id: 'vhs-noise', name: 'VHS Noise', cat: 'retro',
    desc: 'Snowy static bands and tape hiss over the image.',
    params: [P('amount', 'Amount', 0, 100, 55, 1, '%'), P('speed', 'Speed', 0, 100, 45, 1, '')],
    post: (data, p, t, w, h) => noisePass(data, w, h, n(p, 'amount', 55) * 0.75, Math.floor(t * 24), true),
    overlay: (ctx, w, h, p, t) => {
      const amt = n(p, 'amount', 55) / 100;
      const seed = Math.floor(t * (6 + n(p, 'speed', 45) / 100 * 12));
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let b = 0; b < 5; b++) {
        if (hash(b * 3.7 + seed) > 0.4) continue;
        const y = hash(b * 7.3 + seed * 2.1) * h;
        ctx.fillStyle = `rgba(235,240,255,${(0.16 * amt).toFixed(3)})`;
        ctx.fillRect(0, y, w, Math.max(2, h * 0.018));
      }
      ctx.restore();
      drawScanlines(ctx, w, h, 5, 30 * amt);
    },
  },
  {
    id: 'tracking-error', previewOnly: true, name: 'Tracking Error', cat: 'retro',
    desc: 'Torn bottom band and rolling distortion bars.',
    params: [P('strength', 'Strength', 0, 100, 58, 1, '%'), P('speed', 'Speed', 0, 100, 45, 1, '')],
    post: (data, p, t, w, h) => {
      const amp = (n(p, 'strength', 58) / 100) * w * 0.16;
      rowJitter(data, w, h, amp, Math.floor(t * (5 + n(p, 'speed', 45) / 100 * 8)), true);
      noisePass(data, w, h, n(p, 'strength', 58) * 0.18, Math.floor(t * 20), true);
    },
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'strength', 58) / 100;
      const y = h * (0.66 + ((t * 0.1) % 0.24));
      ctx.fillStyle = `rgba(240,246,255,${(0.2 * a).toFixed(3)})`;
      ctx.fillRect(0, y, w, Math.max(1, h * 0.007));
      ctx.fillStyle = `rgba(0,0,0,${(0.3 * a).toFixed(3)})`;
      ctx.fillRect(0, y + h * 0.012, w, Math.max(2, h * 0.02));
    },
  },
  {
    id: 'arcade', previewOnly: true, name: 'Arcade', cat: 'retro',
    desc: '24-bit console palette, scanlines and sharp pixels.',
    params: [P('strength', 'Strength', 0, 100, 62, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 62) / 100; return `saturate(${(1 + s * 0.4).toFixed(3)}) contrast(${(1 + s * 0.2).toFixed(3)})`; },
    post: (data, p, t, w, h) => {
      const s = n(p, 'strength', 62) / 100;
      rgbShift(data, w, h, s * 16, 0);
      const lv = Math.round(12 - s * 7);
      const q = 255 / Math.max(1, lv - 1);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.round(data[i] / q) * q;
        data[i + 1] = Math.round(data[i + 1] / q) * q;
        data[i + 2] = Math.round(data[i + 2] / q) * q;
      }
    },
    overlay: (ctx, w, h, p) => drawScanlines(ctx, w, h, 4, 40 * (n(p, 'strength', 62) / 100)),
  },
  {
    id: 'vaporwave', previewOnly: true, name: 'Vaporwave', cat: 'retro',
    desc: 'Sunset gradients and a neon perspective grid.',
    params: [P('strength', 'Strength', 0, 100, 65, 1, '%'), P('speed', 'Speed', 0, 100, 35, 1, '')],
    filter: (p) => { const s = n(p, 'strength', 65) / 100; return `hue-rotate(${(-36 * s).toFixed(1)}deg) saturate(${(1 + s * 0.8).toFixed(3)}) contrast(${(1 + s * 0.16).toFixed(3)}) brightness(${(1 + s * 0.04).toFixed(3)})`; },
    overlay: (ctx, w, h, p, t) => {
      const s = n(p, 'strength', 65) / 100;
      const sp = n(p, 'speed', 35) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, `rgba(255,50,190,${(0.36 * s).toFixed(3)})`);
      g.addColorStop(0.55, `rgba(120,60,255,${(0.1 * s).toFixed(3)})`);
      g.addColorStop(1, `rgba(0,225,255,${(0.34 * s).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = `rgba(40,245,255,${(0.52 * s).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, w / 640);
      const horizon = h * 0.66;
      for (let i = 0; i < 9; i++) {
        const k = ((i + (t * sp * 1.4) % 1) / 9) ** 2.2;
        const y = horizon + k * (h - horizon);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      for (let i = -6; i <= 6; i++) {
        ctx.beginPath();
        ctx.moveTo(w / 2 + i * w * 0.045, horizon);
        ctx.lineTo(w / 2 + i * w * 0.26, h);
        ctx.stroke();
      }
      ctx.restore();
    },
  },
  {
    id: 'static-noise', name: 'Static', cat: 'retro',
    desc: 'Analog television snow and signal static.',
    params: [P('amount', 'Amount', 0, 100, 58, 1, '%'), P('color', 'Color Noise', 0, 100, 30, 1, '%')],
    filter: (p) => `saturate(${(0.5 + n(p, 'color', 30) / 100).toFixed(3)}) contrast(1.08)`,
    post: (data, p, t, w, h) => {
      const a = n(p, 'amount', 58) / 100;
      const colored = n(p, 'color', 30) >= 45;
      noisePass(data, w, h, 30 + a * 85, Math.floor(t * 24), colored);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = clamp(data[i] + (hash2(i + Math.floor(t * 24)) - 0.5) * 90 * a, 0, 255);
      }
    },
  },
  {
    id: 'heavy-vignette', name: 'Heavy Vignette', cat: 'retro',
    desc: 'Dark, dramatic edges that pull focus to the center.',
    params: [P('strength', 'Strength', 0, 100, 68, 1, '%'), P('softness', 'Softness', 0, 100, 42, 1, '%')],
    overlay: (ctx, w, h, p) => vignette(ctx, w, h, n(p, 'strength', 68), n(p, 'softness', 42) / 100),
  },
  {
    id: '8mm', previewOnly: true, name: '8mm Film', cat: 'retro',
    desc: 'Weaving home-movie frame with warm grain and flicker.',
    params: [P('amount', 'Amount', 0, 100, 58, 1, '%'), P('grain', 'Grain', 0, 100, 52, 1, '%'), P('weave', 'Frame Weave', 0, 100, 45, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 58) / 100; return `sepia(${(a * 0.38).toFixed(3)}) saturate(${(1 + a * 0.25).toFixed(3)}) contrast(${(1 + a * 0.28).toFixed(3)})`; },
    post: (data, p, t, w, h) => {
      const weave = (n(p, 'weave', 45) / 100) * (w / 640) * 5;
      const seed = Math.floor(t * 12);
      const ox = (hash(seed * 2.1) - 0.5) * 2 * weave;
      const oy = (hash(seed * 4.7 + 2) - 0.5) * 2 * weave;
      if (Math.abs(ox) + Math.abs(oy) > 0.4) {
        remap(data, w, h, (x, y, nx, ny, out) => {
          out[0] = x + ox;
          out[1] = y + oy;
        });
      }
      noisePass(data, w, h, n(p, 'grain', 52) * 0.7, seed, true);
      const flick = 1 + (hash(seed * 7.3) - 0.5) * 0.16;
      for (let i = 0; i < data.length; i += 4) {
        data[i] *= flick; data[i + 1] *= flick; data[i + 2] *= flick;
      }
    },
    overlay: (ctx, w, h, p, t) => {
      filmDustAndScratches(ctx, w, h, 34, t, 5);
      vignette(ctx, w, h, 58, 0.4, '18,12,6');
    },
  },
  {
    id: 'dither', previewOnly: true, name: 'Dither', cat: 'retro',
    desc: 'Ordered dot dithering with a retro computer palette.',
    params: [P('levels', 'Levels', 2, 8, 3, 1, ''), P('scale', 'Dot Size', 1, 6, 2, 1, '')],
    post: (data, p, t, w, h) => {
      const lv = Math.max(2, Math.round(n(p, 'levels', 3)));
      const sc = Math.max(1, Math.round(n(p, 'scale', 2)));
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const bx = Math.floor(x / sc) % 4;
          const by = Math.floor(y / sc) % 4;
          const th = (BAYER[by * 4 + bx] + 0.5) / 16 - 0.5;
          for (let c = 0; c < 3; c++) {
            const v = (src[i + c] / 255) * (lv - 1) + th * 0.95;
            data[i + c] = clamp(Math.round(v) / (lv - 1), 0, 1) * 255;
          }
        }
      }
    },
  },
];
