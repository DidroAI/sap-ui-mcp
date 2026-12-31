/** Drafts and edit mode, as the page's UI5 models know them. Runs in the page. */
import type { C } from "./types.js";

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
