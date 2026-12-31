/**
 * readTable (GitHub #303) and the guard, on SE16N's screens as SAP GUI scripting (the host's facts) and Web GUI (the
 * reader's view) give them, with SAP_WRITE=off: each step readTable sends (src/mcp/read-table.ts) is judged a read or a
 * navigation and runs; SE16N's own functions that write (Delete All Entries, Save) are still refused. Synthetic screens,
 * built like the live ones of the 2026-12-16 capture; no SAP data.
 */
import { describe, expect, test } from "bun:test";
import type { Action } from "../../src/core/types.js";
import type { Control } from "../../src/surfaces/sapgui/facts.js";
import { com, mainScreen, REFUSED, RUNS, tipButton, web } from "../helpers/guard-screens.js";

const LIST = "wnd[0]/usr/tblSAPLSE16NSELFIELDS_TC";
const field = (id: string, text: string, label: string, changeable = true, type = "GuiCTextField"): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", changeable, label } as Control);

/** SE16N's selection screen with the field list of a table loaded (BUKRS, LAND1), as SAP GUI scripting reads it. */
function guiSelection() {
  const cells = ["BUKRS", "LAND1"].flatMap((f, r): Control[] => [
    field(`${LIST}/txtGS_SELFIELDS-SCRTEXT_M[0,${r}]`, f === "BUKRS" ? "Company Code" : "Country", "", false, "GuiTextField"),
    field(`${LIST}/ctxtGS_SELFIELDS-LOW[2,${r}]`, "", ""),
    field(`${LIST}/ctxtGS_SELFIELDS-HIGH[3,${r}]`, "", ""),
    field(`${LIST}/txtGS_SELFIELDS-FIELDNAME[6,${r}]`, f, "", false, "GuiTextField"),
  ]);
  return mainScreen(
    "SE16N",
    "General Table Display",
    [
      { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" } as Control,
      tipButton("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)"),
      tipButton("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
      tipButton("wnd[0]/tbar[1]/btn[8]", "Online   (F8)"),
      tipButton("wnd[0]/tbar[1]/btn[7]", "Number of Entries   (F7)"),
      tipButton("wnd[0]/tbar[1]/btn[25]", "All Entries: Delete All Entries   (Ctrl+F1)"),
      field("wnd[0]/usr/ctxtGD-TAB", "T001", "Table"),
      field("wnd[0]/usr/txtGD-MAX_LINES", "500", "Maximum no. of hits", true, "GuiTextField"),
      { id: LIST, type: "GuiTableControl", name: "SAPLSE16NSELFIELDS_TC", text: "", tip: "", changeable: true, columns: ["Fld name", "Option", "Fr.Value", "To value", "More", "Output", "Technical name"], rowCount: 2, visibleRowCount: 8 } as unknown as Control,
      ...cells,
    ],
    { program: "SAPLSE16N", screen: "0100" },
  );
}

/** The same screen as the Web GUI reader writes it. */
const WEB = [
  "TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 100  SYSTEM XYZ (100)  USER U",
  'WINDOW wnd[0]  "General Table Display"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[8]  button  Online (F8)",
  "wnd[0]/tbar[1]/btn[7]  button  Number of Entries (F7)",
  "wnd[0]/tbar[1]/btn[25]  button  All Entries: Delete All Entries (Ctrl+F1)",
  'wnd[0]/usr/ctxtGD-TAB  field  Table = "T001"  (edit)  (f4)',
  'wnd[0]/usr/txtGD-MAX_LINES  field  Maximum no. of hits = "500"  (edit)',
  "wnd[0]/usr/chkGD-EDIT  checkbox  [ ] Maintain entries  (read-only)",
  `${LIST}  table  rows 2 (visible 8) "Selection Criteria"; columns: Fld name | Option | Fr.Value | To value | More | Output | Technical name`,
  `${LIST}/txtGS_SELFIELDS-SCRTEXT_M[0,0]  field  Fld name = "Company Code"  (read-only)`,
  `${LIST}/ctxtGS_SELFIELDS-LOW[2,0]  field  Fr.Value = ""  (edit)`,
  `${LIST}/ctxtGS_SELFIELDS-HIGH[3,0]  field  To value = ""  (edit)`,
  `${LIST}/txtGS_SELFIELDS-FIELDNAME[6,0]  field  Technical name = "BUKRS"  (read-only)`,
  `${LIST}/txtGS_SELFIELDS-SCRTEXT_M[0,1]  field  Fld name = "Country"  (read-only)`,
  `${LIST}/ctxtGS_SELFIELDS-LOW[2,1]  field  Fr.Value = ""  (edit)`,
  `${LIST}/ctxtGS_SELFIELDS-HIGH[3,1]  field  To value = ""  (edit)`,
  `${LIST}/txtGS_SELFIELDS-FIELDNAME[6,1]  field  Technical name = "LAND1"  (read-only)`,
];

/** SAP Easy Access, where a readTable may start. */
const GUI_HOME = mainScreen("SMEN", "SAP Easy Access", [{ id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" } as Control, tipButton("wnd[0]/tbar[0]/btn[3]", "Back   (F3)")], { program: "SAPLSMTR_NAVIGATION" });
const WEB_HOME = ["TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 100  SYSTEM XYZ (100)  USER U", 'WINDOW wnd[0]  "SAP Easy Access"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"];

/** The steps of a readTable of T001 where LAND1 = US (or LAND1 = "US..ZZ", a range), in order. */
const STEPS: [string, Action][] = [
  ["the table's name", { do: "set", id: "wnd[0]/usr/ctxtGD-TAB", value: "T001" }],
  ["Enter, which loads the field list", { do: "key", key: "Enter" }],
  ["the maximum of hits", { do: "set", id: "wnd[0]/usr/txtGD-MAX_LINES", value: "201" }],
  ["a filter in its field's row", { do: "set", id: LIST, row: 1, col: "LOW", value: "US" }],
  ["a range's To value in the same row (SAP-255: dates and From..To)", { do: "set", id: LIST, row: 1, col: "HIGH", value: "ZZ" }],
  ["F8 (Online)", { do: "key", key: "F8" }],
];

describe("readTable's steps run with SAP_WRITE=off", () => {
  test("okcode /nSE16N from SAP Easy Access, on both surfaces", () => {
    expect(com(GUI_HOME, { do: "okcode", value: "/nSE16N" })).toEqual(RUNS);
    expect(web(WEB_HOME, { do: "okcode", value: "/nSE16N" })).toEqual(RUNS);
  });
  test("each step on SE16N's selection screen, SAP GUI scripting", () => {
    for (const [what, a] of STEPS) expect([what, com(guiSelection(), a)]).toEqual([what, RUNS]);
  });
  test("each step on SE16N's selection screen, Web GUI", () => {
    for (const [what, a] of STEPS) expect([what, web(WEB, a)]).toEqual([what, RUNS]);
  });
});

describe("SE16N's functions that write are still refused with SAP_WRITE=off (readTable sends none of them)", () => {
  test("Delete All Entries, by its button and by its key; Save", () => {
    for (const a of [{ do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, { do: "key", key: 25 }, { do: "press", id: "wnd[0]/tbar[0]/btn[11]" }] as Action[]) {
      expect([a, com(guiSelection(), a)]).toEqual([a, REFUSED]);
      expect([a, web(WEB, a)]).toEqual([a, REFUSED]);
    }
  });
});
