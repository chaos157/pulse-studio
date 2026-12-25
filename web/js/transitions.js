import { P, n, clamp, hash, heartPath } from './fx-core.js';

export const TRANSITION_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'basic', label: 'Basic' },
  { id: 'motion', label: 'Motion' },
  { id: 'blur', label: 'Blur' },
  { id: 'shape', label: 'Shape & Mask' },
  { id: 'light', label: 'Light' },
  { id: 'glitch', label: 'Glitch' },
  { id: 'stylized', label: 'Stylized' },
];

const sm = (p) => p * p * (3 - 2 * p);
const travel = (params) => clamp(n(params, 'travel', 100) / 100, 0.1, 1.4);
const T = (travelParam = true) => (travelParam ? [P('travel', 'Travel', 20, 100, 100, 1, '%')] : []);

let noiseTile = null;
function noiseCanvas() {
  if (!noiseTile) {
    noiseTile = document.createElement('canvas');
    noiseTile.width = 160;
    noiseTile.height = 90;
  }
  const c = noiseTile.getContext('2d');
  const img = c.createImageData(160, 90);
  const seed = Math.floor(Math.random() * 10000);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = hash(i * 0.137 + seed) * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  return noiseTile;
}

function clipped(ctx, path) {
  ctx.save();
  ctx.beginPath();
  path();
  ctx.clip();
  ctx.restore();
}

function drawClippedB(ctx, B, w, h, clipFn) {
  ctx.save();
  ctx.beginPath();
  clipFn(ctx);
  ctx.clip();
  ctx.drawImage(B, 0, 0, w, h);
  ctx.restore();
}

function slide(ctx, A, B, w, h, p, dir, push, params) {
  const m = sm(p) * travel(params);
  const dx = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
  const dy = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
  if (push) {
    ctx.drawImage(A, dx * m * w, dy * m * h, w, h);
    ctx.drawImage(B, dx * (m - 1) * w, dy * (m - 1) * h, w, h);
  } else {
    ctx.drawImage(A, 0, 0, w, h);
    ctx.drawImage(B, dx * (m - 1) * w, dy * (m - 1) * h, w, h);
  }
}

function zoomMix(ctx, A, B, w, h, p, mode, params) {
  const m = travel(params);
  const e = sm(p);
  ctx.save();
  ctx.fillStyle = '#07090d';
  ctx.fillRect(0, 0, w, h);
  const sa = mode === 'in' ? 1 + e * 0.45 * m : 1 - e * 0.25 * m;
  const sb = mode === 'in' ? 0.72 + e * 0.28 : 1.35 - e * 0.35 * m;
  ctx.save();
  ctx.globalAlpha = 1 - e;
  ctx.translate(w / 2, h / 2);
  ctx.scale(sa, sa);
  ctx.drawImage(A, -w / 2, -h / 2, w, h);
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = e;
  ctx.translate(w / 2, h / 2);
  ctx.scale(sb, sb);
  ctx.rotate((1 - e) * 0.08 * (mode === 'in' ? 1 : -1));
  ctx.drawImage(B, -w / 2, -h / 2, w, h);
  ctx.restore();
  ctx.restore();
}

function lightBurst(ctx, w, h, p, stops, cx = w / 2, cy = h / 2, maxK = 0.85) {
  const a = Math.sin(Math.PI * p);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(w, h) * maxK);
  for (const [pos, color] of stops) g.addColorStop(pos, color.replace('$A', (a).toFixed(3)));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function makeTransition(id, name, cat, desc, render, params = []) {
  return { id, name, cat, desc, render, params };
}

export const TRANSITIONS = [
  // ---------- Basic ----------
  makeTransition('fade', 'Cross Fade', 'basic', 'Smoothly blends one clip into the next.', (ctx, A, B, w, h, p) => {
    ctx.drawImage(A, 0, 0, w, h);
    ctx.save(); ctx.globalAlpha = sm(p); ctx.drawImage(B, 0, 0, w, h); ctx.restore();
  }),
  makeTransition('dissolve', 'Film Dissolve', 'basic', 'Classic optical dissolve with a soft flash in the middle.', (ctx, A, B, w, h, p) => {
    ctx.drawImage(A, 0, 0, w, h);
    const e = sm(p);
    ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = `rgba(255,244,224,${(Math.sin(Math.PI * p) * 0.14).toFixed(3)})`; ctx.fillRect(0, 0, w, h); ctx.restore();
  }),
  makeTransition('dip-black', 'Dip to Black', 'basic', 'Fades down to black and back up in the new clip.', (ctx, A, B, w, h, p) => {
    if (p < 0.5) { ctx.drawImage(A, 0, 0, w, h); ctx.fillStyle = `rgba(0,0,0,${(p * 2).toFixed(3)})`; }
    else { ctx.drawImage(B, 0, 0, w, h); ctx.fillStyle = `rgba(0,0,0,${((1 - p) * 2).toFixed(3)})`; }
    ctx.fillRect(0, 0, w, h);
  }),
  makeTransition('dip-white', 'Dip to White', 'basic', 'Flashes through bright white between clips.', (ctx, A, B, w, h, p) => {
    if (p < 0.5) { ctx.drawImage(A, 0, 0, w, h); ctx.fillStyle = `rgba(255,252,244,${(p * 2).toFixed(3)})`; }
    else { ctx.drawImage(B, 0, 0, w, h); ctx.fillStyle = `rgba(255,252,244,${((1 - p) * 2).toFixed(3)})`; }
    ctx.fillRect(0, 0, w, h);
  }),
  makeTransition('soft-fade', 'Soft Fade', 'basic', 'Gentle cross dissolve with a subtle brightness lift.', (ctx, A, B, w, h, p) => {
    const e = sm(p);
    ctx.drawImage(A, 0, 0, w, h);
    ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = `rgba(255,238,215,${(Math.sin(Math.PI * p) * 0.08).toFixed(3)})`; ctx.fillRect(0, 0, w, h); ctx.restore();
  }, [P('boost', 'Warmth', 0, 100, 40, 1, '%')]),

  // ---------- Motion ----------
  makeTransition('slide-left', 'Slide Left', 'motion', 'The new clip slides in from the right.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'left', false, params), T()),
  makeTransition('slide-right', 'Slide Right', 'motion', 'The new clip slides in from the left.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'right', false, params), T()),
  makeTransition('slide-up', 'Slide Up', 'motion', 'The new clip rises in from below.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'up', false, params), T()),
  makeTransition('slide-down', 'Slide Down', 'motion', 'The new clip drops in from above.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'down', false, params), T()),
  makeTransition('push-left', 'Push Left', 'motion', 'Pushes the old clip out while the new one follows.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'left', true, params), T()),
  makeTransition('push-right', 'Push Right', 'motion', 'Pushes the old clip out to the right.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'right', true, params), T()),
  makeTransition('push-up', 'Push Up', 'motion', 'Pushes both clips upward.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'up', true, params), T()),
  makeTransition('push-down', 'Push Down', 'motion', 'Pushes both clips downward.', (ctx, A, B, w, h, p, params) => slide(ctx, A, B, w, h, p, 'down', true, params), T()),
  makeTransition('zoom-in', 'Zoom In', 'motion', 'Dives into the outgoing clip and emerges in the next.', (ctx, A, B, w, h, p, params) => zoomMix(ctx, A, B, w, h, p, 'in', params), T()),
  makeTransition('zoom-out', 'Zoom Out', 'motion', 'Pulls back from the old clip and settles into the new one.', (ctx, A, B, w, h, p, params) => zoomMix(ctx, A, B, w, h, p, 'out', params), T()),
  makeTransition('spin', 'Spin', 'motion', 'Rotating crossfade between the two shots.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p);
    const m = travel(params);
    ctx.save(); ctx.fillStyle = '#07090d'; ctx.fillRect(0, 0, w, h);
    ctx.save(); ctx.globalAlpha = 1 - e; ctx.translate(w / 2, h / 2); ctx.rotate(e * Math.PI * 0.5 * m); ctx.scale(1 + e * 0.25, 1 + e * 0.25); ctx.drawImage(A, -w / 2, -h / 2, w, h); ctx.restore();
    ctx.save(); ctx.globalAlpha = e; ctx.translate(w / 2, h / 2); ctx.rotate(-(1 - e) * Math.PI * 0.5 * m); ctx.scale(1.25 - e * 0.25, 1.25 - e * 0.25); ctx.drawImage(B, -w / 2, -h / 2, w, h); ctx.restore();
    ctx.restore();
  }, T()),
  makeTransition('swing', 'Swing', 'motion', 'Pendulum-like swing that swaps the clips.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p);
    const m = travel(params);
    ctx.drawImage(A, 0, 0, w, h);
    ctx.save();
    ctx.translate(w, 0); ctx.rotate((1 - e) * 0.32 * m); ctx.translate(-w, 0);
    ctx.drawImage(A, 0, 0, w, h);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = e;
    ctx.translate(w, 0); ctx.rotate(-(1 - e) * 0.32 * m); ctx.translate(-w, 0);
    ctx.drawImage(B, 0, 0, w, h);
    ctx.restore();
  }, T()),

  // ---------- Blur ----------
  makeTransition('blur-dissolve', 'Blur Dissolve', 'blur', 'Dissolves through a dreamy defocused haze.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p);
    const blur = (n(params, 'blur', 55) * w / 640) * 0.28;
    const amt = Math.sin(Math.PI * p);
    ctx.save();
    ctx.filter = `blur(${(blur * amt).toFixed(2)}px)`;
    ctx.drawImage(A, 0, 0, w, h);
    ctx.globalAlpha = e;
    ctx.drawImage(B, 0, 0, w, h);
    ctx.restore();
  }, [P('blur', 'Blur Amount', 0, 100, 55, 1, '')]),
  makeTransition('zoom-blur', 'Zoom Blur', 'blur', 'Crossfade under a rushing zoom blur.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p);
    const blur = Math.sin(Math.PI * p) * (n(params, 'blur', 50) / 100) * 14 * (w / 640);
    ctx.save();
    ctx.drawImage(A, 0, 0, w, h);
    ctx.globalAlpha = e;
    ctx.filter = `blur(${(blur * 0.5).toFixed(2)}px)`;
    ctx.drawImage(B, -blur * 0.4, -blur * 0.4, w + blur * 0.8, h + blur * 0.8);
    ctx.restore();
  }, [P('blur', 'Zoom Blur', 0, 100, 50, 1, '')]),
  makeTransition('whip-pan', 'Whip Pan', 'blur', 'Fast blurred camera whip from one shot to the next.', (ctx, A, B, w, h, p, params) => {
    const m = sm(p);
    const blur = Math.sin(Math.PI * p) * 16 * (w / 640) * (n(params, 'blur', 55) / 55 + 0.4);
    ctx.save();
    ctx.filter = `blur(${blur.toFixed(2)}px)`;
    ctx.drawImage(A, -m * w * 1.15, 0, w, h);
    ctx.drawImage(B, (1 - m) * w * 1.15, 0, w, h);
    ctx.restore();
  }, [P('blur', 'Motion Blur', 0, 100, 55, 1, '')]),
  makeTransition('spin-blur', 'Spin Blur', 'blur', 'Spins up with rotational blur into the next clip.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p);
    const blur = Math.sin(Math.PI * p) * 12 * (w / 640) * (0.4 + n(params, 'blur', 55) / 100);
    ctx.save();
    ctx.filter = `blur(${blur.toFixed(2)}px)`;
    ctx.translate(w / 2, h / 2); ctx.scale(1 + e * 0.3, 1 + e * 0.3); ctx.rotate(e * 0.5); ctx.drawImage(A, -w / 2, -h / 2, w, h);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = e;
    ctx.filter = `blur(${blur.toFixed(2)}px)`;
    ctx.translate(w / 2, h / 2); ctx.scale(1.3 - e * 0.3, 1.3 - e * 0.3); ctx.rotate(-(1 - e) * 0.5); ctx.drawImage(B, -w / 2, -h / 2, w, h);
    ctx.restore();
  }, [P('blur', 'Blur Amount', 0, 100, 55, 1, '')]),
  makeTransition('focus-pull', 'Focus Pull', 'blur', 'Defocuses the old shot and racks focus into the new one.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p);
    const max = (n(params, 'blur', 60) / 100) * 20 * (w / 640);
    ctx.save();
    ctx.filter = `blur(${(max * e * e).toFixed(2)}px)`;
    ctx.drawImage(A, 0, 0, w, h);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = e;
    ctx.filter = `blur(${(max * (1 - e) * (1 - e)).toFixed(2)}px)`;
    ctx.drawImage(B, 0, 0, w, h);
    ctx.restore();
  }, [P('blur', 'Max Defocus', 0, 100, 60, 1, '')]),
  makeTransition('prism-blur', 'Prism Blur', 'blur', 'Adds a prismatic color shimmer over a blurred dissolve.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p);
    const blur = Math.sin(Math.PI * p) * (n(params, 'blur', 45) / 100) * 14 * (w / 640);
    ctx.save();
    ctx.filter = `blur(${blur.toFixed(2)}px)`;
    ctx.globalAlpha = 1 - e * 0.5; ctx.drawImage(A, 0, 0, w, h);
    ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h);
    ctx.restore();
    const colors = ['255,60,90', '255,190,60', '70,240,150', '50,170,255'];
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    colors.forEach((c, i) => {
      const off = (i - 1.5) * Math.sin(Math.PI * p) * w * 0.04;
      ctx.globalAlpha = 0.28;
      ctx.drawImage(B, off, 0, w, h);
      ctx.fillStyle = `rgba(${c},${(Math.sin(Math.PI * p) * 0.12).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    });
    ctx.restore();
  }, [P('blur', 'Blur Amount', 0, 100, 45, 1, '')]),

  // ---------- Shape & Mask ----------
  makeTransition('wipe-left', 'Wipe Left', 'shape', 'A clean edge sweeps the new clip in from the left.', (ctx, A, B, w, h, p) => {
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => c.rect(0, 0, w * sm(p), h));
    ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(w * sm(p) - 1, 0, 2, h);
  }),
  makeTransition('wipe-right', 'Wipe Right', 'shape', 'The new clip wipes in from the right side.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); drawClippedB(ctx, B, w, h, (c) => c.rect(w * (1 - e), 0, w * e, h)); ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(w * (1 - e) - 1, 0, 2, h);
  }),
  makeTransition('wipe-up', 'Wipe Up', 'shape', 'The new clip rises from the bottom edge.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); drawClippedB(ctx, B, w, h, (c) => c.rect(0, h * (1 - e), w, h * e)); ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(0, h * (1 - e) - 1, w, 2);
  }),
  makeTransition('wipe-down', 'Wipe Down', 'shape', 'The new clip drops in from the top edge.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); drawClippedB(ctx, B, w, h, (c) => c.rect(0, 0, w, h * e)); ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(0, h * e - 1, w, 2);
  }),
  makeTransition('diagonal-wipe', 'Diagonal Wipe', 'shape', 'A diagonal edge slices across to reveal the next clip.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const span = w + h;
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => { c.moveTo(0, 0); c.lineTo(span * e, 0); c.lineTo(0, span * e); c.closePath(); });
    ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(span * e, 0); ctx.lineTo(0, span * e); ctx.stroke(); ctx.restore();
  }),
  makeTransition('circle', 'Circle Reveal', 'shape', 'An expanding circle opens up the new shot.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const r = Math.hypot(w, h) * 0.56 * e;
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => c.arc(w / 2, h / 2, Math.max(0.1, r), 0, Math.PI * 2));
    ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.max(0.1, r), 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }),
  makeTransition('diamond', 'Diamond Reveal', 'shape', 'A diamond-shaped portal expands from the center.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const r = Math.hypot(w, h) * 0.58 * e;
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => { c.moveTo(w / 2, h / 2 - r); c.lineTo(w / 2 + r, h / 2); c.lineTo(w / 2, h / 2 + r); c.lineTo(w / 2 - r, h / 2); c.closePath(); });
  }),
  makeTransition('split-open', 'Split Open', 'shape', 'The outgoing clip splits apart to reveal the next.', (ctx, A, B, w, h, p) => {
    const e = sm(p);
    ctx.drawImage(B, 0, 0, w, h);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w / 2 - (e * w) / 2, h); ctx.clip(); ctx.drawImage(A, -e * w * 0.45, 0, w, h); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.rect(w / 2 + (e * w) / 2, 0, w, h); ctx.clip(); ctx.drawImage(A, e * w * 0.45, 0, w, h); ctx.restore();
  }),
  makeTransition('barn-door', 'Barn Door', 'shape', 'Two panels part from the center like stage curtains.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => c.rect((w * (1 - e)) / 2, 0, w * e, h));
  }),
  makeTransition('clock-wipe', 'Clock Wipe', 'shape', 'A radial sweep rotates clockwise to reveal the next clip.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const a = -Math.PI / 2 + e * Math.PI * 2;
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => { c.moveTo(w / 2, h / 2); c.arc(w / 2, h / 2, Math.hypot(w, h) * 0.6, -Math.PI / 2, a); c.closePath(); });
  }),
  makeTransition('star-wipe', 'Star Wipe', 'shape', 'A five-point star grows to reveal the next clip.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const R = Math.hypot(w, h) * 0.62 * e; const r = R * 0.44;
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => {
      for (let i = 0; i < 10; i++) { const ang = (i * Math.PI) / 5 - Math.PI / 2; const rr = i % 2 ? r : R; const x = w / 2 + Math.cos(ang) * rr; const y = h / 2 + Math.sin(ang) * rr; if (i === 0) c.moveTo(x, y); else c.lineTo(x, y); }
      c.closePath();
    });
  }),
  makeTransition('heart-wipe', 'Heart Wipe', 'shape', 'A glowing heart expands as a mask for the new clip.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const s = Math.hypot(w, h) * 0.85 * e;
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => heartPath(c, w / 2, h / 2 + s * 0.14, s));
  }),
  makeTransition('blinds', 'Blinds', 'shape', 'Horizontal slats open in sequence to reveal the new clip.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p); const count = Math.round(n(params, 'count', 10));
    ctx.drawImage(A, 0, 0, w, h);
    const sh = h / count;
    for (let i = 0; i < count; i++) {
      const local = clamp((e * 1.3 - (i / count) * 0.3), 0, 1);
      ctx.save(); ctx.beginPath(); ctx.rect(0, i * sh, w, sh * local); ctx.clip(); ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    }
  }, [P('count', 'Slats', 4, 24, 10, 1, '')]),
  makeTransition('checkerboard', 'Pixel Mosaic', 'shape', 'Random blocks flip over to reveal the new clip.', (ctx, A, B, w, h, p, params) => {
    const e = sm(p); const cols = Math.round(n(params, 'cols', 12)); const rows = Math.max(3, Math.round(cols * (h / w)));
    ctx.drawImage(A, 0, 0, w, h);
    const cw = w / cols, ch = h / rows;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const order = hash(r * 17.3 + c * 7.7);
      if (order <= e * 1.08) { ctx.save(); ctx.beginPath(); ctx.rect(c * cw, r * ch, cw + 0.5, ch + 0.5); ctx.clip(); ctx.drawImage(B, 0, 0, w, h); ctx.restore(); }
    }
  }, [P('cols', 'Columns', 4, 28, 12, 1, '')]),

  // ---------- Light ----------
  makeTransition('flash', 'White Flash', 'light', 'A bright flash covers the cut between clips.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    ctx.fillStyle = `rgba(255,252,240,${(Math.sin(Math.PI * p) * 0.95).toFixed(3)})`; ctx.fillRect(0, 0, w, h);
  }),
  makeTransition('glow-flash', 'Glow Flash', 'light', 'Warm, blooming flash with a soft halo at the cut.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    ctx.save(); ctx.globalCompositeOperation = 'screen'; const a = Math.sin(Math.PI * p);
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) * 0.6);
    g.addColorStop(0, `rgba(255,246,220,${(0.95 * a).toFixed(3)})`); g.addColorStop(0.45, `rgba(255,190,110,${(0.45 * a).toFixed(3)})`); g.addColorStop(1, 'rgba(255,150,80,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); ctx.restore();
  }),
  makeTransition('light-leak', 'Light Leak', 'light', 'Warm analog light leaks wash over the cut.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    const a = Math.sin(Math.PI * p);
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    let g = ctx.createRadialGradient(w * (0.15 + p * 0.7), h * 0.1, 0, w * (0.15 + p * 0.7), h * 0.1, w * 0.65);
    g.addColorStop(0, `rgba(255,225,150,${(0.95 * a).toFixed(3)})`); g.addColorStop(0.4, `rgba(255,120,50,${(0.55 * a).toFixed(3)})`); g.addColorStop(1, 'rgba(255,80,30,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    g = ctx.createRadialGradient(w * (0.95 - p * 0.4), h, 0, w * (0.95 - p * 0.4), h, w * 0.5);
    g.addColorStop(0, `rgba(255,60,130,${(0.65 * a).toFixed(3)})`); g.addColorStop(1, 'rgba(255,60,130,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); ctx.restore();
  }),
  makeTransition('film-burn', 'Film Burn', 'light', 'An orange film burn eats the frame and clears onto the next shot.', (ctx, A, B, w, h, p) => {
    if (p < 0.5) ctx.drawImage(A, 0, 0, w, h); else ctx.drawImage(B, 0, 0, w, h);
    const a = Math.sin(Math.PI * p);
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    for (const [cx, cy] of [[w * 0.2, h * 0.15], [w * 0.86, h * 0.82], [w * 0.55, h * 0.1]]) {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * (0.35 + 0.45 * a));
      g.addColorStop(0, `rgba(255,250,225,${(0.95 * a).toFixed(3)})`); g.addColorStop(0.25, `rgba(255,190,80,${(0.8 * a).toFixed(3)})`); g.addColorStop(0.55, `rgba(255,80,25,${(0.45 * a).toFixed(3)})`); g.addColorStop(1, 'rgba(120,10,0,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }),
  makeTransition('sun-flare', 'Sun Flare', 'light', 'A golden anamorphic flare bursts across the transition.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    lightBurst(ctx, w, h, p, [[0, 'rgba(255,250,225,$A)'], [0.12, 'rgba(255,215,140,$A)'], [0.42, 'rgba(255,150,70,$A)'], [1, 'rgba(255,120,50,0)']], w * (0.25 + p * 0.5), h * 0.35);
    ctx.save(); ctx.globalCompositeOperation = 'screen'; const a = Math.sin(Math.PI * p);
    const g = ctx.createLinearGradient(0, h * 0.35, w, h * 0.35); g.addColorStop(0, 'rgba(255,220,170,0)'); g.addColorStop(0.5, `rgba(255,235,200,${(0.8 * a).toFixed(3)})`); g.addColorStop(1, 'rgba(255,220,170,0)');
    ctx.fillStyle = g; ctx.fillRect(0, h * 0.35 - h * 0.015, w, h * 0.03); ctx.restore();
  }),
  makeTransition('prism', 'Prism Sweep', 'light', 'A rainbow prism band sweeps across a soft dissolve.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    const cols = ['255,60,80', '255,170,40', '250,240,80', '60,230,140', '40,170,255', '140,90,255'];
    const a = Math.sin(Math.PI * p);
    ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.translate(w / 2, h / 2); ctx.rotate(-0.5); const span = Math.hypot(w, h);
    cols.forEach((c, i) => {
      const off = ((i / cols.length - 0.5) * 0.7 + (p - 0.5) * 0.4) * span;
      const bw = span * 0.055;
      const g = ctx.createLinearGradient(off - bw, 0, off + bw, 0);
      g.addColorStop(0, `rgba(${c},0)`); g.addColorStop(0.5, `rgba(${c},${(0.7 * a).toFixed(3)})`); g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g; ctx.fillRect(off - bw, -span, bw * 2, span * 2);
    });
    ctx.restore();
  }),

  // ---------- Glitch ----------
  makeTransition('glitch', 'Glitch', 'glitch', 'Digital tearing and RGB chaos masks the cut.', (ctx, A, B, w, h, p) => {
    const e = sm(p);
    ctx.drawImage(p < 0.5 ? B : A, 0, 0, w, h);
    const slices = 14;
    const seed = Math.floor(p * 37);
    for (let i = 0; i < slices; i++) {
      const y = hash(i * 3.7 + seed) * h;
      const bh = h * (0.015 + hash(i * 5.1 + seed) * 0.07);
      const dx = (hash(i * 7.3 + seed * 2.1) - 0.5) * w * 0.25 * Math.sin(Math.PI * p);
      ctx.save(); ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.rect(0, y, w, bh); ctx.clip();
      ctx.drawImage(p < 0.5 ? A : B, dx, 0, w, h);
      ctx.restore();
    }
    ctx.save(); ctx.globalAlpha = Math.sin(Math.PI * p) * 0.6;
    ctx.globalCompositeOperation = 'screen'; ctx.drawImage(A, -w * 0.02 * e, 0, w, h);
    ctx.fillStyle = 'rgba(255,0,180,0.22)'; ctx.fillRect(0, hash(seed) * h, w, h * 0.03);
    ctx.fillStyle = 'rgba(0,240,255,0.22)'; ctx.fillRect(0, hash(seed * 2.3 + 1) * h, w, h * 0.02);
    ctx.restore();
  }),
  makeTransition('pixelate', 'Pixelate', 'glitch', 'Big square blocks burst apart into the next clip.', (ctx, A, B, w, h, p) => {
    const e = sm(p);
    ctx.drawImage(A, 0, 0, w, h);
    const cols = 16, rows = 9; const cw = w / cols, ch = h / rows;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const order = hash(r * 13.1 + c * 5.3);
      if (order > e * 1.12) continue;
      ctx.save(); ctx.beginPath(); ctx.rect(c * cw, r * ch, cw + 0.5, ch + 0.5); ctx.clip();
      const grow = 1 + (1 - e) * 0.4 * (hash(order * 9.1) - 0.3);
      ctx.translate(c * cw + cw / 2, r * ch + ch / 2); ctx.scale(grow, grow); ctx.drawImage(B, -c * cw - cw / 2, -r * ch - ch / 2, w, h);
      ctx.restore();
    }
  }),
  makeTransition('slice', 'Slice Slide', 'glitch', 'Horizontal strips shove the old clip away in alternating directions.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(B, 0, 0, w, h);
    const bands = 10; const bh = h / bands;
    for (let i = 0; i < bands; i++) {
      const dir = i % 2 ? 1 : -1;
      ctx.save(); ctx.beginPath(); ctx.rect(0, i * bh, w, bh + 0.5); ctx.clip();
      ctx.drawImage(A, dir * e * w, 0, w, h);
      ctx.restore();
    }
  }),
  makeTransition('rgb-shift', 'RGB Shift', 'glitch', 'Color channels separate and recombine across the cut.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const off = Math.sin(Math.PI * p) * w * 0.08;
    ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.45 * (1 - Math.abs(p - 0.5) * 2);
    ctx.fillStyle = '#ff0044'; ctx.fillRect(-off, 0, w, h);
    ctx.fillStyle = '#00eaff'; ctx.fillRect(off, 0, w, h);
    ctx.drawImage(B, -off, 0, w, h); ctx.drawImage(A, off, 0, w, h);
    ctx.restore();
  }),
  makeTransition('static', 'TV Static', 'glitch', 'Analog snow swallows the cut and clears.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    const a = Math.sin(Math.PI * p);
    const noise = noiseCanvas();
    ctx.save(); ctx.imageSmoothingEnabled = false; ctx.globalAlpha = a; ctx.drawImage(noise, 0, 0, w, h); ctx.restore();
    ctx.fillStyle = `rgba(255,255,255,${(Math.sin(Math.PI * p) * 0.35).toFixed(3)})`; ctx.fillRect(0, 0, w, h);
  }),
  makeTransition('vhs', 'VHS Tear', 'glitch', 'Tape tracking tears drag the image into the next clip.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const rows = 45; const rh = h / rows;
    for (let r = 0; r < rows; r++) {
      const jitter = Math.sin(Math.PI * p) * (hash(r * 3.1 + Math.floor(p * 20)) - 0.5) * w * 0.14;
      ctx.drawImage(A, jitter, r * rh, w, rh + 0.6, 0, r * rh, w, rh + 0.6);
      if (e > 0.2) { ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, -jitter * 0.6, r * rh, w, rh + 0.6, 0, r * rh, w, rh + 0.6); ctx.restore(); }
    }
    ctx.fillStyle = `rgba(255,255,255,${(Math.sin(Math.PI * p) * 0.5).toFixed(3)})`; ctx.fillRect(0, (p * 0.8 + 0.1) * h, w, Math.max(2, h * 0.02));
  }),

  // ---------- Stylized ----------
  makeTransition('page-roll', 'Page Roll', 'stylized', 'The old clip rolls away like a turning page.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(B, 0, 0, w, h);
    const sw = w * (1 - e);
    if (sw > 1) {
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 20; ctx.drawImage(A, 0, 0, sw, h, 0, (h * e * 0.06) / 2, sw, h * (1 - e * 0.06)); ctx.restore();
      const g = ctx.createLinearGradient(sw - 20, 0, sw + 10, 0); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.35)'); ctx.fillStyle = g; ctx.fillRect(sw - 20, 0, 30, h);
    }
  }, [P('curve', 'Page Curl', 0, 100, 50, 1, '%')]),
  makeTransition('cube', '3D Cube', 'stylized', 'Clips fold past each other like faces of a rotating cube.', (ctx, A, B, w, h, p) => {
    ctx.fillStyle = '#07090d'; ctx.fillRect(0, 0, w, h);
    if (p < 0.5) {
      const ang = p * Math.PI;
      ctx.drawImage(B, 0, 0, w, h);
      ctx.save(); ctx.translate(0, h / 2); ctx.scale(Math.cos(ang), 1 - 0.08 * Math.sin(ang)); ctx.translate(0, -h / 2); ctx.drawImage(A, 0, 0, w, h); ctx.restore();
    } else {
      const ang = (p - 0.5) * Math.PI;
      ctx.drawImage(A, 0, 0, w, h);
      ctx.save(); ctx.translate(w, h / 2); ctx.scale(Math.sin(ang), 1 - 0.08 * Math.cos(ang)); ctx.translate(-w, -h / 2); ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    }
  }),
  makeTransition('liquid', 'Liquid Melt', 'stylized', 'Wavy columns dissolve the old clip into the new one.', (ctx, A, B, w, h, p) => {
    const e = sm(p);
    ctx.drawImage(A, 0, 0, w, h);
    const step = Math.max(2, Math.round(w / 160));
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let x = 0; x <= w; x += step) {
      const yy = h * e + Math.sin(x * 0.018 + p * 9) * h * 0.09 * Math.sin(Math.PI * p) + Math.sin(x * 0.05) * h * 0.025;
      ctx.lineTo(x, yy);
    }
    ctx.lineTo(w, 0); ctx.closePath(); ctx.clip();
    ctx.drawImage(B, 0, 0, w, h);
    ctx.restore();
  }),
  makeTransition('ripple', 'Ripple Reveal', 'stylized', 'An expanding wavy ring ripples the new clip into view.', (ctx, A, B, w, h, p) => {
    const e = sm(p);
    ctx.drawImage(A, 0, 0, w, h);
    drawClippedB(ctx, B, w, h, (c) => {
      const R = Math.hypot(w, h) * 0.58 * e;
      const N = 72;
      for (let i = 0; i <= N; i++) {
        const ang = (i / N) * Math.PI * 2;
        const rr = R + Math.sin(ang * 10 + p * 12) * 10 * (w / 640) * (1 - e * 0.5);
        const x = w / 2 + Math.cos(ang) * rr; const y = h / 2 + Math.sin(ang) * rr;
        if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.closePath();
    });
  }),
  makeTransition('swirl', 'Swirl', 'stylized', 'A rotating circular vortex spins the new shot in.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const R = Math.hypot(w, h) * 0.58 * e;
    ctx.drawImage(A, 0, 0, w, h);
    ctx.save();
    ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.max(0.1, R), 0, Math.PI * 2); ctx.clip();
    ctx.translate(w / 2, h / 2); ctx.rotate((1 - e) * Math.PI * 1.4); const s = 1.5 - e * 0.5; ctx.scale(s, s); ctx.drawImage(B, -w / 2, -h / 2, w, h);
    ctx.restore();
  }),
  makeTransition('whip-zoom', 'Spin Zoom', 'stylized', 'A spinning zoom vortex flips between clips.', (ctx, A, B, w, h, p) => {
    const e = sm(p); const ang = e * Math.PI;
    ctx.fillStyle = '#07090d'; ctx.fillRect(0, 0, w, h);
    ctx.save(); ctx.globalAlpha = 1 - e; ctx.translate(w / 2, h / 2); ctx.rotate(ang * 1.2); ctx.scale(1 + e * 1.2, 1 + e * 1.2); ctx.drawImage(A, -w / 2, -h / 2, w, h); ctx.restore();
    ctx.save(); ctx.globalAlpha = e; ctx.translate(w / 2, h / 2); ctx.rotate((1 - e) * -1.2 + Math.PI); ctx.scale(2.2 - e * 1.2, 2.2 - e * 1.2); ctx.drawImage(B, -w / 2, -h / 2, w, h); ctx.restore();
  }),
  makeTransition('glow-ring', 'Light Ring', 'stylized', 'A luminous ring expands over a smooth dissolve.', (ctx, A, B, w, h, p) => {
    const e = sm(p); ctx.drawImage(A, 0, 0, w, h); ctx.save(); ctx.globalAlpha = e; ctx.drawImage(B, 0, 0, w, h); ctx.restore();
    const R = Math.hypot(w, h) * 0.5 * e; const a = Math.sin(Math.PI * p);
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    ctx.strokeStyle = `rgba(140,245,230,${(0.85 * a).toFixed(3)})`; ctx.lineWidth = Math.max(3, w * 0.008 * (1 - e * 0.5)); ctx.shadowColor = '#6ff5e3'; ctx.shadowBlur = 30;
    ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.max(1, R), 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }),
];

const byId = new Map(TRANSITIONS.map((t) => [t.id, t]));
export function transitionById(id) {
  return byId.get(id) || null;
}
export function defaultTransitionParams(def) {
  const params = {};
  if (def && Array.isArray(def.params)) for (const p of def.params) params[p.key] = p.def;
  return params;
}
