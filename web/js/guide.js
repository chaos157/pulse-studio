// Beginner's guide: a spotlight tour that shows new users what each part of the
// editor does. Every step points at a real panel of the running app.
import { $, icon, escapeHtml, clamp } from './util.js';
import { state } from './state.js';
import { setLeftTab } from './library.js';
import { pause } from './preview.js';

const STEPS = [
  {
    icon: 'sparkle',
    title: 'Welcome to Pulse Studio',
    text: 'This short tour shows how the editor is laid out and how a video comes together. Use Next and Back to move through it, or press Esc to close.',
    tip: 'The whole editor sits in one window: media on the left, preview in the middle, the timeline under it and clip settings on the right.',
  },
  {
    target: '.left-panel',
    placement: 'right',
    tab: 'media',
    icon: 'media',
    title: 'Add your media',
    text: 'Your videos, pictures and music live in the Media tab. Click Import Media or Import Folder, or drag files in from File Explorer.',
    tip: 'Click the + on a media card to add it to the timeline at the playhead, or drag the card onto a track.',
  },
  {
    target: '.preview-panel',
    placement: 'bottom',
    icon: 'play',
    title: 'Check the preview',
    text: 'The preview shows the frame under the playhead. Press Space to play or pause, and drag the playhead along the timeline to look at any moment.',
    tip: 'Choose Preview 360p if playback feels slow, and use Aspect to change the frame shape, for example 16:9 or 9:16.',
  },
  {
    target: '#timeline-panel',
    placement: 'top',
    icon: 'layers',
    title: 'Build your edit on the timeline',
    text: 'Clips sit on tracks. Drag a clip to move it, and drag its left or right edge to trim it. The toolbar above the tracks has Split, Freeze and more.',
    tip: 'The Main Video track closes every gap for you. When you trim or delete a clip, the clips after it slide over to fill the space.',
  },
  {
    target: '.right-panel',
    placement: 'left',
    icon: 'sliders',
    title: 'Change the selected clip',
    text: 'Click a clip to select it. This panel then shows its controls: size and position, colour, speed, volume, effects, masks and keyframes. Use the tabs at the top to switch groups.',
    tip: 'With nothing selected, the panel shows “No clip selected” and offers Add Adjustment Layer and Browse Effects. Click any clip on the timeline to bring its controls back.',
  },
  {
    target: '.left-panel',
    placement: 'right',
    tab: 'effects',
    icon: 'effects',
    title: 'Add effects, text and motion',
    text: 'The Effects tab holds 271 effects with live preview cards, grouped into families such as AE Classics and Sapphire Inspired. Click a card to apply it to the selected clip.',
    tip: 'Transitions, Animations and Text presets sit in the other tabs. Type in the search box at the top of a tab to find one fast.',
  },
  {
    target: '#top-export',
    placement: 'bottom',
    icon: 'export',
    title: 'Export your video',
    text: 'When the edit is ready, click Export. Pick MP4, a frame size from 360p to 4K, a frame rate and a quality level, then click Export. The file goes to your exports folder.',
    tip: 'Export runs on this computer with the built-in FFmpeg. Clips with heavy effects take longer because each frame is drawn first.',
  },
  {
    target: '#top-shortcuts',
    placement: 'bottom',
    icon: 'keyboard',
    title: 'Saves itself, and help is close',
    text: 'Your project saves automatically while you work. Press Ctrl+S to save a .cpjf project file. Click Shortcuts, or press F1, to see every key.',
    tip: 'Click Guide in the top bar at any time to run this tour again. Want to see a finished edit? Open the project menu and choose Load Demo Project.',
  },
];

let layer = null;
let dim = null;
let spot = null;
let card = null;
let open = false;
let index = 0;
let prevTab = null;
let returnFocus = null;

function ensureLayer() {
  if (layer) return;
  layer = document.createElement('div');
  layer.id = 'guide-layer';
  layer.className = 'guide-layer hidden';
  layer.innerHTML = `
    <div class="guide-dim" aria-hidden="true"></div>
    <div class="guide-spot" aria-hidden="true"></div>
    <section class="guide-card" role="dialog" aria-modal="true" aria-labelledby="guide-title" aria-describedby="guide-text" tabindex="-1">
      <div class="guide-card-head">
        <span class="guide-step-label" id="guide-step-label"></span>
        <button type="button" class="icon-btn guide-close" id="guide-close" title="Close the guide (Esc)" aria-label="Close the guide">${icon('close')}</button>
      </div>
      <div class="guide-card-main">
        <span class="guide-card-ic" id="guide-card-ic" aria-hidden="true"></span>
        <div class="guide-card-copy" aria-live="polite">
          <h2 class="guide-title" id="guide-title"></h2>
          <p class="guide-text" id="guide-text"></p>
        </div>
      </div>
      <p class="guide-tip" id="guide-tip"></p>
      <div class="guide-card-foot">
        <div class="guide-dots" id="guide-dots"></div>
        <div class="guide-nav">
          <button type="button" class="btn btn-ghost btn-sm" id="guide-back">Back</button>
          <button type="button" class="btn btn-primary btn-sm" id="guide-next"></button>
        </div>
      </div>
    </section>`;
  document.body.appendChild(layer);
  dim = layer.querySelector('.guide-dim');
  spot = layer.querySelector('.guide-spot');
  card = layer.querySelector('.guide-card');

  layer.querySelector('#guide-close').addEventListener('click', () => closeGuide());
  layer.querySelector('#guide-back').addEventListener('click', () => go(-1));
  layer.querySelector('#guide-next').addEventListener('click', () => go(1));
  layer.querySelector('#guide-dots').addEventListener('click', (e) => {
    const dot = e.target.closest('[data-goto]');
    if (dot) goTo(Number(dot.dataset.goto));
  });
  window.addEventListener('resize', () => { if (open) layout(); });
}

function resolveTarget(step) {
  const el = step && step.target ? $(step.target) : null;
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  return r.width >= 8 && r.height >= 8 ? el : null;
}

function placeCentered() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  layer.classList.add('is-centered');
  dim.classList.add('show');
  spot.classList.remove('show');
  card.style.left = `${Math.max(12, Math.round((vw - cw) / 2))}px`;
  card.style.top = `${Math.max(10, Math.round((vh - ch) / 2))}px`;
}

function layout() {
  if (!layer || !open) return;
  const step = STEPS[index];
  const target = resolveTarget(step);
  if (!target) { placeCentered(); return; }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 14;
  const pad = 7;
  const r = target.getBoundingClientRect();
  // Edges may touch the window border: panels such as the side columns and the
  // timeline run flush to it, and the spotlight must cover them completely.
  const x = Math.max(0, Math.round(Math.min(r.left, vw)) - pad);
  const y = Math.max(0, Math.round(Math.min(r.top, vh)) - pad);
  const w = Math.max(24, Math.min(vw, Math.round(r.right) + pad) - x);
  const h = Math.max(24, Math.min(vh, Math.round(r.bottom) + pad) - y);

  layer.classList.remove('is-centered');
  dim.classList.remove('show');
  spot.classList.add('show');
  spot.style.left = `${x}px`;
  spot.style.top = `${y}px`;
  spot.style.width = `${w}px`;
  spot.style.height = `${h}px`;

  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const orders = {
    right: ['right', 'left', 'bottom', 'top'],
    left: ['left', 'right', 'bottom', 'top'],
    top: ['top', 'bottom', 'right', 'left'],
    bottom: ['bottom', 'top', 'right', 'left'],
  };
  const sides = orders[step.placement] || orders.right;
  let pos = null;
  for (const side of sides) {
    if (side === 'right') {
      const left = x + w + gap;
      if (left + cw <= vw - 10) { pos = { left, top: clamp(y + h / 2 - ch / 2, 10, vh - ch - 10) }; break; }
    } else if (side === 'left') {
      const left = x - gap - cw;
      if (left >= 10) { pos = { left, top: clamp(y + h / 2 - ch / 2, 10, vh - ch - 10) }; break; }
    } else if (side === 'bottom') {
      const top = y + h + gap;
      if (top + ch <= vh - 10) { pos = { left: clamp(x + w / 2 - cw / 2, 10, vw - cw - 10), top }; break; }
    } else {
      const top = y - gap - ch;
      if (top >= 10) { pos = { left: clamp(x + w / 2 - cw / 2, 10, vw - cw - 10), top }; break; }
    }
  }
  if (!pos) {
    // Too little room around the target: centre the card and drop the spotlight.
    placeCentered();
    return;
  }
  card.style.left = `${Math.round(pos.left)}px`;
  card.style.top = `${Math.round(pos.top)}px`;
}

function renderStep() {
  const step = STEPS[index];
  const total = STEPS.length;
  const last = index === total - 1;
  layer.querySelector('#guide-step-label').textContent = `Step ${index + 1} of ${total}`;
  layer.querySelector('#guide-card-ic').innerHTML = icon(step.icon || 'guide');
  layer.querySelector('#guide-title').textContent = step.title;
  layer.querySelector('#guide-text').textContent = step.text;
  const tip = layer.querySelector('#guide-tip');
  tip.innerHTML = `${icon('info')}<span>${escapeHtml(step.tip || '')}</span>`;
  tip.classList.toggle('hidden', !step.tip);
  layer.querySelector('#guide-dots').innerHTML = STEPS.map((_, i) => (
    `<button type="button" class="guide-dot${i === index ? ' active' : ''}${i < index ? ' done' : ''}" data-goto="${i}" tabindex="-1" aria-label="Go to step ${i + 1}"${i === index ? ' aria-current="step"' : ''}></button>`
  )).join('');
  layer.querySelector('#guide-back').disabled = index === 0;
  layer.querySelector('#guide-next').innerHTML = last
    ? `${icon('check')}<span>Finish</span>`
    : `<span>Next</span>${icon('chevronRight')}`;
  if (step.tab) setLeftTab(step.tab);
  requestAnimationFrame(() => {
    if (!open) return;
    layout();
    const next = layer.querySelector('#guide-next');
    if (next) next.focus({ preventScroll: true });
  });
}

function goTo(i) {
  if (!open || !Number.isFinite(i) || i < 0 || i >= STEPS.length) return;
  index = i;
  renderStep();
}

function go(delta) {
  const next = index + delta;
  if (next < 0) return;
  if (next >= STEPS.length) { closeGuide(); return; }
  goTo(next);
}

function focusables() {
  return Array.from(card.querySelectorAll('button:not(:disabled):not([tabindex="-1"])'));
}

function moveFocus(back) {
  const list = focusables();
  if (!list.length) { card.focus(); return; }
  const at = list.indexOf(document.activeElement);
  const next = at < 0 ? (back ? list.length - 1 : 0) : (at + (back ? -1 : 1) + list.length) % list.length;
  list[next].focus({ preventScroll: true });
}

// Capture-phase so the editor's own shortcuts stay quiet while the tour is open.
function onKeyDown(e) {
  if (!open) return;
  const k = e.key;
  if (k === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeGuide();
    return;
  }
  if (k === 'Tab') {
    e.preventDefault();
    e.stopImmediatePropagation();
    moveFocus(e.shiftKey);
    return;
  }
  if (k === 'ArrowRight') { e.preventDefault(); e.stopImmediatePropagation(); go(1); return; }
  if (k === 'ArrowLeft') { e.preventDefault(); e.stopImmediatePropagation(); go(-1); return; }
  const onButton = !!document.activeElement && document.activeElement.tagName === 'BUTTON' && card.contains(document.activeElement);
  if (k === 'Enter' && !onButton) { e.preventDefault(); e.stopImmediatePropagation(); go(1); return; }
  e.stopImmediatePropagation();
  // Enter and Space on a focused card button must still click it.
  if (!(onButton && (k === 'Enter' || k === ' '))) e.preventDefault();
}

export function openGuide() {
  ensureLayer();
  if (open) return;
  pause();
  open = true;
  index = 0;
  prevTab = state.leftTab || null;
  const active = document.activeElement;
  returnFocus = active && active !== document.body && typeof active.focus === 'function' ? active : null;
  layer.classList.remove('hidden');
  const app = $('#app');
  if (app) app.inert = true; // keep the editor out of the tab order and the accessibility tree
  renderStep();
  requestAnimationFrame(() => { if (open) layer.classList.add('show'); });
}

export function closeGuide() {
  if (!open) return;
  open = false;
  layer.classList.remove('show');
  const app = $('#app');
  if (app) app.inert = false;
  setTimeout(() => { if (!open && layer) layer.classList.add('hidden'); }, 200);
  if (prevTab && state.leftTab !== prevTab) setLeftTab(prevTab);
  prevTab = null;
  const back = returnFocus;
  returnFocus = null;
  if (back && back.isConnected) { try { back.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
}

export function initGuide() {
  ensureLayer();
  window.addEventListener('keydown', onKeyDown, true);
}
