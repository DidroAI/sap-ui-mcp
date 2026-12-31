/**
 * The SAP screen reader for Web GUI, in the format of the SAP GUI for Windows
 * reader: one control per line, addressed by its SAP GUI scripting id, with
 * state. The actions on what it reads are in act.ts.
 *
 *   look(session)            the full view (view/compact.ts makes the compact one)
 *   view(session, options)   one control, or rows of it
 *   assess(session, action)  what an action would do on the screen as it is now
 */
import { compact, controlBlock } from "../../view/compact.js";
import { closestIds, isTableCell, lastSegment, menuSid, nearMiss } from "../../core/ids.js";
import { lookCall } from "../../core/reads.js";
import { readRows } from "../../view/rows.js";
import { ActionError, type Action, type Assessment, type LookOptions } from "../../core/types.js";
import { isDebuggerScreen, LOGON_REFUSAL } from "../../guard/words.js";
import { debuggerView, WEBGUI_IN_DEBUGGER } from "./debugger.js";
import { assessAction, lineCells, parseView, popupButton, questionRefusal, toolbarButtonIn, topPopupIn } from "./assess.js";
import { noControlLook } from "./controls.js";
import { controlOfMac } from "./keys.js";
import { cellIntoView, columnsIntoView, columnsTowards, entriesOf, NoScrollbar, UnreadScrollbar, scrollTo, tableAt, tableIntoView, cellIn } from "./lists.js";
import { closedByMessage, statusMessage } from "./popups.js";
import { closestTo, containerRefusal, guardFacts, idLabels, isDropdown, kindIn, look, lookRead, menuLines, readViewer, resolveIn, type ScreenRead, tabOfStrip, VIEWER_TEXT_WHOLE, viewerFrames, viewIds } from "./screen.js";
import { TabFrozen, unlessFrozen, type WebGuiSession } from "./session.js";
import { extractFacts, markControl } from "./page/control.js";
import { menuRowOpen } from "./page/menus.js";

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
    // The top popup a value help (F4) opened: its address search takes Enter as a search (guard/value-help.ts, SAP-208).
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
export function asToolbarButton<A extends Action>(view: string, a: A): A {
  if (a.do !== "toolbar" || a.button === undefined) return a;
  const sid = toolbarButtonIn(view, String(a.id ?? ""), String(a.button));
  return sid ? { ...a, button: sid } : a;
}

/** A screen that cannot be read cannot be ruled safe. */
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
