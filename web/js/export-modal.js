// Video export dialog backed by the Rust/FFmpeg export job API.
import { $, escapeHtml, icon, fmtDur, toast, api } from './util.js';
import { state, projectDuration, openDataFolder } from './state.js';
import { openModal, closeModal } from './modals.js';
import { ASPECTS } from './state.js';
import { prerenderClipsForExport } from './prerender.js';

const RESOLUTIONS = [
  ['360p', '360p · Smallest file'],
  ['480p', '480p · SD'],
  ['720p', '720p · HD'],
  ['1080p', '1080p · Full HD'],
  ['1440p', '1440p · 2K QHD'],
  ['2160p', '2160p · 4K UHD'],
];

const QUALITIES = [
  ['tiny', 'Tiny · CRF 32 — smallest file, softest detail'],
  ['draft', 'Draft · CRF 28 — quick previews'],
  ['low', 'Low · CRF 26 — small sharing copy'],
  ['standard', 'Standard · CRF 23 — good balance'],
  ['good', 'Good · CRF 21 — cleaner gradients'],
  ['high', 'High · CRF 18 — crisp detail'],
  ['veryhigh', 'Very High · CRF 16 — premium detail'],
  ['master', 'Master · CRF 14 — near-lossless, big file'],
  ['max', 'Maximum · CRF 10 — archival, very big file'],
  ['custom', 'Custom · choose your own CRF value'],
];

const SPEEDS = [
  ['fast', 'Fast · quick export'],
  ['balanced', 'Balanced · better compression'],
  ['compact', 'Compact · smallest file, slowest'],
];

const CODECS = [
  ['h264', 'H.264 (AVC) · plays everywhere'],
  ['hevc', 'H.265 (HEVC) · smaller files, slower'],
];

const AUDIO_BITRATES = [
  ['128k', '128 kbps · small'],
  ['192k', '192 kbps · recommended'],
  ['256k', '256 kbps · high'],
  ['320k', '320 kbps · best'],
];

const FPS_CHOICES = [24, 25, 30, 48, 50, 60];
// localStorage key kept from earlier versions so saved export preferences survive the rename.
const PREFS_KEY = 'cutflow.export.v1';

// One export job can outlive the dialog: polling keeps running in the
// background so closing the dialog never loses the completion toast, and
// reopening the dialog re-attaches to the job that is still rendering.
let pollTimer = 0;
let pollBusy = false;
let activeJob = null; // { jobId, options }
let onUpdate = null; // listener of the open dialog, null while closed
let prerenderCtl = null; // AbortController while the browser frame-rendering phase runs

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1073741824) return `${(v / 1073741824).toFixed(2)} GB`;
  if (v >= 1048576) return `${(v / 1048576).toFixed(1)} MB`;
  if (v >= 1024) return `${Math.round(v / 1024)} KB`;
  return `${v} B`;
}

const optionTags = (list, selected) => list
  .map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`)
  .join('');

const pickOption = (value, list, fallback) => (list.some(([v]) => v === value) ? value : fallback);

function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    return raw && typeof raw === 'object' ? raw : {};
  } catch (_) {
    return {};
  }
}

function savePrefs(options) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(options));
  } catch (_) { /* storage unavailable: preferences just reset next time */ }
}

async function pollActive() {
  if (pollBusy || !activeJob) return;
  pollBusy = true;
  const { jobId, options, progressBase = 0 } = activeJob;
  try {
    const job = await api(`/api/export/status/${encodeURIComponent(jobId)}`);
    if (!activeJob || activeJob.jobId !== jobId) return;
    if (job.state === 'done') {
      activeJob = null;
      if (onUpdate) onUpdate({ state: 'done', job, options, progressBase });
      else toast(`Export complete: ${job.output || ''}`, 'success', 5000);
      return;
    }
    if (job.state === 'error') {
      activeJob = null;
      const message = job.error || job.message || 'Unknown error';
      if (onUpdate) onUpdate({ state: 'error', message, options, progressBase });
      else toast(`Export failed: ${message}`, 'error', 5500);
      return;
    }
    if (onUpdate) onUpdate({ state: 'running', job, options, progressBase });
    pollTimer = setTimeout(pollActive, 550);
  } catch (err) {
    if (!activeJob || activeJob.jobId !== jobId) return;
    activeJob = null;
    if (onUpdate) onUpdate({ state: 'error', message: err.message, options });
    else toast(`Export error: ${err.message}`, 'error', 5000);
  } finally {
    pollBusy = false;
  }
}

export function openExportModal() {
  if (!state.project) return;
  const project = state.project;
  const dur = projectDuration();
  const aspectInfo = ASPECTS.find((a) => a.id === project.aspect);
  const defaultFps = FPS_CHOICES.includes(project.fps) ? project.fps : 30;
  const longEdge = Math.max(Number(project.width) || 0, Number(project.height) || 0);
  const defaultRes = longEdge > 1280 ? '1080p' : '720p';
  const saved = loadPrefs();
  const savedFps = Number(saved.fps);
  const selRes = pickOption(saved.resolution, RESOLUTIONS, defaultRes);
  const selFps = FPS_CHOICES.includes(savedFps) ? savedFps : defaultFps;
  const selQuality = pickOption(saved.quality, QUALITIES, 'high');
  const savedCrf = Number(saved.crf);
  const selCrf = Number.isFinite(savedCrf) ? Math.min(51, Math.max(0, Math.round(savedCrf))) : 18;
  const selSpeed = pickOption(saved.speed, SPEEDS, 'fast');
  const selCodec = pickOption(saved.codec, CODECS, 'h264');
  const selAudio = pickOption(saved.audioBitrate, AUDIO_BITRATES, '192k');

  const wrap = document.createElement('div');
  wrap.className = 'form-stack export-form';
  wrap.innerHTML = `
    <div class="export-summary">
      <div class="export-summary-ic">${icon('export')}</div>
      <div class="export-summary-text">
        <strong>${escapeHtml(project.name || 'Untitled Project')}</strong>
        <span>${dur > 0 ? fmtDur(dur) : 'Empty timeline'} · ${project.width}×${project.height} (${escapeHtml(aspectInfo ? aspectInfo.label : project.aspect || '16:9')})</span>
      </div>
    </div>
    <div class="form-grid-2">
      <div class="field">
        <label class="field-label" for="export-resolution">Resolution</label>
        <select class="ctl-select" id="export-resolution">${optionTags(RESOLUTIONS, selRes)}</select>
      </div>
      <div class="field">
        <label class="field-label" for="export-fps">Frame rate</label>
        <select class="ctl-select" id="export-fps">
          ${FPS_CHOICES.map((f) => `<option value="${f}" ${f === selFps ? 'selected' : ''}>${f} fps</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-grid-2">
      <div class="field">
        <label class="field-label" for="export-quality">Quality</label>
        <select class="ctl-select" id="export-quality">${optionTags(QUALITIES, selQuality)}</select>
      </div>
      <div class="field">
        <label class="field-label" for="export-speed">Encoding speed</label>
        <select class="ctl-select" id="export-speed">${optionTags(SPEEDS, selSpeed)}</select>
      </div>
    </div>
    <div class="field${selQuality === 'custom' ? '' : ' hidden'}" id="export-crf-field">
      <label class="field-label" for="export-crf">Custom CRF <em>0 = lossless, 51 = lowest quality</em></label>
      <input class="text-input" id="export-crf" type="number" min="0" max="51" step="1" value="${selCrf}">
      <div class="field-hint">Lower values keep more detail and make bigger files. 18 is visually clean; 10 is archival; 0 is mathematically lossless.</div>
    </div>
    <div class="form-grid-2">
      <div class="field">
        <label class="field-label" for="export-codec">Video codec</label>
        <select class="ctl-select" id="export-codec">${optionTags(CODECS, selCodec)}</select>
      </div>
      <div class="field">
        <label class="field-label" for="export-audio-bitrate">Audio bitrate</label>
        <select class="ctl-select" id="export-audio-bitrate">${optionTags(AUDIO_BITRATES, selAudio)}</select>
      </div>
    </div>
    <div class="field-hint export-hint" id="export-hint"></div>
    <div class="field">
      <label class="field-label" for="export-path">Output file <em>optional</em></label>
      <input class="text-input" id="export-path" type="text" spellcheck="false" placeholder="Automatic — saved in your Pulse Studio exports folder (.mp4)">
      <div class="field-hint">Leave empty to save as <code>Pulse_&lt;timestamp&gt;.mp4</code> in <code>${escapeHtml(state.dataDir || 'Pulse Studio')}/exports</code>. The folder opens with <strong>Open Exports Folder</strong> below.</div>
    </div>
    <div class="export-progress hidden" id="export-progress">
      <div class="export-progress-top"><span id="export-status-text">Preparing…</span><span id="export-percent">0%</span></div>
      <div class="export-bar"><div class="export-bar-fill" id="export-bar-fill"></div></div>
      <div class="export-result hidden" id="export-result">
        <span class="export-result-label">${icon('checkCircle')}Export complete</span>
        <code id="export-output-path"></code>
        <span class="export-result-meta" id="export-result-meta"></span>
        <div class="export-result-btns">
          <button type="button" class="btn btn-primary btn-sm" id="export-reveal">${icon('folder')}<span>Reveal in Folder</span></button>
          <button type="button" class="btn btn-ghost btn-sm" id="export-open-folder">${icon('folder')}<span>Open Exports Folder</span></button>
        </div>
      </div>
    </div>
    <div class="field-hint export-note">${icon('info')}<span>FFmpeg renders the timeline on your computer. Keep this window open until the progress bar finishes. Higher resolutions, 60 fps and Compact speed take longer; Fast keeps exports quick. Text, compound clips, Motion Tile and frame-rendered effects are rendered frame by frame in the browser first, so exports that contain them take a little longer.</span></div>`;

  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `
    <button type="button" class="btn btn-ghost btn-sm" id="export-folder-btn" title="Open the exports folder">${icon('folder')}<span>Open Exports Folder</span></button>
    <span class="sc-foot-spacer"></span>
    <button type="button" class="btn btn-ghost" id="export-close">Close</button>
    <button type="button" class="btn btn-primary" id="export-start">${icon('export')}<span>Export Video</span></button>`;

  const progressEl = $('#export-progress', wrap);
  const statusEl = $('#export-status-text', wrap);
  const percentEl = $('#export-percent', wrap);
  const fillEl = $('#export-bar-fill', wrap);
  const resultEl = $('#export-result', wrap);
  const pathEl = $('#export-output-path', wrap);
  const metaEl = $('#export-result-meta', wrap);
  const hintEl = $('#export-hint', wrap);
  const startBtn = $('#export-start', foot);
  let running = false;

  const readOptions = () => {
    const quality = $('#export-quality', wrap).value;
    const crf = Math.min(51, Math.max(0, Math.round(Number($('#export-crf', wrap).value) || 0)));
    return {
      resolution: $('#export-resolution', wrap).value,
      fps: Number($('#export-fps', wrap).value) || 30,
      quality,
      ...(quality === 'custom' ? { crf } : {}),
      speed: $('#export-speed', wrap).value,
      codec: $('#export-codec', wrap).value,
      audioBitrate: $('#export-audio-bitrate', wrap).value,
    };
  };

  const syncCrfField = () => {
    const custom = $('#export-quality', wrap).value === 'custom';
    $('#export-crf-field', wrap).classList.toggle('hidden', !custom);
  };
  const updateHint = () => {
    const o = readOptions();
    const qLabel = (QUALITIES.find(([v]) => v === o.quality) || ['', o.quality])[1].split(' · ')[0];
    const s = o.speed.charAt(0).toUpperCase() + o.speed.slice(1);
    const codec = o.codec === 'hevc' ? 'HEVC (H.265)' : 'H.264';
    hintEl.textContent = `${o.resolution} · ${o.fps} fps · ${codec} · ${qLabel} quality${o.quality === 'custom' ? ` (CRF ${o.crf})` : ''} · ${s} speed · AAC ${parseInt(o.audioBitrate, 10)} kbps`;
  };
  ['#export-resolution', '#export-fps', '#export-quality', '#export-speed', '#export-codec', '#export-audio-bitrate', '#export-crf']
    .forEach((sel) => $(sel, wrap).addEventListener('change', updateHint));
  $('#export-crf', wrap).addEventListener('input', updateHint);
  $('#export-quality', wrap).addEventListener('change', syncCrfField);
  syncCrfField();
  updateHint();

  const openExports = () => openDataFolder('exports');
  $('#export-folder-btn', foot).addEventListener('click', openExports);
  $('#export-open-folder', wrap).addEventListener('click', openExports);
  $('#export-close', foot).addEventListener('click', () => closeModal());

  const setProgress = (p, message) => {
    const pct = Math.round(Math.max(0, Math.min(1, Number(p) || 0)) * 100);
    progressEl.classList.remove('hidden');
    fillEl.style.width = `${pct}%`;
    percentEl.textContent = `${pct}%`;
    if (message) statusEl.textContent = message;
  };

  const jobFailed = (message) => {
    running = false;
    startBtn.disabled = false;
    startBtn.innerHTML = `${icon('export')}<span>Try Again</span>`;
    statusEl.classList.add('is-error');
    setProgress(0, `Export failed: ${message}`);
  };

  const jobCancelled = () => {
    running = false;
    startBtn.disabled = false;
    startBtn.innerHTML = `${icon('export')}<span>Export Video</span>`;
    statusEl.classList.remove('is-error');
    progressEl.classList.add('hidden');
    fillEl.style.width = '0%';
  };

  const handleUpdate = (ev) => {
    if (ev.state === 'running') {
      const base = Number(ev.progressBase) || 0;
      setProgress(base + (Number(ev.job.progress) || 0) * (1 - base), ev.job.message || 'Rendering…');
      return;
    }
    if (ev.state === 'done') {
      running = false;
      startBtn.disabled = false;
      startBtn.innerHTML = `${icon('export')}<span>Export Again</span>`;
      setProgress(1, 'Export complete');
      resultEl.classList.remove('hidden');
      pathEl.textContent = ev.job.output || '';
      const bits = [];
      if (ev.job.size) bits.push(fmtBytes(ev.job.size));
      bits.push(`${ev.options.resolution} · ${ev.options.fps} fps`);
      bits.push(ev.options.codec === 'hevc' ? 'H.265' : 'H.264');
      metaEl.textContent = bits.join(' · ');
      return;
    }
    jobFailed(ev.message);
  };

  const beginExportingUi = () => {
    running = true;
    resultEl.classList.add('hidden');
    statusEl.classList.remove('is-error');
    startBtn.disabled = true;
    startBtn.innerHTML = `<span class="spinner spinner-sm"></span><span>Exporting…</span>`;
  };

  startBtn.addEventListener('click', async () => {
    if (running) return;
    if (dur <= 0.02) { toast('Add at least one clip to the timeline before exporting.', 'info'); return; }
    const options = readOptions();
    const outputPath = $('#export-path', wrap).value.trim();
    beginExportingUi();
    setProgress(0.01, 'Preparing export…');
    const ctl = new AbortController();
    prerenderCtl = ctl;
    try {
      // Text, compound clips, Motion Tile and canvas-only effects are rendered
      // frame by frame in the browser at the export size first. Closing the
      // dialog during this phase aborts it and removes the uploaded frames.
      const pre = await prerenderClipsForExport({
        project,
        resolution: options.resolution,
        fps: options.fps,
        onProgress: (p, msg) => setProgress(0.01 + p * 0.39, msg),
        signal: ctl.signal,
      });
      if (prerenderCtl === ctl) prerenderCtl = null;
      if (ctl.signal.aborted) { jobCancelled(); return; }
      const progressBase = pre ? 0.4 : 0;
      if (pre) setProgress(0.4, 'Encoding video with FFmpeg…');
      const body = { project, options: { ...options, ...(pre ? { prerender: pre } : {}), ...(outputPath ? { path: outputPath } : {}) } };
      const res = await api('/api/export/video', { method: 'POST', body });
      if (!res || !res.jobId) throw new Error('Export service did not return a job id.');
      savePrefs(options);
      activeJob = { jobId: res.jobId, options, progressBase };
      onUpdate = handleUpdate;
      pollActive();
    } catch (err) {
      if (prerenderCtl === ctl) prerenderCtl = null;
      if (ctl.signal.aborted) { jobCancelled(); return; }
      jobFailed(err.message);
      toast(`Export failed: ${err.message}`, 'error', 5000);
    }
  });

  $('#export-reveal', wrap).addEventListener('click', async () => {
    const path = pathEl.textContent;
    if (!path) return;
    try {
      await api('/api/export/reveal', { method: 'POST', body: { path } });
    } catch (err) {
      toast(`Could not reveal export: ${err.message}`, 'error');
    }
  });

  openModal({
    title: 'Export Video', iconName: 'export',
    subtitle: 'Render your timeline to an MP4 with FFmpeg',
    width: 570, content: wrap, footer: foot,
    onClose: () => {
      if (onUpdate === handleUpdate) onUpdate = null;
      // Closing during the browser frame-rendering phase stops it so a
      // reopened dialog starts clean (the FFmpeg job itself keeps running).
      if (prerenderCtl) {
        const ctl = prerenderCtl;
        prerenderCtl = null;
        ctl.abort();
      }
    },
  });

  // Reopened while a job is still rendering: pick the job back up.
  if (activeJob) {
    onUpdate = handleUpdate;
    beginExportingUi();
    setProgress(0.01, 'Rendering…');
    clearTimeout(pollTimer);
    pollTimer = 0;
    pollActive();
  }
}
