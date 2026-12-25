import { P, n, clamp, hash, heartPath, drawStar, rgbShift } from './fx-core.js';

function softOrb(ctx, x, y, r, color, stop = 0.55, mode = 'screen') {
  ctx.save();
  ctx.globalCompositeOperation = mode;
  const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(0.5, r));
  g.addColorStop(0, color);
  g.addColorStop(stop, color.replace(/[\d.]+\)$/, '0.14)'));
  g.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.5, r), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function overlayVignette(ctx, w, h, p) {
  const amt = clamp(n(p, 'amount', 58) / 100, 0, 1);
  const soft = clamp(n(p, 'softness', 55) / 100, 0, 1);
  const inner = Math.max(0.12, 1 - amt * 0.72);
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3 * inner, w / 2, h / 2, Math.hypot(w, h) * (0.48 + soft * 0.14));
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(Math.min(0.85, Math.max(0.2, inner)), 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${(0.9 * amt).toFixed(3)})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

export const OVERLAY_EFFECTS = [
  {
    id: 'confetti', previewOnly: true, name: 'Confetti', cat: 'overlays',
    desc: 'Colorful paper confetti raining and tumbling through the frame.',
    params: [P('count', 'Count', 10, 160, 72, 1, ''), P('size', 'Size', 4, 28, 12, 1, ''), P('speed', 'Speed', 0, 100, 45, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 72));
      const size = Math.max(2, n(p, 'size', 12) * (w / 640));
      const sp = n(p, 'speed', 45) / 100;
      ctx.save();
      for (let i = 0; i < count; i++) {
        const fall = (hash(i * 3.3) + t * sp * 0.11 * (0.45 + hash(i * 2.2) * 0.8)) % 1;
        const x = hash(i * 7.1) * w + Math.sin(t * 1.8 + i * 1.7) * w * 0.045;
        const y = -size + fall * (h + size * 2);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(t * (1.2 + hash(i * 4.9) * 2.8) + i);
        ctx.scale(1, 0.45 + 0.55 * Math.abs(Math.sin(t * 2.2 + i)));
        ctx.fillStyle = `hsl(${Math.floor(hash(i * 5.5) * 360)},86%,${58 + Math.floor(hash(i * 2.1) * 14)}%)`;
        ctx.globalAlpha = 0.95;
        ctx.fillRect(-size / 2, -size / 4, size, size / 2);
        ctx.restore();
      }
      ctx.restore();
    },
  },
  {
    id: 'sparkles', previewOnly: true, name: 'Sparkles', cat: 'overlays',
    desc: 'Twinkling four-point stars that glint in and out.',
    params: [P('count', 'Count', 6, 100, 46, 1, ''), P('size', 'Size', 4, 40, 14, 1, ''), P('speed', 'Twinkle Speed', 0, 100, 45, 1, ''), P('spread', 'Coverage', 10, 100, 85, 1, '%')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 46));
      const base = Math.max(2, n(p, 'size', 14) * (w / 640));
      const sp = n(p, 'speed', 45) / 100;
      const spread = n(p, 'spread', 85) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const x = hash(i * 3.1) * w * spread + (1 - spread) * w * 0.5 + Math.sin(t * 0.5 + i) * w * 0.015;
        const y = hash(i * 7.3) * h * spread + (1 - spread) * h * 0.5 + Math.cos(t * 0.4 + i * 2) * h * 0.02;
        const tw = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(t * (2.5 + sp * 5) + i * 2.3), 2);
        const s = base * (0.35 + hash(i * 2.7) * 0.9) * tw;
        ctx.fillStyle = hash(i * 4.4) > 0.35 ? `rgba(255,250,220,${(0.9 * tw).toFixed(3)})` : `rgba(180,235,255,${(0.9 * tw).toFixed(3)})`;
        drawStar(ctx, x, y, s, 4, 0.2);
        ctx.fillStyle = `rgba(255,255,255,${(0.3 * tw).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, s * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 'hearts', previewOnly: true, name: 'Floating Hearts', cat: 'overlays',
    desc: 'Glossy hearts drifting gently upward.',
    params: [P('count', 'Count', 4, 60, 24, 1, ''), P('size', 'Size', 6, 44, 16, 1, ''), P('speed', 'Speed', 0, 100, 35, 1, ''), P('hue', 'Hue', 300, 360, 342, 1, '°')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 24));
      const base = Math.max(3, n(p, 'size', 16) * (w / 640));
      const sp = n(p, 'speed', 35) / 100;
      const hue = n(p, 'hue', 342);
      ctx.save();
      for (let i = 0; i < count; i++) {
        const rise = (hash(i * 2.3) + t * sp * 0.075 * (0.55 + hash(i * 4.1) * 0.7)) % 1;
        const x = hash(i * 7.1) * w + Math.sin(t * 1.3 + i * 2.2) * w * 0.03;
        const y = h + base * 2 - rise * (h + base * 4);
        const s = base * (0.5 + hash(i * 3.9) * 0.85);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.sin(t * 1.2 + i) * 0.24);
        ctx.globalAlpha = 0.32 + hash(i * 6.3) * 0.55;
        ctx.fillStyle = `hsl(${hue + (hash(i * 5.7) - 0.5) * 26}, 88%, 66%)`;
        heartPath(ctx, 0, 0, s);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.beginPath();
        ctx.ellipse(-s * 0.25, -s * 0.42, s * 0.1, s * 0.16, -0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    },
  },
  {
    id: 'snow', previewOnly: true, name: 'Snowfall', cat: 'overlays',
    desc: 'Soft snowflakes falling with a gentle sideways drift.',
    params: [P('count', 'Count', 20, 180, 86, 1, ''), P('size', 'Size', 2, 24, 8, 1, ''), P('speed', 'Speed', 0, 100, 35, 1, ''), P('wind', 'Wind', -100, 100, 10, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 86));
      const base = Math.max(1.4, n(p, 'size', 8) * (w / 640));
      const sp = n(p, 'speed', 35) / 100;
      const wind = n(p, 'wind', 10) / 100;
      ctx.save();
      for (let i = 0; i < count; i++) {
        const depth = 0.45 + hash(i * 6.6) * 0.8;
        const fall = (hash(i * 2.7) + t * sp * 0.085 * depth) % 1;
        let x = (hash(i * 5.3) + wind * t * 0.08 * depth + Math.sin(t * 1.2 + i) * 0.018 + 1) % 1 * w;
        const y = fall * (h + 20) - 10;
        const r = base * depth * 0.55;
        ctx.fillStyle = `rgba(255,255,255,${(0.45 + hash(i * 3.1) * 0.5).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 'rain', previewOnly: true, name: 'Rain', cat: 'overlays',
    desc: 'Slanted rain streaks pouring across the picture.',
    params: [P('count', 'Count', 20, 200, 95, 1, ''), P('angle', 'Wind Angle', -35, 35, 12, 1, '°'), P('speed', 'Speed', 0, 100, 55, 1, ''), P('opacity', 'Opacity', 10, 100, 55, 1, '%')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 95));
      const ang = (n(p, 'angle', 12) * Math.PI) / 180;
      const sp = n(p, 'speed', 55) / 100;
      const alpha = n(p, 'opacity', 55) / 100;
      const len = h * 0.07;
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const depth = 0.5 + hash(i * 3.7) * 0.7;
        const fall = (hash(i * 2.1) + t * sp * (0.9 + depth * 0.8)) % 1;
        const x = ((hash(i * 5.3) + fall * Math.sin(ang)) % 1) * (w + 80) - 40;
        const y = fall * (h + 80) - 40;
        ctx.strokeStyle = `rgba(205,230,255,${(alpha * (0.22 + depth * 0.35)).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.7, depth * (w / 640));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.sin(ang) * len * depth, y + Math.cos(ang) * len * depth);
        ctx.stroke();
      }
      ctx.restore();
    },
  },
  {
    id: 'bubbles', previewOnly: true, name: 'Bubbles', cat: 'overlays',
    desc: 'Translucent soap bubbles floating upward with rim highlights.',
    params: [P('count', 'Count', 4, 60, 22, 1, ''), P('size', 'Size', 6, 50, 20, 1, ''), P('speed', 'Speed', 0, 100, 30, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 22));
      const base = Math.max(4, n(p, 'size', 20) * (w / 640));
      const sp = n(p, 'speed', 30) / 100;
      ctx.save();
      for (let i = 0; i < count; i++) {
        const rise = (hash(i * 2.9) + t * sp * 0.055 * (0.5 + hash(i * 4.3) * 0.7)) % 1;
        const x = hash(i * 7.7) * w + Math.sin(t * 0.9 + i * 1.4) * w * 0.04;
        const y = h + base - rise * (h + base * 2);
        const r = base * (0.35 + hash(i * 3.1) * 0.8);
        const hue = 185 + hash(i * 8.1) * 70;
        const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.08, x, y, r);
        g.addColorStop(0, `hsla(${hue}, 90%, 92%, 0.34)`);
        g.addColorStop(0.62, `hsla(${hue}, 85%, 78%, 0.06)`);
        g.addColorStop(0.86, `hsla(${hue + 40}, 95%, 80%, 0.38)`);
        g.addColorStop(1, `hsla(${hue}, 80%, 85%, 0.04)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `hsla(${hue}, 90%, 90%, 0.5)`;
        ctx.lineWidth = Math.max(0.8, w / 800);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.beginPath();
        ctx.ellipse(x - r * 0.36, y - r * 0.4, r * 0.14, r * 0.08, -0.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 'fireflies', previewOnly: true, name: 'Fireflies', cat: 'overlays',
    desc: 'Warm pulsing fireflies wandering through the dark.',
    params: [P('count', 'Count', 6, 80, 28, 1, ''), P('size', 'Size', 4, 40, 12, 1, ''), P('speed', 'Speed', 0, 100, 35, 1, ''), P('hue', 'Hue', 30, 180, 72, 1, '°')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 28));
      const base = Math.max(2, n(p, 'size', 12) * (w / 640));
      const sp = n(p, 'speed', 35) / 100;
      const hue = n(p, 'hue', 72);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const x = (0.08 + hash(i * 3.7) * 0.84) * w + Math.sin(t * (0.4 + hash(i) * 0.5) * (0.4 + sp) + i * 2.1) * w * 0.06;
        const y = (0.1 + hash(i * 7.9) * 0.8) * h + Math.cos(t * (0.35 + hash(i * 2.2) * 0.4) * (0.4 + sp) + i * 1.3) * h * 0.07;
        const pulse = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(t * (2 + sp * 3) + i * 3.3), 2);
        const r = base * (0.4 + hash(i * 5.3) * 0.7) * (0.7 + pulse * 0.4);
        const col = `hsla(${hue + hash(i * 9.1) * 28 - 14}, 100%, 62%, ${(0.6 * pulse).toFixed(3)})`;
        softOrb(ctx, x, y, r * 2.6, col, 0.35);
        ctx.fillStyle = `rgba(255,252,210,${(0.9 * pulse).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.8, r * 0.24), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 'stars', previewOnly: true, name: 'Starfield', cat: 'overlays',
    desc: 'Deep-space stars twinkling and slowly drifting.',
    params: [P('count', 'Count', 20, 180, 84, 1, ''), P('size', 'Size', 2, 20, 6, 1, ''), P('speed', 'Speed', 0, 100, 25, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 84));
      const base = Math.max(1, n(p, 'size', 6) * (w / 640));
      const sp = n(p, 'speed', 25) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const x = ((hash(i * 3.3) + t * sp * 0.008 * (0.3 + hash(i)) + 1) % 1) * w;
        const y = hash(i * 7.1) * h + Math.sin(t * 0.3 + i) * 2;
        const tw = 0.45 + 0.55 * Math.sin(t * (1.5 + hash(i * 2.2) * 3) + i * 2.2) ** 2;
        const r = base * (0.25 + hash(i * 5.7) * 0.85) * (0.7 + tw * 0.5);
        const hue = 205 + hash(i * 4.1) * 45;
        ctx.fillStyle = `hsla(${hue}, 90%, 86%, ${(0.35 + tw * 0.6).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        if (hash(i * 9.3) > 0.86) {
          ctx.fillStyle = `rgba(255,255,255,${(0.28 * tw).toFixed(3)})`;
          drawStar(ctx, x, y, r * 3.2, 4, 0.14);
        }
      }
      ctx.restore();
    },
  },
  {
    id: 'dust-motes', previewOnly: true, name: 'Dust Motes', cat: 'overlays',
    desc: 'Sunlit dust particles floating lazily in warm light.',
    params: [P('count', 'Count', 10, 120, 48, 1, ''), P('size', 'Size', 4, 40, 14, 1, ''), P('speed', 'Speed', 0, 100, 28, 1, ''), P('warmth', 'Warmth', 0, 100, 64, 1, '%')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 48));
      const base = Math.max(1.6, n(p, 'size', 14) * (w / 640));
      const sp = n(p, 'speed', 28) / 100;
      const hue = 30 + n(p, 'warmth', 64) / 100 * 20;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const x = (hash(i * 3.1) + Math.sin(t * 0.22 * (0.4 + sp) + i * 1.8) * 0.06 + t * sp * 0.005 + 1) % 1 * w;
        const y = (hash(i * 7.7) + Math.cos(t * 0.18 * (0.4 + sp) + i) * 0.05 + 1) % 1 * h;
        const r = base * (0.28 + hash(i * 5.3) * 0.75) * (w / 640 + 0.3);
        const a = (0.14 + hash(i * 2.9) * 0.38) * (0.7 + 0.3 * Math.sin(t * 0.8 + i));
        softOrb(ctx, x, y, r, `hsla(${hue}, 85%, 76%, ${a.toFixed(3)})`, 0.5);
      }
      ctx.restore();
    },
  },
  {
    id: 'petals', previewOnly: true, name: 'Flower Petals', cat: 'overlays',
    desc: 'Soft cherry-blossom petals tumbling on the breeze.',
    params: [P('count', 'Count', 8, 100, 34, 1, ''), P('size', 'Size', 4, 30, 12, 1, ''), P('speed', 'Speed', 0, 100, 35, 1, ''), P('hue', 'Hue', 300, 360, 340, 1, '°')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 34));
      const base = Math.max(3, n(p, 'size', 12) * (w / 640));
      const sp = n(p, 'speed', 35) / 100;
      const hue = n(p, 'hue', 340);
      ctx.save();
      for (let i = 0; i < count; i++) {
        const fall = (hash(i * 3.7) + t * sp * 0.075 * (0.5 + hash(i * 2.3) * 0.7)) % 1;
        const x = ((hash(i * 7.3) + t * sp * 0.035 + Math.sin(t * 1.4 + i) * 0.035 + 1) % 1) * w;
        const y = -20 + fall * (h + 40);
        const s = base * (0.45 + hash(i * 4.9) * 0.8);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(t * (0.8 + hash(i * 6.1) * 1.4) + i * 1.7);
        ctx.scale(0.75 + 0.25 * Math.sin(t * 2 + i), 1);
        ctx.fillStyle = `hsla(${hue + (hash(i * 5.3) - 0.5) * 24}, 86%, ${76 + Math.floor(hash(i) * 10)}%, 0.86)`;
        ctx.beginPath();
        ctx.ellipse(0, 0, s * 0.55, s * 0.32, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.38)';
        ctx.lineWidth = Math.max(0.6, s * 0.06);
        ctx.beginPath();
        ctx.moveTo(-s * 0.4, 0);
        ctx.quadraticCurveTo(0, -s * 0.06, s * 0.42, 0);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    },
  },
  {
    id: 'leaves', previewOnly: true, name: 'Autumn Leaves', cat: 'overlays',
    desc: 'Orange and gold leaves swirling down the frame.',
    params: [P('count', 'Count', 6, 80, 26, 1, ''), P('size', 'Size', 5, 36, 15, 1, ''), P('speed', 'Speed', 0, 100, 35, 1, ''), P('wind', 'Wind', -100, 100, 15, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const count = Math.round(n(p, 'count', 26));
      const base = Math.max(4, n(p, 'size', 15) * (w / 640));
      const sp = n(p, 'speed', 35) / 100;
      const wind = n(p, 'wind', 15) / 100;
      ctx.save();
      for (let i = 0; i < count; i++) {
        const fall = (hash(i * 3.1) + t * sp * 0.08 * (0.5 + hash(i * 2.7) * 0.7)) % 1;
        const x = ((hash(i * 7.9) + wind * t * 0.05 + Math.sin(t * 1.6 + i * 1.9) * 0.04 + 1) % 1) * w;
        const y = -20 + fall * (h + 40);
        const s = base * (0.45 + hash(i * 4.3) * 0.85);
        const hue = 18 + hash(i * 6.1) * 28;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(t * (0.7 + hash(i) * 1.3) + i);
        ctx.scale(0.6 + 0.4 * Math.abs(Math.sin(t * 1.8 + i)), 1);
        ctx.fillStyle = `hsla(${hue}, 82%, ${42 + hash(i * 2.1) * 16}%, 0.92)`;
        ctx.beginPath();
        ctx.moveTo(-s * 0.55, 0);
        ctx.quadraticCurveTo(-s * 0.1, -s * 0.44, s * 0.58, 0);
        ctx.quadraticCurveTo(-s * 0.1, s * 0.44, -s * 0.55, 0);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,220,140,0.5)';
        ctx.lineWidth = Math.max(0.7, s * 0.06);
        ctx.beginPath();
        ctx.moveTo(-s * 0.6, 0);
        ctx.lineTo(s * 0.5, 0);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    },
  },
  {
    id: 'film-dust', previewOnly: true, name: 'Film Dust', cat: 'overlays',
    desc: 'Dust specks, hairs and vertical scratches like scanned film.',
    params: [P('amount', 'Amount', 0, 100, 55, 1, '%'), P('scratches', 'Scratches', 0, 100, 50, 1, '%'), P('speed', 'Speed', 0, 100, 45, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const amt = n(p, 'amount', 55) / 100;
      const sp = n(p, 'speed', 45) / 100;
      const seed = Math.floor(t * (4 + sp * 16));
      const count = Math.round(amt * 46);
      ctx.save();
      for (let i = 0; i < count; i++) {
        if (hash(i * 3.9 + seed * 2.7) > 0.72) continue;
        const x = hash(i * 7.1 + seed * 1.9) * w;
        const y = hash(i * 5.3 + seed * 3.3) * h;
        const r = (0.7 + hash(i * 2.2 + seed) * 3) * (w / 640);
        ctx.fillStyle = hash(i * 9.1 + seed) > 0.5 ? `rgba(12,10,8,${(0.5 * amt).toFixed(3)})` : `rgba(255,248,230,${(0.52 * amt).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(x, y, r * (0.5 + hash(i * 1.7) * 1.4), r, hash(i * 4.3) * 3.1, 0, Math.PI * 2);
        ctx.fill();
      }
      const sc = Math.round(n(p, 'scratches', 50) / 16);
      for (let s = 0; s < sc; s++) {
        const x = hash(s * 5.3 + seed * 1.3) * w;
        ctx.strokeStyle = `rgba(255,250,234,${(0.14 + hash(s + seed) * 0.3).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, w / 720);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.bezierCurveTo(x + (hash(s * 2.1 + seed) - 0.5) * 10, h * 0.3, x + (hash(s * 3.7 + seed) - 0.5) * 10, h * 0.65, x + (hash(s * 4.3 + seed) - 0.5) * 8, h);
        ctx.stroke();
      }
      ctx.restore();
    },
  },
  {
    id: 'film-burn', previewOnly: true, name: 'Film Burn', cat: 'overlays',
    desc: 'Glowing orange film-burn edges flickering over the frame.',
    params: [P('amount', 'Amount', 0, 100, 62, 1, '%'), P('speed', 'Speed', 0, 100, 38, 1, ''), P('corner', 'Corner', 0, 100, 82, 1, '%')],
    overlay: (ctx, w, h, p, t) => {
      const amt = n(p, 'amount', 62) / 100;
      const sp = n(p, 'speed', 38) / 100;
      const corner = n(p, 'corner', 82) / 100;
      const pulse = 0.62 + 0.38 * Math.sin(t * (0.9 + sp * 2.2) + 0.6);
      const r = Math.max(w, h) * (0.42 + 0.3 * pulse) * (0.65 + amt * 0.5);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (const [cx, cy, k] of [[w * (0.55 + corner * 0.5), -h * 0.06, 1], [-w * 0.04, h * (0.5 + corner * 0.55), 0.72]]) {
        const g = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r * k);
        g.addColorStop(0, `rgba(255,250,220,${(0.92 * amt * pulse).toFixed(3)})`);
        g.addColorStop(0.22, `rgba(255,195,80,${(0.78 * amt * pulse).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(255,95,25,${(0.42 * amt * pulse).toFixed(3)})`);
        g.addColorStop(0.78, `rgba(160,20,10,${(0.16 * amt).toFixed(3)})`);
        g.addColorStop(1, 'rgba(80,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.restore();
    },
  },
  {
    id: 'fog', previewOnly: true, name: 'Fog', cat: 'overlays',
    desc: 'Slow rolling mist softening the whole scene.',
    params: [P('amount', 'Density', 0, 100, 52, 1, '%'), P('speed', 'Speed', 0, 100, 28, 1, ''), P('tint', 'Coolness', 0, 100, 42, 1, '%')],
    overlay: (ctx, w, h, p, t) => {
      const amt = n(p, 'amount', 52) / 100;
      const sp = n(p, 'speed', 28) / 100;
      const cool = n(p, 'tint', 42) / 100;
      const r = Math.round(215 - cool * 25), g = Math.round(224 - cool * 6), b = Math.round(230 + cool * 18);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 9; i++) {
        const x = ((hash(i * 2.3) + t * sp * 0.025 * (0.4 + hash(i * 3.1)) + 1) % 1) * w;
        const y = (0.35 + hash(i * 5.7) * 0.55) * h;
        const rad = w * (0.22 + hash(i * 4.9) * 0.3);
        softOrb(ctx, x, y, rad, `rgba(${r},${g},${b},${(0.1 + amt * 0.2).toFixed(3)})`, 0.45);
      }
      ctx.restore();
    },
  },
  {
    id: 'clouds', previewOnly: true, name: 'Dreamy Clouds', cat: 'overlays',
    desc: 'Pastel clouds drifting slowly through the sky.',
    params: [P('amount', 'Opacity', 0, 100, 55, 1, '%'), P('speed', 'Speed', 0, 100, 22, 1, ''), P('pink', 'Pink Tint', 0, 100, 35, 1, '%')],
    overlay: (ctx, w, h, p, t) => {
      const amt = n(p, 'amount', 55) / 100;
      const sp = n(p, 'speed', 22) / 100;
      const pink = n(p, 'pink', 35) / 100;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 8; i++) {
        const x = ((hash(i * 3.3) + t * sp * 0.018 * (0.4 + hash(i * 2.7)) + 0.5 * (i % 1)) % 1.3 - 0.15) * w;
        const y = (0.08 + hash(i * 6.1) * 0.45) * h;
        const r = w * (0.16 + hash(i * 5.3) * 0.2);
        const col = `rgba(${Math.round(245 + pink * 10)},${Math.round(238 - pink * 24)},${Math.round(242 + pink * 6)},${(0.12 + amt * 0.2).toFixed(3)})`;
        softOrb(ctx, x, y, r * 1.5, col, 0.4);
        softOrb(ctx, x - r * 0.5, y + r * 0.15, r, col, 0.4);
        softOrb(ctx, x + r * 0.55, y + r * 0.2, r * 0.85, col, 0.4);
      }
      ctx.restore();
    },
  },
  {
    id: 'speed-lines', previewOnly: true, name: 'Speed Lines', cat: 'overlays',
    desc: 'Manga-style radial speed lines rushing toward the action.',
    params: [P('density', 'Density', 10, 100, 55, 1, '%'), P('focus', 'Focus Radius', 5, 80, 34, 1, '%'), P('speed', 'Speed', 0, 100, 45, 1, '')],
    overlay: (ctx, w, h, p, t) => {
      const density = Math.round(24 + (n(p, 'density', 55) / 100) * 80);
      const focus = (n(p, 'focus', 34) / 100) * Math.min(w, h) * 0.46;
      const sp = n(p, 'speed', 45) / 100;
      const cx = w / 2, cy = h / 2;
      const maxR = Math.hypot(w, h) * 0.62;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.lineCap = 'round';
      for (let i = 0; i < density; i++) {
        const a = hash(i * 2.7) * Math.PI * 2;
        const phase = (hash(i * 5.1) + t * sp * (0.6 + hash(i) * 0.8)) % 1;
        const r0 = focus + phase * (maxR - focus) * 0.55 + 8;
        const len = (maxR - focus) * (0.18 + hash(i * 3.3) * 0.35);
        const r1 = Math.min(maxR, r0 + len);
        ctx.strokeStyle = `rgba(255,255,255,${(0.18 + hash(i * 7.7) * 0.5).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, (0.6 + hash(i * 4.1) * 2) * (w / 640));
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.stroke();
      }
      ctx.restore();
    },
  },
  {
    id: 'rainbow-rays', previewOnly: true, name: 'Prism Rays', cat: 'overlays',
    desc: 'Rotating rainbow light rays beaming from the center.',
    params: [P('intensity', 'Intensity', 0, 100, 58, 1, '%'), P('count', 'Rays', 3, 24, 12, 1, ''), P('speed', 'Speed', 0, 100, 28, 1, ''), P('angle', 'Angle', 0, 360, 24, 1, '°')],
    overlay: (ctx, w, h, p, t) => {
      const a = n(p, 'intensity', 58) / 100;
      const count = Math.round(n(p, 'count', 12));
      const sp = n(p, 'speed', 28) / 100;
      const len = Math.hypot(w, h) * 0.62;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.translate(w / 2, h / 2);
      ctx.rotate(((n(p, 'angle', 24) + t * sp * 24) * Math.PI) / 180);
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2;
        const width = (Math.PI * 2) / count * (0.24 + hash(i * 3.1) * 0.2);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(ang - width) * len, Math.sin(ang - width) * len);
        ctx.lineTo(Math.cos(ang + width) * len, Math.sin(ang + width) * len);
        ctx.closePath();
        const lg = ctx.createRadialGradient(0, 0, 0, 0, 0, len);
        const hue = (i / count) * 360;
        lg.addColorStop(0, `hsla(${hue}, 100%, 72%, ${(0.42 * a).toFixed(3)})`);
        lg.addColorStop(0.6, `hsla(${hue + 30}, 100%, 65%, ${(0.2 * a).toFixed(3)})`);
        lg.addColorStop(1, `hsla(${hue + 60}, 100%, 60%, 0)`);
        ctx.fillStyle = lg;
        ctx.fill();
      }
      ctx.restore();
    },
  },
  {
    id: 'vignette', name: 'Vignette', cat: 'overlays',
    desc: 'Classic darkening toward the frame edges.',
    params: [P('amount', 'Amount', 0, 100, 55, 1, '%'), P('softness', 'Softness', 0, 100, 55, 1, '%')],
    overlay: (ctx, w, h, p) => overlayVignette(ctx, w, h, p),
  },
  {
    id: 'letterbox', previewOnly: true, name: 'Cinematic Bars', cat: 'overlays',
    desc: 'Widescreen black bars for a movie-trailer frame.',
    params: [P('size', 'Bar Height', 0, 25, 12, 1, '%')],
    overlay: (ctx, w, h, p) => {
      const bh = (n(p, 'size', 12) / 100) * h;
      if (bh <= 0.5) return;
      ctx.save();
      ctx.fillStyle = '#050608';
      ctx.fillRect(0, 0, w, bh);
      ctx.fillRect(0, h - bh, w, bh);
      ctx.restore();
    },
  },
];
