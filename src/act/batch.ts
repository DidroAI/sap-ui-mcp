/**
 * Several actions in one `sap_act` call: `{"actions":[...]}`.
 *
 * An agent that sees a screen with six fields knows the six `set`s and the
 * Enter that sends them. One call per action costs a model turn each; a batch
 * costs one. What a batch must not do is go on blind: the ids the agent sent
 * are the ids of the screen it saw. So after each action the server reads the
 * screen and ends the batch, before the next action, when
 *
 * - a popup opened (it asks something the agent has not read), unless the
 *   next action's id is in that popup and it does not write (`goesOnAfter`);
 * - the status bar shows an error, a warning or a termination (a warning an
 *   Enter raised on its own screen is first accepted with Enter, `MAX_WARNINGS`
 *   at most, each judged by the guard as a typed Enter: batch-runner.ts `acceptWarnings`; an error an Enter or a typed
 *   field raised goes on into the next actions that type into the same screen, up to an Enter that sends them; any
 *   other action then, and a write later in the batch, waits: batch-runner.ts `runBatch`);
 * - the screen is another one (transaction, program or screen number), and
 *   the next action is not sure to belong there (`goesOnAfter` in batch-runner.ts:
 *   it goes on when the next action's id is on the new screen and it does
 *   not write);
 * - the step's `expect` is not met;
 * - SAP is still working on the step, or its answer was lost (`lostAnswer`).
 * - the step may write (the guard judged it a commit, and it ran): its line keeps SAP's message from right
 *   after it, and no later step runs, so no later message can hide that a write happened (batch-runner.ts `runBatch`).
 *   Not a step that is a write only because nothing says it is safe (guard/guard.ts `merelyUnknown`) when SAP
 *   showed no message and no new popup after it (`shownAfter`), and it stayed on its screen.
 * - SAP's message after a step says it saved (view/screen.ts `savedMessage`), whatever the guard rated the step:
 *   as after a write (the Enter that accepts a Save's warning posts, SAP-256). Any other new success or
 *   information message is kept on the step's line, and the batch goes on.
 *
 * A step says what it knows will happen with `expect`, and the batch goes on
 * through it: `{"screen":"4001"}` (also `transaction`, `title`),
 * `{"popup":true}`, `{"status":"W"}`; `{"screen":"*"}` is any screen. The server ends the batch too when an
 * action fails or is refused (server.ts): each
 * action of a batch has its own guard decision, as if it were sent alone.
 *
 * This file is the part without a session: reading the batch, and the rules.
 */
import { emptyOkcode, LOOK, type NormalizedAction, normalizeAction } from "../guard/action.js";
import { okcodeKind, sameTransaction } from "../guard/guard.js";
import { type ReadArgs, readArgsOf } from "../core/reads.js";
import { ActionError } from "../core/types.js";
import { isPopupId, type ParsedScreen, parseScreen, stillWorking } from "../view/screen.js";
import { endsWithId, idSegments } from "../core/ids.js";

/**
 * The most warnings one Enter of a batch accepts, each with an Enter of its own. Live (Web GUI ECC, bench
 * 2026-12-05): each warning cost the agent a turn of a lone Enter (FB50 "relevant to tax", ME21N "Can
 * delivery date be met?" then "Delivery date is in the past").
 */
export const MAX_WARNINGS = 3;

/** An Enter: the key a warning is accepted with. */
export const isEnter = (a: { do: string; key?: unknown }): boolean => a.do === "key" && (a.key === 0 || a.key === "Enter");

/**
 * The most actions one call runs. A longer list is read and checked whole (parseBatch, batch-runner.ts batchRefusal);
 * its first MAX_BATCH entries run, and the answer names the rest to send next (batch-runner.ts runBatch).
 */
export const MAX_BATCH = 20;

/** What a step says the screen is like after it. */
export interface Expect {
  /** The screen (dynpro) number, "4001"; leading zeros do not count. */
  screen?: string;
  transaction?: string;
  /** Text the title of the window in front contains. */
  title?: string;
  /** A message type (S, I, W, E, A), or text the status bar's message contains. */
  status?: string;
  /** true: this step opens a popup. false: no popup is open after it. */
  popup?: boolean;
}

export interface BatchStep {
  /** The action's number in the list the agent sent, from 1 (a step that is not run leaves a gap). */
  n: number;
  action: NormalizedAction;
  /** Said after the step's own line in the answer: the action after it did not run, and why. */
  note?: string;
  expect?: Expect;
  /** The answer shows the screen after this step too, not only the last one. */
  show: boolean;
  /** This step may write on a screen the agent has not seen in this batch (see `unseenWrite`). */
  unseen: boolean;
  /**
   * A read, not an action: `{"do":"look","id":..,"rows":..,"cols":..}`. It answers what sap_look with those
   * arguments would, on the screen after the step before it. It is never judged by the guard and never acts.
   */
  read?: ReadArgs;
}

const EXPECT_KEYS = ["screen", "transaction", "title", "status", "popup"];
const EXPECT_HELP = '"expect" is an object with any of: "screen" (the screen number), "transaction", "title", "status" (S, I, W, E, A, or text of the message), "popup" (true or false), e.g. {"screen":"4001"}.';

function parseExpect(raw: unknown): Expect | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ActionError(EXPECT_HELP);
  const out: Expect = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === undefined || v === null) continue;
    if (!EXPECT_KEYS.includes(k)) throw new ActionError(`"expect" has no "${k.slice(0, 40)}". ${EXPECT_HELP}`);
    if (k === "popup") {
      if (typeof v !== "boolean") throw new ActionError('"expect": "popup" is true or false.');
      out.popup = v;
    } else {
      if (typeof v !== "string" && typeof v !== "number") throw new ActionError(`"expect": "${k}" is a string.`);
      const s = String(v).trim();
      if (s) out[k as "screen" | "transaction" | "title" | "status"] = s;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * An okcode that starts a transaction ("/nVA03") says where it leads: the
 * batch goes on into that transaction's first screen, as if the step said
 * {"transaction":"VA03"}. Agents write a batch that way (seen on live
 * systems: without it, every such batch ran its first action only). The
 * actions after it are still checked one by one: an id that is not on that
 * screen fails and ends the batch with the screen, and a write there does not
 * run unless its step says "unseen" (`unseenWrite`).
 */
function opens(action: NormalizedAction): Expect | undefined {
  // A Fiori app opened by its intent: whatever page it shows is the one asked for.
  if (action.do === "open") return { screen: ANY };
  if (action.do !== "okcode" || typeof action.value !== "string" || !/^\/[nN*]/.test(action.value.trim())) return undefined;
  const k = okcodeKind(action.value);
  // "/nPurchaseOrder-manage" is a Fiori app's intent (the Fiori surface opens it), not a transaction a header would name.
  return k.kind === "transaction" && !/[-#]/.test(k.tcode) ? { transaction: k.tcode } : undefined;
}

/** `expect` "*": any screen, transaction or title. */
export const ANY = "*";

/** What the answer says in place of an Enter that came right after an okcode. */
export const SKIPPED_ENTER = "(skipped Enter: okcode already submits)";

/** `{"do":"look"}`: not an action; agents send it for the screen after the step before it. */
export function isLook(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const d = (raw as { do?: unknown }).do;
  return typeof d === "string" && d.trim().toLowerCase() === LOOK;
}

/**
 * A key 0 or Enter with nothing else said about it, or only "whatever comes"
 * (expect any screen, or a popup): agents add that to the Enter after an
 * okcode to mean "and then the transaction's first screen". Live (SAP GUI,
 * FB50, 2026-11-25), {"popup":true} on it ran the Enter on an empty initial
 * screen: "Enter valid date", and the fields stayed closed.
 */
const vague = (e: Expect | undefined) => !e || Object.entries(e).every(([k, v]) => v === undefined || (k === "screen" && v === ANY) || (k === "popup" && v === true));
/** Enter alone, or with only "show" (the screen after it, which the okcode's step then shows: SAP-149, SMEN). */
const bareEnter = (s: BatchStep) => s.action.do === "key" && (s.action.key === 0 || s.action.key === "Enter") && vague(s.expect) && !s.unseen;

/**
 * The steps of a batch, each action normalised as `sap_act` normalises one.
 * Any step that is not a valid action refuses the whole batch: nothing runs.
 * An empty list is no steps: the server answers with the screen.
 *
 * Habits of agents taken as meant rather than refused:
 * - `{"do":"look"}` asks for the screen after the action before it (`show`);
 *   with "id", "rows", "cols" or "full" it is a read step (`read`): what
 *   sap_look with them answers (bench 2026-12-04: 360 such steps were sent,
 *   and each cost the agent a sap_look of its own);
 * - an okcode with no command ({"do":"okcode","id":"","key":""}) and only looks after it sends nothing: the
 *   looks answer (`emptyOkcodes` lists it);
 * - a bare Enter right after an okcode (read steps between do not count; "show" moves to the okcode)
 *   does not run: the okcode already submitted. Live, 110 batches sent both; 42 then hit an error status, and
 *   once the extra Enter went past VF01's first screen and billed the wrong
 *   document. The okcode's line says it was skipped.
 *
 * `first`: the number of the first entry. 0 when the server put a step of its own before the agent's list (a top-level
 * "okcode" beside "actions"), so that the numbers of the answer are the agent's.
 */
export function parseBatch(input: unknown, first = 1): BatchStep[] & { emptyOkcodes?: number[] } {
  if (!Array.isArray(input)) throw new ActionError('"actions" is a list of actions, e.g. [{"do":"set","id":"ctxtVBAK-AUART","value":"OR"},{"do":"key","key":0}].');
  const steps: BatchStep[] & { emptyOkcodes?: number[] } = [];
  /** The numbers of okcodes with no command that were not sent (emptyOkcode). */
  const skipped: number[] = [];
  /** The last action (not a read): a bare look shows the screen after it. */
  let lastAct: BatchStep | undefined;
  /** An okcode with only read steps after it: a bare Enter now comes right after it. */
  let okcode: BatchStep | undefined;
  for (const [i, raw] of input.entries()) {
    const n = i + first;
    if (isLook(raw)) {
      const read = readArgsOf(raw);
      if (read) {
        steps.push({ n, action: { do: LOOK } as unknown as NormalizedAction, show: false, unseen: false, read });
        continue;
      }
      // The screen after the last action: a read before it acts on nothing.
      if (lastAct) lastAct.show = true;
      okcode = undefined;
      continue;
    }
    let step: BatchStep;
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) step = { n, action: normalizeAction(raw), show: false, unseen: false };
      else {
        const { expect, show, unseen, ...rest } = raw as Record<string, unknown>;
        // An okcode with no command and only looks after it: nothing to send, the looks answer (emptyOkcode).
        if (emptyOkcode(rest) && input.slice(i + 1).every(isLook)) {
          skipped.push(n);
          continue;
        }
        // [focus X, f4]: value help on X, the field just focused (0.8.3 release check: 5 failed calls).
        const focused = lastAct?.action.do === "focus" && typeof lastAct.action.id === "string" ? lastAct.action.id : undefined;
        if (focused && typeof rest.do === "string" && rest.do.trim().toLowerCase() === "f4" && (typeof rest.id !== "string" || !rest.id.trim())) rest.id = focused;
        if (show !== undefined && show !== null && typeof show !== "boolean") throw new ActionError('"show" is true or false.');
        if (unseen !== undefined && unseen !== null && typeof unseen !== "boolean") throw new ActionError('"unseen" is true or false.');
        const action = normalizeAction(rest);
        const e = parseExpect(expect) ?? opens(action);
        step = { n, action, ...(e ? { expect: e } : {}), show: show === true, unseen: unseen === true };
      }
    } catch (e) {
      if (e instanceof ActionError) throw new ActionError(`Action ${n} of ${input.length + first - 1}: ${e.message}\nNothing ran.`);
      throw e;
    }
    // Reads between change nothing: [okcode, look id, Enter] submits twice as [okcode, Enter] does (VF01).
    if (okcode && bareEnter(step)) {
      okcode.note = SKIPPED_ENTER;
      if (step.show) okcode.show = true;
      okcode = undefined;
      continue;
    }
    steps.push(step);
    lastAct = step;
    okcode = step.action.do === "okcode" ? step : undefined;
  }
  if (skipped.length) steps.emptyOkcodes = skipped;
  return steps;
}

/** Why a batch ends after a step. */
export interface Stop {
  why: "popup" | "status" | "screen" | "expect" | "busy" | "lost" | "tab";
  text: string;
}

/**
 * A view read after SAP's answer to a step was lost on the connection (the
 * DIAG method): that look took the last screen read as the state, and actions
 * go on from it. The agent sees that screen before anything acts on it: the
 * session's real state is not known.
 */
export const lostAnswer = (view: string): boolean => /^NOTE SAP's answer to the last step was lost/m.test(view);

const popups = (s: ParsedScreen) => s.windows.filter((w) => /^wnd\[[1-9]\d*\]$/.test(w.id));
const number = (s: string | undefined) => (s ?? "").trim().replace(/^0+(?=\d)/, "");
const same = (a: string | undefined, b: string | undefined) => (a ?? "").trim().toUpperCase() === (b ?? "").trim().toUpperCase();
/** Where a screen is, in words: "ZA02, program SAPMZA02, screen 300 (\"Check\")"; in the launchpad's Web GUI frame, "ME22N in PurchaseOrder-display, ...". */
export const where = (s: ParsedScreen) =>
  [s.frameTransaction ? `${s.frameTransaction}${s.transaction ? ` in ${s.transaction}` : ""}` : s.transaction, s.program && `program ${s.program}`, s.screen && `screen ${s.screen}`].filter(Boolean).join(", ") + (s.title ? ` ("${s.title}")` : "");

/**
 * Actions that type or mark and send nothing to SAP on SAP GUI: the status
 * bar after them is the one from before. An error that was there when the
 * batch began does not end it at the first field the agent corrects.
 */
const LOCAL = new Set(["set", "check", "focus", "scroll"]);

function statusMet(s: ParsedScreen, want: string): boolean {
  if (!s.status) return false;
  if (/^[SIWEA]$/i.test(want)) return (s.status.type ?? "").toUpperCase() === want.toUpperCase();
  return s.status.text.toLowerCase().includes(want.toLowerCase());
}

/**
 * Did the step lead to another screen? With a popup open the header names the popup's screen, so the main window's title is compared.
 * In the launchpad's Web GUI frame the intent stays while the frame's transaction changes, and a change and a display
 * transaction share program and screen (ME22N and ME23N: SAPLMEGUI 0014): the frame's transaction is compared too.
 */
function moved(before: ParsedScreen, after: ParsedScreen): boolean {
  if ((before.transaction || after.transaction) && !same(before.transaction, after.transaction)) return true;
  if ((before.frameTransaction || after.frameTransaction) && !same(before.frameTransaction, after.frameTransaction)) return true;
  const pb = popups(before).length;
  const pa = popups(after).length;
  if (pb === 0 && pa === 0) return !same(before.program, after.program) || number(before.screen) !== number(after.screen);
  if (pb !== pa) return (before.windows[0]?.title ?? "") !== (after.windows[0]?.title ?? "");
  return false;
}

/**
 * The same screen, for a write: the same place (`moved`), and the same popups, by title. One popup in place
 * of another ("Information" gone, "Post document?" open) is another screen, whatever it counts.
 */
export function samePlace(a: ParsedScreen, b: ParsedScreen): boolean {
  if (moved(a, b)) return false;
  const pa = popups(a);
  const pb = popups(b);
  return pa.length === pb.length && pa.every((w, i) => w.title === pb[i]?.title);
}

/**
 * What a read step changed beyond rows: a popup, another screen, or a new status bar. A read that scrolls a
 * table sends SAP a request, and SAP may answer with any of these; the next action was not written for it.
 */
export function readChanged(before: ParsedScreen, after: ParsedScreen): Stop | undefined {
  const top = popups(after).at(-1);
  if (!samePlace(before, after)) return top && popups(after).length >= popups(before).length ? { why: "popup", text: `a popup opened ("${top.title}")` } : { why: "screen", text: `the screen changed: it is now ${where(after)}` };
  const a = after.status;
  const b = before.status;
  if ((a?.type ?? "") !== (b?.type ?? "") || (a?.text ?? "") !== (b?.text ?? "")) return { why: "status", text: a?.text ? `the status bar shows ${a.type ? `${a.type}: ` : ""}${a.text}` : "the status bar changed" };
  return undefined;
}

/**
 * The popups of any view: SAP GUI and Web GUI windows, Web Dynpro's (popup1), Fiori's POPUP lines (a dialog, a
 * popover). Each has its name for a line and a key: its title and what it says (the label and value of its controls;
 * on Fiori, its indented lines), so a popup SAP replaced by another of the same title ("Information") is seen.
 */
const popupsOf = (s: ParsedScreen): { name: string; key: string }[] => {
  const windows = s.windows
    .filter((w) => isPopupId(w.id))
    .map((w) => ({
      name: `"${w.title}"`,
      key: [w.title, ...s.controls.filter((c) => c.window === w.id).map((c) => `${c.label}=${c.value}`)].join("\n"),
    }));
  const lines = s.text.split("\n");
  const fiori = lines.flatMap((l, i) => {
    if (!l.startsWith("POPUP ")) return [];
    const end = lines.findIndex((x, k) => k > i && !x.startsWith(" "));
    return [{ name: / ("[^"]*")/.exec(l)?.[1] ?? /#\S+/.exec(l)?.[0] ?? l.slice(6, 66), key: [l, ...lines.slice(i + 1, end < 0 ? undefined : end)].join("\n") }];
  });
  return [...windows, ...fiori];
};
/** Fiori messages drawn on the page, not as a toast: a message strip, the entries of a message popover or view. */
const fioriMessages = (s: ParsedScreen): string[] =>
  s.text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /\bMessage(Strip|ListItem|Item)\b/.test(l));

/**
 * What SAP showed right after a step, in words for its line: its status bar, toast or Web Dynpro message, a popup that
 * opened (any surface), a Fiori message strip or message entry that was not there before. Undefined when nothing.
 */
export function shownAfter(before: ParsedScreen, after: ParsedScreen): string | undefined {
  const st = after.status;
  const pb = popupsOf(before);
  const pa = popupsOf(after);
  // More popups, or as many and the top one is another or says something else (SAP's "Information" replaced by its
  // result, also called "Information"). A popup whose own control changed its content stops too (as before SAP-90).
  const opened = pa.length > pb.length || (pa.length > 0 && pa.length === pb.length && pa.at(-1)?.key !== pb.at(-1)?.key);
  const had = new Set(fioriMessages(before));
  const strip = fioriMessages(after).find((l) => !had.has(l));
  const text = strip && (/"((?:[^"\\]|\\.)*)"/.exec(strip)?.[1] ?? strip);
  return (
    [
      st?.text && `SAP said "${st.type ? `${st.type}: ` : ""}${st.text}"`,
      opened && `a popup opened (${pa.at(-1)?.name ?? '""'})`,
      text && `the page shows "${text.slice(0, 160)}"`,
    ]
      .filter(Boolean)
      .join(", and ") || undefined
  );
}

/**
 * An error SAP showed as its answer to a step that closed a popup (SE16's "Abend during choice of selection criteria"
 * after Cancel, field test 2026-12-15: 3 runs), and the next action is an okcode that leaves the transaction: there is
 * nothing left to correct on that screen, so the batch goes on into it (the guard judges it as ever).
 */
export function leavesAfterClose(before: ParsedScreen, after: ParsedScreen, next: NormalizedAction): boolean {
  if (after.status?.type !== "E" || popups(after).length >= popups(before).length) return false;
  if (next.do !== "okcode" || typeof next.value !== "string" || !/^\/n/i.test(next.value.trim())) return false;
  return okcodeKind(next.value).kind !== "close";
}

/**
 * Why the batch ends after this step, given the screen before and after it;
 * undefined when the next action may run. `inPage`: the action sent SAP nothing (Driver `stayedInPage`), whatever its
 * answer's words. Field test 2026-12-15 (VA03 document flow): a Web GUI tree select done in the page stopped the batch on
 * "E: Select a sales document", shown since the call before (SAP-140); a reworded note did so again (SAP-144).
 */
export function stopAfter(action: NormalizedAction, before: ParsedScreen, after: ParsedScreen, expect?: Expect, inPage = false): Stop | undefined {
  if (stillWorking(after.text)) return { why: "busy", text: "SAP is still working on it: the screen is from before the step" };
  if (lostAnswer(after.text)) return { why: "lost", text: "SAP's answer to it was lost on the connection: the screen is the last one read" };
  const pb = popups(before);
  const pa = popups(after);
  const top = pa.at(-1);
  const opened = !!top && (pa.length > pb.length || (pa.length === pb.length && top.title !== pb.at(-1)?.title));
  if (opened && expect?.popup !== true) return { why: "popup", text: `a popup opened ("${top.title}")` };
  const st = after.status;
  if (st?.type && /^[EWA]$/.test(st.type)) {
    // A message that was there before a step that sent SAP nothing is no answer to it: the step did not stop on it.
    // The status line is compared, type and text; the step's own words are not read.
    const left = (LOCAL.has(action.do) || inPage) && before.status?.type === st.type && before.status.text === st.text;
    if (!left && !(expect?.status && statusMet(after, expect.status))) return { why: "status", text: `the status bar shows ${st.type}: ${st.text}` };
  }
  const named = expect?.screen !== undefined || expect?.transaction !== undefined || expect?.title !== undefined;
  // A popup the step said it opens is not another screen: the screen below is still there.
  if (!named && !(opened && expect?.popup === true) && moved(before, after)) return { why: "screen", text: `the screen changed: it is now ${where(after)}` };
  if (!expect) return undefined;
  const unmet: string[] = [];
  if (expect.screen !== undefined && expect.screen !== ANY && number(expect.screen) !== number(after.screen)) unmet.push(`screen ${expect.screen} (it is ${after.screen ?? "unknown"})`);
  // SAP Easy Access is SMEN on one surface and SESSION_MANAGER on another (S/4): the home screens are one (sameTransaction).
  // In the launchpad's Web GUI frame, the frame's transaction too (FB03 typed in SalesOrder-display, M5 2026-12-22).
  const inFrame = after.frameTransaction !== undefined && sameTransaction(expect.transaction ?? "", after.frameTransaction);
  if (expect.transaction !== undefined && expect.transaction !== ANY && !sameTransaction(expect.transaction, after.transaction) && !inFrame)
    unmet.push(`transaction ${expect.transaction} (it is ${after.frameTransaction ?? after.transaction ?? "unknown"})`);
  if (expect.title !== undefined && expect.title !== ANY && !(after.title ?? "").toLowerCase().includes(expect.title.toLowerCase())) unmet.push(`a title with "${expect.title}" (it is "${after.title ?? ""}")`);
  if (expect.status !== undefined && !statusMet(after, expect.status)) unmet.push(`status ${expect.status} (${st ? `it is ${st.type ? `${st.type}: ` : ""}${st.text}` : "the status bar is empty"})`);
  if (expect.popup === true && !opened) unmet.push("a popup (none opened)");
  if (expect.popup === false && top) unmet.push(`no popup ("${top.title}" is open)`);
  return unmet.length ? { why: "expect", text: `expected ${unmet.join(", ")}` } : undefined;
}

/** A container segment that names no control on its own: a control's shell and its container. */
const GENERIC = /^(shell|shellcont)(\[\d+\])?$/;

/**
 * An action's note with each id of a control in a window's user area cut to
 * its last part, as the compact view names it: "set wnd[0]/usr/tabsTAXI/
 * tabpT\01/ssubBODY:SAPMV45A:4400/.../ctxtRV45A-MABNR[1,0]" is "set
 * ctxtRV45A-MABNR[1,0]" (ME21N: 7 such lines of 200 characters in one batch).
 * A shell keeps the control it belongs to: "cntlGRID1/shell".
 */
export function shortNote(note: string): string {
  return note.replace(/\bwnd\[\d+\]\/usr\/((?:[^\s/"]+\/)*[^\s/"]+)/g, (_m, path: string) => {
    const segs = idSegments(path);
    let at = segs.length - 1;
    while (at > 0 && GENERIC.test(segs[at] ?? "")) at--;
    return segs.slice(at).join("/").replace(/\/shellcont\//g, "/");
  });
}

/** From this long on, the Fiori wait after a step is still said: a slow step. */
export const SLOW_MS = 5000;

/**
 * An action's note as its log line gives it (bench 2026-12-08: 6.2k tokens a run, said on every step): a wait that
 * ended well and soon ("; idle (waitForUI5, 1012 ms)") is left out, a slow or troubled one stays. On Fiori, the
 * control's type and id go when the id is the one the agent wrote, or a tail of it: "press Button #btnGo" is "press".
 */
export function trimNote(note: string, wrote: unknown, fiori: boolean): string {
  let out = note.replace(/; idle \((?:waitForUI5|busy state|requests and busy state), (\d+) ms\)/g, (m, ms: string) => (Number(ms) < SLOW_MS ? "" : m));
  if (!fiori || typeof wrote !== "string") return out;
  const w = wrote.trim().replace(/^#/, "");
  const echo = /^(\w+) [\w.]+ #(\S+?)(?=;|\s|$)/.exec(out);
  const id = echo?.[2];
  if (echo && id && w && (id === w || (w.endsWith(id) && /[-:.]/.test(w.charAt(w.length - id.length - 1))))) out = `${echo[1]}${out.slice(echo[0].length)}`;
  return out;
}

/** The id of a line of a view: what stands before its first two spaces, without a cell's [col,row]. */
const lineId = (l: string) => (l.split("  ", 1)[0] ?? "").replace(/\[\d+,\d+\]$/, "");

/**
 * Is the control `id` on the screen `view` shows (compact or full)? A line's
 * id is it, or ends with it after a "/"; a table cell counts by its column
 * (any row). A Fiori control counts where its id stands in a line, as the
 * compact view writes it ("#tail") or the full one ("id=<full id>"), sent
 * with or without "#", as that tail or as a longer one (the driver finds a
 * control by a tail of its id cut at "--" or "::", or at "-", ":" or "." when
 * 4 characters or more: src/surfaces/fiori/page/look.ts idsOf). Live 2026-11-23: a
 * batch stopped after a tile press opened the app, though the next id
 * ("SalesOrder-inner", sent without "#") was on it.
 */
export function idOn(view: string, id: string): boolean {
  const want = id.trim().replace(/\[\d+,\d+\]$/, "");
  if (!want) return false;
  const fiori = view.startsWith("FIORI");
  const bare = want.replace(/^#/, "").replace(/^id=/, "");
  /** `x` ends with the tail `y`, cut as the Fiori driver cuts (src/surfaces/fiori/page/look.ts idsOf). */
  const tailOf = (x: string, y: string) => x.length > y.length && x.endsWith(y) && (/(--|::)$/.test(x.slice(0, x.length - y.length)) || (y.replace(/^:+/, "").length >= 4 && /[-:.]/.test(x.charAt(x.length - y.length - 1))));
  for (const l of view.split("\n")) {
    const got = lineId(l);
    if (got === want || (fiori ? got.endsWith(`/${want}`) : endsWithId(got, want))) return true;
    if (!fiori && !want.startsWith("#")) continue;
    for (const m of l.matchAll(/(?:^|\s)(?:#|id=)(\S+)/g)) {
      // Fiori: an id inside a list ("DISABLED #a \"A\", #b") or brackets ("(menu: #x)") ends before the "," or ")".
      const shown = fiori ? (m[1] ?? "").replace(/[),]+$/, "") : (m[1] ?? "");
      if (shown === bare || tailOf(shown, bare) || tailOf(bare, shown)) return true;
    }
  }
  return false;
}

/**
 * The lines of the popup in front (from the last `WINDOW wnd[N]` line, N > 0),
 * "" when no popup is open: where the next action of a batch must be for the
 * batch to go on through a popup the step before opened (ME23N "Other
 * Document" then the document number in its popup, live 2026-11-23).
 */
export function popupPart(view: string): string {
  const lines = view.split("\n");
  let at = -1;
  lines.forEach((l, i) => {
    if (/^WINDOW wnd\[[1-9]\d*\]/.test(l)) at = i;
  });
  return at < 0 ? "" : lines.slice(at).join("\n");
}

/**
 * Why a write must not run here, in a batch: the screen it would write on is
 * not the one the agent saw when it sent the batch (a step's `expect` let the
 * batch go on through a new screen or a popup). SAP raises no message for
 * wrong but valid data (another customer, a zero price), so the stop rules
 * cannot catch it: the agent sees the screen first, then sends the write, or
 * says it knows that screen with "unseen": true on the step. Undefined when
 * the write may run.
 */
export function unseenWrite(step: BatchStep, start: ParsedScreen, now: ParsedScreen): string | undefined {
  if (step.unseen) return undefined;
  if (samePlace(start, now)) return undefined;
  return `it may write, on a screen you have not seen in this batch (${where(now)}). Read the screen below, then send it, or mark the step "unseen": true when you know that screen`;
}

/**
 * Why a write must not run: SAP is not on the screen the agent was last shown
 * (another transaction, program or screen, or other popups). A
 * step that ended "nothing was sent" while SAP moved on, a timer, another
 * user of the session: the agent would write on a screen it decided nothing
 * about (live 2026-11-20, a stale Web GUI answer led a press into VD03).
 * Undefined when the write may run. The answer shows the screen, so sending
 * the same action again after reading it runs.
 */
export function staleWrite(seen: ParsedScreen, now: ParsedScreen): string | undefined {
  if (samePlace(seen, now)) return undefined;
  return `it may write, and SAP is not on the screen you last saw: it is now ${where(now)}. Read the screen below; send the action again only if it is still what you want here`;
}

/** The id of a Web Dynpro control without a stable id: its place among its kind in its window (surfaces/webdynpro/view.ts PLACE). */
const PLACE_ID = /^(?:main|popup\d+)\/[a-z]+\[\d+\]$/i;

/**
 * Why an action must not run on `id`, a Web Dynpro place id: another control has that place than when the agent was last
 * shown it (`seen`, `now`: compact views). A place counts the controls before it, so one that came or went, or another
 * app in the tab, moves the id to another field, and a value would go there (0.9.2 check, live on ECC). A write or not:
 * a value in the wrong field is wrong too. Undefined for any other id, for one the agent was not shown, or the same control.
 */
export function placeMoved(seen: string | undefined, now: string | undefined, id: unknown): string | undefined {
  if (!seen || !now || typeof id !== "string" || !PLACE_ID.test(id.trim())) return undefined;
  const want = id.trim().toLowerCase();
  const name = (view: string): string | undefined => {
    for (const l of view.split("\n")) {
      const [at, , said] = l.trim().split("  ");
      // Its name without its state ("[x] Urgent") and value ('Quantity = "3"').
      if (at?.toLowerCase() === want) return (said ?? "").replace(/^\[.?\] /, "").replace(/ = ".*$/, "").trim();
    }
    return undefined;
  };
  const was = name(seen);
  const is = name(now);
  if (was === undefined || is === undefined || was === is) return undefined;
  return `${id.trim()} was ${was || "a control without a name"} on the screen you last saw and is ${is || "a control without a name"} now. Read the screen below and take the id from it`;
}

/**
 * Whether an action's answer may count from the agent's last view (`seen`, as the driver read it): not when SAP was
 * elsewhere when the action was judged (`judged`). Counted from `seen`, a /n that dropped VA01's entries another client
 * had typed read "NO CHANGE on SMEN" (SAP-258). Undefined with no view given before, or on the same screen: it may.
 * Else the answer gives the screen whole, after the line returned here: "" when SAP is where a call of this server left
 * it (`left`, views.ts: readTable's SE16N, which its answer named). The line names no cause: another client, a step SAP
 * finished after its answer, a replay, an earlier call all lead there.
 */
export function changedSinceSeen(seen: string | undefined, judged: ParsedScreen, what: string, left?: string): string | undefined {
  if (seen === undefined || samePlace(parseScreen(seen), judged)) return undefined;
  if (left !== undefined && samePlace(parseScreen(left), judged)) return "";
  return `SAP was not on the screen you last saw: ${what} on ${where(judged)}.`;
}

/** A view as compared right before the act: toasts (Fiori) go away on a timer, and blanks at line ends are no part of the screen. */
const steady = (view: string) =>
  view
    .split("\n")
    .filter((l) => !l.startsWith('TOAST "'))
    .map((l) => l.trimEnd())
    .join("\n")
    .trimEnd();

/**
 * Why an action must not run now, read right before the act (`now`, the
 * compact view, read without waiting) against the view it was judged on
 * (`judged`, the compact view too): SAP is working again, its answer was
 * lost, or the screen is not the same. A wait between the guard's judgement
 * and the act (the recorder's read did one) let F8, judged as Execute, run
 * as Post on the screen that came next. The same dynpro can come back with
 * another title, toolbar or popup, so the whole view is compared, not where
 * it is: any change refuses. Undefined when the action may run.
 */
export function sinceJudged(judged: string, now: string): { why: "busy" | "lost" | "screen"; text: string } | undefined {
  if (stillWorking(now)) return { why: "busy", text: "SAP began working again after it was judged, so the screen it would act on is not known yet. Look at the screen again in a moment (sap_look), then send it again" };
  if (lostAnswer(now)) return { why: "lost", text: "SAP's answer to a step before it was lost on the connection after it was judged. Read the screen below and its NOTE, then send it again" };
  if (steady(judged) === steady(now)) return undefined;
  return { why: "screen", text: `the screen changed after it was judged: it is now ${where(parseScreen(now))}. Read the screen below; send it again only if it is still what you want here` };
}

export { NotRun } from "../core/types.js";

/**
 * An action judged on a read taken before it (Driver.recall) that the read right before the act did not confirm.
 * Nothing was sent and nothing is recorded. The screen is not that read any more: the action is judged again on a new
 * read (act-engine.ts run, batch-runner.ts). Or the screen could not be read (`failed`: why): that is the answer, as when
 * the judge's own read fails, and SAP GUI is not waited for a second time. Never an answer itself.
 */
export class JudgeAgain extends Error {
  override name = "JudgeAgain";
  constructor(readonly failed?: unknown) {
    super("the action is judged again");
  }
}

/** Where a table control of a view begins: the first row it shows (numbered in the whole table), how many it shows, that row's text. */
export interface TableTop {
  first: number;
  visible: number;
  row?: string;
}

/** The table controls of a view, by id (tableKey), with where each begins (SAP-161). */
export function tableTops(view: string): Map<string, TableTop> {
  const out = new Map<string, TableTop>();
  const lines = view.split("\n");
  lines.forEach((l, i) => {
    const m = /^(\S+) {2}table {2}rows \d+ \(visible (\d+)(?:, first (\d+))?\)/.exec(l);
    if (!m) return;
    const first = Number(m[3] ?? 0);
    let row: string | undefined;
    for (let k = i + 1; k < lines.length && (lines[k] ?? "").startsWith("  "); k++) {
      const r = /^ {2}row (\d+)(?: \((?:selected|total)\))*: (.*)$/.exec(lines[k] ?? "");
      if (r && Number(r[1]) === first) {
        row = r[2];
        break;
      }
    }
    // By the id's last part: a full view writes "wnd[0]/usr/tblX", a compact one "tblX".
    out.set(tableKey(m[1] ?? ""), { first, visible: Number(m[2]), ...(row !== undefined ? { row } : {}) });
  });
  return out;
}

/** A table control's id as tableTops keys it: its last part ("tblX" of "wnd[0]/usr/tblX"). */
export const tableKey = (id: string): string => id.trim().split("/").pop() ?? "";

/** A cell's kind before its field: "txt" of "txtV_TVAK-AUART". */
const CELL_KIND = /^(?:ctxt|txt|cmb|chk|rad|btn|lbl|pwd)(?=[A-Z0-9_%/])/;

/**
 * The table control (tableKey) an action's id names with a "row", in a view: the table's id, a path through it
 * ("wnd[0]/usr/tblX/txtV_TVAK-AUART"), or one of its columns ("txtV_TVAK-AUART", "V_TVAK-AUART"), which SAP GUI's
 * driver sends to that table's row (surfaces/sapgui/driver.ts, tableOfColumn). A cell with its place ("...[0,3]") is a row of
 * the view, not a table's row: undefined, as for an id no table of the view holds or more than one does.
 */
export function rowTable(id: string, view: string): string | undefined {
  const tops = tableTops(view);
  const parts = id.trim().split("/");
  const last = parts[parts.length - 1] ?? "";
  if (tops.has(last)) return last;
  if (/\[\d+,\d+\]$/.test(last)) return undefined;
  const through = parts.slice(0, -1).find((p) => tops.has(p));
  if (through) return through;
  const field = last.replace(CELL_KIND, "");
  if (!field) return undefined;
  // The columns of each table: from a compact view's legend ("columns: 0 SaTy=txtV_TVAK-AUART (read-only), ...") and
  // a full view's cell ids ("wnd[0]/usr/tblX/txtV_TVAK-AUART[0,5]  field ...").
  const holds = new Set<string>();
  let cur: string | undefined;
  for (const l of view.split("\n")) {
    const t = /^(\S+) {2}table {2}rows /.exec(l);
    if (t) {
      cur = tableKey(t[1] ?? "");
      continue;
    }
    if (cur && l.startsWith("  ")) {
      for (const m of l.matchAll(/=((?:ctxt|txt|cmb|chk|rad|btn|lbl|pwd)[A-Z0-9_%/-]+)/g)) if ((m[1] ?? "").replace(CELL_KIND, "") === field) holds.add(cur);
      continue;
    }
    cur = undefined;
    const c = /^(\S+)\[\d+,\d+\] /.exec(l);
    if (!c) continue;
    const cp = (c[1] ?? "").split("/");
    const table = cp.slice(0, -1).find((p) => tops.has(p));
    if (table && (cp[cp.length - 1] ?? "").replace(CELL_KIND, "") === field) holds.add(table);
  }
  return holds.size === 1 ? [...holds][0] : undefined;
}

/**
 * Why a step that names a row of a table must not run: an action before it in the batch moved the table (SAP's
 * Position, an Enter), and the row is not in view now. The agent wrote the row before it saw where the table went:
 * after Position and Enter, "select row 0" took row 0 of the table, "01", for the row at the top, "OR", and opened its
 * details (VOV8 and V/08, open-ended set 2026-12-16, SAP-161). Only a row that may be counted from the top of the
 * view, or is above it, is stopped. Undefined when the row may be acted on.
 */
export function movedRow(action: { id?: unknown; row?: unknown }, view: string, moved: Map<string, { n: number; top: TableTop }>): string | undefined {
  if (typeof action.id !== "string" || action.row === undefined || action.row === null || !/^\d+$/.test(String(action.row).trim())) return undefined;
  const table = rowTable(action.id, view);
  const m = table === undefined ? undefined : moved.get(table);
  const now = table === undefined ? undefined : tableTops(view).get(table);
  // Back at its first row, the table numbers its rows from the top of the view: nothing to mistake.
  if (!m || !now || now.first === 0) return undefined;
  // A number that may count from the top of the view (0 to visible - 1), or one above the new top. A row further down
  // the agent knows from a read or a search, which number rows in the whole table (Back to a list SAP left scrolled).
  const row = Number(action.row);
  if (row >= Math.max(now.first, now.visible)) return undefined;
  return `action ${m.n} moved ${table} to row ${now.first}${now.row ? ` (${now.row})` : ""} after row ${row} was written. Rows are numbered from the table's first row, not from the top of the view: the row at the top is row ${now.first}`;
}
