/**
 * Dropdown entries that share a text (SAP-120). In VF01 on S/4HANA the billing types G2 and JGL are both
 * "Credit Memo"; the reader matched the text the input shows against the entries and took the last one,
 * so G2 read as JGL. The entry is known by its key: the one SAP drew (lsdata key 4), or the one this
 * server chose in the page by key. A text that two entries share chooses neither. The page is made up,
 * with S/4HANA's markup (key 3 names the field, the list box is named by aria-controls), and no SAP data.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/dropdown-same-text.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { compact } from "../../src/core/compact.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../src/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const SID = "wnd[0]/usr/cmbZBILL-FKART";
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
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
