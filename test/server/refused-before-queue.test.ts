import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import type { Driver, SessionInfo } from "../../src/core/types.js";
import { Ledger, type LedgerEntry } from "../../src/ledger.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const DAY = "2026-12-09";

test("a refusal said before the queue (the command field) answers at once; its ledger line waits for the call running on the session", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sap-refused-before-"));
  try {
    const ledger = new Ledger(dir, "mcp", () => new Date(`${DAY}T10:00:00Z`), {});
    const surface = new FakeSurface("webgui");
    const events: string[] = [];
    const open = surface.open.bind(surface);
    surface.open = async (info: SessionInfo): Promise<Driver> => {
      const d = await open(info);
      const refresh = d.refresh.bind(d);
      const act = d.act.bind(d);
      d.refresh = async () => (events.push("refresh"), refresh());
      d.act = async (a) => {
        events.push("act");
        try {
          return await act(a);
        } finally {
          events.push("act-end");
        }
      };
      return d;
    };
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { actMs: 150 });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], ledger, pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const act = (action: Record<string, unknown>) => client.callTool({ name: "sap_act", arguments: { action } }) as Promise<{ isError?: boolean }>;
    // The session is attached once, then a long action runs on it.
    await act({ do: "key", key: 0 });
    const long = act({ do: "press", id: "btnSLOW" });
    await new Promise((r) => setTimeout(r, 30));
    let done = false;
    void long.then(() => (done = true));
    const refused = await act({ do: "press", id: "okcd" });
    // The refusal needs no screen: it comes back at once, while the long action still runs.
    expect(done).toBe(false);
    await long;
    expect(refused.isError).toBe(true);
    // The ledger line is written in the session's turn, after the long action.
    await new Promise((r) => setTimeout(r, 50));
    const during = events.slice(events.lastIndexOf("act"), events.lastIndexOf("act-end"));
    expect(during).not.toContain("refresh");
    const lines = (await readFile(join(dir, `${DAY}.jsonl`), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as LedgerEntry);
    expect(lines.some((e) => e.outcome === "refused" && e.action.id === "okcd")).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
