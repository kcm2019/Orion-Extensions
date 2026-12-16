'use strict';
/* Popup Blocker for Orion — shared pure logic (v1.4.0).
 *
 * No DOM, no extension APIs: settings normalization/migration,
 * effective-mode + allow-state resolution, timed grants, entry
 * grouping, plain-language reasons, relative time, history
 * stats, and storm coalescing. Loaded before content.js in
 * every frame and by popup.html / options.html, so the panel,
 * the toolbar popup, and Settings can never disagree about
 * what a setting means. Unit-tested directly by the harness.
 */
var OpbCore = (function () {
  var HISTORY_CAP = 200;
  var TEMP_ALLOW_MINUTES = 10;

  function defaultSettings() {
    return {
      v: 1,
      mode: 'strict',
      allowlist: [],
      siteModes: {},   // host -> 'strict' | 'smart' (absent = follow global)
      tempAllow: {},   // host -> expiry epoch ms
      seenFirstBlock: false,
      scrollUnlock: 'auto', // 'auto' | 'always' | 'off'
      scrollOffSites: [],   // hosts where the user said keep the lock
    };
  }

  // Accepts the v1.4 opb_settings object, the legacy loose keys
  // (opb_mode / opb_allowlist), or garbage; always returns a
  // complete, sanitized settings object.
  function normalizeSettings(raw, legacy) {
    var s = defaultSettings();
    var src = raw && typeof raw === 'object' ? raw : {};
    if (src.mode === 'smart' || src.mode === 'strict') s.mode = src.mode;
    else if (legacy && (legacy.opb_mode === 'smart' || legacy.opb_mode === 'strict')) s.mode = legacy.opb_mode;
    var list = Array.isArray(src.allowlist) ? src.allowlist
      : (legacy && Array.isArray(legacy.opb_allowlist) ? legacy.opb_allowlist : []);
    list.forEach(function (h) {
      if (typeof h === 'string' && h && s.allowlist.indexOf(h) === -1) s.allowlist.push(h);
    });
    if (src.siteModes && typeof src.siteModes === 'object') {
      Object.keys(src.siteModes).forEach(function (h) {
        var m = src.siteModes[h];
        if (m === 'strict' || m === 'smart') s.siteModes[h] = m;
      });
    }
    if (src.tempAllow && typeof src.tempAllow === 'object') {
      Object.keys(src.tempAllow).forEach(function (h) {
        var exp = Number(src.tempAllow[h]);
        if (isFinite(exp) && exp > 0) s.tempAllow[h] = exp;
      });
    }
    s.seenFirstBlock = !!src.seenFirstBlock;
    if (src.scrollUnlock === 'auto' || src.scrollUnlock === 'always' || src.scrollUnlock === 'off') {
      s.scrollUnlock = src.scrollUnlock;
    }
    if (Array.isArray(src.scrollOffSites)) {
      src.scrollOffSites.forEach(function (h) {
        if (typeof h === 'string' && h && s.scrollOffSites.indexOf(h) === -1) s.scrollOffSites.push(h);
      });
    }
    return s;
  }

  function pruneTemp(settings, now) {
    var changed = false;
    Object.keys(settings.tempAllow).forEach(function (h) {
      if (settings.tempAllow[h] <= now) { delete settings.tempAllow[h]; changed = true; }
    });
    return changed;
  }

  function effectiveMode(settings, host) {
    if (host && settings.siteModes[host]) return settings.siteModes[host];
    return settings.mode;
  }

  // The one answer to "are popups allowed here, and why".
  function siteState(settings, host, now) {
    var mode = effectiveMode(settings, host);
    if (!host) return { allowed: false, via: null, tempExpires: 0, mode: mode };
    if (settings.allowlist.indexOf(host) !== -1) {
      return { allowed: true, via: 'allowlist', tempExpires: 0, mode: mode };
    }
    var exp = settings.tempAllow[host] || 0;
    if (exp > now) return { allowed: true, via: 'temp', tempExpires: exp, mode: mode };
    return { allowed: false, via: null, tempExpires: 0, mode: mode };
  }

  function grantTemp(settings, host, now, minutes) {
    var mins = minutes || TEMP_ALLOW_MINUTES;
    settings.tempAllow[host] = now + mins * 60 * 1000;
    return settings.tempAllow[host];
  }
  function revokeTemp(settings, host) {
    if (settings.tempAllow[host]) { delete settings.tempAllow[host]; return true; }
    return false;
  }
  // Next temp-grant expiry (for scheduling a config refresh), 0 if none.
  function nextTempExpiry(settings, now) {
    var next = 0;
    Object.keys(settings.tempAllow).forEach(function (h) {
      var exp = settings.tempAllow[h];
      if (exp > now && (!next || exp < next)) next = exp;
    });
    return next;
  }

  function hostOf(url) {
    try { return new URL(url).hostname || String(url); } catch (e) { return String(url || ''); }
  }
  function monogram(host) {
    var h = String(host || '?').replace(/^www\./, '');
    return (h.charAt(0) || '?').toUpperCase();
  }

  // Group newest-first display: groups ordered by their most
  // recent attempt; attempts inside a group newest first.
  function groupEntries(entries) {
    var byHost = {};
    var order = [];
    (entries || []).forEach(function (entry) {
      var host = entry.pendingBlank ? 'about:blank' : hostOf(entry.url);
      if (!byHost[host]) { byHost[host] = { host: host, entries: [], latest: 0 }; order.push(byHost[host]); }
      byHost[host].entries.push(entry);
      if (entry.time > byHost[host].latest) byHost[host].latest = entry.time;
    });
    order.forEach(function (g) {
      g.entries.sort(function (a, b) { return b.time - a.time; });
      g.count = g.entries.length;
      g.newest = g.entries[0];
    });
    order.sort(function (a, b) { return b.latest - a.latest; });
    return order;
  }

  // One plain sentence per block; the technical note stays
  // available in the details disclosure.
  function humanReason(entry) {
    var note = String((entry && entry.note) || '');
    var kind = String((entry && entry.kind) || '');
    if (kind === 'redirect' || note.indexOf('redirect shield') !== -1) {
      return 'This page tried to redirect you to a site whose popup was already blocked.';
    }
    if (note.indexOf('non-interactive') !== -1) {
      return 'A click on the page itself — not on a link or button — tried to open this.';
    }
    if (note.indexOf('href swapped') !== -1) {
      return 'The link changed its destination between your press and your release.';
    }
    if (note.indexOf('overlay') !== -1) {
      return 'An invisible link covered most of the screen, so a tap anywhere would open this.';
    }
    if (note.indexOf('<base target>') !== -1) {
      return 'The page forces every link to open in a new tab.';
    }
    if (note.indexOf('programmatic anchor click') !== -1) {
      return 'The page clicked a hidden link by itself.';
    }
    if (note.indexOf('synthetic dispatched click') !== -1) {
      return 'The page faked a click on a link.';
    }
    if (note.indexOf('form.submit') !== -1 || kind === 'form') {
      return 'A form tried to open its result in a new tab.';
    }
    if (kind === 'area') return 'An image-map area tried to open a new tab.';
    if (kind.indexOf('iframe') !== -1) return 'An embedded frame tried to open this.';
    if (note.indexOf('no user gesture') !== -1) {
      return 'This tried to open without you tapping anything.';
    }
    if (kind === 'window.open') return 'The page tried to open a new tab.';
    if (kind === 'link') return 'A link tried to open a new tab.';
    return 'A popup was blocked.';
  }
  function technicalReason(entry) {
    var parts = [];
    if (entry && entry.kind) parts.push(entry.kind);
    if (entry && entry.note) parts.push(entry.note);
    if (entry && entry.frameHost) parts.push('via iframe ' + entry.frameHost);
    return parts.join(' · ');
  }

  function relativeTime(t, now) {
    var diff = Math.max(0, now - t);
    var s = Math.floor(diff / 1000);
    if (s < 45) return 'just now';
    var m = Math.round(s / 60);
    if (m < 60) return m + 'm ago';
    var h = Math.round(m / 60);
    if (h < 24) return h + 'h ago';
    var d = Math.round(h / 24);
    return d + 'd ago';
  }

  // Storm coalescing: should a new block re-expand the pill?
  // state: { uiState, userDismissed, knownHosts:Set-like object,
  //          recentCount } — expand only for a genuinely new
  // host after dismissal, and never during a storm.
  function shouldExpandPill(state, newHost) {
    if (state.uiState === 'panel' || state.uiState === 'pill') return false;
    if (!state.userDismissed) return true;
    if (state.recentCount >= 5) return false;
    return !state.knownHosts[newHost];
  }

  function historyAppend(history, item, cap) {
    var list = Array.isArray(history) ? history.slice() : [];
    list.push({ t: item.t, host: item.host, kind: item.kind || '' });
    var limit = cap || HISTORY_CAP;
    if (list.length > limit) list = list.slice(list.length - limit);
    return list;
  }

  function historyStats(history, now) {
    var dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    var weekStart = dayStart.getTime() - 6 * 24 * 60 * 60 * 1000;
    var today = 0, week = 0;
    var byHost = {};
    (history || []).forEach(function (item) {
      if (!item || typeof item.t !== 'number') return;
      if (item.t >= dayStart.getTime()) today += 1;
      if (item.t >= weekStart) week += 1;
      if (item.host) byHost[item.host] = (byHost[item.host] || 0) + 1;
    });
    var topHosts = Object.keys(byHost).map(function (h) {
      return { host: h, count: byHost[h] };
    }).sort(function (a, b) { return b.count - a.count; }).slice(0, 5);
    return { today: today, week: week, total: (history || []).length, topHosts: topHosts, byHost: byHost };
  }

  function searchAllowlist(list, query) {
    var q = String(query || '').trim().toLowerCase();
    var sorted = (list || []).slice().sort();
    if (!q) return sorted;
    return sorted.filter(function (h) { return h.toLowerCase().indexOf(q) !== -1; });
  }

  function countdownLabel(expires, now) {
    var ms = Math.max(0, expires - now);
    var totalSec = Math.ceil(ms / 1000);
    var m = Math.floor(totalSec / 60);
    var s = totalSec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* ---------------- scroll unlock (v1.5) ---------------- */
  var LOCK_CLASSES = ['modal-open', 'no-scroll', 'noscroll', 'overflow-hidden',
    'scroll-locked', 'scroll-lock', 'has-modal', 'dialog-open', 'locked',
    'freeze', 'frozen', 'body-lock', 'lock-scroll', 'stop-scrolling'];

  // Is this computed-style snapshot a scroll lock?
  function isLockStyle(cs) {
    if (!cs) return false;
    var oy = String(cs.overflowY || cs.overflow || '').toLowerCase();
    var ox = String(cs.overflowX || '').toLowerCase();
    if (oy === 'hidden' || oy === 'clip') return true;
    if (String(cs.position || '').toLowerCase() === 'fixed' && oy !== 'auto' && oy !== 'scroll') return true;
    if (String(cs.touchAction || '').toLowerCase() === 'none' && (oy === 'hidden' || ox === 'hidden')) return true;
    return false;
  }

  // Decision: unlock now?
  // ctx: { mode, offSite, lockPresent, pageTaller, msSinceLoad,
  //        msSinceInteractiveTap, scrollAttempts }
  function shouldUnlock(ctx) {
    if (!ctx.lockPresent) return false;
    if (ctx.mode === 'off' || ctx.offSite) return false;
    if (!ctx.pageTaller) return false; // app shells / fits screen: leave it
    if (ctx.mode === 'always') return true;
    // Auto: user scroll intent always wins.
    if (ctx.scrollAttempts >= 2) return true;
    // Lock present at/near load = paywall/consent pattern.
    if (ctx.msSinceLoad < 10000) return true;
    // Lock appearing right after a tap is probably a menu/modal
    // the user opened; leave it until they try to scroll.
    if (ctx.msSinceInteractiveTap != null && ctx.msSinceInteractiveTap < 2000) return false;
    return true;
  }

  return {
    HISTORY_CAP: HISTORY_CAP,
    LOCK_CLASSES: LOCK_CLASSES,
    isLockStyle: isLockStyle,
    shouldUnlock: shouldUnlock,
    TEMP_ALLOW_MINUTES: TEMP_ALLOW_MINUTES,
    defaultSettings: defaultSettings,
    normalizeSettings: normalizeSettings,
    pruneTemp: pruneTemp,
    effectiveMode: effectiveMode,
    siteState: siteState,
    grantTemp: grantTemp,
    revokeTemp: revokeTemp,
    nextTempExpiry: nextTempExpiry,
    hostOf: hostOf,
    monogram: monogram,
    groupEntries: groupEntries,
    humanReason: humanReason,
    technicalReason: technicalReason,
    relativeTime: relativeTime,
    shouldExpandPill: shouldExpandPill,
    historyAppend: historyAppend,
    historyStats: historyStats,
    searchAllowlist: searchAllowlist,
    countdownLabel: countdownLabel,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = OpbCore;
