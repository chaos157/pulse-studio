// Media downloader: paste a YouTube or TikTok link, pick a format and quality,
// and save the file straight into the Media Pool.
import { $, icon, escapeHtml, toast, api, fmtClock } from './util.js';
import { refreshMedia } from './state.js';
import { setLeftTab } from './library.js';
import { isModalOpen } from './modals.js';

const VIDEO_FORMATS = [
  ['mp4', 'MP4', 'Video'],
  ['mkv', 'MKV', 'Video'],
  ['webm', 'WebM', 'Video'],
  ['mov', 'MOV', 'Video'],
];
const AUDIO_FORMATS = [
  ['mp3', 'MP3', 'Audio'],
  ['m4a', 'M4A', 'Audio'],
  ['aac', 'AAC', 'Audio'],
  ['alac', 'ALAC', 'Audio'],
  ['flac', 'FLAC', 'Audio'],
  ['wav', 'WAV', 'Audio'],
  ['opus', 'OPUS', 'Audio'],
  ['vorbis', 'OGG Vorbis', 'Audio'],
];
const STD_VIDEO_QUALITIES = [2160, 1440, 1080, 720, 480, 360, 240, 144];
const STD_AUDIO_QUALITIES = [320, 256, 192, 160, 128, 96, 64, 48];

let panel = null;
let btn = null;
let info = null;
let infoUrl = '';
let busy = false;
let jobId = '';
let pollTimer = 0;

function isAudioFormat(format) {
  return AUDIO_FORMATS.some(([id]) => id === format);
}

function el(id) {
  return panel ? panel.querySelector(id) : null;
}

function currentUrl() {
  const input = el('#dl-url');
  return input ? input.value.trim() : '';
}

function setMsg(text, tone) {
  const msg = el('#dl-msg');
  if (!msg) return;
  msg.textContent = text || '';
  msg.classList.toggle('is-error', tone === 'error');
  msg.classList.toggle('is-ok', tone === 'ok');
}

function setBusy(on) {
  busy = on;
  for (const sel of ['#dl-check', '#dl-go', '#dl-url', '#dl-format', '#dl-quality']) {
    const node = el(sel);
    if (node) node.disabled = on;
  }
  const go = el('#dl-go');
  if (go) go.classList.toggle('is-busy', on);
}

function showProgress(visible) {
  const box = el('#dl-progress');
  if (box) box.classList.toggle('hidden', !visible);
  if (!visible) setProgress(0, '');
}

function setProgress(pct, text) {
  const fill = el('#dl-bar-fill');
  const label = el('#dl-progress-text');
  const value = Math.max(0, Math.min(100, Number(pct) || 0));
  if (fill) fill.style.width = `${value}%`;
  if (label) label.textContent = text || '';
}

function formatOptionsHtml() {
  const group = (label, list) => `<optgroup label="${label}">${list
    .map(([id, name]) => `<option value="${id}">${escapeHtml(name)}</option>`)
    .join('')}</optgroup>`;
  return group('Video', VIDEO_FORMATS) + group('Audio', AUDIO_FORMATS);
}

function qualityOptions() {
  const fmt = el('#dl-format') ? el('#dl-format').value : 'mp4';
  const audio = isAudioFormat(fmt);
  const options = [{ value: 'best', label: audio ? 'Best available audio' : 'Best available' }];
  const hasInfo = info && infoUrl === currentUrl();
  if (hasInfo && audio && Array.isArray(info.audioQualities) && info.audioQualities.length) {
    for (const q of info.audioQualities) {
      options.push({ value: String(q.abr), label: `Up to ${q.abr} kbps` });
    }
    return options;
  }
  if (hasInfo && !audio && Array.isArray(info.videoQualities) && info.videoQualities.length) {
    for (const q of info.videoQualities) {
      const fps = q.fps && q.fps >= 50 ? ` · ${q.fps} fps` : '';
      options.push({ value: String(q.height), label: `${q.height}p${fps}` });
    }
    return options;
  }
  const list = audio ? STD_AUDIO_QUALITIES : STD_VIDEO_QUALITIES;
  for (const n of list) {
    options.push({ value: String(n), label: audio ? `Up to ${n} kbps` : `${n}p` });
  }
  return options;
}

function populateQuality() {
  const sel = el('#dl-quality');
  if (!sel) return;
  const previous = sel.value;
  const options = qualityOptions();
  sel.innerHTML = options
    .map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`)
    .join('');
  if (options.some((o) => o.value === previous)) sel.value = previous;
}

function renderInfo() {
  const box = el('#dl-info');
  const title = el('#dl-info-title');
  const meta = el('#dl-info-meta');
  if (!box || !title || !meta) return;
  if (!info) {
    box.classList.add('hidden');
    title.textContent = '';
    meta.textContent = '';
    return;
  }
  box.classList.remove('hidden');
  title.textContent = info.title || 'Untitled';
  const parts = [info.site || 'Video'];
  if (info.duration > 0) parts.push(fmtClock(info.duration));
  if (info.uploader) parts.push(info.uploader);
  meta.textContent = parts.join(' · ');
}

function buildPanel() {
  if (!panel) return;
  panel.innerHTML = `
    <div class="dl-head">
      <span class="dl-title">${icon('download')}Media downloader</span>
      <button type="button" class="icon-btn dl-close" id="dl-close" aria-label="Close media downloader" title="Close">${icon('close')}</button>
    </div>
    <p class="dl-hint">Paste a YouTube or TikTok link. Pulse Studio downloads it and adds the file to your Media Pool.</p>
    <div class="dl-field">
      <label class="dl-label" for="dl-url">Link</label>
      <div class="dl-url-row">
        <input class="dl-input" id="dl-url" type="url" inputmode="url" placeholder="https://www.youtube.com/watch?v=… or https://www.tiktok.com/@…/video/…" spellcheck="false" autocomplete="off" aria-label="YouTube or TikTok link">
        <button type="button" class="btn btn-ghost btn-sm" id="dl-check" title="Read the link and list every available quality">Check link</button>
      </div>
    </div>
    <div class="dl-info hidden" id="dl-info">
      <strong class="dl-info-title" id="dl-info-title"></strong>
      <span class="dl-info-meta" id="dl-info-meta"></span>
    </div>
    <div class="dl-options">
      <label class="dl-field">
        <span class="dl-label">Format</span>
        <select class="dl-select" id="dl-format" aria-label="Download format">${formatOptionsHtml()}</select>
      </label>
      <label class="dl-field">
        <span class="dl-label">Quality</span>
        <select class="dl-select" id="dl-quality" aria-label="Download quality"></select>
      </label>
    </div>
    <div class="dl-progress hidden" id="dl-progress">
      <div class="dl-bar"><span id="dl-bar-fill"></span></div>
      <span class="dl-progress-text" id="dl-progress-text"></span>
    </div>
    <p class="dl-msg" id="dl-msg" role="status" aria-live="polite"></p>
    <button type="button" class="btn btn-primary dl-go" id="dl-go">${icon('download')}<span>Download to Media Pool</span></button>
  `;
  populateQuality();

  const input = el('#dl-url');
  const format = el('#dl-format');
  const check = el('#dl-check');
  const go = el('#dl-go');
  const close = el('#dl-close');

  if (format) {
    format.addEventListener('change', () => {
      populateQuality();
      const audio = isAudioFormat(format.value);
      setMsg(audio ? 'Audio format selected. The file is saved as audio only.' : '', '');
    });
  }
  if (check) check.addEventListener('click', () => { checkLink(); });
  if (go) go.addEventListener('click', () => { startDownload(); });
  if (close) close.addEventListener('click', () => { togglePanel(false); });
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        checkLink();
      }
    });
    input.addEventListener('input', () => {
      if (!jobId) showProgress(false);
      setMsg('', '');
      if (info && infoUrl !== input.value.trim()) {
        info = null;
        infoUrl = '';
        renderInfo();
        populateQuality();
      }
    });
  }
}

function togglePanel(force) {
  if (!panel || !btn) return;
  const show = force === undefined ? panel.classList.contains('hidden') : Boolean(force);
  panel.classList.toggle('hidden', !show);
  btn.setAttribute('aria-expanded', show ? 'true' : 'false');
  btn.classList.toggle('is-active', show);
  if (show) {
    const input = el('#dl-url');
    if (input && !input.value) setTimeout(() => input.focus(), 30);
  }
}

async function checkLink() {
  if (busy) return null;
  const url = currentUrl();
  if (!url) {
    setMsg('Paste a YouTube or TikTok link first.', 'error');
    const input = el('#dl-url');
    if (input) input.focus();
    return null;
  }
  setBusy(true);
  setMsg('Reading the link… The downloader tool is fetched once on first use.', '');
  try {
    const res = await api('/api/downloader/info', { method: 'POST', body: { url } });
    info = res.info;
    infoUrl = url;
    renderInfo();
    populateQuality();
    const v = (info.videoQualities || []).length;
    const a = (info.audioQualities || []).length;
    const found = [v ? `${v} video ${v === 1 ? 'quality' : 'qualities'}` : '', a ? `${a} audio ${a === 1 ? 'quality' : 'qualities'}` : '']
      .filter(Boolean)
      .join(' and ');
    setMsg(found ? `Link ready. Found ${found}.` : 'Link ready. Pick a format and quality, then download.', 'ok');
    return info;
  } catch (err) {
    info = null;
    infoUrl = '';
    renderInfo();
    populateQuality();
    setMsg(err.message || 'The link could not be read.', 'error');
    return null;
  } finally {
    setBusy(false);
  }
}

async function startDownload() {
  if (busy || jobId) return;
  const url = currentUrl();
  if (!url) {
    setMsg('Paste a YouTube or TikTok link first.', 'error');
    const input = el('#dl-url');
    if (input) input.focus();
    return;
  }
  if (!info || infoUrl !== url) {
    const got = await checkLink();
    if (!got) return;
  }
  const format = el('#dl-format') ? el('#dl-format').value : 'mp4';
  const quality = el('#dl-quality') ? el('#dl-quality').value : 'best';
  setBusy(true);
  showProgress(true);
  setProgress(0, 'Starting download…');
  setMsg('Starting download…', '');
  try {
    const res = await api('/api/downloader/start', {
      method: 'POST',
      body: { url, format, quality, title: info ? info.title : '' },
    });
    jobId = res.jobId;
    poll();
  } catch (err) {
    setBusy(false);
    showProgress(false);
    setMsg(err.message || 'The download could not start.', 'error');
    toast(`Download could not start: ${err.message || 'unknown error'}`, 'error', 5000);
  }
}

async function poll() {
  clearTimeout(pollTimer);
  if (!jobId) return;
  let job;
  try {
    const res = await api(`/api/downloader/status/${encodeURIComponent(jobId)}`);
    job = res.job;
  } catch (err) {
    jobId = '';
    setBusy(false);
    setProgress(0, '');
    setMsg(err.message || 'Lost contact with the downloader.', 'error');
    return;
  }
  if (!job) {
    jobId = '';
    setBusy(false);
    setMsg('The download job disappeared.', 'error');
    return;
  }
  if (job.state === 'done') {
    jobId = '';
    setBusy(false);
    setProgress(100, 'Done');
    const name = job.asset ? job.asset.name : (job.title || 'File');
    setMsg(`Added “${name}” to the Media Pool.`, 'ok');
    const input = el('#dl-url');
    if (input) input.value = '';
    info = null;
    infoUrl = '';
    renderInfo();
    populateQuality();
    try {
      await refreshMedia();
    } catch (_) {
      /* the toast below still tells the user the file was saved */
    }
    setLeftTab('media');
    toast(`Downloaded “${name}” — added to Media Pool`, 'success');
    return;
  }
  if (job.state === 'error') {
    jobId = '';
    setBusy(false);
    setProgress(0, '');
    setMsg(job.error || 'Download failed.', 'error');
    toast(`Download failed: ${job.error || 'unknown error'}`, 'error', 6500);
    return;
  }
  const pct = Math.max(0, Math.min(100, Number(job.progress) || 0));
  setProgress(pct, `${job.stage || 'Downloading…'}${pct > 0 ? ` · ${pct.toFixed(0)}%` : ''}`);
  setMsg(job.stage || 'Downloading…', '');
  pollTimer = setTimeout(poll, 500);
}

export function initDownloader() {
  btn = $('#top-downloader');
  panel = $('#downloader-panel');
  if (!btn || !panel) return;
  btn.innerHTML = `${icon('download')}<span class="top-btn-label">Download</span>`;
  buildPanel();

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePanel();
  });
  document.addEventListener('click', (e) => {
    if (panel.classList.contains('hidden')) return;
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('#downloader-wrap')) return;
    togglePanel(false);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (panel.classList.contains('hidden') || isModalOpen()) return;
    togglePanel(false);
    btn.focus();
  });
}
