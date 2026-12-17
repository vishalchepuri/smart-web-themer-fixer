/**
 * AI ad hiding task (v1.3.0).
 *
 * Input:  { context, candidates } from content.js collectAdCandidates(): ad-like elements
 *         (ad-network iframes, ad/sponsor class names, "Advertisement"/"Sponsored" labels,
 *         fixed overlays and sticky banners) with short descriptors.
 * Output: one decision per candidate { target_id, selector, verdict, action, confidence, reason }.
 *         Hidden elements get `display: none` via CSS. Nothing is removed from the DOM and
 *         no network request is blocked.
 *
 * Needs shared/theme-engine.js and shared/ai-advisor.js loaded first (browser or Node).
 */
(function (root) {
  'use strict';

  const Engine = root.DudtThemeEngine;
  const Ai = root.DudtAiAdvisor;
  if (!Engine || !Ai) throw new Error('ai-ads.js needs theme-engine.js and ai-advisor.js first');

  const VERDICTS = ['ad', 'sponsored_content', 'popup_overlay', 'cookie_banner', 'not_ad'];

  const ADS_SCHEMA = {
    type: 'object',
    properties: {
      summary: { type: 'string', maxLength: 200 },
      decisions: {
        type: 'array',
        maxItems: 30,
        items: {
          type: 'object',
          properties: {
            target_id: { type: 'string', pattern: '^a[0-9]{1,2}$' },
            selector: { type: 'string', maxLength: 200 },
            verdict: { type: 'string', enum: VERDICTS },
            action: { type: 'string', enum: ['hide', 'keep'] },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            reason: { type: 'string', maxLength: 140 }
          },
          required: ['target_id', 'selector', 'verdict', 'action', 'confidence', 'reason'],
          additionalProperties: false
        }
      }
    },
    required: ['summary', 'decisions'],
    additionalProperties: false
  };

  const SYSTEM = [
    'You decide which elements on a web page are ads or annoyances to hide, for the "Dark or Un-Dark Themer" extension.',
    'You get candidate elements found by heuristics. Many are real ads, but some are NOT (site navigation, article content, a site\'s own related-links box, a sticky header, a video player, comment sections).',
    '',
    'For EVERY candidate return one decision with its id as target_id and its selector copied EXACTLY.',
    'verdict: ad (display/programmatic ad, ad-network iframe), sponsored_content (paid/native/"promoted" content, Taboola/Outbrain style recommendation widgets),',
    '         popup_overlay (newsletter/app/adblock-wall/notification overlay), cookie_banner, or not_ad.',
    'action: "hide" or "keep". Hiding uses display:none. Never hide not_ad. Hiding real page content is much worse than leaving an ad, so keep anything uncertain.',
    'Signals: iframe_hosts from ad networks (doubleclick, googlesyndication, amazon-adsystem, taboola, outbrain, adnxs, criteo…) are strong;',
    'link_hosts pointing to other sites, labels like "Advertisement"/"Sponsored", and fixed position with high z-index covering the page are strong.',
    'Class names alone (e.g. "header", "promo-nav", "badge") are weak: check text and size.',
    'confidence 0-1 is how sure you are about the verdict. Only hide with confidence >= 0.6.',
    '',
    'Reply with ONLY a JSON object matching this JSON schema. No markdown.',
    JSON.stringify(ADS_SCHEMA)
  ].join('\n');

  function buildUser(input) {
    return 'Page: ' + JSON.stringify(input.context) +
      '\n\nCandidates (' + input.candidates.length + '):\n' +
      input.candidates.map(function (c) { return JSON.stringify(c); }).join('\n');
  }

  function validate(raw, input) {
    const r = Ai.validateAgainst(raw, ADS_SCHEMA);
    const v = r.value;
    if (!v || typeof v !== 'object' || !Array.isArray(v.decisions)) return { ok: false, value: v, errors: r.errors, warnings: [] };
    const byId = {};
    input.candidates.forEach(function (c) { byId[c.id] = c; });
    const errors = r.errors.slice();
    const seen = {};
    v.decisions.forEach(function (d, i) {
      if (!d || typeof d !== 'object') return;
      const at = '$.decisions[' + i + ']';
      const cand = byId[d.target_id];
      if (!cand) { errors.push(at + ': unknown target_id "' + d.target_id + '"'); return; }
      if (d.selector !== cand.selector) errors.push(at + ': selector must be exactly "' + cand.selector + '" for ' + cand.id + ', got "' + d.selector + '"');
      const se = Engine.checkSelector(d.selector);
      if (se) errors.push(at + ': unsafe selector: ' + se);
      if (seen[d.target_id]) errors.push(at + ': duplicate decision for ' + d.target_id);
      seen[d.target_id] = true;
      if (d.action === 'hide' && d.verdict === 'not_ad') errors.push(at + ': action "hide" contradicts verdict "not_ad"');
    });
    if (errors.length) return { ok: false, value: v, errors: errors, warnings: [] };

    const warnings = [];
    input.candidates.forEach(function (c) {
      if (!seen[c.id]) warnings.push(c.id + ' (' + c.selector + ') has no decision');
    });
    v.decisions.forEach(function (d) {
      if (d.action === 'hide' && d.confidence < 0.6) {
        warnings.push(d.target_id + ' is hidden with confidence ' + d.confidence + ' (< 0.6): keep it or justify a higher confidence');
      }
    });
    return { ok: true, value: v, errors: [], warnings: warnings };
  }

  /** Validated decisions -> what the site rule stores. */
  function toAdRule(value) {
    const hide = (value.decisions || []).filter(function (d) { return d.action === 'hide' && d.verdict !== 'not_ad' && d.confidence >= 0.6; });
    return {
      adSelectors: Engine.sanitizeSelectorList(hide.map(function (d) { return d.selector; })),
      unlockScroll: hide.some(function (d) { return d.verdict === 'popup_overlay' || d.verdict === 'cookie_banner'; })
    };
  }

  Ai.TASKS.ads = {
    name: 'ad_decisions',
    system: SYSTEM,
    schema: ADS_SCHEMA,
    buildUser: buildUser,
    validate: validate
  };

  root.DudtAiAds = {
    VERDICTS: VERDICTS,
    ADS_SCHEMA: ADS_SCHEMA,
    SYSTEM_PROMPT: SYSTEM,
    validate: validate,
    toAdRule: toAdRule
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.DudtAiAds;
})(typeof globalThis !== 'undefined' ? globalThis : this);
