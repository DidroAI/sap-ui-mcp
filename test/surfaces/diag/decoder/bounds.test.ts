/**
 * What the decoder holds in bytes, not only in parts, and how long it works on
 * one message: traffic that is small on the wire but would make the decoder
 * hold or redo a great deal (in the process that relays every SAP GUI
 * session). All streams are synthetic (test/surfaces/diag/decoder/build.ts).
 */
import { heapStats } from "bun:jsc";
import { describe, expect, test } from "bun:test";
import { MAX_OBJECTS, MAX_UNPACKED } from "../../../../src/surfaces/diag/decoder/budget.js";
import { DiagDecoder, MAX_HELD } from "../../../../src/surfaces/diag/decoder/decoder.js";
import type { DiagScreen, DiagTreeNode } from "../../../../src/surfaces/diag/decoder/screen.js";
import { MAX_TEXT } from "../../../../src/core/diag-text.js";
import { diagView } from "../../../../src/surfaces/diag/decoder/view.js";
import { cpuMs } from "../../../helpers/cpu.js";
import { END, elem, elementList, idItem, message, Queue, queueAnswer, RESET, rfcCall, rfcItem, screenHead, sizedItem, title, u32 } from "./build.js";

type Rec = [0 | 1, Buffer];

const act = (command: string, mode = 0): Rec => [0, message([idItem(0x0c, 0x04, command), END], { info: 0, mode })];
/** Linear work that a busy CI runner takes over 3 s for; a quadratic version takes minutes. */
const QUICK = 15_000;
/** Fixed CPU work near bun's 5 s default on a macOS runner: bun's limit above QUICK, so a timed test fails on its bound, not on bun's timer. */
const HEAVY = { timeout: QUICK + 5_000 };

function feed(recs: Rec[], decoder = new DiagDecoder()): { decoder: DiagDecoder; screens: DiagScreen[] } {
  const screens: DiagScreen[] = [];
  decoder.onScreen = (s) => {
    diagView(s);
    screens.push(s);
  };
  for (const [dir, bytes] of recs) decoder.push(dir, bytes);
  return { decoder, screens };
}

type Inside = { modes: Map<number, { weight(): number; lastCommand?: string; unread: Map<string, number>; controls: { controls: Map<number, { grid?: { cells: Map<number, Map<number, string>> } }> } }> };
const inside = (d: DiagDecoder) => d as unknown as Inside;
const held = (d: DiagDecoder) => [...inside(d).modes.values()].reduce((n, m) => n + m.weight(), 0);

/** The heap after a full collection, in MiB. */
function heap(): number {
  Bun.gc(true);
  return heapStats().heapSize / (1 << 20);
}

const u32le = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};

/** An OLE_FLUSH_CALL with a data provider table of one row of `length` bytes and `fields` fields that each cover the whole row. */
function overlapping(fields: number, length: number): Buffer {
  const format = Array.from({ length: fields }, (_, i) => Buffer.concat([Buffer.from("ZSTRUCT".padEnd(30)), Buffer.from(`F${i}`.padEnd(30)), u32le(i + 1), u32le(0), u32le(length), u32le(0), Buffer.from([0x43, 0, 0, 0])]));
  const inner = rfcCall("DP_PUT_CLIENT_TABLE45A", { DESURL: "SAPR3://WIDE".padEnd(80), SUBTYPE: "X-R3TABLE" }, [
    { name: "DATAASC", rowLength: length, rows: [Buffer.alloc(length, 0x41)], packed: true },
    { name: "FORMAT", rowLength: 80, rows: format },
  ]);
  const queue: Buffer[] = [];
  const size = 1853 - 68;
  for (let i = 0, part = 1; i < inner.length; i += size, part++) {
    const chunk = Buffer.alloc(size);
    inner.copy(chunk, 0, i, Math.min(i + size, inner.length));
    queue.push(Buffer.concat([Buffer.from("0AA400021ABCDEF012340000"), Buffer.from("SAPGUI".padEnd(32)), Buffer.from("00000001"), u32(part), chunk]));
  }
  return rfcCall("OLE_FLUSH_CALL", { IMPORT_XML: "\0" }, [{ name: "RFC_QUEUE", rowLength: 1853, rows: queue, packed: true }]);
}

describe("bounded memory: bytes, not only parts", () => {
  test("a data provider table whose fields all lie over one long row: each cell would be that row again, so it is not read", () => {
    const wide = message([...screenHead({ title: "Wide" }), rfcItem(6, overlapping(48, 1 << 20)), END], { compress: true });
    expect(wide.length).toBeLessThan(16 << 10);
    const before = heap();
    const { decoder, screens } = feed([[1, wide]]);
    expect(heap() - before).toBeLessThan(16);
    expect(screens[0]?.unread).toContain(`data provider table of 1 rows and 48 fields not read: its cells are more than one message may unpack (${MAX_UNPACKED} bytes)`);
    // Two such fields fit: read.
    feed([[1, message([...screenHead({ title: "Two" }), rfcItem(6, overlapping(2, 1 << 16)), END], { compress: true })]], decoder);
    expect(decoder.screen(0)?.unread?.some((u) => u.includes("fields not read"))).toBeUndefined();
  });

  test("labels of 40 letters and 65,000 spaces, message after message to a window never sent anew: kept as texts of their own", () => {
    const text = (i: number) => `${"L".repeat(39)}${i % 10}`;
    const labels = elementList(...Array.from({ length: 120 }, (_, i) => elem.label(1, i, `${text(i)}${" ".repeat(65_000)}`)));
    const decoder = new DiagDecoder();
    decoder.push(1, message([...screenHead({ title: "Grow" }), END], { info: 2 }));
    const before = heap();
    // What trim gives of a label would hold all of its 65,000 bytes: 160 MB for these 2,400 labels.
    const frame = message([RESET, labels, END], { compress: true, info: 2 });
    for (let i = 0; i < 20; i++) decoder.push(1, frame);
    expect(heap() - before).toBeLessThan(24);
    decoder.push(1, message([END]));
    const els = decoder.screen(0)?.windows[0]?.elements ?? [];
    expect(els.length).toBe(2400);
    expect(els[1]?.text).toBe(text(1));
  });

  test("long labels are cut to MAX_TEXT characters, and what is held is weighed by its characters", () => {
    const labels = elementList(...Array.from({ length: 120 }, (_, i) => elem.label(1, i, "A".repeat(60_000))));
    const { decoder, screens } = feed([[1, message([...screenHead({ title: "Long" }), RESET, labels, END], { compress: true })]]);
    expect(screens[0]?.windows[0]?.elements.every((e) => e.text.length === MAX_TEXT)).toBe(true);
    // 120 texts of 2,048 characters, once in the window and once in the screen given out: at least 2 x 120 x 32 parts.
    expect(held(decoder)).toBeGreaterThan(2 * 120 * (MAX_TEXT / 64));
  });

  test("32 modes, each with a title of 3 MB, a list format beside 3 MB of other bytes, a command of 3 MB from SAP GUI's side, and RFC calls of 38 KB names: capped, small in memory", () => {
    const decoder = new DiagDecoder();
    const before = heap();
    let wire = 0;
    for (let mode = 0; mode < 32; mode++) {
      const big = "A".repeat(3 << 20);
      const calls = Array.from({ length: 20 }, (_, k) => rfcItem(6, rfcCall(`Z${mode}_${k}_`.padEnd(38_000, "Z"))));
      const recs: Rec[] = [
        [1, message([...screenHead({ title: "Head" }), title(`M${mode} ${big}`), sizedItem(0x0a, [0x0a, 2, 0]), idItem(0x06, 0x99, big, true), ...calls, END], { compress: true, mode })],
        [0, message([idItem(0x0c, 0x04, `/n${big}`), END], { compress: true, info: 0, mode })],
      ];
      for (const [dir, bytes] of recs) {
        wire += bytes.length;
        decoder.push(dir, bytes);
      }
    }
    // About 260 MB once unpacked; before, the decoder kept most of it (the list format a view of all of its message).
    expect(wire).toBeLessThan(1 << 20);
    expect(heap() - before).toBeLessThan(32);
    const modes = inside(decoder).modes;
    expect(modes.size).toBe(32);
    for (const [n, m] of modes) {
      expect(decoder.screen(n)?.windows[0]?.title.length).toBe(MAX_TEXT);
      expect(m.lastCommand?.length).toBe(MAX_TEXT);
    }
    expect([...decoder.notes.keys()].every((k) => k.length <= 300)).toBe(true);
    expect([...(modes.get(0)?.unread.keys() ?? [])].every((k) => k.length <= 300)).toBe(true);
  }, HEAVY);
});

describe("bounded memory: a long grid scrolled through", () => {
  const COLS = 40;
  const PER = 1600;
  const SHED = "grid 116: its oldest rows dropped, more than one connection may hold: scroll back to them or refresh to have SAP send them again";

  function packet(first: number): Buffer {
    const q = new Queue();
    const shell = q.object("2-");
    const rows: (string | number)[][] = [];
    for (let r = first; r < first + PER; r++) for (let c = 1; c <= COLS; c++) rows.push([c, r, "x"]);
    q.table("SAPR3://CELLS", [{ name: "1", length: 4, type: "I" }, { name: "2", length: 4, type: "I" }, { name: "4", length: 1, type: "C" }], rows);
    const pk = q.verb(q.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://CELLS"], true);
    const dp = q.verb(q.object("2-"), "CreateObject", "C", ["SAP.DataPOnDemand.1"], true);
    q.verb(dp, "Handle", "S", [3]);
    q.verb(dp, "InsertPacket", "C", [1, { at: pk }]);
    q.verb(shell, "AssignDataObjToShell", "C", [3, 116]);
    q.verb(shell, "AssignProperty2", "C", [{ at: dp }, "", { at: q.object(116) }, "DataTableOnDemand"]);
    return q.build();
  }

  test("40 columns, 1,600 rows a packet, 16 packets: every screen is given out with the grid and its newest rows, never dropped", () => {
    const catalog = new Queue();
    const gui = catalog.object("2-");
    const grid = catalog.verb(gui, "CreateControl", "C", [116, "SAPGUI.GridViewCtrl.1", 0, 0], true);
    catalog.table("SAPR3://CATALOG", [{ name: "1", length: 4, type: "C" }], Array.from({ length: COLS }, (_, i) => [`C${i}`]));
    const fc = catalog.verb(catalog.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://CATALOG"], true);
    catalog.verb(gui, "AssignProperty2", "C", [{ at: fc }, "r3TableAutoObj", { at: grid }, "InfoTable"]);
    const t0 = performance.now();
    const { decoder, screens } = feed([[1, message([...screenHead({ title: "List" }), rfcItem(6, catalog.build()), END], { compress: true })]]);
    let most = 0;
    for (let i = 0; i < 16; i++) {
      feed([act("/00"), [1, message([...screenHead({ title: "List" }), rfcItem(6, packet(1 + i * PER)), END])]], decoder);
      const s = decoder.screen(0);
      const rows = s?.windows[0]?.controls.find((c) => c.id === 116)?.grid?.rows ?? [];
      expect(s?.step).toBe(i + 2);
      expect(s?.damaged).toBeUndefined();
      expect(rows.at(-1)?.index).toBe((i + 1) * PER - 1);
      expect(rows.length).toBeGreaterThanOrEqual(PER);
      most = Math.max(most, held(decoder));
    }
    expect(screens.length).toBe(1);
    expect(decoder.notes.get(SHED)).toBeGreaterThan(0);
    expect([...decoder.notes.keys()].some((k) => k.includes("held grew past"))).toBe(false);
    expect(most).toBeLessThanOrEqual(MAX_HELD);
    expect(performance.now() - t0).toBeLessThan(QUICK);
  }, HEAVY);
});

describe("bounded work: what one message makes the decoder do", () => {
  /** A call that makes grid 116 (and `grids` more grids) and gives each, `times` times, a packet of `rows` cells. */
  function assigning(o: { times: number; rows: number; grids?: number }): Buffer {
    const q = new Queue();
    const gui = q.object("2-");
    const shells = [116, ...Array.from({ length: o.grids ?? 0 }, (_, i) => 1000 + i)];
    for (const id of shells) q.verb(gui, "CreateControl", "C", [id, "SAPGUI.GridViewCtrl.1", 0, 0], true);
    q.table("SAPR3://CELLS", [{ name: "1", length: 4, type: "I" }, { name: "2", length: 4, type: "I" }, { name: "4", length: 1, type: "C" }], Array.from({ length: o.rows }, (_, i) => [1, i + 1, "x"]));
    const pk = q.verb(q.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://CELLS"], true);
    const dp = q.verb(q.object("2-"), "CreateObject", "C", ["SAP.DataPOnDemand.1"], true);
    q.verb(dp, "Handle", "S", [3]);
    for (let i = 0; i < o.times; i++) q.verb(dp, "InsertPacket", "C", [1, { at: pk }]);
    const shell = q.object("2-");
    for (const id of shells) {
      const target = q.object(id);
      for (let i = 0; i < o.times; i++) {
        q.verb(shell, "AssignDataObjToShell", "C", [3, id]);
        q.verb(shell, "AssignProperty2", "C", [{ at: dp }, "", { at: target }, "DataTableOnDemand"]);
      }
    }
    return q.build();
  }

  test("the same packet of 100 rows inserted and given to a grid 2,000 times in one call: written once, at once", () => {
    const call = assigning({ times: 2000, rows: 100 });
    let decoder!: DiagDecoder;
    const ms = cpuMs(() => {
      decoder = feed([[1, message([...screenHead({ title: "Again" }), rfcItem(6, call), END], { compress: true })]]).decoder;
    });
    // Before, every assignment wrote every packet inserted: 4 million times 100 rows.
    expect(ms).toBeLessThan(1000);
    const cells = inside(decoder).modes.get(0)?.controls.controls.get(116)?.grid?.cells;
    expect([...(cells?.entries() ?? [])].map(([row, c]) => [row, c.get(1)])).toEqual(Array.from({ length: 100 }, (_, i) => [i + 1, "x"]));
  }, HEAVY);

  test("one table given to 1,000 grids in one call: the rows written stay within what one message may make", () => {
    const t0 = performance.now();
    const { decoder } = feed([[1, message([...screenHead({ title: "Many" }), rfcItem(6, assigning({ times: 1, rows: 300, grids: 999 })), END], { compress: true })]]);
    const grids = [...(inside(decoder).modes.get(0)?.controls.controls.values() ?? [])];
    const written = grids.reduce((n, c) => n + (c.grid?.cells.size ?? 0), 0);
    expect(written).toBeGreaterThan(300);
    expect(written).toBeLessThanOrEqual(MAX_OBJECTS);
    expect([...decoder.notes.keys()].some((k) => /^the cells of grid \d+: 300 rows not read/.test(k))).toBe(true);
    expect(performance.now() - t0).toBeLessThan(QUICK);
  }, HEAVY);

  /** A tree control 105 given `nodes` (key, relative, relation) in one call: made first (its verb the first), or known by the handle SAP GUI gave it. */
  function treeCall(nodes: [string, string, number][], handle?: string): Buffer {
    const q = new Queue();
    const gui = q.object("2-");
    const tree = handle ? q.object(handle) : q.verb(gui, "CreateControl", "C", [105, "SAP.TableTreeControl.1", 0, 0], true);
    q.table("SAPR3://NODES", [{ name: "NODE_KEY", length: 8, type: "C" }, { name: "RELATKEY", length: 8, type: "C" }, { name: "RELATSHIP", length: 4, type: "I" }], nodes);
    q.verb(q.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://NODES"]);
    q.verb(tree, "AddR3Table", "C", [{ at: q.object("") }]);
    return q.build();
  }
  const treeOf = (s: DiagScreen | undefined): DiagTreeNode[] => s?.windows[0]?.controls.find((c) => c.id === 105)?.tree?.nodes ?? [];

  test("a tree of 80,000 nodes, each put after the one before: laid out in order, at once", () => {
    const key = (i: number) => `K${i}`;
    const chain = (from: number, to: number): [string, string, number][] => Array.from({ length: to - from }, (_, j) => [key(from + j), from + j ? key(from + j - 1) : "", from + j ? 5 : 0]);
    let screens: DiagScreen[] = [];
    const ms = cpuMs(() => {
      screens = feed([
        [1, message([...screenHead({ title: "Tree" }), rfcItem(0, treeCall(chain(0, 40_000))), END], { compress: true })],
        [0, message([rfcItem(1, queueAnswer({ 1: "15" })), END], { info: 0 })],
        [1, message([...screenHead({ title: "Tree" }), rfcItem(6, treeCall(chain(40_000, 80_000), "15")), END], { compress: true })],
      ]).screens;
    });
    // Before, each node looked for its relative among all its siblings and moved the rest: 80,000 squared, 4-7 s of CPU on a dev box.
    // Now about 0.4 s there (0.6 s with the machine loaded); CPU time leaves out a busy runner's descheduling.
    expect(ms).toBeLessThan(1500);
    const nodes = treeOf(screens[0]);
    expect(nodes.length).toBe(80_000);
    expect(nodes.every((n, i) => n.key === key(i) && n.depth === 0)).toBe(true);
  }, HEAVY);

  test("trees of every relation: laid out as before the nodes were linked", () => {
    // The layout as it was, a list of children per node.
    function before(order: [string, string, number][]): string[] {
      const nodes = new Map(order.map(([k, r, rel]) => [k, { relative: r, relation: rel }]));
      const children = new Map<string, string[]>();
      const parentOf = new Map<string, string>();
      const list = (p: string) => children.get(p) ?? (children.set(p, []).get(p) as string[]);
      for (const [key] of order) {
        const n = nodes.get(key) as { relative: string; relation: number };
        const relative = n.relative && nodes.has(n.relative) ? n.relative : "";
        const child = relative === "" || n.relation === 4 || n.relation === 6 || n.relation === 0;
        const parent = child ? relative : (parentOf.get(relative) ?? "");
        parentOf.set(key, parent);
        const siblings = list(parent);
        const at = siblings.indexOf(relative);
        if (child && n.relation === 4) siblings.unshift(key);
        else if (child) siblings.push(key);
        else if (n.relation === 1) siblings.unshift(key);
        else if (n.relation === 5 && at >= 0) siblings.splice(at + 1, 0, key);
        else if (n.relation === 3 && at >= 0) siblings.splice(at, 0, key);
        else siblings.push(key);
      }
      const out: string[] = [];
      const walk = (p: string, depth: number) => {
        for (const k of children.get(p) ?? []) {
          out.push(`${k}@${depth}<${p}`);
          walk(k, depth + 1);
        }
      };
      walk("", 0);
      return out;
    }
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 20; round++) {
      const count = 50 + rnd(250);
      const order: [string, string, number][] = Array.from({ length: count }, (_, i) => {
        const pick = rnd(10);
        // Mostly a node before it, sometimes one after it, itself, none, or one never sent.
        const relative = pick < 6 && i ? `N${rnd(i)}` : pick === 6 ? `N${rnd(count)}` : pick === 7 ? `N${i}` : pick === 8 ? "" : "GONE";
        return [`N${i}`, relative, rnd(7)];
      });
      const { screens } = feed([[1, message([...screenHead({ title: "Tree" }), rfcItem(6, treeCall(order)), END], { compress: true })]]);
      expect(treeOf(screens[0]).map((n) => `${n.key}@${n.depth}<${n.parent}`)).toEqual(before(order));
    }
  });
});
