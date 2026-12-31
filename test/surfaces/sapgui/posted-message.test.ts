/**
 * SAP-256 F3 (0.9.0 final check, FIN-01 ECC SAP GUI r2, writes on): FB50's Save answered with a warning, and the agent
 * sent [Enter, Save]. The Enter acknowledged the warning and posted; the guard rates that Enter no write, so its line
 * said nothing, and the Save's "E: Enter valid date" on the empty screen SAP came back to replaced "S: Document … was
 * posted". The agent saw no posting and posted again. The 0.7.1 fix (stop after a write, keep SAP's message) covered
 * steps rated writes only.
 *
 * Now a step's own message is on its line when more steps follow, and a step whose message says SAP saved stops the
 * batch as a write does, whatever the guard rated it. The guard's verdicts do not change: the Enter runs as before
 * (with writes off too), the Save is refused with writes off.
 *
 * The SAP GUI surface over a fake host (FB50 in a few controls); synthetic values, no SAP data.
 */
import { describe, expect } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import { Ledger, ledgerCommand, type LedgerEntry, mayHaveWritten } from "../../../src/act/ledger.js";
import { createServer } from "../../../src/mcp/server.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { AMOUNT, DATE, fb50, posted, TEXT, WARNING } from "../../helpers/fb50-sapgui.js";
import { tempDirs } from "../../helpers/tmp.js";

const tmp = tempDirs();
const { test } = concurrentTests(
  () => ({}),
  () => {},
);

async function serverOn(w: ReturnType<typeof fb50>, ledger?: Ledger) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: w.write }), surfaces: [w.surface], pollMs: 5, ...(ledger ? { ledger } : {}) });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    w.log.length = 0;
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { error: !!r.isError, text: r.content.map((c) => c.text).join("\n"), sent: [...w.log] };
  };
  return { call, close: () => client.close() };
}

const set = (id: string, value: string) => ({ do: "set", id: id.slice(id.lastIndexOf("/") + 1), value });
const FILL = [set(DATE, "24.12.2026"), set(TEXT, "SYNTH-01"), set(AMOUNT, "236,80")];
const ENTER = { do: "key", key: "Enter" };
const SAVE = { do: "key", key: "Save" };

/** Fills the document and posts it: SAP answers the Save with its warning, nothing is posted yet. */
async function upToWarning(w: ReturnType<typeof fb50>, ledger?: Ledger) {
  const srv = await serverOn(w, ledger);
  const r = await srv.call({ actions: [...FILL, SAVE] });
  expect(r.text.split("\n")[0]).toBe("Ran 4 actions.");
  expect(r.text).toContain(`(SAP said "W: ${WARNING}")`);
  expect(w.s.posted).toEqual([]);
  return srv;
}

describe("SAP-256: the Enter that posts after a Save's warning, in a batch", () => {
  test("[Enter, Save]: the Enter's line keeps SAP's message, and the batch stops before the Save", async () => {
    const w = fb50("on");
    const srv = await upToWarning(w);
    const r = await srv.call({ actions: [ENTER, SAVE] });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe(
      `Ran 1 of 2 actions. Stopped: after action 1: SAP says it saved ("S: ${posted(0)}"), and a batch stops after a write. Read SAP's message and the screen first; send the write again only if SAP says nothing was saved. Action 2 did not run.`,
    );
    expect(r.text).toContain(`\n1. key 0 (SAP said "S: ${posted(0)}")\n`);
    expect(r.text).not.toContain("Enter valid date");
    expect(r.sent).toEqual(["key 0"]);
    expect(w.s.posted).toHaveLength(1);
    await srv.close();
  });

  test("[Enter, the next document's input, Save]: stops after the Enter, on the empty screen SAP came back to", async () => {
    const w = fb50("on");
    const srv = await upToWarning(w);
    const r = await srv.call({ actions: [ENTER, ...FILL, SAVE] });
    expect(r.text.split("\n")[0]).toStartWith(`Ran 1 of 5 actions. Stopped: after action 1: SAP says it saved ("S: ${posted(0)}")`);
    expect(r.text.split("\n")[0]).toEndWith("Actions 2 to 5 did not run.");
    expect(r.sent).toEqual(["key 0"]);
    expect(w.s.posted).toHaveLength(1);
    await srv.close();
  });

  test("a follow-up screen: the posting leads to another screen that has the next action's field; the batch stops all the same", async () => {
    const w = fb50("on", true);
    const srv = await upToWarning(w);
    const r = await srv.call({ actions: [ENTER, set(DATE, "24.12.2026"), ENTER] });
    expect(r.text.split("\n")[0]).toStartWith(`Ran 1 of 3 actions. Stopped: after action 1: SAP says it saved ("S: ${posted(0)}")`);
    expect(r.text).toContain(`\n1. key 0 (SAP said "S: ${posted(0)}")`);
    expect(r.sent).toEqual(["key 0"]);
    expect(w.s.posted).toHaveLength(1);
    await srv.close();
  });

  test("the posting Enter as the last action: the answer shows SAP's message", async () => {
    const w = fb50("on");
    const srv = await upToWarning(w);
    const r = await srv.call({ actions: [ENTER] });
    expect(r.text).toContain(`S: ${posted(0)}`);
    expect(w.s.posted).toHaveLength(1);
    await srv.close();
  });

  test("a message that says no save is on the step's line, and the batch goes on", async () => {
    const w = fb50("on");
    const srv = await serverOn(w);
    const r = await srv.call({ actions: [...FILL, ENTER, set(TEXT, "SYNTH-02")] });
    expect(r.text.split("\n")[0]).toBe("Ran 5 actions.");
    expect(r.text).toContain('\n4. key 0 (SAP said "S: Line items are complete")\n');
    expect(r.sent).toEqual(["set ctxtACGL_HEAD-BLDAT", "set txtACGL_HEAD-BKTXT", "set txtACGL_ITEM-WRBTR", "key 0", "set txtACGL_HEAD-BKTXT"]);
    expect(w.s.posted).toEqual([]);
    await srv.close();
  });

  test("a step that brings no new message says nothing more", async () => {
    const w = fb50("on");
    const srv = await serverOn(w);
    const r = await srv.call({ actions: [set(DATE, "24.12.2026"), ENTER, set(TEXT, "SYNTH-03")] });
    expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
    expect(r.text).toContain("\n2. key 0\n");
    await srv.close();
  });

  test("two-way, writes off: the Save is refused and nothing is posted, as before", async () => {
    const w = fb50("off");
    const srv = await serverOn(w);
    const r = await srv.call({ actions: [...FILL, SAVE, ENTER] });
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toStartWith('Ran 3 of 5 actions. Stopped: action 4 ({"do":"key","key":11}) was refused: this action may write');
    expect(r.sent).toEqual(["set ctxtACGL_HEAD-BLDAT", "set txtACGL_HEAD-BKTXT", "set txtACGL_ITEM-WRBTR"]);
    expect(w.s.posted).toEqual([]);
    await srv.close();
  });
});

describe("SAP-256: ledger --writes lists the Enter SAP says posted", () => {
  const DAY = "2026-12-24";
  test("the Enter is rated no write and listed as saved; the Enter with a message that says no save is not", async () => {
    const dir = await tmp("sap-posted-ledger-");
    const ledger = new Ledger(dir, "mcp", () => new Date(`${DAY}T10:00:00Z`));
    const w = fb50("on");
    const srv = await upToWarning(w, ledger);
    await srv.call({ action: ENTER });
    await srv.call({ actions: [...FILL, ENTER] });
    await srv.close();
    const entries = (await Bun.file(join(dir, `${DAY}.jsonl`)).text())
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerEntry);
    const enters = entries.filter((e) => e.action.do === "key" && e.action.key === "Enter");
    expect(enters.map((e) => [e.risk, e.status?.text, mayHaveWritten(e)])).toEqual([
      ["navigate", posted(0), true],
      ["navigate", "Line items are complete", false],
    ]);
    const out: string[] = [];
    await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("key 11 (may write)  → W: ");
    expect(out[1]).toContain(`key Enter (SAP says saved)  → S: ${posted(0)}`);
  });
});
