/**
 * A report's list, whole, in the answer of the action that ran it (core/report-rows.ts): which list of an answer
 * is read, and the answer with the read's rows in place of the rows on show. Synthetic lists: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { compact } from "../../src/core/compact.js";
import { listOnShow, REPORT_CHARS, REPORT_ROWS, reportRead, withReportRows } from "../../src/core/report-rows.js";
import { mayGoOn } from "../../src/core/reads.js";
import { LEFT_SCROLLED, readRows } from "../../src/core/rows.js";
import { Views, WHOLE_SCREEN } from "../../src/core/views.js";
import { STILL_WORKING } from "../../src/webgui/index.js";
import { lingeredNote, UNSETTLED_NOTE } from "../../src/webgui/reader.js";
import { type ListFixture, listSource, listView, stock } from "../fixtures/lists.js";

/** An action's answer for the screen: the whole view, with the status bar and a button after the list. */
const answer = (f: ListFixture) => `${WHOLE_SCREEN}\n${compact(listView(f, 0))}\nbtn[3]  button  Back (F3)\nsbar  status  S: ${f.lines.length} items displayed`;

/** What sap_look with the list's id and these rows answers. */
const read = (f: ListFixture, from: number, to: number) => readRows(listSource(f), "usr", from, to, undefined, { block: listView(f, 0), screen: listView(f, 0) });

describe("reportRead: the list of an answer that is read whole", () => {
  test("Web GUI: the read its line names, when the list has REPORT_ROWS rows or fewer", () => {
    expect(REPORT_ROWS).toBe(60);
    expect(reportRead(answer(stock(30, true)))).toEqual({ id: "usr", from: 0, to: 29, total: 30 });
    expect(reportRead(answer(stock(60, true)))).toEqual({ id: "usr", from: 0, to: 59, total: 60 });
  });
  test("SAP GUI: the read its line names (title rows and a page more), by its lines", () => {
    expect(reportRead(answer(stock(30)))).toEqual({ id: "usr", from: 0, to: 41, total: 30 });
  });
  test("a longer list is left as it is: its line names the read, and the agent asks for what it needs", () => {
    expect(reportRead(answer(stock(61, true)))).toBeUndefined();
    expect(reportRead(answer(stock(61)))).toBeUndefined();
    expect(answer(stock(61, true))).toContain('all of them in one read: sap_look {"id":"usr","rows":"0-60"}');
  });
  test("a list that fits on the screen names no read: nothing to do", () => {
    expect(reportRead(answer(stock(10, true)))).toBeUndefined();
    expect(reportRead(answer(stock(8)))).toBeUndefined();
  });
  test("only a whole screen: a diff holds no list to complete", () => {
    const a = answer(stock(30, true));
    expect(reportRead(a.slice(WHOLE_SCREEN.length + 1))).toBeUndefined();
    expect(reportRead(`CHANGED 1 of 20 lines (same screen; every other line is unchanged):\n${a.split("\n")[3]}`)).toBeUndefined();
  });
  test("not behind or in a popup: a hit list of a value help is no report", () => {
    const a = answer(stock(30, true));
    expect(reportRead(`${a}\nWINDOW wnd[1]  "Restrict Value Range"\nbtn[0]  button  Copy (Enter)`)).toBeUndefined();
    expect(reportRead(a.replace('WINDOW wnd[0]  "Stock list"', 'WINDOW wnd[0]  "Selection"\nctxtZMAT  field  Material = ""  (edit)\nWINDOW wnd[1]  "Stock list"'))).toBeUndefined();
  });
  test("not a list that is scrolled, nor one of two lists", () => {
    const scrolled = `${WHOLE_SCREEN}\n${compact(listView(stock(30, true), 10))}`;
    expect(scrolled).toContain("first 10");
    expect(reportRead(scrolled)).toBeUndefined();
    const a = answer(stock(30, true));
    const line = a.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    expect(reportRead(`${a}\n${line.replace(/^usr/, "usr2").replace('"id":"usr"', '"id":"usr2"')}`)).toBeUndefined();
  });
  test("not on a screen that shows an error, a warning or a termination: a scroll is a request to SAP", () => {
    for (const type of ["E", "W", "A"]) expect(reportRead(answer(stock(30, true)).replace("status  S: ", `status  ${type}: `))).toBeUndefined();
  });
  test("not on a screen with a NOTE: SAP still working on a step (the screen is from before it), its answer lost, a box over the session", () => {
    const a = answer(stock(30, true));
    expect(reportRead(a)).toBeDefined();
    expect(reportRead(`${a}\n${STILL_WORKING}`)).toBeUndefined();
    expect(reportRead(`${a}\n${STILL_WORKING} The step (key 8) was sent 31 s ago. Web GUI cannot cancel a running step.`)).toBeUndefined();
    expect(reportRead(`${a}\nNOTE SAP's answer to the last step was lost on the connection: this is the last screen read.`)).toBeUndefined();
    expect(reportRead(a.replace(`${WHOLE_SCREEN}\n`, `${WHOLE_SCREEN}\nNOTE SAP GUI shows a message over this session: "Connection reset". Actions wait until it is closed.\n`))).toBeUndefined();
  });
  test("the notes of an action whose step may not be over are told by their end (the caller reads nothing after them)", () => {
    expect(mayGoOn(UNSETTLED_NOTE)).toBe(true);
    expect(mayGoOn(`key 8\n${lingeredNote(400)}`)).toBe(true);
    expect(mayGoOn('key 8 (SAP said "S: 30 items displayed")')).toBe(false);
  });
});

describe("withReportRows: the answer with every row of the list", () => {
  for (const webgui of [true, false])
    test(`${webgui ? "Web GUI" : "SAP GUI"}: the read's lines in place of the rows on show, once; the rest of the answer as it was`, async () => {
      const f = stock(30, webgui);
      const a = answer(f);
      const r = reportRead(a);
      expect(r).toBeDefined();
      const out = withReportRows(a, "usr", await read(f, r?.from ?? 0, r?.to ?? 0)) ?? "";
      const lines = out.split("\n");
      // Every line of the list, each once, under the numbers the read gives them.
      for (let i = 0; i < 30; i++) expect(lines.filter((l) => l.includes(`M-${String(i).padStart(3, "0")} | Part ${i} | `)).length).toBe(1);
      const rows = lines.filter((l) => /^ {2}row \d+: M-/.test(l)).map((l) => Number(/^ {2}row (\d+)/.exec(l)?.[1]));
      expect(rows).toEqual(Array.from({ length: 30 }, (_, i) => i + (webgui ? 0 : 3)));
      // The list's line no longer sends the agent to read or scroll: the rows are here.
      const head = lines.find((l) => l.startsWith("usr  list  ")) ?? "";
      expect(head).not.toContain("sap_look");
      expect(head).not.toContain("scroll for the others");
      expect(head).toContain("visible 10");
      // The read's own note ends the list: what was read, where the list is now, how rows are numbered.
      const note = lines[lines.findLastIndex((l) => /^ {2}row \d+: M-/.test(l)) + 1] ?? "";
      expect(note).toStartWith(webgui ? "  (rows 0 to 29 of 30; the list is scrolled back to line 0, as it was." : "  (rows 1 to 32 of 33; the list is scrolled back to its top, as it was.");
      // Around the list nothing changed: the header, the window, what follows the list.
      expect(lines.slice(0, 3)).toEqual(a.split("\n").slice(0, 3));
      expect(lines.slice(-2)).toEqual(["btn[3]  button  Back (F3)", "sbar  status  S: 30 items displayed"]);
      // The read's header and window lines are not repeated.
      expect(lines.filter((l) => l.startsWith("TRANSACTION ")).length).toBe(1);
      expect(lines.filter((l) => l.startsWith("WINDOW ")).length).toBe(1);
    });
  test("Web GUI: the list's line keeps the screen's hints (how rows are numbered, the action on a row), without the call", async () => {
    const f = stock(30, true);
    const a = answer(f);
    const screen = a.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    const head = (withReportRows(a, "usr", await read(f, 0, 29)) ?? "").split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    // What the agent had from the action's answer before, less the call that the rows below it replace.
    expect(head).toBe(screen.replace('; all of them in one read: sap_look {"id":"usr","rows":"0-29"}', ""));
    expect(head).toContain('"rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"usr","row":N,"col":<col>}');
    expect(head).toContain("row N is usr/lbl[col,N+3] now");
    // A screen seen before on this visit has its hints in brief: kept as the view gave them.
    const brief = a.replace(/\)  \(rows numbered in the whole list[^\n]*\)$/m, ")  (rows numbered in the whole list; row N is usr/lbl[col,N+3]; as explained before)");
    expect((withReportRows(brief, "usr", await read(f, 0, 29)) ?? "").split("\n").find((l) => l.startsWith("usr  list  "))).toBe("usr  list  30 rows (visible 10, below 3 title rows)  (rows numbered in the whole list; row N is usr/lbl[col,N+3]; as explained before)");
  });
  test('SAP GUI: the line and the note say which rows "row" in actions takes: those on the screen, the others after a scroll', async () => {
    const f = stock(30);
    const a = answer(f);
    const lines = (withReportRows(a, "usr", await read(f, 0, 41)) ?? "").split("\n");
    const head = lines.find((l) => l.startsWith("usr  list  ")) ?? "";
    // The read's counts (the title rows it measured, the rows it numbers), the screen's hints with the action's example.
    expect(head).toStartWith("usr  list  30 lines below 3 title rows: rows 0 to 32 (visible 10)  (rows numbered as the screen shows them with the list at its top: ");
    expect(head).toContain('e.g. {"do":"dblclick","id":"usr","row":N}');
    // Not "row" in actions for every row below: SAP GUI acts on a line by its cell on the screen.
    expect(head).toContain('"rows" takes these numbers, and so do "row" in actions and cell ids for the rows on the screen (the note after the rows says which)');
    expect(head).not.toContain('"rows", "row" in actions and cell ids take these numbers');
    const note = lines.find((l) => l.startsWith("  (rows 1 to 32 of 33;")) ?? "";
    expect(note).toContain('the view takes these numbers, and so do "row" in actions and cell ids (lbl[col,row], col in braces) for the rows on the screen, 0 to 12.');
    expect(note).toContain('A row further down is not on the screen: scroll to it first ({"do":"scroll","id":"usr","to":<row>}); the view then shows it under another row number, the one to act on.');
    // The screen's own view shows rows on the screen only: its hint is as it was.
    expect(a).toContain('"rows", "row" in actions and cell ids take these numbers, e.g. {"do":"dblclick","id":"usr","row":N}');
  });
  test("a read that left the list where it stopped is not put in: the rows on the screen are no longer the answer's", async () => {
    const f = stock(30, true);
    const a = answer(f);
    const whole = await read(f, 0, 29);
    expect(whole).toContain("the list is scrolled back to line 0, as it was.");
    expect(withReportRows(a, "usr", whole)).toBeDefined();
    expect(withReportRows(a, "usr", whole.replace("the list is scrolled back to line 0, as it was.", LEFT_SCROLLED))).toBeUndefined();
    // Only the read's note counts, not a row that holds the words.
    expect(withReportRows(a, "usr", whole.replace("Part 7", LEFT_SCROLLED))).toContain(`  row 7: M-007 | ${LEFT_SCROLLED} | 80 | PC`);
  });
  test('Web GUI: a read that counts other title rows than the screen\'s view is not put in ("row" in actions takes the view\'s numbers)', async () => {
    const f = stock(30, true);
    const a = answer(f);
    const whole = await read(f, 0, 29);
    expect(whole).toContain("30 rows (visible 10, below 3 title rows; scroll for the others)");
    expect(withReportRows(a, "usr", whole.replace("below 3 title rows; scroll", "below 4 title rows; scroll"))).toBeUndefined();
  });
  test("a read that stopped short says so in its own note: the answer keeps it, and claims no more", async () => {
    const f = stock(30, true);
    const a = answer(f);
    // The first 20 rows only, as a read of "0-19" answers.
    const out = withReportRows(a, "usr", await read(f, 0, 19)) ?? "";
    expect(out).toContain("  row 19: M-019 | Part 19 | 200 | PC");
    expect(out).not.toContain("M-020");
    expect(out).toContain("  (rows 0 to 19 of 30;");
  });
  test("rows that cost about as much as the turn they save are left to the agent: a read of more than REPORT_CHARS characters is not put in", async () => {
    expect(REPORT_CHARS).toBe(16_000);
    // 60 lines of some 330 characters: a wide list.
    const wide: ListFixture = { ...stock(60, true), lines: stock(60, true).lines.map((l, i) => `${l} | ${"x".repeat(280)}${i} {60}`) };
    const a = answer(wide);
    const r = reportRead(a);
    expect(r).toEqual({ id: "usr", from: 0, to: 59, total: 60 });
    const whole = await read(wide, 0, 59);
    expect(whole.length).toBeGreaterThan(REPORT_CHARS);
    expect(withReportRows(a, "usr", whole)).toBeUndefined();
    // The same list with rows of some 30 characters is put in.
    expect(withReportRows(answer(stock(60, true)), "usr", await read(stock(60, true), 0, 59))).toContain("  row 59: M-059 | Part 59 | 600 | PC");
  });
  test("a read that holds no rows of the list leaves the answer as it was (undefined)", () => {
    const a = answer(stock(30, true));
    expect(withReportRows(a, "usr", "ONE usr rows 0-29")).toBeUndefined();
    expect(withReportRows(a, "usr", 'TRANSACTION ZSTK\nusr  list  30 rows (visible 10, below 3 title rows; scroll for the others)\n  (no rows 0 to 29: the list has fewer lines)')).toBeUndefined();
    expect(withReportRows(a, "other", "other  list  3 rows\n  row 0: A\n  (rows 0 to 0 of 3.)")).toBeUndefined();
  });
});

describe("listOnShow: the same list on show again is told from another result", () => {
  test("the list's line and the lines under it, nothing around them", () => {
    const a = answer(stock(30, true));
    const on = listOnShow(a, "usr").split("\n");
    expect(on[0]).toBe('usr  list  30 rows (visible 10, below 3 title rows; all of them in one read: sap_look {"id":"usr","rows":"0-29"})');
    expect(on.length).toBe(12);
    expect(on.at(-1)).toBe("  row 9: M-009 | Part 9 | 100 | PC");
    // The status bar and the buttons are no part of it: SAP's message goes with the next request, the list stays.
    expect(listOnShow(a.replace("S: 30 items displayed", "S: other"), "usr")).toBe(on.join("\n"));
    // Another result: more rows, or other values on show.
    expect(listOnShow(answer(stock(31, true)), "usr")).not.toBe(on.join("\n"));
    expect(listOnShow(a.replace("Part 4", "Part X"), "usr")).not.toBe(on.join("\n"));
    expect(listOnShow(a, "other")).toBe("");
    // Not the hints of its line, which a later view of the same screen says in brief (core/views.ts hintsOnce).
    const brief = a.replace(/\)  \(rows numbered in the whole list[^\n]*\)$/m, ")  (rows numbered in the whole list; as explained before)");
    expect(brief).not.toBe(a);
    expect(listOnShow(brief, "usr")).toBe(on.join("\n"));
  });
});

describe("Views.withdraw: a view that was counted as given and did not go out", () => {
  const f = stock(30, true);
  const at = (first: number) => `${compact(listView(f, first))}\nsbar  status  S: 30 items displayed`;
  test("is no basis for the next answer: the screen read after it comes whole, with its hints whole", () => {
    const views = new Views();
    views.acted("s", at(0));
    views.withdraw("s");
    const out = views.acted("s", at(13));
    expect(out).toStartWith(`${WHOLE_SCREEN}\n`);
    expect(out).toContain('rows numbered in the whole list below its 3 title rows: "rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"usr","row":N,"col":<col>}');
    expect(out).toContain("  row 13: M-013 | Part 13 | 140 | PC");
  });
  test("the other way round: without it the answer counts from the view the agent never got, its hints \"as explained before\"", () => {
    const views = new Views();
    views.acted("s", at(0));
    const out = views.acted("s", at(13));
    expect(out).toContain("as explained before");
    expect(out).not.toContain('e.g. {"do":"dblclick"');
  });
  test("the views given before it stay: a session with none is left alone", () => {
    const views = new Views();
    views.withdraw("s");
    const before = views.acted("s", at(0));
    views.acted("s", at(13));
    views.withdraw("s");
    expect(views.last("s")).toBeUndefined();
    // Given again from the start: the whole view, as the first time.
    expect(views.acted("s", at(0))).toBe(before);
  });
});
