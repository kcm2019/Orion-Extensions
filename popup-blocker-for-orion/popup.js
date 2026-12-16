'use strict';
/* Popup Blocker for Orion — toolbar popup (v1.4.0).
 *
 * Settings that exist even when nothing was blocked. Reads and
 * writes the shared opb_settings schema through OpbCore; open
 * pages pick changes up via storage.onChanged, with a direct
 * message to the active tab as a fallback for browsers where
 * onChanged is unreliable. If Orion's toolbar popup does not
 * work at all, nothing is lost: the in-page panel and the
 * Settings page carry the same controls.
 */
(function () {
  var api = null;
  try { if (typeof browser !== 'undefined') api = browser; } catch (e) {}
  if (!api) { try { if (typeof chrome !== 'undefined') api = chrome; } catch (e) {} }
  var Core = (typeof OpbCore !== 'undefined' && OpbCore) ? OpbCore : null;

  var SETTINGS = Core ? Core.defaultSettings() : { mode: 'strict', allowlist: [], siteModes: {}, tempAllow: {} };
  var HOST = '';
  var TAB_ID = null;
  var countdownTimer = null;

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
    // Fallback propagation if storage.onChanged is unreliable.
    try {
      if (TAB_ID != null && api.tabs && api.tabs.sendMessage) {
        var m = api.tabs.sendMessage(TAB_ID, { type: 'opb-reload-settings' });
        if (m && typeof m.catch === 'function') m.catch(function () {});
      }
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

  function render() {
    var st = Core ? Core.siteState(SETTINGS, HOST, Date.now())
      : { allowed: false, via: null, tempExpires: 0, mode: SETTINGS.mode };
    $('siteLine').textContent = HOST || 'No site in this tab';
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

    var card = $('siteCard');
    card.innerHTML = '';
    if (!HOST) {
      $('siteSection').classList.add('hidden');
      return;
    }
    $('siteSection').classList.remove('hidden');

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
      save(); render();
    });
    allowRow.appendChild(allowGrow);
    allowRow.appendChild(sw);
    card.appendChild(allowRow);

    var tempRow = el('div', 'rowline');
    var tempGrow = el('div', 'grow');
    if (st.via === 'temp') {
      tempGrow.appendChild(el('div', 'rowtitle',
        'Allowed for ' + (Core ? Core.countdownLabel(st.tempExpires, Date.now()) : '') + ' more'));
      var bar = el('div', 'tempbar');
      var fill = el('i');
      var total = (Core ? Core.TEMP_ALLOW_MINUTES : 10) * 60 * 1000;
      fill.style.width = Math.max(0, Math.min(100, (st.tempExpires - Date.now()) / total * 100)) + '%';
      bar.appendChild(fill);
      tempGrow.appendChild(bar);
      var endBtn = el('button', 'textbtn red', 'End Now');
      endBtn.addEventListener('click', function () {
        if (Core) Core.revokeTemp(SETTINGS, HOST);
        save(); render();
      });
      tempRow.appendChild(tempGrow);
      tempRow.appendChild(endBtn);
      if (countdownTimer) clearTimeout(countdownTimer);
      countdownTimer = setTimeout(render, 1000);
    } else {
      tempGrow.appendChild(el('div', 'rowtitle', 'Allow for 10 minutes'));
      tempGrow.appendChild(el('div', 'rowsub', 'For sign-in or payment popups'));
      var grantBtn = el('button', 'textbtn', 'Allow');
      grantBtn.addEventListener('click', function () {
        if (Core) Core.grantTemp(SETTINGS, HOST, Date.now());
        save(); render();
      });
      tempRow.appendChild(tempGrow);
      tempRow.appendChild(grantBtn);
    }
    card.appendChild(tempRow);

    var overrideLabel = el('div', 'rowline');
    var og = el('div', 'grow');
    og.appendChild(el('div', 'rowtitle', 'Mode on this site'));
    og.appendChild(el('div', 'rowsub',
      SETTINGS.siteModes[HOST] ? 'Overrides the global mode' : 'Follows the global mode'));
    overrideLabel.appendChild(og);
    card.appendChild(overrideLabel);
    var overrideRow = el('div', 'rowline');
    var overrideSeg = el('div', 'seg');
    overrideSeg.setAttribute('role', 'radiogroup');
    overrideSeg.setAttribute('aria-label', 'Mode on this site');
    overrideSeg.style.flex = '1';
    overrideRow.appendChild(overrideSeg);
    card.appendChild(overrideRow);
    seg(overrideSeg, [
      { value: '', label: 'Global' },
      { value: 'strict', label: 'Strict' },
      { value: 'smart', label: 'Smart' },
    ], SETTINGS.siteModes[HOST] || '', function (v) {
      if (v) SETTINGS.siteModes[HOST] = v; else delete SETTINGS.siteModes[HOST];
      save(); render();
    });
  }

  function openSettings() {
    try {
      if (api.runtime.openOptionsPage) {
        var p = api.runtime.openOptionsPage();
        if (p && typeof p.catch === 'function') p.catch(openTab);
        return;
      }
    } catch (e) {}
    openTab();
    function openTab() {
      try { api.tabs.create({ url: api.runtime.getURL('options.html') }); } catch (e) {}
    }
  }
  $('settingsBtn').addEventListener('click', openSettings);

  function init() {
    storageGet(['opb_settings', 'opb_mode', 'opb_allowlist']).then(function (s) {
      SETTINGS = Core ? Core.normalizeSettings(s.opb_settings, s) : SETTINGS;
      if (Core && Core.pruneTemp(SETTINGS, Date.now())) save();
      render();
    });
    // Active tab: host + live blocked count from the page itself.
    try {
      var q = api.tabs.query({ active: true, currentWindow: true });
      var onTabs = function (tabs) {
        var tab = tabs && tabs[0];
        if (!tab) return;
        TAB_ID = tab.id;
        try { HOST = new URL(tab.url).hostname || ''; } catch (e) { HOST = ''; }
        render();
        try {
          var m = api.tabs.sendMessage(TAB_ID, { type: 'opb-get-state' });
          if (m && typeof m.then === 'function') {
            m.then(function (resp) {
              if (!resp) return;
              if (resp.host) HOST = resp.host;
              $('tabState').textContent = resp.count
                ? resp.count + (resp.count === 1 ? ' popup blocked in this tab' : ' popups blocked in this tab')
                : (resp.hookReady ? 'No popups blocked in this tab yet' : 'Protection may be limited on this page');
              render();
            }, function () {
              $('tabState').textContent = 'The blocker is not running in this tab';
            });
          }
        } catch (e) {}
      };
      if (q && typeof q.then === 'function') q.then(onTabs, function () {});
      else api.tabs.query({ active: true, currentWindow: true }, onTabs);
    } catch (e) {}
    $('footNote').textContent = 'Settings apply to open pages immediately. Nothing leaves this device.';
  }
  init();
})();
