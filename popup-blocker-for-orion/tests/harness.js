// Harness for orion-popup-blocker — page-hook + background. Not shipped.
'use strict';
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const hookSrc = fs.readFileSync(__dirname + '/../page-hook.js', 'utf8');
const bgSrc = fs.readFileSync(__dirname + '/../background.js', 'utf8');
const updSrc = fs.readFileSync(__dirname + '/../update-check.js', 'utf8');
const coreSrc = fs.readFileSync(__dirname + '/../opb-core.js', 'utf8');
const Core = require('../opb-core.js');

function makeHookEnv() {
  const posted = [];
  const nativeCalls = [];
  const docListeners = {};
  const winListeners = {};
  const intervals = [];
  function FakeHTMLElement() {}
  FakeHTMLElement.prototype.click = function () { this.__nativeClicks = (this.__nativeClicks || 0) + 1; };
  function FakeForm() {}
  FakeForm.prototype.submit = function () { this.__nativeSubmits = (this.__nativeSubmits || 0) + 1; };
  function FakeEventTarget() {}
  FakeEventTarget.prototype.dispatchEvent = function () { this.__nativeDispatches = (this.__nativeDispatches || 0) + 1; return true; };
  const env = { iframes: [] };
  const windowStub = {
    location: { href: 'https://example.com/page' },
    navigator: {},
    innerWidth: 1000, innerHeight: 800,
    HTMLElement: FakeHTMLElement, HTMLFormElement: FakeForm, EventTarget: FakeEventTarget,
    open: function (url, target) { nativeCalls.push([url, target]); return { native: true, url }; },
    postMessage: function (msg) { posted.push(msg); },
    addEventListener: function (t, fn) { (winListeners[t] ||= []).push(fn); },
  };
  const documentStub = {
    addEventListener: function (t, fn) { (docListeners[t] ||= []).push(fn); },
    querySelectorAll: function () { return env.iframes; },
    querySelector: function (sel) { return String(sel).includes('base') ? (env.baseEl || null) : null; },
    createElement: function (tag) {
      const el = {
        tagName: String(tag).toUpperCase(), style: {},
        addEventListener: function () {}, remove: function () {},
        appendChild: function (c) { return c; },
      };
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        el.contentWindow = { open: function (u) { env.createdNative.push(u); return { native: true }; } };
        env.createdFrames.push(el);
      }
      return el;
    },
  };
  env.baseEl = null;
  env.createdFrames = [];
  env.createdNative = [];
  const sandbox = {
    console, URL, Date, Proxy,
    window: windowStub,
    document: documentStub,
    HTMLElement: FakeHTMLElement, HTMLFormElement: FakeForm, EventTarget: FakeEventTarget,
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
  };
  env.FakeHTMLElement = FakeHTMLElement;
  env.FakeForm = FakeForm;
  env.FakeEventTarget = FakeEventTarget;
  env.intervals = intervals;
  vm.createContext(sandbox);
  vm.runInContext(hookSrc, sandbox);
  const sendConfig = (mode, allowSite) => {
    winListeners.message.forEach((fn) => fn({
      source: windowStub,
      data: { __opb: true, from: 'content', type: 'config', mode, allowSite },
    }));
  };
  // v1.3: a "gesture" means a pointerdown on an interactive
  // element (button). Text clicks are simulated separately.
  const gesture = () => { (docListeners.pointerdown || []).forEach((fn) => fn({ target: { tagName: 'BUTTON' } })); };
  const textGesture = () => { (docListeners.pointerdown || []).forEach((fn) => fn({ target: { tagName: 'P' } })); };
  const blocked = () => posted.filter((m) => m.type === 'blocked');
  return { windowStub, docListeners, winListeners, posted, nativeCalls, sendConfig, gesture, textGesture, blocked,
           intervals, iframes: env.iframes, FakeHTMLElement, FakeForm, FakeEventTarget,
           setIframes(f) { env.iframes = f; },
           setBase(el) { env.baseEl = el; },
           createdFrames: env.createdFrames, createdNative: env.createdNative,
           documentStub };
}

function protoAnchor(env, href, rect) {
  // Chain HTMLElement.prototype -> EventTarget.prototype so the
  // anchor sees both .click and .dispatchEvent, like a real anchor.
  Object.setPrototypeOf(env.FakeHTMLElement.prototype, env.FakeEventTarget.prototype);
  const a = Object.create(env.FakeHTMLElement.prototype);
  a.tagName = 'A';
  a.href = href;
  a.getAttribute = (k) => (k === 'target' ? '_blank' : href);
  if (rect) a.getBoundingClientRect = () => rect;
  return a;
}

function clickEv(anchor, isTrusted) {
  return {
    target: { closest: () => anchor },
    isTrusted,
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
    stopImmediatePropagation() { this.stopped = true; },
  };
}
const blankAnchor = {
  tagName: 'A', href: 'https://ads.example.com/pop',
  getAttribute(k) { return k === 'target' ? '_blank' : this.href; },
};

(async () => {
  // 1. Strict (default): window.open blocked, returns null, reported + resolved
  {
    const env = makeHookEnv();
    const ret = env.windowStub.open('https://ads.example.com/x?y=1', '_blank');
    assert.strictEqual(ret, null);
    assert.strictEqual(env.nativeCalls.length, 0);
    assert.strictEqual(env.blocked().length, 1);
    assert.strictEqual(env.blocked()[0].entry.url, 'https://ads.example.com/x?y=1');
    assert.strictEqual(env.blocked()[0].entry.kind, 'window.open');
    console.log('PASS 1 strict window.open blocked + reported');
  }

  // 2. Relative URL resolved against the page
  {
    const env = makeHookEnv();
    env.windowStub.open('/promo', '_blank');
    assert.strictEqual(env.blocked()[0].entry.url, 'https://example.com/promo');
    console.log('PASS 2 relative popup URL resolved');
  }

  // 3. Smart + real gesture -> allowed through native open
  {
    const env = makeHookEnv();
    env.sendConfig('smart', false);
    env.gesture();
    const ret = env.windowStub.open('https://ok.example.com/', '_blank');
    assert.ok(ret && ret.native);
    assert.strictEqual(env.nativeCalls.length, 1);
    assert.strictEqual(env.blocked().length, 0);
    console.log('PASS 3 smart allows gestured window.open');
  }

  // 4. Smart without gesture -> blocked
  {
    const env = makeHookEnv();
    env.sendConfig('smart', false);
    const ret = env.windowStub.open('https://ads.example.com/', '_blank');
    assert.strictEqual(ret, null);
    assert.strictEqual(env.blocked().length, 1);
    console.log('PASS 4 smart blocks ungestured window.open');
  }

  // 5. Allowlist wins even in strict
  {
    const env = makeHookEnv();
    env.sendConfig('strict', true);
    const ret = env.windowStub.open('https://bank.example.com/auth', '_blank');
    assert.ok(ret && ret.native);
    assert.strictEqual(env.blocked().length, 0);
    console.log('PASS 5 allowlisted site allowed in strict');
  }

  // 6. C strict: trusted _blank click blocked + swallowed
  {
    const env = makeHookEnv();
    const ev = clickEv(blankAnchor, true);
    env.docListeners.click.forEach((fn) => fn(ev));
    assert.strictEqual(ev.prevented, true);
    assert.strictEqual(env.blocked().length, 1);
    assert.strictEqual(env.blocked()[0].entry.kind, 'link');
    console.log('PASS 6 strict blocks trusted _blank click');
  }

  // 7. C smart: trusted _blank click allowed, synthetic blocked
  {
    const env = makeHookEnv();
    env.sendConfig('smart', false);
    const ev1 = clickEv(blankAnchor, true);
    env.docListeners.click.forEach((fn) => fn(ev1));
    assert.strictEqual(ev1.prevented, false);
    assert.strictEqual(env.blocked().length, 0);
    const ev2 = clickEv(blankAnchor, false);
    env.docListeners.click.forEach((fn) => fn(ev2));
    assert.strictEqual(ev2.prevented, true);
    assert.strictEqual(env.blocked().length, 1);
    console.log('PASS 7 smart: trusted _blank ok, synthetic blocked');
  }

  // 8. C strict: _blank form submit blocked
  {
    const env = makeHookEnv();
    const form = { action: 'https://ads.example.com/submit', getAttribute: (k) => (k === 'target' ? '_blank' : null) };
    const ev = { target: form, isTrusted: true, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
    env.docListeners.submit.forEach((fn) => fn(ev));
    assert.strictEqual(ev.prevented, true);
    assert.strictEqual(env.blocked()[0].entry.kind, 'form');
    console.log('PASS 8 strict blocks _blank form submit');
  }

  // 9. F: about:blank returns a fake window; navigation attempts update the entry
  {
    const env = makeHookEnv();
    const fake = env.windowStub.open('', '_blank');
    assert.ok(fake && typeof fake === 'object', 'fake handle returned');
    assert.strictEqual(env.blocked()[0].entry.pendingBlank, true);
    fake.location.href = 'https://evil.example.com/landing';
    const upd = env.posted.filter((m) => m.type === 'blocked-update');
    assert.strictEqual(upd.length, 1);
    assert.strictEqual(upd[0].url, 'https://evil.example.com/landing');
    fake.location = 'https://evil2.example.com/next';
    const upd2 = env.posted.filter((m) => m.type === 'blocked-update');
    assert.strictEqual(upd2.length, 2);
    assert.strictEqual(upd2[1].url, 'https://evil2.example.com/next');
    console.log('PASS 9 about:blank fake window captures navigation');
  }

  // 10. open-now from content opens via native exactly once
  {
    const env = makeHookEnv();
    env.winListeners.message.forEach((fn) => fn({
      source: env.windowStub,
      data: { __opb: true, from: 'content', type: 'open-now', url: 'https://wanted.example.com/' },
    }));
    assert.strictEqual(env.nativeCalls.length, 1);
    assert.strictEqual(env.nativeCalls[0][0], 'https://wanted.example.com/');
    assert.strictEqual(env.blocked().length, 0);
    console.log('PASS 10 open-now uses native opener, not re-blocked');
  }

  // 11. Messages not from content are ignored (no config hijack)
  {
    const env = makeHookEnv();
    env.winListeners.message.forEach((fn) => fn({
      source: env.windowStub,
      data: { __opb: true, type: 'config', mode: 'smart', allowSite: true }, // no from:'content'
    }));
    const ret = env.windowStub.open('https://ads.example.com/', '_blank');
    assert.strictEqual(ret, null, 'still strict');
    console.log('PASS 11 foreign config message ignored');
  }

  // 12. Background: tabs.create for http, refuse javascript:
  {
    const created = [];
    let listener = null;
    const sandbox = {
      console, URL,
      browser: {
        runtime: { onMessage: { addListener(fn) { listener = fn; } } },
        tabs: { create: (o) => { created.push(o); return Promise.resolve({ id: 1 }); } },
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(bgSrc, sandbox);
    assert.ok(listener, 'bg listener registered');
    const ok = await listener({ type: 'opb-open-tab', url: 'https://ok.example.com/' }, {}, null);
    assert.ok(ok && ok.ok === true, 'tabs.create reported ok');
    assert.strictEqual(created.length, 1);
    let resp = null;
    await listener({ type: 'opb-open-tab', url: 'javascript:alert(1)' }, {}, (r) => { resp = r; });
    assert.ok(resp && resp.ok === false);
    assert.strictEqual(created.length, 1, 'javascript: never opened');
    console.log('PASS 12 background opens http tab, refuses javascript:');
  }

  // 13. v1.1: detached anchor .click() blocked in strict (no document event ever fires)
  {
    const env = makeHookEnv();
    const a = protoAnchor(env, 'https://ads.example.com/detached');
    a.click();
    assert.strictEqual(a.__nativeClicks || 0, 0, 'native click not called');
    assert.strictEqual(env.blocked().length, 1);
    assert.ok(env.blocked()[0].entry.note.includes('programmatic'), env.blocked()[0].entry.note);
    console.log('PASS 13 detached anchor .click() blocked (strict)');
  }

  // 14. v1.1: prototype .click() — smart+gesture allowed, smart without blocked
  {
    const env = makeHookEnv();
    env.sendConfig('smart', false);
    const a1 = protoAnchor(env, 'https://ads.example.com/1');
    a1.click();
    assert.strictEqual(a1.__nativeClicks || 0, 0);
    assert.strictEqual(env.blocked().length, 1);
    env.gesture();
    const a2 = protoAnchor(env, 'https://ok.example.com/2');
    a2.click();
    assert.strictEqual(a2.__nativeClicks, 1, 'gestured prototype click passes in smart');
    assert.strictEqual(env.blocked().length, 1);
    console.log('PASS 14 prototype .click() follows smart gesture rule');
  }

  // 15. v1.1: form.submit() (no submit event) blocked in strict, _self passes
  {
    const env = makeHookEnv();
    const form = Object.create(env.FakeForm.prototype);
    form.action = 'https://ads.example.com/post';
    form.getAttribute = (k) => (k === 'target' ? '_blank' : null);
    form.submit();
    assert.strictEqual(form.__nativeSubmits || 0, 0);
    assert.strictEqual(env.blocked().length, 1);
    assert.ok(env.blocked()[0].entry.note.includes('form.submit()'));
    const form2 = Object.create(env.FakeForm.prototype);
    form2.action = 'https://example.com/search';
    form2.getAttribute = () => '_self';
    form2.submit();
    assert.strictEqual(form2.__nativeSubmits, 1);
    console.log('PASS 15 form.submit() blocked for _blank, _self passes');
  }

  // 16. v1.1: synthetic dispatchEvent click on an anchor blocked in strict
  {
    const env = makeHookEnv();
    const a = protoAnchor(env, 'https://ads.example.com/synth');
    const ret = a.dispatchEvent({ type: 'click' });
    assert.strictEqual(ret, false);
    assert.strictEqual(a.__nativeDispatches || 0, 0);
    assert.strictEqual(env.blocked().length, 1);
    assert.ok(env.blocked()[0].entry.note.includes('synthetic'));
    console.log('PASS 16 dispatched synthetic anchor click blocked');
  }

  // 17. v1.1: href swapped between pointerdown and click blocked even in Smart
  {
    const env = makeHookEnv();
    env.sendConfig('smart', false);
    const a = protoAnchor(env, 'https://example.com/watch-real');
    const target = { closest: () => a };
    env.docListeners.pointerdown.forEach((fn) => fn({ target }));
    a.href = 'https://ads.example.com/swapped';
    const ev = clickEv(a, true);
    ev.target = target;
    env.docListeners.click.forEach((fn) => fn(ev));
    assert.strictEqual(ev.prevented, true);
    assert.strictEqual(env.blocked().length, 1);
    assert.ok(env.blocked()[0].entry.note.includes('swapped'), env.blocked()[0].entry.note);
    assert.strictEqual(env.blocked()[0].entry.url, 'https://ads.example.com/swapped');
    console.log('PASS 17 href-swap blocked in smart mode');
  }

  // 18. v1.1: full-screen overlay _blank anchor blocked even in Smart (click-anywhere popunder)
  {
    const env = makeHookEnv();
    env.sendConfig('smart', false);
    const a = protoAnchor(env, 'https://ads.example.com/overlay', { width: 1000, height: 800 });
    const ev = clickEv(a, true);
    ev.target = { closest: () => a };
    env.docListeners.click.forEach((fn) => fn(ev));
    assert.strictEqual(ev.prevented, true);
    assert.strictEqual(env.blocked().length, 1);
    assert.ok(env.blocked()[0].entry.note.includes('overlay'), env.blocked()[0].entry.note);
    console.log('PASS 18 overlay popunder link blocked in smart mode');
  }

  // 19. v1.1: iframe patcher wraps a fresh frame's pristine window.open
  {
    const env = makeHookEnv();
    const childNative = [];
    const childWin = { open: function (u) { childNative.push(u); return { native: true }; } };
    env.setIframes([{ contentWindow: childWin }]);
    env.intervals.forEach((fn) => fn()); // run scanners / re-asserts
    const ret = childWin.open('https://ads.example.com/from-frame', '_blank');
    assert.strictEqual(ret, null);
    assert.strictEqual(childNative.length, 0);
    assert.strictEqual(env.blocked().length, 1);
    assert.strictEqual(env.blocked()[0].entry.kind, 'window.open (iframe)');
    console.log('PASS 19 iframe pristine window.open patched + blocked');
  }

  // 20. Content script loads clean at document_start with no extension APIs
  {
    const contentSrc = fs.readFileSync(__dirname + '/../content.js', 'utf8');
    const el = () => ({
      style: {}, classList: { toggle() {}, add() {}, remove() {} },
      addEventListener() {}, appendChild(c) { return c; }, remove() {},
      set textContent(v) {}, get textContent() { return ''; },
    });
    const winStub = {
      location: { hostname: 'example.com', href: 'https://example.com/' },
      addEventListener() {},
      postMessage() {},
    };
    winStub.top = winStub;
    const sandbox = {
      console, URL, Promise,
      window: winStub,
      document: {
        head: el(), documentElement: el(), body: null,
        createElement: () => el(),
        addEventListener() {},
      },
      localStorage: { getItem: () => null, setItem() {} },
      setTimeout: () => 0, clearTimeout: () => {},
    };
    vm.createContext(sandbox);
    vm.runInContext(coreSrc, sandbox);
    vm.runInContext(contentSrc, sandbox);
    await new Promise((r) => setTimeout(r, 10));
    console.log('PASS 20 content script loads at document_start');
  }

  // 21. v1.2.0 update checker: compareVersions
  {
    const UC = require(__dirname + '/../update-check.js');
    assert.strictEqual(UC.compareVersions('1.2.0', '1.2.0'), 0);
    assert.strictEqual(UC.compareVersions('1.10.0', '1.9.9'), 1);
    assert.strictEqual(UC.compareVersions('1.2', '1.2.1'), -1);
    assert.strictEqual(UC.compareVersions('2.0.0', '1.99.99'), 1);
    assert.strictEqual(UC.compareVersions('1.0.0', '1.0'), 0);
    assert.strictEqual(UC.compareVersions('0.9.9', '1.0.0'), -1);
    console.log('PASS 21 update compareVersions');
  }

  // 22. v1.2.0 update checker: pickUpdate (Firefox shape + simple shape)
  {
    const UC = require(__dirname + '/../update-check.js');
    const feed = { addons: {
      'orion-popup-blocker@local': { updates: [
        { version: '1.1.5', update_link: 'https://x/115.xpi' },
        { version: '1.3.0', update_link: 'https://x/130.xpi' },
        { version: '1.2.5', update_link: 'https://x/125.xpi' },
      ] },
      'other@local': { updates: [{ version: '9.9.9', update_link: 'https://x/999.xpi' }] },
    } };
    const picked = UC.pickUpdate(feed, 'orion-popup-blocker@local', '1.2.0');
    assert.strictEqual(picked.version, '1.3.0');
    assert.strictEqual(picked.update_link, 'https://x/130.xpi');
    assert.strictEqual(UC.pickUpdate(feed, 'orion-popup-blocker@local', '1.3.0'), null);
    assert.strictEqual(UC.pickUpdate(feed, 'missing@local', '1.0.0'), null);
    const simple = UC.pickUpdate({ version: '1.4.0', update_link: 'https://x/140.xpi' }, 'orion-popup-blocker@local', '1.2.0');
    assert.strictEqual(simple.version, '1.4.0');
    assert.strictEqual(UC.pickUpdate({ version: '1.4.0' }, 'orion-popup-blocker@local', '1.4.0'), null);
    assert.strictEqual(UC.pickUpdate(null, 'orion-popup-blocker@local', '1.2.0'), null);
    assert.strictEqual(UC.pickUpdate({}, 'orion-popup-blocker@local', '1.2.0'), null);
    console.log('PASS 22 update pickUpdate picks highest newer only');
  }

  // 23. v1.2.0 update checker: checkNow flow — update, throttle, error preserves
  {
    const store = {};
    let fetchCount = 0;
    let failFetch = false;
    const feedJson = { addons: { 'orion-popup-blocker@local': { updates: [
      { version: '1.3.0', update_link: 'https://x/130.xpi' } ] } } };
    const sandbox = {
      console, Date, Promise, JSON,
      browser: {
        runtime: {},
        storage: { local: {
          get: (keys) => Promise.resolve(Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]]))),
          set: (obj) => { Object.assign(store, obj); return Promise.resolve(); },
        } },
      },
      fetch: () => {
        fetchCount++;
        if (failFetch) return Promise.reject(new Error('network-down'));
        return Promise.resolve({ status: 200, json: () => Promise.resolve(feedJson) });
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(updSrc, sandbox);
    const UC = sandbox.OrionUpdateCheck;
    assert.ok(UC && UC.checkNow, 'checker exposed in extension context');
    const r1 = await UC.checkNow(false);
    assert.strictEqual(r1.state, 'update');
    assert.strictEqual(r1.version, '1.3.0');
    assert.strictEqual(store.upd_available.version, '1.3.0');
    assert.strictEqual(fetchCount, 1);
    const r2 = await UC.checkNow(false);
    assert.strictEqual(r2.throttled, true, 'auto check throttled within 12h');
    assert.strictEqual(fetchCount, 1, 'throttled check does not refetch');
    failFetch = true;
    const r3 = await UC.checkNow(true);
    assert.strictEqual(r3.state, 'error');
    assert.strictEqual(store.upd_available.version, '1.3.0', 'error never clears a found update');

    // Fresh env, dead feed: honest error, throttle stamped, no false "current"
    const store2 = {};
    const sandbox2 = {
      console, Date, Promise, JSON,
      browser: {
        runtime: {},
        storage: { local: {
          get: (keys) => Promise.resolve(Object.fromEntries(keys.filter((k) => k in store2).map((k) => [k, store2[k]]))),
          set: (obj) => { Object.assign(store2, obj); return Promise.resolve(); },
        } },
      },
      fetch: () => Promise.resolve({ status: 404, json: () => Promise.resolve({}) }),
    };
    vm.createContext(sandbox2);
    vm.runInContext(updSrc, sandbox2);
    const r4 = await sandbox2.OrionUpdateCheck.checkNow(false);
    assert.strictEqual(r4.state, 'error', '404 feed is an error, not "up to date"');
    assert.ok(typeof store2.upd_last_check === 'number' && store2.upd_last_check > 0, 'auto error stamps throttle');
    assert.ok(!store2.upd_available, 'no phantom update stored');
    console.log('PASS 23 update checkNow update/throttle/error flow');
  }

  // 24. v1.2.0: background startup runs the throttled check when the
  // checker is loaded before it; content script still loads clean
  // with the checker loaded first and no fetch available.
  {
    const store = {};
    let listener = null;
    const feedJson = { addons: { 'orion-popup-blocker@local': { updates: [
      { version: '1.3.0', update_link: 'https://x/130.xpi' } ] } } };
    const sandbox = {
      console, URL, Date, Promise, JSON,
      browser: {
        runtime: { onMessage: { addListener(fn) { listener = fn; } } },
        tabs: { create: () => Promise.resolve({ id: 1 }) },
        storage: { local: {
          get: (keys) => Promise.resolve(Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]]))),
          set: (obj) => { Object.assign(store, obj); return Promise.resolve(); },
        } },
      },
      fetch: () => Promise.resolve({ status: 200, json: () => Promise.resolve(feedJson) }),
    };
    vm.createContext(sandbox);
    vm.runInContext(updSrc, sandbox);
    vm.runInContext(bgSrc, sandbox);
    assert.ok(listener, 'bg listener still registered with checker loaded');
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(store.upd_available && store.upd_available.version === '1.3.0',
      'background startup auto-check stored the update');

    const contentSrc = fs.readFileSync(__dirname + '/../content.js', 'utf8');
    const el = () => ({
      style: {}, classList: { toggle() {}, add() {}, remove() {} },
      addEventListener() {}, appendChild(c) { return c; }, remove() {},
      set textContent(v) {}, get textContent() { return ''; },
    });
    const winStub = {
      location: { hostname: 'example.com', href: 'https://example.com/' },
      addEventListener() {},
      postMessage() {},
    };
    winStub.top = winStub;
    const csandbox = {
      console, URL, Promise,
      window: winStub,
      document: {
        head: el(), documentElement: el(), body: null,
        createElement: () => el(),
        addEventListener() {},
      },
      localStorage: { getItem: () => null, setItem() {} },
      setTimeout: () => 0, clearTimeout: () => {},
    };
    vm.createContext(csandbox);
    vm.runInContext(updSrc, csandbox);
    vm.runInContext(coreSrc, csandbox);
    vm.runInContext(contentSrc, csandbox);
    await new Promise((r) => setTimeout(r, 20));
    console.log('PASS 24 background startup check + content loads with checker');
  }

  // 25. v1.3 gesture scoping: Smart + click on plain text -> window.open blocked (atlantic.bz pattern)
  {
    const env = makeHookEnv();
    env.sendConfig('smart', false);
    env.textGesture();
    const ret = env.windowStub.open('https://zyphylo.example.com/quill.html', '_blank');
    assert.strictEqual(ret, null);
    assert.strictEqual(env.blocked().length, 1);
    assert.ok(env.blocked()[0].entry.note.includes('non-interactive'), env.blocked()[0].entry.note);
    // and a click on a button still allows it in Smart
    env.gesture();
    const ret2 = env.windowStub.open('https://ok.example.com/', '_blank');
    assert.ok(ret2 && ret2.native);
    console.log('PASS 25 smart gesture scoping: text click blocked, button click allowed');
  }

  // 26. v1.3 <base target=_blank>: targetless anchor blocked in BOTH modes
  {
    const env = makeHookEnv();
    env.setBase({ getAttribute: (k) => (k === 'target' ? '_blank' : null) });
    const a = {
      tagName: 'A', href: 'https://example.com/normal-link',
      getAttribute: (k) => (k === 'target' ? null : 'https://example.com/normal-link'),
    };
    const ev = clickEv(a, true);
    ev.target = { closest: () => a };
    env.docListeners.click.forEach((fn) => fn(ev));
    assert.strictEqual(ev.prevented, true, 'strict blocks base-target link');
    assert.ok(env.blocked()[0].entry.note.includes('<base target>'));
    const env2 = makeHookEnv();
    env2.setBase({ getAttribute: (k) => (k === 'target' ? '_blank' : null) });
    env2.sendConfig('smart', false);
    const ev2 = clickEv(a, true);
    ev2.target = { closest: () => a };
    env2.docListeners.click.forEach((fn) => fn(ev2));
    assert.strictEqual(ev2.prevented, true, 'smart also blocks base-target link');
    console.log('PASS 26 <base target> popup blocked in strict and smart');
  }

  // 27. v1.3 <area> click blocked in strict
  {
    const env = makeHookEnv();
    const area = {
      tagName: 'AREA', href: 'https://ads.example.com/map',
      getAttribute: (k) => (k === 'target' ? '_blank' : 'https://ads.example.com/map'),
    };
    const ev = clickEv(area, true);
    ev.target = { closest: () => area };
    env.docListeners.click.forEach((fn) => fn(ev));
    assert.strictEqual(ev.prevented, true);
    assert.strictEqual(env.blocked()[0].entry.kind, 'area');
    console.log('PASS 27 image-map <area> popup blocked');
  }

  // 28. v1.3 synchronous frame defence: createElement('iframe') is wrapped immediately
  {
    const env = makeHookEnv();
    const el = env.documentStub.createElement('iframe');
    assert.ok(el.contentWindow, 'frame has a window');
    const ret = el.contentWindow.open('https://ads.example.com/instant', '_blank');
    assert.strictEqual(ret, null, 'pristine grab at creation time is already wrapped');
    assert.strictEqual(env.createdNative.length, 0);
    assert.strictEqual(env.blocked()[0].entry.kind, 'window.open (iframe)');
    console.log('PASS 28 createElement iframe wrapped synchronously');
  }

  // 29. v1.3 self-replication: scanner injects the installer into an accessible frame document
  {
    const env = makeHookEnv();
    const injected = [];
    const childDoc = {
      documentElement: {},
      head: { appendChild(s) { injected.push(s.textContent || ''); return s; } },
      createElement: () => ({ style: {}, remove() {} }),
    };
    const childWin = {
      open: function () { return { native: true }; },
      document: childDoc,
    };
    env.setIframes([{ contentWindow: childWin, addEventListener() {} }]);
    env.intervals.forEach((fn) => fn());
    assert.strictEqual(injected.length, 1, 'installer script injected into frame');
    assert.ok(injected[0].includes('opbInstaller'), 'injected source is the installer');
    console.log('PASS 29 hook self-replicates into accessible frame documents');
  }

  // 30. v1.3 redirect shield: blocked host cancelled, allow-nav + same-host pass
  {
    let wrListener = null;
    const msgListeners = [];
    const sandbox = {
      console, URL,
      browser: {
        runtime: { onMessage: { addListener(fn) { msgListeners.push(fn); } } },
        tabs: {
          create: () => Promise.resolve({ id: 9 }),
          sendMessage: () => Promise.resolve(),
          onRemoved: { addListener() {} },
        },
        webRequest: { onBeforeRequest: { addListener(fn) { wrListener = fn; } } },
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(bgSrc, sandbox);
    assert.ok(wrListener, 'webRequest listener registered');
    const sender = { tab: { id: 7, url: 'https://stream.example.com/watch' } };
    msgListeners.forEach((fn) => fn({ type: 'opb-blocked-note', host: 'zyphylo.example.com' }, sender, null));
    const cancelled = wrListener({ type: 'main_frame', method: 'GET', tabId: 7, url: 'https://zyphylo.example.com/quill.html' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(cancelled)), { cancel: true });
    const other = wrListener({ type: 'main_frame', method: 'GET', tabId: 7, url: 'https://discord.example.com/invite' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(other)), {});
    msgListeners.forEach((fn) => fn({ type: 'opb-allow-nav', url: 'https://zyphylo.example.com/quill.html' }, sender, null));
    const allowed = wrListener({ type: 'main_frame', method: 'GET', tabId: 7, url: 'https://zyphylo.example.com/quill.html' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(allowed)), {}, 'user-intended URL passes once');
    const sameHost = wrListener({ type: 'main_frame', method: 'GET', tabId: 7, url: 'https://stream.example.com/other-page' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sameHost)), {});
    console.log('PASS 30 redirect shield cancels blocked-host nav, honors allow + page host');
  }

  // 31. v1.3 nav-intent: genuine same-tab link click is reported by the hook
  {
    const env = makeHookEnv();
    const a = {
      tagName: 'A', href: 'https://other.example.com/page',
      getAttribute: (k) => (k === 'target' ? null : 'https://other.example.com/page'),
    };
    const ev = clickEv(a, true);
    ev.target = { closest: () => a };
    env.docListeners.click.forEach((fn) => fn(ev));
    assert.strictEqual(ev.prevented, false);
    const intents = env.posted.filter((m) => m.type === 'nav-intent');
    assert.strictEqual(intents.length, 1);
    assert.strictEqual(intents[0].url, 'https://other.example.com/page');
    console.log('PASS 31 same-tab link click posts nav-intent');
  }

  // 32. v1.4 core: settings normalize + legacy migration + sanitization
  {
    const migrated = Core.normalizeSettings(null, { opb_mode: 'smart', opb_allowlist: ['a.com', 'a.com', 42] });
    assert.strictEqual(migrated.mode, 'smart');
    assert.deepStrictEqual(migrated.allowlist, ['a.com']);
    const clean = Core.normalizeSettings(
      { mode: 'bogus', allowlist: 'nope', siteModes: { 'x.com': 'smart', 'y.com': 'bogus' },
        tempAllow: { 'z.com': 123, 'w.com': 'NaN-ish' }, seenFirstBlock: 1 }, null);
    assert.strictEqual(clean.mode, 'strict');
    assert.deepStrictEqual(clean.siteModes, { 'x.com': 'smart' });
    assert.deepStrictEqual(clean.tempAllow, { 'z.com': 123 });
    assert.strictEqual(clean.seenFirstBlock, true);
    console.log('PASS 32 core settings normalize/migrate/sanitize');
  }

  // 33. v1.4 core: effective mode override + site state precedence
  {
    const now = 1000000;
    const s = Core.normalizeSettings({
      mode: 'strict', allowlist: ['ok.com'],
      siteModes: { 'smart.com': 'smart' }, tempAllow: { 'temp.com': now + 60000 },
    }, null);
    assert.strictEqual(Core.effectiveMode(s, 'smart.com'), 'smart');
    assert.strictEqual(Core.effectiveMode(s, 'other.com'), 'strict');
    assert.strictEqual(Core.siteState(s, 'ok.com', now).via, 'allowlist');
    assert.strictEqual(Core.siteState(s, 'temp.com', now).via, 'temp');
    assert.strictEqual(Core.siteState(s, 'temp.com', now + 61000).allowed, false, 'temp grant expires');
    assert.strictEqual(Core.siteState(s, 'nope.com', now).allowed, false);
    console.log('PASS 33 core effective mode + allow precedence + temp expiry');
  }

  // 34. v1.4 core: grant/revoke/prune/next-expiry
  {
    const now = 5000000;
    const s = Core.defaultSettings();
    const exp = Core.grantTemp(s, 'a.com', now);
    assert.strictEqual(exp, now + 10 * 60 * 1000);
    Core.grantTemp(s, 'b.com', now - 11 * 60 * 1000);
    assert.strictEqual(Core.nextTempExpiry(s, now), exp);
    assert.strictEqual(Core.pruneTemp(s, now), true, 'expired grant pruned');
    assert.strictEqual(s.tempAllow['b.com'], undefined);
    assert.strictEqual(Core.revokeTemp(s, 'a.com'), true);
    assert.strictEqual(Core.nextTempExpiry(s, now), 0);
    assert.strictEqual(Core.countdownLabel(now + 9 * 60 * 1000 + 5000, now), '9:05');
    console.log('PASS 34 core timed grants lifecycle');
  }

  // 35. v1.4 core: grouping by host, newest group first
  {
    const entries = [
      { id: '1', url: 'https://ads.example.com/a', time: 100 },
      { id: '2', url: 'https://other.example.com/x', time: 300 },
      { id: '3', url: 'https://ads.example.com/b', time: 200 },
      { id: '4', url: 'about:blank', pendingBlank: true, time: 400 },
    ];
    const groups = Core.groupEntries(entries);
    assert.strictEqual(groups.length, 3);
    assert.strictEqual(groups[0].host, 'about:blank');
    assert.strictEqual(groups[1].host, 'other.example.com');
    assert.strictEqual(groups[2].host, 'ads.example.com');
    assert.strictEqual(groups[2].count, 2);
    assert.strictEqual(groups[2].newest.id, '3');
    assert.strictEqual(Core.monogram('www.zyphylo.com'), 'Z');
    console.log('PASS 35 core entry grouping');
  }

  // 36. v1.4 core: plain-language reasons + technical detail
  {
    assert.ok(Core.humanReason({ kind: 'window.open', note: 'popunder: opened from a click on a non-interactive element' }).includes('not on a link'));
    assert.ok(Core.humanReason({ kind: 'link', note: 'href swapped after mousedown' }).includes('changed its destination'));
    assert.ok(Core.humanReason({ kind: 'redirect', note: 'stopped by the redirect shield' }).includes('redirect'));
    assert.ok(Core.humanReason({ kind: 'link', note: 'popup forced by <base target>' }).includes('forces every link'));
    assert.strictEqual(
      Core.technicalReason({ kind: 'window.open (iframe)', note: 'x', frameHost: 'f.com' }),
      'window.open (iframe) · x · via iframe f.com');
    console.log('PASS 36 core human reasons');
  }

  // 37. v1.4 core: relative time
  {
    const now = 10000000;
    assert.strictEqual(Core.relativeTime(now - 5000, now), 'just now');
    assert.strictEqual(Core.relativeTime(now - 2 * 60000, now), '2m ago');
    assert.strictEqual(Core.relativeTime(now - 3 * 3600000, now), '3h ago');
    assert.strictEqual(Core.relativeTime(now - 2 * 86400000, now), '2d ago');
    console.log('PASS 37 core relative time');
  }

  // 38. v1.4 core: storm coalescing decisions
  {
    const base = { uiState: 'badge', userDismissed: true, knownHosts: { 'a.com': true }, recentCount: 1 };
    assert.strictEqual(Core.shouldExpandPill(base, 'a.com'), false, 'known host stays badge');
    assert.strictEqual(Core.shouldExpandPill(base, 'new.com'), true, 'new host re-expands');
    assert.strictEqual(Core.shouldExpandPill({ ...base, recentCount: 9 }, 'new.com'), false, 'storm never re-expands');
    assert.strictEqual(Core.shouldExpandPill({ ...base, userDismissed: false }, 'a.com'), true);
    assert.strictEqual(Core.shouldExpandPill({ ...base, uiState: 'panel' }, 'new.com'), false);
    console.log('PASS 38 core storm coalescing');
  }

  // 39. v1.4 core: history cap + stats + allowlist search
  {
    let hist = [];
    for (let i = 0; i < 250; i++) hist = Core.historyAppend(hist, { t: i, host: 'h' + (i % 3) + '.com', kind: 'window.open' });
    assert.strictEqual(hist.length, 200);
    const now = new Date(); now.setHours(12, 0, 0, 0);
    const t = now.getTime();
    const stats = Core.historyStats([
      { t: t - 3600000, host: 'a.com' }, { t: t - 7200000, host: 'a.com' },
      { t: t - 3 * 86400000, host: 'b.com' }, { t: t - 30 * 86400000, host: 'c.com' },
    ], t);
    assert.strictEqual(stats.today, 2);
    assert.strictEqual(stats.week, 3);
    assert.strictEqual(stats.topHosts[0].host, 'a.com');
    assert.deepStrictEqual(Core.searchAllowlist(['b.com', 'a.com', 'ads.com'], 'AD'), ['ads.com']);
    assert.deepStrictEqual(Core.searchAllowlist(['b.com', 'a.com'], ''), ['a.com', 'b.com']);
    console.log('PASS 39 core history stats + search');
  }

  // 40. v1.5 core: scroll-lock style detection
  {
    assert.strictEqual(Core.isLockStyle({ overflowY: 'hidden' }), true);
    assert.strictEqual(Core.isLockStyle({ overflow: 'clip' }), true);
    assert.strictEqual(Core.isLockStyle({ position: 'fixed', overflowY: 'visible' }), true);
    assert.strictEqual(Core.isLockStyle({ position: 'fixed', overflowY: 'auto' }), false);
    assert.strictEqual(Core.isLockStyle({ overflowY: 'visible', position: 'static' }), false);
    assert.strictEqual(Core.isLockStyle(null), false);
    console.log('PASS 40 core scroll-lock detection');
  }

  // 41. v1.5 core: unlock decision (auto/always/off, intent, modal grace)
  {
    const base = { mode: 'auto', offSite: false, lockPresent: true, pageTaller: true,
      msSinceLoad: 30000, msSinceInteractiveTap: null, scrollAttempts: 0 };
    assert.strictEqual(Core.shouldUnlock({ ...base, msSinceLoad: 2000 }), true, 'lock at load unlocks');
    assert.strictEqual(Core.shouldUnlock({ ...base, msSinceInteractiveTap: 500 }), false, 'fresh modal lock left alone');
    assert.strictEqual(Core.shouldUnlock({ ...base, msSinceInteractiveTap: 500, scrollAttempts: 2 }), true, 'scroll intent wins');
    assert.strictEqual(Core.shouldUnlock({ ...base, mode: 'always', msSinceInteractiveTap: 100 }), true);
    assert.strictEqual(Core.shouldUnlock({ ...base, mode: 'off', msSinceLoad: 0, scrollAttempts: 9 }), false);
    assert.strictEqual(Core.shouldUnlock({ ...base, offSite: true, msSinceLoad: 0 }), false);
    assert.strictEqual(Core.shouldUnlock({ ...base, pageTaller: false, msSinceLoad: 0 }), false, 'app shell left alone');
    assert.strictEqual(Core.shouldUnlock({ ...base, lockPresent: false }), false);
    const s = Core.normalizeSettings({ scrollUnlock: 'always', scrollOffSites: ['a.com', 'a.com', 7] }, null);
    assert.strictEqual(s.scrollUnlock, 'always');
    assert.deepStrictEqual(s.scrollOffSites, ['a.com']);
    assert.strictEqual(Core.normalizeSettings({}, null).scrollUnlock, 'auto', 'default auto');
    console.log('PASS 41 core unlock decision + settings');
  }

  // 42. v1.5 hook: root wheel/touchmove handlers forced passive, element ones untouched
  {
    const registrations = [];
    function FakeET() {}
    FakeET.prototype.addEventListener = function (type, fn, opts) {
      registrations.push({ target: this, type, opts });
    };
    FakeET.prototype.dispatchEvent = function () { return true; };
    function FakeHE() {}
    FakeHE.prototype.click = function () {};
    function FakeForm() {}
    FakeForm.prototype.submit = function () {};
    const docListeners = {};
    const windowStub = {
      location: { href: 'https://example.com/' }, navigator: {},
      innerWidth: 1000, innerHeight: 800,
      HTMLElement: FakeHE, HTMLFormElement: FakeForm, EventTarget: FakeET,
      open: function () { return null; },
      postMessage: function () {},
      addEventListener: function (t, fn) { (docListeners[t] ||= []).push(fn); },
    };
    const documentStub = {
      addEventListener: function () {},
      querySelectorAll: function () { return []; },
      querySelector: function () { return null; },
    };
    const sandbox = { console, URL, Date, Proxy, window: windowStub, document: documentStub,
      HTMLElement: FakeHE, HTMLFormElement: FakeForm, EventTarget: FakeET,
      setInterval: () => 1, clearInterval: () => {} };
    vm.createContext(sandbox);
    vm.runInContext(hookSrc, sandbox);
    const body = Object.create(FakeET.prototype); body.tagName = 'BODY';
    const div = Object.create(FakeET.prototype); div.tagName = 'DIV';
    body.addEventListener('touchmove', function () {}, { passive: false });
    div.addEventListener('touchmove', function () {}, { passive: false });
    body.addEventListener('click', function () {}, { passive: false });
    assert.strictEqual(registrations[0].opts.passive, true, 'body touchmove forced passive');
    assert.strictEqual(registrations[1].opts.passive, false, 'element handler untouched');
    assert.strictEqual(registrations[2].opts.passive, false, 'click untouched');
    console.log('PASS 42 hook forces root scroll handlers passive');
  }

  console.log('ALL 42 TESTS PASS');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
