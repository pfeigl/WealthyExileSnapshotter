import { getSettings } from './common.js';

const WATCHER_URL = chrome.runtime.getURL('watcher.html');
const WE_MATCHES = ['*://wealthyexile.com/*', '*://*.wealthyexile.com/*'];

// ---------------------------------------------------------------- action icon

chrome.action.onClicked.addListener(openWatcher);

async function openWatcher() {
  const [existing] = await chrome.tabs.query({ url: WATCHER_URL });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: WATCHER_URL, pinned: true });
  }
}

// ------------------------------------------------------------------ heartbeat
// Chrome throttles timers in hidden tabs to roughly once a minute. Message
// dispatch is not throttled, so this alarm is what actually guarantees the
// watcher keeps polling: the page runs immediately when the message lands.

const HEARTBEAT = { periodInMinutes: 0.5 };
chrome.runtime.onInstalled.addListener(() => chrome.alarms.create('heartbeat', HEARTBEAT));
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('heartbeat', HEARTBEAT));
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'heartbeat') broadcast({ type: 'HEARTBEAT' });
});

function broadcast(msg) {
  // No receiver (watcher tab closed) is normal — swallow it.
  chrome.runtime.sendMessage(msg).catch(() => {});
}

// ------------------------------------------------------------------- messages

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg?.type) {
    case 'SNAPSHOT':
      doSnapshot().then(sendResponse, (e) => sendResponse({ ok: false, detail: String(e) }));
      return true;
    case 'OPEN_WATCHER':
      openWatcher().then(() => sendResponse({ ok: true }));
      return true;
  }
  return false;
});

// -------------------------------------------------------------- snapshot flow

async function doSnapshot() {
  const settings = await getSettings();
  const tab = await resolveWealthyExileTab(settings);
  if (!tab) {
    return { ok: false, detail: 'No wealthyexile.com tab open (and auto-open is off).' };
  }
  const res = await sendToTab(tab.id, { type: 'DO_SNAPSHOT', selector: settings.buttonSelector });
  return res ?? { ok: false, detail: 'Content script did not respond.' };
}

async function resolveWealthyExileTab(settings) {
  const tabs = await chrome.tabs.query({ url: WE_MATCHES });
  // Prefer a tab that is already sitting on the stash page.
  const tab = tabs.find((t) => /\/stash\b/i.test(t.url || '')) || tabs[0];
  if (tab) return tab;
  if (!settings.autoOpenTab) return null;

  const created = await chrome.tabs.create({ url: settings.stashUrl, active: false, pinned: true });
  await waitForLoad(created.id);
  // Give the SPA a moment to hydrate and fetch stash data before we click.
  await sleep(4000);
  return chrome.tabs.get(created.id);
}

function waitForLoad(tabId, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => { if (t.status === 'complete') done(); }).catch(done);
  });
}

// The content script may be missing if the tab predates the extension install /
// reload. Inject it on demand and retry once.
async function sendToTab(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return await chrome.tabs.sendMessage(tabId, msg);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
