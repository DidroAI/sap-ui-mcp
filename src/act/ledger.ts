/**
 * The ledger: one JSON line per action sent to SAP or refused by the guard,
 * in a local file per day. What an agent, a replay or a script did, as you,
 * in which system, and what SAP answered: under SAP_WRITE=off it also shows
 * which writes were left for you (the refusals).
 *
 * Every action reaches SAP through a driver's `act`, so the registry hands
 * each driver to `watch` (session/registry.ts), which wraps `act`: the server's
 * tools, replays, workflows and SDK scripts are covered alike, and so is an
 * action the server sends itself (the /n that leaves a refused transaction).
 * Refusals never reach a driver: the guard's three places say them here
 * (`refusedOn`). The status bar after an action is taken from the next screen
 * read, which every caller makes right after acting: the ledger reads nothing
 * from SAP itself. An entry not written when the process exits (an action SAP
 * has not answered yet, one whose screen was not read yet) is written then.
 *
 * Steps a person did while a person recording ran (record/recorder.ts
 * `watch`) are written with via "person" (`observed`).
 *
 * Local only, never sent anywhere. It holds typed values, as a recording
 * does, but never a secret (`mask`): a value typed into a field whose name
 * looks secret, refused as a password field, or refused before the driver
 * said what the field is, is "***" (also where a note or SAP's status bar
 * repeats it, then or later), and so is any text equal to SAP_PASSWORD, a
 * secret-named SAP_VAR_* or a secret-named replay, workflow or test variable.
 * Only its owner can read it (0700 folder, 0600 files). SAP_LEDGER=off
 * turns it off. Writing never fails an action: a ledger
 * that cannot be written says so once on stderr.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { masker } from "../mask/mask.js";
import { homedir } from "node:os";
import { join } from "node:path";
import type { NormalizedAction } from "../guard/action.js";
import { asJudged, isCommandField, originOf, type Policy, policyFromEnv, writesOn, type WriteMode } from "../guard/guard.js";
import { type Action, type Assessment, type AssessOptions, type Driver, messageOf, type SessionInfo } from "../core/types.js";
import { parseScreen, savedMessage } from "../view/screen.js";

/** "person": a step a person did while a person recording ran (record/recorder.ts `watch`). */
export type LedgerVia = "mcp" | "replay" | "sdk" | "person";

export interface LedgerEntry {
  at: string;
  via: LedgerVia;
  /** The MCP client that asked ("Claude Code"), when known. */
  agent?: string;
  /** The write setting the action ran (or was refused) under on its session: SAP_WRITE, or a script's write option; off on a system SAP_WRITE_SYSTEMS does not name. */
  write?: WriteMode;
  /** The version of sap-ui-automation that sent it. */
  version?: string;
  /** "sent": SAP had the action, and the process ended before SAP answered (a test that timed out, a script that exited); `at` is when it was sent. */
  outcome: "ran" | "failed" | "refused" | "sent";
  session: string;
  surface: string;
  system?: string;
  client?: string;
  /** Where the session runs when SAP names no system for it (a cloud launchpad): "https://host". */
  origin?: string;
  user?: string;
  transaction?: string;
  action: Record<string, unknown>;
  /** The guard's rating, when it rated this action: "commit" may write. */
  risk?: string;
  /** It changed or deleted a draft on the server, which the guard ran as no write (Assessment `changesDraft`): it may write. */
  draft?: true;
  /** Rated no write, and SAP answered it with a new message that says it saved (view/screen.ts savedMessage): it may have written. */
  saved?: true;
  /** What the driver said it did, why it failed, or why the guard refused. */
  note?: string;
  /** SAP's status bar after the action. */
  status?: { type?: string; text: string };
  ms?: number;
}

const MAX_TEXT = 300;
const cut = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

/** The action as written: its fields, without the undefined ones (long texts are cut after masking, in `write`). */
function actionOf(a: Action): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a)) if (v !== undefined) out[k] = v;
  return out;
}

/** The entry with its long texts cut: only after `mask`, so that a secret crossing the cut is still found whole. */
function cutEntry<E extends Pick<LedgerEntry, "action" | "note" | "status">>(e: E): E {
  const action: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e.action)) action[k] = typeof v === "string" ? cut(v) : v;
  return { ...e, action, ...(e.note !== undefined ? { note: cut(e.note) } : {}), ...(e.status ? { status: { ...e.status, text: cut(e.status.text) } } : {}) };
}

export interface MaskOptions {
  /**
   * The guard refused the action before the driver could say what its target is (a blocked transaction, a system
   * outside SAP_ALLOW_SYSTEMS): a value typed into it may be a password, so it is "***" (not on the command field).
   */
  blind?: boolean;
  /** Told each value hidden for its secret-looking target or a password field, so that later entries hide it too. */
  learn?: (value: string) => void;
}

/** A field name that looks like it holds a secret ("pwd" also covers SAP GUI's password ids). */
export const SECRET_NAME = /passw(?:or)?d|passwort|pwd|kennwort|secret|token|api[-_ ]?key|credential/i;
const TARGETS = ["id", "col", "label", "name", "field"];
const HIDDEN = "***";

/** The values of the variables whose names look secret ("api_token"), 3 characters or longer. */
export function secretValues(vars: Record<string, string | undefined>): string[] {
  return Object.entries(vars)
    .filter(([k]) => SECRET_NAME.test(k))
    .map(([, v]) => v)
    .filter((v): v is string => !!v && v.length >= 3);
}

/** The secrets this process knows: SAP_PASSWORD and the SAP_VAR_* whose names look secret. Shorter than 3 characters: not looked for. */
function knownSecrets(env: Record<string, string | undefined>): string[] {
  const named = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("SAP_VAR_")).map(([k, v]) => [k.slice(8), v]));
  return [env.SAP_PASSWORD, ...secretValues(named)].filter((v): v is string => !!v && v.length >= 3);
}

/**
 * The entry as the ledger writes it: no secret in it. The typed value is "***" (the field stays, to show
 * something was typed) when the target's name looks secret or the action was refused or failed as a password field;
 * any text equal to a known secret (the environment's, and `extra`) is "***" wherever it is, and so is the masked
 * value where the note or the status bar repeats it.
 */
export function mask<E extends Pick<LedgerEntry, "action" | "note" | "status">>(e: E, env: Record<string, string | undefined> = process.env, extra: readonly string[] = [], options: MaskOptions = {}): E {
  const secrets = [...knownSecrets(env), ...extra.filter((x) => x.length >= 3)];
  const hide = (s: string) => secrets.reduce((t, x) => t.replaceAll(x, HIDDEN), s);
  const action: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e.action)) {
    if (typeof v === "string") action[k] = hide(v);
    else action[k] = v !== null && typeof v === "object" && secrets.some((x) => JSON.stringify(v).includes(x)) ? HIDDEN : v;
  }
  let note = e.note === undefined ? undefined : hide(e.note);
  let status = e.status ? hide(e.status.text) : undefined;
  const secretTarget = TARGETS.some((k) => typeof e.action[k] === "string" && SECRET_NAME.test(e.action[k] as string));
  const secretField = secretTarget || /password field/i.test(e.note ?? "");
  const blind = !!options.blind && !isCommandField(e.action.id) && TARGETS.some((k) => typeof e.action[k] === "string");
  if ("value" in action && (secretField || blind)) {
    const typed = e.action.value;
    action.value = HIDDEN;
    if (typeof typed === "string" && typed.length >= 3) {
      if (secretField) options.learn?.(typed);
      if (note !== undefined) note = note.replaceAll(typed, HIDDEN);
      // SAP's status bar often repeats the value ("Entry ... does not exist").
      if (status !== undefined) status = status.replaceAll(typed, HIDDEN);
    }
  }
  return {
    ...e,
    action,
    ...(note !== undefined ? { note } : {}),
    ...(e.status && status !== undefined ? { status: { ...e.status, text: status } } : {}),
  };
}

/** This package's local state folder, per platform: the ledger, replay receipts and the library page go there. */
export function stateHome(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "sap-ui-automation");
  if (platform === "darwin") return join(home, "Library", "Logs", "sap-ui-automation");
  return join(env.XDG_STATE_HOME || join(home, ".local", "state"), "sap-ui-automation");
}

/** Where the ledger goes by default: the user's local state, per platform. */
export function defaultLedgerDir(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  return join(stateHome(env, platform, home), "ledger");
}

const WATCHED = Symbol("ledger");
type Watched = Driver & { [WATCHED]?: Ledger };

/**
 * The entries of every ledger not written yet: an action SAP has not answered, and one that waits for its status bar.
 * They are written when the process exits, so that an action sent is in the ledger even when the process ends first:
 * `test` exits once its run is over, while a reset or a step cut off by a timeout may still be on its way.
 */
const unwritten = new Set<() => void>();
let exitHooked = false;
function untilWritten(write: () => void): void {
  unwritten.add(write);
  if (exitHooked) return;
  exitHooked = true;
  process.on("exit", () => {
    for (const w of [...unwritten])
      try {
        w();
      } catch {}
  });
}

/** What a sent action's entry says when the process ended before SAP answered. */
export const NO_ANSWER = "no answer from SAP before the process ended: SAP may have run it";

export class Ledger {
  /** The MCP client's name, asked when an entry is written (it is known only after the client says it). */
  agent: (() => string) | undefined;
  /** The write setting written in each entry: the policy's, set by whoever builds the guard (server, SDK, replay). */
  writes: WriteMode | undefined;
  /** SAP_WRITE_SYSTEMS of that policy: an entry of a session it does not name says writes off (guard.ts policyOn). */
  writeSystems: string[] = [];
  /** The version written in each entry: the server's or the SDK's. */
  version: string | undefined;
  private warned = false;
  /** Values masked besides the environment's secrets: the secret-named variables of a replay or test (`hide`). */
  private readonly secrets: string[] = [];

  constructor(
    readonly dir: string,
    readonly via: LedgerVia,
    private readonly now: () => Date = () => new Date(),
    /** Where SAP_PASSWORD and the SAP_VAR_* to mask are read: the environment the ledger was made from. */
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  /** Masks the values of these variables whose names look secret (a replay's or a test's --var api_token=...). */
  hide(vars: Record<string, string | undefined>): void {
    for (const v of secretValues(vars)) if (!this.secrets.includes(v)) this.secrets.push(v);
  }

  /** Masks the secrets of another environment too: SAP_PASSWORD and its secret-named SAP_VAR_* (an SDK script's process env besides its `env` option). */
  hideEnv(env: Record<string, string | undefined>): void {
    for (const v of knownSecrets(env)) if (!this.secrets.includes(v)) this.secrets.push(v);
  }

  /** Today's file. */
  file(at: Date = this.now()): string {
    return join(this.dir, `${at.toISOString().slice(0, 10)}.jsonl`);
  }

  /** A typed value as an entry for this action would show it: the same secrets, learned ones included, and `blind` for a refusal never rated. */
  maskValue(action: Action, value: string, blind = false): string {
    const learn = (v: string) => void (this.secrets.includes(v) || this.secrets.push(v));
    return String(mask({ action: { ...actionOf(action), value } }, this.env, this.secrets, { blind, learn }).action.value);
  }

  /** The write setting (a policy's: SAP_WRITE and SAP_WRITE_SYSTEMS) and the version the actions run under, written in each entry from now on. */
  runsUnder(write: WriteMode | Pick<Policy, "write" | "writeSystems">, version: string): void {
    this.writes = typeof write === "string" ? write : write.write;
    if (typeof write !== "string") this.writeSystems = write.writeSystems ?? [];
    this.version = version;
  }

  /** The write setting of an entry on this session (`info`): off where SAP_WRITE_SYSTEMS does not name it. */
  private writesFor(info: SessionInfo | undefined): WriteMode | undefined {
    if (!this.writes || !info) return this.writes;
    return writesOn({ write: this.writes, writeSystems: this.writeSystems, allowSystems: [], allowTcodes: [], blockTcodes: [] }, info);
  }

  /** `info`: the session the entry is about, for its write setting (writesFor). */
  write(e: Omit<LedgerEntry, "at" | "via" | "agent" | "write" | "version">, blind = false, via: LedgerVia = this.via, at: Date = this.now(), info?: SessionInfo): void {
    // A person's step is no agent's.
    const agent = via === "person" ? undefined : this.agent?.();
    // Masked whole, then cut. A value hidden for its field stays hidden in later entries (DIAG's next note, a status bar).
    const learn = (v: string) => void (this.secrets.includes(v) || this.secrets.push(v));
    const write = this.writesFor(info);
    const entry: LedgerEntry = { at: at.toISOString(), via, ...(agent ? { agent } : {}), ...(write ? { write } : {}), ...(this.version ? { version: this.version } : {}), ...cutEntry(masker().json(mask(e, this.env, this.secrets, { blind, learn }))) };
    try {
      // Owner only, as the other local state: it holds typed values, the SAP user and system.
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      appendFileSync(this.file(at), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (err) {
      if (!this.warned) process.stderr.write(`sap-ui-automation: the ledger could not be written to ${this.dir}: ${messageOf(err)}. Set SAP_LEDGER_DIR to a folder you can write, or SAP_LEDGER=off.\n`);
      this.warned = true;
    }
  }

  /** A step a person did in this session while a person recording ran: written with via "person". */
  observed(info: SessionInfo, action: Action, risk: string | undefined, status: { type?: string | undefined; text: string } | undefined, ms: number | undefined): void {
    this.write({ outcome: "ran", ...where(info), action: actionOf(action), ...(risk ? { risk } : {}), ...(status?.text ? { status: { ...(status.type ? { type: status.type } : {}), text: status.text } } : {}), ...(ms !== undefined ? { ms } : {}) }, false, "person", undefined, info);
  }

  /**
   * An OData request of an SDK script on this session's tab (act/odata.ts): one SAP answered or that got no answer,
   * rated a read, or one the guard refused, with the method it asked. `url`: its path and query, masked (mask.ts odataPath).
   */
  odata(info: SessionInfo, method: string, url: string, outcome: "ran" | "failed" | "refused", note: string, ms?: number): void {
    this.write({ outcome, ...where(info), action: { do: "odata", method, url }, ...(outcome === "refused" ? {} : { risk: "read" }), note, ...(ms !== undefined ? { ms } : {}) }, false, undefined, undefined, info);
  }

  /** An action the guard refused on this session. Without `risk` the driver never rated it: its target is not known, and a typed value is "***" (`blind`). */
  refused(info: SessionInfo, action: Action, reason: string, risk?: string): void {
    this.write({ outcome: "refused", ...where(info), action: actionOf(action), ...(risk ? { risk } : {}), note: reason }, !risk, undefined, undefined, info);
  }

  /**
   * Wraps the driver's `act` (and `assess`, for the rating of the action that follows) so that each action is written.
   * An entry waits for the next screen read for its status bar; the next act, a close or 2 s write it without one.
   * Only the outermost act is an entry: a driver's own `this.act(...)` inside it (a table cell, a redirect) is part of it.
   */
  watch(d: Driver): Driver {
    const w = d as Watched;
    if (w[WATCHED]) return d;
    w[WATCHED] = this;
    const act = d.act.bind(d);
    const assess = d.assess.bind(d);
    const look = d.look.bind(d);
    const close = d.close.bind(d);
    const inside = new AsyncLocalStorage<true>();
    // The rated action as sent and as the server acts on it (asJudged: a near id resolved, an app title's intent).
    let rated: { keys: string[]; risk: string; draft: boolean } | undefined;
    // `prior`: the status bar of the screen the action found, for the message SAP answers it with (savedMessage).
    let pending: { entry: Omit<LedgerEntry, "at" | "via" | "agent">; info: SessionInfo; timer: ReturnType<typeof setTimeout>; prior: LedgerEntry["status"] } | undefined;
    /** The last whole screen read: the one the next action finds. Parsed only when an action is sent. */
    let lastWhole: string | undefined;
    const statusOf = (view: string | undefined): LedgerEntry["status"] => {
      const s = view === undefined ? undefined : parseScreen(view).status;
      return s?.text ? { ...(s.type ? { type: s.type } : {}), text: s.text } : undefined;
    };
    const flush = (status?: LedgerEntry["status"]) => {
      if (!pending) return;
      clearTimeout(pending.timer);
      unwritten.delete(flush);
      const { entry, info, prior } = pending;
      pending = undefined;
      const saved = entry.risk !== "commit" && savedMessage(prior, status) !== undefined;
      this.write(status ? { ...entry, status, ...(saved ? { saved: true as const } : {}) } : entry, false, this.via, this.now(), info);
    };
    // The options go on: the driver judges for the write setting the caller asked (none: as off).
    d.assess = async (action: Action, options?: AssessOptions): Promise<Assessment> => {
      const a = await assess(action, options);
      rated = { keys: [JSON.stringify(action), JSON.stringify(asJudged(action, a))], risk: a.risk, draft: a.changesDraft === true };
      return a;
    };
    d.act = async (action: Action): Promise<string> => {
      if (inside.getStore()) return act(action);
      flush();
      const judged = rated?.keys.includes(JSON.stringify(action)) ? rated : undefined;
      const risk = judged?.risk;
      rated = undefined;
      const t0 = Date.now();
      // The session as the action found it: its system says the entry's write setting.
      const info = { ...d.info };
      const prior = statusOf(lastWhole);
      const base = { ...where(info), action: actionOf(action), ...(risk ? { risk } : {}), ...(judged?.draft ? { draft: true as const } : {}) };
      // From here SAP has it: written at the exit if the process ends before SAP answers, with the time it was sent.
      const at = this.now();
      const sent = () => {
        unwritten.delete(sent);
        this.write({ outcome: "sent", ...base, note: NO_ANSWER }, false, this.via, at, info);
      };
      untilWritten(sent);
      try {
        const note = await inside.run(true, () => act(action));
        unwritten.delete(sent);
        pending = { entry: { outcome: "ran", ...base, note, ms: Date.now() - t0 }, info, timer: setTimeout(() => flush(), 2000), prior };
        pending.timer.unref?.();
        untilWritten(flush);
        return note;
      } catch (e) {
        unwritten.delete(sent);
        this.write({ outcome: "failed", ...base, note: messageOf(e), ms: Date.now() - t0 }, false, this.via, this.now(), info);
        throw e;
      }
    };
    d.look = async (options) => {
      const view = await look(options);
      if (pending) flush(statusOf(view));
      // The screen the next action finds: a read of one control or of its rows is no screen to compare with.
      if (options?.id === undefined) lastWhole = view;
      return view;
    };
    d.close = async () => {
      flush();
      return close();
    };
    return d;
  }
}

/** The ledger watching this driver, if any. */
export function ledgerOf(d: Driver): Ledger | undefined {
  return (d as Watched)[WATCHED];
}

/** Says a refusal in the ledger of the driver it was refused on, if that driver is watched. */
export function refusedOn(d: Driver, action: NormalizedAction | Action, reason: string, risk?: string): void {
  ledgerOf(d)?.refused(d.info, action, reason, risk);
}

function where(info: SessionInfo) {
  const { id, surface, system, client, user, transaction } = info;
  const origin = system ? undefined : originOf(info);
  return { session: id, surface, ...(system ? { system } : {}), ...(client ? { client } : {}), ...(origin ? { origin } : {}), ...(user ? { user } : {}), ...(transaction ? { transaction } : {}) };
}

/**
 * The ledger the environment asks for: on by default, SAP_LEDGER=off turns it off, SAP_LEDGER_DIR moves it.
 * Undefined when off.
 */
export function ledgerFromEnv(via: LedgerVia, env: Record<string, string | undefined> = process.env): Ledger | undefined {
  const mode = (env.SAP_LEDGER?.trim() || "on").toLowerCase();
  if (mode !== "on" && mode !== "off") throw new Error(`SAP_LEDGER must be on or off (got "${env.SAP_LEDGER}")`);
  if (mode === "off") return undefined;
  const ledger = new Ledger(env.SAP_LEDGER_DIR?.trim() || defaultLedgerDir(env), via, undefined, env);
  // As policyFromEnv reads it (confirm was removed and reads as off); a caller with a policy sets it again (runsUnder).
  const w = (env.SAP_WRITE?.trim() || "on").toLowerCase();
  if (w === "on" || w === "off" || w === "confirm") ledger.writes = w === "on" ? "on" : "off";
  try {
    ledger.writeSystems = policyFromEnv(env).writeSystems ?? [];
  } catch {
    // A setting the server does not start with: nothing runs, so no entry is written under it.
  }
  return ledger;
}

export const LEDGER_HELP = `  sap-ui-automation ledger [--day YYYY-MM-DD] [--writes] [--json] [--path]
                                what was sent to SAP or refused, one line each (today by default): when, ran / failed /
                                refused / sent (no answer before the process ended), system, transaction, the action,
                                SAP's status bar after it, SAP_WRITE. --writes: only the actions that may have written;
                                --json: the lines as written; --path: where the ledger is. SAP_LEDGER=off turns it off,
                                SAP_LEDGER_DIR moves it`;

/**
 * An action that may have written: it ran, failed (a failure may come after SAP saved) or got no answer before the
 * process ended (sent), and the guard rated it "commit", or it changed a draft on the server (`draft`), or SAP's
 * message after it says it saved (`saved`: the Enter that acknowledges a Save's warning posts, SAP-256), or nobody
 * rated it (a step the server sent itself, a person's step), so the ledger cannot tell. A person's step is rated as an
 * agent's would be: a Save done by hand is kept, a tree folder opened by hand is not.
 */
export function mayHaveWritten(e: Pick<LedgerEntry, "outcome" | "risk" | "draft" | "saved">): boolean {
  return e.outcome !== "refused" && (e.risk === "commit" || e.draft === true || e.saved === true || e.risk === undefined);
}

/** One entry as a line a person reads. */
export function ledgerLine(e: LedgerEntry): string {
  const a = e.action;
  // A table cell is its column (or id) and row: "set ctxtRV45A-MABNR row 0", not the whole column.
  const cell = [a.row !== undefined ? `row ${String(a.row)}` : undefined, a.col !== undefined ? `col ${String(a.col)}` : undefined].filter(Boolean).join(" ");
  // An OData read (act/odata.ts): "odata GET /sap/opu/odata/...".
  const odata = a.do === "odata" ? [a.method, a.url] : [];
  const what = [a.do, ...odata, a.id, cell, a.key, a.value !== undefined ? JSON.stringify(a.value) : undefined, a.app]
    .filter((x) => x !== undefined && x !== "")
    .map(String)
    .join(" ");
  const where = [e.system ? `${e.system}${e.client ? `/${e.client}` : ""}` : e.origin, e.transaction].filter(Boolean).join(" ");
  // An OData read has no status bar: SAP's answer is its note ("200 OK").
  const tail = e.outcome === "ran" ? (e.status ? `→ ${e.status.type ? `${e.status.type}: ` : ""}${e.status.text}` : a.do === "odata" && e.note ? `→ ${e.note}` : "") : `→ ${e.note ?? ""}`;
  const rating = e.risk === "commit" || e.draft === true ? " (may write)" : e.saved ? " (SAP says saved)" : e.risk === undefined && e.outcome !== "refused" ? " (not rated)" : "";
  return [e.at.replace("T", " ").slice(0, 19), e.outcome.padEnd(7), where, `${what}${rating}`, tail, `· ${e.agent ?? e.via}${e.write ? `, writes ${e.write}` : ""}`].filter(Boolean).join("  ");
}

/** `sap-ui-automation ledger`: prints a day of the ledger. */
export async function ledgerCommand(argv: string[], env: Record<string, string | undefined> = process.env, out: (s: string) => void = console.log): Promise<number> {
  const dir = env.SAP_LEDGER_DIR?.trim() || defaultLedgerDir(env);
  const unknown = argv.filter((a, n) => a.startsWith("-") && !["--day", "--writes", "--json", "--path"].includes(a) && argv[n - 1] !== "--day");
  if (unknown.length) throw new Error(`Unknown option ${unknown[0]}: use --day YYYY-MM-DD, --writes, --json or --path.`);
  if (argv.includes("--path")) return out(dir), 0;
  const i = argv.indexOf("--day");
  const day = i >= 0 ? argv[i + 1] : new Date().toISOString().slice(0, 10);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`--day takes a date as YYYY-MM-DD (got ${day ?? "nothing"}).`);
  const file = join(dir, `${day}.jsonl`);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    const off = (env.SAP_LEDGER ?? "").trim().toLowerCase() === "off";
    out(`Nothing in the ledger for ${day} (${file}).${off ? " SAP_LEDGER=off: nothing is written." : ""}`);
    return 0;
  }
  const writes = argv.includes("--writes");
  // By time: an action SAP had not answered when its process ended is written then, with the time it was sent. A line
  // that cannot be read keeps its place after the entries before it.
  let last = "";
  const lines = text
    .split("\n")
    .filter((raw) => raw.trim())
    .map((raw) => {
      let e: LedgerEntry | undefined;
      try {
        const v = JSON.parse(raw) as LedgerEntry;
        if (v && typeof v === "object" && typeof v.at === "string" && typeof v.outcome === "string" && v.action && typeof v.action === "object") e = v;
      } catch {}
      if (e && e.at > last) last = e.at;
      return { raw, e, at: e?.at ?? last };
    })
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  let shown = 0;
  for (const { raw, e } of lines) {
    // A line that cannot be read may be a write: --writes keeps it.
    if (writes && e && !mayHaveWritten(e)) continue;
    shown++;
    if (argv.includes("--json")) out(raw);
    else {
      let line: string | undefined;
      try {
        if (e) line = ledgerLine(e);
      } catch {}
      out(line ?? `(a line that is not a ledger entry: ${raw.slice(0, 80)})`);
    }
  }
  if (writes && !shown) out(`No action that may have written on ${day}.`);
  return 0;
}
