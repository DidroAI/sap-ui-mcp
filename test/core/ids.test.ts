/**
 * Control ids: whether a handle names an id, the handle the compact view shows, which control an id means, ids
 * written nearly right (SAP-56), and ids whose names hold a "/" (below). Synthetic ids.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { compact } from "../../src/view/compact.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { sameControl } from "../../src/view/diff.js";
import { closestIds, closestText, endsWithId, idSegments, isTableCell, lastSegment, names, nearMiss, parentId, resolveId, severalText, shortIds, stripTabs, writtenLast } from "../../src/core/ids.js";
import type { Action } from "../../src/core/types.js";
import { stripTab } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { type AssessContext, assessAction, findControl, parseView } from "../../src/surfaces/webgui/assess.js";
import { resolveIn, tabOfStrip } from "../../src/surfaces/webgui/screen.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

// Synthetic ids, in the shape SAP GUI scripting gives them.
const TREE = "wnd[0]/usr/tabsZ_TABSTRIP*/tabpT\\08/ssubBODY:ZPROG:4152/subTEXT:ZLIB:2100/cntlSPLITTER/shellcont/shellcont/shell/shellcont[0]/shell";
const EDITOR = "wnd[0]/usr/tabsZ_TABSTRIP*/tabpT\\08/ssubBODY:ZPROG:4152/subTEXT:ZLIB:2100/cntlSPLITTER/shellcont/shellcont/shell/shellcont[1]/shell";
const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
const IDS = [
  "wnd[0]/tbar[0]/okcd",
  "wnd[0]/tbar[0]/btn[3]",
  "wnd[0]/tbar[1]/btn[3]",
  "wnd[0]/tbar[1]/btn[8]",
  "wnd[0]/usr/ctxtZHDR-TYPE",
  "wnd[0]/usr/subA:ZPROG:0110/txtZHDR-NOTE",
  "wnd[0]/usr/subB:ZPROG:0120/txtZHDR-NOTE",
  TREE,
  EDITOR,
  "wnd[0]/sbar",
];

describe("names: does a handle name an id", () => {
  test("the id itself, its last segment, and any earlier segments in order", () => {
    expect(names(TREE, TREE)).toBe(true);
    expect(names(TREE, "shell")).toBe(true);
    expect(names(TREE, "shellcont[0]/shell")).toBe(true);
    expect(names(TREE, "cntlSPLITTER/shellcont[0]/shell")).toBe(true);
    expect(names(TREE, "cntlSPLITTER/shell")).toBe(true);
  });
  test("not another last segment, a segment that is not there, or segments out of order", () => {
    expect(names(TREE, "shellcont[1]/shell")).toBe(false);
    expect(names(TREE, "cntlGRID1/shell")).toBe(false);
    expect(names(TREE, "shellcont[0]/cntlSPLITTER/shell")).toBe(false);
    expect(names(TREE, "shellcont[0]")).toBe(false);
  });
});

describe("shortIds: the handle the compact view shows", () => {
  const h = shortIds(IDS);
  test("the last segment when it is unique", () => {
    expect(h.get("wnd[0]/usr/ctxtZHDR-TYPE")).toBe("ctxtZHDR-TYPE");
    expect(h.get("wnd[0]/tbar[0]/okcd")).toBe("okcd");
    expect(h.get("wnd[0]/sbar")).toBe("sbar");
    expect(h.get("wnd[0]/tbar[1]/btn[8]")).toBe("btn[8]");
  });
  test("as few earlier segments as make it unique", () => {
    expect(h.get("wnd[0]/usr/subA:ZPROG:0110/txtZHDR-NOTE")).toBe("subA:ZPROG:0110/txtZHDR-NOTE");
    expect(h.get("wnd[0]/tbar[0]/btn[3]")).toBe("tbar[0]/btn[3]");
    expect(h.get("wnd[0]/tbar[1]/btn[3]")).toBe("tbar[1]/btn[3]");
  });
  test("two shells under a wildcard tab strip get short handles, each naming one control", () => {
    expect(h.get(TREE)).toBe("cntlSPLITTER/shellcont[0]/shell");
    expect(h.get(EDITOR)).toBe("cntlSPLITTER/shellcont[1]/shell");
    for (const id of IDS) expect(resolveId(IDS, h.get(id) ?? "")).toEqual({ id });
  });
  test("a shell keeps its container even when it is the only one", () => {
    expect(shortIds([GRID, "wnd[0]/sbar"]).get(GRID)).toBe("cntlGRID1/shell");
  });
  test("the same control in a popup and behind it: the window tells them apart", () => {
    const two = shortIds(["wnd[0]/usr/ctxtX", "wnd[1]/usr/ctxtX"]);
    expect(two.get("wnd[1]/usr/ctxtX")).toBe("wnd[1]/ctxtX");
    expect(two.get("wnd[0]/usr/ctxtX")).toBe("wnd[0]/ctxtX");
  });
  test("an id listed twice counts once", () => {
    expect(shortIds(["wnd[0]/usr/subA/txtX", "wnd[0]/usr/subA/txtX"]).get("wnd[0]/usr/subA/txtX")).toBe("txtX");
  });
});

describe("resolveId: which control an id means", () => {
  test("a full id, a last segment, a handle", () => {
    expect(resolveId(IDS, EDITOR)).toEqual({ id: EDITOR });
    expect(resolveId(IDS, "ctxtZHDR-TYPE")).toEqual({ id: "wnd[0]/usr/ctxtZHDR-TYPE" });
    expect(resolveId(IDS, "shellcont[1]/shell")).toEqual({ id: EDITOR });
    expect(resolveId(IDS, " btn[8] ")).toEqual({ id: "wnd[0]/tbar[1]/btn[8]" });
  });
  test("a handle that names several controls is not guessed", () => {
    expect(resolveId(IDS, "shell")).toEqual({ several: [TREE, EDITOR] });
    expect(resolveId(IDS, "btn[3]")).toEqual({ several: ["wnd[0]/tbar[0]/btn[3]", "wnd[0]/tbar[1]/btn[3]"] });
    expect(severalText("shell", [TREE, EDITOR], shortIds(IDS))).toBe('"shell" names 2 controls on this screen: cntlSPLITTER/shellcont[0]/shell, cntlSPLITTER/shellcont[1]/shell. Use one of these ids.');
  });
  test("of a popup and the window behind it, the popup's control", () => {
    const ids = ["wnd[0]/tbar[0]/btn[0]", "wnd[1]/tbar[0]/btn[0]", "wnd[0]/usr/ctxtX", "wnd[1]/usr/ctxtX"];
    expect(resolveId(ids, "btn[0]")).toEqual({ id: "wnd[1]/tbar[0]/btn[0]" });
    expect(resolveId(ids, "ctxtX")).toEqual({ id: "wnd[1]/usr/ctxtX" });
    expect(resolveId(ids, "wnd[0]/ctxtX")).toEqual({ id: "wnd[0]/usr/ctxtX" });
  });
  test("a full id that is not on the screen: its last segment, by the same rule", () => {
    expect(resolveId(IDS, "wnd[0]/usr/wrong/path/ctxtZHDR-TYPE")).toEqual({ id: "wnd[0]/usr/ctxtZHDR-TYPE" });
    expect(resolveId(IDS, "wnd[0]/usr/wrong/shell")).toEqual({ several: [TREE, EDITOR] });
  });
  test("an id written nearly right names its control when it then names one only (agent runs, 2026-11)", () => {
    const T = "wnd[0]/usr/tabsTAB/tabpT\\01/ssubBODY:ZPROG:4400/tblZPROGTC_ITEMS";
    const ids = [
      "wnd[0]/usr/lblLIKP-VBELN",
      "wnd[0]/usr/ctxtLIKP-VBELN",
      T,
      `${T}/txtZITM-POSNR[0,0]`,
      `${T}/ctxtZITM-MATNR[1,0]`,
      `${T}/txtZITM-MENGE[3,0]`,
      `${T}/ctxtZITM-MATNR[1,1]`,
      `${T}/txtZITM-MENGE[3,1]`,
      "wnd[0]/tbar[0]/btn[11]",
    ];
    // Another case: SAP names are upper case.
    expect(resolveId(ids, "likp-vbeln")).toEqual({ id: "wnd[0]/usr/ctxtLIKP-VBELN" });
    expect(resolveId(ids, "ctxtlikp-vbeln")).toEqual({ id: "wnd[0]/usr/ctxtLIKP-VBELN" });
    // A cell with its column counted wrong: the field's name and the row say which cell.
    expect(resolveId(ids, "ctxtZITM-MATNR[3,0]")).toEqual({ id: `${T}/ctxtZITM-MATNR[1,0]` });
    expect(resolveId(ids, "ZITM-MENGE[2,1]")).toEqual({ id: `${T}/txtZITM-MENGE[3,1]` });
    // The table's own id with a cell's place: the cell of that table there.
    expect(resolveId(ids, "tblZPROGTC_ITEMS[1,1]")).toEqual({ id: `${T}/ctxtZITM-MATNR[1,1]` });
    // A row the screen does not hold, a field the table does not have: nothing, never another row's cell.
    expect(resolveId(ids, "ctxtZITM-MATNR[1,7]")).toEqual({ none: true });
    expect(resolveId(ids, "ctxtZITM-WERKS[4,0]")).toEqual({ none: true });
    expect(resolveId(ids, "tblZPROGTC_ITEMS[2,0]")).toEqual({ none: true });
    // Two candidates are never guessed among: the action is refused with them.
    expect(resolveId([...ids, "wnd[0]/usr/subX/ctxtLIKP-VBELN"], "likp-vbeln")).toEqual({ several: ["wnd[0]/usr/ctxtLIKP-VBELN", "wnd[0]/usr/subX/ctxtLIKP-VBELN"] });
    // An id of a window stays in that window.
    expect(resolveId(ids, "wnd[1]/usr/ctxtlikp-vbeln")).toEqual({ none: true });
  });
  test("an id of another screen names nothing", () => {
    expect(resolveId(IDS, "ctxtZOLD-FIELD")).toEqual({ none: true });
    expect(resolveId(IDS, "cntlGRID1/shell")).toEqual({ none: true });
    expect(resolveId(IDS, "")).toEqual({ none: true });
  });
});

describe("Web GUI: a shell is named by its container", () => {
  const view = ["TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101", 'WINDOW wnd[0]  "SAP Easy Access"', "wnd[0]/usr/cntlIMAGE_CONTAINER/shellcont/shell  tree  14 nodes shown"].join("\n");
  test('"cntlGRID1/shell" on a screen without that grid names nothing, not the other shell (live 2026-11-23)', () => {
    expect(resolveIn(view, "cntlGRID1/shell")).toBe("cntlGRID1/shell");
    expect(resolveIn(view, "cntlIMAGE_CONTAINER/shell")).toBe("wnd[0]/usr/cntlIMAGE_CONTAINER/shellcont/shell");
  });
  test("an element of an HTML viewer that is gone names nothing, not the element with its number in another viewer", () => {
    const V = "wnd[0]/usr/cntlZNEW/shellcont/shell";
    const html = ['WINDOW wnd[0]  "Synthetic"', `${V}  html-viewer`, `${V}/html[1]  link  Show`, `${V}/html[2]  button  Close`].join("\n");
    for (const gone of ["cntlZOLD/shell/html[2]", "wnd[0]/usr/cntlZOLD/shellcont/shell/html[2]", "cntlZOLD/shell/HTML[2]"]) expect(resolveIn(html, gone)).toBe(gone);
    for (const id of ["html[2]", "cntlZNEW/shell/html[2]", "shell/html[2]", `${V}/html[2]`, "cntlznew/shell/HTML[2]"]) expect(resolveIn(html, id)).toBe(`${V}/html[2]`);
  });
});

describe("ids written nearly right (SAP-56): one control or none", () => {
  const SEL = [
    "wnd[0]/usr/txt%_MS_MATNR_%_APP_%-TEXT",
    "wnd[0]/usr/ctxtMS_MATNR-LOW",
    "wnd[0]/usr/ctxtMS_MATNR-HIGH",
    "wnd[0]/usr/lblRF05L-BELNR",
    "wnd[0]/usr/txtRF05L-BELNR",
    "wnd[0]/usr/txtGP_GJAHR",
    "wnd[0]/usr/ctxtONLY-HIGH",
    "wnd[0]/usr/btnBT_SAVE",
    "wnd[0]/usr/lblZLABEL",
    "wnd[0]/usr/txtZPOST",
    "wnd[0]/usr/btnZPOST",
    "wnd[0]/tbar[0]/btn[11]",
  ];
  test("another type in front: the field of that name", () => {
    expect(resolveId(SEL, "ctxtRF05L-BELNR")).toEqual({ id: "wnd[0]/usr/txtRF05L-BELNR" });
    expect(resolveId(SEL, "ctxtGP_GJAHR")).toEqual({ id: "wnd[0]/usr/txtGP_GJAHR" });
    expect(resolveId(SEL, "chkGP_GJAHR")).toEqual({ id: "wnd[0]/usr/txtGP_GJAHR" });
    expect(resolveId(SEL, "wnd[0]/usr/ctxtRF05L-BELNR")).toEqual({ id: "wnd[0]/usr/txtRF05L-BELNR" });
  });
  test("a selection criterion by its name: its -LOW field, never -HIGH", () => {
    expect(resolveId(SEL, "MS_MATNR")).toEqual({ id: "wnd[0]/usr/ctxtMS_MATNR-LOW" });
    expect(resolveId(SEL, "ctxtMS_MATNR")).toEqual({ id: "wnd[0]/usr/ctxtMS_MATNR-LOW" });
    // Only a -HIGH field: nothing.
    expect(resolveId(SEL, "ONLY")).toEqual({ none: true });
    expect(resolveId(SEL, "ctxtONLY")).toEqual({ none: true });
  });
  test("two candidates: refused with them", () => {
    const two = [...SEL, "wnd[0]/usr/subB/txtRF05L-BELNR"];
    expect(resolveId(two, "ctxtRF05L-BELNR")).toEqual({ several: ["wnd[0]/usr/txtRF05L-BELNR", "wnd[0]/usr/subB/txtRF05L-BELNR"] });
    expect(() => resolveIn(two.map((id) => `${id}  field  x`).join("\n"), "ctxtRF05L-BELNR")).toThrow('"ctxtRF05L-BELNR" names 2 controls on this screen');
  });
  test("never a button or a label, and a button among the candidates makes it none", () => {
    expect(resolveId(SEL, "ctxtBT_SAVE")).toEqual({ none: true });
    expect(resolveId(SEL, "BT_SAVE")).toEqual({ none: true });
    expect(resolveId(SEL, "txtZLABEL")).toEqual({ none: true });
    expect(resolveId(SEL, "ctxtZPOST")).toEqual({ none: true });
  });
  test("a cell by its SAP name, column and row (no type in front): that cell, never a button cell or one of a row (gate 2026-12-07 P1)", () => {
    const T = "wnd[1]/usr/tblSAPLV13TC_RADIO";
    const radios: string[] = [0, 1, 2, 3].map((c) => `${T}/radRV130-SELKZ[${c},0]`);
    const radio = (c: number) => radios[c] as string;
    const ids = [...radios, `${T}/txtRV130-TEXT[4,0]`, "wnd[1]/usr/btnACGL_ITEM-EOBJ[36,0]", "wnd[1]/tbar[0]/btn[0]"];
    expect(resolveId(ids, "RV130-SELKZ[3,0]")).toEqual({ id: radio(3) });
    expect(resolveId(ids, "rv130-selkz[0,0]")).toEqual({ id: radio(0) });
    expect(resolveId(ids, "chkRV130-SELKZ[2,0]")).toEqual({ id: radio(2) });
    expect(nearMiss(radio(3), "RV130-SELKZ[3,0]")).toBe(false);
    // A column the row does not hold: the row's cells of that name are several, refused with them.
    expect(resolveId(ids, "RV130-SELKZ[7,0]")).toEqual({ several: radios });
    // A button cell is never read from a nearly written id.
    expect(resolveId(ids, "ACGL_ITEM-EOBJ[36,0]")).toEqual({ none: true });
    expect(resolveId(ids, "txtACGL_ITEM-EOBJ[36,0]")).toEqual({ none: true });
  });
  test("nearMiss: the answer says what was read only for an id written nearly right", () => {
    expect(nearMiss("wnd[0]/usr/txtRF05L-BELNR", "ctxtRF05L-BELNR")).toBe(true);
    expect(nearMiss("wnd[0]/usr/ctxtMS_MATNR-LOW", "MS_MATNR")).toBe(true);
    expect(nearMiss("wnd[0]/usr/ctxtLIKP-VBELN", "likp-vbeln")).toBe(true);
    // Its id, a handle, its SAP name: as written.
    expect(nearMiss("wnd[0]/usr/txtRF05L-BELNR", "wnd[0]/usr/txtRF05L-BELNR")).toBe(false);
    expect(nearMiss("wnd[0]/usr/txtRF05L-BELNR", "txtRF05L-BELNR")).toBe(false);
    expect(nearMiss("wnd[0]/usr/txtRF05L-BELNR", "RF05L-BELNR")).toBe(false);
    expect(nearMiss(TREE, "cntlSPLITTER/shellcont[0]/shell")).toBe(false);
  });
  test("an id that names nothing: the 3 closest ids, as the view names them, never a label", () => {
    expect(closestIds(SEL, "ctxtRF05L-BELNX")).toEqual(["txtRF05L-BELNR", expect.any(String), expect.any(String)]);
    expect(closestIds(SEL, "MS_MATNR-LOX").slice(0, 2).sort()).toEqual(["ctxtMS_MATNR-HIGH", "ctxtMS_MATNR-LOW"]);
    expect(closestIds(SEL, "ZLABEL")).not.toContain("lblZLABEL");
    expect(closestText([])).toBe("");
  });
  test("closest by the SAP name written as part of an id, or by the label the screen shows, with that label (bench: KUNNR, MARA-MATNR)", () => {
    const ids = ["wnd[0]/usr/ctxtDD_KUNNR-LOW", "wnd[0]/usr/ctxtDD_KUNNR-HIGH", "wnd[0]/usr/ctxtDD_BUKRS-LOW", "wnd[0]/usr/ctxtRMMG1-MATNR", "wnd[0]/usr/txtKNA1-NAME1", "wnd[0]/usr/chkX_OPSEL"];
    const labels = new Map([
      ["wnd[0]/usr/ctxtDD_KUNNR-LOW", "Customer account"],
      ["wnd[0]/usr/ctxtRMMG1-MATNR", "Material"],
      ["wnd[0]/usr/txtKNA1-NAME1", "Name"],
      ["wnd[0]/usr/chkX_OPSEL", "Open items"],
    ]);
    expect(closestIds(ids, "KUNNR", 3, false, labels)[0]).toBe("ctxtDD_KUNNR-LOW (Customer account)");
    expect(closestIds(ids, "MARA-MATNR", 3, false, labels)[0]).toBe("ctxtRMMG1-MATNR (Material)");
    expect(closestIds(ids, "Open items", 3, false, labels)[0]).toBe("chkX_OPSEL (Open items)");
    // Without labels, as before: the ids alone.
    expect(closestIds(ids, "KUNNR").slice(0, 2).sort()).toEqual(["ctxtDD_KUNNR-HIGH", "ctxtDD_KUNNR-LOW"]);
  });
});

/**
 * Scripting ids whose names hold a "/" (fidelity audit 2026-12-11): MIRO's tab `tabpITEMS_G/L`, namespaced names
 * (`ctxt/SCMTMS/TOR_ID`, `cmb/SAPMP/SCOPE`, ME21N's cell `txtMEPO1211-/SAPMP/GPOSE[2,0]`) and subscreens
 * (`subSUBBAS05:/CCEE/SAPLYUFI_FOKI:0100`). A "/" separates segments only before a type prefix (lower case).
 * Synthetic screens: no SAP data.
 */
const ITEMS = "wnd[0]/usr/subHEADER_AND_ITEMS:SAPLZMR1:6005/subITEMS:SAPLZMR1:6010/tabsITEMTAB";
const GL = `${ITEMS}/tabpITEMS_G/L`;
const NS = "wnd[0]/usr/subNS:/SCMTMS/SAPLZTOR:0100";

describe("the segments of an id", () => {
  test("a / before an upper-case letter is part of the name", () => {
    expect(idSegments(GL).slice(-2)).toEqual(["tabsITEMTAB", "tabpITEMS_G/L"]);
    expect(lastSegment(GL)).toBe("tabpITEMS_G/L");
    expect(parentId(GL)).toBe(ITEMS);
    expect(lastSegment(`${NS}/ctxt/SCMTMS/TOR_ID`)).toBe("ctxt/SCMTMS/TOR_ID");
    expect(parentId(`${NS}/ctxt/SCMTMS/TOR_ID`)).toBe(NS);
    expect(idSegments(NS)).toEqual(["wnd[0]", "usr", "subNS:/SCMTMS/SAPLZTOR:0100"]);
    expect(lastSegment("tblSAPLZME/txtMEPO1211-/SAPMP/GPOSE[2,0]")).toBe("txtMEPO1211-/SAPMP/GPOSE[2,0]");
    expect(lastSegment("ctxt/SCMTMS/TOR_ID")).toBe("ctxt/SCMTMS/TOR_ID");
    expect(parentId("ctxt/SCMTMS/TOR_ID")).toBe("");
  });

  test("an id with no / in its names splits as before", () => {
    for (const id of ["wnd[0]/usr/cntlGRID1/shellcont/shell/&MB_FILTER", "wnd[0]/usr/cntlGRID1/shellcont/shell/ZPOST", "wnd[0]/usr/cntlGRID1/shellcont/shell/&LOCAL&DELETE_ROW", "wnd[0]/usr/tabsTS/tabpT\\01/ssubBODY:SAPMV45A:4400/cntlTREE/shellcont/shell", "wnd[1]/tbar[0]/btn[0]", "/app/con[0]/ses[0]/wnd[0]/usr/ctxtVBAK-VBELN", "wnd[0]/mbar/menu[2]/menu[1]", "ctxtX"]) {
      expect(idSegments(id)).toEqual(id.split("/"));
      expect(lastSegment(id)).toBe(id.slice(id.lastIndexOf("/") + 1));
    }
  });

  test("an id written with no type prefix after a container: its name, as before", () => {
    expect(writtenLast("wnd[0]/usr/RF05L-BELNR")).toBe("RF05L-BELNR");
    expect(writtenLast("usr/RF05L-BELNR")).toBe("RF05L-BELNR");
    expect(writtenLast("wnd[0]/usr/tblSAPMV13ATC/RV130-SELKZ[3,0]")).toBe("RV130-SELKZ[3,0]");
    expect(writtenLast("wnd[0]/usr/subA:SAPLZ:0100/RF05L-BELNR")).toBe("RF05L-BELNR");
    expect(writtenLast(GL)).toBe("tabpITEMS_G/L");
    expect(writtenLast("wnd[0]/usr/ctxt/SCMTMS/TOR_ID")).toBe("ctxt/SCMTMS/TOR_ID");
    expect(writtenLast(`${NS}/btnBT_/NFM/PROC`)).toBe("btnBT_/NFM/PROC");
    expect(writtenLast("WND[0]/USR/CTXTLIKP-VBELN")).toBe("CTXTLIKP-VBELN");
    expect(writtenLast("wnd[0]/usr/BT_POST")).toBe("BT_POST");
    const ids = ["wnd[0]/usr/txtRF05L-BELNR", "wnd[0]/usr/tblSAPMV13ATC/radRV130-SELKZ[3,0]", GL, "wnd[0]/usr/txtL"];
    expect(resolveId(ids, "wnd[0]/usr/RF05L-BELNR")).toEqual({ id: "wnd[0]/usr/txtRF05L-BELNR" });
    expect(resolveId(ids, "usr/RF05L-BELNR")).toEqual({ id: "wnd[0]/usr/txtRF05L-BELNR" });
    expect(resolveId(ids, "wnd[0]/usr/tblSAPMV13ATC/RV130-SELKZ[3,0]")).toEqual({ id: "wnd[0]/usr/tblSAPMV13ATC/radRV130-SELKZ[3,0]" });
    // A tab with / written on a wrong path is that tab, never txtL.
    expect(resolveId(ids, "wnd[0]/usr/tabsX/tabpITEMS_G/L")).toEqual({ id: GL });
  });

  test("the set-by-SAP diff: a tab with / is not the field L", () => {
    expect(sameControl(GL, "txtL")).toBe(false);
    expect(sameControl("wnd[0]/usr/ctxtVBKD-BSTKD", "VBKD-BSTKD")).toBe(true);
  });

  test("a tail is whole segments; a table cell by its table", () => {
    expect(endsWithId(GL, "tabpITEMS_G/L")).toBe(true);
    expect(endsWithId(GL, "tabsITEMTAB/tabpITEMS_G/L")).toBe(true);
    expect(endsWithId(GL, "L")).toBe(false);
    expect(endsWithId("wnd[0]/usr/cntlGRID1/shellcont/shell/&MB_FILTER", "&MB_FILTER")).toBe(true);
    expect(endsWithId("wnd[0]/usr/cntlGRID1/shellcont/shell/ZPOST", "ZPOST")).toBe(true);
    expect(isTableCell("wnd[0]/usr/tblSAPLZME/txtMEPO1211-/SAPMP/GPOSE[2,0]")).toBe(true);
    expect(isTableCell("wnd[0]/usr/tblSAPLZME/txtMEPO-EBELP[1,0]")).toBe(true);
    expect(isTableCell("wnd[0]/usr/txtMEPO-EBELP[1,0]")).toBe(false);
  });

  test("handles: a name with / is one segment, never its last part", () => {
    const ids = [GL, `${ITEMS}/tabpITEMS_PO`, `${NS}/ctxt/SCMTMS/TOR_ID`, `${NS}/ctxtZTOR-TOR_ID`, "wnd[0]/usr/txtL"];
    const shown = shortIds(ids);
    expect(shown.get(GL)).toBe("tabpITEMS_G/L");
    expect(shown.get(`${NS}/ctxt/SCMTMS/TOR_ID`)).toBe("ctxt/SCMTMS/TOR_ID");
    expect(names(GL, "tabpITEMS_G/L")).toBe(true);
    expect(names(GL, "L")).toBe(false);
    expect(resolveId(ids, "tabpITEMS_G/L")).toEqual({ id: GL });
    expect(resolveId(ids, "tabsITEMTAB/tabpITEMS_G/L")).toEqual({ id: GL });
    expect(resolveId(ids, "wnd[0]/usr/tabsITEMTAB/tabpITEMS_G/L")).toEqual({ id: GL });
    expect(resolveId(ids, "ctxt/SCMTMS/TOR_ID")).toEqual({ id: `${NS}/ctxt/SCMTMS/TOR_ID` });
    // `L` is the field txtL, not the tab's last letter; `TOR_ID` is the field of that name, not the namespaced one.
    expect(resolveId(ids, "L")).toEqual({ id: "wnd[0]/usr/txtL" });
    expect(resolveId(ids, "TOR_ID")).toEqual({ none: true });
  });
});

// A MIRO-like screen: two tabs, one with "/" in its name; namespaced fields, a subscreen of a namespace, a table cell.
const VIEW = [
  "TRANSACTION ZMIRO  PROGRAM SAPLZMR1  SCREEN 6000  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Enter Synthetic Invoice"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Post (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  `${ITEMS}/tabpITEMS_PO  tab  PO Reference (selected)`,
  `${GL}  tab  G/L Account`,
  `${NS}/lbl/SCMTMS/TOR_ID  label  Freight Order`,
  `${NS}/ctxt/SCMTMS/TOR_ID  field  Freight Order = ""  (edit)`,
  `${NS}/btn/SCMTMS/POST  button  Post`,
  `${NS}/btn/SCMTMS/SHOW  button  Display`,
  "wnd[0]/usr/tblSAPLZME/txtMEPO1211-/SAPMP/GPOSE[2,0]  field  Item = \"10\"  (edit)",
  "wnd[0]/usr/tblSAPLZME  table  rows 1; columns: Item",
  "wnd[0]/usr/cntlGRID1/shellcont/shell  grid  1 rows; columns: A=Col A",
  "  row 0: a",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&MB_FILTER  button  Set Filter",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/ZPOST  button  Post",
  "wnd[0]/sbar  status",
].join("\n");

describe("the compact view of a MIRO-like tab strip", () => {
  test("the tab with / stays in its strip; no stray line", () => {
    const out = compact(VIEW).split("\n");
    const strip = out.find((l) => /^tabsITEMTAB {2}tabs {2}/.test(l));
    expect(strip).toContain("G/L Account {tabpITEMS_G/L}");
    expect(strip).toContain("PO Reference {tabpITEMS_PO} (selected)");
    expect(out.some((l) => /^L {2}/.test(l))).toBe(false);
    expect(out.some((l) => l.startsWith("ctxt/SCMTMS/TOR_ID  field  Freight Order"))).toBe(true);
  });
});

const EN: AssessContext = { language: "EN" };
const OFF = policyFromEnv({ SAP_WRITE: "off" });
const MENUS: MenuEntry[] = [];

/** As reader.ts assess: a tab strip's tab (tabOfStrip), else the id resolved; the verdict, and whether it runs with writing off. */
function judged(a: Action, view = VIEW) {
  const action = normalizeAction(a);
  const tab = tabOfStrip(view, action);
  const resolved = tab ? { ...action, id: tab } : action.id ? { ...action, id: resolveIn(view, String(action.id)) } : action;
  const verdict = assessAction(resolved, view, MENUS, EN);
  return { id: resolved.id, risk: verdict.risk, run: decide(OFF, resolved, verdict).run };
}

describe("the guard with writing off judges the control a / name means", () => {
  test("the tab G/L Account: by its id, its handle, its strip with its title; a read", () => {
    const forms: Action[] = [
      { do: "select", id: GL },
      { do: "select", id: "tabpITEMS_G/L" },
      { do: "select", id: "tabsITEMTAB/tabpITEMS_G/L" },
      { do: "select", id: "tabsITEMTAB", value: "G/L Account" },
      { do: "select", id: "tabsITEMTAB", value: "tabpITEMS_G/L" },
    ];
    for (const a of forms) expect({ a, ...judged(a) }).toEqual({ a, id: GL, risk: "navigate", run: true });
  });

  test("a namespaced Post button is refused by its id and its handle; its field and Display run", () => {
    for (const id of [`${NS}/btn/SCMTMS/POST`, "btn/SCMTMS/POST"]) expect(judged({ do: "press", id })).toMatchObject({ id: `${NS}/btn/SCMTMS/POST`, risk: "commit", run: false });
    for (const id of [`${NS}/ctxt/SCMTMS/TOR_ID`, "ctxt/SCMTMS/TOR_ID"]) expect(judged({ do: "set", id, value: "6100000001" })).toMatchObject({ id: `${NS}/ctxt/SCMTMS/TOR_ID`, run: true });
    for (const id of [`${NS}/btn/SCMTMS/SHOW`, "btn/SCMTMS/SHOW"]) expect(judged({ do: "press", id })).toMatchObject({ id: `${NS}/btn/SCMTMS/SHOW`, run: true });
    expect(judged({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toMatchObject({ risk: "commit", run: false });
  });

  test("the last part of a name with / names nothing: refused, never another control", () => {
    expect(findControl(parseView(VIEW), "L")).toBeUndefined();
    expect(findControl(parseView(VIEW), "POST")).toBeUndefined();
    expect(findControl(parseView(VIEW), "wnd[0]/usr/POST")).toBeUndefined();
    expect(findControl(parseView(VIEW), "wnd[0]/usr/btn/SCMTMS/POST")?.id).toBe(`${NS}/btn/SCMTMS/POST`);
    expect(judged({ do: "press", id: "POST" }).run).toBe(false);
    expect(findControl(parseView(VIEW), "wnd[0]/usr/tblSAPLZME/MEPO1211-/SAPMP/GPOSE[2,0]")?.id).toBe("wnd[0]/usr/tblSAPLZME/txtMEPO1211-/SAPMP/GPOSE[2,0]");
  });

  test("a grid's toolbar buttons by their function code, as before", () => {
    expect(judged({ do: "press", id: "&MB_FILTER" })).toMatchObject({ id: "wnd[0]/usr/cntlGRID1/shellcont/shell/&MB_FILTER", run: true });
    for (const id of ["ZPOST", "wnd[0]/usr/ZPOST", "wnd[0]/usr/cntlGRID1/shellcont/shell/ZPOST"]) expect(judged({ do: "press", id }), id).toMatchObject({ risk: "commit", run: false });
    expect(findControl(parseView(VIEW), "wnd[0]/usr/ZPOST")?.id).toBe("wnd[0]/usr/cntlGRID1/shellcont/shell/ZPOST");
  });

  test("a namespaced table cell is a cell of its table", () => {
    expect(judged({ do: "set", id: "txtMEPO1211-/SAPMP/GPOSE[2,0]", value: "20" })).toMatchObject({ id: "wnd[0]/usr/tblSAPLZME/txtMEPO1211-/SAPMP/GPOSE[2,0]", run: true });
  });
});

describe("SAP GUI: a tab with / is a tab of its strip", () => {
  const strip: Control = { id: ITEMS, type: "GuiTabStrip", name: "ITEMTAB" };
  const screen: Screen = {
    transaction: "ZMIRO",
    program: "SAPLZMR1",
    screen: "6000",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Enter Synthetic Invoice",
        controls: [
          strip,
          { id: `${ITEMS}/tabpITEMS_PO`, type: "GuiTab", name: "ITEMS_PO", text: "PO Reference", selected: true },
          { id: GL, type: "GuiTab", name: "ITEMS_G/L", text: "G/L Account" },
        ],
      },
    ],
  } as unknown as Screen;
  test("by its title, its id and its handle", () => {
    for (const value of ["G/L Account", "tabpITEMS_G/L", GL]) expect(stripTab(screen, strip, value).id).toBe(GL);
  });
});

describe("ids written with a container path the screen does not have (bench M5, F10)", () => {
  const ids = [
    "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\01",
    "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02",
    "wnd[0]/usr/tabsTAXI_TABSTRIP_HEAD/tabpT\\07",
    "wnd[0]/usr/cntlSORT/shell",
    "wnd[0]/usr/cntlSORT/shell/tbar/btn&DETAIL",
    "wnd[0]/usr/cntlGRID1/shellcont/shell",
    "wnd[0]/usr/cntlGRID1/shellcont/shell/tbar/btn&SORT_DSC",
    "wnd[0]/usr/cntlGRID1/shellcont/shell/tbar/btn&SORT_ASC",
    "wnd[0]/tbar[1]/btn[8]",
  ];
  test("a tab as its strip and its tail, with a backslash: the strip's tab with that tail", () => {
    expect(resolveId(ids, "tabsTAXI_TABSTRIP_OVERVIEW\\02")).toEqual({ id: "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02" });
    expect(resolveId(ids, "tabsTAXI_TABSTRIP_HEAD\\tabpT\\07")).toEqual({ id: "wnd[0]/usr/tabsTAXI_TABSTRIP_HEAD/tabpT\\07" });
    expect(resolveId(ids, "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW\\01")).toEqual({ id: "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\01" });
    expect(resolveId(ids, "tabsTAXI_TABSTRIP_OVERVIEW\\09")).toEqual({ none: true });
  });
  test("a container on screen and a last segment that names one control in it: that control", () => {
    expect(resolveId(ids, "cntlSORT/shell/toolbar/btn&DETAIL")).toEqual({ id: "wnd[0]/usr/cntlSORT/shell/tbar/btn&DETAIL" });
    // SAP GUI's form of a grid's toolbar button, btn[CODE], read as Web GUI's btn&CODE.
    expect(resolveId(ids, "wnd[0]/usr/cntlGRID1/shellcont/shell/tbar[1]/btn[SORT_DSC]")).toEqual({ id: "wnd[0]/usr/cntlGRID1/shellcont/shell/tbar/btn&SORT_DSC" });
    // Not a container of the screen, or a last segment it does not hold: nothing.
    expect(resolveId(ids, "cntlOTHER/shell/toolbar/btn&DETAIL")).toEqual({ none: true });
    expect(resolveId(ids, "cntlGRID1/shell/toolbar/btn&DETAIL")).toEqual({ none: true });
    // A numbered button is not read as a code.
    expect(resolveId(ids, "cntlGRID1/shell/tbar[1]/btn[8]")).toEqual({ none: true });
  });
  test("closest for a strip and a tail that fits no tab: the strip's tabs", () => {
    expect(stripTabs(ids, "tabsTAXI_TABSTRIP_OVERVIEW\\09")).toEqual(["wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\01", "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02"]);
    expect(stripTabs(ids, "btn&DETAIL")).toEqual([]);
  });
});
