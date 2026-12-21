/**
 * Row search, second pass (SAP-161). On the released build (0.7.5) the agent opened the wrong detail twice: it
 * pressed Position, typed the key, and in the same batch selected "row 0", taking it for the row SAP had put at the
 * top (rows are numbered from the table's first row: row 0 was "01", not "OR"; VOV8 and V/08, open-ended set
 * 2026-12-16). Also asked for: several "<column>=<value>" in one query, a way past the 1,000 rows one search reads,
 * and no empty columns in the rows a search answers. Synthetic tables only.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { movedRow, rowTable, tableTops } from "../../src/batch.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { readRows, type RowSource } from "../../src/core/rows.js";
import { groupsOf, positionButton, searchRows, termsOf } from "../../src/core/rowsearch.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const rowsOf = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+/.test(l));

/** A condition-type access table (like V_T683V): sales org, channel, division, procedure. */
const T = "wnd[0]/usr/tblSAPL080ZTCTRL_V_T683V";
const KEYS: [string, string, string, string][] = [
  ["1000", "10", "00", "RVAA01"],
  ["1000", "10", "01", "RVAA02"],
  ["1000", "12", "00", "RVAA03"],
  ["1010", "10", "00", "RVAA04"],
  ["1710", "10", "00", "ZRVAGM"],
  ["1710", "10", "01", "RVAA05"],
  ["1710", "20", "00", "RVAA06"],
];

function accessTable(): RowSource {
  const block = [
    "TRANSACTION OVKK  PROGRAM SAPL080Z  SCREEN 100",
    'WINDOW wnd[0]  "Display View "Pricing Procedure Determination": Overview"',
    `${T}  table  rows ${KEYS.length} (visible ${KEYS.length}); rows can be selected; columns: SOrg. | DChl | Dv | Procedure`,
    ...KEYS.flatMap((k, r) => [
      `${T}/txtV_T683V-VKORG[0,${r}]  field   = "${k[0]}"  (read-only)`,
      `${T}/txtV_T683V-VTWEG[1,${r}]  field   = "${k[1]}"  (read-only)`,
      `${T}/txtV_T683V-SPART[2,${r}]  field   = "${k[2]}"  (read-only)`,
      `${T}/ctxtV_T683V-KALSM[3,${r}]  field   = "${k[3]}"  (read-only)`,
    ]),
  ].join("\n");
  return { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
}
const reader = (src: RowSource, id = T) => (from: number, to: number, cols?: string[]) => readRows(src, id, from, to, cols, undefined);

describe("several conditions in one query: & is AND, | is OR (SAP-161)", () => {
  test('"VKORG=1710&VTWEG=10&SPART=00": the one row with all three', async () => {
    const r = await searchRows(reader(accessTable()), T, "VKORG=1710&VTWEG=10&SPART=00", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 4: SOrg.=1710; DChl=10; Dv=00; Procedure=ZRVAGM"]);
    expect(r.found).toBe(1);
    expect(r.text).toContain('(QUERY "VKORG=1710&VTWEG=10&SPART=00": 1 row matches among rows 0 to 6 (all rows read)');
  });
  test("by title, with spaces around &; no row with both: no row matches", async () => {
    const r = await searchRows(reader(accessTable()), T, "SOrg. = 1010 & Dv = 01", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain("no row matches among rows 0 to 6 (all rows read)");
  });
  test("& binds before |: either group", async () => {
    const r = await searchRows(reader(accessTable()), T, "VKORG=1000&VTWEG=12|VKORG=1710&Dv=01", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 2: SOrg.=1000; DChl=12; Dv=00; Procedure=RVAA03", "  row 5: SOrg.=1710; DChl=10; Dv=01; Procedure=RVAA05"]);
  });
  test("a near miss is named only in the rows where the other conditions hold", async () => {
    const V = "wnd[0]/usr/tblSAPLMGMMTC_VIEW";
    const views = [
      ["1000", "Accounting 1"],
      ["1710", "Accounting 2"],
    ];
    const block = [
      "TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 70",
      'WINDOW wnd[1]  "Select View(s)"',
      `${V}  table  rows 2 (visible 2); rows can be selected; columns: Plant | View`,
      ...views.flatMap((v, r) => [`${V}/txtW-WERKS[0,${r}]  field   = "${v[0]}"  (read-only)`, `${V}/txtW-VIEW[1,${r}]  field   = "${v[1]}"  (read-only)`]),
    ].join("\n");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
    const r = await searchRows(reader(src, V), V, "Plant=1710&View=Accounting", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain('row 1 holds "Accounting" in column View, not as the whole cell ("Accounting 2"): "View=Accounting*" finds it');
    expect(r.text).not.toContain("Accounting 1");
  });
  test("the terms: & splits only before another <column>=; a value with & is one value", () => {
    expect(groupsOf("VKORG=1710&VTWEG=10|BUKRS=1000")).toEqual([
      [
        { col: "VKORG", value: "1710", text: "VKORG=1710" },
        { col: "VTWEG", value: "10", text: "VTWEG=10" },
      ],
      [{ col: "BUKRS", value: "1000", text: "BUKRS=1000" }],
    ]);
    expect(groupsOf("Description=R&D")).toEqual([[{ col: "Description", value: "R&D", text: "Description=R&D" }]]);
    expect(groupsOf("R&D")).toEqual([[{ text: "R&D" }]]);
    expect(termsOf("A=1 & B=2")).toEqual([
      { col: "A", value: "1", text: "A=1" },
      { col: "B", value: "2", text: "B=2" },
    ]);
  });
  test("a term on a column out of view, read by its title, ANDed with one in view (Web GUI table control)", async () => {
    // Web GUI draws the columns in view only: Plant is column 5, out of view, read when asked for by title.
    const W = "tblSAPLMIGOTV_GOITEM";
    const rows = [
      ["Casings", "100-100", "1000"],
      ["Casings", "100-100", "1200"],
      ["Screws", "100-200", "1000"],
    ];
    const read = async (from: number, to: number, cols?: string[]) => {
      const out = cols?.length && cols.some((c) => /plant|5/i.test(c));
      const head = out
        ? `${W}  table  rows 3 (visible 3)\n  columns: 0 Text=txtA, 5 Plant=txtPLANT; 4 more to the left (columns 1-4; set and read)`
        : `${W}  table  rows 3 (visible 3)\n  columns: 0 Text=txtA, 1 Material=txtMAT; 4 more to the right (columns 2-5; set and read): Batch, Qty, Unit, Plant`;
      const body = rows.slice(from, to + 1).map((r, i) => `  row ${from + i}: Text=${r[0]}; ${out ? `Plant=${r[2]}` : `Material=${r[1]}`}`);
      return ["TRANSACTION MIGO  PROGRAM SAPLMIGO  SCREEN 1", 'WINDOW wnd[0]  "Goods Receipt"', head, ...body, `  (rows ${from} to ${Math.min(to, 2)} of 3)`].join("\n");
    };
    const r = await searchRows(read, W, "Material=100-100&Plant=1200", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1);
    expect(rowsOf(r.text)).toEqual(["  row 1: Text=Casings; Material=100-100; Plant=1200"]);
  });
});

describe("the rows a search answers leave out the columns empty in all of them (SAP-161)", () => {
  const G = "wnd[0]/usr/cntlGRID/shellcont/shell";
  function grid(): RowSource {
    const rows = [
      ["80000001", "LF", "", "", "", "A"],
      ["80000002", "LF", "", "", "", "C"],
      ["80000003", "NL", "X", "B", "2", "A"],
    ];
    const block = [
      "TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 200",
      'WINDOW wnd[0]  "Table LIKP"',
      `${G}  grid  3 rows; columns: VBELN=Delivery | LFART=Type | LIFSK=Block | ROUTE=Route | VSTEL=ShPt | WBSTK=GM status`,
      ...rows.map((c, i) => `  row ${i}: ${c.join(" | ")}`),
    ].join("\n");
    return { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
  }
  test("a grid: columns empty in every row found are named in the head, not repeated as empty cells", async () => {
    const r = await searchRows(reader(grid(), G), G, "LFART=LF", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(2);
    expect(rowsOf(r.text)).toEqual(["  row 0: 80000001 | LF | A", "  row 1: 80000002 | LF | C"]);
    expect(r.text).toContain(`cntlGRID/shell  grid  3 rows; columns: VBELN=Delivery | LFART=Type | WBSTK=GM status; empty in these rows: LIFSK=Block | ROUTE=Route | VSTEL=ShPt`);
  });
  test('with "cols", the columns asked for stay, empty or not', async () => {
    const r = await searchRows(reader(grid(), G), G, "LFART=LF", 0, Number.MAX_SAFE_INTEGER, ["VBELN", "LIFSK"]);
    expect(rowsOf(r.text)).toEqual(["  row 0: 80000001 | ", "  row 1: 80000002 | "]);
    expect(r.text).not.toContain("empty in these rows");
  });
  test("a column with a value in one row found stays", async () => {
    const r = await searchRows(reader(grid(), G), G, "WBSTK=A", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 0: 80000001 | LF |  |  |  | A", "  row 2: 80000003 | NL | X | B | 2 | A"]);
  });
});

describe("a search that stops at 1,000 rows of a maintenance view names Position (SAP-161)", () => {
  /** V_T184: 13,498 rows sorted by order type; OR from row 4046. */
  const V = "wnd[0]/usr/tblSAPL0VTCTCTRL_V_T184";
  function t184(): RowSource {
    let first = 0;
    const total = 13498;
    const screen = () =>
      [
        "TRANSACTION VOV4  PROGRAM SAPL0VTC  SCREEN 100",
        'WINDOW wnd[0]  "Display View "Assignment of Item Categories": Overview"',
        `${V}  table  rows ${total} (visible 20${first ? `, first ${first}` : ""}); rows can be selected; columns: SaTy | ItCa`,
        ...Array.from({ length: 20 }, (_, r) => [
          `${V}/ctxtV_T184-AUART[0,${r}]  field   = "${first + r >= 4046 ? "OR" : "AA"}"  (read-only)`,
          `${V}/ctxtV_T184-PSTYV[1,${r}]  field   = "TAN"  (read-only)`,
        ]).flat(),
        "wnd[0]/usr/btnVIM_POSI_PUSH  button  Position...",
      ].join("\n");
    return {
      scrollTo: async (row) => {
        first = Math.min(row, total - 20);
      },
      block: async () => {
        const s = screen();
        return { block: s.split("\n").filter((l) => !l.includes("VIM_POSI")).join("\n"), screen: s };
      },
    };
  }
  test("a term on the key column: the call that searches on, and Position as the faster way to a key", async () => {
    const src = t184();
    let asked = 0;
    const r = await searchRows(reader(src, V), V, "AUART=OR", 0, Number.MAX_SAFE_INTEGER, undefined, {
      position: async () => {
        asked++;
        return "btnVIM_POSI_PUSH";
      },
    });
    expect(r.found).toBe(0);
    expect(r.text).toContain(`rows 1000 to 13497 are not searched yet, sap_look {"id":"${V}","query":"AUART=OR","rows":"1000-1999"} searches on`);
    expect(r.text).toContain('AUART is the first column: Position... (btnVIM_POSI_PUSH) goes to a key at once: press it, type "OR", Enter; then this query with "rows" from the row it lands on');
    expect(asked).toBe(1);
  });
  test("a term on another column: no word of Position, and the screen is not read for it", async () => {
    let asked = 0;
    const r = await searchRows(reader(t184(), V), V, "PSTYV=TAS", 0, Number.MAX_SAFE_INTEGER, undefined, {
      position: async () => {
        asked++;
        return "btnVIM_POSI_PUSH";
      },
    });
    expect(r.text).toContain("not searched yet");
    expect(r.text).not.toContain("Position");
    expect(asked).toBe(0);
  });
  test("an OR with a group off the key column: no word of Position (it would skip rows the other group may match)", async () => {
    let asked = 0;
    const r = await searchRows(reader(t184(), V), V, "AUART=OR|PSTYV=TAS", 0, Number.MAX_SAFE_INTEGER, undefined, {
      position: async () => {
        asked++;
        return "btnVIM_POSI_PUSH";
      },
    });
    expect(r.text).toContain("not searched yet");
    expect(r.text).not.toContain("Position");
    expect(asked).toBe(0);
  });
  test("all rows searched: no word of Position", async () => {
    const r = await searchRows(reader(t184(), V), V, "AUART=OR", 4000, 4100, undefined, { position: async () => "btnVIM_POSI_PUSH" });
    expect(r.text).not.toContain("Position");
  });
  test("the Position button is found in the screen's view by its id", () => {
    expect(positionButton("wnd[0]/usr/btnVIM_POSI_PUSH  button  Position...")).toBe("btnVIM_POSI_PUSH");
    expect(positionButton("btnVIM_POSI_PUSH  button  Position...")).toBe("btnVIM_POSI_PUSH");
    expect(positionButton("btnOTHER  button  Position...")).toBeUndefined();
  });
});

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

describe("sap_look: the server finds the Position button on the screen for a search that stops at 1,000 rows (SAP-161)", () => {
  for (const button of [true, false])
    test(`the screen ${button ? "has" : "has no"} Position: ${button ? "named" : "not named"}`, async () => {
      const surface = new FakeSurface("sapgui");
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
      const client = new Client({ name: "test", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const V = "tblSAPL0VTCTCTRL_V_T184";
      const head = ["TRANSACTION VOV4  PROGRAM SAPL0VTC  SCREEN 100", 'WINDOW wnd[0]  "Item Categories"', `${V}  table  rows 5000 (visible 10); rows can be selected`, "  columns: 0 SaTy=ctxtV_T184-AUART (read-only), 1 ItCa=ctxtV_T184-PSTYV (read-only)"];
      surface.add(
        { id: "/app/con[0]/ses[0]", system: "ABA", client: "800", transaction: "VOV4" },
        {
          view: [...head, "  row 0: SaTy=AA; ItCa=TAN"].join("\n"),
          fullView: `TRANSACTION VOV4  PROGRAM SAPL0VTC  SCREEN 100\n${button ? "wnd[0]/usr/btnVIM_POSI_PUSH  button  Position...\n" : ""}wnd[0]/usr/${V}  table  rows 5000 (visible 10)`,
          lookId: (o) => {
            if (!o.rows) return [...head, "  row 0: SaTy=AA; ItCa=TAN"].join("\n");
            const to = Math.min(o.rows.to, 4999);
            return [...head, ...Array.from({ length: to - o.rows.from + 1 }, (_, k) => `  row ${o.rows!.from + k}: SaTy=AA; ItCa=TAN`), `  (rows ${o.rows.from} to ${to} of 5000)`].join("\n");
          },
        },
      );
      const r = (await client.callTool({ name: "sap_look", arguments: { id: V, query: "SaTy=OR" } })) as { content: { text?: string }[] };
      const text = r.content.map((c) => c.text ?? "").join("\n");
      expect(text).toContain("rows 1000 to 4999 are not searched yet");
      if (button) expect(text).toContain('SaTy is the first column: Position... (btnVIM_POSI_PUSH) goes to a key at once: press it, type "OR", Enter');
      else expect(text).not.toContain("Position");
    });
});

describe("second-pass review cases (SAP-161)", () => {
  const tc = (id: string, titles: string[], rows: string[][]): RowSource => {
    const block = [
      "TRANSACTION ZT  PROGRAM SAPLZT  SCREEN 100",
      'WINDOW wnd[0]  "T"',
      `${id}  table  rows ${rows.length} (visible ${rows.length}); columns: ${titles.join(" | ")}`,
      ...rows.flatMap((r, i) => r.map((v, k) => `${id}/txtZ-C${k}[${k},${i}]  field   = "${v}"  (read-only)`)),
    ].join("\n");
    return { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
  };
  test("AND: a near miss (leading zeros) is said even when the term is true in a row whose other term fails", async () => {
    const id = "wnd[0]/usr/tblZT";
    const src = tc(id, ["A", "B"], [
      ["2", "100"],
      ["1", "0000000100"],
    ]);
    const r = await searchRows(reader(src, id), id, "A=1&B=100", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain('row 1 holds "100" in column B, not as the whole cell ("0000000100")');
  });
  test("a row blank in view whose dropdown out of view cannot be compared is said not compared (Web GUI)", async () => {
    const W = "tblZSTATUS";
    // Row 1 is blank in the columns in view: Web GUI writes no line for it.
    const read = async (from: number, to: number, cols?: string[]) => {
      const out = !!cols?.length;
      const head = out
        ? `${W}  table  rows 3 (visible 3)\n  columns: 0 Text=txtA, 2 Status=cmbSTATUS; 1 more to the left (columns 1; set and read)`
        : `${W}  table  rows 3 (visible 3)\n  columns: 0 Text=txtA, 1 Material=txtMAT; 1 more to the right (columns 2; set and read): Status`;
      const body = out ? ["  row 0: Text=X; Status=Closed", "  row 1: Status=Open", "  row 2: Text=Y; Status=Closed"] : ["  row 0: Text=X; Material=M1", "  row 2: Text=Y; Material=M2"];
      const n = (l: string) => Number(/row (\d+)/.exec(l)?.[1]);
      return ["TRANSACTION ZS  PROGRAM SAPLZS  SCREEN 1", 'WINDOW wnd[0]  "S"', head, ...body.filter((l) => n(l) >= from && n(l) <= to), `  (rows ${from} to ${Math.min(to, 2)} of 3)`].join("\n");
    };
    const r = await searchRows(read, W, "Status=A", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).toContain('rows 0-2 not compared to "Status=A"');
  });
  test('a row blank in view is not matched by a text that "(empty)" holds (review)', async () => {
    const W = "tblZSTATUS";
    const read = async (from: number, to: number, cols?: string[]) => {
      const out = !!cols?.length;
      const head = out
        ? `${W}  table  rows 3 (visible 3)\n  columns: 0 Text=txtA, 2 Status=cmbSTATUS; 1 more to the left (columns 1; set and read)`
        : `${W}  table  rows 3 (visible 3)\n  columns: 0 Text=txtA, 1 Material=txtMAT; 1 more to the right (columns 2; set and read): Status`;
      const body = out ? ["  row 0: Text=X; Status=Closed", "  row 1: Status=Open", "  row 2: Text=Y; Status=Closed"] : ["  row 0: Text=X; Material=M1", "  row 2: Text=Y; Material=M2"];
      const n = (l: string) => Number(/row (\d+)/.exec(l)?.[1]);
      return ["TRANSACTION ZS  PROGRAM SAPLZS  SCREEN 1", 'WINDOW wnd[0]  "S"', head, ...body.filter((l) => n(l) >= from && n(l) <= to), `  (rows ${from} to ${Math.min(to, 2)} of 3)`].join("\n");
    };
    for (const q of ["Status=Zzz|empty", "Status=Zzz|pt"]) {
      const r = await searchRows(read, W, q, 0, Number.MAX_SAFE_INTEGER);
      expect(r.found).toBe(0);
      expect(r.text).not.toContain("row 1: (empty)");
      expect(r.text).toContain('rows 0-2 not compared to "Status=Zzz"');
    }
    const open = await searchRows(read, W, "Open", 0, Number.MAX_SAFE_INTEGER);
    expect(open.found).toBe(1);
  });
  test("AND: a near miss is said when the other term is not compared (a list's cut column)", async () => {
    const view = [
      "TRANSACTION SM37  PROGRAM SAPMSSY0  SCREEN 120",
      'WINDOW wnd[0]  "Job Overview"',
      "usr  list  4 lines below 8 title rows: rows 0 to 11 (visible 7)  (cell ids: usr/lbl[col,row], col in braces; a checkbox is chk[col,row])",
      "  title 0: Job overview from: {0} | 01.02.2030 {20}",
      "  title 7: JobName {4} | Job CreatedB {51} | Status {64} | Start da {80}",
      "  row 8: ZJOB_A {4} | USER_A {51} | Finished {64} | 01.02.20 {80}",
      "  row 9: ZJOB_B {4} | USER_B {51} | Finished {64} | 02.02.20 {80}",
      "  (rows 0 to 9 of 10; the list is scrolled back to its top, as it was.)",
    ].join("\n");
    const r = await searchRows(async () => view, "usr", "Job CreatedB=USER&Start date=01.02.2030", 0, 199);
    expect(r.found).toBe(0);
    expect(r.text).toContain("USER_A");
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
