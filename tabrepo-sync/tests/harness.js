"use strict";
/* TabRepo Sync harness — run: node tests/harness.js */
const assert = require("assert");
const C = require("../common.js");

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ok - " + name); }
  catch (e) { failed++; console.log("  FAIL - " + name + ": " + e.message); }
}

const META = {
  deviceName: "Kurt's MacBook Pro!", deviceId: "a3f9c1",
  updatedISO: "2026-12-02T05:00:00.000Z", browserInfo: "Firefox 133"
};
const WINDOWS = [
  { tabs: [
    { title: "Gmail", url: "https://mail.google.com/mail/u/0/", pinned: true },
    { title: "Example", url: "https://example.com/page", pinned: false }
  ] },
  { tabs: [
    { title: "GitHub – Orion Extensions", url: "https://github.com/kcm2019/Orion-Extensions", pinned: false }
  ] }
];
const CLOSED = [
  { title: "Old news", url: "https://news.example.org/story", closedAt: "2026-12-02T04:55:00.000Z" }
];

(async function main() {
  console.log("TabRepo Sync harness");

  await test("slugifyDevice + deviceFilePath", () => {
    assert.strictEqual(C.slugifyDevice("Kurt's MacBook Pro!"), "kurts-macbook-pro");
    assert.strictEqual(C.slugifyDevice("  Work   PC  "), "work-pc");
    assert.strictEqual(C.slugifyDevice(""), "device");
    assert.strictEqual(C.deviceFilePath("Work PC"), "devices/work-pc.txt");
  });

  await test("snapshotPath shape", () => {
    const p = C.snapshotPath("Work PC", new Date(2026, 11, 2, 9, 5, 3));
    assert.strictEqual(p, "snapshots/work-pc-2026-12-02-090503.txt");
  });

  await test("format -> parse roundtrip incl. pinned + closed", () => {
    const doc = C.formatDocument(META, WINDOWS, CLOSED, null);
    const parsed = C.parseDocument(doc);
    assert.strictEqual(parsed.deviceName, META.deviceName);
    assert.strictEqual(parsed.deviceId, "a3f9c1");
    assert.strictEqual(parsed.updatedISO, META.updatedISO);
    assert.strictEqual(parsed.encrypted, false);
    assert.strictEqual(parsed.locked, false);
    assert.strictEqual(parsed.windows.length, 2);
    assert.strictEqual(parsed.windows[0].tabs.length, 2);
    assert.strictEqual(parsed.windows[0].tabs[0].pinned, true);
    assert.strictEqual(parsed.windows[0].tabs[0].title, "Gmail");
    assert.strictEqual(parsed.windows[0].tabs[0].url, "https://mail.google.com/mail/u/0/");
    assert.strictEqual(parsed.windows[0].tabs[1].pinned, false);
    assert.strictEqual(parsed.windows[1].tabs[0].url, "https://github.com/kcm2019/Orion-Extensions");
    assert.strictEqual(parsed.closed.length, 1);
    assert.strictEqual(parsed.closed[0].url, "https://news.example.org/story");
    assert.strictEqual(parsed.closed[0].closedAt, "2026-12-02T04:55:00.000Z");
  });

  await test("blocklist exclusion (exact, subdomain, non-http)", () => {
    const bl = ["bank.com", "Health.Example.org"];
    assert.strictEqual(C.isSyncableUrl("https://bank.com/account", bl), false);
    assert.strictEqual(C.isSyncableUrl("https://login.bank.com/", bl), false);
    assert.strictEqual(C.isSyncableUrl("https://portal.health.example.org/x", bl), false);
    assert.strictEqual(C.isSyncableUrl("https://notbank.com/", bl), true);
    assert.strictEqual(C.isSyncableUrl("https://example.com/", bl), true);
    assert.strictEqual(C.isSyncableUrl("about:config", bl), false);
    assert.strictEqual(C.isSyncableUrl("chrome://extensions", bl), false);
    assert.strictEqual(C.isSyncableUrl("file:///tmp/x.html", bl), false);
    assert.strictEqual(C.isSyncableUrl("", bl), false);
    assert.strictEqual(C.isSyncableUrl("https://bank.com/", []), true);
  });

  await test("hash stability + sensitivity", () => {
    const body = C.formatBody(WINDOWS, CLOSED);
    assert.strictEqual(C.hashString(body), C.hashString(body));
    const changed = C.formatBody([{ tabs: [{ title: "X", url: "https://x.example/", pinned: false }] }], []);
    assert.notStrictEqual(C.hashString(body), C.hashString(changed));
  });

  await test("autoDeviceName", () => {
    assert.strictEqual(C.autoDeviceName({ os: "mac", arch: "arm" }, "Firefox"), "Firefox on Mac");
    assert.strictEqual(C.autoDeviceName({ os: "win", arch: "x86_64" }, ""), "Windows PC");
  });

  const PASS = "correct horse battery staple";
  let encDoc;
  await test("encrypt -> parse shows locked, URLs hidden in file", async () => {
    const body = C.formatBody(WINDOWS, CLOSED);
    const enc = await C.encryptBody(PASS, body);
    encDoc = C.formatDocument(META, WINDOWS, CLOSED, enc);
    assert.ok(!encDoc.includes("mail.google.com"), "ciphertext doc must not contain tab URLs");
    assert.ok(!encDoc.includes("Gmail"), "ciphertext doc must not contain tab titles");
    const parsed = C.parseDocument(encDoc);
    assert.strictEqual(parsed.encrypted, true);
    assert.strictEqual(parsed.locked, true);
    assert.strictEqual(parsed.windows.length, 0);
    assert.strictEqual(parsed.deviceName, META.deviceName, "header stays readable");
    assert.ok(parsed.salt && parsed.iv && parsed.cipherData);
  });

  await test("decrypt roundtrip restores windows + closed", async () => {
    const parsed = C.parseDocument(encDoc);
    const plain = await C.decryptBody(PASS, parsed);
    const sec = C.parseSections(plain);
    assert.strictEqual(sec.windows.length, 2);
    assert.strictEqual(sec.windows[0].tabs[0].pinned, true);
    assert.strictEqual(sec.windows[0].tabs[0].url, "https://mail.google.com/mail/u/0/");
    assert.strictEqual(sec.closed.length, 1);
    assert.strictEqual(sec.closed[0].url, "https://news.example.org/story");
  });

  await test("wrong passphrase fails", async () => {
    const parsed = C.parseDocument(encDoc);
    let threw = false;
    try { await C.decryptBody("wrong passphrase", parsed); } catch (e) { threw = true; }
    assert.ok(threw, "decrypt with wrong passphrase must reject");
  });

  await test("findDuplicates across devices", () => {
    const devices = [
      { deviceName: "mac", windows: [{ tabs: [
        { title: "A", url: "https://dup.example/" }, { title: "B", url: "https://only-mac.example/" }
      ] }] },
      { deviceName: "pc", windows: [{ tabs: [
        { title: "A2", url: "https://dup.example/" }, { title: "C", url: "https://dup.example/" }
      ] }] },
      { deviceName: "phone", windows: [{ tabs: [{ title: "D", url: "https://only-phone.example/" }] }] }
    ];
    const dups = C.findDuplicates(devices);
    assert.strictEqual(dups.length, 1);
    assert.strictEqual(dups[0].url, "https://dup.example/");
    assert.strictEqual(dups[0].occurrences.length, 3);
    assert.deepStrictEqual(C.findDuplicates([]), []);
  });

  console.log("\n" + passed + "/" + (passed + failed) + " passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("harness crashed:", e); process.exit(1); });
