/**
 * sap_act with "app": what the server does with an app beside a look, actions or nothing. Each surface is a fake
 * (test/helpers/fakes.ts) behind the real server and its guard.
 * - From the bench of 2026-12-06: "app" on a look or alone opens the app (INV-01, MD-03: {app, look} answered the Home
 *   page).
 * - From the field test of 2026-12-13: {"app":"MMBE"} on a launchpad was told an app opens with an intent;
 *   {"app":<a task id>} on Web GUI was told the same.
 * - From the field test of 2026-12-12 (F15): an "app" sent with a look was dropped without a word.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import type { Action, Assessment, SessionInfo } from "../../../src/core/types.js";
import { createServer } from "../../../src/mcp/server.js";
import { FakeSurface } from "../../helpers/fakes.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

describe('sap_act with "app": the app is opened', () => {
  /** Save (key 11) commits; everything else navigates. */
  const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

  async function setup(on: { surface?: "fiori" | "webgui" | "webdynpro"; transaction?: string } = {}) {
    const surface = new FakeSurface(on.surface ?? "fiori");
    surface.add({ id: "chrome:1", system: "S4D", transaction: on.transaction ?? "Shell-home" }, { assess });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { surface, call };
  }

  const OPEN = { do: "open", app: "#Material-displayStockOverview" };
  test("alone, or with a look, it opens the app instead of answering the screen it is on", async () => {
    for (const args of [{ app: OPEN.app }, { app: OPEN.app, do: "look" }, { app: OPEN.app, actions: [{ do: "look" }] }, { ...OPEN, actions: [{ do: "look" }] }]) {
      const { surface, call } = await setup();
      const r = await call(args);
      expect([args, r.error, r.text]).toEqual([args, false, expect.not.stringContaining("No action to run")]);
      expect(surface.acts()).toEqual([OPEN]);
    }
  });
  test("with a look of a control, the read comes after the open", async () => {
    const { surface, call } = await setup();
    const r = await call({ app: OPEN.app, do: "look", id: "Table", rows: "0-5" });
    expect(r.error).toBe(false);
    expect(surface.acts()).toEqual([OPEN]);
    expect(r.text).toContain("ONE Table rows 0-5");
  });
  test("with actions, or with another action, it opens the app and then runs them in one call", async () => {
    const { surface, call } = await setup();
    const set = { do: "set", id: "MaterialInput", value: "RM128" };
    expect((await call({ app: OPEN.app, actions: [set, { do: "key", key: "Enter" }] })).text).toStartWith("Ran 3 actions.");
    expect(surface.acts()).toEqual([OPEN, set, { do: "key", key: "Enter" }]);
    const again = await setup();
    await again.call({ app: OPEN.app, ...set });
    expect(again.surface.acts()).toEqual([OPEN, set]);
    // A first step that already opens the app is not doubled.
    const once = await setup();
    await once.call({ app: OPEN.app, actions: [OPEN, set] });
    expect(once.surface.acts()).toEqual([OPEN, set]);
  });
  test("the guard still judges every step: with writes off a Save after the open is refused and not run", async () => {
    for (const args of [{ app: OPEN.app, actions: [{ do: "key", key: "Save" }] }, { app: OPEN.app, do: "key", key: "Save" }]) {
      const { surface, call } = await setup();
      const r = await call(args);
      expect(r.error).toBe(true);
      expect(r.text).toContain("writes are off");
      expect(surface.acts()).toEqual([OPEN]);
      expect(surface.log.filter((l) => l.op === "assess").map((l) => l.action)).toEqual([OPEN, { do: "key", key: 11 }]);
    }
  });
  test("in Web GUI, an echoed transaction opens nothing: the actions run, a look reads", async () => {
    for (const [args, acts] of [
      [{ app: "SMEN", actions: [{ do: "key", key: "F5" }] }, [{ do: "key", key: "F5" }]],
      [{ app: "SMEN", do: "okcode", value: "/nME51N" }, [{ app: "SMEN", do: "okcode", value: "/nME51N" }]], // "app" beside one action: as before, the driver reads no app from it
      [{ app: "VA03", do: "look" }, []],
      [{ app: OPEN.app, actions: [{ do: "key", key: "F5" }] }, [{ do: "key", key: "F5" }]],
    ] as [Record<string, unknown>, Action[]][]) {
      const { surface, call } = await setup({ surface: "webgui", transaction: "SMEN" });
      const r = await call(args);
      expect([args, r.error, surface.acts()]).toEqual([args, false, acts]);
    }
  });
  test("the app on screen is not opened again, whatever page of it shows: an echo of it leaves no object page", async () => {
    for (const [args, acts] of [
      [{ app: OPEN.app }, []],
      [{ app: OPEN.app, do: "look" }, []],
      [{ app: OPEN.app.slice(1), actions: [{ do: "key", key: "Enter" }] }, [{ do: "key", key: "Enter" }]],
      // An open the agent sends itself still runs (back to the app's first page).
      [OPEN, [OPEN]],
    ] as [Record<string, unknown>, Action[]][]) {
      const { surface, call } = await setup({ transaction: OPEN.app.slice(1) });
      const r = await call(args);
      expect([args, r.error, surface.acts()]).toEqual([args, false, acts]);
    }
  });
  test("in a Web Dynpro tab, another app beside actions is opened first; the app on screen is not", async () => {
    const other = await setup({ surface: "webdynpro", transaction: "/SCMTMS/FRE_ORDER" });
    await other.call({ app: "/SCMTMS/TOR_OVERVIEW", actions: [{ do: "key", key: "Enter" }] });
    expect(other.surface.acts()).toEqual([{ do: "open", app: "/SCMTMS/TOR_OVERVIEW" }, { do: "key", key: "Enter" }]);
    const same = await setup({ surface: "webdynpro", transaction: "/SCMTMS/FRE_ORDER" });
    await same.call({ app: "/scmtms/fre_order", actions: [{ do: "key", key: "Enter" }] });
    expect(same.surface.acts()).toEqual([{ do: "key", key: "Enter" }]);
  });
  test('an action without "do" is answered with an example, not the list of verbs', async () => {
    const { call } = await setup();
    const r = await call({ id: "X", value: "1" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('An action needs "do", e.g. {"do":"set"');
    expect(r.text).not.toContain("tree, grid, toolbar");
  });
});

describe('sap_act with "app" alone that the surface does not open as written', () => {
  async function setup(surfaceName: "fiori" | "webgui", transaction: string, gui?: string) {
    const surface = new FakeSurface(surfaceName);
    surface.add({ id: "s1", system: "ABA", client: "800", transaction, ...(gui ? { gui } : {}) });
    const { server } = createServer({ policy: off, surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { surface, call, close: () => client.close() };
  }
  test('a transaction code in a Fiori tab: opened (the launchpad finds what starts it), not "an action needs do"', async () => {
    const { surface, call, close } = await setup("fiori", "Shell-home");
    try {
      const r = await call({ app: "MMBE" });
      expect([r.error, r.text]).toEqual([false, expect.not.stringContaining('An action needs "do"')]);
      expect(surface.acts()).toEqual([{ do: "open", app: "MMBE" }] as Action[]);
    } finally {
      await close();
    }
  });
  test("the transaction the launchpad's Web GUI runs already: not opened again", async () => {
    const { surface, call, close } = await setup("fiori", "Shell-startGUI", "MMBE");
    try {
      await call({ app: "MMBE" });
      expect(surface.acts()).toEqual([]);
    } finally {
      await close();
    }
  });
  test("a transaction code beside actions or a look is an echo: the Web GUI transaction moved on to is not left", async () => {
    const { surface, call, close } = await setup("fiori", "Shell-startGUI", "MB1B");
    try {
      await call({ app: "MMBE", actions: [{ do: "look" }] });
      await call({ app: "MMBE", do: "look" });
      expect(surface.acts().filter((x) => x.do === "open")).toEqual([]);
      await call({ app: "MMBE", do: "open" });
      expect(surface.acts().filter((x) => x.do === "open")).toEqual([{ do: "open", app: "MMBE" }] as Action[]);
    } finally {
      await close();
    }
  });
  test("a title in a Fiori tab, without do: as before (nothing opened by a guess)", async () => {
    const { surface, call, close } = await setup("fiori", "Shell-home");
    try {
      expect((await call({ app: "Stock" })).text).toContain('An action needs "do"');
      expect(surface.acts()).toEqual([]);
    } finally {
      await close();
    }
  });
  test("no transaction code in Web GUI (a task's id): said so, with what opens one; nothing runs", async () => {
    const { surface, call, close } = await setup("webgui", "SMEN");
    try {
      const r = await call({ app: "EX-B-po-1.ecc.webgui" });
      expect(r).toEqual({ error: true, text: '"EX-B-po-1.ecc.webgui" is no transaction code: a transaction opens with {"do":"okcode","value":"/nVA03"}. Nothing ran.' });
      expect(r.text).not.toContain("#SalesOrder-manage");
      expect(surface.acts()).toEqual([]);
    } finally {
      await close();
    }
  });
});

describe('F15: sap_act with "app"', () => {
  const assess = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });
  async function setup(surface: "fiori" | "webdynpro" | "webgui" | "sapgui", transaction: string, more: Partial<SessionInfo> = {}) {
    const s = new FakeSurface(surface);
    s.add({ id: "chrome:1", system: "S4D", transaction, ...more }, { assess });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [s], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { s, call };
  }
  test("a Web Dynpro address with a look, in a launchpad tab: opened, then the screen", async () => {
    const app = "https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100";
    const { s, call } = await setup("fiori", "Shell-home");
    const r = await call({ app, do: "look" });
    expect(r.error).toBe(false);
    expect(s.acts()).toEqual([{ do: "open", app }]);
    expect(r.text).not.toContain("was not opened");
  });
  test("an app nothing opens beside a look or actions is said, not dropped in silence", async () => {
    const { s, call } = await setup("fiori", "Shell-home");
    const r = await call({ app: "Test Orders", do: "look" });
    expect(r.text).toStartWith('NOTE "app" "Test Orders" was not opened here: to open it, send {"do":"open","app":"Test Orders"} alone.');
    expect(s.acts()).toEqual([]);
    // The app on screen is no news.
    const same = await setup("webgui", "VA02");
    expect((await same.call({ app: "VA02", actions: [{ do: "key", key: "Enter" }] })).text).not.toContain("was not opened");
  });
  test("on an SAP GUI screen an app beside other fields stays a silent echo: open there would leave the transaction, or is refused", async () => {
    for (const surface of ["sapgui", "webgui"] as const) {
      // A transaction beside actions while in MIGO (the parallel {"app":"SMEN","actions":[]}): MIGO is not left, and not advised.
      const migo = await setup(surface, "MIGO");
      const r = await migo.call({ app: "SMEN", actions: [{ do: "key", key: "Enter" }] });
      expect([surface, r.text]).toEqual([surface, expect.not.stringContaining("was not opened")]);
      expect(migo.s.acts()).toEqual([{ do: "key", key: "Enter" }]);
      // A name that is no transaction, with a look: no advice to open what open would refuse.
      const named = await setup(surface, "MIGO");
      const r2 = await named.call({ app: "Goods Movement", do: "look" });
      expect([surface, r2.error, r2.text]).toEqual([surface, false, expect.not.stringContaining("was not opened")]);
      expect(named.s.acts()).toEqual([]);
    }
  });
  test("a Web Dynpro address of the app on screen, beside a look or actions, is not opened again, and is no news", async () => {
    const address = "/sap/bc/webdynpro/zns/ztest_order";
    const cases = [await setup("fiori", "Shell-startWDA", { wda: "/ZNS/ZTEST_ORDER" }), await setup("webdynpro", "/ZNS/ZTEST_ORDER")];
    for (const { s, call } of cases) {
      const r = await call({ app: address, actions: [{ do: "key", key: "Enter" }] });
      expect(r.text).not.toContain("was not opened");
      const r2 = await call({ app: address, do: "look" });
      expect(r2.text).not.toContain("was not opened");
      expect(s.acts()).toEqual([{ do: "key", key: "Enter" }]);
    }
  });
});
