# PoE Auto Snapshot for Wealthy Exile

Takes a Wealthy Exile stash snapshot for you automatically while you play Path of Exile,
so you never have to remember to hit the sync button.

It watches the log file Path of Exile already writes, and syncs when:

- you **enter a new map**
- you **log out** or **close the game**

Nothing else. It doesn't read your account, it doesn't know your password, and it doesn't
send anything anywhere — it just presses the same sync button you'd press yourself.

---

## Setting it up

**1. Install the extension**

- Open `chrome://extensions`
- Turn on **Developer mode** (top right)
- Click **Load unpacked** and choose this folder

**2. Point it at your log file**

Click the extension's icon. A tab called *PoE Auto Snapshot* opens — this is the control
panel. Click **Choose Client.txt…**

The panel shows the usual log file location with a **copy** button next to it. Copy it, paste
it into the *File name* box of the file dialog, and press Enter — or just browse to wherever
you installed the game. Chrome will ask permission to read the file; allow it.

You only do this once. It's remembered next time.

**3. Open Wealthy Exile**

Log in to [wealthyexile.com](https://wealthyexile.com) and open your **Stash** page in
another tab. Leave it open.

**4. Check it works**

Click **Test snapshot now** in the control panel. You should see your stash sync.

That's it — play as normal.

## While you play

**Leave the control panel tab open.** Pin it (right-click the tab → Pin) so it's out of the
way and hard to close by accident. If you close it, snapshots stop until you open it again.

The panel shows what's happening live:

| | |
|---|---|
| **Last area** | the last zone you entered |
| **Last snapshot** | when the most recent sync happened |
| **Snapshots this session** | how many have run |
| **Next allowed** | how long until the next sync is permitted |
| **Log activity** | how long ago the game last wrote to its log — proof it's still reading |

Underneath is a running list of everything it sees: maps you entered, maps it ignored, and
each sync it triggered.

## What counts as a "new map"

Real maps only. Your hideout, towns, and the campaign don't trigger a snapshot. Neither does
portalling out of a map and walking back in — that's the same map, not a new one.

If you want it to sync for something it currently skips, look at the activity list to see
what it called that zone, then change **Trigger on** in Settings.

## Settings

Open the **Settings** section in the control panel. Everything saves as you change it.

| Setting | What it does |
|---|---|
| **Trigger on** | Which zones count. *Maps only* is the default. |
| **Final sync on logout** | Syncs when you go back to character select. Also fires when you log in. |
| **Final sync when the client closes** | Syncs when you quit the game properly. |
| **Delay before snapshot** | How long to wait after entering a map before syncing. Default 5 seconds. |
| **Sync grace period** | Never sync more often than this. Default 60 seconds. |
| **Log poll interval** | How often to check the log for changes. |
| **Wealthy Exile stash URL** | Where to open the stash page, if it isn't already open. |
| **Open a pinned tab automatically** | Opens Wealthy Exile itself if you forgot to. |
| **Advanced — button selector** | Only needed if Wealthy Exile redesigns its site. Leave blank. |

### About the grace period

If something would trigger a sync too soon after the last one, it **waits** rather than being
cancelled — you'll see `snapshot queued in 40s` in the activity list. Nothing gets lost, and
Wealthy Exile never gets hammered. This applies to logout and quit syncs too, and because the
tab keeps running after you close the game, a queued sync still goes through.

## If something isn't working

**"Sync stash button not found"** — the Wealthy Exile stash page needs to be open and logged
in. Open it, then try **Test snapshot now** again.

**Nothing happens when I enter a map** — check the activity list. If your map is listed as
`ignored`, change **Trigger on** in Settings. If nothing appears at all, check the **Log
activity** tile: if it isn't counting up while you play, the wrong file was chosen.

**It says "Start watching" after restarting Chrome** — Chrome forgets file permissions between
restarts. One click on **Start watching** restores it.

**Syncs stopped while I was playing** — Chrome sometimes puts sleeping tabs to sleep to save
memory. Go to Chrome **Settings → Performance**, and under *Memory Saver* add
`wealthyexile.com` to **Always keep these sites active**.

**It synced when I logged in, not just out** — expected. The game gives no way to tell those
two apart. An extra snapshot is harmless.

## Privacy

The extension reads one file on your PC — Path of Exile's log — and clicks one button on
Wealthy Exile. It has no login details, sends no data to anyone, and works entirely on your
own machine using the Wealthy Exile session you're already logged into.

---

Curious how it works under the hood? See [docs/TECHNICAL.md](docs/TECHNICAL.md).
