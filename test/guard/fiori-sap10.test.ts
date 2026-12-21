/**
 * SAP-10, Fiori: what a press runs besides its text. A "javascript:" address runs its script on the click; a row or
 * a tile runs its press handler; choosing an entry of a SelectDialog confirms the dialog. Each ran under
 * SAP_WRITE=off as a navigation. Synthetic control facts.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { assessAction } from "../../src/fiori/risk.js";
import type { ControlFacts } from "../../src/fiori/ui5.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const EN = { language: "en-US" };
const run = (f: ControlFacts) => {
  const action = normalizeAction({ do: "press", id: f.id });
  const a = assessAction(action, f, EN);
  return { risk: a.risk, run: decide(off, action, a, false, true).run };
};
const selectDialog = (title: string) => ({ type: "sap.m.Dialog", title, text: "", kind: "sap.m.SelectDialog" });

describe("Fiori: a press runs more than its text says", () => {
  test('a "javascript:" address that does something is a write; one that does nothing leaves it to the handlers', () => {
    for (const href of ["javascript:approve(4711)", "JavaScript:document.forms[0].submit()", " java\tscript:post()", "javascript:%61pprove()"])
      expect([href, run({ type: "sap.m.Link", id: "l1", text: "4711", href })]).toEqual([href, { risk: "commit", run: false }]);
    for (const href of ["javascript:void(0)", "javascript:", "javascript:;", "javascript:void 0"])
      expect([href, run({ type: "sap.m.Link", id: "l1", text: "4711", href }).run]).toEqual([href, true]);
  });
  test("a row or a tile whose press handler is named for a write is a write", () => {
    for (const [type, handler] of <[string, string][]>[
      ["sap.m.ColumnListItem", "onApproveItem"],
      ["sap.m.ColumnListItem", "onReleaseOrder"],
      ["sap.m.StandardListItem", "handleCancelInvoice"],
      ["sap.ui.table.Row", "onPostDocument"],
      ["sap.m.GenericTile", "onSubmitAll"],
    ])
      expect([handler, run({ type, id: "r1", text: "4711", handlers: [handler] })]).toEqual([handler, { risk: "commit", run: false }]);
    for (const handler of ["onItemPress", "onNavToDetail", "handleRowSelect"]) expect([handler, run({ type: "sap.m.ColumnListItem", id: "r1", text: "4711", handlers: [handler] }).run]).toEqual([handler, true]);
  });
  test("an entry of a SelectDialog named for a write or an act confirms that write; a value list only picks", () => {
    for (const title of ["Assign Processor", "Release To", "Reject with Reason", "Forward and Assign"])
      expect([title, run({ type: "sap.m.StandardListItem", id: "s1", text: "Smith", dialog: selectDialog(title) })]).toEqual([title, { risk: "commit", run: false }]);
    for (const title of ["Select Currency", "Company Code"]) expect([title, run({ type: "sap.m.StandardListItem", id: "s1", text: "EUR", dialog: selectDialog(title) }).run]).toEqual([title, true]);
  });
});
