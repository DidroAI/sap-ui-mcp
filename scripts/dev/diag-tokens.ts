/**
 * Development only: what the DIAG method (SAP_GUI_METHOD=diag) costs an agent
 * per task, in calls and tokens, without SAP: the flows of
 * test/surfaces/diag/flows.ts through the real decoder, driver and MCP server.
 *
 *   bun scripts/dev/diag-tokens.ts [--json FILE] [--show] [--flow NAME]
 *
 * Each flow is a task as agents run it on DIAG (batches first, as in the
 * benchmark transcripts), with the facts the answers must carry: status bar
 * messages, rows, the screen's identity, refusals. A flow whose facts are
 * missing is reported FAIL: a change that saves tokens there lost something.
 *
 * Layers, said in each column:
 * - "answer": the text of the tool results, what the server writes;
 * - "args": the tool inputs, what the model writes (output tokens);
 * - "prefix": tools/list and the server instructions, sent with every model
 *   call (the client's own system prompt is not counted);
 * - "context": what the model reads over the task, every call reading the
 *   prefix and all earlier args and answers: sum over model calls (calls + 1,
 *   the last one writes the result). With prompt caching most of it is
 *   cache reads, the largest token count of a real run;
 * - "weighted": input-token units at cached prompt prices: every arg and
 *   answer written to the cache once (x1.25), all else of the context read
 *   from it (x0.1, the prefix too: a warm cache), args as output (x5).
 *
 * Calls are grouped as discovery (sap_sessions), read (sap_look of a screen
 * or a control), input (sap_act) and settle (a sap_look right after an
 * action, for the screen the action's answer already gave).
 *
 * Tokens come from the Anthropic count_tokens API when ANTHROPIC_API_KEY is
 * set (tokens.ts); else they are estimated as characters / 4 and the table
 * says so.
 */
import { writeFileSync } from "node:fs";
import { FLOWS, type Flow, type Measured, runFlow } from "../../test/surfaces/diag/flows.js";
import { countTokens, tokenModel } from "./tokens.js";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const only = opt("--flow");
const flows = FLOWS.filter((f) => !only || f.name === only);
const results: { flow: Flow; measured: Measured[]; missing: [number, string][] }[] = [];
let prefixTexts: string[] = [];
for (const flow of flows) {
  const { measured, prefix } = await runFlow(flow);
  prefixTexts = prefix;
  const missing = flow.facts.filter(([n, text]) => !measured[n - 1]?.answer.includes(text));
  results.push({ flow, measured, missing });
}

const texts = [...prefixTexts, ...results.flatMap((r) => r.measured.flatMap((m) => [m.args, m.answer]))];
const counted = await countTokens(texts);
const unit = counted ? `tokens (${tokenModel}, count_tokens API)` : "tokens estimated as characters / 4 (no ANTHROPIC_API_KEY)";
let at = 0;
const tok = (s: string) => {
  const i = at++;
  return counted?.[i] ?? Math.round(s.length / 4);
};
const prefixTokens = prefixTexts.reduce((sum, t) => sum + tok(t), 0);
const prefixChars = prefixTexts.reduce((sum, t) => sum + t.length, 0);

type Row = Measured & { argTokens: number; answerTokens: number };
const rows: Row[] = results.flatMap((r) => r.measured.map((m) => ({ ...m, argTokens: tok(m.args), answerTokens: tok(m.answer) })));

console.log(`Unit: ${unit}. Prefix (tools/list + instructions): ${prefixChars} chars, ${prefixTokens} tokens.\n`);
console.log("| flow | # | phase | call | answer chars | answer tokens | args tokens |\n| --- | ---: | --- | --- | ---: | ---: | ---: |");
for (const r of rows) console.log(`| ${r.flow} | ${r.n} | ${r.phase} | ${r.tool} ${r.args.length > 60 ? `${r.args.slice(0, 57)}...` : r.args}${r.error ? " (error)" : ""} | ${r.answer.length} | ${r.answerTokens} | ${r.argTokens} |`);

const PHASES = ["discovery", "read", "input", "settle"] as const;
const summary = results.map(({ flow, missing }) => {
  const mine = rows.filter((r) => r.flow === flow.name);
  const calls = Object.fromEntries(PHASES.map((p) => [p, mine.filter((r) => r.phase === p).length]));
  const answerTokens = Object.fromEntries(PHASES.map((p) => [p, mine.filter((r) => r.phase === p).reduce((s, r) => s + r.answerTokens, 0)]));
  // Model calls: one per tool call, and the last one that writes the result. Each reads the prefix and everything before it.
  let history = 0;
  let context = 0;
  for (const r of mine) {
    context += prefixTokens + history;
    history += r.argTokens + r.answerTokens;
  }
  context += prefixTokens + history;
  const written = history;
  const argTokens = mine.reduce((s, r) => s + r.argTokens, 0);
  return {
    flow: flow.name,
    task: flow.task,
    calls,
    totalCalls: mine.length,
    answerChars: mine.reduce((s, r) => s + r.answer.length, 0),
    answerTokens,
    totalAnswerTokens: mine.reduce((s, r) => s + r.answerTokens, 0),
    argTokens,
    contextTokens: context,
    historyTokens: context - prefixTokens * (mine.length + 1),
    // Cached prompt prices relative to input: each arg and answer is written to the cache once (1.25) and read
    // back by every later call (0.1); the prefix is read by every call (a warm cache); args are output (5).
    weighted: Math.round(0.1 * (context - written) + 1.25 * written + 5 * argTokens),
    facts: `${flow.facts.length - missing.length}/${flow.facts.length}`,
    missing,
  };
});
console.log("\n| flow | calls (disc/read/input/settle) | answer chars | answer tokens (read/input/settle) | context tokens | of which history | weighted | facts |\n| --- | --- | ---: | --- | ---: | ---: | ---: | --- |");
for (const s of summary)
  console.log(`| ${s.flow} | ${s.totalCalls} (${PHASES.map((p) => s.calls[p]).join("/")}) | ${s.answerChars} | ${s.totalAnswerTokens} (${["read", "input", "settle"].map((p) => s.answerTokens[p]).join("/")}) | ${s.contextTokens} | ${s.historyTokens} | ${s.weighted} | ${s.facts}${s.missing.length ? " FAIL" : ""} |`);
const total = (k: "answerChars" | "totalAnswerTokens" | "contextTokens" | "historyTokens" | "totalCalls" | "weighted") => summary.reduce((s, x) => s + x[k], 0);
console.log(`| all | ${total("totalCalls")} | ${total("answerChars")} | ${total("totalAnswerTokens")} | ${total("contextTokens")} | ${total("historyTokens")} | ${total("weighted")} | ${summary.every((s) => !s.missing.length) ? "all kept" : "FAIL"} |`);
for (const s of summary) for (const [n, t] of s.missing) console.log(`MISSING ${s.flow} call ${n}: ${JSON.stringify(t)}`);

if (args.includes("--show")) for (const r of rows) console.log(`\n--- ${r.flow} ${r.n} ${r.tool} ${r.args}\n${r.answer}`);
const json = opt("--json");
if (json) writeFileSync(json, `${JSON.stringify({ unit, prefix: { chars: prefixChars, tokens: prefixTokens }, summary, rows: rows.map(({ answer: _a, ...r }) => ({ ...r, answerChars: _a.length })) }, null, 2)}\n`);
process.exit(summary.every((s) => !s.missing.length) ? 0 : 1);
