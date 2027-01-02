// End-to-end check of the sapgui surface on Windows: the built server, its
// PowerShell host, and SAP GUI scripting through COM.
//
//   node test/surfaces/sapgui/e2e.mjs            against the fake SAP GUI (no SAP GUI needed): the built server runs in
//                                       this process, with the test host (fake-host.ps1) in place of the
//                                       shipped one. The shipped host has no switch for a fake.
//   node test/surfaces/sapgui/e2e.mjs --real     against the SAP GUI that is open (reads only: sessions, look, screenshot):
//                                       the built command over stdio, as a client starts it;
//                                       E2E_FULL_OUT=<file> also writes the full view there
//
// Run `bun run build` first. See test/surfaces/sapgui/README.md.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = dirname(fileURLToPath(import.meta.url));
const real = process.argv.includes("--real");
const dist = (file) => pathToFileURL(join(here, "..", "..", "..", "dist", file)).href;
const client = new Client({ name: "sapgui-e2e", version: "0" });
let host;
if (real) {
  const env = { ...process.env, SAP_SURFACES: "sapgui" };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(here, "..", "..", "..", "dist", "cli.js")], env }));
} else {
  // The built server in this process, on the test host: the shipped functions, with the fake SAP GUI behind them.
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { createServer } = await import(dist("mcp/server.js"));
  const { policyFromEnv } = await import(dist("guard/guard.js"));
  const { sapguiSurface } = await import(dist("surfaces/sapgui/index.js"));
  const { PsHost, powershellExe } = await import(dist("surfaces/sapgui/host.js"));
  // SAPGUI_MCP_FAKE_ENGINE=once: SAP GUI's engine answers the host's first GetScriptingEngine call and blocks every
  // later one (a system that makes SAP GUI ask the person each time): every check below needs the host to ask once.
  const env = { ...process.env, SAPGUI_MCP_FAKE_WORLD: join(here, "fixtures", "world.json"), SAPGUI_MCP_FAKE_ENGINE: "once" };
  host = new PsHost(env, { command: powershellExe(env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(here, "fake-host.ps1")] });
  // SAP_WRITE=off, set here and not read from the environment: the checks below include off's refusals (Save, "Yes"
  // on the save popup, a button not known to be safe), which the default (on) lets through.
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [sapguiSurface(env, { transport: host })] });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
}

let failed = 0;
async function call(name, args = {}) {
  const t = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.map((c) => (c.type === "text" ? c.text : `<${c.type} ${c.mimeType} ${c.data.length} base64 chars>`)).join("\n");
  return { text, error: !!r.isError, ms: Date.now() - t };
}
function check(what, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `  ${detail}` : ""}`);
}
const act = (action, session) => call("sap_act", { action, ...(session ? { session } : {}) });

const sessions = await call("sap_sessions");
console.log(sessions.text);
check("sap_sessions lists sessions", !sessions.error && /sapgui/.test(sessions.text), `${sessions.ms} ms (host start included)`);

if (real) {
  const look = await call("sap_look");
  console.log(look.text);
  check("sap_look", !look.error && look.text.startsWith("TRANSACTION"), `${look.ms} ms`);
  const again = await call("sap_look", { full: true });
  check("sap_look full, host warm", !again.error, `${again.ms} ms, ${again.text.length} chars`);
  if (process.env.E2E_FULL_OUT) writeFileSync(process.env.E2E_FULL_OUT, `${again.text}\n`);
  const shot = await call("sap_screenshot");
  check("sap_screenshot", !shot.error && shot.text.includes("image/png"), `${shot.ms} ms ${shot.text}`);
} else {
  check("the user's session is first and active", /^1\. \* sapgui\s+DEM \(100\) TESTER\s+VA03/.test(sessions.text));
  check("where names the connection and session", sessions.text.includes("[SAP GUI DEM demo system, session 2]  id=sapgui:/app/con[0]/ses[1]"));

  let r = await call("sap_look");
  check("sap_look, compact", r.text.includes("row 1: Item=20; Material=M-02; Order Quantity=1; Rej [x]"), `${r.ms} ms`);
  r = await call("sap_look", { full: true });
  check("sap_look, full", r.text.includes("tblSAPMV45ATCTRL_U_ERF_AUFTRAG/txtVBAP-POSNR[0,0]  field   = \"10\"  (read-only)"), `${r.ms} ms`);
  check("sap_look, full: the open tab is marked", r.text.includes("tabpT\\01  tab  Sales (selected)\nwnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02  tab  Item overview\n"));
  // Row 48 is out of view and reads as a stand-in until the grid has shown it (fake-sapgui.wsc): the first read
  // already has its cells, and leaves the grid where it was.
  r = await call("sap_look", { session: "VA05" });
  check("a grid's rows out of view are read as SAP shows them", r.text.includes("row 48: 4748 | 01.02.2005 | 4900.00") && !r.text.includes("0000000049"), r.text.split("\n").find((l) => l.includes("row 48")));
  r = await act({ do: "scroll", id: "cntlGRID1/shell", to: "first" }, "VA05");
  check("the read leaves the grid at the row it showed", r.text.split("\n")[0].includes("already there"), r.text.split("\n")[0]);
  // ses[8]: a grid held by an error in the status bar does not move (fake-sapgui.wsc, "held"). The read tries once
  // (the fake says in the status bar how often it held the grid back) and reads every row as it is.
  r = await call("sap_look", { session: "sapgui:/app/con[0]/ses[8]" });
  check("a held grid is read whole, after one try", r.text.includes("row 0: 1 | Line 1") && r.text.includes("row 29: 30 | Line 30") && r.text.includes("fake: held 1x:"), r.text.split("\n").find((l) => l.includes("status")));
  // Past the 300 ms a read may serve a look again with nothing sent since (surfaces/sapgui/reader.ts SAME_MS): a read of its own.
  await new Promise((done) => setTimeout(done, 400));
  r = await call("sap_look", { session: "sapgui:/app/con[0]/ses[8]" });
  check("a held grid costs one try per read", r.text.includes("row 0: 1 | Line 1") && r.text.includes("fake: held 2x:"), r.text.split("\n").find((l) => l.includes("status")));
  // ses[9]: the grid's scroll opens a popup (fake-sapgui.wsc, "opens"). The first read already shows it as the active
  // window, so the guard judges the next action on the popup it goes to.
  const sc = await host.request("screen", { session: "/app/con[0]/ses[9]" }, 60_000);
  check("a popup opened by a grid read's scroll is read, as the active window", sc.activeWindow === "wnd[1]" && sc.windows.some((w) => w.id === "wnd[1]" && w.title === "Save Data"), `${sc.activeWindow} ${sc.windows.map((w) => w.id).join(",")}`);
  r = await act({ do: "key", key: 0 }, "sapgui:/app/con[0]/ses[9]");
  check("Enter on that popup is refused", r.error && r.text.startsWith("Refused:") && r.text.includes("Save Data"), r.text.split("\n")[0]);
  const times = [];
  for (let i = 0; i < 5; i++) times.push((await call("sap_look", { session: "VA05" })).ms);
  check("sap_look, host warm (ALV list, 50 rows)", true, `${times.join(", ")} ms`);

  r = await act({ do: "set", id: "ctxtVBAK-AUART", value: "RE" }, "sapgui:/app/con[0]/ses[0]");
  check("set a field", r.text.includes('ctxtVBAK-AUART  field  Order Type = "RE"  (edit)'), `${r.ms} ms`);
  check("a required field says so", r.text.includes('ctxtVBAK-AUART  field  Order Type = "RE"  (edit)  required'));
  r = await act({ do: "press", id: "tbar[0]/btn[0]" }, "sapgui:/app/con[0]/ses[0]");
  check("press a button", r.text.includes("status  S: fake: Press wnd[0]/tbar[0]/btn[0]"));
  // The next call's action is judged on the read that ended this one (surfaces/sapgui/reader.ts recall), and the read right
  // before it finds that very screen: one whole read before the action, not two (a focus stays in SAP GUI, so the
  // answer reads nothing more). Through the shipped host: two reads of an unchanged screen are the same, fact for
  // fact, as it writes them. The call comes a model's turn later, past the 300 ms a read may serve a look again
  // (SAME_MS): a judge that reads the screen itself, or two reads that differ, show as two reads here.
  await new Promise((done) => setTimeout(done, 400));
  r = await act({ do: "focus", id: "ctxtVBAK-AUART", timing: true }, "sapgui:/app/con[0]/ses[0]");
  check("an action judged on the read before it: one screen read before it", !r.error && /host: [^)]*\bscreen 1× /.test(r.text), /\(timing:[^)]*\)/.exec(r.text)?.[0] ?? r.text.split("\n")[0]);
  // SAP-24: a field's F1 help goes through the shipped host (SetFocus, then SendVKey 1). The fake opens no help window: said, with its trace.
  r = await call("sap_look", { session: "sapgui:/app/con[0]/ses[0]", id: "help:ctxtVBAK-AUART" });
  check("help: the cursor on the field, then F1, through the host", !r.error && r.text.includes("showed no help window in this session") && r.text.includes("SendVKey 1") && r.text.includes("focus wnd[0]/usr/ctxtVBAK-AUART"), r.text.split("\n")[0]);
  // Where SAP GUI shows F1 help with SAP's default setting (the Performance Assistant, outside the session): its windows
  // are read with Windows' calls through the shipped host (Amodal-Api compiles); the fake's process has none to close.
  const outside = await host.request("outside", { session: "/app/con[0]/ses[0]" }, 60_000).catch((x) => x);
  check("help: SAP GUI's windows outside the session are read through the host", Array.isArray(outside?.windows) && outside.windows.length === 0 && !outside.error, JSON.stringify(outside?.message ?? outside));
  const shut = await host.request("closeOutside", { session: "/app/con[0]/ses[0]", handle: "0" }, 60_000).catch((x) => x);
  check("help: the host closes no window that is not one of them", shut?.closed === false, JSON.stringify(shut?.message ?? shut));
  r = await act({ do: "press", id: "tbar[1]/btn[8]" }, "sapgui:/app/con[0]/ses[0]");
  check("a button that is not known to be safe is refused", r.error && r.text.startsWith("Refused:"), r.text.split("\n")[0]);
  r = await act({ do: "set", id: "pwdDEMO-SECRET", value: "x" }, "sapgui:/app/con[0]/ses[0]");
  check("a password field is never typed into", r.error && r.text.includes("password"), r.text.split("\n")[0]);
  r = await act({ do: "okcode", value: "/nex" }, "sapgui:/app/con[0]/ses[0]");
  check("/nex is refused", r.error && r.text.includes("closes SAP sessions"), r.text.split("\n")[0]);
  r = await act({ do: "select", id: "tabpT\\02" });
  check("select a tab", r.text.includes("fake: Select wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02"));
  r = await act({ do: "combo", id: "cmbVBAK-LIFSK", key: "Credit limit" });
  check("dropdown by its text", r.text.includes('dropdown  Delivery block = "01"'));
  r = await act({ do: "check", id: "chkVBAK-AUTLF", value: false });
  check("checkbox", r.text.includes("checkbox  [ ] Complete dlv."));
  const tree = "wnd[0]/usr/tabsTAXI_TABSTRIP_HEAD/tabpT\\08/cntlSPLITTER_CONTAINER/shellcont/shell/shellcont[0]/shell";
  r = await act({ do: "tree", id: tree, node: "3", how: "double" }, "sapgui:/app/con[0]/ses[2]");
  check("tree double-click", r.text.includes("fake: DoubleClickNode [          3] in"));
  r = await act({ do: "tree", id: tree, node: "4", how: "expand" }, "sapgui:/app/con[0]/ses[2]");
  check("tree expand shows the hidden node", r.text.includes("Hidden under a closed folder  {node 5}"));
  // ses[10]: SPRO's IMG, 40 nodes of which SAP GUI shows 7 (fake-sapgui.wsc: height over node height, less a scrollbar and the header). The view
  // says which are on screen and names an activity's icons by their tooltips; an action on a node off screen sets
  // TopNode to it first (the fake says the top node it had then), one on screen leaves the tree where it is.
  const img = "sapgui:/app/con[0]/ses[10]";
  r = await call("sap_look", { session: img });
  check("an IMG tree says which nodes are on screen", r.text.includes("on screen: {node 0000000000} to {node 0000000006} (an action on any node scrolls to it)"), r.text.split("\n").find((l) => l.includes("  tree  ")));
  check("an IMG activity's icons are named by their tooltips", r.text.includes("Activity 1 [items 1=IMG activity documentation, 2=IMG - Activity]  {node 0000000001}"), r.text.split("\n").find((l) => l.includes("{node 0000000001}")));
  r = await act({ do: "tree", id: "cntlTREE_CONTAINER/shellcont/shell", node: "0000000031", how: "select" }, img);
  check("a node off screen is scrolled to before it is selected", r.text.includes("fake: SelectNode [0000000031] top [0000000031] in"), r.text.split("\n").find((l) => l.includes("status")));
  r = await act({ do: "tree", id: "cntlTREE_CONTAINER/shellcont/shell", node: "0000000032", col: "2" }, img);
  check("an activity's icon, a link, takes ClickLink; on screen, no scroll", r.text.includes("fake: ClickLink [0000000032] 2 top [0000000031] in"), r.text.split("\n").find((l) => l.includes("status")));
  // "select" with a col selects a text item; an item that is a link still takes its one click.
  r = await act({ do: "tree", id: "cntlTREE_CONTAINER/shellcont/shell", node: "0000000033", col: "3", how: "select" }, img);
  check("select with a col selects a text item", r.text.includes("fake: SelectItem [0000000033] 3 in"), r.text.split("\n").find((l) => l.includes("status")));
  r = await act({ do: "tree", id: "cntlTREE_CONTAINER/shellcont/shell", node: "0000000034", col: "1", how: "select" }, img);
  check("select with a col on a link takes ClickLink", r.text.includes("fake: ClickLink [0000000034] 1 top [0000000031] in"), r.text.split("\n").find((l) => l.includes("status")));
  r = await call("sap_look", { session: img });
  check("the view then says the nodes on screen from there", r.text.includes("on screen: {node 0000000031} to {node 0000000037}"), r.text.split("\n").find((l) => l.includes("  tree  ")));
  // An item of a node above the top one has width 0 (off screen): its icons are still named, the hidden column still not.
  check("icons of a node off screen are still named", r.text.includes("Activity 1 [items 1=IMG activity documentation, 2=IMG - Activity]  {node 0000000001}"), r.text.split("\n").find((l) => l.includes("{node 0000000001}")));
  // ses[11]: a view cluster's dialog structure (OVA2, VTLA), which hears a double-click on its text item only
  // (fake-sapgui.wsc "itemOnly"): the node's double-click made no round trip, so the host double-clicks its text.
  const dialog = "sapgui:/app/con[0]/ses[11]";
  r = await act({ do: "tree", id: "shell", node: "3", how: "double" }, dialog);
  check("a dialog structure's node opens by a double-click on its text", r.text.includes("fake: DoubleClickItem [          3] Column1 in"), r.text.split("\n").find((l) => l.includes("status")));
  // A node by its text; the column by its title, as the view shows it.
  r = await act({ do: "tree", id: "shell", node: "Procedures", col: "Dialog Structure", how: "double" }, dialog);
  check("a node by its text, a column by its title", r.text.includes("fake: DoubleClickItem [          2] Column1 in"), r.text.split("\n").find((l) => l.includes("status")));
  r = await act({ do: "tree", id: "shell", node: "Fields", how: "double" }, dialog);
  check("a text two nodes have is refused with their keys", r.error && r.text.includes('"Fields" is the text of 2 nodes (3, 6)'), r.text.split("\n")[0]);
  // A path of texts, without the tree's id (the screen's only tree): each node on it expanded, the last one too.
  r = await act({ do: "tree", path: ["Partner", "Functions"] }, dialog);
  check("a path expands each node down to the last", !r.error && r.text.includes("Fields  {node 6}"), r.text.split("\n").slice(0, 3).join(" / "));
  r = await act({ do: "tree", path: "Partner > Roles" }, dialog);
  check("a path with a text no node has names the nodes there", r.error && r.text.includes('tree path: no node "Roles" under "Partner"; its nodes are "Functions".'), r.text.split("\n")[0]);
  // Two nodes named "Fields": each with its key, and that key as the step takes the node (GitHub #273).
  r = await act({ do: "tree", path: ["Fields"], how: "double" }, dialog);
  check("a path step two nodes fit names their keys", r.error && r.text.includes('"Fields" fits 2 nodes in the tree: key "3", key "6". Write the key of the one meant as this step of "path".'), r.text.split("\n")[0]);
  r = await act({ do: "tree", path: ["6"], how: "double" }, dialog);
  check("the key of the error, as the path's step, names that node", r.text.includes("fake: DoubleClickItem [          6] Column1 in"), r.text.split("\n").find((l) => l.includes("status")));
  // RoundTrips counts the last communication (1 before, 1 after), so it alone cannot say whether SAP heard it.
  r = await act({ do: "tree", id: "shell", node: "1", how: "double" }, dialog);
  check("a node SAP did not hear is double-clicked on its text with RoundTrips as it was", r.text.includes("fake: DoubleClickItem [          1] Column1 in"), r.text.split("\n").find((l) => l.includes("status")));
  // ses[12]: a tree that hears a node's double-click (a round trip that leaves RoundTrips at 1), and one that opens a
  // folder by itself: neither gets a second double-click on an item.
  const heard = "sapgui:/app/con[0]/ses[12]";
  r = await act({ do: "tree", id: "shell", node: "2", how: "double" }, heard);
  check("a node double-click SAP heard is not sent again on its text", r.text.includes("fake: DoubleClickNode [          2] in"), r.text.split("\n").find((l) => l.includes("status")));
  r = await act({ do: "tree", id: "shell", node: "1", how: "double" }, heard);
  check("a folder SAP GUI opened by itself is not double-clicked again", r.text.includes("fake: DoubleClickNode [          1] toggled in"), r.text.split("\n").find((l) => l.includes("status")));
  // The VBS export walks a path as the server does: texts in items only (SPRO), a step that starts a text, and no
  // expand of a leaf. Its own functions, run by cscript on a tree written in VBScript.
  {
    const { exportVbs } = await import(dist("record/export/vbs.js"));
    const script = exportVbs({ format: "sap-gui-test/1", name: "p", recorded: { at: "", surface: "sapgui" }, start: {}, variables: {}, steps: [{ action: { do: "tree", id: "wnd[0]/shellcont/shell", path: "x", how: "expand" } }] });
    const fns = script.slice(script.indexOf("Function NodeAtPath"), script.indexOf("End Function", script.indexOf("Function NodeText")) + "End Function".length);
    const tree = `Class FakeTree
   Public log
   Private k, p, t, f
   Private Sub Class_Initialize
      k = Array(" 1", " 2", " 3", " 4")
      p = Array("", " 1", " 2", " 1")
      t = Array("Sales and Distribution", "Basic Functions", "Log of Incomplete Items", "Billing")
      f = Array(True, True, False, False)
      log = ""
   End Sub
   Private Function At(key)
      For i = 0 To UBound(k)
         If k(i) = key Then At = i
      Next
   End Function
   Public Function GetAllNodeKeys : GetAllNodeKeys = k : End Function
   Public Function GetParent(key) : GetParent = p(At(key)) : End Function
   Public Function GetNodeTextByKey(key) : GetNodeTextByKey = "" : End Function
   Public Function GetColumnNames : GetColumnNames = Array("Column1") : End Function
   Public Function GetItemText(key, c) : GetItemText = t(At(key)) : End Function
   Public Function IsFolder(key) : IsFolder = f(At(key)) : End Function
   Public Function IsFolderExpanded(key) : IsFolderExpanded = False : End Function
   Public Sub expandNode(key) : log = log & "expand[" & key & "]" : End Sub
End Class
Set tree = New FakeTree
WScript.Echo "found[" & NodeAtPath(tree, "Sales and Distribution > Basic > Log of Incomplete", True) & "] " & tree.log
On Error Resume Next
NodeAtPath tree, "Sales and Distribution > i", False
WScript.Echo "two: " & Err.Description
Err.Clear
WScript.Echo "key[" & NodeAtPath(tree, "3", False) & "][" & NodeAtPath(tree, "Sales and Distribution > 4", False) & "]"
`;
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { spawnSync } = await import("node:child_process");
    const file = join(mkdtempSync(join(tmpdir(), "nodeatpath-")), "walk.vbs");
    writeFileSync(file, `${fns}\n${tree}`);
    const out = spawnSync("cscript", ["//nologo", file], { encoding: "utf8" });
    const said = `${out.stdout}${out.stderr}`.trim();
    check("the VBS export finds a path by item texts and a step's start, and expands no leaf", said.startsWith("found[ 3] expand[ 1]expand[ 2]\n") || said.startsWith("found[ 3] expand[ 1]expand[ 2]\r\n"), said);
    check("the VBS export takes a node's key as a step", said.includes("key[ 3][ 4]"), said);
    check("the VBS export refuses a step two nodes fit", /two: no single tree node "i" on the path/.test(said), said);
  }
  r = await act({ do: "grid", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", row: 2, col: "VBELN", how: "double" }, "VA05");
  check("grid double-click", r.text.includes("fake: DoubleClickCurrentCell 2,VBELN in"));
  // A column with no row is selected (for the grid's Total, Sort and Filter): the shipped host calls SelectColumn.
  r = await act({ do: "grid", id: "cntlGRID1/shell", col: "NETWR", how: "select" }, "VA05");
  check("grid column selected", !r.error && r.text.includes("selected column NETWR") && r.text.includes("fake: SelectColumn NETWR in"), r.text.split("\n").slice(0, 3).join(" / "));
  check("one column selected: the answer does not list the selection", !r.text.includes("selected now:"), r.text.split("\n")[0]);
  // SelectColumn adds to the columns selected: the host reads SelectedColumns back, and the answer lists them with
  // the call that clears the selection.
  r = await act({ do: "grid", id: "cntlGRID1/shell", col: "VBELN", how: "select" }, "VA05");
  check(
    "a second column: the answer lists both, and the call that clears the selection",
    !r.error && r.text.includes('selected column VBELN of cntlGRID1/shell (selected now: NETWR, VBELN; {"do":"select","id":"cntlGRID1/shell","row":0,"value":false} clears the selection)'),
    r.text.split("\n").slice(0, 3).join(" / "),
  );
  // The grid's line says the columns selected and what SAP GUI says of each column (SAP-248): the shipped host asks it.
  r = await call("sap_look", { session: "VA05" });
  check(
    "the grid's line says the columns selected, sorted, totalled and filtered",
    !r.error && r.text.includes("; selected columns: NETWR, VBELN; VBELN filtered, AUDAT sorted ascending, NETWR totalled; columns: "),
    r.text.split("\n").find((l) => l.includes("  grid  ")),
  );
  // That call, with the grid scrolled away from row 0: ClearSelection, and the grid stays where it stands.
  await act({ do: "scroll", id: "cntlGRID1/shell", to: 30 }, "VA05");
  r = await act({ do: "select", id: "cntlGRID1/shell", row: 0, value: false }, "VA05");
  check("the grid's selection cleared, without a scroll", !r.error && r.text.includes("cleared the selection of") && r.text.includes("(all rows and columns)") && r.text.includes("fake: ClearSelection at 30 in"), r.text.split("\n").slice(0, 3).join(" / "));
  r = await act({ do: "grid", id: "cntlGRID1/shell", col: "VBELN", how: "select" }, "VA05");
  check("after it, a column is selected alone", !r.error && r.text.includes("selected column VBELN") && !r.text.includes("selected now:"), r.text.split("\n").slice(0, 3).join(" / "));
  await act({ do: "scroll", id: "cntlGRID1/shell", to: "first" }, "VA05");
  // The host reads a grid of up to 120 rows whole: the 52 rows were in the view before the scroll too. The answer
  // starts with the scroll's note (rows 30 to 49), not with the NUMBERS line.
  r = await act({ do: "scroll", id: "cntlGRID1/shell", to: 30 }, "VA05");
  check("scroll a grid to a row", (r.text.split("\n")[0] ?? "").includes("rows 30 to 49 of 52"), r.text.split("\n")[0]);
  r = await act({ do: "grid", id: "cntlGRID1/shell", row: 99, col: "VBELN" }, "VA05");
  check("a row the grid does not have is named as missing", r.error && r.text.includes("the grid has 52 rows"), r.text.split("\n")[0]);
  r = await act({ do: "combo", id: "cmbVBAK-LIFSK" });
  check("a dropdown lists its entries without a key", r.text.includes("has 3 entries") && r.text.includes("02:Political reasons"), r.text.split("\n")[0]);
  r = await call("sap_look", { id: "cntlGRID1/shell", rows: "40-51", session: "VA05" });
  check("a range of rows", r.text.includes("row 40:") && r.text.includes("row 51:") && !r.text.includes("row 39:"), r.text.split("\n").at(-1));
  r = await act({ do: "f4", id: "ctxtVBAK-AUART" }, "sapgui:/app/con[0]/ses[0]");
  check("F4 on a field", r.text.includes("fake: SendVKey 4 on wnd[0] focus wnd[0]/usr/ctxtVBAK-AUART"), r.text.split("\n")[0]);
  // ses[5] has the value help open (wnd[1]): a field of wnd[0] behind it is refused, and nothing is sent.
  r = await act({ do: "f4", id: "ctxtVBAK-AUART" }, "sapgui:/app/con[0]/ses[5]");
  check("F4 on a field behind a popup is refused", r.error && r.text.includes("is behind a popup") && r.text.includes("wnd[1]"), r.text.split("\n")[0]);
  r = await act({ do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" }, "sapgui:/app/con[0]/ses[5]");
  check("pick in the value help", r.text.includes("fake: SendVKey 2 on wnd[1] focus wnd[1]/usr/lbl[1,3]"));
  r = await act({ do: "okcode", value: "/nVA05" }, "sapgui:/app/con[0]/ses[0]");
  check("okcode", r.text.includes("fake: SendVKey 0 on wnd[0] okcode /nVA05"));

  for (const action of [{ do: "key", key: 11 }, { do: "okcode", value: "/11" }, { do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, { do: "select", id: "wnd[0]/mbar/menu[0]/menu[1]" }]) {
    r = await act(action, "sapgui:/app/con[0]/ses[0]");
    check(`Save is refused: ${JSON.stringify(action)}`, r.error && r.text.startsWith("Refused:"), r.text.split("\n")[0]);
  }
  r = await act({ do: "press", id: "btnSPOP-OPTION1" }, "sapgui:/app/con[0]/ses[6]");
  check('"Yes" on the save popup is refused', r.error && r.text.includes("on the popup"), r.text.split("\n")[0]);
  r = await call("sap_look", { session: "sapgui:/app/con[0]/ses[0]" });
  check("nothing reached SAP GUI after the refusals", r.text.includes("fake: SendVKey 0 on wnd[0] okcode /nVA05"));
  r = await act({ do: "press", id: "btnNOPE" });
  check("a control that is not on the screen is named as missing", r.error && r.text.includes("No control"), r.text.split("\n")[0]);
  r = await call("sap_screenshot");
  check("sap_screenshot", !r.error && r.text.includes("image/png"), r.text);
  // The ids beside a picture are this session's, short, also when the host's last request was another session's.
  const listed = (await host.request("sessions", {}, 60_000)).connections.flatMap((c) => c.sessions.map((x) => x.id));
  const [one, two] = listed;
  await host.request("screen", { session: two }, 60_000);
  const shotMask = (await host.request("screenshot", { session: one, mask: "all" }, 60_000)).mask;
  const pictured = shotMask.controls.map((c) => c.id);
  check("a screenshot after another session's read: short ids", !!two && one !== two && pictured.length > 0 && pictured.every((id) => id.startsWith("wnd[")), `${pictured.length} controls, ${pictured[0]}`);
  // The user area, which boxes are clipped to (surfaces/sapgui/mask.ts), is sent only when each part of the window has a place.
  // The fake gives none, so a field's box stays where SAP GUI says. Where it is sent: test/surfaces/sapgui/screenshot-host.test.ts.
  check("a screenshot names no user area SAP GUI gave no place for", shotMask.window.user === undefined && shotMask.window.bars === undefined, JSON.stringify(shotMask.window));

  // ses[13]: an ALV list with the Details popup in front. SAP GUI has F12 off there and refuses the key (fake-sapgui.wsc
  // "keysOff"); its Close window button closes it ("closes"). SAP-47 O: an agent's Escape is refused and the popup
  // stays (the fake's error text does not reach PowerShell: SAP GUI's words are held in key-off-popup.test.ts); a
  // replay that starts on it closes it with Close window, writes off, and runs.
  const details = "sapgui:/app/con[0]/ses[13]";
  r = await act({ do: "key", key: "Escape" }, details);
  const still = await call("sap_look", { session: details });
  check("Escape on a popup with F12 off is refused by SAP GUI, and the popup stays", r.error && r.text.startsWith("SAP GUI refused") && still.text.includes('WINDOW wnd[1]  "Details"'), r.text.split("\n")[0]);
  {
    const { replay } = await import(dist("record/replay.js"));
    const { FORMAT, parseTest } = await import(dist("view/format.js"));
    const { policyFromEnv } = await import(dist("guard/guard.js"));
    const { sapguiSurface } = await import(dist("surfaces/sapgui/index.js"));
    const d = await sapguiSurface({}, { transport: host }).open({ id: details, surface: "sapgui", where: "fake" });
    const recorded = { format: FORMAT, name: "va05", recorded: { at: "2026-12-22T00:00:00.000Z", surface: "sapgui" }, start: { transaction: "ZORDERS" }, variables: {}, steps: [{ action: { do: "okcode", value: "/nZORDERS" } }] };
    const run = await replay(d, policyFromEnv({ SAP_WRITE: "off" }), parseTest(JSON.stringify(recorded)));
    check("a replay started on it closes it with Close window (writes off), then runs", run.passed && run.before?.[0] === 'popup "Details" was open: key 12 is off there: pressed Close window', JSON.stringify({ passed: run.passed, aborted: run.aborted, before: run.before }));
    r = await call("sap_look", { session: details });
    check("the popup is gone, and the step reached SAP GUI", !r.text.includes("WINDOW wnd[1]") && r.text.includes("fake: SendVKey 0 on wnd[0] okcode /nZORDERS"), r.text.split("\n").find((l) => l.includes("status")));
  }

  // SAP GUI's own recorder, for a person recording (host-lib.ps1 record-start, record-stop): the person's steps are
  // lines this test adds to the script the fake wrote. The script holds a password, so what counts is that it is gone.
  {
    const { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { Recorder } = await import(dist("record/recorder.js"));
    const hosts = await import(dist("surfaces/sapgui/host.js"));
    const { sapguiSurface } = await import(dist("surfaces/sapgui/index.js"));
    const dir = mkdtempSync(join(tmpdir(), "sapgui-recorder-"));
    const scripts = join(dir, "scripts");
    mkdirSync(scripts);
    const newHost = () =>
      new hosts.PsHost({ ...process.env, SAPGUI_MCP_FAKE_SCRIPTS: scripts }, { command: hosts.powershellExe(process.env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(here, "fake-host.ps1")] });
    const files = () => readdirSync(scripts).sort();
    const sid = "/app/con[0]/ses[0]";
    const typed = 'session.findById("wnd[0]/tbar[0]/okcd").text = "/nVA03"\r\nsession.findById("wnd[0]").sendVKey 0\r\nsession.findById("wnd[0]/usr/pwdDEMO-SECRET").text = "Synthetic-Pw-1"\r\nsession.findById("wnd[0]").sendVKey 0\r\n';
    // Left by a host that is gone; by this running process, older than its file; and a script of the user's own.
    writeFileSync(join(scripts, "SAPUI999999999XAAAAAAAA.VBS"), typed);
    writeFileSync(join(scripts, `SAPUI${process.pid}XBBBBBBBB.VBS`), typed);
    writeFileSync(join(scripts, "SCRIPT1.VBS"), typed);
    const kept = [`SAPUI${process.pid}XBBBBBBBB.VBS`, "SCRIPT1.VBS"].sort();
    let rec = newHost();
    try {
      await rec.request("ping", {}, 60_000);
      check("recorder: a host that starts deletes the script of a host that is gone, and no other", JSON.stringify(files()) === JSON.stringify(kept), files().join(", "));
      // The recording's host is this one too: the checks below ask it directly. It stays open after stop.
      const surface = sapguiSurface({}, { transport: rec, watchTransport: rec, recordTransport: () => ({ request: (...a) => rec.request(...a), close() {} }) });
      const info = { id: `sapgui:${sid}`, surface: "sapgui", where: "fake" };
      const d = await surface.open(info);
      const recorder = new Recorder({ dir: join(dir, "tests"), auto: false, by: "e2e" });
      const said = await recorder.watch(d, info, "by hand", { busy: () => false });
      const script = files().find((f) => !kept.includes(f)) ?? "";
      check("recorder: SAP GUI's recorder is on, under a name of letters and digits", said.startsWith("Recording a person") && /^SAPUI\d+X[0-9A-F]{8}\.VBS$/.test(script), script);
      const twice = await rec.request("record-start", { session: sid }, 60_000).catch((x) => x);
      check("recorder: a session that records already is refused, saying how to stop it", twice instanceof hosts.HostError && twice.code === "RECORDING" && twice.message.includes("in the client or shell that started it") && twice.message.includes("sap-ui-automation record stop"), String(twice?.message));
      const acted = await rec.request("act", { session: sid, action: { do: "key", key: 0 } }, 60_000).catch((x) => x);
      check("recorder: no action of the server while it records", acted instanceof hosts.HostError && acted.code === "RECORDING", String(acted?.message));
      appendFileSync(join(scripts, script), typed);
      const { test, text } = await recorder.stop();
      check("recorder: the script became the steps", JSON.stringify(test.steps.map((s) => s.action?.do)) === '["okcode","key"]' && /pwdDEMO-SECRET/.test(test.steps[1]?.note ?? ""), JSON.stringify(test.steps.map((s) => s.action)));
      check("recorder: the script is deleted, the password nowhere", !existsSync(join(scripts, script)) && !JSON.stringify(test).includes("Synthetic-Pw-1") && !text.includes("Synthetic-Pw-1"));
      const again = await rec.request("act", { session: sid, action: { do: "key", key: 0 } }, 60_000);
      check("recorder: actions run again after stop", again.done === true);

      // The host is killed while it records: the next one deletes the script and says the recording is lost.
      const { file } = await rec.request("record-start", { session: sid }, 60_000);
      appendFileSync(join(scripts, file), typed);
      // An idle host does not keep this process alive (PsHost idle): it must, until its end is seen.
      const dying = rec.child;
      dying.ref();
      const died = new Promise((r) => dying.once("exit", r));
      dying.kill();
      await died;
      check("recorder: a killed host leaves its script", existsSync(join(scripts, file)));
      rec.close();
      rec = newHost();
      const lost = await rec.request("record-stop", { session: sid, file }, 60_000);
      check("recorder: the next host says lost, and the script is gone", lost.lost === true && lost.vbs === undefined && !existsSync(join(scripts, file)));
      const bad = await rec.request("record-stop", { session: sid, file: "..\\scripts\\SCRIPT1.VBS" }, 60_000).catch((x) => x);
      check("recorder: only this server's scripts are ever read or deleted", bad instanceof hosts.HostError && existsSync(join(scripts, "SCRIPT1.VBS")));

      // The server ends while it records.
      const last = await rec.request("record-start", { session: sid }, 60_000);
      const there = existsSync(join(scripts, last.file));
      await rec.close(10_000);
      check("recorder: a host that ends deletes its script", there && !existsSync(join(scripts, last.file)) && JSON.stringify(files()) === JSON.stringify(kept), files().join(", "));

      // SAP GUI records the session for another process (a script of this package's: the CLI's record start --person,
      // another client's sap_record watch), or for the person (Alt+F12): this host started neither, and sends no step
      // there. Which process holds it the host cannot tell: the answer sends the agent to the one that started it.
      for (const [file, says] of [[`SAPUI${process.pid}XCCCCCCCC.VBS`, "in the client or shell that started it"], ["SCRIPT2.VBS", "Alt+F12"]]) {
        const other = new hosts.PsHost(
          { ...process.env, SAPGUI_MCP_FAKE_SCRIPTS: scripts, SAPGUI_MCP_FAKE_RECORDING: file },
          { command: hosts.powershellExe(process.env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(here, "fake-host.ps1")] },
        );
        try {
          const acted = await other.request("act", { session: sid, action: { do: "key", key: 0 } }, 60_000).catch((x) => x);
          check(`recorder: no action where another process records (${file})`, acted instanceof hosts.HostError && acted.code === "RECORDING" && acted.message.includes(says), String(acted?.message));
          const started = await other.request("record-start", { session: sid }, 60_000).catch((x) => x);
          check(`recorder: no second recording there, and the answer says how to stop the first (${file})`, started instanceof hosts.HostError && started.code === "RECORDING" && started.message.includes(says), String(started?.message));
          const elsewhere = await other.request("act", { session: "/app/con[0]/ses[2]", action: { do: "key", key: 0 } }, 60_000).catch((x) => x);
          check(`recorder: another session still acts (${file})`, elsewhere?.done === true, String(elsewhere?.message ?? ""));
        } finally {
          await other.close();
        }
      }
    } finally {
      await rec.close();
    }
  }

  // The shipped host's reads on threads of their own (Start-Read, End-Read, Read-Places, Get-Session), each thread
  // binding a fake of its own: a session stopped in the ABAP Debugger answers nothing, the new debugger's session
  // says where it stopped, the classic debugger answers in the debugged session's own window.
  const hosts = await import(dist("surfaces/sapgui/host.js"));
  const HostError = hosts.HostError;
  const threads = new hosts.PsHost(
    { ...process.env, SAPGUI_MCP_FAKE_THREADS: "1", SAPGUI_MCP_FAKE_WORLD: join(here, "fixtures", "debugger-world.json") },
    { command: hosts.powershellExe(process.env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(here, "fake-host.ps1")] },
  );
  try {
    // The first reads start the threads' runspaces, which may take longer than a read's limit (1.5 s): read again.
    let facts;
    const t0 = Date.now();
    for (let i = 0; i < 8; i++) {
      facts = await threads.request("sessions", {}, 60_000);
      if ((facts.connections[0]?.sessions ?? []).length >= 2) break;
      await new Promise((res) => setTimeout(res, 1000));
    }
    const con = facts.connections[0] ?? { sessions: [] };
    const byId = (id) => con.sessions.find((x) => x.id === id);
    console.log(JSON.stringify(facts));
    check("threads: the stopped session is listed as not answering", con.stopped?.length === 1 && !byId("/app/con[0]/ses[0]"), `${Date.now() - t0} ms`);
    check("threads: the active session is read on a thread", facts.active === "/app/con[0]/ses[1]");
    const d = byId("/app/con[0]/ses[1]")?.debugger;
    check("threads: the new debugger names the session it debugs, that it is exclusive and where it stopped", d?.session === 1 && d.exclusive === true && d.program === "SAPMV45A" && d.screen === "0102" && d.line === "19" && d.event === "PAI", JSON.stringify(d));
    const c = byId("/app/con[0]/ses[2]")?.debugger;
    check("threads: the classic debugger's place, line from its first row and arrow", c?.classic === true && c.program === "SAPMV45A" && c.include === "MV45AI0V_VBAK-VBELN_ERM" && c.line === "16" && c.event === "MODULE (PAI) VBAK-VBELN_ERM", JSON.stringify(c));
    const e = await threads.request("info", { session: "/app/con[0]/ses[0]" }, 60_000).catch((x) => x);
    check("threads: a call to the stopped session says which debugger holds it", e instanceof HostError && e.code === "STOPPED" && e.message.startsWith("/app/con[0]/ses[1]|2|SAPMV45A screen 0102, line 19"), String(e?.message ?? e));
    const info = await threads.request("info", { session: "/app/con[0]/ses[2]" }, 60_000);
    check("threads: a session that answers is reached by its id", info.program === "SAPMSSY3");
    const sc = await threads.request("screen", { session: "/app/con[0]/ses[2]" }, 60_000);
    const all = sc.windows.flatMap((w) => w.controls);
    check("the classic debugger's screen: the arrow and an untouched value field", all.some((x) => x.id.endsWith("txtABDBG-ACTUAL[1,0]") && x.icon === "B_ARRI") && all.some((x) => x.id.endsWith("txtABDBG-V1VALUE") && x.modified === false));
    const bound = await threads.request("doctor-engine", {}, 60_000);
    check("threads: each binds a fake of its own here, and the host says so", bound.share?.via === "bind" && bound.share?.why === "switched off", JSON.stringify(bound.share));
  } finally {
    threads.close();
  }

  // SAP GUI's engine, asked for once per host (host-lib.ps1 Get-Engine): a system with
  // sapgui/user_scripting_force_notification makes SAP GUI ask the person on each GetScriptingEngine call.
  const engine = await host.request("doctor-engine", {}, 60_000);
  check("engine: the host asked SAP GUI for its engine once, for every check above", engine.share?.asks === 1 && engine.share?.via === "none", JSON.stringify(engine.share));
  const fakeHost = (extra, options) =>
    new hosts.PsHost({ ...process.env, SAPGUI_MCP_FAKE_WORLD: join(here, "fixtures", "world.json"), ...extra }, { command: hosts.powershellExe(process.env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(here, "fake-host.ps1")] }, options);
  // Where PowerShell may not compile C#, every screen is read as with it (host-lib.ps1 SapUiCom), and the host says why.
  {
    const fast = fakeHost({});
    const plain = fakeHost({ SAPGUI_MCP_FAKE_COMPILE: "refused" });
    try {
      const both = async (op, params) => (await Promise.all([fast, plain].map((h) => h.request(op, params, 60_000)))).map((x) => JSON.stringify(x));
      const [all] = await both("sessions");
      const differ = [];
      const ids = JSON.parse(all).connections.flatMap((c) => c.sessions.map((x) => x.id));
      for (const session of ids) {
        const [a, b] = await both("screen", { session });
        if (a !== b) differ.push(session);
      }
      check("no C#: every session's screen is read the same", ids.length > 5 && !differ.length, `${ids.length} sessions ${differ.join(" ")}`);
      const [yes, no] = await both("doctor-local");
      check("no C#: the host says why, for doctor", JSON.parse(yes).boxReader === undefined && /does not let PowerShell compile/.test(JSON.parse(no).boxReader ?? ""), JSON.parse(no).boxReader);
    } finally {
      fast.close();
      plain.close();
    }
  }
  // The read threads take the engine from COM's Global Interface Table: none asks SAP GUI again. The fake lives in
  // the host's thread, so this world has no session that answers no call (the debugger world, none stopped).
  {
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const world = JSON.parse(readFileSync(join(here, "fixtures", "debugger-world.json"), "utf8"));
    for (const c of world.connections) for (const x of c.sessions) delete x.stopped;
    const file = join(mkdtempSync(join(tmpdir(), "git-world-")), "world.json");
    writeFileSync(file, JSON.stringify(world));
    const git = fakeHost({ SAPGUI_MCP_FAKE_THREADS: "git", SAPGUI_MCP_FAKE_WORLD: file, SAPGUI_MCP_FAKE_ENGINE: "once" });
    try {
      let facts;
      for (let i = 0; i < 8; i++) {
        facts = await git.request("sessions", {}, 60_000);
        if ((facts.connections[0]?.sessions ?? []).filter((x) => x.debugger).length >= 2) break;
        await new Promise((res) => setTimeout(res, 1000));
      }
      const read = facts.connections[0]?.sessions ?? [];
      const d = read.find((x) => x.id === "/app/con[0]/ses[1]")?.debugger;
      check("git: the threads read the sessions with the engine from the Global Interface Table", read.length === 3 && d?.program === "SAPMV45A" && d.line === "19", JSON.stringify(read.map((x) => [x.id, x.debugger?.program])));
      const shared = await git.request("doctor-engine", {}, 60_000);
      check("git: SAP GUI was asked for its engine once, by the host's thread", shared.share?.via === "git" && shared.share?.asks === 1, JSON.stringify(shared.share));
    } finally {
      git.close();
    }
  }
  // A table that hands the engine to no thread is found when the engine is shared, not on a read: the threads ask SAP
  // GUI themselves, as before, and the host says why.
  {
    const broken = fakeHost({ SAPGUI_MCP_FAKE_THREADS: "git", SAPGUI_MCP_FAKE_GIT: "broken" });
    try {
      const facts = await broken.request("sessions", {}, 60_000).catch((x) => x);
      const e = await broken.request("doctor-engine", {}, 60_000);
      check("git: a table that fails a thread is found at once; the threads bind", !(facts instanceof Error) && e.share?.via === "bind" && /the table gave this thread nothing/.test(e.share?.why ?? ""), JSON.stringify(e.share));
    } finally {
      broken.close();
    }
  }
  // An engine that stops answering (SAP Logon closed and started again) is asked for again, once.
  {
    const again = fakeHost({ SAPGUI_MCP_FAKE_ENGINE: "restart" });
    try {
      await again.request("sessions", {}, 60_000);
      const second = await again.request("sessions", {}, 60_000).catch((x) => x);
      const e = await again.request("doctor-engine", {}, 60_000);
      check("engine: a stale one is asked for again", !(second instanceof Error) && e.share?.asks === 2, `${second?.message ?? "ok"} ${JSON.stringify(e.share)}`);
    } finally {
      again.close();
    }
  }
  // Scripting switched off in SAP GUI's options while the host keeps the engine: the next request is refused, as a new
  // ask would be. (CI only: it writes SAP GUI's setting UserScripting for this Windows user, and puts it back.)
  if (process.env.CI) {
    const { execFileSync } = await import("node:child_process");
    const key = "HKCU\\Software\\SAP\\SAPGUI Front\\SAP Frontend Server\\Security";
    let had;
    try {
      had = /REG_DWORD\s+0x([0-9a-f]+)/i.exec(execFileSync("reg", ["query", key, "/v", "UserScripting"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))?.[1];
    } catch {}
    const kept = fakeHost({});
    try {
      await kept.request("sessions", {}, 60_000);
      execFileSync("reg", ["add", key, "/v", "UserScripting", "/t", "REG_DWORD", "/d", "0", "/f"], { stdio: "ignore" });
      const off = await kept.request("sessions", {}, 60_000).catch((x) => x);
      check("engine: scripting switched off in SAP GUI's options drops the kept engine", off instanceof hosts.HostError && off.code === "NO_ENGINE", String(off?.message ?? "answered"));
    } finally {
      kept.close();
      if (had !== undefined) execFileSync("reg", ["add", key, "/v", "UserScripting", "/t", "REG_DWORD", "/d", String(Number.parseInt(had, 16)), "/f"], { stdio: "ignore" });
      else execFileSync("reg", ["delete", key, "/v", "UserScripting", "/f"], { stdio: "ignore" });
    }
  }
  // SAP GUI asks the person before it gives its engine, and nobody answers: the host is stopped, then the timeout names
  // the dialog box, read with Windows' calls (ps/boxes.ps1; here on the fake's wscript.exe, where the box is), and
  // offers no screenshot.
  {
    const { execFileSync } = await import("node:child_process");
    const wscripts = () =>
      execFileSync("tasklist", ["/FI", "IMAGENAME eq wscript.exe", "/FO", "CSV", "/NH"], { encoding: "utf8" })
        .split(/\r?\n/)
        .map((l) => Number(/^"wscript\.exe","(\d+)"/i.exec(l)?.[1]))
        .filter((n) => n > 0);
    const before = new Set(wscripts());
    const mine = () => wscripts().filter((n) => !before.has(n));
    const asks = fakeHost({ SAPGUI_MCP_FAKE_ENGINE: "asks" }, { boxes: (signal) => hosts.sapGuiBoxes(process.env, mine(), signal) });
    try {
      const t0 = Date.now();
      const e = await asks.request("sessions", {}, 10_000).catch((x) => x);
      const said = String(e?.message ?? e);
      check(
        "timeout: the host stopped, names the dialog box SAP GUI shows, and says it looks like the scripting notice",
        e instanceof hosts.HostTimeout && e.notice && said.includes('It shows a dialog box "SAP GUI Scripting (fake)" (Allow scripting access to this connection? (fake))') && said.includes("looks like SAP GUI's scripting notice") && !said.includes("sap_screenshot"),
        `${Date.now() - t0} ms: ${said}`,
      );
    } finally {
      asks.close();
      for (const pid of mine()) execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "ignore" });
    }
  }
}
await client.close();
host?.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
