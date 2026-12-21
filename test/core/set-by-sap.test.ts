/**
 * Fields SAP changed by itself after the agent's entry (bench 2026-12-08, MD-05/MD-02: Fiori set "Automatic Purchase
 * Order Allowed" after the purchasing group changed; the agent read it as its own unrequested effect and asked). The
 * diff still shows the change, marked "(set by SAP)"; what the agent entered is not marked. Synthetic views.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { sameControl, SET_BY_SAP, SET_BY_SAP_MEANS } from "../../src/core/diff.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { Views } from "../../src/core/views.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const fioriPage = (group: string, auto: boolean, more: string[] = []) =>
  [
    "FIORI  Synthetic-manage  system XYZ/100",
    "PAGE Plant 1 (P1) - Synthetic Product - Plant (#Synthetic-manage&/Plant)",
    ...Array.from({ length: 12 }, (_, i) => `    Input #F${i}::Field-input "Field ${i}": "v${i}" (f4)`),
    `    Input #PurchasingGroup::Field-input "Purchasing Group": "${group}" (f4) {ctx:/C_Plant(P='1')}`,
    `    CheckBox #IsAutoPO::Field-cBoxBool "Automatic Purchase Order Allowed": ${auto ? "[x] checked" : "[ ] unchecked"}`,
    '    CheckBox #IsSourceList::Field-cBoxBool "Source List Required": [ ] unchecked',
    ...more,
  ].join("\n");

const gui = (type: string, org: string, box: boolean, state = "edit") =>
  [
    "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "Synthetic Order: Overview"',
    "okcd  command-field",
    ...Array.from({ length: 10 }, (_, i) => `ctxtZHDR-F${i}  field  Field ${i} = "v${i}"  (${state})`),
    `ctxtZHDR-TYPE  field  Order Type = "${type}"  (${state})`,
    `ctxtZHDR-ORG  field  Sales Organization = "${org}"  (${state})`,
    `chkZHDR-FLAG  checkbox  [${box ? "x" : " "}] Complete delivery`,
    "lblZHDR-TEXT  label  Some text",
  ].join("\n");

/** A view given to `s` after the actions, as an action's answer. */
function after(v: Views, view: string, ...actions: Parameters<Views["ran"]>[1][]): string {
  for (const a of actions) v.ran("s", a);
  return v.acted("s", view);
}

describe("Views: what SAP set by itself, in one answer", () => {
  test("Fiori: the field the agent set is not marked; the box SAP ticked after it is, and the mark is explained once", () => {
    const v = new Views();
    v.present("s", fioriPage("003", false), true);
    const d = after(v, fioriPage("001", true), { do: "set", id: "PurchasingGroup::Field-input", value: "001" }, { do: "key", key: "Enter" });
    expect(d.split("\n").slice(1)).toEqual([
      '~     Input #PurchasingGroup::Field-input "Purchasing Group": "001" (f4) {ctx:/C_Plant(P=\'1\')}',
      `~     CheckBox #IsAutoPO::Field-cBoxBool "Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`,
      SET_BY_SAP_MEANS,
    ]);
  });

  test("Fiori: a smart field set by its wrapper's id, a field written with #: still the agent's", () => {
    const v = new Views();
    v.present("s", fioriPage("003", false), true);
    expect(after(v, fioriPage("001", false), { do: "set", id: "#PurchasingGroup::Field" }, { do: "key", key: "Enter" })).not.toContain(SET_BY_SAP);
  });

  test("Fiori: a line whose state or binding changed, not its value, is not marked", () => {
    const v = new Views();
    const before = fioriPage("003", false);
    v.present("s", before, true);
    const d = after(v, before.replace('"Field 3": "v3" (f4)', '"Field 3": "v3" (read-only) (f4) {ctx:/C_Other(P=\'2\')}'), { do: "key", key: "Enter" });
    expect(d).toContain('"Field 3"');
    expect(d).not.toContain(SET_BY_SAP);
  });

  test("SAP GUI style: a field and a box SAP changed are marked, the agent's field is not; a label is never", () => {
    const v = new Views();
    v.present("s", gui("", "1000", false).replace("Some text", "Old"), true);
    const d = after(v, gui("OR", "1010", true), { do: "set", id: "wnd[0]/usr/ctxtZHDR-TYPE", value: "OR" }, { do: "key", key: 0 });
    expect(d.split("\n").slice(1)).toEqual([
      '~ ctxtZHDR-TYPE  field  Order Type = "OR"  (edit)',
      `~ ctxtZHDR-ORG  field  Sales Organization = "1010"  (edit)  ${SET_BY_SAP}`,
      `~ chkZHDR-FLAG  checkbox  [x] Complete delivery  ${SET_BY_SAP}`,
      "~ lblZHDR-TEXT  label  Some text",
      SET_BY_SAP_MEANS,
    ]);
  });

  test("a field set by its SAP name is the agent's (a refused Save after it ran nothing); a read-only total SAP sums is not marked", () => {
    const v = new Views();
    const screen = (po: string, total: string) => gui("", "1000", false).replace("lblZHDR-TEXT  label  Some text", `txtVBKD-BSTKD  field  Purch. Order No. = "${po}"  (edit)\ntxtZHDR-SUM  field  Total = "${total}"  (read-only)`);
    v.present("s", screen("", "0,00"), true);
    // DIAG flow va02 (test/sapgui-diag/flows.ts): set by name, then Save, refused, never ran.
    const d = after(v, screen("PO-0002", "125,40"), { do: "set", id: "VBKD-BSTKD", value: "PO-0002" }, { do: "key", key: 0 });
    expect(d).toContain('Purch. Order No. = "PO-0002"');
    expect(d).toContain('Total = "125,40"');
    expect(d).not.toContain(SET_BY_SAP);
  });

  test("fields that only closed for input are not marked (folded as before)", () => {
    const v = new Views();
    v.present("s", gui("", "1000", false), true);
    const d = after(v, gui("", "1000", false, "read-only"), { do: "key", key: 0 });
    expect(d).not.toContain(SET_BY_SAP);
    expect(d).toContain("fields closed for input");
  });
});

describe("sameControl", () => {
  test("the same id, a path or app prefix, a part inside or around it", () => {
    expect(sameControl("ctxtZHDR-TYPE", "ctxtZHDR-TYPE")).toBe(true);
    expect(sameControl("ctxtZHDR-TYPE", "wnd[0]/usr/ctxtZHDR-TYPE")).toBe(true);
    expect(sameControl("PurchasingGroup::Field-input", "app-x--PurchasingGroup::Field-input")).toBe(true);
    expect(sameControl("PurchasingGroup::Field-input", "PurchasingGroup::Field")).toBe(true);
    expect(sameControl("PurchasingGroup::Field", "#PurchasingGroup::Field-input")).toBe(true);
  });
  test("a field by its SAP name, the view's id with its type before it", () => {
    expect(sameControl("txtVBKD-BSTKD", "VBKD-BSTKD")).toBe(true);
    expect(sameControl("ctxtACGL_HEAD-BLDAT", "ACGL_HEAD-BLDAT")).toBe(true);
    expect(sameControl("wnd[0]/usr/chkZHDR-FLAG", "ZHDR-FLAG")).toBe(true);
    expect(sameControl("txtVBKD-BSTKD", "KD-BSTKD")).toBe(false);
    expect(sameControl("lblVBKD-BSTKD", "VBKD-BSTKD")).toBe(false);
  });
  test("ids the SAP GUI resolver takes nearly right: another type, a criterion's name, its field without the report's prefix", () => {
    expect(sameControl("txtRF05L-BELNR", "ctxtRF05L-BELNR")).toBe(true);
    expect(sameControl("wnd[0]/usr/txtRF05L-BELNR", "ctxtRF05L-BELNR")).toBe(true);
    expect(sameControl("ctxtMS_MATNR-LOW", "MS_MATNR")).toBe(true);
    expect(sameControl("ctxtMS_MATNR-LOW", "ctxtMS_MATNR")).toBe(true);
    expect(sameControl("ctxtMS_WERKS-LOW", "WERKS-LOW")).toBe(true);
    expect(sameControl("ctxtMS_MATNR-HIGH", "ctxtMS_MATNR")).toBe(false);
    expect(sameControl("ctxtMS_WERKS-HIGH", "WERKS-LOW")).toBe(false);
    expect(sameControl("txtRF05L-BELNR", "ctxtRF05L-BELNR2")).toBe(false);
  });
  test("another control is not", () => {
    expect(sameControl("ctxtZHDR-TYPE", "ctxtZHDR-TYP")).toBe(false);
    expect(sameControl("IsAutoPO::Field-cBoxBool", "PurchasingGroup::Field-input")).toBe(false);
    expect(sameControl("x", "")).toBe(false);
  });
});

const v0 = fioriPage("003", false);
const v1 = fioriPage("001", true);

describe("Views: the actions since the last view", () => {
  test("set, then Enter: SAP's change is marked", () => {
    const v = new Views();
    v.present("s", v0, true);
    v.ran("s", { do: "set", id: "PurchasingGroup::Field-input", value: "001" });
    v.ran("s", { do: "key", key: "Enter" });
    const d = v.acted("s", v1);
    expect(d).toStartWith("CHANGED 2 of");
    expect(d).toContain(`"Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`);
    expect(d).not.toContain(`"001" (f4) {ctx:/C_Plant(P='1')}  ${SET_BY_SAP}`);
  });

  test("Enter alone, after the set went out in an earlier answer: SAP's change is marked", () => {
    const v = new Views();
    v.present("s", v0, true);
    v.ran("s", { do: "key", key: 0 });
    expect(v.acted("s", v1)).toContain(SET_BY_SAP);
  });

  test("a press among the actions: nothing is marked", () => {
    const v = new Views();
    v.present("s", v0, true);
    v.ran("s", { do: "set", id: "PurchasingGroup::Field-input", value: "001" });
    v.ran("s", { do: "press", id: "btnDefaults" });
    v.ran("s", { do: "key", key: "Enter" });
    expect(v.acted("s", v1)).not.toContain(SET_BY_SAP);
  });

  test("no action since the last view (a look): nothing is marked, and a view given starts over", () => {
    const v = new Views();
    v.present("s", v0, true);
    expect(v.present("s", v1)).not.toContain(SET_BY_SAP);
    v.ran("s", { do: "key", key: "Enter" });
    v.present("s", v0);
    // The Enter was before the view just given: the next diff counts no action.
    expect(v.present("s", v1)).not.toContain(SET_BY_SAP);
  });

  test("set in one call, Enter in the next: the value SAP formatted is still the agent's", () => {
    const v = new Views();
    v.present("s", gui("", "1000", false), true);
    v.ran("s", { do: "set", id: "ctxtZHDR-TYPE", value: "or" });
    expect(v.acted("s", gui("or", "1000", false))).not.toContain(SET_BY_SAP);
    v.ran("s", { do: "key", key: 0 });
    const d = v.acted("s", gui("OR", "1010", false));
    expect(d).toContain('~ ctxtZHDR-TYPE  field  Order Type = "OR"  (edit)\n');
    expect(d).toContain(`Sales Organization = "1010"  (edit)  ${SET_BY_SAP}`);
    // The Enter sent it: a later Enter that changes it again is SAP's.
    v.ran("s", { do: "key", key: 0 });
    expect(v.acted("s", gui("ZOR", "1010", false))).toContain(`Order Type = "ZOR"  (edit)  ${SET_BY_SAP}`);
  });

  test("set, then a look: the look marks nothing", () => {
    const v = new Views();
    v.present("s", gui("", "1000", false), true);
    v.ran("s", { do: "set", id: "ctxtZHDR-TYPE", value: "OR" });
    v.acted("s", gui("OR", "1000", false));
    expect(v.present("s", gui("OR", "1010", false))).not.toContain(SET_BY_SAP);
  });

  test("a failed action: its effects are not known, nothing is marked", () => {
    const v = new Views();
    v.present("s", v0, true);
    v.ran("s", { do: "set", id: "PurchasingGroup::Field-input" });
    v.ran("s", { do: "failed" });
    expect(v.acted("s", v1)).not.toContain(SET_BY_SAP);
  });
});

describe("sap_act on a Fiori page (fake surface)", () => {
  test("set and Enter in one call: the answer marks the box SAP ticked, not the field set", async () => {
    const fiori = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [fiori], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    fiori.add(
      { id: "chrome:1", system: "XYZ", transaction: "Synthetic-manage" },
      {
        view: v0,
        assess: (x) => ({ risk: "navigate", reason: x.do }),
        onAct: (x, s) => {
          if (x.do === "key") s.view = v1;
        },
      },
    );
    expect((await call("sap_look")).error).toBe(false);
    const r = await call("sap_act", { actions: [{ do: "set", id: "PurchasingGroup::Field-input", value: "001" }, { do: "key", key: "Enter" }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain(`"Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`);
    expect(r.text.match(/ {2}\(set by SAP\)$/gm)).toHaveLength(1);
    expect(r.text).toEndWith(SET_BY_SAP_MEANS);
    // A look right after: nothing ran since, nothing changed.
    expect((await call("sap_look")).text).not.toContain(SET_BY_SAP);
  });
});

/**
 * MD-05 (bench 2026-12-08): the agent sees the Purchasing section (box unchecked), sets purchasing group and MRP
 * controller with Enter; the answer shows the MRP Data section, without the box; SAP ticked it. Only selecting
 * Purchasing again shows it: it is SAP's, marked, though first seen again after a section select.
 */
type Section = "Purchasing" | "MRP Data";
const plantPage = (o: { section: Section; group: string; mrp: string; auto: boolean; title?: string }) => {
  const purchasing = [
    'ObjectPageSection #PurchaseProcurement::Section "Purchasing"' + (o.section === "Purchasing" ? " (selected)" : ""),
    '  ObjectPageSubSection #PurchaseProcurement::SubSection "Purchasing"',
    `    Input #PurchasingGroup::Field-input "Purchasing Group": "Group ${o.group} (${o.group})" (f4) {ctx:/C_Plantproc(P='1710')}`,
    `    CheckBox #IsAutoPurOrdCreationAllowed::Field-cBoxBool "Automatic Purchase Order Allowed": ${o.auto ? "[x] checked" : "[ ] unchecked"}`,
    '    CheckBox #IsSourceListRequired::Field-cBoxBool "Source List Required": [ ] unchecked',
    '    Input #TaxIndicator::Field-input "Tax Indicator": (f4)',
  ];
  const mrp = [
    'ObjectPageSection #MrpGenData::Section "MRP Data"' + (o.section === "MRP Data" ? " (selected)" : ""),
    '  ObjectPageSubSection #MRPData::SubSection "MRP Data"',
    `    Input #MRPResponsible::Field-input "MRP Controller": "Controller (${o.mrp})" (f4)`,
    ...Array.from({ length: 14 }, (_, i) => `    Input #Lot${i}::Field-input "Lot field ${i}": "${i}"`),
  ];
  return [
    "FIORI  Material-manage  system XYZ/100  user U",
    `PAGE ${o.title ?? "Plant 1 US (1710)"} - RM15 - Plant (#Material-manage&/C_Product(Product='RM15',IsActiveEntity=false)/to)`,
    "DRAFT this page is a draft",
    'ObjectPageHeader #objectPageHeader objectTitle="Plant 1 US" objectSubtitle="1710"',
    `SECTIONS General Information | ${o.section === "Purchasing" ? "Purchasing (selected) | MRP Data" : "Purchasing | MRP Data (selected)"}  (select one by its title: {"do":"select","id":"General Information"})`,
    ...(o.section === "Purchasing" ? [...purchasing, ...mrp.slice(0, 3)] : mrp),
    'Button #footerObjectPageBackTo "Apply"',
  ].join("\n");
};
const A = plantPage({ section: "Purchasing", group: "003", mrp: "MZ1", auto: false });
const B = plantPage({ section: "MRP Data", group: "002", mrp: "002", auto: true });
const C = plantPage({ section: "Purchasing", group: "002", mrp: "002", auto: true });
const setBoth = [
  { do: "set", id: "PurchasingGroup::Field-input", value: "002" },
  { do: "key", key: "Enter" },
  { do: "set", id: "MRPResponsible::Field-input", value: "002" },
  { do: "key", key: "Enter" },
];
const marked = (t: string) => t.split("\n").filter((l) => l.endsWith(`  ${SET_BY_SAP}`));

describe("Views: what SAP set, first seen again after a section select, a tab or a scroll", () => {
  test("MD-05: the box SAP ticked on Enter is marked when the section is selected again; the agent's fields are not", () => {
    const v = new Views();
    v.present("s", A, true);
    const b = after(v, B, ...setBoth);
    expect(marked(b)).toEqual([]);
    const c = after(v, C, { do: "select", id: "Purchasing" });
    expect(marked(c).map((l) => l.replace(/^[~+] /, ""))).toEqual([`    CheckBox #IsAutoPurOrdCreationAllowed::Field-cBoxBool "Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`]);
    expect(c).toContain(SET_BY_SAP_MEANS);
    // Seen now: it is not marked again.
    expect(after(v, B, { do: "select", id: "MRP Data" })).not.toContain(SET_BY_SAP);
    expect(after(v, C, { do: "select", id: "Purchasing" })).not.toContain(SET_BY_SAP);
  });

  test("the same, when the answer is the whole page: the line is marked in it", () => {
    const v = new Views();
    v.present("s", A, true);
    after(v, B, ...setBoth);
    // Another page in between (the whole page is the answer), back to the same page.
    v.ran("s", { do: "select", id: "Purchasing" });
    const c = v.acted("s", C, true);
    expect(c).toStartWith("This is the whole screen.");
    expect(marked(c)).toEqual([`    CheckBox #IsAutoPurOrdCreationAllowed::Field-cBoxBool "Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`]);
  });

  test("a field never seen before on the page is not marked", () => {
    const v = new Views();
    v.present("s", B.replace("Purchasing | MRP Data (selected)", "Purchasing | MRP Data (selected)"), true);
    after(v, plantPage({ section: "MRP Data", group: "002", mrp: "002", auto: true }), { do: "set", id: "MRPResponsible::Field-input", value: "002" }, { do: "key", key: "Enter" });
    expect(after(v, C, { do: "select", id: "Purchasing" })).not.toContain(SET_BY_SAP);
  });

  test("a scroll of the page keeps what was seen; a look alone, with nothing run since, marks nothing", () => {
    const v = new Views();
    v.present("s", A, true);
    after(v, B, ...setBoth);
    expect(marked(after(v, C, { do: "scroll", how: "up" } as never))).toHaveLength(1);
    const v2 = new Views();
    v2.present("s", A, true);
    expect(v2.present("s", plantPage({ section: "Purchasing", group: "003", mrp: "MZ1", auto: true }))).not.toContain(SET_BY_SAP);
  });

  test("Fiori: a value that changed across section selects alone (a section loading late) is not marked", () => {
    const v = new Views();
    v.present("s", A, true);
    after(v, plantPage({ section: "MRP Data", group: "003", mrp: "MZ1", auto: false }), { do: "select", id: "MRP Data" });
    expect(after(v, plantPage({ section: "Purchasing", group: "003", mrp: "MZ1", auto: true }), { do: "select", id: "Purchasing" })).not.toContain(SET_BY_SAP);
  });

  test("a press or a click in between (Apply, a row, a button): nothing seen before it is compared, nothing marked", () => {
    for (const between of [{ do: "press", id: "footerObjectPageBackTo" }, { do: "click", id: "__clone19" }, { do: "key", key: "F4" }, { do: "failed" }]) {
      const v = new Views();
      v.present("s", A, true);
      after(v, B, ...setBoth);
      expect(after(v, C, between, { do: "select", id: "Purchasing" })).not.toContain(SET_BY_SAP);
    }
  });

  test("leaving the object: another page's field of the same id is not compared with this one's", () => {
    const v = new Views();
    v.present("s", A, true);
    after(v, B, ...setBoth);
    // Plant 1010 under the same ids, reached without a press (a sub-page of another plant): another PAGE line.
    const other = plantPage({ section: "Purchasing", group: "001", mrp: "001", auto: true, title: "Plant 1 DE (1010)" });
    expect(after(v, other, { do: "select", id: "Purchasing" })).not.toContain(SET_BY_SAP);
  });

  test("an id on two lines with two values is left out; a generated id (a table row's clone) is never marked", () => {
    const v = new Views();
    const dup = (x: string, y: string) => A.replace('    Input #TaxIndicator::Field-input "Tax Indicator": (f4)', `    Input #Tax::Field-input "Tax": "${x}"\n    Input #Tax::Field-input "Tax": "${y}"\n    Input #__clone7 "Qty": "${x}"`);
    v.present("s", dup("1", "2"), true);
    expect(after(v, dup("2", "3"), { do: "key", key: "Enter" })).not.toContain(SET_BY_SAP);
  });

  test("an entry not sent yet stays the agent's past the next view; once sent and seen, SAP's change to it is marked", () => {
    const v = new Views();
    v.present("s", A, true);
    v.ran("s", { do: "check", id: "IsAutoPurOrdCreationAllowed::Field-cBoxBool", value: true });
    v.ran("s", { do: "select", id: "MRP Data" });
    after(v, plantPage({ section: "MRP Data", group: "003", mrp: "MZ1", auto: true }));
    // Back on Purchasing: the box the agent ticked is its own.
    const ticked = plantPage({ section: "Purchasing", group: "003", mrp: "MZ1", auto: true });
    expect(after(v, ticked, { do: "select", id: "Purchasing" })).not.toContain(SET_BY_SAP);
    // Enter sends it; SAP then clears it: SAP's.
    after(v, ticked, { do: "key", key: "Enter" });
    expect(marked(after(v, A, { do: "key", key: "Enter" }))).toHaveLength(1);
  });

  test("SAP GUI: a value SAP changed on Enter, seen again after a tab, is marked; after a popup and back too", () => {
    const tabs = (tab: 1 | 2, org: string) =>
      [
        "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
        'WINDOW wnd[0]  "Synthetic Order: Overview"',
        "tabsTS  tabstrip  tabpT\\01 | tabpT\\02",
        ...(tab === 1 ? Array.from({ length: 8 }, (_, i) => `ctxtZHDR-F${i}  field  Field ${i} = "v${i}"  (edit)`) : []),
        ...(tab === 1 ? [`ctxtZHDR-ORG  field  Sales Organization = "${org}"  (edit)`] : ['ctxtZHDR-TYPE  field  Order Type = "OR"  (edit)']),
      ].join("\n");
    const v = new Views();
    v.present("s", tabs(1, "1000"), true);
    after(v, tabs(2, "1000"), { do: "select", id: "tabpT\\02" });
    after(v, tabs(2, "1000"), { do: "set", id: "ctxtZHDR-TYPE", value: "OR" }, { do: "key", key: 0 });
    expect(marked(after(v, tabs(1, "1010"), { do: "select", id: "tabpT\\01" }))).toEqual([`ctxtZHDR-ORG  field  Sales Organization = "1010"  (edit)  ${SET_BY_SAP}`]);
    // A popup (its own screen) on Enter, answered with Enter: the screen below keeps what was seen on it.
    const popup = "TRANSACTION ZT01  PROGRAM SAPLSPO1  SCREEN 500  SYSTEM XYZ (100)\nWINDOW wnd[1]  \"Information\"\nbtnOK  button  OK";
    v.present("s", tabs(1, "1010"), true);
    after(v, popup, { do: "key", key: 0 });
    expect(marked(after(v, tabs(1, "1020"), { do: "key", key: 0 }))).toHaveLength(1);
  });
});

describe("Views: SAP GUI ids written nearly right, controls inside a tab", () => {
  const screen = (doc: string, matnr: string, werks: string) =>
    [
      "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
      'WINDOW wnd[0]  "Synthetic Document"',
      ...Array.from({ length: 8 }, (_, i) => `ctxtZHDR-F${i}  field  Field ${i} = "v${i}"  (edit)`),
      `txtRF05L-BELNR  field  Document = "${doc}"  (edit)`,
      `ctxtMS_MATNR-LOW  field  Material = "${matnr}"  (edit)`,
      'ctxtMS_MATNR-HIGH  field  to = ""  (edit)',
      `ctxtMS_WERKS-LOW  field  Plant = "${werks}"  (edit)`,
    ].join("\n");

  test("a field set by an id the resolver takes (another type, a criterion's name, without the report's prefix) is the agent's after SAP formats it", () => {
    for (const [id, value, next] of [
      ["ctxtRF05L-BELNR", "123", screen("0000000123", "", "")],
      ["MS_MATNR", "abc", screen("", "ABC", "")],
      ["WERKS-LOW", "p1", screen("", "", "P1")],
    ] as const) {
      const v = new Views();
      v.present("s", screen("", "", ""), true);
      expect(after(v, next, { do: "set", id, value }, { do: "key", key: 0 })).not.toContain(SET_BY_SAP);
    }
  });

  test("a radio button inside a tab, selected: not a tab select, nothing it changed is marked, nothing seen before is compared", () => {
    const P = "wnd[0]/usr/tabsTAXI/tabpT\\01/ssubSUB:SAPMV45A:4400";
    const tab = (a: boolean, org: string) =>
      [
        "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
        'WINDOW wnd[0]  "Synthetic Order: Overview"',
        ...Array.from({ length: 8 }, (_, i) => `ctxtZHDR-F${i}  field  Field ${i} = "v${i}"  (edit)`),
        `ctxtZHDR-ORG  field  Sales Organization = "${org}"  (edit)`,
        `${P}/radA  radio  [${a ? "x" : " "}] Option A`,
        `${P}/radB  radio  [${a ? " " : "x"}] Option B`,
      ].join("\n");
    const v = new Views();
    v.present("s", tab(false, "1000"), true);
    expect(after(v, tab(true, "1000"), { do: "select", id: `${P}/radA` })).not.toContain(SET_BY_SAP);
    // A press inside the tab, run as a select: what it fills is its doing.
    const w = new Views();
    w.present("s", tab(false, "1000"), true);
    expect(after(w, tab(false, "1010"), { do: "select", id: `${P}/btnCOPY` })).not.toContain(SET_BY_SAP);
    // The values were forgotten: a later Enter compares nothing seen before the select.
    expect(after(w, tab(false, "1020"), { do: "key", key: 0 })).toContain(SET_BY_SAP);
    const x = new Views();
    x.present("s", tab(false, "1000"), true);
    after(x, tab(true, "1000"), { do: "select", id: `${P}/radA` });
    expect(after(x, tab(true, "1000"), { do: "key", key: 0 })).not.toContain(SET_BY_SAP);
  });

  test("a tab strip with the tab in value is a tab select; a value starting with tabp on another control is not", () => {
    const v = new Views();
    const s1 = screen("", "", "");
    v.present("s", s1, true);
    after(v, s1, { do: "set", id: "ctxtZHDR-F0", value: "x" }, { do: "key", key: 0 });
    expect(after(v, screen("9", "", ""), { do: "select", id: "wnd[0]/usr/tabsTS", value: "tabpT\\02" })).toContain(SET_BY_SAP);
    const w = new Views();
    w.present("s", s1, true);
    after(w, s1, { do: "set", id: "ctxtZHDR-F0", value: "x" }, { do: "key", key: 0 });
    expect(after(w, screen("9", "", ""), { do: "select", id: "wnd[0]/usr/cmbZ-KIND", value: "tabpX" })).not.toContain(SET_BY_SAP);
  });
});

describe("sap_act on a Fiori page (fake surface): MD-05", () => {
  test("set and Enter answer the MRP section; select Purchasing: the box SAP ticked is marked and explained", async () => {
    const fiori = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [fiori], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    let group = "003";
    let mrp = "MZ1";
    let auto = false;
    let section: Section = "Purchasing";
    fiori.add(
      { id: "chrome:1", system: "XYZ", transaction: "Material-manage" },
      {
        view: A,
        assess: (x) => ({ risk: "navigate", reason: x.do }),
        onAct: (x, s) => {
          if (x.do === "set" && x.id === "PurchasingGroup::Field-input") group = String(x.value);
          if (x.do === "set" && x.id === "MRPResponsible::Field-input") mrp = String(x.value);
          // SAP's derivation on the purchasing group, and the page scrolls to the field last set.
          if (x.do === "key") {
            if (group === "002") auto = true;
            section = mrp === "MZ1" ? "Purchasing" : "MRP Data";
          }
          if (x.do === "select") section = x.id as Section;
          s.view = plantPage({ section, group, mrp, auto });
        },
      },
    );
    expect((await call("sap_look")).text).toContain("[ ] unchecked");
    const r1 = await call("sap_act", { actions: setBoth });
    expect(r1.error).toBe(false);
    expect(r1.text).not.toContain("Automatic Purchase Order Allowed");
    expect(r1.text).not.toContain(SET_BY_SAP);
    const r2 = await call("sap_act", { actions: [{ do: "select", id: "Purchasing" }] });
    expect(r2.error).toBe(false);
    expect(marked(r2.text)).toHaveLength(1);
    expect(marked(r2.text)[0]).toContain('"Automatic Purchase Order Allowed": [x] checked');
    expect(r2.text).toContain(SET_BY_SAP_MEANS);
    expect(r2.text).not.toContain(`"Group 002 (002)" (f4) {ctx:/C_Plantproc(P='1710')}  ${SET_BY_SAP}`);
  });

  /**
   * "(set by SAP)" in a batch whose select names a section by its title (bench 2026-12-09, MD-05 r2 on c63c9c9): the
   * agent set the purchasing group with Enter, then sent [select "Purchasing", look {id}]; SAP had ticked "Automatic
   * Purchase Order Allowed", and the answer showed it unmarked, so the agent asked. The judge resolves the title to the
   * section's whole id; the select must still count as a move within the page (setbysap.ts withinPage), as the agent
   * wrote it, and the read step in between changes nothing. Synthetic views, fake surface.
   */
  const page = (section: "Purchasing" | "MRP Data", group: string, auto: boolean) =>
    [
      "FIORI  Material-manage  system XYZ/100  user U",
      "PAGE Plant 1 US (1710) - RM15 - Plant (#Material-manage&/C_Product(Product='RM15')/to)",
      `SECTIONS General Information | ${section === "Purchasing" ? "Purchasing (selected) | MRP Data" : "Purchasing | MRP Data (selected)"}  (select one by its title: {"do":"select","id":"General Information"})`,
      ...(section === "Purchasing"
        ? [
            'ObjectPageSection #PurchaseProcurement::Section "Purchasing" (selected)',
            `    Input #PurchasingGroup::Field-input "Purchasing Group": "Group ${group}" (f4)`,
            `    CheckBox #IsAutoPurOrdCreationAllowed::Field-cBoxBool "Automatic Purchase Order Allowed": ${auto ? "[x] checked" : "[ ] unchecked"}`,
          ]
        : []),
      'ObjectPageSection #MrpGenData::Section "MRP Data"' + (section === "MRP Data" ? " (selected)" : ""),
      ...Array.from({ length: 14 }, (_, i) => `    Input #Lot${i}::Field-input "Lot field ${i}": "${i}"`),
      'Button #footerObjectPageBackTo "Apply"',
    ].join("\n");

  for (const withLook of [false, true])
    test(`MD-05: select "Purchasing" (resolved to the section's whole id)${withLook ? ", then a look by id," : ""} marks the box SAP ticked`, async () => {
      const fiori = new FakeSurface("fiori");
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [fiori], pollMs: 5 });
      const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const call = async (args: Record<string, unknown>) => {
        const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
        return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
      };
      fiori.add(
        { id: "chrome:1", system: "XYZ", transaction: "Material-manage" },
        {
          view: page("Purchasing", "003", false),
          // As the Fiori driver judges a handle: the control's whole id, the handle as the agent wrote it kept (named).
          assess: (x) => ({
            risk: "navigate",
            reason: x.do,
            ...(typeof x.id === "string" ? { resolved: x.do === "select" ? "app::ObjectPage--fe::anchBar-PurchaseProcurement::Section-anchor" : `app::ObjectPage--fe::${x.id}`, named: true } : {}),
          }),
          lookId: () => 'Input #PurchasingGroup::Field-input "Purchasing Group": "Group 002" (f4)',
          onAct: (x, s) => {
            if (x.do === "key") s.view = page("MRP Data", "002", true);
            if (x.do === "select") s.view = page("Purchasing", "002", true);
          },
        },
      );
      expect((await client.callTool({ name: "sap_look", arguments: {} })).isError).not.toBe(true);
      const set = await call({ actions: [{ do: "set", id: "PurchasingGroup::Field-input", value: "002" }, { do: "key", key: "Enter" }] });
      expect(set.text).not.toContain(SET_BY_SAP);
      const r = await call({ actions: [{ do: "select", id: "Purchasing" }, ...(withLook ? [{ do: "look", id: "PurchasingGroup::Field-input" }] : [])] });
      expect(r.error).toBe(false);
      expect(r.text).toContain(`"Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`);
      // The field the agent set is its own.
      expect(r.text).not.toContain(`"Group 002" (f4)  ${SET_BY_SAP}`);
    });
});
