/**
 * Where the time of a SAP GUI call went (SAP_TIMINGS=on, or "timing":true): the host's requests of the session, by op,
 * with their count and time. Through the real PsHost, on a small host process (rec-host.mjs).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import type { Transport } from "../../../src/surfaces/sapgui/facts.js";
import { PsHost } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";

const launch = { command: process.execPath, args: [fileURLToPath(new URL("./rec-host.mjs", import.meta.url))] };
const START = 30_000;
const made: PsHost[] = [];
afterEach(async () => {
  await Promise.all(made.splice(0).map((h) => h.close(0)));
});
const idle: Transport = { request: () => Promise.reject(new Error("the watch was asked")), close() {} };

function surface() {
  const main = new PsHost(process.env, launch, { boxes: async () => undefined });
  made.push(main);
  return { main, surface: sapguiSurface({ SAP_WRITE: "off" }, { platform: "win32", transport: main, watchTransport: idle, watchMs: { first: 60_000, every: 60_000 } }) };
}
const info = (n: number) => ({ id: `sapgui:/app/con[0]/ses[${n}]`, surface: "sapgui" as const, where: "test", system: "ABA", client: "800" });

describe("timing of SAP GUI scripting: the host's requests", () => {
  test("by op, with how many and how long, of this session only and since the call began", async () => {
    const { main, surface: s } = surface();
    const d0 = await s.open(info(0));
    const d1 = await s.open(info(1));
    await main.request("ping"); // the host is up
    const t0 = Date.now();
    await d1.look({ compact: true });
    await d0.assess({ do: "key", key: 0 });
    await d0.act({ do: "key", key: 0 });
    const line = d0.timing?.(t0) ?? "";
    // "host: screen 1× 3 ms, act 1× 2, info 1× 1": the act reuses the read assess took (FRESH_MS); ses[1]'s look is not this session's.
    expect(line).toMatch(/^host: \w+ \d+× [\d,]+ ms(, \w+ \d+× [\d,]+)*$/);
    const ops = Object.fromEntries([...line.matchAll(/(\w+) (\d+)×/g)].map((m) => [m[1], Number(m[2])]));
    expect(ops).toEqual({ screen: 1, info: 1, act: 1 });
    expect(d1.timing?.(t0)).toMatch(/^host: screen 1× [\d,]+ ms$/);
    expect(d0.timing?.(Date.now() + 1000)).toBeUndefined();
  }, START);

  test('"timing":true: the answer of sap_act says the host\'s part', async () => {
    const { surface: s } = surface();
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [s] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_act", arguments: { action: { do: "key", key: 0, timing: true } } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBeFalsy();
    expect(r.content[0]?.text).toMatch(/\(timing: \d+ ms in the server: .*; the action host: [^)]*\bact 1× /);
    await client.close();
  }, START);
});
