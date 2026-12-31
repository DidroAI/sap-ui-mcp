/** A recorded step in a tester's words, shared by the exports people read (Cloud ALM, Gherkin) and the comments of the others. */
import { functionKeyName } from "../../core/vkeys.js";
import { tickOf } from "../../core/tick.js";
import type { Check, SapTest, Step } from "../../view/format.js";
import { lastSegment } from "../../core/ids.js";

/** SAP's virtual keys as a tester knows them. */
export function keyName(k: unknown): string {
  if (typeof k !== "number") return String(k);
  const named: Record<number, string> = { 0: "Enter", 2: "F2 (Choose)", 3: "F3 (Back)", 4: "F4 (value help)", 8: "F8 (Execute)", 11: "Ctrl+S (Save)", 12: "F12 (Cancel)", 15: "Shift+F3 (Exit)" };
  if (named[k]) return named[k];
  return functionKeyName(k) ?? `key ${k}`;
}

/** The SAP name in a control's id ("VBAK-VBELN"); none in a Web Dynpro stable id ("page_header.btn_save"). */
const techOf = (id: string) => {
  const last = lastSegment(id);
  return /[.:]/.test(last) ? "" : last.replace(/^[a-z]+(?=[A-Z])/, "");
};

/**
 * Refuses a recording with a step a person did that maps to no action (`unmapped`): an export would skip it
 * and run another flow without a word. A replay stops at it the same way.
 */
export function refuseUnmapped(test: SapTest): void {
  const i = test.steps.findIndex((s) => s.unmapped && !s.action);
  if (i < 0) return;
  throw new Error(`step ${i + 1} was recorded from what ${test.recorded.surface === "sapgui" ? "SAP GUI's recorder wrote" : "Web GUI sent"} (${test.steps[i]?.unmapped}), which no export can write: the exported test would skip it. Record the transaction again without that step, or let the agent do that part with sap_act while the recording runs`);
}

/**
 * The first line of an exported test, without its end: who did the steps (`recorded.actor`, never a name), where and
 * when. The library page reads who back from it (`recordedBy`).
 */
export function recordedLine(test: SapTest): string {
  const r = test.recorded;
  const by = r.actor === "person" ? "by a person " : r.actor === "agent" ? "by an agent " : "";
  return `// Recorded ${by}on ${r.surface}${r.method ? ` (${r.method})` : ""}${r.system ? ` ${r.system}${r.client ? `/${r.client}` : ""}` : ""}${r.at ? `, ${r.at.slice(0, 10)}` : ""}`;
}

/** Who did the steps of a `*.sap.ts`, as `recordedLine` wrote it in the comments the file starts with; undefined when they do not say. */
export function recordedBy(src: string): "person" | "agent" | undefined {
  for (const line of src.split(/\r?\n/)) {
    if (!line.startsWith("//")) return undefined;
    // The first such line decides: a description below it is a comment too.
    const m = /^\/\/ Recorded (?:by (a person|an agent) )?on (?:sapgui|webgui|webdynpro|fiori)\b/.exec(line);
    if (m) return m[1] === "a person" ? "person" : m[1] ? "agent" : undefined;
  }
  return undefined;
}

/** The environment variable an exported test reads a variable from: SAP_VAR_<NAME>. */
export const envName = (k: string) => `SAP_VAR_${k.toUpperCase()}`;

/** What an export that only describes the test writes for a secret's value: it is never in the recording. */
export const SECRET_VALUE = "(secret: never recorded, give it when you run the test)";

/** `"Standard Order" (VBAK-VBELN)`: the label a tester sees, and the field name a consultant looks for. */
export function controlName(s: Step): string {
  const id = String(s.target?.id ?? s.action?.id ?? "");
  const tech = techOf(id);
  const label = s.target?.label;
  // The field name helps a consultant find a field; a tab or a button has none worth showing.
  const named = ["field", "checkbox", "radio", "dropdown"].includes(s.target?.type ?? "") && /[A-Z]/.test(tech);
  return label ? `"${label}"${named ? ` (${tech})` : ""}` : tech || s.target?.handle || id;
}

const SCROLL_WORDS: Readonly<Record<string, string>> = {
  next: "Scroll down",
  down: "Scroll down",
  prev: "Scroll up",
  up: "Scroll up",
  first: "Scroll to the top",
  top: "Scroll to the top",
  last: "Scroll to the bottom",
  bottom: "Scroll to the bottom",
  right: "Scroll right",
  left: "Scroll left",
  rightmost: "Scroll to the far right",
  leftmost: "Scroll to the far left",
};

/** A scroll's `to`: a row counted from 0, or a direction (`next` when absent). */
function scrolling(to: unknown): string {
  if (typeof to === "number" || (typeof to === "string" && /^\d+$/.test(to.trim()))) return `Scroll to row ${Number(to) + 1}`;
  return SCROLL_WORDS[String(to ?? "next").trim().toLowerCase()] ?? `Scroll ${String(to)}`;
}

/** `VBELN is 4711 and POSNR is 10`: a row's key cells in a tester's words. */
export const rowWords = (key: Record<string, string>): string =>
  Object.entries(key)
    .map(([k, v]) => `${k} is ${v || "blank"}`)
    .join(" and ");

/** What the tester does at this step, as one sentence without a full stop. */
export function doing(s: Step): string {
  const said = doingAt(s);
  if (!s.row) return said;
  // A row named by its cells: "the row where ...", whatever its number is then.
  const where = `the row where ${rowWords(s.row.key)}`;
  return /\brow \d+\b/.test(said) ? said.replace(/\brow \d+\b/, where) : `${said} in ${where}`;
}

function doingAt(s: Step): string {
  const a = s.action;
  if (!a) return "Check the screen";
  const v = String(a.value ?? "");
  const what = controlName(s);
  switch (a.do) {
    case "okcode": {
      const t = /^\/[nN](\S+)$/.exec(v)?.[1];
      return t ? `Start transaction ${t.toUpperCase()} (enter ${v} in the command field)` : `Enter ${v} in the command field`;
    }
    case "open":
      return `Open the application ${String(a.app ?? "")}${typeof a.config === "string" ? ` (configuration ${a.config})` : ""}`;
    case "set":
      return `Enter "${v}" in the field ${what}`;
    case "key":
      return `Press ${keyName(a.key)}`;
    case "press":
    case "click":
      return `Press the button ${what}`;
    case "select":
      // A column and no row: a Web GUI table's column selected by its header; a Fiori table's columns selected in its
      // settings, which shows them (surfaces/fiori/driver.ts showColumns).
      if (a.row === undefined && typeof a.col === "string" && a.col.trim() && !s.target?.type?.startsWith("tab")) return `Select the column "${a.col.trim()}" of ${what}`;
      if (s.target?.type === "tabs" && typeof a.value === "string") return `Open the tab "${a.value}"`;
      return s.target?.type === "tab" ? `Open the tab ${what}` : `Select ${a.row !== undefined ? `row ${Number(a.row) + 1} of ` : ""}${what}`;
    case "check":
      return `${tickOf(a.value) === false ? "Clear" : "Tick"} the checkbox ${what}`;
    case "combo":
      return `Choose "${String(a.key ?? a.value ?? "")}" in the dropdown ${what}`;
    case "f4":
      return `Open the value help of the field ${what}`;
    case "dblclick":
      return `Double-click ${what}`;
    case "focus":
      return `Put the cursor in ${what}`;
    case "tree":
      return `${a.how === "expand" ? "Expand" : a.how === "select" ? "Select" : "Double-click"} the tree node ${typeof a.path === "string" && a.path ? `at ${a.path}` : String(a.node ?? "")} in ${what}`;
    case "grid":
      // A column with no row: the column itself is selected.
      if (a.row === undefined && a.col && (a.how === undefined || a.how === "select")) return `Select column ${a.col} of the list ${what}`;
      return `${a.how === "select" ? "Select" : a.how === "context" ? "Right-click" : "Double-click"} row ${Number(a.row ?? 0) + 1}${a.col ? `, column ${a.col}` : ""} of the list ${what}`;
    case "toolbar":
      return `Press the toolbar button ${String(a.button ?? "")} of ${what}`;
    case "scroll":
      return scrolling(a.to);
    default:
      return `${a.do} ${what}`;
  }
}

/** A grid's or table's name from its id: "GRID" for ".../cntlGRID/shellcont/shell", "ZITEMS" for ".../tblZITEMS". */
export const listName = (id: string): string => {
  const seg = id.split("/").filter((x) => x && !/^(shell|shellcont)(\[\d+\])?$/.test(x)).at(-1) ?? id;
  return seg.replace(/^(cntl|tbl)(?=[A-Z0-9_])/, "") || id;
};

/** A status bar message type in a tester's words. */
const STATUS_WORDS: Readonly<Record<string, string>> = { S: "a success message", I: "an information message", W: "a warning", E: "an error message", A: "an abort message" };

export function checkText(c: Check): string {
  const verb = c.op === "equals" ? "is" : c.op === "contains" ? "contains" : "matches";
  if (c.check === "status") return `The status bar ${c.op === "equals" ? "says" : verb} "${c.value}"`;
  if (c.check === "title") return `The window title ${verb} "${c.value}"`;
  if (c.check === "transaction") return `The transaction ${verb} ${c.value}`;
  if (c.check === "text") return `The screen ${c.op === "matches" ? "matches" : "shows"} "${c.value}"`;
  if (c.check === "statusType") return `The status bar shows ${STATUS_WORDS[c.value] ?? `a message of type ${c.value}`}`;
  const tech = techOf(c.id ?? "");
  const named = c.label ? `"${c.label}"${tech ? ` (${tech})` : ""}` : tech || (c.id ?? "");
  if (c.check === "cell") return `In the list ${c.label ? `"${c.label}"` : listName(c.id ?? "")}, the row where ${rowWords(c.row ?? {})}: column ${c.col ?? ""} ${verb} "${c.value}"`;
  const yes = c.value === "true";
  if (c.check === "visible") return `The ${c.type === "button" ? "button" : "field"} ${named} is ${yes ? "shown" : "not shown"}`;
  if (c.check === "editable") return `The field ${named} ${yes ? "can be changed" : "cannot be changed"}`;
  if (c.check === "checked") return `The ${c.type === "radio" ? "radio button" : "checkbox"} ${named} is ${yes ? "ticked" : "not ticked"}`;
  return `The ${c.type === "checkbox" ? "checkbox" : "field"} ${c.label ? `"${c.label}"${tech ? ` (${tech})` : ""}` : tech || (c.id ?? "")} ${c.type === "checkbox" && c.op === "equals" ? (c.value === "true" ? "is ticked" : "is not ticked") : `${verb} "${c.value}"`}`;
}

/** What the tester should see after the step: a new screen, the status bar, then the marked checks. */
export function expected(s: Step): string[] {
  const out: string[] = [];
  const a = s.after;
  if (a?.title && (a.title !== s.on?.title || a.program !== s.on?.program || a.screen !== s.on?.screen)) out.push(`The screen "${a.title}" appears`);
  if (a?.status?.text && !(s.expect ?? []).some((c) => c.check === "status")) out.push(`The status bar says "${a.status.text}"`);
  for (const c of s.expect ?? []) out.push(checkText(c));
  for (const c of s.capture ?? []) out.push(`Note the value of ${c.from === "field" ? `the field "${c.label ?? c.id}"` : c.from === "status" ? "the status bar" : "the window title"} as \${${c.var}}`);
  return out;
}

/**
 * Recording text on one line, for a comment (`//`, `'`) or another place a line break would end: every
 * control character and line separator a parser or an editor may break a line on becomes a space.
 * A recording comes from anyone; its text must never become a statement of an export.
 */
export const oneLine = (text: string): string => text.replace(/\r\n|[\x00-\x1f\x7f\x85\u2028\u2029]/g, " ");

/** `${order}` as people write a placeholder: `<order>`. */
export const human = (text: string) => text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, "<$1>");

export const systemOf = (t: SapTest) => `${t.recorded.system ?? "the SAP system"}${t.recorded.client ? `, client ${t.recorded.client}` : ""}`;
export const surfaceName = (t: SapTest) => (t.recorded.surface === "sapgui" ? "SAP GUI for Windows" : t.recorded.surface === "webgui" ? "SAP GUI for HTML (Web GUI)" : t.recorded.surface === "webdynpro" ? "Web Dynpro" : "SAP Fiori");
