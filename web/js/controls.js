// Reusable inspector controls: slider + numeric textbox pairs with keyframe diamonds,
// selects, toggles, segmented buttons, swatches and color pickers.
import { $, $$, clamp, escapeHtml, round, icon, on } from './util.js';
import { getClip, clipLocalTime, toggleKeyframe, beginGesture, endGesture, isPathKeyed, resetClipPath } from './state.js';

let rangeGesture = false;
function finishRangeGesture() {
  if (!rangeGesture) return;
  rangeGesture = false;
  endGesture();
}
window.addEventListener('pointerup', finishRangeGesture);
window.addEventListener('pointercancel', finishRangeGesture);

export function formatNum(v, decimals = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  const f = n.toFixed(decimals);
  return decimals > 0 ? f.replace(/\.?0+$/, '') || '0' : f;
}

function stopKeys(el) {
  el.addEventListener('keydown', (e) => {
    // Let the textbox handle its own keys, but never trigger editor shortcuts while typing.
    e.stopPropagation();
  });
}

/**
 * Slider + textbox row.
 * opts: { label, min, max, step, unit, decimals, getValue, onChange, keyframe: {clipId, path}, hint, def }
 */
export function makeValueControl(opts) {
  const {
    label, min = -100000, max = 100000, step = 1, unit = '', getValue, onChange,
    keyframe = null, hint = '', def = 0, onReset = null,
  } = opts;
  const decimals = opts.decimals ?? (step < 0.1 ? 2 : step < 1 ? 1 : 0);
  const hasReset = !!(onReset || keyframe);
  const row = document.createElement('div');
  row.className = 'ctl-row';
  row.title = hint || '';
  row.innerHTML = `
    <div class="ctl-head">
      <span class="ctl-label">${escapeHtml(label)}</span>
      <span class="ctl-head-actions">
        ${hasReset ? `<button type="button" class="ctl-reset" title="Reset ${escapeHtml(label)} to default and clear its keyframes" aria-label="Reset ${escapeHtml(label)}">${icon('refresh')}</button>` : ''}
        ${keyframe ? `<button type="button" class="kf-diamond" title="Add keyframe at playhead" aria-label="Toggle keyframe for ${escapeHtml(label)}">${icon('diamond')}</button>` : ''}
      </span>
    </div>
    <div class="ctl-inputs">
      <input type="range" class="ctl-slider" min="${min}" max="${max}" step="${step}" aria-label="${escapeHtml(label)} slider">
      <div class="ctl-num-wrap">
        <input type="text" class="ctl-num" inputmode="decimal" spellcheck="false" autocomplete="off" aria-label="${escapeHtml(label)} value">
        <span class="ctl-unit">${escapeHtml(unit)}</span>
      </div>
    </div>`;
  const range = $('.ctl-slider', row);
  const num = $('.ctl-num', row);
  const diamond = $('.kf-diamond', row);
  const resetBtn = $('.ctl-reset', row);
  stopKeys(num);
  stopKeys(range);

  function currentValue() {
    const v = Number(getValue ? getValue() : def);
    return Number.isFinite(v) ? v : def;
  }

  range.addEventListener('pointerdown', () => {
    rangeGesture = true;
    beginGesture(`Adjust ${label}`);
  });
  range.addEventListener('input', () => {
    const v = clamp(Number(range.value), min, max);
    if (document.activeElement !== num) num.value = formatNum(v, decimals);
    onChange(v);
  });
  range.addEventListener('change', finishRangeGesture);
  range.addEventListener('blur', finishRangeGesture);

  num.addEventListener('focus', () => { try { num.select(); } catch (_) { /* ignore */ } });
  num.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); num.blur(); }
    else if (e.key === 'Escape') { num.value = formatNum(currentValue(), decimals); num.blur(); }
  });
  num.addEventListener('change', () => {
    let raw = String(num.value).trim().replace(',', '.').replace(/[^0-9eE+\-.]/g, '');
    let v = Number(raw);
    if (!raw || !Number.isFinite(v)) { num.value = formatNum(currentValue(), decimals); return; }
    v = round(clamp(v, min, max), 4);
    num.value = formatNum(v, decimals);
    onChange(v);
  });

  if (diamond) {
    diamond.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (keyframe) toggleKeyframe(keyframe.clipId, keyframe.path);
    });
  }
  if (resetBtn) {
    resetBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof onReset === 'function') onReset();
      else if (keyframe) resetClipPath(keyframe.clipId, keyframe.path, def);
      refresh();
    });
  }

  function refresh() {
    const v = currentValue();
    const clamped = clamp(v, min, max);
    range.value = String(clamped);
    if (document.activeElement !== num) num.value = formatNum(v, decimals);
    if (diamond && keyframe) {
      const clip = getClip(keyframe.clipId);
      const kfs = clip && clip.keyframes ? clip.keyframes[keyframe.path] || [] : [];
      const t = clip ? clipLocalTime(clip) : 0;
      const atPlayhead = kfs.some((k) => Math.abs(k.t - t) <= 0.035);
      diamond.classList.toggle('animated', kfs.length > 0);
      diamond.classList.toggle('at-key', atPlayhead);
      diamond.title = atPlayhead ? 'Keyframe at playhead — click to remove' : kfs.length ? 'Animated · add keyframe at playhead' : 'Add keyframe at playhead';
      diamond.setAttribute('aria-pressed', atPlayhead ? 'true' : 'false');
      row.classList.toggle('is-keyed', kfs.length > 0);
    }
  }
  row._refresh = refresh;
  refresh();
  return row;
}

export function makeSelectControl(opts) {
  const { label, options = [], getValue, onChange, hint = '' } = opts;
  const row = document.createElement('div');
  row.className = 'ctl-select-row';
  row.title = hint || '';
  row.innerHTML = `<span class="ctl-label">${escapeHtml(label)}</span><select class="ctl-select" aria-label="${escapeHtml(label)}">${options.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('')}</select>`;
  const sel = $('select', row);
  stopKeys(sel);
  sel.addEventListener('change', () => onChange(sel.value));
  row._refresh = () => {
    const v = String(getValue());
    if (sel.value !== v) sel.value = v;
  };
  row._refresh();
  return row;
}

export function makeToggleControl(opts) {
  const { label, getValue, onChange, hint = '' } = opts;
  const row = document.createElement('div');
  row.className = 'ctl-toggle';
  row.title = hint || '';
  row.innerHTML = `<span class="ctl-label">${escapeHtml(label)}</span><button type="button" class="switch" role="switch" aria-label="${escapeHtml(label)}"><span class="switch-knob"></span></button>`;
  const btn = $('.switch', row);
  btn.addEventListener('click', (e) => { e.stopPropagation(); onChange(!getValue()); });
  row._refresh = () => {
    const on = !!getValue();
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
  };
  row._refresh();
  return row;
}

export function makeSegmentedControl(opts) {
  const { label, options = [], getValue, onChange, hint = '' } = opts;
  const row = document.createElement('div');
  row.className = 'ctl-segment-row';
  row.title = hint || '';
  row.innerHTML = `${label ? `<span class="ctl-label">${escapeHtml(label)}</span>` : ''}<div class="ctl-segment">${options.map((o) => `<button type="button" data-value="${escapeHtml(o.value)}" title="${escapeHtml(o.title || o.label)}">${o.icon ? icon(o.icon) : ''}<span>${escapeHtml(o.label)}</span></button>`).join('')}</div>`;
  const buttons = $$('button', row);
  buttons.forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); onChange(b.dataset.value); }));
  row._refresh = () => {
    const v = String(getValue());
    buttons.forEach((b) => b.classList.toggle('active', b.dataset.value === v));
  };
  row._refresh();
  return row;
}

export function makeColorControl(opts) {
  const { label, getValue, onChange } = opts;
  const row = document.createElement('div');
  row.className = 'ctl-color';
  row.innerHTML = `<span class="ctl-label">${escapeHtml(label)}</span><div class="color-inputs"><input type="color" class="color-swatch" aria-label="${escapeHtml(label)} picker"><input type="text" class="color-hex" maxlength="7" spellcheck="false" aria-label="${escapeHtml(label)} hex"></div>`;
  const swatch = $('.color-swatch', row);
  const hex = $('.color-hex', row);
  stopKeys(hex);
  row._refresh = () => {
    const v = String(getValue() || '#ffffff').toLowerCase();
    if (document.activeElement !== swatch) swatch.value = /^#[0-9a-f]{6}$/i.test(v) ? v : '#ffffff';
    if (document.activeElement !== hex) hex.value = v;
  };
  swatch.addEventListener('input', () => { hex.value = swatch.value; onChange(swatch.value); });
  swatch.addEventListener('change', () => { hex.value = swatch.value; onChange(swatch.value); });
  hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); hex.blur(); } else if (e.key === 'Escape') { row._refresh(); hex.blur(); } });
  hex.addEventListener('change', () => {
    let v = hex.value.trim();
    if (!v.startsWith('#')) v = '#' + v;
    if (/^#[0-9a-f]{3}$/i.test(v)) v = '#' + v.slice(1).split('').map((c) => c + c).join('');
    if (/^#[0-9a-f]{6}$/i.test(v)) { hex.value = v.toLowerCase(); onChange(v.toLowerCase()); }
    else { row._refresh(); }
  });
  row._refresh();
  return row;
}

export function makeButtonRow(buttons = []) {
  const row = document.createElement('div');
  row.className = 'ctl-button-row';
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${b.variant || 'btn-ghost'} ${b.small ? 'btn-sm' : ''} ${b.className || ''}`;
    btn.innerHTML = `${b.icon ? icon(b.icon) : ''}<span>${escapeHtml(b.label)}</span>`;
    btn.title = b.title || b.label;
    btn.disabled = !!b.disabled;
    btn.addEventListener('click', (e) => { e.stopPropagation(); b.onClick(e); });
    row.appendChild(btn);
  }
  return row;
}

export function sectionHeader(title, opts = {}) {
  const el = document.createElement('div');
  el.className = 'insp-section-head';
  el.innerHTML = `<span class="insp-section-title">${opts.icon ? icon(opts.icon) : ''}${escapeHtml(title)}</span>`;
  if (opts.action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-ghost btn-xs ${opts.action.className || ''}`;
    btn.innerHTML = `${opts.action.icon ? icon(opts.action.icon) : ''}<span>${escapeHtml(opts.action.label)}</span>`;
    btn.title = opts.action.title || opts.action.label;
    btn.addEventListener('click', (e) => { e.stopPropagation(); opts.action.onClick(e); });
    el.appendChild(btn);
  }
  return el;
}

/** Refresh every registered control inside a container using the latest data. */
export function refreshControls(root) {
  if (!root) return;
  for (const el of $$('*', root)) {
    if (typeof el._refresh === 'function') {
      try { el._refresh(); } catch (err) { console.warn('Control refresh failed', err); }
    }
  }
  if (typeof root._refresh === 'function') root._refresh();
}
