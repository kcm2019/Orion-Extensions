// v1.21.6: trackpad two-finger swipe back/forward in Firefox.
// The reader overlay must NOT contain horizontal overscroll
// (overscroll-behavior: contain disables native horizontal
// swipe navigation), while vertical stays contained and inner
// horizontal scrollers contain x so reaching their edge never
// navigates away. Not shipped.
const fs = require('fs');
const path = require('path');
const { JSDOM } = (() => { try { return require('jsdom'); } catch (e) { return require('/tmp/brtest/node_modules/jsdom'); } })();
const dir = path.join(__dirname, '..') + '/';
const core = fs.readFileSync(dir + 'reader-core.js', 'utf8');
let _r = fs.readFileSync(dir + 'reader.js', 'utf8');
const _i = _r.lastIndexOf('})();');
const reader = _r.slice(0, _i) + 'window.__BR = S; window.__force = forceOpenReader; ' + _r.slice(_i);
let fail = 0;
const chk = (n, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' ' + n); if (!ok) fail++; };

const para = '<p>The city council met for nine hours on Tuesday to debate the proposal, with residents lining up around the block to speak against the plan and organizers presenting a petition with tens of thousands of signatures from neighbors across the south side of the city.</p>';
const html = `<!DOCTYPE html><html><head><title>Forest Fight — Site</title></head><body><article><h1>Forest Fight</h1>${para.repeat(12)}</article></body></html>`;
const dom = new JSDOM(html, { url: 'https://example.com/forest-story', pretendToBeVisual: true, runScripts: 'outside-only' });
const w = dom.window;
w.fetch = () => Promise.reject(new Error('offline'));
w.eval(core); w.eval(reader);

setTimeout(() => {
  w.__force();
  setTimeout(() => {
    chk('reader opens', w.__BR.open === true);
    const css = Array.from(w.document.querySelectorAll('style'))
      .map((s) => s.textContent).join('\n');
    const rule = (sel) => {
      const m = css.match(new RegExp(sel.replace(/[.#]/g, '\\$&') + '\\{[^}]*\\}'));
      return m ? m[0] : '';
    };
    chk('reader overscroll x auto / y contain (swipe nav chains to browser)',
      rule('#br-reader').includes('overscroll-behavior:auto contain'));
    chk('reader does not contain both axes',
      !/#br-reader\{[^}]*overscroll-behavior:contain[;}]/.test(css));
    for (const sel of ['.br-gallery', '.br-tablewrap', '.br-math']) {
      chk(sel + ' contains x (edge scroll never navigates)',
        rule(sel).includes('overscroll-behavior-x:contain'));
    }
    chk('.br-body pre contains x',
      /\.br-body pre\{[^}]*overscroll-behavior-x:contain/.test(css));
    chk('.br-body table contains x',
      /\.br-body table\{[^}]*overscroll-behavior-x:contain/.test(css));
    chk('sheet contains both axes',
      /\.br-sheet\{[^}]*overscroll-behavior:contain/.test(css));
    console.log(fail ? ('FAILURES: ' + fail) : 'ALL PASS');
    process.exit(fail ? 1 : 0);
  }, 700);
}, 600);
