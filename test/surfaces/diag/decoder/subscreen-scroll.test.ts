/**
 * The elements of a subscreen that scrolls on its own carry its area and SAP's scroll position (DiagElement.scroll):
 * the DIAG surface scrolls SAP GUI's subscreen with the wheel to a place it knows before it clicks there, since SAP
 * GUI scrolls such a subscreen by itself (to the cursor) unknown to SAP. An update SAP sends after it scrolled moves
 * the elements it kept with it (the last part of this file).
 */
import { describe, expect, test } from "bun:test";
import { DiagDecoder } from "../../../../src/surfaces/diag/decoder/decoder.js";
import { diagView } from "../../../../src/surfaces/diag/decoder/view.js";
import { areaLevel, areaName, elem, elementList, END, message, RESET, screenHead, scrollState, tableControl, windowStart } from "./build.js";

const page = (first: number, update: boolean, rows = 14) =>
  message([
    ...(update ? [windowStart({ rows: 20, cols: 100, update: true })] : screenHead({ tcode: "XD01", program: "SAPMF02D", dynpro: "7000", title: "Create Customer: General Data" })),
    RESET,
    areaLevel(3, 4, 0, 90, 6),
    areaName("ADDRESS", "SAPLSZA1", "0300"),
    scrollState(rows, 90, first, 0, 6, 90),
    elementList(elem.label(2, 1, "Name"), elem.field(2, 22, "", { width: 20 }), elem.name(2, 22, "ADDR1_DATA-NAME1"), elem.field(12, 22, "EN", { width: 2 }), elem.name(12, 22, "ADDR1_DATA-LANGU")),
    END,
  ]);

const find = (d: DiagDecoder, name: string) => d.screen()?.windows[0]?.elements.find((e) => e.name === name);

describe("an element of a subscreen that scrolls on its own", () => {
  test("carries the subscreen's area, its content's rows and SAP's scroll position", () => {
    const d = new DiagDecoder();
    d.push(1, page(0, false));
    expect(find(d, "ADDR1_DATA-LANGU")?.scroll).toEqual({ top: 4, bottom: 10, left: 0, right: 90, by: 0, rows: 14 });
    expect(find(d, "ADDR1_DATA-LANGU")?.row).toBe(16);
  });
  test("after SAP's next screen scrolled it, the position moved with it (the update's kept elements too)", () => {
    const d = new DiagDecoder();
    d.push(1, page(0, false));
    d.push(1, page(8, true));
    const langu = find(d, "ADDR1_DATA-LANGU");
    expect(langu?.row).toBe(8);
    expect(langu?.scroll?.by).toBe(8);
    // Its row with nothing scrolled is the same.
    expect((langu?.row ?? 0) + (langu?.scroll?.by ?? 0)).toBe(16);
    expect(d.screen()?.windows[0]?.elements.find((e) => e.text === "Name")?.scroll?.by).toBe(8);
  });
  test("a subscreen whose content fits its area carries none", () => {
    const d = new DiagDecoder();
    d.push(1, page(0, false, 6));
    expect(find(d, "ADDR1_DATA-NAME1")?.scroll).toBeUndefined();
  });
  test("an element outside any such subscreen carries none", () => {
    const d = new DiagDecoder();
    d.push(1, message([...screenHead({ tcode: "XD01", program: "SAPMF02D", dynpro: "7000", title: "T" }), RESET, elementList(elem.field(2, 22, "", { width: 20 }), elem.name(2, 22, "RF02D-KUNNR")), END]));
    expect(find(d, "RF02D-KUNNR")?.scroll).toBeUndefined();
  });
  test("a table control in it carries the subscreen's too (XD01's taxes on its billing tab), not its own lines", () => {
    const table = tableControl({ program: "SAPMF02D", name: "TCTRL_STEUERN", title: "", columns: [{ name: "KNVI-ALAND", title: "Country", width: 3 }, { name: "KNVI-TAXKD", title: "Tax classification", width: 1 }], rows: [{ values: ["AR", ""] }, { values: ["DE", ""] }], total: 8 });
    const d = new DiagDecoder();
    d.push(1, message([...screenHead({ tcode: "XD01", program: "SAPMF02D", dynpro: "7000", title: "T" }), RESET, areaLevel(3, 4, 0, 90, 6), areaName("BILLING", "SAPMF02D", "7350"), scrollState(14, 90, 2, 0, 6, 90), areaLevel(5, 10, 1, 60, 4), areaName("TCTRL_STEUERN", "SAPMF02D", "7350"), ...table, END]));
    const t = d.screen()?.windows[0]?.tables[0];
    expect(t?.scroll).toEqual({ top: 4, bottom: 10, left: 0, right: 90, by: 2, rows: 14 });
    // Its row: 4 + 10 - 2.
    expect(t?.row).toBe(12);
  });
});

/**
 * XD01's address tab scrolls on its own. Live 2026-11-26: after the wheel and Enter, SAP answered with an update
 * (only what changed): the fields at their new rows, the labels not sent again. The labels and frames were kept
 * at their old rows beside the fields at the new ones (the language twice, the country under "Name"). Kept
 * elements of a container that moved now move with it, and are marked scrolled out of view where they leave it.
 */
describe("an update after a subscreen scrolled", () => {
  const page = (first: number, update: boolean, labels: boolean) =>
    message([
      ...(update ? [windowStart({ rows: 20, cols: 100, update: true })] : screenHead({ tcode: "XD01", program: "SAPMF02D", dynpro: "7000", title: "Create Customer: General Data" })),
      RESET,
      areaLevel(3, 4, 0, 90, 6),
      areaName("ADDRESS", "SAPLSZA1", "0300"),
      scrollState(14, 90, first, 0, 6, 90),
      elementList(
        ...(labels ? [elem.label(2, 1, "Name")] : []),
        elem.field(2, 22, "", { width: 20 }),
        elem.name(2, 22, "ADDR1_DATA-NAME1"),
        ...(labels ? [elem.label(12, 1, "Language")] : []),
        elem.field(12, 22, "EN", { width: 2 }),
        elem.name(12, 22, "ADDR1_DATA-LANGU"),
      ),
      END,
    ]);

  test("kept labels move with the container, and scroll out of view with it", () => {
    const d = new DiagDecoder();
    d.push(1, page(0, false, true));
    let v = diagView(d.screen() as never).split("\n");
    expect(v).toContain('r6  Name  ADDR1_DATA-NAME1@22=[]');
    expect(v).toContain('r16 (scrolled out of view)  Language  ADDR1_DATA-LANGU@22=[EN]');
    d.push(1, page(8, true, false));
    v = diagView(d.screen() as never).split("\n");
    expect(v).toContain('r8  Language  ADDR1_DATA-LANGU@22=[EN]');
    expect(v).toContain('r-2 (scrolled out of view)  Name  ADDR1_DATA-NAME1@22=[]');
    expect(v.filter((l) => l.includes("Language"))).toHaveLength(1);
  });
});
