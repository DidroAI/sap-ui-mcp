// Load the compiler in a short-lived worker so a save never blocks SAP calls
// on other sessions. Serialize saves to bound the memory used by the compiler.
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { StaticFacts } from "./code-checks.js";

/** The largest workflow the checks read, in characters. */
export const MAX_CODE = 100_000;

/** A job for the worker: the static checks (code-checks.ts), or the type check against the SDK. */
export type CheckJob = { task: "static"; code: string } | { task: "types"; code: string; inputNames?: string[] | undefined; outputNames?: string[] | undefined };

const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./workflow-types-worker.ts" : "./workflow-types-worker.js", import.meta.url);
let previous: Promise<void> = Promise.resolve();

/** How long one check may take; a worker still running then is stopped. */
const CHECK_MS = 60_000;

/** Runs one job in a new worker (`url`: the checker; tests give their own). */
export function check<T>(job: CheckJob, ms = CHECK_MS, url: URL = workerUrl): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(url, { workerData: job, execArgv: [] });
    let result: T | undefined;
    let failure: unknown;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      void worker.terminate();
    }, ms);
    worker.once("message", (answer: T) => { result = answer; });
    worker.once("error", error => { failure = error; });
    worker.once("exit", status => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (result && (status === 0 || late)) resolve(result);
      else if (late) reject(new Error(`The workflow checker took more than ${Math.round(ms / 1000)} s and was stopped. Retry, or make the code shorter; nothing was saved or run.`));
      else reject(new Error(`The workflow checker exited without a result (status ${status}). Retry; nothing was saved or run.`));
    });
  });
}

function queued<T>(job: CheckJob): Promise<T> {
  const result = previous.then(() => check<T>(job));
  previous = result.then(() => {}, () => {});
  return result;
}

export function workflowTypeProblems(code: string, inputNames?: string[], outputNames?: string[]): Promise<string[]> {
  return queued<string[]>({ task: "types", code, inputNames, outputNames });
}

// The checks are a function of the text alone: a run of the text just saved needs no second parse.
const checked = new Map<string, StaticFacts>();

/** The static checks of code-checks.ts, read by TypeScript's parser in the worker, with the places the run copy may change. */
export async function workflowStaticFacts(code: string): Promise<StaticFacts> {
  if (code.length > MAX_CODE) return { problems: [`the code is ${code.length} characters; at most ${MAX_CODE}`], imports: [], vars: [] };
  const key = createHash("sha256").update(code).digest("hex");
  let facts = checked.get(key);
  if (!facts) {
    facts = await queued<StaticFacts>({ task: "static", code });
    checked.set(key, facts);
    if (checked.size > 64) checked.delete(checked.keys().next().value as string);
  }
  return structuredClone(facts);
}

/** The static checks' problems; empty when the code passes. */
export async function workflowStaticProblems(code: string): Promise<string[]> {
  return (await workflowStaticFacts(code)).problems;
}
