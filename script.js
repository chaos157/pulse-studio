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

  /* ---------- Current year in footer ---------- */

  $$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
})();
