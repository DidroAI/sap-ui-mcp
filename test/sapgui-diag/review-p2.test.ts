/**
 * Review of 75cc736, DIAG P2 items, on synthetic screens with a fake input host (no SAP GUI).
 */
import { describe, expect, test } from "bun:test";
import type { DiagControl, DiagTable } from "../../src/diag/index.js";
import { cell, fakeDriver, screen, sent, win } from "./fake-driver.js";

// Coverage only: the review's "tree shownNodes ignores local expand state" was stale (DiagDriver.judging already applies it).
describe("a tree node in a folder the keyboard opened", () => {
  const node = (key: string, parent: string, depth: number, folder: boolean) => ({ key, parent, depth, text: key, items: {}, folder, expanded: false, hidden: false, disabled: false });
  const tree: DiagControl = { id: 7, kind: "tree", type: "SAP.TableTreeControl.1", container: "NAV", area: { row: 2, col: 2, width: 40, height: 10 }, tree: { headers: [], nodes: [node("F1", "", 0, true), node("C1", "F1", 1, false)] } };
  test("resolves by its key before SAP sends a new screen", async () => {
    const f = fakeDriver(screen([win({ controls: [tree] })]));
    await expect(f.d.assess({ do: "select", id: "{C1}" })).rejects.toThrow('No control "{C1}" on this screen');
    // What the driver keeps after it expanded F1 with the keyboard (DiagDriver.local).
    (f.d as unknown as { local: Map<number, { count: number; nodes: Map<string, boolean> }> }).local.set(7, { count: 2, nodes: new Map([["F1", true]]) });
    expect((await f.d.assess({ do: "select", id: "{C1}" })).risk).toBe("navigate");
  });
});

describe("a table cell off the page, named in another case", () => {
  const table: DiagTable = {
    name: "TC_ITEMS",
    program: "ZPROG",
    title: "Items",
    row: 4,
    col: 1,
    width: 80,
    height: 6,
    columns: [{ index: 0, position: 0, name: "ZPOS-MATNR", title: "Material", width: 18, col: 2, visible: true }],
    rows: [10, 11, 12].map((i) => ({ index: i, row: i - 6, empty: false, cells: [cell(0, `M-${i}`)] })),
    totalRows: 30,
    visibleRows: 3,
    path: [],
  } as DiagTable;
  test("is scrolled to, as it is in SAP's case", async () => {
    for (const id of ["ZPOS-MATNR[1]", "zpos-matnr[1]"]) {
      const f = fakeDriver(screen([win({ tables: [table] })]));
      await expect(f.d.act({ do: "set", id, value: "X" })).rejects.toThrow("Row 1 of the table TC_ITEMS is not on show after scrolling");
      expect(sent(f)[0]).toBe("click");
    }
  });
});

describe("a dropdown entry chosen without a function code", () => {
  const dd = { kind: "dropdown", name: "ZHDR-TYPE", text: "", key: "", valueList: "0123456789ABCDEF0123456789ABCDEF", row: 3, col: 20, width: 12, input: true, hidden: false, path: [], etype: 130 } as never;
  test("is kept as typed by its key, also a key with a space", async () => {
    const f = fakeDriver(screen([win({ elements: [dd] })]), [{ key: "A 1", value: "Alpha" }, { key: "B", value: "Beta" }]);
    await f.d.act({ do: "combo", id: "ZHDR-TYPE", key: "A 1" });
    expect((f.typed.get(0) ?? []).map((t) => (t as { value: string }).value)).toEqual(["A 1"]);
  });
});

describe("the input host's POPUP error", () => {
  test("is told as a popup SAP GUI drew itself, by its code", async () => {
    const { HostError } = await import("../../src/sapgui/host.js");
    const f = fakeDriver(screen([win({ elements: [{ kind: "field", name: "ZHDR-NOTE", text: "", row: 1, col: 20, width: 10, input: true, hidden: false, path: [], etype: 130 } as never] })]), [], undefined, {
      act: () => {
        throw new HostError("POPUP: SAP GUI shows another window first");
      },
    });
    await expect(f.d.act({ do: "set", id: "ZHDR-NOTE", value: "x" })).rejects.toThrow("a popup this reader did not get from the traffic");
  });
});


describe("timers", () => {
  test("a wait for traffic that times out leaves no waiter behind", async () => {
    const { Traffic } = await import("../../src/sapgui-diag/traffic.js");
    const t = new Traffic() as unknown as { next(ms: number): Promise<void>; waiters: unknown[] };
    for (let i = 0; i < 3; i++) await t.next(1);
    expect(t.waiters.length).toBe(0);
  });
  test("within clears its timer when the promise fails", async () => {
    const { within } = await import("../../src/sapgui-diag/index.js");
    const cleared: unknown[] = [];
    const clear = globalThis.clearTimeout;
    globalThis.clearTimeout = ((h: Parameters<typeof clearTimeout>[0]) => {
      cleared.push(h);
      clear(h);
    }) as typeof clearTimeout;
    try {
      await expect(within(Promise.reject(new Error("router gone")), 60_000)).rejects.toThrow("router gone");
    } finally {
      globalThis.clearTimeout = clear;
    }
    expect(cleared.length).toBe(1);
  });
});

describe("input host", () => {
  test("buttons reads the frame of a session window it checked (Session-Windows), as every other op", async () => {
    const { readFileSync } = await import("node:fs");
    const lib = readFileSync(new URL("../../src/sapgui-diag/ps/input-lib.ps1", import.meta.url), "utf8");
    const op = lib.split("\n").find((l) => l.includes("$op -eq 'buttons'")) ?? "";
    expect(op).toContain("Session-Windows ([long]$req['session'])");
    expect(op).not.toContain("[IntPtr][long]$req['session']");
  });
});
