// Shared settings shape + storage helpers (ES module; used by background.js and watcher.js).

export const DEFAULTS = {
  // --- what counts as "entered a new map" ---
  // 'maps'      : area id starts with "Map" (MapWorldsCemetery, MapAtziri1, …)
  // 'instanced' : any randomly generated area (campaign, delve, heist, …)
  // 'custom'    : your own regex against the area id
  mode: 'maps',
  customRegex: '^MapWorlds',
  ignoreSeed1: true,            // seed 1 == town / hideout / static area
  ignoreTownsHideouts: true,    // drop area ids containing hideout/town/hub

  // --- end of session ---
  // "Closing game gracefully" is only written on a clean exit (alt-F4, a kill or
  // a crash write nothing), so the main signal is the client going back to the
  // login server — that happens on logout to character select and on login.
  syncOnExit: true,
  syncOnLogout: true,
  // Reconnect storms fire the login line ~20 times in a minute; collapse a burst
  // into one snapshot by waiting for it to go quiet first.
  logoutDebounceSec: 15,

  // --- timing ---
  delaySec: 5,                  // wait this long after entering before snapshotting
  // Hard minimum gap between two syncs — applies to every trigger, including
  // logout and exit. A sync blocked by it is queued, never dropped.
  graceSec: 60,
  pollMs: 1000,                 // how often to read new bytes from the log

  // --- Wealthy Exile tab ---
  stashUrl: 'https://wealthyexile.com/stash',
  autoOpenTab: true,            // open a pinned background tab if none is open
  // The sync button is matched by aria-label in content.js. This is only an
  // escape hatch in case Wealthy Exile changes its markup — normally blank.
  buttonSelector: ''
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...(settings || {}) };
}

export async function setSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
