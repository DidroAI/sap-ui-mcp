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
import { connectOptions, LAB_FILE, type Lab, labProblems, labText, METHODS, readLab, recordVerified, smoke, writeLab } from "./lab.js";
import { openDiag } from "./methods/diag.js";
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

  test("a system name, a host or a user in an entry is refused", () => {
    const lab = readLab();
    const bad = { ...lab, systems: [{ ...lab.systems[0], system: "PRD", host: "sap.example" }] };
    expect(labProblems(bad)[0]).toContain("no system names, hosts or users");
    expect(labProblems({ ...lab, systems: [{ ...lab.systems[0], family: "PRD" }] })).toEqual(["systems[0].family names no SAP product and release"]);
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

describe("lab smoke checks, on the fakes", () => {
  test("on the fake SAP GUI every check holds, and nothing is sent", async () => {
    for (const s of [ORDER_EN, ORDER_DE]) {
      const o = await openSapGui(s, "display");
      const sap = await connect({ surfaces: [surfaceOf("sapgui", o)], write: "off", env: {} });
      const results = await smoke(sap);
      expect(results.filter((r) => !r.ok)).toEqual([]);
      expect(results.map((r) => r.check)).toContain("a table of the view reads through the SDK");
      expect(o.sent()).toEqual([]);
      await sap.close();
    }
  });

  test("on the fake DIAG session every check holds, and nothing is typed", async () => {
    const o = await openDiag(ORDER_EN, "display");
    const sap = await connect({ surfaces: [surfaceOf("diag", o)], write: "off", env: {} });
    expect((await smoke(sap)).filter((r) => !r.ok)).toEqual([]);
    expect(o.sent()).toEqual([]);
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
      for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.check}: ${r.detail}`);
      expect(results.filter((r) => !r.ok)).toEqual([]);
      if (process.env.SAP_CONTRACT_LAB_RECORD === "1") {
        const next = recordVerified(readLab(), { method, family, layout }, SDK_VERSION, new Date().toISOString().slice(0, 10));
        expect(labProblems(next)).toEqual([]);
        writeLab(next);
      }
    } finally {
      await sap.close();
    }
  }, 120_000);
});
