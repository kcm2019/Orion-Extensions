"use strict";
/* TabRepo Sync - shared logic: file format, parsing, slug, exclusions, crypto (G). */
(function (root) {
  function slugifyDevice(name) {
    var s = String(name || "").toLowerCase().trim()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
    return s || "device";
  }
  function deviceFilePath(name) { return "devices/" + slugifyDevice(name) + ".txt"; }
  function snapshotPath(name, d) {
    var p = function (n) { return String(n).padStart(2, "0"); };
    var stamp = d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    return "snapshots/" + slugifyDevice(name) + "-" + stamp + ".txt";
  }
  function autoDeviceName(platform, browserName) {
    var os = (platform && platform.os) || "device";
    var arch = (platform && platform.arch) || "";
    var base = os + "-" + arch;
    var names = { mac: "Mac", win: "Windows PC", linux: "Linux", android: "Android", ios: "iPhone/iPad", cros: "Chromebook" };
    var label = names[os] || os;
    return (browserName ? browserName + " on " : "") + label;
  }
  function hashString(str) {
    var h1 = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h1 ^= str.charCodeAt(i);
      h1 = Math.imul(h1, 0x01000193) >>> 0;
    }
    return ("0000000" + h1.toString(16)).slice(-8) + ":" + str.length;
  }
  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ""; }
  }
  function isSyncableUrl(url, blocklist) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    var host = hostOf(url);
    if (!host) return false;
    var list = blocklist || [];
    for (var i = 0; i < list.length; i++) {
      var b = String(list[i]).toLowerCase().trim();
      if (!b) continue;
      if (host === b || host.endsWith("." + b)) return false;
    }
    return true;
  }
  function cleanTitle(t) {
    return String(t || "(untitled)").replace(/[\r\n\t]+/g, " ").trim() || "(untitled)";
  }
  /* Document format. Header lines stay plaintext even when encrypted (G):
     device name + updated time are visible; titles/URLs are in the body,
     which is replaced by an AES-GCM payload when a passphrase is set. */
  function formatBody(windows, closed) {
    var out = [];
    (windows || []).forEach(function (win, wi) {
      out.push("## Window " + (wi + 1));
      (win.tabs || []).forEach(function (tab) {
        out.push("- " + (tab.pinned ? "[pinned] " : "") + cleanTitle(tab.title) + "\t" + tab.url);
      });
      out.push("");
    });
    if (closed && closed.length) {
      out.push("## Recently Closed");
      closed.forEach(function (c) {
        out.push("- [closed " + (c.closedAt || "") + "] " + cleanTitle(c.title) + "\t" + c.url);
      });
      out.push("");
    }
    return out.join("\n");
  }
  function formatDocument(meta, windows, closed, enc) {
    var total = 0;
    (windows || []).forEach(function (w) { total += (w.tabs || []).length; });
    var head = [
      "# TabRepo v1",
      "# Device: " + meta.deviceName,
      "# Device-Id: " + (meta.deviceId || ""),
      "# File: " + deviceFilePath(meta.deviceName),
      "# Updated: " + meta.updatedISO,
      "# Browser: " + (meta.browserInfo || ""),
      "# Tabs: " + total,
      "# Closed: " + ((closed || []).length)
    ];
    if (enc) {
      head.push("# Encrypted: AES-GCM PBKDF2-SHA256");
      head.push("# Salt: " + enc.salt);
      head.push("# IV: " + enc.iv);
      return head.join("\n") + "\n\n-----BEGIN TABREPO ENCRYPTED-----\n" +
        enc.data.replace(/(.{76})/g, "$1\n") + "\n-----END TABREPO ENCRYPTED-----\n";
    }
    return head.join("\n") + "\n\n" + formatBody(windows, closed);
  }
  function parseSections(text) {
    var windows = [], closed = [], current = null, inClosed = false;
    String(text || "").split(/\r?\n/).forEach(function (line) {
      var wm = line.match(/^## Window \d+/);
      if (wm) { current = { tabs: [] }; windows.push(current); inClosed = false; return; }
      if (/^## Recently Closed/.test(line)) { inClosed = true; current = null; return; }
      var m = line.match(/^- (.*)\t(\S+)\s*$/);
      if (!m) return;
      var label = m[1], url = m[2];
      var pinned = false, closedAt = "";
      if (label.indexOf("[pinned] ") === 0) { pinned = true; label = label.slice(9); }
      var cm = label.match(/^\[closed ([^\]]*)\] (.*)$/);
      if (cm) { closedAt = cm[1]; label = cm[2]; }
      var item = { title: label, url: url, pinned: pinned, closedAt: closedAt };
      if (inClosed) closed.push(item);
      else if (current) current.tabs.push(item);
    });
    return { windows: windows, closed: closed };
  }
  function parseDocument(text) {
    var meta = { encrypted: false };
    var lines = String(text || "").split(/\r?\n/);
    lines.forEach(function (line) {
      var m;
      if ((m = line.match(/^# Device: (.*)$/))) meta.deviceName = m[1];
      else if ((m = line.match(/^# Device-Id: (.*)$/))) meta.deviceId = m[1];
      else if ((m = line.match(/^# Updated: (.*)$/))) meta.updatedISO = m[1];
      else if ((m = line.match(/^# Browser: (.*)$/))) meta.browserInfo = m[1];
      else if ((m = line.match(/^# Salt: (.*)$/))) meta.salt = m[1];
      else if ((m = line.match(/^# IV: (.*)$/))) meta.iv = m[1];
      else if (/^# Encrypted:/.test(line)) meta.encrypted = true;
    });
    if (meta.encrypted) {
      var mm = String(text).match(/-----BEGIN TABREPO ENCRYPTED-----\s*([\s\S]*?)\s*-----END TABREPO ENCRYPTED-----/);
      meta.cipherData = mm ? mm[1].replace(/\s+/g, "") : "";
      meta.windows = []; meta.closed = []; meta.locked = true;
      return meta;
    }
    var sec = parseSections(text);
    meta.windows = sec.windows; meta.closed = sec.closed; meta.locked = false;
    return meta;
  }
  function findDuplicates(devices) {
    var byUrl = {};
    (devices || []).forEach(function (dev) {
      (dev.windows || []).forEach(function (win) {
        (win.tabs || []).forEach(function (tab) {
          if (!byUrl[tab.url]) byUrl[tab.url] = [];
          byUrl[tab.url].push({ device: dev.deviceName, title: tab.title });
        });
      });
    });
    return Object.keys(byUrl).filter(function (u) { return byUrl[u].length > 1; })
      .map(function (u) { return { url: u, occurrences: byUrl[u] }; })
      .sort(function (a, b) { return b.occurrences.length - a.occurrences.length; });
  }
  /* ---- Crypto (G): PBKDF2-SHA256 200k -> AES-GCM 256 ---- */
  function b64encode(bytes) {
    var bin = "";
    var arr = new Uint8Array(bytes);
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return typeof btoa !== "undefined" ? btoa(bin) : Buffer.from(arr).toString("base64");
  }
  function b64decode(b64) {
    var bin = typeof atob !== "undefined" ? atob(b64) : Buffer.from(b64, "base64").toString("binary");
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }
  async function deriveKey(passphrase, saltBytes) {
    var enc = new TextEncoder();
    var base = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations: 200000, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function encryptBody(passphrase, plain) {
    var salt = crypto.getRandomValues(new Uint8Array(16));
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var key = await deriveKey(passphrase, salt);
    var ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, new TextEncoder().encode(plain));
    return { salt: b64encode(salt), iv: b64encode(iv), data: b64encode(ct) };
  }
  async function decryptBody(passphrase, meta) {
    var key = await deriveKey(passphrase, b64decode(meta.salt));
    var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64decode(meta.iv) }, key, b64decode(meta.cipherData));
    return new TextDecoder().decode(pt);
  }
  var api = {
    slugifyDevice: slugifyDevice, deviceFilePath: deviceFilePath, snapshotPath: snapshotPath,
    autoDeviceName: autoDeviceName, hashString: hashString, hostOf: hostOf,
    isSyncableUrl: isSyncableUrl, cleanTitle: cleanTitle, formatBody: formatBody,
    formatDocument: formatDocument, parseDocument: parseDocument, parseSections: parseSections,
    findDuplicates: findDuplicates, encryptBody: encryptBody, decryptBody: decryptBody
  };
  root.TabRepoCommon = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
