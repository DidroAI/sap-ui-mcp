// Each MCP workflow gets its own module registry and a host-owned deadline.
// The worker drives the already selected session through the host's guarded SDK.
import { Worker } from "node:worker_threads";
import { type Policy, writesOn } from "../guard/guard.js";
import { masker } from "../mask/mask.js";
import type { Registry } from "../session/registry.js";
import type { Action, LookOptions, SessionInfo } from "../core/types.js";
import { writeLockEntry, type LockTest } from "../sdk/lock.js";
import { Sap } from "../sdk/session.js";
import type { RunOptions, RunResult } from "./run.js";

export interface WorkflowJob {
  options: Pick<RunOptions, "config" | "files" | "inputs" | "lock" | "forbidOnly" | "clamp">;
  session: SessionInfo;
  lockFile: string;
}

export type IsolatedResult = RunResult & { failureScreen?: string };

export type HostCall =
  | { method: "assess" | "act"; arg: Action }
  | { method: "look"; arg: LookOptions }
  | { method: "refresh" | "screenshot" }
  | { method: "writeLock"; key: string; entry: LockTest; baseline: LockTest | undefined };

export type WorkerMessage =
  | { type: "call"; id: number; call: HostCall }
  | { type: "result"; result: IsolatedResult }
  | { type: "error"; error: string }
  | { type: "timeout"; reason: string };

const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./workflow-worker.ts" : "./workflow-worker.js", import.meta.url);

/**
 * The workflow's environment: the guard's settings and the masked fields, nothing else. Not the server's, which holds
 * SAP_PASSWORD, SAP_VAR_*, tokens and whatever the MCP client passed: workflow code reads its own process.env.
 */
export function workflowEnv(policy: Policy): Record<string, string> {
  // SAP_MASK_FIELDS: the worker's traces and reports hide what the server hides (mask/mask.ts).
  const mask = masker().entries;
  return {
    ...(mask.length ? { SAP_MASK_FIELDS: mask.map((e) => `"${e}"`).join("\n") } : {}),
    SAP_WRITE: policy.write,
    SAP_ALLOW_LOGOFF: policy.allowLogoff ? "on" : "off",
    SAP_ALLOW_SYSTEMS: policy.allowSystems.join(","),
    SAP_ALLOW_TCODES: policy.allowTcodes.join(","),
    SAP_BLOCK_TCODES: policy.blockTcodes.join(","),
    ...(policy.writeSystems?.length ? { SAP_WRITE_SYSTEMS: policy.writeSystems.join(",") } : {}),
  };
}

export function runIsolatedWorkflow(job: WorkflowJob, registry: Registry, policy: Policy, hold?: (operation: Promise<unknown>) => void): Promise<IsolatedResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { workerData: job, execArgv: [], env: workflowEnv(policy) });
    const stop = new AbortController();
    const target = job.session.id;
    const sap = new Sap(registry, target, policy, { signal: stop.signal });
    const pending = new Set<Promise<unknown>>();
    // A workflow may shorten its own test timeout, never extend this overall one.
    const timer = setTimeout(() => timeout(`Workflow exceeded its ${job.options.config.timeout} ms deadline (loading, running and cleanup).`), job.options.config.timeout);
    function finish() {
      clearTimeout(timer);
      stop.abort();
      if (pending.size) hold?.(Promise.allSettled(pending));
      void worker.terminate().catch(() => {});
    }
    function timeout(reason: string) {
      const e = new Error(`${reason} Workflow stopped. An action already sent to SAP may still finish. Use sap_look on session ${target} and check the document status before retrying a write.`);
      e.name = "WorkflowTimeoutError";
      finish();
      reject(e);
    }
    async function dispatch(call: HostCall) {
      if (call.method === "writeLock") return writeLockEntry(job.lockFile, call.key, call.entry, call.baseline, stop.signal);
      if (call.method === "act") return sap.act(call.arg);
      const { info, driver } = await registry.session(target);
      stop.signal.throwIfAborted();
      switch (call.method) {
        case "refresh": return info;
        case "look": return driver.look(call.arg);
        case "assess": return driver.assess(call.arg, { writes: writesOn(policy, info) });
        case "screenshot": return driver.screenshot();
        default: throw new Error("Unsupported workflow driver operation.");
      }
    }
    worker.on("message", (message: WorkerMessage) => {
      if (stop.signal.aborted) return;
      if (message.type === "timeout") return timeout(message.reason);
      if (message.type === "result") { finish(); resolve(message.result); return; }
      if (message.type === "error") { finish(); reject(new Error(message.error)); return; }
      const operation = dispatch(message.call);
      pending.add(operation);
      const reply = (data: { value: unknown } | { error: string; name?: string }) => {
        pending.delete(operation);
        if (!stop.signal.aborted) worker.postMessage({ id: message.id, ...data });
      };
      operation.then(value => reply({ value }), error => reply(error instanceof Error ? { error: error.message, name: error.name } : { error: String(error) }));
    });
    worker.once("error", error => { if (!stop.signal.aborted) { finish(); reject(error); } });
    worker.once("exit", code => {
      if (!stop.signal.aborted) { finish(); reject(new Error(`Workflow worker exited before reporting a result (status ${code}). Inspect the target session before retrying.`)); }
    });
  });
}
