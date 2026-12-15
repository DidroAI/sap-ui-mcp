/**
 * A SAP GUI tree the view lists in full while SAP GUI shows a part of it
 * (SPRO's IMG): the view says which nodes are on screen and names the icons
 * of a node by their tooltips; an action on a node or an item goes to the
 * host as it is, and the host brings it into view (ps/host-lib.ps1
 * Tree-Into-View). Codex on SPRO (2026-12-15): a click on a node the read had
 * just listed failed, off screen; "[items 1=..., 2]" did not say that item 2
 * opens the activity. A fake host, as ps/host-lib.ps1 answers; no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { controlLines } from "../../src/sapgui/format.js";

const TREE = "wnd[0]/usr/cntlTREE_CONTAINER/shellcont/shell";
const key = (i: number) => String(i).padStart(10, "0");
const activity = (i: number) => i % 5 !== 0 && i !== 22;

/** 40 nodes on show; SAP GUI shows 12 of them from `top`. Eight items, the text in the last, icons in 1 and 2 (as SPRO). */
function img(top: number | undefined, from = 0, count = 40): Control {
  return {
    id: TREE,
    type: "GuiShell",
    name: "shell",
    sub: "Tree",
    tree: {
      shown: 40,
      // SAP GUI gives SPRO's tree one column title for its eight items.
      headers: ["Structure"],
      first: from,
      ...(top === undefined ? {} : { top, visible: 12 }),
      nodes: Array.from({ length: Math.min(count, 40 - from) }, (_, j) => {
        const i = from + j;
        const text = i === 22 ? "Sales and Distribution" : activity(i) ? `Activity ${i}` : `Area ${i}`;
        return {
          key: key(i),
          depth: activity(i) ? 1 : 0,
          text,
          items: ["", "", "", "", "", "", "", text],
          ...(activity(i) ? { tips: { "1": "IMG activity documentation", "2": "IMG - Activity" } } : {}),
          ...(activity(i) ? {} : { folder: true, expanded: i !== 22 }),
        };
      }),
    },
  };
}

function world(top: number | undefined) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const screen = (): Screen => ({
    transaction: "SPRO",
    program: "SAPLS_CUS_IMG_ACTIVITY",
    screen: "200",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [{ id: "wnd[0]", title: "Display IMG", controls: [{ id: "wnd[0]/usr/cntlTREE_CONTAINER", type: "GuiCustomControl", name: "TREE_CONTAINER" }, img(top)] }],
  });
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      asked.push({ op, params });
      if (op === "screen") return screen() as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") return { done: true } as T;
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  const open = () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  const acts = () => asked.filter((x) => x.op === "act").map((x) => x.params.action);
  return { open, acts, screen };
}

describe("sapgui: a tree longer than SAP GUI shows", () => {
  test("the tree's line says which nodes are on screen, by key", () => {
    const line = controlLines(img(10))[0];
    expect(line).toBe(`${TREE}  tree  40 nodes shown; on screen: {node ${key(10)}} to {node ${key(21)}} (an action on any node scrolls to it); "tree" with "node" and "col":"<item>" clicks a node's item; columns: Structure`);
  });

  test("a tree that does not say where it is scrolled, or shows every node, says nothing of it", () => {
    expect(controlLines(img(undefined))[0]).not.toContain("on screen");
    const all = img(0);
    if (all.tree) all.tree.visible = 40;
    expect(controlLines(all)[0]).not.toContain("on screen");
  });

  test("a node's icons are named by their tooltips, by the column an item's col takes", () => {
    const lines = controlLines(img(10));
    expect(lines).toContain(`    Activity 11 [items 1=IMG activity documentation, 2=IMG - Activity]  {node ${key(11)}}`);
    // A folder has no icons that say anything: no items.
    expect(lines).toContain(`  [+] Sales and Distribution  {node ${key(22)}}`);
  });

  test("a tree read in parts: the nodes on screen are named by number when the part does not hold them", () => {
    const part = img(10, 20, 20);
    expect(controlLines(part)[0]).toContain("(20 listed, first 20; scroll for the others); on screen: nodes 10 to 21 (an action on any node scrolls to it)");
  });

  test("an action on a node off screen or on its activity goes to the host with node and col: the host scrolls to it", async () => {
    const w = world(0);
    const d = await w.open();
    const view = await d.look({ compact: true });
    expect(view).toContain(`on screen: {node ${key(0)}} to {node ${key(11)}}`);
    expect(view).toContain("Sales and Distribution");
    await d.act({ do: "tree", id: "shell", node: key(22), how: "expand" });
    expect(await d.act({ do: "tree", id: "shell", node: key(23), col: "2" })).toContain(`tree item 2 of node ${key(23)} in ${TREE}`);
    expect(w.acts()).toEqual([
      { do: "tree", id: TREE, node: key(22), how: "expand" },
      { do: "tree", id: TREE, node: key(23), how: "double", col: "2" },
    ]);
  });

  test("rows of a SAP GUI tree: the answer does not say the tree scrolled (only the view pages; TopNode stays)", async () => {
    const w = world(10);
    const d = await w.open();
    const out = await d.look({ compact: true, id: "shell", rows: { from: 0, to: 39 } });
    expect(out).toContain("Sales and Distribution");
    expect(out).toContain("an action on any node scrolls to it.");
    expect(out).not.toContain("scrolled there");
    expect(out).not.toContain("scrolled back");
    expect(w.acts()).toEqual([]);
  });

  test("guard: expanding a node is a read; opening a node or its activity is a navigation, as before", () => {
    const w = world(0);
    const s = w.screen();
    const target = s.windows[0]?.controls[1];
    expect(assess(s, { do: "tree", id: TREE, node: key(22), how: "expand" }, target).risk).toBe("read");
    expect(assess(s, { do: "tree", id: TREE, node: key(22), how: "collapse" }, target).risk).toBe("read");
    expect(assess(s, { do: "tree", id: TREE, node: key(23), col: "2" }, target).risk).toBe("navigate");
    expect(assess(s, { do: "tree", id: TREE, node: key(23), how: "double" }, target).risk).toBe("navigate");
  });
});
