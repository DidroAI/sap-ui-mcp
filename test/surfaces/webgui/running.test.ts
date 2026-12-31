/**
 * A step that outlasts the action that sent it (surfaces/webgui/running.ts): the press is not sent again, and while Web GUI
 * stays locked the next action is refused at once, with what runs and since when. The browser part runs on a
 * made-up page and needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/running.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiActInFrame } from "../../../src/surfaces/webgui/index.js";
import { gaveUpOn, runningSince, stillRunning } from "../../../src/surfaces/webgui/running.js";
import type { WebGuiSession } from "../../../src/surfaces/webgui/session.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const session = () => ({ page: {} }) as unknown as WebGuiSession;

describe("a step that outlasted its action", () => {
  test("no step given up on: nothing to say, whatever the lock", () => {
    const s = session();
    expect(stillRunning(s, true)).toBeUndefined();
    expect(runningSince(s)).toBe("");
  });

  test("while Web GUI is locked, the next action is refused at once and told what runs, since when, and that it cannot be cancelled", () => {
    const s = session();
    gaveUpOn(s, "key 8", 1_000);
    expect(stillRunning(s, true, 24_400)).toBe(
      "SAP is still working on the step sent 23 s ago (key 8), so nothing was done. Web GUI cannot cancel a running step. Look again in a moment (sap_look): the screen of that step comes when it ends. To give the step up, the SAP session has to be ended (logged off and on again by whoever logs this session on); unsaved input is then lost.",
    );
    expect(runningSince(s, 24_400)).toBe(" The step (key 8) was sent 23 s ago. Web GUI cannot cancel a running step.");
  });

  test("once the lock is gone the step is over and forgotten", () => {
    const s = session();
    gaveUpOn(s, "key 8", 1_000);
    expect(stillRunning(s, false, 30_000)).toBeUndefined();
    expect(stillRunning(s, true, 31_000)).toBeUndefined();
    // A Web GUI that does not say whether it is locked: the action's own wait decides, as before.
    gaveUpOn(s, "key 8", 1_000);
    expect(stillRunning(s, undefined, 5_000)).toBeUndefined();
  });
});

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const sysinfo = (program: string, transaction: string) => `
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_CLIENT" lsdata="{0:'abc',1:'Client',13:'100'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_USER" lsdata="{0:'abc',1:'User',13:'TESTER'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{0:'abc',1:'Screen',13:'${program}'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'${transaction}'}"></div>`;

/** A screen whose button sends a step that never comes back: the click locks the page for good, and counts. */
const EXECUTE_PAGE = `<!doctype html><html lang="en"><head><title>Report</title>
<script>window.clicks = 0; window.held = false; window.oLS = { bLocked: () => window.held };</script></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20Report'}">Synthetic Report</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div id="B8" title="Execute (F8)" onclick="window.clicks++; window.held = true" lsdata="{0:'Execute',19:'F8',28:${sid("wnd[0]/tbar[1]/btn[8]", "GuiButton")}}">Execute</div>
${sysinfo("ZREPORT/1000", "ZT08")}
</body></html>`;

describe.skipIf(!exe)("a press whose step outlasts the wait", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.setContent(EXECUTE_PAGE);
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("is clicked once: the wait's answer is said, and the button is not pressed again", async () => {
    const out = await webguiActInFrame(page.mainFrame(), { do: "press", id: "wnd[0]/tbar[1]/btn[8]", timeout: 1 }).then(
      (r) => r,
      (e: unknown) => e as Error,
    );
    const text = out instanceof Error ? out.message : JSON.stringify(out);
    expect(text).toContain("SAP was still working after 1 s");
    expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBe(1);
  }, 30_000);
});
