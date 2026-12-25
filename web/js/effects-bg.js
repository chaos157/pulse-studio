// Background removal / keying. These are real-time chroma keyers, not AI
// person-segmentation models. The automatic keyer samples the frame edges to
// estimate the backdrop colour; the manual chroma keyer offers an explicit
// key colour, tolerance, softness and spill suppression.
import { P, n, clamp, lerp, copyOf } from './fx-core.js';

if (!P) { /* keep P referenced for bundled trees */ }

function hexToRgb(hex, fallback = [0, 255, 0]) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return fallback;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function smoothstep(a, b, x) {
  const t = clamp((x - a) / Math.max(1e-6, b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function keyFromPalette(data, p, w, h, palette) {
  const tolerance = clamp(n(p, 'tolerance', 32) / 100, 0, 1);
  const softness = clamp(n(p, 'softness', 24) / 100, 0, 1);
  const spill = clamp(n(p, 'spill', 55) / 100, 0, 1);
  const inner = tolerance * 0.55;
  const outer = Math.min(1.25, inner + 0.05 + softness * 0.55);
  const fallbackKey = palette.length ? palette[0] : [0, 255, 0];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 3) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    let best = 1e9, bestKey = fallbackKey;
    for (let k = 0; k < palette.length; k++) {
      const c = palette[k];
      const dr = r - c[0], dg = g - c[1], db = b - c[2];
      const d2 = dr * dr * 0.9 + dg * dg * 1.15 + db * db * 0.9;
      if (d2 < best) { best = d2; bestKey = c; }
    }
    const dist = Math.sqrt(best) / 255;
    // Pixels close to the sampled backdrop become transparent; softness feathers the transition.
    const matte = smoothstep(inner, outer, dist);
    data[i + 3] = data[i + 3] * matte;
    if (spill > 0.01 && matte < 0.98) {
      // Spill suppression: pull the dominant key channel toward the other two.
      const kr = bestKey[0], kg = bestKey[1], kb = bestKey[2];
      if (kg >= kr && kg >= kb) data[i + 1] = lerp(g, Math.max(r, b), spill * (1 - matte * 0.6));
      else if (kb >= kr && kb >= kg) data[i + 2] = lerp(b, Math.max(r, g), spill * (1 - matte * 0.6));
      else data[i] = lerp(r, Math.max(g, b), spill * (1 - matte * 0.6));
    }
  }
}

export const BG_EFFECTS = [
  {
    id: 'bg-remove-ai', name: 'AI Background Remover', cat: 'bg', previewOnly: true,
    desc: 'Local AI segmentation on this computer (U²-Netp ONNX model via ONNX Runtime Web) that separates the main subject/person from the background — no internet or API key needed. Runs on the first frame, then caches the matte (about 1–2 s per new frame). Preview feature: MP4 export does not apply the AI matte yet, so remove the background with the Chroma Key effect for export.',
    params: [
      P('threshold', 'Matte Threshold', 0, 100, 50, 1, '%'), P('feather', 'Edge Feather', 0, 100, 20, 1, '%'),
      P('spill', 'Spill Suppression', 0, 100, 35, 1, '%'),
    ],
    // The matte is applied in renderer.js before the normal effect chain.
  },
  {
    id: 'bg-remove-auto', previewOnly: true, name: 'Auto Background Remover', cat: 'bg',
    desc: 'Automatic backdrop keyer that samples the colours along the frame edges and removes matching background. Works best on plain or fairly even backdrops; it is a classic colour keyer, not AI person segmentation (use AI Background Remover for that).',
    params: [
      P('tolerance', 'Tolerance', 0, 100, 32, 1, '%'), P('softness', 'Edge Softness', 0, 100, 24, 1, '%'),
      P('spill', 'Spill Suppression', 0, 100, 55, 1, '%'), P('edgeSample', 'Edge Sampling', 4, 30, 11, 1, '%'),
      P('density', 'Sample Density', 1, 3, 2, 1, 'x'),
    ],
    post: (data, p, t, w, h) => {
      const palette = [];
      const margin = Math.max(1, Math.round(Math.min(w, h) * clamp(n(p, 'edgeSample', 11) / 100, 0.02, 0.4)));
      const step = Math.max(2, Math.round(Math.min(w, h) / (26 * clamp(n(p, 'density', 2), 1, 3))));
      const seen = new Set();
      const add = (x, y) => {
        const i = (clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)) * 4;
        if (data[i + 3] < 32) return;
        // Quantise to 24 levels per channel so similar edge colours collapse.
        const qr = data[i] >> 3, qg = data[i + 1] >> 3, qb = data[i + 2] >> 3;
        const key = (qr << 16) | (qg << 8) | qb;
        if (seen.has(key)) return;
        seen.add(key);
        palette.push([qr * 8 + 4, qg * 8 + 4, qb * 8 + 4]);
      };
      for (let x = 0; x < w; x += step) {
        for (let d = 0; d < margin; d += Math.max(1, Math.round(step / 2))) { add(x, d); add(x, h - 1 - d); }
      }
      for (let y = 0; y < h; y += step) {
        for (let d = 0; d < margin; d += Math.max(1, Math.round(step / 2))) { add(d, y); add(w - 1 - d, y); }
      }
      if (!palette.length) return;
      if (palette.length > 40) palette.length = 40;
      keyFromPalette(data, p, w, h, palette);
    },
  },
  {
    id: 'bg-remove-manual', name: 'Chroma Key (Manual)', cat: 'bg',
    desc: 'Manual green/blue-screen keyer with a picked key colour, tolerance, edge softness and spill suppression. Export uses FFmpeg colorkey for this effect.',
    params: [
      { key: 'keyColor', label: 'Key Colour', type: 'color', def: '#00ff00' },
      P('tolerance', 'Tolerance', 0, 100, 32, 1, '%'), P('softness', 'Edge Softness', 0, 100, 22, 1, '%'),
      P('spill', 'Spill Suppression', 0, 100, 55, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      keyFromPalette(data, p, w, h, [hexToRgb(p && p.keyColor, [0, 255, 0])]);
    },
  },
  {
    id: 'bg-key-light-wrap', previewOnly: true, name: 'Key Light Wrap', cat: 'bg',
    desc: 'Adds a soft wrap of ambient light around keyed edges for a cleaner composite on busy backgrounds.',
    params: [
      P('amount', 'Amount', 0, 100, 40, 1, '%'), P('radius', 'Wrap Radius', 10, 100, 45, 1, '%'),
      P('warmth', 'Warmth', 0, 100, 30, 1, '%'),
    ],
    post: (data, p, t, w, h) => {
      const amt = clamp(n(p, 'amount', 40) / 100, 0, 1);
      if (amt <= 0.004) return;
      const rad = Math.max(1, Math.round((n(p, 'radius', 45) / 100) * Math.min(w, h) * 0.02));
      const warm = n(p, 'warmth', 30) / 100;
      const src = copyOf(data);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const a = src[i + 3];
          if (a > 245 || a < 4) continue;
          let sr = 0, sg = 0, sb = 0, cnt = 0;
          for (let oy = -rad; oy <= rad; oy += Math.max(1, Math.round(rad / 2))) {
            const yy = clamp(y + oy, 0, h - 1);
            for (let ox = -rad; ox <= rad; ox += Math.max(1, Math.round(rad / 2))) {
              const xx = clamp(x + ox, 0, w - 1);
              const j = (yy * w + xx) * 4;
              if (src[j + 3] > 128) { sr += src[j]; sg += src[j + 1]; sb += src[j + 2]; cnt += 1; }
            }
          }
          if (!cnt) continue;
          const k = amt * (1 - a / 255) * 0.75;
          data[i] = clamp(lerp(src[i], sr / cnt, k) + warm * 18 * k, 0, 255);
          data[i + 1] = clamp(lerp(src[i + 1], sg / cnt, k) + warm * 5 * k, 0, 255);
          data[i + 2] = clamp(lerp(src[i + 2], sb / cnt, k) - warm * 10 * k, 0, 255);
        }
      }
    },
  },
];
