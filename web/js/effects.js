import { COLOR_EFFECTS } from './effects-color.js';
import { LIGHT_EFFECTS, BLUR_EFFECTS } from './effects-light.js';
import { DISTORT_EFFECTS } from './effects-distort.js';
import { RETRO_EFFECTS } from './effects-retro.js';
import { STYLIZE_EFFECTS } from './effects-stylize.js';
import { OVERLAY_EFFECTS } from './effects-overlay.js';
import { AE_EFFECTS } from './effects-ae.js';
import { MOTION_EFFECTS } from './effects-motion.js';
import { SAPPHIRE_EFFECTS } from './effects-sapphire.js';
import { RESOLVE_EFFECTS } from './effects-resolve.js';
import { PLUGIN_EFFECTS } from './effects-plugins.js';
import { BG_EFFECTS } from './effects-bg.js';
import { AE_EFFECTS_EXTRA, SAPPHIRE_EFFECTS_EXTRA, CAPCUT_EFFECTS_EXTRA } from './effects-extra.js';

export const EFFECT_CATEGORIES = [
  { id: 'all', label: 'All Effects' },
  { id: 'ae', label: 'AE Classics' },
  { id: 'sapphire', label: 'Sapphire Inspired' },
  { id: 'capcut', label: 'CapCut Basics' },
  { id: 'resolve', label: 'Resolve Inspired' },
  { id: 'plugins', label: 'Plugin Inspired' },
  { id: 'bg', label: 'Keying & Matte' },
  { id: 'motion', label: 'Camera & Shake' },
  { id: 'color', label: 'Color & Tone' },
  { id: 'light', label: 'Light & Glow' },
  { id: 'blur', label: 'Blur & Sharpen' },
  { id: 'distort', label: 'Distortion' },
  { id: 'stylize', label: 'Stylize & Art' },
  { id: 'retro', label: 'Retro & Glitch' },
  { id: 'overlays', label: 'Overlays & Particles' },
];

export const EFFECTS = [
  ...COLOR_EFFECTS,
  ...LIGHT_EFFECTS,
  ...BLUR_EFFECTS,
  ...DISTORT_EFFECTS,
  ...RETRO_EFFECTS,
  ...STYLIZE_EFFECTS,
  ...OVERLAY_EFFECTS,
  ...AE_EFFECTS,
  ...MOTION_EFFECTS,
  ...SAPPHIRE_EFFECTS,
  ...RESOLVE_EFFECTS,
  ...PLUGIN_EFFECTS,
  ...BG_EFFECTS,
  ...AE_EFFECTS_EXTRA,
  ...SAPPHIRE_EFFECTS_EXTRA,
  ...CAPCUT_EFFECTS_EXTRA,
];

// Effect ids that FFmpeg implements natively (src/export.rs: apply_effect_filter,
// apply_shake_export, push_pixelate). Any other effect with a canvas post/overlay
// pass renders frame by frame in the browser for export and carries previewOnly.
export const FFMPEG_NATIVE_FX = new Set([
  'ae-black-white', 'ae-levels', 'ae-photo-filter', 'ae2-chromatic-zoom', 'ae2-edge-glow', 'ae2-film-burn', 'ae2-light-sweep',
  'ae2-mirror-prism', 'ae2-posterize-map', 'ae2-scan-bars', 'ae2-star-burst', 'ae2-vignette-pulse', 'ae2-water-ripple', 'bad-tv',
  'bg-remove-manual', 'black-and-white', 'bloom', 'blue-hour', 'cartoon', 'cc-3d-zoom', 'cc-beat-pulse',
  'cc-cinema-bars', 'cc-clone-echo', 'cc-comic-pop', 'cc-glow-pop', 'cc-mirror-split', 'cc-neon-edge', 'cc-rgb-split',
  'cc-snowfall', 'cc-soft-skin', 'cc-underwater', 'cc-vhs-cam', 'cc-whip-blur', 'chroma-key', 'chromatic',
  'chromatic-aberration', 'clarity', 'comic', 'cool-tone', 'crt', 'deep-glow', 'dr-chromatic-aberration',
  'dr-color-warper', 'dr-dreamy-blur', 'dr-film-look', 'dr-halation', 'dr-light-rays', 'dr-mist', 'dr-prism-blur',
  'dr-soft-glow', 'dream-glow', 'film-grain', 'flip-horizontal', 'flip-vertical', 'frosted-glass', 'gaussian-blur',
  'glitch', 'glitch-slice', 'glitchify', 'glow', 'golden-hour', 'heavy-vignette', 'infrared',
  'invert', 'lens-blur', 'magic-bullet-look', 'mirror', 'mono', 'mosaic', 'negative',
  'neon-glow', 'noir', 'noise', 'oil-paint', 'old-film', 'pixelate', 'posterize',
  'rgb-split', 's-blurmocurves', 's-distortchroma', 's-edge-rays', 's-filmeffect', 's-glow', 's-rainbow',
  's-shake', 's-timeslice', 's-vignette', 's2-comb', 's2-diffuse-glow', 's2-directional-smear', 's2-frosted-glass',
  's2-grain-print', 's2-halftone-grid', 's2-kaleido', 's2-neon-glow', 's2-polar-swirl', 's2-prism', 's_shake',
  'scanlines', 'sepia', 'sharpen', 'soft-focus', 'static-noise', 'teal-orange', 'unsharp-mask',
  'vhs-noise', 'vignette', 'vintage-film', 'warm-tone',
]);

export function effectNeedsBrowserRender(def) {
  if (!def) return false;
  if (def.previewOnly) return true;
  return (typeof def.post === 'function' || typeof def.overlay === 'function') && !FFMPEG_NATIVE_FX.has(def.id);
}

const byId = new Map(EFFECTS.map((e) => [e.id, e]));
export function effectById(id) {
  return byId.get(id) || null;
}

export function defaultParams(def) {
  const params = {};
  if (def && Array.isArray(def.params)) {
    for (const p of def.params) params[p.key] = p.type === 'color' ? (p.def || '#00ff00') : p.def;
  }
  return params;
}
