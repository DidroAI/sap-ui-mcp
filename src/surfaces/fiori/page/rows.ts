/** A row of a table by its number. Runs in the page. */

/** The answer of `ui5RowOf`: the row's id and the whole id of the table the handle named, or why there is none. */
export type RowOf = { id: string; table?: string } | { why: string } | null;

/**
 * In the page: the id of row `row` (counted from 0) of a UI5 table or list,
 * found by the table's id from the view; null when no control of this frame
 * has that id. With `col` (a column's title or id): the control in that row's
 * cell, or the row itself when the cell holds only text (a click there is the
 * row's press). Runs in the browser: it uses nothing from outside itself.
 */
export function ui5RowOf(a: { handle: string; row: number; col?: string }): RowOf {
  // biome-ignore lint/suspicious/noExplicitAny: UI5 objects in the page
  type U = any;
  const sap = (window as U).sap;
  if (!sap?.ui?.getCore) return null;
  const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
  const reg = El?.registry ?? sap.ui.getCore().mElements;
  const all: U[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
  const h = String(a.handle ?? "")
    .replace(/^#/, "")
    .replace(/^id=/, "");
  // biome-ignore lint/suspicious/noExplicitAny: UI5 controls
  type C = any;
  // ---- ids: this block is the same in ui5Look, ui5Control and ui5RowOf (test/surfaces/fiori/short-ids.test.ts holds them equal)
  /**
   * Which control a handle names, and the handle the compact view writes for a control. A handle is the whole id;
   * else a tail of it after "--" or "::" ("~" for an app component's prefix); else a tail cut at "-", ":" or "." (a
   * leading ":" left out, 4 characters or more, labels left out). Of several controls, the one on screen. Several on
   * screen, or several and none on screen: `several`, and the action is refused with them, never guessed (a row and
   * the controls in it name the row). A control's handle is the shortest tail that names it, kept while the app is
   * the same and it still names it.
   */
  const idsOf = (controls: C[], seen: (x: C) => boolean) => {
    const byId = new Map<string, C>();
    for (const x of controls) {
      const id = String(x?.getId?.() ?? "");
      if (id && !byId.has(id)) byId.set(id, x);
    }
    const cut = (ch: string) => ch === "-" || ch === ":" || ch === ".";
    let tails: Map<string, C[]> | null = null;
    const tailsOf = (t: string): C[] => {
      if (!tails) {
        const m = new Map<string, C[]>();
        for (const [id, x] of byId)
          for (let i = 1; i < id.length; i++) {
            if (!cut(id.charAt(i - 1))) continue;
            const k = id.slice(i);
            const o = m.get(k);
            if (o) o.push(x);
            else m.set(k, [x]);
          }
        tails = m;
      }
      return tails.get(t) ?? [];
    };
    const squeeze = (id: string) => id.replace(/(^|-)application-[\w.]+-[\w.]+-component---/g, "$1~");
    // The tails after "--" or "::" of each squeezed id, built once per read as the tails are: a look asks for many handles.
    let sq: Map<string, C[]> | null = null;
    const squeezedOf = (h: string): C[] => {
      if (!sq) {
        const m = new Map<string, C[]>();
        for (const x of controls) {
          const s = `--${squeeze(String(x?.getId?.() ?? ""))}`;
          if (!s.includes("~")) continue;
          for (let i = 2; i <= s.length; i++) {
            const at = s.slice(i - 2, i);
            const k = s.slice(i);
            if ((at !== "--" && at !== "::") || !k.includes("~")) continue;
            const o = m.get(k);
            if (o) o.push(x);
            else m.set(k, [x]);
          }
        }
        sq = m;
      }
      return sq.get(h) ?? [];
    };
    /**
     * The page a control sits on when its app keeps that page behind the page on show (SAP-220): a page of a
     * NavContainer other than its current one (the list behind its object page, the page before a drill-down, an app
     * the launchpad keeps among its pages). null for a control of the page on show. A control there is not on show,
     * whatever its size: a handle names the control of the page on show, and the look leaves the page out.
     */
    const keptMemo = new Map<C, C>();
    const keptPage = (x: C): C => {
      const chain: C[] = [];
      let out: C = null;
      for (let k = x, i = 0; k && i < 80; k = k.getParent?.(), i++) {
        const known = keptMemo.get(k);
        if (known !== undefined) {
          out = known;
          break;
        }
        chain.push(k);
        try {
          const p = k.getParent?.();
          const cur = p?.isA?.("sap.m.NavContainer") ? p.getCurrentPage?.() : null;
          if (cur && cur !== k && (k.sParentAggregationName === "pages" || (p.getPages?.() ?? []).includes(k))) {
            out = k;
            break;
          }
        } catch {
          /* a container that cannot say */
        }
      }
      for (const k of chain) keptMemo.set(k, out);
      return out;
    };
    const shown = (x: C) => {
      try {
        return !!seen(x) && !keptPage(x);
      } catch {
        return false;
      }
    };
    /**
     * The launchpad app a control belongs to ("PurchaseOrderItem-monitorPurDocItems"): the launchpad names each app's
     * component "application-<Object>-<action>-component". A freestyle app's ids begin with it; a Fiori elements app's
     * do not (rel084 live, SAP-220), so its owner component is asked, and that one's owner, up to the app's; a filter a
     * smart filter bar made has no owner (0.9.1 check), so its parents are asked the same. "" for none of the apps.
     */
    const named = (s: unknown) => /^application-([A-Za-z0-9_]+-[A-Za-z0-9_]+)-component(?:---|$)/.exec(String(s ?? ""))?.[1] ?? "";
    let Component: C = null;
    try {
      Component = sap?.ui?.require?.("sap/ui/core/Component") ?? null;
    } catch {
      Component = null;
    }
    const ownerApp = (x: C): string => {
      try {
        let owner = Component?.getOwnerIdFor?.(x);
        for (let i = 0; owner && i < 8; i++) {
          const app = named(owner);
          if (app) return app;
          const comp = Component.get?.(owner) ?? Component.registry?.get?.(owner) ?? sap.ui.getCore?.()?.getComponent?.(owner);
          owner = comp ? Component.getOwnerIdFor(comp) : undefined;
        }
      } catch {
        /* no owner to ask */
      }
      return "";
    };
    const appMemo = new Map<C, string>();
    const appOf = (x: C): string => {
      const chain: C[] = [];
      let out = "";
      try {
        for (let k = x, i = 0; k && i < 80; k = k.getParent?.(), i++) {
          const known = appMemo.get(k);
          if (known !== undefined) {
            out = known;
            break;
          }
          chain.push(k);
          out = named(k.getId?.()) || ownerApp(k);
          if (out) break;
        }
      } catch {
        /* a parent that cannot say */
      }
      for (const k of chain) appMemo.set(k, out);
      return out;
    };
    /** The launchpad app this tab shows; "" in an app's own frame or an address that names none. */
    let showing = "";
    try {
      if ((window.top ?? window) === window) showing = /^#([A-Za-z0-9_]+-[A-Za-z0-9_]+)/.exec(String(location.hash ?? ""))?.[1] ?? "";
    } catch {
      showing = "";
    }
    /** A control of another app the launchpad keeps in the background: not the app this tab shows, its top not on show. */
    const elsewhere = (x: C): boolean => {
      const app = showing ? appOf(x) : "";
      if (!app || app === showing) return false;
      try {
        let top: C = x;
        for (let p = x.getParent?.(), i = 0; p && i < 80; p = p.getParent?.(), i++) if (typeof p.getDomRef === "function") top = p;
        return !seen(top);
      } catch {
        return false;
      }
    };
    const pick = (hits: C[]): { one?: C; several?: C[] } | null => {
      const u = Array.from(new Set(hits));
      if (!u.length) return null;
      const vis = u.filter(shown);
      if (vis.length === 1) return { one: vis[0] };
      if (!vis.length && u.length === 1) return { one: u[0] };
      // None on show: the one of the page and the app on show, not of a page or an app kept behind them (0.9.1 check:
      // "btnGo" named the Go in the collapsed header of the app on show and the Go of each of two apps the launchpad kept).
      const here = vis.length ? vis : u.filter((x) => !keptPage(x) && !elsewhere(x));
      if (!vis.length && here.length === 1) return { one: here[0] };
      const many = vis.length ? vis : here.length ? here : u;
      // A row and the controls in it ("__clone19": a ColumnListItem and its cells) name the row: the agent writes it so.
      const rows = many.filter((x) => {
        try {
          return !!x.isA?.("sap.m.ListItemBase");
        } catch {
          return false;
        }
      });
      const row = rows.length === 1 ? rows[0] : null;
      const inRow = (x: C) => {
        for (let p = x, i = 0; p && i < 40; p = p.getParent?.(), i++) if (p === row) return true;
        return false;
      };
      if (row && many.every(inRow)) return { one: row };
      return { several: many };
    };
    // What each handle names, asked once per read: the look asks again for the handles it tries.
    const asked = new Map<string, { one?: C; several?: C[] }>();
    const find = (raw: unknown): { one?: C; several?: C[] } => {
      const h = String(raw ?? "")
        .trim()
        .replace(/^#/, "")
        .replace(/^id=/, "");
      if (!h) return {};
      const exact = byId.get(h);
      if (exact) return { one: exact };
      const known = asked.get(h);
      if (known) return known;
      const r = resolve(h);
      asked.set(h, r);
      return r;
    };
    const resolve = (h: string): { one?: C; several?: C[] } => {
      const after = tailsOf(h).filter((x) => {
        const id = String(x.getId());
        const sep = id.slice(id.length - h.length - 2, id.length - h.length);
        return sep === "--" || sep === "::";
      });
      const squeezed = h.includes("~") ? squeezedOf(h) : [];
      const named = pick([...after, ...squeezed]);
      if (named) return named;
      const t = h.replace(/^:+/, "");
      if (t.length < 4) return {};
      const whole = byId.get(t);
      const label = (x: C) => {
        try {
          return !!x.isA?.("sap.m.Label");
        } catch {
          return false;
        }
      };
      return pick([...(whole ? [whole] : []), ...tailsOf(t)].filter((x) => !label(x))) ?? {};
    };
    const w = window as C;
    let app = "";
    try {
      app = `${location.pathname ?? ""}${String(location.hash ?? "").split(/[&?]/)[0]}`;
    } catch {
      /* no address */
    }
    if (!w.__sapMcpIds || w.__sapMcpIds.app !== app || w.__sapMcpIds.n > 5000) w.__sapMcpIds = { app, n: 0, of: {} };
    const memo: { n: number; of: Record<string, string> } = w.__sapMcpIds;
    const handle = (x: C): string => {
      const id = String(x?.getId?.() ?? "");
      if (!id) return id;
      const kept = memo.of[id];
      if (kept && find(kept).one === x) return kept;
      const tries: string[] = [];
      for (let i = id.length - 1; i > 0; i--) {
        if (!cut(id.charAt(i - 1))) continue;
        const t = id.slice(i);
        if (!cut(t.charAt(0)) && !/^\d+$/.test(t)) tries.push(t);
      }
      const parts = id.split(/(--|::)/);
      for (let k = parts.length - 1; k >= 0; k -= 2) {
        const t = parts.slice(k).join("");
        const s = squeeze(t);
        if (s !== t) tries.push(s);
      }
      tries.sort((p, q) => p.length - q.length);
      // A kept handle that names other controls too for now (a popup's own "...-btnGo" beside the page's "btnGo") stays
      // kept: the control gets a longer one meanwhile, and its own again once they are gone (field test 2026-12-13).
      for (const t of tries)
        if (t.length < id.length && find(t).one === x) {
          if (!kept) {
            memo.of[id] = t;
            memo.n++;
          }
          return t;
        }
      return id;
    };
    return { find, handle, control: (id: string): C => byId.get(id), keptPage, appOf, elsewhere, showing };
  };
  // ---- end of ids
  // The id, or a handle that names one control: ui5Control's rule (idsOf), so the row judged is the row acted on.
  const found = idsOf(all, (x: C) => x.getDomRef?.()?.getBoundingClientRect?.().width > 0).find(h);
  if (found.several) return { why: `"${h}" names ${found.several.length} controls, not one table: use the id of the table from sap_look` };
  let c: U = found.one ?? null;
  if (!c) return null;
  const table = String(c.getId());
  // A smart or an mdc table wraps the table that holds the rows.
  for (let i = 0; i < 3 && c && !c.getItems && !c.getRows; i++) c = c.getTable?.() ?? c._oTable;
  if (!c) return { why: `${h} is not a table or a list` };
  const norm = (x: unknown) => String(x ?? "").replace(/\s+/g, " ").trim();
  /**
   * The row's id, or with `col` the control of its cell in that column (by the column's title, or its id or a tail of
   * it). A cell of text alone, or one whose control takes no input or press, gives the row: a click there presses it.
   */
  const inCell = (row: U, cols: U[], header: (x: U) => U): RowOf => {
    if (a.col === undefined || a.col === "") return { id: row.getId(), table };
    const want = norm(a.col).toLowerCase();
    // A column's title: its header's text, else its header's label's (a V4 table's column header), else what the header
    // shows (MD-01, P2P-06 of the M5 field test: "its columns are: " with none).
    const titleOf = (x: U): string => {
      const hd: U = header(x);
      const said = (f: () => unknown) => {
        try {
          return norm(f());
        } catch {
          return "";
        }
      };
      return said(() => hd?.getText?.()) || said(() => hd?.getLabel?.()?.getText?.()) || said(() => hd?.getDomRef?.()?.innerText ?? hd?.getDomRef?.()?.textContent);
    };
    const titles = cols.map(titleOf);
    const k = cols.findIndex((x: U, i: number) => {
      const id = String(x.getId?.() ?? "").toLowerCase();
      return titles[i]?.toLowerCase() === want || id === want || (/[-:]$/.test(id.slice(0, id.length - want.length)) && id.endsWith(want));
    });
    // No column says its title: the row, as a press on a cell of text is.
    if (k < 0 && !titles.some(Boolean)) return { id: row.getId(), table };
    if (k < 0) return { why: `${h} has no column "${a.col}"; its columns are: ${titles.filter(Boolean).join(" | ")}` };
    const cell: U = (row.getCells?.() ?? [])[k];
    if (!cell) return { id: row.getId(), table };
    const d: Element | null = cell.getDomRef?.() ?? null;
    const own = "a, button, input, textarea, select, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='combobox']";
    const inner: Element | null = d ? (d.matches?.(own) ? d : (d.querySelector?.(own) ?? null)) : null;
    if (!inner) return { id: row.getId(), table };
    // The control that drew that element: the cell's own, or one inside it (a link in a box).
    const host = inner.closest?.("[data-sap-ui]");
    const at = host && d?.contains?.(host) && host.id ? host.id : String(cell.getId());
    return { id: at, table };
  };
  if (typeof c.getItems === "function") {
    const items: U[] = c.getItems().filter((x: U) => !x.isA?.("sap.m.GroupHeaderListItem"));
    const it = items[a.row];
    if (it) return inCell(it, c.getColumns?.() ?? [], (x: U) => x.getHeader?.());
    const total = c.getBinding?.("items")?.getLength?.();
    if (typeof total === "number" && a.row >= total && total <= items.length) return { why: `row ${a.row} of ${h}: the table has ${total ? `${total} row${total === 1 ? " (row 0)" : `s (rows 0 to ${total - 1})`}` : "no rows"}` };
    return { why: `${h} has ${items.length} rows loaded; row ${a.row} is not among them` };
  }
  if (typeof c.getRows === "function") {
    const first: number = c.getFirstVisibleRow?.() ?? 0;
    const rows: U[] = c.getRows();
    // A row's data, also from a model with a name (a TreeTable bound to "h>/nodes"): getBindingContext() alone asks the
    // default model, which such a row has none of (GitHub #137).
    const model = c.getBindingInfo?.("rows")?.model;
    const data = (x: U) => x.getRowBindingContext?.() ?? x.getBindingContext?.(model);
    // By the row's own index, as the view numbers it: a row fixed at the bottom (a total row) is drawn after the
    // others with an index of its own.
    const byIndex = rows.find((x: U) => !!data(x) && typeof x.getIndex === "function" && x.getIndex() === a.row);
    const r = byIndex ?? (rows.some((x: U) => typeof x.getIndex === "function") ? undefined : rows[a.row - first]);
    if (!r || !data(r)) {
      // A row past the data: the table's rows, not a scroll to a row that is not there (fs-create-gr: "rows 0 to 9 are"
      // of a table of 1 row, whose other drawn rows are empty).
      const total = c.getBinding?.("rows")?.getLength?.();
      if (typeof total === "number" && a.row >= total) return { why: `row ${a.row} of ${h}: the table has ${total ? `${total} row${total === 1 ? " (row 0)" : `s (rows 0 to ${total - 1})`}` : "no rows"}` };
      // The rows on screen: those that hold data.
      const shown = rows.filter((x: U) => !!data(x)).map((x: U, i: number) => (typeof x.getIndex === "function" ? Number(x.getIndex()) : first + i));
      const span = shown.length ? `rows ${Math.min(...shown)} to ${Math.max(...shown)} are` : "no row of it is";
      return { why: `row ${a.row} of ${h} is not on screen (${span}): scroll to it first ({"do":"scroll","id":"${a.handle}","to":${a.row}})` };
    }
    // A grid row has a cell for each visible column, in their order.
    return inCell(r, (c.getColumns?.() ?? []).filter((x: U) => x.getVisible?.() !== false), (x: U) => x.getLabel?.() ?? x.getMultiLabels?.()?.[0]);
  }
  return { why: `${h} is not a table or a list` };
}
