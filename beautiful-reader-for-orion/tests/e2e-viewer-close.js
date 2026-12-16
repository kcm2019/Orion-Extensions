// v1.21.7: image viewer close on Firefox desktop. The viewer
// captured every pointerdown (including on the ✕), retargeting
// click to the viewer so the close button never fired; and
// there was no click-off-the-image close at all. Now: ✕ presses
// are not captured/dragged, a clean backdrop press closes, a
// drag does not, swipe-to-close and double-tap zoom unchanged.
// Not shipped.
const fs = require('fs');
const { JSDOM } = (() => { try { return require('jsdom'); } catch (e) { return require('/tmp/brtest/node_modules/jsdom'); } })();
const core = fs.readFileSync(__dirname + '/../reader-core.js', 'utf8');
let _r = fs.readFileSync(__dirname + '/../reader.js', 'utf8');
const _i = _r.lastIndexOf('})();');
const reader = _r.slice(0, _i) + 'window.__BR = S; window.__V = V;' + _r.slice(_i);
let fail = 0;
const chk = (n, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' ' + n); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 3000)) { if (fn()) return true; await sleep(50); }
  return false;
}
const P = (n) => 'Paragraph ' + n + ' of the interview has the subject explaining in considerable detail how the new season stays true to the games, what the cast filmed in the desert over the winter, and why he hopes the story continues beyond it.';
const html = `<!DOCTYPE html><html><head><title>Fallout Story</title>
<meta property="og:title" content="Story">
<meta property="og:image" content="https://cdn.example.com/hero-1200x80.jpg">
</head><body><main><article>
<h1>Fallout Story</h1>
<figure><img src="https://cdn.example.com/hero.jpg" alt="The Ghoul"></figure>
<p>${P(1)}</p><p>${P(2)}</p><p>${P(3)}</p><p>${P(4)}</p><p>${P(5)}</p><p>${P(6)}</p>
</article></main></body></html>`;

(async () => {
  const dom = new JSDOM(html, { url: 'https://www.example.com/story', pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = () => Promise.reject(new Error('offline'));
  w.eval(core); w.eval(reader);
  const S = w.__BR, V = w.__V;
  chk('settings init', await waitFor(() => !!S.settings));
  const pill = w.document.querySelector('#br-pill');
  pill.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true }));
  pill.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true }));
  chk('reader opens', await waitFor(() => S.open === true));
  const img = w.document.querySelector('#br-reader .br-hero img');
  const viewerOpen = () => { const v = w.document.querySelector('#br-viewer'); return !!v && v.classList.contains('br-on'); };
  const press = (target, x1, y1, x2, y2) => {
    target.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, clientX: x1, clientY: y1 }));
    target.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, clientX: x2, clientY: y2 }));
  };
  const openViewer = async () => {
    img.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    return waitFor(viewerOpen, 800);
  };

  chk('viewer opens', await openViewer());
  const v = w.document.querySelector('#br-viewer');
  const stage = v.querySelector('.br-vstage');
  const vimg = v.querySelector('img');
  const close = v.querySelector('.br-vclose');

  // 1. clean press ON the image: stays open (dblclick zoom path)
  press(vimg, 400, 300, 401, 300);
  await sleep(80);
  chk('clean press on image does not close', viewerOpen());

  // 2. short backdrop drag (<90px swipe threshold): stays open
  press(stage, 100, 100, 140, 100);
  await sleep(80);
  chk('short backdrop drag does not close', viewerOpen());

  // 3. clean backdrop press: closes
  press(stage, 100, 100, 102, 101);
  chk('click off image closes viewer', await waitFor(() => !viewerOpen(), 1200));

  // 4. ✕ press is not captured / not a drag; its click closes
  chk('viewer reopens', await openViewer());
  close.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, clientX: 850, clientY: 30 }));
  chk('close press starts no drag', V.dragStart === null && Object.keys(V.pointers).length === 0);
  close.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, clientX: 850, clientY: 30 }));
  close.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  chk('close button closes viewer', await waitFor(() => !viewerOpen(), 1200));

  // 5. swipe drag still closes
  chk('viewer reopens for swipe', await openViewer());
  press(stage, 100, 300, 260, 300);
  chk('swipe drag closes viewer', await waitFor(() => !viewerOpen(), 1200));

  // 6. double-click zoom still works; backdrop press closes zoomed
  chk('viewer reopens for zoom', await openViewer());
  stage.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  await sleep(80);
  chk('dblclick zooms', V.scale === 2.5);
  press(stage, 60, 60, 61, 60);
  chk('backdrop press closes zoomed viewer', await waitFor(() => !viewerOpen(), 1200));

  console.log(fail === 0 ? 'ALL PASS' : fail + ' FAILURES');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
