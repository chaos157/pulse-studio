// Real-time preview: playback clock, media pools, canvas compositing, zoom.
import { $, clamp, fmtTC, fmtDur, icon, emit, on } from './util.js';
import { state, getAsset, getClip, getClipTrack, projectDuration, syncSelectedKfs } from './state.js';
import { renderProjectFrame, evalPath, evalTimeRemapAt } from './renderer.js';
import { setAiMatteListener, clearAiMatteCache } from './ai-segment.js';

const QUALITY_LONG = { '360p': 640, '480p': 854, '720p': 1280, '1080p': 1920 };
const videoPool = new Map(); // clipId -> { el, assetId, pending }
const imagePool = new Map(); // assetId -> img (full image or video thumbnail)
const thumbPool = new Map(); // assetId -> img
const audioPool = new Map(); // clipId -> { el, assetId, started }
let audioCtx = null;
let bufferHoldStart = 0;
let canvas = null;
let viewport = null;
let stage = null;
let rafId = 0;
let lastTs = 0;
let buffering = false;
let activeVideoIds = new Set();
let cardTicker = null;
const cardCallbacks = new Set();

export function previewDims(project = state.project, quality = state.previewQuality) {
  const aspect = (project.width || 1920) / (project.height || 1080);
  const long = QUALITY_LONG[quality] || 854;
  let w, h;
  if (aspect >= 1) { w = long; h = long / aspect; } else { h = long; w = long * aspect; }
  return { width: Math.max(2, Math.round(w / 2) * 2), height: Math.max(2, Math.round(h / 2) * 2) };
}

/* ---------------- Media pools ---------------- */

function assetUrl(assetId) {
  return `/api/media/file/${encodeURIComponent(assetId)}`;
}

function getThumbForVideo(assetId) {
  let img = thumbPool.get(assetId);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.onload = () => scheduleRender();
    img.src = `/api/media/thumb/${encodeURIComponent(assetId)}`;
    thumbPool.set(assetId, img);
  }
  return img;
}

function getImageFor(assetId) {
  const asset = getAsset(assetId);
  if (!asset) return null;
  if (asset.kind === 'video') return getThumbForVideo(assetId);
  let img = imagePool.get(assetId);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.onload = () => scheduleRender();
    img.src = assetUrl(assetId);
    imagePool.set(assetId, img);
  }
  return img;
}

function getVideoFor(clip) {
  const asset = getAsset(clip.assetId);
  if (!asset || asset.kind !== 'video') return null;
  let entry = videoPool.get(clip.id);
  if (entry && entry.assetId !== clip.assetId) {
    entry.el.pause();
    entry.el.removeAttribute('src');
    entry.el.load();
    videoPool.delete(clip.id);
    entry = null;
  }
  if (!entry) {
    const el = document.createElement('video');
    el.preload = 'auto';
    el.playsInline = true;
    el.muted = true;
    el.style.display = 'none';
    el.src = assetUrl(asset.id);
    // `desired` is the newest source time the preview wants, `frame` keeps the
    // last decoded frame as a snapshot so the canvas never flashes a blank or
    // wrong-place frame while a seek is still running (fast playhead scrubs).
    const e = { el, assetId: asset.id, desired: null, frame: null, hasFrame: false, frameTime: -1 };
    const captureFrame = () => {
      if (el.readyState < 2 || !el.videoWidth || !el.videoHeight) return;
      const cw = Math.min(480, el.videoWidth);
      const ch = Math.max(2, Math.round((cw * el.videoHeight) / el.videoWidth));
      if (!e.frame) e.frame = document.createElement('canvas');
      if (e.frame.width !== cw || e.frame.height !== ch) { e.frame.width = cw; e.frame.height = ch; }
      try {
        e.frame.getContext('2d').drawImage(el, 0, 0, cw, ch);
        e.hasFrame = true;
        e.frameTime = el.currentTime;
      } catch (_) { /* keep the previous snapshot */ }
    };
    const chaseDesired = () => {
      if (state.playing || el.readyState < 1 || el.seeking || e.desired == null) return;
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? Math.max(0.01, el.duration - 0.01) : e.desired;
      const t = clamp(e.desired, 0, dur);
      if (Math.abs(el.currentTime - t) > 0.018) {
        try { el.currentTime = t; } catch (_) { /* ignore */ }
      }
    };
    el.addEventListener('loadedmetadata', () => { chaseDesired(); });
    el.addEventListener('loadeddata', () => { chaseDesired(); captureFrame(); scheduleRender(); });
    el.addEventListener('seeked', () => {
      if (state.playing) return;
      // A newer target may have arrived while this seek was running: chase the
      // newest one first and only redraw once the frame matches it.
      if (e.desired != null) {
        const dur = Number.isFinite(el.duration) && el.duration > 0 ? Math.max(0.01, el.duration - 0.01) : e.desired;
        const t = clamp(e.desired, 0, dur);
        if (Math.abs(el.currentTime - t) > 0.018) {
          try { el.currentTime = t; } catch (_) { /* ignore */ }
          return;
        }
      }
      captureFrame();
      scheduleRender();
    });
    el.addEventListener('canplay', () => scheduleRender());
    document.body.appendChild(el);
    entry = e;
    videoPool.set(clip.id, entry);
  }
  return entry;
}

/**
 * Seek a paused video to `target`. Only one seek runs at a time: while the
 * element is seeking, the newest target is stored and the 'seeked' handler
 * starts the follow-up seek, so fast playhead moves never cancel and restart
 * the decoder on every pointer event.
 */
function seekVideoPaused(entry, target) {
  if (!entry) return;
  const el = entry.el;
  entry.desired = target;
  if (el.readyState < 1 || el.seeking) return;
  if (Math.abs(el.currentTime - target) > 0.02) {
    try { el.currentTime = target; } catch (_) { /* ignore */ }
  }
}

/** Video element for the renderer: live video when it shows the wanted frame, else the last snapshot. */
function frameVideoFor(clipId) {
  const e = videoPool.get(clipId);
  if (!e) return null;
  const el = e.el;
  if (el.readyState >= 2 && !el.seeking) return el;
  if (e.hasFrame && e.frame) return e.frame;
  return null;
}

function getAudioCtx() {
  if (audioCtx) return audioCtx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try { audioCtx = new AC(); } catch (_) { audioCtx = null; }
  return audioCtx;
}

/** Build a Web Audio centre/side matrix for voice isolate or voice remove. */
function ensureVoiceGraph(entry) {
  if (entry.voiceNodes) return entry.voiceNodes;
  const ctx = getAudioCtx();
  if (!ctx) return null;
  try {
    const src = ctx.createMediaElementSource(entry.el);
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const mk = () => { const g = ctx.createGain(); g.gain.value = 0; return g; };
    const ll = mk(), rl = mk(), lr = mk(), rr = mk();
    src.connect(splitter);
    splitter.connect(ll, 0); ll.connect(merger, 0, 0);
    splitter.connect(rl, 1); rl.connect(merger, 0, 0);
    splitter.connect(lr, 0); lr.connect(merger, 0, 1);
    splitter.connect(rr, 1); rr.connect(merger, 0, 1);
    merger.connect(ctx.destination);
    entry.voiceNodes = { src, splitter, merger, ll, rl, lr, rr };
    entry.direct = false;
    entry.appliedMode = 'matrix';
  } catch (err) {
    console.warn('Voice graph unavailable', err);
    entry.voiceNodes = null;
    entry.voiceFailed = true;
    return null;
  }
  return entry.voiceNodes;
}

function applyVoiceAi(entry, mode) {
  if (entry.voiceFailed) return;
  if (entry.appliedMode === mode) return;
  const active = mode === 'isolate' || mode === 'remove';
  if (!active) {
    const nodes = entry.voiceNodes;
    if (nodes) {
      try {
        nodes.src.disconnect();
        nodes.src.connect(getAudioCtx().destination);
        entry.direct = true;
        entry.appliedMode = '';
      } catch (_) { /* keep previous routing */ }
    } else {
      entry.appliedMode = '';
    }
    return;
  }
  const nodes = ensureVoiceGraph(entry);
  if (!nodes) return;
  const ctx = getAudioCtx();
  if (ctx && ctx.state === 'suspended' && state.playing) { try { ctx.resume(); } catch (_) { /* ignore */ } }
  if (entry.direct) {
    try { nodes.src.disconnect(); nodes.src.connect(nodes.splitter); } catch (_) { /* ignore */ }
    entry.direct = false;
  }
  // Isolate centre voice: L and R outputs get 0.5 L + 0.5 R.
  // Remove centre voice: L = 0.5(L - R), R = 0.5(R - L) cancels centre-panned vocals.
  const now = ctx ? ctx.currentTime : 0;
  const vals = mode === 'isolate' ? [0.5, 0.5, 0.5, 0.5] : [0.5, -0.5, -0.5, 0.5];
  const set = (g, v) => { try { g.gain.setTargetAtTime(v, now, 0.015); } catch (_) { g.gain.value = v; } };
  set(nodes.ll, vals[0]); set(nodes.rl, vals[1]); set(nodes.lr, vals[2]); set(nodes.rr, vals[3]);
  entry.appliedMode = mode;
}

function getAudioFor(clip) {
  const asset = getAsset(clip.assetId);
  // Audio clips normally use audio assets; extracted audio layers reuse their source video asset.
  if (!asset || (asset.kind !== 'audio' && !(asset.kind === 'video' && asset.hasAudio))) return null;
  let entry = audioPool.get(clip.id);
  if (entry && entry.assetId !== clip.assetId) {
    entry.el.pause();
    entry.el.removeAttribute('src');
    audioPool.delete(clip.id);
    entry = null;
  }
  if (!entry) {
    const el = new Audio();
    el.preload = 'auto';
    el.src = assetUrl(asset.id);
    entry = { el, assetId: asset.id, voiceNodes: null, direct: false, appliedMode: '' };
    audioPool.set(clip.id, entry);
  }
  return entry;
}

export function clipUsesSteppedFrames(clip) {
  return !!(clip && (clip.reverse || (clip.kind === 'video' && clip.timeRemap && clip.timeRemap.enabled && clip.timeRemap.keys && clip.timeRemap.keys.length >= 2)));
}

export function sourceTimeForClip(clip, local) {
  if (clip.freeze) return clip.inPoint;
  const spd = clip.speed || 1;
  const clamped = clamp(local, 0, clip.duration);
  // Transition overlay plays a short handle past either clip edge so both
  // clips keep moving under the transition when the source has extra frames.
  const probe = clamp(local, -0.5, clip.duration + 0.5);
  if (clip.kind === 'video' && clip.timeRemap && clip.timeRemap.enabled && clip.timeRemap.keys && clip.timeRemap.keys.length >= 2) {
    const mapped = evalTimeRemapAt(clip.timeRemap, clamped);
    if (mapped != null) return mapped;
  }
  if (clip.reverse) return clip.inPoint + (clip.duration - probe) * spd;
  return clip.inPoint + probe * spd;
}

function clipVolume(clip, local) {
  const found = getClipTrack(clip.id);
  if (found && (found.track.muted || found.track.hidden)) return 0;
  const raw = evalPath(clip, 'props.volume', local, clip.props && clip.props.volume != null ? clip.props.volume : 100);
  return clamp((Number(raw) || 0) / 100, 0, 1);
}

function prepareClip(clip, local) {
  if (!clip || !clip.assetId) return;
  if (clip.kind === 'image' || clip.kind === 'text' || clip.kind === 'adjustment') return;
  if (clip.kind !== 'video' && !clip.freeze) return;
  const asset = getAsset(clip.assetId);
  if (!asset || asset.kind !== 'video') return;
  const entry = getVideoFor(clip);
  if (!entry) return;
  const el = entry.el;
  if (!clip.freeze) activeVideoIds.add(clip.id);
  const maxT = Math.max(0, (asset.duration || 0) - 0.03);
  const target = clamp(sourceTimeForClip(clip, local), 0, maxT);
  const vol = clipVolume(clip, local);
  el.volume = vol;
  el.muted = !!clip.audioDetached || vol <= 0.002 || !asset.hasAudio;
  const stepped = clipUsesSteppedFrames(clip);
  const rate = stepped ? 1 : clamp(clip.speed || 1, 0.25, 4);
  if (clip.freeze || stepped) {
    // Freeze, reverse and time-remapped clips are frame-accurate: keep the
    // video paused and seek to the exact source frame instead of playing it.
    if (!el.paused) el.pause();
    if (el.playbackRate !== 1) el.playbackRate = 1;
    seekVideoPaused(entry, target);
    return;
  }
  if (state.playing && !buffering) {
    entry.desired = target;
    if (el.playbackRate !== rate) el.playbackRate = rate;
    if (el.readyState >= 1) {
      // Never yank a video backwards when it is only slightly ahead of the
      // clock: the clock follows real time and catches up by itself. Seeking
      // back here made clips replay from near their start while playing.
      const drift = el.currentTime - target;
      const tolerance = drift > 0 ? 0.6 : 0.22;
      if (Math.abs(drift) > tolerance && !el.seeking) {
        try { el.currentTime = target; } catch (_) { /* ignore */ }
      }
    }
    if (el.paused) {
      const p = el.play();
      if (p && p.catch) p.catch(() => {});
    }
  } else {
    if (!el.paused) el.pause();
    seekVideoPaused(entry, target);
  }
}

/** Pre-load and pre-seek upcoming video clips so back-to-back cuts do not glitch. */
function prerollUpcoming(renderTime) {
  if (!state.project) return;
  for (const track of state.project.tracks) {
    if (track.kind === 'audio' || track.hidden) continue;
    const clips = (track.clips || []).slice().sort((a, b) => a.start - b.start);
    for (const clip of clips) {
      if (clip.kind !== 'video' || clip.freeze || !clip.assetId) continue;
      const asset = getAsset(clip.assetId);
      if (!asset || asset.kind !== 'video') continue;
      const target = sourceTimeForClip(clip, 0);
      const active = renderTime >= clip.start - 0.001 && renderTime < clip.start + clip.duration - 0.001;
      if (!active) {
        const entry = videoPool.get(clip.id);
        if (entry && entry.el.src) continue;
      }
      const lead = active ? 99 : 3.2;
      if (!active && clip.start - renderTime > lead) continue;
      const entry = getVideoFor(clip);
      if (!entry) continue;
      const el = entry.el;
      if (active || !el.paused || clipUsesSteppedFrames(clip)) continue;
      if (el.readyState >= 1) {
        if (!el.seeking && Math.abs(el.currentTime - target) > 0.05) seekVideoPaused(entry, target);
      } else {
        entry.desired = target;
      }
    }
  }
}

/** True when every normal video clip at `time` has a decoded frame near its target. */
function mediaReadyAt(time) {
  if (!state.project) return true;
  for (const track of state.project.tracks) {
    if (track.kind === 'audio' || track.hidden) continue;
    for (const clip of track.clips || []) {
      if (clip.kind !== 'video' || clip.freeze || clipUsesSteppedFrames(clip)) continue;
      if (time < clip.start - 0.001 || time >= clip.start + clip.duration - 0.001) continue;
      const asset = getAsset(clip.assetId);
      if (!asset || asset.kind !== 'video') continue;
      const entry = getVideoFor(clip);
      if (!entry) continue;
      const el = entry.el;
      const target = sourceTimeForClip(clip, clamp(time - clip.start, 0, clip.duration));
      if (el.readyState < 2 || el.seeking) return false;
      // Only a video behind the clock is not ready; a video slightly ahead is
      // fine (the clock catches up on the next frame).
      if (el.currentTime < target - 0.5) return false;
    }
  }
  return true;
}

function syncAudios(renderTime) {
  if (!state.project) return;
  const activeIds = new Set();
  for (const track of state.project.tracks) {
    if (track.kind !== 'audio') continue;
    for (const clip of track.clips) {
      if (renderTime < clip.start - 0.001 || renderTime >= clip.start + clip.duration - 0.001) continue;
      const entry = getAudioFor(clip);
      if (!entry) continue;
      const el = entry.el;
      const local = clamp(renderTime - clip.start, 0, clip.duration);
      const target = sourceTimeForClip(clip, local);
      const vol = track.muted || track.hidden ? 0 : clamp((Number(evalPath(clip, 'props.volume', local, clip.props.volume ?? 100)) || 0) / 100, 0, 1);
      const rate = clamp(clip.speed || 1, 0.25, 4);
      applyVoiceAi(entry, clip.voiceAi || '');
      el.volume = vol;
      if (el.readyState >= 1 || el.preload === 'auto') {
        if (el.playbackRate !== rate) el.playbackRate = rate;
        if (state.playing && !buffering) {
          activeIds.add(clip.id);
          if (Math.abs(el.currentTime - target) > 0.32) {
            try { el.currentTime = target; } catch (_) { /* ignore */ }
          }
          if (el.paused && vol > 0.001) {
            const p = el.play();
            if (p && p.catch) p.catch(() => {});
          } else if (!el.paused && vol <= 0.001) {
            el.pause();
          }
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - target) > 0.03) {
            try { el.currentTime = target; } catch (_) { /* ignore */ }
          }
        }
      }
    }
  }
  for (const [clipId, entry] of audioPool) {
    if (!activeIds.has(clipId) && !entry.el.paused) entry.el.pause();
  }
}

function pauseInactiveVideos() {
  for (const [clipId, entry] of videoPool) {
    if (!activeVideoIds.has(clipId) && !entry.el.paused) entry.el.pause();
  }
}

function pauseAllMedia() {
  for (const entry of videoPool.values()) entry.el.pause();
  for (const entry of audioPool.values()) entry.el.pause();
}

/** Stop all currently playing media (used when leaving play mode). */
export function stopAllPreviewMedia() {
  pauseAllMedia();
}

/* ---------------- Rendering ---------------- */

let renderQueued = false;
let renderRaf = 0;
export function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  renderRaf = requestAnimationFrame(() => {
    renderQueued = false;
    renderRaf = 0;
    renderNow();
  });
}

export function renderNow() {
  if (!canvas || !state.ready || !state.project) return;
  // A direct render supersedes a queued animation-frame render, so one
  // playhead move never paints the same frame twice.
  if (renderQueued) {
    cancelAnimationFrame(renderRaf);
    renderQueued = false;
    renderRaf = 0;
  }
  activeVideoIds = new Set();
  const dur = projectDuration();
  const safeTime = dur > 0 ? Math.min(state.playhead, Math.max(0, dur - 0.001)) : 0;
  prerollUpcoming(safeTime);
  const env = {
    getImage: (assetId) => getImageFor(assetId),
    getVideo: (clipId) => frameVideoFor(clipId),
    prepareClip,
    getAssetMeta: (assetId) => getAsset(assetId),
  };
  try {
    renderProjectFrame(canvas, state.project, safeTime, env);
  } catch (err) {
    console.error('Preview render failed', err);
  }
  pauseInactiveVideos();
  syncAudios(safeTime);
  const empty = $('#preview-empty');
  if (empty) {
    const hasVisual = state.project.tracks.some((t) => t.kind !== 'audio' && t.clips.length > 0);
    empty.classList.toggle('hidden', hasVisual);
  }
}

export function resizePreviewCanvas() {
  if (!canvas || !state.project) return;
  const dims = previewDims();
  if (canvas.width !== dims.width || canvas.height !== dims.height) {
    canvas.width = dims.width;
    canvas.height = dims.height;
  }
  const lbl = $('#preview-res-label');
  if (lbl) lbl.textContent = `${dims.width} × ${dims.height}`;
  applyPreviewZoom();
}

function applyPreviewZoom() {
  if (!canvas || !viewport || !stage) return;
  const z = clamp(state.previewZoom, 0.25, 4);
  const vw = Math.max(40, viewport.clientWidth - 24);
  const vh = Math.max(40, viewport.clientHeight - 24);
  const aspect = canvas.width / Math.max(1, canvas.height);
  let dw = vw, dh = vw / aspect;
  if (dh > vh) { dh = vh; dw = vh * aspect; }
  dw *= z;
  dh *= z;
  stage.style.width = `${Math.max(1, Math.round(dw))}px`;
  stage.style.height = `${Math.max(1, Math.round(dh))}px`;
  const lbl = $('#preview-zoom-label');
  if (lbl) lbl.textContent = state.previewZoom === 1 ? 'Fit' : `${Math.round(z * 100)}%`;
  const zr = $('#preview-zoom-range');
  if (zr && Math.abs(Number(zr.value) - z) > 0.001) zr.value = String(z);
  // When zoomed in, keep the view centered on the canvas.
  if (z > 1) {
    requestAnimationFrame(() => {
      if (!viewport) return;
      viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / 2);
      viewport.scrollTop = Math.max(0, (viewport.scrollHeight - viewport.clientHeight) / 2);
    });
  }
}

export function setPreviewZoom(z) {
  state.previewZoom = clamp(Math.round(z * 100) / 100, 0.25, 4);
  applyPreviewZoom();
  emit('ui', { previewZoom: true });
}

export function setPreviewQuality(q) {
  if (!(q in QUALITY_LONG)) return;
  state.previewQuality = q;
  resizePreviewCanvas();
  renderNow();
  emit('ui', { previewQuality: true });
}

/* ---------------- Playback clock ---------------- */

function maxPlayTime() {
  return Math.max(0, projectDuration());
}

function seekMediaToCurrent() {
  renderNow();
}

export function play() {
  if (!state.project) return;
  const dur = maxPlayTime();
  if (dur <= 0.01) return;
  if (state.playhead >= dur - 0.02) state.playhead = 0;
  state.playing = true;
  // Anchor the clock to the moment playback starts so the first frame's time
  // delta includes any startup latency of the media elements.
  lastTs = performance.now();
  bufferHoldStart = 0;
  buffering = false;
  if (audioCtx && audioCtx.state === 'suspended') { try { audioCtx.resume(); } catch (_) { /* ignore */ } }
  emit('playing', { playing: true });
  emit('ui', { transport: true });
  // Prime the media at the starting time before advancing the clock.
  renderNow();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(tick);
}

export function pause() {
  if (!state.playing) return;
  state.playing = false;
  buffering = false;
  cancelAnimationFrame(rafId);
  rafId = 0;
  pauseAllMedia();
  emit('playing', { playing: false });
  emit('ui', { transport: true });
  renderNow();
}

export function togglePlay() {
  if (state.playing) pause(); else play();
}

export function stop() {
  if (state.playing) pause();
  state.playhead = 0;
  emit('playhead', { fromPlayback: false });
  emit('ui', { transport: true });
  renderNow();
}

function tick(ts) {
  if (!state.playing) return;
  if (!lastTs) lastTs = ts;
  // Follow real time even when a heavy preview frame takes longer than a
  // frame interval: a short dt cap left the clock behind the videos.
  const dt = Math.min(0.5, Math.max(0, (ts - lastTs) / 1000));
  lastTs = ts;
  const dur = maxPlayTime();
  // Buffer at clip starts and back-to-back cuts: hold the clock (and pause the
  // media) briefly until the active video has a decoded frame at the right
  // time. This removes the blank / old-frame flash when two clips play one
  // after another without letting the video run ahead of the clock.
  if (!mediaReadyAt(state.playhead)) {
    if (!bufferHoldStart) bufferHoldStart = ts;
    if (ts - bufferHoldStart < 1100) {
      buffering = true;
      lastTs = ts;
      renderNow();
      rafId = requestAnimationFrame(tick);
      return;
    }
  }
  buffering = false;
  bufferHoldStart = 0;
  let t = state.playhead + dt;
  if (t >= dur) {
    if (state.loop) {
      t = 0;
      state.playhead = 0;
      for (const entry of videoPool.values()) { try { entry.el.currentTime = 0; } catch (_) { /* ignore */ } }
      for (const entry of audioPool.values()) { try { entry.el.currentTime = 0; } catch (_) { /* ignore */ } }
      emit('playhead', { fromPlayback: true });
      renderNow();
      rafId = requestAnimationFrame(tick);
      return;
    }
    state.playhead = dur;
    state.playing = false;
    pauseAllMedia();
    emit('playhead', { fromPlayback: true });
    emit('playing', { playing: false });
    emit('ui', { transport: true });
    renderNow();
    return;
  }
  state.playhead = t;
  emit('playhead', { fromPlayback: true });
  renderNow();
  rafId = requestAnimationFrame(tick);
}

export function stepFrames(delta) {
  if (state.playing) pause();
  const fps = state.project.fps || 30;
  const frame = 1 / fps;
  let t = state.playhead + delta * frame;
  t = Math.round(t * fps) / fps;
  t = clamp(t, 0, maxPlayTime());
  state.playhead = t;
  emit('playhead', { fromPlayback: false });
  renderNow();
}

export function setLoop(on) {
  state.loop = !!on;
  emit('ui', { transport: true });
}

function updateTransportUi() {
  const playBtn = $('#btn-play');
  if (playBtn) {
    playBtn.innerHTML = icon(state.playing ? 'pause' : 'play');
    playBtn.title = state.playing ? 'Pause (Space)' : 'Play (Space)';
    playBtn.classList.toggle('is-playing', state.playing);
  }
  const tc = $('#preview-timecode');
  if (tc && state.project) tc.textContent = fmtTC(state.playhead, state.project.fps || 30);
  const dur = $('#preview-duration');
  if (dur) dur.textContent = fmtTC(projectDuration(), state.project ? state.project.fps || 30 : 30);
  const loopBtn = $('#btn-loop');
  if (loopBtn) loopBtn.classList.toggle('active', state.loop);
  const q = $('#preview-quality');
  if (q && q.value !== state.previewQuality) q.value = state.previewQuality;
  const zr = $('#preview-zoom-range');
  if (zr && Math.abs(Number(zr.value) - state.previewZoom) > 0.001) zr.value = String(state.previewZoom);
  const lbl = $('#preview-zoom-label');
  if (lbl) lbl.textContent = state.previewZoom === 1 ? 'Fit' : `${Math.round(state.previewZoom * 100)}%`;
}

/* ---------------- Card previews (shared ticker & stock images) ---------------- */

const stockImages = new Map();
export function stockImage(name) {
  let img = stockImages.get(name);
  if (!img) {
    img = new Image();
    img.src = `/api/stock/${encodeURIComponent(name)}.jpg`;
    stockImages.set(name, img);
  }
  return img;
}

function ensureCardTicker() {
  if (cardTicker) return;
  let last = 0;
  const loop = (ts) => {
    if (!cardCallbacks.size) { cardTicker = null; return; }
    if (ts - last > 1000 / 26) {
      last = ts;
      const now = ts / 1000;
      for (const fn of cardCallbacks) {
        try { fn(now); } catch (err) { console.warn('Card animation failed', err); }
      }
    }
    cardTicker = requestAnimationFrame(loop);
  };
  cardTicker = requestAnimationFrame(loop);
}

export function registerCardTicker(fn) {
  cardCallbacks.add(fn);
  ensureCardTicker();
  return () => cardCallbacks.delete(fn);
}

export function stopCardTicker() {
  cardCallbacks.clear();
  if (cardTicker) cancelAnimationFrame(cardTicker);
  cardTicker = null;
}

/* ---------------- Wiring ---------------- */

export function initPreview() {
  canvas = $('#preview-canvas');
  viewport = $('#preview-viewport');
  stage = $('#preview-stage');
  if (!canvas) return;

  const playBtn = $('#btn-play');
  if (playBtn) playBtn.addEventListener('click', togglePlay);
  const stopBtn = $('#btn-stop');
  if (stopBtn) stopBtn.addEventListener('click', stop);
  const prevBtn = $('#btn-prev-frame');
  if (prevBtn) prevBtn.addEventListener('click', () => stepFrames(-1));
  const nextBtn = $('#btn-next-frame');
  if (nextBtn) nextBtn.addEventListener('click', () => stepFrames(1));
  const loopBtn = $('#btn-loop');
  if (loopBtn) loopBtn.addEventListener('click', () => setLoop(!state.loop));
  const quality = $('#preview-quality');
  if (quality) quality.addEventListener('change', () => setPreviewQuality(quality.value));
  const zi = $('#btn-preview-zoom-in');
  if (zi) zi.addEventListener('click', () => setPreviewZoom(state.previewZoom * 1.25));
  const zo = $('#btn-preview-zoom-out');
  if (zo) zo.addEventListener('click', () => setPreviewZoom(state.previewZoom / 1.25));
  const fit = $('#btn-preview-fit');
  if (fit) fit.addEventListener('click', () => setPreviewZoom(1));
  const zr = $('#preview-zoom-range');
  if (zr) zr.addEventListener('input', () => setPreviewZoom(Number(zr.value)));

  if (viewport) {
    viewport.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setPreviewZoom(state.previewZoom * (e.deltaY < 0 ? 1.12 : 0.89));
    }, { passive: false });
    // Drag to pan when zoomed in.
    let panning = false, sx = 0, sy = 0, sl = 0, st = 0;
    viewport.addEventListener('pointerdown', (e) => {
      if (state.previewZoom <= 1 || e.button !== 0) return;
      panning = true; sx = e.clientX; sy = e.clientY; sl = viewport.scrollLeft; st = viewport.scrollTop;
      viewport.classList.add('panning');
      try { viewport.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    });
    viewport.addEventListener('pointermove', (e) => {
      if (!panning) return;
      viewport.scrollLeft = sl - (e.clientX - sx);
      viewport.scrollTop = st - (e.clientY - sy);
    });
    const endPan = () => { panning = false; viewport.classList.remove('panning'); };
    viewport.addEventListener('pointerup', endPan);
    viewport.addEventListener('pointercancel', endPan);
  }

  const ro = new ResizeObserver(() => { applyPreviewZoom(); });
  if (viewport) ro.observe(viewport);

  setAiMatteListener(() => { if (state.ready) scheduleRender(); });

  // Events from the store.
  on('change', (detail) => {
    const reason = detail && detail.reason;
    if (reason === 'load' || reason === 'undo' || reason === 'redo') {
      if (state.playing) pause();
      resizePreviewCanvas();
      prunePools();
      if (reason === 'load') clearAiMatteCache();
    }
    scheduleRender();
    updateTransportUi();
  });
  on('playhead', (detail) => {
    const fromPlayback = detail && detail.fromPlayback;
    if (!fromPlayback && state.playing) {
      state.playing = false;
      cancelAnimationFrame(rafId);
      pauseAllMedia();
      emit('playing', { playing: false });
    }
    if (!fromPlayback) scheduleRender();
    updateTransportUi();
  });
  on('playing', () => updateTransportUi());
  on('ui', () => { updateTransportUi(); applyPreviewZoom(); });
  on('gesture-end', () => scheduleRender());
  on('boot', () => { resizePreviewCanvas(); renderNow(); updateTransportUi(); });

  resizePreviewCanvas();
  updateTransportUi();
  renderNow();
}

function collectClipIdsDeep(project, set) {
  for (const t of project.tracks || []) {
    for (const c of t.clips || []) {
      set.add(c.id);
      if (c.kind === 'compound' && c.compound && c.compound.project) collectClipIdsDeep(c.compound.project, set);
    }
  }
  return set;
}

function collectClipsDeep(project, out = []) {
  for (const t of project.tracks || []) {
    for (const c of t.clips || []) {
      out.push(c);
      if (c.kind === 'compound' && c.compound && c.compound.project) collectClipsDeep(c.compound.project, out);
    }
  }
  return out;
}

function prunePools() {
  // Compound children keep their own media elements, so collect ids at every
  // nesting depth instead of only the top-level timeline clips.
  const clips = collectClipIdsDeep(state.project, new Set());
  for (const [id, entry] of videoPool) {
    if (!clips.has(id)) { entry.el.pause(); entry.el.removeAttribute('src'); entry.el.load(); entry.el.remove(); videoPool.delete(id); }
  }
  for (const [id, entry] of audioPool) {
    if (!clips.has(id)) { entry.el.pause(); entry.el.removeAttribute('src'); audioPool.delete(id); }
  }
  // Ensure elements point at the current assetId after undo/redo or media replacement.
  for (const clip of collectClipsDeep(state.project)) {
    const v = videoPool.get(clip.id);
    if (v && v.assetId !== clip.assetId) {
      v.el.pause(); v.el.removeAttribute('src'); v.el.load(); v.el.remove(); videoPool.delete(clip.id);
    }
    const a = audioPool.get(clip.id);
    if (a && a.assetId !== clip.assetId) { a.el.pause(); a.el.removeAttribute('src'); audioPool.delete(clip.id); }
  }
}

export function seekTo(time) {
  if (state.playing) {
    state.playing = false;
    cancelAnimationFrame(rafId);
    pauseAllMedia();
    emit('playing', { playing: false });
  }
  const max = maxPlayTime();
  state.playhead = clamp(Number(time) || 0, 0, max);
  emit('playhead', { fromPlayback: false });
  renderNow();
}
