/**
 * A recorded step that selects a grid's column ("grid" with "col" and no "row": Web GUI clicks the column's header,
 * SAP GUI scripting calls selectColumn) is exported as that, not as a step on row 0 of the grid.
 */
import { describe, expect, test } from "bun:test";
import { exportTest } from "../../src/record/export/index.js";
import { FORMAT, parseTest } from "../../src/record/format.js";

const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
const screen = { transaction: "ZT05", program: "ZLIST", screen: "0500", title: "Synthetic List of Orders" };
const recorded = (steps: unknown[]) =>
  parseTest(JSON.stringify({ format: FORMAT, name: "totals", recorded: { at: "2026-12-23T00:00:00.000Z", surface: "sapgui" }, start: screen, variables: {}, steps }));
const COLUMN = { action: { do: "grid", id: GRID, col: "NETWR", how: "select" }, on: screen };
const ROW = { action: { do: "grid", id: GRID, row: 2, col: "NETWR", how: "select" }, on: screen };

describe("export of a step that selects a grid's column", () => {
  test("VBS: selectColumn, and no cell or row of the grid", () => {
    const out = exportTest(recorded([COLUMN]), "vbs").text;
    expect(out).toContain(`session.findById("${GRID}").selectColumn "NETWR"`);
    expect(out).not.toContain("setCurrentCell");
    expect(out).not.toContain("selectedRows");
  });
  test("in words (Gherkin): the column, not row 1", () => {
    const out = exportTest(recorded([COLUMN]), "gherkin").text;
    expect(out).toContain("select column NETWR of the list");
    expect(out).not.toContain("row 1");
  });
  test("a step on a row is exported as before", () => {
    const vbs = exportTest(recorded([ROW]), "vbs").text;
    expect(vbs).toContain(`session.findById("${GRID}").setCurrentCell 2, "NETWR"`);
    expect(vbs).toContain(`session.findById("${GRID}").selectedRows = "2"`);
    expect(exportTest(recorded([ROW]), "gherkin").text).toContain("select row 3, column NETWR of the list");
  });
});
