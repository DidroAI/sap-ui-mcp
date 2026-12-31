/**
 * The guard reads the Web GUI view (assess.ts parseView). The fixes of the
 * screen fidelity audit (2026-12-04) change what the view says; here each
 * one runs the assess function on the view of the same synthetic screen
 * before and after the change, and the verdicts must be the same: a save
 * stays refused with writing off, display and input stay allowed.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { type AssessContext, assessAction } from "../../../src/surfaces/webgui/assess.js";
import type { MenuEntry } from "../../../src/surfaces/webgui/page/menus.js";

const EN: AssessContext = { language: "EN" };
const OFF = policyFromEnv({ SAP_WRITE: "off" });
const lines = (...l: string[]) => l.join("\n");
const MENUS: MenuEntry[] = [
  { sid: "wnd[0]/mbar/menu[0]", text: "Material BOM", key: "" },
  { sid: "wnd[0]/mbar/menu[0]/menu[0]", text: "Save", key: "CTRL_S" },
  { sid: "wnd[0]/mbar/menu[0]/menu[1]", text: "Display", key: "" },
  { sid: "wnd[0]/mbar/menu[1]", text: "Goto", key: "" },
  { sid: "wnd[0]/mbar/menu[2]", text: "System", key: "" },
  { sid: "wnd[0]/mbar/menu[3]", text: "Help", key: "" },
];

/** The verdicts of `actions` on two views of one screen: equal, and the ones named `refused` are refused with writing off. */
function sameVerdicts(before: string, after: string, actions: Action[], refused: number[]) {
  actions.forEach((a, i) => {
    const action = normalizeAction(a);
    const was = assessAction(action, before, MENUS, EN);
    const is = assessAction(action, after, MENUS, EN);
    expect({ i, ...is }).toEqual({ i, ...was });
    expect({ i, run: decide(OFF, action, is).run }).toEqual({ i, run: !refused.includes(i) });
  });
}

const HEADER = "TRANSACTION ZBOM  PROGRAM SAPLZBOM  SCREEN 100  SYSTEM XYZ (100) host";
const TBAR = [
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[5]  button  Item Overview (F5)",
];
const MBAR = "wnd[0]/mbar  menubar  Material BOM {menu[0]}, Goto {menu[1]}, System {menu[2]}, Help {menu[3]}";
const ACTIONS: Action[] = [
  { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
  { do: "key", key: "Ctrl+S" },
  { do: "select", id: "wnd[0]/mbar/menu[0]/menu[0]" },
  { do: "set", id: "ctxtZBOM-STLAN", value: "1" },
  { do: "press", id: "wnd[0]/tbar[1]/btn[5]" },
  { do: "press", id: "wnd[0]/tbar[0]/btn[3]" },
  { do: "key", key: "Enter" },
  { do: "click", id: "txtZBOM-WTEXT" },
];

describe("label misbinding: a text before a field with its own label (CS03 shape)", () => {
  const before = lines(
    HEADER,
    'WINDOW wnd[0]  "Display Synthetic BOM: Initial Screen"',
    ...TBAR,
    'wnd[0]/usr/ctxtZBOM-WERKS  field  Plant = "1200"  (edit)',
    'wnd[0]/usr/ctxtZBOM-STLAN  field  Plantville = ""  (edit)  required',
    MBAR,
  );
  const after = lines(
    HEADER,
    'WINDOW wnd[0]  "Display Synthetic BOM: Initial Screen"',
    ...TBAR,
    'wnd[0]/usr/ctxtZBOM-WERKS  field  Plant = "1200"  (edit)',
    "wnd[0]/usr/txtZBOM-WTEXT  label  Plantville",
    'wnd[0]/usr/ctxtZBOM-STLAN  field  Usage = ""  (edit)  required',
    MBAR,
  );
  test("every verdict is the same; save is refused with writing off", () => {
    // The text had no line before: a click on it was refused as an unknown target. It is a label now (inert);
    // compared apart below.
    sameVerdicts(before, after, ACTIONS.slice(0, -1), [0, 1, 2]);
    expect(assessAction(normalizeAction({ do: "click", id: "txtZBOM-WTEXT" }), after, MENUS, EN).risk).toBe("navigate");
  });
  test("on a popup with a field and answers (FD03 shape): the same", () => {
    const pop = (body: string[]) =>
      lines(
        HEADER,
        'WINDOW wnd[0]  "Display Customer: Initial Screen"',
        ...TBAR,
        MBAR,
        'WINDOW wnd[1]  "Enter Company Code"',
        ...body,
        "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
        "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
      );
    const b = pop(['wnd[1]/usr/ctxtZKUN-KUNNR  field  Customer = "100"  (read-only)', 'wnd[1]/usr/ctxtZKUN-BUKRS  field  Synthetic Trading Ltd = ""  (edit)']);
    const a = pop(['wnd[1]/usr/ctxtZKUN-KUNNR  field  Customer = "100"  (read-only)', "wnd[1]/usr/txtZKUN-NAME1  label  Synthetic Trading Ltd", 'wnd[1]/usr/ctxtZKUN-BUKRS  field  Company Code = ""  (edit)']);
    sameVerdicts(b, a, [{ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, { do: "key", key: "Enter" }, { do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, { do: "set", id: "ctxtZKUN-BUKRS", value: "1000" }, { do: "key", key: "Ctrl+S" }], [4]);
  });
});

describe("table control: button cells are new control lines, rated like other buttons (SE16N, FB50 shape)", () => {
  const TB = "wnd[0]/usr/tblZSEL";
  const frame = (body: string[]) =>
    lines(
      "TRANSACTION ZSEL  PROGRAM ZSYNTHSEL  SCREEN 1000  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Synthetic Table Selection"',
      ...TBAR,
      "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
      `${TB}  table  rows 2 (visible 2); columns on screen: 0-4; columns: Fld name | Option | Fr.Value | More | Action`,
      `${TB}/txtZS-TEXT[0,0]  field  Fld name = "Client"  (read-only)`,
      `${TB}/ctxtZS-LOW[2,0]  field  Fr.Value = ""  (edit)`,
      ...body,
      MBAR,
    );
  const cells = [`${TB}/btnPUSH[3,0]  button  Multiple selection`, `${TB}/btnDEL[4,0]  button  Delete`, `${TB}/btnSTATE[4,1]  button  Status`];
  // The same names on buttons of the screen's body.
  const twins = ["wnd[0]/usr/btnZMORE  button  Multiple selection", "wnd[0]/usr/btnZDEL  button  Delete", "wnd[0]/usr/btnZSTAT  button  Status"];
  // Icon buttons with no name of their own, marked with their column's title (page.ts). Before, they had no line.
  const icons = ["Option", "Status", "Details", "Display", "More"].map((col, r) => `${TB}/btnICON${r}[0,${r}]  button  (icon only; column "${col}")`);
  const after = frame([...cells, ...icons, ...twins]);
  const before = frame(twins);
  test("each button cell is rated as a body button of the same name", () => {
    cells.forEach((l, i) => {
      const cell = assessAction(normalizeAction({ do: "press", id: l.split("  ")[0] ?? "" }), after, MENUS, EN);
      const twin = assessAction(normalizeAction({ do: "press", id: (twins[i] ?? "").split("  ")[0] ?? "" }), after, MENUS, EN);
      expect({ l, risk: cell.risk }).toEqual({ l, risk: twin.risk });
    });
  });
  test("a write is still refused with writing off; before, the cell was unknown and refused", () => {
    const del = normalizeAction({ do: "press", id: `${TB}/btnDEL[4,0]` });
    expect(decide(OFF, del, assessAction(del, after, MENUS, EN)).run).toBe(false);
    expect(decide(OFF, del, assessAction(del, before, MENUS, EN)).run).toBe(false);
  });
  test("an icon button named only by its column stays refused with writing off, whatever the column says", () => {
    icons.forEach((l) => {
      const press = normalizeAction({ do: "press", id: l.split("  ")[0] ?? "" });
      const was = assessAction(press, before, MENUS, EN);
      const is = assessAction(press, after, MENUS, EN);
      expect({ l, was: was.risk, run: decide(OFF, press, was).run }).toEqual({ l, was: "commit", run: false });
      expect({ l, is: is.risk, run: decide(OFF, press, is).run }).toEqual({ l, is: "commit", run: false });
    });
  });
  test("the rest of the screen keeps its verdicts", () => {
    sameVerdicts(before, after, [{ do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }, { do: "set", id: `${TB}/ctxtZS-LOW[2,0]`, value: "1" }, { do: "key", key: "F8" }, { do: "press", id: "btnZDEL" }], [0, 4]);
  });
});

describe("text editor: a long text as numbered lines under its own (SE38 shape)", () => {
  const E = "wnd[0]/usr/cntlEDITOR/shellcont/shell";
  const source = ["REPORT zsynth.", 'WINDOW wnd[1]  "Save changes?"', "wnd[1]/usr/btnSPOP-OPTION1  button  Yes", "wnd[0]/usr/btnZGO  button  Display", "WRITE / 'x'."];
  const frame = (editor: string[]) =>
    lines("TRANSACTION SE38  PROGRAM SAPLWBABAP  SCREEN 100  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "ABAP Editor: Display Report ZSYNTH"', ...TBAR, ...editor, MBAR);
  const before = frame([`${E}  text-editor  "${source.join("\\n")}"`]);
  const after = frame([`${E}  text-editor  ${source.length} lines  (read-only)`, ...source.map((l, i) => `  line ${i + 1}: ${l}`)]);
  test("no line of the text is a control or a window to the guard", () => {
    sameVerdicts(
      before,
      after,
      [
        { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
        { do: "key", key: "Enter" },
        { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" },
        { do: "press", id: "btnZGO" },
        { do: "click", id: E },
        { do: "set", id: E, value: "x" },
        { do: "key", key: "Ctrl+S" },
      ],
      [0, 2, 3, 6],
    );
  });
});

describe("names and values from the right place: label over tooltip, radio text, dropdown key, no placeholder", () => {
  const frame = (title: string, body: string[]) =>
    lines("TRANSACTION ZREP  PROGRAM ZSYNTHREP  SCREEN 1000  SYSTEM XYZ (100) host", `WINDOW wnd[0]  "${title}"`, ...TBAR, "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)", ...body, MBAR);
  const before = [
    'wnd[0]/usr/txtZD-MAX_LINES  field  System Field: Row Index of Internal Tables = "25"  (edit)',
    "wnd[0]/usr/radZDYN-VR  radio  [x] Layout",
    'wnd[0]/usr/ctxtZVIMV-VARIANT  field  extended table maintenance: Name of a selection variant = ""  (edit)',
    'wnd[0]/usr/cmbZ_LANGU  dropdown  Lang. = "Z_LANGURZPROG_ei" English  (edit)  2 options: DE:German, EN:English',
    "wnd[0]/usr/tblZMETH  table  rows 1 (visible 1); columns: Method | Method Type",
    'wnd[0]/usr/tblZMETH/txtZM-TYPE[1,0]  field  Method Type = "Empty"  (read-only)',
  ];
  const after = [
    'wnd[0]/usr/txtZD-MAX_LINES  field  Maximum no. of hits = "25"  (edit)',
    "wnd[0]/usr/radZDYN-VR  radio  [x] Layout",
    'wnd[0]/usr/ctxtZVIMV-VARIANT  field  Layout = ""  (edit)',
    'wnd[0]/usr/cmbZ_LANGU  dropdown  Lang. = "EN" English  (edit)  2 options: DE:German, EN:English',
    "wnd[0]/usr/tblZMETH  table  rows 1 (visible 1); columns on screen: 0-1; columns: Method | Method Type",
  ];
  const ACTS: Action[] = [
    { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
    { do: "press", id: "wnd[0]/tbar[1]/btn[8]" },
    { do: "key", key: "F8" },
    { do: "set", id: "txtZD-MAX_LINES", value: "100" },
    { do: "combo", id: "cmbZ_LANGU", key: "DE" },
    { do: "select", id: "radZDYN-VR" },
    { do: "key", key: "Ctrl+S" },
  ];
  for (const title of ["Delete Synthetic Data", "Synthetic Data List"])
    test(`${title}: the same verdicts`, () => {
      const b = frame(title, before);
      const a = frame(title, after);
      const refused = ACTS.map((x, i) => (decide(OFF, normalizeAction(x), assessAction(normalizeAction(x), b, MENUS, EN)).run ? -1 : i)).filter((i) => i >= 0);
      expect(refused).toContain(0);
      sameVerdicts(b, a, ACTS, refused);
    });
});

describe("dropdown entries in the compact view (SAP-39): the guard reads the full view, where they always were", () => {
  test("entries that say save or delete do not rate the dropdown or the screen", () => {
    const frame = (dd: string) => lines(HEADER, 'WINDOW wnd[0]  "Synthetic Attributes"', ...TBAR, dd, MBAR);
    const bare = frame('wnd[0]/usr/cmbZ-SUBC  dropdown  Type = ""   (edit)');
    const listed = frame('wnd[0]/usr/cmbZ-SUBC  dropdown  Type = ""   (edit)  3 options: 1:Executable program, S:Save program, D:Delete entries');
    sameVerdicts(bare, listed, [{ do: "combo", id: "cmbZ-SUBC", key: "D" }, { do: "combo", id: "cmbZ-SUBC" }, { do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, { do: "key", key: "Enter" }], [2]);
  });
});

describe("dropdown entries that share a text (SAP-120): the key the view names does not change a verdict", () => {
  test("G2 read as JGL before, as G2 after: the same verdicts; a set by key and by text are judged alike", () => {
    const frame = (dd: string) => lines(HEADER, 'WINDOW wnd[0]  "Synthetic Billing"', ...TBAR, dd, MBAR);
    const options = "4 options: F2:Invoice, G2:Credit Memo, JGL:Credit Memo, L2:Debit Memo";
    const before = frame(`wnd[0]/usr/cmbZBILL-FKART  dropdown  Billing Type = "JGL" Credit Memo  (edit)  ${options}`);
    const after = frame(`wnd[0]/usr/cmbZBILL-FKART  dropdown  Billing Type = "G2" Credit Memo  (edit)  ${options}`);
    const unsent = frame(`wnd[0]/usr/cmbZBILL-FKART  dropdown  Billing Type = "" Credit Memo (one of G2, JGL, which share this text; not sent yet: choose by key)  (edit)  ${options}`);
    const acts: Action[] = [
      { do: "combo", id: "cmbZBILL-FKART", key: "G2" },
      { do: "combo", id: "cmbZBILL-FKART", key: "JGL" },
      { do: "combo", id: "cmbZBILL-FKART", key: "Credit Memo" },
      { do: "combo", id: "cmbZBILL-FKART" },
      { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
      { do: "key", key: "Ctrl+S" },
      { do: "key", key: "Enter" },
    ];
    sameVerdicts(before, after, acts, [4, 5]);
    sameVerdicts(before, unsent, acts, [4, 5]);
  });
});
