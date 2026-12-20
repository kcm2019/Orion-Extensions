# Architecture — YT Native Fullscreen for Orion

## What it is

A Firefox MV2 content-script extension for YouTube, built
for Orion on iOS/iPadOS (WebKit) and compatible with
Firefox desktop. Permissions: `storage`,
`*://*.youtube.com/*`, `*://sponsor.ajay.app/*`.

## Core mechanisms

- **Native fullscreen (iOS):** iPhone WebKit has no element
  fullscreen, so fullscreen is `video.webkitEnterFullscreen()`
  called synchronously inside a user gesture. The extension
  intercepts YouTube's fullscreen button, double-click, and
  the `f` key in capture phase, and patches the page world's
  `Element.prototype.requestFullscreen` so YouTube's own
  calls reroute to the native player.
- **Standard-API fallbacks (Firefox/desktop):** where the
  WebKit presentation API is absent, fullscreen uses
  `requestFullscreen()` on the player container and PiP
  uses `requestPictureInPicture()`. State checks cover
  both APIs.
- **Fullscreen intent gate:** the page-world patch honors a
  player `requestFullscreen` only when the content script
  has published a fresh (<3s) explicit-user-action timestamp
  on `<html>` dataset. Closing fullscreen clears it.
  Non-user requests (e.g. YouTube forcing fullscreen at
  video start) are swallowed and logged via a
  `ytnf-fs-blocked` DOM event. Adopted video elements also
  get `playsinline` enforced.
- **Force-fullscreen escalation:** after an explicit
  activation, timers verify fullscreen landed and escalate
  (presentation mode, then PiP→fullscreen). Any exit after
  the activation cancels escalation permanently for that
  activation.
- **Captions:** YouTube captions are an HTML layer, not
  native tracks. Tracks are read from
  `ytInitialPlayerResponse`, fetched as WebVTT, verified,
  and attached as blob-URL `<track>` elements so they show
  in the native player. Preferred track flips
  hidden→showing on fullscreen enter/exit. Known issue:
  caption fetches have failed on-device on at least one
  video; unfixed.
- **Overlay UI:** JS-built Apple-style chrome inside
  `#movie_player` (root `#ytnf-apple`): centre transport,
  glass bottom bar with scrubber, pills for
  volume/PiP/AirPlay/miniplayer/settings/fullscreen,
  settings drill-in panel. Overlay scaling handles the
  desktop-site layout viewport (~980px on iPhone) via
  measured zoom with transform fallback; the reset path
  must restore explicit 100% width/height (clearing inline
  right/bottom collapses the root to 0×0).
- **Intent lock:** explicit play/pause taps (button, centre
  tap, mouse click, space/k) and the state at
  fullscreen/PiP exit arm a 15s lock; contradicting
  external play/pause events are reverted (cap 20).
  Exempt: ads, scrubbing, hold-to-2×, end-of-video, new
  video/element. Sleep timer and scrub release set intent
  themselves.
- **Mobile layout layer:** Home/grid only. JS-driven
  activation (`html.ytnf-mobile`) because Request Desktop
  Website makes the layout viewport ~980px; two-column
  grid, enlarged text via shadow-root style injection,
  guide hiding. Fully inert on watch pages — watch pages
  are stock YouTube apart from the player overlay.
- **Floating player:** miniplayer-first custody with
  corner snap, pinch, double-tap size cycle, persisted
  geometry, swipe-down to float.
- **Extras:** quality lock, persistent speed, SponsorBlock,
  sleep timer, hold-to-2×, chapters + storyboard scrub
  preview (also on timeline hover), auto-resume /
  autoplay-on-load, auto-PiP on scroll, blank-page
  self-heal watchdog, update checker, diagnostics log.

## Verification

- `tests/harness.js`: Node vm-sandbox suite; stub quirks
  (timers, element factories) are documented in the suite.
- `tests/render/replica.html`: stock watch-page replica for
  Playwright render-matrix checks of overlay geometry at
  phone/iPad/desktop/split-view sizes, extension vs none.
- A green harness is build-verified only; on-device
  behavior in Orion/Firefox is the owner's verdict.
