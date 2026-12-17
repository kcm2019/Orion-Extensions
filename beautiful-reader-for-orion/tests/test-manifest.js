// v1.21.8: manifest shape for WebKit/iOS hosts (Navi) plus
// version consistency across the files that carry a version.
// Not shipped.
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..');
let fail = 0;
const chk = (n, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' ' + n); if (!ok) fail++; };

const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
chk('manifest_version 2', manifest.manifest_version === 2);
chk('background scripts present',
  Array.isArray(manifest.background.scripts) &&
  manifest.background.scripts.includes('update-check.js') &&
  manifest.background.scripts.includes('br-background.js'));
chk('background non-persistent (iOS/iPadOS WebKit requirement)',
  manifest.background.persistent === false);
for (const f of manifest.background.scripts) {
  chk('background script exists: ' + f, fs.existsSync(path.join(dir, f)));
}
for (const cs of manifest.content_scripts) {
  for (const f of cs.js) chk('content script exists: ' + f, fs.existsSync(path.join(dir, f)));
}
chk('popup exists', fs.existsSync(path.join(dir, manifest.browser_action.default_popup)));
for (const size of Object.keys(manifest.icons)) {
  chk('icon exists: ' + manifest.icons[size], fs.existsSync(path.join(dir, manifest.icons[size])));
}

const v = manifest.version;
const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
chk('package.json version matches manifest', pkg.version === v);
chk('update-check VERSION matches manifest',
  fs.readFileSync(path.join(dir, 'update-check.js'), 'utf8').includes("var VERSION = '" + v + "';"));
chk('popup.html version matches manifest',
  fs.readFileSync(path.join(dir, 'popup.html'), 'utf8').includes('Current version: ' + v));
chk('popup.js export version matches manifest',
  fs.readFileSync(path.join(dir, 'popup.js'), 'utf8').includes("version: '" + v + "', exportedAt"));
chk('README title version matches manifest',
  fs.readFileSync(path.join(dir, 'README.md'), 'utf8').startsWith('# Beautiful Reader for Orion — v' + v));

console.log(fail ? ('FAILURES: ' + fail) : 'ALL PASS');
process.exit(fail ? 1 : 0);
