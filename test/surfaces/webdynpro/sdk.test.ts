/**
 * Web Dynpro in the SDK, the recorder and the replay (SAP-61 stage 5): the view read back (view/screen.ts),
 * locators, grids and the status, a flow recorded through the MCP server and replayed, the exports, and `open`
 * with its guard. A Web Dynpro app in memory (webdynpro-record-fakes.ts) with the real view and the real judge.
 */
import { placeMoved } from "../../../src/act/batch.js";
import { describe, expect as bunExpect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, leavesTransaction, policyFromEnv, sessionRefusal, tcodeOf } from "../../../src/guard/guard.js";
import { ActionError } from "../../../src/core/types.js";
import { exportSapTs, exportTest } from "../../../src/record/export/index.js";
import { parseTest, type SapTest } from "../../../src/view/format.js";
import { recorderOptionsFromEnv } from "../../../src/record/recorder.js";
import { replay } from "../../../src/record/replay.js";
import { locate, parseScreen } from "../../../src/view/screen.js";
import { callOf } from "../../../src/view/code.js";
import { connect, expect, Refused } from "../../../src/sdk/index.js";
import { createServer } from "../../../src/mcp/server.js";
import { assessWda } from "../../../src/surfaces/webdynpro/assess.js";
import { wdaAppUrl } from "../../../src/surfaces/webdynpro/driver.js";
import { APP, FakeWda, SID } from "../../helpers/webdynpro-record-fakes.js";
import { tempDirs } from "../../helpers/tmp.js";
import { findButton } from "../../../src/view/buttons.js";
import { parseGrid } from "../../../src/view/grid.js";

const tmp = tempDirs();

const off = policyFromEnv({ SAP_WRITE: "off" });

/** The fake on a screen: the value help open with two hits, or an order on display. */
function onValueHelp(): FakeWda {
  const f = new FakeWda();
  f.order = "47";
  f.vh = { search: "47*", hits: ["4711", "4712"] };
  return f;
}
function onDisplay(tab = 0): FakeWda {
  const f = new FakeWda();
  Object.assign(f, { screen: "display", order: "4711", shown: "4711", tab });
  return f;
}

describe("a Web Dynpro view read back", () => {
  test("header, windows, title of the top window, controls", () => {
    for (const compact of [true, false]) {
      const s = parseScreen(onValueHelp().view(compact));
      bunExpect(s.surface).toBe("webdynpro");
      bunExpect([s.transaction, s.program, s.system, s.title]).toEqual([APP, undefined, "ZTS (100)", "Search: Order"]);
      bunExpect(s.windows.map((w) => w.id)).toEqual(["main", "popup1"]);
      bunExpect(s.logon).toBe(false);
      const of = (id: string) => {
        const c = locate(s, id)?.control;
        return [c?.type, c?.label, c?.value, c?.window];
      };
      bunExpect(of("inp_vbeln")).toEqual(["field", "Order Number", "47*", "popup1"]);
      bunExpect(of("popup1/btn[1]")).toEqual(["button", "Cancel", "Cancel", "popup1"]);
    }
  });
  test("the configuration is the program; the logon page is the logon", () => {
    bunExpect(parseScreen('WEBDYNPRO /ZTEST/ORDER  CONFIG /ZTEST/ORDER_CFG  SYSTEM ZTS (100)\nWINDOW main  "x"').program).toBe("/ZTEST/ORDER_CFG");
    bunExpect(parseScreen('WEBDYNPRO ?\nWINDOW main  "Logon"\nNOTE this is the SAP logon page. Log on yourself.').logon).toBe(true);
    bunExpect(parseScreen('WEBDYNPRO ?\nWINDOW main  "Logon"').transaction).toBeUndefined();
  });
  test("tabs: the one on show; MESSAGES: the first error, else the first warning, else the first", () => {
    const f = onDisplay(1);
    f.message = { type: "W", text: "Late" };
    const s = parseScreen(f.view());
    bunExpect(locate(s, "panel_stack_1")?.control.value).toBe("Items");
    bunExpect(s.status).toEqual({ type: "W", text: "Late" });
    bunExpect(parseScreen('WEBDYNPRO /Z/A\nWINDOW main  "x"\nMESSAGES  I: Note; W: Late; E: Enter a carrier; E: Second').status).toEqual({ type: "E", text: "Enter a carrier" });
    bunExpect(parseScreen('WEBDYNPRO /Z/A\nWINDOW main  "x"\nMESSAGES  S: Saved; I: Note').status).toEqual({ type: "S", text: "Saved" });
  });
  test("a text without an id is read as a text, not as a control named 'text'", () => {
    const s = parseScreen('WEBDYNPRO /Z/A\nWINDOW main  "x"\nWINDOW popup1  "Leave?"\ntext  Unsaved data will be lost\npopup1/btn[0]  button  Yes');
    bunExpect(s.controls.map((c) => [c.id, c.type, c.value])).toEqual([
      ["", "text", "Unsaved data will be lost"],
      ["popup1/btn[0]", "button", "Yes"],
    ]);
    bunExpect(locate(s, "text")).toBeUndefined();
  });
  test("a control by its handle, its stable id whole, never by a handle that names several or another window's place id", () => {
    const full = parseScreen(onDisplay().view(false));
    bunExpect(locate(full, "inp_customer")?.control.id).toBe(SID.customer);
    bunExpect(locate(full, "fgl2_20ac4711.1")?.control.id).toBe(SID.net);
    bunExpect(locate(full, SID.customer.toUpperCase())?.control.id).toBe(SID.customer);
    const clash = new FakeWda();
    clash.clash = true;
    const s = parseScreen(clash.view(false));
    bunExpect(locate(s, "inp_order")).toBeUndefined();
    bunExpect(locate(s, "v_form.inp_order")).toBeUndefined();
    bunExpect(locate(s, "fpm_form_uibb_gl2_/ztest/wdcc_init_00_:v_form.inp_order")?.control.id).toBe(SID.order);
    bunExpect(locate(parseScreen(onValueHelp().view()), "popup2/btn[1]")).toBeUndefined();
  });
  test("a button by its label: the popup's first", () => {
    const s = parseScreen(onValueHelp().view(false));
    bunExpect(findButton(s, "Go").control?.id).toBe(SID.find);
    bunExpect(findButton(s, "Cancel").control?.id).toBe("popup1/btn[1]");
    // Continue is behind the popup, but no button of the popup has its label.
    bunExpect(findButton(s, "Continue").control?.id).toBe(SID.go);
  });
  test("a table or tree read as a grid: tree marks, selection and empty columns are not cells", () => {
    const f = onDisplay(1);
    const g = parseGrid(f.view().split("\n").filter((l, i, all) => i >= all.findIndex((x) => x.startsWith("dynamic_table")) && (l.startsWith("dynamic_table") || l.startsWith("  row"))).join("\n"), "dynamic_table");
    bunExpect([g.found, g.total, g.titles]).toEqual([true, 3, ["Item", "Quantity"]]);
    bunExpect(g.rows.map((r) => r.cells)).toEqual([
      ["Vehicle 1", "1"],
      ["Pallet 10", "1"],
      ["Pallet 20", "1"],
    ]);
    const sel = parseGrid('tbl  table  rows 1 (visible 5); columns: Order | Customer\n  row 0: 4711 | A  (selected)', "tbl");
    bunExpect(sel.rows[0]?.cells).toEqual(["4711", "A"]);
  });
});

describe("the SDK on a Web Dynpro tab", () => {
  test("open, value help, display, checks: by handles and labels", async () => {
    const fake = new FakeWda();
    const sap = await connect({ surfaces: [fake], surface: "webdynpro", write: "off", timeout: 300 });
    await sap.open(APP);
    await sap.f4("inp_order");
    await sap.set("inp_vbeln", "47*");
    await sap.button("Go").press();
    bunExpect(await sap.grid("tbl_result").cell(1, "Customer")).toBe("Test Customer B");
    await sap.select("tbl_result", { row: 0 });
    await expect(sap.field("inp_order")).toHaveValue("4711");
    await expect(sap.field("inp_order")).toBeEditable();
    await sap.button("Continue").press();
    await expect(sap).toHaveTitle("Display Test Order 4711");
    await expect(sap).toHaveTransaction(APP);
    await expect(sap.field("inp_customer")).toHaveValue("Test Customer A");
    await expect(sap.field("inp_customer")).toBeReadOnly();
    await sap.select("panel_stack_1", { value: "Items" });
    bunExpect(await sap.grid("dynamic_table").cell(2, "Item")).toBe("Pallet 20");
    bunExpect(await sap.grid("dynamic_table").rowCount()).toBe(3);
    await expect(sap.status()).not.toBeError();
    // Writes off: Edit (a lock) is refused, by its id, its label and its hotkey.
    await bunExpect(sap.press("fpm_ca_toolbar_element_id_2")).rejects.toBeInstanceOf(Refused);
    await bunExpect(sap.button("Edit").press()).rejects.toBeInstanceOf(Refused);
    await bunExpect(sap.key("Ctrl+E")).rejects.toBeInstanceOf(Refused);
    bunExpect(fake.editing).toBe(false);
    // The code repeats what the script wrote: handles, not the stable ids the actions ran with.
    bunExpect(sap.code().slice(0, 3)).toEqual(['await sap.open("/ZTEST/ORDER");', 'await sap.f4("inp_order");', 'await sap.set("inp_vbeln", "47*");']);
    // The control acted on is the one judged: the act got the stable id whole.
    bunExpect(fake.acts.find((a) => a.do === "f4")?.id).toBe(SID.order);
    await sap.close();
  });
  test("an unknown order: the status is the message", async () => {
    const sap = await connect({ surfaces: [new FakeWda()], surface: "webdynpro", write: "off", timeout: 200 });
    await sap.set("inp_order", "999");
    await sap.press("fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1");
    await expect(sap.status()).toBeError();
    bunExpect(await sap.status().text()).toBe("Order 999 does not exist");
    await sap.close();
  });
  test("open with a configuration is written as the SDK call", () => {
    bunExpect(callOf(normalizeAction({ do: "open", app: APP, config: "/ZTEST/ORDER_CFG" }))).toBe('sap.open("/ZTEST/ORDER", {"config":"/ZTEST/ORDER_CFG"})');
    bunExpect(callOf(normalizeAction({ do: "open", app: APP }))).toBe('sap.open("/ZTEST/ORDER")');
  });
});

describe("open on a Web Dynpro tab, guarded", () => {
  const page = new FakeWda().page();
  test("an application by its name: navigate, and it runs with writes off", () => {
    const a = normalizeAction({ do: "open", app: "/ztest/order" });
    const r = assessWda(a, page);
    bunExpect(r.risk).toBe("navigate");
    bunExpect(decide(off, a, r).run).toBe(true);
  });
  test("anything but a name is refused before it is judged: no address, path or parameter", () => {
    for (const app of ["https://evil.example/x", "/ZTEST/ORDER?sap-wd-configid=X", "/ZTEST/../ORDER", "ZTEST ORDER", "#Shell-home", "/A/B/C", "/ZTEST/ORDER#x"])
      bunExpect(() => assessWda(normalizeAction({ do: "open", app }), page)).toThrow(ActionError);
    bunExpect(() => normalizeAction({ do: "open", app: APP, config: "X&sap-client=000" })).toThrow(ActionError);
    bunExpect(() => assessWda({ do: "open", app: APP, config: 7 }, page)).toThrow(ActionError);
  });
  test("SAP_BLOCK_TCODES and SAP_ALLOW_TCODES judge the application opened", () => {
    const a = normalizeAction({ do: "open", app: "/ztest/order" });
    bunExpect(tcodeOf(a)).toBe("/ZTEST/ORDER");
    const blocked = policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "/ZTEST/ORDER" });
    bunExpect(decide(blocked, a, assessWda(a, page))).toMatchObject({ run: false });
    const allowed = policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_TCODES: "/ZTEST/OTHER" });
    bunExpect(decide(allowed, a, assessWda(a, page))).toMatchObject({ run: false });
    // From an app the lists refuse, opening an allowed one is the way out; a refused one is not.
    const here = { transaction: "/ZTEST/BLOCKED" };
    const p = policyFromEnv({ SAP_ALLOW_TCODES: "/ZTEST/ORDER" });
    bunExpect(sessionRefusal(p, here)).toBeDefined();
    bunExpect(leavesTransaction(p, a)).toBe(true);
    bunExpect(leavesTransaction(p, normalizeAction({ do: "open", app: "/ZTEST/BLOCKED" }))).toBe(false);
    // A launchpad intent stays as it was.
    bunExpect(tcodeOf(normalizeAction({ do: "open", app: "#SalesOrder-manage" }))).toBe("SALESORDER-MANAGE");
  });
  test("the address is built from the names, on the tab's host only", () => {
    bunExpect(wdaAppUrl("https://sap.test:44300/sap/bc/webdynpro/x/y?a=1#z", "/ZTEST/ORDER", { client: "100", language: "en", config: "/ZTEST/ORDER_CFG" })).toBe(
      "https://sap.test:44300/sap/bc/webdynpro/ztest/order?sap-client=100&sap-language=EN&sap-wd-configid=%2FZTEST%2FORDER_CFG",
    );
    bunExpect(wdaAppUrl("https://sap.test/sap/bc/webdynpro/sap/x", "FPM_TEST", {})).toBe("https://sap.test/sap/bc/webdynpro/sap/fpm_test");
    bunExpect(() => wdaAppUrl("https://sap.test/", "//evil.example/x", {})).toThrow(ActionError);
    bunExpect(() => wdaAppUrl("https://sap.test/", APP, { config: "a?b" })).toThrow(ActionError);
  });
  test("the SDK refuses a blocked application", async () => {
    const fake = new FakeWda();
    const sap = await connect({ surfaces: [fake], surface: "webdynpro", blockTcodes: ["/ZTEST/OTHER"], env: {} });
    await bunExpect(sap.open("/ZTEST/OTHER")).rejects.toBeInstanceOf(Refused);
    bunExpect(fake.acts).toEqual([]);
    await sap.close();
  });
});

// ---- recording through the MCP server, replaying without a model -----------------------------

async function setup(env: Record<string, string> = {}, fake = new FakeWda()) {
  const dir = await tmp("sapwdarec-");
  const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: dir, ...env }, "test");
  record.now = () => new Date("2026-01-02T03:04:05Z");
  const policy = policyFromEnv({ SAP_WRITE: "off", ...env });
  const { server } = createServer({ recordTools: true, policy, surfaces: [fake], record, pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const act = async (action: Record<string, unknown>) => {
    const r = await call("sap_act", { action });
    if (r.error) throw new Error(r.text);
    return r.text;
  };
  const rec = (op: string, more: Record<string, unknown> = {}) => call("sap_record", { op, ...more });
  const file = async (name: string) => parseTest(await readFile(join(dir, name), "utf8"));
  return { fake, dir, policy, call, act, rec, file };
}

/** Records: open the app, search the order in the value help, pick it, display it, check two fields, the items tab. */
async function recordDisplay(): Promise<{ s: Awaited<ReturnType<typeof setup>>; t: SapTest }> {
  const s = await setup();
  bunExpect((await s.rec("start", { name: "display order" })).text).toContain('A replay opens /ZTEST/ORDER fresh before the first step ({"do":"open","app":"/ZTEST/ORDER"})');
  const said = await s.act({ do: "f4", id: "inp_order" });
  // The agent wrote a handle: the answer neither corrects it nor repeats the stable id.
  bunExpect(said).not.toContain("you wrote");
  bunExpect(said).toContain('code: await sap.f4("inp_order");');
  await s.act({ do: "set", id: "inp_vbeln", value: "4711" });
  await s.act({ do: "press", id: "btn_go" });
  await s.act({ do: "select", id: "tbl_result", row: 0 });
  await s.act({ do: "press", id: "fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1" });
  bunExpect((await s.rec("assert", { check: "field", id: "inp_customer" })).error).toBe(false);
  bunExpect((await s.rec("assert", { check: "title", contains: "4711" })).error).toBe(false);
  await s.act({ do: "select", id: "panel_stack_1", value: "Items" });
  bunExpect((await s.rec("stop")).error).toBe(false);
  return { s, t: await s.file("display-order.saptest.json") };
}

describe("recording and replaying a Web Dynpro flow", () => {
  test("the recording keeps handles in its actions and the stable ids whole in its targets", async () => {
    const { t } = await recordDisplay();
    bunExpect(t.recorded.surface).toBe("webdynpro");
    bunExpect(t.start).toEqual({ transaction: APP, title: "Display Test Order" });
    bunExpect(t.steps.map((x) => x.action)).toEqual([
      { do: "f4", id: "inp_order" },
      { do: "set", id: "inp_vbeln", value: "4711" },
      { do: "press", id: "btn_go" },
      { do: "select", id: "tbl_result", row: 0 },
      { do: "press", id: "fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1" },
      { do: "select", id: "panel_stack_1", value: "Items" },
    ]);
    bunExpect(t.steps.map((x) => x.target?.id)).toEqual([SID.order, SID.search, SID.find, SID.result, SID.go, SID.tabs]);
    bunExpect(t.steps[1]?.on?.popup).toBe("popup1");
    bunExpect(t.steps[4]?.after?.title).toBe("Display Test Order 4711");
    bunExpect(t.steps[4]?.expect?.[0]).toMatchObject({ check: "field", id: SID.customer, handle: "inp_customer", value: "Test Customer A" });
  });
  test("it replays with writes off: the app opened fresh first, each control found by its stable id", async () => {
    const { t } = await recordDisplay();
    const fake = onDisplay(1);
    fake.message = { type: "W", text: "left over" };
    const r = await replay(fake.driver(), off, t, { pollMs: 5 });
    bunExpect(r.passed).toBe(true);
    bunExpect(r.steps.every((x) => !x.warnings.length)).toBe(true);
    bunExpect(fake.acts[0]).toEqual({ do: "open", app: APP });
    bunExpect(fake.acts.slice(1).map((a) => a.id)).toEqual([SID.order, SID.search, SID.find, SID.result, SID.go, SID.tabs]);
  });
  test("a handle that names two controls now: the replay still acts on the recorded one", async () => {
    const { t } = await recordDisplay();
    const fake = new FakeWda();
    fake.clash = true;
    const r = await replay(fake.driver(), off, t, { pollMs: 5 });
    bunExpect(r.passed).toBe(true);
    bunExpect(fake.acts.find((a) => a.do === "f4")?.id).toBe(SID.order);
  });
  test("a recorded control gone, its handle naming another: acted on as judged, and said", async () => {
    const { t } = await recordDisplay();
    const moved = structuredClone(t);
    (moved.steps[0] as { target: { id: string } }).target.id = "fpm_form_uibb_gl2./ztest/order.old_form:v_form.inp_order";
    const r = await replay(new FakeWda().driver(), off, moved, { pollMs: 5 });
    bunExpect(r.passed).toBe(true);
    bunExpect(r.steps[0]?.warnings[0]).toContain(`names ${SID.order} now`);
  });
  test("a step that writes is refused on replay with writes off", async () => {
    const { t } = await recordDisplay();
    const edit = structuredClone(t);
    edit.steps.push({ action: { do: "press", id: "fpm_ca_toolbar_element_id_2" }, target: { id: SID.edit, type: "button", label: "Edit" } });
    const fake = new FakeWda();
    const r = await replay(fake.driver(), off, edit, { pollMs: 5 });
    bunExpect(r.passed).toBe(false);
    bunExpect(r.steps.at(-1)?.phase).toBe("refused");
    bunExpect(fake.editing).toBe(false);
  });
  test("another app in the session: the replay opens the recorded one; one it cannot open stops the run", async () => {
    const { t } = await recordDisplay();
    const other = structuredClone(t);
    other.start.transaction = "/ZTEST/NOPE";
    const r = await replay(new FakeWda().driver(), off, other, { pollMs: 5 });
    bunExpect(r.passed).toBe(false);
    bunExpect(r.aborted).toContain("application /ZTEST/NOPE does not exist");
    const blocked = await replay(new FakeWda().driver(), policyFromEnv({ SAP_BLOCK_TCODES: APP }), t, { pollMs: 5 });
    bunExpect(blocked.aborted).toContain("blocked");
  });
  test("replayed on another surface: refused, pointing at a Web Dynpro session", async () => {
    const { t } = await recordDisplay();
    const d = new FakeWda().driver();
    const webgui: typeof d = { ...d, refresh: async () => ({ ...(await d.refresh()), surface: "webgui" }) };
    const r = await replay(webgui, off, t, { pollMs: 5 });
    bunExpect(r.aborted).toContain("Replay it on a Web Dynpro session");
  });
  test("exported as a *.sap.ts test: opens the app, then the handles", async () => {
    const { t } = await recordDisplay();
    const ts = exportSapTs(t);
    bunExpect(ts).toContain('await sap.open("/ZTEST/ORDER"); // the recording started in /ZTEST/ORDER');
    bunExpect(ts).toContain('await sap.f4("inp_order");');
    bunExpect(ts).toContain('await expect(sap.field("fpm_form_uibb_gl2./ztest/order.fpm_form_uibb_gl2_/ztest/wdcc_order_00_:v_form.inp_customer")).toHaveValue("Test Customer A");');
    const tidy = exportSapTs(t, { tidy: true });
    bunExpect(tidy).toContain('await sap.open("/ZTEST/ORDER");');
    bunExpect(tidy).toContain('await expect(sap.field("inp_customer")).toHaveValue("Test Customer A");');
    bunExpect(tidy).not.toContain("okcode");
    bunExpect(() => exportTest(t, "vbs")).toThrow("Web Dynpro");
    bunExpect(() => exportTest(t, "playwright")).toThrow("Web Dynpro");
    bunExpect(exportTest(t, "gherkin").text).toContain('When I open the value help of the field "Order"');
  });
  test("a popup button without a stable id is pressed by its label in the tidied test", async () => {
    const s = await setup();
    await s.rec("start", { name: "cancel" });
    await s.act({ do: "f4", id: "inp_order" });
    await s.act({ do: "press", id: "popup1/btn[1]" });
    await s.rec("stop");
    const t = await s.file("cancel.saptest.json");
    bunExpect(t.steps[1]?.action).toEqual({ do: "press", id: "popup1/btn[1]" });
    bunExpect(exportSapTs(t, { tidy: true })).toContain('await sap.button("Cancel").press();');
    const r = await replay(new FakeWda().driver(), off, t, { pollMs: 5 });
    bunExpect(r.passed).toBe(true);
  });
});

describe("a Web Dynpro tab in an app the lists refuse (SAP-61 stage 6)", () => {
  test("sap_act is refused with the way out a Web Dynpro tab has: open an allowed app, not /n", async () => {
    const s = await setup({ SAP_BLOCK_TCODES: APP });
    const r = await s.call("sap_act", { do: "set", id: "inp_order", value: "4711" });
    bunExpect(r.error).toBe(true);
    bunExpect(r.text).toContain(`this tab runs an app the agent may not work in: transaction ${APP} is blocked (SAP_BLOCK_TCODES). Open an app the lists allow with {"do":"open","app":"/NS/APP"}`);
    bunExpect(r.text).not.toContain("okcode");
    bunExpect(s.fake.acts).toEqual([]);
    // Opening an app the lists allow is the way out: it is judged, not refused for the app on screen.
    const out = await s.call("sap_act", { do: "open", app: "/ZTEST/OTHER" });
    bunExpect(out.text).not.toContain("may not work in");
    bunExpect(s.fake.acts.map((a) => a.do)).toEqual(["open"]);
  });
});

/** An app whose controls have no stable ids: its fields, by label, in the order SAP draws them. */
class Unnamed extends FakeWda {
  fields = ["Order", "Employee", "Supplier"];
  values: string[] = [];
  override page() {
    const controls = this.fields.map((label, i) => ({ sid: "", dom: `WD${i}`, kind: "field" as const, label, states: ["edit"], value: "" }));
    return { windows: [{ name: "main", title: "", controls }], ms: 1 };
  }
  override driver() {
    const d = super.driver();
    d.act = async (a) => {
      this.values.push(`${this.fields[Number(/\d+/.exec(String(a.id))?.[0])]}=${String(a.value)}`);
      // The Order field goes once it is filled.
      if (a.value === "hide") this.fields = this.fields.filter((f) => f !== "Order");
      return "set";
    };
    return d;
  }
}

describe("a place id whose field moved since the agent last saw the screen (0.9.2 check)", () => {
  const SET = { do: "set", id: "main/fld[1]", value: "4711" };

  test("one action: nothing is typed, the answer says so with the screen, and the same action then runs", async () => {
    const fake = new Unnamed();
    const { call } = await setup({}, fake);
    await call("sap_look");
    fake.fields = ["Employee", "Supplier"];
    const r = await call("sap_act", SET);
    bunExpect(r).toMatchObject({ error: true });
    bunExpect(r.text).toStartWith("Not run: main/fld[1] was Employee on the screen you last saw and is Supplier now.");
    bunExpect(r.text).toContain("main/fld[0]  field  Employee");
    bunExpect(fake.values).toEqual([]);
    await call("sap_act", SET);
    bunExpect(fake.values).toEqual(["Supplier=4711"]);
  });

  test("in a batch: the step before it moved the field, so the batch stops there; \"unseen\" lets it run", async () => {
    const fake = new Unnamed();
    const { call } = await setup({}, fake);
    await call("sap_look");
    const hide = { do: "set", id: "main/fld[0]", value: "hide" };
    const r = await call("sap_act", { actions: [hide, SET] });
    bunExpect(r.text).toContain("did not run: main/fld[1] was Employee");
    bunExpect(fake.values).toEqual(["Order=hide"]);
    fake.fields = ["Order", "Employee", "Supplier"];
    await call("sap_look");
    await call("sap_act", { actions: [hide, { ...SET, unseen: true }] });
    bunExpect(fake.values.at(-1)).toBe("Supplier=4711");
  });

  test("a value, a state or a field after it that changed: the same field, which is filled", async () => {
    const fake = new Unnamed();
    const { call } = await setup({}, fake);
    await call("sap_look");
    fake.fields = ["Order", "Employee", "Buyer"];
    await call("sap_act", SET);
    bunExpect(fake.values).toEqual(["Employee=4711"]);
    bunExpect(placeMoved('main/fld[1]  field  Employee = "1"  (edit)', 'main/fld[1]  field  Employee = "2"  (read-only)', "main/fld[1]")).toBeUndefined();
    bunExpect(placeMoved("main/chk[0]  checkbox  [ ] Urgent", "main/chk[0]  checkbox  [x] Urgent", "main/chk[0]")).toBeUndefined();
    bunExpect(placeMoved("main/chk[0]  checkbox  [ ] Urgent", "main/chk[0]  checkbox  [ ] Blocked", "main/chk[0]")).toContain("was Urgent");
  });
});
