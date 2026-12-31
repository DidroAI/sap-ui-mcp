/** 
 * The stops of the ABAP Debugger this server knows of: which debugger holds a session, whose stop it is, and what the
 * agent is told about it. The debugger's own screen, and what the agent may do in it: debugger.ts.
  */
import type { Control, DebuggerFacts, SessionFacts, SessionsFacts, Transport } from "./facts.js";
import { EXIT_RUNNING, NOT_EXCLUSIVE, OWN_SECONDS } from "./debugger.js";

export const PREFIX = "sapgui:";

/** Where the debugged program stopped: "SAPMV45A screen 0102, line 19 (PAI)", "SAPMV45A include MV45AI0B, line 19 (MODULE (PAI) BELEG_LESEN)". */
export function stoppedAt(d: DebuggerFacts | undefined): string {
  if (!d?.program) return "";
  return `${d.program}${d.include ? ` include ${d.include}` : ""}${d.screen ? ` screen ${d.screen}` : ""}${d.line ? `, line ${d.line}` : ""}${d.event ? ` (${d.event})` : ""}`;
}

/**
 * What the agent is told about a session that waits in the ABAP Debugger; `debuggerId` without the prefix.
 * `first`: the agent's own step stopped there just now, so the agent may step it on (`own`: how, below).
 */
export function stoppedText(debuggerId: string, at: string, first: boolean, own?: OwnStopText): string {
  const where = debuggerId ? `the ABAP Debugger (session ${PREFIX}${debuggerId})${at ? `, at ${at}` : ""}` : "the ABAP Debugger, or another SAP GUI window that holds it";
  if (first && debuggerId) {
    const head = `The step stopped at a breakpoint: this session waits in ${where}; SAP GUI answers nothing about it until the debugger lets it go, so do not retry it until then. In session "${PREFIX}${debuggerId}" sap_look reads source, stack and variables.`;
    if (own?.readOnly) return `${head} ${NOT_EXCLUSIVE}`;
    // Exit is found by its text: in another logon language it is not, and F8 is the way out.
    const done = own?.exit
      ? `When done: menu Debugger > Exit (Application continues running), {"do":"select","id":"${own.exit}"}, runs the program on and closes the debugger.`
      : `When done: F8; once the program runs to its end this debugger window stays open, idle, until this session leaves its transaction (/n).`;
    return `${head} Keys F5 step, F6 step over, F7 return, F8 continue to the next breakpoint. ${done}`;
  }
  return `${first ? "The step stopped at a breakpoint: this session" : "This session"} waits in ${where}, and SAP GUI answers nothing about it until the debugger lets it go. ${debuggerId ? `Read the debugger with sap_look and session "${PREFIX}${debuggerId}". ` : ""}Tell the user what you found: they continue (F8) or exit it. Do not retry this session until then.`;
}

/** A debugger left idle once its program ended: it answers nothing until the session it debugged leaves the transaction. */
export function idleText(debugged: string | undefined): string {
  return `This ABAP Debugger is idle: its program ran to the end${debugged ? ` and session "${PREFIX}${debugged}" answers again` : ""}. SAP GUI answers nothing about this window until ${debugged ? "that session" : "the debugged session"} leaves its transaction (/n), which closes it; closing the window would close the whole connection. Work in ${debugged ? `"${PREFIX}${debugged}"` : "the debugged session"}.`;
}

/** How the agent's own stop is said: `exit` the id of Debugger > Exit (Application continues running), found by its text; `readOnly` a non-exclusive debugger with writes off. */
export interface OwnStopText {
  exit?: string;
  readOnly?: boolean;
}

/**
 * A stop of the ABAP Debugger that a step this server sent caused: `held` the session it holds, `at` when the server
 * last saw the debugger stand there, `place` where. Only a stop whose place the server read is the agent's.
 */
export interface OwnStop {
  held: string;
  at: number;
  place: DebuggerFacts;
}

/**
 * How long a stop stays the agent's without the server seeing it: the user may move it on in their window and stop
 * at the same place again (their own Save), and nothing tells the server. A stop the server has not seen for this
 * long is the user's.
 */
export const OWN_MS = OWN_SECONDS * 1000;

/** Stops of the ABAP Debugger this server knows of, by the debugger's session id; shared by the drivers of one surface. */
export interface DebugStops {
  /** Debugger → its stop, when a step this server sent stopped there: moving that step on is the agent's. */
  own: Map<string, OwnStop>;
  /** Debugger → the session it debugged, once that program ran to its end and the debugger stayed open, idle. */
  idle: Map<string, string>;
  /** Session id → its number (SessionNumber, what a debugger's title names), as discovery or the session last said. */
  numbers?: Map<string, number>;
  /** Debuggers whose stop was the agent's until the server lost sight of it for OWN_MS: said so when refused. */
  expired?: Set<string>;
  /**
   * Debugger → what to say, once the agent's Exit closed its window: until the id answers again (SAP GUI reuses ids
   * for later windows), its reads fail as for a stopped session while the program runs on.
   */
  exited?: Map<string, string>;
}

/** The same stop: program, include, screen and event, and the line when both say it (the classic debugger's arrow may be scrolled out of view). */
export function samePlace(a: DebuggerFacts, b: DebuggerFacts): boolean {
  return a.program === b.program && a.include === b.include && a.screen === b.screen && a.event === b.event && (a.line === undefined || b.line === undefined || a.line === b.line);
}

/**
 * The debuggers that may hold a connection's stopped sessions: those whose debugged session answers no call (an
 * answering session with its number is not stopped).
 */
export function holdingDebuggers(con: SessionsFacts["connections"][number]): SessionFacts[] {
  if (!con.stopped?.length) return [];
  // The classic debugger holds no other session: it runs in the debugged session's own window, which answers.
  return con.sessions.filter((s) => s.debugger && !s.debugger.classic && !con.sessions.some((o) => !o.debugger && s.debugger?.session !== undefined && o.sessionNumber === s.debugger.session));
}

/**
 * The debugger that holds a stopped session: the one whose title names the session's number; with the number not
 * known, the connection's only such debugger. Undefined when it cannot be told which.
 */
export function holdingDebugger(con: SessionsFacts["connections"][number], number?: number): SessionFacts | undefined {
  const all = holdingDebuggers(con);
  if (number !== undefined) return all.find((s) => s.debugger?.session === number);
  return all.length === 1 ? all[0] : undefined;
}

/**
 * The ids of a connection's sessions that answer nothing: those the host read before they stopped, then, for the
 * ones it never read (it was started again since), the ids discovery saw there earlier that are gone now.
 */
export function stoppedIds(con: SessionsFacts["connections"][number], seen: Set<string>): string[] {
  const stopped = con.stopped ?? [];
  const known = stopped.flatMap((s) => (s.id ? [s.id] : []));
  const answering = new Set(con.sessions.map((s) => s.id));
  const unread = stopped.length - known.length;
  const before = [...seen].filter((id) => id.startsWith(`${con.id}/`) && !answering.has(id) && !known.includes(id));
  // Seen ids of sessions closed since are no longer listed once nothing is stopped.
  if (!stopped.length) for (const id of before) seen.delete(id);
  return [...known, ...before.slice(0, unread)];
}

/**
 * The id of Debugger > Exit (Application continues running) in a debugger, found by its text (menu entries are
 * not in a read: asked one by one, menu[12] first, where ECC has it); undefined in another logon language.
 */
export async function exitEntry(side: Transport, debuggerId: string): Promise<string | undefined> {
  for (const i of [12, ...Array.from({ length: 20 }, (_, k) => k).filter((k) => k !== 12)]) {
    const id = `wnd[0]/mbar/menu[0]/menu[${i}]`;
    const r = await side.request<{ found?: boolean; control?: Control }>("describe", { session: debuggerId, control: id }, 5000).catch(() => undefined);
    if (r?.found && EXIT_RUNNING.test((r.control?.text ?? "").trim())) return id;
    if (!r?.found && i !== 12) return undefined;
  }
  return undefined;
}

/**
 * Drops the debugger stops discovery shows are over: a stop the debugger no longer holds (the debugged session
 * answers: the user moved it on), an idle debugger that closed. Only the server's own stop may be stepped on as its own.
 */
export function forget(debug: DebugStops, con: SessionsFacts["connections"][number], stopped: string[]): void {
  const answering = (id: string) => con.sessions.some((s) => s.id === id && !s.busy && !s.debugger);
  const inCon = (id: string) => id.startsWith(`${con.id}/`);
  for (const [dbg, { held }] of debug.own) {
    if (inCon(dbg) && (answering(held) || (!stopped.includes(dbg) && !con.sessions.some((s) => s.id === dbg && s.debugger)))) debug.own.delete(dbg);
  }
  for (const dbg of [...debug.idle.keys()]) if (inCon(dbg) && !stopped.includes(dbg)) debug.idle.delete(dbg);
  // A window answers at the id an Exit closed (SAP GUI reuses ids): the Exit is over.
  for (const dbg of [...(debug.exited?.keys() ?? [])]) if (con.sessions.some((s) => s.id === dbg)) debug.exited?.delete(dbg);
}
