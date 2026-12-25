// Premade animation library. Each definition produces keyframes for clip
// properties; applying one writes those keyframes with the animation's id so
// they can be edited, dragged, re-eased or removed as a group.

export const ANIMATION_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'in', label: 'In' },
  { id: 'out', label: 'Out' },
  { id: 'loop', label: 'Loop' },
  { id: 'combo', label: 'Combo' },
  { id: 'text', label: 'Text' },
];

export const EASES = {
  linear: { name: 'Linear', points: [0, 0, 1, 1] },
  ease: { name: 'Ease', points: [0.25, 0.1, 0.25, 1] },
  easeIn: { name: 'Ease In', points: [0.55, 0, 1, 0.45] },
  easeOut: { name: 'Ease Out', points: [0.16, 1, 0.3, 1] },
  easeInOut: { name: 'Ease In Out', points: [0.45, 0, 0.55, 1] },
  backOut: { name: 'Back Out', points: [0.34, 1.56, 0.64, 1] },
  backIn: { name: 'Back In', points: [0.36, 0, 0.66, -0.56] },
  snap: { name: 'Snap', points: [0.7, 0, 0.84, 0] },
};

const r4 = (v) => Math.round(v * 10000) / 10000;
// Keyframe paths are stored with their namespace (props.*, color.*, fx.*).
// Animation definitions use the short property names, so normalize them here.
const K = (path, t, value, ease = EASES.easeInOut) => ({
  path: path.includes('.') ? path : `props.${path}`,
  t: r4(Math.max(0, t)),
  value,
  ease: ease.points,
  easeName: ease.name,
});
const win = (d) => Math.max(0.12, Math.min(0.7, d * 0.45));

const inAnim = (id, name, desc, fn) => ({ id, name, cat: 'in', desc, build: (d) => fn(win(d), d) });
const outAnim = (id, name, desc, fn) => ({ id, name, cat: 'out', desc, build: (d) => fn(win(d), d) });

function slideKeys(axis, from, w, ease, fade = true) {
  const keys = [K(axis, 0, from, ease), K(axis, w, 0, ease)];
  if (fade) keys.push(K('opacity', 0, 0, ease), K('opacity', Math.min(w * 0.7, 0.25), 100, EASES.easeOut));
  return keys;
}

function loopKeys(path, base, amp, d, steps = 4, ease = EASES.easeInOut) {
  const keys = [];
  for (let i = 0; i <= steps; i++) {
    const ph = (i / steps) * Math.PI * 2;
    keys.push(K(path, (i / steps) * d, r4(base + Math.sin(ph) * amp), ease));
  }
  return keys;
}

export const ANIMATIONS = [
  // ---------- In ----------
  inAnim('fade-in', 'Fade In', 'Smoothly fades the clip up from transparent.', (w) => [K('opacity', 0, 0, EASES.easeOut), K('opacity', w, 100, EASES.linear)]),
  inAnim('zoom-in', 'Zoom In', 'Starts small and pushes smoothly into full frame.', (w) => [K('scale', 0, 58, EASES.easeOut), K('scale', w, 100, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(w * 0.6, 0.25), 100, EASES.linear)]),
  inAnim('zoom-out', 'Zoom Out In', 'Starts oversized and settles back to full frame.', (w) => [K('scale', 0, 142, EASES.easeOut), K('scale', w, 100, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(w * 0.55, 0.22), 100, EASES.linear)]),
  inAnim('slide-in-left', 'Slide In Left', 'Glides in from the left edge with a fade.', (w) => slideKeys('props.x', -42, w, EASES.easeOut)),
  inAnim('slide-in-right', 'Slide In Right', 'Glides in from the right edge with a fade.', (w) => slideKeys('props.x', 42, w, EASES.easeOut)),
  inAnim('slide-in-top', 'Slide In Top', 'Drops in from above the frame.', (w) => slideKeys('props.y', -38, w, EASES.easeOut)),
  inAnim('slide-in-bottom', 'Slide In Bottom', 'Rises in from below the frame.', (w) => slideKeys('props.y', 38, w, EASES.easeOut)),
  inAnim('pop-in', 'Pop In', 'Springy overshoot scaling up from the center.', (w) => [K('scale', 0, 35, EASES.backOut), K('scale', w, 100, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(w * 0.4, 0.18), 100, EASES.linear)]),
  inAnim('bounce-in', 'Bounce In', 'Bounces down into place with a soft landing.', (w) => [K('props.y', 0, -45, EASES.easeOut), K('props.y', w * 0.48, 4, EASES.easeInOut), K('props.y', w * 0.72, -2.5, EASES.easeInOut), K('props.y', w, 0, EASES.easeInOut), K('opacity', 0, 0, EASES.easeOut), K('opacity', w * 0.35, 100, EASES.linear)]),
  inAnim('spin-in', 'Spin In', 'Twirls into frame from a rotated, scaled-down state.', (w) => [K('rotation', 0, -180, EASES.easeOut), K('rotation', w, 0, EASES.linear), K('scale', 0, 45, EASES.easeOut), K('scale', w, 100, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', w * 0.45, 100, EASES.linear)]),
  inAnim('drop-in', 'Drop In', 'Drops from above and squashes gently into place.', (w) => [K('props.y', 0, -70, EASES.easeIn), K('props.y', w * 0.62, 6, EASES.easeOut), K('props.y', w, 0, EASES.easeInOut), K('scale', 0, 100, EASES.linear), K('scale', w * 0.62, 96, EASES.easeOut), K('scale', w, 100, EASES.easeInOut)]),
  inAnim('roll-in', 'Roll In', 'Tumbles in diagonally with a playful rotation.', (w) => [K('rotation', 0, -32, EASES.easeOut), K('rotation', w, 0, EASES.linear), K('props.x', 0, -38, EASES.easeOut), K('props.x', w, 0, EASES.linear), K('props.y', 0, 28, EASES.easeOut), K('props.y', w, 0, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', w * 0.5, 100, EASES.linear)]),
  inAnim('blur-in', 'Blur In', 'Racks from heavy defocus into crystal clarity.', (w) => [K('props.blur', 0, 28, EASES.easeOut), K('props.blur', w, 0, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', w * 0.5, 100, EASES.linear), K('scale', 0, 106, EASES.easeOut), K('scale', w, 100, EASES.linear)]),
  inAnim('swing-in', 'Swing In', 'Swings in like a sign hanging from the top edge.', (w) => [K('rotation', 0, 18, EASES.easeOut), K('rotation', w * 0.55, -7, EASES.easeInOut), K('rotation', w, 0, EASES.easeInOut), K('props.y', 0, -22, EASES.easeOut), K('props.y', w, 0, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', w * 0.4, 100, EASES.linear)]),
  inAnim('rise-in', 'Rise In', 'Floats upward into frame with a soft scale-up.', (w) => [K('props.y', 0, 26, EASES.easeOut), K('props.y', w, 0, EASES.linear), K('scale', 0, 90, EASES.easeOut), K('scale', w, 100, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', w * 0.65, 100, EASES.linear)]),
  inAnim('whip-in', 'Whip In', 'Fast, blurred slide that snaps sharply into place.', (w) => [K('props.x', 0, 78, EASES.snap), K('props.x', w, 0, EASES.linear), K('props.blur', 0, 22, EASES.snap), K('props.blur', w, 0, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', w * 0.3, 100, EASES.linear)]),

  // ---------- Out ----------
  outAnim('fade-out', 'Fade Out', 'Gently fades the clip away at the end.', (w, d) => [K('opacity', d - w, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('zoom-out-end', 'Zoom Away', 'Pushes past the camera and fades out.', (w, d) => [K('scale', d - w, 100, EASES.easeIn), K('scale', d, 138, EASES.linear), K('opacity', d - w * 0.75, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('zoom-in-end', 'Shrink Out', 'Shrinks inward as it fades out.', (w, d) => [K('scale', d - w, 100, EASES.easeIn), K('scale', d, 62, EASES.linear), K('opacity', d - w * 0.8, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('slide-out-left', 'Slide Out Left', 'Slides off the left edge while fading.', (w, d) => [K('props.x', d - w, 0, EASES.easeIn), K('props.x', d, -42, EASES.linear), K('opacity', d - w * 0.65, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('slide-out-right', 'Slide Out Right', 'Slides off the right edge while fading.', (w, d) => [K('props.x', d - w, 0, EASES.easeIn), K('props.x', d, 42, EASES.linear), K('opacity', d - w * 0.65, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('slide-out-top', 'Slide Out Top', 'Floats off the top of the frame.', (w, d) => [K('props.y', d - w, 0, EASES.easeIn), K('props.y', d, -38, EASES.linear), K('opacity', d - w * 0.65, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('slide-out-bottom', 'Slide Out Bottom', 'Drops off the bottom of the frame.', (w, d) => [K('props.y', d - w, 0, EASES.easeIn), K('props.y', d, 38, EASES.linear), K('opacity', d - w * 0.65, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('pop-out', 'Pop Out', 'Briefly swells, then snaps away to nothing.', (w, d) => [K('scale', d - w, 100, EASES.easeOut), K('scale', d - w * 0.4, 108, EASES.easeIn), K('scale', d, 20, EASES.linear), K('opacity', d - w * 0.55, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('spin-out', 'Spin Out', 'Spins and shrinks away.', (w, d) => [K('rotation', d - w, 0, EASES.easeIn), K('rotation', d, 160, EASES.linear), K('scale', d - w, 100, EASES.easeIn), K('scale', d, 35, EASES.linear), K('opacity', d - w * 0.7, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('blur-out', 'Blur Out', 'Melts into heavy defocus and disappears.', (w, d) => [K('props.blur', d - w, 0, EASES.easeIn), K('props.blur', d, 26, EASES.linear), K('opacity', d - w * 0.8, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear), K('scale', d - w, 100, EASES.easeIn), K('scale', d, 106, EASES.linear)]),
  outAnim('sink-out', 'Sink Out', 'Sinks below the frame with a gentle fade.', (w, d) => [K('props.y', d - w, 0, EASES.easeIn), K('props.y', d, 34, EASES.easeInOut), K('scale', d - w, 100, EASES.easeIn), K('scale', d, 92, EASES.linear), K('opacity', d - w * 0.7, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),
  outAnim('swing-out', 'Swing Out', 'Swings away sideways as it leaves.', (w, d) => [K('rotation', d - w, 0, EASES.easeIn), K('rotation', d, -20, EASES.linear), K('props.x', d - w, 0, EASES.easeIn), K('props.x', d, -30, EASES.linear), K('opacity', d - w * 0.65, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]),

  // ---------- Loop ----------
  { id: 'pulse', name: 'Pulse', cat: 'loop', desc: 'Slow, steady zoom pulse that keeps energy alive.', build: (d) => [...loopKeys('scale', 100, 5, d, 4), ...loopKeys('opacity', 100, 0, d, 4)] },
  { id: 'float', name: 'Float', cat: 'loop', desc: 'Gently bobs the clip up and down.', build: (d) => loopKeys('props.y', 0, 3.2, d, 4) },
  { id: 'breathe', name: 'Breathe', cat: 'loop', desc: 'Organic breathing zoom with a soft opacity swell.', build: (d) => [...loopKeys('scale', 100, 4, d, 4, EASES.easeInOut), ...loopKeys('opacity', 100, -4, d, 4)] },
  { id: 'wobble', name: 'Wobble', cat: 'loop', desc: 'Playful rocking rotation that never quite settles.', build: (d) => loopKeys('rotation', 0, 4.5, d, 4) },
  { id: 'shake', name: 'Shake', cat: 'loop', desc: 'Quick handheld-style shake on both axes.', build: (d) => [...loopKeys('props.x', 0, 1.8, d, 8, EASES.linear), ...loopKeys('props.y', 0, 1.5, d, 6, EASES.linear)] },
  { id: 'sway', name: 'Sway', cat: 'loop', desc: 'Slow pendulum sway with a touch of rotation.', build: (d) => [...loopKeys('props.x', 0, 3.5, d, 4, EASES.easeInOut), ...loopKeys('rotation', 0, 1.8, d, 4, EASES.easeInOut)] },
  { id: 'heartbeat', name: 'Heartbeat', cat: 'loop', desc: 'Double-thump scale pulse like a heartbeat.', build: (d) => { const k = []; for (let c = 0; c < 2; c++) { const b = (c / 2) * d; k.push(K('scale', b, 100, EASES.easeOut), K('scale', b + d * 0.07, 107, EASES.easeIn), K('scale', b + d * 0.14, 100, EASES.easeOut), K('scale', b + d * 0.2, 104, EASES.easeIn), K('scale', b + d * 0.28, 100, EASES.easeInOut), K('scale', b + d * 0.36, 100, EASES.linear), K('scale', b + d * 0.5, 100, EASES.linear)); } return k; } },
  { id: 'orbit', name: 'Orbit', cat: 'loop', desc: 'Circles the clip around its anchor in a smooth loop.', build: (d) => { const k = []; for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI * 2; k.push(K('props.x', (i / 8) * d, r4(Math.cos(a) * 4 - 4), EASES.linear)); k.push(K('props.y', (i / 8) * d, r4(Math.sin(a) * 4), EASES.linear)); } return k; } },
  { id: 'rubber', name: 'Rubber', cat: 'loop', desc: 'Squash-and-stretch elastic pulse.', build: (d) => { const k = []; for (let i = 0; i <= 6; i++) { k.push(K('scale', (i / 6) * d, i % 2 ? 106 : 94, EASES.easeInOut)); } k.push(K('scale', d, 100, EASES.easeInOut)); return k; } },
  { id: 'jitter', name: 'Jitter', cat: 'loop', desc: 'Nervous, rapid micro-movements for energetic edits.', build: (d) => { const k = []; const n = 14; for (let i = 0; i <= n; i++) { const t = (i / n) * d; k.push(K('props.x', t, r4((hashLoop(i, 1.3) - 0.5) * 2.2), EASES.linear), K('props.y', t, r4((hashLoop(i, 4.7) - 0.5) * 2.0), EASES.linear), K('rotation', t, r4((hashLoop(i, 8.1) - 0.5) * 1.6), EASES.linear)); } k.push(K('props.x', d, 0, EASES.linear), K('props.y', d, 0, EASES.linear), K('rotation', d, 0, EASES.linear)); return k; } },
  { id: 'slow-spin', name: 'Slow Spin', cat: 'loop', desc: 'Endless-feeling slow rotation that returns seamlessly.', build: (d) => [K('rotation', 0, 0, EASES.linear), K('rotation', d * 0.5, 2.2, EASES.easeInOut), K('rotation', d, 0, EASES.easeInOut)] },
  { id: 'zoom-breathe', name: 'Zoom Breathe', cat: 'loop', desc: 'Drifts closer while swaying gently from side to side.', build: (d) => [...loopKeys('scale', 105, 5, d, 4, EASES.easeInOut), ...loopKeys('props.x', 0, 2.2, d, 4, EASES.easeInOut)] },

  // ---------- Combo ----------
  { id: 'ken-burns', name: 'Ken Burns', cat: 'combo', desc: 'Classic documentary push-in with a slow diagonal drift.', build: (d) => [K('scale', 0, 100, EASES.easeInOut), K('scale', d, 116, EASES.linear), K('props.x', 0, -2.5, EASES.easeInOut), K('props.x', d, 2.5, EASES.linear), K('props.y', 0, 1.5, EASES.easeInOut), K('props.y', d, -1.5, EASES.linear)] },
  { id: 'ken-burns-out', name: 'Ken Burns Out', cat: 'combo', desc: 'Starts close on the subject and slowly pulls back.', build: (d) => [K('scale', 0, 118, EASES.easeInOut), K('scale', d, 100, EASES.linear), K('props.x', 0, 2.5, EASES.easeInOut), K('props.x', d, -2, EASES.linear), K('props.y', 0, -1.5, EASES.easeInOut), K('props.y', d, 1, EASES.linear)] },
  { id: 'punch-in', name: 'Punch In', cat: 'combo', desc: 'Snappy push-in that settles with a confident overshoot.', build: (d) => [K('scale', 0, 100, EASES.easeOut), K('scale', Math.min(0.3, d * 0.25), 112, EASES.easeInOut), K('scale', Math.min(0.55, d * 0.4), 108, EASES.linear), K('scale', d, 108, EASES.linear)] },
  { id: 'drift-zoom', name: 'Drift Zoom', cat: 'combo', desc: 'Continuous zoom with a sideways camera drift.', build: (d) => [K('scale', 0, 104, EASES.linear), K('scale', d, 122, EASES.linear), K('props.x', 0, -3, EASES.linear), K('props.x', d, 3, EASES.linear), K('rotation', 0, -0.6, EASES.linear), K('rotation', d, 0.6, EASES.linear)] },
  { id: 'handheld', name: 'Handheld Camera', cat: 'combo', desc: 'Organic operator drift with subtle tilt and zoom.', build: (d) => { const k = []; const n = 10; for (let i = 0; i <= n; i++) { const t = (i / n) * d; k.push(K('props.x', t, r4(Math.sin(i * 1.1) * 1.3 + (hashLoop(i, 2.1) - 0.5) * 0.7), EASES.easeInOut), K('props.y', t, r4(Math.cos(i * 0.9) * 1.1 + (hashLoop(i, 5.3) - 0.5) * 0.5), EASES.easeInOut), K('rotation', t, r4(Math.sin(i * 0.8 + 0.4) * 0.7), EASES.easeInOut)); } k.push(K('scale', 0, 101, EASES.easeInOut), K('scale', d, 104, EASES.easeInOut)); return k; } },
  { id: 'bounce-drop', name: 'Bounce Drop', cat: 'combo', desc: 'Drops in, bounces, then holds with a slow drift.', build: (d) => { const w = Math.min(0.9, d * 0.5); return [K('props.y', 0, -48, EASES.easeIn), K('props.y', w * 0.5, 5, EASES.easeOut), K('props.y', w * 0.72, -3, EASES.easeInOut), K('props.y', w * 0.88, 1.5, EASES.easeInOut), K('props.y', w, 0, EASES.easeInOut), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(0.2, w * 0.3), 100, EASES.linear), K('scale', 0, 104, EASES.easeIn), K('scale', w * 0.5, 98, EASES.easeOut), K('scale', w, 100, EASES.easeInOut), K('scale', d, 103, EASES.linear)]; } },
  { id: 'elastic-pop', name: 'Elastic Pop', cat: 'combo', desc: 'Pops in with springs, pulses, and settles with a gentle fade.', build: (d) => { const w = Math.min(0.85, d * 0.5); return [K('scale', 0, 30, EASES.backOut), K('scale', w, 100, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(0.15, w * 0.3), 100, EASES.linear), K('scale', w + (d - w) * 0.5, 102, EASES.easeInOut), K('scale', d, 104, EASES.linear), K('opacity', d, 100, EASES.linear)]; } },
  { id: 'reveal-combo', name: 'Reveal Combo', cat: 'combo', desc: 'Slides and zooms in, holds, then glides away at the end.', build: (d) => { const wi = Math.min(0.6, d * 0.3); const wo = Math.min(0.6, d * 0.3); return [...slideKeys('props.x', -36, wi, EASES.easeOut), ...loopKeys('props.y', 0, 1.2, d, 4), K('scale', 0, 106, EASES.easeOut), K('scale', wi, 100, EASES.linear), K('scale', d - wo, 102, EASES.linear), K('scale', d, 112, EASES.easeIn), K('opacity', d - wo * 0.72, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]; } },
  { id: 'cinematic-push', name: 'Cinematic Push', cat: 'combo', desc: 'Letterbox-ready slow push with a warm drift and fade out.', build: (d) => { const w = Math.min(0.7, d * 0.35); return [K('scale', 0, 102, EASES.easeInOut), K('scale', d, 114, EASES.linear), K('props.y', 0, -1.5, EASES.easeInOut), K('props.y', d, 1.5, EASES.linear), K('opacity', d - w, 100, EASES.easeIn), K('opacity', d, 0, EASES.linear)]; } },
  { id: 'wobble-combo', name: 'Groove', cat: 'combo', desc: 'Slides in, keeps grooving in a loop, and spins out.', build: (d) => { const wi = Math.min(0.5, d * 0.25); return [...slideKeys('props.x', 34, wi, EASES.easeOut), ...loopKeys('rotation', 0, 3.2, d, 8, EASES.easeInOut), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(wi * 0.6, 0.2), 100, EASES.linear)]; } },

  // ---------- Text (After Effects style) ----------
  { id: 'text-slow-fade-on', name: 'Slow Fade On', cat: 'text', desc: 'A long, gentle opacity fade from black to full text. Great for titles.', build: (d) => { const f = Math.max(0.5, Math.min(d * 0.72, 2.6)); return [K('opacity', 0, 0, EASES.easeInOut), K('opacity', f, 100, EASES.linear)]; } },
  { id: 'text-fade-out-slow', name: 'Fade Out Slow', cat: 'text', desc: 'Holds the title, then dissolves it away slowly at the end.', build: (d) => { const s = Math.min(d * 0.35, d - Math.max(0.5, Math.min(d * 0.62, 2.4))); return [K('opacity', 0, 100, EASES.linear), K('opacity', s, 100, EASES.easeInOut), K('opacity', d, 0, EASES.linear)]; } },
  { id: 'text-fade-up-words', name: 'Fade Up Words', cat: 'text', textMode: 'words-up', desc: 'Reveals the copy word by word, each word fading up with a soft stagger.', build: () => [] },
  { id: 'text-fade-on-words', name: 'Fade On Words', cat: 'text', textMode: 'words-fade', desc: 'Soft word-by-word dissolve in place, like a kinetic typography reveal.', build: () => [] },
  { id: 'text-increase-tracking', name: 'Increase Tracking', cat: 'text', desc: 'Starts tight and animates letter spacing wider for an airy title settle.', build: (d) => [K('letterSpacing', 0, 0, EASES.easeOut), K('letterSpacing', d, 34, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(0.35, d * 0.2), 100, EASES.linear)] },
  { id: 'text-decrease-tracking', name: 'Decrease Tracking', cat: 'text', desc: 'Letters drift closer together as the title resolves.', build: (d) => [K('letterSpacing', 0, 32, EASES.easeOut), K('letterSpacing', d, 0, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(0.35, d * 0.2), 100, EASES.linear)] },
  { id: 'text-typewriter', name: 'Typewriter', cat: 'text', textMode: 'typewriter', desc: 'Types the text out character by character, then holds.', build: () => [] },
  { id: 'text-blur-focus', name: 'Blur Focus In', cat: 'text', desc: 'Racks the title from soft defocus into sharp focus.', build: (d) => { const f = Math.max(0.35, Math.min(d * 0.45, 1.2)); return [K('props.blur', 0, 24, EASES.easeOut), K('props.blur', f, 0, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(f * 0.7, 0.45), 100, EASES.linear)]; } },
  { id: 'text-fade-up', name: 'Fade Up', cat: 'text', desc: 'Whole title rises gently into place while fading up.', build: (d) => { const f = Math.max(0.35, Math.min(d * 0.42, 1.1)); return [K('props.y', 0, 6, EASES.easeOut), K('props.y', f, 0, EASES.linear), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(f * 0.8, 0.5), 100, EASES.linear)]; } },
  { id: 'text-drop-in', name: 'Drop In', cat: 'text', desc: 'Title drops in from above with a soft bounce and fade.', build: (d) => { const f = Math.min(Math.max(0.4, d * 0.4), 0.95); return [K('props.y', 0, -14, EASES.easeIn), K('props.y', f * 0.62, 2.2, EASES.easeOut), K('props.y', f * 0.82, -0.8, EASES.easeInOut), K('props.y', f, 0, EASES.easeInOut), K('opacity', 0, 0, EASES.easeOut), K('opacity', Math.min(f * 0.35, 0.3), 100, EASES.linear)]; } },
  { id: 'text-push-up-words', name: 'Rise Words', cat: 'text', textMode: 'words-up', desc: 'Per-word rise and fade with a flowing diagonal stagger.', build: () => [] },
  // ---------- Reference-style kinetic typography (dark-cinematic edit look) ----------
  { id: 'text-kinetic-stack', name: 'Kinetic Stack Lines', cat: 'text', textMode: 'stack', desc: 'Lines reveal one after another with blur-to-sharp, lift and soft bloom. Wrap words in *stars* for the red accent colour.', build: () => [] },
  { id: 'text-editorial-stack', name: 'Editorial Stack (Dim Old Lines)', cat: 'text', textMode: 'editorial', desc: 'Stacked centered lines where each new line lights up and older lines fade back. Use *stars* for accent words.', build: () => [] },
  { id: 'text-word-build', name: 'Word Build Pop', cat: 'text', textMode: 'build', desc: 'Words pop in one at a time and stay visible, building the full phrase like a lyric edit. *Stars* mark accent words.', build: () => [] },
  { id: 'text-glitch-swap', name: 'Glitch Phrase Swap', cat: 'text', textMode: 'phrases', desc: 'Separate phrases with | (e.g. THE GOOD GUY|NOT ANYMORE). Each phrase swaps in with RGB split, jitter and bloom.', build: () => [] },
  { id: 'text-word-swap', name: 'Word Slot Swap', cat: 'text', textMode: 'word-swap', desc: 'Phrases separated by | swap in the same spot with a clean slide, blur and glow.', build: () => [] },
  { id: 'text-scramble-decode', name: 'Scramble Decode', cat: 'text', textMode: 'decode', desc: 'Characters decode left to right from red random glyphs into crisp white text.', build: () => [] },
  { id: 'text-glow-breathe', name: 'Bloom Glow Breathe', cat: 'text', textMode: 'glow', desc: 'Soft white bloom that breathes in and out with a gentle focus-in and zoom.', build: () => [] },
  { id: 'text-flicker-on', name: 'Neon Flicker On', cat: 'text', textMode: 'flicker', desc: 'Neon-style flicker on with pulsing coloured glow, then steadies with a light buzz.', build: () => [] },
  { id: 'text-rgb-split', name: 'RGB Split Glitch', cat: 'text', textMode: 'chroma', desc: 'Red and cyan channels split apart in bursts with random horizontal jitter.', build: () => [] },
  { id: 'text-ghost-echo', name: 'Echo Ghost Trail', cat: 'text', textMode: 'ghost', desc: 'Cyan afterimages trail behind the title with a red fringe for a dreamy glitch echo.', build: () => [] },
  { id: 'text-wave-glow', name: 'Wave Glow Letters', cat: 'text', textMode: 'wave', desc: 'Every letter rides a sine wave with lime neon bloom (uses the Accent Colour for the glow).', build: () => [] },
  { id: 'text-slam-lines', name: 'Slam Impact Lines', cat: 'text', textMode: 'slam', desc: 'Lines stamp in one after another from oversized to sharp with a quick impact shake.', build: () => [] },
  { id: 'text-line-mask-rise', name: 'Line Mask Rise', cat: 'text', textMode: 'mask', desc: 'Every line slides up from behind an invisible mask, one after another.', build: () => [] },
  { id: 'text-tracking-words', name: 'Tracking In Words', cat: 'text', textMode: 'tracking', desc: 'Words arrive from wide letter spacing and settle into tight tracking, one at a time.', build: () => [] },
  { id: 'text-letter-pop', name: 'Letter Pop', cat: 'text', textMode: 'letter-pop', desc: 'Every letter bounces in from small to full size in quick sequence with soft bloom.', build: () => [] },
  { id: 'text-karaoke-fill', name: 'Karaoke Fill', cat: 'text', textMode: 'karaoke', desc: 'All words sit dim, then light up one by one with a small pop as the phrase is read.', build: () => [] },
];

function hashLoop(i, seed) {
  const x = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const byId = new Map(ANIMATIONS.map((a) => [a.id, a]));
export function animationById(id) {
  return byId.get(id) || null;
}
