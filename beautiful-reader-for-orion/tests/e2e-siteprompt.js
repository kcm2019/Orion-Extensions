// v1.21.5: the site prompt, reworked per Kurt's screenshot
// + spec. It replaces the old block-only prompt ("Don't
// want to use reader on this site? [Block site]") with
// "Want to use reader always on this site?" and TWO
// answers: Always use (host joins the Always Open list)
// and Block site (host joins the global blocklist, reader
// closes). Same appearance rules as the old prompt: shown
// when the reader opens on a site that is on neither
// list, once per page load; never for library articles,
// blocked hosts, social-excluded hosts, or hosts already
// on the Always Open list.
const fs = require('fs');
const { JSDOM } = require('/tmp/brtest/node_modules/jsdom');
const core = fs.readFileSync(__dirname + '/../reader-core.js', 'utf8');
let _r = fs.readFileSync(__dirname + '/../reader.js', 'utf8');
const _i = _r.lastIndexOf('})();');
const reader = _r.slice(0, _i) + 'window.__BR = S;window.__open = openReader;' + _r.slice(_i);
let fail = 0;
const chk = (n, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' ' + n); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 4000)) { if (fn()) return true; await sleep(50); }
  return false;
}
const BODY = 'The city council met for nine hours on Tuesday to debate the proposal, with residents lining up around the block to speak against the plan and organizers presenting a petition with tens of thousands of signatures from neighbors across the south side of the city who use the forest every week.';
const TAILS = ['The hearing adjourned without a vote.', 'Reporters gathered outside in the rain.', 'A second session is scheduled for Friday.', 'The mayor declined to comment afterward.', 'Organizers promised to return in force.'];
const articleHtml = `<!DOCTYPE html><html><head><title>A Long Article About The Forest Fight</title></head><body><article>
<h1>A Long Article About The Forest Fight</h1>
${TAILS.map(t => '<p>' + t + ' ' + BODY + '</p>').join('\n')}
</article></body></html>`;

async function runReader(url, seed) {
  const dom = new JSDOM(articleHtml, { url, pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = () => Promise.reject(new Error('offline'));
  if (seed) Object.keys(seed).forEach(k => { try { w.localStorage.setItem(k, JSON.stringify(seed[k])); } catch (e) {} });
  w.eval(core); w.eval(reader);
  await waitFor(() => !!w.__BR.settings);
  return w;
}

(async () => {
  // 1. Fresh site on neither list: prompt appears with the
  // new wording and both options.
  const w1 = await runReader('https://example.com/forest-story/');
  w1.__open();
  chk('reader opens', await waitFor(() => w1.__BR.open === true));
  chk('prompt appears', await waitFor(() => !!w1.document.querySelector('#br-siteprompt')));
  const card = w1.document.querySelector('#br-siteprompt');
  const txt = card.querySelector('.br-sp-text');
  chk('prompt wording', !!txt && txt.textContent === 'Want to use reader always on this site?');
  const alwaysBtn = card.querySelector('.br-sp-always');
  const blockBtn = card.querySelector('.br-sp-block');
  chk('Always use option present', !!alwaysBtn && alwaysBtn.textContent === 'Always use');
  chk('Block site option present', !!blockBtn && blockBtn.textContent === 'Block site');

  // 2. Always use: host joins the Always Open list, prompt goes away, reader stays open.
  alwaysBtn.dispatchEvent(new w1.MouseEvent('click', { bubbles: true, cancelable: true }));
  await sleep(120);
  chk('always: host added to Always Open list', w1.__BR.autoSites.indexOf('example.com') >= 0);
  chk('always: reader stays open', w1.__BR.open === true);
  chk('always: prompt dismissed', await waitFor(() => !w1.document.querySelector('#br-siteprompt'), 1500));

  // 3. Host already on the Always Open list: no prompt.
  const w2 = await runReader('https://example.com/forest-story/', { 'br:br.autoSites.v1': ['example.com'] });
  w2.__open();
  chk('listed: reader opens', await waitFor(() => w2.__BR.open === true));
  await sleep(1600);
  chk('listed: no prompt', !w2.document.querySelector('#br-siteprompt'));

  // 4. Block site: host joins the blocklist, drops off
  // Always Open, reader closes.
  const w3 = await runReader('https://news.example.org/story/');
  w3.__open();
  chk('block: reader opens', await waitFor(() => w3.__BR.open === true));
  chk('block: prompt appears', await waitFor(() => !!w3.document.querySelector('#br-siteprompt')));
  w3.document.querySelector('.br-sp-block').dispatchEvent(new w3.MouseEvent('click', { bubbles: true, cancelable: true }));
  await sleep(200);
  chk('block: host added to blocklist', w3.__BR.blocklist.indexOf('news.example.org') >= 0);
  chk('block: host not on Always Open list', w3.__BR.autoSites.indexOf('news.example.org') < 0);
  chk('block: reader closed', w3.__BR.open === false);

  // 5. Dismiss (x): prompt goes away, neither list changes.
  const w4 = await runReader('https://blog.example.net/post/');
  w4.__open();
  chk('dismiss: prompt appears', await waitFor(() => !!w4.document.querySelector('#br-siteprompt')));
  w4.document.querySelector('.br-sp-x').dispatchEvent(new w4.MouseEvent('click', { bubbles: true, cancelable: true }));
  chk('dismiss: prompt removed', await waitFor(() => !w4.document.querySelector('#br-siteprompt'), 1500));
  chk('dismiss: neither list changed', w4.__BR.autoSites.indexOf('blog.example.net') < 0 && w4.__BR.blocklist.indexOf('blog.example.net') < 0);
  chk('dismiss: reader stays open', w4.__BR.open === true);

  console.log(fail ? ('FAILURES: ' + fail) : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
