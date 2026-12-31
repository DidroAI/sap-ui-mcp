/**
 * The Web Dynpro view and its ids (SAP-61 stage 2), without Chrome: handles of stable ids, which control a handle
 * means, the view of a read screen, behind a popup, a long table, sap_look with an id.
 */
import { describe, expect, test } from "bun:test";
import { compact } from "../../../src/view/compact.js";
import { STUB_ROWS, VIEW_BUDGET } from "../../../src/core/reads.js";
import type { WdaFacts } from "../../../src/surfaces/webdynpro/facts.js";
import { namesSid, resolveWda, wdaHandles } from "../../../src/core/webdynpro-ids.js";
import type { WdaControl, WdaPage } from "../../../src/surfaces/webdynpro/page.js";
import { wdaControlView, wdaFind, wdaIds, wdaView } from "../../../src/surfaces/webdynpro/view.js";

const P = "fpm_ovp_component./ztest/order";

describe("handles of stable ids", () => {
  test("the last segment when it is unique, else as many of the last as make it so", () => {
    const h = wdaHandles([`${P}:page_header.fpm_ca_toolbar_element_id_2`, `${P}:page_footer.fpm_ca_toolbar_element_id_2`, `${P}:page_footer.btn_cancel`]);
    expect([...h.values()]).toEqual(["page_header.fpm_ca_toolbar_element_id_2", "page_footer.fpm_ca_toolbar_element_id_2", "btn_cancel"]);
  });
  test("a number after a segment belongs to it", () => {
    expect([...wdaHandles([`${P}:v_init.inp_order.1`, `${P}:v_init.inp_order_label`]).values()]).toEqual(["inp_order.1", "inp_order_label"]);
  });
  test("a GUID is cut to the shortest end, else start, of 8 or more that stays unique; a name or number around it stays", () => {
    const sids = [
      "f.v:form.fgl2_5e7a0c3d9b2f4e61a08c7d4220ac4711",
      "f.v:form.fgl2_5e7a0c3d9b2f4e61a08c7d4220aa4711.1",
      // Older systems: the GUIDs share their end.
      "f.v:form.fgl2_7c3d2f110a1b2c3de10000000a000042",
      "f.v:form.fgl2_8d3d2f110a1b2c3de10000000a000042",
      "f.v:list._genp_0000000000001ed0a0b0c0d0e1f2a3b4_fpm_ce",
    ];
    expect([...wdaHandles(sids).values()]).toEqual(["fgl2_20ac4711", "fgl2_20aa4711.1", "fgl2_7c3d2f11", "fgl2_8d3d2f11", "_genp_e1f2a3b4_fpm_ce"]);
  });
  test("a handle names a stable id: whole segments from the end, a GUID by its end or start, in any case", () => {
    const sid = "f.v:form.fgl2_5e7a0c3d9b2f4e61a08c7d4220ac4711.1";
    for (const h of ["fgl2_20ac4711.1", "form.fgl2_20ac4711.1", "fgl2_5e7a0c3d.1", "FGL2_20ac4711.1", sid]) expect([h, namesSid(sid, h)]).toEqual([h, true]);
    // Not part of a segment, not a GUID cut shorter than 8, not without its number, not with another separator.
    for (const h of ["20ac4711.1", "fgl2_4711.1", "fgl2_20ac4711", "form:fgl2_20ac4711.1", "orm.fgl2_20ac4711.1"]) expect([h, namesSid(sid, h)]).toEqual([h, false]);
  });
  test("resolve: the one control, none, or the several it names (never a guess)", () => {
    const sids = [`${P}:page_header.fpm_ca_toolbar_element_id_2`, `${P}:page_footer.fpm_ca_toolbar_element_id_2`];
    expect(resolveWda(sids, "page_footer.fpm_ca_toolbar_element_id_2")).toEqual({ sid: sids[1] as string });
    expect(resolveWda(sids, "fpm_ca_toolbar_element_id_2")).toEqual({ several: sids });
    expect(resolveWda(sids, "fpm_ca_toolbar_element_id_9")).toEqual({ none: true });
    expect(resolveWda(sids, "WD0736")).toEqual({ none: true });
  });
});

const facts: WdaFacts = { wda: true, app: "/ZTEST/ORDER", config: "/ZTEST/ORDER", title: "Display Test Order 4711", language: "EN", client: "100", system: "", logon: false };
const button = (sid: string, label: string, states: string[] = []): WdaControl => ({ sid, dom: "WD01", kind: "button", label, states });
const field = (sid: string, label: string, value: string, states = ["edit"]): WdaControl => ({ sid, dom: "WD02", kind: "field", label, value, states });
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i, cells: [`${4711 + i}`, i % 2 ? "Open" : ""] }));
const table = (sid: string, n: number): WdaControl => ({ sid, dom: "WD03", kind: "table", label: "Orders", states: [], table: { cols: ["Order", "Status", "Note"], rows: rows(n), total: n, first: 0, visible: 10, tree: false } });

describe("the view", () => {
  test("header, windows, controls; a control without a stable id by its place", () => {
    const page: WdaPage = {
      ms: 1,
      windows: [
        { name: "main", title: "", controls: [button(`${P}:page_header.btn_edit`, "Edit", ["Ctrl+E"]), { sid: "", dom: "WD09", kind: "section", label: "Header", states: [] }, field(`${P}:v.inp_carrier`, "Carrier", "ZT01", ["edit", "required", "f4"]), button("", "Refresh")] },
      ],
    };
    expect(wdaView(facts, page, { system: "ZTS (100)" }).split("\n")).toEqual([
      "WEBDYNPRO /ZTEST/ORDER  SYSTEM ZTS (100)",
      'WINDOW main  "Display Test Order 4711"',
      "btn_edit  button  Edit  (Ctrl+E)",
      "SECTION Header",
      'inp_carrier  field  Carrier = "ZT01"  (edit, required, f4)',
      "main/btn[0]  button  Refresh",
    ]);
  });
  test("a text area's lines are on one line, \\n between them, as Web GUI writes a text", () => {
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [field("f.v:form.remark", "Remark", 'Call first\r\nthen "write"\n\nBye')] }] };
    expect(wdaView(facts, page, {}).split("\n")).toContain(`remark  field  Remark = "Call first\\nthen 'write'\\n\\nBye"  (edit)`);
  });

  test("a section with nothing under it says nothing; messages on one line at the end of their window", () => {
    const page: WdaPage = {
      ms: 1,
      windows: [
        {
          name: "main",
          title: "",
          controls: [{ sid: "", dom: "", kind: "message", label: "E", value: "Enter a carrier", states: [] }, { sid: "", dom: "", kind: "section", label: "Empty", states: [] }, { sid: "", dom: "", kind: "section", label: "Data", states: [] }, field("v.inp_a", "A", "1"), { sid: "", dom: "", kind: "message", label: "W", value: "Late", states: [] }],
        },
      ],
    };
    expect(wdaView(facts, page).split("\n").slice(2)).toEqual(["SECTION Data", 'inp_a  field  A = "1"  (edit)', "MESSAGES  E: Enter a carrier; W: Late"]);
  });
  test("SAP-157: Lightspeed's error page over the app is the first line after the header; one it cannot read says so", () => {
    const page: WdaPage = { ms: 0, error: "500 Internal Server Error Invalid value in OPTION field", windows: [{ name: "main", title: "", controls: [field("v.inp_a", "A", "1")] }] };
    expect(wdaView(facts, page).split("\n").slice(1, 3)).toEqual([
      "ERROR PAGE  \"500 Internal Server Error Invalid value in OPTION field\"  Web Dynpro shows this server error over the app, which takes no input now: start the app again.",
      `WINDOW main  "${facts.title}"`,
    ]);
    expect(wdaView(facts, { ...page, error: "" })).toContain("ERROR PAGE  (its text cannot be read: sap_screenshot shows it)");
    expect(wdaView(facts, { ms: 0, windows: page.windows })).not.toContain("ERROR PAGE");
  });
  test("a dropdown shows its entries up to DROPDOWN_OPTIONS, then their number; the full view all of them", () => {
    const many = Array.from({ length: 20 }, (_, i) => `Entry ${i}`);
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [{ sid: "v.ddlb", dom: "", kind: "dropdown", label: "Type", value: "Entry 0", states: ["edit"], options: many }] }] };
    expect(wdaView(facts, page)).toContain('ddlb  dropdown  Type = "Entry 0"  (edit)  (20 options)');
    expect(wdaView(facts, page, { compact: false })).toContain(`v.ddlb  dropdown  Type = "Entry 0"  (edit)  20 options: ${many.join(", ")}`);
  });
  test("a view longer than the budget cuts the longest table to its first rows, with the call that reads the others", () => {
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [table("v.orders", 120), table("v.small", 3)] }] };
    const v = wdaView(facts, page, { maxChars: 1000 }).split("\n");
    expect(v.filter((l) => l.startsWith("  row ")).length).toBe(STUB_ROWS + 3);
    expect(v).toContain(`  ... ${120 - STUB_ROWS} more rows of orders are left out to keep the view short: sap_look {"id":"orders","rows":"${STUB_ROWS}-119"} reads them`);
    // Within the budget, nothing is cut.
    expect(wdaView(facts, page).length).toBeLessThan(VIEW_BUDGET);
    expect(wdaView(facts, page).split("\n").filter((l) => l.startsWith("  row ")).length).toBe(123);
    // An empty column is named once; rows not drawn are said.
    expect(v).toContain('orders  table  "Orders"  rows 120 (visible 10); columns: Order | Status; empty: Note');
  });
  test("rows the table has and does not draw are said", () => {
    const t = table("v.orders", 5);
    if (t.table) t.table.total = 40;
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [t] }] };
    expect(wdaView(facts, page)).toContain("  ... 35 more rows not drawn (shown: 0 to 4)");
  });
  test("the logon page, a page that could not be read", () => {
    expect(wdaView({ ...facts, logon: true }, undefined)).toContain("NOTE this is the SAP logon page.");
    expect(wdaView(facts, undefined)).toContain("NOTE the screen could not be read");
    expect(wdaView({ ...facts, app: "", config: "" }, { ms: 0, windows: [{ name: "main", title: "", controls: [] }] })).toStartWith("WEBDYNPRO ?\n");
  });
  test("ids: handles over all windows; places counted per window and kind", () => {
    const yes = button("", "Yes");
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [button("", "Back"), field("", "X", "")] }, { name: "popup1", title: "Q", controls: [yes, button("", "No")] }] };
    expect([...wdaIds(page).values()]).toEqual(["main/btn[0]", "main/fld[0]", "popup1/btn[0]", "popup1/btn[1]"]);
  });
  test("sap_look with an id: the control, by its handle, its stable id or its place; an unknown or ambiguous one is refused", () => {
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [button(`${P}:a.btn_x`, "X"), button(`${P}:b.btn_x`, "Y"), table("v.orders", 3), button("", "Z")] }] };
    expect(wdaControlView(page, "orders").split("\n")).toHaveLength(4);
    expect(wdaControlView(page, "a.btn_x")).toBe("a.btn_x  button  X");
    expect(wdaControlView(page, "main/btn[0]")).toBe("main/btn[0]  button  Z");
    expect(() => wdaControlView(page, "btn_x")).toThrow('"btn_x" names 2 controls on this screen: a.btn_x, b.btn_x. Use one of these ids.');
    expect(() => wdaControlView(page, "btn_y")).toThrow('No control "btn_y" on this screen (closest:');
  });
  test("wdaFind: the control an action names, its id and window; a DOM id of one rendering is refused with the reason", () => {
    const yes = button("", "Yes");
    const x = button(`${P}:a.btn_x`, "X");
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [x, button(`${P}:b.btn_y`, "Y")] }, { name: "popup1", title: "Q", controls: [yes] }] };
    expect(wdaFind(page, "btn_x")).toEqual({ c: x, id: "btn_x", window: "main" });
    expect(wdaFind(page, `${P}:A.BTN_X`)).toEqual({ c: x, id: "btn_x", window: "main" });
    expect(wdaFind(page, "POPUP1/btn[0]")).toEqual({ c: yes, id: "popup1/btn[0]", window: "popup1" });
    expect(() => wdaFind(page, "WD0736")).toThrow("\"WD0736\" is Web Dynpro's id of one rendering: it changes with every round trip. Use an id from sap_look.");
    expect(() => wdaFind(page, "popup2/btn[0]")).toThrow('No control "popup2/btn[0]" on this screen');
    // A place id without its window: the closest ids are given whole, never as the id refused (live, 2026-12-06).
    expect(() => wdaFind(page, "btn[0]")).toThrow('No control "btn[0]" on this screen (closest: popup1/btn[0],');
  });
  test("compact() of the server leaves the lines as they are", () => {
    const page: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [button("v.btn", "Go"), table("v.orders", 3)] }, { name: "popup1", title: "Q", controls: [button("", "Yes")] }] };
    const v = wdaView(facts, page);
    expect(compact(v, { numbers: false })).toBe(v);
  });
});
