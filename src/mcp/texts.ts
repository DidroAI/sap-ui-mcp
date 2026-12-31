/** What the server's instructions and answers say about writes, sessions and systems. */
import { CONFIRM_REMOVED, type Policy, writesOn } from "../guard/guard.js";
import type { ExtensionSystem } from "../surfaces/browser/extension/relay.js";
import { type SessionInfo, type Surface } from "../core/types.js";
import { codeToolsOn } from "./code-tools.js";

/**
 * What the agent is told about actions that may write, for the write setting
 * the server runs with: one sentence, true for this server.
 */
export function writeRule(policy: Policy): string {
  const follow = "Follow the refusal: where it says stop, ask the user to press the control it names and stay; where it says tell the user, give them your values to enter and save in their own SAP, and leave without saving (okcode /n) to release the lock; else do what it says and go on.";
  if (policy.write === "off") return `An action that may write (save, post, delete...) is refused: the user has set writing off. ${follow}`;
  const care = "If the task's words match two entries (two storage locations with the same name), ask the user which before you save; do not pick one. A value SAP proposes is not open. Say what you saved, with the document number from the status bar.";
  if (policy.writeSystems?.length) return `An action that may write (save, post, delete...) runs only on ${policy.writeSystems.join(", ")} (SAP_WRITE_SYSTEMS); on any other system it is refused. ${follow} ${care}`;
  return `An action that may write (save, post, delete...) runs: writing is on. ${care}`;
}

/** The first line of the server's first answer: the write setting it runs with (settingNotice). */
export function writesLine(policy: Policy): string {
  if (policy.confirmRemoved) return `NOTE: ${CONFIRM_REMOVED} Actions that may write will be refused: say so to the user before working towards a save.`;
  if (policy.write === "on" && policy.writeSystems?.length) return `WRITES on only on ${policy.writeSystems.join(", ")} (SAP_WRITE_SYSTEMS): actions that may save, post or delete run there; on any other system they are refused and the user saves.`;
  return policy.write === "off"
    ? "WRITES off (SAP_WRITE=off): actions that may save, post or delete are refused; the user saves."
    : "WRITES on (SAP_WRITE=on): actions that may save, post or delete run.";
}

/**
 * The second line of the first answer when SAP GUI is read by the network reader (SAP_GUI_METHOD=diag, SAP-168): two
 * guard rules do not hold there (docs/concepts/safety.md). Undefined on SAP GUI scripting, the default, and off SAP GUI.
 */
export function methodLine(policy: Policy, surfaces: readonly Surface[]): string | undefined {
  if (!surfaces.some((s) => s.name === "sapgui" && s.method === "diag")) return undefined;
  // With a write list, writes are off on the systems it leaves out: the same gap.
  return `SAP GUI is read by the network reader (SAP_GUI_METHOD=diag, experimental): ${policy.write === "off" || policy.writeSystems?.length ? "Execute on a report whose selection screen says it updates is not refused there, and " : ""}a screen in change mode has no MODE line.`;
}

/**
 * The server instructions. Some clients read only the first 512 characters
 * (Codex), so the first paragraph stands on its own: what this is, in the
 * user's words, and where to start. Routing between the tools follows.
 */
export function instructions(policy: Policy, systems = false, logon?: string, recordTools = false): string {
  return `Works in the SAP screens the user already has open, as that user: SAP GUI for Windows, SAP Web GUI, Fiori and Web Dynpro in Chrome (transactions such as VA01 or ME23N, ALV grids, popups). ${systems ? "It logs on only to the systems the user registered in the Chrome extension (sap_systems, sap_logon)." : "It never logs on."}
When the task names the transaction, start with sap_act okcode /n<transaction> on a session you opened or one that shows no unsaved input (/n drops it), or open <app intent> in a Fiori launchpad; otherwise, or with no transaction, start with sap_look. Each sap_act answer is the new screen, whole or what changed: act again from it; sap_look only for what it lacks. Read the status bar after each call: SAP reports errors there.
${writeRule(policy)}
Type, press, Enter, open a transaction, answer a popup: sap_act ("actions": a whole screen in one call). Several sessions or systems: sap_sessions${systems ? "; a system that is not open: sap_systems, sap_logon" : ""}.${recordTools ? " Review recent actions: sap_history. Record and repeat a regression test: sap_record, then sap_replay." : ""}${codeToolsOn() ? " To reuse a workflow, search sap_library and call sap_workflow_run. To keep a task you just completed, review sap_history and use sap_workflow_save." : ""}${logon ? `\n${logon}` : ""}`;
}

/** How to leave a Web Dynpro app the transaction lists refuse: it has no command field. */
export const WDA_WAY_OUT = 'Open an app the lists allow with {"do":"open","app":"/NS/APP"}, or ask the user to close the tab.';

/** A session that is SAP's logon page as far as the list can tell: a Web GUI or Web Dynpro tab with no system shown yet, or a Fiori tab that asks for a password. */
export const onLogonPage = (s: SessionInfo): boolean => ((s.surface === "webgui" || s.surface === "webdynpro") && !s.system) || (s.surface === "fiori" && /\[no launchpad in this tab: logon or password page\]/.test(s.title ?? ""));

/**
 * One line of sap_sessions. `policy`: with SAP_WRITE_SYSTEMS set, a session it does not name says so, as the agent picks
 * where to work (the guard judges each action on the session as it is then, apps inside a launchpad included).
 */
export function sessionLine(s: SessionInfo, i: number, active: boolean, policy?: Policy): string {
  const sys = [s.system && `${s.system}${s.client ? ` (${s.client})` : ""}`, s.user].filter(Boolean).join(" ");
  const writesOff = policy?.write === "on" && policy.writeSystems?.length && writesOn(policy, s) === "off" ? "  writes off (not in SAP_WRITE_SYSTEMS)" : "";
  const origin = originOf(s);
  // A tab whose system SAP does not show yet (loading, a popup, not logged on) is not one to work in yet.
  // Fiori: some launchpads never name their system, so only Web GUI, whose status bar always does.
  const unverified = !s.system && (s.surface === "webgui" || s.surface === "webdynpro") ? "  (not verified: SAP shows no system yet; call sap_sessions again before using it)" : "";
  return `${i + 1}. ${active ? "* " : "  "}${s.surface.padEnd(6)} ${sys.padEnd(22)} ${(s.transaction ?? "").padEnd(8)} "${s.title ?? ""}"  [${s.where}]${origin ? `  origin=${origin}` : ""}  id=${s.id}${unverified}${writesOff}`;
}

/**
 * A failure that leaves the agent at a loss, with the step to take next. A
 * field SAP closed and a control that does not scroll are, most of the time,
 * a status message or a popup the agent has not answered: SAP keeps the
 * fields closed until then.
 */
export function withNextStep(message: string, surface?: string): string {
  if (!/\b(is read-only|greyed out|does not scroll)\b/.test(message) || /status bar|popup/i.test(message)) return message;
  // Web Dynpro's greyed-out refusal already says where to look.
  if (surface === "webdynpro" && /Look at the screen/.test(message)) return message;
  // Web Dynpro has no status bar and no wnd[1]: its messages and popups are lines of its own view.
  if (surface === "webdynpro") return `${message}\nNext: read MESSAGES and any popup WINDOW in the screen below and answer the popup first. Otherwise the app does not offer it in this state.`;
  return `${message}\nNext: read the status bar and any popup (WINDOW wnd[1]) in the screen below and answer them first: SAP keeps fields closed until a warning is accepted with Enter or a popup is answered. A field that stays closed cannot be changed on this screen.`;
}

const KIND_NAME: Record<string, string> = { webgui: "Web GUI", fiori: "Fiori launchpad", other: "SAP" };
const LOGON_NAME: Record<string, string> = {
  password: "the extension logs on with the saved password",
  sso: "single sign-on: SAP logs on by itself",
  manual: "no password saved: the user logs on in the tab",
};

/** What stands from the last logon (ExtensionSystem.issue): the agent must not retry before the user acts. */
const ISSUE_NAME: Record<string, string> = {
  wrong_password: "SAP refused its saved password: the user updates it in the extension before the next logon",
  user_locked: "SAP said the user is locked: the user has it unlocked, then logs on from the extension's side panel",
  unreachable: "Chrome could not reach its address: the user checks the address (or VPN), or edits or removes the system in the extension",
};

/** One line per registered system. */
export function systemLine(x: ExtensionSystem, i: number): string {
  const facts = [KIND_NAME[x.kind] ?? "SAP", x.url, x.client && `client ${x.client}`, x.language && `language ${x.language}`, x.user && `user ${x.user}`].filter(Boolean).join(", ");
  const issue = x.issue && ISSUE_NAME[x.issue.reason] ? ` Last logon: ${ISSUE_NAME[x.issue.reason]}.` : "";
  return `${i + 1}. ${x.name}: ${facts}. ${LOGON_NAME[x.logon] ?? ""}${x.open ? " (open in a tab now)" : ""}${issue}`;
}

/** "https://myhost:44300" for a browser session; undefined for SAP GUI. */
export function originOf(s: SessionInfo): string | undefined {
  try {
    return s.url ? new URL(s.url).origin : undefined;
  } catch {
    return undefined;
  }
}
