/**
 * A classic list's line by "row" in a recording, exported as VBS: the server finds the line's cell (scrolling to it,
 * SAP-253); a script has cell ids only, which count rows on the screen. Exported as a TODO, never as the list's own
 * focus (before, "setFocus" on wnd[0]/usr and F2 double-clicked whatever line the cursor was on).
 */
import { describe, expect, test } from "bun:test";
import { exportTest } from "../../src/record/export/index.js";
import type { SapTest } from "../../src/record/format.js";

const t = (action: Record<string, unknown>): SapTest =>
  ({ format: "sap-gui-test/1", name: "list", recorded: { at: "2026-12-25T00:00:00Z", surface: "sapgui" }, start: {}, variables: {}, steps: [{ action }] }) as unknown as SapTest;

describe("VBS export: a list's line by row", () => {
  test("a double-click on row 36 of the list is a TODO, not a double-click on the list", () => {
    const vbs = exportTest(t({ do: "dblclick", id: "wnd[0]/usr", row: 36 }), "vbs").text;
    expect(vbs).toContain("it is on row 36 of the list");
    expect(vbs).not.toContain('findById("wnd[0]/usr").setFocus');
  });

  test("a cell id of the list is exported as it is", () => {
    const vbs = exportTest(t({ do: "dblclick", id: "wnd[0]/usr/lbl[1,5]" }), "vbs").text;
    expect(vbs).toContain('findById("wnd[0]/usr/lbl[1,5]").setFocus');
  });
});
