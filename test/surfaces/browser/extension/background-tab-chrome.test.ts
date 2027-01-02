/**
 * A shared tab in the background, drawn at full rate while the server works in it (surfaces/browser/tab.ts
 * drawFully), through the real extension in a real Chromium. Needs SAP_TEST_CHROME (test/helpers/extension-in-chromium.ts).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drawFully, keepFocused } from "../../../../src/surfaces/browser/tab.js";
import { ExtensionInChromium, WEBGUI } from "../../../helpers/extension-in-chromium.js";

describe.skipIf(!process.env.SAP_TEST_CHROME)("a background tab through the extension", () => {
  const sap = new ExtensionInChromium();
  beforeAll(async () => {
    await sap.start();
    await sap.ready("Fake ECC");
  }, 60_000);
  afterAll(() => sap.close());

  test("takes the screencast, draws two frames at once, and lets go of it after the last action", async () => {
    const tab = await sap.context.newPage();
    await tab.goto(`${sap.origins[0]}${WEBGUI}/app`);
    const { page } = await sap.sharedTab(sap.origins[0]!);
    await sap.panelInFront();
    expect(await keepFocused(page)).toBe(true);
    const sent: string[] = [];
    const real = page.context().newCDPSession.bind(page.context());
    page.context().newCDPSession = async (p) => {
      const cdp = await real(p);
      const send = cdp.send.bind(cdp) as (m: string, a?: unknown) => Promise<unknown>;
      cdp.send = (async (m: string, a?: unknown) => {
        const r = await send(m, a);
        sent.push(m);
        return r;
      }) as typeof cdp.send;
      return cdp;
    };
    expect(await drawFully(page, 2000)).toBe(true);
    const ms = await page.evaluate(async () => {
      const t = performance.now();
      for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
      return performance.now() - t;
    });
    // Twenty frames: a third of a second at full rate, twenty seconds of a tab Chrome draws once a second.
    expect(ms).toBeLessThan(5000);
    const until = Date.now() + 10_000;
    while (!sent.includes("Page.stopScreencast") && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    // Chrome answered both: the extension let them through.
    expect(sent.filter((m) => m !== "Page.screencastFrameAck")).toEqual(["Page.startScreencast", "Page.stopScreencast"]);
  }, 60_000);
});
