/**
 * Before the first step: why a run cannot start (notStarted), and the clean start: popups closed, the recording's first
 * screen opened fresh.
 */
import { normalizeAction, type NormalizedAction } from "../../guard/action.js";
import { holdsPlaceholder, MASKED } from "../../mask/mask.js";
import { inputsOf } from "../../view/format.js";
import type { ParsedScreen } from "../../view/screen.js";
import { sameButNumbers, where } from "./match.js";
import { cancelPopup, CLOSES, detour, MAX_DETOURS, popupOf } from "./popups.js";
import type { Run } from "./run.js";
import { Abort, first, guarded, GuardRefusal } from "./send.js";

const HOME = new Set(["SESSION_MANAGER", "SMEN", "S000"]);

/** Fiori: is the tab inside its app (parameters, an inner page), not at the app's first page? The state a launchpad keeps for a list (sap-iapp-state) is its first page. */
const insideApp = (address: string): boolean => {
  const m = /^#[A-Za-z0-9_]+-[A-Za-z0-9_]+(?:&\/)?(?:\?(.*))?$/.exec(address);
  return !m || (m[1] ?? "").split("&").some((p) => p !== "" && !/^sap-iapp-state[^=]*=/.test(p));
};

/** Is this the intent of a launchpad app a replay can open at its start: not a transaction's, a Web Dynpro's or a launchpad page's, which need more than their intent. */
export const openable = (intent: string | undefined): intent is string => !!intent && /^[A-Za-z0-9_]+-[A-Za-z0-9_]+$/.test(intent) && !/^(?:Shell-start|Launchpad-)/i.test(intent);

/** Why the run cannot start, from what it was asked and the kind of session: no screen was read and nothing sent yet. */
export function notStarted(run: Run): string | undefined {
  const { options, test, resumed, from, given, vars, sent, info, result } = run;
  const unknown = Object.keys(options.variables ?? {}).filter((k) => !(k in test.variables));
  if (unknown.length) return `the test has no variable ${unknown.map((k) => `\${${k}}`).join(", ")} (it has: ${Object.keys(test.variables).join(", ") || "none"})`;
  // A secret (a password typed in a person recording) is never in the file: the run must give it.
  const missing = inputsOf(test).filter((k) => vars[k] === undefined || (test.variables[k]?.secret === true && given[k] === undefined));
  if (missing.length) return `no value for ${missing.map((k) => `\${${k}}`).join(", ")}`;
  const hidden = test.steps.findIndex((s) => holdsPlaceholder(s.action));
  if (hidden >= 0) return `step ${hidden + 1} holds "${MASKED}" in place of a value that SAP_MASK_FIELDS hid: it is not the value and is never sent to SAP. Record the test again, or write a variable (\${name}) there and give it at replay`;
  if (!test.steps.length) return "the recording has no steps";
  if (options.repair && options.from === undefined) return 'a repair needs "from", the step it is for';
  if (options.verify && options.from === undefined) return '"verify" needs "from", the step the person did by hand (the PREPARED step)';
  if (options.verify && options.repair) return '"verify" and "repair" do not go together: verify judges the step the person did, a repair changes it';
  if (!Number.isInteger(from) || from < 1 || from > test.steps.length) return `"from" is a step of the test, 1 to ${test.steps.length} (got ${from})`;
  // A write is not sent twice. Step `from` itself is not sent by a verify; a repair of it is judged by its rules (repair.ts).
  const twice = [...sent.keys()].filter((n) => n > from || (n === from && !options.verify && !options.repair)).sort((x, y) => x - y);
  if (twice.length)
    return `step ${twice.join(", ")} was sent by the run before and may have written: this would send it again, so nothing was sent. Check in SAP whether it saved. If it did, go on after it: "from":${twice.at(-1)} with "verify", on the screen it led to. If it did not, do that step by hand first (sap_act), then the same. A run from the start, without "from", sends every step again`;
  if (resumed) result.from = from;
  // SAP GUI (scripting) and Web GUI name a screen's controls alike: a recording of one replays on the other
  // (an imported SAP GUI script in Web GUI). Fiori, and SAP GUI read through DIAG, have ids of their own.
  const dynpro = (s: string) => s === "sapgui" || s === "webgui";
  const sameIds = info.surface === test.recorded.surface || (dynpro(info.surface) && dynpro(test.recorded.surface) && test.recorded.method !== "diag");
  if (!sameIds) {
    const on = test.recorded.surface === "fiori" ? "a Fiori" : test.recorded.surface === "webdynpro" ? "a Web Dynpro" : test.recorded.method === "diag" ? "a SAP GUI (DIAG)" : "a SAP GUI or Web GUI";
    return `the test was recorded on ${test.recorded.surface}${test.recorded.method === "diag" ? " through DIAG" : ""}; this session is ${info.surface}, whose controls have other ids. Replay it on ${on} session`;
  }
  // SAP GUI read by scripting and by the DIAG method name controls differently (wnd[0]/usr/ctxtVBAK-VBELN, VBAK-VBELN).
  const method = (m: string | undefined) => (m === "diag" ? "the DIAG method (SAP_GUI_METHOD=diag)" : "SAP GUI scripting");
  if (info.surface === "sapgui" && method(info.method) !== method(test.recorded.method))
    return `the test was recorded through ${method(test.recorded.method)}; this session is read through ${method(info.method)}. The two name controls differently: replay it with the method it was recorded with`;
  return undefined;
}

/** Fiori: closes the popups open now, each with Escape, else with its Cancel or Close, through `closing`. Stops at one that stays. */
export async function closeFioriPopups(run: Run, at: ParsedScreen, say: (what: string) => void): Promise<ParsedScreen> {
  const { readNow, closing } = run;
  let screen = at;
  for (let i = 0; i < MAX_DETOURS; i++) {
    const pop = popupOf(screen);
    if (!pop) break;
    const open = screen.windows.length;
    let how = "closed it with Escape";
    const close = (a: NormalizedAction) =>
      closing(a).catch((e: unknown) => {
        if (e instanceof GuardRefusal) throw new Abort(`popup "${pop.title}" is open, and the replay could not close it: ${first(e)}. Close it in SAP, then run the replay again`);
        throw e;
      });
    await close(normalizeAction({ do: "key", key: "Escape" }));
    screen = await readNow();
    const top = popupOf(screen);
    const button = top && screen.windows.length >= open ? screen.controls.find((c) => c.window === top.id && c.type === "button" && CLOSES.test(c.label.trim())) : undefined;
    if (button) {
      await close(normalizeAction({ do: "press", id: button.id }));
      how = `pressed ${button.label}`;
      screen = await readNow();
    }
    if (screen.windows.length >= open) break;
    say(`popup "${pop.title}" was open: ${how}`);
  }
  return screen;
}

/** Fiori: is the page usable after the fresh open? */
export function ready(s: ParsedScreen): void {
  if (s.logon) throw new Abort("the session is on the logon screen: log on first");
  if (s.covered) throw new Abort("SAP Companion's Quick Tour covers the page, so nothing under it can be clicked. Close it with its own Close button (Escape does not close it), then run the replay again");
}

/** A clean start: popups left open are closed, and the recording's first transaction is opened fresh. */
export async function cleanStart(run: Run, at: ParsedScreen): Promise<ParsedScreen> {
  const { driver, policy, test, vars, info, result, strict, seen, readNow, closing, opensFresh } = run;
  let screen = at;
  // Fiori: popups closed, then the recording's app opened fresh, in the tab reloaded at its address: an open of the app
  // already on screen does nothing, and the launchpad keeps apps with their filters (SAP-50, 2026-12-21).
  if (info.surface === "fiori") {
    const note = (what: string) => void (result.before ??= []).push(what);
    ready(screen);
    screen = await closeFioriPopups(run, screen, note);
    const left = popupOf(screen);
    if (left) throw new Abort(`a popup is open and the replay could not close it: "${left.title}". Answer it, then run the replay again`);
    if (opensFresh) return screen;
    const intent = test.start.transaction;
    if (!openable(intent)) {
      note("the recording names no launchpad app to open: it ran from the screen as it was");
      return screen;
    }
    // Only the app is recorded, not the page in it: a tab already inside the app may be on that page, and stays.
    if (screen.transaction?.toLowerCase() === intent.toLowerCase() && screen.address && insideApp(screen.address)) {
      note(`the recording does not begin with open, and the tab is inside #${intent} already: it ran from the screen as it was`);
      return screen;
    }
    await guarded(driver, policy, seen, normalizeAction({ do: "open", app: `#${intent}` }), undefined, undefined, undefined, true);
    screen = await readNow();
    ready(screen);
    const title = screen.windows[0]?.title;
    const at = `${screen.transaction ?? "no launchpad app"}${title ? ` "${title}"` : ""}`;
    // The launchpad's home can be a page of its own (Launchpad-openFLPPage).
    if (screen.transaction?.toLowerCase() !== intent.toLowerCase() && !(/^Shell-home$/i.test(intent) && /^Launchpad-/i.test(screen.transaction ?? ""))) throw new Abort(`opening #${intent} led to ${at}`);
    if (!sameButNumbers(test.start.title, title, vars)) {
      const other = `opening #${intent} led to ${at}, but the recording started on "${test.start.title}"`;
      if (strict) throw new Abort(`${other}: open that page first, or record the test from {"do":"open","app":"#..."} on`);
      note(other);
    }
    return screen;
  }
  // Web Dynpro: the recording's application, opened fresh at its first screen (what is open in the tab is dropped).
  if (info.surface === "webdynpro") {
    if (test.steps[0]?.action?.do === "open") return screen;
    const app = test.start.transaction;
    if (!app) throw new Abort("the recording does not say which Web Dynpro application it started in: record it again from the application's first screen");
    await guarded(driver, policy, seen, normalizeAction({ do: "open", app, ...(test.start.program ? { config: test.start.program } : {}) }));
    screen = await readNow();
    if ((screen.transaction ?? "").toUpperCase() !== app.toUpperCase()) throw new Abort(`opening ${app} led to ${screen.transaction ?? "no Web Dynpro application"}${screen.title ? ` "${screen.title}"` : ""}`);
    return screen;
  }
  // A popup left open blocks the command field: an Information popup is confirmed, any other is cancelled
  // (Cancel never saves; the /n that follows drops unsaved input, as every replay start does). Where Cancel is off
  // (the ALV Details popup), its button that only closes it; never one that answers (cancelPopup). Each goes through
  // `closing`: none is sent where the guard rates it a write with writes off (an Information popup's Continue can
  // carry a save on).
  for (let i = 0; i < MAX_DETOURS && popupOf(screen); i++) {
    const d = detour(screen);
    const what = d?.what ?? "a popup";
    const stuck = (why: string) => new Abort(`${what} is open, and the replay could not close it: ${why}. Close it in SAP, then run the replay again`);
    if (d?.kind === "pass" && d.action) {
      await closing(d.action as NormalizedAction).catch((e: unknown) => {
        throw stuck(first(e));
      });
      (result.before ??= []).push(`${what} was open: ${d.answer}`);
      screen = await readNow();
      continue;
    }
    const c = await cancelPopup(screen, closing, readNow).catch((e: unknown) => {
      throw stuck(first(e));
    });
    screen = c.screen;
    if (c.stuck) throw stuck(c.stuck);
    (result.before ??= []).push(`${what} was open: ${c.how}`);
  }
  const left = popupOf(screen);
  if (left) throw new Abort(`a popup is open and the replay could not close it: "${left.title}". Answer it, then run the replay again`);
  // A clean start: the recording's first transaction, opened fresh.
  const opens = test.steps[0]?.action;
  const startsClean = opens?.do === "okcode" && /^\/n\S/i.test(String(opens.value ?? ""));
  const t = test.start.transaction;
  if (!startsClean && t && !HOME.has(t.toUpperCase())) {
    await guarded(driver, policy, seen, normalizeAction({ do: "okcode", value: `/n${t}` }));
    screen = await readNow();
    if (strict && test.start.program && screen.program && (screen.program !== test.start.program || screen.screen !== test.start.screen))
      throw new Abort(`/n${t} opened ${where(screen)}, but the recording started on ${where(test.start)}: record the test from /n${t} on`);
  }
  return screen;
}
