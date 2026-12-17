# AI Theme Advisor: baseline results

Run: 2026-12-16T15:10:19.747Z · 12 tasks from `eval/tasks.json` · runner `eval/run-baseline.mjs` · Node v22.23.5

| Model | Success | Valid JSON (1st try) | Valid JSON (after 1 retry) | Retries used | Median latency | Avg latency | Median first token | Tokens in / out | Cost (list price) | Cost per 1k requests |
|---|---|---|---|---|---|---|---|---|---|---|
| `openai:gpt-6-luna` | 12/12 (100%) | 100% | 100% | 0 | 2.65 s | 3.30 s | 1.91 s | 13,862 / 3,934 | $0.00335 | $0.279 |
| `openai:gpt-4o-mini` | 11/12 (92%) | 100% | 100% | 0 | 2.43 s | 2.41 s | 0.94 s | 13,910 / 1,356 | $0.00290 | $0.242 |

**Definitions.** *Success*: the reply is schema-valid (after at most one retry) and passes the task's expectations (acceptable modes plus extra checks such as forceInvert, contrast boost, flagged issues). *Valid JSON*: parses and satisfies `THEME_SCHEMA` in `shared/ai-advisor.js`. *Latency*: wall time for the full call including the retry, streamed. *Cost*: token usage × standard list price (gpt-6-luna $0.1/$0.5, gpt-4o-mini $0.15/$0.6, gpt-5.4-nano $0.2/$1.25, gemini-3.5-flash $1.5/$9, gemini-3.1-flash-lite $0.25/$1.5, gemini-3-flash-preview $0.5/$3, gemini-2.5-flash $0.3/$2.5, gemini-2.5-flash-lite $0.1/$0.4 per 1M in/out tokens; checked 2026-12-16). OpenAI bills this; the Gemini free tier is $0; Ollama runs locally at $0.

## Per-task results

| Task | `openai:gpt-6-luna` | `openai:gpt-4o-mini` |
|---|---|---|
| light-article-night | ✅ sepia | ✅ dark |
| dark-docs-daytime-light-pref | ✅ light | ✅ light |
| dark-site-night-dark-pref | ✅ auto | ✅ dark |
| light-page-match-light | ✅ auto | ✅ auto |
| low-contrast-gray-text | ✅ dark | ✅ light |
| oled-battery-light-dashboard | ✅ oled | ✅ oled |
| photo-gallery-night | ✅ dark | ✅ sepia |
| video-site-dark | ✅ auto | ❌ light |
| longform-evening-reading | ✅ sepia | ✅ sepia |
| misdetected-tone | ✅ auto | ✅ light |
| code-review-light-night | ✅ dark | ✅ dark |
| search-results-midday | ✅ auto | ✅ auto |
