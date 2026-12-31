/**
 * What the tools of one server share: its registry, views, recorder and queue, what it keeps of each session, and how a
 * call finds its session and takes its turn there.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { actionText, type NormalizedAction } from "../guard/action.js";
import { JudgeAgain } from "../act/batch.js";
import { labelOn, statusTop, text, withStatus } from "./answers.js";
import { SessionState } from "./session-state.js";
import { dateFormatOf, type Notation, notationIn, notationLine, withNumbers } from "../core/notation.js";
import { writesOn } from "../guard/guard.js";
import { type Turn, SessionQueue, waitedLine } from "../core/queue.js";
import { LOGON_REFUSAL } from "../guard/words.js";
import { withMode } from "../guard/mode.js";
import { Registry } from "../session/registry.js";
import { Stuck } from "../session/stuck.js";
import { type Driver, type SessionInfo } from "../core/types.js";
import { Views } from "../view/views.js";
import { Recorder, recorderOptionsFromEnv } from "../record/recorder.js";
import { mask, refusedOn } from "../act/ledger.js";
import { MASKED, maskResult, setMasker, useMasker } from "../mask/mask.js";
import { withRowTitles } from "../view/row-titles.js";
import type { HistoryEntry } from "../record/history.js";
import { recordToolsOn } from "./record-tools.js";
import { type ActOutput, screenOf, structuredFromEnv, withData } from "./structured.js";
import { instructions, methodLine, writesLine } from "./texts.js";
import { codeFromEnv, type ServerOptions, AGENT_META, agentName, panelPolicy } from "./options.js";
import { SERVER_VERSION, SERVER_NAME } from "../core/version.js";

/** The actions kept per session for a draft test (sap_record {"op":"code"} with no recording on). */
const MAX_HISTORY = 200;

export function serverState({ policy, surfaces, view = "diff", record, ledger, code = codeFromEnv(process.env.SAP_CODE), structured = structuredFromEnv(process.env.SAP_STRUCTURED), systems, logon, headless = false, hints = true, pollMs, clock = Date.now, busyWaitMs = 15_000, stuckMinMs, state, recordTools = recordToolsOn(process.env), sayWrites = false, mask: masked = useMasker(process.env), agents = false }: ServerOptions) {
  setMasker(masked);
  /** The agent a call names (ServerOptions `agents`); undefined: the shared active session. */
  const agentOf = (extra: { _meta?: Record<string, unknown> | undefined } | undefined): string | undefined => {
    const name = agents ? extra?._meta?.[AGENT_META] : undefined;
    return typeof name === "string" ? name : undefined;
  };
  ledger?.runsUnder(policy, SERVER_VERSION);
  const registry = new Registry(surfaces, policy, ledger && ((d) => ledger.watch(d)));
  /** Each session's facts as the last call read them (attach): the write setting the mode line says is the session's (SAP_WRITE_SYSTEMS). */
  const factsOf = new Map<string, SessionInfo>();
  // The change mode line (guard/mode.ts); not on DIAG, whose view cannot tell a greyed-out Save (VA03 offers one there).
  const views = new Views(view, hints, (v, session) => {
    const info = factsOf.get(session) ?? registry.resolve(session);
    return info?.method === "diag" ? v : withMode(v, writesOn(policy, info ?? {}) === "off");
  });
  const recordOpts = record ?? recorderOptionsFromEnv(process.env, `${SERVER_NAME} ${SERVER_VERSION}`);
  const recorder = new Recorder(pollMs !== undefined && recordOpts.pollMs === undefined ? { ...recordOpts, pollMs } : recordOpts);
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
      title: "SAP UI MCP",
      description: "See and drive the SAP screens open on this machine (SAP GUI for Windows, Web GUI, Fiori, Web Dynpro), with guardrails on writes",
      websiteUrl: "https://github.com/DidroAI/sap-ui-mcp",
    },
    { instructions: instructions(policy, !!systems, logon, recordTools) });
  // Every answer goes through the masker once the tool is done: the guard decided on what SAP showed, the agent reads
  // the listed values as [masked] (SAP_MASK_FIELDS, mask/mask.ts). Without a list this changes nothing.
  // Then, as the last step, each ALV grid gets its titles under its line (view/row-titles.ts): after the masker,
  // which takes a grid's rows right under its line.
  {
    const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
    (server as { registerTool: unknown }).registerTool = (name: string, config: unknown, cb: (...a: unknown[]) => unknown) =>
      register(name, config, async (...a: unknown[]) => {
        const r = (await cb(...a)) as CallToolResult;
        if (!masked.on) return withRowTitles(r);
        // What the call typed into a listed field, refused or not, before its answer repeats it.
        masked.json(a[0]);
        return withRowTitles(maskResult(masked, r));
      });
  }
  // The extension's side panel learns who the agent is once the client said its name.
  const agent = () => agentName(server.server.getClientVersion());
  if (ledger) ledger.agent = () => (server.server.getClientVersion() ? agent() : "");
  if (systems?.panel) {
    const tellPanel = () => systems.panel?.({ agent: server.server.getClientVersion() ? agent() : "", policy: panelPolicy(policy) });
    tellPanel();
    const before = server.server.oninitialized;
    server.server.oninitialized = () => {
      before?.();
      tellPanel();
    };
  }
  /** One step for the side panel: what ran or was refused. Field values are masked as the ledger masks them (its learned secrets; a refusal never rated is blind), then cut short; the panel is local. */
  const tell = (info: SessionInfo, action: NormalizedAction, state: "ran" | "refused", label = labelOn(views.lastComplete(info.id), action.id), risk?: string) => {
    if (!systems?.activity) return;
    const shown = action.do === "key" ? String(action.key ?? "") : action.do === "combo" ? String(action.key ?? action.value ?? "") : action.do === "set" || action.do === "okcode" || action.do === "open" ? String(action.value ?? action.app ?? "") : "";
    const blind = state === "refused" && !risk;
    const value = shown && (ledger ? ledger.maskValue(action, shown, blind) : String(mask({ action: { ...action, value: shown } }, process.env, [], { blind }).action.value)).slice(0, 80);
    // SAP_MASK_FIELDS: a listed field's value, label or title text as the answers say it (mask/mask.ts).
    const listed = shown && masked.on && masked.action({ ...action, value: shown }).value !== shown;
    systems.activity(masked.json({ state, do: action.do, label, value: listed ? MASKED : value, transaction: info.transaction ?? "", title: (info.title ?? "").slice(0, 120), system: info.system ?? "", client: info.client ?? "", agent: agent(), at: Date.now() }));
  };
  const session = z.string().optional().describe("from sap_sessions: id, number, system, transaction or surface; default: the active session");
  const queue = new SessionQueue();
  /** The data of an answer, when structured output is on; undefined (nothing added) when it is off. */
  const data = <T extends Record<string, unknown>>(make: () => T): T | undefined => (structured ? make() : undefined);
  /** What an action that ran answers as data: one of one, and where the session is now. */
  const ranOn = (v: string): ActOutput => ({ ran: 1, total: 1, ...screenOf(v) });
  /** Does an answer end with the SDK line? Asked after the action: a recording is on or off by then. */
  const codeLine = () => code ?? recorder.recording;
  /** What the server keeps per session (session-state.ts): forgotten together when the id is another logon (attach). */
  const sessionState = new SessionState();
  const { logons, history, actShown, notations, settingsAsked, numbersSaid, writeRefused, reportShown } = sessionState;
  /** A refusal said before any session was attached (a batch's up-front check): written in the ledger of the session it was meant for, when there is one. */
  async function refusedBefore(ref: string | undefined, action: NormalizedAction, why: string): Promise<void> {
    if (!ledger) return;
    const at = await laneOf(ref).catch(() => undefined);
    if (at === undefined) return;
    // In the session's turn: attaching reads the session, which must not run during another call's action.
    const driver = await queue.run(at, actionText(action), () => registry.session(at).then((h) => h.driver, () => undefined), { reads: true });
    if (driver) refusedOn(driver, action, why);
  }
  async function attach(ref: string | undefined) {
    const hit = await registry.session(ref);
    const { id, system, client, user } = hit.info;
    const logon = [system, client, user].map((x) => (x ?? "").toUpperCase()).join("/");
    const was = logons.get(id);
    if (was !== undefined && was !== logon) {
      sessionState.forget(id);
      views.forget(id);
      stuck.forget(id);
    }
    logons.set(id, logon);
    factsOf.set(id, hit.info);
    return hit;
  }
  function remember(session: string, action: NormalizedAction, outcome: HistoryEntry["outcome"]): HistoryEntry {
    const entry = { action, outcome };
    const list = history.get(session) ?? [];
    list.push(entry);
    if (list.length > MAX_HISTORY) list.splice(0, list.length - MAX_HISTORY);
    history.set(session, list);
    return entry;
  }

  /** A refusal on SAP's logon page says where the user logs on, when nobody can see the SAP window (`logon`). */
  const withLogon = (message: string): string => (logon && message.includes(LOGON_REFUSAL) && !message.includes(logon) ? `${message}\n${logon}` : message);

  async function runWithHistory(session: string, action: NormalizedAction, perform: () => Promise<string>) {
    let note: string;
    try {
      note = await perform();
    } catch (error) {
      // Nothing was sent, and the action is judged again (batch.ts JudgeAgain): no step of the history.
      if (error instanceof JudgeAgain) throw error;
      const message = error instanceof Error ? error.message : String(error);
      // What a failed action did is not known: the next diff does not say what SAP set by itself.
      views.ran(session, { do: "failed" });
      // Some drivers discover a password field only during act. Keep its attempted input out of history and saved evidence.
      if (!message.includes(LOGON_REFUSAL) && !/never types a password|is a password field/i.test(message))
        remember(session, action, { error: message.split("\n")[0]!.slice(0, 500) });
      throw error;
    }
    // The next diff tells apart what SAP set by itself from what the agent entered (view/views.ts `ran`).
    views.ran(session, action);
    return { note, entry: remember(session, action, { note: "Landing screen unavailable." }) };
  }

  const fingerprint = (view: string) => createHash("sha1").update(view).digest("hex");

  async function learn(d: Driver, session: string, view: string): Promise<void> {
    let n: Notation = { ...notations.get(session) };
    if (d.notation && !settingsAsked.has(session)) {
      settingsAsked.add(session);
      const set = await d.notation().catch(() => undefined);
      if (set?.sign) n = { ...n, sign: set.sign, spaced: set.spaced === true, from: "settings" };
      if (set?.date) n.date = set.date;
    }
    const seen = n.from === "settings" ? undefined : notationIn(view);
    if (seen?.sign) n = { ...n, sign: seen.sign, spaced: seen.spaced === true, from: "screen" };
    // A session of the same logon (an /o session) is the same user: it writes numbers and dates the same way.
    if (!n.sign || !n.date) {
      const sib = sameLogon(session);
      if (!n.sign && sib?.sign) n = { ...n, sign: sib.sign, spaced: sib.spaced === true, ...(sib.from ? { from: sib.from } : {}) };
      if (!n.date && sib?.date) n.date = sib.date;
    }
    // Fiori writes dates by the browser's locale, not by the user's SAP setting.
    const date = view.startsWith("FIORI") ? undefined : dateFormatOf(view);
    if (date && !n.date) n.date = date;
    if (n.sign || n.date) notations.set(session, n);
  }
  /** What another session of the same surface, system, client and user knows of the notation. */
  function sameLogon(session: string): Notation | undefined {
    const me = registry.resolve(session);
    if (!me?.system || !me.client || !me.user) return undefined;
    for (const [id, n] of notations) {
      if (id === session || !(n.sign || n.date)) continue;
      const o = registry.resolve(id);
      if (o && o.id === id && o.surface === me.surface && o.system === me.system && o.client === me.client && o.user === me.user) return n;
    }
    return undefined;
  }
  /** `answer` (which shows `view`, or part of it) with the session's NUMBERS line where it needs one. */
  async function said(d: Driver, session: string, view: string, answer: string): Promise<string> {
    // The screen this answer was read from, also when it gives one control or a query's lines of it (watched).
    views.read(session, view);
    await learn(d, session, view).catch(() => {});
    const n = notations.get(session);
    const whole = notationLine(n);
    // Hints off (the CLI, whose screen files the agent opens when it needs them): every line whole.
    const brief = hints && numbersSaid.get(session) === whole;
    const out = withNumbers(answer, n, brief);
    if (!brief && out !== answer && n?.sign) numbersSaid.set(session, whole);
    return out;
  }

  /** The answers of each session that said it does not answer, in a row (session/stuck.ts). */
  const stuck = new Stuck(Date.now, stuckMinMs);
  /** The session each call runs on, as the call itself found it when it queued (`targetOf`): kept per call, since calls overlap. */
  const callOn = new AsyncLocalStorage<{ session?: SessionInfo; found: Map<string, SessionInfo> }>();
  /**
   * The answer of a call on a session, which starts with the line of session/stuck.ts once the session's answers have
   * said for long enough that it does not answer. Told from the answer's first words, and from the screen the call
   * read for it when it read one (a diff shows no NOTE). Text only: what the call judged, ran or refused is done,
   * and nothing here can fail it. Counted on the session the call ran on, not on what its reference names by now:
   * a loose one (a system, a transaction) may fit several sessions once the call has ended.
   */
  async function watched(call: () => Promise<CallToolResult>): Promise<CallToolResult> {
    const mark = views.mark;
    const on: { session?: SessionInfo; found: Map<string, SessionInfo> } = { found: new Map() };
    const r = await callOn.run(on, call);
    const first = r.content[0];
    if (!on.session || first?.type !== "text") return r;
    const text = stuck.said(on.session.id, first.text, views.readSince(on.session.id, mark), on.session.surface);
    return text === first.text ? r : { ...r, content: [{ ...first, text }, ...r.content.slice(1)] };
  }

  /**
   * The session a call on `ref` is for, found without opening it; the first one a call finds is the one it runs on (`watched`).
   * Found once per call: sap_act asks several times (what "app" means, then the action), and a sap_use of a parallel call
   * in between must not move it to another session. A session the call itself opens is named by its own id.
   */
  async function targetOf(ref: string | undefined): Promise<SessionInfo> {
    const call = callOn.getStore();
    const found = call?.found.get(ref ?? "");
    if (found) return found;
    const info = await registry.target(ref);
    if (call) {
      call.session ??= info;
      call.found.set(ref ?? "", info);
    }
    return info;
  }

  /** The queue a call on `ref` waits in: the session's id, found without opening it. */
  async function laneOf(ref: string | undefined): Promise<string> {
    return (await targetOf(ref)).id;
  }

  /** The result, with a first line that says how long it waited for the call before it, when it did. */
  function withTurn(r: CallToolResult, turn: Turn): CallToolResult {
    const line = waitedLine(turn);
    const first = r.content[0];
    if (!line || first?.type !== "text") return r;
    return { ...r, content: [{ ...first, text: `${line}\n${first.text}` }, ...r.content.slice(1)] };
  }

  /**
   * Runs `f` when every call before it on the session has ended: one call at a time per session. `f` gets
   * the session the call queued for, so a sap_use, a logon or a new list while it waits does not move it.
   */
  async function serial(ref: string | undefined, label: string, f: (at: string | undefined, holdUntil?: (operation: Promise<unknown>) => void) => Promise<CallToolResult>, options: { reads?: boolean } = {}): Promise<CallToolResult> {
    const lane = await laneOf(ref);
    return queue.run(lane, label, async (turn) => withTurn(await f(lane, turn.holdUntil), turn), options);
  }
  /**
   * Only reads, sending SAP nothing: a person recording goes on recording what the person does meanwhile
   * (surfaces/webgui/observe.ts). Never a call that may send SAP a request, such as a look that scrolls a table.
   */
  const READS = { reads: true };

  /** The screen as it is, whole, after `head`: the answer to "actions":[] and to {"do":"look"} in sap_act. */
  async function current(ref: string | undefined, head: string): Promise<CallToolResult> {
    return serial(ref, "sap_look", async (at) => {
      const { driver, info } = await attach(at);
      const v = await driver.look({ compact: true });
      actShown.delete(info.id);
      const shown = withStatus(views.present(info.id, v, true), v);
      const top = statusTop(shown, v);
      return withData(text(await said(driver, info.id, v, `${head}${top ? `\n${top}` : ""}\n\n${shown}`)), data((): ActOutput => ({ ran: 0, total: 0, ...screenOf(v) })));
    }, READS);
  }

  /**
   * The write setting, said once, before anything else of the first answer that is not an error (SAP-165): the
   * agent knows before the work whether a save will run or be left for the user, also in a client that does not
   * show the instructions (only with `sayWrites`). SAP_WRITE=confirm, removed and read as off (guard/guard.ts
   * CONFIRM_REMOVED), says so in its place, always (stdio.ts also says it in the server's log).
   */
  let noticed = false;
  function settingNotice(r: CallToolResult): CallToolResult {
    if (noticed || r.isError || (!sayWrites && !policy.confirmRemoved)) return r;
    const first = r.content[0];
    if (first?.type !== "text") return r;
    noticed = true;
    const method = sayWrites ? methodLine(policy, surfaces) : undefined;
    return { ...r, content: [{ ...first, text: `${writesLine(policy)}\n${method ? `${method}\n` : ""}${first.text}` }, ...r.content.slice(1)] };
  }

  function recentActions(id: string) {
    return queue.run(id, "read session history", async () => {
      await attach(id);
      return history.get(id)?.slice() ?? [];
    }, READS);
  }

  return {
    policy, structured, systems, logon, headless, pollMs, clock, busyWaitMs, state, recordTools, masked, agentOf, registry, views, recorder, server, tell,
    session, queue, data, ranOn, codeLine, actShown, writeRefused, reportShown, refusedBefore, attach, withLogon, runWithHistory, fingerprint, said,
    watched, targetOf, laneOf, withTurn, serial, READS, current, settingNotice, recentActions,
  };
}

/** What `serverState` gives. */
export type ServerState = ReturnType<typeof serverState>;
