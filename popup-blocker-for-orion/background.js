'use strict';
/* Popup Blocker for Orion — background (v1.4.0)
 * One job: open a blocked popup's URL in a real tab when the user
 * taps Open in the panel. tabs.create is extension-privileged, so
 * no popup blocker (including this one) can stop it. If Orion's
 * tabs API is unavailable, reply {ok:false} and content.js falls
 * back to the page hook's one-time native open.
 *
 * v1.2.0: update-check.js is loaded before this script; on
 * startup it runs one throttled update check (12 h, silent on
 * failure). The panel's Download button reuses the same
 * 'opb-open-tab' message with the update's .xpi link, so the
 * download goes through this privileged path and the blocker
 * never blocks its own update.
 */
(function () {
  var api = null;
  try { if (typeof browser !== 'undefined') api = browser; } catch (e) {}
  if (!api) { try { if (typeof chrome !== 'undefined') api = chrome; } catch (e) {} }
  if (!api || !api.runtime || !api.runtime.onMessage) return;

  /* -------- v1.3 redirect shield --------
   * Evidence (atlantic.bz, Dec 1 2026): after the popup route,
   * the same ad host also arrives as a SAME-TAB redirect with no
   * click at all. Page JS cannot cancel a location navigation,
   * so the background does it: content reports every blocked
   * popup host per tab; a main-frame GET navigation to one of
   * those hosts (cross-site vs the page's own host) is cancelled
   * unless the user intended that exact URL (a genuine link
   * click reported as nav-intent, or the panel's Current tab).
   * Fail-open everywhere: any error, missing API, or doubt
   * returns {} and the navigation proceeds.
   */
  var shieldBlocked = {}; // tabId -> { host: expires }
  var shieldAllow = {};   // tabId -> [{ url, expires }]
  var shieldPageHost = {}; // tabId -> host of the page that reported
  var SHIELD_BLOCK_MS = 5 * 60 * 1000;
  var SHIELD_ALLOW_MS = 10 * 1000;

  function shieldTabId(sender) {
    try { return sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null; }
    catch (e) { return null; }
  }
  function prune(map, now) {
    Object.keys(map).forEach(function (k) { if (map[k] < now) delete map[k]; });
  }

  /* -------- v1.4 toolbar badge --------
   * Quiet, Safari-style: the blocked count for this tab on the
   * toolbar button. Feature-detected — if Orion has no
   * browserAction badge, this silently does nothing and the
   * in-page capsule remains the indicator.
   */
  function setBadge(tabId, count) {
    try {
      var ba = api.browserAction || api.action;
      if (!ba || !ba.setBadgeText) return;
      var text = count > 0 ? String(Math.min(count, 99)) : '';
      var p = ba.setBadgeText({ tabId: tabId, text: text });
      if (p && typeof p.catch === 'function') p.catch(function () {});
      if (ba.setBadgeBackgroundColor) {
        var c = ba.setBadgeBackgroundColor({ tabId: tabId, color: '#ff3b30' });
        if (c && typeof c.catch === 'function') c.catch(function () {});
      }
    } catch (e) {}
  }

  api.runtime.onMessage.addListener(function (msg, sender) {
    if (!msg) return undefined;
    var tabId = shieldTabId(sender);
    if (tabId === null) return undefined;
    if (msg.type === 'opb-badge') {
      setBadge(tabId, Number(msg.count) || 0);
      return undefined;
    }
    try {
      if (msg.type === 'opb-blocked-note' && msg.host) {
        var hosts = shieldBlocked[tabId] || (shieldBlocked[tabId] = {});
        hosts[msg.host] = Date.now() + SHIELD_BLOCK_MS;
        try {
          if (sender.tab.url) shieldPageHost[tabId] = new URL(sender.tab.url).hostname;
        } catch (e) {}
      } else if (msg.type === 'opb-allow-nav' && msg.url) {
        var list = shieldAllow[tabId] || (shieldAllow[tabId] = []);
        list.push({ url: msg.url, expires: Date.now() + SHIELD_ALLOW_MS });
        if (list.length > 20) list.splice(0, list.length - 20);
      }
    } catch (e) {}
    return undefined;
  });

  try {
    if (api.webRequest && api.webRequest.onBeforeRequest) {
      api.webRequest.onBeforeRequest.addListener(function (details) {
        try {
          if (!details || details.type !== 'main_frame') return {};
          if (details.method && details.method !== 'GET') return {};
          var u = new URL(details.url);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return {};
          var now = Date.now();
          var allows = shieldAllow[details.tabId] || [];
          for (var i = allows.length - 1; i >= 0; i--) {
            if (allows[i].expires < now) { allows.splice(i, 1); continue; }
            if (allows[i].url === details.url) { allows.splice(i, 1); return {}; }
          }
          if (shieldPageHost[details.tabId] && shieldPageHost[details.tabId] === u.hostname) return {};
          var hosts = shieldBlocked[details.tabId];
          if (hosts && hosts[u.hostname] && hosts[u.hostname] > now) {
            try {
              var m = api.tabs.sendMessage(details.tabId, {
                type: 'opb-redirect-blocked', url: details.url,
              });
              if (m && typeof m.catch === 'function') m.catch(function () {});
            } catch (e) {}
            return { cancel: true };
          }
          return {};
        } catch (e) { return {}; }
      }, { urls: ['<all_urls>'], types: ['main_frame'] }, ['blocking']);
    }
  } catch (e) {}

  try {
    if (api.tabs && api.tabs.onRemoved) {
      api.tabs.onRemoved.addListener(function (tabId) {
        delete shieldBlocked[tabId];
        delete shieldAllow[tabId];
        delete shieldPageHost[tabId];
      });
    }
  } catch (e) {}

  api.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.type !== 'opb-open-tab' || !msg.url) return undefined;
    try {
      var p = new URL(msg.url);
      if (p.protocol !== 'http:' && p.protocol !== 'https:') {
        if (sendResponse) sendResponse({ ok: false, error: 'scheme' });
        return undefined;
      }
    } catch (e) {
      if (sendResponse) sendResponse({ ok: false, error: 'bad-url' });
      return undefined;
    }
    try {
      var result = api.tabs.create({ url: msg.url, active: true });
      if (result && typeof result.then === 'function') {
        return result.then(
          function () { return { ok: true }; },
          function (err) { return { ok: false, error: String(err && err.message || err) }; }
        );
      }
      if (sendResponse) sendResponse({ ok: true });
    } catch (err) {
      if (sendResponse) sendResponse({ ok: false, error: String(err && err.message || err) });
    }
    return undefined;
  });

  // Throttled auto update check on startup (non-persistent page:
  // this runs whenever the background wakes). Silent on failure.
  try {
    if (typeof OrionUpdateCheck !== 'undefined' && OrionUpdateCheck && OrionUpdateCheck.checkNow) {
      var chk = OrionUpdateCheck.checkNow(false);
      if (chk && typeof chk.catch === 'function') chk.catch(function () {});
    }
  } catch (e) {}
})();
