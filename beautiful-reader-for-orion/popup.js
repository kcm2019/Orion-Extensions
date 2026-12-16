/* Beautiful Reader — toolbar popup: global settings + the
   always-use-Reader site list. Shares storage with the content
   script (same keys), so changes apply everywhere. No background
   page: the popup talks to storage directly and pings the active
   tab so an open reader refreshes live. */
(function () {
  'use strict';
  var C = window.BRCore;
  var K = { settings: 'br.settings.v1', autoSites: 'br.autoSites.v1', library: 'br.library.v1', history: 'br.history.v1', ui: 'br.popupUi.v1', blocklist: 'br.blocklist.v1' };
  var P = {
    settings: JSON.parse(JSON.stringify(C.DEFAULT_SETTINGS)),
    autoSites: [],
    blocklist: [],
    library: [],
    history: [],
    ui: {},
    tabId: null,
    tabHost: '',
    tabUrl: ''
  };

  function storageGet(key, fallback) {
    return new Promise(function (resolve) {
      var done = false;
      function finish(v) { if (!done) { done = true; resolve(v); } }
      // A wedged extension context can leave the storage
      // promise pending forever — and a menu that never
      // populates reads as a menu that never opened. Cap the
      // wait and fall back to the local copy (v1.18.8).
      var timer = setTimeout(function () { lsGet(); }, 1500);
      function ok(v) { clearTimeout(timer); finish(v); }
      try {
        if (window.browser && browser.storage && browser.storage.local) {
          browser.storage.local.get(key).then(function (o) { ok(o && o[key] !== undefined ? o[key] : fallback); }, function () { clearTimeout(timer); lsGet(); });
          return;
        }
        if (window.chrome && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get(key, function (o) { ok(o && o[key] !== undefined ? o[key] : fallback); });
          return;
        }
      } catch (e) {}
      clearTimeout(timer);
      lsGet();
      function lsGet() {
        try { var v = localStorage.getItem('br:' + key); finish(v ? JSON.parse(v) : fallback); }
        catch (e) { finish(fallback); }
      }
    });
  }
  function storageSet(key, value) {
    try {
      if (window.browser && browser.storage && browser.storage.local) { browser.storage.local.set(obj(key, value)); return; }
      if (window.chrome && chrome.storage && chrome.storage.local) { chrome.storage.local.set(obj(key, value)); return; }
    } catch (e) {}
    try { localStorage.setItem('br:' + key, JSON.stringify(value)); } catch (e) {}
    function obj(k, v) { var o = {}; o[k] = v; return o; }
  }
  function notifyTab() {
    if (P.tabId == null) return;
    try {
      if (window.browser && browser.tabs && browser.tabs.sendMessage) {
        var p = browser.tabs.sendMessage(P.tabId, { type: 'br:settingsChanged' });
        if (p && p.catch) p.catch(function () {});
      } else if (window.chrome && chrome.tabs && chrome.tabs.sendMessage) {
        chrome.tabs.sendMessage(P.tabId, { type: 'br:settingsChanged' }, function () { void chrome.runtime.lastError; });
      }
    } catch (e) {}
  }
  function saveSettings() { storageSet(K.settings, P.settings); notifyTab(); }
  function saveSites() { storageSet(K.autoSites, P.autoSites); notifyTab(); }
  function saveBlocklist() { storageSet(K.blocklist, P.blocklist); notifyTab(); }

  // Global blocklist (v1.20.1): an entry blocks its host
  // and its subdomains, and overrides Reader Mode. Same
  // rule the content script enforces.
  function isBlocked(host) {
    if (!host) return false;
    for (var i = 0; i < P.blocklist.length; i++) {
      var e = P.blocklist[i];
      if (host === e || host.slice(-(e.length + 1)) === '.' + e) return true;
    }
    return false;
  }
  function removeBlocked(h) {
    P.blocklist = P.blocklist.filter(function (x) { return x !== h; });
    saveBlocklist(); renderBlocked();
  }
  function unblockCurrent() {
    if (!P.tabHost) return;
    P.blocklist = P.blocklist.filter(function (e) {
      return !(P.tabHost === e || P.tabHost.slice(-(e.length + 1)) === '.' + e);
    });
    saveBlocklist(); renderBlocked(); renderSites();
  }
  function renderBlocked() {
    var blocked = isBlocked(P.tabHost);
    el('blocked-row').hidden = !blocked;
    el('blocked-note').hidden = !blocked;
    // Social media exclusion (v1.21.0): note only —
    // unlike the blocklist it disables nothing, since
    // Reader Mode above stays available by hand.
    el('social-note').hidden = !(P.settings && P.settings.socialBlock !== false && C.isSocialHost(P.tabHost));
    // The block list overrides the force-enable toggle
    // and the per-site auto-open switch (Kurt's spec).
    el('reader-toggle').disabled = blocked;
    if (blocked) el('reader-toggle').checked = false;
    el('cur-toggle').disabled = blocked || !P.tabHost;
    var sec = el('sec-blocked');
    sec.hidden = !P.blocklist.length;
    var list = el('blocked-list');
    list.innerHTML = '';
    P.blocklist.forEach(function (h) {
      var row = document.createElement('div');
      row.className = 'row';
      var grow = document.createElement('div');
      grow.className = 'grow';
      var hd = document.createElement('div');
      hd.className = 'host'; hd.textContent = h;
      grow.appendChild(hd);
      var rm = document.createElement('button');
      rm.className = 'plain'; rm.textContent = '✕'; rm.title = 'Unblock ' + h;
      rm.addEventListener('click', function () { removeBlocked(h); });
      row.appendChild(grow); row.appendChild(rm);
      list.appendChild(row);
    });
  }

  function normalizeHost(raw) {
    var h = String(raw || '').trim().toLowerCase();
    if (!h) return '';
    h = h.replace(/^[a-z]+:\/\//, '').split('/')[0].split('?')[0].split('#')[0].split(':')[0];
    h = h.replace(/^www\./, '');
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) return '';
    return h;
  }

  function addSite(raw) {
    var h = normalizeHost(raw);
    if (!h) return false;
    if (P.autoSites.indexOf(h) < 0) { P.autoSites.push(h); P.autoSites.sort(); saveSites(); }
    renderSites();
    return true;
  }
  function removeSite(h) {
    P.autoSites = P.autoSites.filter(function (x) { return x !== h; });
    saveSites(); renderSites();
  }
  function setSetting(key, value) {
    P.settings[key] = value;
    saveSettings(); renderDefaults();
  }

  function el(id) { return document.getElementById(id); }
  function fillSelect(sel, pairs, value) {
    sel.innerHTML = '';
    pairs.forEach(function (pr) {
      var o = document.createElement('option');
      o.value = pr[0]; o.textContent = pr[1];
      if (pr[0] === value) o.selected = true;
      sel.appendChild(o);
    });
  }

  function renderSites() {
    el('cur-host').textContent = P.tabHost || 'No web page in this tab';
    el('cur-toggle').checked = !!P.tabHost && P.autoSites.indexOf(P.tabHost) >= 0;
    el('cur-toggle').disabled = !P.tabHost;
    var list = el('site-list');
    list.innerHTML = '';
    if (!P.autoSites.length) {
      var d = document.createElement('div');
      d.className = 'empty';
      d.textContent = 'No sites yet. Add one below, or flip the switch for the site you are on.';
      list.appendChild(d);
      return;
    }
    P.autoSites.forEach(function (h) {
      var row = document.createElement('div');
      row.className = 'row';
      var grow = document.createElement('div');
      grow.className = 'grow';
      var hd = document.createElement('div');
      hd.className = 'host'; hd.textContent = h;
      grow.appendChild(hd);
      var rm = document.createElement('button');
      rm.className = 'plain'; rm.textContent = '✕'; rm.title = 'Remove ' + h;
      rm.addEventListener('click', function () { removeSite(h); });
      row.appendChild(grow); row.appendChild(rm);
      list.appendChild(row);
    });
    renderBlocked();
  }

  // The Always Use Reader section folds up; the choice is a
  // popup-only preference, kept in its own storage key.
  function renderListSection() {
    var collapsed = !!(P.ui && P.ui.listCollapsed);
    el('sec-list-body').hidden = collapsed;
    el('sec-list').classList.toggle('collapsed', collapsed);
  }

  function renderDefaults() {
    var s = P.settings;
    el('all-toggle').checked = !!s.autoAll;
    el('social-toggle').checked = s.socialBlock !== false;
    if (el('shopping-toggle')) el('shopping-toggle').checked = s.shoppingBlock !== false;
    el('set-follow').checked = !!s.followSystem;
    el('set-wallbreaker').checked = s.wallBreaker !== false;
    var themePairs = Object.keys(C.THEMES).map(function (k) { return [k, C.THEMES[k].label]; });
    fillSelect(el('set-light'), themePairs, s.lightTheme);
    fillSelect(el('set-dark'), themePairs, s.darkTheme);
    fillSelect(el('set-locked'), themePairs, s.lockedTheme);
    var fontPairs = Object.keys(C.FONTS).map(function (k) { return [k, C.FONTS[k].label]; });
    fillSelect(el('set-font'), fontPairs, s.font);
    el('size-val').textContent = s.fontSize + ' pt';
    fillSelect(el('set-lh'), [['1.45', 'Tight'], ['1.65', 'Cozy'], ['1.85', 'Airy']], String(s.lineHeight));
    fillSelect(el('set-width'), [['narrow', 'Narrow'], ['standard', 'Standard'], ['wide', 'Wide']], s.width);
    fillSelect(el('set-bar'), [['bottom', 'Bottom of screen'], ['top', 'Top of screen']], s.barPos);
    el('set-dropcap').checked = !!s.dropCap;
  }

  function wire() {
    el('reader-toggle').addEventListener('change', function (ev) {
      if (isBlocked(P.tabHost)) { ev.target.checked = false; return; }
      sendToTab({ type: 'br:toggleReader', on: !!ev.target.checked });
      closePopup();
    });
    el('unblock-btn').addEventListener('click', function () { unblockCurrent(); });
    el('cur-toggle').addEventListener('change', function (ev) {
      if (!P.tabHost) return;
      if (ev.target.checked) addSite(P.tabHost); else removeSite(P.tabHost);
    });
    el('all-toggle').addEventListener('change', function (ev) { setSetting('autoAll', ev.target.checked); });
    el('social-toggle').addEventListener('change', function (ev) { setSetting('socialBlock', ev.target.checked); renderBlocked(); });
    if (el('shopping-toggle')) el('shopping-toggle').addEventListener('change', function (ev) { setSetting('shoppingBlock', ev.target.checked); });
    el('list-head').addEventListener('click', function () {
      P.ui.listCollapsed = !(P.ui && P.ui.listCollapsed);
      storageSet(K.ui, P.ui);
      renderListSection();
    });
    el('add-btn').addEventListener('click', function () {
      if (addSite(el('add-input').value)) el('add-input').value = '';
      else el('add-input').focus();
    });
    el('add-input').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') el('add-btn').click();
    });
    el('set-follow').addEventListener('change', function (ev) { setSetting('followSystem', ev.target.checked); });
    el('set-wallbreaker').addEventListener('change', function (ev) { setSetting('wallBreaker', ev.target.checked); });
    el('set-light').addEventListener('change', function (ev) { setSetting('lightTheme', ev.target.value); });
    el('set-dark').addEventListener('change', function (ev) { setSetting('darkTheme', ev.target.value); });
    el('set-locked').addEventListener('change', function (ev) { setSetting('lockedTheme', ev.target.value); });
    el('set-font').addEventListener('change', function (ev) { setSetting('font', ev.target.value); });
    el('size-down').addEventListener('click', function () { setSetting('fontSize', Math.max(16, P.settings.fontSize - 1)); });
    el('size-up').addEventListener('click', function () { setSetting('fontSize', Math.min(24, P.settings.fontSize + 1)); });
    el('set-lh').addEventListener('change', function (ev) { setSetting('lineHeight', parseFloat(ev.target.value)); });
    el('set-width').addEventListener('change', function (ev) { setSetting('width', ev.target.value); });
    el('set-bar').addEventListener('change', function (ev) { setSetting('barPos', ev.target.value); });
    el('set-dropcap').addEventListener('change', function (ev) { setSetting('dropCap', ev.target.checked); });
    if (el('saved-filter')) el('saved-filter').addEventListener('input', renderSaved);
    if (el('history-filter')) el('history-filter').addEventListener('input', renderHistory);
    if (window.BRUpdate) {
      var updStatus = el('upd-status'), updCheck = el('upd-check-btn'), updGet = el('upd-get-btn');
      var latestLink = '';
      var showUpdRes = function (res, isManual) {
        if (!updStatus) return;
        if (res && res.state === 'update' && res.version) {
          latestLink = res.update_link || '';
          updStatus.textContent = 'Update available: v' + res.version;
          if (updGet) updGet.hidden = !latestLink;
        } else if (res && res.state === 'error') {
          if (isManual) updStatus.textContent = 'Update check failed (' + (res.error || 'offline') + ').';
        } else {
          if (isManual) updStatus.textContent = 'Up to date (v' + window.BRUpdate.currentVersion() + ').';
          if (updGet) updGet.hidden = true;
        }
      };
      if (updStatus) updStatus.textContent = 'Version ' + window.BRUpdate.currentVersion();
      window.BRUpdate.checkNow(false).then(function (r) { showUpdRes(r, false); });
      if (updCheck) updCheck.addEventListener('click', function () {
        if (updStatus) updStatus.textContent = 'Checking…';
        window.BRUpdate.checkNow(true).then(function (r) { showUpdRes(r, true); });
      });
      if (updGet) updGet.addEventListener('click', function () {
        if (latestLink) window.BRUpdate.openUpdate(latestLink);
      });
    }
    if (el('backup-export')) el('backup-export').addEventListener('click', exportBackup);
    if (el('backup-import-btn') && el('backup-file')) {
      el('backup-import-btn').addEventListener('click', function () { el('backup-file').click(); });
      el('backup-file').addEventListener('change', function (ev) {
        var f = ev.target.files && ev.target.files[0];
        if (f) importBackupFile(f);
        ev.target.value = '';
      });
    }
  }

  var BACKUP_KEYS = ['br.settings.v1', 'br.perSite.v1', 'br.autoSites.v1', 'br.blocklist.v1', 'br.library.v1', 'br.highlights.v1', 'br.progress.v1', 'br.history.v1'];
  function exportBackup() {
    Promise.all(BACKUP_KEYS.map(function (k) { return storageGet(k, null); })).then(function (vals) {
      var data = {};
      BACKUP_KEYS.forEach(function (k, i) { if (vals[i] !== null && vals[i] !== undefined) data[k] = vals[i]; });
      var payload = JSON.stringify({ app: 'BeautifulReader', version: '1.21.6', exportedAt: new Date().toISOString(), data: data }, null, 2);
      var blob = new Blob([payload], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'beautiful-reader-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
      if (el('backup-status')) el('backup-status').textContent = 'Backup exported (' + Object.keys(data).length + ' sections).';
    });
  }
  function importBackupFile(file) {
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var parsed = JSON.parse(String(fr.result || ''));
        var data = (parsed && parsed.data && typeof parsed.data === 'object') ? parsed.data : parsed;
        if (!data || typeof data !== 'object') throw new Error('invalid');
        var count = 0;
        BACKUP_KEYS.forEach(function (k) {
          if (data[k] !== undefined) { storageSet(k, data[k]); count++; }
        });
        if (!count) throw new Error('empty');
        if (data[K.settings]) P.settings = Object.assign({}, C.DEFAULT_SETTINGS, data[K.settings]);
        if (Array.isArray(data[K.autoSites])) P.autoSites = data[K.autoSites];
        if (Array.isArray(data[K.blocklist])) P.blocklist = data[K.blocklist];
        if (Array.isArray(data[K.library])) P.library = data[K.library];
        if (Array.isArray(data[K.history])) P.history = data[K.history];
        renderListSection(); renderSites(); renderBlocked(); renderDefaults(); renderSaved(); renderHistory();
        notifyTab();
        if (el('backup-status')) el('backup-status').textContent = 'Backup restored (' + count + ' sections).';
      } catch (e) {
        if (el('backup-status')) el('backup-status').textContent = 'Restore failed — invalid backup JSON file.';
      }
    };
    fr.readAsText(file);
  }

  function postToParent(msg) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ __br_popup_cmd: msg }, '*');
        return true;
      }
    } catch (e) {}
    return false;
  }
  function sendToTabWithReply(msg) {
    return new Promise(function (resolve) {
      if (P.tabId == null) {
        if (window.parent && window.parent !== window) {
          var done = false;
          var onMsg = function (ev) {
            if (!ev || !ev.data || ev.data.__br_popup_reply !== msg.type) return;
            done = true;
            window.removeEventListener('message', onMsg);
            resolve(ev.data.payload || null);
          };
          window.addEventListener('message', onMsg);
          postToParent(msg);
          setTimeout(function () { if (!done) { window.removeEventListener('message', onMsg); resolve(null); } }, 600);
          return;
        }
        resolve(null);
        return;
      }
      try {
        if (window.browser && browser.tabs && browser.tabs.sendMessage) {
          var p = browser.tabs.sendMessage(P.tabId, msg);
          if (p && p.then) { p.then(function (r) { resolve(r || null); }, function () { resolve(null); }); return; }
        }
        if (window.chrome && chrome.tabs && chrome.tabs.sendMessage) {
          chrome.tabs.sendMessage(P.tabId, msg, function (r) { void chrome.runtime.lastError; resolve(r || null); });
          return;
        }
      } catch (e) {}
      resolve(null);
    });
  }
  // Reflect the page's actual reader state in the toggle: on
  // when the reader is open in this tab. If the page can't
  // answer (no content script there), the toggle stays usable
  // — turning it on still tries to open the reader.
  function queryReaderState() {
    var tgl = el('reader-toggle');
    var inFrame = (window.parent && window.parent !== window);
    if (P.tabId == null && !inFrame) { tgl.disabled = true; return; }
    sendToTabWithReply({ type: 'br:getReaderState' }).then(function (st) {
      if (st && typeof st.open === 'boolean') tgl.checked = st.open;
    });
  }
  function sendToTab(msg) {
    if (P.tabId == null) { postToParent(msg); return; }
    try {
      if (window.browser && browser.tabs && browser.tabs.sendMessage) {
        var p = browser.tabs.sendMessage(P.tabId, msg);
        if (p && p.catch) p.catch(function () {});
      } else if (window.chrome && chrome.tabs && chrome.tabs.sendMessage) {
        chrome.tabs.sendMessage(P.tabId, msg, function () { void chrome.runtime.lastError; });
      }
    } catch (e) {}
  }
  function navigateTab(url) {
    if (P.tabId == null) return;
    try {
      if (window.browser && browser.tabs && browser.tabs.update) {
        var p = browser.tabs.update(P.tabId, { url: url });
        if (p && p.catch) p.catch(function () {});
      } else if (window.chrome && chrome.tabs && chrome.tabs.update) {
        chrome.tabs.update(P.tabId, { url: url });
      }
    } catch (e) {}
  }
  function closePopup() { try { window.close(); } catch (e) {} }

  function relTime(ts) {
    var d = Date.now() - (ts || 0);
    if (d < 90 * 1000) return 'just now';
    if (d < 3600 * 1000) return Math.max(1, Math.round(d / 60000)) + 'm ago';
    if (d < 86400 * 1000) return Math.round(d / 3600000) + 'h ago';
    if (d < 7 * 86400 * 1000) return Math.round(d / 86400000) + 'd ago';
    try { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch (e) { return ''; }
  }
  function fmtDate(ts) {
    try { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch (e) { return ''; }
  }

  function artRow(title, meta, onOpen, onRemove) {
    var row = document.createElement('div');
    row.className = 'art';
    var grow = document.createElement('div');
    grow.className = 'grow';
    var t = document.createElement('div');
    t.className = 't'; t.textContent = title || 'Untitled';
    grow.appendChild(t);
    if (meta) { var m = document.createElement('div'); m.className = 'm'; m.textContent = meta; grow.appendChild(m); }
    row.appendChild(grow);
    row.addEventListener('click', function () { onOpen(); });
    if (onRemove) {
      var rm = document.createElement('button');
      rm.className = 'plain'; rm.textContent = '✕';
      rm.addEventListener('click', function (ev) { ev.stopPropagation(); onRemove(); });
      row.appendChild(rm);
    }
    return { row: row, grow: grow };
  }

  function renderSaved() {
    var list = el('saved-list');
    list.innerHTML = '';
    var q = (el('saved-filter') && el('saved-filter').value || '').trim().toLowerCase();
    var items = !q ? P.library : P.library.filter(function (item) {
      return ((item.title || '') + ' ' + (item.site || '') + ' ' + (item.url || '')).toLowerCase().indexOf(q) >= 0;
    });
    if (!items.length) {
      var d = document.createElement('div');
      d.className = 'empty';
      d.textContent = P.library.length ? 'No saved articles match your filter.' : 'Nothing saved yet. Open an article in the reader and tap Save.';
      list.appendChild(d);
      return;
    }
    items.forEach(function (item) {
      var meta = (item.site || '') + (item.savedAt ? ' · Saved ' + fmtDate(item.savedAt) : '');
      var r = artRow(item.title, meta, function () {
        sendToTab({ type: 'br:openSaved', url: item.url });
        closePopup();
      }, function () { removeSaved(item.url); });
      list.appendChild(r.row);
    });
  }
  function removeSaved(url) {
    P.library = P.library.filter(function (it) { return it.url !== url; });
    storageSet(K.library, P.library);
    notifyTab();
    renderSaved();
  }

  function renderHistory() {
    var list = el('history-list');
    list.innerHTML = '';
    var q = (el('history-filter') && el('history-filter').value || '').trim().toLowerCase();
    var items = !q ? P.history : P.history.filter(function (h) {
      return ((h.title || '') + ' ' + (h.site || '') + ' ' + (h.url || '')).toLowerCase().indexOf(q) >= 0;
    });
    if (!items.length) {
      var d = document.createElement('div');
      d.className = 'empty';
      d.textContent = P.history.length ? 'No history entries match your filter.' : 'Nothing here yet. Articles you open in the reader will show up.';
      list.appendChild(d);
      return;
    }
    items.forEach(function (h) {
      var meta = (h.site || '') + ' · ' + relTime(h.ts);
      var r = artRow(h.title, meta, function () {
        if (h.url === P.tabUrl) { sendToTab({ type: 'br:openReader' }); }
        else navigateTab(h.url);
        closePopup();
      }, null);
      if (h.done) {
        var dn = document.createElement('div');
        dn.className = 'm done'; dn.textContent = 'Finished ✓';
        r.grow.appendChild(dn);
      } else if (h.progress > 0) {
        var bar = document.createElement('div');
        bar.className = 'bar';
        var fill = document.createElement('i');
        fill.style.width = Math.round(h.progress * 100) + '%';
        bar.appendChild(fill);
        r.grow.appendChild(bar);
        var pc = document.createElement('div');
        pc.className = 'm'; pc.textContent = Math.round(h.progress * 100) + '% read';
        r.grow.appendChild(pc);
      }
      list.appendChild(r.row);
    });
  }

  var CLEAR_WINDOWS = { hour: 3600 * 1000, day: 86400 * 1000, week: 7 * 86400 * 1000 };
  function clearHistory(range) {
    if (range === 'all') P.history = [];
    else {
      var cutoff = Date.now() - (CLEAR_WINDOWS[range] || 0);
      P.history = P.history.filter(function (h) { return (h.ts || 0) < cutoff; });
    }
    storageSet(K.history, P.history);
    notifyTab();
    renderHistory();
  }

  function wireTabs() {
    var btns = document.querySelectorAll('#tabs button');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (x) { x.classList.toggle('on', x === b); });
        ['settings', 'saved', 'history'].forEach(function (name) {
          el('tab-' + name).hidden = name !== b.getAttribute('data-tab');
        });
      });
    });
    var clearBtn = el('clear-btn');
    var armed = null;
    clearBtn.addEventListener('click', function () {
      if (!armed) {
        armed = setTimeout(function () {
          armed = null;
          clearBtn.textContent = 'Clear history';
          clearBtn.classList.remove('armed');
        }, 2600);
        clearBtn.textContent = 'Tap again to confirm';
        clearBtn.classList.add('armed');
        return;
      }
      clearTimeout(armed); armed = null;
      clearBtn.textContent = 'Clear history';
      clearBtn.classList.remove('armed');
      clearHistory(el('clear-range').value);
    });
  }

  function activeTab() {
    return new Promise(function (resolve) {
      var done = false;
      function finish(v) { if (!done) { done = true; resolve(v); } }
      var timer = setTimeout(function () { finish(null); }, 1200);
      function ok(v) { clearTimeout(timer); finish(v); }
      try {
        if (window.browser && browser.tabs && browser.tabs.query) {
          browser.tabs.query({ active: true, currentWindow: true }).then(function (tabs) { ok(tabs && tabs[0]); }, function () { ok(null); });
          return;
        }
        if (window.chrome && chrome.tabs && chrome.tabs.query) {
          chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) { ok(tabs && tabs[0]); });
          return;
        }
      } catch (e) {}
      ok(null);
    });
  }

  function init() {
    Promise.all([storageGet(K.settings, null), storageGet(K.autoSites, []), activeTab(), storageGet(K.library, []), storageGet(K.history, []), storageGet(K.ui, {}), storageGet(K.blocklist, null)]).then(function (vals) {
      if (vals[0]) {
        Object.keys(C.DEFAULT_SETTINGS).forEach(function (k) {
          if (vals[0][k] !== undefined) P.settings[k] = vals[0][k];
        });
      }
      P.autoSites = Array.isArray(vals[1]) ? vals[1] : [];
      var tab = vals[2];
      if (tab) {
        P.tabId = tab.id;
        P.tabUrl = tab.url || '';
        P.tabHost = tab.url ? C.hostOf(tab.url) : '';
      }
      P.library = Array.isArray(vals[3]) ? vals[3] : [];
      P.history = Array.isArray(vals[4]) ? vals[4] : [];
      P.ui = vals[5] && typeof vals[5] === 'object' ? vals[5] : {};
      // Seeded once, same rule as the content script: an
      // absent key means the starter list; an empty list
      // the user made stays empty.
      if (Array.isArray(vals[6])) P.blocklist = vals[6];
      else { P.blocklist = ['youtube.com', 'wsj.com']; storageSet(K.blocklist, P.blocklist); }
      wire();
      wireTabs();
      queryReaderState();
      // When the menu is hosted in the reader's in-page
      // panel (popup.html embedded in an iframe), tell the
      // parent the real menu is alive so it doesn't swap in
      // the fallback controls (v1.18.8).
      try {
        if (window.parent && window.parent !== window) window.parent.postMessage('br:popup-ready', '*');
      } catch (e) {}
      renderListSection();
      renderSites();
      renderBlocked();
      renderDefaults();
      renderSaved();
      renderHistory();
    });
  }

  window.__BRPOPUP = { state: P, addSite: addSite, removeSite: removeSite, setSetting: setSetting, normalizeHost: normalizeHost, removeSaved: removeSaved, clearHistory: clearHistory, renderSaved: renderSaved, renderHistory: renderHistory, renderListSection: renderListSection, isBlocked: isBlocked, unblockCurrent: unblockCurrent, renderBlocked: renderBlocked, removeBlocked: removeBlocked };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
