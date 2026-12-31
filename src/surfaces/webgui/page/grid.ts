/** Rows, cells and columns of grids and table controls, and scrolling. Runs in the page. */
import { carriesMatcher, matchNamed } from "../../../core/match.js";

/**
 * A row of a smart table (grid, tree, value-help list) and one of its cells,
 * marked for Playwright; with a column and no row or node, the column's
 * header. A node is named by its key, or by its line (trees.ts nodeByText
 * finds a text's). A column the table does not have, one the row has no cell of, or a name several columns
 * fit, is said, not guessed. A column taken by its number has its id noted on the cell marked (markedColumn).
 */
export function markRow(a: { sid: string; row?: number | undefined; node?: string | undefined; line?: number | undefined; col?: string | number | undefined; dbl?: boolean | undefined }, match = matchNamed): string {
  // Web GUI of S/4HANA 2025 breaks String.prototype.matchAll (as Web GUI breaks trim): loop with exec.
  const execAll = (text: string, re: RegExp): RegExpExecArray[] => {
    const out: RegExpExecArray[] = [];
    const g = new RegExp(
      re.source,
      re.flags.includes("g") ? re.flags : `${re.flags}g`,
    );
    for (let m = g.exec(text); m; m = g.exec(text)) out.push(m);
    return out;
  };
  for (const e of Array.from(document.querySelectorAll("[data-sap-act],[data-sap-col]"))) {
    e.removeAttribute("data-sap-act");
    e.removeAttribute("data-sap-col");
  }
  const sidOf = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? "";
    return (
      /OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ??
      /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ??
      ""
    ).replace(/\\\\/g, "\\");
  };
  const roots = Array.from(
    document.querySelectorAll(
      "[data-ls*=\"Type:'GuiGridView'\"],[data-ls*=\"Type:'GuiTree'\"],[data-ls*=\"Type:'GuiSearchHelpResult'\"],[data-ls*=\"Type:'GuiValueHelpResult'\"]",
    ),
  ).filter((el) => el.getBoundingClientRect().width > 0);
  const want = a.sid;
  const root =
    roots.find((el) => sidOf(el) === want) ??
    // Without an id, the only tree or grid of the screen. An id that names none is not guessed:
    // it may come from an earlier screen, and the one grid here is then another control.
    (want === "" && roots.length === 1 ? roots[0] : undefined);
  if (!root) return `no tree or grid named ${want || "(no id given)"} on this screen`;
  const tds = Array.from(
    root.querySelectorAll("td[lsmatrixrowindex][lsmatrixcolindex]"),
  ).filter((td) => td.getAttribute("subct") !== "SC");
  let rowIdx: number | undefined;
  if (a.node !== undefined) {
    const strip = (s: string) =>
      s.replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
    const ls = root.getAttribute("data-ls") ?? "";
    const keys = [
      ...execAll(
        /nodeindexes:\[(.*?)\]\]/.exec(ls)?.[1] ?? "",
        /\['((?:[^'\\]|\\.)*)',/g,
      ),
    ].map((x) => strip(x[1] ?? ""));
    const want = strip(String(a.node));
    const rows = Array.from(root.querySelectorAll("tr[iidx]"));
    const keyOf = (t: Element) =>
      strip((t.getAttribute("dddata") ?? "").split("#")[0] ?? "") ||
      keys[Number(t.getAttribute("iidx"))] ||
      "";
    // Of several rows the page holds for a node (GitHub #273: S/4HANA 2023 FPS03 keeps rows that are no line of the
    // tree), the drawn one, else the one on the line the tree indexes the node on, else the first one.
    const frame = root.getBoundingClientRect();
    const onScreen = (t: Element) => {
      const r = (t.querySelector("td[subct='HIC']") ?? t).getBoundingClientRect();
      return r.height > 0 && r.bottom > frame.top + 2 && r.top < frame.bottom - 2;
    };
    const indexed = (t: Element) => {
      const k = keys[Number(t.getAttribute("iidx"))];
      return !!k && k.replace(/\s+/g, "") === keyOf(t).replace(/\s+/g, "");
    };
    const pick = (hits: Element[]) => hits.find(onScreen) ?? hits.find(indexed) ?? hits[0];
    const tr = pick(rows.filter((t) => (a.line !== undefined ? Number(t.getAttribute("iidx")) === a.line : keyOf(t) === want)));
    if (!tr) return `no node ${a.node}`;
    // The node's own row number in the table: a tree with a header row starts its nodes at 1, one without at 0.
    const own = tr.querySelector("td[lsmatrixrowindex]");
    rowIdx = own ? Number(own.getAttribute("lsmatrixrowindex")) : Number(tr.getAttribute("iidx")) + 1;
  } else rowIdx = Number(a.row ?? 0) + 1;
  // The column `col` names: by its id (VBELN), its title, its number counted from 0, or a part of its title that no
  // other column has. A number is never a part of a title ("5" is not "Street 5"), and a part is no name while a
  // column scrolled out of view, whose title is not known, may have it as its whole title.
  const colIds = (/ColumnI[dD]s:\[([^\]]*)\]/.exec(root.getAttribute("data-ls") ?? "")?.[1] ?? "")
    .split(",")
    .filter(Boolean)
    .map((x) => x.replace(/^'|'$/g, ""));
  const ths = Array.from(root.querySelectorAll("th[lsmatrixcolindex]"));
  const thAt = (ci: number) => ths.find((t) => Number(t.getAttribute("lsmatrixcolindex")) === ci);
  const columns: { key: string; texts: string[]; ci: number }[] = [];
  for (const t of ths) {
    const ci = Number(t.getAttribute("lsmatrixcolindex"));
    const sid = sidOf(t);
    const at = sid.indexOf("/col");
    const key = at < 0 ? "" : sid.slice(at + 4);
    const title = t.getAttribute("title") || (t as HTMLElement).innerText || "";
    const had = columns.find((c) => c.ci === ci);
    if (!had) columns.push({ key, texts: [title], ci });
    else {
      had.key ||= key;
      had.texts.push(title);
    }
  }
  // A column scrolled out of view has no header drawn: its id alone.
  colIds.forEach((id, i) => {
    if (columns.some((c) => c.key === id)) return;
    const drawn = columns.find((c) => c.ci === i + 1 && !c.key);
    if (drawn) drawn.key = id;
    else columns.push({ key: id, texts: [], ci: i + 1 });
  });
  const column = (col: string): { th: Element | undefined; ci: number; numbered?: boolean; why?: string } => {
    let m = match(columns, col, "text");
    if (!m.hits.length && /^\s*\d+\s*$/.test(col)) {
      const n = !colIds.length || Number(col) < colIds.length ? Number(col) + 1 : NaN;
      return { th: thAt(n), ci: n, numbered: true };
    }
    if (!m.hits.length) {
      m = match(columns, col);
      const unknown = columns.filter((c) => !c.texts.length).map((c) => c.key);
      if (m.hits.length && unknown.length) {
        const fits = m.hits.slice(0, 8).map((i) => `${columns[i]?.key}=${(columns[i]?.texts[0] ?? "").replace(/\s+/g, " ")}`);
        const more = (all: number) => (all > 8 ? ", ..." : "");
        const why = `"${col}" is only a part of a column title in ${sidOf(root)} (${fits.join(", ")}${more(m.hits.length)}), and the titles of columns out of view are not known (${unknown.slice(0, 8).join(", ")}${more(unknown.length)}). Give "col" as the id of the one meant; {"do":"scroll","id":"${sidOf(root)}","to":"right"} shows more titles`;
        return { th: undefined, ci: NaN, why };
      }
    }
    const ci = m.hits.length === 1 ? (columns[m.hits[0] as number]?.ci ?? NaN) : NaN;
    return { th: thAt(ci), ci, ...(m.several ? { why: `"${col}" fits several columns of ${sidOf(root)}: ${m.several}. Give "col" as the id of the one meant` } : {}) };
  };
  // Each column with its title, as the view's line writes it (P2P-01: "col":"WERKS" was answered with bare ids, and the
  // next call was a look for "Plant"). A column scrolled out of view has no header drawn: its id alone.
  const titled = (id: string) => {
    const th = ths.find((t) => sidOf(t).endsWith(`/col${id}`));
    const title = th ? (th.getAttribute("title") || (th as HTMLElement).innerText || "").replace(/\s+/g, " ").trim() : "";
    return title ? `${id}=${title}` : id;
  };
  const noColumn = (col: string) => `no column ${col} in ${sidOf(root)}${colIds.length ? `: its columns are ${colIds.slice(0, 60).map(titled).join(", ")}${colIds.length > 60 ? ", ..." : ""}` : ""}`;
  // An item of a tree node (an icon that is a link), named as the view names it.
  if (a.node !== undefined && a.col !== undefined && a.col !== "") {
    const tr = tds.find((td) => Number(td.getAttribute("lsmatrixrowindex")) === rowIdx)?.closest("tr");
    const item = Array.from(tr?.querySelectorAll("a[ct='LN']") ?? []).find((e) => e.id.endsWith(`#${a.col}#i`));
    // An item of a row that is not drawn (the tree is scrolled past it) takes no click: the caller scrolls first.
    const box = root.getBoundingClientRect();
    const r = item?.getBoundingClientRect();
    if (item && r && !(r.height > 0 && r.bottom > box.top + 2 && r.top < box.bottom - 2)) return `row ${a.node} is not on screen`;
    if (item) {
      item.setAttribute("data-sap-act", "cell");
      return "ok";
    }
  }
  const named = a.col !== undefined && a.col !== "" ? column(String(a.col)) : undefined;
  if (named?.why) return named.why;
  if (named && Number.isNaN(named.ci)) return noColumn(String(a.col));
  const numbered = (named?.numbered && colIds[named.ci - 1]) || "";
  // A column without a row or a node: the column itself, by its header.
  if (named && a.row === undefined && a.node === undefined) {
    const r = named.th?.getBoundingClientRect();
    if (!named.th || !r || r.width <= 0 || r.height <= 0) return `the header of column ${a.col} is not on screen`;
    named.th.setAttribute("data-sap-act", "cell");
    if (numbered) named.th.setAttribute("data-sap-col", numbered);
    return "ok";
  }
  // Only rows that are drawn: Web GUI keeps rows it scrolled away from in the page, without a size.
  const box = root.getBoundingClientRect();
  const drawn = (td: Element) => {
    const r = td.getBoundingClientRect();
    return r.height > 0 && r.bottom > box.top + 2 && r.top < box.bottom - 2;
  };
  const inRow = tds.filter(
    (td) => Number(td.getAttribute("lsmatrixrowindex")) === rowIdx && drawn(td),
  );
  if (!inRow.length) return `row ${a.row ?? a.node} is not on screen`;
  let cell: Element | undefined;
  if (named) cell = inRow.find((td) => Number(td.getAttribute("lsmatrixcolindex")) === named.ci);
  const hicCell = inRow.find((td) => td.getAttribute("subct") === "HIC");
  const isTree = /Type:'GuiTree'/.test(root.getAttribute("data-ls") ?? "");
  // A column named and no cell of it in the row: said, never another column's cell. A tree's first column is its
  // hierarchy, whose cell is taken below.
  if (named && !cell && !(isTree && hicCell && named.ci === Math.min(...columns.map((c) => c.ci)))) {
    const sid = sidOf(root);
    const what = `column ${a.col}${numbered ? ` (${numbered})` : ""} of ${sid}`;
    if (named.th || isTree) return `${a.node === undefined ? `row ${a.row}` : `node ${a.node}`} has no cell in ${what} on this page: nothing was done`;
    // Fixed columns on the left are always drawn: only a column past the last one drawn is to the right.
    const to = named.ci > Math.max(...inRow.map((td) => Number(td.getAttribute("lsmatrixcolindex")))) ? "right" : "left";
    return `${what} is out of view: {"do":"scroll","id":"${sid}","to":"${to}"} until the view lists it, then repeat this action`;
  }
  // A tree's hierarchy column named by its title ("Dialog Structure"): the node's text in it, as without a column.
  if (isTree && cell && cell === hicCell) cell = undefined;
  // A tree node is opened on its text (in the hierarchy cell); a grid row on its first filled cell.
  // (The first text element of the cell is an empty one without a size: a click on it waited 5 s and hit nothing.)
  const sized = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // A node whose text is a link (a view cluster's dialog structure: OVA2, VTLA) is double-clicked on that text: the
  // middle of its cell is empty space past a short, indented text, and a double-click there stays in the page (SAP-135).
  if (!cell && isTree && hicCell)
    cell =
      // Not the "Empty" placeholder S/4HANA 2023 draws before an SAP Easy Access node's text.
      Array.from(hicCell.querySelectorAll("[ct='TV']")).find((e) => sized(e) && !e.matches("[data-emptytext='true'],[class*='--emptytext']")) ??
      Array.from(hicCell.querySelectorAll("[ct='TV']")).find(sized) ??
      (a.dbl ? Array.from(hicCell.querySelectorAll("a[ct='LN']")).find((e) => sized(e) && (e.textContent ?? "").replace(/[\s\u00a0]+/g, "")) : undefined) ??
      hicCell;
  cell ??=
    inRow.find(
      (td) =>
        td.getAttribute("subct") !== "HIC" &&
        (td as HTMLElement).innerText.replace(/\s/g, ""),
    ) ?? inRow[0];
  cell!.setAttribute("data-sap-act", "cell");
  if (numbered) cell!.setAttribute("data-sap-col", numbered);
  // Hierarchy cell: the expander icon and the node text.
  const hic = inRow.find((td) => td.getAttribute("subct") === "HIC");
  // The icon itself where the page marks it (its class, its aria state), else what runs the expand or collapse
  // (acf, the cell's altaction). Not [class*='Col']: urColorTxtStandard is the node's text, whose click only selects (#273).
  const sized2 = (e: Element | null | undefined) => {
    const r = e?.getBoundingClientRect();
    return !!r && r.width > 0 && r.height > 0;
  };
  const exp = hic
    ? ([
        ".urSTExpClo,.urSTExpOp,[class*='urSTExp'],.lsSTStatusIcon--collapsed,.lsSTStatusIcon--expanded",
        "[aria-expanded]",
        "[acf='HICEXP'],[acf='HICCOL'],[acf*='EXP'],[acf*='COL']",
      ]
        .map((q) => Array.from(hic.querySelectorAll(q)).find(sized2))
        .find(Boolean) ??
      Array.from(hic.querySelectorAll(".lsSTStatusIcon,.lsSTStatusImg")).find(sized2) ??
      (/HIC(EXP|COL)/.test(hic.getAttribute("altaction") ?? "") ? Array.from(hic.querySelectorAll(".lsSTHierarchicalSpace")).find(sized2) : undefined))
    : undefined;
  exp?.setAttribute("data-sap-act", "expander");
  return "ok";
}

carriesMatcher(markRow);

/** The id of the column markRow just took by its number, for the answer; "" when it was named otherwise. */
export function markedColumn(): string {
  return document.querySelector("[data-sap-act='cell'][data-sap-col]")?.getAttribute("data-sap-col") ?? "";
}

export interface Scrolled {
  /** Scripting id of the control that was scrolled. */
  sid: string;
  /** First row shown before and after, counted from 0. */
  from: number;
  first: number;
  visible: number;
  total: number;
  /** The first row the scroll aimed at, from 0, within the rows the control can start at. */
  aimed?: number;
  /** False when this Web GUI gives no access to its scrollbar object: the caller then clicks the scrollbar. */
  moved: boolean;
  /** DOM id of the scrollbar, for the caller's fallback. */
  bar: string;
}

/**
 * Scrolls a grid, a table control, a tree, a value-help list or a classic
 * list to a row. Web GUI draws only the rows in view and asks the server for
 * others when its scrollbar moves, so the scrollbar object is what is moved:
 * its own `scrollToPosition`, which sends that request. The object is not
 * reachable by id; it is caught from the event it handles.
 *
 * `to`: a row counted from 0, or "next", "prev", "first", "last"; "here"
 * moves nothing and says where the control is.
 * `px`: a sideways step in pixels instead of a page, on a table control
 * whose scrollbar counts pixels (a cell brought wholly into view, SAP-202).
 * Answers a text when there is nothing to scroll.
 */
export function scrollControl(a: { sid: string; to: number | string; px?: number }): Scrolled | string {
  const sidOf = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? "";
    return (/OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "").replace(/\\\\/g, "\\");
  };
  const KINDS = /Type:'(GuiTableControl|GuiGridView|GuiTree|GuiSearchHelpResult|GuiValueHelpResult|ABAPLIST)'/;
  const roots = Array.from(document.querySelectorAll("[data-ls*='SID:']")).filter((el) => KINDS.test(el.getAttribute("data-ls") ?? "") && el.getBoundingClientRect().width > 0);
  const root = roots.find((el) => sidOf(el) === a.sid);
  if (!root) return `no grid, table, tree or list named ${a.sid}`;
  // The scrollbars name their control's DOM id in key 6 (tree#105 written tree\x23105).
  const unesc = (x: string) =>
    x.replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, "$1");
  const sideways = a.to === "right" || a.to === "left" || a.to === "leftmost" || a.to === "rightmost";
  const shown = (e: Element) => (sideways ? (e as HTMLElement).offsetWidth > 0 : (e as HTMLElement).offsetHeight > 0);
  const isTree = /Type:'GuiTree'/.test(root.getAttribute("data-ls") ?? "");
  // The control names its scrollbars (vsbid, hsbid); else a scrollbar names its control in key 6, quoted either way.
  // A tree's own vertical bar counts even when the theme hides it until hovered (GitHub #273).
  const named = document.getElementById(root.getAttribute(sideways ? "hsbid" : "vsbid") ?? "");
  const bar =
    (named?.getAttribute("ct") === "SCB" && (shown(named) || (isTree && !sideways)) ? named : undefined) ??
    Array.from(document.querySelectorAll("[ct='SCB']")).find((e) => {
      const ls = e.getAttribute("data-ls") ?? e.getAttribute("lsdata") ?? "";
      // Key 6, or sScrolledElementId where the page names its keys (S/4HANA 2023 FPS03).
      const m = /[{,]\s*"?(?:6|sScrolledElementId)"?\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/.exec(ls);
      const owner = unesc(m?.[1] ?? m?.[2] ?? "");
      const horizontal = /HORIZONTAL/.test(`${ls} ${e.getAttribute("scd") ?? ""}`);
      return owner === root.id && horizontal === sideways && shown(e);
    });
  // A list's scrollbar that counts nothing (no key 10: the reader says "all rows shown") is drawn on a list that does
  // not scroll: VKM1 on S/4HANA, where "rows" failed with "the scrollbar could not be read" (SAP-127).
  const counts = (e: Element) => /[{,]"?(?:10|iItemCount)"?:\d/.test(`${e.getAttribute("data-ls") ?? ""} ${e.getAttribute("lsdata") ?? ""}`);
  if (!bar || (!sideways && /Type:'ABAPLIST'/.test(root.getAttribute("data-ls") ?? "") && !counts(bar))) {
    if (sideways) return `all columns of ${a.sid} are on screen: nothing to scroll sideways`;
    // A tree that indexes more nodes than it draws has more lines: without its scrollbar that is said, not "nothing to scroll".
    if (isTree) {
      const indexed = (/nodeindexes:\[(.*?)\]\]/.exec(root.getAttribute("data-ls") ?? "")?.[1] ?? "").split("],[").filter((x) => /'/.test(x)).length;
      const cells = Array.from(root.querySelectorAll("td[subct='HIC']"));
      // Drawn: inside the tree's frame, as the view and treeRows count them (rows clipped by the frame are not).
      const box = root.getBoundingClientRect();
      const drawn = cells.filter((td) => {
        const r = td.getBoundingClientRect();
        return r.height > 0 && r.bottom > box.top + 2 && r.top < box.bottom - 2;
      }).length;
      if (indexed > drawn || cells.length > drawn) return `the scrollbar of ${a.sid} could not be found on this page, so it was not scrolled (${Math.max(indexed, cells.length)} nodes, ${drawn} drawn)`;
    }
    // No scrollbar: SAP drew every row, and the view reads them all, also those the page shows only when
    // scrolled (FD10N, bench FIN-03). The row asked for is brought into the page's view, for a screenshot.
    const grid = /Type:'GuiGridView'/.test(root.getAttribute("data-ls") ?? "");
    const rows = new Set(Array.from(grid ? root.querySelectorAll("td[lsmatrixrowindex]") : []).map((td) => Number(td.getAttribute("lsmatrixrowindex"))).filter((n) => n > 0));
    if (grid && typeof a.to === "number") root.querySelector(`td[lsmatrixrowindex='${a.to + 1}']`)?.closest("tr")?.scrollIntoView({ block: "nearest" });
    // Past the views' cap (core/reads.ts ROW_CAP, 120) the view shows the first rows only: lists.ts adds the read of the rest.
    if (rows.size > 120) return `all rows of ${a.sid} are drawn (0 to ${rows.size - 1}): nothing to scroll`;
    return rows.size ? `all rows of ${a.sid} are drawn (0 to ${rows.size - 1}) and in the view: nothing to scroll` : `all rows of ${a.sid} are drawn and in the view: nothing to scroll`;
  }
  // The scrollbar's object, from the event it handles: it knows where the list is now. The element's
  // lsdata only says where it was when the server last drew it; a grid that scrolls in the page moves on.
  interface Bar {
    scrollToPosition?: (n: number) => void;
    iGetFirstVisibleItem?: () => number;
    iGetMaxScrollTo?: () => number;
    bPixelDirectMode?: boolean;
    iScrollPos?: number;
    iLargeChange?: number;
    iScrollClipping?: number;
    iScrollRange?: number;
  }
  const w = window as unknown as { UCF_Scrollbar?: { prototype: Record<string, unknown> } };
  const proto = w.UCF_Scrollbar?.prototype;
  let control: Bar | undefined;
  if (proto && typeof proto.onmouseup === "function" && typeof proto.scrollToPosition === "function") {
    const original = proto.onmouseup;
    proto.onmouseup = function (this: Bar) {
      control = this;
    };
    try {
      bar.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    } finally {
      proto.onmouseup = original;
    }
  }
  const live = control as Bar | undefined;
  // The horizontal bar of a table control counts pixels, from 0, and its lsdata holds no position: the
  // object says where it is, how far it goes and what a page is. The table draws the columns in the page.
  if (sideways && live?.bPixelDirectMode === true && typeof live.iScrollPos === "number" && typeof live.scrollToPosition === "function") {
    let end = NaN;
    try {
      end = Number(live.iGetMaxScrollTo?.call(live));
    } catch {
      /* read below as "cannot be read" */
    }
    const at = live.iScrollPos;
    const page = Number(live.iLargeChange) > 0 ? Number(live.iLargeChange) : Number(live.iScrollClipping);
    if (Number.isNaN(end) || !(page > 0)) return `the scrollbar of ${a.sid} could not be read, so it was not scrolled`;
    const step = typeof a.px === "number" && a.px > 0 ? Math.ceil(a.px) : page;
    const to = a.to === "right" ? at + step : a.to === "left" ? at - step : a.to === "leftmost" ? 0 : end;
    const next = Math.min(Math.max(0, to), Math.max(0, end));
    const moved: Scrolled = { sid: a.sid, from: at, first: next, visible: page, total: Number(live.iScrollRange) || end + page, moved: true, bar: bar.id };
    if (next !== at) live.scrollToPosition(next);
    return moved;
  }
  const ls = bar.getAttribute("lsdata") ?? "";
  // Keys by number, or by name (S/4HANA 2023 FPS03): 0 iValue, 1 iMaximum, 3 iLargeChange, 10 iItemCount.
  const NAMES: Record<number, string> = { 0: "iValue", 1: "iMaximum", 3: "iLargeChange", 10: "iItemCount" };
  const num = (k: number) => Number(new RegExp(`[{,]\\s*"?(?:${k}|${NAMES[k] ?? k})"?\\s*:\\s*(-?\\d+)`).exec(ls)?.[1] ?? NaN);
  const asNumber = (f: (() => number) | undefined) => {
    try {
      const v = f?.call(live);
      return typeof v === "number" && v >= 1 ? v : NaN;
    } catch {
      return NaN;
    }
  };
  const livePos = asNumber(live?.iGetFirstVisibleItem);
  const liveMax = asNumber(live?.iGetMaxScrollTo);
  const pos = Number.isNaN(livePos) ? num(0) : livePos;
  const max = Number.isNaN(liveMax) ? num(1) : liveMax;
  // S/4HANA 2025 leaves the page size (key 3) out of a table control's vertical bar: the bar's object holds it.
  const livePage = Number(live?.iLargeChange) > 0 ? Number(live?.iLargeChange) : Number(live?.iScrollClipping) > 0 ? Number(live?.iScrollClipping) : NaN;
  const visible = Number.isNaN(num(3)) ? livePage : num(3);
  const total = num(10);
  if ([pos, max, visible].some((x) => Number.isNaN(x))) return `the scrollbar of ${a.sid} could not be read, so it was not scrolled`;
  let want: number;
  if (typeof a.to === "number") want = a.to + 1;
  else if (a.to === "next" || a.to === "right") want = pos + visible;
  else if (a.to === "prev" || a.to === "left") want = pos - visible;
  else if (a.to === "leftmost") want = 1;
  else if (a.to === "rightmost") want = max;
  else if (a.to === "first") want = 1;
  else if (a.to === "last") want = max;
  else if (a.to === "here") want = pos;
  else return `scroll "to" is a row number, "next", "prev", "first" or "last"; sideways "right", "left", "leftmost" or "rightmost"`;
  want = Math.min(Math.max(1, want), Math.max(1, max));
  const res: Scrolled = { sid: a.sid, from: pos - 1, first: want - 1, aimed: want - 1, visible, total: Number.isNaN(total) ? max + visible - 1 : total, moved: true, bar: bar.id };
  if (want === pos) return res;
  if (!live?.scrollToPosition) return { ...res, first: pos - 1, moved: false };
  live.scrollToPosition(want);
  return res;
}
