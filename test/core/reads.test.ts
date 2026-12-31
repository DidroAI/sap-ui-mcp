/**
 * Reads that cost no second call (SAP-58): read steps inside sap_act, the rows a scroll brings into view, a
 * table cell read back, tolerant read arguments, and the 120-row cap with the exact call past it.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseBatch } from "../../src/act/batch.js";
import { compact } from "../../src/view/compact.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { cellReadBack, lookCall, pickColumns, readArgsOf, readCols, readRange, rowControls, scrollAddition, scrollAim, scrollAnswer } from "../../src/core/reads.js";
import { onlyColumns, type Page } from "../../src/view/rows.js";
import { type Action, ActionError, type Assessment, type LookOptions } from "../../src/core/types.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

// A synthetic table of 13 rows, 5 on the screen: no SAP data.
const ROWS = Array.from({ length: 13 }, (_, i) => `  row ${i}: Item=${(i + 1) * 10}; Material=M-${i}`);
const screen = (first = 0) =>
  [
    "TRANSACTION ZT05  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "Synthetic Items"',
    'ctxtZHDR-TYPE  field  Order Type = "OR"  (edit)',
    `tblZPROGITEMS  table  rows 13 (visible 5${first ? `, first ${first}` : ""})`,
    "  columns: 0 Item=txtZITM-POSNR, 1 Material=ctxtZITM-MATNR",
    ...ROWS.slice(first, first + 5),
    "btn[11]  button  Save (Ctrl+S)",
  ].join("\n");
/** What sap_look with the table's id and rows answers: the rows asked for. */
const table = (o: LookOptions) => {
  const from = o.rows?.from ?? 0;
  const to = Math.min(o.rows?.to ?? 12, 12);
  return ["tblZPROGITEMS  table  rows 13", ...ROWS.slice(from, to + 1), `  (rows ${from} to ${to} of 13)`].join("\n");
};
const SAVE_RISK = (a: Action): Assessment => (a.do === "key" && (a.key === 11 || a.key === "Save") ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

async function setup(write = "off") {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surface], code: false });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: screen(), lookId: table, assess: SAVE_RISK });
  return { surface, s, call };
}

describe("parseBatch: a look with an id, rows or cols is a read step", () => {
  test("[set, look id rows] yields the set and a read step with its arguments", () => {
    const steps = parseBatch([{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "GRID1", rows: "0-60", cols: "MATNR" }]);
    expect(steps.map((s) => [s.n, s.action.do as string, s.read] as unknown[])).toEqual([
      [1, "set", undefined],
      [2, "look", { id: "GRID1", rows: "0-60", cols: "MATNR" }],
    ]);
    expect(steps[0]?.show).toBe(false);
  });
  test("a bare look still shows the screen after the step before it; numbers and lists are taken as text", () => {
    const steps = parseBatch([{ do: "set", id: "ctxtA", value: "1" }, { do: "look" }, { do: "look", id: " 'TABLE' ", rows: 5, cols: ["POSNR", "MATNR"] }]);
    expect(steps[0]?.show).toBe(true);
    expect(steps[1]?.read).toEqual({ id: "TABLE", rows: "5", cols: "POSNR,MATNR" });
    expect(readArgsOf({ do: "look", diff: true })).toBeUndefined();
  });
  test("a bare look after a read step shows the screen after the action before the read, not the read", () => {
    const steps = parseBatch([{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "TABLE", rows: "0-5" }, { do: "look" }]);
    expect(steps.map((s) => [s.action.do as string, s.show])).toEqual([
      ["set", true],
      ["look", false],
    ]);
  });
});

describe("a read step inside sap_act", () => {
  test("answers what sap_look with the same arguments answers: the 13-row table's rows", async () => {
    const { call } = await setup();
    await call("sap_look");
    const alone = await call("sap_look", { id: "tblZPROGITEMS", rows: "0-12" });
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtZHDR-TYPE", value: "TA" }, { do: "look", id: "tblZPROGITEMS", rows: "0-12" }] });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(r.text).toContain(`--- 2. sap_look {"id":"tblZPROGITEMS","rows":"0-12"}\n${alone.text}\n---`);
    for (const row of ROWS) expect(r.text).toContain(row);
  });
  test("a single {do:look, id, rows} is sap_look with those arguments, not 'this is the screen'", async () => {
    const { call } = await setup();
    const alone = await call("sap_look", { id: "tblZPROGITEMS", rows: "2-4" });
    expect((await call("sap_act", { do: "look", id: "tblZPROGITEMS", rows: "2-4" })).text).toBe(alone.text);
  });
  test("a look beside actions with an id is a read after them", async () => {
    const { call } = await setup();
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtZHDR-TYPE", value: "TA" }], do: "look", id: "tblZPROGITEMS", rows: "0-1" });
    expect(r.error).toBe(false);
    expect(r.text).toContain('--- 2. sap_look {"id":"tblZPROGITEMS","rows":"0-1"}');
  });
  test("rows without an id read the only table of the screen, and say so", async () => {
    const { call } = await setup();
    const r = await call("sap_look", { rows: "'10-12'" });
    expect(r.text.split("\n")[0]).toBe('(no "id" sent: tblZPROGITEMS is the only control with rows on this screen)');
    expect(r.text).toContain(ROWS[12] as string);
  });
  test("a read of an id the screen does not have fails as sap_look would, and the actions after it do not run", async () => {
    const { surface, s, call } = await setup();
    s.lookId = (o) => {
      throw new Error(`No control "${o.id}" on this screen.`);
    };
    const r = await call("sap_act", { actions: [{ do: "look", id: "GONE" }, { do: "set", id: "ctxtZHDR-TYPE", value: "TA" }] });
    expect(r.text).toContain('1. sap_look {"id":"GONE"} could not read: No control "GONE" on this screen.');
    expect(r.text.split("\n")[0]).toContain("Action 2 did not run.");
    expect(surface.acts()).toEqual([]);
  });
  test("a read that fails names every step after it as not run: the reads before the next action too", async () => {
    const { surface, s, call } = await setup();
    s.lookId = (o) => {
      throw new Error(`No control "${o.id}" on this screen.`);
    };
    const r = await call("sap_act", { actions: [{ do: "look", id: "GONE" }, { do: "look", id: "ALSO" }, { do: "set", id: "ctxtZHDR-TYPE", value: "TA" }] });
    expect(r.text.split("\n")[0]).toEndWith("Actions 2 to 3 did not run.");
    expect(r.text).not.toContain("2. sap_look");
    expect(surface.acts()).toEqual([]);
  });
});

describe("a look step that changes the screen: the next action meets the screen as the look left it", () => {
  test("a look step that scrolls a table: the action after it is judged and run on the screen as the look left it", async () => {
    const surface = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const s = surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { view: "VA03 rows 0-9" });
    // Reading rows further down scrolls the table: the compact view now shows them.
    s.lookId = (o) => {
      s.view = `VA03 rows ${o.rows?.from ?? 0}-${o.rows?.to ?? 9}`;
      return `ONE ${o.id}`;
    };
    const r = (await client.callTool({
      name: "sap_act",
      arguments: { actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "tblITEMS", rows: "40-49" }, { do: "set", id: "ctxtB", value: "2" }] },
    })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(text).not.toContain("did not run");
    expect(text).toContain("Ran 3 actions");
    expect(surface.acts().map((x) => x.id)).toEqual(["ctxtA", "ctxtB"]);
  });

  for (const write of ["off", "on"] as const)
    test(`a look step that opens a popup ends the batch before the next action (SAP_WRITE=${write})`, async () => {
      const surface = new FakeSurface("webgui");
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surface], pollMs: 5 });
      const client = new Client({ name: "test", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const s = surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { view: "VA03 rows 0-9" });
      // Scrolling the table sent SAP a request, and SAP answered with a popup.
      s.lookId = (o) => {
        s.view = `VA03 rows 40-49\nWINDOW wnd[1]  "Delete item"\nbtnYES  Yes\nbtnNO  No`;
        return `ONE ${o.id}`;
      };
      const r = (await client.callTool({
        name: "sap_act",
        arguments: { actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "tblITEMS", rows: "40-49" }, { do: "key", key: 0 }] },
      })) as { isError?: boolean; content: { text?: string }[] };
      const text = r.content.map((c) => c.text ?? "").join("\n");
      expect(text).toContain("Ran 2 of 3");
      expect(text).toContain('a popup opened ("Delete item")');
      expect(surface.acts().map((x) => x.do)).toEqual(["set"]);
    });

  test("a look step that leaves an error in the status bar ends the batch before the next action", async () => {
    const surface = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const s = surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { view: "VA03 rows 0-9" });
    s.lookId = (o) => {
      s.view = `VA03 rows 40-49\nsbar  status  E: No more items`;
      return `ONE ${o.id}`;
    };
    const r = (await client.callTool({
      name: "sap_act",
      arguments: { actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "tblITEMS", rows: "40-49" }, { do: "set", id: "ctxtB", value: "2" }] },
    })) as { content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(text).toContain("Ran 2 of 3");
    expect(surface.acts().map((x) => x.id)).toEqual(["ctxtA"]);
  });
});

describe("a read of a window or of the status bar by its id", () => {
  test('"wnd[1]" is the screen, "sbar" its status line; another id still fails', async () => {
    const { s, call } = await setup();
    s.lookId = (o) => {
      throw new ActionError(`No control "${o.id}" on this screen.`);
    };
    expect((await call("sap_look", { id: "wnd[1]" })).text).toBe(screen());
    expect((await call("sap_look", { id: "sbar" })).text).toBe("sbar  status  (empty: no message)");
    s.view = `${screen()}\nsbar  status  W: Delivery date is in the past`;
    expect((await call("sap_act", { actions: [{ do: "look", id: "wnd[0]/sbar" }] })).text).toContain("sbar  status  W: Delivery date is in the past");
    expect((await call("sap_look", { id: "GONE" })).error).toBe(true);
  });
});

describe("the guard and read steps (AGENTS.md: a read never changes a write verdict)", () => {
  test("a batch of reads only runs under SAP_WRITE=off, and nothing is judged or acted", async () => {
    const { surface, call } = await setup("off");
    const r = await call("sap_act", { actions: [{ do: "look", id: "tblZPROGITEMS", rows: "0-4" }, { do: "look", rows: "5-9" }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain(ROWS[9] as string);
    expect(surface.log.filter((l) => l.op === "assess" || l.op === "act")).toEqual([]);
  });
  test("[save, look] is refused under off as [save] is, and the look does not run", async () => {
    // Each on a server of its own: a second refusal on the same session is said in brief.
    const other = await setup("off");
    await other.call("sap_look");
    const alone = await other.call("sap_act", { actions: [{ do: "key", key: 11 }] });
    const { surface, call } = await setup("off");
    await call("sap_look");
    const r = await call("sap_act", { actions: [{ do: "key", key: 11 }, { do: "look", id: "tblZPROGITEMS", rows: "0-4" }] });
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toBe(`${alone.text.split("\n")[0]?.replace("Ran 0 of 1 actions", "Ran 0 of 2 actions")} Action 2 did not run.`);
    expect(r.text).not.toContain("--- 2. sap_look");
    expect(surface.acts()).toEqual([]);
  });
  test("a look between two actions changes nothing in their verdicts: on, both run; off, the save is refused the same", async () => {
    const steps = (look: boolean) => [{ do: "set", id: "ctxtZHDR-TYPE", value: "TA" }, ...(look ? [{ do: "look", id: "tblZPROGITEMS", rows: "0-1" }] : []), { do: "key", key: 11 }];
    for (const write of ["on", "off"]) {
      const without = await setup(write);
      await without.call("sap_look");
      const a = await without.call("sap_act", { actions: steps(false) });
      const withLook = await setup(write);
      await withLook.call("sap_look");
      const b = await withLook.call("sap_act", { actions: steps(true) });
      expect([write, b.error]).toEqual([write, a.error]);
      expect(withLook.surface.acts()).toEqual(without.surface.acts());
      expect(withLook.surface.log.filter((l) => l.op === "assess").map((l) => l.action)).toEqual(without.surface.log.filter((l) => l.op === "assess").map((l) => l.action));
      if (write === "off") expect(b.text.split("\n")[0]).toContain("was refused: this action may write to SAP (key 11: Save) and writes are off.");
    }
  });
  test("a screen change before a read: the read runs, then the batch stops before the next action as it would have", async () => {
    const { s, surface, call } = await setup("on");
    await call("sap_look");
    s.onAct = (a, x) => {
      // The next screen has no Order Type field: the set was written for the screen before.
      if (a.do === "key") x.view = screen().replace("SCREEN 100", "SCREEN 200").replace(/^ctxtZHDR-TYPE.*\n/m, "");
    };
    const r = await call("sap_act", { actions: [{ do: "key", key: 0 }, { do: "look", id: "tblZPROGITEMS", rows: "0-1" }, { do: "set", id: "ctxtZHDR-TYPE", value: "TA" }] });
    expect(r.text.split("\n")[0]).toStartWith("Ran 2 of 3 actions. Stopped: after action 1, the screen changed");
    expect(r.text.split("\n")[0]).toEndWith("Action 3 did not run.");
    expect(r.text).toContain('--- 2. sap_look {"id":"tblZPROGITEMS","rows":"0-1"}');
    expect(surface.acts().map((a) => a.do)).toEqual(["key"]);
  });
  test("a read that fails after a screen change keeps the screen change as the reason the batch stopped", async () => {
    const { s, surface, call } = await setup("on");
    await call("sap_look");
    s.onAct = (a, x) => {
      if (a.do === "key") {
        x.view = screen().replace("SCREEN 100", "SCREEN 200").replace(/^ctxtZHDR-TYPE.*\n/m, "");
        s.lookId = (o) => {
          throw new Error(`No control "${o.id}" on this screen.`);
        };
      }
    };
    const r = await call("sap_act", { actions: [{ do: "key", key: 0 }, { do: "look", id: "tblZPROGITEMS", rows: "0-1" }, { do: "set", id: "ctxtZHDR-TYPE", value: "TA" }] });
    const head = r.text.split("\n")[0] ?? "";
    expect(head).toStartWith("Ran 1 of 3 actions. Stopped: after action 1, the screen changed");
    expect(head).toContain('step 2 (sap_look {"id":"tblZPROGITEMS","rows":"0-1"}) could not read');
    expect(head).toEndWith("Action 3 did not run.");
    expect(surface.acts().map((a) => a.do)).toEqual(["key"]);
  });
});

describe("scroll and set answers hold what the agent would look for", () => {
  test("a scroll lists the rows it brought into view when the answer does not show them", () => {
    const add = scrollAddition("scrolled tblZPROGITEMS: rows 5 to 9 of 13", screen(5), "NO CHANGE");
    expect(add.split("\n")).toEqual(["rows now in view:", ...ROWS.slice(5, 10)]);
    expect(scrollAddition("scrolled tblZPROGITEMS: rows 5 to 9 of 13", screen(5), screen(5))).toBe("");
  });
  test('a scroll answer "moved ... to" is read as a scroll that moved', () => {
    const add = scrollAddition("moved tblZPROGITEMS to rows 5 to 9 of 13", screen(5), "NO CHANGE");
    expect(add.split("\n")).toEqual(["rows now in view:", ...ROWS.slice(5, 10)]);
  });
  test('"moved the page to show ..." (Web GUI, rows below the page) lists the rows the page move revealed', () => {
    const add = scrollAddition("moved the page to show tblZPROGITEMS: rows 0 to 4 of 13; its rows did not move", screen(0), "NO CHANGE");
    expect(add.split("\n")).toEqual(["rows now in view:", ...ROWS.slice(0, 5)]);
  });
  test('a scroll SAP did not make adds no call to read rows SAP will not show either', () => {
    expect(scrollAddition("tblZPROGITEMS did not move: it still shows rows 6 to 11 of 13, not row 0", screen(6), "")).toBe("");
  });
  test("scrollAnswer: moved, already there, did not move; the end said; a page size one off is the end, not a refusal", () => {
    expect(scrollAnswer({ id: "T", from: 0, first: 40, last: 59, total: 120 })).toBe("moved T to rows 40 to 59 of 120");
    expect(scrollAnswer({ id: "T", from: 0, first: 100, last: 119, total: 120 })).toBe("moved T to rows 100 to 119 of 120 (the end)");
    expect(scrollAnswer({ id: "T", from: 6, first: 6, last: 11, total: 13, aimed: 6 })).toBe("T is already there: rows 6 to 11 of 13");
    expect(scrollAnswer({ id: "T", from: 6, first: 6, last: 11, total: 13, aimed: 0, why: "Why." })).toBe("T did not move: it still shows rows 6 to 11 of 13, not row 0. Why.");
    expect(scrollAnswer({ id: "T", from: 101, first: 101, last: 119, total: 120, aimed: 102 })).toBe("T is already there: rows 101 to 119 of 120 (the end)");
    expect(scrollAim(0, 6, 6, 13)).toBe(0);
    expect(scrollAim("prev", 6, 6, 13)).toBe(0);
    expect(scrollAim("next", 6, 6, 13)).toBe(7);
    expect(scrollAim("last", 0, 6, 13)).toBe(7);
    expect(scrollAim(50, 0, 6, 13)).toBe(7);
    expect(scrollAim("here", 0, 6, 13)).toBeUndefined();
  });
  test("a scroll that moved nothing says which rows are not on screen and the exact call", () => {
    expect(scrollAddition("tblZPROGITEMS is already there: rows 8 to 12 of 13", screen(8), "")).toBe(
      'nothing moved; not on screen: rows 0 to 7 (sap_look {"id":"tblZPROGITEMS","rows":"0-7"})',
    );
    expect(scrollAddition("GRID1 is already there: rows 0 to 4 of 400", "", "")).toBe('nothing moved; not on screen: rows 5 to 399 (sap_look {"id":"GRID1","rows":"5-204"})');
  });
  test("in sap_act: a scroll's answer has the rows", async () => {
    const { s, call } = await setup();
    await call("sap_look");
    s.onAct = (_a, x) => void (x.view = screen(5));
    s.actNote = () => "scrolled tblZPROGITEMS: rows 5 to 9 of 13";
    const r = await call("sap_act", { do: "scroll", id: "tblZPROGITEMS", to: 5 });
    for (const row of ROWS.slice(5, 10)) expect(r.text).toContain(row);
  });
  test("a set on a table cell is read back when the answer does not show its row", () => {
    expect(cellReadBack({ do: "set", id: "tblZPROGITEMS", row: 2, col: "ctxtZITM-MATNR" }, screen(), "NO CHANGE")).toBe("read back: tblZPROGITEMS row 2 Material=M-2");
    expect(cellReadBack({ do: "set", id: "tblZPROGITEMS", row: 2, col: "ZITM-MATNR" }, screen(), screen())).toBe("");
    expect(cellReadBack({ do: "set", id: "ctxtZHDR-TYPE" }, screen(), "")).toBe("");
  });

  test("a grid whose line says its selected columns first: the cell read back is the column's own (SAP-248)", () => {
    const view = "TRANSACTION ZT  PROGRAM Z  SCREEN 1\ncntlG/shell  grid  2 rows; selected columns: NETWR; columns: VBELN=Order | NETWR=Net value\n  row 0: 4711 | 5,00\n  row 1: 4712 | 6,00";
    expect(cellReadBack({ do: "set", id: "cntlG/shell", row: 1, col: "NETWR" }, view, "")).toBe("read back: cntlG/shell row 1 NETWR=6,00");
  });
  test("a set in a batch is not read back when the answer, read after a later step, shows its row", () => {
    // The view after the set has the typed value marked; the answer's row, after the Enter, does not.
    const after = "CHANGED 1 of 9 lines\n~ r11  table tblZPROGITEMS \"Items\"  13 rows\n    row 2 r13: Material=M-9; Qty=1";
    expect(cellReadBack({ do: "set", id: "tblZPROGITEMS", row: 2, col: "ZITM-MATNR" }, screen(), after)).toBe("");
    expect(cellReadBack({ do: "set", id: "tblZPROGITEMS", row: 2, col: "ZITM-MATNR" }, screen(), after.replace("row 2 r13", "row 12 r13"))).toStartWith("read back:");
    expect(cellReadBack({ do: "set", id: "tblZPROGITEMS", row: 2, col: "ZITM-MATNR" }, screen(), after.replace("tblZPROGITEMS", "tblOTHER"))).toStartWith("read back:");
    // A second table that shows its own row 2: not the row of the table the set wrote.
    const two = "CHANGED 2 of 9 lines\n~ r11  table tblZPROGITEMS \"Items\"  13 rows\n    row 10 r13: Material=M-10\n~ r20  table tblOTHER \"Other\"  4 rows\n    row 2 r22: Text=x";
    expect(cellReadBack({ do: "set", id: "tblZPROGITEMS", row: 2, col: "ZITM-MATNR" }, screen(), two)).toStartWith("read back:");
    expect(cellReadBack({ do: "set", id: "tblZPROGITEMS", row: 2, col: "ZITM-MATNR" }, screen(), two.replace("row 10 r13", "row 2 r13"))).toBe("");
  });
});

describe("tolerant read arguments", () => {
  test("rows: quotes trimmed, a range backwards turned round, a long one cut with a note", () => {
    expect(readRange(' "0-9" ')).toEqual({ from: 0, to: 9 });
    expect(readRange("9-0").note).toBe('("rows" read as "0-9")');
    expect(readRange("0-399")).toEqual({ from: 0, to: 199, note: '("rows" cut to "0-199": a read takes 200 rows at most; "rows":"200-399" reads on)' });
    expect(() => readRange("all")).toThrow('"rows" is a range counted from 0');
    expect(readCols(" 'POSNR', \"MATNR\" ,")).toEqual(["POSNR", "MATNR"]);
  });
  test("columns by id, title, field part or position", () => {
    const cols = [
      { id: "txtVBAP-POSNR", title: "Item", index: 0 },
      { id: "ctxtVBAP-MATNR", title: "Material", index: 1 },
      { id: "txtVBAP-KWMENG", title: "Quantity", index: 2 },
    ];
    expect(pickColumns(cols, ["posnr"]).picked.map((c) => c.index)).toEqual([0]);
    expect(pickColumns(cols, ["VBAP-MATNR", "quantity"]).picked.map((c) => c.index)).toEqual([1, 2]);
    expect(pickColumns(cols, ["2"]).picked.map((c) => c.index)).toEqual([2]);
    expect(pickColumns(cols, ["NETWR"])).toEqual({ picked: [], missing: ["NETWR"] });
  });
  const legend = "  columns: 0 Item=txtVBAP-POSNR, 1 Material=ctxtVBAP-MATNR, 2 Quantity=txtVBAP-KWMENG";
  const tablePage = (): Page => ({ head: "tblT  table  rows 1", frame: [], kind: "table", titles: [legend], rows: [{ n: 0, text: "  row 0: Item=10; Material=M-1; Quantity=3" }], total: 1 });
  test("onlyColumns on a table control: by POSNR, by position, and no match keeps every column with a note", () => {
    expect(onlyColumns(tablePage(), ["POSNR"]).rows[0]?.text).toBe("  row 0: Item=10");
    expect(onlyColumns(tablePage(), ["2"]).rows[0]?.text).toBe("  row 0: Quantity=3");
    const none = onlyColumns(tablePage(), ["NETWR"]);
    expect(none.rows[0]?.text).toBe("  row 0: Item=10; Material=M-1; Quantity=3");
    expect(none.said).toStartWith("no column NETWR in this table, so every column is here");
  });
  test("onlyColumns on a grid: by field part and position", () => {
    const grid: Page = { head: "cntlG/shell  grid  1 rows; columns: EBELN=Purch.Doc. | EBELP=Item | MATNR=Material", frame: [], titles: [], kind: "grid", rows: [{ n: 0, text: "  row 0: 4500 | 10 | M-1" }], total: 1 };
    expect(onlyColumns(grid, ["EKPO-EBELP"]).rows[0]?.text).toBe("  row 0: 10");
    expect(onlyColumns(grid, ["0", "2"]).rows[0]?.text).toBe("  row 0: 4500 | M-1");
  });
  test("rows without an id on a screen with two tables: the screen and the ids to send", async () => {
    const { s, call } = await setup();
    s.view = `${screen()}\ncntlGRID1/shell  grid  2 rows; columns: A=A\n  row 0: x\n  row 1: y`;
    const r = await call("sap_look", { rows: "0-5" });
    expect(r.text.split("\n")[0]).toBe('"rows" needs "id": this screen has 2 controls with rows (tblZPROGITEMS, cntlGRID1/shell). Send it again with "id", e.g. {"id":"tblZPROGITEMS","rows":"0-5"}. The screen:');
    expect(r.text).toContain("TRANSACTION ZT05");
  });
  test("in sap_act, rows without an id on a screen with two tables or none: no dangling \"The screen:\", the screen ends the answer", async () => {
    const { s, call } = await setup();
    await call("sap_look");
    for (const view of [`${screen()}\ncntlGRID1/shell  grid  2 rows; columns: A=A\n  row 0: x\n  row 1: y`, screen().replace(/^tblZPROGITEMS[\s\S]*?(?=^btn)/m, "")]) {
      s.view = view;
      const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtZHDR-TYPE", value: "TA" }, { do: "look", rows: "0-5" }] });
      expect(r.text).not.toMatch(/The screen:\n/);
      expect(r.text).toContain("The screen, or what changed on it, is at the end of this answer.\n---");
      expect(r.text).toMatch(/\n---\n\n(CHANGED|This is the whole screen)[^\n]*\n?[^\n]*ZT05/);
    }
  });
  test("rowControls reads both view formats", () => {
    expect(rowControls(screen()).map((c) => [c.id, c.kind])).toEqual([["tblZPROGITEMS", "table"]]);
    expect(rowControls(["r11  table TC_1211  4 rows", "r5  grid GRID1 (shell 3)  71 rows", "grid (shell 9)  2 rows", "list  54 rows, 28 on show"].join("\n")).map((c) => c.id)).toEqual(["TC_1211", "GRID1", "shell 9", "list"]);
  });
});

describe("the row cap: every row up to 120, the exact call past it", () => {
  const head = ["TRANSACTION ZT05  PROGRAM ZLIST  SCREEN 500", 'WINDOW wnd[0]  "Synthetic list"'];
  const grid = (n: number, cols = 8) => [...head, `wnd[0]/usr/cntlGRID1/shellcont/shell  grid  ${n} rows; columns: ${Array.from({ length: cols }, (_, c) => `C${c}=Column ${c}`).join(" | ")}`, ...Array.from({ length: n }, (_, r) => `  row ${r}: ${Array.from({ length: cols }, (_, c) => `${r}.${c}`).join(" | ")}`)].join("\n");
  test("71 rows of 8 columns: every row, within the budget", () => {
    const c = compact(grid(71)).split("\n");
    expect(c.filter((l) => l.startsWith("  row ")).length).toBe(71);
    expect(c.some((l) => l.startsWith("  ..."))).toBe(false);
  });
  test("400 rows: the first 50, then the exact call that reads the others", () => {
    const c = compact(grid(400)).split("\n");
    expect(c.filter((l) => l.startsWith("  row ")).length).toBe(50);
    expect(c).toContain(`  ... 350 more rows of cntlGRID1/shell are left out (more than 120 rows): ${lookCall("cntlGRID1/shell", 50, 399)} reads them (200 at a time)`);
    expect(lookCall("cntlGRID1/shell", 50, 399)).toBe('sap_look {"id":"cntlGRID1/shell","rows":"50-249"}');
  });
});
