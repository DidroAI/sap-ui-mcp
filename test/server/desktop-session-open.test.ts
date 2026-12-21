import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

// A desktop-open lock of this file's own keeps other test workers and a live server out.
const scopeWas = process.env.SAP_TEST_OPEN_LOCK_SCOPE;
beforeAll(() => { process.env.SAP_TEST_OPEN_LOCK_SCOPE = `${import.meta.path}:${process.pid}`; });
afterAll(() => {
  if (scopeWas === undefined) delete process.env.SAP_TEST_OPEN_LOCK_SCOPE;
  else process.env.SAP_TEST_OPEN_LOCK_SCOPE = scopeWas;
});

const source = "sapgui:/app/con[0]/ses[0]";
const child = "sapgui:/app/con[0]/ses[1]";

async function withClient(surface: FakeSurface, run: (client: Client) => Promise<void>) {
  const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  try { await run(client); } finally { await client.close(); await server.close(); }
}

const open = (client: Client) => client.callTool({ name: "sap_act", arguments: { session: source, newSession: "VA03" } });

test("a desktop open in another process blocks /o until the first process releases it", async () => {
  const module = new URL("../../src/sapgui/open-lock.ts", import.meta.url).href;
  const holder = spawn(process.execPath, ["-e", `
    import { lockDesktopOpen } from ${JSON.stringify(module)};
    const release = await lockDesktopOpen();
    console.log("locked");
    for await (const chunk of process.stdin) break;
    await release();
  `], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(holder, "exit");
  try {
    await Promise.race([
      once(holder.stdout, "data"),
      exited.then(() => { throw new Error("lock holder exited before ready"); }),
    ]);
    const surface = new FakeSurface("sapgui");
    surface.add({ id: source, transaction: "SMEN" }, { onAct: () => { surface.add({ id: child, transaction: "VA03 (start)" }); } });
    await withClient(surface, async client => {
      const busy = await open(client);
      expect(busy.isError).toBe(true);
      expect(JSON.stringify(busy.content)).toContain("Another desktop session is opening");
      expect(surface.acts()).toEqual([]);
      holder.stdin.end("release");
      await exited;
      expect((await open(client)).structuredContent).toMatchObject({ sessionOpen: { source, child, outcome: "opened" } });
      expect(surface.acts()).toHaveLength(1);
    });
  } finally {
    holder.stdin.end();
    if (holder.exitCode === null) holder.kill();
    await exited;
  }
});

test("SAP rejecting a desktop open wins over an unrelated matching new window", async () => {
  const surface = new FakeSurface("sapgui");
  surface.add({ id: source }, { onAct: (_, s) => {
    surface.add({ id: child, transaction: "VA03" });
    s.view = "WINDOW wnd[0]\nwnd[0]/sbar  status  I: Maximum number of SAP GUI sessions reached";
  } });
  await withClient(surface, async client => {
    const refused = await open(client);
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ sessionOpen: { source, outcome: "limit" } });
    expect((await open(client)).isError).toBe(true);
    expect(surface.acts()).toHaveLength(1);
  });
});

test("two desktop modes appearing in successive discoveries leave the source selected", async () => {
  const surface = new FakeSurface("sapgui");
  const other = "sapgui:/app/con[0]/ses[2]";
  let afterOpen = false;
  let discoveries = 0;
  surface.add({ id: source, transaction: "SMEN" }, { onAct: () => { afterOpen = true; } });
  const discover = surface.discover.bind(surface);
  surface.discover = async () => {
    if (afterOpen && discoveries < 2) {
      surface.add({ id: discoveries++ === 0 ? child : other, transaction: "VA03" });
    }
    return discover();
  };
  await withClient(surface, async client => {
    const ambiguous = await open(client);
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.structuredContent).toMatchObject({ sessionOpen: { source, outcome: "ambiguous" } });
    const look = await client.callTool({ name: "sap_look", arguments: {} });
    expect(JSON.stringify(look.content)).toContain("SMEN");
  });
});
