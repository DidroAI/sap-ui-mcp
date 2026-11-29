// Load the compiler in a short-lived worker so a save never blocks SAP calls
// on other sessions. Serialize saves to bound the memory used by the compiler.
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";

/** The largest workflow the checks read, in characters. */
export const MAX_CODE = 100_000;

/** A job for the worker: the static checks (code-checks.ts), or the type check against the SDK. */
export type CheckJob = { task: "static"; code: string } | { task: "types"; code: string; inputNames?: string[] | undefined; outputNames?: string[] | undefined };

const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./workflow-types-worker.ts" : "./workflow-types-worker.js", import.meta.url);
let previous: Promise<void> = Promise.resolve();

function check(job: CheckJob): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { workerData: job, execArgv: [] });
    let result: string[] | undefined;
    let failure: unknown;
    worker.once("message", (problems: string[]) => { result = problems; });
    worker.once("error", error => { failure = error; });
    worker.once("exit", status => {
      if (failure) reject(failure);
      else if (status === 0 && result) resolve(result);
      else reject(new Error(`The workflow checker exited without a result (status ${status}). Retry; nothing was saved or run.`));
    });
  });
}

function queued(job: CheckJob): Promise<string[]> {
  const result = previous.then(() => check(job));
  previous = result.then(() => {}, () => {});
  return result;
}

export function workflowTypeProblems(code: string, inputNames?: string[], outputNames?: string[]): Promise<string[]> {
  return queued({ task: "types", code, inputNames, outputNames });
}

// The checks are a function of the text alone: a run of the text just saved needs no second parse.
const checked = new Map<string, readonly string[]>();

/** The static checks of code-checks.ts, read by TypeScript's parser in the worker. */
export async function workflowStaticProblems(code: string): Promise<string[]> {
  if (code.length > MAX_CODE) return [`the code is ${code.length} characters; at most ${MAX_CODE}`];
  const key = createHash("sha256").update(code).digest("hex");
  const known = checked.get(key);
  if (known) return [...known];
  const problems = await queued({ task: "static", code });
  checked.set(key, problems);
  if (checked.size > 64) checked.delete(checked.keys().next().value as string);
  return [...problems];
}
