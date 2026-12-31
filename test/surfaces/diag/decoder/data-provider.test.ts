/**
 * The data provider's calls DP_PUT_CLIENT_TABLE45A that carry a document instead of a table (an HTML page in
 * DATASTR, an image in DATABIN), and the controls they and other verbs fill: a toolbar control's buttons, an HTML
 * control's text, a tree's open folders (ExpandedKeys). The shapes follow what SAP sends for MMBE's stock tree and
 * ME23N's help pane; the screens are synthetic, built with build.ts, and their names, texts and keys are invented.
 */
import { describe, expect, test } from "bun:test";
import { DiagDecoder } from "../../../../src/surfaces/diag/decoder/decoder.js";
import { htmlText } from "../../../../src/surfaces/diag/decoder/controls.js";
import type { DiagScreen } from "../../../../src/surfaces/diag/decoder/screen.js";
import { diagView } from "../../../../src/surfaces/diag/decoder/view.js";
import { areaLevel, areaName, areaSize, END, message, Queue, RESET, rfcCall, rfcItem, screenHead, sessionInfo, title, windowStart } from "./build.js";

function decode(q: Queue): DiagScreen {
  const d = new DiagDecoder();
  d.push(1, message([rfcItem(6, q.build())], { info: 2 }));
  d.push(1, message([...screenHead(), RESET, areaLevel(10, 2, 1, 80, 10), areaName("BOX", "ZPROG", "0100"), END]));
  const s = d.screen();
  if (!s) throw new Error("no screen");
  return s;
}

/** A container BOX with a control of `type` in it, made by the queue: the variable of the control. */
function inBox(q: Queue, type: string, shell = 102): number {
  const gui = q.object("2-");
  q.verb(gui, "CreateControl", "C", [101, "SAPGUI.CONTAINERCTRL.1", 0, 10], true);
  q.verb(gui, "LinkContainer", "C", [101, "BOX"]);
  return q.verb(gui, "CreateControl", "C", [shell, type, 0, 101], true);
}

describe("a toolbar control", () => {
  const q = new Queue();
  const bar = inBox(q, "SAP.Toolbar.1");
  q.verb(bar, "AddButton", "C", ["&ZOPEN", "@68@", 1, 0, "Open all", "Open all nodes", 0]);
  q.verb(bar, "AddButton", "C", ["", "", 1, 3, "", "", 0]);
  q.verb(bar, "AddButton", "C", ["&ZSUM", "@3Z@", 1, 1, "", "Totals", 0]);
  q.verb(bar, "AddButton", "C", ["&ZGONE", "", 1, 0, "Gone", "", 0]);
  q.verb(bar, "AddButton", "C", ["ZDEL", "@11@", 0, 0, "Delete", "", 0]);
  q.verb(bar, "DeleteButton", "C", ["&ZGONE"]);
  const s = decode(q);
  test("its buttons, separators and deleted ones left out", () => {
    expect(s.unread ?? []).toEqual([]);
    expect(s.windows[0]?.controls.find((c) => c.id === 102)?.buttons).toEqual([
      { fcode: "&ZOPEN", text: "Open all", tooltip: "Open all nodes", icon: "@68@", enabled: true },
      { fcode: "&ZSUM", text: "", tooltip: "Totals", icon: "@3Z@", enabled: true, menu: true },
      { fcode: "ZDEL", text: "Delete", tooltip: "", icon: "@11@", enabled: false },
    ]);
  });
  test("one line: by text, else quick info; a menu and what SAP greys out are marked", () => {
    expect(diagView(s, { compact: true })).toContain("cntlBOX/shell  toolbar  Open all | Totals (menu) | Delete (greyed out)  (read only)");
    expect(diagView(s)).toContain("r2  toolbar BOX (shell 102): Open all: Open all nodes | Totals (menu) | Delete (greyed out)");
  });
});

describe("an HTML control", () => {
  const page = `<html><head><style>body{color:red}</style><script>var x = "<b>no</b>";</script></head><body><!%_BODYSTART><h3>Welcome</h3><p>Three <a href="SAPEVENT:X">areas</a> &amp; more&nbsp;text.</p><ul><li>One</li><li>Two</li></ul></body></html>`;
  test("shows the text of the document it is given, and of the frames of a frameset", () => {
    const q = new Queue();
    const html = inBox(q, "SAP.HTMLControl.1");
    q.document("SAPHTMLP://htmlviewer.sap.com/abc/HTML000001.htm", page);
    q.document("SAPHTMLP://htmlviewer.sap.com/abc/HTML000002.htm", '<html><frameset><frame name=F0 src="HTML000001.htm"></frameset></html>');
    q.verb(html, "ShowData", "C", ["HTML000002.htm", "", 1], true);
    const s = decode(q);
    expect(s.unread ?? []).toEqual([]);
    expect(s.windows[0]?.controls.find((c) => c.id === 102)?.text).toBe("Welcome\nThree areas & more text.\nOne\nTwo");
    expect(diagView(s)).toContain('r2  html BOX (shell 102)  "Welcome Three areas & more text. One Two"');
  });
  test("a long text is cut in the compact view, whole in the full view", () => {
    const q = new Queue();
    const html = inBox(q, "SAP.HTMLControl.1");
    const long = Array.from({ length: 80 }, (_, i) => `Line ${i}.`).join(" ");
    q.document("SAPHTMLP://h/abc/P.htm", `<body><p>${long}</p></body>`);
    q.verb(html, "ShowData", "C", ["P.htm", "", 1], true);
    const s = decode(q);
    const compact = diagView(s, { compact: true }).split("\n").find((l) => l.includes("  html  ")) ?? "";
    expect(compact).toMatch(/^cntlBOX\/shell {2}html {2}"Line 0\. .*" {2}\(\d+ characters more: sap_look full=true shows them\)$/);
    expect(diagView(s)).toContain("Line 79.");
  });
  test("a page with no text says nothing; an image is read as known, not noted", () => {
    const q = new Queue();
    const html = inBox(q, "SAP.HTMLControl.1");
    q.document("SAPHTMLP://h/abc/E.htm", "<html><body><table></table></body></html>");
    q.image("SAPR3://WebRepository/LOGO?Version=1");
    q.verb(html, "ShowData", "C", ["E.htm", "", 1], true);
    const s = decode(q);
    expect(s.unread ?? []).toEqual([]);
    expect(diagView(s)).not.toContain("shell 102");
  });
  test("a data provider call of a shape not known is still noted", () => {
    const q = new Queue();
    inBox(q, "SAP.HTMLControl.1");
    q.inner(rfcCall("DP_PUT_CLIENT_TABLE45A", { SUBTYPE: "html" }, []));
    expect(decode(q).unread).toEqual(["data provider call DP_PUT_CLIENT_TABLE45A"]);
  });
  test("htmlText: entities, comments and blocks", () => {
    expect(htmlText("a&#65;&#x42;&lt;b&gt;<!-- c --><br>d &quot;e&quot;")).toBe("aAB<b>\nd \"e\"");
    expect(htmlText("a<scr<script>x</script>ipt>alert(1)</script>b")).not.toContain("<");
  });
});

describe("a tree's open folders (ExpandedKeys)", () => {
  function tree(expanded: string[] | undefined): DiagScreen {
    const q = new Queue();
    const t = inBox(q, "SAP.TableTreeControl.1");
    q.table(
      "SAPR3://NODES",
      [
        { name: "NODE_KEY", length: 12, type: "C" },
        { name: "RELATKEY", length: 12, type: "C" },
        { name: "RELATSHIP", length: 4, type: "I" },
        { name: "ISFOLDER", length: 1, type: "C" },
        { name: "TEXT", length: 30, type: "C" },
      ],
      [
        ["          1", "", 0, "X", "All"],
        ["          2", "          1", 6, "X", "Plant 1000"],
        ["          3", "          2", 6, "", "Store 0001"],
        ["          4", "          1", 6, "X", "Plant 2000"],
        ["          5", "          4", 6, "", "Store 0002"],
      ],
    );
    q.verb(q.object("2-"), "SetDataFromUrl", "C", ["A", "B", "SAPR3://NODES"]);
    q.verb(t, "AddR3Table", "C", [{ at: q.object("") }]);
    if (expanded) {
      q.table("SAPR3://OPEN", [{ name: "1", length: 12, type: "C" }], expanded.map((k) => [k]));
      const data = q.verb(q.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://OPEN"], true);
      q.verb(q.object(1), "AssignProperty2", "C", [{ at: data }, "data", { at: t }, "ExpandedKeys"]);
    }
    return decode(q);
  }
  test("the folders SAP opened are open: their nodes are on show", () => {
    const s = tree(["          1", "          2 "]);
    expect(s.windows[0]?.controls.find((c) => c.tree)?.tree?.nodes.map((n) => [n.key.trim(), n.expanded])).toEqual([
      ["1", true],
      ["2", true],
      ["3", false],
      ["4", false],
      ["5", false],
    ]);
    const v = diagView(s);
    expect(v).toContain("4 nodes on show");
    expect(v).toContain("      Store 0001  {3}");
    expect(v).toContain("      Store 0002 (in a closed folder)  {5}");
  });
  test("without them, all closed as before", () => {
    expect(diagView(tree(undefined))).toContain("1 nodes on show");
  });
});

describe("a toolbar in a docking container (ME23N's help pane)", () => {
  function docked(program: string, dynpro: number, popup: boolean): DiagScreen {
    const q = new Queue();
    const gui = q.object("2-");
    q.verb(gui, "CreateControl", "C", [101, "SAPGUI.DOCKINGCTRL.1", 0, 0], true);
    q.verb(gui, "LinkControl", "C", [101, program, dynpro]);
    q.verb(gui, "CreateControl", "C", [102, "SAPGUI.SplitterCtrl.1", 0, 101], true);
    const bar = q.verb(gui, "CreateControl", "C", [105, "SAP.Toolbar.1", 0, 102], true);
    q.verb(bar, "AddButton", "C", ["HIDEHELP", "@3X@", 1, 0, "Close", "Close", 0]);
    const d = new DiagDecoder();
    d.push(1, message([rfcItem(6, q.build())], { info: 2 }));
    const pop = popup ? [windowStart({ index: 1, row: 2, col: 2, rows: 4, cols: 30 }), areaSize(4, 30), sessionInfo(0x0d, "ZPOP".padEnd(40)), sessionInfo(0x0e, "0200"), title("Question"), END] : [END];
    d.push(1, message([...screenHead(), ...pop]));
    const s = d.screen();
    if (!s) throw new Error("no screen");
    return s;
  }
  test("is shown with the main window whose dynpro it docks to", () => {
    expect(diagView(docked("ZPROG", 100, false))).toContain("toolbar (shell 105): Close");
  });
  test("never put on a popup: the guard reads a popup with a control as more than a message", () => {
    const s = docked("ZPOP", 200, true);
    expect(s.windows[1]?.controls.filter((c) => c.kind === "toolbar")).toEqual([]);
    expect(diagView(s)).not.toContain("toolbar (shell 105)");
  });
});

describe("a grid or tree docked to the screen whose content is not read (VA03's document flow)", () => {
  // O2C-08, 2026-12-06: the flow's header page and toolbar were shown, its tree not at all: the agent tried "shell 117",
  // "117", "html" and the toolbar's id as a tree before the screenshot. The tree is now named, as not read.
  function flow(popup = false, filled = false): DiagScreen {
    const q = new Queue();
    const gui = q.object("2-");
    q.verb(gui, "CreateControl", "C", [101, "SAPGUI.DOCKINGCTRL.1", 0, 0], true);
    q.verb(gui, "LinkControl", "C", [101, popup ? "ZPOP" : "ZPROG", popup ? 200 : 100]);
    q.verb(gui, "CreateControl", "C", [102, "SAPGUI.SplitterCtrl.1", 0, 101], true);
    const html = q.verb(gui, "CreateControl", "C", [105, "SAP.HTMLControl.1", 0, 102], true);
    const tree = q.verb(gui, "CreateControl", "C", [106, "SAP.TableTreeControl.1", 0, 102], true);
    q.document("SAPHTMLP://h/abc/TOP.htm", "<body><p>Business partner 4711 Example GmbH</p></body>");
    q.verb(html, "ShowData", "C", ["TOP.htm", "", 1], true);
    if (filled) {
      q.table("SAPR3://NODES", [{ name: "NODE_KEY", length: 12, type: "C" }, { name: "RELATKEY", length: 12, type: "C" }, { name: "RELATSHIP", length: 4, type: "I" }, { name: "ISFOLDER", length: 1, type: "C" }, { name: "TEXT", length: 30, type: "C" }], [["          1", "", 0, "", "Order 1"]]);
      q.verb(q.object("2-"), "SetDataFromUrl", "C", ["A", "B", "SAPR3://NODES"]);
      q.verb(tree, "AddR3Table", "C", [{ at: q.object("") }]);
    }
    const d = new DiagDecoder();
    d.push(1, message([rfcItem(6, q.build())], { info: 2 }));
    const pop = popup ? [windowStart({ index: 1, row: 2, col: 2, rows: 4, cols: 30 }), areaSize(4, 30), sessionInfo(0x0d, "ZPOP".padEnd(40)), sessionInfo(0x0e, "0200"), title("Question"), END] : [END];
    d.push(1, message([...screenHead(), ...pop]));
    const s = d.screen();
    if (!s) throw new Error("no screen");
    return s;
  }
  test("the tree is named, as not read, with the screenshot as the way in", () => {
    const v = diagView(flow(), { compact: true });
    expect(v).toContain('shell 105  html  "Business partner 4711 Example GmbH"');
    expect(v).toContain("shell 106  tree  (its content is not read: sap_screenshot shows it)");
  });
  test("a tree whose nodes came before its screen is shown with them (it was left out)", () => {
    const v = diagView(flow(false, true));
    expect(v).toContain("tree (shell 106)  1 nodes on show");
    expect(v).toContain("Order 1");
    expect(v).not.toContain("its content is not read");
  });
  test("never put on a popup", () => {
    const s = flow(true);
    expect(s.windows[1]?.controls.some((c) => c.id === 106)).toBe(false);
    expect(diagView(s)).not.toContain("shell 106");
  });
});
