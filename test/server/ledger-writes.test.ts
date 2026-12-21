import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { Ledger, type LedgerEntry, ledgerCommand, ledgerFromEnv, ledgerLine } from "../../src/ledger.js";
import { replayCommand } from "../../src/record/cli.js";
import { connect, ledgerWithTestSurfaces, SDK_VERSION } from "../../src/sdk/session.js";
import { createServer, SERVER_VERSION } from "../../src/server.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const DAY = "2026-12-16";
const clock = () => new Date(`${DAY}T10:00:00Z`);

const read = async (dir: string, day = DAY): Promise<LedgerEntry[]> =>
  (await readFile(join(dir, `${day}.jsonl`), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LedgerEntry);

async function server(write: "on" | "off") {
  const dir = await tmp("sap-ledger-writes-");
  const ledger = new Ledger(dir, "mcp", clock, {});
  const sap = new FakeSap();
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [sap], ledger, pollMs: 5 });
  const client = new Client({ name: "Claude Code", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const act = async (action: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: { action } })) as { isError?: boolean };
    return r.isError === true;
  };
  return { dir, sap, act };
}

/** Opens ZA01, types a customer, Enter, then Save (F11): under off the save is refused. */
async function order(s: Awaited<ReturnType<typeof server>>) {
  await s.act({ do: "okcode", value: "/nZA01" });
  await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
  await s.act({ do: "key", key: 0 });
  return s.act({ do: "key", key: 11 });
}

describe("each entry says the write setting and the server version", () => {
  test("the MCP server, writes on: every line says write on and the server's version", async () => {
    const s = await server("on");
    expect(await order(s)).toBe(false);
    const e = await read(s.dir);
    expect(e).toHaveLength(4);
    for (const x of e) expect(x).toMatchObject({ write: "on", version: SERVER_VERSION });
  });

  test("the MCP server, writes off: the refusal and the reads that ran say write off; the save never reached SAP", async () => {
    const s = await server("off");
    expect(await order(s)).toBe(true);
    const e = await read(s.dir);
    expect(e.map((x) => [x.outcome, x.write, x.version])).toEqual([
      ["ran", "off", SERVER_VERSION],
      ["ran", "off", SERVER_VERSION],
      ["ran", "off", SERVER_VERSION],
      ["refused", "off", SERVER_VERSION],
    ]);
    expect(s.sap.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
  });

  test("ledgerFromEnv takes SAP_WRITE from the environment (confirm reads as off); a caller with a policy sets it", () => {
    expect(ledgerFromEnv("mcp", { SAP_LEDGER_DIR: "/x" })?.writes).toBe("on");
    expect(ledgerFromEnv("mcp", { SAP_LEDGER_DIR: "/x", SAP_WRITE: "off" })?.writes).toBe("off");
    expect(ledgerFromEnv("mcp", { SAP_LEDGER_DIR: "/x", SAP_WRITE: "confirm" })?.writes).toBe("off");
  });

  test("an SDK script: write as its options say (narrower than the environment), and the SDK's version", async () => {
    const dir = await tmp("sap-ledger-writes-");
    ledgerWithTestSurfaces(true);
    try {
      const sap = await connect({ surfaces: [new FakeSap()], write: "off", env: { SAP_LEDGER_DIR: dir } });
      await sap.okcode("/nZA03");
      await sap.close();
    } finally {
      ledgerWithTestSurfaces(false);
    }
    const e = await read(dir, new Date().toISOString().slice(0, 10));
    expect(e.length).toBeGreaterThan(0);
    for (const x of e) expect(x).toMatchObject({ via: "sdk", write: "off", version: SDK_VERSION });
  });

  test("replay: the write setting written is the policy it runs under, not the environment's", async () => {
    const dir = await tmp("sap-ledger-writes-");
    const ledger = new Ledger(dir, "replay", clock, {});
    // A replay of no file fails before any step: the ledger is set up from the policy all the same.
    await replayCommand([], [new FakeSap()], policyFromEnv({ SAP_WRITE: "off" }), () => {}, ledger).catch(() => {});
    expect(ledger.writes).toBe("off");
  });

  test("the line a person reads says writes off", () => {
    const line = ledgerLine({ at: `${DAY}T10:00:00.000Z`, via: "mcp", agent: "Claude Code", write: "off", version: "0.7.5", outcome: "ran", session: "s", surface: "sapgui", system: "ABA", client: "800", transaction: "VA03", action: { do: "okcode", value: "/nVA03" }, risk: "navigate" });
    expect(line).toBe(`${DAY} 10:00:00  ran      ABA/800 VA03  okcode "/nVA03"  · Claude Code, writes off`);
  });
});

describe("ledger --writes: only the actions that may have written", () => {
  const base = { via: "mcp" as const, agent: "Claude Code", write: "on" as const, version: "0.7.5", session: "s", surface: "sapgui", system: "ABA", client: "800", transaction: "VA02" };
  const entries: LedgerEntry[] = [
    { ...base, at: `${DAY}T10:00:00.000Z`, outcome: "ran", action: { do: "set", id: "ctxtVBAK-VBELN", value: "4711" }, risk: "read" },
    { ...base, at: `${DAY}T10:00:01.000Z`, outcome: "ran", action: { do: "key", key: 0 }, risk: "navigate" },
    { ...base, at: `${DAY}T10:00:02.000Z`, outcome: "ran", action: { do: "key", key: 11 }, risk: "commit", status: { type: "S", text: "Order 4711 has been saved" } },
    { ...base, at: `${DAY}T10:00:03.000Z`, outcome: "failed", action: { do: "press", id: "btn[11]" }, risk: "commit", note: "timeout" },
    { ...base, at: `${DAY}T10:00:04.000Z`, outcome: "refused", action: { do: "key", key: 11 }, risk: "commit", note: "writes are off", write: "off" },
    { ...base, at: `${DAY}T10:00:05.000Z`, outcome: "ran", action: { do: "okcode", value: "/n" } },
  ];
  async function ledgerDir() {
    const dir = await tmp("sap-ledger-writes-");
    await Bun.write(join(dir, `${DAY}.jsonl`), `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
    return dir;
  }

  test("lists what ran or failed rated 'may write', and what was never rated; not reads, navigation or refusals", async () => {
    const dir = await ledgerDir();
    const out: string[] = [];
    expect(await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: dir }, (l) => out.push(l))).toBe(0);
    expect(out).toHaveLength(3);
    expect(out[0]).toContain("key 11 (may write)  → S: Order 4711 has been saved");
    expect(out[1]).toMatch(/failed .*press btn\[11\] \(may write\)/);
    expect(out[2]).toContain('okcode "/n" (not rated)');
  });

  test("--writes with --json: the same entries, as written", async () => {
    const dir = await ledgerDir();
    const out: string[] = [];
    await ledgerCommand(["--writes", "--json", "--day", DAY], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
    expect(out.map((l) => (JSON.parse(l) as LedgerEntry).at.slice(11, 19))).toEqual(["10:00:02", "10:00:03", "10:00:05"]);
  });

  test("an entry without an outcome is shown as unreadable and the listing goes on to the save after it", async () => {
    const dir = await tmp("sap-ledger-writes-");
    const odd = JSON.stringify({ at: `${DAY}T10:00:01Z`, action: { do: "key", key: 11 } });
    await Bun.write(join(dir, `${DAY}.jsonl`), [JSON.stringify(entries[0]), odd, JSON.stringify(entries[2])].join("\n"));
    for (const args of [[], ["--writes"]]) {
      const out: string[] = [];
      expect(await ledgerCommand(["--day", DAY, ...args], { SAP_LEDGER_DIR: dir }, (l) => out.push(l))).toBe(0);
      expect(out.filter((l) => l.startsWith("(a line that is not a ledger entry"))).toHaveLength(1);
      expect(out.at(-1)).toContain("key 11 (may write)  → S: Order 4711 has been saved");
    }
  });

  test("a day without any: says so", async () => {
    const dir = await tmp("sap-ledger-writes-");
    await Bun.write(join(dir, `${DAY}.jsonl`), `${JSON.stringify(entries[0])}\n`);
    const out: string[] = [];
    await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
    expect(out).toEqual([`No action that may have written on ${DAY}.`]);
  });

  test("writes off through the server: --writes lists no save, the refused one stays in the plain listing", async () => {
    const s = await server("off");
    await order(s);
    const all: string[] = [];
    const writes: string[] = [];
    await ledgerCommand(["--day", DAY], { SAP_LEDGER_DIR: s.dir }, (l) => all.push(l));
    await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: s.dir }, (l) => writes.push(l));
    expect(all.some((l) => l.includes("refused") && l.includes("key 11"))).toBe(true);
    expect(writes.some((l) => l.includes("key 11"))).toBe(false);
  });
});
