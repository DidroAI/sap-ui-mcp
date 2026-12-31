/**
 * A control's own toolbar in Web GUI ("toolbar" with "button"), on made-up pages (no SAP data): a grid toolbar's
 * button named by its bare function code or its text (field test 2026-12-12, F5), and a greyed-out button (the
 * review before 0.7.0). The guard's side of the same rules, without a browser, is in surfaces/webgui/assess.test.ts ("a
 * toolbar button by its function code"). Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/toolbar.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiActInFrame, webguiAssessInFrame } from "../../../src/surfaces/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const HEAD = `<div id="cuaheader" lsdata="{1:'Synthetic'}">Synthetic</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">`;
const page0 = (body: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${HEAD}${body}</body></html>`;

describe.skipIf(!exe)("a control's toolbar, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("a greyed-out button pressed as a toolbar's is refused at once, not clicked or waited for", async () => {
    await page.setContent(
      page0(`<div ct="B" id="GB1" class="lsButton lsButton--disabled" aria-disabled="true" style="display:inline-block;width:30px;height:20px" onclick="window.greyClicked=1" lsdata="{4:'Role\\x20Detail',5:false,27:${sid("wnd[0]/usr/btnZROLE", "GuiButton")}}"></div>`),
    );
    const t0 = Date.now();
    const said = await webguiActInFrame(page.mainFrame(), { do: "toolbar", id: "wnd[0]/usr", button: "btnZROLE" }).catch((e: Error) => e.message);
    expect(said).toContain("wnd[0]/usr/btnZROLE is greyed out: SAP does not offer it on this screen now");
    // Refused before any click: a click on a greyed-out button would wait for Playwright's whole action timeout (10 s,
    // surfaces/webgui/session.ts), so a bound this generous still tells the two apart on a busy machine.
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(await page.evaluate(() => (window as unknown as { greyClicked?: number }).greyClicked)).toBeUndefined();
  });

  test("a grid toolbar's button by its bare code or its text: assess judges and act presses the same full id (field test 2026-12-12, F5)", async () => {
    const G = "wnd[0]/usr/cntlX/shellcont/shell";
    const btn = (code: string, text: string) =>
      `<div ct="B" id="B${code}" title="${text}" style="display:inline-block;width:60px;height:20px" onclick="window.pressed=(window.pressed||[]).concat('${code}')" lsdata="{4:'${text}',28:${sid(`${G}/btn&${code}`, "GuiButton")}}">${text}</div>`;
    const load = async () => {
      await page.evaluate(() => delete (window as unknown as { pressed?: string[] }).pressed);
      await page.setContent(
        page0(`<div ct="T">${btn("DETAIL", "Details")}${btn("DATA_SAVE", "Keep")}</div>
<table id="grid#1" ct="STCS" lsdata="{29:{ColumnIDs:['A'],${sid(G, "GuiGridView").slice(1)}}" style="width:400px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${G}/colA`, "GuiTableColumn")}}">A</th></tr></thead>
  <tbody><tr><td lsmatrixrowindex="1" lsmatrixcolindex="1">x</td></tr></tbody></table>`),
      );
    };
    const pressed = () => page.evaluate(() => (window as unknown as { pressed?: string[] }).pressed ?? []);
    await load();
    // (a) DETAIL: judged as btn&DETAIL, and btn&DETAIL is what is pressed.
    expect((await webguiAssessInFrame(page.mainFrame(), { do: "toolbar", id: "cntlX/shell", button: "DETAIL" })).risk).toBe("navigate");
    expect(await webguiActInFrame(page.mainFrame(), { do: "toolbar", id: "cntlX/shell", button: "DETAIL" })).toStartWith(`pressed ${G}/btn&DETAIL`);
    expect(await pressed()).toEqual(["DETAIL"]);
    // (b) DATA_SAVE: a commit, and nothing pressed.
    expect((await webguiAssessInFrame(page.mainFrame(), { do: "toolbar", id: "cntlX/shell", button: "DATA_SAVE" })).risk).toBe("commit");
    expect(await pressed()).toEqual(["DETAIL"]);
    // (c) Its text names the same button.
    await load();
    expect((await webguiAssessInFrame(page.mainFrame(), { do: "toolbar", id: "cntlX/shell", button: "Details" })).risk).toBe("navigate");
    expect(await webguiActInFrame(page.mainFrame(), { do: "toolbar", id: "cntlX/shell", button: "Details" })).toStartWith(`pressed ${G}/btn&DETAIL`);
    expect(await pressed()).toEqual(["DETAIL"]);
  });
});
