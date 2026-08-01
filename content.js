// Runs on wealthyexile.com and clicks the stash sync button.
//
// The target is a Mantine ActionIcon:
//   <button aria-label="Sync stash" id="mantine-m9ffu1za9" …><svg …/></button>
// The `id` is generated per render so it is useless as an anchor, and the button
// is icon-only so it has no text — `aria-label="Sync stash"` is the stable handle.
// A single click performs the sync (the aria-haspopup attribute is just Mantine's
// tooltip wiring).
//
// Guard against double-injection (manifest content script + executeScript).

if (!window.__poeAutoSnapshotLoaded) {
  window.__poeAutoSnapshotLoaded = true;

  // Tried in order. Chrome supports the case-insensitive `i` attribute flag.
  const SYNC_SELECTORS = [
    'button[aria-label="Sync stash" i]',
    '[aria-label="Sync stash" i]',
    'button[aria-label*="sync stash" i]',
    'button[aria-label*="sync" i]',
    'button[title*="sync stash" i]'
  ];

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type !== 'DO_SNAPSHOT') return false;
    try {
      sendResponse(runSnapshot(msg.selector));
    } catch (e) {
      sendResponse({ ok: false, detail: String(e?.message || e) });
    }
    return false;
  });

  function runSnapshot(overrideSelector) {
    const btn = findSyncButton(overrideSelector);
    if (!btn) {
      return {
        ok: false,
        detail: 'Sync stash button not found — is the stash page open and logged in?'
      };
    }
    if (isDisabled(btn)) {
      return { ok: false, detail: 'Sync stash button is disabled right now.' };
    }
    click(btn);
    return { ok: true, detail: `Clicked "${label(btn)}"${loadingNote(btn)}` };
  }

  function findSyncButton(overrideSelector) {
    const selectors = overrideSelector ? [overrideSelector, ...SYNC_SELECTORS] : SYNC_SELECTORS;
    for (const sel of selectors) {
      for (const el of safeQueryAll(sel)) {
        if (isVisible(el)) return el;
      }
    }
    // Last resort: the button is icon-only, so match accessible name, not text.
    return [...document.querySelectorAll('button, [role="button"]')]
      .find((el) => isVisible(el) && /\b(sync|snapshot)\b/i.test(label(el))) || null;
  }

  function click(el) {
    el.scrollIntoView?.({ block: 'center' });
    // Some UI libraries listen on pointerdown/up rather than click.
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
    el.click();
  }

  function label(el) {
    return (el.getAttribute?.('aria-label') || el.innerText || el.title || '').trim() || 'sync button';
  }

  function isDisabled(el) {
    return !!el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');
  }

  function isVisible(el) {
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  // Mantine sets data-loading while an ActionIcon is busy — a useful hint that
  // the sync actually started, but not reliable enough to fail on.
  function loadingNote(btn) {
    return btn.hasAttribute('data-loading') ? ' (button entered loading state)' : '';
  }

  function safeQueryAll(sel) {
    try { return document.querySelectorAll(sel); } catch { return []; }
  }
}
