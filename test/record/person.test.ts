/**
 * Recording a person (Web GUI): the parser of Web GUI's requests, the watch
 * that turns them into observed steps, the recorder's file, replay, the
 * ledger and the controls (sap_record watch, record start --person).
 * Every request body and screen here is synthetic: no capture of a system.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type AgentContext, agentCommand } from "../../src/cli/agent.js";
import { type Daemon, startDaemon } from "../../src/cli/daemon.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment, Driver, ObservedStep, SessionInfo, Surface } from "../../src/core/types.js";
import { Ledger, type LedgerEntry } from "../../src/act/ledger.js";
import { FORMAT, parseTest, type Proposal, type SapTest } from "../../src/view/format.js";
import { Recorder, recorderOptionsFromEnv, rowLabel, secretField } from "../../src/record/recorder.js";
import type { ParsedScreen } from "../../src/view/screen.js";
import { hideSecrets, junit, replay, replayAll, resultText } from "../../src/record/replay.js";
import { exportSapTs, exportTest, TARGET_NAMES } from "../../src/record/export/index.js";
import { SessionQueue } from "../../src/core/queue.js";
import { normalizeAction } from "../../src/guard/action.js";
import { createServer } from "../../src/mcp/server.js";
import { filledFields, parseBatch, PersonWatch, type Post, postsOf } from "../../src/surfaces/webgui/observe.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

const body = (...posts: Post[]) => JSON.stringify(posts);
const enter: Post = { post: "vkey/0/ses[0]" };
const screen: Post = { get: "state/ur" };
const actions = (posts: Post[], checked?: (id: string) => boolean | undefined) => parseBatch(posts, checked).actions.map((x) => ("action" in x ? x.action : x));

describe("Web GUI requests as actions", () => {
  test("a command: its own Enter is part of it", () => {
    const seen = parseBatch([{ content: "/nZA03", post: "okcode/ses[0]" }, { post: "focus/wnd[0]/usr/ctxtZORD-VBELN", logic: "ignore" }, enter, screen]);
    expect(seen.actions).toEqual([{ action: { do: "okcode", value: "/nZA03" } }]);
    expect(seen.okcode).toBe(true);
  });
  test("a value, then Enter", () => {
    const posts: Post[] = [
      { post: "action/304/wnd[0]/usr/ctxtZORD-VBELN", content: "position=4", logic: "ignore" },
      { post: "focus/wnd[0]/usr/ctxtZORD-VBELN", logic: "ignore" },
      { content: "4711", post: "value/wnd[0]/usr/ctxtZORD-VBELN" },
      enter,
      screen,
    ];
    expect(actions(posts)).toEqual([{ do: "set", id: "wnd[0]/usr/ctxtZORD-VBELN", value: "4711" }, { do: "key", key: 0 }]);
    expect(parseBatch(posts).posted).toEqual(["wnd[0]/usr/ctxtZORD-VBELN"]);
  });
  test("a value sent twice (on leaving the field, then with the step) is one step with the last value", () => {
    const posts: Post[] = [{ post: "value/wnd[0]/usr/ctxtZT-TAB", content: "ZT0", logic: "ignore" }, { content: "ZT01", post: "value/wnd[0]/usr/ctxtZT-TAB" }, enter, screen];
    expect(actions(posts)).toEqual([{ do: "set", id: "wnd[0]/usr/ctxtZT-TAB", value: "ZT01" }, { do: "key", key: 0 }]);
  });
  test("buttons, tabs, radio buttons, keys", () => {
    expect(actions([{ post: "action/3/wnd[0]/tbar[1]/btn[17]" }, screen])).toEqual([{ do: "press", id: "wnd[0]/tbar[1]/btn[17]" }]);
    expect(actions([{ content: "firstvisibleindex=0", post: "action/4/wnd[0]/usr/tabsTS/tabpT\\02" }, screen])).toEqual([{ do: "select", id: "wnd[0]/usr/tabsTS/tabpT\\02" }]);
    // A radio button is sent ahead, marked "ignore": still the person's choice.
    expect(actions([{ post: "action/4/wnd[0]/usr/radZSEL-ALL", logic: "ignore" }])).toEqual([{ do: "select", id: "wnd[0]/usr/radZSEL-ALL" }]);
    expect(actions([{ post: "vkey/3/wnd[0]" }, screen])).toEqual([{ do: "key", key: 3 }]);
    expect(actions([{ post: "focus/wnd[1]", logic: "ignore" }, { post: "vkey/12/wnd[1]" }, screen])).toEqual([{ do: "key", key: 12 }]);
  });
  test("a checkbox: Web GUI sends only the click, the new state comes from the screen before", () => {
    const click: Post = { post: "action/7/wnd[0]/usr/chkZSEL-NORM" };
    expect(actions([click, enter, screen], () => true)).toEqual([{ do: "check", id: "wnd[0]/usr/chkZSEL-NORM", value: false }, { do: "key", key: 0 }]);
    expect(actions([click, screen], () => false)).toEqual([{ do: "check", id: "wnd[0]/usr/chkZSEL-NORM", value: true }]);
    // Clicked twice: back where it was.
    expect(actions([click, click, screen], () => false).map((a) => (a as Action).value)).toEqual([true, false]);
  });
  test("a dropdown sends its key", () => {
    expect(actions([{ content: "2", post: "value/wnd[0]/usr/tabsT/tabpD/ssubM:ZPROG:1105/cmbZDEF-DATFM" }, enter, screen])).toEqual([
      { do: "combo", id: "wnd[0]/usr/tabsT/tabpD/ssubM:ZPROG:1105/cmbZDEF-DATFM", key: "2" },
      { do: "key", key: 0 },
    ]);
  });
  test("F4 on the field with the focus; Escape in the value help is Cancel", () => {
    expect(actions([{ post: "focus/wnd[0]/usr/ctxtZORD-VBELN", logic: "ignore" }, { post: "vkey/4/wnd[0]" }, screen])).toEqual([{ do: "f4", id: "wnd[0]/usr/ctxtZORD-VBELN" }]);
    expect(actions([{ post: "focus/wnd[1]/shell/critcol/crit1800", logic: "ignore" }, { post: "action/11/wnd[1]/shell" }, screen])).toEqual([{ do: "key", key: 12 }]);
  });
  test("tree nodes, a grid's toolbar, a table control's row", () => {
    const tree = "wnd[0]/usr/cntlIMAGE/shellcont/shell/shellcont[0]/shell";
    const select: Post = { post: `action/41/${tree}`, content: "type=node&node_key=0000000005" };
    expect(actions([select, select, { post: `action/2/${tree}`, content: "type=OnNodeDoubleClick&node_key=0000000005" }, screen])).toEqual([
      { do: "tree", id: tree, node: "0000000005", how: "select" },
      { do: "tree", id: tree, node: "0000000005", how: "double" },
    ]);
    expect(actions([{ post: "focus/wnd[0]/usr/cntlGRID/shellcont/shell", logic: "ignore" }, { post: "action/3/wnd[0]/usr/cntlGRID/shellcont/shell/tbar/btn&SORT_ASC" }, screen])).toEqual([
      { do: "toolbar", id: "wnd[0]/usr/cntlGRID/shellcont/shell", button: "&SORT_ASC" },
    ]);
    expect(actions([{ post: "action/47/wnd[0]/usr/tblZPROGTC", content: "rows=2" }, screen])).toEqual([{ do: "select", id: "wnd[0]/usr/tblZPROGTC", row: 2 }]);
  });
  test("noise is dropped; what maps to no action is said, without its content", () => {
    const grid = "wnd[0]/usr/cntlGRID/shellcont/shell";
    const posts: Post[] = [
      { post: `action/53/${grid}`, content: "row_index=1&column_index=12" },
      { post: `action/48/${grid}`, content: "cells=%3B" },
      { post: `typeahead/${grid}` },
      { post: `action/12/${grid}`, content: "" },
      { get: `state/ur/${grid}/mnu`, logic: "inverse" },
      screen,
    ];
    expect(actions(posts)).toEqual([{ unmapped: `action/12/${grid}` }]);
  });
  test("a password field is flagged", () => {
    const seen = parseBatch([{ content: "not-a-real-one", post: "value/wnd[1]/usr/pwdZPW-NEW" }, enter, screen]);
    expect(seen.actions[0]).toEqual({ action: { do: "set", id: "wnd[1]/usr/pwdZPW-NEW", value: "not-a-real-one" }, password: true });
  });
  test("bodies that are not Web GUI lists are not read", () => {
    expect(postsOf("")).toBeUndefined();
    expect(postsOf("sap-user=x")).toBeUndefined();
    expect(postsOf('{"post":"okcode/ses[0]"}')).toBeUndefined();
    expect(postsOf(body(enter))).toEqual([enter]);
  });
  test("the fields SAP may have filled in: editable, with a value, on the top window, never a password", () => {
    const view = [
      "TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 100  SYSTEM ABA (800)",
      'WINDOW wnd[0]  "Display Order: Initial Screen"',
      'wnd[0]/usr/ctxtZORD-VBELN  field  Order = "5000"  (edit)',
      'wnd[0]/usr/txtZORD-REF  field  Reference = ""  (edit)',
      'wnd[0]/usr/txtZORD-NAME  field  Name = "Fixed"  (read-only)',
      'wnd[0]/usr/pwdZORD-PIN  field  PIN = "***"  (edit)',
    ].join("\n");
    expect(filledFields(view)).toEqual([{ id: "wnd[0]/usr/ctxtZORD-VBELN", value: "5000" }]);
    expect(filledFields(`${view}\nWINDOW wnd[1]  "Popup"\nwnd[1]/usr/txtZP-X  field  X = "1"  (edit)`)).toEqual([{ id: "wnd[1]/usr/txtZP-X", value: "1" }]);
  });
});

/** A FakeSap a "person" works in: each request the page would send, and the change it makes in SAP. */
function personSap() {
  const sap = new FakeSap();
  const base = sap.driver();
  // SAP's own change, not through the driver a ledger may watch: the person's hands are not the server's.
  const act = base.act.bind(base);
  let send: ((body: string) => void) | undefined;
  let busy: () => boolean = () => false;
  /** Steps the recorder is still taking. A person does not act again within the milliseconds that takes; the fake waits. */
  let taking = 0;
  const taken = async () => {
    await new Promise((r) => setTimeout(r, 40));
    for (let i = 0; taking && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
  };
  const rate = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });
  const driver: Driver = Object.assign(base, {
    async watchPerson(b: () => boolean, on: (s: ObservedStep) => void | Promise<void>) {
      busy = b;
      const w = new PersonWatch(
        {
          look: async () => sap.view(),
          settle: async () => {},
          requests: (cb) => {
            send = cb;
            return () => (send = undefined);
          },
          rate,
          now: () => new Date("2026-01-02T03:04:05Z"),
        },
        b,
        async (s) => {
          taking++;
          try {
            await on(s);
          } finally {
            taking--;
          }
        },
      );
      await w.start();
      return w;
    },
  });
  /** The person does `effect` in SAP, and the page sends `posts`. */
  const person = async (posts: Post[], ...effect: Action[]) => {
    for (const a of effect) await act(a);
    send?.(body(...posts));
    await taken();
  };
  sap.driver = () => driver;
  /** The page sends a request with no body (the extension keeps back one that carries a password). */
  const noBody = async () => {
    send?.("");
    await taken();
  };
  return { sap, driver, person, noBody, isBusy: () => busy() };
}

async function recorderIn() {
  const dir = await tmp("saprec-person-");
  const recorder = new Recorder({ dir, auto: false, by: "test", now: () => new Date("2026-01-02T03:04:05Z"), pollMs: 5 });
  const read = async (name: string) => readFile(join(dir, name), "utf8");
  return { dir, recorder, read };
}

/** ZA03 by hand: the command, the order typed and Enter, a tab, Back. */
async function displayByHand(person: ReturnType<typeof personSap>["person"]) {
  await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
  await person([{ content: "5000", post: "value/wnd[0]/usr/ctxtZORD-VBELN" }, enter, screen], { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { do: "key", key: 0 });
  await person([{ content: "firstvisibleindex=0", post: "action/4/wnd[0]/usr/tabsTS/tabpT\\02" }, screen], { do: "select", id: "wnd[0]/usr/tabsTS/tabpT\\02" });
}

describe("a person recording", () => {
  test("a surface that cannot be watched is named in the refusal, Web Dynpro too", async () => {
    const { recorder } = await recorderIn();
    const sap = new FakeSap();
    const driver = sap.driver();
    await expect(recorder.watch(driver, { ...sap.info, surface: "webdynpro" }, "wd", { busy: () => false })).rejects.toThrow("this session is Web Dynpro.");
    const { panelRecorder } = await import("../../src/mcp/record-panel.js");
    const start = panelRecorder({ target: async () => ({ ...sap.info, surface: "webdynpro" }) }, recorder, {} as never);
    await expect(start({ action: "start", session: "chrome:T1" } as never)).rejects.toThrow("This tab is Web Dynpro.");
  });

  test("each round trip becomes steps: the values sent, then what triggered it; the file says a person did them", async () => {
    const { recorder, read } = await recorderIn();
    const { sap, driver, person } = personSap();
    const said = await recorder.watch(driver, sap.info, "za03 by hand", { busy: () => false });
    expect(said).toContain("Recording a person");
    await displayByHand(person);
    const { test: t } = await recorder.stop();
    expect(t.recorded.actor).toBe("person");
    expect(t.steps.map((s) => s.action)).toEqual([
      { do: "okcode", value: "/nZA03" },
      { do: "set", id: "wnd[0]/usr/ctxtZORD-VBELN", value: "5000" },
      { do: "key", key: 0 },
      { do: "select", id: "wnd[0]/usr/tabsTS/tabpT\\02" },
    ]);
    expect(t.steps.every((s) => s.observed === true)).toBe(true);
    // The value typed before the key sent nothing of its own: no time, and it stays on its screen.
    expect(t.steps[1]?.ms).toBeUndefined();
    expect(t.steps[1]?.after?.screen).toBe("100");
    expect(t.steps[2]?.after).toMatchObject({ transaction: "ZA03", screen: "300" });
    expect(t.steps[3]?.target?.label).toBe("Items");
    expect(parseTest(await read("za03-by-hand.saptest.json")).steps).toHaveLength(4);
  });

  test("a value SAP filled in on a transaction's first screen, left as it was, is set again at replay", async () => {
    const { recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    await recorder.watch(driver, sap.info, "prefilled", { busy: () => false });
    // SAP fills in the order from its memory (in the fake: a set that sends nothing).
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" }, { do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await person([{ post: "focus/wnd[0]/usr/ctxtZORD-VBELN", logic: "ignore" }, enter, screen], { do: "key", key: 0 });
    const { test: t } = await recorder.stop();
    const pre = t.steps.filter((s) => s.prefilled);
    expect(pre.map((s) => s.action)).toEqual([{ do: "set", id: "wnd[0]/usr/ctxtZORD-VBELN", value: "5000" }]);
    // Right before the Enter it belongs to.
    expect(t.steps.at(-1)?.action).toEqual({ do: "key", key: 0 });
    expect(t.steps.at(-2)?.prefilled).toBe(true);
  });

  test("the server's own steps are not recorded as the person's", async () => {
    const { recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    let busy = false;
    await recorder.watch(driver, sap.info, "mixed", { busy: () => busy });
    busy = true;
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    busy = false;
    await new Promise((r) => setTimeout(r, 150));
    await person([{ content: "5000", post: "value/wnd[0]/usr/ctxtZORD-VBELN" }, enter, screen], { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { do: "key", key: 0 });
    const { test: t } = await recorder.stop();
    expect(t.steps.map((s) => s.action?.do)).toEqual(["set", "key"]);
    // Its screen before is the one the server's step led to.
    expect(t.steps[0]?.on).toMatchObject({ transaction: "ZA03", screen: "100" });
  });

  test("a radio button sent ahead goes with the step it belongs to; one left at stop is kept", async () => {
    const { recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    await recorder.watch(driver, sap.info, "radio", { busy: () => false });
    await person([{ post: "action/4/wnd[0]/usr/radZSEL-ALL", logic: "ignore" }]);
    await person([enter, screen]);
    await person([{ post: "action/4/wnd[0]/usr/radZSEL-OPEN", logic: "ignore" }]);
    const { test: t } = await recorder.stop();
    expect(t.steps.map((s) => s.action)).toEqual([{ do: "select", id: "wnd[0]/usr/radZSEL-ALL" }, { do: "key", key: 0 }, { do: "select", id: "wnd[0]/usr/radZSEL-OPEN" }]);
  });

  test("a password is never written: the step types a variable with no value", async () => {
    const { recorder, read } = await recorderIn();
    const { sap, driver, person } = personSap();
    const secret = "Zq8-never-in-a-file";
    await recorder.watch(driver, sap.info, "pw", { busy: () => false });
    await person([{ content: secret, post: "value/wnd[0]/usr/pwdZPW-NEW" }, { content: "x", post: "value/wnd[0]/usr/txtZCFG-API_TOKEN" }, enter, screen]);
    const { test: t } = await recorder.stop();
    expect(t.steps.map((s) => s.action?.value)).toEqual(["${password}", "${secret}", undefined]);
    expect(t.variables.password).toMatchObject({ value: "", secret: true });
    expect(t.variables.secret).toMatchObject({ value: "", secret: true });
    expect(await read("pw.saptest.json")).not.toContain(secret);
  });

  test("a secret SAP repeats in its status bar is *** there too, in the file", async () => {
    const { recorder, read } = await recorderIn();
    const { sap, driver, person } = personSap();
    const token = "abc123zz";
    await recorder.watch(driver, sap.info, "token", { busy: () => false });
    // SAP answers the step with the typed value in its status bar.
    sap.status = `E: Token ${token} is not valid`;
    await person([{ content: token, post: "value/wnd[0]/usr/txtZCFG-API_TOKEN" }, enter, screen]);
    const { test: t } = await recorder.stop();
    expect(t.steps.at(-1)?.after?.status).toEqual({ type: "E", text: "Token *** is not valid" });
    expect(await read("token.saptest.json")).not.toContain(token);
  });

  test("a post sent with no body (the extension kept back a password) is a step a replay stops at, not a step lost", async () => {
    const { recorder, read } = await recorderIn();
    const { sap, driver, person, noBody } = personSap();
    await recorder.watch(driver, sap.info, "kept back", { busy: () => false });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    await noBody();
    const { test: t } = await recorder.stop();
    expect(t.steps).toHaveLength(2);
    expect(t.steps[1]).toMatchObject({ unmapped: "a step whose content was kept back (it may hold a password)", observed: true });
    expect(t.steps[1]?.action).toBeUndefined();
    expect(await read("kept-back.saptest.json")).toContain("kept back");
  });

  test("a check or capture that would hold a typed secret is refused; one without it is kept", async () => {
    const { dir, read } = await recorderIn();
    const recorder = new Recorder({ dir, auto: false, by: "test", now: () => new Date("2026-01-02T03:04:05Z"), pollMs: 5 });
    const sap = new FakeSap("webgui");
    const driver = sap.driver();
    const token = "abc123zz";
    await recorder.start(driver, sap.info, "check token");
    await recorder.act(driver, normalizeAction({ do: "set", id: "wnd[0]/usr/txtZCFG-API_TOKEN", value: token }), "navigate", async () => {
      sap.status = `E: Token ${token} is not valid`;
      return "set";
    });
    await expect(recorder.assert(driver, { check: "status" })).rejects.toThrow("holds a secret");
    await expect(recorder.assert(driver, { check: "status", contains: token })).rejects.toThrow("holds a secret");
    await expect(recorder.capture(driver, { name: "msg", from: "status" })).rejects.toThrow("holds a secret");
    expect(await recorder.assert(driver, { check: "status", contains: "is not valid" })).toContain("Check added");
    const { test: t } = await recorder.stop();
    expect(t.steps[0]?.expect).toEqual([expect.objectContaining({ check: "status", op: "contains", value: "is not valid" })]);
    expect(t.variables.msg).toBeUndefined();
    expect(await read("check-token.saptest.json")).not.toContain(token);
  });

  test("an agent's step into a secret field: the trace screen has the secret as *** and no screenshot is kept", async () => {
    const { dir, read } = await recorderIn();
    const recorder = new Recorder({ dir, auto: false, by: "test", now: () => new Date("2026-01-02T03:04:05Z"), pollMs: 5, trace: { screens: true, screenshots: true } });
    const sap = new FakeSap("webgui");
    const driver = sap.driver();
    const token = "abc123zz";
    await recorder.start(driver, sap.info, "agent token");
    await recorder.act(driver, normalizeAction({ do: "set", id: "wnd[0]/usr/txtZCFG-API_TOKEN", value: token }), "navigate", async () => {
      sap.status = `E: Token ${token} is not valid`;
      return "set";
    });
    const { test: t } = await recorder.stop();
    expect(t.steps[0]?.action?.value).toBe("${secret}");
    expect(t.steps[0]?.screen).toContain("E: Token *** is not valid");
    expect(t.steps[0]?.shot).toBeUndefined();
    expect(await read("agent-token.saptest.json")).not.toContain(token);
  });

  test("a step that may write and got a success message has left evidence; risk is advice", async () => {
    const { recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    await recorder.watch(driver, sap.info, "save by hand", { busy: () => false });
    await person([{ content: "/nZA01", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA01" });
    await person([{ content: "2200", post: "value/wnd[0]/usr/ctxtZORD-KUNNR" }, enter, screen], { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 });
    await person([{ post: "vkey/11/wnd[0]" }, screen], { do: "key", key: 11 });
    const { test: t } = await recorder.stop();
    const save = t.steps.at(-1);
    expect(save).toMatchObject({ action: { do: "key", key: 11 }, risk: "commit", wrote: "observed", observed: true });
    expect(save?.after?.status?.type).toBe("S");
    expect(t.steps.filter((s) => s.wrote)).toHaveLength(1);
  });

  test("what maps to no action is a step a replay stops at", async () => {
    const { recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    await recorder.watch(driver, sap.info, "context menu", { busy: () => false });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    await person([{ post: "action/12/wnd[0]/usr/cntlGRID/shellcont/shell", content: "" }, screen]);
    const { test: t, text } = await recorder.stop();
    expect(t.steps[1]).toMatchObject({ unmapped: "action/12/wnd[0]/usr/cntlGRID/shellcont/shell", observed: true });
    expect(t.steps[1]?.action).toBeUndefined();
    expect(text).toContain("not replayable");
    const r = await replay(new FakeSap().driver(), policyFromEnv({ SAP_WRITE: "off" }), parseTest(JSON.stringify(t)), { pollMs: 5 });
    expect(r.passed).toBe(false);
    expect(r.steps[1]?.failures.join(" ")).toContain("cannot replay");
  });

  test("a session whose driver cannot watch is refused and nothing is left on (Fiori watches: fiori-person.test.ts)", async () => {
    const { recorder } = await recorderIn();
    const sap = new FakeSap("fiori");
    await expect(recorder.watch(sap.driver(), sap.info, "x", { busy: () => false })).rejects.toThrow("this session is Fiori. Not yet supported there.");
    expect(recorder.recording).toBe(false);
    const { FioriDriver } = await import("../../src/surfaces/fiori/driver.js");
    expect(typeof FioriDriver.prototype.watchPerson).toBe("function");
  });

  test("a server that ends mid-recording closes the file marked incomplete, with every step so far", async () => {
    const { recorder, read } = await recorderIn();
    const { sap, driver, person } = personSap();
    await recorder.watch(driver, sap.info, "cut short", { busy: () => false });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    await recorder.close();
    const t = parseTest(await read("cut-short.saptest.json"));
    expect(t.recorded.incomplete).toBe(true);
    expect(t.steps).toHaveLength(1);
    expect(recorder.recording).toBe(false);
  });

  test("an agent's recording says so", async () => {
    const { recorder } = await recorderIn();
    const sap = new FakeSap();
    await recorder.start(sap.driver(), sap.info, "agent");
    expect(recorder.current?.recorded.actor).toBe("agent");
  });
  test("a watch stopped while it is still starting is not left running", async () => {
    const { recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let entered!: () => void;
    const inWatch = new Promise<void>((r) => (entered = r));
    const watchPerson = driver.watchPerson!.bind(driver);
    const slow: Driver = Object.assign(Object.create(driver) as Driver, {
      watchPerson: async (...a: Parameters<typeof watchPerson>) => {
        entered();
        await gate;
        return watchPerson(...a);
      },
    });
    const watching = recorder.watch(slow, sap.info, "slow start", { busy: () => false }).catch((e: Error) => e.message);
    await inWatch;
    const stopping = recorder.stop();
    open();
    await watching;
    const { test: t } = await stopping;
    expect(t.steps).toHaveLength(0);
    expect(recorder.watching).toBe(false);
    expect(recorder.recording).toBe(false);
    // An agent recording after it gets none of the person's clicks.
    await recorder.start(sap.driver(), sap.info, "agent after");
    await displayByHand(person);
    expect((await recorder.stop()).test.steps).toHaveLength(0);
  });

  test("a watch stopped as soon as its recording is on is not left running", async () => {
    const { recorder, read } = await recorderIn();
    const { sap, driver, person } = personSap();
    const notes: string[] = [];
    let stopping: ReturnType<Recorder["stop"]> | undefined;
    // Stopped the moment the recording says "on": watch() has not yet come back from starting it.
    recorder.onChange((n) => {
      notes.push(n.state);
      if (n.state === "on") stopping ??= recorder.stop();
    });
    const answer = await recorder.watch(driver, sap.info, "stopped early", { busy: () => false }).catch((e: Error) => e.message);
    expect(answer).toBe('The recording "stopped early" was stopped before the watch had started: nothing was recorded. Start it again.');
    const { test: t } = await stopping!;
    expect(t.steps).toHaveLength(0);
    expect(recorder.watching).toBe(false);
    expect(recorder.recording).toBe(false);
    expect(notes).toEqual(["on", "off"]);
    // The file is the stop's, as its answer says: no step in it.
    expect(parseTest(await read("stopped-early.saptest.json")).steps).toHaveLength(0);
    // An agent recording after it gets none of the person's clicks.
    await recorder.start(sap.driver(), sap.info, "agent after");
    await displayByHand(person);
    expect((await recorder.stop()).test.steps).toHaveLength(0);
  });

  test("a stop that fails while the watch starts leaves the recording on with its watch", async () => {
    const { dir, recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    const file = join(dir, "stop-fails.saptest.json");
    let stopping: Promise<string> | undefined;
    // The moment the recording says "on", its file cannot be written any more (a directory is in its place), then stop.
    recorder.onChange((n) => {
      if (n.state !== "on" || stopping) return;
      rmSync(file, { force: true });
      mkdirSync(file);
      writeFileSync(join(file, "keep"), "");
      stopping = recorder.stop().then(() => "stopped", () => "failed");
    });
    const answer = await recorder.watch(driver, sap.info, "stop fails", { busy: () => false });
    expect(await stopping).toBe("failed");
    expect(answer).toStartWith("Recording a person on");
    expect(recorder.recording).toBe(true);
    expect(recorder.watching).toBe(true);
    rmSync(file, { recursive: true, force: true });
    await displayByHand(person);
    const { test: t } = await recorder.stop();
    expect(t.steps.length).toBeGreaterThan(0);
    expect(recorder.watching).toBe(false);
    expect(recorder.recording).toBe(false);
  });

  test("a stop that fails while watchPerson starts keeps the watch it waited for", async () => {
    const { dir, recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    const file = join(dir, "slow-fails.saptest.json");
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let entered!: () => void;
    const inWatch = new Promise<void>((r) => (entered = r));
    const watchPerson = driver.watchPerson!.bind(driver);
    const slow: Driver = Object.assign(Object.create(driver) as Driver, {
      watchPerson: async (...a: Parameters<typeof watchPerson>) => {
        entered();
        await gate;
        return watchPerson(...a);
      },
    });
    const watching = recorder.watch(slow, sap.info, "slow fails", { busy: () => false });
    await inWatch;
    rmSync(file, { force: true });
    mkdirSync(file);
    writeFileSync(join(file, "keep"), "");
    const stopping = recorder.stop().then(() => "stopped", () => "failed");
    open();
    expect(await watching).toStartWith("Recording a person on");
    expect(await stopping).toBe("failed");
    expect(recorder.recording).toBe(true);
    expect(recorder.watching).toBe(true);
    rmSync(file, { recursive: true, force: true });
    await displayByHand(person);
    const { test: t } = await recorder.stop();
    expect(t.steps.length).toBeGreaterThan(0);
    expect(recorder.watching).toBe(false);
  });

  test("a recording stopped while an action runs keeps that step, and the action answers as it ran", async () => {
    const { recorder, read } = await recorderIn();
    const sap = new FakeSap();
    await recorder.start(sap.driver(), sap.info, "stop mid action");
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const action = normalizeAction({ do: "okcode", value: "/nZA03" });
    const acting = recorder.act(sap.driver(), action, "navigate", async () => {
      await gate;
      return sap.driver().act(action);
    });
    await new Promise((r) => setTimeout(r, 20));
    const stopping = recorder.stop();
    await new Promise((r) => setTimeout(r, 50));
    open();
    expect(await acting).toBe("okcode /nZA03");
    const { test: t } = await stopping;
    expect(t.steps.map((s) => s.action)).toEqual([{ do: "okcode", value: "/nZA03" }]);
    expect(parseTest(await read("stop-mid-action.saptest.json")).steps).toHaveLength(1);
  });
});

describe("replaying what a person did", () => {
  async function recorded(): Promise<SapTest> {
    const { recorder } = await recorderIn();
    const { sap, driver, person } = personSap();
    await recorder.watch(driver, sap.info, "za03", { busy: () => false });
    await displayByHand(person);
    return (await recorder.stop()).test;
  }

  test("passes with writes off on a fresh session", async () => {
    const r = await replay(new FakeSap().driver(), policyFromEnv({ SAP_WRITE: "off" }), await recorded(), { pollMs: 5 });
    expect(r.passed).toBe(true);
  });

  test("the guard decides every step live: a save a person did is refused with writes off", async () => {
    const t: SapTest = {
      format: FORMAT,
      name: "save",
      recorded: { at: "", surface: "webgui", actor: "person" },
      start: {},
      variables: {},
      steps: [
        { action: { do: "okcode", value: "/nZA01" }, observed: true },
        { action: { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, observed: true },
        { action: { do: "key", key: 0 }, observed: true },
        // Recorded as advice only: navigate. The replay asks the guard again.
        { action: { do: "key", key: 11 }, observed: true, risk: "navigate" },
      ],
    };
    const sap = new FakeSap();
    const r = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "off" }), parseTest(JSON.stringify(t)), { pollMs: 5 });
    expect(r.passed).toBe(false);
    // A save the guard knows, with writes off: PREPARED there (SAP-224), whatever the person recording's advice said.
    expect(r.steps[3]?.outcome).toBe("prepared");
    expect(r.prepared?.step).toBe(4);
    expect(sap.orders.size).toBe(1);
  });

  test("a secret is asked for: never taken from the file", async () => {
    const t: SapTest = {
      format: FORMAT,
      name: "pw",
      recorded: { at: "", surface: "webgui" },
      start: {},
      variables: { password: { value: "", secret: true } },
      steps: [{ action: { do: "okcode", value: "/nZA03" } }, { action: { do: "set", id: "ctxtZORD-VBELN", value: "${password}" } }],
    };
    const r = await replay(new FakeSap().driver(), policyFromEnv({ SAP_WRITE: "off" }), t, { pollMs: 5 });
    expect(r.aborted).toBe("no value for ${password}");
    const given = await replay(new FakeSap().driver(), policyFromEnv({ SAP_WRITE: "off" }), t, { pollMs: 5, variables: { password: "5000" } });
    expect(given.passed).toBe(true);
  });

  test("a secret given to the run is never in its answer, its JSON or its JUnit report", async () => {
    const pw = "Hunter2!x";
    const t: SapTest = {
      format: FORMAT,
      name: "pw shown",
      recorded: { at: "", surface: "webgui" },
      start: {},
      variables: { password: { value: "", secret: true } },
      steps: [{ action: { do: "okcode", value: "/nZA03" } }, { action: { do: "set", id: "ctxtZORD-VBELN", value: "${password}" } }],
    };
    const r = await replay(new FakeSap().driver(), policyFromEnv({ SAP_WRITE: "off" }), t, { pollMs: 5, variables: { password: pw } });
    expect(r.passed).toBe(true);
    for (const out of [resultText(r), junit([r]), JSON.stringify(r)]) {
      expect(out).not.toContain(pw);
      expect(out).toContain("***");
    }
    expect(resultText(r)).toContain('${password} = "***"');
  });

  test("two files that share a secret: the second types the real value, the answers show ***", async () => {
    const file = (name: string): SapTest => ({
      format: FORMAT,
      name,
      recorded: { at: "", surface: "webgui" },
      start: {},
      variables: { password: { value: "", secret: true } },
      steps: [{ action: { do: "okcode", value: "/nZA03" } }, { action: { do: "set", id: "ctxtZORD-VBELN", value: "${password}" } }],
    });
    const sap = new FakeSap();
    const rs = await replayAll(sap.driver(), policyFromEnv({ SAP_WRITE: "off" }), [file("logon"), file("va03")], { pollMs: 5, variables: { password: "5000" } });
    expect(rs.map((r) => r.passed)).toEqual([true, true]);
    expect(sap.acts.filter((a) => a.do === "set").map((a) => a.value)).toEqual(["5000", "5000"]);
    expect(rs.map((r) => r.variables.password)).toEqual(["***", "***"]);
  });

  test("a short secret is *** as a variable, but not looked for in other text (as the ledger)", async () => {
    expect(hideSecrets({ s: "ABA/800, order 80" }, ["80"])).toEqual({ s: "ABA/800, order 80" });
    expect(hideSecrets({ s: "ABA/800, order 80" }, ["800"])).toEqual({ s: "ABA/***, order 80" });
    const t: SapTest = {
      format: FORMAT,
      name: "short",
      recorded: { at: "", surface: "webgui" },
      start: {},
      variables: { password: { value: "", secret: true } },
      steps: [{ action: { do: "okcode", value: "/nZA03" } }, { action: { do: "set", id: "ctxtZORD-VBELN", value: "${password}" } }],
    };
    const r = await replay(new FakeSap().driver(), policyFromEnv({ SAP_WRITE: "off" }), t, { pollMs: 5, variables: { password: "80" } });
    expect(r.passed).toBe(true);
    expect(r.system).toBe("ABA/800");
    expect(r.variables.password).toBe("***");
  });

  test("files without the new fields still load", () => {
    const old = { format: FORMAT, name: "old", recorded: { at: "", surface: "webgui" }, start: {}, variables: { a: { value: "1" } }, steps: [{ action: { do: "key", key: 0 } }] };
    expect(parseTest(JSON.stringify(old)).recorded.actor).toBeUndefined();
  });
});

describe("exporting what a person did", () => {
  const base = (steps: SapTest["steps"], variables: SapTest["variables"] = {}): SapTest => ({ format: FORMAT, name: "by hand", recorded: { at: "", surface: "webgui", actor: "person" }, start: {}, variables, steps });

  test("a step that maps to no action is refused by every export, never skipped", () => {
    const t = base([{ action: { do: "okcode", value: "/nZA03" } }, { unmapped: "action/12/wnd[0]/usr/cntlGRID/shellcont/shell", observed: true }]);
    for (const to of TARGET_NAMES) expect(() => exportTest(t, to)).toThrow("step 2 was recorded from what Web GUI sent");
    expect(() => exportSapTs(t, { tidy: true })).toThrow("no export can write");
  });

  test("a secret is read from the environment and required, never written as its empty value", () => {
    const t = base([{ action: { do: "okcode", value: "/nZA03" } }, { action: { do: "set", id: "wnd[0]/usr/pwdZPW-NEW", value: "${password}" } }], { password: { value: "", secret: true } });
    const ts = exportTest(t, "sap-ts").text;
    expect(ts).toContain("password: process.env.SAP_VAR_PASSWORD ?? \"\",");
    expect(ts).toContain('if (!vars.password) throw new Error("Set SAP_VAR_PASSWORD: the recording never keeps a secret.");');
    expect(exportSapTs(t, { tidy: true })).toContain("if (!vars.password) throw");
    expect(exportTest(t, "playwright").text).toContain('if (!vars.password) throw new Error("Set SAP_VAR_PASSWORD');
    expect(exportTest(t, "vbs").text).toContain('If v_password = "" Then Err.Raise');
    for (const to of ["calm", "gherkin"]) expect(exportTest(t, to).text).toContain("(secret: never recorded, give it when you run the test)");
  });
});

describe("the ledger and the controls", () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
  });

  /** A surface whose one session a person works in. */
  function personSurface(): { surface: Surface; person: ReturnType<typeof personSap>["person"]; info: SessionInfo } {
    const p = personSap();
    const surface: Surface = { name: "webgui", discover: async () => [{ ...p.sap.info }], open: async () => p.driver, doctor: async () => [] };
    return { surface, person: p.person, info: p.sap.info };
  }

  test("sap_record watch records the person, in the ledger with via person and no agent; stop ends it", async () => {
    const dir = await tmp("sapperson-");
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const ledger = new Ledger(join(dir, "ledger"), "mcp", () => new Date("2026-12-06T10:00:00Z"));
    const { surface, person } = personSurface();
    const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), ledger, pollMs: 5 });
    const client = new Client({ name: "Claude Code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => ((await client.callTool({ name: "sap_record", arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? "";
    expect(await call({ op: "watch", name: "by hand" })).toContain("Recording a person");
    await displayByHand(person);
    expect(await call({ op: "stop" })).toContain("Recorded");
    const entries = (await readFile(ledger.file(), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as LedgerEntry);
    expect(entries.map((e) => e.via)).toEqual(["person", "person", "person", "person"]);
    expect(entries.every((e) => e.agent === undefined)).toBe(true);
    // Where each step was done, not where the recording started.
    expect(entries[2]?.transaction).toBe("ZA03");
  });

  /** A server with a ledger on one person's session, and an MCP client. */
  async function personServer() {
    const dir = await tmp("sapperson-");
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const ledger = new Ledger(join(dir, "ledger"), "mcp", () => new Date("2026-12-06T10:00:00Z"));
    const p = personSap();
    const surface: Surface = { name: "webgui", discover: async () => [{ ...p.sap.info }], open: async () => p.driver, doctor: async () => [] };
    const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), ledger, pollMs: 5 });
    const client = new Client({ name: "Claude Code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? "";
    const entries = async () => (await readFile(ledger.file(), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as LedgerEntry);
    return { ...p, call, entries, dir };
  }

  test("a value the agent typed, sent by Web GUI after its turn, is the agent's step, not the person's", async () => {
    const { call, person, entries, dir } = await personServer();
    expect(await call("sap_record", { op: "watch", name: "agent prepares" })).toContain("Recording a person");
    await person([{ content: "/nZA01", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA01" });
    // The agent types; Web GUI sends nothing until the next round trip.
    await call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: "2200" } });
    // The person presses Enter: the agent's value goes with it.
    await person([{ content: "2200", post: "value/wnd[0]/usr/ctxtZORD-KUNNR", logic: "ignore" }]);
    await person([{ content: "2200", post: "value/wnd[0]/usr/ctxtZORD-KUNNR" }, enter, screen], { do: "key", key: 0 });
    expect(await call("sap_record", { op: "stop" })).toContain("Recorded");
    const t = parseTest(await readFile(join(dir, "agent-prepares.saptest.json"), "utf8"));
    expect(t.steps.map((s) => [s.action?.do, s.observed === true])).toEqual([["okcode", true], ["set", false], ["key", true]]);
    expect((await entries()).filter((e) => e.via === "person").map((e) => e.action.do)).toEqual(["okcode", "key"]);
  });

  test("a step done by hand (a post kept back) is in the ledger too, with no value of its own", async () => {
    const { call, person, noBody, entries } = await personServer();
    await call("sap_record", { op: "watch", name: "kept back" });
    await person([{ content: "/nZA01", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA01" });
    await noBody();
    await call("sap_record", { op: "stop" });
    const mine = (await entries()).filter((e) => e.via === "person");
    expect(mine.map((e) => e.action.do)).toEqual(["okcode", "by hand"]);
    expect(mine[1]?.action.value).toBe("a step whose content was kept back (it may hold a password)");
  });

  test("a value the person changed after the agent typed it is the person's", async () => {
    const { call, person, dir } = await personServer();
    await call("sap_record", { op: "watch", name: "person changes" });
    await person([{ content: "/nZA01", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA01" });
    await call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: "2200" } });
    await person([{ content: "2300", post: "value/wnd[0]/usr/ctxtZORD-KUNNR" }, enter, screen], { do: "set", id: "ctxtZORD-KUNNR", value: "2300" }, { do: "key", key: 0 });
    await call("sap_record", { op: "stop" });
    const t = parseTest(await readFile(join(dir, "person-changes.saptest.json"), "utf8"));
    expect(t.steps.filter((s) => s.observed).map((s) => s.action)).toEqual([
      { do: "okcode", value: "/nZA01" },
      { do: "set", id: "wnd[0]/usr/ctxtZORD-KUNNR", value: "2300" },
      { do: "key", key: 0 },
    ]);
  });

  test("what the person does while the agent only looks is recorded", async () => {
    const { call, person, driver, entries, dir } = await personServer();
    await call("sap_record", { op: "watch", name: "look along" });
    await person([{ content: "/nZA01", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA01" });
    await person([{ content: "2200", post: "value/wnd[0]/usr/ctxtZORD-KUNNR", logic: "ignore" }], { do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    // The person presses Enter, then Save, while a sap_look and a screenshot are in the session's turn.
    const look = driver.look.bind(driver);
    const during: Post[][] = [[enter, screen], [{ post: "vkey/11/wnd[0]" }, screen]];
    const effects: Action[] = [{ do: "key", key: 0 }, { do: "key", key: 11 }];
    driver.look = async (o) => {
      const posts = during.shift();
      const effect = effects.shift();
      if (posts && effect) await person(posts, effect);
      return look(o);
    };
    await call("sap_look", {});
    await call("sap_look", {});
    driver.look = look;
    await new Promise((r) => setTimeout(r, 50));
    await call("sap_record", { op: "stop" });
    const t = parseTest(await readFile(join(dir, "look-along.saptest.json"), "utf8"));
    expect(t.steps.map((s) => s.action)).toEqual([
      { do: "okcode", value: "/nZA01" },
      { do: "set", id: "wnd[0]/usr/ctxtZORD-KUNNR", value: "2200" },
      { do: "key", key: 0 },
      { do: "key", key: 11 },
    ]);
    expect(t.steps.at(-1)?.wrote).toBe("observed");
    expect((await entries()).filter((e) => e.via === "person")).toHaveLength(4);
  });

  test("a look at one control that scrolls it is the server's own round trip, not the person's step", async () => {
    const { call, person, driver, entries, dir } = await personServer();
    await call("sap_record", { op: "watch", name: "scroll" });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    const look = driver.look.bind(driver);
    // Reading rows 40-80 scrolls the table: Web GUI sends SAP a request while the look runs.
    driver.look = async (o) => {
      if (o?.id) await person([{ post: "action/22/wnd[0]/usr/tblZTAB", content: "firstrow=40" }, screen]);
      return look(o);
    };
    await call("sap_look", { id: "wnd[0]/usr/tblZTAB", rows: "40-80" });
    driver.look = look;
    await new Promise((r) => setTimeout(r, 50));
    await call("sap_record", { op: "stop" });
    const t = parseTest(await readFile(join(dir, "scroll.saptest.json"), "utf8"));
    expect(t.steps.map((s) => s.action?.do ?? s.unmapped)).toEqual(["okcode"]);
    expect((await entries()).filter((e) => e.via === "person")).toHaveLength(1);
  });

  test("the queue tells a call that may act from one that only reads", async () => {
    const q = new SessionQueue();
    const seen: boolean[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const reading = q.run("s", "look", async () => {
      seen.push(q.acting("s"));
      await gate;
    }, { reads: true });
    // An action waiting behind the read sends nothing yet.
    const acting = q.run("s", "act", async () => {
      seen.push(q.acting("s"));
    });
    await new Promise((r) => setTimeout(r, 5));
    seen.push(q.acting("s"));
    open();
    await Promise.all([reading, acting]);
    seen.push(q.acting("s"));
    expect(seen).toEqual([false, false, true, false]);
  });

  test("record start --person through the CLI; the daemon does not exit on idle while it runs", async () => {
    const dir = tmp.sync("sapcli-person-");
    const daemons: Daemon[] = [];
    cleanups.push(async () => {
      for (const d of daemons) await d.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    });
    const { surface, person } = personSurface();
    const run = async (argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const ctx: AgentContext = {
        env: { SAP_CLI_STATE_DIR: join(dir, "state"), SAP_RECORD_DIR: join(dir, "tests"), SAP_WRITE: "off" },
        cwd: dir,
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        start: async (address, c) => {
          daemons.push(await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces: [surface], idleMs: 150 }));
        },
        startTimeoutMs: 2000,
      };
      return { code: await agentCommand(argv, ctx), out: out.join("\n"), err: err.join("\n") };
    };
    expect((await run(["record", "stop", "--person"])).code).toBe(2);
    const start = await run(["record", "start", "--person", "by hand", "--print"]);
    expect(start.code).toBe(0);
    expect(start.out).toContain("Recording a person");
    let closed = false;
    void daemons[0]!.closed.then(() => (closed = true));
    await displayByHand(person);
    await new Promise((r) => setTimeout(r, 450));
    expect(closed).toBe(false);
    const stop = await run(["record", "stop", "--print"]);
    expect(stop.out).toContain('Recorded "by hand" (4 steps)');
    // Without a recording the idle time applies again.
    await daemons[0]!.closed;
    const t = parseTest(await readFile(join(dir, "tests", "by-hand.saptest.json"), "utf8"));
    expect(t.recorded.actor).toBe("person");
  });
});

describe("a cell in an ABAP list named by the text next to it", () => {
  const cell = (id: string, label: string, value: string) => ({ id, type: "GuiTextField", rest: "", label, value, window: "wnd[0]" });
  const list = { controls: [cell("wnd[0]/usr/lbl[1,10]", "", "PASSWORD"), cell("wnd[0]/usr/lbl[20,10]", "", "CHAR"), cell("wnd[0]/usr/txt[34,10]", "", ""), cell("wnd[0]/usr/lbl[1,11]", "", "USER"), cell("wnd[0]/usr/txt[34,11]", "", "")] } as unknown as ParsedScreen;

  test("the texts left of it on its row, in order, are its label", () => {
    expect(rowLabel(list, "wnd[0]/usr/txt[34,10]")).toBe("PASSWORD CHAR");
    expect(rowLabel(list, "wnd[0]/usr/lbl[20,10]")).toBe("PASSWORD");
    expect(rowLabel(list, "wnd[0]/usr/txt[34,11]")).toBe("USER");
    expect(rowLabel(list, "wnd[0]/usr/ctxtVBAK-VBELN")).toBeUndefined();
  });

  test("a value typed next to PASSWORD in a list is a password (live: SE37's test screen)", () => {
    const two = list;
    const action = normalizeAction({ do: "set", id: "wnd[0]/usr/txt[34,10]", value: "dummy-value" });
    const control = two.controls[2];
    expect(secretField(action, control)).toBeUndefined();
    expect(secretField(action, control && { ...control, label: rowLabel(two, control.id) ?? "" })).toBe("password");
  });
});

describe("checks proposed at Stop (SAP-225)", () => {
  /** ZA01 by hand: an order saved (SAP numbers it 70001), then displayed in ZA03 with that number. */
  async function createThenDisplay(person: ReturnType<typeof personSap>["person"]) {
    await person([{ content: "/nZA01", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA01" });
    await person([{ content: "2200", post: "value/wnd[0]/usr/ctxtZORD-KUNNR" }, enter, screen], { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 });
    await person([{ post: "vkey/11/wnd[0]" }, screen], { do: "key", key: 11 });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    await person([{ content: "70001", post: "value/wnd[0]/usr/ctxtZORD-VBELN" }, enter, screen], { do: "set", id: "ctxtZORD-VBELN", value: "70001" }, { do: "key", key: 0 });
  }

  async function stopped() {
    const { recorder, read, dir } = await recorderIn();
    const p = personSap();
    p.sap.next = 70001;
    await recorder.watch(p.driver, p.sap.info, "create and display", { busy: () => false });
    await createThenDisplay(p.person);
    const r = await recorder.stop();
    return { ...r, recorder, read, dir, ...p };
  }

  test("Stop proposes a capture of the document number, the success message, the last title, transaction and fields; none is a check yet", async () => {
    const { test: t, text, read } = await stopped();
    expect(t.proposed?.map((p) => [p.step, p.capture?.var ?? p.expect?.check, p.capture?.pattern ?? p.expect?.value])).toEqual([
      [4, "order", "Order (\\d+)"],
      [4, "status", "^Order \\d+ has been saved$"],
      [7, "title", "Display Order 70001: Overview"],
      [7, "transaction", "ZA03"],
      [7, "field", "70001"],
      [7, "field", "2200"],
    ]);
    expect(t.proposed?.[0]?.value).toBe("70001");
    expect(t.steps.every((s) => !s.expect && !s.capture)).toBe(true);
    // Saved in the file, and said in the answer with how to accept them.
    expect(parseTest(await read("create-and-display.saptest.json")).proposed).toHaveLength(6);
    expect(text).toContain('1. capture ${order} from the status bar after step 4 (now "70001")');
    expect(text).toContain('{"op":"assert","accept":"all"}');
    // Proposed checks are not checks: no export shows them.
    const without = { ...t, proposed: undefined };
    for (const to of TARGET_NAMES) expect(exportTest(t, to).text).toBe(exportTest(without, to).text);
  });

  test("accepting all moves them into their steps; the values typed after the capture use ${order}; no action is added", async () => {
    const { test: t, recorder, read } = await stopped();
    const before = structuredClone(t.steps.map((s) => s.action));
    const said = await recorder.accept("create and display", "all");
    expect(said).toContain("6 checks added");
    const saved = parseTest(await read("create-and-display.saptest.json"));
    expect(saved.proposed).toBeUndefined();
    expect(saved.steps[3]?.capture).toEqual([{ var: "order", from: "status", pattern: "Order (\\d+)" }]);
    expect(saved.steps[3]?.expect).toEqual([{ check: "status", op: "matches", value: "^Order \\d+ has been saved$" }]);
    expect(saved.variables.order?.value).toBe("70001");
    expect(saved.steps[5]?.action).toEqual({ do: "set", id: "wnd[0]/usr/ctxtZORD-VBELN", value: "${order}" });
    expect(saved.steps[6]?.expect?.map((c) => [c.check, c.value])).toEqual([
      ["title", "Display Order ${order}: Overview"],
      ["transaction", "ZA03"],
      ["field", "${order}"],
      ["field", "2200"],
    ]);
    expect(saved.steps[6]?.expect?.[2]).toMatchObject({ id: "wnd[0]/usr/subHEAD:SAPMZA03:0301/ctxtZORD-VBELN", label: "Order" });
    // No action was added; the only change is the number typed after the save, now ${order}.
    expect(saved.steps.map((s) => s.action)).toEqual(before.map((a, i) => (i === 5 ? { ...a, value: "${order}" } : a)));
    // Accepted checks are in every export.
    expect(exportSapTs(saved)).toContain("has been saved");
    expect(exportTest(saved, "calm").text).toContain("Display Order");
  });

  test("the accepted test replays with writes on against a new number; with writes off the save is refused (the guard decides, as before)", async () => {
    const { recorder, read } = await stopped();
    await recorder.accept("create and display", "all");
    const saved = parseTest(await read("create-and-display.saptest.json"));
    const on = new FakeSap();
    on.next = 80001;
    const r = await replay(on.driver(), policyFromEnv({ SAP_WRITE: "on" }), saved, { pollMs: 5 });
    expect(r.passed).toBe(true);
    expect(r.variables.order).toBe("80001");
    const off = new FakeSap();
    const refused = await replay(off.driver(), policyFromEnv({ SAP_WRITE: "off" }), saved, { pollMs: 5 });
    expect(refused.passed).toBe(false);
    // The guard refuses the save; a write with writes off is PREPARED (SAP-224), never sent.
    expect(refused.steps[3]).toMatchObject({ outcome: "prepared", failures: [] });
    expect(refused.prepared?.step).toBe(4);
    expect(off.orders.size).toBe(1);
  });

  test("accepting some: the others stay proposed; a wrong number says which there are", async () => {
    const { recorder, read } = await stopped();
    await expect(recorder.accept("create and display", "9")).rejects.toThrow("No proposed check 9: \"create and display\" has 6 (1 to 6).");
    await expect(recorder.accept("create and display", "first")).rejects.toThrow('"accept" takes "all" or the numbers');
    expect(await recorder.accept("create and display", "3,4")).toContain("2 checks added");
    const saved = parseTest(await read("create-and-display.saptest.json"));
    expect(saved.proposed).toHaveLength(4);
    // Without the capture, the number in the title differs at each replay: the check matches any number.
    expect(saved.steps[6]?.expect?.map((c) => [c.op, c.value])).toEqual([
      ["matches", "^Display Order \\d+: Overview$"],
      ["equals", "ZA03"],
    ]);
    expect(saved.variables.order).toBeUndefined();
    expect(saved.steps[5]?.action).toMatchObject({ value: "70001" });
  });

  test("a check on the document number accepted without its capture matches the new number of the next replay", async () => {
    const { propose, acceptProposals } = await import("../../src/record/propose.js");
    const { evaluate } = await import("../../src/record/checks.js");
    const t: SapTest = {
      format: FORMAT,
      name: "s",
      recorded: { at: "", surface: "webgui", actor: "person" },
      start: {},
      variables: {},
      steps: [{ action: { do: "key", key: 11 }, risk: "commit", after: { transaction: "ZA02", title: "Change Order 70001", status: { type: "S", text: "Order 70001 has been saved" } } }],
    };
    const screen = (n: string) =>
      ({
        transaction: "ZA02",
        title: `Change Order ${n}`,
        windows: [],
        logon: false,
        text: "",
        controls: [{ id: "wnd[0]/usr/txtZORD-VBELN", type: "field", rest: "(read-only)", label: "Order", value: n, window: "wnd[0]" }],
      }) as ParsedScreen;
    t.proposed = propose(t, screen("70001"));
    expect(t.proposed.map((p) => p.capture?.var ?? p.expect?.check)).toEqual(["order", "status", "title", "transaction", "field"]);
    acceptProposals(t, [3, 5]);
    const checks = t.steps[0]?.expect ?? [];
    expect(checks.map((c) => [c.op, c.value])).toEqual([
      ["matches", "^Change Order \\d+$"],
      ["matches", "^\\d+$"],
    ]);
    // The next replay saves order 80001: both checks still hold.
    for (const c of checks) expect(evaluate(screen("80001"), c, {}).ok).toBe(true);
    expect(t.variables.order).toBeUndefined();
  });

  test("the capture accepted first: the checks accepted later use ${order}", async () => {
    const { recorder, read } = await stopped();
    await recorder.accept("create and display", "1");
    let saved = parseTest(await read("create-and-display.saptest.json"));
    expect(saved.proposed?.find((p) => p.expect?.check === "title")?.expect?.value).toBe("Display Order ${order}: Overview");
    await recorder.accept("create and display", "all");
    saved = parseTest(await read("create-and-display.saptest.json"));
    expect(saved.steps[6]?.expect?.map((c) => c.value)).toEqual(["Display Order ${order}: Overview", "ZA03", "${order}", "2200"]);
    const on = new FakeSap();
    on.next = 80001;
    expect((await replay(on.driver(), policyFromEnv({ SAP_WRITE: "on" }), saved, { pollMs: 5 })).passed).toBe(true);
  });

  test("a recording that is on cannot be accepted into; an agent's recording gets no proposals", async () => {
    const { recorder } = await recorderIn();
    const p = personSap();
    await recorder.watch(p.driver, p.sap.info, "still on", { busy: () => false });
    await displayByHand(p.person);
    await expect(recorder.accept("still on", "all")).rejects.toThrow("is still recording: stop it first");
    await recorder.stop();
    const sap = new FakeSap();
    await recorder.start(sap.driver(), sap.info, "agent made");
    await recorder.act(sap.driver(), normalizeAction({ do: "okcode", value: "/nZA03" }), "navigate", async () => sap.driver().act({ do: "okcode", value: "/nZA03" }));
    const { test: t } = await recorder.stop();
    expect(t.proposed).toBeUndefined();
  });

  test("never a secret: a status bar with one masked, a field named like one", async () => {
    const { propose } = await import("../../src/record/propose.js");
    const t: SapTest = {
      format: FORMAT,
      name: "s",
      recorded: { at: "", surface: "webgui", actor: "person" },
      start: {},
      variables: {},
      steps: [{ action: { do: "key", key: 0 }, risk: "commit", after: { transaction: "ZCFG", title: "Settings", status: { type: "S", text: "Token *** saved as 123456" } } }],
    };
    const last = {
      transaction: "ZCFG",
      title: "Settings",
      windows: [],
      logon: false,
      text: "",
      controls: [
        { id: "wnd[0]/usr/txtZCFG-API_TOKEN", type: "field", rest: "(read-only)", label: "Token", value: "abc", window: "wnd[0]" },
        { id: "wnd[0]/usr/txtZCFG-NOTE", type: "field", rest: "(read-only)", label: "Note", value: "has sEcr3t", window: "wnd[0]" },
        { id: "wnd[0]/usr/txtZCFG-USER", type: "field", rest: "(read-only)", label: "User", value: "BENCH", window: "wnd[0]" },
      ],
    } as ParsedScreen;
    const got = propose(t, last, (x) => x.includes("sEcr3t"));
    expect(got.map((p) => p.expect?.check ?? "capture")).toEqual(["title", "transaction", "field"]);
    expect(got[2]?.expect?.value).toBe("BENCH");
  });

  // SAP gives the currency and the sold-to party's name the label left of them on their row.
  const borrowed = [
    "TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 4001",
    'WINDOW wnd[0]  "Display Order 4711: Overview"',
    'wnd[0]/usr/sub:SAPMZA03:4021/ctxtZORD-VBELN  field  Order = "4711"  (read-only)',
    'wnd[0]/usr/sub:SAPMZA03:4021/txtZORD-NETWR  field  Net value = "250,00"  (read-only)',
    'wnd[0]/usr/sub:SAPMZA03:4021/ctxtZORD-WAERK  field  Net value = "EUR"  (read-only)',
    'wnd[0]/usr/sub:SAPMZA03:4021/ctxtZPART-KUNNR  field  Sold-To Party = "CUST-01"  (read-only)',
    'wnd[0]/usr/sub:SAPMZA03:4021/txtZPART-NAME  field  Sold-To Party = "Example Trading Ltd"  (read-only)',
  ].join("\n");
  const oneStep = (): SapTest => ({ format: FORMAT, name: "s", recorded: { at: "", surface: "sapgui", actor: "person" }, start: {}, variables: {}, steps: [{ action: { do: "key", key: 0 } }] });

  test("a field checked keeps the label its screen shows; the proposal names the field too (defect Q)", async () => {
    const { propose, proposalText } = await import("../../src/record/propose.js");
    const { parseScreen } = await import("../../src/view/screen.js");
    const fields = propose(oneStep(), parseScreen(borrowed)).filter((p) => p.expect?.check === "field");
    expect(fields.map((p) => [p.expect?.label, p.expect?.value])).toEqual([
      ["Order", "4711"],
      ["Net value", "250,00"],
      ["Net value", "EUR"],
      ["Sold-To Party", "CUST-01"],
      ["Sold-To Party", "Example Trading Ltd"],
    ]);
    expect(fields.map((p) => proposalText(p))).toEqual([
      'field "Order" (ZORD-VBELN) is "4711" after step 1',
      'field "Net value" (ZORD-NETWR) is "250,00" after step 1',
      'field "Net value" (ZORD-WAERK) is "EUR" after step 1',
      'field "Sold-To Party" (ZPART-KUNNR) is "CUST-01" after step 1',
      'field "Sold-To Party" (ZPART-NAME) is "Example Trading Ltd" after step 1',
    ]);
    // A cell by its column's name, without its row; a label that is the name already, once.
    const named = (id: string, label: string) => proposalText({ step: 2, expect: { check: "field", id, label, op: "equals", value: "x" } });
    expect(named("wnd[0]/usr/tblSAPMZA03TC/txtZITEM-TEXT[0,1]", "View")).toBe('field "View" (ZITEM-TEXT) is "x" after step 2');
    expect(named("wnd[0]/usr/ctxtP_WERKS", "P_WERKS")).toBe('field "P_WERKS" is "x" after step 2');
  });

  test("a field that shows the label of another field on its screen gets no proposal: SAP GUI's currency reads \"Net value\" (SAP-67)", async () => {
    const { propose, proposalText } = await import("../../src/record/propose.js");
    const { parseScreen } = await import("../../src/view/screen.js");
    // As SAP GUI scripting shows VA03's header: each label is a control named after the field it belongs to, and a
    // field with no label of its own (and no tooltip) takes the one left of it on its row.
    const S = "wnd[0]/usr/sub:SAPMZA03:4021";
    const view = [
      "TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 4001",
      'WINDOW wnd[0]  "Display Order 4711: Overview"',
      `${S}/lblZORD-VBELN  label  Order`,
      `${S}/ctxtZORD-VBELN  field  Order = "4711"  (read-only)`,
      `${S}/lblZORD-NETWR  label  Net value`,
      `${S}/txtZORD-NETWR  field  Net value = "250,00"  (read-only)`,
      `${S}/ctxtZORD-WAERK  field  Net value = "EUR"  (read-only)  (f4)`,
      `${S}/lblZPART-KUNNR  label  Sold-To Party`,
      `${S}/ctxtZPART-KUNNR  field  Sold-To Party = "CUST-01"  (read-only)`,
      `${S}/txtZPART-NAME  field  Sold-To Party = "Example Trading Ltd"  (read-only)`,
      // A label named after no field on the screen is the caption of the field right of it.
      `${S}/lblZORD-NOTE_T  label  Note`,
      `${S}/txtZORD-NOTE  field  Note = "rush"  (read-only)`,
      `${S}/lblZORD-BSTKD  label  Purch. Order No.`,
      `${S}/txtZORD-BSTKD  field  Purch. Order No. = "PO-1"  (read-only)`,
    ].join("\n");
    const fields = propose(oneStep(), parseScreen(view)).filter((p) => p.expect?.check === "field");
    expect(fields.map((p) => proposalText(p))).toEqual([
      'field "Order" (ZORD-VBELN) is "4711" after step 1',
      'field "Net value" (ZORD-NETWR) is "250,00" after step 1',
      'field "Sold-To Party" (ZPART-KUNNR) is "CUST-01" after step 1',
      'field "Note" (ZORD-NOTE) is "rush" after step 1',
      'field "Purch. Order No." (ZORD-BSTKD) is "PO-1" after step 1',
    ]);
    // A label of the screen around a subscreen still names a field there (surfaces/sapgui/format.ts ownLabels): an item's plant.
    const around = [
      "TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 4003",
      'WINDOW wnd[0]  "Display Order 4711: Item"',
      "wnd[0]/usr/lblZORD-WERKS  label  Plant",
      'wnd[0]/usr/ctxtZORD-WERKS  field  Plant = "1000"  (read-only)',
      `${S}/ctxtZITEM-WERKS  field  Plant = "1100"  (read-only)`,
    ].join("\n");
    expect(propose(oneStep(), parseScreen(around)).filter((p) => p.expect?.check === "field").map((p) => proposalText(p))).toEqual([
      'field "Plant" (ZORD-WERKS) is "1000" after step 1',
      'field "Plant" (ZITEM-WERKS) is "1100" after step 1',
    ]);
  });

  test("a date or time SAP fills from the day is proposed by its shape and says why; one typed or far from the day stays as it is (defect R)", async () => {
    const { propose, proposalText, acceptProposals } = await import("../../src/record/propose.js");
    const { parseScreen } = await import("../../src/view/screen.js");
    const { evaluate } = await import("../../src/record/checks.js");
    const today = new Date("2026-12-22T12:00:00Z");
    const view = (deliv: string, created: string, time: string) =>
      [
        "TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 4001",
        'WINDOW wnd[0]  "Create Order: Overview"',
        `wnd[0]/usr/ctxtZORD-AUDAT  field  Doc. date = "${created}"  (read-only)`,
        `wnd[0]/usr/ctxtZORD-ERZET  field  Time = "${time}"  (read-only)`,
        'wnd[0]/usr/ctxtZORD-GUEBG  field  Valid to = "31.12.9999"  (read-only)',
        `wnd[0]/usr/ctxtZORD-KETDAT  field  Req. deliv.date = "${deliv}"`,
        'wnd[0]/usr/ctxtZORD-BSTDK  field  PO date = "20.12.2026"',
      ].join("\n");
    const t: SapTest = {
      format: FORMAT,
      name: "s",
      recorded: { at: "", surface: "sapgui", actor: "person" },
      start: {},
      variables: {},
      steps: [
        { action: { do: "set", id: "wnd[0]/usr/ctxtZORD-BSTDK", value: "20.12.2026" } },
        { action: { do: "key", key: 0 }, after: { transaction: "ZA01", status: { type: "S", text: "Order 70001 saved, delivery on 23.12.2026" } } },
      ],
    };
    t.proposed = propose(t, parseScreen(view("23.12.2026", "22.12.2026", "12:51:03")), undefined, today);
    const fields = t.proposed.filter((p) => p.expect?.check === "field");
    expect(fields.map((p) => [p.expect?.label, p.expect?.op, p.expect?.value, p.value])).toEqual([
      ["Doc. date", "matches", "^\\d{2}\\.\\d{2}\\.\\d{4}$", "22.12.2026"],
      ["Time", "matches", "^\\d{2}:\\d{2}:\\d{2}$", "12:51:03"],
      // Far from the day, and typed: as they are.
      ["Valid to", "equals", "31.12.9999", undefined],
      ["Req. deliv.date", "matches", "^\\d{2}\\.\\d{2}\\.\\d{4}$", "23.12.2026"],
      ["PO date", "equals", "20.12.2026", undefined],
    ]);
    expect(proposalText(fields[3] as Proposal)).toBe('field "Req. deliv.date" (ZORD-KETDAT) is a date after step 2 (not "23.12.2026": no step typed it there, and SAP may set it from the day it runs)');
    expect(proposalText(fields[1] as Proposal)).toBe('field "Time" (ZORD-ERZET) is a time after step 2 (not "12:51:03": no step typed it there, and SAP may set it from the time it runs)');
    expect(proposalText(fields[2] as Proposal)).toBe('field "Valid to" (ZORD-GUEBG) is "31.12.9999" after step 2');
    // The status bar's date as well as its number.
    const status = t.proposed.find((p) => p.expect?.check === "status");
    expect(status?.expect).toEqual({ check: "status", op: "matches", value: "^Order \\d+ saved, delivery on \\d{2}\\.\\d{2}\\.\\d{4}$" });
    expect(proposalText(status as Proposal)).toContain("(not \"Order 70001 saved, delivery on 23.12.2026\": no step typed its date or time, and SAP may set it from when it runs)");
    // Accepted, the checks hold a week later, when SAP shows other dates and another time.
    acceptProposals(t, "all");
    const later = parseScreen(view("30.12.2026", "29.12.2026", "08:01:44"));
    for (const c of t.steps[1]?.expect ?? []) if (c.check === "field") expect([c.label, evaluate(later, c, {}).ok]).toEqual([c.label, true]);
    // SAP's other date formats, and dates near the day only.
    for (const [shown, near] of [["12/23/2026", true], ["12-23-2026", true], ["2026.12.23", true], ["2026/12/23", true], ["2026-12-23", true], ["23.12.2028", false], ["01.02.1997", false], ["23.12.26", false]] as const) {
      const one = propose(t, parseScreen(view(shown, "x", "y")), undefined, today).find((p) => p.expect?.label === "Req. deliv.date");
      expect([shown, one?.expect?.op]).toEqual([shown, near ? "matches" : "equals"]);
    }
  });

  test("a date typed into one field keeps by value that field only: another field SAP fills with the day is checked by its shape (defect R)", async () => {
    const { propose, acceptProposals } = await import("../../src/record/propose.js");
    const { parseScreen } = await import("../../src/view/screen.js");
    const { evaluate } = await import("../../src/record/checks.js");
    const view = (doc: string) =>
      ["TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 4001", 'WINDOW wnd[0]  "Create Order: Overview"', `wnd[0]/usr/ctxtZORD-AUDAT  field  Doc. date = "${doc}"  (read-only)`, 'wnd[0]/usr/ctxtZORD-BSTDK  field  PO date = "22.12.2026"'].join("\n");
    const t: SapTest = {
      format: FORMAT,
      name: "s",
      recorded: { at: "", surface: "sapgui", actor: "person" },
      start: {},
      variables: {},
      // The person types the day into the PO date; SAP fills the document date with it too.
      steps: [{ action: { do: "set", id: "wnd[0]/usr/ctxtZORD-BSTDK", value: "22.12.2026" } }, { action: { do: "key", key: 0 }, after: { transaction: "ZA01", status: { type: "S", text: "Order of 22.12.2026 checked" } } }],
    };
    t.proposed = propose(t, parseScreen(view("22.12.2026")), undefined, new Date("2026-12-22T12:00:00Z"));
    expect(t.proposed.filter((p) => p.expect?.check === "field").map((p) => [p.expect?.label, p.expect?.op, p.expect?.value])).toEqual([
      ["Doc. date", "matches", "^\\d{2}\\.\\d{2}\\.\\d{4}$"],
      ["PO date", "equals", "22.12.2026"],
    ]);
    // The status bar's date is the one typed: checked as it is, as before.
    expect(t.proposed.find((p) => p.expect?.check === "status")?.expect).toEqual({ check: "status", op: "contains", value: "Order of 22.12.2026 checked" });
    // Accepted, both pass the next day: SAP's date moved on, the replay types the PO date it recorded.
    acceptProposals(t, "all");
    const next = parseScreen(view("23.12.2026"));
    expect((t.steps[1]?.expect ?? []).filter((c) => c.check === "field").map((c) => [c.label, evaluate(next, c, {}).ok])).toEqual([
      ["Doc. date", true],
      ["PO date", true],
    ]);
  });

  test("SAP_MASK_FIELDS set after the recording: a field under a listed label is in no file or export (defect Q)", async () => {
    const { propose, acceptProposals } = await import("../../src/record/propose.js");
    const { parseScreen } = await import("../../src/view/screen.js");
    const { serializeTest } = await import("../../src/view/format.js");
    const { resetMasker, useMasker } = await import("../../src/mask/mask.js");
    const values = ["CUST-01", "Example Trading Ltd"];
    try {
      // Recorded without the list; the list names the label both fields show on the screen.
      useMasker({});
      const t = oneStep();
      t.proposed = propose(t, parseScreen(borrowed));
      const accepted = structuredClone(t);
      acceptProposals(accepted, "all");
      expect(JSON.stringify(accepted)).toContain("Example Trading Ltd");
      const m = useMasker({ SAP_MASK_FIELDS: "Sold-To Party" });
      expect(m.text(borrowed)).not.toContain("Example Trading Ltd");
      const out = [serializeTest(t), serializeTest(accepted), ...["sap-ts", "gherkin", "calm"].map((to) => exportTest(accepted, to).text)];
      for (const text of out) for (const v of values) expect(text).not.toContain(v);
      expect(out.join("\n")).toContain("250,00");
      expect(parseTest(serializeTest(accepted)).steps[0]?.expect?.filter((c) => c.label === "Sold-To Party").map((c) => c.value)).toEqual(["${masked}", "${masked_2}"]);
      // Set at Stop, the list leaves both out of the proposals.
      expect(propose(oneStep(), parseScreen(borrowed)).flatMap((p) => (p.expect?.check === "field" ? [p.expect.label] : []))).toEqual(["Order", "Net value", "Net value"]);
    } finally {
      resetMasker();
    }
  });

  test("sap_record assert with accept, after stop: the recording just stopped by default", async () => {
    const dir = await tmp("sapperson-");
    const p = personSap();
    p.sap.next = 70001;
    const surface: Surface = { name: "webgui", discover: async () => [{ ...p.sap.info }], open: async () => p.driver, doctor: async () => [] };
    const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? "";
    const person = p.person;
    expect(await call("sap_record", { op: "watch", name: "by hand" })).toContain("Recording a person");
    await createThenDisplay(person);
    expect(await call("sap_record", { op: "stop" })).toContain("Proposed checks");
    expect(await call("sap_record", { op: "assert", accept: "1,2" })).toContain("2 checks added to \"by hand\"");
    const t = parseTest(await readFile(join(dir, "by-hand.saptest.json"), "utf8"));
    expect(t.steps[3]?.capture?.[0]?.var).toBe("order");
    expect(t.proposed).toHaveLength(4);
  });

  test("sap-ui-automation checks <file>: lists the proposals, --accept adds them", async () => {
    const { dir } = await stopped();
    const { checksCommand } = await import("../../src/cli/record.js");
    const file = join(dir, "create-and-display.saptest.json");
    const out: string[] = [];
    expect(await checksCommand([file], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("6. field \"Customer\" (ZORD-KUNNR) is \"2200\" after step 7");
    out.length = 0;
    expect(await checksCommand([file, "--accept", "all"], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("6 checks added");
    expect(parseTest(await readFile(file, "utf8")).steps[6]?.expect).toHaveLength(4);
    // Review of 0.9.0: it said to assert while recording, after the recording was over.
    await expect(checksCommand([file, "--accept", "all"], () => {})).rejects.toThrow(`has no proposed checks: add checks by editing "expect" in the file, or with {"op":"code","tidy":true}`);
  });
});
