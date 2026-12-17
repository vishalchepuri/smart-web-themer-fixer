# Demo video script (~3 minutes)

**Before recording**: reload the extension (v1.2.0), save your OpenAI key in Settings, and run `node eval/run-baseline.mjs` once so `RESULTS.md` has real numbers. Open two tabs: Hacker News (a busy comment thread) and a Wikipedia article with formulas (e.g. "Maxwell's equations"). Close Settings so the key isn't on screen.

**0:00 – 0:15 · Problem.** HN tab → popup → **Smart Dark**. "Forced dark mode always breaks something. Look: the grey subtext and faded comments are almost invisible, and the header text is hard to read."

**0:15 – 0:55 · Page Repair.** Popup → **AI Assistant → Repair page → Scan & repair this page**. Point at the status line ("Found 5 low-contrast texts, 1 invisible border…") and the JSON streaming in. "The model is gpt-6-luna, OpenAI's cheapest model. It only gets the broken elements, and the fixes stream in as JSON."

**0:55 – 1:15 · Validation and the before/after.** Read the card: "**7 → 0 issues**, measured again on the live page." Scroll the fix list: each fix with its before → after contrast. "Every reply is checked against a strict schema. Selectors can only target the flagged elements, `url()` and `@import` are rejected, and each fix is simulated through the dark filter. If anything fails, the exact errors go back to the model for one retry." If the status showed a retry, point at it.

**1:15 – 1:35 · Keep / Undo.** Click **Undo** (the page breaks again), run it again, then **Keep fixes for this site**. Reload the page: it loads fixed. Open **Saved Site Rules** to show `+7 AI fixes`.

**1:35 – 1:55 · Wikipedia.** Wikipedia tab → Smart Dark → formulas vanish → **Scan & repair** → formulas reappear (the model chose `filter: none` so they invert with the page).

**1:55 – 2:15 · Hide ads.** Open an ad-heavy news article → **Hide ads → Find ads with AI** → the ads and the newsletter popup vanish, while the site header stays (the AI marked it "not an ad"). Click **Keep hidden on this site** and reload.

**2:15 – 2:30 · Typed request.** **Suggest theme** tab → type "make this easier on my eyes but keep photos bright" → **Ask AI** → Apply.

**2:30 – 2:50 · Results.** Show `RESULTS.md`: "8 repair tasks and 16 theme tasks on gpt-6-luna and gpt-4o-mini: success rate, valid-JSON rate, issues fixed, latency, cost." Read out one or two numbers. "Code and results are in the repo, link in the description."
