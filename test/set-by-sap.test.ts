/**
 * Fields SAP changed by itself after the agent's entry (bench 2026-12-08, MD-05/MD-02: Fiori set "Automatic Purchase
 * Order Allowed" after the purchasing group changed; the agent read it as its own unrequested effect and asked). The
 * diff still shows the change, marked "(set by SAP)"; what the agent entered is not marked. Synthetic views.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { diffViews, sameControl, SET_BY_SAP } from "../src/core/diff.js";
import { policyFromEnv } from "../src/core/guard.js";
import { Views } from "../src/core/views.js";
import { createServer } from "../src/server.js";
import { FakeSurface } from "./fakes.js";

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

describe("diffViews: what SAP set by itself", () => {
  test("Fiori: the field the agent set is not marked; the box SAP ticked after it is", () => {
    const d = diffViews(fioriPage("003", false), fioriPage("001", true), "", [], { entered: ["PurchasingGroup::Field-input"] });
    expect(d.text.split("\n").slice(1)).toEqual([
      '~     Input #PurchasingGroup::Field-input "Purchasing Group": "001" (f4) {ctx:/C_Plant(P=\'1\')}',
      `~     CheckBox #IsAutoPO::Field-cBoxBool "Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`,
    ]);
  });

  test("Fiori: a smart field set by its wrapper's id, a field written with #: still the agent's", () => {
    const d = diffViews(fioriPage("003", false), fioriPage("001", false), "", [], { entered: ["#PurchasingGroup::Field"] });
    expect(d.text).not.toContain(SET_BY_SAP);
  });

  test("Fiori: a line whose state or binding changed, not its value, is not marked", () => {
    const before = fioriPage("003", false);
    const after = before.replace('"Field 3": "v3" (f4)', '"Field 3": "v3" (read-only) (f4) {ctx:/C_Other(P=\'2\')}');
    const d = diffViews(before, after, "", [], { entered: ["PurchasingGroup::Field-input"] });
    expect(d.text).toContain('"Field 3"');
    expect(d.text).not.toContain(SET_BY_SAP);
  });

  test("SAP GUI style: a field and a box SAP changed are marked, the agent's field is not; a label is never", () => {
    const before = gui("", "1000", false).replace("Some text", "Old");
    const d = diffViews(before, gui("OR", "1010", true), "", [], { entered: ["wnd[0]/usr/ctxtZHDR-TYPE"] });
    expect(d.text.split("\n").slice(1)).toEqual([
      '~ ctxtZHDR-TYPE  field  Order Type = "OR"  (edit)',
      `~ ctxtZHDR-ORG  field  Sales Organization = "1010"  (edit)  ${SET_BY_SAP}`,
      `~ chkZHDR-FLAG  checkbox  [x] Complete delivery  ${SET_BY_SAP}`,
      "~ lblZHDR-TEXT  label  Some text",
    ]);
  });

  test("fields that only closed for input are not marked (folded as before)", () => {
    const d = diffViews(gui("", "1000", false), gui("", "1000", false, "read-only"), "", [], { entered: [] });
    expect(d.text).not.toContain(SET_BY_SAP);
    expect(d.text).toContain("fields closed for input");
  });

  test("without `entered` (the agent pressed, scrolled, or did nothing), nothing is marked", () => {
    expect(diffViews(fioriPage("003", false), fioriPage("001", true)).text).not.toContain(SET_BY_SAP);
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
    expect(r.text.match(/\(set by SAP\)/g)).toHaveLength(1);
    // A look right after: nothing ran since, nothing changed.
    expect((await call("sap_look")).text).not.toContain(SET_BY_SAP);
  });
});
