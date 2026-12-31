/**
 * Reading the Web GUI screen: the full view (one line per control, by
 * window), the HTML viewers inside it, Web GUI's own dialogs, the menu bar,
 * the focused control, and the logon and logoff pages.
 */
import type { Frame, Page } from "playwright-core";
import { ROW_CAP } from "../../view/compact.js";
import { closestIds, idSegments, lastSegment, names, parentId, resolveId, severalText, shortIds, stripTabs } from "../../core/ids.js";
import { dateFormatOf } from "../../core/notation.js";
import { ActionError } from "../../core/types.js";
import { isDebuggerScreen, LOGON_PROGRAM, LOGON_REFUSAL } from "../../guard/words.js";
import { WEBGUI_IN_DEBUGGER } from "./debugger.js";
import type { FocusFacts } from "./assess.js";
import { cssId, evalLs } from "./controls.js";
import { mergeLabels } from "./field-labels.js";
import { buttonLine } from "./labels.js";
import { extractEnded, SessionEnded, unlessFrozen, type WebGuiSession } from "./session.js";
import { type ClientPopup, extractClientPopups, extractConnectionLost } from "./page/popups.js";
import { extractFacts, type FocusedControl, focusedControl, normalizeLsdata, type PageFacts } from "./page/control.js";
import { extractLook, type LookResult } from "./page/look.js";
import { extractMenus, type MenuEntry } from "./page/menus.js";
import { extractViewer, extractViewerIds, viewerFocus } from "./page/viewer.js";

/** The rows of a grid a view reads (those drawn, at most): the classic views' cap, view/compact.ts ROW_CAP. */
const MAX_GRID_ROWS = ROW_CAP;
const MAX_TREE_NODES = 300;
/** How long a screen read may serve the step that follows it (assess, then act). */
const FRESH_MS = 1500;
/** The end of a grid's line while it has rows and draws none (just scrolled far: its rows are on their way). */
const NONE_DRAWN = " rows, none drawn yet";

/** How much of an HTML viewer's text the view of a screen holds: a help text or a message's long text fits (measured: 600 to 1500 characters). */
export const VIEWER_TEXT = 2000;
/** How much sap_look with the viewer's id shows. */
export const VIEWER_TEXT_WHOLE = 30000;

/**
 * Reads an HTML viewer and the frames inside it: its controls, numbered
 * across the frames, and its text, as indented lines (at most `maxText`
 * characters; a last line says how much is left out and how to get it).
 */
export async function readViewer(
  session: WebGuiSession,
  fr: Frame,
  maxText = VIEWER_TEXT,
): Promise<{
  lines: string[];
  text: string[];
  frames: { frame: Frame; from: number; to: number }[];
}> {
  const lines: string[] = [];
  const text: string[] = [];
  const frames: { frame: Frame; from: number; to: number }[] = [];
  let n = 0;
  let left = maxText;
  let more = 0;
  const walk = async (x: Frame) => {
    const r = await session.answer(x.evaluate(extractViewer, { start: n, text: Math.max(0, left) }), x).catch(() => ({ lines: [] as string[], next: n, text: [] as string[], more: 0 }));
    frames.push({ frame: x, from: n + 1, to: r.next });
    lines.push(...r.lines);
    for (const t of r.text) {
      text.push(`  ${t}`);
      left -= t.length;
    }
    more += r.more;
    n = r.next;
    for (const c of x.childFrames()) await walk(c);
  };
  await walk(fr);
  if (more > 0) text.push(`  ... ${more} more characters of text${maxText < VIEWER_TEXT_WHOLE ? ": sap_look with this viewer's id shows it" : ""}`);
  return { lines, text, frames };
}

/** The frame of each HTML viewer, by its scripting id. */
async function framesOf(session: WebGuiSession, ids: { sid: string; dom: string }[]): Promise<{ sid: string; frame: Frame }[]> {
  const res: { sid: string; frame: Frame }[] = [];
  for (const { sid, dom } of ids) {
    const fr = await session.answer(session.frame.$(cssId(dom, "iframe")).then((handle) => handle?.contentFrame()));
    if (fr) res.push({ sid, frame: fr });
  }
  return res;
}

/** Frames of HTML viewers inside the Web GUI frame, with the viewer's scripting id. */
export async function viewerFrames(session: WebGuiSession): Promise<{ sid: string; frame: Frame }[]> {
  return framesOf(session, await evalLs(session, extractViewerIds, undefined));
}

/** Lines for Web GUI's own dialogs, with what the agent can do about them. */
function clientPopupLines(pops: ClientPopup[]): string[] {
  const out: string[] = [];
  // Its buttons get ids, counted over all such dialogs: press id "browser/btn[0]" (the timeout's Reload had none, live 2026-11-23).
  let n = 0;
  for (const p of pops) {
    out.push(`WINDOW browser  "${p.title}"  (a Web GUI message above the SAP screen; the SAP screen does not react until it is closed)`);
    if (p.text) out.push(`text  "${p.text}"`);
    for (const b of p.buttons) out.push(`browser/btn[${n++}]  button  ${b}`);
    if (/timeout|timed out|abgelaufen|expir/i.test(`${p.id} ${p.title} ${p.text}`))
      out.push("NOTE the SAP session has timed out. Ask the user to reload the page and log on again; this server never logs on.");
  }
  return out;
}

/**
 * Runs in the Web GUI frame: what an action checks before it starts, in one
 * round trip. `ended` as extractEnded says it, `logon` as extractFacts says
 * it, and `screen`: the frame holds a Web GUI screen, so the tab is not on
 * the logoff page (see loggedOff). A part that cannot be read says "" or false.
 */
const BEFORE_ACT = `(() => {
  const out = { ended: "", logon: false, screen: false, program: "", title: "", connection: "" };
  try { out.ended = (${extractEnded})(); } catch {}
  try { out.connection = (${extractConnectionLost})(); } catch {}
  try { const f = (${extractFacts})(); out.logon = f.logon === true; out.program = f.program || ""; out.title = f.title || ""; } catch {}
  try { out.screen = !!document.querySelector("#ToolbarOkCode, [lsdata], [data-ls]"); } catch {}
  return out;
})()`;

/**
 * Before an action: the session has not ended (ActionError with what the
 * page says), the screen is not the logon screen (never acted on) and the
 * tab is not on the logoff page.
 */
export async function checkBeforeAct(session: WebGuiSession): Promise<void> {
  const before = await session
    .evaluate<{ ended: string; logon: boolean; screen: boolean; program?: string; title?: string; connection?: string }>(BEFORE_ACT)
    .catch(unlessFrozen({ ended: "", logon: false, screen: false, program: "", title: "", connection: "" }));
  // A session that has ended takes nothing more: said at once, not after a wait.
  if (before.ended) throw new SessionEnded(before.ended, session);
  // The connection to SAP dropped: no click goes through until the tab is reloaded. Said at once, not after a 10 s timeout.
  const lost = before.connection || (await outerConnectionLost(session));
  if (lost) throw new ActionError(connectionText(lost));
  if (before.logon) throw new ActionError(LOGON_REFUSAL);
  // The ABAP Debugger is read, never driven (debugger.ts).
  if (isDebuggerScreen(before.program, before.title)) throw new ActionError(WEBGUI_IN_DEBUGGER);
  // A Web GUI screen in this frame is not the logoff page; else every frame of the tab is looked at.
  if (!before.screen && (await loggedOff(session))) throw new ActionError(LOGGED_OFF);
}

/**
 * Is the tab on Web GUI's logoff page ("Goodbye. You have been logged off")?
 * Then the logon is closed: no session is left in the tab, and Web GUI's page
 * stays locked, so a wait for SAP would last until its timeout.
 */
export async function loggedOff(session: WebGuiSession): Promise<boolean> {
  const page = session.page;
  if (page.isClosed()) return true;
  // A screen of Web GUI, in any frame (also one embedded in the Fiori launchpad without a command field), is not the logoff page.
  for (const f of page.frames()) if ((await session.answer(f.locator("#ToolbarOkCode, [lsdata], [data-ls]").count(), f).catch(() => 0)) > 0) return false;
  const title = await session.answer(page.title(), page.mainFrame()).catch(() => "");
  const body = await session.answer(page.evaluate(() => document.body?.innerText ?? ""), page.mainFrame()).catch(() => "");
  return /log\s*off|logged off|abgemeldet|déconnecté|desconectado/i.test(`${title} ${body}`);
}

/** What a dropped connection means, after the page's own words; reloading is the user's (this server never logs on). */
const DROPPED = "The connection to SAP dropped: this page takes no input until it is reloaded.";
const RELOAD = "Ask the user to check the network and reload the tab (input not saved is lost), then look again.";

/** The error for an action while the page says the connection dropped. */
export const connectionText = (said: string): string => `Web GUI shows "${said.replace(/"/g, "'")}". ${DROPPED} Nothing was sent. ${RELOAD}`;

/** The view's line for it, right below the header. */
export const connectionLine = (said: string): string => `NOTE Web GUI shows "${said.replace(/"/g, "'")}". ${DROPPED} The screen below is from before. ${RELOAD}`;

/** A read of the page for the message, bounded: a page that hangs counts as showing none ("" after 2 s). */
const lostIn = (f: Frame): Promise<string> =>
  Promise.race([f.evaluate(extractConnectionLost).catch(() => ""), new Promise<string>((r) => setTimeout(() => r(""), 2000))]);

/**
 * The connection message of the page around the Web GUI frame (a launchpad, a frame set), when the session's
 * frame is not the tab's top: the message may be drawn there. "" when none, or the session's frame is the top.
 */
function outerConnectionLost(session: WebGuiSession): Promise<string> {
  const top = session.page.mainFrame();
  return session.frame === top ? Promise.resolve("") : lostIn(top);
}

/** The connection message the page shows, in the session's frame or the page around it; "" when none. */
export async function connectionLost(session: WebGuiSession): Promise<string> {
  return (await lostIn(session.frame)) || (await outerConnectionLost(session));
}

/** Runs in a frame: `ended` as extractEnded says it, and `text`, what the frame shows as text (at most 160 characters). */
const PAGE_SHOWS = `(() => {
  const out = { ended: "", text: "" };
  try { out.ended = (${extractEnded})(); } catch {}
  try { out.text = (document.body ? document.body.innerText : "").replace(/\\s+/g, " ").replace(/^ | $/g, "").slice(0, 160); } catch {}
  return out;
})()`;

/**
 * What the page shows where no SAP screen is: the end of the session when the session's frame says so (`ended`), else
 * its text, or the text of a frame in it ("" for a blank page). A frame that does not answer in 2 s counts as blank.
 * Only the session's frame says the session ended: the step's wait and the checks before an action read that frame
 * alone, and the look says what they say (review of #349).
 */
export async function pageShows(session: WebGuiSession): Promise<{ ended: string; text: string }> {
  const none = { ended: "", text: "" };
  let text = "";
  for (const f of [session.frame, ...session.frame.childFrames()]) {
    const s = await Promise.race([f.evaluate<{ ended: string; text: string }>(PAGE_SHOWS).catch(() => none), new Promise<typeof none>((r) => setTimeout(() => r(none), 2000))]);
    if (s.ended && f === session.frame) return { ended: s.ended, text: s.text };
    text ||= s.text;
  }
  return { ended: "", text };
}

export const LOGGED_OFF =
  "The SAP logon of this tab is closed: Web GUI shows its logoff page. Every session of this logon is gone, with its unsaved input, and nothing more can be done here until the user logs on again.";

/**
 * The control that has the keyboard focus, for the guard: Enter and Space
 * press it. Undefined when the page gives none.
 */
export async function focusOf(session: WebGuiSession, known?: FocusedControl | null): Promise<FocusFacts | undefined> {
  const fc = known !== undefined ? known : await evalLs(session, focusedControl, undefined).catch(() => null);
  if (!fc) return undefined;
  if (fc.type !== "frame") return fc.type === "browser" ? { sid: "", type: "browser", pressable: fc.pressable, text: fc.text } : { sid: fc.sid, type: fc.type, text: fc.text };
  // The focus is inside an HTML viewer: ask that frame. What cannot be read counts as a button.
  const viewer = (await viewerFrames(session).catch(() => [])).find((v) => v.sid === fc.sid);
  const unread: ReturnType<typeof viewerFocus> = { pressable: true, text: "", inner: true };
  const inner = viewer ? await session.answer(viewer.frame.evaluate(viewerFocus), viewer.frame).catch(() => unread) : unread;
  if (!inner) return { sid: fc.sid, type: "html", pressable: false, text: "" };
  return { sid: fc.sid, type: "html", pressable: inner.pressable, text: inner.inner ? "an element of a frame the server cannot read" : inner.text };
}

/** The line of the view for control `sid`; undefined when the view has none. */
const lineOf = (view: string, sid: string): string | undefined => view.split("\n").find((l) => l.startsWith(`${sid}  `));
/** The id of a control line: everything before the first two spaces. */
const idOf = (line: string): string => line.split("  ", 1)[0] ?? "";
/** The ids of the controls a view lists. */
export const viewIds = (view: string): string[] =>
  view
    .split("\n")
    .filter((l) => l.startsWith("wnd["))
    .map(idOf);

/** The name each control of a view shows (a field's label, a button's or a tab's text), by id: for "closest" suggestions. */
export function idLabels(view: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of view.split("\n")) {
    if (!l.startsWith("wnd[")) continue;
    const [id = "", kind = "", rest = ""] = l.split("  ");
    const name = (/^(field|dropdown)$/.test(kind) ? (/^(.*?) ?= "/.exec(rest)?.[1] ?? "") : /^(button|tab|radio|checkbox)$/.test(kind) ? rest.replace(/^\[[ x]\] /, "").replace(/ \(selected\)$/, "") : "").trim();
    if (name) out.set(id, name.length > 40 ? `${name.slice(0, 40)}...` : name);
  }
  return out;
}

/**
 * The ids of the view closest to `ident`, for the answer to an id that names nothing, as the compact view names them:
 * of the window in front only, since a popup covers the windows behind it and a control there would be refused next
 * (field test MM60: wnd[1]/tbar[0]/btn[12] got wnd[0]'s Cancel). A tab written as its strip and a tail that fits no
 * tab (`tabsX\09`): the strip's tabs, with their titles.
 */
export function closestTo(view: string, ident: string, n = 3): string[] {
  const ids = viewIds(view);
  const short = shortIds(ids);
  const labels = idLabels(view);
  const named = (id: string) => short.get(id) ?? id;
  const tabs = stripTabs(ids, ident);
  if (tabs.length) return tabs.slice(0, 8).map((t) => `${named(t)}${labels.get(t) ? ` (${labels.get(t)})` : ""}`);
  const wnd = (id: string) => Number(/^wnd\[(\d+)\]/.exec(id)?.[1] ?? 0);
  const top = Math.max(0, ...ids.map(wnd));
  const front = ids.filter((id) => wnd(id) === top);
  const shown = (id: string) => `${named(id)}${labels.get(id) ? ` (${labels.get(id)})` : ""}`;
  const close = closestIds(front.map(named), ident, n, true, new Map(front.flatMap((id) => (labels.has(id) ? [[named(id), labels.get(id) as string]] : []))), 0.5);
  // A numbered button of a popup that has none (SAP GUI's wnd[1]/tbar[0]/btn[0] on a value help): the popup's buttons.
  if (close.length || top === 0 || !/(^|\/)btn\[\d+\]$/.test(ident.trim())) return close;
  return front.filter((id) => kindIn(view, id) === "button").slice(0, 6).map(shown);
}

/** What kind of control a line of the view says `sid` is ("grid", "table", "tree", "list", "field" ...), "" when the view has no such line. */
export function kindIn(view: string, sid: string): string {
  return lineOf(view, sid)?.split("  ")[1] ?? "";
}

/** Is `sid` a dropdown, by its own line (a table's last line may be one of its dropdown cells)? */
export const isDropdown = (view: string, sid: string): boolean => / {2}dropdown {2}/.test(lineOf(view, sid) ?? "");

/** The controls of the screen that scroll, for a `scroll` without an id. */
export function scrollables(view: string): string[] {
  return view
    .split("\n")
    .filter((l) => l.startsWith("wnd[") && / {2}(grid|table|tree|list) {2}/.test(l))
    .map(idOf);
}

/**
 * The full id an id or a handle means on the screen `view` shows. A handle
 * that names several controls is refused with the list of them. An id the
 * view does not hold comes back as it is: the page may still know it (a
 * field's SAP name, a menu entry).
 */
export function resolveIn(view: string, ident: string): string {
  const ids = viewIds(view);
  // A container the compact view prints a line for (a tab strip "tabsTABSPR1", the toolbar "tbar[0]"): its full id.
  const box = containerIn(ids, ident);
  if (box) return box;
  const r = resolveId(ids, ident);
  // "cntlGRID1/shell" on a screen without that grid named the one other "shell" (the menu tree of SAP Easy
  // Access, live 2026-11-23): a shell is named by its container, which must be in the id found. So is an element of an
  // HTML viewer ("cntlHTML/shell/html[2]"): its number alone would name one of another viewer. Case is ignored, as resolveId does.
  if ("id" in r && /\/shell(cont)?(\[\d+\])?(\/html\[\d+\])?$/i.test(ident.trim()) && !names(r.id.toLowerCase(), ident.trim().toLowerCase().replace(/^wnd\[\d+\]\//, ""))) return ident.trim();
  if ("id" in r) return r.id;
  if ("several" in r) throw new ActionError(severalText(ident, r.several, shortIds(ids)));
  // A field's SAP name (POST) that fits several controls of the topmost window, a field over its label: the
  // page would press one, the guard might judge another. Refused with their full ids.
  const want = ident.trim();
  const lines = view.split("\n").filter((l) => l.startsWith("wnd[")).map((l) => ({ id: idOf(l), kind: l.split("  ")[1] ?? "" }));
  const hits = lines.filter((x) => lastSegment(x.id).replace(/^[a-z]+/, "") === want);
  const own = hits.filter((x) => x.kind !== "label");
  const pool = own.length ? own : hits;
  const top = Math.max(...pool.map((x) => Number(/^wnd\[(\d+)\]/.exec(x.id)?.[1] ?? 0)));
  const several = [...new Set(pool.filter((x) => x.id.startsWith(`wnd[${top}]/`)).map((x) => x.id))];
  if (several.length > 1) throw new ActionError(severalText(ident, several, new Map(several.map((id) => [id, id]))));
  return want;
}

/**
 * The full id of a container that `ident` names, when no control of the view has its last segment: a tab strip
 * (`tabsITEM_DETAIL`) or a toolbar (`tbar[0]`). The compact view prints a line for a tab strip and the
 * toolbar, so their handles are read like any id (sap_look), and a tab strip takes a "select" of one of its tabs
 * (tabOfStrip). Undefined when it names none, or several in the topmost window.
 */
function containerIn(ids: string[], ident: string): string | undefined {
  const want = ident.trim();
  const tail = lastSegment(want);
  // Only the containers the compact view prints: another (cntlGRID1, a subscreen) is read by its control's id.
  if (!/^(tabs.+|tbar\[\d+\])$/.test(tail) || ids.some((id) => lastSegment(id) === tail)) return undefined;
  const boxes = new Set<string>();
  for (const id of ids) {
    const parts = idSegments(id);
    for (let i = 2; i < parts.length; i++) boxes.add(parts.slice(0, i).join("/"));
  }
  let hits = [...boxes].filter((b) => b === want || names(b, want.replace(/^wnd\[\d+\]\//, "")) && (!/^wnd\[/.test(want) || b.startsWith(want.slice(0, want.indexOf("/") + 1))));
  const top = Math.max(...hits.map((b) => Number(/^wnd\[(\d+)\]/.exec(b)?.[1] ?? 0)));
  hits = hits.filter((b) => b.startsWith(`wnd[${top}]/`));
  return hits.length === 1 ? hits[0] : undefined;
}

/** The tabs of a tab strip as the view lists them: id, title, selected. */
function tabsOf(view: string, strip: string): { id: string; title: string; selected: boolean }[] {
  const out: { id: string; title: string; selected: boolean }[] = [];
  for (const l of view.split("\n")) {
    const id = idOf(l);
    if (parentId(id) !== strip || l.split("  ")[1] !== "tab") continue;
    const title = (l.split("  ")[2] ?? "").replace(/\s*\(selected\)$/, "");
    out.push({ id, title, selected: / \(selected\)$/.test(l.split("  ")[2] ?? "") });
  }
  return out;
}

/**
 * A select, press or click on a tab strip (`tabsTABSPR1`) means one of its tabs: the one `value` names, by its id
 * (`tabpSP13`, `tabsTABSPR1/tabpSP13`) or its title ("MRP 1"). Its full id, which the guard judges and the act
 * selects; undefined when `id` is no tab strip. A strip with no tab named is refused with its tabs: a click on the
 * strip itself selects nothing (bench 2026-12-06, MD-05: "selected tabsTABSPR1" and the tab stayed).
 */
export function tabOfStrip(view: string, action: { do: string; id?: unknown; value?: unknown }): string | undefined {
  if (!["select", "press", "click"].includes(action.do) || typeof action.id !== "string") return undefined;
  const strip = containerIn(viewIds(view), action.id);
  if (!strip || !/^tabs/.test(lastSegment(strip))) return undefined;
  const tabs = tabsOf(view, strip);
  if (!tabs.length) return undefined;
  const want = typeof action.value === "string" ? action.value.trim() : "";
  const low = want.toLowerCase();
  const hit = want
    ? (tabs.find((t) => t.id === want || names(t.id, want.replace(/^wnd\[\d+\]\//, ""))) ??
      tabs.find((t) => t.title.toLowerCase() === low) ??
      (tabs.filter((t) => t.title.toLowerCase().startsWith(low)).length === 1 ? tabs.find((t) => t.title.toLowerCase().startsWith(low)) : undefined))
    : undefined;
  if (hit) return hit.id;
  const tail = lastSegment;
  const first = tabs.find((t) => !t.selected) ?? tabs[0];
  throw new ActionError(
    `${action.id.trim()} is a tab strip${want ? ` with no tab "${want}"` : ""}: select one of its tabs by its id, e.g. {"do":"select","id":"${tail(first?.id ?? "")}"}. Tabs: ${tabs.map((t) => `${tail(t.id)} ${t.title}${t.selected ? " (selected)" : ""}`).join(", ")}.`,
  );
}

/**
 * The refusal for an action on a container the compact view prints (the toolbar `tbar[0]`, a tab strip with no tab
 * named): it is no control, so the answer names what it holds, not "No control" with ids it does not mean.
 * Undefined when `ident` names no such container.
 */
export function containerRefusal(view: string, action: { do: string; id?: unknown }): string | undefined {
  // Only the actions on a control itself ("toolbar" names its button beside the id).
  if (typeof action.id !== "string" || !/^(press|click|select|dblclick|set|check|combo|f4|focus)$/.test(action.do)) return undefined;
  const ident = action.id;
  const box = containerIn(viewIds(view), ident);
  if (!box) return undefined;
  const tail = lastSegment;
  const strip = /^tabs/.test(tail(box));
  const kids = view
    .split("\n")
    .filter((l) => parentId(idOf(l)) === box && l.split("  ")[1] === (strip ? "tab" : "button"))
    .map((l) => `${tail(idOf(l))} ${(l.split("  ")[2] ?? "").trim()}`.trim());
  const list = kids.length ? ` ${strip ? "Tabs" : "Buttons"}: ${kids.slice(0, 12).join(", ")}${kids.length > 12 ? ", ..." : ""}.` : "";
  return strip
    ? `${ident.trim()} is a tab strip: select one of its tabs by its id.${list}`
    : `${ident.trim()} is a toolbar: press one of its buttons by its id.${list}`;
}

/** The full view, read again unless one was read a moment ago. */
export async function freshView(session: WebGuiSession): Promise<string> {
  const v = session.view;
  if (v && Date.now() - v.at < FRESH_MS) return v.text;
  return look(session);
}

/**
 * The full view: a header line, a WINDOW line per window, then one line per
 * control. A read fails while Web GUI replaces the page under it: then it
 * waits for the new screen and reads once more. `gridRows` raises the
 * rows a grid gives past the views' cap (a read of rows a grid drew whole).
 */
export async function look(session: WebGuiSession, gridRows?: number): Promise<string> {
  return (await lookRead(session, false, gridRows)).text;
}

/**
 * As `look`, with what the same read saw besides the view: the session
 * facts, and Web GUI's lock. With `ended`, a page whose session has ended
 * is not read: `ended` then says what it says, and `text` is "".
 */
export async function lookRead(session: WebGuiSession, ended = false, gridRows?: number): Promise<ScreenRead> {
  let r: ScreenRead;
  try {
    r = await read(session, ended, gridRows);
  } catch (e) {
    if (!/context was destroyed|navigat|detached|Target closed/i.test((e as Error).message) || session.page.isClosed()) throw e;
    await session.waitIdle().catch(() => {});
    r = await read(session, ended, gridRows);
  }
  // A grid that was just scrolled far fetches its rows after the scroll: for a moment it has rows and draws none.
  for (let i = 0; i < 20 && r.text.includes(NONE_DRAWN); i++) {
    await session.page.waitForTimeout(250);
    r = await read(session, ended, gridRows);
  }
  if (!r.ended) {
    session.view = { at: Date.now(), text: r.text };
    if (r.facts) session.identity = identityOf(r.facts);
    session.shown = r.shown ?? {};
    session.unsaved.seen(r.text);
    // The user's date format, for an ISO date typed later (actions/fields.ts `set`).
    const date = dateFormatOf(r.text);
    if (date) session.dateFormat = date;
  }
  return r;
}

/** Every menu entry of the menu bar, with its id and its shortcut: what the view names as one `menubar` line. */
/** What "(greyed)" after a menu entry means: said once, on the menu's first line. */
const GREYED_MENU = '(greyed): SAP does not offer it on this screen';

/**
 * The menu bar as sap_look shows it for id "mbar": each menu and its
 * entries, a submenu with how many entries it has (its own look names
 * them); or, for `under` ("menu[2]", "menu[1]/menu[0]"), that menu and
 * every entry below it. The whole tree of a transaction such as VA01 is some
 * 200 lines.
 */
export async function menuLines(session: WebGuiSession, under?: string): Promise<string> {
  const menus = await session.evaluate(extractMenus);
  if (!menus.length) return "mbar  menubar  (this screen has no menu bar the server can read)";
  const path = (sid: string) => (sid.match(/menu\[(\d+)\]/g) ?? []).map((x) => Number(x.slice(5, -1)));
  const sorted = [...menus].sort((a, b) => {
    const x = path(a.sid);
    const y = path(b.sid);
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
    return x.length - y.length;
  });
  const entries = sorted.map((m) => ({ ...m, id: m.sid.replace(/^wnd\[0\]\/mbar\//, "") })).filter((m) => m.id.startsWith("menu["));
  const below = (id: string) => entries.filter((m) => m.id.startsWith(`${id}/`));
  const line = (m: (typeof entries)[number], depth: number, more = "") =>
    `  ${"  ".repeat(depth)}${m.text}${m.key ? ` (${m.key.replace(/_/g, "+")})` : ""}  {${m.id}}${m.disabled ? "  (greyed)" : ""}${more}`;
  if (under !== undefined) {
    const top = entries.find((m) => m.id === under);
    if (!top) throw new ActionError(`No menu "${under}" on this screen: sap_look with id "mbar" lists the menus and their ids.`);
    const base = path(top.sid).length;
    const out = [`${under}  menu  ${top.text}: every entry below it; choose one with {"do":"select","id":"<id>"}; ${GREYED_MENU}`];
    for (const m of below(under)) out.push(line(m, path(m.sid).length - base - 1));
    return out.join("\n");
  }
  const out = [`mbar  menubar  the menus and their entries; choose one with {"do":"select","id":"<id>"}; a submenu's entries: sap_look with its id; ${GREYED_MENU}`];
  for (const m of entries) {
    const depth = path(m.sid).length;
    if (depth > 2) continue;
    const n = depth === 2 ? below(m.id).filter((x) => path(x.sid).length === 3).length : 0;
    out.push(line(m, depth - 1, n ? `  (${n} entries: sap_look id "${m.id}")` : ""));
  }
  return out.join("\n");
}

/** The system, client and user a Web GUI page names, for the compact view's header. */
export function identityOf(f: PageFacts): { system?: string; client?: string; user?: string } {
  return { ...(f.system ? { system: f.system } : {}), ...(f.client ? { client: f.client } : {}), ...(f.user ? { user: f.user } : {}) };
}

export interface ScreenRead {
  /** The full view; "" when the session has ended. */
  text: string;
  /** What the page says when its session has ended (only when asked for); "" while it has not. */
  ended: string;
  /** The session facts; undefined when the page could not give them. */
  facts: PageFacts | undefined;
  /** Web GUI's lock after the read: true while a step runs; undefined when this Web GUI does not say. */
  locked: boolean | undefined;
  /** The text of each button the view names by its tooltip (LookResult.shown), for the compact view. */
  shown?: Record<string, string>;
}

interface Snapshot {
  ended: string;
  facts?: PageFacts;
  look?: LookResult;
  popups: ClientPopup[];
  viewers: { sid: string; dom: string }[];
  locked?: boolean;
  /** The page's message that the connection to the server dropped (extractConnectionLost); "" when none. */
  connection?: string;
}

/**
 * Everything a read takes from the Web GUI frame, in one round trip: the
 * end of the session (when asked), the facts (the logon screen is not read
 * further), the controls (on `data-ls` brought up to date), Web GUI's own
 * dialogs, the HTML viewers, and the lock. A part that may fail on its own
 * fails as before: the controls fail the read, the rest reads as nothing.
 */
const snapshotScript = (ended: boolean, gridRows = MAX_GRID_ROWS): string => `(() => {
  const out = { ended: "", popups: [], viewers: [] };
  ${ended ? `try { out.ended = (${extractEnded})(); } catch {}
  if (out.ended) return out;` : ""}
  try { out.facts = (${extractFacts})(); } catch {}
  if (out.facts && out.facts.logon) return out;
  try { (${normalizeLsdata})(); } catch {}
  out.look = (${extractLook})(${JSON.stringify({ grid: gridRows, tree: MAX_TREE_NODES })});
  try { out.popups = (${extractClientPopups})(); } catch {}
  try { out.connection = (${extractConnectionLost})(); } catch {}
  try { out.viewers = (${extractViewerIds})(); } catch {}
  try {
    const ls = window.oLS;
    if (ls && typeof ls.bLocked === "function") out.locked = ls.bLocked() === true;
  } catch {}
  return out;
})()`;
const SNAPSHOT = snapshotScript(false);
const SNAPSHOT_UNLESS_ENDED = snapshotScript(true);

/** The logons SAP's session cookies (SAP_SESSIONID_<system>_<client>) name for this URL's host (any port, any tab). */
export async function sessionCookies(page: Page, url: string): Promise<{ system: string; client: string }[]> {
  const cookies = await page
    .context()
    .cookies(url)
    .catch(() => []);
  const ids = new Set(cookies.map((c) => /^SAP_SESSIONID_([A-Z0-9]{3})_(\d{3})$/.exec(c.name)).flatMap((m) => (m?.[1] && m[2] ? [`${m[1]} ${m[2]}`] : [])));
  return [...ids].map((id) => {
    const [system = "", client = ""] = id.split(" ");
    return { system, client };
  });
}

/** sap-client of an address, "" when it has none. */
export function addressClient(url: string): string {
  try {
    for (const [k, v] of new URL(url).searchParams) if (k.toLowerCase() === "sap-client" && /^\d{3}$/.test(v)) return v;
  } catch {
    // No address: no client.
  }
  return "";
}

/**
 * The system and client from SAP's session cookie for this URL, when one logon fits it: two logons in one browser
 * share the cookies of a host (any port), and only the address's sap-client tells which is this tab's (GitHub #183).
 * Empty when it cannot tell, or when the only cookie is of another client than the address's.
 */
export async function cookieIdentity(page: Page, url: string): Promise<{ system?: string; client?: string }> {
  // The address's client, when it has one, is this tab's: a cookie of another client is another logon's.
  const wanted = addressClient(url);
  const ids = (await sessionCookies(page, url)).filter((i) => !wanted || i.client === wanted);
  return ids.length === 1 && ids[0] ? { ...ids[0] } : {};
}

/** "S4H (100)" from SAP's session cookie (see cookieIdentity); "" when it does not tell. */
async function systemFromCookie(f: Frame): Promise<string> {
  let id: { system?: string; client?: string };
  try {
    id = await cookieIdentity(f.page(), f.url());
  } catch {
    return "";
  }
  return id.system ? `${id.system} (${id.client})` : "";
}

async function read(session: WebGuiSession, ended: boolean, gridRows?: number): Promise<ScreenRead> {
  const f = session.frame;
  const script = gridRows !== undefined && gridRows > MAX_GRID_ROWS ? snapshotScript(ended, gridRows) : ended ? SNAPSHOT_UNLESS_ENDED : SNAPSHOT;
  const s = await session.evaluate<Snapshot>(script);
  if (s.ended) return { text: "", ended: s.ended, facts: undefined, locked: undefined };
  const facts = s.facts;
  if (facts?.logon) {
    // The logon screen is not read out: nothing on it is for the agent.
    const text = [`TRANSACTION   PROGRAM ${facts.program || LOGON_PROGRAM}  SCREEN `, `WINDOW wnd[0]  "${facts.title.replace(/"/g, "'")}"`, `NOTE this is the SAP logon screen. ${LOGON_REFUSAL}.`].join("\n");
    return { text, ended: "", facts, locked: undefined };
  }
  const r = s.look as LookResult;
  // S/4HANA's Web GUI has no system information area: the session's facts (its status bar, else its cookie) name the system.
  const system = r.system || (facts?.system ? `${facts.system}${facts.client ? ` (${facts.client})` : ""}` : await systemFromCookie(f));
  const out = [`TRANSACTION ${r.transaction}  PROGRAM ${r.program}  SCREEN ${r.screen}${system ? `  SYSTEM ${system}` : ""}`];
  // A dropped connection first (bench 2026-12-07: drawn over the screen, it was seen only in a screenshot).
  const connection = s.connection || (await outerConnectionLost(session));
  if (connection) out.push(connectionLine(connection));
  // Web GUI's own dialogs first: while one is open, nothing below reacts.
  out.push(...clientPopupLines(s.popups));
  // The viewers' frames are found only for a screen that has one.
  const hasViewer = r.windows.some((w) => w.lines.some((l) => l.endsWith("  html-viewer")));
  const viewers = hasViewer ? await framesOf(session, s.viewers).catch(() => []) : [];
  for (const w of r.windows) {
    out.push(`WINDOW ${w.id}  "${w.title}"`);
    // S/4HANA's button names carry screen-reader noise and "((Ctrl+F2))" (labels.ts); labels drawn apart from their field go into its line (field-labels.ts).
    for (const l of mergeLabels(w.lines.map(buttonLine), new Set(w.named ?? []))) {
      out.push(l);
      if (l.endsWith("  html-viewer")) {
        const v = viewers.find((x) => l.startsWith(`${x.sid}  `));
        if (v) {
          // The text the viewer shows, then its controls.
          const r = await readViewer(session, v.frame);
          out.push(...r.text);
          for (const x of r.lines) out.push(`${v.sid}/${x}`);
        }
      }
    }
  }
  return { text: out.join("\n"), ended: "", facts, locked: s.locked, shown: r.shown ?? {} };
}

/**
 * Runs in the Web GUI frame on `data-ls` brought up to date: the menu
 * entries for the guard, and the focused control when asked (null when it
 * cannot be read), in one round trip.
 */
const guardScript = (focus: boolean): string => `(() => {
  try { (${normalizeLsdata})(); } catch {}
  const menus = (${extractMenus})();
  let focus = null;
  ${focus ? `try { focus = (${focusedControl})(); } catch {}` : ""}
  return { menus, focus };
})()`;
const GUARD = guardScript(false);
const GUARD_FOCUS = guardScript(true);

/** The menu entries, and the focused control when `focus`: what the guard reads besides the view. */
export async function guardFacts(session: WebGuiSession, focus: boolean): Promise<{ menus: MenuEntry[]; focus: FocusFacts | undefined }> {
  const r = await session.evaluate<{ menus: MenuEntry[]; focus: FocusedControl | null }>(focus ? GUARD_FOCUS : GUARD);
  return { menus: r.menus, focus: focus ? await focusOf(session, r.focus) : undefined };
}
