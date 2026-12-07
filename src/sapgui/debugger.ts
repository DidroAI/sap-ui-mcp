/**
 * The ABAP Debugger's own screen (program RSTPDAMAIN, the new debugger), and what the agent may do in it.
 *
 * The agent steps through the program the debugger holds and reads it; nothing else. Stepping and continuing only
 * run the dialog step that stopped there, which the guard judged when the agent sent it; changing a value, a jump
 * (Goto Statement), breakpoints, watchpoints, a debugger script or ending the program change what that step does
 * and so what may be saved. The allowlist is the same whatever SAP_WRITE says; a stop the server did not cause
 * (the user's own step, or one before this server started) is judged a write, so with writes off it is the user's.
 */
import { ActionError, type Action, type Assessment } from "../core/types.js";
import type { Control, DebuggerFacts, Screen } from "./facts.js";
import { vkeyNumber } from "./keys.js";
import { cellParts, localKey, tableColumn, tableOfColumn, tableCells } from "./table.js";

/** The program the ABAP Debugger's own session runs (the new debugger, of SAP NetWeaver 7.0 and later). */
export const DEBUGGER_PROGRAM = "RSTPDAMAIN";

export const isDebugger = (screen: Pick<Screen, "program">): boolean => screen.program.toUpperCase() === DEBUGGER_PROGRAM;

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
const EXIT_RUNNING = /^exit \(application continues running\)$/i;

/** The debugger's Variables tables: the "Variable" column takes a name to display (DYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME). */
const NAME_FIELD = /-VARNAME$/i;
/**
 * A name a variable field takes: "VBAK-VBELN", "LT_ITEMS[2]-MATNR", "<FS>", "LO_ORDER->MV_ID", "CL_X=>CONST",
 * "(SAPMV45A)XVBAP". No spaces: a functional call ("lo->get( )") is not a name.
 */
const VARIABLE = /^[A-Za-z0-9_\-<>[\]/~*%$=:()]{1,200}$/;
/** Fields of the debugger that take a name to display, not a value: the Variables column, SY-SUBRC's neighbour. */
const NAME_ONLY = /(-VARNAME|_TEXT)$/i;

export const DEBUGGER_ALLOWED =
  'In the ABAP Debugger the agent steps and reads: keys F5 (step), F6 (step over), F7 (return), F8 (continue) or their buttons; menu Debugger > Exit (Application continues running), which runs to the end and closes the debugger; tabs; scroll; a variable name in a Variables table\'s "Variable" column, then Enter.';

/** Why an action is refused in the debugger: what it is, and what the agent may do instead. */
export function debuggerRefusal(what: string): string {
  return `${what} is refused in the ABAP Debugger: changing a value, a jump, breakpoints, watchpoints, scripts and ending the program change what the stopped step saves. ${DEBUGGER_ALLOWED} Tell the user anything else you need.`;
}

/** Where the debugger stands, from its screen: the ABAP code (program, include, line, event) or a screen's flow logic. */
export function debuggerPosition(screen: Screen): DebuggerFacts {
  const out: DebuggerFacts = {};
  const title = screen.windows[0]?.title ?? "";
  const n = /\((\d+)\)/.exec(title);
  if (n) out.session = Number(n[1]);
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

/** The source lines around the debugger's line, from the ABAP editor's window: "> 19: IF ..." marks it. */
export function sourceAround(screen: Screen, line: string | undefined, around = 3): string[] {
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

/** A field that holds a change Enter would put into the program: a changeable field that is not a name field. */
function pendingChange(screen: Screen): Control | undefined {
  return screen.windows[0]?.controls.find(
    (c) => c.changeable === true && (c.type === "GuiTextField" || c.type === "GuiCTextField" || c.type === "GuiComboBox") && !NAME_ONLY.test(c.name || c.id.replace(/\[\d+,\d+\]$/, "")),
  );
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
 */
export function assessDebugger(screen: Screen, action: Action, target: Control | undefined, own: boolean): Assessment {
  if (screen.activeWindow && screen.activeWindow !== "wnd[0]") throw new ActionError(`A popup of the ABAP Debugger is open: the user answers it. ${DEBUGGER_ALLOWED}`);
  const move = debuggerMove(action, target);
  if (move) {
    const reason = `${moveName(move)} in the ABAP Debugger`;
    if (own) return { risk: "navigate", reason: `${reason}, of the step this server sent` };
    // Not the server's step: what it does is unknown (the user may have pressed Save before the breakpoint).
    return {
      risk: "commit",
      reason: `${reason} runs on a step this server did not send (the user's, or one from before it started), so it is not known to be safe`,
      instead: "The user steps or continues it in their SAP window; you may read the debugger (sap_look, its tabs, a variable name in the Variables table).",
    };
  }
  const k = action.do === "key" ? vkeyNumber(action.key ?? action.value) : undefined;
  const isEnter = k === 0 || ((action.do === "press" || action.do === "click") && target?.type === "GuiButton" && /\(Enter\)\s*$/i.test((target.tip ?? "").trim()));
  if (isEnter) {
    const change = pendingChange(screen);
    if (change) throw new ActionError(`Enter is refused here: ${change.id} holds input, and Enter would put it into the stopped program. ${DEBUGGER_ALLOWED}`);
    return { risk: "read", reason: "Enter in the ABAP Debugger: it displays the variables named" };
  }
  if (action.do === "key") {
    const local = localKey(action.key ?? action.value);
    if (local === "tab" || local === "backtab") return { risk: "read", reason: "Tab moves the cursor" };
    throw new ActionError(debuggerRefusal(`Key ${String(action.key ?? action.value)}`));
  }
  switch (action.do) {
    case "scroll":
      return { risk: "read", reason: "scroll in the ABAP Debugger" };
    case "focus":
      return { risk: "read", reason: "cursor in the ABAP Debugger" };
    case "select":
    case "press":
    case "click":
      if (target?.type === "GuiTab") {
        if (/TAB_SCRIPT$/i.test(target.id) || /^script$/i.test((target.text ?? "").trim())) throw new ActionError(debuggerRefusal("The Script tab"));
        return { risk: "read", reason: `tab "${target.text ?? target.id}" of the ABAP Debugger` };
      }
      throw new ActionError(debuggerRefusal(target ? `${target.type === "GuiMenu" ? "Menu entry" : target.type === "GuiButton" ? "Button" : target.type} "${(target.text || target.tip || target.id).trim()}"` : `"${action.do}"`));
    case "set": {
      const field = setField(screen, action, target);
      if (!field || !NAME_FIELD.test(field)) throw new ActionError(debuggerRefusal(`Typing into ${field ?? String(action.id)}`));
      const value = String(action.value ?? "").trim();
      if (!VARIABLE.test(value)) throw new ActionError(`"${value}" is not a variable name (no spaces, no method calls): the Variable column displays a name such as VBAK-VBELN, LT_ITEMS[1]-MATNR or <FS>.`);
      return { risk: "read", reason: `a variable name for the ABAP Debugger to display (${field})` };
    }
    default:
      throw new ActionError(debuggerRefusal(`"${action.do}"`));
  }
}
