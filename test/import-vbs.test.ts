import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importCommand } from "../src/record/cli.js";
import { exportVbs } from "../src/record/export/vbs.js";
import { FORMAT, parseTest, type SapTest } from "../src/record/format.js";
import { importVbs } from "../src/record/import-vbs.js";

// Synthetic ids and values only: program ZPROG, transaction ZA01, no real system.
const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
const TREE = "wnd[0]/shellcont/shell/shellcont[1]/shell";

const synthetic: SapTest = {
  format: FORMAT,
  name: "synthetic round trip",
  recorded: { at: "2026-01-02T03:04:05.000Z", surface: "sapgui" },
  start: { transaction: "ZA01" },
  variables: { customer: { value: "2200", description: "a test customer" } },
  steps: [
    { action: { do: "okcode", value: "/nZA01" }, after: { program: "ZPROG", screen: "100" } },
    { action: { do: "set", id: "wnd[0]/usr/ctxtZORD-KUNNR", value: "${customer}" } },
    { action: { do: "set", id: "wnd[0]/usr/txtZORD-TEXT", value: 'say "hi"' } },
    { action: { do: "check", id: "wnd[0]/usr/chkZORD-FLAG", value: true } },
    { action: { do: "check", id: "wnd[0]/usr/chkZORD-OTHER", value: false } },
    { action: { do: "combo", id: "wnd[0]/usr/cmbZORD-TYPE", key: "B" } },
    { action: { do: "f4", id: "wnd[0]/usr/ctxtZORD-PLANT" } },
    { action: { do: "key", key: 12 } },
    { action: { do: "key", key: 0 }, after: { program: "ZPROG", screen: "200" } },
    { action: { do: "select", id: "wnd[0]/usr/tabsTS/tabpT\\02" } },
    { action: { do: "press", id: "wnd[0]/usr/btnDETAIL" } },
    { action: { do: "dblclick", id: "wnd[0]/usr/lbl[3,5]" } },
    { action: { do: "grid", id: GRID, row: 2, col: "ZCOL" } },
    { action: { do: "grid", id: GRID, row: 3, col: "ZCOL", how: "select" } },
    { action: { do: "grid", id: GRID, row: 4, col: "ZCOL", how: "cell" } },
    { action: { do: "toolbar", id: GRID, button: "&DETAIL" } },
    { action: { do: "toolbar", id: GRID, button: "&MB_VARIANT", value: "&LOAD" } },
    { action: { do: "toolbar", id: GRID, button: "&MB_EXPORT", value: "Spreadsheet..." } },
    { action: { do: "tree", id: TREE, node: "  1", how: "expand" } },
    { action: { do: "tree", id: TREE, node: "2", how: "select" } },
    { action: { do: "tree", id: TREE, node: "3" } },
    { action: { do: "key", key: 11 }, capture: [{ var: "order", from: "status", pattern: "Order (\\d+)" }], expect: [{ check: "status", op: "contains", value: "saved" }] },
    { action: { do: "set", id: "wnd[0]/usr/ctxtZORD-VBELN", value: "${order}" } },
    { expect: [{ check: "field", id: "wnd[0]/usr/ctxtZORD-KUNNR", label: "Customer", op: "equals", value: "${customer}" }, { check: "title", op: "contains", value: "Display" }] },
  ],
};

describe("import a SAP GUI recording (.vbs)", () => {
  test("our own VBS export, imported, gives back the same actions, variables, checks and captures", () => {
    const { test: t, skipped } = importVbs(exportVbs(synthetic), { name: "back", at: "2026-01-02T03:04:05.000Z" });
    expect(skipped).toEqual([]);
    expect(t.steps.map((s) => s.action)).toEqual(synthetic.steps.map((s) => s.action));
    expect(t.variables).toEqual(synthetic.variables);
    // The first step opens the transaction: the export writes no clean start, and the start screen is not known.
    expect(t.start).toEqual({});
    expect(t.steps[0]?.after).toEqual({ program: "ZPROG", screen: "100" });
    expect(t.steps[21]?.capture).toEqual(synthetic.steps[21]?.capture);
    expect(t.steps[21]?.expect).toEqual(synthetic.steps[21]?.expect);
    expect(t.steps[23]?.expect).toEqual(synthetic.steps[23]?.expect);
    expect(t.recorded).toEqual({ at: "2026-01-02T03:04:05.000Z", surface: "sapgui", actor: "person" });
  });

  test("a clean start of the export becomes the start screen, not a step", () => {
    const t: SapTest = { ...synthetic, steps: synthetic.steps.slice(1, 3) };
    const back = importVbs(exportVbs(t), { name: "x", at: "" }).test;
    expect(back.start).toEqual({ transaction: "ZA01" });
    expect(back.steps.map((s) => s.action?.do)).toEqual(["set", "set"]);
  });

  test("a file as SAP GUI's recorder writes it: the header and the noise dropped", () => {
    const vbs = [
      "If Not IsObject(application) Then",
      '   Set SapGuiAuto  = GetObject("SAPGUI")',
      "   Set application = SapGuiAuto.GetScriptingEngine",
      "End If",
      "If Not IsObject(connection) Then",
      "   Set connection = application.Children(0)",
      "End If",
      "If Not IsObject(session) Then",
      "   Set session    = connection.Children(0)",
      "End If",
      "If IsObject(WScript) Then",
      '   WScript.ConnectObject session,     "on"',
      '   WScript.ConnectObject application, "on"',
      "End If",
      'session.findById("wnd[0]").maximize',
      'session.findById("wnd[0]/tbar[0]/okcd").text = "/nza03"',
      'session.findById("wnd[0]").sendVKey 0',
      'session.findById("wnd[0]/usr/ctxtZORD-VBELN").text = "5001"',
      'session.findById("wnd[0]/usr/ctxtZORD-VBELN").caretPosition = 4',
      'session.findById("wnd[0]").sendVKey 0',
      'session.findById("wnd[0]/usr/ctxtZORD-WERKS").setFocus',
      'session.findById("wnd[0]/usr/ctxtZORD-WERKS").caretPosition = 0',
      'session.findById("wnd[0]").sendVKey 4',
      'session.findById("wnd[1]/usr/lbl[1,3]").setFocus',
      'session.findById("wnd[1]").sendVKey 2',
      'session.findById("wnd[0]/shellcont").dockerPixelSize = 300',
    ];
    expect(() => importVbs(vbs.join("\r\n"), { name: "x", at: "" })).toThrow("line 26: ");
    vbs.pop();
    vbs.push(
      'session.findById("wnd[0]").resizeWorkingPane 120,30,false',
      'session.findById("wnd[0]/usr/tabsTS/tabpT\\02").select',
      'session.findById("wnd[0]/usr/tblZPROGTC/txtZPOS-MENGE[2,0]").text = "7"',
      'session.findById("wnd[0]/usr/tblZPROGTC").getAbsoluteRow(1).selected = true',
      'session.findById("wnd[0]/usr/tblZPROGTC").verticalScrollbar.position = 10',
      `session.findById("${GRID}").currentCellColumn = "ZCOL"`,
      `session.findById("${GRID}").selectedRows = "0"`,
      `session.findById("${GRID}").firstVisibleRow = 20`,
      `session.findById("${GRID}").pressToolbarContextButton "&MB_EXPORT"`,
      `session.findById("${GRID}").selectContextMenuItem "&PC"`,
      `session.findById("${TREE}").topNode = "          1"`,
      `session.findById("${TREE}").selectedNode = "          4"`,
      `session.findById("${TREE}").doubleClickItem "          4","COL1"`,
      `session.findById("wnd[0]/mbar/menu[3]/menu[0]").select`,
      'session.findById("wnd[0]/tbar[0]/okcd").text = "/n"',
      'session.findById("wnd[0]/tbar[0]/btn[0]").press',
      'session.findById("wnd[0]/tbar[1]/btn[8]").press',
      'session.findById("wnd[0]/usr/radZORD-A").select',
      'session.findById("wnd[0]/usr/chkZORD-B").selected = false',
      'session.findById("wnd[0]/usr/cmbZORD-C").key = "02"',
      "session.findById(\"wnd[0]/usr/txtZORD-D\").text = \"a\" & ChrW(9) & \"b\" ' a comment",
      'session.findById("wnd[1]/tbar[0]/btn[0]").press',
    );
    const t = importVbs(vbs.join("\r\n"), { name: "by hand", at: "" }).test;
    expect(t.steps.map((s) => s.action)).toEqual([
      { do: "okcode", value: "/nza03" },
      { do: "set", id: "wnd[0]/usr/ctxtZORD-VBELN", value: "5001" },
      { do: "key", key: 0 },
      { do: "f4", id: "wnd[0]/usr/ctxtZORD-WERKS" },
      { do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" },
      { do: "select", id: "wnd[0]/usr/tabsTS/tabpT\\02" },
      { do: "set", id: "wnd[0]/usr/tblZPROGTC/txtZPOS-MENGE[2,0]", value: "7" },
      { do: "select", id: "wnd[0]/usr/tblZPROGTC", row: 1 },
      { do: "scroll", id: "wnd[0]/usr/tblZPROGTC", to: 10 },
      { do: "select", id: GRID, row: 0 },
      { do: "scroll", id: GRID, to: 20 },
      { do: "toolbar", id: GRID, button: "&MB_EXPORT", value: "&PC" },
      { do: "tree", id: TREE, node: "          4", how: "select" },
      { do: "tree", id: TREE, node: "          4", col: "COL1" },
      { do: "select", id: "wnd[0]/mbar/menu[3]/menu[0]" },
      { do: "okcode", value: "/n" },
      { do: "press", id: "wnd[0]/tbar[1]/btn[8]" },
      { do: "select", id: "wnd[0]/usr/radZORD-A" },
      { do: "check", id: "wnd[0]/usr/chkZORD-B", value: false },
      { do: "combo", id: "wnd[0]/usr/cmbZORD-C", key: "02" },
      { do: "set", id: "wnd[0]/usr/txtZORD-D", value: "a\tb" },
      { do: "press", id: "wnd[1]/tbar[0]/btn[0]" },
    ]);
    expect(t.start).toEqual({});
    expect(t.recorded.actor).toBe("person");
    expect(t.recorded.surface).toBe("sapgui");
    // What it writes, the server reads back.
    expect(() => parseTest(JSON.stringify(t))).not.toThrow();
  });

  test("a command typed and not sent stays a set; a full id with /app/con[0]/ses[0] is shortened", () => {
    const t = importVbs(['session.findById("/app/con[0]/ses[0]/wnd[0]/tbar[0]/okcd").text = "ZA01"', 'session.findById("wnd[0]/usr/btnGO").press'].join("\n"), { name: "x", at: "" }).test;
    expect(t.steps.map((s) => s.action)).toEqual([
      { do: "set", id: "wnd[0]/tbar[0]/okcd", value: "ZA01" },
      { do: "press", id: "wnd[0]/usr/btnGO" },
    ]);
  });

  test("a line that cannot be mapped stops the import, with its line number and what to do", () => {
    const lines = ['session.findById("wnd[0]/usr/ctxtA").text = "1"', "", `session.findById("${GRID}").contextMenu`];
    expect(() => importVbs(lines.join("\n"), { name: "x", at: "" })).toThrow(`line 3: session.findById("${GRID}").contextMenu: .contextMenu has no action in a recorded test. Remove the line`);
    expect(() => importVbs(`session.findById("${GRID}").selectContextMenuItem "&X"`, { name: "x", at: "" })).toThrow("line 1: ");
    expect(() => importVbs(`session.findById("${GRID}").pressToolbarContextButton "&MB"\nsession.findById("wnd[0]").sendVKey 0`, { name: "x", at: "" })).toThrow("no entry chosen");
    expect(() => importVbs(`session.findById("${GRID}").selectedRows = "1,3"`, { name: "x", at: "" })).toThrow("selects several rows");
    expect(() => importVbs('x = 5\nsession.findById("wnd[0]").sendVKey 0', { name: "x", at: "" })).toThrow("line 1: x = 5: not a session.findById(...) call");
    expect(() => importVbs('session.findById("wnd[0]/usr/ctxtA").text = v_nope', { name: "x", at: "" })).toThrow("v_nope is not set before it is used");
    expect(() => importVbs('session.findById("wnd[0]/usr/ctxtA").text = "1" <> 2', { name: "x", at: "" })).toThrow("line 1: ");
    expect(() => importVbs("' only a comment", { name: "x", at: "" })).toThrow("no SAP GUI action found");
  });

  test("a loop or a condition is reported and left out; the steps around it are imported", () => {
    const lines = [
      'session.findById("wnd[0]/usr/ctxtA").text = "1"',
      "For i = 0 To 3",
      '  session.findById("wnd[0]/usr/tblT").getAbsoluteRow(i).selected = true',
      "  If i > 1 Then",
      '    session.findById("wnd[0]/tbar[0]/btn[11]").press',
      "  End If",
      "Next",
      'If session.Info.Transaction = "ZA01" Then session.findById("wnd[0]").sendVKey 11',
      'session.findById("wnd[0]").sendVKey 0',
    ];
    const r = importVbs(lines.join("\n"), { name: "x", at: "", file: "loop.vbs" });
    expect(r.skipped).toEqual(["lines 2-7: a For loop", "line 8: a one-line If"]);
    expect(r.test.steps.map((s) => s.action)).toEqual([
      { do: "set", id: "wnd[0]/usr/ctxtA", value: "1" },
      { do: "key", key: 0 },
    ]);
    expect(r.test.description).toBe("Not imported from loop.vbs: lines 2-7: a For loop; line 8: a one-line If.");
    expect(() => importVbs("Do\n  x = 1\n", { name: "x", at: "" })).toThrow("line 1: Do: a Do loop that does not end");
  });

  test("the command writes <name>.saptest.json next to the file, and never over one without --force", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vbs-import-"));
    const file = join(dir, "Script1.vbs");
    await writeFile(file, ['session.findById("wnd[0]/tbar[0]/okcd").text = "/nZA03"', 'session.findById("wnd[0]").sendVKey 0', "Do While True", "Loop"].join("\r\n"));
    const said: string[] = [];
    expect(await importCommand([file, "--name", "display order"], (s) => said.push(s))).toBe(0);
    const path = join(dir, "Script1.saptest.json");
    expect(said).toEqual(["not imported: lines 3-4: a Do loop", `${path}: 1 steps`]);
    const t = parseTest(await readFile(path, "utf8"));
    expect(t.name).toBe("display order");
    expect(t.steps.map((s) => s.action)).toEqual([{ do: "okcode", value: "/nZA03" }]);
    await expect(importCommand([file], () => {})).rejects.toThrow(`${path} exists. Pass --force to write over it`);
    expect(await importCommand([file, "--force"], () => {})).toBe(0);
    expect(parseTest(await readFile(path, "utf8")).name).toBe("Script1");
    // UTF-16 with its byte order mark, as Windows tools save it.
    const wide = join(dir, "wide.vbs");
    await writeFile(wide, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('session.findById("wnd[0]/usr/txtA").text = "Grüße"', "utf16le")]));
    const out: string[] = [];
    expect(await importCommand([wide, "--out", "-"], (s) => out.push(s))).toBe(0);
    expect(parseTest(out[0] ?? "").steps[0]?.action).toEqual({ do: "set", id: "wnd[0]/usr/txtA", value: "Grüße" });
    await expect(importCommand([file, "--to", "vbs"], () => {})).rejects.toThrow("import takes one .vbs file");
    await expect(importCommand([join(dir, "missing.vbs")], () => {})).rejects.toThrow("no such file");
  });
});
