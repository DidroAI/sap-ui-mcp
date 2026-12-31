/**
 * Reads facts back from the text view of a screen (the full view of
 * `Driver.look`): where it is, the status bar, and each control's id, type,
 * label and value. The recorder and the replay only know a screen through
 * this file, so a change of the view's format is absorbed here.
 *
 * SAP GUI and Web GUI share one format:
 *   TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)
 *   WINDOW wnd[0]  "Display Standard Order 19097: Overview"
 *   wnd[0]/usr/ctxtVBAK-VBELN  field  Standard Order = "19097"  (read-only)
 *   wnd[0]/sbar  status  S: Order 19097 saved
 * (the compact view's header ends with `  USER <user>` too).
 * Web Dynpro writes its controls in the same lines under its own header
 * (`WEBDYNPRO <app>  CONFIG <configuration>  SYSTEM ...`): the app is read as
 * the transaction, its configuration as the program, the `MESSAGES` line as
 * the status bar, and the windows are `main` and `popup1`, `popup2`...
 * Fiori has its own (a `FIORI <intent>` header, indented control lines,
 * `TOAST "..."`), read in fiori-screen.ts.
 * The DIAG method (SAP_GUI_METHOD=diag) has its own too, read in diag-screen.ts.
 */

import { resolveWda, wdaHandles } from "../core/webdynpro-ids.js";
import { isDiagView, parseDiagView } from "./diag-screen.js";
import { locateFiori, readFiori } from "./fiori-screen.js";
import { endsWithId, isTableCell, lastSegment, parentId, tailHandle } from "../core/ids.js";
import { saysSaved } from "../guard/words.js";

export interface ScreenRef {
  /** Transaction code, or on Fiori the app's intent. */
  transaction?: string;
  program?: string;
  /** Screen (dynpro) number. */
  screen?: string;
  /** Title of the top window. */
  title?: string;
}

export interface StatusMessage {
  /** S success, I information, W warning, E error, A abort; absent when the view does not say. */
  type?: string;
  text: string;
}

/** "S: Document 100000105 was posted" as SAP's message reads in an answer (a Fiori toast has no type). */
export const statusText = (m: StatusMessage): string => `${m.type ? `${m.type}: ` : ""}${m.text}`;

/**
 * SAP's answer to a step, when it is a success or information message (or a Fiori toast) that was not there before
 * the step: an error or a warning stops a batch anyway (batch.ts stopAfter), and the same message as before is not
 * this step's. SAP-256: an Enter's "S: Document … was posted" was lost under the next step's message.
 */
export function newMessage(before: StatusMessage | undefined, after: StatusMessage | undefined): StatusMessage | undefined {
  if (!after?.text || (after.type && !/^[SI]$/i.test(after.type))) return undefined;
  return before && before.text === after.text && (before.type ?? "") === (after.type ?? "") ? undefined : after;
}

/**
 * That message, when it says SAP saved (guard/words.ts saysSaved): the step may have written, whatever the guard rated
 * it (the Enter that acknowledges a Save's warning posts). The batch stops there, and the ledger, the SDK's
 * `mayHaveWritten` and a replay count it as a write (SAP-256).
 */
export function savedMessage(before: StatusMessage | undefined, after: StatusMessage | undefined): StatusMessage | undefined {
  const m = newMessage(before, after);
  return m && saysSaved(m) ? m : undefined;
}

export interface Control {
  id: string;
  type: string;
  /** Everything after the type. */
  rest: string;
  label: string;
  /** Field and dropdown: the value. Checkbox and radio: "true" or "false". Tab: "selected" or "". Others: their text. */
  value: string;
  window: string;
  /** DIAG view: "area" for an element of the screen area, "bar" for a function key or toolbar button. */
  zone?: "area" | "bar";
  /** DIAG view, function keys and toolbar: the virtual key that does what the button does. */
  vkey?: number;
  /** Fiori: the control's UI5 class ("sap.m.Dialog"). */
  ui5?: string;
  /** Fiori: a row's table, by its id. */
  table?: string;
  /** Fiori: the control is on the screen, but the data it shows has not come (its binding has none yet): `value` says nothing. */
  notLoaded?: boolean;
}

export interface ParsedScreen extends ScreenRef {
  /** "ABA (800)" as the header shows it. */
  system?: string;
  status?: StatusMessage;
  windows: { id: string; title: string }[];
  controls: Control[];
  logon: boolean;
  text: string;
  /** "diag" when the view is the DIAG method's (its ids are SAP field names, function codes, FIELD[n]). */
  method?: "diag";
  /** DIAG method: bytes were lost on the connection, so parts of this screen may be missing or old. */
  damaged?: boolean;
  /** "webdynpro" when the view is a Web Dynpro screen's (its ids are stable ids and their handles); "fiori" for a native Fiori page (UI5 ids). */
  surface?: "webdynpro" | "fiori";
  /** Fiori: the page's address as the view shows it ("#SalesOrder-manage&/"), cut when long. */
  address?: string;
  /** Fiori: each error on the page, as its text: an error dialog, a field in error. `status` holds them too, type E. */
  errors?: string[];
  /** Fiori: SAP Companion's tour covers the page, so nothing on it can be clicked. */
  covered?: boolean;
  /**
   * Fiori: the transaction of the launchpad's Web GUI frame (Shell-startGUI, or an okcode typed in it), beside the
   * intent `transaction` holds. A batch's expected transaction is met by either (batch.ts stopAfter).
   */
  frameTransaction?: string;
}

/** A window of the view: SAP GUI and Web GUI number them (wnd[0], wnd[1]), Web Dynpro names them (main, popup1). */
export const isWindowId = (id: string): boolean => /^(wnd\[\d+\]|main|popup\d+)$/.test(id);
/** A popup: any window but the main one. */
export const isPopupId = (id: string): boolean => /^(wnd\[[1-9]\d*\]|popup\d+)$/.test(id);

/**
 * The status of a Web Dynpro screen from its `MESSAGES` line ("E: Enter a carrier; W: Late"): the first error,
 * else the first warning, else the first message.
 */
function wdaStatus(line: string): StatusMessage | undefined {
  const parts = line
    .slice("MESSAGES".length)
    .trim()
    .split(/; (?=[EWSIA]: )/)
    .map((p) => /^([EWSIA]): (.*)$/s.exec(p))
    .filter((m): m is RegExpExecArray => !!m);
  const pick = parts.find((m) => m[1] === "E" || m[1] === "A") ?? parts.find((m) => m[1] === "W") ?? parts[0];
  return pick ? { type: pick[1] as string, text: pick[2] ?? "" } : undefined;
}

const unquote = (s: string) => s.replace(/\\(.)/g, "$1");

function control(id: string, type: string, rest: string, window: string): Control {
  let label = rest;
  let value = rest;
  if (type === "field" || type === "dropdown") {
    const m = /^(.*?) ?= "((?:[^"\\]|\\.)*)"/.exec(rest);
    if (m) {
      label = (m[1] ?? "").trim();
      value = unquote(m[2] ?? "");
    }
  } else if (type === "checkbox" || type === "radio") {
    const m = /^\[(x| )\] ?(.*)$/.exec(rest);
    if (m) {
      value = m[1] === "x" ? "true" : "false";
      label = (m[2] ?? "").trim();
    }
  } else if (type === "tab") {
    // `Sales (selected)`, and on Web GUI notes after two blanks: `Material  (closed: ...)`, `(1 of 3 search helps: ...)`.
    const name = rest.split("  (")[0] ?? rest;
    const t = name.trimEnd();
    const selected = t.endsWith("(selected)");
    label = selected ? t.slice(0, -"(selected)".length).trimEnd() : name;
    value = selected ? "selected" : "";
  } else if (type === "label" && rest.startsWith('icon "') && rest.endsWith('"') && rest.length > 6) {
    // An icon (a traffic light, a status column): what its tooltip says. It names no field.
    value = rest.slice(6, -1);
    label = "";
    return { id, type: "icon", rest, label, value, window };
  } else if (type === "status") {
    const m = /^([A-Z]): (.*)$/.exec(rest);
    value = m ? (m[2] ?? "") : rest;
    label = "";
  } else if (type === "button") {
    label = rest.split("  (")[0] ?? rest;
  } else if ((type === "table" || type === "tree") && rest.startsWith('"')) {
    // Web Dynpro: 'table  "Results"  rows 2 ...', the title first.
    label = unquote(/^"((?:[^"\\]|\\.)*)"/.exec(rest)?.[1] ?? "");
  } else if (type === "tabs" || type === "roadmap") {
    // Web Dynpro: "General | [Items] | Notes", the one on show in brackets.
    const shown = rest.split(/ [|>] /).find((part) => part.startsWith("[") && part.endsWith("]") && !part.slice(1, -1).includes("]"));
    value = shown?.slice(1, -1) ?? "";
    label = "";
  }
  return { id, type, rest, label, value, window };
}

/** The compact view's header ends with `  USER <user>`: not part of the system. */
function systemOf(system: string): string {
  const u = system.lastIndexOf("  USER ");
  return u >= 0 && !system.includes(" ", u + 7) ? system.slice(0, u) : system;
}

/** `TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 0102  SYSTEM S4H`, split without a regular expression that could backtrack. */
function headParts(head: string): [string, string, string, string, string | undefined] | undefined {
  if (!head.startsWith("TRANSACTION ")) return undefined;
  const p = head.indexOf("  PROGRAM ", 12);
  if (p < 0) return undefined;
  for (let s = head.indexOf("  SCREEN ", p + 10); s >= 0; s = head.indexOf("  SCREEN ", s + 1)) {
    const sp = head.indexOf(" ", s + 9);
    if (sp < 0) return [head, head.slice(12, p), head.slice(p + 10, s), head.slice(s + 9), undefined];
    if (head.startsWith("  SYSTEM ", sp)) return [head, head.slice(12, p), head.slice(p + 10, s), head.slice(s + 9, sp), systemOf(head.slice(sp + 9))];
    if (head.startsWith("  USER ", sp) && !head.includes(" ", sp + 7)) return [head, head.slice(12, p), head.slice(p + 10, s), head.slice(s + 9, sp), undefined];
  }
  return undefined;
}

export function parseScreen(text: string): ParsedScreen {
  if (isDiagView(text)) return parseDiagView(text);
  const lines = text.split("\n");
  const head = lines[0] ?? "";
  const out: ParsedScreen = { windows: [], controls: [], logon: false, text };
  const put = (k: "transaction" | "program" | "screen" | "system", v: string | undefined) => {
    const t = (v ?? "").trim();
    if (t) out[k] = t;
  };
  if (head.startsWith("FIORI")) {
    const parts = head.split("  ");
    put("transaction", parts[1] && !/^(system|client|user) /.test(parts[1]) ? parts[1] : undefined);
    put("system", parts.find((p) => p.startsWith("system "))?.slice(7));
    const toasts = lines.filter((l) => l.startsWith('TOAST "')).map((l) => l.slice(7, -1));
    if (toasts.length) out.status = { text: toasts.join(" | ") };
    // A Web GUI app in the launchpad (Shell-startGUI): its windows, controls, screen and status bar are the frame's
    // view, as in a Web GUI tab. Field test 2026-12-15 (ME23N in the launchpad): a batch said "expected a popup (none
    // opened)" with WINDOW wnd[1] "Select Document" in the same answer.
    const at = lines.findIndex((l) => l.startsWith("WEBGUI FRAME"));
    if (at >= 0) {
      const end = lines.findIndex((l, i) => i > at && /^WEB(?:GUI|DYNPRO) FRAME\b/.test(l));
      const frame = parseScreen(lines.slice(at + 1, end < 0 ? undefined : end).join("\n"));
      if (frame.transaction) out.frameTransaction = frame.transaction;
      if (frame.program) out.program = frame.program;
      if (frame.screen) out.screen = frame.screen;
      out.windows = frame.windows;
      out.controls = frame.controls;
      if (frame.status) out.status = frame.status;
    } else {
      const wda = lines.findIndex((l) => l.startsWith("WEBDYNPRO FRAME"));
      readFiori(lines.slice(1, wda < 0 ? undefined : wda), out);
    }
    return out;
  }
  const h = headParts(head);
  if (h) {
    put("transaction", h[1]?.split(/\s+/)[0]);
    put("program", h[2]);
    put("screen", h[3]);
    put("system", h[4]);
  }
  const wd = /^WEBDYNPRO (\S+)(?:  CONFIG (\S+))?(?:  SYSTEM (.*))?$/.exec(head);
  if (wd) {
    out.surface = "webdynpro";
    put("transaction", wd[1] === "?" ? "" : wd[1]);
    put("program", wd[2]);
    put("system", wd[3]);
  }
  let window = "";
  const columns = new Map<string, string[]>();
  for (const l of lines.slice(1)) {
    if (l.startsWith("NOTE this is the SAP logon screen") || (wd && l.startsWith("NOTE this is the SAP logon page"))) out.logon = true;
    if (wd && l.startsWith("MESSAGES  ")) {
      const st = out.status ?? wdaStatus(l);
      if (st) out.status = st;
      continue;
    }
    // A text of a Web Dynpro screen without an id: "text  Do you want to leave?".
    if (wd && l.startsWith("text  ")) {
      out.controls.push({ id: "", type: "text", rest: l.slice(6), label: "", value: l.slice(6), window });
      continue;
    }
    const w = /^WINDOW (\S+)(?:  "(.*)")?/.exec(l);
    if (w) {
      window = w[1] ?? "";
      out.windows.push({ id: window, title: w[2] ?? "" });
      continue;
    }
    if (l.startsWith(" ") || !l.includes("  ")) continue;
    const [id = "", type = "", ...more] = l.split("  ");
    if (!id || !type || /\s/.test(type)) continue;
    const c = control(id, type, more.join("  "), window);
    // `rows 12 (visible 8)  "caption"; columns on screen: 1-5; off screen: columns 6-9; columns: A | B`: the titles are the last part.
    if (type === "table") {
      // The first `columns: ` at the start or after `; ` (a scan, not a regex: no backtracking on long heads).
      const k = c.rest.startsWith("columns: ") ? -2 : c.rest.indexOf("; columns: ");
      const titles = k === -1 ? undefined : c.rest.slice(k + 11);
      columns.set(id, titles ? titles.split(" | ").map((x) => x.trim()) : []);
    }
    // A table cell has no label of its own: it is its column's title and its row.
    const at = isTableCell(id) && !lastSegment(parentId(id)).includes("[") ? /\[(\d+),(\d+)\]$/.exec(id) : null;
    const cell = at ? [id, parentId(id), at[1], at[2]] : null;
    if (cell && !c.label) {
      const title = columns.get(cell[1] ?? "")?.[Number(cell[2])];
      if (title) c.label = `${title}, row ${Number(cell[3]) + 1}`;
    }
    out.controls.push(c);
    if (type === "status" && !out.status) {
      const m = /^([A-Z]): /.exec(c.rest);
      out.status = { ...(m?.[1] ? { type: m[1] } : {}), text: c.value };
    }
  }
  // The top window is the one the user works in: the last popup, else the main window.
  const top = out.windows.filter((x) => isWindowId(x.id)).at(-1) ?? out.windows.at(-1);
  if (top?.title) out.title = top.title;
  return out;
}

/**
 * Whether a control takes input, as the full view says it: a field's line ends with "(edit)" or "(read-only)", other
 * states in the same parentheses. A checkbox or radio button says only when it is locked. Undefined when the line says
 * neither (a button, a label).
 */
export function editableOf(c: Control): boolean | undefined {
  const ro = /\(read-only\b|\(disabled\b|\bread-only\)/.test(c.rest);
  const ed = /\(edit\b/.test(c.rest);
  if (c.type === "checkbox" || c.type === "radio") return !ro;
  return ro || ed ? ed && !ro : undefined;
}

/**
 * A view read while the surface is still busy with a step says so in a NOTE
 * line (Web GUI: its page is locked until the answer is drawn). That screen
 * is from before the step: it must not be recorded as where the step led,
 * nor compared with the recording.
 */
export const stillWorking = (view: string): boolean => /^NOTE SAP is still working on a step/m.test(view);

/**
 * The screen once the step before it is over: read again while the view
 * says SAP is still working, for at most `maxMs`. Then the screen as it is.
 */
export async function readSettled(look: () => Promise<string>, maxMs = 15_000, pauseMs = 250): Promise<ParsedScreen> {
  const until = Date.now() + maxMs;
  let view = await look();
  while (stillWorking(view) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    view = await look();
  }
  return parseScreen(view);
}

/**
 * A view without the logon user of its header (`  USER JDOE`): what a recording or a run report stores is
 * shared and committed, and names no one.
 */
export function withoutUser(view: string): string {
  const nl = view.indexOf("\n");
  const head = nl < 0 ? view : view.slice(0, nl);
  if (!head.startsWith("TRANSACTION ")) return view;
  return head.replace(/ {2}USER \S*(?= {2}|$)/, "") + (nl < 0 ? "" : view.slice(nl));
}

/**
 * Fiori: the dialog in front, as a step's `after` keeps it (`popup`): a sap.m.Dialog that reports no error. A popover or
 * a list of suggestions asks nothing, and an error dialog is said as the error it is (replay/match.ts `implicit`).
 */
export const dialogOf = (s: ParsedScreen): { popup?: string } => {
  const top = s.surface === "fiori" ? s.windows.at(-1) : undefined;
  const id = top && isPopupId(top.id) && s.controls.some((c) => c.window === top.id && c.type === "popup" && c.ui5?.endsWith("Dialog") && !c.rest.includes("(error)")) ? top.id : undefined;
  return id ? { popup: id } : {};
};

export const refOf = (s: ParsedScreen): ScreenRef => ({
  ...(s.transaction ? { transaction: s.transaction } : {}),
  ...(s.program ? { program: s.program } : {}),
  ...(s.screen ? { screen: s.screen } : {}),
  ...(s.title ? { title: s.title } : {}),
});

/** "ctxtVBAK-VBELN" -> "VBAK-VBELN": SAP prefixes the field name with the control's type. */
const fieldName = (segment: string) => segment.replace(/^[a-z]+/, "");

export interface Located {
  control: Control;
  /** exact: the recorded id. segment: same last segment elsewhere on the screen. name: same field name, another control type. */
  by: "exact" | "segment" | "name";
}

/**
 * Finds a control by the id an action or a check names, and falls back when
 * the screen moved it. SAP ids are paths (`wnd[0]/usr/subHEADER:SAPMV45A:4021/ctxtVBAK-VBELN`):
 * the last segment names the field and survives when a subscreen or a tab
 * around it changes. A fallback only counts when exactly one control matches.
 * Labels are never used: two fields of two screens can share a label, and
 * acting on the wrong one is worse than failing.
 */
export function locate(screen: ParsedScreen, id: string): Located | undefined {
  const cs = screen.controls;
  if (screen.surface === "webdynpro") return locateWda(screen, id);
  if (screen.surface === "fiori") {
    const control = locateFiori(cs, id);
    return control ? { control, by: "exact" } : undefined;
  }
  // The same id in two windows (a DIAG field name under a popup and on it): the top window's is the one an action reaches.
  const top = screen.windows.at(-1)?.id;
  const exacts = cs.filter((c) => c.id === id);
  const exact = exacts.find((c) => c.window === top) ?? exacts[0];
  if (exact) return { control: exact, by: "exact" };
  const tail = cs.filter((c) => endsWithId(c.id, id));
  if (tail.length === 1 && tail[0]) return { control: tail[0], by: id.startsWith("wnd[") ? "segment" : "exact" };
  const seg = lastSegment(id);
  // Toolbar buttons, menus, list labels and shells are numbered (btn[8], menu[1], lbl[1,13], shell),
  // not named: the same segment elsewhere is another control, not this one moved.
  if (!/[A-Z]/.test(seg)) return undefined;
  const same = cs.filter((c) => lastSegment(c.id) === seg);
  if (same.length === 1 && same[0]) return { control: same[0], by: "segment" };
  const name = fieldName(seg);
  if (name && /[A-Z]/.test(name)) {
    let named = cs.filter((c) => fieldName(lastSegment(c.id)) === name);
    // SAP GUI for Windows shows a field's label as its own control (lblVBAK-NETWR next to txtVBAK-NETWR):
    // a bare name ("VBAK-NETWR") means the field, unless it names the label.
    if (named.length > 1 && !seg.startsWith("lbl")) named = named.filter((c) => c.type !== "label" && c.type !== "icon");
    if (named.length === 1 && named[0]) return { control: named[0], by: "name" };
  }
  return undefined;
}

/**
 * A control of a Web Dynpro screen: by its id as the view writes it (a stable id whole, a handle, a place id such
 * as popup1/btn[0]), else by a handle of its stable id (core/webdynpro-ids.ts), as the driver resolves it. Several: none.
 */
function locateWda(screen: ParsedScreen, id: string): Located | undefined {
  const want = id.trim();
  if (!want) return undefined;
  const cs = screen.controls.filter((c) => c.id);
  const exact = cs.filter((c) => c.id === want || c.id.toLowerCase() === want.toLowerCase());
  if (exact.length) return { control: exact.at(-1) as Control, by: "exact" };
  // A place id names its control only as written: popup1/btn[0] is not the btn[0] of another window.
  if (/\[\d+\]$/.test(want) && want.includes("/")) return undefined;
  const r = resolveWda(
    cs.filter((c) => !/\[\d+\]$/.test(c.id)).map((c) => c.id),
    want,
  );
  if (!("sid" in r)) return undefined;
  const c = cs.filter((x) => x.id.toLowerCase() === r.sid.toLowerCase()).at(-1);
  return c ? { control: c, by: "exact" } : undefined;
}

/**
 * The shortest id that names a control on this screen alone, when it is shorter than its id: a tail of a SAP GUI
 * path, a handle of a Web Dynpro stable id (a place id such as popup1/btn[0] has none).
 */
export function handleOn(screen: ParsedScreen, id: string): string | undefined {
  // Fiori: the driver names its handles (page/look.ts idsOf); a step or check keeps the one the agent wrote.
  if (screen.surface === "fiori") return undefined;
  if (screen.surface !== "webdynpro") return tailHandle(screen.controls.map((c) => c.id), id);
  if (!id || /\[\d+\]$/.test(id)) return undefined;
  const h = wdaHandles(screen.controls.map((c) => c.id).filter((x) => x && !/\[\d+\]$/.test(x))).get(id);
  return h && h !== id ? h : undefined;
}
