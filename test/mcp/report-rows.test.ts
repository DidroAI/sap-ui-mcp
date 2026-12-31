/**
 * A report's list, whole, in the answer of the action that ran it (0.9.0 hunt F7): after F8 the answer showed the
 * 9 to 25 rows on the screen and the sap_look call for the rest, and the agent's next turn was that call (0.9.0
 * check: after 29 of 39 such answers in 528 campaign runs). The server now reads a list of REPORT_ROWS rows or fewer
 * itself, as sap_look would, and gives its rows in the same answer. Not when: the list is longer, the screen did not
 * change, the batch stopped, a popup or a message is there to read first, SAP may still be working on the step, or
 * the action was a write. A read that does not finish may leave the list scrolled: the answer is then the screen
 * read after it (review of #342). Synthetic lists: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { compact } from "../../src/view/compact.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { MASKED, useMasker } from "../../src/mask/mask.js";
import { readRows } from "../../src/view/rows.js";
import { type Action, ActionError, type Assessment, type LookOptions, type SurfaceName } from "../../src/core/types.js";
import { createServer } from "../../src/mcp/server.js";
import { STILL_WORKING } from "../../src/surfaces/webgui/index.js";
import { lingeredNote, UNSETTLED_NOTE } from "../../src/surfaces/webgui/reader.js";
import { type ListFixture, listSource, listView, stock } from "../fixtures/lists.js";
import { type FakeSession, FakeSurface } from "../helpers/fakes.js";

const SELECTION = ["TRANSACTION ZSTK  PROGRAM ZSTOCK  SCREEN 1000  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Stock list: selection"', 'ctxtZPLANT  field  Plant = ""  (edit)', "chkZTEST  checkbox  [x] Test run", "btn[8]  button  Execute (F8)"].join("\n");

/** The list's screen as the driver's compact look gives it, with what follows the list. */
const listScreen = (f: ListFixture, status = `S: ${f.lines.length} items displayed`) => `${compact(listView(f, 0))}\nbtn[3]  button  Back (F3)\nsbar  status  ${status}`;

const isF8 = (a: Action) => a.do === "key" && (a.key === 8 || a.key === "F8" || a.key === "Execute");

interface Options {
  surface?: SurfaceName;
  write?: string;
  /** What the guard's surface says of F8: a write when the report posts. */
  f8?: Assessment;
  mask?: string;
  /** The screen F8 leads to; default: the list's. */
  after?: string;
  /** What the driver's act answers for F8, after "did key". */
  f8Note?: string;
  /** How long the server waits for a screen SAP is still working on. */
  busyWaitMs?: number;
}

/** A session on the selection screen of a report: F8 leads to its list, which a read of rows scrolls through. */
async function setup(f: ListFixture, o: Options = {}) {
  const surface = new FakeSurface(o.surface ?? (f.webgui ? "webgui" : "sapgui"));
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: o.write ?? "off" }), surfaces: [surface], code: false, pollMs: 5, ...(o.busyWaitMs ? { busyWaitMs: o.busyWaitMs } : {}), ...(o.mask ? { mask: useMasker({ SAP_MASK_FIELDS: o.mask }) } : {}) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const s: FakeSession = surface.add(
    { id: "ses:1", system: "XYZ", client: "100", transaction: "ZSTK" },
    {
      view: SELECTION,
      assess: (a) => (isF8(a) && o.f8 ? o.f8 : { risk: "navigate", reason: a.do }),
      onAct: (a, x) => {
        if (isF8(a)) x.view = o.after ?? listScreen(f);
      },
      ...(o.f8Note ? { actNote: (a: Action) => (isF8(a) ? `did key\n${o.f8Note}` : `did ${a.do}`) } : {}),
      // What the real readers answer a read of rows with: the list scrolled page by page, then back (view/rows.ts).
      lookId: ((q: LookOptions) => readRows(listSource(f), q.id ?? "", q.rows?.from ?? 0, q.rows?.to ?? 0, undefined, { block: listView(f, 0), screen: listView(f, 0) })) as unknown as (q: LookOptions) => string,
    },
  );
  /** The reads of rows the driver was asked for, as [id, from, to]. */
  const reads = () => surface.log.filter((l) => l.op === "look" && l.options?.rows).map((l) => [l.options?.id, l.options?.rows?.from, l.options?.rows?.to]);
  return { surface, s, call, reads };
}

/** The list's screen with the list scrolled `first` lines down, as a read that stopped there leaves it. */
const scrolledScreen = (f: ListFixture, first: number) => `${compact(listView(f, first))}\nbtn[3]  button  Back (F3)\nsbar  status  S: ${f.lines.length} items displayed`;

const rowsOf = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+: M-\d+ /.test(l));
const listLine = (text: string) => text.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
const RUN = [{ do: "set", id: "ctxtZPLANT", value: "1000" }, { do: "key", key: "F8" }];

describe("a report's list is whole in the answer of the action that ran it", () => {
  for (const webgui of [true, false])
    test(`${webgui ? "Web GUI" : "SAP GUI"}: [set, F8] answers every row of a 30-row list, read once, and nothing else is sent`, async () => {
      const { surface, call, reads } = await setup(stock(30, webgui));
      await call("sap_look");
      const r = await call("sap_act", { actions: RUN });
      expect(r.error).toBe(false);
      expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
      expect(rowsOf(r.text).length).toBe(30);
      for (let i = 0; i < 30; i++) expect(r.text.split(`M-${String(i).padStart(3, "0")} | Part ${i} | `).length).toBe(2);
      // The list's line sends the agent to no read; the read's note says what was read and where the list is now.
      expect(listLine(r.text)).not.toContain("sap_look");
      expect(listLine(r.text)).toContain("visible 10");
      expect(r.text).toContain(webgui ? "  (rows 0 to 29 of 30; the list is scrolled back to line 0, as it was." : "  (rows 1 to 32 of 33; the list is scrolled back to its top, as it was.");
      // The rest of the screen is as the action left it: SAP's message to the action, the buttons.
      expect(r.text).toContain("sbar  status  S: 30 items displayed");
      expect(r.text).toContain("btn[3]  button  Back (F3)");
      // One read of rows, the one the list's line named; the actions sent are the agent's two.
      expect(reads()).toEqual([["usr", 0, webgui ? 29 : 41]]);
      expect(surface.acts().map((a) => a.do)).toEqual(["set", "key"]);
    });

  test("a single action (F8 alone) answers the rows too", async () => {
    const { call, reads } = await setup(stock(30, true));
    await call("sap_look");
    const r = await call("sap_act", { do: "key", key: "F8" });
    expect(r.error).toBe(false);
    expect(rowsOf(r.text).length).toBe(30);
    expect(listLine(r.text)).not.toContain("sap_look");
    expect(reads()).toEqual([["usr", 0, 29]]);
  });

  test("the list's line keeps the hint the screen gives it, with the action on a row: a later view says it \"as explained before\" of a hint that was given", async () => {
    const { call } = await setup(stock(30, true));
    await call("sap_look");
    const r = await call("sap_act", { do: "key", key: "F8" });
    // The line as the F8 answer had it before the rows came with it, less the call.
    expect(listLine(r.text)).toBe(
      'usr  list  30 rows (visible 10, below 3 title rows)  (rows numbered in the whole list below its 3 title rows: "rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"usr","row":N,"col":<col>}; a cell id counts rows on the screen: row N is usr/lbl[col,N+3] now, col in braces; rows without braces have their cells in columns 1,12,40,50; a checkbox is chk[col,...])',
    );
    const again = await call("sap_look");
    expect(listLine(again.text)).toEndWith("(rows numbered in the whole list; row N is usr/lbl[col,N+3]; cells in columns 1,12,40,50; as explained before)");
  });

  test("a bare look after F8, as agents add it, asks for the screen the answer gives: the rows are read (16 of the 39 answers)", async () => {
    for (const look of [{ do: "look" }, { do: "look", id: "" }]) {
      const { surface, call, reads } = await setup(stock(30, true));
      const r = await call("sap_act", { actions: [...RUN, look] });
      expect(r.error).toBe(false);
      expect(rowsOf(r.text).length).toBe(30);
      expect(reads()).toEqual([["usr", 0, 29]]);
      expect(surface.acts().map((a) => a.do)).toEqual(["set", "key"]);
    }
  });

  test("the next answer counts its changes from the screen, not from the rows read: an Enter that changes nothing repeats no row", async () => {
    const { call, reads } = await setup(stock(30, true));
    await call("sap_act", { actions: RUN });
    const r = await call("sap_act", { do: "key", key: "Enter" });
    expect(r.error).toBe(false);
    expect(rowsOf(r.text).length).toBe(0);
    // The screen did not change: nothing is read again.
    expect(reads().length).toBe(1);
  });

  test("the same list on show again (Back from a line's document) is not read a second time; another list is", async () => {
    const f = stock(30, true);
    const { s, call, reads } = await setup(f);
    await call("sap_act", { actions: RUN });
    expect(reads().length).toBe(1);
    const DOCUMENT = ["TRANSACTION ZSTK  PROGRAM ZSTOCK  SCREEN 200  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Material M-003"', 'txtZMAT  field  Material = "M-003"  (read-only)', "btn[3]  button  Back (F3)"].join("\n");
    s.onAct = (a, x) => {
      if (a.do === "dblclick") x.view = DOCUMENT;
      if (a.do === "key") x.view = listScreen(f);
    };
    expect((await call("sap_act", { do: "dblclick", id: "usr", row: 3 })).text).toContain("Material M-003");
    const back = await call("sap_act", { do: "key", key: "F3" });
    // The list as the screen shows it, with the call: the agent holds its rows from the answer before.
    expect(rowsOf(back.text).length).toBe(10);
    expect(listLine(back.text)).toContain('all of them in one read: sap_look {"id":"usr","rows":"0-29"}');
    expect(reads().length).toBe(1);
    // The report run again with another result: its list is read.
    const g = stock(40, true);
    s.lookId = ((q: LookOptions) => readRows(listSource(g), q.id ?? "", q.rows?.from ?? 0, q.rows?.to ?? 0, undefined, { block: listView(g, 0), screen: listView(g, 0) })) as unknown as (q: LookOptions) => string;
    s.onAct = (a, x) => {
      if (a.do === "key") x.view = isF8(a) ? listScreen(g) : SELECTION;
    };
    await call("sap_act", { do: "key", key: "F3" });
    const again = await call("sap_act", { do: "key", key: "F8" });
    expect(rowsOf(again.text).length).toBe(40);
    expect(reads().length).toBe(2);
  });

  test("a value of a listed field is masked in the rows the answer adds, as sap_look masks it", async () => {
    // The plant typed into the listed field is a value to hide wherever it shows: here in row 25, which is not on the screen.
    const run = [{ do: "set", id: "ctxtZPLANT", value: "M-025" }, { do: "key", key: "F8" }];
    const plain = await setup(stock(30, true));
    expect((await plain.call("sap_act", { actions: run })).text).toContain("  row 25: M-025 | Part 25 | 260 | PC");
    const { call } = await setup(stock(30, true), { mask: "Plant" });
    const r = await call("sap_act", { actions: run });
    const rows = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+: /.test(l));
    expect(rows(r.text).length).toBe(30);
    expect(r.text).not.toContain("M-025");
    expect(rows(r.text)[25]).toBe(`  row 25: ${MASKED} | Part 25 | 260 | PC`);
    // Row for row what sap_look answers.
    expect(rows(r.text)).toEqual(rows((await call("sap_look", { id: "usr", rows: "0-29" })).text));
  });
});

describe("the list is left as it is, with the call that reads it, when the read is not the agent's next step for sure", () => {
  test("a list of more than 60 rows: the rows on show and the call, no read", async () => {
    const { call, reads } = await setup(stock(61, true));
    const r = await call("sap_act", { actions: RUN });
    expect(rowsOf(r.text).length).toBe(10);
    expect(listLine(r.text)).toContain('all of them in one read: sap_look {"id":"usr","rows":"0-60"}');
    expect(reads()).toEqual([]);
  });

  test("a wide list (60 lines of 330 characters): read once, found too long for an answer, and left with the call", async () => {
    const wide: ListFixture = { ...stock(60, true), lines: stock(60, true).lines.map((l, i) => `${l} | ${"x".repeat(280)}${i} {60}`) };
    const { s, call, reads } = await setup(wide);
    const r = await call("sap_act", { actions: RUN });
    expect(r.error).toBe(false);
    expect(rowsOf(r.text).length).toBe(10);
    expect(listLine(r.text)).toContain('all of them in one read: sap_look {"id":"usr","rows":"0-59"}');
    expect(reads().length).toBe(1);
    // Not tried again when the list is on show again.
    s.onAct = (a, x) => {
      x.view = a.do === "dblclick" ? SELECTION.replace("SCREEN 1000", "SCREEN 200") : listScreen(wide);
    };
    await call("sap_act", { do: "dblclick", id: "usr", row: 3 });
    await call("sap_act", { do: "key", key: "F3" });
    expect(reads().length).toBe(1);
  });

  test("the screen did not change: an Enter on the list reads nothing", async () => {
    const f = stock(30, true);
    const { s, call, reads } = await setup(f);
    s.view = listScreen(f);
    const r = await call("sap_act", { do: "key", key: "Enter" });
    expect(r.error).toBe(false);
    expect(reads()).toEqual([]);
    expect(rowsOf(r.text).length).toBeLessThanOrEqual(10);
  });

  test("a batch that stopped on the list (a key written for it, not sent): the agent has more to send first", async () => {
    const { surface, call, reads } = await setup(stock(30, true));
    const r = await call("sap_act", { actions: [...RUN, { do: "key", key: "Ctrl+F1" }] });
    expect(r.text.split("\n")[0]).toStartWith("Ran 2 of 3 actions. Stopped: after action 2, the screen changed");
    expect(reads()).toEqual([]);
    expect(listLine(r.text)).toContain('sap_look {"id":"usr","rows":"0-29"}');
    expect(surface.acts().map((a) => a.do)).toEqual(["set", "key"]);
  });

  test("the agent's own read step after F8 is the read: not made twice", async () => {
    const { call, reads } = await setup(stock(30, true));
    const r = await call("sap_act", { actions: [...RUN, { do: "look", id: "usr", rows: "0-29" }] });
    expect(r.text).toContain('--- 3. sap_look {"id":"usr","rows":"0-29"}');
    expect(reads()).toEqual([["usr", 0, 29]]);
  });

  test("a popup over the list, or a warning in the status bar: read by the agent first", async () => {
    const f = stock(30, true);
    for (const after of [`${listScreen(f)}\nWINDOW wnd[1]  "Information"\nbtn[0]  button  Continue (Enter)`, listScreen(f, "W: Selection was restricted")]) {
      const { s, call, reads } = await setup(f);
      s.onAct = (a, x) => {
        if (isF8(a)) x.view = after;
      };
      const r = await call("sap_act", { actions: RUN });
      expect(r.error).toBe(false);
      expect(reads()).toEqual([]);
    }
  });

  test("a screen SAP is still working on (Web GUI has the page locked) is not scrolled: one action, and a batch once its wait is over", async () => {
    const f = stock(30, true);
    // The list is drawn, and the page still locked: the view ends with the NOTE that tells the agent to act when the step has ended.
    for (const args of [{ do: "key", key: "F8" }, { actions: RUN }]) {
      const { surface, call, reads } = await setup(f, { after: `${listScreen(f)}\n${STILL_WORKING}`, busyWaitMs: 40 });
      await call("sap_look");
      const r = await call("sap_act", args);
      expect(r.error).toBe(false);
      expect(r.text.split("\n").at(-1)).toBe(STILL_WORKING);
      expect(reads()).toEqual([]);
      expect(rowsOf(r.text).length).toBe(10);
      expect(listLine(r.text)).toContain('all of them in one read: sap_look {"id":"usr","rows":"0-29"}');
      expect(surface.acts().at(-1)?.do).toBe("key");
    }
  });

  test("an action whose own note says its step may not be over (Web GUI's loading sign, a request still open): its screen is not scrolled", async () => {
    const f = stock(30, true);
    for (const f8Note of [UNSETTLED_NOTE, lingeredNote(400)])
      for (const args of [{ do: "key", key: "F8" }, { actions: RUN }]) {
        const { call, reads } = await setup(f, { f8Note });
        await call("sap_look");
        const r = await call("sap_act", args);
        expect(r.error).toBe(false);
        expect(r.text).toContain("look again in a moment.)");
        expect(reads()).toEqual([]);
        expect(listLine(r.text)).toContain('all of them in one read: sap_look {"id":"usr","rows":"0-29"}');
      }
    // The other way round: the same F8 with a note that says nothing of the kind is read.
    const { call, reads } = await setup(f, { f8Note: "(waited 2 s for SAP)" });
    await call("sap_act", { do: "key", key: "F8" });
    expect(reads()).toEqual([["usr", 0, 29]]);
  });

  test("a read that fails before it moved the list leaves the answer as it was: the rows on show and the call", async () => {
    const { s, surface, call } = await setup(stock(30, true));
    s.lookId = () => {
      throw new ActionError('No control "usr" on this screen any more. Look at the screen again.');
    };
    const r = await call("sap_act", { actions: RUN });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(rowsOf(r.text).length).toBe(10);
    expect(listLine(r.text)).toContain('all of them in one read: sap_look {"id":"usr","rows":"0-29"}');
    expect(r.text).not.toContain("No control");
    // The screen was read again after the read that failed, and is the one the answer shows.
    expect(surface.log.slice(-2).map((l) => [l.op, l.options?.rows !== undefined])).toEqual([["look", true], ["look", false]]);
  });
});

describe("a read of the list's rows that fails after it scrolled: the answer is the screen as that read left it", () => {
  for (const webgui of [true, false])
    for (const batch of [false, true])
      test(`${webgui ? "Web GUI" : "SAP GUI"}, ${batch ? "[set, F8]" : "F8 alone"}: the rows the answer names are the rows on the screen now, and it says the read did not finish`, async () => {
        const f = stock(40, webgui);
        const { s, call, reads } = await setup(f);
        // The read's third scroll gets no answer (a timeout): the list stays 13 lines down, where it was moved to.
        s.lookId = () => {
          s.view = scrolledScreen(f, 13);
          throw new Error("SAP GUI did not answer in 180 s\nat the host");
        };
        await call("sap_look");
        const r = await call("sap_act", batch ? { actions: RUN } : { do: "key", key: "F8" });
        // The action ran: no error, and its line as ever.
        expect(r.error).toBe(false);
        expect(r.text.split("\n")[0]).toBe(batch ? "Ran 2 actions." : "did key");
        expect(reads().length).toBe(1);
        // What happened, in one line above the screen, with the first line of the error only.
        const note = "(The server's read of all rows of the list usr did not finish: SAP GUI did not answer in 180 s. The screen below was read after it and is as it is now: act on the rows it shows.)";
        expect(r.text.split("\n")).toContain(note);
        expect(r.text).not.toContain("at the host");
        expect(r.text.indexOf(note)).toBeLessThan(r.text.indexOf("This is the whole screen."));
        // The list where it stands: scrolled 13 lines, with the hint a scrolled list has, whole (it was not given before).
        expect(listLine(r.text)).toContain("visible 10, first 13");
        expect(listLine(r.text)).not.toContain("as explained before");
        expect(listLine(r.text)).toContain(webgui ? "row N is usr/lbl[col,N-10] now" : "The list is scrolled 13 lines down");
        // Its rows are the 10 on the screen now, under the numbers an action takes; none of the list's top.
        expect(rowsOf(r.text).length).toBe(10);
        expect(rowsOf(r.text)[0]).toBe(webgui ? "  row 13: M-013 | Part 13 | 140 | PC" : "  row 3: M-013 | Part 13 | 140 | PC");
        expect(r.text).not.toContain("M-002");
        expect(r.text).toContain("sbar  status  S: 40 items displayed");
        // The next answer counts its changes from that screen: a look right after it has nothing new.
        const again = await call("sap_look");
        expect(again.text).toStartWith("Unchanged since your last sap_act (same screen)");
        expect(rowsOf(again.text)).toEqual(rowsOf(r.text));
      });

  test("the read's rows came, but it could not put the list back: the answer is the screen as it is, not rows that are elsewhere", async () => {
    const f = stock(40, true);
    const { s, call } = await setup(f);
    const whole = await readRows(listSource(f), "usr", 0, 39, undefined, { block: listView(f, 0), screen: listView(f, 0) });
    s.lookId = () => {
      s.view = scrolledScreen(f, 30);
      return whole.replace("the list is scrolled back to line 0, as it was.", "the control is now scrolled there.");
    };
    const r = await call("sap_act", { do: "key", key: "F8" });
    expect(r.error).toBe(false);
    expect(r.text).toContain("(The server's read of all rows of the list usr is not in this answer. The screen below was read after it and is as it is now: act on the rows it shows.)");
    expect(listLine(r.text)).toContain("visible 10, first 30");
    expect(rowsOf(r.text).map((l) => /row (\d+)/.exec(l)?.[1])).toEqual(["30", "31", "32", "33", "34", "35", "36", "37", "38", "39"]);
  });

  test("the screen cannot be read again either: the answer names no row, and says to look before acting on one", async () => {
    const f = stock(40, true);
    const { s, call } = await setup(f);
    const list = listScreen(f);
    let dead = false;
    s.onAct = (a, x) => {
      if (!isF8(a)) return;
      // After the read's failure the host answers nothing more.
      Object.defineProperty(x, "view", { configurable: true, get: () => { if (dead) throw new Error("SAP GUI did not answer in 180 s"); return list; } });
    };
    s.lookId = () => {
      dead = true;
      throw new Error("SAP GUI did not answer in 180 s");
    };
    const r = await call("sap_act", { do: "key", key: "F8" });
    // The F8 ran and is said; nothing of the list is shown as if it were where the first read had it.
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("did key");
    expect(r.text).toContain("(The server's read of all rows of the list usr did not finish: SAP GUI did not answer in 180 s. The list may be scrolled now: look at the screen (sap_look) before you act on a row.)");
    expect(r.text).toContain("(the screen could not be read: SAP GUI did not answer in 180 s)");
    expect(rowsOf(r.text)).toEqual([]);
    expect(r.text).not.toContain("usr  list  ");
    // The view that did not go out is no basis for the next answer: the screen comes whole, hints and all.
    dead = false;
    const again = await call("sap_look");
    expect(rowsOf(again.text).length).toBe(10);
    expect(listLine(again.text)).toContain('e.g. {"do":"dblclick","id":"usr","row":N,"col":<col>}');
  });
});

describe("the guard: the read never follows an action that did not run, and the server sends nothing on its own after a write", () => {
  const POSTS: Assessment = { risk: "commit", reason: "key 8: Execute posts when Test run is off" };

  test("SAP_WRITE=off: an F8 that may write is refused, nothing is sent and nothing is read", async () => {
    const { surface, call, reads } = await setup(stock(30, true), { f8: POSTS });
    const one = await call("sap_act", { do: "key", key: "F8" });
    expect(one.error).toBe(true);
    expect(one.text).toStartWith("Refused: ");
    const batch = await call("sap_act", { actions: RUN });
    expect(batch.error).toBe(true);
    expect(batch.text.split("\n")[0]).toContain("was refused: this action may write to SAP");
    expect(surface.acts().map((a) => a.do)).toEqual(["set"]);
    expect(reads()).toEqual([]);
  });

  test("SAP_WRITE=on: the F8 that posts runs; its list is shown as the screen has it, and nothing more is sent to SAP", async () => {
    for (const actions of [RUN, undefined]) {
      const { surface, call, reads } = await setup(stock(30, true), { write: "on", f8: POSTS });
      const r = await call("sap_act", actions ? { actions } : { do: "key", key: "F8" });
      expect(r.error).toBe(false);
      expect(surface.acts().at(-1)?.do).toBe("key");
      expect(reads()).toEqual([]);
      expect(rowsOf(r.text).length).toBe(10);
      expect(listLine(r.text)).toContain('sap_look {"id":"usr","rows":"0-29"}');
    }
  });

  test("SAP_WRITE=off: the F8 that reads runs and its list is read (the other way round)", async () => {
    const { surface, call, reads } = await setup(stock(30, true));
    const r = await call("sap_act", { actions: RUN });
    expect(r.error).toBe(false);
    expect(surface.acts().map((a) => a.do)).toEqual(["set", "key"]);
    expect(reads()).toEqual([["usr", 0, 29]]);
  });

  test("a batch whose last action typed (a set on the list's screen) reads nothing: no request is sent after unsent input", async () => {
    const f = stock(30, true);
    const { s, call, reads } = await setup(f);
    // F8 leads to the list; the set after it runs on the new screen (its id is on it).
    s.onAct = (a, x) => {
      if (isF8(a)) x.view = `${listScreen(f)}\ntxtZNOTE  field  Note = ""  (edit)`;
    };
    const r = await call("sap_act", { actions: [{ do: "key", key: "F8" }, { do: "set", id: "txtZNOTE", value: "x" }] });
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(reads()).toEqual([]);
  });
});
