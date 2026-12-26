// CapCut-style timeline: ruler, markers, tracks, clips, trimming, snapping,
// media drop, zoom, playhead scrubbing, and keyframe lane hosting.
import { $, $$, clamp, round, escapeHtml, icon, on, emit, toast, fmtClock, fmtTC, fmtDur } from './util.js';
import {
  state, getClip, getClipTrack, getAsset, selectClip, clearKeyframeSelection, deleteSelectedClip,
  splitSelectedAtPlayhead, freezeFrameAtPlayhead, duplicateSelectedClip, autoBeatMarks,
  autoCutOnSceneChanges, toggleTrackFlag, addAssetToTimeline, timelineSpan, projectDuration,
  beginGesture, endGesture, afterMutate, commit, addAdjustmentClip, addTextClip, addCameraClip,
  setGraphOpen, moveClipToTrack, trackAcceptsClip, trackRangeFree, addAnimationToClip, setClipTransition,
  selectedClips, isClipSelected, setClipSelection, selectAllClips,
  addMarkerAtPlayhead, addLayerMarker, deleteMarker, deleteAllMarkersOnTrack, deleteLayerMarker, deleteAllLayerMarkers,
  toggleClipWaveform, copySelectedClips, cutSelectedClips, pasteClips, hasClipClipboard,
  extractAudioFromClip, fitClipToComp, copyEffectsFromClip, pasteEffectsToClip,
  copyKeyframesFromClip, pasteKeyframesToClip, hasCopiedEffects, hasCopiedKeyframes, fitKeyframesToClipLength,
  linkSelectedClips, unlinkSelectedClips, makeCompoundClipFromSelection, releaseCompoundClip,
  toggleClipFlag, setVoiceAi, linkedMoveClips, timeRemapActive, setTimeRemapEnabled, packMainTrackRaw,
} from './state.js';
import { renderKeyframesPanel, toggleKeyframesPanel } from './keyframes.js';
import { seekTo } from './preview.js';
import { showContextMenu, closeContextMenu } from './context-menu.js';
import { transitionById } from './transitions.js';
import { openSolidModal, autoCenterClip, openSceneCutterModal } from './ai-features.js';
import { openFaceStudio } from './face-studio.js';
import { effectById } from './effects.js';

const RULER_H = 30;
const MARKERS_H = 26;
const TRACK_H = 58;
const MIN_PPS = 8;
const MAX_PPS = 420;
const SNAP_PX = 8;

let tlScroll = null;
let tlContent = null;
let headersEl = null;
let tracksEl = null;
let lastSig = '';
let initialized = false;

const TRACK_ICONS = { text: 'text', adjustment: 'adjustment', overlay: 'layers', main: 'media', audio: 'audio', camera: 'camera' };
const TRACK_HINTS = {
  text: 'Text clips — edited in Properties',
  adjustment: 'Adjustment layers grade every track below',
  overlay: 'Overlay images & videos (picture-in-picture)',
  main: 'Main video & image track',
  audio: 'Music, voice-over & sound effects',
  camera: '3D Camera — moves only layers with 3D Layer turned on',
};

function kindIcon(kind) {
  return kind === 'audio' ? 'audio' : kind === 'text' ? 'text' : kind === 'adjustment' ? 'adjustment' : kind === 'camera' ? 'camera' : 'media';
}

function fmtRulerLabel(t, majorStep) {
  if (majorStep >= 1) return fmtClock(t);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function chooseTickStep(pps) {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  for (const s of steps) if (s * pps >= 68) return s;
  return 240;
}

/* ---------------- Timeline structure signature ---------------- */

function timelineSig() {
  if (!state.project) return 'boot';
  const parts = [state.timelineZoom.toFixed(2), state.showKeyframes ? 1 : 0];
  for (const t of state.project.tracks) {
    parts.push(`${t.id}:${t.hidden ? 1 : 0}${t.muted ? 1 : 0}${t.locked ? 1 : 0}`);
    for (const c of t.clips) {
      const kfCount = Object.values(c.keyframes || {}).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);
      const lm = (c.markers || []).map((m) => `${m.id}:${m.time}:${m.type}`).join(',');
      parts.push(`${c.id}|${c.kind}|${c.assetId || ''}|${c.name}|${c.start.toFixed(3)}|${c.duration.toFixed(3)}|${(c.speed || 1).toFixed(2)}|${c.inPoint.toFixed(2)}|${c.freeze ? 1 : 0}|${(c.effects || []).length}|${kfCount}|${c.transitionOut && c.transitionOut.id ? c.transitionOut.id : ''}|${c.showWaveform ? 1 : 0}|${c.audioDetached ? 1 : 0}|${lm}|${(((c.props && c.props.text) || '')).slice(0, 12)}|${c.reverse ? 1 : 0}|${timeRemapActive(c) ? 1 : 0}|${c.linkId || ''}|${c.groupId || ''}|${c.voiceAi || ''}|${c.faceTrack ? 1 : 0}|${c.props && c.props.invert ? 1 : 0}|${(c.props && c.props.solidColor) || ''}|${c.kind === 'compound' ? ((c.compound && c.compound.project && c.compound.project.tracks) || []).reduce((n, tr) => n + (tr.clips || []).length, 0) : 0}`);
    }
  }
  for (const m of state.project.markers || []) parts.push(`m:${m.id}:${m.time}:${m.type}:${m.source || ''}:${m.label || ''}`);
  return parts.join(';');
}

/* ---------------- Snapping ---------------- */

function snapCandidates(excludeClipId) {
  const pps = state.timelineZoom || 70;
  const list = [{ time: state.playhead, kind: 'playhead' }, { time: 0, kind: 'start' }];
  for (const track of state.project.tracks) {
    for (const c of track.clips) {
      if (c.id === excludeClipId) continue;
      list.push({ time: c.start, kind: 'clip' });
      list.push({ time: c.start + c.duration, kind: 'clip' });
    }
  }
  for (const m of state.project.markers || []) list.push({ time: m.time, kind: m.type === 'beat' ? 'beat' : 'marker' });
  return list;
}

/** Snap a raw time to nearby candidates. Returns {time, kind} or null. */
function findSnap(raw, excludeClipId, altKey) {
  if (state.snapEnabled === false || altKey) return null;
  const pps = state.timelineZoom || 70;
  const thresh = SNAP_PX / pps;
  let best = null;
  for (const cand of snapCandidates(excludeClipId)) {
    const d = Math.abs(cand.time - raw);
    if (d <= thresh && (!best || d < best.dist)) best = { time: cand.time, kind: cand.kind, dist: d };
  }
  return best;
}

function beatStep() {
  const pps = state.timelineZoom || 70;
  return chooseTickStep(pps);
}

let snapLineEl = null;
function showSnapLine(time, kind) {
  if (!snapLineEl || !snapLineEl.isConnected) {
    snapLineEl = document.createElement('div');
    snapLineEl.className = 'tl-snap-line';
    snapLineEl.id = 'tl-snap-line';
    tlContent.appendChild(snapLineEl);
  }
  if (time == null) {
    snapLineEl.style.display = 'none';
    return;
  }
  const pps = state.timelineZoom || 70;
  snapLineEl.style.display = 'block';
  snapLineEl.style.left = `${time * pps}px`;
  snapLineEl.dataset.kind = kind || '';
}
function hideSnapLine() { if (snapLineEl) snapLineEl.style.display = 'none'; }

/* ---------------- Playhead & scroll sync ---------------- */

function updatePlayhead() {
  const ph = $('#tl-playhead');
  if (!ph || !state.project) return;
  const pps = state.timelineZoom || 70;
  const x = (state.playhead || 0) * pps;
  ph.style.left = `${x}px`;
  ph.classList.toggle('is-near-start', x < 10);
  const cap = ph.querySelector('.tl-playhead-label');
  if (cap) cap.textContent = fmtTC(state.playhead, state.project.fps || 30);
  // Follow the playhead while playing.
  if (state.playing && tlScroll && !tlScroll.__userScrolling) {
    const left = tlScroll.scrollLeft;
    const right = left + tlScroll.clientWidth;
    if (x > right - 70) tlScroll.scrollLeft = x - tlScroll.clientWidth * 0.25;
    else if (x < left + 10) tlScroll.scrollLeft = Math.max(0, x - 40);
  }
}

function syncHeadersScroll() {
  if (!headersEl || !tlScroll) return;
  headersEl.scrollTop = tlScroll.scrollTop;
}

export function scrollToPlayhead() {
  if (!tlScroll) return;
  const pps = state.timelineZoom || 70;
  const x = state.playhead * pps;
  tlScroll.scrollLeft = Math.max(0, x - tlScroll.clientWidth * 0.3);
}

export function zoomTimelineBy(factor) {
  setTimelineZoom((state.timelineZoom || 70) * factor);
}

export function setTimelineZoom(pps, anchorTime = null) {
  const next = clamp(Number(pps) || 70, MIN_PPS, MAX_PPS);
  if (Math.abs(next - state.timelineZoom) < 0.01) return;
  const anchor = anchorTime != null ? anchorTime : state.playhead;
  const before = tlScroll ? tlScroll.scrollLeft : 0;
  const viewOffset = tlScroll ? clamp(anchor * state.timelineZoom - before, 0, tlScroll.clientWidth) : 0;
  state.timelineZoom = round(next, 2);
  renderTimeline();
  if (tlScroll) tlScroll.scrollLeft = Math.max(0, anchor * state.timelineZoom - viewOffset);
  emit('ui', { timelineZoom: true });
}

export function fitTimeline() {
  if (!tlScroll) return;
  const span = timelineSpan();
  const pps = clamp((tlScroll.clientWidth - 28) / Math.max(4, span - 0.6), MIN_PPS, MAX_PPS);
  state.timelineZoom = round(pps, 2);
  renderTimeline();
  tlScroll.scrollLeft = 0;
  emit('ui', { timelineZoom: true });
}

/* ---------------- Toolbar ---------------- */

function renderToolbar() {
  const bar = $('#tl-toolbar');
  if (!bar) return;
  if (!bar.__wheelBound) {
    bar.__wheelBound = true;
    bar.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && bar.scrollWidth > bar.clientWidth + 1) {
        e.preventDefault();
        bar.scrollLeft += e.deltaY;
      }
    }, { passive: false });
  }
  bar.innerHTML = '';
  const addBtn = (id, iconName, label, title, onClick, opts = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = `tl-${id}`;
    b.className = `tl-tool ${opts.className || ''} ${opts.active ? 'active' : ''}`;
    b.title = title || label;
    b.innerHTML = `${icon(iconName)}<span class="tl-tool-label">${escapeHtml(label)}</span>`;
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
    bar.appendChild(b);
    return b;
  };
  const sep = () => { const s = document.createElement('span'); s.className = 'tl-tool-sep'; bar.appendChild(s); };

  addBtn('split', 'split', 'Split', 'Split clip at playhead (Ctrl+B)', () => splitSelectedAtPlayhead());
  addBtn('freeze', 'freeze', 'Freeze', 'Freeze frame at playhead — adds a 2 s frozen still on a new track above; the original clip stays untouched (F)', () => freezeFrameAtPlayhead());
  addBtn('dup', 'copy', 'Duplicate', 'Duplicate selected clip onto a new track above the original (Ctrl+D)', () => duplicateSelectedClip());
  addBtn('delete', 'trash', 'Delete', 'Delete selected clip (Delete)', () => deleteSelectedClip());
  sep();
  addBtn('beat', 'beat', 'Beat Marks', 'Auto-detect beats in the audio clip and add beat marks (B)', () => { autoBeatMarks(); });
  addBtn('beat-add', 'beat', '+ Beat', 'Add a manual beat mark on the marker track at the playhead (Shift+B)', () => { addMarkerAtPlayhead('beat'); });
  addBtn('marker-add', 'marker', '+ Marker', 'Add a manual marker on the marker track at the playhead (M)', () => { addMarkerAtPlayhead('marker'); });
  addBtn('scene', 'scene', 'Scene Cuts', 'AI Scene Cutter (Luma Suite) — detect scene changes in the selected video clip, split and add scene markers', () => { openSceneCutterModal(); });
  sep();
  addBtn('adjust', 'adjustment', 'Adjustment', 'Add an adjustment layer at the playhead (Ctrl+Shift+A)', () => addAdjustmentClip());
  addBtn('text', 'text', 'Text', 'Add a text clip at the playhead (T)', () => addTextClip('title'));
  addBtn('camera', 'camera', '3D Camera', 'Add or select the 3D Camera. It moves only layers with 3D Layer turned on in their Transform settings', () => addCameraClip());
  addBtn('solid', 'palette', 'Solid', 'Add a solid colour layer — pick a colour first, extend it like infinite footage', () => openSolidModal());
  sep();
  addBtn('link', 'command', 'Link', 'Link selected layers so they move together on the timeline (e.g. text, audio and adjustment layers to a video layer)', () => linkSelectedClips('link'));
  addBtn('group', 'folder', 'Group', 'Group selected clips — clicking any member selects the whole group, and they move together', () => linkSelectedClips('group'));
  addBtn('compound', 'copy', 'Compound', 'Turn the selected layers into one reusable compound clip on a new track above', () => makeCompoundClipFromSelection());
  addBtn('snap', 'magnet', 'Snap', 'Snap clips to clip edges, the playhead and beat marks (N). Hold Alt while dragging to bypass.', () => {
    state.snapEnabled = state.snapEnabled === false;
    emit('ui', { snap: true });
    renderToolbar();
  }, { active: state.snapEnabled !== false, className: 'tl-tool-toggle' });
  addBtn('keyframes', 'diamond', 'Keyframes', 'Show or hide the keyframe track under the selected clip\'s track (U)', () => toggleKeyframesPanel(), { active: !!state.showKeyframes, className: 'tl-tool-toggle' });
  addBtn('graph', 'graph', 'Graph Editor', 'Select keyframes, then open the Ease Graph editor', () => {
    if (!(state.selectedKfs || []).length) { toast('Select one or more keyframes first.', 'info'); return; }
    setGraphOpen(!state.graphOpen);
  }, { className: 'tl-tool-graph' });
  if (state.activeBeats && state.activeBeats.bpm) {
    const badge = document.createElement('span');
    badge.className = 'tl-bpm-badge';
    badge.title = `Last beat detection: ${state.activeBeats.count} beats`;
    badge.innerHTML = `${icon('beat')}<span>${Math.round(state.activeBeats.bpm)} BPM</span>`;
    bar.appendChild(badge);
  }
  const spacer = document.createElement('span');
  spacer.className = 'tl-tool-spacer';
  bar.appendChild(spacer);

  // Zoom cluster.
  const zoomWrap = document.createElement('div');
  zoomWrap.className = 'tl-zoom';
  zoomWrap.innerHTML = `
    <button type="button" class="icon-btn tl-zoom-btn" id="tl-zoom-out" title="Zoom timeline out (-)">${icon('zoomOut')}</button>
    <input type="range" id="tl-zoom-range" class="tl-zoom-range" min="${MIN_PPS}" max="260" step="1" value="${clamp(state.timelineZoom, MIN_PPS, 260)}" aria-label="Timeline zoom">
    <button type="button" class="icon-btn tl-zoom-btn" id="tl-zoom-in" title="Zoom timeline in (=)">${icon('zoomIn')}</button>
    <button type="button" class="btn btn-ghost btn-xs tl-fit-btn" id="tl-zoom-fit" title="Fit timeline to window (0)">${icon('fit')}<span>Fit</span></button>
    <span class="tl-zoom-label" id="tl-zoom-label">${Math.round((state.timelineZoom / 70) * 100)}%</span>`;
  bar.appendChild(zoomWrap);
  zoomWrap.querySelector('#tl-zoom-out').addEventListener('click', () => zoomTimelineBy(0.8));
  zoomWrap.querySelector('#tl-zoom-in').addEventListener('click', () => zoomTimelineBy(1.25));
  zoomWrap.querySelector('#tl-zoom-fit').addEventListener('click', () => fitTimeline());
  const zr = zoomWrap.querySelector('#tl-zoom-range');
  zr.addEventListener('input', () => setTimelineZoom(Number(zr.value)));
}

/* ---------------- Ruler, markers & grid ---------------- */

function beginScrub(e, ppsRef) {
  e.preventDefault();
  const seekToEvent = (ev) => {
    const rect = tlContent.getBoundingClientRect();
    const pps = ppsRef.pps;
    const raw = (ev.clientX - rect.left) / pps;
    const maxT = Math.max(projectDuration(), 0);
    let t = clamp(raw, 0, Math.max(maxT, 0));
    const snap = findSnapAllowPlayhead(t, ev.altKey);
    if (snap) t = snap;
    seekTo(t);
  };
  // One playhead move per animation frame while dragging: a high-rate mouse
  // would otherwise fire dozens of seeks and decoder work every frame.
  let pendingEv = null;
  let raf = 0;
  const flush = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (pendingEv) { const ev = pendingEv; pendingEv = null; seekToEvent(ev); }
  };
  seekToEvent(e);
  const onMove = (ev) => {
    pendingEv = ev;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!pendingEv) return;
      const next = pendingEv;
      pendingEv = null;
      seekToEvent(next);
    });
  };
  const onUp = () => {
    flush();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

/** Keep the main-track clip boxes in sync with their packed start times during a drag. */
function syncMainDom(pps) {
  const main = state.project && state.project.tracks.find((t) => t.kind === 'main');
  if (!main || !tracksEl) return;
  const row = tracksEl.querySelector(`.tl-track[data-track-id="${main.id}"]`);
  if (!row) return;
  for (const c of main.clips) {
    const cel = row.querySelector(`.tl-clip[data-clip-id="${c.id}"]`);
    if (!cel) continue;
    cel.style.left = `${c.start * pps}px`;
    if (cel.classList.contains('trimming')) cel.style.width = `${Math.max(16, c.duration * pps)}px`;
  }
}

function attachScrub(el, ppsRef) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.tl-marker')) return;
    beginScrub(e, ppsRef);
  });
}

/** Light snapping for scrubbing: frame grid + a gentle pull to clip edges and marks. */
function findSnapAllowPlayhead(t, altKey) {
  if (state.snapEnabled === false || altKey) return t;
  const pps = state.timelineZoom || 70;
  const thresh = 6 / pps;
  let best = null;
  for (const c of snapCandidates(null)) {
    if (c.kind === 'playhead') continue;
    const d = Math.abs(c.time - t);
    if (d <= thresh && (!best || d < best.d)) best = { t: c.time, d };
  }
  return best ? best.t : t;
}

function renderRuler(pps, span) {
  const ruler = $('#tl-ruler');
  if (!ruler) return;
  ruler.innerHTML = '';
  const major = chooseTickStep(pps);
  const minor = major / 4;
  const limit = span + major;
  for (let i = 0; i * minor <= limit; i++) {
    const t = round(i * minor, 4);
    const x = t * pps;
    const isMajor = i % 4 === 0;
    const tick = document.createElement('div');
    tick.className = `tl-tick ${isMajor ? 'major' : 'minor'}`;
    tick.style.left = `${x}px`;
    if (isMajor) {
      const label = document.createElement('span');
      label.className = 'tl-tick-label';
      label.textContent = fmtRulerLabel(t, major);
      tick.appendChild(label);
    }
    ruler.appendChild(tick);
  }
  // Subtle project-end marker on the ruler.
  const end = projectDuration();
  if (end > 0.05) {
    const endEl = document.createElement('div');
    endEl.className = 'tl-project-end';
    endEl.style.left = `${end * pps}px`;
    endEl.title = `Project end · ${fmtClock(end)}`;
    ruler.appendChild(endEl);
  }
}

function renderMarkers(pps, tracksHost) {
  const lane = $('#tl-markers');
  if (lane) {
    lane.innerHTML = '';
    const markers = state.project.markers || [];
    for (const m of markers) {
      const el = document.createElement('button');
      el.type = 'button';
      const isBeat = m.type === 'beat';
      el.className = `tl-marker ${isBeat ? 'tl-marker-beat' : 'tl-marker-gen'} ${m.source === 'manual' ? 'tl-marker-manual' : ''}`;
      el.style.left = `${m.time * pps}px`;
      el.dataset.markerId = m.id;
      el.title = `${isBeat ? (m.source === 'manual' ? 'Manual beat' : 'Auto beat') : (m.label || 'Marker')} · ${fmtClock(m.time)} — click to jump, right-click to delete`;
      el.setAttribute('aria-label', el.title);
      el.innerHTML = isBeat
        ? `<span class="tl-beat-pin">${icon('beat')}</span>`
        : `<span class="tl-marker-flag">${escapeHtml(m.label || 'Marker')}</span>`;
      el.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.stopPropagation(); seekTo(m.time); } });
      el.addEventListener('click', (e) => e.stopPropagation());
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault(); e.stopPropagation();
        const total = (state.project.markers || []).length;
        showContextMenu(e.clientX, e.clientY, [
          { heading: `${isBeat ? 'Beat' : 'Marker'} · ${m.label || fmtClock(m.time)}` },
          { label: isBeat ? 'Delete Beat Mark' : 'Delete Marker', icon: 'trash', danger: true, onClick: () => deleteMarker(m.id) },
          { label: 'Delete Every Marker on the Marker Track', icon: 'trash', danger: true, badge: String(total), onClick: () => deleteAllMarkersOnTrack() },
        ]);
      });
      lane.appendChild(el);
    }
    lane.oncontextmenu = (e) => {
      if (e.target.closest('.tl-marker')) return;
      e.preventDefault(); e.stopPropagation();
      const total = (state.project.markers || []).length;
      showContextMenu(e.clientX, e.clientY, [
        { heading: 'Marker Track' },
        { label: 'Delete Every Marker on the Marker Track', icon: 'trash', danger: true, badge: String(total), disabled: total === 0, onClick: () => deleteAllMarkersOnTrack() },
        { separator: true },
        { label: 'Add Marker at Playhead', icon: 'marker', onClick: () => addMarkerAtPlayhead('marker') },
        { label: 'Add Manual Beat at Playhead', icon: 'beat', onClick: () => addMarkerAtPlayhead('beat') },
      ]);
    };
  }
  // Beat lines behind the clips.
  const overlay = document.createElement('div');
  overlay.className = 'tl-beat-lines';
  for (const m of state.project.markers || []) {
    if (m.type !== 'beat') continue;
    const line = document.createElement('div');
    line.className = 'tl-beat-line';
    line.style.left = `${m.time * pps}px`;
    overlay.appendChild(line);
  }
  tracksHost.appendChild(overlay);
}

/* ---------------- Track headers ---------------- */

function renderTrackHeads() {
  const host = $('#tl-track-heads');
  if (!host) return;
  host.innerHTML = '';
  for (const track of state.project.tracks) {
    const isAudio = track.kind === 'audio';
    const row = document.createElement('div');
    row.className = `tl-track-head tl-head-${track.kind} ${track.hidden ? 'is-hidden-track' : ''} ${track.locked ? 'is-locked' : ''}`;
    row.style.height = `${TRACK_H}px`;
    row.dataset.trackId = track.id;
    row.title = TRACK_HINTS[track.kind] || '';
    row.innerHTML = `
      <span class="tl-head-ic">${icon(TRACK_ICONS[track.kind] || 'media')}</span>
      <div class="tl-head-text"><strong>${escapeHtml(track.name)}</strong><span>${track.clips.length} clip${track.clips.length === 1 ? '' : 's'}${track.kind === 'main' ? ' · magnet on' : ''}</span></div>
      <div class="tl-head-btns">
        ${track.kind === 'main' ? `<span class="tl-head-btn tl-head-magnet is-on" title="Main track magnet is always on — main clips stay joined with no gaps">${icon('magnet')}</span>` : ''}
        ${isAudio
          ? `<button type="button" class="icon-btn tl-head-btn ${track.muted ? 'is-off' : ''}" data-flag="muted" title="${track.muted ? 'Unmute' : 'Mute'} ${escapeHtml(track.name)}">${icon(track.muted ? 'mute' : 'volume')}</button>`
          : `<button type="button" class="icon-btn tl-head-btn ${track.hidden ? 'is-off' : ''}" data-flag="hidden" title="${track.hidden ? 'Show' : 'Hide'} ${escapeHtml(track.name)}">${icon(track.hidden ? 'eyeOff' : 'eye')}</button>`}
        <button type="button" class="icon-btn tl-head-btn ${track.locked ? 'is-on' : ''}" data-flag="locked" title="${track.locked ? 'Unlock' : 'Lock'} ${escapeHtml(track.name)}">${icon(track.locked ? 'lock' : 'unlock')}</button>
      </div>`;
    row.querySelectorAll('[data-flag]').forEach((b) => {
      b.addEventListener('click', (e) => { e.stopPropagation(); toggleTrackFlag(track.id, b.dataset.flag); });
    });
    host.appendChild(row);
  }
}

/* ---------------- Clip elements ---------------- */

function waveformSvg(seed) {
  let h = 0;
  for (let i = 0; i < String(seed).length; i++) h = (h * 31 + String(seed).charCodeAt(i)) >>> 0;
  const bars = 56;
  let rects = '';
  for (let i = 0; i < bars; i++) {
    h = (h * 1664525 + 1013904223) >>> 0;
    const env = Math.sin((i / (bars - 1)) * Math.PI) * 0.62 + 0.38;
    const amp = (0.22 + ((h >>> 9) % 1000) / 1000 * 0.78) * env;
    const bh = Math.max(8, amp * 88);
    const x = i * (100 / bars) + 0.25;
    rects += `<rect x="${x.toFixed(2)}" y="${(50 - bh / 2).toFixed(1)}" width="${(100 / bars - 0.6).toFixed(2)}" height="${bh.toFixed(1)}" rx="0.5"/>`;
  }
  return `<svg class="clip-wave" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${rects}</svg>`;
}

function clipBadgeHtml(clip) {
  const parts = [];
  const kfCount = Object.values(clip.keyframes || {}).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);
  if (clip.freeze) parts.push(`<span class="clip-badge clip-badge-freeze">${icon('freeze')}<span>Freeze</span></span>`);
  if (clip.kind === 'solid') parts.push(`<span class="clip-badge clip-badge-solid" title="Solid colour layer">${icon('palette')}<span>Solid</span></span>`);
  if (clip.kind === 'compound') parts.push(`<span class="clip-badge clip-badge-compound" title="Compound clip — contains nested layers">${icon('copy')}<span>Compound</span></span>`);
  if (clip.kind === 'camera') parts.push(`<span class="clip-badge clip-badge-camera" title="3D Camera layer — affects 3D layers only">${icon('camera')}<span>3D</span></span>`);
  if (clip.kind !== 'camera' && clip.props && clip.props.is3D) parts.push(`<span class="clip-badge clip-badge-3d" title="3D Layer — the 3D Camera moves this layer">${icon('camera')}<span>3D</span></span>`);
  if (clip.kind === 'video' && clip.reverse) parts.push(`<span class="clip-badge clip-badge-reverse" title="Reverse video is on">↔<span>Reverse</span></span>`);
  if (clip.kind === 'video' && timeRemapActive(clip)) parts.push(`<span class="clip-badge clip-badge-remap" title="Time remap is on">${icon('graph')}<span>Remap</span></span>`);
  if (clip.kind === 'video' && Math.abs((clip.speed || 1) - 1) > 0.01 && !timeRemapActive(clip)) parts.push(`<span class="clip-badge">${Number(clip.speed.toFixed(2))}×</span>`);
  if (clip.props && clip.props.invert) parts.push(`<span class="clip-badge" title="Invert colours is on">Invert</span>`);
  if (clip.props && clip.props.flipH) parts.push(`<span class="clip-badge" title="Mirrored horizontally">⇆</span>`);
  if (clip.props && clip.props.flipV) parts.push(`<span class="clip-badge" title="Mirrored vertically">⇅</span>`);
  if (clip.linkId) parts.push(`<span class="clip-badge clip-badge-link" title="Linked layer — moves with its linked layers">${icon('command')}<span>Link</span></span>`);
  if (clip.groupId) parts.push(`<span class="clip-badge clip-badge-group" title="Grouped — click selects the whole group">${icon('folder')}<span>Group</span></span>`);
  if (clip.voiceAi === 'isolate') parts.push(`<span class="clip-badge clip-badge-voice" title="AI voice isolation on"><span>Voice Iso</span></span>`);
  else if (clip.voiceAi === 'remove') parts.push(`<span class="clip-badge clip-badge-voice" title="AI voice removal on"><span>Voice Out</span></span>`);
  if (clip.faceTrack && clip.faceTrack.frames) parts.push(`<span class="clip-badge clip-badge-facetrack" title="AI face track keys">${icon('sparkle')}<span>Face</span></span>`);
  if ((clip.effects || []).length) {
    const fxActive = clip.effects.filter((f) => f.enabled !== false);
    const fxPreviewOnly = fxActive.filter((f) => { const d = effectById(f.effectId); return d && d.previewOnly; }).length;
    parts.push(`<span class="clip-badge${fxPreviewOnly ? ' clip-badge-preview-only' : ''}" title="${fxActive.length} active effect(s)${fxPreviewOnly ? ` — ${fxPreviewOnly} rendered frame by frame in MP4 export` : ''}">${icon('effects')}${clip.effects.length}</span>`);
  }
  if (kfCount) parts.push(`<span class="clip-badge clip-badge-kf" title="${kfCount} keyframe${kfCount === 1 ? '' : 's'}">${icon('diamond')}${kfCount}</span>`);
  return parts.join('');
}

function clipThumbStyle(clip, asset) {
  if (!asset || (asset.kind !== 'video' && asset.kind !== 'image')) return '';
  const url = asset.kind === 'video' ? `/api/media/thumb/${encodeURIComponent(asset.id)}` : `/api/media/file/${encodeURIComponent(asset.id)}`;
  return `--clip-thumb: url("${url}");`;
}

/* ---------------- Real audio waveform (lazy cached peaks) ---------------- */

const waveformCache = new Map();

function peaksSvg(peaks) {
  if (!Array.isArray(peaks) || !peaks.length) return waveformSvg('empty');
  const bars = Math.min(120, Math.max(36, peaks.length));
  let rects = '';
  for (let i = 0; i < bars; i++) {
    const a = Math.floor((i / bars) * peaks.length);
    const b = Math.max(a + 1, Math.floor(((i + 1) / bars) * peaks.length));
    let mx = 0;
    for (let j = a; j < b && j < peaks.length; j++) mx = Math.max(mx, Math.abs(Number(peaks[j]) || 0));
    const amp = Math.max(0.04, Math.min(1, Math.pow(mx, 0.72)));
    const bh = Math.max(5, amp * 92);
    const x = (i / bars) * 100;
    rects += `<rect x="${(x + 0.18).toFixed(2)}" y="${(50 - bh / 2).toFixed(1)}" width="${(100 / bars - 0.36).toFixed(2)}" height="${bh.toFixed(1)}" rx="0.5"/>`;
  }
  return `<svg class="clip-wave clip-wave-real" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${rects}</svg>`;
}

function loadWaveform(assetId, cb) {
  if (!assetId) { cb(null); return; }
  let entry = waveformCache.get(assetId);
  if (entry && entry.status === 'ok') { cb(entry.peaks); return; }
  if (entry && entry.status === 'error') { cb(null); return; }
  if (entry && entry.status === 'loading') { entry.waiters.push(cb); return; }
  entry = { status: 'loading', peaks: null, waiters: [cb] };
  waveformCache.set(assetId, entry);
  fetch(`/api/media/waveform/${encodeURIComponent(assetId)}`)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((data) => {
      entry.status = 'ok';
      entry.peaks = Array.isArray(data.peaks) ? data.peaks : [];
      for (const fn of entry.waiters) { try { fn(entry.peaks); } catch (_) { /* ignore */ } }
      entry.waiters = [];
    })
    .catch(() => {
      entry.status = 'error';
      for (const fn of entry.waiters) { try { fn(null); } catch (_) { /* ignore */ } }
      entry.waiters = [];
    });
}

function mountRealWaveform(wrap, assetId) {
  if (!wrap) return;
  loadWaveform(assetId, (peaks) => {
    if (!wrap.isConnected && !wrap.parentElement) return;
    if (wrap.closest('.tl-clip')) {
      wrap.classList.add('has-real-wave');
      wrap.innerHTML = peaks && peaks.length ? peaksSvg(peaks) : `<span class="clip-wave-empty">${icon('waveform')}<span>No waveform data</span></span>`;
      wrap.dataset.waveReady = '1';
    }
  });
}

/* ---------------- Clip context menu ---------------- */

function openClipContextMenu(e, clip, track) {
  e.preventDefault();
  e.stopPropagation();
  if (!isClipSelected(clip.id)) selectClip(clip.id);
  const asset = clip.assetId ? getAsset(clip.assetId) : null;
  const selCount = selectedClips().length || 1;
  const many = selCount > 1;
  const visual = clip.kind === 'video' || clip.kind === 'image';
  const isAudio = clip.kind === 'audio';
  const inClip = state.playhead >= clip.start - 0.02 && state.playhead <= clip.start + clip.duration + 0.02;
  const kfCount = Object.values(clip.keyframes || {}).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);
  const layerMarks = clip.markers || [];
  const items = [
    { heading: many ? `${selCount} clips selected` : clip.name },
    { label: many ? `Cut ${selCount} Clips` : 'Cut', icon: 'scissors', shortcut: 'Ctrl+X', disabled: track.locked, onClick: () => cutSelectedClips() },
    { label: many ? `Copy ${selCount} Clips` : 'Copy', icon: 'copy', shortcut: 'Ctrl+C', onClick: () => copySelectedClips() },
    { label: 'Paste', icon: 'paste', shortcut: 'Ctrl+V', disabled: !hasClipClipboard(), onClick: () => pasteClips() },
    { label: many ? `Duplicate ${selCount} Clips` : 'Duplicate', icon: 'copy', shortcut: 'Ctrl+D', onClick: () => duplicateSelectedClip() },
    { label: many ? `Delete ${selCount} Clips` : 'Delete', icon: 'trash', shortcut: 'Delete', danger: true, onClick: () => deleteSelectedClip() },
    { separator: true },
    { label: 'Split at Playhead', icon: 'split', shortcut: 'Ctrl+B', disabled: state.playhead <= clip.start + 0.02 || state.playhead >= clip.start + clip.duration - 0.02, onClick: () => splitSelectedAtPlayhead() },
  ];
  if (clip.kind === 'video') {
    const hasAudio = !!(asset && asset.hasAudio);
    items.push({ separator: true });
    items.push({ label: clip.audioDetached ? 'Audio Already Extracted' : 'Extract Audio to Audio Layer', icon: 'audio',
      disabled: clip.audioDetached || !hasAudio, onClick: () => extractAudioFromClip(clip.id),
      badge: !hasAudio ? 'No audio' : '',
    });
    items.push({ label: clip.reverse ? 'Disable Reverse Video' : 'Reverse Video', icon: 'loop', checked: !!clip.reverse, onClick: () => toggleClipFlag(clip.id, 'reverse', 'Reverse Video') });
    items.push({ label: timeRemapActive(clip) ? 'Disable Time Remap' : 'Enable Time Remap', icon: 'graph', checked: timeRemapActive(clip), onClick: () => setTimeRemapEnabled(clip.id, !timeRemapActive(clip)) });
    items.push({ label: clip.faceTrack ? 'AI Face Tracker (Re-track)…' : 'AI Face Tracker…', icon: 'sparkle', badge: clip.faceTrack && clip.faceTrack.frames ? `${clip.faceTrack.frames}f` : '', onClick: () => openFaceStudio(clip.id) });
  }
  if (isAudio) {
    items.push({ separator: true });
    items.push({ label: 'AI Isolate Voice', icon: 'sparkle', checked: clip.voiceAi === 'isolate', onClick: () => setVoiceAi(clip.id, clip.voiceAi === 'isolate' ? '' : 'isolate') });
    items.push({ label: 'AI Remove Voice', icon: 'sparkle', checked: clip.voiceAi === 'remove', onClick: () => setVoiceAi(clip.id, clip.voiceAi === 'remove' ? '' : 'remove') });
    items.push({ label: clip.showWaveform ? 'Hide Waveform' : 'Show Waveform', icon: 'waveform', checked: !!clip.showWaveform, onClick: () => toggleClipWaveform(clip.id) });
  }
  const canQuickVisual = (clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'solid' || clip.kind === 'compound' || clip.kind === 'text');
  if (canQuickVisual) {
    items.push({ separator: true });
    items.push({ label: 'Mirror Horizontally', icon: 'loop', checked: !!(clip.props && clip.props.flipH), onClick: () => toggleClipFlag(clip.id, 'flipH', 'Mirror Horizontal') });
    items.push({ label: 'Mirror Vertically', icon: 'loop', checked: !!(clip.props && clip.props.flipV), onClick: () => toggleClipFlag(clip.id, 'flipV', 'Mirror Vertical') });
    items.push({ label: 'Invert Colours', icon: 'palette', checked: !!(clip.props && clip.props.invert), onClick: () => toggleClipFlag(clip.id, 'invert', 'Invert Colours') });
  }
  if (clip.kind === 'video' || clip.kind === 'image') {
    items.push({ label: 'AI Auto Center Clip', icon: 'sparkle', onClick: () => autoCenterClip(clip.id) });
  }
  if (clip.kind === 'compound') {
    items.push({ separator: true });
    items.push({ label: 'Release Compound Clip', icon: 'folder', onClick: () => releaseCompoundClip(clip.id) });
  }
  items.push({ separator: true });
  items.push({ label: many ? `Link ${selCount} Layers` : 'Link Layers', icon: 'command', disabled: selCount < 2, onClick: () => linkSelectedClips('link') });
  items.push({ label: many ? `Group ${selCount} Clips` : 'Group with Selected', icon: 'folder', disabled: selCount < 2, onClick: () => linkSelectedClips('group') });
  if (clip.linkId || clip.groupId) items.push({ label: 'Unlink / Ungroup', icon: 'scissors', onClick: () => unlinkSelectedClips() });
  items.push({ label: many ? `Make Compound Clip from ${selCount} Layers` : 'Make Compound Clip', icon: 'copy', disabled: isAudio, onClick: () => makeCompoundClipFromSelection() });
  if (visual) {
    items.push({ separator: true });
    items.push({ label: 'Fit to Comp Size', icon: 'fit', onClick: () => fitClipToComp(clip.id, 'size') });
    items.push({ label: 'Fit to Comp Width', icon: 'crop', onClick: () => fitClipToComp(clip.id, 'width') });
    items.push({ label: 'Fit to Comp Height', icon: 'crop', onClick: () => fitClipToComp(clip.id, 'height') });
  }
  if (!isAudio) {
    items.push({ separator: true });
    items.push({ label: 'Copy Effects', icon: 'effects', disabled: !(clip.effects || []).length, badge: clip.effects && clip.effects.length ? String(clip.effects.length) : '', onClick: () => copyEffectsFromClip(clip.id) });
    items.push({ label: many ? `Paste Effects to ${selCount} Clips` : 'Paste Effects', icon: 'effects', disabled: !hasCopiedEffects(), onClick: () => pasteEffectsToClip() });
    items.push({ label: 'Copy Keyframes', icon: 'diamond', disabled: kfCount === 0, badge: kfCount ? String(kfCount) : '', onClick: () => copyKeyframesFromClip(clip.id) });
    items.push({ label: many ? `Paste Keyframes to ${selCount} Clips` : 'Paste Keyframes', icon: 'diamond', disabled: !hasCopiedKeyframes(), onClick: () => pasteKeyframesToClip() });
    items.push({ label: 'Adjust Keyframes to Clip Length', icon: 'crop', disabled: kfCount === 0, onClick: () => fitKeyframesToClipLength(clip.id) });
  }
  items.push({ separator: true });
  items.push({ label: 'Add Layer Marker at Playhead', icon: 'marker', disabled: !inClip, onClick: () => addLayerMarker(clip.id, 'marker') });
  items.push({ label: 'Add Layer Beat at Playhead', icon: 'beat', disabled: !inClip, onClick: () => addLayerMarker(clip.id, 'beat') });
  items.push({ label: 'Delete All Markers on This Layer', icon: 'trash', danger: true, disabled: layerMarks.length === 0, badge: layerMarks.length ? String(layerMarks.length) : '', onClick: () => deleteAllLayerMarkers(clip.id) });
  items.push({ separator: true });
  items.push({ label: 'Select All Clips', icon: 'layers', shortcut: 'Ctrl+A', onClick: () => selectAllClips() });
  showContextMenu(e.clientX, e.clientY, items, { menuClass: 'clip-ctx-menu' });
}

function makeClipEl(clip, track, pps) {
  const el = document.createElement('div');
  const isVisualAsset = clip.assetId && clip.kind !== 'text' && clip.kind !== 'adjustment' && clip.kind !== 'audio' && clip.kind !== 'solid' && clip.kind !== 'compound';
  el.className = `tl-clip tl-clip-${clip.kind}${clip.freeze ? ' is-freeze' : ''}${isVisualAsset ? ' has-thumb' : ''}${clip.kind === 'solid' ? ' has-solid' : ''}${clip.kind === 'compound' ? ' has-compound' : ''}${isClipSelected(clip.id) ? ' selected' : ''}${track.hidden ? ' is-hidden-track' : ''}${track.locked ? ' is-locked' : ''}`;
  el.dataset.clipId = clip.id;
  el.tabIndex = 0;
  el.style.left = `${clip.start * pps}px`;
  el.style.width = `${Math.max(16, clip.duration * pps)}px`;
  const asset = clip.assetId ? getAsset(clip.assetId) : null;
  if (isVisualAsset) el.style.cssText += clipThumbStyle(clip, asset);
  if (clip.kind === 'solid') el.style.setProperty('--clip-solid', (clip.props && clip.props.solidColor) || '#ff5b5b');

  const kfTimes = [];
  const seen = new Set();
  for (const arr of Object.values(clip.keyframes || {})) {
    for (const k of arr || []) {
      const key = Math.round(k.t * 1000);
      if (!seen.has(key) && k.t >= 0 && k.t <= clip.duration) { seen.add(key); kfTimes.push(k.t); }
    }
  }
  kfTimes.sort((a, b) => a - b);
  const kfMarksHtml = kfTimes.slice(0, 60).map((t) => `<span class="clip-kf-tick" style="left:${clip.duration > 0 ? (t / clip.duration) * 100 : 0}%"></span>`).join('');

  const assetName = asset ? asset.name : '';
  el.title = `${clip.name}${clip.freeze ? ' (Freeze frame)' : ''}\n${fmtClock(clip.start)} → ${fmtClock(clip.start + clip.duration)} · ${fmtDur(clip.duration)}${assetName ? ` · ${assetName}` : ''}\nDrag to move · drag up or down to make a new track · drag edges to trim`;

  const transDef = clip.transitionOut && clip.transitionOut.id ? clip.transitionOut.id : null;
  let transBadge = '';
  if (transDef) {
    transBadge = `<span class="clip-trans-badge" title="Transition to next clip">${icon('transitions')}<span>${escapeHtml(transDef.replace(/-/g, ' '))}</span></span>`;
  }

  const layerMarksHtml = (clip.markers || []).map((m) => {
    const pct = clip.duration > 0 ? clamp((m.time / clip.duration) * 100, 0, 100) : 0;
    const mb = m.type === 'beat';
    return `<button type="button" class="clip-layer-marker${mb ? ' is-beat' : ''}" data-layer-marker="${escapeHtml(m.id)}" style="left:${pct.toFixed(2)}%" title="${escapeHtml(`${mb ? 'Layer beat' : 'Layer marker'} · ${m.label || ''} · ${fmtClock(clip.start + m.time)}`)}" aria-label="${escapeHtml(m.label || 'Layer marker')}">${icon(mb ? 'beat' : 'marker')}</button>`;
  }).join('');
  let extra = '';
  if (clip.kind === 'audio') {
    // Waveform is opt-in from the audio layer's right-click menu: "Show Waveform".
    // "Hide Waveform" removes the bars completely.
    extra = clip.showWaveform
      ? `<div class="clip-wave-wrap has-real-wave" data-wave-asset="${escapeHtml(clip.assetId || '')}"><span class="clip-wave-loading">${icon('waveform')}<span>Loading waveform…</span></span></div>`
      : '';
  }
  else if (clip.kind === 'text') extra = `<div class="clip-pattern clip-pattern-text"></div>`;
  else if (clip.kind === 'adjustment') extra = `<div class="clip-pattern clip-pattern-adjust"></div>`;
  else if (clip.kind === 'solid') extra = `<div class="clip-pattern clip-pattern-solid"></div>`;
  else if (clip.kind === 'compound') extra = `<div class="clip-pattern clip-pattern-compound"></div>`;
  else if (clip.kind === 'camera') extra = `<div class="clip-pattern clip-pattern-camera"></div>`;
  const compoundLayers = clip.kind === 'compound' && clip.compound && clip.compound.project ? (clip.compound.project.tracks || []).reduce((n, tr) => n + (tr.clips || []).length, 0) : 0;
  const subLine = clip.kind === 'text'
    ? `<div class="clip-sub">${escapeHtml(String((clip.props && clip.props.text) || '').split('\n')[0].slice(0, 42))}</div>`
    : clip.kind === 'adjustment' ? `<div class="clip-sub">Affects tracks below</div>`
    : clip.kind === 'solid' ? `<div class="clip-sub">Solid layer · ${String((clip.props && clip.props.solidColor) || '').toUpperCase()}</div>`
    : clip.kind === 'compound' ? `<div class="clip-sub">${compoundLayers} nested layer${compoundLayers === 1 ? '' : 's'}</div>`
    : clip.kind === 'camera' ? `<div class="clip-sub">Moves 3D layers only</div>`
    : (clip.kind === 'audio' && asset ? `<div class="clip-sub">${escapeHtml(asset.name)}</div>` : '');

  el.innerHTML = `
    <div class="clip-thumb-bg"></div>
    ${extra}
    <div class="clip-shade"></div>
    <div class="clip-top">
      <span class="clip-title">${icon(kindIcon(clip.kind))}<span class="clip-name">${escapeHtml(clip.name)}</span></span>
      <span class="clip-badges">${clipBadgeHtml(clip)}</span>
    </div>
    ${subLine}
    ${transBadge}
    <div class="clip-kf-marks">${kfMarksHtml}</div>
    <div class="clip-layer-markers">${layerMarksHtml}</div>
    <div class="clip-handle clip-handle-l" data-handle="left" title="Drag to trim the start"><span></span></div>
    <div class="clip-handle clip-handle-r" data-handle="right" title="Drag to trim the end"><span></span></div>`;

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const layerMarkEl = e.target.closest('.clip-layer-marker');
    if (layerMarkEl) {
      e.preventDefault(); e.stopPropagation();
      const mk = (clip.markers || []).find((x) => x.id === layerMarkEl.dataset.layerMarker);
      if (mk) seekTo(clip.start + mk.time);
      return;
    }
    const handle = e.target.closest('.clip-handle');
    e.stopPropagation();
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    if (additive) {
      // Ctrl/Cmd (or Shift) click toggles this clip in the multi-selection.
      e.preventDefault();
      selectClip(clip.id, { additive: true });
      return;
    }
    if (!isClipSelected(clip.id)) selectClip(clip.id);
    if (handle) {
      e.preventDefault();
      startTrim(el, clip.id, track.id, handle.dataset.handle, e, pps);
    } else {
      startClipMove(el, clip.id, track.id, e, pps);
    }
  });
  el.addEventListener('contextmenu', (e) => {
    const layerMarkEl = e.target.closest('.clip-layer-marker');
    if (layerMarkEl) {
      e.preventDefault(); e.stopPropagation();
      const mk = (clip.markers || []).find((x) => x.id === layerMarkEl.dataset.layerMarker);
      if (!mk) return;
      const isBeat = mk.type === 'beat';
      showContextMenu(e.clientX, e.clientY, [
        { heading: `${isBeat ? 'Layer beat' : 'Layer marker'} · ${mk.label || fmtClock(clip.start + mk.time)}` },
        { label: isBeat ? 'Delete Layer Beat' : 'Delete Layer Marker', icon: 'trash', danger: true, onClick: () => deleteLayerMarker(clip.id, mk.id) },
        { label: 'Delete All Markers on This Layer', icon: 'trash', danger: true, badge: String((clip.markers || []).length), onClick: () => deleteAllLayerMarkers(clip.id) },
      ]);
      return;
    }
    openClipContextMenu(e, clip, track);
  });
  const waveWrap = el.querySelector('.clip-wave-wrap.has-real-wave');
  if (waveWrap) mountRealWaveform(waveWrap, clip.assetId || '');
  el.addEventListener('dblclick', (e) => { e.stopPropagation(); selectClip(clip.id, { keepTab: true }); });
  el.addEventListener('keydown', (e) => {
    if (e.target !== el) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectClip(clip.id); }
  });
  return el;
}

const ROW_EDGE_ZONE = 0.24;
// Inside the clip's own row, edge zones only count once the pointer really
// moves up or down; a plain horizontal drag must stay on the same track.
const SAME_ROW_NEW_TRACK_DY = 8;

/** Work out whether the pointer is over a compatible track or in a new-track slot. */
function resolveVerticalPlan(clientY, clip, start, startY = clientY) {
  if (!tracksEl) return { type: 'new', insertAt: 0 };
  const tracks = state.project.tracks;
  const rows = $$('.tl-track[data-track-id]', tracksEl);
  if (!rows.length) return { type: 'new', insertAt: 0 };
  let hoverRow = null;
  let edge = 0;
  let slot = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].getBoundingClientRect();
    if (clientY < r.top) { slot = i; break; }
    if (clientY <= r.bottom) {
      hoverRow = rows[i];
      edge = (clientY - r.top) / Math.max(1, r.height);
      break;
    }
  }
  if (!hoverRow) {
    const idx = slot == null ? tracks.length : slot;
    return { type: 'new', insertAt: idx };
  }
  const track = tracks.find((t) => t.id === hoverRow.dataset.trackId);
  if (!track) return { type: 'new', insertAt: tracks.length };
  const idx = tracks.indexOf(track);
  const makeNew = (where) => ({ type: 'new', insertAt: where === 'before' ? idx : idx + 1 });
  const src = getClipTrack(clip.id);
  const sameSourceRow = !!(src && src.track.id === track.id);
  const verticalIntent = Math.abs(clientY - startY) >= SAME_ROW_NEW_TRACK_DY;
  if (edge < ROW_EDGE_ZONE) {
    if (sameSourceRow && !verticalIntent) return { type: 'existing', track, sameTrack: true };
    return makeNew('before');
  }
  if (edge > 1 - ROW_EDGE_ZONE) {
    if (sameSourceRow && !verticalIntent) return { type: 'existing', track, sameTrack: true };
    return makeNew('after');
  }
  if (sameSourceRow) return { type: 'existing', track, sameTrack: true };
  // The main track never collides: a dropped clip is inserted where it lands
  // and the whole track re-packs without gaps.
  if (trackAcceptsClip(track, clip) && (track.kind === 'main' || trackRangeFree(track, start, clip.duration, clip.id))) {
    return { type: 'existing', track, sameTrack: false };
  }
  // Incompatible, locked or occupied row: make a new track next to it.
  return makeNew(edge < 0.5 ? 'before' : 'after');
}

function startClipMove(el, clipId, trackId, e, pps) {
  const found = getClipTrack(clipId);
  if (!found) return;
  const track = found.track;
  if (track.locked) { toast('This track is locked. Unlock it in the track header to move clips.', 'info'); return; }
  const clip = found.clip;
  const origStart = clip.start;
  const origDur = clip.duration;
  const mainHere = track.kind === 'main';
  const mainOrder = mainHere ? track.clips.filter((c) => c.id !== clipId).slice().sort((a, b) => a.start - b.start) : null;
  const mainOrigStarts = mainHere ? new Map(track.clips.map((c) => [c.id, c.start])) : null;
  // Linked layers and groups move together by the same horizontal delta.
  const moveGroup = linkedMoveClips(clipId);
  const linkedMode = moveGroup.length > 1;
  const groupOrig = linkedMode ? moveGroup.map((c) => ({ id: c.id, clip: c, start: c.start, el: tracksEl ? tracksEl.querySelector(`.tl-clip[data-clip-id="${c.id}"]`) : null })) : null;
  const moveGroupStart = linkedMode ? Math.min(...groupOrig.map((g) => g.start)) : origStart;
  const startX = e.clientX;
  const startY = e.clientY;
  const siblings = track.clips.filter((c) => c.id !== clipId);
  const prevEnd = siblings.filter((c) => c.start < origStart - 0.001).reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  const nextList = siblings.filter((c) => c.start > origStart + 0.001);
  const nextStart = nextList.length ? Math.min(...nextList.map((c) => c.start)) : Infinity;
  const fps = state.project.fps || 30;
  const identifier = `track-drop-${clipId}-${Date.now()}`;
  let started = false;
  let plan = null;
  let indicator = null;
  let highlighted = null;

  const clearDropVisuals = () => {
    if (highlighted) { highlighted.classList.remove('clip-drop-target'); highlighted = null; }
    for (const other of $$('.clip-drop-target', tracksEl)) other.classList.remove('clip-drop-target');
    for (const other of $$('.tl-track-head.clip-drop-target', headersEl)) other.classList.remove('clip-drop-target');
    if (indicator) indicator.classList.add('hidden');
  };
  const showDropVisuals = (p) => {
    clearDropVisuals();
    if (!p) return;
    if (p.type === 'existing') {
      if (p.sameTrack) return;
      highlighted = p.track.id ? (tracksEl.querySelector(`.tl-track[data-track-id="${p.track.id}"]`) || null) : null;
      if (highlighted) highlighted.classList.add('clip-drop-target');
      const head = headersEl ? headersEl.querySelector(`.tl-track-head[data-track-id="${p.track.id}"]`) : null;
      if (head) head.classList.add('clip-drop-target');
      return;
    }
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.className = 'tl-insert-line';
      indicator.id = identifier;
      indicator.innerHTML = `<span class="tl-insert-label">${icon('plus')}New track here</span>`;
      tracksEl.appendChild(indicator);
    }
    const rows = $$('.tl-track[data-track-id]', tracksEl);
    const hostRect = tracksEl.getBoundingClientRect();
    let y = 0;
    if (rows.length) {
      const idx = clamp(Number.isInteger(p.insertAt) ? p.insertAt : rows.length, 0, rows.length);
      const r = idx < rows.length ? rows[idx].getBoundingClientRect() : rows[rows.length - 1].getBoundingClientRect();
      y = (idx < rows.length ? r.top : r.bottom) - hostRect.top;
    }
    indicator.style.top = `${Math.max(0, y)}px`;
    indicator.classList.remove('hidden');
  };

  const onMove = (ev) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!started && Math.hypot(dx, dy) < 3) return;
    if (!started) {
      started = true;
      beginGesture('Move clip');
      el.classList.add('dragging');
      document.body.classList.add('tl-dragging');
    }
    const raw = Math.max(0, origStart + dx / pps);
    let target = raw;
    let snap = null;
    if (linkedMode) {
      // Whole group follows the primary clip; never pushes any member before 0.
      const clampedRaw = clamp(raw, moveGroupStart, 36000);
      target = clampedRaw;
      const s1 = findSnapAllowPlayhead(target, ev.altKey);
      if (s1 != null && Math.abs(s1 - target) < 8 / pps) { target = s1; snap = { time: s1, kind: '' }; }
      const delta = target - origStart;
      let safeDelta = delta;
      for (const g of groupOrig) safeDelta = Math.max(safeDelta, -g.start);
      for (const g of groupOrig) {
        g.clip.start = round(g.start + safeDelta, 4);
        if (g.el) g.el.style.left = `${g.clip.start * pps}px`;
      }
      const primary = groupOrig.find((g) => g.id === clipId);
      if (primary && primary.el) { /* primary element already moved above */ }
      showSnapLine(snap ? target : null, snap ? snap.kind : '');
      afterMutate('gesture', { live: true, timelineDrag: true });
      return;
    }
    if (mainHere) {
      // Main track magnet: a horizontal drag reorders the clip inside the
      // chain, so it always clings to its neighbours and no gap can open.
      // Dragging up or down off the row still moves it to another track.
      const vplan = resolveVerticalPlan(ev.clientY, clip, raw, startY);
      const stayOnMain = vplan.type === 'existing' && vplan.track && vplan.track.id === track.id;
      if (stayOnMain) {
        plan = { type: 'existing', track, sameTrack: true };
        const center = raw + origDur / 2;
        const order = mainOrder.slice();
        let idx = 0;
        for (let i = 0; i < order.length; i++) {
          const mid = order[i].start + order[i].duration / 2;
          if (center > mid) idx = i + 1;
        }
        order.splice(idx, 0, clip);
        let cursor = 0;
        for (const c of order) { c.start = round(cursor, 4); cursor += c.duration; }
        syncMainDom(pps);
        hideSnapLine();
        clearDropVisuals();
        afterMutate('gesture', { live: true, timelineDrag: true });
        return;
      }
      // Leaving the main row: close the gap right away behind the dragged clip.
      packMainTrackRaw(clipId);
      syncMainDom(pps);
    }
    const s1 = findSnap(raw, clipId, ev.altKey);
    if (s1) { target = s1.time; snap = s1; }
    else {
      const s2 = findSnap(raw + origDur, clipId, ev.altKey);
      if (s2) { target = s2.time - origDur; snap = s2; }
    }
    if (state.snapEnabled !== false && !ev.altKey) target = Math.round(target * fps) / fps;
    target = Math.max(0, target);
    plan = resolveVerticalPlan(ev.clientY, clip, target, startY);
    if (plan.type === 'existing' && plan.sameTrack) {
      const maxStart = nextStart === Infinity ? 36000 : Math.max(prevEnd, nextStart - origDur);
      target = clamp(target, prevEnd, maxStart);
      if (state.snapEnabled !== false && !ev.altKey) target = clamp(Math.round(target * fps) / fps, prevEnd, maxStart);
    }
    clip.start = round(Math.max(0, target), 4);
    el.style.left = `${clip.start * pps}px`;
    const nearStart = snap != null && Math.abs(snap.time - clip.start) < 0.02;
    const nearEnd = snap != null && Math.abs(snap.time - (clip.start + origDur)) < 0.02;
    showSnapLine(nearStart || nearEnd ? snap.time : null, snap ? snap.kind : '');
    showDropVisuals(plan);
    afterMutate('gesture', { live: true, timelineDrag: true });
  };
  const finish = (commitDrop) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    hideSnapLine();
    clearDropVisuals();
    if (indicator) { indicator.remove(); indicator = null; }
    document.body.classList.remove('tl-dragging');
    el.classList.remove('dragging');
    if (!started) return;
    if (!commitDrop && mainHere && mainOrigStarts) {
      // Cancelled reorder: put every main clip back where it started.
      for (const c of track.clips) {
        if (mainOrigStarts.has(c.id)) c.start = mainOrigStarts.get(c.id);
      }
      track.clips.sort((a, b) => a.start - b.start);
      syncMainDom(pps);
    }
    if (linkedMode) {
      if (!commitDrop) {
        for (const g of groupOrig) { g.clip.start = g.start; if (g.el) g.el.style.left = `${g.start * pps}px`; }
      }
      afterMutate('gesture', { live: false, timelineDrag: true });
      endGesture();
      return;
    }
    if (commitDrop && plan) {
      if (plan.type === 'existing') {
        if (!plan.sameTrack) {
          const res = moveClipToTrack(clipId, { targetTrackId: plan.track.id, start: clip.start });
          if (!res.ok) { clip.start = origStart; toast('That track cannot take this clip. Try dragging to a new track instead.', 'info', 2800); }
        }
      } else if (plan.type === 'new') {
        const res = moveClipToTrack(clipId, { insertAt: plan.insertAt, start: clip.start });
        if (res.ok && res.created) {
          const made = state.project.tracks.find((t) => t.id === res.trackId);
          if (made) toast(`Moved to new track “${made.name}”`, 'success', 1900);
        } else if (!res.ok) {
          clip.start = origStart;
          toast('Could not move the clip to a new track.', 'error');
        }
      }
    } else if (!commitDrop) {
      clip.start = origStart;
    }
    afterMutate('gesture', { live: false, timelineDrag: true });
    endGesture();
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}

function startTrim(el, clipId, trackId, side, e, pps) {
  const found = getClipTrack(clipId);
  if (!found) return;
  const track = found.track;
  if (track.locked) { toast('This track is locked. Unlock it in the track header to trim clips.', 'info'); return; }
  const clip = found.clip;
  const asset = clip.assetId ? getAsset(clip.assetId) : null;
  const orig = { start: clip.start, duration: clip.duration, inPoint: clip.inPoint || 0 };
  const origEnd = orig.start + orig.duration;
  const origKeyframes = JSON.parse(JSON.stringify(clip.keyframes || {}));
  const speed = clip.speed || 1;
  const isTimedMedia = (clip.kind === 'video' || clip.kind === 'audio') && !clip.freeze;
  const siblings = track.clips.filter((c) => c.id !== clipId);
  const prevEnd = siblings.filter((c) => c.start < orig.start - 0.001).reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  const nextList = siblings.filter((c) => c.start > orig.start + 0.001);
  const nextStart = nextList.length ? Math.min(...nextList.map((c) => c.start)) : Infinity;
  const fps = state.project.fps || 30;
  const startX = e.clientX;
  let started = false;
  const mainHere = track.kind === 'main';

  let leftMin = prevEnd, leftMax = origEnd - 0.2;
  if (isTimedMedia) leftMin = Math.max(leftMin, orig.start - orig.inPoint / speed);
  leftMin = Math.max(0, Math.min(leftMin, leftMax));
  // Main track magnet: trimming ripples. The end can grow past the next clip
  // (that clip slides right) and trimming the start shortens the clip in place
  // (the following clips slide left), so the track never shows a gap.
  let rightMin = orig.start + 0.2, rightMax = mainHere ? 36000 : (nextStart === Infinity ? 36000 : nextStart);
  if (isTimedMedia && asset && asset.duration) rightMax = Math.min(rightMax, orig.start + Math.max(0.2, (asset.duration - orig.inPoint) / speed));
  rightMax = Math.max(rightMin, rightMax);

  const applyKeyframesFor = (newStart) => {
    // Keep keyframes even when they sit outside the trimmed clip length; their
    // global timeline positions stay the same and they can still shape easing.
    const shift = orig.start - newStart;
    const next = {};
    for (const [path, arr] of Object.entries(origKeyframes)) {
      const keys = arr.map((k) => ({ ...k, t: round(k.t + (side === 'left' ? shift : 0), 4) }));
      if (keys.length) { keys.sort((a, b) => a.t - b.t); next[path] = keys; }
    }
    clip.keyframes = next;
  };

  const onMove = (ev) => {
    const dx = ev.clientX - startX;
    if (!started && Math.abs(dx) < 3) return;
    if (!started) {
      started = true;
      beginGesture(side === 'left' ? 'Trim clip start' : 'Trim clip end');
      el.classList.add('trimming');
      document.body.classList.add('tl-dragging');
    }
    let snapTime = null;
    let snapKind = '';
    if (side === 'left') {
      let target = orig.start + dx / pps;
      const s = findSnap(target, clipId, ev.altKey);
      if (s) { target = s.time; snapTime = s.time; snapKind = s.kind; }
      target = clamp(target, leftMin, leftMax);
      if (state.snapEnabled !== false && !ev.altKey) target = clamp(Math.round(target * fps) / fps, leftMin, leftMax);
      const delta = target - orig.start;
      clip.start = round(mainHere ? orig.start : target, 4);
      clip.duration = round(origEnd - target, 4);
      if (isTimedMedia) clip.inPoint = round(Math.max(0, orig.inPoint + delta * speed), 4);
      applyKeyframesFor(target);
      if (mainHere) {
        packMainTrackRaw();
        syncMainDom(pps);
      } else {
        el.style.left = `${clip.start * pps}px`;
        el.style.width = `${Math.max(16, clip.duration * pps)}px`;
      }
      showSnapLine(snapTime != null && Math.abs(snapTime - clip.start) < 0.02 ? snapTime : null, snapKind);
    } else {
      let targetEnd = origEnd + dx / pps;
      const s = findSnap(targetEnd, clipId, ev.altKey);
      if (s) { targetEnd = s.time; snapTime = s.time; snapKind = s.kind; }
      targetEnd = clamp(targetEnd, rightMin, rightMax);
      if (state.snapEnabled !== false && !ev.altKey) targetEnd = clamp(Math.round(targetEnd * fps) / fps, rightMin, rightMax);
      clip.duration = round(targetEnd - orig.start, 4);
      applyKeyframesFor(clip.start, clip.duration);
      if (mainHere) {
        packMainTrackRaw();
        syncMainDom(pps);
      } else {
        el.style.width = `${Math.max(16, clip.duration * pps)}px`;
      }
      showSnapLine(snapTime != null && Math.abs(snapTime - (clip.start + clip.duration)) < 0.02 ? snapTime : null, snapKind);
    }
    afterMutate('gesture', { live: true, timelineDrag: true });
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    hideSnapLine();
    document.body.classList.remove('tl-dragging');
    el.classList.remove('trimming');
    if (started) {
      afterMutate('gesture', { live: false, timelineDrag: true });
      endGesture();
    }
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

/* ---------------- Tracks, drops & selection ---------------- */

function attachTrackDrop(row, track) {
  const accepts = track.kind === 'audio' || track.kind === 'main' || track.kind === 'overlay';
  if (!accepts) return;
  row.addEventListener('dragover', (e) => {
    const types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
    if (!types.includes('application/x-cutflow-asset')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    row.classList.add('drop-target');
  });
  row.addEventListener('dragleave', (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove('drop-target'); });
  row.addEventListener('drop', (e) => {
    const types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
    // Leave transition/animation card drops for the timeline library-drop handler.
    if (!types.includes('application/x-cutflow-asset')) return;
    row.classList.remove('drop-target');
    const assetId = e.dataTransfer.getData('application/x-cutflow-asset') || '';
    const asset = assetId ? getAsset(assetId) : null;
    e.preventDefault();
    e.stopPropagation();
    if (!asset) return;
    const ok = (track.kind === 'audio' && asset.kind === 'audio') || ((track.kind === 'main' || track.kind === 'overlay') && (asset.kind === 'video' || asset.kind === 'image'));
    if (!ok) { toast(`Can’t drop ${asset.kind} media on the ${track.name} track.`, 'info', 2800); return; }
    const pps = state.timelineZoom || 70;
    const rect = tlContent.getBoundingClientRect();
    const start = clamp((e.clientX - rect.left) / pps, 0, 36000);
    const prefer = track.kind === 'overlay' ? 'overlay' : track.kind === 'audio' ? (track.id === 'track-audio-2' ? 'audio-2' : 'audio') : undefined;
    addAssetToTimeline(asset.id, { trackKind: prefer, trackId: track.id, start: round(start, 2) });
  });
}

function renderTracks(pps) {
  tracksEl = $('#tl-tracks');
  if (!tracksEl) return;
  tracksEl.innerHTML = '';
  const major = chooseTickStep(pps);
  tracksEl.style.backgroundSize = `${major * pps}px 100%`;
  for (const track of state.project.tracks) {
    const row = document.createElement('div');
    row.className = `tl-track tl-track-${track.kind} ${track.hidden ? 'is-hidden-track' : ''} ${track.locked ? 'is-locked' : ''}`;
    row.style.height = `${TRACK_H}px`;
    row.dataset.trackId = track.id;
    attachTrackDrop(row, track);
    const sorted = track.clips.slice().sort((a, b) => a.start - b.start);
    for (const clip of sorted) {
      row.appendChild(makeClipEl(clip, track, pps));
    }
    // Transition overlay: a card floating over the tail of clip A and the
    // head of clip B, matching how preview blends both clips around the cut.
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i], b = sorted[i + 1];
      const tr = a.transitionOut;
      if (!tr || !tr.id) continue;
      const boundary = a.start + a.duration;
      if (Math.abs(b.start - boundary) > 0.35) continue;
      const d = clamp(Number(tr.duration) || 0.8, 0.12, Math.min(a.duration, b.duration) * 1.5);
      const half = d / 2;
      const left = Math.max(0, boundary - half);
      const def = transitionById(tr.id);
      const ov = document.createElement('button');
      ov.type = 'button';
      ov.className = 'tl-trans-overlay';
      ov.dataset.transitionFor = a.id;
      ov.style.left = `${left * pps}px`;
      ov.style.width = `${Math.max(34, d * pps)}px`;
      ov.title = `${def ? def.name : tr.id} transition · overlay on both clips (${d.toFixed(2)}s) · click to edit`;
      ov.innerHTML = `<span class="tl-trans-ic">${icon('transitions')}</span><span class="tl-trans-name">${escapeHtml(def ? def.name : tr.id)}</span>`;
      ov.addEventListener('pointerdown', (e) => e.stopPropagation());
      ov.addEventListener('click', (e) => {
        e.stopPropagation();
        selectClip(a.id);
        state.activeRightTab = 'properties';
        emit('ui', { rightTab: true });
      });
      row.appendChild(ov);
    }
    tracksEl.appendChild(row);
  }
}

/* ---------------- Box selection + empty-area click/scrub ---------------- */

function initTracksPointer() {
  const host = $('#tl-tracks');
  if (!host || host.__tlPointerBound) return;
  host.__tlPointerBound = true;
  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // The keyframe panel (header and lanes) has its own pointer handling;
    // clicking its controls must not deselect the clip or start a marquee.
    if (e.target.closest('.tl-clip') || e.target.closest('.tl-insert-line') || e.target.closest('#tl-kf-area') || e.target.closest('#tl-kf-heads')) return;
    e.preventDefault();
    closeContextMenu();
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const baseIds = additive ? (state.selectedClipIds || []).slice() : [];
    const sx = e.clientX, sy = e.clientY;
    let moved = false;
    let box = null;
    let lastSig = null;
    const onMove = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      if (!moved) {
        moved = true;
        box = document.createElement('div');
        box.className = 'tl-marquee';
        document.body.appendChild(box);
        document.body.classList.add('tl-dragging');
      }
      const x1 = Math.min(sx, ev.clientX), y1 = Math.min(sy, ev.clientY);
      const x2 = Math.max(sx, ev.clientX), y2 = Math.max(sy, ev.clientY);
      box.style.left = `${x1}px`; box.style.top = `${y1}px`;
      box.style.width = `${x2 - x1}px`; box.style.height = `${y2 - y1}px`;
      const hits = [];
      for (const cel of $$('.tl-clip', host)) {
        const r = cel.getBoundingClientRect();
        if (r.right >= x1 && r.left <= x2 && r.bottom >= y1 && r.top <= y2) hits.push(cel.dataset.clipId);
      }
      const merged = additive ? Array.from(new Set([...baseIds, ...hits])) : hits;
      const sig = merged.join('|');
      if (sig !== lastSig) {
        lastSig = sig;
        setClipSelection(merged, false);
      }
    };
    const onUp = (ev) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (box) box.remove();
      document.body.classList.remove('tl-dragging');
      if (moved) return;
      if (!additive) {
        selectClip(null);
        clearKeyframeSelection();
      }
      if (ev.type === 'pointerup' && tlContent) {
        const rect = tlContent.getBoundingClientRect();
        const t = clamp((ev.clientX - rect.left) / (state.timelineZoom || 70), 0, Math.max(projectDuration(), 0));
        seekTo(t);
      }
    };
    const onCancel = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (box) box.remove();
      document.body.classList.remove('tl-dragging');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  });
}

function updateClipSelection() {
  const host = $('#tl-tracks');
  if (!host) return;
  for (const el of $$('.tl-clip', host)) {
    el.classList.toggle('selected', isClipSelected(el.dataset.clipId));
  }
}

/* ---------------- Main timeline render ---------------- */

function syncGraphMode() {
  const panel = $('#timeline-panel');
  if (!panel) return;
  const hasSel = (state.selectedKfs || []).length > 0;
  const open = !!(state.graphOpen && hasSel);
  panel.classList.toggle('graph-mode', open);
  const body = panel.querySelector('.tl-body');
  if (body) body.classList.toggle('hidden', open);
  const bar = $('#tl-toolbar');
  if (bar) {
    for (const child of Array.from(bar.children)) {
      if (child.id === 'tl-graph' || child.classList.contains('tl-tool-spacer')) continue;
      child.classList.toggle('graph-tool-hidden', open);
    }
  }
  const graphBtn = $('#tl-graph');
  if (graphBtn) {
    graphBtn.classList.toggle('hidden', !hasSel);
    graphBtn.classList.toggle('active', open);
    graphBtn.title = open ? 'Back to the timeline (Esc)' : 'Open the Ease Graph editor for the selected keyframes';
  }
}

function updateToolbarState() {
  const snapBtn = $('#tl-snap');
  if (snapBtn) snapBtn.classList.toggle('active', state.snapEnabled !== false);
  const keyBtn = $('#tl-keyframes');
  if (keyBtn) keyBtn.classList.toggle('active', !!state.showKeyframes);
  const zr = $('#tl-zoom-range');
  if (zr && document.activeElement !== zr) zr.value = String(clamp(state.timelineZoom || 70, MIN_PPS, 260));
  const lbl = $('#tl-zoom-label');
  if (lbl) lbl.textContent = `${Math.round(((state.timelineZoom || 70) / 70) * 100)}%`;
  syncGraphMode();
}

export function renderTimeline() {
  if (!initialized) return;
  if (!state.ready || !state.project) return;
  tlScroll = $('#tl-scroll');
  tlContent = $('#tl-content');
  headersEl = $('#tl-headers');
  if (!tlScroll || !tlContent) return;
  const prevLeft = tlScroll.scrollLeft;
  const prevTop = tlScroll.scrollTop;
  const pps = clamp(state.timelineZoom || 70, MIN_PPS, MAX_PPS);
  const span = timelineSpan();
  const width = Math.max(span * pps, tlScroll.clientWidth - 2);
  tlContent.style.width = `${width}px`;

  // Keep the keyframe track elements alive while track rows are rebuilt; the
  // keyframe renderer inserts them directly under the selected clip's track.
  const kfHeadsKeep = document.getElementById('tl-kf-heads');
  const kfAreaKeep = document.getElementById('tl-kf-area');
  if (kfHeadsKeep) kfHeadsKeep.remove();
  if (kfAreaKeep) kfAreaKeep.remove();

  renderRuler(pps, span);
  renderTrackHeads();
  renderTracks(pps);
  renderMarkers(pps, tracksEl);

  if (kfHeadsKeep && headersEl) {
    const spacer = headersEl.querySelector('.tl-head-spacer');
    headersEl.insertBefore(kfHeadsKeep, spacer || null);
  }
  if (kfAreaKeep && tracksEl) tracksEl.appendChild(kfAreaKeep);
  renderKeyframesPanel();

  updateToolbarState();
  lastSig = timelineSig();
  tlScroll.scrollLeft = prevLeft;
  tlScroll.scrollTop = prevTop;
  syncHeadersScroll();
  updatePlayhead();
}

/* ---------------- Init & events ---------------- */

export function initTimeline() {
  if (initialized) return;
  initialized = true;
  tlScroll = $('#tl-scroll');
  tlContent = $('#tl-content');
  headersEl = $('#tl-headers');
  renderToolbar();
  updateToolbarState();

  if (tlScroll) {
    let userScrollTimer = 0;
    tlScroll.addEventListener('scroll', () => {
      syncHeadersScroll();
      tlScroll.__userScrolling = true;
      clearTimeout(userScrollTimer);
      userScrollTimer = setTimeout(() => { tlScroll.__userScrolling = false; }, 1400);
    }, { passive: true });
    tlScroll.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = tlContent.getBoundingClientRect();
        const time = clamp((e.clientX - rect.left) / (state.timelineZoom || 70), 0, 36000);
        setTimelineZoom((state.timelineZoom || 70) * (e.deltaY < 0 ? 1.13 : 0.885), time);
        return;
      }
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tlScroll.scrollHeight <= tlScroll.clientHeight + 2) {
        tlScroll.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => {
        if (!state.ready || !state.project || !tlContent) return;
        const pps = state.timelineZoom || 70;
        const need = Math.max(timelineSpan() * pps, tlScroll.clientWidth - 2);
        tlContent.style.width = `${need}px`;
        updatePlayhead();
      });
      ro.observe(tlScroll);
    }
  }

  const ppsGet = { get pps() { return state.timelineZoom || 70; } };
  const ruler = $('#tl-ruler');
  if (ruler) attachScrub(ruler, ppsGet);
  const markers = $('#tl-markers');
  if (markers) attachScrub(markers, ppsGet);
  // The whole playhead line and cap can be dragged, not only the ruler.
  const playheadEl = $('#tl-playhead');
  if (playheadEl) {
    attachScrub(playheadEl, ppsGet);
    playheadEl.title = 'Drag anywhere on the playhead to scrub';
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !state.ready) return;
    if (document.querySelector('.modal-backdrop') || document.body.classList.contains('capturing-shortcut')) return;
    if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (!state.graphOpen && (state.selectedKfs || []).length) clearKeyframeSelection();
  });

  on('boot', () => {
    lastSig = '';
    renderTimeline();
    if (tlScroll) { tlScroll.scrollLeft = 0; tlScroll.scrollTop = 0; }
    syncHeadersScroll();
    updatePlayhead();
  });
  on('change', (d) => {
    if (!state.ready) return;
    const reason = d && d.reason;
    if (reason === 'load' || reason === 'undo' || reason === 'redo') {
      lastSig = '';
      renderTimeline();
      return;
    }
    if (d && (d.timelineDrag || d.kfDrag || d.easeDrag)) {
      updateToolbarState();
      return;
    }
    if (d && d.live) {
      updateToolbarState();
      return;
    }
    if (timelineSig() !== lastSig) renderTimeline();
    else updateToolbarState();
  });
  on('selection', () => {
    if (!state.ready) return;
    updateClipSelection();
    if (state.showKeyframes) renderKeyframesPanel();
    updateToolbarState();
  });
  on('kf-selection', () => { if (state.ready) updateToolbarState(); });
  on('playhead', () => { updatePlayhead(); });
  on('gesture-end', () => {
    if (!state.ready) return;
    lastSig = '';
    renderTimeline();
  });
  on('ui', (d) => {
    if (!d) return;
    if (d.snap || d.timelineZoom || d.graph) updateToolbarState();
    if (d.beats) { renderToolbar(); updateToolbarState(); }
  });
  on('media', () => { if (state.ready) renderTimeline(); });

  initTracksPointer();
  initLibraryClipDrops();
}

/* ---------------- Drag transitions / animations onto clips ---------------- */

let libDropEl = null;
function libraryDragKind(e) {
  const dt = e && e.dataTransfer;
  const types = dt && dt.types ? Array.from(dt.types) : [];
  if (types.includes('application/x-cutflow-animation')) return 'animation';
  if (types.includes('application/x-cutflow-transition')) return 'transition';
  return null;
}

function clearLibraryDropHighlight() {
  if (libDropEl) { libDropEl.classList.remove('lib-drop-target'); libDropEl.removeAttribute('data-lib-drop-kind'); }
  libDropEl = null;
  const host = $('#tl-tracks');
  if (host) for (const el of $$('.tl-clip.lib-drop-target', host)) { el.classList.remove('lib-drop-target'); el.removeAttribute('data-lib-drop-kind'); }
}

function initLibraryClipDrops() {
  const host = $('#tl-tracks');
  if (!host || host.__libDropBound) return;
  host.__libDropBound = true;
  tracksEl = host;
  host.addEventListener('dragover', (e) => {
    const kind = libraryDragKind(e);
    if (!kind) return;
    const clipEl = e.target && e.target.closest ? e.target.closest('.tl-clip') : null;
    if (!clipEl) { clearLibraryDropHighlight(); return; }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (libDropEl !== clipEl) { clearLibraryDropHighlight(); libDropEl = clipEl; clipEl.classList.add('lib-drop-target'); clipEl.dataset.libDropKind = kind; }
  });
  host.addEventListener('dragleave', (e) => {
    if (!host.contains(e.relatedTarget)) clearLibraryDropHighlight();
  });
  host.addEventListener('drop', (e) => {
    const kind = libraryDragKind(e);
    if (!kind) return;
    const clipEl = e.target && e.target.closest ? e.target.closest('.tl-clip') : null;
    clearLibraryDropHighlight();
    if (!clipEl) return;
    e.preventDefault();
    e.stopPropagation();
    const clipId = clipEl.dataset.clipId;
    const clip = getClip(clipId);
    if (!clip || !e.dataTransfer) return;
    if (kind === 'animation') {
      const animId = e.dataTransfer.getData('application/x-cutflow-animation') || '';
      if (animId) addAnimationToClip(clipId, animId);
    } else {
      const transId = e.dataTransfer.getData('application/x-cutflow-transition') || '';
      if (!transId) return;
      if (clip.kind !== 'video' && clip.kind !== 'image') {
        toast('Transitions can be dropped on video or image clips only.', 'info', 3000);
        return;
      }
      setClipTransition(clipId, transId);
    }
  });
}

