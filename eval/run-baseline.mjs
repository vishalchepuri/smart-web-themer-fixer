#!/usr/bin/env node
/**
 * Baseline runner for the AI features (Page Repair + Theme Advisor).
 *
 * Runs every task in eval/repair-tasks.json and eval/tasks.json on two (or more) models
 * through the SAME code the extension uses (shared/ai-advisor.js + shared/ai-repair.js:
 * streaming, schema validation, safety checks, simulation, one retry), then writes a
 * results table to RESULTS.md and the raw per-task log to eval/results/.
 *
 * Usage (Node 18+, no npm install needed):
 *   OPENAI_API_KEY=... node eval/run-baseline.mjs
 *   OPENAI_API_KEY=... node eval/run-baseline.mjs --models openai:gpt-6-luna,openai:gpt-5.4-nano
 *   GEMINI_API_KEY=... node eval/run-baseline.mjs --models gemini:gemini-3.5-flash,gemini:gemini-3.1-flash-lite
 *   node eval/run-baseline.mjs --models gemini:gemini-3.5-flash,ollama:llama3.2
 *
 * Options:
 *   --suite   repair | ads | theme | all  (default all)
 * The API key comes from OPENAI_API_KEY / GEMINI_API_KEY, or from config.local.js if present.
 *   --models  provider:model,...   (default openai:gpt-6-luna,openai:gpt-4o-mini)
 *   --tasks   path                 (default eval/tasks.json)
 *   --out     path                 (default RESULTS.md; use --out - to print only)
 *   --delay   ms between calls     (default 4500, keeps free-tier RPM happy)
 *   --limit   n                    run only the first n tasks
 *   --ollama-url url               (default http://localhost:11434)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const require = createRequire(import.meta.url);
require(join(repo, 'shared', 'theme-engine.js'));
const Ai = require(join(repo, 'shared', 'ai-advisor.js'));
const Repair = require(join(repo, 'shared', 'ai-repair.js'));
const Ads = require(join(repo, 'shared', 'ai-ads.js'));
// Optional git-ignored defaults (same file the extension popup reads)
try { require(join(repo, 'config.local.js')); } catch (_e) { /* not present */ }
const LOCAL = globalThis.DUDT_LOCAL_CONFIG || {};

function parseArgs(argv) {
  const a = {
    models: 'openai:gpt-6-luna,openai:gpt-4o-mini',
    tasks: join(here, 'tasks.json'),
    repairTasks: join(here, 'repair-tasks.json'),
    adTasks: join(here, 'ad-tasks.json'),
    suite: 'all',
    out: join(repo, 'RESULTS.md'),
    delay: 4500,
    limit: Infinity,
    ollamaUrl: process.env.OLLAMA_URL || 'http://localhost:11434'
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--models') { a.models = v; i++; }
    else if (k === '--tasks') { a.tasks = resolve(v); i++; }
    else if (k === '--suite') { a.suite = v; i++; }
    else if (k === '--out') { a.out = v === '-' ? null : resolve(v); i++; }
    else if (k === '--delay') { a.delay = Number(v); i++; }
    else if (k === '--limit') { a.limit = Number(v); i++; }
    else if (k === '--ollama-url') { a.ollamaUrl = v; i++; }
    else if (k === '-h' || k === '--help') { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]); process.exit(0); }
    else { console.error('Unknown option ' + k); process.exit(2); }
  }
  a.modelList = a.models.split(',').map((s) => {
    const idx = s.indexOf(':');
    if (idx === -1) return { provider: 'gemini', model: s.trim() };
    return { provider: s.slice(0, idx).trim(), model: s.slice(idx + 1).trim() };
  });
  return a;
}

/** Task success = valid JSON (after at most one retry) AND the answer meets the task's expectations. */
export function checkExpectations(value, expect) {
  const fails = [];
  if (!expect.modes.includes(value.recommended_mode)) {
    fails.push(`mode ${value.recommended_mode} not in [${expect.modes.join(', ')}]`);
  }
  if ('forceInvert' in expect && value.settings.forceInvert !== expect.forceInvert) {
    fails.push(`forceInvert should be ${expect.forceInvert}`);
  }
  if (expect.min_contrast != null && value.settings.contrast < expect.min_contrast) {
    fails.push(`contrast ${value.settings.contrast} < ${expect.min_contrast}`);
  }
  if (expect.min_issues != null && value.contrast_issues.length < expect.min_issues) {
    fails.push(`expected >= ${expect.min_issues} contrast issue(s)`);
  }
  if (expect.issue_severity && !value.contrast_issues.some((i) => i.severity === expect.issue_severity)) {
    fails.push(`expected a ${expect.issue_severity}-severity issue`);
  }
  if (expect.min_brightness != null && value.settings.brightness < expect.min_brightness) {
    fails.push(`brightness ${value.settings.brightness} < ${expect.min_brightness}`);
  }
  if (expect.min_grayscale != null && value.settings.grayscale < expect.min_grayscale) {
    fails.push(`grayscale ${value.settings.grayscale} < ${expect.min_grayscale}`);
  }
  if (expect.tint) {
    const t = value.settings.tint;
    const E = globalThis.DudtThemeEngine;
    const [r, g, b] = E.hexToRgb(t.color).map((v) => v / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let hue = 0;
    if (d) hue = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
    hue = (hue + 360) % 360;
    const [lo, hi] = expect.tint.hue;
    const inHue = lo <= hi ? hue >= lo && hue <= hi : hue >= lo || hue <= hi;
    if (!d || !inHue) fails.push(`tint ${t.color} (hue ${Math.round(hue)}) is not the requested colour`);
    if (t.strength < (expect.tint.min_strength || 1)) fails.push(`tint strength ${t.strength} < ${expect.tint.min_strength}`);
    if (expect.tint.dark_bg) {
      const pv = E.tintPreview({ mode: value.recommended_mode, tintColor: t.color, tintStrength: t.strength,
        brightness: value.settings.brightness, contrast: value.settings.contrast, sepia: value.settings.sepia,
        grayscale: value.settings.grayscale, forceInvert: value.settings.forceInvert }, 'light');
      if (E.contrastHex(pv.bg, '#000000') > 5) fails.push(`background ${pv.bg} is not dark`);
    }
  }
  return fails;
}

/** Ads success = every must_hide hidden and no must_keep hidden. */
export function checkAds(value, expect) {
  const hidden = new Set(Ads.toAdRule(value).adSelectors);
  const byId = {};
  value.decisions.forEach((d) => { byId[d.target_id] = d; });
  const isHidden = (id) => byId[id] && hidden.has(byId[id].selector);
  const missed = expect.must_hide.filter((id) => !isHidden(id));
  const wrong = expect.must_keep.filter((id) => isHidden(id));
  const fails = missed.map((id) => `${id} (ad) not hidden`).concat(wrong.map((id) => `${id} (content) hidden by mistake`));
  return { fails, resolved: expect.must_hide.length - missed.length, total: expect.must_hide.length, falseHides: wrong.length };
}

/** Repair success = every must_fix candidate resolved by the filter simulation. */
export function checkRepair(value, input, expect) {
  const sim = Repair.simulate(input, value.fixes);
  const fails = expect.must_fix.filter((id) => !sim.results[id].resolved).map((id) => `${id} not fixed: ${sim.results[id].detail}`);
  return { fails, resolved: sim.resolved, total: sim.total };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Per-request limit: a stalled reply/stream is aborted and counted as a failed attempt
const REQUEST_TIMEOUT_MS = 90000;
const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '–');
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function main() {
  const args = parseArgs(process.argv);
  const jobs = [];
  if (args.suite === 'all' || args.suite === 'repair') {
    JSON.parse(readFileSync(args.repairTasks, 'utf8')).tasks.slice(0, args.limit).forEach((t) => jobs.push({ suite: 'repair', t }));
  }
  if (args.suite === 'all' || args.suite === 'ads') {
    JSON.parse(readFileSync(args.adTasks, 'utf8')).tasks.slice(0, args.limit).forEach((t) => jobs.push({ suite: 'ads', t }));
  }
  if (args.suite === 'all' || args.suite === 'theme') {
    JSON.parse(readFileSync(args.tasks, 'utf8')).tasks.slice(0, args.limit).forEach((t) => jobs.push({ suite: 'theme', t }));
  }
  const keys = {
    openai: process.env.OPENAI_API_KEY || LOCAL.openaiKey || '',
    gemini: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || LOCAL.geminiKey || '',
    ollama: ''
  };
  if (args.modelList.some((m) => m.provider === 'openai') && !keys.openai) {
    console.error('No OpenAI key: set OPENAI_API_KEY or create config.local.js (see config.local.example.js).');
    process.exit(1);
  }
  if (args.modelList.some((m) => m.provider === 'gemini') && !keys.gemini) {
    console.error('GEMINI_API_KEY is not set. Get a free key at https://aistudio.google.com/apikey');
    process.exit(1);
  }

  const runs = [];
  for (const m of args.modelList) {
    console.log(`\n=== ${m.provider}:${m.model} (${jobs.length} tasks) ===`);
    for (const { suite, t: task } of jobs) {
      let row = { model: `${m.provider}:${m.model}`, suite, task: task.id };
      try {
        const res = await Ai.runAdvisor({
          task: suite,
          provider: m.provider,
          model: m.model,
          apiKey: keys[m.provider],
          baseUrl: m.provider === 'ollama' ? args.ollamaUrl
            : m.provider === 'openai' ? process.env.OPENAI_BASE_URL || undefined
            : process.env.GEMINI_BASE_URL || undefined,
          input: task.input,
          timeoutMs: REQUEST_TIMEOUT_MS,
          onEvent: (e) => {
            if (e.type === 'timeout') console.log(`  ${task.id}: attempt ${e.attempt} ${e.error}`);
            if (e.type === 'invalid') console.log(`  ${task.id}: attempt ${e.attempt} ${e.hard ? 'invalid' : 'needs work'} -> ${e.errors.slice(0, 2).join('; ')}`);
            if (e.type === 'rate_limited') console.log(`  ${task.id}: rate limited, waiting ${e.waitMs} ms`);
          }
        });
        const lastErr = (res.errors && res.errors[0]) || '';
        let fails = [/^timeout after/.test(lastErr) ? lastErr : 'invalid JSON after retry'];
        let resolved = null;
        let total = null;
        if (res.ok && suite === 'theme') fails = checkExpectations(res.value, task.expect);
        let falseHides = null;
        if (suite === 'repair') {
          total = task.input.candidates.length;
          resolved = 0;
          if (res.ok) ({ fails, resolved, total } = checkRepair(res.value, task.input, task.expect));
        }
        if (suite === 'ads') {
          total = task.expect.must_hide.length;
          resolved = 0;
          if (res.ok) ({ fails, resolved, total, falseHides } = checkAds(res.value, task.expect));
        }
        row = Object.assign(row, {
          ok: res.ok,
          success: res.ok && fails.length === 0,
          firstTryValid: res.firstTryValid,
          attempts: res.attempts,
          latencyMs: res.latencyMs,
          firstTokenMs: res.firstTokenMs,
          usage: res.usage,
          costUsd: res.costUsd,
          mode: suite === 'theme' && res.value ? res.value.recommended_mode : null,
          resolved, total, falseHides,
          fails,
          history: res.history
        });
        const what = suite === 'theme' ? `mode=${row.mode}` : suite === 'ads' ? `hid ${resolved}/${total} ads, ${falseHides || 0} false` : `fixed ${resolved}/${total}`;
        console.log(`  ${row.success ? 'PASS' : 'FAIL'} ${row.model} [${suite}] ${task.id}  ok=${res.ok}  ${what}  ${res.latencyMs}ms  attempts=${res.attempts}${fails.length ? '  (' + fails.slice(0, 2).join('; ') + ')' : ''}`);
      } catch (err) {
        row = Object.assign(row, { ok: false, success: false, firstTryValid: false, error: String(err.message || err), fails: ['request error'],
          resolved: suite === 'theme' ? null : 0,
          total: suite === 'repair' ? task.input.candidates.length : suite === 'ads' ? task.expect.must_hide.length : null });
        console.log(`  ERROR ${row.model} [${suite}] ${task.id}: ${row.error}`);
      }
      runs.push(row);
      if (args.delay > 0) await sleep(args.delay);
    }
  }

  // ---- aggregate ----
  const suites = [...new Set(jobs.map((j) => j.suite))];
  const summary = [];
  for (const m of args.modelList) {
    for (const suite of suites) {
    const id = `${m.provider}:${m.model}`;
    const rs = runs.filter((r) => r.model === id && r.suite === suite);
    const answered = rs.filter((r) => !r.error);
    const lat = answered.map((r) => r.latencyMs);
    const ftt = answered.map((r) => r.firstTokenMs).filter((x) => x != null);
    const tokIn = answered.reduce((s, r) => s + (r.usage ? r.usage.inputTokens : 0), 0);
    const tokOut = answered.reduce((s, r) => s + (r.usage ? r.usage.outputTokens : 0), 0);
    const costs = answered.map((r) => r.costUsd).filter((x) => x != null);
    const cost = costs.length ? costs.reduce((s, x) => s + x, 0) : null;
    const resolved = rs.reduce((s, r) => s + (r.resolved || 0), 0);
    const totalIssues = rs.reduce((s, r) => s + (r.total || 0), 0);
    summary.push({
      id,
      suite,
      n: rs.length,
      errors: rs.length - answered.length,
      success: rs.filter((r) => r.success).length,
      firstTryValid: rs.filter((r) => r.firstTryValid).length,
      finalValid: rs.filter((r) => r.ok).length,
      retries: rs.filter((r) => r.attempts === 2).length,
      issues: suite === 'repair' ? `${resolved}/${totalIssues} fixed (${pct(resolved, totalIssues)})`
        : suite === 'ads' ? `${resolved}/${totalIssues} ads hidden, ${rs.reduce((s, r) => s + (r.falseHides || 0), 0)} false hides`
        : '–',
      medLatency: median(lat),
      avgLatency: lat.length ? lat.reduce((s, x) => s + x, 0) / lat.length : null,
      medFirstToken: median(ftt),
      tokIn,
      tokOut,
      cost,
      costPer1k: cost != null && answered.length ? (cost / answered.length) * 1000 : null
    });
    }
  }

  const when = new Date().toISOString();
  const fmtS = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(2)} s`);
  const fmt$ = (x) => (x == null ? 'n/a' : `$${x.toFixed(x < 0.01 ? 5 : 3)}`);
  const suiteName = { repair: 'Page Repair', ads: 'Ad hiding', theme: 'Theme Advisor' };
  let md = `# AI baseline results: Page Repair, Ad hiding, Theme Advisor\n\n`;
  md += `Run: ${when} · ${jobs.length} tasks per model (${suites.map((x) => `${jobs.filter((j) => j.suite === x).length} ${suiteName[x]}`).join(', ')}) · runner \`eval/run-baseline.mjs\` · Node ${process.version}\n\n`;
  md += `| Model | Suite | Success | Valid JSON (1st try) | Valid JSON (after 1 retry) | Retries used | Issues fixed / ads hidden | Median latency | Avg latency | Median first token | Tokens in / out | Cost (list price) | Cost per 1k requests |\n`;
  md += `|---|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
  for (const s of summary) {
    md += `| \`${s.id}\` | ${suiteName[s.suite]} | ${s.success}/${s.n} (${pct(s.success, s.n)}) | ${pct(s.firstTryValid, s.n)} | ${pct(s.finalValid, s.n)} | ${s.retries} | ${s.issues} | ${fmtS(s.medLatency)} | ${fmtS(s.avgLatency)} | ${fmtS(s.medFirstToken)} | ${s.tokIn.toLocaleString()} / ${s.tokOut.toLocaleString()} | ${fmt$(s.cost)} | ${fmt$(s.costPer1k)} |\n`;
  }
  md += `\n**Definitions.** *Success (Page Repair)*: the reply is schema-valid and safe (after at most one retry) and every flagged element is fixed according to the extension's own filter simulation (text reaches 4.5:1, or 3:1 for large text; boxes within 3:1 of the page; icons and borders 3:1). *Success (Ad hiding)*: schema-valid and safe, every real ad hidden and no page content hidden. *Success (Theme Advisor)*: schema-valid and passes the task's expectations. *Valid JSON*: parses, matches the schema, and passes the safety checks (allowed properties, value grammar, selectors limited to the flagged elements). A retry is also used when a valid reply leaves an element unfixed. *Issues fixed*: flagged elements resolved over all repair tasks. *Latency*: wall time including the retry, streamed. *Cost*: token usage × list price (${Object.entries(Ai.PRICING).map(([k, v]) => `${k} $${v.input}/$${v.output}`).join(', ')} per 1M in/out tokens; checked 2026-12-16).\n`;
  if (summary.some((s) => s.errors)) md += `\nRequest errors (network/HTTP) count as failures: ${summary.filter((s) => s.errors).map((s) => `${s.id} ${s.suite}: ${s.errors}`).join(', ')}.\n`;

  const models = args.modelList.map((m) => `${m.provider}:${m.model}`);
  for (const suite of suites) {
    md += `\n## ${suiteName[suite]}: per-task results\n\n| Task | ${models.map((x) => `\`${x}\``).join(' | ')} |\n|---|${models.map(() => '---').join('|')}|\n`;
    for (const { t } of jobs.filter((j) => j.suite === suite)) {
      const cells = models.map((mid) => {
        const r = runs.find((x) => x.model === mid && x.task === t.id && x.suite === suite);
        if (!r) return '–';
        if (r.error) return 'error';
        const what = suite === 'repair' ? `${r.resolved}/${r.total} fixed`
          : suite === 'ads' ? `${r.resolved}/${r.total} ads${r.falseHides ? `, ${r.falseHides} false` : ''}`
          : (r.mode || 'invalid');
        return `${r.success ? '✅' : '❌'} ${what}${r.attempts === 2 ? ' (retry)' : ''}`;
      });
      md += `| ${t.id}${t.typed ? ' ✍️' : ''} | ${cells.join(' | ')} |\n`;
    }
  }
  if (suites.includes('theme')) md += `\n✍️ = typed free-text request.\n`;

  console.log('\n' + md);
  mkdirSync(join(here, 'results'), { recursive: true });
  const logPath = join(here, 'results', `run-${when.replace(/[:.]/g, '-')}.json`);
  writeFileSync(logPath, JSON.stringify({ when, args: { models: args.modelList, tasks: args.tasks }, summary, runs }, null, 2));
  console.log(`Raw log: ${logPath}`);
  if (args.out) {
    writeFileSync(args.out, md);
    console.log(`Table written to ${args.out}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
