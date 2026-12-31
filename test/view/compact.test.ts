import { describe, expect, test } from "bun:test";
import { buttonName, compact, controlBlock, trimBehindPopups } from "../../src/core/compact.js";

// Synthetic screen: no SAP data.
const FULL = [
  "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Synthetic Order: Overview"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[3]  button  Other (Shift+F3)",
  'wnd[0]/usr/ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)',
  "wnd[0]/usr/subA:ZPROG:0110/chkZHDR-DONE  checkbox  [x] Complete",
  'wnd[0]/usr/subA:ZPROG:0110/txtZHDR-NOTE  field  Note = ""  (read-only)',
  'wnd[0]/usr/subB:ZPROG:0120/txtZHDR-NOTE  field  Note 2 = "x"  (read-only)',
  'wnd[0]/usr/tblZPROGTC_ITEMS  table  rows 2 (visible 2) "All items"; columns: Item | Material | Qty | Done',
  'wnd[0]/usr/tblZPROGTC_ITEMS/txtZITM-POSNR[0,0]  field  Item = "10"  (read-only)',
  'wnd[0]/usr/tblZPROGTC_ITEMS/ctxtZITM-MATNR[1,0]  field  Material = "WIDGET-1"  (edit)',
  'wnd[0]/usr/tblZPROGTC_ITEMS/txtZITM-QTY[2,0]  field  Qty = ""  (edit)',
  "wnd[0]/usr/tblZPROGTC_ITEMS/chkZITM-DONE[3,0]  checkbox  [x] ",
  'wnd[0]/usr/tblZPROGTC_ITEMS/txtZITM-POSNR[0,1]  field  Item = ""  (edit)',
  "wnd[0]/usr/tblZPROGTC_ITEMS/chkZITM-DONE[3,1]  checkbox  [ ] ",
  "wnd[0]/usr/cntlGRID/shellcont/shell  grid  2 rows; columns: A=Col A | B=Col B",
  "  row 0: a | b",
  "  row 1: c | d",
  "wnd[0]/sbar  status  S: Ready",
  "wnd[0]/mbar  menubar  Order {menu[0]}, Edit {menu[1]}",
  'WINDOW wnd[1]  "Information"',
  "wnd[1]/usr/txtMESSTXT1  label  Something happened",
  "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
].join("\n");

// The same screen without its popup: behind a popup the compact view keeps less (tested below).
const MAIN = FULL.split("\n").slice(0, -3).join("\n");

describe("compact", () => {
  const out = compact(MAIN).split("\n");

  test("keeps the header, window and row lines as they are", () => {
    // The header in the shape of every surface: the system and client, not Web GUI's server name.
    expect(out[0]).toBe("TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)");
    expect(out).toContain('WINDOW wnd[0]  "Synthetic Order: Overview"');
    expect(out).toContain("  row 1: c | d");
  });

  test("cuts ids to their last segment when it is unique", () => {
    expect(out).toContain("okcd  command-field");
    expect(out).toContain('ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)');
    expect(out).toContain("chkZHDR-DONE  checkbox  [x] Complete");
    expect(out).toContain("sbar  status  S: Ready");
    const popup = compact(FULL).split("\n");
    expect(popup).toContain("txtMESSTXT1  label  Something happened");
  });

  test("keeps enough of the id when the last segment is not unique", () => {
    expect(out).toContain('subA:ZPROG:0110/txtZHDR-NOTE  field  Note = ""  (read-only)');
    expect(out).toContain('subB:ZPROG:0120/txtZHDR-NOTE  field  Note 2 = "x"  (read-only)');
  });

  test("leaves out an empty read-only text field that describes another, not a blank field of its own nor an empty cell", () => {
    // A blank field of its own: the agent reads it as blank.
    expect(out).toContain('subA:ZPROG:0110/txtZHDR-NOTE  field  Note = ""  (read-only)');
    // The name of a key, with the key's label (SAP GUI gives it the key's) or none: it shows nothing.
    const described = compact(
      [
        ...MAIN.split("\n").slice(0, 2),
        'wnd[0]/usr/ctxtZHDR-PLANT  field  Plant = "1000"  (read-only)  (f4)',
        'wnd[0]/usr/txtZPLANT-NAME  field  Plant = ""  (read-only)',
        'wnd[0]/usr/txtZHDR-ICON  field   = ""  (read-only)',
        'wnd[0]/usr/txtZHDR-REF  field  Reference = ""  (read-only)',
      ].join("\n"),
    );
    expect(described).toContain('ctxtZHDR-PLANT  field  Plant = "1000"');
    expect(described).not.toContain("txtZPLANT-NAME");
    expect(described).not.toContain("txtZHDR-ICON");
    expect(described).toContain('txtZHDR-REF  field  Reference = ""  (read-only)');
    // Two blank fields that share a label are fields of their own, not the description of a field with a value.
    const twins = compact([...MAIN.split("\n").slice(0, 2), 'wnd[0]/usr/txtZADR-TEL_EXTENS  field  Extension = ""  (read-only)', 'wnd[0]/usr/txtZADR-FAX_EXTENS  field  Extension = ""  (read-only)'].join("\n"));
    expect(twins).toContain("txtZADR-TEL_EXTENS");
    expect(twins).toContain("txtZADR-FAX_EXTENS");
    // The cells of a table keep their columns: "Qty" is named with its id.
    expect(out.find((l) => l.startsWith("  columns: "))).toContain("2 Qty=txtZITM-QTY");
  });

  test("a shell keeps the container that names it", () => {
    expect(out).toContain("cntlGRID/shell  grid  2 rows; columns: A=Col A | B=Col B");
  });

  test("application toolbar buttons keep a line each, their whole name and key, and a short id", () => {
    // The same button number in two toolbars: the id says which. The standard toolbar is one line.
    expect(out).toContain("tbar[0]  toolbar  Back {tbar[0]/btn[3]} (F3)");
    expect(out).toContain("tbar[1]/btn[3]  button  Other (Shift+F3)");
    // A popup's button, by its own short id: the screen behind is not in the way.
    expect(compact(FULL).split("\n")).toContain("btn[0]  button  Continue (Enter)");
  });

  test("writes a table control as one line per row, with the filled cells and their checkboxes", () => {
    expect(out).toContain('tblZPROGTC_ITEMS  table  rows 2 (visible 2) "All items"  (cell id: <id>[col,row], e.g. txtZITM-POSNR[0,0])');
    // The id of each column once, from its cells (also empty ones), with where it cannot be changed.
    expect(out).toContain("  columns: 0 Item=txtZITM-POSNR (read-only in rows 0), 1 Material=ctxtZITM-MATNR, 2 Qty=txtZITM-QTY, 3 Done=chkZITM-DONE");
    expect(out).toContain("  row 0: Item=10; Material=WIDGET-1; Done [x]");
    // An unchecked box on a line with no value is a blank line (ME23N draws boxes on every line); the columns line names its id.
    expect(out).toContain("  row 1: (empty)");
    expect(out.some((l) => l.includes("[0,0]  field"))).toBe(false);
  });

  test("uses the field name when the table has no column title", () => {
    const t = ['wnd[0]/usr/tblT  table  rows 1 (visible 1); columns:  | B', 'wnd[0]/usr/tblT/txtZX-A[0,0]  field   = "1"  (edit)'].join("\n");
    expect(compact(t).split("\n")[2]).toBe("  row 0: ZX-A=1");
  });

  test("two columns with one title are told apart by their number in the rows", () => {
    const t = [
      "wnd[0]/usr/tblTAX  table  rows 1 (visible 1); columns: Country | Country | Tax category",
      'wnd[0]/usr/tblTAX/txtT005T-LANDX[1,0]  field  Country = "Argentina"  (read-only)',
      'wnd[0]/usr/tblTAX/ctxtZTAX-ALAND[0,0]  field  Country = "AR"  (read-only)',
      'wnd[0]/usr/tblTAX/ctxtZTAX-TATYP[2,0]  field  Tax category = "J1AU"  (read-only)',
    ].join("\n");
    expect(compact(t).split("\n")).toContain("  row 0: Country [col 0]=AR; Country [col 1]=Argentina; Tax category=J1AU");
  });

  test("a table control none of whose rows holds a value says so (its line counts SAP's blank lines)", () => {
    const t = ["wnd[0]/usr/tblT  table  rows 6 (visible 7); rows can be selected; columns: Item | Amount", "wnd[0]/usr/txtZ-TOTAL  label  0"].join("\n");
    expect(compact(t).split("\n")).toEqual([
      "tblT  table  rows 6 (visible 7); rows can be selected  (cell id: <id>[col,row], e.g. tblT/<id>[0,0])",
      "  columns: 0 Item, 1 Amount",
      '  (no cell of this table is in the view: its rows on screen are blank lines, or the table is outside the part of the page that is drawn. sap_look with id "tblT" reads it on its own.)',
      "txtZ-TOTAL  label  0",
    ]);
    // A table with a cell line, filled or empty, has its rows in the view: no such note.
    const filled = ["wnd[0]/usr/tblT  table  rows 6 (visible 7); columns: Item", 'wnd[0]/usr/tblT/txtZX-A[0,0]  field  Item = ""  (edit)'].join("\n");
    expect(compact(filled)).not.toContain("no cell of this table");
  });

  test("a table control that is scrolled numbers its rows in the whole table only; its line says how a cell id counts", () => {
    const t = ['wnd[0]/usr/tblT  table  rows 171 (visible 13, first 60); columns: A', 'wnd[0]/usr/tblT/txtZX-A[0,0]  field  A = "1"  (edit)', 'wnd[0]/usr/tblT/txtZX-A[0,1]  field  A = ""  (edit)', 'wnd[0]/usr/tblT/txtZX-A[0,2]  field  A = ""  (edit)'].join("\n");
    expect(compact(t).split("\n")).toEqual([
      'tblT  table  rows 171 (visible 13, first 60)  (rows numbered in the whole table: "row" in actions takes these numbers; a cell id counts rows on the screen: txtZX-A[0,0] is row 60)',
      "  columns: 0 A=txtZX-A",
      "  row 60: A=1",
      "  rows 61 to 62: (empty)",
      // Rows above the screen are not "none": said, with the read (SAP-137).
      '  (rows 60 to 62 of 171 shown; 0 to 59 above (sap_look {"id":"tblT","rows":"0-59"}))',
    ]);
    // For core/rows.ts: the screen rows alone, as before.
    expect(compact(t, { screenRows: true }).split("\n")[0]).toBe("tblT  table  rows 171 (visible 13, first 60)  (cell id: <id>[col,row], e.g. txtZX-A[0,0]; row 0 here is row 60 of the table)");
  });

  test("a table control: selected rows marked, empty rows in a run on one line, columns scrolled out named", () => {
    const t = [
      "wnd[0]/usr/tblT  table  rows 9 (visible 5); rows can be selected; selected rows 1; columns: Item | Material | Stock type | Net value | Currency",
      'wnd[0]/usr/tblT/txtZ-POSNR[0,0]  field  Item = "10"  (read-only)',
      'wnd[0]/usr/tblT/ctxtZ-MATNR[1,0]  field  Material = "M-1"  (read-only)',
      'wnd[0]/usr/tblT/cmbZ-STYPE[2,0]  dropdown  Stock type = "F" Unrestricted use  (edit)',
      'wnd[0]/usr/tblT/txtZ-POSNR[0,1]  field  Item = "20"  (read-only)',
      'wnd[0]/usr/tblT/ctxtZ-MATNR[1,1]  field  Material = "M-2"  (read-only)',
      'wnd[0]/usr/tblT/cmbZ-STYPE[2,1]  dropdown  Stock type = "" (edit)',
      'wnd[0]/usr/tblT/txtZ-POSNR[0,2]  field  Item = ""  (edit)',
      'wnd[0]/usr/tblT/txtZ-POSNR[0,3]  field  Item = ""  (edit)',
      'wnd[0]/usr/tblT/txtZ-POSNR[0,4]  field  Item = ""  (edit)',
    ].join("\n");
    expect(compact(t).split("\n")).toEqual([
      "tblT  table  rows 9 (visible 5); rows can be selected; selected rows 1  (cell id: <id>[col,row], e.g. txtZ-POSNR[0,0])",
      '  columns: 0 Item=txtZ-POSNR (read-only in rows 0,1), 1 Material=ctxtZ-MATNR (read-only), 2 Stock type=cmbZ-STYPE; 2 more to the right (columns 3-4; scroll "to":"right"): Net value, Currency',
      "  row 0: Item=10; Material=M-1; Stock type=F Unrestricted use", // no entries listed: the key stays (another may share the text)
      "  row 1 (selected): Item=20; Material=M-2",
      "  rows 2 to 4: (empty)",
    ]);
  });

  test("a row whose only cells are unticked checkboxes is an empty row (ME23N's blank item lines)", () => {
    const t = [
      "wnd[0]/usr/tblT  table  rows 7 (visible 3); columns: Itm | Material | Returns | Free",
      'wnd[0]/usr/tblT/txtZ-EBELP[0,0]  field  Itm = "10"  (read-only)',
      "wnd[0]/usr/tblT/chkZ-RETPO[2,0]  checkbox  [ ] Returns",
      "wnd[0]/usr/tblT/chkZ-UMSON[3,0]  checkbox  [x] Free",
      "wnd[0]/usr/tblT/chkZ-RETPO[2,1]  checkbox  [ ] Returns",
      "wnd[0]/usr/tblT/chkZ-UMSON[3,1]  checkbox  [ ] Free",
      "wnd[0]/usr/tblT/chkZ-RETPO[2,2]  checkbox  [ ] Returns",
      "wnd[0]/usr/tblT/chkZ-UMSON[3,2]  checkbox  [x] Free",
    ].join("\n");
    const rows = compact(t)
      .split("\n")
      .filter((l) => /^ {2}rows? /.test(l));
    expect(rows).toEqual(["  row 0: Itm=10; Returns [ ]; Free [x]", "  row 1: (empty)", "  row 2: Returns [ ]; Free [x]"]);
  });

  test("behind a popup a table keeps its line, so its rows keep their titles", () => {
    const t = [
      'WINDOW wnd[0]  "Main"',
      "wnd[0]/usr/tblT  table  rows 1 (visible 1); columns: Item",
      'wnd[0]/usr/tblT/txtZ-POSNR[0,0]  field  Item = "10"  (read-only)',
      'WINDOW wnd[1]  "Question"',
      "wnd[1]/usr/btnYES  button  Yes",
    ].join("\n");
    expect(compact(t).split("\n")).toContain("  row 0: Item=10");
  });

  test("is shorter than the full view and leaves a view without ids alone", () => {
    expect(compact(FULL).length).toBeLessThan(FULL.length);
    expect(compact("hello\nworld")).toBe("hello\nworld");
  });

  test("with every rule off, the view is the one of before: full ids for buttons and shells, the table id on each row", () => {
    const plain = compact(MAIN, { chrome: false, handles: false, repeatedButtons: false, dropdowns: false, lists: false, emptyColumns: false, shortRows: false, emptyRuns: false, maxChars: 0 }).split("\n");
    expect(plain).toContain("wnd[0]/tbar[0]/btn[3]  button  Back (F3)");
    expect(plain).toContain("cntlGRID/shellcont/shell  grid  2 rows; columns: A=Col A | B=Col B");
    expect(plain).toContain("  tblZPROGTC_ITEMS row 0: Item=10; Material=WIDGET-1; Done [x]");
    expect(plain).toContain("  tblZPROGTC_ITEMS row 1: Done [ ]");
  });
});

describe("compact: layout containers", () => {
  test("a splitter, the GOS container and a picture are left out; a dialog shell (F1 help) stays", () => {
    const full = [
      "TRANSACTION SM59  PROGRAM RSRFCTREE  SCREEN 100",
      'WINDOW wnd[0]  "Configuration of RFC Connections"',
      "wnd[0]/usr/cntlSM59CNTL_AREA/shell  splittershell  SAPGUI.SplitterCtrl.1",
      "wnd[0]/shellcont  gosshell  SAPGUI.GOSCONTAINERCTRL.1",
      "wnd[0]/usr/cntlLOGO_CONTAINER/shell  shell Picture",
      "wnd[0]/shellcont[1]  dialogshell  SAPGUI.DIALOGCTRL.1",
    ].join("\n");
    const v = compact(full);
    expect(v).not.toMatch(/splittershell|gosshell|Picture/);
    expect(v).toContain("dialogshell");
  });
});

describe("compact: repeated buttons", () => {
  const view = (lines: string[]) => compact(["TRANSACTION Z  PROGRAM Z  SCREEN 1", 'WINDOW wnd[0]  "Z"', ...lines].join("\n")).split("\n").slice(2);
  test("buttons of the screen that differ only by their field share a line, the names in braces", () => {
    expect(
      view([
        'wnd[0]/usr/ctxtSVBELN-LOW  field  Document = ""  (edit)',
        "wnd[0]/usr/btn%_SVBELN_%_APP_%-VALU_PUSH  button  Multiple selection",
        'wnd[0]/usr/ctxtSAUART-LOW  field  Order Type = ""  (edit)',
        "wnd[0]/usr/btn%_SAUART_%_APP_%-VALU_PUSH  button  Multiple selection",
        'wnd[0]/usr/ctxtSKUNNR-LOW  field  Sold-To Party = ""  (edit)',
        "wnd[0]/usr/btn%_SKUNNR_%_APP_%-VALU_PUSH  button  Multiple selection",
        "wnd[0]/usr/btnOTHER  button  Search",
      ]),
    ).toEqual([
      'ctxtSVBELN-LOW  field  Document = ""  (edit)',
      "btn%_S{VBELN,AUART,KUNNR}_%_APP_%-VALU_PUSH  button  Multiple selection  (3 buttons: one id per name in braces)",
      'ctxtSAUART-LOW  field  Order Type = ""  (edit)',
      'ctxtSKUNNR-LOW  field  Sold-To Party = ""  (edit)',
      "btnOTHER  button  Search",
    ]);
  });
  test("two buttons with one text, or ids with nothing in common, stay as they are", () => {
    expect(view(["wnd[0]/usr/btnA_1  button  Go", "wnd[0]/usr/btnA_2  button  Go"])).toEqual(["btnA_1  button  Go", "btnA_2  button  Go"]);
    expect(view(["wnd[0]/usr/btnX  button  Go", "wnd[0]/usr/btnYY  button  Go", "wnd[0]/usr/btnZZZ  button  Go"])).toEqual(["btnX  button  Go", "btnYY  button  Go", "btnZZZ  button  Go"]);
  });
});

describe("compact: dropdowns", () => {
  const line = 'wnd[0]/usr/cmbZHDR-BLOCK  dropdown  Delivery block = "01" Credit limit  3 options: :No block, 01:Credit limit, 02:Political reasons';
  test("the current entry and its entries, when there are few", () => {
    expect(compact(line)).toBe('cmbZHDR-BLOCK  dropdown  Delivery block = "01" Credit limit  3 options: :No block, 01:Credit limit, 02:Political reasons');
  });
  test("more than 12 entries, or a list the reader cut: how many there are", () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => `${i}:Type ${i}`).join(", ");
    expect(compact(`wnd[1]/usr/cmbZ-SUBC  dropdown  Type = ""   (edit)  12 options: ${list(12)}`)).toBe(`cmbZ-SUBC  dropdown  Type = ""   (edit)  12 options: ${list(12)}`);
    expect(compact(`wnd[1]/usr/cmbZ-SUBC  dropdown  Type = ""   (edit)  13 options: ${list(13)}`)).toBe('cmbZ-SUBC  dropdown  Type = ""   (edit)  (13 options)');
    expect(compact(`wnd[1]/usr/cmbZ-SUBC  dropdown  Type = ""   (edit)  10 options: ${list(5)}, ...`)).toBe('cmbZ-SUBC  dropdown  Type = ""   (edit)  (10 options)');
  });
  test("a dropdown without entries, and the entries on request, stay as the full view has them", () => {
    expect(compact('wnd[0]/usr/cmbZ  dropdown  Usage = "" ')).toBe('cmbZ  dropdown  Usage = "" ');
    expect(compact(line, { dropdowns: false })).toBe('cmbZHDR-BLOCK  dropdown  Delivery block = "01" Credit limit  3 options: :No block, 01:Credit limit, 02:Political reasons');
  });
});

describe("compact: classic lists", () => {
  // As SAP GUI gives a value-help hit list: labels named by column and line, no line for the list itself.
  const SAPGUI = [
    "TRANSACTION ZT01  PROGRAM ZHELP  SCREEN 120",
    'WINDOW wnd[1]  "Type (1) 3 Entries found"',
    "wnd[1]/tbar[0]/btn[0]  button  Copy   (Enter)",
    "wnd[1]/usr/lbl[1,1]  label  Type",
    "wnd[1]/usr/lbl[6,1]  label  Description",
    "wnd[1]/usr/lbl[1,3]  label  AA",
    "wnd[1]/usr/lbl[6,3]  label  First kind",
    "wnd[1]/usr/lbl[1,4]  label  BB",
    "wnd[1]/usr/lbl[6,4]  label  Second kind",
  ].join("\n");
  test("one line per row of the list; rows that share their columns are written without them", () => {
    expect(compact(SAPGUI).split("\n").slice(2)).toEqual([
      "btn[0]  button  Copy (Enter)",
      "wnd[1]/usr  list  3 rows  (cell ids: wnd[1]/usr/lbl[col,row], col in braces; rows without braces have their cells in columns 1,6; a checkbox is chk[col,row])",
      "  row 1: Type | Description",
      "  row 3: AA | First kind",
      "  row 4: BB | Second kind",
    ]);
  });
  test("the reader's own line for the list, checkboxes, fields and rows with other columns", () => {
    const webgui = [
      "TRANSACTION ZT02  PROGRAM ZLIST  SCREEN 120",
      'WINDOW wnd[0]  "Synthetic list"',
      "wnd[0]/usr  list  201 rows (visible 34, first 34, below 2 title rows; scroll for the others)",
      "wnd[0]/usr/lbl[0,0]  label  Entries",
      'wnd[0]/usr/txt[20,0]  field   = "3"  (edit)',
      "wnd[0]/usr/chk[1,2]  checkbox  [ ] ",
      "wnd[0]/usr/lbl[3,2]  label  AA",
      "wnd[0]/usr/chk[1,3]  checkbox  [x] ",
      "wnd[0]/usr/lbl[3,3]  label  BB",
      "wnd[0]/usr/chk[1,4]  checkbox  [ ] ",
      "wnd[0]/usr/lbl[3,4]  label  CC",
    ].join("\n");
    expect(compact(webgui).split("\n").slice(2)).toEqual([
      'usr  list  201 rows (visible 34, first 34, below 2 title rows; read them from row 0, 200 at a time: sap_look {"id":"usr","rows":"0-199"})  (rows numbered in the whole list below its 2 title rows: "rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"usr","row":N,"col":<col>}; a cell id counts rows on the screen: row N is usr/lbl[col,N-32] now, col in braces; rows without braces have their cells in columns 1,3; a cell that takes input has its id in braces; a checkbox is chk[col,...])',
      '  title 0: Entries {0} | "3" {txt[20,0]}',
      "  row 34: [ ] | AA",
      "  row 35: [x] | BB",
      "  row 36: [ ] | CC",
    ]);
    // One list alone, whole.
    expect(controlBlock(webgui, "wnd[0]/usr")?.split("\n").length).toBe(11);
  });
  test("a cell that takes input is named by its id, also in rows without braces; a read-only one by its column (GitHub #138)", () => {
    const se63 = [
      "TRANSACTION SE63  PROGRAM ZLIST  SCREEN 120",
      'WINDOW wnd[0]  "Synthetic translation"',
      "wnd[0]/usr  list  all rows shown",
      "wnd[0]/usr/lbl[0,2]  label  Source",
      'wnd[0]/usr/txt[10,2]  field   = "Text"  (read-only)',
      "wnd[0]/usr/lbl[0,4]  label  Target",
      'wnd[0]/usr/txt[10,4]  field   = "Texte"  (edit)',
      "wnd[0]/usr/lbl[0,5]  label  Note",
      "wnd[0]/usr/lbl[10,5]  label  none",
    ].join("\n");
    const v = compact(se63).split("\n").slice(2);
    expect(v[0]).toContain("rows without braces have their cells in columns 0,10; a cell that takes input has its id in braces;");
    expect(v.slice(1)).toEqual(['  row 2: Source | "Text"', '  row 4: Target | "Texte" {txt[10,4]}', "  row 5: Note | none"]);
    // SAP GUI's required field: "(edit)  required".
    expect(compact(se63.replace('"Texte"  (edit)', '"Texte"  (edit)  required'))).toContain('row 4: Target | "Texte" {txt[10,4]}');
    // A read of rows (listInputIds off) keeps the column: the id counts screen rows.
    expect(compact(se63, { listInputIds: false, listColumns: false })).toContain('row 4: Target {0} | "Texte" {10}');
    // A list with no such cell says nothing of it.
    expect(compact(se63.replace("(edit)", "(read-only)"))).not.toContain("takes input");
  });
  test("a list of at most 200 rows names the one read of all of them; a longer one is read 200 at a time", () => {
    const list = (n: number) => compact(["TRANSACTION ZT02  PROGRAM ZLIST  SCREEN 120", 'WINDOW wnd[0]  "L"', `wnd[0]/usr  list  ${n} rows (visible 34, below 2 title rows; scroll for the others)`, "wnd[0]/usr/lbl[3,2]  label  AA"].join("\n"));
    expect(list(200)).toContain('200 rows (visible 34, below 2 title rows; all of them in one read: sap_look {"id":"usr","rows":"0-199"})');
    expect(list(201)).toContain('201 rows (visible 34, below 2 title rows; read them from row 0, 200 at a time: sap_look {"id":"usr","rows":"0-199"})');
  });
});

describe("compact: grids", () => {
  const grid = [
    "wnd[0]/usr/cntlG/shellcont/shell  grid  500 rows; columns: A=Doc | B=Valid from | C=Type | D=Reason | E=Block | F=Value",
    "  row 0: 1 |  | OR |  |  | 5",
    "  row 1: 2 |  | OR |  |  | ",
    "  ... 498 more rows (shown: 0 to 1; scroll for the others)",
  ].join("\n");
  test("columns that are empty in every row shown are named once, with their titles", () => {
    expect(compact(grid).split("\n")).toEqual([
      "cntlG/shell  grid  500 rows; columns: A=Doc | C=Type | F=Value; empty in these rows: B=Valid from | D=Reason | E=Block",
      "  row 0: 1 | OR | 5",
      "  row 1: 2 | OR | ",
      // The reader's line for rows it did not read names the call that reads them (SAP-58).
      '  ... 498 more rows (shown: 0 to 1): sap_look {"id":"cntlG/shell","rows":"2-201"} reads them (200 at a time)',
    ]);
  });
  test("fewer than three empty columns, or a row that does not split into the columns: left alone", () => {
    const two = grid.replace("C=Type | D=Reason | E=Block", "C=Type | D=Reason").replace("OR |  |  | 5", "OR |  | 5").replace("OR |  |  | ", "OR |  | ");
    expect(compact(two).split("\n")[1]).toBe("  row 0: 1 |  | OR |  | 5");
    const odd = grid.replace("  row 1: 2 |  | OR |  |  | ", "  row 1: 2 | a | b | c | OR |  |  | ");
    expect(compact(odd).split("\n")[1]).toBe("  row 0: 1 |  | OR |  |  | 5");
  });
});

describe("compact: very large screens", () => {
  const big = ["TRANSACTION Z  PROGRAM Z  SCREEN 1", 'WINDOW wnd[0]  "Z"', "wnd[0]/usr/cntlG/shellcont/shell  grid  200 rows; columns: A=A | B=B", ...Array.from({ length: 200 }, (_, i) => `  row ${i}: ${"x".repeat(80)} | ${i}`), "wnd[0]/sbar  status  S: ok"].join("\n");
  test("row lines are cut to fit, with how many are left out and how to get them", () => {
    const c = compact(big, { maxChars: 4000 }).split("\n");
    expect(c.join("\n").length).toBeLessThan(4400);
    expect(c[2]).toBe("cntlG/shell  grid  200 rows; columns: A=A | B=B");
    expect(c.at(-1)).toBe("sbar  status  S: ok");
    const note = c.find((l) => l.startsWith("  ..."));
    // The note names the exact call that reads the rows left out (SAP-58): the cut is past the 120-row cap, at 50 rows.
    expect(note).toMatch(/^ {2}\.\.\. \d+ more rows of cntlG\/shell are left out to keep the view short: sap_look \{"id":"cntlG\/shell","rows":"\d+-49"\} reads them$/);
    expect(c.filter((l) => l.startsWith("  ...")).at(-1)).toBe('  ... 150 more rows of cntlG/shell are left out (more than 120 rows): sap_look {"id":"cntlG/shell","rows":"50-199"} reads them');
    const kept = c.filter((l) => l.startsWith("  row ")).length;
    expect(kept + Number(/\d+/.exec(note ?? "")?.[0])).toBe(50);
  });
  test("no limit: nothing is cut; 120 rows or fewer within the budget: every row", () => {
    expect(compact(big, { maxChars: 0 }).split("\n").length).toBe(204);
    const some = big.replace("200 rows", "120 rows").split("\n").filter((l) => !/^ {2}row (1[2-9]\d)\b/.test(l)).join("\n");
    expect(compact(some).split("\n").length).toBe(124);
  });
  test("more than 120 rows: the first 50 and the exact call for the others", () => {
    const c = compact(big).split("\n");
    expect(c.filter((l) => l.startsWith("  row ")).length).toBe(50);
    expect(c).toContain('  ... 150 more rows of cntlG/shell are left out (more than 120 rows): sap_look {"id":"cntlG/shell","rows":"50-199"} reads them');
  });
  test("controlBlock: one control with its rows, under the header and window lines", () => {
    const b = controlBlock(big, "wnd[0]/usr/cntlG/shellcont/shell")?.split("\n") ?? [];
    expect(b.slice(0, 3)).toEqual(["TRANSACTION Z  PROGRAM Z  SCREEN 1", 'WINDOW wnd[0]  "Z"', "wnd[0]/usr/cntlG/shellcont/shell  grid  200 rows; columns: A=A | B=B"]);
    expect(b.length).toBe(203);
    expect(controlBlock(big, "wnd[0]/usr/cntlNONE/shellcont/shell")).toBeUndefined();
  });
});

describe("compact: the screen behind a popup", () => {
  const full = [
    "TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 102  SYSTEM DEM (001)",
    'WINDOW wnd[0]  "Change Sales Order: Initial Screen"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    'wnd[0]/usr/ctxtVBAK-VBELN  field  Order = "10792"  (read-only)',
    'wnd[0]/usr/ctxtRV45S-KUNNR  field  Sold-To Party = ""  (read-only)',
    "wnd[0]/sbar  status  W: Consider the subsequent documents",
    'WINDOW wnd[1]  "Information"',
    "wnd[1]/usr/txtMESSTXT1  label  Consider the subsequent documents",
    "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
  ].join("\n");
  test("keeps values and the status bar behind, the popup whole", () => {
    const c = compact(full);
    expect(c).toContain('ctxtVBAK-VBELN  field  Order = "10792"');
    expect(c).toContain("status  W: Consider");
    expect(c).not.toContain("Back (F3)");
    expect(c).not.toContain("Sold-To Party");
    expect(c).toContain("2 more lines behind the popup");
    expect(c).toContain("btn[0]  button  Continue (Enter)");
  });
  test("one line behind the popup is said as one line", () => {
    const c = compact(full.split("\n").filter((l) => !l.includes("Sold-To")).join("\n"));
    expect(c).toContain("  (1 more line behind the popup:");
  });
  test("a popup behind the popup in front keeps its elements, not its keys: they take nothing until the front one closes", () => {
    const three = [
      ...full.split("\n"),
      'WINDOW wnd[2]  "Restrict Value Range"',
      'wnd[2]/usr/txtDDSHF4CTRL-MAXRECORDS  field  Restrict number to = "500"  (edit)',
      "wnd[2]/tbar[0]/btn[0]  button  Continue (Enter)",
      "wnd[2]/tbar[0]/btn[12]  button  Cancel (F12)",
    ].join("\n");
    const c = compact(three);
    const middle = c.slice(c.indexOf('WINDOW wnd[1]'), c.indexOf('WINDOW wnd[2]'));
    expect(middle).toContain("label  Consider the subsequent documents");
    expect(middle).not.toContain("Continue (Enter)");
    expect(middle).toContain("  (1 more line behind the popup:");
    expect(c.slice(c.indexOf('WINDOW wnd[2]'))).toContain("Continue (Enter)");
  });
  test("the network reader's lines: a table control's rows go with its line, out of view is left out, its keys counted", () => {
    // SE11's fields table behind a popup, as DIAG's compact view writes it: the table's line is not a value, so its rows go too.
    const lines = [
      "TRANSACTION SE11  PROGRAM SAPLSD41  SCREEN 2000  SYSTEM DEM (001)",
      'WINDOW wnd[0]  "Dictionary: Display Table"',
      "tbar[0]  toolbar  Back {btn[3]} (F3), Exit {btn[15]} (Shift+F3), Cancel {btn[12]} (F12)",
      'txtDD02D-TABNAME  field  Transparent Table = "VBAK"  (read-only)',
      "r5  table TC0  174 rows (12 with data on show), 9 columns: Field DD03D-FIELDNAME | Key DD03P-KEYFLAG",
      "  row 0 r6: Field=MANDT; Key=[x]",
      "  row 1 r7: Field=VBELN; Key=[x]",
      "  row 2 r8: Field=ERDAT",
      // VA01's sales area, scrolled out of view: neither kept nor in the read-only values kept.
      ...["VKORG", "VTWEG", "SPART", "VKBUR", "VKGRP", "VTEXT"].map((n) => `txtVBAK-${n}  field  Sales area = "${n}"  (read-only)  (scrolled out of view)`),
      ...["A", "B", "C", "D", "E", "F"].map((n) => `txtZ-${n}  field  ${n} = "${n}"  (read-only)  (f4)`),
      'WINDOW wnd[1]  "Pop"',
      "btn[0]  button  Continue (Enter)",
    ];
    const t = trimBehindPopups(lines).join("\n");
    expect(t).toContain('txtDD02D-TABNAME  field  Transparent Table = "VBAK"');
    expect(t).not.toContain("row 0");
    expect(t).not.toContain("toolbar");
    expect(t).not.toContain("scrolled out of view");
    // 5 read-only values at most: the table's name and Z-A to Z-D.
    expect(t).toContain('txtZ-D  field');
    expect(t).not.toContain('txtZ-E  field');
    // The toolbar, the table's line and its 3 rows, 6 out of view, Z-E and Z-F.
    expect(t).toContain("  (13 more lines behind the popup:");
    expect(t).toContain('WINDOW wnd[1]  "Pop"\nbtn[0]  button  Continue (Enter)');
  });
  test("leaves a screen without popup alone", () => {
    const one = full.split("\n").slice(0, 6).join("\n");
    expect(compact(one)).toContain("tbar[0]  toolbar  Back {btn[3]} (F3)");
  });
});

describe("buttons in table cells (ECCSCR-06)", () => {
  const T = "wnd[1]/usr/tblSEL";
  const POPUP = [
    "TRANSACTION ZT  PROGRAM ZP  SCREEN 1",
    'WINDOW wnd[1]  "Multiple Selection"',
    `${T}  table  rows 3 (visible 3); columns: Selection Options | Single value`,
    `${T}/btnSOP_I[0,0]  button  Select: Not equal to`,
    `${T}/ctxtSLOW_I[1,0]  field   = "M-17"  (edit)`,
    `${T}/btnSOP_I[0,1]  button  Select: Include pattern`,
    `${T}/ctxtSLOW_I[1,1]  field   = "M-1*"  (edit)`,
    `${T}/btnSOP_I[0,2]  button  Selection of Selection Options`,
    `${T}/ctxtSLOW_I[1,2]  field   = ""  (edit)`,
  ].join("\n");

  test("a button cell shows its text in a row that holds a value, when the column's buttons differ", () => {
    const out = compact(POPUP).split("\n");
    expect(out).toContain("  row 0: Selection Options=Select: Not equal to; Single value=M-17");
    expect(out).toContain("  row 1: Selection Options=Select: Include pattern; Single value=M-1*");
    // A row with its button only stays an empty row.
    expect(out).toContain("  row 2: (empty)");
  });

  test("a column of equal buttons is not repeated in the rows", () => {
    const same = POPUP.replace("Select: Not equal to", "Details").replace("Select: Include pattern", "Details").replace("Selection of Selection Options", "Details");
    expect(compact(same).split("\n")).toContain("  row 0: Single value=M-17");
  });

  test("the cells of a row come in the order of the columns", () => {
    const view = ["TRANSACTION ZT  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "T"', "wnd[0]/usr/tblX  table  rows 1 (visible 1); columns: Item | Material | Next", 'wnd[0]/usr/tblX/txtN[2,0]  field  Next = "0"  (edit)', 'wnd[0]/usr/tblX/txtI[0,0]  field  Item = "10"  (edit)'].join("\n");
    expect(compact(view).split("\n")).toContain("  row 0: Item=10; Next=0");
  });
});

describe("compact: what costs much and says little (P9)", () => {
  const head = ["TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 200", 'WINDOW wnd[0]  "EKPO: Display of Entries Found"'];
  test("a grid with many columns shows the first 15, and names the others for cols", () => {
    const cols = Array.from({ length: 40 }, (_, i) => `C${i}=Title ${i}`);
    const row = (r: number) => `  row ${r}: ${Array.from({ length: 40 }, (_, i) => `v${r}.${i}`).join(" | ")}`;
    const v = compact([...head, `wnd[0]/usr/cntlRESULT_LIST/shellcont/shell  grid  2 rows; columns: ${cols.join(" | ")}`, row(0), row(1)].join("\n")).split("\n");
    const grid = v.find((l) => l.includes("  grid  ")) ?? "";
    expect(grid).toContain("columns: C0=Title 0 | ");
    expect(grid).toContain("C14=Title 14; 25 more columns, read with sap_look id and \"cols\" (ids or titles): C15, C16,");
    expect(grid).not.toContain("Title 15");
    expect(v).toContain(`  row 0: ${Array.from({ length: 15 }, (_, i) => `v0.${i}`).join(" | ")}`);
    // A read of rows picks its columns itself: nothing is left out there.
    expect(compact([...head, `wnd[0]/usr/cntlRESULT_LIST/shellcont/shell  grid  2 rows; columns: ${cols.join(" | ")}`, row(0)].join("\n"), { emptyColumns: false })).toContain("C39=Title 39");
  });
  test("an HTML viewer docked beside the screen is one line; one in the user area stays whole", () => {
    const viewer = ["wnd[0]/shellcont/shell  html-viewer", "  User Interface for the Purchase Order", "  Three screen areas", "wnd[0]/shellcont/shell/html[1]  link  screen areas", "wnd[0]/shellcont/shell/html[2]  link  collect"];
    const v = compact([...head, ...viewer, 'wnd[0]/usr/txtX  field  X = "1"  (read-only)'].join("\n"));
    expect(v).toContain('html-viewer  "User Interface for the Purchase Order"  (1 more lines of text, 2 links: sap_look with id "wnd[0]/shellcont/shell" shows them)');
    expect(v).not.toContain("screen areas");
    expect(v).toContain('txtX  field  X = "1"');
    const inside = compact([...head, "wnd[0]/usr/cntlHTML/shellcont/shell  html-viewer", "  Body text"].join("\n"));
    expect(inside).toContain("  Body text");
  });
  test("behind a popup, the first read-only values stay and the others are counted", () => {
    const behind = Array.from({ length: 9 }, (_, i) => `wnd[0]/usr/txtF${i}  field  F${i} = "v${i}"  (read-only)`);
    const v = compact([...head, ...behind, 'wnd[0]/usr/txtE  field  E = "e"  (edit)', 'WINDOW wnd[1]  "Q"', "wnd[1]/usr/btnYES  button  Yes"].join("\n"));
    expect(v).toContain('txtF4  field  F4 = "v4"');
    expect(v).not.toContain("txtF5");
    expect(v).toContain('txtE  field  E = "e"  (edit)');
    expect(v).toContain("4 more lines behind the popup");
  });
  test("linear time on adversarial long lines (CodeQL js/polynomial-redos)", () => {
    const n = 20_000;
    const spaces = " ".repeat(n);
    const screen = [
      "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001",
      'WINDOW wnd[0]  "Order"',
      `wnd[0]/usr/tblX/${"a".repeat(n)}!  field  = "1"  (read-only)`,
      `wnd[0]/usr/tblX/a![9,9] ${spaces}\r`,
      `wnd[0]/usr/tblX/txtA[0,0]  label  ${spaces}x`,
      `wnd[0]/usr/tblX/cmbA[0,0]  dropdown  ${'= "'.repeat(n / 4)}${spaces}x`,
      `wnd[0]/usr/tblX/txtB[0,0]  field  ${'= "a'.repeat(n / 4)}x`,
      `wnd[0]/usr/tblY  table  rows 1 ${"(visible ".repeat(n / 10)}${"; columns: ".repeat(n / 12)} | ${spaces}x`,
      `wnd[0]/usr/lbl[0,0]  checkbox  ${spaces}x`,
      `wnd[0]/usr/txt[1,0]  field  ${'= "'.repeat(n / 4)}x`,
      `wnd[0]/usr/cmbZ  dropdown  ${spaces}  options: a, b`,
      `wnd[0]/usr/cntlG/shell${"  grid  ".repeat(n / 10)}${"; columns: a".repeat(n / 14)}${"; empty in these rows: ".repeat(n / 25)}`,
      'WINDOW wnd[1]  "Popup"',
      "wnd[1]/usr/btnOK  button  OK",
    ].join("\n");
    const t0 = performance.now();
    const out = compact(screen, { maxChars: 0 });
    expect(out).toContain("WINDOW wnd[1]");
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("compact: the columns a table control's reader says are on screen (Web GUI)", () => {
  const T = "wnd[0]/usr/tblZT";
  const view = (range: string, cells: string[]) =>
    ["TRANSACTION ZT  PROGRAM ZT  SCREEN 1", 'WINDOW wnd[0]  "T"', `${T}  table  rows 2 (visible 2); columns on screen: ${range}; columns: Status | Account | Text | Amount | Segment | Cost object`, ...cells].join("\n");
  test("a column on screen with no value in its cells is listed, not called scrolled out", () => {
    const out = compact(view("0-3", [`${T}/btnZ-STATE[0,0]  button  Status`, `${T}/ctxtZ-ACCT[1,0]  field  Account = "400"  (edit)`, `${T}/txtZ-AMT[3,0]  field  Amount = "10"  (edit)`]));
    expect(out).toContain('  columns: 0 Status=btnZ-STATE, 1 Account=ctxtZ-ACCT, 2 Text, 3 Amount=txtZ-AMT; 2 more to the right (columns 4-5; set and sap_look reach them by "col"/"cols" title; or scroll "to":"right"): Segment, Cost object');
    expect(out).toContain("tblZT  table  rows 2 (visible 2)  (cell id:");
    expect(out).not.toContain("columns on screen");
  });
  test("fixed columns, then the part scrolled to: the ones between are to the left", () => {
    const out = compact(view("0,4-5", [`${T}/btnZ-STATE[0,0]  button  Status`, `${T}/ctxtZ-COST[5,0]  field  Cost object = "C1"  (edit)`]));
    expect(out).toContain('  columns: 0 Status=btnZ-STATE, 4 Segment, 5 Cost object=ctxtZ-COST; 3 more to the left (columns 1-3; set and sap_look reach them by "col"/"cols" title; or scroll "to":"left"): Account, Text, Amount');
  });
  test("no cell drawn: the columns on screen still say which are scrolled out", () => {
    expect(compact(view("0-1", []))).toContain('  columns: 0 Status, 1 Account; 4 more to the right (columns 2-5; set and sap_look reach them by "col"/"cols" title; or scroll "to":"right"): Text, Amount, Segment, Cost object');
  });
});

describe('compact: a field\'s "(f4)" note', () => {
  test("read-only values with a value help behind a popup are counted as the others", () => {
    const fields = Array.from({ length: 8 }, (_, i) => `wnd[0]/usr/ctxtZHDR-F${i}  field  Field ${i} = "V${i}"  (read-only)  (f4)`);
    const c = compact(["TRANSACTION ZT  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "Synthetic"', ...fields, 'WINDOW wnd[1]  "Information"', "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)"].join("\n"));
    expect(c).toContain('ctxtZHDR-F4  field  Field 4 = "V4"  (read-only)  (f4)');
    expect(c).not.toContain("Field 5");
    expect(c).toContain("3 more lines behind the popup");
  });
  test("a field of a classic list keeps its value only", () => {
    const c = compact(["TRANSACTION ZT  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "Synthetic list"', "wnd[0]/usr/lbl[0,0]  label  Entries", 'wnd[0]/usr/ctxt[20,0]  field   = "3"  (edit)  (f4)'].join("\n"));
    expect(c).toContain('row 0: Entries {0} | "3" {ctxt[20,0]}');
    expect(c).not.toContain("(f4)");
  });
});

describe("compact: one layout on Web GUI and SAP GUI scripting (view-diff 2026-12-06)", () => {
  // Synthetic screen: no SAP data.
  const G = "wnd[0]/usr/cntlGRID1/shellcont/shell";
  const full = [
    "TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 0200  SYSTEM XYZ (100) apphost",
    'WINDOW wnd[0]  "Synthetic Display"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)  (greyed out: SAP does not offer it now)",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/btn[12]  button  Cancel (Escape)",
    "wnd[0]/tbar[1]/btn[5]  button  Details (F5)",
    "wnd[0]/titl/shellcont/shell/dbtn%GOS_TOOLBOX  button  Services for Object",
    "wnd[0]/usr/tabsHEAD/tabpT1  tab  Sales (selected)",
    "wnd[0]/usr/tabsHEAD/tabpT2  tab  Shipping, Billing",
    `${G}  grid  2 rows; columns: A=Col A | B=Col B`,
    "  row 0: a | b",
    "  row 1: c | d",
    `${G}/tbar/btn&SORT_ASC  button  Sort in Ascending Order`,
    `${G}/tbar/btn&FIND_MORE  button  Find Next  (greyed out: SAP does not offer it now)`,
    `${G}/tbar/dbtn&MB_EXPORT  button  Export`,
    'wnd[0]/usr/tblZPROGTC  table  rows 4 (visible 2); columns: Item | Batch | Note | Qty',
    'wnd[0]/usr/tblZPROGTC/txtZITM-POSNR[0,0]  field  Item = "10"  (read-only)',
    'wnd[0]/usr/tblZPROGTC/txtZITM-CHARG[1,0]  field  Batch = ""  (read-only)',
    'wnd[0]/usr/tblZPROGTC/txtZITM-NOTE[2,0]  field  Note = ""  (read-only)',
    'wnd[0]/usr/tblZPROGTC/txtZITM-QTY[3,0]  field  Qty = ""  (edit)',
    "wnd[0]/mbar  menubar  Order {menu[0]}",
  ].join("\n");
  const out = compact(full).split("\n");

  test("the header has the system and client, and the user the surface knows", () => {
    expect(out[0]).toBe("TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100)");
    // SAP GUI's full view names no system: the session does.
    const sapgui = full.replace("  SYSTEM XYZ (100) apphost", "");
    expect(compact(sapgui, { identity: { system: "XYZ", client: "100", user: "JDOE" } }).split("\n")[0]).toBe("TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100)  USER JDOE");
    expect(compact(sapgui).split("\n")[0]).toBe("TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 200");
  });

  test("the standard toolbar is one line of the buttons SAP offers, F12 for Escape", () => {
    expect(out).toContain("tbar[0]  toolbar  Back {btn[3]} (F3), Cancel {btn[12]} (F12)");
    expect(out.some((l) => l.includes("Save"))).toBe(false);
    // The application toolbar keeps a line per button.
    expect(out).toContain("btn[5]  button  Details (F5)");
  });

  test("a tab strip is one line, each tab with its id, the open one marked", () => {
    expect(out).toContain("tabsHEAD  tabs  Sales {tabpT1} (selected), Shipping, Billing {tabpT2}");
  });

  test("a control's toolbar is one line, each button with its id, as SAP GUI writes it", () => {
    expect(out).toContain("cntlGRID1/shell  toolbar  Sort in Ascending Order {btn&SORT_ASC}, Find Next {btn&FIND_MORE} (greyed out), Export {dbtn&MB_EXPORT} (menu)");
    expect(out).toContain("titl/shell  toolbar  Services for Object {dbtn%GOS_TOOLBOX} (menu)");
    // Every button is still named by the id that presses it.
    for (const id of ["btn[3]", "btn[12]", "tabpT1", "tabpT2", "btn&SORT_ASC", "dbtn%GOS_TOOLBOX"]) expect(out.join("\n")).toContain(`{${id}}`);
  });

  test("a table's legend names the columns that hold a value or take input, and the others by title only", () => {
    expect(out).toContain("  columns: 0 Item=txtZITM-POSNR (read-only), 3 Qty=txtZITM-QTY; empty and read-only in these rows: Batch, Note");
    // The view of the table alone names them all.
    const one = compact(controlBlock(full, "wnd[0]/usr/tblZPROGTC") ?? "", { dropdowns: false, maxChars: 0, screen: full });
    expect(one).toContain("1 Batch=txtZITM-CHARG (read-only), 2 Note=txtZITM-NOTE (read-only)");
  });

  test("the view of one control keeps its lines as they are", () => {
    const one = compact(controlBlock(full, "wnd[0]/usr/tabsHEAD/tabpT2") ?? "", { dropdowns: false, maxChars: 0, screen: full });
    expect(one).toContain("tabpT2  tab  Shipping, Billing");
  });

  test("an unticked checkbox column that takes a click is named with its id, not counted as read-only", () => {
    // FB50-like: a checkbox cell not marked read-only has no "(edit)" either.
    const T = "wnd[0]/usr/ssubITEMS:ZPROG:0100/tblZPROGTABLE";
    const fb = compact(
      [
        ...full.split("\n").slice(0, 3),
        `${T}  table  rows 10 (visible 2); columns: Status | G/L acct | Short Text | W/o Cash Dscnt | Locked`,
        `${T}/ctxtZITEM-HKONT[1,0]  field  G/L acct = ""  (edit)`,
        `${T}/txtZITEM-TEXT[2,0]  field  Short Text = ""  (read-only)`,
        `${T}/chkZITEM-XSKRL[3,0]  checkbox  [ ] `,
        `${T}/chkZITEM-LOCK[4,0]  checkbox  [ ]   (read-only)`,
        `${T}/ctxtZITEM-HKONT[1,1]  field  G/L acct = ""  (edit)`,
        `${T}/txtZITEM-TEXT[2,1]  field  Short Text = ""  (read-only)`,
        `${T}/chkZITEM-XSKRL[3,1]  checkbox  [ ] `,
        `${T}/chkZITEM-LOCK[4,1]  checkbox  [ ]   (read-only)`,
      ].join("\n"),
    );
    expect(fb).toContain("1 G/L acct=ctxtZITEM-HKONT, 3 W/o Cash Dscnt=chkZITEM-XSKRL; empty and read-only in these rows: Short Text, Locked");
  });

  test("a popup's Cancel and a control's dropdown button say what SAP GUI says: F12, (menu)", () => {
    const popup = compact([...full.split("\n").slice(0, 3), 'WINDOW wnd[1]  "Synthetic Question"', "wnd[1]/usr/btnSPOP-OPTION1  button  Yes", "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)"].join("\n"));
    expect(popup).toContain("btn[12]  button  Cancel (F12)");
    expect(out).toContain("titl/shell  toolbar  Services for Object {dbtn%GOS_TOOLBOX} (menu)");
  });
});

describe("compact: a button's text, then its tooltip when it adds words (view-diff 2026-12-06)", () => {
  test("the text the button shows, the tooltip, the key, as the DIAG view writes them", () => {
    // Web GUI and SAP GUI write the tooltip in parentheses when it does not start with the text.
    expect(buttonName("Tree on  (Display Templates (Shift+F1))")).toBe("Tree on: Display Templates (Shift+F1)");
    // SAP GUI sets the key apart with several blanks.
    expect(buttonName("Company Code  (Switch Company Code   (F7))")).toBe("Company Code: Switch Company Code (F7)");
    // A tooltip that starts with the text is the full view's name: the text comes from the reader (`shown`).
    expect(buttonName("Hold Document   (F5)", "Hold")).toBe("Hold: Hold Document (F5)");
    // A tooltip that adds no word: the text and the key.
    expect(buttonName("Back (F3)", "Back")).toBe("Back (F3)");
    expect(buttonName("Save  (Save (Ctrl+S))")).toBe("Save (Ctrl+S)");
    expect(buttonName("Execute (F8)")).toBe("Execute (F8)");
    // The reader's notes stay after the name.
    expect(buttonName('Date  (Sort by Date)  (greyed out: SAP does not offer it now)')).toBe("Date: Sort by Date  (greyed out: SAP does not offer it now)");
    expect(buttonName('Copy  (Copy Item (F6))  (behind ">>")')).toBe('Copy: Copy Item (F6)  (behind ">>")');
    // A shape it does not know stays as it is.
    expect(buttonName("Close  (the x in the title)  (more)")).toBe("Close  (the x in the title)  (more)");
  });

  test("the whole view writes every button so; a table's cells and the standard toolbar keep their texts", () => {
    // Synthetic screen: no SAP data.
    const full = [
      "TRANSACTION ZT04  PROGRAM ZPROG  SCREEN 100",
      'WINDOW wnd[0]  "Synthetic Entry"',
      "wnd[0]/tbar[0]/btn[3]  button  Back   (F3)",
      "wnd[0]/tbar[1]/btn[5]  button  Hold Entry   (F5)",
      "wnd[0]/tbar[1]/btn[13]  button  Tree on  (Display Templates   (Shift+F1))",
      "wnd[0]/usr/btnZDETAIL  button  Details  (Item details)",
      "wnd[0]/usr/tblZPROGTC  table  rows 1 (visible 1); columns: Status",
      "wnd[0]/usr/tblZPROGTC/btnZITM-STATE[0,0]  button  Status  (Item status)",
    ].join("\n");
    const out = compact(full, { shown: { "wnd[0]/tbar[1]/btn[5]": "Hold", "wnd[0]/tbar[0]/btn[3]": "Back" } }).split("\n");
    expect(out).toContain("tbar[0]  toolbar  Back {btn[3]} (F3)");
    expect(out).toContain("btn[5]  button  Hold: Hold Entry (F5)");
    expect(out).toContain("btn[13]  button  Tree on: Display Templates (Shift+F1)");
    expect(out).toContain("btnZDETAIL  button  Details: Item details");
    // Without the text the reader saw, the tooltip alone, as the full view has it.
    expect(compact(full)).toContain("btn[5]  button  Hold Entry (F5)");
    // The full view is not changed: the guard and the recorder read it.
    expect(full).toContain("wnd[0]/tbar[1]/btn[5]  button  Hold Entry   (F5)");
  });

  test("the header names the main window's program and screen when the surface knows them under a popup", () => {
    const full = ["TRANSACTION ZT05  PROGRAM ZPOPUP  SCREEN 0300", 'WINDOW wnd[0]  "Synthetic Main"', 'WINDOW wnd[1]  "Synthetic Question"'].join("\n");
    expect(compact(full, { identity: { program: "ZMAIN", screen: "0100" } }).split("\n")[0]).toBe("TRANSACTION ZT05  PROGRAM ZMAIN  SCREEN 100");
    expect(compact(full).split("\n")[0]).toBe("TRANSACTION ZT05  PROGRAM ZPOPUP  SCREEN 300");
  });
});

