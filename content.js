/**
 * Content script for Dark or Un-Dark Themer.
 * Runs at document_start to apply styles before paint and detects native site tone.
 */
(function () {
  'use strict';

  const Engine = globalThis.DudtThemeEngine;
  if (!Engine) return;

  const STYLE_ID = 'dudt-style';
  const hostname = Engine.getHostname(window.location.href);

  // Embedded media players are already re-inverted by their parent frame; avoid re-theming inside them
  const MEDIA_EMBED_HOSTS = [
    'youtube.com',
    'youtube-nocookie.com',
    'player.vimeo.com',
    'loom.com',
    'fast.wistia.net',
    'player.twitch.tv',
    'open.spotify.com'
  ];

  const isEmbeddedMediaFrame =
    window.top !== window.self &&
    MEDIA_EMBED_HOSTS.some(function (h) {
      return hostname === h || hostname.endsWith('.' + h);
    });

  if (isEmbeddedMediaFrame) {
    return;
  }

  let currentGlobal = Engine.DEFAULT_CONFIG;
  let currentSites = {};
  let previewConfig = null;
  let lastNativeTone = 'light';
  let lastHasRootBg = false;
  let lastHasBodyBg = false;
  let bgScanScheduled = false;
  let observer = null;

  function ensureStyleElement() {
    let el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      el.type = 'text/css';
      const parent = document.head || document.documentElement;
      if (parent) {
        parent.appendChild(el);
      }
    }
    return el;
  }

  /**
   * Sample computed background luminance of the underlying page
   * without our injected style interfering.
   */
  function detectPageTone() {
    const styleEl = document.getElementById(STYLE_ID);
    const prevDisabled = styleEl ? styleEl.disabled : false;
    if (styleEl) styleEl.disabled = true;

    let tone = 'light';
    let hasRootBg = false;
    let hasBodyBg = false;

    try {
      const rootEl = document.documentElement;
      const bodyEl = document.body;

      const rootLum = rootEl
        ? Engine.parseColorLuminance(getComputedStyle(rootEl).backgroundColor)
        : null;
      const bodyLum = bodyEl
        ? Engine.parseColorLuminance(getComputedStyle(bodyEl).backgroundColor)
        : null;

      hasRootBg = rootLum !== null;
      hasBodyBg = bodyLum !== null;

      if (bodyLum !== null) {
        tone = bodyLum < 0.45 ? 'dark' : 'light';
      } else if (rootLum !== null) {
        tone = rootLum < 0.45 ? 'dark' : 'light';
      } else if (bodyEl) {
        const candidates = bodyEl.querySelectorAll('main, #app, #root, #__next, [role="main"]');
        let foundLum = null;
        for (let i = 0; i < candidates.length && i < 6; i++) {
          const lum = Engine.parseColorLuminance(getComputedStyle(candidates[i]).backgroundColor);
          if (lum !== null) {
            foundLum = lum;
            break;
          }
        }
        if (foundLum === null && bodyEl.firstElementChild) {
          foundLum = Engine.parseColorLuminance(
            getComputedStyle(bodyEl.firstElementChild).backgroundColor
          );
        }
        if (foundLum !== null) {
          tone = foundLum < 0.45 ? 'dark' : 'light';
        } else {
          const textLum = Engine.parseColorLuminance(getComputedStyle(bodyEl).color);
          if (textLum !== null && textLum > 0.65) {
            tone = 'dark';
          }
        }
      }
    } catch (_err) {
      tone = 'light';
    } finally {
      if (styleEl) styleEl.disabled = prevDisabled;
    }

    lastNativeTone = tone;
    lastHasRootBg = hasRootBg;
    lastHasBodyBg = hasBodyBg;
    return { tone, hasRootBg, hasBodyBg };
  }

  function getActiveConfig() {
    if (previewConfig) {
      return Engine.normalizeConfig(previewConfig);
    }
    return Engine.getEffectiveConfig(hostname, currentGlobal, currentSites).config;
  }

  /**
   * Tag leaf elements that render a CSS background-image without text so their photos
   * stay un-inverted when page inversion is active.
   */
  function tagBackgroundImages() {
    if (!document.body) return;
    const styled = document.body.querySelectorAll('[style*="background-image"]');
    for (let i = 0; i < styled.length; i++) {
      const el = styled[i];
      if (el.getAttribute('data-dudt-bg-img') === '1') continue;
      if (el.children.length === 0 && el.textContent.trim() === '') {
        el.setAttribute('data-dudt-bg-img', '1');
      }
    }
  }

  function scheduleBgScan() {
    if (bgScanScheduled) return;
    bgScanScheduled = true;
    const raf = window.requestAnimationFrame || function (cb) { return setTimeout(cb, 50); };
    raf(function () {
      bgScanScheduled = false;
      tagBackgroundImages();
    });
  }

  function syncObserver(shouldObserve) {
    if (shouldObserve && !observer && document.body) {
      tagBackgroundImages();
      observer = new MutationObserver(function () {
        scheduleBgScan();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    } else if (!shouldObserve && observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function notifyBadge(cfg, plan) {
    if (window.top !== window.self) return;
    try {
      chrome.runtime.sendMessage(
        {
          type: 'DUDT_TAB_BADGE',
          mode: cfg.mode,
          isActive: plan.isActive
        },
        function () {
          void chrome.runtime.lastError;
        }
      );
    } catch (_err) {
      // Ignore if extension context invalidated
    }
  }

  function applyTheme(redetectTone) {
    if (redetectTone && document.body) {
      detectPageTone();
    }

    const cfg = getActiveConfig();
    const plan = Engine.resolvePlan(cfg, lastNativeTone);
    const css = Engine.buildThemeCss(cfg, lastNativeTone, {
      hasRootBg: lastHasRootBg,
      hasBodyBg: lastHasBodyBg
    });

    if (!css) {
      const existing = document.getElementById(STYLE_ID);
      if (existing) existing.textContent = '';
      syncObserver(false);
      notifyBadge(cfg, plan);
      return plan;
    }

    const styleEl = ensureStyleElement();
    if (styleEl.textContent !== css) {
      styleEl.textContent = css;
    }

    syncObserver(plan.shouldInvert && window.top === window.self);
    notifyBadge(cfg, plan);
    return plan;
  }

  function loadAndApply() {
    chrome.storage.local.get(
      [Engine.STORAGE_KEYS.GLOBAL, Engine.STORAGE_KEYS.SITES],
      function (result) {
        if (chrome.runtime.lastError) return;
        currentGlobal = Engine.normalizeConfig(result[Engine.STORAGE_KEYS.GLOBAL]);
        currentSites = result[Engine.STORAGE_KEYS.SITES] || {};
        applyTheme(Boolean(document.body));
      }
    );
  }

  // Initial early application at document_start
  loadAndApply();

  // Re-evaluate native tone once DOM is ready and after SPA hydration
  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      function () {
        applyTheme(true);
      },
      { once: true }
    );
  }

  window.addEventListener(
    'load',
    function () {
      applyTheme(true);
      setTimeout(function () {
        applyTheme(true);
      }, 450);
    },
    { once: true }
  );

  // Sync live changes across all tabs when storage updates
  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== 'local') return;
    let changed = false;
    if (changes[Engine.STORAGE_KEYS.GLOBAL]) {
      currentGlobal = Engine.normalizeConfig(changes[Engine.STORAGE_KEYS.GLOBAL].newValue);
      changed = true;
    }
    if (changes[Engine.STORAGE_KEYS.SITES]) {
      currentSites = changes[Engine.STORAGE_KEYS.SITES].newValue || {};
      changed = true;
    }
    if (changed) {
      previewConfig = null;
      applyTheme(Boolean(document.body));
    }
  });

  // ---------------------------------------------------------------------------
  // AI Theme Advisor: measure compact page signals for the model (v1.1.0)
  // ---------------------------------------------------------------------------

  function parseRgba(css) {
    const m = css && css.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
    if (!m) return null;
    let a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (m[4] && m[4].endsWith('%')) a = a / 100;
    return { r: +m[1], g: +m[2], b: +m[3], a: a };
  }

  function toHex(c) {
    return '#' + [c.r, c.g, c.b].map(function (v) {
      return Math.round(v).toString(16).padStart(2, '0');
    }).join('');
  }

  // WCAG relative luminance (linearized sRGB)
  function relLum(c) {
    const f = function (v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }

  function contrastRatio(a, b) {
    const la = relLum(a);
    const lb = relLum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  function effectiveBg(el) {
    let node = el;
    while (node && node.nodeType === 1) {
      const c = parseRgba(getComputedStyle(node).backgroundColor);
      if (c && c.a >= 0.5) return c;
      node = node.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }

  function collectSignals() {
    const toneInfo = detectPageTone();
    const body = document.body;
    const out = {
      hostname: hostname,
      path: location.pathname.slice(0, 80),
      title: (document.title || '').slice(0, 120),
      detected_native_tone: toneInfo.tone,
      os_prefers_dark: window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches,
      local_hour: new Date().getHours(),
      meta_color_scheme: (document.querySelector('meta[name="color-scheme"]') || {}).content || null,
      meta_theme_color: (document.querySelector('meta[name="theme-color"]') || {}).content || null
    };
    if (!body) return out;

    const bodyBg = effectiveBg(body);
    const bodyText = parseRgba(getComputedStyle(body).color) || { r: 0, g: 0, b: 0, a: 1 };
    out.body_background = toHex(bodyBg);
    out.body_text_color = toHex(bodyText);
    out.body_text_contrast = Math.round(contrastRatio(bodyText, bodyBg) * 10) / 10;

    // Dominant background colors weighted by area
    const areas = {};
    const blocks = body.querySelectorAll('header, nav, main, aside, article, section, footer, div');
    for (let i = 0; i < blocks.length && i < 400; i++) {
      const el = blocks[i];
      const c = parseRgba(getComputedStyle(el).backgroundColor);
      if (!c || c.a < 0.5) continue;
      const r = el.getBoundingClientRect();
      const area = Math.max(0, r.width) * Math.max(0, r.height);
      if (area < 400) continue;
      const hex = toHex(c);
      areas[hex] = (areas[hex] || 0) + area;
    }
    out.dominant_backgrounds = Object.keys(areas)
      .sort(function (a, b) { return areas[b] - areas[a]; })
      .slice(0, 5);

    // Text contrast sample
    const textEls = body.querySelectorAll('p, li, a, span, td, h1, h2, h3, label, small');
    const ratios = [];
    for (let i = 0; i < textEls.length && ratios.length < 160; i++) {
      const el = textEls[i];
      if (!el.firstChild || el.firstChild.nodeType !== 3 || !el.textContent.trim()) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const fg = parseRgba(cs.color);
      if (!fg) continue;
      ratios.push(contrastRatio(fg, effectiveBg(el)));
    }
    ratios.sort(function (a, b) { return a - b; });
    if (ratios.length) {
      out.text_contrast_sample = {
        count: ratios.length,
        min: Math.round(ratios[0] * 10) / 10,
        median: Math.round(ratios[Math.floor(ratios.length / 2)] * 10) / 10,
        pct_below_4_5: Math.round((ratios.filter(function (r) { return r < 4.5; }).length / ratios.length) * 100)
      };
    }

    let bigImages = 0;
    const imgs = body.querySelectorAll('img');
    for (let i = 0; i < imgs.length && i < 500; i++) {
      if (imgs[i].width >= 120 && imgs[i].height >= 80) bigImages++;
    }
    const text = (body.innerText || '').slice(0, 200000);
    out.content = {
      words: text.split(/\s+/).filter(Boolean).length,
      paragraphs: body.querySelectorAll('p').length,
      large_images: bigImages,
      videos: body.querySelectorAll('video').length,
      canvases: body.querySelectorAll('canvas').length,
      code_blocks: body.querySelectorAll('pre, code').length,
      tables: body.querySelectorAll('table').length,
      forms_inputs: body.querySelectorAll('input, textarea, select').length
    };
    const mainEl = body.querySelector('article, main, [role="main"]') || body;
    out.text_excerpt = (mainEl.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return out;
  }

  // ---------------------------------------------------------------------------
  // AI Page Repair (v1.2.0): find elements that look broken under the current theme.
  // All colors are reported in SCREEN space (after simulating the theme filter),
  // i.e. what the user actually sees.
  // ---------------------------------------------------------------------------

  const CLASS_OK = /^[A-Za-z_][\w-]*$/;

  function selectorFor(el) {
    if (el.id && CLASS_OK.test(el.id)) {
      try {
        if (document.querySelectorAll('#' + el.id).length === 1) return '#' + el.id;
      } catch (_e) { /* ignore */ }
    }
    const tag = el.tagName.toLowerCase();
    const classes = Array.prototype.filter.call(el.classList || [], function (c) {
      return CLASS_OK.test(c) && c.indexOf('dudt') !== 0 && c.length < 40;
    }).slice(0, 2);
    if (classes.length) return tag + '.' + classes.join('.');
    const parent = el.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      const pc = Array.prototype.filter.call(parent.classList || [], function (c) {
        return CLASS_OK.test(c) && c.indexOf('dudt') !== 0;
      }).slice(0, 2);
      if (parent.id && CLASS_OK.test(parent.id)) return '#' + parent.id + ' > ' + tag;
      if (pc.length) return parent.tagName.toLowerCase() + '.' + pc.join('.') + ' > ' + tag;
    }
    return null; // too generic to target safely
  }

  function screenHex(c, plan) {
    return Engine.toScreenColor(toHex(c), plan);
  }

  /** Average opaque color of a same-origin image, or null (cross-origin / not loaded). */
  function imageInk(img) {
    try {
      if (!img.complete || !img.naturalWidth) return null;
      const cv = document.createElement('canvas');
      cv.width = 24; cv.height = 24;
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0, 24, 24);
      const d = ctx.getImageData(0, 0, 24, 24).data;
      let r = 0, g = 0, b = 0, n = 0, transparent = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) { transparent++; continue; }
        r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
      }
      if (!n) return null;
      return { color: { r: r / n, g: g / n, b: b / n, a: 1 }, transparentPct: Math.round(transparent / 5.76) };
    } catch (_e) {
      return null; // tainted canvas
    }
  }

  function collectRepairCandidates() {
    const toneInfo = detectPageTone();
    const cfg = getActiveConfig();
    const plan = Engine.resolvePlan(cfg, toneInfo.tone);
    const body = document.body;
    const groups = {};
    const order = [];
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const pageBgScreen = body ? screenHex(effectiveBg(body), plan) : '#ffffff';
    const pageDark = Engine.contrastHex(pageBgScreen, '#000000') < 5;

    function add(kind, el, data, severity) {
      const sel = selectorFor(el);
      if (!sel || Engine.checkSelector(sel)) return;
      const key = kind + '|' + sel;
      let g = groups[key];
      if (!g) {
        let matches = 0;
        try { matches = document.querySelectorAll(sel).length; } catch (_e) { return; }
        g = groups[key] = Object.assign({ kind: kind, selector: sel, matches: matches, tag: el.tagName.toLowerCase(), severity: severity }, data);
        order.push(key);
      } else if (severity > g.severity) {
        Object.assign(g, data, { severity: severity });
      }
    }

    if (body) {
      // 1. Low-contrast text
      const textEls = body.querySelectorAll('p, li, a, span, td, th, h1, h2, h3, h4, label, small, dt, dd, div, button, font, b, strong, em');
      let checked = 0;
      for (let i = 0; i < textEls.length && checked < 1500; i++) {
        const el = textEls[i];
        let ownText = '';
        for (let n = el.firstChild; n; n = n.nextSibling) {
          if (n.nodeType === 3) ownText += n.nodeValue;
        }
        ownText = ownText.trim();
        if (ownText.length < 2) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        checked++;
        const fg = parseRgba(cs.color);
        if (!fg || fg.a < 0.3) continue;
        const fgS = screenHex(fg, plan);
        const bgS = screenHex(effectiveBg(el), plan);
        const ratio = Engine.contrastHex(fgS, bgS);
        const px = parseFloat(cs.fontSize) || 16;
        const bold = parseInt(cs.fontWeight, 10) >= 700;
        const need = px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
        if (ratio < need) {
          add('low_contrast_text', el, {
            sample_text: ownText.replace(/\s+/g, ' ').slice(0, 60),
            font_px: Math.round(px), bold: bold,
            screen: { fg: fgS, bg: bgS },
            contrast: Math.round(ratio * 100) / 100,
            required: need
          }, need - ratio);
        }
      }

      // 2. Glaring surfaces (bright boxes on a dark screen, or huge dark slabs on a light one)
      const boxes = body.querySelectorAll('div, section, aside, header, nav, footer, table, td, th, pre, code, input, textarea, select, button, li, form, fieldset, blockquote');
      for (let i = 0; i < boxes.length && i < 2500; i++) {
        const el = boxes[i];
        const c = parseRgba(getComputedStyle(el).backgroundColor);
        if (!c || c.a < 0.5) continue;
        const r = el.getBoundingClientRect();
        const area = r.width * r.height;
        if (area < 1500) continue;
        const bgS = screenHex(c, plan);
        const vsPage = Engine.contrastHex(bgS, pageBgScreen);
        const boxBright = Engine.contrastHex(bgS, '#000000') > 12;
        const areaPct = Math.round((area / (vw * vh)) * 1000) / 10;
        if ((pageDark && boxBright && vsPage > 3) || (!pageDark && !boxBright && vsPage > 6 && areaPct > 25)) {
          const fg = parseRgba(getComputedStyle(el).color);
          add('glaring_surface', el, {
            sample_text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
            area_pct: areaPct,
            screen: { bg: bgS, fg: fg ? screenHex(fg, plan) : null, page_bg: pageBgScreen },
            contrast_vs_page: Math.round(vsPage * 100) / 100
          }, vsPage / 3 + Math.min(areaPct, 50) / 50);
        }
      }

      // 3. Icons / logos that disappear into the background
      const svgs = body.querySelectorAll('svg');
      for (let i = 0; i < svgs.length && i < 300; i++) {
        const el = svgs[i];
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.width > 160 || r.height > 160) continue;
        const cs = getComputedStyle(el);
        const ink = parseRgba(cs.fill !== 'none' ? cs.fill : cs.stroke) || parseRgba(cs.color);
        if (!ink) continue;
        const inkS = screenHex(ink, plan);
        const bgS = screenHex(effectiveBg(el), plan);
        const ratio = Engine.contrastHex(inkS, bgS);
        if (ratio < 2) {
          add('invisible_icon', el, {
            sample_text: el.getAttribute('aria-label') || '',
            screen: { ink: inkS, bg: bgS }, contrast: Math.round(ratio * 100) / 100,
            counter_inverted: false
          }, 2 - ratio);
        }
      }
      const imgs = body.querySelectorAll('img');
      for (let i = 0; i < imgs.length && i < 300; i++) {
        const el = imgs[i];
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.width > 260 || r.height > 140) continue;
        const ink = imageInk(el);
        if (!ink || ink.transparentPct < 15) continue;
        // <img> is counter-inverted when the page is inverted, so its ink keeps original colors
        const inkS = plan.shouldInvert ? toHex(ink.color) : screenHex(ink.color, plan);
        const bgS = screenHex(effectiveBg(el), plan);
        const ratio = Engine.contrastHex(inkS, bgS);
        if (ratio < 2) {
          add('invisible_icon', el, {
            sample_text: el.alt || '',
            screen: { ink: inkS, bg: bgS }, contrast: Math.round(ratio * 100) / 100,
            transparent_pct: ink.transparentPct,
            counter_inverted: plan.shouldInvert
          }, 2 - ratio);
        }
      }

      // 4. Form borders that vanish
      const fields = body.querySelectorAll('input:not([type="hidden"]), textarea, select');
      for (let i = 0; i < fields.length && i < 200; i++) {
        const el = fields[i];
        const cs = getComputedStyle(el);
        if (parseFloat(cs.borderTopWidth) < 0.5) continue;
        const bc = parseRgba(cs.borderTopColor);
        if (!bc) continue;
        const bS = screenHex(bc, plan);
        const bgS = screenHex(effectiveBg(el.parentElement || el), plan);
        const ratio = Engine.contrastHex(bS, bgS);
        if (ratio < 1.6) {
          add('low_contrast_border', el, {
            sample_text: el.getAttribute('placeholder') || el.name || '',
            screen: { border: bS, bg: bgS }, contrast: Math.round(ratio * 100) / 100
          }, 1.6 - ratio);
        }
      }
    }

    const list = order.map(function (k) { return groups[k]; })
      .sort(function (a, b) { return b.severity - a.severity; })
      .slice(0, 25)
      .map(function (g, i) {
        const c = Object.assign({ id: 'c' + (i + 1) }, g);
        delete c.severity;
        return c;
      });

    return {
      context: {
        hostname: hostname,
        title: (document.title || '').slice(0, 100),
        mode: cfg.mode,
        theme: {
          mode: cfg.mode, brightness: cfg.brightness, contrast: cfg.contrast,
          sepia: cfg.sepia, grayscale: cfg.grayscale, forceInvert: cfg.forceInvert
        },
        native_tone: toneInfo.tone,
        page_inverted: plan.shouldInvert,
        screen_page_bg: pageBgScreen,
        screen_page_text: body ? screenHex(parseRgba(getComputedStyle(body).color) || { r: 0, g: 0, b: 0, a: 1 }, plan) : null
      },
      candidates: list
    };
  }

  // ---------------------------------------------------------------------------
  // Ad hiding (v1.3.0): collect ad-like elements for the AI to judge.
  // ---------------------------------------------------------------------------

  const AD_HOSTS = /(doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google|amazon-adsystem\.com|adnxs\.com|taboola\.com|outbrain\.com|criteo\.(com|net)|pubmatic\.com|rubiconproject\.com|openx\.net|media\.net|adsrvr\.org|moatads\.com|3lift\.com|sharethrough\.com|teads\.tv|yieldmo\.com|smartadserver\.com)/i;
  const AD_WORD = /(^|[-_\s])(ad|ads|adv|advert|advertisement|advertising|sponsor|sponsored|promo|promoted|banner|dfp|gpt|adslot|ad-slot|adunit|ad-unit|outbrain|taboola|commercial)([-_\s\d]|$)/i;
  const AD_LABEL = /^(ad|ads|advertisement|advertisements|sponsored|sponsored content|promoted|paid content|partner content|anzeige|publicité|publicidad)$/i;
  const POPUP_WORDS = /(cookie|consent|gdpr|subscribe|newsletter|sign up|sign in to continue|disable your ad ?blocker|turn off your ad ?blocker|notifications)/i;

  function hostOf(url) {
    try { return new URL(url, location.href).hostname.replace(/^www\./, ''); } catch (_e) { return ''; }
  }

  /** Climb to a sensible container: stop before something huge. */
  function adContainer(el) {
    let node = el;
    const vwh = (window.innerWidth || 1280) * (window.innerHeight || 800);
    for (let i = 0; i < 3 && node.parentElement && node.parentElement !== document.body; i++) {
      const p = node.parentElement;
      const r = p.getBoundingClientRect();
      if (r.width * r.height > vwh * 0.5 || p.children.length > 4) break;
      node = p;
    }
    return node;
  }

  function collectAdCandidates() {
    const body = document.body;
    const out = [];
    const seen = new Set();
    if (!body) return { context: { hostname: hostname }, candidates: out };
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const pageHost = hostname;

    function push(el, why) {
      if (!el || el === body || el === document.documentElement) return;
      if (!el.getClientRects().length) return; // already hidden (e.g. by a saved rule)
      const sel = selectorFor(el);
      if (!sel || Engine.checkSelector(sel) || seen.has(sel)) return;
      let matches = 0;
      try { matches = document.querySelectorAll(sel).length; } catch (_e) { return; }
      if (matches > 40) return; // too broad to hide safely
      seen.add(sel);
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const links = [];
      el.querySelectorAll('a[href]').forEach(function (a) {
        const h = hostOf(a.getAttribute('href'));
        if (h && h !== pageHost && links.indexOf(h) === -1 && links.length < 3) links.push(h);
      });
      const iframes = [];
      (el.tagName === 'IFRAME' ? [el] : Array.prototype.slice.call(el.querySelectorAll('iframe'))).slice(0, 3).forEach(function (f) {
        const h = hostOf(f.getAttribute('src') || '');
        if (h) iframes.push(h);
      });
      out.push({
        selector: sel,
        matches: matches,
        tag: el.tagName.toLowerCase(),
        why: why,
        id_class: ((el.id ? '#' + el.id + ' ' : '') + Array.prototype.slice.call(el.classList || []).slice(0, 4).join(' ')).trim().slice(0, 80),
        position: cs.position,
        z_index: cs.zIndex === 'auto' ? null : Number(cs.zIndex),
        size: Math.round(r.width) + 'x' + Math.round(r.height),
        area_pct: Math.round((Math.max(0, r.width) * Math.max(0, r.height) / (vw * vh)) * 1000) / 10,
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
        link_hosts: links,
        iframe_hosts: iframes
      });
    }

    // 1. iframes from ad networks
    body.querySelectorAll('iframe').forEach(function (f) {
      if (AD_HOSTS.test(f.getAttribute('src') || '') || /^google_ads_iframe/.test(f.id)) push(adContainer(f), 'ad-network iframe');
    });
    // 2. elements whose id/class says ad/sponsor/promo
    const all = body.querySelectorAll('div, aside, section, ins, li, article, figure, span');
    for (let i = 0; i < all.length && i < 5000 && out.length < 30; i++) {
      const el = all[i];
      const name = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
      if (!AD_WORD.test(name)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 20) continue;
      if (r.width * r.height > vw * vh * 0.6 && getComputedStyle(el).position !== 'fixed') continue;
      push(el, 'id/class mentions ad/sponsor/promo');
    }
    // 3. "Advertisement" / "Sponsored" labels -> their container
    const labels = body.querySelectorAll('span, div, p, small, label, b, strong, h2, h3, h4');
    for (let i = 0; i < labels.length && i < 6000 && out.length < 30; i++) {
      const el = labels[i];
      if (el.children.length) continue;
      const t = (el.textContent || '').trim();
      if (t.length > 25 || !AD_LABEL.test(t)) continue;
      push(adContainer(el.parentElement || el), 'labelled "' + t + '"');
    }
    // 4. fixed/sticky overlays and banners (popups, cookie walls, sticky ad bars)
    const fixedEls = body.querySelectorAll('div, aside, section, iframe, dialog, footer, header');
    for (let i = 0; i < fixedEls.length && i < 4000 && out.length < 30; i++) {
      const el = fixedEls[i];
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      const areaPct = (r.width * r.height) / (vw * vh);
      const text = (el.innerText || '').slice(0, 400);
      const isNav = el.tagName === 'HEADER' || el.tagName === 'NAV' || el.querySelector('nav') || el.getAttribute('role') === 'navigation';
      if (isNav && r.top < 5 && !POPUP_WORDS.test(text)) continue; // ordinary sticky site header
      if (areaPct > 0.15 || POPUP_WORDS.test(text) || (r.top > vh * 0.6 && r.height < vh * 0.4 && r.width > vw * 0.5)) {
        push(el, cs.position + ' overlay/banner');
      }
    }

    return {
      context: {
        hostname: hostname,
        title: (document.title || '').slice(0, 100),
        viewport: vw + 'x' + vh,
        scroll_locked: getComputedStyle(document.documentElement).overflow === 'hidden' || getComputedStyle(body).overflow === 'hidden'
      },
      candidates: out.slice(0, 30).map(function (c, i) { return Object.assign({ id: 'a' + (i + 1) }, c); })
    };
  }

  /** How many elements on this page the ad rules are hiding right now. */
  function countHiddenAds(cfg) {
    const sels = (cfg.hideAds ? Engine.BUILTIN_AD_SELECTORS : []).concat(cfg.adSelectors || []);
    const seenEls = new Set();
    sels.forEach(function (sel) {
      try {
        document.querySelectorAll(sel).forEach(function (el) { seenEls.add(el); });
      } catch (_e) { /* unsupported selector */ }
    });
    let n = 0;
    seenEls.forEach(function (el) {
      // count outermost hidden elements only
      let p = el.parentElement;
      while (p && !seenEls.has(p)) p = p.parentElement;
      if (!p) n++;
    });
    return n;
  }

  // YouTube: click "Skip ad" when it appears (only when ad hiding is on for youtube.com)
  if (/(^|\.)youtube\.com$/.test(hostname) && window.top === window.self) {
    const SKIP = '.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, button[id^="skip-button"], .ytp-ad-skip-button-container button';
    let skipObserver = null;
    let skipTimer = null;
    let adRate = null;
    let adVideo = null;
    const trySkip = function () {
      // Synthetic clicks are untrusted and newer YouTube builds may ignore them, so the seek below is the main path
      const btn = document.querySelector(SKIP);
      if (btn && btn.offsetParent !== null) btn.click();
      // Use the player that is actually showing an ad: the page can hold several .html5-video-player
      // elements (e.g. the hover-preview player on the home feed), and the first one is often not the main one
      const player = document.querySelector('.html5-video-player.ad-showing');
      const video = player && player.querySelector('video');
      if (video) {
        if (adRate === null) { adRate = { rate: video.playbackRate, muted: video.muted }; adVideo = video; }
        video.muted = true;
        try { if (video.playbackRate !== 16) video.playbackRate = 16; } catch (_e) { /* ignore */ }
        // Jump to the end of the ad; any length (long ads were left playing before)
        if (isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.2) {
          try { video.currentTime = video.duration - 0.1; } catch (_e) { /* ignore */ }
        }
      } else if (adRate !== null) {
        if (adVideo) {
          adVideo.playbackRate = adRate.rate || 1;
          adVideo.muted = adRate.muted;
        }
        adRate = null;
        adVideo = null;
      }
    };
    const syncSkip = function () {
      const on = getActiveConfig().hideAds;
      if (on && !skipObserver && document.documentElement) {
        skipObserver = new MutationObserver(trySkip);
        skipObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
        // Also poll: an ad's duration often loads after the last DOM mutation, so the observer alone can miss it
        skipTimer = setInterval(trySkip, 300);
        trySkip();
      } else if (!on && skipObserver) {
        skipObserver.disconnect();
        skipObserver = null;
        clearInterval(skipTimer);
        skipTimer = null;
      }
    };
    setInterval(syncSkip, 1000);
    setTimeout(syncSkip, 0);
  }

  // Handle direct popup requests (only top frame answers status queries)
  chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
    if (!message || !message.type) return;

    if (message.type === 'DUDT_COLLECT_AD_CANDIDATES') {
      if (window.top !== window.self) return;
      try {
        sendResponse(Object.assign({ ok: true }, collectAdCandidates()));
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message) });
      }
      return true;
    }

    if (message.type === 'DUDT_COLLECT_REPAIR_CANDIDATES') {
      if (window.top !== window.self) return;
      try {
        sendResponse(Object.assign({ ok: true }, collectRepairCandidates()));
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message) });
      }
      return true;
    }

    if (message.type === 'DUDT_COLLECT_SIGNALS') {
      if (window.top !== window.self) return;
      try {
        sendResponse({ ok: true, signals: collectSignals() });
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message) });
      }
      return true;
    }

    if (message.type === 'DUDT_GET_STATUS') {
      if (window.top !== window.self) return;
      const toneInfo = document.body ? detectPageTone() : { tone: lastNativeTone };
      const cfg = getActiveConfig();
      const plan = Engine.resolvePlan(cfg, toneInfo.tone);
      sendResponse({
        hostname: hostname,
        nativeTone: toneInfo.tone,
        plan: plan,
        adsHidden: countHiddenAds(cfg)
      });
      return true;
    }

    if (message.type === 'DUDT_PREVIEW_CONFIG') {
      previewConfig = message.config ? Engine.normalizeConfig(message.config) : null;
      const plan = applyTheme(Boolean(document.body));
      if (window.top === window.self) {
        sendResponse({ ok: true, nativeTone: lastNativeTone, plan: plan });
      }
      return true;
    }
  });
})();
