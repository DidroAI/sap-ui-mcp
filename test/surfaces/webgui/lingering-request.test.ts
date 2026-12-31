/**
 * A request of a Web GUI frame that never counts as ended (bench O2C-01, fiori-r2 and full-main: every step of
 * Create Billing Document, VF01 inside the launchpad, answered "SAP was still working after 180/300/600 s"
 * although its screen had changed; the run took 1522 s).
 *
 * The cause, seen live on S/4HANA 2025: the launchpad reuses the Web GUI frame for the next app, and the frame's
 * address then carries the session in its path, /sap(cz1…)/bc/gui/sap/its/webgui/. A request the frame started
 * under the first address ended under the second one, which was not taken for Web GUI's: it was counted when it
 * started and never when it ended, and every wait of the page waited for it until its timeout.
 *
 * Now a request is counted out when it ends, whatever the frame's address is by then; that address is Web GUI's;
 * and a request still open while Web GUI takes input again (its page unlocked, nothing sent or received for a
 * while) ends the wait with the screen as it is, and the answer says so. A step Web GUI is working on (its page
 * locked) is still waited for. Synthetic pages; needs SAP_TEST_CHROME.
 */
import { describe, expect, test } from "bun:test";
import type { BrowserContext, Frame, Route } from "playwright-core";
import { isLaunchpadUrl, isWebdynproUrl, isWebguiUrl } from "../../../src/surfaces/browser/classify.js";
import { ActionError } from "../../../src/core/types.js";
import { webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { act } from "../../../src/surfaces/webgui/reader.js";
import { GAVE_UP } from "../../../src/surfaces/webgui/running.js";
import type { WebGuiSession } from "../../../src/surfaces/webgui/session.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;

/** A Web GUI screen: Enter sends one POST and locks the page until its answer is in; `held(url)` starts a side request. */
const WEBGUI = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Create\\x20Billing\\x20Document'}">Create Billing Document</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<input id="F1" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZ-DATE", "GuiCTextField")}}">
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZF01'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZPROG/0102'}"></div>
<script>
  window.posted = [];
  window.oLS = { n: 0, bLocked: function () { return this.n > 0; } };
  function post(what, url) {
    window.oLS.n++;
    window.posted.push(what);
    fetch(url || location.pathname + '/post', { method: 'POST', body: JSON.stringify([{ post: what + '/ses[0]' }]) })
      .then(function () { window.oLS.n--; }, function () { window.oLS.n--; });
  }
  // A side request (an icon sheet, a theme file): no step, the page stays unlocked.
  window.held = function (url) { fetch(url).catch(function () {}); };
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') setTimeout(function () { post('vkey/0', window.stepUrl); }, 40);
  });
</script>
</body></html>`;

const LAUNCHPAD = `<!doctype html><html><body><iframe id="app" src="/sap/bc/gui/sap/its/webgui?sap-client=100" style="width:1100px;height:800px"></iframe></body></html>`;

describe("the address of a Web GUI frame with the session in its path", () => {
  test("is Web GUI's (and the same for Web Dynpro and the launchpad)", () => {
    expect(isWebguiUrl("https://host:44300/sap(cz1TSUQlM2FBTk9OJTNh)/bc/gui/sap/its/webgui/")).toBe(true);
    expect(isWebguiUrl("https://host:44300/SAP(cz1TSUQ)/BC/GUI/SAP/ITS/WEBGUI?sap-client=100")).toBe(true);
    expect(isWebdynproUrl("https://host:44300/sap(cz1TSUQ)/bc/webdynpro/sap/app")).toBe(true);
    expect(isLaunchpadUrl("https://host:44300/sap(cz1TSUQ)/bc/ui2/flp")).toBe(true);
    // Elsewhere than the start of the path it is nothing.
    expect(isWebguiUrl("https://host/x/sap(cz1)/bc/gui/sap/its/webgui")).toBe(false);
    expect(isWebguiUrl("https://host/sap(cz1)/bc/ui2/flp#/sap/bc/gui/sap/its/webgui")).toBe(false);
  });
});

describe.skipIf(!exe)("a request of a Web GUI frame that lingers", () => {
  /**
   * A page of its own for each test (the count of its requests is the page's), so the tests run at once. `holding`:
   * the requests the test holds, which end when it says so, or never.
   */
  const { test, current: S } = concurrentTests(
    async () => {
      const holding: Route[] = [];
      const { context, page } = await openTestPage({ viewport: { width: 1200, height: 900 } });
      await page.route("**/*", async (r) => {
        const url = new URL(r.request().url());
        if (url.pathname.includes("/held/")) {
          holding.push(r);
          return;
        }
        if (r.request().method() === "POST") {
          await new Promise((x) => setTimeout(x, 50));
          return r.fulfill({ contentType: "text/plain", body: "ok" }).catch(() => {});
        }
        return r.fulfill({ contentType: "text/html", body: /\/bc\/gui\/sap\/its\/webgui/i.test(url.pathname) ? WEBGUI : LAUNCHPAD });
      });
      await page.goto("http://sap.test/sap/bc/ui2/flp?sap-client=100");
      const frame = page.frames().find((f) => f.url().includes("/its/webgui")) as Frame;
      await frame.waitForSelector("#ToolbarOkCode");
      const session: WebGuiSession = fastWebGuiFrame(frame);
      return { context, frame, session, holding };
    },
    async (st: { context: BrowserContext; holding: Route[] }) => {
      for (const r of st.holding.splice(0)) await r.abort().catch(() => {});
      await st.context.close().catch(() => {});
    },
  );

  const failure = (p: Promise<unknown>) =>
    p.then(
      (v) => String(v),
      (e: unknown) => (e instanceof ActionError ? `ERR ${e.message}` : `not an ActionError: ${String(e)}`),
    );

  test("a request started before the launchpad moved the frame to its /sap(…)/ address, ended after it, no longer holds every wait (O2C-01)", async () => {
    const { frame, holding } = S();
    // The frame asks for its icon sheet; the launchpad then opens the next app in the same frame.
    await frame.evaluate(() => (window as unknown as { held: (u: string) => void }).held("/sap/public/held/icons.svg"));
    await new Promise((r) => setTimeout(r, 100));
    expect(holding.length).toBe(1);
    await frame.evaluate(() => {
      location.href = "/sap(cz1SYNTHETIC)/bc/gui/sap/its/webgui/";
    });
    await frame.waitForURL(/\/sap\(cz1SYNTHETIC\)\//);
    await frame.waitForSelector("#ToolbarOkCode");
    // The request ends now, under the frame's new address.
    for (const r of holding.splice(0)) await r.fulfill({ contentType: "image/svg+xml", body: "<svg/>" }).catch(() => {});
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    const note = await failure(act(webguiSessionOf(frame), { do: "key", key: "Enter", timeout: 3 }));
    // A request still counted would hold the wait until the action's timeout (GAVE_UP), or end it as one that lingers.
    expect(note).not.toContain(GAVE_UP);
    expect(webguiSessionOf(frame).lingered).toBeUndefined();
    expect(note).toStartWith("key Enter");
    // Generous under load: a wait for the request would run into the action's own timeout of 3 s.
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(await frame.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual(["vkey/0"]);
    // A key that moves in the page stays there; Enter after it reaches SAP and does not (a batch reads its status bar
    // as SAP's answer then, SAP-144).
    await act(webguiSessionOf(frame), { do: "key", key: "Tab", timeout: 3 });
    expect(webguiSessionOf(frame).stayedInPage).toBe(true);
    await failure(act(webguiSessionOf(frame), { do: "key", key: "Enter", timeout: 3 }));
    expect(webguiSessionOf(frame).stayedInPage).toBe(false);
    expect(await frame.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual(["vkey/0", "vkey/0"]);
    // Typing waits for nothing either.
    expect(await failure(act(webguiSessionOf(frame), { do: "set", id: "ctxtZ-DATE", value: "12/08/2026", timeout: 3 }))).not.toContain(GAVE_UP);
  }, 20_000);

  test("a request that stays open while Web GUI takes input again ends the wait with the screen, and the answer says so", async () => {
    const { frame, session } = S();
    session.staleMs = 400;
    // Never answered: a request of the frame that is no step (the page is unlocked).
    await frame.evaluate(() => (window as unknown as { held: (u: string) => void }).held("/sap/public/held/forever.svg"));
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    const note = await failure(act(session, { do: "key", key: "Enter", timeout: 5 }));
    expect(note).not.toContain(GAVE_UP);
    expect(note).toStartWith("key Enter");
    // The wait ended on the request that lingers, after 0.4 s without traffic: not on the action's timeout.
    expect(note).toContain("(A request of the page was still open when Web GUI took input again; the server stopped waiting for it after 0.4 s without traffic. The screen below is the page as it is now: if it is not what the step should lead to, look again in a moment.)");
    expect(session.lingered).toBe(400);
    // Generous under load: a wait for the request would run into the action's own timeout of 5 s.
    expect(Date.now() - t0).toBeLessThan(5000);
    // It was given up on: the next action does not wait for it again, and says nothing of it.
    const t1 = Date.now();
    const next = await failure(act(session, { do: "key", key: "Enter", timeout: 5 }));
    expect(next).toStartWith("key Enter");
    expect(next).not.toContain("still open");
    // A wait for it again would end as one that lingers (the note above), or at the action's timeout of 5 s.
    expect(session.lingered).toBeUndefined();
    expect(Date.now() - t1).toBeLessThan(5000);
  }, 20_000);

  test("a step Web GUI is working on (its page locked) is still waited for, however long it is quiet", async () => {
    const { frame, session, holding } = S();
    session.staleMs = 300;
    // The step's own request is never answered: the page stays locked.
    await frame.evaluate(() => {
      (window as unknown as { stepUrl: string }).stepUrl = "/sap/bc/gui/sap/its/webgui/held/step";
    });
    const note = await failure(act(session, { do: "key", key: "Enter", timeout: 2 }));
    expect(note).toStartWith(`ERR ${GAVE_UP} 2 s.`);
    for (const r of holding.splice(0)) await r.fulfill({ body: "ok" }).catch(() => {});
  }, 20_000);

  test("a step's POST is still waited for where the page does not say it is locked and shows no loading sign", async () => {
    const { frame, session, holding } = S();
    session.staleMs = 300;
    // A Web GUI without oLS.bLocked: only the step's open POST says a report is running.
    await frame.evaluate(() => {
      (window as unknown as { stepUrl: string }).stepUrl = "/sap/bc/gui/sap/its/webgui/held/step";
      delete (window as unknown as { oLS?: unknown }).oLS;
      (window as unknown as { oLS: { n: number } }).oLS = { n: 0 };
    });
    const note = await failure(act(session, { do: "key", key: "Enter", timeout: 2 }));
    expect(note).toStartWith(`ERR ${GAVE_UP} 2 s.`);
    for (const r of holding.splice(0)) await r.fulfill({ body: "ok" }).catch(() => {});
  }, 20_000);
});
