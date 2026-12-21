/**
 * Recorded check kinds beyond a value (SAP-47 a): visible, editable, checked, the status bar's message type, and a
 * grid cell named by its row's cells. Each is marked only when it holds, judged at replay, and written by every
 * export that can say it (sap-ts, Playwright, VBS, Cloud ALM, Gherkin); an export that cannot says so in the file.
 * Synthetic sessions only.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { exportTest } from "../../src/record/export/index.js";
import { checkProblem, type Check, parseTest, type SapTest, serializeTest } from "../../src/record/format.js";
import { evaluate } from "../../src/record/checks.js";
import { parseScreen } from "../../src/record/screen.js";
import { Recorder } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { GRID, RowsSap } from "../helpers/rows-fakes.js";
import { openTestPage } from "../helpers/shared-chrome.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const on = policyFromEnv({ SAP_WRITE: "on" });

async function session(sap: FakeSap | RowsSap, actions: Action[]) {
  const rec = new Recorder({ dir: await tmp("kinds-"), auto: false, by: "test", pollMs: 1 });
  const d = sap.driver();
  await rec.start(d, d.info, "kinds");
  for (const a of actions) {
    const action = normalizeAction(a);
    await rec.act(d, action, "navigate", () => d.act(action));
  }
  return { rec, d, done: async () => (await rec.stop(), parseTest(serializeTest(await rec.load("kinds")))) };
}

describe("marking the new check kinds", () => {
  test("visible, editable, checked and statusType: as they are now, or as given; refused when they do not hold", async () => {
    const sap = new FakeSap();
    const { rec, d, done } = await session(sap, [{ do: "okcode", value: "/nZA01" }]);
    expect(await rec.assert(d, { check: "visible", id: "ctxtZORD-KUNNR" })).toContain('"Customer" (wnd[0]/usr/ctxtZORD-KUNNR) is visible');
    expect(await rec.assert(d, { check: "editable", id: "ctxtZORD-KUNNR" })).toContain("is editable");
    expect(await rec.assert(d, { check: "checked", id: "chkZORD-RUSH", equals: "false" })).toContain("is not checked");
    expect(await rec.assert(d, { check: "visible", id: "btnNOT-THERE", equals: "false" })).toContain("is not visible");
    await expect(rec.assert(d, { check: "editable", id: "ctxtZORD-KUNNR", equals: "false" })).rejects.toThrow("is editable; expected it not to be editable");
    await expect(rec.assert(d, { check: "checked", id: "chkZORD-RUSH", contains: "t" })).rejects.toThrow('takes "equals"');
    await expect(rec.assert(d, { check: "visible", id: "btnNOT-THERE" })).rejects.toThrow("No control btnNOT-THERE");
    await expect(rec.assert(d, { check: "statusType" })).rejects.toThrow("no status bar message");
    const save: Action[] = [
      { do: "set", id: "ctxtZORD-KUNNR", value: "2200" },
      { do: "key", key: 0 },
    ];
    for (const a of save) await rec.act(d, normalizeAction(a), "navigate", () => d.act(normalizeAction(a)));
    await rec.act(d, normalizeAction({ do: "key", key: 11 }), "commit", () => d.act(normalizeAction({ do: "key", key: 11 })));
    expect(await rec.assert(d, { check: "statusType" })).toContain('message type is "S"');
    await expect(rec.assert(d, { check: "statusType", equals: "e" })).rejects.toThrow('is not "E"');
    const t = await done();
    expect(t.steps[0]?.expect?.map((c) => [c.check, c.value])).toEqual([
      ["visible", "true"],
      ["editable", "true"],
      ["checked", "false"],
      ["visible", "false"],
    ]);
    expect(t.steps.at(-1)?.expect).toEqual([{ check: "statusType", op: "equals", value: "S" }]);
    // They replay: the same screens give the same answers.
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    expect(r.steps[0]?.passed).toContain('"Customer" (wnd[0]/usr/ctxtZORD-KUNNR) is editable');
  });

  test("editable on a checkbox: open unless the screen says read-only; a control that does not say is refused", async () => {
    const sap = new FakeSap();
    const { rec, d, done } = await session(sap, [{ do: "okcode", value: "/nZA01" }]);
    expect(await rec.assert(d, { check: "editable", id: "chkZORD-RUSH" })).toContain('is editable');
    await expect(rec.assert(d, { check: "editable", id: "chkZORD-RUSH", equals: "false" })).rejects.toThrow("is editable; expected it not to be");
    await expect(rec.assert(d, { check: "editable", id: "wnd[0]/tbar[0]/btn[3]" })).rejects.toThrow("the screen does not say whether it takes input");
    const t = await done();
    const c = t.steps[0]?.expect?.[0] as Check;
    expect(c).toMatchObject({ value: "true", type: "checkbox" });
    // Locked since: the check fails, it does not pass on a box nobody can tick.
    const box = (state: string) => parseScreen(`TRANSACTION ZA01  PROGRAM Z  SCREEN 100\nWINDOW wnd[0]  "x"\nwnd[0]/usr/chkZORD-RUSH  checkbox  [ ] Rush order${state}`);
    expect(evaluate(box(""), c, {}).ok).toBe(true);
    expect(evaluate(box("  (read-only)"), c, {})).toMatchObject({ ok: false, text: expect.stringContaining("is not editable; expected it to be") });
    expect(exportTest(t, "playwright").text).toContain("// FIXME check not exported: editable wnd[0]/usr/chkZORD-RUSH");
  });

  test("a cell: its row by number now becomes the row's cells; at replay after sorting it is the same row's cell", async () => {
    const sap = new RowsSap();
    const { rec, d, done } = await session(sap, [{ do: "okcode", value: "/nZL05" }]);
    expect(await rec.assert(d, { check: "cell", id: GRID, row: 1, col: "NETWR" })).toContain('column NETWR of the row with VBELN=0002, KUNNR=C2 in');
    expect(await rec.assert(d, { check: "cell", id: GRID, row: { KUNNR: "C1" }, col: "Order", equals: "0001" })).toContain("is \"0001\"");
    await expect(rec.assert(d, { check: "cell", id: GRID, row: { KUNNR: "C1" }, col: "Order", equals: "9" })).rejects.toThrow('is not "9"');
    await expect(rec.assert(d, { check: "cell", id: GRID, row: { NOPE: "1" }, col: "Order" })).rejects.toThrow('has no column "NOPE"');
    await expect(rec.assert(d, { check: "cell", id: GRID, col: "Order" })).rejects.toThrow('needs "row"');
    await expect(rec.assert(d, { check: "field", id: GRID, col: "Order" })).rejects.toThrow('go with check "cell"');
    const t = await done();
    expect(t.steps[0]?.expect?.[0]).toMatchObject({ check: "cell", id: GRID, row: { VBELN: "0002", KUNNR: "C2" }, col: "NETWR", op: "equals", value: "20.00" });
    sap.sortBy("NETWR", true);
    expect((await replay(sap.driver(), on, t, { pollMs: 1 })).passed).toBe(true);
    sap.orders.find((o) => o.VBELN === "0002")!.NETWR = "21.00";
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(r.steps[0]?.failures.join(" ")).toContain('is not "20.00" (it is "21.00")');
  });
});

describe("the file", () => {
  const c = (x: Partial<Check>): Check => ({ check: "field", op: "equals", value: "", ...x }) as Check;
  test("each kind holds what it needs", () => {
    expect(checkProblem(c({ check: "visible", id: "X", value: "true" }))).toBeUndefined();
    expect(checkProblem(c({ check: "visible", value: "true" }))).toContain('needs "id"');
    expect(checkProblem(c({ check: "editable", id: "X", value: "yes" }))).toContain('"true" or "false"');
    expect(checkProblem(c({ check: "statusType", value: "X" }))).toContain("S, I, W, E or A");
    expect(checkProblem(c({ check: "cell", id: "G", col: "A", value: "1" }))).toContain('needs "row"');
    expect(checkProblem(c({ check: "status", row: { A: "1" }, value: "1" }))).toContain('"row" and "col" go with a cell check');
    const t: SapTest = { format: "sap-gui-test/1", name: "x", recorded: { at: "2026-12-21T00:00:00Z", surface: "webgui" }, start: {}, variables: {}, steps: [{ expect: [c({ check: "checked", id: "X", value: "1" })] }] };
    expect(() => parseTest(JSON.stringify(t))).toThrow("step 1: expect.0: a checked check");
  });
});

/** A recording with one check of each kind, on Web GUI ids. */
function allKinds(): SapTest {
  return parseTest(
    JSON.stringify({
      format: "sap-gui-test/1",
      name: "kinds",
      recorded: { at: "2026-12-21T00:00:00Z", surface: "webgui", system: "XYZ", client: "100" },
      start: { transaction: "ZL05" },
      variables: { order: { value: "0002" } },
      steps: [
        {
          action: { do: "okcode", value: "/nZL05" },
          expect: [
            { check: "visible", id: "wnd[0]/usr/ctxtZ-A", label: "Customer", op: "equals", value: "true" },
            { check: "visible", id: "wnd[0]/usr/btnZ-DEL", op: "equals", value: "false", type: "button" },
            { check: "editable", id: "wnd[0]/usr/ctxtZ-A", label: "Customer", op: "equals", value: "false" },
            { check: "checked", id: "wnd[0]/usr/chkZ-RUSH", label: "Rush", op: "equals", value: "true", type: "checkbox" },
            { check: "statusType", op: "equals", value: "W" },
            { check: "cell", id: GRID, row: { VBELN: "${order}" }, col: "NETWR", op: "equals", value: "20.00" },
          ],
        },
      ],
    }),
  );
}

describe("exports carry each kind", () => {
  test("sap-ts: the SDK's matchers, the cell through the row's cells", () => {
    const out = exportTest(allKinds(), "sap-ts").text;
    expect(out).toContain('await expect(sap.field("wnd[0]/usr/ctxtZ-A")).toBeVisible();');
    expect(out).toContain('await expect(sap.field("wnd[0]/usr/btnZ-DEL")).not.toBeVisible();');
    expect(out).toContain('await expect(sap.field("wnd[0]/usr/ctxtZ-A")).toBeReadOnly();');
    expect(out).toContain('await expect(sap.field("wnd[0]/usr/chkZ-RUSH")).toBeChecked();');
    expect(out).toContain('await expect(sap.status()).toHaveType("W");');
    expect(out).toContain(`expect((await sap.grid("${GRID}").row({"VBELN":vars.order}).cell("NETWR")).trim()).toBe("20.00");`);
  });

  test("Playwright: visible, editable, checked and the message type; the grid cell is a FIXME", () => {
    const out = exportTest(allKinds(), "playwright").text;
    expect(out).toContain('await expect(sid(page, "wnd[0]/usr/ctxtZ-A"), "Customer").toBeVisible();');
    expect(out).toContain('await expect(sid(page, "wnd[0]/usr/btnZ-DEL"), "wnd[0]/usr/btnZ-DEL").toBeHidden();');
    expect(out).toContain('expect(await editable(sid(page, "wnd[0]/usr/ctxtZ-A")), "Customer").toBe(false);');
    expect(out).toContain("async function editable(field: Locator)");
    expect(out).toContain('expect((await sid(page, "wnd[0]/usr/chkZ-RUSH").getAttribute("aria-checked")) === "true", "Rush").toBe(true);');
    expect(out).toContain('expect(await statusType(page), "status bar message type").toBe("W");');
    expect(out).toContain("async function statusType(page: Page)");
    expect(out).toContain("// FIXME check not exported: cell NETWR of the row with VBELN=${order}");
    // A spec without those kinds has no helpers it does not use.
    const plain = allKinds();
    plain.steps[0]!.expect = [];
    expect(exportTest(plain, "playwright").text).not.toContain("async function editable");
  });

  test.skipIf(!process.env.SAP_TEST_CHROME)("Playwright: the editable helper reads a dropdown as the reader does, in a browser", async () => {
    const out = exportTest(allKinds(), "playwright").text;
    const from = out.indexOf("async function editable(");
    const js = new Bun.Transpiler({ loader: "ts" }).transformSync(out.slice(from, out.indexOf("\n}\n", from) + 3));
    const editable = new Function(`${js}; return editable;`)() as (field: unknown) => Promise<boolean>;
    const { context, page } = await openTestPage();
    try {
      await page.setContent(`
        <span class="lsField lsField--list"><input id="open" ct="CB" readonly value="English"></span>
        <span class="lsField lsField--list lsField--readonly"><input id="locked" ct="CB" readonly value="English"></span>
        <span class="lsField"><input id="field" value="1"></span>
        <span class="lsField"><input id="ro" readonly value="1"></span>
        <span class="lsField"><input id="aria" aria-readonly="true" value="1"></span>
        <span class="lsField"><input id="off" disabled value="1"></span>`);
      const got: Record<string, boolean> = {};
      for (const id of ["open", "locked", "field", "ro", "aria", "off"]) got[id] = await editable(page.locator(`#${id}`));
      expect(got).toEqual({ open: true, locked: false, field: true, ro: false, aria: false, off: false });
    } finally {
      await context.close();
    }
  });

  test("VBS: SAP GUI scripting's own properties, the cell by GetCellValue on the row RowOf finds", () => {
    const out = exportTest(allKinds(), "vbs").text;
    expect(out).toContain('Expect 1, "Customer visible", LCase(CStr(Not (session.findById("wnd[0]/usr/ctxtZ-A", False) Is Nothing))), "equals", "true"');
    expect(out).toContain('Expect 1, "Customer editable", LCase(CStr(session.findById("wnd[0]/usr/ctxtZ-A").Changeable)), "equals", "false"');
    expect(out).toContain('Expect 1, "Rush checked", LCase(CStr(session.findById("wnd[0]/usr/chkZ-RUSH").Selected)), "equals", "true"');
    expect(out).toContain('Expect 1, "statusType", session.findById("wnd[0]/sbar").MessageType, "equals", "W"');
    expect(out).toContain(`GetCellValue(RowOf(1, session.findById("${GRID}"), Array("VBELN"), Array(v_order)), "NETWR"), "equals", "20.00"`);
    expect(out).toContain("Function RowOf(n, grid, cols, vals)");
  });

  test("Cloud ALM and Gherkin: each in a tester's words", () => {
    const g = exportTest(allKinds(), "gherkin").text;
    expect(g).toContain('Then the field "Customer" (Z-A) is shown');
    expect(g).toContain("And the button Z-DEL is not shown");
    expect(g).toContain('And the field "Customer" (Z-A) cannot be changed');
    expect(g).toContain('And the checkbox "Rush" (Z-RUSH) is ticked');
    expect(g).toContain("And the status bar shows a warning");
    expect(g).toContain('And in the list GRID, the row where VBELN is <order>: column NETWR is "20.00"');
    const calm = exportTest(allKinds(), "calm").text;
    expect(calm).toContain("The status bar shows a warning.");
    expect(calm).toContain('the row where VBELN is <order>: column NETWR is \\"20.00\\"');
  });
});
