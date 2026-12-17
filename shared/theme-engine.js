/**
 * Shared theme engine for Dark or Un-Dark Themer.
 * Loaded in content scripts, the popup UI, and the background service worker.
 */
(function (root) {
  'use strict';

  const STORAGE_KEYS = {
    GLOBAL: 'dudt_global',
    SITES: 'dudt_sites'
  };

  const MODES = {
    AUTO: 'auto',
    DARK: 'dark',
    OLED: 'oled',
    LIGHT: 'light',
    SEPIA: 'sepia'
  };

  const MODE_META = {
    auto: {
      id: 'auto',
      label: 'Original',
      shortLabel: 'ORIG',
      description: 'Keep the website in its native colors',
      badgeColor: '#64748b'
    },
    dark: {
      id: 'dark',
      label: 'Smart Dark',
      shortLabel: 'DARK',
      description: 'Darkens light pages while keeping natively dark sites natural',
      badgeColor: '#6366f1'
    },
    oled: {
      id: 'oled',
      label: 'OLED Black',
      shortLabel: 'OLED',
      description: 'Pure pitch-black backdrop with crisp contrast',
      badgeColor: '#0f172a'
    },
    light: {
      id: 'light',
      label: 'Un-Dark',
      shortLabel: 'LITE',
      description: 'Converts dark-only websites into crisp, readable light mode',
      badgeColor: '#f59e0b'
    },
    sepia: {
      id: 'sepia',
      label: 'Warm Read',
      shortLabel: 'WARM',
      description: 'Soft eye-comfort cream paper mode for long reading',
      badgeColor: '#b45309'
    }
  };

  const DEFAULT_CONFIG = {
    mode: MODES.AUTO,
    brightness: 100,
    contrast: 100,
    sepia: 0,
    grayscale: 0,
    forceInvert: false,
    tintColor: '#3b82f6',
    tintStrength: 0
  };

  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function normalizeConfig(raw) {
    const merged = Object.assign({}, DEFAULT_CONFIG, raw || {});
    if (!MODE_META[merged.mode]) {
      merged.mode = MODES.AUTO;
    }
    merged.brightness = clampNumber(merged.brightness, 50, 150, 100);
    merged.contrast = clampNumber(merged.contrast, 50, 150, 100);
    merged.sepia = clampNumber(merged.sepia, 0, 100, 0);
    merged.grayscale = clampNumber(merged.grayscale, 0, 100, 0);
    merged.forceInvert = Boolean(merged.forceInvert);
    // Colour tint (v1.3.0): the background colour the user should SEE, mixed in by tintStrength %
    merged.tintColor = /^#[0-9a-fA-F]{6}$/.test(String(merged.tintColor)) ? String(merged.tintColor).toLowerCase() : DEFAULT_CONFIG.tintColor;
    merged.tintStrength = clampNumber(merged.tintStrength, 0, 100, 0);
    // AI Page Repair fixes (v1.2.0): re-sanitized on every load, applied only in the mode they were made for
    merged.repairs = sanitizeRepairList(merged.repairs);
    merged.repairsMode = merged.repairs.length && MODE_META[merged.repairsMode] ? merged.repairsMode : null;
    // Ad hiding (v1.3.0): built-in list toggle + AI-found selectors, independent of the theme mode
    merged.hideAds = Boolean(merged.hideAds);
    merged.adSelectors = sanitizeSelectorList(merged.adSelectors);
    merged.unlockScroll = Boolean(merged.unlockScroll) && merged.adSelectors.length > 0;
    return merged;
  }

  function getHostname(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return '';
      }
      return parsed.hostname.replace(/^www\./, '').toLowerCase();
    } catch (_err) {
      return '';
    }
  }

  /**
   * Parse an rgb()/rgba() CSS color string and return relative luminance [0..1]
   * or null if transparent.
   */
  function parseColorLuminance(cssColor) {
    if (!cssColor || cssColor === 'transparent') return null;
    const match = cssColor.match(
      /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i
    );
    if (!match) return null;
    const alpha = match[4] !== undefined ? parseFloat(match[4]) : 1;
    if (alpha < 0.15) return null;
    const r = parseFloat(match[1]) / 255;
    const g = parseFloat(match[2]) / 255;
    const b = parseFloat(match[3]) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /**
   * Decide whether and how to invert the page based on requested mode and detected native tone.
   * @param {object} config - Normalized config
   * @param {'light'|'dark'|'unknown'} pageTone - Native tone of the website
   */
  function resolvePlan(config, pageTone) {
    const cfg = normalizeConfig(config);
    const tone = pageTone === 'dark' ? 'dark' : 'light';

    let shouldInvert = false;
    let invertAmount = 0.93;
    let colorScheme = null;
    let rootFallbackBg = null;
    let extraSepia = 0;
    let extraBrightness = 1;
    let extraContrast = 1;

    switch (cfg.mode) {
      case MODES.DARK:
        shouldInvert = cfg.forceInvert || tone === 'light';
        invertAmount = 0.93;
        extraContrast = shouldInvert ? 1.05 : 1;
        extraBrightness = shouldInvert ? 0.98 : 1;
        // When inverting, light native controls/scrollbars invert to dark
        colorScheme = shouldInvert ? 'light' : 'dark';
        rootFallbackBg = shouldInvert ? '#ffffff' : null;
        break;

      case MODES.OLED:
        shouldInvert = cfg.forceInvert || tone === 'light';
        invertAmount = 1;
        extraContrast = shouldInvert ? 1.08 : 1.12;
        extraBrightness = shouldInvert ? 0.98 : 0.88;
        colorScheme = shouldInvert ? 'light' : 'dark';
        rootFallbackBg = shouldInvert ? '#ffffff' : '#000000';
        break;

      case MODES.LIGHT:
        shouldInvert = cfg.forceInvert || tone === 'dark';
        // Near-full inversion + mild contrast keeps backgrounds crisp white and muted text sharp
        invertAmount = 0.99;
        extraContrast = shouldInvert ? 1.07 : 1;
        extraBrightness = shouldInvert ? 1.02 : 1;
        // When inverting, dark native controls/scrollbars invert to light
        colorScheme = shouldInvert ? 'dark' : 'light';
        rootFallbackBg = shouldInvert ? '#09090b' : null;
        break;

      case MODES.SEPIA:
        shouldInvert = cfg.forceInvert || tone === 'dark';
        invertAmount = 0.98;
        extraSepia = 34;
        extraBrightness = 0.98;
        extraContrast = shouldInvert ? 1.04 : 0.98;
        colorScheme = shouldInvert ? 'dark' : 'light';
        rootFallbackBg = shouldInvert ? '#09090b' : null;
        break;

      case MODES.AUTO:
      default:
        shouldInvert = false;
        break;
    }

    const totalBrightness = Math.round(cfg.brightness * extraBrightness);
    const totalContrast = Math.round(cfg.contrast * extraContrast);
    const totalSepia = Math.min(100, cfg.sepia + extraSepia);
    const totalGrayscale = cfg.grayscale;

    const hasCustomSliders =
      totalBrightness !== 100 ||
      totalContrast !== 100 ||
      totalSepia !== 0 ||
      totalGrayscale !== 0;

    return {
      mode: cfg.mode,
      shouldInvert,
      invertAmount,
      colorScheme,
      rootFallbackBg,
      totalBrightness,
      totalContrast,
      totalSepia,
      totalGrayscale,
      repairsActive: cfg.repairs.length > 0 && cfg.repairsMode === cfg.mode,
      adsActive: cfg.hideAds || cfg.adSelectors.length > 0,
      tintActive: cfg.tintStrength > 0,
      isActive: cfg.mode !== MODES.AUTO || hasCustomSliders || cfg.tintStrength > 0 || (cfg.repairs.length > 0 && cfg.repairsMode === cfg.mode) ||
        cfg.hideAds || cfg.adSelectors.length > 0
    };
  }

  /**
   * Build the CSS stylesheet string to inject into the page.
   */
  function buildThemeCss(config, pageTone, options) {
    const opts = options || {};
    const plan = resolvePlan(config, pageTone);

    if (!plan.isActive) {
      return '';
    }

    const filters = [];
    if (plan.shouldInvert) {
      filters.push(`invert(${plan.invertAmount})`);
      filters.push('hue-rotate(180deg)');
    }
    if (plan.totalBrightness !== 100) {
      filters.push(`brightness(${(plan.totalBrightness / 100).toFixed(2)})`);
    }
    if (plan.totalContrast !== 100) {
      filters.push(`contrast(${(plan.totalContrast / 100).toFixed(2)})`);
    }
    if (plan.totalSepia > 0) {
      filters.push(`sepia(${(plan.totalSepia / 100).toFixed(2)})`);
    }
    if (plan.totalGrayscale > 0) {
      filters.push(`grayscale(${(plan.totalGrayscale / 100).toFixed(2)})`);
    }

    const lines = [];
    const htmlRules = [];
    if (filters.length > 0) {
      htmlRules.push(`filter: ${filters.join(' ')} !important;`);
    }
    if (plan.colorScheme) {
      htmlRules.push(`color-scheme: ${plan.colorScheme} !important;`);
    }
    if (plan.rootFallbackBg && !opts.hasRootBg && !opts.hasBodyBg) {
      htmlRules.push(`background-color: ${plan.rootFallbackBg} !important;`);
    }

    if (htmlRules.length > 0) {
      lines.push(`html { ${htmlRules.join(' ')} }`);
    }

    if (plan.shouldInvert) {
      // Preserve true colors of photos, videos, canvases, embeds, and leaf background-images
      lines.push(
        'img, video, canvas, iframe, embed, object, [data-dudt-bg-img="1"] {' +
          ' filter: invert(1) hue-rotate(180deg) !important;' +
          ' }'
      );
      // Prevent double re-inversion when media sits inside another tagged container
      lines.push(
        '[data-dudt-bg-img="1"] img, [data-dudt-bg-img="1"] video, [data-dudt-bg-img="1"] canvas,' +
          ' iframe img, iframe video, iframe canvas {' +
          ' filter: none !important;' +
          ' }'
      );
    }

    if (plan.tintActive) {
      lines.push(buildTintCss(normalizeConfig(config), pageTone, plan));
    }

    if (plan.adsActive) {
      const adCss = buildAdCss(normalizeConfig(config));
      if (adCss) lines.push('/* Ad hiding */\n' + adCss);
    }

    if (plan.repairsActive) {
      const repairCss = buildRepairCss(normalizeConfig(config).repairs, plan);
      if (repairCss) lines.push('/* AI Page Repair */\n' + repairCss);
    }

    return lines.join('\n');
  }

  /**
   * Resolve effective config for a hostname given globalConfig and siteConfigs map.
   */
  function getEffectiveConfig(hostname, globalConfig, siteConfigs) {
    const sites = siteConfigs || {};
    if (hostname && sites[hostname]) {
      return {
        config: normalizeConfig(sites[hostname]),
        scope: 'site'
      };
    }
    return {
      config: normalizeConfig(globalConfig),
      scope: 'global'
    };
  }




  // ---------------------------------------------------------------------------
  // Colour tint (v1.3.0). Makes the page background the colour the user asked for
  // ("make it blue", "navy with white text") while text stays readable.
  // A full-page overlay is blended in PAGE space (before the theme filter):
  //  - light-native page: multiply  -> white background becomes the overlay colour, dark text stays dark
  //  - dark-native page:  screen    -> black background becomes the overlay colour, light text stays light
  // The overlay colour is chosen with fromScreenColor so that, after the filter,
  // the background shows exactly the requested screen colour.
  // ---------------------------------------------------------------------------

  function mixHex(a, b, t) {
    const x = hexToRgb(a), y = hexToRgb(b);
    return rgbToHex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; }));
  }

  /** What the tint produces on screen: { bg, text, contrast }. */
  function tintPreview(config, pageTone) {
    const cfg = normalizeConfig(config);
    const plan = resolvePlan(cfg, pageTone);
    const lightNative = pageTone !== 'dark';
    const baseBg = toScreenColor(lightNative ? '#ffffff' : '#000000', plan);
    const text = toScreenColor(lightNative ? '#111111' : '#eeeeee', plan);
    const bg = mixHex(baseBg, cfg.tintColor, cfg.tintStrength / 100);
    return { bg: bg, text: text, contrast: contrastHex(text, bg), blend: lightNative ? 'multiply' : 'screen' };
  }

  function buildTintCss(cfg, pageTone, plan) {
    const pv = tintPreview(cfg, pageTone);
    const overlay = fromScreenColor(pv.bg, plan);
    return '/* Colour tint */\nhtml::after { content: ""; position: fixed; inset: 0; pointer-events: none;' +
      ' z-index: 2147483647; background: ' + overlay + ' !important; mix-blend-mode: ' + pv.blend + ' !important; }';
  }

  // ---------------------------------------------------------------------------
  // Ad hiding (v1.3.0). Hides elements with CSS; it does NOT block network requests.
  // ---------------------------------------------------------------------------

  /** Conservative built-in list (works without AI). Specific ad-network markers only. */
  const BUILTIN_AD_SELECTORS = [
    'ins.adsbygoogle',
    '[id^="google_ads_iframe"]',
    '[id^="div-gpt-ad"]',
    'iframe[src*="doubleclick.net"]',
    'iframe[src*="googlesyndication.com"]',
    'iframe[src*="amazon-adsystem.com"]',
    'iframe[src*="adnxs.com"]',
    'iframe[src*="taboola.com"]',
    'iframe[src*="outbrain.com"]',
    'div[id^="taboola-"]',
    'div.OUTBRAIN',
    '[data-ad-slot]',
    '[data-google-query-id]',
    '[aria-label="Advertisement"]',
    '[aria-label="advertisement"]',
    'div[data-testid="ad-slot"]',
    'shreddit-ad-post',
    'div.promotedlink',
    // YouTube feed / sidebar / banner ads (video ads are handled by the skipper in content.js)
    'ytd-ad-slot-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer',
    'ytd-display-ad-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    '#player-ads',
    '#masthead-ad',
    '.ytp-ad-overlay-container'
  ];

  function sanitizeSelectorList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length && out.length < 80; i++) {
      const sel = String(list[i] || '').trim();
      if (sel && !checkSelector(sel) && out.indexOf(sel) === -1) out.push(sel);
    }
    return out;
  }

  function buildAdCss(cfg) {
    const sels = (cfg.hideAds ? BUILTIN_AD_SELECTORS : []).concat(cfg.adSelectors || []);
    const lines = [];
    if (sels.length) {
      // One rule per selector so one unsupported selector can't void the others
      sels.forEach(function (sel) {
        lines.push(sel + ' { display: none !important; }');
      });
    }
    if (cfg.unlockScroll) {
      // Overlays often lock scrolling on <html>/<body>; undo that when we hide them
      lines.push('html, body { overflow: auto !important; position: static !important; }');
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // AI Page Repair support (v1.2.0)
  //  - Color math that simulates the page filter, so we know what the user
  //    actually SEES ("screen space"), and inverts it, so a fix asked for in
  //    screen space can be written into the page underneath the filter.
  //  - Safety: whitelist of properties, strict value grammar, selector checks.
  // ---------------------------------------------------------------------------

  function hexToRgb(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) {
      return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    }).join('');
  }

  const clamp01 = function (v) { return Math.min(1, Math.max(0, v)); };
  function mat(m, c) {
    return [
      clamp01(m[0] * c[0] + m[1] * c[1] + m[2] * c[2]),
      clamp01(m[3] * c[0] + m[4] * c[1] + m[5] * c[2]),
      clamp01(m[6] * c[0] + m[7] * c[1] + m[8] * c[2])
    ];
  }

  /** The filter chain buildThemeCss puts on <html>, as functions on [0..1] RGB. */
  function filterSteps(plan) {
    const steps = [];
    if (plan.shouldInvert) {
      const a = plan.invertAmount;
      steps.push(function (c) { return c.map(function (v) { return clamp01(v * (1 - 2 * a) + a); }); });
      // hue-rotate(180deg), CSS Filter Effects matrix with cos=-1, sin=0
      const H = [-0.574, 1.43, 0.144, 0.426, 0.43, 0.144, 0.426, 1.43, -0.856];
      steps.push(function (c) { return mat(H, c); });
    }
    if (plan.totalBrightness !== 100) {
      const b = plan.totalBrightness / 100;
      steps.push(function (c) { return c.map(function (v) { return clamp01(v * b); }); });
    }
    if (plan.totalContrast !== 100) {
      const k = plan.totalContrast / 100;
      steps.push(function (c) { return c.map(function (v) { return clamp01((v - 0.5) * k + 0.5); }); });
    }
    if (plan.totalSepia > 0) {
      const t = 1 - plan.totalSepia / 100;
      const S = [0.393 + 0.607 * t, 0.769 - 0.769 * t, 0.189 - 0.189 * t,
        0.349 - 0.349 * t, 0.686 + 0.314 * t, 0.168 - 0.168 * t,
        0.272 - 0.272 * t, 0.534 - 0.534 * t, 0.131 + 0.869 * t];
      steps.push(function (c) { return mat(S, c); });
    }
    if (plan.totalGrayscale > 0) {
      const t = 1 - plan.totalGrayscale / 100;
      const G = [0.2126 + 0.7874 * t, 0.7152 - 0.7152 * t, 0.0722 - 0.0722 * t,
        0.2126 - 0.2126 * t, 0.7152 + 0.2848 * t, 0.0722 - 0.0722 * t,
        0.2126 - 0.2126 * t, 0.7152 - 0.7152 * t, 0.0722 + 0.9278 * t];
      steps.push(function (c) { return mat(G, c); });
    }
    return steps;
  }

  /** Page color (#hex) -> what the user sees on screen under the theme filter. */
  function toScreenColor(hex, plan) {
    const rgb = hexToRgb(hex);
    if (!rgb) return null;
    let c = rgb.map(function (v) { return v / 255; });
    filterSteps(plan).forEach(function (f) { c = f(c); });
    return rgbToHex(c.map(function (v) { return v * 255; }));
  }

  /**
   * Screen color wanted (#hex) -> page color to write so it renders as close as
   * possible to that. Newton iterations with a numeric Jacobian (filters clamp).
   */
  function fromScreenColor(hex, plan) {
    const target = hexToRgb(hex);
    if (!target) return null;
    const steps = filterSteps(plan);
    if (!steps.length) return rgbToHex(target);
    const f = function (c) { steps.forEach(function (g) { c = g(c); }); return c; };
    const t = target.map(function (v) { return v / 255; });
    // Good first guess: invert+hue-rotate(180) is (nearly) its own inverse
    let x = hexToRgb(toScreenColor(hex, plan)).map(function (v) { return v / 255; });
    let best = x.slice();
    let bestErr = Infinity;
    for (let it = 0; it < 12; it++) {
      const y = f(x.slice());
      const r = [t[0] - y[0], t[1] - y[1], t[2] - y[2]];
      const err = Math.abs(r[0]) + Math.abs(r[1]) + Math.abs(r[2]);
      if (err < bestErr) { bestErr = err; best = x.slice(); }
      if (err < 0.002) break;
      const h = 0.01;
      const J = [];
      for (let j = 0; j < 3; j++) {
        const xp = x.slice();
        xp[j] = xp[j] + (xp[j] > 1 - h ? -h : h);
        const d = xp[j] - x[j];
        const yp = f(xp);
        J.push([(yp[0] - y[0]) / d, (yp[1] - y[1]) / d, (yp[2] - y[2]) / d]); // column j
      }
      // Solve J * dx = r (3x3, Cramer's rule); J[j][i] = dy_i/dx_j
      const a = [[J[0][0], J[1][0], J[2][0]], [J[0][1], J[1][1], J[2][1]], [J[0][2], J[1][2], J[2][2]]];
      const det3 = function (m) {
        return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
          m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
          m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      };
      const D = det3(a);
      if (Math.abs(D) < 1e-9) break;
      const dx = [0, 1, 2].map(function (k) {
        const m = a.map(function (row, i) { const rr = row.slice(); rr[k] = r[i]; return rr; });
        return det3(m) / D;
      });
      x = x.map(function (v, i) { return clamp01(v + dx[i]); });
    }
    return rgbToHex(best.map(function (v) { return v * 255; }));
  }

  function srgbLum(rgb) {
    const f = function (v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }

  /** WCAG contrast ratio between two #hex colors. */
  function contrastHex(a, b) {
    const ra = hexToRgb(a);
    const rb = hexToRgb(b);
    if (!ra || !rb) return null;
    const la = srgbLum(ra);
    const lb = srgbLum(rb);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  const REPAIR_COLOR_PROPS = ['color', 'background-color', 'border-color', 'outline-color', 'fill', 'stroke'];
  const REPAIR_PROPS = REPAIR_COLOR_PROPS.concat([
    'filter', 'opacity', 'font-weight', 'text-shadow', 'box-shadow', 'background-image'
  ]);
  const FILTER_FN = /^(invert\((0|1|0?\.\d+|\d{1,3}%)\)|brightness\((\d(\.\d+)?|\d{1,3}%)\)|contrast\((\d(\.\d+)?|\d{1,3}%)\)|grayscale\((0|1|0?\.\d+|\d{1,3}%)\)|saturate\((\d(\.\d+)?|\d{1,3}%)\)|hue-rotate\(-?\d{1,3}deg\)|drop-shadow\(0(px)? 0(px)? [0-3]px #[0-9a-fA-F]{6}\))$/;
  const BANNED = /url\s*\(|expression|@import|javascript:|behavio(u)?r|-moz-binding|[{};<>\\]|\/\*|!important/i;
  // Selectors may use the child combinator ">", so it is not banned there
  const SEL_BANNED = /url\s*\(|expression|@import|javascript:|behavio(u)?r|-moz-binding|[{};<\\]|\/\*|!important/i;

  /** Returns an error string, or '' if the selector is safe to inject. */
  function checkSelector(sel) {
    if (typeof sel !== 'string' || !sel.trim()) return 'selector is empty';
    if (sel.length > 200) return 'selector longer than 200 chars';
    if (SEL_BANNED.test(sel)) return 'selector contains a forbidden token ({ } ; < \\ @import url( comment or !important)';
    if (!/^[\w\s\-#.:>+~()[\]="'^$*|,]+$/.test(sel)) return 'selector has characters outside the allowed set';
    if (/^\s*(html|body|\*|:root)\s*$/i.test(sel)) return 'selector targets the whole page; only fix the flagged elements';
    return '';
  }

  /** Returns an error string, or '' if property/value are allowed. */
  function checkDeclaration(prop, value) {
    if (REPAIR_PROPS.indexOf(prop) === -1) return 'property "' + prop + '" is not allowed (allowed: ' + REPAIR_PROPS.join(', ') + ')';
    if (typeof value !== 'string' || !value.trim()) return 'value is empty';
    const v = value.trim();
    if (BANNED.test(v)) return 'value contains a forbidden token (url(, expression, @import, javascript:, { } ; or !important)';
    if (REPAIR_COLOR_PROPS.indexOf(prop) !== -1) {
      return /^#[0-9a-fA-F]{6}$/.test(v) ? '' : prop + ' must be a 6-digit hex color like #1a1a1a, got "' + v + '"';
    }
    if (prop === 'filter') {
      if (v === 'none') return '';
      const fns = v.match(/[a-z-]+\([^)]*\)/g) || [];
      if (!fns.length || fns.join(' ') !== v.replace(/\s+/g, ' ')) return 'filter must be "none" or space-separated invert()/brightness()/contrast()/grayscale()/saturate()/hue-rotate()/drop-shadow(0 0 Npx #hex)';
      for (let i = 0; i < fns.length; i++) {
        if (!FILTER_FN.test(fns[i])) return 'filter function "' + fns[i] + '" is not allowed';
      }
      return '';
    }
    if (prop === 'opacity') {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0.3 && n <= 1 ? '' : 'opacity must be a number between 0.3 and 1';
    }
    if (prop === 'font-weight') {
      return /^(normal|bold|[4-8]00)$/.test(v) ? '' : 'font-weight must be normal, bold or 400-800';
    }
    // text-shadow, box-shadow, background-image: only removal is allowed
    return v === 'none' ? '' : prop + ' may only be set to none';
  }

  function sanitizeRepairList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length && out.length < 60; i++) {
      const r = list[i];
      if (!r || typeof r !== 'object') continue;
      const sel = String(r.selector || '').trim();
      const prop = String(r.property || '').trim().toLowerCase();
      const value = String(r.value || '').trim();
      if (checkSelector(sel) || checkDeclaration(prop, value)) continue;
      out.push({ selector: sel, property: prop, value: value });
    }
    return out;
  }

  /**
   * Turn screen-space fixes into CSS under the current filter plan.
   * Colors are converted with fromScreenColor so they look as requested.
   */
  function buildRepairCss(repairs, plan) {
    return sanitizeRepairList(repairs).map(function (r) {
      let v = r.value;
      if (REPAIR_COLOR_PROPS.indexOf(r.property) !== -1) v = fromScreenColor(v, plan) || v;
      return r.selector + ' { ' + r.property + ': ' + v + ' !important; }';
    }).join('\n');
  }

  /** Screen color that a page fix will actually produce (fix -> page -> filter). */
  function achievedScreenColor(hex, plan) {
    return toScreenColor(fromScreenColor(hex, plan), plan);
  }

  const api = {
    STORAGE_KEYS,
    MODES,
    MODE_META,
    DEFAULT_CONFIG,
    normalizeConfig,
    getHostname,
    parseColorLuminance,
    resolvePlan,
    buildThemeCss,
    getEffectiveConfig,
    hexToRgb,
    rgbToHex,
    toScreenColor,
    fromScreenColor,
    achievedScreenColor,
    contrastHex,
    checkSelector,
    checkDeclaration,
    sanitizeRepairList,
    buildRepairCss,
    REPAIR_PROPS,
    REPAIR_COLOR_PROPS,
    BUILTIN_AD_SELECTORS,
    tintPreview,
    buildTintCss,
    sanitizeSelectorList,
    buildAdCss
  };

  root.DudtThemeEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
