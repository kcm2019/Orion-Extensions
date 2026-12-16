# Popup Blocker for Orion — v1.5.0

## What's new in v1.5.0 — scroll unlock

Websites lock scrolling behind paywalls and consent walls
(`overflow: hidden` on html/body, fixed-body tricks, lock
classes, and JS `wheel`/`touchmove` preventDefault handlers).
v1.5 removes those locks so the page scrolls again:

- **Auto (default)** — unlocks locks present at/near load
  (the paywall pattern) and any lock you try to scroll against
  twice. A lock that appears right after your tap — a menu or
  modal you opened — is left alone until you try to scroll.
  Pages that fit the screen (app shells) are never touched.
- **Always** — every lock is removed immediately.
- **Off** — locks are left exactly as the site made them.
- The page hook forces root-level (`window`/`document`/body)
  `wheel`/`touchmove` handlers passive, so JS scroll locks
  cannot preventDefault scrolling; element handlers (maps,
  carousels) are untouched. CSS locks are overridden with an
  `!important` sheet plus inline-style and lock-class cleanup,
  re-applied by a mutation observer when the site re-locks.
  The fixed-body negative-top trick restores your reading
  position instead of jumping to the top.
- A quiet "Scroll unlocked" capsule confirms it once per page;
  the panel shows the lock state with **Keep Locked Here**
  (per-site opt-out) / **Unlock Now**. The Auto/Always/Off
  control is in the panel, toolbar popup, and Settings.
- Note: unlocking restores scrolling; it does not remove the
  paywall overlay itself or load article text the site never
  sent. Pair with an element blocker for the overlay.
- The example Verge article did not reproduce a lock in an
  anonymous desktop session (metered paywalls are session/
  region dependent), so this is built against the standard
  lock mechanisms and needs an on-device check where the lock
  actually appears.

Remove the old version in Orion before installing v1.5.

---

## What's new in v1.4.0 — Apple-style usability, visuals, motion

The blocking engine (`page-hook.js`) is **untouched**; this is
the UX layer plus gap-filling. No new permissions.

- **Glass UI, light + dark.** Liquid-glass materials
  (`backdrop-filter` blur/saturate, hairlines, specular edge),
  iOS semantic colours with system blue as the single accent
  and red demoted to the glyph/count/destructive actions,
  `-apple-system` type scale, continuous-corner radii, inset
  grouped lists, inline SVG glyph (no emoji). Degrades to
  opaque under `prefers-reduced-transparency`.
- **One morphing capsule.** The pill and badge are a single
  element that springs in, then collapses Dynamic-Island-style
  to a count badge (44pt hit area). Count rolls on increment,
  one subtle pulse per new block, panel grows from the anchor
  (bottom sheet with grabber + scrim on narrow screens).
  `prefers-reduced-motion` swaps movement for short fades.
- **Settings exist before anything is blocked.** A toolbar
  popup (`popup.html`: site, mode segmented control, allow
  switch, 10-minute grant, per-site mode, blocked-in-this-tab
  count) and a Settings page (`options.html`: today/7-day
  stats, most-blocked hosts, searchable allowlist with remove,
  site overrides, temporary grants, capped local history with
  Clear History, update check). If Orion's toolbar popup is
  unreliable, nothing is lost — the in-page panel and Settings
  carry the same controls, and the panel footer opens Settings.
- **Allow for 10 minutes.** Timed per-site grants with a
  countdown bar, stored with an expiry timestamp, auto-expiring
  even across reloads. Per-site Strict/Smart override alongside
  the global mode. One shared settings schema (`opb_settings`,
  migrated from the old loose keys) in `opb-core.js`, used by
  panel, popup, and Settings; changes reach open pages live
  via `storage.onChanged` (message fallback included).
- **Grouped, plain-language entries.** Blocks group by host
  ("ads.example.com ×7", expandable), relative time with clock
  time, one plain sentence for why it was blocked with the
  technical note under Details, monogram tiles (no favicon
  fetching, nothing leaks), swipe left to dismiss / right to
  open, long-press context menu, copy confirms in place.
- **Panel ergonomics + accessibility.** Tap-outside and Escape
  dismiss, swipe-down sheet dismissal with finger tracking,
  drag-to-reposition popover remembered per orientation,
  safe-area aware on all sides, 44pt targets everywhere,
  `role="dialog"`, labelled controls, throttled VoiceOver
  announcements, visible focus, relative units for Dynamic
  Type / 200% zoom.
- **Storm coalescing.** Counts tick without re-animating, list
  re-renders coalesce, announcements throttle to one per 3s,
  and the capsule does not re-expand after dismissal unless a
  new host appears. First block explains itself once.
- **Toolbar badge.** Blocked count for the tab on the toolbar
  button (feature-detected; silently absent if Orion lacks it).
- **Local history.** Last 200 blocks (time, host, kind) in
  storage for the stats above. Nothing leaves the device.

### Honest limits (v1.4)

- Build-verified only: harness 39/39 (31 engine tests
  unchanged + 8 core-logic tests) and DOM-stub smoke runs of
  the popup/Settings scripts. No on-device Orion behaviour has
  been observed for the new UI.
- Orion's toolbar popup and `browserAction` badge are
  beta-API surface; both are feature-detected with fallbacks,
  but whether they render in Orion needs a device test.
- `backdrop-filter` over arbitrary page content, sheet
  gestures vs. list scrolling, and long-press timing are
  WebKit behaviours the harness cannot prove.
- Cross-origin frame realms still rely on their own
  content-script injection; the redirect shield only knows
  hosts the page first tried to pop.

### On-device test checklist (v1.4)

1. Install over v1.3 (remove old first); open a clean page —
   no UI should appear. Open the toolbar popup: site, mode,
   and "No popups blocked in this tab yet" should show.
2. On atlantic.bz, tap page text: capsule springs in (glass,
   red glyph, count), shrinks to badge after ~4s; tap badge:
   panel/sheet opens grouped by host with plain-language
   reasons. Try swipe-left on an entry, long-press menu,
   tap-outside and Escape dismissal.
3. Toggle Smart/Strict in the popup and confirm the open page
   obeys without reload; allow the site for 10 minutes and
   watch the countdown; end it early.
4. Settings page: stats increment, allowlist search/remove
   works, Clear History empties stats.
5. Light and dark mode; Reduce Motion and Reduce Transparency
   in iOS Settings; larger text size.
6. Popup storm page: capsule should not flap; count ticks,
   badge pulses once per block.

Remove the old version in Orion before installing v1.4.

---

## What's new in v1.3.0 — stronger blocking

Built from a live reproduction on atlantic.bz (Dec 1, 2026):
a click on a plain paragraph opened a new tab to an ad host,
and tabs were also redirected there in-tab with no click.

- **Gesture scoping (Smart mode)** — a gesture only counts for
  `window.open` if it landed on something interactive (link,
  button, input, select, textarea). Popups fired from clicks
  on text, divs, or the video element are blocked even in
  Smart, noted as "popunder: opened from a click on a
  non-interactive element". Strict is unchanged (blocks all).
- **Synchronous frame defence** — `document.createElement`
  and DOM insertion methods wrap a new frame's
  `contentWindow.open` the moment the frame exists, closing
  the same-task "create iframe, grab pristine open, call it"
  race the 750 ms scanner could never win.
- **Self-replication** — the hook injects itself into
  accessible same-origin frame documents (about:blank,
  srcdoc, blob: realms), giving those realms the full hook;
  their blocks report to the top panel as frame blocks.
- **`<base target>` counts** — a page-level
  `<base target="_blank">` makes targetless links open new
  tabs; those are now blocked in both modes. `<area>`
  image-map popups are treated like links.
- **Redirect shield (background)** — new `webRequest` /
  `webRequestBlocking` permissions. Content reports each
  blocked popup's host; a same-tab navigation to that host
  within 5 minutes is cancelled and shown in the panel as a
  stopped redirect. Genuine link clicks (reported as
  nav-intents), the panel's "Current tab" open, and
  same-host navigation always pass. Fail-open: any error or
  missing API lets navigation proceed.
- **Hook status line** — the panel now shows "Page hook not
  detected here" when the page-world hook never checked in,
  so a dead-hook page is diagnosable at a glance.
- The v1.2 update checker is unchanged.

Remove the old version in Orion before installing v1.3.

---

## What's new in v1.2.0 — the update checker

- **In-extension update checker** (`update-check.js`). The
  extension now discovers newer versions by itself — see
  **Updates** below. Blocking behaviour is exactly as in v1.1;
  nothing about how popups are intercepted has changed.

Remove the old version in Orion before installing v1.2.

---

## Updates

- `update-check.js` polls a Firefox-style update manifest
  (`updates.json`) — by default
  `https://raw.githubusercontent.com/kcm2019/Orion-Extensions/main/updates.json`,
  overridable via the `upd_feed_url` key in `storage.local` —
  at most once every 12 hours (background startup + top-page
  load, throttled in storage), plus on demand.
- If a newer version is found, the expanded **Popup blocked**
  panel shows a footer row: **Update available: vX.Y.Z** with a
  **Download** button and a ✕ to dismiss that version. Download
  goes through the background script's privileged `tabs.create`
  path (the same one used for **Open** on a blocked popup), so
  the blocker never blocks its own update.
- A **Check for updates** button in the same panel footer runs a
  check immediately and reports inline: *Update available: v…*,
  *You're on the latest version (v…)*, or *Couldn't check for
  updates (feed unreachable)*.
- The checker can only *offer* an update — no WebExtension API
  lets an extension install a new version of itself. Download
  opens the new `.xpi` and you install it from file in Orion,
  as before.
- **Private-repo caveat:** the Orion-Extensions repo is private,
  so the default feed may be unreachable (404) without a login.
  Auto checks then fail silently; a manual check says so
  honestly instead of claiming you're up to date.
- Note: the panel only appears after a popup has been blocked
  on the page — if nothing was blocked, there's no panel and
  the update row / manual check aren't visible on that page.

---

## What's new in v1.1 — the click-hijack shield

Built for streaming/popunder sites, where v1.0's two intercepts
(`window.open` + real `_blank` clicks) get routed around:

- **Prototype intercepts.** `HTMLElement.prototype.click`,
  `HTMLFormElement.prototype.submit` (which fires *no* submit
  event), and `EventTarget.prototype.dispatchEvent` for anchors
  are all guarded — so popups launched from detached, never-added
  anchors or synthetic events are blocked too. Panel notes say
  which trick was used.
- **href-swap guard.** The anchor + href seen at pointerdown is
  compared at click time; if the site swapped the destination in
  between, the click is blocked in both modes ("href swapped
  after mousedown").
- **Overlay guard.** A `_blank` anchor covering ≥70% of the
  viewport — the click-anywhere popunder layer over the player —
  is blocked even in Smart mode ("full-screen overlay link").
- **Iframe patcher.** A MutationObserver + scan wraps
  `contentWindow.open` on accessible frames (helped by
  `match_about_blank`), closing the "grab a pristine
  `window.open` from a fresh about:blank iframe" trick.
- **Robust injection.** The hook is now fetched in the extension
  context and injected inline first (a strict page CSP could
  silently refuse v1.0's `<script src>`), with a `hook-ready`
  handshake and src / eval fallbacks if it doesn't check in.

Remove the old version in Orion before installing v1.1.

---

# v1.0.0 notes

Firefox MV2 extension for Orion (iOS/macOS). Blocks popups on every
site and tells you on the page itself, with a way back in.

## Core

- `page-hook.js` is injected into the page world at
  `document_start` and overrides `window.open()` before site
  scripts run. Blocked calls return `null`, exactly like a native
  popup blocker.
- A blocked attempt shows a red pill on the current page:
  **🚫 Popup blocked · N — tap to view**.
- Tapping the pill expands a panel listing every popup blocked on
  this page (newest first): domain, full URL, how it was attempted
  (`window.open` / `link` / `form`) and when. Each entry has
  **Dismiss**.

## Extras (all included, as picked)

- **A — Smart mode toggle.** Panel button switches Strict ⇄ Smart.
  Strict (default) blocks everything. Smart allows a `window.open`
  that happens while you are actually tapping/typing, and allows
  trusted `_blank` clicks, while still blocking automatic and
  synthetic ones.
- **B — Per-site allowlist.** "Always allow this site" in the panel
  saves the current hostname; popups there open normally. Tap again
  to undo. Saved in `browser.storage.local`.
- **C — `_blank` hijacks.** Links and forms with `target="_blank"`
  (or a named target) are blocked and listed the same way, not just
  `window.open()`.
- **D — Extra open modes.** Per entry: **Open** (new tab, via the
  background script's `tabs.create`; falls back to the page hook's
  one-time native open if Orion won't do `tabs.create`),
  **Current tab**, and **Copy URL**. Only http/https URLs can be
  opened — `javascript:`/`data:` popups are listed but not openable.
- **E — Sticky counter.** The pill shrinks after ~4s to a small red
  count badge that stays on screen until you leave the page or
  clear the list, so later blocks aren't missed.
- **F — `about:blank` tracking.** A blocked blank popup gets a fake
  window handle. If the site tries to navigate that handle, the
  panel entry updates from `about:blank (waiting…)` to the real
  destination and its buttons enable.

Subframe (iframe) popup attempts are forwarded to the top page's
panel and marked "via iframe <host>".

## Install (Orion iOS)

1. Download the `.zip` (don't unzip it).
2. Orion → Settings → Extensions → turn **Firefox extensions** on.
3. ••• → Extensions → **+** → Install from File → pick the `.zip`
   (or the `.xpi`), enable it, refresh the page.

## Test checklist (on device)

1. A site that auto-opens a popup on load → pill appears, count 1.
2. Tap the pill → panel lists the URL; **Open** opens it in a tab.
3. Wait on the pill without tapping → it shrinks to the count badge
   after ~4s; badge tap reopens the panel.
4. Switch to **Smart**, tap a site's own "open in new window"
   button → allowed; an auto popup on the same page → blocked.
5. **Always allow this site** → reload → popups open; undo it.
6. A `target=_blank` ad link in Strict → blocked and listed as
   `link`.
7. **Current tab** and **Copy URL** on an entry.
8. A streaming-style site that opens `about:blank` then redirects
   it → entry updates to the real URL (this is the F test — if it
   stays "waiting…", the site navigates the popup a way the fake
   handle can't see; tell me and I'll log which).

## Honest limits

- Orion iOS extension support is beta (~70% of the WebExtensions
  API). `tabs.create` and `storage` are the two APIs this build
  depends on beyond content scripts; both have fallbacks, but
  whether storage persists across Orion restarts is part of what
  the test above answers.
- A site that expects its popup handle for OAuth/payment
  postMessage traffic will break while blocked — that's what the
  per-site allowlist (B) is for.
- Popups a site opens from a service worker or via browser UI
  (not page JS) can't be intercepted by any extension.
- Build-verified only (syntax + harness) until your on-device test.
