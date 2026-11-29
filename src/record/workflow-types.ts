// Load the compiler in a short-lived worker so a save never blocks SAP calls
// on other sessions. Serialize saves to bound the memory used by the compiler.
import { Worker } from "node:worker_threads";

const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./workflow-types-worker.ts" : "./workflow-types-worker.js", import.meta.url);
let previous: Promise<void> = Promise.resolve();

function check(code: string, inputNames?: string[], outputNames?: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { workerData: { code, inputNames, outputNames }, execArgv: [] });
    let result: string[] | undefined;
    let failure: unknown;
    worker.once("message", (problems: string[]) => { result = problems; });
    worker.once("error", error => { failure = error; });
    worker.once("exit", status => {
      if (failure) reject(failure);
      else if (status === 0 && result) resolve(result);
      else reject(new Error(`TypeScript checker exited without a result (status ${status}). Retry the save.`));
    });
  });
}

export function workflowTypeProblems(code: string, inputNames?: string[], outputNames?: string[]): Promise<string[]> {
  const result = previous.then(() => check(code, inputNames, outputNames));
  previous = result.then(() => {}, () => {});
  return result;
}
