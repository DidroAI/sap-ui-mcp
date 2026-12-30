/**
 * The SAP screen reader for Web GUI, in the format of the SAP GUI for Windows
 * reader: one control per line, addressed by its SAP GUI scripting id, with
 * state; and the same JSON actions, run with Playwright.
 *
 *   look(session)          the full view (core/compact.ts makes the compact one)
 *   act(session, action)   one action
 *
 * Actions, on an id from the view (full id, short id, or a field's SAP name):
 *   {"do":"set","id":"ctxtVBAK-AUART","value":"OR"}
 *   {"do":"press","id":"wnd[0]/tbar[1]/btn[8]"}
 *   {"do":"key","key":0}                 sendVKey: 0 Enter, 2 F2, 3 Back, 4 F4, 8 F8, 12 Cancel...
 *   {"do":"f4","id":"ctxtVBAK-AUART"}    value help on a field
 *   {"do":"dblclick","id":"..."}         a list line or label (with node/row: tree/grid)
 *   {"do":"check","id":"chkVBAK-AUTLF","value":true}
 *   {"do":"select","id":"tabpT\\06"}     tab, radio button, menu entry (wnd[0]/mbar/menu[1]/menu[0])
 *   {"do":"combo","id":"cmbVBAK-LIFSK","key":"01"}
 *   {"do":"okcode","value":"/nVA03"}
 *   {"do":"tree","id":"shell","node":"7","how":"double|select|expand"}
 *   {"do":"grid","id":"shell","row":0,"col":"VBELN","how":"double|select"}
 *   {"do":"toolbar","id":"shell","button":"&FIND"}
 */
import type { Locator } from "playwright-core";
import { windowCheck, windowNote } from "../browser/window.js";
import { buttonText, cellRowFailed, cellRowNote, CELL_ROW_VERBS, normalizeKey } from "../core/action.js";
import { compact, controlBlock } from "../core/compact.js";
import { closestIds, closestText, isTableCell, lastSegment, menuSid, nearMiss, parentId, shortIds } from "../core/ids.js";
import { dateFormatOf, notationNote } from "../core/notation.js";
import { matchNamed } from "../core/match.js";
import { lookCall, MAY_GO_ON, scrollAnswer } from "../core/reads.js";
import { readRows } from "../core/rows.js";
import { tickOf, wantsOn } from "../core/tick.js";
import { ActionError, type Action, type Assessment, type LookOptions } from "../core/types.js";
import { debuggerCommand, isDebuggerScreen, isoDateAs, LOGON_REFUSAL, okcodeKind, screenFunctionCode, visible } from "../core/words.js";
import { codeOutcome } from "../core/code-outcome.js";
import { debuggerView, WEBGUI_DEBUG_NOTE, WEBGUI_IN_DEBUGGER } from "./debugger.js";
import { assessAction, lineCells, meantAction, noKeyOrButton, parseView, popupButton, questionRefusal, toolbarButtonIn, topPopupIn } from "./assess.js";
import { cssId, checkedNow, clean, markExactly, clickForRoundtrip, closeList, entryFor, clickListLine, clickMenuRow, MenuGone, evalLs, FIELD_TYPES, isExactly, isListInput, locate, marked, noControlAct, noControlLook, openTextCell, pressOverflow, setCalendar, setRefusal, setTokenField, stillThere, SURE_START_MS, typeInto, aTypeName, verbFor, windowOf } from "./controls.js";
import { collectFiles, watchFiles } from "./files.js";
import { GAVE_UP, gaveUpOn, NO_CANCEL, sentBeforeEnd, stillRunning } from "./running.js";
import { nodeByText, showChildren, treeNode, walkPath } from "./trees.js";
import { controlOfMac, inPageOutcome, LOCAL_KEY, macPage, nothingSent, vkey, vkeyNumber } from "./keys.js";
import { cellIntoView, cellRowIn, chooseEntry, columnsIntoView, columnsTowards, entriesOf, gridColumnId, listCellId, listScreenRow, markScrolled, NoScrollbar, nodeIntoView, UnreadScrollbar, notOnScreen, scrollTo, selectRow, tableAt, tableCellScrolled, tableIntoView, tableScreenRow } from "./lists.js";
import { behindPopup, cancelAsked, closedByMessage, hitListHint, popupName, showOnlyHint, statusMessage, terminationIn, topPopup, transactionOf } from "./popups.js";
import { checkBeforeAct, closestTo, connectionLost, connectionText, containerRefusal, focusOf, freshView, guardFacts, idLabels, isDropdown, kindIn, LOGGED_OFF, loggedOff, look, lookRead, menuLines, readViewer, resolveIn, type ScreenRead, scrollables, tabOfStrip, VIEWER_TEXT_WHOLE, viewerFrames, viewIds } from "./screen.js";
import { endedText, frozenAt, IDLE_TIMEOUT_MS, LEAVE_MS, MAX_IDLE_TIMEOUT_MS, noTiming, SessionEnded, TabFrozen, timingText, unlessFrozen, type WebGuiSession } from "./session.js";
import { actionLabel, frozenText, SentAnswer, takenLateText } from "../browser/frozen.js";
import { clickClientButton, markWindowClose, topWindowOpen } from "./page/popups.js";
import { extractFacts, type MarkedControl, markControl, markSelector } from "./page/control.js";
import { extractMenus, menuRowOpen, openOverlay, submenuOpen } from "./page/menus.js";
import { focusedTreeNode, type TreeRow } from "./page/tree.js";
import { markedColumn, markRow, scrollControl } from "./page/grid.js";
import { searchHelps } from "./page/entries.js";

export { nothingSent, vkey } from "./keys.js";
export { look } from "./screen.js";

/**
 * Classifies an action from the screen as it is now: the full view, the menu
 * entries, the logon language and the focused control. On a logon screen it
 * refuses (ActionError). A screen that cannot be read cannot be ruled safe.
 */
export async function assess(session: WebGuiSession, action: Action): Promise<Assessment> {
  await session.answering();
  let screen: ScreenRead;
  try {
    screen = await lookRead(session);
  } catch (e) {
    // A tab that does not answer is said as that: nothing can be judged or sent there.
    if (e instanceof TabFrozen) throw e;
    // Still never a logon screen, even one that could not be read out.
    if ((await session.evaluate(extractFacts).catch(() => undefined))?.logon === true) throw new ActionError(LOGON_REFUSAL);
    return unreadable(e);
  }
  if (screen.facts?.logon) throw new ActionError(LOGON_REFUSAL);
  // The ABAP Debugger is read, never driven: with writing on or off (debugger.ts).
  if (isDebuggerScreen(screen.facts?.program, screen.facts?.title) || debuggerView(screen.text)) throw new ActionError(WEBGUI_IN_DEBUGGER);
  try {
    let view = screen.text;
    const { menus, focus } = await guardFacts(session, action.do === "key" || action.do === "okcode");
    const facts = screen.facts ?? (await session.evaluate(extractFacts));
    // Enter on a question popup is never sent, with writing on or off: the answer lists the popup's answers.
    if (action.do === "key") {
      const raw = facts.mac ? controlOfMac(action.key ?? action.value) : (action.key ?? action.value);
      const hit = typeof raw === "number" || typeof raw === "string" ? popupButton(view, raw, focus?.sid) : undefined;
      if (hit?.asksDefault) throw new ActionError(questionRefusal(hit));
    }
    // The control the action will act on, resolved as `act` resolves it: the guard judges that one.
    // A menu entry is named by its path, also while another menu is open (the open rows are controls of the view,
    // and "menu[5]/menu[3]" would be read as the handle of the open "menu[3]").
    // A tab strip means the tab the value names (tabOfStrip): that tab is judged, and the act goes to it.
    const tab = tabOfStrip(view, action);
    const box = tab ? undefined : containerRefusal(view, action);
    if (box) throw new ActionError(box);
    let resolved = tab ? { ...action, id: tab } : action.id ? { ...action, id: menuSid(String(action.id)) ?? resolveIn(view, String(action.id)) } : action;
    // A toolbar's button by its function code without "btn&" (DETAIL) or by its text: the button act presses (toolbarButton).
    resolved = asToolbarButton(view, resolved);
    // The top popup a value help (F4) opened: its address search takes Enter as a search (core/value-help.ts, SAP-208).
    const fromF4 = session.valueHelp.look(topPopupIn(view));
    let verdict = assessAction(resolved, view, menus, { language: facts.language, focus, fromF4, mac: facts.mac });
    // A table cell the read leaves out because it is outside the page's view (a look showed it, read with the page moved),
    // or cut off at the edge of the table's sideways scroll (SAP-202): judged on the view with that cell read too.
    const unseen = verdict.risk === "commit" && verdict.reason.includes("not on the screen the server read");
    let cell = tab ? null : cellIn(String(action.id ?? "").trim());
    // A cell named by its own id alone (ctxtMEPO1211-BANFN[31,0]): its table is the one the page holds it in.
    if (unseen && !tab && !cell && /\[\d+,\d+\]$/.test(String(action.id ?? "").trim())) {
      const found = await session.evaluate(markControl, String(action.id).trim()).catch(() => "");
      if (typeof found !== "string" && isTableCell(found.sid)) cell = cellIn(found.sid);
    }
    const table = cell?.[1] ? resolveIn(view, cell[1]) : undefined;
    if (unseen && table && view.split("\n").some((l) => l.startsWith(`${table}  table  `))) {
      // The row is brought into the page's view, the column into the table's, and the table's cells read again, added to the ones read before.
      const paged = await tableIntoView(session, table, Number(cell?.[2]));
      const sideways = await cellIntoView(session, `${table}/${lastSegment(String(action.id))}`);
      const wider = paged || sideways ? mergeTable(view, await look(session), table) : view;
      if (wider !== view) {
        view = wider;
        resolved = asToolbarButton(view, { ...action, id: resolveIn(view, String(action.id)) });
        verdict = assessAction(resolved, view, menus, { language: facts.language, focus, fromF4, mac: facts.mac });
      }
    }
    // A control the view does not list may still exist in the page (markControl looks wider).
    // Only when the page has none either is it "no such control" rather than "may write".
    if (verdict.risk === "commit" && verdict.reason.includes("not on the screen the server read") && action.id) {
      const found = await session.evaluate(markControl, String(action.id)).catch(unlessFrozen("unreadable"));
      // A list cell the line does not have: the line's cells are the closest (SAP-247, SE38's personal value list).
      const cells = lineCells(parseView(view), String(action.id));
      if (typeof found === "string" && !(await session.evaluate(menuRowOpen, String(action.id)).catch(unlessFrozen("")))) throw noControlLook(String(action.id), cells.length ? cells : closestTo(view, String(action.id)));
    }
    // An id written nearly right (ctxtX for txtX): the guard judged the control it was read as, and the act goes to that one.
    if (tab) return { ...verdict, resolved: tab };
    return action.id !== undefined && resolved.id !== undefined && nearMiss(String(resolved.id), String(action.id)) ? { ...verdict, resolved: String(resolved.id) } : verdict;
  } catch (e) {
    if (e instanceof ActionError) throw e;
    return unreadable(e);
  }
}

/**
 * A "toolbar" action with its button as its full id, when the view shows the button it names (assess.ts toolbarButton:
 * its id, its function code with or without "btn" and "&", its text): the guard judges that button and act presses it.
 */
function asToolbarButton<A extends Action>(view: string, a: A): A {
  if (a.do !== "toolbar" || a.button === undefined) return a;
  const sid = toolbarButtonIn(view, String(a.id ?? ""), String(a.button));
  return sid ? { ...a, button: sid } : a;
}

/** How long the window of a value help is waited for once F4's round trip is over without it (ms). */
export const VALUE_HELP_MS = 1500;

/**
 * After F4's round trip: SAP answers it with a window (the value help) or a message. A window that is not drawn yet
 * is waited for, up to VALUE_HELP_MS, with the answer of a request that leaves late (field test 2026-12-12, SM30: the
 * read after F4 had no popup, the next one had it). A status bar other than `said`, read before F4, ends the wait too.
 */
async function valueHelpDrawn(session: WebGuiSession, top: number, said: string): Promise<void> {
  const t0 = Date.now();
  const sbar = () => session.evaluate(statusText).catch(() => "");
  while (Date.now() - t0 < VALUE_HELP_MS) {
    if ((await session.evaluate(topWindowOpen).catch(() => top + 1)) > top) return;
    if ((await sbar()) !== said) return;
    // sentLate looks for a request for a moment, and waits for its answer when one left.
    await session.sentLate(session.posts);
  }
}

/** The status bar's text as the page shows it now; "" when there is none. Runs in the Web GUI frame. */
function statusText(): string {
  const msg = document.getElementById("wnd[0]/sbar_msg");
  return msg ? `${msg.getAttribute("data-ls") ?? msg.getAttribute("lsdata") ?? ""} ${(msg.textContent ?? "").trim()}` : "";
}

/** A screen that cannot be read cannot be ruled safe. */
/** A table cell's id read as [id, table, row] (`.../tblX/txtY[2,5]` -> .../tblX, "5"); null for an id of no cell. */
function cellIn(id: string): [string, string, string] | null {
  const row = /.\[\d+,(\d+)\]$/.exec(lastSegment(id))?.[1];
  const table = parentId(id);
  return row !== undefined && table ? [id, table, row] : null;
}

const unreadable = (e: unknown): Assessment => ({ risk: "commit", reason: `the screen could not be read (${(e as Error).message.split("\n")[0]})` });

/**
 * The table controls of a view that show no cell. Web GUI draws the cells
 * of a table only in the part of the page in view: a table further down
 * (the Output Tax table of BP's Billing tab) has its line and no cell, and
 * read so it said "no row is filled" while it held DE / TTX1.
 */
export function cellLessTables(view: string): string[] {
  const lines = view.split("\n");
  return lines
    .filter((l) => /^\S+ {2}table {2}rows /.test(l))
    .map((l) => l.split("  ", 1)[0] ?? "")
    .filter((id) => id && !lines.some((l) => l.startsWith(`${id}/`)));
}

/** The screen rows of table `id` that show a cell in `view` (its cells' row numbers). */
export function drawnRows(view: string, id: string): number[] {
  const rows = new Set<number>();
  for (const l of view.split("\n")) {
    const m = l.startsWith(`${id}/`) ? /\[\d+,(\d+)\] {2}/.exec(l) : null;
    if (m?.[1]) rows.add(Number(m[1]));
  }
  return [...rows].sort((a, b) => a - b);
}

/** `view` with the cells of table `id` that `again` adds (by cell id), in the order of their rows and columns. */
export function mergeTable(view: string, again: string, id: string): string {
  const lines = view.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${id}  `));
  if (at < 0) return view;
  const cells = new Map<string, string>();
  for (const l of [...lines, ...again.split("\n")]) if (l.startsWith(`${id}/`) && !cells.has(l.split("  ", 1)[0] ?? "")) cells.set(l.split("  ", 1)[0] ?? "", l);
  const place = (cell: string): [number, number] => {
    const m = /\[(\d+),(\d+)\]$/.exec(cell);
    return m ? [Number(m[2]), Number(m[1])] : [-1, -1];
  };
  const sorted = [...cells.entries()].sort(([a], [b]) => {
    const [ra, ca] = place(a);
    const [rb, cb] = place(b);
    return ra - rb || ca - cb;
  });
  return [...lines.slice(0, at + 1), ...sorted.map(([, l]) => l), ...lines.slice(at + 1).filter((l) => !l.startsWith(`${id}/`))].join("\n");
}

/**
 * The table controls of a view that show fewer rows than they have on the
 * screen: no cell (cellLessTables), or fewer rows than min(visible, total -
 * first). The reader reads the cells in the part of the page in view only:
 * XD01's Taxes table said "rows 13 (visible 6)" and showed rows 0 to 2, the
 * rest below the bottom of the page (bench MD-01, Web GUI ECC, 2026-12-05).
 */
export function shortTables(view: string): string[] {
  const empty = new Set(cellLessTables(view));
  return view
    .split("\n")
    .filter((l) => /^\S+ {2}table {2}rows /.test(l))
    .map((l) => l.split("  ", 1)[0] ?? "")
    .filter((id) => {
      if (!id) return false;
      if (empty.has(id)) return true;
      const at = tableAt(view, id);
      if (at?.visible === undefined || at.total === undefined) return false;
      return drawnRows(view, id).length < Math.min(at.visible, at.total - at.first);
    });
}

/** `view` with the lines of table `id` (its own line and its cells) as `again` has them; `view` when `again` has no cell of it either. */
export function spliceTable(view: string, again: string, id: string): string {
  const fresh = again.split("\n").filter((l) => l.startsWith(`${id}  `) || l.startsWith(`${id}/`));
  if (!fresh.some((l) => l.startsWith(`${id}/`))) return view;
  const lines = view.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${id}  `));
  if (at < 0) return view;
  return [...lines.slice(0, at), ...fresh, ...lines.slice(at + 1).filter((l) => !l.startsWith(`${id}/`))].join("\n");
}

/** The most times one view moves the page to read the rest of a table. */
const MAX_TABLE_PAGES = 4;

/**
 * The view with the cells of its tables that show fewer rows than they have
 * on the screen (shortTables) read again with the first row not read moved
 * to the top of the page's view, as often as it takes (all of them, or the one
 * `only` names). A table whose rows are all in view is not read again: its
 * missing rows are blank lines.
 */
async function withTablesInView(session: WebGuiSession, full: string, only?: string): Promise<string> {
  let out = full;
  for (const id of shortTables(full)) {
    if (only !== undefined && id !== only) continue;
    for (let i = 0; i < MAX_TABLE_PAGES && shortTables(out).includes(id); i++) {
      const drawn = drawnRows(out, id);
      let missing = 0;
      while (drawn.includes(missing)) missing++;
      if (!(await tableIntoView(session, id, missing))) break;
      const again = await look(session);
      out = drawn.length ? mergeTable(out, again, id) : spliceTable(out, again, id);
    }
  }
  return out;
}

/**
 * Lines `from` to `to` of a text editor (its block of the full view `full`), as the editor's gutter numbers
 * them, from 1. A short text has no numbered lines: its block is the answer.
 */
export function editorLines(block: string, full: string, from: number, to: number): string {
  const lines = compact(block, { dropdowns: false, maxChars: 0, screen: full, numbers: false }).split("\n");
  const numbered = lines.filter((l) => /^ {2}line \d+: /.test(l));
  if (!numbered.length) return lines.join("\n");
  const head = lines.filter((l) => !l.startsWith("  "));
  const total = numbered.length;
  const first = Math.max(1, from);
  const last = Math.min(to, total);
  const got = numbered.filter((l) => {
    const n = Number(/^ {2}line (\d+)/.exec(l)?.[1]);
    return n >= first && n <= last;
  });
  const note = got.length
    ? `  (lines ${first} to ${last} of ${total}${last < total ? `; ${lookCall(idOfLine(head[head.length - 1] ?? ""), last + 1, Math.min(total, last + 1 + (to - from)))} reads on` : ""})`
    : `  (no lines ${from} to ${to}: the editor has lines 1 to ${total})`;
  return [...head, ...got, note].join("\n");
}
const idOfLine = (l: string) => l.split("  ", 1)[0] ?? "";

/** Waits, 3 s at most, until grid `sid` draws row `row` (as the view numbers it). */
async function rowDrawn(session: WebGuiSession, sid: string, row: number): Promise<void> {
  const drawn = new RegExp(`^ {2}row ${row}\\b`, "m");
  for (let i = 0; i < 12; i++) {
    if (drawn.test(controlBlock(await look(session), sid) ?? "")) return;
    await session.page.waitForTimeout(250);
  }
}

/** The screen, or one control of it, as the tools show it. */
export async function view(session: WebGuiSession, options: LookOptions): Promise<string> {
  if (!options.id) {
    const full = await withTablesInView(session, await look(session));
    return options.compact ? compact(full, { identity: session.identity, shown: session.shown }) : full;
  }
  if (/^(wnd\[0\]\/)?mbar$/.test(options.id.trim())) return menuLines(session);
  // One menu of the menu bar, and every entry below it: "menu[2]", "mbar/menu[1]/menu[0]".
  const menu = /^(?:wnd\[0\]\/)?(?:mbar\/)?(menu\[\d+\](?:\/menu\[\d+\])*)$/.exec(options.id.trim());
  if (menu?.[1]) return menuLines(session, menu[1]);
  const read = await look(session);
  const sid = resolveIn(read, options.id);
  const full = await withTablesInView(session, read, sid);
  if (options.rows) {
    const before = controlBlock(full, sid);
    if (!before) throw noControlLook(options.id, closestIds(viewIds(full), options.id, 3, false, idLabels(full)));
    // A text editor holds all its lines in the page: they are read from the view, numbered from 1.
    if (kindIn(full, sid) === "text-editor") return editorLines(before, full, options.rows.from, options.rows.to);
    const grid = kindIn(full, sid) === "grid";
    // A scroll is a request to SAP with what was typed: under a warning it would confirm it. Read what is on show then.
    // Without access to the scrollbar object, likewise (no throw).
    let unscrolled = statusMessage(full)?.type === "W" ? `  (not scrolled: the status bar shows a warning, which a scroll would send to SAP as confirmed; only what is on show was read)` : "";
    const noBar = (e: unknown) => {
      if (!(e instanceof NoScrollbar)) throw e;
      // A scrollbar that could not be read: what is on show is read, and said to be all that was (SAP-127).
      unscrolled =
        e instanceof UnreadScrollbar
          ? `  (not scrolled: the scrollbar of ${options.id} could not be read; only the rows on show were read)`
          : `  (not scrolled: this Web GUI does not let the server move ${options.id} to a row; only what is on show was read. Scroll it with {"do":"scroll","id":"${options.id}","to":"next"})`;
    };
    // Columns asked for by name that are scrolled out sideways: brought into view first (they stay there).
    if (!unscrolled && options.cols?.length && kindIn(full, sid) === "table") await columnsIntoView(session, full, sid, options.cols).catch(noBar);
    // A grid with no scrollbar drew all its rows: past the views' cap they are read from the page as they are.
    let whole: number | undefined;
    const upTo = options.rows.to;
    const answer = await readRows(
      {
        scrollTo: async (row) => {
          if (unscrolled) return false;
          let sc: Awaited<ReturnType<typeof scrollTo>>;
          try {
            sc = await scrollTo(session, sid, row);
          } catch (e) {
            noBar(e);
            return false;
          }
          if (grid && typeof sc === "string") whole = upTo + 1;
          // The rows SAP shows are read only where the page shows them (shortTables): the row is brought there.
          await tableIntoView(session, sid, typeof sc === "string" ? row : row - sc.first);
          // A grid draws the rows it scrolled to a moment after the scroll's request: read before, a long
          // read ended short with no word of the rest (ME2N, rows 22 to 74 read as 22 to 65, bench 2026-12-05).
          if (grid && typeof sc !== "string") await rowDrawn(session, sid, Math.min(row, sc.total - 1));
        },
        block: async () => {
          const screen = await look(session, whole);
          const block = controlBlock(screen, sid);
          return block === undefined ? undefined : { block, screen };
        },
        stuck: () => !!unscrolled,
        // Columns asked for left and right of one page: the table scrolled sideways to the others, for one more pass.
        sideways: async (names) => columnsTowards(session, await look(session), sid, names),
      },
      options.id,
      options.rows.from,
      options.rows.to,
      options.cols,
      // The control as the screen showed it: a table control goes back there, and rows the range skips are said.
      { block: before, screen: full },
      options.until,
    );
    // SAP kept the table where it was: an error or a warning in the status bar holds the screen.
    const held = / not read: SAP did not scroll the table there/.test(answer) ? closedByMessage(full) : undefined;
    const why = held ? `  (why: ${held.replace(/SAP keeps fields closed/, "SAP holds the screen")})` : "";
    return [answer, unscrolled, why].filter(Boolean).join("\n");
  }
  let block = controlBlock(full, sid);
  if (!block) throw noControlLook(options.id, closestIds(viewIds(full), options.id, 3, false, idLabels(full)));
  if (kindIn(full, sid) === "html-viewer") {
    // The viewer alone: its text whole (the view of the screen holds the start of it).
    const v = (await viewerFrames(session)).find((x) => x.sid === sid);
    if (v) {
      const r = await readViewer(session, v.frame, VIEWER_TEXT_WHOLE);
      const head = block.split("\n").filter((l) => !l.startsWith("  "));
      const at = head.findIndex((l) => l.startsWith(`${sid}  `));
      block = [...head.slice(0, at + 1), ...r.text, ...head.slice(at + 1)].join("\n");
    }
  }
  if (isDropdown(block, sid)) {
    // Every entry, also those the view cuts and those Web GUI loads only when the list opens.
    const entries = await entriesOf(session, sid);
    block = `${block.replace(/ {2}(\d+ )?options: .*$/, "")}  ${entries.length} options: ${entries.map((e) => `${e.key}:${e.text}`).join(", ")}`;
  }
  return options.compact ? compact(block, { dropdowns: false, maxChars: 0, screen: full }) : block;
}

/** One action. Returns a one-line note of what was done; throws ActionError when it cannot. */
export async function act(session: WebGuiSession, a: Action): Promise<string> {
  const t0 = Date.now();
  session.timing = noTiming();
  session.timingText = undefined;
  session.stayedInPage = false;
  let ok = false;
  try {
    // A click that did not go through in the server's own window, which was minimised and is shown again: once more.
    const done = await actTimed(session, a).catch((e: unknown) => {
      if (!(e instanceof WindowRestored)) throw e;
      return actTimed(session, a).catch((again: unknown) => {
        throw again instanceof WindowRestored ? new ActionError(RESTORED_LOOK) : again;
      });
    });
    ok = true;
    return done;
  } finally {
    session.valueHelp.ran(a, ok);
    session.timingText = timingText(session.timing, Date.now() - t0);
  }
}

/** What an action's answer says when Web GUI still showed its loading sign at the end of its wait (session.ts `unsettled`). */
export const UNSETTLED_NOTE = `(Web GUI still showed its loading sign when the server stopped waiting: the step may not be over. If the screen below is ${MAY_GO_ON}`;

/** What an action's answer says when its wait ended with a request of the page still open that was no step (session.ts `lingering`). */
export const lingeredNote = (ms: number): string =>
  `(A request of the page was still open when Web GUI took input again; the server stopped waiting for it after ${+(ms / 1000).toFixed(1)} s without traffic. The screen below is the page as it is now: if it is ${MAY_GO_ON}`;

/** A click did not go through in the server's own window, which was minimised and is restored now: `act` tries once more. */
class WindowRestored extends Error {}
const RESTORED_LOOK = "The browser window was minimised; it is shown again now, but the action did not go through. Look at the screen (sap_look), then act again.";

async function actTimed(session: WebGuiSession, a: Action): Promise<string> {
  const posts0 = session.allPosts;
  const w0 = Date.now();
  // The action as the answer names it, by the id it acts on once that is known.
  let label = actionLabel(a);
  // The action has started to act on the page (`run`): a tab that stops answering from here on may have taken it.
  let given = false;
  // Web GUI's step requests when it started: one more after that is the action's (a scroll before it is not).
  let steps = session.posts;
  // A long step (a report started with F8) can be given more time: "timeout" in seconds. It bounds every read of the
  // page in this action too (session.ts `answer`).
  const t = Number(a.timeout);
  session.idleTimeoutMs = Number.isFinite(t) && t > 0 ? Math.min(Math.round(t * 1000), MAX_IDLE_TIMEOUT_MS) : IDLE_TIMEOUT_MS;
  try {
    // A tab known not to answer is asked once, briefly: nothing is given to it while it does not answer (SAP-235).
    await session.answering();
    await checkBeforeAct(session);
    // A step an earlier action gave up on is still running: said at once, not after waiting for it (running.ts).
    const busy = stillRunning(session, await session.locked().catch(unlessFrozen(undefined)));
    if (busy) throw new ActionError(busy);
    await session.wake();
    session.timing.wake = Date.now() - w0;
    session.unsettled = false;
    session.lingered = undefined;
    // A type-ahead list left open by the field typed into before covers what is below it.
    // Escape closes it itself, and only it (see the "key" action).
    if (a.do !== "set" && !isEscape(a)) await session.closeSuggestions().catch(() => {});
    // A list that Tab left open (S/4's input history) would take the key itself: Enter would pick an earlier entry.
    if (a.do === "key" && !isEscape(a)) await closeList(session).catch(() => false);
    // The id as the screen holds it now: a handle becomes its full id, one that names several controls is refused.
    const named = a.id !== undefined && String(a.id).trim() && !isMenuPath(String(a.id));
    let mark = session.posts;
    let markAll = session.allPosts;
    await watchFiles(session).catch(() => {});
    const before = named ? await freshView(session) : await freshView(session).catch(() => "");
    // A tab strip: the tab the value names, as assess judged it (asJudged passes that tab's id).
    const tab = named ? tabOfStrip(before, a) : undefined;
    const box = named && !tab ? containerRefusal(before, a) : undefined;
    if (box) throw new ActionError(box);
    const written = tab ? { ...a, id: tab } : named ? asToolbarButton(before, { ...a, id: resolveIn(before, String(a.id)) }) : a;
    // The action the call means on this screen, as assess judged it (assess.ts meantAction): a column's id with a row,
    // a click on a grid, a tree, a list's cell or a field, a button by its text.
    // Read as assess reads it (visible: the word tables' folding), so both find the same control.
    const meant = before ? meantAction(visible(before), written) : { action: written, note: "" };
    const resolved = meant.action;
    // A control of a window behind a popup takes nothing: said at once, with the popup, not after a click has timed out.
    const covered = a.id === undefined ? undefined : behindPopup(before, (menuSid(String(a.id)) ?? String(resolved.id)), a.do);
    if (covered && a.do !== "scroll" && (await session.blocked())) throw new ActionError(covered);
    // The same for a command: the popup in front is named with its buttons, so the answer is enough to close it.
    const inFront = a.do === "okcode" ? topPopup(before) : undefined;
    if (inFront && (await session.blocked()))
      throw new ActionError(
        `The command field is behind a popup, so okcode ${String(a.value ?? "")} was not run: ${popupName(before, inFront)} is open, and SAP takes no command while a popup is open (not /n either). Answer or close the popup first, then send the command again.`,
      );
    const windows = session.windowsOpened;
    // A cell of a table control cut off at the edge of the table's sideways scroll takes no click: the table is moved
    // to show it first (SAP-202). The row and column form finds its cell later and does the same (rowCellAction).
    const sideways = named && CELL_ACTS.test(a.do) && (a.row === undefined || a.row === null) ? await cellIntoView(session, String(resolved.id)) : "";
    // What the scroll sent SAP is not the action's: "nothing was sent" is judged on the action alone.
    if (sideways) {
      mark = session.posts;
      markAll = session.allPosts;
    }
    label = actionLabel(resolved);
    given = true;
    steps = session.posts;
    const done = await run(session, resolved).then((d) => appendNote(d, `${meant.note}${sideways}`)).catch((e: unknown) => {
      // An id that names nothing: the closest ones of the screen, by name and label, so the next call can be right.
      if (e instanceof ActionError && before && /^No control "[^"]*" on this screen\. /.test(e.message)) {
        const close = closestTo(before, String(a.id ?? ""));
        if (close.length) throw new ActionError(e.message.replace(/ on this screen\. /, ` on this screen${closestText(close)}. `));
      }
      throw e;
    });
    // Said only when no frame of the page sent a request either: a request this session does not count as Web GUI's
    // (a Web Dynpro frame taken for Web GUI, live 2026-12-06: Enter reached SAP and the answer said nothing was sent)
    // leaves what SAP got unknown.
    let nothing = session.posts === mark && session.allPosts === markAll && !done.endsWith(NOTHING_TO_SAP) ? nothingSent(resolved) : undefined;
    // "Nothing was sent" is checked twice before it is said: once more for a request that left late, then by
    // the screen itself. Said wrongly, the agent's next action goes to a screen it has not seen.
    // A box that was already as asked: nothing is waiting in the page for SAP either.
    if (nothing?.startsWith("(Set in the page") && /nothing changed/.test(done)) nothing = undefined;
    // A dropdown can carry a function code of its own, whose request may leave a moment later.
    if (nothing?.startsWith("(Set in the page") && a.do === "combo" && (await session.sentLate(mark, false, markAll))) nothing = undefined;
    if (nothing?.startsWith("Nothing was sent")) {
      // Enter and a command always send a request: only one says they were sent, not a file the page loads meanwhile.
      const sends = resolved.do === "okcode" || (resolved.do === "key" && vkey(a.key ?? a.value) === "Enter");
      if (await session.sentLate(mark, sends, markAll)) nothing = undefined;
      else if (before) {
        const now = await look(session).catch(() => "");
        if (now && headerOf(now) !== headerOf(before)) nothing = undefined;
        else nothing = inPageOutcome(before, now) ?? nothing;
      }
    }
    // A key the popup in front has no function for: the answer names the popup, the key did not reach the window behind it.
    // (A key written as a button's text was that button's press, meantAction: no key.)
    const front = nothing?.startsWith("Nothing was sent") && resolved.do === "key" && !LOCAL_KEY.test(vkey(a.key ?? a.value)) ? topPopup(before) : undefined;
    if (front) nothing = `Nothing was sent to SAP: the popup ${popupName(before, front)} is open and this key does nothing on it.${hitListHint(front)}`;
    // A file SAP wrote with this step (an export to a "local file") is copied out of the browser and named (files.ts).
    const files = await collectFiles(session).catch(() => [] as string[]);
    // A press SAP answered with Cancel's question ("Cancel editing of properties?", GitHub #80): said instead of "pressed".
    // Read again only when a window opened above the pressed button's.
    const asked =
      resolved.do === "press" && before && session.posts !== mark && (await session.evaluate(topWindowOpen).catch(() => 0)) > (topPopup(before)?.n ?? 0)
        ? cancelAsked(before, await look(session).catch(() => ""), String(resolved.id))
        : undefined;
    // A row of a value help that takes none (its OK greyed out): said now, not after Enter or OK has failed (SAP-158).
    const hitList = resolved.do === "grid" ? topPopup(before) : undefined;
    const only = hitList && String(resolved.id) === `wnd[${hitList.n}]/shell/gridRESULT` ? showOnlyHint(hitList) : "";
    let note = [asked ?? done, ...(nothing ? [nothing] : []), ...(only ? [only] : []), ...files].join("\n");
    // Said with the note, as a fact and not as its words: a batch reads it (batch.ts stopAfter, SAP-144).
    session.stayedInPage = !!nothing && session.posts === mark && session.allPosts === markAll && session.windowsOpened === windows;
    // SAP answered in another browser window (the Fiori launchpad, a document): the agent is told, this tab is the session still.
    if (session.windowsOpened > windows) {
      const address = session.openedAddress(session.windowsOpened - 1);
      note = `${[done, ...files].join("\n")}\n(SAP opened another browser window${address ? `: ${address}` : ""}. It is not this SAP session: the screen below is this session's, and sap_sessions lists what the server can drive.)`;
    }
    // What the agent set in this transaction counts as unsaved until SAP says it saved; a command that
    // leaves the transaction drops it without a question, and the answer says so.
    if (/^(set|check|combo)$/.test(a.do) && !/(nothing changed|already chosen|entries: |has no entries)/.test(done)) session.unsaved.typed(before);
    // A function code alone inside a transaction: what it did, from the screen, since what a code means differs between
    // screens and systems (GitHub #236: UER1 opened a tab, and the answer said only "okcode UER1").
    if (a.do === "okcode" && before && !nothing && session.posts !== mark && screenFunctionCode(String(a.value ?? "").trim(), /\bPROGRAM (\S+)/.exec(before)?.[1])) {
      const outcome = codeOutcome(`okcode ${String(a.value ?? "").trim()}`, before, await look(session).catch(() => ""));
      if (outcome) note = `${note}\n${outcome}`;
    }
    // "/h": Web GUI says "Debugging switched on" whether or not it will stop (debugger.ts).
    if (a.do === "okcode" && debuggerCommand(String(a.value ?? "")) && session.posts !== mark) note = `${note}\n${WEBGUI_DEBUG_NOTE}`;
    if (a.do === "okcode" && /^\/n/i.test(String(a.value ?? "")) && session.posts !== mark) {
      const lost = session.unsaved.left();
      if (lost) note = `${note}\n${lost}`;
    }
    // A termination message that was confirmed: SAP has ended the transaction, and the answer says so
    // (the screen that follows is the start screen or the menu, with no word about it).
    const ended = terminationIn(before);
    if (ended !== undefined && !nothing) {
      const after = await look(session).catch(() => "");
      if (after && terminationIn(after) === undefined)
        note = `${note}\nSAP ended transaction ${transactionOf(before)} after the termination message "${ended}": input that was not saved there is lost. The screen below is where SAP went; start the transaction again to retry.`;
    }
    if (session.unsettled) note = `${note}\n${UNSETTLED_NOTE}`;
    else if (session.lingered !== undefined) note = `${note}\n${lingeredNote(session.lingered)}`;
    // A read after the step ran out of time (and was let go): the tab stopped answering after the step was sent.
    const since = frozenAt(session.page);
    if (since !== undefined) throw new TabFrozen(since);
    return note;
  } catch (e) {
    // A failure once the action acts on the page (an input that timed out, a menu row that "could not be clicked"):
    // the page may have taken the input and stopped answering (a handler that holds the page). Asked once, within the
    // action's time: "did not go through" or "nothing was chosen" would be untrue then.
    if (given && frozenAt(session.page) === undefined) await session.locked().catch(() => undefined);
    // The tab stopped answering (SAP-235): what was sent, and that it is not to be sent again. Whatever failed meanwhile
    // (a click that timed out) failed for that reason.
    const since = e instanceof TabFrozen ? e.since : frozenAt(session.page);
    if (since !== undefined) {
      // A step request of Web GUI's own since the action began to act; a POST of another frame (the launchpad's) is not.
      const requested = session.posts > steps;
      // The step may still be running when the tab answers again: the next action is told so (running.ts).
      if (given) gaveUpOn(session, label, w0);
      throw new SentAnswer(frozenText(label, since, given, requested));
    }
    // The session ended while the step was waited for (SAP's page of a session that is gone), after its request had
    // left: SAP may have run it. Said here, in every look and in the next actions, so that it is checked after the new
    // logon before it is sent again (review of #349).
    if (given && session.posts > steps && e instanceof SessionEnded) {
      gaveUpOn(session, label, w0);
      throw new SentAnswer(`${endedText(e.said)}${sentBeforeEnd(session)}`);
    }
    // A failure that would say nothing happened ("did not go through", "Nothing was chosen"), while a step request of
    // Web GUI's own left once the action began to act: the page took the input late (it held its script for a while),
    // and SAP has it. Said so, and the step is not to be sent again.
    if (given && session.posts > steps && (!(e instanceof ActionError) || /did not go through|Nothing was chosen/.test(e.message))) {
      gaveUpOn(session, label, w0);
      throw new SentAnswer(takenLateText(label));
    }
    // SAP outlasted the wait: the step goes on, and the next action is told so without waiting (running.ts).
    if (e instanceof ActionError && e.message.startsWith(GAVE_UP)) {
      gaveUpOn(session, actionLabel(a), w0);
      throw new ActionError(`${e.message} ${NO_CANCEL}`);
    }
    // A click that timed out because the connection dropped meanwhile: said as that, with what to do.
    const err = tidy(e);
    if (/did not go through/.test(err.message)) {
      const lost = await connectionLost(session);
      if (lost) throw new ActionError(`${err.message.split(". ")[0]}: ${connectionText(lost)}`);
      // Or the window is minimised (GitHub #137): Chrome paints nothing there. Tried once more only when nothing reached SAP.
      const win = await windowCheck(session.page);
      // Tried once more only when nothing went out: no request, and Playwright never got to perform the click.
      if (win === "restored") throw session.allPosts === posts0 && !/performing/i.test(e instanceof Error ? e.message : "") ? new WindowRestored() : new ActionError(RESTORED_LOOK);
      // Minimised: that is the reason, not what Playwright saw over the control.
      if (win === "minimised") throw new ActionError(`${err.message.split(". ")[0]}. ${windowNote(win)}`);
      const note = windowNote(win);
      if (note) throw new ActionError(`${err.message} ${note}`);
    }
    throw err;
  } finally {
    session.view = undefined;
    session.idleTimeoutMs = IDLE_TIMEOUT_MS;
  }
}

/**
 * The user's date format when `sid` is a date field (its value is a date, or
 * its name or label says date), else undefined. The format is the one the
 * screens read so far showed (session.dateFormat), or this screen's.
 */
async function dateField(session: WebGuiSession, sid: string): Promise<string | undefined> {
  const view = await freshView(session).catch(() => "");
  const format = session.dateFormat ?? dateFormatOf(view);
  if (!format) return undefined;
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  `)) ?? "";
  const value = /= "([^"]*)"/.exec(line)?.[1] ?? "";
  const dated = /\d/.test(value) && dateFormatOf(`"${value}"`) !== undefined;
  return dated || /DAT|DATE|DATUM/i.test(lastSegment(sid)) || /\bdate\b|datum|\bdt\b/i.test(line.split("  ")[2] ?? "") ? format : undefined;
}

/**
 * A click that timed out falls back to the event sent in the page only when no request left since and the page answers
 * and is in no round trip: a request that left may be the click's, taken by a tab that froze after it (SAP-235), and an
 * event given to a page that holds its script runs when it answers again, a second step. The page is asked within the
 * action's time (TabFrozen when it does not answer).
 */
const unlessSent =
  (session: WebGuiSession, before: number, fallback: () => Promise<void>) =>
  async (e: unknown): Promise<void> => {
    if (session.allPosts > before || frozenAt(session.page) !== undefined) throw e;
    if (await session.roundtripPending()) throw e;
    if (session.allPosts > before) throw e;
    return fallback();
  };

/** Is the action the Escape key (also as key 12 or F12, Cancel)? */
function isEscape(a: Action): boolean {
  if (a.do !== "key") return false;
  try {
    return vkey(a.key ?? a.value) === "Escape";
  } catch {
    return false;
  }
}

/** Actions on one cell: a table control's cell cut off at the edge of its sideways scroll is moved into view first. */
const CELL_ACTS = /^(set|check|focus|f4|press|click|dblclick|select)$/;

/** A note added to an action's answer: on its first line, before what follows (a refusal note, the files). */
const appendNote = (done: string, note: string): string => {
  const at = done.indexOf("\n");
  return at < 0 ? `${done}${note}` : `${done.slice(0, at)}${note}${done.slice(at)}`;
};

/** The end of a note that already says that SAP got nothing. */
const NOTHING_TO_SAP = "nothing was sent to SAP)";


/** The lines of one window of the full view, its WINDOW line first: "" when the window is not open. */
function windowBlock(view: string, n: number): string {
  const lines = view.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`WINDOW wnd[${n}]`));
  if (start < 0) return "";
  const next = lines.findIndex((l, i) => i > start && l.startsWith("WINDOW wnd["));
  return lines.slice(start, next < 0 ? lines.length : next).join("\n");
}

const isMenuPath = (id: string) => menuSid(id) !== undefined;

/** Playwright's errors carry a long call log: keep the first line, and say what blocks when a popup covers the control. */
function tidy(e: unknown): Error {
  if (e instanceof ActionError) return e;
  const message = e instanceof Error ? e.message : String(e);
  const first = plainTimeout(message.split("\n")[0] ?? message);
  if (message.includes("intercepts pointer events")) return new ActionError(`${first} ${coveredBy(message)}`);
  return new ActionError(first);
}

/** Playwright's "locator.click: Timeout 10000ms exceeded." (or "click: ...") in the words of the answer: nothing of the tool's insides. */
export function plainTimeout(line: string): string {
  const m = /^(?:(?:locator|page|frame|elementHandle)\.(\w+)|(click|dblclick|fill|pressSequentially|type|press|check|uncheck|hover|selectOption|focus|tap)): Timeout (\d+)ms exceeded\.?/.exec(line);
  if (!m) return line;
  const how = m[1] ?? m[2];
  const what = how === "click" || how === "dblclick" ? "The click on the control" : how === "fill" || how === "pressSequentially" || how === "type" ? "Typing into the control" : "The action on the control";
  return `${what} did not go through within ${Math.round(Number(m[3]) / 1000)} s.`;
}

/**
 * What Playwright saw over the control it could not click, from its call log
 * (`<div id="urPopupWindowBlockLayer" ...> intercepts pointer events`): a
 * popup's layer, an open menu or list, or another control of the screen.
 */
export function coveredBy(log: string): string {
  const tag = /<([^\n]*?)>(?:[^\n]*?<\/[a-z]+>)? (?:from <[^\n]*?> subtree )?intercepts pointer events/.exec(log)?.[1] ?? "";
  if (/urPopupWindowBlockLayer|sesTimeoutPopupWindow/.test(tag)) return "A popup window covers this control: look at the screen and answer the popup first.";
  if (/ct="POMN|lsMnu|urMnu|role="menu/.test(tag)) return 'An open menu covers this control: {"do":"key","key":"Escape"} closes the menu, then act again.';
  if (/role="listbox"|lsListbox|ct="LIB/.test(tag)) return 'The open list of a dropdown or of a field\'s earlier entries covers this control. Escape closes it only from its own field (from elsewhere it is SAP\'s Cancel): set that field again, then {"do":"key","key":"Escape"}, then act again.';
  const sid = /SID:'((?:[^'\\]|\\.)*)'/.exec(tag)?.[1]?.replace(/\\\\/g, "\\");
  if (sid) return `Another control of the screen is drawn over it (${sid}) and takes the click. Look at the screen: the control may be scrolled out of its table or area.`;
  return "Something is drawn over this control and takes the click (a popup, an open menu or list, or another part of the screen): look at the screen first.";
}

/** A key sent with its round trip (none awaited for one that only moves in the page); gives the key sent (session.pressKey). */
async function sendKey(session: WebGuiSession, k: string): Promise<string> {
  let sent = k;
  await session.roundtrip(async () => {
    sent = await session.pressKey(k);
  }, LOCAL_KEY.test(k) ? 800 : SURE_START_MS);
  return sent;
}

/** Said when the key sent is not the key asked: Web GUI on macOS takes Cmd for SAP's Ctrl (keys.ts macKey). */
const asSent = (k: string, sent: string): string => (sent === k ? "" : ` (sent as ${sent}: Web GUI on macOS takes Cmd for SAP's Ctrl)`);

async function run(session: WebGuiSession, a: Action): Promise<string> {
  const page = session.page;
  const id = String(a.id ?? "");
  const client = /^browser\/btn\[(\d+)\]$/.exec(id.trim());
  if (client && (a.do === "press" || a.do === "click")) {
    const text = await session.evaluate(clickClientButton, Number(client[1])).catch(unlessFrozen(""));
    if (!text) throw new ActionError(`No button ${id} on this screen: Web GUI's dialog is gone or has fewer buttons. Look at the screen.`);
    await session.page.waitForLoadState("domcontentloaded").catch(() => {});
    await session.page.waitForTimeout(300);
    return `pressed ${id} "${text}" (a button of Web GUI's own dialog${/reload|neu laden|aktualis/i.test(text) ? ": the page is loaded again, and shows the logon page when the SAP session has ended" : ""})`;
  }
  // A right-click opens an ALV grid's context menu; nothing else here has one this way.
  if (a.how === "context") {
    const kind = kindIn(await freshView(session), id);
    if (a.do !== "grid" || kind !== "grid" || a.row === undefined)
      throw new ActionError(`"how":"context" opens the context menu of an ALV grid's cell: {"do":"grid","id":"<grid>","row":N,"col":"<column>","how":"context"}, then {"do":"select","id":"<menu entry>"}. ${id} is ${kind ? `a ${kind}` : "not on this screen"}${a.row === undefined ? ', and "row" is missing' : ""}. Nothing was done.`);
  }
  const placed = await cellRowAction(session, a);
  if (placed !== undefined) return placed;
  const onRow = await rowCellAction(session, a);
  if (onRow !== undefined) return onRow;
  switch (a.do) {
    case "okcode": {
      const value = String(a.value ?? "");
      if (okcodeKind(value).kind !== "closes") {
        await session.okCode(value);
        return `okcode ${value}`;
      }
      // /nex, /nend, /i: the guard let it run (SAP_ALLOW_LOGOFF=on). /nex logs off at once, and the
      // logoff page never looks idle: the answer comes from the page itself, within seconds.
      session.idleTimeoutMs = 15_000;
      const sent = session.okCode(value).then(
        () => "done" as const,
        (e: unknown) => e as Error,
      );
      for (let i = 0; i < 150; i++) {
        const r = await Promise.race([sent, page.waitForTimeout(100).then(() => undefined)]);
        if (await loggedOff(session)) return `okcode ${value}: ${LOGGED_OFF}`;
        if (r === "done") return `okcode ${value}`; // /i and /nend ask first: their Log Off popup is on the screen
        if (r instanceof Error) throw r;
      }
      return `okcode ${value} (no answer from SAP within 15 s)`;
    }
    case "key": {
      const asked = a.key ?? a.value;
      // A button's text that names no one button (assess.ts meantAction presses one that does): no key to send.
      const text = normalizeKey(asked) === undefined ? buttonText(asked) : undefined;
      if (text) throw new ActionError(noKeyOrButton(text));
      const k = vkey(asked);
      // On macOS Meta (Cmd) is SAP's Ctrl: a popup's button for Meta+F12 is the one for Ctrl+F12 (keys.ts controlOfMac).
      const raw = typeof asked === "string" && /meta/i.test(asked) && (await session.evaluate(macPage).catch(() => false)) ? controlOfMac(asked) : asked;
      // In a popup, SAP binds toolbar button btn[N] to virtual key N ("Continue (Enter)" is btn[0]).
      // Pressing that button works whether or not the keyboard focus is in the popup. A key spelled
      // ("F8", "Escape") is its number, as the guard takes it (assess.ts `popupButton`).
      const n = vkeyNumber(raw);
      if (k === "Escape") {
        // A menu or a list is open above the screen: Escape closes it, as for a person, and SAP gets
        // nothing. Pressing the window's Cancel button instead left the transaction with the menu open.
        const overlay = await session.evaluate(openOverlay).catch(() => "" as const);
        if (overlay) {
          const what = overlay === "list" ? "list" : "menu";
          // Escape closes one level of a menu (a submenu, then the menu): pressed until nothing is left open.
          let still: "" | typeof overlay = overlay;
          for (let i = 0; i < 3 && still; i++) {
            await session.roundtrip(() => session.pressKey("Escape"), 800);
            if (session.started) break;
            still = await session.evaluate(openOverlay).catch(() => "" as const);
          }
          // The menu bar's menu can keep its top level open (the focus was in the submenu that closed): its Menu button closes it.
          if (still === "menubar" && !session.started) {
            await session.frame.locator("#cua2sapmenu_btn").click({ timeout: 3000 }).catch(() => {});
            await session.page.waitForTimeout(session.uiWait(150));
            still = await session.evaluate(openOverlay).catch(() => "" as const);
          }
          if (session.started) return `key ${k} (a ${what} was open: Escape went to it)`;
          if (still) throw new ActionError(`Escape did not close the open ${what}. Nothing else was pressed: look at the screen.`);
          return `key ${k} (closed the open ${what}; the screen under it is as it was, ${NOTHING_TO_SAP}`;
        }
      }
      if (n !== undefined && (typeof raw === "number" || typeof raw === "string")) {
        // The button the key presses on the popup, as the guard judged it (assess.ts `popupButton`): it is
        // pressed by its id and named in the answer, so the agent knows which answer SAP got.
        const view = await freshView(session);
        const hit = popupButton(view, raw, (await focusOf(session))?.sid);
        const label = (c: { id: string; text: string }) => `${c.id} "${clean(c.text)}"`;
        if (hit?.control) {
          // A greyed-out button takes no click: the click would wait 10 s and fail (SAP-158, a value help's OK).
          if (/\(greyed out\b/.test(hit.control.text)) {
            const p = topPopup(view);
            throw new ActionError(`key ${k} was not sent: on this popup it presses ${hit.control.id}, which is greyed out. ${(p && showOnlyHint(p)) || "SAP does not offer it now: look at the popup."}`);
          }
          await clickForRoundtrip(session, hit.control.id);
          return `key ${k} (pressed ${label(hit.control)})`;
        }
        // A question popup (Yes / No in its body): Enter presses nothing, whatever has the focus.
        if (hit?.asksDefault) throw new ActionError(questionRefusal(hit));
      }
      if (n !== undefined) {
        const f = session.frame;
        const top = await session.evaluate(topWindowOpen);
        // Cancel (12) on the main window is its Cancel button: the browser's Escape in a field typed into
        // only takes the typing back, and sends SAP nothing. Save (11) is its Save button: Chrome can keep
        // Ctrl+S for itself (live 2026-11-25: the key did nothing, the button saved).
        if (top > 0 || n === 12 || n === 11)
          for (const bar of [0, 1]) {
            const sid = `wnd[${top}]/tbar[${bar}]/btn[${n}]`;
            // Only a button of the popup itself counts.
            if (!isExactly(await evalLs(session, markControl, sid), sid)) continue;
            await clickForRoundtrip(session, sid, true, true);
            return `key ${k} (pressed ${sid})`;
          }
        // A popup whose toolbar has no Cancel (no button at all, or its answers sit in its body: Yes / No /
        // Cancel): the x in its title is SAP's Cancel for a popup. The answer says what was done, and claims
        // nothing about the popup's buttons.
        if (top > 0 && n === 12 && (await closeWindow(session))) return `key ${k} (closed the popup with the x in its title, which cancels it: nothing was answered)`;
        // No such button in the popup: give the popup the keyboard focus (a click on its title bar
        // does nothing else), so the key reaches it and not the screen behind. A control of the popup
        // that has the focus keeps it: F1 on a popup's field is that field's help.
        if (top > 0) {
          // Said, so the agent knows the key went to the popup and that no button of it is bound to this key by id.
          const title = /^WINDOW wnd\[\d+\]  "(.*)"$/m.exec(windowBlock(await freshView(session).catch(() => ""), top))?.[1];
          const held = await focusOf(session).catch(() => undefined);
          if (!held?.sid.startsWith(`wnd[${top}]/`) || held.type === "html")
            await f.locator(".urPWTitleText, .lsPWNewHeader [role='heading']").filter({ visible: true }).last().click({ timeout: 3000 }).catch(() => {});
          const sent = await sendKey(session, k);
          return `key ${k}${asSent(k, sent)} (sent to the popup${title === undefined ? "" : ` "${title}"`}, which has no toolbar button for it)`;
        }
      }
      // Right and Left on a tree node open and close it in SAP GUI; a Web GUI tree ignores them: its expander is
      // clicked instead (GitHub #273).
      if (k === "ArrowRight" || k === "ArrowLeft") {
        const on = await evalLs(session, focusedTreeNode, undefined).catch(() => undefined);
        if (on) {
          const how = k === "ArrowRight" ? "expand" : "collapse";
          // No node has the focus (S/4HANA 2023 leaves it on the page after a round trip): the node SAP holds as selected.
          const which = on.held ? `on node ${on.node} (the node SAP holds as selected; the focus is on no node)` : `on node ${on.node}`;
          try {
            return `key ${k} ${which}: ${await run(session, { do: "tree", id: on.sid, node: on.node, how })}`;
          } catch (e) {
            // A leaf, or a node whose state the page does not show: the key would do nothing on it either.
            if (!on.held || !(e instanceof ActionError)) throw e;
            return `key ${k} ${which}: ${e.message} To open or close another node, select it first: {"do":"tree","id":"${on.sid}","node":"<key>","how":"select"}.`;
          }
        }
      }
      // An SAP function key always sends a request: it is waited for, also when the browser is slow to
      // hand the key on. Keys that only move in the page (Tab, arrows) send none.
      const sent = await sendKey(session, k);
      return `key ${k}${asSent(k, sent)}`;
    }
    case "scroll": {
      let sid = id;
      if (!sid) {
        const all = scrollables(await freshView(session));
        if (all.length !== 1) throw new ActionError(all.length ? `scroll needs "id": one of ${all.map((x) => shortIds(all).get(x) ?? x).join(", ")}.` : "Nothing on this screen scrolls: no grid, table, tree or list.");
        sid = all[0] as string;
      }
      const to = (a.to ?? "next") as number | string;
      const r = await scrollTo(session, sid, to);
      if (typeof r === "string") return r;
      const last = Math.min(r.first + r.visible, r.total) - 1;
      if (to === "right" || to === "left" || to === "rightmost" || to === "leftmost")
        return r.first === r.from ? `${r.sid} cannot move further ${to.replace(/most$/, "")}` : `scrolled ${r.sid} sideways: the view lists the columns on screen now`;
      // Rows the table shows below the bottom of the page are not read until the page shows them (shortTables).
      const paged = await tableIntoView(session, r.sid, typeof to === "number" ? to - r.first : 0);
      if (r.first === r.from && paged && (r.aimed === undefined || r.aimed === r.first)) return `moved the page to show ${r.sid}: rows ${r.first} to ${last} of ${r.total}; its rows did not move`;
      // SAP kept the control short of the row asked for: an error or a warning in the status bar holds the screen.
      const held = r.first === r.from && r.aimed !== undefined && r.aimed !== r.first ? statusMessage(await freshView(session).catch(() => "")) : undefined;
      const why = held ? `SAP holds the screen while the status bar shows the ${held.type === "E" ? "error" : "warning"} "${held.text}": ${held.type === "E" ? "correct the field it is about, then Enter" : "Enter accepts it"}; then scroll` : "";
      return scrollAnswer({ id: r.sid, from: r.from, first: r.first, last, total: r.total, aimed: r.aimed, why });
    }
    case "tree":
    case "grid": {
      // A node named by the texts from the top down to it: walked down, a step at a time (SAP-138).
      if (a.do === "tree" && typeof a.path === "string" && a.path) return walkPath(session, id, a, (step) => run(session, step));
      // "select" on a grid row: the row is selected by its row selector, as a person clicks it; with a column,
      // the cell gets the cursor first. "cell" only puts the cursor on the cell.
      if (a.do === "grid" && (a.how ?? "double") === "select" && a.row !== undefined) {
        const hasSelector = await evalLs(session, markSelector, { sid: id, row: Number(a.row) }).catch(() => "");
        const selectable = typeof hasSelector !== "string" || notOnScreen(hasSelector);
        if (selectable && (a.col === undefined || a.col === "")) return selectRow(session, id, Number(a.row), true);
        if (selectable) {
          const note = await run(session, { ...a, how: "cell" });
          const sel = await selectRow(session, id, Number(a.row), true);
          return `${note}; ${sel}`;
        }
      }
      const f = session.frame;
      // A grid's column by its id or its title, as sap_look's "cols" takes it.
      const col = a.do === "grid" ? (gridColumnId(await freshView(session), id, a.col) as Action["col"]) : a.col;
      const target: Parameters<typeof markRow>[0] = { sid: id, row: a.row, node: a.node, col, dbl: a.do === "tree" && (a.how ?? "double") === "double" };
      let r = await evalLs(session, markRow, target);
      // Not a node's key: the node with that text, named by its key from here on (by its line where the page gives none).
      let line: number | undefined;
      if (a.do === "tree" && a.node !== undefined && r.startsWith("no node ")) {
        const text = String(a.node);
        const named = await nodeByText(session, id, text);
        if (named?.key && named.key !== text) return appendNote(await run(session, { ...a, node: named.key }), ` ("${clean(text)}" is node ${named.key}${named.part ? ` "${named.text}"` : ""})`);
        if (named) {
          line = target.line = named.at;
          r = await evalLs(session, markRow, target);
        }
      }
      let scrolled = "";
      if (notOnScreen(r) && a.row !== undefined && a.node === undefined) {
        // A row past the end is said so before anything moves.
        const here = await session.evaluate(scrollControl, { sid: id, to: "here" }).catch(() => "");
        if (typeof here !== "string" && a.row >= here.total) throw new ActionError(`row ${a.row}: the list has ${here.total} rows (0 to ${here.total - 1}).`);
        // The row is not drawn: scroll it into view first, as a person would.
        ({ r, scrolled } = await markScrolled(session, id, a.row, markRow, target, r));
      }
      // A node the tree is scrolled past (a read of the whole tree leaves it at its end): brought into view first,
      // as a person scrolls to it, so that an id the server gave is one the agent can act on (SPRO, 2026-12-15).
      if (a.do === "tree" && a.node !== undefined && typeof r === "string" && (notOnScreen(r) || r.startsWith("no node "))) ({ r, scrolled } = await nodeIntoView(session, id, String(a.node), target, r));
      // expand and collapse are one click on the node's expander: a node already in that state is left alone.
      let before: TreeRow | undefined;
      if (r === "ok" && a.do === "tree" && (a.how === "expand" || a.how === "collapse") && a.node !== undefined) {
        const node = String(a.node).replace(/^ +| +$/g, "");
        before = await treeNode(session, id, node, line);
        // A node whose state the page does not show, and whose next line it does not hold: the expander toggles it, so
        // an expand could close it. The tree is scrolled so that the node is its top line and the line below is read.
        if (before?.state === "?" && !before.shut) {
          const moved = await scrollTo(session, id, before.at).catch(() => "");
          if (typeof moved !== "string") {
            before = await treeNode(session, id, node, line);
            r = await evalLs(session, markRow, target);
            scrolled ||= ` (scrolled ${id}: rows ${moved.first} to ${Math.min(moved.first + moved.visible, moved.total) - 1} of ${moved.total} on screen)`;
          }
          if (r === "ok" && before?.state === "?" && !before.shut)
            throw new ActionError(
              `node ${node}: this page does not show its expand state, nor the line below it, so its expander (which toggles) was not clicked. {"do":"scroll","id":"${id}","to":${before.at}} shows it with the lines below it: deeper lines under it mean it is open.`,
            );
        }
        // A leaf only when the page says so; a state it does not show is not read as "no children" (GitHub #273).
        if (before?.state === "") throw new ActionError(`node ${node} has no children: there is nothing to ${a.how}.`);
        // Not open: the line below it is not deeper (or there is none). Whether it has children the page does not say.
        if (before?.state === "?" && before.shut && a.how === "collapse") return `node ${node} is not expanded (this page does not show whether it has children): nothing changed${scrolled}`;
        if (before && before.state === (a.how === "expand" ? "-" : "+")) return `node ${node} is already ${a.how === "expand" ? "expanded" : "collapsed"}: nothing changed${scrolled}`;
        if (before?.state === "?" && !(await session.answer(f.locator("[data-sap-act='expander']").count())))
          throw new ActionError(`node ${node}: this page shows neither its expand state nor an expander to click. Double-click it ({"do":"tree","id":"${id}","node":"${node}","how":"double"}), or select it and use the screen's Expand button.`);
      }
      const byNumber = r === "ok" ? await numberedColumn(session, a.col) : "";
      if (r !== "ok") throw new ActionError(notOnScreen(r) ? `${r}: the list does not have it, or it is not drawn. {"do":"scroll","id":"${id}","to":<row>} shows where the list ends.` : r);
      const folder = a.do === "tree" && (a.how ?? "double") === "double" && a.node !== undefined && (a.col === undefined || a.col === "") ? await treeNode(session, id, String(a.node), line).catch(() => undefined) : undefined;
      // The screen as it is now, read anew, but for which node is selected (the double-click selects it).
      const screenOf = async () => {
        session.view = undefined;
        return (await look(session).catch(() => "")).replace(/ \(selected\)/g, "");
      };
      const seen = folder?.state === "+" || folder?.state === "-" ? await screenOf() : "";
      // An item of a tree node is clicked once (a double-click would open the node itself).
      const item = a.do === "tree" && a.node !== undefined && a.col !== undefined && a.col !== "";
      const how = a.how ?? (item ? "select" : "double");
      const cell = f.locator("[data-sap-act='cell']").first();
      await cell.scrollIntoViewIfNeeded().catch(() => {});
      const sent0 = session.allPosts;
      const steps0 = session.posts;
      await session.roundtrip(async () => {
        if (how === "expand" || how === "collapse") {
          const exp = f.locator("[data-sap-act='expander']");
          if (await session.answer(exp.count())) await exp.first().click();
          else await cell.click();
        } else if (how === "double") await cell.dblclick({ timeout: 5000 }).catch(unlessSent(session, sent0, () => cell.dispatchEvent("dblclick")));
        else if (how === "context") await cell.click({ button: "right", timeout: 5000 });
        else await cell.click({ timeout: 5000 }).catch(unlessSent(session, sent0, () => cell.dispatchEvent("click")));
      }, 1200);
      if (how === "context") return `opened the context menu of row ${a.row}${a.col !== undefined && a.col !== "" ? ` column ${a.col}${byNumber}` : ""}: choose an entry with {"do":"select","id":"<menu entry>"}${scrolled}`;
      // A column and no row: the column's header was clicked (it selects the column, for the toolbar's sort or total).
      if (a.row === undefined && a.node === undefined && a.col !== undefined && a.col !== "") return `${a.do} ${how === "select" || how === "cell" ? "selected" : how} column ${a.col}${byNumber}`;
      if (item) return `tree ${how === "double" ? "double-clicked" : "clicked"} item ${a.col} of node ${a.node}`;
      // A folder that a double-click left as it was, on the same screen (the IMG opens folders only from their
      // expander, GitHub #273): its expander is clicked, as the double-click does in SAP GUI. The page is let settle
      // first, and read anew (not the view read before the click): a view cluster's folder goes on to its view, drawn
      // after the wait above, and its expander would close the node the agent needs next (field test M5: 3 of 3).
      if (a.do === "tree" && how === "double" && a.node !== undefined && (folder?.state === "+" || folder?.state === "-")) {
        const node = String(a.node).replace(/^ +| +$/g, "");
        await session.sentLate(steps0, false, sent0).catch(() => false);
        const busy = await session.roundtripPending().catch(() => true);
        const now = busy ? "" : await screenOf();
        const moved = now && seen && screenName(now) !== screenName(seen) ? screenName(now) : "";
        if (moved) return `tree double ${node}: SAP went on to ${moved}${scrolled}`;
        const after = busy ? undefined : await treeNode(session, id, node, line).catch(() => undefined);
        if (after && after.state === folder.state && seen && now === seen) {
          const toggled = await run(session, { do: "tree", id, node, how: folder.state === "+" ? "expand" : "collapse" }).catch(() => "");
          if (toggled) return `tree double ${node}: nothing opened, so its expander was clicked (${toggled})${scrolled}`;
        }
      }
      // What the click did, read from the page again: an expander that did not open the node is said, not claimed.
      if (before && (how === "expand" || how === "collapse")) {
        const node = String(a.node).replace(/^ +| +$/g, "");
        const after = await treeNode(session, id, node, line).catch(() => undefined);
        const want = how === "expand" ? "-" : "+";
        if (after && after.state === before.state && before.state !== "?")
          return `${a.do} clicked the expander of ${node}, but it still reads ${before.state === "+" ? "collapsed" : "expanded"}: look at the screen (a popup or a message may hold it)${scrolled}`;
        if (before.state === "?") {
          // Its new lines may start below the frame: scrolled so that the node is the top line, then read again.
          if (how === "expand") scrolled += await showChildren(session, id, node).catch(() => "");
          const now = await treeNode(session, id, node, line).catch(() => undefined);
          if (now && now.state !== want) {
            const kids = how === "expand" ? " No nodes show below it, and this page does not show nodes' expand state: it may have none. sap_look shows the tree as it is now." : "";
            return `${a.do} clicked the expander of ${node}${kids}${scrolled}`;
          }
          return `${a.do} ${how} ${node}${scrolled}`;
        }
      }
      // An expand whose new nodes run past the bottom of the tree: scrolled so that the answer shows them.
      if (a.do === "tree" && how === "expand" && a.node !== undefined) scrolled += await showChildren(session, id, String(a.node)).catch(() => "");
      return `${a.do} ${how === "cell" ? "cursor on" : how} ${a.node ?? `row ${a.row}`}${a.col !== undefined && a.col !== "" && a.node === undefined ? ` column ${a.col}${byNumber}` : ""}${scrolled}`;
    }
    case "select": {
      if (isMenuPath(id)) {
        return chooseMenu(session, id);
      }
      if (a.row !== undefined && /^(table|grid)$/.test(kindIn(await freshView(session), id))) {
        // A grid without row selectors (the lists of "Change Layout") selects a row by a click on it.
        const kind = kindIn(await freshView(session), id);
        const sel = kind === "grid" && wantsOn(a.value) ? await evalLs(session, markSelector, { sid: id, row: Number(a.row) }).catch(() => "") : "";
        if (typeof sel === "string" && / has no row selector\)$/.test(sel)) return run(session, { do: "grid", id, row: a.row, how: "select" });
        return selectRow(session, id, Number(a.row), wantsOn(a.value));
      }
      if (await clickMenuRow(session, id)) return `chose menu entry ${id}`;
      const { loc, c } = await locate(session, id);
      if (c.type === "GuiHtmlViewer") throw new ActionError(viewerClick(c.sid, a.do));
      if (c.disabled) throw new ActionError(greyedOut(`${c.sid}`));
      // A tab sends a request, and choosing it twice is choosing it once: a lost click is made again.
      // (Not `sure`: a tab strip that switches in the page sends nothing.)
      if (c.type === "GuiTab") await clickForRoundtrip(session, c.sid, false, true);
      else await session.roundtrip(() => loc.click(), 1200);
      return `selected ${c.sid}`;
    }
    case "toolbar": {
      // The button's full id, as assess and act found it (asToolbarButton), is pressed as it is.
      const { loc, c } = /^wnd\[\d+\]\//.test(String(a.button)) ? await locate(session, String(a.button)) : await locate(session, `${id}/${a.button}`).catch(() => locate(session, String(a.button)));
      if (c.type === "GuiHtmlViewer") throw new ActionError(viewerClick(c.sid, a.do));
      // A greyed-out button takes no click: Playwright would wait for it for its whole timeout.
      if (c.disabled) throw new ActionError(greyedOut(c.sid));
      await session.roundtrip(() => loc.click(), 1200);
      return `pressed ${c.sid}`;
    }
    case "dblclick":
      if (a.node !== undefined)
        return run(session, { ...a, do: "tree", how: "double" });
      if (a.row !== undefined)
        return run(session, { ...a, do: "grid", how: "double" });
      break;
    default:
      break;
  }
  if (id.startsWith("html[") || /\/html\[\d+\]$/.test(id))
    return actHtml(session, a);
  // The x in the title of a popup that has no button (the view lists it as wnd[N]/close), pressed or clicked as a button
  // is. closeWindow clicks the x of the popup in front: only when that popup is the window N names (wnd[0]/close is no
  // popup's x).
  if ((a.do === "press" || a.do === "click") && /^wnd\[\d+\]\/close$/.test(id)) {
    const n = Number(/\d+/.exec(id)?.[0]);
    if (n === 0 || topPopup(await freshView(session).catch(() => ""))?.n !== n || !(await closeWindow(session))) throw noControlAct(id);
    return `pressed ${id} (the x in the window's title)`;
  }
  // A row of an open popup menu is named by its DOM id.
  if ((a.do === "press" || a.do === "dblclick") && (await clickMenuRow(session, id))) return `chose menu entry ${id}`;
  if (a.do === "check" && a.row !== undefined && /^(table|grid)$/.test(kindIn(await freshView(session), id)))
    return selectRow(session, id, Number(a.row), wantsOn(a.value));
  // A cell of a grid that takes input (an editable ALV) is named by the grid, a row and a column.
  if (a.do === "set" && a.row !== undefined && a.col !== undefined && a.col !== "" && kindIn(await freshView(session), id) === "grid") return setCell(session, a);
  const { loc, c } = await locate(session, id);
  if (c.type === "GuiHtmlViewer" && /^(press|click|select|dblclick)$/.test(a.do)) throw new ActionError(viewerClick(c.sid, a.do));
  // A greyed-out button or tab takes no click: Playwright would wait for it for its whole timeout.
  if (c.disabled && /^(press|click|select|dblclick)$/.test(a.do)) {
    const p = /\/shell\/gridRESULT\/tbar\/btnCOPY$/.test(c.sid) ? topPopup(await freshView(session).catch(() => "")) : undefined;
    const only = p ? showOnlyHint(p) : "";
    throw new ActionError(only ? `${c.sid} is greyed out, so nothing was clicked. ${only}` : greyedOut(`${c.sid}`));
  }
  switch (a.do) {
    case "set": {
      if (c.type === "GuiCalendar") {
        const wanted = String(a.value ?? "");
        const holds = await setCalendar(session, loc, wanted);
        if (holds !== clean(wanted)) throw new ActionError(`${c.sid} holds "${holds}" after "${wanted}" was typed: the calendar did not take it as a date (the view gives the format).`);
        return `set ${c.sid}`;
      }
      if (c.type === "GuiCheckBox") return run(session, { ...a, do: "check" });
      // A radio button is chosen, as "check" or "select" chooses it: "set" with true, "X" or its text means that.
      if (c.type === "GuiRadioButton") return run(session, { ...a, do: "check", value: tickOf(a.value) ?? true });
      if (c.type === "GuiComboBox")
        return run(session, { ...a, do: "combo", key: a.value });
      if (c.type === "GuiSearchHelpHeaderItem" && !c.readonly) {
        await setTokenField(session, c, String(a.value ?? ""));
        return `set ${c.sid}`;
      }
      const refusal = setRefusal(c);
      if (refusal) throw new ActionError(refusal);
      if (c.readonly) throw new ActionError(await closedText(session, `${c.sid} is read-only`));
      // An ISO date into a date field: typed as the user's settings write dates, which is all SAP takes.
      const iso = c.type !== "GuiTextEdit" && /^\s*\d{4}-\d{2}-\d{2}\s*$/.test(String(a.value ?? "")) ? await dateField(session, c.sid) : undefined;
      const typed = iso ? (isoDateAs(String(a.value), iso) ?? String(a.value)) : String(a.value ?? "");
      // A text editor has lines; every other field has one.
      // A cell of a table control: Ctrl+A there selects every row of the table (ME21N's items all showed
      // "(selected)" after a set, live 2026-11-23), so its text is taken away as in a grid cell.
      // An input field of a classic list (isListInput): on a fresh screen Ctrl+A there selects nothing and Delete
      // takes one character away (SE63, live 2026-12-11: "Testntrez ..."), so it is emptied as a cell too.
      const tableCell = isTableCell(c.sid) || isListInput(c);
      const said = await typeInto(session, c.drawnAsText ? await openTextCell(session, c, loc) : loc, typed, c.type === "GuiTextEdit" || c.tag === "TEXTAREA", tableCell);
      if (typed !== String(a.value ?? "")) return `set ${c.sid}${said} (the date as "${typed}", the user's format ${iso})`;
      // A number typed in the other decimal notation than the screen's: SAP would read another number, or none.
      const notation = notationNote(String(a.value ?? ""), await freshView(session).catch(() => ""));
      return `set ${c.sid}${said}${notation ? ` (${notation})` : ""}`;
    }
    case "press":
      if (c.type === "GuiStatusBar") return messageHelp(session, c.sid);
      if (c.overflow) return pressOverflow(session, c);
      // A grid without a row, a tree without a node: a click in its middle would land on whatever row is drawn there.
      if (c.type === "GuiGridView" || c.type === "GuiTree") throw new ActionError(`${c.sid} is ${aTypeName(c.type)}: use ${verbFor(c.type, c.sid)}.`);
      // A tab (or a strip's tab, tabOfStrip) is selected: its lost click is made again, as select does.
      if (c.type === "GuiTab") return run(session, { ...a, do: "select" });
      if (c.type === "GuiButton") await clickForRoundtrip(session, c.sid, true, true);
      // A line of a classic list sends its click late (a hotspot runs on it): waited for, so the answer says what SAP got.
      else if (c.type.startsWith("ABAPLIST") && c.type !== "ABAPLISTCHECKBOX") await clickListLine(session, () => loc.click());
      else await session.roundtrip(() => loc.click(), 1200);
      return `pressed ${c.sid}`;
    case "focus":
      await loc.focus();
      return `focus ${c.sid}`;
    case "dblclick": {
      if (c.type === "GuiStatusBar") return messageHelp(session, c.sid);
      const inPopup = windowOf(c.sid) > 0;
      if (!inPopup || !c.type.startsWith("ABAPLIST")) {
        await session.roundtrip(() => loc.dblclick(), 1200);
        return `double-clicked ${c.sid}`;
      }
      // A line of a list in a popup. Its click reaches SAP late (clickListLine), and the first one can do
      // no more than give the line the cursor: SAP answers, and the popup stays as it was (measured on
      // "Partner selection" of VA01: the line that has the cursor when the popup opens). So the popup is
      // compared with what it showed before, and when nothing in it changed the double-click is made once more.
      const n = windowOf(c.sid);
      const before = windowBlock(await freshView(session), n);
      await clickListLine(session, () => loc.dblclick());
      if (!(await stillThere(session, c.sid)) || windowBlock(await look(session), n) !== before) return `double-clicked ${c.sid}`;
      await clickListLine(session, () => marked(session).dblclick());
      return `double-clicked ${c.sid} (twice: the first double-click only gave the list the cursor)`;
    }
    case "f4":
      if (!FIELD_TYPES.has(c.type) && c.type !== "GuiComboBox" && !isListInput(c)) throw new ActionError(`${c.sid} is ${aTypeName(c.type)}: value help works on fields.`);
      await loc.focus();
      {
        const top = await session.evaluate(topWindowOpen).catch(() => 0);
        const said = await session.evaluate(statusText).catch(() => "");
        await session.roundtrip(() => session.pressKey("F4"));
        if (session.started) await valueHelpDrawn(session, top, said);
      }
      return `value help on ${c.sid}`;
    case "check": {
      // A read-only cell of a table control ticked as if it had a box (MM02's "Select View(s)", 0.8.3 release check: 4 failed
      // calls): its row is selected, as a click on it does (below); unticking it unselects the row.
      const tcell = c.type !== "GuiCheckBox" && c.type !== "GuiRadioButton" && c.type !== "ABAPLISTCHECKBOX" && isTableCell(c.sid) ? cellIn(c.sid) : null;
      if (tcell?.[1] && takesNoInput(c)) {
        const at = tableAt(await freshView(session), tcell[1]);
        if (at) return `${await run(session, { do: "select", id: tcell[1], row: at.first + Number(tcell[2]), ...(wantsOn(a.value) ? {} : { value: false }) })} (the row of ${lastSegment(c.sid)}, which is no checkbox)`;
      }
      if (c.type !== "GuiCheckBox" && c.type !== "GuiRadioButton" && c.type !== "ABAPLISTCHECKBOX")
        throw new ActionError(`${c.sid} is ${aTypeName(c.type)}, not a checkbox: ${verbFor(c.type, c.sid) ? `use ${verbFor(c.type, c.sid)}` : 'use "press" for a button, "select" for a tab, {"do":"select","id":<table>,"row":N} for a row'}.`);
      const on = wantsOn(a.value);
      if (c.type === "ABAPLISTCHECKBOX") {
        // A box SAP only shows that already reads as asked is no failure (SM37's status boxes).
        if (c.checked === on) return `${c.sid} was already ${on ? "checked" : "unchecked"}: nothing changed`;
        if (c.readonly)
          throw new ActionError(`${c.sid} is read-only: SAP only shows it (${c.checked ? "checked" : "unchecked"}) and sets it from the screen this list was made from. To change it, go back (F3) and change it there.`);
        return checkListBox(session, c, loc, on);
      }
      if (c.readonly) throw new ActionError(await closedText(session, `${c.sid} cannot be changed here: it is greyed out (read-only). It stays ${c.checked ? "checked" : "unchecked"}.`));
      if (c.type === "GuiRadioButton" && !on) throw new ActionError(`${c.sid} is a radio button: it is turned off by selecting another one of its group.`);
      if (c.checked === on) return `${c.sid} was already ${on ? "checked" : "unchecked"}: nothing changed`;
      await session.roundtrip(() => loc.click(), 800);
      // A click that was lost (see clickForRoundtrip) left the box as it was: made once more, by the box's own state.
      if ((await checkedNow(session, c.sid)) === !on) {
        await session.closeSuggestions();
        await session.roundtrip(() => marked(session).click(), 800);
      }
      const after = await checkedNow(session, c.sid);
      if (after === !on) throw new ActionError(`${c.sid} is still ${after ? "checked" : "unchecked"}: SAP did not take the change (it may set this box itself). Look at the screen.`);
      return `${c.sid} ${on ? "checked" : "unchecked"}`;
    }
    case "combo": {
      if (c.type === "GuiSearchHelpPage") return chooseSearchHelp(session, c.sid, a.key ?? a.value);
      if (c.type !== "GuiComboBox") throw new ActionError(`${c.sid} is ${aTypeName(c.type)}, not a dropdown.`);
      if (a.key === undefined && a.value === undefined) {
        // No key: the entries, and nothing is chosen.
        const entries = await entriesOf(session, c.sid);
        return entries.length ? `${c.sid} has ${entries.length} entries: ${entries.map((e) => `${e.key}:${e.text}`).join(", ")}` : `${c.sid} has no entries`;
      }
      if (c.readonly) throw new ActionError(await closedText(session, `${c.sid} is read-only: its entry cannot be changed here.`));
      // The entry meant, exactly: a key that is not one is refused, never matched to a part of a text.
      const entries = await entriesOf(session, c.sid).catch(() => []);
      // Entries that could not be read: chooseEntry opens the list itself and says so when it does not open.
      if (!entries.length) return chooseEntry(session, c, loc, a.key ?? a.value);
      const entry = entryFor(c.sid, entries, a.key ?? a.value);
      if (typeof entry === "string") throw new ActionError(entry);
      const done = await chooseEntry(session, c, loc, entry.blank ? "" : clean(entry.key) || entry.text);
      if (entry.blank)
        // The view names the entry SAP drew last until SAP gets the blank one: said, so that the old key is not read as a failure.
        return `${done.replace(/ = *$/, " = (blank entry)")} (the field is cleared in the page; SAP gets it with the next Enter. Until then the view may still name the entry it had: press Enter, then look.)`;
      const shows = done.toLowerCase();
      if (!shows.includes(clean(entry.key).toLowerCase()) && !shows.includes(clean(entry.text).toLowerCase())) throw new ActionError(`${c.sid}: "${clean(entry.key)}:${clean(entry.text)}" was asked for, but ${done}. Look at the screen.`);
      return done;
    }
    default:
      // "click" as SAP GUI's scripting says it, on a control whose one click is clear: a tab or a radio button is
      // selected, a button pressed (bench 2026-12-05: 8 of 37 Web GUI tasks lost a turn to this refusal). The guard
      // judged the click as it judges a press or a select of that control.
      if (a.do === "click" && (c.type === "GuiTab" || c.type === "GuiRadioButton")) return run(session, { ...a, do: "select" });
      if (a.do === "click" && c.type === "GuiButton") return run(session, { ...a, do: "press" });
      // A cell of a table control that takes no input: its row is selected, as the agent meant on a list of
      // views or entries (MM02 "Select View(s)", bench 2026-12-06). The answer says it was the row.
      const cell = isTableCell(c.sid) ? cellIn(c.sid) : null;
      if (a.do === "click" && cell?.[1] && takesNoInput(c)) {
        const at = tableAt(await freshView(session), cell[1]);
        if (at) return `${await run(session, { do: "select", id: cell[1], row: at.first + Number(cell[2]) })} (the click on its cell ${c.sid})`;
      }
      // Web GUI takes "press" for a button (docs/reference/actions.md); "click" only on an HTML viewer's element.
      throw new ActionError(a.do === "click" ? `Web GUI does not take "click" on ${String(a.id ?? "this control")}: ${verbFor(c.type, c.sid) ? `use ${verbFor(c.type, c.sid)}` : 'use "press" for a button, "select" for a tab, a radio button or a menu entry'}.` : `unknown action ${a.do}`);
  }
}

/**
 * Ticks or unticks a checkbox of a classic list. A click can be lost in a
 * tab Chrome draws slowly (see clickForRoundtrip): a second one is made,
 * but only while the box looks as it did. A box that changed took the
 * click, and one more would undo it ("changed": the box's images, aria or
 * input state, not the item's cursor or focus classes). A box whose image
 * changed to a look this server does not read is said as such. On S/4HANA
 * 2025 a click ticks the box in the page through its span's class only
 * (aria-checked stays as SAP drew it): read as ticked since SAP-186, where
 * the second click had taken the tick back (SE16's field selection, lab
 * 2026-12-18). SAP gets the tick with the next roundtrip: after a scroll
 * away and back, it drew the box with aria-checked "true" (lab, same day).
 */
async function checkListBox(session: WebGuiSession, c: MarkedControl, loc: Locator, on: boolean): Promise<string> {
  const tries: (() => Promise<unknown>)[] = [
    () => session.roundtrip(() => loc.click(), 800),
    async () => {
      await session.closeSuggestions();
      await session.roundtrip(() => marked(session).click(), 800);
    },
  ];
  const state = on ? "checked" : "unchecked";
  for (const click of tries) {
    await click();
    const now = await markExactly(session, c.sid);
    if (!now) return `${c.sid} clicked; the list was drawn again and the box is gone. Look at the screen.`;
    if (now.checked === on) return `${c.sid} ${state}`;
    if (now.face !== c.face)
      return `${c.sid} clicked once: its box image changed, but this server does not read the new look as ${state}. Look at the screen before going on.${await listLineWay(session, c.sid, "If the line is not taken")}`;
  }
  throw new ActionError(`${c.sid} cannot be ${on ? "ticked" : "unticked"} here: Web GUI took neither of 2 clicks on it.${(await listLineWay(session, c.sid)) || " Look at the screen."}`);
}

/**
 * The way to a line of a classic list without its checkbox: a double-click
 * on the line's first text right of the box, which SAP takes as Choose (F2).
 * Seen to work on a list in the main window (SE16's result list) only: ""
 * for a list in a popup (SE16's field selection: unverified), and when the
 * line shows no text.
 */
async function listLineWay(session: WebGuiSession, sid: string, lead = "To choose the line"): Promise<string> {
  const m = /^(wnd\[0\]\/usr)\/chk\[(\d+),(\d+)\]$/.exec(sid);
  if (!m) return "";
  const [, usr, col, row] = m;
  const cells: [number, string][] = [];
  for (const line of (await freshView(session).catch(() => "")).split("\n")) {
    const at = line.indexOf("/lbl[");
    if (at < 0 || line.slice(0, at) !== usr || !line.includes("  label  ")) continue;
    const cell = /^\/lbl\[(\d+),(\d+)\]  label  \S/.exec(line.slice(at));
    if (cell && cell[2] === row) cells.push([Number(cell[1]), `${usr}/lbl[${cell[1]},${row}]`]);
  }
  cells.sort((x, y) => x[0] - y[0]);
  const text = cells.find(([x]) => x > Number(col)) ?? cells[0];
  return text ? ` ${lead}, double-click its text: {"do":"dblclick","id":"${text[1]}"} (SAP takes it as Choose, F2).` : "";
}

/**
 * The refusal for a control that takes no input, with the reason when it is
 * a message: SAP closes the fields of a screen while its status bar shows a
 * warning or an error, and the agent must know that Enter (or a correction) opens them.
 */
async function closedText(session: WebGuiSession, refusal: string): Promise<string> {
  const why = closedByMessage(await freshView(session).catch(() => ""));
  return why ? `${refusal.replace(/\.$/, "")} now: ${why}` : refusal;
}

/**
 * The long text of the status bar's message: one click on the message, as a
 * person does it (locate has marked the message's text). SAP answers with a
 * window that holds the text (the Performance Assistant).
 */
async function messageHelp(session: WebGuiSession, sid: string): Promise<string> {
  if (!/^(wnd\[0\]\/)?sbar {2}status {2}/m.test(await freshView(session))) throw new ActionError("The status bar shows no message now: there is no long text to open.");
  const before = session.posts;
  await session.roundtrip(() => marked(session).click(), 1500);
  if (session.posts === before)
    throw new ActionError(`Web GUI did not send the click on the message of ${sid}, so its long text did not open (it holds back the click for some texts). The message itself is on the status line of the view.`);
  return `clicked the message of ${sid}: SAP shows its long text when it has one (a window with the text; close it to go on)`;
}

/** The refusal for a button, a tab or a menu entry SAP shows greyed out: a click would only wait for it and time out. */
const greyedOut = (what: string): string =>
  `${what} is greyed out: SAP does not offer it on this screen now (in this mode, or for this data), so nothing was clicked. Look at the screen for the function that is offered, or for what has to be chosen first.`;

/** How long a menu entry may take to be drawn after its menu was opened. */
const MENU_ROW_MS = 3000;

/**
 * Chooses an entry of the menu bar by its path (menu[2]/menu[1]/menu[10]):
 * opens the menu behind the Menu button and each level, as a person does.
 * What is already open stays open: the Menu button is a toggle, and a click
 * on it with the menu open would close the menu (so the entry the agent has
 * just read in the open menu could not be chosen). An entry that has a
 * submenu opens it, and the answer says so.
 */
async function chooseMenu(session: WebGuiSession, id: string): Promise<string> {
  const f = session.frame;
  const full = menuSid(id) ?? id;
  const parts = full.split("/").slice(2);
  const sids = parts.map((_, i) => `wnd[0]/mbar/${parts.slice(0, i + 1).join("/")}`);
  const isOpen = async (sid: string) => !!(await session.evaluate(menuRowOpen, sid).catch(() => ""));
  // An entry the menu bar does not have is said at once (the templates behind the Menu button list every entry).
  const known = await session.evaluate(extractMenus).catch(() => []);
  if (known.length && !known.some((m) => m.sid === full) && !(await isOpen(full)))
    throw new ActionError(`No menu entry "${id}" on this screen. {"id":"mbar"} with sap_look lists every entry of the menu bar with its path.`);
  // An entry SAP greys out (or one below a greyed-out menu) takes no click: said at once, and the menu is not opened.
  const grey = known.find((m) => m.disabled && (m.sid === full || full.startsWith(`${m.sid}/`)));
  if (grey) throw new ActionError(greyedOut(`menu entry ${grey.sid} "${grey.text}"`));
  const before = session.posts;
  if (!(await isOpen(sids[0] as string))) await f.locator("#cua2sapmenu_btn").click({ timeout: 5000 });
  for (let i = 0; i < sids.length; i++) {
    const sid = sids[i] as string;
    const last = i === sids.length - 1;
    // This level's submenu is open already: a click on its entry could close it again.
    if (!last && (await isOpen(sids[i + 1] as string))) continue;
    // A submenu is drawn a moment after its parent is clicked.
    const t0 = Date.now();
    while (!(await isOpen(sid)) && Date.now() - t0 < MENU_ROW_MS) await session.page.waitForTimeout(session.uiWait(50));
    if (!(await isOpen(sid))) {
      await session.pressKey("Escape").catch(() => {});
      throw new ActionError(`Menu entry ${sid} did not appear when its menu was opened (it may be hidden on this screen). Nothing was chosen. {"id":"mbar"} with sap_look lists the entries.`);
    }
    const row = f.locator(cssId(sid, "tr")).filter({ visible: true }).first();
    // Greyed out, and only the drawn menu says so: nothing is clicked, and the menu is closed again (left open it covers the screen).
    const dead = await session.answer(row.evaluate((tr) => tr.getAttribute("aria-disabled") === "true" || /\burMnuRowDsbl\b/.test(tr.className))).catch(() => false);
    const failed = dead ? new ActionError(greyedOut(`menu entry ${sid}`)) : await row.click({ timeout: MENU_ROW_MS }).then(() => undefined, (e: unknown) => e);
    if (failed) {
      // A request that left meanwhile may be the row's (a page that took the click late): nothing more is pressed then.
      if (session.posts === before) {
        for (let k = 0; k < 3 && (await session.evaluate(openOverlay).catch(() => "")); k++) await session.pressKey("Escape").catch(() => {});
        if (await session.evaluate(openOverlay).catch(() => "")) await f.locator("#cua2sapmenu_btn").click({ timeout: 3000 }).catch(() => {});
      }
      throw failed instanceof ActionError ? failed : new ActionError(`Menu entry ${sid} could not be clicked (${(failed instanceof Error ? failed.message : String(failed)).split("\n")[0]}). Nothing was chosen, and the menu was closed again. {"id":"mbar"} with sap_look lists the entries.`);
    }
    if (!last) await session.page.waitForTimeout(session.uiWait(100));
  }
  // An entry with a submenu sends SAP nothing, and its entries show within a moment: then there is no request
  // to wait for (on S/4HANA 2025 that wait lasted its 5 s). Any other entry sends its request at once.
  let submenu = false;
  for (let k = 0; k < 8 && session.posts === before && !submenu; k++) {
    submenu = await session.evaluate(submenuOpen, full).catch(() => false);
    if (!submenu) await session.page.waitForTimeout(session.uiWait(100));
  }
  await session.waitRoundtrip(submenu ? 300 : SURE_START_MS, before);
  // An entry with a submenu only opens it: its entries are in the view now, each with its path.
  if (session.posts === before && (await isOpen(full)) && (await session.evaluate(submenuOpen, full).catch(() => false)))
    return `menu ${full} opened: its entries are in the view, choose one by its id (the menu stays open until then or Escape; ${NOTHING_TO_SAP}`;
  return `menu ${full}`;
}

/** Clicks the x in the title of the popup in front and waits for the round trip; false when it has none. */
async function closeWindow(session: WebGuiSession): Promise<boolean> {
  if (!(await session.evaluate(markWindowClose).catch(unlessFrozen(false)))) return false;
  await session.roundtrip(() => session.frame.locator("[data-sap-act='close']").first().click({ timeout: 3000 }), SURE_START_MS);
  return true;
}

/**
 * The search helps of a field's value help: without a key they are listed;
 * with one (its letter, or its name or a part only one has) that search help is
 * chosen from the menu behind the button at the right of the tab's title.
 */
async function chooseSearchHelp(session: WebGuiSession, sid: string, wanted: unknown): Promise<string> {
  const helps = await evalLs(session, searchHelps, sid);
  if (typeof helps === "string") throw new ActionError(helps);
  const listed = helps.entries.map((e) => `${e.key}:${e.text.replace(/^\S{1,3}: /, "")}`).join(", ");
  if (wanted === undefined) return `${sid} has ${helps.entries.length} search helps: ${listed}`;
  // By its name with its letter ("M: Material by description") or without.
  const { hits, several } = matchNamed(helps.entries.map((e) => ({ key: e.key, texts: [e.text.replace(/^\S{1,3}: /, ""), e.text] })), String(wanted));
  if (several) throw new ActionError(`"${clean(String(wanted))}" fits several search helps of ${sid}: ${several}. Give the letter of the one meant.`);
  const hit = helps.entries[hits[0] ?? -1];
  if (!hit) throw new ActionError(`no search help "${clean(String(wanted))}" in ${sid}: ${listed}`);
  if (hit.selected) return `${sid} already shows "${hit.text}": nothing changed`;
  // The menu opens a moment after the click (300 ms was not always enough, measured on ECC): its row is waited
  // for (0.6 s, then 1.5 s), and the button is clicked once more when the first click opened nothing. A first
  // click that was only late makes the second one close the menu again (the button is a toggle): the row was
  // seen open and is gone when it is clicked (measured: 1 choice of 14). Then the menu is opened again.
  const row = `${hit.dom}-menuItem`;
  const rowOpen = async () => !!(await session.evaluate(menuRowOpen, row).catch(() => ""));
  let chosen = false;
  for (let round = 0; round < 3 && !chosen; round++) {
    let open = await rowOpen();
    for (let attempt = 0; attempt < 2 && !open; attempt++) {
      await session.frame.locator(cssId(helps.opener)).first().click({ timeout: 3000 });
      // The first click is often lost right after the popup was drawn again (measured: about every second time).
      for (let i = 0; i < (attempt === 0 ? 6 : 15) && !open; i++) {
        await session.page.waitForTimeout(100);
        open = await rowOpen();
      }
    }
    if (!open) break;
    // Still open a moment later: a menu that a late click is closing is not clicked into.
    await session.page.waitForTimeout(150);
    if (!(await rowOpen())) continue;
    chosen = await clickMenuRow(session, row).catch((e: unknown) => {
      if (e instanceof MenuGone) return false;
      throw e;
    });
  }
  if (!chosen) {
    if (await session.evaluate(openOverlay).catch(() => "")) await session.pressKey("Escape");
    throw new ActionError(`the menu of search helps of ${sid} did not open, so nothing was chosen. Look at the screen.`);
  }
  return `chose search help "${hit.text}"`;
}

/** "col" given: a string or a number that is not "". */
const hasCol = (a: Action): boolean => a.col !== undefined && a.col !== null && String(a.col) !== "";

/**
 * A table cell that takes no input: read-only, or a text that is no field (MM02's Select View(s) draws its views as
 * labels, whose readonly says nothing: bench M5, 6 failed calls). A dropdown, a button and a box take a choice, a
 * click or a tick: a click on MIRO's final-invoice box is refused with "check", not taken as its row.
 */
const TAKES_INPUT = new Set(["GuiComboBox", "GuiButton", "GuiCheckBox", "GuiRadioButton", "ABAPLISTCHECKBOX"]);
const takesNoInput = (c: MarkedControl): boolean => c.readonly || !(FIELD_TYPES.has(c.type) || TAKES_INPUT.has(c.type));

/**
 * A table control's cell named by its own id with a "row" (lists.ts cellRowIn, #236): the cell itself when "row" is
 * its own row; else the table is scrolled to that row and the same column's cell there is acted on, which must be
 * of the field and the kind the id named (the guard judged that kind). Undefined for any other action.
 */
async function cellRowAction(session: WebGuiSession, a: Action): Promise<string | undefined> {
  const id = String(a.id ?? "");
  if (a.row === undefined || a.row === null || !isTableCell(id) || a.node !== undefined || !CELL_ROW_VERBS.test(a.do)) return undefined;
  const placed = cellRowIn(await freshView(session), id, a);
  if (!placed) return undefined;
  const { row: _r, col: _c, ...rest } = a;
  // The cell cut off at the table's edge is moved into view, as for a cell id without a row (SAP-202).
  if ("same" in placed) {
    const moved = await cellIntoView(session, id);
    return appendNote(await run(session, { ...rest, id }), moved);
  }
  const at = await tableScreenRow(session, placed.table, placed.row);
  const { cell, view, sideways } = await tableCellScrolled(session, at.view, placed.table, at.vrow, placed.col, placed.row);
  if (kindIn(view, cell) !== placed.kind || !lastSegment(cell).startsWith(`${placed.field}[`))
    throw new ActionError(`row ${placed.row} of ${placed.table} has ${cell} (${kindIn(view, cell) || "unknown"}) in column ${placed.col}, another kind of cell than the id named${at.scrolled}. Nothing was done to it: look at the table and use the cell id the view shows.`);
  let done: string;
  let whole: string;
  try {
    whole = await cellIntoView(session, cell);
    done = await run(session, { ...rest, id: cell });
  } catch (e) {
    // A refusal after the scroll says so: the agent's cell ids now name other rows.
    throw cellRowFailed(e, placed.row, placed.table, placed.at, at.scrolled);
  }
  return `${done}${cellRowNote(placed.row, placed.table, placed.at, at.scrolled)}${sideways || whole}`;
}

/**
 * An action on a cell of a table control or a line of a classic list,
 * named by the control, "row" (as the view numbers it: in the whole table
 * or list) and "col": the row is scrolled into view when it is not on the
 * screen, and the action goes to the cell's own id. Undefined when the
 * action is not one of these (a row selection is selectRow's).
 */
async function rowCellAction(session: WebGuiSession, a: Action): Promise<string | undefined> {
  const id = String(a.id ?? "");
  if (a.row === undefined || a.row === null || !id || a.node !== undefined || !/^(set|combo|check|focus|f4|dblclick|grid|select|press|click)$/.test(a.do)) return undefined;
  const kind = kindIn(await freshView(session), id);
  // "row" on a control that has no rows was dropped without a word (live: focus id usr row 6 on a document
  // screen answered "focus wnd[0]/usr"): the agent took the cursor for being on that line.
  if (kind !== "table" && kind !== "list" && kind !== "grid" && kind !== "tree" && (a.do === "focus" || /(^|\/)usr$/.test(id)))
    throw new ActionError(`${id} is ${kind ? `a ${kind}` : "no list"} on this screen: "row" and "col" take effect only on a list, table or grid. Nothing was done; look at the screen for the control that holds the rows.`);
  if (kind !== "table" && kind !== "list") return undefined;
  const row = Number(a.row);
  const how = a.how ?? "double";
  const { row: _r, col: _c, how: _h, ...rest } = a;
  if (kind === "table") {
    // A row selection: by the row selector (selectRow translates the row).
    // A dropdown is a cell's: without a column the answer asks for one (a table has no choice of its own).
    const cellWork = a.do === "set" || a.do === "combo" || a.do === "f4" || a.do === "focus" || ((a.do === "check" || a.do === "dblclick") && hasCol(a)) || (a.do === "grid" && how !== "select");
    if (!cellWork) return undefined;
    if (!hasCol(a)) throw new ActionError(`${id} is a table control: "${a.do}" on one of its cells needs "row" (as the view numbers it) and "col" (column number, title or field name), or the cell's own id from the view, e.g. ${id}/ctxt<FIELD>[col,<row on screen>].`);
    const at = await tableScreenRow(session, id, row);
    const { cell, sideways } = await tableCellScrolled(session, at.view, id, at.vrow, a.col, row);
    // A cell still cut off at the table's edge (the scroll moves by pages of pixels): moved to show it whole (SAP-202).
    const whole = await cellIntoView(session, cell);
    const doing = a.do === "grid" ? (how === "cell" ? "focus" : "dblclick") : a.do;
    const done = await run(session, { ...rest, do: doing, id: cell });
    return `${done} (row ${row}, column ${String(a.col)} of ${id})${at.scrolled}${sideways || whole}`;
  }
  // A classic list: its lines by number; "col" is a position in braces, else the line's first text. A click or a press
  // on a line is a click on its cell, as "select" (SM37, field test 2026-12-16: "click" on usr with row and col).
  if (!/^(dblclick|focus|check|select|grid|press|click)$/.test(a.do)) return undefined;
  let view = await freshView(session);
  let r = listScreenRow(view, id, row);
  let scrolled = "";
  if (r === undefined) {
    const sc = await scrollTo(session, id, row);
    view = await look(session);
    r = listScreenRow(view, id, row);
    if (typeof sc !== "string") scrolled = ` (scrolled to it)`;
    if (r === undefined) throw new ActionError(`row ${row} of the list ${id} could not be scrolled onto the screen. sap_look with "id":"${id}" and "rows" reads lines anywhere in the list.`);
  }
  const checkbox = a.do === "check";
  const cell = listCellId(view, id, r, a.col, checkbox);
  if (!cell) throw new ActionError(`row ${row} of the list ${id} has ${checkbox ? "no checkbox" : hasCol(a) ? `no cell at column ${String(a.col)}` : "no cell"} on the screen (a blank line?). Look at the list: "col" is the number in braces after a value.`);
  // "select" clicks the line's cell, as a person puts the cursor on a line: SAP takes the cursor from the
  // click, not from the page's focus (S/4 ME2L: select by focus, then F2, stayed on the list, live 2026-11-23).
  const clicks = a.do === "select" || a.do === "press" || a.do === "click";
  const doing = a.do === "check" ? "check" : clicks ? "press" : a.do === "focus" || (a.do === "grid" && how === "cell") ? "focus" : "dblclick";
  const done = await run(session, { ...rest, do: doing, id: cell });
  if (clicks) return `${done.replace(/^pressed /, "cursor on ")} (row ${row} of the list: Choose (F2) and the list's functions act on this line)${scrolled}`;
  return `${done} (row ${row} of the list)${scrolled}`;
}

/** " (<id>)" for a column just marked by its number, so that the answer says which one it was; "" for any other name. */
async function numberedColumn(session: WebGuiSession, col: Action["col"]): Promise<string> {
  if (!/^\s*\d+\s*$/.test(String(col ?? ""))) return "";
  const id = await evalLs(session, markedColumn, undefined).catch(() => "");
  return id && id !== String(col) ? ` (${id})` : "";
}

/**
 * Types a value into a cell of a grid: the cell is found as the "grid"
 * action finds it (scrolled to when it is not drawn) and must hold an input
 * that takes one. A grid sends what was typed with the next Enter or button.
 */
async function setCell(session: WebGuiSession, a: Action): Promise<string> {
  const f = session.frame;
  const id = String(a.id);
  const row = Number(a.row);
  const target = { sid: id, row, node: undefined, col: gridColumnId(await freshView(session), id, a.col) as Action["col"] };
  let r = await evalLs(session, markRow, target);
  let scrolled = "";
  if (notOnScreen(r)) {
    const here = await session.evaluate(scrollControl, { sid: id, to: "here" }).catch(() => "");
    if (typeof here !== "string" && row >= here.total) throw new ActionError(`row ${row}: the list has ${here.total} rows (0 to ${here.total - 1}).`);
    ({ r, scrolled } = await markScrolled(session, id, row, markRow, target, r));
  }
  if (r !== "ok") throw new ActionError(r);
  const cell = f.locator("[data-sap-act='cell']").first();
  const input = cell.locator("input:not([type=hidden]),textarea").first();
  const where = `row ${row} column ${a.col}${await numberedColumn(session, a.col)} of ${id}`;
  const probe = () =>
    session
      .answer(
        input.evaluate((e) => {
          const i = e as HTMLInputElement;
          const frame = e.closest(".lsField")?.className ?? "";
          return { type: i.type, locked: i.readOnly || i.disabled || /lsField--(readonly|disabled)\b/.test(typeof frame === "string" ? frame : "") };
        }, undefined, { timeout: 1000 }),
      )
      .catch(() => undefined);
  let state = await probe();
  // A cell SAP marks for input ({2:'EDIT'...}) that draws no input yet: S/4 Web GUI opens a cell's editor on a click
  // only (ME51N items, bench 2026-12-09: 37 sets refused "shows a value only", each a turn; a click on the cell first
  // took every one). Clicked once, as a person would, then typed into.
  // A checkbox or radio cell is never clicked here: a click would toggle it (page/look.ts open() has the same rule).
  const opens = (td: Element) =>
    /^\{2:'EDIT'/.test(td.getAttribute("data-ls") ?? "") &&
    !td.querySelector("[ct^='C_'],[ct^='R_'],[class*='lsCheckBox'],[class*='lsRadioButton'],input[type=checkbox],input[type=radio]");
  if (!state && (await session.answer(cell.evaluate(opens)).catch(() => false))) {
    await cell.scrollIntoViewIfNeeded().catch(() => {});
    const sent0 = session.allPosts;
    await session.roundtrip(() => cell.click({ timeout: 5000 }).catch(unlessSent(session, sent0, () => cell.dispatchEvent("click"))), 1200);
    if ((await evalLs(session, markRow, target)) === "ok") state = await probe();
  }
  if (!state) throw new ActionError(`${where} does not take input: it shows a value only. The grid's line names the columns whose cells take input, if it has any.`);
  if (state.type === "password") throw new ActionError(`${where} is a password field: this server never types a password. Type it yourself.`);
  if (state.type === "checkbox" || state.type === "radio") throw new ActionError(`${where} is a checkbox: {"do":"grid","id":"${id}","row":${row},"col":"${a.col}","how":"select"} clicks it.`);
  if (state.locked) throw new ActionError(`${where} is read-only`);
  await cell.scrollIntoViewIfNeeded().catch(() => {});
  const said = await typeInto(session, input, String(a.value ?? ""), false, true);
  const notation = notationNote(String(a.value ?? ""), await freshView(session).catch(() => ""));
  return `set ${where}${said}${scrolled}${notation ? ` (${notation})` : ""}`;
}

/**
 * The refusal of a click on an HTML viewer itself: it would land on whatever the viewer's page shows in its
 * middle, a button or a link ("Approve", "Log off"), which the guard has not judged (assess.ts rates it a commit).
 */
export const viewerClick = (sid: string, doing: string): string =>
  `${sid} is an HTML viewer: "${doing}" on it would click whatever its page shows in the middle. Press one of its elements by its html[n] id, as sap_look lists them.`;

/** Why an action may not run on this element of an HTML viewer, or undefined when it may. */
export function htmlRefusal(doing: string, tag: string, inputType: string, id: string): string | undefined {
  const button = tag === "BUTTON" || tag === "A" || (tag === "INPUT" && /^(button|submit|image|reset)$/.test(inputType));
  // Value help is SAP's, on a field of the screen: the viewer's page has none, and nothing there is clicked for it.
  if (doing === "f4") return `${id} is in an HTML viewer, which has no value help: f4 works on fields of the SAP screen. Use "set" to type into it, "press" for a button or a link.`;
  if (doing === "set") {
    if (inputType === "password") return `${id} is a password field: this server never types a password. Type it yourself.`;
    if (button || (tag === "INPUT" && /^(checkbox|radio|file)$/.test(inputType))) return `${id} is not a field: "set" types into fields only. Use "press" for a button or a link.`;
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return `${id} is not a field: "set" types into fields only.`;
  }
  if (doing === "combo" && tag !== "SELECT") return `${id} is not a dropdown.`;
  if (doing === "check" && !(tag === "INPUT" && /^(checkbox|radio)$/.test(inputType))) return `${id} is not a checkbox.`;
  return undefined;
}

/** Actions on controls of an HTML viewer (html[n] from the view). */
async function actHtml(session: WebGuiSession, a: Action): Promise<string> {
  const id = String(a.id);
  const n = /html\[(\d+)\]$/.exec(id)?.[1];
  const viewers = await viewerFrames(session);
  // Only the viewer the id names.
  const v = viewers.find((x) => id.startsWith(`${x.sid}/`));
  if (!v || !n) throw new ActionError(`no HTML viewer control ${id} on this screen: take its id from sap_look`);
  const { frames } = await readViewer(session, v.frame); // numbers the controls as the view did
  const hit = frames.find((x) => Number(n) >= x.from && Number(n) <= x.to);
  if (!hit) throw new ActionError(`no HTML viewer control ${id}`);
  const loc = hit.frame.locator(`[data-sap-html="${n}"]`);
  const { tag, type } = await session.answer(loc.evaluate((e) => ({ tag: e.tagName, type: e.tagName === "INPUT" ? (e as HTMLInputElement).type || "text" : "" })), hit.frame);
  const refusal = htmlRefusal(a.do, tag, type, id);
  if (refusal) throw new ActionError(refusal);
  if (a.do === "combo" && a.key === undefined && a.value === undefined) {
    // No key: the entries, and nothing is chosen (the guard rates it a read), as for a dropdown of the SAP screen.
    const entries = await session.answer(loc.evaluate((e) => Array.from((e as HTMLSelectElement).options).map((o) => `${o.value}:${o.text.replace(/\s+/g, " ").trim()}`)), hit.frame);
    return entries.length ? `${id} has ${entries.length} entries: ${entries.join(", ")}` : `${id} has no entries`;
  }
  const before = session.posts;
  if (a.do === "combo" || (a.do === "set" && tag === "SELECT")) {
    const want = String(a.key ?? a.value ?? "");
    const r = await loc.selectOption(want).catch(async (e: unknown) => {
      // By its text only when the first try sent nothing and the page answers (an option given to a page that holds its
      // script is chosen when it answers again).
      if (session.allPosts > before || (await session.roundtripPending())) throw e;
      return loc.selectOption({ label: want });
    });
    await session.waitRoundtrip(1500, before, LEAVE_MS);
    return `selected ${r.join(",")} in ${id}`;
  }
  // The focus only: a click would press the button or follow the link (the guard rates focus as a read).
  if (a.do === "focus") {
    await loc.focus();
    return `focus ${id}`;
  }
  if (a.do === "set") await loc.fill(String(a.value ?? ""));
  else if (a.do === "dblclick") await loc.dblclick();
  else if (a.do === "check")
    await loc.setChecked(wantsOn(a.value));
  else if (a.do === "press" || a.do === "click" || a.do === "select") await loc.click();
  else throw new ActionError(`"${a.do}" does not work on ${id}, an element of an HTML viewer: use "press" for a button or a link, "set" for a field.`);
  // The viewer's frame tells Web GUI by a message: its event reaches the queue a moment after the click.
  await session.waitRoundtrip(1200, before, LEAVE_MS);
  return `${a.do} ${id}`;
}

/** The screen's header line (transaction, program, screen, title): what tells one screen from another. */
function headerOf(view: string): string {
  return view.slice(0, view.indexOf("\n") >>> 0);
}

/** A screen as an answer names it: its transaction, program and screen number, and the main window's title. */
function screenName(view: string): string {
  const head = /^(TRANSACTION \S* {2}PROGRAM \S* {2}SCREEN \S*)/.exec(headerOf(view))?.[1] ?? headerOf(view);
  const title = /^WINDOW wnd\[0\] {2}"(.*)"$/m.exec(view)?.[1];
  return `${head}${title ? ` "${title}"` : ""}`;
}
