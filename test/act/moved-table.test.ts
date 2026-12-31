/**
 * A row a batch step names, after SAP moved the table under it (SAP-161). On the released build (0.7.5) the agent
 * pressed Position, typed the key, and in the same batch selected "row 0", taking it for the row SAP had put at the
 * top (rows are numbered from the table's first row: row 0 was "01", not "OR"; VOV8 and V/08, open-ended set
 * 2026-12-16). The batch stops before such a step, with the row SAP landed on; a row the agent read, or one after its
 * own scroll, runs as asked. Synthetic tables only.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { movedRow, rowTable, tableTops } from "../../src/act/batch.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

describe("a batch: a row a step names is not taken from where SAP moved the table (Position, SAP-161)", () => {
  const TV = "tblSAPL080OTCTRL_V_TVAK";
  const TYPES = ["01", "AA", "AE", "IN", "QT", ...Array.from({ length: 159 }, (_, i) => `B${String(i).padStart(3, "0")}`), "OR", "OR1", "PV", "RE", "SO", "TA", "ZOR", "ZRE", "ZSO", "ZZ"];
  const overview = (first: number) =>
    [
      "TRANSACTION VOV8  PROGRAM SAPL080O  SCREEN 1010",
      'WINDOW wnd[0]  "Display View "Maintain Sales Order Types": Overview"',
      "btn[38]  button  Details (Ctrl+Shift+F2)",
      "btnVIM_POSI_PUSH  button  Position...",
      `${TV}  table  rows ${TYPES.length} (visible 10${first ? `, first ${first}` : ""}); rows can be selected  (cell id: <id>[col,row], e.g. txtV_TVAK-AUART[0,0])`,
      "  columns: 0 SaTy=txtV_TVAK-AUART (read-only), 1 Description=txtV_TVAK-BEZEI (read-only)",
      ...TYPES.slice(first, first + 10).map((t, i) => `  row ${first + i}: SaTy=${t}; Description=Type ${t}`),
    ].join("\n");
  const popup = `${overview(0)}\nWINDOW wnd[1]  "Another entry"\nbtn[0]  button  Continue (Enter)\nctxtSVALD-VALUE[0,21]  field  Sales Doc. Type = ""  (edit)`;
  const details = (t: string) => `TRANSACTION VOV8  PROGRAM SAPL080O  SCREEN 1011\nWINDOW wnd[0]  "Display View "Maintain Sales Order Types": Details"\ntxtV_TVAK-AUART  field  Sales Document Type = "${t}"  (read-only)`;

  async function setup(write: "off" | "on", start: string) {
    const surface = new FakeSurface("sapgui");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    let selected = -1;
    const s = surface.add({ id: "/app/con[0]/ses[0]", system: "ABA", client: "800", transaction: "VOV8" }, { view: start });
    s.onAct = (x, me) => {
      // Enter on the Position popup: SAP puts the row of the key typed at the top of the table.
      // Back: the list as SAP left it (scrolled); /nVOV8 again: the list from its first row.
      if (x.do === "key") me.view = overview(x.key === "Back" ? 160 : x.key === "Enter" && (me.view ?? "").includes("WINDOW wnd[1]") ? TYPES.indexOf("OR") : 0);
      if (x.do === "select" && x.row !== undefined) selected = Number(x.row);
      if (x.do === "press" && x.id === "btn[38]") me.view = details(TYPES[selected] ?? "?");
      if (x.do === "scroll") me.view = overview(Number(x.to ?? 0));
    };
    const send = async (actions: unknown[]) => {
      const r = (await client.callTool({ name: "sap_act", arguments: { actions } })) as { content: { text?: string }[] };
      return r.content.map((c) => c.text ?? "").join("\n");
    };
    return { surface, send };
  }
  const position = (row: number) => [
    { do: "set", id: "ctxtSVALD-VALUE[0,21]", value: "OR" },
    { do: "key", key: "Enter", expect: { screen: "*" } },
    { do: "select", id: TV, row },
    { do: "press", id: "btn[38]", expect: { screen: "*" } },
  ];

  for (const write of ["off", "on"] as const) {
    test(`Position, then "row 0" in the same batch: stopped before the select, with the row SAP landed on (SAP_WRITE=${write})`, async () => {
      const { surface, send } = await setup(write, popup);
      const text = await send(position(0));
      expect(text).toContain(`2. did key (${TV} now starts at row 164: SaTy=OR; Description=Type OR)`);
      expect(text).toContain(
        `Ran 2 of 4 actions. Stopped: action 3 ({"do":"select","id":"${TV}","row":0}) did not run: action 2 moved ${TV} to row 164 (SaTy=OR; Description=Type OR) after row 0 was written. Rows are numbered from the table's first row, not from the top of the view: the row at the top is row 164. Actions 3 to 4 did not run.`,
      );
      // The details of "01" were never opened.
      expect(surface.acts().map((x) => x.do)).toEqual(["set", "key"]);
      expect(text).not.toContain('Sales Document Type = "01"');
    });
    test(`Position, then the row it lands on: all run, the details of OR (SAP_WRITE=${write})`, async () => {
      const { surface, send } = await setup(write, popup);
      const text = await send(position(164));
      expect(text).toContain("Ran 4 actions.");
      expect(text).toContain('Sales Document Type = "OR"');
      expect(surface.acts().map((x) => x.do)).toEqual(["set", "key", "select", "press"]);
    });
  }
  test("no step moved the table: a row out of view is selected as asked (the agent read its number)", async () => {
    const { surface, send } = await setup("off", overview(0));
    const text = await send([
      { do: "select", id: TV, row: 166 },
      { do: "press", id: "btn[38]", expect: { screen: "*" } },
    ]);
    expect(text).toContain("Ran 2 actions.");
    expect(text).not.toContain("now starts at row");
    expect(surface.acts().map((x) => x.do)).toEqual(["select", "press"]);
  });
  test("Back to a list SAP left scrolled: a row below the rows in view is one the agent read, and is selected", async () => {
    const { surface, send } = await setup("off", details("B150"));
    const text = await send([
      { do: "key", key: "Back", expect: { screen: "*" } },
      { do: "select", id: TV, row: 172 },
    ]);
    expect(text).toContain(`(${TV} now starts at row 160: SaTy=B155; Description=Type B155)`);
    expect(text).not.toContain("did not run");
    expect(surface.acts().map((x) => x.do)).toEqual(["key", "select"]);
  });
  test("the agent's own scroll moves the table: the row after it is the agent's to name", async () => {
    const { surface, send } = await setup("off", overview(0));
    const text = await send([
      { do: "scroll", id: TV, to: 160 },
      { do: "select", id: TV, row: 2 },
    ]);
    expect(text).not.toContain("did not run");
    expect(text).not.toContain("now starts at row");
    expect(surface.acts().map((x) => x.do)).toEqual(["scroll", "select"]);
  });
  for (const write of ["off", "on"] as const)
    for (const id of ["txtV_TVAK-AUART", "V_TVAK-AUART", `wnd[0]/usr/${TV}/txtV_TVAK-AUART`])
      test(`Position, then "row 0" by a column's id (${id}): stopped as by the table's id (SAP_WRITE=${write})`, async () => {
        const { surface, send } = await setup(write, popup);
        const text = await send([...position(0).slice(0, 2), { do: "dblclick", id, row: 0 }]);
        expect(text).toContain(`did not run: action 2 moved ${TV} to row 164 (SaTy=OR; Description=Type OR) after row 0 was written`);
        expect(surface.acts().map((x) => x.do)).toEqual(["set", "key"]);
      });
  test("a cell with its place names a row of the view: not stopped", async () => {
    const { surface, send } = await setup("off", popup);
    const text = await send([...position(0).slice(0, 2), { do: "select", id: "txtV_TVAK-AUART[0,0]" }]);
    expect(text).not.toContain("did not run");
    expect(surface.acts().map((x) => x.do)).toEqual(["set", "key", "select"]);
  });
  for (const write of ["off", "on"] as const)
    test(`SAP moved the table back to its first row: a row in view runs, nothing to mistake (SAP_WRITE=${write})`, async () => {
      const { surface, send } = await setup(write, overview(164));
      const text = await send([
        { do: "key", key: "Enter" },
        { do: "select", id: TV, row: 2 },
      ]);
      expect(text).toContain(`(${TV} now starts at row 0`);
      expect(text).not.toContain("did not run");
      expect(surface.acts().map((x) => x.do)).toEqual(["key", "select"]);
    });
  test("the agent's own row by a column's id moves the table: not counted as SAP's move", async () => {
    const { surface, send } = await setup("off", overview(0));
    const text = await send([
      { do: "scroll", id: "txtV_TVAK-AUART", row: 160, to: 160 },
      { do: "select", id: TV, row: 2 },
    ]);
    expect(text).not.toContain("did not run");
    expect(text).not.toContain("now starts at row");
    expect(surface.acts().map((x) => x.do)).toEqual(["scroll", "select"]);
  });
});

describe("movedRow and tableTops (SAP-161)", () => {
  test("a table is keyed by its id's last part, in a full view and a compact one", () => {
    expect([...tableTops("wnd[0]/usr/tblX  table  rows 90 (visible 3, first 2)\n  row 2: A=1").entries()]).toEqual([["tblX", { first: 2, visible: 3, row: "A=1" }]]);
    expect(tableTops("tblX  table  rows 90 (visible 3)").get("tblX")).toEqual({ first: 0, visible: 3 });
  });
  test("a small move: a row that may count from the top of the view is stopped; one further down runs", () => {
    const view = "tblX  table  rows 90 (visible 12, first 5)\n  row 5: A=5";
    const moved = new Map([["tblX", { n: 2, top: { first: 5, visible: 12 } }]]);
    expect(movedRow({ id: "wnd[0]/usr/tblX", row: 7 }, view, moved)).toContain("the row at the top is row 5");
    expect(movedRow({ id: "tblX", row: 2 }, view, moved)).toContain("action 2 moved tblX to row 5 (A=5)");
    expect(movedRow({ id: "tblX", row: 12 }, view, moved)).toBeUndefined();
    expect(movedRow({ id: "tblY", row: 0 }, view, moved)).toBeUndefined();
    expect(movedRow({ id: "tblX" }, view, moved)).toBeUndefined();
  });
});

describe("rowTable: the table an id with a row names (SAP-161, review)", () => {
  const compact = [
    "tblX  table  rows 400 (visible 17, first 164); rows can be selected",
    "  columns: 0 SaTy=txtV_TVAK-AUART (read-only), 1 Description=txtV_TVAK-BEZEI (read-only)",
    "  row 164: SaTy=OR; Description=Type OR",
    "txtV_TVAK-AUART  field  Sales Document Type = \"OR\"  (read-only)",
  ].join("\n");
  const full = ["wnd[0]/usr/tblX  table  rows 400 (visible 17, first 164)", 'wnd[0]/usr/tblX/txtV_TVAK-AUART[0,0]  field   = "OR"  (read-only)'].join("\n");
  test("by the table's id, a path through it, or a column's id with or without its kind", () => {
    for (const v of [compact, full])
      for (const id of ["tblX", "wnd[0]/usr/tblX", "wnd[0]/usr/tblX/txtV_TVAK-AUART", "txtV_TVAK-AUART", "V_TVAK-AUART"]) expect(rowTable(id, v)).toBe("tblX");
  });
  test("a cell with its place, a column no table holds, a column two tables hold: none", () => {
    expect(rowTable("txtV_TVAK-AUART[0,3]", compact)).toBeUndefined();
    expect(rowTable("txtV_TVAK-OTHER", compact)).toBeUndefined();
    const two = `${compact}\ntblY  table  rows 3 (visible 3)\n  columns: 0 SaTy=txtV_TVAK-AUART`;
    expect(rowTable("txtV_TVAK-AUART", two)).toBeUndefined();
    expect(rowTable("tblY", two)).toBe("tblY");
  });
  test("movedRow by a column's id; not at all once the table is back at its first row", () => {
    const moved = new Map([["tblX", { n: 2, top: { first: 164, visible: 17 } }]]);
    expect(movedRow({ id: "txtV_TVAK-AUART", row: 0 }, compact, moved)).toContain("action 2 moved tblX to row 164 (SaTy=OR; Description=Type OR)");
    expect(movedRow({ id: "wnd[0]/usr/tblX/txtV_TVAK-AUART", row: 0 }, full, moved)).toContain("action 2 moved tblX to row 164");
    const top = "tblX  table  rows 400 (visible 17)\n  columns: 0 SaTy=txtV_TVAK-AUART\n  row 0: SaTy=01";
    expect(movedRow({ id: "tblX", row: 2 }, top, new Map([["tblX", { n: 1, top: { first: 0, visible: 17 } }]]))).toBeUndefined();
  });
});
