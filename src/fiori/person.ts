/**
 * Recording a person in a Fiori tab (SAP-234). A Fiori app sends SAP OData, which names no control, so the steps are
 * read from the page: listeners in each UI5 frame (`ui5PersonEvents`, in capture, passive) note what the person
 * clicks, picks and types, and the control's UI5 class and text, as it happens. They send SAP nothing and change
 * nothing on the page. A `FioriPersonWatch` takes what they noted, reads the screen after each step, and hands each
 * on as an observed step (record/recorder.ts `observe`), which a replay finds again by class, label, popup and the
 * cells of a row (SAP-51).
 *
 *   press    a button, link, tile or a list's row (a grid-table row's action: that row)
 *   set      a field's value once it is left, or on Enter ("enter"); a password field's value is never noted
 *   check    a checkbox, switch, radio button, toggle button, a row's selection box (that row)
 *   combo    an entry picked in a dropdown or combo box, by its text
 *   select   a tab of a tab bar, a grid-table row (a click ticks it)
 *   f4       a field's value-help icon, or F4 in it
 *   key      Enter (no value changed), Escape, Ctrl+S, Ctrl+Enter; the launchpad's Back button is key Back
 *
 * A pick in a field's own list (suggestions, a calendar) is the value the field takes. A click on anything else (a
 * text, a field to type in) is no step. A press on a launchpad page that opens an app is that app's `open`, which a
 * replay starts clean with.
 */
import type { Action, Assessment, ObservedStep, PersonWatcher } from "../core/types.js";
import type { ControlFacts } from "./ui5.js";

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
  /** The control's UI5 class, its own text (a button's, a link's), its button type, the title of the popup it is in. */
  ui5?: string;
  text?: string;
  buttonType?: string;
  popup?: string;
  /** The popup's UI5 class. */
  popupType?: string;
  /** Where it is (as ui5.ts ui5Control reads it for the Fiori rules), and a link's or tile's address. */
  inFooter?: true;
  inFilterBar?: true;
  inValueHelp?: true;
  href?: string;
  language?: string;
}

/**
 * In the page: puts the listeners in once per document ("take" where there are none yet) and gives what they noted
 * since the last take. "stop": the last of it, and the listeners are taken off. Self-contained (Playwright's evaluate).
 */
export function ui5PersonEvents(o: { op: "take" | "stop" }): PageEvent[] {
  const w = window as C;
  const r: C = w.__sapMcpPerson;
  if (o.op === "stop") {
    if (!r) return [];
    for (const [type, f] of r.on) w.removeEventListener(type, f, true);
    delete w.__sapMcpPerson;
    return r.q.splice(0);
  }
  if (r) return r.q.splice(0);
  const sap = w.sap;
  if (!sap?.ui?.getCore) return [];
  const rec: C = { q: [], on: [], vals: new WeakMap(), last: { id: "", kind: "", at: 0 } };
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
    // A double click is one press: the second click of it is not a step of its own.
    const now = Date.now();
    if (e.kind !== "set" && e.kind === rec.last.kind && e.id && e.id === rec.last.id && now - rec.last.at < 350) return;
    rec.last = { id: e.id ?? "", kind: e.kind, at: now };
    rec.q.push(e);
  };
  const typable = (el: C) => !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|reset|file|image|range|color|hidden)$/i.test(String(el.type))));
  /** The field's value, when it differs from the one it had when the person came to it (or at the last step), or from `before`. */
  const commit = (el: C, enter = false, before?: string): boolean => {
    if (!typable(el) || !(rec.vals.has(el) || before !== undefined)) return false;
    const was = rec.vals.has(el) ? rec.vals.get(el) : before;
    const now = String(el.value ?? "");
    const c = controlOf(el);
    if (!c) return false;
    if (now === was) return false;
    rec.vals.set(el, now);
    const pw = String(el.type).toLowerCase() === "password";
    push({ kind: "set", id: c.getId(), ...(pw ? { password: true } : { value: now }), ...(enter ? { enter: true } : {}), ...facts(c) });
    return true;
  };
  const focusin = (ev: C) => {
    if (ev.isTrusted && typable(ev.target)) rec.vals.set(ev.target, String(ev.target.value ?? ""));
  };
  const focusout = (ev: C) => {
    if (ev.isTrusted) commit(ev.target);
  };
  const click = (ev: C) => {
    if (!ev.isTrusted) return;
    const c0 = controlOf(ev.target);
    if (!c0) return;
    // A pick in a field's own list (a dropdown's entries, suggestions, a calendar): the popover's owner is the field.
    let popup: C = null;
    for (let p = c0, i = 0; p && i < 60; p = p.getParent?.(), i++) {
      if (!popup) {
        if (isA(p, "sap.m.Dialog")) break;
        if (isA(p, "sap.m.Popover")) popup = p;
        continue;
      }
      if (isA(p, "sap.m.Dialog")) break;
      if (isA(p, "sap.m.Select") || isA(p, "sap.m.ComboBoxBase")) {
        let item: C = null;
        for (let x = c0; x && x !== p; x = x.getParent?.()) if (isA(x, "sap.ui.core.Item") || isA(x, "sap.m.ListItemBase")) item = item ?? x;
        const text = item ? str(item.getText?.()) || str(item.getTitle?.()) : "";
        if (text) push({ kind: "combo", id: p.getId(), value: text, ...facts(p) });
        // The text the field shows now is the pick's, not a value typed.
        const el = p.getFocusDomRef?.();
        if (typable(el)) setTimeout(() => rec.vals.set(el, String(el.value ?? "")), 0);
        return;
      }
      if (isA(p, "sap.m.InputBase")) {
        // The field takes the value after this click: noted then, as typed.
        const el = p.getFocusDomRef?.();
        if (typable(el)) {
          const before = String(el.value ?? "");
          setTimeout(() => commit(el, false, before), 0);
        }
        return;
      }
    }
    // A value typed and not left yet (a button that keeps the focus in the field): it went before this click.
    const active = ev.target?.ownerDocument?.activeElement;
    if (active && active !== ev.target && typable(active)) commit(active);
    for (let p = c0, i = 0; p && i < 40; p = p.getParent?.(), i++) {
      const id = String(p.getId?.() ?? "");
      // A field's icon: its value help is F4; another (a date picker's calendar) opens what the pick is noted from.
      const field = p.getParent?.();
      if (isA(p, "sap.ui.core.Icon") && isA(field, "sap.m.InputBase")) return /-vhi$/.test(id) ? push({ kind: "f4", id: field.getId(), ...facts(field) }) : undefined;
      // A click into a field, or one that opens a dropdown's list, is no step; nor one on a control that takes none.
      if (isA(p, "sap.m.InputBase") || isA(p, "sap.m.Select") || isA(p, "sap.m.SearchField")) return;
      if (p.getEnabled?.() === false || (p.getEditable?.() === false && (isA(p, "sap.m.CheckBox") || isA(p, "sap.m.RadioButton") || isA(p, "sap.m.Switch")))) return;
      if (isA(p, "sap.m.CheckBox") || isA(p, "sap.m.RadioButton") || isA(p, "sap.m.Switch") || isA(p, "sap.m.ToggleButton")) {
        const row = p.getParent?.();
        if (isA(p, "sap.m.CheckBox") && isA(row, "sap.m.ListItemBase") && row.getModeControl?.() === p) push({ kind: "check", id: row.getId(), value: !row.getSelected?.(), ...facts(row) });
        else {
          const value = isA(p, "sap.m.Switch") ? !p.getState?.() : isA(p, "sap.m.ToggleButton") ? !p.getPressed?.() : isA(p, "sap.m.RadioButton") ? true : !p.getSelected?.();
          push({ kind: "check", id, value, ...facts(p) });
        }
        return;
      }
      if (isA(p, "sap.m.IconTabFilter")) return push({ kind: "select", id, ...facts(p) });
      if (isA(p, "sap.ui.table.RowActionItem")) {
        for (let x = p; x; x = x.getParent?.()) if (isA(x, "sap.ui.table.Row")) return push({ kind: "press", id: x.getId(), ...facts(x) });
        return;
      }
      if (isA(p, "sap.ui.table.Row")) return push({ kind: "select", id, ...facts(p) });
      if (id === "backBtn") return push({ kind: "key", key: "Back" });
      const events = p.getMetadata?.()?.getAllEvents?.() ?? {};
      if (events.press || events.titlePress || events.tap) return push({ kind: "press", id, ...facts(p) });
    }
  };
  const keydown = (ev: C) => {
    if (!ev.isTrusted) return;
    const el = ev.target;
    const mod = ev.ctrlKey || ev.metaKey;
    if (ev.key === "Enter" && !mod && !ev.altKey && !ev.shiftKey) {
      if (!typable(el) || el.tagName === "TEXTAREA") return;
      if (!commit(el, true)) push({ kind: "key", key: "Enter" });
      // What the app makes of it (a token, the field cleared) is no value of the person's.
      setTimeout(() => rec.vals.set(el, String(el.value ?? "")), 0);
      return;
    }
    if (ev.key === "Escape") {
      // Escape takes back what was typed (or closes its dialog): no value of the person's to note when the field is left.
      if (typable(el)) rec.vals.set(el, String(el.value ?? ""));
      return push({ kind: "key", key: "Escape" });
    }
    if (ev.key === "F4" && typable(el)) {
      const c = controlOf(el);
      if (c) {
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
  return [];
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
  /** The events each UI5 frame noted since the last take; "stop": the last of them, and the listeners are taken off. */
  take(op: "take" | "stop"): Promise<PageEvent[]>;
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
 * led to. Steps noted while the server acts on the session (`busy`) are the server's own: not recorded, and the screen
 * is read again after them.
 */
export class FioriPersonWatch implements PersonWatcher {
  private last = "";
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  /** The server acted since the last take: what the page noted until the next take is its own. */
  private serverActed = false;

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
    if (this.stopped) return;
    if (this.busy()) {
      await this.source.take("take");
      this.serverActed = true;
      return;
    }
    const events = await this.source.take("take");
    if (this.serverActed) {
      // Noted during the server's own step and taken after it: its, not the person's. Its screen is the next "before".
      this.serverActed = false;
      this.last = await this.source.look().catch(() => this.last);
      return;
    }
    for (const e of events) await this.step(e);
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
    const control = e.ui5 ? { control: { ui5: e.ui5, ...(e.text && /Button$|Link$|Tile$/.test(e.ui5) ? { label: e.text } : {}), ...(e.popup !== undefined ? { popup: e.popup } : {}) } } : {};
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
    if (!this.busy() && !this.serverActed) for (const e of left) await this.step(e);
    if (this.source.framesSkipped?.()) return "Not recorded: what was done in a Web GUI or Web Dynpro app inside the launchpad. Record that part in its own tab.";
  }
}
