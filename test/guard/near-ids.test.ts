/**
 * Ids written nearly right (SAP-56) and the guard: the guard judges the
 * control the id was read as, the act goes to that same control, and an id
 * that reads as a write is refused with writes off. Synthetic screens only.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import type { Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { createServer } from "../../src/server.js";
import { assessAction } from "../../src/webgui/assess.js";
import { resolveIn } from "../../src/webgui/screen.js";
import { FakeSurface } from "../helpers/fakes.js";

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
