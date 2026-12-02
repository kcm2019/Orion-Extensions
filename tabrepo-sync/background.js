"use strict";
/* TabRepo Sync - background: GitHub client, interval sync engine, message API.
   Sync model (Kurt, Dec 2): tab/window events only set a dirty flag.
   A periodic alarm writes only if dirty AND the tab-list hash changed.
   Manual Sync Now, last-window-close, and startup-if-dirty also attempt. */
var C = TabRepoCommon;

var ALARM_NAME = "tabrepo-check";
var memDirty = false;
var memDirtyPersisted = false;

/* ---------------- storage ---------------- */
async function getSettings() {
  var data = await browser.storage.local.get("settings");
  return data.settings || null;
}
async function saveSettingsRaw(s) {
  await browser.storage.local.set({ settings: s });
  return s;
}
async function getState() {
  var data = await browser.storage.local.get("state");
  return data.state || { dirty: false, lastHash: "", lastSyncISO: "", lastError: "", lastSyncTabCount: 0 };
}
async function saveStateRaw(st) {
  await browser.storage.local.set({ state: st });
  return st;
}
function newDeviceId() {
  var arr = crypto.getRandomValues(new Uint8Array(6));
  return Array.prototype.map.call(arr, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
}
async function ensureDefaults() {
  var s = await getSettings();
  if (s) { memDirty = !!(await getState()).dirty; memDirtyPersisted = memDirty; return s; }
  s = {
    token: "", owner: "", repo: "", branch: "",
    deviceName: "", deviceId: newDeviceId(),
    passphrase: "", blocklist: [], pauseSync: false, syncIntervalMin: 5,
    _oldDevicePath: "", _deleteOldAfterRename: false
  };
  try {
    var platform = await browser.runtime.getPlatformInfo();
    var browserName = "";
    if (browser.runtime.getBrowserInfo) {
      var bi = await browser.runtime.getBrowserInfo();
      browserName = bi && bi.name ? bi.name : "";
    }
    s.deviceName = C.autoDeviceName(platform, browserName);
  } catch (e) { s.deviceName = "My Device"; }
  await saveSettingsRaw(s);
  await createAlarm(s.syncIntervalMin);
  return s;
}
function isConfigured(s) {
  return !!(s && s.token && s.owner && s.repo && s.deviceName);
}
async function createAlarm(minutes) {
  try { await browser.alarms.clear(ALARM_NAME); } catch (e) {}
  var period = Math.max(1, Number(minutes) || 5);
  browser.alarms.create(ALARM_NAME, { periodInMinutes: period });
}

/* ---------------- dirty flag ---------------- */
async function markDirty() {
  memDirty = true;
  if (!memDirtyPersisted) {
    memDirtyPersisted = true;
    var st = await getState();
    st.dirty = true;
    await saveStateRaw(st);
  }
}
async function clearDirty() {
  memDirty = false;
  memDirtyPersisted = false;
}

/* ---------------- base64 (UTF-8 safe) ---------------- */
function utf8ToB64(str) {
  var bytes = new TextEncoder().encode(str);
  var bin = "";
  var CHUNK = 0x8000;
  for (var i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
function b64ToUtf8(b64) {
  var bin = atob(String(b64 || "").replace(/\s+/g, ""));
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/* ---------------- GitHub client ---------------- */
async function ghFetch(s, path, opts) {
  opts = opts || {};
  var res = await fetch("https://api.github.com" + path, {
    method: opts.method || "GET",
    headers: {
      "Authorization": "Bearer " + (opts.token || s.token),
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  if (res.status === 404 && opts.allow404) return null;
  var data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) {
    var msg = (data && data.message) ? data.message : ("HTTP " + res.status);
    var err = new Error("GitHub: " + msg);
    err.status = res.status;
    throw err;
  }
  return data;
}
function repoBase(s) { return "/repos/" + encodeURIComponent(s.owner) + "/" + encodeURIComponent(s.repo); }
function branchOf(s) { return s.branch || "main"; }

async function ghGetFile(s, path) {
  var data = await ghFetch(s, repoBase(s) + "/contents/" + path.split("/").map(encodeURIComponent).join("/") +
    "?ref=" + encodeURIComponent(branchOf(s)), { allow404: true });
  if (!data || data.type !== "file") return null;
  return { sha: data.sha, text: b64ToUtf8(data.content || "") };
}
async function ghPutFile(s, path, text, message) {
  var url = repoBase(s) + "/contents/" + path.split("/").map(encodeURIComponent).join("/");
  var lastErr = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    var existing = await ghGetFile(s, path);
    var body = { message: message, content: utf8ToB64(text), branch: branchOf(s) };
    if (existing) body.sha = existing.sha;
    try {
      return await ghFetch(s, url, { method: "PUT", body: body });
    } catch (e) {
      lastErr = e;
      if (attempt === 0 && (e.status === 409 || e.status === 422)) continue; // retry once with fresh sha
      throw e;
    }
  }
  throw lastErr;
}
async function ghDeleteFile(s, path, message) {
  var url = repoBase(s) + "/contents/" + path.split("/").map(encodeURIComponent).join("/");
  var existing = await ghGetFile(s, path);
  if (!existing) return false;
  await ghFetch(s, url, { method: "DELETE", body: { message: message, sha: existing.sha, branch: branchOf(s) } });
  return true;
}

/* ---------------- tab collection ---------------- */
async function browserInfoString() {
  if (browser.runtime.getBrowserInfo) {
    try {
      var bi = await browser.runtime.getBrowserInfo();
      if (bi && bi.name) return bi.name + " " + (bi.version || "");
    } catch (e) {}
  }
  return "Firefox";
}
async function collectTabs(s) {
  var wins = await browser.windows.getAll({ populate: true, windowTypes: ["normal"] });
  var out = [];
  wins.forEach(function (win) {
    if (!win || win.incognito) return;
    /* Orion can return null placeholder entries in win.tabs (unmaterialised
       tabs) — filter to real tab objects before touching .index/.url. */
    var tabs = (win.tabs || []).filter(function (t) { return !!t && typeof t.url === "string"; })
      .slice().sort(function (a, b) { return (a.index || 0) - (b.index || 0); })
      .filter(function (t) { return C.isSyncableUrl(t.url, s.blocklist); })
      .map(function (t) { return { title: t.title || "", url: t.url, pinned: !!t.pinned }; });
    if (tabs.length) out.push({ tabs: tabs });
  });
  return out;
}
async function collectClosed(s) {
  var out = [];
  try {
    var recent = await browser.sessions.getRecentlyClosed({ maxResults: 25 });
    recent.forEach(function (item) {
      if (!item) return;
      var tabs = [];
      if (item.tab) tabs = [item.tab];
      else if (item.window && item.window.tabs) tabs = item.window.tabs;
      tabs.forEach(function (t) {
        if (out.length >= 25) return;
        if (!t || !t.url || !C.isSyncableUrl(t.url, s.blocklist)) return;
        out.push({
          title: t.title || "", url: t.url,
          closedAt: item.lastModified ? new Date(item.lastModified).toISOString() : ""
        });
      });
    });
  } catch (e) { /* sessions unavailable - closed section just stays empty */ }
  return out;
}
async function buildDocument(s) {
  var windows = await collectTabs(s);
  var closed = await collectClosed(s);
  var body = C.formatBody(windows, closed);
  var meta = {
    deviceName: s.deviceName, deviceId: s.deviceId,
    updatedISO: new Date().toISOString(), browserInfo: await browserInfoString()
  };
  var doc;
  if (s.passphrase) {
    var enc = await C.encryptBody(s.passphrase, body);
    doc = C.formatDocument(meta, windows, closed, enc);
  } else {
    doc = C.formatDocument(meta, windows, closed, null);
  }
  var tabCount = 0;
  windows.forEach(function (w) { tabCount += w.tabs.length; });
  return { doc: doc, hash: C.hashString(body), tabCount: tabCount, windows: windows, closed: closed };
}

/* ---------------- sync ---------------- */
var syncInFlight = null;
async function syncNow(opts) {
  opts = opts || {};
  if (syncInFlight) return syncInFlight;
  syncInFlight = doSync(opts).then(function (r) { syncInFlight = null; return r; },
    function (e) { syncInFlight = null; throw e; });
  return syncInFlight;
}
async function doSync(opts) {
  var s = await ensureDefaults();
  var st = await getState();
  if (s.pauseSync && opts.reason !== "manual" && opts.reason !== "rename") {
    return { ok: false, skipped: true, reason: "paused" };
  }
  if (!isConfigured(s)) {
    st.lastError = "Not configured — open Settings and add a token, repo, and device name.";
    await saveStateRaw(st);
    return { ok: false, error: st.lastError };
  }
  try {
    var built = await buildDocument(s);
    var dirtyNow = memDirty || st.dirty;
    if (!opts.force && !dirtyNow) return { ok: true, skipped: true, reason: "not-dirty" };
    if (!opts.force && built.hash === st.lastHash) {
      await clearDirty();
      st.dirty = false;
      await saveStateRaw(st);
      return { ok: true, skipped: true, reason: "unchanged" };
    }
    var path = C.deviceFilePath(s.deviceName);
    await ghPutFile(s, path, built.doc,
      "TabRepo sync: " + s.deviceName + " (" + built.tabCount + " tabs)");
    st.lastHash = built.hash;
    st.lastSyncISO = new Date().toISOString();
    st.lastSyncTabCount = built.tabCount;
    st.lastError = "";
    st.dirty = false;
    await clearDirty();
    await saveStateRaw(st);
    /* rename completion: after a successful sync to the new file, optionally delete the old one */
    var renameResult = null;
    if (s._oldDevicePath && s._oldDevicePath !== path) {
      if (s._deleteOldAfterRename) {
        try {
          await ghDeleteFile(s, s._oldDevicePath, "TabRepo: remove old device file after rename to " + s.deviceName);
          renameResult = "old file deleted";
        } catch (e) { renameResult = "old file delete failed: " + e.message; }
      } else { renameResult = "old file kept"; }
      s._oldDevicePath = "";
      s._deleteOldAfterRename = false;
      await saveSettingsRaw(s);
    }
    return { ok: true, path: path, tabCount: built.tabCount, renameResult: renameResult };
  } catch (e) {
    st.lastError = String(e && e.message ? e.message : e);
    await saveStateRaw(st);
    return { ok: false, error: st.lastError };
  }
}
async function snapshotNow() {
  var s = await ensureDefaults();
  if (!isConfigured(s)) return { ok: false, error: "Not configured — open Settings first." };
  try {
    var built = await buildDocument(s);
    var path = C.snapshotPath(s.deviceName, new Date());
    await ghPutFile(s, path, built.doc,
      "TabRepo snapshot: " + s.deviceName + " (" + built.tabCount + " tabs)");
    return { ok: true, path: path, tabCount: built.tabCount };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/* ---------------- reading other devices ---------------- */
async function parseDeviceFile(s, path, text) {
  var parsed = C.parseDocument(text);
  parsed.path = path;
  parsed.tabCount = 0;
  if (parsed.encrypted) {
    if (s.passphrase) {
      try {
        var plain = await C.decryptBody(s.passphrase, parsed);
        var sec = C.parseSections(plain);
        parsed.windows = sec.windows;
        parsed.closed = sec.closed;
        parsed.locked = false;
      } catch (e) { parsed.locked = true; }
    } else { parsed.locked = true; }
  }
  (parsed.windows || []).forEach(function (w) { parsed.tabCount += (w.tabs || []).length; });
  parsed.isSelf = !!s.deviceId && parsed.deviceId === s.deviceId;
  return parsed;
}
async function fetchDevices() {
  var s = await ensureDefaults();
  if (!isConfigured(s)) return { devices: [], error: "Not configured — open Settings first." };
  var listing;
  try {
    listing = await ghFetch(s, repoBase(s) + "/contents/devices?ref=" + encodeURIComponent(branchOf(s)),
      { allow404: true });
  } catch (e) {
    return { devices: [], error: String(e && e.message ? e.message : e) };
  }
  if (!listing || !Array.isArray(listing)) return { devices: [] };
  var files = listing.filter(function (f) { return f.type === "file" && /\.txt$/i.test(f.name); });
  var devices = [];
  for (var i = 0; i < files.length; i++) {
    try {
      var file = await ghGetFile(s, files[i].path);
      if (file) devices.push(await parseDeviceFile(s, files[i].path, file.text));
    } catch (e) { /* skip unreadable file */ }
  }
  devices.sort(function (a, b) {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return String(a.deviceName || a.path).localeCompare(String(b.deviceName || b.path));
  });
  return { devices: devices };
}
async function restoreDevice(path) {
  var s = await ensureDefaults();
  if (!isConfigured(s)) return { ok: false, error: "Not configured — open Settings first." };
  var file = await ghGetFile(s, path);
  if (!file) return { ok: false, error: "Device file not found: " + path };
  var parsed = await parseDeviceFile(s, path, file.text);
  if (parsed.locked) return { ok: false, error: "That device file is encrypted and the passphrase is missing or wrong." };
  var winCount = 0, tabCount = 0;
  for (var i = 0; i < parsed.windows.length; i++) {
    var win = parsed.windows[i];
    if (!win.tabs.length) continue;
    var urls = win.tabs.map(function (t) { return t.url; });
    var created = await browser.windows.create({ url: urls });
    winCount++;
    tabCount += urls.length;
    if (created && created.tabs) {
      var createdTabs = created.tabs.filter(function (t) { return !!t; })
        .slice().sort(function (a, b) { return (a.index || 0) - (b.index || 0); });
      for (var j = 0; j < win.tabs.length; j++) {
        if (win.tabs[j].pinned && createdTabs[j]) {
          try { await browser.tabs.update(createdTabs[j].id, { pinned: true }); } catch (e) {}
        }
      }
    }
  }
  return { ok: true, windows: winCount, tabs: tabCount, deviceName: parsed.deviceName || path };
}

/* ---------------- settings / messages ---------------- */
async function handleSaveSettings(incoming) {
  var s = await ensureDefaults();
  var oldName = s.deviceName;
  var fields = ["owner", "repo", "branch", "deviceName", "passphrase", "syncIntervalMin"];
  fields.forEach(function (f) {
    if (incoming[f] !== undefined) s[f] = incoming[f];
  });
  if (incoming.token) s.token = incoming.token;
  if (incoming.clearToken) s.token = "";
  if (incoming.clearPassphrase) s.passphrase = "";
  if (incoming.blocklist !== undefined) {
    s.blocklist = Array.isArray(incoming.blocklist) ? incoming.blocklist
      : String(incoming.blocklist || "").split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
  }
  if (incoming.pauseSync !== undefined) s.pauseSync = !!incoming.pauseSync;
  s.syncIntervalMin = [1, 5, 15, 30].indexOf(Number(s.syncIntervalMin)) >= 0 ? Number(s.syncIntervalMin) : 5;
  if (typeof s.deviceName === "string") s.deviceName = s.deviceName.trim();
  var renamed = oldName && s.deviceName && oldName !== s.deviceName;
  if (renamed) {
    s._oldDevicePath = C.deviceFilePath(oldName);
    s._deleteOldAfterRename = !!incoming.deleteOldAfterRename;
  }
  await saveSettingsRaw(s);
  await createAlarm(s.syncIntervalMin);
  await markDirty();
  var result = { ok: true, renamed: !!renamed };
  if (renamed && isConfigured(s) && !s.pauseSync) {
    result.sync = await syncNow({ force: true, reason: "rename" });
  }
  return result;
}
async function publicState(forOptions) {
  var s = await ensureDefaults();
  var st = await getState();
  var copy = JSON.parse(JSON.stringify(s));
  copy.hasToken = !!s.token;
  copy.hasPassphrase = !!s.passphrase;
  if (!forOptions) copy.token = "";
  delete copy._oldDevicePath;
  return {
    settings: copy,
    state: { dirty: memDirty || !!st.dirty, lastHash: st.lastHash || "", lastSyncISO: st.lastSyncISO || "",
      lastError: st.lastError || "", lastSyncTabCount: st.lastSyncTabCount || 0 },
    configured: isConfigured(s),
    ownPath: s.deviceName ? C.deviceFilePath(s.deviceName) : ""
  };
}

browser.runtime.onMessage.addListener(function (msg) {
  if (!msg || !msg.type) return undefined;
  switch (msg.type) {
    case "getState": return publicState(!!msg.forOptions);
    case "saveSettings": return handleSaveSettings(msg.settings || {});
    case "setPause":
      return (async function () {
        var s = await ensureDefaults();
        s.pauseSync = !!msg.paused;
        await saveSettingsRaw(s);
        return publicState(false);
      })();
    case "testConnection":
      return (async function () {
        var s = await ensureDefaults();
        var token = msg.token || s.token;
        if (!token) return { ok: false, error: "No token entered yet." };
        try {
          var user = await ghFetch(s, "/user", { token: token });
          return { ok: true, login: user.login, name: user.name || "" };
        } catch (e) { return { ok: false, error: String(e.message || e) }; }
      })();
    case "listRepos":
      return (async function () {
        var s = await ensureDefaults();
        var token = msg.token || s.token;
        if (!token) return { ok: false, error: "No token entered yet." };
        try {
          var repos = await ghFetch(s, "/user/repos?per_page=100&sort=updated&type=all", { token: token });
          return { ok: true, repos: repos.map(function (r) {
            return { owner: r.owner.login, name: r.name, fullName: r.full_name,
              isPrivate: r.private, defaultBranch: r.default_branch };
          }) };
        } catch (e) { return { ok: false, error: String(e.message || e) }; }
      })();
    case "syncNow": return syncNow({ force: true, reason: "manual" });
    case "snapshotNow": return snapshotNow();
    case "fetchDevices": return fetchDevices();
    case "openTab":
      return browser.tabs.create({ url: msg.url }).then(function () { return { ok: true }; });
    case "restoreDevice": return restoreDevice(msg.path);
  }
  return undefined;
});

/* ---------------- events: dirty flag only, never a commit ---------------- */
function dirtyListener() { markDirty(); }
browser.tabs.onCreated.addListener(dirtyListener);
browser.tabs.onRemoved.addListener(dirtyListener);
browser.tabs.onMoved.addListener(dirtyListener);
browser.tabs.onAttached.addListener(dirtyListener);
browser.tabs.onDetached.addListener(dirtyListener);
browser.tabs.onUpdated.addListener(function (tabId, changeInfo) {
  if (changeInfo.url || changeInfo.title !== undefined || changeInfo.pinned !== undefined) markDirty();
});
browser.windows.onCreated.addListener(dirtyListener);
browser.windows.onRemoved.addListener(function () {
  markDirty();
  /* last window closing -> final sync attempt if dirty */
  browser.windows.getAll({ windowTypes: ["normal"] }).then(function (wins) {
    if (!wins.length && memDirty) syncNow({ reason: "window-close" });
  }).catch(function () {});
});

browser.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name !== ALARM_NAME) return;
  getState().then(function (st) {
    if (memDirty || st.dirty) syncNow({ reason: "alarm" });
  });
});
browser.runtime.onStartup.addListener(function () {
  ensureDefaults().then(function () {
    return getState();
  }).then(function (st) {
    if (memDirty || st.dirty) syncNow({ reason: "startup" });
  }).catch(function () {});
});
browser.runtime.onInstalled.addListener(function () {
  ensureDefaults().then(function (s) { return createAlarm(s.syncIntervalMin); }).catch(function () {});
});
ensureDefaults().catch(function () {});
