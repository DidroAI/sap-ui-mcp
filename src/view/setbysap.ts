/**
 * Which fields SAP changed by itself, across the views the agent was given of one page or screen.
 *
 * Each field's value is kept as the agent last saw it on the page (a Fiori `PAGE` line, else the screen's header
 * line; the last few pages, as a popup's and the screen's below it). A field whose value differs from it in a later
 * view, which the agent did not enter, is marked "(set by SAP)", even when it first comes back after a section
 * select, a tab or a scroll (bench 2026-12-08, MD-05: SAP ticked "Automatic Purchase Order Allowed" on Enter; the
 * agent saw it only after selecting the section again, unmarked, and asked).
 *
 * Not marked: a read-only field; a field never seen before on the page (nothing to compare with); one the agent
 * entered, until an Enter sent it and a view showed it again (SAP's formatting of the entry is the agent's); a change
 * with no entry, Enter or SAP GUI tab since its value was kept (a look, a Fiori section select or scroll alone). A
 * press, a click, any other action or one that failed forgets every value (what changed then may be its doing; and
 * leaving the object, another object's page may show the same ids).
 */
import { fieldId, isFioriView, sameControl, SET_BY_SAP, SET_BY_SAP_MEANS, valuesOf } from "./diff.js";
import { lastSegment } from "../core/ids.js";

/** The actions that enter a value in the control of their id. */
const ENTRY = new Set(["set", "check", "combo"]);

interface Session {
  /** Per page or screen (`pageOf`), the last few: each field's value as last seen, and `at`: `n` then. */
  pages: Map<string, Map<string, { value: string; at: number }>>;
  /** The ids the agent entered that no Enter has sent yet: theirs, not kept, never marked. */
  mine: string[];
  /** Entries, Enters and SAP GUI tabs so far. */
  n: number;
}

/** How many pages' values a session keeps: a popup's screen and the one below it, a sub-page and its object. */
const PAGES = 3;

/** A field id the UI5 runtime generated (a table row's clone, `__input3`): another row's control after a scroll. */
const generated = (id: string): boolean => id.startsWith("__") || id.includes("__clone") || /\[\d+,\d+\]/.test(id);

/** The page or screen a view is of: its `PAGE` line on Fiori, else its first line (transaction, program, screen). */
function pageOf(view: string): string {
  if (isFioriView(view)) return /^PAGE .*$/m.exec(view)?.[0] ?? "";
  return view.split("\n", 1)[0] ?? "";
}

/**
 * Does the action only move within the page: a section or tab select (Fiori: a title the SECTIONS line names or an
 * IconTabFilter's id; SAP GUI, Web GUI: a tab, `tabp...`), a scroll of a Fiori page, a focus.
 */
function withinPage(action: { do: string; id?: unknown; value?: unknown; row?: unknown }, last: string | undefined): boolean {
  if (action.do === "focus") return true;
  if (!last) return false;
  const fiori = isFioriView(last);
  if (action.do === "scroll") return fiori;
  if (action.do !== "select" || action.row !== undefined || typeof action.id !== "string") return false;
  const id = action.id.replace(/^#/, "");
  // The tab itself, or its strip with the tab in `value`: not a control inside a tab, whose id has the tab in its path.
  const own = lastSegment(id);
  if (!fiori) return /^tabp/.test(own) || (/^tabs/.test(own) && typeof action.value === "string" && /^tabp/.test(action.value));
  const sections = /^SECTIONS (.*?) {2}\(select one/m.exec(last)?.[1]?.split(" | ").map((t) => t.replace(/ \(selected\)$/, ""));
  if (sections?.includes(action.id)) return true;
  return last.split("\n").some((l) => /^\s*(?:[\w.]+\.)?(?:IconTabFilter|ObjectPageSection|ObjectPageSubSection) #/.test(l) && sameControl(/#(\S+)/.exec(l)?.[1] ?? "", id));
}

export class SetBySap {
  private bySession = new Map<string, Session>();

  /** An action ran on the session; `last`: the view the agent was given before it. */
  ran(session: string, action: { do: string; id?: unknown; key?: unknown; value?: unknown; row?: unknown }, last: string | undefined): void {
    const p = this.bySession.get(session);
    if (!p) return;
    if (ENTRY.has(action.do) && typeof action.id === "string" && action.id) {
      const id = action.id;
      for (const values of p.pages.values()) for (const k of [...values.keys()]) if (sameControl(k, id)) values.delete(k);
      p.mine.push(id);
      p.n++;
    } else if (action.do === "key" && (action.key === 0 || action.key === "Enter")) {
      p.mine = [];
      p.n++;
    } else if (withinPage(action, last)) {
      // A tab of SAP GUI or Web GUI goes to SAP (PAI), which may derive values; a Fiori section select or scroll only
      // shows the page, and what changed across it alone may be a section loading late: not compared.
      if (action.do === "select" && last && !isFioriView(last)) p.n++;
    } else {
      p.pages.clear();
      p.mine = [];
    }
  }

  forget(session: string): void {
    this.bySession.delete(session);
  }

  /**
   * The agent is given `view` (as the driver read it): the ids of its fields SAP changed since the agent last saw
   * them. Its values are kept as seen.
   */
  seen(session: string, view: string): Set<string> {
    const page = pageOf(view);
    let p = this.bySession.get(session);
    if (!p) this.bySession.set(session, (p = { pages: new Map(), mine: [], n: 0 }));
    const values = p.pages.get(page) ?? new Map<string, { value: string; at: number }>();
    // The page seen last goes last; the oldest beyond PAGES is forgotten.
    p.pages.delete(page);
    p.pages.set(page, values);
    for (const k of [...p.pages.keys()].slice(0, -PAGES)) p.pages.delete(k);
    const fiori = isFioriView(view);
    // Each field's values in this view; an id on two lines with two values is left out (which one is which is not known).
    const now = new Map<string, string | null>();
    for (const line of view.split("\n")) {
      const id = fieldId(line, fiori);
      // A read-only field (a total, a text SAP derives) is SAP's to fill: marking it says nothing the agent needs.
      if (!id || generated(id) || line.includes("(read-only)")) continue;
      const v = valuesOf(line);
      const was = now.get(id);
      now.set(id, was === undefined || was === v ? v : null);
    }
    const marks = new Set<string>();
    for (const [id, v] of now) {
      if (p.mine.some((m) => sameControl(id, m))) continue;
      if (v === null) {
        values.delete(id);
        continue;
      }
      const kept = values.get(id);
      if (kept && kept.value !== v && kept.at < p.n) marks.add(id);
      values.set(id, { value: v, at: p.n });
    }
    return marks;
  }
}

/**
 * `answer` (a diff, or a view given whole) with the lines of the fields in `ids` marked "(set by SAP)" and the mark
 * explained under it. In a diff, only a changed or new line (`~`, `+`) is marked.
 */
export function markSetBySap(answer: string, ids: ReadonlySet<string>, fiori: boolean, diff: boolean): string {
  if (!ids.size) return answer;
  let marked = 0;
  const out = answer.split("\n").map((line) => {
    if (diff && !/^[~+] /.test(line)) return line;
    const id = fieldId(diff ? line.slice(2) : line, fiori);
    if (!id || !ids.has(id) || line.endsWith(SET_BY_SAP)) return line;
    marked++;
    return `${line}  ${SET_BY_SAP}`;
  });
  return marked ? [...out, SET_BY_SAP_MEANS].join("\n") : answer;
}
