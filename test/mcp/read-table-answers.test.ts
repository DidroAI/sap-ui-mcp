/**
 * readTable's answers to the calls Opus and Fable sent in the 0.9.0 final check (SAP-255: 68 of the 70 failed calls of
 * the open-ended Web GUI lanes were readTable calls). Each test is a failed call of those transcripts, on synthetic
 * tables and values (test/helpers/se16n-fake.ts, which answers as SE16N did live):
 * - a search with no hit ("No values found", an E message live) is an answer: 0 rows, with the filters used;
 * - a date filter as the agents wrote it (">=20240601", ">=06/01/2024", "*2026") is typed in the user's date format,
 *   which SAP names when it refuses another; one SAP cannot take (a pattern in a date) is answered with that format;
 * - the call shapes refused before (readTable alone in "actions", "do" beside such "actions", "value"/"id" for "table",
 *   "key" for "where", beside newSession) run; the others say the exact call to send.
 * And the guard both ways on the shapes that now run: each step judged, none that may write, also with SAP_WRITE=on.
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
import { deliveries, FakeSe16n } from "../helpers/se16n-fake.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

async function setup(env: Record<string, string> = {}, surfaces?: Surface[], options: { ledger?: Ledger } = {}) {
  const sap = new FakeSe16n();
  sap.tables.LIKP = deliveries(40);
  resetMasker();
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: surfaces ?? [sap], pollMs: 5, mask: maskerFromEnv(env), ...(options.ledger ? { ledger: options.ledger } : {}) });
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
const rowLines = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+/.test(l));
const steps = (sap: FakeSe16n) => sap.acts.map((a) => (a.do === "key" ? `key ${a.key}` : a.do === "okcode" ? `okcode ${a.value}` : `set ${a.row ?? String(a.id).split("/").pop()}${a.col ? `.${a.col}` : ""}=${a.value}`));

describe("a search with no hit is an answer: 0 rows, with the filters used", () => {
  test('SAP\'s E "No values found" (KNKK where KUNNR, 22 calls live): not an error; F8 was the last step', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "XX", WAERS: "EUR" }, cols: "BUKRS" });
    expect(r.error).toBe(false);
    expect(r.text).toBe("readTable T001 (SE16N, where LAND1=XX, WAERS=EUR): 0 rows match.");
    expect(steps(sap).at(-1)).toBe("key F8");
  });

  test('the same as S, and in German ("Keine Werte gefunden")', async () => {
    for (const said of ["S: No values found", "E: Keine Werte gefunden"]) {
      const { sap, call } = await setup();
      sap.noHit = said;
      const r = await call({ do: "readTable", table: "T001", where: { LAND1: "XX" } });
      expect([said, r.error, r.text]).toEqual([said, false, "readTable T001 (SE16N, where LAND1=XX): 0 rows match."]);
    }
  });

  test("the screen after F8 cannot be read: F8 ran, and the answer says to look", async () => {
    const { sap, call } = await setup();
    const look = sap.look.bind(sap);
    sap.look = async (o) => {
      if (steps(sap).at(-1) === "key F8") throw new Error("the tab closed.");
      return look(o);
    };
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" } });
    expect(r).toEqual({ error: true, text: "readTable T001 stopped after key F8, which ran: the tab closed. The screen could not be read: look at it (sap_look) before you send anything." });
  });

  test("any other E after F8 stays an error with SAP's words", async () => {
    const { sap, call } = await setup();
    sap.noHit = "E: You are not authorized to display table T001";
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "XX" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain('readTable T001 stopped: SE16N did not list T001: SAP says E "You are not authorized to display table T001"');
    expect(r.text).not.toContain("0 rows");
  });

  test("the rows that match say their filters too", async () => {
    const { call } = await setup();
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(first(r.text)).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
  });

  test("a listed field's filter (SAP_MASK_FIELDS): hidden in the 0 rows answer", async () => {
    const { call } = await setup({ SAP_MASK_FIELDS: "BUTXT" });
    const r = await call({ do: "readTable", table: "T001", where: { BUTXT: "Nowhere Ltd" } });
    expect(r.error).toBe(false);
    expect(r.text).toBe("readTable T001 (SE16N, where BUTXT=[masked]): 0 rows match.");
  });
});

describe("dates as the agents wrote them, typed in the user's format", () => {
  test('">=20240601" (LIKP where ERDAT, Opus): typed 06/01/2024..12/31/9999 once SAP named its format; a second call types it at once', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { KUNAG: "CUST01", ERDAT: ">=20240601" }, cols: "VBELN,ERDAT" });
    expect(r.error).toBe(false);
    expect(first(r.text)).toBe("readTable LIKP (SE16N, where KUNAG=CUST01, ERDAT=06/01/2024..12/31/9999): 10 rows match.");
    const rows = rowLines(r.text);
    expect(rows).toHaveLength(10);
    expect(rows.every((l) => /\| 06\/\d\d\/2024/.test(l))).toBe(true);
    // Typed from the top of the field list down (ERDAT is row 2, KUNAG row 3).
    expect(sap.f8s.at(-1)).toEqual([
      ["ERDAT", "06/01/2024", "12/31/9999"],
      ["KUNAG", "CUST01", ""],
    ]);
    // Every step judged before it ran, the second F8 too.
    expect(sap.assessed).toHaveLength(sap.acts.length);
    const before = sap.f8s.length;
    const again = await call({ do: "readTable", table: "LIKP", where: { ERDAT: ">=2024-06-20" }, cols: "VBELN" });
    expect(first(again.text)).toBe("readTable LIKP (SE16N, where ERDAT=06/20/2024..12/31/9999): 9 rows match.");
    expect(sap.f8s.length).toBe(before + 1);
  });

  test('">=06/01/2024" (the user\'s own format, Fable) and "2024-06-01" (ISO, one day)', async () => {
    const { call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { ERDAT: ">=06/01/2024" }, cols: "VBELN" });
    expect(first(r.text)).toBe("readTable LIKP (SE16N, where ERDAT=06/01/2024..12/31/9999): 28 rows match.");
    const one = await call({ do: "readTable", table: "LIKP", where: { ERDAT: "2024-06-01" }, cols: "VBELN" });
    expect(first(one.text)).toBe("readTable LIKP (SE16N, where ERDAT=06/01/2024): 1 row match.");
  });

  test('a date SAP took that proves no format ("06/01/2024" reads as 6 January too) is not remembered; one SAP named is', async () => {
    const { sap, call } = await setup();
    await call({ do: "readTable", table: "LIKP", where: { ERDAT: "06/01/2024" }, cols: "VBELN" });
    expect(sap.f8s).toHaveLength(1);
    // Not remembered: ISO first, SAP names its format, typed again in it.
    const iso = await call({ do: "readTable", table: "LIKP", where: { ERDAT: "2024-06-02" }, cols: "VBELN" });
    expect(first(iso.text)).toBe("readTable LIKP (SE16N, where ERDAT=06/02/2024): 1 row match.");
    expect(sap.f8s).toHaveLength(3);
    // Named by SAP: typed in it at once.
    await call({ do: "readTable", table: "LIKP", where: { ERDAT: "2024-06-03" }, cols: "VBELN" });
    expect(sap.f8s).toHaveLength(4);
  });

  test('DD.MM.YYYY: ">2024-05-31" types the next day to the last; "<=2024-05-22" the first day to it', async () => {
    const { sap, call } = await setup();
    sap.dateFormat = "DD.MM.YYYY";
    const after = await call({ do: "readTable", table: "LIKP", where: { ERDAT: ">2024-05-31" }, cols: "VBELN" });
    expect(first(after.text)).toBe("readTable LIKP (SE16N, where ERDAT=01.06.2024..31.12.9999): 28 rows match.");
    const upTo = await call({ do: "readTable", table: "LIKP", where: { ERDAT: "<=2024-05-22" }, cols: "VBELN" });
    expect(first(upTo.text)).toBe("readTable LIKP (SE16N, where ERDAT=01.01.0001..22.05.2024): 3 rows match.");
  });

  test('a range "From..To" goes into From and To', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { ERDAT: "05/25/2024..05/27/2024" }, cols: "VBELN" });
    expect(first(r.text)).toBe("readTable LIKP (SE16N, where ERDAT=05/25/2024..05/27/2024): 3 rows match.");
    expect(steps(sap)).toContain("set 2.LOW=05/25/2024");
    expect(steps(sap)).toContain("set 2.HIGH=05/27/2024");
  });

  test('"*2024" on a date field (Fable): the year, 01/01/2024..12/31/2024', async () => {
    const { call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { KUNAG: "CUST02", ERDAT: "*2024" }, cols: "VBELN" });
    expect(first(r.text)).toBe("readTable LIKP (SE16N, where KUNAG=CUST02, ERDAT=01/01/2024..12/31/2024): 13 rows match.");
  });

  test('"12/2*/2024" (Fable): SAP takes no pattern in a date; the answer names the field and SAP\'s format, never 0 rows', async () => {
    const { call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { KUNAG: "CUST01", ERDAT: "12/2*/2024" } });
    expect(r.error).toBe(true);
    expect(first(r.text)).toBe('readTable LIKP stopped: SAP took no date in ERDAT "12/2*/2024": it wants MM/DD/YYYY, one date or a range "MM/DD/YYYY..MM/DD/YYYY" (a date takes no "*").');
    expect(r.text).not.toContain("0 rows");
  });

  test('an operator on a field that holds no date (VBELN ">=" a number, LIFSK ">00"): refused before anything runs, with what to send', async () => {
    for (const [field, value] of [
      ["VBELN", ">=80000120"],
      ["LIFSK", ">00"],
    ] as const) {
      const { sap, call } = await setup();
      const r = await call({ do: "readTable", table: "LIKP", where: { [field]: value }, cols: "VBELN" });
      expect([field, r.error]).toEqual([field, true]);
      expect(r.text).toBe(`SE16N takes no "${value.replace(/[\d]+$/, "")}" in ${field}'s value: send a range "From..To" with both ends, or leave ${field} out and pick the rows from the answer. Nothing ran.`);
      expect(sap.acts).toEqual([]);
    }
  });

  test('review of #347: an operator on an amount or a quantity (NETWR ">1000", KWMENG "<10", NETWR ">=1000.50", "1000.."): no made-up bound in the answer', async () => {
    for (const [field, value, wrong] of [
      ["NETWR", ">1000", /1001|9999/],
      ["KWMENG", "<10", /\b09\b|"00/],
      ["NETWR", ">=1000.50", /ZZZ/],
      ["NETWR", "1000..", /9999|ZZZ/],
      ["NETWR", "..1000", /"0\.\./],
    ] as const) {
      const { sap, call } = await setup();
      const r = await call({ do: "readTable", table: "VBAP", where: { VBELN: "0000004711", [field]: value } });
      expect([value, r.error, wrong.test(r.text)]).toEqual([value, true, false]);
      expect(r.text).toContain(`leave ${field} out and pick the rows from the answer`);
      expect(r.text).not.toContain("e.g.");
      expect(sap.acts).toEqual([]);
    }
  });

  test('"!=" (LIFSK "!=", Opus): refused before anything runs, with what to send instead', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { VKORG: "1000", LIFSK: "!=" } });
    expect(r.error).toBe(true);
    expect(r.text).toBe(`SE16N takes no "!=" in LIFSK's value: leave LIFSK out and pick the rows from the answer, or send one value, a pattern with * or a range From..To. Nothing ran.`);
    expect(sap.acts).toEqual([]);
  });

  test('a date in a field whose name does not say it holds one (GLTRP "2024-06-01", "20240601"): typed as sent, then in the format SAP names', async () => {
    for (const value of ["2024-06-01", "20240601"]) {
      const { sap, call } = await setup();
      const r = await call({ do: "readTable", table: "LIKP", where: { GLTRP: value }, cols: "VBELN" });
      expect([value, r.error, first(r.text)]).toEqual([value, false, "readTable LIKP (SE16N, where GLTRP=06/01/2024): 1 row match."]);
      expect(sap.f8s.map((f) => f[0]?.[1])).toEqual([value, "06/01/2024"]);
    }
  });

  test("SAP's format named in German (TT.MM.JJJJ) is read too", async () => {
    const { sap, call } = await setup();
    sap.dateFormat = "DD.MM.YYYY";
    const de = sap.driver();
    const look = de.look;
    // The status line as a German logon writes it.
    sap.driver = () => ({ ...de, look: async (o) => (await look(o)).replace("E: Invalid date format; enter the date in the format DD.MM.YYYY", "E: Ungültiges Datumsformat; Datum im Format TT.MM.JJJJ eingeben") });
    const r = await call({ do: "readTable", table: "LIKP", where: { ERDAT: "2024-06-01" }, cols: "VBELN" });
    expect(first(r.text)).toBe("readTable LIKP (SE16N, where ERDAT=01.06.2024): 1 row match.");
  });

  test('listed by its label (SAP_MASK_FIELDS="Created On"): the date typed, before and after SAP named its format, is in no ledger line', async () => {
    const dir = await tmp("sap-rt-date-label-");
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-24T10:00:00Z"));
    const sap = new FakeSe16n();
    sap.tables.LIKP = deliveries(40);
    const { call } = await setup({ SAP_MASK_FIELDS: "Created On" }, [sap], { ledger });
    const r = await call({ do: "readTable", table: "LIKP", where: { ERDAT: ">=20240601" }, cols: "VBELN" });
    expect(r.error).toBe(false);
    expect(sap.f8s).toHaveLength(2);
    const raw = await readFile(join(dir, "2026-12-24.jsonl"), "utf8");
    for (const v of ["06/01/2024", "2024-06-01", "20240601"]) expect([v, raw.includes(v), r.text.includes(v)]).toEqual([v, false, false]);
  });

  test("a listed field's value in a refusal before anything runs (SAP_MASK_FIELDS=VBELN, ERDAT): never quoted", async () => {
    const { call } = await setup({ SAP_MASK_FIELDS: "VBELN,ERDAT" });
    for (const [where, value] of [
      [{ VBELN: ">=80000120" }, "80000120"],
      [{ ERDAT: ">=2024-02-30" }, "2024-02-30"],
      [{ ERDAT: ">=" }, ">="],
    ] as const) {
      const r = await call({ do: "readTable", table: "LIKP", where });
      expect([value, r.error, r.text.includes(value) && value !== ">="]).toEqual([value, true, false]);
      // An operator on VBELN quotes no value at all (no range is made up); the dates are quoted masked.
      if (value !== "80000120") expect(r.text).toContain("[masked]");
    }
    const several = await call({ actions: [{ do: "readTable", table: "LIKP", where: { VBELN: "80000120" } }, { do: "readTable", table: "LIKP", where: { VBELN: "80000121" }, row: 1 }] });
    expect(several.text).not.toContain("8000012");
  });

  test("a listed date field (SAP_MASK_FIELDS=ERDAT): the date the agent gave, as sent and as typed, is in neither the answer nor the ledger (the bound 12/31/9999 is no value of SAP's)", async () => {
    const dir = await tmp("sap-rt-date-mask-");
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-24T10:00:00Z"));
    const sap = new FakeSe16n();
    sap.tables.LIKP = deliveries(40);
    const { call } = await setup({ SAP_MASK_FIELDS: "ERDAT" }, [sap], { ledger });
    const r = await call({ do: "readTable", table: "LIKP", where: { ERDAT: ">=20240601" }, cols: "VBELN,ERDAT" });
    expect(r.error).toBe(false);
    expect(first(r.text)).toBe("readTable LIKP (SE16N, where ERDAT=[masked]..12/31/9999): 28 rows match.");
    for (const v of ["06/01/2024", "2024-06-01", "20240601"]) expect([v, r.text.includes(v)]).toEqual([v, false]);
    const raw = await readFile(join(dir, "2026-12-24.jsonl"), "utf8");
    for (const v of ["06/01/2024", "2024-06-01", "20240601"]) expect([v, raw.includes(v)]).toEqual([v, false]);
  });
});

describe("call shapes the agents sent", () => {
  const READ = { do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS,BUTXT" };
  const ANSWER = "readTable T001 (SE16N, where LAND1=US): 3 rows match.";

  test('alone in "actions" (28 calls): runs as it does at the top level', async () => {
    const top = await setup();
    const a = await top.call(READ);
    const inside = await setup();
    const b = await inside.call({ actions: [READ] });
    expect(b.error).toBe(false);
    expect(b.text).toBe(a.text);
    expect(steps(inside.sap)).toEqual(steps(top.sap));
  });

  test('"do":"readTable" beside "actions" of that one readTable, with or without "value" naming its table (22 calls): runs', async () => {
    for (const echo of [{ do: "readTable", value: "T001" }, { do: "readTable" }, { do: "readTable", value: "t001", id: "T001" }]) {
      const { call } = await setup();
      const r = await call({ ...echo, actions: [READ] });
      expect([echo, r.error, first(r.text)]).toEqual([echo, false, ANSWER]);
    }
  });

  test('"value" for "table" (MARC, T043T), "id" and "value" both naming it with "key" for "where" (T683V), "value" beside the same "table"', async () => {
    for (const args of [
      { do: "readTable", value: "T001", where: { LAND1: "US" }, cols: "BUKRS,BUTXT" },
      { do: "readTable", value: "T001", id: "T001", key: { LAND1: "US" }, cols: "BUKRS,BUTXT" },
      { do: "readTable", value: "T001", table: "T001", where: { LAND1: "US" }, cols: "BUKRS,BUTXT" },
      { do: "readTable", value: "T001", key: "LAND1=US", cols: "BUKRS,BUTXT" },
    ]) {
      const { call } = await setup();
      const r = await call(args);
      expect([args, r.error, first(r.text)]).toEqual([args, false, ANSWER]);
    }
  });

  test('"value" and "id" naming two tables (TVKV, T683V): which to send, exactly; nothing ran', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", value: "TVKV", id: "T001", key: { LAND1: "US" } });
    expect(r.error).toBe(true);
    expect(r.text).toBe('"id" (T001) and "value" (TVKV) name two tables: send the one to read as "table", e.g. {"do":"readTable","table":"T001","where":{"LAND1":"US"}}. Nothing ran.');
    expect(sap.acts).toEqual([]);
  });

  test('"where" and "key" both given: the call with one "where"; nothing ran', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, key: { WAERS: "USD" } });
    expect(r.error).toBe(true);
    expect(r.text).toBe('readTable takes its filters in "where", not also in "key": e.g. {"do":"readTable","table":"T001","where":{"LAND1":"US","WAERS":"USD"}}. Nothing ran.');
    expect(sap.acts).toEqual([]);
  });

  test('several readTables in "actions" (MARC, MBEW, ...; 12 calls): run in order in the one call, each answer whole', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", value: "T001", actions: [READ, { do: "readTable", value: "LIKP", key: { KUNAG: "CUST01" }, cols: "VBELN" }] });
    expect(r.error).toBe(false);
    const heads = r.text.split("\n").filter((l) => l.startsWith("readTable "));
    expect(heads).toEqual([ANSWER, "readTable LIKP (SE16N, where KUNAG=CUST01): 14 rows match."]);
    expect(steps(sap).filter((s) => s === "key F8")).toHaveLength(2);
    expect(sap.assessed).toHaveLength(sap.acts.length);
  });

  test("a readTable among other steps: the call to send alone; nothing ran", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [{ do: "key", key: "Enter" }, READ] });
    expect(r.error).toBe(true);
    expect(r.text).toBe('readTable runs as a call of its own, not among other steps: send {"do":"readTable","table":"T001","where":{"LAND1":"US"},"cols":"BUKRS,BUTXT"} alone, and the other steps in a call before or after it. Nothing ran.');
    expect(sap.acts).toEqual([]);
  });

  test('a trailing {"do":"look"} beside the one readTable adds nothing: runs', async () => {
    const { call } = await setup();
    const r = await call({ actions: [READ, { do: "look" }] });
    expect([r.error, first(r.text)]).toEqual([false, ANSWER]);
  });
});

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

describe("readTable beside newSession (Fable, 6 calls): read in the new session, the agent's screen kept", () => {
  test("opens the session at the transaction named, then reads there; nothing is sent to the session before", async () => {
    const { source, child, surface } = twoTabs();
    const { call } = await setup({}, [surface]);
    const r = await call({ session: "webgui:1", do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS", newSession: "se16n" });
    expect(r.error).toBe(false);
    expect(r.text).toContain('New session "webgui:2" opened at SE16N; the one before is "webgui:1". Pass the id on each call. readTable ran in the new session:');
    expect(r.text).toContain("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    expect(source.acts).toEqual([]);
    expect(steps(child)).toEqual(["okcode /nSE16N", "okcode /nSE16N", "set ctxtGD-TAB=T001", "key Enter", "set txtGD-MAX_LINES=201", "set 4.LOW=US", "key F8"]);
  });

  test("in actions beside newSession too", async () => {
    const { child, surface } = twoTabs();
    const { call } = await setup({}, [surface]);
    const r = await call({ session: "webgui:1", newSession: "SE16N", actions: [{ do: "readTable", table: "T001", where: { LAND1: "US" } }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    expect(steps(child).at(-1)).toBe("key F8");
  });
});

describe("the shapes that now run, and the guard both ways", () => {
  test('alone in "actions": a step the guard rates as a write is not run, even with SAP_WRITE=on', async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    sap.rate = (a) => (a.do === "key" && ["8", "F8"].includes(String(a.key)) ? { risk: "commit", reason: 'button "Post (F8)"' } : undefined);
    const r = await call({ do: "readTable", value: "T001", actions: [{ do: "readTable", table: "T001", where: { LAND1: "US" } }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain('readTable T001 stopped at key F8: Not run: readTable only reads, and this step may write (button "Post (F8)")');
    expect(steps(sap)).not.toContain("key F8");
  });

  test("the run again after SAP named its date format: each step judged again, and its F8 not run when rated a write", async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    let f8 = 0;
    sap.rate = (a) => (a.do === "key" && ["8", "F8"].includes(String(a.key)) && ++f8 === 2 ? { risk: "commit", reason: 'button "Post (F8)"' } : undefined);
    const r = await call({ do: "readTable", table: "LIKP", where: { ERDAT: ">=20240601" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("stopped at key F8: Not run: readTable only reads");
    expect(steps(sap).filter((s) => s === "key F8")).toHaveLength(1);
  });

  test('alone in "actions" with SE16N not allowed (SAP_BLOCK_TCODES): refused, nothing reaches SAP', async () => {
    const { sap, call } = await setup({ SAP_BLOCK_TCODES: "SE16N" });
    const r = await call({ actions: [{ do: "readTable", table: "T001" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped at okcode /nSE16N: Refused:");
    expect(sap.acts).toEqual([]);
  });

  test("beside newSession with SE16N not allowed: the new session's okcode is refused, and readTable's own too", async () => {
    const blocked = twoTabs();
    const a = await setup({ SAP_BLOCK_TCODES: "SE16N" }, [blocked.surface]);
    const r = await a.call({ session: "webgui:1", newSession: "SE16N", do: "readTable", table: "T001" });
    expect(r.error).toBe(true);
    expect(blocked.source.acts).toEqual([]);
    expect(blocked.child.acts).toEqual([]);
    const other = twoTabs();
    const b = await setup({ SAP_BLOCK_TCODES: "SE16N" }, [other.surface]);
    const s = await b.call({ session: "webgui:1", newSession: "VA03", do: "readTable", table: "T001" });
    expect(s.error).toBe(true);
    expect(s.text).toContain("readTable T001 stopped at okcode /nSE16N: Refused:");
    expect(steps(other.child)).toEqual(["okcode /nVA03"]);
  });
});

/** A synthetic table of `rows`, with the fields that hold dates (DATS) named in `dates`. */
function table(fields: string[], rows: Record<string, string>[], dates: string[] = []) {
  return { fields: ["MANDT", ...fields], texts: ["Client", ...fields.map((f) => `Text of ${f}`)], dates, rows: rows.map((r) => ({ MANDT: "100", ...r })) };
}
/** Orders of four plants, all finishing on 2024-06-01; GLTRP holds a date though its name does not say so. */
const orders = () => table(["AUFNR", "WERKS", "GLTRP"], ["1000", "1010", "1100", "2000"].map((w, i) => ({ AUFNR: `00000${i + 1}`, WERKS: w, GLTRP: "20240601" })), ["GLTRP"]);

describe("review of #347: the run again after SAP named its date format changes only what is a date", () => {
  test('LIKP where VBELN "80000112" (8 digits, a real day as YYYYMMDD) and GLTRP "2024-06-01": VBELN typed as sent both times, 1 row', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { VBELN: "80000112", GLTRP: "2024-06-01" }, cols: "VBELN" });
    expect([r.error, first(r.text)]).toEqual([false, "readTable LIKP (SE16N, where VBELN=80000112, GLTRP=06/01/2024): 1 row match."]);
    expect(sap.f8s.at(-1)).toEqual([
      ["VBELN", "80000112", ""],
      ["GLTRP", "06/01/2024", ""],
    ]);
  });

  test('WERKS "1000" beside GLTRP "2024-06-01" or "20240601": WERKS stays 1000 (never a year), the one plant read', async () => {
    for (const gltrp of ["2024-06-01", "20240601"]) {
      const { sap, call } = await setup();
      sap.tables.AFKO = orders();
      const r = await call({ do: "readTable", table: "AFKO", where: { WERKS: "1000", GLTRP: gltrp }, cols: "AUFNR,WERKS" });
      expect([gltrp, r.error, first(r.text)]).toEqual([gltrp, false, "readTable AFKO (SE16N, where WERKS=1000, GLTRP=06/01/2024): 1 row match."]);
      expect(sap.f8s.map((f) => f[0])).toEqual([
        ["WERKS", "1000", ""],
        ["WERKS", "1000", ""],
      ]);
    }
  });

  test('VBELN "80000112" and GLTRP "20240601": either could be the date, so neither is guessed; the answer names both and the format', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { VBELN: "80000112", GLTRP: "20240601" }, cols: "VBELN" });
    expect(r.error).toBe(true);
    expect(first(r.text)).toBe('readTable LIKP stopped: SAP took no date in VBELN "80000112" or GLTRP "20240601": it wants MM/DD/YYYY, one date or a range "MM/DD/YYYY..MM/DD/YYYY".');
    expect(sap.f8s).toHaveLength(1);
    expect(r.text).not.toContain("0 rows");
  });

  test("a date typed by its field's name (ERDAT) beside an 8-digit VBELN: only ERDAT typed again", async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { VBELN: "80000112", ERDAT: ">=20240601" }, cols: "VBELN" });
    expect([r.error, first(r.text)]).toEqual([false, "readTable LIKP (SE16N, where VBELN=80000112, ERDAT=06/01/2024..12/31/9999): 1 row match."]);
    expect(sap.f8s.at(-1)?.[0]).toEqual(["VBELN", "80000112", ""]);
  });

  test('BDATJ "2024" (a posting year, NUMC 4, "DAT" in its name): typed as sent, never a range of days', async () => {
    const { sap, call } = await setup();
    sap.tables.CKMLPP = table(["KALNR", "BDATJ", "POPER"], ["2024", "2024", "2023", "2024"].map((y, i) => ({ KALNR: `00000${i + 1}`, BDATJ: y, POPER: "006" })));
    const r = await call({ do: "readTable", table: "CKMLPP", where: { BDATJ: "2024" }, cols: "KALNR" });
    expect([r.error, first(r.text)]).toEqual([false, "readTable CKMLPP (SE16N, where BDATJ=2024): 3 rows match."]);
    expect(sap.f8s).toEqual([[["BDATJ", "2024", ""]]]);
  });

  test('BDATJ "2024" beside a date SAP did not take (GLTRP "2024-06-01"): BDATJ stays 2024 in the run again', async () => {
    const { sap, call } = await setup();
    sap.tables.CKMLPP = table(["KALNR", "BDATJ", "GLTRP"], ["2024", "2024", "2023"].map((y, i) => ({ KALNR: `00000${i + 1}`, BDATJ: y, GLTRP: "20240601" })), ["GLTRP"]);
    const r = await call({ do: "readTable", table: "CKMLPP", where: { BDATJ: "2024", GLTRP: "2024-06-01" }, cols: "KALNR" });
    expect([r.error, first(r.text)]).toEqual([false, "readTable CKMLPP (SE16N, where BDATJ=2024, GLTRP=06/01/2024): 2 rows match."]);
    expect(sap.f8s.map((f) => f[0])).toEqual([
      ["BDATJ", "2024", ""],
      ["BDATJ", "2024", ""],
    ]);
  });

  test('a year "2024" in a field named as a date (ERDAT) that SAP did not take: the year\'s days in the run again', async () => {
    const { sap, call } = await setup();
    const r = await call({ do: "readTable", table: "LIKP", where: { ERDAT: "2024" }, cols: "VBELN" });
    expect([r.error, first(r.text)]).toEqual([false, "readTable LIKP (SE16N, where ERDAT=01/01/2024..12/31/2024): 40 rows match."]);
    expect(sap.f8s.map((f) => f[0])).toEqual([
      ["ERDAT", "2024", ""],
      ["ERDAT", "01/01/2024", "12/31/2024"],
    ]);
  });
});

describe("review of #347: several readTables in one call run in order, in the session's one turn", () => {
  const T001 = { do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" };
  const LIKP = { do: "readTable", table: "LIKP", where: { KUNAG: "CUST02" }, cols: "VBELN" };

  test('five (C002 to T682I, Fable): all read; a {"do":"look"} beside them adds nothing', async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [T001, LIKP, { ...T001, where: { LAND1: "DE" } }, { ...LIKP, where: { KUNAG: "CUST03" } }, { ...T001, where: { LAND1: "XX" } }, { do: "look" }] });
    expect(r.error).toBe(false);
    expect(r.text.split("\n").filter((l) => l.startsWith("readTable "))).toEqual([
      "readTable T001 (SE16N, where LAND1=US): 3 rows match.",
      "readTable LIKP (SE16N, where KUNAG=CUST02): 13 rows match.",
      "readTable T001 (SE16N, where LAND1=DE): 9 rows match.",
      "readTable LIKP (SE16N, where KUNAG=CUST03): 13 rows match.",
      "readTable T001 (SE16N, where LAND1=XX): 0 rows match.",
    ]);
    expect(sap.f8s).toHaveLength(5);
  });

  test("more than five (0.9.0 after-fixes check: refused whole, sent again): the first five read, the sixth is the call to send next", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: Array.from({ length: 6 }, () => T001) });
    expect(r.error).toBe(false);
    expect(r.text).toEndWith(`Not run, as a call reads 5 tables at most; send next:\n${JSON.stringify(T001)}`);
    expect(sap.f8s).toHaveLength(5);
  });

  test("one that is wrong (an unknown key): refused before any runs, naming which, with its call", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [T001, { ...LIKP, row: 1 }] });
    expect(r.error).toBe(true);
    expect(r.text).toBe('Action 2 of 2: readTable takes "table", "where" and "cols", not "row": send {"do":"readTable","table":"LIKP","where":{"KUNAG":"CUST02"},"cols":"VBELN"}. Nothing ran.');
    expect(sap.acts).toEqual([]);
  });

  test("one that stops (a table SE16N does not take): the reads before it answered, the ones after it not run and given as calls", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [T001, { do: "readTable", table: "ZNOPE" }, LIKP] });
    expect(r.error).toBe(true);
    expect(first(r.text)).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    expect(r.text).toContain("readTable ZNOPE stopped: SE16N did not take table ZNOPE");
    expect(r.text).toContain(`Not run, as the one above stopped; send next:\n${JSON.stringify(LIKP)}`);
    expect(steps(sap)).not.toContain("set ctxtGD-TAB=LIKP");
  });

  test('one whose rows are cut ("reads on" reads the screen it left): the ones after it wait, given as calls', async () => {
    const { sap, call } = await setup();
    sap.tables.T001 = (await import("../helpers/se16n-fake.js")).companies(200);
    const r = await call({ actions: [{ do: "readTable", table: "T001" }, LIKP] });
    expect(r.error).toBe(false);
    expect(r.text).toContain("reads on");
    expect(r.text).toContain(`Not run, as the rows above go on from this screen; send next:\n${JSON.stringify(LIKP)}`);
    expect(steps(sap)).not.toContain("set ctxtGD-TAB=LIKP");
  });

  test("beside newSession: all read in the new session", async () => {
    const { source, child, surface } = twoTabs();
    child.tables.LIKP = deliveries(40);
    const { call } = await setup({}, [surface]);
    const r = await call({ session: "webgui:1", do: "readTable", newSession: "se16n", actions: [T001, LIKP] });
    expect(r.error).toBe(false);
    expect(r.text).toContain("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    expect(r.text).toContain("readTable LIKP (SE16N, where KUNAG=CUST02): 13 rows match.");
    expect(source.acts).toEqual([]);
    expect(child.f8s).toHaveLength(2);
  });

  test("the guard both ways: a later F8 rated a write is not run, even with SAP_WRITE=on, and the reads after it neither", async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    let f8 = 0;
    sap.rate = (a) => (a.do === "key" && ["8", "F8"].includes(String(a.key)) && ++f8 === 2 ? { risk: "commit", reason: 'button "Post (F8)"' } : undefined);
    const r = await call({ actions: [T001, LIKP, T001] });
    expect(r.error).toBe(true);
    expect(first(r.text)).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    expect(r.text).toContain('readTable LIKP stopped at key F8: Not run: readTable only reads, and this step may write (button "Post (F8)")');
    expect(r.text).toContain(`Not run, as the one above stopped; send next:\n${JSON.stringify(T001)}`);
    expect(steps(sap).filter((s) => s === "key F8")).toHaveLength(1);
    expect(sap.assessed).toHaveLength(sap.acts.length + 1);
  });

  test("the guard both ways: SE16N not allowed (SAP_BLOCK_TCODES), the first refused and nothing reaches SAP", async () => {
    const { sap, call } = await setup({ SAP_BLOCK_TCODES: "SE16N" });
    const r = await call({ actions: [T001, LIKP] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("readTable T001 stopped at okcode /nSE16N: Refused:");
    expect(r.text).toContain(`send next:\n${JSON.stringify(LIKP)}`);
    expect(sap.acts).toEqual([]);
  });

  test("a readTable among other steps stays refused, nothing ran", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [T001, { do: "key", key: "Enter" }, LIKP] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("not among other steps");
    expect(sap.acts).toEqual([]);
  });
});
