/**
 * The popups a value help (F4) opens, and the address search among them (SAP-208, GitHub #236).
 *
 * F4 on a customer or vendor field whose search help searches by address ("X: Debitoren nach Adreßattributen")
 * opens a plain dynpro popup before the hit list: "Kunden nach Adreßattributen suchen" / "Cust. search using addr.
 * attrib.", with the search fields of central address management (ADDR1_DATA-NAME1, -CITY1...) and Enter named
 * "Übernehmen (Eingabe)" / "Copy (Enter)". Enter there only runs the search: the next screen is the hit list. The
 * same name elsewhere acts ("Copy Program" in SE38 copies), so it counts as plain Enter only on this popup, and only
 * where a value help opened it: an address maintenance popup has ADDR1_DATA fields too, and its Enter takes the address.
 */
import type { Action } from "../core/types.js";
import { actWord, languageCovered } from "./words.js";

/** The search fields of the address search popup, all of them as SAP shows them (VA21's sold-to and ship-to F4). */
const ADDRESS_SEARCH_FIELD = /^ADDR1_DATA-(NAME1|NAME2|SORT1|SORT2|STREET|HOUSE_NUM1|POST_CODE1|CITY1|COUNTRY|REGION)$/;

/**
 * Are these the input fields of an address search: at least one, each an address search field (by its SAP name,
 * "ADDR1_DATA-NAME1")? A popup with any other input (a language, a phone number, a title) is no search.
 */
export function addressSearchFields(names: readonly string[]): boolean {
  return names.length > 0 && names.every((n) => ADDRESS_SEARCH_FIELD.test(n.trim().toUpperCase()));
}

/** A title that says it searches: "Kunden nach Adreßattributen suchen", "Cust. search using addr. attrib.". */
const SEARCH_TITLE = /search|such|recherch|busca|búsqueda|pesquis|procura|ricerc|zoek/i;

/**
 * The address search popup a value help opens, by its title and its input fields (their SAP names): a title that
 * says it searches, in a covered logon language, and only address search fields (addressSearchFields). Where it was
 * opened is the caller's to check (ValueHelpTrail).
 */
export function addressSearch(language: string | undefined, title: string | undefined, fields: readonly string[]): boolean {
  return languageCovered(language) && !!title && SEARCH_TITLE.test(title) && !actWord(title) && addressSearchFields(fields);
}

/** A popup by its window number (1 = wnd[1]) and title. */
export interface Popup {
  window: number;
  title: string;
}

const norm = (t: string) => t.replace(/\s+/g, " ").trim();

/** An action that opens a value help: f4, or the key F4. */
function opensValueHelp(a: Action): boolean {
  if (a.do === "f4") return true;
  const k = a.do === "key" ? a.key : undefined;
  return k === 4 || (typeof k === "string" && k.toUpperCase() === "F4");
}

/**
 * Which popups of a session a value help opened, kept by its driver. A popup counts when it is on top after F4 ran
 * (or after a step that ran on such a popup: a value help's choice of search help, its Enter), over the window the
 * step started from, and it counts while it stays open with its title. Closed (the top window is below it) or
 * replaced (another title at its number), it no longer counts.
 *
 * `look` is called where the driver judges an action, with the top popup it read; `ran` where it acts.
 */
export class ValueHelpTrail {
  /** The popups a value help opened, by window number. */
  private opened = new Map<number, string>();
  /** A value-help step ran from this window: the next popup over it was opened by the value help. */
  private pending: number | undefined;
  /** The top popup at the last judgement (undefined: the main window), and whether a value help opened it. */
  private seen: { top: Popup | undefined; opened: boolean } | undefined;

  /** The screen now, by its top popup (undefined: no popup). Returns whether a value help opened that popup. */
  look(top: Popup | undefined): boolean {
    const at = top?.window ?? 0;
    for (const n of [...this.opened.keys()]) if (n > at) this.opened.delete(n);
    if (top && this.opened.has(at) && this.opened.get(at) !== norm(top.title)) this.opened.delete(at);
    if (top && this.pending !== undefined && at > this.pending) {
      this.opened.set(at, norm(top.title));
      this.pending = undefined;
    }
    const opened = !!top && this.opened.get(at) === norm(top.title);
    this.seen = { top, opened };
    return opened;
  }

  /** An action was sent (`ok`) or failed. A step that ran on a popup a value help opened goes on in that value help. */
  ran(action: Action, ok: boolean): void {
    const seen = this.seen;
    this.seen = undefined;
    this.pending = undefined;
    if (!ok || !seen) return;
    if (opensValueHelp(action)) this.pending = seen.top?.window ?? 0;
    else if (seen.opened && seen.top) this.pending = seen.top.window - 1;
  }
}
