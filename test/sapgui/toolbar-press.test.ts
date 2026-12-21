/**
 * A press or a click on a control's toolbar with the button named in "button", "value" or "key" (SAP-124; field tests
 * 2026-12-12 and 12-14: {"do":"press","id":"shell","button":"btnSEARCH"}, {"do":"click","id":"shellcont[5]/shell",
 * "value":"btnF4"}, {"do":"press","id":"shell","key":"Cancel"}). Refused as "not on the screen" before: the toolbar has
 * no control of its own. Now it runs as {"do":"toolbar"} and is judged as that button: a button that writes stays
 * refused with writes off. Synthetic screens, fakes only; no SAP data.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/core/action.js";
import { compact } from "../../src/core/compact.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { namedToolbarButton, ratedAgain, toolbarLines, toolbarPress } from "../../src/core/toolbars.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { assess as sapguiAssess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { fullView } from "../../src/sapgui/format.js";
import { resolveStrict } from "../../src/sapgui/resolve.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { FORMAT, type SapTest } from "../../src/record/format.js";
import { replay } from "../../src/record/replay.js";
import { connect } from "../../src/sdk/index.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const scopeWas = process.env.SAP_TEST_OPEN_LOCK_SCOPE;
beforeAll(() => {
  process.env.SAP_TEST_OPEN_LOCK_SCOPE = `${import.meta.path}:${process.pid}`;
});
afterAll(() => {
  if (scopeWas === undefined) delete process.env.SAP_TEST_OPEN_LOCK_SCOPE;
  else process.env.SAP_TEST_OPEN_LOCK_SCOPE = scopeWas;
});

const off = policyFromEnv({ SAP_WRITE: "off" });

// Web GUI, in the reader's full format: a value help popup whose toolbar is Find and Cancel.
const VALUE_HELP = [
  "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Synthetic Users"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  'wnd[0]/usr/ctxtZUSER-LOW  field  User = ""  (edit)  (f4)',
  'WINDOW wnd[1]  "User Name (1)"',
  "wnd[1]/shell/critcol  tab  A: Users (selected)",
  'wnd[1]/shell/critcol/crit1800  field  User = ""  (edit)',
  "wnd[1]/shell/btnSEARCH  button  Find",
  "wnd[1]/shell/tbar/btnCLOSE  button  Cancel",
].join("\n");

// Web GUI: a tree's own toolbar (Refresh, Search, Create, Delete) and a lone Value Help toolbar.
const TREE = [
  "TRANSACTION ZT02  PROGRAM ZPROG2  SCREEN 100  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Synthetic Connections"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
  "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell/btnUPDATE  button  Refresh",
  "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell/btnSEARCH  button  Search",
  "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell/btnCREATE  button  Create",
  "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell/btnDELETE  button  Delete",
  "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell[1]  tree  2 nodes shown; columns: Connections | Type",
  "  [+] Group A | 3  {node 1}",
  "  [+] Group B | I  {node 2}",
  "wnd[0]/usr/shellcont[5]/shell/btnF4  button  Value Help",
].join("\n");

const BAR = "cntlZAREA/shellcont[1]/shell";

describe("toolbarPress: the press as the toolbar action it means", () => {
  test("the compact view's toolbar lines and their buttons", () => {
    expect(toolbarLines(compact(TREE)).map((t) => [t.id, t.buttons.map((b) => b.id).join(" ")])).toEqual([
      ["tbar[0]", "btn[3] btn[15]"],
      [BAR, "btnUPDATE btnSEARCH btnCREATE btnDELETE"],
      ["shellcont[5]/shell", "btnF4"],
    ]);
  });

  test("the three shapes of the field tests: button, value, key", () => {
    const vh = compact(VALUE_HELP);
    expect(toolbarPress(normalizeAction({ do: "press", id: "shell", button: "btnSEARCH" }), vh)).toEqual({ do: "toolbar", id: "shell", button: "btnSEARCH" });
    expect(toolbarPress(normalizeAction({ do: "press", id: "shell", key: "Cancel" }), vh)).toEqual({ do: "toolbar", id: "shell", button: "btnCLOSE" });
    expect(toolbarPress(normalizeAction({ do: "click", id: "shellcont[5]/shell", value: "btnF4" }), compact(TREE))).toEqual({ do: "toolbar", id: "shellcont[5]/shell", button: "btnF4" });
  });

  test("a button by its id, its code without btn, its text in any case; a full id of the toolbar", () => {
    const v = compact(TREE);
    for (const button of ["btnSEARCH", "SEARCH", "Search", "search"]) expect([button, toolbarPress({ do: "press", id: BAR, button }, v)]).toEqual([button, { do: "toolbar", id: BAR, button: "btnSEARCH" }]);
    const full = "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell";
    expect(toolbarPress({ do: "press", id: full, button: "Create" }, v)).toEqual({ do: "toolbar", id: full, button: "btnCREATE" });
    // A menu entry in "value" goes with the button named in "button".
    expect(toolbarPress({ do: "press", id: BAR, button: "Search", value: "x" }, v)).toEqual({ do: "toolbar", id: BAR, button: "btnSEARCH", value: "x" });
  });

  test("a window's toolbar: a press on its button by its own id", () => {
    expect(toolbarPress<Action>({ do: "press", id: "tbar[0]", button: "Back" }, compact(TREE))).toEqual({ do: "press", id: "btn[3]" });
  });

  test("the action's other fields go with the button: a timeout for a button that starts a report", () => {
    const v = compact(TREE);
    expect(normalizeAction({ do: "press", id: BAR, button: "Search", timeout: 600 })).toMatchObject({ timeout: 600 });
    expect(toolbarPress(normalizeAction({ do: "press", id: BAR, button: "Search", timeout: 600 }), v)).toEqual({ do: "toolbar", id: BAR, button: "btnSEARCH", timeout: 600 });
    expect(toolbarPress<Record<string, unknown> & { do: string }>({ do: "click", id: BAR, value: "Search", timeout: 600 }, v)).toEqual({ do: "toolbar", id: BAR, button: "btnSEARCH", timeout: 600 });
    expect(toolbarPress<Action>({ do: "press", id: "tbar[0]", button: "Back", timeout: 300 }, v)).toEqual({ do: "press", id: "btn[3]", timeout: 300 });
  });

  test("a grid and its toolbar under one id: a cell, a row, a value or a key stays on the grid; only \"button\" names a toolbar button", () => {
    const grid = ["TRANSACTION ZT03  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "G"', "shell  grid  1 rows; columns: A=A", "  row 0: x", "shell  toolbar  Details {&DETAIL}, Execute {&EXEC}"].join("\n");
    for (const a of [
      { do: "click", id: "shell", row: 0, col: "A", value: "Details" },
      { do: "press", id: "shell", row: 0, value: "Details" },
      { do: "press", id: "shell", row: 0, button: "Details" },
      { do: "click", id: "shell", value: "Details" },
      { do: "press", id: "shell", key: "Execute" },
    ])
      expect(toolbarPress(a, grid)).toBe(a);
    expect(toolbarPress({ do: "press", id: "shell", button: "Execute", timeout: 600 }, grid)).toEqual({ do: "toolbar", id: "shell", button: "&EXEC", timeout: 600 });
    // A tree node is the tree's, too.
    const tree = ["TRANSACTION ZT03  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "G"', "shell  tree  1 nodes shown", "shell  toolbar  Find {btnFIND}"].join("\n");
    const node = { do: "press", id: "shell", node: "N1", value: "Find" };
    expect(toolbarPress(node, tree)).toBe(node);
  });

  test("the network reader's toolbars (no button ids, read only): the press is left as it is, no wrong answer", async () => {
    const diag = ["TRANSACTION ZT03  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "G"', "cntlA/shell  toolbar  Find | Cancel  (read only)"].join("\n");
    expect(toolbarLines(diag)).toEqual([{ id: "cntlA/shell", window: 0, buttons: [], shared: false }]);
    for (const a of [{ do: "press", id: "cntlA/shell", button: "Find" }, { do: "press", id: "shell", value: "Cancel" }, { do: "press", id: "cntlA/shell" }]) expect(toolbarPress(a, diag)).toBe(a);
    const a = { do: "press", id: "cntlA/shell", button: "Find" };
    expect(await namedToolbarButton(a, { look: async () => diag }, "sapgui")).toBe(a);
  });

  test("left as it is: other verbs, a button's own id, a control that is no toolbar, a grid with its toolbar", () => {
    const v = compact(TREE);
    for (const a of [
      { do: "toolbar", id: BAR, button: "Search" },
      { do: "select", id: BAR, value: "Search" },
      { do: "press", id: `${BAR}/btnSEARCH` },
      { do: "press", id: "btnSEARCH" },
      { do: "press", id: "shell[1]", button: "Search" },
      { do: "press", id: "okcd" },
    ])
      expect(toolbarPress(a, v)).toBe(a);
    const grid = ["TRANSACTION ZT03  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "G"', "shell  grid  1 rows; columns: A=A", "  row 0: x", "shell  toolbar  Details {&DETAIL}"].join("\n");
    const unknown = { do: "press", id: "shell", button: "ZNOPE" };
    expect(toolbarPress(unknown, grid)).toBe(unknown);
    expect(toolbarPress({ do: "press", id: "shell", button: "Details" }, grid)).toEqual({ do: "toolbar", id: "shell", button: "&DETAIL" });
    // "shell" is the tree's handle, not the toolbar "cntlA/shell"'s: the press stays on the tree.
    const tree = ["TRANSACTION ZT03  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "G"', "shell  tree  1 nodes shown", "cntlA/shell  toolbar  Find {btnFIND}"].join("\n");
    for (const a of [{ do: "press", id: "shell", value: "x" }, { do: "press", id: "shell", button: "Find" }]) expect(toolbarPress(a, tree)).toBe(a);
  });

  test("on SAP GUI and Web GUI only: elsewhere \"button\" names a menu entry", async () => {
    const vh = compact(VALUE_HELP);
    const driver = { look: async () => vh };
    const a = { do: "press", id: "shell", button: "btnSEARCH" };
    for (const surface of ["fiori", "webdynpro"]) expect(await namedToolbarButton(a, driver, surface)).toBe(a);
    for (const surface of ["sapgui", "webgui"]) expect(await namedToolbarButton(a, driver, surface)).toEqual({ do: "toolbar", id: "shell", button: "btnSEARCH" });
    // A plain press reads no screen.
    let looks = 0;
    const plain = { do: "press", id: "btn[8]" };
    expect(await namedToolbarButton(plain, { look: async () => (looks++, vh) }, "webgui")).toBe(plain);
    expect(looks).toBe(0);
  });

  test("a button it cannot name: the answer names the toolbar verb and the toolbar's buttons", () => {
    const vh = compact(VALUE_HELP);
    expect(() => toolbarPress({ do: "press", id: "shell", button: "Go" }, vh)).toThrow(
      '"shell" is a toolbar, not a button: "Go" names none of its buttons. Press a button with {"do":"toolbar","id":"shell","button":"<id in braces>"}. Its buttons: Find {btnSEARCH}, Cancel {btnCLOSE}.',
    );
    expect(() => toolbarPress({ do: "press", id: "shell" }, vh)).toThrow("the press names no button");
    const two = ["TRANSACTION ZT03  PROGRAM ZP  SCREEN 1", 'WINDOW wnd[0]  "G"', "shell  toolbar  Find {btnFIND}, Find {btn&FIND}"].join("\n");
    expect(() => toolbarPress({ do: "press", id: "shell", button: "Find" }, two)).toThrow('"Find" fits 2 of its buttons (btnFIND, btn&FIND); name one by its id');
  });
});

/** Web GUI: what the guard decides on the action as the server gives it to the guard (toolbarPress on the compact view). */
function web(full: string, raw: Record<string, unknown>): [string, string, boolean] {
  const a = toolbarPress(normalizeAction(raw), compact(full));
  const r: Assessment = webAssess(a, full, [], { language: "EN" });
  return [a.do, r.risk, decide(off, a, r).run];
}

describe("the guard, both ways: judged as the toolbar button", () => {
  test("Web GUI: Find and Cancel of a value help, a tree's Search, Value Help run with writes off", () => {
    expect(web(VALUE_HELP, { do: "press", id: "shell", button: "btnSEARCH" })).toEqual(["toolbar", "navigate", true]);
    expect(web(VALUE_HELP, { do: "press", id: "shell", key: "Cancel" })).toEqual(["toolbar", "navigate", true]);
    expect(web(TREE, { do: "press", id: BAR, button: "btnSEARCH" })).toEqual(["toolbar", "navigate", true]);
    expect(web(TREE, { do: "click", id: BAR, value: "Search" })).toEqual(["toolbar", "navigate", true]);
    expect(web(TREE, { do: "click", id: "shellcont[5]/shell", value: "btnF4" })).toEqual(["toolbar", "navigate", true]);
  });

  test("Web GUI: Create and Delete of that toolbar stay refused with writes off, however they are named", () => {
    for (const raw of [
      { do: "press", id: BAR, button: "btnDELETE" },
      { do: "press", id: BAR, button: "Delete" },
      { do: "click", id: BAR, value: "DELETE" },
      { do: "press", id: BAR, key: "Create" },
      { do: "press", id: "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell", button: "btnCREATE" },
    ])
      expect([raw, ...web(TREE, raw)]).toEqual([raw, "toolbar", "commit", false]);
    // As the same button pressed by its own id.
    const own = normalizeAction({ do: "press", id: "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell/btnDELETE" });
    expect(webAssess(own, TREE, [], { language: "EN" }).risk).toBe("commit");
  });

  // SAP GUI (scripting): a toolbar control (GuiShell, Toolbar) of its own, with the same buttons.
  const TB = "wnd[0]/usr/cntlZAREA/shellcont/shell/shellcont[1]/shell";
  const btn = (id: string, text: string): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", changeable: true });
  const screen: Screen = {
    transaction: "ZT02",
    program: "ZPROG2",
    screen: "100",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Synthetic Connections",
        controls: [
          { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Synthetic Connections", tip: "", changeable: false },
          btn("wnd[0]/tbar[0]/btn[3]", "Back"),
          {
            id: TB,
            type: "GuiShell",
            sub: "Toolbar",
            name: "shell",
            text: "",
            tip: "",
            changeable: true,
            buttons: [
              { id: "SEARCH", text: "Search", tip: "", type: "Button" },
              { id: "DELETE", text: "Delete", tip: "", type: "Button" },
            ],
          },
        ],
      },
    ],
  };
  function com(raw: Record<string, unknown>): [string, string, boolean] {
    const a = toolbarPress(normalizeAction(raw), compact(fullView(screen)));
    // The driver's lookup of a handle (sapgui/index.ts target).
    const found = a.id ? resolveStrict(screen, a.id) : undefined;
    const r = sapguiAssess(screen, a, found && "control" in found ? found.control : undefined);
    return [a.do, r.risk, decide(off, a, r).run];
  }
  test("SAP GUI: Search runs, Delete stays refused", () => {
    const handle = toolbarLines(compact(fullView(screen))).find((t) => t.buttons.some((b) => b.id === "SEARCH"))?.id ?? "";
    expect(handle).not.toBe("");
    expect(com({ do: "press", id: handle, button: "Search" })).toEqual(["toolbar", "navigate", true]);
    expect(com({ do: "press", id: handle, button: "DELETE" })).toEqual(["toolbar", "commit", false]);
    expect(com({ do: "click", id: handle, value: "Delete" })).toEqual(["toolbar", "commit", false]);
  });
});

/** The server with one fake Web GUI session showing the compact view of `full`; the guard's assess is Web GUI's own. */
async function server(full: string, write = "off") {
  const surface = new FakeSurface("webgui");
  surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "ZT02" }, { view: compact(full), fullView: full, assess: (a: Action) => webAssess(a, full, [], { language: "EN" }) });
  const { server: s } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([s.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { surface, call };
}

describe("server: sap_act", () => {
  test("a press on a value help's toolbar with button: judged and acted on as that toolbar button", async () => {
    const { surface, call } = await server(VALUE_HELP);
    const r = await call({ do: "press", id: "shell", button: "btnSEARCH" });
    expect(r.error).toBe(false);
    expect(surface.log.find((x) => x.op === "assess")?.action).toEqual({ do: "toolbar", id: "shell", button: "btnSEARCH" });
    expect(surface.log.find((x) => x.op === "act")?.action).toEqual({ do: "toolbar", id: "shell", button: "btnSEARCH" });
  });

  test("in a batch too", async () => {
    const { surface, call } = await server(TREE);
    const r = await call({ actions: [{ do: "click", id: "shellcont[5]/shell", value: "btnF4" }] });
    expect(r.error).toBe(false);
    expect(surface.log.find((x) => x.op === "act")?.action).toEqual({ do: "toolbar", id: "shellcont[5]/shell", button: "btnF4" });
  });

  test("with writes off, the toolbar's Delete is refused and nothing is sent", async () => {
    const { surface, call } = await server(TREE);
    const r = await call({ do: "press", id: BAR, button: "Delete" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("may write");
    expect(surface.log.some((x) => x.op === "act")).toBe(false);
    expect(surface.log.find((x) => x.op === "assess")?.action).toEqual({ do: "toolbar", id: BAR, button: "btnDELETE" });
  });

  test("a button the toolbar does not have: nothing is sent, the answer names the toolbar verb and its buttons", async () => {
    const { surface, call } = await server(VALUE_HELP);
    const r = await call({ do: "press", id: "shell", button: "Go" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('{"do":"toolbar","id":"shell","button":"<id in braces>"}. Its buttons: Find {btnSEARCH}, Cancel {btnCLOSE}.');
    expect(surface.log.some((x) => x.op === "act" || x.op === "assess")).toBe(false);
  });
});

describe("SDK and replay: the same press", () => {
  const fake = (full: string) => {
    const surface = new FakeSurface("webgui");
    surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "ZT02" }, { view: compact(full), fullView: full, assess: (a: Action) => webAssess(a, full, [], { language: "EN" }) });
    return surface;
  };
  const recorded = (...actions: Action[]): SapTest =>
    ({ format: FORMAT, name: "toolbar", recorded: { at: "now", surface: "webgui" }, start: {}, variables: {}, steps: actions.map((action) => ({ action })) }) as unknown as SapTest;

  test("sap.act: judged and acted on as the toolbar button; Delete refused with writes off", async () => {
    const surface = fake(TREE);
    const sap = await connect({ surfaces: [surface], write: "off" });
    await sap.act({ do: "press", id: BAR, button: "Search" });
    expect(surface.log.find((x) => x.op === "act")?.action).toEqual({ do: "toolbar", id: BAR, button: "btnSEARCH" });
    await expect(sap.act({ do: "press", id: BAR, button: "Delete" })).rejects.toThrow("may write");
    expect(surface.log.filter((x) => x.op === "act")).toHaveLength(1);
    await sap.close();
  });

  test("replay: judged and acted on as the toolbar button; Delete refused with writes off", async () => {
    // A screen without a popup: replay closes popups before its first step.
    const surface = fake(TREE);
    const driver = await surface.open(surface.sessions[0]!.info);
    await replay(driver, off, recorded({ do: "click", id: "shellcont[5]/shell", value: "btnF4" }), { pollMs: 5 });
    expect(surface.log.find((x) => x.op === "act")?.action).toEqual({ do: "toolbar", id: "shellcont[5]/shell", button: "btnF4" });
    const tree = fake(TREE);
    const d2 = await tree.open(tree.sessions[0]!.info);
    const r = await replay(d2, off, recorded({ do: "press", id: BAR, button: "btnDELETE" }), { pollMs: 5 });
    expect(r.passed).toBe(false);
    expect(r.steps[0]?.failures?.[0]).toContain("refused: this action may write to SAP (toolbar button DELETE)");
    expect(tree.log.find((x) => x.op === "assess")?.action).toEqual({ do: "toolbar", id: BAR, button: "btnDELETE" });
    // Nothing of the toolbar was sent (replay goes to its start with "/n" on its own).
    expect(tree.log.filter((x) => x.op === "act" && (x.action?.do === "toolbar" || x.action?.do === "press")).map((x) => x.action)).toEqual([]);
  });

  test("a repair's own rating of the press does not carry over to the button: rated again, and a commit stays one", async () => {
    const full = TREE;
    const driver = { assess: async (a: Action) => webAssess(a, full, [], { language: "EN" }) };
    const del = { do: "toolbar", id: BAR, button: "btnDELETE" };
    const search = { do: "toolbar", id: BAR, button: "btnSEARCH" };
    expect((await ratedAgain(del, { risk: "navigate", reason: "press" }, driver, { writes: "off" })).risk).toBe("commit");
    expect((await ratedAgain(search, { risk: "commit", reason: "completes a write" }, driver, { writes: "off" })).risk).toBe("commit");
    expect((await ratedAgain(search, { risk: "navigate", reason: "press" }, driver, { writes: "off" })).risk).toBe("navigate");
  });
});
