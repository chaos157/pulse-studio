/* Pulse Studio website — small, dependency-free interactions. */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- Theme: light / dark ---------- */

  const root = document.documentElement;
  const themeToggle = $('#themeToggle');
  const themeMeta = $('meta[name="theme-color"]');
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const THEME_KEY = 'pulse-theme';

  function getStoredTheme() {
    try {
      const value = localStorage.getItem(THEME_KEY);
      return value === 'dark' || value === 'light' ? value : null;
    } catch (err) {
      return null;
    }
  }

  function applyTheme(theme, persist) {
    const dark = theme === 'dark';
    root.dataset.theme = dark ? 'dark' : 'light';
    if (themeMeta) themeMeta.setAttribute('content', dark ? '#13100e' : '#f7f3ed');
    if (themeToggle) {
      const label = 'Switch to ' + (dark ? 'light' : 'dark') + ' mode';
      themeToggle.setAttribute('aria-label', label);
      themeToggle.setAttribute('title', label);
    }
    if (persist) {
      try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch (err) {}
    }
  }

  applyTheme(root.dataset.theme === 'dark' ? 'dark' : 'light', false);

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
    });
  }

  function handleSystemTheme(event) {
    if (getStoredTheme()) return;
    applyTheme(event.matches ? 'dark' : 'light', false);
  }
  if (darkQuery.addEventListener) darkQuery.addEventListener('change', handleSystemTheme);
  else if (darkQuery.addListener) darkQuery.addListener(handleSystemTheme);

  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_KEY) return;
    const theme = event.newValue === 'dark' || event.newValue === 'light' ? event.newValue : (darkQuery.matches ? 'dark' : 'light');
    applyTheme(theme, false);
  });

  /* ---------- Header: scrolled state + mobile menu ---------- */

  const header = $('#siteHeader');
  const navToggle = $('#navToggle');
  const navLinks = $('#navLinks');

  function updateHeader() {
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 8);
  }
  updateHeader();

  function closeNav() {
    if (!navToggle || !navLinks) return;
    navLinks.classList.remove('is-open');
    navToggle.setAttribute('aria-expanded', 'false');
  }

  if (navToggle && navLinks) {
    navToggle.addEventListener('click', () => {
      const open = navToggle.getAttribute('aria-expanded') === 'true';
      navToggle.setAttribute('aria-expanded', open ? 'false' : 'true');
      navLinks.classList.toggle('is-open', !open);
    });
    navLinks.addEventListener('click', (e) => {
      if (e.target.closest('a')) closeNav();
    });
    document.addEventListener('click', (e) => {
      if (!navLinks.classList.contains('is-open')) return;
      if (e.target.closest('#navLinks') || e.target.closest('#navToggle')) return;
      closeNav();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && navLinks.classList.contains('is-open')) {
        closeNav();
        navToggle.focus();
      }
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 880) closeNav();
    });
  }

  /* ---------- Scroll reveals ---------- */

  const revealEls = $$('.reveal');
  if ('IntersectionObserver' in window && !reducedMotion.matches) {
    const revealObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -7% 0px' });
    revealEls.forEach((el) => revealObserver.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }

  /* ---------- Animated statistics ---------- */

  function animateCount(el) {
    const target = Number(el.dataset.count);
    const suffix = el.dataset.suffix || '';
    if (!Number.isFinite(target)) return;
    const duration = 1100;
    const start = performance.now();
    function frame(now) {
      const p = clamp((now - start) / duration, 0, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(target * eased) + suffix;
      if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  const countEls = $$('[data-count]');
  if (countEls.length) {
    if ('IntersectionObserver' in window && !reducedMotion.matches) {
      const countObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          animateCount(entry.target);
          observer.unobserve(entry.target);
        });
      }, { threshold: 0.55 });
      countEls.forEach((el) => countObserver.observe(el));
    }
  }

  /* ---------- Hero scroll response ---------- */

  const hero = $('.hero');
  const heroCopy = $('.hero-copy');
  const heroApp = $('.hero-app');
  let heroTicking = false;

  function updateHero() {
    heroTicking = false;
    if (!hero || !heroCopy || !heroApp) return;
    if (reducedMotion.matches || window.innerWidth < 720) return;
    const limit = Math.max(380, window.innerHeight * 0.85);
    const p = clamp(window.scrollY / limit, 0, 1);
    const ease = p * p * (3 - 2 * p);
    heroCopy.style.opacity = String(clamp(1 - ease * 0.6, 0.4, 1));
    heroCopy.style.transform = 'translate3d(0,' + (-ease * 30).toFixed(2) + 'px,0)';
    heroApp.style.transform = 'translate3d(0,' + (-ease * 18).toFixed(2) + 'px,0) scale(' + (1 + ease * 0.028).toFixed(4) + ')';
  }

  /* ---------- Pinned scroll story ---------- */

  const story = $('#story');
  let storyPanels = [];
  let storyShots = [];
  let storySteps = [];
  let activeStory = -1;
  let storyPinned = false;

  function canPinStory() {
    return !!story && window.matchMedia('(min-width: 961px) and (prefers-reduced-motion: no-preference)').matches;
  }

  function setStoryChapter(index) {
    if (!storyPanels.length) return;
    const next = clamp(index, 0, storyPanels.length - 1);
    if (next === activeStory) return;
    activeStory = next;
    storyPanels.forEach((panel, i) => {
      const on = i === next;
      panel.classList.toggle('is-active', on);
      panel.setAttribute('aria-hidden', on ? 'false' : 'true');
    });
    storyShots.forEach((shot, i) => shot.classList.toggle('is-active', i === next));
    storySteps.forEach((step, i) => {
      if (i === next) step.setAttribute('aria-current', 'true');
      else step.removeAttribute('aria-current');
    });
  }

  function updateStory() {
    if (!story) return;
    storyPinned = canPinStory();
    if (!storyPinned) {
      // Stacked fallback: every panel is readable.
      storyPanels.forEach((panel) => {
        panel.classList.add('is-active');
        panel.setAttribute('aria-hidden', 'false');
      });
      return;
    }
    const total = story.offsetHeight - window.innerHeight;
    if (total <= 0) return;
    const rect = story.getBoundingClientRect();
    const progress = clamp(-rect.top / total, 0, 1);
    story.style.setProperty('--story-progress', progress.toFixed(4));
    const count = storyPanels.length;
    let index = Math.floor(progress * count);
    if (progress >= 0.999) index = count - 1;
    setStoryChapter(index);
  }

  if (story) {
    storyPanels = $$('.story-panel', story);
    storyShots = $$('.story-shot', story);
    storySteps = $$('.story-step', story);
    storySteps.forEach((step, i) => {
      step.addEventListener('click', () => {
        if (!canPinStory()) return;
        const total = story.offsetHeight - window.innerHeight;
        const top = window.scrollY + story.getBoundingClientRect().top + total * ((i + 0.5) / storyPanels.length);
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      });
    });
    // Set a sensible initial state before the first scroll frame.
    setStoryChapter(0);
    storyPanels.forEach((panel, i) => {
      const on = i === 0;
      panel.classList.toggle('is-active', on);
      panel.setAttribute('aria-hidden', on ? 'false' : 'true');
    });
    storyShots.forEach((shot, i) => shot.classList.toggle('is-active', i === 0));
  }

  /* ---------- Master scroll loop ---------- */

  function onScroll() {
    updateHeader();
    if (!heroTicking && heroCopy) {
      heroTicking = true;
      requestAnimationFrame(updateHero);
    }
    updateStory();
  }

  let resizeTimer = 0;
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      activeStory = -1; // force a refresh of the pinned chapter after a resize
      updateStory();
      updateHero();
    }, 100);
  }, { passive: true });
  if (reducedMotion.addEventListener) {
    reducedMotion.addEventListener('change', () => { activeStory = -1; updateStory(); updateHero(); });
  }
  updateHero();
  updateStory();

  /* ---------- Category explorer tabs ---------- */

  const explorer = $('.explorer');
  if (explorer) {
    const tabs = $$('.explorer-tab', explorer);
    const panels = $$('.explorer-panel', explorer);

    function activateTab(tab, focus) {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
        t.classList.toggle('is-active', on);
      });
      const panelId = tab.getAttribute('aria-controls');
      panels.forEach((panel) => {
        const on = panel.id === panelId;
        panel.hidden = !on;
        panel.classList.toggle('is-active', on);
      });
      if (focus) tab.focus();
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activateTab(tab, false));
      tab.addEventListener('keydown', (e) => {
        let next = null;
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (index + 1) % tabs.length;
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        if (e.key === 'Home') next = 0;
        if (e.key === 'End') next = tabs.length - 1;
        if (next === null) return;
        e.preventDefault();
        activateTab(tabs[next], true);
      });
    });

    const initial = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
    if (initial) activateTab(initial, false);
  }

  /* ---------- Scrollspy for feature sub-navigation ---------- */

  const subnav = $('.subnav');
  if (subnav) {
    const links = $$('a[href^="#"]', subnav);
    const targets = links.map((link) => document.getElementById(link.getAttribute('href').slice(1))).filter(Boolean);
    let spyTicking = false;

    function updateSpy() {
      spyTicking = false;
      const probe = (header ? header.offsetHeight : 68) + (subnav.offsetHeight || 54) + 36;
      let current = targets[0] || null;
      targets.forEach((section) => {
        if (section.getBoundingClientRect().top <= probe) current = section;
      });
      // If the page is at the very bottom, light the last section.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        current = targets[targets.length - 1] || current;
      }
      links.forEach((link) => {
        const on = current && link.getAttribute('href') === '#' + current.id;
        link.classList.toggle('is-active', !!on);
        if (on) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
    }

    window.addEventListener('scroll', () => {
      if (spyTicking) return;
      spyTicking = true;
      requestAnimationFrame(updateSpy);
    }, { passive: true });
    updateSpy();
  }

  /* ---------- Copy buttons ---------- */

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (ok) resolve(); else reject(new Error('Copy failed'));
      } catch (err) { reject(err); }
    });
  }

  $$('.copy-btn').forEach((btn) => {
    const label = $('span', btn);
    const original = label ? label.textContent : 'Copy';
    let resetTimer = 0;
    btn.addEventListener('click', async () => {
      let text = btn.dataset.copyValue || '';
      if (!text && btn.dataset.copyTarget) {
        const target = document.getElementById(btn.dataset.copyTarget);
        text = target ? target.textContent.trim() : '';
      }
      if (!text) return;
      try {
        await copyText(text);
        btn.classList.add('is-copied');
        if (label) label.textContent = 'Copied';
        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          btn.classList.remove('is-copied');
          if (label) label.textContent = original;
        }, 1700);
      } catch (err) {
        if (label) label.textContent = 'Press Ctrl+C';
        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => { if (label) label.textContent = original; }, 1900);
      }
    });
  });

  /* ---------- Download counter ---------- */

  const COUNTER_API = 'https://abacus.jasoncameron.dev';
  const COUNTER_NAMESPACE = 'chaos157.github.io';
  const COUNTER_KEY = 'pulse-studio-downloads';
  const COUNTER_READ_URL = COUNTER_API + '/get/' + COUNTER_NAMESPACE + '/' + COUNTER_KEY;
  const COUNTER_HIT_URL = COUNTER_API + '/hit/' + COUNTER_NAMESPACE + '/' + COUNTER_KEY;
  const DOWNLOAD_COUNT_CACHE = 'pulse-download-count';

  function currentReleaseTag() {
    const link = $('a[data-download]');
    const href = link ? link.getAttribute('href') || '' : '';
    const match = href.match(/\/releases\/download\/([^/]+)\//);
    return match ? match[1] : 'v0.1.1';
  }
  const RELEASE_TAG = currentReleaseTag();
  const RELEASE_STATS_URL = 'https://api.github.com/repos/chaos157/pulse-studio/releases/tags/' + RELEASE_TAG;
  const RELEASE_STATS_CACHE = 'pulse-release-stats-' + RELEASE_TAG;
  const RELEASE_STATS_MAX_AGE = 10 * 60 * 1000;

  const downloadTallies = $$('[data-download-tally]');
  const releaseTallies = $$('[data-release-tally]');
  const downloadLinks = $$('a[data-download]');
  let downloadCount = null;
  let downloadCountTicket = 0;

  function formatCount(value) {
    return Math.max(0, Math.floor(value)).toLocaleString('en-US');
  }

  function parseCounter(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const value = typeof payload.value === 'string' ? Number(payload.value) : payload.value;
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
  }

  function fetchCounter(url, options) {
    if (typeof AbortController !== 'function') return fetch(url, options);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    return fetch(url, Object.assign({}, options, { signal: controller.signal })).finally(() => clearTimeout(timer));
  }

  function readCachedNumber(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return null;
      const value = Number(raw);
      return Number.isInteger(value) && value >= 0 ? value : null;
    } catch (err) {
      return null;
    }
  }

  function writeCachedNumber(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (err) {}
  }

  function paintDownloadCount(value, cached) {
    downloadCount = value;
    const text = formatCount(value);
    $$('[data-download-count]').forEach((el) => { el.textContent = text; });
    const note = 'Last saved count. The live counter could not be reached.';
    downloadTallies.forEach((el) => {
      el.dataset.state = 'ready';
      if (cached) {
        el.dataset.stale = 'true';
        el.title = note;
      } else {
        el.removeAttribute('data-stale');
        el.removeAttribute('title');
      }
    });
    if (!cached) writeCachedNumber(DOWNLOAD_COUNT_CACHE, value);
  }

  function failDownloadCount() {
    downloadTallies.forEach((el) => {
      el.dataset.state = 'error';
      el.removeAttribute('data-stale');
      el.removeAttribute('title');
    });
  }

  async function loadDownloadCount() {
    if (!downloadTallies.length) return;
    const cached = readCachedNumber(DOWNLOAD_COUNT_CACHE);
    if (cached !== null) paintDownloadCount(cached, true);
    const ticket = ++downloadCountTicket;
    try {
      const response = await fetchCounter(COUNTER_READ_URL, { cache: 'no-store' });
      if (ticket !== downloadCountTicket) return;
      if (response.status === 404) {
        paintDownloadCount(0, false);
        return;
      }
      if (!response.ok) throw new Error('Counter read failed: ' + response.status);
      const value = parseCounter(await response.json());
      if (value === null) throw new Error('Unexpected counter response');
      if (ticket !== downloadCountTicket) return;
      paintDownloadCount(value, false);
    } catch (err) {
      if (ticket !== downloadCountTicket) return;
      if (downloadCount === null) failDownloadCount();
      else paintDownloadCount(downloadCount, true);
    }
  }

  function registerDownloadPress() {
    downloadCountTicket += 1; // A page-load read must not overwrite this press.
    const previous = downloadCount;
    if (previous !== null) paintDownloadCount(previous + 1, true);
    fetchCounter(COUNTER_HIT_URL, { cache: 'no-store', keepalive: true })
      .then((response) => {
        if (!response.ok) throw new Error('Counter update failed: ' + response.status);
        return response.json();
      })
      .then((payload) => {
        const value = parseCounter(payload);
        if (value === null) throw new Error('Unexpected counter response');
        const next = downloadCount === null ? value : Math.max(downloadCount, value);
        paintDownloadCount(next, false);
      })
      .catch(() => {
        if (previous === null) {
          if (downloadCount === null) failDownloadCount();
          return;
        }
        if (downloadCount !== null) paintDownloadCount(Math.max(0, downloadCount - 1), true);
      });
  }

  if (downloadLinks.length) {
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('a[data-download]')) registerDownloadPress();
    });
  }
  loadDownloadCount();

  function paintReleaseTotal(total, stale) {
    const text = formatCount(total);
    $$('[data-release-downloads]').forEach((el) => { el.textContent = text; });
    releaseTallies.forEach((el) => {
      el.dataset.state = 'ready';
      if (stale) {
        el.dataset.stale = 'true';
        el.title = 'Last saved total. GitHub did not answer right now.';
      } else {
        el.removeAttribute('data-stale');
        el.removeAttribute('title');
      }
    });
  }

  function failReleaseTotal() {
    releaseTallies.forEach((el) => {
      el.dataset.state = 'error';
      el.removeAttribute('data-stale');
      el.removeAttribute('title');
    });
  }

  function readReleaseCache() {
    try {
      const raw = localStorage.getItem(RELEASE_STATS_CACHE);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || typeof data.total !== 'number' || !Number.isFinite(data.total) || typeof data.at !== 'number') return null;
      return { total: Math.max(0, Math.floor(data.total)), at: data.at };
    } catch (err) {
      return null;
    }
  }

  async function loadReleaseStats() {
    if (!releaseTallies.length) return;
    const cached = readReleaseCache();
    if (cached) paintReleaseTotal(cached.total, false);
    if (cached && Date.now() - cached.at < RELEASE_STATS_MAX_AGE) return;
    try {
      const response = await fetchCounter(RELEASE_STATS_URL, {
        cache: 'no-store',
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!response.ok) throw new Error('Release read failed: ' + response.status);
      const data = await response.json();
      if (!data || !Array.isArray(data.assets)) throw new Error('Unexpected release response');
      const total = data.assets.reduce((sum, asset) => {
        const value = asset && typeof asset.download_count === 'number' ? asset.download_count : 0;
        return sum + Math.max(0, Math.floor(value));
      }, 0);
      paintReleaseTotal(total, false);
      try { localStorage.setItem(RELEASE_STATS_CACHE, JSON.stringify({ at: Date.now(), total: total })); } catch (err) {}
    } catch (err) {
      if (cached) paintReleaseTotal(cached.total, true);
      else failReleaseTotal();
    }
  }
  loadReleaseStats();

  /* ---------- Current year in footer ---------- */

  $$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
})();
