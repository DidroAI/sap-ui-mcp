/**
 * Running an action on a Web Dynpro screen: the control is found by its id
 * in the view (view.ts `wdaFind`), the part acted on is marked in the page
 * (controls.ts `markWda`, which checks it is still that control), and
 * Playwright clicks or types there as a person would (Lightspeed listens to
 * the mouse and the keyboard, not to `click()`). Then the action waits for
 * Web Dynpro's round trip (idle.ts).
 *
 *   press    a button, a link; with "button": an entry of the button's menu; a tab or roadmap step by "value"
 *   select   a tab or roadmap step by "value", a radio button, a row of a table or tree by "row"
 *   set      a field: typed, then Tab, which is when Web Dynpro takes the value (no Enter)
 *   check    a checkbox, "value" true (default) or false
 *   combo    a dropdown entry by its text or key; without one, lists the entries (f4, and select with an entry, on a
 *            dropdown are its combo)
 *   f4       the value help of a field (F4 in it)
 *   tree     a tree's row by "row": "how" expand (default), collapse or select
 *   scroll   a table or tree, "to" a row (from 0), next, prev, first or last
 *   key      to the focused element; a hotkey ("Ctrl+E") to the page
 */
import type { Frame, Locator } from "playwright-core";
import { ONE_LINE_NOTE, oneLine } from "../core/action.js";
import { type Action, ActionError } from "../core/types.js";
import { keyOf } from "../fiori/risk.js";
import { keepFocused } from "../browser/tab.js";
import { actionLabel, frozenAt, frozenText, inputReached, notFrozen, reachedLateText, SentAnswer, TabFrozen, tabAnswers, takenLateText, unlessFrozen } from "../browser/frozen.js";
import { dropdownAsCombo, hotkeyPress, menuEntry } from "./assess.js";
import { ACT_ATTR, type Marked, type MarkPart, markWda } from "./controls.js";
import { wdaAnswer, wdaAnswerLeft, wdaBusy, wdaIdle, wdaMark, wdaPageWaits, wdaSentMark, wdaSentSince } from "./idle.js";
import type { WdaControl, WdaPage } from "./page.js";
import { wdaFind } from "./view.js";

/** How long a click or typing may wait for its element. */
const CLICK_MS = 8000;
/** CLICK_MS, or what a test set for its page (idle.ts wdaWait.pages). */
const clickMs = (frame: Frame): number => wdaPageWaits(frame).clickMs ?? CLICK_MS;
/**
 * Clicks do not wait for a navigation Playwright thinks they scheduled: the round trip is waited for by idle.ts,
 * which counts a navigation's request too (a click waited the whole CLICK_MS there under load in tests, and failed).
 */
const clickOptions = (frame: Frame) => ({ timeout: clickMs(frame), noWaitAfter: true }) as const;
/** The most rounds of wheel turns one scroll takes to reach its row. */
const SCROLL_TURNS = 40;
/** After wheel turns: the table moves in the page at once; a request for more rows leaves within this time. */
const WHEEL_LEAD_MS = 200;

export interface WdaTarget {
  c: WdaControl;
  id: string;
}

/**
 * The action running on each frame, for its answer when the tab stops answering (SAP-235): its label, whether the page
 * was given input yet, what the frame had sent SAP then (wdaSentMark), and whether an input that ran out of its own
 * time had reached the page (inputReached).
 */
const acting = new WeakMap<Frame, { label: string; given: boolean; sent: number; at: number; reached?: boolean }>();

/**
 * An input to the frame (a click, keys, text, the wheel), within wdaAnswerMs; never to a tab known not to answer. A
 * click (`pointer`) Playwright gave up before it performed it (a control covered, a page held before it) gave nothing.
 */
function input<T>(frame: Frame, run: () => Promise<T>, pointer = false): Promise<T> {
  const a = acting.get(frame);
  const before = a?.given;
  if (a && !a.given && frozenAt(frame.page()) === undefined) Object.assign(a, { given: true, sent: wdaSentMark(frame), at: Date.now() });
  return wdaAnswer(frame, () =>
    run().catch((e: unknown) => {
      if (a && inputReached(e)) a.reached = true;
      else if (a && pointer && !before && /Timeout \d+ms exceeded/.test(e instanceof Error ? e.message : "")) a.given = false;
      throw e;
    }),
  );
}

/**
 * Runs an action on a Web Dynpro frame with its answer true when the tab stops answering or takes the input late
 * (SAP-235): what was sent, and that a step that may have saved is not to be sent again. Nothing is given to a tab known
 * not to answer.
 */
export async function wdaActing(frame: Frame, action: Action, run: () => Promise<string>): Promise<string> {
  const a: { label: string; given: boolean; sent: number; at: number; reached?: boolean } = { label: actionLabel(action), given: false, sent: 0, at: 0 };
  acting.set(frame, a);
  try {
    await tabAnswers(frame.page(), frame);
    const said = await run();
    // An answer read from a tab that stopped answering meanwhile is not what SAP did.
    notFrozen(frame.page());
    return said;
  } catch (e) {
    if (e instanceof SentAnswer) throw e;
    const sent = a.given && wdaSentSince(frame, a.sent);
    let since = e instanceof TabFrozen ? e.since : frozenAt(frame.page());
    // An input that failed as if nothing was sent, after a round trip of it left or on its own time limit: the page
    // took it late, or holds its script on it now. Asked once, within what is left of the action's wait since the input.
    // After a step that went (afterFirst), an input's failure comes without "so nothing was sent": "did not take the
    // click (the typing, a key) in time", "did not reach the control" (a raw Playwright error before, review of #325).
    const nothing = !(e instanceof ActionError) || /nothing was sent|did not take the (?:click|typing|key) in time|did not reach the control/.test(e.message);
    const late = e instanceof ActionError ? /in time/.test(e.message) : /Timeout/.test(e instanceof Error ? e.message : String(e));
    if (since === undefined && a.given && nothing && (sent || late)) {
      since = await wdaBusy(frame, wdaAnswerLeft(frame, a.at)).then(
        () => undefined,
        (x: unknown) => (x instanceof TabFrozen ? x.since : undefined),
      );
      if (since === undefined && a.reached) throw new SentAnswer(sent ? takenLateText(a.label, false) : reachedLateText(a.label));
    }
    if (since !== undefined) throw new SentAnswer(frozenText(a.label, since, a.given, sent, false));
    throw inputFailed(e, sent);
  } finally {
    if (acting.get(frame) === a) acting.delete(frame);
  }
}

const quote = (s: string) => `"${s}"`;

/** Marks a part of the control and returns what the page said; an ActionError that names the control when it cannot. */
async function markPart(frame: Frame, t: WdaTarget, part: MarkPart, extra: { name?: string; row?: number } = {}): Promise<Marked> {
  const r = await wdaAnswer(frame, () => frame.evaluate(markWda, { dom: t.c.dom, sid: t.c.sid, kind: t.c.kind, label: t.c.label, part, attr: ACT_ATTR, ...extra })).catch((e: Error) => {
    if (e instanceof TabFrozen) throw e;
    return `the page did not answer (${e.message.split("\n")[0]?.slice(0, 80)}): look again`;
  });
  if (typeof r === "string") throw new ActionError(`${t.id}: ${r}.`);
  return r;
}

const marked = (frame: Frame): Locator => frame.locator(`[${ACT_ATTR}]`).first();

/** Clicks the marked element and waits for the round trip. */
async function click(frame: Frame): Promise<string> {
  const mark = wdaMark(frame);
  const loc = marked(frame);
  try {
    await input(frame, () => loc.click(clickOptions(frame)), true);
  } catch (e) {
    if (e instanceof TabFrozen) throw e;
    throw new ActionError(clickFailed(e as Error));
  }
  return wdaIdle(frame, mark);
}

/** Runs in the page: focuses the field just set again, if it is still there and no popup is on top of it. */
export function refocus(req: { attr: string; dom: string }): boolean {
  const e = document.querySelector(`[${req.attr}]`) as HTMLElement | null;
  if (!e || !e.isConnected || !document.getElementById(req.dom)?.contains(e)) return false;
  const popups = Array.from(document.querySelectorAll("[ct^=PW]:is([role=dialog],[role=alertdialog]), [ct=QV][role=dialog]")).filter((d) => (d as HTMLElement).offsetParent !== null || getComputedStyle(d).position === "fixed");
  const top = popups[popups.length - 1];
  if (top && !top.contains(e)) return false;
  e.focus();
  return document.activeElement === e;
}

/** A click Playwright could not make, in one line: not Playwright's call log. */
export function clickFailed(e: Error): string {
  const msg = e.message ?? "";
  if (/ls-errorFrame[^\n]*intercepts pointer events/.test(msg)) return "The click did not reach the control: Web Dynpro shows a server error page over the app (sap_look shows its text), so nothing was sent. Start the app again.";
  if (/intercepts pointer events/.test(msg)) return "The click did not reach the control: a popup or a menu covers it, so nothing was sent. Look again, and close what is on top first.";
  if (/Timeout \d+ms exceeded/.test(msg)) return "The control did not take the click in time, so nothing was sent. Look again.";
  return msg.split("\n")[0]?.slice(0, 200) ?? "The click failed.";
}

/**
 * An input Playwright could not give (a click, typing, a key) said in one line, as clickFailed says a click: not
 * Playwright's call log (OE-wda-tm-fo-compare: "locator.click: Timeout 8000ms exceeded. Call log: ..." on a set). Any
 * other error is returned as it is. `sent`: a request of the action went to SAP before it (wdaActing), so the answer
 * does not say "nothing was sent" (review of #325: a click into the field made a round trip, then the typing timed out).
 */
export function inputFailed(e: unknown, sent = false): unknown {
  if (!(e instanceof Error) || e instanceof ActionError) return e;
  const msg = e.message ?? "";
  if (!/Call log:|Timeout \d+ms exceeded|intercepts pointer events/.test(msg)) return e;
  const typing = /^(?:locator\.|elementHandle\.)?(fill|type|press)\b/.exec(msg)?.[1];
  const said = typing && !/intercepts pointer events/.test(msg) ? `The control did not take the ${typing === "press" ? "key" : "typing"} in time, so nothing was sent. Look again.` : clickFailed(e);
  if (!sent) return new ActionError(said);
  const before = "a request of this action had gone to SAP before";
  return new ActionError(said.includes(", so nothing was sent.") ? said.replace(", so nothing was sent.", `; ${before}.`) : `${said} (${before}: look again before you send it again)`);
}

/**
 * The second step of an action that has sent its first (a menu or list opened, a token removed): its failure says what
 * was sent, not "nothing was sent". A raw Playwright error of the step is said in one line first (inputFailed): it
 * passed through, and wdaActing then answered "so nothing was sent" without the first step (review of #325).
 */
export async function afterFirst<T>(done: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (raw) {
    const e = inputFailed(raw);
    if (!(e instanceof ActionError)) throw e;
    throw new ActionError(`${done}, but then: ${e.message.replace(/,? so nothing was sent/, "")}`);
  }
}

/** Runs in the page: the texts of the tokens of a token field (Lightspeed's TOKENIZER), as the reader reads them (page.ts). */
export function tokenTexts(dom: string): string[] {
  const el = document.getElementById(dom);
  const field = el?.matches("[ct=TOKENIZER]") ? el : (el?.querySelector("[ct=TOKENIZER]") ?? el?.closest("[ct=TOKENIZER]"));
  if (!field) return [];
  return Array.from(field.querySelectorAll("[ct=TOKEN], .lsTokenizer__token, [role=listitem]"))
    .map((x) => (x.textContent ?? "").replace(/[\s\u200b]+/g, " ").trim())
    .filter(Boolean);
}

const tokensOf = (frame: Frame, t: WdaTarget): Promise<string[]> => wdaAnswer(frame, () => frame.evaluate(tokenTexts, t.c.dom)).catch(unlessFrozen([] as string[]));

/** The tokens of `before` that are not in `after`, counted as a multiset: two "*" and one left is one "*" gone. */
export function tokensGone(before: string[], after: string[]): string[] {
  const left = [...after];
  return before.filter((x) => {
    const i = left.indexOf(x);
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
}

const tokenWord = (n: number) => (n > 1 ? "tokens" : "token");

/**
 * Removes the tokens of a token field as a person does: Backspace in its empty input selects the last token, a second
 * Backspace removes it (one on the token itself, when the field has no input beside it). Each removal is a round trip; it stops when no token is left or one did not go. Returns the
 * tokens left. A step that fails after a token went says that it went (`afterFirst`).
 */
async function dropTokens(frame: Frame, t: WdaTarget, tokens: string[]): Promise<string[]> {
  let left = tokens;
  const step = async <T>(run: () => Promise<T>): Promise<T> => {
    const gone = tokensGone(tokens, left);
    return gone.length ? afterFirst(`its ${tokenWord(gone.length)} ${gone.map(quote).join(", ")} removed`, run) : run();
  };
  for (let i = 0; i < tokens.length + 2 && left.length > 0; i++) {
    const now = await step(async () => {
      const m = await markPart(frame, t, "input");
      const mark = wdaMark(frame);
      const loc = marked(frame);
      if (m.token) {
        // No input to start from: the token itself takes the Backspace, and the input comes once it is gone.
        await input(frame, () => loc.press("Backspace", { timeout: clickMs(frame) }));
      } else {
        await input(frame, () => loc.click(clickOptions(frame)));
        await input(frame, () => loc.fill("", { timeout: clickMs(frame) }));
        await input(frame, () => frame.page().keyboard.press("Backspace"));
        await input(frame, () => frame.page().keyboard.press("Backspace"));
      }
      await wdaIdle(frame, mark);
      return tokensOf(frame, t);
    });
    if (now.length >= left.length) break;
    left = now;
  }
  await step(() => markPart(frame, t, "input"));
  return left;
}

/** The refusal of an action while Lightspeed's error page covers the app (SAP-157): sent, it would reach the app behind it. */
export const errorPageRefusal = (error: string): string =>
  `Nothing was sent: Web Dynpro shows a server error over the app${error ? ` (${JSON.stringify(error.slice(0, 120))})` : ""}, and the app takes no input. Start the app again.`;

/** The name an action gives for a tab, step or entry: "value", else "key". */
const nameOf = (a: Action): string => String(a.value ?? a.key ?? "").trim();

function rowOf(a: Action): number | undefined {
  if (typeof a.row === "number") return a.row;
  if (typeof a.node === "string" && /^\d+$/.test(a.node.trim())) return Number(a.node.trim());
  return undefined;
}

const greyed = (c: WdaControl) => c.states.includes("greyed out");

/** Runs one action on the control it names, on a screen just read; the answer's first words say what was done. */
export async function wdaActOn(frame: Frame, page: WdaPage, sent: Action): Promise<string> {
  // Lightspeed's error page covers the app: a click would wait for its whole timeout and fail (SAP-157).
  if (page.error !== undefined) throw new ActionError(errorPageRefusal(page.error));
  // f4, and select with an entry, on a dropdown: its combo, as the judge rated it (assess.ts dropdownAsCombo).
  const action = dropdownAsCombo(sent, page);
  const t = wdaFind(page, String(action.id ?? ""));
  const { c, id } = t;
  const what = `${c.kind} ${id}`;
  if (greyed(c)) throw new ActionError(`${what} is greyed out: it cannot be used now.`);
  await keepFocused(frame.page());
  const verb = action.do === "click" ? "press" : action.do;
  const row = rowOf(action);
  const isTable = c.kind === "table" || c.kind === "tree";

  switch (verb) {
    case "press":
    case "select":
    case "dblclick": {
      if (c.kind === "button" || c.kind === "link") {
        if (verb === "select") break;
        const entry = menuEntry(action);
        if (entry !== undefined) return pressMenu(frame, t, entry);
        // One click, also for dblclick: the judge rated one press (a second could go a step further).
        await markPart(frame, t, "self");
        return `press ${quote(c.label)}; ${await click(frame)}`;
      }
      if (c.kind === "tabs" || c.kind === "roadmap") {
        const name = nameOf(action);
        const part = c.kind === "tabs" ? "tab" : "step";
        const m = await markPart(frame, t, part, { name });
        if (!m.text) throw new ActionError(`${name ? `No ${part} ${quote(name)} in ${id}` : `${verb} on ${id} needs "value": the ${part} by its name`}. ${part === "tab" ? "Tabs" : "Steps"}: ${(m.names ?? []).join(" | ")}.`);
        return `${verb} ${part} ${quote(m.text)}; ${await click(frame)}`;
      }
      if (c.kind === "radio" || (c.kind === "checkbox" && verb === "press")) {
        await markPart(frame, t, "self");
        return `${verb} ${quote(c.label)}; ${await click(frame)}`;
      }
      if (isTable && row !== undefined && verb !== "dblclick") return selectRow(frame, t, row);
      if (isTable) throw new ActionError(`${verb} on ${id} needs "row": the row's number from sap_look, e.g. {"do":"select","id":"${id}","row":0}.`);
      break;
    }
    case "set": {
      if (c.kind === "dropdown") return combo(frame, t, String(action.value ?? ""));
      if (c.kind === "checkbox") return check(frame, t, action.value);
      if (c.kind !== "field") break;
      const m = await markPart(frame, t, "input");
      if (m.readOnly || c.states.includes("read-only")) throw new ActionError(`${what} is read-only: it cannot be typed into.`);
      // Nothing is typed into a password field: its value would reach the ledger and the agent's history.
      const password = await wdaAnswer(frame, () => marked(frame).evaluate((e) => e instanceof HTMLInputElement && e.type === "password")).catch(unlessFrozen(false));
      if (password) throw new ActionError(`${id} is a password field: this server never types a password. Type it yourself.`);
      const raw = action.value == null ? "" : String(action.value);
      const lines = await wdaAnswer(frame, () => marked(frame).evaluate((e) => e.tagName === "TEXTAREA")).catch(unlessFrozen(false));
      const single = oneLine(raw);
      const text = lines ? raw : single.text;
      // A token field (a search criterion: "*" became a token with Enter) holds its tokens beside its input: set
      // replaces them, as typing over a value does. Typing "" left the token, and the answer said it was set (SAP-157).
      const tokens = await tokensOf(frame, t);
      const left = tokens.length ? await dropTokens(frame, t, tokens) : [];
      const gone = tokensGone(tokens, left);
      const removed = gone.length ? `its ${tokenWord(gone.length)} ${gone.map(quote).join(", ")} removed` : "";
      if (left.length)
        throw new ActionError(
          `${quote(text)} was not typed into ${id}: ${removed ? `${removed}, but ` : ""}the field still holds ${left.map(quote).join(", ")}: Web Dynpro did not remove ${left.length > 1 ? "these tokens" : "this token"}. Open its value help ({"do":"f4","id":"${id}"}) and remove the condition there.`,
        );
      const typed = async () => {
        const mark = wdaMark(frame);
        const sent = wdaSentMark(frame);
        const loc = marked(frame);
        await input(frame, () => loc.click(clickOptions(frame)));
        await input(frame, () => loc.fill(text, { timeout: clickMs(frame) }));
        // Tab leaves the field: that is when Web Dynpro takes the value. Enter would also run the field's action. Not
        // pressed again when the field's round trip left (the page took the first Tab, and holds its script on it).
        await input(frame, () => loc.press("Tab", { timeout: clickMs(frame) })).catch(async (e: unknown) => {
          if (e instanceof TabFrozen) throw e;
          // Playwright pressed Tab on the field, and its answer did not come in time: not pressed again.
          if (inputReached(e)) {
            if (wdaSentSince(frame, sent)) throw e;
            throw new ActionError(`${t.id}: ${quote(text)} was typed, but its Tab did not come back in time, so it was not pressed again. Look at the screen (sap_look) before you set it again.`);
          }
          await input(frame, () => frame.page().keyboard.press("Tab"));
        });
        return wdaIdle(frame, mark);
      };
      const idle = removed ? await afterFirst(removed, typed) : await typed();
      const note = !lines && single.had ? ` (${ONE_LINE_NOTE})` : "";
      // Back into the field: a key after the set ("set", then Enter) lands in it, not on the control after it. Focus
      // sends nothing; not when the field is gone or a popup came up.
      await wdaAnswer(frame, () => frame.evaluate(refocus, { attr: ACT_ATTR, dom: t.c.dom })).catch(unlessFrozen(undefined));
      if (removed) return `set ${quote(c.label)} = ${quote(text)}${note} (${removed}); ${idle}`;
      return `set ${quote(c.label)} = ${quote(text)}${note}; ${idle}`;
    }
    case "check":
      if (c.kind === "checkbox") return check(frame, t, action.value);
      break;
    case "combo":
      if (c.kind === "dropdown") return combo(frame, t, nameOf(action));
      break;
    case "f4": {
      if (c.kind !== "field") break;
      if (!c.states.includes("f4")) throw new ActionError(`${what} has no value help.`);
      const m = await markPart(frame, t, "input");
      const mark = wdaMark(frame);
      // A token without an input beside it is focused, not clicked: the click would hit its delete icon and clear the field.
      await input(frame, () => (m.token ? marked(frame).focus({ timeout: clickMs(frame) }) : marked(frame).click(clickOptions(frame))));
      await input(frame, () => frame.page().keyboard.press("F4"));
      return `f4 on ${quote(c.label)}; ${await wdaIdle(frame, mark)}`;
    }
    case "tree": {
      if (!isTable) break;
      if (row === undefined) throw new ActionError(`tree on ${id} needs "row": the row's number from sap_look, e.g. {"do":"tree","id":"${id}","row":0,"how":"expand"}.`);
      const how = String(action.how ?? "expand").toLowerCase();
      if (how === "select") return selectRow(frame, t, row);
      if (how !== "expand" && how !== "collapse") throw new ActionError(`tree "how" is expand, collapse or select, not ${quote(how)}.`);
      const m = await markRow(frame, t, "expander", row);
      if (m.open === null) return `tree ${id} row ${row}: a leaf, nothing to ${how}`;
      if (m.open === (how === "expand")) return `tree ${id} row ${row}: already ${how === "expand" ? "open" : "closed"}`;
      return `tree ${how} ${id} row ${row}; ${await clickRow(frame, m)}`;
    }
    case "scroll":
      if (isTable) return scroll(frame, t, action.to ?? (row !== undefined ? row : "next"));
      break;
  }
  throw new ActionError(`"${action.do}" does not work on ${what}. ${USE[c.kind] ?? "sap_look shows what each control is."}`);
}

/** What works on each kind of control, said when an action does not. */
const USE: Partial<Record<WdaControl["kind"], string>> = {
  button: 'Use press (with "button" for an entry of its menu).',
  link: "Use press.",
  field: "Use set, or f4 for its value help.",
  dropdown: 'Use combo with "key": the entry\'s text or key.',
  checkbox: 'Use check with "value" true or false.',
  radio: "Use select.",
  tabs: 'Use select with "value": the tab\'s name.',
  roadmap: 'Use select with "value": the step\'s name.',
  table: 'Use select with "row", or scroll with "to".',
  tree: 'Use tree with "row" and "how" (expand, collapse, select), or scroll with "to".',
  text: "A text cannot be acted on.",
  section: "A section cannot be acted on.",
};

async function check(frame: Frame, t: WdaTarget, value: unknown): Promise<string> {
  if (t.c.states.includes("read-only")) throw new ActionError(`checkbox ${t.id} is read-only.`);
  const want = !(value === false || value === "false" || value === 0 || value === "" || value === " ");
  const m = await markPart(frame, t, "self");
  if (m.checked === want) return `check ${quote(t.c.label)}: already ${want ? "checked" : "unchecked"}`;
  return `check ${quote(t.c.label)} ${want ? "on" : "off"}; ${await click(frame)}`;
}

async function combo(frame: Frame, t: WdaTarget, wanted: string): Promise<string> {
  const options = t.c.options ?? [];
  if (!wanted) return `combo ${t.id}: nothing chosen. Entries: ${options.join(" | ") || "(none read)"}`;
  if (t.c.states.includes("read-only")) throw new ActionError(`dropdown ${t.id} is read-only.`);
  await markPart(frame, t, "input");
  const mark = wdaMark(frame);
  await input(frame, () => marked(frame).click(clickOptions(frame)));
  const opened = await wdaIdle(frame, mark);
  const m = await markPart(frame, t, "entry", { name: wanted }).catch(async (e: Error) => {
    await input(frame, () => frame.page().keyboard.press("Escape"));
    throw e;
  });
  if (!m.text) {
    await input(frame, () => frame.page().keyboard.press("Escape"));
    throw new ActionError(`No entry ${quote(wanted)} in dropdown ${t.id}. Entries: ${(m.names ?? options).join(" | ")}.`);
  }
  const text = m.text;
  // Still working after the list opened: the entry is not clicked into a step that has not ended.
  if (opened !== "idle") {
    await input(frame, () => frame.page().keyboard.press("Escape"));
    throw new ActionError(`The list of dropdown ${t.id} was opened, but then: ${opened.replace(/: look again in a moment$/, "")}, so ${quote(text)} was not chosen. Look again in a moment, then choose it again.`);
  }
  return afterFirst(`The list of dropdown ${t.id} was opened`, async () => `combo ${quote(t.c.label)} = ${quote(text)}; ${await click(frame)}`);
}

async function pressMenu(frame: Frame, t: WdaTarget, entry: string): Promise<string> {
  if (!t.c.states.includes("menu")) throw new ActionError(`button ${t.id} has no menu: press it without "button".`);
  // A split button's main part runs its own action: its menu opens on its other part.
  await markPart(frame, t, t.c.states.includes("split") ? "opener" : "self");
  const opened = await click(frame);
  const m = await markPart(frame, t, "menu", { name: entry }).catch(async (e: Error) => {
    await input(frame, () => frame.page().keyboard.press("Escape"));
    throw e;
  });
  if (!m.text) {
    await input(frame, () => frame.page().keyboard.press("Escape"));
    throw new ActionError(`No entry ${quote(entry)} in the menu of ${t.id}. Entries: ${(m.names ?? []).join(" | ") || "(none)"}.`);
  }
  const text = m.text;
  // Still working after the menu opened: the entry is not clicked into a step that has not ended, and not said as pressed.
  if (opened !== "idle") {
    await input(frame, () => frame.page().keyboard.press("Escape"));
    throw new ActionError(`The menu of ${t.id} was opened, but then: ${opened.replace(/: look again in a moment$/, "")}, so ${quote(text)} was not pressed. Look again in a moment, then press it again.`);
  }
  return afterFirst(`The menu of ${t.id} was opened`, async () => `press ${quote(t.c.label)} > ${quote(text)}; ${await click(frame)}`);
}

/**
 * Marks a row's part, scrolled to first when the table holds it but does not show it (the agent read it further down,
 * or the table moved): a scroll only reads, and the row is the one the action names.
 */
async function markRow(frame: Frame, t: WdaTarget, part: "row" | "expander", row: number): Promise<Marked & { scrolled?: string }> {
  try {
    return await markPart(frame, t, part, { row });
  } catch (e) {
    if (!(e instanceof ActionError) || !/ is not on show \(rows /.test(e.message)) throw e;
    await scroll(frame, t, row);
    // The wheel turns sent round trips and moved the table: a failure after them does not say "nothing was sent".
    return { ...(await afterFirst(scrolledTo(t, row), () => markPart(frame, t, part, { row }))), scrolled: scrolledTo(t, row) };
  }
}

const scrolledTo = (t: WdaTarget, row: number) => `${t.id} was scrolled to row ${row}`;

/** The click on a row's part, after markRow: said with its scroll when there was one. */
const clickRow = (frame: Frame, m: { scrolled?: string }): Promise<string> => (m.scrolled ? afterFirst(m.scrolled, () => click(frame)) : click(frame));

async function selectRow(frame: Frame, t: WdaTarget, row: number): Promise<string> {
  const m = await markRow(frame, t, "row", row);
  if (m.selected) return `select ${t.id} row ${row}: already selected`;
  return `select ${t.id} row ${row}; ${await clickRow(frame, m)}`;
}

/**
 * Scrolls a table or tree with the mouse wheel over it, as a person does, until the row asked for is the first on
 * show (or the last rows are). Web Dynpro scrolls the rows it holds in the page itself and asks the server for more
 * as they run out; how far one turn goes varies, so each turn is measured.
 */
async function scroll(frame: Frame, t: WdaTarget, to: unknown): Promise<string> {
  let m = await markPart(frame, t, "table");
  const s0 = m.shown ?? { first: 0, last: -1, total: 0 };
  const page = Math.max(1, s0.last - s0.first + 1);
  const want = (s: { first: number; total: number }): number => {
    const n = typeof to === "number" ? to : to === "first" ? 0 : to === "last" ? s.total - page : to === "prev" ? s0.first - page : s0.first + page;
    return Math.max(0, Math.min(n, Math.max(0, s.total - page)));
  };
  if (!["first", "last", "next", "prev"].includes(String(to)) && typeof to !== "number") throw new ActionError('scroll "to" is a row number (from 0), "next", "prev", "first" or "last".');
  let s = s0;
  let still = 0;
  for (let turn = 0; turn < SCROLL_TURNS && s.first !== want(s); turn++) {
    const box = await wdaAnswer(frame, () => marked(frame).boundingBox());
    if (!box) throw new ActionError(`${t.id} is not on show: look again.`);
    const mark = wdaMark(frame);
    const rows = want(s) - s.first;
    await input(frame, () => frame.page().mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 200)));
    // A turn of the wheel moves a row, turns in a row up to two each: as many as the way is, the next turn corrects.
    for (let i = 0; i < Math.max(1, Math.ceil(Math.abs(rows) / 2)); i++) await input(frame, () => frame.page().mouse.wheel(0, Math.sign(rows) * 100));
    const idle = await wdaIdle(frame, mark, undefined, wdaPageWaits(frame).wheelLeadMs ?? WHEEL_LEAD_MS);
    if (idle !== "idle") return `scroll ${t.id}: ${idle}`;
    m = await markPart(frame, t, "table");
    const n = m.shown ?? s;
    still = n.first === s.first ? still + 1 : 0;
    s = n;
    if (still >= 2) break;
  }
  return `scroll ${t.id}: rows ${s.first} to ${s.last} of ${s.total} on show`;
}

/** Scrolls a table or tree so that `row` is the first on show (as near as it goes); says where it is now. */
export function wdaScrollTo(frame: Frame, t: WdaTarget, row: number): Promise<string> {
  return scroll(frame, t, row);
}

/** A key, to the focused element of the frame's page. */
export async function wdaKey(frame: Frame, action: Action): Promise<string> {
  const k = keyOf(action);
  // A hotkey ("Ctrl+F", "Shift+F3"): the judge took it as a press of the button it is bound to.
  const press = k && k.name !== "back" ? k.press : hotkeyPress(action.key ?? action.value);
  if (!press)
    throw new ActionError(
      `Unknown key ${JSON.stringify(action.key ?? action.value ?? "")} for a Web Dynpro app. Keys: Enter, Space, Escape, Tab, Shift+Tab, F4, arrows, PageUp, PageDown, Home, End, Delete, Backspace, and a button's hotkey (Ctrl+E).`,
    );
  await keepFocused(frame.page());
  const mark = wdaMark(frame);
  await input(frame, () => frame.page().keyboard.press(press));
  return `key ${press}; ${await wdaIdle(frame, mark)}`;
}
