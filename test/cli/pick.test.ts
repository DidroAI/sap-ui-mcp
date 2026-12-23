/**
 * `sap-ui-automation pick` (SAP-48): the control with the cursor, or one named by its label or id, as its locator and
 * ready SDK lines with its current value, for SAP GUI and Web GUI views and Fiori's. Through the agent CLI's daemon,
 * on a fake surface: synthetic screens, no SAP data. Listed fields (SAP_MASK_FIELDS) keep their value out.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentContext, agentCommand } from "../../src/cli/agent.js";
import { type Daemon, type Env, startDaemon } from "../../src/cli/daemon.js";
import { pickLines } from "../../src/cli/pick.js";
import { resetMasker } from "../../src/core/mask.js";
import { FakeSurface } from "../helpers/fakes.js";

const GUI = [
  "TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 100  SYSTEM ABA (800)",
  'WINDOW wnd[0]  "Create Order: Initial Screen"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  'wnd[0]/usr/ctxtZORD-KUNNR  field  Customer = "2200"  (edit)',
  'wnd[0]/usr/txtZORD-NAME  field  Name = "Example Ltd"  (read-only)',
  "wnd[0]/usr/chkZORD-RUSH  checkbox  [x] Rush order",
  "wnd[0]/usr/tabsTS/tabpT\\02  tab  Items",
  'wnd[0]/usr/subA:SAPMZA01:0110/txtZORD-REF  field  Reference = ""  (edit)',
  'wnd[0]/usr/subB:SAPMZA01:0120/txtZORD-REF  field  Reference = ""  (edit)',
  "wnd[0]/sbar  status  S: Ready",
].join("\n");

const APP = "application-PurchaseOrder-manage-component---app::ObjectPage--";
const FIORI = [
  "FIORI  PurchaseOrder-manage  system XYZ/100  user TESTER",
  "PAGE Purchase Order 4500000001 (#PurchaseOrder-manage)",
  `sap.m.Input id=${APP}fe::Supplier::Field "Supplier": value="100001"`,
  `sap.m.Button id=${APP}fe::FooterBar::StandardAction::Save text="Save"`,
  'sap.m.Input id=__input12 "Plant": value="1710"',
].join("\n");

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  resetMasker();
});

function setup(view: string, focus?: string, env: Env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sappick-"));
  const surface = new FakeSurface(view.startsWith("FIORI") ? "fiori" : "sapgui");
  surface.add({ id: "s1", system: "ABA", transaction: "ZA01" }, { view, fullView: view, ...(focus ? { focus } : {}) });
  const daemons: Daemon[] = [];
  cleanups.push(async () => {
    for (const d of daemons) await d.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  const run = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx: AgentContext = {
      env: { SAP_CLI_STATE_DIR: join(dir, "state"), ...env },
      cwd: dir,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      start: async (address, c) => void daemons.push(await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces: [surface], idleMs: 60_000 })),
      startTimeoutMs: 2000,
    };
    const code = await agentCommand(argv, ctx);
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { run, surface };
}

describe("pick: the control with the cursor", () => {
  test("a field: what it is, its locator, a set line and an expect line with its value", async () => {
    const { run, surface } = setup(GUI, "wnd[0]/usr/ctxtZORD-KUNNR");
    const r = await run(["pick"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      [
        'field "Customer" = "2200" (wnd[0]/usr/ctxtZORD-KUNNR)',
        'sap.field("ctxtZORD-KUNNR")',
        'await sap.set("ctxtZORD-KUNNR", "2200");',
        'await expect(sap.field("ctxtZORD-KUNNR")).toHaveValue("2200");',
      ].join("\n"),
    );
    // A read: nothing was sent to SAP.
    expect(surface.acts()).toEqual([]);
  });

  test("no cursor in a control: says how to point at one or name it", async () => {
    const { run } = setup(GUI);
    const r = await run(["pick"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("No control has the cursor");
    expect(r.err).toContain("sap-ui-automation pick <label or id>");
  });
});

describe("pick <label or id>", () => {
  test("by label or by id, the same lines", async () => {
    const { run } = setup(GUI);
    const byLabel = await run(["pick", "Customer"]);
    const byId = await run(["pick", "ZORD-KUNNR"]);
    expect(byLabel.code).toBe(0);
    expect(byId.out).toBe(byLabel.out);
    expect(byLabel.out).toContain('await sap.set("ctxtZORD-KUNNR", "2200");');
  });

  test("a read-only field has no set line; a checkbox, a tab and a numbered button their own lines", () => {
    expect(pickLines(GUI, "Name")).toEqual(['field "Name" = "Example Ltd", read-only (wnd[0]/usr/txtZORD-NAME)', 'sap.field("txtZORD-NAME")', 'await expect(sap.field("txtZORD-NAME")).toHaveValue("Example Ltd");']);
    expect(pickLines(GUI, "Rush order")).toEqual(['checkbox "Rush order", ticked (wnd[0]/usr/chkZORD-RUSH)', 'sap.field("chkZORD-RUSH")', 'await sap.check("chkZORD-RUSH", true);', 'await expect(sap.field("chkZORD-RUSH")).toBeChecked();']);
    expect(pickLines(GUI, "Items")).toEqual(['tab "Items" (wnd[0]/usr/tabsTS/tabpT\\02)', 'sap.control("tabpT\\\\02")', 'await sap.select("tabpT\\\\02");']);
    // btn[11] names another button on the next screen: code presses it by its label.
    expect(pickLines(GUI, "wnd[0]/tbar[0]/btn[11]")).toEqual(['button "Save (Ctrl+S)" (wnd[0]/tbar[0]/btn[11])', 'sap.button("Save")', 'await sap.button("Save").press();']);
  });

  test("a label several controls have: each, with the id that names it", () => {
    expect(() => pickLines(GUI, "Reference")).toThrow('"Reference" names 2 controls: wnd[0]/usr/subA:SAPMZA01:0110/txtZORD-REF, wnd[0]/usr/subB:SAPMZA01:0120/txtZORD-REF. Pick one by its id.');
  });

  test("nothing by that name: the closest", async () => {
    const { run } = setup(GUI);
    const r = await run(["pick", "Custmer"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('No control "Custmer" on this screen');
    expect(r.err).toContain("Customer");
  });

  test("Fiori: by its label, and the cursor's; an id UI5 numbers is said", async () => {
    expect(pickLines(FIORI, "Supplier")).toEqual([
      `field "Supplier" = "100001" (${APP}fe::Supplier::Field)`,
      'sap.field("fe::Supplier::Field")',
      'await sap.set("fe::Supplier::Field", "100001");',
      'await expect(sap.field("fe::Supplier::Field")).toHaveValue("100001");',
    ]);
    expect(pickLines(FIORI, "Plant")[1]).toBe("// __input12 is a number UI5 gives anew on each load: a line by it may find another control, or none, next time.");
    const { run } = setup(FIORI, `${APP}fe::FooterBar::StandardAction::Save`);
    const r = await run(["pick"]);
    expect(r.out).toBe([`button "Save" (${APP}fe::FooterBar::StandardAction::Save)`, 'sap.button("Save")', 'await sap.button("Save").press();'].join("\n"));
  });

  test("pick takes one name and --session only", async () => {
    const { run } = setup(GUI);
    expect((await run(["pick", "a", "b"])).code).toBe(2);
    expect((await run(["pick", "--full"])).code).toBe(2);
  });
});

describe("pick and SAP_MASK_FIELDS", () => {
  test("a listed field's value is in no line", async () => {
    const { run } = setup(GUI, "wnd[0]/usr/ctxtZORD-KUNNR", { SAP_MASK_FIELDS: "ZORD-KUNNR" });
    const r = await run(["pick"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("2200");
    expect(r.out).toContain('"[masked]"');
  });
});

describe("pick on Fiori: a short handle only when it names one control", () => {
  test("two views with the same tail (an object page and a sub-object page): the whole id", () => {
    const tail = "fe::FormContainer::Header::FormElement::DataField::Note::Field";
    const po = `application-PurchaseOrder-manage-component---app::POObjectPage--${tail}`;
    const item = `application-PurchaseOrder-manage-component---app::ItemObjectPage--${tail}`;
    const view = ["FIORI  PurchaseOrder-manage  system XYZ/100  user TESTER", "PAGE Purchase Order 4500000001 (#PurchaseOrder-manage)", `sap.m.Input id=${po} "Note": value="first"`, `sap.m.Input id=${item} "Note": value="second"`].join("\n");
    const lines = pickLines(view, { focus: po });
    expect(lines[1]).toBe(`sap.field(${JSON.stringify(po)})`);
    expect(lines.join("\n")).not.toContain(`"${tail}"`);
  });

  test("two buttons with one label and one tail: the button by its whole id", () => {
    const tail = "fe::FooterBar::StandardAction::Save";
    const a = `application-PurchaseOrder-manage-component---app::POObjectPage--${tail}`;
    const b = `application-PurchaseOrder-manage-component---app::ItemObjectPage--${tail}`;
    const view = ["FIORI  PurchaseOrder-manage  system XYZ/100  user TESTER", "PAGE Purchase Order 4500000001 (#PurchaseOrder-manage)", `sap.m.Button id=${a} text="Save"`, `sap.m.Button id=${b} text="Save"`].join("\n");
    expect(pickLines(view, { focus: b })).toEqual([`button "Save" (${b})`, `sap.control(${JSON.stringify(b)})`, `await sap.press(${JSON.stringify(b)});`]);
  });
});
