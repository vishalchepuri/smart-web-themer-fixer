/**
 * AI Assistant UI: Page Repair (v1.2.0) + Theme Advisor (v1.1.0).
 *
 * Page Repair: content.js flags elements the current theme broke (screen-space colors),
 * the model streams JSON CSS fixes, shared/ai-repair.js validates + simulates them
 * (retry once with errors), the popup previews them live, re-measures the page,
 * and Keep saves them on the site rule (Saved Site Rules).
 *
 * Theme Advisor (v1.1.0):
 * Collects page signals from the content script, streams a recommendation from
 * Gemini or Ollama into the popup, validates it against the JSON schema (retrying
 * once with the validation errors), and lets the user apply it as a site rule.
 */
(function () {
  'use strict';

  const Ai = globalThis.DudtAiAdvisor;
  const Engine = globalThis.DudtThemeEngine;
  const Repair = globalThis.DudtAiRepair;
  const Ads = globalThis.DudtAiAds;
  if (!Ai || !Engine || !Repair || !Ads) return;
  // Optional defaults from config.local.js (git-ignored). Settings saved in the popup win.
  const LOCAL = globalThis.DUDT_LOCAL_CONFIG || {};

  const STORAGE_KEY = 'dudt_ai_v2';
  const DEFAULT_MODELS = { openai: 'gpt-6-luna', gemini: 'gemini-3.5-flash-lite', ollama: 'llama3.2' };
  const KEY_HINTS = {
    openai: 'Paste key from platform.openai.com/api-keys',
    gemini: 'Paste key from aistudio.google.com/apikey'
  };
  const DEFAULTS = {
    provider: 'openai',
    models: Object.assign({}, DEFAULT_MODELS),
    keys: { openai: '', gemini: '' },
    ollamaUrl: 'http://localhost:11434'
  };

  const $ = function (id) { return document.getElementById(id); };
  const els = {
    settingsBtn: $('aiSettingsBtn'),
    settings: $('aiSettings'),
    provider: $('aiProvider'),
    model: $('aiModel'),
    key: $('aiKey'),
    keyRow: $('aiKeyRow'),
    ollamaRow: $('aiOllamaRow'),
    ollamaUrl: $('aiOllamaUrl'),
    saveBtn: $('aiSaveBtn'),
    goal: $('aiGoal'),
    askBtn: $('aiAskBtn'),
    status: $('aiStatus'),
    stream: $('aiStream'),
    result: $('aiResult'),
    modeChip: $('aiModeChip'),
    conf: $('aiConf'),
    cat: $('aiCat'),
    summary: $('aiSummary'),
    reasons: $('aiReasons'),
    issues: $('aiIssues'),
    meta: $('aiMeta'),
    applyBtn: $('aiApplyBtn'),
    tabRepair: $('aiTabRepair'),
    tabTheme: $('aiTabTheme'),
    repairPane: $('aiRepairPane'),
    themePane: $('aiThemePane'),
    repairBtn: $('aiRepairBtn'),
    repairResult: $('aiRepairResult'),
    score: $('aiScore'),
    repairSummary: $('aiRepairSummary'),
    fixes: $('aiFixes'),
    undoBtn: $('aiUndoBtn'),
    keepBtn: $('aiKeepBtn'),
    saved: $('aiSaved'),
    savedText: $('aiSavedText'),
    savedRemove: $('aiSavedRemove'),
    tabAds: $('aiTabAds'),
    adsPane: $('aiAdsPane'),
    builtinAds: $('aiBuiltinAds'),
    adsBtn: $('aiAdsBtn'),
    adsResult: $('aiAdsResult'),
    adsScore: $('aiAdsScore'),
    adsSummary: $('aiAdsSummary'),
    adsList: $('aiAdsList'),
    adsUndoBtn: $('aiAdsUndoBtn'),
    adsKeepBtn: $('aiAdsKeepBtn'),
    adsSaved: $('aiAdsSaved'),
    adsSavedText: $('aiAdsSavedText'),
    adsSavedRemove: $('aiAdsSavedRemove'),
    adsCounter: $('aiAdsCounter')
  };
  let pendingAds = null; // { adSelectors, unlockScroll } previewed but not saved
  let pendingRepair = null; // { repairs, mode } previewed but not saved

  let settings = Object.assign({}, DEFAULTS);
  let lastValue = null;
  let running = null; // AbortController

  function setStatus(text, kind) {
    els.status.textContent = text || '';
    els.status.dataset.kind = kind || '';
  }

  function syncSettingsForm() {
    const p = settings.provider;
    els.provider.value = p;
    els.model.value = settings.models[p] || DEFAULT_MODELS[p];
    els.model.placeholder = DEFAULT_MODELS[p];
    const needsKey = p !== 'ollama';
    els.key.value = needsKey ? settings.keys[p] || '' : '';
    els.key.placeholder = KEY_HINTS[p] || '';
    els.ollamaUrl.value = settings.ollamaUrl;
    els.keyRow.hidden = !needsKey;
    els.ollamaRow.hidden = needsKey;
  }

  function readSettingsForm() {
    const p = els.provider.value;
    settings.provider = p;
    settings.models[p] = els.model.value.trim() || DEFAULT_MODELS[p];
    if (p === 'ollama') {
      settings.ollamaUrl = els.ollamaUrl.value.trim() || DEFAULTS.ollamaUrl;
    } else {
      settings.keys[p] = els.key.value.trim();
    }
  }

  function toggleSettings(open) {
    els.settings.hidden = !open;
    els.settingsBtn.setAttribute('aria-expanded', String(open));
  }

  function collectSignals(tabId) {
    return new Promise(function (resolve, reject) {
      chrome.tabs.sendMessage(tabId, { type: 'DUDT_COLLECT_SIGNALS' }, function (resp) {
        if (chrome.runtime.lastError || !resp) {
          reject(new Error('Could not read this page. Reload the tab and try again.'));
        } else if (!resp.ok) {
          reject(new Error(resp.error || 'Signal collection failed'));
        } else {
          resolve(resp.signals);
        }
      });
    });
  }

  /** Resolve provider/model/key; returns null (and shows a hint) if a key is missing. */
  function providerConfig() {
    const provider = settings.provider;
    const isLocal = provider === 'ollama';
    const apiKey = isLocal ? '' : settings.keys[provider];
    if (!isLocal && !apiKey) {
      toggleSettings(true);
      setStatus('Add your ' + (provider === 'openai' ? 'OpenAI' : 'Gemini') + ' API key first.', 'error');
      els.key.focus();
      return null;
    }
    return {
      provider: provider,
      model: settings.models[provider] || DEFAULT_MODELS[provider],
      apiKey: apiKey,
      baseUrl: isLocal ? settings.ollamaUrl : undefined,
      isLocal: isLocal
    };
  }

  function sendToTab(tabId, msg) {
    return new Promise(function (resolve, reject) {
      chrome.tabs.sendMessage(tabId, msg, function (resp) {
        if (chrome.runtime.lastError || !resp) reject(new Error('Could not read this page. Reload the tab and try again.'));
        else if (resp.ok === false) reject(new Error(resp.error || 'Page script error'));
        else resolve(resp);
      });
    });
  }

  function describeCounts(cands) {
    const n = {};
    cands.forEach(function (c) { n[c.kind] = (n[c.kind] || 0) + 1; });
    const label = {
      low_contrast_text: 'low-contrast text', glaring_surface: 'glaring box',
      invisible_icon: 'hidden icon', low_contrast_border: 'invisible border'
    };
    return Object.keys(n).map(function (k) { return n[k] + ' ' + label[k] + (n[k] > 1 ? 's' : ''); }).join(', ');
  }

  function streamHandlers(statusPrefix) {
    return {
      onToken: function (tok) {
        els.stream.textContent += tok;
        els.stream.scrollTop = els.stream.scrollHeight;
      },
      onEvent: function (evt) {
        if (evt.type === 'attempt_start' && evt.attempt === 2) {
          els.stream.textContent += '\n\n── retry with validation errors ──\n';
        } else if (evt.type === 'invalid') {
          setStatus(statusPrefix + 'reply ' + evt.attempt + (evt.hard ? ' failed validation: ' : ' needs work: ') +
            evt.errors.slice(0, 2).join('; ') + (evt.attempt === 1 ? ' — retrying once…' : ''), 'warn');
        } else if (evt.type === 'rate_limited') {
          setStatus('Rate limited, waiting ' + Math.round(evt.waitMs / 1000) + 's…', 'warn');
        } else if (evt.type === 'valid') {
          setStatus('Valid JSON on attempt ' + evt.attempt + ' ✓', 'ok');
        }
      }
    };
  }

  function mergeRepairs(existing, added) {
    const map = {};
    const order = [];
    existing.concat(added).forEach(function (r) {
      const k = r.selector + '|' + r.property;
      if (!map[k]) order.push(k);
      map[k] = r;
    });
    return order.map(function (k) { return map[k]; });
  }

  function swatch(hex) {
    const sw = document.createElement('span');
    sw.className = 'ai-swatch';
    sw.style.backgroundColor = hex;
    return sw;
  }

  function renderRepair(value, res, before, after) {
    const sim = value.simulation;
    els.score.innerHTML = '';
    const big = document.createElement('div');
    big.className = 'ai-score-big';
    big.textContent = before + ' → ' + (after == null ? '?' : after) + ' issues';
    const small = document.createElement('div');
    small.className = 'ai-score-small';
    small.textContent = 'measured on the live page · simulated ' + sim.resolved + '/' + sim.total + ' fixed · ' +
      (res.latencyMs / 1000).toFixed(1) + 's, attempt ' + res.attempts + '/2';
    els.score.appendChild(big);
    els.score.appendChild(small);
    els.repairSummary.textContent = value.summary;

    els.fixes.innerHTML = '';
    value.fixes.forEach(function (f) {
      const li = document.createElement('li');
      const r = sim.results[f.target_id];
      li.className = r && r.resolved ? 'ok' : 'bad';
      const head = document.createElement('code');
      head.textContent = f.selector + ' { ' + f.property + ': ' + f.value + ' }';
      if (/^#[0-9a-f]{6}$/i.test(f.value)) li.appendChild(swatch(f.value));
      li.appendChild(head);
      const why = document.createElement('small');
      why.textContent = f.reason + (r && r.after != null ? ' (' + r.before + ' → ' + r.after + ':1)' : '');
      li.appendChild(why);
      els.fixes.appendChild(li);
    });
    value.skipped.forEach(function (sk) {
      const li = document.createElement('li');
      li.className = 'skip';
      li.textContent = 'Skipped ' + sk.target_id + ': ' + sk.reason;
      els.fixes.appendChild(li);
    });
    els.repairResult.hidden = false;
  }

  function renderAdsSaved() {
    const bridge = globalThis.DudtPopup;
    const cfg = bridge && bridge.getSiteConfig();
    els.builtinAds.disabled = !cfg;
    els.builtinAds.checked = Boolean(cfg && cfg.hideAds);
    const n = bridge && bridge.getAdsHidden();
    els.adsCounter.hidden = n == null || !(cfg && (cfg.hideAds || cfg.adSelectors.length || pendingAds));
    els.adsCounter.textContent = n === 0 ? 'No ads hidden on this page yet' : n + ' ad' + (n === 1 ? '' : 's') + ' hidden on this page';
    els.adsCounter.dataset.zero = String(n === 0);
    if (!cfg || !cfg.adSelectors.length || pendingAds) {
      els.adsSaved.hidden = true;
      return;
    }
    els.adsSavedText.textContent = cfg.adSelectors.length + ' element' + (cfg.adSelectors.length === 1 ? '' : 's') + ' hidden by AI on this site';
    els.adsSaved.hidden = false;
  }

  function renderAds(value, res, before, after) {
    const hidden = value.decisions.filter(function (d) { return d.action === 'hide'; });
    els.adsScore.innerHTML = '';
    const big = document.createElement('div');
    big.className = 'ai-score-big';
    big.textContent = 'Hiding ' + hidden.length + ' of ' + value.decisions.length + ' candidates';
    const small = document.createElement('div');
    small.className = 'ai-score-small';
    small.textContent = 'ad-like elements on page: ' + before + ' → ' + (after == null ? '?' : after) + ' · ' +
      (res.latencyMs / 1000).toFixed(1) + 's, attempt ' + res.attempts + '/2';
    els.adsScore.appendChild(big);
    els.adsScore.appendChild(small);
    els.adsSummary.textContent = value.summary;
    els.adsList.innerHTML = '';
    value.decisions.slice().sort(function (a, b) { return (a.action === 'hide' ? 0 : 1) - (b.action === 'hide' ? 0 : 1); })
      .forEach(function (d) {
        const li = document.createElement('li');
        li.className = d.action === 'hide' ? 'ok' : 'skip';
        const head = document.createElement('code');
        head.textContent = (d.action === 'hide' ? 'HIDE ' : 'keep ') + d.selector;
        li.appendChild(head);
        const why = document.createElement('small');
        why.textContent = d.verdict.replace('_', ' ') + ' · ' + Math.round(d.confidence * 100) + '% · ' + d.reason;
        li.appendChild(why);
        els.adsList.appendChild(li);
      });
    els.adsResult.hidden = false;
  }

  async function findAds() {
    if (running) { running.abort(); return; }
    const bridge = globalThis.DudtPopup;
    const tab = bridge && bridge.getActiveTab();
    if (!tab || !tab.tabId || !tab.hostname) {
      setStatus('Open a normal http(s) page to hide ads.', 'error');
      return;
    }
    const pc = providerConfig();
    if (!pc) return;
    if (pendingAds) { bridge.previewSiteConfig(null); pendingAds = null; }
    els.adsResult.hidden = true;
    els.repairResult.hidden = true;
    els.result.hidden = true;
    els.stream.textContent = '';
    running = new AbortController();
    els.adsBtn.textContent = 'Stop';
    els.adsBtn.classList.add('is-running');
    try {
      setStatus('Looking for ad-like elements…');
      const scan = await sendToTab(tab.tabId, { type: 'DUDT_COLLECT_AD_CANDIDATES' });
      if (!scan.candidates.length) {
        setStatus('No ad-like elements found on this page ✓', 'ok');
        return;
      }
      setStatus('Found ' + scan.candidates.length + ' ad-like element(s). Asking ' + pc.model + ' which are really ads…');
      els.stream.hidden = false;
      const h = streamHandlers('');
      const res = await Ai.runAdvisor(Object.assign({}, pc, {
        task: 'ads', input: { context: scan.context, candidates: scan.candidates },
        signal: running.signal, onToken: h.onToken, onEvent: h.onEvent
      }));
      if (!res.ok) {
        setStatus('Still invalid after retry: ' + res.errors.slice(0, 3).join('; '), 'error');
        return;
      }
      const rule = Ads.toAdRule(res.value);
      const siteCfg = bridge.getSiteConfig();
      const merged = Engine.sanitizeSelectorList(siteCfg.adSelectors.concat(rule.adSelectors));
      pendingAds = { adSelectors: merged, unlockScroll: siteCfg.unlockScroll || rule.unlockScroll };
      bridge.previewSiteConfig(Object.assign({}, siteCfg, pendingAds));
      bridge.refreshStatus();
      await new Promise(function (r) { setTimeout(r, 300); });
      let after = null;
      try { after = (await sendToTab(tab.tabId, { type: 'DUDT_COLLECT_AD_CANDIDATES' })).candidates.length; } catch (_e) { /* keep null */ }
      els.stream.hidden = true;
      renderAds(res.value, res, scan.candidates.length, after);
      setStatus(rule.adSelectors.length ? 'Previewing: the hidden elements are gone from the page. Keep or Undo.' : 'The AI found nothing it is sure is an ad.', 'ok');
      renderAdsSaved();
    } catch (err) {
      if (err && err.name === 'AbortError') setStatus('Stopped.');
      else setStatus(errorText(err, pc), 'error');
    } finally {
      running = null;
      els.adsBtn.innerHTML = '&#128683; Find ads with AI';
      els.adsBtn.classList.remove('is-running');
    }
  }

  function renderSaved() {
    const bridge = globalThis.DudtPopup;
    const cfg = bridge && bridge.getSiteConfig();
    if (!cfg || !cfg.repairs.length || pendingRepair) {
      els.saved.hidden = true;
      return;
    }
    const meta = Engine.MODE_META[cfg.repairsMode] || Engine.MODE_META.auto;
    els.savedText.textContent = cfg.repairs.length + ' AI fix' + (cfg.repairs.length === 1 ? '' : 'es') +
      ' saved for ' + meta.label + (cfg.repairsMode === cfg.mode ? '' : ' (inactive in this mode)');
    els.saved.hidden = false;
  }

  async function repair() {
    if (running) { running.abort(); return; }
    const bridge = globalThis.DudtPopup;
    const tab = bridge && bridge.getActiveTab();
    if (!tab || !tab.tabId || !tab.hostname) {
      setStatus('Open a normal http(s) page to use Page Repair.', 'error');
      return;
    }
    const pc = providerConfig();
    if (!pc) return;

    if (pendingRepair) { bridge.previewSiteConfig(null); pendingRepair = null; }
    els.repairResult.hidden = true;
    els.result.hidden = true;
    els.stream.textContent = '';
    running = new AbortController();
    els.repairBtn.textContent = 'Stop';
    els.repairBtn.classList.add('is-running');

    try {
      setStatus('Scanning the page under the current theme…');
      const scan = await sendToTab(tab.tabId, { type: 'DUDT_COLLECT_REPAIR_CANDIDATES' });
      if (!scan.candidates.length) {
        setStatus('No broken elements found under ' + (Engine.MODE_META[scan.context.mode] || {}).label + ' ✓', 'ok');
        return;
      }
      setStatus('Found ' + describeCounts(scan.candidates) + '. Asking ' + pc.model + '…');
      els.stream.hidden = false;
      const h = streamHandlers('');
      const input = { context: scan.context, candidates: scan.candidates };
      const res = await Ai.runAdvisor(Object.assign({}, pc, {
        task: 'repair', input: input, signal: running.signal, onToken: h.onToken, onEvent: h.onEvent
      }));
      if (!res.ok) {
        setStatus('Still invalid after retry: ' + res.errors.slice(0, 3).join('; '), 'error');
        return;
      }
      const added = Repair.toRepairs(res.value);
      const siteCfg = bridge.getSiteConfig();
      const existing = siteCfg.repairsMode === siteCfg.mode ? siteCfg.repairs : [];
      const merged = mergeRepairs(existing, added);
      pendingRepair = { repairs: merged, mode: siteCfg.mode };
      bridge.previewSiteConfig(Object.assign({}, siteCfg, { repairs: merged, repairsMode: siteCfg.mode }));

      // Re-measure the real page with the fixes applied
      await new Promise(function (r) { setTimeout(r, 300); });
      let after = null;
      try {
        const rescan = await sendToTab(tab.tabId, { type: 'DUDT_COLLECT_REPAIR_CANDIDATES' });
        after = rescan.candidates.length;
      } catch (_e) { /* keep null */ }
      els.stream.hidden = true;
      renderRepair(res.value, res, scan.candidates.length, after);
      setStatus(res.warnings.length
        ? 'Previewing fixes. ' + res.warnings.length + ' item(s) still not perfect.'
        : 'Previewing fixes on the page. Keep or Undo.', res.warnings.length ? 'warn' : 'ok');
      renderSaved();
    } catch (err) {
      if (err && err.name === 'AbortError') setStatus('Stopped.');
      else setStatus(errorText(err, pc), 'error');
    } finally {
      running = null;
      els.repairBtn.innerHTML = '&#128295; Scan &amp; repair this page';
      els.repairBtn.classList.remove('is-running');
    }
  }

  function errorText(err, pc) {
    let msg = (err && err.message) || String(err);
    if (pc && pc.isLocal && /Failed to fetch|403/.test(msg)) {
      msg += ' — is Ollama running with OLLAMA_ORIGINS="chrome-extension://*"?';
    }
    if (/HTTP 401/.test(msg)) msg = 'The API key was rejected (401). Check it in Settings.';
    return msg;
  }

  function renderResult(value, res) {
    const meta = Engine.MODE_META[value.recommended_mode] || Engine.MODE_META.auto;
    els.modeChip.textContent = meta.label;
    els.modeChip.style.backgroundColor = meta.badgeColor;
    els.conf.textContent = Math.round(value.confidence * 100) + '% sure';
    els.cat.textContent = value.page_category + ' · ' + value.detected_tone;
    if (res.warnings && res.warnings.length) setStatus('Note: ' + res.warnings[0], 'warn');
    els.summary.textContent = value.summary;

    els.reasons.innerHTML = '';
    value.reasons.forEach(function (r) {
      const li = document.createElement('li');
      li.textContent = r;
      els.reasons.appendChild(li);
    });

    els.issues.innerHTML = '';
    value.contrast_issues.forEach(function (i) {
      const li = document.createElement('li');
      li.className = 'sev-' + i.severity;
      li.textContent = i.issue;
      els.issues.appendChild(li);
    });
    els.issues.hidden = value.contrast_issues.length === 0;

    const s = value.settings;
    const parts = [
      'B ' + s.brightness + '%', 'C ' + s.contrast + '%',
      s.sepia ? 'Warm ' + s.sepia + '%' : null,
      s.grayscale ? 'Gray ' + s.grayscale + '%' : null,
      s.forceInvert ? 'Force invert' : null,
      s.tint.strength ? 'Colour ' + s.tint.color + ' ' + s.tint.strength + '%' : null
    ].filter(Boolean);
    els.modeChip.style.boxShadow = s.tint.strength ? 'inset 0 0 0 3px ' + s.tint.color : 'none';
    const timing = (res.latencyMs / 1000).toFixed(1) + 's' +
      (res.firstTokenMs != null ? ' (first token ' + (res.firstTokenMs / 1000).toFixed(1) + 's)' : '');
    els.meta.textContent = parts.join(' · ') + ' — ' + timing + ', attempt ' + res.attempts + '/2';
    els.result.hidden = false;
  }

  async function ask() {
    if (running) {
      running.abort();
      return;
    }
    const bridge = globalThis.DudtPopup;
    const tab = bridge && bridge.getActiveTab();
    if (!tab || !tab.tabId || !tab.hostname) {
      setStatus('Open a normal http(s) page to use the advisor.', 'error');
      return;
    }
    const goal = els.goal.value.trim();
    if (!goal) {
      setStatus('Type what you want, or tap one of the quick ideas.', 'error');
      els.goal.focus();
      return;
    }
    const pc = providerConfig();
    if (!pc) return;

    els.repairResult.hidden = true;
    els.result.hidden = true;
    els.stream.hidden = false;
    els.stream.textContent = '';
    lastValue = null;
    running = new AbortController();
    els.askBtn.textContent = 'Stop';
    els.askBtn.classList.add('is-running');

    try {
      setStatus('Measuring page colors…');
      const signals = await collectSignals(tab.tabId);
      setStatus('Asking ' + pc.model + '…');
      const h = streamHandlers('');
      const res = await Ai.runAdvisor(Object.assign({}, pc, {
        task: 'theme',
        signal: running.signal,
        input: { user_goal: goal, signals: signals },
        onToken: h.onToken,
        onEvent: h.onEvent
      }));

      if (res.ok) {
        lastValue = res.value;
        renderResult(res.value, res);
        els.stream.hidden = true;
      } else {
        setStatus('Still invalid after retry: ' + res.errors.slice(0, 3).join('; '), 'error');
      }
    } catch (err) {
      if (err && err.name === 'AbortError') setStatus('Stopped.');
      else setStatus(errorText(err, pc), 'error');
    } finally {
      running = null;
      els.askBtn.textContent = 'Ask AI';
      els.askBtn.classList.remove('is-running');
    }
  }

  function apply() {
    if (!lastValue || !globalThis.DudtPopup) return;
    const s = lastValue.settings;
    const ok = globalThis.DudtPopup.applySiteConfig({
      mode: lastValue.recommended_mode,
      brightness: s.brightness,
      contrast: s.contrast,
      sepia: s.sepia,
      grayscale: s.grayscale,
      forceInvert: s.forceInvert,
      tintColor: s.tint.color,
      tintStrength: s.tint.strength
    });
    setStatus(ok ? 'Applied and saved as this site\'s rule.' : 'Could not apply on this page.', ok ? 'ok' : 'error');
  }

  els.settingsBtn.addEventListener('click', function () {
    toggleSettings(els.settings.hidden);
  });
  els.provider.addEventListener('change', function () {
    settings.provider = els.provider.value;
    syncSettingsForm();
  });
  els.saveBtn.addEventListener('click', function () {
    readSettingsForm();
    chrome.storage.local.set({ [STORAGE_KEY]: settings }, function () {
      setStatus('AI settings saved.', 'ok');
      toggleSettings(false);
    });
  });
  els.askBtn.addEventListener('click', function () {
    if (!els.settings.hidden) readSettingsForm();
    ask();
  });
  els.applyBtn.addEventListener('click', apply);

  function selectTab(which) {
    els.tabRepair.classList.toggle('active', which === 'repair');
    els.tabAds.classList.toggle('active', which === 'ads');
    els.tabTheme.classList.toggle('active', which === 'theme');
    els.repairPane.hidden = which !== 'repair';
    els.adsPane.hidden = which !== 'ads';
    els.themePane.hidden = which !== 'theme';
  }
  els.tabRepair.addEventListener('click', function () { selectTab('repair'); });
  els.tabAds.addEventListener('click', function () { selectTab('ads'); });
  els.tabTheme.addEventListener('click', function () { selectTab('theme'); });

  els.builtinAds.addEventListener('change', function () {
    if (!globalThis.DudtPopup) return;
    globalThis.DudtPopup.applySiteConfig({ hideAds: els.builtinAds.checked });
    globalThis.DudtPopup.refreshStatus();
    setStatus(els.builtinAds.checked ? 'Built-in ad hiding is on for this site.' : 'Built-in ad hiding is off for this site.', 'ok');
  });
  els.adsBtn.addEventListener('click', function () {
    if (!els.settings.hidden) readSettingsForm();
    findAds();
  });
  els.adsUndoBtn.addEventListener('click', function () {
    if (globalThis.DudtPopup) globalThis.DudtPopup.previewSiteConfig(null);
    pendingAds = null;
    els.adsResult.hidden = true;
    setStatus('Undone. Those elements are visible again.');
    renderAdsSaved();
  });
  els.adsKeepBtn.addEventListener('click', function () {
    if (!pendingAds || !globalThis.DudtPopup) return;
    const p = pendingAds;
    pendingAds = null;
    globalThis.DudtPopup.applySiteConfig(p);
    globalThis.DudtPopup.refreshStatus();
    els.adsResult.hidden = true;
    setStatus('Saved. ' + p.adSelectors.length + ' element(s) stay hidden on this site.', 'ok');
    renderAdsSaved();
  });
  els.adsSavedRemove.addEventListener('click', function () {
    if (!globalThis.DudtPopup) return;
    globalThis.DudtPopup.applySiteConfig({ adSelectors: [], unlockScroll: false });
    globalThis.DudtPopup.refreshStatus();
    setStatus('The AI-hidden elements are visible again on this site.');
    renderAdsSaved();
  });

  document.querySelectorAll('.ai-chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      els.goal.value = chip.dataset.goal;
      els.goal.focus();
    });
  });
  els.goal.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!els.settings.hidden) readSettingsForm();
      ask();
    }
  });

  els.repairBtn.addEventListener('click', function () {
    if (!els.settings.hidden) readSettingsForm();
    repair();
  });
  els.undoBtn.addEventListener('click', function () {
    if (globalThis.DudtPopup) globalThis.DudtPopup.previewSiteConfig(null);
    pendingRepair = null;
    els.repairResult.hidden = true;
    setStatus('Undone. The page is back to its saved settings.');
    renderSaved();
  });
  els.keepBtn.addEventListener('click', function () {
    if (!pendingRepair || !globalThis.DudtPopup) return;
    const p = pendingRepair;
    pendingRepair = null;
    const ok = globalThis.DudtPopup.applySiteConfig({ repairs: p.repairs, repairsMode: p.mode });
    els.repairResult.hidden = true;
    setStatus(ok ? 'Saved ' + p.repairs.length + ' fix(es) for this site. They load with the page from now on.' : 'Could not save on this page.', ok ? 'ok' : 'error');
    renderSaved();
  });
  els.savedRemove.addEventListener('click', function () {
    if (!globalThis.DudtPopup) return;
    globalThis.DudtPopup.applySiteConfig({ repairs: [], repairsMode: null });
    setStatus('Removed the saved AI fixes for this site.');
    renderSaved();
  });
  if (globalThis.DudtPopup) globalThis.DudtPopup.onChange = function () { renderSaved(); renderAdsSaved(); };
  // The popup may have rendered before this script loaded: catch up now
  renderSaved();
  renderAdsSaved();
  if (globalThis.DudtPopup) globalThis.DudtPopup.refreshStatus();
  // Closing the popup without Keep drops an unsaved preview
  window.addEventListener('pagehide', function () {
    if ((pendingRepair || pendingAds) && globalThis.DudtPopup) globalThis.DudtPopup.previewSiteConfig(null);
  });

  chrome.storage.local.get([STORAGE_KEY], function (res) {
    const saved = (res && res[STORAGE_KEY]) || {};
    const localModels = {};
    if (LOCAL.provider && LOCAL.model) localModels[LOCAL.provider] = LOCAL.model;
    const localKeys = {};
    if (LOCAL.openaiKey) localKeys.openai = LOCAL.openaiKey;
    if (LOCAL.geminiKey) localKeys.gemini = LOCAL.geminiKey;
    settings = Object.assign({}, DEFAULTS, LOCAL.provider ? { provider: LOCAL.provider } : {}, saved, {
      models: Object.assign({}, DEFAULT_MODELS, localModels, saved.models),
      keys: Object.assign({ openai: '', gemini: '' }, localKeys,
        // an empty saved key must not hide the local one
        Object.keys(saved.keys || {}).reduce(function (o, k) { if (saved.keys[k]) o[k] = saved.keys[k]; return o; }, {}))
    });
    if (!saved.keys && (LOCAL.openaiKey || LOCAL.geminiKey)) {
      // persist once so the key survives even if config.local.js is removed later
      chrome.storage.local.set({ [STORAGE_KEY]: settings });
    }
    syncSettingsForm();
  });
})();
