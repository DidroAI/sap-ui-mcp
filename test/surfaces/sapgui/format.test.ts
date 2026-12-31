/**
 * The SAP GUI view (src/surfaces/sapgui/format.ts): the full view of each fixture screen, held to fixtures/expected; what Web
 * GUI's view says too; the header under a popup; and the agent's view, which leaves out what SAP GUI adds around the
 * transaction.
 */
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { compact } from "../../../src/view/compact.js";
import { controlLines, esc, forAgent, fullView, shownTexts } from "../../../src/surfaces/sapgui/format.js";
import type { Control, Screen } from "../../../src/surfaces/sapgui/facts.js";
import { mainOf, mainScreen, sapguiIdentity } from "../../../src/surfaces/sapgui/index.js";
import { expected, NAMES, screen } from "./fixtures.js";

describe("sapgui full view", () => {
  // expected/*.txt is the full view of each fixture screen, kept in the repository and read by people:
  // a change of format shows as a diff there. UPDATE_EXPECTED=1 writes the files again.
  for (const name of NAMES)
    test(`${name}: the full view is the one in fixtures/expected`, () => {
      if (process.env.UPDATE_EXPECTED) writeFileSync(new URL(`./fixtures/expected/${name}.txt`, import.meta.url), `${fullView(screen(name))}\n`);
      expect(fullView(screen(name))).toBe(expected(name));
    });

  test("a password field never shows its content", () => {
    const view = fullView(screen("va01"));
    expect(view).toContain('pwdDEMO-SECRET  field  Secret = ""  (edit)');
    expect(JSON.stringify(screen("va01"))).not.toContain("****");
  });

  test("a grid shows 50 rows and says how many more there are", () => {
    const view = fullView(screen("va05"));
    expect(view).toContain("grid  52 rows; columns: VBELN=Sales Doc. | AUDAT=Doc. Date | NETWR=Net value");
    expect(view).toContain("  row 49: 4749 | 01.02.2005 | 5000.00");
    expect(view).toContain("  ... 2 more rows");
  });

  test("a tree shows what the user sees: nodes under a closed folder are left out", () => {
    const view = fullView(screen("va03-texts"));
    expect(view).toContain("  [-] Header texts  {node 1}\n    Form Header  {node 2}");
    expect(view).toContain("  [+] Other  {node 4}");
    expect(view).not.toContain("Hidden under a closed folder");
  });

  test("rows SAP GUI has not loaded yet (blank at the end) are said as not read, not as empty rows", () => {
    // SE16N: 25 hits, the grid has loaded rows 0 to 12; scripting gives rows 13 to 24 as blank cells.
    const rows = Array.from({ length: 25 }, (_, i) => (i < 13 ? [String(4970 + i), "OR"] : ["", ""]));
    const grid: Control = { id: "wnd[0]/usr/cntlRESULT_LIST/shellcont/shell", type: "GuiShell", name: "shell", sub: "GridView", grid: { cols: ["VBELN", "AUART"], titles: ["Sales Doc.", "SaTy"], rowCount: 25, rows } };
    const lines = controlLines(grid);
    expect(lines).toContain("  row 12: 4982 | OR");
    expect(lines.some((l) => l.startsWith("  row 13:"))).toBe(false);
    expect(lines).toContain("  ... 12 more rows (shown: 0 to 12; scroll for the others)");
    expect(compact(`TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 200\nWINDOW wnd[0]  "Hits"\n${lines.join("\n")}`)).toContain('  ... 12 more rows (shown: 0 to 12): sap_look {"id":"cntlRESULT_LIST/shell","rows":"13-24"} reads them');
    // A grid whose rows are all blank keeps them: nothing says they were not loaded.
    expect(controlLines({ ...grid, grid: { ...grid.grid, rowCount: 2, rows: [["", ""], ["", ""]] } } as Control)).toContain("  row 1:  | ");
  });

  test("a field's own label (lbl<NAME>) names it over LeftLabel; a label with ' = ' keeps the line's grammar", () => {
    // SE16N: SAP GUI's LeftLabel of GD-MAX_LINES is "Runtime" (the row's first label); lblGD-MAX_LINES is its own.
    const s = {
      transaction: "SE16N",
      program: "SAPLSE16N",
      screen: "100",
      windows: [
        {
          id: "wnd[0]",
          title: "General Table Display",
          controls: [
            { id: "wnd[0]/usr/lblGD-MAX_LINES", type: "GuiLabel", name: "GD-MAX_LINES", text: "Maximum no. of hits" },
            { id: "wnd[0]/usr/txtGD-MAX_LINES", type: "GuiTextField", name: "GD-MAX_LINES", text: "25", label: "Runtime", changeable: true },
            { id: "wnd[0]/usr/txtRFCDES-SECURITY", type: "GuiTextField", name: "RFCDES-SECURITY", text: "x", tip: "1: not secure = RFC callback check not secure", changeable: false },
          ],
        },
      ],
    } as unknown as Screen;
    const view = fullView(forAgent(s));
    expect(view).toContain('wnd[0]/usr/txtGD-MAX_LINES  field  Maximum no. of hits = "25"  (edit)');
    expect(view).not.toContain("lblGD-MAX_LINES");
    expect(view).toContain('wnd[0]/usr/txtRFCDES-SECURITY  field  1: not secure: RFC callback check not secure = "x"  (read-only)');
  });

  test("a shell that could not be read says so", () => {
    expect(controlLines({ id: "wnd[0]/usr/shell", type: "GuiShell", name: "shell", sub: "Tree", error: "no\naccess" })).toEqual(["wnd[0]/usr/shell  shell error no access"]);
  });

  test("texts become one line", () => {
    expect(esc("  a\nb \r\n")).toBe("a b");
    expect(esc(undefined)).toBe("");
  });

  test("the compact view keeps the content and shortens ids and table rows", () => {
    const view = compact(fullView(screen("va03")));
    expect(view).toContain('txtVBAK-VBELN  field  Standard Order = "4711"  (read-only)');
    expect(view).toContain("row 1: Item=20; Material=M-02; Order Quantity=1; Rej [x]");
    expect(view.length).toBeLessThan(fullView(screen("va03")).length / 2);
  });
});

describe("sapgui view: what Web GUI's view says too (view-diff 2026-12-06)", () => {
  test("a read-only field that shows an icon is named by its tooltip, as Web GUI writes it", () => {
    // Synthetic: a traffic light with a label of its own, as SAP GUI gives it (IconName, no text).
    const light = { id: "wnd[0]/usr/txtZHDR-LIGHT", type: "GuiTextField", name: "ZHDR-LIGHT", text: "", tip: "Balance not yet determined", label: "Bal.", icon: "S_TL_Y", changeable: false };
    expect(controlLines(light)).toEqual(['wnd[0]/usr/txtZHDR-LIGHT  label  icon "Balance not yet determined"']);
    // A field without an icon, or one that holds a value or takes input, stays a field.
    const { icon: _icon, ...plain } = light;
    expect(controlLines(plain)).toEqual(['wnd[0]/usr/txtZHDR-LIGHT  field  Bal. = ""  (read-only)']);
    expect(controlLines({ ...light, changeable: true })).toEqual(['wnd[0]/usr/txtZHDR-LIGHT  field  Bal. = ""  (edit)']);
  });

  test("a field keeps a LeftLabel only where it names that field (as the Web GUI view names it)", () => {
    const c = (id: string, type: string, extra: Partial<Control> = {}): Control => ({ id: `wnd[0]/usr/${id}`, type, name: id.replace(/^[a-z]+/, ""), text: "", tip: "", changeable: true, ...extra });
    const s = {
      transaction: "ZT01",
      program: "ZPROG",
      screen: "0100",
      windows: [
        {
          id: "wnd[0]",
          title: "Synthetic",
          controls: [
            // A selection screen's two columns: "Value [__] to [__]", then the unit of the second column, whose LeftLabel is the "to".
            c("txtTXT_V01", "GuiTextField", { text: "Value", changeable: false }),
            c("txtSO_V01-LOW", "GuiTextField", { label: "Value" }),
            c("txt%_SO_V01_%_APP_%-TO_TEXT", "GuiTextField", { text: "to", label: "Value", changeable: false }),
            c("txtSO_V01-HIGH", "GuiTextField", { label: "to" }),
            c("txtSO_U01-LOW", "GuiTextField", { label: "to", tip: "Unit" }),
            c("txtSO_U02-LOW", "GuiTextField", { label: "to" }),
            // A parameter's description right of it keeps the parameter's name (KSB1's layout).
            c("txt%_P_VARI_%_APP_%-TEXT", "GuiTextField", { text: "Layout", changeable: false }),
            c("ctxtP_VARI", "GuiCTextField", { label: "Layout" }),
            c("txtVARNAME", "GuiTextField", { label: "Layout", changeable: false }),
            // "Tax Amount [____] [AA]": the tax code takes input; the label is the tax amount's.
            c("lblZHDR-WMWST", "GuiLabel", { text: "Tax Amount", changeable: false }),
            c("txtZHDR-WMWST", "GuiTextField", { label: "Tax Amount" }),
            c("cmbZHDR-MWSKZ", "GuiComboBox", { label: "Tax Amount", tip: "Tax Code", key: "AA", text: "AA" }),
            // With no tooltip to name it, it keeps the label it has.
            c("ctxtZHDR-WAERS", "GuiCTextField", { label: "Tax Amount" }),
            // "Material [M-08] [Flatscreen]": the read-only description keeps the material's label.
            c("lblZHDR-MATNR", "GuiLabel", { text: "Material", changeable: false }),
            c("ctxtZHDR-MATNR", "GuiCTextField", { label: "Material", text: "M-08", changeable: false }),
            c("txtZHDR-MAKTX", "GuiTextField", { label: "Material", tip: "Material Description", text: "Flatscreen", changeable: false }),
            // "Net value [9.018,00] [USD]" read-only: the currency is no description of the amount, its tooltip names it (VA03).
            c("lblZHDR-NETWR", "GuiLabel", { text: "Net value", changeable: false }),
            c("txtZHDR-NETWR", "GuiTextField", { label: "Net value", text: "9.018,00", changeable: false }),
            c("ctxtZHDR-WAERK", "GuiCTextField", { label: "Net value", tip: "SD Document Currency", text: "USD", changeable: false }),
          ],
        },
      ],
    };
    const lines = fullView(s).split("\n");
    expect(lines).toContain('wnd[0]/usr/txtSO_V01-HIGH  field  to = ""  (edit)');
    expect(lines).toContain('wnd[0]/usr/txtSO_U01-LOW  field  Unit = ""  (edit)');
    expect(lines).toContain('wnd[0]/usr/txtSO_U02-LOW  field   = ""  (edit)');
    expect(lines).toContain('wnd[0]/usr/txtVARNAME  field  Layout = ""  (read-only)');
    expect(lines).toContain('wnd[0]/usr/txtZHDR-WMWST  field  Tax Amount = ""  (edit)');
    expect(lines.find((l) => l.startsWith("wnd[0]/usr/cmbZHDR-MWSKZ"))).toStartWith('wnd[0]/usr/cmbZHDR-MWSKZ  dropdown  Tax Code = "AA"');
    expect(lines).toContain('wnd[0]/usr/ctxtZHDR-WAERS  field  Tax Amount = ""  (edit)  (f4)');
    expect(lines).toContain('wnd[0]/usr/txtZHDR-MAKTX  field  Material = "Flatscreen"  (read-only)');
    expect(lines).toContain('wnd[0]/usr/ctxtZHDR-WAERK  field  SD Document Currency = "USD"  (read-only)  (f4)');
    // The screen read is left as it was.
    expect(s.windows[0]?.controls.find((x) => x.id.endsWith("SO_U01-LOW"))?.label).toBe("to");
  });

  test("a LeftLabel owned by a field in another subscreen does not name a field of this one (fidelity audit 2026-12-11)", () => {
    // Synthetic, shaped like MIGO's first line: the order's plant sits in a subscreen; SAP GUI gives its label
    // "Plant" to the movement type, its text and the special stock in the subscreen's parent, none with a tooltip.
    const top = "wnd[0]/usr/subFIRST:ZPROG:0010";
    const sub = `${top}/subREF:ZPROG:2000`;
    const c = (id: string, type: string, extra: Partial<Control> = {}): Control => ({ id, type, name: id.replace(/^.*\/[a-z]+/, ""), text: "", tip: "", changeable: true, ...extra });
    const s = {
      transaction: "ZT02",
      program: "ZPROG",
      screen: "0001",
      windows: [
        {
          id: "wnd[0]",
          title: "Synthetic",
          controls: [
            c(`${sub}/lblZREF-WERKS`, "GuiLabel", { text: "Plant", changeable: false }),
            c(`${sub}/ctxtZREF-WERKS`, "GuiCTextField", { label: "Plant" }),
            c(`${top}/txtZDEF-BWTXT`, "GuiTextField", { label: "Plant", text: "GR goods receipt", changeable: false }),
            c(`${top}/ctxtZDEF-BWART`, "GuiCTextField", { label: "Plant", text: "101" }),
            // A field of the plant's own subscreen keeps it (the description right of the plant).
            c(`${sub}/txtZREF-NAME1`, "GuiTextField", { label: "Plant", text: "Hamburg", changeable: false }),
          ],
        },
      ],
    } as unknown as Screen;
    const lines = fullView(s).split("\n");
    expect(lines).toContain(`${sub}/ctxtZREF-WERKS  field  Plant = ""  (edit)  (f4)`);
    expect(lines).toContain(`${top}/ctxtZDEF-BWART  field   = "101"  (edit)  (f4)`);
    expect(lines).toContain(`${top}/txtZDEF-BWTXT  field   = "GR goods receipt"  (read-only)`);
    expect(lines).toContain(`${sub}/txtZREF-NAME1  field  Plant = "Hamburg"  (read-only)`);
    // The agent's view too: its label lines go, after the labels are owned (the view the agent reads by default).
    const agent = fullView(forAgent(s)).split("\n");
    expect(agent).toContain(`${sub}/ctxtZREF-WERKS  field  Plant = ""  (edit)  (f4)`);
    // Unnamed, the movement type takes the read-only text before it, as any unnamed field does (MIGO draws it there).
    expect(agent).toContain(`${top}/ctxtZDEF-BWART  field  GR goods receipt = "101"  (edit)  (f4)`);
    expect(compact(fullView(forAgent(s)))).not.toMatch(/BWART +field +Plant|BWTXT +field +Plant/);
  });

  test("a field's label drawn in the parent screen still names it when another subscreen has a field of that label", () => {
    // Synthetic: a header and an item subscreen, each with a plant; the item's "Plant" is a text of the parent screen.
    const c = (id: string, type: string, extra: Partial<Control> = {}): Control => ({ id, type, name: id.replace(/^.*\/[a-z]+/, ""), text: "", tip: "", changeable: true, ...extra });
    const hdr = "wnd[0]/usr/subHDR:ZP:0100";
    const itm = "wnd[0]/usr/subITM:ZP:0200";
    const s = {
      transaction: "ZT03",
      program: "ZP",
      screen: "0001",
      windows: [
        {
          id: "wnd[0]",
          title: "Synthetic",
          controls: [
            c(`${hdr}/lblZH-WERKS`, "GuiLabel", { text: "Plant", changeable: false }),
            c(`${hdr}/ctxtZH-WERKS`, "GuiCTextField", { label: "Plant" }),
            c("wnd[0]/usr/lbl%#AUTOTEXT001", "GuiLabel", { text: "Plant", changeable: false }),
            c(`${itm}/ctxtZI-WERKS`, "GuiCTextField", { label: "Plant" }),
          ],
        },
      ],
    } as unknown as Screen;
    for (const view of [fullView(s), fullView(forAgent(s))]) {
      const lines = view.split("\n");
      expect(lines).toContain(`${hdr}/ctxtZH-WERKS  field  Plant = ""  (edit)  (f4)`);
      expect(lines).toContain(`${itm}/ctxtZI-WERKS  field  Plant = ""  (edit)  (f4)`);
    }
  });

  test("a control toolbar's greyed-out button says so", () => {
    const bar = { id: "wnd[0]/usr/cntlBAR/shellcont/shell", type: "GuiShell", name: "shell", sub: "Toolbar", buttons: [{ id: "SHOW", text: "Show", tip: "" }, { id: "COMPARE", text: "Compare", tip: "", disabled: true }] };
    expect(controlLines(bar)).toEqual(["wnd[0]/usr/cntlBAR/shellcont/shell  toolbar  Show {SHOW}, Compare {COMPARE} (greyed out)"]);
  });

  test("a button named by its tooltip keeps the text it shows for the compact view", () => {
    const s = {
      transaction: "ZT01",
      program: "ZPROG",
      screen: "0100",
      windows: [
        {
          id: "wnd[0]",
          title: "Synthetic",
          controls: [
            { id: "wnd[0]/tbar[1]/btn[5]", type: "GuiButton", name: "btn[5]", text: "Hold", tip: "Hold Entry   (F5)", changeable: true },
            { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "", tip: "Back   (F3)", changeable: true },
          ],
        },
      ],
    };
    expect(shownTexts(s)).toEqual({ "wnd[0]/tbar[1]/btn[5]": "Hold" });
    expect(compact(fullView(s), { shown: shownTexts(s) })).toContain("btn[5]  button  Hold: Hold Entry (F5)");
  });
});

describe("sapgui header: the main window's place under a popup", () => {
  const main = { transaction: "ZT01", program: "ZMAIN", screen: "0100", windows: [{ id: "wnd[0]", title: "Synthetic Main", controls: [] }] };
  const popup = { ...main, program: "ZPOPUP", screen: "0300", activeWindow: "wnd[1]", windows: [...main.windows, { id: "wnd[1]", title: "Synthetic Question", controls: [] }] };

  test("a read with no popup open remembers the main window; under a popup of the same screen its program is the header's", () => {
    const last = mainOf(main);
    expect(last).toEqual({ transaction: "ZT01", program: "ZMAIN", screen: "0100", title: "Synthetic Main", usr: "" });
    expect(mainOf(popup)).toBeUndefined();
    expect(mainScreen(popup, last)).toEqual({ program: "ZMAIN", screen: "0100" });
    expect(compact(fullView(popup), { identity: sapguiIdentity(popup, { id: "", surface: "sapgui", where: "" }, mainScreen(popup, last)) }).split("\n")[0]).toBe("TRANSACTION ZT01  PROGRAM ZMAIN  SCREEN 100");
  });

  test("another transaction or another main window: unknown, the header keeps the popup's", () => {
    const last = mainOf(main);
    expect(mainScreen({ ...popup, transaction: "ZT02" }, last)).toBeUndefined();
    expect(mainScreen({ ...popup, windows: [{ id: "wnd[0]", title: "Other Screen", controls: [] }, popup.windows[1] as never] }, last)).toBeUndefined();
    expect(mainScreen(popup, undefined)).toBeUndefined();
    expect(mainScreen(main, last)).toBeUndefined();
  });

  test("another dynpro under the same title and transaction, reached with no read before the popup: unknown", () => {
    const field = (id: string) => ({ id, type: "GuiCTextField", name: id.slice(id.lastIndexOf("/") + 4), text: "", tip: "", changeable: true });
    const first = { ...main, windows: [{ id: "wnd[0]", title: "Synthetic Main", controls: [field("wnd[0]/usr/ctxtZHDR-TYPE")] }] };
    const last = mainOf(first);
    // The same screen area behind the popup: its program.
    const over = { ...popup, windows: [first.windows[0] as never, popup.windows[1] as never] };
    expect(mainScreen(over, last)).toEqual({ program: "ZMAIN", screen: "0100" });
    // Enter moved the main window to its next screen (same title) and opened a popup at once: the header keeps the popup's.
    const moved = { ...popup, windows: [{ id: "wnd[0]", title: "Synthetic Main", controls: [field("wnd[0]/usr/ctxtZITEM-MATNR")] }, popup.windows[1] as never] };
    expect(mainScreen(moved, last)).toBeUndefined();
  });

  test("the user comes from the screen read, else from the session", () => {
    const info = { id: "", surface: "sapgui" as const, where: "", user: "SESSUSER" };
    expect(sapguiIdentity({ ...main, user: "READUSER" }, info).user).toBe("READUSER");
    expect(sapguiIdentity(main, info).user).toBe("SESSUSER");
  });
});

// The agent's view (forAgent): what SAP GUI adds around the transaction is left out, and a text is said once, on
// the field it names. Live screens cut to what the rules are about.
const c = (id: string, type: string, more: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), ...more });

/** FB50's header as SAP GUI 8.00 gives it (live, ECC, 2026-11-25), cut to what the view rules are about. */
const fb50: Screen = {
  transaction: "FB50",
  program: "SAPMF05A",
  screen: "1001",
  windows: [
    {
      id: "wnd[0]",
      title: "Enter G/L Account Document: Company Code 1000",
      controls: [
        c("wnd[0]", "GuiMainWindow", { text: "Enter G/L Account Document: Company Code 1000" }),
        c("wnd[0]/tbar[0]/okcd", "GuiOkCodeField"),
        c("wnd[0]/tbar[0]/btn[0]", "GuiButton", { text: "Enter", tip: "Enter", changeable: true }),
        c("wnd[0]/tbar[0]/btn[11]", "GuiButton", { text: "Post", tip: "Ctrl+S", changeable: true }),
        c("wnd[0]/tbar[0]/btn[419]", "GuiButton", { text: "New GUI Window", changeable: true }),
        c("wnd[0]/tbar[0]/btn[418]", "GuiButton", { text: "Generates shortcut", changeable: true }),
        c("wnd[0]/tbar[0]/btn[446]", "GuiButton", { text: "SAP GUI settings and actions (Ctrl+Alt+F12)", changeable: true }),
        c("wnd[0]/tbar[1]/btnvhmore", "GuiButton", { text: "More", tip: "More (Alt+F12)", changeable: true }),
        c("wnd[0]/tbar[1]/btn[9]", "GuiButton", { text: "Simulate", tip: "Simulate Document Posting   (F9)", changeable: true }),
        c("wnd[0]/usr/lblACGL_HEAD-BLDAT", "GuiLabel", { text: "Document Date" }),
        c("wnd[0]/usr/ctxtACGL_HEAD-BLDAT", "GuiCTextField", { text: "", label: "Document Date", changeable: true }),
        c("wnd[0]/usr/lblACGL_HEAD-BUKRS", "GuiLabel", { text: "Company Code" }),
        c("wnd[0]/usr/txtACGL_HEAD-BUKRS", "GuiLabel", { text: "1000" }),
        c("wnd[0]/usr/lblACGL_HEAD-SUMSOLL", "GuiLabel", { text: "Total Dr." }),
        c("wnd[0]/usr/txtACGL_HEAD-SUMSOLL", "GuiTextField", { text: "0,00", changeable: false }),
        c("wnd[0]/usr/lblHEADING", "GuiLabel", { text: "Amount Information" }),
        c("wnd[0]/sbar", "GuiStatusbar", { text: "Enter valid date", messageType: "E" }),
        c("wnd[0]/sbar/pane[0]", "GuiStatusPane", { text: "Enter valid date" }),
      ],
    },
    {
      id: "wnd[1]",
      title: "Enter Company Code",
      controls: [
        c("wnd[1]", "GuiModalWindow", { text: "Enter Company Code" }),
        c("wnd[1]/tbar[0]/btn[0]", "GuiButton", { text: "Continue", tip: "Enter", changeable: true }),
      ],
    },
  ],
};

describe("sapgui: the agent's view leaves out what SAP GUI adds around the transaction", () => {
  const view = fullView(forAgent(fb50));

  test("no window line, no status pane, no SAP GUI buttons, no Enter in the main toolbar", () => {
    expect(view).not.toContain("mainwindow");
    expect(view).not.toContain("modalwindow");
    expect(view).not.toContain("statuspane");
    for (const gone of ["btn[419]", "btn[418]", "btn[446]", "btnvhmore", "wnd[0]/tbar[0]/btn[0]"]) expect(view).not.toContain(gone);
    // The status bar, the transaction's buttons and a popup's Continue stay.
    expect(view).toContain("wnd[0]/sbar  status  E: Enter valid date");
    expect(view).toContain("wnd[0]/tbar[0]/btn[11]  button  Post");
    expect(view).toContain("wnd[0]/tbar[1]/btn[9]  button  Simulate");
    expect(view).toContain("wnd[1]/tbar[0]/btn[0]  button  Continue");
  });

  test("a label that names the field beside it is said once, on the field", () => {
    expect(view).not.toContain("lblACGL_HEAD-BLDAT");
    expect(view).toContain('ctxtACGL_HEAD-BLDAT  field  Document Date = ""  (edit)');
    // A field without a left label of its own takes the label's text.
    expect(view).not.toContain("lblACGL_HEAD-SUMSOLL");
    expect(view).toContain('txtACGL_HEAD-SUMSOLL  field  Total Dr. = "0,00"  (read-only)');
    // A value shown as text keeps its name.
    expect(view).not.toContain("lblACGL_HEAD-BUKRS");
    expect(view).toContain("txtACGL_HEAD-BUKRS  label  Company Code: 1000");
    // A label of its own (a heading) stays.
    expect(view).toContain("lblHEADING  label  Amount Information");
  });

  test("the full view keeps every control, and the screen read is not changed", () => {
    const full = fullView(fb50);
    for (const kept of ["mainwindow", "statuspane", "btn[419]", "btnvhmore", "lblACGL_HEAD-BLDAT", "lblACGL_HEAD-SUMSOLL"]) expect(full).toContain(kept);
    expect(fb50.windows[0]?.controls.find((x) => x.id.endsWith("txtACGL_HEAD-SUMSOLL"))?.label).toBeUndefined();
  });

  test("the compact view is shorter by those lines", () => {
    // The main window alone: behind a popup, the compact view keeps little of it anyway.
    const main: Screen = { ...fb50, windows: fb50.windows.slice(0, 1) };
    // Without the folds of the chrome (SAP GUI's own buttons are in the standard toolbar's line there).
    expect(compact(fullView(forAgent(main)), { chrome: false }).split("\n").length).toBeLessThanOrEqual(compact(fullView(main), { chrome: false }).split("\n").length - 8);
  });
});

describe("sapgui: a selection screen's texts are said once, on their fields (MMBE, live 2026-11-25)", () => {
  const mmbe: Screen = {
    transaction: "MMBE",
    program: "RMMMBESTN",
    screen: "1000",
    windows: [
      {
        id: "wnd[0]",
        title: "Stock Overview",
        controls: [
          c("wnd[0]/usr/txt%_MS_MATNR_%_APP_%-TEXT", "GuiTextField", { name: "%_MS_MATNR_%_APP_%-TEXT", text: "Material", changeable: false }),
          c("wnd[0]/usr/txt%_MS_MATNR_%_APP_%-OPTI_PUSH", "GuiTextField", { name: "%_MS_MATNR_%_APP_%-OPTI_PUSH", text: "", label: "Material", changeable: false }),
          c("wnd[0]/usr/ctxtMS_MATNR-LOW", "GuiCTextField", { name: "MS_MATNR-LOW", text: "", label: "Material", changeable: true }),
          c("wnd[0]/usr/txt%_MS_WERKS_%_APP_%-TEXT", "GuiTextField", { name: "%_MS_WERKS_%_APP_%-TEXT", text: "Plant", changeable: false }),
          c("wnd[0]/usr/ctxtMS_WERKS-LOW", "GuiCTextField", { name: "MS_WERKS-LOW", text: "", label: "Plant", changeable: true }),
          c("wnd[0]/usr/txt%_MS_WERKS_%_APP_%-TO_TEXT", "GuiTextField", { name: "%_MS_WERKS_%_APP_%-TO_TEXT", text: "to", label: "Plant", changeable: false }),
          c("wnd[0]/usr/ctxtMS_WERKS-HIGH", "GuiCTextField", { name: "MS_WERKS-HIGH", text: "", label: "to", changeable: true }),
          c("wnd[0]/usr/txt%_MS_DISPO_%_APP_%-OPTI_PUSH", "GuiTextField", { name: "%_MS_DISPO_%_APP_%-OPTI_PUSH", text: "Select: Equal to", changeable: false }),
        ],
      },
    ],
  };
  const view = fullView(forAgent(mmbe));
  test("the criterion's name, its 'to' and an empty operator go; the fields keep them as labels", () => {
    expect(view).not.toContain("-TEXT");
    expect(view).not.toContain("MS_MATNR_%_APP_%-OPTI_PUSH");
    expect(view).toContain('ctxtMS_MATNR-LOW  field  Material = ""  (edit)');
    expect(view).toContain('ctxtMS_WERKS-HIGH  field  to = ""  (edit)');
    // An operator that is set stays: it changes what the criterion selects.
    expect(view).toContain("MS_DISPO_%_APP_%-OPTI_PUSH");
  });
});
