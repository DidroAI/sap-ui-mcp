/**
 * What the SAP GUI view prints that the host collects (fidelity audit,
 * 2026-12-04): greyed-out state, the open tab, required fields, labels. The
 * screens are synthetic: invented ids, texts and values.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compact } from "../../../src/view/compact.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { assess } from "../../../src/surfaces/sapgui/assess.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { forAgent, fullView, GREYED_BUTTON, HTML_UNREAD } from "../../../src/surfaces/sapgui/format.js";
import { resolve } from "../../../src/surfaces/sapgui/resolve.js";

const c = (id: string, type: string, more: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), ...more });

const one = (controls: Control[], transaction = "ZT01"): Screen => ({
  transaction,
  program: "ZPROG",
  screen: "100",
  windows: [{ id: "wnd[0]", title: "Synthetic", controls: [c("wnd[0]", "GuiMainWindow"), ...controls] }],
});

const line = (view: string, id: string) => view.split("\n").find((l) => l.startsWith(`${id}  `)) ?? "";

/** The verdict of every action on the screen, before and after its views are made: the views change none. */
function verdicts(s: Screen, actions: Action[]) {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  return actions.map((a) => {
    const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
    return [a.do, a.id ?? a.key ?? a.value, r.risk, decide(off, a, r).run];
  });
}

describe("greyed out", () => {
  const screen = (): Screen =>
    one([
      c("wnd[0]/tbar[0]/btn[11]", "GuiButton", { text: "", tip: "Save   (Ctrl+S)", changeable: false }),
      c("wnd[0]/tbar[1]/btn[5]", "GuiButton", { text: "Items", tip: "Items", changeable: true }),
      c("wnd[0]/tbar[1]/btn[14]", "GuiButton", { text: "Delete", tip: "Delete", changeable: false }),
      c("wnd[0]/usr/chkZHDR-ON", "GuiCheckBox", { text: "Active", selected: true, changeable: true }),
      c("wnd[0]/usr/chkZHDR-OFF", "GuiCheckBox", { text: "Archived", selected: false, changeable: false }),
      c("wnd[0]/usr/radZHDR-A", "GuiRadioButton", { text: "Gross", selected: true, changeable: true }),
      c("wnd[0]/usr/radZHDR-B", "GuiRadioButton", { text: "Net", selected: false, changeable: false }),
      c("wnd[0]/usr/cmbZHDR-OPEN", "GuiComboBox", { text: "Red", key: "R", label: "Colour", changeable: true, entries: [["R", "Red"], ["G", "Green"]] }),
      c("wnd[0]/usr/cmbZHDR-SHUT", "GuiComboBox", { text: "Small", key: "S", label: "Size", changeable: false, entries: [["S", "Small"]] }),
    ]);

  test("a disabled button, box or dropdown says so; an enabled one does not", () => {
    const full = fullView(screen());
    expect(line(full, "wnd[0]/tbar[0]/btn[11]")).toBe(`wnd[0]/tbar[0]/btn[11]  button  Save   (Ctrl+S)  ${GREYED_BUTTON}`);
    expect(line(full, "wnd[0]/tbar[1]/btn[14]")).toEndWith(GREYED_BUTTON);
    expect(line(full, "wnd[0]/tbar[1]/btn[5]")).toBe("wnd[0]/tbar[1]/btn[5]  button  Items");
    expect(line(full, "wnd[0]/usr/chkZHDR-ON")).toBe("wnd[0]/usr/chkZHDR-ON  checkbox  [x] Active");
    expect(line(full, "wnd[0]/usr/chkZHDR-OFF")).toBe("wnd[0]/usr/chkZHDR-OFF  checkbox  [ ] Archived  (read-only)");
    expect(line(full, "wnd[0]/usr/radZHDR-A")).toBe("wnd[0]/usr/radZHDR-A  radio  [x] Gross");
    expect(line(full, "wnd[0]/usr/radZHDR-B")).toBe("wnd[0]/usr/radZHDR-B  radio  [ ] Net  (read-only)");
    expect(line(full, "wnd[0]/usr/cmbZHDR-OPEN")).toBe('wnd[0]/usr/cmbZHDR-OPEN  dropdown  Colour = "R" Red  (edit)  2 options: R:Red, G:Green');
    expect(line(full, "wnd[0]/usr/cmbZHDR-SHUT")).toBe('wnd[0]/usr/cmbZHDR-SHUT  dropdown  Size = "S" Small  (read-only)  1 options: S:Small');
    const view = compact(fullView(forAgent(screen())));
    // The compact view: the window's greyed-out buttons on one line, each by its id (the full view above keeps a line each).
    expect(view).toContain("greyed out (SAP does not offer these now): Delete {btn[14]}");
    expect(view).toContain('cmbZHDR-SHUT  dropdown  Size = "S" Small  (read-only)  1 options: S:Small');
  });

  test("the marks change no verdict: a greyed-out Save is still refused with writes off", () => {
    const actions: Action[] = [
      { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
      { do: "press", id: "wnd[0]/tbar[1]/btn[14]" },
      { do: "press", id: "wnd[0]/tbar[1]/btn[5]" },
      { do: "check", id: "wnd[0]/usr/chkZHDR-OFF" },
      { do: "select", id: "wnd[0]/usr/radZHDR-B" },
      { do: "combo", id: "wnd[0]/usr/cmbZHDR-SHUT", key: "S" },
      { do: "key", key: 11 },
    ];
    const s = screen();
    const before = verdicts(s, actions);
    fullView(s);
    compact(fullView(forAgent(s)));
    expect(verdicts(s, actions)).toEqual(before);
    expect(s).toEqual(screen());
    expect(before[0]).toEqual(["press", "wnd[0]/tbar[0]/btn[11]", "commit", false]);
    expect(before[1]).toEqual(["press", "wnd[0]/tbar[1]/btn[14]", "commit", false]);
  });
});

/** The host's source: it runs on Windows only (test/surfaces/sapgui/e2e.mjs drives it there against the fake SAP GUI). */
const hostLib = readFileSync(join(import.meta.dir, "../../../src/surfaces/sapgui/ps/host-lib.ps1"), "utf8");
const walk = hostLib.slice(hostLib.indexOf("function Walk("), hostLib.indexOf("function Op-Screen("));

describe("tabs", () => {
  const S = "wnd[0]/usr/tabsSTRIP";
  // As SAP GUI walks it: the tabs in order, the open tab's body right under that tab.
  const screen = (selectedTab?: string): Screen =>
    one([
      c(S, "GuiTabStrip", selectedTab ? { selectedTab } : {}),
      c(`${S}/tabpA`, "GuiTab", { text: "Header", tip: "" }),
      c(`${S}/tabpB`, "GuiTab", { text: "Address", tip: "" }),
      c(`${S}/tabpB/ssubBODY`, "GuiScrollContainer"),
      c(`${S}/tabpB/ssubBODY/ctxtZADR-CITY`, "GuiCTextField", { text: "Springfield", label: "City", changeable: true }),
      c(`${S}/tabpC`, "GuiTab", { text: "", tip: "Overview" }),
      c(`${S}/tabpD`, "GuiTab", { text: "Roles", tip: "" }),
      c("wnd[0]/usr/btnAFTER", "GuiButton", { text: "Check", tip: "", changeable: true }),
    ]);

  test("the tabs of a strip are together, the open one marked, its body after them", () => {
    const full = fullView(screen());
    expect(full).toContain(
      [
        `${S}/tabpA  tab  Header`,
        `${S}/tabpB  tab  Address (selected)`,
        `${S}/tabpC  tab  Overview`,
        `${S}/tabpD  tab  Roles`,
        `${S}/tabpB/ssubBODY/ctxtZADR-CITY  field  City = "Springfield"  (edit)  (f4)`,
        "wnd[0]/usr/btnAFTER  button  Check",
      ].join("\n"),
    );
    // The compact view: the strip on one line, the open tab marked, its body after it.
    expect(compact(fullView(forAgent(screen())))).toContain("tabsSTRIP  tabs  Header {tabpA}, Address {tabpB} (selected), Overview {tabpC}, Roles {tabpD}\nctxtZADR-CITY");
  });

  test("the open tab the host names wins; a name that is no tab of the strip is not used", () => {
    expect(fullView(screen(`${S}/tabpD`))).toContain(`${S}/tabpB  tab  Address\n${S}/tabpC  tab  Overview\n${S}/tabpD  tab  Roles (selected)`);
    expect(fullView(screen("wnd[0]/usr/tabsOTHER/tabpX"))).toContain(`${S}/tabpB  tab  Address (selected)`);
  });

  test("a tab with no text is named by its tooltip", () => {
    expect(fullView(screen())).toContain(`${S}/tabpC  tab  Overview`);
  });

  test("the screen read is not changed, and selecting a tab is rated as before", () => {
    const s = screen();
    const actions: Action[] = [{ do: "select", id: `${S}/tabpD` }, { do: "select", id: `${S}/tabpB` }, { do: "key", key: 11 }];
    const before = verdicts(s, actions);
    compact(fullView(forAgent(s)));
    expect(s).toEqual(screen());
    expect(verdicts(s, actions)).toEqual(before);
    expect(before[2]?.slice(2)).toEqual(["commit", false]);
  });

  test("the host reads a strip's open tab (GuiTabStrip.SelectedTab) and still walks its tabs", () => {
    const strip = walk.slice(walk.indexOf("elseif ($t -eq 'GuiTabStrip')"), walk.indexOf("elseif ($SKIP.ContainsKey($t))"));
    expect(strip).toContain("$st = T $o 'SelectedTab'");
    expect(strip).toContain("$n.selectedTab = Rel $sid");
    expect(strip).not.toContain("return");
  });
});

describe("required", () => {
  const screen = (): Screen =>
    one([
      c("wnd[0]/usr/ctxtZHDR-TYPE", "GuiCTextField", { text: "", label: "Type", changeable: true, required: true }),
      c("wnd[0]/usr/txtZHDR-NOTE", "GuiTextField", { text: "", label: "Note", changeable: true }),
      c("wnd[0]/usr/cmbZHDR-AREA", "GuiComboBox", { text: "", key: "", label: "Area", changeable: true, required: true, entries: [["N", "North"]] }),
    ]);

  test("a field or dropdown the user must fill says so, as the Web GUI view does", () => {
    const full = fullView(screen());
    expect(line(full, "wnd[0]/usr/ctxtZHDR-TYPE")).toBe('wnd[0]/usr/ctxtZHDR-TYPE  field  Type = ""  (edit)  required  (f4)');
    expect(line(full, "wnd[0]/usr/txtZHDR-NOTE")).toBe('wnd[0]/usr/txtZHDR-NOTE  field  Note = ""  (edit)');
    expect(line(full, "wnd[0]/usr/cmbZHDR-AREA")).toBe('wnd[0]/usr/cmbZHDR-AREA  dropdown  Area = ""   (edit)  required  1 options: N:North');
    const view = compact(fullView(forAgent(screen())));
    expect(view).toContain('ctxtZHDR-TYPE  field  Type = ""  (edit)  required');
    expect(view).toContain('cmbZHDR-AREA  dropdown  Area = ""   (edit)  required  1 options: N:North');
  });

  test("setting a required field is rated as before", () => {
    const s = screen();
    const actions: Action[] = [{ do: "set", id: "wnd[0]/usr/ctxtZHDR-TYPE", value: "A" }, { do: "key", key: 11 }];
    const before = verdicts(s, actions);
    compact(fullView(forAgent(s)));
    expect(verdicts(s, actions)).toEqual(before);
    expect(before.map((v) => v[2])).toEqual(["navigate", "commit"]);
  });

  test("the host reads Required for fields and dropdowns outside a table control", () => {
    const field = walk.slice(walk.indexOf("elseif ($t -eq 'GuiTextField'"), walk.indexOf("elseif ($t -eq 'GuiCheckBox'"));
    // Inside the block a table control's cells skip: no COM call more per cell.
    const own = field.slice(field.indexOf("if (-not $n.id.EndsWith(']')"));
    expect(own).toContain("if ([bool](T $o 'Required')) { $n.required = $true }");
    const combo = walk.slice(walk.indexOf("elseif ($t -eq 'GuiComboBox')"), walk.indexOf("elseif ($t -eq 'GuiButton')"));
    expect(combo).toContain("if (-not $n.id.EndsWith(']') -and [bool](T $o 'Required')) { $n.required = $true }");
  });
});

describe("small things the view said wrong", () => {
  test("a tooltip that repeats the button's text is its name, with its key, said once", () => {
    const view = fullView(
      one([
        c("wnd[0]/tbar[0]/btn[3]", "GuiButton", { text: "Back", tip: "Back   (F3)", changeable: true }),
        c("wnd[0]/tbar[1]/btn[7]", "GuiButton", { text: "Orders", tip: "List of orders   (F7)", changeable: true }),
        c("wnd[0]/tbar[1]/btn[8]", "GuiButton", { text: "", tip: "Next page   (Page down)", changeable: true }),
        c("wnd[0]/tbar[1]/btn[9]", "GuiButton", { text: "Check", tip: "", changeable: true }),
      ]),
    );
    expect(line(view, "wnd[0]/tbar[0]/btn[3]")).toBe("wnd[0]/tbar[0]/btn[3]  button  Back   (F3)");
    expect(line(view, "wnd[0]/tbar[1]/btn[7]")).toBe("wnd[0]/tbar[1]/btn[7]  button  Orders  (List of orders   (F7))");
    expect(line(view, "wnd[0]/tbar[1]/btn[8]")).toBe("wnd[0]/tbar[1]/btn[8]  button  Next page   (Page down)");
    expect(line(view, "wnd[0]/tbar[1]/btn[9]")).toBe("wnd[0]/tbar[1]/btn[9]  button  Check");
  });
});

describe("icons", () => {
  const T = "wnd[0]/usr/tblZPROGTC_SESSIONS";
  const screen = (): Screen =>
    one([
      c(T, "GuiTableControl", { rowCount: 2, visibleRowCount: 2, columns: ["Session", "Status"] }),
      c(`${T}/txtZS-NAME[0,0]`, "GuiTextField", { text: "NIGHTLY", changeable: false }),
      c(`${T}/lblZS-STATUS[1,0]`, "GuiLabel", { text: "", tip: "New", changeable: false }),
      c(`${T}/txtZS-NAME[0,1]`, "GuiTextField", { text: "WEEKLY", changeable: false }),
      c(`${T}/lblZS-STATUS[1,1]`, "GuiLabel", { text: "", tip: "Errors", changeable: false }),
      c("wnd[0]/usr/lblDECOR", "GuiLabel", { text: "", tip: "" }),
    ]);

  test("a label with no text but a tooltip is an icon named by its tooltip; one with neither gives no line", () => {
    const full = fullView(screen());
    expect(line(full, `${T}/lblZS-STATUS[1,1]`)).toBe(`${T}/lblZS-STATUS[1,1]  label  icon "Errors"`);
    expect(full).not.toContain("lblDECOR");
    const view = compact(fullView(forAgent(screen())));
    expect(view).toContain('row 0: Session=NIGHTLY; Status=icon "New"');
    expect(view).toContain('row 1: Session=WEEKLY; Status=icon "Errors"');
  });
});

describe("fields with no label", () => {
  const screen = (): Screen =>
    one([
      c("wnd[0]/usr/lblFROM", "GuiLabel", { text: "From" }),
      c("wnd[0]/usr/lblFROMDATE", "GuiLabel", { text: "", tip: "Date" }),
      c("wnd[0]/usr/ctxtZJOB-FROM_DATE", "GuiCTextField", { text: "01.01.2026", changeable: true, tip: "", label: "" }),
      c("wnd[0]/usr/lblZJOB-OWNER", "GuiLabel", { text: "Owner" }),
      c("wnd[0]/usr/ctxtZJOB-OTHER", "GuiCTextField", { text: "", changeable: true, tip: "", label: "" }),
      c("wnd[0]/usr/ctxtZJOB-OWNER", "GuiCTextField", { text: "", changeable: true, tip: "", label: "" }),
      c("wnd[0]/usr/btnPICK", "GuiButton", { text: "Pick", tip: "", changeable: true }),
      c("wnd[0]/usr/txtZJOB-AFTER_BUTTON", "GuiTextField", { text: "", changeable: true, tip: "", label: "" }),
      c("wnd[0]/usr/tblZT", "GuiTableControl", { rowCount: 1, visibleRowCount: 1, columns: ["Item", "Qty"] }),
      c("wnd[0]/usr/tblZT/txtZT-ITEM[0,0]", "GuiTextField", { text: "10", changeable: false }),
      c("wnd[0]/usr/tblZT/txtZT-QTY[1,0]", "GuiTextField", { text: "", changeable: true }),
    ]);
  // A popup that asks for one value: its name is a read-only text in the cell before the input.
  const P = "wnd[0]/usr/sub:ZPOP:0300";
  const popup = (): Screen =>
    one([
      c(`${P}/txtZVAL-KEYTEXT[0,0]`, "GuiTextField", { text: "Controlling Area", changeable: false }),
      c(`${P}/ctxtZVAL-VALUE[0,21]`, "GuiCTextField", { text: "", changeable: true }),
    ]);

  test("a field the user types into takes the text right before it, and that text's line goes", () => {
    const view = compact(fullView(forAgent(screen())));
    expect(view).toContain('ctxtZJOB-FROM_DATE  field  From = "01.01.2026"  (edit)');
    expect(view).not.toContain("lblFROM  label");
    // The icon between stays.
    expect(view).toContain('lblFROMDATE  label  icon "Date"');
    const asked = compact(fullView(forAgent(popup())));
    expect(asked).toContain('ctxtZVAL-VALUE[0,21]  field  Controlling Area = ""  (edit)');
    expect(asked).not.toContain('= "Controlling Area"');
  });

  test("a read-only value before an unlabeled input is no label: both keep their own lines", () => {
    const S = "wnd[0]/usr/sub1";
    const valued = (id: string, text: string): Screen =>
      one([c(`${S}/${id}`, "GuiTextField", { text, changeable: false }), c(`${S}/txtZDOC-AMOUNT`, "GuiTextField", { text: "", changeable: true })]);
    for (const [id, text] of [["txtZDOC-BELNR", "4711000123"], ["txtZDOC-WAERS", "EUR"]] as const) {
      const view = compact(fullView(forAgent(valued(id, text))));
      expect(view).toContain(id);
      expect(view).not.toContain(`${text} = ""`);
    }
  });

  test("no label that belongs to another field, none across a button, none in a table control", () => {
    const view = compact(fullView(forAgent(screen())));
    // "Owner" is lblZJOB-OWNER: ctxtZJOB-OWNER's by its name, not ctxtZJOB-OTHER's.
    expect(view).toContain('ctxtZJOB-OTHER  field   = ""  (edit)');
    expect(view).toContain('ctxtZJOB-OWNER  field  Owner = ""  (edit)');
    expect(view).toContain('txtZJOB-AFTER_BUTTON  field   = ""  (edit)');
    expect(view).toContain("row 0: Item=10");
    expect(view).toContain("Qty=txtZT-QTY");
  });

  test("the full view and the screen read keep what SAP GUI gave; setting the field is rated as before", () => {
    const s = screen();
    const actions: Action[] = [{ do: "set", id: "wnd[0]/usr/ctxtZJOB-FROM_DATE", value: "02.01.2026" }, { do: "key", key: 11 }];
    const before = verdicts(s, actions);
    expect(fullView(s)).toContain('wnd[0]/usr/ctxtZJOB-FROM_DATE  field   = "01.01.2026"  (edit)');
    compact(fullView(forAgent(s)));
    expect(s).toEqual(screen());
    expect(verdicts(s, actions)).toEqual(before);
    expect(before.map((v) => v[2])).toEqual(["navigate", "commit"]);
  });
});

describe("HTML viewer", () => {
  test("its line says that its content is not read, so an empty line is not taken for an empty page", () => {
    const s = one([c("wnd[0]/shellcont/shell", "GuiShell", { sub: "HTMLViewer" }), c("wnd[0]/usr/cntlHTML/shellcont/shell", "GuiShell", { sub: "HTMLViewer" })]);
    expect(line(fullView(s), "wnd[0]/shellcont/shell")).toBe(`wnd[0]/shellcont/shell  html-viewer  ${HTML_UNREAD}`);
    const view = compact(fullView(forAgent(s)));
    expect(view).toContain(`shellcont/shell  html-viewer  ${HTML_UNREAD}`);
    expect(view).toContain(`cntlHTML/shell  html-viewer  ${HTML_UNREAD}`);
  });
});

describe("column trees", () => {
  const tree = (headers: string[], nodes: { text: string; items: string[] | null }[]): Screen =>
    one([c("wnd[0]/usr/cntlFLOW/shellcont/shell", "GuiShell", { sub: "Tree", tree: { shown: nodes.length, headers, nodes: nodes.map((n, i) => ({ key: String(i + 1), depth: 0, ...n })) } })]);

  test("a blank cell keeps its place and equal values stay apart: each value under its own title", () => {
    const view = fullView(
      tree(
        ["Document", "Qty", "Value", "Currency", "On"],
        [
          { text: "Order 7", items: ["Order 7", "3", "12,00", "EUR", "02.01.2026"] },
          { text: "Delivery 8", items: ["Delivery 8", "3", "", "", "03.01.2026"] },
          { text: "Stock", items: ["Stock", "5", "5", "", ""] },
        ],
      ),
    );
    expect(view).toContain("tree  3 nodes shown; columns: Document | Qty | Value | Currency | On");
    expect(view).toContain("  Order 7 | 3 | 12,00 | EUR | 02.01.2026  {node 1}");
    expect(view).toContain("  Delivery 8 | 3 |  |  | 03.01.2026  {node 2}");
    expect(view).toContain("  Stock | 5 | 5  {node 3}");
  });

  test("a column with no title keeps its place; items that do not match the titles are the node's texts", () => {
    expect(fullView(tree(["", "Any text?"], [{ text: "Header note", items: ["Header note", "x"] }]))).toContain("columns:  | Any text?\n  Header note | x  {node 1}");
    const odd = fullView(tree(["Structure"], [{ text: "", items: ["", "", "Implementation Guide"] }]));
    expect(odd).toContain("  Implementation Guide  {node 1}");
  });
});

describe("wide table controls", () => {
  const T = "wnd[0]/usr/tblZPROGTC_WIDE";
  const TITLES = ["Item", "Material", "Qty", "Net value", "Currency", "Route"];
  const FIELDS = ["POSNR", "MATNR", "QTY", "NETWR", "WAERK", "ROUTE"];
  // The table is 300 pixels wide from x=10; each column 100: columns 0 to 2 are on screen, 3 to 5 to the right of it.
  const screen = (places = true): Screen =>
    one([
      c(T, "GuiTableControl", { rowCount: 2, visibleRowCount: 2, columns: TITLES, ...(places ? { left: 10, width: 300 } : {}) }),
      ...[0, 1].flatMap((r) =>
        FIELDS.map((f, i) =>
          c(`${T}/txtZW-${f}[${i},${r}]`, "GuiTextField", { text: `${f.toLowerCase()}${r}`, changeable: false, ...(places && r === 0 ? { left: 10 + 100 * i, width: 100 } : {}) }),
        ),
      ),
    ]);

  test("the full view says which columns are off screen and keeps their cells", () => {
    const full = fullView(screen());
    expect(line(full, T)).toBe(`${T}  table  rows 2 (visible 2); off screen: columns 3-5; columns: ${TITLES.join(" | ")}`);
    expect(full).toContain(`${T}/txtZW-ROUTE[5,1]  field   = "route1"  (read-only)`);
  });

  test("the compact view leaves their cells out and names them, with the call that reads them", () => {
    const view = compact(fullView(forAgent(screen())));
    expect(view).toContain("tblZPROGTC_WIDE  table  rows 2 (visible 2)  (cell id");
    expect(view).not.toContain("off screen: columns 3-5");
    expect(view).toContain(
      '  columns: 0 Item=txtZW-POSNR (read-only), 1 Material=txtZW-MATNR (read-only), 2 Qty=txtZW-QTY (read-only); 3 more columns off screen, not shown here: 3 Net value, 4 Currency, 5 Route; sap_look {"id":"tblZPROGTC_WIDE","cols":"3,4,5"} reads them all (or some, by number or title)',
    );
    expect(view).toContain("  row 0: Item=posnr0; Material=matnr0; Qty=qty0\n  row 1: Item=posnr1; Material=matnr1; Qty=qty1");
    expect(view).not.toContain("netwr0");
  });

  test("the host reads the place of a table control and of its first row's cells only", () => {
    expect(walk).toContain("if ($t -eq 'GuiTableControl' -or ($cell -and $id.EndsWith(',0]'))) {");
    expect(walk).toContain("$sl = T $o 'ScreenLeft'; $sw = T $o 'Width'");
    // Before the text field's early return: a cell is a field.
    expect(walk.indexOf("$sl = T $o 'ScreenLeft'")).toBeLessThan(walk.indexOf("elseif ($t -eq 'GuiTextField'"));
  });

  test("with no places from the host, every column is drawn as before", () => {
    const view = compact(fullView(forAgent(screen(false))));
    expect(view).toContain("Route=route0");
    expect(view).not.toContain("off screen");
  });

  test("the call the view names reads the columns off screen; their cells are still acted on by id", async () => {
    const host: Transport = {
      async request<R>(op: string): Promise<R> {
        if (op === "screen") return screen() as R;
        if (op === "describe") return { found: false } as R;
        return { done: true, from: 0, first: 0, visible: 2, total: 2 } as R;
      },
      close() {},
    };
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
    const read = await d.look({ compact: true, id: "tblZPROGTC_WIDE", rows: { from: 0, to: 1 }, cols: ["3", "4", "5"] });
    expect(read).toContain("row 0: Net value=netwr0; Currency=waerk0; Route=route0");
    expect(read).toContain("row 1: Net value=netwr1; Currency=waerk1; Route=route1");
    const actions: Action[] = [{ do: "set", id: "txtZW-ROUTE[5,0]", value: "R1" }, { do: "key", key: 11 }];
    const before = verdicts(screen(), actions.map((a) => (a.id ? { ...a, id: `${T}/${a.id}` } : a)));
    expect(before.map((v) => v[2])).toEqual(["navigate", "commit"]);
    expect((await d.assess(actions[0]!)).risk).toBe("navigate");
    expect((await d.assess(actions[1]!)).risk).toBe("commit");
  });
});

describe("list trees", () => {
  test("the host reads a list tree's items by number, only for a tree with no columns", () => {
    const tree = hostLib.slice(hostLib.indexOf("elseif ($sub -eq 'Tree')"), hostLib.indexOf("elseif ($sub -eq 'TextEdit')"));
    expect(tree).toContain("$listTree = $null -eq $colNames -and [int](T $o 'GetTreeType') -eq 1");
    expect(tree).toContain("$ic = T $o 'GetListTreeNodeItemCount' @($k)");
    expect(tree).toContain("[void]$items.Add([string](T $o 'GetItemText' @($k, [string]$i)))");
    // Column trees first: a list tree's read is the fallback.
    expect(tree.indexOf("if ($null -ne $colNames) {\n          try {")).toBeLessThan(tree.indexOf("elseif ($listTree)"));
  });

  test("a list tree's items follow its text on the node's line", () => {
    const s = one([
      c("wnd[0]/usr/cntlTREE/shellcont/shell", "GuiShell", {
        sub: "Tree",
        tree: {
          shown: 2,
          headers: [],
          nodes: [
            { key: "          1", depth: 0, text: "User Name", items: ["User Name", "TESTER"] },
            { key: "          2", depth: 0, text: "Client", items: ["Client", "100"] },
          ],
        },
      }),
    ]);
    const view = fullView(s);
    expect(view).toContain("  User Name | TESTER  {node 1}");
    expect(view).toContain("  Client | 100  {node 2}");
  });
});

describe("value help", () => {
  const screen = (): Screen =>
    one([
      c("wnd[0]/usr/ctxtZHDR-PLANT", "GuiCTextField", { text: "", label: "Plant", changeable: true }),
      c("wnd[0]/usr/ctxtZHDR-ORG", "GuiCTextField", { text: "N1", label: "Org", changeable: false }),
      c("wnd[0]/usr/txtZHDR-NOTE", "GuiTextField", { text: "", label: "Note", changeable: true }),
      c("wnd[0]/usr/pwdZHDR-PIN", "GuiPasswordField", { text: "", label: "PIN", changeable: true }),
      c("wnd[0]/usr/tblZPROGTC", "GuiTableControl", { rowCount: 1, visibleRowCount: 1, columns: ["Material"] }),
      c("wnd[0]/usr/tblZPROGTC/ctxtZITM-MATNR[0,0]", "GuiCTextField", { text: "M1", changeable: true }),
    ]);

  test('a field with a value help (GuiCTextField) says "(f4)", read-only too; a table cell does not', () => {
    const full = fullView(screen());
    expect(line(full, "wnd[0]/usr/ctxtZHDR-PLANT")).toBe('wnd[0]/usr/ctxtZHDR-PLANT  field  Plant = ""  (edit)  (f4)');
    expect(line(full, "wnd[0]/usr/ctxtZHDR-ORG")).toBe('wnd[0]/usr/ctxtZHDR-ORG  field  Org = "N1"  (read-only)  (f4)');
    expect(line(full, "wnd[0]/usr/txtZHDR-NOTE")).toBe('wnd[0]/usr/txtZHDR-NOTE  field  Note = ""  (edit)');
    expect(line(full, "wnd[0]/usr/pwdZHDR-PIN")).not.toContain("(f4)");
    expect(line(full, "wnd[0]/usr/tblZPROGTC/ctxtZITM-MATNR[0,0]")).not.toContain("(f4)");
    const view = compact(fullView(forAgent(screen())));
    expect(view).toContain('ctxtZHDR-PLANT  field  Plant = ""  (edit)  (f4)');
    expect(view).toContain('ctxtZHDR-ORG  field  Org = "N1"  (read-only)  (f4)');
  });

  test("the guard rates f4, set and Save as before", () => {
    const actions: Action[] = [
      { do: "f4", id: "wnd[0]/usr/ctxtZHDR-PLANT" },
      { do: "set", id: "wnd[0]/usr/ctxtZHDR-PLANT", value: "1000" },
      { do: "key", key: 11 },
    ];
    expect(verdicts(screen(), actions)).toEqual([
      ["f4", "wnd[0]/usr/ctxtZHDR-PLANT", "read", true],
      ["set", "wnd[0]/usr/ctxtZHDR-PLANT", "navigate", true],
      ["key", 11, "commit", false],
    ]);
  });
});
