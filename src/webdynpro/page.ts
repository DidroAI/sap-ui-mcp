/**
 * Reading a Web Dynpro screen in the page: one pass over its Lightspeed
 * controls (`[ct]`), each read into a `WdaControl`, by window (the main
 * window, then each popup, the top one last). Runs in the page
 * (`extractWda`), so it uses nothing from outside itself, and it changes
 * nothing in the page: Web Dynpro's own scripts read the same attributes.
 *
 * What is read, by Lightspeed's control type (`ct`):
 * - buttons (B), links (LN, LNC), fields (I, CBS, TOKENIZER, TE, TEI, PRI),
 *   dropdowns (CB, VM), checkboxes and radio buttons (by role), text views
 *   (TV): a field when a label or tooltip names them, else a text;
 * - tabs (PST, HCNP), sections (SH, G, TY, panels outside a tab stack),
 *   tables and trees (STCS, ST: their cells by `lsmatrixrowindex` and
 *   `lsmatrixcolindex`, so the fixed and the scrolling halves of a table
 *   make one row), the roadmap of a wizard (RM), messages (MSG, IMSG).
 * - Layout, plumbing and menus not open (CO, ML, GL, FL, SC, HKC, IHUB*,
 *   POMN, LIB_P ...) are never read.
 *
 * Ids: the stable id Web Dynpro writes in an attribute's name
 * (`data-cust-sid<path>`, S/4HANA) or in the element's id (older releases
 * with stable ids on: `a.b:c.d`), in lower case; "" when there is none.
 * The DOM id (`WD0736`) changes with every rendering: kept for the actions,
 * never shown.
 */

/** One row of a table or tree, as drawn. */
export interface WdaRow {
  /** The row's number in the whole table, from 0. */
  index: number;
  /** One text per column of the table's `cols`. */
  cells: string[];
  /** A tree's row: its level, from 0. */
  level?: number;
  /** A tree's row: true open, false closed, undefined a leaf. */
  open?: boolean;
  selected?: boolean;
}

export interface WdaTable {
  cols: string[];
  rows: WdaRow[];
  /** Rows the table has (all of them, also those not drawn). */
  total: number;
  /** The first row drawn, in the whole table. */
  first: number;
  /** Rows the table shows at once. */
  visible: number;
  tree: boolean;
}

export type WdaKind = "button" | "link" | "field" | "dropdown" | "checkbox" | "radio" | "text" | "tabs" | "section" | "table" | "tree" | "roadmap" | "message";

export interface WdaControl {
  /** The stable id, lower case; "" when the control has none. */
  sid: string;
  /** The DOM id, for the actions: never shown. */
  dom: string;
  kind: WdaKind;
  /** A button's or link's text, a field's label, a section's or table's title, a message's type letter. */
  label: string;
  /** A field's value, a text's or message's text. */
  value?: string;
  /** What else the line says, in Web GUI's words: "read-only" or "edit", "required", "f4", "greyed out", "emphasized", "menu", "split", "Ctrl+E", "x" (checked). */
  states: string[];
  /** A dropdown's entries, the names of tabs or roadmap steps. */
  options?: string[];
  /** The tab or roadmap step on show, by its place in `options`. */
  selected?: number;
  table?: WdaTable;
}

export interface WdaWindow {
  /** "main", "popup1", ... */
  name: string;
  title: string;
  controls: WdaControl[];
  /** A popover (a quick view, ct QV): a popup the reader shows as one, judged as the main window where a popup's rule lets more run. */
  kind?: "popover";
}

export interface WdaPage {
  windows: WdaWindow[];
  /**
   * The text of the error page Lightspeed shows over the app (`iframe#--ls-errorFrame`: a server error, "500 Internal
   * Server Error", SAP-157); "" when its text cannot be read. Absent when none shows. The app behind it takes no input.
   */
  error?: string;
  /** Read in this many milliseconds. */
  ms: number;
}

export interface WdaLimits {
  /** The most rows read of one table. */
  rows: number;
}

/** Runs in the page. Reads, changes nothing. */
export function extractWda(limits: WdaLimits): WdaPage {
  const t0 = Date.now();
  const norm = (s: string | null | undefined) => (s ?? "").replace(/[\s ​]+/g, " ").trim();

  // ---- lsdata: strict JSON on S/4HANA ({"1":"x"}), JavaScript on older releases ({1:'x',2:true}).
  const lsCache = new Map<Element, Record<string, unknown>>();
  const parseJs = (src: string): Record<string, unknown> => {
    let i = 0;
    const ws = () => {
      while (i < src.length && /\s/.test(src[i] as string)) i++;
    };
    const value = (): unknown => {
      ws();
      const c = src[i];
      if (c === "{") {
        i++;
        const o: Record<string, unknown> = {};
        for (;;) {
          ws();
          if (src[i] === "}") {
            i++;
            return o;
          }
          let k = "";
          if (src[i] === "'" || src[i] === '"') k = String(value());
          else while (i < src.length && /[\w$]/.test(src[i] as string)) k += src[i++];
          ws();
          if (src[i] !== ":") throw new Error("lsdata");
          i++;
          o[k] = value();
          ws();
          if (src[i] === ",") i++;
          else if (src[i] !== "}") throw new Error("lsdata");
        }
      }
      if (c === "[") {
        i++;
        const a: unknown[] = [];
        for (;;) {
          ws();
          if (src[i] === "]") {
            i++;
            return a;
          }
          // Cut short or malformed ("[1", "[1}"): a value that reads nothing would loop for ever.
          if (i >= src.length) throw new Error("lsdata");
          a.push(value());
          ws();
          if (src[i] === ",") i++;
          else if (src[i] !== "]") throw new Error("lsdata");
        }
      }
      if (c === "'" || c === '"') {
        const q = c;
        i++;
        let s = "";
        while (i < src.length && src[i] !== q) {
          if (src[i] === "\\") {
            const n = src[i + 1] ?? "";
            if (n === "x") {
              s += String.fromCharCode(Number.parseInt(src.slice(i + 2, i + 4), 16));
              i += 4;
            } else if (n === "u") {
              s += String.fromCharCode(Number.parseInt(src.slice(i + 2, i + 6), 16));
              i += 6;
            } else {
              s += n === "n" ? "\n" : n === "t" ? "\t" : n;
              i += 2;
            }
          } else s += src[i++];
        }
        i++;
        return s;
      }
      let w = "";
      while (i < src.length && !/[,}\]\s]/.test(src[i] as string)) w += src[i++];
      if (w === "true") return true;
      if (w === "false") return false;
      if (w === "null" || w === "undefined") return null;
      const n = Number(w);
      return Number.isNaN(n) ? w : n;
    };
    const v = value();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };
  const ls = (e: Element | null | undefined): Record<string, unknown> => {
    if (!e) return {};
    const hit = lsCache.get(e);
    if (hit) return hit;
    const raw = e.getAttribute("lsdata") ?? "";
    let out: Record<string, unknown> = {};
    if (raw) {
      try {
        out = raw.startsWith('{"') ? (JSON.parse(raw) as Record<string, unknown>) : parseJs(raw);
      } catch {
        out = {};
      }
    }
    lsCache.set(e, out);
    return out;
  };
  const lstr = (e: Element | null | undefined, k: string): string => {
    const v = ls(e)[k];
    return typeof v === "string" ? norm(v) : typeof v === "number" ? String(v) : "";
  };

  // ---- ids
  const sidOf = (e: Element): string => {
    for (const a of e.getAttributeNames()) {
      if (!a.startsWith("data-cust-sid")) continue;
      const t = document.createElement("textarea");
      t.innerHTML = a.slice(13);
      return t.value.replace(/"$/, "").toLowerCase();
    }
    // Older releases with stable ids on: the path is the element's id ("FPM_OIF_COMPONENT.ID_0001:CNR_VIEW.X").
    return /^[A-Za-z_/][\w/]*[.:][\w/.:]+$/.test(e.id) && !/^WD[0-9A-F]+(-|$)/.test(e.id) ? e.id.toLowerCase() : "";
  };

  // ---- visibility
  const shown = (e: Element): boolean => {
    const r = e.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    const s = getComputedStyle(e);
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  };
  /** The element's own text, without what Lightspeed writes for screen readers only. */
  const textOf = (e: Element | null | undefined): string => {
    if (!e) return "";
    if (!e.querySelector(".lsControl--pseudoHidden, .lsSapTable--pseudoHidden, [id$='-ariadescribedby'], [id$='-ariatutor'], [id$='-arialabel'], [role=tooltip], .lsControl--invisible")) return norm((e as HTMLElement).innerText ?? e.textContent);
    const c = e.cloneNode(true) as Element;
    for (const x of Array.from(c.querySelectorAll(".lsControl--pseudoHidden, .lsSapTable--pseudoHidden, [id$='-ariadescribedby'], [id$='-ariatutor'], [id$='-arialabel'], [role=tooltip], .lsControl--invisible"))) x.remove();
    return norm(c.textContent);
  };

  // ---- labels and hotkeys, by the DOM id of their control
  const labels = new Map<string, { text: string; required: boolean }>();
  for (const l of Array.from(document.querySelectorAll("[ct=L], label[for]"))) {
    const target = lstr(l, "1") || l.getAttribute("for") || "";
    if (!target || labels.has(target)) continue;
    const text = (lstr(l, "3") || textOf(l)).replace(/\s*:$/, "");
    if (text) labels.set(target, { text, required: ls(l)["4"] === true || /Required$/.test(l.getAttribute("aria-label") ?? "") });
  }
  const hotkeyName = (k: string): string =>
    k
      .split("_")
      .map((p) => (/^F\d+$/.test(p) ? p : p.charAt(0) + p.slice(1).toLowerCase()))
      .join("+");
  const hotkeys = new Map<string, string>();
  for (const h of Array.from(document.querySelectorAll("[ct=HK]"))) {
    const key = lstr(h, "0");
    const to = lstr(h, "1");
    if (key && to && !hotkeys.has(to)) hotkeys.set(to, hotkeyName(key));
  }

  // ---- windows: the main window, and each popup on show, the top one last
  // A popover (a quick view, FPM's "Restrict Results": ct QV) is a popup too: it holds its own OK and Cancel (SAP-139).
  // The same selector in controls.ts (markWda) and act.ts (refocus): what the view puts behind a popup, the act does.
  const DIALOG = "[ct^=PW]:is([role=dialog],[role=alertdialog]), [ct=QV][role=dialog]";
  const dialogs = Array.from(document.querySelectorAll(DIALOG)).filter(shown);
  const windows: WdaWindow[] = [{ name: "main", title: "", controls: [] }];
  dialogs.forEach((d, i) => {
    const title = norm(d.querySelector("[id$='-header-title-txt'], [id$='-title']")?.textContent) || norm(d.getAttribute("aria-label"));
    windows.push({ name: `popup${i + 1}`, title, controls: [], ...(d.getAttribute("ct") === "QV" ? { kind: "popover" as const } : {}) });
  });
  /**
   * Where a control belongs: a field in focus may lie over the page, at its end, with a placeholder (`<id>-ph`) in its
   * place until the focus leaves it. It is read at its placeholder, so the place ids of the fields stay theirs (#366).
   */
  const placeOf = (e: Element): Element => (e.id && document.getElementById(`${e.id}-ph`)) || e;
  const windowOf = (e: Element): WdaWindow => {
    const d = placeOf(e).closest(DIALOG);
    const i = d ? dialogs.indexOf(d) : -1;
    return (i >= 0 ? windows[i + 1] : windows[0]) as WdaWindow;
  };

  /** Plumbing, layout, menus and list boxes not open: never read, nor anything inside them. */
  const SKIP = /^(CO|ML|MLC|GL|GLC|FL|FLC|SC|HKC|HK|IHUB\w*|LA|SY|AS|CI|PAGE|FOR|INV|HD|TBARSEP|PGR|DSI|DTI|CP|CGR|CGRI|TL|TLC|SL|BR|T|PHM|OH|OHP|PERSONASFACADE|OC|LP|L|HAR|TSW|IMG|HI|LIB_I|RMI|HCNPI\w*|PW\w*)$/;
  const UNDER_SKIPPED = "[ct=POMN], [ct=LIB_P], [ct=HKC]";
  const CELL = "td[lsmatrixrowindex], th[lsmatrixrowindex]";
  /** A cell of a table, of either kind: what is in it is read with the table. */
  const IN_CELL = "td[lsmatrixrowindex], th[lsmatrixrowindex], td[subct], th[subct]";

  const readOnly = (e: Element, input: Element): boolean => {
    const i = input as HTMLInputElement;
    const wrap = input.closest(".lsField");
    return !!i.readOnly || !!i.disabled || input.getAttribute("aria-readonly") === "true" || e.getAttribute("aria-readonly") === "true" || /--readonly\b|--disabled\b/.test(wrap?.className ?? "");
  };
  const greyed = (e: Element): boolean => e.getAttribute("aria-disabled") === "true" || (e as HTMLButtonElement).disabled === true || /--disabled\b/.test(typeof (e as HTMLElement).className === "string" ? (e as HTMLElement).className : "");
  const inputOf = (e: Element): Element => (e.matches("input, textarea, [role=textbox]") ? e : (e.querySelector("input, textarea, [role=textbox]") ?? e));
  const valueOf = (e: Element): string => {
    if (e instanceof HTMLInputElement) return e.type === "password" ? (e.value ? "***" : "") : norm(e.value);
    if (e instanceof HTMLTextAreaElement) return e.value.replace(/\r/g, "").trim();
    return lstr(e, "0") || textOf(e);
  };

  // The label a field without one of its own borrows: the last label read (a unit next to a quantity).
  let lastLabel = "";
  let borrowed = 0;
  const labelOf = (e: Element, input: Element): { text: string; required: boolean } => {
    const own = labels.get(e.id) ?? labels.get(input.id);
    if (own) {
      lastLabel = own.text;
      borrowed = 1;
      return own;
    }
    const by = (input.getAttribute("aria-labelledby") ?? e.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter((x) => x && !/-ROOTCNT$/.test(x))
      .map((x) => norm(document.getElementById(x)?.textContent))
      .filter(Boolean)
      .join(" ");
    if (by) return { text: by, required: false };
    const tip = lstr(e, "1") && e.getAttribute("ct") === "TV" ? lstr(e, "1") : norm(input.getAttribute("title")) || norm(e.getAttribute("title"));
    if (tip) return { text: tip, required: false };
    if (lastLabel) return { text: `${lastLabel} (${++borrowed})`, required: false };
    return { text: "", required: false };
  };

  const add = (e: Element, c: Omit<WdaControl, "sid" | "dom">) => windowOf(e).controls.push({ sid: sidOf(e), dom: e.id, ...c });

  // ---- cells of a table
  const cellText = (td: Element): string => {
    if (td.querySelector(".lsSTEmptyRow") && !td.querySelector("[ct]")) return "";
    const parts: string[] = [];
    const LAYOUT = /^(GL|GLC|ML|MLC|FL|FLC|CO|SC)$/;
    /** A control of the cell not inside another of its controls. */
    const outer = (x: Element): boolean => {
      let p = x.parentElement?.closest("[ct]");
      while (p && td.contains(p) && LAYOUT.test(p.getAttribute("ct") ?? "")) p = p.parentElement?.closest("[ct]");
      return !p || !td.contains(p);
    };
    for (const x of Array.from(td.querySelectorAll("[ct]"))) {
      const ct = x.getAttribute("ct") ?? "";
      if (LAYOUT.test(ct) || !outer(x)) continue;
      const role = x.getAttribute("role");
      let v = "";
      if (role === "checkbox" || role === "radio") v = x.getAttribute("aria-checked") === "true" ? "[x]" : "[ ]";
      else if (ct === "CB") v = valueOf(inputOf(x)) || lstr(x, "5");
      else if (ct === "LN" || ct === "LNC") v = lstr(x, "1") || textOf(x);
      else if (ct === "B") v = lstr(x, "0") || lstr(x, "4");
      else if (ct === "IMG") v = norm(x.getAttribute("title") || x.getAttribute("alt"));
      else if (/^(I|CBS|TV|TE|TEI|PRI)$/.test(ct)) v = valueOf(inputOf(x)) || lstr(x, "0");
      else if (!/^(HKC|POMN|LIB_P)$/.test(ct)) v = textOf(x);
      if (v) parts.push(v);
    }
    if (!parts.length) {
      const t = textOf(td);
      return t === "Empty" ? "" : t;
    }
    return parts.join(" ");
  };
  /** A column's title: its caption, else its tooltip; never a GUID (older tables keep one where the title was). */
  const headTitle = (th: Element): string => {
    const cp = th.querySelector("[ct=CP]") ?? document.getElementById(th.getAttribute("captionid") ?? "");
    const named = (x: string) => (/^[0-9A-F]{32}$/i.test(x) ? "" : x);
    const caption = cp ? named(lstr(cp, "0")) || named(norm(lstr(cp, "1").replace(/\n/g, " "))) || named(textOf(cp)) : "";
    return caption || named(lstr(th, "7")) || named(norm(th.getAttribute("title"))) || named(lstr(th, "12")) || textOf(th);
  };
  const readTable = (t: Element): WdaTable => {
    const num = (a: string) => Number(t.getAttribute(a) ?? Number.NaN);
    const own = (x: Element) => x.closest("[ct=STCS], [ct=ST]") === t;
    // The header cells and the rows' cells, each with its column's key. A table of S/4HANA (STCS) numbers its cells
    // (lsmatrixrowindex, lsmatrixcolindex: the fixed and the scrolling half of a row share the row's number); an older
    // one (ST) is read in the order of its cells.
    const heads: { key: string; th: Element }[] = [];
    const rowsAt: { at: number; cells: { key: string; td: Element }[] }[] = [];
    let first = Number.isFinite(num("fvcri")) ? num("fvcri") : 0;
    let total = Number.isFinite(num("crc")) ? num("crc") : -1;
    let visible = Number.isFinite(num("vcrc")) ? num("vcrc") : -1;
    if (t.querySelector("td[lsmatrixrowindex]")) {
      const headRows = Number.isFinite(num("mtxhrc")) ? num("mtxhrc") : 1;
      const byRow = new Map<number, { key: string; td: Element }[]>();
      for (const c of Array.from(t.querySelectorAll(CELL)).filter(own)) {
        const r = Number(c.getAttribute("lsmatrixrowindex"));
        const key = c.getAttribute("lsmatrixcolindex") ?? "";
        if (r < headRows) heads.push({ key, th: c });
        else if (r >= headRows) {
          const list = byRow.get(r);
          if (list) list.push({ key, td: c });
          else byRow.set(r, [{ key, td: c }]);
        }
      }
      for (const [r, cells] of [...byRow].sort((x, y) => x[0] - y[0])) rowsAt.push({ at: first + r - headRows, cells });
    } else {
      // lsdata 2: the rows it has, 5: the rows it shows; a row's rr counts from 1 in the whole table (0: a blank row).
      const n2 = ls(t)["2"];
      const n5 = ls(t)["5"];
      if (typeof n2 === "number") total = n2;
      if (typeof n5 === "number") visible = n5;
      first = -1;
      Array.from(t.querySelectorAll("th[subct]"))
        .filter(own)
        .forEach((th, i) => heads.push({ key: String(i), th }));
      let i = 0;
      for (const tr of Array.from(t.querySelectorAll("tr")).filter(own)) {
        const tds = Array.from(tr.children).filter((c) => c.tagName === "TD" && c.hasAttribute("subct"));
        if (!tds.length) continue;
        if (tr.getAttribute("rt") === "0" || tds.some((td) => lstr(td, "2") === "EMPTYROW" || lstr(td, "3") === "EMPTYROW")) continue;
        const rr = Number(tr.getAttribute("rr"));
        const at = rr >= 1 ? rr - 1 : i;
        if (first < 0) first = at;
        i = at + 1;
        rowsAt.push({ at, cells: tds.map((td, k) => ({ key: String(k), td })) });
      }
      if (first < 0) first = 0;
    }
    const cols: string[] = [];
    const colOf = new Map<string, number>();
    const skipCol = new Set<string>();
    for (const { key, th } of heads) {
      if (colOf.has(key) || skipCol.has(key)) continue;
      if (lstr(th, "2") === "SELECTIONCOLUMN" || th.getAttribute("subct") === "SC" || (th.getAttribute("acf") === "CSEL" && !headTitle(th))) {
        skipCol.add(key);
        continue;
      }
      colOf.set(key, cols.length);
      cols.push(headTitle(th));
    }
    if (visible < 0) visible = rowsAt.length;
    const rows: WdaRow[] = [];
    let tree = false;
    for (const { at, cells } of rowsAt) {
      const row: WdaRow = { index: at, cells: cols.map(() => "") };
      for (const { key, td } of cells) {
        const sub = td.getAttribute("subct");
        if (sub === "SC" || skipCol.has(key)) {
          if (/urSTRowSelIcon/.test(td.querySelector(".urSTSCOuterDiv")?.className ?? "") || td.closest("tr")?.getAttribute("aria-selected") === "true") row.selected = true;
          continue;
        }
        const c = colOf.get(key);
        if (c === undefined) continue;
        if (sub === "HIC") {
          tree = true;
          const lv = Number(td.getAttribute("lv") ?? ls(td)["4"] ?? 0);
          row.level = Number.isFinite(lv) ? lv : 0;
          const st = lstr(td, "5");
          if (st === "EXPANDED") row.open = true;
          else if (st === "COLLAPSED") row.open = false;
        }
        row.cells[c] = cellText(td);
      }
      // Rows below the last (a table draws its visible height whatever it holds).
      if (row.cells.every((x) => !x) && row.open === undefined && (total < 0 || row.index >= total)) continue;
      rows.push(row);
      if (rows.length >= limits.rows) break;
    }
    if (total < 0) total = first + rows.length;
    return { cols, rows, total, first, visible, tree };
  };

  // ---- the controls, in the order of the page
  const done = new Set<Element>();
  const inPlace: Element[] = [];
  const lifted = Array.from(document.querySelectorAll("[id$='-ph']"))
    .map((ph) => document.getElementById(ph.id.slice(0, -3)))
    .filter((e): e is HTMLElement => !!e?.hasAttribute("ct"));
  for (const e of Array.from(document.querySelectorAll("[ct], [id$='-ph']"))) {
    const own = lifted.find((x) => `${x.id}-ph` === e.id);
    if (own) inPlace.push(own, ...Array.from(own.querySelectorAll("[ct]")));
    else if (e.hasAttribute("ct") && !lifted.some((x) => x.contains(e))) inPlace.push(e);
  }
  for (const e of inPlace) {
    const ct = e.getAttribute("ct") ?? "";
    if (SKIP.test(ct)) continue;
    if (placeOf(e).closest(IN_CELL)) continue;
    if (e.closest(UNDER_SKIPPED)) continue;
    if (done.has(e)) continue;
    if (!shown(e)) continue;
    const role = e.getAttribute("role");
    switch (ct) {
      case "B": {
        const d = ls(e);
        const text = lstr(e, "0") || lstr(e, "4") || norm(e.getAttribute("aria-label")) || norm(e.getAttribute("title"));
        if (!text) break;
        const states: string[] = [];
        const design = lstr(e, "2");
        if (/^(EMPHASIZED|ACCEPT|REJECT)$/.test(design)) states.push(design.toLowerCase());
        if (d["13"] === true) states.push("menu");
        // A split button: this part runs the button's own action; its menu opens on `<id>-sec`.
        if (d["15"] === true || document.getElementById(`${e.id}-sec`) || e.parentElement?.getAttribute("aria-roledescription") === "Split Button") states.push("split");
        const key = lstr(e, "18") ? hotkeyName(lstr(e, "18")) : hotkeys.get(e.id);
        if (key) states.push(key);
        if (d["5"] === false || greyed(e)) states.push("greyed out");
        add(e, { kind: "button", label: text, states });
        break;
      }
      case "LN":
      case "LNC": {
        const text = lstr(e, "1") || textOf(e) || norm(e.getAttribute("title"));
        if (text) add(e, { kind: "link", label: text, states: greyed(e) ? ["greyed out"] : [] });
        break;
      }
      case "I":
      case "CBS":
      case "TE":
      case "TEI":
      case "TOKENIZER":
      case "PRI": {
        if ((e as HTMLInputElement).type === "hidden") break;
        // The input of a token field is read with the token field.
        if (e.parentElement?.closest("[ct=TOKENIZER]")) break;
        const input = ct === "TOKENIZER" ? (e.querySelector("input, [role=textbox]") ?? e) : inputOf(e);
        done.add(input);
        const lab = labelOf(e, input);
        let value = ct === "PRI" ? norm(e.getAttribute("aria-valuetext")) || lstr(e, "2") : valueOf(input);
        if (ct === "TOKENIZER") {
          // A token field without an input of its own: its lsdata 0 is its DOM id, not a value. Its value is its tokens.
          if (input === e) value = "";
          const tokens = Array.from(e.querySelectorAll("[ct=TOKEN], .lsTokenizer__token, [role=listitem]")).map((x) => textOf(x)).filter(Boolean);
          value = [...tokens, value].filter(Boolean).join("; ");
        }
        const ro = ct === "PRI" || readOnly(e, input);
        const states = [ro ? "read-only" : "edit"];
        if (!ro && (lab.required || input.getAttribute("aria-required") === "true")) states.push("required");
        const wrap = input.closest(".lsField");
        if (!ro && (/lsField--f4\b|lsField--hashelp\b/.test(wrap?.className ?? "") || lstr(e, "7") === "F4LOOKUP" || /FieldHelp(Press|Request)/.test(e.getAttribute("lsevents") ?? ""))) states.push("f4");
        if (greyed(input)) states.push("greyed out");
        add(e, { kind: "field", label: lab.text, value, states });
        break;
      }
      case "CB":
      case "VM": {
        const input = inputOf(e);
        // A variant management names the view of a list ("Standard"); its tooltip says only what it is.
        const lab = ct === "VM" ? { text: "View", required: false } : labelOf(e, input);
        const value = ct === "VM" ? lstr(e, "0") || textOf(e) : valueOf(input) || lstr(e, "5");
        // A dropdown's input is read-only to typing whatever the dropdown is: only aria-readonly says it cannot change.
        const grey = greyed(input) || greyed(e);
        const ro = ct === "VM" ? false : input.getAttribute("aria-readonly") === "true" || e.getAttribute("aria-readonly") === "true" || grey;
        // As controls.ts "entry": S/4 names the list in 3, ECC in aria-controls and in 2.
        const list = [lstr(e, "3"), input.getAttribute("aria-controls"), lstr(e, "2")].map((id) => Array.from(document.getElementById(id ?? "")?.querySelectorAll("[ct=LIB_I], [role=option]") ?? [])).find((l) => l.length);
        const options = ro ? [] : (list ?? []).map((o) => norm(o.getAttribute("data-itemvalue1")) || textOf(o)).filter(Boolean);
        const states = [ro ? "read-only" : "edit"];
        if (!ro && lab.required) states.push("required");
        if (grey) states.push("greyed out");
        add(e, { kind: "dropdown", label: lab.text, value, states, ...(options.length ? { options } : {}) });
        break;
      }
      case "TV": {
        const own = labels.get(e.id);
        const lab = own ? labelOf(e, e) : { text: lstr(e, "1"), required: false };
        const value = lstr(e, "0") || textOf(e);
        if (!value && !lab.text) break;
        if (lab.text) add(e, { kind: "field", label: lab.text, value, states: ["read-only"] });
        else add(e, { kind: "text", label: "", value, states: [] });
        break;
      }
      case "SH": {
        const t = lstr(e, "0") || textOf(e);
        if (t) add(e, { kind: "section", label: t, states: [] });
        break;
      }
      case "G":
      case "TY": {
        const t = ct === "G" ? lstr(e, "1") : lstr(e, "0");
        if (t) add(e, { kind: "section", label: t, states: [] });
        break;
      }
      case "P":
      case "PAHI": {
        // The panels of a tab stack are its tabs.
        if (e.closest("[ct=PST]")) break;
        const t = lstr(e, "8") || lstr(e, "10") || lstr(e, "1");
        if (t) add(e, { kind: "section", label: t, states: [] });
        break;
      }
      case "PST":
      case "HCNP": {
        const items = ct === "PST" ? Array.from(e.querySelectorAll("[role=tab]")) : Array.from(e.querySelectorAll("[ct^=HCNPI]"));
        const options: string[] = [];
        let selected = -1;
        for (const it of items) {
          if (ct === "PST" && it.closest("[ct=PST]") !== e) continue;
          const name = norm(it.getAttribute("data-sap-ls-panel-title")) || textOf(it);
          if (!name || options.includes(name)) continue;
          if (it.getAttribute("aria-selected") === "true" || /[-_]selected\b/i.test((it as HTMLElement).className)) selected = options.length;
          options.push(name);
        }
        if (ct === "PST" && selected < 0) {
          const cur = lstr(e, "11");
          selected = cur ? options.indexOf(cur) : -1;
        }
        if (options.length) add(e, { kind: "tabs", label: "", states: [], options, ...(selected >= 0 ? { selected } : {}) });
        break;
      }
      case "STCS":
      case "ST": {
        const table = readTable(e);
        const har = Array.from(e.querySelectorAll("[ct=HAR]")).find((h) => h.closest("[ct=STCS], [ct=ST]") === e);
        const title = (har ? lstr(har, "1") || lstr(har, "2") || lstr(har, "4") : "") || (ct === "ST" ? lstr(e, "0") : "");
        add(e, { kind: table.tree ? "tree" : "table", label: title, states: [], table });
        break;
      }
      case "RM": {
        const options: string[] = [];
        let selected = -1;
        for (const s of Array.from(e.querySelectorAll("[ct=RMI]"))) {
          const name = lstr(s, "4") || textOf(s);
          if (!name) continue;
          if (lstr(s, "1") === "SELECTED" || s.getAttribute("aria-current") === "step" || /--selected/.test((s as HTMLElement).className)) selected = options.length;
          options.push(name);
        }
        if (options.length) add(e, { kind: "roadmap", label: "", states: [], options, ...(selected >= 0 ? { selected } : {}) });
        break;
      }
      case "MSG": {
        const type = lstr(e, "0").toUpperCase();
        const letter = type.startsWith("E") || type.startsWith("F") || type.startsWith("A") ? "E" : type.startsWith("W") ? "W" : type.startsWith("S") || type.startsWith("O") ? "S" : "I";
        const text = lstr(e, "1") || textOf(e);
        if (text) add(e, { kind: "message", label: letter, value: text, states: [] });
        break;
      }
      case "IMSG": {
        const text = textOf(e);
        if (text) add(e, { kind: "text", label: "", value: text, states: [] });
        break;
      }
      default: {
        if (role === "checkbox" || role === "radio") {
          const lab = labels.get(e.id)?.text || norm(e.getAttribute("aria-label")) || textOf(e) || lstr(e, "4") || norm(e.getAttribute("title"));
          const ro = e.getAttribute("aria-readonly") === "true" || greyed(e);
          add(e, { kind: role, label: lab, states: [e.getAttribute("aria-checked") === "true" ? "x" : " ", ...(ro ? ["read-only"] : [])] });
        }
      }
    }
  }
  return { windows, ms: Date.now() - t0 };
}

/**
 * Runs in the page: the text of the error page Lightspeed shows over the app (`iframe#--ls-errorFrame`, a 500 after Go,
 * SAP-157), "" when its text cannot be read; null when none covers the app. It counts only when it is what a click at
 * the middle of the window reaches (what Playwright reported: "intercepts pointer events"): a frame kept in the page,
 * hidden, off-screen or behind the app, is not an error page. Uses nothing from outside itself.
 */
export function wdaErrorPage(): string | null {
  const f = document.getElementById("--ls-errorFrame") as HTMLIFrameElement | null;
  if (!f) return null;
  const r = f.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return null;
  if (document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2) !== f) return null;
  try {
    return (f.contentDocument?.body?.innerText ?? "").replace(/[\s\u200b]+/g, " ").trim().slice(0, 300);
  } catch {
    return "";
  }
}
