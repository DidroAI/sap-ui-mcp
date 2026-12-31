/**
 * Ids written nearly right (SAP-56) and the guard: the guard judges the
 * control the id was read as, the act goes to that same control, and an id
 * that reads as a write is refused with writes off; on the server, the SDK and
 * replay alike. An id the screen does not have at all fails as such, before any
 * risk is judged. Synthetic screens only.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asJudged, decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { assessAction as fioriAssess } from "../../src/surfaces/fiori/risk.js";
import { FORMAT, type SapTest } from "../../src/view/format.js";
import { replay } from "../../src/record/replay.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { connect, Refused } from "../../src/sdk/index.js";
import { createServer } from "../../src/mcp/server.js";
import { assessAction, assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { resolveIn } from "../../src/surfaces/webgui/screen.js";
import { FakeSurface } from "../helpers/fakes.js";
import { lines, refusedOff as refusedText } from "../helpers/guard-screens.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

const VIEW = [
  "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Change Synthetic Document"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  'wnd[0]/usr/txtRF05L-BELNR  field  Document = ""  (edit)',
  "wnd[0]/usr/txtZPOST-LINK  link  Post document",
  "wnd[0]/usr/btnBT_POST  button  Post",
].join("\n");

/** As the Web GUI reader judges an action (reader.ts assess): the id resolved on the view, then judged. */
const judgeWebGui = (a: Action): Assessment => assessAction({ ...a, id: resolveIn(VIEW, String(a.id)) }, VIEW, [], {});

describe("Web GUI: the guard judges the control a near id is read as", () => {
  test("a near id read as a link that posts: judged commit, refused with writes off", () => {
    expect(resolveIn(VIEW, "ctxtZPOST-LINK")).toBe("wnd[0]/usr/txtZPOST-LINK");
    const a = { do: "press", id: "ctxtZPOST-LINK" };
    const r = judgeWebGui(a);
    expect(r.risk).toBe("commit");
    expect(decide(off, a, r).run).toBe(false);
  });
  test("a field's type before a button's name never reads as the button: no such control, refused", () => {
    expect(resolveIn(VIEW, "ctxtBT_POST")).toBe("ctxtBT_POST");
    const a = { do: "press", id: "ctxtBT_POST" };
    const r = judgeWebGui(a);
    expect(r).toMatchObject({ risk: "commit", reason: expect.stringContaining("not on the screen the server read") });
    expect(decide(off, a, r).run).toBe(false);
  });
  test("a near id read as a field: it runs with writes off, on that field", () => {
    const a = { do: "set", id: "ctxtRF05L-BELNR", value: "100" };
    const r = { ...judgeWebGui(a), resolved: resolveIn(VIEW, a.id) };
    expect(decide(off, a, r)).toEqual({ run: true });
    expect(asJudged(a, r)).toEqual({ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "100" });
  });
});

async function setup() {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: off, surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { surface, call };
}

/** A surface that reads ctxtRF05L-BELNR as the field txtRF05L-BELNR, and ctxtZPOST as a control that posts. */
const nearly = (a: Action): Assessment => {
  if (a.id === "ctxtRF05L-BELNR") return { risk: "navigate", reason: "", resolved: "wnd[0]/usr/txtRF05L-BELNR" };
  if (a.id === "ctxtZPOST") return { risk: "commit", reason: 'link "Post document"', resolved: "wnd[0]/usr/txtZPOST" };
  return { risk: "navigate", reason: a.do };
};

describe("server: the act goes to the control the guard judged", () => {
  test("one action: acted on the resolved id, and the answer says what was written", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "FB02" }, { assess: nearly });
    const r = await call("sap_act", { action: { do: "set", id: "ctxtRF05L-BELNR", value: "100" } });
    expect(r.error).toBe(false);
    expect(surface.acts()).toEqual([{ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "100" }]);
    expect(r.text).toContain("did set (you wrote ctxtRF05L-BELNR)");
  });
  test("in a batch too", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "FB02" }, { assess: nearly });
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtRF05L-BELNR", value: "100" }] });
    expect(surface.acts()).toEqual([{ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "100" }]);
    expect(r.text).toContain("did set (you wrote ctxtRF05L-BELNR)");
  });
  test("a near id read as a write is refused with writes off, and nothing runs", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "FB02" }, { assess: nearly });
    const r = await call("sap_act", { action: { do: "press", id: "ctxtZPOST" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off");
    const b = await call("sap_act", { actions: [{ do: "set", id: "ctxtRF05L-BELNR", value: "1" }, { do: "press", id: "ctxtZPOST" }] });
    expect(b.text).toContain("was refused");
    expect(surface.acts()).toEqual([{ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "1" }]);
  });
});

describe("SAP GUI scripting: the driver judges the near id's control and acts on it", () => {
  const screen: Screen = {
    transaction: "FB02",
    program: "SAPMF05L",
    screen: "100",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Change Document: Initial Screen",
        controls: [
          { id: "wnd[0]/tbar[0]/btn[11]", type: "GuiButton", name: "btn[11]", text: "", tip: "Save   (Ctrl+S)", changeable: true },
          { id: "wnd[0]/usr/lblRF05L-BELNR", type: "GuiLabel", name: "RF05L-BELNR", text: "Document Number" },
          { id: "wnd[0]/usr/txtRF05L-BELNR", type: "GuiTextField", name: "RF05L-BELNR", text: "", changeable: true },
          { id: "wnd[0]/usr/btnBT_SAVE", type: "GuiButton", name: "BT_SAVE", text: "Save", changeable: true },
        ],
      },
    ],
  };
  function open() {
    const acts: unknown[] = [];
    const transport: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        if (op === "screen") return screen as T;
        if (op === "describe") return { found: false } as T;
        if (op === "act") {
          acts.push(params.action);
          return { done: true } as T;
        }
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const surface = sapguiSurface({}, { platform: "win32", transport });
    return { acts, driver: surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
  }
  test("ctxt for txt: judged as the field, runs with writes off, typed into that field", async () => {
    const { acts, driver } = open();
    const d = await driver;
    const a = { do: "set", id: "ctxtRF05L-BELNR", value: "100" };
    const r = await d.assess(a);
    expect(r).toMatchObject({ risk: "navigate", resolved: "wnd[0]/usr/txtRF05L-BELNR" });
    expect(decide(off, a, r)).toEqual({ run: true });
    await d.act(asJudged(a, r));
    expect(acts).toEqual([expect.objectContaining({ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR" })]);
  });
  test("a table column's field name with a row: judged and acted on that row's cell, not row 0", async () => {
    const TC = "wnd[0]/usr/tblZTC";
    const cells = [0, 1, 2, 3].map((r) => ({ id: `${TC}/ctxtZITEM-MATNR[1,${r}]`, type: "GuiCTextField", name: "ZITEM-MATNR", text: "", changeable: true }));
    const table = { id: TC, type: "GuiTableControl", name: "ZTC", rowCount: 4, visibleRowCount: 4, firstRow: 0, columns: ["Item", "Material"] };
    const w = screen.windows[0];
    if (!w) throw new Error("no window");
    const before = w.controls;
    w.controls = [...before, table, ...cells] as typeof before;
    try {
      const { acts, driver } = open();
      const d = await driver;
      const a = { do: "set", id: "ZITEM-MATNR", row: 2, value: "X" };
      const r = await d.assess(a);
      expect(r.resolved).toBeUndefined();
      expect(decide(off, a, r)).toEqual({ run: true });
      await d.act(asJudged(a, r));
      expect(acts).toEqual([expect.objectContaining({ do: "set", id: `${TC}/ctxtZITEM-MATNR[1,2]` })]);
    } finally {
      w.controls = before;
    }
  });
  test("a field's type before the Save button's name: no such control, with the closest ids, nothing pressed", async () => {
    const { acts, driver } = open();
    const d = await driver;
    await expect(d.assess({ do: "press", id: "ctxtBT_SAVE" })).rejects.toThrow('No control "ctxtBT_SAVE" on this screen (closest: btnBT_SAVE');
    expect(acts).toEqual([]);
  });
});

// ---- the SDK and replay ----------------------------------------------------------------------------------------------

// Ids written nearly right (SAP-56) on the SDK and replay paths: the act goes to the control the guard judged
// (asJudged), and a near id judged a write is refused with writes off, with nothing acted. Synthetic sessions only.

function fake() {
  const surface = new FakeSurface("webgui");
  surface.add({ id: "chrome:1", system: "ABA", transaction: "FB02" }, { assess: nearly });
  return surface;
}

describe("SDK: the act goes to the control the guard judged", () => {
  test("set with a near id acts on the resolved id, with writes off", async () => {
    const surface = fake();
    const sap = await connect({ surfaces: [surface], write: "off" });
    await sap.set("ctxtRF05L-BELNR", "100");
    expect(surface.acts()).toEqual([expect.objectContaining({ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "100" })]);
    await sap.close();
  });
  test("a near id judged a write is refused with writes off, and nothing is acted", async () => {
    const surface = fake();
    const sap = await connect({ surfaces: [surface], write: "off" });
    await expect(sap.press("ctxtZPOST")).rejects.toBeInstanceOf(Refused);
    expect(surface.acts()).toEqual([]);
    await sap.close();
  });
});

describe("replay: the act goes to the control the guard judged", () => {
  const recorded = (...actions: Action[]): SapTest =>
    ({ format: FORMAT, name: "near", recorded: { at: "now", surface: "webgui" }, start: {}, variables: {}, steps: actions.map((action) => ({ action })) }) as unknown as SapTest;
  const off = policyFromEnv({ SAP_WRITE: "off" });
  test("a recorded near id acts on the resolved id", async () => {
    const surface = fake();
    const driver = await surface.open(surface.sessions[0]!.info);
    await replay(driver, off, recorded({ do: "set", id: "ctxtRF05L-BELNR", value: "100" }), { pollMs: 5 });
    expect(surface.acts()).toEqual([expect.objectContaining({ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "100" })]);
  });
  test("a recorded near id judged a write is refused with writes off, and nothing is acted", async () => {
    const surface = fake();
    const driver = await surface.open(surface.sessions[0]!.info);
    const r = await replay(driver, off, recorded({ do: "press", id: "ctxtZPOST" }), { pollMs: 5 });
    // The recording does not mark the step as a write: refused, not PREPARED (SAP-224). The press never reaches the driver.
    expect(r.steps[0]).toMatchObject({ outcome: "fail", phase: "refused" });
    expect(r.prepared).toBeUndefined();
    expect(surface.acts().filter((a) => a.do !== "okcode")).toEqual([]);
  });
  test("the same step recorded as a write: PREPARED, with the control the guard judged, and nothing is acted", async () => {
    const surface = fake();
    const driver = await surface.open(surface.sessions[0]!.info);
    const t = recorded({ do: "press", id: "ctxtZPOST" });
    (t.steps[0] as { risk?: string }).risk = "commit";
    const r = await replay(driver, off, t, { pollMs: 5 });
    expect(r.passed).toBe(false);
    expect(r.steps[0]?.outcome).toBe("prepared");
    expect(r.prepared).toEqual({ step: 1, press: 'press "Post document" (wnd[0]/usr/txtZPOST)' });
    expect(surface.acts()).toEqual([]);
  });
});

// ---- an id the screen does not have (Haiku pilot) --------------------------------------------------------------------

// The Haiku pilot of 2026-11-23 (F-L08, P2P-06): ids that are not on the screen were refused as writes.

describe("an id the screen does not have fails as such, before any risk is judged", () => {
  const EN = { language: "en-US" };
  test("Fiori: a whole sap_look line pasted as the id names the id it holds", () => {
    expect(() => fioriAssess({ do: "press", id: "navpopover.SmartLink #__link0-__clone1" }, undefined, EN)).toThrow('the id is the text after #, "__link0-__clone1"');
    expect(() => fioriAssess({ do: "click", id: "ColumnListItem #:ColumnListItem-__clone19" }, undefined, EN)).toThrow('"ColumnListItem #:ColumnListItem-__clone19" is a line of sap_look, type and id: the id is the text after #, ":ColumnListItem-__clone19"');
  });
  test("Fiori: a shown text used as an id, and an id from an earlier screen", () => {
    expect(() => fioriAssess({ do: "dblclick", id: "Foreign US Supplier (DE) 1042S Withholdi" }, undefined, EN)).toThrow("An id has no spaces");
    for (const id of ["__tile69", "__mbox-btn-0", "ItemsFacet::gridTable-rows-row0-navigation"]) {
      let message = "";
      try {
        fioriAssess({ do: "press", id }, undefined, EN);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toStartWith(`No control "${id}" on this screen.`);
      expect(message).not.toContain("writes are off");
      expect(message).not.toContain("another way");
    }
  });
  test("SAP GUI: no control, not a write", () => {
    const s: Screen = { transaction: "XD03", program: "SAPMF02D", screen: "7000", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Display Customer: General Data", controls: [] }] };
    expect(() => assess(s, { do: "press", id: "btn[99]" }, undefined)).toThrow('No control "btn[99]" on this screen');
  });
  test("Web GUI: an id the view lacks is said to be missing (the reader then asks the page), and the guard does not tell the agent to give up", () => {
    const view = lines("TRANSACTION VA05  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500", 'WINDOW wnd[0]  "List of Sales Orders"', "wnd[0]/tbar[0]/okcd  command-field");
    const a = webAssess({ do: "press", id: "btnGHOST" }, view, [], { language: "EN" });
    expect(a.reason).toContain("not on the screen the server read");
    const text = refusedText(a);
    expect(text).not.toContain("another way");
    expect(text).toContain("sap_look");
    expect(text).toContain("SAP_WRITE");
  });
});
