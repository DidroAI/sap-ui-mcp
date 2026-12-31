/**
 * A Web GUI page whose step got no screen back (SAP-246, 0.9.1). In 14 benchmark runs (S/4, mostly after
 * net::ERR_NETWORK_CHANGED) Web GUI's lock stayed on while the page held no SAP screen any more: blank, or SAP's
 * "400 Session Timed Out or Not Found / Session no longer exists" page. Every look then said "SAP is still working on
 * a step ... this screen is from before that step and will change. Look again in a moment", an action waited its whole
 * timeout (180 s), and the agents found the truth only in a screenshot; in none of the 14 did the screen come back
 * (130 calls after the first such answer). The page is made up here; needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/dead-page.test.ts
 */
import { afterAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { deadView } from "../../../src/session/stuck.js";
import { stillWorking } from "../../../src/view/screen.js";
import { refuseIfEnded, STILL_WORKING, webguiView } from "../../../src/surfaces/webgui/index.js";
import { act } from "../../../src/surfaces/webgui/reader.js";
import { extractEnded, WebGuiSession } from "../../../src/surfaces/webgui/session.js";
import { fastWebGuiSession, sharedChrome } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const URL_ = "http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100";

/** SAP's page for a session that is gone, as the agents' screenshots showed it (date made up). */
const TIMED_OUT = "<h1>400 Session Timed Out or Not Found</h1><p>Session no longer exists</p><p>2026-12-24 20:39:42</p>";

/**
 * A screen whose Enter sends a step that never unlocks the page; 100 ms later the page shows `window.answer` in place of
 * the screen. Web GUI's own state (the transaction) stays in the window, as it did on the lab (TRANSACTION SE16N with
 * no program, no screen, no window).
 */
const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20screen'}">Synthetic screen</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<label id="L1" lsdata="{1:'F1',3:'Order',19:${sid("wnd[0]/usr/lblZ-ORDER", "GuiLabel")}}">Order</label>
<input id="F1" value="Session Timed Out" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZ-ORDER", "GuiCTextField")}}">
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT01'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZPROG/0100'}"></div>
<script>
  window.sap = { its: { arrSystemParams: { 't-code': 'ZT01' } } };
  window.oLS = { bLocked: function () { return window.stuck === true; } };
  window.posted = 0;
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    window.stuck = true;
    window.posted++;
    fetch('/sap/bc/gui/sap/its/webgui/post', { method: 'POST', body: JSON.stringify([{ post: 'vkey/0/ses[0]' }]) });
    if (window.answer !== undefined) setTimeout(function () { document.body.innerHTML = window.answer; }, window.answerAfter || 100);
  });
</script>
</body></html>`;

describe.skipIf(!exe)("a Web GUI page that holds no SAP screen while its lock stays on", () => {
  const contexts: BrowserContext[] = [];
  afterAll(async () => {
    await Promise.all(contexts.map((c) => c.close()));
  });

  /**
   * The page, its session with short waits, and what its Enter leaves on the page (undefined: the screen stays), `after`
   * ms after Enter. The step's request is answered with SAP's 400 page, or `ok`: answered 200 (the step reached SAP).
   */
  async function open(answer?: string, { after = 100, ok = false } = {}): Promise<{ page: Page; session: WebGuiSession }> {
    const context = await (await sharedChrome()).newContext();
    contexts.push(context);
    const page = await context.newPage();
    const step = ok ? { status: 200, contentType: "text/plain", body: "" } : { status: 400, contentType: "text/html", body: TIMED_OUT };
    await page.route("**/*", (r) => (r.request().method() === "POST" ? r.fulfill(step) : r.fulfill({ contentType: "text/html", body: PAGE })));
    await page.goto(URL_);
    if (answer !== undefined) await page.evaluate(([a, ms]) => Object.assign(window, { answer: a, answerAfter: ms }), [answer, after] as const);
    return { page, session: fastWebGuiSession(new WebGuiSession(page.mainFrame())) };
  }
  const failed = (p: Promise<unknown>) => p.then(
    () => "",
    (e: unknown) => (e as Error).message,
  );

  test("SAP's page of a session that timed out: the step's answer says the session ended, at once, not after its timeout", async () => {
    const { page, session } = await open(TIMED_OUT);
    const t0 = Date.now();
    const said = await failed(act(session, { do: "key", key: "Enter", timeout: 6 }));
    expect(said).toStartWith('The SAP session in this tab has ended: the page says "400 Session Timed Out or Not Found Session no longer exists');
    expect(said).not.toContain("SAP was still working after");
    // The step's own wait would have lasted 6 s; the end is read once a second.
    expect(Date.now() - t0).toBeLessThan(5000);
    // A look and the next action say so too, and the next action sends nothing.
    expect(await webguiView(session, { compact: true })).toContain('NOTE The SAP session in this tab has ended: the page says "400 Session Timed Out or Not Found');
    expect(await failed(act(session, { do: "key", key: "Enter" }))).toContain("has ended");
    expect(await page.evaluate(() => (window as unknown as { posted: number }).posted)).toBe(1);
  }, 20_000);

  // Review of #349: the step's request reached SAP (answered 200), then the page became SAP's 400 page while the step's
  // wait ran. The step may have run (a Save): the answer, every look and the next action say it was sent, and that it is
  // to be checked after the new logon before it is sent again.
  test("the session ends while a step that reached SAP is waited for: the answer, a look and the next action say the step was sent", async () => {
    const { page, session } = await open(TIMED_OUT, { after: 600, ok: true });
    const said = await failed(act(session, { do: "key", key: "Enter", timeout: 6 }));
    expect(said).toStartWith('The SAP session in this tab has ended: the page says "400 Session Timed Out or Not Found');
    const sent = /The step \(key Enter\) was sent \d+ s ago, before the session ended: whether SAP ran it is not known\. After the new logon, check whether it took effect before sending it again\./;
    expect(said).toMatch(sent);
    expect(await webguiView(session, { compact: true })).toMatch(sent);
    expect(await webguiView(session, { compact: false })).toMatch(sent);
    const next = await failed(act(session, { do: "key", key: "Enter" }));
    expect(next).toContain("has ended");
    expect(next).toMatch(sent);
    // The check before an action is judged (WebGuiDriver.assess) says the same.
    expect(await failed(refuseIfEnded(session))).toMatch(sent);
    expect(await page.evaluate(() => (window as unknown as { posted: number }).posted)).toBe(1);
  }, 20_000);

  test("the session ends before the step's request leaves: nothing was sent, and the answer says no step", async () => {
    const { page, session } = await open(TIMED_OUT);
    await page.evaluate(() => (document.body.innerHTML = "<h1>400 Session Timed Out or Not Found</h1><p>Session no longer exists</p>"));
    const said = await failed(act(session, { do: "key", key: "Enter" }));
    expect(said).toStartWith("The SAP session in this tab has ended");
    expect(said).not.toContain("was sent");
    expect(await webguiView(session, { compact: true })).not.toContain("was sent");
    expect(await page.evaluate(() => (window as unknown as { posted: number }).posted)).toBe(0);
  }, 20_000);

  // Review of #349: SAP's 400 page in a frame inside the page while the session's frame keeps the lock and holds no
  // screen. The step's wait and the checks before an action read the session's frame only; the look reads it the same
  // way, so all of them say SAP is still working, and the look quotes what the page shows.
  test("SAP's 400 page in a frame inside the page: the look and the actions say the same", async () => {
    const frame = `<iframe srcdoc="${TIMED_OUT.replace(/"/g, "&quot;")}"></iframe>`;
    const { session } = await open(frame);
    expect(await failed(act(session, { do: "key", key: "Enter", timeout: 1 }))).toContain("SAP was still working after 1 s");
    const view = await webguiView(session, { compact: false });
    expect(view).not.toContain("has ended");
    expect(view).toContain('no SAP screen is on the page, only: "400 Session Timed Out or Not Found Session no longer exists');
    expect(stillWorking(view)).toBe(true);
    expect(await failed(act(session, { do: "key", key: "Enter" }))).toStartWith("SAP is still working on the step sent");
    expect(await failed(refuseIfEnded(session))).toBe("");
  }, 20_000);

  test("a blank page: the look says no SAP screen is on it and what to do, and still counts as SAP working", async () => {
    const { session } = await open("");
    expect(await failed(act(session, { do: "key", key: "Enter", timeout: 1 }))).toContain("SAP was still working after 1 s");
    const view = await webguiView(session, { compact: false });
    expect(view).toStartWith("TRANSACTION ZT01");
    expect(view).not.toContain("WINDOW ");
    expect(view).not.toContain("this screen is from before that step");
    expect(view).toContain("no SAP screen is on the page: it is blank");
    expect(view).toContain("ask the user to reload the tab");
    // The step it waits for is named, as on a screen that is there.
    expect(view).toContain("The step (key Enter) was sent");
    // The judge waits for it and acts on nothing (view/screen.ts), and a row of such answers is counted (session/stuck.ts).
    expect(stillWorking(view)).toBe(true);
    expect(deadView(view)).toBe("busy");
    // The compact view says the same.
    expect(await webguiView(session, { compact: true })).toContain("no SAP screen is on the page: it is blank");
  }, 20_000);

  test("another error page: the look quotes what the page says", async () => {
    const { session } = await open("<h1>500 SAP Internal Server Error</h1><p>ERROR: the request could not be processed</p>");
    await failed(act(session, { do: "key", key: "Enter", timeout: 1 }));
    const view = await webguiView(session, { compact: false });
    expect(view).toContain('no SAP screen is on the page, only: "500 SAP Internal Server Error ERROR: the request could not be processed"');
    expect(stillWorking(view)).toBe(true);
  }, 20_000);

  test("a step that runs with its screen on the page: the look is as before", async () => {
    const { session } = await open();
    await failed(act(session, { do: "key", key: "Enter", timeout: 1 }));
    const view = await webguiView(session, { compact: false });
    expect(view).toContain("WINDOW wnd[0]");
    expect(view).toContain(STILL_WORKING);
    expect(view).not.toContain("no SAP screen");
  }, 20_000);

  test("a screen whose field holds those words is no end of the session", async () => {
    const { page } = await open();
    expect(await page.evaluate(extractEnded)).toBe("");
  }, 20_000);
});
