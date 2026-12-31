/**
 * Development only: tools/list and the server instructions, as JSON, for every write setting (off, confirm,
 * on) with and without the record tools, structured output and the extension's systems. A refactor of the
 * server that changes nothing an agent sees leaves this output byte-identical: run it before and after, then
 * compare (`cmp`).
 *
 *   env -u SAP_WRITE bun scripts/dev/tools-list-dump.ts > /tmp/tools.json
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../../test/helpers/fakes.js";
import type { SystemsAccess } from "../../src/mcp/options.js";

const out: Record<string, unknown> = {};
const systems: SystemsAccess = { list: async () => [], logon: async () => ({}) as never };
for (const write of ["off", "confirm", "on"])
  for (const recordTools of [false, true])
    for (const structured of [false, true])
      for (const sys of [false, true]) {
        const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [new FakeSurface("webgui")], recordTools, structured, ...(sys ? { systems, logon: "Log on at http://x" } : {}) });
        const client = new Client({ name: "dump", version: "0" }, { capabilities: {} });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(a), client.connect(b)]);
        out[`write=${write} recordTools=${recordTools} structured=${structured} systems=${sys}`] = { instructions: client.getInstructions(), tools: (await client.listTools()).tools };
        await client.close();
      }
process.stdout.write(JSON.stringify(out, null, 1));
