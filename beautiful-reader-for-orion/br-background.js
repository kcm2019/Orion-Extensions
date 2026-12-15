/* br-background.js — Beautiful Reader v1.10.0. Exists for one job:
 * cancel forced navigations to anti-adblock wall hosts
 * (error-report.com / getadmiral.com / admiral.digital) at the
 * network layer, so when a wall script gives up on overlays and
 * dialogs and tries to send the tab to the standalone wall page,
 * the tab simply stays on the article. Covers JS redirects and
 * server 302s. Defensive: if webRequest is unavailable, nothing
 * else in the extension depends on this file. */
(function () {
  'use strict';
  function handleFetchHelper(url) {
    return fetch(url, { credentials: 'include', redirect: 'follow' })
      .then(function (resp) {
        var finalUrl = resp.url || url;
        var stText = resp.statusText || '';
        return resp.text().then(function (html) {
          var errMsg = !resp.ok ? ('HTTP ' + resp.status + (stText ? ' ' + stText : '')) : '';
          return { ok: resp.ok, status: resp.status, statusText: stText, finalUrl: finalUrl, html: html, error: errMsg };
        });
      })
      .catch(function (err) {
        return { ok: false, status: 0, statusText: '', error: String((err && err.message) || err || 'Fetch failed'), html: '' };
      });
  }
  function handleFetchImage(url) {
    return fetch(url, { credentials: 'omit', redirect: 'follow' })
      .then(function (resp) {
        if (!resp.ok) return { ok: false };
        return resp.blob().then(function (blob) {
          return new Promise(function (resolve) {
            var fr = new FileReader();
            fr.onloadend = function () { resolve({ ok: !!fr.result, dataUrl: fr.result || '' }); };
            fr.onerror = function () { resolve({ ok: false }); };
            fr.readAsDataURL(blob);
          });
        });
      })
      .catch(function () { return { ok: false }; });
  }
  try {
    var rtApi = null;
    try { if (typeof browser !== 'undefined' && browser.runtime && browser.tabs) rtApi = browser; } catch (e) {}
    if (!rtApi) { try { if (typeof chrome !== 'undefined' && chrome.runtime && chrome.tabs) rtApi = chrome; } catch (e) {} }
    if (rtApi && rtApi.runtime) {
      var bgIsBrowser = (typeof browser !== 'undefined' && rtApi === browser);
      if (rtApi.runtime.onConnect) {
        rtApi.runtime.onConnect.addListener(function (port) {
          if (!port || port.name !== 'br:bg') return;
          port.onMessage.addListener(function (msg) {
            if (!msg || !msg.id) return;
            if (msg.type === 'br:fetchHelperArticle' && /^https:\/\/(freedium-mirror\.cfd|periscope\.corsfix\.com)\//i.test(msg.url || '')) {
              handleFetchHelper(msg.url).then(function (res) {
                try { port.postMessage({ id: msg.id, res: res }); } catch (e) {}
              });
            } else if (msg.type === 'br:fetchImageDataUrl' && /^https?:\/\//i.test(msg.url || '')) {
              handleFetchImage(msg.url).then(function (res) {
                try { port.postMessage({ id: msg.id, res: res }); } catch (e) {}
              });
            }
          });
        });
      }
      if (rtApi.runtime.onMessage) {
        rtApi.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
          if (msg && msg.type === 'br:openTab' && /^https?:\/\//i.test(msg.url || '')) {
            try {
              if (bgIsBrowser) {
                var tp = rtApi.tabs.create({ url: msg.url });
                if (tp && tp.then) return tp.then(function () { return { ok: true }; }, function () { return { ok: false }; });
                return Promise.resolve({ ok: true });
              }
              rtApi.tabs.create({ url: msg.url }, function () {
                var err = rtApi.runtime && rtApi.runtime.lastError;
                try { sendResponse({ ok: !err }); } catch (e) {}
              });
              return true;
            } catch (e) {
              try { if (!bgIsBrowser && sendResponse) sendResponse({ ok: false }); } catch (e2) {}
              return bgIsBrowser ? Promise.resolve({ ok: false }) : false;
            }
          }
          if (msg && msg.type === 'br:fetchHelperArticle' && /^https:\/\/(freedium-mirror\.cfd|periscope\.corsfix\.com)\//i.test(msg.url || '')) {
            var fp = handleFetchHelper(msg.url);
            if (bgIsBrowser) return fp;
            fp.then(function (res) { try { sendResponse(res); } catch (e) {} });
            return true;
          }
          if (msg && msg.type === 'br:fetchImageDataUrl' && /^https?:\/\//i.test(msg.url || '')) {
            var ip = handleFetchImage(msg.url);
            if (bgIsBrowser) return ip;
            ip.then(function (res) { try { sendResponse(res); } catch (e) {} });
            return true;
          }
          return undefined;
        });
      }
    }
  } catch (e) {}
  var api = null;
  try { if (typeof browser !== 'undefined' && browser.webRequest) api = browser; } catch (e) {}
  if (!api) { try { if (typeof chrome !== 'undefined' && chrome.webRequest) api = chrome; } catch (e) {} }
  if (!api) return;
  var urls = ['*://*.error-report.com/*', '*://*.getadmiral.com/*', '*://*.admiral.digital/*'];
  try {
    api.webRequest.onBeforeRequest.addListener(function (details) {
      return { cancel: true };
    }, { urls: urls, types: ['main_frame', 'sub_frame'] }, ['blocking']);
  } catch (e) {}
})();
