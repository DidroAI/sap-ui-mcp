/**
 * The real extension in a real Chromium: a frame from a site that is not shared, inside a shared tab (#368). The
 * extension keeps it from the server, so no read of it ever ends: a look took 52 s. It answers in seconds, and names
 * the frame's site and what to do. Also when the frame came there from a page of the shared site.
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { FioriDriver, unreadFrameNote } from "../../../src/fiori/driver.js";
import { ExtensionInChromium, WEBGUI } from "../../helpers/extension-in-chromium.js";

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("the extension in Chromium: a frame from a site that is not shared", () => {
  const sap = new ExtensionInChromium();
  let page: Page;
  /** The fake SAP site under a name the extension has no access to. */
  let other = "";

  beforeAll(async () => {
    await sap.start();
    await sap.ready("Fake ECC");
    page = await sap.pageOf((await sap.relay.logon("Fake ECC")).targetId!, `${WEBGUI}/app`);
    other = sap.origins[0]!.replace("127.0.0.1", "localhost");
  }, 60_000);
  afterAll(() => sap.close());

  async function look(src: string, then?: string): Promise<{ view: string; ms: number }> {
    await page.evaluate(
      async ([a, b]) => {
        document.body.innerHTML = `<iframe style="width:800px;height:400px"></iframe>`;
        const f = document.querySelector("iframe")!;
        const load = (u: string) => new Promise<void>((r) => ((f.onload = () => r()), (f.src = u)));
        await load(a!);
        if (b) await load(b);
      },
      [src, then],
    );
    const d = new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 1000 });
    const t0 = Date.now();
    return { view: await d.look({ compact: true }), ms: Date.now() - t0 };
  }

  test("a look names it, in seconds", async () => {
    const { view, ms } = await look(`${other}${WEBGUI}/app`);
    expect(view).toContain(unreadFrameNote(other, "apart"));
    expect(ms).toBeLessThan(15_000);
  }, 60_000);

  test("also a frame that showed a page of the shared site before", async () => {
    const { view, ms } = await look(`${sap.origins[0]}/start`, `${other}${WEBGUI}/app`);
    expect(view).toContain(unreadFrameNote(other, "apart"));
    expect(ms).toBeLessThan(15_000);
  }, 60_000);
});
