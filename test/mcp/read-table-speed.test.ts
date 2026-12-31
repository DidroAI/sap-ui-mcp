/**
 * readTable's search of SE16N's field list (SAP-243, M5 live checks 2026-12-25). ECC's SAP GUI showed 2 rows of the list
 * at a time, and readTable read the whole list before setting a filter: T001 with LAND1 (row 4) took 46 s, with BUKRS
 * (row 1) 60 s, BSEG with PYMTKEY (row 362) 2 min, past the 60 s an MCP client waits. Now the search stops at the page
 * that holds the last field it looks for; a later read of the same table reads the rows it found again (to check them,
 * a table's fields may move) instead of the list; and a search that would take the call past its time budget stops,
 * names how far it read, and the same call again reads on from there. Synthetic tables (test/helpers/se16n-fake.ts).
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { maskerFromEnv, resetMasker } from "../../src/mask/mask.js";
import { ANSWER_BY_MS } from "../../src/mcp/read-table.js";
import { createServer } from "../../src/mcp/server.js";
import { companies, type FakeTable, FakeSe16n } from "../helpers/se16n-fake.js";

async function setup(sap: FakeSe16n, env: Record<string, string> = {}, busyWaitMs?: number) {
  resetMasker();
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [sap], pollMs: 5, mask: maskerFromEnv(env), clock: () => sap.ms, ...(busyWaitMs !== undefined ? { busyWaitMs } : {}) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
}

/** T001 as ECC lists it in SE16N: 81 fields, LAND1 on row 4. */
function t001(): FakeTable {
  const t = companies(12);
  const extra = Array.from({ length: 81 - t.fields.length }, (_, i) => `ZX${String(i).padStart(2, "0")}`);
  return { ...t, fields: [...t.fields, ...extra], texts: [...t.texts, ...extra.map((f) => `More ${f}`)] };
}

/** A wide line-item table: 364 fields, PYMTKEY on row 362, BUKRS on row 1. */
function wide(): FakeTable {
  const fields = ["MANDT", "BUKRS", "BELNR", "GJAHR", ...Array.from({ length: 358 }, (_, i) => `F${String(i).padStart(3, "0")}`), "PYMTKEY", "LAST"];
  const texts = fields.map((f) => `Text of ${f}`);
  const rows = Array.from({ length: 6 }, (_, i) => Object.fromEntries(fields.map((f) => [f, f === "BUKRS" ? "1000" : f === "PYMTKEY" ? (i % 2 ? "B" : "A") : `${f}-${i}`])));
  return { fields, texts, rows };
}

/** SE16N with 2 rows of its field list on the screen, each page 0.6 s (ECC's SAP GUI, M5 checks). */
function ecc() {
  const sap = new FakeSe16n("sapgui");
  sap.visible = 2;
  sap.pageMs = 600;
  sap.tables.T001 = t001();
  sap.tables.BSEG = wide();
  return sap;
}

const head = (text: string) => text.split("\n")[0] ?? "";
const f8s = (sap: FakeSe16n) => sap.acts.filter((a) => a.do === "key" && String(a.key) === "F8").length;

describe("SAP-243: readTable finds a filter's field without reading the whole field list", () => {
  test("a field near the top (T001 LAND1, row 4): the search stops at its page, not at the end of the list", async () => {
    const sap = ecc();
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(head(r.text)).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    // Pages 0 (on the screen), 2 and 4; then back to the top. Was: 40 pages, all 81 rows.
    expect(sap.scrolls).toBeLessThanOrEqual(3);
    expect(sap.f8s).toEqual([[["LAND1", "US", ""]]]);
  });

  test("a field on the first page (BUKRS, row 1): no page moved at all", async () => {
    const sap = ecc();
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "T001", where: { BUKRS: "1003" }, cols: "BUTXT" });
    expect(head(r.text)).toBe("readTable T001 (SE16N, where BUKRS=1003): 1 row match.");
    expect(sap.scrolls).toBe(0);
    // Read again, from what was kept: its row checked where it is, on the first page; still nothing moved.
    const again = await call({ do: "readTable", table: "T001", where: { BUKRS: "1004" }, cols: "BUTXT" });
    expect(head(again.text)).toBe("readTable T001 (SE16N, where BUKRS=1004): 1 row match.");
    expect(sap.scrolls).toBe(0);
  });

  test("a field that is not in the list: the whole list is read, and the answer names its fields, as before", async () => {
    const sap = ecc();
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "T001", where: { NOPE: "1" }, cols: "BUKRS" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("T001 has no field NOPE in SE16N's field list; its fields: MANDT, BUKRS, BUTXT,");
    expect(sap.scrolls).toBeGreaterThanOrEqual(39);
    expect(f8s(sap)).toBe(0);
  });

  test("the same table read again: the rows found before are read again to check them, the list is not searched", async () => {
    const sap = ecc();
    sap.pageMs = 100;
    const call = await setup(sap);
    const r1 = await call({ do: "readTable", table: "BSEG", where: { BUKRS: "1000", PYMTKEY: "A" }, cols: "BELNR" });
    expect(head(r1.text)).toBe("readTable BSEG (SE16N, where BUKRS=1000, PYMTKEY=A): 3 rows match.");
    const first = sap.scrolls;
    expect(first).toBeGreaterThan(150);
    sap.scrolls = 0;
    const r2 = await call({ do: "readTable", table: "BSEG", where: { BUKRS: "1000", PYMTKEY: "B" }, cols: "BELNR" });
    expect(head(r2.text)).toBe("readTable BSEG (SE16N, where BUKRS=1000, PYMTKEY=B): 3 rows match.");
    // PYMTKEY's row read again, there and back, and the set scrolls to it: a few moves, not 181.
    expect(sap.scrolls).toBeLessThanOrEqual(4);
    // A field the first search passed on its way (F100, row 104) is found the same way.
    sap.scrolls = 0;
    const r3 = await call({ do: "readTable", table: "BSEG", where: { F100: "F100-2" }, cols: "BELNR" });
    expect(head(r3.text)).toBe("readTable BSEG (SE16N, where F100=F100-2): 1 row match.");
    expect(sap.scrolls).toBeLessThanOrEqual(4);
  });

  test("a table whose fields moved since: the row read again names another field, so the list is searched anew and the right row is set", async () => {
    const sap = ecc();
    sap.pageMs = 0;
    const call = await setup(sap);
    await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    // A field added before LAND1 (a transport, between two reads): LAND1 is on row 5 now, and the list one row longer.
    const t = sap.tables.T001 as FakeTable;
    sap.tables.T001 = { ...t, fields: [...t.fields.slice(0, 4), "NEWF", ...t.fields.slice(4)], texts: [...t.texts.slice(0, 4), "New", ...t.texts.slice(4)] };
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(head(r.text)).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    expect(sap.f8s.at(-1)).toEqual([["LAND1", "US", ""]]);
    // Same length, another order: the kept row is checked all the same.
    const u = sap.tables.T001 as FakeTable;
    const swap = (xs: string[]) => [...xs.slice(0, 4), xs[5] as string, xs[4] as string, ...xs.slice(6)];
    sap.tables.T001 = { ...u, fields: swap(u.fields), texts: swap(u.texts) };
    const s = await call({ do: "readTable", table: "T001", where: { LAND1: "DE" }, cols: "BUKRS" });
    expect(head(s.text)).toBe("readTable T001 (SE16N, where LAND1=DE): 9 rows match.");
    expect(sap.f8s.at(-1)).toEqual([["LAND1", "DE", ""]]);
  });

  test("a search past the call's time budget (BSEG PYMTKEY, row 362, 0.6 s a page): stops in time, nothing selected, not an error; the same call again reads on", async () => {
    const sap = ecc();
    const call = await setup(sap);
    const read = { do: "readTable", table: "BSEG", where: { BUKRS: "1000", PYMTKEY: "A" }, cols: "BELNR" };
    const t0 = sap.ms;
    const r1 = await call(read);
    expect(r1.error).toBe(false);
    expect(sap.ms - t0).toBeLessThanOrEqual(35_000);
    expect(f8s(sap)).toBe(0);
    const m = /^readTable BSEG: not read yet\. PYMTKEY is not in rows 0 to (\d+) of SE16N's field list \(364 rows\), read so far; nothing was selected, so that this call answers in time\.(?: This window shows 2 rows of the list at a time; a taller one reads it in fewer steps\.)? The same call again reads on from row (\d+); send next:$/.exec(head(r1.text));
    expect(m).not.toBeNull();
    expect(Number(m?.[2])).toBe(Number(m?.[1]) + 1);
    // The window's few rows a page are said: a taller one reads the list in fewer steps.
    expect(r1.text).toContain("This window shows 2 rows of the list at a time; a taller one reads it in fewer steps.");
    expect(r1.text).toContain(JSON.stringify(read));
    // Sent again, until the rows come: each call within its time, the list read on from where the last stopped.
    let r = r1;
    let calls = 1;
    while (r.text.startsWith("readTable BSEG: not read yet") && calls < 5) {
      const t = sap.ms;
      r = await call(read);
      calls++;
      expect(sap.ms - t).toBeLessThanOrEqual(35_000);
    }
    expect(head(r.text)).toBe("readTable BSEG (SE16N, where BUKRS=1000, PYMTKEY=A): 3 rows match.");
    expect(calls).toBeLessThanOrEqual(4);
    expect(f8s(sap)).toBe(1);
  });

  test("a start of SE16N that takes the search's time (a slow system): each call still reads on, a good part of the list", async () => {
    const sap = ecc();
    // /nSE16N alone takes 31 s: past the 30 s a search may run from the call's start.
    sap.okcodeMs = 31_000;
    const call = await setup(sap);
    const read = { do: "readTable", table: "BSEG", where: { PYMTKEY: "A" }, cols: "BELNR" };
    let r = await call(read);
    let from = 0;
    let calls = 1;
    while (r.text.startsWith("readTable BSEG: not read yet") && calls < 20) {
      expect(head(r.text)).not.toContain("rows 0 to -1");
      const on = Number(/reads on from row (\d+)/.exec(r.text)?.[1]);
      // A search runs for some time of its own in each call: tens of rows, never none.
      expect(on - from).toBeGreaterThanOrEqual(20);
      from = on;
      r = await call(read);
      calls++;
    }
    expect(head(r.text)).toBe("readTable BSEG (SE16N, where PYMTKEY=A): 3 rows match.");
  });

  test("several reads in one call: one that stopped to answer in time is sent next with the ones after it", async () => {
    const sap = ecc();
    const call = await setup(sap);
    const deep = { do: "readTable", table: "BSEG", where: { PYMTKEY: "A" }, cols: "BELNR" };
    const near = { do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" };
    const r = await call({ actions: [deep, near] });
    expect(r.error).toBe(false);
    expect(r.text).toContain("readTable BSEG: not read yet.");
    expect(r.text.trim().endsWith(`{"actions":[${JSON.stringify(deep)},${JSON.stringify(near)}]}`)).toBe(true);
  });

  test("GUARD: the search only reads; the steps it sends are SE16N's own, and none of them may write, writes on or off", async () => {
    for (const write of ["off", "on"]) {
      const sap = ecc();
      sap.pageMs = 0;
      const call = await setup(sap, { SAP_WRITE: write });
      await call({ do: "readTable", table: "BSEG", where: { PYMTKEY: "A" }, cols: "BELNR" });
      await call({ do: "readTable", table: "BSEG", where: { PYMTKEY: "B" }, cols: "BELNR" });
      const kinds = sap.acts.map((a) => (a.do === "okcode" ? `okcode ${String(a.value)}` : a.do === "key" ? `key ${String(a.key)}` : `set ${String(a.col ?? String(a.id).split("/").pop())}`));
      expect([...new Set(kinds)].sort()).toEqual(["key Enter", "key F8", "okcode /nSE16N", "set LOW", "set ctxtGD-TAB", "set txtGD-MAX_LINES"].sort());
    }
  });
});

describe("SAP-243: a selection SAP does not answer in time (ACDOCA by a field that is not its key ran 13 min, M5 checks)", () => {
  const RUNS = "SE16N's selection may run on in SAP for minutes (a large table, filtered by fields that are not its key), and the session takes no input until it ends.";
  const KEYS = 'Read again with more of the table\'s key fields in "where": SE16N lists them first.';

  test("SAP GUI: F8 not answered within the host's wait: the answer says the selection runs on, and what the user and the agent can do", async () => {
    const sap = new FakeSe16n("sapgui");
    sap.f8Error = "SAP GUI did not answer within 60 s and shows no dialog box: a step may still be running. Wait a little, or ask the user what SAP GUI shows; then look (sap_look) before you send the step again: it may have reached SAP.";
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(r.error).toBe(true);
    expect(head(r.text)).toBe(`readTable T001 stopped at key F8: ${sap.f8Error} ${RUNS} The user can end it in SAP GUI with Stop Transaction. ${KEYS}`);
  });

  test("SAP GUI: F8's act stopped by the host: no read of the screen after it, which would wait as long again", async () => {
    const sap = new FakeSe16n("sapgui");
    sap.f8Error = "SAP GUI did not answer within 47 s and shows no dialog box: a step may still be running. Wait a little, or ask the user what SAP GUI shows; then look (sap_look) before you send the step again: it may have reached SAP.";
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(r.text).toContain(RUNS);
    expect(sap.busyLooks).toBe(0);
    // F8 waits no longer than what is left of the call's time: an MCP client waits 60 s.
    const f8 = sap.acts.find((a) => a.do === "key" && String(a.key) === "F8");
    expect(f8?.timeout).toBe(ANSWER_BY_MS / 1000);
  });

  test("SAP GUI: F8 answered, the screen after it not (live: ACDOCA, 2 min 40 s): the answer comes in the call's time, the busy screen read once", async () => {
    const sap = new FakeSe16n("sapgui");
    sap.busyAfterF8 = true;
    sap.hangWhileBusy = true;
    // F8's act took all but half a second of the time the call waits for it: the least wait, 1 s, is waited for the screen.
    sap.f8Ms = ANSWER_BY_MS - 500;
    const call = await setup(sap);
    const t = Date.now();
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(r.error).toBe(true);
    expect(head(r.text)).toBe(`readTable T001 stopped after key F8: SAP had not answered it after 50 s, and this call answers in time: look at the screen in a moment (sap_look). ${RUNS} The user can end it in SAP GUI with Stop Transaction. ${KEYS}`);
    expect(sap.busyLooks).toBe(1);
  });

  test("a read given its own timeout: F8 is given that, as before", async () => {
    const sap = new FakeSe16n("sapgui");
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS", timeout: 300 });
    expect(head(r.text)).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    expect(sap.acts.find((a) => a.do === "key" && String(a.key) === "F8")?.timeout).toBe(300);
  });

  test("Web GUI: F8's act waited out (SAP was still working after its time): the selection runs on, said", async () => {
    const sap = new FakeSe16n();
    sap.f8Error = 'SAP was still working after 47 s. The step may still finish: look at the screen again in a moment (sap_look), or give a long step more time with "timeout" (seconds, up to 600).';
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(head(r.text)).toBe(`readTable T001 stopped at key F8: ${sap.f8Error} ${RUNS} ${KEYS}`);
  });

  test("SAP still busy with the last filter, so F8 is not sent: no word of a selection, nor of key fields", async () => {
    const sap = new FakeSe16n("sapgui");
    sap.busyAfter = (a) => a.do === "set" && String(a.col).toUpperCase() === "LOW";
    const call = await setup(sap, {}, 40);
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(r.error).toBe(true);
    expect(f8s(sap)).toBe(0);
    expect(head(r.text)).toStartWith("readTable T001 stopped at key F8: Not run: SAP is still working on a step sent before this step");
    expect(r.text).not.toContain("SE16N's selection may run on");
    expect(r.text).not.toContain("Stop Transaction");
    expect(r.text).not.toContain("key fields");
  });

  test("Web GUI: SAP still working after F8: the same, without SAP GUI's way to end it", async () => {
    const sap = new FakeSe16n();
    sap.busyAfterF8 = true;
    const call = await setup(sap, {}, 40);
    const r = await call({ do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" });
    expect(r.error).toBe(true);
    expect(head(r.text)).toBe(`readTable T001 stopped: SAP is still working, or its answer was lost (waited 15 s): look again in a moment (sap_look) before anything else. ${RUNS} ${KEYS}`);
  });

  test("a step before F8 that SAP does not answer: no word of a selection", async () => {
    const sap = new FakeSe16n("sapgui");
    const call = await setup(sap);
    const r = await call({ do: "readTable", table: "ZZNONE", where: { A: "1" } });
    expect(r.error).toBe(true);
    expect(r.text).not.toContain("SE16N's selection may run on");
  });
});
