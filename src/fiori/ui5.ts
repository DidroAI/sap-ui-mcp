/**
 * The UI5 control-tree reader for Fiori screens. Four functions that run
 * inside the page (Playwright serialises them with toString()), in every
 * frame where SAPUI5 is loaded:
 *
 * - `ui5Look({ compact })`: the screen as text. Every visible control in
 *   reading order with its type, id, texts, value, state and bindings. The
 *   full view keeps every control and every id; the compact view drops
 *   layout-only controls, cuts ids to their shortest unique tail, puts a
 *   field's label on the field's line, writes table rows as one line each
 *   and says what a link or a row does.
 * - `ui5Control(request)`: resolves an id of the view (full id, or the
 *   compact tail) and either describes the control (for the risk rule), marks
 *   the DOM element the driver then clicks or types into with real input
 *   events, or does what only the control's API can do (dropdown entry,
 *   scrolling).
 * - `ui5Idle(options)`: resolves when UI5 is idle.
 * - `ui5Info()`: what the page knows about itself (user, system, client, app).
 *
 * Each function must stay self-contained: no imports, no outer variables. ui5Control takes the matcher of
 * core/match.ts as its second argument, which its source text brings along (carriesMatcher).
 */
import { carriesMatcher, matchNamed } from "../core/match.js";

// In-page UI5 globals and controls are untyped.
// biome-ignore lint/suspicious/noExplicitAny: UI5 controls
type C = any;

/** Attribute the driver's locator finds the action target by. */
export const TARGET_ATTR = "data-sap-mcp-target";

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
   * viewport ends with OFF_SCREEN's mark (core/query.ts), " (off screen: above)" or " (off screen: below)".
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
  // ---- ids: this block is the same in ui5Look, ui5Control and ui5RowOf (test/fiori/short-ids.test.ts holds them equal)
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
    // Full view: a dialog that reports an error, by its state or its message box icon (screen/fiori-screen.ts reads it).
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
   * (fiori/driver.ts showColumns). `server`: it keeps its settings for the user on the server as they change, so that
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
  // open of an address with "…" is refused (core/action.ts).
  const route = ((): string => {
    // The intent's parameters, before the inner route ("&/"): the launchpad's own sap-* ones left out.
    const at = hash.indexOf("&/");
    const [head, inner] = at < 0 ? [hash, ""] : [hash.slice(0, at), hash.slice(at)];
    const q = head.indexOf("?");
    const params = q < 0 ? [] : head.slice(q + 1).split("&").filter((p) => p && !/^sap-/.test(p));
    // One object and nothing after it ("&/C_X(K='1')/"), each key a string, guid, number or boolean: the route open
    // builds again (fiori/deeplink.ts addressObject, the same literals).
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
  // A long address is cut, and says so: "…" (an open of it is refused, core/action.ts).
  const shortRoute = route.length > 120 ? `${route.slice(0, 119)}…` : route;
  const where = home && hash && !/^#(Shell-(home|appfinder)|Launchpad-(openFLPPage|openWorkPage))\b/i.test(hash) ? `#Shell-home, the launchpad home: ${shortRoute} was asked for and has not opened` : shortRoute;
  return `PAGE ${title} (${where})\n${tour}${draft}${filters}${more}${lines.join("\n")}`;
}

/** What the risk rule needs to know about a control (see risk.ts). */
export interface ControlFacts {
  /** UI5 class, e.g. "sap.m.Button". */
  type: string;
  /** Full UI5 id. */
  id: string;
  /** Text, title or, failing those, the tooltip. */
  text: string;
  /**
   * What the view names it by where it has no text: a field's label, a list entry's first line on screen (SAP-201:
   * refusals named "Field-input" and "__item122"). Only for naming it: no rule of risk.ts reads it.
   */
  label?: string;
  icon?: string;
  /** sap.m.ButtonType of a button: Emphasized, Accept, Reject, Default, Transparent, ... */
  buttonType?: string;
  /** A link's address, or a tile's target. */
  href?: string;
  enabled?: boolean;
  /** Inside the footer toolbar of a page. */
  inFooter?: boolean;
  inFilterBar?: boolean;
  inValueHelp?: boolean;
  /**
   * The dialog or popover the control sits in; its icon names the kind of a message box ("sys-help-2": a question,
   * "error"; a dialog's state as its icon). `buttons`: the texts of its buttons, in order. `asks`: its whole text
   * holds a question mark, also where `text` (its start and its end) cuts it out; `semicolon`: a ";" there, which
   * Greek writes for one. `kind`: the popup around it, where that is another control (a ViewSettingsDialog, a
   * SelectDialog around their sap.m.Dialog). `confirms`: for an entry or a button of a SelectDialog, its confirm handlers.
   * `buttonCount`: a popover with no footer buttons, the buttons in its content.
   */
  dialog?: {
    type: string;
    title: string;
    text: string;
    openedBy?: string;
    icon?: string;
    buttons?: string[];
    buttonCount?: number;
    asks?: boolean;
    semicolon?: boolean;
    kind?: string;
    confirms?: string[];
    /**
     * The settings dialog (columns, sort, filter, group; a chart's dimensions and measures) of a smart table, a smart
     * chart or a V4 table that keeps its settings for the user on the server as they change (ColumnSettings.keeps
     * "server", or one that does not say): its OK saves them.
     */
    savesSettings?: boolean;
  };
  /** A sap.m.MenuButton whose press only opens its menu (not the split kind, whose main part runs an action). */
  menuOnly?: boolean;
  /** Names of the control's press handlers (a split menu button's default action too), where the page shows them. */
  handlers?: string[];
  /** An input of type Password. */
  password?: boolean;
  /** A sap.m.SearchField, or a subclass: set ends with Enter there (it searches). */
  search?: boolean;
  /**
   * The delete icon of a sap.m.Token whose tokenizer sits in a field (a MultiInput, a MultiComboBox, a filter field):
   * pressing it takes the token out of the field's value, as the Delete key on the token does.
   */
  tokenOfField?: boolean;
  /** A field by its UI5 class (an input, a select, a check box...), whatever the class is named. */
  field?: boolean;
  /** Names of what Enter runs in the field: its submit handlers (Input). "(anonymous)": a handler with no name. */
  enterHandlers?: string[];
  /** Names of a search field's search handlers. */
  searchHandlers?: string[];
  /** Names of a field's change, select, selectionChange and selectionFinish handlers: they run as the value is left, picked or ticked. */
  changeHandlers?: string[];
  /** A node of a tree (a TreeTable's row, a sap.m.Tree's item): the tree verb opens and closes it. */
  node?: boolean;
  /** Names of its tree's toggleOpenState handlers: they run as a node is opened or closed. */
  toggleHandlers?: string[];
  /**
   * A link that UI5 made in a quick view (sap.m.QuickView, QuickViewCard) or in a smart link's popover of navigation
   * targets (sap.ui.comp.navpopover), not one the app put there: the class of that container, and `handlers`, the
   * names of what the page runs there when a link is pressed (navigate, innerNavigate, linkPress, a beforeNavigationCallback).
   */
  quickView?: { type: string; handlers?: string[] };
  /**
   * A smart link of UI5's class (sap.ui.comp.navpopover.SmartLink, not an app's subclass): its semantic object;
   * `popover`, whether a SmartLinkFieldInfo opens its popover (UI5 1.122 and later: a navigation straight to its one
   * app asks its beforeNavigationCallback first, which the driver can hold); `handlers`, the names of what the page
   * runs on its popover's events (beforePopoverOpens, navigationTargetsObtained, innerNavigate, a semantic object
   * controller's navigate) and its beforeNavigationCallback.
   */
  smartLink?: { semanticObject?: string; popover: boolean; handlers?: string[] };
}

export interface ControlRequest {
  /** Id from the view: full id or compact tail, with or without "#". Empty: the focused control. */
  handle: string;
  /** why: after an act that did not land, why the control does not show, and what works instead (ControlResult why). */
  op: "facts" | "columns" | "click" | "dblclick" | "fill" | "select" | "check" | "combo" | "f4" | "focus" | "scroll" | "grow" | "expand" | "collapse" | "why";
  value?: unknown;
  how?: string;
}

/**
 * A table's own column settings, UI5's: those of the smart table (V2) or of the V4 table (sap.ui.mdc.Table) the control
 * named is, or sits in (ui5Control's "columns"). What the driver needs to show columns in one call, and the guard to
 * judge it.
 */
export interface ColumnSettings {
  /** The control named, as the view writes it: "Table #responsiveTable". */
  what: string;
  /** Its own Settings button ("<smart table>-btnPersonalisation", "<V4 table>-settings"), when it has one to press: its whole id. */
  button?: string;
  /**
   * Where the table keeps its settings: "view" (a view the user saves: variant management), "page" (on the page
   * only), "server" (saved for the user on the server as they change: a smart table with a persistency key and no
   * variant management; a V4 table whose persistence provider is global, or automatic with no variant management, as
   * sap.m.p13n decides it), "unknown" (the table does not say). Real SAPUI5 1.71 to 1.154: "server" posts to
   * /sap/bc/lrep on the dialog's OK, "view" and "page" send nothing.
   */
  keeps: "view" | "page" | "server" | "unknown";
  /**
   * Its settings dialog, when open: its OK and Cancel (whole ids), and the rows of its list of columns when that list
   * is the one drawn, each with its title and whether it is ticked. `more`: rows the list has not loaded. `hidden`:
   * columns the list holds and does not list now (a search typed in the dialog, its "Show Selected").
   */
  dialog?: { ok?: string; cancel?: string; rows?: { id: string; title: string; selected: boolean }[]; more?: number; hidden?: number };
}

export interface ControlResult {
  /**
   * TARGET: the element to act on is marked. DONE: the action is done (API).
   * TWOSTEP: marked, open it and pick the option. FOCUSENTER: marked, focus
   * it and press Enter. Others: why not.
   */
  status: "TARGET" | "DONE" | "TWOSTEP" | "FOCUSENTER" | "FACTS" | "SHOWN" | "NOUI5" | "NOTFOUND" | "SEVERAL" | "NODOM" | "NOITEM" | "DISABLED" | "NOTFIT" | "NOMORE" | "HIDDEN" | "UNDRAWN";
  note: string;
  /**
   * HIDDEN (nothing done), and op "why": why the control does not show, with the call that works instead (its page
   * is kept behind the one on show, its page header is collapsed). UNDRAWN (nothing done, brought into view): a smart
   * field that has drawn no input, and what to do if it draws none. Absent: not known.
   */
  why?: string;
  /** op "why": the control holds other controls (a look at it lists them). */
  holds?: boolean;
  facts?: ControlFacts;
  /** For Enter: the default button of the open dialog. */
  dialogDefault?: ControlFacts;
  /** fill: finish with Enter instead of Tab (search fields). */
  enter?: boolean;
  /** fill: the text to type in place of the value (a range in a filter, as UI5 takes it: "a...b"). */
  text?: string;
  /** With facts: the logon language of the page (`sap.ui.getCore().getConfiguration().getLanguage()`), e.g. "en-US". */
  language?: string;
  /** dblclick: the marked element opens what the control opens with one click (a row's navigation arrow, a link): click it once. */
  single?: boolean;
  /** A press of an object page's Edit: the driver waits until the page is in edit mode. */
  edit?: boolean;
  /** select of an object-page section: its id, for the driver to see that the page stays there. */
  section?: string;
  /**
   * FACTS of the focus: it is on no SAPUI5 control, so nobody can say what a key does there (#368). "all": the page
   * draws its own content (no SAPUI5 control is on it), and any key may run something. "press": a button, a link or a
   * field of the page's own beside SAPUI5's controls, or straight in one that only holds others (HTML, a view, a page): Enter and Space press it.
   */
  foreign?: "all" | "press";
  /** FACTS: the whole id of the control a handle names (the one an action on it goes to), or of the focused one. */
  id?: string;
  /** SEVERAL: the controls the handle answers to, as the compact view writes them (type, #handle, text). */
  several?: string[];
  /** SEVERAL, each of an app the launchpad keeps in the background: the app this tab shows, and those apps. */
  kept?: { showing: string; apps: string[] };
  /** "columns" on a table: its own column settings. Absent with FACTS: the control is no table. */
  columns?: ColumnSettings;
}

export function ui5Control(a: ControlRequest, match = matchNamed): ControlResult {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return { status: "NOUI5", note: "no UI5 in this frame" };
  /** An action done through a control's API (no mouse, no key): the wait after it holds as after a press (ui5Idle). */
  const acted = (r: ControlResult): ControlResult => {
    const w = window as C;
    (w.__sapMcpInput ??= { at: 0 }).at = Date.now();
    return r;
  };
  const ATTR = "data-sap-mcp-target";
  const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
  const byId = (id: string): C => (El?.getElementById ? El.getElementById(id) : sap.ui.getCore().byId(id));
  const reg = El?.registry ?? sap.ui.getCore().mElements;
  const all: C[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
  const text = (s: unknown) =>
    String(s ?? "")
      .replace(/[\s ]+/g, " ")
      .replace(/^ +| +$/g, "");
  const norm = (s: unknown) => text(s).toLowerCase();
  const isA = (c: C, t: string) => {
    try {
      return !!c?.isA?.(t);
    } catch {
      return false;
    }
  };
  const name = (c: C): string => c?.getMetadata?.().getName?.() ?? "";
  const prop = (c: C, n: string) => {
    try {
      return c.getMetadata().getAllProperties()[n] ? c.getProperty(n) : undefined;
    } catch {
      return undefined;
    }
  };
  const SMART_LINK = "sap.ui.comp.navpopover.SmartLink";
  const SMART_LINK_PRESS = "ui5:SmartLink._onLinkPressed";
  /** A smart link's own press handler: its class's _onLinkPressed (UI5 1.122 and later), on UI5's class only. */
  const smartLinkPress = (x: C, fn: unknown) => {
    try {
      return name(x) === SMART_LINK && typeof fn === "function" && fn === Object.getPrototypeOf(x)?._onLinkPressed;
    } catch {
      return false;
    }
  };
  /** A template controller of SAP Fiori elements (V2): its map of the template's own handlers, by their names. */
  const templateMap = (listener: C): Record<string, unknown> | undefined => {
    try {
      const map = /^sap\.suite\.ui\.generic\.template\./.test(name(listener)) ? listener._templateEventHandlers : undefined;
      return map && typeof map === "object" ? map : undefined;
    } catch {
      return undefined;
    }
  };
  /** A control's beforeNavigationCallback, the app's: under the driver's hold of a smart link (ui5HoldDirect), the one it keeps. */
  const navCallbackOf = (x: C): C => {
    const get = x?.getBeforeNavigationCallback;
    if (typeof get !== "function") return undefined;
    const fn = typeof get.__sapMcpOwn === "function" ? get.__sapMcpOwn.call(x) : get.call(x);
    return typeof fn === "function" ? fn : undefined;
  };
  /** A control's navigationTargetsObtainedCallback (UI5 1.126 and later): app code UI5 runs as a smart link's popover opens. */
  const targetsCallbackOf = (x: C): C => {
    try {
      const fn = typeof x?.getNavigationTargetsObtainedCallback === "function" ? x.getNavigationTargetsObtainedCallback() : undefined;
      return typeof fn === "function" ? fn : undefined;
    } catch {
      return undefined;
    }
  };
  /**
   * The names of what runs on the events of a smart link or of its popover (`on`: a control and its events), and of
   * the beforeNavigationCallbacks of `callbacksOf`, once each however many controls hold one. As read() names them,
   * but for a template handler of SAP Fiori elements (V2), "fe:" and its name in the template's map: the handler
   * itself in that map ("Q" in a production build is onSemanticObjectLinkNavigationTargetObtained), or a callback
   * bound to the template whose name is "bound " and a name of that map ("bound
   * onBeforeSemanticObjectLinkNavigationCallback", live S/4HANA 2025). A forwarder in `skip` (a semantic object
   * controller's, of the smart link's events: its own handlers are read on it) is not named.
   */
  const navNames = (on: [C, string[]][], callbacksOf: C[], skip: Set<unknown>): string[] => {
    const out: string[] = [];
    const maps: Record<string, unknown>[] = [];
    // A name with ":" is no function's own ("fe:" marks a template handler, known by the template's map).
    const plain = (fn: C) => {
      const n = String(fn?.name ?? "").replace(/^bound /, "");
      return n && n !== "anonymous" && !n.includes(":") ? n : "(anonymous)";
    };
    // The templates that listen anywhere on these controls: a callback is known by their maps.
    for (const x of [...on.map(([y]) => y), ...callbacksOf])
      for (const hs of Object.values(x?.mEventRegistry ?? {}))
        for (const h of Array.isArray(hs) ? hs : []) {
          const map = templateMap(h?.oListener);
          if (map && !maps.includes(map)) maps.push(map);
        }
    for (const [x, events] of on)
      for (const ev of events)
        for (const h of x?.mEventRegistry?.[ev] ?? []) {
          const fn = h?.fFunction;
          if (skip.has(fn)) continue;
          const map = templateMap(h?.oListener);
          const key = map ? Object.keys(map).find((k) => map[k] === fn && /^[A-Za-z_$][\w$]*$/.test(k)) : undefined;
          out.push(key ? `fe:${key}` : plain(fn));
        }
    const seen = new Set<unknown>();
    for (const fn of [...callbacksOf.map(navCallbackOf), ...callbacksOf.map(targetsCallbackOf)]) {
      if (!fn || seen.has(fn)) continue;
      seen.add(fn);
      const n = String(fn.name ?? "");
      const key = n.startsWith("bound ") ? maps.flatMap((m) => Object.keys(m).filter((k) => k.length > 2 && typeof m[k] === "function" && (m[k] as C).name === k && n === `bound ${k}`))[0] : undefined;
      out.push(key ? `fe:${key}` : plain(fn));
    }
    return out;
  };
  /** A semantic object controller's forwarders of a smart link's events to its own (bound, with no name). */
  const forwarders = (soc: C): unknown[] =>
    name(soc) === "sap.ui.comp.navpopover.SemanticObjectController" ? [soc._proxyOnBeforePopoverOpens, soc._proxyOnTargetsObtained, soc._proxyOnNavigate].filter((p) => typeof p === "function") : [];
  /** The semantic object controllers of a control: its own, and those of its parents (a smart table's). */
  const controllersOf = (from: C): C[] => {
    const out: C[] = [];
    for (let p = from, i = 0; p && i < 30; p = p.getParent?.(), i++) {
      let soc: C = null;
      try {
        soc = p.getSemanticObjectController?.() ?? null;
      } catch {
        soc = null;
      }
      if (soc && !out.includes(soc)) out.push(soc);
    }
    return out;
  };
  const controlOf = (el: Element | null): C => {
    for (let e = el; e; e = e.parentElement) if (e.hasAttribute?.("data-sap-ui")) return byId(e.id);
    return null;
  };
  /** An input of type Password, by the control's property or by the element it renders. */
  const isPassword = (c: C): boolean => {
    try {
      if (prop(c, "type") === "Password") return true;
      const d: Element | null = c.getFocusDomRef?.() ?? null;
      if ((d as HTMLInputElement | null)?.type === "password") return true;
      return !!(c.getDomRef?.() as Element | null)?.querySelector?.("input[type='password']");
    } catch {
      return false;
    }
  };
  const language = (): string => {
    try {
      const cfg = sap.ui.getCore().getConfiguration?.();
      return String(cfg?.getLanguage?.() ?? cfg?.getLanguageTag?.() ?? sap.ui.require?.("sap/base/i18n/Localization")?.getLanguage?.() ?? "");
    } catch {
      try {
        return String(sap.ui.require?.("sap/base/i18n/Localization")?.getLanguage?.() ?? "");
      } catch {
        return "";
      }
    }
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
  /** The classes of fields: what set types into, combo picks in, check ticks. */
  const FIELDS = [
    "sap.m.InputBase",
    "sap.m.Select",
    "sap.m.ComboBoxBase",
    "sap.m.CheckBox",
    "sap.m.Switch",
    "sap.m.RadioButton",
    "sap.m.Slider",
    "sap.m.DynamicDateRange",
    "sap.m.Token",
    "sap.m.Tokenizer",
    "sap.ui.comp.smartfield.SmartField",
    "sap.ui.mdc.field.FieldBase",
  ];
  /** The popups that hold a sap.m.Dialog of their own: their class says what the dialog is for. */
  const OUTER_POPUP = /ViewSettingsDialog$|P13nDialog$|\.p13n\.|SelectDialog$|ValueHelpDialog$/;
  /** The tables with settings of UI5's own (columns, sort, filter, group): a smart table (V2), a V4 table. */
  const SETTINGS_TABLES = ["sap.ui.comp.smarttable.SmartTable", "sap.ui.mdc.Table"];
  /** A V2 smart chart: UI5 keeps its settings (dimensions, measures, sort, filter) by the smart table's rule. */
  const SMART_CHART = "sap.ui.comp.smartchart.SmartChart";
  const settingsTable = (x: C): boolean => SETTINGS_TABLES.some((t) => isA(x, t));
  /**
   * The smart chart whose settings dialog hangs on `holder`: UI5 hangs it on a wrapper that stands outside the tree
   * and names the smart chart's inner chart (sap.ui.comp.personalization.ChartWrapper, SAPUI5 1.96 and later).
   */
  const chartOf = (holder: C): C => {
    if (!isA(holder, "sap.ui.comp.personalization.ChartWrapper")) return null;
    for (let p: C = holder.getChartObject?.(), i = 0; p && i < 6; p = p.getParent?.(), i++) if (isA(p, SMART_CHART)) return p;
    return null;
  };
  /** The smart table or V4 table a control is, or the one whose inner table it is. */
  const tableWithSettings = (x: C): C => {
    if (!x) return null;
    if (settingsTable(x)) return x;
    const up: C = (isA(x, "sap.m.ListBase") || isA(x, "sap.ui.table.Table")) && x.getParent?.();
    return up && settingsTable(up) ? up : null;
  };
  /**
   * The table or the smart chart whose settings dialog `dlg` is. UI5's own dialog: a sap.m.p13n.Popup's (1.110 and
   * later), a plain dialog around a control of a p13n class (sap.m.p13n.Container on 1.108,
   * sap.ui.mdc.p13n.panels.Wrapper on 1.96), or a sap.m.P13nDialog (1.71, 1.84). UI5 makes it a dependent of the table
   * (of its inner table), or of a smart chart's wrapper; 1.71 and 1.84 keep it outside the tree, named "<smart table
   * or smart chart>-persoController-P13nDialog". Null for any other dialog: an app's own that hangs on the table, a
   * value help of a field in one of its rows, UI5's dialog on a control that is neither (its OK is judged as any
   * dialog's of its class).
   */
  const settingsOwnerOf = (dlg: C): C => {
    try {
      const up: C = dlg?.getParent?.();
      const popup = isA(up, "sap.m.p13n.Popup");
      const old = isA(dlg, "sap.m.P13nDialog");
      if (!popup && !old && !(dlg?.getContent?.() ?? []).some((x: C) => /\.p13n\./.test(name(x)))) return null;
      const holder: C = popup ? up.getParent?.() : up;
      const owner = tableWithSettings(holder) ?? chartOf(holder);
      if (owner || !old) return owner;
      const id = String(dlg.getId?.() ?? "");
      const OLD = "-persoController-P13nDialog";
      const st: C = id.endsWith(OLD) && id.length > OLD.length ? byId(id.slice(0, -OLD.length)) : null;
      return st && (isA(st, SETTINGS_TABLES[0] as string) || isA(st, SMART_CHART)) ? st : null;
    } catch {
      return null;
    }
  };
  /**
   * Where a smart table, a smart chart or a V4 table keeps its settings (ColumnSettings.keeps; the same rule in
   * ui5Look, for its notes). A smart table or chart: its variant management, else its persistency key (their implicit
   * persistence: SmartTable and SmartChart _persistPersonalisation). A V4 table as sap.m.p13n's Engine decides: the
   * persistence providers and variant managements whose "for" names the table or a parent of it; a global provider
   * saves at once, an automatic one where no variant management is.
   */
  const keepsSettings = (t: C): "view" | "page" | "server" | "unknown" => {
    try {
      if (isA(t, SETTINGS_TABLES[0] as string) || isA(t, SMART_CHART)) {
        const vm = t.getUseVariantManagement?.();
        const key = t.getPersistencyKey?.();
        if (vm === true) return "view";
        return vm === false && (key === "" || key == null) ? "page" : vm === false && typeof key === "string" ? "server" : "unknown";
      }
      const above = new Set<string>();
      for (let p: C = t, i = 0; p && i < 60; p = p.getParent?.(), i++) above.add(String(p.getId?.()));
      const forIt = (x: C) => {
        const f: unknown = x.getFor?.();
        return (Array.isArray(f) ? f : f ? [f] : []).some((id: C) => above.has(String(typeof id === "string" ? id : id?.getId?.())));
      };
      const modes = all.filter((x) => (isA(x, "sap.m.p13n.PersistenceProvider") || isA(x, "sap.ui.mdc.p13n.PersistenceProvider")) && forIt(x)).map((x) => String(x.getMode?.() ?? ""));
      const view = all.some((x) => isA(x, "sap.ui.fl.variants.VariantManagement") && forIt(x));
      if (modes.some((m) => m !== "Transient" && m !== "Auto" && m !== "Global")) return "unknown";
      if (modes.includes("Global") || (modes.includes("Auto") && !view)) return "server";
      return modes.includes("Transient") ? "page" : view ? "view" : "page";
    } catch {
      return "unknown";
    }
  };
  /** What makes the links of a quick view or of a smart link's popover of navigation targets from their addresses. */
  const QUICK_VIEW = /^sap\.m\.QuickView(Card|Page)?$|^sap\.ui\.comp\.navpopover\.(NavigationPopover|NavigationContainer|Panel)$/;
  /** The aggregations of a quick view or a popover of navigation targets that hold what the app makes, not UI5. */
  const APP_CONTENT = /^(additionalContent|extraContent)$/;
  /** What fires when a link of a popover of navigation targets is pressed, beyond the popover: the smart link and its controller. */
  const NAV_OWNER = /^sap\.ui\.comp\.navpopover\.|^sap\.m\.(QuickView|ResponsivePopover|Popover)/;
  /**
   * The row a control is judged as, or null: an item's own selection control ("-selectMulti", "-selectSingle",
   * "-imgDel"), whose press runs the list's selection or delete, and a plain cell (a text, a number, no press of
   * its own) whose click bubbles to its row's tap.
   */
  const rowOf = (c: C): C => {
    try {
      const p: C = c.getParent?.();
      if (isA(p, "sap.m.ListItemBase") && p.getModeControl?.() === c) return p;
      const own = (x: C) => ["press", "tap", "titlePress", "itemPress", "select", "change"].some((ev) => (x?.mEventRegistry?.[ev] ?? []).length > 0);
      const stops = (x: C) => FIELDS.some((t) => isA(x, t)) || isA(x, "sap.m.Button") || isA(x, "sap.m.Link") || own(x);
      if (isA(c, "sap.m.ListItemBase") || isA(c, "sap.ui.table.Row") || isA(c, "sap.m.ListBase") || isA(c, "sap.ui.table.Table") || stops(c)) return null;
      let x: C = p;
      for (let i = 0; x && i < 4; i++, x = x.getParent?.()) {
        if (isA(x, "sap.m.ListItemBase") || isA(x, "sap.ui.table.Row")) return x;
        if (isA(x, "sap.m.ListBase") || isA(x, "sap.ui.table.Table") || stops(x)) return null;
      }
    } catch {
      /* no row */
    }
    return null;
  };
  /**
   * The name of a control with no text, as the view gives it (ui5Look's labelFor): the label that points at it or at
   * its wrapper (a smart field's), its form element's label, its aria label; a list entry's first line on screen.
   * "" when none.
   */
  const shownName = (c: C): string => {
    try {
      const chain: string[] = [];
      for (let p = c, i = 0; p && i < 4; p = p.getParent?.(), i++) chain.push(String(p.getId?.() ?? ""));
      let best = "";
      let at = chain.length;
      for (const x of all) {
        let l = "";
        let k = -1;
        if (isA(x, "sap.m.Label") || isA(x, "sap.ui.comp.smartfield.SmartLabel")) {
          k = chain.indexOf(String(x.getLabelFor?.() ?? ""));
          if (k >= 0) l = text(x.getText?.());
        } else if (isA(x, "sap.ui.layout.form.FormElement") || isA(x, "sap.ui.comp.smartform.GroupElement")) {
          const fields: C[] = x.getFields?.() ?? x.getElements?.() ?? [];
          k = Math.min(...fields.map((y) => chain.indexOf(String(y?.getId?.() ?? ""))).filter((n) => n >= 0), chain.length);
          if (k < chain.length) l = text(x.getLabelText?.() ?? x.getLabelControl?.()?.getText?.() ?? "");
        }
        if (l && k >= 0 && k < at) {
          best = l;
          at = k;
        }
      }
      if (best) return best.replace(/:$/, "");
      const aria: unknown = c.getAriaLabelledBy?.();
      const ids: string[] = Array.isArray(aria) ? aria : typeof aria === "string" ? aria.split(/\s+/).filter(Boolean) : [];
      const t = text(ids.map((id) => byId(id)?.getText?.() ?? "").join(" "));
      if (t) return t;
      if (isA(c, "sap.m.ListItemBase") && !isPassword(c)) {
        const line = String((c.getDomRef?.() as HTMLElement | null)?.innerText ?? "")
          .split("\n")
          .map(text)
          .find(Boolean);
        if (line) return line.length > 60 ? `${line.slice(0, 57)}...` : line;
      }
    } catch {
      /* no name */
    }
    return "";
  };
  const factsOf = (c: C): ControlFacts => {
    const row = rowOf(c);
    if (row) {
      const f = factsOf(row);
      // An item's delete button runs its list's delete.
      if (isA(c, "sap.m.Button")) {
        const del: string[] = (row.getParent?.()?.mEventRegistry?.delete ?? []).map((h: C) => {
          const n = String(h?.fFunction?.name ?? "").replace(/^bound /, "");
          return n && n !== "anonymous" ? n : "(anonymous)";
        });
        if (del.length) f.handlers = [...(f.handlers ?? []), ...del];
      }
      return f;
    }
    const f: ControlFacts = {
      type: name(c),
      id: c.getId(),
      text: text(prop(c, "text") ?? prop(c, "title") ?? prop(c, "header") ?? "") || text(c.getTooltip_AsString?.()),
    };
    if (!f.text) {
      const l = shownName(c);
      if (l) f.label = l;
    }
    const icon = prop(c, "icon");
    if (icon) f.icon = String(icon).replace("sap-icon://", "");
    if (isA(c, "sap.m.Button")) f.buttonType = String(prop(c, "type") ?? "");
    if (isA(c, "sap.m.SearchField")) f.search = true;
    // A token's delete icon: its token, the token's tokenizer, and a field around that (not a token or a tokenizer).
    if (isA(c, "sap.ui.core.Icon") && isA(c.getParent?.(), "sap.m.Token")) {
      let x: C = c.getParent().getParent?.();
      if (isA(x, "sap.m.Tokenizer")) x = x.getParent?.();
      for (let i = 0; x && i < 3 && !f.tokenOfField; i++, x = x.getParent?.()) {
        if (isA(x, "sap.m.Token") || isA(x, "sap.m.Tokenizer")) break;
        if (FIELDS.some((t) => isA(x, t))) f.tokenOfField = true;
      }
    }
    // A field by what it inherits from, not by how its class is named ("z.app.ApproveSelect" may be a button).
    if (FIELDS.some((t) => isA(c, t))) f.field = true;
    // A menu button, or a button it renders: in Regular mode a press only opens the menu. In Split mode the main
    // part runs the menu button's default action, and only the arrow (of the split button it renders) opens the menu.
    const up: C = c.getParent?.() ?? null;
    const menuButton: C = isA(c, "sap.m.MenuButton") ? c : !isA(c, "sap.m.Button") ? null : isA(up, "sap.m.MenuButton") ? up : isA(up, "sap.m.SplitButton") && isA(up.getParent?.(), "sap.m.MenuButton") ? up.getParent() : null;
    const split = !!menuButton && prop(menuButton, "buttonMode") === "Split";
    if (menuButton) f.menuOnly = !split || (c !== menuButton && c === up?._getArrowButton?.());
    // A link's address; a tile's target (GenericTile url, the launchpad's targetURL), read for a function code in it.
    const href = prop(c, "href") || prop(c, "url") || prop(c, "targetURL");
    if (href && href !== "#") f.href = String(href);
    if (prop(c, "enabled") === false) f.enabled = false;
    // The popup around the dialog (a SelectDialog around its sap.m.Dialog): choosing an entry of it runs its confirm.
    let popup: C = null;
    /** The dialog or popover the control sits in. */
    let around: C = null;
    for (let p = c, i = 0; p && i < 60; p = p.getParent?.(), i++) {
      const t = name(p);
      if (p.sParentAggregationName === "footer" || /::FooterBar\b/.test(p.getId?.() ?? "")) f.inFooter = true;
      if (/FilterBar|FilterField|FilterItem|FilterGroupItem/.test(t)) f.inFilterBar = true;
      if (/ValueHelp|valuehelp/.test(t) || /valueHelpDialog|ValueHelpDialog|::FieldValueHelp|-valueHelp/.test(p.getId?.() ?? "")) f.inValueHelp = true;
      if (!f.dialog && (isA(p, "sap.m.Dialog") || isA(p, "sap.m.Popover") || isA(p, "sap.m.ActionSheet") || /Menu$/.test(t))) {
        const d: HTMLElement | null = p.getDomRef?.() ?? null;
        around = p;
        // Its start and its end: a question that follows a long list ends with its "?" just before the buttons.
        const all = text(d?.innerText ?? "");
        f.dialog = {
          type: d?.classList.contains("sapMMessageBox") ? "sap.m.MessageBox" : t,
          title: text(p.getTitle?.() ?? ""),
          text: all.length > 400 ? `${all.slice(0, 250)} … ${all.slice(-150)}` : all,
        };
        // A question the cut leaves out still asks (risk.ts QUESTION, in any script; QUESTION_SEMICOLON, the Greek ";").
        if (all.length > 400 && /\?(?=[\s"'”’»)\]?!\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]|$)|[？¿؟՞፧‽⸮\u037e⁇⁈⁉﹖]/u.test(all)) f.dialog.asks = true;
        else if (all.length > 400 && /;(?=[\s"'”’»)\]]|$)/u.test(all)) f.dialog.semicolon = true;
        const STATE_ICON: Record<string, string> = { Error: "error", Warning: "alert", Success: "sys-enter-2", Information: "information" };
        const icon = (typeof p.getIcon === "function" ? String(p.getIcon() ?? "").replace("sap-icon://", "") : "") || (STATE_ICON[String(prop(p, "state") ?? "")] ?? "");
        if (icon) f.dialog.icon = icon;
        // Its buttons, by their texts: how many it offers, and which words of its text are their labels.
        let btns: C[] = [];
        try {
          // A dialog's buttons hold its begin and end buttons too (UI5 1.x): each once.
          const own: C[] = p.getButtons?.() ?? [];
          btns = [...new Set(own.length ? own : [p.getBeginButton?.(), p.getEndButton?.()])].filter(Boolean);
          if (!btns.length) btns = Array.from(d?.querySelectorAll("footer .sapMBtn, .sapMDialogFooter .sapMBtn") ?? []).map((e) => byId((e as Element).id)).filter(Boolean);
        } catch {
          btns = [];
        }
        if (btns.length) f.dialog.buttons = btns.map((b) => text(prop(b, "text") ?? "") || text(b.getTooltip_AsString?.()));
        // A popover's buttons in its content (the draft's Discard; an app's own question): how many.
        else if (d && isA(p, "sap.m.Popover")) f.dialog.buttonCount = d.querySelectorAll(".sapMPopoverCont .sapMBtn").length;
        // The control a popover was opened by (the footer's Cancel, for the question "Discard all changes?").
        let by: C = null;
        try {
          by = p._oOpenBy ?? p.getAggregation?.("_popup")?._oOpenBy ?? null;
        } catch {
          /* optional */
        }
        const byId_: string = by?.getId?.() ?? by?.id ?? "";
        if (byId_) f.dialog.openedBy = String(byId_);
        // A ViewSettingsDialog keeps its sap.m.Dialog ("<id>-dialog") outside its own tree: known by that id.
        const outer: C = /-dialog$/.test(p.getId?.() ?? "") ? byId(String(p.getId()).replace(/-dialog$/, "")) : null;
        if (outer && OUTER_POPUP.test(name(outer))) {
          f.dialog.kind = name(outer);
          popup = outer;
        }
      } else if (f.dialog && !f.dialog.kind && OUTER_POPUP.test(t)) {
        f.dialog.kind = t;
        popup = p;
      }
    }
    // The settings dialog of a table or of a smart chart, UI5's own: whose it is says what its OK does.
    const owner = f.dialog && isA(around, "sap.m.Dialog") ? settingsOwnerOf(around) : null;
    if (f.dialog && owner) {
      // SAPUI5 1.96 and 1.108 draw these settings in a plain sap.m.Dialog around a control of a p13n class (no popup
      // of a p13n class around it): known by that control, so its OK is judged as a settings dialog's. Only where the
      // dialog is a table's or a smart chart's: the same dialog on any other control stays a dialog not known to be
      // safe (review of #344: a smart chart's, which saves at once, ran by its container alone).
      try {
        const held: C = (around.getContent?.() ?? []).find((x: C) => /\.p13n\./.test(name(x)));
        if (held && !f.dialog.kind) f.dialog.kind = name(held);
      } catch {
        /* no content */
      }
      // One that keeps its settings on the server (or does not say where): its OK saves them at once.
      if (/^(server|unknown)$/.test(keepsSettings(owner))) f.dialog.savesSettings = true;
    }
    const names: string[] = [];
    const read = (x: C, events: string[]) => {
      for (const ev of events)
        for (const h of x?.mEventRegistry?.[ev] ?? []) {
          // A handler with no name (".onPay($event)" in XML, an arrow function) is one: it is not known to only move.
          // A smart link's own press, which opens its popover of apps, has none in a production build: it is known by
          // what it is, SmartLink.prototype._onLinkPressed, on a smart link of UI5's class only, whatever its name: a
          // marker no function's name gives (an app's "_onLinkPressed" keeps its name; a name with ":" is no one's).
          const n = String(h?.fFunction?.name ?? "").replace(/^bound /, "");
          names.push(ev === "press" && smartLinkPress(x, h?.fFunction) ? SMART_LINK_PRESS : n && n !== "anonymous" && !n.includes(":") ? n : "(anonymous)");
        }
    };
    try {
      read(c, ["press", "tap", "itemPress", "defaultAction", "titlePress"]);
      // The main part of a split menu button runs the menu button's default action.
      if (split && f.menuOnly === false && c !== menuButton) read(menuButton, ["defaultAction"]);
      // A press on a row, or on the table itself, runs what the list or table listens to: an item's press fires the
      // list's itemPress and selectionChange (its own were read above), a row's the table's cellClick and
      // rowSelectionChange. A click on a grid row presses its row action's first visible Navigation item, the one
      // the click below presses; its Delete or Custom items are not pressed.
      const lists = (x: C) => isA(x, "sap.m.ListBase") || isA(x, "sap.ui.table.Table");
      const isRow = isA(c, "sap.ui.table.Row");
      let owner: C = lists(c) ? c : isA(c, "sap.m.ListItemBase") || isRow ? (c.getParent?.() ?? null) : null;
      for (let i = 0; owner && i < 3 && !lists(owner); i++) owner = owner.getParent?.() ?? null;
      if (isA(owner, "sap.m.ListBase")) read(owner, [...(owner === c ? [] : ["itemPress"]), "selectionChange", "select"]);
      // An entry of a SelectDialog: choosing it confirms the dialog ("onAssignProcessor" of a dialog titled "Select").
      if (f.dialog && (isA(c, "sap.m.ListItemBase") || isRow) && /SelectDialog$/.test(name(popup))) {
        const own = names.splice(0);
        read(popup, ["confirm"]);
        if (names.length) f.dialog.confirms = names.splice(0);
        names.push(...own);
      }
      // Its buttons too: the confirm button ("Select" of a multi-select one) runs the same confirm. Named even when
      // there is none, so that "not read" stays apart from "no handler".
      if (f.dialog && isA(c, "sap.m.Button") && /SelectDialog$/.test(name(popup))) {
        const own = names.splice(0);
        read(popup, ["confirm"]);
        f.dialog.confirms = names.splice(0);
        names.push(...own);
      }
      if (isA(owner, "sap.ui.table.Table")) {
        read(owner, ["cellClick", "rowSelectionChange"]);
        if (isRow) {
          const ra: C = c.getAggregation?.("_rowAction") ?? c.getRowAction?.() ?? owner.getRowActionTemplate?.();
          const nav = (ra?.getItems?.() ?? []).find((i: C) => i.getVisible?.() !== false && i.getType?.() === "Navigation");
          if (nav) read(nav, ["press"]);
        }
      }
    } catch {
      /* handlers are optional */
    }
    if (names.length) f.handlers = names.splice(0);
    // A link UI5 made in a quick view or a smart link's popover: what the page listens to there when a link is pressed,
    // on the container, the popover around it and its parents, what opened that (the smart link) and its parents, and
    // the smart link's controller. A link the app put there (extraContent, additionalContent) is not UI5's: no quickView.
    // A beforeNavigationCallback runs app code before the navigation: by its name (SAP Fiori elements' is bound to its
    // template, "bound onBeforeSemanticObjectLinkNavigationCallback"), once however many controls hold it; one with no
    // name counts as such. A controller's forwarders of the smart link's events are not counted: its own handlers are.
    // A sap.m.QuickView's own navigate is not read: it fires for its page links, which have no address.
    if (isA(c, "sap.m.Link")) {
      try {
        let box: C = null;
        let own = true;
        for (let p = c, i = 0; p && i < 30 && !box; i++) {
          if (APP_CONTENT.test(String(p.sParentAggregationName ?? ""))) own = false;
          p = p.getParent?.();
          if (p && QUICK_VIEW.test(name(p))) box = p;
        }
        if (box && own) {
          const on: C[] = [];
          const near = new Set<C>();
          const climb = (from: C, close: boolean) => {
            for (let p = from, i = 0; p && i < 30; p = p.getParent?.(), i++) {
              if (!on.includes(p)) on.push(p);
              if (close) near.add(p);
              if (isA(p, "sap.m.Popover")) close = false;
            }
          };
          climb(box, true);
          for (const p of [...on]) {
            if (!isA(p, "sap.m.Popover")) continue;
            const by: C = p._oOpenBy ?? null;
            const opener: C = by?.getId ? by : by?.id ? byId(String(by.id)) : null;
            for (let q = opener, j = 0; q && j < 3; q = q.getParent?.(), j++) near.add(q);
            climb(opener, false);
          }
          const controllers: C[] = [];
          for (const x of on) {
            let soc: C = null;
            try {
              soc = x.getSemanticObjectController?.() ?? null;
            } catch {
              soc = null;
            }
            if (soc && !controllers.includes(soc)) controllers.push(soc);
          }
          const heard = navNames(
            [...on.filter((x) => near.has(x) || NAV_OWNER.test(name(x))).map((x): [C, string[]] => [x, ["navigate", "innerNavigate", "linkPress"]]), ...controllers.map((soc): [C, string[]] => [soc, ["navigate", "innerNavigate"]])],
            [...on.filter((x) => /navpopover\.SmartLink$/.test(name(x))), ...controllers],
            new Set<unknown>(controllers.flatMap(forwarders)),
          );
          f.quickView = { type: name(box), ...(heard.length ? { handlers: heard } : {}) };
        }
      } catch {
        /* handlers are optional: none read, the link has no quickView */
      }
    }
    // A smart link of UI5's class: what its press runs besides its own handler, which opens its popover of apps. The
    // popover's events (beforePopoverOpens, navigationTargetsObtained; innerNavigate, and a semantic object
    // controller's navigate, should it navigate), the navigationTargetsObtainedCallback UI5 runs as it opens, and the
    // beforeNavigationCallback asked before a navigation straight to its one app, as for a link of the popover above.
    // Whether a SmartLinkFieldInfo opens it decides whether that
    // navigation can be held (driver: ui5HoldDirect).
    if (name(c) === SMART_LINK) {
      try {
        const controllers = controllersOf(c);
        const heard = navNames(
          [[c, ["beforePopoverOpens", "navigationTargetsObtained", "innerNavigate"]], ...controllers.map((soc): [C, string[]] => [soc, ["beforePopoverOpens", "navigationTargetsObtained", "navigate"]])],
          [c, ...controllers],
          new Set<unknown>(controllers.flatMap(forwarders)),
        );
        let info: C = null;
        try {
          info = c.getFieldInfo?.() ?? null;
        } catch {
          info = null;
        }
        const so = text(c.getSemanticObject?.() ?? "");
        f.smartLink = { ...(so ? { semanticObject: so } : {}), popover: name(info) === "sap.ui.comp.navpopover.SmartLinkFieldInfo", ...(heard.length ? { handlers: heard } : {}) };
      } catch {
        /* not read: the smart link has no smartLink facts, and is judged as any control */
      }
    }
    // What a field runs: an input's submit on Enter ("onPostGoodsReceipt" of a scan field), a search field's search,
    // and change or select as the value is left, picked or ticked (a multi-select dropdown's selectionFinish too: combo
    // and set fire it).
    for (const [key, events] of [
      ["enterHandlers", ["submit"]],
      ["searchHandlers", ["search"]],
      ["changeHandlers", ["change", "select", "selectionChange", "selectionFinish"]],
    ] as const) {
      try {
        read(c, [...events]);
        // Choosing a radio button fires select on its group and on every button of the group: the one chosen, the one
        // it deselects (UI5 _deselectOthersInGroup), and the one an arrow, Home or End chooses next (SAP-193). Buttons
        // share a group by their RadioButtonGroup or by groupName (UI5 sets a group's buttons' groupName to its id).
        if (key === "changeHandlers" && isA(c, "sap.m.RadioButton")) {
          const parent = c.getParent?.();
          const inGroup = isA(parent, "sap.m.RadioButtonGroup");
          if (inGroup) read(parent, ["select"]);
          const g = prop(c, "groupName");
          for (const x of all)
            if (x !== c && isA(x, "sap.m.RadioButton") && ((inGroup && x.getParent?.() === parent) || (g !== undefined && prop(x, "groupName") === g))) read(x, ["select"]);
        }
      } catch {
        /* handlers are optional */
      }
      if (names.length) f[key] = names.splice(0);
    }
    // A node of a tree, or a control in one (as "tree" finds the node it opens): what its tree runs as a node is
    // opened or closed.
    let node = treeNode(c);
    for (let x: C = c, i = 0; !node && x && i < 6; i++) node = treeNode((x = x.getParent?.()));
    if (node) {
      f.node = true;
      try {
        read(node.tree, ["toggleOpenState"]);
      } catch {
        /* handlers are optional */
      }
      if (names.length) f.toggleHandlers = names.splice(0);
    }
    if (isPassword(c)) f.password = true;
    return f;
  };
  /** The button Enter would most likely press in the open dialog. */
  const dialogDefault = (): ControlFacts | undefined => {
    let dialogs: C[] = [];
    try {
      dialogs = sap.ui.require?.("sap/m/InstanceManager")?.getOpenDialogs?.() ?? [];
    } catch {
      /* fall through */
    }
    if (!dialogs.length) dialogs = all.filter((c) => isA(c, "sap.m.Dialog") && c.isOpen?.());
    const d = dialogs[dialogs.length - 1];
    if (!d) return undefined;
    const own: C[] = d.getButtons?.() ?? [];
    let buttons: C[] = [...new Set(own.length ? own : [d.getBeginButton?.(), d.getEndButton?.()])].filter(Boolean);
    // A dialog with a footer toolbar of its own keeps its buttons there.
    if (!buttons.length) {
      const dom: Element | null = d.getDomRef?.() ?? null;
      buttons = Array.from(dom?.querySelectorAll("footer .sapMBtn, .sapMDialogFooter .sapMBtn") ?? [])
        .map((e) => byId(e.id))
        .filter(Boolean);
    }
    const b = buttons.find((x) => prop(x, "type") === "Emphasized") ?? buttons[0];
    return b ? factsOf(b) : undefined;
  };

  const h = String(a.handle ?? "")
    .replace(/^#/, "")
    .replace(/^id=/, "");
  // Marks set inside the shell bar's shadow tree are not found by the document's own query.
  const shellBars = (): Element[] =>
    all
      .filter((x) => /webcomponents.*\.ShellBar$/.test(name(x)))
      .map((x) => x.getDomRef?.() as Element | null)
      .filter((d): d is Element => !!(d as C)?.shadowRoot);
  // A button the launchpad's shell bar draws inside itself (search, notifications): "shellbar:<name>" in the view.
  if (h.startsWith("shellbar:")) {
    const want = h.slice("shellbar:".length);
    let hit: Element | null = null;
    for (const bar of shellBars())
      for (const b of Array.from((bar as C).shadowRoot.querySelectorAll("[data-ui5-stable].ui5-shellbar-button")) as Element[]) {
        const stable = b.getAttribute("data-ui5-stable") ?? "";
        const tip = text(b.getAttribute("tooltip") ?? b.getAttribute("accessible-name") ?? b.getAttribute("title") ?? "");
        if (!hit && b.getBoundingClientRect().width > 0 && (stable === want || (/-stable-dom-ref$/.test(stable) && tip.toLowerCase().replace(/[^a-z0-9]+/g, "-") === want))) hit = b;
      }
    if (!hit) return { status: "NOTFOUND", note: h };
    const found: Element = hit;
    const tip = text(found.getAttribute("tooltip") ?? found.getAttribute("accessible-name") ?? found.getAttribute("title") ?? "");
    if (a.op === "facts") {
      const lang = language();
      return { status: "FACTS", note: "", facts: { type: "sap.ushell.ShellBarButton", id: h, text: tip }, ...(lang ? { language: lang } : {}) };
    }
    if (a.op !== "click") return { status: "NOTFIT", note: `${h} is a button of the launchpad's shell bar: press it` };
    for (const old of Array.from(document.querySelectorAll(`[${ATTR}]`))) old.removeAttribute(ATTR);
    for (const bar of shellBars()) for (const old of Array.from((bar as C).shadowRoot.querySelectorAll(`[${ATTR}]`)) as Element[]) old.removeAttribute(ATTR);
    found.setAttribute(ATTR, "1");
    // The driver's own clean-up does not reach into the shell bar: the mark goes by itself.
    setTimeout(() => found.removeAttribute(ATTR), 10_000);
    return { status: "TARGET", note: `shell bar button "${tip}"` };
  }
  const shownNow = (x: C) => {
    try {
      return x?.getDomRef?.()?.getBoundingClientRect?.().width > 0;
    } catch {
      return false;
    }
  };
  // ---- ids: this block is the same in ui5Look, ui5Control and ui5RowOf (test/fiori/short-ids.test.ts holds them equal)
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
  const ids = idsOf(all, shownNow);

  // ---- a control that does not show: why, and the call that works instead (SAP-220). Before, a click waited 8 s for
  // it and said "hidden or not ready ... act on a control it holds", which named no call that works.
  /** Drawn where the user sees it: a size, not hidden, not pushed out of the window sideways (a page slid away). */
  const onShow = (el: Element | null | undefined): boolean => {
    if (!el) return false;
    try {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && (el as C).checkVisibility?.() !== false;
    } catch {
      return false;
    }
  };
  /** The action that takes `op` (press for a click), as an answer writes it. */
  const verbOf = (op: string): string => ({ click: "press", fill: "set" })[op] ?? op;
  /**
   * The control of the page on show with the name of `x`'s id (the same type, a tail of the same id): the one the
   * agent meant, when an id read before a navigation named the kept page's (field test 090f: the list's Settings on
   * the item's page).
   */
  const twinOf = (x: C, op: string): string => {
    const id = String(x.getId());
    for (let i = 1; i < id.length; i++) {
      if (!/[-:.]/.test(id.charAt(i - 1))) continue;
      const t = id.slice(i);
      if (t.length < 4 || /^[-:.]/.test(t) || /^\d+$/.test(t)) continue;
      const hit = ids.find(t).one;
      if (!hit || hit === x || name(hit) !== name(x) || !onShow(hit.getDomRef?.()) || ids.keptPage(hit)) continue;
      const handle = ids.handle(hit);
      return `${name(hit).split(".").pop()} #${handle}: {"do":"${verbOf(op)}","id":${JSON.stringify(handle)}${op === "fill" ? ',"value":"..."' : ""}}`;
    }
    return "";
  };
  /**
   * A control that does not show because its page is kept behind the page on show: another app the launchpad keeps
   * (ids.appOf), or a page of a NavContainer that is not its current one. The answer, with Back when Back shows that
   * page and the page on show's control of the same name; "" when it is on the page on show. Nothing is tried on such a
   * control: the click waited for a page that does not come.
   */
  const keptWhy = (x: C, op: string): string => {
    if (onShow(x.getDomRef?.())) return "";
    const app = ids.appOf(x);
    const showing = ids.showing;
    if (app && showing && app !== showing) {
      // The app's own top control (its root view) does not show either: the app is the one kept, not a part of it.
      let top: C = x;
      for (let p = x.getParent?.(), i = 0; p && i < 80; p = p.getParent?.(), i++) if (typeof p.getDomRef === "function") top = p;
      if (!onShow(top.getDomRef?.())) return `it belongs to #${app}, an app the launchpad keeps in the background; this tab shows #${showing}, whose ids are in sap_look`;
    }
    const page = ids.keptPage(x);
    if (!page) return "";
    let back = false;
    try {
      back = page.getParent?.()?.getPreviousPage?.() === page;
    } catch {
      back = false;
    }
    const twin = twinOf(x, op);
    return `it is on a page the app keeps behind the one on show${back ? ': {"do":"key","key":"Back"} shows that page again (then send this step)' : ""}; ${twin ? `this page has ${twin}` : "this page's own ids are in sap_look"}`;
  };
  /**
   * A control in the header of a dynamic page (a list report's filter bar and its Go) that is collapsed, as a scroll
   * of the page collapses it (field tests rel083, rel084: both next calls were [press expandBtn, the step]). The call
   * that opens it, by the header's expand button; "" when it is not that.
   */
  const headerWhy = (x: C): string => {
    for (let p = x.getParent?.(), i = 0; p && i < 40; p = p.getParent?.(), i++) {
      if (!isA(p, "sap.f.DynamicPageHeader")) continue;
      const page = p.getParent?.();
      if (!isA(page, "sap.f.DynamicPage") || page.getHeaderExpanded?.() !== false) return "";
      const inPage = (y: C) => {
        for (let q = y, j = 0; q && j < 20; q = q.getParent?.(), j++) if (q === page) return true;
        return false;
      };
      const open = all.find((b) => isA(b, "sap.m.Button") && /-expandBtn$/.test(String(b.getId?.() ?? "")) && onShow(b.getDomRef?.()) && inPage(b));
      return open ? `the page's header is collapsed: {"do":"press","id":${JSON.stringify(ids.handle(open))}} opens it (then send this step, in the same call)` : "";
    }
    return "";
  };
  /** Does the control hold other controls (a look at it lists them)? */
  const holdsControls = (x: C): boolean => {
    try {
      const aggs = x.getMetadata?.().getAllAggregations?.() ?? {};
      for (const n of Object.keys(aggs)) {
        if (/^(tooltip|customData|layoutData|dependents|dragDropConfig)$/.test(n)) continue;
        const v = x.getAggregation?.(n);
        if ((Array.isArray(v) ? v : v ? [v] : []).some((y: C) => isA(y, "sap.ui.core.Control"))) return true;
      }
      for (const k of [x.getContent?.(), x.getItems?.(), x.getPages?.()]) if (Array.isArray(k) && k.length) return true;
    } catch {
      /* a control that cannot say */
    }
    return false;
  };
  /** The object page layout a control sits in. */
  const layoutOf = (x: C): C => {
    let p: C = x;
    for (let i = 0; p && i < 12 && !isA(p, "sap.uxap.ObjectPageLayout"); i++) p = p.getParent?.();
    return p && isA(p, "sap.uxap.ObjectPageLayout") ? p : null;
  };
  /** The section an anchor-bar entry (a section's tab, also one behind "+6") stands for, or null. */
  const sectionOfAnchor = (x: C): C => {
    if (!x || !(isA(x, "sap.m.IconTabFilter") || isA(x, "sap.m.Button") || isA(x, "sap.m.MenuButton"))) return null;
    const key = x.getKey?.() ?? x.data?.("sectionId") ?? "";
    const sec = key ? byId(String(key)) : null;
    return sec && isA(sec, "sap.uxap.ObjectPageSectionBase") ? sec : null;
  };
  /** An object-page section by its title as the SECTIONS line names it (on a page on screen first). */
  const sectionByTitle = (title: string): C => {
    const want = norm(title).replace(/\s*\(selected\)$/, "");
    if (!want) return null;
    const secs = all.filter((x) => isA(x, "sap.uxap.ObjectPageSection") && x.getVisible?.() !== false);
    const named = secs.filter((x) => {
      if (norm(x.getTitle?.()) === want) return true;
      // A section's tab can show another title (its only subsection's).
      const bar = layoutOf(x)?.getAggregation?.("_anchorBar");
      const entry = (bar?.getItems?.() ?? []).find((e: C) => (e.getKey?.() ?? "") === x.getId());
      return !!entry && norm(entry.getText?.()) === want;
    });
    return named.find((x) => shownNow(layoutOf(x))) ?? named[0] ?? null;
  };
  /** An object's path without its draft keys: the same row in display and in edit mode. */
  const objectPath = (p: unknown) =>
    String(p ?? "")
      .replace(/,?\s*(?:DraftUUID=(?:guid)?'[^']*'|DraftUUID=[0-9a-f-]{36}|IsActiveEntity=(?:true|false))/gi, "")
      .replace(/\(\s*,/g, "(");
  const redrawnRow = (handle: string): C => {
    const rows = (window as C).__sapMcpRows as Record<string, [string, string]> | undefined;
    if (!rows) return null;
    const t = handle.replace(/^:+/, "");
    if (t.length < 4) return null;
    const keys = Object.keys(rows).filter((id) => id === t || (id.length > t.length && id.endsWith(t) && /[-:.]/.test(id.charAt(id.length - t.length - 1))));
    const seen = new Set(keys.map((k) => (rows[k] ?? []).join("|")));
    const first = keys[0] ? rows[keys[0]] : undefined;
    if (seen.size !== 1 || !first?.[1]) return null;
    const list = byId(first[0]);
    const items: C[] = list?.getItems?.() ?? [];
    const model = list?.getBindingInfo?.("items")?.model;
    const now = items.filter((x) => objectPath(x.getBindingContext?.(model)?.getPath?.()) === first[1]);
    return now.length === 1 ? now[0] : null;
  };
  const EDITABLE = ["sap.m.InputBase", "sap.m.ComboBoxBase", "sap.m.Select", "sap.m.CheckBox", "sap.m.Switch", "sap.m.DynamicDateRange", "sap.m.RadioButtonGroup"];
  const isWrapper = (x: C) => isA(x, "sap.ui.comp.smartfield.SmartField") || isA(x, "sap.ui.mdc.field.FieldBase") || /\.(macros\.Field|FieldWrapper)$/.test(name(x));
  /** The field a wrapper draws for input now, shown and not read-only; null in display mode. */
  const inputOf = (x: C, depth = 0): C => {
    if (!isWrapper(x) || depth > 2) return null;
    const inner: C[] = [];
    for (const get of ["getInnerControls", "getContent", "getContentEdit"]) {
      try {
        const v = x[get]?.();
        inner.push(...(Array.isArray(v) ? v : v ? [v] : []));
      } catch {
        /* not this wrapper's */
      }
    }
    try {
      const v = x.getAggregation?.("_content");
      inner.push(...(Array.isArray(v) ? v : v ? [v] : []));
    } catch {
      /* no inner content */
    }
    for (const k of inner) {
      if (!k || k === x) continue;
      const deeper = inputOf(k, depth + 1);
      if (deeper) return deeper;
      if (EDITABLE.some((t) => isA(k, t)) && prop(k, "editable") !== false && prop(k, "enabled") !== false) return k;
    }
    return null;
  };
  /**
   * Said when a field is read-only because the page is shown for display: its Edit button is on screen. Bench
   * 2026-12-07: every object-page edit spent a turn after Edit only to read the ids of the fields it opened.
   */
  const displayHint = (): string => {
    const edit = all.find((x) => /::StandardAction::Edit$|(?:--|::)edit$/i.test(String(x.getId?.() ?? "")) && isA(x, "sap.m.Button") && x.getVisible?.() !== false && x.getDomRef?.()?.getBoundingClientRect?.().width > 0);
    if (!edit) return "";
    const id = String(edit.getId()).split(/--|::/).pop() ?? "edit";
    return `: the page is in display mode. Press Edit first ({"do":"press","id":"${id}"}); this same id then takes the value, also later in the same call`;
  };
  /**
   * The filters of the filter bars on screen whose label is `label`, in any case and spacing: the fields they draw. A
   * smart filter bar's filters not in the bar too (only in "Adapt Filters"): a set puts the one it names there (M5
   * field test: 14 reads of a bar in 11 of 34 Fiori runs, only for the id of such a filter). A bar not on screen is
   * left out: the list report Fiori elements keeps behind its object page has filters of the labels of the object
   * page's fields (review of #325), as the view's FILTERS line counts only bars on screen.
   */
  const filtersLabelled = (label: string): C[] => {
    const want = norm(label);
    const out: C[] = [];
    if (!want) return out;
    for (const fb of all) {
      if (!isA(fb, "sap.ui.comp.filterbar.FilterBar") || !shownNow(fb)) continue;
      try {
        for (const it of (fb.getAllFilterItems?.(false) ?? []) as C[]) {
          if (it.getVisible?.() === false) continue;
          const ctl: C = it.getControl?.();
          if (ctl && norm(it.getLabel?.() ?? it.getName?.() ?? "") === want && !out.includes(ctl)) out.push(ctl);
        }
      } catch {
        /* a bar that cannot say */
      }
    }
    // A V4 filter bar's filters are fields of their own, each with its label.
    for (const x of all) {
      try {
        if (!isA(x, "sap.ui.mdc.FilterField") || out.includes(x) || norm(x.getLabel?.() ?? "") !== want) continue;
        for (let p = x.getParent?.(), i = 0; p && i < 8; p = p.getParent?.(), i++)
          if (isA(p, "sap.ui.mdc.FilterBar")) {
            if (shownNow(p)) out.push(x);
            break;
          }
      } catch {
        /* not a filter */
      }
    }
    return out;
  };
  /** ControlResult.foreign: is the focus on no control? `c`: the control it is in. */
  const foreignFocus = (c: C): "all" | "press" | undefined => {
    let e: Element | null = document.activeElement;
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
    // A frame in this one is asked for itself.
    if (e && /^i?frame$/i.test(e.tagName)) return undefined;
    if (!all.some((x) => !!x?.getDomRef?.()) && !document.querySelector("[data-sap-ui]")) return "all";
    if (!e || e === document.body || e === document.documentElement) return undefined;
    // Controls that only hold others draw no button or field of their own.
    if (c && !/^sap\.(ui\.core\.(HTML|ComponentContainer|mvc\.\w+)|ui\.layout\.\w+|m\.(Page|App|Shell|NavContainer|SplitApp|SplitContainer|ScrollContainer|FlexBox|HBox|VBox))$/.test(name(c))) return undefined;
    const pressed =
      /^(BUTTON|A|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(e.tagName) ||
      e.tagName.includes("-") ||
      (e as HTMLElement).isContentEditable ||
      /^(button|link|menuitem\w*|tab|checkbox|radio|switch|option|combobox|textbox|searchbox|spinbutton|slider|treeitem|row|gridcell)$/.test((e.getAttribute("role") ?? "").trim());
    return pressed ? "press" : undefined;
  };
  let c: C = null;
  let several: C[] = [];
  // The focus in a frame of this page (the app in an iframe of the launchpad) is that frame's: nothing here has it.
  if (!h) c = /^i?frame$/i.test(document.activeElement?.tagName ?? "") ? null : controlOf(document.activeElement);
  else {
    // The id, or a handle that names one control (idsOf: ui5Look's and ui5RowOf's rule too), so the control judged is
    // the control acted on. A handle several controls answer to names none of them, but a row and its cells name the row ("__clone19").
    const found = ids.find(h);
    c = found.one ?? null;
    several = found.several ?? [];
    // No control has that id: a filter of a filter bar by its label, when one alone has it (several: refused, with
    // the id of each). The facts give its whole id, which the act then goes to.
    if (!c && !several.length) {
      const labelled = filtersLabelled(h);
      if (labelled.length === 1) c = labelled[0];
      else if (labelled.length > 1) several = labelled;
    }
    if (!c && (a.op === "facts" || a.op === "select" || a.op === "click")) c = sectionByTitle(h);
    // A row the view showed that the page has drawn again (a table bound anew after Edit gives its rows new ids,
    // "__clone904" then "__clone1375"): the row of the same table that shows the same object, if there is one alone.
    if (!c && !several.length) c = redrawnRow(h);
    // A field's wrapper (a smart field, an mdc field) stands for the field it draws for input: the id the display
    // view shows ("ShippingCondition::Field") takes set, combo and check once Edit ran, in the same call.
    if (c) c = inputOf(c) ?? c;
  }
  // Several controls, none by itself: said with the handle of each (the action is refused, never guessed).
  if (!c && several.length)
    return {
      status: "SEVERAL",
      note: h,
      // Each of an app the launchpad keeps: none is the one meant, and each would be refused as kept (PR #362 review).
      ...(ids.showing && several.every((x) => ids.elsewhere(x)) ? { kept: { showing: ids.showing, apps: [...new Set(several.map((x) => ids.appOf(x)))] } } : {}),
      several: several.slice(0, 6).map((x) => {
        let said = "";
        try {
          said = text(x.getText?.() ?? x.getTitle?.() ?? "");
        } catch {
          /* no text */
        }
        // One of an app the launchpad keeps says so: it is not the one the agent means (0.9.1 check, F2).
        const kept = ids.elsewhere(x) ? ` (of ${ids.appOf(x)}, an app kept in the background)` : "";
        return `${name(x).replace(/^sap\.(m|f|ui\.core|uxap|ui\.comp|ui\.mdc|ui\.table)\./, "")} #${ids.handle(x)}${said ? ` "${said}"` : ""}${kept}`;
      }),
    };
  if (a.op === "facts") {
    const dd = dialogDefault();
    const lang = language();
    const own = h ? undefined : foreignFocus(c);
    const page = { ...(dd ? { dialogDefault: dd } : {}), ...(lang ? { language: lang } : {}), ...(own ? { foreign: own } : {}) };
    if (!c) return { status: h ? "NOTFOUND" : "FACTS", note: h, ...page };
    return { status: "FACTS", note: "", facts: factsOf(c), id: String(c.getId()), ...page };
  }

  // ---- columns: a table's own column settings (a read): its Settings button, where it keeps its settings, and its
  // settings dialog when that is open, with the rows of its list of columns.
  if (a.op === "columns") {
    if (!c) return { status: "NOTFOUND", note: h };
    if (!settingsTable(c) && !isA(c, "sap.m.ListBase") && !isA(c, "sap.ui.table.Table")) return { status: "FACTS", note: "", id: String(c.getId()) };
    const out: ColumnSettings = { what: `${name(c).split(".").pop()} #${ids.handle(c)}`, keeps: "unknown" };
    const owner = tableWithSettings(c);
    if (!owner) return { status: "FACTS", note: "", id: String(c.getId()), columns: out };
    out.keeps = keepsSettings(owner);
    const button: C = byId(`${owner.getId()}-${isA(owner, SETTINGS_TABLES[0] as string) ? "btnPersonalisation" : "settings"}`);
    if (button && isA(button, "sap.m.Button") && button.getVisible?.() !== false && prop(button, "enabled") !== false) out.button = String(button.getId());
    const dlg = all.find((d) => isA(d, "sap.m.Dialog") && d.isOpen?.() === true && settingsOwnerOf(d) === owner);
    if (dlg) {
      const inside = (x: C, top: C, depth: number) => {
        for (let p: C = x, i = 0; p && i <= depth; p = p.getParent?.(), i++) if (p === top) return true;
        return false;
      };
      const btns: C[] = [...new Set<C>([...(dlg.getButtons?.() ?? []), dlg.getBeginButton?.(), dlg.getEndButton?.()])].filter(Boolean);
      const ok = btns.find((b) => prop(b, "type") === "Emphasized") ?? btns.find((b) => /-(?:confirmBtn|ok)$/.test(String(b.getId())));
      const cancel = btns.find((b) => b !== ok && /cancel/i.test(String(b.getId()))) ?? btns.find((b) => b !== ok);
      out.dialog = { ...(ok ? { ok: String(ok.getId()) } : {}), ...(cancel ? { cancel: String(cancel.getId()) } : {}) };
      // The list of columns, when it is the panel drawn: UI5's selection panel (sap.m.p13n, sap.ui.mdc.p13n) or the
      // older P13nColumnsPanel, a list with a box to tick on each row.
      const PANEL = /\.p13n\.(?:panels\.)?(?:SelectionPanel|ListView)$|\.P13nColumnsPanel$/;
      const list = all.find((l) => {
        if (!isA(l, "sap.m.ListBase") || !/MultiSelect/.test(String(l.getMode?.() ?? "")) || !shownNow(l) || !inside(l, dlg, 12)) return false;
        for (let p: C = l.getParent?.(), i = 0; p && p !== dlg && i < 4; p = p.getParent?.(), i++) if (PANEL.test(name(p))) return true;
        return false;
      });
      if (list) {
        /** A row's title: the text of its first cell, a text or a label in a box. */
        const titleOf = (x: C, deep: number): string => {
          if (!x) return "";
          const t = text(x.getText?.() ?? "");
          if (t || deep <= 0) return t;
          for (const k of [...(x.getItems?.() ?? []), ...(x.getContent?.() ?? [])] as C[]) {
            const s = titleOf(k, deep - 1);
            if (s) return s;
          }
          return "";
        };
        const loaded: C[] = (list.getItems?.() ?? []).filter((x: C) => !isA(x, "sap.m.GroupHeaderListItem"));
        // A search typed in the dialog, or its "Show Selected", leaves rows out: the older panel keeps them in the
        // list, not visible; the newer ones filter the list's binding, which then holds fewer rows than its model.
        const items = loaded.filter((x) => x.getVisible?.() !== false);
        out.dialog.rows = items.map((x) => ({ id: String(x.getId()), title: titleOf(x.getCells?.()[0], 2), selected: !!x.getSelected?.() })).filter((r) => r.title);
        const binding: C = list.getBinding?.("items");
        const total = Number(binding?.getLength?.());
        if (Number.isInteger(total) && total > loaded.length) out.dialog.more = total - loaded.length;
        let held = 0;
        try {
          const data: unknown = binding?.getModel?.()?.getProperty?.(binding.getPath?.(), binding.getContext?.());
          if (Array.isArray(data) && Number.isInteger(total)) held = data.length - total;
        } catch {
          /* a list with no model of rows */
        }
        const hidden = loaded.length - items.length + Math.max(0, held);
        if (hidden > 0) out.dialog.hidden = hidden;
      }
    }
    return { status: "FACTS", note: "", id: String(c.getId()), columns: out };
  }

  for (const old of Array.from(document.querySelectorAll(`[${ATTR}]`))) old.removeAttribute(ATTR);
  for (const bar of shellBars()) for (const old of Array.from((bar as C).shadowRoot.querySelectorAll(`[${ATTR}]`)) as Element[]) old.removeAttribute(ATTR);
  const mark = (dom: Element | null | undefined, note: string, status: ControlResult["status"] = "TARGET"): ControlResult => {
    // In a page header that is collapsed: the call that opens it, at once (a click waits for a header that does not open).
    const header = onShow(dom) ? "" : headerWhy(c);
    if (header) return { status: "HIDDEN", note, why: header };
    if (!dom) return { status: "NODOM", note: `${name(c)} ${c.getId()} is not on screen` };
    // A table greyed out after a filter change takes no click until Go is pressed: said at once, not after a click that waits.
    const grey = dom.closest(".sapUiMdcTable, .sapUiCompSmartTable, .sapMList, .sapUiTable")?.querySelector(".sapUiOverlay");
    if (grey) {
      const o = grey.getBoundingClientRect();
      const r = dom.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (o.width > 0 && x >= o.left && x <= o.right && y >= o.top && y <= o.bottom)
        return { status: "NOTFIT", note: `${name(c)} ${c.getId()} is in a table that is greyed out: the filters changed and its rows are the old ones. Press Go in the filter bar first, then act on the table.` };
    }
    dom.setAttribute(ATTR, "1");
    return { status, note };
  };

  // ---- grow: a growing list or responsive table loads its next rows, as its "More" button or a scroll to its end
  // does (a read: SAP is asked for the next rows). The driver's look asks for it when a range is past the loaded rows.
  if (a.op === "grow") {
    if (!c) return { status: "NOTFOUND", note: h };
    let t: C = c;
    for (let i = 0; i < 3 && t && !t.getItems; i++) t = t.getTable?.() ?? t._oTable;
    if (!t || typeof t.getItems !== "function") return { status: "NOMORE", note: `${h} is not a list or a responsive table` };
    const loaded = (t.getItems() as C[]).filter((x) => !isA(x, "sap.m.GroupHeaderListItem")).length;
    const total = t.getBinding?.("items")?.getLength?.();
    if (t.getGrowing?.() !== true || typeof total !== "number" || loaded >= total) return { status: "NOMORE", note: `${loaded} rows loaded${typeof total === "number" ? ` of ${total}` : ""}` };
    const more = t._oGrowingDelegate;
    if (typeof more?.requestNewPage !== "function") return { status: "NOMORE", note: "the list does not say how to load more" };
    more.requestNewPage();
    return { status: "DONE", note: `${loaded} of ${total} rows loaded; more asked for` };
  }

  // ---- scroll: the area around a control, the open popup, or the page's main area
  if (a.op === "scroll") {
    const how = String(a.how ?? a.value ?? "down").toLowerCase();
    const scrollable = (e: Element) => e.scrollHeight > e.clientHeight + 20 && e.clientHeight >= 80 && /(auto|scroll)/.test(getComputedStyle(e).overflowY) && (e as HTMLElement).offsetWidth > 0;
    let target: Element | null = null;
    if (h) {
      if (!c) return { status: "NOTFOUND", note: h };
      // To a row, by its number (from 0): a grid table shows it first; a list or responsive table brings it into view.
      if (/^\d+$/.test(how)) {
        const n = Number(how);
        let t: C = c;
        for (let i = 0; i < 3 && t && !t.getItems && !t.getRows; i++) t = t.getTable?.() ?? t._oTable;
        if (t && typeof t.setFirstVisibleRow === "function") {
          const total = t.getBinding?.("rows")?.getLength?.();
          t.setFirstVisibleRow(total != null ? Math.max(0, Math.min(n, total - 1)) : n);
          const first = Number(t.getFirstVisibleRow?.() ?? n);
          return { status: "DONE", note: `scrolled ${name(t)} ${t.getId()} to row ${n}: row ${first} is the first shown${total != null ? ` of ${total}` : ""}` };
        }
        if (t && typeof t.getItems === "function") {
          const items: C[] = t.getItems().filter((x: C) => !isA(x, "sap.m.GroupHeaderListItem"));
          const it = items[n];
          if (!it) return { status: "NOITEM", note: `${t.getId()} has ${items.length} rows loaded; row ${n} is not among them (scroll to the end of the list, "how":"bottom", to load more)` };
          it.getDomRef?.()?.scrollIntoView?.({ block: "center" });
          return { status: "DONE", note: `scrolled to row ${n} of ${t.getId()}` };
        }
      }
      const d: Element | null = c.getDomRef?.() ?? null;
      if (!d) return { status: "NODOM", note: `${name(c)} ${c.getId()} is not on screen` };
      if (how === "to" || how === "show") {
        d.scrollIntoView({ block: "center" });
        return { status: "DONE", note: `scrolled to ${name(c)}` };
      }
      target = Array.from(d.querySelectorAll("*")).find(scrollable) ?? null;
      for (let e: Element | null = d; e && !target; e = e.parentElement) if (scrollable(e)) target = e;
    } else {
      const popups = Array.from(document.querySelectorAll(".sapMDialog, .sapMPopover")).filter((e) => (e as HTMLElement).offsetWidth > 0);
      const scope: ParentNode = popups[popups.length - 1] ?? document;
      let area = 0;
      for (const e of Array.from(scope.querySelectorAll("*"))) {
        if (e.clientWidth < 80 || !scrollable(e)) continue;
        const r = e.getBoundingClientRect();
        if (r.bottom <= 0 || r.top >= innerHeight) continue;
        const ar = e.clientHeight * e.clientWidth;
        if (ar > area) {
          area = ar;
          target = e;
        }
      }
    }
    if (!target) return { status: "DONE", note: "nothing to scroll here" };
    const step = Math.max(100, Math.round(target.clientHeight * 0.85));
    if (how === "top") target.scrollTop = 0;
    else if (how === "bottom") target.scrollTop = target.scrollHeight;
    else if (how === "up") target.scrollTop -= step;
    else target.scrollTop += step;
    const top = Math.round(target.scrollTop);
    return { status: "DONE", note: `scrolled ${how}: now ${top}-${top + target.clientHeight} of ${target.scrollHeight} px` };
  }

  if (!c) return { status: "NOTFOUND", note: h };
  /** The control as the compact view names it: its short type and its shortest tail that finds it again (answers of a batch echo it). */
  const shortId = (x: C): string => ids.handle(x);
  /**
   * The table row the control is or sits in, as the view numbers it, with its first cells ("row 3: 4 | Standard |
   * Wheels"): the answer names the row acted on. A grid table's row ids are places on screen that show other rows
   * after a scroll (field test 2026-12-12, F6: "rows-row0" opened item 4).
   */
  const rowTag = ((): string => {
    try {
      let r: C = c;
      for (let i = 0; r && i < 12 && !isA(r, "sap.m.ColumnListItem") && !isA(r, "sap.ui.table.Row"); i++) r = r.getParent?.();
      if (!r) return "";
      const n = isA(r, "sap.ui.table.Row") ? Number(r.getIndex?.()) : (r.getParent?.()?.getItems?.() ?? []).filter((x: C) => !isA(x, "sap.m.GroupHeaderListItem")).indexOf(r);
      const cells = ((r.getCells?.() ?? []) as C[])
        // A password cell is "***", as the look writes it: its value never goes into an answer. A text longer than 40
        // characters is left out, not cut: SAP_MASK_FIELDS hides a learned value only where it stands whole (PR #352 review).
        .map((x) => (x && isPassword(x) ? "***" : text(x?.getText?.() ?? x?.getTitle?.() ?? x?.getValue?.() ?? x?.getDomRef?.()?.innerText ?? "")))
        .filter((t) => t && t.length <= 40)
        .slice(0, 3);
      return Number.isInteger(n) && n >= 0 ? `row ${n}${cells.length ? `: ${cells.join(" | ")}` : ""}` : "";
    } catch {
      return "";
    }
  })();
  const what = `${name(c).split(".").pop()} #${shortId(c)}${rowTag ? ` (${rowTag})` : ""}`;
  // After an act that did not land (the driver asks): why the control does not show, and the call that works.
  if (a.op === "why") {
    const why = keptWhy(c, "click") || headerWhy(c);
    return { status: "FACTS", note: what, ...(why ? { why } : {}), holds: holdsControls(c) };
  }
  // A control of a page kept behind the one on show: nothing is tried there, not even through the control's API (a tab
  // chosen on a page nobody sees), and the answer names what works instead (SAP-220).
  const kept = keptWhy(c, a.op);
  if (kept) return { status: "HIDDEN", note: what, why: kept };
  // An editable smart field that has drawn no input (rel084 MD-05 r2, SAP-220: set said "not an input field", a click
  // waited 8 s, and seven looks in a row showed no input). Brought into view; the driver gives it a moment to draw its
  // input and asks again, then gives `why`. Without data (no binding context) its page did not load it.
  if (!["facts", "columns", "scroll", "grow", "expand", "collapse"].includes(a.op) && isA(c, "sap.ui.comp.smartfield.SmartField") && typeof c.getInnerControls === "function" && !(c.getInnerControls() ?? []).length && prop(c, "editable") !== false && c.getContextEditable?.() !== false) {
    try {
      c.getDomRef?.()?.scrollIntoView?.({ block: "center" });
    } catch {
      /* not drawn at all */
    }
    const noData = !c.getBindingContext?.();
    return { status: "UNDRAWN", note: what, why: `it has drawn no input${noData ? " (its page has not loaded its data)" : ""}, and a look does not draw it: open the page again ({"do":"key","key":"Back"}, then its row), or ask the user` };
  }
  if (prop(c, "enabled") === false) return { status: "DISABLED", note: `${what} is disabled` };

  // ---- a tree's node opened or closed (SAP-194): the row or item named, or the one the control sits in
  if (a.op === "expand" || a.op === "collapse") {
    const open = a.op === "expand";
    let x: C = c;
    let n = treeNode(x);
    for (let i = 0; !n && x && i < 6; i++) n = treeNode((x = x.getParent?.()));
    if (!n) return { status: "NOTFIT", note: `${what} is no node of a tree (a TreeTable's row, a sap.m.Tree's item): "tree" opens and closes those. Take the row's id from sap_look` };
    const node = `${name(x).split(".").pop()} #${shortId(x)}${x === c ? (rowTag ? ` (${rowTag})` : "") : ""}`;
    if (n.parent === false) return { status: "NOTFIT", note: `${node} has no nodes under it: nothing to ${open ? "open" : "close"}` };
    if (n.open === open) return { status: "DONE", note: `${node} is already ${open ? "open" : "closed"}` };
    // The expander a user clicks: UI5 and the app hear it as from the user (a tree that loads its nodes on toggleOpenState).
    const icon: Element | null = x.getDomRef?.(n.grid ? "treeicon" : "expander") ?? null;
    if (icon) return mark(icon, `${open ? "open" : "close"} ${node}`);
    if (n.i < 0 || typeof n.tree[a.op] !== "function") return { status: "NODOM", note: `${node} is not on screen` };
    n.tree[a.op](n.i);
    return acted({ status: "DONE", note: `${open ? "opened" : "closed"} ${node}` });
  }

  // ---- dropdown entry through the control's API
  const pick = a.value == null ? "" : String(a.value);
  // A field's wrapper that draws no field for input: shown for display (or kept read-only by the app).
  const wrapperReadOnly = isWrapper(c) && (prop(c, "editable") === false || prop(c, "contextEditable") === false || /^(Display|ReadOnly|Disabled)$/.test(String(prop(c, "editMode") ?? "")));
  if (wrapperReadOnly && (a.op === "fill" || a.op === "combo" || a.op === "check" || a.op === "f4" || (a.op === "select" && pick))) return { status: "DISABLED", note: `${what} is read-only${displayHint()}` };
  /** The entries of a dropdown `want` names, by key or text (core/match.ts); a key "" is the entry whose key is empty. */
  const entriesFor = (items: C[], want: string): C[] =>
    norm(want) ? match(items.map((x: C) => ({ key: text(x.getKey?.()), texts: [text(x.getText?.())] })), want).hits.map((i) => items[i]) : items.filter((x: C) => !norm(x.getKey?.())).slice(0, 1);
  /** The one entry `want` names; undefined when none or several fit (noEntry says which). */
  const entryOf = (items: C[], want: string): C => {
    const hits = entriesFor(items, want);
    return hits.length === 1 ? hits[0] : undefined;
  };
  const noEntry = (items: C[], want: string): ControlResult => {
    const fit = entriesFor(items, want);
    const several = fit.length > 1;
    const from = several ? fit : items;
    const list = from
      .slice(0, 40)
      .map((x: C) => `${x.getKey?.() ?? ""}:${text(x.getText?.())}`)
      .join(", ");
    return { status: "NOITEM", note: `${several ? `"${want}" is in more than one entry of ${what}: send its key` : `no entry "${want}" in ${what}`}. ${several ? "Those that fit" : "Entries"} (key:text): ${list}${from.length > 40 ? `, ... (${from.length} in all)` : ""}` };
  };
  const listLike = isA(c, "sap.m.Select") || isA(c, "sap.m.ComboBox") || isA(c, "sap.m.MultiComboBox");
  if (a.op === "combo" || (a.op === "select" && listLike && pick)) {
    if (!listLike) {
      // Another dropdown (an input with a value list, a smart or mdc field, a select of web components): open it,
      // then pick. Anything else is no dropdown, and the click that opens one would press it.
      const dropdown = isA(c, "sap.m.InputBase") || /(Input|Field|Select|ComboBox|Picker|DynamicDateRange)$/.test(name(c));
      if (!dropdown) return { status: "NOTFIT", note: `${what} is not a dropdown: combo picks an entry of a list, and nothing was done. To press it, use {"do":"press","id":"${shortId(c)}"}.` };
      return mark(c.getFocusDomRef?.() ?? c.getDomRef?.(), what, "TWOSTEP");
    }
    if (prop(c, "editable") === false) return { status: "DISABLED", note: `${what} is read-only${displayHint()}` };
    const items: C[] = (c.getSelectableItems?.() ?? c.getItems?.() ?? []).filter((x: C) => x.getEnabled?.() !== false);
    // A list the app fills when it is opened (a smart filter bar's yes/no field, field test 2026-12-15): no entries
    // yet, so none can be named or listed here. Opened, as another dropdown: the driver lists its entries, or picks one by its text.
    if (a.op === "combo" && !items.length) return mark(c.getFocusDomRef?.() ?? c.getDomRef?.(), what, "TWOSTEP");
    // No key nor text: the entries, nothing chosen. A key "" is the entry whose key is empty ("(Not Selected)" of a
    // yes/no filter, field test 2026-12-15), not a question for the list.
    if (a.op === "combo" && a.value == null) {
      const list = items
        .slice(0, 60)
        .map((x: C) => `${x.getKey?.() ?? ""}:${text(x.getText?.())}`)
        .join(", ");
      return { status: "DONE", note: `${what}: nothing chosen. Entries (key:text): ${list}${items.length > 60 ? `, ... (${items.length} in all)` : ""}` };
    }
    const it = entryOf(items, pick);
    if (!it) return noEntry(items, pick);
    if (isA(c, "sap.m.MultiComboBox")) {
      c.addSelectedItem(it);
      c.fireSelectionChange?.({ changedItem: it, selected: true });
      c.fireSelectionFinish?.({ selectedItems: c.getSelectedItems?.() ?? [] });
    } else {
      c.setSelectedItem(it);
      c.fireChange?.({ selectedItem: it, value: it.getText(), itemPressed: true });
      c.fireSelectionChange?.({ selectedItem: it });
    }
    return acted({ status: "DONE", note: `chose "${text(it.getText())}" in ${what}` });
  }

  // ---- an object-page section: through the layout's API, by the section, its tab or its title. A click on
  // the tab missed once the tab had moved into the overflow ("+6"): live 2026-11-23, "covered, hidden or not ready".
  const section = isA(c, "sap.uxap.ObjectPageSectionBase") ? c : a.op === "select" || a.op === "click" ? sectionOfAnchor(c) : null;
  if (section && (a.op === "select" || a.op === "click")) {
    const opl = layoutOf(section);
    if (!opl?.scrollToSection) return { status: "NOTFIT", note: `${what} is not on an object page` };
    // A subsection: its section is the tab.
    const top: C = isA(section, "sap.uxap.ObjectPageSection") ? section : (section.getParent?.() ?? section);
    try {
      if (isA(top, "sap.uxap.ObjectPageSection")) opl.setSelectedSection?.(top);
    } catch {
      /* the scroll below selects it in anchor mode */
    }
    opl.scrollToSection(section.getId(), 0);
    const title = text(section.getTitle?.()) || text(top.getTitle?.());
    return acted({ status: "DONE", note: `section "${title}" of the object page`, section: section.getId() });
  }

  if (a.op === "fill") {
    // A password is never typed by this server.
    if (isPassword(c)) return { status: "NOTFIT", note: `${what} is a password field: this server never types a password. Type it yourself.` };
    if (prop(c, "editable") === false) return { status: "DISABLED", note: `${what} is read-only${displayHint()}` };
    // "" on a field that holds tokens (a filter's values, "=24"): the tokens go, as the user removes them one by one.
    // Typing nothing left them there (live 2026-11-20: the agent then fought with Backspace and Delete).
    if ((a.value === "" || a.value == null) && !isA(c, "sap.m.MultiComboBox") && typeof c.getTokens === "function" && typeof c.removeAllTokens === "function") {
      const tokens = c.getTokens() as C[];
      if (tokens.length) {
        c.removeAllTokens();
        c.fireTokenUpdate?.({ type: "removed", addedTokens: [], removedTokens: tokens });
        c.fireChange?.({ value: "" });
        return acted({ status: "DONE", note: `${what}: removed ${tokens.length} value${tokens.length > 1 ? "s" : ""} (${tokens.map((t) => `"${text(t.getText?.())}"`).slice(0, 10).join(", ")})` });
      }
    }
    // A filter of a smart filter bar that is not in the bar (only in "Adapt Filters"): put in the bar, then typed into
    // (bench 2026-12-07: about 1 turn a run went to Adapt Filters, and a set on such a filter failed as "hidden").
    const item = all.find((x) => isA(x, "sap.ui.comp.filterbar.FilterItem") && x.getControl?.() === c);
    if (item && item.getVisibleInFilterBar?.() === false && typeof item.setVisibleInFilterBar === "function") {
      item.setVisibleInFilterBar(true);
      return { status: "SHOWN", note: `${what}: put in the filter bar` };
    }
    // A multi-select dropdown takes no typed text: what was typed was dropped on leaving it, and the set said nothing
    // (bench 2026-12-09, REP-02: "NB" in Purchasing Doc. Type). Its entries are picked through its API, as combo does;
    // "a, b" picks each; "" clears them.
    if (isA(c, "sap.m.MultiComboBox")) {
      const items: C[] = (c.getSelectableItems?.() ?? c.getItems?.() ?? []).filter((x: C) => x.getEnabled?.() !== false);
      if (!pick.trim()) {
        const had: C[] = c.getSelectedItems?.() ?? [];
        if (!had.length) return { status: "DONE", note: `${what}: nothing was chosen` };
        if (typeof c.removeAllSelectedItems === "function") c.removeAllSelectedItems();
        else c.setSelectedItems?.([]);
        for (const x of had) c.fireSelectionChange?.({ changedItem: x, selected: false });
        c.fireSelectionFinish?.({ selectedItems: [] });
        return acted({ status: "DONE", note: `${what}: cleared ${had.map((x) => `"${text(x.getText?.())}"`).join(", ")}` });
      }
      const whole = entryOf(items, pick);
      const parts = whole ? [pick] : pick.split(/\s*[,;]\s*/).filter(Boolean);
      const chosen: C[] = [];
      for (const want of parts) {
        const x = whole ?? entryOf(items, want);
        if (!x) return noEntry(items, want);
        chosen.push(x);
      }
      // set: the field holds these entries and no other (a variant's or an earlier pick stayed chosen, and the list
      // was filtered on both). An entry already chosen is not picked again.
      const had: C[] = c.getSelectedItems?.() ?? [];
      const drop = had.filter((x) => !chosen.includes(x));
      for (const x of drop) {
        if (typeof c.removeSelectedItem === "function") c.removeSelectedItem(x);
        else c.setSelectedItems?.((c.getSelectedItems?.() ?? []).filter((y: C) => y !== x));
        c.fireSelectionChange?.({ changedItem: x, selected: false });
      }
      for (const x of chosen) {
        if (had.includes(x) || (c.getSelectedItems?.() ?? []).includes(x)) continue;
        c.addSelectedItem(x);
        c.fireSelectionChange?.({ changedItem: x, selected: true });
      }
      c.fireSelectionFinish?.({ selectedItems: c.getSelectedItems?.() ?? [] });
      const names = (xs: C[]) => xs.map((x) => `"${text(x.getText?.())}"`).join(", ");
      return acted({ status: "DONE", note: `chose ${names([...new Set(chosen)])} in ${what}${drop.length ? ` (removed ${names(drop)})` : ""}` });
    }
    // A range of dates or numbers in a filter's multi-input ("01/01/2019 - 12/31/2019", "100 to 200"): typed as UI5
    // takes a range there, "a...b", which becomes one "between" condition. Text stays as it is ("EWM17-CU01", "A - B").
    const range = typeof a.value === "string" && !a.value.includes("...") && isA(c, "sap.m.MultiInput") && item ? /^\s*(\d[\d.,/:-]*?)\s*(?:\s-\s|\s–\s|\sto\s|\.\.|–)\s*(\d[\d.,/:-]*)\s*$/i.exec(a.value) : null;
    const typed = range ? `${range[1]}...${range[2]}` : undefined;
    // A filter that takes values from its value help only (a date of a smart filter bar: its input is read-only): the
    // value goes through the filter's own check of typed values (its token validator), as a typed one would, and
    // becomes its token. Live 2026-12-06: "01/01/2019...12/31/2019" became the "between" condition the value help makes.
    if (item && isA(c, "sap.m.MultiInput") && c.getValueHelpOnly?.() === true && a.value != null && String(a.value).trim()) {
      const want = typed ?? String(a.value).trim();
      for (const v of (c._aTokenValidators ?? []) as C[]) {
        let tok: C;
        try {
          tok = typeof v === "function" ? v({ text: want }) : null;
        } catch {
          tok = null;
        }
        if (!tok?.getText) continue;
        c.addToken(tok);
        c.fireTokenUpdate?.({ type: "added", addedTokens: [tok], removedTokens: [] });
        return acted({ status: "DONE", note: `${what}: added "${text(tok.getText())}"${typed ? " (a range)" : ""}` });
      }
      return { status: "NOTFIT", note: `${what} takes values from its value help only, and it did not take "${want}": open it with f4` };
    }
    let d: Element | null = c.getFocusDomRef?.() ?? null;
    if (!d?.matches?.("input,textarea")) d = (c.getDomRef?.() as Element | null)?.querySelector?.("input:not([type=checkbox]):not([type=radio]),textarea") ?? null;
    if (!d) return { status: "NOTFIT", note: `${what} is not an input field` };
    if ((d as HTMLInputElement).type === "password") return { status: "NOTFIT", note: `${what} is a password field: this server never types a password. Type it yourself.` };
    const r = mark(d, what);
    if (isA(c, "sap.m.SearchField")) r.enter = true;
    if (typed) r.text = typed;
    return r;
  }

  if (a.op === "check") {
    let cur: boolean | null = null;
    let dom: Element | null = c.getDomRef?.() ?? null;
    if (isA(c, "sap.m.CheckBox") || isA(c, "sap.m.RadioButton")) cur = !!c.getSelected();
    else if (isA(c, "sap.m.Switch")) cur = !!c.getState();
    else if (isA(c, "sap.m.ToggleButton")) cur = !!c.getPressed();
    else if (isA(c, "sap.m.ListItemBase") && /Select/.test(c.getParent?.()?.getMode?.() ?? "")) {
      cur = !!c.getSelected();
      dom = c.getModeControl?.()?.getDomRef?.() ?? dom;
    } else if (isA(c, "sap.ui.table.Row")) {
      const t = c.getParent?.();
      const i = (t?.getRows?.() ?? []).indexOf(c);
      // With a selection plugin the table's own isIndexSelected() throws: ask the plugin.
      try {
        const plugin = [...(t?.getDependents?.() ?? []), ...(t?.getPlugins?.() ?? [])].find((p: C) => isA(p, "sap.ui.table.plugins.SelectionPlugin"));
        cur = plugin ? (plugin.isSelected ? !!plugin.isSelected(c) : !!plugin.isIndexSelected?.(c.getIndex?.())) : !!t?.isIndexSelected?.(c.getIndex?.());
      } catch {
        return { status: "NOTFIT", note: `${what}: the table does not say whether this row is selected; use select on the row` };
      }
      dom = document.getElementById(`${t?.getId()}-rowsel${i}`) ?? dom;
    }
    if (cur === null) return { status: "NOTFIT", note: `${what} is not a checkbox or switch` };
    // The driver has read the value (core/tick.ts wantsOn): no value ticks.
    const want = a.value !== false;
    if (cur === want) return { status: "DONE", note: `${what} is already ${want ? "checked" : "unchecked"}` };
    return mark(dom, `${what} -> ${want ? "checked" : "unchecked"}`);
  }

  // The focus on the control (its input), nothing pressed: what a key then lands on.
  if (a.op === "focus") return mark(c.getFocusDomRef?.() ?? c.getDomRef?.(), what);

  if (a.op === "f4") {
    const vhi = c.getDomRef?.("vhi") ?? (c.getDomRef?.() as Element | null)?.querySelector?.("[id$='-vhi']");
    if (vhi) return mark(vhi, `value help of ${what}`);
    // An input that has no value help (no icon, showValueHelp off), or a search field: F4 there opens nothing
    // (field test 2026-12-13, F13: "f4 value help of ..." and NO CHANGE). A date, a dropdown: F4 opens their list.
    const field = isWrapper(c) ? inputOf(c) : c;
    if (field && ((isA(field, "sap.m.Input") && field.getShowValueHelp?.() === false) || isA(field, "sap.m.SearchField")))
      return { status: "NOTFIT", note: `${what} has no value help (a field that has one shows "(f4)"); nothing was done. Type the value: {"do":"set","id":"${shortId(c)}","value":"..."}.` };
    return mark(c.getFocusDomRef?.() ?? c.getDomRef?.(), `value help of ${what}`, "TWOSTEP");
  }

  /**
   * Where to click a table row so that the row itself is pressed: a cell that
   * holds no link, button or input (the centre of a row can be a link with
   * its own action). The navigation arrow's cell when the row has one.
   */
  const quietCell = (row: C): Element | null => {
    const d: Element | null = row.getDomRef?.() ?? null;
    if (!d) return null;
    const busy = "a, button, input, textarea, select, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='combobox'], .sapMLnk, .sapMBtn, .sapMObjStatusActive, .sapMObjectNumberActive";
    const pressable = (cell: Element) => {
      if (cell.querySelector(busy)) return true;
      for (const e of Array.from(cell.querySelectorAll("[data-sap-ui]"))) {
        try {
          if (byId(e.id)?.hasListeners?.("press")) return true;
        } catch {
          /* not a control */
        }
      }
      return false;
    };
    const cells = Array.from(d.querySelectorAll("td, [role='gridcell']")).filter((cell) => {
      const r = cell.getBoundingClientRect();
      return r.width >= 12 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && !cell.matches(".sapMListTblSelCol, .sapMListTblHighlightCell, .sapMListTblNavigatedCell, .sapUiTableRowSelectionCell, .sapUiTableRowActionCell");
    });
    const nav = cells.find((cell) => cell.matches(".sapMListTblNavCol") && cell.querySelector("[id$='-imgNav']"));
    return nav ?? cells.find((cell) => !cell.matches(".sapMListTblNavCol") && !pressable(cell)) ?? null;
  };

  let dom: Element | null = null;
  if (isA(c, "sap.ui.table.Row")) {
    // A grid-table row whose table selects only through row selectors (V2 value help): click its selector.
    const t = c.getParent?.();
    const i = (t?.getRows?.() ?? []).indexOf(c);
    const selector = document.getElementById(`${t?.getId()}-rowsel${i}`);
    const drawn = !!selector && selector.getBoundingClientRect().width > 0;
    if (t && i >= 0 && drawn && t.getSelectionMode?.() !== "None" && (a.op === "select" || t.getSelectionBehavior?.() === "RowSelector")) dom = selector;
    // No selector drawn (a value help's table selects by a click on the row): a cell of the row, as a click takes. The
    // row's own element is as wide as all its columns, and its middle can be outside what the table shows: a click
    // there never lands (field test 2026-12-12, F7: select and dblclick waited, then blamed the value help).
    if (!dom && (a.op === "select" || a.op === "dblclick")) dom = quietCell(c);
  } else if (a.op === "select" && isA(c, "sap.m.ListItemBase")) {
    // A list item's own selection control, where the list has one; else the item.
    dom = c.getModeControl?.()?.getDomRef?.() ?? null;
  } else if (isA(c, "sap.m.SegmentedButtonItem")) dom = c.getDomRef?.() ?? c.oButton?.getDomRef?.() ?? null;
  // A grid-table row opens through its row action's navigation arrow ("Details"): a press on the row only
  // ticks it (live 2026-11-23). select still ticks it; dblclick opens it once.
  if ((a.op === "click" || a.op === "dblclick") && isA(c, "sap.ui.table.Row")) {
    let nav: C = null;
    let ra: C = null;
    try {
      ra = c.getAggregation?.("_rowAction") ?? c.getRowAction?.() ?? all.find((x) => isA(x, "sap.ui.table.RowAction") && x.getParent?.() === c);
      const items: C[] = (ra?.getItems?.() ?? []).filter((i: C) => i.getVisible?.() !== false);
      const k = items.findIndex((i: C) => i.getType?.() === "Navigation");
      if (k >= 0) {
        nav = items[k];
        const raDom: Element | null = ra.getDomRef?.() ?? null;
        const icons = Array.from(raDom?.querySelectorAll?.(".sapUiTableActionIcon, [data-sap-ui]") ?? []).filter((e) => byId((e as Element).id) && isA(byId((e as Element).id), "sap.ui.core.Icon"));
        const icon = (document.getElementById(`${ra.getId()}-icon${k}`) as Element | null) ?? (icons[k] as Element | undefined) ?? null;
        if (icon && icon.getBoundingClientRect().width > 0) {
          const r = mark(icon, `${what}: its navigation ("${text(nav.getText?.() ?? nav.getTooltip_AsString?.() ?? "") || "Details"}")`);
          if (a.op === "dblclick") r.single = true;
          return r;
        }
      }
    } catch {
      nav = null;
    }
    if (nav) {
      // The arrow is not drawn (its column is scrolled away): the row action's own event, as its press fires it.
      nav.firePress?.({ item: nav, row: c });
      return acted({ status: "DONE", note: `${what}: its navigation ("${text(nav.getText?.() ?? "") || "Details"}")` });
    }
  }
  // Pressing a table row: a place in it that is the row's own. Without one, Enter on the row presses it.
  if (!dom && a.op === "click" && (isA(c, "sap.m.ColumnListItem") || isA(c, "sap.ui.table.Row"))) {
    dom = quietCell(c);
    if (!dom && isA(c, "sap.m.ColumnListItem") && /Navigation|Active|Detail/.test(c.getType?.() ?? "")) return mark(c.getDomRef?.(), what, "FOCUSENTER");
  }
  // A table as a whole: a click lands on whatever row is in its middle, which opens an object nobody named (field
  // test 2026-12-12, F6: "row" and "col" were not used, and another document opened). The row is named instead.
  if (!dom && (a.op === "click" || a.op === "dblclick") && ["sap.m.ListBase", "sap.ui.table.Table", "sap.ui.comp.smarttable.SmartTable", "sap.ui.mdc.Table"].some((t) => isA(c, t)))
    return { status: "NOTFIT", note: `${what} is a table: a click on it lands on whichever row is in its middle, and nothing was done. Name the row: {"do":"${a.op === "dblclick" ? "dblclick" : "press"}","id":"${shortId(c)}","row":0}` };
  const r = mark(dom ?? c.getDomRef?.(), what);
  // A link opens with one press; a second click would press it again (a smart link's popover, closed): one click, as
  // the guard judges a double click on a link (risk.ts assessAction, SAP-219).
  if (r.status === "TARGET" && a.op === "dblclick" && isA(c, "sap.m.Link")) r.single = true;
  // An object page's Edit (Fiori elements' standard action): the page needs a moment to open its fields for input.
  if (r.status === "TARGET" && a.op === "click" && isA(c, "sap.m.Button") && /::StandardAction::Edit$|(?:--|::)edit$/i.test(String(c.getId()))) r.edit = true;
  return r;
}
carriesMatcher(ui5Control);

/** A field's binding context that is a draft (ui5Draft, SAP-189): its path, the draft ids it names, and whether the session owns it. */
export interface BoundDraft {
  path: string;
  /** Draft ids (lower case) of the path (DraftUUID) and of its entity (DraftUUID, ParentDraftUUID, RootDraftUUID): one draft, whatever entity of it. */
  ids: string[];
  /** The session marked this context as its draft (ui5Draft's `own`): a new draft's context keeps it when its path changes. */
  own: boolean;
}

/**
 * Is the page on screen a draft, kept on the server? Its address says so, or it shows a "Discard Draft" button, or
 * (SAP-189: an app that shows neither, such as a freestyle app with its own draft handling) a field open for input on
 * it is bound to a draft: its binding context's path has a draft key, or its entity says IsActiveEntity false. Its
 * title and address when it is, with each such context (`bound`) when only the binding said so; else null. `own`:
 * the paths of contexts the session owns, marked in the page (a context keeps its mark when its path changes, as a V4
 * new draft's does). Runs in the page: self-contained.
 */
export function ui5Draft(own?: string[]): { title: string; hash: string; bound?: BoundDraft[] } | null {
  const w = window as C;
  let decoded = location.hash;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    /* as it is */
  }
  const ZERO = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;
  const KEY = /IsActiveEntity=false|DraftUUID=guid'(?!0{8}-0{4}-0{4}-0{4}-0{12}')[0-9a-f-]{36}'/i;
  let draft = KEY.test(decoded);
  const bound: BoundDraft[] = [];
  const sap = w.sap;
  if (!draft && sap?.ui?.getCore) {
    let all: C[] = [];
    try {
      const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
      const reg = El?.registry ?? sap.ui.getCore().mElements;
      all = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
    } catch {
      /* no answer: not known to be a draft */
    }
    const shown = (x: C): boolean => {
      try {
        return x.getVisible?.() !== false && x.getDomRef?.()?.getBoundingClientRect?.().width > 0;
      } catch {
        return false;
      }
    };
    draft = all.some((x) => {
      try {
        return /(?:--|::)discard$|::StandardAction::Discard$/i.test(String(x.getId?.() ?? "")) && shown(x);
      } catch {
        return false;
      }
    });
    // Each field open for input, bound to a draft (default model, or a model of its own or its parents'). Not a list
    // row's own selection box: a list's row of a draft (its "Draft" row) gives it the draft's binding, on a page that is none.
    const open = (x: C): boolean => x.getEditable?.() === true || /^Editable/.test(String(x.getEditMode?.() ?? ""));
    const marks: WeakSet<object> = (w.__sapMcpOwnDrafts ??= new WeakSet());
    const seen = new Set<unknown>();
    if (!draft)
      for (const x of all) {
        try {
          if (!open(x) || x.getEnabled?.() === false || /-select(?:Multi|Single)$/.test(String(x.getId?.() ?? "")) || !shown(x)) continue;
          const names = new Set<string | undefined>([undefined, ...Object.keys(x.oModels ?? {}), ...Object.keys(x.oPropagatedProperties?.oModels ?? {})]);
          for (const n of names) {
            const ctx: C = n === undefined ? x.getBindingContext?.() : x.getBindingContext?.(n);
            if (!ctx || seen.has(ctx)) continue;
            seen.add(ctx);
            let path = "";
            try {
              path = decodeURIComponent(String(ctx.getPath?.() ?? ""));
            } catch {
              path = String(ctx.getPath?.() ?? "");
            }
            let obj: C = undefined;
            try {
              obj = ctx.getObject?.();
            } catch {
              /* the path decides */
            }
            let inactive = false;
            try {
              inactive = ctx.getProperty?.("IsActiveEntity") === false || obj?.IsActiveEntity === false;
            } catch {
              /* the path decides */
            }
            if (!KEY.test(path) && !inactive) continue;
            const ids = new Set<string>();
            for (const m of path.matchAll(/DraftUUID=guid'([0-9a-f-]{36})'/gi)) ids.add(String(m[1]).toLowerCase());
            for (const k of ["DraftUUID", "ParentDraftUUID", "RootDraftUUID"]) {
              const v = obj?.[k];
              if (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v)) ids.add(v.toLowerCase());
            }
            for (const id of ids) if (ZERO.test(id)) ids.delete(id);
            if (own?.includes(path)) marks.add(ctx);
            bound.push({ path: path || "(draft)", ids: [...ids], own: marks.has(ctx) });
          }
        } catch {
          /* this control says nothing */
        }
      }
    if (bound.length) draft = true;
  }
  if (!draft) return null;
  return bound.length ? { title: String(document.title ?? ""), hash: location.hash, bound } : { title: String(document.title ?? ""), hash: location.hash };
}

export interface IdleOptions {
  timeoutMs: number;
  /** Use sap/ui/test/RecordReplay.waitForUI5 (loads the module into the page once). */
  recordReplay: boolean;
  /**
   * One look and no wait: "idle" when nothing is pending or busy (the busy state, the requests, and the autowaiter if
   * it is in the page already and `recordReplay`), else "busy". Loads nothing into the page.
   */
  quick?: boolean;
  /**
   * When the autowaiter is still waiting after half a second: what on (SAP_TIMINGS), the timers too with their delay
   * and where they were set (read from the autowaiter's own debug log). Added to the note as " [waited on ...]".
   */
  diagnose?: boolean;
  /**
   * A wait before which the session did nothing to the page (the one before a look): UI5's autowaiter is asked at
   * once, not after the first 100 ms. A page it finds idle answers 100 ms sooner; work it has is waited for as ever.
   * Not within the hold after an action (the page got an input less than ACT_HOLD_MS ago, a person's), and not when
   * RecordReplay comes into the page with this call: its autowaiter knows nothing of what began before it.
   */
  atOnce?: boolean;
  /**
   * Say after the note for how long the hold after an action alone kept this wait going (" [held N ms]"): UI5 had
   * nothing to wait for at any question in that time, and nothing was busy when it ended. Nothing is added after a
   * wait that work ended. The driver watches a press's address that much less (its act1), and keeps it out of the
   * answer.
   */
  sayHeld?: boolean;
}

/** Resolves when UI5 is idle, with how it knew; "busy: ..." when the time ran out. */
export async function ui5Idle(o: IdleOptions): Promise<string> {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return "no UI5";
  const t0 = Date.now();
  /** UI5's own busy and pending-request state, then the busy indicators on screen. */
  const busyNow = (): string => {
    try {
      const R = sap.ui.require?.("sap/ui/core/Rendering");
      if (R?.isPending?.() ?? sap.ui.getCore().getUIDirty?.()) return "rendering";
    } catch {
      /* next */
    }
    try {
      if (sap.ui.require?.("sap/ui/core/BusyIndicator")?.oPopup?.isOpen?.()) return "busy indicator";
    } catch {
      /* next */
    }
    try {
      const comps = sap.ui.require?.("sap/ui/core/Component")?.registry?.all?.() ?? {};
      for (const c of Object.values(comps) as C[])
        for (const m of Object.values(c?.oModels ?? {}) as C[])
          if (m?.hasPendingRequests?.()) {
            unsent.clear();
            return "OData request";
          }
      // A change typed into a draft that the app has not sent yet: Fiori elements sends it (and reads its side effects
      // back) a moment after the field is left. Read before, a page showed checkboxes flip and flip back that nobody
      // touched (bench 2026-12-07, MD-02 and MD-05). An app that holds its changes until Save (a deferred group) sends
      // nothing: the same changes, unsent for PENDING_QUIET_MS, are marked on the model as held and not waited for
      // again, by this call or a later one, until they change.
      if (Date.now() - t0 < PENDING_CHANGES_MS)
        for (const c of Object.values(comps) as C[])
          for (const m of Object.values(c?.oModels ?? {}) as C[]) {
            if (!/v2\.ODataModel$/.test(m?.getMetadata?.()?.getName?.() ?? "") || !m.hasPendingChanges?.()) continue;
            let sig = "pending";
            try {
              sig = JSON.stringify(m.getPendingChanges?.() ?? null).slice(0, 4000);
            } catch {
              /* "pending" */
            }
            if (m.__sapMcpHeldChanges === sig) continue;
            const seen = unsent.get(m);
            if (seen?.sig !== sig) unsent.set(m, { sig, since: Date.now() });
            if (Date.now() - (unsent.get(m)?.since ?? 0) < PENDING_QUIET_MS) return "OData change not sent yet";
            m.__sapMcpHeldChanges = sig;
          }
    } catch {
      /* next */
    }
    // The block layer behind a modal dialog (.sapUiBLy) is not a busy sign.
    const b = Array.from(document.querySelectorAll(".sapUiLocalBusyIndicator, .sapMBusyDialog, .sapMBusyIndicator")).filter(
      (e) => (e as HTMLElement).offsetWidth > 0 && getComputedStyle(e).visibility !== "hidden" && !(e as HTMLElement).closest(".sapUiHidden"),
    );
    // A table reading its rows is busy at once; its busy indicator shows only after a delay (1 s by default), and a
    // V4 model has no pending-request state: read before, the table showed no rows.
    try {
      const El = sap.ui.require?.("sap/ui/core/Element");
      for (const e of Array.from(document.querySelectorAll(".sapMList, .sapUiTable")) as HTMLElement[]) {
        if (!(e.offsetWidth > 0) || b.includes(e)) continue;
        const t: C = El?.getElementById?.(e.id) ?? sap.ui.getCore().byId?.(e.id);
        if (t?.getBusy?.() === true || (t?.getBinding?.("items") ?? t?.getBinding?.("rows"))?.bPendingRequest === true) b.push(e);
      }
    } catch {
      /* the busy indicators only */
    }
    // With a popup open, only what is busy inside it holds the user up (a footer button stays busy behind its own popover).
    const popups = Array.from(document.querySelectorAll(".sapMDialog, .sapMPopover")).filter((e) => (e as HTMLElement).offsetWidth > 0);
    const top = popups[popups.length - 1];
    const held = top && !top.classList.contains("sapMBusyDialog") ? b.filter((e) => top.contains(e) || e.classList.contains("sapMBusyDialog")) : b;
    busyIds = held
      .map((e) => (e.closest("[data-sap-ui]") as HTMLElement | null)?.id ?? "")
      .filter(Boolean)
      .slice(0, 3)
      .join(", ");
    return held.length ? "busy control" : "";
  };
  /** The controls that show a busy sign now (their ids), for the note. */
  let busyIds = "";
  /** How long changes the app has not sent are waited for (busyNow), at most. */
  const PENDING_CHANGES_MS = 3000;
  /** Changes unsent and the same this long, with no request, are held by the app until Save: not waited for. */
  const PENDING_QUIET_MS = 1000;
  /** Each model's unsent changes as last seen, and since when they are the same. */
  const unsent = new Map<C, { sig: string; since: number }>();
  /** A busy sign that stays the same this long, with nothing else pending, is not waited for: a tile that never loads, a button kept busy. */
  const SAME_BUSY_MS = 5000;
  let sameSince = 0;
  let sameIds = "";
  let how = "busy state";
  let settled = false;
  const w = window as C;
  /**
   * The hold after an action: a press, a key, or a choice made through a control's API is waited on for ACT_HOLD_MS
   * at least, from when the page got it. The launchpad's activity timer (1,000 ms) stood for this in UI5's autowaiter,
   * but it is set only when none runs, so most presses start none (live, SAP-205). On 0.8.0 the driver's own pending
   * promises held every wait for about a second instead. Work the autowaiter does not see comes in that time: in Manage
   * Journal Entries, Reverse re-reads the attachment count 0.7 to 1.1 s after the press (32 runs, 1,097 ms at most) and
   * redraws the page behind its dialog (FIN-08). 1,500 ms covers that with room. Looks are not held.
   */
  const ACT_HOLD_MS = 1500;
  if (!w.__sapMcpInput?.on && typeof w.addEventListener === "function") {
    const rec = (w.__sapMcpInput ??= { at: 0 });
    const mark = () => void (rec.at = Date.now());
    for (const ev of ["pointerdown", "mousedown", "mouseup", "click", "keydown", "keyup", "touchstart"]) w.addEventListener(ev, mark, { capture: true, passive: true });
    rec.on = true;
  }
  /** The page got a press, a key or an API choice less than ACT_HOLD_MS ago (ui5Control and ui5Open set `at` for those). */
  const inActHold = (): boolean => Date.now() - (w.__sapMcpInput?.at ?? 0) < ACT_HOLD_MS;
  /** The requests sent and not ended (-1: not known). */
  const openRequests = (): number => {
    const t: C = w.__sapMcpXhr;
    if (typeof t?.sweep !== "function") return -1;
    t.sweep();
    return t.sent.size;
  };
  /**
   * The autowaiter waits only on requests that have ended (by their readyState), and nothing else is pending or busy.
   * `look`: without sweeping (the quick look): a request that ended since the last sweep is not known yet to be no
   * logon challenge, so it counts as open; the next wait sweeps it, and sees the challenge.
   */
  const lostOnly = (look = false): boolean => {
    try {
      const ws: C[] = sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter")?.getWaiters?.() ?? [];
      const xhr = ws.find((m) => m?.name === "xhrWaiter")?.waiter;
      if (!xhr?.isEnabled?.()) return false;
      if (!xhr.hasPending()) {
        if (w.__sapMcpXhr) w.__sapMcpXhr.clean = true;
        return false;
      }
      const n = look ? (w.__sapMcpXhr?.sent?.size ?? -1) : openRequests();
      if (!w.__sapMcpXhr?.clean || n !== 0 || (w.__sapMcpXhr?.authAt ?? 0) >= t0 || busyNow()) return false;
      return !ws.some((m) => m?.name !== "xhrWaiter" && m?.waiter?.isEnabled?.() && m.waiter.hasPending?.());
    } catch {
      return false;
    }
  };
  /**
   * What the autowaiter's waiter `name` logs at DEBUG when asked whether it waits (its logger turned up for this one
   * question, then put back): each timer it waits on with its delay, its callback and where it was set; each promise
   * with where it was made. "" when it cannot be asked.
   */
  const debugLog = (name: string, level: "DEBUG" | "TRACE" = "DEBUG"): string => {
    try {
      const ws: C[] = sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter")?.getWaiters?.() ?? [];
      const wt: C = ws.find((m) => m?.name === name)?.waiter;
      const Log: C = sap.ui.require?.("sap/base/Log");
      const lg: C = wt?._oHasPendingLogger;
      if (!wt || !Log?.addLogListener || typeof lg?.setLevel !== "function") return "";
      const got: string[] = [];
      const listener = { onLogEntry: (e: C) => void got.push(`${e?.message ?? ""}\n${e?.details ?? ""}`) };
      const was = lg.getLevel?.();
      Log.addLogListener(listener);
      lg.setLevel(Log.Level[level]);
      try {
        wt.hasPending();
      } finally {
        lg.setLevel(was);
        Log.removeLogListener(listener);
      }
      return got.join("\n");
    } catch {
      return "";
    }
  };
  /** The timers the autowaiter waits on now (debugLog): delay, the callback's source, the stack where it was set. */
  const timersWaited = (): { id: number; delay: number; func: string; stack: string }[] => {
    const out: { id: number; delay: number; func: string; stack: string }[] = [];
    for (const block of debugLog("timeoutWaiter").split(/\nTimeout: /).slice(1)) {
      const head = /^ID: (\d+) Type: BLOCKING Status: \w+ Delay: (\d+)/.exec(block);
      if (head) out.push({ id: Number(head[1]), delay: Number(head[2]), func: /\nFunction: ([\s\S]*?)\nStack: /.exec(block)?.[1] ?? "", stack: /\nStack: ([\s\S]*)$/.exec(block)?.[1] ?? "" });
    }
    return out;
  };
  if (o.quick) {
    if (busyNow() || inActHold()) return "busy";
    try {
      // Nothing swept here: a request that ended as a logon challenge stays for the next wait to see (authAt).
      if ((w.__sapMcpXhr?.sent?.size ?? 0) > 0) return "busy";
      const AW: C = o.recordReplay ? sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter") : null;
      // Requests the autowaiter lost (F14: it counts them open for the page's life) are not a wait here either, as in
      // the full wait: else no read was ever reused on that page again.
      if (typeof AW?.hasToWait === "function" && AW.hasToWait() && !lostOnly(true)) return "busy";
    } catch {
      return "busy";
    }
    return "idle";
  }
  /** What the autowaiter waited on after half a second (`diagnose`): said after the note. */
  let why = "";
  /** For how long the hold after an action alone kept the wait going (`sayHeld`): said after the note. */
  let heldFor = 0;
  if (o.recordReplay) {
    // The requests this page sent, ended or not by their readyState, not by their events: the launchpad's XHR logon
    // wrapper (it patches XMLHttpRequest's addEventListener) swallows the readyState 4 event of some $batch requests,
    // and RecordReplay's autowaiter, which listens for it, then counts them open for the page's life: every later
    // waitForUI5 ran its 15 s out after a row press or an open that had worked (field test 2026-12-12, F14). Put in
    // before RecordReplay, so that it sees every request the autowaiter sees. Put in only now on a page where
    // RecordReplay already was, it does not know what was sent before: not trusted until the autowaiter has once
    // waited on no request (`clean`).
    const X = w.XMLHttpRequest;
    if (!w.__sapMcpXhr && typeof X?.prototype?.send === "function") {
      const t: C = { sent: new Set<C>(), authAt: 0, clean: !sap.ui.require?.("sap/ui/test/RecordReplay") };
      // Drops the requests that have ended (the set holds only those in flight, not every request and its answer for
      // the tab's life). One that ended as a logon challenge does (401, 403, a network error such as a cross-origin
      // redirect to an IdP, a logon page): the logon library holds its events too, and the driver must ask SAP.
      t.sweep = () => {
        for (const x of Array.from(t.sent) as C[]) {
          if (x.readyState !== 4 && x.readyState !== 0) continue;
          if (x.readyState === 4) {
            let h = "";
            try {
              h = `${x.getResponseHeader?.("content-type") ?? ""} ${x.getResponseHeader?.("x-sap-login-page") ? "login" : ""}`;
            } catch {
              /* no headers */
            }
            if (x.status === 0 || x.status === 401 || x.status === 403 || /html|login/i.test(h)) t.authAt = Date.now();
          }
          t.sent.delete(x);
        }
      };
      const send = X.prototype.send;
      X.prototype.send = function (this: C, ...args: unknown[]) {
        t.sweep();
        t.sent.add(this);
        return send.apply(this, args);
      };
      w.__sapMcpXhr = t;
    }
    // What ended before this wait is dropped now; a logon challenge among it puts this wait on the long way (authAt >= t0).
    w.__sapMcpXhr?.sweep?.();
    /** What the autowaiter still waits on, in words. */
    const pending = (): string => {
      const words: Record<string, string> = {
        xhrWaiter: "a request",
        fetchWaiter: "a request",
        timeoutWaiter: "a timer",
        promiseWaiter: "a promise",
        navigationContainerWaiter: "a navigation",
        UIUpdatesWaiter: "rendering",
        moduleWaiter: "code loading",
        resourceWaiter: "a resource loading",
      };
      try {
        const ws: C[] = sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter")?.getWaiters?.() ?? [];
        const out = new Set<string>();
        for (const m of ws) if (m?.waiter?.isEnabled?.() && m.waiter.hasPending?.()) out.add(words[m.name] ?? "an animation");
        if (out.has("a request") && openRequests() === 0) out.delete("a request");
        if (out.size) return [...out].join(", ");
      } catch {
        /* not known */
      }
      return "work";
    };
    /**
     * What the autowaiter waits on now, in words; its timers with their delay and the first place outside the
     * autowaiter that set them, and the promises it waits on with the place that made them (debugLog).
     */
    const waitedOn = (): string => {
      const out = pending();
      const where = (stack: string): string => {
        const frame = stack
          .split("\n")
          .map((l) => l.trim())
          .find((l) => /^at /.test(l) && !/autowaiter|wrappedSetTimeout|sapMcpSet(?:Timeout|Interval)|resolveStackTrace|_trackPromise|fnWrappedExecutor|WrappedPromise|new Promise \(<anonymous>\)/i.test(l));
        return frame ? frame.replace(/^at /, "").replace(/\(?(?:https?:\/\/[^)\s]*\/)([^/)\s]+?)(?:\?[^:)\s]*)?:(\d+):\d+\)?/, "($1:$2)").slice(0, 120) : "unknown";
      };
      const named: string[] = [];
      try {
        for (const t of timersWaited().slice(0, 3)) named.push(`${t.delay} ms timer set at ${where(t.stack)}`);
        if (out.includes("a promise"))
          for (const block of debugLog("promiseWaiter").split(/\nPromise: Args: /).slice(1, 3)) named.push(`promise made at ${where(/\n ?Stack: ([\s\S]*)$/.exec(block)?.[1] ?? "")}`);
      } catch {
        /* the words alone */
      }
      return named.length ? `${out}; ${named.join("; ")}` : out;
    };
    /** RecordReplay was in the page before this wait: its autowaiter has seen what the page began (atOnce). */
    const had = !!sap.ui.require?.("sap/ui/test/RecordReplay");
    const RR: C = await new Promise((res) => {
      const have = sap.ui.require?.("sap/ui/test/RecordReplay");
      if (have) return res(have);
      try {
        sap.ui.require(["sap/ui/test/RecordReplay"], res, () => res(null));
      } catch {
        res(null);
      }
      setTimeout(() => res(null), 5000);
    });
    const cap = Math.min(o.timeoutMs, 15000);
    const AW: C = RR ? sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter") : null;
    let done = "";
    if (typeof AW?.hasToWait === "function") {
      // The autowaiter polled here as waitForUI5 polls it, not through waitForUI5: a waitForUI5 left running runs on to
      // its timeout, and every waitForUI5 until then fails at once ("already running").
      const start = Date.now();
      let lost = 0;
      /** Since when the hold alone keeps this wait going: it would have ended at each question since (0: not so). */
      let over = 0;
      // A look's wait asks at once (atOnce); every other wait, and every later question, after 100 ms.
      let now = o.atOnce === true && had && !inActHold();
      for (;;) {
        if (!now) await new Promise((r) => setTimeout(r, 100, "TIMEOUT_WAITER_IGNORE"));
        now = false;
        let free = false;
        try {
          free = !AW.hasToWait();
        } catch {
          break;
        }
        // The autowaiter is asked again until the hold after the action is over: work that starts in it (a request, a
        // timer) is then waited for as any (ACT_HOLD_MS).
        const held = inActHold();
        if (free && !held) {
          if (w.__sapMcpXhr) w.__sapMcpXhr.clean = true;
          done = "ok";
          break;
        }
        if (o.diagnose && !why && Date.now() - start >= 500) why = free ? "the hold after an action" : waitedOn();
        // Requests the autowaiter lost: twice in a row nothing else pending, nothing busy, every request ended.
        lost = !free && lostOnly() ? lost + 1 : 0;
        if (lost >= 2 && !held) {
          done = "lost";
          break;
        }
        if (!free && lost < 2) over = 0;
        else if (!over) over = Date.now();
        if (Date.now() - start > cap) {
          done = "out";
          break;
        }
      }
      if (over && (done === "ok" || done === "lost")) heldFor = Date.now() - over;
    } else if (RR?.waitForUI5) {
      try {
        await RR.waitForUI5({ timeout: cap, interval: 100 });
        done = "ok";
      } catch {
        done = "out";
      }
    }
    settled = done === "ok" || done === "lost";
    if (done) how = done === "ok" ? "waitForUI5" : done === "lost" ? "requests and busy state" : `busy state; UI5 still waits on ${pending()}`;
  }
  let quiet = 0;
  let last = "";
  const need = settled ? 1 : 3;
  // A waitForUI5 that ran out used the time up: the busy state still gets its own look (a second), so that a page
  // whose autowaiter never settles (a poll) and that shows nothing busy reads as idle, not as "not settled".
  const deadline = Math.max(t0 + o.timeoutMs, Date.now() + 1000);
  for (;;) {
    last = busyNow();
    quiet = last ? 0 : quiet + 1;
    // Something busy after the hold (a table reading its rows): work ended this wait, not the hold.
    if (last) heldFor = 0;
    if (quiet >= need) return `idle (${how}, ${Date.now() - t0} ms)${o.sayHeld && heldFor > 0 ? ` [held ${heldFor} ms]` : ""}${why ? ` [waited on ${why}]` : ""}`;
    if (last === "busy control") {
      if (busyIds !== sameIds || !sameSince) {
        sameIds = busyIds;
        sameSince = Date.now();
      } else if (Date.now() - sameSince >= SAME_BUSY_MS) return `idle (${how}, ${Date.now() - t0} ms; still shown as busy and not waited for: ${busyIds || "a busy indicator"})`;
    } else sameSince = 0;
    if (Date.now() > deadline) return `busy: ${last === "busy control" && busyIds ? `${busyIds} is busy` : last || "not settled"} after ${Date.now() - t0} ms`;
    await new Promise((r) => setTimeout(r, 150, "TIMEOUT_WAITER_IGNORE"));
  }
}

/**
 * The tables on screen that read as empty only because their rows have not come: still loading (busy, or their OData
 * request out), or not bound yet by an object page's lazy section. Their ids; a look waits for them briefly. With a
 * popup open, only the tables inside it; on an object page, not the ones under its sticky title (they are not shown,
 * and lazy loading skips them).
 */
export function ui5TablesLoading(): string[] {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return [];
  const El = sap.ui.require?.("sap/ui/core/Element");
  const isA = (c: C, t: string) => !!c && typeof c.isA === "function" && c.isA(t);
  const popups = Array.from(document.querySelectorAll(".sapMDialog, .sapMPopover")).filter((e) => (e as HTMLElement).offsetWidth > 0);
  const top = popups[popups.length - 1];
  const out: string[] = [];
  for (const e of Array.from(document.querySelectorAll(".sapMList, .sapUiTable")) as HTMLElement[]) {
    try {
      if (!(e.offsetWidth > 0) || (top && !top.contains(e))) continue;
      const r = e.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight) continue;
      const c: C = El?.getElementById?.(e.id) ?? sap.ui.getCore().byId?.(e.id);
      if (!c) continue;
      const b = c.getBinding?.("items") ?? c.getBinding?.("rows");
      const p = c.getParent?.();
      let opl: C = null;
      let sub = false;
      for (let q = p, i = 0; q && i < 14; q = q.getParent?.(), i++) {
        if (isA(q, "sap.uxap.ObjectPageSubSection")) sub = true;
        if (isA(q, "sap.uxap.ObjectPageLayout")) {
          opl = q;
          break;
        }
      }
      const loading = c.getBusy?.() === true || b?.bPendingRequest === true || ((isA(p, "sap.ui.comp.smarttable.SmartTable") || isA(p, "sap.ui.mdc.Table")) && p.getBusy?.() === true);
      const unloaded = !loading && sub && !b && !(typeof c.getItems === "function" && c.getItems().length) && !c.getBindingContext?.();
      if (!loading && !unloaded) continue;
      // Under the object page's sticky title and anchor bar: not on screen.
      const root: Element | null = opl?.getDomRef?.() ?? null;
      const area = root && !top ? Array.from(root.children).find((k) => k.classList?.contains?.("sapUxAPObjectPageWrapper")) : undefined;
      if (root && area) {
        const ar = area.getBoundingClientRect();
        let covered = ar.top;
        for (const k of Array.from(root.children)) {
          if (k === area) continue;
          const kr = k.getBoundingClientRect();
          if (kr.width > 0 && kr.height > 0 && kr.top <= ar.top + 4 && kr.bottom > covered && kr.bottom < ar.bottom) covered = kr.bottom;
        }
        // Not so in the selected section or one whose heading shows: the view keeps those (ui5Look's covered).
        const sel = opl.getSelectedSection?.() ?? "";
        const kept = (opl.getSections?.() ?? []).some((sec: C) => {
          const sd: Element | null = sec?.getDomRef?.() ?? null;
          return !!sd && sd.contains(e) && (sec.getId?.() === sel || sd.getBoundingClientRect().bottom > covered + 1);
        });
        if (r.bottom <= covered + 8 && !kept) continue;
      }
      out.push(String(c.getId()));
    } catch {
      /* not known: not waited for */
    }
  }
  return out;
}

/**
 * Opens a launchpad app by its intent ("#SalesOrder-manage"): sets the
 * launchpad's hash, as a bookmark of the app does. The page and its origin
 * stay; the launchpad asks before unsaved input is lost, as on any navigation.
 */
export function ui5Open(hash: string): "OK" | "SAME" | "NOSHELL" {
  const sap = (window as C).sap;
  let container: C = null;
  try {
    container = sap?.ui?.require?.("sap/ushell/Container") ?? sap?.ushell?.Container ?? null;
  } catch {
    /* no launchpad */
  }
  if (!container) return "NOSHELL";
  // An address that does not decode (a "%" alone) is compared as it is.
  const decoded = (h: string) => {
    try {
      return decodeURIComponent(h);
    } catch {
      return h;
    }
  };
  if (decoded(location.hash) === decoded(hash)) return "SAME";
  // Held as an action (ui5Idle's ACT_HOLD_MS).
  ((window as C).__sapMcpInput ??= { at: 0 }).at = Date.now();
  location.hash = hash;
  return "OK";
}

/**
 * The app the launchpad shows, and its address: its home page, else the component of the app (none for a Web GUI or
 * Web Dynpro start). `notOpened` compares two of these around an open.
 */
export function ui5CurrentApp(): CurrentApp {
  let home = false;
  let component: string | undefined;
  // Unsaved input the launchpad knows of (its dirty flag): not known is taken as some.
  let dirty = true;
  try {
    type App = { homePage?: boolean; componentInstance?: { getId?: () => string } };
    type Shell = { getService?: (n: string) => { getCurrentApplication?: () => App | undefined }; getDirtyFlag?: () => boolean };
    const container = (window as unknown as { sap?: { ushell?: { Container?: Shell } } }).sap?.ushell?.Container;
    const app = container?.getService?.("AppLifeCycle")?.getCurrentApplication?.();
    home = app?.homePage === true;
    const id = app?.componentInstance?.getId?.();
    if (typeof id === "string" && id) component = id;
    if (typeof container?.getDirtyFlag === "function") dirty = container.getDirtyFlag() === true;
  } catch {
    /* not known */
  }
  return { hash: location.hash, home, dirty, ...(component ? { component } : {}) };
}

export type CurrentApp = { hash: string; home: boolean; dirty: boolean; component?: string };

/**
 * Back in a launchpad: marks the shell's back button when it shows (the
 * driver clicks it). Without one: "HISTORY" when the tab has an earlier
 * launchpad page. When the page before this one in the tab's history is not
 * the launchpad (the app is the first page of the tab: what was there before
 * is about:blank or another site), neither the button nor the history is
 * used, both would leave SAP and lose the session: the home page is opened
 * ("HOME"), or nothing is done on the home page itself ("ATHOME").
 */
export async function ui5Back(attr: string): Promise<"BUTTON" | "HISTORY" | "HOME" | "ATHOME"> {
  const sap = (window as C).sap;
  let container: C = null;
  try {
    container = sap?.ui?.require?.("sap/ushell/Container") ?? sap?.ushell?.Container ?? null;
  } catch {
    /* no launchpad */
  }
  if (!container) return "HISTORY";
  for (const old of Array.from(document.querySelectorAll(`[${attr}]`))) old.removeAttribute(attr);
  // Does one step back in the tab's history leave the launchpad? The browser's own list of this tab's entries
  // says it (the Navigation API lists the entries of this site only: no entry before this one means that the
  // step back goes elsewhere). undefined when the browser has no such list.
  let leaves: boolean | undefined;
  try {
    const nav: C = (window as C).navigation;
    const entries: C[] = nav.entries();
    const prev = entries[nav.currentEntry.index - 1];
    if (!prev) leaves = true;
    else {
      const u = new URL(String(prev.url));
      leaves = u.origin !== location.origin || u.pathname !== location.pathname;
    }
  } catch {
    leaves = undefined;
  }
  const btn = document.getElementById("backBtn");
  const button = !!btn && btn.getBoundingClientRect().width > 0 && (btn as C).checkVisibility?.() !== false;
  if (leaves === undefined) {
    // No list of entries: the launchpad says whether this app is the first one it opened in this tab.
    try {
      // The timeout ends with the answer: a promise left pending holds UI5's autowaiter (ui5Info).
      const nav: C = await new Promise((done, fail) => {
        const t = setTimeout(() => done(null), 2000);
        Promise.resolve(container.getServiceAsync?.("CrossApplicationNavigation")).then(
          (v) => (clearTimeout(t), done(v)),
          (e) => (clearTimeout(t), fail(e)),
        );
      });
      leaves = ((await nav?.isInitialNavigationAsync?.()) ?? nav?.isInitialNavigation?.() ?? false) && !button;
    } catch {
      leaves = false;
    }
  }
  if (leaves) {
    if (/^#?(Shell-home)?$/.test(location.hash)) return "ATHOME";
    location.hash = "#Shell-home";
    return "HOME";
  }
  if (button && btn) {
    btn.setAttribute(attr, "1");
    return "BUTTON";
  }
  return "HISTORY";
}

export interface Ui5Info {
  ui5: boolean;
  version?: string;
  /** A launchpad (sap.ushell) runs in the page. */
  launchpad: boolean;
  user?: string;
  system?: string;
  client?: string;
  /** "#SalesOrder-manage" -> "SalesOrder-manage". */
  intent?: string;
  /** Fiori app id (F1873) or the component name of the app. */
  appId?: string;
  title: string;
  /** Where each fact came from, for the doctor and the report. */
  sources: Record<string, string>;
}

export async function ui5Info(): Promise<Ui5Info> {
  const w = window as C;
  const sap = w.sap;
  const out: Ui5Info = { ui5: !!sap?.ui?.getCore, launchpad: false, title: document.title, sources: {} };
  const set = (k: "user" | "system" | "client" | "appId", v: unknown, src: string) => {
    const s = typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
    if (s && !out[k]) {
      out[k] = s;
      out.sources[k] = src;
    }
  };
  // Its timeout ends with the answer: a promise left pending holds UI5's autowaiter (it waits on every pending promise
  // for up to 1,000 ms), and with it the next wait for UI5 (SAP-205).
  const within = <T>(p: Promise<T> | T, ms: number): Promise<T | undefined> =>
    new Promise<T | undefined>((done, fail) => {
      const t = setTimeout(() => done(undefined), ms);
      Promise.resolve(p).then(
        (v) => (clearTimeout(t), done(v)),
        (e) => (clearTimeout(t), fail(e)),
      );
    });
  const intent = /^#([A-Za-z0-9_]+-[A-Za-z0-9_]+)/.exec(location.hash)?.[1];
  if (intent) out.intent = intent;
  if (!out.ui5) {
    set("client", new URLSearchParams(location.search).get("sap-client"), "URL sap-client");
    return out;
  }
  try {
    out.version = String(sap.ui.version ?? sap.ui.getVersionInfo?.()?.version ?? "");
  } catch {
    /* optional */
  }
  let container: C = null;
  try {
    container = sap.ui.require?.("sap/ushell/Container") ?? sap.ushell?.Container ?? null;
  } catch {
    /* no launchpad */
  }
  if (container) {
    out.launchpad = true;
    try {
      set("user", container.getUser?.()?.getId?.(), "sap.ushell.Container.getUser().getId()");
    } catch {
      /* next */
    }
    try {
      const s = container.getLogonSystem?.();
      set("system", s?.getName?.(), "sap.ushell.Container.getLogonSystem().getName()");
      set("client", s?.getClient?.(), "sap.ushell.Container.getLogonSystem().getClient()");
    } catch {
      /* next */
    }
    try {
      const ui = (await within(container.getServiceAsync?.("UserInfo"), 2000)) as C;
      set("user", ui?.getId?.(), "UserInfo service getId()");
    } catch {
      /* next */
    }
    try {
      const life = (await within(container.getServiceAsync?.("AppLifeCycle"), 2000)) as C;
      const app = life?.getCurrentApplication?.();
      if (app && !app.homePage) {
        const ids = (await within(app.getTechnicalParameter?.("sap-fiori-id"), 2000)) as string[] | undefined;
        set("appId", ids?.[0], "AppLifeCycle sap-fiori-id");
        set("appId", app.componentInstance?.getManifestEntry?.("/sap.app/id"), "app manifest sap.app/id");
      }
    } catch {
      /* next */
    }
  }
  // The launchpad's start-up configuration names the system too.
  try {
    const sys = w["sap-ushell-config"]?.services?.Container?.adapter?.config;
    set("system", sys?.systemProperties?.SID ?? sys?.system, "sap-ushell-config system");
    set("client", sys?.systemProperties?.client ?? sys?.client, "sap-ushell-config client");
    set("user", sys?.id, "sap-ushell-config user id");
  } catch {
    /* next */
  }
  set("client", new URLSearchParams(location.search).get("sap-client"), "URL sap-client");
  if (!out.appId) {
    // A stand-alone app: the first component that is an application.
    try {
      const comps = Object.values(sap.ui.require?.("sap/ui/core/Component")?.registry?.all?.() ?? {}) as C[];
      const app = comps.find((c) => c.getManifestEntry?.("/sap.app/type") === "application" && !/^sap\.ushell/.test(c.getManifestEntry?.("/sap.app/id") ?? ""));
      set("appId", app?.getManifestEntry?.("/sap.app/id"), "component manifest sap.app/id");
    } catch {
      /* optional */
    }
  }
  return out;
}

/**
 * Is this page a logon page? Runs in the top frame, with or without UI5.
 * A logon page shows a password input and either carries the names SAP's
 * logon pages use (the ABAP system logon, the Fiori logon, SAP Identity
 * Authentication, the Java logon), or runs no app at all (no UI5 component,
 * no launchpad). A password field inside a running app is not a logon page:
 * the reader masks it and "set" refuses it.
 */
export function ui5Logon(): boolean {
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const passwords = Array.from(document.querySelectorAll("input[type='password']")).filter(shown);
  if (!passwords.length) return false;
  const known =
    "#LOGIN_FORM, #LOGIN_MAIN, #LOGIN_SUBMIT_BLOCK, #USERNAME_FIELD-inner, #PASSWORD_FIELD-inner, #LOGIN_LINK, #sap-user, #sap-password, [name='sap-user'], [name='sap-password'], form[name='loginForm'], form[name='logonForm'], #logOnForm, #logOnFormSubmit, [name='j_username'], [name='j_password'], #j_username, #j_password";
  if (document.querySelector(known)) return true;
  // biome-ignore lint/suspicious/noExplicitAny: UI5 globals
  const sap = (window as any).sap;
  if (!sap?.ui?.getCore) return true;
  try {
    if (sap.ui.require?.("sap/ushell/Container") ?? sap.ushell?.Container) return false;
    const comps = Object.values(sap.ui.require?.("sap/ui/core/Component")?.registry?.all?.() ?? {});
    return comps.length === 0;
  } catch {
    return true;
  }
}

/**
 * Closes SAPUI5's own barcode scanner dialog (sap.ndc.BarcodeScanner, "Scan a Barcode"), which an Enter on a Scan
 * button next to a field opens (bench 2026-12-06: INV-01, INV-08, INV-09). The tab has no camera; the dialog only
 * asks for a barcode. Closed with the library's closeScanDialog, as its Cancel button does: that runs none of the app's
 * code (its scan handlers, reached through "/callBackHandler" of the library's model, get no result and no
 * "cancelled"). "KEPT" when that is not certain in this SAPUI5 (closeScanDialog or the dialog's afterClose mentions
 * either, or an app listens to afterClose); "NONE" when no such dialog is open. Runs in the browser.
 */
export function ui5CloseScanner(): "NONE" | "CLOSED" | "KEPT" {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return "NONE";
  try {
    const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
    const dialog: C = El?.getElementById?.("sapNdcBarcodeScannerDialog") ?? sap.ui.getCore().byId?.("sapNdcBarcodeScannerDialog");
    if (!dialog?.isOpen?.()) return "NONE";
    const scanner: C = sap.ui.require?.("sap/ndc/BarcodeScanner");
    const close = scanner?.closeScanDialog;
    if (typeof close !== "function" || !dialog.isA?.("sap.m.Dialog")) return "KEPT";
    const runsApp = (f: unknown) => /callBackHandler|cancelled|onFn(Success|Fail)/.test(String(f));
    const after: C[] = dialog.mEventRegistry?.afterClose ?? [];
    if (runsApp(close) || after.length > 1 || after.some((l: C) => runsApp(l?.fFunction))) return "KEPT";
    close.call(scanner);
    return El?.getElementById?.("sapNdcBarcodeScannerDialog")?.isOpen?.() ? "KEPT" : "CLOSED";
  } catch {
    return "KEPT";
  }
}

/** Does SAP Companion's tour lie over the page (ui5Look's NOTE)? Runs in the browser. */
export function companionTour(): boolean {
  return Array.from(document.querySelectorAll(".help4-control-lightbox")).some((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
  });
}

/** Is a dialog or a popover open in this frame? Runs in the browser. */
export function ui5PopupOpen(): boolean {
  const sap = (window as C).sap;
  try {
    const im: C = sap?.ui?.require?.("sap/m/InstanceManager");
    return !!im && ((im.getOpenDialogs?.() ?? []).length > 0 || (im.getOpenPopovers?.() ?? []).length > 0);
  } catch {
    return false;
  }
}

/**
 * Whether `el` is inside the popup on top (the open dialog or popover drawn highest): then no popup covers it. False
 * when no popup is open or the top one does not hold it. Runs in the browser, on the element the action marked.
 */
export function ui5InTopPopup(el: Element): boolean {
  const sap = (window as C).sap;
  try {
    const im: C = sap?.ui?.require?.("sap/m/InstanceManager");
    const open: C[] = [...(im?.getOpenDialogs?.() ?? []), ...(im?.getOpenPopovers?.() ?? [])];
    let top: Element | null = null;
    let z = Number.NEGATIVE_INFINITY;
    for (const p of open) {
      const d: Element | null = p?.getDomRef?.() ?? null;
      if (!d) continue;
      // UI5 sets the z-index on the popup's own element; a later popup with the same one is drawn above.
      const zi = Number.parseInt(getComputedStyle(d).zIndex, 10);
      const at = Number.isNaN(zi) ? 0 : zi;
      if (at >= z) {
        z = at;
        top = d;
      }
    }
    return !!top && top.contains(el);
  } catch {
    return false;
  }
}

/**
 * Whether the object page on screen is open for input: "edit" (its "ui" model says editable, as Fiori elements V2
 * and V4 set it), "display", "popup" when a dialog or popover is open (a question Edit asks: another user's lock,
 * unsaved changes), "none" when no object page says. Runs in the browser.
 */
export function ui5EditState(): "edit" | "display" | "popup" | "none" {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return "none";
  try {
    const im: C = sap.ui.require?.("sap/m/InstanceManager");
    if (im && ((im.getOpenDialogs?.() ?? []).length > 0 || (im.getOpenPopovers?.() ?? []).length > 0)) return "popup";
  } catch {
    /* no instance manager */
  }
  const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
  const reg = El?.registry ?? sap.ui.getCore().mElements;
  const all: C[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
  let state: "edit" | "display" | "none" = "none";
  for (const c of all) {
    try {
      if (!c?.isA?.("sap.uxap.ObjectPageLayout") || !(c.getDomRef?.()?.getBoundingClientRect?.().width > 0)) continue;
      const ui = c.getModel?.("ui");
      const v = ui?.getProperty?.("/editable") ?? ui?.getProperty?.("/isEditable");
      if (v === true) return "edit";
      if (v === false) state = "display";
    } catch {
      /* a page that cannot answer says nothing */
    }
  }
  return state;
}

/**
 * Where an object-page section is after select: "there" when its top is right below the page's sticky title (or the
 * page cannot scroll further that way), "moved" when content drawn since (lazy loading above it) pushed it away and it
 * was scrolled to again, "gone" when it is not on screen. Runs in the browser.
 */
export function ui5SectionPlace(id: string): "there" | "moved" | "gone" {
  const sap = (window as C).sap;
  const El = sap?.ui?.require?.("sap/ui/core/Element") ?? sap?.ui?.core?.Element;
  const sec: C = El?.getElementById ? El.getElementById(id) : sap?.ui?.getCore?.()?.byId?.(id);
  const d: Element | null = sec?.getDomRef?.() ?? null;
  if (!d) return "gone";
  let opl: C = sec;
  for (let i = 0; opl && i < 12 && !opl.isA?.("sap.uxap.ObjectPageLayout"); i++) opl = opl.getParent?.();
  const root: Element | null = opl?.getDomRef?.() ?? null;
  const area = root ? Array.from(root.children).find((k) => (k as Element).classList?.contains?.("sapUxAPObjectPageWrapper")) : undefined;
  if (!root || !area || typeof opl.scrollToSection !== "function") return "there";
  const ar = area.getBoundingClientRect();
  let top = ar.top;
  for (const k of Array.from(root.children)) {
    if (k === area) continue;
    const r = k.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.top <= ar.top + 4 && r.bottom > top && r.bottom < ar.bottom) top = r.bottom;
  }
  const off = d.getBoundingClientRect().top - top;
  const canDown = area.scrollTop + area.clientHeight < area.scrollHeight - 2;
  const canUp = area.scrollTop > 2;
  if (Math.abs(off) <= 40 || (off > 0 && !canDown) || (off < 0 && !canUp)) return "there";
  opl.scrollToSection(id, 0);
  return "moved";
}

/**
 * Does the page hold a document open for change? "open": a draft (its address or a "Discard Draft" button on screen),
 * an object page whose "ui" model says editable (ui5EditState), or the launchpad's dirty flag, whatever dialog is open
 * over it. "none" only on proof that nothing is: the launchpad's home or App Finder, an object page whose "ui" model
 * says not editable, or a list or overview page (a table, a list or a card on screen, and every editable field a filter:
 * in a filter bar or a toolbar, or a dropdown outside a form and a row); with no dialog open but one that only chooses
 * or arranges (a value help, a select dialog, sorting and columns, a menu, a field's own dropdown). "unknown" anywhere
 * else: a freestyle app or a create page may hold input with no draft and no object page. Assessment.editing on a page
 * of UI5 alone: a refusal says that nothing is locked only on "none". Runs in the browser.
 */
export function ui5Editing(): "open" | "none" | "unknown" {
  let decoded = location.hash;
  try {
    decoded = decodeURIComponent(location.hash);
  } catch {
    /* as it is */
  }
  if (/IsActiveEntity=false/i.test(decoded) || /DraftUUID=guid'(?!0{8}-0{4}-0{4}-0{4}-0{12}')[0-9a-f-]{36}'/i.test(decoded)) return "open";
  const sap = (window as C).sap;
  try {
    if (sap?.ushell?.Container?.getDirtyFlag?.() === true) return "open";
  } catch {
    /* no launchpad here */
  }
  const shell = /^#Shell-(?:home|appfinder)(?![\w-])/i.test(decoded);
  if (!sap?.ui?.getCore) return shell ? "none" : "unknown";
  const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
  const reg = El?.registry ?? sap.ui.getCore().mElements;
  const all: C[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
  const is = (c: C, types: readonly string[]): boolean => {
    try {
      return types.some((t) => c?.isA?.(t) === true);
    } catch {
      return false;
    }
  };
  /** The control or one of its parents, up to `depth` levels, is one of `types`. */
  const within = (c: C, types: readonly string[], depth = 40): boolean => {
    try {
      for (let p = c, i = 0; p && i <= depth; p = p.getParent?.(), i++) if (is(p, types)) return true;
    } catch {
      /* no parent */
    }
    return false;
  };
  const POPUP = ["sap.m.Dialog", "sap.m.Popover"];
  // A popup that only chooses or arranges, or a field's own dropdown: the page behind it says whether input is open.
  const CHOOSER = [
    "sap.m.SelectDialogBase",
    "sap.m.SelectDialog",
    "sap.m.TableSelectDialog",
    "sap.ui.comp.valuehelpdialog.ValueHelpDialog",
    "sap.ui.mdc.valuehelp.Dialog",
    "sap.ui.mdc.valuehelp.Popover",
    "sap.m.ViewSettingsDialog",
    "sap.m.P13nDialog",
    "sap.m.p13n.Popup",
    "sap.m.MessagePopover",
    "sap.m.ActionSheet",
    "sap.m.Menu",
    "sap.m.InputBase",
    "sap.m.Select",
  ];
  const LIST = ["sap.m.ListBase", "sap.ui.table.Table", "sap.ui.comp.smarttable.SmartTable", "sap.ui.mdc.Table", "sap.f.Card", "sap.ui.integration.widgets.Card"];
  const FILTER = ["sap.ui.comp.filterbar.FilterBar", "sap.ui.mdc.FilterBar", "sap.ui.mdc.filterbar.FilterBarBase", "sap.fe.core.controls.FilterBar", "sap.m.Toolbar"];
  const FORM = ["sap.ui.layout.form.Form", "sap.ui.layout.form.SimpleForm", "sap.ui.comp.smartform.SmartForm", "sap.m.ListItemBase", "sap.ui.table.Row", "sap.uxap.ObjectPageSection"];
  let display = false;
  let popup = false;
  let list = false;
  let input = false;
  for (const c of all) {
    try {
      // A popup that is open: one that only chooses (or a field's dropdown) leaves the page behind to decide.
      if (is(c, POPUP) && c.isOpen?.() === true && !within(c, CHOOSER, 4)) popup = true;
      if (!(c?.getDomRef?.()?.getBoundingClientRect?.().width > 0) || c.getVisible?.() === false) continue;
      if (/(?:--|::)discard$|::StandardAction::Discard$/i.test(String(c.getId?.() ?? ""))) return "open";
      if (is(c, LIST)) list = true;
      // An editable field that is no filter: input of a document. Fields inside a popup are the popup's.
      if (is(c, ["sap.m.InputBase", "sap.m.Select", "sap.m.StepInput"]) && c.getEditable?.() !== false && c.getEnabled?.() !== false && !within(c, POPUP) && !within(c, FILTER)) {
        if (!is(c, ["sap.m.Select"]) || within(c, FORM)) input = true;
      }
      if (!is(c, ["sap.uxap.ObjectPageLayout"])) continue;
      const ui = c.getModel?.("ui");
      const editable = ui?.getProperty?.("/editable") ?? ui?.getProperty?.("/isEditable");
      if (editable === true) return "open";
      if (editable === false) display = true;
    } catch {
      /* this control says nothing */
    }
  }
  return shell || ((display || (list && !input)) && !popup) ? "none" : "unknown";
}

/**
 * Holds a smart link's navigation straight to its one app, with writes off (SAP-203): UI5 (1.122 and later) asks the
 * smart link's beforeNavigationCallback first (SmartLinkDelegate), and on false opens the popover instead, where its
 * one link is judged by the app it opens, as any link of a popover. `on`: the smart link answers its callback with the
 * hold while its popover is closed (the press's way to a navigation straight to its app), and with the app's own
 * callback once the popover is open (a link of it was pressed). Not `on`: the hold is taken away once that can no
 * longer matter (the popover is open, or a navigation was held), and the addresses held are given. Only on a smart link
 * of UI5's class with a SmartLinkFieldInfo: `ok` false on any other. Runs in the browser.
 */
export function ui5HoldDirect(a: { id: string; on: boolean }): { ok: boolean; held?: string[] } {
  const sap = (window as C).sap;
  try {
    const El = sap?.ui?.require?.("sap/ui/core/Element") ?? sap?.ui?.core?.Element;
    const c: C = El?.getElementById ? El.getElementById(a.id) : sap?.ui?.getCore?.().byId(a.id);
    const info: C = c?.getMetadata?.().getName?.() === "sap.ui.comp.navpopover.SmartLink" ? c.getFieldInfo?.() : null;
    if (info?.getMetadata?.().getName?.() !== "sap.ui.comp.navpopover.SmartLinkFieldInfo") return { ok: false };
    const open = () => {
      try {
        return !!info.getPopover?.()?.isOpen?.();
      } catch {
        return false;
      }
    };
    const current: C = c.getBeforeNavigationCallback;
    if (a.on) {
      if (typeof current === "function" && current.__sapMcpOwn) return { ok: true };
      const mine = Object.prototype.hasOwnProperty.call(c, "getBeforeNavigationCallback");
      const own: C = current;
      const held: string[] = [];
      const hold: C = function (this: C) {
        if (open()) return typeof own === "function" ? own.call(this) : undefined;
        return (info2: C) => {
          held.push(String(info2?.href ?? ""));
          return Promise.resolve(false);
        };
      };
      hold.__sapMcpOwn = own;
      hold.__sapMcpMine = mine;
      hold.__sapMcpHeld = held;
      c.getBeforeNavigationCallback = hold;
      return { ok: true };
    }
    if (typeof current !== "function" || !current.__sapMcpOwn) return { ok: true };
    const held: string[] = current.__sapMcpHeld ?? [];
    if (!open() && !held.length) return { ok: true };
    if (current.__sapMcpMine) c.getBeforeNavigationCallback = current.__sapMcpOwn;
    else delete c.getBeforeNavigationCallback;
    return { ok: true, ...(held.length ? { held: [...held] } : {}) };
  } catch {
    return { ok: false };
  }
}
