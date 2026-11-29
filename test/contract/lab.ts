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

/**
 * A lab system is named by its product and release only: "SAP ECC 6.0", "SAP ECC 6.0 EHP8", "SAP S/4HANA 2025",
 * "SAP S/4HANA 2023 FPS02", "SAP S/4HANA Cloud", "SAP NetWeaver 7.50", "SAP BW/4HANA 2.0".
 */
const FAMILY = /^SAP (?:ECC 6\.0(?: EHP\d)?|S\/4HANA(?: Cloud)?(?: \d{4})?(?: FPS\d{2})?|NetWeaver \d\.\d{1,2}|BW\/4HANA \d\.\d)$/;
/** What may not stand in a family or a layout, which go into a public file: hosts, addresses, ports, router strings, logon words. */
/** A word that is a host name: labels joined by dots, the last of two letters or more ("sap-prd01.example.com"). */
const hostName = (text: string) =>
  text
    .split(/[\s,;()]+/)
    .map((w) => w.replace(/[.:]+$/, ""))
    .some((w) => w.includes(".") && /^[a-z0-9.-]+$/i.test(w) && /\.[a-z]{2,}$/i.test(w) && !w.includes(".."));
const NOT_PUBLIC: [(text: string) => boolean, string][] = [
  [(t) => /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(t), "an IP address"],
  [hostName, "a host name"],
  [(t) => /:\d{2,5}\b/.test(t), "a port"],
  [(t) => /\/[HSPW]\//i.test(t), "an SAP router string"],
  [(t) => /\b(?:user|users|username|client|mandant|password|passwd|pwd|host|hostname|server|sid)\b/i.test(t), "a logon word (user, client, password, host...)"],
];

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
    if (!FAMILY.test(s.family ?? "")) out.push(`${at}.family is not an SAP product and release such as "SAP ECC 6.0" or "SAP S/4HANA 2025"`);
    if (!s.layout?.trim()) out.push(`${at}.layout is empty`);
    for (const field of ["family", "layout"] as const)
      for (const [holds, what] of NOT_PUBLIC) if (holds(String(s[field] ?? ""))) out.push(`${at}.${field} holds ${what}: name the product and the front end only`);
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
  /** "not run": the screen had nothing for the check to read; such a run is not recorded as verified. */
  status: "ok" | "fail" | "not run";
  detail: string;
}

/** The checks a run must have made, not only passed, to be recorded as verified. */
export const READ_CHECKS = ["the SDK reads each field as the agent's view shows it", "the SDK reads a table's cells as the screen lists them"];

/** A value as the compact view shows it: in quotes (escaped), or in brackets (a DIAG input). */
const shownAs = (v: string) => [`"${v}"`, `"${v.replace(/["\\]/g, "\\$&")}"`, `[${v}]`];

/**
 * The smoke checks, on whatever screen the session shows: reads only, and one rating (assess sends nothing).
 * Each read is compared with a source the SDK's reader does not parse: a field with the compact view the agent
 * reads (core/compact.ts, not record/screen.ts), a table with the cells the full view lists one by one.
 */
export async function smoke(sap: Sap): Promise<Smoke[]> {
  const out: Smoke[] = [];
  const view = await sap.look();
  out.push({ check: "the screen reads", status: /^(TRANSACTION|FIORI)\b/.test(view) ? "ok" : "fail", detail: view.split("\n")[0] ?? "" });
  const screen = await sap.screen();
  out.push({ check: "the screen says where it is", status: screen.transaction ? "ok" : "fail", detail: `transaction ${screen.transaction ?? "?"}, title ${screen.title ?? "?"}` });

  // Fields: each value the SDK reads is the one on the field's line of the compact view.
  const lines = view.split("\n");
  const misread: string[] = [];
  let compared = 0;
  for (const f of screen.controls.filter((c) => c.type === "field" && c.value && !/\[\d+(?:,\d+)?\]$/.test(c.id)).slice(0, 30)) {
    const handle = f.id.slice(f.id.lastIndexOf("/") + 1);
    const on = lines.filter((l) => l.includes(handle));
    if (!on.length) continue;
    compared++;
    const value = (await sap.field(f.id).state()).value ?? "";
    if (!on.some((l) => shownAs(value).some((v) => l.includes(v)))) misread.push(`${f.id} read "${value}"`);
  }
  out.push({
    check: READ_CHECKS[0] as string,
    status: compared === 0 ? "not run" : misread.length ? "fail" : "ok",
    detail: compared === 0 ? "no field with a value that the SDK and the compact view both show (on Fiori the SDK reads none: backlog L3)" : `${compared - misread.length} of ${compared} as shown${misread.length ? `; not: ${misread.join(", ")}` : ""}`,
  });

  // A table: rows when it has some, and each cell the full view lists (a cell control) among the cells read.
  const table = screen.controls.find((c) => c.type === "table" || c.type === "grid");
  if (!table) out.push({ check: READ_CHECKS[1] as string, status: "not run", detail: "no table or grid on this screen" });
  else {
    const g = await sap.grid(table.id).state();
    const cells = new Set(g.rows.flatMap((r) => r.cells));
    const names = new Set(g.columns);
    const listed = screen.controls
      .filter((c) => c.type === "field" && c.value && (c.id.startsWith(`${table.id}/`) || names.has(/^(.+)\[\d+\]$/.exec(c.id)?.[1] ?? "")))
      .map((c) => c.value);
    const lost = [...new Set(listed.filter((v) => !cells.has(v)))];
    const rowsMissing = !!g.total && g.rows.length === 0;
    out.push({
      check: READ_CHECKS[1] as string,
      status: !g.found || rowsMissing || lost.length ? "fail" : listed.length ? "ok" : "not run",
      detail: `${table.id}: ${g.rows.length} rows read, ${g.total ?? "?"} in all; ${listed.length} cells listed${lost.length ? `, not read: ${lost.slice(0, 10).join(", ")}` : ""}${!listed.length && !rowsMissing ? " (no cell listed one by one: an ALV grid or a Fiori table)" : ""}`,
    });
  }

  const { driver } = await sap.registry.session(sap.sessionId);
  const save = await driver.assess(normalizeAction({ do: "key", key: 11 }));
  out.push({ check: "Save (key 11) is rated a write", status: save.risk === "commit" ? "ok" : "fail", detail: `${save.risk}: ${save.reason}` });
  return out;
}

/** Why this run may not be recorded as verified; undefined when it may. */
export function notRecordable(results: Smoke[]): string | undefined {
  const failed = results.filter((r) => r.status === "fail");
  if (failed.length) return `checks failed: ${failed.map((r) => r.check).join("; ")}`;
  const idle = results.filter((r) => r.status === "not run" && READ_CHECKS.includes(r.check));
  if (idle.length) return `checks did not run on this screen: ${idle.map((r) => `${r.check} (${r.detail})`).join("; ")}. Open a screen with fields and a table control, then run again.`;
  return undefined;
}
