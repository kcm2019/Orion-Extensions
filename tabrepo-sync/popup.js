"use strict";
var C = TabRepoCommon;
var devicesCache = [];
var expandedPaths = {};
var restoreArmedPath = "";

function $(id) { return document.getElementById(id); }
function send(msg) { return browser.runtime.sendMessage(msg); }
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
  });
}
function ago(iso) {
  if (!iso) return "never";
  var secs = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 60) return secs + "s ago";
  if (secs < 3600) return Math.round(secs / 60) + "m ago";
  if (secs < 86400) return Math.round(secs / 3600) + "h ago";
  return Math.round(secs / 86400) + "d ago";
}

async function renderSelf() {
  var res = await send({ type: "getState" });
  var s = res.settings, st = res.state;
  $("selfName").textContent = s.deviceName ? ("This device: " + s.deviceName) : "This device";
  $("selfFile").textContent = res.configured
    ? (s.owner + "/" + s.repo + " · " + res.ownPath + " · checks every " + s.syncIntervalMin + " min")
    : "Not configured yet — open Settings.";
  $("selfStatus").textContent = res.configured
    ? ("Last synced: " + (st.lastSyncISO ? ago(st.lastSyncISO) + " · " + st.lastSyncTabCount + " tabs" : "never") +
       (st.dirty ? " · changes waiting for next check" : " · up to date"))
    : "";
  $("selfError").textContent = st.lastError || "";
  $("pauseToggle").checked = !!s.pauseSync;
  return res;
}

function tabMatches(tab, q) {
  if (!q) return true;
  q = q.toLowerCase();
  return (tab.title || "").toLowerCase().indexOf(q) >= 0 || (tab.url || "").toLowerCase().indexOf(q) >= 0;
}
function deviceHasMatch(dev, q) {
  if (!q) return true;
  var all = [];
  (dev.windows || []).forEach(function (w) { all = all.concat(w.tabs || []); });
  all = all.concat(dev.closed || []);
  return all.some(function (t) { return tabMatches(t, q); });
}

function renderDevices() {
  var q = $("search").value.trim();
  var list = $("deviceList");
  if (!devicesCache.length) {
    list.innerHTML = '<div class="muted">No device files found in the repo yet. Sync from a device first.</div>';
  } else {
    list.innerHTML = "";
    devicesCache.forEach(function (dev) {
      if (!deviceHasMatch(dev, q)) return;
      var wrap = document.createElement("div");
      wrap.className = "device";
      var expanded = !!expandedPaths[dev.path] || !!q;
      var head = document.createElement("div");
      head.className = "deviceHead";
      head.innerHTML =
        '<span class="deviceName">' + esc(dev.deviceName || dev.path) + "</span>" +
        (dev.isSelf ? '<span class="selfBadge">this device</span>' : "") +
        '<span class="deviceMeta">' + esc(dev.path) + " · updated " + ago(dev.updatedISO) + " · " +
        (dev.locked ? "🔒 locked" : dev.tabCount + " tabs") + "</span>";
      var btns = document.createElement("span");
      btns.className = "deviceBtns";
      var expBtn = document.createElement("button");
      expBtn.textContent = expanded ? "Collapse" : "View tabs";
      expBtn.addEventListener("click", function () {
        expandedPaths[dev.path] = !expandedPaths[dev.path];
        renderDevices();
      });
      btns.appendChild(expBtn);
      if (!dev.isSelf) {
        var rBtn = document.createElement("button");
        rBtn.textContent = restoreArmedPath === dev.path ? "Confirm full restore" : "Full Restore";
        rBtn.disabled = !!dev.locked;
        rBtn.title = "Open every window and tab from this device";
        rBtn.addEventListener("click", async function () {
          if (restoreArmedPath !== dev.path) {
            restoreArmedPath = dev.path;
            renderDevices();
            return;
          }
          restoreArmedPath = "";
          rBtn.disabled = true;
          rBtn.textContent = "Restoring…";
          var r = await send({ type: "restoreDevice", path: dev.path });
          $("actionResult").textContent = r.ok
            ? ("Restored " + r.tabs + " tabs in " + r.windows + " window(s) from " + (r.deviceName || dev.path) + ".")
            : ("Restore failed: " + (r.error || "unknown error"));
          renderDevices();
        });
        btns.appendChild(rBtn);
      }
      head.appendChild(btns);
      wrap.appendChild(head);
      if (expanded) wrap.appendChild(renderDeviceBody(dev, q));
      list.appendChild(wrap);
    });
    if (!list.children.length) {
      list.innerHTML = '<div class="muted">No tabs match that search.</div>';
    }
  }
  renderDuplicates();
}

function renderDeviceBody(dev, q) {
  var body = document.createElement("div");
  if (dev.locked) {
    var lk = document.createElement("div");
    lk.className = "locked";
    lk.textContent = "🔒 Locked — this file is encrypted and the passphrase in Settings is missing or wrong.";
    body.appendChild(lk);
    return body;
  }
  (dev.windows || []).forEach(function (win, wi) {
    var tabs = (win.tabs || []).filter(function (t) { return tabMatches(t, q); });
    if (!tabs.length) return;
    var wt = document.createElement("div");
    wt.className = "winTitle";
    wt.textContent = "Window " + (wi + 1);
    body.appendChild(wt);
    tabs.forEach(function (tab) { body.appendChild(tabRow(tab)); });
  });
  var closed = (dev.closed || []).filter(function (t) { return tabMatches(t, q); });
  if (closed.length) {
    var ct = document.createElement("div");
    ct.className = "winTitle";
    ct.textContent = "Recently Closed";
    body.appendChild(ct);
    closed.forEach(function (tab) { body.appendChild(tabRow(tab)); });
  }
  return body;
}
function tabRow(tab) {
  var b = document.createElement("button");
  b.className = "tabRow";
  b.innerHTML = (tab.pinned ? "📌 " : "") + esc(tab.title || tab.url) +
    ' <span class="url">' + esc(tab.url) + "</span>";
  b.title = tab.url;
  b.addEventListener("click", function () { send({ type: "openTab", url: tab.url }); });
  return b;
}
function renderDuplicates() {
  var sec = $("dupSection");
  if (!$("dupToggle").checked) { sec.hidden = true; sec.innerHTML = ""; return; }
  var dups = C.findDuplicates(devicesCache.filter(function (d) { return !d.locked; }));
  sec.hidden = false;
  if (!dups.length) { sec.innerHTML = '<div class="muted">No duplicate URLs across devices.</div>'; return; }
  sec.innerHTML = "<strong>Duplicate URLs (" + dups.length + ")</strong>";
  dups.forEach(function (d) {
    var div = document.createElement("div");
    div.className = "dupItem";
    div.innerHTML = esc(d.url) + ' <span class="muted">×' + d.occurrences.length + " — " +
      esc(d.occurrences.map(function (o) { return o.device; }).join(", ")) + "</span>";
    sec.appendChild(div);
  });
}

async function loadDevices() {
  $("deviceList").textContent = "Loading devices…";
  var res = await send({ type: "fetchDevices" });
  if (res.error) {
    $("deviceList").innerHTML = '<div class="error">' + esc(res.error) + "</div>";
    devicesCache = [];
    renderDuplicates();
    return;
  }
  devicesCache = res.devices || [];
  renderDevices();
}

$("syncNow").addEventListener("click", async function () {
  $("syncNow").disabled = true;
  var r = await send({ type: "syncNow" });
  $("actionResult").textContent = r.ok
    ? (r.skipped ? "Nothing new to sync." : "Synced " + r.tabCount + " tabs to " + r.path + ".")
    : ("Sync failed: " + (r.error || "unknown error"));
  $("syncNow").disabled = false;
  await renderSelf();
  loadDevices();
});
$("snapshot").addEventListener("click", async function () {
  $("snapshot").disabled = true;
  var r = await send({ type: "snapshotNow" });
  $("actionResult").textContent = r.ok
    ? ("Snapshot saved: " + r.path + " (" + r.tabCount + " tabs).")
    : ("Snapshot failed: " + (r.error || "unknown error"));
  $("snapshot").disabled = false;
});
$("pauseToggle").addEventListener("change", async function () {
  await send({ type: "setPause", paused: $("pauseToggle").checked });
  renderSelf();
});
$("search").addEventListener("input", renderDevices);
$("dupToggle").addEventListener("change", renderDuplicates);
$("refreshDevices").addEventListener("click", loadDevices);
$("openOptions").addEventListener("click", function () { browser.runtime.openOptionsPage(); });

renderSelf();
loadDevices();
