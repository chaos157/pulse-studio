// Camera / motion effects: shake, handheld wobble, earthquake, impact shake
// and vertigo roll. These transform the whole layer around the frame centre
// with an automatic overscan, so rotated and shaken edges stay filled.
import { P, n, clamp } from './fx-core.js';

const DEG = Math.PI / 180;

const PROFILES = {
  shake: {
    id: 'shake', ampKey: 'amplitude', ampDef: 38, speedDef: 42,
    hzBase: 2.2, hzRange: 9.0, xFactor: 0.05, yFactor: 0.05,
    rotDef: 1.5, rotMax: 6, zoomDef: 4,
  },
  handheld: {
    id: 'handheld', ampKey: 'amount', ampDef: 45, speedDef: 22,
    hzBase: 0.45, hzRange: 1.95, xFactor: 0.035, yFactor: 0.028,
    rotDef: 1.0, rotMax: 4, zoomDef: 3,
  },
  quake: {
    id: 'quake', ampKey: 'magnitude', ampDef: 50, speedDef: 30,
    hzBase: 1.15, hzRange: 5.0, xFactor: 0.042, yFactor: 0.062,
    rotDef: 2.2, rotMax: 6, zoomDef: 5,
  },
  impact: {
    id: 'impact', impact: true, ampKey: 'strength', ampDef: 55,
    xFactor: 0.055, yFactor: 0.065,
    rotDef: 3, rotMax: 6, zoomDef: 4,
  },
  vertigo: {
    id: 'vertigo', ampKey: 'wobble', ampDef: 25, speedDef: 28,
    hzBase: 0.55, hzRange: 1.6, xFactor: 0.016, yFactor: 0.012,
    rotKey: 'roll', rotDef: 3.5, rotMax: 10, zoomDef: 7,
  },
};

function triSignal(ph, a, b, c) {
  return clamp(
    0.55 * Math.sin(ph + a) + 0.30 * Math.sin(ph * 2.17 + b) + 0.15 * Math.sin(ph * 3.63 + c),
    -1, 1,
  );
}

/** Normalized motion at time t: sway, roll and zoom multipliers in roughly [-1, 1]. */
export function motionStateAt(t, p, profileId) {
  const profile = PROFILES[profileId] || PROFILES.shake;
  if (profile.impact) {
    const interval = clamp(n(p, 'interval', 1), 0.25, 4);
    const hitShift = interval * 0.38;
    const phase = ((t + hitShift) % interval + interval) % interval;
    const decayRate = 1.0 + (clamp(n(p, 'decay', 55), 10, 100) / 100) * 3.4;
    const env = Math.exp(-phase * decayRate);
    const freq = clamp(n(p, 'frequency', 9), 2, 18);
    const ph = 2 * Math.PI * freq * phase;
    return {
      sx: triSignal(ph, 0.4, 1.9, 4.2) * env,
      sy: triSignal(ph, 2.1, 5.3, 0.7) * env,
      sr: triSignal(ph, 3.4, 1.1, 5.6) * env,
      zd: 1 + 0.4 * env * Math.sin(ph * 0.5 + 1.0),
    };
  }
  const speed = clamp(n(p, 'speed', profile.speedDef), 0, 100) / 100;
  const hz = profile.hzBase + speed * profile.hzRange;
  const ph = 2 * Math.PI * hz * t;
  if (profile.id === 'vertigo') {
    return {
      sx: 0.6 * Math.sin(ph * 0.63 + 2.4) + 0.4 * Math.sin(ph * 1.71 + 0.2),
      sy: 0.5 * Math.sin(ph * 0.49 + 1.3) + 0.25 * Math.sin(ph * 1.3 + 4.1),
      sr: Math.sin(ph * 0.8 + 0.6) * (0.75 + 0.25 * Math.sin(ph * 0.37 + 1.9)),
      zd: 0.4 + 0.9 * (0.5 + 0.5 * Math.sin(ph * 1.12 + 0.9)),
    };
  }
  const sz = clamp(0.60 * Math.sin(ph * 1.29 + 0.9) + 0.40 * Math.sin(ph * 2.53 + 4.6), -1, 1);
  return {
    sx: triSignal(ph, 0.4, 1.9, 4.2),
    sy: triSignal(ph, 2.1, 5.3, 0.7),
    sr: triSignal(ph, 3.4, 1.1, 5.6),
    zd: 1 + 0.35 * sz,
  };
}

/** Canvas transform for a motion effect: shift in pixels, clockwise roll, zoom. */
export function motionTransformAt(profileId, p, t, w, h) {
  const profile = PROFILES[profileId] || PROFILES.shake;
  const amp = clamp(n(p, profile.ampKey, profile.ampDef), 0, 100) / 100;
  const rotMax = clamp(n(p, profile.rotKey || 'rotation', profile.rotDef), 0, profile.rotMax);
  const zoomFrac = clamp(n(p, 'zoom', profile.zoomDef), 0, 25) / 100;
  const xAmp = amp * profile.xFactor * w;
  const yAmp = amp * profile.yFactor * h;
  const rotRad = rotMax * DEG;
  const moving = amp > 0.001 || rotMax > 0.001;
  if (!moving && zoomFrac <= 0.0001) return { active: false, dx: 0, dy: 0, angle: 0, zoom: 1 };

  // Extra overscan for swing + rotation so frame borders never go empty.
  const sinR = Math.abs(Math.sin(rotRad));
  const cosR = 1 - Math.cos(rotRad);
  const needX = (2 * xAmp + sinR * h + cosR * w) / Math.max(1, w);
  const needY = (2 * yAmp + sinR * w + cosR * h) / Math.max(1, h);
  const cover = moving ? Math.max(needX, needY) + 0.012 : 0;
  const sd = motionStateAt(t, p, profileId);
  return {
    active: true,
    dx: sd.sx * xAmp,
    dy: sd.sy * yAmp,
    angle: sd.sr * rotRad,
    zoom: Math.max(0.2, 1 + zoomFrac * sd.zd + cover),
  };
}

const motionFor = (id) => (p, t, meta) => motionTransformAt(id, p, t, meta.w, meta.h);

export const MOTION_EFFECTS = [
  {
    id: 'transform', name: 'Transform', cat: 'motion',
    desc: 'Plain transform with the same controls as the Properties tab — position, scale, rotation, opacity and blur — plus skew intensity and skew direction. Neutral defaults leave the clip unchanged.',
    params: [
      P('x', 'Position X', -100, 100, 0, 0.5, '%'),
      P('y', 'Position Y', -100, 100, 0, 0.5, '%'),
      P('scale', 'Scale', 10, 300, 100, 0.5, '%'),
      P('rotation', 'Rotation', -360, 360, 0, 0.5, '°'),
      P('opacity', 'Opacity', 0, 100, 100, 1, '%'),
      P('blur', 'Blur', 0, 100, 0, 1, ''),
      P('skew', 'Skew Intensity', -100, 100, 0, 1, '%'),
      P('skewDirection', 'Skew Direction', -180, 180, 0, 1, '°'),
    ],
  },
  {
    id: 'shake', name: 'Camera Shake', cat: 'motion',
    desc: 'Organic camera shake with sway, roll and a zoom pulse. Auto-zooms slightly to keep edges filled.',
    params: [
      P('amplitude', 'Amplitude', 0, 100, 38, 1, '%'),
      P('speed', 'Shake Speed', 0, 100, 42, 1, ''),
      P('rotation', 'Roll Amount', 0, 6, 1.5, 0.1, '°'),
      P('zoom', 'Extra Zoom', 0, 25, 4, 1, '%'),
    ],
    motion: motionFor('shake'),
  },
  {
    id: 'handheld-wobble', name: 'Handheld Wobble', cat: 'motion',
    desc: 'Slow, natural handheld camera drift and breathing zoom for a documentary feel.',
    params: [
      P('amount', 'Amount', 0, 100, 45, 1, '%'),
      P('speed', 'Drift Speed', 0, 100, 22, 1, ''),
      P('rotation', 'Roll Amount', 0, 4, 1.0, 0.1, '°'),
      P('zoom', 'Extra Zoom', 0, 25, 3, 1, '%'),
    ],
    motion: motionFor('handheld'),
  },
  {
    id: 'earthquake', name: 'Earthquake', cat: 'motion',
    desc: 'Heavy, low-frequency camera quake with strong vertical jolts and tilted frames.',
    params: [
      P('magnitude', 'Magnitude', 0, 100, 50, 1, '%'),
      P('speed', 'Quake Speed', 0, 100, 30, 1, ''),
      P('rotation', 'Roll Amount', 0, 6, 2.2, 0.1, '°'),
      P('zoom', 'Extra Zoom', 0, 25, 5, 1, '%'),
    ],
    motion: motionFor('quake'),
  },
  {
    id: 'impact-shake', name: 'Impact Shake', cat: 'motion',
    desc: 'Recurring camera hits with a sharp jolt and a quick decay, like action trailer impacts.',
    params: [
      P('strength', 'Strength', 0, 100, 55, 1, '%'),
      P('interval', 'Hit Interval', 0.25, 3, 1.0, 0.05, 's'),
      P('frequency', 'Jolt Frequency', 2, 18, 9, 0.5, 'Hz'),
      P('decay', 'Decay Speed', 10, 100, 55, 1, '%'),
      P('rotation', 'Roll Amount', 0, 6, 3, 0.1, '°'),
      P('zoom', 'Extra Zoom', 0, 25, 4, 1, '%'),
    ],
    motion: motionFor('impact'),
  },
  {
    id: 'vertigo-roll', name: 'Vertigo Roll', cat: 'motion',
    desc: 'Smooth dutch roll with a breathing zoom pulse and gentle sideways sway.',
    params: [
      P('roll', 'Roll Angle', 0, 10, 3.5, 0.1, '°'),
      P('zoom', 'Zoom Pulse', 0, 25, 7, 1, '%'),
      P('speed', 'Roll Speed', 0, 100, 28, 1, ''),
      P('wobble', 'Side Sway', 0, 100, 25, 1, '%'),
    ],
    motion: motionFor('vertigo'),
  },
];
