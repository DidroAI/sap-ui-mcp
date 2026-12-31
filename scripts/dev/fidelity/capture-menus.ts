/**
 * SAP-9 recapture (2026-12-16): what the guard inventory needs beyond a screen's view, read live from the page:
 * - Web GUI: the menu bar's entries as the page holds them (extractMenus, menus.json), and each dropdown button's
 *   menu, opened through the guard and read as a sub-capture `<id>~menu-<n>`;
 * - Fiori: the reader's own facts of each pressable control (ui5Control "facts", facts.json), and the popovers of
 *   menu buttons, overflow ("More") and share buttons, opened through the guard, as sub-captures;
 * - Web Dynpro: the screen as driver.ts `wdaRead` reads it, and each menu button's entries, listed by the act's own
 *   menu step (act.ts pressMenu with an entry no menu has: it opens the menu, lists the entries, presses Escape).
 *
 * Opening a menu sends no function to SAP: every opener but the Web Dynpro menu step goes through the guard with
 * writes off, and menus are closed with Escape, which Web GUI, UI5 and Web Dynpro keep in the browser.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Frame, Page } from "playwright-core";
import type { Driver } from "../../../src/core/types.js";
import { wdaActOn } from "../../../src/surfaces/webdynpro/act.js";
import { wdaRead } from "../../../src/surfaces/webdynpro/driver.js";
import { wdaIds } from "../../../src/surfaces/webdynpro/view.js";
import { fioriPressable } from "../guard-inventory/judge.js";
import { guardedAct } from "./guarded.js";
import { extractFioriRaw, findWebguiFrame } from "./raw-extractors.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5PopupOpen } from "../../../src/surfaces/fiori/page/popups.js";
import { extractMenus, openOverlay } from "../../../src/surfaces/webgui/page/menus.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const within = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p, sleep(ms).then(() => fallback)]);

interface SubMeta {
  id: string;
  method: string;
  system: string;
  title: string;
  target: string;
  parent: string;
  opened: string;
}

function writeSub(dir: string, meta: SubMeta, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  writeFileSync(join(dir, "meta.json"), `${JSON.stringify({ ...meta, capturedAt: new Date().toISOString(), ok: true, readiness: { ready: true, reason: `menu of ${meta.opened} open` } }, null, 2)}\n`);
}

// ---- Web GUI ------------------------------------------------------------------------------

export async function webguiMenus(page: Page): Promise<unknown[]> {
  const f = await findWebguiFrame(page);
  return within(f.evaluate(extractMenus).catch(() => []), 15_000, []);
}

/** The dropdown buttons of a full view that SAP offers now. */
export function dropdownButtons(full: string): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  for (const m of full.matchAll(/^(\S*\/dbtn[^\s]*)\s+button\s+(.*)$/gm)) {
    if (/\(greyed out/.test(m[2] ?? "")) continue;
    out.push({ id: m[1] as string, text: (m[2] ?? "").trim() });
  }
  return out;
}

/** Opens each dropdown button's menu through the guard, reads the view with the menu open, closes it with Escape. */
export async function webguiDropdownMenus(params: { driver: Driver; page: Page; outDir: string; id: string; system: string; title: string; target: string; full: string; max?: number }): Promise<string[]> {
  const notes: string[] = [];
  const btns = dropdownButtons(params.full).slice(0, params.max ?? 10);
  let n = 0;
  for (const b of btns) {
    try {
      await guardedAct(params.driver, { do: "press", id: b.id });
    } catch (e) {
      notes.push(`${b.id}: not opened: ${(e as Error).message.split("\n")[0]?.slice(0, 200)}`);
      continue;
    }
    await sleep(500);
    const f = await findWebguiFrame(params.page);
    const overlay = await f.evaluate(openOverlay).catch(() => "");
    const full = await params.driver.look({ compact: false }).catch((e: Error) => `look failed: ${e.message}`);
    const menus = await f.evaluate(extractMenus).catch(() => []);
    const url = params.page.url();
    if (overlay) {
      writeSub(
        join(params.outDir, "webgui", `${params.id}~menu-${n++}`),
        { id: `${params.id}~menu-${n - 1}`, method: "webgui", system: params.system, title: `${params.title}: menu of ${b.text}`, target: params.target, parent: params.id, opened: b.id },
        { "look-full.txt": full, "raw.json": JSON.stringify({ meta: { url } }), "menus.json": JSON.stringify(menus) },
      );
      notes.push(`${b.id}: menu captured`);
    } else notes.push(`${b.id}: pressed, no menu open after it: the press ran the button's own function (a split button)${/^WINDOW wnd\[[1-9]/m.test(full) ? ", which opened a popup" : ""}`);
    for (let k = 0; k < 3 && (await f.evaluate(openOverlay).catch(() => "")); k++) await params.page.keyboard.press("Escape");
    await sleep(300);
    // A split button's own function may have opened a popup (Set Filter): Cancel (F12) closes it, through the guard.
    for (let k = 0; k < 3; k++) {
      const v = await params.driver.look({ compact: true }).catch(() => "");
      if (!/^WINDOW wnd\[[1-9]/m.test(v)) break;
      await guardedAct(params.driver, { do: "key", key: 12 }).catch((e: Error) => notes.push(`${b.id}: popup not closed: ${e.message.slice(0, 120)}`));
      await sleep(500);
    }
  }
  return notes;
}

// ---- Fiori --------------------------------------------------------------------------------

interface Ui5Dump {
  id: string;
  type: string;
  parentId?: string | null;
  visible?: boolean;
  properties?: Record<string, unknown>;
  events?: string[];
}

/** The reader's facts of every pressable control of a dump, in one round trip. */
export async function fioriFactsOf(page: Page, controls: Ui5Dump[]): Promise<{ language?: string; facts: Record<string, unknown>; errors: Record<string, string> }> {
  const ids = controls.filter((c) => fioriPressable(c as never)).map((c) => c.id);
  const expr = `(() => { const f = ${ui5Control.toString()}; const out = {}; let language; for (const id of ${JSON.stringify(ids)}) { try { const r = f({ handle: id, op: "facts" }); out[id] = r; if (r && r.language) language = r.language; } catch (e) { out[id] = { status: "ERR", note: String(e) }; } } return { language, out }; })()`;
  const r = (await within(page.evaluate(expr).catch((e: Error) => ({ language: undefined, out: { "*": { status: "ERR", note: e.message } } })), 60_000, { language: undefined, out: {} })) as { language?: string; out: Record<string, { status: string; note?: string; facts?: unknown }> };
  const facts: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [id, v] of Object.entries(r.out)) {
    if (v?.status === "FACTS" && v.facts) facts[id] = v.facts;
    else errors[id] = `${v?.status ?? "?"}: ${v?.note ?? ""}`.slice(0, 200);
  }
  return { ...(r.language ? { language: r.language } : {}), facts, errors };
}

/** Controls that open a popover of their own: menu buttons, overflow ("More", "..."), share. */
export function fioriOpeners(controls: Ui5Dump[]): Ui5Dump[] {
  const ids = new Set(controls.map((c) => c.id));
  return controls.filter((c) => {
    if (c.visible === false || c.properties?.enabled === false) return false;
    if (/sideMenuExpandCollapseBtn/.test(c.id)) return false;
    // A button's inner part opens what the button opens.
    if (/-internalBtn$/.test(c.id) && ids.has(c.id.replace(/-internalBtn$/, ""))) return false;
    if (/userActionsMenuHeaderButton$/.test(c.id)) return true;
    if (/MenuButton$/.test(c.type) && c.properties?.buttonMode !== "Split") return true;
    if (/-overflowButton$|--overflow$|-overflow$/.test(c.id) && /Button$/.test(c.type)) return true;
    const icon = String(c.properties?.icon ?? "");
    return /Button$/.test(c.type) && /sap-icon:\/\/(action|overflow|menu2?)$/.test(icon);
  });
}

/** Opens each opener through the guard, dumps the controls of the popover it opened, closes it with Escape. */
export async function fioriMenus(params: { driver: Driver; page: Page; outDir: string; id: string; system: string; title: string; target: string; controls: Ui5Dump[]; max?: number }): Promise<string[]> {
  const notes: string[] = [];
  const openers = fioriOpeners(params.controls).slice(0, params.max ?? 8);
  let n = 0;
  for (const o of openers) {
    try {
      await guardedAct(params.driver, { do: "press", id: o.id });
    } catch (e) {
      notes.push(`${o.id}: not opened: ${(e as Error).message.split("\n")[0]?.slice(0, 200)}`);
      continue;
    }
    await sleep(900);
    const open = await params.page.evaluate(ui5PopupOpen).catch(() => false);
    const raw = await extractFioriRaw(params.page).catch(() => undefined);
    if (raw) {
      const all = (raw.json.controls as Ui5Dump[] | undefined) ?? [];
      const f = await fioriFactsOf(params.page, all);
      // Only what the popover holds: the page behind it is the base capture's.
      const inPopup = Object.fromEntries(Object.entries(f.facts).filter(([, v]) => !!(v as { dialog?: unknown }).dialog || /MenuItem/.test((v as { type?: string }).type ?? "")));
      const keep = new Set(Object.keys(inPopup));
      if (keep.size) {
        writeSub(
          join(params.outDir, "fiori", `${params.id}~menu-${n++}`),
          { id: `${params.id}~menu-${n - 1}`, method: "fiori", system: params.system, title: `${params.title}: popover of ${o.id}`, target: params.target, parent: params.id, opened: o.id },
          {
            "raw.json": JSON.stringify({ ...raw.json, controls: all.filter((c) => keep.has(c.id)) }),
            "facts.json": JSON.stringify({ language: f.language, facts: inPopup }),
            "look-full.txt": await params.driver.look({ compact: false }).catch((e: Error) => `look failed: ${e.message}`),
          },
        );
        notes.push(`${o.id}: popover captured (${keep.size} controls)`);
      } else notes.push(`${o.id}: pressed, ${open ? "a popup is open but holds no pressable control" : "no popup open after it"}`);
    }
    for (let k = 0; k < 3 && (await params.page.evaluate(ui5PopupOpen).catch(() => false)); k++) {
      await params.page.keyboard.press("Escape");
      await sleep(400);
    }
  }
  return notes;
}

// ---- Web Dynpro ---------------------------------------------------------------------------

/** The screen as wdaRead reads it, and each menu button's entries (the act's menu step, with an entry no menu has). */
export async function wdaCapture(frame: Frame, maxMenus = 12): Promise<{ raw: Record<string, unknown>; notes: string[] }> {
  const notes: string[] = [];
  const first = await wdaRead(frame);
  const menus: Record<string, string[]> = {};
  const page = first.page;
  if (page) {
    const ids = wdaIds(page, true);
    const openers = page.windows.flatMap((w) => w.controls).filter((c) => c.kind === "button" && c.states.includes("menu") && !c.states.includes("greyed out"));
    for (const c of openers.slice(0, maxMenus)) {
      const id = ids.get(c);
      if (!id) continue;
      const now = (await wdaRead(frame)).page ?? page;
      try {
        await wdaActOn(frame, now, { do: "press", id, button: "⁣inventory-probe⁣" });
        notes.push(`${id}: the probe entry was pressed?! (it should not exist)`);
      } catch (e) {
        const m = /Entries: (.*)\.$/s.exec((e as Error).message);
        if (m) menus[id] = (m[1] ?? "").split(" | ").filter((x) => x && x !== "(none)");
        else notes.push(`${id}: ${(e as Error).message.slice(0, 200)}`);
      }
      await sleep(300);
    }
  }
  const after = await wdaRead(frame);
  if (page && after.page && after.page.windows.length !== page.windows.length) notes.push(`windows changed while reading menus: ${page.windows.length} -> ${after.page.windows.length}`);
  return { raw: { facts: first.facts, page, loading: first.loading, menus }, notes };
}
