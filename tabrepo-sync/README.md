# TabRepo Sync

Sync your open browser tabs to a **private GitHub repository** — one plain-text
file per device, auto-committed by the extension. Open another device's file to
view its tabs, or restore them all, windows and pinned tabs included.

Firefox MV2 WebExtension (Firefox desktop first; structure is Orion-compatible,
see “Honest limits” below).

## Layout in the repo

```
devices/<device-name>.txt     ← one per device; a device only ever writes its own file
snapshots/<device-name>-<yyyy-mm-dd-hhmmss>.txt   ← manual snapshots, never overwritten
```

## Setup

1. Create a **private** GitHub repo to hold the tab files (any name, e.g. `tab-sync`).
   It can be empty.
2. Create a **fine-grained personal access token**:
   GitHub → Settings → Developer settings → Personal access tokens →
   Fine-grained tokens → Generate new token.
   - **Repository access:** Only select repositories → pick your tab-sync repo.
   - **Permissions → Repository permissions → Contents: Read and write.**
   - Nothing else is required. Set an expiry you're comfortable with.
3. Install the extension, open its **Settings** page, and paste the token.
4. Click **Test Connection** (should show your GitHub username), then
   **Load My Repos** and pick the repo. The branch defaults to the repo's
   default branch.
5. Confirm the **device name** — it is auto-generated (e.g. “Firefox on Mac”)
   and decides this device's file name. Rename it to anything you like; the
   file is renamed on the next sync, and Settings offers to delete the old
   device file after a successful rename sync.
6. Save. Repeat on each device with the same token (or one token per device)
   and the same repo, giving each device its own name.

The token lives only in each browser's local extension storage. It is never
written to the repo.

## How syncing works

Sync is **interval-based**, not per-keystroke:

- Tab and window changes only mark the device as *dirty*.
- A periodic check runs every **1 / 5 / 15 / 30 minutes** (your choice in
  Settings; default 5). It commits **only if** the device is dirty **and** the
  tab list actually changed since the last commit.
- **Sync Now** in the popup commits immediately.
- Closing the last browser window and starting the browser with unsynced
  changes also trigger a sync attempt.
- **Pause sync** (popup or Settings) stops automatic commits. Sync Now still
  works while paused.

Each commit is made through GitHub's Contents API, with a message like
`TabRepo sync: Firefox on Mac (23 tabs)`.

### What's in each file

A small header (device name, device id, last-updated time, browser, tab and
closed counts), then one section per window:

```
## Window 1
- [pinned] Gmail	https://mail.google.com/...
- Example page	https://example.com/

## Recently Closed
- [closed 2026-12-02T05:00:00.000Z] Something you closed	https://…
```

Up to 25 recently closed tabs/windows are included. Titles and URLs are
separated by a tab character so the extension can parse the file back exactly.

## Viewing and restoring other devices

The popup lists every device file in the repo (newest info from the file
headers: name, file, last updated, tab count). Expand a device to see its
windows and tabs; click any tab to open it. **Full Restore** on a device
recreates that device's windows — one browser window per synced window, with
pinned tabs re-pinned. Other devices' files are never modified.

The popup also has **search across all devices** and a **duplicate URLs**
view showing pages open in more than one place.

**Snapshots:** the Snapshot button writes a timestamped copy under
`snapshots/` that automatic sync never touches.

## Exclusions

- Private/incognito windows are **never** synced.
- Non-http(s) pages (`about:`, `file:`, extension pages, …) are **never** synced.
- Settings has a **domain blocklist**: one domain per line; a listed domain and
  all its subdomains are excluded (e.g. `bank.com` also blocks `login.bank.com`).

## Encryption (optional)

Set a **passphrase** in Settings and the tab list (titles + URLs) in this
device's file is encrypted with **AES-GCM**, key derived from the passphrase
via **PBKDF2-SHA256 (200,000 iterations)** with a random salt and IV per write.
Enter the same passphrase on your other devices so they can view, search, and
restore these tabs; with a missing or wrong passphrase the device simply shows
as **Locked**.

**Tradeoff:** the file header — device name, tab count, and last-updated
time — stays readable in the repo. Only the tab list itself is encrypted.
If you forget the passphrase, the synced tabs cannot be recovered.

## Honest limits

- **Not real-time.** There is no push from GitHub to the extension. Other
  devices appear when the popup opens or refreshes, and a device's file is
  only as fresh as its last interval commit.
- **Commit history grows.** Every sync is a real commit in the repo. The
  interval + change-detection model keeps this modest, but the repo is a log,
  not a database.
- **GitHub API limits apply** (authenticated rate limits are far above what
  interval sync uses).
- **Full Restore needs a desktop browser** with real windows; pinned/window
  structure can't be recreated on mobile.
- **Orion iOS is unverified.** The extension uses standard WebExtensions APIs
  (`tabs`, `windows`, `sessions`, `alarms`), but Orion's tabs/alarms behavior
  on iOS has not been tested on-device yet — treat mobile support as
  experimental until verified.
- Closing the browser quickly after a change can beat the last-window sync
  attempt; anything missed is picked up by the startup/interval sync next time.
