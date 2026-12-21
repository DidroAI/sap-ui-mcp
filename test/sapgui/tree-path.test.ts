/**
 * Tree actions of the field test of 2026-12-15 (SAP-138): a path of node
 * texts in one action, and a tree action without an id on a screen with one
 * tree. The guard judges the tree the server names, and a path is judged by
 * its "how" (expand: a read). Fakes only; no SAP data.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction, pathSteps } from "../../src/core/action.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { onlyTree, treeIds } from "../../src/core/trees.js";
import type { Action, Assessment } from "../../src/core/types.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { assess as sapguiAssess } from "../../src/sapgui/assess.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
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

describe("normalizeAction: a tree's path", () => {
  test("a list of texts or one text with \">\": one text, each step trimmed; expand when no how is given", () => {
    const a = normalizeAction({ do: "tree", id: "shell", path: [" Sales and Distribution", "Sales ", "Sales\nDocuments"] });
    expect(a).toEqual({ do: "tree", id: "shell", path: "Sales and Distribution > Sales > SalesDocuments", how: "expand" });
    expect(pathSteps(normalizeAction({ do: "tree", id: "shell", path: "Logistics Execution>Shipping > Basic Shipping Functions" }).path)).toEqual(["Logistics Execution", "Shipping", "Basic Shipping Functions"]);
    expect(normalizeAction({ do: "tree", id: "shell", path: ["A", "B"], how: "double" }).how).toBe("double");
    // A path to an item: no "expand" put in; the item is acted on.
    expect(normalizeAction({ do: "tree", id: "shell", path: ["A", "B"], col: "2" }).how).toBeUndefined();
  });

  test("refused: a path with a node, an empty step, a step that is no text", () => {
    expect(() => normalizeAction({ do: "tree", id: "shell", node: "01", path: ["A"] })).toThrow('tree takes "node" or "path", not both');
    expect(() => normalizeAction({ do: "tree", id: "shell", path: ["A", " "] })).toThrow('tree "path" lists the texts of the nodes from the top');
    expect(() => normalizeAction({ do: "tree", id: "shell", path: [] })).toThrow('tree "path" lists');
    expect(() => normalizeAction({ do: "tree", id: "shell", path: [{ a: 1 }] })).toThrow('tree "path" lists');
    // A path belongs to a tree: on another verb it is refused, not kept as a field that changes what the verb does
    // (a grid's double-click turned into an expand).
    expect(() => normalizeAction({ do: "press", id: "btn[8]", path: ["A"] })).toThrow('"path" names a tree node: use it with {"do":"tree"}, not "press".');
    expect(() => normalizeAction({ do: "grid", id: "shell", row: 0, path: "x" })).toThrow('"path" names a tree node');
  });

  test("a tree action needs no id when it names a node or a path; without either it does", () => {
    expect(normalizeAction({ do: "tree", node: "02" })).toEqual({ do: "tree", node: "02" });
    expect(normalizeAction({ do: "tree", path: "A > B" }).id).toBeUndefined();
    expect(() => normalizeAction({ do: "tree", how: "expand" })).toThrow('tree needs "id"');
    // The other verbs still need theirs.
    expect(() => normalizeAction({ do: "grid", row: 1 })).toThrow('grid needs "id"');
  });
});

describe("the screen's only tree", () => {
  const view = (trees: string[], popup?: string[]) =>
    [
      "TRANSACTION OVA2  PROGRAM SAPL080I  SCREEN 150",
      'WINDOW wnd[0]  "Display View"',
      ...trees.map((t) => `${t}  tree  3 nodes shown; columns: Dialog Structure`),
      "tblX  table  rows 3",
      ...(popup ? ['WINDOW wnd[1]  "Popup"', ...popup.map((t) => `${t}  tree  1 nodes shown`)] : []),
    ].join("\n");
  test("one tree: its id; none or several: said, with their ids", () => {
    expect(onlyTree(view(["shell"]))).toBe("shell");
    expect(() => onlyTree(view([]))).toThrow("this screen has no tree");
    expect(() => onlyTree(view(["shell", "shell[1]"]))).toThrow('tree needs "id": this screen has 2 trees, shell, shell[1].');
  });
  test("a popup's tree is the one in front", () => {
    expect(treeIds(view(["shell"], ["wnd[1]/usr/cntlTREE/shellcont/shell"]))).toEqual(["wnd[1]/usr/cntlTREE/shellcont/shell"]);
  });
});

/** The server with one fake Web GUI session showing `view`; every act and assess logged. */
async function server(view: string, write = "off") {
  const surface = new FakeSurface("webgui");
  surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "OVA2" }, { view, assess: (a: Action): Assessment => (a.how === "expand" ? { risk: "read", reason: "expand" } : { risk: "navigate", reason: "tree node" }) });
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

describe("server: a tree action without an id", () => {
  const ONE = ["TRANSACTION OVA2  PROGRAM SAPL080I  SCREEN 150", 'WINDOW wnd[0]  "Display View"', "shell  tree  3 nodes shown; columns: Dialog Structure", "  [-] Groups  {node 01}"].join("\n");
  test("acts on the screen's only tree: the guard judges that tree, and the act goes to it", async () => {
    const { surface, call } = await server(ONE);
    const r = await call({ do: "tree", node: "03", how: "double" });
    expect(r.error).toBe(false);
    const judged = surface.log.find((x) => x.op === "assess")?.action;
    const acted = surface.log.find((x) => x.op === "act")?.action;
    expect(judged).toEqual({ do: "tree", node: "03", how: "double", id: "shell" });
    expect(acted).toBe(judged as Action);
  });

  test("a path as one text, at the top level as the answers write it: judged and acted on", async () => {
    const { surface, call } = await server(ONE);
    const r = await call({ do: "tree", path: "Groups > Procedures" });
    expect(r.error).toBe(false);
    expect(surface.log.find((x) => x.op === "act")?.action).toEqual({ do: "tree", path: "Groups > Procedures", how: "expand", id: "shell" });
  });

  test("a path without an id, in a batch: judged and acted on the only tree", async () => {
    const { surface, call } = await server(ONE);
    const r = await call({ actions: [{ do: "tree", path: ["Groups", "Procedures"] }] });
    expect(r.error).toBe(false);
    expect(surface.log.find((x) => x.op === "act")?.action).toEqual({ do: "tree", path: "Groups > Procedures", how: "expand", id: "shell" });
  });

  test("on a screen with no tree or two: refused before anything runs, with the trees' ids", async () => {
    const two = `${ONE}\nshell[1]  tree  1 nodes shown`;
    for (const [view, said] of [
      [two, 'tree needs "id": this screen has 2 trees, shell, shell[1].'],
      ["TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102\nctxtVBAK-VBELN  field  Order", "this screen has no tree"],
    ] as const) {
      const { surface, call } = await server(view);
      const r = await call({ do: "tree", node: "01", how: "expand" });
      expect(r.error).toBe(true);
      expect(r.text).toContain(said);
      expect(surface.acts()).toEqual([]);
    }
  });
});

describe("SDK and replay: a tree action without an id", () => {
  const ONE = ["TRANSACTION OVA2  PROGRAM SAPL080I  SCREEN 150", 'WINDOW wnd[0]  "Display View"', "shell  tree  3 nodes shown; columns: Dialog Structure", "  [-] Groups  {node 01}"].join("\n");
  const TWO = `${ONE}\nshell[1]  tree  1 nodes shown`;
  const fake = (view: string) => {
    const surface = new FakeSurface("webgui");
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "OVA2" }, { view, assess: (a: Action): Assessment => (a.how === "expand" ? { risk: "read", reason: "expand" } : { risk: "navigate", reason: "tree node" }) });
    return surface;
  };
  const recorded = (...actions: Action[]): SapTest =>
    ({ format: FORMAT, name: "tree", recorded: { at: "now", surface: "webgui" }, start: {}, variables: {}, steps: actions.map((action) => ({ action })) }) as unknown as SapTest;
  const judgedAndActed = (surface: FakeSurface) => [surface.log.find((x) => x.op === "assess")?.action, surface.log.find((x) => x.op === "act")?.action];

  test("sap.act: the screen's only tree is named before the guard judges it, and acted on", async () => {
    const surface = fake(ONE);
    const sap = await connect({ surfaces: [surface], write: "off" });
    await sap.act({ do: "tree", path: ["Groups", "Procedures"] });
    const [judged, acted] = judgedAndActed(surface);
    expect(judged).toEqual({ do: "tree", path: "Groups > Procedures", how: "expand", id: "shell" });
    expect(acted).toEqual(judged as Action);
    await sap.close();
  });
  test("sap.act on a screen with two trees: said with their ids, nothing judged or acted", async () => {
    const surface = fake(TWO);
    const sap = await connect({ surfaces: [surface], write: "off" });
    await expect(sap.act({ do: "tree", node: "01", how: "double" })).rejects.toThrow('tree needs "id": this screen has 2 trees, shell, shell[1].');
    expect(surface.log.filter((x) => x.op === "assess" || x.op === "act")).toEqual([]);
    await sap.close();
  });
  test("replay: a recorded tree action without an id is judged and acted on the only tree", async () => {
    const surface = fake(ONE);
    const driver = await surface.open(surface.sessions[0]!.info);
    await replay(driver, policyFromEnv({ SAP_WRITE: "off" }), recorded({ do: "tree", node: "03", how: "double" }), { pollMs: 5 });
    const [judged, acted] = judgedAndActed(surface);
    expect(judged).toEqual({ do: "tree", node: "03", how: "double", id: "shell" });
    expect(acted).toEqual(judged as Action);
  });
});

/** A SAP GUI session on a view cluster: a dialog structure (a column tree, Column1 "Dialog Structure"). */
function sapgui() {
  const T = "wnd[0]/shellcont/shell";
  const tree: Control = {
    id: T,
    type: "GuiShell",
    name: "shell",
    sub: "Tree",
    tree: {
      shown: 3,
      headers: ["Dialog Structure"],
      nodes: [
        { key: "          1", depth: 0, text: "Groups", items: ["Groups"], folder: true, expanded: true },
        { key: "          2", depth: 1, text: "Procedures", items: ["Procedures"], folder: true, expanded: true },
        { key: "          3", depth: 2, text: "Fields", items: ["Fields"] },
      ],
    },
  };
  const screen = (): Screen => ({ transaction: "OVA2", program: "SAPL080I", screen: "150", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Display View", controls: [tree] }] });
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  let fail: string | undefined;
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      asked.push({ op, params });
      if (op === "screen") return screen() as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        if (fail) throw new HostError(fail);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  return {
    T,
    screen,
    open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }),
    acts: () => asked.filter((x) => x.op === "act").map((x) => x.params.action),
    failWith: (m: string) => {
      fail = m;
    },
  };
}

describe("SAP GUI: a tree's path and its nodes by text", () => {
  test("a path goes to the host as it is, with its how: the host walks down (host-lib.ps1 Tree-Path)", async () => {
    const w = sapgui();
    const d = await w.open();
    expect(await d.act(normalizeAction({ do: "tree", id: "shell", path: ["Groups", "Procedures"] }))).toBe(`tree expand along Groups > Procedures in ${w.T}`);
    expect(await d.act(normalizeAction({ do: "tree", id: "shell", path: "Groups > Procedures > Fields", how: "double" }))).toBe(`tree double along Groups > Procedures > Fields in ${w.T}`);
    expect(w.acts()).toEqual([
      { do: "tree", id: w.T, path: "Groups > Procedures", how: "expand" },
      { do: "tree", id: w.T, path: "Groups > Procedures > Fields", how: "double" },
    ]);
  });

  test("the host's NO_NODE is said as it is: what the tree has and what to write", async () => {
    const w = sapgui();
    const d = await w.open();
    w.failWith('NO_NODE: tree path: no node "Roles" under "Partner"; its nodes are "Functions"');
    const e = await d.act(normalizeAction({ do: "tree", id: "shell", path: "Partner > Roles" })).catch((x: Error) => x.message);
    expect(e).toBe('tree path: no node "Roles" under "Partner"; its nodes are "Functions".');
  });

  test("a tree action with neither node nor path says both ways", async () => {
    const w = sapgui();
    const d = await w.open();
    const e = await d.act({ do: "tree", id: "shell", how: "double" }).catch((x: Error) => x.message);
    expect(e).toContain('tree needs "node": the key shown as {node <key>}, or "path": the texts of the nodes from the top down to it');
  });

  test("guard: a path that expands is a read; one that ends in a double-click, a select or an item a navigation", () => {
    const w = sapgui();
    const s = w.screen();
    const target = s.windows[0]?.controls[0];
    expect(sapguiAssess(s, normalizeAction({ do: "tree", id: w.T, path: ["Groups", "Procedures"] }), target).risk).toBe("read");
    expect(sapguiAssess(s, normalizeAction({ do: "tree", id: w.T, path: ["Groups", "Procedures", "Fields"], how: "double" }), target).risk).toBe("navigate");
    expect(sapguiAssess(s, normalizeAction({ do: "tree", id: w.T, path: ["Groups"], how: "select" }), target).risk).toBe("navigate");
    expect(sapguiAssess(s, normalizeAction({ do: "tree", id: w.T, path: ["Groups"], col: "Column1", how: "double" }), target).risk).toBe("navigate");
  });

  test("guard with writes off: a path that expands runs; one that ends in a double-click runs as a node's double-click does", async () => {
    const ONE = ["TRANSACTION SPRO  PROGRAM SAPLSHI01  SCREEN 200", 'WINDOW wnd[0]  "Display IMG"', "shell  tree  3 nodes shown"].join("\n");
    const { surface, call } = await server(ONE, "off");
    expect((await call({ do: "tree", path: ["Sales and Distribution", "Sales"] })).error).toBe(false);
    expect((await call({ do: "tree", path: ["Sales and Distribution", "Define Sales Document Types"], col: "2" })).error).toBe(false);
    expect(surface.acts().length).toBe(2);
  });
});
