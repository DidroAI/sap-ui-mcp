/**
 * The lines of a `*.sap.ts` test that sap-ts.ts and sap-ts-tidy.ts both write:
 * strings and patterns with variables, checks, the start line, the variables'
 * values and comments. Its own module so the two writers import it, not each
 * other.
 */
import { literal, templateSafe } from "../../screen/code.js";
import type { Action } from "../../core/types.js";
import type { Check, SapTest, Step } from "../../screen/format.js";
import { hiddenCells, hiddenCellsError } from "../rows.js";
import { envName, oneLine } from "./words.js";

const q = literal;
export const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
export const HOME = new Set(["SESSION_MANAGER", "SMEN", "S000"]);
/** Names a capture cannot be a `const` under: the test's own names and the words of the language. */
export const TAKEN = new Set(
  "sap vars expect test await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield async undefined arguments eval".split(" "),
);

/** How the test refers to each variable: `vars.order`, or `order` for a value a step captures. */
export type Refs = Map<string, string>;

/** A string as TypeScript: a plain literal, a variable alone, or a template literal for text with variables in it. */
export function str(text: string, refs: Refs): string {
  const whole = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(text);
  if (whole && refs.has(whole[1] as string)) return refs.get(whole[1] as string) as string;
  let used = false;
  const body = text
    .replace(/[`\\]/g, "\\$&")
    .replace(/\$\{/g, "\\${")
    .replace(/\\\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, name: string) => {
      const ref = refs.get(name);
      if (!ref) return m;
      used = true;
      return `\${${ref}}`;
    });
  return used ? `\`${templateSafe(body)}\`` : q(text);
}

/** The string literals of a line with variables in them, rewritten: `"${order}"` -> `order`. */
export function withRefs(line: string, refs: Refs): string {
  return line.replace(/"(?:[^"\\]|\\.)*"/g, (lit) => {
    const s = JSON.parse(lit) as string;
    VAR.lastIndex = 0;
    return VAR.test(s) ? str(s, refs) : lit;
  });
}

/**
 * Can this pattern be written as a `/.../` literal? Only a valid expression on one line: `/` + `*` opens a
 * comment, a line break ends the literal, and an invalid one may close early. Recording text comes from anyone.
 */
function literalSafe(pattern: string): boolean {
  if (!pattern || pattern.startsWith("*") || /[\x00-\x1f\x7f\u2028\u2029]/.test(pattern)) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** A regular expression as TypeScript: a literal, or `new RegExp("...")` when it holds variables or cannot be a literal. */
export function regex(pattern: string, refs: Refs): string {
  VAR.lastIndex = 0;
  if (VAR.test(pattern) || !literalSafe(pattern)) return `new RegExp(${str(pattern, refs)})`;
  let out = "";
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === "\\") {
      out += c + (pattern[i + 1] ?? "");
      i++;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    out += c === "/" && !inClass ? "\\/" : c;
  }
  return `/${out}/`;
}

/** How many groups a pattern has (0 when it is not a regular expression). */
export function groups(pattern: string): number {
  try {
    return (new RegExp(`${pattern}|`).exec("")?.length ?? 1) - 1;
  } catch {
    return 0;
  }
}

/** The expression that reads what a check or capture is about, as a string. */
export function reading(c: { check?: string; from?: string; id?: string | undefined }): string {
  const what = c.check ?? c.from;
  if (what === "status") return "await sap.status().text()";
  if (what === "field") return `await sap.field(${q(c.id ?? "")}).value()`;
  if (what === "title") return '(await sap.screen()).title ?? ""';
  if (what === "transaction") return '(await sap.screen()).transaction ?? ""';
  return "(await sap.screen()).text";
}

/** The SDK matcher of a yes-or-no check. */
const YES_NO_MATCHER: Readonly<Record<string, string>> = { visible: "toBeVisible", checked: "toBeChecked" };

/**
 * A step on a row named by its cells (`step.row`): the action on `sap.grid(table).row(key)`, which finds the row
 * again each time; undefined for any other step.
 */
export function rowLine(s: Step, refs: Refs): string | undefined {
  if (!s.row || !s.action) return undefined;
  // A cell the recording does not keep names no row: the replay's error, not a search for "[masked]".
  const hidden = hiddenCells(s.row.key);
  if (hidden.length) return `throw new Error(${q(hiddenCellsError(hidden))});`;
  const { row: _row, ...rest } = s.action as Action;
  const on = `sap.grid(${q(s.row.table)}).row(${q(s.row.key)})`;
  const a: Action = rest.id === s.row.table ? (({ id: _id, ...x }) => x as Action)(rest) : rest;
  const only = (...keys: string[]) => Object.keys(a).every((k) => k === "do" || keys.includes(k));
  let call: string;
  if (a.do === "grid" && a.how === "double" && typeof a.col === "string" && only("how", "col")) call = `${on}.double(${q(a.col)})`;
  else if (a.do === "select" && only()) call = `${on}.select()`;
  else if (a.do === "set" && typeof a.col === "string" && typeof a.value === "string" && only("col", "value")) call = `${on}.setCell(${q(a.col)}, ${q(a.value)})`;
  else call = `${on}.act(${q(a)})`;
  return withRefs(`await ${call};`, refs);
}

/** One check as an `expect` line. */
export function checkLine(c: Check, refs: Refs): string {
  const v = c.op === "matches" ? regex(c.value, refs) : str(c.value, refs);
  switch (c.check) {
    case "status":
      return `await expect(sap.status()).${c.op === "contains" ? "toContainText" : "toHaveText"}(${v});`;
    case "field":
      return `await expect(sap.field(${q(c.id ?? "")})).${c.op === "contains" ? "toContainValue" : "toHaveValue"}(${v});`;
    // A "contains" on the title or the transaction has no matcher of its own: the text read, to contain it as it is.
    case "title":
      return c.op === "contains" ? `expect(${reading(c)}).toContain(${v});` : `await expect(sap).toHaveTitle(${v});`;
    case "transaction":
      return c.op === "equals" ? `await expect(sap).toHaveTransaction(${v});` : `expect(${reading(c)}).${c.op === "contains" ? "toContain" : "toMatch"}(${v});`;
    case "editable":
      // toBeReadOnly, not ".not.toBeEditable": that passes too when the screen does not say.
      return `await expect(sap.field(${q(c.id ?? "")})).${c.value === "true" ? "toBeEditable" : "toBeReadOnly"}();`;
    // `.not.toBeChecked()` fails while the box is not on the screen, as the replay does; only `.not.toBeVisible()` passes then.
    case "visible":
    case "checked":
      return `await expect(sap.field(${q(c.id ?? "")}))${c.value === "true" ? "" : ".not"}.${YES_NO_MATCHER[c.check]}();`;
    case "statusType":
      return `await expect(sap.status()).toHaveType(${q(c.value)});`;
    case "cell": {
      const hidden = hiddenCells(c.row ?? {});
      if (hidden.length) return `throw new Error(${q(hiddenCellsError(hidden))});`;
      const cell = withRefs(`await sap.grid(${q(c.id ?? "")}).row(${q(c.row ?? {})}).cell(${q(c.col ?? "")})`, refs);
      return `expect(${c.op === "equals" ? `(${cell}).trim()` : cell}).${c.op === "equals" ? "toBe" : c.op === "contains" ? "toContain" : "toMatch"}(${c.op === "equals" ? str(c.value.trim(), refs) : v});`;
    }
    default:
      return `await expect(sap).toContainText(${v});`;
  }
}

/**
 * The line that starts the test clean, as a replay does when the recording does not begin with an okcode (SAP GUI,
 * Web GUI: /n and the start transaction) or an open (Web Dynpro: the start application); none on Fiori.
 */
export function startLine(test: SapTest): string | undefined {
  const first = test.steps[0]?.action;
  const t = test.start.transaction;
  if (!t || test.recorded.surface === "fiori") return undefined;
  if (test.recorded.surface === "webdynpro") {
    if (first?.do === "open") return undefined;
    const cfg = test.start.program;
    return `await sap.open(${q(t)}${cfg ? `, ${q({ config: cfg })}` : ""}); // the recording started in ${oneLine(t)}`;
  }
  if ((first?.do === "okcode" && /^\/n\S/i.test(String(first.value ?? ""))) || HOME.has(t.toUpperCase())) return undefined;
  return `await sap.okcode(${q(`/n${t}`)}); // the recording started in ${oneLine(t)}`;
}

/** A variable's value in `const vars`: the recorded one, or a secret from the environment (never in the recording). */
export const varValue = (k: string, v: { value: string; secret?: boolean | undefined }) => (v.secret ? `process.env.${envName(k)} ?? ""` : q(v.value));

/** The lines that stop the test when a secret was not given: it would type "" in its place. */
export const secretChecks = (vars: [string, { secret?: boolean | undefined }][]) =>
  vars.filter(([, v]) => v.secret).map(([k]) => `if (!vars.${k}) throw new Error(${q(`Set ${envName(k)}: the recording never keeps a secret.`)});`);

/** Text as `//` lines: one per line of the text, broken where a parser would break it. */
export const comment = (text: string) => text.split(/\r\n|[\r\n\u2028\u2029]/).map((l) => `// ${oneLine(l)}`.trimEnd());
