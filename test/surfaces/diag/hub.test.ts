/**
 * The router hub (src/surfaces/diag/hub.ts): what it keeps of each SAP GUI
 * connection for a reader that comes later, how a reader goes on after a
 * break, and what its status says. Synthetic traffic, a fake SAP.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { connect, createServer, type Server, type Socket } from "node:net";
import { type HubOpen, type HubSubscriber, MAX_DECODED, RouterHub } from "../../../src/surfaces/diag/hub.js";
import { buildRoute, niFrame } from "../../../src/surfaces/diag/router.js";
import { END, message, screenHead } from "./decoder/build.js";

const open: (Server | Socket | RouterHub)[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) {
    if (s instanceof RouterHub) await s.close({ end: true });
    else if ("destroy" in s) s.destroy();
    else s.close();
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 2000) => {
  for (const end = Date.now() + ms; !ok(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(5);
  }
};

const screenMsg = (title: string) => message([...screenHead({ title }), END], { info: 1 });

/** A fake SAP that keeps its side of each connection. */
async function fakeSap(): Promise<{ port: number; socks: Socket[] }> {
  const socks: Socket[] = [];
  const srv = createServer((c) => {
    socks.push(c);
    open.push(c);
    c.on("data", () => {});
  });
  open.push(srv);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  return { port: (srv.address() as { port: number }).port, socks };
}

/** A fake SAP GUI logged on through the hub's router. */
async function logon(hub: RouterHub, sapPort: number): Promise<Socket> {
  const gui = await new Promise<Socket>((r) => {
    const s = connect({ host: "127.0.0.1", port: hub.port }, () => r(s));
  });
  open.push(gui);
  gui.on("data", () => {});
  gui.write(niFrame(buildRoute({ version: 2, niVersion: 0x28, talkMode: 0, hops: [{ host: "127.0.0.1", service: "0", password: "" }, { host: "127.0.0.1", service: String(sapPort), password: "secret" }], next: 1 })));
  return gui;
}

/** A subscriber that writes down what it gets. */
function recorder() {
  const got: string[] = [];
  const bytes = new Map<number, Buffer[]>();
  const opened: HubOpen[] = [];
  const sub: HubSubscriber = {
    open: (c) => (opened.push(c), got.push(`open ${c.id} ${c.replayable}`)),
    data: (id, dir, chunk) => {
      const list = bytes.get(id) ?? [];
      list.push(Buffer.concat([Buffer.from([dir]), chunk]));
      bytes.set(id, list);
    },
    close: (id) => got.push(`close ${id}`),
    ready: (ids) => got.push(`ready ${ids.join(",")}`),
    lost: (id) => got.push(`lost ${id}`),
    event: () => {},
    stopped: (r) => got.push(`stopped ${r}`),
  };
  return { sub, got, bytes, opened };
}

async function started(o: Partial<ConstructorParameters<typeof RouterHub>[0]> = {}): Promise<RouterHub> {
  const hub = new RouterHub({ port: 0, env: {}, decode: true, ...o });
  open.push(hub);
  await hub.listen();
  return hub;
}

describe("a reader that comes later", () => {
  test("gets every connection open now from its start, in order, then ready", async () => {
    const sap = await fakeSap();
    const hub = await started();
    const early = recorder();
    hub.subscribe(early.sub);
    const gui = await logon(hub, sap.port);
    await until(() => sap.socks.length === 1);
    sap.socks[0]?.write(screenMsg("Synthetic One"));
    gui.write("from gui");
    await until(() => (early.bytes.get(0)?.length ?? 0) >= 2);
    const late = recorder();
    hub.subscribe(late.sub);
    expect(late.got).toEqual(["open 0 true", "ready 0"]);
    // The same bytes, in the same order, as the reader that was there.
    expect(Buffer.concat(late.bytes.get(0) ?? [])).toEqual(Buffer.concat(early.bytes.get(0) ?? []));
    // The router password of the route is not given.
    expect(JSON.stringify(late.opened)).not.toContain("secret");
  });

  test("a connection whose start went out of the history is announced, not given", async () => {
    const sap = await fakeSap();
    const hub = await started({ historyLimit: 1000 });
    const early = recorder();
    hub.subscribe(early.sub);
    await logon(hub, sap.port);
    await until(() => sap.socks.length === 1);
    for (let i = 0; i < 5; i++) sap.socks[0]?.write(screenMsg(`Synthetic ${i} ${"x".repeat(300)}`));
    await until(() => Buffer.concat(early.bytes.get(0) ?? []).length > 2000);
    const late = recorder();
    hub.subscribe(late.sub);
    expect(late.got).toEqual(["open 0 false", "ready "]);
    expect(late.bytes.size).toBe(0);
    expect(hub.status()[0]?.replayable).toBe(false);
    expect(hub.status()[0]?.kept).toBeLessThanOrEqual(1000);
  });

  test("going on after a break: only what came since, or lost when that went out of the history", async () => {
    const sap = await fakeSap();
    const hub = await started({ historyLimit: 4000 });
    const first = recorder();
    const unsubscribe = hub.subscribe(first.sub);
    await logon(hub, sap.port);
    await until(() => sap.socks.length === 1);
    sap.socks[0]?.write(screenMsg("Synthetic One"));
    await until(() => (first.bytes.get(0)?.length ?? 0) >= 1);
    const read = first.bytes.get(0)?.length ?? 0;
    unsubscribe();
    sap.socks[0]?.write(screenMsg("Synthetic Two"));
    await until(() => hub.status()[0]?.bytes.sap === Buffer.concat([screenMsg("Synthetic One"), screenMsg("Synthetic Two")]).length);
    const again = recorder();
    hub.subscribe(again.sub, new Map([[0, read]]));
    expect(again.got).toEqual(["ready 0"]);
    expect(Buffer.concat(again.bytes.get(0) ?? []).subarray(1).toString("latin1")).toContain("Synthetic Two");
    expect(Buffer.concat(again.bytes.get(0) ?? []).toString("latin1")).not.toContain("Synthetic One");
    // Far behind: the history went on without it.
    for (let i = 0; i < 10; i++) sap.socks[0]?.write(screenMsg(`Synthetic ${i} ${"x".repeat(500)}`));
    await until(() => !hub.status()[0]?.replayable);
    const behind = recorder();
    hub.subscribe(behind.sub, new Map([[0, 1]]));
    expect(behind.got).toEqual(["lost 0", "ready "]);
  });
});

describe("the hub's status", () => {
  test("reads each connection: system, client, user, sessions and decoding health", async () => {
    const sap = await fakeSap();
    const hub = await started();
    await logon(hub, sap.port);
    await until(() => sap.socks.length === 1);
    sap.socks[0]?.write(screenMsg("Synthetic One"));
    await until(() => (hub.status()[0]?.sessions ?? 0) > 0);
    const [c] = hub.status();
    expect(c).toMatchObject({ id: 0, target: `127.0.0.1:${sap.port}`, replayable: true, sessions: 1, system: "XYZ", client: "100", user: "TESTER" });
    expect(c?.decoding).toMatchObject({ lostBytes: 0, losses: 0, snc: false });
  });

  test(`reads at most ${MAX_DECODED} connections at once; one more is relayed, not read, said unread; once one closes the next is read`, async () => {
    const sap = await fakeSap();
    const events: string[] = [];
    const hub = await started({ log: (m) => events.push(m) });
    const guis: Socket[] = [];
    for (let i = 0; i < MAX_DECODED; i++) guis.push(await logon(hub, sap.port));
    await until(() => sap.socks.length === MAX_DECODED);
    const screen = screenMsg("Synthetic Past");
    for (const s of sap.socks) s.write(screen);
    // Each gave a screen: none makes room.
    await until(() => hub.status().filter((c) => c.sessions > 0).length === MAX_DECODED);
    guis.push(await logon(hub, sap.port));
    await until(() => sap.socks.length === MAX_DECODED + 1);
    const status = hub.status();
    expect(status.filter((c) => c.decoding).length).toBe(MAX_DECODED);
    const last = status.find((c) => c.id === MAX_DECODED);
    expect(last?.decoding).toBeUndefined();
    expect(last?.unread).toBe(true);
    expect(status.filter((c) => c.unread).length).toBe(1);
    expect(events).toContain(`connection ${MAX_DECODED} not read for the status: ${MAX_DECODED} connections are read already`);
    // Relayed all the same.
    const back: Buffer[] = [];
    guis[MAX_DECODED]?.on("data", (d: Buffer) => back.push(d));
    sap.socks[MAX_DECODED]?.write(screen);
    await until(() => Buffer.concat(back).includes(screen));
    guis[0]?.destroy();
    await until(() => hub.openConnections === MAX_DECODED);
    await logon(hub, sap.port);
    await until(() => hub.openConnections === MAX_DECODED + 1);
    expect(hub.status().find((c) => c.id === MAX_DECODED + 1)?.decoding).toBeDefined();
  });

  test(`${MAX_DECODED} connections held idle do not keep the next one unread: the oldest that gave no screen makes room`, async () => {
    const sap = await fakeSap();
    const events: string[] = [];
    const hub = await started({ log: (m) => events.push(m) });
    for (let i = 0; i < MAX_DECODED; i++) await logon(hub, sap.port);
    await until(() => sap.socks.length === MAX_DECODED);
    await logon(hub, sap.port);
    await until(() => hub.openConnections === MAX_DECODED + 1);
    const status = hub.status();
    expect(status.filter((c) => c.decoding).length).toBe(MAX_DECODED);
    expect(status.find((c) => c.id === MAX_DECODED)?.decoding).toBeDefined();
    expect(status.find((c) => c.id === 0)).toMatchObject({ unread: true });
    expect(status.find((c) => c.id === 0)?.decoding).toBeUndefined();
    expect(events).toContain(`connection 0 not read for the status any more: no screen from it yet, connection ${MAX_DECODED} is read instead`);
  });

  test("a connection whose reading could not start gives its place back: it is not held nor counted", async () => {
    const sap = await fakeSap();
    const hub = await started();
    let failing = MAX_DECODED;
    hub.onChange = () => {
      if (failing > 0) {
        failing--;
        throw new Error("synthetic failure");
      }
    };
    for (let i = 0; i < MAX_DECODED; i++) await logon(hub, sap.port);
    await until(() => sap.socks.length === MAX_DECODED);
    // Relayed unread, none held by the hub.
    expect(hub.openConnections).toBe(0);
    await logon(hub, sap.port);
    await until(() => hub.openConnections === 1);
    expect(hub.status()[0]?.decoding).toBeDefined();
  });

  test("an SNC-encrypted connection is relayed, and said as not readable", async () => {
    const sap = await fakeSap();
    const hub = await started();
    const gui = await logon(hub, sap.port);
    const got: Buffer[] = [];
    gui.on("data", (d: Buffer) => got.push(d));
    await until(() => sap.socks.length === 1);
    const snc = screenMsg("Synthetic Secret");
    // The compression byte of the DIAG header (after the NI length): 2-3 is SNC.
    snc[4 + 7] = 2;
    sap.socks[0]?.write(snc);
    await until(() => Buffer.concat(got).includes(snc));
    await until(() => !!hub.status()[0]?.decoding?.snc);
    expect(hub.status()[0]?.decoding?.notes.some(([k]) => k.startsWith("encrypted message"))).toBe(true);
  });

  test("a subscriber that throws is dropped; the traffic and the others go on", async () => {
    const sap = await fakeSap();
    const hub = await started();
    const good = recorder();
    hub.subscribe({ ...good.sub, data: () => { throw new Error("reader bug"); } });
    hub.subscribe(good.sub);
    const gui = await logon(hub, sap.port);
    await until(() => sap.socks.length === 1);
    const back: Buffer[] = [];
    gui.on("data", (d: Buffer) => back.push(d));
    sap.socks[0]?.write(screenMsg("Synthetic One"));
    await until(() => Buffer.concat(back).toString("latin1").includes("Synthetic One"));
    await until(() => (good.bytes.get(0)?.length ?? 0) > 0);
    expect(hub.subscribers).toBe(1);
  });
});

describe("stopping the hub", () => {
  test("with end: the routed connections end and the readers are told", async () => {
    const sap = await fakeSap();
    const hub = new RouterHub({ port: 0, env: {} });
    await hub.listen();
    const r = recorder();
    hub.subscribe(r.sub);
    const gui = await logon(hub, sap.port);
    await until(() => sap.socks.length === 1);
    const closed = new Promise((res) => gui.once("close", res));
    await hub.close({ end: true, reason: "stopped by a test" });
    await closed;
    expect(r.got).toContain("stopped stopped by a test");
    expect(hub.isListening).toBe(false);
  });
});
