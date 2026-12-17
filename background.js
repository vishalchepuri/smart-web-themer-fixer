/**
 * Background service worker for Dark or Un-Dark Themer.
 * Handles per-tab badge updates, context menu quick actions, and keyboard shortcut cycling.
 */
importScripts('shared/theme-engine.js');

const Engine = globalThis.DudtThemeEngine;

const CYCLE_ORDER = [
  Engine.MODES.AUTO,
  Engine.MODES.DARK,
  Engine.MODES.LIGHT,
  Engine.MODES.OLED,
  Engine.MODES.SEPIA
];

function setTabBadge(tabId, mode, isActive) {
  if (!tabId) return;
  if (!isActive) {
    chrome.action.setBadgeText({ tabId, text: '' });
    return;
  }
  const meta = Engine.MODE_META[mode] || Engine.MODE_META.auto;
  const text = mode === Engine.MODES.AUTO ? 'ADJ' : meta.shortLabel;
  chrome.action.setBadgeText({ tabId, text });
  chrome.action.setBadgeBackgroundColor({ tabId, color: meta.badgeColor });
  chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
}

function setSiteMode(hostname, nextMode) {
  if (!hostname) return;
  chrome.storage.local.get(
    [Engine.STORAGE_KEYS.GLOBAL, Engine.STORAGE_KEYS.SITES],
    function (result) {
      if (chrome.runtime.lastError) return;
      const globalCfg = Engine.normalizeConfig(result[Engine.STORAGE_KEYS.GLOBAL]);
      const sites = Object.assign({}, result[Engine.STORAGE_KEYS.SITES] || {});
      const effective = Engine.getEffectiveConfig(hostname, globalCfg, sites);

      if (nextMode === globalCfg.mode && sites[hostname]) {
        delete sites[hostname];
      } else {
        sites[hostname] = Object.assign({}, effective.config, { mode: nextMode });
      }

      chrome.storage.local.set({ [Engine.STORAGE_KEYS.SITES]: sites });
    }
  );
}

function registerContextMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(function () {
    const parentId = chrome.contextMenus.create({
      id: 'dudt-root',
      title: 'Dark or Un-Dark Themer',
      contexts: ['page']
    });
    Object.keys(Engine.MODE_META).forEach(function (modeKey) {
      const meta = Engine.MODE_META[modeKey];
      chrome.contextMenus.create({
        id: 'dudt-mode-' + modeKey,
        parentId: parentId,
        title: meta.label,
        contexts: ['page']
      });
    });
  });
}

chrome.runtime.onInstalled.addListener(registerContextMenus);
chrome.runtime.onStartup.addListener(registerContextMenus);

if (chrome.contextMenus) {
  chrome.contextMenus.onClicked.addListener(function (info, tab) {
    if (!info.menuItemId || typeof info.menuItemId !== 'string') return;
    if (!info.menuItemId.startsWith('dudt-mode-')) return;
    const mode = info.menuItemId.replace('dudt-mode-', '');
    const hostname = Engine.getHostname((tab && tab.url) || info.pageUrl);
    if (hostname) {
      setSiteMode(hostname, mode);
    }
  });
}

chrome.runtime.onMessage.addListener(function (message, sender) {
  if (!message || message.type !== 'DUDT_TAB_BADGE') return;
  if (!sender || !sender.tab || !sender.tab.id) return;
  setTabBadge(sender.tab.id, message.mode, message.isActive);
});

chrome.commands.onCommand.addListener(function (command) {
  if (command !== 'cycle-theme') return;

  chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
    if (chrome.runtime.lastError || !tabs || !tabs[0]) return;
    const tab = tabs[0];

    const cycleForHostname = function (hostname) {
      if (!hostname) return;
      chrome.storage.local.get(
        [Engine.STORAGE_KEYS.GLOBAL, Engine.STORAGE_KEYS.SITES],
        function (result) {
          if (chrome.runtime.lastError) return;
          const globalCfg = Engine.normalizeConfig(result[Engine.STORAGE_KEYS.GLOBAL]);
          const sites = result[Engine.STORAGE_KEYS.SITES] || {};
          const effective = Engine.getEffectiveConfig(hostname, globalCfg, sites);
          const idx = CYCLE_ORDER.indexOf(effective.config.mode);
          const nextMode = CYCLE_ORDER[(idx + 1) % CYCLE_ORDER.length];
          setSiteMode(hostname, nextMode);
        }
      );
    };

    const directHost = Engine.getHostname(tab.url);
    if (directHost) {
      cycleForHostname(directHost);
    } else if (tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'DUDT_GET_STATUS' }, function (resp) {
        if (chrome.runtime.lastError || !resp || !resp.hostname) return;
        cycleForHostname(resp.hostname);
      });
    }
  });
});
