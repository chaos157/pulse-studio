import { P, n, clamp, lerp, lutAt } from './fx-core.js';

const grade = (ctx, w, h, stops, alpha, mode = 'soft-light') => {
  ctx.save();
  ctx.globalCompositeOperation = mode;
  ctx.globalAlpha = alpha;
  const g = ctx.createLinearGradient(0, 0, w, h);
  stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
};

export const COLOR_EFFECTS = [
  {
    id: 'vibrance', name: 'Vibrance', cat: 'color',
    desc: 'Selective saturation boost that keeps skin tones natural.',
    params: [P('amount', 'Amount', 0, 100, 48, 1, '%')],
    filter: (p) => `saturate(${(1 + (n(p, 'amount', 48) / 100) * 0.85).toFixed(3)})`,
  },
  {
    id: 'warm-tone', name: 'Warm Tone', cat: 'color',
    desc: 'Sunlit warmth with creamy highlights.',
    params: [P('warmth', 'Warmth', 0, 100, 45, 1, '%')],
    filter: (p) => { const w = n(p, 'warmth', 45) / 100; return `sepia(${(w * 0.32).toFixed(3)}) saturate(${(1 + w * 0.32).toFixed(3)}) hue-rotate(${(-8 * w).toFixed(1)}deg) brightness(${(1 + w * 0.05).toFixed(3)})`; },
  },
  {
    id: 'cool-tone', name: 'Cool Tone', cat: 'color',
    desc: 'Crisp blue-teal cast for a fresh, calm look.',
    params: [P('coolness', 'Coolness', 0, 100, 45, 1, '%')],
    filter: (p) => { const c = n(p, 'coolness', 45) / 100; return `hue-rotate(${(c * 22).toFixed(1)}deg) saturate(${(1 + c * 0.12).toFixed(3)}) brightness(${(1 - c * 0.03).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => grade(ctx, w, h, ['rgba(60,140,255,.85)', 'rgba(30,220,210,.7)'], (n(p, 'coolness', 45) / 100) * 0.24, 'soft-light'),
  },
  {
    id: 'teal-orange', name: 'Teal & Orange', cat: 'color',
    desc: 'The blockbuster color split: warm highlights, cool shadows.',
    params: [P('strength', 'Strength', 0, 100, 60, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 60) / 100; return `contrast(${(1 + s * 0.14).toFixed(3)}) saturate(${(1 + s * 0.3).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const s = n(p, 'strength', 60) / 100;
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, 'rgba(255,140,55,.95)');
      g.addColorStop(0.5, 'rgba(255,210,140,.25)');
      g.addColorStop(1, 'rgba(0,150,170,.95)');
      ctx.save();
      ctx.globalCompositeOperation = 'soft-light';
      ctx.globalAlpha = s * 0.62;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'cinematic', previewOnly: true, name: 'Cinematic', cat: 'color',
    desc: 'Filmic contrast with a deep teal shadow wash.',
    params: [P('strength', 'Strength', 0, 100, 62, 1, '%'), P('contrast', 'Contrast', 0, 100, 35, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 62) / 100; const c = n(p, 'contrast', 35) / 100; return `contrast(${(1 + s * 0.12 + c * 0.2).toFixed(3)}) saturate(${(1 - s * 0.12).toFixed(3)}) brightness(${(1 - s * 0.03).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const s = n(p, 'strength', 62) / 100;
      grade(ctx, w, h, ['rgba(220,160,90,.55)', 'rgba(25,80,110,.85)'], s * 0.42, 'soft-light');
      const g = ctx.createLinearGradient(0, h * 0.55, 0, h);
      g.addColorStop(0, 'rgba(5,20,35,0)');
      g.addColorStop(1, `rgba(5,20,35,${(0.28 * s).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  },
  {
    id: 'vintage', previewOnly: true, name: 'Vintage', cat: 'color',
    desc: 'Faded film stock with warm, lifted shadows.',
    params: [P('amount', 'Amount', 0, 100, 55, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 55) / 100; return `sepia(${(a * 0.38).toFixed(3)}) saturate(${(1 - a * 0.2).toFixed(3)}) contrast(${(1 - a * 0.1).toFixed(3)}) brightness(${(1 + a * 0.04).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'amount', 55) / 100;
      grade(ctx, w, h, ['rgba(255,170,90,.55)', 'rgba(110,70,40,.35)'], a * 0.35, 'soft-light');
    },
    post: (data, p) => {
      const a = n(p, 'amount', 55) / 100;
      const lift = a * 16;
      for (let i = 0; i < data.length; i += 4) {
        data[i] = lerp(data[i], data[i] * 0.9 + lift, a);
        data[i + 1] = lerp(data[i + 1], data[i + 1] * 0.86 + lift * 0.8, a);
        data[i + 2] = lerp(data[i + 2], data[i + 2] * 0.78 + lift * 0.5, a);
      }
    },
  },
  {
    id: 'sepia', name: 'Sepia', cat: 'color',
    desc: 'Classic warm monochrome tone.',
    params: [P('amount', 'Amount', 0, 100, 80, 1, '%')],
    filter: (p) => `sepia(${(n(p, 'amount', 80) / 100).toFixed(3)})`,
  },
  {
    id: 'noir', name: 'Noir', cat: 'color',
    desc: 'High-contrast black and white with crushed blacks.',
    params: [P('contrast', 'Contrast', 0, 100, 55, 1, '%')],
    filter: (p) => { const c = n(p, 'contrast', 55) / 100; return `grayscale(1) contrast(${(1 + c * 0.75).toFixed(3)}) brightness(${(1 - c * 0.12).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const c = n(p, 'contrast', 55) / 100;
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.hypot(w, h) * 0.55);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${(0.5 * c).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  },
  {
    id: 'bw', name: 'Black & White', cat: 'color',
    desc: 'Clean monochrome conversion.',
    params: [P('amount', 'Amount', 0, 100, 100, 1, '%'), P('contrast', 'Contrast', 0, 100, 15, 1, '%')],
    filter: (p) => `grayscale(${(n(p, 'amount', 100) / 100).toFixed(3)}) contrast(${(1 + n(p, 'contrast', 15) / 100 * 0.5).toFixed(3)})`,
  },
  {
    id: 'invert', name: 'Invert', cat: 'color',
    desc: 'Negative colors for surreal transitions.',
    params: [P('amount', 'Amount', 0, 100, 100, 1, '%')],
    filter: (p) => `invert(${(n(p, 'amount', 100) / 100).toFixed(3)})`,
  },
  {
    id: 'fade-film', previewOnly: true, name: 'Fade Film', cat: 'color',
    desc: 'Matte, milky blacks and soft color.',
    params: [P('fade', 'Fade', 0, 100, 50, 1, '%')],
    filter: (p) => { const f = n(p, 'fade', 50) / 100; return `contrast(${(1 - f * 0.32).toFixed(3)}) saturate(${(1 - f * 0.25).toFixed(3)}) brightness(${(1 + f * 0.1).toFixed(3)})`; },
    post: (data, p) => {
      const f = n(p, 'fade', 50) / 100;
      const lift = 42 * f;
      for (let i = 0; i < data.length; i += 4) {
        data[i] = data[i] * (1 - f * 0.35) + lift * 1.06;
        data[i + 1] = data[i + 1] * (1 - f * 0.35) + lift * 1.0;
        data[i + 2] = data[i + 2] * (1 - f * 0.35) + lift * 0.9;
      }
    },
  },
  {
    id: 'duotone', previewOnly: true, name: 'Duotone', cat: 'color',
    desc: 'Two-color gradient map from midnight to amber.',
    params: [P('mix', 'Mix', 0, 100, 85, 1, '%'), P('contrast', 'Contrast', 0, 100, 20, 1, '%')],
    post: (data, p) => {
      const mix = clamp(n(p, 'mix', 85) / 100, 0, 1);
      const cAmt = 1 + n(p, 'contrast', 20) / 100 * 0.5;
      for (let i = 0; i < data.length; i += 4) {
        let l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
        l = clamp((l - 0.5) * cAmt + 0.5, 0, 1);
        data[i] = lerp(data[i], lerp(14, 255, l), mix);
        data[i + 1] = lerp(data[i + 1], lerp(26, 172, l), mix);
        data[i + 2] = lerp(data[i + 2], lerp(70, 96, l), mix);
      }
    },
  },
  {
    id: 'tritone', previewOnly: true, name: 'Tritone', cat: 'color',
    desc: 'Three-tone cinematic map: indigo, magenta and cream.',
    params: [P('mix', 'Mix', 0, 100, 85, 1, '%')],
    post: (data, p) => {
      const mix = n(p, 'mix', 85) / 100;
      const stops = [[0, 14, 14, 44], [0.5, 255, 68, 132], [1, 255, 236, 168]];
      for (let i = 0; i < data.length; i += 4) {
        const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
        const c = lutAt(stops, l);
        data[i] = lerp(data[i], c[0], mix);
        data[i + 1] = lerp(data[i + 1], c[1], mix);
        data[i + 2] = lerp(data[i + 2], c[2], mix);
      }
    },
  },
  {
    id: 'solarize', previewOnly: true, name: 'Solarize', cat: 'color',
    desc: 'Inverts only the brightest tones for a darkroom glow.',
    params: [P('amount', 'Amount', 0, 100, 80, 1, '%'), P('threshold', 'Threshold', 20, 90, 60, 1, '%')],
    post: (data, p) => {
      const a = n(p, 'amount', 80) / 100;
      const th = clamp(n(p, 'threshold', 60) / 100, 0.2, 0.9) * 255;
      for (let i = 0; i < data.length; i += 4) {
        const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        if (l > th) {
          data[i] = lerp(data[i], 255 - data[i], a);
          data[i + 1] = lerp(data[i + 1], 255 - data[i + 1], a);
          data[i + 2] = lerp(data[i + 2], 255 - data[i + 2], a);
        }
      }
    },
  },
  {
    id: 'posterize', name: 'Posterize', cat: 'color',
    desc: 'Reduces tones into bold flat color bands.',
    params: [P('levels', 'Levels', 2, 12, 5, 1, '')],
    filter: (p) => { const l = Math.max(2, Math.round(n(p, 'levels', 5))); return `contrast(${(1 + (12 - l) * 0.045).toFixed(3)}) saturate(${(1 + (12 - l) * 0.03).toFixed(3)})`; },
    post: (data, p) => {
      const lv = Math.max(2, Math.round(n(p, 'levels', 5)));
      const q = 255 / (lv - 1);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.round(data[i] / q) * q;
        data[i + 1] = Math.round(data[i + 1] / q) * q;
        data[i + 2] = Math.round(data[i + 2] / q) * q;
      }
    },
  },
  {
    id: 'cross-process', previewOnly: true, name: 'Cross Process', cat: 'color',
    desc: 'Punchy colors and cyan shadows like expired slide film.',
    params: [P('strength', 'Strength', 0, 100, 70, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 70) / 100; return `contrast(${(1 + s * 0.3).toFixed(3)}) saturate(${(1 + s * 0.4).toFixed(3)}) hue-rotate(${(-14 * s).toFixed(1)}deg)`; },
    overlay: (ctx, w, h, p) => {
      const s = n(p, 'strength', 70) / 100;
      grade(ctx, w, h, ['rgba(0,210,190,.8)', 'rgba(255,220,60,.35)', 'rgba(255,70,120,.6)'], s * 0.32, 'soft-light');
    },
  },
  {
    id: 'bleach-bypass', name: 'Bleach Bypass', cat: 'color',
    desc: 'Desaturated, gritty high-contrast look.',
    params: [P('amount', 'Amount', 0, 100, 62, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 62) / 100; return `grayscale(${(a * 0.55).toFixed(3)}) contrast(${(1 + a * 0.42).toFixed(3)}) saturate(${(1 - a * 0.2).toFixed(3)}) brightness(${(1 + a * 0.06).toFixed(3)})`; },
  },
  {
    id: 'infrared', name: 'Infrared', cat: 'color',
    desc: 'False-color infrared foliage and dreamy skies.',
    params: [P('amount', 'Amount', 0, 100, 70, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 70) / 100; return `hue-rotate(${(145 * a).toFixed(1)}deg) saturate(${(1 + a * 1.1).toFixed(3)}) contrast(${(1 + a * 0.15).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => grade(ctx, w, h, ['rgba(255,40,110,.8)', 'rgba(90,40,255,.7)'], (n(p, 'amount', 70) / 100) * 0.2, 'overlay'),
  },
  {
    id: 'pastel', previewOnly: true, name: 'Pastel', cat: 'color',
    desc: 'Airy highlights and soft, milky color.',
    params: [P('strength', 'Strength', 0, 100, 62, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 62) / 100; return `brightness(${(1 + s * 0.15).toFixed(3)}) contrast(${(1 - s * 0.24).toFixed(3)}) saturate(${(1 - s * 0.18).toFixed(3)}) sepia(${(s * 0.1).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => grade(ctx, w, h, ['rgba(255,190,220,.8)', 'rgba(170,220,255,.7)'], (n(p, 'strength', 62) / 100) * 0.32, 'screen'),
  },
  {
    id: 'dreamy-pink', previewOnly: true, name: 'Dreamy Pink', cat: 'color',
    desc: 'Soft rose glow for dreamy lifestyle edits.',
    params: [P('strength', 'Strength', 0, 100, 58, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 58) / 100; return `brightness(${(1 + s * 0.08).toFixed(3)}) saturate(${(1 + s * 0.1).toFixed(3)}) sepia(${(s * 0.22).toFixed(3)}) hue-rotate(${(-18 * s).toFixed(1)}deg)`; },
    overlay: (ctx, w, h, p) => {
      const s = n(p, 'strength', 58) / 100;
      const g = ctx.createRadialGradient(w * 0.82, h * 0.1, 0, w * 0.82, h * 0.1, w * 0.95);
      g.addColorStop(0, `rgba(255,120,190,${(0.62 * s).toFixed(3)})`);
      g.addColorStop(0.55, `rgba(255,170,220,${(0.22 * s).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,180,230,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'blue-hour', name: 'Blue Hour', cat: 'color',
    desc: 'Moody twilight blues with gentle contrast.',
    params: [P('amount', 'Amount', 0, 100, 62, 1, '%')],
    filter: (p) => { const a = n(p, 'amount', 62) / 100; return `brightness(${(1 - a * 0.1).toFixed(3)}) contrast(${(1 + a * 0.12).toFixed(3)}) saturate(${(1 + a * 0.15).toFixed(3)}) hue-rotate(${(18 * a).toFixed(1)}deg)`; },
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'amount', 62) / 100;
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(15,35,120,.9)');
      g.addColorStop(1, 'rgba(0,150,180,.55)');
      ctx.save();
      ctx.globalCompositeOperation = 'soft-light';
      ctx.globalAlpha = a * 0.8;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'golden-hour', name: 'Golden Hour', cat: 'color',
    desc: 'Warm low-sun glow spilling in from the corner.',
    params: [P('amount', 'Amount', 0, 100, 65, 1, '%'), P('direction', 'Direction', 0, 100, 80, 1, '')],
    filter: (p) => { const a = n(p, 'amount', 65) / 100; return `sepia(${(a * 0.3).toFixed(3)}) saturate(${(1 + a * 0.28).toFixed(3)}) contrast(${(1 + a * 0.08).toFixed(3)}) brightness(${(1 + a * 0.08).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'amount', 65) / 100;
      const dir = n(p, 'direction', 80) / 100;
      const cx = w * dir;
      const cy = h * 0.05;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * 1.0);
      g.addColorStop(0, `rgba(255,190,80,${(0.85 * a).toFixed(3)})`);
      g.addColorStop(0.45, `rgba(255,130,50,${(0.28 * a).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,120,40,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'acid', previewOnly: true, name: 'Acid', cat: 'color',
    desc: 'Neon-soaked oversaturated rave colors.',
    params: [P('strength', 'Strength', 0, 100, 65, 1, '%'), P('hue', 'Hue Shift', -180, 180, -22, 1, '°')],
    filter: (p) => { const s = n(p, 'strength', 65) / 100; return `saturate(${(1 + s * 1.5).toFixed(3)}) hue-rotate(${(n(p, 'hue', -22) * s).toFixed(1)}deg) contrast(${(1 + s * 0.25).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => grade(ctx, w, h, ['rgba(80,255,120,.7)', 'rgba(255,0,180,.6)', 'rgba(0,200,255,.7)'], (n(p, 'strength', 65) / 100) * 0.28, 'overlay'),
  },
  {
    id: 'cyberpunk', previewOnly: true, name: 'Cyberpunk', cat: 'color',
    desc: 'Electric magenta and cyan nightlife grade.',
    params: [P('strength', 'Strength', 0, 100, 70, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 70) / 100; return `contrast(${(1 + s * 0.22).toFixed(3)}) saturate(${(1 + s * 0.6).toFixed(3)}) hue-rotate(${(-22 * s).toFixed(1)}deg) brightness(${(1 - s * 0.04).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const s = n(p, 'strength', 70) / 100;
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, 'rgba(255,0,180,.95)');
      g.addColorStop(0.52, 'rgba(90,0,200,.25)');
      g.addColorStop(1, 'rgba(0,225,255,.95)');
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = s * 0.34;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    },
  },
  {
    id: 'lomo', previewOnly: true, name: 'Lomo', cat: 'color',
    desc: 'Cross-processed contrast, rich color and a heavy vignette.',
    params: [P('strength', 'Strength', 0, 100, 65, 1, '%')],
    filter: (p) => { const s = n(p, 'strength', 65) / 100; return `saturate(${(1 + s * 0.55).toFixed(3)}) contrast(${(1 + s * 0.32).toFixed(3)})`; },
    overlay: (ctx, w, h, p) => {
      const s = n(p, 'strength', 65) / 100;
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.28, w / 2, h / 2, Math.hypot(w, h) * 0.55);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.75, `rgba(5,0,20,${(0.35 * s).toFixed(3)})`);
      g.addColorStop(1, `rgba(5,0,20,${(0.88 * s).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  },
];
