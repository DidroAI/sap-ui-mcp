/**
 * The scripting API: one SAP session, driven from code.
 *
 *   import { connect } from "sap-ui-automation";
 *   const sap = await connect({ surface: "webgui", system: "ABA" });
 *   await sap.okcode("/nVA03");
 *   await sap.set("VBAK-VBELN", "4711");
 *   await sap.key("Enter");
 *   await expect(sap.field("VBAK-NETWR")).toHaveValue("100.00");
 *   await sap.close();
 *
 * It runs over the same `Registry` and `Driver`s as the MCP server, and every
 * action goes through the same guard (core/guard.ts): with SAP_WRITE=off a
 * save is refused in a script exactly as it is for an agent; with "on", the
 * default, it runs.
 *
 * Waits: the drivers already wait for SAP after each action (the round trip,
 * busy indicators, a page that redraws). Assertions (`expect`) retry on top
 * of that until their timeout.
 */
import { useMasker } from "../core/mask.js";
import { actionText, homeOkcode, normalizeAction, opensWdaInWebgui, type NormalizedAction } from "../core/action.js";
import { namedToolbarButton, ratedAgain } from "../core/toolbars.js";
import { namedTree } from "../core/trees.js";
import { asJudged, checkedList, commandFieldRefusal, decide, type Policy, policyFromEnv, policyOn, preparedStep, sessionRefusal, stayRefusal, systemWithin, userSees, type WriteMode, writeSystemsWithin, writesOn } from "../core/guard.js";
import { sapWindowHeadless } from "../browser/launch.js";
import { type Ledger, ledgerFromEnv, refusedOn } from "../ledger.js";
import { namesNoSession, Registry } from "../core/registry.js";
import { queryView } from "../core/query.js";
import { hasRows, positionButton, searchRows } from "../core/rowsearch.js";
import { type Action, ActionError, type Assessment, type Driver, type SessionInfo, type Surface, type SurfaceName } from "../core/types.js";
import { isStartScreen } from "../core/words.js";
import { Recorder } from "../record/recorder.js";
import { cancelPopup, detour, popupOf } from "../record/replay.js";
import { type ParsedScreen, parseScreen, readSettled, savedMessage, type StatusMessage, stillWorking } from "../record/screen.js";
import { lostAnswer, sinceJudged, where } from "../batch.js";
import { callOf, codeOf, draftTest } from "./code.js";
import { callSite, type Performed, Verifier, type VerifyHost, type VerifyOptions } from "./verify.js";
import { ButtonLocator, ControlLocator, GridLocator, notLoadedTodo, type StatusState, StatusLocator } from "./locators.js";
import { OData } from "./odata.js";

/** Where `sap.at` asks the session to be: "SAPLATP4/0500", "SAPLATP4", or the parts by name. */
export type Place = string | { program?: string; screen?: string; transaction?: string };

/** Dynpro numbers compare as numbers: "500" is "0500". */
const sameNumber = (a: string, b: string) => a.replace(/^0+(?=\d)/, "") === b.replace(/^0+(?=\d)/, "");

/**
 * Does the screen stand where `place` says? Only the parts given are compared.
 * @experimental
 */
export function isAt(screen: ParsedScreen, place: Place): boolean {
  const [program = "", dynpro = ""] = typeof place === "string" ? place.split("/") : [];
  const p: { program?: string | undefined; screen?: string | undefined; transaction?: string | undefined } = typeof place === "string" ? { program, screen: dynpro } : place;
  if (p.program && (screen.program ?? "").toUpperCase() !== p.program.toUpperCase()) return false;
  if (p.screen && !sameNumber(screen.screen ?? "", p.screen)) return false;
  if (p.transaction && (screen.transaction ?? "").toUpperCase() !== p.transaction.toUpperCase()) return false;
  return !!(p.program || p.screen || p.transaction);
}

/** Errors already named with their step: an error that leaves nested steps is named once, by the innermost. */
const named = new WeakSet<object>();

/** @experimental */
export const SDK_VERSION = "0.9.2";

/**
 * The guard said no: the action did not run. `prepared`: refused only because writes are off, a write the server
 * knows (SAP-224): what the person does, `press "Save" (key 11)`. A test that ends on it is PREPARED, not failed.
 */
export class Refused extends Error {
  override name = "Refused";
  constructor(
    message: string,
    /** @experimental */
    readonly prepared?: string,
  ) {
    super(message);
  }
}

export interface ConnectOptions {
  /** Stop dispatching new actions after cancellation. SAP may finish an action already sent. */
  signal?: AbortSignal;
  /** Which surface(s) to look on. Default: SAP_SURFACES, else every one this machine can serve. */
  surface?: SurfaceName | SurfaceName[];
  /** The system to attach to: "ABA" or "ABA/800". The first session of that system is used. */
  system?: string;
  /** Any session reference `sap_sessions` accepts: a list number, an id, a transaction, part of a title. */
  session?: string;
  /** Actions that may write: "on" (run) or "off" (refused). Default: SAP_WRITE, else "on". */
  write?: WriteMode;
  /**
   * With write "on", the only systems writes run on ("SBX", "SBX/100", "origin:https://host"); on any other they are
   * refused as with write "off". Default: SAP_WRITE_SYSTEMS. Inside it when the process environment sets it.
   */
  writeSystems?: string[];
  allowTcodes?: string[];
  blockTcodes?: string[];
  /** Default: SAP_ALLOW_SYSTEMS. */
  allowSystems?: string[];
  allowLogoff?: boolean;
  /** Default timeout of `expect` and `waitFor`, in ms. Default 5000. */
  timeout?: number;
  /**
   * Record the run as a trace (`.saptest.json` with step timings and screens):
   * the directory and the trace's name. The runner sets it for each test.
   */
  trace?: { dir: string; name: string; screenshots?: boolean };
  /**
   * Verified mode (sdk/verify.ts): each action is compared with the lock file
   * and throws `Drift` where SAP answers otherwise; a passing run (`sap.lock.finish(true)`,
   * which the runner calls) adds what the lock does not have yet.
   * @experimental
   */
  verify?: VerifyOptions;
  /**
   * Environment to read defaults from; default process.env.
   * @experimental
   */
  env?: Record<string, string | undefined>;
  /**
   * Surfaces to use instead of the real ones (tests).
   * @experimental
   */
  surfaces?: Surface[];
}

const pollOverrides = new WeakMap<ConnectOptions, number>();
const resets = new WeakMap<ConnectOptions, (sap: Sap) => void>();
/**
 * The test runner's `use.reset`: connect() then runs `Sap.reset` before the trace and the lock begin. `started` gets
 * the session first, as a reset that fails leaves connect() with nothing to return.
 */
export function withReset<T extends ConnectOptions>(options: T, started: (sap: Sap) => void): T {
  resets.set(options, started);
  return options;
}
/**
 * `test --debug` (runner/debug.ts): asked before each action a test sends (`run` sends it, through the guard), and when
 * a check fails (`run` checks again). What it answers is what the action or the check gives the test.
 * @experimental
 */
export interface DebugHook {
  act(sap: Sap, action: NormalizedAction, run: () => Promise<string>): Promise<string>;
  check(sap: Sap, run: () => Promise<void>): Promise<void>;
}
const debuggers = new WeakMap<ConnectOptions, DebugHook>();
/** Where a session keeps its debug hook: a symbol, so it is no member of the SDK's API. */
export const DEBUG_HOOK: unique symbol = Symbol.for("sap-ui-automation.debugHook");
/** The runner's `test --debug`: connect() gives the session this hook, without extending ConnectOptions. */
export function withDebugger<T extends ConnectOptions>(options: T, hook: DebugHook): T {
  debuggers.set(options, hook);
  return options;
}
const ledgerSecrets = new WeakMap<ConnectOptions, Record<string, string>>();
/** Masks the secret-named ones of these variables in the ledger (the runner's --var inputs), without extending ConnectOptions. */
export function withLedgerSecrets<T extends ConnectOptions>(options: T, vars: Record<string, string>): T {
  ledgerSecrets.set(options, vars);
  return options;
}

/** Tests only: a ledger also with the surfaces a test passes in (otherwise only scripts on the real surfaces have one). */
let ledgerOnTestSurfaces = false;
export function ledgerWithTestSurfaces(on: boolean): void {
  ledgerOnTestSurfaces = on;
}

/**
 * A script's ledger. Its `env` option narrows the process environment, never widens it, as for the guard:
 * SAP_LEDGER=off in the process environment wins, and the process's SAP_PASSWORD and secret-named SAP_VAR_*
 * are masked as well as those of `env`.
 */
function ledgerOfScript(env: Record<string, string | undefined> | undefined): Ledger | undefined {
  if (!env) return ledgerFromEnv("sdk", process.env);
  const off = (process.env.SAP_LEDGER ?? "").trim().toLowerCase() === "off";
  const ledger = ledgerFromEnv("sdk", { ...process.env, ...env, ...(off ? { SAP_LEDGER: "off" } : {}) });
  ledger?.hideEnv(process.env);
  return ledger;
}
/**
 * Where a Fiori view is: its app and page (the header's app, the PAGE line) and its popups (each POPUP line, with its
 * id and title). A field redrawn or a value come in leaves it; another page, a popup opened or closed does not.
 */
/** A launchpad view with a Web GUI or Web Dynpro app in its frame (fiori/driver.ts WEBGUI_MARK, WEBDYNPRO_MARK). */
const IN_FRAME = /^WEB(?:GUI|DYNPRO) FRAME\b/m;
export function fioriPlace(view: string): string {
  const lines = view.split("\n");
  return [lines[0]?.split(/ {2}/)[1] ?? "", ...lines.filter((l) => l.startsWith("PAGE ") || l.startsWith("POPUP "))].join("\n");
}

/** Attaches a test-only busy-screen poll interval without extending the public ConnectOptions interface. */
export function withPollMs<T extends ConnectOptions>(options: T, pollMs: number): T {
  pollOverrides.set(options, pollMs);
  return options;
}

/**
 * One action the script ran: what it was, the line that repeats it, and how long it took.
 * @experimental
 */
export interface Done {
  action: NormalizedAction;
  code: string;
  note: string;
  ms: number;
  /** The `sap.step` block it ran in. */
  step?: string;
}

/** What an action sent may say of itself in errors and reports: no key that can hold a typed value. */
const SAYABLE = new Set(["do", "id", "button", "node", "row", "col", "to", "how", "app"]);

/**
 * An action as the test wrote it, without what it types: sap.key(11), sap.set("ctxtVBAK-VBELN"). The runner puts it in
 * its reports, which mask a secret-looking field only when SAP_MASK_FIELDS lists it.
 */
function sentText(a: Action): string {
  // A command's parameters are typed values too: "/*XK03 RF02K-LIFNR=...".
  if (a.do === "okcode") return callOf({ do: "okcode", value: String(a.value ?? "").trim().split(/\s/)[0] ?? "" });
  const typed = Object.keys(a).some((k) => a[k] !== undefined && !SAYABLE.has(k) && !(k === "key" && a.do === "key"));
  return typed ? `sap.${a.do}(${a.id === undefined ? "" : JSON.stringify(a.id)})` : callOf(a);
}

/** Where /n leads: nothing to leave there. */
const HOME = new Set(["SESSION_MANAGER", "SMEN", "S000"]);
/** The transaction SAP names for the screen: not Web GUI's "VA03 (start)", the one its tab was started with (parsed as VA03). */
const sapNamed = (s: ParsedScreen): string | undefined => (s.transaction && !/^TRANSACTION \S+ \(start\) {2}/.test(s.text) ? s.transaction : undefined);
/**
 * Is the session where /n leads, with nothing to leave: SAP Easy Access, or SAP's start screen, which S/4 reports with
 * no transaction (ECC: S000; lab 2026-12-22). Where SAP names no transaction (none, or Web GUI's "SMEN (start)"), the
 * program says it, never the name alone: a transaction that does not name itself is still one /n must leave.
 */
function atHome(s: ParsedScreen): boolean {
  const t = sapNamed(s);
  if (t) return HOME.has(t.toUpperCase());
  return isStartScreen(s.program, s.screen) || (s.program ?? "").toUpperCase() === "SAPLSMTR_NAVIGATION";
}
/** At most this many popups are cancelled by one reset. */
const MAX_POPUPS = 5;

const SURFACES: SurfaceName[] = ["sapgui", "webgui", "webdynpro", "fiori"];

/**
 * Options may narrow the process environment's guard settings, never widen them: SAP_WRITE=off holds
 * whatever `write` or `env` a script or test passes, so does SAP_ALLOW_LOGOFF=off when set (unset, it is
 * only a default), SAP_BLOCK_TCODES is always blocked, and an allow list may only be a part of the environment's. A test that sets write "on" under SAP_WRITE=off still
 * has its writes refused. So does SAP_WRITE_SYSTEMS: a script's writeSystems may only be a part of it, and without one
 * it holds.
 */
function withinProcessEnv(p: Policy): Policy {
  const ceiling = policyFromEnv(process.env);
  const outside = (name: string, env: string, extra: string[]) => {
    if (extra.length) throw new Error(`${name}: ${extra.map((x) => `"${x}"`).join(", ")} ${extra.length === 1 ? "is" : "are"} not in ${env} (${ceiling[name as "allowTcodes"].join(", ")}). Remove ${extra.length === 1 ? "it" : "them"}, or change ${env} where the run is started.`);
  };
  let { allowSystems, allowTcodes } = p;
  let writeSystems = p.writeSystems ?? [];
  if (ceiling.allowSystems.length) {
    outside("allowSystems", "SAP_ALLOW_SYSTEMS", allowSystems.filter((e) => !systemWithin(ceiling.allowSystems, e)));
    if (!allowSystems.length) allowSystems = ceiling.allowSystems;
  }
  // The script's own write list names only systems it may work in at all. One it inherits from the process (below) is
  // not checked against a narrower allowSystems: an entry the script cannot reach matches no session it can use.
  writeSystemsWithin("writeSystems", writeSystems, "allowSystems", allowSystems, "the script");
  const ceilingWrites = ceiling.writeSystems ?? [];
  if (ceilingWrites.length) {
    outside("writeSystems", "SAP_WRITE_SYSTEMS", writeSystems.filter((e) => !systemWithin(ceilingWrites, e)));
    if (!writeSystems.length) writeSystems = ceilingWrites;
  }
  if (ceiling.allowTcodes.length) {
    outside("allowTcodes", "SAP_ALLOW_TCODES", allowTcodes.filter((t) => !ceiling.allowTcodes.includes(t)));
    if (!allowTcodes.length) allowTcodes = ceiling.allowTcodes;
  }
  return {
    ...p,
    write: ceiling.write === "off" ? "off" : p.write,
    allowLogoff: !!p.allowLogoff && (!process.env.SAP_ALLOW_LOGOFF?.trim() || !!ceiling.allowLogoff),
    allowSystems,
    allowTcodes,
    blockTcodes: [...new Set([...ceiling.blockTcodes, ...p.blockTcodes])],
    ...(writeSystems.length ? { writeSystems } : {}),
  };
}

/**
 * The policy of a script: the environment's, with what the options say on top; the process environment
 * stays a ceiling (withinProcessEnv). Confirm mode was removed: code that still asks for it
 * (write "confirm", onConfirm) is told so here, before anything runs.
 * @experimental
 */
export function policyOf(o: ConnectOptions): Policy {
  if ((o as { onConfirm?: unknown }).onConfirm !== undefined) throw new Error('onConfirm was removed with confirm mode: writes follow write, "on" (the default) or "off". Remove onConfirm; use write: "off" to refuse writes.');
  const w: unknown = o.write;
  if (w !== undefined && w !== "on" && w !== "off") throw new Error(`write must be "on" or "off" (got ${JSON.stringify(w)})${w === "confirm" ? ': confirm mode was removed. Use "on" to let writes run or "off" to refuse them' : ""}.`);
  const base = policyFromEnv(o.env ?? process.env);
  const up = (l: string[] | undefined) => l?.map((s) => s.trim().toUpperCase()).filter(Boolean);
  return withinProcessEnv({
    write: o.write ?? base.write,
    ...(o.write === undefined && base.confirmRemoved ? { confirmRemoved: true } : {}),
    allowLogoff: o.allowLogoff ?? base.allowLogoff ?? false,
    allowSystems: checkedList("allowSystems", up(o.allowSystems) ?? base.allowSystems, "system"),
    allowTcodes: checkedList("allowTcodes", up(o.allowTcodes) ?? base.allowTcodes),
    blockTcodes: checkedList("blockTcodes", up(o.blockTcodes) ?? base.blockTcodes),
    writeSystems: checkedList("writeSystems", up(o.writeSystems) ?? base.writeSystems ?? [], "system"),
  });
}

async function surfacesOf(o: ConnectOptions): Promise<{ surfaces: Surface[]; ours: boolean }> {
  if (o.surfaces) return { surfaces: o.surfaces, ours: false };
  const env = { ...(o.env ?? process.env) };
  if (o.surface) env.SAP_SURFACES = ([] as SurfaceName[]).concat(o.surface).join(",");
  const { surfacesFromEnv } = await import("../surfaces.js");
  return { surfaces: surfacesFromEnv(env), ours: true };
}

/** Attaches to an SAP session that is open now (it never logs on). */
export async function connect(options: ConnectOptions = {}): Promise<Sap> {
  const policy = policyOf(options);
  // SAP_MASK_FIELDS of the script's environment: its traces, locks and ledger hide the listed values (core/mask.ts).
  useMasker({ ...process.env, ...(options.env ?? {}) });
  const { surfaces, ours } = await surfacesOf(options);
  // The ledger (src/ledger.ts) of a script on the real surfaces; surfaces a test passes in are no SAP.
  const ledger = ours || ledgerOnTestSurfaces ? ledgerOfScript(options.env) : undefined;
  ledger?.hide(ledgerSecrets.get(options) ?? {});
  ledger?.runsUnder(policy, SDK_VERSION);
  const registry = new Registry(surfaces, policy, ledger && ((d) => ledger.watch(d)));
  const { sessions, errors, hint } = await registry.discover();
  const wanted = options.surface ? ([] as SurfaceName[]).concat(options.surface) : SURFACES;
  const [sys, cl] = (options.system ?? "").toUpperCase().split("/");
  const fits = (s: SessionInfo) => wanted.includes(s.surface) && (!sys || (s.system ?? "").toUpperCase() === sys) && (!cl || (s.client ?? "") === cl);
  let info: SessionInfo | undefined;
  // "", "active", "current", "default" or "*" name no session (core/registry.ts namesNoSession): as when left out.
  if (options.session !== undefined && !namesNoSession(options.session)) {
    info = registry.resolve(options.session);
    if (info && !fits(info)) info = undefined;
  } else info = sessions.find(fits);
  if (!info) {
    await registry.closeAll();
    const what = [options.surface && `surface ${wanted.join("/")}`, options.system && `system ${options.system}`, options.session !== undefined && `session "${options.session}"`].filter(Boolean).join(", ");
    const found = sessions.length ? ` Open now: ${sessions.map((s) => `${s.surface} ${s.system ?? "?"}${s.client ? `/${s.client}` : ""} ${s.transaction ?? ""}`.trim()).join("; ")}.` : "";
    // Why there is none, when nothing was found: the tabs another copy holds (extension mode), the SAP window to log on in.
    const why = !sessions.length && hint ? ` ${hint}` : "";
    throw new Error(`No open SAP session${what ? ` with ${what}` : ""}.${found}${why}${errors.length ? ` Discovery: ${errors.join(" | ")}` : ""}`);
  }
  registry.active = info.id;
  const sap = new Sap(registry, info.id, policy, options, ours);
  await sap.attach(resets.get(options)).catch(async (e: unknown) => {
    await sap.close().catch(() => {});
    throw e;
  });
  return sap;
}

export class Sap {
  /**
   * Every action run so far, in order.
   * @experimental
   */
  readonly history: Done[] = [];
  /**
   * The first action this session sent to SAP that may write (the guard rated it a commit, or it changed a draft, and let it run,
   * or SAP answered it with a message that says it saved), as text; undefined while none was sent. The test runner does not retry
   * an attempt that may have written: a second run would save a second document (runner/run.ts).
   * @experimental
   */
  mayHaveWritten: string | undefined;
  /**
   * The last action sent that the guard rated no write, with the status bar of the screen it was judged on, while no screen
   * was read after it: the next read says whether SAP's answer to it says it saved (`heard`). SAP-256: the Enter that
   * acknowledges a Save's warning posts.
   */
  private unheard: { call: string; status: StatusMessage | undefined } | undefined;
  /**
   * The action sent to SAP and not answered yet, as text: a timeout cannot stop it, and SAP may still finish it.
   * @experimental
   */
  inFlight: string | undefined;
  readonly timeout: number;
  private recorder: Recorder | undefined;
  private driverInfo: SessionInfo | undefined;
  private verifier: Verifier | undefined;
  private readonly pollMs: number | undefined;
  /** The SAP window has no screen (SAP_CHROME_HEADLESS): nobody sees its tabs, so a refused write is not left there. */
  private readonly headless: boolean;

  constructor(
    /** @experimental */
    readonly registry: Registry,
    /** The session id this object works on; it never moves to another one by itself. */
    readonly sessionId: string,
    /** @experimental */
    readonly policy: Policy,
    private options: ConnectOptions = {},
    private ownsSurfaces = false,
  ) {
    this.timeout = options.timeout ?? 5000;
    this.pollMs = pollOverrides.get(options);
    this[DEBUG_HOOK] = debuggers.get(options);
    this.headless = sapWindowHeadless({ ...process.env, ...(options.env ?? {}) });
  }

  /**
   * `test --debug`'s hook (withDebugger), when the runner set one.
   * @experimental
   */
  readonly [DEBUG_HOOK]: DebugHook | undefined;

  /**
   * Opens the driver and, when asked, resets the session (withReset) and starts the trace.
   * @experimental
   */
  async attach(resetting?: (sap: Sap) => void): Promise<void> {
    const { driver, info } = await this.registry.session(this.sessionId);
    this.driverInfo = info;
    if (resetting) {
      resetting(this);
      await this.reset().catch((e: unknown) => {
        // A plain error: a refusal here is no write of the test left to the person (PREPARED).
        throw new Error(`Reset before the test: ${(e as Error).message}`, { cause: e });
      });
    }
    const t = this.options.trace;
    if (t) {
      this.recorder = new Recorder({ dir: t.dir, auto: false, by: `sap-ui-automation sdk ${SDK_VERSION}`, trace: { screens: true, screenshots: t.screenshots ?? false }, ...(this.pollMs !== undefined ? { pollMs: this.pollMs } : {}) });
      await this.recorder.start(driver, info, t.name, undefined, true);
    }
    if (this.options.verify) await this.useLock(this.options.verify);
  }

  /**
   * Leaves what an earlier test left open: cancels the popups in front, then /n, which drops unsaved input. Popups are
   * only cancelled, never confirmed, an Information popup neither: its Continue can carry a save on. Each action goes
   * through the guard, and none that may write is sent, writes on or off. Fiori and Web Dynpro have no /n: left as they are.
   */
  private async reset(): Promise<void> {
    if (this.info.surface !== "sapgui" && this.info.surface !== "webgui") return;
    const send = (a: Action) => this.perform(normalizeAction(a), undefined, true);
    let cancelled: string | undefined;
    const clear = async (): Promise<ParsedScreen> => {
      let s = await this.host.screen();
      cancelled = undefined;
      for (let i = 0; i < MAX_POPUPS; i++) {
        const popup = popupOf(s);
        if (!popup) break;
        cancelled = popup.title;
        // Key 12, or where it is off (the ALV Details popup) the popup's button that only closes it; never one that answers.
        const c = await cancelPopup(s, send, () => this.host.screen());
        s = c.screen;
        if (c.stuck) throw new Error(`the popup "${popup.title}" is still open: ${c.stuck}. The reset confirms none: close it in SAP, then run the test again.`);
      }
      const left = popupOf(s);
      if (left) throw new Error(`the popup "${left.title}" is still open after Cancel, and the reset confirms none. Close it in SAP, then run the test again.`);
      return s;
    };
    const s = await clear();
    if (s.logon) throw new Error("the session is on the logon screen: log on first.");
    if (!atHome(s)) {
      await send({ do: "okcode", value: "/n" });
      const now = await clear();
      // Cancelling a question /n raised ("Unsaved data will be lost") cancels the leaving too: the leftover input is still there.
      if (!atHome(now) && (cancelled !== undefined || now.transaction === s.transaction))
        throw new Error(`/n did not leave ${s.transaction && !HOME.has(s.transaction.toUpperCase()) ? s.transaction : "the open transaction"}${cancelled !== undefined ? `: SAP asked "${cancelled}", and the reset only cancels` : ""}. What an earlier test left may still be open. Leave the transaction in SAP, then run the test again, or set use.reset to false.`);
    }
    // Not the test's actions.
    this.history.length = 0;
  }

  /**
   * Turns verified mode on (or off with undefined) from the next action on; a Verifier puts back one that was on.
   * @experimental
   */
  async useLock(options: VerifyOptions | Verifier | undefined): Promise<Verifier | undefined> {
    if (options instanceof Verifier) return (this.verifier = options);
    this.verifier = options && options.mode !== "off" ? await Verifier.open(options, this.info ?? (await this.registry.session(this.sessionId)).info, this.host) : undefined;
    // Blocks already open count from here.
    if (this.verifier && this.stepName) this.verifier.enter(this.stepName);
    return this.verifier;
  }

  /**
   * The verifier of verified mode, when it is on: what was verified, repaired, and `finish(passed)`.
   * @experimental
   */
  get lock(): Verifier | undefined {
    return this.verifier;
  }

  /**
   * The session as it was last refreshed: system, client, transaction, title.
   * @experimental
   */
  get info(): SessionInfo {
    return this.driverInfo as SessionInfo;
  }

  /**
   * The write setting on the session as it was last refreshed: write, off on a system writeSystems does not name.
   * @experimental
   */
  get writes(): WriteMode {
    return writesOn(this.policy, this.driverInfo ?? {});
  }

  /**
   * The trace file, while one is being written.
   * @experimental
   */
  get traceFile(): string | undefined {
    return this.recorder?.file;
  }

  private async driver(): Promise<Driver> {
    const { driver, info } = await this.registry.session(this.sessionId);
    this.driverInfo = info;
    return driver;
  }

  // ---- reading ----------------------------------------------------------------

  /**
   * The screen as text: compact by default (what an agent reads), `full` for every id and column; `query`, only
   * the lines that hold it ("a|b": either), with their containers; with `id` of a control with rows, its rows that
   * hold it among all of them ("BUKRS=1000": that value in that column; "A=1&B=2": both).
   */
  async look(options: { full?: boolean; id?: string; rows?: { from: number; to: number }; cols?: string[]; query?: string } = {}): Promise<string> {
    await this.checkpoint();
    const d = await this.driver();
    // A query in a grid, table control, tree or list: its rows that hold it, among all of them (core/rowsearch.ts).
    // With `rows`, among those rows (the range an answer names to search on), as sap_look does.
    if (options.query !== undefined && options.id) {
      const id = options.id;
      const one = await d.look({ compact: !options.full, id }).catch(() => undefined);
      const { from = 0, to = Number.MAX_SAFE_INTEGER } = options.rows ?? {};
      if (one !== undefined && hasRows(one)) return (await searchRows((f, t, c) => d.look({ compact: !options.full, id, rows: { from: f, to: t }, ...(c?.length ? { cols: c } : {}) }), id, options.query, Math.min(from, to), Math.max(from, to), options.cols, { position: async () => positionButton(await d.look({ compact: false })) })).text;
    }
    const v = await d.look({ compact: !options.full, ...(options.id ? { id: options.id } : {}), ...(options.rows ? { rows: options.rows } : {}), ...(options.cols ? { cols: options.cols } : {}), ...(options.query !== undefined && !options.id ? { page: true } : {}) });
    if (!options.id) this.heard(parseScreen(v));
    return options.query !== undefined ? queryView(v, options.query, options.full || options.id ? { full: true, read: !!(options.id && options.rows) } : {}) : v;
  }

  /**
   * The screen parsed: transaction, program, screen, title, status bar and every control (full view).
   * @experimental
   */
  async screen(): Promise<ParsedScreen> {
    await this.checkpoint();
    const d = await this.driver();
    const screen = await readSettled(() => d.look({ compact: false }), 15_000, this.pollMs);
    this.heard(screen);
    this.unanswered = stillWorking(screen.text);
    this.verifier?.observedScreen(screen);
    return screen;
  }

  /** An action was sent, and no whole screen read since says SAP is done with it. */
  private unanswered = false;

  /**
   * Is SAP done with the last action sent? Reads the screen only when none was read since. False when it is still
   * working at the end of the wait (15 s).
   * @experimental
   */
  async settled(): Promise<boolean> {
    if (this.unanswered) await this.screen();
    return !this.unanswered;
  }

  /** A screen read after `unheard`: SAP's answer to it, when SAP is done with it. A message that says it saved makes it `mayHaveWritten`. */
  private heard(screen: ParsedScreen): void {
    if (!this.unheard || stillWorking(screen.text)) return;
    if (savedMessage(this.unheard.status, screen.status)) this.mayHaveWritten ??= this.unheard.call;
    this.unheard = undefined;
  }

  /** A PNG of the session's window or tab. */
  async screenshot(): Promise<Buffer> {
    return (await this.driver()).screenshot();
  }

  // ---- locators -----------------------------------------------------------------

  /** A field, checkbox, dropdown, button... by its id (short ids work: "VBAK-VBELN", "ctxtVBAK-VBELN", "btn[8]"). */
  field(id: string): ControlLocator {
    return new ControlLocator(this, id);
  }

  /** Same as `field`, for controls that are not fields. */
  control(id: string): ControlLocator {
    return new ControlLocator(this, id);
  }

  /** A grid (ALV), a table control, a tree or a list. */
  grid(id: string): GridLocator {
    return new GridLocator(this, id);
  }

  /** The status bar. */
  status(): StatusLocator {
    return new StatusLocator(this);
  }

  /**
   * OData reads from this session's Web GUI or Fiori tab, with its logon, for test setup and checks:
   * `sap.odata("/sap/opu/odata/sap/API_SALES_ORDER_SRV").get("A_SalesOrder('4711')")`. GET only, through the guard
   * (core/guard.ts decideOData), with writes on or off; each request in the ledger, the answer masked.
   * @experimental
   */
  odata(service: string): OData {
    return new OData(
      {
        session: async () => {
          const hit = await this.registry.session(this.sessionId);
          this.driverInfo = hit.info;
          return hit;
        },
        policy: this.policy,
        refuse: (message) => new Refused(message),
      },
      service,
    );
  }

  // ---- acting -------------------------------------------------------------------

  /**
   * Runs one action, as `sap_act` takes it, through the guard. Returns the
   * driver's one-line note. Throws `Refused` when the guard says no, and an
   * `ActionError` when the action cannot run on this screen.
   */
  async act(input: Action): Promise<string> {
    const action = normalizeAction(input);
    // Before any await: the stack still holds the test's line.
    const site = this.verifier ? callSite() : undefined;
    const run = async () => (this.verifier ? this.verifier.act(action, site ?? callSite()) : (await this.perform(action)).note);
    const debug = this[DEBUG_HOOK];
    return debug ? debug.act(this, action, run) : run();
  }

  /** What the verifier runs actions and reads screens with. */
  private readonly host: VerifyHost = {
    landingTimeout: () => this.timeout,
    perform: (a, rated) => this.perform(a, rated),
    screen: async () => readSettled(async () => (await this.driver()).look({ compact: false }), 15_000, this.pollMs),
    look: async () => (await this.driver()).look({ compact: true }),
    driver: () => this.driver(),
    writes: () => writesOn(this.policy, this.driverInfo ?? {}),
  };

  /** Reads that branch on the screen (sap.at, popup, exists...): nested count. */
  private asking = 0;

  /**
   * Before a read, in verified mode: a read that asks about the screen
   * accepts an action that led elsewhere as a branch; any other read
   * settles it as drift (verify.ts).
   */
  private async checkpoint(): Promise<void> {
    if (!this.verifier) return;
    if (this.asking) this.verifier.branch();
    else await this.verifier.settle();
  }

  /**
   * Runs `f` as a question about the screen, which the code branches on (see `checkpoint`).
   * @experimental
   */
  async asks<T>(f: () => Promise<T>): Promise<T> {
    this.asking++;
    try {
      return await f();
    } finally {
      this.asking--;
    }
  }

  /** One action through the guard, the driver and the trace; no lock. `rated`: a repair's own rating of it. `noWrite`: refused when it may write, with writes on too (reset). */
  private async perform(asked: NormalizedAction, rated?: Assessment, noWrite = false): Promise<Performed> {
    let action = asked;
    const field = commandFieldRefusal(action);
    if (field) {
      // Said in the ledger too, when the session is still there to say it on.
      const d = await this.registry.session(this.sessionId).then((h) => h.driver, () => undefined);
      if (d) refusedOn(d, action, field);
      throw new Refused(field);
    }
    const hit = await this.registry.session(this.sessionId);
    const { driver } = hit;
    let { info } = hit;
    // `judged`: the compact view it is judged on, once SAP is done with a step sent before it, as sap_act is (server.ts
    // judge): read while SAP works, the screen is the one from before that step, where a key could pass as Execute and run
    // as Post. A repair's action was rated by runRepairActions right before this call, with no wait in between: its view
    // is read now, without waiting. Either way the action runs only if SAP is still on that view at the act (`run`).
    let judged = await driver.look({ compact: true });
    if (rated) {
      if (stillWorking(judged)) throw new ActionError(`SAP began working again after ${actionText(action)} was rated, so nothing was done: look at the screen again (sap.look()) in a moment before going on.`);
      if (lostAnswer(judged)) throw new ActionError(`SAP's answer to the step before ${actionText(action)} was lost on the connection, so nothing was done: look at the screen (sap.look()) before going on.`);
      this.heard(parseScreen(judged));
    } else {
      let view = judged;
      const waited = stillWorking(view);
      const until = Date.now() + 15_000;
      while (stillWorking(view) && Date.now() < until) {
        await new Promise((r) => setTimeout(r, this.pollMs ?? 250));
        view = await driver.look({ compact: true });
      }
      if (stillWorking(view)) throw new ActionError(`SAP is still working on a step sent before ${actionText(action)} (waited 15 s), so nothing was done. If it stays busy, the session may have lost its connection to SAP.`);
      if (lostAnswer(view)) throw new ActionError(`SAP's answer to the step before ${actionText(action)} was lost on the connection, so nothing was done: look at the screen (sap.look()) before going on.`);
      // That step may have led to another transaction or logon.
      if (waited) info = await driver.refresh();
      judged = view;
      this.heard(parseScreen(judged));
    }
    this.driverInfo = info;
    // The policy on this session as just read: writes are off on a system SAP_WRITE_SYSTEMS does not name.
    const policy = policyOn(this.policy, info);
    // What is sent for what was asked on this screen ("/nSMEN" in a transaction goes as "/n"): judged, then acted on.
    action = homeOkcode(action, info, judged);
    // A tree action without an id acts on the screen's only tree, as in sap_act: named before the guard judges it.
    action = await namedTree(action, driver, judged);
    // A press on a control's toolbar with the button named in another field: that button, as in sap_act.
    const pressed = action;
    action = await namedToolbarButton(action, driver, info.surface, judged);
    const stay = (assessed?: Assessment) => {
      const here = stayRefusal(this.policy, info, action, assessed);
      if (!here) return;
      const why = `this session is in a transaction scripts may not work in: ${here}`;
      refusedOn(driver, action, why);
      throw new Refused(why);
    };
    stay();
    if (action.do === "open" && info.surface !== "fiori" && info.surface !== "webdynpro" && !(info.surface === "webgui" && opensWdaInWebgui(action))) throw new ActionError('open works in a Fiori launchpad or Web Dynpro tab only; elsewhere use okcode("/n<transaction>").');
    const before = this.verifier && !this.recorder && info.surface === "webgui" ? await readSettled(() => driver.look({ compact: false }), 15_000, this.pollMs) : undefined;
    // A repair's rating was of the press: a press made a toolbar action is rated again (ratedAgain).
    const assessment = rated && action !== pressed ? await ratedAgain(action, rated, driver, { writes: policy.write }) : (rated ?? (await driver.assess(action, { writes: noWrite ? "off" : policy.write })));
    stay(assessment);
    if (noWrite && assessment.risk === "commit") {
      const why = `it may write (${assessment.reason}), and the reset before a test never sends such an action`;
      refusedOn(driver, action, why, assessment.risk);
      throw new Refused(`${actionText(action)}: ${why}. Close what is open in SAP, then run the test again.`);
    }
    // The words of a refusal are those of sap_act: on a session the user sees, a refused write is left on its screen
    // for them (a PREPARED test leaves it there too); on a headless SAP window, the values to enter elsewhere. The
    // verdict is the same either way.
    const verdict = decide(policy, action, assessment, false, info.surface === "fiori" || info.surface === "webdynpro" ? info.surface : false, userSees(info, this.headless));
    if (!verdict.run) {
      refusedOn(driver, action, verdict.refused, assessment.risk);
      throw new Refused(`${actionText(action)}: ${verdict.refused}`, preparedStep(policy, action, assessment));
    }
    // An id written nearly right: the act goes to the control the guard judged.
    const acting = asJudged(action, assessment);
    const t0 = Date.now();
    /**
     * A Fiori page that changed after the judgement on the same page (the same app page, the same popups): the late
     * answer to the step before (SAP-207: MD-01's Create Organization dialog redrew a field from an OData request the
     * app sent after the wait had ended). The action is judged again, once, on a read that holds still, and runs only
     * if the guard lets it run there too, on the same control, with no more risk. The new view, or undefined: refused
     * as before. Not on the other surfaces, nor on a Web GUI or Web Dynpro app in the launchpad (its WEBGUI FRAME or
     * WEBDYNPRO FRAME line; the PAGE line stays while its dynpro or popup changes): there the same dynpro can come back
     * with F8 as Post.
     */
    const judgeAgain = async (now: string): Promise<string | undefined> => {
      if (rated || info.surface !== "fiori" || IN_FRAME.test(judged) || IN_FRAME.test(now) || fioriPlace(judged) !== fioriPlace(now)) return undefined;
      let view = now;
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, this.pollMs ?? 250));
        const next = await driver.look({ compact: true });
        if (next === view) break;
        view = next;
        if (i === 7) return undefined;
      }
      if (stillWorking(view) || IN_FRAME.test(view) || fioriPlace(judged) !== fioriPlace(view)) return undefined;
      // The session as it is after the wait: its system says the write setting (SAP_WRITE_SYSTEMS).
      const after = policyOn(this.policy, await driver.refresh());
      if (after.write !== policy.write) return undefined;
      const again = await driver.assess(action, { writes: after.write });
      const rank = { read: 0, navigate: 1, commit: 2 } as const;
      if (rank[again.risk] > rank[assessment.risk] || !decide(after, action, again).run) return undefined;
      if (JSON.stringify(asJudged(action, again)) !== JSON.stringify(acting)) return undefined;
      return view;
    };
    // Nothing may wait for SAP between the judgement and the act (the recorder's read waits): the screen is read again
    // right before it, without waiting, and the action runs only when it is still the one judged (batch.ts sinceJudged).
    const run = async () => {
      this.options.signal?.throwIfAborted();
      let now = await driver.look({ compact: true, fresh: true });
      let moved = sinceJudged(judged, now)?.why;
      if (moved === "screen") {
        const view = await judgeAgain(now);
        if (view !== undefined) {
          judged = view;
          now = await driver.look({ compact: true, fresh: true });
          moved = sinceJudged(judged, now)?.why;
        }
      }
      const what = actionText(action);
      if (moved === "screen") throw new ActionError(`The screen changed after ${what} was judged, so nothing was done: it is now ${where(parseScreen(now))}. Look at the screen (sap.look()) before going on.`);
      if (moved === "lost") throw new ActionError(`SAP's answer to the step before ${what} was lost on the connection after it was judged, so nothing was done: look at the screen (sap.look()) before going on.`);
      if (moved) throw new ActionError(`SAP began working again after ${what} was judged, so nothing was done: look at the screen again (sap.look()) in a moment before going on.`);
      // From here SAP has it: a write counts as sent even if the act then fails or the test times out.
      const call = sentText(action);
      // A changed Fiori draft is on the server at once: it counts too, as in the ledger (ledger.ts mayHaveWritten).
      if (assessment.risk === "commit" || assessment.changesDraft) this.mayHaveWritten ??= call;
      this.inFlight = call;
      this.unanswered = true;
      try {
        return await driver.act(acting);
      } finally {
        this.inFlight = undefined;
      }
    };
    if (this.recorder) this.recorder.last = undefined;
    // A Fiori handle the test wrote stays in the recording as written (`named`); the whole id is the step's target.
    const note = this.recorder ? await this.recorder.act(driver, acting, assessment.risk, run, assessment.named ? action.id : undefined) : await run();
    const seen = this.recorder?.last;
    if (seen?.after && !stillWorking(seen.after.text)) this.unanswered = false;
    // Rated no write: SAP's answer may still say it saved (the Enter that acknowledges a Save's warning posts). The trace's
    // read after the act says it now; without a trace, the next read does (`heard`), at the latest close().
    if (assessment.risk !== "commit" && !assessment.changesDraft) {
      this.unheard = { call: sentText(action), status: parseScreen(judged).status };
      if (seen?.after) this.heard(seen.after);
    }
    const ms = Date.now() - t0;
    // A menu entry or a tree node can open a transaction no okcode named.
    const after = await driver.refresh().catch(() => undefined);
    if (after) this.driverInfo = after;
    const landed = after && sessionRefusal(this.policy, after);
    if (landed) {
      await driver.act(normalizeAction({ do: "okcode", value: "/n" })).catch(() => {});
      throw new Refused(`${note}: this led to a transaction scripts may not work in (${landed}); left it with /n.`);
    }
    this.history.push({ action, code: codeOf(action), note, ms, ...(this.stepName ? { step: this.stepName } : {}) });
    return { note, risk: assessment.risk, before: seen?.before ?? before, after: seen?.after };
  }

  // ---- steps and screens SAP shows for some data only ----------------------------

  private stepName: string | undefined;

  /**
   * The `sap.step` block that runs now (nested ones joined with " › ").
   * @experimental
   */
  get currentStep(): string | undefined {
    return this.stepName;
  }

  /**
   * Runs `fn` as one named step: the actions it runs carry the name in the
   * trace (`group` of each recorded step), and an error thrown inside it says
   * `(in step "name")`. Returns what `fn` returns.
   *
   *   const order = await sap.step("Save the order", async () => {
   *     await sap.save({ acceptWarnings: true });
   *     return await expect(sap.status()).capture(/Order (\d+)/);
   *   });
   */
  async step<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
    const outer = this.stepName;
    const full = outer ? `${outer} › ${name}` : name;
    this.stepName = full;
    if (this.recorder) this.recorder.group = full;
    this.verifier?.enter(full);
    try {
      return await fn();
    } catch (e) {
      // A drift names its own step (it may be settled in a later one).
      if (e instanceof Error && !named.has(e) && e.name !== "Drift") {
        named.add(e);
        e.message = `${e.message} (in step "${full}")`;
      }
      throw e;
    } finally {
      this.verifier?.exit();
      this.stepName = outer;
      if (this.recorder) this.recorder.group = outer;
    }
  }

  /** Is the session on this screen now? `sap.at("SAPLATP4/0500")`, `sap.at({ transaction: "VA01" })`. Reads once, never waits. */
  async at(place: Place): Promise<boolean> {
    return this.asks(async () => isAt(await this.screen(), place));
  }

  /**
   * The popup in front, if one is open: its title and text. Read again while what it shows has not loaded (Fiori:
   * data that has not come), up to `timeout`; then an Error, never a text without it.
   */
  async popup(): Promise<{ title: string; text: string } | undefined> {
    const pending = (x: ParsedScreen) => {
      const p = popupOf(x);
      return p ? x.controls.filter((c) => c.window === p.id && c.notLoaded) : [];
    };
    const until = Date.now() + this.timeout;
    let s = await this.asks(() => this.screen());
    while (pending(s).length && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 200));
      s = await this.asks(() => this.screen());
    }
    const p = popupOf(s);
    if (!p) return undefined;
    const left = pending(s);
    if (left.length) throw new Error(`the popup "${p.title}" is open, but its content has not loaded yet (waited ${this.timeout} ms): ${notLoadedTodo(left.map((c) => c.rest).join(" "))}.`);
    const text = s.controls
      .filter((c) => c.window === p.id && (c.type === "label" || c.type === "text" || (c.type === "field" && /\(read-only\)/.test(c.rest))))
      .map((c) => (c.type === "field" || c.type === "text" ? c.value : c.label || c.rest))
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return { title: p.title, text };
  }

  /** A button by its label ("Continue", "Save"): in the popup in front first. Refuses a label several buttons have. */
  button(label: string): ButtonLocator {
    return new ButtonLocator(this, label);
  }

  /**
   * Saves (key 11, through the guard: refused unless writes are allowed).
   * With `acceptWarnings`, while SAP answers with a warning (W) in the status
   * bar, presses Enter, as a user acknowledges it, at most `max` times (3);
   * a warning still there after that throws. Returns the status bar. Throws
   * when SAP does not answer: whether it saved is then not known.
   */
  async save(options: { acceptWarnings?: boolean; max?: number } = {}): Promise<StatusState> {
    await this.key(11);
    // With acceptWarnings, a warning is a branch the code expects.
    const read = () => (options.acceptWarnings ? this.asks(() => this.status().state()) : this.status().state());
    const answer = async () => {
      const now = await read();
      if (now.working) throw new Error("save: SAP is still working on it (waited 15 s), so whether it saved is not known: look at the screen until SAP is done, then check in SAP before saving again");
      return now;
    };
    let st = await answer();
    const max = options.max ?? 3;
    for (let i = 0; options.acceptWarnings && st.type === "W" && i < max; i++) {
      await this.key(0);
      st = await answer();
    }
    if (options.acceptWarnings && st.type === "W") throw new Error(`save: SAP still answers with a warning after ${max} Enter: ${st.text}`);
    return st;
  }

  /**
   * Confirms the popup in front when it only informs (text and a Continue,
   * no question, no input: the rule a replay uses, record/replay.ts `detour`).
   * True when it confirmed one; false, pressing nothing, when there is no
   * popup or it asks something.
   */
  async dismissInfo(): Promise<boolean> {
    const s = await this.asks(() => this.screen());
    if (!popupOf(s)) return false;
    const d = detour(s);
    if (d?.kind !== "pass" || !d.action) return false;
    await this.act(d.action);
    return true;
  }

  /** Types a command into the command field: "/nVA03", "/n", "/11". */
  okcode(value: string): Promise<string> {
    return this.act({ do: "okcode", value });
  }
  /** Types into a field; for a grid cell pass `{ row, col }`. */
  set(id: string, value: string | number | boolean, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "set", id, value });
  }
  /** Pushes a button. */
  press(id: string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "press", id });
  }
  /** Fiori: clicks any control by its UI5 id tail. */
  click(id: string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "click", id });
  }
  /** A virtual key (0 Enter, 3 Back, 11 Save, 12 Cancel) or a key name ("Enter", "F8", "Control+S"). */
  key(key: number | string): Promise<string> {
    return this.act({ do: "key", key });
  }
  /** Selects a tab, radio button, menu entry or list item; with `{ row }` a row of a table or grid. */
  select(id: string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "select", id });
  }
  /** Ticks (or with `false` clears) a checkbox. */
  check(id: string, value = true, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "check", id, value });
  }
  /** Picks a dropdown entry by key or shown text. */
  combo(id: string, key: string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "combo", id, key });
  }
  /** Value help on a field. */
  f4(id: string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "f4", id });
  }
  /** Double-clicks a list entry or a label. */
  dblclick(id: string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "dblclick", id });
  }
  /** Puts the cursor on a control. */
  focus(id: string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "focus", id });
  }
  /** Scrolls a grid, table control, tree or list to a row, or "next", "prev", "first", "last". */
  scroll(id: string, to: number | string, more: Partial<Action> = {}): Promise<string> {
    return this.act({ ...more, do: "scroll", id, to });
  }
  /**
   * Fiori: opens a launchpad app by its intent, e.g. "#SalesOrder-manage", and with `{ key }` one object of it in
   * display mode ("4711", "SalesOrder=4711" or `{ SalesOrder: "4711" }`). Web Dynpro: an application by its name,
   * "/ZNS/ZAPP", with `{ config }` its configuration.
   */
  open(app: string, more: { config?: string; key?: string | Record<string, string> } = {}): Promise<string> {
    return this.act({ ...more, do: "open", app });
  }

  /**
   * Waits until `f` holds on the parsed screen, re-reading it, up to `timeout` ms.
   * @experimental
   */
  async waitFor(f: (screen: ParsedScreen) => boolean, timeout = this.timeout): Promise<ParsedScreen> {
    const until = Date.now() + timeout;
    for (;;) {
      const s = await this.screen();
      if (f(s)) return s;
      if (Date.now() >= until) throw new Error(`waitFor: the condition did not hold within ${timeout} ms (on ${s.transaction ?? "?"} ${s.program ?? ""}/${s.screen ?? ""}).`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /**
   * The script so far, one SDK line per action.
   * @experimental
   */
  code(): string[] {
    return this.history.map((h) => h.code);
  }

  /**
   * The actions so far as a whole `*.sap.ts` test.
   * @experimental
   */
  draft(name = "recorded"): string {
    return draftTest({ name, lines: this.code() });
  }

  /**
   * Ends the trace (if any) and lets the session go. SAP is not touched: the session stays open where it is. The screen is
   * read once, without waiting, when the last action, rated no write, had no read after it: its answer may say it saved
   * (`heard`).
   */
  async close(): Promise<{ trace?: string }> {
    if (this.unheard) await this.driver().then((d) => d.look({ compact: true })).then((v) => this.heard(parseScreen(v)), () => {});
    let trace: string | undefined;
    if (this.recorder?.recording) trace = (await this.recorder.stop().catch(() => undefined))?.path;
    await this.registry.closeAll();
    if (this.ownsSurfaces) {
      const { disconnectChrome } = await import("../browser/chrome.js");
      await disconnectChrome().catch(() => {});
    }
    return trace ? { trace } : {};
  }

  /** `await using sap = await connect()` closes it at the end of the block. */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}

export { parseScreen };
