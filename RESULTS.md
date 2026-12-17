# AI baseline results: Page Repair, Ad hiding, Theme Advisor

Run: 2026-12-17T04:11:09.427Z · 30 tasks per model (8 Page Repair, 3 Ad hiding, 19 Theme Advisor) · runner `eval/run-baseline.mjs` · Node v26.15.0

| Model | Suite | Success | Valid JSON (1st try) | Valid JSON (after 1 retry) | Retries used | Issues fixed / ads hidden | Median latency | Avg latency | Median first token | Tokens in / out | Cost (list price) | Cost per 1k requests |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `openai:gpt-6-luna` | Page Repair | 7/8 (88%) | 100% | 100% | 2 | 29/30 fixed (97%) | 4.71 s | 7.16 s | 3.16 s | 13,173 / 3,994 | $0.00331 | $0.414 |
| `openai:gpt-6-luna` | Ad hiding | 3/3 (100%) | 100% | 100% | 0 | 9/9 ads hidden, 0 false hides | 3.39 s | 3.82 s | 1.75 s | 3,280 / 1,106 | $0.00088 | $0.294 |
| `openai:gpt-6-luna` | Theme Advisor | 18/19 (95%) | 100% | 100% | 0 | – | 3.67 s | 4.18 s | 2.81 s | 30,604 / 8,070 | $0.00710 | $0.373 |
| `openai:gpt-4o-mini` | Page Repair | 4/8 (50%) | 100% | 100% | 6 | 25/30 fixed (83%) | 7.19 s | 7.41 s | 1.38 s | 19,850 / 2,719 | $0.00461 | $0.576 |
| `openai:gpt-4o-mini` | Ad hiding | 3/3 (100%) | 100% | 100% | 0 | 9/9 ads hidden, 0 false hides | 3.17 s | 3.33 s | 1.31 s | 3,289 / 739 | $0.00094 | $0.312 |
| `openai:gpt-4o-mini` | Theme Advisor | 17/19 (89%) | 100% | 100% | 0 | – | 2.85 s | 3.03 s | 1.38 s | 30,680 / 2,184 | $0.00591 | $0.311 |

**Definitions.** *Success (Page Repair)*: the reply is schema-valid and safe (after at most one retry) and every flagged element is fixed according to the extension's own filter simulation (text reaches 4.5:1, or 3:1 for large text; boxes within 3:1 of the page; icons and borders 3:1). *Success (Ad hiding)*: schema-valid and safe, every real ad hidden and no page content hidden. *Success (Theme Advisor)*: schema-valid and passes the task's expectations. *Valid JSON*: parses, matches the schema, and passes the safety checks (allowed properties, value grammar, selectors limited to the flagged elements). A retry is also used when a valid reply leaves an element unfixed. *Issues fixed*: flagged elements resolved over all repair tasks. *Latency*: wall time including the retry, streamed. *Cost*: token usage × list price (gpt-6-luna $0.1/$0.5, gpt-4o-mini $0.15/$0.6, gpt-5.4-nano $0.2/$1.25, gemini-3.5-flash $1.5/$9, gemini-3.1-flash-lite $0.25/$1.5, gemini-3-flash-preview $0.5/$3, gemini-2.5-flash $0.3/$2.5, gemini-2.5-flash-lite $0.1/$0.4 per 1M in/out tokens; checked 2026-12-16).

## Page Repair: per-task results

| Task | `openai:gpt-6-luna` | `openai:gpt-4o-mini` |
|---|---|---|
| hn-dark-faded-comments | ✅ 7/7 fixed | ❌ 6/7 fixed (retry) |
| wikipedia-dark-math | ✅ 2/2 fixed | ✅ 2/2 fixed |
| bbc-dark-video-panel | ✅ 3/3 fixed | ✅ 3/3 fixed (retry) |
| oldreddit-oled-tagline | ✅ 4/4 fixed | ✅ 4/4 fixed (retry) |
| craigslist-warm-meta | ✅ 3/3 fixed | ❌ 2/3 fixed (retry) |
| arxiv-dark-header | ✅ 3/3 fixed (retry) | ✅ 3/3 fixed |
| pydocs-undark-code | ❌ 3/4 fixed (retry) | ❌ 3/4 fixed (retry) |
| dashboard-dark-widgets | ✅ 4/4 fixed | ❌ 2/4 fixed (retry) |

## Ad hiding: per-task results

| Task | `openai:gpt-6-luna` | `openai:gpt-4o-mini` |
|---|---|---|
| news-site-display-ads | ✅ 4/4 ads | ✅ 4/4 ads |
| recipe-blog-popups | ✅ 3/3 ads | ✅ 3/3 ads |
| forum-promoted-posts | ✅ 2/2 ads | ✅ 2/2 ads |

## Theme Advisor: per-task results

| Task | `openai:gpt-6-luna` | `openai:gpt-4o-mini` |
|---|---|---|
| light-article-night | ✅ sepia | ✅ dark |
| dark-docs-daytime-light-pref | ✅ light | ✅ light |
| dark-site-night-dark-pref | ✅ auto | ✅ dark |
| light-page-match-light | ❌ dark | ✅ auto |
| low-contrast-gray-text | ✅ dark | ✅ dark |
| oled-battery-light-dashboard | ✅ oled | ✅ oled |
| photo-gallery-night | ✅ dark | ✅ dark |
| video-site-dark | ✅ auto | ✅ dark |
| longform-evening-reading | ✅ sepia | ✅ sepia |
| misdetected-tone | ✅ light | ✅ light |
| code-review-light-night | ✅ dark | ✅ dark |
| search-results-midday | ✅ sepia | ✅ auto |
| typed-eyes-keep-photos ✍️ | ✅ dark | ❌ light |
| typed-print-light ✍️ | ✅ light | ❌ light |
| typed-grayscale ✍️ | ✅ auto | ✅ light |
| typed-hinglish-warm ✍️ | ✅ sepia | ✅ sepia |
| colour-make-it-blue ✍️ | ✅ auto | ✅ light |
| colour-dark-red ✍️ | ✅ dark | ✅ dark |
| colour-navy-white-text ✍️ | ✅ dark | ✅ dark |

✍️ = typed free-text request.
