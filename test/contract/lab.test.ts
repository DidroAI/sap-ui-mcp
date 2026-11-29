/**
 * The lab smoke set (lab.ts). Always: lab.json is well formed and names no
 * system, and the smoke checks run on the fake SAP GUI. With
 * SAP_CONTRACT_LAB set: the checks on the SAP session open now, read only.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connect } from "../../src/sdk/session.js";
import { SDK_VERSION } from "../../src/sdk/session.js";
import { surfaceOf } from "./contract.js";
import type { Driver, LookOptions } from "../../src/core/types.js";
import type { Opened } from "./contract.js";
import { connectOptions, LAB_FILE, type Lab, type LabSystem, labProblems, labText, METHODS, notRecordable, READ_CHECKS, readLab, recordVerified, type Smoke, smoke, writeLab } from "./lab.js";
import { openDiag } from "./methods/diag.js";
import { openFiori } from "./methods/fiori.js";
import { openSapGui } from "./methods/sapgui.js";
import { ORDER_DE, ORDER_EN } from "./scenario.js";

const LAB = process.env.SAP_CONTRACT_LAB;

describe("lab manifest", () => {
  test("lab.json is well formed, written as recordVerified writes it, and names families and layouts only", () => {
    const lab = readLab();
    expect(labProblems(lab)).toEqual([]);
    expect(readFileSync(LAB_FILE, "utf8")).toBe(labText(lab));
    expect(new Set(lab.systems.map((s) => s.method))).toEqual(new Set(METHODS));
  });

  test("a system name, a host, an address, a port, a router string or a logon word in an entry is refused", () => {
    const lab = readLab();
    const first = lab.systems[0] as LabSystem;
    const problems = (over: Partial<LabSystem> & Record<string, unknown>) => labProblems({ ...lab, systems: [{ ...first, ...over }] });
    expect(problems({ system: "PRD", host: "sap.example" })[0]).toContain("no system names, hosts or users");
    expect(problems({ family: "PRD" })).toEqual(['systems[0].family is not an SAP product and release such as "SAP ECC 6.0" or "SAP S/4HANA 2025"']);
    for (const family of ["SAP PRD sap-prd01.acme-corp.com client 100", "SAP P01 ACME Corp production", "SAP ECC 6.0 PRD"]) expect(problems({ family }).length).toBeGreaterThan(0);
    for (const layout of ["user JDOE on PRD, sap-prd01.acme-corp.com:3200", "/H/10.1.2.3/S/3200 user JDOE password hunter2", "SAP GUI 8.00 on sapgui.corp.example", "Quartz, client 100", "Belize, port :3200", "10.1.2.3"])
      expect({ layout, refused: problems({ layout }).length > 0 }).toEqual({ layout, refused: true });
    for (const family of ["SAP ECC 6.0", "SAP ECC 6.0 EHP8", "SAP S/4HANA 2025", "SAP S/4HANA 2023 FPS02", "SAP S/4HANA Cloud", "SAP NetWeaver 7.50", "SAP BW/4HANA 2.0"]) expect(problems({ family })).toEqual([]);
    expect(problems({ layout: "SAP GUI for Windows 8.00, Quartz theme, network reader" })).toEqual([]);
  });

  test("a passing run records the version and the day on its entry, or adds the system", () => {
    const lab: Lab = { format: "sap-contract-lab/1", systems: [{ method: "sapgui", family: "SAP ECC 6.0", layout: "Quartz", lastVerified: null }] };
    const once = recordVerified(lab, { method: "sapgui", family: "SAP ECC 6.0", layout: "Quartz" }, "0.5.1", "2026-11-29");
    expect(once.systems).toEqual([{ method: "sapgui", family: "SAP ECC 6.0", layout: "Quartz", lastVerified: { version: "0.5.1", date: "2026-11-29" } }]);
    const added = recordVerified(once, { method: "fiori", family: "SAP S/4HANA 2025", layout: "Horizon" }, "0.5.1", "2026-11-29");
    expect(added.systems).toHaveLength(2);
    expect(labProblems(added)).toEqual([]);
  });

  test("DIAG is reached as SAP GUI read by the network reader, and every run has writes off", () => {
    expect(connectOptions("diag")).toMatchObject({ surface: "sapgui", env: { SAP_GUI_METHOD: "diag", SAP_WRITE: "off" } });
    expect(connectOptions("sapgui").env.SAP_GUI_METHOD).toBe("scripting");
    expect(connectOptions("fiori")).toMatchObject({ surface: "fiori", env: { SAP_WRITE: "off" } });
  });
});

/** The SDK on a fixture's session, with its look answered by `over` where it gives a text. */
async function sapOn(method: "sapgui" | "diag" | "fiori", opened: Opened, over?: (o: LookOptions, view: string) => string) {
  const d = opened.driver;
  const driver: Driver = over ? Object.assign(Object.create(Object.getPrototypeOf(d)) as Driver, d, { info: d.info, look: async (o: LookOptions) => over(o, await d.look(o)) }) : d;
  if (over) for (const k of ["refresh", "assess", "act", "close", "screenshot"] as const) Object.assign(driver, { [k]: (d[k] as (...a: unknown[]) => unknown).bind(d) });
  return connect({ surfaces: [surfaceOf(method, { ...opened, driver })], write: "off", env: {} });
}
const statusOf = (results: Smoke[]) => Object.fromEntries(results.map((r) => [r.check, r.status]));

describe("lab smoke checks, on the fakes", () => {
  test("on the fake SAP GUI every check runs and holds, and nothing is sent", async () => {
    for (const s of [ORDER_EN, ORDER_DE]) {
      const o = await openSapGui(s, "display");
      const sap = await sapOn("sapgui", o);
      const results = await smoke(sap);
      expect(results.filter((r) => r.status !== "ok")).toEqual([]);
      expect(notRecordable(results)).toBeUndefined();
      expect(o.sent()).toEqual([]);
      await sap.close();
    }
  });

  test("on the fake DIAG session every check runs and holds, and nothing is typed", async () => {
    const o = await openDiag(ORDER_EN, "display");
    const sap = await sapOn("diag", o);
    const results = await smoke(sap);
    expect(results.filter((r) => r.status !== "ok")).toEqual([]);
    expect(o.sent()).toEqual([]);
    await sap.close();
  });

  test("a field the SDK misreads fails: it is compared with the compact view, which the SDK's reader does not parse", async () => {
    const o = await openSapGui(ORDER_EN, "display");
    const sap = await sapOn("sapgui", o, (opt, view) => (opt.compact ? view : view.replace('Sold-To Party = "1000"', 'Sold-To Party = "WRONG"')));
    const field = (await smoke(sap)).find((r) => r.check === READ_CHECKS[0]);
    expect(field).toMatchObject({ status: "fail" });
    expect(field?.detail).toContain('wnd[0]/usr/txtKUAGV-KUNNR read "WRONG"');
    await sap.close();
  });

  test("a table read with no rows, or with a cell lost, fails (the sap.grid bug this suite found would have)", async () => {
    const noRows = await openDiag(ORDER_EN, "display");
    const a = await sapOn("diag", noRows, (opt, view) => (opt.id ? view.replace(/\n {2}row .*/g, "") : view));
    expect(statusOf(await smoke(a))[READ_CHECKS[1] as string]).toBe("fail");
    await a.close();
    const lost = await openDiag(ORDER_EN, "display");
    const b = await sapOn("diag", lost, (opt, view) => (opt.id ? view.replace("Material=M-01", "(VBAP-MATNR)=M-01") : view));
    const table = (await smoke(b)).find((r) => r.check === READ_CHECKS[1]);
    expect(table).toMatchObject({ status: "fail" });
    expect(table?.detail).toMatch(/not read: .*M-01/);
    await b.close();
  });

  test("on Fiori the read checks do not run (the SDK reads no Fiori controls: backlog L3), so the run is not recorded", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const sap = await sapOn("fiori", o);
    const results = await smoke(sap);
    expect(statusOf(results)).toMatchObject({ [READ_CHECKS[0] as string]: "not run", [READ_CHECKS[1] as string]: "not run" });
    expect(notRecordable(results)).toContain("checks did not run on this screen");
    await sap.close();
  });
});

describe.skipIf(!LAB)(`lab smoke on the SAP session open now (${LAB ?? "SAP_CONTRACT_LAB not set"})`, () => {
  test("reads only; every check holds", async () => {
    const method = LAB as (typeof METHODS)[number];
    if (!METHODS.includes(method)) throw new Error(`SAP_CONTRACT_LAB must be one of ${METHODS.join(", ")}`);
    const family = process.env.SAP_CONTRACT_LAB_FAMILY ?? "";
    const layout = process.env.SAP_CONTRACT_LAB_LAYOUT ?? "";
    if (!family || !layout) throw new Error('Set SAP_CONTRACT_LAB_FAMILY ("SAP ECC 6.0") and SAP_CONTRACT_LAB_LAYOUT ("SAP GUI for Windows 8.00, Quartz theme"): the record names the system by them, never by its name.');
    const sap = await connect({ ...connectOptions(method), write: "off", timeout: 10_000 });
    try {
      const results = await smoke(sap);
      for (const r of results) console.log(`${r.status.padEnd(7)} ${r.check}: ${r.detail}`);
      expect(results.filter((r) => r.status === "fail")).toEqual([]);
      if (process.env.SAP_CONTRACT_LAB_RECORD === "1") {
        // Only a run whose read checks all ran is a verification: a screen without fields or a table proves less.
        const why = notRecordable(results);
        if (why) throw new Error(`Not recorded in lab.json: ${why}`);
        const next = recordVerified(readLab(), { method, family, layout }, SDK_VERSION, new Date().toISOString().slice(0, 10));
        expect(labProblems(next)).toEqual([]);
        writeLab(next);
      }
    } finally {
      await sap.close();
    }
  }, 120_000);
});
