/**
 * AI Page Repair task (v1.2.0).
 *
 * Input:  { context, candidates } from content.js (elements that look broken under the
 *         current theme, with SCREEN-space colors, i.e. what the user actually sees).
 * Output: JSON fixes { target_id, selector, property, value, reason } that must follow
 *         REPAIR_SCHEMA, pass safety checks (whitelisted properties, strict value grammar,
 *         selectors limited to the flagged elements), and are then SIMULATED through the
 *         theme filter to check they really fix the problem. Failures go back to the model
 *         for one retry (handled by DudtAiAdvisor.runAdvisor).
 *
 * Needs shared/theme-engine.js and shared/ai-advisor.js loaded first (browser or Node).
 */
(function (root) {
  'use strict';

  const Engine = root.DudtThemeEngine;
  const Ai = root.DudtAiAdvisor;
  if (!Engine || !Ai) throw new Error('ai-repair.js needs theme-engine.js and ai-advisor.js first');

  const KINDS = ['low_contrast_text', 'glaring_surface', 'invisible_icon', 'low_contrast_border'];

  const REPAIR_SCHEMA = {
    type: 'object',
    properties: {
      summary: { type: 'string', maxLength: 200 },
      fixes: {
        type: 'array',
        maxItems: 30,
        items: {
          type: 'object',
          properties: {
            target_id: { type: 'string', pattern: '^c[0-9]{1,2}$' },
            selector: { type: 'string', maxLength: 200 },
            property: { type: 'string', enum: Engine.REPAIR_PROPS },
            value: { type: 'string', maxLength: 120 },
            reason: { type: 'string', maxLength: 140 }
          },
          required: ['target_id', 'selector', 'property', 'value', 'reason'],
          additionalProperties: false
        }
      },
      skipped: {
        type: 'array',
        maxItems: 30,
        items: {
          type: 'object',
          properties: {
            target_id: { type: 'string', pattern: '^c[0-9]{1,2}$' },
            reason: { type: 'string', maxLength: 140 }
          },
          required: ['target_id', 'reason'],
          additionalProperties: false
        }
      }
    },
    required: ['summary', 'fixes', 'skipped'],
    additionalProperties: false
  };

  const SYSTEM = [
    'You repair web pages that look broken after the "Dark or Un-Dark Themer" extension applied a theme.',
    'You get a list of flagged elements ("candidates"), each with an id, a CSS selector, a problem kind and the colors the user SEES on screen.',
    '',
    'Rules:',
    '- Only fix the candidates you are given. Use each candidate\'s id as target_id and copy its selector EXACTLY.',
    '- Every candidate must appear either in "fixes" (one or more declarations) or in "skipped" with a reason.',
    '- Allowed properties: ' + Engine.REPAIR_PROPS.join(', ') + '.',
    '- Colors (color, background-color, border-color, outline-color, fill, stroke) must be 6-digit hex like #e6e6e6, given in SCREEN space:',
    '  the color you want the user to see. The extension converts it through the theme filter for you.',
    '- filter: "none" or invert()/brightness()/contrast()/grayscale()/saturate()/hue-rotate()/drop-shadow(0 0 Npx #hex).',
    '- opacity 0.3-1; font-weight normal|bold|400-800; text-shadow, box-shadow, background-image may only be "none".',
    '- Never use url(), @import, expression, !important, braces or semicolons.',
    '',
    'Targets:',
    '- low_contrast_text: reach the candidate\'s "required" contrast ratio (4.5, or 3 for large text) against its background. Prefer changing color; keep hue if the text was colored (links stay blue-ish).',
    '- glaring_surface: a bright box on a dark screen (or a huge dark slab on a light one). Set background-color within 3:1 of screen.page_bg, and set color so its text stays >= 4.5:1.',
    '- invisible_icon: make it >= 3:1 against its background. For an <img> with counter_inverted=true, "filter: none" lets it invert with the page (dark ink becomes light); otherwise use filter: invert(1) or brightness(), or fill/color for inline SVG.',
    '- low_contrast_border: border-color >= 3:1 against the background.',
    '- Be minimal: fix the problem, keep the page\'s look.',
    '',
    'Reply with ONLY a JSON object matching this JSON schema. No markdown.',
    JSON.stringify(REPAIR_SCHEMA)
  ].join('\n');

  function buildUser(input) {
    return 'Page context:\n' + JSON.stringify(input.context) +
      '\n\nCandidates (' + input.candidates.length + '):\n' +
      input.candidates.map(function (c) { return JSON.stringify(c); }).join('\n');
  }

  // ---------------------------------------------------------------------------
  // Simulation: what will the user see after the fixes?
  // ---------------------------------------------------------------------------

  function planFor(context) {
    const cfg = Engine.normalizeConfig(context.theme || { mode: context.mode });
    return Engine.resolvePlan(cfg, context.native_tone);
  }

  const c01 = function (v) { return Math.min(1, Math.max(0, v)); };
  const num = function (s) {
    const n = parseFloat(s);
    return /%$/.test(s) ? n / 100 : n;
  };

  /** Apply an element-level CSS filter string to a page-space #hex color. */
  function applyElementFilter(hex, filterStr) {
    let c = Engine.hexToRgb(hex).map(function (v) { return v / 255; });
    if (!filterStr || filterStr === 'none') return hex;
    (filterStr.match(/[a-z-]+\([^)]*\)/g) || []).forEach(function (fn) {
      const name = fn.slice(0, fn.indexOf('('));
      const arg = fn.slice(fn.indexOf('(') + 1, -1).trim();
      if (name === 'invert') {
        const a = num(arg);
        c = c.map(function (v) { return c01(v * (1 - 2 * a) + a); });
      } else if (name === 'brightness') {
        const b = num(arg);
        c = c.map(function (v) { return c01(v * b); });
      } else if (name === 'contrast') {
        const k = num(arg);
        c = c.map(function (v) { return c01((v - 0.5) * k + 0.5); });
      } else if (name === 'grayscale' || name === 'saturate') {
        const amt = num(arg);
        const s = name === 'grayscale' ? 1 - amt : amt;
        const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        c = c.map(function (v) { return c01(l + (v - l) * s); });
      } else if (name === 'hue-rotate') {
        const th = (parseFloat(arg) * Math.PI) / 180;
        const co = Math.cos(th), si = Math.sin(th);
        const m = [0.213 + co * 0.787 - si * 0.213, 0.715 - co * 0.715 - si * 0.715, 0.072 - co * 0.072 + si * 0.928,
          0.213 - co * 0.213 + si * 0.143, 0.715 + co * 0.285 + si * 0.140, 0.072 - co * 0.072 - si * 0.283,
          0.213 - co * 0.213 - si * 0.787, 0.715 - co * 0.715 + si * 0.715, 0.072 + co * 0.928 + si * 0.072];
        c = [c01(m[0] * c[0] + m[1] * c[1] + m[2] * c[2]), c01(m[3] * c[0] + m[4] * c[1] + m[5] * c[2]), c01(m[6] * c[0] + m[7] * c[1] + m[8] * c[2])];
      }
    });
    return Engine.rgbToHex(c.map(function (v) { return v * 255; }));
  }

  function shadowColor(filterStr) {
    const m = /drop-shadow\([^)]*?(#[0-9a-fA-F]{6})\)/.exec(filterStr || '');
    return m ? m[1] : null;
  }

  /**
   * Simulate fixes on each candidate. Returns { results: {id: {resolved, before, after, detail}}, resolved, total }.
   * Works from the screen colors in the candidate, the page's theme plan, and the fixes' values.
   */
  function simulate(input, fixes) {
    const plan = planFor(input.context);
    const shown = function (screenHex) { return Engine.achievedScreenColor(screenHex, plan); };
    const results = {};
    let resolved = 0;

    input.candidates.forEach(function (cand) {
      const f = {};
      (fixes || []).forEach(function (x) { if (x.target_id === cand.id) f[x.property] = x.value; });
      const s = cand.screen || {};
      // element filter: page color -> element filter -> page filter
      const viaFilter = function (screenHex, counterInverted) {
        if (!f.filter || !screenHex) return screenHex;
        const pageColor = counterInverted ? screenHex : Engine.fromScreenColor(screenHex, plan);
        return Engine.toScreenColor(applyElementFilter(pageColor, f.filter), plan);
      };
      let ok = false;
      let detail = '';
      let after = null;

      if (cand.kind === 'low_contrast_text') {
        const fg = viaFilter(f.color ? shown(f.color) : s.fg);
        const bg = viaFilter(f['background-color'] ? shown(f['background-color']) : s.bg);
        after = Engine.contrastHex(fg, bg);
        const need = cand.required || 4.5;
        ok = after >= need - 0.01;
        detail = 'text ' + fg + ' on ' + bg + ' = ' + after.toFixed(2) + ':1 (needs ' + need + ':1)';
      } else if (cand.kind === 'glaring_surface') {
        const bg = viaFilter(f['background-color'] ? shown(f['background-color']) : s.bg);
        const fg = s.fg || f.color ? viaFilter(f.color ? shown(f.color) : s.fg) : null;
        const vsPage = Engine.contrastHex(bg, s.page_bg);
        const text = fg ? Engine.contrastHex(fg, bg) : null;
        after = vsPage;
        ok = vsPage <= 3.01 && (text === null || text >= 4.49);
        detail = 'surface ' + bg + ' vs page ' + s.page_bg + ' = ' + vsPage.toFixed(2) + ':1 (needs <= 3:1)' +
          (text !== null ? ', its text ' + fg + ' = ' + text.toFixed(2) + ':1 (needs 4.5:1)' : '');
      } else if (cand.kind === 'invisible_icon') {
        let ink = s.ink;
        const paint = f.fill || f.color || f.stroke;
        if (paint) ink = shown(paint);
        else if (f.filter) ink = viaFilter(s.ink, Boolean(cand.counter_inverted));
        let best = Engine.contrastHex(ink, s.bg);
        const sh = shadowColor(f.filter);
        if (sh) best = Math.max(best, Engine.contrastHex(Engine.toScreenColor(sh, plan), s.bg));
        after = best;
        ok = best >= 2.99;
        detail = 'icon ' + ink + ' on ' + s.bg + ' = ' + best.toFixed(2) + ':1 (needs 3:1)';
      } else if (cand.kind === 'low_contrast_border') {
        const b = f['border-color'] ? shown(f['border-color']) : s.border;
        after = Engine.contrastHex(b, s.bg);
        ok = after >= 2.99;
        detail = 'border ' + b + ' on ' + s.bg + ' = ' + after.toFixed(2) + ':1 (needs 3:1)';
      }
      if (ok) resolved++;
      results[cand.id] = { resolved: ok, before: cand.contrast != null ? cand.contrast : cand.contrast_vs_page, after: after == null ? null : Math.round(after * 100) / 100, detail: detail, touched: Object.keys(f).length > 0 };
    });
    return { results: results, resolved: resolved, total: input.candidates.length };
  }

  // ---------------------------------------------------------------------------
  // Validation: schema -> safety/reference (hard) -> completeness/simulation (soft)
  // ---------------------------------------------------------------------------

  function validate(raw, input) {
    const r = Ai.validateAgainst(raw, REPAIR_SCHEMA);
    const v = r.value;
    // Report schema errors AND reference/safety errors together, so one retry can fix all of them
    if (!v || typeof v !== 'object' || !Array.isArray(v.fixes)) return { ok: false, value: v, errors: r.errors, warnings: [] };
    const byId = {};
    input.candidates.forEach(function (c) { byId[c.id] = c; });
    const errors = r.errors.slice();
    const seen = {};
    v.fixes.forEach(function (fx, i) {
      const at = '$.fixes[' + i + ']';
      if (!fx || typeof fx !== 'object') return;
      const cand = byId[fx.target_id];
      if (!cand) { errors.push(at + ': unknown target_id "' + fx.target_id + '"'); return; }
      if (fx.selector !== cand.selector) errors.push(at + ': selector must be exactly "' + cand.selector + '" for ' + cand.id + ', got "' + fx.selector + '"');
      const se = Engine.checkSelector(fx.selector);
      if (se) errors.push(at + ': unsafe selector: ' + se);
      const de = Engine.checkDeclaration(fx.property, fx.value);
      if (de && Engine.REPAIR_PROPS.indexOf(fx.property) !== -1) errors.push(at + ': ' + de);
      const key = fx.target_id + '|' + fx.property;
      if (seen[key]) errors.push(at + ': duplicate ' + fx.property + ' for ' + fx.target_id);
      seen[key] = true;
    });
    (Array.isArray(v.skipped) ? v.skipped : []).forEach(function (sk, i) {
      if (sk && !byId[sk.target_id]) errors.push('$.skipped[' + i + ']: unknown target_id "' + sk.target_id + '"');
    });
    if (errors.length) return { ok: false, value: v, errors: errors, warnings: [] };

    const warnings = [];
    const fixedIds = {};
    v.fixes.forEach(function (fx) { fixedIds[fx.target_id] = true; });
    const skippedIds = {};
    v.skipped.forEach(function (sk) { skippedIds[sk.target_id] = true; });
    const sim = simulate(input, v.fixes);
    input.candidates.forEach(function (c) {
      if (!fixedIds[c.id] && !skippedIds[c.id]) {
        warnings.push(c.id + ' (' + c.kind + ', ' + c.selector + ') is neither in fixes nor in skipped');
      } else if (fixedIds[c.id] && !sim.results[c.id].resolved) {
        warnings.push(c.id + ' still fails after your fix: ' + sim.results[c.id].detail);
      }
    });
    v.simulation = sim;
    return { ok: true, value: v, errors: [], warnings: warnings };
  }

  /** Turn validated fixes into the repairs stored on a site rule. */
  function toRepairs(value) {
    return Engine.sanitizeRepairList((value.fixes || []).map(function (f) {
      return { selector: f.selector, property: f.property, value: f.value };
    }));
  }

  Ai.TASKS.repair = {
    name: 'page_repair',
    system: SYSTEM,
    schema: REPAIR_SCHEMA,
    buildUser: buildUser,
    validate: validate
  };

  root.DudtAiRepair = {
    KINDS: KINDS,
    REPAIR_SCHEMA: REPAIR_SCHEMA,
    SYSTEM_PROMPT: SYSTEM,
    validate: validate,
    simulate: simulate,
    applyElementFilter: applyElementFilter,
    toRepairs: toRepairs
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.DudtAiRepair;
})(typeof globalThis !== 'undefined' ? globalThis : this);
