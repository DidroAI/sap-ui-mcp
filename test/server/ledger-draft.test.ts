/**
 * SAP-199: a Fiori draft keeps each change on the server at once, and Discard deletes it. The guard runs both on the
 * session's own draft with writes off (SAP-164), and on any draft with writes on; the ledger marks them "(may write)"
 * all the same, so that `ledger --writes` lists them. The guard's verdicts do not change.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { Ledger, type LedgerEntry, ledgerCommand, ledgerLine, mayHaveWritten } from "../../src/ledger.js";
import { createServer } from "../../src/server.js";
import { surfaceOf } from "../contract/contract.js";
import { type FioriPlace, openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const DAY = "2026-12-17";
const clock = () => new Date(`${DAY}T00:30:00Z`);

async function on(at: FioriPlace, write: "on" | "off") {
  const dir = await tmp("sap-ledger-draft-");
  const ledger = new Ledger(dir, "mcp", clock, {});
  const o = await openFiori(ORDER_EN, at);
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surfaceOf("fiori", o)], ledger, pollMs: 5 });
  const client = new Client({ name: "Claude Code", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const act = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean };
    return r.isError === true;
  };
  const entries = async (): Promise<LedgerEntry[]> => {
    await client.close();
    return (await readFile(join(dir, `${DAY}.jsonl`), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerEntry);
  };
  const writes = async () => {
    const out: string[] = [];
    await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
    return out;
  };
  const userEdits = () => {
    o.world.place = "draft";
    o.world.draw();
  };
  return { o, act, entries, writes, userEdits };
}

const TYPE = { do: "set", id: "reference", value: "PO-1" };
const ran = (e: LedgerEntry[], what: (a: Record<string, unknown>) => boolean) => e.find((x) => x.outcome === "ran" && what(x.action));

describe("writes off: the session's own draft (the hand-over of Edit)", () => {
  test("typing into it and Discard Draft run, and the ledger marks both 'may write'", async () => {
    const s = await on("object", "off");
    expect(await s.act({ do: "press", id: "edit" })).toBe(true);
    s.userEdits();
    expect(await s.act(TYPE)).toBe(false);
    expect(await s.act({ do: "key", key: "Tab" })).toBe(false);
    expect(await s.act({ do: "press", id: "discard" })).toBe(false);
    const e = await s.entries();
    const set = ran(e, (a) => a.do === "set" || a.do === "fill");
    const discard = ran(e, (a) => a.do === "press" && String(a.id).endsWith("discard"));
    const tab = ran(e, (a) => a.do === "key");
    expect(set && mayHaveWritten(set)).toBe(true);
    expect(discard && mayHaveWritten(discard)).toBe(true);
    // The guard's rating is kept: it ran them as no write.
    expect(set?.risk).not.toBe("commit");
    expect(discard?.risk).not.toBe("commit");
    // Tab moves: not a write.
    expect(tab && mayHaveWritten(tab)).toBe(false);
    const out = await s.writes();
    expect(out.some((l) => l.includes("reference") && l.includes("(may write)"))).toBe(true);
    expect(out.some((l) => l.includes("discard") && l.includes("(may write)"))).toBe(true);
    expect(out.some((l) => l.includes("key Tab"))).toBe(false);
  });
});

describe("writes on: any draft", () => {
  test("typing into a draft and Discard are marked 'may write'", async () => {
    const s = await on("draft", "on");
    expect(await s.act(TYPE)).toBe(false);
    expect(await s.act({ do: "press", id: "discard" })).toBe(false);
    const e = await s.entries();
    expect(e.filter((x) => x.outcome === "ran").map((x) => mayHaveWritten(x))).toEqual([true, true]);
  });
  test("typing into a page that is no draft is not (two-way)", async () => {
    const s = await on("entry", "on");
    expect(await s.act({ do: "set", id: "order", value: "4711" })).toBe(false);
    const e = await s.entries();
    expect(e.filter((x) => x.outcome === "ran").map((x) => mayHaveWritten(x))).toEqual([false]);
  });
});

describe("writes off: the user's own draft is still refused (two-way)", () => {
  test("typing and Discard are refused, and --writes lists neither", async () => {
    const s = await on("draft", "off");
    expect(await s.act(TYPE)).toBe(true);
    expect(await s.act({ do: "press", id: "discard" })).toBe(true);
    expect(s.o.sent()).toEqual([]);
    expect(await s.writes()).toEqual([`No action that may have written on ${DAY}.`]);
  });
});

describe("the line a person reads", () => {
  test("a draft change says '(may write)' and keeps the guard's rating in the JSON", () => {
    const e: LedgerEntry = { at: `${DAY}T00:30:06.000Z`, via: "mcp", write: "off", outcome: "ran", session: "s", surface: "fiori", action: { do: "set", id: "reference", value: "X" }, risk: "navigate", draft: true };
    expect(ledgerLine(e)).toContain('set reference "X" (may write)');
    expect(mayHaveWritten(e)).toBe(true);
    expect(mayHaveWritten({ ...e, outcome: "refused" })).toBe(false);
    const { draft: _d, ...plain } = e;
    expect(mayHaveWritten(plain)).toBe(false);
  });
});

describe("the ledger's watch passes the write setting on to the driver", () => {
  test("assess gets the options the caller gave: with writes on, a Fiori page is not judged as with writes off", async () => {
    const seen: unknown[] = [];
    const driver = {
      info: { id: "s1", surface: "fiori", where: "fake" },
      assess: async (_a: unknown, o?: unknown) => (seen.push(o), { risk: "read", reason: "r" }),
      act: async () => "",
      look: async () => "",
      close: async () => {},
    } as unknown as Parameters<Ledger["watch"]>[0];
    const d = new Ledger(await tmp("sap-ledger-draft-"), "mcp", clock, {}).watch(driver);
    await d.assess({ do: "key", key: "Tab" }, { writes: "on" });
    await d.assess({ do: "key", key: "Tab" });
    expect(seen).toEqual([{ writes: "on" }, undefined]);
  });
});
