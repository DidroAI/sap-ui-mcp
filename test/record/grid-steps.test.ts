/**
 * A person's grid steps in Web GUI (SAP-177 c): a cell double-clicked, a right-click that opens the grid's
 * context menu and the entry chosen in it, the grid scrolled. What Web GUI sends was measured on ECC and
 * S/4HANA Web GUI (2026-12-21); every body and screen here is synthetic. The guard judges the replayed steps
 * as an agent's: opening the menu changes nothing, its entry is judged by its text.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { normalizeAction } from "../../src/guard/action.js";
import type { Action, ObservedStep } from "../../src/core/types.js";
import { exportTest } from "../../src/record/export/index.js";
import { FORMAT, type SapTest } from "../../src/view/format.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import { gridColumns, parseBatch, PersonWatch, type Post } from "../../src/surfaces/webgui/observe.js";

const GRID = "wnd[0]/usr/cntlRESULT/shellcont/shell";
const screen: Post = { get: "state/ur" };
const VIEW = [
  "TRANSACTION ZT16  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Synthetic Entries"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  `${GRID}  grid  40 rows; rows can be selected; columns: ZKEY=Key | ZNAME=Name | ZCITY=City`,
  "  row 0: 0001 | Alpha | Here",
  "  row 1: 0002 | Beta | There",
].join("\n");
const MENU = [
  `${GRID}/mnu/menu&FIND  menu  Find...`,
  `${GRID}/mnu/menu&ZDEL  menu  Delete Entry`,
  `${GRID}/mnu/menu&ZWIDTH  menu  Optimize Width`,
].join("\n");
const cols = (id: string) => gridColumns(VIEW, id);
const actions = (posts: Post[]) => parseBatch(posts, () => undefined, cols).actions.map((x) => ("action" in x ? x.action : x));

describe("a person's grid steps as actions", () => {
  test("the grid's column ids, in the order the screen shows them", () => {
    expect(gridColumns(VIEW, GRID)).toEqual(["ZKEY", "ZNAME", "ZCITY"]);
    expect(gridColumns(VIEW, "wnd[0]/usr/cntlOTHER/shellcont/shell")).toBeUndefined();
  });

  test("a cell double-clicked: row and column from 1 in what Web GUI sends, from 0 and by id in the step", () => {
    const posts: Post[] = [
      { post: `action/53/${GRID}`, content: "row_index=2&column_index=3" },
      { post: `focus/${GRID}`, logic: "ignore" },
      { post: `action/48/${GRID}`, content: "cells=%3B" },
      { post: `action/2/${GRID}`, content: "row_index=2&column_index=3" },
      screen,
    ];
    expect(actions(posts)).toEqual([{ do: "grid", id: GRID, row: 1, col: "ZCITY", how: "double" }]);
    // The row selector (column 0): the row, no column.
    expect(actions([{ post: `action/2/${GRID}`, content: "row_index=31&column_index=0" }, screen])).toEqual([{ do: "grid", id: GRID, row: 30, how: "double" }]);
  });

  test("a grid scrolled sideways (a fixed key column, then columns 7 and 8): a cell's column by its place, not its order in the list", () => {
    const line = `${GRID}  grid  40 rows; columns on screen: 0,6-7; columns: ZKEY=Key | ZG=G | ZH=H`;
    const v = VIEW.replace(/^.*  grid  .*$/m, line);
    expect(gridColumns(v, GRID)).toEqual(["ZKEY", "", "", "", "", "", "ZG", "ZH"]);
    const at = (c: number) => parseBatch([{ post: `action/2/${GRID}`, content: `row_index=1&column_index=${c}` }, screen], () => undefined, (id) => gridColumns(v, id)).actions;
    expect(at(8)).toEqual([{ action: { do: "grid", id: GRID, row: 0, col: "ZH", how: "double" } }]);
    expect(at(1)).toEqual([{ action: { do: "grid", id: GRID, row: 0, col: "ZKEY", how: "double" } }]);
    // A column not drawn, and places that do not pair up with the names: not guessed.
    expect(at(3)).toEqual([{ unmapped: `action/2/${GRID}` }]);
    expect(gridColumns(VIEW.replace(/^.*  grid  .*$/m, `${GRID}  grid  40 rows; columns on screen: 0,6; columns: ZKEY=Key | ZG=G | ZH=H`), GRID)).toBeUndefined();
  });

  test("a column the screen before does not show is not guessed: the step is one done by hand", () => {
    expect(actions([{ post: `action/2/${GRID}`, content: "row_index=1&column_index=9" }, screen])).toEqual([{ unmapped: `action/2/${GRID}` }]);
    const none = parseBatch([{ post: `action/2/${GRID}`, content: "row_index=1&column_index=1" }, screen]).actions;
    expect(none).toEqual([{ unmapped: `action/2/${GRID}` }]);
  });

  test("a right-click opens the context menu on the cell the cursor went to; the entry is chosen next", () => {
    const right: Post[] = [
      { post: `action/53/${GRID}`, content: "row_index=1&column_index=2" },
      { post: `focus/${GRID}`, logic: "ignore" },
      { post: `action/48/${GRID}`, content: "cells=%3B" },
      { post: `action/304/${GRID}/[1]/rowcol/row[0]/cell[2]/`, content: "position=0", logic: "ignore" },
      { post: `action/12/${GRID}`, content: "" },
      { get: `state/ur/${GRID}/mnu`, logic: "inverse" },
    ];
    expect(actions(right)).toEqual([{ do: "grid", id: GRID, row: 0, col: "ZNAME", how: "context" }]);
    expect(actions([{ post: `focus/${GRID}`, logic: "ignore" }, { post: `action/4/${GRID}/mnu/menu&FIND` }, screen])).toEqual([{ do: "select", id: `${GRID}/mnu/menu&FIND` }]);
    // S/4HANA: the cursor marked "ignore", the cells selected as a range (action/50); the grid in a docking container.
    const dock = "wnd[0]/shellcont/shell";
    const s4 = parseBatch(
      [
        { post: `action/53/${dock}`, content: "row_index=3&column_index=2", logic: "ignore" },
        { post: `focus/${dock}`, logic: "ignore" },
        { post: `action/50/${dock}`, content: "top_left_column_index=2&top_left_row_index=3&bottom_right_column_index=2&bottom_right_row_index=3" },
        { post: `action/12/${dock}`, content: "" },
      ],
      () => undefined,
      () => ["ZKEY", "ZNAME"],
    ).actions;
    expect(s4).toEqual([{ action: { do: "grid", id: dock, row: 2, col: "ZNAME", how: "context" } }]);
    // No cell under the cursor: where the menu opened is not known.
    expect(actions([{ post: `action/12/${GRID}`, content: "" }])).toEqual([{ unmapped: `action/12/${GRID}` }]);
  });

  test("the grid scrolled by the person is no step: a replay scrolls to the row it acts on", () => {
    expect(actions([{ post: `action/61/${GRID}`, content: "position=30" }, { post: `action/710/${GRID}`, content: "position=30&fragments=30%2C43%3B" }, { get: `state/ur/${GRID}` }])).toEqual([]);
  });
});

describe("watching a person use a grid's context menu", () => {
  test("the right-click is a step of its own, read on the screen it opened; then the entry", async () => {
    let view = VIEW;
    let send: (body: string) => void = () => {};
    const steps: ObservedStep[] = [];
    const watch = new PersonWatch(
      {
        look: async () => view,
        settle: async () => {},
        requests: (on) => ((send = on), () => {}),
        rate: (a: Action, v: string) => assessAction(a, v, []),
      },
      () => false,
      (s) => void steps.push(s),
    );
    await watch.start();
    view = `${VIEW}\n${MENU}`;
    send(JSON.stringify([{ post: `action/53/${GRID}`, content: "row_index=2&column_index=1" }, { post: `action/12/${GRID}`, content: "" }, { get: `state/ur/${GRID}/mnu`, logic: "inverse" }]));
    await new Promise((r) => setTimeout(r, 20));
    view = `${VIEW}\nWINDOW wnd[1]  "Find"`;
    send(JSON.stringify([{ post: `action/4/${GRID}/mnu/menu&FIND` }, screen]));
    await watch.stop();
    expect(steps.map((s) => s.action)).toEqual([
      { do: "grid", id: GRID, row: 1, col: "ZKEY", how: "context" },
      { do: "select", id: `${GRID}/mnu/menu&FIND` },
    ]);
    // Rated on the screen before each: the menu entry on the screen that shows it open.
    expect(steps.map((s) => s.risk)).toEqual(["navigate", "navigate"]);
    expect(steps[1]?.before).toContain("menu&FIND  menu  Find...");
  });
});

describe("the guard on a replayed context menu (writes off)", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const judged = (a: Action, view: string) => {
    const action = normalizeAction(a);
    return decide(off, action, assessAction(action, view, []));
  };

  test("opening the menu runs; an entry that only finds runs; an entry that deletes is refused", () => {
    expect(judged({ do: "grid", id: GRID, row: 1, col: "ZKEY", how: "context" }, VIEW).run).toBe(true);
    expect(judged({ do: "select", id: `${GRID}/mnu/menu&FIND` }, `${VIEW}\n${MENU}`).run).toBe(true);
    const del = judged({ do: "select", id: `${GRID}/mnu/menu&ZDEL` }, `${VIEW}\n${MENU}`);
    expect(del.run).toBe(false);
    // A code that is not ALV's known one is judged by its text, and fails closed.
    expect(judged({ do: "select", id: `${GRID}/mnu/menu&ZWIDTH` }, `${VIEW}\n${MENU}`).run).toBe(false);
  });

  test("a safe code without & (PICK, ENTR, E), an ALV code with a writing text, or a tree's menu: judged by the text, refused", () => {
    const entry = (id: string, text: string) => judged({ do: "select", id }, `${VIEW}\n${id}  menu  ${text}`);
    expect(entry(`${GRID}/mnu/menuPICK`, "Delete Entry").run).toBe(false);
    expect(entry(`${GRID}/mnu/menuENTR`, "Post Document").run).toBe(false);
    expect(entry(`${GRID}/mnu/menuE`, "Save").run).toBe(false);
    expect(entry(`${GRID}/mnu/menuPICK`, "Release").run).toBe(false);
    expect(entry(`${GRID}/mnu/menu&DETAIL`, "Delete").run).toBe(false);
    const TREE = "wnd[0]/usr/cntlTREE/shellcont/shell";
    const tree = (code: string, text: string) => judged({ do: "select", id: `${TREE}/mnu/menu${code}` }, `${VIEW}\n${TREE}  tree  Nodes\n${TREE}/mnu/menu${code}  menu  ${text}`);
    expect(tree("PICK", "Delete Node").run).toBe(false);
    expect(tree("&FIND", "Delete Node").run).toBe(false);
    // The grid's own &DETAIL with its own words still runs.
    expect(entry(`${GRID}/mnu/menu&DETAIL`, "Details").run).toBe(true);
  });

  test("an entry of a menu that is not open is not ruled safe", () => {
    expect(judged({ do: "select", id: `${GRID}/mnu/menu&ZDEL` }, VIEW).run).toBe(false);
  });
});

describe("exporting a context menu step", () => {
  const t: SapTest = {
    format: FORMAT,
    name: "context menu",
    recorded: { at: "", surface: "webgui", actor: "person" },
    start: {},
    variables: {},
    steps: [
      { action: { do: "okcode", value: "/nZT16" } },
      { action: { do: "grid", id: GRID, row: 1, col: "ZKEY", how: "context" }, observed: true },
      { action: { do: "select", id: `${GRID}/mnu/menu&FIND` }, observed: true },
    ],
  };
  test("SAP GUI scripting: the cell, contextMenu, then the entry by its function code on the grid", () => {
    const vbs = exportTest(t, "vbs").text;
    expect(vbs).toContain(`session.findById("${GRID}").setCurrentCell 1, "ZKEY"`);
    expect(vbs).toContain(`session.findById("${GRID}").contextMenu`);
    expect(vbs).toContain(`session.findById("${GRID}").selectContextMenuItem "&FIND"`);
  });
  test("the words say right-click", () => {
    expect(exportTest(t, "gherkin").text).toContain("right-click row 2, column ZKEY");
  });
});
