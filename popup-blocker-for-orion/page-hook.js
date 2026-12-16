'use strict';
/* Popup Blocker for Orion — page-world hook (v1.5.0)
 *
 * v1.3 — built from a live reproduction on atlantic.bz
 * (Dec 1, 2026): a click on a plain paragraph of text opened a
 * new tab to zyphylo.com, and tabs were also found redirected
 * there in-tab with no click at all. No <base>, no iframes, no
 * overlay in the rendered page — a document-level click handler
 * spending the user's own gesture on window.open, plus a
 * same-tab redirect fallback. Counters added:
 *
 *   - Gesture scoping (Smart mode): a gesture only "counts" for
 *     window.open if it landed on something interactive (a link,
 *     button, input, select, textarea, [role=button]). A click
 *     on text, a div, or the VIDEO element that spawns a popup
 *     is a popunder and is blocked even in Smart. Strict already
 *     blocked all of these; this closes Smart's hole.
 *   - Synchronous frame defence: document.createElement and
 *     Node/Element insertion methods wrap a new frame's
 *     contentWindow.open the moment the frame exists — the
 *     same-task "create iframe, grab pristine open, call it,
 *     remove iframe" sequence now hits the wrapper, not a race
 *     against the 750ms scanner.
 *   - Self-replication: the installer re-injects itself into
 *     accessible same-origin frame documents (about:blank,
 *     srcdoc, blob: realms that content scripts may never
 *     reach), so those realms get the full hook — click guards
 *     and prototypes included — and report back to the top
 *     frame as 'frame-realm' messages.
 *   - <base target> counts: an anchor/form with no target of its
 *     own still opens a new tab when the document sets
 *     <base target="_blank">. Effective target is computed and
 *     base-forced popups are blocked in BOTH modes (you never
 *     chose a new-tab link; the page default did).
 *   - <area> image-map elements are treated like anchors.
 *   - nav-intent posts: genuine same-tab link/form navigations
 *     are reported to content.js, which tells the background
 *     redirect shield to let that exact navigation through.
 *
 * v1.1 heritage (unchanged in spirit): prototype intercepts for
 * detached .click() / form.submit() / synthetic dispatchEvent,
 * href-swap guard, >=70%-viewport overlay guard, fake window
 * for about:blank, MutationObserver + scan iframe patcher,
 * hook-ready handshake.
 *
 * The whole installer is a named function so it can stringify
 * itself for replication into child frames.
 */
function opbInstaller() {
  if (window.__opbHooked) return;
  window.__opbHooked = true;

  var INSTALLER_SRC = '(' + opbInstaller.toString() + ')();';
  var config = { mode: 'strict', allowSite: false, scrollUnlock: 'auto' };
  var seq = 0;
  var lastGestureAt = 0;
  var lastGestureInteractive = false;
  var gestureSeen = false;
  var allowNext = null; // { url, expires }
  var lastDown = null; // { el, href, time } for the href-swap guard
  var knownFrames = []; // child windows we forward config to

  /* ---------------- v1.5 scroll-lock: passive scroll handlers ----------------
   * Some locks are JS, not CSS: a non-passive wheel/touchmove
   * handler on window/document/body that preventDefault()s every
   * scroll attempt. Forcing those registrations passive makes
   * preventDefault a no-op for scrolling while the handler still
   * runs. Element-level handlers (maps, canvases, carousels) are
   * untouched. Gated by the scrollUnlock setting; default 'auto'
   * until config arrives, so handlers registered at parse time
   * are covered. */
  try {
    var ET0 = window.EventTarget || (typeof EventTarget !== 'undefined' ? EventTarget : null);
    if (ET0 && ET0.prototype && typeof ET0.prototype.addEventListener === 'function') {
      var nativeAdd = ET0.prototype.addEventListener;
      ET0.prototype.addEventListener = function (type, listener, options) {
        try {
          if (config.scrollUnlock !== 'off' &&
              (type === 'wheel' || type === 'touchmove' || type === 'mousewheel')) {
            var isRoot = this === window || this === document ||
              (this && (this.tagName === 'BODY' || this.tagName === 'HTML'));
            if (isRoot) {
              if (options == null || typeof options === 'boolean') {
                options = { capture: !!options, passive: true };
              } else if (typeof options === 'object' && !options.passive) {
                var copy = {};
                for (var k in options) copy[k] = options[k];
                copy.passive = true;
                options = copy;
              }
            }
          }
        } catch (e) {}
        return nativeAdd.apply(this, [type, listener, options]);
      };
    }
  } catch (e) {}

  function resolve(raw) {
    if (raw == null || raw === '') return 'about:blank';
    try { return new URL(String(raw), window.location.href).href; }
    catch (e) { return String(raw); }
  }
  function post(msg) {
    try { msg.__opb = true; window.postMessage(msg, '*'); } catch (e) {}
    try {
      if (window.top && window.top !== window) {
        var copy = {};
        for (var k in msg) copy[k] = msg[k];
        copy.__opb = true;
        copy.from = 'frame-realm';
        try { copy.frameHost = window.location.hostname; } catch (e) {}
        window.top.postMessage(copy, '*');
      }
    } catch (e) {}
  }
  function reportBlocked(kind, rawUrl, targetName, note) {
    seq += 1;
    var id = 'opb-' + Date.now().toString(36) + '-' + seq;
    var url = resolve(rawUrl);
    post({
      type: 'blocked',
      entry: {
        id: id, kind: kind, url: url,
        pendingBlank: url === 'about:blank',
        target: targetName || '', note: note || '', time: Date.now(),
      },
    });
    return id;
  }
  function reportUpdate(id, url) {
    post({ type: 'blocked-update', id: id, url: url });
  }

  /* ---------------- gesture tracking + scoping ---------------- */
  function isInteractiveTarget(node) {
    if (!node) return false;
    try {
      var tag = node.tagName || '';
      if (tag === 'VIDEO' || tag === 'AUDIO' || tag === 'CANVAS') return false;
      if (tag === 'A' || tag === 'AREA' || tag === 'BUTTON' || tag === 'INPUT' ||
          tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'LABEL' || tag === 'SUMMARY') return true;
      if (typeof node.closest === 'function') {
        return !!node.closest('a, area, button, input, select, textarea, label, form, [role="button"], [role="link"]');
      }
    } catch (e) {}
    return false;
  }
  function noteGesture(e, snapshotAnchor) {
    lastGestureAt = Date.now();
    gestureSeen = true;
    lastGestureInteractive = isInteractiveTarget(e && e.target);
    // The href-swap guard snapshots at PRESS time only: a click
    // handler runs after any swap, so snapshotting on click
    // would overwrite the evidence.
    if (snapshotAnchor) {
      var a = anchorOf(e && e.target);
      if (a) lastDown = { el: a, href: a.href || '', time: Date.now() };
    }
  }
  ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach(function (type) {
    try { document.addEventListener(type, function (e) { noteGesture(e, true); }, true); } catch (e) {}
  });
  try { document.addEventListener('click', function (e) { noteGesture(e, false); }, true); } catch (e) {}

  function hasGesture() {
    try {
      if (window.navigator && window.navigator.userActivation &&
          window.navigator.userActivation.isActive) return true;
    } catch (e) {}
    return Date.now() - lastGestureAt < 1000;
  }
  // Smart-mode popup allowance: a recent gesture AND it landed on
  // something interactive (or we never saw it, e.g. it predates
  // the hook — don't punish what we can't judge).
  function gestureAllowsOpen() {
    if (!hasGesture()) return false;
    if (!gestureSeen) return true;
    return lastGestureInteractive;
  }
  function tokenAllows(url) {
    if (!allowNext) return false;
    if (Date.now() > allowNext.expires) { allowNext = null; return false; }
    if (allowNext.url === url || allowNext.url === resolve(url)) {
      allowNext = null;
      return true;
    }
    return false;
  }

  /* ---------------- anchor / target helpers ---------------- */
  function anchorOf(node) {
    if (!node) return null;
    try { if (node.tagName === 'A' || node.tagName === 'AREA') return node; } catch (e) {}
    if (typeof node.closest === 'function') {
      try { return node.closest('a, area'); } catch (e) {}
    }
    return null;
  }
  function targetOf(el) {
    if (!el) return '';
    var t = '';
    try { t = el.getAttribute ? (el.getAttribute('target') || '') : (el.target || ''); }
    catch (e) {}
    return String(t);
  }
  function baseTarget() {
    try {
      var b = document.querySelector('base[target]');
      return b ? String(b.getAttribute('target') || '') : '';
    } catch (e) { return ''; }
  }
  function effectiveTarget(el) {
    var t = targetOf(el);
    if (t) return { target: t, fromBase: false };
    var bt = baseTarget();
    if (bt) return { target: bt, fromBase: true };
    return { target: '', fromBase: false };
  }
  function isPopupTarget(t) {
    if (!t) return false;
    if (String(t).toLowerCase() === '_blank') return true;
    return String(t).charAt(0) !== '_' && String(t).length > 0;
  }
  function hrefOf(a) {
    var h = '';
    try { h = a.href || (a.getAttribute ? a.getAttribute('href') : '') || ''; } catch (e) {}
    return String(h);
  }
  function isJunkHref(h) {
    if (!h || h === '#') return true;
    try { return new URL(h, window.location.href).protocol === 'javascript:'; }
    catch (e) { return false; }
  }
  function coversViewport(a) {
    try {
      if (!a || typeof a.getBoundingClientRect !== 'function') return false;
      var r = a.getBoundingClientRect();
      var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
      if (!r || !vw || !vh) return false;
      return (r.width * r.height) >= 0.7 * vw * vh;
    } catch (e) { return false; }
  }
  function hrefSwapped(a) {
    if (!lastDown || lastDown.el !== a) return false;
    if (Date.now() - lastDown.time > 2000) return false;
    var now = hrefOf(a);
    return !!now && !!lastDown.href && now !== lastDown.href;
  }

  // Returns '' to allow, or a note string when blocked.
  function anchorBlockReason(a, ctx) {
    if (config.allowSite) return '';
    var eff = effectiveTarget(a);
    if (!isPopupTarget(eff.target)) return '';
    var href = hrefOf(a);
    if (isJunkHref(href)) return '';
    if (hrefSwapped(a)) return 'href swapped after mousedown';
    if (coversViewport(a)) return 'full-screen overlay link';
    if (eff.fromBase) return 'popup forced by <base target>';
    if (config.mode === 'smart') {
      if (ctx.via === 'event' && ctx.isTrusted) return '';
      if (ctx.via !== 'event' && gestureAllowsOpen()) return '';
      return gestureSeen && !lastGestureInteractive && hasGesture()
        ? 'popunder: gesture on a non-interactive element'
        : 'no user gesture';
    }
    return 'strict mode';
  }
  function formBlockReason(form, isTrustedEvent) {
    if (config.allowSite) return '';
    var eff = effectiveTarget(form);
    if (!isPopupTarget(eff.target)) return '';
    if (eff.fromBase) return 'popup forced by <base target>';
    if (config.mode === 'smart') {
      if (isTrustedEvent) return '';
      if (gestureAllowsOpen()) return '';
      return 'form submitted without an interactive gesture';
    }
    return 'strict mode';
  }

  /* ---------------- F: fake window for about:blank ---------------- */
  function makeFakeWindow(id, name) {
    var current = 'about:blank';
    var closedFlag = false;
    function captureNav(v) {
      var dest = resolve(v);
      if (dest && dest !== 'about:blank') {
        current = dest;
        reportUpdate(id, dest);
      }
    }
    var loc = {};
    try {
      Object.defineProperty(loc, 'href', {
        get: function () { return current; },
        set: function (v) { captureNav(v); },
        enumerable: true,
      });
    } catch (e) { loc.href = current; }
    loc.assign = function (v) { captureNav(v); };
    loc.replace = function (v) { captureNav(v); };
    loc.reload = function () {};
    loc.toString = function () { return current; };
    var doc = {
      location: loc, URL: current,
      write: function () {}, writeln: function () {},
      open: function () {}, close: function () {},
    };
    var base = {
      name: name || '', closed: false, length: 0, opener: window,
      location: loc, document: doc,
      focus: function () {}, blur: function () {},
      close: function () { closedFlag = true; try { base.closed = true; } catch (e) {} },
      postMessage: function () {},
      addEventListener: function () {}, removeEventListener: function () {},
      resizeTo: function () {}, moveTo: function () {},
    };
    if (typeof Proxy === 'function') {
      var proxy = new Proxy(base, {
        get: function (t, p) {
          if (p === 'location') return loc;
          if (p === 'document') return doc;
          if (p === 'closed') return closedFlag;
          if (p === 'window' || p === 'self') return proxy;
          if (p in t) return t[p];
          return undefined;
        },
        set: function (t, p, v) {
          if (p === 'location') { captureNav(v); return true; }
          if (p === 'closed') { closedFlag = !!v; return true; }
          try { t[p] = v; } catch (e) {}
          return true;
        },
      });
      return proxy;
    }
    try {
      Object.defineProperty(base, 'location', {
        get: function () { return loc; },
        set: function (v) { captureNav(v); },
      });
    } catch (e) {}
    return base;
  }

  /* ---------------- Core: window.open, per-window ---------------- */
  function installOpenOn(win, label) {
    try {
      if (!win || win.__opbHookedOpen) return false;
      var native = win.open;
      if (typeof native !== 'function') return false;
      var wrapped = function (url, target, features) {
        var raw = url == null ? '' : String(url);
        var resolved = resolve(raw);
        if (tokenAllows(raw)) return native.apply(win, arguments);
        var blocked = !config.allowSite &&
          (config.mode !== 'smart' || !gestureAllowsOpen());
        if (!blocked) return native.apply(win, arguments);
        var note = '';
        if (config.mode === 'smart' && hasGesture() && gestureSeen && !lastGestureInteractive) {
          note = 'popunder: opened from a click on a non-interactive element';
        }
        var id = reportBlocked(
          label === 'iframe' ? 'window.open (iframe)' : 'window.open',
          raw, target || '', note);
        if (resolved === 'about:blank') return makeFakeWindow(id, target || '');
        return null;
      };
      win.open = wrapped;
      try { Object.defineProperty(win, '__opbHookedOpen', { value: wrapped }); }
      catch (e) { win.__opbHookedOpen = wrapped; }
      if (win === window) {
        try {
          setInterval(function () {
            try { if (window.open !== wrapped) window.open = wrapped; } catch (e) {}
          }, 1000);
        } catch (e) {}
      }
      return true;
    } catch (e) { return false; }
  }
  installOpenOn(window, 'top');

  /* ---------------- real clicks / submits ---------------- */
  function onClickLike(e) {
    var a = anchorOf(e.target);
    if (!a) return;
    var reason = anchorBlockReason(a, { via: 'event', isTrusted: e.isTrusted });
    if (!reason) {
      // Genuine navigation (same-tab or an allowed popup): tell
      // the redirect shield this URL is user-intended.
      var eff = effectiveTarget(a);
      if (!isPopupTarget(eff.target)) {
        var h = hrefOf(a);
        if (!isJunkHref(h)) post({ type: 'nav-intent', url: resolve(h) });
      }
      return;
    }
    try { e.preventDefault(); } catch (err) {}
    try { e.stopPropagation(); } catch (err) {}
    if (typeof e.stopImmediatePropagation === 'function') {
      try { e.stopImmediatePropagation(); } catch (err) {}
    }
    reportBlocked(a.tagName === 'AREA' ? 'area' : 'link', hrefOf(a),
      effectiveTarget(a).target, reason);
  }
  try {
    document.addEventListener('click', onClickLike, true);
    document.addEventListener('auxclick', onClickLike, true);
    document.addEventListener('submit', function (e) {
      var form = e.target;
      if (!form) return;
      var reason = formBlockReason(form, e.isTrusted);
      if (!reason) {
        var eff = effectiveTarget(form);
        if (!isPopupTarget(eff.target) && form.action) {
          post({ type: 'nav-intent', url: resolve(form.action) });
        }
        return;
      }
      try { e.preventDefault(); } catch (err) {}
      try { e.stopPropagation(); } catch (err) {}
      reportBlocked('form', form.action || '', effectiveTarget(form).target, reason);
    }, true);
  } catch (e) {}

  /* ---------------- prototype intercepts ---------------- */
  try {
    var HE = window.HTMLElement || (typeof HTMLElement !== 'undefined' ? HTMLElement : null);
    if (HE && HE.prototype && typeof HE.prototype.click === 'function') {
      var nativeElClick = HE.prototype.click;
      HE.prototype.click = function () {
        try {
          if (this && (this.tagName === 'A' || this.tagName === 'AREA')) {
            var reason = anchorBlockReason(this, { via: 'prototype', isTrusted: false });
            if (reason) {
              reportBlocked(this.tagName === 'AREA' ? 'area' : 'link',
                hrefOf(this), effectiveTarget(this).target,
                'programmatic anchor click — ' + reason);
              return undefined;
            }
          }
        } catch (e) {}
        return nativeElClick.apply(this, arguments);
      };
    }
  } catch (e) {}

  try {
    var HF = window.HTMLFormElement || (typeof HTMLFormElement !== 'undefined' ? HTMLFormElement : null);
    if (HF && HF.prototype && typeof HF.prototype.submit === 'function') {
      var nativeFormSubmit = HF.prototype.submit;
      HF.prototype.submit = function () {
        try {
          var reason = formBlockReason(this, false);
          if (reason) {
            reportBlocked('form', this.action || '', effectiveTarget(this).target,
              'form.submit() (no submit event) — ' + reason);
            return undefined;
          }
        } catch (e) {}
        return nativeFormSubmit.apply(this, arguments);
      };
    }
  } catch (e) {}

  try {
    var ET = window.EventTarget || (typeof EventTarget !== 'undefined' ? EventTarget : null);
    if (ET && ET.prototype && typeof ET.prototype.dispatchEvent === 'function') {
      var nativeDispatch = ET.prototype.dispatchEvent;
      ET.prototype.dispatchEvent = function (ev) {
        try {
          if (this && (this.tagName === 'A' || this.tagName === 'AREA') && ev && ev.type === 'click') {
            var reason = anchorBlockReason(this, { via: 'dispatch', isTrusted: false });
            if (reason) {
              reportBlocked(this.tagName === 'AREA' ? 'area' : 'link',
                hrefOf(this), effectiveTarget(this).target,
                'synthetic dispatched click — ' + reason);
              return false;
            }
          }
        } catch (e) {}
        return nativeDispatch.apply(this, arguments);
      };
    }
  } catch (e) {}

  /* ---------------- frames: replication + synchronous defence ---------------- */
  function rememberFrame(win) {
    if (!win || win === window) return;
    for (var i = 0; i < knownFrames.length; i++) if (knownFrames[i] === win) return;
    knownFrames.push(win);
    if (knownFrames.length > 40) knownFrames.shift();
  }
  function replicateInto(win) {
    try {
      if (!win || win === window || win.__opbHooked || win.__opbReplicaTried) return;
      var doc = win.document;
      if (!doc || !doc.documentElement || !doc.createElement) return;
      win.__opbReplicaTried = true;
      var s = doc.createElement('script');
      s.textContent = INSTALLER_SRC;
      (doc.head || doc.documentElement).appendChild(s);
      if (s.remove) s.remove();
    } catch (e) {}
  }
  function patchFrameWindow(win) {
    if (!win || win === window) return;
    rememberFrame(win);
    installOpenOn(win, 'iframe');
    replicateInto(win);
  }
  function patchFrameEl(el) {
    if (!el) return;
    try { if (el.contentWindow) patchFrameWindow(el.contentWindow); } catch (e) {}
    try {
      if (typeof el.addEventListener === 'function') {
        el.addEventListener('load', function () {
          try { if (el.contentWindow) patchFrameWindow(el.contentWindow); } catch (e) {}
        });
      }
    } catch (e) {}
  }
  function patchSubtree(node) {
    if (!node) return;
    try {
      if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') patchFrameEl(node);
      if (typeof node.querySelectorAll === 'function') {
        var inner = node.querySelectorAll('iframe, frame');
        for (var i = 0; i < inner.length; i++) patchFrameEl(inner[i]);
      }
    } catch (e) {}
  }
  function scanFrames() {
    var frames;
    try { frames = document.querySelectorAll('iframe, frame'); } catch (e) { return; }
    if (!frames) return;
    for (var i = 0; i < frames.length; i++) patchFrameEl(frames[i]);
  }

  // Synchronous: wrap the frame's open at creation, before any
  // site script can grab the pristine function in the same task.
  try {
    if (typeof document.createElement === 'function') {
      var nativeCreateElement = document.createElement;
      document.createElement = function (tag) {
        var el = nativeCreateElement.apply(document, arguments);
        try {
          var t = String(tag || '').toLowerCase();
          if (t === 'iframe' || t === 'frame') patchFrameEl(el);
        } catch (e) {}
        return el;
      };
    }
  } catch (e) {}

  // Synchronous: same defence at insertion time (covers frames
  // built by parsers/frameworks that bypass createElement hooks).
  try {
    var NP = window.Node || (typeof Node !== 'undefined' ? Node : null);
    if (NP && NP.prototype) {
      ['appendChild', 'insertBefore'].forEach(function (name) {
        var native = NP.prototype[name];
        if (typeof native !== 'function') return;
        NP.prototype[name] = function () {
          var result = native.apply(this, arguments);
          try { patchSubtree(arguments[0]); } catch (e) {}
          return result;
        };
      });
    }
    var EP = window.Element || (typeof Element !== 'undefined' ? Element : null);
    if (EP && EP.prototype) {
      ['append', 'prepend'].forEach(function (name) {
        var native = EP.prototype[name];
        if (typeof native !== 'function') return;
        EP.prototype[name] = function () {
          var result = native.apply(this, arguments);
          try { for (var i = 0; i < arguments.length; i++) patchSubtree(arguments[i]); } catch (e) {}
          return result;
        };
      });
    }
  } catch (e) {}

  try {
    if (typeof MutationObserver === 'function' && document.documentElement) {
      var mo = new MutationObserver(function () { scanFrames(); });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  } catch (e) {}
  try { setInterval(scanFrames, 750); } catch (e) {}
  scanFrames();

  /* ---------------- config / open requests ---------------- */
  function sendConfigTo(win) {
    try {
      win.postMessage({
        __opb: true, from: 'content', type: 'config',
        mode: config.mode, allowSite: config.allowSite,
        scrollUnlock: config.scrollUnlock,
      }, '*');
    } catch (e) {}
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__opb !== true) return;
    // A replicated child frame asking for config: only the top
    // hook answers, relaying the config it holds.
    if (d.from === 'frame-realm' && d.type === 'need-config') {
      try { if (window.top === window && e.source) sendConfigTo(e.source); } catch (err) {}
      return;
    }
    if (d.from !== 'content') return;
    if (e.source !== window && !(window.top && e.source === window.top)) return;
    if (d.type === 'config') {
      if (d.mode === 'smart' || d.mode === 'strict') config.mode = d.mode;
      config.allowSite = !!d.allowSite;
      if (d.scrollUnlock === 'auto' || d.scrollUnlock === 'always' || d.scrollUnlock === 'off') {
        config.scrollUnlock = d.scrollUnlock;
      }
      // Keep replicated frames in step.
      for (var i = 0; i < knownFrames.length; i++) sendConfigTo(knownFrames[i]);
    } else if (d.type === 'open-now') {
      allowNext = { url: resolve(d.url), expires: Date.now() + 5000 };
      try { window.open(d.url, '_blank'); } catch (err) {}
    }
  });

  post({ type: 'need-config' });
  post({ type: 'hook-ready' });
}
(opbInstaller)();
