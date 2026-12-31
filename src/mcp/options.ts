/** What createServer takes, and what it tells the extension's side panel. */
import { type Policy } from "../guard/guard.js";
import type { ExtensionSystem, LogonOptions, LogonResult } from "../surfaces/browser/extension/relay.js";
import { type Surface } from "../core/types.js";
import { type ViewMode } from "../view/views.js";
import { type RecorderOptions } from "../record/recorder.js";
import { type Ledger } from "../act/ledger.js";
import { type Masker } from "../mask/mask.js";

export interface ServerOptions {
  policy: Policy;
  surfaces: Surface[];
  /** What sap_act answers with: the changes when that is shorter ("diff", the default), or always the whole screen ("full"). */
  view?: ViewMode;
  /** Where recordings go and whether every session is recorded; default: from SAP_RECORD_DIR and SAP_RECORD. */
  record?: RecorderOptions;
  /** Writes each action and refusal to the local ledger (src/act/ledger.ts); the entry points pass ledgerFromEnv. Default: none. */
  ledger?: Ledger | undefined;
  /**
   * Ends each answer of an action that ran with the SDK line that repeats it.
   * Default (undefined): only while a recording is on, where the agent is
   * building a script; SAP_CODE=on or off forces it either way (codeFromEnv).
   */
  code?: boolean;
  /** Adds structuredContent (structured.ts) to the answers code reads, and declares their output schemas; default: SAP_STRUCTURED=on. */
  structured?: boolean;
  /** The systems registered in the Chrome extension (SAP_BROWSER=extension): adds sap_systems and sap_logon. */
  systems?: SystemsAccess;
  /**
   * Where the user logs on when nobody can see the SAP window (SAP_CHROME_HEADLESS, chrome.ts headlessLogon):
   * said in the instructions, and under sap_sessions when a tab shows SAP's logon page.
   */
  logon?: string | undefined;
  /**
   * The SAP window this server starts has no screen (SAP_CHROME_HEADLESS=on, chrome.ts sapWindowHeadless):
   * a write refused in its tabs is not left for the user, who cannot see it. Default false.
   */
  headless?: boolean;
  /**
   * Hints said once per visit to a screen (view/views.ts hintsOnce): default on. The CLI turns them off: it
   * saves each screen to a file the agent opens only when it needs it, so nothing is known to have been read.
   */
  hints?: boolean;
  /** Poll pause for discovery and busy-screen waits, in ms (tests). Default: 500 ms / 250 ms. */
  pollMs?: number;
  /** Milliseconds now, for the time a call of several readTables may take (read-table.ts; tests). Default: Date.now. */
  clock?: () => number;
  /** How long a screen SAP is still working on is waited for (settled), in ms (tests; the answers still say 15 s). Default: 15 s. */
  busyWaitMs?: number;
  /** The least time a session's answers say it does not answer before one starts with the line of session/stuck.ts, in ms (tests). Default: 15 s. */
  stuckMinMs?: number;
  /** The state folder where sap_replay saves each recording's last result (record/receipts.ts); the entry points pass stateHome. Default: none. */
  state?: string | undefined;
  /** Lists sap_record, sap_replay and sap_history (mcp/record-tools.ts recordToolsOn); default: SAP_RECORD_TOOLS=on or SAP_CODE_TOOLS=on. The CLI's daemon always does. */
  recordTools?: boolean;
  /**
   * Starts the first answer with the write setting (writesLine, SAP-165). The MCP entry point (stdio.ts) turns it on;
   * default off, so a server made in code (tests, the CLI's daemon, whose help says the setting) answers as before.
   * SAP_WRITE=confirm, removed, is said either way.
   */
  sayWrites?: boolean;
  /**
   * SAP_MASK_FIELDS (mask/mask.ts): the masker every answer goes through, after the guard decided. Default: the one
   * of this process's environment, which then also masks the ledger, recordings, traces and reports.
   */
  mask?: Masker;
  /**
   * The CLI's daemon: a call's `_meta` may name its agent (SAP_CLI_AGENT, AGENT_META). The daemon finds each agent
   * call's session itself (Registry `target` with the agent) and sends its id; here the agent's use, new sessions and
   * list move and mark its own active session. Off: `_meta` names no agent.
   */
  agents?: boolean;
}

/** The `_meta` key of a call's agent (ServerOptions `agents`). */
export const AGENT_META = "sap-ui-automation/agent";

/** The extension's systems, as the server reaches them (src/surfaces/browser/extension/index.ts, extensionSystems). */
export interface SystemsAccess {
  list(): Promise<ExtensionSystem[]>;
  logon(system: string, options?: LogonOptions): Promise<LogonResult>;
  /** May the server look at a tab of this address (SAP_ALLOW_ORIGINS)? Absent: every registered system's. */
  looksAt?(url: string): boolean;
  /** The extension's side panel: who the agent is and what it may do. */
  panel?(info: Record<string, unknown>): void;
  /** One step of the agent, for the side panel's activity list. */
  activity?(event: Record<string, unknown>): void;
  /** Tabs the extension gave to another copy of this server, said under sap_sessions (one line when `listed`: sessions are listed); undefined when none. */
  elsewhere?(listed: boolean): string | undefined;
}

/** The agent's name as people know it, from the client's MCP name ("codex-mcp-client" is Codex). */
export function agentName(client: { name?: string | undefined; title?: string | undefined } | undefined): string {
  const n = `${client?.title ?? ""} ${client?.name ?? ""}`;
  const known: [RegExp, string][] = [
    [/claude[- ]?code/i, "Claude Code"],
    [/claude/i, "Claude"],
    [/codex/i, "Codex"],
    [/cursor/i, "Cursor"],
    [/windsurf/i, "Windsurf"],
    [/visual studio code|vscode|copilot/i, "VS Code"],
    [/gemini/i, "Gemini"],
  ];
  for (const [re, label] of known) if (re.test(n)) return label;
  return (client?.title || client?.name || "Your agent").slice(0, 40);
}

/**
 * What the side panel's settings say the agent may do: the server's policy, never a secret. Writes on only on the systems
 * of SAP_WRITE_SYSTEMS are "listed", with `writeSystems`: an older extension, which knows only on and off, then hides
 * its settings block rather than say "run without asking".
 */
export function panelPolicy(policy: Policy): Record<string, unknown> {
  const listed = policy.write === "on" && !!policy.writeSystems?.length;
  return { write: listed ? "listed" : policy.write, ...(listed ? { writeSystems: policy.writeSystems } : {}), systems: policy.allowSystems, transactions: policy.allowTcodes, blocked: policy.blockTcodes, logoff: !!policy.allowLogoff };
}

/** SAP_CODE: "on" or "off" forces the code line; anything else leaves it to the recording (undefined). */
export function codeFromEnv(value: string | undefined): boolean | undefined {
  if (/^(on|true|1)$/i.test(value ?? "")) return true;
  if (/^(off|false|0)$/i.test(value ?? "")) return false;
  return undefined;
}
