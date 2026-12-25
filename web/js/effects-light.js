import { P, n, clamp, copyOf, glowOverlay, getTmp, hash } from './fx-core.js';

const blurCss = (px, w) => `blur(${Math.max(0, px * (w / 640) * 0.22).toFixed(2)}px)`;

function sharpPass(data, w, h, amount) {
  const src = copyOf(data);
  const k = clamp(amount / 100, 0, 2.2) * 1.15;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = src[i + c];
        const avg = (src[i - 4 + c] + src[i + 4 + c] + src[i - w * 4 + c] + src[i + w * 4 + c]) * 0.25;
        data[i + c] = clamp(center + (center - avg) * k, 0, 255);
      }
    }
  }
}

function directionalBlur(data, w, h, angleDeg, distance) {
  const d = distance * (w / 640) * 0.12;
  if (d < 0.35) return;
  const src = copyOf(data);
  const a = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const steps = 7;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, al = 0;
      for (let s = 0; s < steps; s++) {
        const off = (s / (steps - 1) - 0.5) * 2 * d;
        const sx = clamp(Math.round(x + dx * off), 0, w - 1);
        const sy = clamp(Math.round(y + dy * off), 0, h - 1);
        const j = (sy * w + sx) * 4;
        r += src[j]; g += src[j + 1]; b += src[j + 2]; al += src[j + 3];
      }
      const i = (y * w + x) * 4;
      data[i] = r / steps;
      data[i + 1] = g / steps;
      data[i + 2] = b / steps;
      data[i + 3] = al / steps;
    }
  }
}

function radialBlurPass(data, w, h, amount) {
  const k = clamp(amount / 100, 0, 1.5) * 0.16;
  if (k < 0.002) return;
  const src = copyOf(data);
  const cx = w / 2;
  const cy = h / 2;
  const steps = 8;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, al = 0;
      for (let s = 0; s < steps; s++) {
        const scale = 1 - k * (s / (steps - 1));
        const sx = clamp(Math.round(cx + (x - cx) * scale), 0, w - 1);
        const sy = clamp(Math.round(cy + (y - cy) * scale), 0, h - 1);
        const j = (sy * w + sx) * 4;
        r += src[j]; g += src[j + 1]; b += src[j + 2]; al += src[j + 3];
      }
      const i = (y * w + x) * 4;
      data[i] = r / steps;
      data[i + 1] = g / steps;
      data[i + 2] = b / steps;
      data[i + 3] = al / steps;
    }
  }
}

function pixelate(data, w, h, size) {
  const block = Math.max(2, Math.round((size * w) / 640 * 1.7));
  if (block <= 1) return;
  for (let by = 0; by < h; by += block) {
    for (let bx = 0; bx < w; bx += block) {
      const si = (by * w + bx) * 4;
      const r = data[si], g = data[si + 1], b = data[si + 2], a = data[si + 3];
      const yEnd = Math.min(h, by + block);
      const xEnd = Math.min(w, bx + block);
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const i = (y * w + x) * 4;
          data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
        }
      }
    }
  }
}

const glow = (amount, radius, opts) => (ctx, w, h, p) => glowOverlay(ctx, w, h, amount(p), radius(p), opts);

export const LIGHT_EFFECTS = [
  {
    id: 'glow', name: 'Glow', cat: 'light',
    desc: 'Soft light bleeding from the brightest parts of the frame.',
    params: [P('intensity', 'Intensity', 0, 100, 58, 1, '%'), P('radius', 'Radius', 0, 100, 46, 1, '')],
    filter: (p) => `brightness(${(1 + n(p, 'intensity', 58) / 100 * 0.05).toFixed(3)}) saturate(1.06)`,
    overlay: glow((p) => n(p, 'intensity', 58), (p) => n(p, 'radius', 46), { brightness: 1.32, saturate: 1.2 }),
  },
  {
    id: 'soft-glow', previewOnly: true, name: 'Soft Glow', cat: 'light',
    desc: 'Gentle diffused highlight bloom for portraits.',
    params: [P('intensity', 'Intensity', 0, 100, 42, 1, '%'), P('radius', 'Radius', 0, 100, 62, 1, '')],
    overlay: glow((p) => n(p, 'intensity', 42), (p) => n(p, 'radius', 62), { blend: 'screen', brightness: 1.18, saturate: 0.95 }),
  },
  {
    id: 'bloom', name: 'Bloom', cat: 'light',
    desc: 'Dreamy, wide light diffusion.',
    params: [P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('radius', 'Radius', 0, 100, 78, 1, '')],
    filter: (p) => `brightness(${(1 + n(p, 'intensity', 62) / 100 * 0.06).toFixed(3)}) contrast(0.96)`,
    overlay: glow((p) => n(p, 'intensity', 62), (p) => n(p, 'radius', 78), { brightness: 1.38, saturate: 1.15 }),
  },
  {
    id: 'halation', previewOnly: true, name: 'Halation', cat: 'light',
    desc: 'Warm red-orange film halation around highlights.',
    params: [P('intensity', 'Intensity', 0, 100, 55, 1, '%'), P('radius', 'Radius', 0, 100, 48, 1, '')],
    overlay: glow((p) => n(p, 'intensity', 55), (p) => n(p, 'radius', 48), { tint: '#ff5a2a', brightness: 1.35, saturate: 1.4 }),
  },
  {
    id: 'neon-glow', name: 'Neon Glow', cat: 'light',
    desc: 'Electric cyan-magenta aura around highlights.',
    params: [P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('radius', 'Radius', 0, 100, 40, 1, '')],
    filter: (p) => `saturate(${(1 + n(p, 'intensity', 62) / 100 * 0.5).toFixed(3)}) contrast(1.08)`,
    overlay: (ctx, w, h, p) => {
      glowOverlay(ctx, w, h, n(p, 'intensity', 62), n(p, 'radius', 40), { blend: 'screen', brightness: 1.4, saturate: 2.2 });
      glowOverlay(ctx, w, h, n(p, 'intensity', 62) * 0.55, n(p, 'radius', 40) * 1.6, { tint: '#22e6ff', brightness: 1.25, saturate: 1.6 });
    },
  },
  {
    id: 'dream-bloom', previewOnly: true, name: 'Dream Bloom', cat: 'light',
    desc: 'Milky, soft-focus highlights with lifted blacks.',
    params: [P('intensity', 'Intensity', 0, 100, 58, 1, '%'), P('radius', 'Radius', 0, 100, 70, 1, '')],
    filter: (p) => `brightness(${(1 + n(p, 'intensity', 58) / 100 * 0.12).toFixed(3)}) contrast(${(1 - n(p, 'intensity', 58) / 100 * 0.12).toFixed(3)}) saturate(0.94)`,
    overlay: glow((p) => n(p, 'intensity', 58), (p) => n(p, 'radius', 70), { brightness: 1.3, saturate: 0.95 }),
  },
  {
    id: 'light-leak', previewOnly: true, name: 'Light Leak', cat: 'light',
    desc: 'Animated analog light leaks drifting across the frame.',
    params: [P('intensity', 'Intensity', 0, 100, 68, 1, '%'), P('hue', 'Hue', 0, 360, 18, 1, '°'), P('speed', 'Speed', 0, 100, 35, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'intensity', 68) / 100;
      const hue = n(p, 'hue', 18);
      const sp = n(p, 'speed', 35) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const x1 = w * (0.86 + Math.sin(t * 0.6 * sp + 0.5) * 0.1);
      const y1 = h * (0.12 + Math.cos(t * 0.45 * sp) * 0.06);
      let g = ctx.createRadialGradient(x1, y1, 0, x1, y1, w * 0.72);
      g.addColorStop(0, `hsla(${hue}, 100%, 62%, ${(0.92 * a).toFixed(3)})`);
      g.addColorStop(0.35, `hsla(${hue + 12}, 100%, 56%, ${(0.44 * a).toFixed(3)})`);
      g.addColorStop(1, `hsla(${hue + 30}, 100%, 50%, 0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      const x2 = w * (0.05 + Math.cos(t * 0.5 * sp) * 0.05);
      const y2 = h * 0.95;
      g = ctx.createRadialGradient(x2, y2, 0, x2, y2, w * 0.6);
      g.addColorStop(0, `hsla(${hue + 310}, 100%, 62%, ${(0.55 * a).toFixed(3)})`);
      g.addColorStop(1, `hsla(${hue + 330}, 100%, 50%, 0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'sun-flare', previewOnly: true, name: 'Sun Flare', cat: 'light',
    desc: 'Radial sunburst flare with an anamorphic streak.',
    params: [P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('x', 'Position X', 0, 100, 74, 1, '%'), P('y', 'Position Y', 0, 100, 22, 1, '%'), P('rays', 'Rays', 0, 100, 55, 1, '')],
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'intensity', 62) / 100;
      const cx = (n(p, 'x', 74) / 100) * w;
      const cy = (n(p, 'y', 22) / 100) * h;
      const rays = n(p, 'rays', 55) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const r = Math.max(w, h) * 0.7;
      let g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(255,245,215,${(0.95 * a).toFixed(3)})`);
      g.addColorStop(0.08, `rgba(255,210,130,${(0.6 * a).toFixed(3)})`);
      g.addColorStop(0.35, `rgba(255,150,70,${(0.18 * a).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,120,50,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * Math.PI * 2 + 0.2;
        const len = r * (0.5 + hash(i * 3.7) * 0.5);
        const spread = 0.025 + hash(i * 1.9) * 0.035;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(ang - spread) * len, cy + Math.sin(ang - spread) * len);
        ctx.lineTo(cx + Math.cos(ang + spread) * len, cy + Math.sin(ang + spread) * len);
        ctx.closePath();
        const lg = ctx.createRadialGradient(cx, cy, 0, cx, cy, len);
        lg.addColorStop(0, `rgba(255,225,170,${(0.36 * a * rays).toFixed(3)})`);
        lg.addColorStop(1, 'rgba(255,180,90,0)');
        ctx.fillStyle = lg;
        ctx.fill();
      }
      g = ctx.createLinearGradient(0, cy, w, cy);
      g.addColorStop(0, 'rgba(255,200,140,0)');
      g.addColorStop(0.5, `rgba(255,225,190,${(0.5 * a).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,200,140,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, cy - 1.5 - h * 0.004, w, 3 + h * 0.008);
      ctx.restore();
    },
  },
  {
    id: 'prism-leak', previewOnly: true, name: 'Prism Leak', cat: 'light',
    desc: 'Rainbow prism refraction bands sweeping over the image.',
    params: [P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('angle', 'Angle', -180, 180, 32, 1, '°'), P('speed', 'Speed', 0, 100, 30, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'intensity', 62) / 100;
      const ang = (n(p, 'angle', 32) * Math.PI) / 180;
      const sp = n(p, 'speed', 30) / 100;
      const cols = ['255,60,80', '255,170,40', '250,240,80', '60,230,140', '40,170,255', '140,90,255'];
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.translate(w / 2, h / 2);
      ctx.rotate(ang);
      const span = Math.hypot(w, h);
      cols.forEach((c, i) => {
        const off = ((i / cols.length - 0.5) * 0.8 + Math.sin(t * 0.35 * sp + i) * 0.06) * span;
        const bw = span * 0.09;
        const g = ctx.createLinearGradient(off - bw, 0, off + bw, 0);
        g.addColorStop(0, `rgba(${c},0)`);
        g.addColorStop(0.5, `rgba(${c},${(0.46 * a).toFixed(3)})`);
        g.addColorStop(1, `rgba(${c},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(off - bw, -span, bw * 2, span * 2);
      });
      ctx.restore();
    },
  },
  {
    id: 'light-sweep', previewOnly: true, name: 'Light Sweep', cat: 'light',
    desc: 'A glossy diagonal light beam travels across the frame.',
    params: [P('intensity', 'Intensity', 0, 100, 62, 1, '%'), P('width', 'Width', 5, 100, 28, 1, '%'), P('speed', 'Speed', 0, 100, 45, 1, ''), P('angle', 'Angle', -60, 60, 24, 1, '°')],
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'intensity', 62) / 100;
      const bw = (n(p, 'width', 28) / 100) * w * 0.5;
      const sp = n(p, 'speed', 45) / 100;
      const phase = ((t * sp * 0.55) % 1.6) - 0.3;
      const cx = phase * (w + bw * 2) - bw;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.translate(cx, h / 2);
      ctx.rotate((n(p, 'angle', 24) * Math.PI) / 180);
      const g = ctx.createLinearGradient(-bw, 0, bw, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.42, `rgba(255,255,255,${(0.12 * a).toFixed(3)})`);
      g.addColorStop(0.5, `rgba(255,255,255,${(0.72 * a).toFixed(3)})`);
      g.addColorStop(0.58, `rgba(255,255,255,${(0.12 * a).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-bw, -w - h, bw * 2, (w + h) * 3);
      ctx.restore();
    },
  },
  {
    id: 'light-rays', previewOnly: true, name: 'Light Rays', cat: 'light',
    desc: 'Volumetric rays fanning out from a light source.',
    params: [P('intensity', 'Intensity', 0, 100, 58, 1, '%'), P('x', 'Source X', 0, 100, 18, 1, '%'), P('y', 'Source Y', 0, 100, 8, 1, '%'), P('count', 'Spread', 4, 24, 11, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'intensity', 58) / 100;
      const cx = (n(p, 'x', 18) / 100) * w;
      const cy = (n(p, 'y', 8) / 100) * h;
      const count = Math.round(n(p, 'count', 11));
      const len = Math.hypot(w, h) * 1.15;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const base = 0.15 + (i / count) * 1.05;
        const flick = Math.sin(t * 0.8 + i * 1.7) * 0.025;
        const spread = 0.028 + hash(i * 2.3) * 0.035;
        const ang = base + flick;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(ang - spread) * len, cy + Math.sin(ang - spread) * len);
        ctx.lineTo(cx + Math.cos(ang + spread) * len, cy + Math.sin(ang + spread) * len);
        ctx.closePath();
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, len);
        g.addColorStop(0, `rgba(255,244,212,${(0.55 * a).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(255,220,160,${(0.2 * a).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,200,120,0)');
        ctx.fillStyle = g;
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 'overexpose', previewOnly: true, name: 'Overexpose', cat: 'light',
    desc: 'Blown-out highlights with an airy white haze.',
    params: [P('amount', 'Amount', 0, 100, 42, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 42) / 100; return `brightness(${(1 + a * 0.55).toFixed(3)}) contrast(${(1 - a * 0.28).toFixed(3)}) saturate(${(1 - a * 0.18).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'amount', 42) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgba(255,246,230,${(0.14 * a).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'bokeh', previewOnly: true, name: 'Bokeh', cat: 'light',
    desc: 'Floating translucent bokeh orbs drifting through the frame.',
    params: [P('count', 'Count', 6, 40, 18, 1, ''), P('size', 'Size', 10, 100, 44, 1, '%'), P('hue', 'Hue', 0, 360, 42, 1, '°'), P('speed', 'Speed', 0, 100, 35, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 18));
      const size = n(p, 'size', 44) / 100;
      const hue = n(p, 'hue', 42);
      const sp = n(p, 'speed', 35) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const r = (0.025 + hash(i * 5.1) * 0.075) * size * h;
        const x = ((hash(i * 2.7) + t * sp * 0.02 * (0.4 + hash(i)) + 0.02 * Math.sin(t + i)) % 1) * w;
        const y = ((hash(i * 4.3) - t * sp * 0.035 * (0.3 + hash(i * 9.1)) + 2) % 1) * h;
        const alpha = 0.1 + hash(i * 8.8) * 0.25;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `hsla(${hue + hash(i * 3.3) * 60 - 20}, 95%, 72%, ${alpha})`);
        g.addColorStop(0.72, `hsla(${hue + hash(i * 3.3) * 60 - 20}, 95%, 66%, ${alpha * 0.72})`);
        g.addColorStop(0.9, `hsla(${hue + hash(i * 3.3) * 60 - 20}, 95%, 64%, ${alpha * 0.32})`);
        g.addColorStop(1, 'hsla(0, 0%, 100%, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
  },
];

export const BLUR_EFFECTS = [
  {
    id: 'gaussian-blur', name: 'Gaussian Blur', cat: 'blur',
    desc: 'Smooth, even blur for focus pulls and soft backgrounds.',
    params: [P('blur', 'Blur', 0, 100, 28, 1, '')],
    filter: (p, t, { w = 640 } = {}) => blurCss(n(p, 'blur', 28), w),
  },
  {
    id: 'lens-blur', name: 'Lens Blur', cat: 'blur',
    desc: 'Creamy defocus with bright, glowy highlights.',
    params: [P('blur', 'Blur', 0, 100, 40, 1, ''), P('highlight', 'Highlights', 0, 100, 55, 1, '%')],
    filter: (p, t, { w = 640 } = {}) => `brightness(${(1 + n(p, 'highlight', 55) / 100 * 0.12).toFixed(3)}) contrast(1.06) ${blurCss(n(p, 'blur', 40), w)}`,
    overlay: (ctx, w, h, p) => glowOverlay(ctx, w, h, n(p, 'highlight', 55) * 0.6, n(p, 'blur', 40) * 0.8, { brightness: 1.28, saturate: 1.15 }),
  },
  {
    id: 'soft-focus', name: 'Soft Focus', cat: 'blur',
    desc: 'Romantic diffusion that keeps edges gently readable.',
    params: [P('amount', 'Amount', 0, 100, 42, 1, '%'), P('glow', 'Glow', 0, 100, 35, 1, '%')],
    filter: (p, t, { w = 640 } = {}) => `brightness(${(1 + n(p, 'amount', 42) / 100 * 0.07).toFixed(3)}) contrast(${(1 - n(p, 'amount', 42) / 100 * 0.08).toFixed(3)}) ${blurCss(n(p, 'amount', 42) * 0.5, w)}`,
    overlay: (ctx, w, h, p) => glowOverlay(ctx, w, h, n(p, 'glow', 35), 55, { brightness: 1.2, saturate: 1.05 }),
  },
  {
    id: 'motion-blur', previewOnly: true, name: 'Motion Blur', cat: 'blur',
    desc: 'Directional smear that conveys speed and movement.',
    params: [P('distance', 'Distance', 0, 100, 45, 1, ''), P('angle', 'Angle', 0, 360, 0, 1, '°')],
    post: (data, p, t, w, h) => directionalBlur(data, w, h, n(p, 'angle', 0), n(p, 'distance', 45)),
  },
  {
    id: 'radial-blur', previewOnly: true, name: 'Radial Blur', cat: 'blur',
    desc: 'Radial smear radiating outward from the center.',
    params: [P('amount', 'Amount', 0, 100, 45, 1, '%')],
    post: (data, p, t, w, h) => radialBlurPass(data, w, h, n(p, 'amount', 45)),
  },
  {
    id: 'zoom-blur', previewOnly: true, name: 'Zoom Blur', cat: 'blur',
    desc: 'Explosive zoom smear for impact moments.',
    params: [P('amount', 'Amount', 0, 100, 58, 1, '%'), P('brightness', 'Brightness', 0, 100, 45, 1, '%')],
    filter: (p) => `brightness(${(1 + n(p, 'brightness', 45) / 100 * 0.1).toFixed(3)})`,
    post: (data, p, t, w, h) => radialBlurPass(data, w, h, n(p, 'amount', 58) * 1.6),
  },
  {
    id: 'tilt-shift', previewOnly: true, name: 'Tilt Shift', cat: 'blur',
    desc: 'Miniature-effect blur across the top and bottom bands.',
    params: [P('blur', 'Blur', 0, 100, 45, 1, ''), P('focus', 'Focus Band', 10, 80, 36, 1, '%')],
    overlay: (ctx, w, h, p) => {
      const b = n(p, 'blur', 45) * (w / 640) * 0.28;
      const focus = n(p, 'focus', 36) / 100;
      const band = Math.round(h * (1 - focus) * 0.5);
      if (band < 2) return;
      const tmp = getTmp(w, h, 1);
      tmp.getContext('2d').drawImage(ctx.canvas, 0, 0, w, h);
      ctx.save();
      ctx.filter = `blur(${b.toFixed(2)}px)`;
      ctx.drawImage(tmp, 0, 0, w, band, 0, 0, w, band);
      ctx.drawImage(tmp, 0, h - band, w, band, 0, h - band, w, band);
      ctx.restore();
    },
  },
  {
    id: 'sharpen', name: 'Sharpen', cat: 'blur',
    desc: 'Crisp local contrast for detailed footage.',
    params: [P('amount', 'Amount', 0, 100, 55, 1, '%')],
    post: (data, p, t, w, h) => sharpPass(data, w, h, n(p, 'amount', 55)),
  },
  {
    id: 'unsharp-mask', name: 'Unsharp Mask', cat: 'blur',
    desc: 'Strong edge enhancement with a contrast kick.',
    params: [P('amount', 'Amount', 0, 100, 65, 1, '%'), P('contrast', 'Contrast', 0, 100, 20, 1, '%')],
    filter: (p) => `contrast(${(1 + n(p, 'contrast', 20) / 100 * 0.35).toFixed(3)})`,
    post: (data, p, t, w, h) => sharpPass(data, w, h, n(p, 'amount', 65) * 1.15),
  },
  {
    id: 'clarity', name: 'Clarity', cat: 'blur',
    desc: 'Midtone punch and micro-contrast for landscapes.',
    params: [P('amount', 'Amount', 0, 100, 55, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 55) / 100; return `contrast(${(1 + a * 0.18).toFixed(3)}) saturate(${(1 + a * 0.12).toFixed(3)})`; },
    post: (data, p, t, w, h) => sharpPass(data, w, h, n(p, 'amount', 55) * 0.7),
  },
  {
    id: 'frosted-glass', name: 'Frosted Glass', cat: 'blur',
    desc: 'Frosted diffusion with a soft milky veil.',
    params: [P('blur', 'Frost', 0, 100, 42, 1, ''), P('brightness', 'Brightness', 0, 100, 40, 1, '%')],
    filter: (p, t, { w = 640 } = {}) => `brightness(${(1 + n(p, 'brightness', 40) / 100 * 0.14).toFixed(3)}) saturate(0.9) ${blurCss(n(p, 'blur', 42), w)}`,
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'brightness', 40) / 100;
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, `rgba(255,255,255,${(0.16 * a).toFixed(3)})`);
      g.addColorStop(0.5, 'rgba(200,230,255,0.02)');
      g.addColorStop(1, `rgba(180,210,255,${(0.12 * a).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  },
  {
    id: 'mosaic', name: 'Mosaic', cat: 'blur',
    desc: 'Turns the image into bold square tiles.',
    params: [P('size', 'Tile Size', 2, 64, 14, 1, '')],
    post: (data, p, t, w, h) => pixelate(data, w, h, n(p, 'size', 14) * 1.1),
  },
  {
    id: 'pixelate', name: 'Pixelate', cat: 'blur',
    desc: 'Retro 8-bit pixel blocks.',
    params: [P('size', 'Pixel Size', 2, 80, 24, 1, '')],
    post: (data, p, t, w, h) => pixelate(data, w, h, n(p, 'size', 24)),
  },
];
