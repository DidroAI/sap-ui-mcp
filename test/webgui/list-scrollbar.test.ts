/**
 * SAP-127: on Web GUI (S/4HANA), "rows" and "scroll" on a classic list that fits on the screen failed with "the
 * scrollbar of wnd[0]/usr could not be read" (VKM1 "SD Documents", MI24, release checks 0.7.2 and 0.7.4: most of
 * O2C-04's failed calls). SAP draws a scrollbar there that counts nothing (no key 10: the reader says "all rows
 * shown"). Now the list reads what is shown; a scrollbar that counts rows but cannot be read says what to do
 * instead, and "rows" reads the rows on show. A synthetic page in Web GUI's markup: no SAP data.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/list-scrollbar.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { Driver } from "../../src/core/types.js";
import { webguiActInFrame, webguiLookInFrame, webguiSessionOf } from "../../src/webgui/index.js";
import { view } from "../../src/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const cell = (c: number, r: number, text: string) => `<div ct="ALT" lsdata="{2:${sid(`wnd[0]/usr/lbl[${c},${r}]`, "ABAPLISTTEXT")}}">${text}</div>`;
const line = (r: number, cells: [number, string][]) => `<tr><td>${cells.map(([c, t]) => cell(c, r, t)).join("")}</td></tr>`;

/** A blocked-documents list: a heading at row 1 and four documents at rows 3 to 6, with the scrollbar `bar` draws. */
const page = (bar: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Blocked\\x20documents'}">Blocked documents</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Back (F3)" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}">Back</div>
<table id="userarealist0" ct="AL" lsdata="{4:7,5:1,10:${sid("wnd[0]/usr", "ABAPLIST")}}"><tbody>
${line(1, [[16, "Document"], [41, "SOrg."], [55, "Cred. Acct"]])}
${line(3, [[16, "9001"], [41, "1000"], [55, "50000001"]])}
${line(4, [[16, "9002"], [41, "1000"], [55, "50000001"]])}
${line(5, [[16, "9003"], [41, "2000"], [55, "50000001"]])}
${line(6, [[16, "9004"], [41, "2000"], [55, "50000001"]])}
</tbody></table>
${bar}
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZBLK'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPMSSY0/0120'}"></div>
</body></html>`;

/** The scrollbar SAP draws on a list that fits: it names its list and counts nothing. */
const IDLE_BAR = `<div id="userarealist0-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{6:'userarealist0',8:'ROW'}">&nbsp;</div>`;
/** A scrollbar that counts 40 rows but says neither where it is nor its page, and has no object to ask. */
const MUTE_BAR = `<div id="userarealist0-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{6:'userarealist0',8:'ROW',10:40}">&nbsp;</div>`;

const ROWS = ["  row 1: Document | SOrg. | Cred. Acct", "  row 3: 9001 | 1000 | 50000001", "  row 4: 9002 | 1000 | 50000001", "  row 5: 9003 | 2000 | 50000001", "  row 6: 9004 | 2000 | 50000001"];
const rowsOf = (out: string) => out.split("\n").filter((l) => l.startsWith("  row ")).map((l) => l.replace(/ \{\d+\}/g, ""));

describe.skipIf(!exe)("SAP-127: Web GUI rows and scroll on a classic list with a scrollbar that cannot be read", () => {
  let context: BrowserContext;
  let tab: Page;
  const look: Driver["look"] = (options) => view(webguiSessionOf(tab.mainFrame()), options);
  beforeAll(async () => {
    ({ context, page: tab } = await openTestPage());
    fastWebGuiFrame(tab.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("a list that fits, with a scrollbar that counts nothing: rows reads what is shown, numbered as the view numbers it", async () => {
    await tab.setContent(page(IDLE_BAR));
    const whole = (await webguiLookInFrame(tab.mainFrame(), true)) ?? "";
    expect(whole).toContain("usr  list  all rows shown");
    expect(rowsOf(whole)).toEqual(ROWS);
    const all = await look({ compact: true, id: "usr", rows: { from: 0, to: 200 } });
    expect(rowsOf(all)).toEqual(ROWS);
    // Nothing scrolled: the read says no word of a scroll.
    expect(all.split("\n").at(-1)).toStartWith("  (rows 1 to 6 of 7. ");
    // The batch's "rows":"0-0" after F8: no error, row 0 is the list's blank first line.
    const first = await look({ compact: true, id: "usr", rows: { from: 0, to: 0 } });
    expect(first).not.toContain("could not be read");
    expect(first.split("\n").at(-1)).toStartWith("  (no rows 0 to 0");
    const cols = await look({ compact: true, id: "usr", rows: { from: 0, to: 200 }, cols: ["Document", "Cred. Acct"] });
    expect(cols).not.toContain("could not be read");
    expect(cols).toContain("9004");
    expect(await webguiActInFrame(tab.mainFrame(), { do: "scroll", id: "usr", to: "last" })).toBe("all rows of wnd[0]/usr are drawn and in the view: nothing to scroll");
  });

  test("a scrollbar that counts rows but cannot be read: rows reads the rows on show and says so; scroll says what to do instead", async () => {
    await tab.setContent(page(MUTE_BAR));
    const out = await look({ compact: true, id: "usr", rows: { from: 0, to: 200 } });
    expect(rowsOf(out)).toEqual(ROWS);
    expect(out).toContain("(not scrolled: the scrollbar of usr could not be read; only the rows on show were read)");
    expect(out).not.toContain("now scrolled there");
    const err = await webguiActInFrame(tab.mainFrame(), { do: "scroll", id: "usr", to: "last" }).then(
      () => "",
      (e: unknown) => (e as Error).message,
    );
    expect(err).toBe('The scrollbar of wnd[0]/usr could not be read, so wnd[0]/usr was not scrolled. sap_look with id "wnd[0]/usr" (no "rows") shows its rows on the screen now.');
  });
});
