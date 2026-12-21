/**
 * Small gaps of the Web GUI surface found in the review before 0.7.0, each on a made-up page (no SAP data):
 * the field that owns a list, menu ids with an escape, a greyed-out toolbar button, the dropdown entry an action
 * names, DOM ids in selectors, and the start transaction read without serialising the whole page.
 * The browser tests need a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { cssId } from "../../src/webgui/controls.js";
import { webguiActInFrame, webguiAssessInFrame } from "../../src/webgui/index.js";
import { entryIndex } from "../../src/webgui/lists.js";
import { extractFacts, extractMenus, focusListOwner } from "../../src/webgui/page.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const HEAD = `<div id="cuaheader" lsdata="{1:'Synthetic'}">Synthetic</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">`;
const page0 = (body: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${HEAD}${body}</body></html>`;

describe("the dropdown entry an action names, in the list it opened", () => {
  const S = "wnd[0]/usr/cmbZ-TYPE";
  const entries = [
    { key: "", text: "" },
    { key: "A", text: "Order type A" },
    { key: "B", text: "Order type B" },
    { key: "F2", text: "F2 Invoice" },
  ];

  test("a key, a whole text, or the one text that starts with the words", () => {
    expect(entryIndex(S, entries, "b")).toBe(2);
    expect(entryIndex(S, entries, "Order type A")).toBe(1);
    expect(entryIndex(S, [{ key: "", text: "F2 Invoice" }], "F2")).toBe(0);
    expect(entryIndex(S, entries, "")).toBe(0);
  });

  test("a start or a part that several entries share is not a guess at the first: it is refused, with the entries", () => {
    // It chose "Order type A" before.
    expect(entryIndex(S, entries, "order")).toContain('"order" is ambiguous in wnd[0]/usr/cmbZ-TYPE: A, B');
    expect(entryIndex(S, entries, "Order type")).toContain("is ambiguous");
    // A part that is no whole word of one text ("voic") chose "F2 Invoice" before.
    expect(entryIndex(S, entries, "voic")).toContain('no entry "voic" in wnd[0]/usr/cmbZ-TYPE');
  });
});

test("a DOM id is quoted in a selector, whatever it holds", () => {
  expect(cssId("M0:46::btn[1]")).toBe('[id="M0:46::btn[1]"]');
  expect(cssId('a"b\\c', "tr")).toBe('tr[id="a\\"b\\\\c"]');
});

describe.skipIf(!exe)("Web GUI surface gaps, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the field a list belongs to gets the focus back, never an entry of the list that names the list", async () => {
    // The list comes first in the page, and an entry of it names it in its lsdata, as its field does.
    await page.setContent(
      page0(`<div id="LB9" role="listbox" style="position:absolute;top:0;left:0;width:300px;height:60px;background:white;z-index:10">
  <div id="LB9-0" tabindex="0" lsdata="{1:'LB9',2:'A'}">A</div></div>
<button data-sap-act="x" style="position:absolute;top:10px;left:10px;width:40px;height:20px">Save</button>
<input id="OWN" style="position:absolute;top:100px" data-ls="{1:'FREETEXT',3:'LB9'}">`),
    );
    expect(await page.evaluate(focusListOwner)).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("OWN");
  });

  test("a menu entry whose id holds an escape is read from the menu's template as from its drawn row", async () => {
    const odd = String.raw`wnd[0]/mbar/menu[0]/menu[it\'s]`;
    await page.setContent(
      page0(`<div class="lsMnu--root"><xmp><table><tr lsdata="{1:'Partner',18:${sid("wnd[0]/mbar/menu[0]", "GuiMenu")}}"></tr>
<tr lsdata="{1:'Odd\\x20one',15:'F7',18:${sid(odd, "GuiMenu")}}"></tr></table></xmp></div>`),
    );
    expect(await page.evaluate(extractMenus)).toContainEqual({ sid: odd, text: "Odd one", key: "F7" });
  });

  test("a greyed-out button pressed as a toolbar's is refused at once, not clicked or waited for", async () => {
    await page.setContent(
      page0(`<div ct="B" id="GB1" class="lsButton lsButton--disabled" aria-disabled="true" style="display:inline-block;width:30px;height:20px" onclick="window.greyClicked=1" lsdata="{4:'Role\\x20Detail',5:false,27:${sid("wnd[0]/usr/btnZROLE", "GuiButton")}}"></div>`),
    );
    const t0 = Date.now();
    const said = await webguiActInFrame(page.mainFrame(), { do: "toolbar", id: "wnd[0]/usr", button: "btnZROLE" }).catch((e: Error) => e.message);
    expect(said).toContain("wnd[0]/usr/btnZROLE is greyed out: SAP does not offer it on this screen now");
    expect(Date.now() - t0).toBeLessThan(3000);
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

  test("combo with a start two entries share is refused by chooseEntry itself: no entry clicked", async () => {
    // The list is drawn only when the arrow next to the field is clicked: its entries are not read before, so
    // chooseEntry itself judges the entry. It took the first "Order type ..." entry before.
    const list = `<div id="LBT" ct="LIB_PS" class="lsListbox"><div ct="LIB_I" data-itemkey="A" onclick="window.picked=1">Order type A</div><div ct="LIB_I" data-itemkey="B" onclick="window.picked=2">Order type B</div></div>`;
    await page.setContent(
      page0(`<table class="lsField lsField--list"><tr><td><input id="CBT" ct="CB" readonly title="Order type" value=""
  lsdata="{2:'LBT',20:${sid("wnd[0]/usr/cmbZ-TYPE", "GuiComboBox")}}"></td><td><div id="CBT-btn" style="width:16px;height:16px" onclick="document.getElementById('HOLD').innerHTML=window.LIST">v</div></td></tr></table>
<div id="HOLD"></div>`),
    );
    await page.evaluate((l) => ((window as unknown as { LIST: string }).LIST = l), list);
    const said = await webguiActInFrame(page.mainFrame(), { do: "combo", id: "cmbZ-TYPE", key: "order" }).catch((e: Error) => e.message);
    expect(said).toContain('"order" is ambiguous in wnd[0]/usr/cmbZ-TYPE');
    expect(await page.evaluate(() => (window as unknown as { picked?: number }).picked)).toBeUndefined();
    expect(await page.locator("#CBT").inputValue()).toBe("");
  });

  test("the start transaction is read from Web GUI's script, without serialising the whole page; elsewhere it is still found", async () => {
    const spy = () => {
      const w = window as unknown as { serialised: number };
      w.serialised = 0;
      const get = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")?.get;
      Object.defineProperty(document.documentElement, "innerHTML", {
        get() {
          w.serialised++;
          return get?.call(this);
        },
      });
    };
    await page.setContent(page0(`<script>var cfg = {urltxstr:'*VA01 VBAK-VBELN=1'};</script>`));
    await page.evaluate(spy);
    expect((await page.evaluate(extractFacts)).transaction).toBe("VA01 (start)");
    expect(await page.evaluate(() => (window as unknown as { serialised: number }).serialised)).toBe(0);
    // Not in a script: the whole page is read, so the transaction lists still see it.
    await page.setContent(page0(`<div data-start="urltxstr:'SE38'"></div>`));
    expect((await page.evaluate(extractFacts)).transaction).toBe("SE38 (start)");
  });
});
