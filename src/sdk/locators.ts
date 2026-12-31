/**
 * Locators: a control named by its id, read fresh from the screen each time
 * it is used. A locator holds no state of the screen, so it stays valid
 * across actions, and `expect` can poll it until a condition holds.
 */
import { masker } from "../mask/mask.js";
import type { Action } from "../core/types.js";
import { type Control, editableOf, locate, type ParsedScreen, stillWorking } from "../view/screen.js";
import type { Sap } from "./session.js";
import { notLoadedTodo, type GridState, parseGrid, type RowKey, type RowsFound, rowsWhere, columnOf, oneRow, keyText } from "../view/grid.js";
import { findButton } from "../view/buttons.js";

/** What a control looks like now; `found` false when it is not on the screen. */
export interface ControlState {
  found: boolean;
  id: string;
  type?: string;
  label?: string;
  value?: string;
  editable?: boolean;
  /**
   * False when the control is on the screen but the data it shows has not come yet (Fiori: its binding has none, as
   * in an object page section the page has not loaded): `value` and `editable` are then missing, not "" or false.
   */
  loaded?: false;
  /**
   * The whole line of the full view, after the id and type.
   * @experimental
   */
  rest?: string;
  /**
   * SAP was still working on a step when the wait for it was over: the screen read is the one from before that step,
   * so what is on the screen, and `value`, is not known.
   * @experimental
   */
  working?: true;
}

/** What a reader says when SAP was still working at the end of its wait. */
export const WORKING = "SAP is still working on a step sent before, so the screen is the one from before it: look again in a moment";

function stateOf(c: Control | undefined, id: string, working = false): ControlState {
  if (working) return { found: !!c, id: c?.id ?? id, ...(c ? { type: c.type, label: c.label, rest: c.rest } : {}), loaded: false, working };
  if (!c) return { found: false, id };
  if (c.notLoaded) return { found: true, id: c.id, type: c.type, label: c.label, loaded: false, rest: c.rest };
  const editable = editableOf(c);
  return { found: true, id: c.id, type: c.type, label: c.label, value: c.value, ...(editable !== undefined ? { editable } : {}), rest: c.rest };
}

/** How often a reader reads again while what it reads has not loaded: as `expect` does. */
const POLL_MS = 200;
const pause = () => new Promise((r) => setTimeout(r, POLL_MS));

/**
 * Reads with `read` until what it read has loaded (`loaded` false is data that has not come), for at most `timeout`
 * ms, re-reading every 200 ms; then the last read. A reader never answers from data that has not come (SAP-230 T).
 */
async function whenLoaded<T extends { loaded?: false }>(read: () => Promise<T>, timeout: number): Promise<T> {
  const until = Date.now() + timeout;
  for (;;) {
    const v = await read();
    if (v.loaded !== false || Date.now() >= until) return v;
    await pause();
  }
}

export class ControlLocator {
  readonly kind = "control";
  constructor(
    readonly sap: Sap,
    readonly id: string,
  ) {}

  toString(): string {
    return `control ${this.id}`;
  }

  /**
   * The control on a parsed screen; the same lookup a replay uses (exact id, else the same field elsewhere).
   * @experimental
   */
  on(screen: ParsedScreen): ControlState {
    return stateOf(locate(screen, this.id)?.control, this.id, stillWorking(screen.text));
  }

  async state(): Promise<ControlState> {
    return this.on(await this.sap.screen());
  }

  /** The state once the control's data has come: read again while it has not, up to the session's timeout; then an Error. */
  private async loadedState(): Promise<ControlState> {
    const s = await whenLoaded(() => this.state(), this.sap.timeout);
    if (s.working) throw new Error(`${this} could not be read: ${WORKING}.`);
    if (s.loaded === false) throw new Error(`${this} is on the screen, but its value has not loaded yet (waited ${this.sap.timeout} ms): ${notLoadedTodo(s.rest ?? "")}.`);
    return s;
  }

  /**
   * The value: a field's text, "true"/"false" for a checkbox, a button's text. Throws when the control is not on the
   * screen, or when its value has not loaded by the session's timeout.
   */
  async value(): Promise<string> {
    const s = await this.loadedState();
    if (!s.found) throw new Error(`${this} is not on the screen.`);
    return s.value ?? "";
  }

  async exists(): Promise<boolean> {
    return this.sap.asks(async () => (await this.state()).found);
  }

  /** True only when the view says the control takes input; throws when its data has not loaded by the session's timeout. */
  async editable(): Promise<boolean> {
    return (await this.loadedState()).editable === true;
  }

  set(value: string | number | boolean): Promise<string> {
    return this.sap.set(this.id, value);
  }
  press(): Promise<string> {
    return this.sap.press(this.id);
  }
  select(): Promise<string> {
    return this.sap.select(this.id);
  }
  check(value = true): Promise<string> {
    return this.sap.check(this.id, value);
  }
  f4(): Promise<string> {
    return this.sap.f4(this.id);
  }
}

export class GridLocator {
  readonly kind = "grid";
  constructor(
    readonly sap: Sap,
    readonly id: string,
  ) {}

  toString(): string {
    return `grid ${this.id}`;
  }

  /**
   * The rows on screen, or rows `from`..`to` (counted from 0; the control is scrolled there). A grid not on the
   * screen is `found: false`; any other failure (Drift, a closed session) throws: it says nothing about the grid.
   */
  async state(range?: { from: number; to: number }): Promise<GridState> {
    // The control read alone does not say that SAP is still working: the screen does.
    if (!(await this.sap.settled())) return { found: false, id: this.id, columns: [], titles: [], rows: [], text: "", loaded: false, working: true };
    return parseGrid(await this.text(range), this.id);
  }

  /** The control's text as sap.look gives it; a grid not on the screen reads as the error that says so. */
  private text(range?: { from: number; to: number }): Promise<string> {
    return this.sap.look({ id: this.id, ...(range ? { rows: range } : {}) }).catch((e: unknown) => {
      // By name: an isolated workflow gets host errors back as plain Errors that keep only name and message.
      if ((e as Error)?.name === "ActionError" && /^No control /.test((e as Error).message)) return (e as Error).message;
      throw e;
    });
  }

  /** The state once its rows have come: read again while they have not, up to the session's timeout; then an Error. */
  private async loadedState(range?: { from: number; to: number }): Promise<GridState> {
    const g = await whenLoaded(() => this.state(range), this.sap.timeout);
    if (g.working) throw new Error(`${this} could not be read: ${WORKING}.`);
    if (g.loaded === false) throw new Error(`${this} is on the screen, but its rows have not loaded yet (waited ${this.sap.timeout} ms): ${notLoadedTodo(g.text)}.`);
    return g;
  }

  /**
   * The row whose cells are these (`{ VBELN: "4711" }`, column ids or titles), found again each time it is used:
   * after sorting or new lines it is still that row. Several rows with these cells: refused, never a guess.
   */
  row(key: RowKey): RowLocator {
    return new RowLocator(this, key);
  }

  /** The numbers of the rows whose cells are these (see rowsWhere); read again while its rows have not come, up to the session's timeout. */
  where(key: RowKey): Promise<RowsFound> {
    return whenLoaded(() => rowsWhere((range) => this.text(range), this.id, key), this.sap.timeout);
  }

  /** The number of rows the control says it has; undefined when it does not say. Throws when its rows have not loaded by the session's timeout. */
  async rowCount(): Promise<number | undefined> {
    return (await this.loadedState()).total;
  }

  /** One cell's text, by row (from 0) and column id or title. A cell of a column SAP_MASK_FIELDS lists is learned: a check of it hides it, and what it is compared with. */
  async cell(row: number, col: string): Promise<string> {
    const v = await this.cellText(row, col);
    if (masker().listedCell(this.id, col)) masker().learn(v);
    return v;
  }

  private async cellText(row: number, col: string): Promise<string> {
    // A row already on screen is read as it is: asking for a range scrolls, a round trip of seconds on Web GUI.
    let g = await this.loadedState();
    let r = g.rows.find((x) => x.n === row);
    const asked = !r;
    if (!r) {
      g = await this.loadedState({ from: row, to: row });
      r = g.rows.find((x) => x.n === row);
    }
    if (!r) throw new Error(`${this} has no row ${row}.`);
    const i = columnOf(g, col);
    if (i >= 0) return r.cells[i] ?? "";
    // A compact view leaves out columns (past the first 15, blank in the rows shown): a read of rows has them all.
    if (!asked) {
      g = await this.loadedState({ from: row, to: row });
      const j = columnOf(g, col);
      if (j >= 0) return g.rows.find((x) => x.n === row)?.cells[j] ?? "";
    }
    throw new Error(`${this} has no column "${col}" (columns: ${[...g.columns, ...g.titles].join(", ") || "none named"}).`);
  }

  private grid(how: string, row: number, col?: string, more: Partial<Action> = {}): Promise<string> {
    return this.sap.act({ ...more, do: "grid", id: this.id, row, ...(col ? { col } : {}), how });
  }
  /** Selects a row. */
  selectRow(row: number): Promise<string> {
    return this.sap.select(this.id, { row });
  }
  /** Double-clicks a cell (opens the document behind it on most reports). */
  double(row: number, col: string): Promise<string> {
    return this.grid("double", row, col);
  }
  /** Types into a cell of a grid that takes input. */
  setCell(row: number, col: string, value: string): Promise<string> {
    return this.sap.set(this.id, value, { row, col });
  }
  scroll(to: number | string): Promise<string> {
    return this.sap.scroll(this.id, to);
  }
}

/**
 * A row of a grid or table named by its cells (`sap.grid(id).row({ MATNR: "M-08" })`). Found fresh each time it is
 * used, so it is the same row after sorting or new lines; an action on it runs through the guard with that row's
 * number. No row or several rows with these cells: an error, nothing is done.
 */
export class RowLocator {
  readonly kind = "row";
  constructor(
    readonly grid: GridLocator,
    readonly key: RowKey,
  ) {}

  toString(): string {
    return `row ${keyText(this.key)} of ${this.grid}`;
  }

  /** The row's number now (from 0, in the whole control). Throws when no row or several rows have these cells. */
  async index(): Promise<number> {
    const f = await this.grid.where(this.key);
    try {
      return oneRow(f, `${this.grid}`, this.key);
    } catch (e) {
      throw new Error(`${(e as Error).message}. Nothing was done.`);
    }
  }

  /** How many rows have these cells (among the rows read: see rowsWhere). Throws when the rows have not loaded by the session's timeout. */
  async count(): Promise<number> {
    return this.grid.sap.asks(async () => {
      const f = await this.grid.where(this.key);
      if (f.loaded === false) throw new Error(`${this.grid} has not loaded its rows yet (waited ${this.grid.sap.timeout} ms), so the rows with ${keyText(this.key)} could not be counted: ${notLoadedTodo("")}.`);
      return f.rows.length;
    });
  }

  /** One cell of the row, by column id or title. */
  async cell(col: string): Promise<string> {
    return this.grid.cell(await this.index(), col);
  }

  /** Any action on the row: `id` defaults to the grid's; "row" is the row's number now. */
  async act(action: Action): Promise<string> {
    const row = await this.index();
    return this.grid.sap.act({ ...action, id: action.id ?? this.grid.id, row });
  }
  /** Selects the row. */
  select(): Promise<string> {
    return this.act({ do: "select" });
  }
  /** Double-clicks one of its cells (opens the document behind it on most reports). */
  double(col: string): Promise<string> {
    return this.act({ do: "grid", col, how: "double" });
  }
  /** Types into one of its cells. */
  setCell(col: string, value: string): Promise<string> {
    return this.act({ do: "set", col, value });
  }
}

export interface StatusState {
  /** S success, I information, W warning, E error, A abort; undefined when the view does not say. */
  type?: string;
  text: string;
  /**
   * SAP was still working on a step when the wait for it was over: the message is the one from before that step.
   * @experimental
   */
  working?: true;
}

export class StatusLocator {
  readonly kind = "status";
  constructor(readonly sap: Sap) {}

  toString(): string {
    return "status bar";
  }

  /** @experimental */
  on(screen: ParsedScreen): StatusState {
    return { ...(screen.status?.type ? { type: screen.status.type } : {}), text: screen.status?.text ?? "", ...(stillWorking(screen.text) ? { working: true } : {}) };
  }

  async state(): Promise<StatusState> {
    return this.on(await this.sap.screen());
  }

  async text(): Promise<string> {
    return (await this.state()).text;
  }

  async type(): Promise<string | undefined> {
    return (await this.state()).type;
  }
}

/** No button has the label, and these have not loaded theirs: what a reader says instead of "not there". */
const unloadedButtons = (b: ButtonLocator, unloaded: Control[], waited?: number): string =>
  `no button has the label "${b.label}" now, and ${unloaded.map((c) => c.id).join(", ")} ${unloaded.length === 1 ? "has not loaded its label yet" : "have not loaded their labels yet"}${waited !== undefined ? ` (waited ${waited} ms)` : ""}, so whether ${b} is there is not known: ${notLoadedTodo(unloaded.map((c) => c.rest).join(" "))}.`;

/**
 * A button named by its label: what code presses when the id is only a
 * number in a toolbar (`wnd[0]/tbar[1]/btn[0]`), which another screen or a
 * popup gives to another button. Found fresh each time it is used.
 */
export class ButtonLocator {
  readonly kind = "button";
  constructor(
    readonly sap: Sap,
    readonly label: string,
  ) {}

  toString(): string {
    return `button "${this.label}"`;
  }

  /**
   * The button on this screen; throws when no button or several have this label, or when none has it and a button's label has not loaded.
   * @experimental
   */
  find(screen: ParsedScreen): Control {
    const r = findButton(screen, this.label);
    if (r.several) throw new Error(`${this} names ${r.several.length} buttons on this screen (${r.several.map((c) => `${c.id} "${c.label}"`).join(", ")}): use sap.press with one of these ids.`);
    if (r.unloaded) throw new Error(unloadedButtons(this, r.unloaded));
    if (!r.control) {
      const labels = screen.controls.filter((c) => c.type === "button" && c.label).map((c) => `"${c.label}"`);
      throw new Error(`${this} is not on the screen${labels.length ? ` (buttons: ${labels.slice(0, 15).join(", ")})` : ""}.`);
    }
    return r.control;
  }

  /** The screen, read again while no button has the label and a button's label has not loaded, up to the session's timeout. */
  private async screenFor(): Promise<{ screen: ParsedScreen; found: ReturnType<typeof findButton> }> {
    const until = Date.now() + this.sap.timeout;
    for (;;) {
      const screen = await this.sap.screen();
      const found = findButton(screen, this.label);
      if (!found.unloaded || Date.now() >= until) return { screen, found };
      await pause();
    }
  }

  /** Is exactly one such button found? Throws when none is and a button's label has not loaded by the session's timeout. */
  async exists(): Promise<boolean> {
    return this.sap.asks(async () => {
      const { found } = await this.screenFor();
      if (found.unloaded) throw new Error(unloadedButtons(this, found.unloaded, this.sap.timeout));
      return !!found.control;
    });
  }

  /** Presses it, through the guard like any action. */
  async press(): Promise<string> {
    const { screen, found } = await this.screenFor();
    if (found.unloaded) throw new Error(unloadedButtons(this, found.unloaded, this.sap.timeout));
    const c = this.find(screen);
    // On the DIAG method a toolbar button is its key (record/replay/popups.ts pressOf).
    return this.sap.act(c.vkey !== undefined && !c.id.startsWith("wnd[") ? { do: "key", key: c.vkey } : { do: "press", id: c.id });
  }
}
