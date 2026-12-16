'use strict';
/* Popup Blocker for Orion — Settings page (v1.4.0).
 * Allowlist management, per-site mode overrides, temporary
 * grants, local history + stats, update check. Shares the
 * opb_settings schema through OpbCore; open pages update live
 * via storage.onChanged.
 */
(function () {
  var api = null;
  try { if (typeof browser !== 'undefined') api = browser; } catch (e) {}
  if (!api) { try { if (typeof chrome !== 'undefined') api = chrome; } catch (e) {} }
  var Core = (typeof OpbCore !== 'undefined' && OpbCore) ? OpbCore : null;

  var SETTINGS = Core ? Core.defaultSettings() : { mode: 'strict', allowlist: [], siteModes: {}, tempAllow: {} };
  var HISTORY = [];

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function storageGet(keys) {
    return new Promise(function (resolve) {
      try {
        var p = api.storage.local.get(keys);
        if (p && typeof p.then === 'function') p.then(function (s) { resolve(s || {}); }, function () { resolve({}); });
        else api.storage.local.get(keys, function (s) { resolve(s || {}); });
      } catch (e) { resolve({}); }
    });
  }
  function save() {
    try {
      var p = api.storage.local.set({
        opb_settings: SETTINGS, opb_mode: SETTINGS.mode, opb_allowlist: SETTINGS.allowlist,
      });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }
  function seg(container, options, current, onPick) {
    container.innerHTML = '';
    options.forEach(function (opt) {
      var b = el('button', '', opt.label);
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', opt.value === current ? 'true' : 'false');
      b.addEventListener('click', function () { onPick(opt.value); });
      container.appendChild(b);
    });
  }
  function emptyRow(text) {
    var d = el('div', 'empty', text);
    return d;
  }

  function render() {
    var now = Date.now();
    var stats = Core ? Core.historyStats(HISTORY, now) : { today: 0, week: 0, topHosts: [] };
    $('statToday').textContent = String(stats.today);
    $('statWeek').textContent = String(stats.week);

    var topBox = $('topHostsBox');
    topBox.innerHTML = '';
    if (stats.topHosts.length) {
      var h = el('h2', '', 'Most blocked');
      topBox.appendChild(h);
      var card = el('div', 'card');
      stats.topHosts.forEach(function (t) {
        var row = el('div', 'rowline');
        var grow = el('div', 'grow');
        grow.appendChild(el('div', 'rowtitle', t.host));
        row.appendChild(grow);
        row.appendChild(el('span', 'rowsub', '×' + t.count));
        card.appendChild(row);
      });
      topBox.appendChild(card);
    }

    seg($('modeSeg'), [
      { value: 'strict', label: 'Strict' },
      { value: 'smart', label: 'Smart' },
    ], SETTINGS.mode, function (v) { SETTINGS.mode = v; save(); render(); });
    $('modeHint').textContent = SETTINGS.mode === 'smart'
      ? 'Smart allows popups from your own tap on a link or button. Popunders from taps on the page itself are still blocked.'
      : 'Strict blocks every popup, including ones from your own tap. You can still open any blocked popup from the panel.';

    seg($('scrollSeg'), [
      { value: 'auto', label: 'Auto' },
      { value: 'always', label: 'Always' },
      { value: 'off', label: 'Off' },
    ], SETTINGS.scrollUnlock || 'auto', function (v) {
      SETTINGS.scrollUnlock = v; save(); render();
    });
    $('scrollHint').textContent = (SETTINGS.scrollUnlock || 'auto') === 'off'
      ? 'Scroll locks are left alone.'
      : (SETTINGS.scrollUnlock === 'always'
        ? 'Every scroll lock is removed, including menus.'
        : 'Paywall-style scroll locks are removed. Menus you open keep theirs until you try to scroll.');

    // Allowlist (searchable)
    var allowCard = $('allowCard');
    allowCard.innerHTML = '';
    var query = $('allowSearch').value;
    var shown = Core ? Core.searchAllowlist(SETTINGS.allowlist, query) : SETTINGS.allowlist;
    if (!SETTINGS.allowlist.length) {
      allowCard.appendChild(emptyRow('No sites are always allowed.'));
    } else if (!shown.length) {
      allowCard.appendChild(emptyRow('No allowed sites match “' + query + '”.'));
    } else {
      shown.forEach(function (host) {
        var row = el('div', 'rowline');
        var grow = el('div', 'grow');
        grow.appendChild(el('div', 'rowtitle', host));
        grow.appendChild(el('div', 'rowsub', 'Popups always allowed'));
        var remove = el('button', 'textbtn red', 'Remove');
        remove.setAttribute('aria-label', 'Remove ' + host + ' from allowed sites');
        remove.addEventListener('click', function () {
          SETTINGS.allowlist = SETTINGS.allowlist.filter(function (h) { return h !== host; });
          save(); render();
        });
        row.appendChild(grow);
        row.appendChild(remove);
        allowCard.appendChild(row);
      });
    }

    // Overrides
    var overrideHosts = Object.keys(SETTINGS.siteModes).sort();
    $('overrideSection').classList.toggle('hidden', !overrideHosts.length);
    var overrideCard = $('overrideCard');
    overrideCard.innerHTML = '';
    overrideHosts.forEach(function (host) {
      var row = el('div', 'rowline');
      var grow = el('div', 'grow');
      grow.appendChild(el('div', 'rowtitle', host));
      grow.appendChild(el('div', 'rowsub', SETTINGS.siteModes[host] === 'smart' ? 'Smart on this site' : 'Strict on this site'));
      var clear = el('button', 'textbtn', 'Use Global');
      clear.addEventListener('click', function () {
        delete SETTINGS.siteModes[host];
        save(); render();
      });
      row.appendChild(grow);
      row.appendChild(clear);
      overrideCard.appendChild(row);
    });

    // Temporary grants
    if (Core) Core.pruneTemp(SETTINGS, now);
    var tempHosts = Object.keys(SETTINGS.tempAllow).sort();
    $('tempSection').classList.toggle('hidden', !tempHosts.length);
    var tempCard = $('tempCard');
    tempCard.innerHTML = '';
    tempHosts.forEach(function (host) {
      var exp = SETTINGS.tempAllow[host];
      var row = el('div', 'rowline');
      var grow = el('div', 'grow');
      grow.appendChild(el('div', 'rowtitle', host));
      grow.appendChild(el('div', 'rowsub',
        'Allowed for ' + (Core ? Core.countdownLabel(exp, now) : '') + ' more'));
      var end = el('button', 'textbtn red', 'End Now');
      end.addEventListener('click', function () {
        if (Core) Core.revokeTemp(SETTINGS, host);
        save(); render();
      });
      row.appendChild(grow);
      row.appendChild(end);
      tempCard.appendChild(row);
    });
    if (tempHosts.length) setTimeout(render, 1000);

    // History (recent first, capped display)
    var historyCard = $('historyCard');
    historyCard.innerHTML = '';
    if (!HISTORY.length) {
      historyCard.appendChild(emptyRow('Nothing blocked yet.'));
    } else {
      HISTORY.slice().reverse().slice(0, 30).forEach(function (item) {
        var row = el('div', 'rowline');
        var grow = el('div', 'grow');
        grow.appendChild(el('div', 'rowtitle', item.host || 'Unknown site'));
        grow.appendChild(el('div', 'rowsub',
          (Core ? Core.relativeTime(item.t, now) : '') + (item.kind ? ' · ' + item.kind : '')));
        row.appendChild(grow);
        historyCard.appendChild(row);
      });
      if (HISTORY.length > 30) {
        historyCard.appendChild(emptyRow('and ' + (HISTORY.length - 30) + ' earlier'));
      }
    }
  }

  $('allowSearch').addEventListener('input', render);
  $('clearHistoryBtn').addEventListener('click', function () {
    HISTORY = [];
    try {
      var p = api.storage.local.set({ opb_history: [] });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
    render();
  });

  function updateChecker() {
    try { if (typeof OrionUpdateCheck !== 'undefined' && OrionUpdateCheck) return OrionUpdateCheck; }
    catch (e) {}
    return null;
  }
  $('updateBtn').addEventListener('click', function () {
    var uc = updateChecker();
    if (!uc || !uc.checkNow) { $('updateSub').textContent = 'Update checker unavailable'; return; }
    $('updateSub').textContent = 'Checking…';
    uc.checkNow(true).then(function (r) {
      if (r && r.state === 'update') {
        $('updateTitle').textContent = 'Update available: version ' + r.version;
        $('updateSub').textContent = 'Open the blocked-popups panel on any page to download it.';
      } else if (r && r.state === 'current') {
        $('updateSub').textContent = 'You are on the latest version (' + uc.currentVersion() + ').';
      } else {
        $('updateSub').textContent = 'Could not check for updates.';
      }
    }).catch(function () { $('updateSub').textContent = 'Could not check for updates.'; });
  });

  function init() {
    var uc = updateChecker();
    if (uc && uc.currentVersion) $('versionLine').textContent = 'Settings · version ' + uc.currentVersion();
    storageGet(['opb_settings', 'opb_mode', 'opb_allowlist', 'opb_history']).then(function (s) {
      SETTINGS = Core ? Core.normalizeSettings(s.opb_settings, s) : SETTINGS;
      HISTORY = Array.isArray(s.opb_history) ? s.opb_history : [];
      if (Core && Core.pruneTemp(SETTINGS, Date.now())) save();
      render();
    });
    try {
      if (api.storage.onChanged) {
        api.storage.onChanged.addListener(function (changes, area) {
          if (area !== 'local') return;
          if (changes.opb_settings) {
            SETTINGS = Core ? Core.normalizeSettings(changes.opb_settings.newValue, null) : SETTINGS;
          }
          if (changes.opb_history) {
            HISTORY = Array.isArray(changes.opb_history.newValue) ? changes.opb_history.newValue : [];
          }
          render();
        });
      }
    } catch (e) {}
  }
  init();
})();
