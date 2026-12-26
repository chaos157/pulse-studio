// Browser prerender for export.
//
// FFmpeg cannot reproduce some canvas-only features exactly: text, kinetic
// text modes, compound clips (nested layers with their own transform/effects),
// Motion Tile and every effect with a canvas post/overlay pass that FFmpeg does
// not implement natively (canvas shaders, particles, stylize, distortion and
// the local AI background remover). For every such clip this module renders
// each frame of the clip at the export size with the same renderer as the live
// preview and uploads it as an RGBA PNG. The Rust export job then uses that
// PNG sequence as the complete layer (applying only clip opacity and
// transition fades), so the exported video matches the preview.
import { getAsset } from './state.js';
import { api } from './util.js';
import { effectById, effectNeedsBrowserRender } from './effects.js';
import { maskIsActive } from './masks.js';
import {
  renderClipToBuffer, createBuffer, getActiveCamera, aiMatteContext, aiMatteSourceKey,
} from './renderer.js';
import { sourceTimeForClip } from './preview.js';
import { waitForAiMatte } from './ai-segment.js';

/** Output pixel size for a resolution name (mirrors Rust `output_dimensions`). */
export function exportDimsFor(project, resolution) {
  const pw = Number(project && project.width) || 1920;
  const ph = Number(project && project.height) || 1080;
  const aspect = Math.min(5, Math.max(0.2, pw / Math.max(1, ph)));
  const map = {
    '2160p': 3840, '4k': 3840, 'uhd': 3840,
    '1440p': 2560, '2k': 2560, 'qhd': 2560,
    '1080p': 1920, full: 1920,
    '480p': 854, '360p': 640,
  };
  const long = map[String(resolution || '').trim().toLowerCase()] || 1280;
  const ev = (v) => { const n = Math.max(2, Math.round(v)); return n % 2 === 0 ? n : n + 1; };
  if (pw >= ph) return { w: ev(long), h: ev(long / aspect) };
  return { w: ev(long * aspect), h: ev(long) };
}

function hasPreviewOnlyFx(clip) {
  for (const inst of clip.effects || []) {
    if (inst.enabled === false) continue;
    const def = effectById(inst.effectId);
    if (effectNeedsBrowserRender(def)) return true;
  }
  return false;
}

/** Why a clip must be rendered in the browser, or '' when FFmpeg handles it. */
export function prerenderReason(clip) {
  if (!clip) return '';
  if (clip.kind === 'text') return 'text';
  if (clip.kind === 'compound') return 'compound';
  // Masks (shapes, feather, pen outlines) are cut in the canvas renderer so
  // the exported frames use exactly the same mask as the live preview.
  if (maskIsActive(clip.mask)) return 'mask';
  if (hasPreviewOnlyFx(clip)) return 'effect';
  const baseTile = Number(clip.props && clip.props.tile) || 0;
  if (baseTile > 0.5) return 'tile';
  const tileKfs = (clip.keyframes && clip.keyframes['props.tile']) || [];
  if (tileKfs.some((k) => Number(k.value) > 0.5)) return 'tile';
  return '';
}

/** All visible top-level clips that need browser-rendered frames. */
export function collectPrerenderClips(project) {
  const out = [];
  for (const track of (project && project.tracks) || []) {
    if (!track || track.hidden) continue;
    if (track.kind === 'audio' || track.kind === 'camera' || track.kind === 'adjustment') continue;
    for (const clip of track.clips || []) {
      if (!clip || !clip.id) continue;
      if (clip.kind === 'adjustment' || clip.kind === 'camera' || clip.kind === 'audio') continue;
      const reason = prerenderReason(clip);
      if (reason) out.push({ clip, reason });
    }
  }
  return out;
}

function randomToken() {
  const a = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function waitEvent(el, name, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.removeEventListener(name, finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    el.addEventListener(name, finish, { once: true });
  });
}

const canvasBlob = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('Could not encode the rendered frame as PNG.'));
  }, 'image/png');
});

/** Media elements used while rendering prerendered frames. */
function createMediaPool() {
  const videos = new Map(); // clipId -> { el, assetId }
  const images = new Map(); // kind:assetId -> { img, promise }

  function ensureImage(assetId) {
    const asset = getAsset(assetId);
    if (!asset) return null;
    const isVideo = asset.kind === 'video';
    const key = `${isVideo ? 'thumb' : 'img'}:${assetId}`;
    let e = images.get(key);
    if (!e) {
      const img = new Image();
      img.decoding = 'async';
      const promise = new Promise((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
      });
      img.src = isVideo
        ? `/api/media/thumb/${encodeURIComponent(assetId)}`
        : `/api/media/file/${encodeURIComponent(assetId)}`;
      e = { img, promise };
      images.set(key, e);
    }
    return e;
  }

  function ensureVideo(clip) {
    const asset = getAsset(clip.assetId);
    if (!asset || asset.kind !== 'video') return null;
    let e = videos.get(clip.id);
    if (e && e.assetId !== clip.assetId) {
      e.el.removeAttribute('src');
      e.el.load();
      e.el.remove();
      videos.delete(clip.id);
      e = null;
    }
    if (!e) {
      const el = document.createElement('video');
      el.preload = 'auto';
      el.playsInline = true;
      el.muted = true;
      el.style.cssText = 'position:fixed;left:-10px;top:-10px;width:2px;height:2px;opacity:0;pointer-events:none';
      el.src = `/api/media/file/${encodeURIComponent(clip.assetId)}`;
      document.body.appendChild(el);
      e = { el, assetId: clip.assetId };
      videos.set(clip.id, e);
    }
    return e;
  }

  async function seekClipVideo(clip, local) {
    const asset = getAsset(clip.assetId);
    if (!asset || asset.kind !== 'video') return;
    const e = ensureVideo(clip);
    if (!e) return;
    const el = e.el;
    const fail = () => {
      throw new Error(`Could not load the video "${asset.name || clip.name || clip.assetId}" for export.`);
    };
    if (el.error) fail();
    if (el.readyState < 1) {
      await Promise.race([waitEvent(el, 'loadedmetadata', 10000), waitEvent(el, 'error', 10000)]);
    }
    if (el.error || el.readyState < 1) fail();
    const mediaDur = Number(asset.duration) || Number(el.duration) || 0;
    const maxT = Math.max(0, mediaDur - 0.035);
    const target = Math.max(0, Math.min(maxT, sourceTimeForClip(clip, local)));
    if (el.readyState >= 2 && Math.abs(el.currentTime - target) < 0.006) return;
    const p = waitEvent(el, 'seeked', 5000);
    try {
      el.currentTime = target;
    } catch (_) {
      fail();
    }
    await p;
    if (el.readyState < 2) await waitEvent(el, 'loadeddata', 2500);
    if (el.error || el.readyState < 2) fail();
  }

  // Mirrors renderer.transitionAt (transition overlays draw both clips with a
  // short handle past the cut).
  function transitionAt(clips, time) {
    for (let i = 0; i < clips.length - 1; i++) {
      const a = clips[i], b = clips[i + 1];
      const tr = a.transitionOut;
      if (!tr || !tr.id) continue;
      const boundary = a.start + a.duration;
      if (Math.abs(b.start - boundary) > 0.35) continue;
      const d = Math.min(Math.max(Number(tr.duration) || 0.8, 0.12), Math.min(a.duration, b.duration) * 1.5);
      const half = d / 2;
      if (time >= boundary - half - 1e-5 && time <= boundary + half + 1e-5) {
        return { a, b };
      }
    }
    return null;
  }

  async function prepareClipTree(clip, local, prepared) {
    if (!clip) return;
    const key = `${clip.id}@${Math.round(local * 2000)}`;
    if (prepared.has(key)) return;
    prepared.add(key);
    if (clip.kind === 'compound' && clip.compound && clip.compound.project) {
      await prepareProjectAt(clip.compound.project, Math.min(clip.duration, Math.max(0, local)), prepared);
    } else if (clip.kind === 'video' && clip.assetId) {
      // Transition overlays use a short handle past either clip edge.
      await seekClipVideo(clip, Math.min(clip.duration + 0.5, Math.max(-0.5, local)));
    } else if (clip.kind === 'image' && clip.assetId) {
      const e = ensureImage(clip.assetId);
      if (e) await e.promise;
    }
  }

  // Clips visible on one track at project time `time`: the transition pair
  // when a transition overlay is active, otherwise every clip under the
  // playhead (plus the main-track magnet hold). Shared by media preparation
  // and AI matte collection so both see the same clips.
  function clipsAtTime(project, track, clips, time) {
    if (!clips.length) return [];
    const trans = transitionAt(clips, time);
    if (trans) {
      return [
        { clip: trans.a, local: time - trans.a.start },
        { clip: trans.b, local: time - trans.b.start },
      ];
    }
    const out = [];
    for (const clip of clips) {
      if (time >= clip.start - 1e-5 && time < clip.start + clip.duration - 1e-5) {
        out.push({ clip, local: time - clip.start });
      }
    }
    if (!out.length && track.kind === 'main' && project.mainMagnet) {
      let hold = null;
      for (const c of clips) if (c.start <= time + 1e-5) hold = c;
      if (!hold) hold = clips[0];
      if (hold) out.push({ clip: hold, local: time < hold.start ? 0 : time - hold.start });
    }
    return out;
  }

  async function prepareProjectAt(project, time, prepared) {
    for (const track of (project && project.tracks) || []) {
      if (!track || track.hidden) continue;
      if (track.kind === 'audio' || track.kind === 'camera' || track.kind === 'adjustment') continue;
      const clips = (track.clips || []).slice().sort((a, b) => a.start - b.start);
      for (const hit of clipsAtTime(project, track, clips, time)) {
        await prepareClipTree(hit.clip, hit.local, prepared);
      }
    }
  }

  function collectMatteJobs(clip, local, out = []) {
    if (!clip) return out;
    const t = Math.min(clip.duration, Math.max(0, local));
    if (clip.kind === 'compound' && clip.compound && clip.compound.project) {
      const inner = clip.compound.project;
      for (const track of inner.tracks || []) {
        if (!track || track.hidden || track.kind === 'audio' || track.kind === 'camera' || track.kind === 'adjustment') continue;
        const clips = (track.clips || []).slice().sort((a, b) => a.start - b.start);
        for (const hit of clipsAtTime(inner, track, clips, t)) {
          collectMatteJobs(hit.clip, Math.min(hit.clip.duration, Math.max(0, hit.local)), out);
        }
      }
      return out;
    }
    if ((clip.effects || []).some((inst) => inst.enabled !== false && inst.effectId === 'bg-remove-ai')) {
      out.push({ ctx: aiMatteContext(clip), key: aiMatteSourceKey(clip, local) });
    }
    return out;
  }

  return {
    videoEl: (clipId) => { const e = videos.get(clipId); return e ? e.el : null; },
    image: (assetId) => { const e = ensureImage(assetId); return e ? e.img : null; },
    prepareClipFrame: async (clip, local) => {
      const prepared = new Set();
      await prepareClipTree(clip, local, prepared);
    },
    aiMatteJobs: (clip, local) => collectMatteJobs(clip, local),
    dispose: () => {
      for (const e of videos.values()) {
        try { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); e.el.remove(); } catch (_) { /* ignore */ }
      }
      videos.clear();
      images.clear();
    },
  };
}

/**
 * Render and upload the frames of every clip that needs browser prerendering.
 * Returns `{ token, clips: { clipId: key } }` for the export options, or null
 * when the project has no such clips.
 */
export async function prerenderClipsForExport({ project, resolution, fps, onProgress, signal } = {}) {
  const list = collectPrerenderClips(project);
  if (!list.length) return null;
  const { w, h } = exportDimsFor(project, resolution);
  const rate = Math.max(12, Math.min(60, Math.round(Number(fps) || 30)));
  const token = randomToken();
  const jobs = list.map((entry, i) => {
    const clip = entry.clip;
    const start = Math.max(0, Number(clip.start) || 0);
    const dur = Math.max(0.05, Number(clip.duration) || 0.05);
    // Output frames whose grid time falls in [start, start + dur): frame k of
    // the PNG sequence lands on output frame (n0 + k).
    const n0 = Math.ceil(start * rate - 1e-6);
    const n1 = Math.ceil((start + dur) * rate - 1e-6);
    const count = Math.max(1, n1 - n0);
    return { entry, clip, key: `c${i}`, start, dur, n0, count };
  });
  const totalFrames = jobs.reduce((sum, j) => sum + j.count, 0);
  if (signal && signal.aborted) throw new Error('Export cancelled.');

  await api('/api/export/prerender/begin', {
    method: 'POST',
    body: {
      token,
      clips: jobs.map((j) => ({ key: j.key, clipId: j.clip.id, count: j.count })),
    },
  });

  const buf = createBuffer(w, h);
  const media = createMediaPool();
  let done = 0;
  try {
    for (const job of jobs) {
      for (let k = 0; k < job.count; k++) {
        if (signal && signal.aborted) throw new Error('Export cancelled.');
        const time = (job.n0 + k) / rate;
        const local = Math.min(job.dur, Math.max(0, time - job.start));
        await media.prepareClipFrame(job.clip, local);
        const render = () => {
          const env = {
            getCamera: () => getActiveCamera(project, time),
            getVideo: (clipId) => media.videoEl(clipId),
            prepareClip: () => {},
            getImage: (assetId) => media.image(assetId),
            getAssetMeta: (assetId) => getAsset(assetId),
          };
          renderClipToBuffer(buf, job.clip, local, env);
        };
        render();
        // The AI background remover computes its matte asynchronously: wait for
        // it and render the frame again so the matte is baked into the PNG.
        const matteJobs = media.aiMatteJobs(job.clip, local);
        if (matteJobs.length) {
          const ready = await Promise.all(matteJobs.map((m) => waitForAiMatte(m.ctx, m.key)));
          if (ready.some(Boolean)) render();
        }
        const blob = await canvasBlob(buf);
        const res = await fetch(`/api/export/prerender/frame/${token}/${job.key}/${k}`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/png' },
          body: blob,
          signal,
        });
        if (!res.ok) {
          let msg = `Frame upload failed (${res.status})`;
          try {
            const j = await res.json();
            if (j && (j.error || j.message)) msg = j.error || j.message;
          } catch (_) { /* keep the status message */ }
          throw new Error(msg);
        }
        done += 1;
        if (onProgress) {
          const what = job.entry.reason === 'text' ? 'text' : job.entry.reason === 'compound' ? 'compound clip' : job.entry.reason === 'tile' ? 'Motion Tile' : job.entry.reason === 'mask' ? 'mask' : 'effect';
          onProgress(done / totalFrames, `Rendering ${what} frames for export (${done} / ${totalFrames})…`);
        }
        // Yield so the progress bar and window stay responsive.
        if (done % 3 === 0) await new Promise((r) => setTimeout(r, 0));
      }
    }
    await api('/api/export/prerender/finish', { method: 'POST', body: { token } });
  } catch (err) {
    try { await api('/api/export/prerender/abort', { method: 'POST', body: { token } }); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    media.dispose();
  }
  const clips = {};
  for (const j of jobs) clips[j.clip.id] = j.key;
  return { token, clips };
}
