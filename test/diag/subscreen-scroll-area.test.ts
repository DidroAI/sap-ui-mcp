/**
 * The elements of a subscreen that scrolls on its own carry its area and SAP's scroll position (DiagElement.scroll):
 * the DIAG surface scrolls SAP GUI's subscreen with the wheel to a place it knows before it clicks there, since SAP
 * GUI scrolls such a subscreen by itself (to the cursor) unknown to SAP.
 */
import { describe, expect, test } from "bun:test";
import { DiagDecoder } from "../../src/diag/decoder.js";
import { areaLevel, areaName, elem, elementList, END, message, RESET, screenHead, scrollState, windowStart } from "./build.js";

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
});
