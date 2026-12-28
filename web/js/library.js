// Left-side library: Media pool, Effects (with saved presets), Transitions,
// Animations and Text presets. Cards use live previews on random stock pictures.
import { $, $$, clamp, escapeHtml, round, fmtDur, icon, emit, on, toast, pickFile } from './util.js';
import {
  state, getSelectedClip, getAsset, addAssetToTimeline, replaceClipMedia, deleteMediaAsset,
  importMediaPick, importMediaFiles, addEffectToClip, applySavedPreset, deletePreset,
  exportPresetsLibrary, importPresetsLibrary, openDataFolder, addTextClip, setClipTransition,
  addAnimationToSelected, selectClip, getClip,
  createMediaFolder, deleteMediaFolder, assignAssetsToFolder, importMediaFolderPick, setMediaFolder,
  listMediaFolders, cleanFolderName,
} from './state.js';
import { openModal, closeModal } from './modals.js';
import { showContextMenu } from './context-menu.js';
import { EFFECTS, EFFECT_CATEGORIES, effectById } from './effects.js';
import { TRANSITIONS, TRANSITION_CATEGORIES } from './transitions.js';
import { ANIMATIONS, ANIMATION_CATEGORIES } from './animations.js';
import {
  renderEffectCard, renderTransitionCard, renderAnimationCard, suggestedAnimationTime,
} from './renderer.js';
import { stockImage, registerCardTicker } from './preview.js';

const TABS = [
  { id: 'media', label: 'Media', icon: 'media' },
  { id: 'effects', label: 'Effects', icon: 'effects' },
  { id: 'transitions', label: 'Transitions', icon: 'transitions' },
  { id: 'animations', label: 'Animations', icon: 'animations' },
  { id: 'text', label: 'Text', icon: 'text' },
];

const libState = {
  mediaFilter: 'all', mediaQuery: '',
  fxCat: 'all', fxQuery: '',
  transCat: 'all', transQuery: '',
  animCat: 'all', animQuery: '',
  textQuery: '',
};

let paneCleanup = null;
const intersectionObserver = ('IntersectionObserver' in window) ? new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (entry.isIntersecting) {
      const fn = entry.target.__onVisible;
      if (fn) { fn(); }
      intersectionObserver.unobserve(entry.target);
    }
  }
}, { rootMargin: '160px' }) : null;

const tickerFns = [];
let tickerUnregister = null;

function addTickerFn(fn) {
  tickerFns.push(fn);
  if (!tickerUnregister) {
    tickerUnregister = registerCardTicker((now) => {
      for (const f of tickerFns) {
        try { f(now); } catch (err) { console.warn('Library card preview failed', err); }
      }
    });
  }
}
function cleanupCards() {
  if (paneCleanup) { try { paneCleanup(); } catch (_) { /* ignore */ } paneCleanup = null; }
  tickerFns.length = 0;
  gridTickers = [];
  if (intersectionObserver) intersectionObserver.disconnect();
  if (tickerUnregister) { tickerUnregister(); tickerUnregister = null; }
}

function observeCard(el, fn) {
  if (intersectionObserver) {
    el.__onVisible = fn;
    intersectionObserver.observe(el);
  } else {
    requestAnimationFrame(fn);
  }
}

function stockPool() {
  const base = (state.stock && state.stock.length ? state.stock.slice() : ['mountain', 'neon', 'desert', 'ocean', 'forest']);
  for (let i = base.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [base[i], base[j]] = [base[j], base[i]];
  }
  return base;
}

function palette(i) {
  const palettes = [
    ['#ff8a5b', '#b83280'], ['#38bdf8', '#6d28d9'], ['#34d399', '#0f766e'],
    ['#fbbf24', '#b45309'], ['#f472b6', '#7c3aed'], ['#60a5fa', '#0ea5e9'],
  ];
  return palettes[i % palettes.length];
}

/* ---------------- Target helpers ---------------- */

function selectedOrUnderPlayhead(pred) {
  if (!state.project) return null;
  const sel = getSelectedClip();
  if (sel && pred(sel)) return sel;
  const t = state.playhead;
  const order = ['main', 'overlay', 'text', 'adjustment', 'audio'];
  for (const kind of order) {
    for (const track of state.project.tracks) {
      if (track.kind !== kind) continue;
      const c = track.clips.find((x) => t >= x.start - 0.001 && t < x.start + x.duration - 0.001);
      if (c && pred(c)) return c;
    }
  }
  return null;
}

function visualEffectTarget() {
  return selectedOrUnderPlayhead((c) => c.kind !== 'audio');
}

function transitionTarget() {
  const sel = getSelectedClip();
  if (sel && (sel.kind === 'video' || sel.kind === 'image')) return sel;
  return selectedOrUnderPlayhead((c) => c.kind === 'video' || c.kind === 'image');
}

function animationTarget() {
  return selectedOrUnderPlayhead(() => true);
}

/* ---------------- Search / chips helpers ---------------- */

function makeSearchBox(placeholder, value, onInput) {
  const wrap = document.createElement('div');
  wrap.className = 'lib-search';
  wrap.innerHTML = `<span class="lib-search-ic">${icon('search')}</span><input type="text" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}" spellcheck="false" autocomplete="off" aria-label="${escapeHtml(placeholder)}"><button type="button" class="lib-search-clear ${value ? '' : 'hidden'}" title="Clear search" aria-label="Clear search">${icon('close')}</button>`;
  const input = wrap.querySelector('input');
  const clear = wrap.querySelector('.lib-search-clear');
  const fire = () => {
    clear.classList.toggle('hidden', !input.value);
    onInput(input.value);
  };
  input.addEventListener('input', fire);
  clear.addEventListener('click', () => { input.value = ''; fire(); input.focus(); });
  return wrap;
}

function makeChips(categories, activeId, onPick) {
  const row = document.createElement('div');
  row.className = 'lib-chips';
  row.dataset.scrollable = '1';
  row.title = 'Scroll sideways with the mouse wheel, trackpad, Shift + wheel or the scrollbar below';
  let activeBtn = null;
  for (const c of categories) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `chip ${c.id === activeId ? 'active' : ''}`;
    b.dataset.id = c.id;
    b.innerHTML = `${c.icon ? icon(c.icon) : ''}<span>${escapeHtml(c.label)}</span>${c.count !== undefined ? `<span class="chip-count">${c.count}</span>` : ''}`;
    b.addEventListener('click', () => {
      for (const other of $$('.chip', row)) other.classList.toggle('active', other === b);
      onPick(c.id);
    });
    row.appendChild(b);
    if (c.id === activeId) activeBtn = b;
  }
  // Vertical mouse wheel scrolls the chip strip sideways so every category
  // (All Effects, AE Classics, Sapphire Inspired, …) can be reached.
  row.addEventListener('wheel', (e) => {
    if (row.scrollWidth <= row.clientWidth + 1) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      row.scrollLeft += e.deltaY;
    }
  }, { passive: false });
  // Click-drag on empty chip strip area also scrolls it.
  row.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.chip')) return;
    const startX = e.clientX, startScroll = row.scrollLeft;
    row.classList.add('is-dragging');
    const onMove = (ev) => { row.scrollLeft = startScroll - (ev.clientX - startX); };
    const onUp = () => {
      row.classList.remove('is-dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  if (activeBtn) {
    requestAnimationFrame(() => {
      if (!row.isConnected) return;
      const left = activeBtn.offsetLeft - row.offsetLeft;
      const right = left + activeBtn.offsetWidth;
      if (left < row.scrollLeft || right > row.scrollLeft + row.clientWidth) {
        row.scrollLeft = Math.max(0, left - Math.max(8, (row.clientWidth - activeBtn.offsetWidth) / 2));
      }
    });
  }
  return row;
}

function paneShell(root, opts = {}) {
  root.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'lib-head';
  const body = document.createElement('div');
  body.className = 'lib-scroll';
  root.appendChild(head);
  root.appendChild(body);
  if (opts.searchPlaceholder !== undefined) {
    const search = makeSearchBox(opts.searchPlaceholder, opts.searchValue || '', opts.onSearch || (() => {}));
    head.appendChild(search);
  }
  if (opts.categories) {
    head.appendChild(makeChips(opts.categories, opts.activeCat, opts.onCat || (() => {})));
  }
  return { head, body };
}

/* ---------------- Media pool ---------------- */

function audioBars(seed, count = 26) {
  let h = 0;
  for (let i = 0; i < String(seed).length; i++) h = (h * 31 + String(seed).charCodeAt(i)) >>> 0;
  const bars = [];
  for (let i = 0; i < count; i++) {
    h = (h * 1664525 + 1013904223) >>> 0;
    const env = Math.sin((i / (count - 1)) * Math.PI) * 0.65 + 0.35;
    bars.push(Math.round((0.22 + ((h >>> 8) % 1000) / 1000 * 0.78) * env * 100));
  }
  return bars;
}

function mediaCard(asset, idx) {
  const card = document.createElement('div');
  card.className = 'media-card';
  card.dataset.id = asset.id;
  card.dataset.kind = asset.kind;
  card.draggable = true;
  card.tabIndex = 0;
  card.title = `${asset.name}\nClick to add at playhead`;
  const [c1, c2] = palette(idx);
  const kindLabel = asset.kind === 'video' ? 'Video' : asset.kind === 'image' ? 'Image' : 'Audio';
  const meta = asset.kind === 'image'
    ? `${asset.width || '?'}×${asset.height || '?'}`
    : asset.kind === 'video'
      ? `${(asset.width && asset.height) ? `${asset.width}×${asset.height} · ` : ''}${fmtDur(asset.duration || 0)}`
      : fmtDur(asset.duration || 0);
  const canDelete = !asset.demo && !String(asset.id).startsWith('stock-') && !String(asset.id).startsWith('demo-');
  let thumb = '';
  if (asset.kind === 'audio') {
    thumb = `<div class="media-thumb media-thumb-audio" style="--g1:${c1};--g2:${c2}"><div class="wave-bars">${audioBars(asset.id).map((h) => `<span style="height:${h}%"></span>`).join('')}</div><span class="media-kind-ic">${icon('audio')}</span></div>`;
  } else if (asset.kind === 'image') {
    thumb = `<div class="media-thumb" style="--g1:${c1};--g2:${c2}"><img src="/api/media/file/${encodeURIComponent(asset.id)}" alt="" loading="lazy" draggable="false"><span class="media-kind-ic">${icon('media')}</span></div>`;
  } else {
    thumb = `<div class="media-thumb" style="--g1:${c1};--g2:${c2}"><img src="/api/media/thumb/${encodeURIComponent(asset.id)}" alt="" loading="lazy" draggable="false"><span class="media-kind-ic">${icon('media')}</span></div>`;
  }
  card.innerHTML = `
    ${thumb}
    <span class="media-badge">${kindLabel}${asset.kind === 'image' ? '' : ` · ${fmtDur(asset.duration || 0)}`}</span>
    <div class="media-actions">
      <button type="button" class="media-btn media-btn-add" title="Add to timeline at playhead">${icon('plus')}</button>
      <button type="button" class="media-btn media-btn-replace" title="Replace selected clip with this media">${icon('replace')}</button>
      ${canDelete ? `<button type="button" class="media-btn media-btn-del" title="Remove from media pool">${icon('trash')}</button>` : ''}
    </div>
    <div class="media-info"><span class="media-name" title="${escapeHtml(asset.name)}">${escapeHtml(asset.name)}</span><span class="media-meta">${escapeHtml(meta)}${asset.folder ? ` · <span class="media-folder-mini" title="Folder: ${escapeHtml(asset.folder)}">${icon('folder')}${escapeHtml(asset.folder)}</span>` : ''}</span></div>`;

  const add = () => { addAssetToTimeline(asset.id); toast(`“${asset.name}” added to the timeline`, 'success', 2000); };
  card.addEventListener('click', (e) => {
    if (e.target.closest('.media-btn')) return;
    add();
  });
  card.addEventListener('keydown', (e) => {
    if (e.target !== card) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(); }
  });
  card.querySelector('.media-btn-add').addEventListener('click', (e) => { e.stopPropagation(); add(); });
  card.querySelector('.media-btn-replace').addEventListener('click', (e) => {
    e.stopPropagation();
    const sel = getSelectedClip();
    if (!sel) { toast('Select a clip on the timeline to replace its media.', 'info'); return; }
    replaceClipMedia(sel.id, asset.id);
  });
  const del = card.querySelector('.media-btn-del');
  if (del) del.addEventListener('click', async (e) => { e.stopPropagation(); await deleteMediaAsset(asset.id); });
  card.addEventListener('dragstart', (e) => {
    try {
      e.dataTransfer.setData('application/x-cutflow-asset', asset.id);
      e.dataTransfer.setData('text/plain', asset.id);
      e.dataTransfer.effectAllowed = 'copy';
    } catch (_) { /* ignore */ }
  });
  card.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    const items = [
      { heading: asset.name },
      { label: 'Add to Timeline at Playhead', icon: 'plus', onClick: add },
      { label: 'Move to Folder…', icon: 'folder', onClick: () => openMoveFolderModal(asset) },
    ];
    if (asset.folder) items.push({ label: 'Remove from Folder', icon: 'close', onClick: () => assignAssetsToFolder([asset.id], '') });
    if (canDelete) { items.push({ separator: true }); items.push({ label: 'Remove from Media Pool', icon: 'trash', danger: true, onClick: () => deleteMediaAsset(asset.id) }); }
    showContextMenu(e.clientX, e.clientY, items);
  });
  return card;
}

/* ---------------- Media folder dialogs ---------------- */

function openNewFolderModal(parent = '') {
  const base = cleanFolderName(parent || '');
  const wrap = document.createElement('div');
  wrap.className = 'form-stack mf-form';
  wrap.innerHTML = `<label class="field-label" for="mf-name">Folder name</label>
    <input id="mf-name" class="text-input" type="text" maxlength="60" spellcheck="false" placeholder="e.g. B-Roll or Music/Beats" value="">
    <div class="mf-hint">${icon('info')}<span>${base ? `Created inside <code>${escapeHtml(base)}</code>. Use <code>/</code> to nest folders, e.g. <code>Music/Beats</code>.` : 'Use <code>/</code> to nest folders, e.g. <code>Music/Beats</code>. Empty folders are saved in your settings.'}</span></div>`;
  const input = wrap.querySelector('#mf-name');
  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `<button type="button" class="btn btn-ghost" id="mf-cancel">Cancel</button><button type="button" class="btn btn-primary" id="mf-create">${icon('folder')}<span>Create Folder</span></button>`;
  const create = async () => {
    const typed = cleanFolderName(input.value);
    if (!typed) { toast('Type a folder name first.', 'info'); input.focus(); return; }
    const parts = typed.split('/');
    const first = parts.shift();
    const full = cleanFolderName([base, first, ...parts].filter(Boolean).join('/'));
    if (!full) { toast('That folder name is not valid.', 'error'); return; }
    if (listMediaFolders().includes(full)) { toast(`Folder “${full}” already exists.`, 'info'); return; }
    const created = await createMediaFolder(full);
    if (created) { setMediaFolder(created); closeModal(); }
  };
  foot.querySelector('#mf-cancel').addEventListener('click', () => closeModal());
  foot.querySelector('#mf-create').addEventListener('click', create);
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); create(); } });
  openModal({ title: 'New Media Folder', iconName: 'folder', width: 440, subtitle: 'Organize the media pool into folders.', content: wrap, footer: foot });
  requestAnimationFrame(() => input.focus());
}

function openMoveFolderModal(asset) {
  if (!asset) return;
  const folders = listMediaFolders();
  const wrap = document.createElement('div');
  wrap.className = 'form-stack mf-form';
  wrap.innerHTML = `<label class="field-label" for="mf-move-input">Destination folder for “${escapeHtml(asset.name)}”</label>
    <input id="mf-move-input" class="text-input" type="text" maxlength="60" spellcheck="false" list="mf-move-list" value="${escapeHtml(asset.folder || '')}" placeholder="Leave empty for All Media">
    <datalist id="mf-move-list">${folders.map((f) => `<option value="${escapeHtml(f)}"></option>`).join('')}</datalist>
    <div class="mf-hint">${icon('info')}<span>Pick an existing folder or type a new name (use <code>/</code> to nest, e.g. <code>B-Roll/Drone</code>). Leave empty to move it back to All Media.</span></div>`;
  const input = wrap.querySelector('#mf-move-input');
  const foot = document.createElement('div');
  foot.className = 'modal-actions';
  foot.innerHTML = `<button type="button" class="btn btn-ghost" id="mf-move-cancel">Cancel</button><button type="button" class="btn btn-primary" id="mf-move-go">${icon('folder')}<span>Move Here</span></button>`;
  const go = async () => {
    const folder = cleanFolderName(input.value);
    const ok = await assignAssetsToFolder([asset.id], folder);
    if (ok) closeModal();
  };
  foot.querySelector('#mf-move-cancel').addEventListener('click', () => closeModal());
  foot.querySelector('#mf-move-go').addEventListener('click', go);
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); go(); } });
  openModal({ title: 'Move to Folder', iconName: 'folder', width: 460, content: wrap, footer: foot });
  requestAnimationFrame(() => { input.focus(); input.select(); });
}

function renderMediaPane(root) {
  cleanupCards();
  const filters = [
    { id: 'all', label: 'All' }, { id: 'video', label: 'Video' }, { id: 'image', label: 'Image' }, { id: 'audio', label: 'Audio' },
  ];
  const { head, body } = paneShell(root, {
    searchPlaceholder: 'Search media pool…', searchValue: libState.mediaQuery,
    onSearch: (v) => { libState.mediaQuery = v; drawGrid(); },
  });

  const actions = document.createElement('div');
  actions.className = 'lib-actions';
  actions.className = 'lib-actions media-actions-row';
  actions.innerHTML = `
    <button type="button" class="btn btn-primary btn-sm" id="media-import-btn" title="Choose files from your computer (imports copies into the Pulse Studio media folder)">${icon('plus')}<span>Import Media</span></button>
    <button type="button" class="btn btn-ghost btn-sm" id="media-upload-btn" title="Upload files directly into the media pool">${icon('upload')}<span>Upload</span></button>
    <button type="button" class="btn btn-ghost btn-sm" id="media-folder-import-btn" title="Choose a folder on your computer — its files and subfolders are imported into the media pool as folders">${icon('folder')}<span>Import Folder</span></button>
    <button type="button" class="btn btn-ghost btn-sm" id="media-folder-new-btn" title="Create a new folder in the media pool">${icon('folder')}<span>New Folder</span></button>`;
  head.appendChild(actions);
  actions.querySelector('#media-import-btn').addEventListener('click', () => importMediaPick());
  actions.querySelector('#media-upload-btn').addEventListener('click', async () => {
    const files = await pickFile('video/*,image/*,audio/*,.mp4,.mov,.mkv,.webm,.m4v,.avi,.jpg,.jpeg,.png,.webp,.gif,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac', true);
    if (files && files.length) await importMediaFiles(files);
  });
  actions.querySelector('#media-folder-import-btn').addEventListener('click', () => importMediaFolderPick());
  actions.querySelector('#media-folder-new-btn').addEventListener('click', () => { openNewFolderModal(state.mediaFolder || ''); });
  head.appendChild(makeChips(filters, libState.mediaFilter, (id) => { libState.mediaFilter = id; drawGrid(); }));

  const folderBar = document.createElement('div');
  folderBar.className = 'media-folders';
  folderBar.setAttribute('aria-label', 'Media folders');
  body.appendChild(folderBar);

  const info = document.createElement('div');
  info.className = 'lib-inline-hint';
  info.innerHTML = `${icon('info')}<span>Click media to add it at the playhead. Use <strong>${icon('replace')}</strong> on a card to replace the selected clip or audio. Drag media onto the timeline or onto a folder; right-click a card to move it.</span>`;
  body.appendChild(info);

  const grid = document.createElement('div');
  grid.className = 'media-grid';
  body.appendChild(grid);

  function drawFolders() {
    const folders = listMediaFolders();
    if (state.mediaFolder && !folders.includes(state.mediaFolder)) state.mediaFolder = '';
    folderBar.innerHTML = '';
    const rowFor = (folder, label, depth, count, isAll = false) => {
      const row = document.createElement('div');
      row.className = `media-folder-row${isAll ? ' is-all' : ''}${(state.mediaFolder || '') === folder ? ' active' : ''}`;
      row.dataset.folder = folder;
      row.style.setProperty('--depth', String(depth));
      row.innerHTML = `<button type="button" class="media-folder-pick" title="${isAll ? 'Show all media' : `Open folder ${escapeHtml(folder)} (${count} item${count === 1 ? '' : 's'})`}">
          <span class="media-folder-ic">${icon(isAll ? 'layers' : 'folder')}</span>
          <span class="media-folder-name">${escapeHtml(label)}</span>
          <span class="media-folder-count">${count}</span>
        </button>
        ${isAll ? '' : `<button type="button" class="media-folder-new-sub" title="New subfolder in ${escapeHtml(folder)}" aria-label="New subfolder in ${escapeHtml(folder)}">${icon('plus')}</button>
        <button type="button" class="media-folder-del" title="Delete folder (items move back to All Media)" aria-label="Delete folder ${escapeHtml(folder)}">${icon('close')}</button>`}`;
      row.querySelector('.media-folder-pick').addEventListener('click', () => {
        setMediaFolder(isAll ? '' : folder);
        drawFolders();
        drawGrid();
      });
      if (!isAll) {
        row.querySelector('.media-folder-new-sub').addEventListener('click', (e) => { e.stopPropagation(); openNewFolderModal(folder); });
        row.querySelector('.media-folder-del').addEventListener('click', async (e) => { e.stopPropagation(); await deleteMediaFolder(folder); });
        row.addEventListener('dragover', (e) => {
          const types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
          if (!types.includes('application/x-cutflow-asset')) return;
          e.preventDefault(); e.dataTransfer.dropEffect = 'move'; row.classList.add('drop-target');
        });
        row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
        row.addEventListener('drop', async (e) => {
          const types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
          if (!types.includes('application/x-cutflow-asset')) return;
          e.preventDefault(); e.stopPropagation();
          row.classList.remove('drop-target');
          const assetId = e.dataTransfer.getData('application/x-cutflow-asset') || '';
          if (assetId) await assignAssetsToFolder([assetId], folder);
        });
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault(); e.stopPropagation();
          showContextMenu(e.clientX, e.clientY, [
            { heading: `Folder · ${folder}` },
            { label: 'Open Folder', icon: 'folder', onClick: () => { setMediaFolder(folder); drawFolders(); drawGrid(); } },
            { label: 'New Subfolder…', icon: 'plus', onClick: () => openNewFolderModal(folder) },
            { separator: true },
            { label: 'Delete Folder', icon: 'trash', danger: true, onClick: () => deleteMediaFolder(folder) },
          ]);
        });
      }
      folderBar.appendChild(row);
    };
    rowFor('', 'All Media', 0, state.media.length, true);
    for (const f of folders) {
      const segs = f.split('/');
      const depth = segs.length - 1;
      const count = state.media.filter((a) => cleanFolderName(a.folder || '') === f).length;
      rowFor(f, segs[segs.length - 1], depth, count, false);
    }
  }

  function drawGrid() {
    const q = libState.mediaQuery.trim().toLowerCase();
    const activeFolder = state.mediaFolder || '';
    const list = state.media.filter((a) => {
      if (activeFolder && cleanFolderName(a.folder || '') !== activeFolder) return false;
      if (libState.mediaFilter !== 'all' && a.kind !== libState.mediaFilter) return false;
      if (q && !`${a.name} ${a.kind} ${a.folder || ''}`.toLowerCase().includes(q)) return false;
      return true;
    }).slice().sort((a, b) => {
      const order = { video: 0, image: 1, audio: 2 };
      return (order[a.kind] ?? 3) - (order[b.kind] ?? 3);
    });
    grid.innerHTML = '';
    if (!list.length) {
      if (activeFolder) {
        grid.innerHTML = `<div class="lib-empty">${icon('folder')}<strong>${q ? 'No matching media in this folder' : `“${escapeHtml(activeFolder)}” is empty`}</strong><span>${q ? 'Try another search.' : 'Drag media cards onto this folder in the list, or right-click a card and choose Move to Folder.'}</span></div>`;
      } else {
        grid.innerHTML = `<div class="lib-empty">${icon('media')}<strong>${q ? 'No matching media' : 'Your media pool is empty'}</strong><span>${q ? 'Try another search.' : 'Click Import Media, Import Folder, or drop video, image and audio files here.'}</span></div>`;
      }
      return;
    }
    list.forEach((asset, i) => grid.appendChild(mediaCard(asset, i)));
    syncMediaReplaceState();
  }

  // Drop files onto the media pane to upload them.
  root.ondragover = (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      root.classList.add('drop-active');
    }
  };
  root.ondragleave = (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('drop-active'); };
  root.ondrop = async (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    root.classList.remove('drop-active');
    await importMediaFiles(e.dataTransfer.files);
  };

  drawFolders();
  drawGrid();
}

function syncMediaReplaceState() {
  const pane = $('#left-pane');
  if (!pane) return;
  const sel = getSelectedClip();
  const canReplace = !!(sel && sel.kind !== 'text' && sel.kind !== 'adjustment');
  pane.classList.toggle('can-replace', canReplace);
}

/* ---------------- Text presets ---------------- */

const TEXT_CARDS = [
  { id: 'title', name: 'Bold Title', desc: 'Big centered headline', cls: 'tp-title', sample: 'YOUR TITLE' },
  { id: 'subtitle', name: 'Subtitle', desc: 'Clean supporting line', cls: 'tp-subtitle', sample: 'A short subtitle goes here' },
  { id: 'lower', name: 'Lower Third', desc: 'Name & role card', cls: 'tp-lower', sample: 'ALEX MORGAN\nTravel Filmmaker' },
  { id: 'caption', name: 'Caption Pop', desc: 'Highlighted caption', cls: 'tp-caption', sample: 'Wait for it…' },
  { id: 'neon', name: 'Neon Glow', desc: 'Wide glowing letters', cls: 'tp-neon', sample: 'NEON NIGHTS' },
  { id: 'quote', name: 'Quote Card', desc: 'Soft editorial serif', cls: 'tp-quote', sample: '“Collect moments,\nnot things.”' },
  { id: 'kinetic', name: 'Kinetic Edit', desc: 'Cinematic stacked lines with red accent words — add a Kinetic text animation', cls: 'tp-kinetic', sample: 'RICK YOU CAN\'T\nAND EXPECT\nTHE GOOD GUY' },
  { id: 'glow', name: 'Cinematic Glow', desc: 'Wide glowing quote for dark footage — add Bloom Glow or Glitch Phrase Swap', cls: 'tp-glow', sample: 'YOU AIN\'T GON\'\nFIGHT FOR \'EM' },
];

function renderTextPane(root) {
  cleanupCards();
  const { head, body } = paneShell(root, {
    searchPlaceholder: 'Search text styles…', searchValue: libState.textQuery,
    onSearch: (v) => { libState.textQuery = v; drawGrid(); },
  });
  const hint = document.createElement('div');
  hint.className = 'lib-inline-hint';
  hint.innerHTML = `${icon('info')}<span>Click a style to add a text clip at the playhead. Edit the words, font, size and color in <strong>Properties</strong>.</span>`;
  body.appendChild(hint);
  const grid = document.createElement('div');
  grid.className = 'text-grid';
  body.appendChild(grid);

  function drawGrid() {
    const q = libState.textQuery.trim().toLowerCase();
    const list = TEXT_CARDS.filter((c) => !q || `${c.name} ${c.desc} ${c.sample}`.toLowerCase().includes(q));
    grid.innerHTML = '';
    if (!list.length) {
      grid.innerHTML = `<div class="lib-empty">${icon('text')}<strong>No text styles match</strong><span>Try another search.</span></div>`;
      return;
    }
    for (const item of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'text-preset-card';
      card.title = `Add ${item.name} at the playhead`;
      card.innerHTML = `
        <div class="text-preset-preview ${item.cls}"><div class="tpp-bg"></div><div class="tpp-text">${escapeHtml(item.sample).replace(/\n/g, '<br>')}</div></div>
        <div class="text-preset-meta"><span class="text-preset-name">${escapeHtml(item.name)}</span><span class="text-preset-desc">${escapeHtml(item.desc)}</span></div>`;
      card.addEventListener('click', () => {
        const clip = addTextClip(item.id);
        if (clip) toast(`${item.name} text added — edit it in Properties`, 'success', 2200);
      });
      grid.appendChild(card);
    }
  }
  drawGrid();
}

/* ---------------- Effects + saved presets ---------------- */

const PRESET_KIND_LABEL = { effect: 'Effect Preset', keyframes: 'Keyframes Preset', video: 'Look Preset' };
const PRESET_KIND_ICON = { effect: 'effects', keyframes: 'diamond', video: 'layers' };

function cardKeyActivate(card, fn) {
  card.addEventListener('keydown', (e) => {
    if (e.target !== card) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
  });
}

/** Make a transition or animation card draggable onto any timeline clip. */
function makeLibraryCardDraggable(card, mime, payload) {
  card.draggable = true;
  card.classList.add('is-draggable');
  card.addEventListener('dragstart', (e) => {
    try {
      e.dataTransfer.setData(mime, payload);
      e.dataTransfer.setData('text/plain', `${mime.split('/').pop()}:${payload}`);
      e.dataTransfer.effectAllowed = 'copy';
    } catch (_) { /* ignore */ }
    document.body.classList.add('is-dragging-lib');
    document.body.classList.add(mime.includes('transition') ? 'is-dragging-transition' : 'is-dragging-animation');
    card.classList.add('is-dragging');
  });
  card.addEventListener('dragend', () => {
    document.body.classList.remove('is-dragging-lib', 'is-dragging-transition', 'is-dragging-animation');
    card.classList.remove('is-dragging');
    for (const el of $$('.tl-clip.lib-drop-target')) { el.classList.remove('lib-drop-target'); el.removeAttribute('data-lib-drop-kind'); }
  });
}

function buildEffectCard(def, imageName, index) {
  const card = document.createElement('div');
  card.className = 'fx-card effect-card';
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  card.dataset.id = def.id;
  card.title = `${def.name} — ${def.desc || 'Adds the effect to the selected clip and opens its settings.'}${def.previewOnly ? '\nFrame-rendered in export: works in the live preview and is rendered frame by frame in MP4 export.' : ''}\nClick to add to the selected clip.`;
  card.innerHTML = `
    <canvas class="fx-thumb" width="192" height="108"></canvas>
    <div class="fx-card-shade"></div>
    ${def.previewOnly ? `<span class="fx-card-mini-tag fx-preview-only" title="Works in the live preview and is rendered frame by frame in MP4 export">Frame-rendered</span>` : ''}
    <span class="fx-card-tag">${escapeHtml(def.name)}</span>
    <span class="card-applied-dot" title="On selected clip">${icon('check')}</span>
    <span class="fx-card-add">${icon('plus')}<span>Add</span></span>`;
  const canvas = card.querySelector('canvas');
  const img = stockImage(imageName);
  observeCard(card, () => {
    if (img.complete && img.naturalWidth) renderEffectCard(canvas, img, def, 0.7);
    else img.addEventListener('load', () => renderEffectCard(canvas, img, def, 0.7), { once: true });
  });
  const add = () => {
    const target = visualEffectTarget();
    if (!target) { toast('Select a clip or move the playhead over a clip to add an effect.', 'info'); return; }
    const fx = addEffectToClip(target.id, def.id);
    if (fx) syncSelectionStates();
  };
  card.addEventListener('click', add);
  cardKeyActivate(card, add);
  return card;
}

function buildPresetCard(preset, imageName, index) {
  const payload = preset.payload || {};
  const kind = preset.kind || 'effect';
  const label = PRESET_KIND_LABEL[kind] || 'Preset';
  const effectDef = payload.effectId ? effectById(payload.effectId) : null;
  const card = document.createElement('div');
  card.className = `fx-card preset-card preset-${kind}`;
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  card.dataset.presetId = preset.id;
  card.title = `${preset.name} — ${preset.description || label}\nClick to apply to the selected clip.`;
  const kfCount = payload.keyframes ? Object.values(payload.keyframes).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0) : 0;
  card.innerHTML = `
    ${effectDef ? `<canvas class="fx-thumb" width="192" height="108"></canvas>` : `<div class="preset-placeholder" style="--p1:${palette(index)[0]};--p2:${palette(index + 2)[1]}"><span class="preset-placeholder-ic">${icon(PRESET_KIND_ICON[kind] || 'sparkle')}</span><span class="preset-placeholder-kind">${escapeHtml(label)}</span>${kfCount ? `<span class="preset-placeholder-kf">${kfCount} keyframes · graphs included</span>` : `<span class="preset-placeholder-kf">${effectDef ? `${effectDef.name} settings` : 'Full look saved'}</span>`}</div>`}
    <div class="fx-card-shade"></div>
    <span class="preset-kind-chip">${icon(PRESET_KIND_ICON[kind] || 'sparkle')}${escapeHtml(label)}</span>
    <span class="fx-card-tag">${escapeHtml(preset.name)}</span>
    <span class="card-applied-dot" title="Applied">${icon('check')}</span>
    <span class="fx-card-add">${icon('sparkle')}<span>Apply</span></span>
    <div class="preset-card-actions">
      <button type="button" class="preset-action-btn preset-export-btn" title="Export this preset">${icon('download')}</button>
      <button type="button" class="preset-action-btn preset-del-btn" title="Delete this preset">${icon('trash')}</button>
    </div>`;
  if (effectDef) {
    const canvas = card.querySelector('canvas');
    const img = stockImage(imageName);
    observeCard(card, () => {
      if (img.complete && img.naturalWidth) renderEffectCard(canvas, img, effectDef, 0.7);
      else img.addEventListener('load', () => renderEffectCard(canvas, img, effectDef, 0.7), { once: true });
    });
  }
  const apply = () => {
    let target = null;
    if (kind === 'keyframes') target = selectedOrUnderPlayhead(() => true);
    else target = visualEffectTarget();
    if (!target) { toast('Select a clip or move the playhead over a clip to apply this preset.', 'info'); return; }
    applySavedPreset(preset, target.id);
  };
  card.addEventListener('click', (e) => { if (!e.target.closest('.preset-card-actions')) apply(); });
  cardKeyActivate(card, apply);
  card.querySelector('.preset-export-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    exportPresetsLibrary([preset.id]);
  });
  card.querySelector('.preset-del-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await deletePreset(preset.id);
      toast(`Preset “${preset.name}” deleted`);
    } catch (err) {
      toast(`Could not delete preset: ${err.message}`, 'error');
    }
  });
  return card;
}

function renderEffectsPane(root) {
  cleanupCards();
  const presetCount = state.presets.length;
  const categories = [
    ...EFFECT_CATEGORIES.map((c) => ({
      ...c,
      count: c.id === 'all' ? EFFECTS.length : EFFECTS.filter((e) => e.cat === c.id).length,
    })),
    { id: 'presets', label: 'My Presets', icon: 'sparkle', count: presetCount },
  ];
  const { head, body } = paneShell(root, {
    searchPlaceholder: 'Search all effects & your presets…', searchValue: libState.fxQuery,
    onSearch: (v) => { libState.fxQuery = v; drawGrid(); },
  });

  const actions = document.createElement('div');
  actions.className = 'lib-actions';
  actions.innerHTML = `
    <button type="button" class="btn btn-ghost btn-sm" id="preset-export-all" title="Export all your presets as a shareable library file">${icon('export')}<span>Export Presets</span></button>
    <button type="button" class="btn btn-ghost btn-sm" id="preset-import" title="Import a preset library file">${icon('upload')}<span>Import Presets</span></button>
    <button type="button" class="btn btn-icon btn-ghost btn-sm" id="preset-open-folder" title="Open the presets folder on your computer">${icon('folder')}</button>`;
  head.appendChild(actions);
  actions.querySelector('#preset-export-all').addEventListener('click', () => exportPresetsLibrary());
  actions.querySelector('#preset-import').addEventListener('click', () => importPresetsLibrary());
  actions.querySelector('#preset-open-folder').addEventListener('click', () => openDataFolder('presets'));
  head.appendChild(makeChips(categories, libState.fxCat, (id) => { libState.fxCat = id; drawGrid(); }));

  const scroll = body;
  const meta = document.createElement('div');
  meta.className = 'lib-inline-hint';
  scroll.appendChild(meta);
  const sections = document.createElement('div');
  sections.className = 'fx-sections';
  scroll.appendChild(sections);

  function drawGrid() {
    if (intersectionObserver) intersectionObserver.disconnect();
    const q = libState.fxQuery.trim().toLowerCase();
    const cat = libState.fxCat;
    const pool = stockPool();
    const catLabel = (id) => (EFFECT_CATEGORIES.find((c) => c.id === id) || {}).label || id;

    const presets = state.presets.filter((p) => {
      if (!(cat === 'all' || cat === 'presets')) return false;
      if (!q) return cat === 'presets';
      const hay = `${p.name} ${p.description || ''} ${p.kind || ''} ${(p.payload && p.payload.effectName) || ''} ${(p.payload && p.payload.sourceClipName) || ''} preset my presets`;
      return hay.toLowerCase().includes(q);
    });
    const effects = EFFECTS.filter((e) => {
      if (cat === 'presets') return false;
      if (cat !== 'all' && e.cat !== cat) return false;
      if (!q) return true;
      const pnames = (e.params || []).map((p) => p.label).join(' ');
      return `${e.name} ${e.desc || ''} ${catLabel(e.cat)} ${e.id} ${pnames}`.toLowerCase().includes(q);
    });

    // Contextual info / management line.
    if (cat === 'presets') {
      meta.classList.remove('hidden');
      meta.innerHTML = `${icon('sparkle')}<span><strong>${state.presets.length}</strong> saved preset${state.presets.length === 1 ? '' : 's'} in your presets folder (<code>${escapeHtml(state.dataDir || 'Pulse Studio')}/presets</code>). Click a preset to apply it; export/import to share. Presets also show up in this search bar.</span>`;
    } else if (q) {
      meta.classList.remove('hidden');
      const total = effects.length + presets.length;
      meta.innerHTML = `${icon('search')}<span><strong>${total}</strong> result${total === 1 ? '' : 's'} for “${escapeHtml(libState.fxQuery.trim())}” — ${presets.length} preset${presets.length === 1 ? '' : 's'}, ${effects.length} effect${effects.length === 1 ? '' : 's'}.</span>`;
    } else {
      meta.classList.add('hidden');
      meta.innerHTML = '';
    }

    sections.innerHTML = '';
    let any = false;
    if (presets.length) {
      any = true;
      const sec = document.createElement('div');
      sec.className = 'fx-section';
      sec.innerHTML = `<div class="fx-section-head"><span class="fx-section-title">${icon('sparkle')}${cat === 'presets' ? 'My Presets' : 'Matching Presets'}</span><span class="fx-section-count">${presets.length}</span></div><div class="fx-grid"></div>`;
      const grid = sec.querySelector('.fx-grid');
      presets.forEach((p, i) => grid.appendChild(buildPresetCard(p, pool[i % pool.length], i)));
      sections.appendChild(sec);
    }
    if (effects.length) {
      any = true;
      const sec = document.createElement('div');
      sec.className = 'fx-section';
      const title = cat === 'presets' ? 'Effects' : cat === 'all' ? (q ? 'Matching Effects' : 'All Effects') : catLabel(cat);
      sec.innerHTML = `<div class="fx-section-head"><span class="fx-section-title">${icon('effects')}${escapeHtml(title)}</span><span class="fx-section-count">${effects.length}</span></div><div class="fx-grid"></div>`;
      const grid = sec.querySelector('.fx-grid');
      effects.forEach((e, i) => grid.appendChild(buildEffectCard(e, pool[(i + 1) % pool.length], i)));
      sections.appendChild(sec);
    }
    if (!any) {
      const empty = document.createElement('div');
      empty.className = 'lib-empty';
      const presetsHint = state.presets.length ? '' : `<button type="button" class="btn btn-ghost btn-sm" id="empty-go-presets">${icon('folder')}<span>Open presets folder</span></button>`;
      empty.innerHTML = `${icon(cat === 'presets' ? 'sparkle' : 'search')}<strong>${cat === 'presets' && !state.presets.length ? 'No saved presets yet' : 'No matches found'}</strong><span>${cat === 'presets' && !state.presets.length ? 'Select a clip or effect and use “Save Preset” in the right panel. Saved presets appear here and in this search bar.' : 'Try a different search or category.'}</span>${presetsHint}`;
      if (cat === 'presets' && !state.presets.length) empty.querySelector('#empty-go-presets').addEventListener('click', () => openDataFolder('presets'));
      sections.appendChild(empty);
    }
    syncSelectionStates();
  }
  drawGrid();
}

/* ---------------- Transitions ---------------- */

let gridTickers = [];
function clearGridTickers() {
  for (const fn of gridTickers) {
    const i = tickerFns.indexOf(fn);
    if (i >= 0) tickerFns.splice(i, 1);
  }
  gridTickers = [];
}

function cardImages(pool, i) {
  const a = pool[i % pool.length];
  let b = pool[(i + 1) % pool.length];
  if (pool.length > 1 && b === a) b = pool[(i + 2) % pool.length];
  return { imgA: stockImage(a), imgB: stockImage(b) };
}

function renderTransitionsPane(root) {
  cleanupCards();
  const categories = TRANSITION_CATEGORIES.map((c) => ({
    ...c,
    count: c.id === 'all' ? TRANSITIONS.length : TRANSITIONS.filter((t) => t.cat === c.id).length,
  }));
  const { head, body } = paneShell(root, {
    searchPlaceholder: 'Search transitions…', searchValue: libState.transQuery,
    onSearch: (v) => { libState.transQuery = v; drawGrid(); },
  });
  head.appendChild(makeChips(categories, libState.transCat, (id) => { libState.transCat = id; drawGrid(); }));
  const hint = document.createElement('div');
  hint.className = 'lib-inline-hint';
  hint.innerHTML = `${icon('transitions')}<span>Live previews on random pictures. Click a transition to place it at the end of the selected clip — or <strong>drag it onto any video or image clip</strong> on the timeline without selecting it first.</span>`;
  body.appendChild(hint);
  const grid = document.createElement('div');
  grid.className = 'fx-grid trans-grid';
  body.appendChild(grid);

  function drawGrid() {
    if (intersectionObserver) intersectionObserver.disconnect();
    clearGridTickers();
    const q = libState.transQuery.trim().toLowerCase();
    const catLabel = (id) => (TRANSITION_CATEGORIES.find((c) => c.id === id) || {}).label || id;
    const list = TRANSITIONS.filter((t) => {
      if (libState.transCat !== 'all' && t.cat !== libState.transCat) return false;
      if (!q) return true;
      return `${t.name} ${t.desc || ''} ${catLabel(t.cat)} ${t.id}`.toLowerCase().includes(q);
    });
    grid.innerHTML = '';
    const pool = stockPool();
    if (!list.length) {
      grid.innerHTML = `<div class="lib-empty">${icon('transitions')}<strong>No transitions match</strong><span>Try another search or category.</span></div>`;
      return;
    }
    list.forEach((def, i) => {
      const card = document.createElement('div');
      card.className = 'fx-card trans-card';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.dataset.id = def.id;
      card.title = `${def.name} — ${def.desc || 'Transition'}\nClick to add at the end of the selected clip, or drag onto any video or image clip on the timeline.`;
      makeLibraryCardDraggable(card, 'application/x-cutflow-transition', def.id);
      card.innerHTML = `
        <canvas class="fx-thumb" width="192" height="108"></canvas>
        <div class="fx-card-shade"></div>
        <span class="fx-card-tag">${escapeHtml(def.name)}</span>
        <span class="fx-card-mini-tag">${icon('transitions')}Transition</span>
        <span class="card-applied-dot" title="On selected clip">${icon('check')}</span>
        <span class="fx-card-add">${icon('plus')}<span>Add</span></span>`;
      const canvas = card.querySelector('canvas');
      const { imgA, imgB } = cardImages(pool, i);
      const offset = (i * 0.137) % 1;
      const draw = (now) => {
        if (!(imgA.complete && imgA.naturalWidth && imgB.complete && imgB.naturalWidth)) return;
        const phase = (now * 0.00023 + offset) % 1;
        const p = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
        renderTransitionCard(canvas, imgA, imgB, def, p);
      };
      const drawStill = () => draw(performance.now());
      if (imgA.complete && imgA.naturalWidth && imgB.complete && imgB.naturalWidth) drawStill();
      else {
        imgA.addEventListener('load', drawStill, { once: true });
        imgB.addEventListener('load', drawStill, { once: true });
      }
      observeCard(card, () => {
        const fn = (now) => draw(now);
        gridTickers.push(fn);
        tickerFns.push(fn);
        draw(performance.now());
      });
      const apply = () => {
        const target = transitionTarget();
        if (!target) { toast('Select a video or image clip (or move the playhead over one) to add a transition.', 'info'); return; }
        if (state.selectedClipId !== target.id) selectClip(target.id);
        setClipTransition(target.id, def.id);
        syncSelectionStates();
      };
      card.addEventListener('click', apply);
      cardKeyActivate(card, apply);
      grid.appendChild(card);
    });
    syncSelectionStates();
  }
  drawGrid();
}

/* ---------------- Animations ---------------- */

function renderAnimationsPane(root) {
  cleanupCards();
  const categories = ANIMATION_CATEGORIES.map((c) => ({
    ...c,
    count: c.id === 'all' ? ANIMATIONS.length : ANIMATIONS.filter((a) => a.cat === c.id).length,
  }));
  const { head, body } = paneShell(root, {
    searchPlaceholder: 'Search animations…', searchValue: libState.animQuery,
    onSearch: (v) => { libState.animQuery = v; drawGrid(); },
  });
  head.appendChild(makeChips(categories, libState.animCat, (id) => { libState.animCat = id; drawGrid(); }));
  const hint = document.createElement('div');
  hint.className = 'lib-inline-hint';
  hint.innerHTML = `${icon('animations')}<span>Animated previews on random pictures. Click an animation to apply it to the selected clip — or <strong>drag it onto any clip</strong> on the timeline without selecting it first. Every keyframe stays editable with U and the Graph Editor.</span>`;
  body.appendChild(hint);
  const grid = document.createElement('div');
  grid.className = 'fx-grid anim-grid';
  body.appendChild(grid);

  function drawGrid() {
    if (intersectionObserver) intersectionObserver.disconnect();
    clearGridTickers();
    const q = libState.animQuery.trim().toLowerCase();
    const catLabel = (id) => (ANIMATION_CATEGORIES.find((c) => c.id === id) || {}).label || id;
    const list = ANIMATIONS.filter((a) => {
      if (libState.animCat !== 'all' && a.cat !== libState.animCat) return false;
      if (!q) return true;
      return `${a.name} ${a.desc || ''} ${catLabel(a.cat)} ${a.id}`.toLowerCase().includes(q);
    });
    grid.innerHTML = '';
    const pool = stockPool();
    const duration = 2.4;
    if (!list.length) {
      grid.innerHTML = `<div class="lib-empty">${icon('animations')}<strong>No animations match</strong><span>Try another search or category.</span></div>`;
      return;
    }
    list.forEach((def, i) => {
      const card = document.createElement('div');
      card.className = 'fx-card anim-card';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.dataset.id = def.id;
      card.title = `${def.name} — ${def.desc || 'Animation'}\nClick to apply to the selected clip, or drag onto any clip on the timeline.`;
      makeLibraryCardDraggable(card, 'application/x-cutflow-animation', def.id);
      const catBadge = catLabel(def.cat);
      card.innerHTML = `
        <canvas class="fx-thumb" width="192" height="108"></canvas>
        <div class="fx-card-shade"></div>
        <span class="fx-card-tag">${escapeHtml(def.name)}</span>
        <span class="fx-card-mini-tag">${icon('animations')}${escapeHtml(catBadge)}</span>
        <span class="card-applied-dot" title="On selected clip">${icon('check')}</span>
        <span class="fx-card-add">${icon('plus')}<span>Add</span></span>`;
      const canvas = card.querySelector('canvas');
      const img = stockImage(pool[i % pool.length]);
      const offset = (i * 0.191) % 1;
      let visible = false;
      const draw = (now) => {
        if (!(img.complete && img.naturalWidth)) return;
        const phase = (now * 0.00042 + offset) % 1;
        const t = phase * duration;
        renderAnimationCard(canvas, img, def, t, duration);
      };
      const drawStill = () => draw(performance.now());
      if (img.complete && img.naturalWidth) drawStill();
      else img.addEventListener('load', drawStill, { once: true });
      observeCard(card, () => {
        visible = true;
        const fn = (now) => { if (visible) draw(now); };
        gridTickers.push(fn);
        tickerFns.push(fn);
        draw(performance.now());
      });
      const apply = () => {
        const target = animationTarget();
        if (!target) { toast('Select a clip or move the playhead over a clip to add an animation.', 'info'); return; }
        if (state.selectedClipId !== target.id) selectClip(target.id);
        addAnimationToSelected(def.id);
        syncSelectionStates();
      };
      card.addEventListener('click', apply);
      cardKeyActivate(card, apply);
      grid.appendChild(card);
    });
    syncSelectionStates();
  }
  drawGrid();
}

/* ---------------- Shared state sync ---------------- */

function syncSelectionStates() {
  const sel = getSelectedClip();
  const root = $('#left-pane');
  if (root) {
    const fxIds = new Set(sel ? (sel.effects || []).map((e) => e.effectId) : []);
    for (const card of $$('.effect-card', root)) {
      card.classList.toggle('applied', fxIds.has(card.dataset.id));
    }
    for (const card of $$('.anim-card', root)) {
      card.classList.toggle('applied', !!(sel && (sel.animations || []).some((a) => a.animId === card.dataset.id)));
    }
    for (const card of $$('.trans-card', root)) {
      card.classList.toggle('applied', !!(sel && sel.transitionOut && sel.transitionOut.id === card.dataset.id));
    }
  }
  syncMediaReplaceState();
}

/* ---------------- Tabs / init ---------------- */

let initialized = false;
let leftRoot = null;

function renderTabs() {
  const el = $('#left-tabs');
  if (!el) return;
  el.innerHTML = '';
  for (const t of TABS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `left-tab ${state.leftTab === t.id ? 'active' : ''}`;
    b.dataset.tab = t.id;
    b.title = `${t.label} library`;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', state.leftTab === t.id ? 'true' : 'false');
    b.innerHTML = `${icon(t.icon)}<span>${escapeHtml(t.label)}</span>`;
    b.addEventListener('click', () => setLeftTab(t.id));
    el.appendChild(b);
  }
}

export function setLeftTab(tab) {
  if (!TABS.some((t) => t.id === tab)) return;
  if (state.leftTab === tab && leftRoot && leftRoot.dataset.tab === tab) return;
  state.leftTab = tab;
  renderTabs();
  renderActivePane();
  emit('ui', { leftTab: true });
}

function renderActivePane() {
  if (!leftRoot) return;
  cleanupCards();
  if (intersectionObserver) intersectionObserver.disconnect();
  clearGridTickers();
  leftRoot.ondragover = null;
  leftRoot.ondragleave = null;
  leftRoot.ondrop = null;
  leftRoot.classList.remove('drop-active');
  leftRoot.dataset.tab = state.leftTab;
  if (!state.ready) {
    leftRoot.innerHTML = `<div class="lib-loading"><div class="spinner"></div><span>Loading library…</span></div>`;
    return;
  }
  switch (state.leftTab) {
    case 'media': renderMediaPane(leftRoot); break;
    case 'effects': renderEffectsPane(leftRoot); break;
    case 'transitions': renderTransitionsPane(leftRoot); break;
    case 'animations': renderAnimationsPane(leftRoot); break;
    case 'text': renderTextPane(leftRoot); break;
    default: renderMediaPane(leftRoot);
  }
}

export function initLibrary() {
  if (initialized) return;
  initialized = true;
  leftRoot = $('#left-pane');
  renderTabs();
  renderActivePane();
  on('boot', () => { renderTabs(); renderActivePane(); });
  on('media', () => { if (state.leftTab === 'media') renderActivePane(); });
  on('ui', (d) => { if (d && d.mediaFolder && state.leftTab === 'media') renderActivePane(); });
  on('presets', () => { if (state.leftTab === 'effects') renderActivePane(); });
  on('selection', () => syncSelectionStates());
  on('left-tab-request', (tab) => setLeftTab(tab));
  on('change', (d) => {
    if (!d) return;
    if (d.reason === 'load' || d.reason === 'undo' || d.reason === 'redo') {
      if (state.leftTab === 'effects') renderActivePane();
      else syncSelectionStates();
    }
  });
  on('ui', (d) => { if (d && d.leftTab) { renderTabs(); if (leftRoot && leftRoot.dataset.tab !== state.leftTab) renderActivePane(); } });
}

