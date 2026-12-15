// v1.21.3: Resume banner dismissal (Kurt's spec).
// The "Resume at N%" banner on a previously read
// article now disappears when the user scrolls past
// the resume point, or after 10 seconds (it was a
// flat 9s timer before, with no scroll dismissal).
// All dismissal paths fade the banner out and tear
// down the timer + scroll listener.
const fs = require('fs');
const { JSDOM } = (() => { try { return require('jsdom'); } catch (e) { return require('/tmp/brtest/node_modules/jsdom'); } })();
const core = fs.readFileSync(__dirname + '/../reader-core.js', 'utf8');
let _r = fs.readFileSync(__dirname + '/../reader.js', 'utf8');
const _i = _r.lastIndexOf('})();');
const reader = _r.slice(0, _i) + 'window.__BR = S; window.__open = openReader;' + _r.slice(_i);
let fail = 0;
const chk = (n, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' ' + n); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 5000)) { if (fn()) return true; await sleep(50); }
  return false;
}
const P = (n) => 'Paragraph ' + n + ' of the fixture story carries enough ordinary prose about the committee hearing, the witnesses who testified across two long days of questioning, and the documents entered into the public record for anyone following the case in detail.';
const URL = 'https://news.example.com/story/resume-test';
const html = `<!DOCTYPE html><html><head><title>Resume story</title></head><body><main><article>
<h1>Resume story</h1>
<p>${P(1)}</p><p>${P(2)}</p><p>${P(3)}</p><p>${P(4)}</p><p>${P(5)}</p><p>${P(6)}</p><p>${P(7)}</p><p>${P(8)}</p>
</article></main></body></html>`;
function makePage() {
  const dom = new JSDOM(html, { url: URL, pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = () => Promise.reject(new Error('offline'));
  w.eval(core); w.eval(reader);
  return w;
}
async function openWithBanner(w) {
  await waitFor(() => !!w.document.querySelector('#br-pill'));
  w.__BR.progress[URL] = { frac: 0.5, ts: Date.now(), title: 'Resume story' };
  w.__open();
  return waitFor(() => !!w.document.querySelector('.br-resume'));
}

(async () => {
  // --- scroll-past dismissal ---
  let w = makePage();
  chk('banner appears on a previously read article', await openWithBanner(w));
  let banner = w.document.querySelector('.br-resume');
  chk('banner offers the saved point', !!banner && banner.textContent.includes('Resume at 50%'));
  const rd = w.__BR.reader;
  Object.defineProperty(rd, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(rd, 'clientHeight', { value: 500, configurable: true });
  // max = 1500, resume point = 750. Scroll to 100: before the point.
  rd.scrollTop = 100;
  rd.dispatchEvent(new w.Event('scroll'));
  await sleep(400);
  chk('banner stays when scrolled but not past the point', !!w.document.querySelector('.br-resume'));
  // Scroll past the point.
  rd.scrollTop = 800;
  rd.dispatchEvent(new w.Event('scroll'));
  await sleep(50);
  banner = w.document.querySelector('.br-resume');
  chk('banner fades when scrolled past the point', !!banner && banner.style.opacity === '0');
  chk('banner is removed after the fade', await waitFor(() => !w.document.querySelector('.br-resume'), 1500));

  // --- 10 second dismissal ---
  w = makePage();
  chk('banner appears (timer case)', await openWithBanner(w));
  await sleep(1200);
  chk('banner still up after a second', !!w.document.querySelector('.br-resume'));
  const gone = await waitFor(() => !w.document.querySelector('.br-resume'), 11000);
  chk('banner is gone after 10 seconds', gone);

  console.log(fail ? ('FAILURES: ' + fail) : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('ERR', e); process.exit(1); });
