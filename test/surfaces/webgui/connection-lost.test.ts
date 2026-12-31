/**
 * Web GUI's "Server connection not available" message (bench 2026-12-07, Web GUI S/4: the network dropped).
 * It is drawn over the screen without a scripting id and not as one of Web GUI's popup windows, so sap_look
 * printed the old screen as usual and every action failed with "The click on the control did not go through
 * within 10 s", with no reason; agents learnt of it only from a screenshot. Now the view names it right below its
 * header, and an action is refused at once with what happened and what to do. A synthetic page; needs SAP_TEST_CHROME.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { ActionError } from "../../../src/core/types.js";
import { webguiActInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { view } from "../../../src/surfaces/webgui/reader.js";
import { connectionLine, connectionLost, connectionText } from "../../../src/surfaces/webgui/screen.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";
import { plainTimeout } from "../../../src/surfaces/webgui/act.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;

const SCREEN = `
<div id="cuaheader" lsdata="{1:'SAP\\x20Easy\\x20Access'}">SAP Easy Access</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Back (F3)" onclick="window.back=1" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}">Back</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'SMEN'}"></div>`;

/** The message as a layer over the whole page that takes every click; not a Web GUI popup window (no ct="PW..."). */
const OVERLAY = `
<div id="connLayer" style="position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,0.3)">
  <div role="alertdialog" style="margin:100px auto;width:300px;background:#fff">
    <div>Server connection not available</div>
    <div>Try again later.</div>
  </div>
</div>`;

/** A message of the same words that is not drawn: a template, and one moved off the page. */
const HIDDEN = `
<div style="display:none">Server connection not available</div>
<div style="position:absolute;left:-10000px;top:0">Server connection not available</div>
<template><div>Server connection not available</div></template>`;

const page0 = (body: string) => `<!doctype html><html lang="en"><body>${body}</body></html>`;

const failure = (p: Promise<unknown>) =>
  p.then(
    () => "",
    (e: unknown) => (e instanceof ActionError ? e.message : `not an ActionError: ${String(e)}`),
  );

describe("the wording", () => {
  test("says what dropped, that nothing was sent, and what to do", () => {
    expect(connectionText("Server connection not available Try again later.")).toBe(
      'Web GUI shows "Server connection not available Try again later.". The connection to SAP dropped: this page takes no input until it is reloaded. Nothing was sent. Ask the user to check the network and reload the tab (input not saved is lost), then look again.',
    );
    expect(connectionLine("Server connection not available")).toBe(
      'NOTE Web GUI shows "Server connection not available". The connection to SAP dropped: this page takes no input until it is reloaded. The screen below is from before. Ask the user to check the network and reload the tab (input not saved is lost), then look again.',
    );
  });
  test("a click timeout without it stays as it was", () => {
    expect(plainTimeout("locator.click: Timeout 10000ms exceeded.")).toBe("The click on the control did not go through within 10 s.");
    expect(plainTimeout("click: Timeout 10000ms exceeded.")).toBe("The click on the control did not go through within 10 s.");
    expect(plainTimeout("click: something else")).toBe("click: something else");
  });
});

describe.skipIf(!exe)("a dropped connection in the page", () => {
  let context: BrowserContext;
  let page: Page;
  let f: Frame;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    f = page.mainFrame();
    fastWebGuiFrame(f);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("without the message: the view has no note, and an action runs", async () => {
    await page.setContent(page0(SCREEN + HIDDEN));
    const s = webguiSessionOf(f);
    expect(await connectionLost(s)).toBe("");
    const v = await view(s, { compact: true });
    expect(v).not.toContain("connection");
    expect(v).toContain("Back {btn[3]}");
  });

  test("the same words in SAP's own screen (a status bar, a list line, a field) are content, not the message: actions run", async () => {
    const own = `
<div id="sbar" lsdata="{0:'E',1:'No\\x20connection\\x20to\\x20server'}"><span>No connection to server ZRFC_DEST</span></div>
<div lsdata="{0:'x'}"><span>Connection to the server was interrupted at 10:42 (RFC ZDEST)</span></div>
<div>Destination ZDEST: test failed. Server connection not available is the last message of the log.</div>`;
    await page.setContent(page0(SCREEN + own));
    await page.evaluate("window.back = undefined");
    const s = webguiSessionOf(f);
    expect(await connectionLost(s)).toBe("");
    expect(await view(s, { compact: true })).not.toContain("NOTE Web GUI shows");
    expect(await failure(webguiActInFrame(f, { do: "press", id: "btn[3]" }))).not.toContain("connection");
    expect(await page.evaluate("window.back")).toBe(1);
  });

  test("the message in German is found too", async () => {
    await page.setContent(page0(SCREEN + OVERLAY.replace("Server connection not available", "Serververbindung nicht verfügbar").replace("Try again later.", "")));
    expect(await connectionLost(webguiSessionOf(f))).toBe("Serververbindung nicht verfügbar");
  });

  test("with it: sap_look names it right below the header, in the full and the compact view", async () => {
    await page.setContent(page0(SCREEN + OVERLAY));
    const s = webguiSessionOf(f);
    expect(await connectionLost(s)).toBe("Server connection not available Try again later.");
    for (const compact of [false, true]) {
      const lines = (await view(s, { compact })).split("\n");
      expect(lines[0]).toStartWith("TRANSACTION SMEN");
      expect(lines[1]).toBe(connectionLine("Server connection not available Try again later."));
    }
  });

  test("an action is refused at once with the reason and what to do, not after a 10 s timeout; nothing is clicked", async () => {
    await page.setContent(page0(SCREEN + OVERLAY));
    await page.evaluate("window.back = undefined");
    const t0 = Date.now();
    for (const action of [{ do: "press", id: "btn[3]" }, { do: "okcode", value: "/nVA05" }, { do: "key", key: 3 }]) {
      const msg = await failure(webguiActInFrame(f, action));
      // The answer is the reason alone: one after a click's timeout starts "The click on the control did not go through".
      expect([action.do, msg]).toEqual([action.do, connectionText("Server connection not available Try again later.")]);
    }
    // Generous under load: one action that waited for its control (this page has the production 10 s) takes 10 s or more alone.
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(await page.evaluate("window.back")).toBeUndefined();
  });

  test("the message in the page around the Web GUI frame (a launchpad) counts too", async () => {
    await page.setContent(page0(`${OVERLAY}<iframe id="gui" srcdoc="${page0(SCREEN).replace(/"/g, "&quot;")}"></iframe>`));
    const inner = page.frames().find((x) => x !== page.mainFrame()) as Frame;
    await inner.waitForSelector("#ToolbarOkCode");
    fastWebGuiFrame(inner);
    const s = webguiSessionOf(inner);
    expect(await connectionLost(s)).toBe("Server connection not available Try again later.");
    expect((await view(s, { compact: true })).split("\n")[1]).toStartWith('NOTE Web GUI shows "Server connection not available');
    expect(await failure(webguiActInFrame(inner, { do: "press", id: "btn[3]" }))).toStartWith('Web GUI shows "Server connection not available');
  });

  test("a click that times out while the message appears says so, not only that it did not go through", async () => {
    // A page of its own: the click's waits are shorter here, 0.5 s on the first try (firstClickMs, 3 s in production),
    // then the page's default (10 s in production, which the session sets: checked first). The answer names the wait the page had.
    const CLICK_MS = 3000;
    const own = await openTestPage();
    try {
      const g = own.page.mainFrame();
      const setTimeoutSpy = spyOn(own.page, "setDefaultTimeout");
      const session = fastWebGuiFrame(g);
      expect(setTimeoutSpy).toHaveBeenCalledWith(10_000);
      expect(session.firstClickMs).toBe(3000);
      session.firstClickMs = 500;
      own.page.setDefaultTimeout(CLICK_MS);
      // The layer takes the clicks from the start; its words are drawn a moment later, after the check before the act.
      const late = `
<div style="position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,0.3)">
  <div id="msg" role="alertdialog" style="visibility:hidden;margin:100px auto;width:300px;background:#fff">
    <div>Server connection not available</div>
    <div>Try again later.</div>
  </div>
</div>`;
      await own.page.setContent(page0(SCREEN + late));
      await own.page.evaluate("window.back = undefined; setTimeout(() => { document.getElementById('msg').style.visibility = 'visible'; }, 1500)");
      const msg = await failure(webguiActInFrame(g, { do: "press", id: "btn[3]" }));
      expect(msg).toBe(`The click on the control did not go through within ${CLICK_MS / 1000} s: ${connectionText("Server connection not available Try again later.")}`);
      expect(await own.page.evaluate("window.back")).toBeUndefined();
    } finally {
      await own.context.close();
    }
  }, 20_000);

  test("once the message is gone, actions run again", async () => {
    await page.setContent(page0(SCREEN + OVERLAY));
    await page.evaluate("document.getElementById('connLayer').remove(); window.back = undefined");
    const msg = await failure(webguiActInFrame(f, { do: "press", id: "btn[3]" }));
    expect(msg).not.toContain("connection");
    expect(await page.evaluate("window.back")).toBe(1);
  });
});
