/**
 * sap_act shapes from the agent field test of 2026-12-12 (F12): a top-level "show" beside "actions" (10 calls in
 * 7 runs), and "app" with a transaction code in SAP GUI or Web GUI ({"app":"CS03"} in 8 runs; {"app":"SE38","do":"open"}).
 * Each is normalised before the guard judges it, and the guard judges the action that runs.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { transactionOf } from "../../src/guard/action.js";
import { policyFromEnv, sameTransaction } from "../../src/guard/guard.js";
import { ActionError, type Action, type Assessment, type SurfaceName } from "../../src/core/types.js";
import { createServer } from "../../src/mcp/server.js";
import { type FakeSession, FakeSurface } from "../helpers/fakes.js";

/** An okcode to ZPOST commits (a transaction that posts on its first screen); everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "okcode" && a.value === "/nZPOST" ? { risk: "commit", reason: "ZPOST posts" } : { risk: "navigate", reason: a.do });

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup(on: { surface?: SurfaceName; transaction?: string; env?: Record<string, string>; session?: Partial<FakeSession> } = {}) {
  const surface = new FakeSurface(on.surface ?? "webgui");
  surface.add({ id: "s1", system: "ABA", client: "800", transaction: on.transaction ?? "SMEN" }, { assess, ...on.session });
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...on.env }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(() => client.close());
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const assessed = () => surface.log.filter((l) => l.op === "assess").map((l) => l.action);
  return { surface, call, assessed };
}

const OK = (code: string) => ({ do: "okcode", value: `/n${code}` });

describe("transactionOf", () => {
  test("takes transaction codes, with or without /n, in any case", () => {
    for (const [app, code] of [
      ["CS03", "CS03"],
      ["se38", "SE38"],
      [" /nSM59 ", "SM59"],
      ["/NME53N", "ME53N"],
      ["F-02", "F-02"],
      ["/SCWM/MON", "/SCWM/MON"],
      ["/n/SCWM/MON", "/SCWM/MON"],
    ]) expect([app, transactionOf(app!)]).toEqual([app, code]);
  });
  test("takes nothing else: intents, surface names, other commands, words", () => {
    for (const app of ["#SalesOrder-manage", "SalesOrder-manage", "Material-display", "sapgui", "webgui", "fiori", "/oSE38", "/i", "/n", "", "S", "Display BOM", "VA03?x=1", "../VA03", "EX", "end", "ENDE", "/nex", "/nend", "/nENDE"])
      expect([app, transactionOf(app)]).toEqual([app, undefined]);
  });
});

describe("sameTransaction", () => {
  test("reads both as the transaction lists do: the (start) suffix dropped, the home screens one", () => {
    for (const [a, b] of [["VA02", "VA02 (start)"], ["smen", "SESSION_MANAGER"], ["S000", "SMEN"], ["VA03", "va03"]]) expect([a, b, sameTransaction(a, b)]).toEqual([a, b, true]);
    for (const [a, b] of [["VA02", "VA03"], ["SMEN", "VA03"], ["VA02", undefined], [undefined, undefined], ["", ""]]) expect([a, b, sameTransaction(a, b)]).toEqual([a, b, false]);
  });
});

describe('sap_act with "app" a transaction code, in SAP GUI and Web GUI', () => {
  test("alone or with do:open it runs the okcode that opens it; the guard judged that okcode (acted = judged)", async () => {
    for (const surfaceName of ["webgui", "sapgui"] as const)
      for (const args of [{ app: "CS03" }, { app: "cs03" }, { app: "CS03", do: "open" }, { app: "/nCS03", do: "open" }]) {
        const { surface, call, assessed } = await setup({ surface: surfaceName });
        const r = await call(args);
        expect([surfaceName, args, r.error]).toEqual([surfaceName, args, false]);
        expect(surface.acts()).toEqual([OK("CS03")]);
        expect(assessed()).toEqual([OK("CS03")]);
      }
  });
  test("the transaction on screen, alone: the screen, nothing runs; with do:open it starts again", async () => {
    const here = await setup({ transaction: "CS03" });
    const r = await here.call({ app: "CS03" });
    expect(r.error).toBe(false);
    expect(here.surface.acts()).toEqual([]);
    const again = await setup({ transaction: "CS03" });
    await again.call({ app: "CS03", do: "open" });
    expect(again.surface.acts()).toEqual([OK("CS03")]);
  });
  test("the screen as the guard reads it: SMEN on Easy Access (SESSION_MANAGER) and VA02 at \"VA02 (start)\" run nothing", async () => {
    // On Easy Access already, {"app":"SMEN"} sends nothing (elsewhere it is /nSMEN, which runs as /n in a transaction): the echo answers the screen.
    for (const surfaceName of ["sapgui", "webgui"] as const) {
      const home = await setup({ surface: surfaceName, transaction: "SESSION_MANAGER", env: { SAP_ALLOW_TCODES: "VA03" } });
      const r = await home.call({ app: "SMEN" });
      expect([surfaceName, r.error, r.text.includes("SAP_ALLOW_TCODES")]).toEqual([surfaceName, false, false]);
      expect(home.surface.acts()).toEqual([]);
      expect(home.assessed()).toEqual([]);
    }
    const start = await setup({ transaction: "VA02 (start)" });
    expect((await start.call({ app: "VA02" })).error).toBe(false);
    expect(start.surface.acts()).toEqual([]);
    // Another transaction from Easy Access still opens.
    const other = await setup({ surface: "sapgui", transaction: "SESSION_MANAGER" });
    await other.call({ app: "CS03" });
    expect(other.surface.acts()).toEqual([OK("CS03")]);
  });
  test("a logoff (EX, END, ENDE) is not a transaction: nothing runs, even with SAP_ALLOW_LOGOFF on", async () => {
    for (const app of ["EX", "/nex", "END", "/nend", "ENDE"]) {
      const { surface, call } = await setup({ surface: "sapgui", env: { SAP_ALLOW_LOGOFF: "on" } });
      await call({ app });
      expect([app, surface.acts()]).toEqual([app, []]);
      expect([app, surface.log.some((l) => l.op === "assess")]).toEqual([app, false]);
    }
  });
  test('"show" is dropped (the answer shows the screen); "expect" and "unseen" are told to go inside the okcode', async () => {
    const shown = await setup();
    expect((await shown.call({ app: "CS03", show: true })).error).toBe(false);
    expect(shown.surface.acts()).toEqual([OK("CS03")]);
    expect(shown.assessed()).toEqual([OK("CS03")]);
    const here = await setup({ transaction: "CS03" });
    expect((await here.call({ app: "CS03", show: true })).error).toBe(false);
    expect(here.surface.acts()).toEqual([]);
    for (const [args, said] of [
      [{ app: "CS03", expect: { popup: false } }, '"expect" with "app" goes inside the okcode that opens CS03: {"do":"okcode","value":"/nCS03","expect":...}. Nothing ran.'],
      [{ app: "CS03", do: "open", unseen: true, show: true }, '"unseen" with "app" goes inside the okcode that opens CS03: {"do":"okcode","value":"/nCS03","unseen":...}. Nothing ran.'],
    ] as const) {
      const { surface, call } = await setup();
      const r = await call(args);
      expect([args, r.error, r.text]).toEqual([args, true, said]);
      expect(surface.acts()).toEqual([]);
    }
  });
  test("writes off: an okcode the guard refuses is refused the same when sent as app, and nothing runs", async () => {
    const typed = await setup();
    const t = await typed.call(OK("ZPOST"));
    const sent = await setup();
    const s = await sent.call({ app: "ZPOST" });
    expect(t.error).toBe(true);
    expect(s.error).toBe(true);
    expect(s.text).toBe(t.text);
    expect(s.text).toContain("writes are off");
    expect(sent.surface.acts()).toEqual([]);
    expect(sent.assessed()).toEqual([OK("ZPOST")]);
  });
  test("the transaction lists judge it: blocked, or not in the allowed list, it is refused and not run", async () => {
    for (const [env, app] of [
      [{ SAP_BLOCK_TCODES: "SU01" }, "SU01"],
      [{ SAP_BLOCK_TCODES: "SU01" }, "/nsu01"],
      [{ SAP_ALLOW_TCODES: "VA03" }, "VA02"],
    ] as const) {
      const { surface, call } = await setup({ env });
      const r = await call({ app, do: "open" });
      expect([env, app, r.error]).toEqual([env, app, true]);
      expect(r.text).toContain("SU01".includes(app.replace(/^\/n/i, "").toUpperCase()) ? "SU01" : "VA02");
      expect(surface.acts()).toEqual([]);
    }
    // An allowed one runs.
    const allowed = await setup({ env: { SAP_ALLOW_TCODES: "VA03" } });
    expect((await allowed.call({ app: "VA03" })).error).toBe(false);
    expect(allowed.surface.acts()).toEqual([OK("VA03")]);
  });
  test("beside actions, a look or another action it stays an echo: nothing is opened (a parallel call must not leave the screen)", async () => {
    for (const [args, acts] of [
      [{ app: "SMEN", actions: [] }, []],
      [{ app: "SE09", actions: [OK("SE09")] }, [OK("SE09")]],
      [{ app: "VA03", actions: [{ do: "key", key: "F5" }] }, [{ do: "key", key: "F5" }]],
      [{ app: "VA03", do: "look" }, []],
      [{ app: "VA03", do: "okcode", value: "/nME51N" }, [{ app: "VA03", do: "okcode", value: "/nME51N" }]],
    ] as [Record<string, unknown>, Action[]][]) {
      const { surface, call } = await setup({ transaction: "MIGO" });
      const r = await call(args);
      expect([args, r.error, surface.acts()]).toEqual([args, false, acts]);
    }
  });
  test("with other fields and no do: one exact correction, nothing runs", async () => {
    const { surface, call } = await setup();
    const r = await call({ app: "VA03", key: "4711" });
    expect(r.error).toBe(true);
    expect(r.text).toBe('"app" opens nothing on an SAP GUI screen: open VA03 with {"do":"okcode","value":"/nVA03"} first, then send the other fields as their own action. Nothing ran.');
    expect(surface.acts()).toEqual([]);
  });
  test("not a transaction code: nothing runs (an intent in Web GUI opens nothing; open stays the launchpad's)", async () => {
    const { surface, call } = await setup();
    const r = await call({ app: "#SalesOrder-manage", do: "open" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("open works in a Fiori launchpad or Web Dynpro tab only");
    expect((await call({ app: "webgui" })).text).toBe('"webgui" is no transaction code: a transaction opens with {"do":"okcode","value":"/nVA03"}. Nothing ran.');
    expect(surface.acts()).toEqual([]);
  });
  test("in a Fiori tab a transaction code is not turned into an okcode: the launchpad opens it", async () => {
    const { surface, call } = await setup({ surface: "fiori", transaction: "Shell-home" });
    await call({ app: "CS03" });
    expect(surface.acts()).toEqual([{ do: "open", app: "CS03" }] as Action[]);
  });
});

describe('a batch step {"do":"open","app":<transaction>}', () => {
  test("in SAP GUI and Web GUI runs the okcode that opens it, judged as that okcode", async () => {
    for (const surfaceName of ["sapgui", "webgui"] as const) {
      const { surface, call, assessed } = await setup({ surface: surfaceName });
      const r = await call({ actions: [{ do: "open", app: "cs03", expect: { popup: false } }, { do: "key", key: "F5" }] });
      expect([surfaceName, r.error, r.text]).toEqual([surfaceName, false, expect.stringContaining("Ran 2 actions.")]);
      expect(surface.acts()).toEqual([OK("CS03"), { do: "key", key: "F5" }] as Action[]);
      expect(assessed()).toEqual(surface.acts());
    }
  });
  test("writes off: a step that opens a transaction that posts is refused before anything runs", async () => {
    const { surface, call, assessed } = await setup({ surface: "sapgui" });
    const r = await call({ actions: [{ do: "key", key: "F5" }, { do: "open", app: "ZPOST" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off");
    expect(surface.acts().some((a) => a.do === "okcode")).toBe(false);
    expect(assessed()).toContainEqual(OK("ZPOST"));
  });
  test("the transaction lists judge it: a blocked one is refused and nothing runs", async () => {
    const { surface, call } = await setup({ surface: "sapgui", env: { SAP_BLOCK_TCODES: "SU01" } });
    const r = await call({ actions: [{ do: "open", app: "SU01" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("SU01");
    expect(surface.acts()).toEqual([]);
  });
  test("an intent, other fields, or a Fiori tab: as sent", async () => {
    const intent = await setup();
    expect((await intent.call({ actions: [{ do: "open", app: "#SalesOrder-manage" }] })).text).toContain("open works in a Fiori launchpad or Web Dynpro tab only");
    expect(intent.surface.acts()).toEqual([]);
    const keyed = await setup();
    expect((await keyed.call({ actions: [{ do: "open", app: "VA03", key: "4711" }] })).error).toBe(true);
    expect(keyed.surface.acts()).toEqual([]);
    const fiori = await setup({ surface: "fiori", transaction: "Shell-home" });
    await fiori.call({ actions: [{ do: "open", app: "CS03" }] });
    expect(fiori.surface.acts().some((a) => a.do === "okcode")).toBe(false);
  });
});

describe('a top-level "show" beside "actions"', () => {
  test("is taken as meant: the actions run, each judged; the answer shows the screen", async () => {
    const { surface, call, assessed } = await setup();
    const steps = [{ do: "set", id: "ctxtRS38L-NAME", value: "RFC_READ_TABLE" }, { do: "key", key: "Enter" }];
    const r = await call({ actions: steps, show: true });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("Ran 2 actions.");
    expect(surface.acts()).toEqual(steps as Action[]);
    expect(assessed()).toEqual(surface.acts());
    // With a read as the last step, and with show false.
    const read = await setup();
    expect((await read.call({ actions: [OK("SE38"), { do: "look", id: "", rows: "0-40" }], show: true })).error).toBe(false);
    expect(read.surface.acts()).toEqual([OK("SE38")]);
    expect((await read.call({ actions: [{ do: "key", key: "F5" }], show: false })).error).toBe(false);
  });
  test("the guard still refuses a write in the batch: nothing after it runs", async () => {
    const { surface, call } = await setup();
    const r = await call({ actions: [{ do: "key", key: "F5" }, OK("ZPOST")], show: true });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off");
    expect(surface.acts().some((a) => a.do === "okcode")).toBe(false);
  });
  test('"unseen" beside actions is still refused: it lets a write run', async () => {
    const { surface, call } = await setup();
    const r = await call({ actions: [{ do: "key", key: "F5" }], unseen: true, show: true });
    expect(r.error).toBe(true);
    expect(r.text).toContain('"unseen" next to "actions"');
    expect(surface.acts()).toEqual([]);
  });
});

describe("a Web Dynpro application by its name in Web GUI (SAP-139)", () => {
  const OPEN = (app: string) => ({ do: "open", app });
  const ADDRESS = "/sap/bc/webdynpro/ztest/order";
  /** The okcode as SAP answers a code that is no transaction: the session stays, the status bar says so. */
  const noSuch = (status = "E: Transaction /ZTEST/ORDER does not exist"): Partial<FakeSession> => ({
    onAct: (a, s) => void (a.do === "okcode" && (s.view = `SCREEN ${s.info.transaction}\nsbar  status  ${status}`)),
  });
  test("a name that may be a transaction: the okcode; when SAP says it is none, the application by its address, judged as its own open", async () => {
    for (const args of [{ app: "/ZTEST/ORDER" }, { do: "open", app: "/ZTEST/ORDER" }]) {
      const { surface, call, assessed } = await setup({ session: noSuch() });
      const r = await call(args);
      expect([args, r.error]).toEqual([args, false]);
      expect(r.text).toStartWith('okcode /n/ZTEST/ORDER: SAP answered "Transaction /ZTEST/ORDER does not exist"; /ZTEST/ORDER is opened as a Web Dynpro application.');
      expect(surface.acts()).toEqual([OK("/ZTEST/ORDER"), OPEN(ADDRESS)] as Action[]);
      expect(assessed()).toEqual(surface.acts());
    }
  });
  test("the open that follows fails: said as failed, not as opened", async () => {
    const { surface, call } = await setup({ session: { ...noSuch(), assess: (a) => { if (a.do === "open") throw new ActionError("This Web GUI tab cannot open another tab here; nothing was opened."); return assess(a); } } });
    const r = await call({ app: "/ZTEST/ORDER" });
    expect(r.error).toBe(true);
    expect(r.text).toStartWith('okcode /n/ZTEST/ORDER: SAP answered "Transaction /ZTEST/ORDER does not exist"; opening /ZTEST/ORDER as a Web Dynpro application did not work:');
    expect(r.text).not.toContain("is opened as");
    expect(surface.acts()).toEqual([OK("/ZTEST/ORDER")] as Action[]);
  });
  test("no sign from SAP that the code is none: only the okcode, with how to open the application", async () => {
    for (const session of [{}, noSuch("E: You are not authorized to use transaction /ZTEST/ORDER"), noSuch("E: Transaction /ZTEST/OTHER does not exist")]) {
      const { surface, call } = await setup({ session });
      const r = await call({ app: "/ZTEST/ORDER" });
      expect(r.error).toBe(false);
      expect(r.text).toStartWith(`NOTE if /ZTEST/ORDER is a Web Dynpro application: {"do":"open","app":"${ADDRESS}"} opens it in a new tab.`);
      expect(surface.acts()).toEqual([OK("/ZTEST/ORDER")] as Action[]);
    }
  });
  test("an okcode that started another transaction (a report transaction, a wrapper): its answer, nothing opens", async () => {
    const { surface, call } = await setup({ session: { onAct: (a, s) => void (a.do === "okcode" && (s.info.transaction = "RFSKPL00")) } });
    const r = await call({ app: "S_ALR_87012326" });
    expect(r.error).toBe(false);
    expect(r.text).not.toContain("Web Dynpro");
    expect(surface.acts()).toEqual([OK("S_ALR_87012326")] as Action[]);
  });
  test("an okcode that failed or was not run (connection lost, a popup in front): its error, nothing opens", async () => {
    for (const why of ["connection lost to SAP", "The command field is behind a popup, so okcode /n/ZTEST/ORDER was not run. Close the popup first."]) {
      const { surface, call } = await setup({ session: { ...noSuch(), failAct: new ActionError(why) } });
      const r = await call({ app: "/ZTEST/ORDER" });
      expect([why, r.error]).toEqual([why, true]);
      expect(r.text).toContain(why);
      expect(r.text).not.toContain("Web Dynpro");
      expect(surface.acts()).toEqual([OK("/ZTEST/ORDER")] as Action[]);
    }
  });
  test("a refused okcode after a wait in the session's queue: the refusal, nothing opens", async () => {
    // Refused in the session's turn (a transaction that posts on its first screen), so the answer begins with the wait.
    const posts = (a: Action): Assessment => (a.do === "okcode" ? { risk: "commit", reason: "/ZTEST/ORDER posts" } : { risk: "navigate", reason: a.do });
    const { surface, call } = await setup({ session: { ...noSuch(), actMs: 400, assess: posts } });
    // The app's call reads the session after the first Enter; the second Enter, sent meanwhile, runs before its okcode.
    const later = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    const [, r] = await Promise.all([call({ do: "key", key: "Enter" }), later(20).then(() => call({ app: "/ZTEST/ORDER" })), later(60).then(() => call({ do: "key", key: "Enter" }))]);
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/^\(This call waited[^\n]*\n+Refused: /);
    expect(r.text).not.toContain("Web Dynpro");
    expect(surface.acts()).toEqual([{ do: "key", key: "Enter" }, { do: "key", key: "Enter" }] as Action[]);
  });
  test("a transaction of that shape: opened, nothing else runs; SAP GUI never goes on", async () => {
    const tx = new FakeSurface("webgui");
    tx.add({ id: "s1", system: "ABA", client: "800", transaction: "SMEN" }, { onAct: (a, s) => void (a.do === "okcode" && (s.info.transaction = String(a.value).slice(2))) });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [tx], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    closers.push(() => client.close());
    await client.callTool({ name: "sap_act", arguments: { app: "/ZTEST/TCODE" } });
    expect(tx.acts()).toEqual([OK("/ZTEST/TCODE")] as Action[]);
    const gui = await setup({ surface: "sapgui", session: noSuch() });
    await gui.call({ app: "/ZTEST/ORDER" });
    expect(gui.surface.acts()).toEqual([OK("/ZTEST/ORDER")] as Action[]);
  });
  test("a name no transaction can have, the app's address, or a name with its configuration: the application at once; beside actions it opens nothing", async () => {
    for (const app of ["/ZTEST/ORDER_OVERVIEW_WITH_ITEMS", ADDRESS]) {
      const { surface, call, assessed } = await setup();
      expect((await call({ app })).error).toBe(false);
      expect(surface.acts()).toEqual([OPEN(app)] as Action[]);
      expect(assessed()).toEqual(surface.acts());
    }
    for (const args of [{ do: "open", app: "S_ALR_87012326", config: "ZCFG" }, { app: "/ZTEST/ORDER", config: "ZCFG" }]) {
      const { surface, call, assessed } = await setup();
      const r = await call(args);
      expect([args, r.error]).toEqual([args, false]);
      expect(surface.acts()).toEqual([{ do: "open", app: args.app, config: "ZCFG" }] as Action[]);
      expect(assessed()).toEqual(surface.acts());
    }
    // In SAP GUI a configuration opens nothing: said so, nothing runs.
    const gui = await setup({ surface: "sapgui" });
    expect((await gui.call({ do: "open", app: "S_ALR_87012326", config: "ZCFG" })).error).toBe(true);
    expect(gui.surface.acts()).toEqual([]);
    const beside = await setup();
    await beside.call({ app: "/ZTEST/ORDER_OVERVIEW_WITH_ITEMS", actions: [{ do: "key", key: "Enter" }] });
    expect(beside.surface.acts()).toEqual([{ do: "key", key: "Enter" }] as Action[]);
  });
  test("the lists judge it: a blocked name is refused, as the okcode and as the application", async () => {
    for (const app of ["/ZTEST/ORDER", "/ZTEST/ORDER_OVERVIEW_WITH_ITEMS"]) {
      const { surface, call } = await setup({ env: { SAP_BLOCK_TCODES: app } });
      const r = await call({ app });
      expect([app, r.error, r.text]).toEqual([app, true, expect.stringContaining("is blocked")]);
      expect(surface.acts()).toEqual([]);
    }
    for (const args of [{ do: "open", app: "S_ALR_87012326", config: "ZCFG" }, { do: "open", app: "/sap/bc/webdynpro/sap/s_alr_87012326" }]) {
      const { surface, call } = await setup({ env: { SAP_BLOCK_TCODES: "S_ALR_87012326" } });
      const r = await call(args);
      expect([args, r.error, r.text]).toEqual([args, true, expect.stringContaining("is blocked")]);
      expect(surface.acts()).toEqual([]);
    }
  });
});
