# Dark or Un-Dark Themer (Chrome Extension, Manifest V3)

Switch any website between **Smart Dark**, **OLED Black**, **Un-Dark (Force Light)**, **Warm Read**, or **Original**, with native tone detection, live filter sliders, per-site rules, and zero-flash loading.

**v1.2.0 adds AI Page Repair.** Forcing a theme onto a site that wasn't designed for it always breaks something: faded grey text gets fainter, a dark code box turns into a glaring white slab, black math formulas and logos vanish on the dark background, input borders disappear. The extension now **finds those elements on the live page, asks an LLM for CSS fixes, checks every fix for safety and simulates whether it really fixes the problem, retries once with the errors, previews the result live, and saves it per site**. That is a job rules can't do well (every site breaks differently) and an LLM can.

## Features
- **AI Page Repair (new)**: scan → stream fixes → validate → simulate → retry once → live preview → *Keep* or *Undo* → saved with the site rule.
- **Hide ads (new in v1.3.0)**: a built-in list of common ad-network elements (no AI, one switch per site, and on YouTube it clicks **Skip ad** when the button appears), plus **Find ads with AI**. The extension collects ad-like elements: ad-network iframes, ad/sponsor class names, "Advertisement"/"Sponsored" labels, and fixed overlays such as newsletter popups and cookie walls. The AI decides which are really ads and which are site content. You preview the result, then choose **Keep** or **Undo**, and it is saved per site.
- **Colour themes (new in v1.3.0)**: "make it blue", "dark red theme", "navy background with white text" now produce that colour. You can also pick one yourself with the **Colour** picker and slider under Fine-Tune Filters. Text stays readable, and the AI is warned and retried if its colour would make text unreadable.
- **AI Theme Advisor**: type what you want in your own words ("easier on my eyes but keep photos bright"), or tap a quick idea. The AI picks a mode and slider settings.
- **Providers**: OpenAI (default `gpt-6-luna`, the cheapest OpenAI text model), Gemini, or a local Ollama model.
- **Native Tone Detection**, **Un-Dark**, **Smart Dark & OLED Black**, **Warm Read**, **Fine-Tune Sliders**, **Per-Site Rules + Global Default**, **Zero-Flash & `Alt+Shift+D` shortcut** (unchanged from v1.0).

## How to Load in Chrome
1. Go to `chrome://extensions/` and turn on **Developer mode**.
2. **Load unpacked** → select this folder (or click the reload icon if it is already loaded).
3. Pin **Dark or Un-Dark Themer** from the puzzle icon.
4. Give it an OpenAI key (from <https://platform.openai.com/api-keys>) in one of two ways:
   - Popup → **AI Assistant → Settings** → provider **OpenAI** → paste the key → **Save**. It stays in `chrome.storage.local` (not synced).
   - Or copy `config.local.example.js` to **`config.local.js`** and put the key there, so you never paste it again. The popup and `eval/run-baseline.mjs` both read it, and settings saved in the popup override it. `config.local.js` is in `.gitignore`. **Anyone with this folder can read that key**, so don't share the folder and rotate the key when you're done.
   Keys are sent only to that provider's API.

## Using AI Page Repair
1. Open a site and pick a theme (e.g. **Smart Dark**).
2. Popup → **AI Assistant → Repair page → Scan & repair this page**.
3. The status line says what was found ("4 low-contrast texts, 1 glaring box…"). The JSON fixes stream into the box as they arrive.
4. The fixes are applied to the page as a live preview, the page is **measured again**, and the card shows e.g. **7 → 0 issues**, plus every fix with its before/after contrast.
5. **Keep fixes for this site** saves them on the site rule (they load at `document_start`, no flash). **Undo** drops them. Saved fixes show as `+N AI fixes` in **Saved Site Rules** and can be removed from the popup.

## Using Hide ads
1. Open a news or recipe site with lots of ads.
2. Popup → **AI Assistant → Hide ads**.
   - **Hide common ads on this site**: the built-in list, applied right away, no AI. A green **"N ads hidden on this page"** counter shows that it is working. Ads injected later (infinite scroll, lazy-loaded slots) are hidden too, because the rules are CSS.
   - **Find ads with AI**: the decisions stream in. Each one has a verdict (ad, sponsored content, popup overlay, cookie banner, not an ad), a confidence and a reason. The hidden elements disappear as a live preview, and the page is scanned again.
3. **Keep hidden on this site** saves them (they're hidden at `document_start` on every visit). **Show again** removes them.

**Honest limits:** this *hides* elements with CSS (`display: none`). It does not block network requests the way uBlock Origin does, so ads still download and trackers still run. Hidden overlays also get page scrolling unlocked. Validation rules out unsafe selectors, hiding anything the AI labelled "not an ad", and hiding with confidence below 0.6. On YouTube, with the switch on, it hides feed, sidebar and banner ads. While a video ad plays it mutes it, fast-forwards it, and clicks **Skip** as soon as the button exists. YouTube changes its player often, so treat this as best effort.

Good ad-heavy sites to try: a big news site's article page (for example a local newspaper), a recipe blog, weather sites, and old.reddit.com (promoted posts).

### Good sites to try
| Site | Theme | What usually breaks |
|---|---|---|
| news.ycombinator.com | Smart Dark | grey subtext and faded (downvoted) comments, orange header text |
| en.wikipedia.org (an article with formulas, e.g. "Maxwell's equations") | Smart Dark | black math images vanish |
| bbc.com/news | Smart Dark | dark video/live strips turn into white slabs |
| old.reddit.com | OLED Black | grey taglines and domains, faint search border |
| craigslist.org | Warm Read + lower brightness | grey dates and neighbourhoods |
| arxiv.org (any abstract page) | Smart Dark | grey dateline, dark logo |
| docs.python.org (with your OS in dark mode) | Un-Dark | code comments and note titles |

### How it works
| Step | Where |
|---|---|
| Scan: text below WCAG contrast (4.5:1, 3:1 for large), bright boxes on a dark screen, icons/logos below 3:1 (reads same-origin image pixels), vanishing form borders. Colors are measured **on screen**, by simulating the theme's CSS filter (`invert`, `hue-rotate`, `brightness`, `contrast`, `sepia`, `grayscale`). | `content.js` → `collectRepairCandidates()`; filter math in `shared/theme-engine.js` |
| Prompt + schema `{summary, fixes[{target_id, selector, property, value, reason}], skipped[]}` | `shared/ai-repair.js` |
| Streaming (OpenAI Structured Outputs `json_schema strict`, Gemini `responseJsonSchema`, Ollama `format`) and the retry loop | `shared/ai-advisor.js` |
| **Hard checks** (reply rejected): schema; `target_id` must be a flagged element and `selector` must be exactly its selector; property whitelist (`color, background-color, border-color, outline-color, fill, stroke, filter, opacity, font-weight, text-shadow, box-shadow, background-image`); colors must be `#rrggbb`; `filter` only from a small function grammar; `url(`, `expression`, `@import`, `javascript:`, braces, semicolons, comments and `!important` rejected; `html`/`body`/`*` can't be targeted. | `checkSelector` / `checkDeclaration` in `shared/theme-engine.js`, `validate` in `shared/ai-repair.js` |
| **Soft checks** (worth the one retry): every flagged element must be fixed or listed in `skipped`, and each fix is **simulated**. For example, "c3 still fails after your fix: text #555555 on #15150f = 2.46:1 (needs 4.5:1)" goes back to the model. | `simulate` in `shared/ai-repair.js` |
| The model gives colors **as the user should see them**. The extension inverts the theme filter (Newton's method on the filter chain) to find the page color that renders that way. | `fromScreenColor` in `shared/theme-engine.js` |
| Stored fixes are re-sanitized on every load and only applied in the mode they were made for. | `normalizeConfig` / `buildRepairCss` |

## Baseline evaluation (two models)
- `eval/repair-tasks.json`: 8 broken-page snapshots modeled on HN, Wikipedia math, BBC, old.reddit, Craigslist, arXiv, Python docs and a dashboard. They are generated by `eval/build-repair-tasks.mjs` through the extension's own filter simulation and flagging thresholds. They are synthetic snapshots, not live captures.
- `eval/ad-tasks.json`: 3 ad-hiding snapshots (news site with display ads and an Outbrain widget, a recipe blog with newsletter and cookie overlays, a forum with promoted posts). Each mixes real ads with look-alike site content. Success means every ad is hidden and no content is.
- `eval/tasks.json`: 19 Theme Advisor tasks, including 7 typed free-text requests (one in Hinglish, three colour requests: "make it blue", "dark red theme", "navy background with white text").
- `eval/run-baseline.mjs`: runs both suites on two models through the same code the extension uses and writes **`RESULTS.md`**: success, valid-JSON rate (first try / after retry), issues fixed, latency, first-token time, tokens, cost. A raw log goes in `eval/results/`.
- `eval/selftest.mjs`: 24 offline tests (streaming parsers, validation, safety, simulation, retry, colour round-trips). These need no key and are not model results.

```bash
node eval/selftest.mjs
# Windows PowerShell
$env:OPENAI_API_KEY="your_key"; node eval/run-baseline.mjs
# macOS/Linux
OPENAI_API_KEY=your_key node eval/run-baseline.mjs
# or, with config.local.js in place, just:  node eval/run-baseline.mjs
# options: --suite repair|ads|theme|all   --models openai:gpt-6-luna,openai:gpt-5.4-nano   --delay 1000
```
The default pair is `gpt-6-luna` (cheapest, $0.10/$0.50 per 1M tokens) vs `gpt-4o-mini` (next cheapest, $0.15/$0.60). That is 60 requests, a few minutes, and about one to two cents.

## Changes
Untouched v1.0.0: `../backups/dark-or-undark-themer-v1.0.0-original/`.

**v1.3.0 (Hide ads, local config)**
- New `shared/ai-ads.js` (schema `{summary, decisions[{target_id, selector, verdict, action, confidence, reason}]}`), `eval/ad-tasks.json`, `config.local.example.js`, `.gitignore`.
- `shared/theme-engine.js`: `hideAds` / `adSelectors` / `unlockScroll` on site configs, built-in ad list, `buildAdCss`.
- `content.js`: `collectAdCandidates()` + `DUDT_COLLECT_AD_CANDIDATES`, and the YouTube Skip-button clicker.
- Popup: **Hide ads** tab with an "N ads hidden on this page" counter. Settings can now default from `config.local.js`.
- Colour themes: `tintColor`/`tintStrength` in configs, `tintPreview`/`buildTintCss` (a blended overlay solved through the theme filter, so the background shows exactly the requested colour), `settings.tint` in the AI schema with colour-request and readability checks, and a Colour picker in the popup.
- YouTube: feed/sidebar ad selectors in the built-in list, plus the video-ad mute, fast-forward and skip.
- Runner: `ads` suite; key from `config.local.js` when no env var is set.

**v1.2.0 (AI Page Repair, typed requests)**
- New `shared/ai-repair.js`, `eval/repair-tasks.json`, `eval/build-repair-tasks.mjs`.
- `shared/theme-engine.js`: filter simulation (`toScreenColor`, `fromScreenColor`, `contrastHex`), repair safety checks, `repairs`/`repairsMode` on site configs, repair CSS in `buildThemeCss`. Existing theming behaviour is unchanged when no fixes are saved.
- `content.js`: `collectRepairCandidates()` + `DUDT_COLLECT_REPAIR_CANDIDATES`.
- `shared/ai-advisor.js`: generic task runner (theme + repair), hard vs soft validation, the typed-request prompt.
- Popup: **Repair page / Suggest theme** tabs, free-text request box with quick-idea chips, repair result card, Keep / Undo, saved-fix indicator, `+N AI fixes` in Saved Site Rules.
- Runner: both suites, issues-fixed metric, typed-request tasks.

**v1.1.0 (AI Theme Advisor)**: `shared/ai-advisor.js`, `popup-ai.js`, OpenAI/Gemini/Ollama streaming, JSON schema, validation + retry, `eval/`, host permissions for the AI APIs.

## Demo video
See `docs/VIDEO_SCRIPT.md`.
