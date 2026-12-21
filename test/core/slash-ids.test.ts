/**
 * Scripting ids whose names hold a "/" (fidelity audit 2026-12-11): MIRO's tab `tabpITEMS_G/L`, namespaced names
 * (`ctxt/SCMTMS/TOR_ID`, `cmb/SAPMP/SCOPE`, ME21N's cell `txtMEPO1211-/SAPMP/GPOSE[2,0]`) and subscreens
 * (`subSUBBAS05:/CCEE/SAPLYUFI_FOKI:0100`). A "/" separates segments only before a type prefix (lower case).
 * Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { compact } from "../../src/core/compact.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { sameControl } from "../../src/core/diff.js";
import { endsWithId, idSegments, isTableCell, lastSegment, names, parentId, resolveId, shortIds, writtenLast } from "../../src/core/ids.js";
import type { Action } from "../../src/core/types.js";
import { stripTab } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { type AssessContext, assessAction, findControl, parseView } from "../../src/webgui/assess.js";
import type { MenuEntry } from "../../src/webgui/page.js";
import { resolveIn, tabOfStrip } from "../../src/webgui/screen.js";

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
