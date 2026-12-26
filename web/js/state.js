// Central editor store: project data, selection, undo/redo, timeline edits,
// keyframes, effects, presets and autosave.
import { uid, deepClone, clamp, round, emit, api, toast } from './util.js';
import { effectById, defaultParams } from './effects.js';
import { normalizeMask } from './masks.js';
import { transitionById, defaultTransitionParams } from './transitions.js';
import { animationById, EASES } from './animations.js';
import { DEFAULT_COLOR, getBasePath, setBasePath, evalPath, evalTimeRemapAt, PROP_DEFS } from './renderer.js';

export const TRACK_LAYOUT = [
  { id: 'track-text', name: 'Text', kind: 'text', icon: 'text' },
  { id: 'track-adjust', name: 'Adjustment', kind: 'adjustment', icon: 'adjustment' },
  { id: 'track-overlay', name: 'Overlays', kind: 'overlay', icon: 'layers' },
  { id: 'track-main', name: 'Main Video', kind: 'main', icon: 'media' },
  { id: 'track-audio-1', name: 'Audio 1', kind: 'audio', icon: 'audio' },
  { id: 'track-audio-2', name: 'Audio 2', kind: 'audio', icon: 'audio' },
];

export const ASPECTS = [
  { id: '16:9', label: '16:9 · Landscape', width: 1920, height: 1080 },
  { id: '9:16', label: '9:16 · Portrait', width: 1080, height: 1920 },
  { id: '1:1', label: '1:1 · Square', width: 1080, height: 1080 },
  { id: '4:5', label: '4:5 · Social', width: 1080, height: 1350 },
  { id: '4:3', label: '4:3 · Classic', width: 1440, height: 1080 },
  { id: '21:9', label: '21:9 · Cinema', width: 2520, height: 1080 },
];

export const DEFAULT_SETTINGS = {
  theme: 'ember',
  customThemes: [],
  deleteUnusedTracks: false,
  mediaFolders: [],
};

export const BUILTIN_GRAPHS = [
  { id: 'builtin-linear', name: 'Linear', points: [0, 0, 1, 1], builtin: true },
  { id: 'builtin-ease', name: 'Ease', points: [0.25, 0.1, 0.25, 1], builtin: true },
  { id: 'builtin-ease-in', name: 'Ease In', points: [0.55, 0, 1, 0.45], builtin: true },
  { id: 'builtin-ease-out', name: 'Ease Out', points: [0.16, 1, 0.3, 1], builtin: true },
  { id: 'builtin-ease-in-out', name: 'Ease In Out', points: [0.45, 0, 0.55, 1], builtin: true },
  { id: 'builtin-sine', name: 'Sine', points: [0.37, 0, 0.63, 1], builtin: true },
  { id: 'builtin-expo-out', name: 'Expo Out', points: [0.16, 1, 0.3, 1], builtin: true },
  { id: 'builtin-back-out', name: 'Back Out', points: [0.34, 1.56, 0.64, 1], builtin: true },
  { id: 'builtin-anticipate', name: 'Anticipate', points: [0.36, 0, 0.66, -0.56], builtin: true },
  { id: 'builtin-snap', name: 'Snap', points: [0.7, 0, 0.84, 0], builtin: true },
  { id: 'builtin-smooth', name: 'Smooth Step', points: [0.65, 0, 0.35, 1], builtin: true },
  { id: 'builtin-overshoot', name: 'Overshoot', points: [0.3, 1.35, 0.55, 1], builtin: true },
];

const EASE_IN_OUT = { name: 'Ease In Out', points: [0.45, 0, 0.55, 1] };

export const state = {
  ready: false,
  media: [],
  assetsById: new Map(),
  stock: [],
  presets: [],
  graphs: [],
  dataDir: '',
  project: null,
  projectPath: null,
  recents: [],
  settings: { ...DEFAULT_SETTINGS, customThemes: [], mediaFolders: [] },
  mediaFolder: '',
  selectedClipId: null,
  selectedClipIds: [],
  selectedKfs: [],
  activeRightTab: 'properties',
  openEffectTabs: [],
  showKeyframes: false,
  graphOpen: false,
  leftTab: 'media',
  playhead: 0,
  playing: false,
  loop: false,
  timelineZoom: 70,
  previewZoom: 1,
  previewFit: true,
  previewQuality: '480p',
  snapEnabled: true,
  lastSavedAt: null,
  saving: false,
  activeBeats: null,
};

let undoStack = [];
let redoStack = [];
let gestureActive = false;
let lastCoalesce = { key: null, time: 0 };
let autosaveTimer = null;
const clipboard = { clips: null, effects: null, keyframes: null };

export function defaultProps(kind) {
  const base = { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, blur: 0, flipH: false, flipV: false, invert: false, solidColor: '#ff5b5b', fit: 'cover', blend: 'normal', is3D: false, z: 0, tile: 0, tileScale: 100, tileOffsetX: 0, tileOffsetY: 0, tileMirror: true };
  if (kind === 'camera') return { ...base, camX: 0, camY: 0, camZ: 0, camZoom: 100, camRotX: 0, camRotY: 0, camRotZ: 0, camEnabled: true };
  if (kind === 'audio' || kind === 'video') return { ...base, volume: 100 };
  if (kind === 'text') {
    return {
      ...base, text: 'Your text', fontSize: 72, color: '#ffffff',
      fontFamily: "'Segoe UI', 'Inter', system-ui, sans-serif", bold: true,
      box: false, boxColor: '#000000', boxOpacity: 0.55, letterSpacing: 0, shadow: true,
    };
  }
  return base;
}

export function makeClip(kind, opts = {}) {
  const base = {
    id: opts.id || uid('clip'),
    kind,
    assetId: opts.assetId || null,
    name: opts.name || (kind === 'text' ? 'Text' : kind === 'adjustment' ? 'Adjustment Layer' : kind === 'audio' ? 'Audio' : kind === 'camera' ? '3D Camera' : 'Clip'),
    start: opts.start ?? 0,
    duration: opts.duration ?? 4,
    inPoint: opts.inPoint ?? 0,
    speed: opts.speed ?? 1,
    freeze: opts.freeze ?? false,
    props: { ...defaultProps(kind), ...(opts.props || {}) },
    color: { ...deepClone(DEFAULT_COLOR), ...(opts.color || {}) },
    effects: opts.effects ? deepClone(opts.effects) : [],
    mask: opts.mask ? normalizeMask(opts.mask) : null,
    keyframes: opts.keyframes ? deepClone(opts.keyframes) : {},
    animations: opts.animations ? deepClone(opts.animations) : [],
    transitionOut: opts.transitionOut ? deepClone(opts.transitionOut) : null,
    audioDetached: !!opts.audioDetached,
    showWaveform: !!opts.showWaveform,
    markers: Array.isArray(opts.markers) ? deepClone(opts.markers) : [],
    reverse: !!opts.reverse,
    timeRemap: opts.timeRemap ? deepClone(opts.timeRemap) : { enabled: false, keys: [] },
    linkId: opts.linkId || null,
    groupId: opts.groupId || null,
    voiceAi: ['isolate', 'remove'].includes(opts.voiceAi) ? opts.voiceAi : '',
    compound: opts.compound ? deepClone(opts.compound) : null,
    faceTrack: opts.faceTrack ? deepClone(opts.faceTrack) : null,
  };
  return base;
}

export function emptyProject(name = 'Untitled Project', opts = {}) {
  const width = Math.max(16, Math.round(Number(opts.width) || 1920));
  const height = Math.max(16, Math.round(Number(opts.height) || 1080));
  const fps = Math.min(120, Math.max(1, Number(opts.fps) || 30));
  return {
    name: String(name || 'Untitled Project').trim().slice(0, 60) || 'Untitled Project',
    width,
    height,
    fps,
    aspect: opts.aspect || '16:9',
    background: /^#[0-9a-f]{6}$/i.test(opts.background || '') ? opts.background : '#07090d',
    // The main track is always magnetic: clips are packed with no gaps.
    mainMagnet: true,
    tracks: TRACK_LAYOUT.map((t) => ({ ...t, hidden: false, locked: false, muted: false, clips: [] })),
    markers: [],
  };
}

function addAnimRaw(clip, animId, opts = {}) {
  const def = animationById(animId);
  if (!def) return null;
  // Text-look animations are exclusive: picking a new one replaces the old look.
  const modeReplacing = new Set();
  if (def.textMode) for (const a of clip.animations || []) { const d = animationById(a.animId); if (d && d.textMode) modeReplacing.add(a.id); }
  const existing = (clip.animations || []).filter((a) => a.animId === animId || modeReplacing.has(a.id));
  const removeIds = new Set(existing.map((a) => a.id));
  for (const path of Object.keys(clip.keyframes || {})) {
    clip.keyframes[path] = clip.keyframes[path].filter((k) => !removeIds.has(k.animId));
    if (!clip.keyframes[path].length) delete clip.keyframes[path];
  }
  clip.animations = (clip.animations || []).filter((a) => !removeIds.has(a.id));
  const entryId = uid('anim');
  const built = def.build(clip.duration);
  for (const k of built) {
    let path = k.path;
    let kval = k.value;
    if (clip.kind === 'audio') {
      // Audio clips only have volume; map opacity fades onto volume and drop visual props.
      if (path === 'props.opacity') { path = 'props.volume'; kval = (Number(k.value) || 0) * 0.01 * (clip.props.volume ?? 100); }
      else if (path.startsWith('props.') && path !== 'props.volume') continue;
    }
    if (!clip.keyframes[path]) clip.keyframes[path] = [];
    const t = round(clamp(k.t, 0, clip.duration), 4);
    const arr = clip.keyframes[path];
    const same = arr.find((x) => Math.abs(x.t - t) < 1e-4 && x.animId === entryId);
    const item = { id: uid('kf'), t, value: round(Number(kval) || 0, 4), points: (k.ease || EASE_IN_OUT.points).slice(), easeName: k.easeName || 'Ease In Out', animId: entryId };
    if (same) Object.assign(same, item, { id: same.id });
    else arr.push(item);
    arr.sort((a, b) => a.t - b.t);
  }
  clip.animations.push({ id: entryId, animId, name: def.name });
  return entryId;
}

export function buildStarterProject() {
  const p = emptyProject('Coastal Escape — Demo');
  const main = p.tracks.find((t) => t.kind === 'main');
  const overlay = p.tracks.find((t) => t.kind === 'overlay');
  const adjust = p.tracks.find((t) => t.kind === 'adjustment');
  const text = p.tracks.find((t) => t.kind === 'text');
  const audio1 = p.tracks.find((t) => t.id === 'track-audio-1');

  const clipA = makeClip('video', {
    assetId: 'demo-forest-dream', name: 'Forest Dream · Opening', start: 0, duration: 4.2, inPoint: 0,
    transitionOut: { id: 'zoom-blur', duration: 0.8, params: defaultTransitionParams(transitionById('zoom-blur')) },
    color: { ...deepClone(DEFAULT_COLOR), contrast: 8, saturation: 6, temperature: 6 },
    effects: [
      { id: 'fx-demo-light', effectId: 'light-leak', enabled: true, params: { intensity: 46, hue: 24, speed: 32 } },
    ],
  });
  addAnimRaw(clipA, 'fade-in');

  const clipB = makeClip('video', {
    assetId: 'demo-ocean-escape', name: 'Ocean Escape · Journey', start: 4.2, duration: 6.0, inPoint: 0,
    color: { ...deepClone(DEFAULT_COLOR), exposure: 3, contrast: 12, saturation: 8, vibrance: 14, sharpen: 18, vignette: 22, highlights: -8, shadows: 10 },
    effects: [
      { id: 'fx-demo-glow', effectId: 'glow', enabled: true, params: { intensity: 34, radius: 42 } },
    ],
  });
  addAnimRaw(clipB, 'ken-burns');
  main.clips.push(clipA, clipB);

  const pic = makeClip('image', {
    assetId: 'stock-mountain', name: 'Mountain Sunrise · Overlay', start: 6.4, duration: 2.8, inPoint: 0,
    props: { x: 31, y: -27, scale: 31, rotation: 3.5, opacity: 100, blur: 0, flipH: false, flipV: false, fit: 'cover', blend: 'normal' },
    color: { ...deepClone(DEFAULT_COLOR), contrast: 10, saturation: 8 },
  });
  addAnimRaw(pic, 'pop-in');
  overlay.clips.push(pic);

  const grade = makeClip('adjustment', {
    name: 'Global Grade', start: 0, duration: 10.2,
    color: { ...deepClone(DEFAULT_COLOR), contrast: 5, saturation: 4, temperature: 5, vignette: 18, grain: 6 },
  });
  adjust.clips.push(grade);

  const title = makeClip('text', {
    name: 'Title', start: 0.5, duration: 3.2,
    props: { text: 'ESCAPE THE\nORDINARY', fontSize: 92, color: '#ffffff', fontFamily: "'Segoe UI', 'Inter', system-ui, sans-serif", bold: true, box: false, letterSpacing: 2, x: 0, y: 0 },
  });
  addAnimRaw(title, 'pop-in');
  addAnimRaw(title, 'fade-out');
  text.clips.push(title);

  const music = makeClip('audio', {
    assetId: 'demo-pulse-120', name: 'Pulse 120 · Beat', start: 0, duration: 10.2, inPoint: 0,
    props: { ...defaultProps('audio'), volume: 72 },
  });
  addAnimRaw(music, 'fade-in');
  addAnimRaw(music, 'fade-out');
  audio1.clips.push(music);

  p.markers = [];
  for (let t = 0.5; t <= 10.0; t += 0.5) {
    p.markers.push({ id: uid('beat'), time: round(t, 3), type: 'beat', label: 'Beat' });
  }
  return p;
}

export function isStandardTrackId(id) {
  return TRACK_LAYOUT.some((t) => t.id === id);
}

const CUSTOM_TRACK_KINDS = ['overlay', 'audio', 'text', 'adjustment', 'camera'];
const TRACK_ICON_BY_KIND = { text: 'text', adjustment: 'adjustment', overlay: 'layers', main: 'media', audio: 'audio', camera: 'camera' };

function normalizeTrack(raw, layout) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const kind = layout ? layout.kind : (CUSTOM_TRACK_KINDS.includes(src.kind) ? src.kind : 'overlay');
  const track = {
    ...(layout || {}),
    ...src,
    id: layout ? layout.id : String(src.id || uid('track')),
    kind,
    icon: layout ? layout.icon : (TRACK_ICON_BY_KIND[kind] || 'layers'),
    name: layout ? layout.name : (String(src.name || '').trim() || (kind === 'audio' ? 'Audio' : kind === 'text' ? 'Text' : kind === 'adjustment' ? 'Adjustment' : kind === 'camera' ? '3D Camera' : 'Overlay')),
    hidden: !!src.hidden,
    locked: !!src.locked,
    muted: !!src.muted,
    clips: [],
  };
  const clips = Array.isArray(src.clips) ? src.clips : [];
  track.clips = clips
    .filter((c) => c && typeof c === 'object')
    .map((c) => normalizeClip(c, kind))
    .sort((a, b) => a.start - b.start);
  return track;
}

export function normalizeProject(project) {
  if (!project || typeof project !== 'object') return emptyProject();
  const base = emptyProject(project.name || 'Untitled Project');
  const merged = { ...base, ...project };
  merged.width = Number(merged.width) || 1920;
  merged.height = Number(merged.height) || 1080;
  merged.fps = Number(merged.fps) || 30;
  merged.aspect = merged.aspect || '16:9';
  merged.mainMagnet = true;
  merged.markers = Array.isArray(merged.markers) ? merged.markers : [];
  // Preserve stored track order, including custom tracks created by dragging
  // clips up or down. Standard tracks keep their fixed ids and names.
  const rawTracks = Array.isArray(project.tracks) ? project.tracks : [];
  const used = new Set();
  const nextTracks = [];
  for (const raw of rawTracks) {
    if (!raw || typeof raw !== 'object') continue;
    let layout = TRACK_LAYOUT.find((l) => l.id === raw.id) || null;
    if (!layout && !raw.id) layout = TRACK_LAYOUT.find((l) => l.kind === raw.kind && !used.has(l.id)) || null;
    if (layout) {
      if (used.has(layout.id)) continue;
      used.add(layout.id);
      nextTracks.push(normalizeTrack(raw, layout));
    } else {
      const id = String(raw.id || '') || uid('track');
      if (used.has(id)) continue;
      used.add(id);
      nextTracks.push(normalizeTrack({ ...raw, id }, null));
    }
  }
  for (const layout of TRACK_LAYOUT) {
    if (used.has(layout.id)) continue;
    used.add(layout.id);
    nextTracks.push(normalizeTrack({}, layout));
  }
  merged.tracks = nextTracks;
  // Main track magnet: always pack the main track from 0 with no gaps, even
  // for projects saved before the magnet was always on.
  const main = merged.tracks.find((t) => t.kind === 'main');
  if (main) {
    let cursor = 0;
    for (const c of main.clips.slice().sort((a, b) => a.start - b.start)) {
      c.start = round(cursor, 4);
      cursor += c.duration;
    }
    main.clips.sort((a, b) => a.start - b.start);
  }
  return merged;
}

function normalizeClip(c, trackKind) {
  const kind = c.kind || (trackKind === 'audio' ? 'audio' : trackKind === 'adjustment' ? 'adjustment' : trackKind === 'text' ? 'text' : 'video');
  const base = makeClip(kind, {});
  const clip = { ...base, ...c, props: { ...base.props, ...(c.props || {}) }, color: { ...deepClone(DEFAULT_COLOR), ...(c.color || {}) } };
  clip.keyframes = clip.keyframes || {};
  for (const path of Object.keys(clip.keyframes)) {
    const arr = clip.keyframes[path];
    if (!Array.isArray(arr) || !arr.length) { delete clip.keyframes[path]; continue; }
    clip.keyframes[path] = arr.map((k) => ({ id: k.id || uid('kf'), t: Number(k.t) || 0, value: Number(k.value) || 0, points: Array.isArray(k.points) && k.points.length === 4 ? k.points : EASE_IN_OUT.points.slice(), easeName: k.easeName || 'Ease In Out', ...(k.animId ? { animId: k.animId } : {}) })).sort((a, b) => a.t - b.t);
  }
  clip.effects = Array.isArray(clip.effects) ? clip.effects.map((fx) => ({ id: fx.id || uid('fx'), effectId: fx.effectId, enabled: fx.enabled !== false, params: { ...(effectById(fx.effectId) ? defaultParams(effectById(fx.effectId)) : {}), ...(fx.params || {}) } })) : [];
  clip.mask = c.mask && typeof c.mask === 'object' ? normalizeMask(c.mask) : null;
  clip.animations = Array.isArray(clip.animations) ? clip.animations : [];
  clip.audioDetached = !!clip.audioDetached;
  clip.showWaveform = !!clip.showWaveform;
  clip.reverse = !!clip.reverse;
  clip.linkId = typeof clip.linkId === 'string' && clip.linkId ? clip.linkId : null;
  clip.groupId = typeof clip.groupId === 'string' && clip.groupId ? clip.groupId : null;
  clip.voiceAi = ['isolate', 'remove'].includes(clip.voiceAi) ? clip.voiceAi : '';
  const tr = clip.timeRemap && typeof clip.timeRemap === 'object' ? clip.timeRemap : null;
  clip.timeRemap = {
    enabled: !!(tr && tr.enabled),
    keys: tr && Array.isArray(tr.keys) ? tr.keys.filter((k) => k && Number.isFinite(Number(k.t)) && Number.isFinite(Number(k.value))).map((k) => ({ id: k.id || uid('trk'), t: round(Math.max(0, Number(k.t) || 0), 4), value: round(Math.max(0, Number(k.value) || 0), 4) })).sort((a, b) => a.t - b.t) : [],
  };
  if (!clip.timeRemap.keys.length) clip.timeRemap.enabled = false;
  if (clip.compound && typeof clip.compound === 'object' && clip.compound.project && Array.isArray(clip.compound.project.tracks)) {
    clip.compound.project = normalizeProject(clip.compound.project);
  } else if (clip.kind === 'compound') {
    clip.compound = null;
  }
  clip.markers = Array.isArray(clip.markers) ? clip.markers.filter((m) => m && Number.isFinite(Number(m.time))).map((m) => ({ id: m.id || uid('lmk'), time: Math.max(0, Number(m.time) || 0), type: m.type === 'beat' ? 'beat' : 'marker', label: String(m.label || (m.type === 'beat' ? 'Beat' : 'Marker')), source: 'manual' })) : [];
  return clip;
}

/* ---------------- Lookups ---------------- */

export function getClip(id) {
  if (!id || !state.project) return null;
  for (const track of state.project.tracks) {
    const clip = track.clips.find((c) => c.id === id);
    if (clip) return clip;
  }
  return null;
}

export function getClipTrack(clipId) {
  if (!state.project) return null;
  for (const track of state.project.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, clip: track.clips[index], index };
  }
  return null;
}

export function getSelectedClip() {
  return getClip(state.selectedClipId);
}

export function allClips() {
  return state.project ? state.project.tracks.flatMap((t) => t.clips) : [];
}

export function projectDuration() {
  let max = 0;
  for (const c of allClips()) {
    if (c.kind === 'camera') continue;
    max = Math.max(max, c.start + c.duration);
  }
  return max;
}

export function timelineSpan() {
  let maxEnd = projectDuration();
  // Keyframes can be dragged past the media length, so include them in the
  // scrollable timeline range without changing the project/export duration.
  for (const clip of allClips()) {
    if (clip.kind === 'camera') continue;
    for (const arr of Object.values(clip.keyframes || {})) {
      if (!Array.isArray(arr)) continue;
      for (const k of arr) {
        const t = Number(k && k.t);
        if (Number.isFinite(t)) maxEnd = Math.max(maxEnd, clip.start + t);
      }
    }
  }
  return Math.max(12, Math.ceil((maxEnd + 2) / 2) * 2);
}

export function getAsset(assetId) {
  return state.assetsById.get(assetId) || null;
}

export function clipLocalTime(clip) {
  return clamp(state.playhead - clip.start, 0, clip.duration);
}

/* ---------------- History & changes ---------------- */

function snapshot() {
  return JSON.stringify({ project: state.project, selectedClipId: state.selectedClipId, selectedClipIds: state.selectedClipIds });
}

function restoreSelection(prev) {
  const ids = (Array.isArray(prev.selectedClipIds) ? prev.selectedClipIds : (prev.selectedClipId ? [prev.selectedClipId] : [])).filter((id) => getClip(id));
  state.selectedClipIds = ids;
  state.selectedClipId = prev.selectedClipId && getClip(prev.selectedClipId) ? prev.selectedClipId : (ids[ids.length - 1] || null);
}

/** Remove empty non-essential tracks when the setting is enabled. */
function removeUnusedTracksRaw() {
  if (!state.project) return 0;
  const before = state.project.tracks.length;
  state.project.tracks = state.project.tracks.filter((t) => {
    if (!t || t.clips.length > 0 || t.locked) return true;
    return isStandardTrackId(t.id) && t.id !== 'track-audio-2';
  });
  return before - state.project.tracks.length;
}

function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > 80) undoStack.shift();
  redoStack = [];
}

export function afterMutate(reason = 'edit', detail = {}) {
  if (state.settings && state.settings.deleteUnusedTracks) removeUnusedTracksRaw();
  if (state.project && !detail.live) packMainTrackRaw();
  if (state.project) {
    state.selectedClipIds = (state.selectedClipIds || []).filter((id) => getClip(id));
    if (state.selectedClipId && !getClip(state.selectedClipId)) {
      state.selectedClipId = state.selectedClipIds[state.selectedClipIds.length - 1] || null;
      if (state.activeRightTab !== 'properties') state.activeRightTab = 'properties';
      state.openEffectTabs = [];
    }
    if (state.selectedClipId && !state.selectedClipIds.includes(state.selectedClipId)) state.selectedClipIds.push(state.selectedClipId);
    if (!state.selectedClipId) state.selectedClipIds = [];
  }
  validateTabs();
  syncSelectedKfs();
  emit('change', { reason, ...detail });
  scheduleAutosave();
}

export function commit(label, fn, opts = {}) {
  if (!state.project) return;
  const now = performance.now();
  const coalescing = !!(opts.coalesce && lastCoalesce.key === opts.coalesce && now - lastCoalesce.time < 900);
  if (!gestureActive && !coalescing) pushHistory();
  lastCoalesce = { key: opts.coalesce || null, time: now };
  const res = fn();
  afterMutate(opts.reason || 'edit', { label, ...(opts.detail || {}) });
  return res;
}

export function beginGesture(label = 'Edit') {
  if (!state.project || gestureActive) return;
  pushHistory();
  gestureActive = true;
  lastCoalesce = { key: null, time: 0 };
}

export function live(fn, extra = {}) {
  if (!state.project) return;
  fn();
  afterMutate('gesture', { live: true, ...extra });
}

export function endGesture() {
  gestureActive = false;
  lastCoalesce = { key: null, time: 0 };
  emit('gesture-end', null);
}

export function undo() {
  if (!undoStack.length) return false;
  redoStack.push(snapshot());
  const prev = JSON.parse(undoStack.pop());
  state.project = prev.project;
  restoreSelection(prev);
  state.selectedKfs = [];
  validateTabs();
  afterMutate('undo');
  toast('Undo', 'info', 1200);
  return true;
}

export function redo() {
  if (!redoStack.length) return false;
  undoStack.push(snapshot());
  const next = JSON.parse(redoStack.pop());
  state.project = next.project;
  restoreSelection(next);
  state.selectedKfs = [];
  validateTabs();
  afterMutate('redo');
  toast('Redo', 'info', 1200);
  return true;
}

export function canUndo() { return undoStack.length > 0; }
export function canRedo() { return redoStack.length > 0; }

function validateTabs() {
  if (!state.selectedClipId) {
    state.activeRightTab = 'properties';
    state.openEffectTabs = [];
    return;
  }
  state.openEffectTabs = state.openEffectTabs.filter((tab) => getClip(tab.clipId));
  if (state.activeRightTab !== 'properties' && state.activeRightTab !== 'color' && !state.openEffectTabs.some((t) => t.key === state.activeRightTab)) state.activeRightTab = 'properties';
}

/* ---------------- Selection & playhead ---------------- */

export function cleanupUnusedTracksNow() {
  if (!state.project) return 0;
  const removed = removeUnusedTracksRaw();
  if (!removed) { toast('No unused tracks to delete.', 'info', 1600); return 0; }
  afterMutate('edit', { tracks: true });
  toast(`${removed} unused track${removed === 1 ? '' : 's'} deleted`, 'success', 1800);
  return removed;
}

export function selectedClips() {
  return (state.selectedClipIds || []).map((id) => getClip(id)).filter(Boolean);
}

export function selectAllClips() {
  const ids = allClips().map((c) => c.id);
  if (!ids.length) { toast('There are no clips on the timeline yet.', 'info'); return false; }
  setClipSelection(ids);
  toast(`${ids.length} clip${ids.length === 1 ? '' : 's'} selected`, 'info', 1300);
  return true;
}

export function isClipSelected(id) {
  return !!(id && (state.selectedClipIds || []).includes(id));
}

export function selectClip(id, opts = {}) {
  if (id && !getClip(id)) id = null;
  // Grouped clips select together: clicking any group member selects the group.
  if (id && !opts.additive) {
    const members = groupMembers(id);
    if (members.length > 1) {
      const ids = members.map((c) => c.id);
      const primary = ids.includes(id) ? id : ids[ids.length - 1];
      const sameGroup = state.selectedClipId === primary && state.selectedClipIds.length === ids.length && ids.every((x) => state.selectedClipIds.includes(x));
      if (sameGroup && !opts.force) return;
      state.selectedClipId = primary;
      state.selectedClipIds = ids;
      state.selectedKfs = [];
      state.graphOpen = false;
      if (!opts.keepTab) {
        const tab = state.openEffectTabs.find((t) => t.key === state.activeRightTab);
        if (tab && tab.clipId !== state.selectedClipId) state.activeRightTab = 'properties';
      }
      emit('selection', { clipId: state.selectedClipId, clipIds: state.selectedClipIds.slice() });
      emit('change', { reason: 'selection' });
      return;
    }
  }
  if (opts.additive && id) {
    const ids = (state.selectedClipIds || []).slice();
    const at = ids.indexOf(id);
    if (at >= 0) {
      ids.splice(at, 1);
      state.selectedClipIds = ids;
      state.selectedClipId = ids[ids.length - 1] || null;
    } else {
      ids.push(id);
      state.selectedClipIds = ids;
      state.selectedClipId = id;
    }
  } else {
    const same = state.selectedClipId === id && (state.selectedClipIds || []).length <= 1;
    if (same && !opts.force) return;
    state.selectedClipId = id;
    state.selectedClipIds = id ? [id] : [];
  }
  state.selectedKfs = [];
  state.graphOpen = false;
  if (!opts.keepTab) {
    const tab = state.openEffectTabs.find((t) => t.key === state.activeRightTab);
    if (tab && tab.clipId !== state.selectedClipId) state.activeRightTab = 'properties';
  }
  emit('selection', { clipId: state.selectedClipId, clipIds: state.selectedClipIds.slice() });
  emit('change', { reason: 'selection' });
}

/** Replace or extend the clip multi-selection from box selection. */
export function setClipSelection(ids, additive = false) {
  const existing = new Set(allClips().map((c) => c.id));
  const clean = (Array.isArray(ids) ? ids : []).filter((id, i, a) => existing.has(id) && a.indexOf(id) === i);
  let next;
  if (additive) {
    next = (state.selectedClipIds || []).slice();
    for (const id of clean) if (!next.includes(id)) next.push(id);
  } else {
    next = clean;
  }
  const prev = state.selectedClipIds || [];
  if (prev.length === next.length && prev.every((id, i) => id === next[i])) return;
  state.selectedClipIds = next;
  state.selectedClipId = next[next.length - 1] || null;
  state.selectedKfs = [];
  state.graphOpen = false;
  validateTabs();
  const tab = state.openEffectTabs.find((t) => t.key === state.activeRightTab);
  if (tab && tab.clipId !== state.selectedClipId) state.activeRightTab = 'properties';
  emit('selection', { clipId: state.selectedClipId, clipIds: state.selectedClipIds.slice() });
  emit('change', { reason: 'selection' });
}

export function setPlayhead(time, opts = {}) {
  const max = Math.max(0, projectDuration());
  state.playhead = clamp(Number(time) || 0, 0, max);
  emit('playhead', { fromPlayback: !!opts.playback });
}

export function aspectLabel(project = state.project) {
  if (!project) return '';
  const preset = ASPECTS.find((a) => a.id === project.aspect && a.width === project.width && a.height === project.height);
  return preset ? preset.label : `Custom · ${project.width}×${project.height}`;
}

export function setAspect(aspectId) {
  const info = ASPECTS.find((a) => a.id === aspectId);
  if (!info) return;
  commit('Change aspect ratio', () => {
    state.project.aspect = info.id;
    state.project.width = info.width;
    state.project.height = info.height;
  });
}

export function setCustomAspect(width, height) {
  const w = Math.round(clamp(Number(width) || 0, 16, 7680));
  const h = Math.round(clamp(Number(height) || 0, 16, 7680));
  if (!w || !h) return;
  const matched = ASPECTS.find((a) => a.width === w && a.height === h);
  commit('Change aspect ratio', () => {
    state.project.width = w;
    state.project.height = h;
    state.project.aspect = matched ? matched.id : 'custom';
  });
}

export function setProjectSetup(patch = {}) {
  if (!state.project) return;
  commit('Project setup', () => {
    if (patch.name !== undefined) state.project.name = String(patch.name || 'Untitled Project').trim().slice(0, 60) || 'Untitled Project';
    if (patch.width !== undefined) state.project.width = Math.round(clamp(Number(patch.width) || 1920, 16, 7680));
    if (patch.height !== undefined) state.project.height = Math.round(clamp(Number(patch.height) || 1080, 16, 7680));
    if (patch.fps !== undefined) state.project.fps = clamp(Number(patch.fps) || 30, 1, 120);
    if (patch.aspect !== undefined) state.project.aspect = String(patch.aspect);
    if (patch.background !== undefined && /^#[0-9a-f]{6}$/i.test(patch.background)) state.project.background = patch.background;
  });
}

export function setProjectName(name) {
  const clean = String(name || '').trim().slice(0, 60) || 'Untitled Project';
  commit('Rename project', () => { state.project.name = clean; });
}

/* ---------------- Track & clip helpers ---------------- */

function trackByKind(kind, preferId) {
  if (!state.project) return null;
  if (preferId) {
    const t = state.project.tracks.find((x) => x.id === preferId);
    if (t) return t;
  }
  return state.project.tracks.find((x) => x.kind === kind) || null;
}

function trackEnd(track, excludeId = null) {
  let max = 0;
  for (const c of track.clips) if (c.id !== excludeId) max = Math.max(max, c.start + c.duration);
  return max;
}

function overlapsAt(track, start, end, excludeId = null) {
  return track.clips.some((c) => c.id !== excludeId && start < c.start + c.duration - 0.02 && end > c.start + 0.02);
}

function findFreeStart(track, desiredStart, duration) {
  let start = Math.max(0, desiredStart);
  const sorted = track.clips.slice().sort((a, b) => a.start - b.start);
  let moved = true;
  let guard = 0;
  while (moved && guard++ < 60) {
    moved = false;
    for (const c of sorted) {
      const cs = c.start, ce = c.start + c.duration;
      if (start < ce - 0.02 && start + duration > cs + 0.02) {
        start = ce;
        moved = true;
      }
    }
  }
  return round(start, 3);
}

function targetTrackForAsset(asset, preferKind) {
  if (asset.kind === 'audio') {
    const a1 = trackByKind('audio', 'track-audio-1');
    const a2 = trackByKind('audio', 'track-audio-2');
    if (preferKind === 'audio-2') return a2;
    return a1;
  }
  if (preferKind === 'overlay') return trackByKind('overlay');
  return trackByKind('main');
}

/**
 * Where a clip joins the magnetic main track: the nearest join (0, every clip
 * boundary, and the end) to `desiredStart`. Returns the join index and its time.
 */
function mainInsertSlot(track, desiredStart) {
  const sorted = track.clips.slice().sort((a, b) => a.start - b.start);
  if (!sorted.length) return { index: 0, start: 0 };
  const t = Math.max(0, Number(desiredStart) || 0);
  let cursor = 0;
  let best = null;
  for (let i = 0; i < sorted.length; i++) {
    const d = Math.abs(cursor - t);
    if (!best || d < best.d) best = { d, index: i, start: cursor };
    cursor += sorted[i].duration;
  }
  const dEnd = Math.abs(cursor - t);
  if (!best || dEnd <= best.d) best = { d: dEnd, index: sorted.length, start: cursor };
  return best;
}

export function addAssetToTimeline(assetId, opts = {}) {
  const asset = getAsset(assetId);
  if (!asset) { toast('Media asset not found.', 'error'); return null; }
  const chosen = opts.trackId ? state.project.tracks.find((t) => t.id === opts.trackId) : null;
  const chosenOk = chosen && !chosen.locked && ((asset.kind === 'audio' && chosen.kind === 'audio') || (asset.kind !== 'audio' && (chosen.kind === 'main' || chosen.kind === 'overlay')));
  const track = chosenOk ? chosen : targetTrackForAsset(asset, opts.trackKind);
  if (!track) return null;
  const dur = asset.kind === 'image' ? (opts.duration || 4) : Math.max(0.5, Math.min(asset.duration || 5, opts.duration || asset.duration || 5));
  const desired = opts.start ?? state.playhead;
  // On the magnetic main track a new clip joins the chain at the nearest join
  // (or at the end); it never lands on top of another clip or leaves a gap.
  const mainJoin = track.kind === 'main' && !opts.forceStart;
  const start = mainJoin ? round(mainInsertSlot(track, desired).start, 3) : round(opts.forceStart ? Math.max(0, desired) : findFreeStart(track, desired, dur), 3);
  const clip = makeClip(asset.kind, {
    assetId: asset.id, name: asset.name.replace(/\.[a-z0-9]+$/i, ''), start, duration: round(dur, 3), inPoint: 0,
  });
  commit('Add clip', () => {
    if (mainJoin) {
      const sorted = track.clips.slice().sort((a, b) => a.start - b.start);
      sorted.splice(mainInsertSlot(track, desired).index, 0, clip);
      track.clips = sorted;
    } else {
      track.clips.push(clip);
      track.clips.sort((a, b) => a.start - b.start);
    }
  });
  selectClip(clip.id);
  setPlayhead(start);
  return clip;
}

const TEXT_PRESETS = {
  title: { text: 'YOUR TITLE', fontSize: 92, color: '#ffffff', bold: true, box: false, letterSpacing: 2 },
  subtitle: { text: 'A short subtitle goes here', fontSize: 46, color: '#f2f5f8', bold: false, box: false, letterSpacing: 0 },
  lower: { text: 'ALEX MORGAN\nTravel Filmmaker', fontSize: 42, color: '#ffffff', bold: true, box: true, boxColor: '#0b0d12', boxOpacity: 0.62, letterSpacing: 1 },
  caption: { text: 'Wait for it…', fontSize: 54, color: '#0b0d12', bold: true, box: true, boxColor: '#ff5434', boxOpacity: 1, letterSpacing: 0 },
  neon: { text: 'NEON NIGHTS', fontSize: 96, color: '#60f5ff', bold: true, box: false, letterSpacing: 4 },
  quote: { text: '“Collect moments,\nnot things.”', fontSize: 70, color: '#ffe9c7', bold: false, box: false, letterSpacing: 1 },
  kinetic: { text: "RICK YOU CAN'T\nAND EXPECT\n*THE GOOD GUY*", fontSize: 56, color: '#ffffff', accentColor: '#ff3b4e', bold: true, box: false, letterSpacing: 2.5 },
  glow: { text: "YOU AIN'T GON'\nFIGHT FOR 'EM", fontSize: 58, color: '#ffffff', accentColor: '#9fe8ff', bold: true, box: false, letterSpacing: 3.5 },
};

export function addTextClip(presetId = 'title') {
  const track = trackByKind('text');
  const preset = TEXT_PRESETS[presetId] || TEXT_PRESETS.title;
  const dur = 3;
  const start = round(findFreeStart(track, state.playhead, dur), 3);
  const clip = makeClip('text', {
    name: preset.text.split('\n')[0].slice(0, 22), start, duration: dur,
    props: { ...preset, fontFamily: "'Segoe UI', 'Inter', system-ui, sans-serif", x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, blur: 0 },
  });
  commit('Add text', () => { track.clips.push(clip); track.clips.sort((a, b) => a.start - b.start); });
  selectClip(clip.id);
  state.activeRightTab = 'properties';
  setPlayhead(start);
  return clip;
}

export function addAdjustmentClip() {
  const track = trackByKind('adjustment');
  const remaining = Math.max(3, round(projectDuration() - state.playhead, 2));
  const dur = state.playhead < 0.01 ? Math.max(4, Math.min(8, remaining || 4)) : Math.min(remaining, 6);
  const start = round(findFreeStart(track, state.playhead, dur), 3);
  const clip = makeClip('adjustment', { name: 'Adjustment Layer', start, duration: round(dur, 2) });
  commit('Add adjustment layer', () => { track.clips.push(clip); track.clips.sort((a, b) => a.start - b.start); });
  selectClip(clip.id);
  state.activeRightTab = 'properties';
  setPlayhead(start);
  toast('Adjustment layer added — its color and effects affect tracks below it.');
  return clip;
}

/** Add a 3D Camera layer. One camera covers the whole timeline; the toolbar button selects it. */
export function addCameraClip() {
  let track = state.project.tracks.find((t) => t.kind === 'camera');
  const dur = Math.max(5, round(projectDuration(), 2));
  let clip = track && track.clips.find((c) => c.kind === 'camera');
  if (clip) {
    commit('Extend 3D Camera', () => { clip.duration = Math.max(clip.duration, dur); clip.start = 0; });
    selectClip(clip.id);
    state.activeRightTab = 'properties';
    if (state.playhead > clip.duration - 0.05) setPlayhead(0);
    toast('3D Camera selected — it moves only layers with 3D Layer turned on.');
    return clip;
  }
  clip = makeClip('camera', { name: '3D Camera', start: 0, duration: dur });
  commit('Add 3D Camera', () => {
    if (!track) {
      track = { id: uid('track'), name: '3D Camera', kind: 'camera', icon: 'camera', hidden: false, locked: false, muted: false, clips: [] };
      state.project.tracks.unshift(track);
    }
    track.clips.push(clip);
    track.clips.sort((a, b) => a.start - b.start);
  });
  selectClip(clip.id);
  state.activeRightTab = 'properties';
  if (state.playhead > clip.duration - 0.05) setPlayhead(0);
  toast('3D Camera added. Turn on 3D Layer on the clips, texts or compound clips it should move.');
  return clip;
}

export function deleteClip(clipId) {
  const found = getClipTrack(clipId);
  if (!found) return;
  if (found.track.locked) { toast('This track is locked.', 'error'); return; }
  commit('Delete clip', () => {
    found.track.clips.splice(found.index, 1);
    state.openEffectTabs = state.openEffectTabs.filter((t) => !(t.clipId === clipId));
  });
  if (state.selectedClipId === clipId) {
    state.selectedClipId = state.selectedClipIds.find((id) => id !== clipId) || null;
    state.activeRightTab = 'properties';
    state.selectedKfs = [];
  }
  afterMutate('selection');
}

export function deleteSelectedClip() {
  const ids = (state.selectedClipIds && state.selectedClipIds.length ? state.selectedClipIds.slice() : (state.selectedClipId ? [state.selectedClipId] : []));
  if (!ids.length) { toast('Select a clip to delete.', 'info'); return; }
  const removable = [];
  let skipped = 0;
  for (const id of ids) {
    const found = getClipTrack(id);
    if (!found) continue;
    if (found.track.locked) { skipped += 1; continue; }
    removable.push(found);
  }
  if (!removable.length) { toast('The selected track is locked.', 'error'); return; }
  const gone = new Set(removable.map((fn) => fn.clip.id));
  commit(removable.length > 1 ? `Delete ${removable.length} clips` : 'Delete clip', () => {
    for (const fn of removable) {
      const idx = fn.track.clips.findIndex((c) => c.id === fn.clip.id);
      if (idx >= 0) fn.track.clips.splice(idx, 1);
    }
    state.openEffectTabs = state.openEffectTabs.filter((t) => !gone.has(t.clipId));
  });
  state.selectedClipId = null;
  state.selectedClipIds = [];
  state.activeRightTab = 'properties';
  state.selectedKfs = [];
  afterMutate('selection');
  if (skipped) toast(`${removable.length} deleted · ${skipped} on locked track${skipped === 1 ? '' : 's'} kept`, 'info');
  else toast(removable.length > 1 ? `${removable.length} clips deleted` : 'Clip deleted', 'info', 1500);
}

/** Give every child clip inside a compound fresh ids (recursively) so copies,
 * splits and nested compounds never share media-pool entries or keyframes. */
function refreshCompoundIds(clip) {
  if (!clip || clip.kind !== 'compound' || !clip.compound || !clip.compound.project) return;
  for (const tr of clip.compound.project.tracks || []) {
    for (const c of tr.clips || []) {
      c.id = uid('clip');
      c.linkId = null;
      c.groupId = null;
      refreshCompoundIds(c);
    }
  }
}

/** Deep-clone a clip with fresh ids and remapped effect/keyframe references. */
function cloneClipFresh(orig) {
  const copy = deepClone(orig);
  copy.id = uid('clip');
  refreshCompoundIds(copy);
  copy.name = `${orig.name} copy`;
  copy.effects = (orig.effects || []).map((fx) => ({ ...deepClone(fx), id: uid('fx') }));
  const remap = {};
  (orig.effects || []).forEach((fx, i) => { remap[fx.id] = copy.effects[i].id; });
  const remappedKf = {};
  for (const [path, arr] of Object.entries(orig.keyframes || {})) {
    const keys = (arr || []).map((k) => ({ ...deepClone(k), id: uid('kf') }));
    const m = path.match(/^fx\.([^.]+)\.(.+)$/);
    remappedKf[m && remap[m[1]] ? `fx.${remap[m[1]]}.${m[2]}` : path] = keys;
  }
  copy.keyframes = remappedKf;
  copy.animations = (orig.animations || []).map((a) => ({ ...deepClone(a), id: uid('anim') }));
  copy.markers = (orig.markers || []).map((m) => ({ ...deepClone(m), id: uid('lmk') }));
  copy.transitionOut = null;
  copy.linkId = null;
  copy.groupId = null;
  return copy;
}

/** Create a new track just above `srcTrack`, keeping its layer family. */
function makeTrackAbove(srcTrack, clipKind, label = 'Copy') {
  const meta = CUSTOM_TRACK_META[clipTrackFamily(clipKind ? { kind: clipKind } : { kind: srcTrack.kind === 'main' ? 'overlay' : srcTrack.kind })] || CUSTOM_TRACK_META.overlay;
  const baseName = srcTrack.kind === 'main' ? 'Video' : srcTrack.name;
  const track = {
    id: uid('track'),
    name: uniqueTrackName(`${baseName} ${label}`),
    kind: meta.kind,
    icon: meta.icon,
    hidden: false,
    locked: false,
    muted: false,
    clips: [],
  };
  const idx = state.project.tracks.indexOf(srcTrack);
  state.project.tracks.splice(Math.max(0, idx), 0, track);
  return track;
}

/** Duplicate selected clips onto a new track directly above each source track. */
export function duplicateSelectedClip() {
  const sources = selectedClips().map((clip) => ({ clip, found: getClipTrack(clip.id) })).filter((s) => s.found && !s.found.track.locked);
  if (!sources.length) { toast('Select a clip to duplicate.', 'info'); return; }
  const copies = [];
  const madeFor = new Map();
  commit(sources.length > 1 ? `Duplicate ${sources.length} clips` : 'Duplicate clip', () => {
    for (const { clip: orig, found } of sources) {
      const copy = cloneClipFresh(orig);
      let target = madeFor.get(found.track.id);
      if (!target) {
        const kind = orig.kind === 'audio' ? 'audio' : orig.kind === 'text' ? 'text' : orig.kind === 'adjustment' ? 'adjustment' : 'overlay';
        target = makeTrackAbove(found.track, kind, 'Copy');
        madeFor.set(found.track.id, target);
      }
      copy.start = round(findFreeStart(target, orig.start, copy.duration), 4);
      target.clips.push(copy);
      target.clips.sort((a, b) => a.start - b.start);
      copies.push(copy);
    }
  });
  state.selectedClipIds = copies.map((c) => c.id);
  state.selectedClipId = copies[copies.length - 1].id;
  state.activeRightTab = 'properties';
  state.selectedKfs = [];
  emit('selection', { clipId: state.selectedClipId, clipIds: state.selectedClipIds.slice() });
  setPlayhead(copies[0].start);
  const trackCount = madeFor.size;
  toast(copies.length > 1 ? `${copies.length} clips duplicated to ${trackCount} new track${trackCount === 1 ? '' : 's'} above` : 'Clip duplicated to a new track above the original', 'success', 2200);
}

/* ---------------- Clip clipboard (copy / cut / paste) ---------------- */

export function copySelectedClips() {
  const entries = selectedClips().map((c) => ({ clip: c, found: getClipTrack(c.id) })).filter((e) => e.found);
  if (!entries.length) { toast('Select one or more clips to copy.', 'info'); return false; }
  clipboard.clips = entries.map(({ clip, found }) => ({ ...deepClone(clip), _srcTrackId: found.track.id }));
  toast(`${entries.length} clip${entries.length === 1 ? '' : 's'} copied`, 'info', 1400);
  return true;
}

export function cutSelectedClips() {
  if (!copySelectedClips()) return false;
  deleteSelectedClip();
  return true;
}

export function hasClipClipboard() { return !!(clipboard.clips && clipboard.clips.length); }

function pasteTrackForClip(orig) {
  const origTrack = state.project.tracks.find((t) => t.id === orig._srcTrackId);
  if (origTrack && !origTrack.locked && trackAcceptsClip(origTrack, orig)) return origTrack;
  const candidates = state.project.tracks.filter((t) => !t.locked && trackAcceptsClip(t, orig));
  if (origTrack) {
    const sameKind = candidates.find((t) => t.kind === origTrack.kind);
    if (sameKind) return sameKind;
  }
  const preferred = orig.kind === 'audio' ? ['audio'] : orig.kind === 'text' ? ['text', 'overlay'] : orig.kind === 'adjustment' ? ['adjustment'] : ['main', 'overlay'];
  for (const kind of preferred) {
    const t = candidates.find((x) => x.kind === kind);
    if (t) return t;
  }
  if (candidates.length) return candidates[0];
  return null;
}

export function pasteClips() {
  if (!clipboard.clips || !clipboard.clips.length) { toast('Nothing copied yet. Copy a clip first.', 'info'); return false; }
  const minStart = Math.min(...clipboard.clips.map((c) => c.start));
  const pasted = [];
  commit(clipboard.clips.length > 1 ? `Paste ${clipboard.clips.length} clips` : 'Paste clip', () => {
    for (const raw of clipboard.clips) {
      const orig = deepClone(raw);
      const copy = cloneClipFresh(orig);
      const desired = round(Math.max(0, state.playhead + (orig.start - minStart)), 3);
      let track = pasteTrackForClip(copy);
      if (!track) {
        track = makeCustomTrack(copy);
        const insertAt = orig._srcTrackId ? state.project.tracks.findIndex((t) => t.id === orig._srcTrackId) : -1;
        state.project.tracks.splice(insertAt >= 0 ? insertAt : 0, 0, track);
      }
      copy.start = round(findFreeStart(track, desired, copy.duration), 3);
      track.clips.push(copy);
      track.clips.sort((a, b) => a.start - b.start);
      delete copy._srcTrackId;
      pasted.push(copy);
    }
  });
  state.selectedClipIds = pasted.map((c) => c.id);
  state.selectedClipId = pasted[pasted.length - 1].id;
  state.activeRightTab = 'properties';
  emit('selection', { clipId: state.selectedClipId, clipIds: state.selectedClipIds.slice() });
  toast(`${pasted.length} clip${pasted.length === 1 ? '' : 's'} pasted`, 'success', 1500);
  return true;
}

/** Store source track ids alongside copied clips so paste prefers the same track. */
export function copyClipWithTrack(clipId) {
  const found = getClipTrack(clipId);
  if (!found) return false;
  const copy = deepClone(found.clip);
  copy._srcTrackId = found.track.id;
  clipboard.clips = [copy];
  return true;
}

/* ---------------- Effects & keyframes clipboard ---------------- */

export function copyEffectsFromClip(clipId = state.selectedClipId) {
  const clip = getClip(clipId);
  if (!clip) { toast('Select a clip first.', 'info'); return false; }
  if (!(clip.effects || []).length) { toast('This clip has no effects to copy.', 'info'); return false; }
  const fxIds = {};
  const keyframes = {};
  for (const fx of clip.effects) fxIds[fx.id] = fx.effectId;
  for (const [path, arr] of Object.entries(clip.keyframes || {})) {
    const m = path.match(/^fx\.([^.]+)\.(.+)$/);
    if (m && fxIds[m[1]]) keyframes[path] = deepClone(arr);
  }
  clipboard.effects = { effects: deepClone(clip.effects), fxIds, keyframes, sourceName: clip.name };
  toast(`${clip.effects.length} effect${clip.effects.length === 1 ? '' : 's'} copied`, 'info', 1400);
  return true;
}

export function hasCopiedEffects() { return !!(clipboard.effects && clipboard.effects.effects && clipboard.effects.effects.length); }

export function hasCopiedKeyframes() { return !!(clipboard.keyframes && Object.keys(clipboard.keyframes.keyframes || {}).length); }

export function pasteEffectsToClip(clipId) {
  if (!hasCopiedEffects()) { toast('Copy effects from a clip first.', 'info'); return false; }
  // With no explicit target, paste to every selected visual clip; the primary
  // clip is used when nothing is in the multi-selection.
  const targetIds = clipId ? [clipId] : ((state.selectedClipIds && state.selectedClipIds.length) ? state.selectedClipIds : (state.selectedClipId ? [state.selectedClipId] : []));
  const targets = targetIds.map((id) => getClip(id)).filter((c) => c && c.kind !== 'audio');
  const unique = targets.filter((c, i, a) => a.indexOf(c) === i);
  if (!unique.length) { toast('Select a visual clip to paste effects onto.', 'info'); return false; }
  const pack = clipboard.effects;
  commit(unique.length > 1 ? `Paste effects to ${unique.length} clips` : 'Paste effects', () => {
    for (const clip of unique) {
      const remap = {};
      clip.effects = pack.effects.map((fx) => {
        const nid = uid('fx');
        remap[fx.id] = nid;
        const def = effectById(fx.effectId);
        return { id: nid, effectId: fx.effectId, enabled: fx.enabled !== false, params: { ...(def ? defaultParams(def) : {}), ...deepClone(fx.params || {}) } };
      });
      for (const path of Object.keys(clip.keyframes || {})) if (path.startsWith('fx.')) delete clip.keyframes[path];
      for (const [path, arr] of Object.entries(pack.keyframes || {})) {
        const m = path.match(/^fx\.([^.]+)\.(.+)$/);
        if (!m || !remap[m[1]]) continue;
        clip.keyframes[`fx.${remap[m[1]]}.${m[2]}`] = arr.map((k) => ({ ...deepClone(k), id: uid('kf') }));
      }
    }
  });
  state.openEffectTabs = [];
  state.activeRightTab = 'properties';
  emit('ui', { rightTab: true });
  toast(`Effects pasted to ${unique.length} clip${unique.length === 1 ? '' : 's'}`, 'success', 1600);
  return true;
}

export function copyKeyframesFromClip(clipId = state.selectedClipId) {
  const clip = getClip(clipId);
  if (!clip) { toast('Select a clip first.', 'info'); return false; }
  const picked = (state.selectedKfs || []).filter((s) => s.clipId === clip.id);
  const keyframes = {};
  const fxIds = {};
  if (picked.length) {
    for (const sel of picked) {
      const kf = (clip.keyframes[sel.path] || []).find((k) => k.id === sel.kfId);
      if (!kf) continue;
      (keyframes[sel.path] = keyframes[sel.path] || []).push(deepClone(kf));
      const m = sel.path.match(/^fx\.([^.]+)\.(.+)$/);
      if (m) { const fx = clip.effects.find((f) => f.id === m[1]); if (fx) fxIds[m[1]] = fx.effectId; }
    }
  } else {
    for (const [path, arr] of Object.entries(clip.keyframes || {})) {
      if (!Array.isArray(arr) || !arr.length) continue;
      keyframes[path] = deepClone(arr);
      const m = path.match(/^fx\.([^.]+)\.(.+)$/);
      if (m) { const fx = clip.effects.find((f) => f.id === m[1]); if (fx) fxIds[m[1]] = fx.effectId; }
    }
  }
  const count = Object.values(keyframes).reduce((n, a) => n + a.length, 0);
  if (!count) { toast('This clip has no keyframes to copy.', 'info'); return false; }
  clipboard.keyframes = { keyframes, fxIds, sourceName: clip.name };
  toast(`${count} keyframe${count === 1 ? '' : 's'} copied`, 'info', 1400);
  return true;
}

export function pasteKeyframesToClip(clipId) {
  if (!hasCopiedKeyframes()) { toast('Copy keyframes from a clip first.', 'info'); return false; }
  const targetIds = clipId ? [clipId] : ((state.selectedClipIds && state.selectedClipIds.length) ? state.selectedClipIds : (state.selectedClipId ? [state.selectedClipId] : []));
  const targets = targetIds.map((id) => getClip(id)).filter(Boolean);
  const unique = targets.filter((c, i, a) => a.indexOf(c) === i);
  if (!unique.length) { toast('Select a clip to paste keyframes onto.', 'info'); return false; }
  const pack = clipboard.keyframes;
  let added = 0;
  let skipped = 0;
  commit(unique.length > 1 ? `Paste keyframes to ${unique.length} clips` : 'Paste keyframes', () => {
    for (const clip of unique) {
      const next = {};
      for (const [path, arr] of Object.entries(pack.keyframes || {})) {
        let targetPath = path;
        const m = path.match(/^fx\.([^.]+)\.(.+)$/);
        if (m) {
          const effectId = pack.fxIds && pack.fxIds[m[1]];
          const inst = effectId ? (clip.effects || []).find((f) => f.effectId === effectId) : null;
          if (!inst) { skipped += arr.length; continue; }
          targetPath = `fx.${inst.id}.${m[2]}`;
        }
        next[targetPath] = arr.map((k) => ({ ...deepClone(k), id: uid('kf') }));
        added += arr.length;
      }
      clip.keyframes = next;
      clip.animations = [];
    }
    state.selectedKfs = [];
  });
  toast(`Pasted ${added} keyframe${added === 1 ? '' : 's'}${skipped ? ` · ${skipped} skipped (effect missing on clip)` : ''}`, skipped ? 'info' : 'success', 1900);
  return true;
}

/* ---------------- Clip actions: extract audio, fit to comp ---------------- */

export function extractAudioFromClip(clipId) {
  const found = getClipTrack(clipId);
  if (!found) return false;
  const clip = found.clip;
  if (clip.kind !== 'video') { toast('Extract Audio works on video clips.', 'info'); return false; }
  if (clip.audioDetached) { toast('Audio is already extracted from this clip.', 'info'); return false; }
  const asset = getAsset(clip.assetId);
  if (!asset || !asset.hasAudio) { toast('This video has no audio track to extract.', 'info'); return false; }
  if (!state.project) return false;
  const audioTrack = state.project.tracks.find((t) => t.kind === 'audio' && !t.locked && trackRangeFree(t, clip.start, clip.duration));
  let madeTrack = null;
  // Keep the video's Volume setting (static value and keyframes) so extracting
  // the sound does not change how loud the mix is.
  const srcVolume = Number(clip.props && clip.props.volume);
  const volume = Number.isFinite(srcVolume) ? srcVolume : 100;
  const volumeKeys = (Array.isArray(clip.keyframes && clip.keyframes['props.volume']) ? clip.keyframes['props.volume'] : [])
    .map((k) => ({ id: uid('kf'), t: k.t, value: k.value, points: Array.isArray(k.points) && k.points.length === 4 ? k.points.slice() : EASE_IN_OUT.points.slice(), easeName: k.easeName || 'Ease In Out' }));
  const audioClip = makeClip('audio', {
    assetId: clip.assetId, name: `${clip.name} (Audio)`, start: clip.start, duration: clip.duration,
    inPoint: clip.inPoint, speed: clip.speed || 1, props: { ...defaultProps('audio'), volume },
    keyframes: volumeKeys.length ? { 'props.volume': volumeKeys } : {},
  });
  commit('Extract audio', () => {
    clip.audioDetached = true;
    let target = audioTrack;
    if (!target) {
      target = makeCustomTrack(audioClip);
      target.name = uniqueTrackName('Extracted Audio');
      const srcIdx = state.project.tracks.indexOf(found.track);
      state.project.tracks.splice(srcIdx + 1, 0, target);
      madeTrack = target;
    }
    target.clips.push(audioClip);
    target.clips.sort((a, b) => a.start - b.start);
  });
  selectClip(audioClip.id);
  toast(`Audio extracted to ${madeTrack ? 'a new audio track' : 'the audio track'}`, 'success');
  return true;
}

export function fitClipToComp(clipId, mode = 'size') {
  const clip = getClip(clipId);
  if (!clip) return false;
  if (clip.kind === 'audio' || clip.kind === 'text' || clip.kind === 'adjustment') {
    toast('Fit to comp works on video and image layers.', 'info');
    return false;
  }
  const fit = mode === 'width' ? 'width' : mode === 'height' ? 'height' : 'cover';
  commit(`Fit to comp ${{ size: 'size', width: 'width', height: 'height' }[mode] || 'size'}`, () => {
    clip.props.fit = fit;
    clip.props.x = 0;
    clip.props.y = 0;
    clip.props.scale = 100;
    for (const path of ['props.x', 'props.y', 'props.scale']) delete clip.keyframes[path];
  });
  toast(mode === 'width' ? 'Fitted to comp width' : mode === 'height' ? 'Fitted to comp height' : 'Fitted to comp size', 'success', 1500);
  return true;
}

function rippleTrackAfter(track, afterTime, amount, excludeIds = new Set()) {
  for (const c of track.clips) {
    if (excludeIds.has(c.id)) continue;
    if (c.start >= afterTime - 0.001) c.start = round(c.start + amount, 4);
  }
}

function rippleAllAfter(afterTime, amount, excludeIds = new Set()) {
  for (const track of state.project.tracks) {
    if (track.kind === 'audio') rippleTrackAfter(track, afterTime, amount, excludeIds);
    else rippleTrackAfter(track, afterTime, amount, excludeIds);
  }
}

/** Split a clip in its track. Returns the new right-hand clip id, or null. */
function splitClipRaw(clipId, splitTime) {
  const found = getClipTrack(clipId);
  if (!found || found.track.locked) return null;
  const { track, clip, index } = found;
  const local = splitTime - clip.start;
  if (local <= 0.04 || local >= clip.duration - 0.04) return null;
  const leftDur = round(local, 4);
  const rightDur = round(clip.duration - leftDur, 4);
  const right = deepClone(clip);
  right.id = uid('clip');
  refreshCompoundIds(right);
  right.start = round(clip.start + leftDur, 4);
  right.duration = rightDur;
  const spd = clip.speed || 1;
  if (clip.reverse && (clip.kind === 'video' || clip.kind === 'audio')) {
    // A reversed clip plays its source window from the end toward the start.
    // The right half therefore keeps the original inPoint, and the left half
    // moves its inPoint up by the source length of the right half.
    right.inPoint = clip.inPoint;
    clip.inPoint = round(clip.inPoint + rightDur * spd, 4);
  } else if (clip.kind === 'video' || clip.kind === 'audio') {
    right.inPoint = round(clip.inPoint + leftDur * spd, 4);
  }
  if (clip.kind === 'image' || clip.kind === 'solid') right.inPoint = clip.inPoint;
  if (clip.timeRemap && clip.timeRemap.enabled && Array.isArray(clip.timeRemap.keys) && clip.timeRemap.keys.length >= 2) {
    const remapLeft = clip.timeRemap.keys.filter((k) => k.t <= leftDur + 1e-4).map((k) => ({ ...deepClone(k), id: uid('trk') }));
    const remapRight = clip.timeRemap.keys.filter((k) => k.t >= leftDur - 1e-4).map((k) => ({ ...deepClone(k), id: uid('trk'), t: round(Math.max(0, k.t - leftDur), 4) }));
    clip.timeRemap = { enabled: remapLeft.length >= 2, keys: remapLeft };
    right.timeRemap = { enabled: remapRight.length >= 2, keys: remapRight };
  }
  // Keyframes: divide at the cut, shift the right side back to zero.
  right.keyframes = {};
  for (const [path, arr] of Object.entries(clip.keyframes || {})) {
    const ly = [], ry = [];
    for (const k of arr) {
      const kk = { ...k, id: uid('kf') };
      if (k.t <= leftDur + 1e-4) ly.push(kk);
      if (k.t >= leftDur - 1e-4) ry.push({ ...kk, id: uid('kf'), t: round(Math.max(0, k.t - leftDur), 4) });
    }
    // Preserve the exact split value on both sides for continuity.
    if (ly.length && ry.length) {
      const boundaryVal = evalPath(clip, path, leftDur, 0);
      if (!ly.some((k) => Math.abs(k.t - leftDur) < 1e-3)) ly.push({ id: uid('kf'), t: leftDur, value: boundaryVal, points: EASE_IN_OUT.points.slice(), easeName: EASE_IN_OUT.name || 'Ease In Out' });
      if (!ry.some((k) => Math.abs(k.t) < 1e-3)) ry.push({ id: uid('kf'), t: 0, value: boundaryVal, points: EASE_IN_OUT.points.slice(), easeName: EASE_IN_OUT.name || 'Ease In Out' });
    }
    if (ly.length) { ly.sort((a, b) => a.t - b.t); clip.keyframes[path] = ly; } else delete clip.keyframes[path];
    if (ry.length) { ry.sort((a, b) => a.t - b.t); right.keyframes[path] = ry; }
  }
  clip.duration = leftDur;
  const movedTransition = clip.transitionOut ? deepClone(clip.transitionOut) : null;
  clip.transitionOut = null;
  right.transitionOut = movedTransition;
  track.clips.splice(index + 1, 0, right);
  track.clips.sort((a, b) => a.start - b.start);
  return right.id;
}

export function splitSelectedAtPlayhead() {
  let found = state.selectedClipId ? getClipTrack(state.selectedClipId) : null;
  const t = state.playhead;
  if (!found || t <= found.clip.start + 0.04 || t >= found.clip.start + found.clip.duration - 0.04) {
    // Fall back to a clip under the playhead on the main track.
    const main = trackByKind('main');
    const c = main ? main.clips.find((x) => t > x.start + 0.04 && t < x.start + x.duration - 0.04) : null;
    if (c) found = getClipTrack(c.id);
  }
  if (!found) { toast('Move the playhead inside a clip to split it.', 'info'); return false; }
  if (found.track.locked) { toast('This track is locked.', 'error'); return false; }
  let newId = null;
  commit('Split clip', () => { newId = splitClipRaw(found.clip.id, state.playhead); });
  if (newId) { toast('Clip split at playhead'); return true; }
  toast('Move the playhead inside the clip (not on its edge).', 'info');
  return false;
}

/** Freeze the current frame: keep the original clip untouched and place a 2 s frozen still on a new track above it. */
export function freezeFrameAtPlayhead() {
  let found = state.selectedClipId ? getClipTrack(state.selectedClipId) : null;
  const t = state.playhead;
  if (!found || t < found.clip.start - 0.001 || t > found.clip.start + found.clip.duration + 0.001) {
    const candidates = state.project.tracks.filter((tr) => tr.kind === 'main' || tr.kind === 'overlay').flatMap((tr) => tr.clips).filter((c) => t >= c.start && t <= c.start + c.duration);
    if (candidates.length) found = getClipTrack(candidates.sort((a, b) => b.start - a.start)[0].id);
  }
  if (!found) { toast('Place the playhead over a video or image clip to freeze a frame.', 'info'); return false; }
  if (found.track.locked) { toast('This track is locked.', 'error'); return false; }
  const clip = found.clip;
  if (!clip.assetId || (clip.kind !== 'video' && clip.kind !== 'image')) { toast('Freeze frame works on video and image clips.', 'info'); return false; }
  const asset = getAsset(clip.assetId);
  if (!asset) { toast('The clip media is missing.', 'error'); return false; }
  if (clip.freeze) { toast('This is already a freeze frame. Move the playhead onto the original clip.', 'info'); return false; }
  const local = clamp(t - clip.start, 0, clip.duration);
  const F = 2.0;
  const boundary = round(clip.start + local, 4);
  let sourceTime = 0;
  if (clip.kind === 'video') {
    const spd = clip.speed || 1;
    if (clip.timeRemap && clip.timeRemap.enabled && clip.timeRemap.keys.length >= 2) sourceTime = evalTimeRemapAt(clip.timeRemap, local);
    else if (clip.reverse) sourceTime = clip.inPoint + (clip.duration - local) * spd;
    else sourceTime = clip.inPoint + local * spd;
    if (asset.duration) sourceTime = clamp(sourceTime, 0, Math.max(0, asset.duration - 0.03));
  }
  let freezeId = null;
  let newTrackId = null;
  commit('Freeze frame', () => {
    const freeze = makeClip(originalKind(clip), {
      name: `${clip.name} · Freeze`,
      assetId: clip.assetId,
      start: boundary,
      duration: F,
      inPoint: round(sourceTime, 4),
      freeze: true,
      props: deepClone(clip.props),
      color: deepClone(clip.color),
      effects: (clip.effects || []).map((fx) => ({ ...deepClone(fx), id: uid('fx') })),
    });
    // Keep the source clip's transform at the frozen frame so the picture
    // does not jump: bake any animated transform values into the still's props.
    for (const key of ['x', 'y', 'scale', 'rotation', 'opacity', 'blur']) {
      freeze.props[key] = round(evalPath(clip, `props.${key}`, local, PROP_DEFS[key].def), 4);
    }
    const srcIdx = state.project.tracks.indexOf(found.track);
    const tr = {
      id: uid('track'), name: uniqueTrackName(`${found.track.kind === 'main' ? 'Video' : found.track.name} Freeze`),
      kind: 'overlay', icon: 'layers', hidden: false, locked: false, muted: false, clips: [freeze],
    };
    state.project.tracks.splice(Math.max(0, srcIdx), 0, tr);
    newTrackId = tr.id;
    freezeId = freeze.id;
    state.selectedClipIds = [freeze.id];
    state.selectedClipId = freeze.id;
    state.activeRightTab = 'properties';
    state.selectedKfs = [];
    state.openEffectTabs = [];
  });
  if (!freezeId || !newTrackId) { toast('Could not create the freeze frame.', 'error'); return false; }
  emit('selection', { clipId: freezeId, clipIds: [freezeId] });
  toast(`Freeze frame (${F.toFixed(1)}s) placed on a new track above · original clip untouched`, 'success', 2400);
  return true;
}

function originalKind(clip) {
  return clip.kind === 'image' ? 'image' : clip.kind;
}

/* ---------------- Link / Group / Compound / Solid / Magnet ---------------- */

/**
 * Main track magnet: pack the main track from time 0 so every clip touches the
 * previous one. `excludeId` leaves one clip out (used while it is dragged).
 */
export function packMainTrackRaw(excludeId = null) {
  const main = state.project && state.project.tracks.find((t) => t.kind === 'main');
  if (!main) return;
  let cursor = 0;
  for (const c of main.clips.filter((c) => c.id !== excludeId).sort((a, b) => a.start - b.start)) {
    c.start = round(cursor, 4);
    cursor += c.duration;
  }
  main.clips.sort((a, b) => a.start - b.start);
}

/** All clips that move together with `clipId` (links and groups). */
export function linkedMoveClips(clipId) {
  const clip = getClip(clipId);
  if (!clip) return [];
  const out = [];
  const seen = new Set();
  for (const c of allClips()) {
    if (c.id === clipId) { out.push(c); seen.add(c.id); continue; }
    const linked = clip.linkId && c.linkId === clip.linkId;
    const grouped = clip.groupId && c.groupId === clip.groupId;
    if ((linked || grouped) && !seen.has(c.id)) { out.push(c); seen.add(c.id); }
  }
  return out;
}

export function groupMembers(clipId) {
  const clip = getClip(clipId);
  if (!clip || !clip.groupId) return clip ? [clip] : [];
  return allClips().filter((c) => c.groupId === clip.groupId);
}

/** Link (layer link) or Group (selection group) the selected clips. */
export function linkSelectedClips(mode = 'link') {
  const clips = selectedClips();
  if (clips.length < 2) { toast('Select at least two clips to link or group.', 'info'); return false; }
  const id = uid(mode === 'group' ? 'grp' : 'lnk');
  commit(mode === 'group' ? `Group ${clips.length} clips` : `Link ${clips.length} layers`, () => {
    for (const c of clips) {
      if (mode === 'group') c.groupId = id;
      else c.linkId = id;
    }
  });
  toast(mode === 'group' ? `${clips.length} clips grouped` : `${clips.length} layers linked — they move together`, 'success', 2000);
  return true;
}

export function unlinkSelectedClips() {
  const clips = selectedClips();
  if (!clips.length) { toast('Select a linked or grouped clip first.', 'info'); return false; }
  const linkIds = new Set(clips.map((c) => c.linkId).filter(Boolean));
  const groupIds = new Set(clips.map((c) => c.groupId).filter(Boolean));
  if (!linkIds.size && !groupIds.size) { toast('These clips are not linked or grouped.', 'info'); return false; }
  let count = 0;
  commit('Unlink clips', () => {
    for (const c of allClips()) {
      if ((c.linkId && linkIds.has(c.linkId)) || (c.groupId && groupIds.has(c.groupId))) {
        if (c.linkId && linkIds.has(c.linkId)) { c.linkId = null; count += 1; }
        if (c.groupId && groupIds.has(c.groupId)) { c.groupId = null; if (!linkIds.size) count += 1; }
      }
    }
  });
  toast('Link / group removed', 'info', 1600);
  return true;
}

function pruneEmptyCustomTracks() {
  state.project.tracks = state.project.tracks.filter((t) => t.clips.length > 0 || isStandardTrackId(t.id) || t.locked);
}

/** Nest the selected visual layers into one reusable compound clip on a new track above. */
export function makeCompoundClipFromSelection() {
  const entries = selectedClips().map((c) => ({ clip: c, found: getClipTrack(c.id) })).filter((e) => e.found && !e.found.track.locked);
  if (!entries.length) { toast('Select clips to make a compound clip.', 'info'); return null; }
  const visual = entries.filter((e) => e.clip.kind !== 'audio' && e.clip.kind !== 'camera');
  const skippedAudio = entries.length - visual.length;
  if (!visual.length) { toast('Compound clips need video, image, text, solid or adjustment layers (not audio or camera).', 'info'); return false; }
  const minStart = Math.min(...visual.map((e) => e.clip.start));
  const maxEnd = Math.max(...visual.map((e) => e.clip.start + e.clip.duration));
  const span = Math.max(0.1, round(maxEnd - minStart, 4));
  const selectedIds = new Set(visual.map((e) => e.clip.id));
  const topIdx = Math.min(...visual.map((e) => state.project.tracks.indexOf(e.found.track)));
  const usedTracks = state.project.tracks.filter((tr) => tr.clips.some((c) => selectedIds.has(c.id)));
  const childTracks = [];
  usedTracks.forEach((tr, i) => {
    const clips = tr.clips.filter((c) => selectedIds.has(c.id)).map((c) => {
      const copy = deepClone(c);
      copy.id = uid('clip');
      copy.start = round(c.start - minStart, 4);
      copy.linkId = null; copy.groupId = null;
      refreshCompoundIds(copy);
      return copy;
    });
    if (clips.length) {
      childTracks.push({
        id: `ctrack-${i}-${uid('t')}`, name: tr.name, kind: tr.kind,
        icon: tr.icon || 'layers', hidden: !!tr.hidden, locked: false, muted: !!tr.muted, clips,
      });
    }
  });
  const project = state.project;
  const childProject = {
    name: 'Compound Content', width: project.width, height: project.height, fps: project.fps,
    aspect: project.aspect, background: project.background, mainMagnet: false, transparent: true, markers: [], tracks: childTracks,
  };
  // A compound renders its children in their original top-to-bottom order.
  const ordered = [];
  for (const tr of project.tracks) {
    if (usedTracks.includes(tr)) ordered.push(childTracks[usedTracks.indexOf(tr)]);
  }
  childProject.tracks = ordered;
  let created = null;
  commit('Create compound clip', () => {
    for (const tr of project.tracks) tr.clips = tr.clips.filter((c) => !selectedIds.has(c.id));
    const compound = makeClip('compound', {
      name: `Compound Clip (${visual.length} layer${visual.length === 1 ? '' : 's'})`,
      start: round(minStart, 4), duration: span,
      compound: { width: project.width, height: project.height, fps: project.fps, project: childProject },
    });
    const newTrack = {
      id: uid('track'), name: uniqueTrackName('Compound'), kind: 'overlay', icon: 'layers',
      hidden: false, locked: false, muted: false, clips: [compound],
    };
    const topTrack = project.tracks[Math.max(0, Math.min(topIdx, project.tracks.length - 1))];
    const insertAt = Math.max(0, project.tracks.indexOf(topTrack));
    project.tracks.splice(insertAt, 0, newTrack);
    pruneEmptyCustomTracks();
    created = compound;
  });
  if (created) {
    state.selectedClipIds = [created.id];
    state.selectedClipId = created.id;
    state.activeRightTab = 'properties';
    state.selectedKfs = [];
    emit('selection', { clipId: created.id, clipIds: [created.id] });
    toast(`Compound clip created from ${visual.length} layer${visual.length === 1 ? '' : 's'}${skippedAudio ? ' · audio layers were kept outside' : ''}`, 'success', 2600);
  }
  return created;
}

/** Put a compound clip's inner layers back on the timeline, aligned to its start. */
export function releaseCompoundClip(clipId = state.selectedClipId) {
  const found = getClipTrack(clipId);
  const clip = found && found.clip;
  if (!clip || clip.kind !== 'compound' || !clip.compound || !clip.compound.project) { toast('Select a compound clip first.', 'info'); return false; }
  const inner = clip.compound.project;
  const refStart = clip.start;
  const newIds = [];
  commit('Release compound clip', () => {
    const srcIdx = state.project.tracks.indexOf(found.track);
    found.track.clips = found.track.clips.filter((c) => c.id !== clip.id);
    const addedTracks = [];
    for (const tr of inner.tracks || []) {
      if (!tr.clips || !tr.clips.length) continue;
      const copies = tr.clips.map((c) => {
        const copy = deepClone(c);
        copy.id = uid('clip');
        refreshCompoundIds(copy);
        copy.start = round(Math.max(0, refStart + (Number(c.start) || 0)), 4);
        copy.linkId = null; copy.groupId = null;
        newIds.push(copy.id);
        return copy;
      });
      // Main-track layers go back to the existing main track when they fit.
      if (tr.kind === 'main') {
        const mainTrack = state.project.tracks.find((t) => t.kind === 'main' && !t.locked);
        const fits = mainTrack && copies.every((c) => trackRangeFree(mainTrack, c.start, c.duration, null));
        if (fits) {
          mainTrack.clips.push(...copies);
          mainTrack.clips.sort((a, b) => a.start - b.start);
          continue;
        }
      }
      const meta = CUSTOM_TRACK_META[tr.kind === 'main' ? 'overlay' : tr.kind] || CUSTOM_TRACK_META.overlay;
      const nt = {
        id: uid('track'), name: uniqueTrackName(tr.kind === 'main' ? 'Video' : (tr.name || meta.base)), kind: meta.kind, icon: meta.icon || 'layers',
        hidden: false, locked: false, muted: !!tr.muted, clips: copies,
      };
      nt.clips.sort((a, b) => a.start - b.start);
      addedTracks.push(nt);
    }
    state.project.tracks.splice(Math.max(0, srcIdx), 0, ...addedTracks);
    pruneEmptyCustomTracks();
  });
  if (newIds.length) {
    state.selectedClipIds = newIds;
    state.selectedClipId = newIds[newIds.length - 1];
    state.activeRightTab = 'properties';
    emit('selection', { clipId: state.selectedClipId, clipIds: newIds.slice() });
  }
  toast('Compound clip released back into layers', 'success', 1800);
  return true;
}

/** Add a single-colour solid layer that behaves like infinite footage. */
export function addSolidClip(color = '#ff5b5b', opts = {}) {
  const hex = /^#[0-9a-f]{6}$/i.test(String(color || '')) ? String(color).toLowerCase() : '#ff5b5b';
  if (!state.project) return null;
  const dur = clamp(Number(opts.duration) || 5, 0.2, 3600);
  const preferred = opts.trackId ? state.project.tracks.find((t) => t.id === opts.trackId) : null;
  let track = preferred && !preferred.locked && (preferred.kind === 'overlay' || preferred.kind === 'main') ? preferred : state.project.tracks.find((t) => t.kind === 'overlay' && !t.locked);
  if (!track) { track = makeCustomTrack({ kind: 'overlay' }); state.project.tracks.push(track); }
  const start = round(opts.start ?? findFreeStart(track, state.playhead, dur), 3);
  const clip = makeClip('solid', {
    name: opts.name || `Solid · ${hex.toUpperCase()}`, start, duration: round(dur, 3),
    props: { solidColor: hex, volume: 100 },
  });
  commit('Add solid layer', () => { track.clips.push(clip); track.clips.sort((a, b) => a.start - b.start); });
  state.selectedClipIds = [clip.id];
  state.selectedClipId = clip.id;
  state.activeRightTab = 'properties';
  emit('selection', { clipId: clip.id, clipIds: [clip.id] });
  setPlayhead(start);
  toast(`Solid layer added (${hex.toUpperCase()}) — drag its right edge to extend it`, 'success', 2200);
  return clip;
}

/* ---------------- Time remap ---------------- */

function remapEndpoint(clip, local) {
  const spd = clip.speed || 1;
  if (clip.reverse) return round(clip.inPoint + (clip.duration - local) * spd, 4);
  return round(clip.inPoint + local * spd, 4);
}

export function timeRemapActive(clip) {
  return !!(clip && clip.timeRemap && clip.timeRemap.enabled && Array.isArray(clip.timeRemap.keys) && clip.timeRemap.keys.length >= 2);
}

export function setTimeRemapEnabled(clipId, enabled) {
  const clip = getClip(clipId);
  if (!clip) return false;
  if (clip.kind !== 'video') { toast('Time Remap works on video clips.', 'info'); return false; }
  const next = !!enabled;
  commit(next ? 'Enable time remap' : 'Disable time remap', () => {
    clip.timeRemap = clip.timeRemap || { enabled: false, keys: [] };
    if (next) {
      if (clip.timeRemap.keys.length < 2) {
        clip.timeRemap.keys = [
          { id: uid('trk'), t: 0, value: remapEndpoint(clip, 0) },
          { id: uid('trk'), t: round(clip.duration, 4), value: remapEndpoint(clip, clip.duration) },
        ];
      }
      clip.timeRemap.enabled = true;
    } else {
      clip.timeRemap.enabled = false;
    }
  });
  toast(next ? 'Time remap on — add speed-ramp keys and edit their source times in Properties' : 'Time remap off', 'info', 2000);
  return true;
}

export function addTimeRemapKey(clipId) {
  const clip = getClip(clipId);
  if (!clip || clip.kind !== 'video') return null;
  const local = round(clamp(state.playhead - clip.start, 0, clip.duration), 4);
  const keys = (clip.timeRemap && clip.timeRemap.keys) || [];
  const near = keys.find((k) => Math.abs(k.t - local) <= 0.04);
  let created = near || null;
  commit('Add time remap key', () => {
    clip.timeRemap = clip.timeRemap || { enabled: true, keys: [] };
    clip.timeRemap.enabled = true;
    if (near) {
      near.value = round(timeRemapActive({ timeRemap: { enabled: true, keys } }) ? evalTimeRemapAt(clip.timeRemap, local) : remapEndpoint(clip, local), 4);
      created = near;
    } else {
      const value = timeRemapActive(clip) ? evalTimeRemapAt(clip.timeRemap, local) : remapEndpoint(clip, local);
      created = { id: uid('trk'), t: local, value: round(value, 4) };
      clip.timeRemap.keys.push(created);
      clip.timeRemap.keys.sort((a, b) => a.t - b.t);
    }
  });
  return created;
}

export function updateTimeRemapKey(clipId, keyId, patch = {}) {
  const clip = getClip(clipId);
  const key = clip && clip.timeRemap && clip.timeRemap.keys.find((k) => k.id === keyId);
  if (!key) return;
  commit('Edit time remap key', () => {
    if (patch.value !== undefined) {
      const maxS = Math.max(clip.inPoint + clip.duration * (clip.speed || 1) + 30, 600);
      key.value = round(clamp(Number(patch.value) || 0, 0, maxS), 4);
    }
    if (patch.t !== undefined) {
      key.t = round(clamp(Number(patch.t) || 0, 0, clip.duration), 4);
      clip.timeRemap.keys.sort((a, b) => a.t - b.t);
    }
  }, { coalesce: `trk:${clipId}:${keyId}:${patch.value !== undefined ? 'v' : 't'}` });
}

export function deleteTimeRemapKey(clipId, keyId) {
  const clip = getClip(clipId);
  if (!clip || !clip.timeRemap) return;
  commit('Delete time remap key', () => {
    clip.timeRemap.keys = clip.timeRemap.keys.filter((k) => k.id !== keyId);
    if (clip.timeRemap.keys.length < 2) clip.timeRemap.enabled = false;
  });
}

export function resetTimeRemap(clipId) {
  const clip = getClip(clipId);
  if (!clip) return;
  commit('Reset time remap', () => {
    clip.timeRemap = { enabled: true, keys: [
      { id: uid('trk'), t: 0, value: remapEndpoint(clip, 0) },
      { id: uid('trk'), t: round(clip.duration, 4), value: remapEndpoint(clip, clip.duration) },
    ] };
  });
}

/* ---------------- Quick clip switches: reverse, invert, mirror, voice AI ---------------- */

export function toggleClipFlag(clipId, key, label = '') {
  const clip = getClip(clipId);
  if (!clip) return false;
  const path = key === 'reverse' ? null : `props.${key}`;
  const cur = path ? !!(clip.props && clip.props[path.split('.')[1]]) : !!clip.reverse;
  commit(`${cur ? 'Disable' : 'Enable'} ${label || key}`, () => {
    if (path) clip.props[path.split('.')[1]] = !cur;
    else clip.reverse = !cur;
  });
  return !cur;
}

export function setVoiceAi(clipId, mode) {
  const clip = getClip(clipId);
  if (!clip || clip.kind !== 'audio') return false;
  const next = ['isolate', 'remove'].includes(mode) ? mode : '';
  commit(next === 'isolate' ? 'AI isolate voice' : next === 'remove' ? 'AI remove voice' : 'Turn off voice AI', () => { clip.voiceAi = next; });
  toast(next === 'isolate' ? 'Voice isolation on — centre voice boosted, stereo sides reduced' : next === 'remove' ? 'Voice removal on — centre channel cancelled' : 'Voice AI off', 'info', 2400);
  return true;
}

/* ---------------- AI face track metadata ---------------- */

export function setFaceTrackData(clipId, data) {
  const clip = getClip(clipId);
  if (!clip) return;
  clip.faceTrack = data ? deepClone(data) : null;
}

export function toggleTrackFlag(trackId, flag) {
  const track = state.project.tracks.find((t) => t.id === trackId);
  if (!track) return;
  commit('Toggle track', () => { track[flag] = !track[flag]; });
}

/* ---------------- Custom tracks & vertical clip drags ---------------- */

const CUSTOM_TRACK_META = {
  audio: { kind: 'audio', icon: 'audio', base: 'Audio' },
  text: { kind: 'text', icon: 'text', base: 'Text' },
  adjustment: { kind: 'adjustment', icon: 'adjustment', base: 'Adjustment' },
  overlay: { kind: 'overlay', icon: 'layers', base: 'Overlay' },
};

export function clipTrackFamily(clip) {
  if (!clip) return 'overlay';
  if (clip.kind === 'audio') return 'audio';
  if (clip.kind === 'adjustment') return 'adjustment';
  if (clip.kind === 'text') return 'text';
  return 'overlay';
}

/** True when a clip can live on an unlocked existing track (same layer family). */
export function trackAcceptsClip(track, clip) {
  if (!track || !clip || track.locked) return false;
  if (track.kind === 'camera') return clip.kind === 'camera';
  if (clip.kind === 'camera') return track.kind === 'camera';
  if (clip.kind === 'audio') return track.kind === 'audio';
  if (clip.kind === 'adjustment') return track.kind === 'adjustment';
  if (clip.kind === 'text') return track.kind === 'text' || track.kind === 'overlay';
  return track.kind === 'main' || track.kind === 'overlay';
}

export function trackRangeFree(track, start, duration, excludeClipId = null) {
  return !overlapsAt(track, start, start + duration, excludeClipId);
}

function uniqueTrackName(base) {
  const names = new Set(state.project.tracks.map((t) => t.name));
  let n = 2;
  while (names.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

function makeCustomTrack(clip) {
  const meta = CUSTOM_TRACK_META[clipTrackFamily(clip)] || CUSTOM_TRACK_META.overlay;
  return {
    id: uid('track'),
    name: uniqueTrackName(meta.base),
    kind: meta.kind,
    icon: meta.icon,
    hidden: false,
    locked: false,
    muted: false,
    clips: [],
  };
}

/**
 * Move a clip to another compatible track, or into a new track inserted at
 * `insertAt`. `insertAt` uses the current track order (0 = above all tracks,
 * tracks.length = below all tracks). Empty custom tracks are removed.
 */
export function moveClipToTrack(clipId, opts = {}) {
  const found = getClipTrack(clipId);
  if (!found) return { ok: false, error: 'missing' };
  const { track: srcTrack, clip, index } = found;
  if (srcTrack.locked) return { ok: false, error: 'locked' };
  const rawStart = Number(opts.start);
  const start = round(Math.max(0, Number.isFinite(rawStart) ? rawStart : clip.start), 4);

  if (opts.targetTrackId) {
    const target = state.project.tracks.find((t) => t.id === opts.targetTrackId);
    if (!target) return { ok: false, error: 'missing-track' };
    if (target.id === srcTrack.id) { clip.start = start; return { ok: true, trackId: target.id, created: false }; }
    if (target.locked) return { ok: false, error: 'locked' };
    if (!trackAcceptsClip(target, clip)) return { ok: false, error: 'incompatible' };
    // The main track never refuses a clip for its position: it is inserted at
    // the drop time and the track packs gaplessly.
    if (target.kind !== 'main' && !trackRangeFree(target, start, clip.duration, clip.id)) return { ok: false, error: 'collision' };
    const wasCustom = !isStandardTrackId(srcTrack.id);
    srcTrack.clips.splice(index, 1);
    if (wasCustom && srcTrack.clips.length === 0) state.project.tracks = state.project.tracks.filter((t) => t !== srcTrack);
    clip.start = start;
    target.clips.push(clip);
    target.clips.sort((a, b) => a.start - b.start);
    return { ok: true, trackId: target.id, created: false };
  }

  let insertAt = Number.isInteger(opts.insertAt) ? opts.insertAt : state.project.tracks.indexOf(srcTrack) + 1;
  const srcIndex = state.project.tracks.indexOf(srcTrack);
  const removeSource = !isStandardTrackId(srcTrack.id) && srcTrack.clips.length === 1;
  srcTrack.clips.splice(index, 1);
  if (removeSource) {
    state.project.tracks.splice(srcIndex, 1);
    if (srcIndex < insertAt) insertAt -= 1;
  }
  const track = makeCustomTrack(clip);
  clip.start = start;
  track.clips.push(clip);
  insertAt = clamp(insertAt, 0, state.project.tracks.length);
  state.project.tracks.splice(insertAt, 0, track);
  return { ok: true, trackId: track.id, created: true };
}

export function nudgeClipDuration(clipId, newDuration) {
  const clip = getClip(clipId);
  if (!clip) return;
  commit('Trim clip', () => { clip.duration = round(clamp(newDuration, 0.2, 3600), 3); }, { coalesce: `dur:${clipId}` });
}

export function trimTrackClips(track) {
  track.clips.sort((a, b) => a.start - b.start);
}

/* ---------------- Keyframes ---------------- */

export function isPathKeyed(clip, path) {
  return !!(clip && clip.keyframes && Array.isArray(clip.keyframes[path]) && clip.keyframes[path].length);
}

export function syncSelectedKfs() {
  state.selectedKfs = (state.selectedKfs || []).filter((sel) => {
    const clip = getClip(sel.clipId);
    return clip && Array.isArray(clip.keyframes[sel.path]) && clip.keyframes[sel.path].some((k) => k.id === sel.kfId);
  });
  if (!state.selectedKfs.length) state.graphOpen = false;
}

export function selectedKfObjects() {
  const out = [];
  for (const sel of state.selectedKfs || []) {
    const clip = getClip(sel.clipId);
    if (!clip) continue;
    const kf = (clip.keyframes[sel.path] || []).find((k) => k.id === sel.kfId);
    if (kf) out.push({ ...sel, clip, kf });
  }
  return out;
}

export function toggleKeyframe(clipId, path) {
  const clip = getClip(clipId);
  if (!clip) return null;
  const t = round(clipLocalTime(clip), 3);
  const arr = clip.keyframes[path] || [];
  const existing = arr.find((k) => Math.abs(k.t - t) <= 0.035);
  if (existing) {
    commit('Remove keyframe', () => {
      clip.keyframes[path] = arr.filter((k) => k !== existing);
      if (!clip.keyframes[path].length) delete clip.keyframes[path];
      state.selectedKfs = state.selectedKfs.filter((s) => s.kfId !== existing.id);
      if (!state.selectedKfs.length) state.graphOpen = false;
    });
    return null;
  }
  const value = round(isPathKeyed(clip, path) ? evalPath(clip, path, t, 0) : (Number(getBasePath(clip, path)) || 0), 3);
  let created = null;
  commit('Add keyframe', () => {
    if (!clip.keyframes[path]) clip.keyframes[path] = [];
    created = { id: uid('kf'), t, value, points: EASE_IN_OUT.points.slice(), easeName: 'Ease In Out' };
    clip.keyframes[path].push(created);
    clip.keyframes[path].sort((a, b) => a.t - b.t);
    state.selectedKfs = [{ clipId, path, kfId: created.id }];
  });
  return created;
}

/** Set a property, effect param or color value. If the path is keyed, edits the keyframe at the playhead. */
export function setPathValue(clipId, path, value, opts = {}) {
  const clip = getClip(clipId);
  if (!clip) return;
  const num = Number(value);
  if (!Number.isFinite(num)) return;
  if (isPathKeyed(clip, path)) {
    const t = round(clipLocalTime(clip), 3);
    commit('Keyframe value', () => {
      const arr = clip.keyframes[path] || [];
      let k = arr.find((x) => Math.abs(x.t - t) <= 0.035);
      if (k) {
        k.value = round(num, 3);
      } else {
        k = { id: uid('kf'), t, value: round(num, 3), points: EASE_IN_OUT.points.slice(), easeName: 'Ease In Out' };
        arr.push(k);
        arr.sort((a, b) => a.t - b.t);
        clip.keyframes[path] = arr;
        if (opts.selectNew) { state.selectedKfs = [{ clipId, path, kfId: k.id }]; }
      }
    }, { coalesce: `val:${clipId}:${path}` });
  } else {
    commit('Set value', () => { setBasePath(clip, path, num); }, { coalesce: `val:${clipId}:${path}` });
  }
}

/** Reset one numeric path to a value and delete all of its keyframes. */
export function resetClipPath(clipId, path, value = 0) {
  const clip = getClip(clipId);
  if (!clip) return;
  commit(`Reset ${path}`, () => {
    if (clip.keyframes && clip.keyframes[path]) delete clip.keyframes[path];
    state.selectedKfs = (state.selectedKfs || []).filter((s) => !(s.clipId === clipId && s.path === path));
    if (!state.selectedKfs.length) state.graphOpen = false;
    const n = Number(value);
    setBasePath(clip, path, Number.isFinite(n) ? n : 0);
  });
}

/** Set any static clip field (text, font, toggles, colors) on a dotted path. */
export function setClipField(clipId, path, value, opts = {}) {
  const clip = getClip(clipId);
  if (!clip) return;
  commit('Edit clip', () => { setBasePath(clip, path, value); }, { coalesce: opts.coalesce ?? `field:${clipId}:${path}` });
}

export function setKeyframeValue(clipId, path, kfId, value) {
  const clip = getClip(clipId);
  const num = Number(value);
  if (!clip || !Number.isFinite(num)) return;
  const kf = (clip.keyframes[path] || []).find((k) => k.id === kfId);
  if (!kf) return;
  commit('Edit keyframe value', () => { kf.value = round(num, 3); }, { coalesce: `kfv:${kfId}` });
}

export function keyframeLocalBounds(clip) {
  const min = -Math.max(0, clip.start || 0);
  const max = Math.max(min, timelineSpan() - 0.25 - (clip.start || 0));
  return { min, max };
}

/**
 * Arrange every keyframe on a clip to the clip length. The earliest keyframe
 * moves to the clip start, the latest to the clip end and all keys in between
 * are scaled with the same factor, so the relative gaps between keyframes stay
 * the same and the animation keeps its timing shape.
 */
export function fitKeyframesToClipLength(clipId = state.selectedClipId) {
  const clip = getClip(clipId);
  if (!clip) return false;
  const paths = Object.keys(clip.keyframes || {}).filter((p) => Array.isArray(clip.keyframes[p]) && clip.keyframes[p].length);
  let minT = Infinity, maxT = -Infinity, count = 0;
  for (const p of paths) {
    for (const k of clip.keyframes[p]) {
      const t = Number(k.t);
      if (!Number.isFinite(t)) continue;
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
      count += 1;
    }
  }
  if (!count) {
    toast('This clip has no keyframes to adjust.', 'info');
    return false;
  }
  const dur = Math.max(0.01, Number(clip.duration) || 0);
  const span = maxT - minT;
  commit('Adjust keyframes to clip length', () => {
    for (const p of paths) {
      const arr = clip.keyframes[p];
      for (const k of arr) {
        const t = Number(k.t);
        if (!Number.isFinite(t)) continue;
        k.t = span > 1e-6 ? round(clamp((t - minT) / span, 0, 1) * dur, 4) : round(clamp(t - minT, 0, dur), 4);
      }
      arr.sort((a, b) => a.t - b.t);
    }
  });
  toast(`Keyframes adjusted to the clip length (${dur.toFixed(2)}s)`, 'success', 2200);
  return true;
}

export function setKeyframeTime(clipId, path, kfId, time) {
  const clip = getClip(clipId);
  if (!clip) return;
  const kf = (clip.keyframes[path] || []).find((k) => k.id === kfId);
  if (!kf) return;
  const bounds = keyframeLocalBounds(clip);
  commit('Move keyframe', () => {
    kf.t = round(clamp(Number(time) || 0, bounds.min, bounds.max), 3);
    clip.keyframes[path].sort((a, b) => a.t - b.t);
  }, { coalesce: `kft:${kfId}` });
}

/** Plain click selects one keyframe. Shift/Ctrl/Cmd click toggles one keyframe. */
export function selectKeyframe(clipId, path, kfId, additive = false) {
  if (additive) {
    const i = state.selectedKfs.findIndex((s) => s.clipId === clipId && s.path === path && s.kfId === kfId);
    if (i >= 0) state.selectedKfs.splice(i, 1);
    else state.selectedKfs.push({ clipId, path, kfId });
  } else {
    state.selectedKfs = [{ clipId, path, kfId }];
  }
  emit('kf-selection', { selected: state.selectedKfs.slice() });
  emit('ui', { graph: true });
}

/** Replace (or extend, for Shift + box selection) the keyframe selection. */
export function setKeyframeSelection(entries, additive = false) {
  const seenClean = new Set();
  const clean = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && e.clipId && e.path && e.kfId)
    .map((e) => ({ clipId: e.clipId, path: e.path, kfId: e.kfId }))
    .filter((e) => {
      const key = `${e.clipId}::${e.path}::${e.kfId}`;
      if (seenClean.has(key)) return false;
      seenClean.add(key);
      return true;
    });
  if (additive) {
    const seen = new Set(state.selectedKfs.map((s) => `${s.clipId}::${s.path}::${s.kfId}`));
    for (const e of clean) {
      const key = `${e.clipId}::${e.path}::${e.kfId}`;
      if (!seen.has(key)) { seen.add(key); state.selectedKfs.push(e); }
    }
  } else {
    state.selectedKfs = clean;
  }
  emit('kf-selection', { selected: state.selectedKfs.slice() });
  emit('ui', { graph: true });
}

export function clearKeyframeSelection() {
  state.selectedKfs = [];
  state.graphOpen = false;
  emit('kf-selection', { selected: [] });
  emit('ui', { graph: true });
}

export function addKeyframeOnLane(clipId, path, time) {
  const clip = getClip(clipId);
  if (!clip) return null;
  const bounds = keyframeLocalBounds(clip);
  const t = round(clamp(time, bounds.min, bounds.max), 3);
  const raw = isPathKeyed(clip, path) ? evalPath(clip, path, t, 0) : Number(getBasePath(clip, path));
  const value = round(Number.isFinite(raw) ? raw : 0, 3);
  let created = null;
  commit('Add keyframe', () => {
    if (!clip.keyframes[path]) clip.keyframes[path] = [];
    const arr = clip.keyframes[path];
    const near = arr.find((k) => Math.abs(k.t - t) <= 0.03);
    if (near) { near.t = t; near.value = value; created = near; }
    else {
      created = { id: uid('kf'), t, value, points: EASE_IN_OUT.points.slice(), easeName: 'Ease In Out' };
      arr.push(created);
      arr.sort((a, b) => a.t - b.t);
    }
    state.selectedKfs = [{ clipId, path, kfId: created.id }];
  });
  return created;
}

export function deleteKeyframe(clipId, path, kfId) {
  const clip = getClip(clipId);
  if (!clip) return;
  commit('Delete keyframe', () => {
    clip.keyframes[path] = (clip.keyframes[path] || []).filter((k) => k.id !== kfId);
    if (!clip.keyframes[path].length) delete clip.keyframes[path];
    state.selectedKfs = state.selectedKfs.filter((s) => s.kfId !== kfId);
    if (!state.selectedKfs.length) state.graphOpen = false;
  });
}

export function deleteSelectedKeyframes() {
  const objs = selectedKfObjects();
  if (!objs.length) { toast('Select one or more keyframes first.', 'info'); return false; }
  commit('Delete keyframes', () => {
    const byClip = new Map();
    for (const o of objs) {
      if (!byClip.has(o.clipId)) byClip.set(o.clipId, o.clip);
      const clip = o.clip;
      clip.keyframes[o.path] = (clip.keyframes[o.path] || []).filter((k) => k.id !== o.kfId);
      if (!clip.keyframes[o.path].length) delete clip.keyframes[o.path];
    }
    state.selectedKfs = [];
    state.graphOpen = false;
  });
  return true;
}

export function updateSelectedEase(points, easeName, opts = {}) {
  const objs = selectedKfObjects();
  if (!objs.length) { toast('Select a keyframe to edit its ease curve.', 'info'); return false; }
  const clean = points.map((v, i) => round(clamp(Number(v) || 0, i === 0 || i === 2 ? 0 : -3, i === 0 || i === 2 ? 1 : 3), 3));
  commit('Change easing', () => {
    for (const o of objs) {
      o.kf.points = clean.slice();
      o.kf.easeName = easeName || 'Custom';
    }
  }, { coalesce: opts.coalesce ?? `ease:${objs.map((o) => o.kfId).join(',')}`, reason: opts.silent ? 'ease' : 'edit', detail: opts.silent ? { easeDrag: true } : {} });
  return true;
}

export function setGraphOpen(open) {
  state.graphOpen = !!open && selectedKfObjects().length > 0;
  emit('ui', { graph: true });
}

/* ---------------- Effects ---------------- */

export function openEffectTab(clipId, fxId) {
  const clip = getClip(clipId);
  if (!clip || !clip.effects.some((f) => f.id === fxId)) return;
  const key = `${clipId}:${fxId}`;
  if (!state.openEffectTabs.some((t) => t.key === key)) {
    state.openEffectTabs.push({ key, clipId, fxId, effectId: clip.effects.find((f) => f.id === fxId).effectId });
  }
  if (state.selectedClipId !== clipId) {
    state.selectedClipId = clipId;
    state.selectedKfs = [];
    emit('selection', { clipId });
  }
  state.activeRightTab = key;
  afterMutate('tab');
  emit('ui', { rightTab: true });
}

export function closeRightTab(key) {
  state.openEffectTabs = state.openEffectTabs.filter((t) => t.key !== key);
  if (state.activeRightTab === key) state.activeRightTab = 'properties';
  emit('ui', { rightTab: true });
  emit('change', { reason: 'tab' });
}

export function setRightTab(key) {
  state.activeRightTab = key;
  emit('change', { reason: 'tab' });
  emit('ui', { rightTab: true });
}

export function addEffectToClip(clipId, effectId) {
  const clip = getClip(clipId);
  const def = effectById(effectId);
  if (!def) return null;
  if (!clip) { toast('Select a clip on the timeline first.', 'info'); return null; }
  if (clip.kind === 'audio') { toast('Audio clips use Volume and Fade animations, not visual effects.', 'info'); return null; }
  const fx = { id: uid('fx'), effectId, enabled: true, params: defaultParams(def) };
  commit(`Add ${def.name}`, () => { clip.effects.push(fx); });
  openEffectTab(clipId, fx.id);
  return fx;
}

export function removeEffect(clipId, fxId) {
  const clip = getClip(clipId);
  if (!clip) return;
  commit('Remove effect', () => {
    clip.effects = clip.effects.filter((f) => f.id !== fxId);
    for (const path of Object.keys(clip.keyframes)) {
      if (path.startsWith(`fx.${fxId}.`)) delete clip.keyframes[path];
    }
    state.openEffectTabs = state.openEffectTabs.filter((t) => !(t.clipId === clipId && t.fxId === fxId));
    const key = `${clipId}:${fxId}`;
    if (state.activeRightTab === key) state.activeRightTab = 'properties';
  });
  emit('ui', { rightTab: true });
}

/** Remove every effect from a clip and delete all effect keyframes in one undo step. */
export function removeAllEffects(clipId) {
  const clip = getClip(clipId);
  if (!clip) return 0;
  const list = clip.effects || [];
  if (!list.length) return 0;
  const count = list.length;
  commit(count === 1 ? 'Remove effect' : `Remove all ${count} effects`, () => {
    clip.effects = [];
    for (const path of Object.keys(clip.keyframes || {})) {
      if (path.startsWith('fx.')) delete clip.keyframes[path];
    }
    state.selectedKfs = (state.selectedKfs || []).filter((s) => !(s.clipId === clipId && s.path.startsWith('fx.')));
    if (!state.selectedKfs.length) state.graphOpen = false;
    state.openEffectTabs = state.openEffectTabs.filter((t) => t.clipId !== clipId);
    const active = state.openEffectTabs.find((t) => t.key === state.activeRightTab);
    if (!active && state.activeRightTab !== 'properties' && state.activeRightTab !== 'color') state.activeRightTab = 'properties';
  });
  emit('ui', { rightTab: true });
  return count;
}

export function toggleEffect(clipId, fxId) {
  const clip = getClip(clipId);
  const fx = clip && clip.effects.find((f) => f.id === fxId);
  if (!fx) return;
  commit('Toggle effect', () => { fx.enabled = !fx.enabled; });
}

export function moveEffect(clipId, fxId, dir) {
  const clip = getClip(clipId);
  if (!clip) return;
  const i = clip.effects.findIndex((f) => f.id === fxId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= clip.effects.length) return;
  commit('Reorder effects', () => {
    const [fx] = clip.effects.splice(i, 1);
    clip.effects.splice(j, 0, fx);
  });
}

export function resetEffectParams(clipId, fxId) {
  const clip = getClip(clipId);
  const fx = clip && clip.effects.find((f) => f.id === fxId);
  const def = fx && effectById(fx.effectId);
  if (!fx || !def) return;
  commit('Reset effect', () => {
    fx.params = defaultParams(def);
    for (const path of Object.keys(clip.keyframes)) if (path.startsWith(`fx.${fx.id}.`)) delete clip.keyframes[path];
  });
  toast(`${def.name} reset to defaults`);
}

/* ---------------- Animations & transitions ---------------- */

function ensureSelectedClip(kindList = null) {
  let clip = getSelectedClip();
  if (clip && (!kindList || kindList.includes(clip.kind))) return clip;
  const t = state.playhead;
  const candidates = allClips().filter((c) => t >= c.start - 0.01 && t < c.start + c.duration && c.kind !== 'adjustment' && (!kindList || kindList.includes(c.kind)));
  if (candidates.length) {
    const pick = candidates.sort((a, b) => b.start - a.start)[0];
    selectClip(pick.id);
    return pick;
  }
  return null;
}

/** Apply an animation to a known clip id without changing clip selection. */
export function addAnimationToClip(clipId, animId) {
  const def = animationById(animId);
  const clip = getClip(clipId);
  if (!def || !clip) return false;
  if (def.cat === 'text' && clip.kind !== 'text') { toast('Text animations apply to text clips only.', 'info'); return false; }
  commit(`Add ${def.name}`, () => { addAnimRaw(clip, animId); });
  toast(`${def.name} added to “${clip.name}”`, 'success');
  return true;
}

export function addAnimationToSelected(animId) {
  const def = animationById(animId);
  if (!def) return false;
  const clip = ensureSelectedClip(def.cat === 'text' ? ['text'] : null);
  if (!clip) { toast(def.cat === 'text' ? 'Select a text clip to apply a text animation.' : 'Select a clip first to apply an animation.', 'info'); return false; }
  if (def.cat === 'text' && clip.kind !== 'text') { toast('Text animations apply to text clips only.', 'info'); return false; }
  return addAnimationToClip(clip.id, animId);
}

export function removeAnimationFromClip(clipId, entryId) {
  const clip = getClip(clipId);
  if (!clip) return;
  commit('Remove animation', () => {
    clip.animations = (clip.animations || []).filter((a) => a.id !== entryId);
    for (const path of Object.keys(clip.keyframes)) {
      clip.keyframes[path] = clip.keyframes[path].filter((k) => k.animId !== entryId);
      if (!clip.keyframes[path].length) delete clip.keyframes[path];
    }
  });
}

export function setClipTransition(clipId, transitionId) {
  const clip = getClip(clipId);
  if (!clip) return false;
  if (!transitionId) {
    commit('Remove transition', () => { clip.transitionOut = null; });
    return true;
  }
  const def = transitionById(transitionId);
  if (!def) return false;
  commit(`Add ${def.name} transition`, () => {
    clip.transitionOut = { id: def.id, duration: 0.6, params: defaultTransitionParams(def) };
  });
  toast(`${def.name} transition added to the end of “${clip.name}”`, 'success');
  return true;
}

export function setTransitionDuration(clipId, duration) {
  const clip = getClip(clipId);
  if (!clip || !clip.transitionOut) return;
  commit('Transition duration', () => { clip.transitionOut.duration = round(clamp(Number(duration) || 0.5, 0.1, 3), 2); }, { coalesce: `transdur:${clipId}` });
}

export function setTransitionParam(clipId, key, value) {
  const clip = getClip(clipId);
  if (!clip || !clip.transitionOut) return;
  commit('Transition setting', () => { clip.transitionOut.params = { ...(clip.transitionOut.params || {}), [key]: Number(value) }; }, { coalesce: `transparam:${clipId}:${key}` });
}

/* ---------------- Replace media ---------------- */

export function replaceClipMedia(clipId, assetId) {
  const found = getClipTrack(clipId);
  const asset = getAsset(assetId);
  if (!found || !asset) { toast('Media not found.', 'error'); return false; }
  const clip = found.clip;
  if (clip.kind === 'text' || clip.kind === 'adjustment') { toast('Text and adjustment clips cannot be replaced with media.', 'info'); return false; }
  const isAudioClip = found.track.kind === 'audio' || clip.kind === 'audio';
  if (isAudioClip && asset.kind !== 'audio') { toast('Choose an audio file to replace an audio clip.', 'info'); return false; }
  if (!isAudioClip && asset.kind === 'audio') { toast('Choose a video or image to replace a visual clip.', 'info'); return false; }
  commit('Replace clip media', () => {
    clip.assetId = asset.id;
    clip.name = asset.name.replace(/\.[a-z0-9]+$/i, '');
    clip.freeze = false;
    clip.inPoint = 0;
    if (asset.kind === 'video' || asset.kind === 'audio') {
      clip.kind = asset.kind;
      clip.speed = 1;
      const maxDur = Math.max(0.5, asset.duration || clip.duration);
      if (clip.duration > maxDur) clip.duration = round(maxDur, 3);
    } else {
      clip.kind = 'image';
    }
  });
  toast(`Replaced with “${asset.name}”`, 'success');
  return true;
}

/* ---------------- Beat marks & scene cuts ---------------- */

export async function autoBeatMarks() {
  let clip = getSelectedClip();
  if (!clip || clip.kind !== 'audio') {
    const audios = state.project.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips);
    clip = audios.find((c) => state.playhead >= c.start && state.playhead < c.start + c.duration) || audios[0] || null;
  }
  if (!clip) { toast('Add an audio clip to the timeline first, then detect beats.', 'info'); return false; }
  const asset = getAsset(clip.assetId);
  if (!asset) { toast('The audio clip has no media asset.', 'error'); return false; }
  if (asset.kind === 'image' || (asset.kind === 'video' && !asset.hasAudio)) { toast('This clip has no audio to analyze.', 'info'); return false; }
  toast('Detecting beats…', 'info', 1600);
  try {
    const res = await api('/api/analyze/beats', { method: 'POST', body: { assetId: asset.id, sensitivity: 1.0 } });
    const beats = Array.isArray(res.beats) ? res.beats : [];
    const speed = clip.speed || 1;
    const times = [];
    for (const b of beats) {
      const srcLocal = (b - clip.inPoint) / speed;
      if (srcLocal >= 0 && srcLocal <= clip.duration) times.push(round(clip.start + srcLocal, 3));
    }
    if (!times.length) { toast('No beats found in this clip. Try a rhythmic track.', 'info'); return false; }
    commit('Auto beat marks', () => {
      state.project.markers = (state.project.markers || []).filter((m) => m.type !== 'beat');
      times.forEach((t, i) => state.project.markers.push({ id: uid('beat'), time: t, type: 'beat', source: 'auto', label: `Beat ${i + 1}` }));
      state.project.markers.sort((a, b) => a.time - b.time);
    });
    state.activeBeats = { bpm: res.bpm || 0, clipId: clip.id, count: times.length };
    emit('ui', { beats: true });
    toast(`${times.length} beat marks added${res.bpm ? ` · ${Math.round(res.bpm)} BPM` : ''}`, 'success');
    return true;
  } catch (err) {
    toast(`Beat detection failed: ${err.message}`, 'error');
    return false;
  }
}

/**
 * Luma Suite scene cutter: compares sampled frames region/colour-wise and
 * scores cuts with the Luma heuristics, then optionally refines each cut to
 * the exact source frame, splits the clip and/or adds scene markers.
 * opts: { threshold (%), minGap (s), sample (s), refine, split, markers }
 */
export async function autoCutOnSceneChanges(opts = {}) {
  const { threshold = 18, minGap = 0.4, sample = 0.25, refine = true, split = true, markers = true } = opts || {};
  let clip = ensureSelectedClip(['video']);
  if (!clip || clip.kind !== 'video') { toast('Select a video clip to auto-cut on scene changes.', 'info'); return false; }
  const asset = getAsset(clip.assetId);
  if (!asset) { toast('This clip has no media asset.', 'error'); return false; }
  toast('Scanning for scene changes…', 'info', 1800);
  try {
    const res = await api('/api/analyze/scenes', {
      method: 'POST',
      body: { assetId: asset.id, threshold: Number(threshold) || 18, minGap: Number(minGap) || 0.4, sample: Number(sample) || 0.25, refine: refine !== false },
    });
    const cuts = Array.isArray(res.cuts) ? res.cuts : [];
    const speed = clip.speed || 1;
    const locals = [];
    for (const c of cuts) {
      const local = (c - clip.inPoint) / speed;
      if (local > 0.08 && local < clip.duration - 0.08) locals.push(round(local, 3));
    }
    if (!locals.length) { toast('No scene changes found in this clip. Lower the threshold and try again.', 'info', 2600); return false; }
    const clipId = clip.id;
    const clipStart = clip.start;
    const times = locals.slice().sort((a, b) => a - b).map((local) => round(clipStart + local, 3));
    if (!split && !markers) {
      toast(`${times.length} scene change${times.length > 1 ? 's' : ''} found — enable Split or Markers to apply them.`, 'info', 3200);
      return true;
    }
    commit(split ? 'Auto cut on scene change' : 'Add scene markers', () => {
      if (split) {
        // Split from the last cut backwards so earlier cuts stay inside the original clip.
        for (const local of locals.slice().sort((a, b) => b - a)) splitClipRaw(clipId, clipStart + local);
      }
      if (markers) {
        state.project.markers = Array.isArray(state.project.markers) ? state.project.markers : [];
        for (let i = 0; i < times.length; i++) {
          const t = times[i];
          const existing = state.project.markers.find((m) => m.type === 'marker' && Math.abs((Number(m.time) || 0) - t) < 0.05);
          if (existing) { existing.source = 'scene'; existing.label = `Scene ${i + 1}`; continue; }
          state.project.markers.push({ id: uid('mk'), time: t, type: 'marker', source: 'scene', label: `Scene ${i + 1}` });
        }
        state.project.markers.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));
      }
    });
    const parts = [];
    if (split) parts.push(`${times.length} cut${times.length > 1 ? 's' : ''} (${times.length + 1} clips)`);
    if (markers) parts.push(`${times.length} scene marker${times.length > 1 ? 's' : ''}`);
    toast(`Scene cutter: ${parts.join(' · ')}`, 'success', 3200);
    return true;
  } catch (err) {
    toast(`Scene detection failed: ${err.message}`, 'error');
    return false;
  }
}

export function clearBeatMarks() {
  if (!state.project.markers.some((m) => m.type === 'beat')) return;
  commit('Clear beat marks', () => { state.project.markers = state.project.markers.filter((m) => m.type !== 'beat'); });
  state.activeBeats = null;
  emit('ui', { beats: true });
}

/* ---------------- Manual markers & layer markers ---------------- */

export function addMarkerAtPlayhead(type = 'marker', label = null) {
  if (!state.project) return null;
  const isBeat = type === 'beat';
  const time = round(clamp(state.playhead, 0, Math.max(0, projectDuration())), 3);
  if ((state.project.markers || []).some((m) => Math.abs((Number(m.time) || 0) - time) < 0.015 && m.type === (isBeat ? 'beat' : 'marker'))) {
    toast(`A ${isBeat ? 'beat' : 'marker'} already sits at the playhead.`, 'info', 1600);
    return null;
  }
  const n = (state.project.markers || []).filter((m) => m.type === (isBeat ? 'beat' : 'marker')).length + 1;
  const marker = { id: uid(isBeat ? 'beat' : 'mk'), time, type: isBeat ? 'beat' : 'marker', source: 'manual', label: String(label || (isBeat ? `Beat ${n}` : `Marker ${n}`)).slice(0, 40) };
  commit(isBeat ? 'Add manual beat' : 'Add marker', () => {
    state.project.markers = (state.project.markers || []).concat(marker).sort((a, b) => a.time - b.time);
  });
  toast(isBeat ? `Manual beat added at ${time.toFixed(2)}s` : `Marker “${marker.label}” added at ${time.toFixed(2)}s`, 'success', 1600);
  return marker;
}

export function deleteMarker(markerId) {
  if (!state.project || !(state.project.markers || []).some((m) => m.id === markerId)) return false;
  commit('Delete marker', () => { state.project.markers = state.project.markers.filter((m) => m.id !== markerId); });
  return true;
}

export function deleteAllMarkersOnTrack() {
  if (!state.project || !(state.project.markers || []).length) { toast('The marker track is already empty.', 'info'); return false; }
  const n = state.project.markers.length;
  commit('Delete all markers', () => { state.project.markers = []; });
  state.activeBeats = null;
  emit('ui', { beats: true });
  toast(`${n} marker${n === 1 ? '' : 's'} deleted from the marker track`, 'info', 1700);
  return true;
}

/** Manual markers only: automatic beat detection never writes layer markers. */
export function addLayerMarker(clipId, type = 'marker', label = null) {
  const clip = getClip(clipId);
  if (!clip) return null;
  if (state.playhead < clip.start - 0.02 || state.playhead > clip.start + clip.duration + 0.02) {
    toast('Move the playhead over this layer to add a layer marker.', 'info'); return null;
  }
  const local = round(clamp(state.playhead - clip.start, 0, clip.duration), 3);
  const isBeat = type === 'beat';
  if ((clip.markers || []).some((m) => Math.abs(m.time - local) < 0.02 && (m.type === 'beat') === isBeat)) {
    toast(`A ${isBeat ? 'beat' : 'marker'} already sits at the playhead on this layer.`, 'info', 1600); return null;
  }
  const n = (clip.markers || []).filter((m) => (m.type === 'beat') === isBeat).length + 1;
  const marker = { id: uid('lmk'), time: local, type: isBeat ? 'beat' : 'marker', source: 'manual', label: String(label || (isBeat ? `Beat ${n}` : `Marker ${n}`)).slice(0, 40) };
  commit('Add layer marker', () => { clip.markers = (clip.markers || []).concat(marker).sort((a, b) => a.time - b.time); });
  toast(`Layer ${isBeat ? 'beat' : 'marker'} added on “${clip.name}”`, 'success', 1600);
  return marker;
}

export function deleteLayerMarker(clipId, markerId) {
  const clip = getClip(clipId);
  if (!clip) return false;
  commit('Delete layer marker', () => { clip.markers = (clip.markers || []).filter((m) => m.id !== markerId); });
  return true;
}

export function deleteAllLayerMarkers(clipId) {
  const clip = getClip(clipId);
  if (!clip || !(clip.markers || []).length) { toast('This layer has no markers.', 'info'); return false; }
  const n = clip.markers.length;
  commit('Delete all layer markers', () => { clip.markers = []; });
  toast(`${n} layer marker${n === 1 ? '' : 's'} deleted`, 'info', 1600);
  return true;
}

export function toggleClipWaveform(clipId) {
  const clip = getClip(clipId);
  if (!clip) return false;
  if (clip.kind !== 'audio') { toast('Waveform display works on audio layers.', 'info'); return false; }
  commit(clip.showWaveform ? 'Hide waveform' : 'Show waveform', () => { clip.showWaveform = !clip.showWaveform; });
  return true;
}

/* ---------------- Graph library ---------------- */

export function allGraphs() {
  return [
    ...BUILTIN_GRAPHS,
    ...state.graphs.map((g) => ({ id: g.id, name: g.name, points: (g.points || [0, 0, 1, 1]).map(Number), builtin: false, updatedAt: g.updatedAt })),
  ];
}

export async function saveGraphPreset(name, points) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Give the graph preset a name.');
  if (!Array.isArray(points) || points.length !== 4) throw new Error('A graph needs four Bezier values.');
  const res = await api('/api/graphs', { method: 'POST', body: { name: cleanName.slice(0, 48), points: points.map((v) => round(Number(v) || 0, 3)) } });
  state.graphs = res.graphs || [];
  emit('graphs', { graphs: state.graphs });
  return res.graph;
}

export async function deleteGraphPreset(id) {
  const res = await api(`/api/graphs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  state.graphs = res.graphs || [];
  emit('graphs', { graphs: state.graphs });
}

export async function exportGraphLibrary() {
  try {
    const res = await api('/api/graphs/export', { method: 'POST', body: { all: true } });
    toast(`Exported ${res.count} graph preset${res.count === 1 ? '' : 's'} to ${res.path}`, 'success', 4500);
    return res;
  } catch (err) {
    if (/canceled/i.test(err.message)) { toast('Graph export canceled.', 'info'); return null; }
    toast(`Graph export failed: ${err.message}`, 'error');
    return null;
  }
}

export async function importGraphLibrary() {
  try {
    const res = await api('/api/graphs/import', { method: 'POST', body: {} });
    state.graphs = res.graphs || [];
    emit('graphs', { graphs: state.graphs });
    toast(`Imported ${res.imported} graph preset${res.imported === 1 ? '' : 's'}`, 'success');
    return res;
  } catch (err) {
    if (/canceled/i.test(err.message)) { toast('Graph import canceled.', 'info'); return null; }
    toast(`Graph import failed: ${err.message}`, 'error');
    return null;
  }
}

/* ---------------- Effect, keyframe and video presets ---------------- */

export async function refreshPresets() {
  try {
    const res = await api('/api/presets');
    state.presets = res.presets || [];
    emit('presets', { presets: state.presets });
  } catch (err) {
    toast(`Could not load presets: ${err.message}`, 'error');
  }
}

export async function savePresetFields(fields) {
  const res = await api('/api/presets', { method: 'POST', body: fields });
  state.presets = res.presets || [];
  emit('presets', { presets: state.presets });
  return res.preset;
}

export async function deletePreset(id) {
  const res = await api(`/api/presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  state.presets = res.presets || [];
  emit('presets', { presets: state.presets });
}

export async function exportPresetsLibrary(ids = null) {
  try {
    const body = Array.isArray(ids) && ids.length ? { ids } : { all: true };
    const res = await api('/api/presets/export', { method: 'POST', body });
    toast(`Exported ${res.count} preset${res.count === 1 ? '' : 's'} to ${res.path}`, 'success', 4500);
    return res;
  } catch (err) {
    if (/canceled/i.test(err.message)) { toast('Preset export canceled.', 'info'); return null; }
    toast(`Preset export failed: ${err.message}`, 'error');
    return null;
  }
}

export async function importPresetsLibrary() {
  try {
    const res = await api('/api/presets/import', { method: 'POST', body: {} });
    state.presets = res.presets || [];
    emit('presets', { presets: state.presets });
    toast(`Imported ${res.imported} preset${res.imported === 1 ? '' : 's'}`, 'success');
    return res;
  } catch (err) {
    if (/canceled/i.test(err.message)) { toast('Preset import canceled.', 'info'); return null; }
    toast(`Preset import failed: ${err.message}`, 'error');
    return null;
  }
}

function presetAnchor(clip) {
  const local = state.playhead - clip.start;
  if (local > 0.01 && local < clip.duration - 0.01) return round(local, 3);
  return 0;
}

function copyKf(k, t) {
  return { id: uid('kf'), t: round(t, 4), value: Number(k.value) || 0, points: Array.isArray(k.points) && k.points.length === 4 ? k.points.map(Number) : EASE_IN_OUT.points.slice(), easeName: k.easeName || 'Ease In Out' };
}

/** Merge keyframes into a path by time, replacing keys within 35 ms. */
function mergeKfs(clip, path, keys) {
  const existing = (clip.keyframes[path] || []).slice();
  const kept = existing.filter((ex) => !keys.some((k) => Math.abs(ex.t - k.t) <= 0.035));
  clip.keyframes[path] = kept.concat(keys).sort((a, b) => a.t - b.t);
}

export function buildEffectPreset(clipId, fxId, includeKeyframes, name) {
  const clip = getClip(clipId);
  const fx = clip && clip.effects.find((f) => f.id === fxId);
  const def = fx && effectById(fx.effectId);
  if (!fx || !def) return null;
  const payload = {
    effectId: fx.effectId,
    effectName: def.name,
    params: deepClone(fx.params),
    fxId: fx.id,
    fxIds: { [fx.id]: { effectId: fx.effectId } },
    keyframes: {},
    hasKeyframes: false,
    clipDuration: clip.duration,
  };
  if (includeKeyframes) {
    for (const [path, arr] of Object.entries(clip.keyframes || {})) {
      if (!path.startsWith(`fx.${fx.id}.`)) continue;
      payload.keyframes[path] = arr.map((k) => ({ t: k.t, value: k.value, points: k.points.slice(), easeName: k.easeName || 'Ease In Out' }));
    }
    payload.hasKeyframes = Object.keys(payload.keyframes).length > 0;
  }
  return {
    name: String(name || `${def.name} Preset`).trim().slice(0, 60),
    kind: 'effect',
    category: 'My Presets',
    description: includeKeyframes ? `${def.name} + keyframes & graph` : `${def.name} settings`,
    payload,
  };
}

export function buildKeyframesPreset(clipId, selected, name) {
  const clip = getClip(clipId);
  if (!clip) return null;
  const picks = (selected && selected.length ? selected : state.selectedKfs).filter((s) => s.clipId === clipId);
  if (!picks.length) return null;
  const keyframes = {};
  const fxIds = {};
  for (const sel of picks) {
    const kf = (clip.keyframes[sel.path] || []).find((k) => k.id === sel.kfId);
    if (!kf) continue;
    if (!keyframes[sel.path]) keyframes[sel.path] = [];
    keyframes[sel.path].push({ t: kf.t, value: kf.value, points: kf.points.slice(), easeName: kf.easeName || 'Ease In Out' });
    const m = sel.path.match(/^fx\.([^.]+)\.(.+)$/);
    if (m) {
      const fx = clip.effects.find((f) => f.id === m[1]);
      if (fx) fxIds[m[1]] = { effectId: fx.effectId };
    }
  }
  for (const path of Object.keys(keyframes)) keyframes[path].sort((a, b) => a.t - b.t);
  if (!Object.keys(keyframes).length) return null;
  const count = Object.values(keyframes).reduce((n, a) => n + a.length, 0);
  const cleanName = String(name || 'Keyframes Preset').trim().slice(0, 60);
  return {
    name: cleanName,
    kind: 'keyframes',
    category: 'My Presets',
    description: selected?.length ? `${count} selected keyframe${count === 1 ? '' : 's'} · graph included` : `Keyframes from “${clip.name}” · graph included`,
    payload: { keyframes, fxIds, sourceClipName: clip.name },
  };
}

export function buildVideoPreset(clipId, name) {
  const clip = getClip(clipId);
  if (!clip) return null;
  if (clip.kind === 'audio') return null;
  const styleKeys = ['x', 'y', 'scale', 'rotation', 'opacity', 'blur', 'flipH', 'flipV', 'fit', 'blend'];
  const props = {};
  for (const k of styleKeys) if (clip.props[k] !== undefined) props[k] = clip.props[k];
  if (clip.kind === 'text') { props.fontSize = clip.props.fontSize; props.bold = clip.props.bold; props.box = clip.props.box; props.boxColor = clip.props.boxColor; props.boxOpacity = clip.props.boxOpacity; props.letterSpacing = clip.props.letterSpacing; props.shadow = clip.props.shadow; props.fontFamily = clip.props.fontFamily; }
  const payload = {
    clipKind: clip.kind,
    props,
    color: deepClone(clip.color),
    effects: deepClone(clip.effects || []),
    keyframes: deepClone(clip.keyframes || {}),
    animations: deepClone(clip.animations || []),
  };
  return {
    name: String(name || `${clip.name} Look`).trim().slice(0, 60),
    kind: 'video',
    category: 'My Presets',
    description: `Look preset · ${payload.effects.length} effect${payload.effects.length === 1 ? '' : 's'} · keyframes & graphs included`,
    payload,
  };
}

export async function saveLookPreset(fields) {
  const saved = await savePresetFields(fields);
  toast(`Preset “${saved.name}” saved to your library`, 'success');
  return saved;
}

/** Apply a saved preset to a clip (defaults to the selected clip). */
export function applySavedPreset(preset, clipId = null) {
  const clip = clipId ? getClip(clipId) : (getSelectedClip() || ensureSelectedClip());
  if (!preset || !preset.payload) return false;
  if (!clip) { toast('Select a clip to apply this preset.', 'info'); return false; }
  if (clip.kind === 'audio' && preset.kind !== 'keyframes') { toast('This preset applies to visual clips.', 'info'); return false; }
  const payload = preset.payload;
  const anchor = presetAnchor(clip);
  if (preset.kind === 'effect') {
    const def = effectById(payload.effectId);
    if (!def) { toast('This preset needs an effect that is not in this build.', 'error'); return false; }
    const fx = { id: uid('fx'), effectId: payload.effectId, enabled: true, params: { ...defaultParams(def), ...deepClone(payload.params || {}) } };
    let addedKfs = 0;
    commit(`Apply preset ${preset.name}`, () => {
      clip.effects.push(fx);
      if (payload.hasKeyframes) {
        for (const [path, arr] of Object.entries(payload.keyframes || {})) {
          const m = path.match(/^fx\.([^.]+)\.(.+)$/);
          if (!m) continue;
          const meta = payload.fxIds && payload.fxIds[m[1]];
          if (meta && meta.effectId !== fx.effectId) continue;
          const target = `fx.${fx.id}.${m[2]}`;
          const keys = arr.map((k) => copyKf(k, clamp(anchor + k.t, 0, clip.duration)));
          mergeKfs(clip, target, keys);
          addedKfs += keys.length;
        }
      }
    });
    state.selectedClipId = clip.id;
    openEffectTab(clip.id, fx.id);
    toast(`Applied preset “${preset.name}”${addedKfs ? ` · ${addedKfs} keyframes` : ''}`, 'success');
    return true;
  }
  if (preset.kind === 'keyframes') {
    let added = 0;
    let skipped = 0;
    const firstSel = [];
    commit(`Apply keyframes preset ${preset.name}`, () => {
      for (const [path, arr] of Object.entries(payload.keyframes || {})) {
        let targetPath = path;
        const m = path.match(/^fx\.([^.]+)\.(.+)$/);
        if (m) {
          const meta = payload.fxIds && payload.fxIds[m[1]];
          const effectId = meta && meta.effectId;
          const inst = effectId ? clip.effects.find((f) => f.effectId === effectId) : null;
          if (!inst) { skipped += arr.length; continue; }
          targetPath = `fx.${inst.id}.${m[2]}`;
        }
        const keys = arr.map((k) => copyKf(k, clamp(k.t + anchor, 0, clip.duration)));
        mergeKfs(clip, targetPath, keys);
        added += keys.length;
        if (keys.length) firstSel.push({ clipId: clip.id, path: targetPath, kfId: keys[0].id });
      }
      if (firstSel.length) { state.selectedKfs = [firstSel[0]]; }
    });
    state.selectedClipId = clip.id;
    toast(`Applied ${added} keyframe${added === 1 ? '' : 's'} from “${preset.name}”${skipped ? ` · ${skipped} skipped (effect missing on clip)` : ''}`, skipped ? 'info' : 'success');
    return true;
  }
  if (preset.kind === 'video') {
    const effectMap = {};
    const animMap = {};
    commit(`Apply look preset ${preset.name}`, () => {
      clip.props = clip.props || {};
      for (const [k, v] of Object.entries(payload.props || {})) if (k !== 'text') clip.props[k] = v;
      if (payload.color) clip.color = { ...deepClone(DEFAULT_COLOR), ...deepClone(payload.color) };
      const oldAnimIds = new Set((clip.animations || []).map((a) => a.id));
      clip.effects = (payload.effects || []).map((fx) => {
        const nid = uid('fx');
        effectMap[fx.id] = nid;
        const def = effectById(fx.effectId);
        return { id: nid, effectId: fx.effectId, enabled: fx.enabled !== false, params: { ...(def ? defaultParams(def) : {}), ...deepClone(fx.params || {}) } };
      });
      clip.animations = (payload.animations || []).map((a) => { const nid = uid('anim'); animMap[a.id] = nid; return { id: nid, animId: a.animId, name: a.name }; });
      const nextKf = {};
      for (const [path, arr] of Object.entries(payload.keyframes || {})) {
        let targetPath = path;
        const m = path.match(/^fx\.([^.]+)\.(.+)$/);
        if (m) {
          if (!effectMap[m[1]]) continue;
          targetPath = `fx.${effectMap[m[1]]}.${m[2]}`;
        }
        const keys = arr.map((k) => {
          const nk = copyKf(k, clamp(k.t, 0, clip.duration));
          if (k.animId && animMap[k.animId]) nk.animId = animMap[k.animId];
          return nk;
        }).filter((k, i, a) => i === 0 || Math.abs(k.t - a[i - 1].t) > 1e-4);
        if (keys.length) nextKf[targetPath] = keys.sort((a, b) => a.t - b.t);
      }
      clip.keyframes = nextKf;
      void oldAnimIds;
    });
    state.selectedClipId = clip.id;
    state.selectedKfs = [];
    state.openEffectTabs = state.openEffectTabs.filter((t) => t.clipId === clip.id && clip.effects.some((f) => f.id === t.fxId));
    state.activeRightTab = 'properties';
    emit('selection', { clipId: clip.id });
    emit('ui', { rightTab: true });
    toast(`Applied look preset “${preset.name}”`, 'success');
    return true;
  }
  toast('Unknown preset type.', 'error');
  return false;
}

/* ---------------- Media pool actions ---------------- */

function mergeAssets(assets) {
  for (const a of assets || []) {
    state.assetsById.set(a.id, a);
    state.media = state.media.filter((m) => m.id !== a.id);
    state.media.unshift(a);
  }
  emit('media', { media: state.media });
}

export async function refreshMedia() {
  try {
    const res = await api('/api/media');
    state.media = res.assets || [];
    state.assetsById = new Map(state.media.map((a) => [a.id, a]));
    emit('media', { media: state.media });
  } catch (err) {
    toast(`Could not refresh media: ${err.message}`, 'error');
  }
}

export async function importMediaPick() {
  try {
    const res = await api('/api/media/pick', { method: 'POST', body: {} });
    if (res.canceled) return;
    mergeAssets(res.assets || []);
    const n = (res.assets || []).length;
    if (n) toast(`Imported ${n} media file${n === 1 ? '' : 's'}`, 'success');
    if (res.errors && res.errors.length) toast(res.errors[0], 'error', 5000);
  } catch (err) {
    toast(`Import failed: ${err.message}`, 'error');
  }
}

export async function importMediaFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let ok = 0;
  const errors = [];
  for (const file of files) {
    try {
      const res = await api(`/api/media/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, raw: true, headers: { 'Content-Type': 'application/octet-stream' } });
      if (res.asset) { mergeAssets([res.asset]); ok += 1; }
    } catch (err) {
      errors.push(`${file.name}: ${err.message}`);
    }
  }
  if (ok) toast(`Imported ${ok} media file${ok === 1 ? '' : 's'}`, 'success');
  if (errors.length) toast(errors[0], 'error', 5000);
}

export async function deleteMediaAsset(assetId) {
  const used = allClips().some((c) => c.assetId === assetId);
  if (used) { toast('This asset is used in the timeline. Replace or delete its clips first.', 'info', 4500); return false; }
  try {
    await api(`/api/media/${encodeURIComponent(assetId)}`, { method: 'DELETE' });
    state.media = state.media.filter((m) => m.id !== assetId);
    state.assetsById.delete(assetId);
    emit('media', { media: state.media });
    toast('Removed from media pool');
    return true;
  } catch (err) {
    toast(`Could not remove media: ${err.message}`, 'error');
    return false;
  }
}

export async function openDataFolder(kind = 'data') {
  try {
    await api('/api/system/open-folder', { method: 'POST', body: { kind } });
  } catch (err) {
    toast(`Could not open folder: ${err.message}`, 'error');
  }
}

/* ---------------- Media folders & app settings ---------------- */

export function cleanFolderName(raw) {
  return String(raw || '').replace(/\\/g, '/').split('/').map((s) => s.trim().replace(/[<>:"|?*]/g, '').replace(/\.\.+/g, '')).filter((s) => s && s !== '.').slice(0, 6).map((s) => s.slice(0, 48)).join('/');
}

export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const customThemes = Array.isArray(src.customThemes)
    ? src.customThemes.filter((t) => t && typeof t === 'object' && t.id && t.name && t.colors && typeof t.colors === 'object').map((t) => ({ id: String(t.id), name: String(t.name).slice(0, 40), colors: { ...t.colors }, builtin: false }))
    : [];
  return {
    ...DEFAULT_SETTINGS,
    ...src,
    theme: typeof src.theme === 'string' && src.theme ? src.theme : 'ember',
    customThemes,
    deleteUnusedTracks: !!src.deleteUnusedTracks,
    mediaFolders: Array.isArray(src.mediaFolders) ? Array.from(new Set(src.mediaFolders.map(cleanFolderName).filter(Boolean))) : [],
  };
}

export async function saveSettings(patch = {}, opts = {}) {
  state.settings = { ...state.settings, ...patch };
  emit('ui', { settings: true });
  try {
    const res = await api('/api/settings', { method: 'POST', body: patch });
    if (res && res.settings) state.settings = normalizeSettings({ ...state.settings, ...res.settings });
    return state.settings;
  } catch (err) {
    if (!opts.silent) toast(`Could not save settings: ${err.message}`, 'error');
    return state.settings;
  }
}

export function listMediaFolders() {
  const set = new Set((state.settings.mediaFolders || []).map(cleanFolderName).filter(Boolean));
  for (const a of state.media) {
    const f = cleanFolderName(a.folder || '');
    if (!f) continue;
    set.add(f);
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'));
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export async function createMediaFolder(name) {
  const folder = cleanFolderName(name);
  if (!folder) { toast('Type a folder name first.', 'info'); return null; }
  const folders = Array.from(new Set([...(state.settings.mediaFolders || []), folder]));
  await saveSettings({ mediaFolders: folders }, { silent: true });
  emit('media', { media: state.media });
  toast(`Folder “${folder}” created`, 'success', 1500);
  return folder;
}

export async function deleteMediaFolder(folder) {
  const target = cleanFolderName(folder);
  if (!target) return false;
  const affected = state.media.filter((a) => { const f = cleanFolderName(a.folder || ''); return f === target || f.startsWith(`${target}/`); });
  if (affected.length) {
    try {
      await api('/api/media/assign-folder', { method: 'POST', body: { ids: affected.map((a) => a.id), folder: '' } });
      for (const a of affected) { a.folder = ''; state.assetsById.set(a.id, a); }
    } catch (err) { toast(`Could not empty folder: ${err.message}`, 'error'); return false; }
  }
  const folders = (state.settings.mediaFolders || []).filter((f) => f !== target && !f.startsWith(`${target}/`));
  await saveSettings({ mediaFolders: folders }, { silent: true });
  if (state.mediaFolder === target || state.mediaFolder.startsWith(`${target}/`)) state.mediaFolder = '';
  emit('media', { media: state.media });
  toast(`Folder “${target}” deleted`, 'info', 1600);
  return true;
}

export async function assignAssetsToFolder(ids, folder) {
  const cleanIds = Array.from(new Set((ids || []).filter(Boolean)));
  if (!cleanIds.length) return false;
  const target = cleanFolderName(folder);
  try {
    await api('/api/media/assign-folder', { method: 'POST', body: { ids: cleanIds, folder: target } });
    for (const a of state.media) {
      if (cleanIds.includes(a.id)) { a.folder = target; state.assetsById.set(a.id, a); }
    }
    if (target) {
      const parts = target.split('/');
      const add = [];
      for (let i = 1; i <= parts.length; i++) add.push(parts.slice(0, i).join('/'));
      await saveSettings({ mediaFolders: Array.from(new Set([...(state.settings.mediaFolders || []), ...add])) }, { silent: true });
    }
    emit('media', { media: state.media });
    toast(cleanIds.length > 1 ? `${cleanIds.length} items moved to “${target || 'All Media'}”` : `Moved to “${target || 'All Media'}”`, 'success', 1600);
    return true;
  } catch (err) {
    toast(`Could not move media: ${err.message}`, 'error');
    return false;
  }
}

export async function importMediaFolderPick() {
  try {
    const res = await api('/api/media/import-folder', { method: 'POST', body: {} });
    if (res.canceled) return;
    mergeAssets(res.assets || []);
    if (res.folder) {
      const parts = res.folder.split('/');
      const add = [];
      for (let i = 1; i <= parts.length; i++) add.push(parts.slice(0, i).join('/'));
      await saveSettings({ mediaFolders: Array.from(new Set([...(state.settings.mediaFolders || []), ...add])) }, { silent: true });
      state.mediaFolder = res.folder;
      emit('media', { media: state.media });
    }
    const n = (res.assets || []).length;
    if (n) toast(`Imported ${n} file${n === 1 ? '' : 's'} into folder “${res.folder}”`, 'success', 2600);
    if (res.errors && res.errors.length) toast(res.errors[0], 'error', 5000);
  } catch (err) {
    toast(`Folder import failed: ${err.message}`, 'error');
  }
}

export function setMediaFolder(folder) {
  state.mediaFolder = cleanFolderName(folder);
  emit('ui', { mediaFolder: true });
}

/* ---------------- Persistence, boot & project lifecycle ---------------- */

export function scheduleAutosave() {
  if (!state.ready || !state.project) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => { saveProjectNow(); }, 900);
}

/** Autosave to the working current.json snapshot. `.cpjf` files save via saveProjectFile(). */
export async function saveProjectNow(opts = {}) {
  if (!state.project) return;
  state.saving = true;
  emit('saved', { saving: true, savedAt: state.lastSavedAt, path: state.projectPath });
  try {
    const body = state.projectPath ? { ...state.project, _cpjfPath: state.projectPath } : state.project;
    const res = await api('/api/project', { method: 'POST', body });
    state.lastSavedAt = res.savedAt || Date.now();
    if (!opts.silent) emit('saved', { saving: false, savedAt: state.lastSavedAt, path: state.projectPath });
  } catch (err) {
    toast(`Autosave failed: ${err.message}`, 'error');
  } finally {
    state.saving = false;
    emit('saved', { saving: false, savedAt: state.lastSavedAt, path: state.projectPath });
  }
}

/** Save the project to a `.cpjf` file. With no known path (or saveAs), a native Save dialog opens. */
export async function saveProjectFile(opts = {}) {
  if (!state.project) return null;
  const { saveAs = false, silent = false } = opts;
  if (!saveAs && state.projectPath) {
    return writeProjectFile(state.projectPath, { silent });
  }
  state.saving = true;
  emit('saved', { saving: true, savedAt: state.lastSavedAt, path: state.projectPath });
  try {
    const res = await api('/api/projects/save', {
      method: 'POST',
      body: { project: state.project, path: state.projectPath || null, saveAs: true, suggestedName: state.project.name || 'Untitled Project', media: state.media },
    });
    state.projectPath = res.path || state.projectPath;
    state.lastSavedAt = res.savedAt || Date.now();
    if (Array.isArray(res.recents)) { state.recents = res.recents; emit('recents', { recents: state.recents }); }
    if (!silent) toast(`Project saved as ${fileBaseName(state.projectPath)}`, 'success', 2000);
    return res;
  } catch (err) {
    if (/canceled/i.test(err.message || '')) { if (!silent) toast('Save canceled.', 'info', 1500); return null; }
    toast(`Could not save project: ${err.message}`, 'error');
    return null;
  } finally {
    state.saving = false;
    emit('saved', { saving: false, savedAt: state.lastSavedAt, path: state.projectPath });
  }
}

async function writeProjectFile(path, opts = {}) {
  state.saving = true;
  emit('saved', { saving: true, savedAt: state.lastSavedAt, path });
  try {
    const res = await api('/api/projects/save', {
      method: 'POST',
      body: { project: state.project, path, saveAs: false, suggestedName: state.project.name || 'Untitled Project', media: state.media },
    });
    state.projectPath = res.path || path;
    state.lastSavedAt = res.savedAt || Date.now();
    if (Array.isArray(res.recents)) { state.recents = res.recents; emit('recents', { recents: state.recents }); }
    if (!opts.silent) toast(`Project saved as ${fileBaseName(state.projectPath)}`, 'success', 1800);
    return res;
  } catch (err) {
    if (/canceled/i.test(err.message || '')) { if (!opts.silent) toast('Save canceled.', 'info', 1500); return null; }
    toast(`Could not save project: ${err.message}`, 'error');
    return null;
  } finally {
    state.saving = false;
    emit('saved', { saving: false, savedAt: state.lastSavedAt, path: state.projectPath });
  }
}

export function fileBaseName(path) {
  const s = String(path || '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(i + 1) : s;
}

export async function refreshRecents() {
  try {
    const res = await api('/api/projects/recent');
    state.recents = Array.isArray(res.recents) ? res.recents : [];
    emit('recents', { recents: state.recents });
  } catch (_) { /* recents are optional */ }
  return state.recents;
}

/** Open a `.cpjf` project file. Pass a path or null to show the native Open dialog. */
export async function openProjectFile(path = null) {
  try {
    const res = await api('/api/projects/open', { method: 'POST', body: path ? { path } : {} });
    if (!res || !res.project) return null;
    if (Array.isArray(res.assets)) {
      state.media = res.assets;
      state.assetsById = new Map(state.media.map((a) => [a.id, a]));
      emit('media', { media: state.media });
    }
    state.project = normalizeProject(res.project);
    state.projectPath = res.path || null;
    state.lastSavedAt = res.savedAt || Date.now();
    state.recents = Array.isArray(res.recents) ? res.recents : state.recents;
    undoStack = [];
    redoStack = [];
    gestureActive = false;
    lastCoalesce = { key: null, time: 0 };
    resetTransientUi();
    afterMutate('load', { label: 'Open project file' });
    emit('recents', { recents: state.recents });
    emit('project-opened', { path: state.projectPath, name: state.project.name });
    emit('saved', { saving: false, savedAt: state.lastSavedAt, path: state.projectPath });
    toast(`Opened “${state.project.name}” from ${fileBaseName(state.projectPath)}`, 'success', 2200);
    return res;
  } catch (err) {
    if (/canceled/i.test(err.message || '')) { toast('Open canceled.', 'info', 1500); return null; }
    toast(`Could not open project: ${err.message}`, 'error', 5000);
    return null;
  }
}

/** Create a fresh empty project from the launcher setup dialog. */
export function createNewProject(opts = {}) {
  const project = normalizeProject(emptyProject(opts.name || 'Untitled Project', {
    width: opts.width, height: opts.height, fps: opts.fps, aspect: opts.aspect, background: opts.background,
  }));
  state.project = project;
  state.projectPath = null;
  state.lastSavedAt = null;
  undoStack = [];
  redoStack = [];
  gestureActive = false;
  lastCoalesce = { key: null, time: 0 };
  resetTransientUi();
  afterMutate('load', { label: 'New project' });
  emit('project-opened', { path: null, name: project.name, created: true });
  emit('saved', { saving: false, savedAt: null, path: null });
  return project;
}

function resetTransientUi() {
  state.selectedClipId = null;
  state.selectedClipIds = [];
  state.selectedKfs = [];
  state.openEffectTabs = [];
  state.activeRightTab = 'properties';
  state.showKeyframes = false;
  state.graphOpen = false;
  state.playhead = 0;
  state.playing = false;
  emit('selection', { clipId: null, clipIds: [] });
  emit('playhead', {});
}

export function replaceProject(project, label = 'Load project') {
  if (!state.project) return;
  pushHistory();
  state.project = normalizeProject(project);
  state.projectPath = null;
  state.lastSavedAt = null;
  resetTransientUi();
  afterMutate('load', { label });
}

export function newEmptyProject() {
  replaceProject(emptyProject('Untitled Project'), 'New project');
  toast('New empty project created');
}

export function loadDemoProject() {
  replaceProject(buildStarterProject(), 'Load demo');
  toast('Demo project loaded', 'success');
}

export async function initStore(boot) {
  state.media = (boot.media || []).map((a) => ({ ...a, folder: a.folder || '' }));
  state.assetsById = new Map(state.media.map((a) => [a.id, a]));
  state.stock = boot.stock || [];
  state.presets = boot.presets || [];
  state.graphs = boot.graphs || [];
  state.dataDir = boot.dataDir || '';
  state.version = boot.version || '';
  state.settings = normalizeSettings(boot.settings);
  state.recents = Array.isArray(boot.recents) ? boot.recents : [];
  const savedEnv = boot.savedProject;
  const saved = savedEnv && savedEnv.project ? savedEnv.project : savedEnv;
  if (saved && typeof saved === 'object' && Array.isArray(saved.tracks) && saved.tracks.length) {
    state.project = normalizeProject(saved);
    state.lastSavedAt = savedEnv && savedEnv.savedAt ? savedEnv.savedAt : null;
    state.projectPath = savedEnv && savedEnv.path ? savedEnv.path : null;
  } else {
    state.project = buildStarterProject();
    state.projectPath = null;
  }
  undoStack = [];
  redoStack = [];
  gestureActive = false;
  lastCoalesce = { key: null, time: 0 };
  resetTransientUi();
  state.ready = true;
  emit('boot');
  emit('change', { reason: 'load' });
  emit('recents', { recents: state.recents });
}

export function debugStore() {
  window.__CF_STATE__ = state;
  return state;
}


