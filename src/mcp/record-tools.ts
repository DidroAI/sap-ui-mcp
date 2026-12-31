/**
 * The two MCP tools of record and replay:
 *
 *   sap_record   start, stop, assert, capture, variable, note, undo, status, code, list, export
 *   sap_replay   run a recorded test again on the active session, with no model
 *
 * Recordings and exports are read and written in one directory
 * (SAP_RECORD_DIR, default ./sap-tests) and named, never addressed by path:
 * an agent cannot make the server read or write elsewhere, and a link in
 * that directory is never read or written through (core/files.ts).
 */
import { lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { mayDestroy, type Policy, writesOn } from "../core/guard.js";
import { asSource } from "../core/mask.js";
import type { Registry } from "../core/registry.js";
import type { SessionInfo } from "../core/types.js";
import { ledgerOf } from "../act/ledger.js";
import { codeOf, draftTest } from "../screen/code.js";
import { codeToolsOn, tidyAnswer } from "./code-tools.js";
import { exportSapTs, exportTest, TARGET_NAMES, TARGETS } from "../record/export/index.js";
import { atomicWrite, exists, writeNew } from "../core/files.js";
import { FILE_SUFFIX, inputsOf, type Step, slug } from "../screen/format.js";
import type { Recorder } from "../record/recorder.js";
import { selectedHistory, type History } from "../record/history.js";
import { notPreparedHere, readReceipt, receiptWriter } from "../record/receipts.js";
import { repairSchema } from "../record/repair.js";
import { type SentStep, sentOf, type StepResult, realVariablesOf, replay, resultText } from "../record/replay.js";
import { recordOutput, replayData, replayOutput, withData } from "./structured.js";

const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });
/** Code, which the masker masks as code (core/mask.ts maskCode). */
const code = (t: string): CallToolResult => ({ content: [asSource({ type: "text" as const, text: t })] });
const fail = (t: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: t }] });
async function answer(f: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await f();
  } catch (e) {
    return fail((e as Error).message);
  }
}

const OPS = ["start", "watch", "stop", "status", "assert", "capture", "variable", "note", "undo", "history", "code", "list", "export", "help"] as const;
const SHOWN_MAX = 6000;

/** The answer to {"op":"help"}: every op with an example. The description keeps the order of a recording only. */
export function recordHelp(): string {
  return `sap_record ops, each with an example:
  {"op":"history","session":"<id>"}  recent actions and their observed outcomes, oldest first. Review the entries to identify the successful path.
  {"op":"start","name":"VA03 display order"}  from now on each sap_act that works is a step; begin with an okcode such as /nVA03. Also "description"; "replace":true records over a recording of the same name
  {"op":"watch","name":"VA03 by hand"}  records what the user does by hand in the Web GUI, Fiori or SAP GUI session, until stop (SAP GUI: its steps are read at stop): use it when the user wants to show a flow
  {"op":"assert","check":"status","contains":"saved"}  checks the screen after the last step. check: status, field (with "id"), title, transaction, text (anywhere on the screen); with "equals", "contains" or "matches" (a regular expression), or none of them: the value it has now
  {"op":"assert","check":"editable","id":"ctxtVBAK-VBELN","equals":"false"}  visible, editable, checked: "true" or "false"; statusType: S, I, W, E or A
  {"op":"assert","check":"cell","id":"<grid>","row":{"VBELN":"4711"},"col":"NETWR"}  a cell, its row by its cells ("row": 3, its number now: the recorder keeps its cells)
  {"op":"assert","accept":"all"}  after stop: adds the checks stop proposed for a person recording ("1,3": those only); "name": another recording
  {"op":"variable","name":"order","value":"19097"}  a value that changes between runs: written \${order} wherever it was typed or expected; "description" says what it is
  {"op":"capture","name":"order","from":"status","pattern":"Order (\\\\d+)"}  a value SAP produced at the last step (a document number), for the steps after it. from: status, field (with "id"), title; the pattern's first group is the value
  {"op":"note","text":"Open the order"}  what the last step is for
  {"op":"undo"}  drops the last step (SAP itself is not undone)
  {"op":"status"}  the recording so far
  {"op":"code"}  the steps so far as a *.sap.ts test; with no recording on, a draft of what this server ran on the session
  {"op":"code","session":"<id>","lastSteps":3}  draft just those recent actions; the source comment identifies the reviewed actions
  {"op":"code","tidy":true,"name":"..."}  the recording tidied: detours, corrections and error round trips dropped, checks from what SAP showed; with the removal log and a TODO list
  {"op":"stop"}  ends the recording and writes <name>${FILE_SUFFIX} in the recordings directory
  {"op":"list"}  the recordings in that directory
  {"op":"export","name":"VA03 display order","to":"calm"}  to: ${TARGET_NAMES.map((t) => `${t} (${TARGETS[t].what})`).join("; ")}
Pass "session" for start, assert, capture, or code from session history. A check or capture that does not hold on the screen now is refused. Typed values are written to the file as typed, except in password fields and fields whose name looks secret: those become a variable with no value (\${password}) that a replay asks for.`;
}

/**
 * How to go on after a replay failed at step `n`: resume, or repair that one
 * step. Said in the failure, not in the tool's description, where every
 * conversation would pay for it.
 */
export function goOnText(n: number): string {
  return `To go on from step ${n}: fix the screen yourself with sap_act, then sap_replay with "from":${n} (the run's variables are kept). Or let the replay fix that one step: "from":${n},"repair":{"why":"what changed","actions":[...],"place":"before|instead|after"} (at most 4 actions as sap_act takes them; after: the recorded action already ran), or "repair":{"why":"...","capture":{"var":"order","from":"status","pattern":"Order (\\\\d+)"}} for a number SAP makes anew. A repair may not write what the step does not, leave the transaction, or type a value neither recorded nor on the screen; the recorded checks still judge the step. The answer proposes a changed test; nothing is saved. Do not replay to retry a failed write: check in SAP first whether the document was created.`;
}

/**
 * What a failed replay's answer offers after it: to resume or repair (goOnText) only where that cannot send a write again
 * or get around the guard. A step that may have written is verified, never sent again; one that led where it was
 * recorded to and failed its checks (a new number) is judged again with a capture, as a verify would only repeat the same
 * checks; a refusal of the guard is not worked around; a step this version cannot replay is done by hand, and the run
 * goes on after it. `wrote`: the earlier steps of the run that may have written, which a run from the start sends again.
 */
export function nextText(failed: StepResult, recorded?: Step, wrote: number[] = []): string {
  const n = failed.n;
  const earlier = wrote.length ? ` Step ${wrote.join(", ")} may have written: never replay from the start before you have checked in SAP, it could save twice.` : "";
  if (failed.mayHaveWritten && failed.phase === "check") {
    // A capture repair is for the write the step recorded (repair.ts repairRefusal), and sends nothing again.
    const capture = recorded?.risk === "commit" ? ` For a number SAP made anew: sap_replay {"from":${n},"repair":{"why":"...","capture":{"var":"order","from":"status","pattern":"Order (\\\\d+)"}}} reads it on this screen, sends nothing again, and the steps after it use it. Else check` : " Check";
    return `Step ${n} may have written: it led where it was recorded to, and its checks failed. Do not send it again.${capture} in SAP whether it saved, and change the test.${earlier}`;
  }
  if (failed.mayHaveWritten)
    return `Step ${n} may have written: check in SAP whether it saved. If it did, put the session on the screen step ${n} led to and call sap_replay {"from":${n},"verify":true}; never "from":${n} alone. If it did not, do that step by hand first (sap_act), then the same.${earlier}`;
  if (failed.phase === "refused") return `The guard refused step ${n}: change the test or leave that step to the person.${earlier}`;
  if (recorded?.unmapped && !recorded.action) return `To go on: sap_replay with "from":${n + 1} once that part is done by hand.${earlier}`;
  return `${goOnText(n)}${earlier}`;
}

const actionsOf = (steps: Step[]): string[] => steps.map((s) => JSON.stringify(s.action ?? null));

/**
 * The steps an earlier run sent, by their numbers in the recording as it is now. Checks and notes can change freely. After
 * an edit of the actions, the steps before and after the changed part are found again; a step in the changed part is
 * taken as its last one, so a resume never sends it again. One that was deleted is gone.
 */
export function sentNow(sent: SentStep[], ran: string[], now: string[]): SentStep[] {
  const most = Math.min(ran.length, now.length);
  let head = 0;
  while (head < most && ran[head] === now[head]) head++;
  let tail = 0;
  while (tail < most && ran[ran.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  const out = new Map<number, SentStep>();
  for (const s of sent) {
    // Repeated steps can be in both parts: the later place counts.
    const places = [...(s.n <= head ? [s.n] : []), ...(s.n > ran.length - tail ? [s.n + now.length - ran.length] : [])];
    if (!places.length && now.length - tail > head) places.push(now.length - tail);
    const n = Math.max(0, ...places);
    if (n) out.set(n, { ...s, n });
  }
  return [...out.values()].sort((x, y) => x.n - y.n);
}

/** A change a repair proposed: what its test does, and for each of its steps the step of the recording it stands for. */
interface Proposed {
  /** The repaired step. */
  n: number;
  /** The recording it was proposed for. */
  of: string[];
  actions: string[];
  origin: number[];
}

/** What a run on a session leaves for a resume in the same server. */
export interface Kept {
  actions: string[];
  sent: SentStep[];
  proposed: Proposed[];
}

/** How many steps apart two recordings are, the unchanged start and end left out. */
function apart(a: string[], b: string[]): number {
  const [most, longest] = [Math.min(a.length, b.length), Math.max(a.length, b.length)];
  let same = 0;
  while (same < most && a[same] === b[same]) same++;
  for (let end = 0; same < most && a[a.length - 1 - end] === b[b.length - 1 - end]; end++) same++;
  return longest - same;
}

/**
 * The steps sent before, in the recording as it is now, also when a change a repair proposed was written into it: the
 * repair's own actions ran too, so all of them count as sent. Written in whole or nearly so, the recording is compared
 * with the proposed test; written in part, the repair's actions are known by standing right behind the step.
 */
export function sentSince(before: Kept, now: string[]): SentStep[] {
  const found = new Map<number, SentStep>();
  const add = (steps: SentStep[]) => steps.forEach((s) => void ((!found.has(s.n) || s.waits === undefined) && found.set(s.n, s)));
  const own = apart(before.actions, now);
  const same = JSON.stringify(before.actions);
  const near = before.proposed.filter((p) => JSON.stringify(p.of) === same && apart(p.actions, now) <= own && own > 0);
  const nearest = Math.min(own, ...near.map((p) => apart(p.actions, now)));
  if (nearest === own) add(sentNow(before.sent, before.actions, now));
  for (const p of near.filter((x) => apart(x.actions, now) === nearest))
    add(sentNow(before.sent.map((s) => ({ ...s, n: p.origin.lastIndexOf(s.n) + 1 })).filter((s) => s.n > 0), p.actions, now));
  if (now.length > before.actions.length)
    for (const p of before.proposed) {
      const step = before.sent.find((s) => s.n === p.n);
      const at = step && sentNow([step], before.actions, now)[0];
      if (!step || !at) continue;
      const ran = new Set(p.actions.filter((_, i) => p.origin[i] === p.n));
      let last = at.n;
      while (last < now.length && last - at.n < now.length - before.actions.length && ran.has(now[last] as string)) last++;
      if (last > at.n) add([{ ...step, n: last }]);
    }
  return [...found.values()].sort((x, y) => x.n - y.n);
}

/** Runs a call in the session's turn (server.ts): one call at a time per session. */
/** Runs `f` in the session's turn (server-state.ts `serial`). `reads`: the call only reads the session. */
export type Serial = (ref: string | undefined, label: string, f: (at: string | undefined, holdUntil?: (operation: Promise<unknown>) => void) => Promise<CallToolResult>, options?: { reads?: boolean }) => Promise<CallToolResult>;
const direct: Serial = (ref, _label, f) => f(ref);
/** These ops only read the session. */
const READS = { reads: true };

/** The record tools, listed only on request: 0 calls in 176 bench runs, ~1.75k tokens on every model call. */
export const RECORD_TOOLS = ["sap_history", "sap_record", "sap_replay"] as const;

/**
 * Are sap_record, sap_replay and sap_history listed? SAP_RECORD_TOOLS=on, or SAP_CODE_TOOLS=on (saving a workflow
 * starts from sap_history). Off by default: the CLI and the extension's Start recording button record without them.
 */
export const recordToolsOn = (env: Record<string, string | undefined> = process.env): boolean => (env.SAP_RECORD_TOOLS ?? "off").trim().toLowerCase() === "on" || codeToolsOn(env);

/**
 * `state`: the state folder where sap_replay writes each recording's receipt (receipts.ts); none: no receipts.
 * `listed`: register the tools; the controls (the CLI's and the panel's watch and stop) work either way.
 */
export function registerRecordTools(server: McpServer, registry: Registry, policy: Policy, recorder: Recorder, serial: Serial = direct, history: History = async () => [], structured = false, acting: (session: string) => boolean = () => false, state?: string, listed = true, agentOf: (extra: { _meta?: Record<string, unknown> | undefined }) => string | undefined = () => undefined): RecordControls {
  const receipt = receiptWriter(state, policy.write);
  /**
   * Each recording's last replay on each session in this server: the variables it ended with, for a resume ("from")
   * without "variables". By session, system and client: a resume never goes on with another session's values, its
   * secrets least of all. `sent`: the steps it and the resumed runs since sent that may have written: a resume does not
   * send them again. `actions`: what the recording's steps did then, to find those steps in it once it was edited. `proposed`: the changes its
   * repairs proposed, which a person may have written into it.
   */
  const kept = new Map<string, Kept & { variables: Record<string, string> }>();
  const keptKey = (info: SessionInfo, path: string) => JSON.stringify([info.id, info.system ?? "", info.client ?? "", path]);
  /** What sap_record answers as data, after any op: whether a recording is on, its name and steps (structured.ts). */
  const recordData = () => (structured ? { recording: recorder.recording, ...(recorder.current ? { name: recorder.current.name, steps: recorder.current.steps.length } : {}) } : undefined);
  /** The name of the last recording stopped in this server, for export and replay without a name. */
  let last: string | undefined;
  const session = z.string().optional().describe("session from sap_sessions; default: the active one");

  /** A name no recording has yet: the time to the second, then a counter (the panel's Start sends no name). */
  async function freeName(): Promise<string> {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    for (let n = 1; ; n++) {
      const name = n === 1 ? `person ${stamp}` : `person ${stamp} ${n}`;
      if (n >= 100 || !(await lstat(recorder.pathOf(name)).then(() => true, () => false))) return name;
    }
  }

  /** A person recording on a session: sap_record watch, and the extension's Start button (mcp/record-panel.ts). */
  function watch(ref: string | undefined, name: string | undefined, description?: string, replace = false): Promise<CallToolResult> {
    return serial(ref, "sap_record watch", async (at) => {
      const { driver, info } = await registry.session(at);
      const named = name ?? (await freeName());
      return text(await recorder.watch(driver, info, named, { busy: () => acting(info.id), description, replace }));
    }, READS);
  }

  async function stop(): Promise<CallToolResult> {
    const r = await recorder.stop();
    last = r.test.name;
    return text(r.text);
  }

  async function readHistory(ref?: string, count?: number, includeSdk = false) {
    const id = (await registry.target(ref)).id;
    const recent = await history(id);
    if (!recent.length) return text("No recent actions on this session.");
    const lastSteps = count ?? recent.length;
    const { entries, digest } = selectedHistory(id, recent, lastSteps);
    const rows = includeSdk ? entries.map(entry => ({ ...entry, sdk: codeOf(entry.action) })) : entries;
    return text(JSON.stringify({ entries: rows, source: { session: id, lastSteps, digest } }));
  }

  if (!listed) return { watch, stop };

  server.registerTool("sap_history", {
    title: "Review recent SAP actions",
    description: "Use after a task to identify which actions led to the desired result. Returns recent actions, typed values and observed outcomes in order, plus a source reference for reuse.",
    inputSchema: {
      session,
      lastSteps: z.number().int().positive().max(200).optional().describe("limit to the most recent N actions; default: all available, up to 200"),
      includeSdk: z.boolean().optional().describe("Include the TypeScript SDK statement for each attempted action when authoring a workflow."),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, a => answer(() => readHistory(a.session, a.lastSteps, a.includeSdk)));

  server.registerTool(
    "sap_record",
    {
      title: "Record the SAP session as a test",
      description: `Use before performing a task to record a regression test for sap_replay, or to manage recorded tests. Recordings include typed values.`,
      inputSchema: {
        op: z.enum(OPS).describe('Start before acting, assert the expected result, then stop to save. watch: record what the user does by hand (Web GUI, SAP GUI, Fiori). Use help for operation examples.'),
        name: z.string().optional().describe("the recording's (start, watch, export, assert with accept, code with tidy) or the variable's (variable, capture)"),
        description: z.string().optional().describe("Purpose of the recording or variable."),
        replace: z.boolean().optional().describe("start, watch, export: write over a file of the same name"),
        check: z.enum(["status", "field", "title", "transaction", "text", "visible", "editable", "checked", "statusType", "cell"]).optional(),
        id: z.string().optional().describe("Control ID for a control check or a capture."),
        row: z.union([z.number().int().min(0), z.record(z.string(), z.string())]).optional().describe('cell check: row number now, or its cells {"VBELN":"4711"}'),
        col: z.string().optional().describe("cell check: column id or title"),
        equals: z.string().optional().describe("Assert an exact match."),
        contains: z.string().optional().describe("Assert a substring match."),
        matches: z.string().optional().describe("a regular expression"),
        accept: z.string().optional().describe('assert after stop: "all" or numbers of the checks stop proposed'),
        value: z.string().optional().describe("Recorded value to replace with the named variable."),
        from: z.enum(["status", "field", "title"]).optional(),
        pattern: z.string().optional().describe("regular expression; its first group is the value"),
        text: z.string().optional().describe("Note to attach to the last step."),
        to: z.enum(TARGET_NAMES as [string, ...string[]]).optional(),
        lastSteps: z.number().int().positive().max(200).optional().describe("history or code: select the last N recent actions. For a code draft from history, omit tidy."),
        tidy: z.boolean().optional().describe("code: tidy an active or named recording. For session history, omit tidy and select useful actions from sap_history."),
        session,
      },
      ...(structured ? { outputSchema: recordOutput } : {}),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (a, extra) =>
      withData(
        await answer(async () => {
          switch (a.op) {
            case "start": {
              if (!a.name) return fail('start needs "name", e.g. {"op":"start","name":"VA03 display order"}.');
              const name = a.name;
              return serial(a.session, "sap_record start", async (at) => {
                const { driver, info } = await registry.session(at);
                return text(await recorder.start(driver, info, name, a.description, a.replace === true));
              }, READS);
            }
            case "watch":
              return watch(a.session, a.name, a.description, a.replace === true);
            case "stop":
              return stop();
            case "status":
              return text(recorder.status());
            case "help":
              return text(recordHelp());
            case "history": return readHistory(a.session, a.lastSteps);
            case "code": {
              const t = recorder.current;
              if (a.lastSteps && a.tidy) return fail("tidy applies to an explicit recording. For recent actions and outcomes use op:history, then choose the steps to keep.");
              if (a.lastSteps && t) return fail("A recording is active. Omit lastSteps for its code, or use op:history for recent actions.");
              if (a.tidy) {
                const name = a.name ?? last;
                const tidied = t ?? (name ? await recorder.load(name) : undefined);
                if (!tidied) return fail('code with tidy needs a recording: one that is on, or "name".');
                const { code: tidyCode, notes } = tidyAnswer(tidied);
                return { content: [...code(tidyCode).content, ...text(notes).content] };
              }
              if (t) return code(exportSapTs(t));
              // No recording: what this server ran on the session, as a draft. A CLI agent's list numbers are its own.
              const id = a.session !== undefined ? (await registry.target(a.session, agentOf(extra))).id : registry.activeOf(agentOf(extra));
              const done = id ? await history(id) : [];
              if (a.lastSteps) {
                if (!id) return fail("Choose a session with recent actions before drafting a workflow.");
                const { actions, digest } = selectedHistory(id, done, a.lastSteps);
                const source = { session: id, lastSteps: a.lastSteps, digest };
                return code(`// sap_workflow_save source: ${JSON.stringify(source)}\n${draftTest({ name: "draft", lines: actions.map(x => codeOf(x)) })}`);
              }
              if (!done.length) return text("No recording is on, and no action ran on this session yet.");
              return code(draftTest({ name: "draft", lines: done.filter(e => !("error" in e.outcome)).map(e => codeOf(e.action)) }));
            }
            case "assert": {
              if (a.accept !== undefined) {
                const name = a.name ?? last;
                if (!name) return fail('assert with "accept" needs "name", the recording stopped (see {"op":"list"}).');
                return text(await recorder.accept(name, a.accept));
              }
              if (!a.check) return fail('assert needs "check": status, field, title, transaction, text, visible, editable, checked, statusType or cell; or, after stop, "accept": "all" or the numbers of the checks stop proposed.');
              const check = a.check;
              return serial(a.session, "sap_record assert", async (at) => text(await recorder.assert(await registry.driver(at), { check, id: a.id, row: a.row, col: a.col, equals: a.equals, contains: a.contains, matches: a.matches })), READS);
            }
            case "capture": {
              if (!a.name || !a.from) return fail('capture needs "name" and "from": status, field or title.');
              const [name, from] = [a.name, a.from];
              return serial(a.session, "sap_record capture", async (at) => text(await recorder.capture(await registry.driver(at), { name, from, id: a.id, pattern: a.pattern })), READS);
            }
            case "variable": {
              if (!a.name || a.value === undefined) return fail('variable needs "name" and "value".');
              return text(await recorder.variable(a.name, a.value, a.description));
            }
            case "note":
              return a.text ? text(await recorder.note(a.text)) : fail('note needs "text".');
            case "undo":
              return text(await recorder.undo());
            case "list": {
              const files = (await readdir(recorder.options.dir).catch(() => [] as string[])).filter((f) => f.endsWith(FILE_SUFFIX)).sort();
              return text(files.length ? `Recordings in ${recorder.options.dir}:\n${files.map((f) => `- ${f.slice(0, -FILE_SUFFIX.length)}`).join("\n")}` : `No recording in ${recorder.options.dir}.`);
            }
            case "export": {
              const name = a.name ?? last;
              if (!name) return fail('export needs "name", the recording to export (see {"op":"list"}).');
              if (!a.to) return fail(`export needs "to": ${TARGET_NAMES.map((t) => `${t} (${TARGETS[t].what})`).join("; ")}.`);
              const test = await recorder.load(name);
              const out = exportTest(test, a.to);
              const path = join(recorder.options.dir, `${slug(name.replace(/\.saptest\.json$/i, ""))}${out.suffix}`);
              await mkdir(recorder.options.dir, { recursive: true });
              // A file there may be a workflow saved with sap_workflow_save, or an export edited since: never replaced unasked.
              if (a.replace === true) await atomicWrite(path, out.text);
              else
                try {
                  await writeNew(path, out.text);
                } catch (e) {
                  if (!exists(e)) throw e;
                  return fail(a.to === "sap-ts" ? `${path} exists: a workflow in the library. Update it with sap_workflow_save, or pass "replace": true to write over it.` : `${path} exists and may hold edits. Pass "replace": true to write over it.`);
                }
              // The code shown is masked as the code it is (an export: maskTest masked it), not as text.
              const more = out.text.length > SHOWN_MAX ? text(`... (${out.text.length - SHOWN_MAX} more characters in the file)`).content : [];
              return { content: [...text(`Written to ${path}`).content, asSource({ type: "text" as const, text: out.text.slice(0, SHOWN_MAX) }, out.lang, true), ...more] };
            }
          }
        }),
        recordData(),
      ),
  );

  server.registerTool(
    "sap_replay",
    {
      title: "Replay a recorded SAP test",
      description:
        'Use to rerun a saved regression recording after recording has stopped. Applies the SAP write policy and reports the failing step and recovery options if it stops.',
      inputSchema: {
        name: z.string().optional().describe("the recording (default: the one just stopped)"),
        variables: z.record(z.string(), z.string()).optional().describe("Override recorded input values by variable name."),
        screens: z.enum(["strict", "loose"]).optional().describe("loose: landing on another screen than recorded is a note, not a failure"),
        choices: z.enum(["stop", "continue"]).optional().describe("a choice screen the recording lacks: stop (default) fails the step; continue presses its neutral Continue"),
        // A whole number: .int() would put the safe-integer bounds into tools/list.
        from: z.number().min(1).refine(Number.isInteger, "a whole number").optional().describe("resume at this step on the screen as it is, after a failure there, with that run's variables"),
        verify: z.boolean().optional().describe('with "from": the user did that step (a PREPARED save); not sent, its screen and checks judged'),
        // Its shape is checked here, not in tools/list: the failure answer that asks for it says the shape (goOnText),
        // and the full schema cost about 200 tokens in every conversation for a field few calls use.
        repair: z.record(z.string(), z.unknown()).optional().describe('with "from": a fix for that one step; a failure answer says its shape'),
        format: z.enum(["text", "json"]).optional().describe("json: the result as data"),
        session,
      },
      ...(structured ? { outputSchema: replayOutput } : {}),
      annotations: { readOnlyHint: false, destructiveHint: mayDestroy(policy), openWorldHint: false },
    },
    (a) =>
      answer(async () => {
        if (recorder.recording) return fail('A recording is on: stop it first with sap_record {"op":"stop"}.');
        const fixed = a.repair === undefined ? undefined : repairSchema.safeParse(a.repair);
        if (fixed && !fixed.success)
          return fail(`"repair" is not a repair: ${fixed.error.issues.map((i) => `${i.path.join(".") || "repair"}: ${i.message}`).join("; ")}. Its shape: {"why":"what changed","actions":[...],"place":"before|instead|after"} or {"why":"...","capture":{"var":"order","from":"status","pattern":"Order (\\d+)"}}.`);
        const name = a.name ?? last;
        if (!name) return fail('Give "name", the recording to replay (sap_record {"op":"list"} lists them).');
        const test = await recorder.load(name);
        const path = recorder.pathOf(name);
        // The whole replay is one turn of the session: no other call acts in between.
        return serial(a.session, `sap_replay ${test.name}`, async (at) => {
          const { driver, info } = await registry.session(at);
          const key = keptKey(info, path);
          // A resume goes on with what the last run on this session ended with (inputs and captures), unless "variables" says otherwise.
          const ended = a.from !== undefined && a.variables === undefined && Object.keys(test.variables).length ? kept.get(key)?.variables : undefined;
          const before = a.from !== undefined ? kept.get(key) : undefined;
          const actions = actionsOf(test.steps);
          const sent = before ? sentSince(before, actions) : [];
          // Only the test's own: the file may have changed since.
          const resumed = ended && Object.fromEntries(Object.entries(ended).filter(([k]) => k in test.variables));
          if (a.from !== undefined && a.variables === undefined && Object.keys(test.variables).length && !resumed)
            return fail(`"from" without "variables": this server keeps no earlier run of "${test.name}" on session ${info.id} (it restarted, or the run was on another session or system). Pass "variables" again, as the Variables line of that run lists them ({} for the recorded values).`);
          const variables = a.variables ?? resumed;
          if (a.verify && a.from !== undefined && state) {
            const run = (await readReceipt(state, path, test))?.latest;
            const elsewhere = run?.status === "prepared" && run.prepared === a.from ? notPreparedHere(run, await driver.refresh()) : undefined;
            if (elsewhere) return fail(`"verify": ${elsewhere} ("session"; sap_sessions lists them).`);
          }
          // A secret-named variable ("api_token") is *** in the ledger, from "variables" or the recording, as for the CLI's replay.
          const ledger = ledgerOf(driver);
          ledger?.hide(Object.fromEntries(Object.entries(test.variables).map(([k, v]) => [k, v.value])));
          ledger?.hide(variables ?? {});
          const r = await replay(driver, policy, test, { ...(variables ? { variables } : {}), ...(a.screens ? { screens: a.screens } : {}), ...(a.choices ? { choices: a.choices } : {}), ...(a.from !== undefined ? { from: a.from, sent } : {}), ...(a.verify ? { verify: true } : {}), ...(fixed?.success ? { repair: fixed.data } : {}), leaveOnFailure: false });
          // A resumed or repaired run writes none (receipts.ts): the file as saved did not run end to end. A verify run ends a PREPARED one.
          await receipt(path, test, r, { from: a.from, repair: a.repair, verify: a.verify }, writesOn(policy, driver.info));
          const real = realVariablesOf(r);
          if (real && !r.aborted) kept.set(key, { variables: real, actions, sent: sentOf(r), proposed: [...(before?.proposed ?? []), ...(r.proposal && a.from !== undefined ? [{ n: a.from, of: actions, actions: actionsOf(r.proposal.test.steps), origin: r.proposal.origin }] : [])] });
          const needs = inputsOf(test);
          const failed = r.steps.find((s) => s.outcome === "fail");
          const wrote = failed ? r.steps.filter((s) => s.mayHaveWritten && s.n !== failed.n).map((s) => s.n) : [];
          // The last one: where an edit leaves its place open, it is taken as the last step it can be.
          const [was, is] = [before?.sent.at(-1)?.n, sent.at(-1)?.n];
          const moved = r.aborted && was !== is && is !== undefined && is >= (a.from ?? 1) ? `\nThe recording was edited after that run: its step ${was} is taken as step ${is} now, the last one it can be.` : "";
          // The numbers of the answer are those of the recording as it is: with the change written in, the later steps move.
          const then = failed && r.proposal && a.from !== undefined && failed.n > a.from ? r.proposal.origin.indexOf(failed.n) + 1 : 0;
          const renumbered = then && then !== failed?.n ? `\nOnce the proposed change is in the recording, step ${failed?.n} is step ${then}.` : "";
          const said = `${resultText(r)}${moved}${r.aborted && needs.length ? `\nThe test takes: ${needs.join(", ")}.` : ""}${failed ? `\n\n${nextText(failed, test.steps[failed.n - 1], wrote)}${renumbered}` : ""}`;
          const out = a.format === "json" ? JSON.stringify({ ...r, text: said }) : said;
          // PREPARED is no error: the run did what writes off allow and hands the write over (never a pass either).
          return withData(r.passed || r.prepared ? text(out) : fail(out), structured ? replayData(r) : undefined);
        });
      }),
  );
  return { watch, stop };
}

/** What other controls than sap_record use to start and stop a person recording: the same code. */
export interface RecordControls {
  watch(ref: string | undefined, name: string | undefined): Promise<CallToolResult>;
  stop(): Promise<CallToolResult>;
}
