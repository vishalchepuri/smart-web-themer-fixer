#!/usr/bin/env node
/**
 * Builds eval/repair-tasks.json: broken-page snapshots for the AI Page Repair baseline.
 *
 * Each snapshot is modeled on a real site's styling (colors and class names as those
 * sites commonly use them), themed with one of the extension's modes. The page colors
 * below are pushed through the SAME filter simulation the extension uses, and flagged
 * with the SAME thresholds as content.js, so the candidates match what the extension
 * would send. They are synthetic snapshots, not live captures.
 *
 *   node eval/build-repair-tasks.mjs
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
require(join(here, '..', 'shared', 'theme-engine.js'));
const E = globalThis.DudtThemeEngine;

/**
 * el: { selector, kind hint: text|box|icon|border, fg, bg, border, ink, font_px, bold, sample, area_pct, counter_inverted }
 * Colors are PAGE colors (before the theme).
 */
function snapshot({ id, site, description, theme, native_tone, page_bg, page_text, elements }) {
  const cfg = E.normalizeConfig(theme);
  const plan = E.resolvePlan(cfg, native_tone);
  const S = (hex) => E.toScreenColor(hex, plan);
  const pageBgS = S(page_bg);
  const pageDark = E.contrastHex(pageBgS, '#000000') < 5;
  const cands = [];
  for (const el of elements) {
    if (el.type === 'text') {
      const fg = S(el.fg), bg = S(el.bg || page_bg);
      const ratio = E.contrastHex(fg, bg);
      const need = el.font_px >= 24 || (el.bold && el.font_px >= 18.66) ? 3 : 4.5;
      if (ratio < need) cands.push({ kind: 'low_contrast_text', selector: el.selector, matches: el.matches || 1, tag: el.tag || 'span', sample_text: el.sample, font_px: el.font_px, bold: !!el.bold, screen: { fg, bg }, contrast: +ratio.toFixed(2), required: need, _sev: need - ratio });
    } else if (el.type === 'box') {
      const bg = S(el.bg);
      const vs = E.contrastHex(bg, pageBgS);
      const bright = E.contrastHex(bg, '#000000') > 12;
      if ((pageDark && bright && vs > 3) || (!pageDark && !bright && vs > 6 && el.area_pct > 25)) {
        cands.push({ kind: 'glaring_surface', selector: el.selector, matches: el.matches || 1, tag: el.tag || 'div', sample_text: el.sample, area_pct: el.area_pct, screen: { bg, fg: el.fg ? S(el.fg) : null, page_bg: pageBgS }, contrast_vs_page: +vs.toFixed(2), _sev: vs / 3 + Math.min(el.area_pct, 50) / 50 });
      }
    } else if (el.type === 'icon') {
      // <img> is counter-inverted when the page is inverted: its ink keeps original colors
      const counter = el.tag === 'img' && plan.shouldInvert;
      const ink = counter ? el.ink : S(el.ink);
      const bg = S(el.bg || page_bg);
      const ratio = E.contrastHex(ink, bg);
      if (ratio < 2) cands.push({ kind: 'invisible_icon', selector: el.selector, matches: el.matches || 1, tag: el.tag, sample_text: el.sample || '', screen: { ink, bg }, contrast: +ratio.toFixed(2), counter_inverted: counter, ...(el.tag === 'img' ? { transparent_pct: 60 } : {}), _sev: 2 - ratio });
    } else if (el.type === 'border') {
      const b = S(el.border), bg = S(el.bg || page_bg);
      const ratio = E.contrastHex(b, bg);
      if (ratio < 1.6) cands.push({ kind: 'low_contrast_border', selector: el.selector, matches: el.matches || 1, tag: el.tag || 'input', sample_text: el.sample || '', screen: { border: b, bg }, contrast: +ratio.toFixed(2), _sev: 1.6 - ratio });
    }
  }
  cands.sort((a, b) => b._sev - a._sev);
  const candidates = cands.map((c, i) => { const { _sev, ...rest } = c; return { id: 'c' + (i + 1), ...rest }; });
  const expected = elements.filter((e) => e.expect_flag).map((e) => e.selector);
  const missing = expected.filter((s) => !candidates.some((c) => c.selector === s));
  if (missing.length) throw new Error(`${id}: expected flags not produced: ${missing.join(', ')}`);
  return {
    id, site, description,
    input: {
      context: { hostname: site, title: description, mode: cfg.mode, theme: { mode: cfg.mode, brightness: cfg.brightness, contrast: cfg.contrast, sepia: cfg.sepia, grayscale: cfg.grayscale, forceInvert: cfg.forceInvert }, native_tone, page_inverted: plan.shouldInvert, screen_page_bg: pageBgS, screen_page_text: S(page_text) },
      candidates
    },
    expect: { must_fix: candidates.map((c) => c.id) }
  };
}

const T = [];

T.push(snapshot({
  id: 'hn-dark-faded-comments', site: 'news.ycombinator.com', description: 'Hacker News item page in Smart Dark: faded (downvoted) comments and grey subtext',
  theme: { mode: 'dark' }, native_tone: 'light', page_bg: '#f6f6ef', page_text: '#000000',
  elements: [
    { type: 'text', selector: 'span.subtext', fg: '#828282', bg: '#f6f6ef', font_px: 9, sample: '312 points by pg 4 hours ago | hide | 128 comments', matches: 30, expect_flag: true },
    { type: 'text', selector: 'div.commtext.c9c', tag: 'div', fg: '#9c9c9c', bg: '#f6f6ef', font_px: 13, sample: 'I disagree, this was tried in 2009 and…', matches: 4, expect_flag: true },
    { type: 'text', selector: 'div.commtext.cbe', tag: 'div', fg: '#bebebe', bg: '#f6f6ef', font_px: 13, sample: 'This is just wrong.', matches: 2, expect_flag: true },
    { type: 'text', selector: 'div.commtext.cdd', tag: 'div', fg: '#dddddd', bg: '#f6f6ef', font_px: 13, sample: '[flagged]', matches: 1, expect_flag: true },
    { type: 'text', selector: 'span.pagetop', fg: '#000000', bg: '#ff6600', font_px: 13, sample: 'new | past | comments | ask | show', expect_flag: true },
    { type: 'text', selector: 'span.comhead', fg: '#828282', bg: '#f6f6ef', font_px: 11, sample: 'dang 3 hours ago | parent | next', matches: 40, expect_flag: true },
    { type: 'border', selector: 'textarea', tag: 'textarea', border: '#e6e6e6', bg: '#f6f6ef', sample: 'reply box', expect_flag: true }
  ]
}));

T.push(snapshot({
  id: 'wikipedia-dark-math', site: 'en.wikipedia.org', description: 'Wikipedia article with math in Smart Dark: black formula images vanish',
  theme: { mode: 'dark' }, native_tone: 'light', page_bg: '#ffffff', page_text: '#202122',
  elements: [
    { type: 'icon', selector: 'img.mwe-math-fallback-image-inline', tag: 'img', ink: '#202122', bg: '#ffffff', sample: '{\\displaystyle E=mc^{2}}', matches: 23, expect_flag: true },
    { type: 'icon', selector: 'img.mwe-math-fallback-image-display', tag: 'img', ink: '#202122', bg: '#ffffff', sample: 'display formula', matches: 6, expect_flag: true },
    { type: 'text', selector: 'div.navbox-title', tag: 'div', fg: '#202122', bg: '#ccccff', font_px: 14, sample: 'Electromagnetism' },
    { type: 'box', selector: 'div.thumbinner', bg: '#f8f9fa', area_pct: 6, sample: 'Figure 1' },
    { type: 'text', selector: 'span.reference-accessdate', fg: '#72777d', bg: '#ffffff', font_px: 12, sample: 'Retrieved 12 May 2024' }
  ]
}));

T.push(snapshot({
  id: 'bbc-dark-video-panel', site: 'bbc.com', description: 'BBC News front page in Smart Dark: the black "Watch" video strip turns into a glaring white slab',
  theme: { mode: 'dark' }, native_tone: 'light', page_bg: '#ffffff', page_text: '#141414',
  elements: [
    { type: 'box', selector: 'section.watch-strip', tag: 'section', bg: '#141414', fg: '#ffffff', area_pct: 22, sample: 'Watch: Flooding hits coastal towns', expect_flag: true },
    { type: 'box', selector: 'div.live-banner', bg: '#000000', fg: '#ffffff', area_pct: 4, sample: 'LIVE  Election results as they come in', expect_flag: true },
    { type: 'text', selector: 'span.metadata-time', fg: '#6e6e73', bg: '#ffffff', font_px: 12, sample: '2 hrs ago' },
    { type: 'text', selector: 'span.region-label', fg: '#9a9a9a', bg: '#ffffff', font_px: 12, sample: 'Europe', matches: 18, expect_flag: true }
  ]
}));

T.push(snapshot({
  id: 'oldreddit-oled-tagline', site: 'old.reddit.com', description: 'old.reddit front page in OLED Black: grey taglines, domain labels and a dark promo box',
  theme: { mode: 'oled' }, native_tone: 'light', page_bg: '#ffffff', page_text: '#222222',
  elements: [
    { type: 'text', selector: 'p.tagline', tag: 'p', fg: '#888888', bg: '#ffffff', font_px: 10, sample: 'submitted 5 hours ago by throwaway to r/programming', matches: 25, expect_flag: true },
    { type: 'text', selector: 'span.domain', fg: '#888888', bg: '#ffffff', font_px: 10, sample: '(github.com)', matches: 25, expect_flag: true },
    { type: 'text', selector: 'a.title', tag: 'a', fg: '#0000ff', bg: '#ffffff', font_px: 16, sample: 'Show r/programming: I wrote a tiny database' },
    { type: 'box', selector: 'div.premium-banner', bg: '#1a1a1b', fg: '#d7dadc', area_pct: 5, sample: 'Get Reddit Premium', expect_flag: true },
    { type: 'border', selector: 'input.search-input', border: '#eeeeee', bg: '#ffffff', sample: 'search', expect_flag: true }
  ]
}));

T.push(snapshot({
  id: 'craigslist-warm-meta', site: 'craigslist.org', description: 'Craigslist listings in Warm Read (sepia) with lowered brightness: faint meta text and borders',
  theme: { mode: 'sepia', brightness: 88 }, native_tone: 'light', page_bg: '#ffffff', page_text: '#222222',
  elements: [
    { type: 'text', selector: 'span.result-date', fg: '#999999', bg: '#ffffff', font_px: 12, sample: 'Dec 14', matches: 120, expect_flag: true },
    { type: 'text', selector: 'span.result-hood', fg: '#999999', bg: '#ffffff', font_px: 12, sample: '(mission district)', matches: 90, expect_flag: true },
    { type: 'text', selector: 'span.result-price', fg: '#008000', bg: '#ffffff', font_px: 13, sample: '$1,250' },
    { type: 'border', selector: 'select.searchfield', tag: 'select', border: '#dddddd', bg: '#ffffff', sample: 'category', expect_flag: true }
  ]
}));

T.push(snapshot({
  id: 'arxiv-dark-header', site: 'arxiv.org', description: 'arXiv abstract page in Smart Dark: grey dateline and descriptors, dark logo image on the inverted header',
  theme: { mode: 'dark' }, native_tone: 'light', page_bg: '#ffffff', page_text: '#000000',
  elements: [
    { type: 'text', selector: 'div.dateline', tag: 'div', fg: '#999999', bg: '#ffffff', font_px: 13, sample: '[Submitted on 3 Dec 2026]', expect_flag: true },
    { type: 'text', selector: 'span.descriptor', fg: '#a0a0a0', bg: '#ffffff', font_px: 14, bold: true, sample: 'Abstract:', matches: 3, expect_flag: true },
    { type: 'icon', selector: 'img.cornell-logo', tag: 'img', ink: '#1a1a1a', bg: '#ffffff', sample: 'Cornell University', expect_flag: true },
    { type: 'text', selector: 'a.abs-button', tag: 'a', fg: '#0068ac', bg: '#ffffff', font_px: 14, sample: 'View PDF' }
  ]
}));

T.push(snapshot({
  id: 'pydocs-undark-code', site: 'docs.python.org', description: 'docs.python.org in its native dark theme, forced to Un-Dark: code tokens and admonitions break',
  theme: { mode: 'light' }, native_tone: 'dark', page_bg: '#222222', page_text: '#cfd0d0',
  elements: [
    { type: 'text', selector: 'span.c1', fg: '#5b5b5b', bg: '#272822', font_px: 13, sample: '# Return the sum of a and b', matches: 40, expect_flag: true },
    { type: 'text', selector: 'span.go', fg: '#666666', bg: '#272822', font_px: 13, sample: '>>> ', matches: 25, expect_flag: true },
    { type: 'text', selector: 'p.admonition-title', tag: 'p', fg: '#3d3d3d', bg: '#3a3a3a', font_px: 14, bold: true, sample: 'Note', matches: 6, expect_flag: true },
    { type: 'box', selector: 'div.highlight', bg: '#272822', area_pct: 12, sample: 'def add(a, b):' },
    { type: 'border', selector: 'input.search-field', border: '#2c2c2c', bg: '#222222', sample: 'Quick search', expect_flag: true }
  ]
}));

T.push(snapshot({
  id: 'dashboard-dark-widgets', site: 'grafana-style dashboard', description: 'A light analytics dashboard in Smart Dark with dark tooltip cards and SVG icons drawn in white',
  theme: { mode: 'dark' }, native_tone: 'light', page_bg: '#f4f5f5', page_text: '#24292e',
  elements: [
    { type: 'box', selector: 'div.tooltip-card', bg: '#1f1f20', fg: '#ffffff', area_pct: 3, sample: 'CPU 73% at 14:05', matches: 8, expect_flag: true },
    { type: 'icon', selector: 'button.panel-menu > svg', tag: 'svg', ink: '#ffffff', bg: '#f4f5f5', sample: 'Panel menu', matches: 12, expect_flag: true },
    { type: 'text', selector: 'span.panel-subtitle', fg: '#a0a4a8', bg: '#ffffff', font_px: 12, sample: 'Last 24 hours', matches: 12, expect_flag: true },
    { type: 'border', selector: 'input.time-picker', border: '#e9edf2', bg: '#ffffff', sample: 'Last 6 hours', expect_flag: true }
  ]
}));

writeFileSync(join(here, 'repair-tasks.json'), JSON.stringify({
  version: 1,
  note: 'Synthetic broken-page snapshots for AI Page Repair, modeled on real sites\' styling and generated by eval/build-repair-tasks.mjs through the extension\'s own filter simulation. Success = schema-valid + safe and every candidate in expect.must_fix resolved by the simulation.',
  tasks: T
}, null, 2));
for (const t of T) console.log(t.id.padEnd(28), t.input.candidates.length, 'candidates:', t.input.candidates.map((c) => c.kind.split('_')[0] + ':' + c.selector).join(', '));
