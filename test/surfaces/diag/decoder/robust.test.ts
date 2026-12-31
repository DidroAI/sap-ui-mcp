/**
 * The decoder on damaged and unusual traffic: lost and garbled bytes, joining
 * in the middle, odd chunking, several modes, large messages, and a fuzz run.
 * All streams are synthetic (test/surfaces/diag/decoder/build.ts).
 */
import { describe, expect, test } from "bun:test";
import { MAX_OBJECTS } from "../../../../src/surfaces/diag/decoder/budget.js";
import { MAX_DEPTH } from "../../../../src/surfaces/diag/decoder/classic.js";
import type { Controls } from "../../../../src/surfaces/diag/decoder/controls.js";
import { DiagDecoder, MAX_HELD } from "../../../../src/surfaces/diag/decoder/decoder.js";
import type { DiagScreen } from "../../../../src/surfaces/diag/decoder/screen.js";
import { diagView } from "../../../../src/surfaces/diag/decoder/view.js";
import { NiFramer } from "../../../../src/surfaces/diag/decoder/wire.js";
import { cpuMs } from "../../../helpers/cpu.js";
import { areaLevel, areaName, END, elem, elementList, idItem, keys, menus, message, Queue, RESET, rfcCall, rfcItem, screenHead, sessionInfo, tableControl, title, windowStart } from "./build.js";

type Rec = [0 | 1, Buffer];

const act = (command: string, mode = 0): Rec => [0, message([idItem(0x0c, 0x04, command), END], { info: 0, mode })];
/** The slow, quadratic versions took minutes; a busy CI runner takes over 3 s for the linear ones. */
const QUICK = 15_000;
/** Fixed CPU work near bun's 5 s default on a macOS runner: bun's limit above QUICK, so a timed test fails on its bound, not on bun's timer. */
const HEAVY = { timeout: QUICK + 5_000 };

function screen(name: string, o: { mode?: number; compress?: boolean; more?: Buffer[] } = {}): Rec {
  const body = [...screenHead({ title: name }), ...(o.more ?? []), RESET, elementList(elem.label(1, 1, name), elem.field(1, 20, `${name} value`, { width: 16 }), elem.name(1, 20, "ZF-VALUE"))];
  return [1, message([...body, END], { mode: o.mode ?? 0, compress: o.compress ?? false })];
}

/** A large screen sent inside an RFC call, in two parts, as SAP does for big screens. */
function largeScreen(): Rec[] {
  const inner = Buffer.concat([...screenHead({ title: "Large", program: "ZBIG", dynpro: "0200" }), RESET, elementList(...Array.from({ length: 40 }, (_, i) => elem.label(i % 20, (i >> 1) * 4, `L${i}`)))]);
  const blob = rfcCall("GUICORE_BLOB_DIAG_PARSER", { STREAM: inner });
  const cut = Math.floor(blob.length / 2);
  return [
    [1, message([sessionInfo(0x02, "XYZ"), rfcItem(4, blob.subarray(0, cut)), END], { compress: true })],
    [0, message([rfcItem(4, Buffer.alloc(0)), END], { info: 0 })],
    [1, message([rfcItem(6, blob.subarray(cut)), END], { info: 2, compress: true })],
    [1, message([], { info: 1 })],
  ];
}

/** Steps whose damage the tests look at; then the tail, two clean steps the decoder must read whatever came before. */
const BODY: Rec[] = [
  [0, message([idItem(0x0c, 0x04, "/nZT01"), END], { info: 0, dp: true })],
  screen("One", { compress: true }),
  act("/00"),
  screen("Two", { more: [menus(1, [[[1], "Order"]]), keys(4, [[3, "Back"]])] }),
  act("/00"),
  ...largeScreen(),
  act("/00", 1),
  screen("Other mode", { mode: 1 }),
  act("/00"),
  screen("Three", { compress: true }),
];
/** The last screen sends its menus and keys again, as SAP does when the GUI status changes. */
const TAIL: Rec[] = [act("/00"), screen("Last", { compress: true }), act("/00"), screen("Final", { more: [menus(1, [[[1], "Order"]]), keys(4, [[3, "Back"]])] })];
const SESSION = [...BODY, ...TAIL];

function feed(recs: Rec[], split?: (b: Buffer) => Buffer[]): { decoder: DiagDecoder; screens: DiagScreen[] } {
  const decoder = new DiagDecoder();
  const screens: DiagScreen[] = [];
  decoder.onScreen = (s) => {
    diagView(s); // the view must build on whatever the decoder made
    screens.push(s);
  };
  for (const [dir, bytes] of recs) for (const piece of split ? split(bytes) : [bytes]) decoder.push(dir, piece);
  return { decoder, screens };
}

const clean = feed(SESSION);
const finalScreen = (d: DiagDecoder) => d.screen(0);
/** What the last screen shows, without the step counter (a lost step changes it). */
const shown = (s: DiagScreen | undefined) => (s ? diagView({ ...s, step: 0 }) : "");
const cleanEnd = finalScreen(clean.decoder) as DiagScreen;

/**
 * The decoder read the last screen again after the damage: its classic part
 * (sent in full at every step) is as without damage, and the whole view is
 * too, unless the screen says that parts of it may be old (menus and keys
 * are only sent when they change, so a lost change stays lost).
 */
function recovered(d: DiagDecoder): boolean {
  const end = finalScreen(d);
  if (end?.windows[0]?.title !== "Final") return false;
  if (JSON.stringify(end.windows[0]?.elements) !== JSON.stringify(cleanEnd.windows[0]?.elements)) return false;
  return end.damaged === true || shown(end) === shown(cleanEnd);
}

/** A copy of the records with `count` bytes removed at `offset` of record `r`. */
function without(recs: Rec[], r: number, offset: number, count = 1): Rec[] {
  return recs.map(([dir, b], i) => (i === r ? [dir, Buffer.concat([b.subarray(0, offset), b.subarray(offset + count)])] : [dir, b]));
}

test("the synthetic session reads clean, in any chunks", () => {
  expect(clean.screens.map((s) => s.windows[s.windows.length - 1]?.title)).toEqual(["One", "Two", "Large", "Other mode", "Three", "Last", "Final"]);
  expect(clean.screens.some((s) => s.damaged)).toBe(false);
  expect(clean.decoder.losses).toBe(0);
  const views = clean.screens.map((s) => diagView(s));
  // split each record in two at every byte boundary, and in 1-byte chunks
  let splits = 0;
  for (const [, bytes] of SESSION)
    for (let at = 1; at < bytes.length; at++) {
      const split = feed(SESSION, (b) => (b === bytes ? [b.subarray(0, at), b.subarray(at)] : [b]));
      expect(split.screens.map((s) => diagView(s))).toEqual(views);
      splits++;
    }
  expect(splits).toBeGreaterThan(2000);
  const ones = feed(SESSION, (b) => Array.from({ length: b.length }, (_, i) => b.subarray(i, i + 1)));
  expect(ones.screens.map((s) => diagView(s))).toEqual(views);
}, HEAVY);

describe("lost and garbled bytes", () => {
  test("one byte lost anywhere: never throws, the loss is noticed, and the screens after it read as without the loss", () => {
    let checked = 0;
    for (const [r, [, bytes]] of BODY.entries())
      for (let offset = 0; offset < bytes.length; offset++) {
        const { decoder, screens } = feed(without(SESSION, r, offset));
        expect(recovered(decoder)).toBe(true);
        expect(decoder.losses > 0 || screens.some((s) => s.damaged)).toBe(true);
        checked++;
      }
    expect(checked).toBeGreaterThan(1000);
  }, HEAVY);

  test("the screen right after a loss says so, in the model and in the view", () => {
    // lose a byte in the middle of the compressed screen "Three": its message no longer decompresses
    const r = BODY.length - 1;
    const { screens } = feed(without(SESSION, r, 40));
    const hit = screens.find((s) => s.damaged);
    expect(hit).toBeDefined();
    expect(diagView(hit as DiagScreen)).toContain("note  bytes were lost on the connection");
    expect(screens.at(-1)?.windows[0]?.title).toBe("Final");
    expect(diagView(screens.at(-1) as DiagScreen)).not.toContain("bytes were lost");
  });

  test("a garbled length (too long, too short, past the limit) does not swallow the frames after it", () => {
    for (const [r, [, bytes]] of BODY.entries()) {
      if (bytes.length < 8) continue;
      for (const [at, mask] of [
        [0, 0x80],
        [1, 0x08],
        [2, 0x01],
        [3, 0x02],
      ] as const) {
        const b = Buffer.from(bytes);
        b[at] = (b[at] as number) ^ mask;
        const recs = SESSION.map((x, i): Rec => (i === r ? [x[0], b] : x));
        const { decoder } = feed(recs);
        expect(recovered(decoder)).toBe(true);
      }
    }
  });

  test("a whole lost frame: the next steps still read", () => {
    for (let r = 0; r < BODY.length; r++) {
      // A whole frame lost leaves no trace in the framing: the screens after it read, but nothing can say that a menu change was lost.
      const { decoder } = feed(SESSION.filter((_, i) => i !== r));
      expect(finalScreen(decoder)?.windows[0]?.elements).toEqual(cleanEnd.windows[0]?.elements as never);
    }
  });
});

test("joining in the middle of a connection, at any byte: the next full screen reads", () => {
  const stream = SESSION.slice(0, BODY.length);
  for (const [r, [, bytes]] of stream.entries())
    for (let offset = 0; offset < bytes.length; offset += 3) {
      const late: Rec[] = [[stream[r]?.[0] as 0 | 1, bytes.subarray(offset)], ...SESSION.slice(r + 1)];
      const { decoder, screens } = feed(late);
      expect(recovered(decoder)).toBe(true);
      // joined inside a frame of the server: the first screen may lack what came before, and says so
      if (offset > 0 && stream[r]?.[0] === 1) expect(screens[0]?.damaged).toBe(true);
    }
});

describe("unusual but valid traffic", () => {
  test("several modes, with an RFC call of one mode cut into parts around a screen of the other", () => {
    const [part, ack, last, done] = largeScreen() as [Rec, Rec, Rec, Rec];
    const { decoder, screens } = feed([part, screen("Mode two", { mode: 2 }), ack, last, act("/00", 2), screen("Mode two again", { mode: 2 }), done]);
    expect(screens.map((s) => [s.mode, s.windows[0]?.title])).toEqual([
      [2, "Mode two"],
      [2, "Mode two again"],
      [0, "Large"],
    ]);
    expect(decoder.screen(0)?.windows[0]?.elements.length).toBe(40);
    expect(decoder.notes.size).toBe(0);
  });

  test("a large screen: a compressed message over 64 KB, and an RFC call in many parts", () => {
    const labels = Array.from({ length: 3000 }, (_, i) => elem.label(i % 200, (i % 7) * 12, `Label number ${i}`));
    const items = [...screenHead({ title: "Big" }), RESET, elementList(...labels), END];
    expect(Buffer.concat(items).length).toBeGreaterThan(65536);
    const big = message(items, { compress: true });
    // an RFC parameter holds at most 64 KB: the inner stream is smaller, the call in many parts all the same
    const inner = Buffer.concat([...screenHead({ title: "Parts" }), RESET, elementList(...labels.slice(0, 1500))]);
    const blob = rfcCall("GUICORE_BLOB_DIAG_PARSER", { STREAM: inner });
    expect(blob.length).toBeGreaterThan(50_000);
    const recs: Rec[] = [[1, big]];
    const size = 1000;
    for (let i = 0; i < blob.length; i += size) {
      const lastPart = i + size >= blob.length;
      recs.push([1, message([rfcItem(lastPart ? 6 : 4, blob.subarray(i, i + size)), END], { info: lastPart ? 2 : 0, compress: true })]);
      if (!lastPart) recs.push([0, message([rfcItem(4, Buffer.alloc(0)), END], { info: 0 })]);
    }
    recs.push([1, message([], { info: 1 })]);
    const { screens } = feed(recs, (b) => Array.from({ length: Math.ceil(b.length / 1460) }, (_, i) => b.subarray(i * 1460, (i + 1) * 1460)));
    expect(screens.map((s) => [s.windows[0]?.title, s.windows[0]?.elements.length])).toEqual([
      ["Big", 3000],
      ["Parts", 1500],
    ]);
  });

  test("what the decoder does not know is on the screen it was met on, then gone", () => {
    const odd = screen("Odd", { more: [idItem(0x33, 0x01, "?"), RESET, elementList(elem.unknown(2, 1, "strange"))] });
    const { decoder, screens } = feed([odd, act("/00"), screen("Plain")]);
    expect(screens[0]?.unread).toEqual(["item 10/33/01", "element type 99"]);
    expect(diagView(screens[0] as DiagScreen)).toContain("note  SAP sent something with this screen that this reader cannot read yet (item 10/33/01; element type 99); everything else is shown");
    expect(screens[1]?.unread).toBeUndefined();
    expect(diagView(screens[1] as DiagScreen)).not.toContain("note");
    expect(decoder.notes.get("element type 99")).toBe(1);
  });
});

describe("bounded memory", () => {
  test("a frame announced longer than the limit is taken as garbled; the framer holds little", () => {
    const framer = new NiFramer();
    const huge = Buffer.from([0x7f, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1]); // 2 GB, then a header
    framer.read(huge);
    for (let i = 0; i < 200; i++) framer.read(Buffer.alloc(65536, i));
    expect(framer.buffered).toBeLessThan(2 << 20);
    const after = framer.read(message([...screenHead({ title: "After" }), END]));
    expect(after.some((e) => "payload" in e)).toBe(true);
    expect(after.some((e) => "lost" in e)).toBe(true);
  });

  test("garbage for a long time: the framer never holds more than about a megabyte, and the notes stay few", () => {
    const decoder = new DiagDecoder();
    let seed = 1;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    let most = 0;
    for (let i = 0; i < 400; i++) {
      const junk = Buffer.alloc(8192);
      for (let j = 0; j < junk.length; j++) junk[j] = rnd() & 0xff;
      // now and then a lone zero run, which looks like the start of a length
      if (i % 7 === 0) junk.fill(0, 100, 103);
      decoder.push(1, junk);
      most = Math.max(most, (decoder as unknown as { framers: NiFramer[] }).framers[1]?.buffered ?? 0);
    }
    expect(most).toBeLessThan((1 << 20) + 65536);
    decoder.push(1, screen("Back")[1]);
    expect(decoder.screen()?.windows[0]?.title).toBe("Back");
    expect(decoder.notes.size).toBeLessThanOrEqual(201);
  });
});

describe("bounded memory: what one message may unpack and make", () => {
  test("a call whose table would unpack to a million one-byte rows: not read, said on the screen, the bytes left as they came, the next screen read", () => {
    const call = rfcCall("OLE_FLUSH_CALL", {}, [{ name: "VERBS", rowLength: 1, rows: [Buffer.alloc(1 << 20)], packed: true }]);
    const bomb: Rec = [1, message([...screenHead({ title: "Bomb" }), rfcItem(6, call), RESET, elementList(elem.label(1, 1, "Bomb")), END], { compress: true })];
    const copy = Buffer.from(bomb[1]);
    const { screens } = feed([bomb, act("/00"), screen("After")]);
    expect(bomb[1].equals(copy)).toBe(true);
    expect(screens[0]?.windows[0]?.elements.map((e) => e.text)).toEqual(["Bomb"]);
    expect(screens[0]?.unread).toContain(`table VERBS of OLE_FLUSH_CALL: 1048576 rows, more than one message may make (${MAX_OBJECTS} parts): not read`);
    expect(screens[1]?.windows[0]?.title).toBe("After");
    expect(screens[1]?.unread).toBeUndefined();
  });

  test("a table control of 65,535 columns and rows of one byte each: the cells made stay within the budget", () => {
    const head = Buffer.alloc(13);
    head.writeUInt16BE(0xffff, 11);
    const rows = Array.from({ length: 20 }, () => idItem(0x09, 0x08, "x"));
    const { screens } = feed([[1, message([...screenHead({ title: "Wide" }), RESET, idItem(0x09, 0x0e, head), ...rows, END], { compress: true })]]);
    const t = screens[0]?.windows[0]?.tables[0];
    expect(t?.columns.length).toBe(0xffff);
    expect((t?.columns.length ?? 0) + (t?.rows.reduce((n, r) => n + r.cells.length, 0) ?? 0)).toBeLessThanOrEqual(MAX_OBJECTS);
    expect(t?.rows.length).toBe(2);
    // The first row refused stops the table: said once.
    expect(screens[0]?.unread).toContain(`table : rows not read: more than one message may make (${MAX_OBJECTS} parts)`);
  });

  test("a data provider table whose fields times rows ask for more cells than a message may make is not read", () => {
    const q = new Queue();
    const fields = Array.from({ length: 600 }, (_, i) => ({ name: `F${i}`, length: 1, type: "C" as const }));
    q.table("SAPR3://ZBIG", fields, Array.from({ length: 600 }, () => []));
    const { screens } = feed([[1, message([...screenHead({ title: "Cells" }), rfcItem(6, q.build()), RESET, elementList(elem.label(1, 1, "Cells")), END], { compress: true })]]);
    expect(screens[0]?.unread).toContain(`data provider table of 600 rows and 600 fields not read: more than one message may make (${MAX_OBJECTS} parts)`);
  });
});

describe("bounded memory and time: what a message makes of what the window holds", () => {
  test(`areas nested more than ${MAX_DEPTH} deep: not followed, what they hold not read, said; after a reset read again`, () => {
    // Each level with an element list: every element held the names of its whole chain (K levels, K²/2 slots).
    const levels = Array.from({ length: 3000 }, (_, i) => [areaLevel(0x0a, 0, 0, 10, 10), areaName(`C${i}`), elementList(elem.label(0, 0, `L${i}`))]).flat();
    const { screens } = feed([[1, message([...screenHead({ title: "Deep" }), ...levels, RESET, elementList(elem.label(1, 1, "After"), elem.label(2, 1, "Too")), END], { compress: true })]]);
    const w = screens[0]?.windows[0];
    expect(w?.elements.length).toBe(MAX_DEPTH + 2);
    expect(Math.max(...(w?.elements ?? []).map((e) => e.path.length))).toBe(MAX_DEPTH);
    expect(w?.containers.length).toBe(MAX_DEPTH);
    expect(w?.elements.slice(-2).map((e) => [e.text, e.path])).toEqual([
      ["After", []],
      ["Too", []],
    ]);
    expect(screens[0]?.unread).toContain(`areas nested more than ${MAX_DEPTH} deep: what they hold not read`);
  });

  test("a button, frame or tab too short for its type: read as other, the rest of its list still read", () => {
    const short = (etype: number) => Buffer.from([0, 15, 0, 0, etype, 0, 1, 0, 0, 1, 0, 1, 0, 0x41, 0x42]);
    const list = (...l: Buffer[]) => idItem(0x09, 0x02, Buffer.concat(l), true);
    const { screens } = feed([[1, message([...screenHead({ title: "Short" }), RESET, list(short(115), short(127), elem.label(2, 1, "After")), idItem(0x09, 0x10, Buffer.concat([short(116), elem.label(3, 1, "Tabs")])), END])]]);
    expect(screens[0]?.windows[0]?.elements.map((e) => [e.kind, e.text])).toEqual([
      ["other", "AB"],
      ["other", "AB"],
      ["label", "After"],
      ["label", "Tabs"],
    ]);
    expect(screens[0]?.unread).toEqual(expect.arrayContaining(["element type 115 breaks off", "element type 127 breaks off", "tab breaks off"]));
  });

  /** `n` labels without text at one place, in one element list. */
  const labels = (n: number, row: number, col: number): Buffer => {
    const one = Buffer.from([0, 13, 0, 0, 0x84, 0, 1, 0, row >> 8, row & 0xff, col >> 8, col & 0xff, 1]);
    return idItem(0x09, 0x02, Buffer.concat(Array.from({ length: n }, () => one)), true);
  };
  /** CPU time, not wall time (helpers/cpu.ts): a busy runner that deschedules the test does not count, a quadratic decoder does. */
  const timed = (recs: Rec[]): { screens: DiagScreen[]; ms: number } => {
    let screens: DiagScreen[] = [];
    const ms = cpuMs(() => {
      screens = feed(recs).screens;
    });
    return { screens, ms };
  };
  // Each item looked through all a window held: a few KB of traffic stalled the router for minutes.

  test("focus items find their element without visiting every element", () => {
    const focus = idItem(0x09, 0x0b, [1, 0, 1, 0, 1]);
    const { screens, ms } = timed([[1, message([...screenHead({ title: "Focus" }), labels(100_000, 0, 0), ...Array.from({ length: 100_000 }, () => focus), END], { compress: true })]]);
    expect(screens[0]?.windows[0]?.elements.length).toBe(100_000);
    expect(ms).toBeLessThan(QUICK);
  }, HEAVY);

  test("in an update, an element sent anew finds the one it replaces without visiting every element", () => {
    const { screens, ms } = timed([[1, message([...screenHead({ title: "Update" }), labels(30_000, 0, 0), windowStart({ update: true }), labels(30_000, 1, 1), END], { compress: true })]]);
    expect(screens[0]?.windows[0]?.elements.length).toBe(60_000);
    expect(ms).toBeLessThan(QUICK);
    // Replaced: the carried ones at the place go, in order, the others stay.
    const again = feed([[1, message([...screenHead({ title: "Update" }), elementList(elem.label(0, 0, "A"), elem.label(1, 0, "B"), elem.label(0, 0, "C"), elem.label(2, 0, "D")), windowStart({ update: true }), elementList(elem.label(0, 0, "a"), elem.label(0, 0, "c"), elem.label(0, 0, "x")), END])]]);
    expect(again.screens[0]?.windows[0]?.elements.map((e) => e.text)).toEqual(["B", "D", "a", "c", "x"]);
  }, HEAVY);

  test("in an update, element lists move what moves with their area without visiting every element", () => {
    const empty = idItem(0x09, 0x02, Buffer.alloc(0));
    const { screens, ms } = timed([[1, message([...screenHead({ title: "Lists" }), labels(60_000, 0, 0), windowStart({ update: true }), ...Array.from({ length: 60_000 }, () => empty), END], { compress: true })]]);
    expect(screens[0]?.windows[0]?.elements.length).toBe(60_000);
    expect(ms).toBeLessThan(QUICK);
  }, HEAVY);

  test("control areas, menu entries and the cells SAP GUI sends are looked up, not looked for", () => {
    const n = 60_000;
    const areas = Array.from({ length: n }, (_, i) => [RESET, areaLevel(0x0a, 0, 0, 10, 10), areaName(`C${i}`)]).flat();
    const tops = menus(1, Array.from({ length: n }, () => [[1], "Top"] as [number[], string]));
    const subs = menus(2, Array.from({ length: n }, () => [[2, 1], "Lost"] as [number[], string]));
    const table = tableControl({ program: "ZP", name: "TC", title: "Rows", columns: [{ name: "F", title: "F", width: 4 }], rows: Array.from({ length: n }, () => ({ values: ["x"] })) });
    const more = { compress: true, info: 2 };
    const t0 = performance.now();
    const { decoder, screens } = feed([
      [1, message([...screenHead({ title: "Many" }), ...areas, END], more)],
      [1, message([tops, subs, END], more)],
      [1, message([RESET, ...table, END], { compress: true })],
    ]);
    // SAP GUI sends cells of lines past the table's rows: each looked for among all of them.
    const cells = Buffer.concat(Array.from({ length: n }, () => Buffer.from([0xea, 0x60, 0, 1, 0x65, 0x79, 0])));
    decoder.push(0, message([RESET, idItem(0x09, 0x09, cells, true), END], { info: 0 }));
    const ms = performance.now() - t0;
    expect(screens[0]?.windows[0]?.containers.length).toBe(n);
    // An entry whose menu is not there goes on the bar.
    expect(screens[0]?.windows[0]?.menus.length).toBe(2 * n);
    expect(decoder.sentCells(0).length).toBe(n);
    expect(ms).toBeLessThan(QUICK);
  }, HEAVY);

  test("the value help control and the grid there are are kept as controls are made, not looked for among all", () => {
    const decoder = new DiagDecoder();
    let id = 100_000;
    for (let m = 0; m < 10; m++) {
      const q = new Queue();
      const gui = q.object("2-");
      const type = q.value("SAPGUI.ContainerCtrl.1");
      for (let i = 0; i < 9_000; i++) q.verb(gui, "CreateControl", "C", [id++, { at: type }]);
      decoder.push(1, message([...screenHead({ title: "Fill" }), rfcItem(6, q.build()), END]));
    }
    // Each control made dropped what was found; each createTab then looked through every control (verbs up to 9999).
    const q = new Queue();
    const gui = q.object("2-");
    const nobody = q.object("NOBODY");
    const [grid, tab, hits] = [q.value("SAPGUI.GridViewCtrl.1"), q.value("SAP.TABControl.1"), q.value("Hits")];
    for (let i = 0; i < 4_900; i++) {
      q.verb(gui, "CreateControl", "C", [id++, { at: i === 3_000 ? tab : grid }]);
      q.verb(nobody, "createTab", "C", [i === 4_899 ? "Last hits" : { at: hits }]);
    }
    const t0 = performance.now();
    decoder.push(1, message([...screenHead({ title: "Pairs" }), rfcItem(6, q.build()), END], { compress: true }));
    expect(performance.now() - t0).toBeLessThan(QUICK);
    const controls = (decoder as unknown as { modes: Map<number, { controls: { controls: Map<number, { type: string; title?: string }> } }> }).modes.get(0)?.controls.controls;
    expect(controls?.size).toBe(94_900);
    // The last value help control made took the captions after it.
    expect([...(controls?.values() ?? [])].find((c) => c.type === "SAP.TABControl.1")?.title).toBe("Last hits");
  }, HEAVY);

  test("in an update, element lists under a deep chain of long names join the chain once, not once a list", () => {
    const long = (i: number) => String.fromCharCode(65 + (i % 26)).repeat(2040) + i;
    const deep = Array.from({ length: MAX_DEPTH }, (_, i) => [areaLevel(0x03, 0, 0, 10, 10), areaName(long(i))]).flat();
    const empty = idItem(0x09, 0x02, Buffer.alloc(0));
    const run = (chain: Buffer[]) => timed([[1, message([...screenHead({ title: "Deep" }), RESET, ...chain, elementList(elem.label(0, 0, "x")), windowStart({ update: true }), RESET, ...chain, ...Array.from({ length: 250_000 }, () => empty), END], { compress: true })]]);
    const short = run(Array.from({ length: MAX_DEPTH }, (_, i) => [areaLevel(0x03, 0, 0, 10, 10), areaName(`N${i}`)]).flat());
    const lists = run(deep);
    expect(lists.screens[0]?.windows[0]?.elements.map((e) => e.text)).toEqual(["x"]);
    // Round 2 joined 64 KB of names for each list: 3 s for 7 KB of traffic, 60 times the same lists under short names.
    expect(lists.ms).toBeLessThan(3 * short.ms + 250);
    // A chain renamed before each list is joined anew each time: from the budget.
    const renamed = Array.from({ length: 50_000 }, (_, i) => [areaName(`N${i}`), empty]).flat();
    const again = timed([[1, message([...screenHead({ title: "Renamed" }), RESET, ...deep, elementList(elem.label(0, 0, "x")), windowStart({ update: true }), RESET, ...deep, ...renamed, END], { compress: true })]]);
    expect(again.screens[0]?.unread?.some((u) => u.startsWith("element list not read"))).toBe(true);
    expect(again.ms).toBeLessThan(QUICK);
  }, HEAVY);

  test("a table control's rows: what a row may not make is refused before it is built, and the rows after it too", () => {
    const head = Buffer.alloc(13);
    head.writeUInt16BE(0xffff, 11);
    const row = idItem(0x09, 0x08, "x");
    const { screens, ms } = timed([[1, message([...screenHead({ title: "Wide" }), RESET, idItem(0x09, 0x0e, head), ...Array.from({ length: 40_000 }, () => row), END], { compress: true })]]);
    expect(screens[0]?.windows[0]?.tables[0]?.rows.length).toBe(2);
    expect(ms).toBeLessThan(QUICK);
  }, HEAVY);
});

describe("bounded memory: what the modes hold across messages", () => {
  const DROPPED = `what mode 0 held grew past ${MAX_HELD} parts: dropped, read anew from the next screens`;
  const SHED = "grid 116: its oldest rows dropped, more than one connection may hold: scroll back to them or refresh to have SAP send them again";
  const held = (d: DiagDecoder) => [...(d as unknown as { modes: Map<number, { weight(): number }> }).modes.values()].reduce((n, m) => n + m.weight(), 0);

  test("grid columns from one message times rows from another: before the screen is given out its oldest rows go until it fits, the grid stays, the next screen is read", () => {
    // A field catalog of 5,000 columns, then 20,000 rows of one cell each: within each message's budget, 100 million cells once given out.
    const catalog = new Queue();
    const gui = catalog.object("2-");
    const grid = catalog.verb(gui, "CreateControl", "C", [116, "SAPGUI.GridViewCtrl.1", 0, 0], true);
    catalog.table("SAPR3://CATALOG", [{ name: "1", length: 1, type: "C" }], Array.from({ length: 5000 }, () => ["c"]));
    const fieldCatalog = catalog.verb(catalog.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://CATALOG"], true);
    catalog.verb(gui, "AssignProperty2", "C", [{ at: fieldCatalog }, "r3TableAutoObj", { at: grid }, "InfoTable"]);
    const cells = new Queue();
    const shell = cells.object("2-");
    const fields = [{ name: "1", length: 4, type: "I" as const }, { name: "2", length: 4, type: "I" as const }, { name: "4", length: 1, type: "C" as const }];
    cells.table("SAPR3://CELLS", fields, Array.from({ length: 20_000 }, (_, i) => [1, i + 1, "x"]));
    const packet = cells.verb(cells.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://CELLS"], true);
    const dp = cells.verb(cells.object("2-"), "CreateObject", "C", ["SAP.DataPOnDemand.1"], true);
    cells.verb(dp, "Handle", "S", [3]);
    cells.verb(dp, "InsertPacket", "C", [1, { at: packet }]);
    cells.verb(shell, "AssignDataObjToShell", "C", [3, 116]);
    cells.verb(shell, "AssignProperty2", "C", [{ at: dp }, "", { at: cells.object(116) }, "DataTableOnDemand"]);
    const steps: Rec[] = [
      [1, message([...screenHead({ title: "Grid" }), END], { info: 2 })],
      [1, message([rfcItem(0, catalog.build()), END], { compress: true, info: 2 })],
      [1, message([rfcItem(6, cells.build()), END], { compress: true, info: 2 })],
      [1, message([END])],
    ];
    const { decoder, screens } = feed([...steps, act("/00"), screen("After")]);
    expect(decoder.notes.get(DROPPED)).toBeUndefined();
    expect(decoder.notes.get(SHED)).toBeGreaterThan(0);
    expect(screens.map((s) => s.windows[0]?.title)).toEqual(["Grid", "After"]);
    expect(screens[0]?.unread?.some((u) => u.startsWith(SHED))).toBe(true);
    const rows = screens[0]?.windows[0]?.controls.find((c) => c.id === 116)?.grid?.rows ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(20_000);
    // The newest rows are kept.
    expect(rows.at(-1)?.index).toBe(19_999);
    expect(held(decoder)).toBeLessThanOrEqual(MAX_HELD);
  });

  test("grids made and destroyed one after another: those destroyed are not held nor weighed with the mode", () => {
    const decoder = new DiagDecoder();
    const unread: string[] = [];
    decoder.onScreen = (x) => unread.push(...(x.unread ?? []));
    const controls = () => (decoder as unknown as { modes: Map<number, { controls: Controls }> }).modes.get(0)?.controls;
    const weights: number[] = [];
    let id = 1000;
    for (let round = 0; round < 66; round++) {
      const q = new Queue();
      const gui = q.object("2-");
      const grid = q.value("SAPGUI.GridViewCtrl.1");
      if (round > 0) q.verb(gui, "DestroyControl", "C", [id - 1]);
      q.verb(gui, "CreateControl", "C", [id++, { at: grid }]);
      decoder.push(1, message([...screenHead({ title: `Report ${round}` }), rfcItem(6, q.build()), END], { compress: true }));
      // The rows of each report: put in place, as many messages would.
      const c = controls()?.controls.get(id - 1);
      for (let r = 0; r < 3000; r++) c?.grid?.cells.set(r, new Map(Array.from({ length: 5 }, (_, k) => [k, `value ${r}`])));
      weights.push(held(decoder));
    }
    expect(controls()?.controls.size).toBe(1);
    expect(unread.filter((u) => u === DROPPED || u.includes("oldest rows dropped"))).toEqual([]);
    // Round 2 kept each destroyed grid, rows and all, until 66 were made: the mode grew past MAX_HELD.
    expect(Math.max(...weights)).toBeLessThan(2 * (weights[0] ?? 0));
  });

  test("a value help's columns from one call times its hits from another: counted against the second message, not read", () => {
    const make = new Queue();
    make.verb(make.object("2-"), "CreateControl", "C", [115, "SAP.TABControl.1", 0, 11], true);
    const cols = new Queue();
    const help = cols.object(8);
    cols.table("SAPR3://COLS", [{ name: "FIELDNAME", length: 1, type: "C" }, { name: "SCRTEXT", length: 1, type: "C" }], Array.from({ length: 2000 }, () => ["F", "T"]));
    cols.verb(cols.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://COLS"]);
    cols.verb(help, "setResultTableCols", "C", [{ at: cols.object("") }]);
    const hits = new Queue();
    const again = hits.object(8);
    hits.table("SAPR3://HITS", [{ name: "F", length: 1, type: "C" }], Array.from({ length: 200 }, () => ["x"]));
    hits.verb(hits.object("2-"), "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://HITS"]);
    hits.verb(again, "createResultDialog", "C", [{ at: hits.object("") }, 0, "", 0]);
    const { decoder } = feed([
      [1, message([...screenHead({ title: "Help" }), END], { info: 2 })],
      [1, message([rfcItem(0, make.build()), END], { compress: true, info: 2 })],
      [1, message([rfcItem(0, cols.build()), END], { compress: true, info: 2 })],
      [1, message([rfcItem(6, hits.build()), END], { compress: true })],
    ]);
    expect(decoder.notes.get(`hit list of 200 rows and 2000 columns not read: more than one message may make (${MAX_OBJECTS} parts)`)).toBe(1);
    expect(decoder.screen(0)?.windows[0]?.title).toBe("Help");
    // The 2,000 columns, not 400,000 cells.
    expect(held(decoder)).toBeLessThan(40_000);
  });

  test("a piece of an RFC call being joined is kept as a copy, not as a view of the whole message it came in", () => {
    const decoder = new DiagDecoder();
    decoder.push(1, message([rfcItem(4, Buffer.from("x")), title("".padEnd(4 << 20, "A")), END], { compress: true, info: 0 }));
    const pieces = (decoder as unknown as { modes: Map<number, { fragments: Buffer[][] }> }).modes.get(0)?.fragments[1] ?? [];
    expect(pieces.map((p) => p.toString())).toEqual(["x"]);
    expect(pieces[0]?.buffer.byteLength).toBeLessThan(1 << 16);
  });

  test("RFC calls being joined in several modes at once: 32 MB together at most", () => {
    const part = (mode: number): Rec => [1, message([rfcItem(4, Buffer.alloc(6 << 20)), END], { compress: true, info: 0, mode })];
    const { decoder } = feed([part(0), part(0), part(1), part(1), part(2), part(2)]);
    expect(decoder.notes.get(`RFC calls being joined longer than ${32 << 20} bytes together: this one not read`)).toBe(1);
    const joining = [...(decoder as unknown as { modes: Map<number, { fragmentBytes: number[] }> }).modes.values()].map((m) => m.fragmentBytes[1]);
    expect(joining).toEqual([12 << 20, 12 << 20, 0]);
  });

  test("elements added message after message to a window never sent anew: what is held stays bounded", () => {
    const one = Buffer.from([0, 13, 0, 0, 0x84, 0, 1, 0, 0, 1, 0, 1, 0]);
    const list = idItem(0x09, 0x02, Buffer.concat(Array.from({ length: 150_000 }, () => one)), true);
    const decoder = new DiagDecoder();
    decoder.push(1, message([...screenHead({ title: "Growing" }), END], { info: 2 }));
    let most = 0;
    const frame = message([RESET, list, END], { compress: true, info: 2 });
    for (let i = 0; i < 5; i++) {
      decoder.push(1, frame);
      most = Math.max(most, held(decoder));
    }
    expect(decoder.notes.get(DROPPED)).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(MAX_HELD + 4 * MAX_OBJECTS);
    decoder.push(1, screen("Back")[1]);
    expect(decoder.screen(0)?.windows[0]?.title).toBe("Back");
  }, HEAVY);
});

test("fuzz: truncations, bit flips, inserted and repeated bytes, random chunks: never throws, never hangs, and reads again", () => {
  let seed = Number(process.env.DIAG_FUZZ_SEED ?? 20261119);
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const runs = 400;
  let recoveredWhole = 0;
  let recoveredSplit = 0;
  const started = performance.now();
  for (let k = 0; k < runs; k++) {
    const recs = BODY.map(([d, b]): Rec => [d, Buffer.from(b)]);
    for (let m = 1 + rnd(3); m > 0; m--) {
      const r = rnd(recs.length);
      const [dir, b] = recs[r] as Rec;
      const at = rnd(Math.max(1, b.length));
      switch (rnd(4)) {
        case 0: // truncation
          recs[r] = [dir, b.subarray(0, at)];
          break;
        case 1: // bit flip
          if (b.length) b[at] = (b[at] as number) ^ (1 << rnd(8));
          break;
        case 2: // inserted bytes
          recs[r] = [dir, Buffer.concat([b.subarray(0, at), Buffer.from(Array.from({ length: 1 + rnd(6) }, () => rnd(256))), b.subarray(at)])];
          break;
        default: // a repeated piece
          recs[r] = [dir, Buffer.concat([b.subarray(0, at), b.subarray(Math.max(0, at - 1 - rnd(20)))])];
      }
    }
    const t = performance.now();
    const whole = feed([...recs, ...TAIL]);
    const split = feed([...recs, ...TAIL], (b) => {
      const out: Buffer[] = [];
      for (let i = 0; i < b.length; ) {
        const n = 1 + rnd(200);
        out.push(b.subarray(i, i + n));
        i += n;
      }
      return out;
    });
    expect(performance.now() - t).toBeLessThan(1000);
    if (recovered(whole.decoder)) recoveredWhole++;
    if (finalScreen(split.decoder)?.windows[0]?.title === "Final") recoveredSplit++;
  }
  expect(performance.now() - started).toBeLessThan(20_000);
  // Fed as the sender wrote it, the tail always reads. Cut at random, a garbled length can hold the tail
  // inside a frame that has not ended yet (until enough traffic follows): allowed, but rare.
  if (process.env.DIAG_FUZZ_REPORT) console.log(`fuzz: ${recoveredWhole} of ${runs} recovered fed whole, ${recoveredSplit} in random chunks`);
  expect(recoveredWhole).toBe(runs);
  expect(recoveredSplit).toBeGreaterThan(runs * 0.9);
});

describe("the NI framer", () => {
  const a = message([...screenHead({ title: "A" }), END]);
  const b = message([...screenHead({ title: "B" }), END], { compress: true });
  const c = message([...screenHead({ title: "C" }), END]);

  test("a byte lost inside a frame: that frame is handed out as suspect, the loss is counted, the next one is whole", () => {
    const framer = new NiFramer();
    const damaged = Buffer.concat([a.subarray(0, 30), a.subarray(31)]);
    const events = framer.read(Buffer.concat([damaged, b, c]));
    expect(events.map((e) => ("lost" in e ? `lost ${e.lost}` : e.suspect ? "suspect" : e.payload.length))).toEqual(["suspect", `lost ${b.length - 1}`, c.length - 4]);
    expect(framer.lost).toBe(b.length - 1);
  });

  test("a frame is held until the next one starts, unless the bytes end with it", () => {
    const framer = new NiFramer();
    expect(framer.read(Buffer.concat([a, b.subarray(0, 2)])).length).toBe(0);
    expect(framer.read(b.subarray(2)).map((e) => ("payload" in e ? e.payload.length : -1))).toEqual([a.length - 4, b.length - 4]);
  });
});

test("doctor counts what the decoders could not read", async () => {
  const { decodingCheck } = await import("../../../../src/surfaces/diag/index.js");
  expect(decodingCheck([])).toBeUndefined();
  const fine = feed(SESSION).decoder;
  expect(decodingCheck([{ decoder: fine }])).toEqual({ ok: true, check: "DIAG decoding", detail: "no traffic lost; everything read" });
  const hurt = feed(without(SESSION, 1, 30)).decoder;
  const check = decodingCheck([{ decoder: fine }, { decoder: hurt }]);
  expect(check?.ok).toBe(true);
  expect(check?.detail).toMatch(/^\d+ bytes lost or garbled in transit, 1 time\(s\): the decoder found its place again; \d+ note\(s\) on what was not read: /);
  const snc = new DiagDecoder();
  snc.push(1, Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from([0, 0, 0, 0, 0, 1, 0, 2, 1, 2, 3, 4])]));
  expect(decodingCheck([{ decoder: snc }])?.ok).toBe(false);
});
