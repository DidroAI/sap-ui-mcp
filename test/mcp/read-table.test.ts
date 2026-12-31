/**
 * readTable (GitHub #303) through the MCP server, on SE16N in memory (test/helpers/se16n-fake.ts) whose guard rating is
 * Web GUI's own: one action opens SE16N, sets the table, the filters and the maximum of hits, runs F8 and reads the rows,
 * each step judged by the guard; it says how many rows matched and whether it was cut off. Both ways for the guard:
 * every step runs with SAP_WRITE=off, and a step the guard rates as a write is not run, even with SAP_WRITE=on. Also
 * "cols":"*" on sap_look through the server, and the cap of a read of every column.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { maskerFromEnv, resetMasker } from "../../src/mask/mask.js";
import { READ_BUDGET } from "../../src/core/reads.js";
import type { Surface } from "../../src/core/types.js";
import { Ledger, type LedgerEntry } from "../../src/act/ledger.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { companies, FakeSe16n, GRID } from "../helpers/se16n-fake.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

async function setup(env: Record<string, string> = {}, surfaces?: Surface[], options: { ledger?: Ledger; busyWaitMs?: number } = {}) {
  const sap = new FakeSe16n();
  resetMasker();
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: surfaces ?? [sap], pollMs: 5, mask: maskerFromEnv(env), ...(options.ledger ? { ledger: options.ledger } : {}), ...(options.busyWaitMs ? { busyWaitMs: options.busyWaitMs } : {}) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { sap, call };
}

const rowLines = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+/.test(l));
const steps = (sap: FakeSe16n) => sap.acts.map((a) => (a.do === "key" ? `key ${a.key}` : a.do === "okcode" ? `okcode ${a.value}` : `set ${a.row ?? String(a.id).split("/").pop()}=${a.value}`));

describe("readTable: a table's rows in one action, through SE16N", () => {
  test("T001 where LAND1 = US, columns BUKRS and BUTXT: each step judged and run with SAP_WRITE=off, the rows and how many match", async () => {
    const { sap, call } = await setup();
    const r = await call("sap_act", { do: "readTable", table: "t001", where: { LAND1: "US" }, cols: "BUKRS,BUTXT" });
    expect(r.error).toBe(false);
    expect(steps(sap)).toEqual(["okcode /nSE16N", "set ctxtGD-TAB=T001", "key Enter", "set txtGD-MAX_LINES=201", "set 4=US", "key F8"]);
    // Every step was judged before it ran: one rating per act, the act's own action.
    expect(sap.assessed).toHaveLength(sap.acts.length);
    expect(r.text.split("\n")[0]).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    const rows = rowLines(r.text);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("1000");
    expect(rows[0]).toContain("Company 0");
    expect(rows[1]).toContain("1005");
    // Only the columns asked for.
    expect(r.text).not.toContain("City 0");
    expect(r.text).not.toContain("USD");
  });

  test('without "cols": every column of the grid, and "columns" is taken for "cols"', async () => {
    const all = await setup();
    const r = await all.call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "US" } });
    expect(rowLines(r.text)[0]).toContain("x0-15");
    expect(rowLines(r.text)[0]).toContain("City 0");
    const named = await setup();
    const n = await named.call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "US" }, columns: ["BUKRS", "ORT01"] });
    expect(rowLines(n.text)[0]).toContain("City 0");
    expect(rowLines(n.text)[0]).not.toContain("Company 0");
  });

  test('more than 200 rows match: rows 0 to 199 are read, and the answer says it was cut off', async () => {
    const { sap, call } = await setup();
    sap.tables.T001 = companies(260);
    const r = await call("sap_act", { do: "readTable", table: "T001", cols: "BUKRS" });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe('readTable T001 (SE16N): more than 200 rows match; rows 0 to 199 are read (narrow "where" for the others).');
    const rows = rowLines(r.text);
    expect(rows).toHaveLength(200);
    expect(new Set(rows.map((l) => /row (\d+)/.exec(l)?.[1])).size).toBe(200);
  });

  test("every column of many rows: cut to what an answer holds, with the row it stopped at and the call that reads on", async () => {
    const { sap, call } = await setup();
    sap.tables.T001 = companies(200);
    for (const row of sap.tables.T001!.rows) for (let k = 0; k < 16; k++) row[`ZF${String(k).padStart(2, "0")}`] = `${"v".repeat(12)}${k}`;
    const r = await call("sap_act", { do: "readTable", table: "T001" });
    expect(r.text.length).toBeLessThanOrEqual(READ_BUDGET + 200);
    expect(r.text).toMatch(/cut after row \d+: an answer holds 30,000 characters at most; sap_look \{"id":"[^"]+","rows":"\d+-199","cols":"\*"\} reads on/);
  });

  test("SAP still busy after F8 (the wait ran out): stopped with what to do, never \"no row matches\"", async () => {
    const sap = new FakeSe16n();
    sap.busyAfterF8 = true;
    const { call } = await setup({}, [sap], { busyWaitMs: 40 });
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "US" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped: SAP is still working, or its answer was lost (waited 15 s): look again in a moment (sap_look)");
    expect(r.text).not.toContain("no row matches");
  });

  test("no row matches (SAP's E \"No values found\"): 0 rows, with the filter; F8 ran and nothing else after it", async () => {
    const { sap, call } = await setup();
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "XX" } });
    expect(r.error).toBe(false);
    expect(r.text).toBe("readTable T001 (SE16N, where LAND1=XX): 0 rows match.");
    expect(steps(sap).at(-1)).toBe("key F8");
  });

  test("a field the table does not have: stopped before F8, with the fields SE16N lists", async () => {
    const { sap, call } = await setup();
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { LAND2: "US" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped: T001 has no field LAND2 in SE16N's field list; its fields: MANDT, BUKRS, BUTXT, ORT01, LAND1");
    expect(steps(sap)).not.toContain("key F8");
  });

  test("a filter field deep in a field list that shows 2 rows: found past what one read scrolls to (60 pages), and set in its row", async () => {
    const { sap, call } = await setup();
    sap.visible = 2;
    const t = sap.tables.T001!;
    for (let i = t.fields.length; i < 160; i++) (t.fields.push(`ZZ${i}`), t.texts.push(`Extra ${i}`));
    for (const k of [0, 3]) t.rows[k]!.ZZ130 = "A";
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { ZZ130: "A" }, cols: "BUKRS" });
    expect(r.error).toBe(false);
    expect(steps(sap)).toContain("set 130=A");
    expect(r.text.split("\n")[0]).toBe("readTable T001 (SE16N, where ZZ130=A): 2 rows match.");
  });

  test('a field list whose size the reader cannot tell ("rows ?"): read on to a field past row 200, and to the end for one it lacks', async () => {
    const wide = () => {
      const sap = new FakeSe16n();
      sap.counted = false;
      const t = sap.tables.T001!;
      for (let i = t.fields.length; i < 260; i++) (t.fields.push(`ZZ${i}`), t.texts.push(`Extra ${i}`));
      t.rows[1]!.ZZ230 = "B";
      return sap;
    };
    const found = await setup({}, [wide()]);
    const r = await found.call("sap_act", { do: "readTable", table: "T001", where: { ZZ230: "B" }, cols: "BUKRS" });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("readTable T001 (SE16N, where ZZ230=B): 1 row match.");
    const lacking = wide();
    const none = await setup({}, [lacking]);
    const n = await none.call("sap_act", { do: "readTable", table: "T001", where: { ZZ999: "B" } });
    expect(n.error).toBe(true);
    expect(n.text).toContain("T001 has no field ZZ999 in SE16N's field list");
    expect(steps(lacking)).not.toContain("key F8");
  });

  // 0.9.1 check, live (F3): PLAF where PEDTR (row 13) and PSTTR (row 12), in that order, on ECC's Web GUI. PEDTR's set
  // scrolled the field list to row 13; PSTTR's then did not bring row 12 back: "row 12 ... could not be scrolled into
  // view (the table shows rows 13 to 20)". The other order ran. Synthetic planned orders, 30 fields.
  test('filters are set from the top of the field list down, whatever their order in "where"', async () => {
    const sap = new FakeSe16n();
    sap.stuckOneUp = true;
    sap.dateFormat = "YYYY-MM-DD";
    const fields = ["MANDT", "PLNUM", ...Array.from({ length: 10 }, (_, i) => `ZF${i}`), "PSTTR", "PEDTR", ...Array.from({ length: 16 }, (_, i) => `ZG${i}`)];
    const day = (i: number) => `200${i}0828`;
    sap.tables.PLAF = { fields, texts: fields.map((f) => `Text ${f}`), dates: ["PSTTR", "PEDTR"], rows: Array.from({ length: 4 }, (_, i) => ({ MANDT: "100", PLNUM: String(36219 + i), PSTTR: day(i + 4), PEDTR: day(i + 4) })) };
    const { call } = await setup({}, [sap]);
    const where = { PEDTR: "2005-01-01..2006-12-31", PSTTR: "2005-01-01..2006-12-31" };
    const r = await call("sap_act", { do: "readTable", table: "PLAF", where, cols: "PLNUM,PSTTR,PEDTR" });
    expect(r.text.split("\n")[0]).not.toContain("could not be scrolled into view");
    expect(r.error).toBe(false);
    // The answer names the filters as sent.
    expect(r.text.split("\n")[0]).toBe("readTable PLAF (SE16N, where PEDTR=2005-01-01..2006-12-31, PSTTR=2005-01-01..2006-12-31): 2 rows match.");
    expect(steps(sap).filter((s) => /^set \d+=/.test(s))).toEqual(["set 12=2005-01-01", "set 12=2006-12-31", "set 13=2005-01-01", "set 13=2006-12-31"]);
    // The same call again (the rows kept, the list read again only where they are): the same order.
    sap.acts = [];
    expect((await call("sap_act", { do: "readTable", table: "PLAF", where, cols: "PLNUM" })).error).toBe(false);
    expect(steps(sap).filter((s) => /^set \d+=/.test(s))).toEqual(["set 12=2005-01-01", "set 12=2006-12-31", "set 13=2005-01-01", "set 13=2006-12-31"]);
  });

  test("a table SE16N does not know: stopped with SAP's message and the screen", async () => {
    const { sap, call } = await setup();
    const r = await call("sap_act", { do: "readTable", table: "ZNOPE" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('readTable ZNOPE stopped: SE16N did not take table ZNOPE: SAP says E "Table ZNOPE is not in the ABAP Dictionary"');
    expect(r.text).toContain("TRANSACTION SE16N");
    expect(steps(sap)).not.toContain("key F8");
  });
});

describe("readTable and the guard, both ways", () => {
  test("a step the guard rates as a write is not run, even with SAP_WRITE=on; nothing runs after it", async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    sap.rate = (a) => (a.do === "key" && ["8", "F8"].includes(String(a.key)) ? { risk: "commit", reason: 'button "Post (F8)"' } : undefined);
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "US" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain('readTable T001 stopped at key F8: Not run: readTable only reads, and this step may write (button "Post (F8)")');
    expect(steps(sap)).not.toContain("key F8");
  });

  test("SAP_WRITE=off: the same step is refused by the guard, and F8 never reaches SAP", async () => {
    const { sap, call } = await setup();
    sap.rate = (a) => (a.do === "key" && ["8", "F8"].includes(String(a.key)) ? { risk: "commit", reason: 'button "Post (F8)"' } : undefined);
    const r = await call("sap_act", { do: "readTable", table: "T001" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("stopped at key F8");
    expect(steps(sap)).not.toContain("key F8");
  });

  test("SE16N not allowed (SAP_BLOCK_TCODES): the okcode is refused and nothing reaches SAP", async () => {
    const { sap, call } = await setup({ SAP_BLOCK_TCODES: "SE16N" });
    const r = await call("sap_act", { do: "readTable", table: "T001" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped at okcode /nSE16N: Refused:");
    expect(sap.acts).toEqual([]);
  });

  test("among other steps of actions it is refused with the call to send alone; nothing runs", async () => {
    const { sap, call } = await setup();
    const r = await call("sap_act", { actions: [{ do: "okcode", value: "/nSMEN" }, { do: "readTable", table: "T001" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain('readTable runs as a call of its own, not among other steps: send {"do":"readTable","table":"T001"} alone');
    expect(sap.acts).toEqual([]);
  });

  test("wrong arguments: what is wrong and an example; nothing runs", async () => {
    for (const [args, says] of [
      [{ do: "readTable" }, 'readTable needs "table"'],
      [{ do: "readTable", table: "T001; DROP" }, 'readTable needs "table"'],
      [{ do: "readTable", table: "T001", where: ["LAND1"] }, '"where" is an object of field and value'],
      [{ do: "readTable", table: "T001", where: { "LAND1 OR 1": "US" } }, "is no field name"],
      [{ do: "readTable", table: "T001", where: { LAND1: "US\n/nSE38" } }, "is one line"],
      // SE16N reads an empty From value as no filter: every row would come back under "where LOEVM".
      [{ do: "readTable", table: "T001", where: { LAND1: "" } }, "SE16N reads an empty value as no filter"],
      [{ do: "readTable", table: "T001", row: 1 }, 'readTable takes "table", "where" and "cols", not "row"'],
    ] as [Record<string, unknown>, string][]) {
      const { sap, call } = await setup();
      const r = await call("sap_act", args);
      expect([args, r.error, r.text.includes(says), r.text.includes("Nothing ran")]).toEqual([args, true, true, true]);
      expect(sap.acts).toEqual([]);
    }
  });

  test('"where" as "A=1&B=2" is taken as meant', async () => {
    const { sap, call } = await setup();
    const r = await call("sap_act", { do: "readTable", table: "T001", where: "LAND1=US&WAERS=USD", cols: "BUKRS" });
    expect(r.error).toBe(false);
    expect(steps(sap)).toEqual(["okcode /nSE16N", "set ctxtGD-TAB=T001", "key Enter", "set txtGD-MAX_LINES=201", "set 4=US", "set 5=USD", "key F8"]);
  });

  test('"timeout" goes to every step (a large table\'s F8 may take long)', async () => {
    const { sap, call } = await setup();
    await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "US" }, timeout: 400 });
    expect(sap.acts.length).toBe(6);
    expect(sap.acts.every((a) => a.timeout === 400)).toBe(true);
  });

  test("a Fiori session: says where readTable runs; nothing runs", async () => {
    const fiori = new FakeSurface("fiori");
    fiori.add({ id: "chrome:9", system: "S4H", transaction: "#Shell-home" });
    const { call } = await setup({}, [fiori]);
    const r = await call("sap_act", { do: "readTable", table: "T001" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable runs in an SAP GUI or Web GUI session (SE16N); this one is fiori. Nothing ran.");
    expect(fiori.acts()).toEqual([]);
  });
});

describe("readTable: masking and the ledger", () => {
  test("SAP_MASK_FIELDS=LAND1: the filter's value and the column's values are hidden in the answer", async () => {
    const { sap, call } = await setup({ SAP_MASK_FIELDS: "LAND1" });
    for (const row of sap.tables.T001!.rows) if (row.LAND1 === "US") row.LAND1 = "Atlantis";
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "Atlantis" }, cols: "BUKRS,LAND1" });
    expect(r.error).toBe(false);
    expect(rowLines(r.text)).toHaveLength(3);
    expect(r.text).not.toContain("Atlantis");
    expect(r.text).toContain("[masked]");
  });

  test("SAP_MASK_FIELDS by the field's label (Country): the filter's value is hidden in the ledger line of its step", async () => {
    // The step's line is written before the grid shows the column: the value is learned from SE16N's label first.
    const dir = await tmp("sap-rt-label-");
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-23T10:00:00Z"));
    const sap = new FakeSe16n();
    for (const row of sap.tables.T001!.rows) if (row.LAND1 === "US") row.LAND1 = "Atlantis";
    const { call } = await setup({ SAP_MASK_FIELDS: "Country" }, [sap], { ledger });
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "Atlantis" }, cols: "BUKRS" });
    expect(r.error).toBe(false);
    expect(rowLines(r.text)).toHaveLength(3);
    expect(r.text).not.toContain("Atlantis");
    const raw = await readFile(join(dir, "2026-12-23.jsonl"), "utf8");
    expect(raw.split("\n").filter(Boolean)).toHaveLength(6);
    expect(raw).not.toContain("Atlantis");
  });

  test("a listed field's value under 3 characters (LAND1 = US), or a unit (WAERS = USD): refused before anything runs, as SE16N's field list would show it; in no ledger line", async () => {
    for (const [field, value] of [["LAND1", "US"], ["WAERS", "USD"]] as const) {
      const dir = await tmp("sap-rt-short-");
      const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-23T10:00:00Z"));
      const sap = new FakeSe16n();
      const { call } = await setup({ SAP_MASK_FIELDS: field }, [sap], { ledger });
      const r = await call("sap_act", { do: "readTable", table: "T001", where: { [field]: value }, cols: "BUKRS" });
      expect([field, r.error, r.text]).toEqual([field, true, `${field} is in SAP_MASK_FIELDS, and its value is too short to hide in SE16N's field list (under 3 characters, or a unit): filter by other fields. Nothing ran.`]);
      expect(sap.acts).toEqual([]);
      expect(await readFile(join(dir, "2026-12-23.jsonl"), "utf8").catch(() => "")).not.toContain(`"${value}"`);
    }
  });

  test("listed by its label (Country), a value under 3 characters: stopped before any filter is set; neither the answer nor the ledger holds it", async () => {
    const dir = await tmp("sap-rt-short-label-");
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-23T10:00:00Z"));
    const sap = new FakeSe16n();
    const { call } = await setup({ SAP_MASK_FIELDS: "Country" }, [sap], { ledger });
    const r = await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped: LAND1 is in SAP_MASK_FIELDS, and its value is too short to hide in SE16N's field list (under 3 characters, or a unit): filter by other fields. Nothing was selected.");
    expect(steps(sap)).toEqual(["okcode /nSE16N", "set ctxtGD-TAB=T001", "key Enter", "set txtGD-MAX_LINES=201"]);
    expect(r.text).not.toContain("=US");
    const raw = await readFile(join(dir, "2026-12-23.jsonl"), "utf8");
    expect(raw.split("\n").filter(Boolean)).toHaveLength(4);
    expect(raw).not.toContain('"US"');
  });

  test("every step is a line of the ledger, the listed value masked there too", async () => {
    const dir = await tmp("sap-rt-ledger-");
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-23T10:00:00Z"));
    const sap = new FakeSe16n();
    for (const row of sap.tables.T001!.rows) if (row.LAND1 === "US") row.LAND1 = "Atlantis";
    const { call } = await setup({ SAP_MASK_FIELDS: "LAND1" }, [sap], { ledger });
    await call("sap_act", { do: "readTable", table: "T001", where: { LAND1: "Atlantis" } });
    const raw = await readFile(join(dir, "2026-12-23.jsonl"), "utf8");
    const e = raw.split("\n").filter(Boolean).map((l) => JSON.parse(l) as LedgerEntry);
    expect(e.map((x) => [x.outcome, x.action.do])).toEqual([
      ["ran", "okcode"],
      ["ran", "set"],
      ["ran", "key"],
      ["ran", "set"],
      ["ran", "set"],
      ["ran", "key"],
    ]);
    expect(raw).not.toContain("Atlantis");
  });
});

describe('"cols":"*" on sap_look through the server', () => {
  test("SAP GUI and Web GUI readers get *; any other gets no columns (all it has)", async () => {
    for (const name of ["webgui", "sapgui", "fiori"] as const) {
      const s = new FakeSurface(name);
      const seen: (string[] | undefined)[] = [];
      s.add({ id: `${name}:1`, system: "XYZ" }, { lookId: (o) => (seen.push(o.cols), `${o.id}  grid  1 rows; columns: A=Doc\n  row 0: 1`) });
      const { call } = await setup({}, [s]);
      await call("sap_look", { id: "grid1", cols: "*" });
      expect([name, seen[0]]).toEqual([name, name === "fiori" ? undefined : ["*"]]);
    }
  });

  test("a read of every column past what an answer holds: cut, with the call that reads on", async () => {
    const s = new FakeSurface("webgui");
    s.add({ id: "webgui:1", system: "XYZ" }, { lookId: (o) => [`${o.id}  grid  200 rows; columns: A=Doc | B=Text`, ...Array.from({ length: 200 }, (_, r) => `  row ${r}: ${r} | ${"t".repeat(300)}`)].join("\n") });
    const { call } = await setup({}, [s]);
    const r = await call("sap_look", { id: "cntlG/shell", rows: "0-199", cols: "*" });
    expect(r.text.length).toBeLessThanOrEqual(READ_BUDGET);
    expect(r.text).toMatch(/cut after row (\d+): an answer holds 30,000 characters at most; sap_look \{"id":"cntlG\/shell","rows":"\d+-199","cols":"\*"\} reads on/);
    // A read of named columns is not cut (as before).
    const named = await call("sap_look", { id: "cntlG/shell", rows: "0-199", cols: "A,B" });
    expect(named.text).not.toContain("cut after row");
  });
});

// The grid's id as the answer writes it.
void GRID;
