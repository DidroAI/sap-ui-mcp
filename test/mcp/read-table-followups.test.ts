/**
 * readTable after the 0.9.0 after-fixes check (bench/results/release-0.9.0-final-check-2026-12-24.md, N1, N3, N4), on
 * synthetic SE16N data (test/helpers/se16n-fake.ts, which reads 8 digits without separators in the user's format's order,
 * as SAP does):
 * - N4: five readTables in one call took 62 s on Web GUI, past the 60 s an MCP client waits by default: a call starts no
 *   read that would take it past its time budget, and names the reads left as the call to send next;
 * - N3: more than 5 readTables in one call: the first 5 run, the rest is the call to send next (a call with a step that
 *   is wrong, or with other steps, is still refused before anything runs);
 * - N1: a bare 8-digit date of 2001 to 2012 in a field whose name does not say it holds a date ("20021204") is a valid
 *   DDMMYYYY to a DD.MM.YYYY logon (20.02.1204): SAP took it, no error, and the answer said "0 rows match" (4 rows on
 *   04.12.2002); and every date form readTable takes, on each of SAP's six date formats, gives the rows of that date.
 * The guard both ways on what now runs: every step judged, none that may write, also with SAP_WRITE=on.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { maskerFromEnv, resetMasker } from "../../src/mask/mask.js";
import type { Driver, SessionInfo, Surface } from "../../src/core/types.js";
import { Ledger } from "../../src/act/ledger.js";
import { createServer } from "../../src/mcp/server.js";
import { deliveries, type FakeTable, FakeSe16n } from "../helpers/se16n-fake.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

async function setup(env: Record<string, string> = {}, sap = new FakeSe16n(), surface?: Surface, ledger?: Ledger) {
  sap.tables.LIKP ??= deliveries(40);
  resetMasker();
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface ?? sap], pollMs: 5, mask: maskerFromEnv(env), clock: () => sap.ms, ...(ledger ? { ledger } : {}) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { sap, call };
}

const first = (text: string) => text.split("\n")[0];
const heads = (text: string) => text.split("\n").filter((l) => l.startsWith("readTable "));
const steps = (sap: FakeSe16n) => sap.acts.map((a) => (a.do === "key" ? `key ${a.key}` : a.do === "okcode" ? `okcode ${a.value}` : `set ${a.row ?? String(a.id).split("/").pop()}${a.col ? `.${a.col}` : ""}=${a.value}`));
const T001 = (land1: string) => ({ do: "readTable", table: "T001", where: { LAND1: land1 }, cols: "BUKRS" });
const COUNTRIES = ["US", "DE", "XX", "FR", "IT", "ES", "NL"];
const ANSWERS: Record<string, string> = { US: "3 rows match", DE: "9 rows match", XX: "0 rows match" };
const answerOf = (land1: string) => `readTable T001 (SE16N, where LAND1=${land1}): ${ANSWERS[land1] ?? "0 rows match"}.`;

/** Two SE16N sessions of one Web GUI logon: the first opens the second as a new tab (newSession). */
function twoTabs() {
  const source = new FakeSe16n();
  const child = new FakeSe16n();
  child.info = { ...child.info, id: "webgui:2" };
  let open = false;
  const surface: Surface = {
    name: "webgui",
    discover: async (): Promise<SessionInfo[]> => [...(await source.discover()), ...(open ? await child.discover() : [])],
    open: async (info): Promise<Driver> => {
      if (info.id === child.info.id) return child.driver();
      const d = source.driver();
      d.openWebGuiTab = async () => {
        open = true;
        return { id: child.info.id, verified: true };
      };
      return d;
    },
    doctor: async () => [],
  };
  return { source, child, surface };
}

describe("N4: a call answers in time, within the 60 s an MCP client waits by default", () => {
  test("five reads of 12 s each (62 s live): three run, the other two are the call to send next; not an error", async () => {
    const sap = new FakeSe16n();
    sap.f8Ms = 12_000;
    const { call } = await setup({}, sap);
    const reads = COUNTRIES.slice(0, 5).map(T001);
    const r = await call({ actions: reads });
    expect(r.error).toBe(false);
    expect(heads(r.text)).toEqual(["US", "DE", "XX"].map(answerOf));
    expect(sap.f8s).toHaveLength(3);
    expect(sap.ms).toBeLessThan(60_000);
    expect(r.text).toContain(`send next:\n${JSON.stringify({ actions: reads.slice(3) })}`);
  });

  test("one read of 30 s: the call ends after it, the other four are the next call", async () => {
    const sap = new FakeSe16n();
    sap.f8Ms = 30_000;
    const { call } = await setup({}, sap);
    const reads = COUNTRIES.slice(0, 5).map(T001);
    const r = await call({ actions: reads });
    expect([r.error, heads(r.text)]).toEqual([false, [answerOf("US")]]);
    expect(sap.f8s).toHaveLength(1);
    expect(r.text).toContain(`send next:\n${JSON.stringify({ actions: reads.slice(1) })}`);
  });

  test("fast reads: all five run, as before", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: COUNTRIES.slice(0, 5).map(T001) });
    expect([r.error, heads(r.text).length, sap.f8s.length]).toEqual([false, 5, 5]);
    expect(r.text).not.toContain("send next");
  });

  test("one readTable alone is never cut, however long it takes", async () => {
    const sap = new FakeSe16n();
    sap.f8Ms = 90_000;
    const { call } = await setup({}, sap);
    const r = await call({ actions: [T001("US")] });
    expect([r.error, r.text.split("\n")[0]]).toEqual([false, answerOf("US")]);
    expect(r.text).not.toContain("send next");
  });

  test("a read left for the next call is never sent to SAP, and the guard judged only the steps that ran", async () => {
    const sap = new FakeSe16n();
    sap.f8Ms = 25_000;
    const { call } = await setup({ SAP_WRITE: "on" }, sap);
    await call({ actions: [T001("US"), T001("DE"), T001("FR")] });
    expect(steps(sap).filter((s) => s.startsWith("set ctxtGD-TAB"))).toHaveLength(1);
    expect(sap.assessed).toHaveLength(sap.acts.length);
  });
});

describe("N3: more than 5 readTables in one call: the first 5 run, the rest is the call to send next", () => {
  test("seven valid reads: five run, the last two are the call to send next; not an error", async () => {
    const { sap, call } = await setup();
    const reads = COUNTRIES.map(T001);
    const r = await call({ actions: reads });
    expect(r.error).toBe(false);
    expect(heads(r.text)).toEqual(COUNTRIES.slice(0, 5).map(answerOf));
    expect(sap.f8s).toHaveLength(5);
    expect(r.text).toContain(`send next:\n${JSON.stringify({ actions: reads.slice(5) })}`);
  });

  test("six: the sixth is the call to send next, alone", async () => {
    const { sap, call } = await setup();
    const reads = COUNTRIES.slice(0, 6).map(T001);
    const r = await call({ actions: reads });
    expect([r.error, sap.f8s.length]).toEqual([false, 5]);
    expect(r.text).toContain(`send next:\n${JSON.stringify(reads[5])}`);
  });

  test("a wrong step among seven (the seventh): refused before anything runs, naming it", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [...COUNTRIES.slice(0, 6).map(T001), { ...T001("NL"), row: 1 }] });
    expect(r.error).toBe(true);
    expect(r.text).toStartWith('Action 7 of 7: readTable takes "table", "where" and "cols", not "row"');
    expect(r.text).toEndWith("Nothing ran.");
    expect(sap.acts).toEqual([]);
  });

  test("seven with another step among them: still refused before anything runs", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [...COUNTRIES.slice(0, 6).map(T001), { do: "key", key: "Enter" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("not among other steps");
    expect(sap.acts).toEqual([]);
  });

  test("beside newSession: the first five read in the new session, the rest named", async () => {
    const { source, child, surface } = twoTabs();
    const { call } = await setup({}, child, surface);
    const reads = COUNTRIES.map(T001);
    const r = await call({ session: "webgui:1", newSession: "SE16N", actions: reads });
    expect(r.error).toBe(false);
    expect(heads(r.text)).toHaveLength(5);
    expect([source.acts, child.f8s.length]).toEqual([[], 5]);
    expect(r.text).toContain(`send next:\n${JSON.stringify({ actions: reads.slice(5) })}`);
  });

  test("a listed field's value (SAP_MASK_FIELDS=BUTXT) is masked in the call to send next", async () => {
    const { call } = await setup({ SAP_MASK_FIELDS: "BUTXT" });
    const reads = [...COUNTRIES.slice(0, 5).map(T001), { do: "readTable", table: "T001", where: { BUTXT: "Company 42" } }];
    const r = await call({ actions: reads });
    expect(r.text).toContain('send next:\n{"do":"readTable","table":"T001","where":{"BUTXT":"[masked]"}}');
    expect(r.text).not.toContain("Company 42");
  });

  test("the guard both ways: SE16N not allowed (SAP_BLOCK_TCODES), the first refused, nothing reaches SAP, the rest named", async () => {
    const { sap, call } = await setup({ SAP_BLOCK_TCODES: "SE16N" });
    const r = await call({ actions: COUNTRIES.map(T001) });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped at okcode /nSE16N: Refused:");
    expect(sap.acts).toEqual([]);
  });

  test("the guard both ways: with SAP_WRITE=on, an F8 rated a write in the second read is not run, nor anything after it", async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    let f8 = 0;
    sap.rate = (a) => (a.do === "key" && ["8", "F8"].includes(String(a.key)) && ++f8 === 2 ? { risk: "commit", reason: 'button "Post (F8)"' } : undefined);
    const r = await call({ actions: COUNTRIES.map(T001) });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped at key F8: Not run: readTable only reads");
    expect(sap.f8s).toHaveLength(1);
    expect(r.text).toContain(`send next:\n${JSON.stringify({ actions: COUNTRIES.slice(2).map(T001) })}`);
  });
});

// ---- N1 and the date forms ------------------------------------------------------------------------------------------

/** The day `n` days after `ymd` (YYYYMMDD), as YYYYMMDD. */
function plus(ymd: string, n: number): string {
  const t = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)) + n));
  return t.toISOString().slice(0, 10).replace(/-/g, "");
}
/**
 * Orders around two days, one row a day from 7 days before to 7 days after each: 2002-12-04 (a year of 2001 to 2012,
 * day and month 12 or less: a DD.MM.YYYY logon reads it as 20.02.1204 when typed bare) and 2024-06-20. GLTRP holds a
 * date though its name does not say so, ERDAT's name says it; AUFNR is "D" and the day, to tell the rows read.
 */
function orders(): FakeTable {
  const days = ["20021204", "20240620"].flatMap((d) => Array.from({ length: 15 }, (_, i) => plus(d, i - 7)));
  return { fields: ["MANDT", "AUFNR", "ERDAT", "GLTRP"], texts: ["Client", "Order", "Created On", "Basic fin."], dates: ["ERDAT", "GLTRP"], rows: days.map((d) => ({ MANDT: "100", AUFNR: `D${d}`, ERDAT: d, GLTRP: d })) };
}
const DAYS = orders().rows.map((r) => r.ERDAT as string);
const FORMATS = ["DD.MM.YYYY", "MM/DD/YYYY", "MM-DD-YYYY", "YYYY.MM.DD", "YYYY/MM/DD", "YYYY-MM-DD"];

const write = (ymd: string, f: string) => f.replace("YYYY", ymd.slice(0, 4)).replace("MM", ymd.slice(4, 6)).replace("DD", ymd.slice(6, 8));
const MIN = "00010101";
const MAX = "99991231";

/**
 * Every date form readTable takes for day `d` in a field named as a date (ERDAT) or not (GLTRP), and the days it means.
 * In a field not named as a date, an operator or an open end takes a date written with separators only (with a bare
 * number the field could be a document's): those are refused before anything runs, as before, and not listed here.
 */
function forms(d: string, named: boolean): [string, string, string][] {
  const [y, before, after] = [d.slice(0, 4), plus(d, -1), plus(d, 1)];
  const iso = (x: string) => write(x, "YYYY-MM-DD");
  const list: [string, string, string][] = [
    [iso(d), d, d],
    [write(d, "YYYY/MM/DD"), d, d],
    [write(d, "YYYY.MM.DD"), d, d],
    [write(d, "MM/DD/YYYY"), d, d],
    [write(d, "DD.MM.YYYY"), d, d],
    [write(d, "MM-DD-YYYY"), d, d],
    [d, d, d],
    [`=${iso(d)}`, d, d],
    [`=${d}`, d, d],
    [`>=${iso(d)}`, d, MAX],
    [`>${iso(d)}`, after, MAX],
    [`<=${iso(d)}`, MIN, d],
    [`<${iso(d)}`, MIN, before],
    [`>=${write(d, "DD.MM.YYYY")}`, d, MAX],
    [`${iso(before)}..${iso(after)}`, before, after],
    [`${write(before, "DD.MM.YYYY")}..${write(after, "DD.MM.YYYY")}`, before, after],
    [`${write(before, "MM/DD/YYYY")}..${write(after, "MM/DD/YYYY")}`, before, after],
    [`${before}..${after}`, before, after],
    [`${iso(d)}..`, d, MAX],
    [`..${iso(d)}`, MIN, d],
    [`*${y}`, `${y}0101`, `${y}1231`],
    [`${y}*`, `${y}0101`, `${y}1231`],
  ];
  if (named) list.push([`>=${d}`, d, MAX], [`<${d}`, MIN, before], [`${d}..`, d, MAX], [`..${d}`, MIN, d], [y, `${y}0101`, `${y}1231`]);
  return list;
}

/**
 * Runs each form on a fresh logon of user format `format`, and with `known` on one logon after a read that told the
 * server the format (for 2002-12-04 only: a day past 12 changes nothing once the format is known); the forms whose
 * answer is not the rows of their days, each with its first line.
 */
async function formsOn(format: string, field: "ERDAT" | "GLTRP", known: boolean): Promise<string[]> {
  const wrong: string[] = [];
  const logon = async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = format;
    return (await setup({}, sap)).call;
  };
  let call = await logon();
  if (known) await call({ do: "readTable", table: "AFKO", where: { ERDAT: "2024-06-20" }, cols: "AUFNR" });
  for (const d of known ? ["20021204"] : ["20021204", "20240620"])
    for (const [value, lo, hi] of forms(d, field === "ERDAT")) {
      if (!known) call = await logon();
      const r = await call({ do: "readTable", table: "AFKO", where: { [field]: value }, cols: "AUFNR" });
      const want = DAYS.filter((x) => x >= lo && x <= hi).map((x) => `D${x}`);
      const got = [...r.text.matchAll(/^ {2}row \d+: (D\d{8})$/gm)].map((m) => m[1]);
      const count = /: (\d+) rows? match\./.exec(first(r.text) ?? "")?.[1];
      if (r.error || Number(count) !== want.length || got.join() !== want.join()) wrong.push(`${format} ${known ? "known" : "fresh"} ${field}=${value}: ${first(r.text)}`);
    }
  return wrong;
}

describe("N1: a bare 8-digit date of 2001 to 2012 on a DD.MM.YYYY logon (20021204 is a valid DDMMYYYY: 20.02.1204)", () => {
  test("AFKO GLTRP 20021204 (live: 0 rows, 4 on 04.12.2002): the rows of 04.12.2002", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({}, sap);
    const r = await call({ do: "readTable", table: "AFKO", where: { GLTRP: "20021204" }, cols: "AUFNR" });
    expect([r.error, first(r.text)]).toEqual([false, "readTable AFKO (SE16N, where GLTRP=04.12.2002): 1 row match."]);
    expect(r.text).toContain("D20021204");
    // Typed as sent first: SAP took it (20.02.1204, nothing there), then as the date it is.
    expect(sap.f8s.map((f) => f[0])).toEqual([
      ["GLTRP", "20021204", ""],
      ["GLTRP", "04.12.2002", ""],
    ]);
  });

  test("the same once the server knows the logon's format, beside an order number, and as a range", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({}, sap);
    await call({ do: "readTable", table: "AFKO", where: { ERDAT: "2024-06-20" }, cols: "AUFNR" });
    const known = await call({ do: "readTable", table: "AFKO", where: { GLTRP: "20021204" }, cols: "AUFNR" });
    expect(first(known.text)).toBe("readTable AFKO (SE16N, where GLTRP=04.12.2002): 1 row match.");
    const beside = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "D20021204", GLTRP: "20021204" }, cols: "AUFNR" });
    expect(first(beside.text)).toBe("readTable AFKO (SE16N, where AUFNR=D20021204, GLTRP=04.12.2002): 1 row match.");
    const range = await call({ do: "readTable", table: "AFKO", where: { GLTRP: "20021203..20021205" }, cols: "AUFNR" });
    expect(first(range.text)).toBe("readTable AFKO (SE16N, where GLTRP=03.12.2002..05.12.2002): 3 rows match.");
  });

  test("an 8-digit number that is no date (an order 20021204 in AUFNR): 0 rows as typed, said as sent", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({}, sap);
    const r = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "20021204" }, cols: "AUFNR" });
    expect([r.error, r.text]).toEqual([false, "readTable AFKO (SE16N, where AUFNR=20021204): 0 rows match."]);
  });

  test("one that matches as typed is read once: no second run", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.tables.AFKO.rows.push({ MANDT: "100", AUFNR: "20021204", ERDAT: "20240101", GLTRP: "20240101" });
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({}, sap);
    const r = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "20021204" }, cols: "AUFNR" });
    expect(first(r.text)).toBe("readTable AFKO (SE16N, where AUFNR=20021204): 1 row match.");
    expect(sap.f8s).toHaveLength(1);
  });

  test("two such dates (PLAF PSTTR and PEDTR, review of #348: 0 rows): once more with both as days, also as ranges and with the format known", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    // Planned orders: start and finish, neither named as a date; one on 03.01.2012 to 08.01.2012.
    sap.tables.PLAF = {
      fields: ["MANDT", "PLNUM", "PSTTR", "PEDTR"],
      texts: ["Client", "Planned order", "Order start", "Order finish"],
      dates: ["PSTTR", "PEDTR"],
      rows: [
        { MANDT: "100", PLNUM: "P1", PSTTR: "20120103", PEDTR: "20120108" },
        { MANDT: "100", PLNUM: "P2", PSTTR: "20120103", PEDTR: "20120109" },
      ],
    };
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({}, sap);
    const pair = await call({ do: "readTable", table: "PLAF", where: { PSTTR: "20120103", PEDTR: "20120108" }, cols: "PLNUM" });
    expect([pair.error, first(pair.text)]).toEqual([false, "readTable PLAF (SE16N, where PSTTR=03.01.2012, PEDTR=08.01.2012): 1 row match."]);
    expect(sap.f8s.map((f) => f.map((c) => c.slice(0, 2)))).toEqual([
      [
        ["PSTTR", "20120103"],
        ["PEDTR", "20120108"],
      ],
      [
        ["PSTTR", "03.01.2012"],
        ["PEDTR", "08.01.2012"],
      ],
    ]);
    // The format known: as typed first all the same (either could be a number), then as days.
    const known = await call({ do: "readTable", table: "PLAF", where: { PSTTR: "20120101..20120131", PEDTR: "20120101..20120131" }, cols: "PLNUM" });
    expect(first(known.text)).toBe("readTable PLAF (SE16N, where PSTTR=01.01.2012..31.01.2012, PEDTR=01.01.2012..31.01.2012): 2 rows match.");
    expect(sap.f8s).toHaveLength(4);
    // On a fresh logon, as ranges.
    const fresh = new FakeSe16n();
    fresh.tables.PLAF = sap.tables.PLAF;
    fresh.dateFormat = "DD.MM.YYYY";
    const ranges = await (await setup({}, fresh)).call({ do: "readTable", table: "PLAF", where: { PSTTR: "20120101..20120131", PEDTR: "20120101..20120131" }, cols: "PLNUM" });
    expect(first(ranges.text)).toBe("readTable PLAF (SE16N, where PSTTR=01.01.2012..31.01.2012, PEDTR=01.01.2012..31.01.2012): 2 rows match.");
    expect(fresh.f8s).toHaveLength(2);
  });

  test("an order number beside a date, both 8 digits: 0 rows as typed and as days, and the answer says how to send the date; sent so, the row", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.tables.AFKO.rows.push({ MANDT: "100", AUFNR: "20021205", ERDAT: "20021204", GLTRP: "20021204" });
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({}, sap);
    const r = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "20021205", GLTRP: "20021204" }, cols: "AUFNR" });
    expect([r.error, r.text]).toEqual([false, "readTable AFKO (SE16N, where AUFNR=20021205, GLTRP=20021204): 0 rows match, also with AUFNR and GLTRP as days. SAP may read 8 digits as DDMMYYYY: send each date among them as YYYY-MM-DD."]);
    expect(sap.f8s).toHaveLength(2);
    const sent = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "20021205", GLTRP: "2002-12-04" }, cols: "AUFNR" });
    expect([sent.error, first(sent.text)]).toEqual([false, "readTable AFKO (SE16N, where AUFNR=20021205, GLTRP=04.12.2002): 1 row match."]);
  });

  test("two such numbers on a logon that reads 8 digits as YYYYMMDD (format not known yet): SAP refuses DD.MM.YYYY, the answer as typed is true and has no hint", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = "YYYY-MM-DD";
    const { call } = await setup({}, sap);
    const r = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "20021205", GLTRP: "20021204" }, cols: "AUFNR" });
    expect([r.error, r.text]).toEqual([false, "readTable AFKO (SE16N, where AUFNR=20021205, GLTRP=20021204): 0 rows match."]);
    // The format SAP named is known now: no second run.
    const again = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "20021205", GLTRP: "20021204" }, cols: "AUFNR" });
    expect(again.text).toBe(r.text);
    expect(sap.f8s).toHaveLength(3);
  });

  test("on a logon that reads 8 digits as YYYYMMDD (YYYY-MM-DD, known): no second run", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = "YYYY-MM-DD";
    const { call } = await setup({}, sap);
    await call({ do: "readTable", table: "AFKO", where: { ERDAT: "2024-06-20" }, cols: "AUFNR" });
    const before = sap.f8s.length;
    const r = await call({ do: "readTable", table: "AFKO", where: { AUFNR: "20021204" }, cols: "AUFNR" });
    expect(first(r.text)).toBe("readTable AFKO (SE16N, where AUFNR=20021204): 0 rows match.");
    expect(sap.f8s.length).toBe(before + 1);
  });

  test("a listed field (SAP_MASK_FIELDS=GLTRP): the value as sent and as typed the second time are in neither the answer nor the ledger", async () => {
    const dir = await tmp("sap-rt-n1-mask-");
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-25T10:00:00Z"));
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({ SAP_MASK_FIELDS: "GLTRP" }, sap, undefined, ledger);
    const r = await call({ do: "readTable", table: "AFKO", where: { GLTRP: "20021204" }, cols: "AUFNR" });
    expect([r.error, first(r.text)]).toEqual([false, "readTable AFKO (SE16N, where GLTRP=[masked]): 1 row match."]);
    expect(sap.f8s).toHaveLength(2);
    const raw = await readFile(join(dir, "2026-12-25.jsonl"), "utf8");
    // The rows' AUFNR ("D20021204") is no value of GLTRP's.
    const said = r.text.replace(/\bD\d{8}\b/g, "");
    for (const v of ["20021204", "04.12.2002"]) expect([v, said.includes(v), raw.includes(v)]).toEqual([v, false, false]);
  });

  test("the guard both ways: the second run's steps are judged, and its F8 is not run when rated a write, even with SAP_WRITE=on", async () => {
    // One such value, and two (review of #348).
    for (const where of [{ GLTRP: "20021204" }, { AUFNR: "20021205", GLTRP: "20021204" }]) {
      const sap = new FakeSe16n();
      sap.tables.AFKO = orders();
      sap.dateFormat = "DD.MM.YYYY";
      const { call } = await setup({ SAP_WRITE: "on" }, sap);
      let f8 = 0;
      sap.rate = (a) => (a.do === "key" && ["8", "F8"].includes(String(a.key)) && ++f8 === 2 ? { risk: "commit", reason: 'button "Post (F8)"' } : undefined);
      const r = await call({ do: "readTable", table: "AFKO", where, cols: "AUFNR" });
      expect(r.error).toBe(true);
      expect(r.text).toContain('readTable AFKO stopped at key F8: Not run: readTable only reads, and this step may write (button "Post (F8)")');
      expect(sap.f8s).toHaveLength(1);
      expect(sap.assessed).toHaveLength(sap.acts.length + 1);
    }
  });

  test("the guard both ways: SE16N not allowed, nothing reaches SAP", async () => {
    const sap = new FakeSe16n();
    sap.tables.AFKO = orders();
    sap.dateFormat = "DD.MM.YYYY";
    const { call } = await setup({ SAP_BLOCK_TCODES: "SE16N" }, sap);
    const r = await call({ do: "readTable", table: "AFKO", where: { GLTRP: "20021204" } });
    expect(r.error).toBe(true);
    expect(sap.acts).toEqual([]);
  });
});

describe("every date form readTable takes, on each of SAP's six date formats, gives the rows of its days", () => {
  // Some 100 reads a test: 1 s alone, several under the suite's parallel load.
  for (const format of FORMATS)
    for (const field of ["ERDAT", "GLTRP"] as const)
      for (const known of [false, true])
        test(`${format}, ${field} (${field === "ERDAT" ? "named as a date" : "not named as one"}), ${known ? "the format known" : "a fresh logon"}`, async () => {
          expect(await formsOn(format, field, known)).toEqual([]);
        }, 30_000);
});
