"use strict";
var C = TabRepoCommon;
var savedDeviceName = "";

function $(id) { return document.getElementById(id); }
function send(msg) { return browser.runtime.sendMessage(msg); }
function setResult(id, text, ok) {
  var el = $(id);
  el.textContent = text;
  el.className = ok === true ? "ok" : (ok === false ? "err" : "muted");
}
function updateFilePreview() {
  var name = $("deviceName").value.trim();
  $("filePreview").textContent = name ? C.deviceFilePath(name) : "devices/….txt";
}

async function load() {
  var res = await send({ type: "getState", forOptions: true });
  var s = res.settings;
  if (s.token) $("token").placeholder = "(saved — leave blank to keep)";
  $("owner").value = s.owner || "";
  $("repo").value = s.repo || "";
  $("branch").value = s.branch || "";
  $("deviceName").value = s.deviceName || "";
  savedDeviceName = s.deviceName || "";
  $("syncInterval").value = String(s.syncIntervalMin || 5);
  $("pauseSync").checked = !!s.pauseSync;
  $("blocklist").value = (s.blocklist || []).join("\n");
  $("passStatus").textContent = s.hasPassphrase
    ? "A passphrase is currently set on this device."
    : "No passphrase set — files are plain text.";
  updateFilePreview();
}

$("deviceName").addEventListener("input", updateFilePreview);

$("testBtn").addEventListener("click", async function () {
  setResult("testResult", "Testing…");
  var r = await send({ type: "testConnection", token: $("token").value.trim() || undefined });
  setResult("testResult", r.ok ? ("✓ Connected as " + r.login + (r.name ? " (" + r.name + ")" : ""))
    : ("✗ " + r.error), r.ok);
});

$("loadReposBtn").addEventListener("click", async function () {
  var sel = $("repoSelect");
  sel.innerHTML = '<option value="">Loading…</option>';
  var r = await send({ type: "listRepos", token: $("token").value.trim() || undefined });
  if (!r.ok) {
    sel.innerHTML = '<option value="">— load failed —</option>';
    setResult("testResult", "✗ " + r.error, false);
    return;
  }
  sel.innerHTML = '<option value="">— pick a repo —</option>';
  r.repos.forEach(function (repo) {
    var opt = document.createElement("option");
    opt.value = repo.owner + "/" + repo.name;
    opt.textContent = repo.fullName + (repo.isPrivate ? " (private)" : " (public)");
    opt.dataset.owner = repo.owner;
    opt.dataset.name = repo.name;
    opt.dataset.branch = repo.defaultBranch || "main";
    sel.appendChild(opt);
  });
  setResult("testResult", "✓ " + r.repos.length + " repos loaded.", true);
});

$("repoSelect").addEventListener("change", function () {
  var opt = $("repoSelect").selectedOptions[0];
  if (!opt || !opt.dataset.owner) return;
  $("owner").value = opt.dataset.owner;
  $("repo").value = opt.dataset.name;
  $("branch").value = opt.dataset.branch;
});

$("saveBtn").addEventListener("click", async function () {
  $("saveBtn").disabled = true;
  setResult("saveResult", "Saving…");
  var newName = $("deviceName").value.trim();
  var renamed = savedDeviceName && newName && savedDeviceName !== newName;
  var settings = {
    owner: $("owner").value.trim(),
    repo: $("repo").value.trim(),
    branch: $("branch").value.trim(),
    deviceName: newName,
    syncIntervalMin: Number($("syncInterval").value),
    pauseSync: $("pauseSync").checked,
    blocklist: $("blocklist").value,
    deleteOldAfterRename: $("deleteOldAfterRename").checked
  };
  var token = $("token").value.trim();
  if (token) settings.token = token;
  var pass = $("passphrase").value;
  if (pass) settings.passphrase = pass;
  if ($("clearPassphrase").checked) settings.clearPassphrase = true;
  var r = await send({ type: "saveSettings", settings: settings });
  $("saveBtn").disabled = false;
  if (!r.ok) { setResult("saveResult", "✗ Save failed.", false); return; }
  savedDeviceName = newName;
  var msg = "✓ Settings saved.";
  if (r.renamed) {
    msg += " Device renamed — file is now " + C.deviceFilePath(newName) + ".";
    if (r.sync && r.sync.ok) msg += " First sync to the new file done" +
      (r.sync.renameResult ? " (" + r.sync.renameResult + ")" : "") + ".";
    else if (r.sync) msg += " First sync to the new file will happen at the next check.";
  }
  setResult("saveResult", msg, true);
  load();
});

load();
