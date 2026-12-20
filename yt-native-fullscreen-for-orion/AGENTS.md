# AGENTS.md — YT Native Fullscreen for Orion

Firefox Manifest V2 extension that gives YouTube an Apple-style
player overlay, native iOS fullscreen, and desktop/Firefox
compatibility. Read `context/architecture.md` before changing
anything; keep it current in the same round as any change that
alters architecture, behavior rules, or build steps.

## Layout

- `content.js` — the whole extension logic (single content
  script, one IIFE). Shipped.
- `player.css` — paint-only stylesheet. Shipped. Hard rule:
  no `display:none`, `visibility:hidden`, `opacity:0`, or
  `pointer-events:none` (harness-enforced). Hiding/layout is
  done from JS-injected styles in `content.js`.
- `update-check.js` — update checker against the repo feed.
- `manifest.json`, `README.md`, `icons/` — shipped.
- `tests/harness.js` — Node test suite (vm sandbox stubs).
  Not shipped. Run: `node tests/harness.js`.
- `tests/render/` — watch-page replica + Playwright render
  matrix for overlay geometry. Not shipped.

## Release checklist (every version)

1. Bump version in four places: `manifest.json`, `VERSION`
   in `content.js`, README package filename, and the harness
   pins (manifest assertion, diagnostics assertion, update
   feed stub must stay one version ahead).
2. Harness green, all tests.
3. Zip `manifest.json update-check.js content.js player.css
   README.md icons/icon48.png icons/icon96.png` as
   `yt-native-fullscreen-orion-<version>.zip`; copy
   byte-identically to `.xpi`. Report size + SHA-256.
4. Append the version to the update feed (`updates.json`
   in the extensions repo) and push source in one batched
   upload.

## Locked behavior rules (do not regress)

- Watch page below/around the player is 100% stock YouTube.
  No stacking, no Recommended/Comments tabs, no rail
  custody/scaling, no below-player styling without a fresh
  explicit request from the owner.
- Mobile layout layer applies to Home/grid only; it is fully
  inert on watch pages.
- Touch tap on the video toggles only the overlay UI, never
  pauses (centre-tap-when-hidden and the tap-to-pause pref
  excepted). Mouse/pen click toggles play/pause.
- Intent lock: only the user's tap changes play state;
  external play/pause flips are reverted for 15s.
- Fullscreen intent gate: fullscreen only on an explicit
  user action; closing fullscreen clears intent and blocks
  re-fullscreen until the next click.
- Auto-PiP on fullscreen-exit/tab-hide must never return
  (breaks background playback). Scroll-triggered auto-PiP
  is separate and allowed.
- Load behaviors (auto-resume/autoplay) never run inside
  `adoptVideo()` — only on genuine load signals.
- Never scale YouTube container hosts with
  zoom/transform/width compensation.
- Approved dark-mode overlay values are frozen; fix around
  them, don't restyle.
