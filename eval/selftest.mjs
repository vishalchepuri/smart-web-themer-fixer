#!/usr/bin/env node
/**
 * Offline self-test (no API key, no network). Uses a fake fetch that speaks the
 * Gemini SSE and Ollama NDJSON wire formats to check: streaming parse, schema
 * validation, the one-retry-with-errors loop, usage/cost accounting, and the
 * runner's expectation checks. These are NOT model results.
 *
 *   node eval/selftest.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkExpectations, checkRepair, checkAds } from './run-baseline.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
require(join(here, '..', 'shared', 'theme-engine.js'));
const Engine = globalThis.DudtThemeEngine;
const Ai = require(join(here, '..', 'shared', 'ai-advisor.js'));
const Repair = require(join(here, '..', 'shared', 'ai-repair.js'));
const AdsAi = require(join(here, '..', 'shared', 'ai-ads.js'));
const { readFileSync } = await import('node:fs');
const repairTasks = JSON.parse(readFileSync(join(here, 'repair-tasks.json'), 'utf8')).tasks;

const GOOD = {
  recommended_mode: 'sepia',
  confidence: 0.82,
  page_category: 'article',
  detected_tone: 'light',
  settings: { brightness: 95, contrast: 105, sepia: 20, grayscale: 0, forceInvert: false, tint: { color: '#3b82f6', strength: 0 } },
  contrast_issues: [{ issue: 'Body text is fine; captions are light gray.', severity: 'low' }],
  reasons: ['Long-form article read in the evening.'],
  summary: 'Warm Read keeps the long article comfortable at night.'
};

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('ok -', name);
}

/** Make a Response whose body arrives in awkward small chunks. */
function chunkedResponse(text, status = 200) {
  const enc = new TextEncoder();
  const bytes = enc.encode(text);
  const stream = new ReadableStream({
    start(ctrl) {
      for (let i = 0; i < bytes.length; i += 7) ctrl.enqueue(bytes.slice(i, i + 7));
      ctrl.close();
    }
  });
  return new Response(stream, { status });
}

function geminiSse(jsonText, usage) {
  const pieces = jsonText.match(/.{1,25}/gs);
  return pieces.map((p, i) => {
    const evt = { candidates: [{ content: { role: 'model', parts: [{ text: p }] }, ...(i === pieces.length - 1 ? { finishReason: 'STOP' } : {}) }] };
    if (i === pieces.length - 1) evt.usageMetadata = usage;
    return 'data: ' + JSON.stringify(evt) + '\r\n\r\n';
  }).join('');
}

await test('validator accepts a good reply and fenced JSON', () => {
  assert.equal(Ai.validateRecommendation(JSON.stringify(GOOD)).ok, true);
  assert.equal(Ai.validateRecommendation('Sure!\n```json\n' + JSON.stringify(GOOD) + '\n```').ok, true);
});

await test('validator reports enum, range, type, missing and extra-field errors', () => {
  const bad = structuredClone(GOOD);
  bad.recommended_mode = 'night';
  bad.settings.brightness = 200;
  bad.settings.contrast = 101.5;
  bad.confidence = '0.9';
  delete bad.summary;
  bad.extra = 1;
  const r = Ai.validateRecommendation(JSON.stringify(bad));
  assert.equal(r.ok, false);
  const all = r.errors.join('\n');
  for (const needle of ['recommended_mode', 'brightness: 200 is above maximum 150', 'expected integer', 'confidence: expected number', 'missing required field "summary"', 'unexpected field "extra"']) {
    assert.ok(all.includes(needle), 'missing error: ' + needle + '\n' + all);
  }
  assert.equal(Ai.validateRecommendation('not json').ok, false);
  assert.equal(Ai.validateRecommendation('{"a":').ok, false);
});

await test('gemini: streams tokens, retries once with the validation errors, sums usage', async () => {
  const bad = structuredClone(GOOD);
  bad.settings.brightness = 180;
  const bodies = [];
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push(url);
    bodies.push(JSON.parse(init.body));
    assert.equal(init.headers['x-goog-api-key'], 'test-key');
    const reply = bodies.length === 1 ? bad : GOOD;
    return chunkedResponse(geminiSse(JSON.stringify(reply), { promptTokenCount: 1000, candidatesTokenCount: 150, thoughtsTokenCount: 50 }));
  };
  let streamed = '';
  const events = [];
  const res = await Ai.runAdvisor({
    provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'test-key', fetchImpl,
    input: { user_goal: 'Comfortable reading', signals: { hostname: 'x.com' } },
    onToken: (t) => { streamed += t; },
    onEvent: (e) => events.push(e.type)
  });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  assert.equal(res.firstTryValid, false);
  assert.deepEqual(res.value, GOOD);
  assert.ok(urls[0].endsWith('/models/gemini-2.5-flash:streamGenerateContent?alt=sse'));
  assert.equal(bodies[0].generationConfig.responseMimeType, 'application/json');
  assert.ok(bodies[0].generationConfig.responseJsonSchema);
  // retry conversation: user, model (previous bad reply), user (errors)
  const c = bodies[1].contents;
  assert.equal(c.length, 3);
  assert.equal(c[1].role, 'model');
  assert.ok(c[2].parts[0].text.includes('brightness: 180 is above maximum 150'));
  assert.equal(streamed, JSON.stringify(bad) + JSON.stringify(GOOD));
  assert.deepEqual(events, ['attempt_start', 'invalid', 'attempt_start', 'valid']);
  assert.deepEqual(res.usage, { inputTokens: 2000, outputTokens: 400 });
  assert.ok(Math.abs(res.costUsd - (2000 * 0.3 + 400 * 2.5) / 1e6) < 1e-12);
  assert.ok(res.firstTokenMs != null && res.latencyMs >= res.firstTokenMs);
});

await test('gemini: two invalid replies -> ok=false after exactly 2 calls', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return chunkedResponse(geminiSse('{"recommended_mode":"dark"}', { promptTokenCount: 10, candidatesTokenCount: 5 })); };
  const res = await Ai.runAdvisor({ provider: 'gemini', model: 'gemini-2.5-flash-lite', apiKey: 'k', fetchImpl, input: {} });
  assert.equal(res.ok, false);
  assert.equal(calls, 2);
  assert.ok(res.errors.some((e) => e.includes('missing required field')));
});

await test('gemini: falls back to prompt-only JSON if the API rejects responseJsonSchema', async () => {
  const bodies = [];
  const fetchImpl = async (_u, init) => {
    const b = JSON.parse(init.body);
    bodies.push(b);
    if (b.generationConfig.responseJsonSchema) {
      return new Response('{"error":{"message":"Invalid JSON payload received. Unknown name \\"responseJsonSchema\\""}}', { status: 400 });
    }
    return chunkedResponse(geminiSse(JSON.stringify(GOOD), { promptTokenCount: 1, candidatesTokenCount: 1 }));
  };
  const res = await Ai.runAdvisor({ provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'k', fetchImpl, input: {} });
  assert.equal(res.ok, true);
  assert.equal(bodies.length, 2);
});

await test('gemini: 429 backs off and then succeeds (not counted as a retry)', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return new Response('quota', { status: 429 });
    return chunkedResponse(geminiSse(JSON.stringify(GOOD), { promptTokenCount: 1, candidatesTokenCount: 1 }));
  };
  const t = Date.now();
  const res = await Ai.runAdvisor({ provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'k', fetchImpl, input: {} });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 1);
  assert.ok(Date.now() - t >= 1900);
});

await test('ollama: NDJSON stream with schema in `format`', async () => {
  let body;
  const fetchImpl = async (url, init) => {
    assert.equal(url, 'http://localhost:11434/api/chat');
    body = JSON.parse(init.body);
    const text = JSON.stringify(GOOD);
    const lines = text.match(/.{1,30}/gs).map((p) => JSON.stringify({ message: { role: 'assistant', content: p }, done: false }));
    lines.push(JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 900, eval_count: 120 }));
    return chunkedResponse(lines.join('\n') + '\n');
  };
  const res = await Ai.runAdvisor({ provider: 'ollama', model: 'llama3.2', fetchImpl, input: {} });
  assert.equal(res.ok, true);
  assert.equal(body.stream, true);
  assert.equal(body.format.type, 'object');
  assert.equal(body.messages[0].role, 'system');
  assert.deepEqual(res.usage, { inputTokens: 900, outputTokens: 120 });
  assert.equal(res.costUsd, 0);
});

await test('openai: SSE stream with strict json_schema, retry on invalid, usage', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer sk-test');
    const b = JSON.parse(init.body);
    bodies.push(b);
    const reply = bodies.length === 1 ? '{"recommended_mode":"night"}' : JSON.stringify(GOOD);
    const lines = reply.match(/.{1,20}/gs).map((p) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: p }, finish_reason: null }] }));
    lines.push('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
    lines.push('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 800, completion_tokens: 100 } }));
    lines.push('data: [DONE]');
    return chunkedResponse(lines.join('\n\n') + '\n\n');
  };
  const res = await Ai.runAdvisor({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'sk-test', fetchImpl, input: {} });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  const rf = bodies[0].response_format;
  assert.equal(rf.type, 'json_schema');
  assert.equal(rf.json_schema.strict, true);
  assert.ok(!JSON.stringify(rf.json_schema.schema).includes('maxLength'));
  assert.equal(bodies[0].stream_options.include_usage, true);
  assert.equal(bodies[1].messages.length, 4); // system, user, assistant(bad), user(errors)
  assert.ok(bodies[1].messages[3].content.includes('recommended_mode'));
  assert.deepEqual(res.usage, { inputTokens: 1600, outputTokens: 200 });
  assert.ok(Math.abs(res.costUsd - (1600 * 0.1 + 200 * 0.5) / 1e6) < 1e-12);
});

await test('openai: falls back to JSON mode if the schema is rejected', async () => {
  const types = [];
  const fetchImpl = async (_u, init) => {
    const b = JSON.parse(init.body);
    types.push(b.response_format.type);
    if (b.response_format.type === 'json_schema') return new Response('{"error":{"message":"Invalid schema for response_format"}}', { status: 400 });
    return chunkedResponse('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(GOOD) } }] }) + '\n\ndata: [DONE]\n\n');
  };
  const res = await Ai.runAdvisor({ provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k', fetchImpl, input: {} });
  assert.equal(res.ok, true);
  assert.deepEqual(types, ['json_schema', 'json_object']);
});

await test('runner expectation checks', () => {
  assert.deepEqual(checkExpectations(GOOD, { modes: ['sepia', 'dark'], forceInvert: false }), []);
  const f = checkExpectations(GOOD, { modes: ['light'], min_contrast: 110, issue_severity: 'high' });
  assert.equal(f.length, 3);
});

await test('every baseline task has a valid shape', async () => {
  const { readFileSync } = await import('node:fs');
  const tf = JSON.parse(readFileSync(join(here, 'tasks.json'), 'utf8'));
  assert.ok(tf.tasks.length >= 10);
  const ids = new Set();
  for (const t of tf.tasks) {
    assert.ok(!ids.has(t.id)); ids.add(t.id);
    assert.ok(t.input.user_goal && t.input.signals.hostname);
    assert.ok(t.expect.modes.length && t.expect.modes.every((m) => Ai.MODES.includes(m)));
  }
});


// ------------------------------ Page Repair ------------------------------

await test('engine: screen-space color conversion round-trips under Smart Dark and Warm Read', () => {
  for (const cfg of [{ mode: 'dark' }, { mode: 'oled' }, { mode: 'sepia', brightness: 88 }, { mode: 'light' }]) {
    const plan = Engine.resolvePlan(Engine.normalizeConfig(cfg), cfg.mode === 'light' ? 'dark' : 'light');
    for (const hex of ['#d0d0d0', '#1e1e1e', '#4da3ff', '#777777']) {
      const back = Engine.achievedScreenColor(hex, plan);
      const ratio = Engine.contrastHex(hex, back);
      assert.ok(ratio < 1.25, `${cfg.mode} ${hex} -> ${back} (${ratio.toFixed(2)})`);
    }
  }
});

await test('engine: unsafe stored repairs are dropped; CSS is scoped and !important', () => {
  const cfg = Engine.normalizeConfig({ mode: 'dark', repairsMode: 'dark', repairs: [
    { selector: 'span.subtext', property: 'color', value: '#cfcfcf' },
    { selector: 'body', property: 'color', value: '#ffffff' },
    { selector: 'a', property: 'background-image', value: 'url(https://evil.example/x.png)' },
    { selector: 'a}body{display:none', property: 'color', value: '#ffffff' },
    { selector: 'div.x', property: 'position', value: 'fixed' },
    { selector: 'div.y', property: 'color', value: 'red; display:none' },
    { selector: 'nav.top > svg', property: 'fill', value: '#e0e0e0' }
  ] });
  assert.equal(cfg.repairs.length, 2);
  const css = Engine.buildThemeCss(cfg, 'light');
  assert.ok(/span\.subtext \{ color: #[0-9a-f]{6} !important; \}/.test(css));
  assert.ok(css.includes('nav.top > svg { fill:'));
  assert.ok(!/evil|display:none|position/.test(css));
  // fixes made for Smart Dark are not applied in Warm Read
  assert.ok(!Engine.buildThemeCss(Object.assign({}, cfg, { mode: 'sepia' }), 'light').includes('AI Page Repair'));
});

const hn = repairTasks.find((t) => t.id === 'hn-dark-faded-comments');
function goodHnFixes() {
  return {
    summary: 'Lift faded text, fix border',
    fixes: hn.input.candidates.map((c) => c.kind === 'low_contrast_border'
      ? { target_id: c.id, selector: c.selector, property: 'border-color', value: '#777777', reason: 'visible border' }
      : { target_id: c.id, selector: c.selector, property: 'color', value: c.screen.bg === '#ee670c' || /^#e/.test(c.screen.bg) ? '#000000' : '#d6d6d6', reason: 'readable' }),
    skipped: []
  };
}

await test('repair: a good reply validates and the simulation resolves every candidate', () => {
  const v = Repair.validate(JSON.stringify(goodHnFixes()), hn.input);
  assert.equal(v.ok, true, v.errors.join('\n'));
  assert.deepEqual(v.warnings, []);
  assert.equal(checkRepair(v.value, hn.input, hn.expect).fails.length, 0);
});

await test('repair: hard errors for wrong selector, unknown id, unsafe value, banned property', () => {
  const bad = goodHnFixes();
  bad.fixes[0].selector = 'div';
  bad.fixes[1].value = 'url(javascript:alert(1))';
  bad.fixes.push({ target_id: 'c99', selector: 'x', property: 'color', value: '#ffffff', reason: 'r' });
  bad.fixes.push({ target_id: 'c2', selector: bad.fixes[1].selector, property: 'position', value: 'fixed', reason: 'r' });
  const v = Repair.validate(JSON.stringify(bad), hn.input);
  assert.equal(v.ok, false);
  const all = v.errors.join('\n');
  for (const needle of ['selector must be exactly', 'forbidden token', 'unknown target_id "c99"', 'is not one of']) {
    assert.ok(all.includes(needle), 'missing: ' + needle + '\n' + all);
  }
});

await test('repair: soft warnings when a fix is too weak or a candidate is ignored', () => {
  const weak = goodHnFixes();
  const textIdx = weak.fixes.findIndex((f) => f.property === 'color' && f.value === '#d6d6d6');
  weak.fixes[textIdx].value = '#444444';
  const dropped = weak.fixes.pop();
  const v = Repair.validate(JSON.stringify(weak), hn.input);
  assert.equal(v.ok, true);
  assert.ok(v.warnings.some((w) => w.includes('still fails after your fix') && w.includes('needs 4.5:1')), v.warnings.join('\n'));
  assert.ok(v.warnings.some((w) => w.startsWith(dropped.target_id) && w.includes('neither in fixes nor in skipped')));
});

await test('repair: weak first reply -> retry with simulation feedback -> fixed (OpenAI stream)', async () => {
  const bodies = [];
  const fetchImpl = async (_u, init) => {
    const b = JSON.parse(init.body);
    bodies.push(b);
    const reply = bodies.length === 1
      ? (() => { const w = goodHnFixes(); w.fixes[0].value = '#555555'; return w; })()
      : goodHnFixes();
    return chunkedResponse('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(reply) } }] }) + '\n\ndata: [DONE]\n\n');
  };
  const res = await Ai.runAdvisor({ task: 'repair', provider: 'openai', model: 'gpt-6-luna', apiKey: 'k', fetchImpl, input: hn.input });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  assert.equal(res.firstTryValid, true); // schema-valid, just not good enough
  assert.equal(bodies[0].response_format.json_schema.name, 'page_repair');
  assert.ok(bodies[1].messages[3].content.includes('still fails after your fix'));
  assert.equal(res.value.simulation.resolved, hn.input.candidates.length);
});

await test('repair: every repair task is solvable and has valid candidates', () => {
  assert.ok(repairTasks.length >= 6);
  for (const t of repairTasks) {
    for (const c of t.input.candidates) {
      assert.equal(Engine.checkSelector(c.selector), '', t.id + ' ' + c.selector);
      assert.ok(Repair.KINDS.includes(c.kind));
    }
    assert.ok(t.expect.must_fix.length > 0);
  }
});

// ------------------------------ Ad hiding ------------------------------
const adTasks = JSON.parse(readFileSync(join(here, 'ad-tasks.json'), 'utf8')).tasks;
const news = adTasks.find((t) => t.id === 'news-site-display-ads');
function newsDecisions(over) {
  return {
    summary: 'Hide display ads and the Outbrain widget',
    decisions: news.input.candidates.map((c) => {
      const ad = news.expect.must_hide.includes(c.id);
      return Object.assign({ target_id: c.id, selector: c.selector, verdict: ad ? 'ad' : 'not_ad', action: ad ? 'hide' : 'keep', confidence: 0.9, reason: ad ? 'ad network' : 'site content' }, (over || {})[c.id]);
    })
  };
}

await test('ads: built-in list + AI selectors become display:none CSS, unsafe ones dropped', () => {
  const cfg = Engine.normalizeConfig({ hideAds: true, adSelectors: ['div.ad-slot-top', 'body', 'div{x}'], unlockScroll: true });
  assert.deepEqual(cfg.adSelectors, ['div.ad-slot-top']);
  const css = Engine.buildThemeCss(cfg, 'light');
  assert.ok(css.includes('ins.adsbygoogle { display: none !important; }'));
  assert.ok(css.includes('div.ad-slot-top { display: none !important; }'));
  assert.ok(css.includes('overflow: auto'));
  assert.ok(!/body \{ display|div\{x\}/.test(css));
  assert.equal(Engine.buildThemeCss(Engine.normalizeConfig({}), 'light'), '');
});

await test('ads: a correct reply validates; success = all ads hidden, no content hidden', () => {
  const v = AdsAi.validate(JSON.stringify(newsDecisions()), news.input);
  assert.equal(v.ok, true, v.errors.join('\n'));
  assert.deepEqual(v.warnings, []);
  const r = checkAds(v.value, news.expect);
  assert.deepEqual(r.fails, []);
  assert.equal(r.resolved, news.expect.must_hide.length);
});

await test('ads: hiding site content or "hide" on not_ad is caught', () => {
  const v = AdsAi.validate(JSON.stringify(newsDecisions({ a4: { action: 'hide' } })), news.input);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('contradicts verdict "not_ad"')));
  const v2 = AdsAi.validate(JSON.stringify(newsDecisions({ a6: { verdict: 'popup_overlay', action: 'hide' } })), news.input);
  assert.equal(v2.ok, true);
  assert.ok(checkAds(v2.value, news.expect).fails.some((f) => f.includes('a6 (content) hidden by mistake')));
});

await test('ads: low-confidence hides and missing decisions trigger the retry', async () => {
  const bodies = [];
  const fetchImpl = async (_u, init) => {
    bodies.push(JSON.parse(init.body));
    const d = bodies.length === 1 ? newsDecisions({ a7: { confidence: 0.4 } }) : newsDecisions();
    if (bodies.length === 1) d.decisions.pop();
    return chunkedResponse('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(d) } }] }) + '\n\ndata: [DONE]\n\n');
  };
  const res = await Ai.runAdvisor({ task: 'ads', provider: 'openai', model: 'gpt-6-luna', apiKey: 'k', fetchImpl, input: news.input });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  assert.equal(bodies[0].response_format.json_schema.name, 'ad_decisions');
  const fb = bodies[1].messages[3].content;
  assert.ok(fb.includes('has no decision') || fb.includes('confidence'), fb);
  assert.deepEqual(AdsAi.toAdRule(res.value).adSelectors.length, news.expect.must_hide.length);
});

// ------------------------------ Colour themes ------------------------------
await test('colour: a named colour with no tint triggers the retry; a navy tint renders dark and readable', async () => {
  const noTint = Object.assign(structuredClone(GOOD), { recommended_mode: 'sepia' });
  const navy = structuredClone(GOOD);
  navy.recommended_mode = 'dark';
  navy.settings.sepia = 0;
  navy.settings.tint = { color: '#1e3a8a', strength: 100 };
  const bodies = [];
  const fetchImpl = async (_u, init) => {
    bodies.push(JSON.parse(init.body));
    const reply = bodies.length === 1 ? noTint : navy;
    return chunkedResponse('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(reply) } }] }) + '\n\ndata: [DONE]\n\n');
  };
  const input = { user_goal: 'navy background with white text please', signals: { detected_native_tone: 'light' } };
  const res = await Ai.runAdvisor({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'k', fetchImpl, input });
  assert.equal(res.attempts, 2);
  assert.ok(bodies[1].messages[3].content.includes('asked for a colour ("navy")'));
  assert.deepEqual(res.value.settings.tint, { color: '#1e3a8a', strength: 100 });
  const pv = Engine.tintPreview({ mode: 'dark', tintColor: '#1e3a8a', tintStrength: 100 }, 'light');
  assert.equal(pv.bg, '#1e3a8a');
  assert.ok(pv.contrast >= 4.5);
  assert.deepEqual(checkExpectations(res.value, { modes: ['dark'], tint: { hue: [205, 245], min_strength: 50, dark_bg: true } }), []);
  const css = Engine.buildThemeCss(Engine.normalizeConfig({ mode: 'dark', tintColor: '#1e3a8a', tintStrength: 100 }), 'light');
  assert.ok(/html::after \{[^}]*mix-blend-mode: multiply/.test(css));
});

await test('colour: an unreadable tint is flagged; bad colour values are rejected by the schema', () => {
  const t = Ai.TASKS.theme;
  const bad = structuredClone(GOOD);
  bad.recommended_mode = 'dark';
  bad.settings.tint = { color: '#f5f5f5', strength: 100 }; // near-white background with light text
  const v = t.validate(JSON.stringify(bad), { user_goal: 'make it white', signals: { detected_native_tone: 'light' } });
  assert.ok(v.warnings.some((w) => w.includes('needs 4.5:1')), v.warnings.join('\n'));
  const wrong = structuredClone(GOOD);
  wrong.settings.tint = { color: 'blue', strength: 50 };
  assert.ok(t.validate(JSON.stringify(wrong), {}).errors.some((e) => e.includes('does not match pattern')));
});

console.log(`\n${passed} self-tests passed (offline; these are not model results).`);
