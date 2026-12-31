/**
 * Finding, in the page, the part of a Web Dynpro control an action works
 * on, and marking it (`data-sap-wda-act`) for Playwright to click or type
 * into. Runs in the page (`markWda`, `wdaRowsShown`), so it uses nothing from
 * outside itself but what it is given (`markWda`: core/match.ts carriesMatcher).
 *
 * The control was found by its stable id or its place in the view
 * (view.ts `wdaFind`), which gives its DOM id of this rendering. The page
 * function checks the element with that DOM id is still the same control
 * (its stable id, else its label) before it marks anything: the
 * control acted on is the one the view named.
 */
import { carriesMatcher, matchNamed } from "../../core/match.js";
import type { WdaKind } from "./page.js";

/** The attribute that marks the element to act on. */
export const ACT_ATTR = "data-sap-wda-act";

/** What part of the control to mark. */
export type MarkPart =
  /** The control itself (a button, a link, a checkbox, a radio button). */
  | "self"
  /** The part of a split button that opens its menu (`<id>-sec`), never its main part. */
  | "opener"
  /** The input of a field or dropdown. */
  | "input"
  /** A tab of a tab strip, by `name`. */
  | "tab"
  /** A step of a roadmap, by `name`. */
  | "step"
  /** The row selector of row `row` of a table or tree. */
  | "row"
  /** The expander of row `row` of a tree. */
  | "expander"
  /** An entry of a dropdown's list, by `name` (its text or key). */
  | "entry"
  /** An entry of a button's menu, by `name`. */
  | "menu"
  /** The table (for the mouse wheel); says which rows show. */
  | "table";

export interface MarkRequest {
  dom: string;
  /** The stable id, "" when the control has none. */
  sid: string;
  kind: WdaKind;
  label: string;
  part: MarkPart;
  name?: string;
  row?: number;
  attr: string;
}

export interface Marked {
  /** A checkbox's or radio button's state. */
  checked?: boolean;
  /** The input cannot be typed into. */
  readOnly?: boolean;
  /** A token field that holds its one value and has no input until that is gone: its token was marked. */
  token?: boolean;
  /** The entries, tabs or steps there are, when `name` matched none. */
  names?: string[];
  /** A tree row's node: true open, false closed, null a leaf. */
  open?: boolean | null;
  /** The row is selected already. */
  selected?: boolean;
  /** The text of what was marked (a tab, an entry). */
  text?: string;
  /** Rows on show: the first and the last, in the whole table; the rows the table has. */
  shown?: { first: number; last: number; total: number };
}

/** Runs in the page: marks the part of the control the request names; a string says why it cannot. */
export function markWda(req: MarkRequest, match = matchNamed): Marked | string {
  const norm = (s: string | null | undefined) => (s ?? "").replace(/[\s ​]+/g, " ").trim();
  for (const x of Array.from(document.querySelectorAll(`[${req.attr}]`))) x.removeAttribute(req.attr);
  /** Entry `key` of an element's lsdata, S/4HANA's JSON or older releases' JavaScript. */
  const lsv = (e: Element | null | undefined, key: string): string | number | boolean | undefined => {
    const raw = e?.getAttribute("lsdata") ?? "";
    if (!raw) return undefined;
    try {
      const v = (JSON.parse(raw) as Record<string, unknown>)[key];
      return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : undefined;
    } catch {
      const m = new RegExp(`(?:^|[{,])\\s*["']?${key}["']?\\s*:\\s*(?:'((?:[^'\\\\]|\\\\.)*)'|([^,}]+))`).exec(raw);
      if (!m) return undefined;
      if (m[1] !== undefined) return m[1].replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (_, c: string) => (c.length > 1 ? String.fromCharCode(Number.parseInt(c.slice(1), 16)) : c));
      const w = (m[2] ?? "").trim();
      return w === "true" ? true : w === "false" ? false : Number.isNaN(Number(w)) ? w : Number(w);
    }
  };
  const sidOf = (e: Element): string => {
    for (const a of e.getAttributeNames()) {
      if (!a.startsWith("data-cust-sid")) continue;
      const t = document.createElement("textarea");
      t.innerHTML = a.slice(13);
      return t.value.replace(/"$/, "").toLowerCase();
    }
    return /^[A-Za-z_/][\w/]*[.:][\w/.:]+$/.test(e.id) && !/^WD[0-9A-F]+(-|$)/.test(e.id) ? e.id.toLowerCase() : "";
  };
  const shown = (e: Element): boolean => {
    const r = e.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    const s = getComputedStyle(e);
    return s.visibility !== "hidden" && s.display !== "none";
  };
  const mark = (e: Element) => e.setAttribute(req.attr, "");

  /** Where a control belongs: a field in focus may lie at the end of the page, a placeholder in its place (page.ts placeOf). */
  const placeOf = (e: Element): Element => (e.id && document.getElementById(`${e.id}-ph`)) || e;
  const inputOf = (e: Element): Element => (e.matches("input, textarea, [role=textbox], [role=combobox]") ? e : (e.querySelector("input, textarea, [role=textbox], [role=combobox]") ?? e));
  /** A label element's text and the DOM id of its control, as the reader takes them (page.ts labels). */
  const labelText = (l: Element): string => {
    const c = l.cloneNode(true) as Element;
    for (const x of Array.from(c.querySelectorAll(".lsControl--pseudoHidden, .lsSapTable--pseudoHidden, [id$='-ariadescribedby'], [id$='-ariatutor'], [id$='-arialabel'], [role=tooltip], .lsControl--invisible"))) x.remove();
    return (norm(String(lsv(l, "3") ?? "")) || norm(c.textContent)).replace(/\s*:$/, "");
  };
  /**
   * Is a control without a stable id still the one the view named? By its label, found where the reader finds it
   * (page.ts labelOf): mostly a label element beside the control, not in it (#366). A label element decides alone: a
   * field whose label is another now is another field, whatever its value says.
   */
  const sameLabel = (e: Element): boolean => {
    const want = norm(req.label).toLowerCase();
    const is = (s: string) => s.toLowerCase() === want;
    const within = norm(`${e.textContent} ${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("title") ?? ""} ${e.getAttribute("lsdata") ?? ""}`).toLowerCase().includes(want);
    if (!/^(field|dropdown|checkbox|radio)$/.test(req.kind)) return within;
    // A variant management is named "View" by the reader, whatever is in it.
    if (e.getAttribute("ct") === "VM") return is("View");
    const labels = new Map<string, string>();
    for (const l of Array.from(document.querySelectorAll("[ct=L], label[for]"))) {
      const to = String(lsv(l, "1") ?? "") || l.getAttribute("for") || "";
      const text = to && !labels.has(to) ? labelText(l) : "";
      if (text) labels.set(to, text);
    }
    const input = inputOf(e);
    const own = labels.get(e.id) ?? labels.get(input.id);
    if (own) return is(own);
    if (req.kind === "checkbox" || req.kind === "radio") return within;
    const by = (input.getAttribute("aria-labelledby") ?? e.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter((x) => x && !/-ROOTCNT$/.test(x))
      .map((x) => norm(document.getElementById(x)?.textContent))
      .filter(Boolean)
      .join(" ");
    if (by) return is(by);
    const tip = norm(input.getAttribute("title")) || norm(e.getAttribute("title"));
    if (tip) return is(tip) || within;
    // No label of its own: the reader calls it after the labelled field before it, "Quantity (2)".
    let before: Element | undefined;
    let lent = "";
    for (const [id, text] of labels) {
      const c = document.getElementById(id);
      const t = c && placeOf(c);
      if (!c || !t || !shown(c) || c.matches("[role=checkbox], [role=radio]") || t.closest("td[lsmatrixrowindex], th[lsmatrixrowindex], td[subct], th[subct]")) continue;
      if (!(t.compareDocumentPosition(placeOf(e)) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      if (before && !(before.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      before = t;
      lent = text;
    }
    if (lent && is(`${lent} (${/ \((\d+)\)$/.exec(req.label)?.[1] ?? ""})`)) return true;
    return within;
  };

  const el = document.getElementById(req.dom);
  if (!el) return "it is no longer on the screen (the screen changed): look again";
  if (req.sid ? sidOf(el) !== req.sid : sidOf(el) !== "" || !sameLabel(el))
    return "the screen changed under it: look again";
  if (!shown(el)) return "it is not on show (a closed tab or panel, or scrolled away): look again";
  // A popup takes every input: a control behind the top popup cannot be used until the popup is closed.
  const dialogs = Array.from(document.querySelectorAll("[ct^=PW]:is([role=dialog],[role=alertdialog]), [ct=QV][role=dialog]")).filter(shown);
  const top = dialogs[dialogs.length - 1];
  if (top && !top.contains(placeOf(el))) {
    const t = norm(top.querySelector("[id$='-header-title-txt'], [id$='-title']")?.textContent) || norm(top.getAttribute("aria-label"));
    return `it is behind the popup "${t}": close the popup first (or use a control in it)`;
  }

  // A menu entry by its whole text only: the judge rated the entry by the text the action gives.
  const pick = (items: { e: Element; texts: string[] }[], want: string, exact = false): Marked | string => {
    const w = norm(want).toLowerCase();
    const hit = items.find((i) => i.texts.some((t) => norm(t).toLowerCase() === w)) ?? (exact ? undefined : items.filter((i) => i.texts.some((t) => norm(t).toLowerCase().startsWith(w)))[0]);
    const names = items.map((i) => i.texts[0] ?? "").filter(Boolean);
    if (!w || !hit) return { names };
    mark(hit.e);
    return { text: hit.texts[0] ?? "" };
  };

  // ---- rows of a table: by their number in the whole table, as the reader numbers them (page.ts readTable)
  const own = (x: Element) => x.closest("[ct=STCS], [ct=ST]") === el;
  const num = (a: string, d: number) => {
    const v = Number(el.getAttribute(a) ?? Number.NaN);
    return Number.isFinite(v) ? v : d;
  };
  /** The cells of each row drawn, by the row's number in the whole table. */
  const rowsDrawn = (): Map<number, Element[]> => {
    const out = new Map<number, Element[]>();
    if (el.querySelector("td[lsmatrixrowindex]")) {
      const head = num("mtxhrc", 1);
      const first = num("fvcri", 0);
      for (const c of Array.from(el.querySelectorAll("td[lsmatrixrowindex]")).filter(own)) {
        const r = Number(c.getAttribute("lsmatrixrowindex"));
        if (r < head) continue;
        const at = first + r - head;
        const list = out.get(at);
        if (list) list.push(c);
        else out.set(at, [c]);
      }
      return out;
    }
    let i = 0;
    for (const tr of Array.from(el.querySelectorAll("tr")).filter(own)) {
      const tds = Array.from(tr.children).filter((c) => c.tagName === "TD" && c.hasAttribute("subct"));
      if (!tds.length || tr.getAttribute("rt") === "0") continue;
      const rr = Number(tr.getAttribute("rr"));
      const at = rr >= 1 ? rr - 1 : i;
      i = at + 1;
      out.set(at, tds);
    }
    return out;
  };
  const totalRows = (): number => {
    const crc = num("crc", Number.NaN);
    if (Number.isFinite(crc)) return crc;
    const n2 = lsv(el, "2");
    return typeof n2 === "number" ? n2 : rowsDrawn().size;
  };
  /** The rows the table shows now (drawn and not scrolled out of its box). */
  const onShow = (): { first: number; last: number; total: number } => {
    const rows = [...rowsDrawn()].filter(([, cells]) => cells.some((c) => shown(c))).map(([n]) => n);
    if (!rows.length) return { first: 0, last: -1, total: totalRows() };
    return { first: Math.min(...rows), last: Math.max(...rows), total: totalRows() };
  };
  const rowCells = (): Element[] | string => {
    const all = rowsDrawn();
    const cells = all.get(req.row ?? -1);
    if (cells?.some((c) => shown(c))) return cells;
    const s = onShow();
    const total = s.total;
    if ((req.row ?? 0) >= total) return `the table has ${total} rows (0 to ${total - 1})`;
    return `row ${req.row} is not on show (rows ${s.first} to ${s.last} are): scroll to it first, {"do":"scroll","id":"<table>","to":${req.row}}`;
  };

  switch (req.part) {
    case "self": {
      mark(el);
      const role = el.getAttribute("role");
      return role === "checkbox" || role === "radio" ? { checked: el.getAttribute("aria-checked") === "true" } : {};
    }
    case "opener": {
      const sec = document.getElementById(`${req.dom}-sec`);
      if (!sec || !shown(sec)) return "the part of the split button that opens its menu is not on show, so nothing was sent: look again";
      mark(sec);
      return {};
    }
    case "input": {
      const input = inputOf(el);
      const i = input as HTMLInputElement;
      // Its one value fills a token field: a click there hits the token's delete icon (S/4, FPM_BICS_OVP), so the token is marked.
      const token = el.getAttribute("ct") === "TOKENIZER" && input === el ? Array.from(el.querySelectorAll("[ct=TOKEN]")).at(-1) : undefined;
      mark(token ?? input);
      const ro = i.disabled || el.getAttribute("aria-disabled") === "true" || (el.getAttribute("ct") !== "CB" && (i.readOnly || input.getAttribute("aria-readonly") === "true")) || (el.getAttribute("ct") === "CB" && input.getAttribute("aria-readonly") === "true");
      return { readOnly: ro, ...(token ? { token: true } : {}) };
    }
    case "tab": {
      const tabs = Array.from(el.querySelectorAll("[role=tab], [ct^=HCNPI]"))
        .filter((t) => t.closest("[ct=PST], [ct=HCNP]") === el)
        .map((e) => ({ e, texts: [norm(e.getAttribute("data-sap-ls-panel-title")) || norm(e.textContent)] }));
      return pick(tabs, req.name ?? "");
    }
    case "step": {
      const steps = Array.from(el.querySelectorAll("[ct=RMI]")).map((e) => ({ e, texts: [String(lsv(e, "4") ?? "") || norm(e.textContent)] }));
      return pick(steps, req.name ?? "");
    }
    case "entry": {
      // S/4 names the list in lsdata's 3; ECC has the chosen entry's key there, and the list in aria-controls and in 2 (live 2026-12).
      const found = [lsv(el, "3"), inputOf(el).getAttribute("aria-controls"), lsv(el, "2")].map((id) => Array.from(document.getElementById(String(id ?? ""))?.querySelectorAll("[ct=LIB_I], [role=option]") ?? [])).find((l) => l.length);
      const items = (found ?? []).map((e) => ({ e, texts: [norm(e.getAttribute("data-itemvalue1")) || norm(e.textContent)], key: norm(e.getAttribute("data-itemkey")) }));
      if (!items.length) return "its list of entries is not open";
      // A key first, then a text one entry has alone: entries may share a text (G2 and JGL, both "Credit Memo").
      const name = norm(req.name ?? "");
      const { hits, several } = match(items, name);
      const fit = hits.flatMap((i) => items[i] ?? []);
      if (fit.length > 1) {
        const keys = fit.map((i) => i.key).filter(Boolean);
        return fit.every((i) => (i.texts[0] ?? "").toLowerCase() === name.toLowerCase())
          ? `"${name}" is the text of more than one entry${keys.length ? ` (keys ${keys.join(", ")})` : ""}: nothing was chosen. Choose by key`
          : `"${name}" fits more than one entry: ${several}. Nothing was chosen. Choose by key or by the whole text`;
      }
      const named = (i: (typeof items)[number]) => i.texts[0] || i.key;
      if (!fit[0]) return { names: items.map(named).filter(Boolean) };
      mark(fit[0].e);
      return { text: named(fit[0]) };
    }
    case "menu": {
      const menu = document.getElementById(String(lsv(el, "14") ?? "") || el.getAttribute("aria-controls") || "");
      const items = Array.from(menu?.querySelectorAll("[ct^=POMNI], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]") ?? [])
        .filter(shown)
        .map((e) => ({ e, texts: [String(lsv(e, "0") ?? "") || norm(e.textContent)] }));
      if (!items.length) return "its menu is not open";
      // A greyed-out entry takes no click: said, not waited for (live, TM's Check > Document in display).
      const off = (e: Element) => e.getAttribute("aria-disabled") === "true" || lsv(e, "5") === false || /urMnuRowDsbl/.test(e.className);
      const r = pick(items, req.name ?? "", true);
      if (typeof r === "string") return r;
      if (r.names) return { names: items.map((i) => `${i.texts[0] ?? ""}${off(i.e) ? " (greyed out)" : ""}`).filter((n) => n.trim()) };
      const hit = document.querySelector(`[${req.attr}]`);
      if (hit && off(hit)) {
        hit.removeAttribute(req.attr);
        return `menu entry "${r.text}" is greyed out: SAP does not offer it on this screen now, so it was not pressed`;
      }
      return r;
    }
    case "row":
    case "expander": {
      const cells = rowCells();
      if (typeof cells === "string") return cells;
      if (req.part === "row") {
        const sel = cells.find((c) => c.getAttribute("subct") === "SC" || lsv(c, "2") === "SELECTIONCOLUMN");
        if (!sel) return "the table has no row selector: Web Dynpro selects its rows another way here";
        const inner = sel.querySelector("[role=gridcell], .urSTSCOuterDiv");
        mark(inner && shown(inner) ? inner : sel);
        const tr = sel.closest("tr");
        return { selected: /urSTRowSelIcon/.test(sel.querySelector(".urSTSCOuterDiv")?.className ?? "") || tr?.getAttribute("aria-selected") === "true" };
      }
      const hic = cells.find((c) => c.getAttribute("subct") === "HIC");
      if (!hic) return "it is no tree: its rows have no nodes to open";
      const st = String(lsv(hic, "5") ?? "");
      const open = st === "EXPANDED" ? true : st === "COLLAPSED" ? false : null;
      if (open === null) return { open };
      const icon = hic.querySelector(".lsSTStatusIcon, .lsSTStatusImg, .urSTExpOp, .urSTExpClo, [acf=HICCOL] [tabindex]");
      if (!icon) return "its node has no expander on show";
      mark(icon);
      return { open };
    }
    case "table": {
      mark(el);
      return { shown: onShow() };
    }
  }
  return "unknown part";
}
carriesMatcher(markWda);
