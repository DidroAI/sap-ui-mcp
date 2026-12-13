/**
 * Field test 2026-12-13: two answers that did not tell the truth.
 * - okcode "/nSMEN": SAP left the transaction, then answered "Cannot start transaction SMEN" in a popup (6 runs,
 *   SAP GUI and Web GUI). The server sends "/n", which opens SAP Easy Access, and says so.
 * - A tab select answered "selected tabpPAYM" while SAP kept Basic data open after "E: Enter valid date" (FB70 in
 *   Web GUI, FB50 in SAP GUI). The answer says the tab did not change, and a batch stops before steps meant for it.
 * Synthetic views only.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction, setAsOkcode } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import { okcodePopup, tabReadBack } from "../src/core/reads.js";
import type { SurfaceName } from "../src/core/types.js";
import { createServer } from "../src/server.js";
import { FakeSurface } from "./fakes.js";

const HEAD = 'TRANSACTION FB70  PROGRAM SAPMF05A  SCREEN 1200  SYSTEM XYZ (100)\nWINDOW wnd[0]  "Enter Customer Invoice: Company Code 1000"';
const strip = (open: string) =>
  `tabsTS  tabs  ${[
    ["Basic data", "tabpMAIN"],
    ["Payment", "tabpPAYM"],
    ["Details", "tabpMORE"],
  ]
    .map(([t, id]) => `${t} {${id}}${id === open ? " (selected)" : ""}`)
    .join(", ")}`;
const fb70 = (open: string, status = "") => `${HEAD}\n${strip(open)}\nctxtINVFO-BLDAT  field  Invoice date = ""  (edit)  (f4)${status ? `\nsbar  status  ${status}` : ""}`;

async function serve(name: SurfaceName, env: Record<string, string> = { SAP_WRITE: "off" }) {
  const surface = new FakeSurface(name);
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { ...r, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { surface, call };
}

describe("okcode /nSMEN", () => {
  test('is sent as "/n", and the answer says why', () => {
    for (const v of ["/nSMEN", "/nsmen", " /n SMEN "]) {
      const a = normalizeAction({ do: "okcode", value: v });
      expect([v, a.value]).toEqual([v, "/n"]);
      expect(setAsOkcode(a)).toContain("SAP does not start SMEN by its code");
    }
  });

  test("other commands stay as written", () => {
    for (const v of ["/oSMEN", "/nSMENX", "/nSMEN X=1", "/nSMEN;=SAVE", "/n*SMEN", "SMEN", "/nS000", "/nVA03"]) expect([v, normalizeAction({ do: "okcode", value: v }).value]).toEqual([v, v]);
    expect(setAsOkcode(normalizeAction({ do: "okcode", value: "/nVA03" }))).toBe("");
  });

  for (const surface of ["sapgui", "webgui"] as const)
    for (const write of ["off", "on"] as const)
      test(`${surface}, SAP_WRITE=${write}: "/n" runs, judged as "/n"`, async () => {
        const { surface: s, call } = await serve(surface, { SAP_WRITE: write });
        s.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, { view: fb70("tabpMAIN"), actNote: (a) => `okcode ${a.value}` });
        const r = await call({ do: "okcode", value: "/nSMEN" });
        expect(r.isError).toBeFalsy();
        expect(r.text).toContain("okcode /n (sent for /nSMEN: SAP does not start SMEN by its code; /n opens SAP Easy Access)");
        expect(s.acts().map((a) => a.value)).toEqual(["/n"]);
        expect(s.log.filter((l) => l.op === "assess").map((l) => l.action?.value)).toEqual(["/n"]);
      });

  test('{"app":"SMEN"} from another transaction runs "/n" too', async () => {
    const { surface, call } = await serve("webgui");
    surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, { view: fb70("tabpMAIN"), actNote: (a) => `okcode ${a.value}` });
    await call({ app: "SMEN" });
    expect(surface.acts().map((a) => a.value)).toEqual(["/n"]);
  });

  test("the guard: /n leaves under an allow list, as it did; a save code after SMEN is no /n and stays refused", () => {
    const allow = policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" });
    expect(decide(allow, normalizeAction({ do: "okcode", value: "/nSMEN" }), { risk: "navigate", reason: "okcode" })).toEqual(decide(allow, normalizeAction({ do: "okcode", value: "/n" }), { risk: "navigate", reason: "okcode" }));
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const save = normalizeAction({ do: "okcode", value: "/nSMEN;=SAVE" });
    expect(save.value).toBe("/nSMEN;=SAVE");
    expect(decide(off, save, { risk: "commit", reason: "save" })).toHaveProperty("refused");
  });
});

describe("a popup an okcode raised", () => {
  const popup = (said: string) => `TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101\nWINDOW wnd[0]  "SAP Easy Access"\nWINDOW wnd[1]  "Information"\ntxtMESSTXT1  ${said}\nbtn[0]  button  Continue (Enter)`;

  test("its message is read, as SAP GUI and Web GUI write it", () => {
    for (const said of ["label  I: Cannot start transaction FOO", 'field   = "Cannot start transaction FOO"  (read-only)'])
      expect(okcodePopup({ do: "okcode" }, "SCREEN", popup(said))).toBe('SAP answered in a popup "Information": "Cannot start transaction FOO"; close it before the next action');
  });

  test("nothing when it was there before, or for another action, or with no popup", () => {
    const v = popup("label  I: Cannot start transaction FOO");
    expect(okcodePopup({ do: "okcode" }, v, v)).toBe("");
    expect(okcodePopup({ do: "press" }, "", v)).toBe("");
    expect(okcodePopup({ do: "okcode" }, "", fb70("tabpMAIN"))).toBe("");
  });

  test("the okcode's answer says it", async () => {
    const { surface, call } = await serve("webgui");
    surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
      view: fb70("tabpMAIN"),
      actNote: (a) => `okcode ${a.value}`,
      onAct: (_a, s) => void (s.view = popup("label  I: Cannot start transaction FOO")),
    });
    const r = await call({ do: "okcode", value: "/nFOO" });
    expect(r.text).toContain('okcode /nFOO (SAP answered in a popup "Information": "Cannot start transaction FOO"; close it before the next action)');
  });
});

describe("a tab SAP did not open", () => {
  test("read from the view after the step: by the tab's id, a whole id, or the strip with the tab in value", () => {
    const kept = fb70("tabpMAIN", "E: Enter valid date");
    const said = "the tab did not change: Basic data {tabpMAIN} is still open, until the error below is corrected";
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, kept)).toBe(said);
    expect(tabReadBack({ do: "click", id: "wnd[0]/usr/tabsTS/tabpPAYM" }, kept)).toBe(said);
    expect(tabReadBack({ do: "select", id: "tabsTS", value: "tabpPAYM" }, kept)).toBe(said);
    expect(tabReadBack({ do: "select", id: "tabsTS", value: "payment" }, kept)).toBe(said);
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, fb70("tabpMAIN"))).toBe("the tab did not change: Basic data {tabpMAIN} is still open");
  });

  test("nothing when it opened, or the view does not tell", () => {
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, fb70("tabpPAYM"))).toBe("");
    expect(tabReadBack({ do: "select", id: "tabpOTHER" }, fb70("tabpMAIN"))).toBe("");
    expect(tabReadBack({ do: "set", id: "tabpPAYM" }, fb70("tabpMAIN"))).toBe("");
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, `${HEAD}\nctxtA  field  A = ""`)).toBe("");
  });

  for (const name of ["sapgui", "webgui"] as const) {
    test(`${name}: the answer says the tab did not change, under SAP's error`, async () => {
      const { surface, call } = await serve(name);
      surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
        view: fb70("tabpMAIN"),
        actNote: (a) => `selected ${a.id}`,
        onAct: (_a, s) => void (s.view = fb70("tabpMAIN", "E: Enter valid date")),
      });
      const r = await call({ do: "select", id: "tabpPAYM" });
      expect(r.text).toContain("selected tabpPAYM (the tab did not change: Basic data {tabpMAIN} is still open, until the error below is corrected)");
      expect(r.text).toContain("STATUS E: Enter valid date");
    });

    test(`${name}: a tab that opened is answered as before`, async () => {
      const { surface, call } = await serve(name);
      surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
        view: fb70("tabpMAIN"),
        actNote: (a) => `selected ${a.id}`,
        onAct: (_a, s) => void (s.view = fb70("tabpPAYM")),
      });
      const r = await call({ do: "select", id: "tabpPAYM" });
      expect(r.text).not.toContain("did not change");
    });

    test(`${name}: a batch stops after a tab that did not open, before the steps meant for it`, async () => {
      const { surface, call } = await serve(name);
      surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
        view: fb70("tabpMAIN"),
        actNote: (a) => `${a.do} ${a.id}`,
        onAct: (a, s) => void (a.do === "select" && (s.view = fb70("tabpMAIN"))),
      });
      const r = await call({ actions: [{ do: "select", id: "tabpPAYM" }, { do: "set", id: "ctxtINVFO-BLDAT", value: "01.12.2026" }] });
      expect(r.text).toContain("Ran 1 of 2 actions. Stopped: after action 1, the tab did not change: Basic data {tabpMAIN} is still open.");
      expect(r.text).toContain("1. select tabpPAYM (the tab did not change: Basic data {tabpMAIN} is still open)");
      expect(surface.acts().map((a) => a.do)).toEqual(["select"]);
    });
  }
});
