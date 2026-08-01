# Technical notes

Implementation detail behind [the README](../README.md). Path of Exile 1, Chrome MV3.

## Files

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest |
| `common.js` | settings defaults + storage helpers |
| `background.js` | service worker: tab resolution, snapshot dispatch, heartbeat |
| `watcher.html/.css/.js` | control panel UI, log tailer, trigger logic |
| `content.js` | runs on wealthyexile.com and clicks the sync button |

## Architecture

The log tailer lives in an **extension page** (`watcher.html`) rather than the service worker.
MV3 service workers are killed after ~30 s idle and cannot hold a `FileSystemFileHandle`
permission grant across that death, so they can't own a file being tailed. The service worker
does only what needs extension privileges: finding or opening the Wealthy Exile tab,
dispatching the click, and emitting a heartbeat.

The cost is that the panel tab must stay open. The alternative — a native messaging host —
would run without any tab, but requires installing a separate local executable, which defeats
the point of shipping a browser extension.

## Reading the log

`showOpenFilePicker()` returns a `FileSystemFileHandle`, which is structured-cloneable and is
persisted in IndexedDB, so the chosen file survives browser restarts. Chrome still drops the
*permission* grant on restart; `queryPermission()` detects that and `requestPermission()`
re-acquires it from the Start button's user gesture.

There is deliberately no way to open a file by path: `showOpenFilePicker()` requires a user
gesture and its `startIn` option takes well-known folders or an existing handle, never a path
string. Hence the copy-the-path affordance in the UI instead of anything automatic.

Tailing is a poll of `handle.getFile()`:

- compare `file.size` against the consumed offset; slice only the new bytes
- decode with a persistent `TextDecoder(..., {stream: true})` so multi-byte characters split
  across a chunk boundary survive
- buffer the trailing partial line until its newline arrives
- start at EOF, so months of history aren't replayed on startup

**Rotation.** If the file shrinks, resume at the *new* EOF rather than byte 0. `Client.txt`
reaches hundreds of MB; replaying it would stall the decoder and fire a snapshot for a map
entered long ago.

PoE opens `Client.txt` with shared-read, so tailing it while playing is safe. The extension
only ever requests `read`.

## Timer throttling

Chrome's intensive throttling limits `setTimeout` in a hidden tab to roughly once a minute
after five minutes hidden. Message dispatch is *not* throttled, so `background.js` runs a 30 s
`chrome.alarms` heartbeat that messages the panel and forces a poll. 30 s is the floor Chrome
allows for alarms.

So detection latency is ~1 s while the tab is visible or recently hidden, and ~30 s worst case
once throttled. With a 5 s snapshot delay and a 60 s grace period that is immaterial.

An earlier version played an inaudible oscillator to keep the tab classified as audible and
therefore exempt from throttling. It was removed: it only bought latency the design doesn't
need, and gaming Chrome's heuristics is a poor trade for that.

The remaining risk is Chrome **discarding** the tab entirely under Memory Saver, which stops
message delivery too. The supported fix is the *Always keep these sites active* allowlist in
Chrome's performance settings, not a workaround in the extension.

## Detecting map entry

PoE writes one line per generated area. It is language-independent, so it works on any client
locale:

```
2024/12/07 04:42:25 1498696609 2caa1679 [DEBUG Client 11696] Generating level 20 area "MapWorldsCemetery" with seed 1775350947
```

```js
const AREA_RE = /Generating level (\d+) area "([^"]+)" with seed (\d+)/;
```

A snapshot fires when all of these hold:

| Check | Rationale |
|---|---|
| area id starts with `Map` | maps are `MapWorldsCemetery`, `MapAtziri1`, …; campaign zones are `1_1_1`, `2_town` |
| `seed` is not `1` | towns, hideouts and other static areas always generate with seed 1 |
| id contains no `hideout` / `town` / `hub` | belt-and-braces |
| instance differs from the last trigger | portalling out and back is not a new map |

### Verified against a real log

Sampling 400 consecutive map lines from a live `Client.txt` gave **216 distinct instances**,
every one `MapWorlds*` — including boss maps (`MapWorldsElderArena`, `MapWorldsMinotaur`,
`MapWorldsMemoryBoss1`) and uniques (`MapWorldsDunesUnique`). The other 184 were re-entries of
an instance already seen, which the instance check collapses.

Everything else in that log falls out correctly:

| Area | Why ignored |
|---|---|
| `HideoutBaths` + ~20 other hideouts | seed 1, no `Map` prefix |
| `2_11_endgame_town`, `Menagerie_Hub` | seed 1 |
| `DeepwaterHub`, `ChayulaLeague`, `AbyssLeagueBoss`, `KalguuranSettlersLeague` | random seed but no `Map` prefix |

Near-miss worth knowing: `HideoutShapersRealm` (seed 1) and `MapWorldsShapersRealm` (a real
map) both exist. The `hideout` substring test matches only the former.

League-mechanic areas in that last row are the one judgment call — they're deliberately
excluded. `Trigger on → Custom regex` with something like `^(Map|Chayula|Abyss|Deepwater)`
includes them.

## Detecting end of session

| Trigger | Line |
|---|---|
| Logout | `Async connecting to <host>.login.pathofexile.com` |
| Clean exit | `Closing game gracefully` |

Both are real log lines; nothing is inferred from the log going quiet. An earlier idle-timeout
heuristic was removed — it couldn't distinguish a logout from standing AFK in a hideout.

**Logout** is the primary signal. Leaving the game world reconnects the client to a login
host, which is a different host *and* a different line from the `Connecting to instance server`
used for normal zoning — 1768 occurrences versus 38,360 in the sampled log — so it never fires
mid-map. It also fires on login and on reconnect; that noise is accepted.

```js
const LOGIN_RE = /Async connecting to \S*login\.pathofexile\.com/i;
```

It needs debouncing. A reconnect storm repeats the line: during realm maintenance the sampled
log recorded 22 of them between `01:19:29` and `01:20:21`, with gaps of 2–5 s. Each line pushes
a timer out, so a burst collapses to one snapshot once traffic settles. Replaying those exact
timestamps through a 15 s debounce yields 1 snapshot.

**Clean exit** is exact but narrow — only written on a proper shutdown, appearing 11 times
against roughly 277 client launches in the sampled log. alt-F4 and crashes write neither line,
which is acceptable: the logout trigger already captured the wealth on leaving the game world.
Quitting from character select would otherwise sync twice, so the exit branch cancels any
pending logout sync.

`[SCENE] Set Source [(null)]` was evaluated and rejected — 13,678 occurrences, no signal.

## Grace period

`scheduleSnapshot()` computes:

```js
readyAt = max(now + delaySec, lastSnapshotAt + graceSec)
```

and coalesces onto a single timer, so triggers arriving during a wait reset it rather than
stacking. It applies to every trigger including logout and exit — an earlier `force` flag that
let end-of-session syncs bypass it was removed. A blocked sync is queued, never dropped; the
panel outlives the game, so a queued sync still fires after PoE closes.

`lastSnapshotAt` is stamped on *attempt*, not success, so a failing sync can't be retried in a
tight loop.

## Clicking the sync button

No public Wealthy Exile API exists, so the extension drives the page. That reuses the existing
logged-in session — no token, cookie or password is ever handled.

The target is a Mantine `ActionIcon`:

```html
<button aria-label="Sync stash" id="mantine-m9ffu1za9" …>
  <svg class="tabler-icon tabler-icon-refresh"/>
</button>
```

The `id` is regenerated per render and is unusable. The button is icon-only, so it has no text
content — matching is done on the **accessible name**, never `innerText`. Selector chain:

1. the user's override, if set
2. `button[aria-label="Sync stash" i]`
3. progressively looser `[aria-label*="sync"]` variants
4. any visible button whose accessible name matches `/\b(sync|snapshot)\b/`

The click dispatches `pointerdown`/`mousedown`/`pointerup`/`mouseup` before `click()`, since
some component libraries listen on pointer events rather than click.

`aria-haspopup="dialog"` on that button is Mantine's tooltip wiring, not a real popover — a
single click performs the sync.

`content.js` is registered in the manifest *and* injected on demand via `chrome.scripting`,
for tabs that predate an extension reload. It guards against double-injection with a
`window.__poeAutoSnapshotLoaded` flag.
