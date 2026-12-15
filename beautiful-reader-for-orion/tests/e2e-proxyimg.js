// v1.21.2: double image via optimizer proxy. Kurt's
// ournews.ai article showed its lead photo twice:
// og:image carried the direct CloudFront URL (which
// becomes the reader's hero), while the body served
// the same photo through Next.js's optimizer,
// /_next/image?url=<encoded original>&w=3840&q=75.
// imageIdentity took the proxy path's stem ("image"),
// so the hero-in-body suppression never matched and
// both copies rendered. Fix: imageIdentity unwraps
// proxy URLs first — a query param carrying the real
// URL (url/u/src/image/img/file), and WordPress
// Photon (i0.wp.com/<host>/<path>) — so identity is
// computed on the original. Verified on the real
// page: the lead photo now renders exactly once.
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
  while (Date.now() - t0 < (ms || 4000)) { if (fn()) return true; await sleep(50); }
  return false;
}
const ORIG = 'https://cdn.example.net/news/manual/abc-123/leadphoto.png';
const PROXY = 'https://sitenews.example/_next/image?url=' + encodeURIComponent(ORIG) + '&w=3840&q=75';
const P = (n) => 'Paragraph ' + n + ' of the fixture story carries enough ordinary prose about the committee hearing, the witnesses who testified across two long days of questioning, and the documents entered into the public record for anyone following the case in detail.';
const html = `<!DOCTYPE html><html><head><title>Proxy image story</title>
<meta property="og:image" content="${ORIG}"></head><body><main><article>
<h1>Proxy image story</h1>
<img src="${PROXY}" srcset="${PROXY.replace('w=3840', 'w=640')} 640w, ${PROXY} 3840w" width="1200" height="675">
<p>${P(1)}</p><p>${P(2)}</p><p>${P(3)}</p>
<img src="https://cdn.example.net/news/manual/abc-123/second.png" width="1200" height="675">
<p>${P(4)}</p><p>${P(5)}</p><p>${P(6)}</p>
</article></main></body></html>`;

(async () => {
  // --- core identity checks ---
  const d0 = new JSDOM('', { runScripts: 'outside-only' });
  d0.window.eval(core);
  const C = d0.window.BRCore;
  chk('next.js proxy identity equals original', C.imageIdentity(PROXY) === C.imageIdentity(ORIG));
  chk('proxy size variants share identity', C.imageIdentity(PROXY.replace('w=3840', 'w=640')) === C.imageIdentity(ORIG));
  chk('photon identity equals original', C.imageIdentity('https://i0.wp.com/cdn.example.net/news/manual/abc-123/leadphoto.png?resize=1200,675') === C.imageIdentity(ORIG));
  chk('different photo keeps a different identity', C.imageIdentity('https://cdn.example.net/news/manual/abc-123/second.png') !== C.imageIdentity(ORIG));
  chk('proxy of a different photo differs', C.imageIdentity('https://sitenews.example/_next/image?url=' + encodeURIComponent('https://cdn.example.net/news/manual/abc-123/other.png') + '&w=800') !== C.imageIdentity(ORIG));
  chk('plain url identity unchanged', C.imageIdentity(ORIG) === 'https://cdn.example.net/news/manual/abc-123/leadphoto');

  // --- full pipeline on the fixture ---
  const dom = new JSDOM(html, { url: 'https://sitenews.example/news/proxy-image-story', pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = () => Promise.reject(new Error('offline'));
  w.eval(core); w.eval(reader);
  chk('pill appears', await waitFor(() => !!w.document.querySelector('#br-pill')));
  w.__open();
  const opened = await waitFor(() => { const r = w.document.querySelector('#br-reader'); return !!r && r.classList.contains('br-open'); });
  chk('reader opens', opened);
  const heroId = C.imageIdentity(w.__BR.detected.hero);
  chk('hero is the og:image original', heroId === C.imageIdentity(ORIG));
  const byId = {};
  w.document.querySelectorAll('#br-reader .br-body img, #br-reader .br-head img').forEach((im) => {
    const id = C.imageIdentity(im.getAttribute('src') || '');
    if (id) byId[id] = (byId[id] || 0) + 1;
  });
  chk('lead photo renders exactly once', byId[heroId] === 1);
  chk('no identity renders twice', Object.values(byId).every((n) => n === 1));
  chk('second photo still renders', byId[C.imageIdentity('https://cdn.example.net/news/manual/abc-123/second.png')] === 1);
  console.log(fail ? ('FAILURES: ' + fail) : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('ERR', e); process.exit(1); });
