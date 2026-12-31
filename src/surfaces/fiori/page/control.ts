/** One control by its id of the view: its facts, or its element marked for the driver to act on. Runs in the page. */
import { carriesMatcher, matchNamed } from "../../../core/match.js";
import type { ControlRequest, ControlResult, C, ControlFacts, ColumnSettings } from "./types.js";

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
        // A dialog's or a popover's with none of its own: the labels of those drawn anywhere in it, in order.
        if (d && !btns.length && (isA(p, "sap.m.Popover") || isA(p, "sap.m.Dialog"))) {
          const drawn = Array.from(d.querySelectorAll(".sapMBtn")).map((e) => {
            const b = byId(e.id);
            return text(prop(b, "text") ?? "") || text(b?.getTooltip_AsString?.()) || text((e as HTMLElement).innerText);
          });
          if (drawn.length) f.dialog.contentButtons = drawn;
        }
        // Those the app does not show now, by their place: the Cancel of a dialog in display mode declines nothing.
        const hidden = btns.flatMap((b, i) => (prop(b, "visible") === false ? [i] : []));
        if (hidden.length) f.dialog.hidden = hidden;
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
