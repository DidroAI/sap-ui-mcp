/**
 * Dropdowns in Web GUI: an entry chosen by its key or a whole text, entries that share a text, S/4HANA's markup,
 * a dropdown cell of a table control, and the list a dropdown draws over the page. The pages are made up, with Web
 * GUI's markup, and no SAP data. The browser part needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/dropdowns.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { compact } from "../../../src/view/compact.js";
import { cssId, entryFor } from "../../../src/surfaces/webgui/controls.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { entryIndex } from "../../../src/surfaces/webgui/lists.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";
import { focusListOwner } from "../../../src/surfaces/webgui/page/menus.js";

// The entry an action names. A silent wrong choice found by the Haiku benchmark of 2026-11-23 (its item 4), and
// in the review before 0.7.0.
describe("a dropdown entry is chosen by its exact key, the blank one included", () => {
  // VA02 (W-C03, ECC Web GUI): the delivery block, as `combo` without a key listed it.
  const LIFSK = [
    ["44", "'Pre-production'"],
    ["03", "Bottleneck material"],
    ["91", "Customer Request"],
    ["97", "DEA: Check Form 222"],
    ["98", "DEA: Qty Tolerance"],
    [" ", ""],
  ].map(([key, text]) => ({ key: key ?? "", text: text ?? "" }));
  const sid = "wnd[0]/usr/cmbVBAK-LIFSK";
  test("the blank entry: by an empty key, a space, or ':' as the list writes it", () => {
    for (const w of ["", " ", "  ", ":", " :"]) expect(entryFor(sid, LIFSK, w)).toEqual({ key: " ", text: "", blank: true });
  });
  test("a key, key:text, key text, or a whole text", () => {
    for (const w of ["91", "91:Customer Request", "91 Customer Request", "customer request", "91:"]) expect(entryFor(sid, LIFSK, w)).toEqual({ key: "91", text: "Customer Request", blank: false });
  });
  test("no part of a text that is not whole words is matched: ':' chose 97 (DEA: Check Form 222)", () => {
    for (const w of ["9", "Cust", "Form 22"]) {
      const r = entryFor(sid, LIFSK, w);
      expect(typeof r).toBe("string");
      expect(r as string).toStartWith(`no entry "${w}" in ${sid}: give an entry's key exactly ("" for the blank entry, which clears the field). Its entries (key:text): 44:'Pre-production', 03:Bottleneck material, 91:Customer Request`);
    }
    // Whole words of one text choose it; of several, the answer names their keys.
    expect(entryFor(sid, LIFSK, "Customer")).toEqual({ key: "91", text: "Customer Request", blank: false });
    expect(entryFor(sid, LIFSK, "check form")).toEqual({ key: "97", text: "DEA: Check Form 222", blank: false });
    for (const w of ["DEA:", "DEA"]) expect(entryFor(sid, LIFSK, w)).toStartWith(`"${w}" is ambiguous in ${sid}: 97, 98 (each with "${w}" in its text: DEA: Check Form 222, DEA: Qty Tolerance)`);
  });
  test("a text two entries share is ambiguous, with their keys; a long list is cut (ME21N order types, live 2026-11-23: 5.3 KB)", () => {
    const types = [...Array.from({ length: 37 }, (_, i) => ({ key: `Z${i}`, text: `Type ${i}` })), { key: "AR", text: "Standard PO" }, { key: "NB", text: "Standard PO" }];
    expect(entryFor(sid, types, "Standard PO")).toBe(`"Standard PO" is ambiguous in ${sid}: AR, NB (each "Standard PO"). Give the key of the entry you mean.`);
    const none = entryFor(sid, types, "Rush order") as string;
    expect(none).toEndWith("Z14:Type 14 and 24 more (a combo with no key lists them all)");
    expect(none.length).toBeLessThan(400);
  });
  test("a dropdown without a blank entry cannot be cleared: said", () => {
    expect(entryFor(sid, LIFSK.slice(0, 2), "")).toBe(`${sid} has no blank entry, so it cannot be cleared: choose one of its entries (key:text): 44:'Pre-production', 03:Bottleneck material`);
  });
});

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

// Dropdown entries that share a text (SAP-120). In VF01 on S/4HANA the billing types G2 and JGL are both
// "Credit Memo"; the reader matched the text the input shows against the entries and took the last one,
// so G2 read as JGL. The entry is known by its key: the one SAP drew (lsdata key 4), or the one this
// server chose in the page by key. A text that two entries share chooses neither. The page is made up,
// with S/4HANA's markup (key 3 names the field, the list box is named by aria-controls).
const exe = process.env.SAP_TEST_CHROME;
const SID = "wnd[0]/usr/cmbZBILL-FKART";
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const item = (key: string, text: string) => `<div ct="LIB_I" role="option" data-itemkey="${key}" lsdata="{4:'${text.replace(/ /g, "\\x20")}'}">${text}</div>`;

/** `order`: the entries in the list box, as [key, text]. The input shows G2's text; SAP drew key G2. */
const page = (order: [string, string][]) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20billing'}">Synthetic billing</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<label id="LB1" lsdata="{1:'CB1',3:'Billing\\x20Type',19:${sid("wnd[0]/usr/lblZBILL-FKART", "GuiLabel")}}">Billing Type</label>
<input id="CB1" ct="CB" readonly value="Credit Memo" aria-controls="ZBILL-FKART_ei"
  lsdata="{3:'ZBILL-FKARTZPROG',4:'G2',5:'Credit\\x20Memo',21:${sid(SID, "GuiComboBox")}}">
<div id="ZBILL-FKART_ei" style="display:none">${order.map(([k, t]) => item(k, t)).join("")}</div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT21'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZPROG/0102'}"></div>
<script>
  // As Web GUI does for a dropdown without a function code: the input shows the entry's text; SAP gets it later.
  document.getElementById("CB1").onclick = function () { document.getElementById("ZBILL-FKART_ei").style.display = "block"; };
  document.querySelectorAll("#ZBILL-FKART_ei [ct=LIB_I]").forEach(function (it) {
    it.onclick = function () { document.getElementById("CB1").value = it.innerText; it.parentElement.style.display = "none"; window.picked = it.dataset.itemkey; };
  });
</script>
</body></html>`;

const G2_FIRST: [string, string][] = [["F2", "Invoice"], ["G2", "Credit Memo"], ["JGL", "Credit Memo"], ["L2", "Debit Memo"]];
const JGL_FIRST: [string, string][] = [["F2", "Invoice"], ["JGL", "Credit Memo"], ["G2", "Credit Memo"], ["L2", "Debit Memo"]];

const refusal = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => (e as Error).message,
  );

describe.skipIf(!exe)("Web GUI: dropdown entries that share a text are read and chosen by key", () => {
  let context: BrowserContext;
  let tab: Page;
  const line = async () => ((await webguiLookInFrame(tab.mainFrame(), false)) ?? "").split("\n").find((l) => l.startsWith(`${SID}  dropdown`));
  beforeAll(async () => {
    ({ context, page: tab } = await openTestPage());
    fastWebGuiFrame(tab.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  for (const [name, order] of [["G2 listed first", G2_FIRST], ["JGL listed first", JGL_FIRST]] as const)
    test(`the entry SAP drew is read by its key, whatever the order of the entries (${name})`, async () => {
      await tab.setContent(page([...order]));
      const l = await line();
      expect(l).toStartWith(`${SID}  dropdown  Billing Type = "G2" Credit Memo  (edit)  4 options: `);
      expect(l).toContain("G2:Credit Memo");
      expect(l).toContain("JGL:Credit Memo");
    });

  test("a set by key chooses that entry and the view reads it; a text two entries share is refused with their keys", async () => {
    await tab.setContent(page(G2_FIRST));
    const f = tab.mainFrame();
    const msg = await refusal(webguiActInFrame(f, { do: "combo", id: SID, key: "Credit Memo" }));
    expect(msg).toContain('"Credit Memo" is ambiguous in wnd[0]/usr/cmbZBILL-FKART: G2, JGL');
    expect(await tab.evaluate(() => (window as unknown as { picked?: string }).picked)).toBeUndefined();
    // JGL: its text is the one shown already, but it is another entry.
    const jgl = await webguiActInFrame(f, { do: "combo", id: SID, key: "JGL" });
    expect(jgl).toStartWith(`${SID} = JGL Credit Memo`);
    expect(jgl).not.toContain("already chosen");
    expect(await tab.evaluate(() => (window as unknown as { picked?: string }).picked)).toBe("JGL");
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "JGL" Credit Memo  (edit)`);
    // Back to G2 by key, and a unique text still chooses its entry.
    expect(await webguiActInFrame(f, { do: "combo", id: SID, key: "G2" })).toStartWith(`${SID} = G2 Credit Memo`);
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "G2" Credit Memo  (edit)`);
    expect(await webguiActInFrame(f, { do: "combo", id: SID, key: "Debit Memo" })).toStartWith(`${SID} = L2 Debit Memo`);
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "L2" Debit Memo  (edit)`);
  });

  test("a shared text chosen in the page, not by this server, is not guessed to be one entry", async () => {
    // SAP drew Debit Memo (L2); the input shows "Credit Memo", clicked in the page by someone else: G2 or JGL.
    await tab.setContent(page(G2_FIRST).replace("4:'G2',5:'Credit\\x20Memo'", "4:'L2',5:'Debit\\x20Memo'"));
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "" Credit Memo (one of G2, JGL, which share this text; not sent yet: choose by key)  (edit)`);
    // The list box marks the entry chosen: that one, when it marks one alone.
    const selected = (...keys: string[]) =>
      tab.evaluate((ks) => {
        for (const it of Array.from(document.querySelectorAll("#ZBILL-FKART_ei [ct=LIB_I]"))) it.setAttribute("aria-selected", String(ks.includes(it.getAttribute("data-itemkey") ?? "")));
      }, keys);
    await selected("JGL");
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "JGL" Credit Memo  (edit)`);
    await selected("G2", "JGL");
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "" Credit Memo (one of G2, JGL`);
    await selected();
    // A text that one entry has names it.
    await tab.evaluate(() => {
      (document.getElementById("CB1") as HTMLInputElement).value = "Invoice";
    });
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "F2" Invoice  (edit)`);
  });

  test("this server's choice is read by its key only while SAP has not drawn the dropdown again and the input shows it", async () => {
    const f = tab.mainFrame();
    const input = (fn: (e: HTMLInputElement) => void) => tab.evaluate(`(${fn.toString()})(document.getElementById("CB1"))`);
    // SAP draws the dropdown again in place, with G2 (it took G2, not JGL): its key is read, not the mark.
    await tab.setContent(page(G2_FIRST).replace("4:'G2',5:'Credit\\x20Memo'", "4:'L2',5:'Debit\\x20Memo'").replace('value="Credit Memo"', 'value="Debit Memo"'));
    await webguiActInFrame(f, { do: "combo", id: SID, key: "JGL" });
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "JGL" Credit Memo  (edit)`);
    await input((e) => e.setAttribute("lsdata", e.getAttribute("lsdata")!.replace("4:'L2',5:'Debit\\x20Memo'", "4:'G2',5:'Credit\\x20Memo'")));
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "G2" Credit Memo  (edit)`);
    // The input shows another text: that entry.
    await tab.setContent(page(G2_FIRST));
    await webguiActInFrame(f, { do: "combo", id: SID, key: "JGL" });
    await input((e) => {
      e.value = "Debit Memo";
    });
    expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "L2" Debit Memo  (edit)`);
  });

  for (const how of ["a click in the list", "a key on the input"] as const)
    test(`a choice made in the page after this server's (${how}) is not read as this server's`, async () => {
      // SAP drew L2; this server chose JGL; then the page chose G2, which shows the same text.
      await tab.setContent(page(G2_FIRST).replace("4:'G2',5:'Credit\\x20Memo'", "4:'L2',5:'Debit\\x20Memo'").replace('value="Credit Memo"', 'value="Debit Memo"'));
      await webguiActInFrame(tab.mainFrame(), { do: "combo", id: SID, key: "JGL" });
      expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "JGL" Credit Memo  (edit)`);
      if (how === "a click in the list") await tab.evaluate(() => (document.querySelector('[data-itemkey="G2"]') as HTMLElement).click());
      else
        await tab.evaluate(() => {
          const e = document.getElementById("CB1") as HTMLInputElement;
          e.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
          (window as unknown as { picked?: string }).picked = "G2";
        });
      expect(await tab.evaluate(() => (window as unknown as { picked?: string }).picked)).toBe("G2");
      expect(await line()).toStartWith(`${SID}  dropdown  Billing Type = "" Credit Memo (one of G2, JGL, which share this text; not sent yet: choose by key)  (edit)`);
    });

  test("the guard judges a set by key and the refused set by text on the same dropdown alike", async () => {
    await tab.setContent(page(G2_FIRST));
    const f = tab.mainFrame();
    const byKey = await webguiAssessInFrame(f, { do: "combo", id: SID, key: "JGL" });
    const byText = await webguiAssessInFrame(f, { do: "combo", id: SID, key: "Credit Memo" });
    expect(byKey.risk).toBe("navigate");
    expect(byText.risk).toBe(byKey.risk);
  });

  test("a dropdown cell of a table shows the key next to a text another entry shares", () => {
    const view = [
      "TRANSACTION ZT21  PROGRAM ZPROG  SCREEN 0102  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Synthetic billing"',
      "wnd[0]/usr/tblZTC  table  rows 2 (visible 2); columns: Billing Type",
      'wnd[0]/usr/tblZTC/cmbZI-FKART[0,0]  dropdown  Billing Type = "JGL" Credit Memo  (edit)  3 options: F2:Invoice, G2:Credit Memo, JGL:Credit Memo',
      'wnd[0]/usr/tblZTC/cmbZI-FKART[0,1]  dropdown  Billing Type = "F2" Invoice  (edit)  3 options: F2:Invoice, G2:Credit Memo, JGL:Credit Memo',
    ].join("\n");
    const c = compact(view);
    expect(c).toContain("Billing Type=JGL Credit Memo");
    expect(c).toContain("Billing Type=Invoice");
    // A read-only cell lists no entries, a long list is cut: nothing shows the text is the entry's alone, so the key stays.
    const ro = compact(view.replace(/\(edit\)  3 options: .*$/gm, "(read-only)"));
    expect(ro).toContain("Billing Type=JGL Credit Memo");
    expect(ro).toContain("Billing Type=F2 Invoice");
    const cut = compact(view.replace(/3 options: (.*)$/gm, "31 options: $1, ..."));
    expect(cut).toContain("Billing Type=JGL Credit Memo");
    expect(cut).toContain("Billing Type=F2 Invoice");
    // A text with ", " in it is still counted whole.
    const comma = compact(view.replaceAll("Credit Memo", "Credit, Memo"));
    expect(comma).toContain("Billing Type=JGL Credit, Memo");
    expect(comma).toContain("Billing Type=Invoice");
  });
});

/**
 * VF01's Billing Type as S/4HANA 2025 draws it (live 2026-12-14): each entry shows its key and holds its text in
 * data-itemvalue2, with no lsdata; a chosen entry shows as key and text ("JGL Credit Memo") until SAP draws it again.
 */
const S4 = (drawn: string, shown: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20billing'}">Synthetic billing</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<input id="CB2" ct="CB" readonly value="${shown}" title="Propose Billing Type" aria-controls="ZBILL-FKARTZPROG" aria-roledescription="Dropdown List Box"
  lsdata="{3:'ZBILL-FKARTZPROG',4:'${drawn}',7:true,12:true,21:${sid(SID, "GuiComboBox")}}">
<div id="ZBILL-FKARTZPROG" ct="LIB_PS" role="listbox" style="display:none">${G2_FIRST.map(([k, t]) => `<div ct="LIB_I" role="option" data-itemkey="${k}" data-itemvalue1="${k}" data-itemvalue2="${t}">${k}</div>`).join("")}</div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT21'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZPROG/0102'}"></div>
<script>
  document.getElementById("CB2").onclick = function () { document.getElementById("ZBILL-FKARTZPROG").style.display = "block"; };
  document.querySelectorAll("#ZBILL-FKARTZPROG [ct=LIB_I]").forEach(function (it) {
    it.onclick = function () { document.getElementById("CB2").value = it.dataset.itemkey + " " + it.dataset.itemvalue2; it.parentElement.style.display = "none"; };
  });
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI: S/4HANA's VF01 dropdown markup (entries show their key, texts in data-itemvalue2)", () => {
  let context: BrowserContext;
  let tab: Page;
  const line = async () => ((await webguiLookInFrame(tab.mainFrame(), false)) ?? "").split("\n").find((l) => l.startsWith(`${SID}  dropdown`));
  beforeAll(async () => {
    ({ context, page: tab } = await openTestPage());
    fastWebGuiFrame(tab.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("G2 drawn by SAP reads as G2; its entries are listed with their texts", async () => {
    await tab.setContent(S4("G2", "Credit Memo"));
    expect(await line()).toStartWith(`${SID}  dropdown  Propose Billing Type = "G2" Credit Memo  (edit)  4 options: F2:Invoice, G2:Credit Memo, JGL:Credit Memo, L2:Debit Memo`);
    expect(await webguiActInFrame(tab.mainFrame(), { do: "combo", id: SID })).toBe(`${SID} has 4 entries: F2:Invoice, G2:Credit Memo, JGL:Credit Memo, L2:Debit Memo`);
  });

  test("a set by the shared text is refused with the keys; by key it is chosen and read as that key", async () => {
    await tab.setContent(S4(" ", ""));
    const f = tab.mainFrame();
    expect(await refusal(webguiActInFrame(f, { do: "combo", id: SID, key: "Credit Memo" }))).toContain('"Credit Memo" is ambiguous in wnd[0]/usr/cmbZBILL-FKART: G2, JGL');
    expect(await webguiActInFrame(f, { do: "combo", id: SID, key: "JGL" })).toStartWith(`${SID} = JGL Credit Memo`);
    expect(await line()).toStartWith(`${SID}  dropdown  Propose Billing Type = "JGL" Credit Memo  (edit)`);
    expect(await webguiActInFrame(f, { do: "combo", id: SID, key: "G2" })).toStartWith(`${SID} = G2 Credit Memo`);
    expect(await line()).toStartWith(`${SID}  dropdown  Propose Billing Type = "G2" Credit Memo  (edit)`);
  });

  test("an entry chosen in the page by someone else, shown as key and text, is read by that key", async () => {
    await tab.setContent(S4(" ", "JGL Credit Memo"));
    expect(await line()).toStartWith(`${SID}  dropdown  Propose Billing Type = "JGL" Credit Memo  (edit)`);
  });
});

// A dropdown cell of a table control as S/4HANA Web GUI draws it (MIRO's Tax Code, live 2026-11-22): no
// input, but a text box span (ct CB, role textbox) that holds the SID, the key and the text in its lsdata,
// and names its list box in aria-controls. The reader skipped it, so the column never showed; ECC draws
// an input there.
const CELL = "wnd[0]/usr/tblZPROGTC_ITEMS/cmbZITEM-MWSKZ[8,0]";

const CELL_PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20invoice'}">Synthetic invoice</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:{ModalNo:0,SID:'wnd[0]/tbar[0]/okcd',Type:'GuiOKCodeField'}}">
<table class="lsField lsField--table lsField--list" role="presentation"><tbody><tr><td class="lsField__inputcontainer">
<span role="textbox" aria-roledescription="Dropdown List Box" aria-controls="ZITEM-MWSKZZPROG_ei" readonly="" tabindex="0" id="T1[1,9]_c" ct="CB" class="lsField__input"
  lsdata="{3:'ZITEM-MWSKZZPROG_ei',4:'A0',5:'A0\\x20(Exempt)',7:true,12:true,21:{ModalNo:0,SID:'${CELL}',Type:'GuiComboBox',focusable:'X'}}">A0 (Exempt)</span>
</td></tr></tbody></table>
<div id="ZITEM-MWSKZZPROG_ei" style="display:none"><div ct="LIB_I" data-itemkey="A0" lsdata="{4:'A0\\x20(Exempt)'}"></div><div ct="LIB_I" data-itemkey="A1" lsdata="{4:'A1\\x20(Taxable)'}"></div></div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT20'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZPROG/0100'}"></div>
</body></html>`;

describe.skipIf(!exe)("Web GUI reader: a dropdown cell drawn as a text box span (S/4HANA)", () => {
  const SID = CELL;
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(CELL_PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the cell is listed as a dropdown, with its key, its text and its entries", async () => {
    const full = ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
    const line = full.find((l) => l.startsWith(`${SID}  dropdown`));
    expect(line).toBeDefined();
    expect(line).toContain('= "A0" A0 (Exempt)  (edit)');
    expect(line).toContain("2 options: A0:A0 (Exempt), A1:A1 (Taxable)");
  });

  test("its entries are listed from its list box (combo without a key)", async () => {
    const out = await webguiActInFrame(page.mainFrame(), { do: "combo", id: SID });
    expect(out).toContain("has 2 entries");
    expect(out).toContain("A1:A1 (Taxable)");
  });
});

// The list a dropdown draws over the page, and the DOM ids it is found by (the review before 0.7.0). A bare page:
// the title and the command field, then `body`.
const HEAD = `<div id="cuaheader" lsdata="{1:'Synthetic'}">Synthetic</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">`;
const page0 = (body: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${HEAD}${body}</body></html>`;

test("a DOM id is quoted in a selector, whatever it holds", () => {
  expect(cssId("M0:46::btn[1]")).toBe('[id="M0:46::btn[1]"]');
  expect(cssId('a"b\\c', "tr")).toBe('tr[id="a\\"b\\\\c"]');
});

describe.skipIf(!exe)("a dropdown's list in the page, in a browser", () => {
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
});
