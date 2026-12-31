// What an earlier worker left, taken up when this one starts: its attachments and its held tabs.

import { attached, persistAttached } from "./attachment.js";
import { restorePrivate } from "./password-pages.js";

// After a worker restart the old socket is gone, so the relay already dropped
// its CDP client: release anything a previous worker instance attached.
async function releaseLeftovers() {
  const { attached: stored = [] } = await chrome.storage.session.get("attached");
  const ids = new Set(stored);
  try {
    for (const t of await chrome.debugger.getTargets()) if (t.attached && typeof t.tabId === "number") ids.add(t.tabId);
  } catch {}
  const released = [];
  await Promise.all(
    [...ids].map((tabId) =>
      chrome.debugger.detach({ tabId }).then(
        () => released.push(tabId),
        () => {}, // not ours (DevTools, another extension): Chrome refuses, fine
      ),
    ),
  );
  attached.clear();
  persistAttached();
  return released;
}

// Held tabs come back before the relay may ask anything (an alarm can connect before the boot is through).
export const leftoversReleased = releaseLeftovers().catch((e) => (console.warn("releaseLeftovers", e), []));
export const privateRestored = restorePrivate(leftoversReleased).catch(() => {});
