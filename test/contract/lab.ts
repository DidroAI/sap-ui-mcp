/**
 * The lab smoke set: a few reads, the same for every method, run against an
 * SAP session that is open now (never logged on, never acted on: writes are
 * off and no action is sent). It is opt in, for a maintainer at a lab
 * system; lab.json records each system's family, layout and the version
 * last verified there.
 *
 *   SAP_CONTRACT_LAB=sapgui|diag|webgui|fiori
 *   SAP_CONTRACT_LAB_FAMILY="SAP ECC 6.0"  SAP_CONTRACT_LAB_LAYOUT="SAP GUI for Windows 8.00, Quartz theme"
 *   SAP_CONTRACT_LAB_RECORD=1            write the passing run into lab.json
 *   bun test test/contract/lab.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { normalizeAction } from "../../src/core/action.js";
import type { SurfaceName } from "../../src/core/types.js";
import type { Sap } from "../../src/sdk/session.js";
import type { MethodName } from "./contract.js";

export const LAB_FILE = new URL("./lab.json", import.meta.url);
export const METHODS: MethodName[] = ["sapgui", "diag", "webgui", "fiori"];

export interface LabSystem {
  method: MethodName;
  /** The product and release, never a system's name: "SAP ECC 6.0", "SAP S/4HANA 2025". */
  family: string;
  /** Front end, its version and theme: "SAP GUI for Windows 8.00, Quartz theme". */
  layout: string;
  lastVerified: { version: string; date: string } | null;
}

export interface Lab {
  format: "sap-contract-lab/1";
  note?: string;
  systems: LabSystem[];
}

/** What is wrong with a lab file; [] when nothing is. */
export function labProblems(lab: unknown): string[] {
  const out: string[] = [];
  const l = lab as Partial<Lab>;
  if (l?.format !== "sap-contract-lab/1") out.push('format is not "sap-contract-lab/1"');
  if (!Array.isArray(l?.systems)) return [...out, "systems is not a list"];
  const seen = new Set<string>();
  l.systems.forEach((s, i) => {
    const at = `systems[${i}]`;
    const keys = Object.keys(s).sort().join(",");
    if (keys !== "family,lastVerified,layout,method") out.push(`${at} has the keys ${keys}, not family, lastVerified, layout, method (no system names, hosts or users)`);
    if (!METHODS.includes(s.method)) out.push(`${at}.method is not one of ${METHODS.join(", ")}`);
    if (!/^SAP [\w./ -]+$/.test(s.family ?? "")) out.push(`${at}.family names no SAP product and release`);
    if (!s.layout?.trim()) out.push(`${at}.layout is empty`);
    const v = s.lastVerified;
    if (v !== null && !(v && /^\d+\.\d+\.\d+/.test(v.version) && /^\d{4}-\d{2}-\d{2}$/.test(v.date))) out.push(`${at}.lastVerified is neither null nor { version, date }`);
    const key = `${s.method}|${s.family}|${s.layout}`;
    if (seen.has(key)) out.push(`${at} is there twice`);
    seen.add(key);
  });
  return out;
}

export const readLab = (): Lab => JSON.parse(readFileSync(LAB_FILE, "utf8")) as Lab;

/** The lab with this system verified by this version on this date (added when it is not listed yet). */
export function recordVerified(lab: Lab, system: Omit<LabSystem, "lastVerified">, version: string, date: string): Lab {
  const same = (s: LabSystem) => s.method === system.method && s.family === system.family && s.layout === system.layout;
  const entry: LabSystem = { ...system, lastVerified: { version, date } };
  return { ...lab, systems: lab.systems.some(same) ? lab.systems.map((s) => (same(s) ? entry : s)) : [...lab.systems, entry] };
}

export const labText = (lab: Lab): string => `${JSON.stringify(lab, null, 2)}\n`;
export const writeLab = (lab: Lab): void => writeFileSync(LAB_FILE, labText(lab));

/** How the SDK attaches to a method: the surface, and for DIAG the SAP GUI method. */
export function connectOptions(method: MethodName): { surface: SurfaceName; env: Record<string, string | undefined> } {
  const env = { ...process.env, SAP_WRITE: "off" };
  if (method === "diag") return { surface: "sapgui", env: { ...env, SAP_GUI_METHOD: "diag" } };
  if (method === "sapgui") return { surface: "sapgui", env: { ...env, SAP_GUI_METHOD: "scripting" } };
  return { surface: method, env };
}

export interface Smoke {
  check: string;
  ok: boolean;
  detail: string;
}

/**
 * The smoke checks, on whatever screen the session shows: reads only, and one
 * rating (assess sends nothing). Each says what it saw, for the record.
 */
export async function smoke(sap: Sap): Promise<Smoke[]> {
  const out: Smoke[] = [];
  const view = await sap.look();
  out.push({ check: "the screen reads", ok: /^(TRANSACTION|FIORI)\b/.test(view), detail: view.split("\n")[0] ?? "" });
  const screen = await sap.screen();
  out.push({ check: "the screen says where it is", ok: !!screen.transaction, detail: `transaction ${screen.transaction ?? "?"}, title ${screen.title ?? "?"}` });
  const fields = screen.controls.filter((c) => c.type === "field").slice(0, 20);
  const misread: string[] = [];
  for (const f of fields) {
    const st = await sap.field(f.id).state();
    if (!st.found || st.value !== f.value) misread.push(f.id);
  }
  out.push({
    check: "every field of the view reads through the SDK",
    ok: misread.length === 0,
    detail: fields.length ? `${fields.length - misread.length} of ${fields.length} read${misread.length ? `; not: ${misread.join(", ")}` : ""}` : "no field on this screen (on Fiori the SDK reads none: backlog L3)",
  });
  const table = screen.controls.find((c) => c.type === "table" || c.type === "grid");
  if (table) {
    const g = await sap.grid(table.id).state();
    out.push({ check: "a table of the view reads through the SDK", ok: g.found, detail: `${table.id}: ${g.rows.length} rows read, ${g.total ?? "?"} in all` });
  }
  const { driver } = await sap.registry.session(sap.sessionId);
  const save = await driver.assess(normalizeAction({ do: "key", key: 11 }));
  out.push({ check: "Save (key 11) is rated a write", ok: save.risk === "commit", detail: `${save.risk}: ${save.reason}` });
  return out;
}
