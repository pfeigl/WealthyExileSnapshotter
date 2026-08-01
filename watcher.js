import { DEFAULTS, getSettings, setSettings } from './common.js';

// PoE writes this for every area it generates. Language-independent, so it works
// on any client locale:
//   2024/12/07 04:42:25 1498696609 2caa1679 [DEBUG Client 11696] Generating level 20 area "MapWorldsCemetery" with seed 1775350947
const AREA_RE = /Generating level (\d+) area "([^"]+)" with seed (\d+)/;

// Written once when the client shuts down cleanly. Absent if the game is
// alt-F4'd, killed or crashes.
const EXIT_RE = /Closing game gracefully/;

// The client talks to a login host (fra01.login.pathofexile.com, …) when it
// leaves the game world: logging out to character select, and also on login and
// on reconnect. Instance servers are a different host and a different line, so
// this does not match normal zoning. It does arrive in bursts during reconnect
// storms, hence the debounce.
const LOGIN_RE = /Async connecting to \S*login\.pathofexile\.com/i;

const $ = (id) => document.getElementById(id);

let settings = { ...DEFAULTS };
let handle = null;         // FileSystemFileHandle for Client.txt
let running = false;
let pollTimer = null;
let polling = false;       // re-entrancy guard for overlapping polls

let offset = 0;            // byte offset we've consumed up to
let partial = '';          // trailing incomplete line
let decoder = new TextDecoder('utf-8');

let lastInstanceKey = null; // area#seed of the last area we fired on
let lastSnapshotAt = 0;
let pendingTimer = null;
let pendingReason = '';
let snapCount = 0;

let lastGrowthAt = 0;      // when the log last gained bytes (display only)
let logoutTimer = null;    // debounce for bursts of login-server connects

// ------------------------------------------------------------------ bootstrap

(async function init() {
  settings = await getSettings();
  fillSettingsForm();

  handle = await idbGet('logFile');
  if (handle) {
    $('fileInfo').textContent = handle.name;
    $('toggle').disabled = false;
    const perm = await handle.queryPermission({ mode: 'read' });
    if (perm === 'granted') {
      await start();
    } else {
      log('Log file remembered — click “Start watching” to re-grant read access.', 'seen');
    }
  }
  updateSelectorInfo();
  setInterval(tickUi, 1000);
})();

// -------------------------------------------------------------- file handling

$('pick').addEventListener('click', async () => {
  try {
    const [h] = await window.showOpenFilePicker({
      types: [{ description: 'Path of Exile client log', accept: { 'text/plain': ['.txt'] } }],
      excludeAcceptAllOption: false,
      multiple: false
    });
    handle = h;
    await idbSet('logFile', h);
    $('fileInfo').textContent = h.name;
    $('toggle').disabled = false;
    log(`Selected ${h.name}`, 'ok');
    if (running) await stop();
    await start();
  } catch (e) {
    if (e.name !== 'AbortError') log(`File pick failed: ${e.message}`, 'err');
  }
});

$('toggle').addEventListener('click', () => (running ? stop() : start()));

async function start() {
  if (!handle) return;
  if ((await handle.queryPermission({ mode: 'read' })) !== 'granted') {
    // Needs a user gesture; the Start button click is one.
    if ((await handle.requestPermission({ mode: 'read' })) !== 'granted') {
      log('Read permission denied for the log file.', 'err');
      setStatus('error', 'Permission denied');
      return;
    }
  }

  // Start at EOF so we don't replay months of history on startup.
  const file = await handle.getFile();
  offset = file.size;
  partial = '';
  decoder = new TextDecoder('utf-8');

  lastGrowthAt = Date.now();

  running = true;
  $('toggle').textContent = 'Stop watching';
  setStatus('running', 'Watching');
  log(`Watching ${handle.name} from byte ${offset.toLocaleString()}`, 'ok');

  schedulePoll();
}

async function stop() {
  running = false;
  clearTimeout(pollTimer);
  clearTimeout(pendingTimer);
  clearTimeout(logoutTimer);
  pendingTimer = null;
  logoutTimer = null;
  $('toggle').textContent = 'Start watching';
  setStatus('idle', 'Stopped');
  log('Stopped.', 'seen');
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (!running) return;
  pollTimer = setTimeout(async () => {
    await poll();
    schedulePoll();
  }, settings.pollMs);
}

// The heartbeat from the service worker forces a poll even if Chrome has
// throttled our timers because the tab is in the background.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'HEARTBEAT' && running) poll();
});

async function poll() {
  if (!running || !handle || polling) return;
  polling = true;
  try {
    const file = await handle.getFile();

    if (file.size < offset) {
      // Log was truncated or replaced. Resume at the new end rather than byte 0:
      // Client.txt runs to hundreds of MB, and replaying it would both stall the
      // decoder and fire a snapshot for a map entered long ago.
      log('Log file shrank (rotated) — resuming from the new end of file.', 'seen');
      offset = file.size;
      partial = '';
      decoder = new TextDecoder('utf-8');
      return;
    }
    if (file.size === offset) return;

    const chunk = await file.slice(offset, file.size).arrayBuffer();
    offset = file.size;
    lastGrowthAt = Date.now();

    // stream:true keeps multi-byte characters split across chunk boundaries intact.
    const lines = (partial + decoder.decode(chunk, { stream: true })).split(/\r?\n/);
    partial = lines.pop() ?? '';
    for (const line of lines) handleLine(line);
  } catch (e) {
    log(`Read error: ${e.message}`, 'err');
    setStatus('error', 'Read error');
  } finally {
    polling = false;
  }
}

// ---------------------------------------------------------------- log parsing

function handleLine(line) {
  if (EXIT_RE.test(line)) {
    // Quitting from character select would otherwise sync twice.
    clearTimeout(logoutTimer);
    logoutTimer = null;
    if (settings.syncOnExit) {
      log('Client closed — final sync', 'fire');
      scheduleSnapshot({ reason: 'game exit' });
    }
    return;
  }

  if (LOGIN_RE.test(line)) {
    if (settings.syncOnLogout) {
      // Each further line in a burst pushes the timer out, so a reconnect storm
      // collapses into a single snapshot once it settles.
      if (!logoutTimer) log('Back at the login server (logout) — final sync', 'fire');
      clearTimeout(logoutTimer);
      logoutTimer = setTimeout(() => {
        logoutTimer = null;
        scheduleSnapshot({ reason: 'logout' });
      }, settings.logoutDebounceSec * 1000);
    }
    return;
  }

  const m = AREA_RE.exec(line);
  if (!m) return;

  const area = { level: +m[1], id: m[2], seed: +m[3] };
  $('lastArea').textContent = `${area.id} (lvl ${area.level})`;

  if (!matchesFilter(area)) {
    log(`entered ${area.id} — ignored`, 'seen');
    return;
  }

  const key = `${area.id}#${area.seed}`;
  if (key === lastInstanceKey) {
    log(`re-entered ${area.id} (same instance) — no snapshot`, 'seen');
    return;
  }
  lastInstanceKey = key;
  log(`NEW MAP: ${area.id} (lvl ${area.level}, seed ${area.seed})`, 'fire');
  scheduleSnapshot({ reason: area.id });
}

function matchesFilter(area) {
  if (settings.mode === 'custom') {
    try { return new RegExp(settings.customRegex).test(area.id); }
    catch { return false; }
  }
  if (settings.ignoreSeed1 && area.seed === 1) return false;
  if (settings.ignoreTownsHideouts && /hideout|town|hub/i.test(area.id)) return false;
  if (settings.mode === 'maps') return /^Map/.test(area.id);
  return true; // 'instanced'
}

// ------------------------------------------------------------ snapshot firing

// The grace period applies to every trigger, end-of-session included. A blocked
// sync is queued rather than dropped, so nothing is lost — it just waits.
function scheduleSnapshot({ reason = '' } = {}) {
  const now = Date.now();
  const readyAt = Math.max(
    now + settings.delaySec * 1000,
    lastSnapshotAt + settings.graceSec * 1000
  );
  const wait = Math.max(0, readyAt - now);

  // Coalesce: another trigger while one is queued just resets the timer.
  clearTimeout(pendingTimer);
  pendingReason = reason;
  if (wait > 0) log(`snapshot queued in ${Math.ceil(wait / 1000)}s (${reason})`, 'seen');
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    fireSnapshot(pendingReason);
  }, wait);
}

async function fireSnapshot(reason = 'manual') {
  lastSnapshotAt = Date.now();
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SNAPSHOT' });
    if (res?.ok) {
      snapCount++;
      $('snapCount').textContent = snapCount;
      $('lastSnap').textContent = new Date().toLocaleTimeString();
      log(`snapshot triggered (${reason}) — ${res.detail}`, 'ok');
    } else {
      log(`snapshot failed (${reason}) — ${res?.detail || 'unknown error'}`, 'err');
    }
  } catch (e) {
    log(`snapshot failed (${reason}) — ${e.message}`, 'err');
  }
}

$('testSnap').addEventListener('click', () => fireSnapshot('manual test'));

// ------------------------------------------------------------------- settings

const FIELDS = {
  mode: 'value', customRegex: 'value', delaySec: 'number', graceSec: 'number',
  pollMs: 'number', stashUrl: 'value', buttonSelector: 'value',
  logoutDebounceSec: 'number', ignoreSeed1: 'checked', ignoreTownsHideouts: 'checked',
  autoOpenTab: 'checked', syncOnExit: 'checked',
  syncOnLogout: 'checked'
};

function fillSettingsForm() {
  for (const [key, kind] of Object.entries(FIELDS)) {
    const el = $(key);
    if (kind === 'checked') el.checked = settings[key];
    else el.value = settings[key];
    el.addEventListener('change', onSettingChange);
  }
  $('customWrap').hidden = settings.mode !== 'custom';
}

async function onSettingChange() {
  const patch = {};
  for (const [key, kind] of Object.entries(FIELDS)) {
    const el = $(key);
    patch[key] = kind === 'checked' ? el.checked : kind === 'number' ? +el.value : el.value;
  }
  settings = await setSettings(patch);
  $('customWrap').hidden = settings.mode !== 'custom';
  updateSelectorInfo();

  if (running) schedulePoll();
}

function updateSelectorInfo() {
  $('selectorInfo').textContent = settings.buttonSelector
    ? `Target: ${settings.buttonSelector} (override)`
    : 'Target: the stash [aria-label="Sync stash"] button';
}

// ------------------------------------------------------------------------ UI

function setStatus(cls, text) {
  $('status').className = `status ${cls}`;
  $('statusText').textContent = text;
}

function tickUi() {
  const left = lastSnapshotAt + settings.graceSec * 1000 - Date.now();
  $('nextAllowed').textContent = left > 0 ? `${Math.ceil(left / 1000)}s` : 'now';

  if (!running) {
    $('logActivity').textContent = '—';
    return;
  }
  const quietSec = Math.floor((Date.now() - lastGrowthAt) / 1000);
  $('logActivity').textContent =
    quietSec < 60 ? `${quietSec}s ago` : `${Math.floor(quietSec / 60)}m ago`;
}

function log(text, cls = '') {
  const box = $('log');
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
  const div = document.createElement('div');
  div.className = cls;
  const t = document.createElement('span');
  t.className = 't';
  t.textContent = new Date().toLocaleTimeString() + '  ';
  div.append(t, document.createTextNode(text));
  box.append(div);
  while (box.childElementCount > 400) box.firstElementChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
}

$('clearLog').addEventListener('click', () => ($('log').textContent = ''));

// Chrome's file picker cannot be pointed at a path programmatically, so the next
// best thing is making the path one click away from the dialog's File name box.
$('copyPath').addEventListener('click', async () => {
  const btn = $('copyPath');
  try {
    await navigator.clipboard.writeText($('logPath').textContent.trim());
    btn.textContent = 'copied';
  } catch {
    btn.textContent = 'copy failed';
  }
  setTimeout(() => (btn.textContent = 'copy'), 1500);
});

// ---------------------------------------------------------------- IndexedDB
// FileSystemFileHandle is structured-cloneable, so the chosen log file survives
// browser restarts (Chrome may still ask to re-confirm read access once).

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('poe-auto-snapshot', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
