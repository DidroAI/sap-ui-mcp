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
/** A word that is a host name: labels joined by dots, the last of two letters or more ("sap-prd01.example.com"); a scheme or a path does not hide it. */
const hostName = (text: string) =>
  text
    .split(/[\s,;()/]+/)
    .map((w) => w.replace(/[.:]+$/, "").replace(/:\d+$/, ""))
    .some((w) => w.includes(".") && /^[a-z0-9.-]+$/i.test(w) && /\.[a-z]{2,}$/i.test(w) && !w.includes(".."));
const NOT_PUBLIC: [(text: string) => boolean, string][] = [
  [(t) => t.includes("://"), "a URL"],
  [(t) => /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(t), "an IP address"],
  [hostName, "a host name"],
  [(t) => /:\d{2,5}\b/.test(t), "a port"],
  [(t) => /\/[HSPW]\//i.test(t), "an SAP router string"],
  [(t) => /\b(?:user|users|username|client|mandant|password|passwd|pwd|host|hostname|server|system|sid)\b/i.test(t), "a logon word (user, client, password, host, system...)"],
];
/**
 * The words a layout is written in: front ends, themes, versions ("SAP GUI for Windows 8.00, Quartz theme").
 * Any other word (a system's id such as PRD or P01, a company, a host) is refused, as a list of bad words could not.
 */
const LAYOUT_WORDS = new Set(
  "sap gui for windows java html web fiori launchpad ui5 sapui5 quartz belize horizon blue crystal signature corbu enjoy tradeshow dark light high contrast morning evening theme network reader scripting chrome chromium edge firefox in with and".split(" "),
);
const unknownWords = (layout: string) => layout.split(/[\s,;()]+/).filter((w) => w && !LAYOUT_WORDS.has(w.toLowerCase()) && !/^\d+(?:\.\d+)*$/.test(w));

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
    const odd = unknownWords(String(s.layout ?? ""));
    if (odd.length) out.push(`${at}.layout has words that name no front end, theme or version (${odd.join(", ")}): write it as "SAP GUI for Windows 8.00, Quartz theme" or "SAP Fiori launchpad, Horizon theme"`);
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

/** The text of a quoted value whose opening quote is at `p`, with its escapes undone; undefined when it does not close. */
function quotedAt(l: string, p: number): string | undefined {
  if (l[p] !== '"') return undefined;
  let out = "";
  for (let i = p + 1; i < l.length; i++) {
    const ch = l[i] as string;
    if (ch === "\\") {
      out += l[i + 1] ?? "";
      i++;
    } else if (ch === '"') return out;
    else out += ch;
  }
  return undefined;
}

/**
 * The fields the agent's compact view shows with a value, as [handle, value], read from its text alone (not
 * through record/screen.ts, whose reading the check tests):
 *   SAP GUI scripting, Web GUI   txtKUAGV-KUNNR  field  Sold-To Party = "1000"  (read-only)
 *   DIAG                         r3  Sold-To Party  KUAGV-KUNNR@20="1000"  ZX-A@40=[typed]   (several on a row)
 *   Fiori                        Input #soldTo "Sold-To Party": "1000" (read-only)
 */
export function shownFields(view: string): [string, string][] {
  const out: [string, string][] = [];
  for (const l of view.split("\n")) {
    const sg = /^(\S+) {2}field {2}/.exec(l);
    if (sg) {
      const at = l.indexOf('= "', sg[0].length);
      const v = at < 0 ? undefined : quotedAt(l, at + 2);
      if (v) out.push([sg[1] as string, v]);
    } else if (/^r\d+ {2}/.test(l) && !/^r\d+ {2}(?:table|list|grid|tree) /.test(l)) {
      // Each "NAME@col=" on the row: the name runs back from "@" to a space, the column is digits.
      for (let at = l.indexOf("@"); at >= 0; at = l.indexOf("@", at + 1)) {
        const start = l.lastIndexOf(" ", at) + 1;
        let p = at + 1;
        while (p < l.length && l[p] !== undefined && /\d/.test(l[p] as string)) p++;
        if (p === at + 1 || l[p] !== "=" || start === at) continue;
        const name = l.slice(start, at);
        const close = l.indexOf("]", p + 1);
        const v = l[p + 1] === "[" ? (close < 0 ? undefined : l.slice(p + 2, close)) : quotedAt(l, p + 1);
        if (v) out.push([name, v]);
      }
    } else {
      const fi = /^\s*[\w.]+ #(\S+) /.exec(l);
      const at = fi ? l.indexOf('": "', fi[0].length) : -1;
      const v = at < 0 ? undefined : quotedAt(l, at + 3);
      if (fi && v) out.push([fi[1] as string, v]);
    }
  }
  return out;
}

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

  // Fields: each field the compact view shows with a value, read through the SDK, gives that value; one the SDK
  // does not find, or reads empty, is misread too.
  const shown = shownFields(view).slice(0, 30);
  const misread: string[] = [];
  for (const [handle, want] of shown) {
    // The compact view cuts an id to a handle: the SDK's id for it is the one id that is it or ends with it.
    const ids = screen.controls.filter((c) => c.id === handle || c.id.endsWith(`/${handle}`)).map((c) => c.id);
    const st = await sap.field(ids.length === 1 ? (ids[0] as string) : handle).state();
    if (!st.found || st.value !== want) misread.push(`${handle} shows "${want}", the SDK ${st.found ? `read "${st.value ?? ""}"` : "found no such field"}`);
  }
  out.push({
    check: READ_CHECKS[0] as string,
    status: shown.length === 0 ? "not run" : misread.length ? "fail" : "ok",
    detail: shown.length === 0 ? "no field with a value in the compact view" : `${shown.length - misread.length} of ${shown.length} as shown${misread.length ? `; not: ${misread.slice(0, 10).join("; ")}` : ""}`,
  });

  // A table: rows when it has some, and each cell the full view lists (a cell control) among the cells read.
  const table = screen.controls.find((c) => c.type === "table" || c.type === "grid");
  if (!table) out.push({ check: READ_CHECKS[1] as string, status: "not run", detail: "no table or grid on this screen" });
  else {
    // A Fiori table read alone gives its rows for a range only.
    const g = await sap.grid(table.id).state(screen.surface === "fiori" ? { from: 0, to: 9 } : undefined);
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
