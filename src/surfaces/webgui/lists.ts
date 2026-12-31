/**
 * Grids, table controls, trees, lists and dropdowns: scrolling to a row,
 * selecting rows, and the entries of a dropdown.
 */
import type { Locator } from "playwright-core";
import { isTableCell, parentId, lastSegment } from "../../core/ids.js";
import { matchNamed } from "../../core/match.js";
import { lookCall, ROW_CAP } from "../../core/reads.js";
import { CELL_ROW_KINDS, CELL_ROW_VERBS, cellColRefusal, cellRowRefusal, NO_ROW_SELECTOR } from "../../guard/action.js";
import type { Sideways } from "../../view/rows.js";
import { type Action, ActionError } from "../../core/types.js";
import { cssId, clean, entryFor, evalLs, locate } from "./controls.js";
import { freshView, kindIn, look } from "./screen.js";
import type { WebGuiSession } from "./session.js";
import { comboEntries } from "./page/entries.js";
import { type MarkedControl, markSelector } from "./page/control.js";
import { markRow, type Scrolled, scrollControl } from "./page/grid.js";
import { nodeLine } from "./page/tree.js";

/** A page function's answer for a row that is not drawn. */
export const notOnScreen = (r: unknown): boolean => typeof r === "string" && / is not on screen$/.test(r);

/** "(scrolled to it: rows 40 to 59 of 300 are shown)" */
export const scrolledNote = (sc: Scrolled): string => ` (scrolled to it: rows ${sc.first} to ${Math.min(sc.first + sc.visible, sc.total) - 1} of ${sc.total} are shown)`;

/** This Web GUI gives no access to a control's scrollbar object: it moves only by its page areas ("next", "prev"). */
export class NoScrollbar extends ActionError {}

/** The control's scrollbar is there, but where it is or how far it goes could not be read: nothing was scrolled. */
export class UnreadScrollbar extends NoScrollbar {}

/** Moves a grid, table control, tree or list to a row and waits for the rows. */
export async function scrollTo(session: WebGuiSession, sid: string, to: number | string, px?: number): Promise<Scrolled | string> {
  let r: Scrolled | string = "";
  await session.roundtrip(async () => {
    r = await evalLs(session, scrollControl, px === undefined ? { sid, to } : { sid, to, px });
    if (typeof r !== "string" && !r.moved) {
      // No access to the scrollbar object in this Web GUI: its page areas still take a click.
      if (to !== "next" && to !== "prev") throw new NoScrollbar(`This Web GUI does not let the server move ${sid} to a row: scroll with "to":"next" or "prev".`);
      await session.frame.locator(cssId(`${r.bar}-${to === "next" ? "bar" : "spc"}`)).click({ position: { x: 5, y: 5 }, timeout: 5000 });
    }
  }, 600);
  const done = r as Scrolled | string;
  if (typeof done === "string") {
    if (/^the scrollbar of .* could not be read/.test(done))
      throw new UnreadScrollbar(`The scrollbar of ${sid} could not be read, so ${sid} was not scrolled. sap_look with id "${sid}" (no "rows") shows its rows on the screen now.`);
    if (!done.startsWith("all rows")) throw new ActionError(done);
    // More rows than the view shows (ROW_CAP): the read that gives the others.
    const n = /\(0 to (\d+)\): nothing to scroll$/.exec(done)?.[1];
    return n && Number(n) >= ROW_CAP ? `${done}; ${lookCall(sid, ROW_CAP, Number(n))} reads the rest` : done;
  }
  if (typeof to === "string" && /^(right|left|rightmost|leftmost)$/.test(to)) return done;
  // Where it is now: the end of the list stops a scroll short of the row asked for.
  const now = await evalLs(session, scrollControl, { sid, to: "here" }).catch(() => "");
  return typeof now === "string" ? done : { ...done, aimed: done.aimed ?? done.first, first: now.from };
}

/**
 * Runs in the page, on a cell of a table control: how far, in pixels, the table must move sideways for the whole
 * cell to show (below 0: to the left), else 0. Web GUI scrolls a table control's columns sideways by pixels in a box
 * that hides what overflows it: a cell cut off at its left edge lies under the fixed columns and takes no click,
 * and no scrolling of the page brings it out (ME21N's Purchase Req. on S/4HANA, SAP-202).
 */
export function cellShift(el: Element): number {
  const tbl = el.closest("[data-ls*=\"Type:'GuiTableControl'\"]");
  const cell = el.closest("td") ?? el;
  if (!tbl || !tbl.contains(cell)) return 0;
  let left = -Infinity;
  let right = Infinity;
  for (let p = cell.parentElement; p && p !== tbl; p = p.parentElement) {
    const x = getComputedStyle(p).overflowX;
    if (x !== "hidden" && x !== "clip") continue;
    const r = p.getBoundingClientRect();
    left = Math.max(left, r.left);
    right = Math.min(right, r.right);
  }
  const r = cell.getBoundingClientRect();
  if (!(r.width > 0) || left === -Infinity || right - left < 1) return 0;
  if (r.left < left - 1) return Math.floor(r.left - left);
  if (r.right > right + 1) return Math.ceil(Math.min(r.right - right, r.left - left));
  return 0;
}

/** What an answer adds when a cell's table was moved sideways to show it (cellIntoView). */
export const SIDEWAYS_NOTE = " (scrolled sideways to the column)";

/**
 * Moves the table of cell `id` sideways until the whole cell shows (cellShift), as a person drags the scrollbar
 * before typing into a cell cut off at the edge; nothing is clicked. SIDEWAYS_NOTE when it moved, else "" (not a
 * cell of a table control, already in view, or the table does not move).
 */
export async function cellIntoView(session: WebGuiSession, id: string): Promise<string> {
  // Only a cell's id ends in [col,row]: other controls are not looked up.
  if (!/\[\d+,\d+\]$/.test(id.trim())) return "";
  let moved = false;
  for (let i = 0; i < 4; i++) {
    const found = await locate(session, id).catch(() => undefined);
    if (!found || !isTableCell(found.c.sid)) break;
    const dx = await session.answer(found.loc.evaluate(cellShift)).catch(() => 0);
    if (!dx) break;
    const r = await scrollTo(session, parentId(found.c.sid), dx < 0 ? "left" : "right", Math.abs(dx)).catch(() => "");
    if (typeof r === "string" || r.first === r.from) break;
    moved = true;
  }
  return moved ? SIDEWAYS_NOTE : "";
}

/**
 * Scrolls screen row `row` of table control `sid` (its cells' row, from 0)
 * to the top of the page's view when it is outside it; the table itself
 * when the row has no cell. The reader reads only the cells in the page's
 * view (page/look.ts): XD01's Taxes table, half below the bottom of the page,
 * showed rows 0 to 2 of 13 (bench MD-01, Web GUI ECC, 2026-12-05). True
 * when the page moved. Anything but a table control is left alone.
 */
export async function tableIntoView(session: WebGuiSession, sid: string, row = 0): Promise<boolean> {
  const found = await locate(session, sid).catch(() => undefined);
  if (found?.c.type !== "GuiTableControl") return false;
  return session
    .answer(found.loc.evaluate((el, k) => {
      const cellRow = new RegExp(`\\[\\d+,${k}\\]'`);
      const cell = Array.from(el.querySelectorAll("[data-ls],[lsdata]")).find((c) => cellRow.test(c.getAttribute("data-ls") ?? c.getAttribute("lsdata") ?? ""));
      const target = cell?.closest("tr") ?? cell ?? el;
      const before = target.getBoundingClientRect();
      if (before.top >= 0 && before.bottom <= innerHeight) return false;
      target.scrollIntoView({ block: "start", inline: "nearest" });
      return Math.abs(target.getBoundingClientRect().top - before.top) > 1;
    }, Math.max(0, row)))
    .catch(() => false);
}

/**
 * Marks a row with `mark` (a page function), scrolling it into view first
 * when it is not drawn. The rows are drawn a moment after the scroll's round
 * trip: the mark is tried again for up to 2 s.
 */
export async function markScrolled<A, R>(session: WebGuiSession, sid: string, row: number, mark: (a: A) => R, target: A, first: R): Promise<{ r: R; scrolled: string }> {
  const sc = await scrollTo(session, sid, row);
  if (typeof sc === "string") return { r: first, scrolled: "" };
  let r = first;
  for (let i = 0; i < 10; i++) {
    r = await evalLs(session, mark, target);
    if (!notOnScreen(r)) break;
    await session.page.waitForTimeout(200);
  }
  return { r, scrolled: scrolledNote(sc) };
}

/**
 * Marks node `node` of tree `sid` (markRow) after scrolling the tree to it:
 * the node's line is found among the nodes the page knows, drawn or not,
 * and the tree scrolled so that it shows. The rows are drawn a moment after
 * the scroll's round trip: the mark is tried again for up to 2 s. `first`
 * is given back when the tree does not know the node or does not scroll.
 */
export async function nodeIntoView(session: WebGuiSession, sid: string, node: string, target: Parameters<typeof markRow>[0], first: string): Promise<{ r: string; scrolled: string }> {
  const at = target.line ?? (await evalLs(session, nodeLine, { sid, node }).catch(() => ""));
  if (typeof at !== "number") return { r: first, scrolled: "" };
  const sc = await scrollTo(session, sid, at).catch(() => "");
  if (typeof sc === "string") return { r: first, scrolled: "" };
  let r = first;
  for (let i = 0; i < 10; i++) {
    r = await evalLs(session, markRow, target);
    if (r === "ok" || !(notOnScreen(r) || r.startsWith("no node "))) break;
    await session.page.waitForTimeout(200);
  }
  return { r, scrolled: ` (scrolled ${sid} to it: rows ${sc.first} to ${Math.min(sc.first + sc.visible, sc.total) - 1} of ${sc.total} on screen)` };
}

/** The most a row takes to show that its selector was clicked: after this long the click did not change it. */
const SELECTION_SHOWN_MS = 2000;

/** Where a table control of the view is scrolled to, how many rows it shows and has: from its line. */
export function tableAt(view: string, sid: string): { first: number; visible: number | undefined; total: number | undefined } | undefined {
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  table  `));
  if (!line) return undefined;
  const num = (re: RegExp) => {
    const m = re.exec(line)?.[1];
    return m === undefined ? undefined : Number(m);
  };
  return { first: num(/\(visible [^)]*\bfirst (\d+)\)/) ?? 0, visible: num(/\(visible (\d+)/), total: num(/ {2}table {2}rows (\d+)/) };
}

/**
 * The screen row of row `row` of a table control (numbered in the whole
 * table, as the view prints it): the table is scrolled to the row first
 * when it is not on the screen. A table control's cells and row selectors
 * count rows on the screen; the agent counts them as the view does (MM03:
 * "select row 12" selected the row the view called 22, live 2026-11-23).
 */
export async function tableScreenRow(session: WebGuiSession, sid: string, row: number): Promise<{ vrow: number; first: number; view: string; scrolled: string }> {
  if (!Number.isInteger(row) || row < 0) throw new ActionError(`"row" is a row number from 0, as the view numbers the rows of ${sid} (in the whole table).`);
  let view = await freshView(session);
  let at = tableAt(view, sid);
  if (!at) throw new ActionError(`No table control ${sid} on this screen.`);
  if (at.total !== undefined && row >= at.total) throw new ActionError(`row ${row}: ${sid} has ${at.total} rows (0 to ${at.total - 1}).`);
  let scrolled = "";
  // A scrollbar that does not say how many rows show ("visible ?": the value list of a characteristic in VA21, live
  // 2026-12-19): the rows up to the last one the view has cells for are taken as shown, and a row after them is
  // scrolled to. Else a row below the screen was taken as shown, and its cell was not found. Rows with no cell on
  // screen (blank read-only cells, columns scrolled out sideways) may still be shown: after the scroll the rows shown
  // are the scrollbar's page, and a table with no scrollbar has every row drawn; the action then says what the row has.
  const drawn = (v: string) => {
    const rows = v.split("\n").flatMap((l) => {
      const m = TABLE_CELL.exec(l);
      return m && m[1] === sid ? [Number(m[5])] : [];
    });
    return rows.length ? Math.max(...rows) + 1 : undefined;
  };
  const shown = (a: NonNullable<typeof at>, visible: number | undefined) => row >= a.first && (visible === undefined || row < a.first + visible);
  if (!shown(at, at.visible ?? drawn(view))) {
    const sc = await scrollTo(session, sid, row);
    view = await look(session);
    at = tableAt(view, sid) ?? at;
    if (typeof sc !== "string") scrolled = scrolledNote({ ...sc, first: at.first });
    const n = at.visible ?? (typeof sc === "string" ? undefined : sc.visible);
    if (!shown(at, n)) throw new ActionError(`row ${row} of ${sid} could not be scrolled into view (the table shows rows ${at.first} to ${at.first + (n ?? 1) - 1}).`);
  }
  return { vrow: row - at.first, first: at.first, view, scrolled };
}

/**
 * Selects (or deselects) a row of a grid, table control or value-help list
 * by its row selector, the button at the left of the row, as a person
 * clicks it; and reads the state back. `row` is the number the view prints:
 * in the whole list for a grid, in the whole table for a table control. A
 * row that is not drawn is scrolled to first.
 */
export async function selectRow(session: WebGuiSession, sid: string, row: number, on: boolean): Promise<string> {
  const table = kindIn(await freshView(session), sid) === "table";
  let scrolled = "";
  let target = { sid, row };
  if (table) {
    const at = await tableScreenRow(session, sid, row);
    scrolled = at.scrolled;
    target = { sid, row: at.vrow };
  }
  let r = await evalLs(session, markSelector, target);
  if (notOnScreen(r) && !table) ({ r, scrolled } = await markScrolled(session, sid, row, markSelector, target, r));
  if (typeof r === "string") throw new ActionError(notOnScreen(r) ? `row ${row} of ${sid} is not on screen: scroll it into view.` : / has no row selector\)$/.test(r) ? `${r}. ${NO_ROW_SELECTOR}` : r);
  if (r.selected === on) return `row ${row} of ${sid} was already ${on ? "selected" : "not selected"}: nothing changed${scrolled}`;
  await session.roundtrip(async () => {
    await session.frame.locator("[data-sap-act='selector']").first().click({ timeout: 10000 });
    // The row shows the selection a moment after the click: a table control marks it in the page about
    // 350 ms later and sends nothing (measured on ECC), a grid after its round trip. The row itself is the signal.
    const t0 = Date.now();
    while (Date.now() - t0 < SELECTION_SHOWN_MS) {
      const r = await evalLs(session, markSelector, target).catch(() => "");
      if (typeof r !== "string" && r.selected === on) break;
      await session.page.waitForTimeout(session.pollMs);
    }
  }, 800);
  const now = await evalLs(session, markSelector, target).catch(() => "");
  if (typeof now !== "string" && now.selected !== on)
    throw new ActionError(`row ${row} of ${sid} is still ${now.selected ? "selected" : "not selected"}: the click on its row selector did not change it. Look at the screen.`);
  // Selecting a row adds it to the rows already selected, as a click on a row selector does in SAP: said, so
  // a function on "the selected row" is not run on more rows than meant (live 2026-11-23: rows 0 and 1 both selected).
  const others = on ? othersSelected(await look(session).catch(() => ""), sid, row) : [];
  const also = others.length ? ` (row${others.length === 1 ? "" : "s"} ${others.join(",")} ${others.length === 1 ? "is" : "are"} selected too: {"do":"select","id":"${sid}","row":N,"value":false} clears one)` : "";
  return `${on ? "selected" : "deselected"} row ${row} of ${sid}${scrolled}${also}`;
}

/** The rows of table `sid` the view names as selected, other than `row`. */
export function othersSelected(view: string, sid: string, row: number): number[] {
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  `)) ?? "";
  return (/; selected rows ([\d,]+)/.exec(line)?.[1] ?? "").split(",").filter(Boolean).map(Number).filter((n) => n !== row);
}

/** The visible entries of an open list, as key and text. */
async function listed(session: WebGuiSession, items: Locator): Promise<{ key: string; text: string }[]> {
  // One round trip for the whole list (two per entry before).
  // The key as comboEntries reads it: data-itemkey, else lsdata key 3 or 1.
  const raw = await session.answer(items.evaluateAll((els) =>
    els.map((e) => {
      const ls = e.getAttribute("data-ls") ?? e.getAttribute("lsdata") ?? "";
      const k = (n: number) => (new RegExp(`[{,]${n}:'((?:[^'\\\\]|\\\\.)*)'`).exec(ls)?.[1] ?? "").replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, "$1");
      return { key: e.getAttribute("data-itemkey") ?? (k(3) || k(1)), text: (e as HTMLElement).innerText ?? "" };
    }),
  ));
  return raw.map((e) => ({ key: e.key, text: clean(e.text) }));
}

/** Every entry of a dropdown: from the page when it holds them, else by opening the list and closing it again. */
export async function entriesOf(session: WebGuiSession, sid: string): Promise<{ key: string; text: string }[]> {
  const held = await evalLs(session, comboEntries, sid);
  if (typeof held === "string") throw new ActionError(held);
  if (held.length) return held;
  const { loc } = await locate(session, sid);
  await loc.click();
  // Not tuned: the time the list takes to open.
  await session.page.waitForTimeout(session.uiWait(400));
  const out = await listed(session, session.frame.locator("[ct='LIB_I'],[role='option']").filter({ visible: true }));
  // Escape closes the open list; with no list open it would be Cancel (F12), so it is sent only to a list.
  if (out.length > 0) await session.pressKey("Escape");
  await session.page.waitForTimeout(session.uiWait(150));
  return out;
}

/** The entry a dropdown shows now, read from its input: "" when it cannot be read. */
async function comboShown(loc: Locator): Promise<string> {
  // An input; in an S/4HANA table control a text box span (ct CB), whose text is the entry shown.
  return clean(await loc.inputValue().catch(() => loc.innerText({ timeout: 2000 }).catch(() => "")));
}

/** The key of the entry a dropdown holds, as the server drew it (ECC: lsdata key 3; S/4HANA 2025: key 4, key 3 names the field): "" when it cannot be read. */
async function comboKey(session: WebGuiSession, loc: Locator): Promise<string> {
  return session
    .answer(loc.evaluate((e) => {
      const ls = e.getAttribute("data-ls") ?? "";
      const k = (n: number) => (new RegExp(`[{,]${n}:'((?:[^'\\\\]|\\\\.)*)'`).exec(ls)?.[1] ?? "").replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, "$1");
      const k3 = k(3);
      // S/4HANA: key 3 names the field (VBAK-LIFSKSAPMV45A) or the list box the input controls (PA_LANGURSICFTREE_ei).
      return /^[A-Z0-9_/]+-[A-Z0-9_]+/.test(k3) || (!!k3 && e.getAttribute("aria-controls") === k3) ? k(4) : k3;
    }))
    .catch(() => "");
}

/**
 * The entry of an open dropdown list that `wanted` names: its key, its whole text, or the one text that starts with it
 * at a word's end ("F2" for "F2 Invoice"), each only when one entry has it; else as entryFor matches (a blank entry,
 * key:text, whole words of one text). A string says why none is chosen: several fit, or none.
 */
export function entryIndex(sid: string, entries: { key: string; text: string }[], wanted: unknown): number | string {
  type Entry = { key: string; text: string };
  const want = clean(String(wanted ?? "")).toLowerCase();
  const low = (s: string) => clean(s).toLowerCase();
  const fits: ((e: Entry) => boolean)[] = [(e) => low(e.key) === want, (e) => low(e.text) === want, (e) => low(e.text).startsWith(`${want} `)];
  for (const fit of want ? fits : []) {
    const all = entries.flatMap((e, i) => (fit(e) ? [i] : []));
    if (all.length === 1 && all[0] !== undefined) return all[0];
  }
  const e = entryFor(sid, entries, wanted);
  return typeof e === "string" ? e : entries.findIndex((x) => x.key === e.key && x.text === e.text);
}

/**
 * Chooses an entry of a dropdown, by key or by shown text (whole, then the
 * start, then a part), from the dropdown's own list; and answers with what
 * the dropdown shows after.
 */
export async function chooseEntry(session: WebGuiSession, c: MarkedControl, loc: Locator, wanted: unknown): Promise<string> {
  const page = session.page;
  const f = session.frame;
  // This dropdown's own list box (ECC: lsdata key 2; S/4HANA 2025: aria-controls): other dropdowns' lists stay out.
  const listId = await session
    .answer(loc.evaluate((e) => {
      const ls = e.getAttribute("data-ls") ?? "";
      const k3 = /[{,]3:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "";
      const controls = e.getAttribute("aria-controls");
      if ((/^[A-Z0-9_/]+-[A-Z0-9_]+/.test(k3) || (!!k3 && controls === k3)) && controls) return controls;
      const k2 = /[{,]2:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "";
      return k2.replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, "$1") || e.getAttribute("aria-controls") || "";
    }))
    .catch(() => "");
  const items = (listId ? f.locator(cssId(listId)).locator("[ct='LIB_I'],[role='option']") : f.locator("[ct='LIB_I'],[role='option']")).filter({ visible: true });
  const before = await comboShown(loc);
  await loc.click();
  // Not tuned: the time the list takes to open (and to load its entries).
  await page.waitForTimeout(session.uiWait(300));
  // Some lists open from the arrow next to the field (a field without an id has none to find: no click waited for).
  const own = await loc.getAttribute("id").catch(() => null);
  if (own && !(await session.answer(items.count()))) {
    await f.locator(cssId(`${own}-btn`)).first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(session.uiWait(300));
  }
  const entries = await listed(session, items);
  const idx = entries.length ? entryIndex(c.sid, entries, wanted) : -1;
  if (typeof idx === "string" || idx < 0) {
    // Escape closes the open list; with no list open it would be Cancel (F12).
    if (entries.length > 0) await session.pressKey("Escape");
    throw new ActionError(typeof idx === "string" ? idx : `the list of ${c.sid} did not open, so nothing was chosen. Look at the screen.`);
  }
  const chosen = clean(await items.nth(idx).innerText());
  const key = entries[idx]?.key ?? "";
  // Entries may share a text (VF01 on S/4HANA: G2 and JGL are both "Credit Memo"): "already chosen" only for the same key.
  const beforeKey = await comboKey(session, loc);
  await session.roundtrip(() => items.nth(idx).click(), 800);
  // The answer says what the dropdown shows now, not what was asked for (the screen may have been drawn again).
  const again = await locate(session, c.sid).catch(() => undefined);
  const after = again ? await comboShown(again.loc) : "";
  // The entry chosen, by its key, for the reader (page/look.ts) until SAP draws the dropdown again: its text alone may name two.
  const mark = async () => {
    if (again && after)
      await session
        .answer(again.loc.evaluate(
          (e, a) => {
            e.setAttribute("data-sapui-chosen", a.key);
            e.setAttribute("data-sapui-text", a.after);
            e.setAttribute("data-sapui-drawn", e.getAttribute("data-ls") ?? "");
            // A later choice in the page (a click in the list, a key on the input) is not this server's: the mark goes.
            const drop = () => {
              for (const n of ["data-sapui-chosen", "data-sapui-text", "data-sapui-drawn"]) e.removeAttribute(n);
              for (const [t, ev] of on) t.removeEventListener(ev, drop, true);
            };
            const ls = e.getAttribute("data-ls") ?? e.getAttribute("lsdata") ?? "";
            const lb = document.getElementById(e.getAttribute("aria-controls") ?? "") ?? document.getElementById(/[{,]2:'([^']*)'/.exec(ls)?.[1] ?? "");
            const on: [EventTarget, string][] = [
              ...["keydown", "input", "change"].map((ev): [EventTarget, string] => [e, ev]),
              ...(lb ? ["mousedown", "click"].map((ev): [EventTarget, string] => [lb, ev]) : []),
            ];
            for (const [t, ev] of on) t.addEventListener(ev, drop, true);
          },
          { key, after },
        ))
        .catch(() => {});
  };
  // SAP may show the chosen entry under another text (a role taken up shows as "Customer (New)"): the key says which entry it is.
  if (after && after !== chosen && key && again && (await comboKey(session, again.loc)) === key) return `${c.sid} = ${key} ${after} (chosen as "${chosen}"; SAP shows it as "${after}")`;
  // The list may show an entry by its key alone ("F2") and the field by key and text ("F2 Invoice"), or the other
  // way round: the entry is in the field when one starts with the other at a word's end.
  const same = (a: string, b: string) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
  if (after && after !== chosen && same(after, chosen)) {
    await mark();
    return `${c.sid} = ${key && !after.startsWith(key) ? `${key} ` : ""}${after}${before === after && (!beforeKey || !key || beforeKey === key) ? " (it was already chosen)" : ""}`;
  }
  if (after && after !== chosen) throw new ActionError(`${c.sid} shows "${after}" after choosing "${chosen}" (it showed "${before}" before): SAP did not take the entry. Look at the screen.`);
  await mark();
  return `${c.sid} = ${key ? `${key} ` : ""}${chosen}${before === chosen && (!beforeKey || !key || beforeKey === key) ? " (it was already chosen)" : ""}`;
}

/** A cell of a table control in the full view: "<table>/<ctl><NAME>[c,r]  <kind>  ...". */
const TABLE_CELL = /^(.+)\/([a-z]+)((?:[^/[\s]|\/(?![a-z]))+)\[(\d+),(\d+)\] {2}(\S+)/;
const norm = (s: string) => s.replace(/\s+/g, " ").replace(/^ | $/g, "").toLowerCase();

/**
 * The column a "col" names in a table control of the full view: its number
 * (from 0, as the legend counts), its field name ("RV45A-MABNR", "MABNR",
 * or the whole cell prefix "ctxtRV45A-MABNR") or its title ("Material").
 * Throws, naming the columns, when none fits.
 */
export function tableColumn(view: string, sid: string, col: unknown): number {
  const lines = view.split("\n");
  const head = lines.find((l) => l.startsWith(`${sid}  table  `)) ?? "";
  const titles = head.includes("columns: ") ? (head.split("columns: ")[1] ?? "").split(" | ").map((t) => t.replace(/^ +| +$/g, "")) : [];
  const cells = lines.flatMap((l) => {
    const m = TABLE_CELL.exec(l);
    return m && m[1] === sid ? [{ ctl: m[2] ?? "", name: m[3] ?? "", c: Number(m[4]) }] : [];
  });
  const raw = typeof col === "number" ? String(col) : typeof col === "string" ? col.replace(/^ +| +$/g, "") : "";
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n < titles.length || cells.some((x) => x.c === n)) return n;
  } else if (raw) {
    const want = raw.toLowerCase();
    const field = cells.find((x) => `${x.ctl}${x.name}`.toLowerCase() === want || x.name.toLowerCase() === want || x.name.toLowerCase().endsWith(`-${want}`));
    if (field) return field.c;
    const title = titles.findIndex((t) => norm(t) === norm(raw));
    if (title >= 0) return title;
  }
  const fields = new Map(cells.map((x) => [x.c, `${x.ctl}${x.name}`]));
  const known = titles.length ? titles.map((t, i) => `${i} ${t || "?"}${fields.has(i) ? `=${fields.get(i)}` : ""}`) : [...fields].sort((a, b) => a[0] - b[0]).map(([i, f]) => `${i}=${f}`);
  throw new ActionError(`${sid} has no column "${raw}". "col" is a column number, title or field name: ${known.join(", ")}.`);
}

/** A cell named by its own id with a "row": acted on as it is ("same"), or the cell of that row in its column. */
export type CellRowIn = { same: true } | { table: string; col: number; row: number; at: number; field: string; kind: string };

/**
 * A table control's cell named by its full id (its row counted on the screen) with a "row" (counted in the whole
 * table, as the view numbers rows), as SAP GUI's cellRow (surfaces/sapgui/table.ts): "same" when "row" is the cell's own row;
 * else its column and the row to act on once scrolled to (#236). Refused when "col" names another column, or when
 * the cell is a button and "row" another row. Undefined when the id names no cell of a table control of the view, or
 * the verb acts on no cell (CELL_ROW_VERBS: a key or an okcode with a cell id and a row is not scrolled first).
 */
export function cellRowIn(view: string, id: string, a: Action): CellRowIn | undefined {
  if (a.row === undefined || a.row === null || !CELL_ROW_VERBS.test(String(a.do))) return undefined;
  const line = view.split("\n").find((l) => l.startsWith(`${id}  `));
  const m = line ? TABLE_CELL.exec(line) : null;
  if (!m) return undefined;
  const table = m[1] ?? "";
  const at = tableAt(view, table);
  if (!at) return undefined;
  const row = Number(a.row);
  if (!Number.isInteger(row) || row < 0) throw new ActionError(`"row" is a row number from 0, as the view numbers the rows of ${table} (in the whole table).`);
  const col = Number(m[4]);
  if (a.col !== undefined && a.col !== null && String(a.col) !== "") {
    const n = tableColumn(view, table, a.col);
    if (n !== col) throw new ActionError(cellColRefusal(id, a.col, n, col));
  }
  const own = at.first + Number(m[5]);
  if (row === own) return { same: true };
  if (at.total !== undefined && row >= at.total) throw new ActionError(`row ${row}: ${table} has ${at.total} rows (0 to ${at.total - 1}).`);
  const kind = m[6] ?? "";
  if (!CELL_ROW_KINDS.has(kind)) throw new ActionError(cellRowRefusal(id, kind, table, own, row));
  return { table, col, row, at: own, field: `${m[2] ?? ""}${m[3] ?? ""}`, kind };
}

/**
 * The id of the cell of a table control at screen row `vrow` in the column
 * "col" names, from the full view; the cell id form is named when the row
 * has no cell there.
 */
export function tableCellId(view: string, sid: string, vrow: number, col: unknown, row = vrow): string {
  const c = tableColumn(view, sid, col);
  const lines = view.split("\n");
  const inCol = lines.flatMap((l) => {
    const m = TABLE_CELL.exec(l);
    return m && m[1] === sid && Number(m[4]) === c ? [{ id: l.split("  ", 1)[0] ?? "", ctl: m[2] ?? "", name: m[3] ?? "", r: Number(m[5]) }] : [];
  });
  const hit = inCol.find((x) => x.r === vrow);
  if (hit) return hit.id;
  const like = inCol[0];
  throw new ActionError(
    `row ${row} of ${sid} has no cell in column ${c} on the screen (an empty row that takes no input, or a column scrolled out sideways).${like ? ` Its cell id would be ${sid}/${like.ctl}${like.name}[${c},${vrow}] (a cell id counts rows on the screen).` : ""}`,
  );
}

/**
 * The cell of table control `sid` at screen row `vrow` in column `col`; a
 * column scrolled out sideways is scrolled to first (ME21N "Plnt" behind
 * 14 columns, live 2026-11-23: the set failed). Nothing is clicked: the
 * table moves by its horizontal scrollbar. Throws as tableCellId when the
 * column cannot be brought onto the screen.
 */
export async function tableCellScrolled(session: WebGuiSession, view: string, sid: string, vrow: number, col: unknown, row: number): Promise<{ cell: string; view: string; sideways: string }> {
  try {
    return { cell: tableCellId(view, sid, vrow, col, row), view, sideways: "" };
  } catch (e) {
    const c = tableColumn(view, sid, col);
    let now = view;
    for (let i = 0; i < 12; i++) {
      const shown = now.split("\n").flatMap((l) => {
        const m = TABLE_CELL.exec(l);
        return m && m[1] === sid ? [Number(m[4])] : [];
      });
      // The column is on the screen (the row has no cell there: an empty row), or nothing tells the way.
      if (!shown.length || shown.includes(c)) break;
      const r = await scrollTo(session, sid, c > Math.max(...shown) ? "right" : "left");
      if (typeof r === "string" || r.first === r.from) break;
      now = await look(session);
      try {
        return { cell: tableCellId(now, sid, vrow, col, row), view: now, sideways: " (scrolled sideways to the column)" };
      } catch {
        /* one more page */
      }
    }
    throw e;
  }
}

/**
 * The columns of table control `sid` on the screen in the full view `view`: from its line's "columns on
 * screen: 0-2,20-30" (headers in view, so a column blank in every row counts too), else from its cells.
 */
export const drawnColumns = (view: string, sid: string): number[] => {
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  table  `));
  const ranges = line && /; columns on screen: ([\d,-]+)/.exec(line)?.[1];
  if (ranges)
    return ranges.split(",").flatMap((r) => {
      const [a, b = a] = r.split("-").map(Number);
      return a === undefined || b === undefined ? [] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
    });
  return view.split("\n").flatMap((l) => {
    const m = TABLE_CELL.exec(l);
    return m && m[1] === sid ? [Number(m[4])] : [];
  });
};

/**
 * Brings the columns `cols` names (numbers, titles or field names, as "col" takes them) of table control
 * `sid` onto the screen, scrolling it sideways: Web GUI draws only the columns in view, so a read with
 * "cols" of a column scrolled out read nothing (FB50's Cost center, bench 2026-12-05). The view after it
 * (full), or undefined when nothing moved. Names that are no column are left to the read to say.
 */
export async function columnsIntoView(
  session: WebGuiSession,
  view: string,
  sid: string,
  cols: string[],
  // The scroll and the read after it: the page's by default; tests give their own.
  io: { scroll: (to: "right" | "left") => Promise<Scrolled | string>; look: () => Promise<string> } = { scroll: (to) => scrollTo(session, sid, to), look: () => look(session) },
): Promise<string | undefined> {
  const wanted = cols.flatMap((c) => {
    try {
      return [tableColumn(view, sid, c)];
    } catch {
      return [];
    }
  });
  let now = view;
  let moved = false;
  let way = "";
  for (let i = 0; i < 12; i++) {
    const shown = drawnColumns(now, sid);
    const out = wanted.filter((c) => !shown.includes(c));
    if (!shown.length || !out.length) break;
    // The rightmost column asked for that is out of view: the fixed columns on the left stay in view.
    const target = Math.max(...out);
    const next = target > Math.max(...shown) ? "right" : "left";
    // A page past it each way (wide columns: MIGO's pages jump from 45-56 to 64-76 and back): no page shows it, and
    // more scrolls only go back and forth (5 s, live 2026-12-15). Columns on both sides of the page turn it back too:
    // the other side is read in a pass of its own (columnsTowards). Without this stop, VL03N's read went back and
    // forth for 9 s and missed Plnt and SLoc (SAP-183).
    if (way && next !== way) break;
    way = next;
    // Nothing to scroll sideways, or no way to: the read goes on with the columns it has.
    const r = await io.scroll(next).catch(() => "");
    if (typeof r === "string" || r.first === r.from) break;
    moved = true;
    now = await io.look();
  }
  return moved ? now : undefined;
}

/**
 * One sideways pass of a read with "cols" (view/rows.ts readRows, SAP-155): scrolls table control `sid` toward
 * the columns `cols` names that are out of view, one side at a time (right, then left), and stops at the first
 * page that shows one of them. A side the table does not scroll to is given up for the other. The field case
 * (VL03N, 2026-12-16, SAP-183 on the lab): a loop for both sides turned back at each page, right for Plnt, left for
 * Deliv. Qty, until its 12 scrolls ran out, and the read showed the page it ended on.
 * `moved` when one came into view; `shifted` when the table moved at all; `left`
 * and `right`, the names that are columns of the table still out of view, by side. Names that are no column are in neither.
 */
export async function columnsTowards(
  session: WebGuiSession,
  view: string,
  sid: string,
  cols: string[],
  io: { scroll: (to: "right" | "left") => Promise<Scrolled | string>; look: () => Promise<string> } = { scroll: (to) => scrollTo(session, sid, to), look: () => look(session) },
): Promise<Sideways> {
  const at = cols.flatMap((name) => {
    try {
      return [{ name, c: tableColumn(view, sid, name) }];
    } catch {
      return [];
    }
  });
  let now = view;
  let shifted = false;
  const sides = () => {
    const shown = drawnColumns(now, sid);
    const hi = shown.length ? Math.max(...shown) : -1;
    const out = at.filter((x) => !shown.includes(x.c));
    return { shown, left: out.filter((x) => x.c < hi), right: out.filter((x) => x.c > hi) };
  };
  const result = (moved: boolean): Sideways => {
    const s = sides();
    return { moved, shifted, left: s.left.map((x) => x.name), right: s.right.map((x) => x.name) };
  };
  if (!sides().shown.length) return result(false);
  for (const way of ["right", "left"] as const) {
    const aim = sides()[way];
    for (let i = 0; aim.length && i < 12; i++) {
      const r = await io.scroll(way).catch(() => "");
      if (typeof r === "string" || r.first === r.from) break;
      shifted = true;
      now = await io.look();
      const shown = drawnColumns(now, sid);
      if (aim.some((x) => shown.includes(x.c))) return result(true);
    }
  }
  return result(false);
}

/** Where a classic list of the view is scrolled to and how its rows are numbered, from its line. */
export function listAt(view: string, sid: string): { first: number; visible: number | undefined; titles: number | undefined } | undefined {
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  list  `));
  if (!line) return undefined;
  const num = (re: RegExp) => {
    const m = re.exec(line)?.[1];
    return m === undefined ? undefined : Number(m);
  };
  const visible = num(/\(visible (\d+)/);
  // As the compact view numbers it: a list that scrolls and says its title rows (Web GUI) in the whole list,
  // else by its rows on the screen.
  const titles = visible === undefined ? undefined : num(/\bbelow (\d+) title rows/);
  return { first: num(/\bfirst (\d+)/) ?? 0, visible, titles };
}

/**
 * The screen row of row `row` of a classic list, numbered as the compact
 * view numbers it; undefined when the row is not on the screen now.
 */
export function listScreenRow(view: string, sid: string, row: number): number | undefined {
  const at = listAt(view, sid);
  if (!at) return undefined;
  if (at.titles === undefined) return row;
  const r = row - at.first + at.titles;
  if (r < at.titles || (at.visible !== undefined && r >= at.titles + at.visible)) return undefined;
  return r;
}

/**
 * The id of a cell of a list line at screen row `r`: the one at column
 * `col` (exact, else the cell that covers it), the first checkbox for
 * `checkbox`, else the first cell with text.
 */
export function listCellId(view: string, sid: string, r: number, col: unknown, checkbox = false): string | undefined {
  const cells = view.split("\n").flatMap((l) => {
    const m = /^(\S+)\/(lbl|chk|txt|ctxt)\[(\d+),(\d+)\] {2}(?:label {2}|checkbox {2}|field {2})?(.*)$/.exec(l);
    return m && m[1] === sid && Number(m[4]) === r ? [{ id: `${sid}/${m[2]}[${m[3]},${m[4]}]`, kind: m[2] ?? "", c: Number(m[3]), text: m[5] ?? "" }] : [];
  });
  cells.sort((a, b) => a.c - b.c);
  const raw = typeof col === "number" ? String(col) : typeof col === "string" ? col.replace(/^ +| +$/g, "") : "";
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return (cells.find((x) => x.c === n && (!checkbox || x.kind === "chk")) ?? cells.find((x) => x.c <= n && n < x.c + Math.max(1, x.text.length) && (!checkbox || x.kind === "chk")))?.id;
  }
  if (checkbox) return cells.find((x) => x.kind === "chk")?.id;
  return (cells.find((x) => x.kind !== "chk" && x.text) ?? cells[0])?.id;
}

/**
 * The column id of an ALV grid that "col" names, from the grid's line of
 * the full view ("columns: VBELN=Sales Document | NETWR=Net Value (Item)"):
 * the id itself, or a title, as sap_look's "cols" takes them (before, a
 * title was refused by "grid": live 2026-11-23, VA05). "col" as it is when
 * neither fits, or several columns have that title (the page finds the column by the same rule then, or names them).
 */
export function gridColumnId(view: string, sid: string, col: unknown): unknown {
  if (typeof col !== "string" || !col.trim()) return col;
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  grid  `));
  if (!line?.includes("; columns: ")) return col;
  const columns = (line.slice(line.indexOf("; columns: ") + 11).split("; ")[0] ?? "").split(" | ").map((c) => {
    const at = c.indexOf("=");
    return at < 0 ? { id: c, title: "" } : { id: c.slice(0, at), title: c.slice(at + 1) };
  });
  const want = col.trim();
  const { hits } = matchNamed(columns.map((c) => ({ key: c.id, texts: [c.title] })), want, "text");
  return hits.length === 1 ? columns[hits[0] as number]?.id : col;
}

/** A table cell's id read as [id, table, row] (`.../tblX/txtY[2,5]` -> .../tblX, "5"); null for an id of no cell. */
export function cellIn(id: string): [string, string, string] | null {
  const row = /.\[\d+,(\d+)\]$/.exec(lastSegment(id))?.[1];
  const table = parentId(id);
  return row !== undefined && table ? [id, table, row] : null;
}
