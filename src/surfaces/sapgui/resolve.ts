/**
 * Which control an id from the agent means. In this order:
 * 1. a full scripting id ("wnd[0]/usr/ctxtVBAK-AUART");
 * 2. a full id that does not exist: its last segment (models rebuild ids and get the path wrong);
 * 3. the SAP field name ("VBAK-AUART") on the active window;
 * 4. a short id from the compact view: the end of a full id ("ctxtVBAK-AUART", "tblX/ctxtY[1,0]");
 * 5. a handle of the compact view (core/ids.ts): `cntlGRID1/shell`, `shellcont[1]/shell`;
 * 6. a field's id with another type in front ("ctxtRF05L-BELNR" for txtRF05L-BELNR): the field by its name;
 * 7. a selection criterion's name ("MS_MATNR", "ctxtMS_MATNR"): its "from" field (MS_MATNR-LOW), never -HIGH;
 * 8. a criterion's field without the report's prefix ("WERKS-LOW" for MS_WERKS-LOW), when only one field has it.
 * Rules 6 to 8 (ids written nearly right) name one control or none: never a label, a button, or one of several.
 * When several controls match by name, one the user can change wins, and a field wins over its label.
 * A handle that names several controls is not guessed: `resolveStrict` says which they are.
 */
import { endsWithId, resolveId, writtenLast } from "../../core/ids.js";
import type { Control, Screen } from "./facts.js";

/** Controls of all windows; the content of a GuiShell (its inner containers) is left out of name matching. */
function candidates(screen: Screen, windowId?: string): Control[] {
  const out: Control[] = [];
  for (const w of screen.windows) {
    if (windowId !== undefined && w.id !== windowId) continue;
    const shells: string[] = [];
    for (const c of w.controls) {
      if (shells.some((s) => c.id.startsWith(s))) continue;
      out.push(c);
      if (c.type === "GuiShell") shells.push(`${c.id}/`);
    }
  }
  return out;
}

/** What each control shows as its name (a field's label or tooltip, a button's text), by id: for "closest" suggestions. */
export function controlLabels(controls: Control[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of controls) {
    const field = /TextField|ComboBox|PasswordField/.test(c.type);
    const name = ((field ? c.label || c.tip : /Button|Tab|CheckBox|RadioButton/.test(c.type) ? c.text || c.tip : "") ?? "").replace(/\s+/g, " ").trim();
    if (name) out.set(c.id, name.length > 40 ? `${name.slice(0, 40)}...` : name);
  }
  return out;
}

export function allControls(screen: Screen): Control[] {
  return screen.windows.flatMap((w) => w.controls);
}

/** The id without a session prefix ("/app/con[0]/ses[0]/wnd[0]/..." -> "wnd[0]/..."). */
export function relativeId(ident: string): string {
  return ident.trim().replace(/^\/?app\/con\[\d+\]\/ses\[\d+\]\//, "");
}

export function resolve(screen: Screen, ident: string): Control | undefined {
  let id = relativeId(ident);
  if (id.startsWith("wnd[")) {
    const exact = allControls(screen).find((c) => c.id === id);
    if (exact) return exact;
    id = writtenLast(id);
  }
  let found = candidates(screen, screen.activeWindow ?? "wnd[0]").filter((c) => c.name === id);
  if (!found.length) found = candidates(screen).filter((c) => endsWithId(c.id, id));
  if (found.length) {
    const rank = (c: Control) => (c.changeable ? 0 : 2) + (c.type === "GuiLabel" ? 1 : 0);
    return [...found].sort((a, b) => rank(a) - rank(b))[0];
  }
  // Ids written nearly right name one control or none: never a label, a button or a table's cell, never one of several.
  const near = (hits: Control[]): Control | undefined => {
    const own = hits.filter((c) => c.type !== "GuiLabel" && !/\[\d+,\d+\]$/.test(c.id));
    return own.length === 1 && !NEVER_NEAR.has((own[0] as Control).type) ? own[0] : undefined;
  };
  const named = (name: string) => candidates(screen, screen.activeWindow ?? "wnd[0]").filter((c) => c.name === name);
  // A field's id with the wrong type in front ("ctxtRF05L-BELNR" for txtRF05L-BELNR, live FB02 2026-11-25): its name.
  const typed = /^(?:ctxt|txt|cmb|chk|rad|pwd)((?:[A-Z0-9_%]|\/(?![a-z]))(?:[^/[\]]|\/(?![a-z]))*)$/.exec(id);
  const name = typed ? (typed[1] as string) : id;
  if (typed) {
    const byName = near(named(name));
    if (byName) return byName;
  }
  // A selection criterion by its name ("MS_MATNR", "ctxtMS_MATNR"): its "from" field, MS_MATNR-LOW, never -HIGH (live, MMBE, 2026-11-25).
  if (!/-(LOW|HIGH)$/i.test(name) && !name.includes("[")) {
    const from = near(named(`${name}-LOW`));
    if (from) return from;
  }
  // A criterion's field without the report's prefix ("WERKS-LOW" for MS_WERKS-LOW, live MM60): when only one has it.
  if (/^[A-Z0-9_]+-(LOW|HIGH)$/.test(name)) return near(candidates(screen, screen.activeWindow ?? "wnd[0]").filter((c) => c.name.endsWith(`_${name}`)));
  return undefined;
}

/** Controls a nearly written id never means: a button may write, and pressing a field is not pressing it. */
const NEVER_NEAR = new Set(["GuiButton", "GuiToggleButton", "GuiLabel"]);

/**
 * The same, for actions: a handle that names several controls (two shells,
 * the same button number in two toolbars) is answered with the list of them
 * instead of the first one.
 */
export function resolveStrict(screen: Screen, ident: string): { control: Control } | { several: string[] } | { none: true } {
  const found = resolve(screen, ident);
  const id = relativeId(ident);
  const all = allControls(screen);
  // By handle: the last segment and any earlier ones, in order.
  const named = resolveId(
    all.map((c) => c.id),
    id,
  );
  if ("id" in named) {
    const control = all.find((c) => c.id === named.id);
    if (control) return { control };
  }
  if ("several" in named) {
    // A field and its label, or a field in two subscreens, share a name: the rules above choose (a changeable field first).
    const kinds = new Set(named.several.map((x) => all.find((c) => c.id === x)?.type));
    const generic = /(^|\/)(shell(\[\d+\])?|btn\[\d+\]|menu\[\d+\])$/.test(id);
    if (generic || (kinds.size === 1 && kinds.has("GuiShell"))) return { several: named.several };
  }
  if (found) return { control: found };
  // An id written nearly right that fits several controls: refused with them, never guessed among.
  return "several" in named ? { several: named.several } : { none: true };
}
