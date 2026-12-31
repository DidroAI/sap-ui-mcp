/**
 * SAP GUI's own script recorder (Script Recording and Playback) writes a
 * VBScript of `session.findById(...)` calls. This turns one back into a
 * recorded test: the inverse of export/vbs.ts, which writes the same calls.
 *
 * Each line is mapped to an action, dropped as noise (the recorder's header,
 * the cursor, the window size), or refused: a line that cannot be mapped
 * stops the import with its line number. A loop or a condition is not
 * imported; the import says which lines it left out.
 *
 * Nothing here runs anything: the result is a file, and its replay goes
 * through the guard like every other.
 */
import { normalizeAction } from "../guard/action.js";
import { entryCode } from "../surfaces/sapgui/assess.js";
import { FORMAT, parseTest, type Capture, type Check, type SapTest, type Step, serializeTest } from "../view/format.js";
import { lastSegment } from "../core/ids.js";
import { isSave } from "./tidy.js";

export class VbsImportError extends Error {
  override name = "VbsImportError";
}

export interface VbsImport {
  test: SapTest;
  /** Blocks (loops, conditions, procedures) not imported, one line each: "lines 12-18: a For loop". */
  skipped: string[];
}

// ---- reading one line ----------------------------------------------------------

type Tok = { k: "str"; v: string } | { k: "num"; v: number } | { k: "id"; v: string } | { k: "p"; v: string };

/** A line without its comment, split at ":" (VBScript's statement separator), strings left whole. */
function split(line: string): { parts: string[]; comment?: string } {
  const parts: string[] = [];
  let cur = "";
  let str = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (str) {
      cur += c;
      if (c === '"') str = false;
      continue;
    }
    if (c === '"') {
      str = true;
      cur += c;
    } else if (c === "'") {
      parts.push(cur);
      return { parts: parts.map((p) => p.trim()).filter(Boolean), comment: line.slice(i + 1).trim() };
    } else if (c === ":") {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  const rem = parts.findIndex((p) => /^\s*rem(\s|$)/i.test(p));
  if (rem >= 0) return { parts: parts.slice(0, rem).map((p) => p.trim()).filter(Boolean), comment: parts.slice(rem).join(":").trim().slice(3).trim() };
  return { parts: parts.map((p) => p.trim()).filter(Boolean) };
}

function lex(code: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i] as string;
    if (/\s/.test(c)) i++;
    else if (c === '"') {
      let v = "";
      i++;
      for (;;) {
        if (i >= code.length) throw new Error("a string is not closed");
        if (code[i] === '"') {
          if (code[i + 1] === '"') {
            v += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        v += code[i];
        i++;
      }
      out.push({ k: "str", v });
    } else if (/[0-9]/.test(c)) {
      const m = /^[0-9]+/.exec(code.slice(i))?.[0] ?? "";
      out.push({ k: "num", v: Number(m) });
      i += m.length;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(code.slice(i))?.[0] ?? "";
      out.push({ k: "id", v: m });
      i += m.length;
    } else if (".(),=&+-".includes(c)) {
      out.push({ k: "p", v: c });
      i++;
    } else throw new Error(`"${c}" is not part of a recorded line`);
  }
  return out;
}

/** A dotted path: `session.findById("x").text`, `v_order`, `ChrW(10)`. */
interface Seg {
  name: string;
  args?: Value[];
}
type Value = { t: "text"; v: string } | { t: "num"; v: number } | { t: "bool"; v: boolean } | { t: "path"; path: Seg[] };
interface Statement {
  path: Seg[];
  assign?: Value;
  args?: Value[];
}

const CHARS: Record<string, string> = { vbcr: "\r", vblf: "\n", vbcrlf: "\r\n", vbnewline: "\r\n", vbtab: "\t" };

class Parser {
  i = 0;
  constructor(
    readonly toks: Tok[],
    readonly variable: (name: string) => string,
  ) {}
  peek(): Tok | undefined {
    return this.toks[this.i];
  }
  is(v: string): boolean {
    const t = this.peek();
    return t?.k === "p" && t.v === v;
  }
  take(v: string): void {
    if (!this.is(v)) throw new Error(`expected "${v}"`);
    this.i++;
  }
  path(): Seg[] {
    const segs: Seg[] = [];
    for (;;) {
      const t = this.peek();
      if (t?.k !== "id") throw new Error("expected a name");
      this.i++;
      const seg: Seg = { name: t.v };
      if (this.is("(")) {
        this.i++;
        seg.args = [];
        if (!this.is(")"))
          for (;;) {
            seg.args.push(this.expr());
            if (this.is(")")) break;
            this.take(",");
          }
        this.take(")");
      }
      segs.push(seg);
      if (!this.is(".")) return segs;
      this.i++;
    }
  }
  term(): Value {
    const t = this.peek();
    if (!t) throw new Error("a value is missing");
    if (t.k === "str") return this.i++, { t: "text", v: t.v };
    if (t.k === "num") return this.i++, { t: "num", v: t.v };
    if (t.k === "p" && t.v === "-") {
      this.i++;
      const n = this.peek();
      if (n?.k !== "num") throw new Error('expected a number after "-"');
      this.i++;
      return { t: "num", v: -n.v };
    }
    const path = this.path();
    const [head] = path;
    const name = head?.name.toLowerCase() ?? "";
    if (path.length === 1 && !head?.args) {
      if (name === "true" || name === "false") return { t: "bool", v: name === "true" };
      if (CHARS[name] !== undefined) return { t: "text", v: CHARS[name] };
      if (name.startsWith("v_")) return { t: "text", v: `\${${this.variable(head?.name.slice(2) ?? "")}}` };
    }
    if (path.length === 1 && (name === "chrw" || name === "chr") && head?.args?.length === 1 && head.args[0]?.t === "num") return { t: "text", v: String.fromCharCode(head.args[0].v) };
    return { t: "path", path };
  }
  expr(): Value {
    const first = this.term();
    if (!this.is("&") && !this.is("+")) return first;
    let v = text(first);
    while (this.is("&") || this.is("+")) {
      this.i++;
      v += text(this.term());
    }
    return { t: "text", v };
  }
  statement(): Statement {
    const path = this.path();
    if (this.is("=")) {
      this.i++;
      const assign = this.expr();
      this.end();
      return { path, assign };
    }
    if (!this.peek()) return { path };
    const args: Value[] = [];
    for (;;) {
      args.push(this.expr());
      if (!this.peek()) break;
      this.take(",");
    }
    return { path, args };
  }
  end(): void {
    if (this.peek()) throw new Error("more follows than a recorded line has");
  }
}

function text(v: Value | undefined): string {
  if (v?.t === "text") return v.v;
  if (v?.t === "num") return String(v.v);
  throw new Error("expected a text in quotes");
}

// ---- the recording -------------------------------------------------------------

/** The procedures export/vbs.ts writes into every script: dropped with their bodies. */
const OUR_PROCEDURES = new Set(["var", "fail", "landed", "expect", "capture", "nodekey", "nodeatpath", "pathstep", "nodetext", "keytext"]);
/** The recorder's own header and lines that set up the script, not the SAP session. */
const BOILERPLATE = /^(set\s+\w+\s*=|dim\s|option\s+explicit$|on\s+error\s|wscript\.)/i;
/** What the recorder writes that is no step of its own: the cursor (kept in Pending, a step after it may act on its row), the window. */
const NOISE = new Set(["caretposition", "setfocus", "setselectionindexes", "maximize", "resizeworkingpane", "restore", "iconify", "topnode", "firstvisiblecolumn", "currentcellrow", "currentcellcolumn"]);

const BLOCK_START: [RegExp, string, RegExp][] = [
  [/^if\b.*\bthen$/i, "an If block", /^end\s+if$/i],
  [/^for\s+each\b/i, "a For Each loop", /^next\b/i],
  [/^for\b/i, "a For loop", /^next\b/i],
  [/^do\b/i, "a Do loop", /^loop\b/i],
  [/^while\b/i, "a While loop", /^wend$/i],
  [/^select\s+case\b/i, "a Select Case block", /^end\s+select$/i],
  [/^((public|private)\s+)?sub\s+(\w+)/i, "a Sub", /^end\s+sub$/i],
  [/^((public|private)\s+)?function\s+(\w+)/i, "a Function", /^end\s+function$/i],
  [/^with\b/i, "a With block", /^end\s+with$/i],
];

const DROP_ID_PREFIX = /^\/app\/con\[\d+\]\/ses\[\d+\]\//i;
const OKCODE_FIELD = /^wnd\[\d+\]\/tbar\[0\]\/okcd$/i;
const ENTER_BUTTON = /^wnd\[\d+\]\/tbar\[0\]\/btn\[0\]$/i;
const WINDOW = /^wnd\[\d+\]$/i;
/** A password field: its id starts with "pwd" (as surfaces/sapgui/driver.ts tells one; `pwd/NS/FIELD` too). */
const PASSWORD_ID = /(^|\/)pwd[^/]*$/i;
/** A cell of a table control or a classic list: what a button or a key after it does depends on the row the cursor is on. */
const ROW_CELL = /\[\d+,\d+\]$/;
/** Actions that do not depend on where the cursor was. */
const ENTRY = new Set(["set", "check", "combo", "focus"]);
const isPasswordId = (id: string): boolean => PASSWORD_ID.test(id) || /^pwd/i.test(lastSegment(id));

interface Pending {
  /** A command typed into the command field, waiting for Enter. */
  okcode?: { id: string; value: string; line: number } | undefined;
  /**
   * The cursor on a grid cell (setCurrentCell), waiting for a select or a double-click. A row below 0 is a column's
   * header (a click on it: setCurrentCell -1, "COL", then selectColumn "COL"); `header`: the line that put it there.
   */
  cell?: { id: string; row?: number; col?: string; line: number; header?: { line: number; code: string } | undefined } | undefined;
  /** A toolbar button's menu opened, waiting for its entry. */
  menu?: { id: string; button: string; line: number } | undefined;
  /** The row selectedRows just selected, which a doubleClickCurrentCell after it turns into a double-click. */
  selected?: { step: Step; id: string; row: number; col: string } | undefined;
  /** The control the cursor is on, for F2 and F4. */
  focus?: string | undefined;
}

/** A line as an error shows it: a password typed into a pwd field is never shown. */
const shortLine = (s: string) => {
  const t = /findById\(\s*"[^"]*\/pwd[^"/]*"\s*\)/i.test(s) ? s.replace(/=.*$/s, "= ***") : s;
  return t.length > 120 ? `${t.slice(0, 117)}...` : t;
};
const HINT = "Remove the line, import again, and add the step by hand (docs/reference/actions.md).";

/** A .vbs as SAP GUI saved it: UTF-8, UTF-16 with its byte order mark, or the Windows code page. */
export function scriptText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** What a line that maps to no action is called: its method and control, never its values (one may be a password). */
function lineName(code: string): string {
  const m = /^\s*session\.findById\(\s*"([^"]*)"\s*\)\.([A-Za-z.]+)/i.exec(code);
  return m ? `${m[2]} on ${m[1]?.replace(DROP_ID_PREFIX, "")}` : "a line it could not read";
}

/**
 * The test a recorder's `.vbs` holds. `at`: when it was recorded (the file's time). Throws VbsImportError with the
 * line number for a line that cannot be mapped.
 *
 * `recorded`: the script SAP GUI just wrote for a person recording (surfaces/sapgui/person.ts), deleted since: nobody can
 * correct it and import again, so nothing stops the import. A line that cannot be mapped is a step `unmapped`, where
 * a replay stops; a password line is dropped with a note on the step after it; a grid's scrolling is no step. The
 * cursor on a row is kept: a "focus" step before the step that acts there.
 */
export function importVbs(source: string, opts: { name: string; at: string; file?: string; recorded?: boolean }): VbsImport {
  const live = opts.recorded === true;
  const raw = source.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const steps: Step[] = [];
  const skipped: string[] = [];
  const variables: SapTest["variables"] = {};
  const captured = new Set<string>();
  const numbered = new Map<number, Step>();
  const unnumbered = new Set<Step>();
  let start: string | undefined;
  let cleanStart: string | undefined;
  const p: Pending = {};
  /** The column the cursor was last on in each grid: the recorder writes only what changed, so a new row can come alone. */
  const columns = new Map<string, string>();
  let n = 0;

  const fail = (line: number, code: string, why: string, todo = HINT): never => {
    throw new VbsImportError(`line ${line}: ${shortLine(code)}: ${why}. ${todo}`);
  };
  /** The password fields typed into since the last step (`live`). */
  let passwords: string[] = [];
  const passwordNote = (when: string) => `A password was typed into ${[...new Set(passwords)].join(", ")} ${when} this step: not recorded, and a replay does not type it.`;
  const add = (s: Step) => {
    if (passwords.length) s.note = passwordNote("before");
    passwords = [];
    steps.push(s);
  };
  /** `live`: a step a replay stops at. */
  const unmapped = (what: string) => {
    p.focus = undefined;
    p.selected = undefined;
    add({ unmapped: what });
  };
  const push = (action: Record<string, unknown>) => {
    if (live)
      try {
        normalizeAction(action);
      } catch {
        // Not one the server takes: the reason could repeat a typed value.
        return unmapped(`${String(action.do)}${action.id ? ` on ${String(action.id)}` : ""}`);
      }
    const cell = p.focus;
    const leaves = action.do === "okcode" && /^\/[no]/i.test(String(action.value));
    if (live && cell && ROW_CELL.test(cell) && cell !== action.id && !leaves && !ENTRY.has(String(action.do))) add({ action: { do: "focus", id: cell } });
    const s: Step = { action };
    // The script has no screens to rate a step on: a save by its key or button is known all the same.
    if (isSave(s)) s.risk = "commit";
    add(s);
    unnumbered.add(s);
    p.focus = undefined;
    p.selected = undefined;
  };
  /** Whatever waits and is not taken by the line now: a cell is the cursor; a menu or a command not sent stops the import. */
  const flush = () => {
    p.selected = undefined;
    if (live && p.menu) {
      const m = p.menu;
      p.menu = undefined;
      unmapped(`pressToolbarContextButton on ${m.id}, no entry chosen`);
    }
    if (live && p.okcode) {
      const o = p.okcode;
      p.okcode = undefined;
      if (o.value) unmapped("a command typed into the command field and not sent with Enter");
    }
    if (p.menu) fail(p.menu.line, `pressToolbarContextButton "${p.menu.button}"`, "a toolbar menu was opened and no entry chosen", "Choose the entry in the recording (selectContextMenuItem), or remove the line.");
    if (p.okcode) {
      const o = p.okcode;
      p.okcode = undefined;
      // The guard refuses a "set" on the command field: a test with one could never pass.
      if (o.value) fail(o.line, `session.findById("${o.id}").text = "${o.value}"`, "a command typed into the command field and not sent with Enter", 'Add session.findById("wnd[0]").sendVKey 0 after it, or remove the line, and import again.');
    }
    if (p.cell) {
      const c = p.cell;
      p.cell = undefined;
      // The cursor on a column's header that no selectColumn took: no action puts it there. Its row alone, the
      // column not said, is dropped from a file as before.
      if (c.row !== undefined && c.row < 0) {
        if (live) unmapped(`the cursor on a column header of ${c.id}`);
        else if (c.col !== undefined && c.header)
          fail(c.header.line, c.header.code, "the cursor on a column's header, with no selectColumn after it, has no action in a recorded test", `Remove the line, or put selectColumn "${c.col}" after it (that selects the column), and import again.`);
        return;
      }
      const col = c.col ?? (live && c.row !== undefined ? columns.get(c.id) : undefined);
      if (c.row !== undefined && col !== undefined) push({ do: "grid", id: c.id, row: c.row, col, how: "cell" });
      else if (live) unmapped(`the cursor on ${c.id}, its ${c.row === undefined ? "row" : "column"} not said`);
    }
  };
  const variable = (line: number, code: string) => (name: string) => {
    if (!variables[name] && !captured.has(name)) fail(line, code, `v_${name} is not set before it is used`, `Set it with v_${name} = Var("${name}", "<value>") above, or write the value in its place.`);
    return name;
  };
  /** The step `Landed n`, `Expect n` or `Capture n` belongs to: export/vbs.ts numbers its steps. */
  const stepNumber = (k: number, create: boolean): Step | undefined => {
    const known = numbered.get(k);
    if (known) return known;
    const last = steps[steps.length - 1];
    if (last && unnumbered.has(last)) {
      unnumbered.delete(last);
      numbered.set(k, last);
      return last;
    }
    if (!create) return undefined;
    const s: Step = {};
    steps.push(s);
    numbered.set(k, s);
    return s;
  };

  // Lines joined where one ends in " _" (VBScript's continuation).
  const lines: { n: number; text: string }[] = [];
  for (let i = 0; i < raw.length; i++) {
    let text = raw[i] as string;
    const at = i + 1;
    while (/\s_\s*$/.test(text) && i + 1 < raw.length && !/^\s*'/.test(text)) text = text.replace(/\s_\s*$/, " ") + (raw[++i] as string);
    lines.push({ n: at, text });
  }

  for (let li = 0; li < lines.length; li++) {
    const { n: line, text: src } = lines[li] as { n: number; text: string };
    n = line;
    const trimmed = src.trim();
    const clean = /^'\s*A clean start: the recording began in (.+)\.$/.exec(trimmed);
    if (clean) cleanStart = clean[1];
    // export/vbs.ts writes a step it could not write as a TODO: that step is not in the file.
    if (/^'\s*TODO:/.test(trimmed)) skipped.push(`line ${line}: ${shortLine(trimmed.slice(1).trim())}`);
    const { parts, comment } = split(src);
    if (!parts.length) continue;
    const head = parts.join(" : ");

    // A block: dropped when it is the header's or export/vbs.ts's own, else left out and reported.
    const block = BLOCK_START.find(([re]) => re.test(head));
    if (block) {
      const [, what] = block;
      const body: string[] = [];
      const stack: RegExp[] = [block[2]];
      let end = li;
      while (stack.length && ++end < lines.length) {
        const t = split((lines[end] as { text: string }).text).parts.join(" : ");
        if (!t) continue;
        const top = stack[stack.length - 1] as RegExp;
        if (top.test(t)) {
          stack.pop();
          continue;
        }
        const inner = BLOCK_START.find(([re]) => re.test(t));
        if (inner) stack.push(inner[2]);
        body.push(t);
      }
      if (stack.length) fail(line, head, `${what} that does not end`, "Close it, or remove it.");
      const proc = /^(?:(?:public|private)\s+)?(?:sub|function)\s+(\w+)/i.exec(head)?.[1]?.toLowerCase();
      const header = /^if\s+(not\s+)?isobject\(\w+\)\s+then$/i.test(head) && body.every((b) => BOILERPLATE.test(b));
      if (!(proc && OUR_PROCEDURES.has(proc)) && !header) {
        flush();
        if (live) unmapped(what);
        skipped.push(`lines ${line}-${(lines[end] as { n: number }).n}: ${what}`);
      }
      li = end;
      continue;
    }
    // A one-line If: the PASS line export/vbs.ts ends with, or a condition left out.
    if (/^if\b.*\bthen\b/i.test(head)) {
      if (!/\bthen\s+wscript\.(echo|quit)\b/i.test(head)) {
        flush();
        if (live) unmapped("a one-line If");
        skipped.push(`line ${line}: a one-line If`);
      }
      continue;
    }

    for (const code of parts) {
      if (BOILERPLATE.test(code)) continue;
      let st: Statement;
      try {
        const parser = new Parser(lex(code), variable(line, code));
        st = parser.statement();
      } catch (e) {
        if (live) {
          flush();
          unmapped(lineName(code));
          continue;
        }
        if (e instanceof VbsImportError) throw e;
        return fail(line, code, `not a line SAP GUI's recorder writes (${(e as Error).message})`);
      }
      try {
        statement(st, code, comment);
      } catch (e) {
        if (live) {
          unmapped(lineName(code));
          continue;
        }
        if (e instanceof VbsImportError) throw e;
        return fail(line, code, `not a line SAP GUI's recorder writes (${(e as Error).message})`);
      }
    }
  }
  // The cursor moved, and nothing was done there.
  if (live && (p.cell?.row === undefined || p.cell.col === undefined || p.cell.row < 0)) p.cell = undefined;
  flush();
  const lastStep = steps[steps.length - 1];
  if (passwords.length && lastStep) lastStep.note = [lastStep.note, passwordNote("after")].filter(Boolean).join(" ");

  function statement(st: Statement, code: string, comment: string | undefined): void {
    const line = n;
    const names = st.path.map((s) => s.name.toLowerCase());
    const head = names[0];

    // export/vbs.ts's own lines: variables, the screen after a step, checks and captures.
    if (head?.startsWith("v_") && st.path.length === 1 && st.assign?.t === "path") {
      const call = st.assign.path;
      const fn = call[0]?.name.toLowerCase();
      const name = st.path[0]?.name.slice(2) ?? "";
      if (call.length === 1 && fn === "var" && call[0]?.args?.length === 2) {
        if (text(call[0].args[0]) !== name) fail(line, code, `the variable v_${name} is read as "${text(call[0].args[0])}"`, "Give both the same name.");
        variables[name] = { value: text(call[0].args[1]), ...(comment ? { description: comment } : {}) };
        return;
      }
      if (call.length === 1 && fn === "capture" && call[0]?.args?.length === 3) {
        flush();
        const [k, actual, pattern] = call[0].args;
        const from = subject(actual, line, code);
        if (from.check === "transaction") fail(line, code, "a capture reads the status bar, a field or the title", "Capture one of those.");
        const c: Capture = { var: name, from: from.check as Capture["from"], ...(from.id ? { id: from.id } : {}), ...(text(pattern) ? { pattern: text(pattern) } : {}) };
        const s = stepNumber(num(k, line, code), true) as Step;
        (s.capture ??= []).push(c);
        captured.add(name);
        return;
      }
      fail(line, code, "an assignment that is not part of a recording");
    }
    if (head === "landed" && st.path.length === 1 && st.args?.length === 3) {
      flush();
      const s = stepNumber(num(st.args[0], line, code), false);
      const program = text(st.args[1]);
      const screen = text(st.args[2]);
      if (s?.action && program) s.after = { program, screen };
      return;
    }
    if (head === "expect" && st.path.length === 1 && st.args?.length === 5) {
      flush();
      const [k, what, actual, op, value] = st.args;
      const sub = subject(actual, line, code);
      const o = text(op);
      if (!["equals", "contains", "matches"].includes(o)) fail(line, code, `"${o}" is not a check`, "Use equals, contains or matches.");
      const label = text(what);
      const c: Check = { check: sub.check, op: o as Check["op"], value: text(value), ...(sub.id ? { id: sub.id } : {}), ...(sub.id && label !== sub.id ? { label } : {}), ...(sub.type ? { type: sub.type } : {}) };
      const s = stepNumber(num(k, line, code), true) as Step;
      (s.expect ??= []).push(c);
      return;
    }

    // NodeAtPath session.findById("<tree>"), "<path>", True: export/vbs.ts's expand along a path.
    if (head === "nodeatpath" && st.path.length === 1 && st.args?.length === 3) {
      const tree = st.args[0];
      const at = tree?.t === "path" && tree.path.length === 2 && tree.path[0]?.name.toLowerCase() === "session" && tree.path[1]?.name.toLowerCase() === "findbyid" ? text(tree.path[1].args?.[0]).replace(DROP_ID_PREFIX, "") : "";
      if (!/^wnd\[\d+\]/.test(at)) fail(line, code, "NodeAtPath is not given a session.findById(...) tree");
      flush();
      return push({ do: "tree", id: at, path: text(st.args[1]), how: "expand" });
    }
    // session.ActiveWindow.sendVKey n
    if (head === "session" && names[1] === "activewindow" && names[2] === "sendvkey" && names.length === 3) {
      vkey(num(st.args?.[0], line, code), line, code);
      return;
    }
    if (!(head === "session" && names[1] === "findbyid" && st.path[1]?.args?.length === 1)) return fail(line, code, "not a session.findById(...) call");
    const id = text(st.path[1]?.args?.[0]).replace(DROP_ID_PREFIX, "");
    if (!/^wnd\[\d+\]/.test(id)) fail(line, code, `"${id}" is not a control id (wnd[0]/...)`);
    const rest = st.path.slice(2);
    const member = rest.map((s) => s.name.toLowerCase()).join(".");
    const args = st.args ?? rest[rest.length - 1]?.args ?? [];
    const one = () => args[0];

    if (NOISE.has(member)) {
      if (member === "setfocus" || member === "caretposition") p.focus = id;
      if (member === "currentcellrow" || member === "currentcellcolumn") {
        const v = st.assign;
        // The cursor is now on the cell: F2 and F4 after it are not for the field focused before.
        p.focus = undefined;
        if (p.cell?.id !== id) {
          flush();
          p.cell = { id, line };
        }
        if (p.cell && member === "currentcellrow") {
          p.cell.row = num(v, line, code);
          p.cell.header = p.cell.row < 0 ? { line, code } : undefined;
        }
        if (p.cell && member === "currentcellcolumn") {
          p.cell.col = text(v);
          columns.set(id, p.cell.col);
        }
      }
      return;
    }
    switch (member) {
      case "text":
        if (st.assign === undefined) break;
        flush();
        // This server never types a password, and a test file is shared: the value is not written anywhere.
        if (live && isPasswordId(id)) {
          passwords.push(id);
          return;
        }
        if (isPasswordId(id)) fail(line, code, "a password is not imported: this server never types one", "Remove the line and import again; type the password yourself when the replay reaches it.");
        if (OKCODE_FIELD.test(id)) {
          p.okcode = { id, value: text(st.assign), line };
          if (!live) p.focus = undefined;
        }
        else push({ do: "set", id, value: text(st.assign) });
        return;
      case "press":
        if (p.okcode && ENTER_BUTTON.test(id)) return okcode();
        flush();
        return push({ do: "press", id });
      case "sendvkey":
        if (!WINDOW.test(id)) break;
        return vkey(num(one(), line, code), line, code);
      case "selected":
        if (st.assign === undefined) break;
        flush();
        return push({ do: "check", id, value: truth(st.assign, line, code) });
      case "key":
        if (st.assign === undefined) break;
        flush();
        return push({ do: "combo", id, key: text(st.assign) });
      case "select":
        flush();
        return push({ do: "select", id });
      case "verticalscrollbar.position":
      case "firstvisiblerow":
        if (st.assign === undefined) break;
        if (live && member === "firstvisiblerow") return;
        flush();
        return push({ do: "scroll", id, to: num(st.assign, line, code) });
      case "horizontalscrollbar.position":
        return fail(line, code, "a sideways scroll has no position in a recorded test", 'Remove the line; if a step after it needs it, add {"do":"scroll","to":"right"} by hand.');
      case "setcurrentcell": {
        flush();
        const row = num(args[0], line, code);
        // A row below 0 is the column's header: a click on it, with the selectColumn that follows (below).
        p.cell = { id, row, col: text(args[1]), line, ...(row < 0 ? { header: { line, code } } : {}) };
        columns.set(id, text(args[1]));
        p.focus = undefined;
        return;
      }
      case "selectcolumn": {
        // A click on a column's header, as the recorder writes it: the cursor on the header (setCurrentCell -1, "COL";
        // its row or its column alone when the other did not change), then selectColumn "COL". One step, the column
        // selected ("grid" with "col" and no "row"); export/vbs.ts writes the selectColumn alone.
        if (p.cell?.id === id && (p.cell.row === undefined || p.cell.row < 0)) p.cell = undefined;
        flush();
        return push({ do: "grid", id, col: text(one()), how: "select" });
      }
      case "selectedrows": {
        const rows = text(st.assign);
        if (!/^\d+$/.test(rows)) fail(line, code, `"${rows}" selects several rows; a step selects one`, "Record one row at a time, or split the line into one line per row.");
        const row = Number(rows);
        // The cell the cursor is on (setCurrentCell, or currentCellColumn with no row yet) names the column.
        const c = p.cell?.id === id && (p.cell.row === undefined || p.cell.row === row) ? p.cell : undefined;
        if (c) p.cell = undefined;
        flush();
        if (c?.col === undefined) return push({ do: "select", id, row });
        push({ do: "grid", id, row, col: c.col, how: "select" });
        p.selected = { step: steps[steps.length - 1] as Step, id, row, col: c.col };
        return;
      }
      case "doubleclickcurrentcell": {
        // The recorder's double-click on a row: setCurrentCell, selectedRows, doubleClickCurrentCell. One step.
        const sel = !p.cell && p.selected?.id === id ? p.selected : undefined;
        if (sel) {
          sel.step.action = { do: "grid", id, row: sel.row, col: sel.col };
          p.selected = undefined;
          return;
        }
        const c = p.cell?.id === id ? p.cell : undefined;
        if (c?.row !== undefined && c.row < 0) {
          p.cell = undefined;
          return fail(line, code, "a double-click on a column's header has no action in a recorded test");
        }
        if (c?.row === undefined || c.col === undefined) return fail(line, code, "a double-click on a cell that no line before names", "Put setCurrentCell <row>, \"<column>\" before it.");
        p.cell = undefined;
        flush();
        return push({ do: "grid", id, row: c.row, col: c.col });
      }
      case "presstoolbarbutton":
      case "pressbutton":
        flush();
        return push({ do: "toolbar", id, button: text(one()) });
      case "presstoolbarcontextbutton":
      case "presscontextbutton":
        flush();
        p.menu = { id, button: text(one()), line };
        p.focus = undefined;
        return;
      case "selectcontextmenuitem":
      case "selectcontextmenuitembytext": {
        const m = p.menu?.id === id ? p.menu : undefined;
        if (!m) return fail(line, code, "an entry of a right-click menu has no action in a recorded test");
        const entry = text(one()).trim();
        // A value with no lower case and no space is read as a function code at replay, never as a text.
        if (member === "selectcontextmenuitembytext" && entryCode(entry)) fail(line, code, `the entry "${entry}" is named by its text, which a replay reads as a function code`, 'Name it by its function code instead (selectContextMenuItem "<code>"), and import again.');
        p.menu = undefined;
        flush();
        return push({ do: "toolbar", id, button: m.button, value: entry });
      }
      case "expandnode":
      case "collapsenode":
      case "selectnode":
      case "doubleclicknode": {
        flush();
        const how = member === "expandnode" ? "expand" : member === "collapsenode" ? "collapse" : member === "selectnode" ? "select" : undefined;
        return push({ do: "tree", id, ...nodeRef(one(), line, code), ...(how ? { how } : {}) });
      }
      case "selectednode":
        if (st.assign === undefined) break;
        flush();
        return push({ do: "tree", id, ...nodeRef(st.assign, line, code), how: "select" });
      case "doubleclickitem":
        flush();
        return push({ do: "tree", id, ...nodeRef(args[0], line, code), col: text(args[1]) });
      case "selectitem":
        flush();
        return push({ do: "tree", id, ...nodeRef(args[0], line, code), how: "select" });
    }
    // A table control's row: getAbsoluteRow(n).selected = True.
    if (/^getabsoluterow\.selected$/.test(member) && rest[0]?.args?.length === 1 && st.assign !== undefined) {
      flush();
      const on = truth(st.assign, line, code);
      return push({ do: "select", id, row: num(rest[0].args[0], line, code), ...(on ? {} : { value: false }) });
    }
    fail(line, code, `.${rest.map((s) => s.name).join(".") || "(nothing)"} has no action in a recorded test`);
  }

  function okcode(): void {
    const o = p.okcode as { value: string };
    p.okcode = undefined;
    flush();
    // export/vbs.ts's clean start is the test's start screen, not a step.
    if (cleanStart && !steps.length && o.value.toLowerCase() === `/n${cleanStart}`.toLowerCase()) {
      start = cleanStart;
      cleanStart = undefined;
      return;
    }
    cleanStart = undefined;
    push({ do: "okcode", value: o.value });
    // Another transaction's grid can have the same id.
    columns.clear();
  }

  function vkey(k: number, line: number, code: string): void {
    if (!Number.isInteger(k) || k < 0 || k > 99) fail(line, code, `${k} is not an SAP virtual key`);
    if (k === 0 && p.okcode) return okcode();
    const focus = p.focus;
    flush();
    // F4 and F2 on the control the cursor is on: value help, and a double-click.
    if (focus && (k === 4 || k === 2)) return push({ do: k === 4 ? "f4" : "dblclick", id: focus });
    push({ do: "key", key: k });
  }

  const test: SapTest = {
    format: FORMAT,
    name: opts.name,
    ...(skipped.length ? { description: `Not imported${opts.file ? ` from ${opts.file}` : ""}: ${skipped.join("; ")}.` } : {}),
    recorded: { at: opts.at, surface: "sapgui", actor: "person" },
    start: start ? { transaction: start.toUpperCase() } : {},
    variables,
    steps,
  };
  // Each action was checked as it was added; a recording with none is said by who asked for it.
  if (live) return { test, skipped };
  if (!steps.some((s) => s.action)) throw new VbsImportError(`no SAP GUI action found${skipped.length ? ` outside the blocks left out (${skipped.join("; ")})` : ""}. Is it a script SAP GUI recorded (session.findById(...) lines)?`);
  // Every action must be one the server accepts, as for a recording read from a file.
  try {
    return { test: parseTest(serializeTest(test)), skipped };
  } catch (e) {
    throw new VbsImportError(`the import made a test the server would not take: ${(e as Error).message}`);
  }
}

function num(v: Value | undefined, line: number, code: string): number {
  if (v?.t === "num") return v.v;
  if (v?.t === "text" && /^-?\d+$/.test(v.v.trim())) return Number(v.v.trim());
  throw new VbsImportError(`line ${line}: ${shortLine(code)}: expected a number. ${HINT}`);
}

function truth(v: Value, line: number, code: string): boolean {
  if (v.t === "bool") return v.v;
  if (v.t === "num") return v.v !== 0;
  if (v.t === "text" && /^(true|false)$/i.test(v.v)) return /^true$/i.test(v.v);
  throw new VbsImportError(`line ${line}: ${shortLine(code)}: expected True or False. ${HINT}`);
}

/** A tree node: its key (nodeKey), or the path of texts export/vbs.ts's NodeAtPath(tree, path, expandLast) walks. */
function nodeRef(v: Value | undefined, line: number, code: string): { node: string } | { path: string } {
  if (v?.t === "path" && v.path.length === 1 && v.path[0]?.name.toLowerCase() === "nodeatpath" && v.path[0].args?.length === 3) return { path: text(v.path[0].args[1]) };
  return { node: nodeKey(v, line, code) };
}

/** A tree node key: as written, or inside export/vbs.ts's NodeKey(tree, key). */
function nodeKey(v: Value | undefined, line: number, code: string): string {
  if (v?.t === "path" && v.path.length === 1 && v.path[0]?.name.toLowerCase() === "nodekey" && v.path[0].args?.length === 2) return text(v.path[0].args[1]);
  if (v?.t === "text" || v?.t === "num") return text(v);
  throw new VbsImportError(`line ${line}: ${shortLine(code)}: expected a node key. ${HINT}`);
}

/** What a check or a capture reads, from the expression export/vbs.ts writes for it. */
function subject(v: Value | undefined, line: number, code: string): { check: Check["check"]; id?: string; type?: string } {
  const bad = (): never => {
    throw new VbsImportError(`line ${line}: ${shortLine(code)}: reads something a check cannot. ${HINT}`);
  };
  if (v?.t !== "path") return bad();
  let path = v.path;
  let type: string | undefined;
  // LCase(CStr(session.findById(id).Selected)): a checkbox.
  const outer = path.map((s) => s.name.toLowerCase()).join(".");
  if (outer === "lcase" && path[0]?.args?.[0]?.t === "path") {
    const inner = path[0].args[0].path;
    if (inner.length === 1 && inner[0]?.name.toLowerCase() === "cstr" && inner[0].args?.[0]?.t === "path") {
      path = inner[0].args[0].path;
      type = "checkbox";
    } else return bad();
  }
  const names = path.map((s) => s.name.toLowerCase());
  if (names[0] !== "session") return bad();
  if (!type && names.join(".") === "session.activewindow.text") return { check: "title" };
  if (!type && names.join(".") === "session.info.transaction") return { check: "transaction" };
  if (names[1] === "findbyid" && path[1]?.args?.length === 1 && names.length === 3 && names[2] === (type ? "selected" : "text")) {
    const id = text(path[1].args[0]).replace(DROP_ID_PREFIX, "");
    if (!type && /^wnd\[\d+\]\/sbar$/i.test(id)) return { check: "status" };
    return { check: "field", id, ...(type ? { type } : {}) };
  }
  return bad();
}
