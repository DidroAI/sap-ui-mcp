/** The screen of a frame as text, from its UI5 controls. Runs in the page. */
import type { C } from "./types.js";

export interface Ui5LookOptions {
  compact: boolean;
  /** Only this control and what is inside it (an id of the view), whole: also the part below the fold. */
  id?: string;
  /** With id, on a table or list: these rows of the ones the page has loaded (from 0), one line each. */
  rows?: { from: number; to: number };
  /** With id, on a table: only these columns, by title (or the tail of the column's id). */
  cols?: string[];
  /**
   * The whole page as drawn, also what is scrolled away (a search reads it so): each line of a control outside the
   * viewport ends with OFF_SCREEN's mark (view/query.ts), " (off screen: above)" or " (off screen: below)".
   */
  page?: boolean;
  /**
   * The compact view of the page (no id, no page): the ids of rows the agent holds from the view before (the Fiori
   * driver's). Each that its table still draws, the table on screen, stays in the view when it has left the viewport,
   * marked as `page` marks a line: a page scroll or rows grown taller do not take it out (M5 field test, Manage Billing
   * Documents: "4 lines left the view" of a table of 10 loaded rows, and the agent read rows 6-9 again).
   */
  held?: string[];
}

export function ui5Look(opts: Ui5LookOptions): string {
  const w = window as C;
  const sap = w.sap;
  if (!sap?.ui?.getCore) return "";
  const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
  const byId = (id: string): C => (El?.getElementById ? El.getElementById(id) : sap.ui.getCore().byId(id));
  const norm = (s: unknown) =>
    String(s ?? "")
      .replace(/[\s ]+/g, " ")
      .replace(/^ +| +$/g, "");
  const W = innerWidth;
  const H = innerHeight;
  // One control, whole: what is rendered counts, in the viewport or not.
  const whole = !!opts.id;
  // The whole page (a search): the same, and each line drawn outside the viewport says where it is.
  const anywhere = whole || !!opts.page;
  /**
   * Object pages scrolled down: their title and anchor bar stay on top of the scrolled area and hide what is under
   * them. Each such area with the line its cover ends at, and the sections whose content is kept whole (below).
   */
  const clips: [Element, number, Element[]][] = [];
  /** Under an object page's sticky title, and left out of this (compact) view: what is above was scrolled away. */
  let coveredOut = false;
  /**
   * Covered by an object page's sticky title and left out. Only the compact view leaves anything out, and never
   * a control of the selected section or of a section partly in view: gate 2026-12-08 P8, a short last section
   * (Items, selected) lay under the title after a scroll, and the view printed its heading with its table left out,
   * the full view too.
   */
  const covered = (el: Element, r: DOMRect): boolean => {
    for (const [area, top, kept] of clips) if (r.bottom <= top + 1 && area !== el && area.contains(el) && !kept.some((k) => k.contains(el))) return true;
    return false;
  };
  const visible = (el: Element | null) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    // Some containers have zero width while their content shows (NumericContent in OVP cards).
    if (!(r.width > 0 || r.height > 0) || (!anywhere && !(r.bottom > 0 && r.right > 0 && r.top < H && r.left < W))) return false;
    // Under an object page's sticky title: hidden. Bench 2026-12-07 (MD-05): after select "Plants" the view began with
    // the two sections above it, and the agent read the page again to find the section it had selected.
    if (!anywhere && opts.compact && covered(el, r)) {
      coveredOut = true;
      return false;
    }
    return (el as C).checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
  };
  /** Where a control drawn outside the viewport is: above it (or under an object page's sticky title), below, or "". */
  const offScreen = (el: Element): string => {
    const r = el.getBoundingClientRect();
    for (const [area, top] of clips) if (r.bottom <= top + 1 && area !== el && area.contains(el)) return "above";
    if (r.bottom <= 0) return "above";
    if (r.top >= H) return "below";
    if (r.right <= 0 || r.left >= W) return "aside";
    return "";
  };
  const typeName = (c: C): string => c.getMetadata().getName();
  const isA = (c: C, t: string) => {
    try {
      return !!c?.isA?.(t);
    } catch {
      return false;
    }
  };
  const short = (t: string) =>
    t
      .replace(
        /^sap\.(m|f|ui\.core|ui\.layout\.form|ui\.layout|uxap|ui\.comp|ui\.mdc|ui\.table|ui\.unified|suite\.ui\.commons|suite\.ui\.microchart|ushell\.gen\.ui5\.webcomponents(?:-fiori)?\.dist|ushell\.ui\.launchpad|ushell\.ui\.shell|ushell\.ui|viz\.ui5\.controls|fe\.macros|fe\.core)\./,
        "",
      )
      .replace(/^sap\./, "")
      // The class alone: "smartfilterbar.SFBMultiInput" is SFBMultiInput, an app's "z.app.controls.Tile" is Tile.
      .replace(/^.*\./, "");

  const TEXT_PROPS = [
    "title",
    "text",
    "heading",
    "header",
    "subheader",
    "subtitle",
    "intro",
    "description",
    "label",
    "number",
    "numberUnit",
    "unit",
    "info",
    "counter",
    "footer",
    "objectTitle",
    "objectSubtitle",
    "value",
    "placeholder",
    "tooltip",
    "highlightText",
    "scale",
    "indicator",
    "count",
    "messageType",
    "highlight",
    "vizType",
  ];
  const props = (c: C): Record<string, unknown> => {
    const all = c.getMetadata().getAllProperties();
    const o: Record<string, unknown> = {};
    for (const p of TEXT_PROPS) {
      if (!all[p] && p !== "tooltip") continue;
      let v: unknown;
      try {
        v = p === "tooltip" ? c.getTooltip_AsString?.() : c.getProperty(p);
      } catch {
        continue;
      }
      if (v === "None" || v === "Inherit") continue;
      if (typeof v === "string" ? norm(v) !== "" : typeof v === "number" && p !== "value" ? false : v != null && v !== "" && typeof v !== "object")
        o[p] = typeof v === "string" ? norm(v) : v;
    }
    // A password is never written out: by the control's type, or by the input element it renders.
    if (o.value !== undefined) {
      let secret = false;
      try {
        secret = (!!all.type && c.getProperty("type") === "Password") || !!(c.getDomRef?.() as Element | null)?.querySelector?.("input[type='password']") || (c.getFocusDomRef?.() as HTMLInputElement | null)?.type === "password";
      } catch {
        secret = true;
      }
      if (secret) o.value = "***";
    }
    // A formatted text (an error's "View Details") holds its text as HTML: the text without the tags.
    if (isA(c, "sap.m.FormattedText")) {
      const html = String(c.getHtmlText?.() ?? "");
      const plain = norm(
        html
          .replace(/<(br|\/p|\/li|\/div|\/h\d)\b[^>]*>/gi, " ")
          .replace(/<li\b[^>]*>/gi, " - ")
          .replace(/<[^>]*>/g, "")
          .replace(/&nbsp;/g, " ")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;|&apos;/g, "'")
          .replace(/&amp;/g, "&"),
      );
      if (plain) o.text = plain.length > 2000 ? `${plain.slice(0, 2000)} ...` : plain;
    }
    // An empty Text with an empty indicator shows "–" on screen.
    if (o.text === undefined && all.text && c.getEmptyIndicatorMode?.() && c.getEmptyIndicatorMode() !== "Off" && !norm(c.getText?.())) o.text = "–";
    return o;
  };

  // ---- labels: field id -> label text (Label.labelFor, form elements, ariaLabelledBy)
  const labelOf = new Map<string, string>();
  const labelIds = new Set<string>();
  const reg = El?.registry ?? sap.ui.getCore().mElements;
  const allControls: C[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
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
  const ids = idsOf(allControls, (x: C) => x.getDomRef?.()?.getBoundingClientRect?.().width > 0);
  // The rows of the lists and tables on the page, by id, with their table and the object each shows (its path without
  // its draft keys): a row's id the agent read stays good after the table draws its rows anew (ui5Control's redrawnRow).
  try {
    const rows: Record<string, [string, string]> = (w.__sapMcpRows ??= {});
    for (const x of allControls) {
      if (!isA(x, "sap.m.ListItemBase")) continue;
      const t = x.getParent?.();
      // The list's model, also one with a name ("h>/items").
      const path = x.getBindingContext?.(t?.getBindingInfo?.("items")?.model)?.getPath?.();
      if (!path || typeof t?.getItems !== "function") continue;
      rows[x.getId()] = [t.getId(), String(path).replace(/,?\s*(?:DraftUUID=(?:guid)?'[^']*'|DraftUUID=[0-9a-f-]{36}|IsActiveEntity=(?:true|false))/gi, "").replace(/\(\s*,/g, "(")];
    }
    const ids = Object.keys(rows);
    for (const k of ids.slice(0, Math.max(0, ids.length - 3000))) delete rows[k];
  } catch {
    /* rows that cannot answer are not kept */
  }
  // The title of an object page (and its anchor bar) is laid over the top of the page's scrolled area: what is under
  // it is cut off. Read from the page as drawn: the layout's own parts beside that area that cover its top.
  for (const opl of allControls) {
    try {
      if (!isA(opl, "sap.uxap.ObjectPageLayout")) continue;
      const d: Element | null = opl.getDomRef?.() ?? null;
      const area = d ? Array.from(d.children).find((k) => (k as Element).classList?.contains?.("sapUxAPObjectPageWrapper")) : undefined;
      if (!d || !area) continue;
      const ar = area.getBoundingClientRect();
      if (!(ar.width > 0)) continue;
      let top = ar.top;
      for (const k of Array.from(d.children)) {
        if (k === area) continue;
        const r = k.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.top <= ar.top + 4 && r.bottom > top && r.bottom < ar.bottom) top = r.bottom;
      }
      if (top <= ar.top) continue;
      // Kept whole: the selected section, and each section not all under the title (its heading shows).
      const selected = opl.getSelectedSection?.() ?? "";
      const kept: Element[] = [];
      for (const sec of opl.getSections?.() ?? []) {
        const sd: Element | null = sec?.getDomRef?.() ?? null;
        if (sd && (sec.getId?.() === selected || sd.getBoundingClientRect().bottom > top + 1)) kept.push(sd);
      }
      clips.push([area, top, kept]);
    } catch {
      /* a layout that cannot answer cuts nothing */
    }
  }
  // Fields whose label carries the required mark (the asterisk): a filter bar or a form sets it on the label, not
  // on the input, which stays required=false (audit 2026-12-11: a filled required filter showed no mark).
  const requiredByLabel = new Set<string>();
  for (const c of allControls) {
    try {
      if (isA(c, "sap.m.Label") || isA(c, "sap.ui.comp.smartfield.SmartLabel")) {
        const f = c.getLabelFor?.();
        if (f && norm(c.getText())) {
          labelOf.set(f, norm(c.getText()));
          labelIds.add(c.getId());
          if (c.getRequired?.() === true) requiredByLabel.add(f);
        }
      }
      if (isA(c, "sap.ui.layout.form.FormElement") || isA(c, "sap.ui.comp.smartform.GroupElement")) {
        const lab = c.getLabelControl?.() ?? null;
        const txt = norm(c.getLabelText?.() ?? lab?.getText?.() ?? "");
        if (txt) {
          const fields: C[] = c.getFields?.() ?? c.getElements?.() ?? [];
          for (const f of fields) {
            if (!labelOf.has(f.getId())) labelOf.set(f.getId(), txt);
            // One label over several fields (Street / House No.): its mark says one of them is required, not which.
            if (lab?.getRequired?.() === true && fields.length === 1) requiredByLabel.add(f.getId());
          }
          if (lab) labelIds.add(lab.getId());
        }
      }
    } catch {
      /* a control that cannot answer is skipped */
    }
  }
  const labelFor = (c: C): string => {
    let l = labelOf.get(c.getId());
    // SmartField / mdc Field: the label points at the wrapper, the input is inside.
    for (let p = c.getParent?.(), i = 0; !l && p && i < 3; p = p.getParent?.(), i++) l = labelOf.get(p.getId?.());
    if (!l) {
      // An association (ids), or a string property of the same name (sap.m.HeaderContainerItemContainer: "" or
      // ids with spaces). The audit of 2026-12-04 found "[not read: ... .map is not a function]" for the string.
      const aria: unknown = c.getAriaLabelledBy?.();
      const ids: string[] = Array.isArray(aria) ? aria : typeof aria === "string" ? aria.split(/\s+/).filter(Boolean) : [];
      const t = ids.map((id) => byId(id)?.getText?.()).filter(Boolean);
      if (t.length) l = norm(t.join(" "));
    }
    if (!l && (isA(c, "sap.m.InputBase") || isA(c, "sap.m.CheckBox") || isA(c, "sap.m.Switch") || isA(c, "sap.m.Select") || isA(c, "sap.m.DynamicDateRange"))) {
      // Last resort: a Label placed right before the field (or its wrapper) in the same container.
      for (let x = c, i = 0; x && i < 3; x = x.getParent?.(), i++) {
        const p = x.getParent?.();
        const agg = x.sParentAggregationName;
        const sibs: C[] = p && agg ? [].concat(p.getAggregation?.(agg) ?? []) : [];
        const k = sibs.indexOf(x);
        if (k > 0 && isA(sibs[k - 1], "sap.m.Label") && !sibs[k - 1].getLabelFor?.()) {
          labelIds.add(sibs[k - 1].getId());
          if (sibs[k - 1].getRequired?.() === true) requiredByLabel.add(c.getId());
          return norm(sibs[k - 1].getText()).replace(/:$/, "");
        }
      }
    }
    return l ?? "";
  };

  // The label's required mark, on the field or the wrapper its label points at (a SmartField's inner input).
  const labelRequired = (c: C): boolean => {
    if (!["sap.m.InputBase", "sap.m.Select", "sap.m.CheckBox", "sap.m.Switch", "sap.m.DynamicDateRange", "sap.m.RadioButtonGroup", "sap.ui.comp.smartfield.SmartField"].some((t) => isA(c, t))) return false;
    // Up to the first control that has a label (labelFor's walk): a field never takes the mark of a label further out
    // (the search field of a value-help dialog that belongs to a required input).
    let p: C | undefined = c;
    for (let i = 0; p && i < 4; p = p.getParent?.(), i++) {
      const id = p.getId?.();
      if (requiredByLabel.has(id)) return true;
      if (labelOf.has(id) || ["sap.m.Dialog", "sap.m.Popover", "sap.m.ResponsivePopover"].some((t) => isA(p as C, t))) return false;
    }
    return false;
  };

  /**
   * A node of a UI5 tree (SAP-194): a row of a TreeTable or an item of a sap.m.Tree, with its tree, its index there,
   * whether it is open, whether it has nodes under it (false: a leaf; undefined: not known) and its level from 1.
   * Null for any other control.
   */
  const treeNode = (c: C): { tree: C; grid: boolean; i: number; open: boolean; parent?: boolean | undefined; level?: number } | null => {
    try {
      const t: C = c?.getParent?.();
      if (isA(c, "sap.ui.table.Row") && isA(t, "sap.ui.table.TreeTable")) {
        const i = Number(c.getIndex?.());
        const b: C = t.getBinding?.("rows");
        const node: C = b?.getNodeByIndex?.(i);
        const parent = node && typeof b.nodeHasChildren === "function" ? !!b.nodeHasChildren(node) : undefined;
        const level = Number(node?.level);
        return { tree: t, grid: true, i, open: !!t.isExpanded?.(i), ...(parent !== undefined ? { parent } : {}), ...(Number.isInteger(level) && level >= 0 ? { level: level + 1 } : {}) };
      }
      if (isA(c, "sap.m.TreeItemBase") && isA(t, "sap.m.Tree")) {
        const i = typeof t.indexOfItem === "function" ? Number(t.indexOfItem(c)) : (t.getItems?.() ?? []).indexOf(c);
        const level = Number(c.getLevel?.());
        return { tree: t, grid: false, i, open: !!c.getExpanded?.(), parent: typeof c.isLeaf === "function" ? !c.isLeaf() : undefined, ...(Number.isInteger(level) && level >= 0 ? { level: level + 1 } : {}) };
      }
    } catch {
      /* no node */
    }
    return null;
  };
  /** A tree node's state as the view says it: "(open, level 2)", "(closed, level 1)"; a leaf by its level alone. */
  const nodeWords = (c: C): string => {
    const n = treeNode(c);
    if (!n) return "";
    const lv = n.level ? `level ${n.level}` : "";
    const st = n.open ? "open" : n.parent === false ? "" : n.parent || n.level ? "closed" : "";
    const w = [st, lv].filter(Boolean).join(", ");
    return w ? `(${w})` : "";
  };
  // ---- state of a control as words the model reads
  const state = (c: C): string[] => {
    const s: string[] = [];
    const g = (n: string) => {
      try {
        return c.getMetadata().getAllProperties()[n] ? c.getProperty(n) : undefined;
      } catch {
        return undefined;
      }
    };
    // Full view: a dialog that reports an error, by its state or its message box icon (view/fiori-screen.ts reads it).
    if (!opts.compact && isA(c, "sap.m.Dialog") && (c.getState?.() === "Error" || /(?:^|\/)(?:message-)?error$/.test(String(c.getIcon?.() ?? "")))) s.push("(error)");
    if (isA(c, "sap.m.CheckBox") || isA(c, "sap.m.RadioButton")) s.push(c.getSelected() ? "[x] checked" : "[ ] unchecked");
    else if (isA(c, "sap.m.Switch")) s.push(c.getState() ? "[x] on" : "[ ] off");
    else if (isA(c, "sap.m.ToggleButton")) s.push(c.getPressed() ? "(pressed)" : "(not pressed)");
    else if (isA(c, "sap.m.ListItemBase") && c.getParent?.()?.getMode?.() && /Select|Multi/.test(c.getParent().getMode()) && c.getSelected()) s.push("(selected)");
    if (isA(c, "sap.m.Select")) {
      const it = c.getSelectedItem?.();
      if (it) s.push(`= "${norm(it.getText())}"`);
    }
    const node = nodeWords(c);
    if (node) s.push(node);
    if (isA(c, "sap.m.IconTabFilter")) {
      const bar = c.getParent?.()?.getParent?.();
      const key = bar?.getSelectedKey?.() ?? c.getParent?.()?.getSelectedKey?.();
      if (key && (c.getKey?.() || c.getId()) === key) s.push("(selected)");
    }
    if (isA(c, "sap.m.SegmentedButtonItem")) {
      const p = c.getParent?.();
      if (p?.getSelectedKey?.() && p.getSelectedKey() === c.getKey?.()) s.push("(selected)");
    }
    if (isA(c, "sap.uxap.ObjectPageSection")) {
      const opl = c.getParent?.();
      if (opl?.getSelectedSection?.() === c.getId()) s.push("(selected)");
    }
    if (g("enabled") === false) s.push("(disabled)");
    if (g("editable") === false && (isA(c, "sap.m.InputBase") || isA(c, "sap.m.Select") || isA(c, "sap.m.CheckBox"))) s.push("(read-only)");
    // A field shown for display keeps its label's mark on screen but takes no entry: no mark.
    if (g("required") === true || (g("editable") !== false && g("displayOnly") !== true && g("enabled") !== false && labelRequired(c))) s.push("(required)");
    // A number or a status in colour (a balance in red): its state is what the colour says.
    if ((isA(c, "sap.m.ObjectNumber") || isA(c, "sap.m.ObjectStatus")) && /^(Error|Warning|Success|Information)$/.test(String(g("state") ?? ""))) s.push(`(${String(g("state")).toLowerCase()})`);
    const vs = g("valueState");
    if (vs && vs !== "None") s.push(`(${String(vs).toLowerCase()}${norm(g("valueStateText")) ? `: ${norm(g("valueStateText"))}` : ""})`);
    if (g("selected") === true && !s.some((x) => /checked|selected/.test(x))) s.push("(selected)");
    return s;
  };

  /** The properties a control shows its data in: its binding is said (full view), and whether that data has come. */
  const BOUND = ["value", "text", "selected", "state", "selectedKey", "title", "number"];
  const binding = (c: C): string => {
    const parts: string[] = [];
    try {
      for (const p of BOUND) {
        const bi = c.getBindingInfo?.(p);
        const path = bi?.parts?.[0]?.path ?? bi?.path;
        if (path && !String(bi.parts?.[0]?.model ?? "").startsWith("$") && !String(path).startsWith("/conditions"))
          parts.push(`${p}:${bi.parts?.[0]?.model ? `${bi.parts[0].model}>` : ""}${path}`);
      }
      const ctx = c.getBindingContext?.()?.getPath?.();
      if (ctx) parts.push(`ctx:${ctx}`);
    } catch {
      /* bindings are optional */
    }
    return parts.join(" ");
  };
  /**
   * The properties of `c` that show no data because their binding has none to read: bound by a path relative to an
   * object, and no object there (a section of an object page the page has not bound yet). UI5 shows such a property
   * empty, and it is not empty: SAP-230 T, live 2026-12-22, an object page reopened at Items, and a field of the
   * section above read "" while it held a supplier. A resource model's text needs no object; with no model at all,
   * only the app's own (the default one) is data that has not come.
   */
  const unbound = (c: C): string[] => {
    const out: string[] = [];
    try {
      for (const p of BOUND) {
        const bi = c.getBindingInfo?.(p);
        if (!bi) continue;
        const parts: C[] = Array.isArray(bi.parts) && bi.parts.length ? bi.parts : [bi];
        const none = parts.some((part) => {
          const path = part?.path;
          const name = part?.model;
          if (typeof path !== "string" || path.startsWith("/") || String(name ?? "").startsWith("$") || c.getBindingContext?.(name)) return false;
          const m = c.getModel?.(name);
          return m ? !isA(m, "sap.ui.model.resource.ResourceModel") : !name;
        });
        if (none) out.push(p);
      }
    } catch {
      /* bindings are optional */
    }
    return out;
  };
  /** What a control whose data has not come says: in an object page's section, the page loads it when it is selected. */
  const notLoadedMark = (c: C): string => {
    for (let q = c.getParent?.(), i = 0; q && i < 14; q = q.getParent?.(), i++) if (isA(q, "sap.uxap.ObjectPageSubSection") || isA(q, "sap.uxap.ObjectPageSection")) return "(not loaded yet: select its section)";
    return "(not loaded yet: look again)";
  };

  const interactiveTypes = ["press", "change", "liveChange", "select", "selectionChange", "itemPress", "valueHelpRequest", "search", "navigate", "detailPress"];
  const interactive = (c: C) => {
    const ev = c.getMetadata().getAllEvents?.() ?? {};
    return interactiveTypes.some((e) => ev[e]) || isA(c, "sap.m.InputBase") || isA(c, "sap.m.ListItemBase");
  };

  // ---- walk the visible controls in document order
  let doms = Array.from(document.querySelectorAll("[data-sap-ui]"));
  /** With id: the control read alone. */
  let root: C = null;
  if (opts.id) {
    const h = opts.id.replace(/^#/, "").replace(/^id=/, "");
    // The id, or a handle that names one control: ui5Control's rule (idsOf).
    root = ids.find(h).one ?? null;
    // An object-page section by its title, as the SECTIONS line names it ("Messages"): the section is read whole.
    if (!root) {
      const want = norm(h).replace(/\s*\(selected\)$/, "");
      const secs = allControls.filter((x) => isA(x, "sap.uxap.ObjectPageSection") && x.getVisible?.() !== false && norm(x.getTitle?.()) === want);
      root = secs.find((x) => x.getDomRef?.()?.getBoundingClientRect?.().width > 0) ?? secs[0] ?? null;
    }
    const rd: Element | null = root?.getDomRef?.() ?? null;
    if (!rd) return "";
    doms = [rd, ...Array.from(rd.querySelectorAll("[data-sap-ui]"))];
  }
  const shown = new Map<Element, number>(); // emitted DOM element -> depth
  /** Compact: the launchpad's shell bar (its buttons, the back button, the app title) as one line, where the bar is. */
  const shell: string[] = [];
  let shellAt = -1;
  const shellBarOf = (c: C) => /webcomponents.*\.ShellBar$/.test(typeName(c.getParent?.() ?? c)) && (isA(c, "sap.m.Button") || /(Avatar|ShellAppTitle)$/.test(typeName(c)));
  const shownField = new Set<Element>();
  const lines: string[] = [];
  /** Compact: the disabled buttons under each emitted parent, said on one line (at: its place in lines). */
  const disabledUnder = new Map<Element | null, { at: number; indent: string; items: string[] }>();
  const onScreen = (x: C) => {
    try {
      return x.getDomRef?.()?.getBoundingClientRect?.().width > 0;
    } catch {
      return false;
    }
  };
  /**
   * Compact id: the shortest tail of the id, cut at "-", ":" or ".", that names the control as ui5Control reads it
   * (`idsOf`): alone, or alone among those on screen (a list report the app keeps behind its object page has the
   * same action ids). Kept while the app is the same, so a page's lines keep their ids from one view to the next.
   */
  const handleOf = (id: string) => {
    if (!opts.compact) return id;
    const x = ids.control(id);
    return x ? ids.handle(x) : id;
  };
  /**
   * Text a person sees in an element: no screen-reader-only text, no icon glyphs. `drawnHidden`: also text drawn but
   * not shown (a cell of a column hidden for width).
   */
  const shownText = (d: Element, drawnHidden = false): string => {
    const out: string[] = [];
    const tw = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const p = n.parentElement;
      if (!p || p.closest(".sapUiInvisibleText, .sapUiPseudoInvisibleText, .sapUiHidden") || (!drawnHidden && !(p as HTMLElement).offsetWidth)) continue;
      const t = norm(n.nodeValue).replace(/[-]/g, "");
      if (t) out.push(t);
    }
    return norm(out.join(" "));
  };
  // Only table rows are written as one line; other list items (cards, business partners) keep their children.
  // The pop-in of a responsive table row (the cells that do not fit, as label and text) is part of the row's line.
  const insideRow = (el: Element) => !!el.parentElement?.closest(".sapMListTblRow, .sapMListTblSubRow, .sapUiTableTr, .sapUiTableRow");
  /**
   * What a cell shows: a box ticked or not, an input's value, else its shown text, else the control's own text. A
   * checkbox's input has the value "on" ticked or not: its cell read "on" while the box was not ticked, and the model
   * posted a supplier invoice without Final Invoice, saying it was ticked (P2P-04, 0.8.3 release check). One box (a
   * CheckBox, or a smart field showing one): [x] or [ ] before the cell's text. Several (a radio group): the chosen
   * button's text, else the cell's text, never the inputs' "on".
   */
  const cellText = (x: C): string => {
    const d = x?.getDomRef?.();
    if (!d) return "";
    const inp = d.matches?.("input") ? d : d.querySelector?.("input");
    if (inp && /^(checkbox|radio)$/i.test((inp as HTMLInputElement).type ?? "")) {
      const boxes = d.matches?.("input") ? 1 : (d.querySelectorAll?.("input")?.length ?? 1);
      const shown = shownText(d);
      if (boxes <= 1) {
        let on: unknown;
        try {
          if (isA(x, "sap.m.CheckBox") || isA(x, "sap.m.RadioButton")) on = x.getSelected();
        } catch {
          /* the input's own state */
        }
        const mark = (typeof on === "boolean" ? on : !!(inp as HTMLInputElement).checked) ? "[x]" : "[ ]";
        return shown ? `${mark} ${shown}` : mark;
      }
      try {
        const chosen = x.getSelectedButton?.()?.getText?.();
        if (typeof chosen === "string" && norm(chosen)) return norm(chosen);
      } catch {
        /* the cell's text */
      }
      return shown;
    }
    if (inp && (inp as HTMLInputElement).type === "password") return (inp as HTMLInputElement).value ? "***" : "";
    if (inp) return norm((inp as HTMLInputElement).value);
    const shownCell = shownText(d);
    if (shownCell) return shownCell;
    for (const k of ["getText", "getTitle", "getValue", "getNumber"]) {
      try {
        const v = x[k]?.();
        if (typeof v === "string" && norm(v)) return norm(v);
      } catch {
        /* next */
      }
    }
    return iconText(x);
  };
  /**
   * A cell that shows only an icon, or icons in a box: what the icon says, its tooltip or its alt text, as the
   * full view gives it (Manage Customer Line Items' "Due Net (Symbol)" is "Overdue", "Clearing Status" "Open":
   * gate 2026-12-07 P5, those cells were blank in the compact row). A pressable icon is not read: its tooltip
   * names what it does, not what the cell holds.
   */
  const iconText = (x: C): string => {
    const icons: C[] = [];
    try {
      if (x?.isA?.("sap.ui.core.Icon") || x?.isA?.("sap.m.Image")) icons.push(x);
      else for (const o of x?.findAggregatedObjects?.(true, (y: C) => !!(y?.isA?.("sap.ui.core.Icon") || y?.isA?.("sap.m.Image"))) ?? []) icons.push(o);
    } catch {
      return "";
    }
    const said: string[] = [];
    for (const i of icons) {
      try {
        if (i.getVisible?.() === false || i.hasListeners?.("press")) continue;
        const t = norm(i.getTooltip_AsString?.() ?? "") || norm(typeof i.getAlt === "function" ? (i.getAlt() ?? "") : "");
        if (t && !said.includes(t)) said.push(t);
      } catch {
        /* next */
      }
    }
    return said.join(", ");
  };
  /**
   * The cells of a table row, one per column the header shows: a responsive table's row holds a cell for
   * each column, also for one that is hidden (live 2026-11-23: 11 cells under 10 titles, every value shifted).
   */
  /**
   * The columns of a responsive table in the order a row's line gives its cells: the ones drawn in the header, then
   * the ones UI5 moved under each row (pop-in, Column.isPopin()). A column too wide for the screen that UI5 does not
   * pop in (Column.isHidden(), hiddenInPopin: "Show Less per Row") is drawn nowhere: not on a row's line (audit
   * 2026-12-04: Street and Role listed on an empty table that showed 4 columns). `withHidden`: those too, last, as a
   * read of the table's rows gives them (M5 field test, Manage Billing Documents: Net Value). Indexes are those of
   * getColumns(), which a row's cells follow.
   */
  const mColumns = (tbl: C, withHidden = false): { i: number; col: C; popin: boolean; hidden: boolean }[] => {
    const out: { i: number; col: C; popin: boolean; hidden: boolean }[] = [];
    (tbl?.getColumns?.() ?? []).forEach((col: C, i: number) => {
      if (col.getVisible?.() === false) return;
      let hidden = false;
      let popin = false;
      try {
        hidden = col.isHidden?.() === true;
        popin = hidden && col.isPopin?.() === true;
      } catch {
        hidden = false;
      }
      if (!hidden || popin || withHidden) out.push({ i, col, popin, hidden: hidden && !popin });
    });
    return [...out.filter((x) => !x.popin && !x.hidden), ...out.filter((x) => x.popin), ...out.filter((x) => x.hidden)];
  };
  /** A responsive table column's title: its header's text, else its header's label's (a V4 table's), else what it shows. */
  const mTitle = (x: C): string => {
    try {
      const hd: C = x.getHeader?.();
      return norm(hd?.getText?.() || hd?.getLabel?.()?.getText?.() || hd?.getDomRef?.()?.innerText || "");
    } catch {
      return "";
    }
  };
  const rowCells = (c: C, withHidden = false): C[] | null => {
    if (isA(c, "sap.m.ColumnListItem")) {
      const tbl = c.getParent?.();
      const cells: C[] = c.getCells?.() ?? [];
      if (!(tbl?.getColumns?.() ?? []).length) return cells;
      return mColumns(tbl, withHidden).map((x) => cells[x.i]);
    }
    if (isA(c, "sap.ui.table.Row")) return c.getCells?.() ?? [];
    return null;
  };
  /**
   * A control's own text, title, value, chosen entry, or number with its unit, read from the control (nothing need be
   * drawn). A password field's value never: "***".
   */
  const ownText = (x: C): string => {
    try {
      if (x?.getType?.() === "Password") return norm(x.getValue?.()) ? "***" : "";
    } catch {
      /* no type */
    }
    for (const k of ["getText", "getTitle", "getValue"]) {
      try {
        const v = x?.[k]?.();
        if (typeof v === "string" && norm(v)) return norm(v);
      } catch {
        /* next */
      }
    }
    for (const k of ["getSelectedItem", "getSelectedButton"]) {
      try {
        const v = x?.[k]?.()?.getText?.();
        if (typeof v === "string" && norm(v)) return norm(v);
      } catch {
        /* next */
      }
    }
    try {
      const n = x?.getNumber?.();
      if (n != null && norm(n)) return norm(`${n} ${x.getUnit?.() ?? x.getNumberUnit?.() ?? ""}`);
    } catch {
      /* no number */
    }
    return "";
  };
  /** Layout boxes whose items are what the cell shows, in the order drawn (HBox and VBox are FlexBoxes). */
  const CELL_BOXES = ["sap.m.FlexBox", "sap.ui.layout.HorizontalLayout", "sap.ui.layout.VerticalLayout"];
  /**
   * The text of a control in a cell UI5 does not draw. A layout box gives the texts of its visible items, in order:
   * never an item list, a popover or other dependent, custom data, or a hidden subtree. A checkbox or radio button
   * gives its state, as a drawn cell does. A button inside the cell gives nothing: it names what it does, not what
   * the cell holds. Any other control gives its own text (ownText), and its insides are not read again.
   */
  const undrawnText = (x: C, depth = 0): string => {
    if (!x || depth > 5) return "";
    try {
      if (x.getVisible?.() === false) return "";
    } catch {
      /* no visible */
    }
    if (depth > 0 && isA(x, "sap.m.Button")) return "";
    if (isA(x, "sap.m.CheckBox") || isA(x, "sap.m.RadioButton")) {
      let on = false;
      try {
        on = !!x.getSelected?.();
      } catch {
        /* unknown */
      }
      return norm(`[${on ? "x" : " "}] ${x.getText?.() ?? ""}`);
    }
    if (CELL_BOXES.some((t) => isA(x, t))) {
      let items: C[] = [];
      try {
        items = x.getItems?.() ?? x.getContent?.() ?? [];
      } catch {
        /* none */
      }
      return norm(
        items
          .map((c: C) => undrawnText(c, depth + 1))
          .filter(Boolean)
          .join(" "),
      );
    }
    return ownText(x);
  };
  /**
   * A cell of a column hidden for width: UI5 draws it hidden, or not at all. Its text drawn, else read from its
   * controls (undrawnText): an amount with its unit, or the texts in a box, as Manage Billing Documents draws Net
   * Value (an HBox of two Texts, amount and currency; live, 0.9.0 check). A cell hidden on its row reads as empty.
   */
  const hiddenCellText = (x: C): string => {
    try {
      if (x?.getVisible?.() === false) return "";
    } catch {
      /* no visible */
    }
    const d: Element | null = x?.getDomRef?.() ?? null;
    const drawn = d ? shownText(d, true) || cellText(x) : "";
    if (drawn) return drawn;
    return undrawnText(x);
  };
  const rowLine = (c: C): string | null => {
    // A table row: its cells' shown text, in column order.
    const cells = rowCells(c);
    if (!cells) return null;
    const txt = cells.map(cellText);
    if (txt.every((t) => !t)) return null;
    return txt.join(" | ");
  };
  /**
   * The navigation entry of a grid-table row's row action (the "Details" arrow at the row's end): pressing
   * the row itself only ticks it (live 2026-11-23). Null when the row has none.
   */
  const rowNavigation = (row: C): C | null => {
    try {
      const ra: C = row.getAggregation?.("_rowAction") ?? row.getRowAction?.() ?? allControls.find((x) => isA(x, "sap.ui.table.RowAction") && x.getParent?.() === row);
      const items: C[] = (ra?.getItems?.() ?? []).filter((i: C) => i.getVisible?.() !== false);
      return items.find((i: C) => i.getType?.() === "Navigation") ?? null;
    } catch {
      return null;
    }
  };
  /**
   * Is this grid-table row selected? A table with a selection plugin (every
   * Fiori elements V4 grid table, value help tables) answers through the
   * plugin: its own getSelectedIndices() and isIndexSelected() throw then.
   */
  const gridRowSelected = (tbl: C, row: C): boolean | undefined => {
    try {
      const plugin = [...(tbl?.getDependents?.() ?? []), ...(tbl?.getPlugins?.() ?? [])].find((p: C) => isA(p, "sap.ui.table.plugins.SelectionPlugin"));
      if (plugin) return plugin.isSelected ? !!plugin.isSelected(row) : !!plugin.isIndexSelected?.(row.getIndex?.());
      if (!tbl?.getSelectionMode?.() || tbl.getSelectionMode() === "None") return undefined;
      return !!tbl.isIndexSelected?.(row.getIndex?.());
    } catch {
      return undefined;
    }
  };
  const tableHead = (c: C): string => {
    try {
      if (isA(c, "sap.m.Table")) {
        const cols = mColumns(c);
        const under = cols.filter((x) => x.popin).map((x) => mTitle(x.col));
        return `${cols.filter((x) => !x.popin).map((x) => mTitle(x.col)).join(" | ")}${under.length ? `; under each row: ${under.join(" | ")}` : ""}`;
      }
      if (isA(c, "sap.ui.table.Table")) {
        const cols = (c.getColumns?.() ?? []).filter((x: C) => x.getVisible?.() !== false);
        return cols.map((x: C) => norm(x.getLabel?.()?.getText?.() ?? x.getMultiLabels?.()?.[0]?.getText?.() ?? "")).join(" | ");
      }
    } catch {
      /* no header */
    }
    return "";
  };
  /**
   * The order of a table's rows, from its binding's sorters ("sorted by Posting Date descending"), the column of each
   * named by its title; a grid table without sorters by the columns marked sorted. "" when the order is not known.
   * Field test 2026-12-16: the models asked for the order a Fiori list is in.
   */
  const sortOf = (t: C): string => {
    try {
      const b = t.getBinding?.("items") ?? t.getBinding?.("rows");
      const cols: C[] = t.getColumns?.() ?? [];
      const titleOf = (x: C) => (isA(t, "sap.m.Table") ? mTitle(x) : norm(x.getLabel?.()?.getText?.() ?? x.getMultiLabels?.()?.[0]?.getText?.() ?? ""));
      const p13n = (x: C): C => {
        try {
          return x.data?.("p13nData") ?? null;
        } catch {
          return null;
        }
      };
      // A V4 table (sap.ui.mdc.Table) draws an inner table whose columns ("<id>-innerColumn") say no property: its
      // own column says it, by a key ("DataField::SalesOrder") its property helper turns into paths (SAP-206).
      let mdc: C = null;
      for (let p = t.getParent?.(), i = 0; p && i < 3 && !mdc; p = p.getParent?.(), i++) if (isA(p, "sap.ui.mdc.Table")) mdc = p;
      const helper: C = (() => {
        try {
          return mdc?.getPropertyHelper?.() ?? null;
        } catch {
          return null;
        }
      })();
      const tail = (v: unknown) => (typeof v === "string" ? v.slice(v.lastIndexOf("::") + (v.includes("::") ? 2 : 0)) : undefined);
      // The properties a column is sorted by: its own, then (`also`) those of a column of several properties.
      const keysOf = (x: C, also: boolean): unknown[] => {
        const d = p13n(x);
        const id = String(x.getId?.() ?? "");
        const outer: C = mdc && /-innerColumn$/.test(id) ? (byId(id.replace(/-innerColumn$/, "")) ?? (mdc.getColumns?.() ?? []).find((m: C) => m.getInnerColumn?.() === x)) : null;
        const key = outer?.getPropertyKey?.() ?? outer?.getDataProperty?.();
        let prop: C = null;
        try {
          prop = key ? helper?.getProperty?.(key) : null;
        } catch {
          /* no helper: the key alone */
        }
        if (also) return (prop?.propertyInfos ?? prop?.getSimpleProperties?.()?.map((q: C) => q?.name) ?? []).map((k: C) => helper?.getProperty?.(k)?.path ?? tail(k));
        return [x.getSortProperty?.(), d?.sortProperty, d?.columnKey, d?.leadingProperty, key, tail(key), prop?.path, prop?.sortKey, tail(outer?.getId?.())];
      };
      const named = (path: string): string => {
        const k = path.toLowerCase();
        const is = (v: unknown) => typeof v === "string" && v.toLowerCase() === k;
        const has = (x: C, also: boolean) => {
          try {
            return keysOf(x, also).some(is);
          } catch {
            return false;
          }
        };
        const col = cols.find((x) => has(x, false) || String(x.getId?.() ?? "").toLowerCase().endsWith(`-${k}`)) ?? cols.find((x) => has(x, true));
        return (col && titleOf(col)) || path;
      };
      const raw: C[] = [...(Array.isArray(b?.aSorters) ? b.aSorters : []), ...(Array.isArray(b?.aSorter) ? b.aSorter : [])];
      let by = raw.map((x) => ({ path: String(x?.sPath ?? ""), desc: !!x?.bDescending })).filter((x) => x.path).map((x) => ({ name: named(x.path), desc: x.desc }));
      if (!by.length) by = cols.filter((x) => x.getSorted?.() === true).map((x) => ({ name: titleOf(x), desc: String(x.getSortOrder?.() ?? "") === "Descending" }));
      const seen = new Set<string>();
      by = by.filter((x) => x.name && !seen.has(x.name) && !!seen.add(x.name));
      return by.length ? `sorted by ${by.slice(0, 3).map((x) => `${x.name} ${x.desc ? "descending" : "ascending"}`).join(", ")}` : "";
    } catch {
      return "";
    }
  };
  /**
   * A table still reading its rows ("loading": busy, or its OData request out), or one an object page's lazy section
   * has not bound yet ("unloaded": no binding, no rows, no context). Both read as empty, and "No data" was taken for
   * the answer (bench 2026-12-08, MD-02/MD-04: three other methods read Plants or Sales Areas before they loaded).
   */
  const tableLoad = (c: C): "loading" | "unloaded" | "" => {
    try {
      const b = c.getBinding?.("items") ?? c.getBinding?.("rows");
      const p = c.getParent?.();
      if (c.getBusy?.() === true || b?.bPendingRequest === true || ((isA(p, "sap.ui.comp.smarttable.SmartTable") || isA(p, "sap.ui.mdc.Table")) && p.getBusy?.() === true)) return "loading";
      if (b || (typeof c.getItems === "function" && c.getItems().length) || c.getBindingContext?.()) return "";
      for (let q = p, i = 0; q && i < 10; q = q.getParent?.(), i++) if (isA(q, "sap.uxap.ObjectPageSubSection")) return "unloaded";
    } catch {
      /* not known: as read */
    }
    return "";
  };
  /** A table greyed out because the filter bar changed and Go was not pressed: its rows are the old ones. */
  const staleTable = (c: C, el: Element): boolean => {
    try {
      for (let p = c, i = 0; p && i < 4; p = p.getParent?.(), i++) if (p.getShowOverlay?.() === true || p._oTable?.getShowOverlay?.() === true) return true;
      const over = (el.closest(".sapUiMdcTable, .sapUiCompSmartTable") ?? el).querySelector(".sapUiOverlay, .sapUiTableOverlayArea, .sapUiMdcTableOverlay");
      return !!over && visible(over);
    } catch {
      return false;
    }
  };
  const chartData = (c: C): string => {
    if (!/viz\.ui5\.controls\.VizFrame$|sap\.chart\.Chart$/.test(typeName(c))) return "";
    try {
      const b = c.getBinding?.("data") ?? c.getDataset?.()?.getBinding?.("data");
      // Only the contexts the chart already holds: getContexts() would start a new request.
      const ctxs: C[] = b?.getCurrentContexts?.() ?? [];
      const rows = ctxs
        .slice(0, 30)
        .map((x: C) => {
          const o = x?.getObject?.() ?? {};
          return Object.entries(o)
            .filter(([k, v]) => !k.startsWith("@") && !k.startsWith("__") && v != null && typeof v !== "object")
            .map(([k, v]) => `${k}=${v}`)
            .join(", ");
        })
        .filter(Boolean);
      const d = c.getDomRef?.();
      const painted = d
        ? [
            ...new Set(
              Array.from(d.querySelectorAll("svg text"))
                .map((t) => norm((t as Element).textContent))
                .filter(Boolean),
            ),
          ]
        : [];
      const lab = painted.length ? ` | labels: ${painted.join(" | ")}` : "";
      return rows.length ? `${rows.length} points: ${rows.join(" ; ")}${lab}` : lab;
    } catch {
      return "";
    }
  };
  const isPopup = (c: C) =>
    isA(c, "sap.m.Dialog") ||
    isA(c, "sap.m.Popover") ||
    isA(c, "sap.m.ResponsivePopover") ||
    isA(c, "sap.m.MessagePopover") ||
    isA(c, "sap.m.MessageBox") ||
    isA(c, "sap.m.ActionSheet") ||
    (isA(c, "sap.m.SelectList") && !!c.getDomRef?.()?.closest?.(".sapMPopover"));
  const LAYOUT =
    /^(sap\.m\.(FlexBox|HBox|VBox|ScrollContainer|Page|App|NavContainer|Shell|Bar|Toolbar|OverflowToolbar|ToolbarSpacer|ToolbarSeparator|Panel|IconTabHeader|SplitContainer|SplitApp|FlexibleColumnLayout|Wizard|Image|BusyIndicator|HeaderContainer|Column|Avatar|CustomListItem)|sap\.ui\.core\.(mvc\.\w+View|ComponentContainer|UIComponent|Icon|InvisibleText|HTML|Fragment)|sap\.ui\.layout\..*|sap\.f\.(DynamicPage|DynamicPageHeader|GridContainer|FlexibleColumnLayout|ShellBar)|sap\.uxap\.(ObjectPageLayout|ObjectPageHeaderContent|AnchorBar|BlockBase|.*Block)|sap\.ui\.comp\.smartform\.(Group|Layout|SmartForm)|sap\.ui\.comp\.variants\..*|sap\.ushell\.ui\.launchpad\.(Page|Section|VizInstance.*|TileContainer)|sap\.ui\.table\.(Column|RowAction|RowActionItem)|sap\.ui\.mdc\.(Field|FilterField|table\.Column|table\.\w+TableType)|sap\.fe\.core\.controls\..*|sap\.fe\.macros\.controls\.FieldWrapper)$/;

  let lastContext = "";
  /** Tables whose first row already says what a press on a row does. */
  const hinted = new Set<unknown>();
  /** Smart fields written as one line (display mode): what is inside them is on that line. */
  const oneLiners = new Set<Element>();
  const inOneLiner = (el: Element) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (oneLiners.has(p)) return true;
    return false;
  };
  /** Object pages whose sections were said on one line. */
  const sectionsSaid = new Set<unknown>();
  /** The object page layout an anchor-bar entry (a section's tab) belongs to, or null. */
  const anchorLayout = (c: C): C => {
    if (!/-anchBar-|AnchorBar/.test(`${c.getId()} ${typeName(c.getParent?.() ?? c)}`)) return null;
    let p: C = c.getParent?.();
    for (let i = 0; p && i < 6 && !isA(p, "sap.uxap.ObjectPageLayout"); i++) p = p.getParent?.();
    return p && isA(p, "sap.uxap.ObjectPageLayout") ? p : null;
  };
  /** All sections of an object page in one line, the selected one marked: entries in the overflow ("+6") too. */
  const sectionsLine = (opl: C): string => {
    const bar: C = opl.getAggregation?.("_anchorBar");
    const entries: C[] = bar?.getItems?.() ?? bar?.getContent?.() ?? [];
    const selected: string = opl.getSelectedSection?.() ?? "";
    const titles: string[] = [];
    for (const e of entries) {
      const key = e.getKey?.() ?? e.data?.("sectionId") ?? "";
      const t = norm(e.getText?.() ?? "");
      if (!t || /-anchBar-overflow$/.test(e.getId?.() ?? "")) continue;
      titles.push(key && key === selected ? `${t} (selected)` : t);
    }
    if (!titles.length)
      for (const sec of opl.getSections?.() ?? []) {
        if (sec.getVisible?.() === false) continue;
        const t = norm(sec.getTitle?.() ?? "");
        if (t) titles.push(sec.getId() === selected ? `${t} (selected)` : t);
      }
    return titles.length ? `SECTIONS ${titles.join(" | ")}  (select one by its title: {"do":"select","id":"${titles.find((t) => !t.endsWith("(selected)")) ?? titles[0]}"})` : "";
  };
  /** The hint on an object page's Edit is said once. */
  let editSaid = false;
  /**
   * Rows the agent holds (opts.held) that have left the viewport, kept in the compact view while their table still
   * draws them and is on screen: marked off screen after they are read (below).
   */
  const keepIds = new Set(opts.compact && !anywhere ? (opts.held ?? []) : []);
  const keptRows = new Set<Element>();
  const keptRow = (el: Element): boolean => {
    if (!keepIds.size || keptRows.size >= 40) return false;
    try {
      const c = byId(el.id);
      if (!c || !(isA(c, "sap.m.ColumnListItem") || isA(c, "sap.ui.table.Row")) || !(keepIds.has(handleOf(c.getId())) || keepIds.has(String(c.getId())))) return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 || r.height > 0) || (el as C).checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) return false;
      let t: C = c.getParent?.();
      if (isA(c, "sap.ui.table.Row") && !t?.getRows) t = t?.getParent?.();
      const td: Element | null = t?.getDomRef?.() ?? null;
      if (!td || !visible(td)) return false;
      keptRows.add(el);
      return true;
    } catch {
      return false;
    }
  };
  /** One control's line. A control that throws while it is read costs its own line only, never the view. */
  const readControl = (el: Element): void => {
      if (!visible(el) && !keptRow(el)) return;
      const c = byId(el.id);
      if (!c) return;
      // A page the app keeps behind the one on show (SAP-220: its rows were listed "off screen", and a press on one
      // found nothing): not part of the screen. A control read by its id is read as it is.
      if (!whole && ids.keptPage(c)) return;
      const t = typeName(c);
      // The launchpad's shell bar is a web component: its search, notification and other buttons are drawn
      // inside it, not as controls. They get a line each, under an id of their own ("shellbar:<name>").
      if (/webcomponents.*\.ShellBar$/.test(t) && (el as C).shadowRoot) {
        if (opts.compact && shellAt < 0) {
          shellAt = lines.length;
          lines.push("");
        }
        for (const b of Array.from((el as C).shadowRoot.querySelectorAll("[data-ui5-stable].ui5-shellbar-button")) as Element[]) {
          const name = b.getAttribute("data-ui5-stable") ?? "";
          // The profile button is the avatar's line; a custom item has a generated name, so its text names it.
          if (!name || name === "profile" || !(b.getBoundingClientRect().width > 0)) continue;
          const tip = norm(b.getAttribute("tooltip") ?? b.getAttribute("accessible-name") ?? b.getAttribute("title") ?? "");
          const id = `shellbar:${/-stable-dom-ref$/.test(name) ? tip.toLowerCase().replace(/[^a-z0-9]+/g, "-") : name}`;
          if (opts.compact) shell.push(`#${id} "${tip}"`);
          else lines.push(`sap.ushell.ShellBarButton id=${id} text="${tip}"`);
        }
      }
      // A Web Dynpro app in the launchpad runs in an iframe without UI5: the driver reads it below a WEBDYNPRO FRAME
      // line. Said here in one line, so the screen is not taken for an empty one (audit 2026-12-04: the MDG inbox).
      if (/IframeApplicationContainer$/.test(t)) {
        let url = "";
        try {
          url = String(c.getProperty?.("currentAppUrl") ?? c.getProperty?.("url") ?? el.querySelector("iframe")?.getAttribute("sap-orig-src") ?? el.querySelector("iframe")?.getAttribute("src") ?? "");
        } catch {
          url = "";
        }
        let kind = "";
        try {
          kind = String(c.getProperty?.("applicationType") ?? "");
        } catch {
          kind = "";
        }
        if (kind === "WDA" || /\/sap\/bc\/webdynpro\//i.test(url)) {
          const app = /\/webdynpro\/(?:[^/?]+\/)?([^/?]+)/i.exec(url)?.[1] ?? "";
          lines.push(`FRAME Web Dynpro app${app ? ` ${app}` : ""}: see WEBDYNPRO FRAME below`);
          return;
        }
      }
      // depth: the nearest emitted ancestor
      let depth = 0;
      /** The nearest emitted ancestor: the disabled buttons under one share a line. */
      let under: Element | null = null;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const d = shown.get(p);
        if (d !== undefined) {
          depth = d + 1;
          under = p;
          break;
        }
      }
      const pr = props(c);
      // Data that has not come: no value is shown for it, and the line says so (below).
      const missing = unbound(c);
      for (const p of missing) delete pr[p];
      // A link in a table row: its column is on the table's line, in order. The label is found before the state, which
      // reads its required mark.
      const lab = opts.compact && isA(c, "sap.m.Link") && insideRow(el) ? "" : labelFor(c);
      // A box ticked or an entry chosen by default, before the data that sets it has come, says nothing.
      const st = missing.length ? state(c).filter((x) => !/^(?:\[[x ]\] |= ")/.test(x)) : state(c);
      const hasContent = Object.keys(pr).length > 0 || st.length > 0;
      const popup = isPopup(c);
      const row = rowLine(c);
      /** A smart field shown as one line: what it shows. */
      let smartValue: string | undefined;
      const isTable = isA(c, "sap.m.Table") || isA(c, "sap.ui.table.Table") || isA(c, "sap.m.List");
      const inter = interactive(c);
      if (opts.compact) {
        // Inside a table row only inputs and states carry what the row line does not. A link in a row (its
        // own action: a popover, a fact sheet) has a line when the row is read alone (sap_look with its id).
        if (
          insideRow(el) &&
          !row &&
          !(isA(c, "sap.m.InputBase") && c.getEditable?.() !== false) &&
          !isA(c, "sap.m.CheckBox") &&
          !isA(c, "sap.m.Switch") &&
          !isA(c, "sap.m.Button") &&
          !(whole && isA(c, "sap.m.Link"))
        )
          return;
        // A smart field in display mode is one line: what it shows (text, key, amount and unit). Its parts are on
        // it (live 2026-11-23: two lines per field, four per amount). A link inside it has a line in a read of the field alone.
        if (inOneLiner(el) && !(whole && isA(c, "sap.m.Link"))) return;
        if (/\.smartfield\.SmartField$/.test(t)) {
          // In edit mode its input is the line (the label goes with it); the wrapper adds nothing.
          if (el.querySelector?.("input, textarea")) return;
          oneLiners.add(el);
          smartValue = missing.length ? undefined : shownText(el) || (pr.value !== undefined ? String(pr.value) : undefined);
        }
        // An object page's section tabs: one line with all of them (also those behind "+6"), where the first stood.
        const opl = isA(c, "sap.m.IconTabFilter") || isA(c, "sap.m.Button") || isA(c, "sap.m.MenuButton") ? anchorLayout(c) : null;
        if (opl) {
          if (sectionsSaid.has(opl)) return;
          sectionsSaid.add(opl);
          const line = sectionsLine(opl);
          if (line) {
            lines.push(`${"  ".repeat(Math.min(depth, 6))}${line}`);
            return;
          }
        }
        if (labelIds.has(c.getId())) return; // printed on its field's line
        // A tokenizer adds nothing to its field's line, and its tokens have lines of their own; one without tokens
        // shows nothing at all (audit 2026-12-04: 173 tokenizer lines on 37 apps, all without text of their own).
        if (isA(c, "sap.m.Tokenizer") && ((Array.isArray(c.getTokens?.()) && !c.getTokens().length) || isA(c.getParent?.(), "sap.m.MultiInput") || isA(c.getParent?.(), "sap.m.MultiComboBox"))) return;
        if (/-(selectMulti|selectSingle|imgNav|imgDel)$/.test(c.getId())) return; // part of the row line
        // A launchpad tile is one line: the tile's, with its header and subheader. Not its wrapper, not its texts again.
        if (/VizInstance/.test(t) && el.querySelector(".sapMGT")) return;
        if (isA(c, "sap.m.Text")) {
          let tile: C = c.getParent?.();
          for (let i = 0; tile && i < 3 && !isA(tile, "sap.m.GenericTile"); i++) tile = tile.getParent?.();
          if (tile && isA(tile, "sap.m.GenericTile") && [norm(tile.getHeader?.()), norm(tile.getSubheader?.())].includes(norm(c.getText?.()))) return;
        }
        // A tile's KPI frame, and the placeholder "1234" a tile without a KPI shows (live 2026-11-23: two lines
        // per app tile in a search for apps). A real number of a KPI tile stays.
        if (isA(c, "sap.m.TileContent") || (isA(c, "sap.m.NumericContent") && norm(String(c.getValue?.() ?? "")) === "1234")) return;
        // The one button a menu button renders is the menu button again.
        if (/-internalBtn$/.test(c.getId()) && isA(c.getParent?.(), "sap.m.MenuButton") && (pr.text || pr.tooltip || c.getParent().getTooltip_AsString?.())) return;
        // A split menu button's split button, its main part and its arrow: the menu button's line, the arrow on it.
        if (isA(c, "sap.m.SplitButton") && isA(c.getParent?.(), "sap.m.MenuButton")) return;
        if (isA(c, "sap.m.Button") && isA(c.getParent?.(), "sap.m.SplitButton") && isA(c.getParent().getParent?.(), "sap.m.MenuButton")) return;
        // A filter bar's item wrapper whose field's line carries the same label.
        if (isA(c, "sap.ui.comp.filterbar.FilterItem") && !st.length && Object.keys(pr).every((k) => k === "label" || k === "tooltip")) {
          const f: C = c.getControl?.();
          if (f && labelFor(f) === norm(String(pr.label ?? ""))) return;
        }
        // The launchpad's side menu toggle: apps open by their hash, not through it.
        if (/(^|-)sideMenuExpandCollapseBtn$/.test(c.getId())) return;
        // Column headers are on the table's line already.
        if (el.closest("th, .sapMListTblHeaderCell, .sapUiTableColHdrCnt") && !isA(c, "sap.m.CheckBox") && !isA(c, "sap.m.Button")) return;
        // A search field is a field: empty, with its placeholder from UI5's texts, it has no property to show
        // (audit 2026-12-04: a table's search on 5 apps was in the full view only).
        const field = isA(c, "sap.m.InputBase") || isA(c, "sap.m.Select") || isA(c, "sap.m.CheckBox") || isA(c, "sap.m.Switch") || isA(c, "sap.m.DynamicDateRange") || isA(c, "sap.m.SearchField");
        // A field inside a field (DynamicDateRange's input, a SmartField's inner input) is the same field.
        if (field) {
          let outer = false;
          for (let p = el.parentElement; p && !outer; p = p.parentElement) if (shownField.has(p)) outer = true;
          if (outer) return;
          shownField.add(el);
        }
        const layoutOnly = !field && LAYOUT.test(t) && !popup && !isTable && !Object.keys(pr).some((k) => k === "title" || k === "text" || k === "heading");
        if (layoutOnly || (!field && !hasContent && !popup && !isTable && !row && !lab && !(inter && (pr.tooltip || c.getIcon?.())))) return;
      }
      shown.set(el, depth);
      const h = handleOf(c.getId());
      if (opts.compact && shellBarOf(c)) {
        // On the shell bar's line: its id, what it says (its text, else its tooltip) and its state.
        const said = String(pr.text ?? pr.title ?? pr.tooltip ?? "");
        const tip = pr.tooltip && said !== pr.tooltip ? ` tooltip="${pr.tooltip}"` : "";
        shell.push([`#${h}${said ? ` "${said}"` : ""}${tip}`, ...st].join(" "));
        if (shellAt < 0) {
          shellAt = lines.length;
          lines.push("");
        }
        return;
      }
      // Disabled buttons under one parent: one line, where the first stood, each with its id and what it says.
      if (opts.compact && !popup && !row && (isA(c, "sap.m.Button") || isA(c, "sap.m.MenuButton")) && st.includes("(disabled)")) {
        const said = String(pr.text ?? pr.title ?? pr.tooltip ?? "");
        const icon = !said && typeof c.getIcon?.() === "string" ? String(c.getIcon()).replace("sap-icon://", "") : "";
        const item = [`#${h}`, said ? `"${said}"` : icon ? `icon=${icon}` : "", ...st.filter((x) => x !== "(disabled)")].filter(Boolean).join(" ");
        const g = disabledUnder.get(under);
        if (g) g.items.push(item);
        else {
          const indent = "  ".repeat(Math.min(depth, 6));
          disabledUnder.set(under, { at: lines.length, indent, items: [item] });
          lines.push(indent);
        }
        return;
      }
      const bits: string[] = [];
      bits.push(opts.compact ? short(t) : t);
      bits.push(opts.compact ? `#${h}` : `id=${c.getId()}`);
      if (lab) bits.push(`"${lab}":`);
      const shownProps = { ...pr };
      if (smartValue !== undefined) {
        delete shownProps.text;
        shownProps.value = smartValue;
      }
      // A tooltip that repeats the text ("Open details for X") or is a long description adds nothing.
      if (opts.compact && shownProps.tooltip) {
        const tip = String(shownProps.tooltip);
        const others = Object.entries(shownProps)
          .filter(([k]) => k !== "tooltip")
          .map(([, v]) => String(v));
        if (others.some((v) => v && tip.includes(v)) || (others.length > 0 && tip.length > 60)) delete shownProps.tooltip;
      }
      // A search field's placeholder from UI5's own texts ("Search") is on its input only.
      if (shownProps.placeholder === undefined && shownProps.value === undefined && isA(c, "sap.m.SearchField")) {
        const ph = norm((el.querySelector("input") as HTMLInputElement | null)?.getAttribute?.("placeholder") ?? "");
        if (ph) shownProps.placeholder = ph;
      }
      // A field whose value is not a text property (a date range): what its input shows.
      if (shownProps.value === undefined && isA(c, "sap.m.DynamicDateRange")) {
        const inp = el.querySelector("input") as HTMLInputElement | null;
        if (inp && inp.type !== "password" && norm(inp.value)) shownProps.value = norm(inp.value);
      }
      for (const [k, v] of Object.entries(shownProps)) {
        if (opts.compact && (k === "text" || k === "title" || k === "value" || k === "heading")) bits.push(`"${v}"`);
        else bits.push(`${k}="${v}"`);
      }
      if (opts.compact && !pr.text && !pr.title && !pr.tooltip && typeof c.getIcon?.() === "string" && c.getIcon() && inter)
        bits.push(`icon=${String(c.getIcon()).replace("sap-icon://", "")}`);
      bits.push(...st);
      if (missing.length) bits.push(notLoadedMark(c));
      // A field with a value-help icon: "(f4)" says that {"do":"f4"} opens its value help (the icon itself is layout).
      if (isA(c, "sap.m.InputBase") || isA(c, "sap.m.DynamicDateRange")) {
        const vhi: Element | null = c.getDomRef?.("vhi") ?? el.querySelector?.("[id$='-vhi']") ?? null;
        if (vhi && visible(vhi)) bits.push("(f4)");
      }
      // Tokens a field holds but does not show (folded behind "1 more"): the shown ones have lines of their own.
      if (typeof c.getTokens === "function" && isA(c, "sap.m.MultiInput")) {
        const hiddenTokens = (c.getTokens() as C[]).filter((t) => !visible(t.getDomRef?.())).map((t) => `"${norm(t.getText?.())}"`);
        if (hiddenTokens.length) bits.push(`(and ${hiddenTokens.length} token${hiddenTokens.length > 1 ? "s" : ""} not shown: ${hiddenTokens.slice(0, 20).join(", ")}${hiddenTokens.length > 20 ? ", ..." : ""})`);
      }
      // What a link does: real links name their target, a link with a popup says so. A link inside a row
      // has its own action (a quick view, in F1873), not the row's: the table's first row says that once.
      if (opts.compact && (isA(c, "sap.m.Link") || isA(c, "sap.m.ObjectIdentifier"))) {
        const href = isA(c, "sap.m.Link") ? String(c.getHref?.() ?? "") : "";
        const pop = c.getAriaHasPopup?.();
        if (href && href !== "#") bits.push(`(goes to ${href.length > 80 ? `${href.slice(0, 79)}…` : href})`);
        else if (pop && pop !== "None") bits.push("(opens a popup)");
      }
      // A split menu button: its press runs the default action, its arrow (said here, it has no line) opens the menu.
      if (opts.compact && isA(c, "sap.m.MenuButton") && (c.getButtonMode?.() ?? c.getProperty?.("buttonMode")) === "Split") {
        const sb: C = allControls.find((x) => isA(x, "sap.m.SplitButton") && x.getParent?.() === c);
        const arrow: C = sb?._getArrowButton?.() ?? allControls.find((x) => /-arrowButton$/.test(String(x?.getId?.() ?? "")) && x.getParent?.() === sb);
        if (arrow) bits.push(`(menu: #${handleOf(arrow.getId())})`);
      }
      if (isTable) {
        const head = tableHead(c);
        const n = c.getBinding?.("items")?.getLength?.() ?? c.getBinding?.("rows")?.getLength?.();
        const load = tableLoad(c);
        if (head) bits.push(`columns: ${head}`);
        if (load === "loading") bits.push("(loading: its rows are not read yet; look again)");
        else if (load === "unloaded") bits.push("(rows not loaded yet: select its section)");
        else if (n != null) {
          const order = sortOf(c);
          bits.push(`(${n} rows${order ? `; ${order}` : ""})`);
        }
        // Columns UI5 hides for width ("Show Less per Row"): named, with the read that gives their cells (M5 field test:
        // 8 of 8 runs of Manage Billing Documents looked again and pressed "Show More per Row" to see Net Value).
        if (isA(c, "sap.m.Table")) {
          const narrow = mColumns(c, true).filter((x) => x.hidden);
          const titles = narrow.map((x) => mTitle(x.col) || String(x.col.getId?.() ?? "")).filter(Boolean);
          const loaded = load ? 0 : ((c.getItems?.() ?? []) as C[]).filter((x) => !isA(x, "sap.m.GroupHeaderListItem")).length;
          if (titles.length) bits.push(`(hidden for width: ${titles.join(" | ")}${loaded ? `; sap_look {"id":"${handleOf(c.getId())}","rows":"0-${Math.min(loaded, 20) - 1}"} reads their cells` : ""})`);
        }
        if (staleTable(c, el)) bits.push("(STALE: the filters changed after these rows were read; press Go to read them again)");
      }
      // Charts: the data points behind the bars (the SVG only carries axis labels).
      const data = chartData(c);
      if (data) bits.push(`data: ${data}`);
      if (row) {
        const tbl = c.getParent?.();
        // A grid-table row is selected through its table.
        const grid = isA(c, "sap.ui.table.Row") ? gridRowSelected(tbl, c) : undefined;
        const picked = c.getSelected?.() ?? grid;
        const sel = picked ? "[x] " : grid === false || tbl?.getMode?.()?.includes?.("Multi") ? "[ ] " : "";
        // What a press on a row does, said on the first such row of each table. A row of a list that selects
        // (a settings dialog's) is ticked by a press, not opened. A grid-table row opens through its row action.
        let hint = "";
        const type = String(c.getType?.() ?? "");
        const opens = type === "Navigation" || (type === "Active" && !/Select/.test(String(tbl?.getMode?.() ?? ""))) || (isA(c, "sap.ui.table.Row") && !!rowNavigation(c));
        if (opens && !hinted.has(tbl)) {
          hinted.add(tbl);
          hint = isA(c, "sap.ui.table.Row")
            ? "  (press a row to open it; select ticks it)"
            : whole
              ? "  (press a row to open it; a link in a row has its own action)"
              : "  (press a row to open it; its links: sap_look with the row's id)";
        }
        // A grid table's row ids are places on screen: after a scroll "rows-row0" shows another row, said by its number
        // (field test 2026-12-12, F6: "rows-row0" was taken for row 0 and opened item 4).
        let at = "";
        if (isA(c, "sap.ui.table.Row")) {
          const n = Number(c.getIndex?.());
          if (Number.isInteger(n) && n >= 0 && n !== (tbl?.getRows?.() ?? []).indexOf(c)) at = ` ${n}`;
        }
        bits.push(`row${at}: ${sel}${row}${hint}`);
      }
      // An object page's Edit: what follows it in the same call (bench 2026-12-07: a turn after each Edit only to read
      // the ids of the fields it opened).
      if (opts.compact && isA(c, "sap.m.Button") && /::StandardAction::Edit$|(?:--|::)edit$/i.test(String(c.getId())) && !editSaid) {
        editSaid = true;
        bits.push("(after it, set/combo/check take the field ids shown here, in the same call too)");
      }
      if (popup) bits.unshift("POPUP");
      const b = binding(c);
      // Compact: the context only, without the key parts every active document shares (no draft id, "active").
      // A binding path alone ("{value:fi1t3rM0d31>/Supplier/value}") says nothing the line does not.
      const ctxOnly = /\bctx:\S.*$/.exec(b)?.[0];
      // Compact: on a field only. A row's and a header button's context repeated the document key on every
      // row and on Edit (live 2026-11-23); the row line already shows the key.
      if (b && (!opts.compact || (isA(c, "sap.m.InputBase") && !row && ctxOnly))) {
      const shownBinding = opts.compact
        ? String(ctxOnly)
            .replace(/,?DraftUUID=(guid')?00000000-0000-0000-0000-000000000000'?/g, "")
            .replace(/,?IsActiveEntity=true/g, "")
            .replace(/\(,/g, "(")
        : b;
      // The fields of one object share its context: said on the first of them, not on each.
      if (!opts.compact || row || shownBinding !== lastContext) bits.push(`{${shownBinding}}`);
      if (opts.compact && !row) lastContext = shownBinding;
    }
      lines.push(`${"  ".repeat(Math.min(depth, opts.compact ? 6 : 40))}${bits.join(" ")}`);
  };
  /** The columns a table has but does not display: title, and its id and property names (lower case). */
  const hiddenColumns = (t: C): { title: string; keys: string[] }[] => {
    const out: { title: string; keys: string[] }[] = [];
    try {
      for (const x of (t.getColumns?.() ?? []) as C[]) {
        if (x.getVisible?.() !== false) continue;
        const title = isA(t, "sap.m.Table") ? mTitle(x) : norm(x.getLabel?.()?.getText?.() ?? x.getMultiLabels?.()?.[0]?.getText?.() ?? "");
        let p13n: C = null;
        try {
          p13n = x.data?.("p13nData");
        } catch {
          p13n = null;
        }
        const keys = [x.getId?.(), x.getSortProperty?.(), x.getFilterProperty?.(), p13n?.columnKey, p13n?.leadingProperty].filter((k) => typeof k === "string" && k).map((k) => String(k).toLowerCase());
        if (title || keys.length) out.push({ title: title || String(p13n?.columnKey ?? x.getId?.()), keys });
      }
    } catch {
      /* none known */
    }
    return out;
  };
  /**
   * The smart table (V2) or V4 table a table is the inner table of, when its own Settings button is drawn
   * ("<smart table>-btnPersonalisation", "<V4 table>-settings"): one call then shows columns of it by title
   * (surfaces/fiori/driver.ts showColumns). `server`: it keeps its settings for the user on the server as they change, so that
   * call is a write (ui5Control's keepsSettings: the same rule). Null for a table with no settings of UI5's own.
   */
  const ownSettings = (t: C): { server: boolean } | null => {
    try {
      const up: C = t.getParent?.();
      const smart = isA(up, "sap.ui.comp.smarttable.SmartTable");
      if (!up || (!smart && !isA(up, "sap.ui.mdc.Table"))) return null;
      const b = byId(`${up.getId()}-${smart ? "btnPersonalisation" : "settings"}`);
      if (!b?.getDomRef?.() || b.getVisible?.() === false) return null;
      if (smart) {
        const vm = up.getUseVariantManagement?.();
        const key = up.getPersistencyKey?.();
        return { server: !(vm === true || (vm === false && (key === "" || key == null))) };
      }
      const above = new Set<string>();
      for (let p: C = up, i = 0; p && i < 60; p = p.getParent?.(), i++) above.add(String(p.getId?.()));
      const forIt = (x: C) => {
        const f: unknown = x.getFor?.();
        return (Array.isArray(f) ? f : f ? [f] : []).some((id: C) => above.has(String(typeof id === "string" ? id : id?.getId?.())));
      };
      const modes = allControls.filter((x) => (isA(x, "sap.m.p13n.PersistenceProvider") || isA(x, "sap.ui.mdc.p13n.PersistenceProvider")) && forIt(x)).map((x) => String(x.getMode?.() ?? ""));
      const view = allControls.some((x) => isA(x, "sap.ui.fl.variants.VariantManagement") && forIt(x));
      return { server: modes.some((m) => m !== "Transient" && m !== "Auto") || (modes.includes("Auto") && !view) };
    } catch {
      return null;
    }
  };
  /**
   * A table or list read alone with rows or columns: one line per row of those the page has loaded, the
   * columns asked for (by title), the notes first. Live 2026-11-23: rows and cols were ignored, 16.6 KB
   * for 8 rows of 2 columns, and the note that said so came last.
   */
  const readTable = (ctl: C): string | null => {
    let t: C = ctl;
    for (let i = 0; i < 3 && t && !t.getItems && !t.getRows; i++) t = t.getTable?.() ?? t._oTable;
    if (!t || (!t.getItems && !t.getRows)) return null;
    const grid = isA(t, "sap.ui.table.Table");
    const responsive = isA(t, "sap.m.Table");
    const notes: string[] = [];
    // The columns: their titles, and which cells of a row they are.
    let titles: string[] = [];
    // The columns of a responsive table in its rows' order (mColumns), with those hidden for width last; a grid table's
    // visible ones.
    const mCols = responsive ? mColumns(t, true) : [];
    const tableCols: C[] = responsive ? mCols.map((x) => x.col) : grid ? (t.getColumns?.() ?? []).filter((x: C) => x.getVisible?.() !== false) : [];
    /** The columns hidden for width, by their index in tableCols. */
    const narrow = new Set(mCols.flatMap((x, i) => (x.hidden ? [i] : [])));
    titles = tableCols.map((x: C) => (responsive ? mTitle(x) : norm(x.getLabel?.()?.getText?.() ?? x.getMultiLabels?.()?.[0]?.getText?.() ?? "")));
    let keep = titles.map((_x, i) => i);
    if (opts.cols?.length) {
      if (!titles.length) notes.push(`NOTE ${short(typeName(t))} #${handleOf(t.getId())} has no columns: "cols" was not used.`);
      else {
        const asked = opts.cols.map((x) => norm(x)).filter(Boolean);
        const want = asked.map((x) => x.toLowerCase());
        const colIds: string[] = tableCols.map((x: C) => String(x.getId?.() ?? "").toLowerCase());
        const hit = (w: string) => titles.findIndex((x, i) => x.toLowerCase() === w || colIds[i]?.endsWith(`-${w}`) || colIds[i]?.endsWith(`::${w}`) || colIds[i]?.endsWith(`--${w}`));
        const found = want.map(hit);
        let missing = want.filter((_w, i) => (found[i] ?? -1) < 0);
        // Columns the table has but does not display (SAP-173, field test 2026-12-16: "Item Payment Block" of a smart
        // table was dropped with no word): said, with the call that shows them. Their cells are not read: the
        // table asks SAP only for the columns it displays. A smart table builds only some of the columns its settings
        // offer (review of #228): a name none of its built columns has may still be there, so the call is named for
        // those too. One call ticks them in the table's own settings and confirms (0.9.0 hunt: 9 of 68 open-ended
        // Fiori runs walked View Settings, 2 to 5 turns each; the 4 that came from this note took 4 or 5).
        const settings = ownSettings(t);
        const hidden = missing.length ? hiddenColumns(t) : [];
        const off: string[] = [];
        missing = missing.filter((w) => {
          const h = hidden.find((x) => x.title.toLowerCase() === w || x.keys.some((k) => k === w || k.endsWith(`-${w}`) || k.endsWith(`::${w}`) || k.endsWith(`--${w}`)));
          if (!h) return true;
          if (!off.includes(h.title)) off.push(h.title);
          return false;
        });
        const call = (cols: string[]) => `{"do":"select","id":${JSON.stringify(handleOf(t.getId()))},"col":${JSON.stringify(cols.join(", "))}}`;
        const write = settings?.server ? " (a write: this table saves its settings for the user on the server)" : "";
        const show = settings ? `${call(off)} shows them${write}, then read again` : "show them with the table's settings, then read again";
        if (off.length) notes.push(`NOTE not displayed: ${off.map((m) => `"${m}"`).join(", ")}: columns the table hides, so their cells are not read; ${show}.`);
        // The names as the agent wrote them: the settings list titles in their own case.
        const named = missing.map((m) => asked[want.indexOf(m)] ?? m);
        if (missing.length)
          notes.push(
            `NOTE no column ${missing.map((m) => `"${m}"`).join(", ")}; the columns are: ${titles.map((x, i) => (narrow.has(i) ? `${x} (hidden for width on screen)` : x)).join(" | ")}${settings ? `; its settings may have them: ${call(named)} shows columns by title${write}` : ""}.`,
          );
        const picked = found.filter((i): i is number => i >= 0);
        if (picked.length) keep = picked;
      }
    }
    const total = t.getBinding?.("items")?.getLength?.() ?? t.getBinding?.("rows")?.getLength?.();
    // The rows the page holds: every loaded item of a list or responsive table; the rows a grid table draws.
    type R = { n: number; c: C };
    let held: R[] = [];
    /** A grid table's rows fixed at its bottom (an analytical table's total row): they are not rows of the range. */
    let bottom: R[] = [];
    if (typeof t.getItems === "function") held = (t.getItems() as C[]).filter((x) => !isA(x, "sap.m.GroupHeaderListItem")).map((c, n) => ({ n, c }));
    else {
      // A row's data, also from a model with a name (a TreeTable bound to "h>/nodes", GitHub #137).
      const model = t.getBindingInfo?.("rows")?.model;
      const drawn = (t.getRows() as C[]).filter((r) => !!(r.getRowBindingContext?.() ?? r.getBindingContext?.(model))).map((c) => ({ n: Number(c.getIndex?.() ?? 0), c }));
      let fixed = 0;
      try {
        const mode = t.getRowMode?.();
        fixed = Number((typeof mode === "object" && mode?.getFixedBottomRowCount?.()) || t.getFixedBottomRowCount?.() || 0);
      } catch {
        fixed = 0;
      }
      const analytical = isA(t, "sap.ui.table.AnalyticalTable");
      const isBottom = (r: R, i: number) => {
        if (i >= drawn.length - fixed) return true;
        if (r.c.isTotalSummary?.() === true) return true;
        // Live 2026-12-06 (REP-06): an analytical table's total row is drawn last with the last index, after a gap.
        const prev = drawn[i - 1];
        return analytical && i === drawn.length - 1 && i > 0 && total != null && r.n === total - 1 && !!prev && r.n > prev.n + 1;
      };
      for (const [i, r] of drawn.entries()) (isBottom(r, i) ? bottom : held).push(r);
    }
    /**
     * The total row of an analytical table is counted in its binding's length. A plain grid table's rows fixed at the
     * bottom are rows of its data (the last ones): said as such, and counted.
     */
    const sums = grid && bottom.some((r) => isA(t, "sap.ui.table.AnalyticalTable") || r.c.isTotalSummary?.() === true);
    const rowsTotal = total != null && sums ? total - bottom.length : total;
    const from = opts.rows?.from ?? 0;
    const to = opts.rows?.to ?? from + 49;
    const inRange = held.filter((r) => r.n >= from && r.n <= to);
    const first = held[0]?.n ?? 0;
    const last = held.length ? (held[held.length - 1]?.n ?? 0) : -1;
    if (opts.rows && (to > last || from < first) && !(rowsTotal != null && from >= first && last >= Math.min(to, rowsTotal - 1))) {
      const more = rowsTotal != null && rowsTotal > last + 1;
      if (grid) notes.push(`NOTE rows ${from}-${to}: the table shows rows ${first}-${last}${rowsTotal != null ? ` of ${rowsTotal}` : ""}; only the rows on screen can be read. Scroll the table there ({"do":"scroll","id":"${handleOf(t.getId())}","to":${Math.min(from, Math.max(0, (rowsTotal ?? from + 1) - 1))}}), then read again.`);
      else
        notes.push(
          `NOTE rows ${from}-${to}: the page has loaded rows 0-${last}${rowsTotal != null ? ` of ${rowsTotal}` : ""}${more ? `; to load more, scroll to the end of the list ({"do":"scroll","id":"${handleOf(t.getId())}","how":"bottom"}) or press its "More" button, then read again` : ""}.`,
        );
    }
    const count = rowsTotal != null ? `${rowsTotal} rows${sums ? " and a total row" : ""}, ` : "";
    const order = sortOf(t);
    const head = `${short(typeName(t))} #${handleOf(t.getId())}${titles.length ? ` columns: ${keep.map((i) => titles[i]).join(" | ")}` : ""} (${count}${held.length} ${grid ? "drawn" : "loaded"}${order ? `; ${order}` : ""}${inRange.length ? `; rows ${inRange[0]?.n}-${inRange[inRange.length - 1]?.n} here` : ""})`;
    const load = tableLoad(t);
    if (load) notes.unshift(`NOTE ${load === "loading" ? "the table is still loading: its rows are not read yet; read it again" : "the table's rows are not loaded yet: select its section, then read it again"}.`);
    const out = [...notes, head];
    const line = (r: R) => {
      const cells = rowCells(r.c, true);
      const dom: Element | null = r.c.getDomRef?.() ?? null;
      return cells ? keep.map((i) => (narrow.has(i) ? hiddenCellText(cells[i]) : cellText(cells[i]))).join(" | ") : dom ? shownText(dom) || norm(r.c.getTitle?.() ?? r.c.getText?.() ?? "") : "";
    };
    for (const r of inRange) {
      const node = nodeWords(r.c);
      out.push(`  row ${r.n} #${handleOf(r.c.getId())}${node ? ` ${node}` : ""}: ${line(r)}`);
    }
    if (!inRange.length) out.push("  (no row of these is loaded)");
    for (const r of bottom) out.push(sums ? `  total #${handleOf(r.c.getId())}: ${line(r)}` : `  row ${r.n} (fixed at the bottom) #${handleOf(r.c.getId())}: ${line(r)}`);
    const title = norm(document.title);
    return `PAGE ${title}\n${out.join("\n")}`;
  };
  if (root && (opts.rows || opts.cols?.length)) {
    const table = readTable(root);
    if (table !== null) return table;
  }
  for (const el of doms) {
    const at = lines.length;
    try {
      readControl(el);
      if ((opts.page || keptRows.has(el)) && !whole && lines.length > at) {
        const where = offScreen(el);
        if (where) for (let k = at; k < lines.length; k++) if (k !== shellAt) lines[k] += ` (off screen: ${where})`;
      }
    } catch (e) {
      let who = el.id;
      try {
        const c = byId(el.id);
        who = `${opts.compact ? short(typeName(c)) : typeName(c)} ${opts.compact ? `#${handleOf(el.id)}` : `id=${el.id}`}`;
      } catch {
        /* the id alone */
      }
      lines.push(`${who} [not read: ${norm((e as Error)?.message ?? e).slice(0, 120)}]`);
    }
  }
  // The placeholder holds its indentation, and "(off screen: …)" when that was added.
  for (const g of disabledUnder.values()) lines[g.at] = `${g.indent}DISABLED ${g.items.join(", ")}${(lines[g.at] ?? "").slice(g.indent.length)}`;
  if (shellAt >= 0) {
    if (shell.length) lines[shellAt] = `SHELL ${shell.join(" | ")}`;
    else lines.splice(shellAt, 1);
  }
  // Message toasts are plain DOM, not controls.
  for (const t of Array.from(document.querySelectorAll(".sapMMessageToast"))) if (visible(t)) lines.push(`TOAST "${norm((t as HTMLElement).innerText)}"`);
  // SAP's in-app help ("Help Topics", the panel the shell bar's Help button opens beside the page) is plain
  // DOM too. One line: that it is open, how it closes, and its topics, each once.
  for (const panel of Array.from(document.querySelectorAll(".help4-control-carousel"))) {
    if (!visible(panel)) continue;
    const bare = (e: Element | null) => norm((e as HTMLElement | null)?.innerText).replace(/\u2060/g, "");
    const topics: string[] = [];
    for (const tile of Array.from(panel.querySelectorAll(".help4-control-tile"))) {
      const cap = bare(tile.querySelector(".help4-caption"));
      const desc = bare(tile.querySelector(".help4-desc"));
      const topic = desc && desc !== cap ? `${cap}: ${desc.slice(0, 90)}` : cap;
      if (cap && !topics.some((t) => t === topic || t.startsWith(`${cap}:`))) topics.push(topic);
    }
    const shown = topics.slice(0, 12);
    lines.push(
      `PANEL "${bare(panel.querySelector(".help4-head")) || "Help"}" (SAP's help for this page, open beside it; the shell bar's Help button closes it)${shown.length ? `: ${shown.join(" | ")}` : ""}${topics.length > shown.length ? ` | ... ${topics.length - shown.length} more topics` : ""}`,
    );
    break;
  }
  // The view holds what is in the viewport: say when the main area goes on below.
  let best: Element | null = null;
  let area = 0;
  const popups = Array.from(document.querySelectorAll(".sapMDialog, .sapMPopover")).filter((e) => visible(e));
  const scope: ParentNode = popups[popups.length - 1] ?? document;
  for (const e of Array.from(scope.querySelectorAll("*"))) {
    if (e.scrollHeight <= e.clientHeight + 20 || e.clientHeight < 80 || e.clientWidth < 80) continue;
    if (!/(auto|scroll)/.test(getComputedStyle(e).overflowY) || !visible(e)) continue;
    const a = e.clientHeight * e.clientWidth;
    if (a > area) {
      area = a;
      best = e;
    }
  }
  if (best) {
    const top = Math.round(best.scrollTop);
    const end = top + best.clientHeight;
    const more = [top > 10 ? (coveredOut ? "above (the part under the page's title is left out)" : "above") : "", end < best.scrollHeight - 10 ? "below" : ""].filter(Boolean);
    if (more.length) lines.push(`SCROLL shown ${top}-${end} of ${best.scrollHeight} px, more ${more.join(" and ")}: {"do":"scroll","how":"${more.includes("below") ? "down" : "up"}"}`);
  }
  const title = norm(document.title);
  // The launchpad's state keys change on every filter edit and say nothing: left out, so the line stays the same.
  // Two of them can stand side by side (?sap-iapp-state--history=..&sap-iapp-state=..): each is taken out with the "&" after it.
  const hash = location.hash.replace(/(?<=[?&])sap-[ix]app-state(--history)?=[^&/]*&?/g, "").replace(/[?&]$/, "");
  // The route as the PAGE line shows it (bench 2026-12-08: ~1.5k tokens a run of OData keys): the launchpad's own
  // sap-* parameters go, an active entity's null DraftUUID and IsActiveEntity=true go, and in the compact view a
  // draft's guid keeps its last group (the part that tells two drafts apart). An object's own key is kept whole, a UUID
  // too (a RAP app's ID=…): the agent may need it. The address stays one to open (SAP-256: an open of an address that
  // left the draft keys out showed "The requested data was not found."): an object alone, open reads its draft keys
  // again from the app; anything else that lost a part, a draft's short guid and a cut address show "…" there, and an
  // open of an address with "…" is refused (guard/action.ts).
  const route = ((): string => {
    // The intent's parameters, before the inner route ("&/"): the launchpad's own sap-* ones left out.
    const at = hash.indexOf("&/");
    const [head, inner] = at < 0 ? [hash, ""] : [hash.slice(0, at), hash.slice(at)];
    const q = head.indexOf("?");
    const params = q < 0 ? [] : head.slice(q + 1).split("&").filter((p) => p && !/^sap-/.test(p));
    // One object and nothing after it ("&/C_X(K='1')/"), each key a string, guid, number or boolean: the route open
    // builds again (surfaces/fiori/deeplink.ts addressObject, the same literals).
    const alone = /^&\/[A-Za-z_][\w.]*\([^()]*\)\/?$/.test(inner);
    const literal = /^(?:[A-Za-z_]\w*=)?(?:'(?:[^']|'')*'|guid'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'|-?\d{1,31}(?:\.\d{1,31})?[lm]?|true|false|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
    return `${q < 0 ? head : head.slice(0, q)}${params.length ? `?${params.join("&")}` : ""}${inner}`
      .replace(/\(([^()]*)\)/g, (whole: string, keys: string) => {
        const kept = keys
          .replace(/,?DraftUUID=guid'0{8}-0{4}-0{4}-0{4}-0{12}'/gi, "")
          .replace(/,?IsActiveEntity=true/gi, "")
          .replace(/^,/, "");
        if (kept === keys) return whole;
        // Commas inside quotes stay in their value.
        const rebuilt = alone && !!kept && kept.split(/,(?=(?:[^']*'[^']*')*[^']*$)/).every((k) => literal.test(k));
        return `(${kept}${rebuilt ? "" : kept ? ",…" : "…"})`;
      })
      .replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?([0-9a-f]{12})/gi, (g: string, last: string, at: number, all: string) => {
        // A draft's: DraftUUID=…, or one in the route's path (/isSharedDraft=false/…). A key's value (ID=…,
        // Obj(guid'…')) stays whole, and every guid in the full view.
        const before = all.slice(0, at);
        const key = /(\w+)=(?:guid)?'?$/.exec(before)?.[1];
        const draft = key ? /^DraftUUID$/i.test(key) : !/(?:guid'|\('?)$/.test(before);
        return opts.compact && draft ? `…${last}` : g;
      });
  })();
  // A draft: the server holds it, and it locks the document. Said on every view of the page (live 2026-11-23:
  // an Edit left a draft behind and nothing said it was there).
  let draft = "";
  if (!opts.id) {
    const decoded = (() => {
      try {
        return decodeURIComponent(location.hash);
      } catch {
        return location.hash;
      }
    })();
    const byHash = /IsActiveEntity=false/i.test(decoded) || /DraftUUID=guid'(?!0{8}-0{4}-0{4}-0{4}-0{12}')[0-9a-f-]{36}'/i.test(decoded);
    const discard = allControls.find((x) => /(?:--|::)discard$|::StandardAction::Discard$/i.test(String(x.getId?.() ?? "")) && onScreen(x) && x.getVisible?.() !== false);
    if (byHash || discard)
      draft = `DRAFT this page is a draft, kept on the server: it locks the document for other users. Leaving the page keeps it; ${discard ? `"Discard Draft" (#${handleOf(discard.getId())}) deletes it` : "Discard Draft on the document's page deletes it"}, Save activates it.\n`;
  }
  // The filters a list report holds, in one line at the top: values left from before survive opening the app
  // again (live 2026-11-23: Purchase Order "=4500000509" stayed, and a search for own drafts found 0 rows).
  let filters = "";
  if (!opts.id) {
    const inBar = (c: C) => {
      for (let p = c.getParent?.(), i = 0; p && i < 14; p = p.getParent?.(), i++)
        if (isA(p, "sap.ui.comp.filterbar.FilterBar") || isA(p, "sap.ui.mdc.FilterBar") || isA(p, "sap.fe.core.controls.FilterBar")) return true;
      return false;
    };
    const said: string[] = [];
    for (const c of allControls) {
      try {
        if (!onScreen(c) || !inBar(c)) continue;
        const name = labelFor(c) || norm(c.getPlaceholder?.() ?? "") || handleOf(c.getId());
        const tokens: C[] = isA(c, "sap.m.MultiInput") || isA(c, "sap.m.MultiComboBox") ? (c.getTokens?.() ?? []) : [];
        const texts = tokens.map((t) => norm(t.getText?.() ?? "")).filter(Boolean);
        if (!texts.length && isA(c, "sap.m.MultiComboBox")) texts.push(...(c.getSelectedItems?.() ?? []).map((x: C) => norm(x.getText?.() ?? "")).filter(Boolean));
        if (!texts.length && (isA(c, "sap.m.InputBase") || isA(c, "sap.m.SearchField")) && !isA(c, "sap.m.MultiComboBox") && norm(String(c.getValue?.() ?? ""))) texts.push(`"${norm(String(c.getValue()))}"`);
        if (texts.length) said.push(`${name} ${texts.map((t) => (t.startsWith('"') ? t : `"${t}"`)).join(", ")}`);
      } catch {
        /* a control that cannot answer is left out */
      }
    }
    if (said.length) filters = `FILTERS ${said.slice(0, 10).join("; ")}  (set in the filter bar, maybe from before: they apply with Go; set "" clears one)\n`;
  }
  // The filters of a smart filter bar that are not in the bar, only in "Adapt Filters": how many (the whole view), or
  // each by label and an id that finds it, one per line, so a query keeps the ones it names (the bar read alone; M5
  // field test: one line of 3.6 to 16.5k characters, kept whole by any query). A set on one, by its id or its label,
  // puts it in the bar (ui5Control).
  const notInBar = (fb: C, withIds = true): [string, string][] => {
    const out: [string, string][] = [];
    try {
      for (const it of (fb.getAllFilterItems?.(false) ?? []) as C[]) {
        if (it.getVisibleInFilterBar?.() !== false || it.getVisible?.() === false) continue;
        const ctl = it.getControl?.();
        const id = String(ctl?.getId?.() ?? "");
        if (!id) continue;
        // The shortest tail that names this control (ui5Control's rule, idsOf), else the id.
        const handle = withIds ? ids.handle(ctl) : id;
        out.push([norm(it.getLabel?.() ?? it.getName?.() ?? ""), handle]);
      }
    } catch {
      /* a bar that cannot say */
    }
    return out;
  };
  let more = "";
  if (!opts.id) {
    for (const fb of allControls) {
      if (!isA(fb, "sap.ui.comp.filterbar.FilterBar") || !onScreen(fb)) continue;
      const n = notInBar(fb, false).length;
      if (n) more += `FILTERS ${n} more in "Adapt Filters", not in the bar: a set takes one by its label or its id and puts it in the bar; sap_look {"id":"${handleOf(fb.getId())}","query":"<words>"} lists them\n`;
    }
  } else if (root && isA(root, "sap.ui.comp.filterbar.FilterBar")) {
    const hidden = notInBar(root);
    if (hidden.length)
      lines.push(`NOT IN THE BAR: ${hidden.length} filter${hidden.length === 1 ? "" : "s"}, one per line (a set on one, by its label or its id, puts it in the bar):`, ...hidden.map(([l, h]) => `  ${l ? `${l} ` : ""}#${h}`));
  }
  // The launchpad shows its home page while the address names an app that did not open (its logon expired,
  // live 2026-11-23: "PAGE Home (#PurchaseOrder-manage)"): the page is named as what it is.
  // SAP Companion's tour (help4, a frame of another site) lies over the page and is no UI5 control (SAP-50, 2026-12-21).
  const tour =
    !opts.id && Array.from(document.querySelectorAll(".help4-control-lightbox")).some((e) => visible(e))
      ? "NOTE SAP Companion's Quick Tour covers the page, so nothing under it can be clicked: ask the user to close it with its own Close button (Escape does not close it).\n"
      : "";
  let home = false;
  try {
    const ushell = (window as unknown as { sap?: { ushell?: { Container?: { getService?: (n: string) => { getCurrentApplication?: () => { homePage?: boolean } | undefined } } } } }).sap?.ushell;
    home = ushell?.Container?.getService?.("AppLifeCycle")?.getCurrentApplication?.()?.homePage === true;
  } catch {
    home = false;
  }
  // The App Finder, a spaces page and a work page are the launchpad's own pages, which the shell reports as its home
  // (live 2026-12-11, 2026-12-18): they have opened.
  // A long address is cut, and says so: "…" (an open of it is refused, guard/action.ts).
  const shortRoute = route.length > 120 ? `${route.slice(0, 119)}…` : route;
  const where = home && hash && !/^#(Shell-(home|appfinder)|Launchpad-(openFLPPage|openWorkPage))\b/i.test(hash) ? `#Shell-home, the launchpad home: ${shortRoute} was asked for and has not opened` : shortRoute;
  return `PAGE ${title} (${where})\n${tour}${draft}${filters}${more}${lines.join("\n")}`;
}
