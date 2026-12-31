/**
 * The real extension in a real Chromium, and what it shares with the server: sharing stopped from Chrome's bar and
 * started again, a SAP page whose system is not registered yet, and a tab the server takes again after a pause, still
 * watched for a logon form.
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ExtensionRelay } from "../../../../src/surfaces/browser/extension/relay.js";
import { ExtensionInChromium, PASSWORD, refusal, WEBGUI } from "../../../helpers/extension-in-chromium.js";

/** Chrome for Testing or Chromium: see test/helpers/extension-in-chromium.ts. */
const exe = process.env.SAP_TEST_CHROME;
/** The extension pages' chrome.* API, as the tests call it from the panel page. */
declare const chrome: {
  storage: { local: { set(v: Record<string, unknown>): Promise<void> } };
  tabs: { query(q: Record<string, unknown>): Promise<{ id: number }[]> };
  runtime: { sendMessage(m: unknown): Promise<any> };
};

describe.skipIf(!exe)("the extension in Chromium: sharing paused and started again", () => {
  const sap = new ExtensionInChromium();
  const { origins, wire } = sap;
  let relay: ExtensionRelay;
  let context: BrowserContext;
  let panel: Page;
  /** The Fake ECC tab the server logged on in; the system has a second session open in a window of its own. */
  let eccTarget = "";

  beforeAll(async () => {
    await sap.start();
    await sap.ready("Fake ECC", "Bad");
    ({ relay, context, panel } = sap);
    // Bad's refused logon leaves SAP's logon page open in a tab held back from the server.
    const [first, , bad] = await Promise.all([relay.logon("Fake ECC"), relay.logon("Fake ECC", { newSession: true }), refusal(relay.logon("Bad"))]);
    eccTarget = first.targetId!;
    expect(bad.reason).toBe("wrong_password");
  }, 60_000);

  afterAll(() => sap.close());

  test("sharing stopped from Chrome's bar: the agent is told to ask the user to share again", async () => {
    await panel.evaluate(() => chrome.storage.local.set({ paused: true }));
    const r = await refusal(relay.logon("Fake ECC"));
    expect(r.reason).toBe("paused");
    expect(r.message).toContain("Share again");
    // The server's tab goes from it, and comes back when the user shares again.
    const held = (): boolean => sap.serverTabs().some((t) => t.targetId === eccTarget);
    await until(() => !held());
    expect(held()).toBe(false);
    await panel.evaluate(() => chrome.storage.local.set({ paused: false }));
    await until(held);
    expect(held()).toBe(true);
  }, 30_000);

  test("a SAP page that is not registered yet is proposed, with its client and language", async () => {
    const page = await context.newPage();
    await page.goto(`http://localhost:${origins[2]!.split(":")[2]}${WEBGUI}?sap-client=300&sap-language=de#x`);
    // The newest tab (the extension may not read the URL of a site it is not allowed on: neither may this test).
    const state = await panel.evaluate(async () => {
      const ids = (await chrome.tabs.query({})).map((t) => t.id);
      return chrome.runtime.sendMessage({ cmd: "state", tabId: Math.max(...ids) });
    });
    expect(state.currentTab.suggestion).toMatchObject({ sapLike: true, kind: "webgui", client: "300", language: "DE", name: "Web GUI 300", url: `http://localhost:${origins[2]!.split(":")[2]}${WEBGUI}?sap-client=300&sap-language=de` });
    await page.close();
  });

  test("a tab the server takes again after its page loaded is watched as well: a logon form drawn late is held back", async () => {
    const tab = await sap.sharedTab(origins[0]!);
    const before = (await sap.chromeTabs()).map((t) => t.id);
    // The form is drawn 2.5 s after the load event; before that the server's attachment ends and starts again.
    await tab.page.goto(`${origins[0]}${WEBGUI}?late=1`, { waitUntil: "load" });
    await panel.evaluate(() => chrome.storage.local.set({ paused: true }));
    const end = Date.now() + 10_000;
    while (sap.serverTabs().some((t) => t.tabId === tab.tabId) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(sap.serverTabs().some((t) => t.tabId === tab.tabId)).toBe(false);
    // Paused past the moment the load's own watch starts (0.8 s after load): it finds the tab gone and ends.
    await new Promise((r) => setTimeout(r, 1000));
    await panel.evaluate(() => chrome.storage.local.set({ paused: false }));
    expect(await sap.heldBack(origins[0]!, before, tab)).toEqual({ fresh: 1, serverPages: [] });
    // SAP's logon page that Bad's refused logon left open is still there, and the pauses did not give it to the server.
    expect((await sap.chromeTabs()).map((t) => t.url).filter((u) => u?.startsWith(origins[2]!))).toEqual([`${origins[2]}${WEBGUI}`]);
    expect(sap.serverTabs().filter((t) => t.url.startsWith(origins[2]!))).toEqual([]);
    expect(sap.serverPages().filter((p) => p.url().startsWith(origins[2]!))).toEqual([]);
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);
});

/** Waits until `ok`, 10 s at most: the test then says what it is. */
async function until(ok: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
}
