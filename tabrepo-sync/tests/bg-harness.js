"use strict";
/* Background regression harness: loads common.js + background.js in a vm
   with a stubbed `browser` whose windows.getAll returns NULL tab entries
   (the Orion shape that crashed v1.0.0: "null is not an object (evaluating
   'a.index')"), then drives a full manual sync through the message API and
   checks the committed document. */
const vm = require("vm");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("ok -", name); }
  else { failed++; console.log("FAIL -", name); }
}

const store = {};
let msgListener = null;
let putBody = null;

const browserStub = {
  storage: { local: {
    get: async (k) => ({ [k]: store[k] }),
    set: async (obj) => { Object.assign(store, obj); }
  } },
  runtime: {
    getPlatformInfo: async () => ({ os: "mac", arch: "arm64" }),
    getBrowserInfo: async () => ({ name: "Firefox", version: "140.0" }),
    onMessage: { addListener: (fn) => { msgListener = fn; } },
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} }
  },
  alarms: { clear: async () => true, create: () => {}, onAlarm: { addListener: () => {} } },
  tabs: {
    onCreated: { addListener: () => {} }, onRemoved: { addListener: () => {} },
    onMoved: { addListener: () => {} }, onAttached: { addListener: () => {} },
    onDetached: { addListener: () => {} }, onUpdated: { addListener: () => {} },
    create: async () => ({}), update: async () => ({})
  },
  windows: {
    onCreated: { addListener: () => {} }, onRemoved: { addListener: () => {} },
    getAll: async () => ([
      { incognito: false, tabs: [
        null,
        { title: "Second", url: "https://example.com/second", index: 1, pinned: false },
        undefined,
        { title: "First", url: "https://example.com/first", index: 0, pinned: true },
        { title: "Internal", url: "about:blank", index: 2, pinned: false },
        null
      ] },
      null,
      { incognito: true, tabs: [{ title: "Priv", url: "https://example.com/priv", index: 0 }] },
      { incognito: false, tabs: [null] }
    ]),
    create: async () => ({ tabs: [null, { id: 7, index: 0 }] })
  },
  sessions: {
    getRecentlyClosed: async () => ([
      null,
      { tab: null, lastModified: Date.now() },
      { tab: { title: "Closed One", url: "https://example.com/closed" }, lastModified: Date.now() }
    ])
  }
};

async function fakeFetch(url, opts) {
  const method = (opts && opts.method) || "GET";
  if (method === "PUT") {
    putBody = JSON.parse(opts.body);
    return { ok: true, status: 201, json: async () => ({ content: {}, commit: {} }) };
  }
  return { ok: false, status: 404, json: async () => ({ message: "Not Found" }) };
}

const ctx = vm.createContext({
  console, setTimeout, clearTimeout, Promise, Date, JSON, Math, RegExp, Error,
  TextEncoder, TextDecoder, URL, Array, Object, String, Number, Boolean, Map, Set,
  btoa, atob, crypto, fetch: fakeFetch, browser: browserStub
});
ctx.globalThis = ctx;

(async () => {
  vm.runInContext(fs.readFileSync(path.join(root, "common.js"), "utf8"), ctx, { filename: "common.js" });
  vm.runInContext(fs.readFileSync(path.join(root, "background.js"), "utf8"), ctx, { filename: "background.js" });
  await new Promise((r) => setTimeout(r, 50)); // let ensureDefaults() settle
  check("message listener registered", typeof msgListener === "function");

  await msgListener({ type: "saveSettings", settings: {
    token: "github_pat_test", owner: "kcm2019", repo: "tabsync",
    branch: "main", deviceName: "Firefox on Mac", syncIntervalMin: 1
  } });

  const res = await msgListener({ type: "syncNow" });
  check("sync with null tabs does not crash", !!res);
  check("sync reports ok", res && res.ok === true);
  check("sync counted 2 real tabs (nulls/internal/incognito skipped)", res && res.tabCount === 2);
  check("PUT was made to GitHub", !!putBody);
  if (putBody) {
    const doc = Buffer.from(putBody.content, "base64").toString("utf8");
    check("doc lists First before Second (index order kept)",
      doc.indexOf("https://example.com/first") >= 0 &&
      doc.indexOf("https://example.com/first") < doc.indexOf("https://example.com/second"));
    check("doc marks pinned tab", doc.includes("[pinned] First"));
    check("doc excludes incognito + internal URLs",
      !doc.includes("example.com/priv") && !doc.includes("about:blank"));
    check("doc includes closed tab despite null session entries",
      doc.includes("https://example.com/closed"));
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(1); });
