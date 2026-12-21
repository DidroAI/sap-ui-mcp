/**
 * An input field of a classic list (FORMAT INPUT: the target line of SE63's
 * translation editor, GitHub #138). Web GUI draws it as an <input ct="ALT">;
 * ECC types it ABAPLISTTEXT in its lsdata, S/4HANA 2025 gives only its id.
 * The reader shows it as a field, and "set" types into it as into one.
 *
 * On a fresh screen Ctrl+A in such a field selects nothing and Delete takes
 * one character away (live, SE63 on S/4HANA, 2026-12-11): the page's script
 * stands in for that, so a set that empties the field as an ordinary field
 * leaves the old text behind. Values made up, no SAP data.
 *
 * The browser part needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { aTypeName, isListInput, setRefusal } from "../../src/webgui/controls.js";
import type { MarkedControl } from "../../src/webgui/page.js";
import { webguiActInFrame, webguiLookInFrame } from "../../src/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const control = (c: Partial<MarkedControl>): MarkedControl => ({
  sid: "wnd[0]/usr/txt[0,4]",
  type: "ABAPLISTTEXT",
  modal: 0,
  checked: false,
  readonly: false,
  tag: "INPUT",
  inputType: "text",
  overflow: "",
  dom: "",
  drawnAsText: false,
  disabled: false,
  face: "",
  ...c,
});

describe("setRefusal: an input field of a classic list", () => {
  test("an <input> or <textarea> of a list takes set", () => {
    expect(setRefusal(control({}))).toBeUndefined();
    expect(setRefusal(control({ tag: "TEXTAREA" }))).toBeUndefined();
    expect(isListInput(control({}))).toBe(true);
  });
  test("a list text drawn as text (a div or span) is refused, with the type named in plain words", () => {
    for (const tag of ["DIV", "SPAN"]) {
      const r = setRefusal(control({ sid: "wnd[0]/usr/lbl[0,4]", tag }));
      expect(r).toBe('wnd[0]/usr/lbl[0,4] is a list text, not a field: "set" types into fields only. Use "press" for a button, "select" for a tab or a menu entry.');
      expect(isListInput(control({ tag }))).toBe(false);
    }
  });
  test("a password input of a list is still refused", () => {
    expect(setRefusal(control({ inputType: "password" }))).toContain("this server never types a password");
  });
  test("other list cells are not fields; names take the right article", () => {
    expect(setRefusal(control({ type: "ABAPLISTCHECKBOX", tag: "INPUT" }))).toContain("is a list checkbox, not a field");
    expect(setRefusal(control({ type: "ABAPLISTIMAGE", tag: "DIV" }))).toContain("is a list icon, not a field");
    expect(aTypeName("GuiTab")).toBe("a tab");
    expect(aTypeName("GuiOKCodeField")).toBe("an okcode field");
    expect(aTypeName("ABAPLIST")).toBe("a list");
  });
});

const exe = process.env.SAP_TEST_CHROME;
/** An lsdata attribute value as S/4HANA 2025 writes it: JSON, quotes escaped for HTML. */
const ls = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const OLD = "Texte de la traduction";
/** The list: a label on line 4 and the input after it, typed (ECC) or not (S/4HANA 2025). */
const page = (typed: boolean) => {
  const cell = (id: string) => (typed ? `{2:{ModalNo:0,SID:'${id}',Type:'ABAPLISTTEXT'}}` : ls({ "2": { SID: id } }));
  return `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20translation'}">Synthetic translation</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:{ModalNo:0,SID:'wnd[0]/tbar[0]/okcd',Type:'GuiOKCodeField'}}">
<table id="userarealist0" ct="AL" lsdata="{4:5,5:0,6:5,10:{ModalNo:0,SID:'wnd[0]/usr',Type:'ABAPLIST'}}"><tr><td>
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,2]")}">Source</div>
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[10,2]")}">Translation text</div>
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,4]")}">Target</div>
  <input id="IN" ct="ALT" value="${OLD}" lsdata="${cell("wnd[0]/usr/txt[10,4]")}">
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,5]")}">Empty</div>
  <input id="EMPTY" ct="ALT" value="" lsdata="${cell("wnd[0]/usr/txt[10,5]")}">
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,6]")}">Fixed</div>
  <input id="RO" ct="ALT" value="Fixe" readonly lsdata="${cell("wnd[0]/usr/txt[10,6]")}">
</td></tr></table>
<script>
  // As Web GUI's list input on a fresh screen: the first Ctrl+A selects nothing, and Delete takes one character.
  var first = true;
  document.getElementById('IN').addEventListener('keydown', function (e) {
    if (first && (e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); first = false; this.setSelectionRange(0, 0); }
  });
</script>
</body></html>`;
};

for (const [name, typed] of [
  ["ECC: typed ABAPLISTTEXT", true],
  ["S/4HANA 2025: no Type, ct=ALT only", false],
] as const) {
  describe.skipIf(!exe)(`Web GUI: set on an input field of a classic list (${name})`, () => {
    let context: BrowserContext;
    let p: Page;
    beforeAll(async () => {
      ({ context, page: p } = await openTestPage());
      fastWebGuiFrame(p.mainFrame());
      await p.setContent(page(typed));
    });
    afterAll(async () => {
      await context?.close();
    });

    test("the view shows it as a field, and the compact view names its id", async () => {
      expect(await webguiLookInFrame(p.mainFrame(), false)).toContain(`wnd[0]/usr/txt[10,4]  field   = "${OLD}"  (edit)`);
      const compact = (await webguiLookInFrame(p.mainFrame(), true)) ?? "";
      expect(compact).toContain(`row 4: Target | "${OLD}" {txt[10,4]}`);
      expect(compact).toMatch(/row 6: Fixed \| "Fixe"$/m);
      expect(compact).toContain("a cell that takes input has its id in braces");
    });
    test("set leaves exactly the value typed, though Ctrl+A selects nothing there", async () => {
      const answer = await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/txt[10,4]", value: "Test" });
      expect(answer).toStartWith("set wnd[0]/usr/txt[10,4]");
      expect(answer).not.toContain("holds");
      expect(await p.locator("#IN").inputValue()).toBe("Test");
    });
    test("an empty list input takes set; a read-only one is refused as read-only", async () => {
      await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/txt[10,5]", value: "Neu" });
      expect(await p.locator("#EMPTY").inputValue()).toBe("Neu");
      const r = await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/txt[10,6]", value: "x" }).then(
        () => "",
        (e: unknown) => (e as Error).message,
      );
      expect(r).toContain("is read-only");
      expect(await p.locator("#RO").inputValue()).toBe("Fixe");
    });
    test("a label of the list is still refused", async () => {
      const r = await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/lbl[0,4]", value: "x" }).then(
        () => "",
        (e: unknown) => (e as Error).message,
      );
      expect(r).toContain("is a list text, not a field");
    });
  });
}
