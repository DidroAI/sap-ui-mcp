/**
 * The text of tool answers, shared by the server (server.ts) and the batch runner (batch-runner.ts):
 * a plain or failed answer, the status bar said up front, and the label of a control on a view.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { endsWithId, idSegments, names } from "../core/ids.js";
import { messageOf } from "../core/types.js";
import { WHOLE_SCREEN } from "../view/views.js";

export function text(t: string): CallToolResult {
  return { content: [{ type: "text", text: t }] };
}
export function fail(t: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: t }] };
}

/**
 * The first line of an error, without its advice ("Ask the user ..., then try again") and full stop: a reason inside a
 * sentence, whose own advice is the one to follow.
 */
export const reasonOf = (e: unknown): string => (messageOf(e).split("\n")[0] ?? "").replace(/\. (?:Ask|Wait|Look|Try|Call|Use|Read|List)\b.*$/, "").replace(/[.\s]+$/, "");

/**
 * SAP not done with a step: SAP GUI's host waited it out (host.ts timeoutText), Web GUI did (session.ts), or SAP still
 * working after the server's wait. A read of the screen then waits as long again: not read for the answer.
 */
export const STILL_BUSY = /\bdid not answer within\b|\bSAP (?:is|was) still working\b|\bstill working on it\b/i;

/**
 * The screen after an action that ran. Read once more when it fails: a page that was just being replaced reads the
 * second time. Not when SAP did not answer in time, there or in the read of the session's facts before it (`lost`).
 */
export async function readAfter(read: () => Promise<string>, lost?: unknown): Promise<{ view: string } | { error: unknown }> {
  let error = lost;
  for (let k = 0; k < 2 && !(error !== undefined && STILL_BUSY.test(messageOf(error))); k++) {
    try {
      return { view: await read() };
    } catch (e) {
      error = e;
    }
  }
  return { error };
}

/**
 * An action ran and the screen after it could not be read (`e`): said as an action that ran, never as one that failed,
 * which an agent sends again. `mayWrite`: the guard rated it a write, or it changes a draft on the server.
 */
export function unreadAfter(e: unknown, mayWrite: boolean): string {
  return mayWrite
    ? `it ran and may have written, but the screen after it could not be read (${reasonOf(e)}), so whether it saved is not known. Look at the screen (sap_look) before you send anything: sent again, it may write twice`
    : `it ran, but the screen after it could not be read (${reasonOf(e)}). Look at the screen (sap_look) before you send anything`;
}

/** Actions that send the screen to SAP: after one, the status bar is SAP's answer to it. */
const SUBMITS = new Set(["key", "press", "okcode", "click", "dblclick"]);

/** The action sent the screen to SAP (`inPage`: the driver says it sent nothing, Driver `stayedInPage`). */
export const submits = (a: { do: string }, inPage = false): boolean => !inPage && SUBMITS.has(a.do);

/**
 * An answer that leaves out the status bar because it did not change still
 * says it when it is an error, a warning or an abort: an agent that reads
 * only the last answer must not take a second Enter on the same error for
 * a step that went through. After a step that `submitted`, any message is
 * said: F8 that brought "No table entries found" again showed no message,
 * and the agent could not tell whether it ran (SAP-156, field test 2026-12-16).
 */
export function withStatus(shown: string, view: string, submitted = false): string {
  const kinds = submitted ? /^(wnd\[0\]\/)?sbar {2}status {2}[A-Z]: / : /^(wnd\[0\]\/)?sbar {2}status {2}[EWA]: /;
  const status = view.split("\n").find((l) => kinds.test(l));
  if (!status || shown.includes(status)) return shown;
  return `${shown}\n= ${status}`;
}

/** What to do about a message of the status bar, by its type. */
const STATUS_HINT: Record<string, string> = {
  E: "error: correct the input it names, then Enter",
  W: "warning: Enter accepts it and goes on; another warning may follow, and each takes its own Enter. SAP may keep the fields closed until then, and fills nothing in before",
  A: "termination: SAP ended the transaction",
};

/**
 * An error, a warning or a termination in the status bar is the first thing
 * the answer says, with what to do about it: in the view the status bar is
 * the last line, after every field the message closed. This is that line,
 * to go right under the action's note; undefined when there is no such
 * message, or the answer already has the status line within its first lines.
 */
export function statusTop(shown: string, view: string): string | undefined {
  const m = /^(?:wnd\[0\]\/)?sbar {2}status {2}([EWA]): (.*)$/m.exec(view);
  if (!m || shown.split("\n").filter((l, i) => i > 0 || l !== WHOLE_SCREEN).slice(0, 2).some((l) => l.endsWith(m[0]))) return undefined;
  return `STATUS ${m[1]}: ${m[2]}  (${STATUS_HINT[m[1] as string]})`;
}

/** The label a control has on a view ("Order" for `ctxtVBAK-VBELN  field  Order = ""`), for the side panel's activity. */
export function labelOn(view: string | undefined, id: unknown): string {
  if (!view || typeof id !== "string" || !id.trim()) return "";
  const want = id.trim().replace(/\[\d+,\d+\]$/, "");
  // A SAP name without its scripting type (DIAG's VBAK-VBELN for the view's ctxtVBAK-VBELN), after the id as written.
  const typeless = (x: string) => x.replace(/^(?:ctxt|txt|lbl|chk|rad|cmb|btn|pwd)(?=[A-Z%*/<_])/, "");
  for (const loose of [false, true])
    for (const l of view.split("\n")) {
      const parts = l.trim().split("  ");
      const got = (parts[0] ?? "").replace(/\[\d+,\d+\]$/, "");
      if (got !== want && !endsWithId(got, want) && !(loose && /^[a-z]+[A-Z%*/<_]/.test(got) && typeless(got) === want)) continue;
      const label = (parts[2] ?? "").replace(/\s*=.*$/, "").replace(/^"|"$/g, "").trim();
      return label.slice(0, 80);
    }
  // A button or tab of a line that holds several (the standard toolbar, a tab strip, a control's toolbar): `Text {id}`.
  // The id in braces is a handle, the line's own id (`tbar[0]`) that of the toolbar or strip that holds it: an
  // action that names the control by its whole id names both, in the window of the line's WINDOW block.
  const wantWindow = /^wnd\[\d+\]/.exec(want)?.[0];
  const segs = idSegments(want);
  const holds = (line: string) => segs.slice(0, -1).some((_, k) => names(segs.slice(0, k + 1).join("/"), line));
  let window = "wnd[0]";
  for (const l of view.split("\n")) {
    if (l.startsWith("WINDOW ")) window = /^WINDOW (\S+)/.exec(l)?.[1] ?? window;
    // Also a window's greyed-out buttons and those behind "More" or ">>", one line each (view/compact.ts): no line id.
    const line = /^(\S+) {2}(?:toolbar|tabs|menubar) {2}(.*)$/.exec(l.trim()) ?? /^()(?:behind (?:"More"|">>")|greyed out \(SAP does not offer these now\)): (.*)$/.exec(l.trim());
    if (!line) continue;
    if (wantWindow && wantWindow !== window) continue;
    for (const m of (line[2] ?? "").matchAll(/(?:^|, )([^{]*?) \{([^{}]+)\}/g)) {
      const got = m[2] ?? "";
      if (got === want || (names(want, got) && holds(line[1] ?? ""))) return (m[1] ?? "").trim().slice(0, 80);
    }
  }
  return "";
}

export async function answer(f: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await f();
  } catch (e) {
    return fail(messageOf(e));
  }
}
