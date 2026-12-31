/**
 * Recording a person in a Fiori tab (SAP-234). A Fiori app sends SAP OData, which names no control, so the steps are
 * read from the page: listeners in each UI5 frame (`ui5PersonEvents`, in capture, passive) note what the person
 * clicks, picks and types, and the control's UI5 class and text, as it happens. They send SAP nothing and change
 * nothing on the page. While the server acts on the tab the driver tells them, and they note nothing (`server`).
 * A `FioriPersonWatch` takes what they noted, reads the screen after each step, and hands each on as an observed
 * step (record/recorder.ts `observe`), which a replay finds again by class, label, popup and the cells of a row
 * (SAP-51).
 *
 *   press    a button, link, tile or a list's row (Enter on a row too; a grid-table row's action: that row)
 *   set      a field's value once it is left, or with Enter or a search field's magnifier ("enter"); a pick in a
 *            filter's field of tokens: the token's text, with Enter. A password field's value is never noted
 *   check    a checkbox, switch, radio button, toggle button (a click, or Space), a row's selection box (that row)
 *   combo    an entry picked in a dropdown or combo box, by its text; one chosen with the arrow keys
 *   select   a tab of a tab bar, a grid-table row (a click on it or its row selector ticks it)
 *   f4       a field's value-help icon, or F4 in a field that has one
 *   key      Enter (no value changed), Escape, Ctrl+S, Ctrl+Enter; the launchpad's Back button is key Back
 *
 * A pick in a field's own list (suggestions, a calendar) is the value the field takes. A click on anything else (a
 * text, empty space, a field to type in, a disabled control) is no step. A press on a launchpad page that opens an
 * app is that app's `open`, which a replay starts clean with.
 */
import type { Action, Assessment, ObservedStep, PersonWatcher } from "../../core/types.js";
import type { ControlFacts } from "./page/types.js";

// biome-ignore lint/suspicious/noExplicitAny: page objects
type C = any;

/** One thing the person did, as the page saw it. */
export interface PageEvent {
  kind: "press" | "set" | "check" | "combo" | "select" | "f4" | "key";
  /** The control's whole UI5 id. */
  id?: string;
  value?: string | boolean;
  key?: string;
  /** A set ended with Enter. */
  enter?: true;
  /** A password field: no value was noted. */
  password?: true;
  /** The control's UI5 class, its own text, its button type, the title of the popup it is in. */
  ui5?: string;
  text?: string;
  /** Its label as the view reader gives it, where its own text is that (a button, a tile, a checkbox). */
  label?: string;
  buttonType?: string;
  popup?: string;
  /** The popup's UI5 class. */
  popupType?: string;
  /** Where it is (as page/control.ts ui5Control reads it for the Fiori rules), and a link's or tile's address. */
  inFooter?: true;
  inFilterBar?: true;
  inValueHelp?: true;
  href?: string;
  language?: string;
  /** Its number in the document's notes: a take passes the last it handed on, and only those are dropped (a take that ran out of time loses none). */
  n?: number;
}

/** What a take answers: the document the notes are of (a new one numbers them anew), and the notes not handed on yet. */
export interface PageNotes {
  doc: string;
  events: PageEvent[];
}

/**
 * In the page: puts the listeners in once per document ("take" where there are none yet) and gives the notes after
 * `ack` (those up to it were handed on); `commit`: a field typed in and not left yet is noted first. "server": the
 * server acts on the tab from now on (`on`) or no more; what the page sees meanwhile is the server's, not noted.
 * "stop": the last notes, and the listeners are taken off. Self-contained (Playwright's evaluate).
 */
export function ui5PersonEvents(o: { op: "take" | "stop" | "server"; ack?: { doc: string; n: number }; on?: boolean; server?: false; commit?: true }): PageNotes {
  // Nothing from outside this function: Playwright sends its text alone.
  /** The listeners take themselves off when no call came for this long (the server ended, or its stop did not reach the page). */
  const ORPHAN_MS = 120_000;
  const w = window as C;
  const r: C = w.__sapMcpPerson;
  const unseen = (x: C): PageEvent[] => {
    if (o.ack && o.ack.doc === x.doc) {
      x.q = x.q.filter((e: C) => e.n > (o.ack?.n ?? 0));
      x.acked = Math.max(x.acked ?? 0, o.ack.n);
    }
    x.seen = Date.now();
    // No action of the server's runs (one that ended without saying so): the person's input is noted again.
    if (o.server === false) x.server = false;
    return x.q.slice();
  };
  if (o.op === "stop" || o.op === "server") {
    if (!r) return { doc: "", events: [] };
    if (o.op === "server") {
      r.seen = Date.now();
      // The server's input from here: a field the person left or typed in before it is noted first. At its end, what
      // its own input left (a field it filled and left, or filled with Enter and kept the focus in) is not the person's.
      r.flush?.(!o.on, true);
      r.server = o.on === true;
      return { doc: r.doc, events: [] };
    }
    r.flush?.(false, true);
    r.off();
    return { doc: r.doc, events: unseen(r) };
  }
  if (r) {
    if (o.commit) {
      if (o.server === false) r.server = false;
      r.flush?.(false, true);
    }
    return { doc: r.doc, events: unseen(r) };
  }
  const sap = w.sap;
  if (!sap?.ui?.getCore) return { doc: "", events: [] };
  const rec: C = { doc: Math.random().toString(36).slice(2, 10), q: [], n: 0, on: [], vals: new WeakMap(), toks: new WeakMap(), last: { id: "", kind: "", at: 0 }, seen: Date.now(), server: false };
  rec.off = () => {
    for (const [type, f] of rec.on) w.removeEventListener(type, f, true);
    if (w.__sapMcpPerson === rec) delete w.__sapMcpPerson;
  };
  const isA = (c: C, t: string) => {
    try {
      return !!c?.isA?.(t);
    } catch {
      return false;
    }
  };
  const byId = (id: string): C => {
    try {
      const El = sap.ui.require?.("sap/ui/core/Element");
      return El?.getElementById?.(id) ?? El?.registry?.get?.(id) ?? sap.ui.getCore?.()?.byId?.(id) ?? null;
    } catch {
      return null;
    }
  };
  const controlOf = (node: C): C => {
    for (let e = node, i = 0; e && i < 80; e = e.parentElement ?? e.getRootNode?.()?.host ?? null, i++) {
      if (!e.getAttribute) continue;
      const id = e.getAttribute("data-sap-ui") || (e.hasAttribute("data-sap-ui") ? e.id : "");
      const c = id ? byId(id === "true" ? e.id : id) : null;
      if (c) return c;
    }
    return null;
  };
  const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
  const popupOf = (c: C): C => {
    for (let p = c, i = 0; p && i < 60; p = p.getParent?.(), i++) if (isA(p, "sap.m.Dialog") || isA(p, "sap.m.Popover")) return p;
    return null;
  };
  const facts = (c: C) => {
    const out: C = {};
    try {
      out.ui5 = String(c.getMetadata?.()?.getName?.() ?? "");
      const text = str(c.getText?.()) || str(c.getTitle?.()) || str(c.getHeader?.()) || str(c.getTooltip_AsString?.());
      if (text) out.text = text;
      // As the view reader names them (view/fiori-screen.ts): a button and a checkbox by their text, a tile by its header and subheader.
      if (isA(c, "sap.m.Button") || isA(c, "sap.m.CheckBox") || isA(c, "sap.m.RadioButton")) out.label = str(c.getText?.()) || str(c.getTooltip_AsString?.());
      else if (isA(c, "sap.m.GenericTile")) out.label = [str(c.getHeader?.()), str(c.getSubheader?.())].filter(Boolean).join(" - ");
      const bt = c.getType?.();
      if (typeof bt === "string" && isA(c, "sap.m.Button")) out.buttonType = bt;
      const href = c.getHref?.() || c.getUrl?.();
      if (typeof href === "string" && href && href !== "#") out.href = href;
      const p = popupOf(c);
      if (p) Object.assign(out, { popup: str(p.getTitle?.()), popupType: String(p.getMetadata?.()?.getName?.() ?? "") });
      for (let x = c, i = 0; x && i < 60; x = x.getParent?.(), i++) {
        const t = String(x.getMetadata?.()?.getName?.() ?? "");
        const xid = String(x.getId?.() ?? "");
        if (x.sParentAggregationName === "footer" || /::FooterBar\b/.test(xid)) out.inFooter = true;
        if (/FilterBar|FilterField|FilterItem|FilterGroupItem/.test(t)) out.inFilterBar = true;
        if (/ValueHelp|valuehelp/.test(t) || /valueHelpDialog|ValueHelpDialog|::FieldValueHelp|-valueHelp/.test(xid)) out.inValueHelp = true;
      }
      const lang = sap.ui.getCore?.()?.getConfiguration?.()?.getLanguage?.();
      if (typeof lang === "string") out.language = lang;
    } catch {
      /* what was read */
    }
    return out;
  };
  const push = (e: C) => {
    // The server's own input is not the person's.
    if (rec.server) return;
    // A double click is one press: the second click of it is not a step of its own.
    const now = Date.now();
    if (e.kind !== "set" && e.kind === rec.last.kind && e.id && e.id === rec.last.id && now - rec.last.at < 350) return;
    rec.last = { id: e.id ?? "", kind: e.kind, at: now };
    rec.q.push({ ...e, n: ++rec.n });
  };
  const typable = (el: C) => !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|reset|file|image|range|color|hidden)$/i.test(String(el.type))));
  /** The tokens of a field of tokens (a filter's), or undefined. */
  const tokensOf = (c: C): C[] | undefined => {
    try {
      const t = c?.getTokens?.();
      return Array.isArray(t) ? t : undefined;
    } catch {
      return undefined;
    }
  };
  /**
   * The field's value, when it differs from the one it had when the person came to it (or at the last step), or from
   * `before`. In a field of tokens, a token made since is the value, as typed with Enter (the text typed is gone).
   */
  const commit = (el: C, enter = false, before?: string): boolean => {
    if (!typable(el) || !(rec.vals.has(el) || before !== undefined)) return false;
    const c = controlOf(el);
    if (!c) return false;
    const toks = tokensOf(c);
    if (toks && rec.toks.has(el)) {
      const had = rec.toks.get(el);
      rec.toks.set(el, toks.length);
      if (toks.length > had) {
        rec.vals.set(el, String(el.value ?? ""));
        for (const t of toks.slice(had)) {
          const text = str(t.getText?.());
          if (text) push({ kind: "set", id: c.getId(), value: text, enter: true, ...facts(c) });
        }
        return true;
      }
    }
    const was = rec.vals.has(el) ? rec.vals.get(el) : before;
    const now = String(el.value ?? "");
    if (now === was) return false;
    rec.vals.set(el, now);
    const pw = String(el.type).toLowerCase() === "password";
    push({ kind: "set", id: c.getId(), ...(pw ? { password: true } : { value: now }), ...(enter ? { enter: true } : {}), ...facts(c) });
    return true;
  };
  /**
   * A field left a moment ago, or picked into: its value now, before any other step (pending); `drop`: the pick that
   * follows gives it.
   */
  const flush = (drop = false) => {
    const p = rec.pending;
    if (!p) return;
    rec.pending = undefined;
    clearTimeout(p.timer);
    if (!drop) commit(p.el, false, p.before);
    else rec.vals.set(p.el, String(p.el.value ?? ""));
  };
  /** The value (and tokens) the field shows now: none of the person's. */
  const keep = (el: C) => {
    rec.vals.set(el, String(el.value ?? ""));
    const toks = tokensOf(controlOf(el));
    if (toks) rec.toks.set(el, toks.length);
  };
  /** The value the field shows once the app has taken in what happened (a token made, a value put back). */
  const settled = (el: C) => setTimeout(() => keep(el), 0);
  /** Can a press of it do something: a control of its own kind, or one the app listens to (a toolbar, an icon, an image only then). */
  const pressable = (p: C): boolean => {
    try {
      if (isA(p, "sap.m.ListItemBase")) {
        const mode = String(p.getParent?.()?.getMode?.() ?? "");
        return String(p.getType?.() ?? "Active") !== "Inactive" || /SingleSelectMaster/.test(mode) || p.getParent?.()?.getIncludeItemInSelection?.() === true;
      }
      if (["sap.m.Button", "sap.m.MenuButton", "sap.m.Link", "sap.m.GenericTile", "sap.m.SegmentedButtonItem"].some((t) => isA(p, t))) return true;
      if (isA(p, "sap.m.ObjectIdentifier")) return p.getTitleActive?.() === true;
      return ["press", "titlePress", "tap"].some((e) => p.hasListeners?.(e) === true);
    } catch {
      return false;
    }
  };
  const toggle = (p: C) => {
    const row = p.getParent?.();
    if (isA(p, "sap.m.CheckBox") && isA(row, "sap.m.ListItemBase") && row.getModeControl?.() === p) return push({ kind: "check", id: row.getId(), value: !row.getSelected?.(), ...facts(row) });
    const value = isA(p, "sap.m.Switch") ? !p.getState?.() : isA(p, "sap.m.ToggleButton") ? !p.getPressed?.() : isA(p, "sap.m.RadioButton") ? true : !p.getSelected?.();
    push({ kind: "check", id: p.getId(), value, ...facts(p) });
  };
  const checkable = (p: C) => isA(p, "sap.m.CheckBox") || isA(p, "sap.m.RadioButton") || isA(p, "sap.m.Switch") || isA(p, "sap.m.ToggleButton");
  /** Does the control take no input now (disabled, or a box that is read-only)? */
  const inert = (p: C) => p.getEnabled?.() === false || (p.getEditable?.() === false && (isA(p, "sap.m.CheckBox") || isA(p, "sap.m.RadioButton") || isA(p, "sap.m.Switch")));
  /** Is a list of the field's own open (its suggestions, its dropdown, its calendar)? */
  const ownListOpen = (c: C): boolean => {
    try {
      const open: C[] = sap.ui.require?.("sap/m/InstanceManager")?.getOpenPopovers?.() ?? [];
      return open.some((p: C) => {
        for (let x = p, i = 0; x && i < 20; x = x.getParent?.(), i++) if (x === c) return true;
        return false;
      });
    } catch {
      return false;
    }
  };
  /** A field whose own popover the click is in (a dropdown's list, suggestions, a calendar), and the popover. */
  const pickedIn = (c0: C): C => {
    let popup: C = null;
    for (let p = c0, i = 0; p && i < 60; p = p.getParent?.(), i++) {
      if (isA(p, "sap.m.Dialog")) return null;
      if (!popup) {
        if (isA(p, "sap.m.Popover")) popup = p;
        continue;
      }
      if (isA(p, "sap.m.Select") || isA(p, "sap.m.InputBase")) return p;
    }
    return null;
  };
  const pick = (owner: C, c0: C) => {
    let item: C = null;
    for (let x = c0; x && x !== owner; x = x.getParent?.()) if (isA(x, "sap.ui.core.Item") || isA(x, "sap.m.ListItemBase")) item = item ?? x;
    const el = owner.getFocusDomRef?.();
    if (isA(owner, "sap.m.Select") || isA(owner, "sap.m.ComboBoxBase")) {
      const text = item ? str(item.getText?.()) || str(item.getTitle?.()) : "";
      if (text) push({ kind: "combo", id: owner.getId(), value: text, ...facts(owner) });
      // The text the field shows now is the pick's, not a value typed or chosen with the keyboard.
      if (typable(el)) settled(el);
      setTimeout(() => rec.vals.set(owner, chosen(owner)), 0);
      return;
    }
    // Suggestions or a calendar: the value the field takes after this click, noted a moment later as typed; in a
    // field of tokens (a filter's), the token the pick made (commit).
    if (!typable(el)) return;
    const before = String(el.value ?? "");
    if (!rec.toks.has(el) && tokensOf(owner)) rec.toks.set(el, tokensOf(owner)?.length ?? 0);
    rec.pending = { el, before, timer: setTimeout(flush, 300) };
  };
  /** What a click (or Space, or Enter on a row) on control `c0` did; `target`, the element it reached. */
  const actOn = (c0: C, target: C, via: "click" | "space" | "enter") => {
    for (let p = c0, i = 0; p && i < 40; p = p.getParent?.(), i++) {
      const id = String(p.getId?.() ?? "");
      // A field's icon: its value help is F4; another (a date picker's calendar) opens what the pick is noted from.
      const field = p.getParent?.();
      if (isA(p, "sap.ui.core.Icon") && isA(field, "sap.m.InputBase")) return /-vhi$/.test(id) && via === "click" ? push({ kind: "f4", id: field.getId(), ...facts(field) }) : undefined;
      // A search field's magnifier: its value, searched for.
      if (isA(p, "sap.m.SearchField")) {
        if (via === "click" && target?.closest?.(`[id="${id}-search"]`)) {
          const el = p.getFocusDomRef?.();
          // The value may have gone just before, as the field was left: that step searches, while it is not handed on.
          const last = rec.q.at(-1);
          if (typable(el) && !commit(el, true)) {
            if (last?.kind === "set" && last.id === id && !last.enter && last.n > (rec.acked ?? 0)) last.enter = true;
            else push({ kind: "set", id, value: String(el.value ?? ""), enter: true, ...facts(p) });
          }
          if (typable(el)) settled(el);
        }
        return;
      }
      // A click into a field, or one that opens a dropdown's list, is no step; nor one on a control that takes none.
      if (isA(p, "sap.m.InputBase") || isA(p, "sap.m.Select")) return;
      if (inert(p)) return;
      if (checkable(p)) return via === "enter" || (via === "space" && isA(p, "sap.m.ToggleButton")) ? undefined : toggle(p);
      if (isA(p, "sap.m.IconTabFilter")) return via === "click" ? push({ kind: "select", id, ...facts(p) }) : undefined;
      if (isA(p, "sap.ui.table.RowActionItem")) {
        for (let x = p; x; x = x.getParent?.()) if (isA(x, "sap.ui.table.Row")) return via === "click" ? push({ kind: "press", id: x.getId(), ...facts(x) }) : undefined;
        return;
      }
      if (isA(p, "sap.ui.table.Row")) return via === "click" ? push({ kind: "select", id, ...facts(p) }) : undefined;
      // A grid table's row selector is drawn outside its row: the row by its place on the screen.
      if (isA(p, "sap.ui.table.Table")) {
        const at = target?.closest?.("[data-sap-ui-rowindex]")?.getAttribute?.("data-sap-ui-rowindex");
        const row = at == null ? null : p.getRows?.()?.[Number(at)];
        return row && via === "click" ? push({ kind: "select", id: row.getId(), ...facts(row) }) : undefined;
      }
      if (id === "backBtn") return via === "click" ? push({ kind: "key", key: "Back" }) : undefined;
      // A button's Space and Enter come as a click of their own: here only a row's Enter.
      if (pressable(p)) return via === "click" || (via === "enter" && isA(p, "sap.m.ListItemBase")) ? push({ kind: "press", id, ...facts(p) }) : undefined;
    }
  };
  const live = () => {
    // Nobody takes the notes any more: the listeners go. Not while the server acts (it said so).
    if (!rec.server && Date.now() - rec.seen > ORPHAN_MS) {
      rec.off();
      return false;
    }
    return true;
  };
  /** A dropdown's chosen entry: one chosen with the keyboard (arrows) is noted when the dropdown is left. */
  const chosen = (c: C) => str(c?.getSelectedItem?.()?.getText?.());
  const focusin = (ev: C) => {
    if (!live() || !ev.isTrusted) return;
    const c = controlOf(ev.target);
    if (typable(ev.target)) {
      rec.vals.set(ev.target, String(ev.target.value ?? ""));
      const toks = tokensOf(c);
      if (toks) rec.toks.set(ev.target, toks.length);
    }
    if (isA(c, "sap.m.Select")) rec.vals.set(c, chosen(c));
  };
  const focusout = (ev: C) => {
    if (!live() || !ev.isTrusted) return;
    // A field left for its own list (a suggestion, a calendar day, a combo box's entry: the mouse leaves it first):
    // its value is noted a moment later, unless that pick gives it, and before any other step.
    if (typable(ev.target)) {
      flush();
      const el = ev.target;
      rec.pending = { el, timer: setTimeout(flush, 400) };
    }
    const c = controlOf(ev.target);
    if (isA(c, "sap.m.Select") && rec.vals.has(c) && chosen(c) && chosen(c) !== rec.vals.get(c)) {
      rec.vals.set(c, chosen(c));
      push({ kind: "combo", id: c.getId(), value: chosen(c), ...facts(c) });
    }
  };
  const click = (ev: C) => {
    if (!live() || !ev.isTrusted) return;
    const c0 = controlOf(ev.target);
    if (!c0) return;
    const owner = pickedIn(c0);
    if (owner) {
      // The field was left for this pick: the pick gives its value.
      flush(rec.pending?.el === owner.getFocusDomRef?.() && rec.pending?.before === undefined);
      return pick(owner, c0);
    }
    flush();
    // A value typed and not left yet (a button that keeps the focus in the field): it went before this click.
    const active = ev.target?.ownerDocument?.activeElement;
    if (active && active !== ev.target && typable(active)) commit(active);
    actOn(c0, ev.target, "click");
  };
  const keydown = (ev: C) => {
    if (!live() || !ev.isTrusted) return;
    flush();
    const el = ev.target;
    const mod = ev.ctrlKey || ev.metaKey;
    const plain = !mod && !ev.altKey && !ev.shiftKey;
    if (!typable(el) && plain && (ev.key === " " || ev.key === "Enter")) {
      // A box ticked with Space, a row opened with Enter: as their click. A button's come as a click.
      const c = controlOf(el);
      if (c && !pickedIn(c)) actOn(c, el, ev.key === " " ? "space" : "enter");
      return;
    }
    if (ev.key === "Enter" && plain) {
      if (!typable(el) || el.tagName === "TEXTAREA") return;
      if (!commit(el, true)) push({ kind: "key", key: "Enter" });
      settled(el);
      return;
    }
    if (ev.key === "Escape") {
      // In a field, Escape that closes its own list or takes back what was typed is no step: a replay has neither, and
      // its Escape would close the dialog instead. Either way the field's value is no value of the person's.
      if (typable(el)) {
        const c = controlOf(el);
        const typed = rec.vals.has(el) && String(el.value ?? "") !== rec.vals.get(el);
        settled(el);
        if (typed || ownListOpen(c)) return;
      }
      return push({ kind: "key", key: "Escape" });
    }
    if (ev.key === "F4" && typable(el)) {
      // Only a field with a value help: F4 does nothing in another.
      const c = controlOf(el);
      if (c && (c.getShowValueHelp?.() === true || el.ownerDocument?.getElementById?.(`${c.getId()}-vhi`))) {
        commit(el);
        push({ kind: "f4", id: c.getId(), ...facts(c) });
      }
      return;
    }
    if (mod && (ev.key === "s" || ev.key === "S" || ev.key === "Enter")) {
      if (typable(el)) commit(el);
      push({ kind: "key", key: ev.key === "Enter" ? "Control+Enter" : "Control+S" });
    }
  };
  // `active`: the field with the focus too, typed in and not left yet: noted (or, with `drop`, its value is no one's step).
  rec.flush = (drop = false, active = false) => {
    flush(drop);
    const el = active ? w.document?.activeElement : null;
    if (typable(el)) drop ? keep(el) : commit(el);
  };
  for (const [type, f] of [
    ["focusin", focusin],
    ["focusout", focusout],
    ["click", click],
    ["keydown", keydown],
  ] as const) {
    w.addEventListener(type, f, { capture: true, passive: true });
    rec.on.push([type, f]);
  }
  w.__sapMcpPerson = rec;
  return { doc: rec.doc, events: [] };
}

/** What a step does, as `sap_act` takes it on Fiori. */
export function actionOf(e: PageEvent): Action {
  const id = e.id ?? "";
  switch (e.kind) {
    case "set":
      return { do: "set", id, value: e.password ? "" : String(e.value ?? ""), ...(e.enter ? { enter: true } : {}) };
    case "check":
      return { do: "check", id, value: e.value === true };
    case "combo":
      return { do: "combo", id, value: String(e.value ?? "") };
    case "key":
      return { do: "key", key: e.key ?? "" };
    case "select":
    case "f4":
    case "press":
      return { do: e.kind, id };
  }
}

/** What the page said of the control, as the Fiori rules read it (risk.ts): advice only, the guard did not decide it. */
export function factsOf(e: PageEvent): ControlFacts | undefined {
  if (!e.id || !e.ui5) return undefined;
  return {
    type: e.ui5,
    id: e.id,
    text: e.text ?? "",
    ...(e.buttonType ? { buttonType: e.buttonType } : {}),
    ...(e.href ? { href: e.href } : {}),
    ...(e.inFooter ? { inFooter: true } : {}),
    ...(e.inFilterBar ? { inFilterBar: true } : {}),
    ...(e.inValueHelp ? { inValueHelp: true } : {}),
    ...(e.popup !== undefined ? { dialog: { type: e.popupType || "sap.m.Dialog", title: e.popup, text: e.popup } } : {}),
  };
}

const intentOf = (view: string): string | undefined => /^FIORI {2}(\S+)/.exec(view)?.[1];
const addressOf = (view: string): string | undefined => view.split("\n").map((l) => /^PAGE .*?\((#.*)\)$/.exec(l)?.[1]).find(Boolean);
/** An app's intent, not a launchpad page (home, spaces, the app finder). */
const APP = /^[A-Za-z0-9_]+-[A-Za-z0-9_]+$/;
const LAUNCHPAD = /^(?:Shell|Launchpad)-/i;
/** Parameters that hold a key to state kept in the session that made them: of no use to another. */
const SESSION_STATE = /^sap-(?:xapp-state|iapp-state|intent-param)=/;

/**
 * A press on a launchpad page (a tile, a link) that opened an app: the open of that app, with its parameters, without
 * the page inside it and the session's state keys. Undefined for any other press.
 */
export function launchpadOpen(before: string, after: string): Action | undefined {
  const from = intentOf(before);
  const to = intentOf(after);
  if (!from || !to || from === to || !LAUNCHPAD.test(from) || !APP.test(to) || LAUNCHPAD.test(to)) return undefined;
  const [hash = "", query = ""] = (addressOf(after) ?? "").split("&/")[0]?.split("?") ?? [];
  const kept = hash === `#${to}` ? query.split("&").filter((p) => p && !SESSION_STATE.test(p)) : [];
  return { do: "open", app: `#${to}${kept.length ? `?${kept.join("&")}` : ""}` };
}

/** What a watch needs of a Fiori tab. */
export interface FioriWatchSource {
  /**
   * The notes of each UI5 frame not handed on yet; "drain": a field typed in and not left yet too; "stop": the last of
   * them, and the listeners are taken off.
   */
  take(op: "take" | "drain" | "stop"): Promise<PageEvent[]>;
  /** The watch ended. */
  end?(): void;
  /** The full view, as `sap_look` reads it whole. */
  look(): Promise<string>;
  /** Resolves once the page is idle again. */
  settle(): Promise<void>;
  rate(action: Action, facts: ControlFacts | undefined, language?: string): Assessment;
  /** True once the tab showed a Web GUI or Web Dynpro app, which these listeners do not see. */
  framesSkipped?(): boolean;
  now?: () => Date;
  /** How often what the page noted is taken, in ms. Default: 250. */
  pollMs?: number;
}

/**
 * Watches a Fiori tab for what a person does: each step the page noted, with the screen before it and the screen it
 * led to. The server's own input is not noted (the driver tells the page while it acts: ui5PersonEvents "server");
 * while the server acts on the session (`busy`) nothing is taken, and the screen is read again after it.
 */
export class FioriPersonWatch implements PersonWatcher {
  private last = "";
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  /** The server acted since the last take: its screen is the next "before". */
  private serverActed = false;
  /** Notes taken, and steps handed on, since the start. */
  private taken = 0;
  private handed = 0;

  constructor(
    private readonly source: FioriWatchSource,
    private readonly busy: () => boolean,
    private readonly emit: (s: ObservedStep) => void | Promise<void>,
  ) {}

  async start(): Promise<void> {
    await this.source.take("take");
    this.last = await this.source.look();
    this.next();
  }

  private next(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.chain = this.chain
        .then(() => this.poll())
        .catch(() => {})
        .finally(() => this.next());
    }, this.source.pollMs ?? 250);
  }

  private async poll(): Promise<void> {
    // While a call of the server's runs, nothing is taken: its action hands on the person's steps before it (drain)
    // and says when it is done (served).
    if (this.stopped || this.busy()) return;
    await this.takeAndStep();
  }

  private async takeAndStep(): Promise<void> {
    await this.steps(await this.source.take("take"));
  }

  private async steps(events: PageEvent[]): Promise<void> {
    this.taken += events.length;
    // The server acted since the last take (served): what the person did after it was done on the screen it left.
    if (this.serverActed) {
      this.serverActed = false;
      this.last = await this.source.look().catch(() => this.last);
    }
    for (const e of events) {
      await this.step(e).catch(() => {});
      this.handed++;
    }
  }

  /**
   * Before an action of the server's: what the person did until now (a field typed in and not left yet too) is handed
   * on, each on the screen it was done on, so it comes before the server's step, not after it on the screen it left.
   * True when there was any, or a take before was still handing steps on: the action was judged on a screen before
   * them, and must not run (surfaces/fiori/driver.ts personAround). With none, nothing is read or waited for.
   */
  drain(): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false);
    const handed = this.handed;
    this.chain = this.chain
      .then(async () => {
        const events = await this.source.take("drain");
        if (events.length) await this.steps(events);
      })
      .catch(() => {});
    return this.chain.then(() => this.taken > handed);
  }

  /** An action of the server's ended: the screen it left is the "before" of what the person does next. */
  served(): void {
    this.serverActed = true;
  }

  private rate(action: Action, e: PageEvent | undefined) {
    try {
      return this.source.rate(action, e && factsOf(e), e?.language).risk;
    } catch {
      return "commit" as const;
    }
  }

  private async step(e: PageEvent): Promise<void> {
    const at = this.source.now?.() ?? new Date();
    const before = this.last;
    let action = actionOf(e);
    const control = e.ui5 ? { control: { ui5: e.ui5, ...(e.label ? { label: e.label } : {}), ...(e.popup !== undefined ? { popup: e.popup } : {}) } } : {};
    const pw = e.password ? { password: true } : {};
    // A value typed and left: nothing went to SAP of its own, and the screen stays the one before.
    if (e.kind === "set" && !e.enter) {
      await this.emit({ action, before, after: before, risk: this.rate(action, e), at, ...control, ...pw });
      return;
    }
    const t0 = Date.now();
    await this.source.settle().catch(() => {});
    const after = await this.source.look().catch(() => "");
    const ms = Date.now() - t0;
    if (after) this.last = after;
    // A tile on a launchpad page that opened an app: that app's open, which a replay starts clean with.
    const open = e.kind === "press" && after ? launchpadOpen(before, after) : undefined;
    if (open) action = open;
    await this.emit({ action, before, ...(after ? { after } : {}), risk: this.rate(action, open ? undefined : e), at, ms, ...(open ? { note: `pressed on the launchpad: recorded as the open of ${String(open.app)}` } : control), ...pw });
  }

  /** Ends the watch once what the page noted has been handed on, and takes the listeners off. */
  async stop(): Promise<string | void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.chain;
    const left = await this.source.take("stop").catch(() => [] as PageEvent[]);
    this.source.end?.();
    if (this.serverActed) this.last = await this.source.look().catch(() => this.last);
    for (const e of left) await this.step(e);
    if (this.source.framesSkipped?.()) return "Not recorded: what was done in a Web GUI or Web Dynpro app inside the launchpad. Record that part in its own tab.";
  }
}
