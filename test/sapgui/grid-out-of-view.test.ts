/**
 * SAP GUI fills an ALV grid's rows as they come into view: a row the grid has
 * never shown can read as a stand-in, the row's number in every cell from the
 * third on (SAP-98: ECC VA05, row 68 of 71 read "0000000069"; WE02 the same).
 * The host (ps/host-lib.ps1, Windows only) reads rows out of view by bringing
 * them into view a page at a time, then puts the grid back. The fake SAP GUI
 * plays such a row (fake-sapgui.wsc, `unshown`), and e2e.mjs checks the read
 * through the shipped host on Windows; here the source is held to it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const lib = readFileSync(join(import.meta.dir, "../../src/sapgui/ps/host-lib.ps1"), "utf8");
const fn = (name: string) => {
  const at = lib.indexOf(`function ${name}(`);
  return at < 0 ? "" : lib.slice(at, lib.indexOf("\nfunction ", at + 1));
};

describe("host-lib.ps1: a grid's rows out of view are read in view", () => {
  const rows = fn("Grid-Rows");
  const shell = fn("Shell-Facts");
  const grid = shell.slice(shell.indexOf("if ($sub -eq 'GridView')"), shell.indexOf("elseif ($sub -eq 'Tree')"));

  test("the grid read goes through Grid-Rows, not cell by cell from the first row shown", () => {
    expect(grid).toContain("Grid-Rows $o $first $end $cols $rows");
    expect(grid).not.toContain("GetCellValue");
  });

  test("a row out of view: FirstVisibleRow, Wait-Ready, FindById, the position read back, then its cells", () => {
    expect(rows.length).toBeGreaterThan(0);
    const set = rows.indexOf("S $o 'FirstVisibleRow' $r");
    const wait = rows.indexOf("Wait-Ready $script:ses", set);
    const find = rows.indexOf("$o = G $script:ses 'FindById' @($id)", wait);
    const back = rows.indexOf("$nf = T $o 'FirstVisibleRow'", find);
    const cell = rows.indexOf("G $o 'GetCellValue' @($r, $c)", back);
    expect([set, wait, find, back, cell].every((i) => i > 0)).toBe(true);
    expect(set < wait && wait < find && find < back && back < cell).toBe(true);
  });

  test("the grid goes back to the row it showed, and a grid that does not move is read as it is", () => {
    expect(rows).toContain("S $o 'FirstVisibleRow' $back");
    expect(rows.indexOf("S $o 'FirstVisibleRow' $back")).toBeGreaterThan(rows.indexOf("GetCellValue"));
    // Held by an error in the status bar: no endless tries, the rows are still read.
    expect(rows).toContain("$held = $true");
  });

  test("the fake plays the stand-in row, and e2e checks the first read through the shipped host", () => {
    const fake = readFileSync(join(import.meta.dir, "fake-sapgui.wsc"), "utf8");
    expect(fake).toContain("g.unshown");
    const world = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/world.json"), "utf8"));
    expect(JSON.stringify(world)).toContain('"unshown":[48]');
    const e2e = readFileSync(join(import.meta.dir, "e2e.mjs"), "utf8");
    expect(e2e).toContain("row 48: 4748 | 01.02.2005 | 4900.00");
  });
});
