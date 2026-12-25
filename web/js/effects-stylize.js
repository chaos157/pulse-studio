import { P, n, clamp, lerp, hash, copyOf, remap, grayscaleArray, edgeMap, boxBlurGray, lutAt, PALETTES, getTmp, rgbShift, noisePass } from './fx-core.js';

function toonPost(data, w, h, levels, edgeStrength, colored = true) {
  const src = copyOf(data);
  const gray = grayscaleArray(src, w, h);
  const edges = edgeMap(gray, w, h);
  const lv = Math.max(2, Math.round(levels));
  const q = 255 / (lv - 1);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const e = clamp(edges[y * w + x] / 135, 0, 1) * edgeStrength;
      if (colored) {
        for (let c = 0; c < 3; c++) {
          const flat = Math.round(src[i + c] / q) * q;
          data[i + c] = clamp(lerp(flat, 8, e), 0, 255);
        }
      } else {
        const l = Math.round(gray[y * w + x] / q) * q;
        const v = clamp(lerp(l, 5, e), 0, 255);
        data[i] = data[i + 1] = data[i + 2] = v;
      }
    }
  }
}

function palettePost(data, w, h, palette) {
  const src = copyOf(data);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const l = (0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]) / 255;
      const c = lutAt(palette, l);
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
    }
  }
}

function halftonePost(data, p, t, w, h) {
  const size = n(p, 'size', 8);
  const cell = Math.max(3, Math.round((size * w) / 640 * 1.35));
  const src = copyOf(data);
  const mode = n(p, 'color', 0) >= 50;
  for (let by = 0; by < h; by += cell) {
    for (let bx = 0; bx < w; bx += cell) {
      const yEnd = Math.min(h, by + cell);
      const xEnd = Math.min(w, bx + cell);
      let r = 0, g = 0, b = 0, cnt = 0;
      for (let y = by; y < yEnd; y += 2) {
        for (let x = bx; x < xEnd; x += 2) {
          const i = (y * w + x) * 4;
          r += src[i]; g += src[i + 1]; b += src[i + 2]; cnt++;
        }
      }
      r /= cnt || 1; g /= cnt || 1; b /= cnt || 1;
      const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const cx = (bx + xEnd) / 2;
      const cy = (by + yEnd) / 2;
      const radius = (cell * 0.62) * Math.sqrt(clamp(1 - l, 0, 1));
      const ir = mode ? 255 : 250, ig = mode ? 255 : 247, ib = mode ? 255 : 236;
      const dr = mode ? r : 16, dg = mode ? g : 18, db = mode ? b : 28;
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const i = (y * w + x) * 4;
          const inside = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= radius;
          data[i] = inside ? dr : ir;
          data[i + 1] = inside ? dg : ig;
          data[i + 2] = inside ? db : ib;
          data[i + 3] = src[i + 3];
        }
      }
    }
  }
}

export const STYLIZE_EFFECTS = [
  {
    id: 'comic', name: 'Comic Book', cat: 'stylize',
    desc: 'Bold ink outlines with flat, punchy halftone-ready color.',
    params: [P('levels', 'Color Levels', 2, 8, 4, 1, ''), P('edges', 'Ink Lines', 0, 100, 72, 1, '%'), P('vivid', 'Vividness', 0, 100, 55, 1, '%')],
    filter: (p) => `saturate(${(1 + n(p, 'vivid', 55) / 100 * 0.65).toFixed(3)}) contrast(${(1 + n(p, 'vivid', 55) / 100 * 0.16).toFixed(3)})`,
    post: (data, p, t, w, h) => toonPost(data, w, h, n(p, 'levels', 4), clamp(n(p, 'edges', 72) / 62, 0, 1.4), true),
  },
  {
    id: 'cartoon', name: 'Cartoon', cat: 'stylize',
    desc: 'Soft cel-shaded colors with thick cartoon outlines.',
    params: [P('levels', 'Shading', 2, 8, 5, 1, ''), P('edges', 'Outlines', 0, 100, 66, 1, '%')],
    filter: (p, t, { w = 640 } = {}) => `blur(${(0.9 * (w / 640)).toFixed(2)}px) saturate(1.25) contrast(1.05)`,
    post: (data, p, t, w, h) => toonPost(data, w, h, n(p, 'levels', 5), clamp(n(p, 'edges', 66) / 58, 0, 1.4), true),
  },
  {
    id: 'sketch', previewOnly: true, name: 'Pencil Sketch', cat: 'stylize',
    desc: 'Graphite line drawing on warm paper.',
    params: [P('strength', 'Strength', 0, 100, 78, 1, '%'), P('softness', 'Softness', 1, 8, 3, 1, '')],
    filter: () => 'grayscale(1) contrast(1.05)',
    post: (data, p, t, w, h) => {
      const strength = clamp(n(p, 'strength', 78) / 100, 0, 1);
      const r = Math.max(1, Math.round((n(p, 'softness', 3) * w) / 640 * 1.5));
      const src = copyOf(data);
      const gray = grayscaleArray(src, w, h);
      const inv = new Float32Array(w * h);
      for (let i = 0; i < gray.length; i++) inv[i] = 255 - gray[i];
      const blurInv = boxBlurGray(inv, w, h, r);
      for (let y = 0, j = 0; y < h; y++) {
        for (let x = 0; x < w; x++, j++) {
          const i = j * 4;
          const dodge = 255 - blurInv[j];
          const pencil = clamp((gray[j] * 255) / Math.max(12, dodge), 0, 255);
          const paper = [lerp(250, pencil * 0.98 + 6, strength), lerp(247, pencil * 0.97 + 5, strength), lerp(236, pencil * 0.94 + 3, strength)];
          const has = src[i + 3] > 0;
          data[i] = has ? paper[0] : src[i];
          data[i + 1] = has ? paper[1] : src[i + 1];
          data[i + 2] = has ? paper[2] : src[i + 2];
          data[i + 3] = src[i + 3];
        }
      }
    },
  },
  {
    id: 'oil-paint', name: 'Oil Paint', cat: 'stylize',
    desc: 'Thick brush-like color patches with soft edges.',
    params: [P('brush', 'Brush Softness', 0, 100, 35, 1, '%'), P('levels', 'Paint Layers', 3, 10, 6, 1, '')],
    filter: (p, t, { w = 640 } = {}) => `saturate(${(1.25 + n(p, 'brush', 35) / 100 * 0.2).toFixed(3)}) contrast(1.08) blur(${(n(p, 'brush', 35) * (w / 640) * 0.045).toFixed(2)}px)`,
    post: (data, p, t, w, h) => {
      const lv = Math.max(2, Math.round(n(p, 'levels', 6)));
      const q = 255 / (lv - 1);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.round(data[i] / q) * q;
        data[i + 1] = Math.round(data[i + 1] / q) * q;
        data[i + 2] = Math.round(data[i + 2] / q) * q;
      }
    },
  },
  {
    id: 'watercolor', previewOnly: true, name: 'Watercolor', cat: 'stylize',
    desc: 'Translucent washes pooling on textured paper.',
    params: [P('amount', 'Wash', 0, 100, 58, 1, '%'), P('texture', 'Paper Grain', 0, 100, 38, 1, '%')],
    filter: (p, t, { w = 640 } = {}) => `saturate(0.88) brightness(${(1 + n(p, 'amount', 58) / 100 * 0.12).toFixed(3)}) contrast(0.94) blur(${(1.2 * (w / 640)).toFixed(2)}px)`,
    post: (data, p, t, w, h) => {
      const lv = 9;
      const q = 255 / (lv - 1);
      const tex = n(p, 'texture', 38) / 100;
      const seed = Math.floor(t * 2);
      for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i += 4) {
          for (let c = 0; c < 3; c++) {
            const flat = Math.round(data[i + c] / q) * q;
            const grain = (hash((x >> 1) * 3.1 + (y >> 1) * 7.3 + seed) - 0.5) * 28 * tex;
            data[i + c] = clamp(lerp(data[i + c], flat, 0.8) + grain, 0, 255);
          }
        }
      }
    },
    overlay: (ctx, w, h, p) => {
      colWash(ctx, w, h, (n(p, 'amount', 58) / 100) * 0.12);
    },
  },
  {
    id: 'halftone', previewOnly: true, name: 'Halftone', cat: 'stylize',
    desc: 'Newspaper-style dot screen in mono or color.',
    params: [P('size', 'Dot Size', 3, 24, 8, 1, ''), P('color', 'Color Mode', 0, 100, 25, 1, '%')],
    post: (data, p, t, w, h) => halftonePost(data, p, t, w, h),
  },
  {
    id: 'emboss', previewOnly: true, name: 'Emboss', cat: 'stylize',
    desc: 'Sculpted bas-relief highlights pressed into gray.',
    params: [P('strength', 'Strength', 0, 100, 65, 1, '%')],
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const s = clamp(n(p, 'strength', 65) / 60, 0.2, 2.2);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const li = (y * w + x) * 4;
          const l = (yy, xx) => {
            const i = (yy * w + xx) * 4;
            return 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
          };
          const d = (l(y - 1, x - 1) + 2 * l(y, x - 1) + l(y + 1, x - 1) - l(y - 1, x + 1) - 2 * l(y, x + 1) - l(y + 1, x + 1)) * s * 0.55;
          const v = clamp(138 + d, 0, 255);
          data[li] = v; data[li + 1] = v; data[li + 2] = v;
        }
      }
    },
  },
  {
    id: 'edge-detect', previewOnly: true, name: 'Edge Detect', cat: 'stylize',
    desc: 'Glowing contours extracted from the image.',
    params: [P('strength', 'Strength', 0, 100, 72, 1, '%'), P('glow', 'Glow', 0, 100, 48, 1, '%')],
    filter: () => 'grayscale(1) contrast(1.2)',
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const gray = grayscaleArray(src, w, h);
      const edges = edgeMap(gray, w, h);
      const s = clamp(n(p, 'strength', 72) / 55, 0.3, 1.9);
      for (let j = 0, i = 0; j < edges.length; j++, i += 4) {
        const e = clamp(Math.pow(edges[j] / 255, 0.85) * s * 320, 0, 255);
        data[i] = e * 0.92; data[i + 1] = e * 0.98; data[i + 2] = e;
      }
    },
    overlay: (ctx, w, h, p) => {
      const g = clamp(n(p, 'glow', 48) / 100, 0, 1);
      if (g > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.globalAlpha = g * 0.5;
        ctx.filter = `blur(${(2.5 * w) / 640}px)`;
        ctx.drawImage(ctx.canvas, 0, 0, w, h);
        ctx.restore();
      }
    },
  },
  {
    id: 'xray', previewOnly: true, name: 'X-Ray', cat: 'stylize',
    desc: 'Inverted radiograph in cool cyan-blue densities.',
    params: [P('strength', 'Strength', 0, 100, 72, 1, '%'), P('brightness', 'Brightness', 0, 100, 45, 1, '%')],
    post: (data, p, t, w, h) => {
      const s = clamp(n(p, 'strength', 72) / 100, 0, 1);
      const br = 0.7 + n(p, 'brightness', 45) / 100 * 0.65;
      const src = copyOf(data);
      for (let i = 0; i < data.length; i += 4) {
        const l = (0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]) / 255;
        const c = lutAt(PALETTES.xray, clamp((1 - l) * br, 0, 1));
        data[i] = lerp(src[i], c[0], s);
        data[i + 1] = lerp(src[i + 1], c[1], s);
        data[i + 2] = lerp(src[i + 2], c[2], s);
      }
    },
  },
  {
    id: 'thermal', previewOnly: true, name: 'Thermal', cat: 'stylize',
    desc: 'Infrared heat-map palette from cool violet to white-hot.',
    params: [P('strength', 'Strength', 0, 100, 82, 1, '%'), P('contrast', 'Contrast', 0, 100, 35, 1, '%')],
    post: (data, p, t, w, h) => {
      const s = clamp(n(p, 'strength', 82) / 100, 0, 1);
      const c = 0.7 + n(p, 'contrast', 35) / 100 * 0.8;
      const src = copyOf(data);
      for (let i = 0; i < data.length; i += 4) {
        let l = (0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]) / 255;
        l = clamp((l - 0.5) * c + 0.5, 0, 1);
        const col = lutAt(PALETTES.thermal, l);
        data[i] = lerp(src[i], col[0], s);
        data[i + 1] = lerp(src[i + 1], col[1], s);
        data[i + 2] = lerp(src[i + 2], col[2], s);
      }
    },
  },
  {
    id: 'matrix', previewOnly: true, name: 'Matrix', cat: 'stylize',
    desc: 'Phosphor-green code rain over a digitized image.',
    params: [P('strength', 'Strength', 0, 100, 78, 1, '%'), P('speed', 'Speed', 0, 100, 45, 1, '')],
    filter: () => 'contrast(1.15)',
    post: (data, p, t, w, h) => {
      const s = clamp(n(p, 'strength', 78) / 100, 0, 1);
      const src = copyOf(data);
      for (let i = 0; i < data.length; i += 4) {
        const l = (0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]) / 255;
        const col = lutAt(PALETTES.matrix, clamp(l * 1.1, 0, 1));
        data[i] = lerp(src[i], col[0], s);
        data[i + 1] = lerp(src[i + 1], col[1], s);
        data[i + 2] = lerp(src[i + 2], col[2], s);
      }
    },
    overlay: (ctx, w, h, p, t) => {
      const s = n(p, 'strength', 78) / 100;
      const sp = n(p, 'speed', 45) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const cols = Math.max(14, Math.round(w / 22));
      for (let c = 0; c < cols; c++) {
        const x = (c + 0.5) * (w / cols);
        const speed = 0.35 + hash(c * 3.1) * 0.9;
        const y = ((hash(c * 7.7) + t * sp * speed * 0.35) % 1) * h;
        const len = (0.08 + hash(c * 2.2) * 0.22) * h;
        const g = ctx.createLinearGradient(0, y - len, 0, y);
        g.addColorStop(0, 'rgba(30,255,120,0)');
        g.addColorStop(0.8, `rgba(70,255,140,${(0.3 * s).toFixed(3)})`);
        g.addColorStop(1, `rgba(200,255,220,${(0.75 * s).toFixed(3)})`);
        ctx.fillStyle = g;
        ctx.fillRect(x - 1, y - len, Math.max(1.5, w / 420), len);
      }
      ctx.restore();
    },
  },
  {
    id: 'neon-edge', previewOnly: true, name: 'Neon Edge', cat: 'stylize',
    desc: 'Magenta and cyan light contours on black.',
    params: [P('strength', 'Strength', 0, 100, 75, 1, '%'), P('glow', 'Glow', 0, 100, 55, 1, '%')],
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const gray = grayscaleArray(src, w, h);
      const edges = edgeMap(gray, w, h);
      const s = clamp(n(p, 'strength', 75) / 55, 0.2, 1.8);
      const stops = [[0, 8, 3, 24], [0.35, 255, 30, 176], [0.7, 40, 230, 255], [1, 255, 255, 255]];
      for (let j = 0, i = 0; j < edges.length; j++, i += 4) {
        const e = clamp(Math.pow(edges[j] / 255, 0.7) * s * 1.15, 0, 1);
        const c = lutAt(stops, e);
        data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
      }
    },
    overlay: (ctx, w, h, p) => {
      const g = clamp(n(p, 'glow', 55) / 100, 0, 1);
      if (g > 0.02) {
        const tmp = getTmp(w, h, 1);
        tmp.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.globalAlpha = g * 0.85;
        ctx.filter = `blur(${(4 * w) / 640}px) saturate(1.8)`;
        ctx.drawImage(tmp, 0, 0, w, h);
        ctx.restore();
      }
    },
  },
  {
    id: 'hologram', previewOnly: true, name: 'Hologram', cat: 'stylize',
    desc: 'Flickering cyan projection with scanlines and glitches.',
    params: [P('strength', 'Strength', 0, 100, 64, 1, '%'), P('scanlines', 'Scanlines', 0, 100, 55, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 64) / 100; return `hue-rotate(${(150 + s * 25).toFixed(1)}deg) saturate(${(1 + s * 0.4).toFixed(3)}) brightness(${(1 + s * 0.14).toFixed(3)}) contrast(1.08)`; },
    post: (data, p, t, w, h) => {
      rgbShift(data, w, h, n(p, 'strength', 64) * 0.4, 0);
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        const off = Math.round(Math.sin(y * 0.2 + t * 4) * 1.4 * (w / 640));
        if (!off) continue;
        for (let x = 0; x < w; x++) {
          const si = (y * w + clamp(x + off, 0, w - 1)) * 4;
          const di = (y * w + x) * 4;
          data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2];
        }
      }
    },
    overlay: (ctx, w, h, p, t) => {
      const s = n(p, 'strength', 64) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgba(20,200,255,${(0.14 * s).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = `rgba(0,5,20,${(0.3 * (n(p, 'scanlines', 55) / 100)).toFixed(3)})`;
      for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 2);
      const glitchSeed = Math.floor(t * 7);
      if (hash(glitchSeed * 4.1) > 0.6) {
        ctx.fillStyle = 'rgba(110,245,255,0.22)';
        ctx.fillRect(0, hash(glitchSeed * 2.7) * h, w, Math.max(2, h * 0.018));
      }
      ctx.restore();
    },
  },
  {
    id: 'glass', previewOnly: true, name: 'Glass', cat: 'stylize',
    desc: 'Refractive glass-brick distortion with glossy glare.',
    params: [P('refraction', 'Refraction', 0, 100, 48, 1, '%'), P('glare', 'Glare', 0, 100, 52, 1, '%')],
    post: (data, p, t, w, h) => {
      const amt = (n(p, 'refraction', 48) / 100) * w * 0.035;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const bx = Math.floor((nx + 2) * 3.5);
        const by = Math.floor((ny + 2) * 3.5);
        const sx = (hash(bx * 3.1 + by * 7.7) - 0.5) * 2 * amt;
        const sy = (hash(bx * 5.3 + by * 2.9 + 4) - 0.5) * 2 * amt;
        out[0] = x + sx + Math.sin(ny * 14 + t * 0.6) * amt * 0.25;
        out[1] = y + sy;
      });
    },
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'glare', 52) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, `rgba(255,255,255,${(0.3 * a).toFixed(3)})`);
      g.addColorStop(0.16, 'rgba(255,255,255,0.02)');
      g.addColorStop(0.48, 'rgba(255,255,255,0)');
      g.addColorStop(0.58, `rgba(210,235,255,${(0.22 * a).toFixed(3)})`);
      g.addColorStop(0.66, 'rgba(255,255,255,0)');
      g.addColorStop(1, `rgba(190,225,255,${(0.14 * a).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = `rgba(235,248,255,${(0.16 * a).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, w / 640);
      for (let i = 1; i < 7; i++) {
        ctx.beginPath();
        ctx.moveTo((i / 7) * w, 0);
        ctx.lineTo((i / 7) * w, h);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, (i / 7) * h);
        ctx.lineTo(w, (i / 7) * h);
        ctx.stroke();
      }
      ctx.restore();
    },
  },
  {
    id: 'silhouette', previewOnly: true, name: 'Silhouette', cat: 'stylize',
    desc: 'Crushes subjects into black cutouts against a sunset gradient.',
    params: [P('threshold', 'Threshold', 10, 90, 42, 1, '%'), P('softness', 'Edge Softness', 0, 100, 25, 1, '%')],
    post: (data, p, t, w, h) => {
      const th = (n(p, 'threshold', 42) / 100) * 255;
      const soft = Math.max(1, (n(p, 'softness', 25) / 100) * 90);
      const src = copyOf(data);
      for (let y = 0, i = 0; y < h; y++) {
        const k = y / h;
        const bgR = lerp(30, 255, Math.pow(k, 1.3));
        const bgG = lerp(20, 125, Math.pow(k, 1.1));
        const bgB = lerp(80, 70, k);
        for (let x = 0; x < w; x++, i += 4) {
          if (src[i + 3] < 10) continue;
          const l = 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
          const fg = clamp((l - th) / soft + 0.5, 0, 1);
          data[i] = lerp(bgR, 7, fg);
          data[i + 1] = lerp(bgG, 9, fg);
          data[i + 2] = lerp(bgB, 16, fg);
        }
      }
    },
  },
  {
    id: 'neon-poster', previewOnly: true, name: 'Neon Poster', cat: 'stylize',
    desc: 'Flat neon color bands outlined with electric light.',
    params: [P('levels', 'Levels', 2, 7, 4, 1, ''), P('edges', 'Neon Outline', 0, 100, 68, 1, '%')],
    filter: (p) => `saturate(${(1.4 + n(p, 'edges', 68) / 100 * 0.5).toFixed(3)}) contrast(1.1)`,
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const gray = grayscaleArray(src, w, h);
      const edges = edgeMap(gray, w, h);
      const lv = Math.max(2, Math.round(n(p, 'levels', 4)));
      const q = 255 / (lv - 1);
      const eAmt = clamp(n(p, 'edges', 68) / 55, 0, 1.5);
      for (let j = 0, i = 0; j < edges.length; j++, i += 4) {
        const e = clamp((edges[j] / 140) * eAmt, 0, 1);
        const cyan = (j % 29) < 16;
        for (let c = 0; c < 3; c++) {
          const flat = Math.round(src[i + c] / q) * q;
          const neon = cyan ? (c === 0 ? 30 : 245) : (c === 2 ? 255 : 50);
          data[i + c] = clamp(lerp(flat, neon, e), 0, 255);
        }
      }
    },
  },
];

function colWash(ctx, w, h, alpha) {
  if (alpha <= 0.005) return;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `rgba(255,245,230,${alpha.toFixed(3)})`);
  g.addColorStop(0.5, 'rgba(210,235,250,0.02)');
  g.addColorStop(1, `rgba(200,220,255,${(alpha * 0.8).toFixed(3)})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
