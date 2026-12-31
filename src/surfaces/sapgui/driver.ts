/**
 * The SAP GUI driver: one session of SAP GUI for Windows, read and driven through SAP GUI scripting.
 *
 * In layers, each a class the next one extends: the session's host, and what is asked of it and sent to it
 * (connection.ts), reading the screen (reader.ts), sending a step and watching it for a stop in the ABAP Debugger
 * (stepper.ts), and here what an action is judged by, and done.
 */
import { closestIds, closestText, lastSegment, nearMiss } from "../../core/ids.js";
import { listTitleRows } from "../../view/rows.js";
import { cellRowFailed, cellRowNote, ONE_LINE_NOTE, oneLine } from "../../guard/action.js";
import { wantsOn } from "../../core/tick.js";
import { type Action, ActionError, type AssessOptions, type Assessment, type Driver, type ObservedStep, type PersonWatcher } from "../../core/types.js";
import { isLogonScreen, LOGON_REFUSAL, screenFunctionCode } from "../../guard/words.js";
import { codeOutcome } from "../../guard/code-outcome.js";
import { ValueHelpTrail } from "../../guard/value-help.js";
import { assess, buttonOfKey, kindRefusal, pressMeant, refusedToolbarPress, screenButtonOfToolbar, stripTab, toolbarButton, toolbarEntry } from "./assess.js";
import type { Risk } from "../../core/types.js";
import type { Control, Screen } from "./facts.js";
import { esc, fullView } from "./format.js";
import { vkeyNumber } from "../../core/sapgui-keys.js";
import { vkeyName } from "../../core/vkeys.js";
import { listAction, type OffRow } from "./list.js";
import { MAX_TIMEOUT_MS } from "./host.js";
import { modalFront, popupName } from "./popup.js";
import { allControls, controlLabels, relativeId, resolve } from "./resolve.js";
import { type CellRow, cellHint, cellParts, cellRow, focusedRow, gridColumn, localKey, nextField, tableCell, tableOfColumn } from "./table.js";
import { blockedText } from "./dropped.js";
import { assessDebugger, debuggerMove, isDebugger } from "./debugger.js";
import { watchSapGui } from "./person.js";
import { SapguiStepper } from "./stepper.js";
import { ACT_MS } from "./reader.js";
import { explain } from "./connection.js";

/**
 * How long one action may take: 180 s, or the action's own "timeout" in
 * seconds (a report started with F8 can run for minutes), up to 600 s.
 */
export function actTimeoutMs(action: Action): number {
  const t = Number(action.timeout);
  if (!Number.isFinite(t) || t <= 0) return ACT_MS;
  return Math.min(Math.round(t * 1000), MAX_TIMEOUT_MS);
}

/** A password field, by its type or by its id ("pwd" prefix; `pwd/NS/FIELD` too). */
const isPassword = (c: Control) => c.type === "GuiPasswordField" || /(^|\/)pwd[^/]*$/.test(c.id) || /^pwd/.test(lastSegment(c.id));

/** A row number of a grid or a table control: a whole number from 0. */
export const isRow = (row: unknown): row is number => Number.isInteger(row) && (row as number) >= 0;

/** Types "set" may write a text into. */
const SET_TYPES = new Set(["GuiTextField", "GuiCTextField"]);

/** The risks of an assessment in order: a judgement again after a scroll may not come out higher (listRowInView). */
const RISK_RANK: Record<Risk, number> = { read: 0, navigate: 1, commit: 2 };

/**
 * An action on a list's row that is not on the screen, judged as that action on a cell of the list: a cursor on it
 * reads, a tick changes input, a double-click is F2 on this screen (assess.ts judge: every cell of a classic list is
 * a label, a checkbox or a field, and none of them is judged by its text). The cell is judged again once it is on
 * the screen (listRowInView).
 */
function offRowJudged(screen: Screen, off: OffRow): Assessment {
  const cell: Control = { id: `${off.area}/${off.doing === "check" ? "chk" : "lbl"}[0,0]`, type: off.doing === "check" ? "GuiCheckBox" : "GuiLabel", name: "", text: "" };
  return assess(screen, { do: off.doing, id: cell.id }, cell);
}

/**
 * SAP GUI refuses a key its window has off ("The virtual key is not enabled": the ALV Details popup has no F12, so
 * Escape fails there, SAP-47). Said with the popup and its buttons, the way out; any other error as it is.
 */
function keyOff(e: unknown, screen: Screen, key: number): unknown {
  if (!(e instanceof ActionError) || !/virtual key is not enabled/i.test(e.message)) return e;
  const name = vkeyName(key);
  const front = modalFront(screen);
  const where = front ? `in ${popupName(screen, front)}` : "on this screen";
  return new ActionError(`SAP GUI refused key ${key}${name ? ` (${name})` : ""}: it is off ${where}, so nothing was sent. Press one of its buttons instead.`);
}

/**
 * Why "check" cannot tick this control, with the call that does what the agent meant (0.8.3 release check: 11 failed
 * calls ticked a table's text cell or the table itself): a cell's own checkbox by its id, or its row by the row selector.
 */
export function notCheckable(screen: Screen, target: Control, action: Action): string {
  const all = screen.windows.flatMap((w) => w.controls);
  const own = cellParts(target.id);
  const table = target.type === "GuiTableControl" ? target : own ? all.find((c) => c.id === own.table && c.type === "GuiTableControl") : undefined;
  const base = `${target.id} is a ${target.type}, not a checkbox`;
  if (!table) return `${base}.`;
  const first = table.firstRow ?? 0;
  let vrow = own?.vrow;
  if (vrow === undefined && isRow(action.row)) vrow = action.row - first;
  if (vrow === undefined) return `${base}: tick a cell of it by the cell's own id from sap_look (chk<FIELD>[col,row]), or select a row: {"do":"select","id":"${lastSegment(table.id)}","row":0}.`;
  if (target === table && action.col !== undefined) {
    try {
      const found = tableCell(screen, table, first + vrow, action.col);
      if ("cell" in found && found.cell.type === "GuiCheckBox") return `${base}: tick the cell by its own id, {"do":"check","id":"${lastSegment(found.cell.id)}"}.`;
    } catch {
      // A column the table does not have: the row's checkboxes below say what there is.
    }
  }
  const boxes = all.filter((c) => c.type === "GuiCheckBox" && cellParts(c.id)?.table === table.id && cellParts(c.id)?.vrow === vrow).map((c) => `{"do":"check","id":"${lastSegment(c.id)}"}${c.label || c.tip ? ` (${(c.label || c.tip || "").replace(/\s+/g, " ").trim()})` : ""}`);
  const select = table.rowSelect ? `select the row, {"do":"select","id":"${lastSegment(table.id)}","row":${first + vrow}}` : "";
  const ways = [...boxes.slice(0, 3), ...(select ? [select] : [])];
  return ways.length ? `${base}: ${ways.join(", or ")}.` : `${base}, and its row has no checkbox${table.rowSelect ? "" : " or row selector"}.`;
}

/**
 * Why a field takes no input. After an error or a warning SAP opens only the
 * fields its message is about (live: FB50 after "Enter valid date" refused
 * the header text, and the agent read "invalid argument" as a wrong value).
 */
export function readOnlyText(id: string, screen: Screen): string {
  const bar = screen.windows.flatMap((w) => w.controls).find((c) => c.type === "GuiStatusbar" && c.text);
  const type = bar?.messageType ?? "";
  if (type === "E" || type === "W")
    return `${id} is read-only now: after the ${type === "E" ? "error" : "warning"} "${esc(bar?.text)}" SAP keeps the other fields closed. ${type === "E" ? "Correct the field the message names, then Enter" : "Enter accepts the warning"}; the fields open again, then set this one.`;
  return `${id} is read-only on this screen: it takes no input here (a display, or a field SAP fills in). Change mode or another screen may have it.`;
}

/**
 * The answer to a column selected in ALV grid `id` ("grid" with "col" and no "row"). SAP GUI's SelectColumn adds the
 * column to those already selected (a header click on Web GUI selects that column alone), and the grid's Total, Sort
 * and Filter take all of them. `selected`: the ids SAP GUI lists as selected after the call (the host reads
 * SelectedColumns back; not an array when SAP GUI does not say). Listed once there is more than the column named,
 * with the call that clears the selection: a Sort after a Total would else take the totalled column too.
 */
function columnSelected(id: string, named: string, col: string, selected: unknown): string {
  const done = `selected column ${named} of ${id}`;
  if (!Array.isArray(selected)) return done;
  const now = selected.map(String);
  // The call ran and the column is not among them: said as that, not as selected.
  if (!now.includes(col)) return `column ${named} of ${id} is not selected: SAP GUI took the call, and lists ${now.length ? `only ${now.join(", ")}` : "no column"} as selected`;
  if (now.length === 1) return done;
  // A space after the id, not a ";": the server cuts an id to its handle up to the next space (batch.ts shortNote).
  return `${done} (selected now: ${now.join(", ")}; {"do":"select","id":"${id}","row":0,"value":false} clears the selection)`;
}

export class SapguiDriver extends SapguiStepper implements Driver {
  /**
   * How an action on a list's row is judged on `screen`: as the action on the cell `listAction` names, or, for a row
   * that is not on the screen, as that action on a cell of the list (a cursor on it reads, a tick changes input, a
   * double-click is F2 on this screen: none of it depends on the line). Undefined when it is no action on a list's row.
   */
  private async listJudged(screen: Screen, action: Action, target: Control | undefined): Promise<Assessment | undefined> {
    const listed = listAction(screen, action, target, target ? this.placeOf(screen, target) : undefined);
    if (!listed) return undefined;
    if ("off" in listed) return offRowJudged(screen, listed.off);
    return assess(screen, listed.action, await this.target(screen, listed.action));
  }

  /**
   * An action on a list's row that needs the list moved or its title rows measured (SAP-253): the row is off the
   * screen, or the list is scrolled and the view numbered its rows with a guess. Measures the title rows where none
   * are known for this list (a page one line on: view/rows.ts listTitleRows), scrolls to the row when it is not on
   * the screen, finds its cell there, judges that cell again and acts on it. The line acted on is the line the view
   * or a read showed under that number: where the guess the view numbered with puts the row on another line than
   * the measure, nothing is acted on and the list goes back where it stood.
   */
  private async listRowInView(screen: Screen, action: Action, target: Control): Promise<string> {
    const id = target.id;
    const row = Number(action.row);
    const bar = target.scroll;
    if (!bar) throw new ActionError(`row ${row} of the list ${id} is not on the screen, and the list does not scroll. Nothing was done.`);
    // What the guard judged: the same judgement on the same screen (act-engine.ts actAsJudged read it right before).
    const before = await this.listJudged(screen, action, target);
    const place = this.placeOf(screen, target);
    const source = this.rowSource(target);
    const standing = () => this.last?.screen.windows.flatMap((w) => w.controls).find((c) => c.id === id)?.scroll?.position;
    const back = async () => {
      if (standing() !== bar.position) await source.scrollTo(bar.position).catch(() => undefined);
    };
    let titles = this.listTitles.get(screen, target);
    if (titles === undefined) {
      titles = await listTitleRows(source).catch(() => undefined);
      if (titles === undefined) {
        await back();
        throw new ActionError(`row ${row} of the list ${id} is not on the screen, and the list's title rows could not be told from its lines (it did not move). Nothing was done; scroll the list to the row ({"do":"scroll","id":"${id}","to":${row}}) and act on the row the view shows.`);
      }
      this.listTitles.set(screen, target, titles);
      // The view numbered with a guess that the measure does not bear out: no number from it is acted on, not even one
      // the two counts give the same line (the agent holds the view's other numbers, and the next view renumbers).
      if (place && !place.measured && place.titles !== titles) {
        await back();
        throw new ActionError(
          `The view numbered the rows of the list ${id} with ${place.titles} title rows; it has ${titles} title rows, so its row numbers were not all right. Nothing was done; look at the list again (its rows are numbered anew), then act.`,
        );
      }
    }
    // SAP's scrollbar counts the lines below the title rows (its page size can be one off: one line of slack).
    const lines = bar.maximum + bar.pageSize;
    if (row >= titles + lines + 1) {
      await back();
      throw new ActionError(`row ${row} is past the end of the list ${id}: its rows are 0 to ${titles + lines - 1}. Nothing was done.`);
    }
    // Where the list stood, if the row is on the screen there; else the row at the top of the page (or as near as the
    // list's end allows). A title row does not scroll.
    const line = row - titles;
    const visibleAt = (first: number) => row < titles || (row - first >= titles && row - first < titles + Math.max(1, bar.pageSize));
    const want = visibleAt(bar.position) ? bar.position : Math.max(0, Math.min(line, bar.maximum));
    if (standing() !== want) await source.scrollTo(want);
    const now = await this.screen();
    const area = now.windows.flatMap((w) => w.controls).find((c) => c.id === id);
    if (!area || now.program !== screen.program || now.screen !== screen.screen)
      throw new ActionError(`The list ${id} is not on the screen any more after the scroll to row ${row}. Nothing else was done; look at the screen.`);
    const first = area.scroll?.position ?? 0;
    const moved = first !== bar.position;
    // The count goes with the screen scrolled to as well: its title area can read otherwise (FBL5N near its end).
    this.listTitles.set(now, area, titles);
    const listed = listAction(now, action, area, first ? { first, titles } : undefined, moved);
    if (!listed || "off" in listed) {
      await back();
      throw new ActionError(`row ${row} of the list ${id} could not be brought onto the screen (SAP left the list at line ${first}). Nothing was done; look at the screen.`);
    }
    // The cell judged again, on the screen it is on now: nothing the first judgement did not let run is sent.
    const after = assess(now, listed.action, await this.target(now, listed.action));
    if (before && RISK_RANK[after.risk] > RISK_RANK[before.risk])
      throw new ActionError(
        `row ${row} of the list ${id} is on the screen now${moved ? " (scrolled to it)" : ""}, and ${listed.action.do} on its cell ${listed.action.id} is judged otherwise than before the scroll (${after.reason}). Nothing else was sent; look at the screen, then act again.`,
      );
    return `${await this.acting(listed.action)}${listed.note}`;
  }

  /** Which popups a value help (F4) opened: judged in `assess`, told each act (guard/value-help.ts). */
  private readonly valueHelp = new ValueHelpTrail();

  async assess(action: Action, options?: AssessOptions): Promise<Assessment> {
    // A read of the last moment serves (the server reads the screen after every action of a batch, then judges the next).
    // The read a judge took from before (recall) is judged as it is: the check before the act reads the screen.
    const read = options?.recalled ? this.recalledRead(options.recalled, true) : await this.screen(true);
    // The active popup a value help (F4) opened: its address search takes Enter as a search (guard/value-help.ts, SAP-208).
    const active = read.activeWindow && read.activeWindow !== "wnd[0]" ? read.activeWindow : undefined;
    const top = active ? { window: Number(/\[(\d+)\]/.exec(active)?.[1] ?? 0), title: read.windows.find((w) => w.id === active)?.title ?? "" } : undefined;
    const screen: Screen = { ...read, valueHelpPopup: this.valueHelp.look(top) };
    // SAP dropped the connection, or a box waits over the session: nothing would reach SAP.
    if (this.blocked) throw new ActionError(blockedText(this.blocked));
    if (isLogonScreen(screen.program, screen.screen)) throw new ActionError(LOGON_REFUSAL);
    // The ABAP Debugger: its own allowlist (debugger.ts); a non-exclusive one is only read with writes off.
    if (isDebugger(screen)) return assessDebugger(screen, action, await this.target(screen, action), ...this.ownStop());
    // Tab and Space have no virtual key: they are judged as what they become (a focus, a tick, a row selection).
    if (action.do === "key" && localKey(action.key ?? action.value)) {
      const instead = this.keyAction(screen, action);
      return assess(screen, instead, await this.target(screen, instead));
    }
    // A key written as a button's text ("Post Goods Issue"): judged as the press of that button, which act sends.
    const button = action.do === "key" ? buttonOfKey(screen, action.key ?? action.value) : undefined;
    if (button) return assess(screen, { do: "press", id: button.id }, button);
    const target = await this.target(screen, action);
    // A toolbar call that names a button of the screen (REP-01's "Total" on a grid with no toolbar), whose press is a read
    // or a move: judged as that press, which act sends, and acted on by its id (screenButtonOfToolbar). One that may write
    // gets judge's answer with its press, with writes on too.
    const screenButton = screenButtonOfToolbar(screen, action, target);
    if (screenButton) return { ...assess(screen, { do: "press", id: screenButton.id }, screenButton), resolved: screenButton.id };
    // A list's line by "row", or a click on a list's cell: judged as the action on the cell that act sends (list.ts);
    // a row off the screen as that action on a cell of the list, and its cell again once scrolled to (listRowInView).
    const listed = await this.listJudged(screen, action, target);
    if (listed) return listed;
    // A press on a radio button, a menu entry or a field, a click on a table's text cell: judged as what act sends (pressMeant).
    const meant = pressMeant(screen, action, target);
    if (meant) return assess(screen, meant.action, await this.target(screen, meant.action));
    const judged = assess(screen, action, target);
    // A toolbar button named by its text ("Open"): judged as that button, and acted, logged and recorded by its function code.
    const pressed = action.do === "toolbar" ? toolbarButton(target, action.button)?.id : undefined;
    const rated = pressed && pressed !== action.button ? { ...judged, button: pressed } : judged;
    // An id written nearly right (ctxtX for txtX, MS_MATNR for MS_MATNR-LOW): the guard judged that control, the act goes to it.
    // Not a table column named with a row: act sends it to that row's cell, not to the cell the column was found by.
    const column = action.row !== undefined && !!cellParts(target?.id ?? "");
    // A tab strip's tab (assess.ts stripTab) is already the control acted on: kept.
    return target && !column && !rated.resolved && typeof action.id === "string" && nearMiss(target.id, relativeId(action.id)) ? { ...rated, resolved: target.id } : rated;
  }

  /**
   * What a key SAP GUI has no virtual key for does here: Tab and Shift+Tab move the
   * focus to the next (previous) field that takes input; Space ticks the focused
   * checkbox or selects the row of the focused table cell; Shift+Space selects that row.
   */
  private keyAction(screen: Screen, action: Action): Action {
    const k = localKey(action.key ?? action.value);
    if (k === "tab" || k === "backtab") {
      const to = nextField(screen, k === "backtab");
      if (!to) throw new ActionError('No field takes input in this window: there is nowhere for Tab to go. Put the cursor on a control with {"do":"focus","id":"<id>"}.');
      return { do: "focus", id: to.id };
    }
    const focused = screen.focus ? resolve(screen, screen.focus) : undefined;
    if (k === "space" && focused && (focused.type === "GuiCheckBox" || focused.type === "GuiRadioButton"))
      return { do: "check", id: focused.id, value: focused.type === "GuiRadioButton" ? true : !focused.selected };
    const inRow = focusedRow(screen);
    if (inRow) return { do: "select", id: inRow.table.id, row: inRow.row };
    throw new ActionError(
      `${k === "space" ? "Space" : "Shift+Space"} has no virtual key in SAP GUI, and the cursor is not in a table row${k === "space" ? " or on a checkbox" : ""}. Select a table row with {"do":"select","id":"<table>","row":N}, an ALV grid row with {"do":"grid","id":"<grid>","row":N,"col":"<col>","how":"select"}, tick a checkbox with {"do":"check","id":"<id>"}.`,
    );
  }

  async act(action: Action): Promise<string> {
    this.notRecorded();
    let ok = false;
    try {
      const done = await this.acting(action);
      ok = true;
      return done;
    } finally {
      this.valueHelp.ran(action, ok);
    }
  }

  private async acting(action: Action): Promise<string> {
    const doing = action.do === "click" ? "press" : action.do;
    const timeoutMs = actTimeoutMs(action);
    // Never on the logon screen: not a key, not a field, not a button.
    const now = await this.screen(true);
    if (this.blocked) throw new ActionError(blockedText(this.blocked));
    if (isLogonScreen(now.program, now.screen)) throw new ActionError(LOGON_REFUSAL);
    if (isDebugger(now)) {
      // Judged again here: nothing outside the allowlist reaches SAP GUI, whatever called act.
      const target = await this.target(now, action);
      assessDebugger(now, action, target, ...this.ownStop());
      const move = debuggerMove(action, target);
      if (move) return this.debuggerStep(now, action, move, target, timeoutMs);
    }
    if (doing === "okcode") {
      if (typeof action.value !== "string") throw new ActionError('okcode needs "value", e.g. {"do":"okcode","value":"/nVA03"}');
      // The host writes the command into wnd[0]'s command field: behind a modal popup SAP ignores it, and it stays there.
      const front = modalFront(now);
      if (front)
        throw new ActionError(
          `The command field is behind a popup, so okcode ${action.value} was not run: ${popupName(now, front)} is open, and SAP takes no command while a popup is open (not /n either). Answer or close the popup first, then send the command again.`,
        );
      const sent = await this.run({ do: "okcode", value: action.value }, `okcode ${action.value}`, timeoutMs);
      // A function code alone inside a transaction: what it did, from the screen, since what a code means differs between
      // screens and systems (GitHub #236).
      const code = action.value.trim();
      if (!screenFunctionCode(code, now.program)) return sent;
      const after = await this.screen(true).catch(() => undefined);
      const outcome = after ? codeOutcome(`okcode ${code}`, fullView(now), fullView(after)) : "";
      return outcome ? `${sent}\n${outcome}` : sent;
    }
    if (doing === "key") {
      if (localKey(action.key ?? action.value)) {
        const instead = this.keyAction(now, action);
        return `key ${String(action.key ?? action.value).trim()}: ${await this.acting({ ...instead, timeout: action.timeout })}`;
      }
      const key = vkeyNumber(action.key ?? action.value);
      // A key written as a button's text: that button is pressed, as assess judged it (buttonOfKey).
      const button = key === undefined ? buttonOfKey(now, action.key ?? action.value) : undefined;
      if (button) return `${await this.acting({ do: "press", id: button.id, timeout: action.timeout })} (the button "${String(action.key ?? action.value).trim()}")`;
      if (key === undefined)
        throw new ActionError(
          'key needs "key": a virtual key number (0 Enter, 3 Back, 4 F4, 8 F8, 12 Cancel) or a function key by name (Enter, F8, Shift+F3, Control+s). Tab moves to the next field (or use {"do":"focus","id":"<id>"}); Space ticks the focused checkbox or selects the focused table row (or use "check", or "select" with "row").',
        );
      return this.run({ do: "key", key }, `key ${key}`, timeoutMs).catch((e: unknown) => {
        throw keyOff(e, now, key);
      });
    }
    const screen = now;
    if (doing === "scroll" && (typeof action.id !== "string" || !action.id.trim())) {
      // Without an id: the one control of the screen that scrolls.
      const all = screen.windows.flatMap((w) => w.controls).filter((c) => (c.type === "GuiShell" && (c.sub === "GridView" || c.sub === "Tree" || c.sub === "AbapEditor")) || c.type === "GuiTableControl" || (c.type === "GuiUserArea" && c.scroll));
      if (all.length !== 1) throw new ActionError(all.length ? `scroll needs "id": one of ${all.map((c) => c.id).join(", ")}.` : "Nothing on this screen scrolls: no grid, table, tree, list or ABAP editor.");
      return this.scroll(all[0] as Control, (action.to ?? "next") as number | string, timeoutMs);
    }
    if (typeof action.id !== "string" || !action.id.trim()) throw new ActionError(`${doing} needs "id": a control id from sap_look`);
    const target = await this.target(screen, action);
    // A column named by one of its cells' ids without the place, with a row: that row's cell, not the first one found.
    if (target && action.row !== undefined && cellParts(target.id) && !/\[\d+,\d+\]$/.test(String(action.id).trim())) {
      const p = cellParts(target.id) as { table: string; field: string };
      return this.acting({ ...action, id: p.table, col: p.field });
    }
    if (!target && action.row !== undefined) {
      // A table's column named as the id, with a row: that table's cell.
      const column = tableOfColumn(screen, action.id);
      if (column) return this.acting({ ...action, id: column.table.id, col: column.col });
    }
    if (!target) throw new ActionError(`No control "${action.id}" on this screen${closestText(closestIds(allControls(screen).map((c) => c.id), String(action.id), 3, false, controlLabels(allControls(screen))))}.${cellHint(screen, String(action.id ?? ""), action.do)} Use an id from sap_look (the screen may have changed).`);
    // A table cell named by its own id with a "row": that row's cell of the same column (#236), or the cell itself.
    const placed = /\[\d+,\d+\]$/.test(String(action.id).trim()) ? cellRow(screen, target, action) : undefined;
    if (placed) {
      const { row: _row, col: _col, ...rest } = action;
      return "same" in placed ? this.acting({ ...rest, id: target.id }) : this.cellInRow(placed, rest, timeoutMs);
    }
    // A list's line by "row" (as the view shows it), or a click on a list's cell: the action on the cell (list.ts), as assess judged it.
    // A row off the screen, or one of a scrolled list the view numbered with a guess: scrolled to, measured (SAP-253).
    const place = this.placeOf(screen, target);
    const listed = listAction(screen, action, target, place);
    if (listed && ("off" in listed || (place && !place.measured))) return this.listRowInView(screen, action, target);
    if (listed) return `${await this.acting(listed.action)}${listed.note}`;
    // A press on a radio button, a menu entry or a field, a click on a table's text cell: what the control takes, as assess judged it.
    const meant = pressMeant(screen, action, target);
    if (meant) return `${await this.acting(meant.action)}${meant.note}`;
    // A toolbar call that names a button of the screen: that button is pressed, as assess judged it (screenButtonOfToolbar).
    const screenButton = screenButtonOfToolbar(screen, action, target);
    if (screenButton) return `${await this.acting({ do: "press", id: screenButton.id, timeout: action.timeout })} (the screen's button "${String(action.button).trim()}")`;
    const id = target.id;
    switch (doing) {
      case "set":
        if (isPassword(target)) throw new ActionError(`${id} is a password field: this server never types a password. Type it yourself.`);
        if (target.type === "GuiOkCodeField") throw new ActionError('The command field takes {"do":"okcode","value":"..."}, not "set".');
        if (target.type === "GuiCheckBox" || target.type === "GuiRadioButton") return this.acting({ ...action, do: "check" });
        if (target.type === "GuiComboBox") return this.acting({ ...action, do: "combo", key: action.value });
        // A text editor has lines (SAP GUI separates them with CR LF); every other field has one.
        // A cell of a table control or of an ALV grid, by row and column.
        if (target.type === "GuiTableControl") return this.tableAct(target, action, (cell) => {
            const { row: _row, col: _col, ...rest } = action;
            return this.acting({ ...rest, id: cell.id });
          }, timeoutMs);
        if (target.type === "GuiShell" && target.sub === "GridView") {
          if (!isRow(action.row) || action.col === undefined) throw new ActionError(`${id} is an ALV grid: "set" into one of its cells needs "row" (a number from 0, from "row N:") and "col" (column id).`);
          const col = gridColumn(target, action.col);
          const single = oneLine(String(action.value ?? ""));
          return this.run({ do: "cell", id, row: action.row, col, value: single.text }, `set row ${action.row}, column ${col} of ${id} = "${single.text}"${single.had ? ` (${ONE_LINE_NOTE})` : ""}`, timeoutMs);
        }
        if (target.type === "GuiShell" && target.sub === "TextEdit") return this.run({ do: "set", id, value: String(action.value ?? "").replace(/\r\n?|\n/g, "\r\n") }, `set ${id}`, timeoutMs);
        if (target.type === "GuiShell" && target.sub === "AbapEditor") {
          // Lines are the editor's own numbers, from 1. A value with line breaks replaces the line with several.
          const value = String(action.value ?? "").replace(/\r\n?|\n/g, "\r\n");
          if (action.row !== undefined) {
            if (!Number.isInteger(action.row) || action.row < 1) throw new ActionError(`${id} is an ABAP editor: "row" is the line number from 1, as "line N:" shows it.`);
            const count = target.editor?.lineCount;
            if (typeof count === "number" && count > 0 && action.row > count) throw new ActionError(`line ${action.row}: ${id} has ${count} lines (1 to ${count}).`);
            return this.run({ do: "editor", id, row: action.row, value }, `set line ${action.row} of ${id}`, timeoutMs);
          }
          return this.run({ do: "editor", id, value }, `typed into ${id}`, timeoutMs);
        }
        if (!SET_TYPES.has(target.type))
          throw new ActionError(`${id} is a ${target.type}, not a field: "set" types into fields only, or into a table's or grid's cell given "row" and "col". Use "press" for a button, "select" for a tab or a menu entry.`);
        // SAP GUI answers a read-only field with "The method got an invalid argument": say why instead.
        if (target.changeable === false) throw new ActionError(readOnlyText(id, screen));
        const single = oneLine(String(action.value ?? ""));
        return this.run({ do: "set", id, value: single.text }, `set ${id} = "${single.text}"${single.had ? ` (${ONE_LINE_NOTE})` : ""}`, timeoutMs);
      case "press":
        // A click on a grid's cell (live: "click" with row and col on FB02's line items) puts the cursor there and selects the row.
        if (target.type === "GuiShell" && target.sub === "GridView" && action.row !== undefined) return this.acting({ ...action, do: action.col === undefined ? "select" : "grid", how: "select" });
        if (target.type === "GuiTableControl" && action.row !== undefined) return this.acting({ ...action, do: "grid", how: action.col === undefined ? "select" : "cell" });
        // A click on a tree's node selects it (assess judged it as that tree select).
        if (target.type === "GuiShell" && target.sub === "Tree" && action.node !== undefined) return this.acting({ ...action, do: "tree", how: "select" });
        // A tab is clicked to open it: that is "select" (live, MM02's tabs, 2026-11-25).
        if (target.type === "GuiTab" || target.type === "GuiTabStrip") return this.acting({ ...action, do: "select" });
        {
          const kind = kindRefusal(action, target);
          if (kind) throw new ActionError(kind);
        }
        return this.run({ do: doing, id }, `${doing} ${id}`, timeoutMs);
      case "select": {
        // A tab strip with the tab in "value": that tab, found as assess found it (the guard judged that tab).
        if (target.type === "GuiTabStrip") return this.acting({ ...action, do: "select", id: stripTab(screen, target, action.value).id });
        // A row of a table control or of an ALV grid, as a click on its row selector does.
        if (action.row !== undefined) {
          const on = wantsOn(action.value);
          if (target.type === "GuiTableControl") return this.selectRow(target, action.row, on, timeoutMs);
          if (target.type === "GuiShell" && target.sub === "GridView") {
            if (!isRow(action.row)) throw new ActionError('"row" is a row number from 0, as the grid shows it ("row N:")');
            // Unselecting clears the grid's whole selection (ClearSelection: its rows, columns and cells): the answer says so.
            return this.run({ do: "grid", id, row: action.row, col: "", how: on ? "select" : "unselect" }, on ? `selected row ${action.row} of ${id}` : `cleared the selection of ${id} (all rows and columns)`, timeoutMs);
          }
        }
        if (target.type === "GuiButton") return this.acting({ ...action, do: "press" });
        if (target.type === "GuiCheckBox") return this.acting({ ...action, do: "check" });
        const kind = kindRefusal(action, target);
        if (kind) throw new ActionError(kind);
        return this.run({ do: doing, id }, `${doing} ${id}`, timeoutMs);
      }
      case "focus":
      case "f4":
        return this.run({ do: doing, id }, `${doing} ${id}`, timeoutMs);
      case "check": {
        const value = wantsOn(action.value);
        // A table's cell by row and column (P2P-04: the table, row 0, col 70): that cell is ticked, as set and combo find theirs.
        if (target.type === "GuiTableControl" && isRow(action.row) && action.col !== undefined && action.col !== null && String(action.col).trim() !== "")
          return this.tableAct(target, action, (cell) => {
            const { row: _row, col: _col, ...rest } = action;
            return this.acting({ ...rest, id: cell.id });
          }, timeoutMs);
        if (target.type !== "GuiCheckBox" && target.type !== "GuiRadioButton") {
          // A text cell of a table with a row selector (MM02's "Select View(s)"): its row is selected, as a person ticks it.
          // Ticking and selecting a row both only change input (assess judges "check" so); the answer says it was the row.
          const cell = cellParts(target.id);
          const table = cell && screen.windows.flatMap((w) => w.controls).find((c) => c.id === cell.table && c.type === "GuiTableControl");
          if (cell && table?.rowSelect) return `${await this.selectRow(table, (table.firstRow ?? 0) + cell.vrow, value, timeoutMs)} (the row of ${lastSegment(target.id)}, which is no checkbox)`;
          throw new ActionError(notCheckable(screen, target, action));
        }
        return this.run({ do: "check", id, value }, `${value ? "checked" : "unchecked"} ${id}`, timeoutMs);
      }
      case "combo": {
        // A dropdown in a table control's cell, by row and column (live, FB50's D/C column, 2026-11-25).
        if (target.type === "GuiTableControl")
          return this.tableAct(target, action, (cell) => {
            const { row: _row, col: _col, ...rest } = action;
            return this.acting({ ...rest, id: cell.id });
          }, timeoutMs);
        if (target.type !== "GuiComboBox") throw new ActionError(`${id} is a ${target.type}, not a dropdown.`);
        const entries = target.entries ?? [];
        // No key: the entries, and nothing is chosen.
        if (action.key === undefined && action.value === undefined)
          return entries.length ? `${id} has ${entries.length} entries: ${entries.map(([k, v]) => `${k.trim()}:${v.trim()}`).join(", ")}` : `${id} has no entries`;
        // By key, or by the text the dropdown shows.
        const wanted = String(action.key ?? action.value ?? "");
        const byText = entries.filter(([, v]) => v.trim().toLowerCase() === wanted.trim().toLowerCase());
        const key = entries.find(([k]) => k === wanted) ?? entries.find(([k]) => k.trim() === wanted.trim()) ?? (byText.length === 1 ? byText[0] : undefined);
        // Entries may share a text (VF01 on S/4HANA: G2 and JGL are both "Credit Memo"): the text names none of them.
        if (!key && byText.length > 1) throw new ActionError(`"${wanted.trim()}" is ambiguous in ${id}: ${byText.map(([k]) => k.trim()).join(", ")} (each "${byText[0]?.[1].trim()}"). Give the key of the entry you mean.`);
        if (entries.length && !key) throw new ActionError(`No entry "${wanted}" in ${id}. Entries: ${entries.map(([k, v]) => `${k.trim()}:${v.trim()}`).join(", ")}`);
        return this.run({ do: "combo", id, key: key?.[0] ?? wanted }, `combo ${id} = "${(key?.[0] ?? wanted).trim()}"`, timeoutMs);
      }
      case "dblclick":
        if (action.node !== undefined) return this.acting({ ...action, do: "tree", how: "double" });
        if (action.row !== undefined) return this.acting({ ...action, do: "grid", how: "double" });
        return this.run({ do: "dblclick", id }, `double-click ${id}`, timeoutMs);
      case "tree": {
        // "item", "click" or "cell" with "col": the node's item, which "col" without "how" clicks (Opus, SPRO: 2 failed calls).
        const item = action.col !== undefined && action.col !== null && String(action.col).trim() !== "";
        const how = action.how === undefined || (item && /^(item|click|cell)$/i.test(String(action.how).trim())) ? "double" : action.how;
        if (!["double", "select", "expand", "collapse"].includes(how))
          throw new ActionError(`tree "how" is double, select, expand or collapse. An item of a node (an IMG activity) is clicked with "col" and no "how": {"do":"tree","id":"${id}","node":"${action.node === undefined ? "<key>" : String(action.node).trim()}","col":"2"}.`);
        // A node named by the texts from the top down to it: the host walks down, expanding each (SAP-138).
        if (typeof action.path === "string" && action.path) {
          const what = action.col && how !== "expand" ? `tree item ${String(action.col).trim()} of the node at ${action.path}` : `tree ${how} along ${action.path}`;
          return this.run({ do: "tree", id, path: action.path, how, ...(action.col ? { col: action.col } : {}) }, `${what} in ${id}`, timeoutMs);
        }
        if (action.node === undefined) throw new ActionError('tree needs "node": the key shown as {node <key>}, or "path": the texts of the nodes from the top down to it');
        // An item (SPRO's documentation or activity icon) is named as such: the host clicks a link once (ClickLink).
        const what = action.col && how !== "expand" && how !== "collapse" ? `tree item ${String(action.col).trim()} of node ${String(action.node).trim()}` : `tree ${how} node ${String(action.node).trim()}`;
        return this.run({ do: "tree", id, node: String(action.node), how, ...(action.col ? { col: action.col } : {}) }, `${what} in ${id}`, timeoutMs);
      }
      case "grid": {
        if (target.type === "GuiTableControl") {
          // A table control is no ALV grid: its rows are selected by their row selector, its cells are controls.
          const how = action.how ?? "double";
          if (how === "select") return this.selectRow(target, action.row, true, timeoutMs);
          if (!["double", "cell"].includes(how)) throw new ActionError('grid "how" is double, select or cell');
          return this.tableAct(target, action, (cell) => this.run({ do: how === "cell" ? "focus" : "dblclick", id: cell.id }, `${how === "cell" ? "cursor on" : "double-click"} ${cell.id}`, timeoutMs), timeoutMs);
        }
        // A row with no column: the row's first column, as a person double-clicks or selects a line anywhere on it
        // (bench 2026-12-09: 8 refusals "grid needs row and col", each a turn).
        // Only an ALV grid has "grid" calls: anything else answered DISP_E_UNKNOWNNAME from COM (field test 2026-12-12).
        if (target.type !== "GuiShell" || target.sub !== "GridView")
          throw new ActionError(`${id} is a ${target.type}${target.sub ? ` (${target.sub})` : ""}, not an ALV grid or a table control: "grid" works only on those. Use "dblclick" to open it, "focus" to put the cursor on it.`);
        const first = !action.col && isRow(action.row) ? target.grid?.cols[0] : undefined;
        if (first) return this.acting({ ...action, col: first });
        // A column with no row: the column is selected, as "grid" with "col" alone clicks its header on Web GUI. The
        // grid's Total, Sort and Filter work on the selected columns (0.9.0 check: 5 failed calls on the report
        // tasks; REP-07 then added its totals up by hand). Judged as any grid action is (assess: a selection).
        if (action.row === undefined && typeof action.col === "string" && action.col.trim() && (action.how === undefined || action.how === "select")) {
          const named = action.col.trim();
          const col = gridColumn(target, named);
          return this.run<{ selected?: unknown }>({ do: "gridcol", id, col }, (answered) => columnSelected(id, named, col, answered?.selected), timeoutMs);
        }
        if (!isRow(action.row) || typeof action.col !== "string") throw new ActionError('grid needs "row" (a number from 0, from "row N:") and "col" (column id, e.g. "VBELN"); "col" alone with "how":"select" selects the column');
        const how = action.how ?? "double";
        // "cell": the cursor on the cell, nothing opened or selected (as on a table control).
        if (!["double", "select", "cell"].includes(how)) throw new ActionError('grid "how" is double, select or cell');
        const col = target.type === "GuiShell" && target.sub === "GridView" ? gridColumn(target, action.col) : action.col;
        return this.run({ do: "grid", id, row: action.row, col, how }, `grid ${how} row ${action.row}, column ${action.col} in ${id}`, timeoutMs);
      }
      case "scroll":
        return this.scroll(target, (action.to ?? "next") as number | string, timeoutMs);
      case "toolbar":
      {
        if (typeof action.button !== "string") throw new ActionError('toolbar needs "button": the id shown as {<id>}');
        // A menu button: "value" is the entry to choose; without it the answer is the menu's entries.
        // Trimmed as the guard judged it (assess.ts toolbarEntry).
        const entry = toolbarEntry(action.value);
        this.coveredCheck(screen, id, "toolbar");
        this.last = undefined;
        this.treeFrom = {};
        // The button the guard judged: by its id, or by its text when the agent wrote that (assess.ts toolbarButton).
        const button = toolbarButton(target, action.button)?.id ?? action.button;
        // A button the control was not read with, which SAP GUI refuses with no word: said with the buttons there are.
        const r = await this.send<{ menu?: [string, string][] }>({ do: "toolbar", id, button, ...(entry ? { menu: entry } : {}) }, timeoutMs).catch((e: unknown) => {
          throw refusedToolbarPress(e, screen, target, String(button).trim(), id) ?? e;
        });
        if (r?.menu)
          return r.menu.length
            ? `${button} in ${id} is a menu: ${r.menu.map(([, t]) => t).join(", ")}. Choose one with "value", e.g. {"do":"toolbar","id":"${id}","button":"${button}","value":"${r.menu[0]?.[1]}"}.`
            : `${button} in ${id} is a menu, and SAP GUI gave none of its entries.`;
        return entry ? `toolbar button ${button} in ${id}, menu entry "${entry}"` : `toolbar button ${button} in ${id}`;
      }
      default:
        throw new ActionError(`Unknown action "${doing}". SAP GUI takes: set, press, key, select, check, combo, okcode, f4, focus, dblclick, tree, grid, toolbar, scroll.`);
    }
  }

  /** Selects (or unselects) a table control's row, by its number from the table's first row. */
  private async selectRow(table: Control, row: unknown, on: boolean, timeoutMs: number): Promise<string> {
    if (!isRow(row)) throw new ActionError(`"row" is a row number from 0, counted from the table's first row, e.g. {"do":"select","id":"${table.id}","row":0}`);
    const total = table.rowCount;
    if (typeof total === "number" && (row as number) >= total) throw new ActionError(`row ${row}: ${table.id} has ${total} rows (0 to ${total - 1}).`);
    return this.run({ do: "selectrow", id: table.id, row, value: on }, `${on ? "selected" : "unselected"} row ${row} of ${table.id}`, timeoutMs);
  }

  /** Finds a table control's cell by row and column, scrolling the row into view first when needed, and acts on it. */
  private async tableAct(table: Control, action: Action, then: (cell: Control) => Promise<string>, timeoutMs: number): Promise<string> {
    if (action.row === undefined || action.col === undefined)
      throw new ActionError(`${table.id} is a table: give "row" (from 0) and "col" (field name or column title), or the cell's own id from sap_look (e.g. ${table.id}/txt<FIELD>[col,row]).`);
    const row = Number(action.row);
    let screen = await this.screen(true);
    // Before the row is scrolled into view: behind a popup the scroll would be ignored, or sent for nothing.
    this.coveredCheck(screen, table.id, String(action.do));
    let current = this.strict(screen, table.id) ?? table;
    let found = tableCell(screen, current, row, action.col);
    if ("scroll" in found) {
      await this.scroll(current, row, timeoutMs);
      screen = await this.screen();
      current = this.strict(screen, table.id) ?? current;
      found = tableCell(screen, current, row, action.col);
      if ("scroll" in found) throw new ActionError(`row ${row} of ${table.id} could not be scrolled into view.`);
    }
    return then(found.cell);
  }

  /**
   * The action on the cell of row `m.row` in column `m.col` (cellRow): the row is scrolled into view first when
   * needed. The cell found must be of the field and the kind the id named: the guard judged that kind.
   */
  private async cellInRow(m: Exclude<CellRow, { same: true }>, rest: Action, timeoutMs: number): Promise<string> {
    let screen = await this.screen(true);
    this.coveredCheck(screen, m.table.id, String(rest.do));
    let table = this.strict(screen, m.table.id) ?? m.table;
    let found = tableCell(screen, table, m.row, m.col);
    let scrolled = "";
    if ("scroll" in found) {
      await this.scroll(table, m.row, timeoutMs);
      screen = await this.screen();
      table = this.strict(screen, m.table.id) ?? table;
      found = tableCell(screen, table, m.row, m.col);
      if ("scroll" in found) throw new ActionError(`row ${m.row} of ${table.id} could not be scrolled into view. Nothing was done to the cell.`);
      scrolled = " (scrolled to it)";
    }
    if (found.cell.type !== m.type || cellParts(found.cell.id)?.field !== m.field)
      throw new ActionError(`row ${m.row} of ${table.id} has ${found.cell.id} in column ${m.col}, another kind of cell than the id named${scrolled}. Nothing was done to it: look at the table and use the cell id the view shows.`);
    let done: string;
    try {
      done = await this.acting({ ...rest, id: found.cell.id });
    } catch (e) {
      // A refusal after the scroll says so: the agent's cell ids now name other rows.
      throw cellRowFailed(e, m.row, table.id, m.at, scrolled);
    }
    return `${done}${cellRowNote(m.row, table.id, m.at, scrolled)}`;
  }

  /**
   * What a person does in this window, as SAP GUI's own recorder writes it down, read at stop (person.ts). The
   * recording has a host of its own (PersonHosts), closed once SAP GUI's recorder is off.
   */
  async watchPerson(_busy: () => boolean, on: (step: ObservedStep) => void | Promise<void>): Promise<PersonWatcher> {
    const rec = this.person.open();
    const recorded = this.person.recorded;
    recorded.set(this.sid, (recorded.get(this.sid) ?? 0) + 1);
    let held = true;
    const over = async () => {
      if (held) {
        held = false;
        const n = (recorded.get(this.sid) ?? 1) - 1;
        if (n > 0) recorded.set(this.sid, n);
        else recorded.delete(this.sid);
      }
      await this.person.close(rec);
    };
    try {
      return await watchSapGui((op, params) => rec.request(op, { session: this.sid, ...params }), explain, () => this.look({ compact: false }), on, over);
    } catch (e) {
      await over();
      throw e;
    }
  }

  async close(): Promise<void> {
    // The host is shared by every session of the surface and stops with the server.
  }
}
