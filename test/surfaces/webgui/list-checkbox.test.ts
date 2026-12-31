/**
 * Ticking a checkbox of a classic list in Web GUI (SAP-148). Field test
 * 2026-12-16: on S/4HANA 2025, `check` on SE16's result list (chk[1,5]) and
 * on SE16's "Select Fields for Selection" popup (chk[2,17]) answered "is
 * still unchecked: SAP did not take the change", and `click` on the box was
 * refused. On ECC the same checks worked.
 *
 * The boxes are built from Web GUI's markup of ECC (SE16 and SM37 lists,
 * captured 2026-12-16; values made up, no SAP data): a div ct="ALC" with an
 * image whose class says the state (urCImgOn / urCImgOff, "Ro" when SAP only
 * shows it, and lsdata key 2 true). A box whose ticked look this server does
 * not know stands in for an unknown look.
 *
 * S/4HANA 2025 (SAP-186, lab 2026-12-18, SE16 KNB1 "Select Fields for
 * Selection"): the box is a div ct="ALC" role="checkbox" with a span
 * "-selector" in it. A box SAP ticked has aria-checked="true" and the span's
 * class lsAbapListCheckBox--checked. A click (or Space) ticks the box in the
 * page: only the span's class changes, aria-checked stays "false" until SAP
 * draws the list again. The reader read aria-checked, so it saw no tick,
 * clicked again, and the second click took the tick back. The page's scripts
 * stand in for Web GUI's.
 *
 * Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { verbFor } from "../../../src/surfaces/webgui/controls.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const rejected = (p: Promise<unknown>): Promise<string> =>
  p.then(
    (ok) => `no refusal: ${String(ok)}`,
    (e: unknown) => (e as Error).message,
  );
const ecc = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
/** An lsdata attribute value as S/4HANA 2025 writes it: JSON, quotes escaped for HTML. */
const json = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** A list checkbox as ECC draws it; `ro`: one SAP only shows (SM37's status columns). */
const box = (dom: string, ls: string, on: boolean, ro: boolean, onclick: string) =>
  `<div ct="ALC" id="${dom}" lsdata="${ls}" class="lsAbapList__checkbox lsAbapList__item lsALCIcon" tabindex="0" style="display:inline-block;width:16px;height:19px" onclick="window.boxClicks=(window.boxClicks||0)+1;${onclick}">` +
  `<img class="lsCImgDspl urNoUserSelect urCImg${on ? "On" : "Off"}${ro ? "Ro" : ""}" src="1x1.gif" style="width:12px;height:12px"><span id="${dom}-imgStd" class="lsCBImgStd lsCBImgStdDef ${ro ? "lsCBImgStdRO" : "lsCBImgStdDefHv"}"><span id="${dom}-imgSymb" class="lsCBImgSymb${on ? " lsCBImgSel" : ""}"></span></span></div>`;
/** Web GUI of ECC ticks a box in the page: its image and symbol change. */
const ECC_TOGGLE =
  "var i=this.querySelector('img'),s=this.querySelector('.lsCBImgSymb'),on=/urCImgOff/.test(i.className);i.className=i.className.replace(on?'urCImgOff':'urCImgOn',on?'urCImgOn':'urCImgOff');s.classList.toggle('lsCBImgSel',on);";
/** A box whose image changes to a look this server does not read: the click reached it. */
const UNREAD_TOGGLE = "this.querySelector('.lsCBImgSymb').classList.toggle('lsCBImgSymb--ticked');";
/** A click that only marks the item (a cursor class), the box image stays as it was: no tick. */
const CURSOR_ONLY = "this.classList.add('lsAbapList__item--cursor');";
const text = (dom: string, ls: string, t: string) => `<div ct="ALT" id="${dom}" lsdata="${ls}" style="display:inline-block;min-width:30px" ondblclick="window.chosen='${t}'">${t}</div>`;

const HEAD = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Data\\x20Browser'}">Data Browser</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${ecc("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">`;
const list = (sid: string, rows: string) =>
  `<table id="userarealist0" ct="AL" lsdata="{4:30,5:1,6:30,10:${ecc(sid, "ABAPLIST")}}"><tbody><tr><td>${rows}</td></tr></tbody></table>`;

/** SE16's result list on ECC: a box per line, ticked in the page. */
const SE16_ECC = `${HEAD}${list(
  "wnd[0]/usr",
  `<div>${box("M0:46:::5:1", `{3:${ecc("wnd[0]/usr/chk[1,5]", "ABAPLISTCHECKBOX")}}`, false, false, ECC_TOGGLE)}${text("T1", `{2:${ecc("wnd[0]/usr/lbl[3,5]", "ABAPLISTTEXT")}}`, "100")}${text("T2", `{2:${ecc("wnd[0]/usr/lbl[9,5]", "ABAPLISTTEXT")}}`, "OR")}</div>`,
)}</body></html>`;

/** SM37's job list on ECC: the status columns are boxes SAP only shows. */
const SM37_ECC = `${HEAD}${list(
  "wnd[0]/usr",
  `<div>${box("M0:46:::5:14", `{1:true,2:true,3:${ecc("wnd[0]/usr/chk[14,5]", "ABAPLISTCHECKBOX")}}`, true, true, ECC_TOGGLE)}${text("T3", `{2:${ecc("wnd[0]/usr/lbl[16,5]", "ABAPLISTTEXT")}}`, "Released")}</div>`,
)}</body></html>`;

/** SE16's "Select Fields for Selection" on S/4HANA 2025: a list in a popup, lsdata in JSON without a Type. */
const s4Row = (r: number, field: string, title: string, onclick: string) =>
  `<div>${box(`M1:46:::${r}:2`, json({ "3": { SID: `wnd[1]/usr/chk[2,${r}]`, focusable: "X" } }), false, false, onclick)}` +
  `${text(`M1:46:::${r}:4_l`, json({ "2": { SID: `wnd[1]/usr/lbl[4,${r}]`, focusable: "X" } }), field)}${text(`M1:46:::${r}:36_l`, json({ "2": { SID: `wnd[1]/usr/lbl[36,${r}]` } }), title)}</div>`;
const FIELDS_S4 = `${HEAD}
<div id="webguiPopups"><div id="P1" ct="PW_standards" role="dialog" class="lsPWNew" style="width:600px" lsdata="${json({ "0": false, "13": { SID: "wnd[1]", Type: "GuiModalWindow", ModalNo: 1 }, "16": true })}">
  <header class="lsPWNewHeader"><div role="heading"><span id="P1-header-title-txt">Select Fields for Selection</span></div></header>
  <section class="lsPWNewContentSection">
    <table id="userarealist1" ct="AL" lsdata="${json({ "4": 99, "5": 0, "6": 18, "10": { SID: "wnd[1]/usr", Type: "ABAPLIST" } })}"><tbody><tr><td>
      ${s4Row(17, "AKONT", "Reconciliation acct", UNREAD_TOGGLE)}
      ${s4Row(18, "ZUAWA", "Sort key", "")}
    </td></tr></tbody></table>
    <div id="LB0" ct="B" role="button" tabindex="0" lsdata="${json({ "0": "Execute", "27": { SID: "wnd[1]/tbar[0]/btn[0]", Type: "GuiButton", SubType: "toolbar" } })}" title="Execute (Enter)" onclick="window.executed=1">Execute</div>
  </section>
</div></div></body></html>`;

/** A list checkbox as S/4HANA 2025 draws it (markup as on the lab, SAP-186); a click toggles the span's class only. */
const s4Box = (r: number, on: boolean) =>
  `<div ct="ALC" id="M1:46:::${r}:2" data-ls="{${on ? "1:true," : ""}3:{SID:'wnd[1]/usr/chk[2,${r}]',Type:'ABAPLISTCHECKBOX',focusable:'X'},x:0}" class="lsAbapList__checkbox lsAbapListCheckBox--item lsAbapList__item  lsSemanticColor--text urColorTxtStandard" tabindex="0" role="checkbox" aria-checked="${on}" aria-disabled="false" style="display:inline-block;width:16px;height:27px" ` +
  `onclick="window.boxClicks=(window.boxClicks||0)+1;this.classList.add('lsAbapList__item-inselection','lsAbapList--lastfocused');this.firstChild.classList.toggle('lsAbapListCheckBox--checked')">` +
  `<span id="M1:46:::${r}:2-selector" class="lsAbapListCheckBox${on ? " lsAbapListCheckBox--checked" : ""} lsAbapListCheckBox--hoverable" aria-hidden="true" style="display:inline-block;width:16px;height:16px"></span></div>`;
const s4Line = (r: number, on: boolean, field: string) =>
  `<div>${s4Box(r, on)}<div ct="ALT" id="M1:46:::${r}:4_l" data-ls="{2:{SID:'wnd[1]/usr/lbl[4,${r}]',Type:'ABAPLISTTEXT',focusable:'X'},x:0}" style="display:inline-block;min-width:30px">${field}</div></div>`;
const FIELDS_S4_LAB = FIELDS_S4.replace(/<table id="userarealist1"[\s\S]*?<\/table>/, `<table id="userarealist1" ct="AL" data-ls="{4:97,5:0,6:18,10:{SID:'wnd[1]/usr',Type:'ABAPLIST'}}"><tbody><tr><td>${s4Line(5, true, "KUNNR")}${s4Line(15, false, "AKONT")}</td></tr></tbody></table>`);

describe("the answers name check for a list checkbox", () => {
  test("verbFor: a list checkbox is ticked with check (set and click named press before)", () => {
    expect(verbFor("ABAPLISTCHECKBOX", "wnd[0]/usr/chk[1,13]")).toBe('{"do":"check","id":"chk[1,13]","value":true}');
  });
});

describe.skipIf(!exe)("Web GUI: checkboxes of classic lists, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const show = async (html: string) => {
    await page.setContent(html);
    // setContent keeps the window: what the last page counted is cleared.
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      delete w.boxClicks;
      delete w.executed;
    });
    fastWebGuiFrame(page.mainFrame());
    return page.mainFrame();
  };
  /** The answer's first line: the lines after it say where the change is (in the page, until the next Enter). */
  const act = async (f: Awaited<ReturnType<typeof show>>, a: Parameters<typeof webguiActInFrame>[1]) => (await webguiActInFrame(f, a)).split("\n")[0];
  const win = <T>(key: string) => page.evaluate((k) => (window as unknown as Record<string, T>)[k], key);
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("ECC: a list checkbox ticks with one click, and unticks", async () => {
    const f = await show(SE16_ECC);
    expect(await act(f, { do: "check", id: "usr/chk[1,5]", value: true })).toBe("wnd[0]/usr/chk[1,5] checked");
    expect(await win<number>("boxClicks")).toBe(1);
    expect(await act(f, { do: "check", id: "usr/chk[1,5]", value: false })).toBe("wnd[0]/usr/chk[1,5] unchecked");
    expect(await win<number>("boxClicks")).toBe(2);
  });

  test("click and set on a list checkbox name check (they named press before)", async () => {
    const f = await show(SE16_ECC);
    expect(await rejected(webguiActInFrame(f, { do: "click", id: "usr/chk[1,5]" }))).toBe('Web GUI does not take "click" on wnd[0]/usr/chk[1,5]: use {"do":"check","id":"chk[1,5]","value":true}.');
    expect(await rejected(webguiActInFrame(f, { do: "set", id: "usr/chk[1,5]", value: "X" }))).toContain('Use {"do":"check","id":"chk[1,5]","value":true}');
    expect(await win<number>("boxClicks")).toBeUndefined();
  });

  test("a box whose image changed to a look not read gets no second click; in a popup no unverified way is named", async () => {
    const f = await show(FIELDS_S4);
    const said = await act(f, { do: "check", id: "usr/chk[2,17]", value: true });
    // Before: a second click undid the first, and the check failed with "is still unchecked".
    expect(await win<number>("boxClicks")).toBe(1);
    expect(await page.locator('[id="M1:46:::17:2-imgSymb"]').getAttribute("class")).toContain("lsCBImgSymb--ticked");
    expect(said).toBe("wnd[1]/usr/chk[2,17] clicked once: its box image changed, but this server does not read the new look as checked. Look at the screen before going on.");
  });

  test("S/4 as on the lab (SAP-186): check ticks the box with one click, and the view reads it ticked", async () => {
    const f = await show(FIELDS_S4_LAB);
    expect(await webguiLookInFrame(f, false)).toContain("wnd[1]/usr/chk[2,15]  checkbox  [ ]");
    // Before: "cannot be ticked here: Web GUI took neither of 2 clicks on it" (the second click took the tick back).
    expect(await act(f, { do: "check", id: "usr/chk[2,15]", value: true })).toBe("wnd[1]/usr/chk[2,15] checked");
    expect(await win<number>("boxClicks")).toBe(1);
    expect(await page.locator('[id="M1:46:::15:2"]').getAttribute("aria-checked")).toBe("false");
    expect(await webguiLookInFrame(f, false)).toContain("wnd[1]/usr/chk[2,15]  checkbox  [x]");
    expect(await act(f, { do: "check", id: "usr/chk[2,15]", value: true })).toBe("wnd[1]/usr/chk[2,15] was already checked: nothing changed");
    expect(await win<number>("boxClicks")).toBe(1);
  });

  test("S/4 as on the lab: a box SAP ticked reads ticked, and unticks with one click", async () => {
    const f = await show(FIELDS_S4_LAB);
    expect(await webguiLookInFrame(f, false)).toContain("wnd[1]/usr/chk[2,5]  checkbox  [x]");
    expect(await act(f, { do: "check", id: "usr/chk[2,5]", value: false })).toBe("wnd[1]/usr/chk[2,5] unchecked");
    expect(await win<number>("boxClicks")).toBe(1);
    expect(await webguiLookInFrame(f, false)).toContain("wnd[1]/usr/chk[2,5]  checkbox  [ ]");
  });

  test("S/4 as on the lab: a click that only marks the item (no tick in the span) is still no tick", async () => {
    const f = await show(FIELDS_S4_LAB.replace(/this\.firstChild\.classList\.toggle\('lsAbapListCheckBox--checked'\)/g, ""));
    const said = await rejected(webguiActInFrame(f, { do: "check", id: "usr/chk[2,15]", value: true }));
    expect(said).toBe("wnd[1]/usr/chk[2,15] cannot be ticked here: Web GUI took neither of 2 clicks on it. Look at the screen.");
    expect(await win<number>("boxClicks")).toBe(2);
  });

  test("S/4 as on the lab, guard both ways: ticking is no write; the popup's Execute still is one", async () => {
    const f = await show(FIELDS_S4_LAB);
    expect((await webguiAssessInFrame(f, { do: "check", id: "usr/chk[2,15]", value: true })).risk).toBe("navigate");
    expect((await webguiAssessInFrame(f, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).risk).toBe("commit");
    expect(await win<number>("executed")).toBeUndefined();
  });

  test("a click that only marks the item (cursor class) is not taken for a tick: a second click, then the error", async () => {
    const f = await show(FIELDS_S4.replace(`onclick="window.boxClicks=(window.boxClicks||0)+1;${UNREAD_TOGGLE}"`, `onclick="window.boxClicks=(window.boxClicks||0)+1;${CURSOR_ONLY}"`));
    const said = await rejected(webguiActInFrame(f, { do: "check", id: "usr/chk[2,17]", value: true }));
    expect(said).toBe("wnd[1]/usr/chk[2,17] cannot be ticked here: Web GUI took neither of 2 clicks on it. Look at the screen.");
    expect(await win<number>("boxClicks")).toBe(2);
  });

  test("a box in a popup that takes no click: the error names no unverified way", async () => {
    const f = await show(FIELDS_S4);
    const said = await rejected(webguiActInFrame(f, { do: "check", id: "usr/chk[2,18]", value: true }));
    expect(said).toBe("wnd[1]/usr/chk[2,18] cannot be ticked here: Web GUI took neither of 2 clicks on it. Look at the screen.");
    expect(await win<number>("boxClicks")).toBe(2);
  });

  test("a box in the main window's list that takes no click: the error names the line's double-click (seen on SE16's list)", async () => {
    const f = await show(SE16_ECC.replace(ECC_TOGGLE, ""));
    const said = await rejected(webguiActInFrame(f, { do: "check", id: "usr/chk[1,5]", value: true }));
    expect(said).toBe(
      'wnd[0]/usr/chk[1,5] cannot be ticked here: Web GUI took neither of 2 clicks on it. To choose the line, double-click its text: {"do":"dblclick","id":"wnd[0]/usr/lbl[3,5]"} (SAP takes it as Choose, F2).',
    );
    expect(await win<number>("boxClicks")).toBe(2);
  });

  test("SM37: a box SAP only shows is read-only, the answer says where it is set, and nothing is clicked", async () => {
    const f = await show(SM37_ECC);
    const said = await rejected(webguiActInFrame(f, { do: "check", id: "usr/chk[14,5]", value: false }));
    expect(said).toBe("wnd[0]/usr/chk[14,5] is read-only: SAP only shows it (checked) and sets it from the screen this list was made from. To change it, go back (F3) and change it there.");
    expect(await win<number>("boxClicks")).toBeUndefined();
  });

  test("SM37: asking a read-only box for the state it already shows is no failure", async () => {
    const f = await show(SM37_ECC);
    expect(await act(f, { do: "check", id: "usr/chk[14,5]", value: true })).toBe("wnd[0]/usr/chk[14,5] was already checked: nothing changed");
    expect(await win<number>("boxClicks")).toBeUndefined();
  });

  test("S/4: a box SAP only shows (lsdata in JSON) is read-only too, and nothing is clicked", async () => {
    const ro = box("M1:46:::19:2", json({ "1": true, "2": true, "3": { SID: "wnd[1]/usr/chk[2,19]", focusable: "X" } }), true, true, ECC_TOGGLE);
    const f = await show(FIELDS_S4.replace("</td></tr></tbody></table>", `<div>${ro}${text("M1:46:::19:4_l", json({ "2": { SID: "wnd[1]/usr/lbl[4,19]" } }), "BUKRS")}</div></td></tr></tbody></table>`));
    const said = await rejected(webguiActInFrame(f, { do: "check", id: "usr/chk[2,19]", value: false }));
    expect(said).toStartWith("wnd[1]/usr/chk[2,19] is read-only: SAP only shows it (checked) and sets it from the screen this list was made from.");
    expect(await win<number>("boxClicks")).toBeUndefined();
  });

  test("guard, both ways: ticking a list checkbox is no write; the popup's Execute still is one", async () => {
    const f = await show(FIELDS_S4);
    expect((await webguiAssessInFrame(f, { do: "check", id: "usr/chk[2,17]", value: true })).risk).toBe("navigate");
    expect((await webguiAssessInFrame(f, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).risk).toBe("commit");
    expect((await webguiAssessInFrame(f, { do: "key", key: "Enter" })).risk).toBe("commit");
    expect(await win<number>("executed")).toBeUndefined();
  });
});
