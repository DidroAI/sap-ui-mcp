/**
 * The ABAP Debugger's own screen, and what the agent may do in it: the new debugger (program RSTPDAMAIN, a session
 * of its own) and the classic one (program SAPMSSY3, in the debugged session's own window, which answers scripting
 * while the program is stopped; live, ECC, 2026-12-07).
 *
 * The agent steps through the program the debugger holds and reads it; nothing else. Stepping and continuing only
 * run the dialog step that stopped there, which the guard judged when the agent sent it; changing a value, a jump
 * (Goto Statement), breakpoints, watchpoints, a debugger script or ending the program change what that step does
 * and so what may be saved. A stop the server did not cause (the user's own step, or one before this server started)
 * is judged a write, so with writes off it is the user's. A debugger that is not exclusive (the classic one, or a new
 * one whose title lacks "(Exclusive)") may commit the program's database work at each step: with writes off the
 * agent only reads it.
 */
import { ActionError, type Action, type Assessment } from "../core/types.js";
import type { Control, DebuggerFacts, Screen } from "./facts.js";
import { vkeyNumber } from "./keys.js";
import { cellParts, localKey, tableColumn, tableOfColumn, tableCells } from "./table.js";

/** How long a stop stays the agent's without the server seeing it (index.ts OWN_MS), in seconds. */
export const OWN_SECONDS = 60;

/** The program the ABAP Debugger's own session runs (the new debugger, of SAP NetWeaver 7.0 and later). */
export const DEBUGGER_PROGRAM = "RSTPDAMAIN";

/** The classic ABAP Debugger's program (/hset debugger=classic): it takes over the debugged session's window. */
export const CLASSIC_PROGRAM = "SAPMSSY3";

export const isClassicDebugger = (screen: Pick<Screen, "program">): boolean => screen.program.toUpperCase() === CLASSIC_PROGRAM;
export const isDebugger = (screen: Pick<Screen, "program">): boolean => screen.program.toUpperCase() === DEBUGGER_PROGRAM || isClassicDebugger(screen);

/** A move of the stopped program: Single Step (F5), Execute (F6), Return (F7), Continue (F8), or Exit with the program running on. */
export type DebuggerMove = "step" | "over" | "return" | "continue" | "exit";

const MOVE_KEYS: Record<number, DebuggerMove> = { 5: "step", 6: "over", 7: "return", 8: "continue" };
const MOVE_NAMES: Record<DebuggerMove, string> = {
  step: "Single Step (F5)",
  over: "Execute (F6)",
  return: "Return (F7)",
  continue: "Continue (F8)",
  exit: "Exit (Application continues running)",
};
export const moveName = (m: DebuggerMove): string => MOVE_NAMES[m];

/**
 * Debugger > Exit (Application continues running): the program runs to its end without the debugger, which
 * closes (live, ECC, 2026-12-07). Its neighbour "Exit (Close Application)" ends the program: refused.
 */
export const EXIT_RUNNING = /^exit \(application continues running\)$/i;

/**
 * Fields that take a variable's name to display: the new debugger's Variables tables (the "Variable" column,
 * DYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME), the classic debugger's field names (ABDBG-VNAME1..4).
 */
const NAME_FIELD = /(-VARNAME|^ABDBG-VNAME\d+)$/i;
/**
 * A name a variable field takes: "VBAK-VBELN", "LT_ITEMS[2]-MATNR", "<FS>", "LO_ORDER->MV_ID", "CL_X=>CONST",
 * "(SAPMV45A)XVBAP". No spaces: a functional call ("lo->get( )") is not a name.
 */
const VARIABLE = /^[A-Za-z0-9_\-<>[\]/~*%$=:()]{1,200}$/;
/**
 * Changeable fields of the debugger that hold no value of the program: the Variables column, SY-SUBRC's neighbour;
 * in the classic debugger the field names, the first source line shown (ABDBG-FLINE) and the source's offset.
 */
const NAME_ONLY = /(-VARNAME|_TEXT|^ABDBG-VNAME\d+|^ABDBG-FLINE|^ABDBG-SRCOFFSET)$/i;
/** The classic debugger's value fields (ABDBG-V1VALUE): changeable once a name is displayed; a change is pending only once typed. */
const CLASSIC_VALUE = /^ABDBG-V\d+VALUE$/i;
/** Buttons of the classic debugger that only move what is shown: back to the current statement, the source up, down, left, right, the field rows. */
const CLASSIC_VIEW = /\/btn(B_POSI|PLUSBUTTON|MINUSBUTTON|B_LEFT|B_RIGHT|B_VNL|B_VNP)$/i;

/**
 * The new debugger's tabs, by id (their texts differ by logon language): Desktop 1 to 3, Standard, Structures,
 * Tables, Objects, Detail Display, Data Explorer, Break./Watchpoints, Diff, and the Variables tool's inner tabs.
 * The Script tab (tabpMAIN_TAB_SCRIPT) runs debugger scripts: not listed, so refused, as any tab not known.
 */
const READ_TABS = /\/tabp(MAIN_TAB_(1|2|3|STACK|STRUK|TABLE|OO|DETAIL|DE|BP|DIFF)|_TOOL_QVS1_[A-Z0-9_]+)$/i;

export const DEBUGGER_ALLOWED =
  'In the ABAP Debugger the agent steps and reads: keys F5 (step), F6 (step over), F7 (return), F8 (continue) or their buttons; menu Debugger > Exit (Application continues running), which runs to the end and closes the debugger; tabs; scroll; a variable name in a Variables table\'s "Variable" column, then Enter.';
export const CLASSIC_ALLOWED =
  "In the classic ABAP Debugger the agent steps and reads: keys F5 (step), F6 (step over), F7 (return), F8 (continue) or their buttons; a field name in ABDBG-VNAME1 to 4, then Enter; the buttons that scroll the source.";
const allowed = (classic: boolean) => (classic ? CLASSIC_ALLOWED : DEBUGGER_ALLOWED);

/** Why an action is refused in the debugger: what it is, and what the agent may do instead. */
export function debuggerRefusal(what: string, classic = false): string {
  return `${what} is refused in the ABAP Debugger: changing a value, a jump, breakpoints, watchpoints, scripts and ending the program change what the stopped step saves. ${allowed(classic)} Tell the user anything else you need.`;
}

/** Why a non-exclusive debugger is only read with writes off; the end of a refusal and of a stop's text. */
export const NOT_EXCLUSIVE =
  'This ABAP Debugger is not exclusive (classic, or no "(Exclusive)" in its title): each step, tab or scroll there may commit the program\'s database work, and writes are off, so the agent only reads it (sap_look). The user steps it in their SAP window.';

/** Whether a debugger runs exclusive: the new one with "(Exclusive)" in its title. The classic one never is. */
export function isExclusive(screen: Pick<Screen, "program" | "windows">): boolean {
  return !isClassicDebugger(screen) && /\(Exclusive\)/i.test(screen.windows[0]?.title ?? "");
}

/** What the agent is told when its own step stops in the classic debugger, in the session's own window; `writesOff`: it is only read then. */
export function classicStopText(at: string, writesOff = false): string {
  const head = `The step stopped at a breakpoint: this session shows the classic ABAP Debugger${at ? `, at ${at}` : ""}.`;
  if (writesOff) return `${head} ${NOT_EXCLUSIVE}`;
  return `${head} Keys F5 step, F6 step over, F7 return, F8 continue to the next breakpoint; a field name in ABDBG-VNAME1, then Enter, shows its value.`;
}

/** Where the debugger stands, from its screen: the ABAP code (program, include, line, event) or a screen's flow logic. */
export function debuggerPosition(screen: Screen): DebuggerFacts {
  if (isClassicDebugger(screen)) return classicPosition(screen);
  const out: DebuggerFacts = {};
  const title = screen.windows[0]?.title ?? "";
  const n = /\((\d+)\)/.exec(title);
  if (n) out.session = Number(n[1]);
  if (/\(Exclusive\)/i.test(title)) out.exclusive = true;
  const field = (name: string) => {
    const c = screen.windows[0]?.controls.find((x) => x.name === name || x.id.endsWith(`/txt${name}`));
    const v = c?.text?.trim();
    return v ? v : undefined;
  };
  // ABAP code (SAPLSTPDA_CARRIER 0501), or a screen's flow logic, PBO/PAI (0502).
  const program = field("PROGRAM_INFO-PROGRAM") ?? field("DYNPRO_INFO-PROGRAM");
  if (program) out.program = program;
  const include = field("PROGRAM_INFO-INCLUDE");
  if (include && include !== program) out.include = include;
  const dynpro = field("DYNPRO_INFO-DYNPNR");
  if (dynpro) out.screen = dynpro;
  const line = field("PROGRAM_INFO-LINE") ?? field("DYNPRO_INFO-DYNPLINE");
  if (line) out.line = line;
  const event = [field("PROGRAM_INFO-EVENTTYPE"), field("PROGRAM_INFO-EVENTNAME")].filter(Boolean).join(" ") || field("DYNPRO_INFO-DYNPEVENT");
  if (event) out.event = event;
  return out;
}

/** The classic debugger's source rows (ABDBG-CURRLINE[r,6]), their line numbers (ABDBG-FLINE + r) and the current one (ABDBG-ACTUAL[r,0] shows an arrow). */
function classicRows(screen: Screen): { first: number | undefined; current: number | undefined; rows: string[] } {
  const controls = screen.windows[0]?.controls ?? [];
  const fl = Number(controls.find((c) => /\/txtABDBG-FLINE$/i.test(c.id))?.text?.trim());
  const rows: string[] = [];
  let current: number | undefined;
  for (const c of controls) {
    const m = /\/txtABDBG-(CURRLINE|ACTUAL)\[(\d+),\d+\]$/i.exec(c.id);
    if (!m) continue;
    const r = Number(m[2]);
    if (m[1]?.toUpperCase() === "CURRLINE") rows[r] = c.text ?? "";
    // The arrow: B_ARRI on the statement, B_ARLE on ENDMODULE and the like; B_SPCE on every other row.
    else if (c.icon && !/^B_SPCE$/i.test(c.icon) && current === undefined) current = r;
  }
  return { first: Number.isInteger(fl) && fl > 0 ? fl : undefined, current, rows };
}

/** Where the classic debugger stands: ABAP code (screen 131: REPID, SREPID, FLINE, box EVENT) or a screen's flow logic (121: DYNAME, DYNUMB, box DEVENT). */
function classicPosition(screen: Screen): DebuggerFacts {
  const out: DebuggerFacts = { classic: true };
  const controls = screen.windows[0]?.controls ?? [];
  const field = (name: string) => {
    const v = controls.find((c) => new RegExp(`/(txt|box)ABDBG-${name}$`, "i").test(c.id))?.text?.trim();
    return v ? v : undefined;
  };
  const program = field("REPID") ?? field("DYNAME");
  if (program) out.program = program;
  const include = field("SREPID");
  if (include && include !== program) out.include = include;
  const dynpro = field("DYNUMB");
  if (dynpro) out.screen = dynpro;
  const { first, current } = classicRows(screen);
  if (first !== undefined && current !== undefined) out.line = String(first + current);
  const event = field("EVENT") ?? field("DEVENT");
  if (event) out.event = event;
  return out;
}

/** The source lines around the debugger's line, from the ABAP editor's window: "> 19: IF ..." marks it. */
export function sourceAround(screen: Screen, line: string | undefined, around = 3): string[] {
  if (isClassicDebugger(screen)) {
    // The rows the classic debugger shows, numbered when it says from which line.
    const { first, current, rows } = classicRows(screen);
    if (current === undefined) return [];
    const out: string[] = [];
    for (let r = Math.max(0, current - around); r <= Math.min(rows.length - 1, current + around); r++) out.push(`${r === current ? ">" : " "} ${first !== undefined ? `${first + r}: ` : ""}${rows[r] ?? ""}`.trimEnd());
    return out;
  }
  const at = Number(line);
  if (!Number.isInteger(at) || at < 1) return [];
  const editors = screen.windows.flatMap((w) => w.controls).filter((c) => c.sub === "AbapEditor" && c.editor);
  const e = (editors.find((c) => /SAPLSTPDA_TOOL_EDITOR/i.test(c.id)) ?? editors[0])?.editor;
  if (!e || at < e.first || at > e.last) return [];
  const out: string[] = [];
  for (let i = Math.max(e.first, at - around); i <= Math.min(e.last, at + around); i++) out.push(`${i === at ? ">" : " "} ${i}: ${e.lines[i - e.first] ?? ""}`.trimEnd());
  return out;
}

/** The move a key, a button or a menu entry makes in the debugger; undefined for anything else. */
export function debuggerMove(action: Action, target: Control | undefined): DebuggerMove | undefined {
  if (action.do === "key") {
    const k = vkeyNumber(action.key ?? action.value);
    return k === undefined ? undefined : MOVE_KEYS[k];
  }
  if ((action.do === "press" || action.do === "click") && target?.type === "GuiButton") {
    const f = /\(F([5-8])\)\s*$/i.exec((target.tip || target.text || "").trim());
    return f ? MOVE_KEYS[Number(f[1])] : undefined;
  }
  if (action.do === "select" && target?.type === "GuiMenu" && EXIT_RUNNING.test((target.text ?? "").trim())) return "exit";
  return undefined;
}

/**
 * A field that holds a change Enter would put into the program: a changeable field that is not a name field. The
 * classic debugger's value fields stay changeable once a name is displayed: a change there is pending once typed.
 */
function pendingChange(screen: Screen): Control | undefined {
  return screen.windows[0]?.controls.find((c) => {
    if (c.changeable !== true || !(c.type === "GuiTextField" || c.type === "GuiCTextField" || c.type === "GuiComboBox")) return false;
    const name = c.name || c.id.replace(/\[\d+,\d+\]$/, "").replace(/^.*\/(txt|ctxt|cmb)/, "");
    if (NAME_ONLY.test(name)) return false;
    return !(CLASSIC_VALUE.test(name) && c.modified === false);
  });
}

/** The field a "set" types into: a cell named by its id, or a table's column given with "row" and "col". */
function setField(screen: Screen, action: Action, target: Control | undefined): string | undefined {
  if (target) {
    const p = cellParts(target.id);
    if (p) return target.name || p.field;
    if (target.type === "GuiTableControl" && action.col !== undefined) {
      const n = tableColumn(screen, target, action.col);
      const cell = tableCells(screen, target).find((c) => cellParts(c.id)?.col === n);
      return cell ? cell.name || cellParts(cell.id)?.field : undefined;
    }
    return target.name;
  }
  if (typeof action.id === "string" && action.row !== undefined) return tableOfColumn(screen, action.id)?.col;
  return undefined;
}

/**
 * The guard's judgement of an action in the ABAP Debugger's own screen; throws ActionError for one outside the
 * allowlist. `own`: the server sent the step that stopped here (it judged that step), so moving it on is that step.
 * `expired`: the stop was the agent's, but the server has not seen it for OWN_MS (index.ts).
 * In a debugger that is not exclusive every roundtrip (a step, Exit, Enter, a tab, scrolling, a view button) may
 * commit the program's database work: judged a write, refused with writes off whoever's the stop is. Only what
 * stays in SAP GUI (the cursor, typing a name) is a read there.
 */
export function assessDebugger(screen: Screen, action: Action, target: Control | undefined, own: boolean, expired = false): Assessment {
  const classic = isClassicDebugger(screen);
  const exclusive = isExclusive(screen);
  const shared = (what: string): Assessment => ({ risk: "commit", reason: `${what} in a non-exclusive ABAP Debugger may commit the program's database work`, refusal: NOT_EXCLUSIVE });
  const refuse = (what: string) => new ActionError(debuggerRefusal(what, classic));
  if (screen.activeWindow && screen.activeWindow !== "wnd[0]") throw new ActionError(`A popup of the ABAP Debugger is open: the user answers it. ${allowed(classic)}`);
  const move = debuggerMove(action, target);
  if (move) {
    // A step is a roundtrip too: it would carry typed input into the stopped program, as Enter would.
    const change = pendingChange(screen);
    if (change) throw new ActionError(`${moveName(move)} is refused here: ${change.id} holds input, and the step would put it into the stopped program. The user clears or confirms it in their SAP window.`);
    if (!exclusive) return shared(moveName(move));
    const reason = `${moveName(move)} in the ABAP Debugger`;
    if (own) return { risk: "navigate", reason: `${reason}, of the step this server sent` };
    // Not the server's step: what it does is unknown (the user may have pressed Save before the breakpoint).
    const read = "you may read the debugger (sap_look, its tabs, a variable name in the Variables table).";
    return {
      risk: "commit",
      reason: `${reason} runs on a step this server did not send (the user's, or one from before it started), so it is not known to be safe`,
      instead: expired
        ? `This stop is no longer tracked as yours (not seen for ${OWN_SECONDS} s): the user continues it in their SAP window; ${read}`
        : `The user steps or continues it in their SAP window; ${read}`,
    };
  }
  const k = action.do === "key" ? vkeyNumber(action.key ?? action.value) : undefined;
  const isEnter = k === 0 || ((action.do === "press" || action.do === "click") && target?.type === "GuiButton" && /\(Enter\)\s*$/i.test((target.tip ?? "").trim()));
  if (isEnter) {
    const change = pendingChange(screen);
    if (change) throw new ActionError(`Enter is refused here: ${change.id} holds input, and Enter would put it into the stopped program. ${allowed(classic)}`);
    if (!exclusive) return shared("Enter");
    return { risk: "read", reason: "Enter in the ABAP Debugger: it displays the variables named" };
  }
  if (action.do === "key") {
    const local = localKey(action.key ?? action.value);
    if (local === "tab" || local === "backtab") return { risk: "read", reason: "Tab moves the cursor" };
    throw refuse(`Key ${String(action.key ?? action.value)}`);
  }
  switch (action.do) {
    case "scroll":
      // Scrolling, a tab and a view button go to SAP (a roundtrip of the debugger): in a non-exclusive one, a write.
      if (!exclusive) return shared("Scrolling");
      return { risk: "read", reason: "scroll in the ABAP Debugger" };
    case "focus":
      return { risk: "read", reason: "cursor in the ABAP Debugger" };
    case "select":
    case "press":
    case "click":
      // The classic debugger's buttons that only move what is shown (source rows, field rows, back to the statement).
      if (target?.type === "GuiButton" && classic && CLASSIC_VIEW.test(target.id)) return exclusive ? { risk: "read", reason: `button "${(target.tip || target.text || target.id).trim()}" of the classic ABAP Debugger` } : shared(`The button ${target.id}`);
      // Tabs by id only: the Script tab and any tab not known are refused.
      if (target?.type === "GuiTab") {
        if (classic || !READ_TABS.test(target.id)) throw refuse(/TAB_SCRIPT$/i.test(target.id) ? "The Script tab" : `Tab "${(target.text || target.id).trim()}"`);
        if (!exclusive) return shared(`The tab "${(target.text || target.id).trim()}"`);
        return { risk: "read", reason: `tab "${target.text ?? target.id}" of the ABAP Debugger` };
      }
      throw refuse(target ? `${target.type === "GuiMenu" ? "Menu entry" : target.type === "GuiButton" ? "Button" : target.type} "${(target.text || target.tip || target.id).trim()}"` : `"${action.do}"`);
    case "set": {
      const field = setField(screen, action, target);
      if (!field || !NAME_FIELD.test(field)) throw refuse(`Typing into ${field ?? String(action.id)}`);
      const value = String(action.value ?? "").trim();
      if (!VARIABLE.test(value)) throw new ActionError(`"${value}" is not a variable name (no spaces, no method calls): ${classic ? "ABDBG-VNAME1" : "the Variable column"} displays a name such as VBAK-VBELN, LT_ITEMS[1]-MATNR or <FS>.`);
      return { risk: "read", reason: `a variable name for the ABAP Debugger to display (${field})` };
    }
    default:
      throw refuse(`"${action.do}"`);
  }
}
