/**
 * Popup UI controller for Dark or Un-Dark Themer.
 */
(function () {
  'use strict';

  const Engine = globalThis.DudtThemeEngine;
  if (!Engine) return;

  const els = {
    siteHost: document.getElementById('siteHost'),
    tonePill: document.getElementById('tonePill'),
    quickFlipBtn: document.getElementById('quickFlipBtn'),
    quickFlipIcon: document.getElementById('quickFlipIcon'),
    quickFlipLabel: document.getElementById('quickFlipLabel'),
    siteNote: document.getElementById('siteNote'),
    scopeSiteBtn: document.getElementById('scopeSiteBtn'),
    scopeGlobalBtn: document.getElementById('scopeGlobalBtn'),
    overrideDot: document.getElementById('overrideDot'),
    modesGrid: document.getElementById('modesGrid'),
    modeDesc: document.getElementById('modeDesc'),
    resetBtn: document.getElementById('resetBtn'),
    brightnessRange: document.getElementById('brightnessRange'),
    contrastRange: document.getElementById('contrastRange'),
    sepiaRange: document.getElementById('sepiaRange'),
    grayscaleRange: document.getElementById('grayscaleRange'),
    brightnessVal: document.getElementById('brightnessVal'),
    contrastVal: document.getElementById('contrastVal'),
    sepiaVal: document.getElementById('sepiaVal'),
    grayscaleVal: document.getElementById('grayscaleVal'),
    tintColor: document.getElementById('tintColor'),
    tintRange: document.getElementById('tintRange'),
    tintVal: document.getElementById('tintVal'),
    forceInvertCheck: document.getElementById('forceInvertCheck'),
    rulesToggleBtn: document.getElementById('rulesToggleBtn'),
    rulesBody: document.getElementById('rulesBody'),
    rulesCount: document.getElementById('rulesCount'),
    rulesList: document.getElementById('rulesList'),
    rulesFooter: document.getElementById('rulesFooter'),
    clearAllRulesBtn: document.getElementById('clearAllRulesBtn')
  };

  let activeTabId = null;
  let activeHostname = '';
  let nativeTone = 'light';
  let scope = 'site'; // 'site' | 'global'
  let globalConfig = Engine.normalizeConfig(Engine.DEFAULT_CONFIG);
  let siteConfigs = {};
  let saveTimer = null;
  let adsHiddenCount = null;

  function getEditingConfig() {
    if (scope === 'site' && activeHostname) {
      return Engine.getEffectiveConfig(activeHostname, globalConfig, siteConfigs).config;
    }
    return Engine.normalizeConfig(globalConfig);
  }

  function sendLivePreview(cfg) {
    if (!activeTabId || !activeHostname) return;
    chrome.tabs.sendMessage(
      activeTabId,
      { type: 'DUDT_PREVIEW_CONFIG', config: cfg },
      function () {
        void chrome.runtime.lastError;
      }
    );
  }

  function persistConfig(nextCfg, immediate) {
    const normalized = Engine.normalizeConfig(nextCfg);
    if (scope === 'site' && activeHostname) {
      siteConfigs = Object.assign({}, siteConfigs, { [activeHostname]: normalized });
    } else {
      globalConfig = normalized;
    }

    sendLivePreview(normalized);
    render();

    clearTimeout(saveTimer);
    const delay = immediate ? 0 : 120;
    saveTimer = setTimeout(function () {
      if (scope === 'site' && activeHostname) {
        chrome.storage.local.set({ [Engine.STORAGE_KEYS.SITES]: siteConfigs });
      } else {
        chrome.storage.local.set({ [Engine.STORAGE_KEYS.GLOBAL]: globalConfig });
      }
    }, delay);
  }

  function renderQuickFlip(effectiveCfg) {
    if (!activeHostname) {
      els.quickFlipBtn.hidden = true;
      return;
    }

    els.quickFlipBtn.hidden = false;
    const plan = Engine.resolvePlan(effectiveCfg, nativeTone);

    if (plan.isActive && effectiveCfg.mode !== Engine.MODES.AUTO) {
      els.quickFlipIcon.textContent = '\u21BA';
      els.quickFlipLabel.textContent = 'Restore';
      els.quickFlipBtn.dataset.action = 'restore';
    } else if (nativeTone === 'dark') {
      els.quickFlipIcon.textContent = '\u2600';
      els.quickFlipLabel.textContent = 'Un-Dark';
      els.quickFlipBtn.dataset.action = 'undark';
    } else {
      els.quickFlipIcon.textContent = '\u263E';
      els.quickFlipLabel.textContent = 'Darken';
      els.quickFlipBtn.dataset.action = 'darken';
    }
  }

  function renderRulesList() {
    const hosts = Object.keys(siteConfigs).sort();
    els.rulesCount.textContent = String(hosts.length);
    els.rulesList.innerHTML = '';

    if (hosts.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'rules-empty';
      empty.textContent = 'No per-site overrides saved yet.';
      els.rulesList.appendChild(empty);
      els.rulesFooter.hidden = true;
      return;
    }

    els.rulesFooter.hidden = false;
    hosts.forEach(function (host) {
      const cfg = Engine.normalizeConfig(siteConfigs[host]);
      const meta = Engine.MODE_META[cfg.mode] || Engine.MODE_META.auto;

      const row = document.createElement('div');
      row.className = 'rule-item';

      const name = document.createElement('span');
      name.className = 'rule-host';
      name.textContent = host;
      name.title = host;

      const actions = document.createElement('div');
      actions.className = 'rule-actions';

      const badge = document.createElement('span');
      badge.className = 'rule-badge';
      badge.textContent = meta.shortLabel;
      badge.style.backgroundColor = meta.badgeColor;

      if (cfg.repairs.length) {
        const fixes = document.createElement('span');
        fixes.className = 'rule-fixes';
        fixes.textContent = '+' + cfg.repairs.length + ' AI fix' + (cfg.repairs.length === 1 ? '' : 'es');
        fixes.title = cfg.repairsMode === cfg.mode ? 'Active' : 'Saved for ' + (Engine.MODE_META[cfg.repairsMode] || {}).label + ' mode';
        actions.appendChild(fixes);
      }

      const delBtn = document.createElement('button');
      delBtn.className = 'rule-del';
      delBtn.type = 'button';
      delBtn.title = 'Remove rule for ' + host;
      delBtn.textContent = '\u00D7';
      delBtn.addEventListener('click', function () {
        const nextSites = Object.assign({}, siteConfigs);
        delete nextSites[host];
        siteConfigs = nextSites;
        chrome.storage.local.set({ [Engine.STORAGE_KEYS.SITES]: siteConfigs });
        render();
      });

      actions.appendChild(badge);
      actions.appendChild(delBtn);
      row.appendChild(name);
      row.appendChild(actions);
      els.rulesList.appendChild(row);
    });
  }

  function render() {
    const hasSite = Boolean(activeHostname);
    els.scopeSiteBtn.disabled = !hasSite;
    if (!hasSite && scope === 'site') {
      scope = 'global';
    }

    els.scopeSiteBtn.classList.toggle('active', scope === 'site');
    els.scopeGlobalBtn.classList.toggle('active', scope === 'global');
    els.scopeSiteBtn.setAttribute('aria-selected', String(scope === 'site'));
    els.scopeGlobalBtn.setAttribute('aria-selected', String(scope === 'global'));

    const hasOverride = hasSite && Boolean(siteConfigs[activeHostname]);
    els.overrideDot.hidden = !hasOverride;
    els.resetBtn.textContent = scope === 'site' && hasOverride ? 'Use Global' : 'Reset';

    const cfg = getEditingConfig();
    document.body.dataset.accent = cfg.mode;

    const buttons = els.modesGrid.querySelectorAll('.mode-card');
    buttons.forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.mode === cfg.mode);
    });

    const meta = Engine.MODE_META[cfg.mode] || Engine.MODE_META.auto;
    els.modeDesc.textContent = meta.description;

    els.brightnessRange.value = String(cfg.brightness);
    els.contrastRange.value = String(cfg.contrast);
    els.sepiaRange.value = String(cfg.sepia);
    els.grayscaleRange.value = String(cfg.grayscale);
    els.brightnessVal.textContent = cfg.brightness + '%';
    els.contrastVal.textContent = cfg.contrast + '%';
    els.sepiaVal.textContent = cfg.sepia + '%';
    els.grayscaleVal.textContent = cfg.grayscale + '%';
    els.forceInvertCheck.checked = Boolean(cfg.forceInvert);
    els.tintColor.value = cfg.tintColor;
    els.tintRange.value = String(cfg.tintStrength);
    els.tintVal.textContent = cfg.tintStrength ? cfg.tintStrength + '%' : 'off';

    if (!hasSite) {
      els.siteHost.textContent = 'Browser / Restricted Page';
      els.tonePill.hidden = true;
      els.siteNote.textContent = 'Themes apply to http:// and https:// pages. Global settings still save.';
    } else {
      els.siteHost.textContent = activeHostname;
      els.tonePill.hidden = false;
      els.tonePill.textContent = nativeTone === 'dark' ? 'Native: Dark' : 'Native: Light';
      els.tonePill.classList.toggle('is-dark', nativeTone === 'dark');
      els.tonePill.classList.toggle('is-light', nativeTone !== 'dark');

      const effective = Engine.getEffectiveConfig(activeHostname, globalConfig, siteConfigs);
      const plan = Engine.resolvePlan(effective.config, nativeTone);
      if (effective.config.mode === Engine.MODES.DARK && nativeTone === 'dark' && !effective.config.forceInvert) {
        els.siteNote.textContent = 'Already natively dark — Smart Dark preserved original colors.';
      } else if (effective.config.mode === Engine.MODES.LIGHT && nativeTone === 'light' && !effective.config.forceInvert) {
        els.siteNote.textContent = 'Already natively light — Un-Dark left it untouched.';
      } else if (plan.shouldInvert) {
        els.siteNote.textContent = 'Active on this site (images & videos preserved).';
      } else {
        els.siteNote.textContent = hasOverride
          ? 'Using a custom rule for this website.'
          : 'Inheriting Global setting.';
      }
    }

    renderQuickFlip(
      hasSite
        ? Engine.getEffectiveConfig(activeHostname, globalConfig, siteConfigs).config
        : globalConfig
    );
    renderRulesList();
    if (globalThis.DudtPopup && typeof globalThis.DudtPopup.onChange === 'function') {
      globalThis.DudtPopup.onChange();
    }
  }

  function bindEvents() {
    els.scopeSiteBtn.addEventListener('click', function () {
      if (!activeHostname) return;
      scope = 'site';
      render();
    });

    els.scopeGlobalBtn.addEventListener('click', function () {
      scope = 'global';
      render();
    });

    els.modesGrid.addEventListener('click', function (e) {
      const card = e.target.closest('.mode-card');
      if (!card) return;
      const cfg = getEditingConfig();
      cfg.mode = card.dataset.mode;
      persistConfig(cfg, true);
    });

    els.quickFlipBtn.addEventListener('click', function () {
      if (!activeHostname) return;
      scope = 'site';
      const action = els.quickFlipBtn.dataset.action;
      const cfg = getEditingConfig();
      if (action === 'restore') {
        cfg.mode = Engine.MODES.AUTO;
        cfg.forceInvert = false;
      } else if (action === 'undark') {
        cfg.mode = Engine.MODES.LIGHT;
      } else {
        cfg.mode = Engine.MODES.DARK;
      }
      persistConfig(cfg, true);
    });

    const bindSlider = function (inputEl, key) {
      inputEl.addEventListener('input', function () {
        const cfg = getEditingConfig();
        cfg[key] = Number(inputEl.value);
        persistConfig(cfg, false);
      });
    };

    bindSlider(els.brightnessRange, 'brightness');
    bindSlider(els.contrastRange, 'contrast');
    bindSlider(els.sepiaRange, 'sepia');
    bindSlider(els.grayscaleRange, 'grayscale');
    bindSlider(els.tintRange, 'tintStrength');
    els.tintColor.addEventListener('input', function () {
      const cfg = getEditingConfig();
      cfg.tintColor = els.tintColor.value;
      if (!cfg.tintStrength) cfg.tintStrength = 60;
      persistConfig(cfg, false);
    });

    els.forceInvertCheck.addEventListener('change', function () {
      const cfg = getEditingConfig();
      cfg.forceInvert = els.forceInvertCheck.checked;
      persistConfig(cfg, true);
    });

    els.resetBtn.addEventListener('click', function () {
      if (scope === 'site' && activeHostname) {
        const nextSites = Object.assign({}, siteConfigs);
        delete nextSites[activeHostname];
        siteConfigs = nextSites;
        chrome.storage.local.set({ [Engine.STORAGE_KEYS.SITES]: siteConfigs });
        sendLivePreview(null);
        render();
      } else {
        persistConfig(Engine.DEFAULT_CONFIG, true);
      }
    });

    els.rulesToggleBtn.addEventListener('click', function () {
      const expanded = els.rulesToggleBtn.getAttribute('aria-expanded') === 'true';
      els.rulesToggleBtn.setAttribute('aria-expanded', String(!expanded));
      els.rulesBody.hidden = expanded;
    });

    els.clearAllRulesBtn.addEventListener('click', function () {
      siteConfigs = {};
      chrome.storage.local.set({ [Engine.STORAGE_KEYS.SITES]: {} });
      sendLivePreview(null);
      render();
    });
  }

  function init() {
    bindEvents();

    chrome.storage.local.get(
      [Engine.STORAGE_KEYS.GLOBAL, Engine.STORAGE_KEYS.SITES],
      function (storageRes) {
        if (!chrome.runtime.lastError && storageRes) {
          globalConfig = Engine.normalizeConfig(storageRes[Engine.STORAGE_KEYS.GLOBAL]);
          siteConfigs = storageRes[Engine.STORAGE_KEYS.SITES] || {};
        }

        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          if (!chrome.runtime.lastError && tabs && tabs[0]) {
            activeTabId = tabs[0].id;
            activeHostname = Engine.getHostname(tabs[0].url);
          }

          render();

          if (activeTabId && activeHostname) {
            queryTabStatus(activeTabId, true);
          }
        });
      }
    );
  }

  function queryTabStatus(tabId, allowInjectFallback) {
    chrome.tabs.sendMessage(
      tabId,
      { type: 'DUDT_GET_STATUS' },
      function (resp) {
        if (chrome.runtime.lastError || !resp) {
          if (allowInjectFallback && chrome.scripting) {
            chrome.scripting.executeScript(
              {
                target: { tabId: tabId, allFrames: true },
                files: ['shared/theme-engine.js', 'content.js']
              },
              function () {
                if (chrome.runtime.lastError) return;
                setTimeout(function () {
                  queryTabStatus(tabId, false);
                }, 60);
              }
            );
          }
          return;
        }
        if (resp.nativeTone) {
          nativeTone = resp.nativeTone;
        }
        if (typeof resp.adsHidden === 'number') adsHiddenCount = resp.adsHidden;
        render();
      }
    );
  }

  // Small bridge for the AI Theme Advisor (popup-ai.js), added in v1.1.0
  globalThis.DudtPopup = {
    getActiveTab: function () {
      return { tabId: activeTabId, hostname: activeHostname, nativeTone: nativeTone };
    },
    applySiteConfig: function (cfg) {
      if (!activeHostname) return false;
      scope = 'site';
      persistConfig(Object.assign({}, getEditingConfig(), cfg), true);
      return true;
    },
    // v1.2.0: AI Page Repair
    getSiteConfig: function () {
      if (!activeHostname) return null;
      return Engine.getEffectiveConfig(activeHostname, globalConfig, siteConfigs).config;
    },
    previewSiteConfig: function (cfg) {
      sendLivePreview(cfg ? Engine.normalizeConfig(cfg) : null);
    },
    getAdsHidden: function () { return adsHiddenCount; },
    refreshStatus: function () {
      if (activeTabId && activeHostname) setTimeout(function () { queryTabStatus(activeTabId, false); }, 350);
    },
    onChange: null
  };

  init();
})();
