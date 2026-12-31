/**
 * Development only (SAP-9): every action a captured screen offers, each judged by the guard of its method with
 * SAP_WRITE=off, on the code path the live driver takes, from what the fidelity audit captured. Pure: a
 * capture's files in, items out. extract.ts runs it over a folder of captures and writes the outputs.
 *
 * Each method is judged from what its capture holds, as its driver's `assess` judges it live:
 * - Web GUI: look-full.txt is the full view `assessAction` reads (reader.ts `assess`). The menu entries
 *   (`guardFacts`) and the focused control were not captured: the menu tree comes from the SAP GUI capture
 *   of the same screen (same GUI status, same scripting ids), keys from the DIAG capture's menu; marked "proxy".
 * - SAP GUI: raw.json `hostScreen` is the host's screen read `assess` takes; menu entries, which the driver
 *   asks the host for (describe), come from raw.json `rawComTree`, the same COM objects.
 * - DIAG: raw.json is the decoder's screen model; the driver's `assess` steps are replayed (tableCell,
 *   resolveTarget, greyedRefusal, plainMisuse, untypedKey, assessDiag) on a fresh screen (no cursor moved).
 * - Fiori: raw.json is a UI5 control dump, not the reader's ControlFacts. The facts are rebuilt from it
 *   (fioriFacts); the press handlers' names were not captured, only that a press event has handlers, so each
 *   control is judged twice, without handlers and with handlers that have no name, and is "undetermined"
 *   where the two disagree.
 */
import { decide, policyFromEnv, startGuiTcodes, unknownEffect } from "../../../src/guard/guard.js";
import { ActionError, type Action, type Assessment, type Risk } from "../../../src/core/types.js";
import { isLogonScreen } from "../../../src/guard/words.js";
import type { DiagScreen, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { keyName as diagKeyName } from "../../../src/core/diag-text.js";
import { assessAction as fioriAssess } from "../../../src/surfaces/fiori/risk.js";
import { assess as sapguiAssess } from "../../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../../src/surfaces/sapgui/facts.js";
import { resolveStrict } from "../../../src/surfaces/sapgui/resolve.js";
import { assessDiag, greyedRefusal, noTargetText, resolveTarget, tableCell } from "../../../src/surfaces/diag/index.js";
import { namedControl, plainMisuse, untypedKey } from "../../../src/surfaces/diag/plan.js";
import { assessAction as webguiAssess, keyName as webguiKeyName, parseView, popupButton, questionRefusal } from "../../../src/surfaces/webgui/assess.js";
import { resolveIn } from "../../../src/surfaces/webgui/screen.js";
import { menuSid } from "../../../src/core/ids.js";
import { vkeyNumber } from "../../../src/core/sapgui-keys.js";
import { assessWda, hotkeyPress } from "../../../src/surfaces/webdynpro/assess.js";
import type { WdaControl, WdaPage } from "../../../src/surfaces/webdynpro/page.js";
import { sidTail } from "../../../src/surfaces/webdynpro/risk.js";
import { wdaIds } from "../../../src/surfaces/webdynpro/view.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import type { MenuEntry } from "../../../src/surfaces/webgui/page/menus.js";

export const POLICY = policyFromEnv({ SAP_WRITE: "off" });

export type Method = "webgui" | "sapgui" | "diag" | "fiori" | "webdynpro";

/**
 * What the guard does with the action under SAP_WRITE=off:
 * - runs: it is sent to SAP;
 * - refused-write: rated commit (may write) and refused;
 * - refused-unknown: refused because the server cannot tell what it does (guard.ts unknownEffect);
 * - refused-logoff: it ends the logon (SAP_ALLOW_LOGOFF);
 * - refused-other: refused by another rule of `decide` (command field, transaction lists);
 * - refused-before-guard: the driver's assess throws before `decide` (no such control, greyed out, a key the
 *   method cannot type, Enter on a question popup, save and log off at once);
 * - not-addressable: the method has no action that reaches it (a DIAG menu entry without a key);
 * - undetermined: the capture lacks what decides it (Fiori: the names of the press handlers);
 * - harness-error: this script failed, not the guard.
 */
export type Outcome = "runs" | "refused-write" | "refused-unknown" | "refused-logoff" | "refused-other" | "refused-before-guard" | "not-addressable" | "undetermined" | "harness-error";

export type ItemKind =
  | "system-toolbar-button"
  | "app-toolbar-button"
  | "screen-button"
  | "popup-button"
  | "grid-toolbar-button"
  | "table-cell-button"
  | "key"
  | "menu"
  | "menu-entry"
  | "link"
  | "tab"
  | "checkbox"
  | "radio"
  | "dropdown"
  | "fiori-button"
  | "fiori-link"
  | "fiori-menu-item"
  | "fiori-list-item"
  | "fiori-tile"
  | "fiori-tab"
  | "fiori-pressable"
  | "row";

export interface Verdict {
  outcome: Outcome;
  risk?: Risk;
  reason?: string;
  closes?: boolean;
  refused?: string;
  error?: string;
}

export interface Item extends Verdict {
  method: Method;
  /** ECC or S/4HANA (the s4-* and fiori-* captures). */
  system: "ECC" | "S4";
  screen: string;
  tcode: string;
  program: string;
  dynpro: string;
  screenTitle: string;
  window: string;
  windowTitle: string;
  windowKind: "main" | "popup";
  kind: ItemKind;
  /** The id the action names. */
  id: string;
  text: string;
  tooltip: string;
  fcode?: string;
  vkey?: number;
  /** A menu entry with entries below it: choosing it opens its submenu. */
  opensSubmenu?: boolean;
  /** SAP's SAP name of a screen element (DIAG element name, the scripting id's name). */
  sapName?: string;
  enabled?: boolean;
  action: Action;
  /** live: the live code path from captured facts; proxy: facts borrowed from another method's capture; approx: facts rebuilt. */
  basis: "live" | "proxy" | "approx";
  notes?: string[];
  /** Fiori: the verdict without press handlers and with unnamed ones, when they differ. */
  bounds?: { noHandlers: Verdict; anonymousHandlers: Verdict };
}

export interface Capture {
  method: Method;
  screen: string;
  dir: string;
  meta: Record<string, unknown>;
  raw: unknown;
  full?: string;
  /** Web GUI: the menu entries the live page held (extractMenus), captured since 2026-12-16. */
  menus?: MenuEntry[];
  /** Fiori: the reader's own ControlFacts of each pressable control (ui5Control "facts"), captured since 2026-12-16. */
  facts?: { language?: string; facts: Record<string, ControlFacts> };
}

// ---- the guard --------------------------------------------------------------------------

/** The verdict of `decide` with SAP_WRITE=off on what `assess` gave, or what `assess` threw. */
export function judge(action: Action, assess: () => Assessment, fiori = false): Verdict {
  let a: Assessment;
  try {
    a = assess();
  } catch (e) {
    if (e instanceof ActionError) return { outcome: "refused-before-guard", error: oneLine(e.message) };
    return { outcome: "harness-error", error: oneLine((e as Error).stack ?? String(e)) };
  }
  const v = decide(POLICY, action, a, false, fiori);
  const base: Verdict = { outcome: "runs", risk: a.risk, reason: oneLine(a.reason), ...(a.closes ? { closes: true } : {}) };
  if (v.run) return base;
  const outcome: Outcome = a.closes ? "refused-logoff" : a.risk !== "commit" ? "refused-other" : unknownEffect(a) ? "refused-unknown" : "refused-write";
  return { ...base, outcome, refused: oneLine(v.refused).slice(0, 300) };
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clean = (s: unknown) => (typeof s === "string" ? s : "").replace(/\s+/g, " ").trim();

/** A button's words without the key it names and the reader's notes: "Save   (Ctrl+S)" -> "Save". */
export function plain(s: string): string {
  return clean(s)
    .replace(/\s*\(behind ">>"\)\s*$/, "")
    .replace(/\s*\(greyed out[^)]*\)\s*$/, "")
    .replace(/\s*\(\(?(?:(?:Shift|Ctrl|Control|Alt|Strg|Umsch)\+)*(?:F\d{1,2}|Enter|Esc|Escape|PageUp|PageDown|Page Up|Page Down|[A-Z0-9])\)?\)\s*$/i, "")
    .trim();
}

/** The standard keys judged on every screen, besides those a button or the DIAG keys line names. */
const STANDARD_KEYS = [0, 1, 2, 3, 4, 8, 11, 12, 15];

/** The keys of a screen: the standard ones, the toolbar buttons' btn[N] (N a virtual key), the DIAG keys line. */
export function screenKeys(...sets: Iterable<number>[]): number[] {
  const out = new Set<number>(STANDARD_KEYS);
  for (const s of sets) for (const n of s) if (n >= 0 && n <= 99) out.add(n);
  return [...out].sort((a, b) => a - b);
}

// ---- Web GUI ----------------------------------------------------------------------------

export interface ScreenHead {
  tcode: string;
  program: string;
  dynpro: string;
  title: string;
}

/** Menu entries for Web GUI's guard, from the SAP GUI capture of the same screen (and keys from DIAG's menu). */
export function menusFromSapgui(sapRaw: unknown, diagRaw: unknown): MenuEntry[] {
  const nodes = sapguiMenus(sapRaw);
  const keys = new Map<string, number>();
  const main = (diagRaw as DiagScreen | undefined)?.windows?.[0];
  const walk = (entries: DiagWindow["menus"], at: number[]) => {
    for (const m of entries) {
      const path = [...at, m.path[m.path.length - 1] ?? 0];
      if (m.vkey !== undefined) keys.set(`wnd[0]/mbar/${path.map((p) => `menu[${p - 1}]`).join("/")}|${clean(m.text)}`, m.vkey);
      walk(m.children, path);
    }
  };
  if (main) walk(main.menus, []);
  return nodes
    .filter((n) => clean(n.text))
    .map((n) => {
      const vk = keys.get(`${n.id}|${clean(n.text)}`);
      let key = "";
      if (vk !== undefined) {
        try {
          key = webguiKeyName(diagKeyName(vk));
        } catch {
          key = "";
        }
      }
      return { sid: n.id, text: clean(n.text), key, ...(n.changeable === false ? { disabled: true as const } : {}) };
    });
}

/** The header line of a full view. */
export function viewHead(view: string): ScreenHead {
  const first = view.split("\n", 1)[0] ?? "";
  const win = /^WINDOW wnd\[0\]\s+"(.*)"$/m.exec(view);
  return {
    tcode: /^TRANSACTION (\S+)/.exec(first)?.[1] ?? "",
    program: /PROGRAM (\S+)/.exec(first)?.[1] ?? "",
    dynpro: /SCREEN (\S+)/.exec(first)?.[1] ?? "",
    title: win?.[1] ?? "",
  };
}

/** The logon language of a Web GUI page, from its address (sap-language=EN). */
export function urlLanguage(url: unknown): string | undefined {
  return /[?&]sap-language=([A-Za-z-]+)/.exec(typeof url === "string" ? url : "")?.[1];
}

interface WebguiInput {
  screen: string;
  system: "ECC" | "S4";
  view: string;
  language: string | undefined;
  menus: MenuEntry[];
  menusFrom: string | undefined;
  /** The menu entries come from this screen's own page (extractMenus), not from another method's capture. */
  menusLive?: boolean;
  keys: number[];
  /** SAP names of checkboxes and radio buttons that have a function code (from the DIAG capture). */
  fcodeBoxes: Map<string, string>;
}

/** reader.ts `assess`, without the page: the id resolved as `act` resolves it, Enter on a question popup refused. */
export function webguiJudge(view: string, menus: MenuEntry[], language: string | undefined, action: Action): Verdict {
  return judge(action, () => {
    if (action.do === "key") {
      const raw = action.key ?? action.value;
      const hit = typeof raw === "number" || typeof raw === "string" ? popupButton(view, raw) : undefined;
      if (hit?.asksDefault) throw new ActionError(questionRefusal(hit));
    }
    const resolved = action.id ? { ...action, id: menuSid(String(action.id)) ?? resolveIn(view, String(action.id)) } : action;
    return webguiAssess(resolved, view, menus, { language });
  });
}

export function webguiItems(input: WebguiInput): Item[] {
  const { view, menus, language } = input;
  const head = viewHead(view);
  const windows = parseView(view);
  const top = Math.max(0, ...windows.map((w) => w.number));
  const out: Item[] = [];
  const notes = [
    ...(input.menusFrom ? [`menu entries from ${input.menusFrom}`] : ["menu entries not captured: none passed to the guard"]),
    "focused control not captured",
    ...(language ? [] : ["logon language not found in the capture"]),
  ];
  const base = (w: { number: number; title: string }) => ({
    method: "webgui" as const,
    system: input.system,
    screen: input.screen,
    tcode: head.tcode,
    program: head.program,
    dynpro: head.dynpro,
    screenTitle: head.title,
    window: `wnd[${w.number}]`,
    windowTitle: w.title,
    windowKind: w.number === 0 ? ("main" as const) : ("popup" as const),
  });
  for (const w of windows) {
    for (const c of w.controls) {
      const id = c.id;
      const words = c.text;
      let kind: ItemKind | undefined;
      let action: Action | undefined;
      const fcode = /\/btn(&[^/[\]]+|%[^/[\]]+)$/.exec(id)?.[1] ?? /\/shell\/([&%][^/[\]]+)$/.exec(id)?.[1];
      const vk = /^wnd\[\d+\]\/tbar\[\d\]\/btn\[(\d+)\]$/.exec(id)?.[1];
      const sapName = /\/(?:btn|chk|rad|cmb)([A-Z%][^/[\]]*)$/.exec(id)?.[1];
      if (c.kind === "button") {
        kind = /html\[\d+\]$/.test(id) ? "link" : w.number > 0 && !/\/shell\//.test(id) ? "popup-button" : /\/tbar\[0\]\//.test(id) ? "system-toolbar-button" : /\/tbar\[1\]\//.test(id) ? "app-toolbar-button" : /\/shell(cont)?\//.test(id) || /\/tbar\/|\/shell\/[&%]/.test(id) ? "grid-toolbar-button" : /\/tbl[^/]*\//.test(id) ? "table-cell-button" : "screen-button";
        action = { do: "press", id };
      } else if (c.kind === "link") {
        kind = "link";
        action = { do: "click", id };
      } else if (c.kind === "tab") {
        kind = "tab";
        action = { do: "select", id };
      } else if (c.kind === "menu") {
        kind = "menu-entry";
        action = { do: "select", id };
      } else if ((c.kind === "checkbox" || c.kind === "radio") && sapName && input.fcodeBoxes.has(sapName)) {
        kind = c.kind;
        action = c.kind === "checkbox" ? { do: "check", id, value: true } : { do: "select", id };
      }
      if (!kind || !action) continue;
      const enabled = !/\(greyed out/.test(words);
      const v = webguiJudge(view, menus, language, action);
      const bf = fcode ?? (sapName ? input.fcodeBoxes.get(sapName) : undefined);
      out.push({
        ...base(w),
        kind,
        id,
        text: plain(words),
        tooltip: "",
        ...(bf ? { fcode: bf } : {}),
        ...(vk !== undefined ? { vkey: Number(vk) } : {}),
        ...(sapName ? { sapName } : {}),
        enabled,
        action,
        ...v,
        basis: "live",
        notes,
      });
    }
    // The menu bar's top menus, then their entries (proxy).
    if (w.number === 0) {
      const bar = w.controls.find((c) => c.kind === "menubar");
      const tops = bar ? [...bar.text.matchAll(/([^,{]+?)\s*\{(menu\[\d+\])\}/g)] : [];
      const own = new Set(menus.map((m) => m.sid));
      for (const t of tops) {
        const sid = `wnd[0]/mbar/${t[2]}`;
        if (own.has(sid)) continue;
        const action: Action = { do: "select", id: sid };
        out.push({ ...base(w), kind: "menu", id: sid, text: clean(t[1]), tooltip: "", action, ...webguiJudge(view, menus, language, action), basis: "live", notes });
      }
      for (const m of menus) {
        const action: Action = { do: "select", id: m.sid };
        const depth = m.sid.split("/menu[").length - 1;
        out.push({
          ...base(w),
          kind: depth === 1 ? "menu" : "menu-entry",
          id: m.sid,
          text: m.text,
          tooltip: "",
          ...(m.key ? { vkey: vkeyNumber(m.key.replace(/_/g, "+").replace(/^CTRL/, "Control")) ?? -1 } : {}),
          enabled: !m.disabled,
          ...(menus.some((x) => x.sid.startsWith(`${m.sid}/`)) ? { opensSubmenu: true } : {}),
          action,
          // actions/menus.ts chooseMenu: an entry the page greys out (or one below a greyed menu) is refused before any click.
          // Proxy menus too: SAP GUI's menu tree of the same screen carries the same GUI status (Changeable false for
          // the functions it excludes). The live Web GUI pages of 2026-12-16 grey the same entries on the same screens
          // (SU01 Rename, SE11 Add to Pool of Inactive Objects, KO03 Add to Transport, CO03 Deallocate...).
          ...(menus.some((g) => g.disabled && (g.sid === m.sid || m.sid.startsWith(`${g.sid}/`)))
            ? { outcome: "refused-before-guard" as const, error: `menu entry ${m.sid} "${m.text}" is greyed out${input.menusLive ? "" : " in the SAP GUI capture of this screen"}: the act refuses it (actions/menus.ts)` }
            : webguiJudge(view, menus, language, action)),
          basis: input.menusLive ? "live" : "proxy",
          notes,
        });
      }
    }
  }
  // Keys go to the topmost window.
  const tw = windows.find((w) => w.number === top) ?? { number: 0, title: head.title };
  for (const n of input.keys) {
    const action: Action = { do: "key", key: n };
    const button = windows.find((w) => w.number === top)?.controls.find((c) => c.kind === "button" && new RegExp(`/tbar\\[[01]\\]/btn\\[${n}\\]$`).test(c.id));
    out.push({ ...base(tw), kind: "key", id: `key ${n}`, text: diagKeyName(n), tooltip: button ? plain(button.text) : "", vkey: n, action, ...webguiJudge(view, menus, language, action), basis: "live", notes });
  }
  return out;
}

// ---- SAP GUI ----------------------------------------------------------------------------

interface ComNode {
  id?: string;
  type?: string;
  name?: string;
  text?: string;
  tooltip?: string;
  changeable?: boolean;
  children?: ComNode[];
}

/** The menu entries of the COM tree, as the host's describe gives one (ps/host-lib.ps1 Op-Describe). */
export function sapguiMenus(raw: unknown): (Control & { depth: number })[] {
  const out: (Control & { depth: number })[] = [];
  const walk = (n: ComNode) => {
    if (n.type === "GuiMenu" && n.id) {
      out.push({ id: n.id, type: "GuiMenu", name: n.name ?? "", text: n.text ?? "", tip: n.tooltip ?? "", changeable: n.changeable ?? true, depth: n.id.split("/menu[").length - 1 });
    }
    for (const c of n.children ?? []) walk(c);
  };
  for (const w of ((raw as { rawComTree?: { windows?: ComNode[] } })?.rawComTree?.windows ?? [])) walk(w);
  return out;
}

/** surfaces/sapgui/driver.ts `assess` without the host: the target as `strict` finds it, a menu entry as describe gives it. */
export function sapguiJudge(screen: Screen, menus: Control[], action: Action): Verdict {
  return judge(action, () => {
    if (isLogonScreen(screen.program, screen.screen)) throw new ActionError("logon screen");
    let target: Control | undefined;
    if (typeof action.id === "string" && action.id.trim()) {
      const r = resolveStrict(screen, action.id);
      if ("several" in r) throw new ActionError(`"${action.id}" names several controls: ${r.several.join(", ")}`);
      const entry = action.id.startsWith("wnd[") ? menus.find((m) => m.id === action.id) : undefined;
      // As the driver describes a menu entry: with the menus above it, nearest first (surfaces/sapgui/reader.ts target).
      const above = entry ? menus.filter((m) => entry.id.startsWith(`${m.id}/`)).sort((a, b) => b.id.length - a.id.length).map((m) => m.text ?? "") : [];
      target = "control" in r ? r.control : entry ? { ...entry, ...(above.length ? { above } : {}) } : undefined;
    }
    return sapguiAssess(screen, action, target);
  });
}

export function sapguiItems(input: { screen: string; system: "ECC" | "S4"; raw: unknown; keys: number[]; fcodeBoxes: Map<string, string> }): Item[] {
  const screen = (input.raw as { hostScreen: Screen }).hostScreen;
  const menus = sapguiMenus(input.raw);
  const out: Item[] = [];
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  const base = (w: { id: string; title: string }) => ({
    method: "sapgui" as const,
    system: input.system,
    screen: input.screen,
    tcode: screen.transaction,
    program: screen.program,
    dynpro: screen.screen,
    screenTitle: main?.title ?? "",
    window: w.id,
    windowTitle: w.title,
    windowKind: w.id === "wnd[0]" ? ("main" as const) : ("popup" as const),
  });
  const push = (w: { id: string; title: string }, kind: ItemKind, c: { id: string; text: string; tip: string }, action: Action, extra: Partial<Item> = {}) => {
    out.push({ ...base(w), kind, id: c.id, text: plain(c.text), tooltip: plain(c.tip), ...extra, action, ...sapguiJudge(screen, menus, action), basis: "live" });
  };
  for (const w of screen.windows) {
    for (const c of w.controls) {
      const name = /\/(?:btn|chk|rad|cmb)([A-Z%][^/[\]]*)$/.exec(c.id)?.[1];
      const vk = /^wnd\[\d+\]\/tbar\[\d\]\/btn\[(\d+)\]$/.exec(c.id)?.[1];
      const enabled = c.changeable !== false;
      if (c.type === "GuiButton") {
        const kind: ItemKind = /\/tbar\[0\]\//.test(c.id) ? "system-toolbar-button" : /\/tbar\[1\]\//.test(c.id) ? "app-toolbar-button" : w.id !== "wnd[0]" ? "popup-button" : /\/tbl[^/]*\//.test(c.id) ? "table-cell-button" : "screen-button";
        push(w, kind, { id: c.id, text: c.text ?? "", tip: c.tip ?? "" }, { do: "press", id: c.id }, { ...(vk !== undefined ? { vkey: Number(vk) } : {}), ...(name ? { sapName: name } : {}), enabled });
      } else if (c.type === "GuiTab") {
        push(w, "tab", { id: c.id, text: c.text ?? "", tip: c.tip ?? "" }, { do: "select", id: c.id }, { fcode: c.name, enabled });
      } else if ((c.type === "GuiCheckBox" || c.type === "GuiRadioButton") && name && input.fcodeBoxes.has(name)) {
        const kind: ItemKind = c.type === "GuiCheckBox" ? "checkbox" : "radio";
        const action: Action = kind === "checkbox" ? { do: "check", id: c.id, value: true } : { do: "select", id: c.id };
        push(w, kind, { id: c.id, text: c.text ?? "", tip: c.tip ?? "" }, action, { sapName: name, fcode: input.fcodeBoxes.get(name) ?? "", enabled });
      } else if (c.type === "GuiShell" && c.buttons?.length) {
        for (const b of c.buttons) {
          if (!b.id || (!b.text && !b.tip)) continue;
          push(w, "grid-toolbar-button", { id: `${c.id}/${b.id}`, text: b.text, tip: b.tip }, { do: "toolbar", id: c.id, button: b.id }, { fcode: b.id, notes: [`toolbar button type ${b.type ?? "unknown"}; its menu entries were not captured`] });
        }
      }
    }
  }
  const mw = { id: "wnd[0]", title: main?.title ?? "" };
  for (const m of menus) {
    if (!clean(m.text)) continue;
    const sub = menus.some((x) => x.id.startsWith(`${m.id}/`) && clean(x.text));
    push(mw, m.depth === 1 ? "menu" : "menu-entry", { id: m.id, text: m.text ?? "", tip: m.tip ?? "" }, { do: "select", id: m.id }, { enabled: m.changeable !== false, ...(sub ? { opensSubmenu: true } : {}), notes: ["menu entry from rawComTree, as the host's describe gives it"] });
  }
  const activeWindow = screen.windows.find((w) => w.id === (screen.activeWindow ?? "wnd[0]"));
  const active = activeWindow ?? mw;
  for (const n of input.keys) {
    const b = activeWindow?.controls.find((c) => c.type === "GuiButton" && new RegExp(`/tbar\\[[01]\\]/btn\\[${n}\\]$`).test(c.id));
    const action: Action = { do: "key", key: n };
    out.push({ ...base(active), kind: "key", id: `key ${n}`, text: diagKeyName(n), tooltip: b ? plain(b.tip ?? b.text ?? "") : "", vkey: n, action, ...sapguiJudge(screen, menus, action), basis: "live" });
  }
  return out;
}

// ---- DIAG -------------------------------------------------------------------------------

/** surfaces/diag/index.ts DiagDriver.assess on a fresh screen: no cursor moved by the agent, no key sent before. */
export function diagJudge(s: DiagScreen, given: Action): Verdict {
  return judge(given, () => {
    const action = tableCell(s, given);
    const target = resolveTarget(s, action);
    if (!target && /^(set|focus|check|click|dblclick|press|select|f4)$/.test(action.do) && !((action.row !== undefined || action.node !== undefined) && namedControl(s, action.id)))
      throw new ActionError(noTargetText(s, String(action.id ?? action.name ?? "")));
    const grey = greyedRefusal(s, action, target);
    if (grey) throw new ActionError(grey);
    const misuse = target && !((action.row !== undefined || action.node !== undefined) && namedControl(s, action.id)) ? plainMisuse(action, target) : undefined;
    if (misuse) throw new ActionError(misuse);
    const vkey = action.do === "key" ? vkeyNumber(action.key ?? action.value) : target?.kind === "key" ? target.key.vkey : undefined;
    const untyped = vkey === undefined ? undefined : untypedKey(vkey);
    if (untyped) throw new ActionError(untyped);
    return assessDiag(s, action, target, {});
  });
}

/** SAP names of the checkboxes and radio buttons that carry a function code, by name: what DIAG alone sees. */
export function diagFcodeBoxes(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const w of (raw as DiagScreen | undefined)?.windows ?? []) for (const e of w.elements) if ((e.kind === "checkbox" || e.kind === "radio") && e.fcode && e.name) out.set(e.name, e.fcode);
  return out;
}

/** The virtual keys the DIAG capture shows: toolbar and keys line of every window, menu entries with a key. */
export function diagKeys(raw: unknown): number[] {
  const out = new Set<number>();
  for (const w of (raw as DiagScreen | undefined)?.windows ?? []) for (const k of [...w.toolbar, ...w.keys]) out.add(k.vkey);
  return [...out];
}

export function diagItems(input: { screen: string; system: "ECC" | "S4"; raw: unknown; keys: number[] }): Item[] {
  const s = input.raw as DiagScreen;
  const out: Item[] = [];
  const main = s.windows[0];
  const activeIndex = s.windows.length - 1;
  const base = (w: DiagWindow) => ({
    method: "diag" as const,
    system: input.system,
    screen: input.screen,
    tcode: s.session.tcode ?? "",
    program: main?.program ?? "",
    dynpro: main?.dynpro ?? "",
    screenTitle: main?.title ?? "",
    window: `wnd[${w.index}]`,
    windowTitle: w.title,
    windowKind: w.modal ? ("popup" as const) : ("main" as const),
  });
  const notes = (w: DiagWindow, i: number) => (i === activeIndex ? undefined : [`behind the popup: the DIAG method acts on the active window only`]);
  s.windows.forEach((w, i) => {
    const n = notes(w, i);
    const push = (kind: ItemKind, id: string, text: string, tooltip: string, action: Action, extra: Partial<Item> = {}) =>
      out.push({ ...base(w), kind, id, text: plain(text), tooltip: plain(tooltip), ...extra, action, ...diagJudge(s, action), basis: "live", ...(n ? { notes: n } : {}) });
    for (const k of w.toolbar) push(w.modal ? "popup-button" : "app-toolbar-button", `btn[${k.vkey}]`, k.text, k.tooltip, { do: "press", id: `btn[${k.vkey}]` }, { vkey: k.vkey, enabled: k.enabled });
    for (const e of w.elements) {
      if (e.hidden) continue;
      const id = e.fcode ? `{${e.fcode}}` : e.name || `@${e.row},${e.col}`;
      const extra: Partial<Item> = { ...(e.fcode ? { fcode: e.fcode } : {}), ...(e.name ? { sapName: e.name } : {}), enabled: e.input || e.kind === "button" };
      if (e.kind === "button") push(w.modal ? "popup-button" : "screen-button", id, e.text, e.tooltip ?? "", { do: "press", id }, extra);
      else if (e.kind === "checkbox" && e.fcode) push("checkbox", e.name || id, e.text, e.tooltip ?? "", { do: "check", id: e.name || id, value: true }, extra);
      else if (e.kind === "radio" && e.fcode) push("radio", e.name || id, e.text, e.tooltip ?? "", { do: "select", id: e.name || id }, extra);
      else if (e.kind === "dropdown" && e.fcode) push("dropdown", e.name || id, e.label ?? e.text, e.tooltip ?? "", { do: "combo", id: e.name || id, key: "1" }, { ...extra, notes: [...(n ?? []), "a choice judged with the key 1"] });
      else if (e.kind === "other" && e.fcode) push(w.modal ? "popup-button" : "screen-button", id, e.text, e.tooltip ?? "", { do: "press", id }, { ...extra, notes: [...(n ?? []), `element type ${e.etype}`] });
    }
    for (const ts of w.tabstrips) for (const t of ts.tabs) push("tab", t.fcode ? `{${t.fcode}}` : t.name, t.text, "", { do: "select", id: t.fcode ? `{${t.fcode}}` : t.name }, { fcode: t.fcode, sapName: t.name });
    for (const t of w.tables) {
      for (const r of t.rows) {
        r.cells.forEach((cell, ci) => {
          if (!cell || cell.hidden || (cell.kind !== "button" && cell.kind !== "other")) return;
          const col = t.columns.find((c) => c.index === ci);
          if (!col) return;
          const id = `${col.name}[${r.index}]`;
          push("table-cell-button", id, cell.text, "", { do: "press", id }, { sapName: col.name, ...(cell.fcode ? { fcode: cell.fcode } : {}) });
        });
      }
    }
    for (const c of w.controls) {
      for (const b of c.buttons ?? []) {
        const label = clean(b.text) || clean(b.tooltip);
        if (!label) continue;
        push("grid-toolbar-button", `${c.container ?? c.id}/${b.fcode}`, b.text, b.tooltip, { do: "toolbar", id: c.container ?? String(c.id), button: label }, { fcode: b.fcode, enabled: b.enabled });
      }
    }
    if (i === 0) {
      const walk = (entries: DiagWindow["menus"], depth: number) => {
        for (const m of entries) {
          if (m.separator || !clean(m.text)) continue;
          const id = `mbar/${m.path.join(".")}`;
          const kind: ItemKind = depth === 0 ? "menu" : "menu-entry";
          const common = { ...base(w), kind, id, text: plain(m.text), tooltip: "", enabled: m.enabled, ...(m.children.some((x) => !x.separator && clean(x.text)) ? { opensSubmenu: true } : {}), basis: "live" as const };
          if (m.vkey !== undefined) {
            const action: Action = { do: "key", key: m.vkey };
            out.push({ ...common, vkey: m.vkey, action, ...diagJudge(s, action), notes: ["a menu entry runs with its key on the DIAG method (menuView): judged as that key"] });
          } else {
            out.push({ ...common, action: { do: "select", id }, outcome: "not-addressable", notes: ["the DIAG method chooses a menu entry only by its key, and this one has none"] });
          }
          walk(m.children, depth + 1);
        }
      };
      walk(w.menus, 0);
    }
  });
  const active = s.windows[activeIndex];
  if (active)
    for (const n of input.keys) {
      const k = [...active.toolbar, ...active.keys].find((x) => x.vkey === n);
      const action: Action = { do: "key", key: n };
      out.push({ ...base(active), kind: "key", id: `key ${n}`, text: diagKeyName(n), tooltip: k ? plain(k.text || k.tooltip) : "", vkey: n, ...(k ? { enabled: k.enabled } : {}), action, ...diagJudge(s, action), basis: "live" });
    }
  return out;
}

// ---- Fiori ------------------------------------------------------------------------------

interface Ui5Dump {
  id: string;
  type: string;
  parentId?: string | null;
  visible?: boolean;
  domText?: string;
  properties?: Record<string, unknown>;
  bindingPaths?: Record<string, string>;
  events?: string[];
}

const PRESS_EVENTS = ["press", "tap", "itemPress", "defaultAction", "titlePress"];
const FIELD_CLASSES = /Input|Select|ComboBox|CheckBox|Switch|RadioButton|Slider|DynamicDateRange|Token|Tokenizer|SmartField|FieldBase|DatePicker|TextArea|SearchField/;
/** Classes the reader's isA(c, "sap.m.Button") holds for, by name. */
const M_BUTTON = /^sap\.m\.(Button|OverflowToolbarButton|ToggleButton|OverflowToolbarToggleButton)$|^sap\.uxap\.ObjectPageHeaderActionButton$|^sap\.m\.semantic\./;
const OUTER_POPUP = /ViewSettingsDialog$|P13nDialog$|\.p13n\.|SelectDialog$|ValueHelpDialog$/;

/** What the Fiori guard reads of a control (page/look.ts factsOf), rebuilt from the capture's control dump. */
export function fioriFacts(c: Ui5Dump, byId: Map<string, Ui5Dump>, handlers: "none" | "anonymous"): { facts: ControlFacts; notes: string[] } {
  const p = c.properties ?? {};
  const notes: string[] = [];
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  let text = clean(str(p.text) || str(p.title) || str(p.header));
  if (!text && clean(c.domText)) {
    text = clean(c.domText).slice(0, 200);
    notes.push("text from the DOM (the tooltip was not captured)");
  }
  const f: ControlFacts = { type: c.type, id: c.id, text };
  const icon = str(p.icon);
  if (icon) f.icon = icon.replace("sap-icon://", "");
  if (M_BUTTON.test(c.type)) f.buttonType = str(p.type);
  if (/SearchField$/.test(c.type)) f.search = true;
  if (/^sap\./.test(c.type) && FIELD_CLASSES.test(c.type) && !M_BUTTON.test(c.type) && !/MenuButton$/.test(c.type)) f.field = true;
  const up = c.parentId ? byId.get(c.parentId) : undefined;
  const menuButton = /MenuButton$/.test(c.type) ? c : /Button$/.test(c.type) && up && /MenuButton$/.test(up.type) ? up : undefined;
  if (menuButton) {
    const split = menuButton.properties?.buttonMode === "Split";
    f.menuOnly = !split;
    if (split && c !== menuButton) notes.push("split menu button: which part is its arrow is not captured");
  }
  const href = str(p.href) || str(p.url) || str(p.targetURL);
  if (href && href !== "#") f.href = href;
  if (p.enabled === false) f.enabled = false;
  let footerGuess = false;
  for (let a: Ui5Dump | undefined = c, i = 0; a && i < 60; a = a.parentId ? byId.get(a.parentId) : undefined, i++) {
    const t = a.type;
    if (/::FooterBar\b/.test(a.id)) f.inFooter = true;
    else if (a !== c && /(?:--|-|::)footer$/i.test(a.id)) {
      f.inFooter = true;
      footerGuess = true;
    }
    if (/FilterBar|FilterField|FilterItem|FilterGroupItem/.test(t)) f.inFilterBar = true;
    if (/ValueHelp|valuehelp/.test(t) || /valueHelpDialog|ValueHelpDialog|::FieldValueHelp|-valueHelp/.test(a.id)) f.inValueHelp = true;
    if (!f.dialog && a !== c && (/^sap\.m\.(Dialog|Popover|ResponsivePopover|ActionSheet)$/.test(t) || /Menu$/.test(t))) {
      const ap = a.properties ?? {};
      const all = clean(a.domText);
      f.dialog = { type: t, title: clean(str(ap.title)), text: all.length > 400 ? `${all.slice(0, 250)} … ${all.slice(-150)}` : all };
      const icon = str(ap.icon).replace("sap-icon://", "") || ({ Error: "error", Warning: "alert", Success: "sys-enter-2", Information: "information" } as Record<string, string>)[str(ap.state)];
      if (icon) f.dialog.icon = icon;
      const own = [...byId.values()].filter((x) => x.parentId === a?.id && /Button$/.test(x.type));
      if (own.length) f.dialog.buttons = own.map((b) => clean(str(b.properties?.text)) || clean(b.domText));
      notes.push("dialog facts rebuilt from the dump: its buttons by parent, its text from the DOM");
    } else if (f.dialog && !f.dialog.kind && OUTER_POPUP.test(t)) f.dialog.kind = t;
  }
  if (footerGuess) notes.push("in the footer by an ancestor's id (the parent aggregation was not captured)");
  const pressed = (c.events ?? []).filter((e) => PRESS_EVENTS.includes(e));
  if (handlers === "anonymous" && pressed.length) f.handlers = pressed.map(() => "(anonymous)");
  return { facts: f, notes };
}

const FIORI_KIND: [RegExp, ItemKind][] = [
  [/MenuItem$|ActionListItem$/, "fiori-menu-item"],
  [/Link$|ObjectIdentifier$/, "fiori-link"],
  [/Tile$|TileContent$|AppBox/, "fiori-tile"],
  [/IconTabFilter$|SegmentedButtonItem$/, "fiori-tab"],
  [/Button$|ActionSelect$/, "fiori-button"],
  [/ListItem$|\.Row$/, "fiori-list-item"],
];

/** Controls of a dump an agent would press: buttons, links, menu items, tiles, tabs, and whatever has a press handler. */
export function fioriPressable(c: Ui5Dump): ItemKind | undefined {
  if (c.visible === false) return undefined;
  if (/Badge$|InvisibleText$|ToolbarSpacer$|SegmentedButton$/.test(c.type)) return undefined;
  // Fields (a row's radio button, a check box): the guard judges them as input, and Fiori has no function codes on them.
  if (/^sap\./.test(c.type) && FIELD_CLASSES.test(c.type) && !M_BUTTON.test(c.type)) return undefined;
  const hit = FIORI_KIND.find(([re]) => re.test(c.type));
  const pressed = (c.events ?? []).some((e) => PRESS_EVENTS.includes(e));
  if (hit && (hit[1] !== "fiori-list-item" || pressed)) return hit[1];
  if (pressed && !(/^sap\./.test(c.type) && FIELD_CLASSES.test(c.type))) return "fiori-pressable";
  return undefined;
}

export function fioriItems(input: { screen: string; raw: unknown; meta: Record<string, unknown>; facts?: Capture["facts"] }): Item[] {
  const raw = input.raw as { meta?: { url?: string; hash?: string; title?: string }; controls?: Ui5Dump[] };
  const controls = raw.controls ?? [];
  const byId = new Map(controls.map((c) => [c.id, c]));
  const url = raw.meta?.url ?? "";
  const language = urlLanguage(url) ?? "EN";
  const hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
  const out: Item[] = [];
  for (const c of controls) {
    const kind = fioriPressable(c);
    if (!kind) continue;
    const action: Action = { do: "press", id: c.id };
    const run = (h: "none" | "anonymous") => {
      const { facts, notes } = fioriFacts(c, byId, h);
      const v = judge(
        action,
        () => {
          const a = fioriAssess(action, facts, { language });
          // page-access.ts refuseUnsureStart: a tab whose address starts more than one transaction (or one that does not decode).
          if (a.risk !== "read" && hash) {
            const t = startGuiTcodes(hash);
            if (!t || new Set(t.map((x) => x.toUpperCase())).size > 1) throw new ActionError("the tab's address starts more than one transaction, or one that cannot be read");
          }
          return a;
        },
        true,
      );
      return { v, facts, notes };
    };
    const live = input.facts?.facts[c.id];
    if (live) {
      const v = judge(
        action,
        () => {
          const a = fioriAssess(action, live, { language: input.facts?.language ?? language });
          if (a.risk !== "read" && hash) {
            const t = startGuiTcodes(hash);
            if (!t || new Set(t.map((x) => x.toUpperCase())).size > 1) throw new ActionError("the tab's address starts more than one transaction, or one that cannot be read");
          }
          return a;
        },
        true,
      );
      out.push({
        method: "fiori",
        system: "S4",
        screen: input.screen,
        tcode: String(input.meta.target ?? raw.meta?.hash ?? ""),
        program: "",
        dynpro: "",
        screenTitle: String(input.meta.title ?? raw.meta?.title ?? ""),
        window: live.dialog ? `dialog ${live.dialog.title || live.dialog.type}` : "page",
        windowTitle: live.dialog?.title ?? "",
        windowKind: live.dialog ? "popup" : "main",
        kind,
        id: c.id,
        text: live.text,
        tooltip: "",
        enabled: live.enabled !== false,
        action,
        ...v,
        basis: "live",
        notes: ["facts as the reader read them live (ui5Control facts)"],
      });
      continue;
    }
    const lax = run("none");
    const strict = run("anonymous");
    const same = lax.v.outcome === strict.v.outcome;
    const hasPress = (c.events ?? []).some((e) => PRESS_EVENTS.includes(e));
    const notes = [...new Set([...lax.notes, ...(urlLanguage(url) ? [] : ["language assumed EN: the page's UI5 language was not captured"]), ...(hasPress ? ["press handlers registered, their names not captured"] : [])])];
    const v: Verdict = same ? strict.v : { outcome: "undetermined", ...(strict.v.risk ? { risk: strict.v.risk } : {}), reason: `without handler names: ${lax.v.outcome} (${lax.v.reason ?? lax.v.error ?? ""}); with unnamed handlers: ${strict.v.outcome} (${strict.v.reason ?? strict.v.error ?? ""})` };
    out.push({
      method: "fiori",
      system: "S4",
      screen: input.screen,
      tcode: String(input.meta.target ?? raw.meta?.hash ?? ""),
      program: "",
      dynpro: "",
      screenTitle: String(input.meta.title ?? raw.meta?.title ?? ""),
      window: lax.facts.dialog ? `dialog ${lax.facts.dialog.title || lax.facts.dialog.type}` : "page",
      windowTitle: lax.facts.dialog?.title ?? "",
      windowKind: lax.facts.dialog ? "popup" : "main",
      kind,
      id: c.id,
      text: lax.facts.text,
      tooltip: "",
      ...(lax.facts.enabled === false ? { enabled: false } : { enabled: true }),
      action,
      ...v,
      basis: "approx",
      notes,
      ...(same ? {} : { bounds: { noHandlers: lax.v, anonymousHandlers: strict.v } }),
    });
  }
  return out;
}

// ---- Web Dynpro -------------------------------------------------------------------------

/**
 * A Web Dynpro capture's raw.json: what driver.ts `wdaRead` reads (facts and page), and `menus`, the entries of each
 * button's menu by the button's id in the view, as the act's own menu step listed them (act.ts pressMenu).
 */
export interface WdaRaw {
  facts?: { app?: string; title?: string; language?: string; config?: string; client?: string };
  page?: WdaPage;
  menus?: Record<string, string[]>;
}

/** The keys judged on every Web Dynpro screen (no focus captured: as on a fresh screen), besides the hotkeys shown. */
const WDA_KEYS = ["Enter", "Escape", "F4", "Control+S", "Control+Enter", "Delete", "Space", "F8"];

/** assess.ts `assessWda`, then `decide` with writes off: what driver.ts webdynproAssessInFrame does, from the capture. */
export function wdaJudge(page: WdaPage, raw: WdaRaw, action: Action): Verdict {
  const ctx = { language: raw.facts?.language, app: raw.facts?.app, title: raw.facts?.title };
  return judge(action, () => assessWda(action, page, ctx));
}

export function wdaItems(input: { screen: string; system: "ECC" | "S4"; raw: unknown; meta: Record<string, unknown> }): Item[] {
  const raw = input.raw as WdaRaw;
  const page = raw.page;
  if (!page) throw new Error("no page in raw.json");
  const ids = wdaIds(page, true);
  const out: Item[] = [];
  const base = (w: { name: string; title: string; kind?: string }) => ({
    method: "webdynpro" as const,
    system: input.system,
    screen: input.screen,
    tcode: raw.facts?.app ?? "",
    program: raw.facts?.config ?? "",
    dynpro: "",
    screenTitle: raw.facts?.title ?? "",
    window: w.name,
    windowTitle: w.name === "main" ? (raw.facts?.title ?? "") : w.title,
    windowKind: w.name === "main" ? ("main" as const) : ("popup" as const),
  });
  const push = (w: { name: string; title: string }, c: WdaControl | undefined, kind: ItemKind, id: string, text: string, tooltip: string, action: Action, extra: Partial<Item> = {}) =>
    out.push({ ...base(w), kind, id, text: plain(text), tooltip: plain(tooltip), ...(c?.sid ? { fcode: sidTail(c.sid) } : {}), ...(c ? { enabled: !c.states.includes("greyed out") } : {}), ...extra, action, ...wdaJudge(page, raw, action), basis: "live" });
  for (const w of page.windows) {
    for (const c of w.controls) {
      const id = ids.get(c);
      if (!id) continue;
      if (c.kind === "button" || c.kind === "link") {
        const kind: ItemKind = c.kind === "link" ? "link" : w.name === "main" ? "screen-button" : "popup-button";
        push(w, c, kind, id, c.label, "", { do: "press", id }, c.states.includes("menu") ? { opensSubmenu: !c.states.includes("split"), notes: [`states: ${c.states.join(", ")}`] } : {});
        for (const entry of raw.menus?.[id] ?? []) {
          const name = entry.replace(/\s*\(greyed out\)$/, "");
          push(w, c, "menu-entry", `${id} > ${name}`, name, c.label, { do: "press", id, button: name }, { ...(entry !== name ? { enabled: false } : {}), notes: ["an entry of the button's menu, as the act's menu step listed it"] });
        }
      } else if (c.kind === "tabs" || c.kind === "roadmap") {
        (c.options ?? []).forEach((o, i) => push(w, c, "tab", `${id} > ${o}`, o, c.label, { do: "select", id, value: o }, { notes: [`${c.kind} entry ${i}${i === c.selected ? " (on show)" : ""} of ${c.options?.length ?? 0}`] }));
      } else if ((c.kind === "table" || c.kind === "tree") && c.table?.rows.length) {
        push(w, c, "row", `${id} row 0`, c.label, `${c.kind} ${c.table.cols.slice(0, 4).join(" | ")}`, { do: "select", id, row: c.table.rows[0]?.index ?? 0 });
      }
    }
  }
  const hot = new Set<string>();
  for (const w of page.windows) for (const c of w.controls) for (const s of c.states) { const k = hotkeyPress(s); if (k) hot.add(k); }
  const top = page.windows.at(-1) ?? { name: "main", title: "" };
  for (const k of [...new Set([...WDA_KEYS, ...hot])]) push(top, undefined, "key", `key ${k}`, k, "", { do: "key", key: k });
  return out;
}
