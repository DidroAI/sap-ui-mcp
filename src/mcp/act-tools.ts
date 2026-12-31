/**
 * sap_act: one action, several in a row, or a new session with its first actions.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { oneSlashName, transactionOf, WDA_NAME, wdaOfAddress, wdaPath, opensWdaInWebgui, writtenTransactionOf, writtenWdaNameOf } from "../guard/action.js";
import { isLook, MAX_BATCH, popupPart } from "../act/batch.js";
import { type BatchContext, batchRefusal as batchRefusalIn, type CallContext, runBatch as runBatchIn } from "./batch-runner.js";
import { isReadTable, type ReadTable, readTableArgs, readTableCall, runReadTable, runReadTables, tablesOf } from "./read-table.js";
import { fail, text, answer } from "./answers.js";
import { currentTcode, mayDestroy, sameTransaction, sessionRefusal, tcodeRefusal } from "../guard/guard.js";
import { readArgsOf } from "../core/reads.js";
import { ActionError, messageOf } from "../core/types.js";
import { intentOf } from "../surfaces/fiori/risk.js";
import { type ActOutput, actOutput, withData } from "./structured.js";
import { actionFields, stepSchema, CALL_KEYS, sameAction, ALWAYS_LOAD } from "./schema.js";
import type { ServerState } from "./server-state.js";
import type { SessionOpener } from "./open-session.js";
import type { ActEngine } from "./act-engine.js";
import type { LookTool } from "./look-tools.js";

/** SAP's status for a transaction code that is none ("Transaction X does not exist", "Transaktion X existiert nicht"). */
const NO_SUCH_TRANSACTION = /does not exist|not valid|invalid|unknown|existiert nicht|ungültig|n'existe pas|non valide/i;

export function actTool(shared: ServerState, opener: SessionOpener, engine: ActEngine, looks: LookTool): void {
  const {
    structured, serial, targetOf, queue, attach, policy, data, registry, agentOf, views, recorder, current, laneOf, withTurn, withLogon, tell,
    runWithHistory, said, refusedBefore, codeLine, actShown, fingerprint, clock, server, session, watched, settingNotice,
  } = shared;
  const { sameWebGuiLogon, changedTab, openedFrom } = opener;
  const { run, judge, failedOn, actAsJudged, reportRows, leave, settled, unsettledText, asWritten, youWrote, timingsOn } = engine;
  const { part, look } = looks;
  /** A note put first in an answer's text. */
  function noteFirst(r: CallToolResult, note: string): CallToolResult {
    const first = r.content[0];
    if (first?.type !== "text") return r;
    return { ...r, content: [{ ...first, text: `${note}\n${first.text}` }, ...r.content.slice(1)] };
  }

  /**
   * With structured output on, an answer that is not an error must carry its
   * data (the SDK checks it against the output schema): one that has none
   * gets the counts alone.
   */
  function withAnyData(r: CallToolResult, actions?: unknown): CallToolResult {
    if (!structured || r.isError || r.structuredContent) return r;
    return withData(r, { ran: 0, total: Array.isArray(actions) ? actions.length : 1, screen: {} } satisfies ActOutput);
  }

  /**
   * After a new session opened: the actions sent with newSession, run in it as a batch (judged and guarded as any).
   * The answer says which session it is, then what the batch answers.
   */
  async function thenActions(source: string, child: string, transaction: string, opened: CallToolResult, steps: unknown[] | { tables: ReadTable[]; since: number }, whole: boolean, call?: CallContext): Promise<CallToolResult> {
    // A readTable beside newSession (0.9.0 final check: 6 calls refused) reads in the new session, the agent's screen kept.
    const read = !Array.isArray(steps);
    const b = read ? await serial(child, "readTable", (at) => runReadTables(batch, at, steps.tables, steps.since)) : await runBatch(child, steps, whole, call);
    const head = `New session "${child}" opened at ${transaction}; the one before is "${source}". Pass the id on each call. ${read ? "readTable ran" : "The actions ran"} in the new session:`;
    const body = b.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    const sessionOpen = (opened.structuredContent as { sessionOpen?: unknown } | undefined)?.sessionOpen;
    return { ...b, content: [{ type: "text", text: `${head}\n${body}` }], ...(b.structuredContent || sessionOpen ? { structuredContent: { ...b.structuredContent, ...(sessionOpen ? { sessionOpen } : {}) } } : {}) };
  }

  async function openRequestedSession(ref: string | undefined, transaction: string, steps?: unknown[] | { tables: ReadTable[]; since: number }, whole = false, call?: CallContext): Promise<CallToolResult> {
    const source = await targetOf(ref);
    // A Fiori tab opens no second session (M5, 2026-12-22: 6 calls; after it an agent left a page with its input for
    // another app, twice). What works in this tab, said plainly.
    if (source.surface === "fiori")
      return fail(`No second session opens from a Fiori tab. {"do":"open","app":"${transaction}"} opens it in this tab, and Back returns; leaving a page with input loses that input. Nothing ran.`);
    if (source.surface === "webdynpro") return fail("A Web Dynpro tab runs one app and has no transactions: for a transaction, use a Web GUI or SAP GUI session (sap_sessions lists them).");
    if (source.surface === "webgui") {
      const tab = await queue.run(source.id, "open Web GUI tab", async () => {
        const { driver, info } = await attach(source.id);
        if (!driver.openWebGuiTab) return undefined;
        const why = sessionRefusal(policy, info) ?? tcodeRefusal(policy, transaction);
        if (why) throw new ActionError(`Refused: ${why}`);
        if (transaction === "END" || transaction === "EX") throw new ActionError("Use a transaction code such as VA03. END and EX are logoff commands.");
        const logon = { ...info };
        return { ...await driver.openWebGuiTab(), logon };
      });
      if (tab) {
        const child = tab.id;
        if (child === source.id) return fail("The browser returned the original session. No transaction was sent.");
        const ids = `Original session: "${source.id}". New session: "${child}".`;
        const recover = (why: string, details?: CallToolResult["structuredContent"]) => withData(
          fail(`${ids} ${why} Inspect this tab with sap_sessions and sap_look before opening another.`),
          data(() => ({ ...details, sessionOpen: { source: source.id, child, outcome: "needs_attention" } })),
        );
        if (!tab.verified) return recover("Check sign-in and the system/client. No transaction was sent.");
        // An explicit action on the fresh tab gets the normal assessment, policy and queue.
        let result: CallToolResult;
        try {
          result = await run(child, { do: "okcode", value: "/n" + transaction }, true, tab.logon);
        } catch (e) {
          return recover(messageOf(e));
        }
        const body = result.content.map(c => c.type === "text" ? c.text : "").join("\n");
        if (result.isError) return recover(body, result.structuredContent);
        const current = await registry.session(child).catch(() => undefined);
        if (!current) return recover(`/n${transaction} was sent, but the new tab could not be read after it, so its logon is not verified.`, result.structuredContent);
        if (!sameWebGuiLogon(tab.logon, current.info)) return recover(changedTab);
        if (currentTcode(current.info) !== transaction)
          return recover(`Could not verify ${transaction}.\n${body}\n`);
        registry.use(child, agentOf(call));
        const opened = withData(text(`${ids} Opened ${transaction}. Pass the intended ID on each call.\n${body}`),
          data(() => ({ ...result.structuredContent, sessionOpen: { source: source.id, child, outcome: "opened" } })));
        return steps ? thenActions(source.id, child, transaction, opened, steps, whole, call) : opened;
      }
    }
    openedFrom.delete(source.id);
    const r = withAnyData(await run(source.id, { do: "okcode", value: "/o" + transaction }, true, undefined, agentOf(call)));
    const child = openedFrom.get(source.id);
    openedFrom.delete(source.id);
    if (!steps || r.isError) return r;
    if (child) return thenActions(source.id, child, transaction, r, steps, whole, call);
    // No new session was found to run them in: said, never dropped without a word.
    return { ...r, content: [...r.content, { type: "text", text: "The actions did not run: the new session was not found. Run them with its id from sap_sessions." }] };
  }

  /** What the batch runner (batch-runner.ts) reads and calls of this server. */
  const batch: BatchContext = { policy, views, recorder, queue, attach, part, judge, failedOn, current, laneOf, withTurn, withLogon, tell, runWithHistory, actAsJudged, reportRows, leave, settled, unsettledText, said, refusedBefore, codeLine, data, asWritten, youWrote, actShown, fingerprint, timings: timingsOn, now: clock };
  const batchRefusal = (ref: string | undefined, input: unknown) => batchRefusalIn(batch, ref, input);
  const runBatch = (ref: string | undefined, input: unknown, whole = false, call?: CallContext, first = 1) => runBatchIn(batch, ref, input, whole, call, first);

  server.registerTool(
    "sap_act",
    {
      title: "Act on the SAP screen",
      description: `Use to enter values, press buttons or keys, or open a transaction or app. Returns the resulting screen or what changed: act on the answer; do not call sap_look. ${policy.write === "off" ? "Actions that may write are refused." : policy.writeSystems?.length ? `Actions that may write run only on ${policy.writeSystems.join(", ")}.` : "Actions that may write run."}`,
      // Loose: "action":{...}, the older shape of one action, still works (clients and recordings that send it), and so do "timing" and other keys an action passes on.
      inputSchema: z
        .object({
          ...actionFields,
          do: actionFields.do.optional(),
          actions: z.array(stepSchema).optional().describe(`Up to ${MAX_BATCH} ordered steps. Put each action’s fields inside its step, e.g. [{"do":"set","id":"<field>","value":"0042"},{"do":"key","key":"Enter"}]. Stops on failure, refusal, an unexpected screen, popup or SAP status, or after a write. A step {"do":"look","id":...,"rows":...} reads as sap_look.`),
          newSession: z.string().regex(/^(?:\/[a-z0-9_]+\/)?[a-z0-9_.]+$/i).optional().describe("Transaction to open in a second session of the same SAP GUI or Web GUI logon, e.g. VA03. With actions, they run in the new session."),
          session,
          full: z.boolean().optional().describe("The full screen. A diff: ~ changed, + added, - removed, = unchanged."),
        })
        .passthrough(),
      ...(structured ? { outputSchema: actOutput } : {}),
      // A closed SAP system, not the open web: openWorldHint is false on every tool.
      annotations: { readOnlyHint: false, destructiveHint: mayDestroy(policy), openWorldHint: false },
      // Claude Code loads MCP tools on demand; the two every task needs are there from the start.
      _meta: ALWAYS_LOAD,
    },
    (input, extra) =>
      watched(() => answer(async () => {
        const { actions, action, session: raw, full } = input as { actions?: unknown; action?: unknown; session?: string; full?: boolean };
        // When the call came: several readTables start none that would take it past their time budget (read-table.ts).
        const since = clock();
        if (input.newSession !== undefined) {
          // A readTable beside it, at the top level or alone in "actions": read in the new session (read-table.ts).
          const top = Object.fromEntries(Object.entries(input).filter(([k, v]) => !["newSession", "session", "full", "actions"].includes(k) && v !== undefined));
          const rt = isReadTable(top) && actions === undefined ? { reads: [top] } : readTableCall(top, actions);
          if (rt && "refuse" in rt) return fail(rt.refuse);
          if (rt) {
            const list = tablesOf(rt.reads);
            if (typeof list === "string") return fail(list);
            return openRequestedSession(raw, input.newSession.toUpperCase(), { tables: list, since }, full === true, extra);
          }
          const others = Object.keys(input).filter((k) => !["newSession", "session", "full", "actions"].includes(k) && (input as Record<string, unknown>)[k] !== undefined);
          if (others.length || (actions !== undefined && !Array.isArray(actions)))
            return fail(`${others.length ? others.map((k) => `"${k}"`).join(", ") : '"actions"'} beside newSession: put the actions in "actions", e.g. {"newSession":"${input.newSession}","actions":[{"do":"set","id":"<field>","value":"..."},{"do":"key","key":"Enter"}]}; they run in the new session. Nothing ran.`);
          // A plain look adds nothing: the answer shows the new session's screen.
          const steps = Array.isArray(actions) ? actions.filter((x) => !(x && typeof x === "object" && Object.keys(x).every((k) => k === "do") && (x as { do?: unknown }).do === "look")) : [];
          // The batch's refusals come before the session opens: refused, nothing ran and no session was opened.
          const no = steps.length ? await batchRefusal(raw, steps) : undefined;
          if (no) return fail(`${no.replace(/\nNothing ran\.$/, "")}\nNothing ran: no session was opened.`);
          return openRequestedSession(raw, input.newSession.toUpperCase(), steps.length ? steps : undefined, full === true, extra);
        }
        return act(raw, input, actions, action, full, extra, since);
      })).then(settingNotice),
  );

  /**
   * "app" sent to sap_act: "open" when open opens it in the session (a launchpad intent in a Fiori tab, a Web Dynpro
   * app in a Web Dynpro tab), "here" when it is the app on screen already, undefined when it names no app open opens
   * there (a surface's name). A transaction code in SAP GUI or Web GUI is "okcode" (okcode /n opens it), or
   * "okcode here" when it is the transaction on screen; anything else there "no transaction". In a Fiori tab a
   * transaction code in capitals is "open alone": opened only when sent alone or with "do":"open", as in SAP GUI.
   * Read in the session's turn, from fresh facts.
   */
  async function appIn(ref: string | undefined, app: string, seen: { surface?: string; transaction?: string } = {}): Promise<"open" | "open alone" | "here" | "okcode" | "okcode here" | "no transaction" | undefined> {
    const name = app.trim();
    if (!name) return undefined;
    try {
      const lane = await laneOf(ref);
      const info = await queue.run(lane, "read the session", async () => (await attach(lane)).info);
      seen.surface = info.surface;
      if (info.transaction !== undefined) seen.transaction = info.transaction;
      // A Web Dynpro app's address: opened in a launchpad tab (Shell-startWDA) or a Web Dynpro tab; one that cannot be is refused by open.
      const wda = (info.surface === "fiori" || info.surface === "webdynpro") && wdaOfAddress(name);
      if (wda) return "app" in wda && wda.app === (info.surface === "fiori" ? info.wda : info.transaction)?.toUpperCase() ? "here" : "open";
      if (info.surface === "fiori") {
        const intent = intentOf(name);
        // A transaction code (field test 2026-12-13: {"app":"MMBE"}): open finds the tile or Shell-startGUI that starts
        // it; the transaction the launchpad's Web GUI runs already is the app on screen.
        if (!intent) {
          // A Web Dynpro application's name too ("/SCMTMS/FRE_ORDER"): the one the launchpad runs already is on screen.
          const code = writtenTransactionOf(name) ?? writtenWdaNameOf(name);
          return code ? (sameTransaction(code, info.gui) || code.toUpperCase() === info.wda?.toUpperCase() ? "here" : "open alone") : undefined;
        }
        // The session names the app by its bare intent, whatever page of it shows ("#Customer-manage&/C_Customer(1)").
        return intent.slice(1) === info.transaction ? "here" : "open";
      }
      if (info.surface === "webdynpro" && WDA_NAME.test(name)) return name.toUpperCase() === info.transaction?.toUpperCase() ? "here" : "open";
      if (info.surface === "sapgui" || info.surface === "webgui") {
        const code = transactionOf(name);
        // As the guard reads the screen: "VA02 (start)" is VA02, and SMEN is the Easy Access that reports SESSION_MANAGER.
        if (code) return sameTransaction(code, info.transaction) ? "okcode here" : "okcode";
        // Web GUI: a Web Dynpro application's name or address, opened in a new tab (SAP-139).
        if (info.surface === "webgui" && opensWdaInWebgui({ do: "open", app: name })) return "open alone";
        return "no transaction";
      }
    } catch {
      /* the action that follows says what is wrong with the session */
    }
    return undefined;
  }

  /**
   * A batch step {"do":"open","app":"CS03"} in SAP GUI or Web GUI: the okcode that opens the transaction (its "expect"
   * and "show" kept), before the batch is judged, so the guard judges the okcode that runs. Any other step as sent.
   */
  async function opensAsOkcode(ref: string | undefined, actions: unknown): Promise<unknown> {
    const opens = (step: unknown): step is Record<string, unknown> =>
      !!step && typeof step === "object" && !Array.isArray(step) && (step as Record<string, unknown>).do === "open" && typeof (step as Record<string, unknown>).app === "string" &&
      Object.keys(step).every((k) => ["do", "app", "expect", "show"].includes(k)) && transactionOf(oneSlashName(String((step as Record<string, unknown>).app))) !== undefined;
    if (!Array.isArray(actions) || !actions.some(opens)) return actions;
    let surface: string | undefined;
    try {
      const lane = await laneOf(ref);
      surface = (await queue.run(lane, "read the session", async () => (await attach(lane)).info)).surface;
    } catch {
      return actions; // the batch says what is wrong with the session
    }
    if (surface !== "sapgui" && surface !== "webgui") return actions;
    return actions.map((step) => {
      if (!opens(step)) return step;
      const { app, do: _d, ...keep } = step;
      return { do: "okcode", value: `/n${transactionOf(oneSlashName(String(app)))}`, ...keep };
    });
  }

  /** sap_act, once the session reference is settled. */
  async function act(ref: string | undefined, input: Record<string, unknown>, actions: unknown, action: unknown, full: boolean | undefined, call?: CallContext, since = clock()): Promise<CallToolResult> {
    // The action's fields at the top level, as the schema lists them; anything but the call's own keys goes with them.
    let flat = Object.fromEntries(Object.entries(input).filter(([k, v]) => !CALL_KEYS.has(k) && v !== undefined));
    // A readTable in "actions" (0.9.0 final check: 34 calls refused): alone, it runs as one sent at the top level, with
    // what the top level adds; several run one after another; one among other steps says the exact calls (read-table.ts).
    const rt = action === undefined ? readTableCall(flat, actions) : undefined;
    if (rt && "refuse" in rt) return fail(rt.refuse);
    if (rt && rt.reads.length > 1) {
      const list = tablesOf(rt.reads);
      if (typeof list === "string") return fail(list);
      return withAnyData(await serial(ref, "readTable", (at) => runReadTables(batch, at, list, since)));
    }
    if (rt) {
      flat = rt.reads[0] as Record<string, unknown>;
      actions = undefined;
    }
    // "/S_EPM_FPM_PO": the application's name, as open reads it (SAP-160).
    if (typeof flat.app === "string") flat.app = oneSlashName(flat.app);
    // "app" with no "do", with a look, or beside "actions": open it first (bench 2026-12-06: {app, actions:[look]} answered
    // the Home page, and {app} alone a list of verbs). Only where open opens it: a launchpad intent in a Fiori tab, a
    // Web Dynpro app in a Web Dynpro tab. Elsewhere "app" echoes the screen ("SMEN" in Web GUI) and the rule below drops
    // it. The app on screen is not opened again: an echo inside it would leave its object or draft page.
    // The session as appIn read it: its surface, and the transaction before an okcode that opens "app" (wdaAfterOkcode).
    const seen: { surface?: string; transaction?: string } = {};
    let where = typeof flat.app === "string" && action === undefined && (flat.do === undefined || flat.do === "open" || isLook({ do: flat.do }) || actions === undefined) ? await appIn(ref, flat.app, seen) : undefined;
    // An "app" that nothing below opens is said in the answer (field test 2026-12-12, F15: {app, look} ran the look alone).
    const sentApp = typeof flat.app === "string" && flat.app.trim() ? flat.app.trim() : undefined;
    const onScreen = where === "here" || where === "okcode here";
    // On an SAP GUI screen an "app" beside other fields is an echo, dropped without a word: open there is an okcode that
    // leaves the transaction the agent is in (a parallel {"app":"SMEN","actions":[]} while in MIGO), or nothing at all.
    const gui = where === "okcode" || where === "okcode here" || where === "no transaction";
    let opensApp = false;
    /** The number of the first entry of "actions" in the answer: 0 when a top-level "okcode" was put before the agent's list. */
    let first = 1;
    // A name that may be a Web Dynpro application's too, opened as a transaction first (wdaAfterOkcode).
    let orWda: string | undefined;
    if (where === "open alone") {
      // A transaction code in a Fiori tab: opened alone or with "do":"open". Beside "actions" or a look it is an echo,
      // dropped as in SAP GUI: it must not leave the Web GUI transaction the agent moved on to and filled in.
      where = actions === undefined && (flat.do === undefined || flat.do === "open") ? "open" : undefined;
    }
    if (where === "no transaction") {
      // "app" alone that names no transaction on an SAP GUI screen (field test 2026-12-13: a task's id): said so, with
      // what opens one. Beside anything else it is an echo, dropped as before.
      const { app, show: _show, ...rest } = flat;
      if (actions === undefined && !Object.keys(rest).length) return fail(`"${String(app).slice(0, 60)}" is no transaction code: a transaction opens with {"do":"okcode","value":"/nVA03"}. Nothing ran.`);
      where = undefined;
    }
    if (where === "okcode" || where === "okcode here") {
      // A transaction code in SAP GUI or Web GUI (field test 2026-12-12: {"app":"CS03"} in 8 runs). Alone or with
      // "do":"open": the okcode that opens it, judged and run as if the agent had sent it; alone and on screen already:
      // the screen. Beside "actions", a look or any other field it stays an echo, dropped as before: a parallel
      // {"app":"SMEN","actions":[]} sent while the session was in MIGO must not leave MIGO.
      // "show" asks for the screen the answer shows anyway.
      const { app, do: d, ...all } = flat;
      const { show: _show, ...rest } = all;
      const code = transactionOf(String(app));
      const extra = Object.keys(rest);
      if (actions === undefined && (d === undefined || d === "open")) {
        if (!extra.length) {
          flat = code && (d === "open" || where === "okcode") ? { do: "okcode", value: `/n${code}` } : {};
          opensApp = true;
          if ("value" in flat) orWda = writtenWdaNameOf(String(app));
        }
        // Web GUI: a Web Dynpro application's name with its configuration is that application's, opened as sent.
        else if (seen.surface === "webgui" && extra.length === 1 && extra[0] === "config" && writtenWdaNameOf(String(app))) {
          flat = { do: "open", app, config: rest.config };
          opensApp = true;
        } else if (extra.every((k) => k === "expect" || k === "unseen"))
          return fail(`${extra.map((k) => `"${k}"`).join(" and ")} with "app" goes inside the okcode that opens ${code}: {"do":"okcode","value":"/n${code}",${extra.map((k) => `"${k}":...`).join(",")}}. Nothing ran.`);
        else return fail(`"app" opens nothing on an SAP GUI screen: open ${code} with {"do":"okcode","value":"/n${code}"} first, then send the other fields as their own action. Nothing ran.`);
      } else if (actions === undefined && isLook({ do: d })) flat = { do: d, ...all };
      where = undefined;
    }
    // A "key" with no "do" is open's: {app, key} opens that object, in the app on screen too (a second object of it).
    const opensKey = (flat.do === undefined || flat.do === "open") && flat.key !== undefined;
    if (where === "here" && flat.do !== "open" && !opensKey) {
      // Already in it: the call runs as if "app" were not sent ({app} alone: the screen). An open the agent sent still runs.
      const { app: _app, ...rest } = flat;
      flat = rest;
    } else if (where) {
      opensApp = true;
      const { app, do: d, ...rest } = flat;
      // The key goes with the open, not with the steps after it.
      const open: Record<string, unknown> = { do: "open", app };
      if (opensKey) {
        open.key = rest.key;
        delete rest.key;
      }
      if (actions !== undefined) {
        // Open, then the steps: an open plus filters in one call. A first step that opens the same app is not doubled.
        const first = Array.isArray(actions) ? (actions[0] as Record<string, unknown> | undefined) : undefined;
        if (Array.isArray(actions) && !(first?.do === "open" && first.app === app)) actions = [open, ...actions];
        flat = d === "open" ? rest : { ...rest, ...(d !== undefined ? { do: d } : {}) };
      } else if (d === undefined || d === "open") flat = { ...rest, ...open };
      else {
        // A look (its read after the open) or any other action, run in the app it names.
        const read = isLook({ do: d }) ? readArgsOf({ do: d, ...rest }) : undefined;
        actions = isLook({ do: d }) ? (read ? [open, { do: "look", ...read }] : [open]) : [open, { ...rest, do: d }];
        flat = {};
      }
    }
    if (actions !== undefined && action === undefined) {
      // Beside "actions", keys that say nothing of an action of their own are taken as meant (live, Haiku, 2026-11-25,
      // a fifth of batches on both surfaces): "expect" goes to the last action, "do":"look" and "show" (field test
      // 2026-12-12, 10 calls in 7 runs) ask for the screen the answer shows anyway, "app" names nothing. Any other
      // action field ("unseen" too: it lets a write run) is still refused.
      const { expect: e, show: _show, app: _app, do: d, ...rest } = flat;
      if (d === undefined || isLook({ do: d })) {
        // M5 (2026-12-22): "timeout" beside "actions" is the wait of every step that names none; "okcode" beside them
        // ({"okcode":"/nMM02","actions":[set, Enter]}) is the okcode run first, as step 0, judged as any step: the
        // answer numbers the agent's steps as its list does (review of #321).
        const { timeout, okcode, ...others } = rest;
        flat = others;
        if (Array.isArray(actions) && typeof timeout === "number") actions = actions.map((x) => (x && typeof x === "object" && !Array.isArray(x) && !isLook(x) && (x as Record<string, unknown>).timeout === undefined ? { ...x, timeout } : x));
        else if (timeout !== undefined) flat.timeout = timeout;
        if (Array.isArray(actions) && typeof okcode === "string" && okcode.trim()) {
          actions = [{ do: "okcode", value: okcode }, ...actions];
          first = 0;
        } else if (okcode !== undefined) flat.okcode = okcode;
        // {"do":"look","id":...} beside "actions": a read after them (only its read fields; anything else is still refused).
        const read = d !== undefined && Object.keys(flat).every((k) => ["id", "rows", "cols"].includes(k)) ? readArgsOf(flat) : undefined;
        if (read && Array.isArray(actions)) {
          actions = [...(actions as unknown[]), { do: "look", ...read }];
          flat = {};
        }
        const last = Array.isArray(actions) ? actions.at(-1) : undefined;
        if (e !== undefined && last && typeof last === "object" && !Array.isArray(last) && (last as Record<string, unknown>).expect === undefined)
          actions = [...(actions as unknown[]).slice(0, -1), { ...(last as Record<string, unknown>), expect: e }];
      } else if (Array.isArray(actions) && !actions.length) {
        // One action beside an empty "actions" (field test M5: 5 calls): that action.
        actions = undefined;
      } else if (Array.isArray(actions) && sameAction(flat, actions[0])) {
        // A copy of the first step at the top level (M5: 7 calls): the batch, which runs it once.
        flat = {};
      }
    }
    const dropped = sentApp !== undefined && !opensApp && !onScreen && !gui && (flat.do !== "open" || flat.app !== sentApp);
    const said = (r: CallToolResult): CallToolResult => (dropped ? noteFirst(r, `NOTE "app" ${JSON.stringify(sentApp.slice(0, 80))} was not opened here: to open it, send {"do":"open","app":${JSON.stringify(sentApp.slice(0, 80))}} alone.`) : r);
    const one = Object.keys(flat).length > 0;
    if (actions !== undefined && one && !("do" in flat)) return fail(`${Object.keys(flat).map((k) => `"${k}"`).join(", ")} next to "actions" belongs inside an action of "actions" (each step has its own, e.g. [{"do":"key","key":0,"expect":{"popup":true}}]). Nothing ran.`);
    if (actions !== undefined && (one || action !== undefined)) return fail('Send one action ("do" and its fields) or "actions", not both.');
    if (one && action !== undefined) return fail('Send the action\'s fields ("do", "id", ...) at the top level, not also inside "action".');
    if (actions !== undefined) {
      actions = await opensAsOkcode(ref, actions);
      return said(withAnyData(await runBatch(ref, actions, full === true, call, first), Array.isArray(actions) ? actions.slice(1 - first) : actions));
    }
    // {"do":"look"}: not an action; the screen. With "id", "rows", "cols" or "full": what sap_look with them answers.
    if (isLook(one ? flat : action)) {
      // "full" is a key of the call, not of the action: with a look it asks for the full view.
      const read = readArgsOf(one ? { ...flat, ...(full === true ? { full } : {}) } : action);
      if (read) return said(withAnyData(await serial(ref, "sap_look", (at) => look(at, read.full, undefined, read.id, read.rows, read.cols, read.query))));
      return said(withAnyData(await current(ref, "look is not an action: this is the screen.")));
    }
    // Nothing at all (sent beside another sap_act in the same turn, live 2026-11-25): the screen, as for "actions": [].
    if (!one && action === undefined) return said(withAnyData(await current(ref, "No action sent: this is the screen.")));
    let single = one ? flat : action;
    if (single && typeof single === "object" && !Array.isArray(single)) {
      // "show" on one action asks for the screen its answer shows anyway (M5: 9 calls): dropped. "expect" on one action
      // runs it as the one-step batch [{...action, expect}], the call the refusal gave, judged as that batch. "unseen"
      // stays refused (run): it lets a write run on a screen the agent has not seen.
      const { show: _show, ...rest } = single as Record<string, unknown>;
      single = rest;
      if ("expect" in rest && !("unseen" in rest)) return said(withAnyData(await runBatch(ref, [rest], full === true, call), [rest]));
    }
    // {"do":"readTable",...}: SE16N's steps, each judged by the guard, and the rows read (src/mcp/read-table.ts).
    if (isReadTable(single)) {
      let args: ReadTable;
      try {
        args = readTableArgs(single as Record<string, unknown>);
      } catch (e) {
        return said(fail(`${messageOf(e)} Nothing ran.`));
      }
      return said(withAnyData(await serial(ref, "readTable", (at) => runReadTable(batch, at, args, [], since))));
    }
    const r = await run(ref, single, full === true, undefined, agentOf(call));
    return said(withAnyData(orWda ? await wdaAfterOkcode(ref, orWda, seen.transaction, r) : r));
  }

  /**
   * After okcode /n<name> for an "app" that may be a Web Dynpro application's name too ("/SCMTMS/FRE_ORDER", SAP-139):
   * when SAP answered that no such transaction exists (an E status naming it, the Web GUI session still in the
   * transaction `before`, no popup), the application of that name, opened by its address as an open of its own
   * (judged, in a new tab). An okcode that failed, was refused or not run, or that started anything: its answer as
   * it is, with how to open the application when nothing started.
   */
  async function wdaAfterOkcode(ref: string | undefined, name: string, before: string | undefined, r: CallToolResult): Promise<CallToolResult> {
    if (r.isError) return r;
    let said: { stayed: boolean; status?: string } | undefined;
    try {
      const lane = await laneOf(ref);
      said = await queue.run(lane, "read the session", async () => {
        const { driver, info } = await attach(lane);
        if (info.surface !== "webgui" || sameTransaction(name, info.transaction)) return undefined;
        const stayed = before === undefined ? false : before.toUpperCase() === (info.transaction ?? "").toUpperCase() || sameTransaction(before, info.transaction);
        if (!stayed) return { stayed };
        const view = await driver.look({ compact: true });
        const e = /^(?:wnd\[0\]\/)?sbar {2}status {2}E: (.*)$/m.exec(view)?.[1];
        const none = !popupPart(view) && e !== undefined && e.toUpperCase().includes(name.toUpperCase()) && NO_SUCH_TRANSACTION.test(e);
        return { stayed, ...(none ? { status: e } : {}) };
      });
    } catch {
      return r;
    }
    const address = wdaPath(name);
    if (!said?.stayed) return r;
    if (said.status === undefined) return noteFirst(r, `NOTE if ${name} is a Web Dynpro application: {"do":"open","app":"${address}"} opens it in a new tab.`);
    const opened = await run(ref, { do: "open", app: address });
    const sap = `okcode /n${name}: SAP answered "${said.status.slice(0, 120)}"`;
    return noteFirst(opened, opened.isError ? `${sap}; opening ${name} as a Web Dynpro application did not work:` : `${sap}; ${name} is opened as a Web Dynpro application.`);
  }
}
