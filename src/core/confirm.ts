/**
 * A yes is for one action on one screen. Under SAP_WRITE=confirm the user may take seconds or minutes to
 * answer, and SAP may move on meanwhile (a timer, another call, another user of the session). Both ways
 * of asking, sap_act's MCP elicitation (server.ts) and a script's onConfirm (sdk/session.ts), keep what
 * the user was asked about and run the action after the yes only if all of it still holds.
 */
import type { ParsedScreen } from "../record/screen.js";
import { actionText, type NormalizedAction } from "./action.js";
import type { Assessment, SessionInfo } from "./types.js";

/** What the user was shown when asked to confirm: the action runs only if all of it still holds. */
export interface Shown {
  session: string;
  /** How many actions had run in the session when the user was asked. */
  acts: number;
  surface: string;
  system: string | undefined;
  client: string | undefined;
  transaction: string | undefined;
  title: string | undefined;
  action: NormalizedAction;
  risk: string;
  reason: string;
  /** Where the screen stood (`placeOf`), when it was read: compared only when both sides have it. */
  screen?: string | undefined;
}

export function shownOf(info: SessionInfo, action: NormalizedAction, a: Assessment, acts = 0, screen?: string): Shown {
  return { session: info.id, acts, surface: info.surface, system: info.system, client: info.client, transaction: info.transaction, title: info.title, action, risk: a.risk, reason: a.reason, ...(screen !== undefined ? { screen } : {}) };
}

/**
 * Where a screen stands: transaction, program, dynpro and the popups in front, by title. A popup that
 * opens without changing the window title or the action's rating still moves it.
 */
export function placeOf(s: ParsedScreen): string {
  const dynpro = (s.screen ?? "").replace(/^0+(?=\d)/, "");
  const popups = s.windows.filter((w) => /^wnd\[[1-9]\d*\]$/.test(w.id)).map((w) => `, popup "${w.title}"`);
  return `${[s.transaction, [s.program, dynpro].filter(Boolean).join("/")].filter(Boolean).join(" ")}${popups.join("")}`;
}

/** What differs between what the user confirmed and what is there now; empty when nothing does. `who`: who was asked, for the last line. */
export function changedSince(then: Shown, now: Shown, who = "the user was asked"): string[] {
  const out: string[] = [];
  const was = (name: string, a: string | undefined, b: string | undefined) => {
    if ((a ?? "") !== (b ?? "")) out.push(`${name} was "${a ?? ""}", is now "${b ?? ""}"`);
  };
  was("session", then.session, now.session);
  was("surface", then.surface, now.surface);
  was("system", then.system, now.system);
  was("client", then.client, now.client);
  was("transaction", then.transaction, now.transaction);
  was("window title", then.title, now.title);
  if (then.screen !== undefined && now.screen !== undefined) was("screen", then.screen, now.screen);
  was("action", actionText(then.action), actionText(now.action));
  was("what the action does", `${then.risk}: ${then.reason}`, `${now.risk}: ${now.reason}`);
  // A field set by another call while the user read the question: the screen looks the same, the data does not.
  if (now.acts !== then.acts) out.push(`${now.acts - then.acts} other action(s) ran in this session while ${who}`);
  return out;
}
