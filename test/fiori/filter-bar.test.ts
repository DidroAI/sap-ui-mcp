/**
 * The filter bar in one call (bench 2026-12-07: about 1 turn a run went to "Adapt Filters", and a date range
 * could not be set): a set on a filter that is not in the bar puts it there and types into it; a range of
 * dates or numbers is typed as UI5 takes a range in a filter ("a...b"); Backspace or Delete on a filter's
 * token is a read (P2P-05: it was refused). Synthetic controls (test/helpers/fiori-fixtures.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { assessAction } from "../../src/fiori/risk.js";
import { type ControlFacts, ui5Control, ui5Look } from "../../src/fiori/ui5.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const SFB = "fin.ar.lineitems.display.SmartFilterBar";
afterEach(removePage);

/** A smart filter bar with Customer in the bar and Journal Entry Date only in "Adapt Filters". */
function bar() {
  const sfb = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBar", id: SFB, isA: ["sap.ui.comp.filterbar.FilterBar"] });
  const shown: Record<string, boolean> = { Customer: true, DocumentDate: false };
  const field = (name: string) =>
    new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: `${SFB}-filterItemControl_BASIC-${name}`, isA: ["sap.m.MultiInput", "sap.m.InputBase"], parent: sfb, props: { value: "", editable: true }, methods: { getTokens: () => [] } });
  const customer = field("Customer");
  const date = field("DocumentDate");
  const item = (name: string, label: string, control: FakeControl) =>
    new FakeControl({
      type: "sap.ui.comp.smartfilterbar.SmartFilterBarFilterGroupItem",
      id: `__item_${name}`,
      isA: ["sap.ui.comp.filterbar.FilterItem", "sap.ui.comp.filterbar.FilterGroupItem"],
      parent: sfb,
      methods: { getLabel: () => label, getControl: () => control, getVisibleInFilterBar: () => shown[name], setVisibleInFilterBar: ((v: boolean) => void (shown[name] = v)) as never },
    });
  // The label SmartFilterBar draws for a filter: its id ends with the field's name too.
  const label = new FakeControl({ type: "sap.m.Label", id: `${SFB}-filterItem-_BASIC-DocumentDate`, isA: ["sap.m.Label"], parent: sfb, props: { text: "Journal Entry Date" } });
  return { controls: [sfb, item("Customer", "Customer", customer), customer, item("DocumentDate", "Journal Entry Date", date), label, date], shown, date };
}

describe("a set on a filter of a smart filter bar", () => {
  test("a filter only in Adapt Filters is put in the bar, then typed into", () => {
    const b = bar();
    installPage(b.controls);
    const first = ui5Control({ handle: "filterItemControl_BASIC-DocumentDate", op: "fill", value: "01/01/2019" });
    expect(first).toMatchObject({ status: "SHOWN" });
    expect(b.shown.DocumentDate).toBe(true);
    const again = ui5Control({ handle: "filterItemControl_BASIC-DocumentDate", op: "fill", value: "01/01/2019" });
    expect(again.status).toBe("TARGET");
    expect(again.text).toBeUndefined();
  });

  test('a range of dates or numbers is typed "a...b"; text and a single value stay as written', () => {
    installPage(bar().controls);
    const typed = (value: string) => ui5Control({ handle: `${SFB}-filterItemControl_BASIC-Customer`, op: "fill", value }).text;
    expect(typed("01/01/2019 - 12/31/2019")).toBe("01/01/2019...12/31/2019");
    expect(typed("2019-01-01 – 2019-12-31")).toBe("2019-01-01...2019-12-31");
    expect(typed("100 to 200")).toBe("100...200");
    expect(typed("1..5")).toBe("1...5");
    for (const v of ["EWM17-CU01", "A - B", "2019-01-01", "01/01/2019...12/31/2019", "Ship to party"]) expect([v, typed(v)]).toEqual([v, undefined]);
  });

  test("a filter that takes values from its value help only: the value goes through its token validator, as typed", () => {
    const b = bar();
    const added: string[] = [];
    const tokens: { getText: () => string }[] = [];
    Object.assign(b.date, {
      getValueHelpOnly: () => true,
      _aTokenValidators: [(a: { text: string }) => (/^\d\d\/\d\d\/\d{4}\.\.\.\d\d\/\d\d\/\d{4}$/.test(a.text) ? { getText: () => a.text } : undefined)],
      addToken: (t: { getText: () => string }) => void tokens.push(t),
      fireTokenUpdate: (e: { addedTokens: { getText: () => string }[] }) => void added.push(...e.addedTokens.map((t) => t.getText())),
    });
    b.shown.DocumentDate = true;
    installPage(b.controls);
    const r = ui5Control({ handle: "DocumentDate", op: "fill", value: "01/01/2019 - 12/31/2019" });
    expect(r).toMatchObject({ status: "DONE", note: expect.stringContaining('added "01/01/2019...12/31/2019" (a range)') });
    expect(added).toEqual(["01/01/2019...12/31/2019"]);
    expect(tokens.length).toBe(1);
    // A value the validator does not take: said, and nothing added.
    expect(ui5Control({ handle: "DocumentDate", op: "fill", value: "last year" })).toMatchObject({ status: "NOTFIT", note: expect.stringContaining("takes values from its value help only") });
    expect(tokens.length).toBe(1);
  });

  test("the guard judges it a filter field: it runs under SAP_WRITE=off", () => {
    installPage(bar().controls);
    const action = normalizeAction({ do: "set", id: "filterItemControl_BASIC-DocumentDate", value: "01/01/2019 - 12/31/2019" });
    const a = assessAction(action, ui5Control({ handle: "filterItemControl_BASIC-DocumentDate", op: "facts" }).facts);
    expect(a.risk).toBe("read");
    expect(decide(off, action, a).run).toBe(true);
  });

  test("through the driver: one set shows the filter and types the range; the answer says both", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const b = bar();
    o.world.controls = b.controls;
    o.world.draw = () => {};
    const said = await o.driver.act(normalizeAction({ do: "set", id: "filterItemControl_BASIC-DocumentDate", value: "01/01/2019 - 12/31/2019" }));
    expect(said).toContain("put in the filter bar");
    expect(said).toContain('typed "01/01/2019...12/31/2019"');
    expect(o.world.inputs).toContain(`fill ${SFB}-filterItemControl_BASIC-DocumentDate 01/01/2019...12/31/2019`);
    expect(b.shown.DocumentDate).toBe(true);
  });
});

describe("the filters not in the bar", () => {
  test("the view says how many; the bar read alone lists each with an id a set takes", () => {
    const b = bar();
    const sfb = b.controls[0] as FakeControl;
    sfb.getAllFilterItems = () => b.controls.filter((c) => c.getId().startsWith("__item_"));
    installPage(b.controls);
    expect(ui5Look({ compact: true })).toContain('FILTERS 1 more in "Adapt Filters", not in the bar: sap_look {"id":"SmartFilterBar"} lists them; a set on one puts it in the bar');
    const alone = ui5Look({ compact: true, id: SFB });
    expect(alone).toContain("NOT IN THE BAR (a set on one puts it there): Journal Entry Date #DocumentDate");
    expect(ui5Control({ handle: "DocumentDate", op: "facts" }).facts?.id).toBe(`${SFB}-filterItemControl_BASIC-DocumentDate`);
  });
});

describe("Backspace and Delete on a token", () => {
  const token = (more: Partial<ControlFacts>): ControlFacts => ({ type: "sap.m.Token", id: "__token5", text: "12/06/2025...12/06/2026", ...more });
  const judge = (key: string, focused: ControlFacts) => {
    const action = normalizeAction({ do: "key", key });
    const a = assessAction(action, undefined, { focused });
    return [a.risk, decide(off, action, a).run];
  };
  test("on a filter's token: it runs under SAP_WRITE=off; on a button or a row: refused", () => {
    for (const key of ["Backspace", "Delete"]) {
      expect(judge(key, token({ inFilterBar: true }))).toEqual(["navigate", true]);
      expect(judge(key, { type: "sap.m.Button", id: "__button3", text: "Delete", inFilterBar: true })).toEqual(["commit", false]);
      expect(judge(key, { type: "sap.m.StandardListItem", id: "__item3", text: "Standard PO (NB)", inValueHelp: true })).toEqual(["commit", false]);
    }
  });
  test('set "" on a filter clears its tokens, a read', () => {
    let tokens = [{ getText: () => "12/06/2025...12/06/2026" }];
    const date = new FakeControl({
      type: "sap.ui.comp.smartfilterbar.SFBMultiInput",
      id: `${SFB}-filterItemControl_BASIC-PurchaseOrderDate`,
      isA: ["sap.m.MultiInput", "sap.m.InputBase"],
      parent: new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBar", id: SFB }),
      props: { value: "", editable: true },
      methods: { getTokens: () => tokens, removeAllTokens: () => void (tokens = []) },
    });
    installPage([date]);
    const action = normalizeAction({ do: "set", id: "PurchaseOrderDate", value: "" });
    expect(decide(off, action, assessAction(action, ui5Control({ handle: "PurchaseOrderDate", op: "facts" }).facts)).run).toBe(true);
    expect(ui5Control({ handle: "PurchaseOrderDate", op: "fill", value: "" })).toMatchObject({ status: "DONE", note: expect.stringContaining('removed 1 value ("12/06/2025...12/06/2026")') });
    expect(tokens).toEqual([]);
  });
});
