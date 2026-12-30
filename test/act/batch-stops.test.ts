/**
 * Where a batch stops, and what its answer gives for going on (M5, 2026-12-22). A key after a step that led to another
 * screen is sent only to the screen it was written for: the stop says to send it now, and the "expect" that lets such a
 * key go on in a later batch (13 such stops, one turn each). More than MAX_BATCH actions: the first ones run and the
 * answer names the rest. An okcode that starts a transaction in the launchpad's Web GUI frame: the frame's transaction
 * meets the batch's expectation (Opus, FB03 in SalesOrder-display), and a write on the screen it leads to waits for
 * "unseen", also on the same program and screen number. Synthetic screens on fake surfaces.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MAX_BATCH, samePlace, stopAfter, where } from "../../src/act/batch.js";
import { normalizeAction } from "../../src/core/action.js";
import { policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { parseScreen } from "../../src/screen/screen.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeSap } from "../helpers/record-fakes.js";

async function connect(surface: FakeSurface | FakeSap, env: Record<string, string> = {}) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
}
/** The head of a batch's answer, without the mode line the first answer of a session starts with. */
const head = (text: string) => text.split("\n").filter((l) => !l.startsWith("WRITES "))[0] ?? "";

describe("a key after a step that led to another screen (SE16: [okcode, set, Enter, F8])", () => {
  const INITIAL = ["TRANSACTION SE16  PROGRAM SAPLSETB  SCREEN 230", 'WINDOW wnd[0]  "Data Browser: Initial Screen"', 'ctxtDATABROWSE-TABLENAME  field  Table Name = ""  (edit)'].join("\n");
  const SELECTION = ["TRANSACTION SE16  PROGRAM /1BCDWB/DBVBAK  SCREEN 1000", 'WINDOW wnd[0]  "Data Browser: Table VBAK: Selection Screen"', 'ctxtI1-LOW  field  Sales Document = ""  (edit)', "btn[8]  button  Execute (F8)"].join("\n");
  const LIST = ["TRANSACTION SE16  PROGRAM /1BCDWB/DBVBAK  SCREEN 200", 'WINDOW wnd[0]  "Data Browser: Table VBAK Select Entries 12"'].join("\n");
  /** F8 on the selection screen: a list (navigate), or, with `f8Writes`, judged a write as Post would be. */
  function se16(f8Writes = false) {
    const surface = new FakeSurface("sapgui");
    surface.add(
      { id: "/app/con[0]/ses[0]", system: "ABA", client: "800", transaction: "SMEN" },
      {
        view: 'TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 100\nWINDOW wnd[0]  "SAP Easy Access"',
        onAct: (a, s) => {
          if (a.do === "okcode") {
            s.view = INITIAL;
            s.info.transaction = "SE16";
          } else if (a.do === "key" && a.key === "Enter") s.view = SELECTION;
          else if (a.do === "key" && a.key === "F8") s.view = LIST;
        },
        assess: (a: Action): Assessment => (f8Writes && a.do === "key" && a.key === "F8" ? { risk: "commit", reason: "key F8: Post" } : { risk: "navigate", reason: a.do }),
      },
    );
    return surface;
  }
  const steps = (enter: Record<string, unknown> = {}) => [
    { do: "okcode", value: "/nSE16" },
    { do: "set", id: "ctxtDATABROWSE-TABLENAME", value: "VBAK" },
    { do: "key", key: "Enter", ...enter },
    { do: "key", key: "F8" },
  ];

  test('the stop says that a key goes only to the screen it was written for: send it now; "expect" is for a later batch', async () => {
    const surface = se16();
    const call = await connect(surface);
    const r = await call({ actions: steps() });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe(
      'Ran 3 of 4 actions. Stopped: after action 3, the screen changed: it is now SE16, program /1BCDWB/DBVBAK, screen 1000 ("Data Browser: Table VBAK: Selection Screen"); a key is sent only to the screen it was written for: send it now, from action 4 (in a later batch, "expect":{"screen":"*"} on the action before such a key lets it go on). Action 4 did not run.',
    );
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode", "set", "key"]);
    // The hint followed: the key alone, on the screen the answer showed. Nothing that ran is sent again.
    const next = await call({ do: "key", key: "F8" });
    expect(next.error).toBe(false);
    expect(surface.acts().map((a) => (a.do === "key" ? `key ${a.key}` : a.do))).toEqual(["okcode", "set", "key Enter", "key F8"]);
  });
  test("the hint names no step that ran: on a list where F8 posts, the hint followed sends only the key that did not run (SAP_WRITE=on)", async () => {
    // Review of #321: "add expect to action 1 to go on", followed, sent action 1 again, and on the list F8 is Post.
    const SEL = ["TRANSACTION ZL01  PROGRAM SAPMZL01  SCREEN 1000", 'WINDOW wnd[0]  "Selection"', "btn[8]  button  Execute (F8)"].join("\n");
    const LST = ["TRANSACTION ZL01  PROGRAM SAPMZL01  SCREEN 200", 'WINDOW wnd[0]  "List"', "btn[8]  button  Post (F8)", "btn[2]  button  Details (F2)"].join("\n");
    const surface = new FakeSurface("sapgui");
    surface.add(
      { id: "/app/con[0]/ses[0]", system: "ABA", client: "800", transaction: "ZL01" },
      {
        view: SEL,
        onAct: (a, s) => {
          if (a.do === "key" && a.key === "F8" && s.view === SEL) s.view = LST;
        },
        assess: (a: Action): Assessment => (a.do === "key" && a.key === "F8" && surface.sessions[0]?.view === LST ? { risk: "commit", reason: "key F8: Post" } : { risk: "navigate", reason: a.do }),
      },
    );
    const call = await connect(surface, { SAP_WRITE: "on" });
    const r = await call({ actions: [{ do: "key", key: "F8" }, { do: "key", key: "F2" }] });
    expect(head(r.text)).toContain("send it now, from action 2");
    expect(head(r.text)).not.toContain("to action 1");
    await call({ do: "key", key: "F2" });
    expect(surface.acts().map((a) => `key ${a.key}`)).toEqual(["key F8", "key F2"]);
  });
  test('in a later batch, "expect" on the action before the key lets it go on: all 4 in one call', async () => {
    const surface = se16();
    const call = await connect(surface);
    const r = await call({ actions: steps({ expect: { screen: "*" } }) });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe("Ran 4 actions.");
    expect(surface.acts().map((a) => (a.do === "key" ? `key ${a.key}` : a.do))).toEqual(["okcode", "set", "key Enter", "key F8"]);
    expect(r.text).toContain("Select Entries 12");
  });
  for (const write of ["off", "on"] as const)
    test(`that "expect" lets no write run on the screen the agent has not seen (SAP_WRITE=${write})`, async () => {
      const surface = se16(true);
      const call = await connect(surface, { SAP_WRITE: write });
      const r = await call({ actions: steps({ expect: { screen: "*" } }) });
      expect(head(r.text)).toStartWith('Ran 3 of 4 actions. Stopped: action 4 ({"do":"key","key":"F8"}) ');
      expect(head(r.text)).toContain(write === "off" ? "was refused: this action may write to SAP (key F8: Post) and writes are off" : "did not run: it may write, on a screen you have not seen in this batch");
      expect(surface.acts().map((a) => (a.do === "key" ? `key ${a.key}` : a.do))).toEqual(["okcode", "set", "key Enter"]);
    });
  for (const write of ["off", "on"] as const)
    test(`a key the guard judges a write on the new screen gets no hint: read that screen first (SAP_WRITE=${write})`, async () => {
      const surface = se16(true);
      const call = await connect(surface, { SAP_WRITE: write });
      const r = await call({ actions: steps() });
      expect(head(r.text)).toBe('Ran 3 of 4 actions. Stopped: after action 3, the screen changed: it is now SE16, program /1BCDWB/DBVBAK, screen 1000 ("Data Browser: Table VBAK: Selection Screen"). Action 4 did not run.');
      expect(surface.acts().map((a) => a.do)).toEqual(["okcode", "set", "key"]);
    });
  test("a step with an id after the screen change is not given the key's hint", async () => {
    const surface = se16();
    const call = await connect(surface);
    const r = await call({ actions: [...steps().slice(0, 3), { do: "set", id: "ctxtNOT-THERE", value: "1" }] });
    expect(head(r.text)).not.toContain("a key is sent only");
  });
});

describe(`more than ${MAX_BATCH} actions: the first ${MAX_BATCH} run, and the answer names the rest`, () => {
  const QUANTITY = (n: number) => ({ do: "set", id: "txtZORD-MENGE", value: String(n) });
  test("a batch of 24 actions", async () => {
    const sap = new FakeSap();
    const call = await connect(sap as unknown as FakeSurface);
    const actions = [{ do: "okcode", value: "/nZA01" }, { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, ...Array.from({ length: 22 }, (_, i) => QUANTITY(i + 1))];
    const r = await call({ actions });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe(`Ran ${MAX_BATCH} of 24 actions. Stopped: a call runs ${MAX_BATCH} actions at most; send actions 21 to 24 next.`);
    expect(sap.acts).toHaveLength(MAX_BATCH);
    // The 20th action ran, the 21st did not.
    expect(sap.fields["txtZORD-MENGE"]).toBe("18");
  });
  test("each step is judged as today: a step past the first 20 that does not parse, or is refused without a screen, refuses the whole batch", async () => {
    const sap = new FakeSap();
    const call = await connect(sap as unknown as FakeSurface, { SAP_BLOCK_TCODES: "ZA03" });
    const filler = Array.from({ length: 21 }, (_, i) => QUANTITY(i));
    const bad = await call({ actions: [{ do: "okcode", value: "/nZA01" }, ...filler, { do: "eval", id: "x" }] });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('Action 23 of 23: Unknown action "eval"');
    const blocked = await call({ actions: [{ do: "okcode", value: "/nZA01" }, ...filler, { do: "okcode", value: "/nZA03" }] });
    expect(blocked.error).toBe(true);
    expect(blocked.text).toContain("ZA03 is blocked");
    expect(sap.acts).toEqual([]);
  });
  test(`a stop before action ${MAX_BATCH} is the stop: the rest is said as did not run`, async () => {
    const sap = new FakeSap();
    const call = await connect(sap as unknown as FakeSurface);
    const r = await call({ actions: [{ do: "okcode", value: "/nZA01" }, { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }, ...Array.from({ length: 21 }, (_, i) => QUANTITY(i))] });
    expect(head(r.text)).toStartWith("Ran 3 of 24 actions. Stopped: after action 3, the screen changed: it is now ZA01");
    expect(head(r.text)).toEndWith(". Actions 4 to 24 did not run.");
    expect(sap.acts).toHaveLength(3);
  });
  test(`exactly ${MAX_BATCH}: all run`, async () => {
    const sap = new FakeSap();
    const call = await connect(sap as unknown as FakeSurface);
    const r = await call({ actions: [{ do: "okcode", value: "/nZA01" }, ...Array.from({ length: MAX_BATCH - 1 }, (_, i) => QUANTITY(i))] });
    expect(head(r.text)).toBe(`Ran ${MAX_BATCH} actions.`);
  });
});

describe("an okcode that starts a transaction in the launchpad's Web GUI frame (FB03 in SalesOrder-display)", () => {
  const page = (frame: string[]) =>
    [
      "FIORI  SalesOrder-display  system S4H/300  user U",
      "PAGE Display Sales Order (#SalesOrder-display)",
      "WEBGUI FRAME (SAP GUI for HTML inside the launchpad; its ids are SAP GUI scripting ids, its actions those of Web GUI)",
      ...frame,
    ].join("\n");
  const VA03 = ["TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Display Sales Order: Initial Screen"', 'ctxtVBAK-VBELN  field  Order = ""  (edit)'];
  const FB03 = ["TRANSACTION FB03  PROGRAM SAPMF05L  SCREEN 100  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Display Document: Initial Screen"', 'txtRF05L-BELNR  field  Document Number = ""  (edit)', 'ctxtRF05L-BUKRS  field  Company Code = ""  (edit)', 'txtRF05L-GJAHR  field  Fiscal Year = ""  (edit)'];
  const okcode = normalizeAction({ do: "okcode", value: "/nFB03" });

  test("parseScreen keeps the frame's transaction beside the launchpad's intent", () => {
    const s = parseScreen(page(FB03));
    expect(s.transaction).toBe("SalesOrder-display");
    expect(s.frameTransaction).toBe("FB03");
    expect(s.screen).toBe("100");
    expect(parseScreen("FIORI  SalesOrder-display  system S4H/300\nPAGE Display Sales Order").frameTransaction).toBeUndefined();
  });
  test("the expectation of the okcode is met by the frame's transaction, and still not by another one", () => {
    expect(stopAfter(okcode, parseScreen(page(VA03)), parseScreen(page(FB03)), { transaction: "FB03" })).toBeUndefined();
    expect(stopAfter(okcode, parseScreen(page(VA03)), parseScreen(page(FB03)), { transaction: "SalesOrder-display" })).toBeUndefined();
    expect(stopAfter(okcode, parseScreen(page(VA03)), parseScreen(page(VA03)), { transaction: "FB03" })).toEqual({ why: "expect", text: "expected transaction FB03 (it is VA03)" });
  });
  test("a batch [okcode /nFB03, set, set, set, Enter] runs whole in the launchpad", async () => {
    const surface = new FakeSurface("fiori");
    surface.add(
      { id: "chrome:1", system: "S4H", client: "300", transaction: "SalesOrder-display" },
      {
        view: page(VA03),
        onAct: (a, s) => {
          if (a.do === "okcode") s.view = page(FB03);
        },
      },
    );
    const call = await connect(surface);
    const r = await call({
      actions: [
        { do: "okcode", value: "/nFB03" },
        { do: "set", id: "txtRF05L-BELNR", value: "100000001" },
        { do: "set", id: "ctxtRF05L-BUKRS", value: "1710" },
        { do: "set", id: "txtRF05L-GJAHR", value: "2026" },
        { do: "key", key: "Enter" },
      ],
    });
    expect(head(r.text)).toBe("Ran 5 actions.");
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode", "set", "set", "set", "key"]);
  });

  // Review of #321 (blocker): the frame's transaction met the okcode, but the unseen rule compared the launchpad's
  // intent, program and screen only, and ME23N and ME22N share SAPLMEGUI 0014: a Save after /nME22N ran unseen.
  const ME = (t: string) => [`TRANSACTION ${t}  PROGRAM SAPLMEGUI  SCREEN 0014  SYSTEM S4H (300)`, `WINDOW wnd[0]  "${t === "ME22N" ? "Change" : "Display"} Purchase Order 4500000001"`, "btn[11]  button  Save (Ctrl+S)"];
  function launchpadMe23n(surfaceName: "fiori" | "webgui") {
    const surface = new FakeSurface(surfaceName);
    const view = (t: string) => (surfaceName === "fiori" ? page(ME(t)).replace("SalesOrder-display", "PurchaseOrder-display") : ME(t).join("\n"));
    surface.add(
      { id: surfaceName === "fiori" ? "chrome:1" : "webgui:1", system: "S4H", client: "300", transaction: surfaceName === "fiori" ? "PurchaseOrder-display" : "ME23N" },
      {
        view: view("ME23N"),
        onAct: (a, s) => {
          if (a.do === "okcode" && a.value === "/nME22N") s.view = view("ME22N");
        },
        assess: (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do }),
      },
    );
    return surface;
  }
  const meBatch = (unseen = false) => [{ do: "okcode", value: "/nME22N" }, { do: "key", key: 11, ...(unseen ? { unseen: true } : {}) }];
  for (const surfaceName of ["fiori", "webgui"] as const)
    test(`a write after an okcode into a screen of the same program and number waits for "unseen" (${surfaceName}, SAP_WRITE=on)`, async () => {
      const surface = launchpadMe23n(surfaceName);
      const call = await connect(surface, { SAP_WRITE: "on" });
      const r = await call({ actions: meBatch() });
      expect(head(r.text)).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"key","key":11}) did not run: it may write, on a screen you have not seen in this batch (ME22N');
      expect(surface.acts().map((a) => a.do)).toEqual(["okcode"]);
    });
  test('in the frame, the write runs with "unseen" under SAP_WRITE=on, and is refused under off', async () => {
    const on = launchpadMe23n("fiori");
    const r = await (await connect(on, { SAP_WRITE: "on" }))({ actions: meBatch(true) });
    expect(head(r.text)).toStartWith("Ran 2 actions.");
    expect(on.acts().map((a) => a.do)).toEqual(["okcode", "key"]);
    const off = launchpadMe23n("fiori");
    const no = await (await connect(off, { SAP_WRITE: "off" }))({ actions: meBatch(true) });
    expect(head(no.text)).toContain("was refused: this action may write to SAP (key 11: Save) and writes are off");
    expect(off.acts().map((a) => a.do)).toEqual(["okcode"]);
  });
  test("samePlace tells two transactions of the frame apart, also on the same program and screen", () => {
    const a = parseScreen(page(ME("ME23N")));
    const b = parseScreen(page(ME("ME22N")));
    expect(samePlace(a, a)).toBe(true);
    expect(samePlace(a, b)).toBe(false);
    expect(where(b)).toBe("ME22N in SalesOrder-display, program SAPLMEGUI, screen 0014");
  });
});

describe("Position in one call: the batch the table note gives goes through the popup (M5, 2026-12-22)", () => {
  const TV = "tblSAPL0VTCTCTRL_V_T184";
  const TYPES = [...Array.from({ length: 4046 }, () => "AA"), ...Array.from({ length: 9452 }, () => "OR")];
  const overview = (first: number) =>
    [
      "TRANSACTION VOV4  PROGRAM SAPL0VTC  SCREEN 100",
      'WINDOW wnd[0]  "Display View "Assignment of Item Categories": Overview"',
      "btnVIM_POSI_PUSH  button  Position...",
      `${TV}  table  rows ${TYPES.length} (visible 2${first ? `, first ${first}` : ""}); rows can be selected  (cell id: <id>[col,row], e.g. ctxtV_T184-AUART[0,0])`,
      "  columns: 0 SaTy=ctxtV_T184-AUART (read-only), 1 ItCa=ctxtV_T184-PSTYV (read-only)",
      ...TYPES.slice(first, first + 2).map((t, i) => `  row ${first + i}: SaTy=${t}; ItCa=TAN`),
      `txtVIM_POSITION_INFO  field   = "Entry ${first + 1} of 13,498"  (read-only)`,
    ].join("\n");
  const popup = (first: number) => `${overview(first)}\nWINDOW wnd[1]  "Another entry"\nbtn[0]  button  Continue (Enter)\nctxtSVALD-VALUE[0,21]  field  Sales Doc. Type = ""  (edit)`;
  for (const write of ["off", "on"] as const)
    test(`[press Position, set the key, Enter] runs whole, and the table lands on the key (SAP_WRITE=${write})`, async () => {
      const surface = new FakeSurface("sapgui");
      let key = "";
      surface.add(
        { id: "/app/con[0]/ses[0]", system: "ABA", client: "800", transaction: "VOV4" },
        {
          view: overview(0),
          onAct: (a, s) => {
            if (a.do === "press" && a.id === "btnVIM_POSI_PUSH") s.view = popup(0);
            if (a.do === "set") key = String(a.value);
            if (a.do === "key" && (s.view ?? "").includes("WINDOW wnd[1]")) s.view = overview(TYPES.indexOf(key));
          },
        },
      );
      const call = await connect(surface, { SAP_WRITE: write });
      const r = await call({ actions: [{ do: "press", id: "btnVIM_POSI_PUSH" }, { do: "set", id: "ctxtSVALD-VALUE[0,21]", value: "OR" }, { do: "key", key: "Enter" }] });
      expect(r.error).toBe(false);
      expect(head(r.text)).toBe("Ran 3 actions.");
      expect(r.text).toContain('1. did press (a popup opened ("Another entry"))');
      expect(r.text).toContain(`3. did key (${TV} now starts at row 4046: SaTy=OR; ItCa=TAN)`);
      expect(surface.acts().map((a) => a.do)).toEqual(["press", "set", "key"]);
    });
});
