/**
 * Toolbars on a screen, read from its compact view (the same line on every surface: `<id>  toolbar  Text {id}, ...`).
 *
 * Agents press a control's toolbar with the button's name in another field: {"do":"press","id":"shell",
 * "button":"btnSEARCH"}, {"do":"click","id":"shellcont[5]/shell","value":"btnF4"}, {"do":"press","id":"shell",
 * "key":"Cancel"} (field tests 2026-12-12 and 12-14, SAP-124). The toolbar has no control of its own, so the guard
 * refused it as "not on the screen", and the agent needed one or two calls to find {"do":"toolbar"}.
 */
import { names } from "../core/ids.js";
import { type Action, ActionError, type AssessOptions, type Assessment, type Driver } from "../core/types.js";

/** One button of a toolbar line: its text and its id (the braces). */
export interface ToolbarEntry {
  text: string;
  id: string;
}

/** A toolbar line of a view: the toolbar's handle, its window's place among the view's windows, and its buttons. */
export interface ToolbarLine {
  id: string;
  window: number;
  buttons: ToolbarEntry[];
  /** The same id has a line of another kind (a grid with its toolbar): a press on it is not a press on its toolbar. */
  shared: boolean;
}

/** "Find {btnSEARCH}, Cancel {btnCLOSE} (greyed out)", "Back {btn[3]} (F3)": the buttons of a toolbar line. */
function entries(text: string): ToolbarEntry[] {
  const out: ToolbarEntry[] = [];
  for (const m of text.matchAll(/(?:^|, )(.*?) \{([^{}]+)\}((?: \([^()]*\))*)(?=, |$)/g)) out.push({ text: (m[1] ?? "").trim(), id: (m[2] ?? "").trim() });
  return out;
}

/** The toolbar lines of a compact view, in the order of the view. */
export function toolbarLines(view: string): ToolbarLine[] {
  const lines: ToolbarLine[] = [];
  const kinds = new Map<string, Set<string>>();
  let window = -1;
  for (const line of view.split("\n")) {
    if (line.startsWith("WINDOW ")) window++;
    const m = /^(\S+) {2}(\S+)(?: {2}(.*))?$/.exec(line);
    if (!m) continue;
    const [, id = "", kind = "", rest = ""] = m;
    const k = kinds.get(id) ?? new Set<string>();
    k.add(kind);
    kinds.set(id, k);
    if (kind === "toolbar") lines.push({ id, window, buttons: entries(rest), shared: false });
  }
  for (const t of lines) t.shared = [...(kinds.get(t.id) ?? [])].some((k) => k !== "toolbar");
  return lines;
}

/** A window's own toolbar (`tbar[0]`, `wnd[1]/tbar[1]`): its buttons are controls, pressed by their own ids. */
const windowToolbar = (id: string) => /(?:^|\/)tbar\[\d+\]$/.test(id);

/** A name as written, for comparing: no "btn", no "&" or "%", no "..." or key, in capitals. */
const code = (s: string) => s.trim().toUpperCase().replace(/^D?BTN(?=[A-Z&%_])/, "").replace(/^[&%]+/, "");
const words = (s: string) =>
  s
    .replace(/\s*\([^()]*\)\s*$/, "")
    .replace(/\.{3}|…/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The buttons of `t` that `want` names: by id, else by function code with or without "btn" and "&", else by text. */
function named(t: ToolbarLine, want: string): ToolbarEntry[] {
  const w = want.trim();
  if (!w) return [];
  const byId = t.buttons.filter((b) => b.id === w);
  if (byId.length) return byId;
  const c = code(w);
  const byCode = c ? t.buttons.filter((b) => !/^\[|\]$/.test(b.id) && code(b.id) === c) : [];
  if (byCode.length) return byCode;
  const text = words(w);
  return text ? t.buttons.filter((b) => words(b.text) === text) : [];
}

/**
 * The toolbar line an action's id names: the one with that id; else, when no other control's line fits the id, the
 * one whose id fits it (a handle or a full id), of several those of the window in front; else none.
 */
function toolbarOf(view: string, id: string): ToolbarLine | undefined {
  const want = id.trim();
  if (!want) return undefined;
  const all = toolbarLines(view);
  const exact = all.filter((t) => t.id === want);
  if (exact.length) return exact.at(-1);
  const fits = (other: string) => names(want, other) || names(other, want);
  // "shell" names a tree "shell" before the toolbar "cntlA/shell": a press on the tree is not a press on that toolbar.
  const others = [...view.matchAll(/^(\S+) {2}(?!toolbar {2})\S+/gm)].map((m) => m[1] as string);
  if (others.some(fits)) return undefined;
  const hits = all.filter((t) => fits(t.id));
  if (hits.length <= 1) return hits[0];
  const front = Math.max(...hits.map((t) => t.window));
  const top = hits.filter((t) => t.window === front);
  return top.length === 1 ? top[0] : undefined;
}

const listed = (t: ToolbarLine) => t.buttons.map((b) => `${b.text} {${b.id}}`).join(", ");

/**
 * A press or a click on a toolbar, with the button named in "button", "value" or "key", as the action that presses
 * that button: {"do":"toolbar","id":<toolbar>,"button":<its id>} on a control's toolbar, {"do":"press","id":<button>}
 * on a window's. The guard then judges that button, and the act presses it (acted = judged). On a toolbar that is
 * nothing else, a button that names none of its buttons is an ActionError with the toolbar verb and its buttons.
 * Any other action as it is. Called before the guard judges it (act-engine.ts judge, the SDK), with the compact view.
 */
export function toolbarPress<A extends { do: string; id?: unknown; button?: unknown; value?: unknown; key?: unknown }>(action: A, view: string): A {
  if ((action.do !== "press" && action.do !== "click") || typeof action.id !== "string") return action;
  // A cell, a row or a node: the press is on that grid, table or tree, not on a toolbar.
  const fields = action as Record<string, unknown>;
  if (fields.row !== undefined || fields.col !== undefined || fields.node !== undefined) return action;
  const t = toolbarOf(view, action.id);
  // No button in braces (the network reader's toolbars, `Find | Cancel  (read only)`): nothing to name, as it is.
  if (!t || !t.buttons.length) return action;
  // Where the agent wrote the button: "button" first (a menu entry may then be in "value"), else "value", else "key".
  const from = (["button", "value", "key"] as const).find((k) => (typeof action[k] === "string" && String(action[k]).trim()) || typeof action[k] === "number");
  // A grid's or a tree's own id: only "button" names its toolbar's button; a "value" or a "key" is the control's.
  if (t.shared && from !== "button") return action;
  const want = from ? String(action[from]) : "";
  const hits = from ? named(t, want) : [];
  if (hits.length === 1) {
    const b = hits[0] as ToolbarEntry;
    // The action's other fields go with it ("timeout": a button that starts a report).
    const { button: _b, value: _v, key: _k, ...rest } = fields;
    if (windowToolbar(t.id)) return Object.freeze({ ...rest, do: "press", id: b.id }) as unknown as A;
    const entry = from === "button" && (typeof action.value === "string" || typeof action.value === "number") ? { value: action.value } : {};
    return Object.freeze({ ...rest, do: "toolbar", id: action.id.trim(), button: b.id, ...entry }) as unknown as A;
  }
  // A grid's or a tree's own id: the press is on that control, judged as it is.
  if (t.shared) return action;
  const what = hits.length > 1 ? `"${want}" fits ${hits.length} of its buttons (${hits.map((b) => b.id).join(", ")}); name one by its id` : from ? `"${want}" names none of its buttons` : "the press names no button";
  const how = windowToolbar(t.id) ? `press its button by its id, e.g. {"do":"press","id":"${t.buttons[0]?.id ?? "btn[0]"}"}` : `press a button with {"do":"toolbar","id":"${action.id.trim()}","button":"<id in braces>"}`;
  throw new ActionError(`"${action.id.trim()}" is a toolbar, not a button: ${what}. ${how[0]?.toUpperCase()}${how.slice(1)}. Its buttons: ${listed(t)}.`);
}

/**
 * `toolbarPress` on the compact view `view`, or on the driver's when none was read: read only for a press or a click
 * that names a button in another field, so a plain press costs no look. SAP GUI and Web GUI only.
 */
export async function namedToolbarButton<A extends { do: string; id?: unknown; button?: unknown; value?: unknown; key?: unknown }>(
  action: A,
  driver: Pick<Driver, "look">,
  surface: string,
  view?: string,
): Promise<A> {
  // SAP GUI's and Web GUI's screens have control toolbars ("button" names a menu entry in Web Dynpro).
  if ((surface !== "sapgui" && surface !== "webgui") || (action.do !== "press" && action.do !== "click") || typeof action.id !== "string") return action;
  if (view !== undefined) return toolbarPress(action, view);
  if (action.button === undefined && action.value === undefined && action.key === undefined) return action;
  return toolbarPress(action, await driver.look({ compact: true }));
}

/**
 * The rating of `action` once `namedToolbarButton` made it a toolbar action: a repair's own rating (`rated`) was of the
 * press, so the button is rated again, and a press the repair rated a commit stays one (the stricter of the two).
 */
export async function ratedAgain(action: Action, rated: Assessment | undefined, driver: Pick<Driver, "assess">, options: AssessOptions): Promise<Assessment> {
  const fresh = await driver.assess(action, options);
  return rated?.risk === "commit" && fresh.risk !== "commit" ? { ...fresh, risk: "commit", reason: rated.reason } : fresh;
}
