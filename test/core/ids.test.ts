import { resolveIn } from "../../src/webgui/screen.js";
import { describe, expect, test } from "bun:test";
import { closestIds, closestText, names, nearMiss, resolveId, severalText, shortIds } from "../../src/core/ids.js";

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
