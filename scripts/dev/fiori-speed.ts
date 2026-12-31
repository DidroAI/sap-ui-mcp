/**
 * Development only (SAP-178): the time of a Fiori sap_act call in the server, without SAP. The Fiori driver runs on
 * the contract's fake app (test/contract/methods/fiori.ts); each in-page function the driver runs takes the time it
 * takes on the lab (the costs below, from the bench of 2026-12-08 and the 0.7.5 check), and the driver's own sleeps
 * are real. The same script runs on another checkout, so that a change can be compared with the code before it:
 *
 *   bun scripts/dev/fiori-speed.ts [rounds]
 *
 * Per sap_act call: the wall time, the page reads (ui5Look), the idle waits (ui5Idle), the fixed sleeps. Synthetic.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { SessionInfo } from "../../src/core/types.js";
import { FioriDriver } from "../../src/surfaces/fiori/driver.js";
import { createServer } from "../../src/mcp/server.js";
import { surfaceOf } from "../../test/contract/contract.js";
import { FioriWorld } from "../../test/contract/methods/fiori.js";
import { ORDER_EN } from "../../test/contract/scenario.js";

/** What each in-page call costs, in ms (lab estimates; COST_* overrides). */
const COST = {
  /** A CDP round trip of any evaluate. */
  rtt: Number(process.env.COST_RTT ?? 3),
  /** ui5Look on an object page. */
  read: Number(process.env.COST_READ ?? 250),
  /** ui5Info (the launchpad's facts). */
  info: Number(process.env.COST_INFO ?? 20),
  /** ui5Idle right after an action: the ~1000 ms floor seen on the bench (47% of waits between 1000 and 1100 ms). */
  idleAfterAct: Number(process.env.COST_IDLE_ACT ?? 1012),
  /** ui5Idle on a quiet page: its first 100 ms poll. */
  idleQuiet: Number(process.env.COST_IDLE_QUIET ?? 102),
  /** ui5Settle on a page where nothing moves: its quiet time. */
  settle: Number(process.env.COST_SETTLE ?? 45),
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rounds = Number(process.argv[2] ?? 4);

async function round() {
  const world = new FioriWorld(ORDER_EN, "entry");
  const tab = world.tab();
  const page = (tab as unknown as { page: Record<string, unknown> }).page;
  const frame = (page.frames as () => { evaluate: (fn: { name: string }, arg?: unknown) => Promise<unknown> }[])()[0] as { evaluate: (fn: { name: string }, arg?: unknown) => Promise<unknown> };
  const run = frame.evaluate.bind(frame);
  const n = { reads: 0, idles: 0, sleeps: 0, sleptMs: 0 };
  let acted = false;
  let watching = false;
  frame.evaluate = async (fn: { name: string }, arg?: unknown) => {
    const a = (arg ?? {}) as Record<string, unknown>;
    await sleep(COST.rtt);
    switch (fn.name) {
      case "ui5Look":
        n.reads++;
        await sleep(COST.read);
        break;
      case "ui5Info":
        await sleep(COST.info);
        break;
      case "ui5Idle":
        if (a.quick) return "idle";
        {
          n.idles++;
          const ms = acted ? COST.idleAfterAct : COST.idleQuiet;
          acted = false;
          await sleep(ms);
          return `idle (waitForUI5, ${ms} ms)`;
        }
      case "ui5Settle":
        await sleep(COST.settle);
        return COST.settle;
      case "pageWatch":
        if (a.op === "start") watching = true;
        return watching ? `doc:${world.place}:${world.inputs.length}` : "";
    }
    return run(fn, arg);
  };
  page.waitForTimeout = async (ms: number) => {
    n.sleeps++;
    n.sleptMs += ms;
    await sleep(ms);
  };
  const locator = (frame as unknown as { locator: () => Record<string, (...a: unknown[]) => Promise<unknown>> }).locator();
  for (const k of ["fill", "press", "click"]) {
    const f = locator[k] as (...a: unknown[]) => Promise<unknown>;
    locator[k] = async (...args: unknown[]) => {
      acted = true;
      return f(...args);
    };
  }
  const keyboard = page.keyboard as { press: (k: string) => Promise<void> };
  const press = keyboard.press;
  keyboard.press = async (k: string) => {
    acted = true;
    return press(k);
  };
  const info: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1" };
  const driver = new FioriDriver(tab, info, 1, { recordReplay: true, idleTimeoutMs: 2000 });
  await driver.refresh();
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", { driver, sent: () => world.inputs, close: async () => {} })], pollMs: 5 });
  const client = new Client({ name: "t", version: "0" });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(x), client.connect(y)]);
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  await call("sap_look");
  // The model thinks between calls: the page is quiet, and the last idle wait is long over.
  const out: { ms: number; reads: number; idles: number; sleeps: number; sleptMs: number }[] = [];
  for (const args of [{ do: "set", id: "order", value: "4711" }, { do: "key", key: "Enter" }]) {
    await sleep(900);
    const before = { ...n };
    const t0 = Date.now();
    await call("sap_act", args);
    out.push({ ms: Date.now() - t0, reads: n.reads - before.reads, idles: n.idles - before.idles, sleeps: n.sleeps - before.sleeps, sleptMs: n.sleptMs - before.sleptMs });
  }
  return out;
}

const all: Awaited<ReturnType<typeof round>> = [];
for (let i = 0; i < rounds; i++) all.push(...(await round()));
const mean = (k: keyof (typeof all)[number]) => Math.round(all.reduce((s, x) => s + x[k], 0) / all.length);
console.log(JSON.stringify({ calls: all.length, cost: COST, perCall: { ms: mean("ms"), reads: mean("reads"), idles: mean("idles"), sleeps: mean("sleeps"), sleptMs: mean("sleptMs") } }));
process.exit(0);
