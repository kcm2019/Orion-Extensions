'use strict';
/* Popup Blocker for Orion v1.5.0 (Firefox MV2) — content script.
 *
 * The blocking engine is unchanged from v1.3.0 (page-hook.js is
 * untouched). v1.4 is the usability/visual layer:
 *  - Apple-style glass UI: light + dark materials, one morphing
 *    capsule (pill <-> badge), grouped panel / bottom sheet,
 *    spring-like motion, reduced-motion/transparency support,
 *    44pt targets, VoiceOver announcements, keyboard support.
 *  - Settings that exist before anything is blocked: the panel,
 *    the toolbar popup (popup.html) and Settings (options.html)
 *    share one schema (opb_settings) via opb-core.js; changes
 *    propagate to open pages through storage.onChanged.
 *  - Per-site mode override, "allow for 10 minutes" timed
 *    grants with countdown + auto-expiry, searchable allowlist
 *    (in Settings), and a capped local history log for stats.
 *  - Storm coalescing: counts tick, announcements throttle, the
 *    capsule does not re-expand after dismissal unless a new
 *    host appears.
 *
 * Fail-open: every UI path is wrapped so a throw can never break
 * the page or the blocking path. No new permissions.
 */
(function () {
  var api = null;
  try { if (typeof browser !== 'undefined') api = browser; } catch (e) {}
  if (!api) { try { if (typeof chrome !== 'undefined') api = chrome; } catch (e) {} }
  var Core = (typeof OpbCore !== 'undefined' && OpbCore) ? OpbCore : null;

  var IS_TOP = false;
  try { IS_TOP = window.top === window; } catch (e) { IS_TOP = true; }
  var HOST = '';
  try { HOST = window.location.hostname || ''; } catch (e) {}

  /* ---------------- settings ---------------- */
  var SETTINGS = Core ? Core.defaultSettings()
    : { v: 1, mode: 'strict', allowlist: [], siteModes: {}, tempAllow: {}, seenFirstBlock: false };
  var settingsLoaded = false;
  var tempTimer = null;

  function normalize(raw, legacy) {
    if (Core) return Core.normalizeSettings(raw, legacy);
    var s = { v: 1, mode: 'strict', allowlist: [], siteModes: {}, tempAllow: {}, seenFirstBlock: false };
    if (legacy && legacy.opb_mode) s.mode = legacy.opb_mode;
    if (legacy && Array.isArray(legacy.opb_allowlist)) s.allowlist = legacy.opb_allowlist;
    return s;
  }
  function siteStateNow() {
    if (Core) return Core.siteState(SETTINGS, HOST, Date.now());
    return { allowed: SETTINGS.allowlist.indexOf(HOST) !== -1, via: null, tempExpires: 0, mode: SETTINGS.mode };
  }
  function siteAllowed() { return siteStateNow().allowed; }

  function storageGet(keys) {
    return new Promise(function (resolve) {
      try {
        if (api && api.storage && api.storage.local) {
          var p = api.storage.local.get(keys);
          if (p && typeof p.then === 'function') {
            p.then(function (s) { resolve(s || {}); }, function () { resolve(localFallback(keys)); });
          } else {
            api.storage.local.get(keys, function (s) { resolve(s || {}); });
          }
          return;
        }
      } catch (e) {}
      resolve(localFallback(keys));
      function localFallback(ks) {
        var out = {};
        try {
          ks.forEach(function (k) {
            var v = localStorage.getItem(k);
            if (v != null) { try { out[k] = JSON.parse(v); } catch (e) { out[k] = v; } }
          });
        } catch (err) {}
        return out;
      }
    });
  }
  function storageSet(data) {
    try {
      if (api && api.storage && api.storage.local) {
        var p = api.storage.local.set(data);
        if (p && typeof p.catch === 'function') p.catch(function () {});
        return;
      }
    } catch (e) {}
    try {
      Object.keys(data).forEach(function (k) { localStorage.setItem(k, JSON.stringify(data[k])); });
    } catch (e) {}
  }
  function saveSettings() {
    // New schema + legacy keys, so a downgrade keeps working.
    storageSet({
      opb_settings: SETTINGS,
      opb_mode: SETTINGS.mode,
      opb_allowlist: SETTINGS.allowlist,
    });
  }
  function loadSettings() {
    return storageGet(['opb_settings', 'opb_mode', 'opb_allowlist']).then(function (s) {
      SETTINGS = normalize(s.opb_settings, s);
      if (Core && Core.pruneTemp(SETTINGS, Date.now())) saveSettings();
      settingsLoaded = true;
      pushConfig();
      scheduleTempExpiry();
      renderControls();
      checkScrollLock('settings');
    }).catch(function () { settingsLoaded = true; pushConfig(); });
  }
  function scheduleTempExpiry() {
    if (tempTimer) { clearTimeout(tempTimer); tempTimer = null; }
    if (!Core) return;
    var next = Core.nextTempExpiry(SETTINGS, Date.now());
    if (!next) return;
    tempTimer = setTimeout(function () {
      var wasAllowed = siteAllowed();
      if (Core.pruneTemp(SETTINGS, Date.now())) saveSettings();
      pushConfig();
      scheduleTempExpiry();
      renderControls();
      if (wasAllowed && !siteAllowed()) setStatus('Temporary allowance ended — popups are blocked again');
    }, Math.max(50, next - Date.now() + 50));
  }
  // Popup/Settings edits land here live, without a reload.
  try {
    if (api && api.storage && api.storage.onChanged) {
      api.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes.opb_settings) return;
        SETTINGS = normalize(changes.opb_settings.newValue, null);
        pushConfig();
        scheduleTempExpiry();
        renderControls();
        checkScrollLock('settings-change');
      });
    }
  } catch (e) {}

  function pushConfig() {
    var st = siteStateNow();
    try {
      window.postMessage({
        __opb: true, from: 'content', type: 'config',
        mode: st.mode, allowSite: st.allowed,
        scrollUnlock: scrollModeForSite(),
      }, '*');
    } catch (e) {}
  }

  /* ---------------- inject the page hook (unchanged) ---------------- */
  function hookUrl() {
    try { if (api && api.runtime && api.runtime.getURL) return api.runtime.getURL('page-hook.js'); }
    catch (e) {}
    return null;
  }
  var hookReady = false;
  var hookCode = null;

  function inlineScript(code) {
    try {
      var w = window.wrappedJSObject;
      if (w && w.document) {
        var sv = w.document.createElement('script');
        sv.textContent = code;
        (w.document.head || w.document.documentElement).appendChild(sv);
        sv.remove();
        return true;
      }
    } catch (e) {}
    try {
      var s = document.createElement('script');
      s.textContent = code;
      (document.head || document.documentElement).appendChild(s);
      s.remove();
      return true;
    } catch (e) {}
    return false;
  }
  function injectViaSrc(url) {
    var parent = document.head || document.documentElement;
    if (!parent || !url) return;
    try {
      var s = document.createElement('script');
      s.src = url;
      parent.appendChild(s);
      setTimeout(function () { try { s.remove(); } catch (e) {} }, 1000);
    } catch (e) {}
  }
  function injectHook() {
    var url = hookUrl();
    if (!url) return;
    var done = false;
    function useCode(code) {
      if (done) return;
      done = true;
      hookCode = code;
      inlineScript(code);
      setTimeout(function () { if (!hookReady) injectViaSrc(url); }, 700);
      setTimeout(function () {
        if (!hookReady && hookCode) {
          try {
            var w = window.wrappedJSObject;
            if (w && typeof w.eval === 'function') w.eval(hookCode);
            else inlineScript(hookCode);
          } catch (e) {}
        }
      }, 1600);
    }
    if (typeof fetch === 'function') {
      fetch(url).then(function (r) { return r.text(); }).then(useCode)
        .catch(function () { injectViaSrc(url); });
    } else {
      injectViaSrc(url);
    }
  }
  injectHook();

  /* ---------------- blocked entries, history, badge ---------------- */
  var entries = []; // newest last
  var MAX_ENTRIES = 50;
  var historyCache = null;
  var historyQueue = [];
  var historyTimer = null;

  function bgSend(msg) {
    try {
      if (api && api.runtime && api.runtime.sendMessage) {
        var p = api.runtime.sendMessage(msg);
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) {}
  }
  function hostOf(url) {
    if (Core) return Core.hostOf(url);
    try { return new URL(url).hostname || url; } catch (e) { return url; }
  }
  function reportBadge() { bgSend({ type: 'opb-badge', count: entries.length }); }

  function queueHistory(entry) {
    if (!IS_TOP) return;
    historyQueue.push({ t: entry.time || Date.now(), host: hostOf(entry.url), kind: entry.kind || '' });
    if (historyTimer) return;
    historyTimer = setTimeout(flushHistory, 800);
  }
  function flushHistory() {
    historyTimer = null;
    var items = historyQueue;
    historyQueue = [];
    if (!items.length) return;
    var apply = function (list) {
      var next = list;
      items.forEach(function (item) {
        next = Core ? Core.historyAppend(next, item, Core.HISTORY_CAP)
          : next.concat([item]).slice(-200);
      });
      historyCache = next;
      storageSet({ opb_history: next });
    };
    if (historyCache) { apply(historyCache); return; }
    storageGet(['opb_history']).then(function (s) {
      apply(Array.isArray(s.opb_history) ? s.opb_history : []);
    }).catch(function () { apply([]); });
  }

  function addEntry(entry, frameHost) {
    if (!entry || !entry.id) return;
    if (entries.some(function (x) { return x.id === entry.id; })) return;
    entry.frameHost = frameHost || '';
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
    try {
      var host = new URL(entry.url).hostname;
      if (host) bgSend({ type: 'opb-blocked-note', host: host, url: entry.url });
    } catch (e) {}
    queueHistory(entry);
    reportBadge();
    onNewBlock(entry);
  }
  function updateEntry(id, url) {
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id === id) {
        entries[i].url = url;
        entries[i].pendingBlank = false;
        renderList();
        return;
      }
    }
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__opb !== true) return;
    if (d.type === 'need-config') { pushConfig(); return; }
    if (d.type === 'hook-ready') {
      if (e.source === window) { hookReady = true; renderControls(); }
      return;
    }
    if (d.type === 'nav-intent') {
      if (d.url) bgSend({ type: 'opb-allow-nav', url: d.url });
      return;
    }
    if (d.type === 'blocked') {
      if (e.source !== window && d.from !== 'frame' && d.from !== 'frame-realm') return;
      if (IS_TOP) {
        addEntry(d.entry, (d.from === 'frame' || d.from === 'frame-realm') ? d.frameHost : '');
      }
      return;
    }
    if (d.type === 'blocked-update') {
      if (IS_TOP) updateEntry(d.id, d.url);
      return;
    }
    if (d.type === 'blocked-forward' && IS_TOP) {
      addEntry(d.entry, d.frameHost);
    }
  });

  // Background messages: redirect-shield notices + popup state
  // queries (the toolbar popup asks the page what it knows).
  try {
    if (api && api.runtime && api.runtime.onMessage) {
      api.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
        if (!msg) return undefined;
        if (msg.type === 'opb-redirect-blocked' && msg.url) {
          if (IS_TOP) {
            addEntry({
              id: 'opb-redir-' + Date.now().toString(36),
              kind: 'redirect',
              url: msg.url,
              pendingBlank: false,
              target: '',
              note: 'same-tab redirect to a blocked popup host, stopped by the redirect shield',
              time: Date.now(),
            }, '');
          }
          return undefined;
        }
        if (msg.type === 'opb-get-state' && IS_TOP) {
          var st = siteStateNow();
          var resp = {
            host: HOST, count: entries.length, hookReady: hookReady,
            mode: SETTINGS.mode, effectiveMode: st.mode,
            allowed: st.allowed, via: st.via, tempExpires: st.tempExpires,
          };
          if (sendResponse) sendResponse(resp);
          return resp;
        }
        if (msg.type === 'opb-reload-settings') { loadSettings(); return undefined; }
        return undefined;
      });
    }
  } catch (e) {}

  // Subframe: forward blocks to the top frame's panel.
  if (!IS_TOP) {
    window.addEventListener('message', function (e) {
      if (e.source !== window) return;
      var d = e.data;
      if (!d || d.__opb !== true || d.from === 'content') return;
      if (d.type === 'blocked' || d.type === 'blocked-update') {
        try {
          window.top.postMessage({
            __opb: true, from: 'frame',
            type: d.type === 'blocked' ? 'blocked-forward' : 'blocked-update',
            entry: d.entry, id: d.id, url: d.url,
            frameHost: window.location.hostname,
          }, '*');
        } catch (err) {}
      }
    });
  }

  /* ---------------- opening blocked popups ---------------- */
  function isOpenable(url) {
    try {
      var p = new URL(url).protocol;
      return p === 'http:' || p === 'https:';
    } catch (e) { return false; }
  }
  function pageHookOpen(url) {
    try {
      window.postMessage({ __opb: true, from: 'content', type: 'open-now', url: url }, '*');
    } catch (e) {}
  }
  function openInNewTab(entry) {
    if (!isOpenable(entry.url)) { setStatus('That link cannot be opened safely'); return; }
    var sent = false;
    try {
      if (api && api.runtime && api.runtime.sendMessage) {
        var p = api.runtime.sendMessage({ type: 'opb-open-tab', url: entry.url });
        sent = true;
        if (p && typeof p.then === 'function') {
          p.then(function (resp) {
            if (!resp || !resp.ok) { pageHookOpen(entry.url); }
          }, function () { pageHookOpen(entry.url); });
        }
      }
    } catch (e) {}
    if (!sent) pageHookOpen(entry.url);
  }
  function openInCurrentTab(entry) {
    if (!isOpenable(entry.url)) { setStatus('That link cannot be opened safely'); return; }
    bgSend({ type: 'opb-allow-nav', url: entry.url });
    setTimeout(function () { window.location.href = entry.url; }, 60);
  }
  function copyUrl(entry, btn) {
    function done() {
      if (btn) {
        var old = btn.textContent;
        btn.textContent = 'Copied';
        btn.classList.add('copied');
        setTimeout(function () { btn.textContent = old; btn.classList.remove('copied'); }, 1200);
      }
      setStatus('Link copied');
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(entry.url).then(done, function () { legacyCopy(); });
        return;
      }
    } catch (e) {}
    legacyCopy();
    function legacyCopy() {
      try {
        var ta = document.createElement('textarea');
        ta.value = entry.url;
        ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0;';
        document.documentElement.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        done();
      } catch (err) { setStatus('Copy failed — the full link is in the details'); }
    }
  }


  /* ---------------- scroll unlock (v1.5) ----------------
   * Paywall/consent scroll locks: overflow:hidden on html/body,
   * position:fixed body with a negative top offset, lock
   * classes, touch-action:none, and JS wheel/touchmove
   * preventDefault handlers (the page hook forces those passive;
   * see page-hook.js). Auto mode unlocks locks present at load
   * and any lock the user tries to scroll against twice, but
   * leaves a lock that appears right after a tap (a menu/modal
   * the user opened) alone until scroll intent shows. Always
   * unlocks everything; Off never touches it. Per-site opt-out
   * in the panel. Fail-open throughout.
   */
  var scrollState = {
    locked: false, unlocked: false, attempts: 0,
    lastTapAt: null, loadAt: Date.now(), applying: false,
    noticeMode: false, started: false,
  };
  function scrollModeForSite() {
    if (SETTINGS.scrollOffSites && SETTINGS.scrollOffSites.indexOf(HOST) !== -1) return 'off';
    return SETTINGS.scrollUnlock || 'auto';
  }
  function lockPresentNow() {
    try {
      var nodes = [document.documentElement, document.body];
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n) continue;
        var cs = window.getComputedStyle ? getComputedStyle(n) : null;
        if (Core && Core.isLockStyle(cs)) return true;
        // When our !important sheet masks the computed style,
        // the site's intent still shows in inline style/classes.
        if (scrollState.unlocked && n.style &&
            (n.style.overflow === 'hidden' || n.style.overflowY === 'hidden')) return true;
      }
    } catch (e) {}
    return false;
  }
  function pageTaller() {
    try {
      var h = Math.max(
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0);
      return h > window.innerHeight * 1.15;
    } catch (e) { return false; }
  }
  function ensureUnlockSheet() {
    try {
      if (document.getElementById('opb-scroll-unlock')) return;
      var style = document.createElement('style');
      style.id = 'opb-scroll-unlock';
      style.textContent =
        'html.opb-unlocked, body.opb-unlocked { overflow:visible !important;' +
        ' overflow-y:auto !important; overflow-x:visible !important;' +
        ' position:static !important; height:auto !important;' +
        ' max-height:none !important; touch-action:auto !important;' +
        ' overscroll-behavior:auto !important; }';
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {}
  }
  function applyUnlock() {
    if (scrollState.applying) return;
    scrollState.applying = true;
    try {
      ensureUnlockSheet();
      var restoreY = 0;
      [document.documentElement, document.body].forEach(function (n) {
        if (!n) return;
        // position:fixed + top:-Npx trick: remember where the
        // reader was so unlocking does not jump to the top.
        try {
          if (n.style && n.style.top && /^-\d/.test(n.style.top)) {
            restoreY = Math.max(restoreY, Math.abs(parseInt(n.style.top, 10)) || 0);
            n.style.removeProperty('top');
          }
          if (n.style) {
            ['overflow', 'overflow-y', 'overflow-x', 'touch-action'].forEach(function (prop) {
              var v = n.style.getPropertyValue(prop);
              if (v === 'hidden' || v === 'clip' || v === 'none') n.style.removeProperty(prop);
            });
            if (n.style.position === 'fixed') n.style.removeProperty('position');
            if (n.style.height === '100%' || n.style.height === '100vh') n.style.removeProperty('height');
          }
          if (n.classList && Core) {
            Core.LOCK_CLASSES.forEach(function (c) { n.classList.remove(c); });
            n.classList.add('opb-unlocked');
          }
        } catch (e) {}
      });
      var wasUnlocked = scrollState.unlocked;
      scrollState.unlocked = true;
      scrollState.locked = true;
      if (restoreY > 0) { try { window.scrollTo(0, restoreY); } catch (e) {} }
      if (!wasUnlocked) onScrollUnlocked();
    } catch (e) {}
    scrollState.applying = false;
  }
  function removeUnlock() {
    try {
      [document.documentElement, document.body].forEach(function (n) {
        if (n && n.classList) n.classList.remove('opb-unlocked');
      });
    } catch (e) {}
    scrollState.unlocked = false;
  }
  function checkScrollLock(reason) {
    if (!IS_TOP || !document.body) return;
    try {
      var mode = scrollModeForSite();
      if (mode === 'off') {
        if (scrollState.unlocked) removeUnlock();
        scrollState.locked = lockPresentNow();
        return;
      }
      var locked = lockPresentNow();
      scrollState.locked = locked || scrollState.unlocked;
      if (!locked && !scrollState.unlocked) return;
      var decide = Core ? Core.shouldUnlock({
        mode: mode,
        offSite: false,
        lockPresent: locked || scrollState.unlocked,
        pageTaller: pageTaller() || scrollState.unlocked,
        msSinceLoad: Date.now() - scrollState.loadAt,
        msSinceInteractiveTap: scrollState.lastTapAt == null ? null : Date.now() - scrollState.lastTapAt,
        scrollAttempts: scrollState.attempts,
      }) : locked;
      if (decide) applyUnlock();
      renderControls();
    } catch (e) {}
  }
  function onScrollUnlocked() {
    setStatus('Scrolling was locked on this page — unlocked');
    if (uiState === 'panel') { renderControls(); return; }
    if (uiState === 'hidden' && !entries.length) {
      try {
        buildUi();
        if (!ui) return;
        scrollState.noticeMode = true;
        setUiState('pill');
        if (shrinkTimer) clearTimeout(shrinkTimer);
        shrinkTimer = setTimeout(function () {
          scrollState.noticeMode = false;
          if (uiState === 'pill' && !entries.length) setUiState('hidden');
          else if (uiState === 'pill') setUiState('badge');
          updateCapsule();
        }, 3500);
      } catch (e) {}
    }
  }
  function startScrollWatch() {
    if (!IS_TOP || scrollState.started) return;
    scrollState.started = true;
    try {
      window.addEventListener('pointerdown', function (e) {
        try {
          var t = e.target;
          if (t && t.closest && t.closest('a, button, input, select, textarea, [role="button"]')) {
            scrollState.lastTapAt = Date.now();
          }
        } catch (err) {}
      }, true);
      var attempt = function () {
        if (scrollState.locked && !scrollState.unlocked) {
          scrollState.attempts += 1;
          checkScrollLock('scroll-intent');
        }
      };
      window.addEventListener('wheel', attempt, { passive: true, capture: true });
      window.addEventListener('touchmove', attempt, { passive: true, capture: true });
      window.addEventListener('keydown', function (e) {
        if (e.key === 'PageDown' || e.key === 'ArrowDown' || e.key === ' ') attempt();
      }, true);
      var debounce = null;
      var mo = new MutationObserver(function () {
        if (scrollState.applying) return;
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(function () { checkScrollLock('mutation'); }, 150);
      });
      var observe = function () {
        try {
          if (document.documentElement) mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
          if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
        } catch (e) {}
      };
      observe();
      document.addEventListener('DOMContentLoaded', function () { observe(); checkScrollLock('dom'); });
      [400, 1200, 3000, 6000, 10000, 15000].forEach(function (ms) {
        setTimeout(function () { observe(); checkScrollLock('timed'); }, ms);
      });
    } catch (e) {}
  }

  /* ---------------- update checker (v1.2.0, top frame) ---------------- */
  var updInfo = { available: null, dismissed: null };
  function updateChecker() {
    try { if (typeof OrionUpdateCheck !== 'undefined' && OrionUpdateCheck) return OrionUpdateCheck; }
    catch (e) {}
    return null;
  }
  function refreshUpdateState() {
    var uc = updateChecker();
    if (!uc || !uc.getState) return Promise.resolve();
    return uc.getState().then(function (s) {
      updInfo.available = s.available || null;
      updInfo.dismissed = s.dismissed || null;
      renderUpdateArea();
    }).catch(function () {});
  }
  function renderUpdateArea() {
    if (!ui || !ui.upd) return;
    if (!updateChecker()) { ui.upd.classList.add('hidden'); return; }
    ui.upd.classList.remove('hidden');
    var a = updInfo.available;
    var show = !!(a && a.version && a.version !== updInfo.dismissed);
    ui.updRow.classList.toggle('hidden', !show);
    if (show) ui.updText.textContent = 'Update available: version ' + a.version;
  }
  function setUpdStatus(msg) {
    if (ui && ui.updStatus) ui.updStatus.textContent = msg || '';
  }
  function downloadUpdate() {
    var a = updInfo.available;
    if (!a || !a.update_link) { setUpdStatus('No download link in the update feed'); return; }
    openInNewTab({ url: a.update_link });
  }
  function dismissUpdate() {
    var uc = updateChecker();
    var a = updInfo.available;
    if (uc && uc.dismiss && a && a.version) {
      try { uc.dismiss(a.version); } catch (e) {}
      updInfo.dismissed = a.version;
    }
    renderUpdateArea();
  }
  function manualUpdateCheck() {
    var uc = updateChecker();
    if (!uc || !uc.checkNow) { setUpdStatus('Update checker unavailable'); return; }
    setUpdStatus('Checking…');
    uc.checkNow(true).then(function (r) {
      if (r && r.state === 'update') setUpdStatus('Update available: version ' + r.version);
      else if (r && r.state === 'current') setUpdStatus('You are on the latest version (' + uc.currentVersion() + ')');
      else setUpdStatus('Could not check for updates');
      return refreshUpdateState();
    }).catch(function () { setUpdStatus('Could not check for updates'); });
  }
  function openSettings() {
    try {
      if (api && api.runtime && api.runtime.openOptionsPage) {
        var p = api.runtime.openOptionsPage();
        if (p && typeof p.catch === 'function') p.catch(function () { openSettingsTab(); });
        return;
      }
    } catch (e) {}
    openSettingsTab();
    function openSettingsTab() {
      try {
        var url = api.runtime.getURL('options.html');
        openInNewTab({ url: url });
      } catch (e) { setStatus('Settings are unavailable in this browser'); }
    }
  }

  /* ---------------- UI (top frame only) ---------------- */
  var ui = null;
  var uiState = 'hidden'; // hidden | pill | badge | panel
  var shrinkTimer = null;
  var userDismissed = false;
  var knownHosts = {};
  var recentBlockTimes = [];
  var expandedHosts = {};
  var lastAnnounceAt = 0;
  var pendingAnnounce = 0;
  var announceTimer = null;
  var renderTimer = null;
  var panelTickTimer = null;
  var reducedMotion = false;
  try {
    reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) {}

  var GLYPH = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">' +
    '<rect x="7" y="7" width="13" height="11" rx="2.5"/>' +
    '<path d="M4 16.5v-11A2.5 2.5 0 0 1 6.5 3h11"/>' +
    '<line x1="3.5" y1="20.5" x2="20.5" y2="3.5"/></svg>';
  var XMARK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>';
  var CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 5 16 12 9 19"/></svg>';

  var CSS = [
    ':host { all: initial; }',
    '.root { --label:#000; --secondary:rgba(60,60,67,.62); --tertiary:rgba(60,60,67,.4);',
    '  --separator:rgba(60,60,67,.16); --fill:rgba(120,120,128,.12); --fill2:rgba(120,120,128,.2);',
    '  --glass:rgba(250,250,252,.78); --solid:#f7f7fa; --accent:#007aff; --red:#ff3b30;',
    '  --green:#34c759; --orange:#ff9500; --shadow:0 12px 40px rgba(0,0,0,.22),0 2px 10px rgba(0,0,0,.12);',
    '  font-family:-apple-system,system-ui,"SF Pro Text",sans-serif; color:var(--label);',
    '  -webkit-text-size-adjust:100%; font-size:16px; line-height:1.35; }',
    '@media (prefers-color-scheme: dark) { .root { --label:#fff; --secondary:rgba(235,235,245,.62);',
    '  --tertiary:rgba(235,235,245,.4); --separator:rgba(84,84,88,.55); --fill:rgba(120,120,128,.24);',
    '  --fill2:rgba(120,120,128,.36); --glass:rgba(32,32,36,.74); --solid:#1c1c1f; --accent:#0a84ff;',
    '  --red:#ff453a; --green:#30d158; --orange:#ff9f0a; --shadow:0 12px 40px rgba(0,0,0,.55),0 2px 10px rgba(0,0,0,.4); } }',
    '@media (prefers-contrast: more) { .root { --secondary:rgba(60,60,67,.85); --separator:rgba(60,60,67,.45); } }',
    '.wrap { position:fixed; top:calc(env(safe-area-inset-top,0px) + 10px);',
    '  right:calc(env(safe-area-inset-right,0px) + 10px); z-index:2147483647;',
    '  display:flex; flex-direction:column; align-items:flex-end; gap:8px; pointer-events:none; }',
    '.glass { background:var(--glass); -webkit-backdrop-filter:blur(22px) saturate(180%);',
    '  backdrop-filter:blur(22px) saturate(180%); box-shadow:var(--shadow), inset 0 .5px 0 rgba(255,255,255,.35);',
    '  border:.5px solid var(--separator); }',
    '@media (prefers-reduced-transparency: reduce) { .glass { background:var(--solid);',
    '  -webkit-backdrop-filter:none; backdrop-filter:none; } }',
    'button { font:inherit; color:inherit; background:none; border:0; padding:0; margin:0;',
    '  cursor:pointer; pointer-events:auto; -webkit-tap-highlight-color:transparent; }',
    'button:focus-visible, [tabindex]:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }',
    'button:active { transform:scale(.97); }',
    /* capsule: one element morphing pill <-> badge */
    '.capsule { display:flex; align-items:center; gap:8px; min-height:44px; min-width:44px;',
    '  border-radius:999px; padding:6px 8px 6px 12px; text-align:left;',
    '  transition:padding .38s cubic-bezier(.32,.72,0,1), transform .38s cubic-bezier(.32,.72,0,1), opacity .25s; }',
    '.capsule .glyph { color:var(--red); display:flex; flex:none; }',
    '.capsule .ctext { overflow:hidden; white-space:nowrap; max-width:230px; opacity:1;',
    '  transition:max-width .38s cubic-bezier(.32,.72,0,1), opacity .22s; }',
    '.capsule .ctitle { display:block; font-size:.9375rem; font-weight:600; letter-spacing:-.01em; }',
    '.capsule .csub { display:block; font-size:.75rem; color:var(--secondary); }',
    '.capsule .count { flex:none; min-width:26px; height:26px; padding:0 7px; border-radius:999px;',
    '  background:var(--red); color:#fff; font-size:.8125rem; font-weight:700;',
    '  display:flex; align-items:center; justify-content:center; font-variant-numeric:tabular-nums; }',
    '.capsule.badge { padding:6px; }',
    '.capsule.badge .ctext { max-width:0; opacity:0; }',
    '.capsule.enter { animation:opb-in .38s cubic-bezier(.32,.72,0,1); }',
    '@keyframes opb-in { from { transform:translateY(-14px) scale(.92); opacity:0; } to { transform:none; opacity:1; } }',
    '.capsule.pulse .count { animation:opb-pulse .45s cubic-bezier(.32,.72,0,1); }',
    '@keyframes opb-pulse { 0%{transform:scale(1)} 40%{transform:scale(1.18)} 100%{transform:scale(1)} }',
    '.count.roll { animation:opb-roll .3s cubic-bezier(.32,.72,0,1); }',
    '@keyframes opb-roll { from { transform:translateY(45%); opacity:.2; } to { transform:none; opacity:1; } }',
    /* scrim + panel */
    '.scrim { position:fixed; inset:0; background:rgba(0,0,0,.32); opacity:0; pointer-events:none;',
    '  transition:opacity .28s; z-index:2147483646; }',
    '.scrim.on { opacity:1; pointer-events:auto; }',
    '.panel { pointer-events:auto; width:min(364px, calc(100vw - 20px));',
    '  max-height:min(72vh, 640px); max-height:min(72dvh, 640px);',
    '  display:flex; flex-direction:column; border-radius:22px; overflow:hidden;',
    '  transform-origin:top right; animation:opb-panel-in .32s cubic-bezier(.32,.72,0,1); }',
    '@keyframes opb-panel-in { from { transform:scale(.92) translateY(-8px); opacity:0; } to { transform:none; opacity:1; } }',
    '.panel.closing { animation:opb-panel-out .22s cubic-bezier(.32,.72,0,1) forwards; }',
    '@keyframes opb-panel-out { to { transform:scale(.94) translateY(-6px); opacity:0; } }',
    '.grabber { display:none; }',
    '@media (max-width:560px) {',
    '  .panel { position:fixed; left:8px; right:8px; width:auto;',
    '    bottom:calc(env(safe-area-inset-bottom,0px) + 8px); border-radius:26px;',
    '    max-height:82vh; max-height:82dvh; transform-origin:bottom center;',
    '    animation:opb-sheet-in .36s cubic-bezier(.32,.72,0,1); }',
    '  @keyframes opb-sheet-in { from { transform:translateY(56px); opacity:.4; } to { transform:none; opacity:1; } }',
    '  .panel.closing { animation:opb-sheet-out .24s cubic-bezier(.32,.72,0,1) forwards; }',
    '  @keyframes opb-sheet-out { to { transform:translateY(72px); opacity:0; } }',
    '  .grabber { display:block; width:38px; height:5px; border-radius:99px;',
    '    background:var(--tertiary); margin:8px auto 2px; flex:none; }',
    '}',
    '.phead { display:flex; align-items:center; gap:8px; padding:10px 8px 4px 16px; flex:none;',
    '  touch-action:none; }',
    '.phead .glyph { color:var(--red); display:flex; }',
    '.ptitle { font-size:1.0625rem; font-weight:700; letter-spacing:-.02em; flex:1; }',
    '.psub { font-size:.8125rem; color:var(--secondary); font-weight:400; }',
    '.iconbtn { width:44px; height:44px; border-radius:999px; display:flex; align-items:center;',
    '  justify-content:center; color:var(--secondary); flex:none; }',
    '.iconbtn:active { background:var(--fill); }',
    '.scroll { overflow-y:auto; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; }',
    '.section { padding:8px 16px 4px; }',
    '.seclabel { font-size:.75rem; font-weight:600; color:var(--secondary);',
    '  text-transform:uppercase; letter-spacing:.05em; margin:6px 2px; }',
    '.groupbox { background:var(--fill); border-radius:14px; overflow:hidden; }',
    '.rowline { display:flex; align-items:center; gap:10px; min-height:52px; padding:6px 12px; }',
    '.rowline + .rowline { border-top:.5px solid var(--separator); }',
    '.rowline .grow { flex:1; min-width:0; }',
    '.rowtitle { font-size:.9375rem; font-weight:500; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
    '.rowsub { font-size:.8125rem; color:var(--secondary); }',
    /* segmented control */
    '.seg { display:flex; background:var(--fill); border-radius:10px; padding:2px; gap:2px; }',
    '.seg button { flex:1; min-height:36px; border-radius:8px; font-size:.875rem; font-weight:500;',
    '  color:var(--label); position:relative; transition:background .25s, box-shadow .25s; padding:0 10px; }',
    '.seg button[aria-checked="true"] { background:var(--solid); font-weight:600;',
    '  box-shadow:0 1px 4px rgba(0,0,0,.16), 0 0 0 .5px var(--separator); }',
    /* switch */
    '.switch { width:52px; height:32px; border-radius:999px; background:var(--fill2); flex:none;',
    '  position:relative; transition:background .28s; min-height:44px; background-clip:content-box;',
    '  padding:6px 0; box-sizing:content-box; }',
    '.switch::after { content:""; position:absolute; top:8px; left:2px; width:28px; height:28px;',
    '  border-radius:999px; background:#fff; box-shadow:0 2px 6px rgba(0,0,0,.25);',
    '  transition:transform .28s cubic-bezier(.32,.72,0,1); }',
    '.switch[aria-checked="true"] { background:var(--green); background-clip:content-box; }',
    '.switch[aria-checked="true"]::after { transform:translateX(20px); }',
    '.tempbar { height:4px; border-radius:99px; background:var(--fill2); overflow:hidden; margin-top:6px; }',
    '.tempbar i { display:block; height:100%; background:var(--green); border-radius:99px;',
    '  transition:width 1s linear; }',
    '.textbtn { color:var(--accent); font-size:.9375rem; font-weight:500; min-height:44px;',
    '  display:inline-flex; align-items:center; padding:0 4px; }',
    '.textbtn.red { color:var(--red); }',
    '.hookwarn { margin:8px 16px 0; padding:10px 12px; border-radius:14px;',
    '  background:rgba(255,149,0,.16); font-size:.8125rem; }',
    '.hookwarn b { display:block; font-size:.875rem; margin-bottom:2px; }',
    '.status { font-size:.8125rem; color:var(--secondary); padding:6px 18px 0; min-height:0; }',
    '.status:empty { display:none; }',
    /* entries */
    '.entry { background:var(--fill); border-radius:14px; margin:0 16px 8px; overflow:hidden;',
    '  animation:opb-entry-in .3s cubic-bezier(.32,.72,0,1); }',
    '@keyframes opb-entry-in { from { transform:translateY(8px); opacity:0; } to { transform:none; opacity:1; } }',
    '.entry.leaving { transition:opacity .18s, transform .18s; opacity:0; transform:translateX(-24px); }',
    '.entrymain { display:flex; gap:10px; padding:10px 12px 4px; align-items:flex-start; touch-action:pan-y; }',
    '.tile { width:36px; height:36px; border-radius:9px; flex:none; display:flex; align-items:center;',
    '  justify-content:center; font-weight:700; font-size:1rem; color:#fff;',
    '  background:linear-gradient(145deg,#8e8e93,#636366); }',
    '.entry .grow { flex:1; min-width:0; }',
    '.dom { font-size:.9375rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
    '.dom .times { color:var(--red); font-variant-numeric:tabular-nums; }',
    '.reason { font-size:.8125rem; color:var(--secondary); margin-top:1px; }',
    '.url { font-size:.75rem; color:var(--tertiary); white-space:nowrap; overflow:hidden;',
    '  text-overflow:ellipsis; margin-top:2px; user-select:text; }',
    '.meta { font-size:.75rem; color:var(--tertiary); margin-top:2px; font-variant-numeric:tabular-nums; }',
    '.chev { color:var(--tertiary); display:flex; align-items:center; height:44px; padding:0 2px;',
    '  transition:transform .28s cubic-bezier(.32,.72,0,1); }',
    '.chev.open { transform:rotate(90deg); }',
    '.actions { display:flex; gap:4px; padding:2px 8px 8px 58px; flex-wrap:wrap; }',
    '.act { min-height:44px; padding:0 14px; border-radius:999px; font-size:.875rem; font-weight:600;',
    '  background:var(--accent); color:#fff; display:inline-flex; align-items:center; }',
    '.act.secondary { background:var(--fill2); color:var(--label); font-weight:500; }',
    '.act.copied { background:var(--green); color:#fff; }',
    '.act:disabled { opacity:.4; }',
    '.attempts { border-top:.5px solid var(--separator); margin:0 12px 8px 58px; padding-top:4px; }',
    '.attempt { display:flex; align-items:center; gap:8px; min-height:44px; font-size:.8125rem;',
    '  color:var(--secondary); }',
    '.attempt .grow { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
    '.attempt button { color:var(--accent); font-weight:500; min-height:44px; padding:0 6px; }',
    '.details { font-size:.75rem; color:var(--tertiary); padding:0 12px 10px 58px; word-break:break-all; }',
    '.empty { text-align:center; padding:28px 24px; color:var(--secondary); font-size:.9375rem; }',
    '.empty .glyph { color:var(--green); display:flex; justify-content:center; margin-bottom:8px; }',
    '.foot { flex:none; border-top:.5px solid var(--separator); padding:6px 16px',
    '  calc(env(safe-area-inset-bottom,0px) + 8px); }',
    '.footrow { display:flex; align-items:center; gap:8px; }',
    '.footrow .spacer { flex:1; }',
    '.upd { font-size:.8125rem; color:var(--secondary); }',
    '.updRow { display:flex; align-items:center; gap:8px; min-height:44px; }',
    '.updText { font-weight:600; color:var(--label); flex:1; }',
    '.menu { position:absolute; inset:auto 16px 84px 16px; border-radius:18px; padding:6px; z-index:5;',
    '  animation:opb-panel-in .26s cubic-bezier(.32,.72,0,1); }',
    '.menu button { display:flex; width:100%; min-height:50px; align-items:center; padding:0 14px;',
    '  font-size:1rem; border-radius:12px; text-align:left; }',
    '.menu button + button { border-top:.5px solid var(--separator); }',
    '.menu button.red { color:var(--red); }',
    '.live { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }',
    '.hidden { display:none !important; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  .capsule, .capsule .ctext, .chev, .switch, .switch::after, .scrim { transition-duration:.12s; }',
    '  .capsule.enter, .panel, .entry, .menu { animation:opb-fade .12s linear; }',
    '  .capsule.pulse .count, .count.roll { animation:none; }',
    '  @keyframes opb-fade { from { opacity:0; } to { opacity:1; } }',
    '}',
  ].join('\n');

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function segControl(options, current, onPick, label) {
    var seg = el('div', 'seg');
    seg.setAttribute('role', 'radiogroup');
    if (label) seg.setAttribute('aria-label', label);
    options.forEach(function (opt) {
      var b = el('button', '', opt.label);
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', opt.value === current ? 'true' : 'false');
      b.addEventListener('click', function () { onPick(opt.value); });
      seg.appendChild(b);
    });
    return seg;
  }

  function buildUi() {
    if (ui || !document.documentElement) return;
    var host = document.createElement('div');
    host.id = 'orion-popup-blocker-host';
    var shadow;
    try { shadow = host.attachShadow({ mode: 'open' }); }
    catch (e) { return; }
    var style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);

    var root = el('div', 'root');
    var scrim = el('div', 'scrim');
    scrim.addEventListener('click', function () { closePanel(); });
    var wrap = el('div', 'wrap');

    var live = el('div', 'live');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('role', 'status');

    var capsule = el('button', 'capsule glass hidden');
    capsule.setAttribute('aria-label', 'Blocked popups');
    var capGlyph = el('span', 'glyph'); capGlyph.innerHTML = GLYPH;
    var capText = el('span', 'ctext');
    var capTitle = el('span', 'ctitle', 'Popup blocked');
    var capSub = el('span', 'csub', '');
    capText.appendChild(capTitle);
    capText.appendChild(capSub);
    var capCount = el('span', 'count', '0');
    capsule.appendChild(capGlyph);
    capsule.appendChild(capText);
    capsule.appendChild(capCount);
    capsule.addEventListener('click', function () { openPanel(); });
    capsule.addEventListener('pointerdown', function () { pauseShrink(); });

    var panel = el('div', 'panel glass hidden');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Blocked popups');
    var grabber = el('div', 'grabber');
    var head = el('div', 'phead');
    var headGlyph = el('span', 'glyph'); headGlyph.innerHTML = GLYPH;
    var titleWrap = el('div', 'grow');
    titleWrap.style.flex = '1';
    var title = el('div', 'ptitle', 'Blocked Popups');
    var subtitle = el('div', 'psub', '');
    titleWrap.appendChild(title);
    titleWrap.appendChild(subtitle);
    var closeBtn = el('button', 'iconbtn');
    closeBtn.innerHTML = XMARK;
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', function () { closePanel(); });
    head.appendChild(headGlyph);
    head.appendChild(titleWrap);
    head.appendChild(closeBtn);

    var scroll = el('div', 'scroll');
    var hookwarn = el('div', 'hookwarn hidden');
    var controlsBox = el('div', 'section');
    var status = el('div', 'status');
    status.setAttribute('role', 'status');
    var listLabel = el('div', 'seclabel', 'Blocked on this page');
    listLabel.style.padding = '8px 18px 0';
    var list = el('div', 'list');
    scroll.appendChild(hookwarn);
    scroll.appendChild(controlsBox);
    scroll.appendChild(status);
    scroll.appendChild(listLabel);
    scroll.appendChild(list);

    var foot = el('div', 'foot');
    var upd = el('div', 'upd');
    var updRow = el('div', 'updRow hidden');
    var updText = el('span', 'updText');
    var updDl = el('button', 'textbtn', 'Download');
    updDl.addEventListener('click', downloadUpdate);
    var updX = el('button', 'iconbtn');
    updX.innerHTML = XMARK;
    updX.setAttribute('aria-label', 'Dismiss update');
    updX.addEventListener('click', dismissUpdate);
    updRow.appendChild(updText);
    updRow.appendChild(updDl);
    updRow.appendChild(updX);
    var updCtrl = el('div', 'updRow');
    var updCheckBtn = el('button', 'textbtn', 'Check for Updates');
    updCheckBtn.addEventListener('click', manualUpdateCheck);
    var updStatus = el('span', 'updStatus');
    updCtrl.appendChild(updCheckBtn);
    updCtrl.appendChild(updStatus);
    upd.appendChild(updRow);
    upd.appendChild(updCtrl);
    var footRow = el('div', 'footrow');
    var clearBtn = el('button', 'textbtn red', 'Clear All');
    clearBtn.addEventListener('click', function () {
      entries = [];
      knownHosts = {};
      reportBadge();
      renderList(); renderControls();
      setStatus('Cleared');
    });
    var settingsBtn = el('button', 'textbtn', 'Settings');
    settingsBtn.addEventListener('click', openSettings);
    var spacer = el('span', 'spacer');
    footRow.appendChild(clearBtn);
    footRow.appendChild(spacer);
    footRow.appendChild(settingsBtn);
    foot.appendChild(upd);
    foot.appendChild(footRow);

    var menu = el('div', 'menu glass hidden');
    menu.setAttribute('role', 'menu');

    panel.appendChild(grabber);
    panel.appendChild(head);
    panel.appendChild(scroll);
    panel.appendChild(foot);
    panel.appendChild(menu);
    panel.style.position = 'relative';

    wrap.appendChild(capsule);
    wrap.appendChild(panel);
    root.appendChild(scrim);
    root.appendChild(wrap);
    root.appendChild(live);
    shadow.appendChild(root);
    document.documentElement.appendChild(host);

    ui = {
      host: host, shadow: shadow, root: root, scrim: scrim, wrap: wrap,
      capsule: capsule, capTitle: capTitle, capSub: capSub, capCount: capCount,
      panel: panel, head: head, title: title, subtitle: subtitle,
      hookwarn: hookwarn, controlsBox: controlsBox, status: status,
      list: list, listLabel: listLabel, live: live, menu: menu,
      upd: upd, updRow: updRow, updText: updText, updStatus: updStatus,
    };
    attachPanelGestures(head, grabber);
    restorePanelPos();
    renderControls();
    renderUpdateArea();
  }

  /* -------- panel position (remembered per orientation) -------- */
  var panelPos = { portrait: null, landscape: null };
  function orientationKey() {
    try { return window.innerWidth > window.innerHeight ? 'landscape' : 'portrait'; }
    catch (e) { return 'portrait'; }
  }
  function restorePanelPos() {
    storageGet(['opb_ui_pos']).then(function (s) {
      if (s.opb_ui_pos && typeof s.opb_ui_pos === 'object') {
        panelPos = s.opb_ui_pos;
        applyPanelPos();
      }
    }).catch(function () {});
  }
  function applyPanelPos() {
    if (!ui) return;
    var pos = panelPos[orientationKey()];
    if (pos && typeof pos.x === 'number') {
      var x = Math.max(-(window.innerWidth - 120), Math.min(0, pos.x));
      var y = Math.max(0, Math.min(window.innerHeight - 160, pos.y));
      ui.wrap.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    } else {
      ui.wrap.style.transform = '';
    }
  }
  function savePanelPos(x, y) {
    panelPos[orientationKey()] = { x: x, y: y };
    storageSet({ opb_ui_pos: panelPos });
  }

  /* -------- gestures: sheet drag, popover move/flick -------- */
  function attachPanelGestures(head, grabber) {
    var drag = null;
    function narrow() {
      try { return window.innerWidth <= 560; } catch (e) { return false; }
    }
    function onDown(e) {
      if (e.target === ui.panel.querySelector('.iconbtn')) return;
      drag = {
        x: e.clientX, y: e.clientY, t: Date.now(),
        base: panelPos[orientationKey()] || { x: 0, y: 0 },
        moved: false,
      };
      try { head.setPointerCapture(e.pointerId); } catch (err) {}
    }
    function onMove(e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      var dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
      if (!drag.moved) return;
      if (narrow()) {
        // Sheet follows the finger down, rubber-bands up.
        var ty = dy > 0 ? dy : dy * 0.25;
        ui.panel.style.transform = 'translateY(' + ty + 'px)';
        ui.panel.style.animation = 'none';
      } else {
        ui.wrap.style.transform = 'translate(' + (drag.base.x + dx) + 'px,' + (drag.base.y + dy) + 'px)';
      }
    }
    function onUp(e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      var dy = e.clientY - drag.y;
      var dt = Math.max(1, Date.now() - drag.t);
      var wasDrag = drag;
      drag = null;
      if (narrow()) {
        ui.panel.style.transform = '';
        ui.panel.style.animation = '';
        if (dy > 90 || (dy > 40 && dy / dt > 0.5)) closePanel();
        return;
      }
      if (!wasDrag.moved) { applyPanelPos(); return; }
      // Quick rightward flick dismisses; a slow drag repositions.
      if (dx > 110 && dt < 280) { applyPanelPos(); closePanel(); return; }
      savePanelPos(wasDrag.base.x + dx, wasDrag.base.y + dy);
      applyPanelPos();
    }
    [head, grabber].forEach(function (node) {
      node.addEventListener('pointerdown', onDown);
      node.addEventListener('pointermove', onMove);
      node.addEventListener('pointerup', onUp);
      node.addEventListener('pointercancel', onUp);
    });
  }

  /* -------- state machine -------- */
  function pauseShrink() {
    if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = null; }
    if (uiState === 'pill') scheduleShrink(4000);
  }
  function scheduleShrink(ms) {
    if (shrinkTimer) clearTimeout(shrinkTimer);
    shrinkTimer = setTimeout(function () {
      if (uiState === 'pill') setUiState(entries.length ? 'badge' : 'hidden');
    }, ms);
  }
  function setUiState(state) {
    try { buildUi(); } catch (e) { return; }
    if (!ui) return;
    var prev = uiState;
    uiState = state;
    if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = null; }
    ui.capsule.classList.toggle('hidden', state === 'hidden' || state === 'panel');
    ui.capsule.classList.toggle('badge', state === 'badge');
    ui.scrim.classList.toggle('on', state === 'panel');
    if (state === 'pill') {
      if (prev === 'hidden') {
        ui.capsule.classList.remove('enter');
        void ui.capsule.offsetWidth;
        ui.capsule.classList.add('enter');
      }
      scheduleShrink(SETTINGS.seenFirstBlock ? 4000 : 7000);
    }
    if (state === 'panel') {
      ui.panel.classList.remove('hidden', 'closing');
      ui.panel.style.transform = '';
      renderList();
      renderControls();
      refreshUpdateState();
      startPanelTicks();
      document.addEventListener('pointerdown', outsideTap, true);
      document.addEventListener('keydown', panelKeys, true);
      if (!SETTINGS.seenFirstBlock) {
        SETTINGS.seenFirstBlock = true;
        saveSettings();
      }
    } else if (prev === 'panel') {
      document.removeEventListener('pointerdown', outsideTap, true);
      document.removeEventListener('keydown', panelKeys, true);
      stopPanelTicks();
      hideMenu();
      if (reducedMotion) {
        ui.panel.classList.add('hidden');
      } else {
        ui.panel.classList.add('closing');
        setTimeout(function () {
          if (uiState !== 'panel') ui.panel.classList.add('hidden');
          ui.panel.classList.remove('closing');
        }, 230);
      }
    }
    updateCapsule();
    renderControls();
  }
  function openPanel() { userDismissed = false; setUiState('panel'); }
  function closePanel() {
    userDismissed = true;
    setUiState(entries.length ? 'badge' : 'hidden');
  }
  function outsideTap(e) {
    if (uiState !== 'panel' || !ui) return;
    try {
      var path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.indexOf(ui.host) !== -1) return;
    } catch (err) { return; }
    closePanel();
  }
  function panelKeys(e) {
    if (e.key === 'Escape' && uiState === 'panel') {
      e.stopPropagation();
      closePanel();
    }
  }
  function startPanelTicks() {
    stopPanelTicks();
    panelTickTimer = setInterval(function () {
      if (uiState !== 'panel') return;
      renderControls();
      renderList();
    }, 30000);
  }
  function stopPanelTicks() {
    if (panelTickTimer) { clearInterval(panelTickTimer); panelTickTimer = null; }
  }

  function updateCapsule() {
    if (!ui) return;
    var n = entries.length;
    if (scrollState.noticeMode && !n) {
      ui.capTitle.textContent = 'Scroll unlocked';
      ui.capSub.textContent = 'This site had locked scrolling';
      ui.capCount.classList.add('hidden');
      ui.capsule.setAttribute('aria-label', 'Scroll unlocked. Show details');
      return;
    }
    ui.capCount.classList.remove('hidden');
    ui.capTitle.textContent = n === 1 ? 'Popup blocked' : 'Popups blocked';
    ui.capSub.textContent = SETTINGS.seenFirstBlock ? '' : 'Tap to see what was blocked';
    if (ui.capCount.textContent !== String(n)) {
      ui.capCount.textContent = String(n);
      if (!reducedMotion) {
        ui.capCount.classList.remove('roll');
        void ui.capCount.offsetWidth;
        ui.capCount.classList.add('roll');
      }
    }
    ui.capsule.setAttribute('aria-label', n + (n === 1 ? ' popup blocked. ' : ' popups blocked. ') + 'Show details');
  }

  function announce() {
    pendingAnnounce += 1;
    var now = Date.now();
    var fire = function () {
      lastAnnounceAt = Date.now();
      var n = pendingAnnounce;
      pendingAnnounce = 0;
      if (ui) ui.live.textContent = n === 1 ? 'Popup blocked' : n + ' popups blocked';
    };
    if (now - lastAnnounceAt >= 3000) { fire(); return; }
    if (!announceTimer) {
      announceTimer = setTimeout(function () { announceTimer = null; fire(); }, 3000 - (now - lastAnnounceAt));
    }
  }

  function onNewBlock(entry) {
    if (!IS_TOP) return;
    try {
      buildUi();
      if (!ui) {
        document.addEventListener('DOMContentLoaded', function () { onNewBlock(entry); }, { once: true });
        return;
      }
      scrollState.noticeMode = false;
      var host = hostOf(entry.url);
      var now = Date.now();
      recentBlockTimes = recentBlockTimes.filter(function (t) { return now - t < 2000; });
      recentBlockTimes.push(now);
      announce();
      if (uiState === 'panel') {
        // Coalesce list re-renders during a storm.
        if (!renderTimer) {
          renderTimer = setTimeout(function () {
            renderTimer = null;
            renderList(); renderControls();
          }, 120);
        }
        return;
      }
      var expand = Core
        ? Core.shouldExpandPill({ uiState: uiState, userDismissed: userDismissed, knownHosts: knownHosts, recentCount: recentBlockTimes.length }, host)
        : uiState !== 'pill';
      knownHosts[host] = true;
      if (expand || uiState === 'hidden') {
        setUiState('pill');
      } else {
        updateCapsule();
        if (uiState === 'badge' && !reducedMotion) {
          ui.capsule.classList.remove('pulse');
          void ui.capsule.offsetWidth;
          ui.capsule.classList.add('pulse');
        }
        if (uiState === 'pill') scheduleShrink(4000);
      }
    } catch (e) { /* UI must never break blocking */ }
  }

  function setStatus(msg) {
    if (ui && ui.status) ui.status.textContent = msg || '';
  }

  /* -------- controls -------- */
  function renderControls() {
    if (!ui) return;
    try {
      var st = siteStateNow();
      ui.subtitle.textContent = entries.length
        ? entries.length + (entries.length === 1 ? ' blocked on this page' : ' blocked on this page')
        : 'Nothing blocked on this page yet';
      // Hook warning, in user terms.
      if (!hookReady) {
        ui.hookwarn.classList.remove('hidden');
        ui.hookwarn.innerHTML = '';
        var hb = el('b', '', 'Protection may be limited on this page');
        var hp = el('span', '', 'The blocker could not start inside this page, so some popups may still open. Reloading the page usually fixes it.');
        ui.hookwarn.appendChild(hb);
        ui.hookwarn.appendChild(hp);
      } else {
        ui.hookwarn.classList.add('hidden');
      }

      var box = ui.controlsBox;
      box.innerHTML = '';

      var modeLabel = el('div', 'seclabel', 'Blocking');
      box.appendChild(modeLabel);
      box.appendChild(segControl([
        { value: 'strict', label: 'Strict' },
        { value: 'smart', label: 'Smart' },
      ], SETTINGS.mode, function (v) {
        SETTINGS.mode = v;
        saveSettings(); pushConfig(); renderControls();
        setStatus(v === 'smart'
          ? 'Smart allows popups from your own tap on a link or button'
          : 'Strict blocks every popup');
      }, 'Blocking mode'));

      if (HOST) {
        var siteLabel = el('div', 'seclabel', 'This site');
        siteLabel.style.marginTop = '14px';
        box.appendChild(siteLabel);
        var group = el('div', 'groupbox');

        var allowRow = el('div', 'rowline');
        var allowGrow = el('div', 'grow');
        allowGrow.appendChild(el('div', 'rowtitle', 'Allow popups on ' + HOST));
        allowGrow.appendChild(el('div', 'rowsub',
          st.via === 'allowlist' ? 'Always allowed'
            : st.via === 'temp' ? 'Allowed for now — see below'
            : 'Popups are blocked here'));
        var sw = el('button', 'switch');
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', st.via === 'allowlist' ? 'true' : 'false');
        sw.setAttribute('aria-label', 'Always allow popups on ' + HOST);
        sw.addEventListener('click', function () {
          var i = SETTINGS.allowlist.indexOf(HOST);
          if (i === -1) SETTINGS.allowlist.push(HOST); else SETTINGS.allowlist.splice(i, 1);
          saveSettings(); pushConfig(); renderControls();
          setStatus(i === -1 ? 'Popups allowed on ' + HOST : 'Popups blocked on ' + HOST + ' again');
        });
        allowRow.appendChild(allowGrow);
        allowRow.appendChild(sw);
        group.appendChild(allowRow);

        var tempRow = el('div', 'rowline');
        var tempGrow = el('div', 'grow');
        if (st.via === 'temp') {
          var remain = Core ? Core.countdownLabel(st.tempExpires, Date.now()) : '';
          tempGrow.appendChild(el('div', 'rowtitle', 'Allowed for ' + remain + ' more'));
          var bar = el('div', 'tempbar');
          var fill = el('i');
          var total = (Core ? Core.TEMP_ALLOW_MINUTES : 10) * 60 * 1000;
          fill.style.width = Math.max(0, Math.min(100, (st.tempExpires - Date.now()) / total * 100)) + '%';
          bar.appendChild(fill);
          tempGrow.appendChild(bar);
          var endBtn = el('button', 'textbtn red', 'End Now');
          endBtn.addEventListener('click', function () {
            if (Core) Core.revokeTemp(SETTINGS, HOST);
            saveSettings(); pushConfig(); scheduleTempExpiry(); renderControls();
            setStatus('Temporary allowance ended');
          });
          tempRow.appendChild(tempGrow);
          tempRow.appendChild(endBtn);
          // Live countdown while the panel is open.
          setTimeout(function () { if (uiState === 'panel') renderControls(); }, 1000);
        } else {
          tempGrow.appendChild(el('div', 'rowtitle', 'Allow for 10 minutes'));
          tempGrow.appendChild(el('div', 'rowsub', 'For sign-in or payment popups'));
          var grantBtn = el('button', 'textbtn', 'Allow');
          grantBtn.addEventListener('click', function () {
            if (Core) Core.grantTemp(SETTINGS, HOST, Date.now());
            saveSettings(); pushConfig(); scheduleTempExpiry(); renderControls();
            setStatus('Popups allowed on ' + HOST + ' for 10 minutes');
          });
          tempRow.appendChild(tempGrow);
          tempRow.appendChild(grantBtn);
        }
        group.appendChild(tempRow);

        var overrideRow = el('div', 'rowline');
        var overrideGrow = el('div', 'grow');
        overrideGrow.appendChild(el('div', 'rowtitle', 'Mode on this site'));
        overrideGrow.appendChild(el('div', 'rowsub',
          SETTINGS.siteModes[HOST] ? 'Overrides the global mode' : 'Follows the global mode'));
        overrideRow.appendChild(overrideGrow);
        group.appendChild(overrideRow);
        var overrideSegWrap = el('div', 'rowline');
        overrideSegWrap.appendChild(segControl([
          { value: '', label: 'Global' },
          { value: 'strict', label: 'Strict' },
          { value: 'smart', label: 'Smart' },
        ], SETTINGS.siteModes[HOST] || '', function (v) {
          if (v) SETTINGS.siteModes[HOST] = v; else delete SETTINGS.siteModes[HOST];
          saveSettings(); pushConfig(); renderControls();
        }, 'Mode on this site'));
        overrideSegWrap.firstChild.style.flex = '1';
        group.appendChild(overrideSegWrap);
        box.appendChild(group);
      }

      var scrollLabel = el('div', 'seclabel', 'Scrolling');
      scrollLabel.style.marginTop = '14px';
      box.appendChild(scrollLabel);
      box.appendChild(segControl([
        { value: 'auto', label: 'Auto' },
        { value: 'always', label: 'Always' },
        { value: 'off', label: 'Off' },
      ], SETTINGS.scrollUnlock || 'auto', function (v) {
        SETTINGS.scrollUnlock = v;
        saveSettings(); pushConfig(); checkScrollLock('mode-change'); renderControls();
        setStatus(v === 'off' ? 'Scroll locks will be left alone'
          : v === 'always' ? 'Every scroll lock will be removed'
          : 'Paywall-style scroll locks will be removed');
      }, 'Scroll unlock'));
      var scrollGroup = el('div', 'groupbox');
      scrollGroup.style.marginTop = '8px';
      var scrollRow = el('div', 'rowline');
      var scrollGrow = el('div', 'grow');
      var offSite = SETTINGS.scrollOffSites && SETTINGS.scrollOffSites.indexOf(HOST) !== -1;
      scrollGrow.appendChild(el('div', 'rowtitle',
        scrollState.unlocked ? 'Scrolling unlocked on this page'
          : scrollState.locked ? 'This page is locking scrolling'
          : 'No scroll lock on this page'));
      scrollGrow.appendChild(el('div', 'rowsub',
        offSite ? 'You chose to keep the lock on this site'
          : (SETTINGS.scrollUnlock === 'off' ? 'Scroll unlock is off'
            : 'Menus you open keep their lock until you try to scroll')));
      scrollRow.appendChild(scrollGrow);
      if (HOST && scrollState.unlocked && !offSite) {
        var keepBtn = el('button', 'textbtn', 'Keep Locked Here');
        keepBtn.addEventListener('click', function () {
          if (!SETTINGS.scrollOffSites) SETTINGS.scrollOffSites = [];
          if (SETTINGS.scrollOffSites.indexOf(HOST) === -1) SETTINGS.scrollOffSites.push(HOST);
          saveSettings(); pushConfig(); removeUnlock(); checkScrollLock('keep-locked'); renderControls();
          setStatus('Scroll lock restored on ' + HOST);
        });
        scrollRow.appendChild(keepBtn);
      } else if (HOST && offSite) {
        var unlockBtn = el('button', 'textbtn', 'Unlock Here');
        unlockBtn.addEventListener('click', function () {
          SETTINGS.scrollOffSites = SETTINGS.scrollOffSites.filter(function (h) { return h !== HOST; });
          saveSettings(); pushConfig(); scrollState.attempts = 2; checkScrollLock('unlock-here'); renderControls();
        });
        scrollRow.appendChild(unlockBtn);
      } else if (scrollState.locked && !scrollState.unlocked) {
        var nowBtn = el('button', 'textbtn', 'Unlock Now');
        nowBtn.addEventListener('click', function () {
          scrollState.attempts = 2;
          checkScrollLock('manual');
          renderControls();
        });
        scrollRow.appendChild(nowBtn);
      }
      scrollGroup.appendChild(scrollRow);
      box.appendChild(scrollGroup);
      updateCapsule();
    } catch (e) { /* fail-open */ }
  }

  /* -------- entry list (grouped) -------- */
  function fmtClock(t) {
    try { return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
    catch (e) { return ''; }
  }
  function hideMenu() {
    if (ui) ui.menu.classList.add('hidden');
  }
  function showMenu(entry) {
    if (!ui) return;
    var menu = ui.menu;
    menu.innerHTML = '';
    var items = [
      { label: 'Open in New Tab', fn: function () { openInNewTab(entry); } },
      { label: 'Open in This Tab', fn: function () { openInCurrentTab(entry); } },
      { label: 'Copy Link', fn: function () { copyUrl(entry, null); } },
      { label: 'Allow This Site for 10 Minutes', fn: function () {
          if (Core && HOST) Core.grantTemp(SETTINGS, HOST, Date.now());
          saveSettings(); pushConfig(); scheduleTempExpiry(); renderControls();
          setStatus('Popups allowed on ' + HOST + ' for 10 minutes');
        } },
      { label: 'Dismiss', red: true, fn: function () { dismissEntries([entry.id]); } },
    ];
    items.forEach(function (item) {
      var b = el('button', item.red ? 'red' : '', item.label);
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', function () { hideMenu(); item.fn(); });
      menu.appendChild(b);
    });
    var cancel = el('button', '', 'Cancel');
    cancel.addEventListener('click', hideMenu);
    menu.appendChild(cancel);
    menu.classList.remove('hidden');
  }
  function dismissEntries(ids, boxEl) {
    var finish = function () {
      entries = entries.filter(function (x) { return ids.indexOf(x.id) === -1; });
      reportBadge();
      renderList(); renderControls();
      if (!entries.length) setStatus('Nothing blocked on this page');
    };
    if (boxEl && !reducedMotion) {
      boxEl.classList.add('leaving');
      setTimeout(finish, 190);
    } else finish();
  }

  function renderList() {
    if (!ui) return;
    try {
      ui.list.innerHTML = '';
      ui.listLabel.classList.toggle('hidden', !entries.length);
      if (!entries.length) {
        var empty = el('div', 'empty');
        var g = el('span', 'glyph'); g.innerHTML = GLYPH;
        empty.appendChild(g);
        empty.appendChild(el('div', '', siteAllowed()
          ? 'Popups are allowed on this site, so nothing is being blocked here.'
          : 'No popups have been blocked on this page.'));
        ui.list.appendChild(empty);
        return;
      }
      var groups = Core ? Core.groupEntries(entries) : [];
      var shown = groups.slice(0, 20);
      shown.forEach(function (group, gi) {
        var entry = group.newest;
        var box = el('div', 'entry');
        if (!reducedMotion && gi < 5) box.style.animationDelay = (gi * 30) + 'ms';

        var main = el('div', 'entrymain');
        var tile = el('div', 'tile', Core ? Core.monogram(group.host) : '?');
        var grow = el('div', 'grow');
        var dom = el('div', 'dom');
        dom.textContent = entry.pendingBlank ? 'Waiting for destination…' : group.host;
        if (group.count > 1) {
          var times = el('span', 'times', '  ×' + group.count);
          dom.appendChild(times);
        }
        grow.appendChild(dom);
        grow.appendChild(el('div', 'reason', Core ? Core.humanReason(entry) : 'A popup was blocked.'));
        var urlEl = el('div', 'url', entry.url);
        urlEl.title = entry.url;
        grow.appendChild(urlEl);
        var meta = el('div', 'meta',
          (Core ? Core.relativeTime(entry.time, Date.now()) : fmtClock(entry.time)) +
          ' · ' + fmtClock(entry.time) +
          (entry.frameHost ? ' · in an embedded frame' : ''));
        grow.appendChild(meta);
        main.appendChild(tile);
        main.appendChild(grow);

        if (group.count > 1) {
          var chev = el('button', 'chev' + (expandedHosts[group.host] ? ' open' : ''));
          chev.innerHTML = CHEVRON;
          chev.setAttribute('aria-label', (expandedHosts[group.host] ? 'Hide' : 'Show') + ' all ' + group.count + ' attempts from ' + group.host);
          chev.setAttribute('aria-expanded', expandedHosts[group.host] ? 'true' : 'false');
          chev.addEventListener('click', function (e) {
            e.stopPropagation();
            expandedHosts[group.host] = !expandedHosts[group.host];
            renderList();
          });
          main.appendChild(chev);
        }
        box.appendChild(main);

        var actions = el('div', 'actions');
        var openBtn = el('button', 'act', 'Open in New Tab');
        openBtn.disabled = entry.pendingBlank || !isOpenable(entry.url);
        openBtn.addEventListener('click', function () { openInNewTab(entry); });
        var copyBtn = el('button', 'act secondary', 'Copy Link');
        copyBtn.addEventListener('click', function () { copyUrl(entry, copyBtn); });
        var disBtn = el('button', 'act secondary', 'Dismiss');
        disBtn.addEventListener('click', function () {
          dismissEntries(group.entries.map(function (x) { return x.id; }), box);
        });
        actions.appendChild(openBtn);
        actions.appendChild(copyBtn);
        actions.appendChild(disBtn);
        box.appendChild(actions);

        if (group.count > 1 && expandedHosts[group.host]) {
          var attempts = el('div', 'attempts');
          group.entries.forEach(function (att) {
            var row = el('div', 'attempt');
            row.appendChild(el('span', 'grow', att.url));
            row.appendChild(el('span', '', Core ? Core.relativeTime(att.time, Date.now()) : fmtClock(att.time)));
            var ob = el('button', '', 'Open');
            ob.disabled = att.pendingBlank || !isOpenable(att.url);
            ob.addEventListener('click', function () { openInNewTab(att); });
            row.appendChild(ob);
            attempts.appendChild(row);
          });
          box.appendChild(attempts);
        }

        var details = el('div', 'details hidden', Core ? Core.technicalReason(entry) : '');
        var detailBtn = el('button', 'textbtn', 'Details');
        detailBtn.style.marginLeft = '58px';
        detailBtn.setAttribute('aria-expanded', 'false');
        detailBtn.addEventListener('click', function () {
          var open = details.classList.toggle('hidden') === false;
          detailBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
          detailBtn.textContent = open ? 'Hide Details' : 'Details';
        });
        box.appendChild(detailBtn);
        box.appendChild(details);

        attachEntryGestures(box, main, group, entry);
        ui.list.appendChild(box);
      });
      if (groups.length > shown.length) {
        var more = el('div', 'empty', 'and ' + (groups.length - shown.length) + ' more sites');
        ui.list.appendChild(more);
      }
    } catch (e) { /* fail-open */ }
  }

  function attachEntryGestures(box, main, group, entry) {
    var start = null;
    var longTimer = null;
    main.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('button')) return;
      start = { x: e.clientX, y: e.clientY, t: Date.now(), engaged: false };
      longTimer = setTimeout(function () {
        if (start && !start.engaged) showMenu(entry);
      }, 550);
    });
    main.addEventListener('pointermove', function (e) {
      if (!start) return;
      var dx = e.clientX - start.x;
      var dy = e.clientY - start.y;
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        if (longTimer) { clearTimeout(longTimer); longTimer = null; }
      }
      if (!start.engaged && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        start.engaged = true;
      }
      if (start.engaged) {
        box.style.transform = 'translateX(' + dx + 'px)';
        box.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 260));
      }
    });
    function end(e) {
      if (longTimer) { clearTimeout(longTimer); longTimer = null; }
      if (!start) return;
      var dx = e.clientX - start.x;
      var engaged = start.engaged;
      start = null;
      box.style.transform = '';
      box.style.opacity = '';
      if (!engaged) return;
      if (dx < -80) dismissEntries(group.entries.map(function (x) { return x.id; }), box);
      else if (dx > 80 && isOpenable(entry.url) && !entry.pendingBlank) openInNewTab(entry);
    }
    main.addEventListener('pointerup', end);
    main.addEventListener('pointercancel', end);
  }

  // Throttled auto update check, top frame only (unchanged).
  if (IS_TOP) {
    var uc0 = updateChecker();
    if (uc0 && uc0.checkNow) {
      try {
        var p0 = uc0.checkNow(false);
        if (p0 && typeof p0.then === 'function') {
          p0.then(function () { refreshUpdateState(); }, function () {});
        }
      } catch (e) {}
    }
  }

  startScrollWatch();
  loadSettings();
})();
