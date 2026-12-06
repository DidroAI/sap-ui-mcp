import { parentPort, workerData } from "node:worker_threads";
import type { Assessment, Driver, SessionInfo, Surface } from "../core/types.js";
import type { HostCall, WorkerMessage, WorkflowJob } from "./isolated-workflow.js";
import { runTests } from "./run.js";
import { withoutUser } from "../record/screen.js";

const port = parentPort!;
const job = workerData as WorkflowJob;
const send = (message: WorkerMessage) => port.postMessage(message);
const replies = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
let sequence = 0;
function request<T>(call: HostCall): Promise<T> {
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    replies.set(id, { resolve: value => resolve(value as T), reject });
    send({ type: "call", id, call });
  });
}
port.on("message", (message: { id: number; error?: string; name?: string; value?: unknown }) => {
  const reply = replies.get(message.id);
  if (!reply) return;
  replies.delete(message.id);
  if (message.error !== undefined) reply.reject(Object.assign(new Error(message.error), { name: message.name ?? "Error" }));
  else reply.resolve(message.value);
});
const driver: Driver = {
  info: job.session,
  refresh: () => request<SessionInfo>({ method: "refresh" }),
  assess: arg => request<Assessment>({ method: "assess", arg }),
  look: arg => request<string>({ method: "look", arg }),
  act: arg => request<string>({ method: "act", arg }),
  screenshot: async () => Buffer.from(await request<Uint8Array>({ method: "screenshot" })),
  close: async () => {}, // The MCP server owns the live driver.
};
const surface: Surface = {
  name: job.session.surface,
  method: job.session.method,
  discover: async () => [job.session],
  open: async () => driver,
  doctor: async () => [],
};

try {
  const result = await runTests({
    ...job.options,
    lockFile: () => job.lockFile,
    writeLockEntry: (_file, key, entry, baseline) => request<void>({ method: "writeLock", key, entry, baseline }),
    surfaces: [surface],
    onTimeout: reason => send({ type: "timeout", reason }),
  });
  // Report the original failure even if SAP cannot provide a final screen.
  const failureScreen = !result.ok && await Promise.race([
    // Without the logon user: a run report is shared.
    driver.look({ compact: true }).then(withoutUser).catch(() => undefined),
    new Promise<undefined>(resolve => setTimeout(resolve, 1500)),
  ]);
  send({ type: "result", result: failureScreen ? { ...result, failureScreen } : result });
} catch (error) {
  send({ type: "error", error: error instanceof Error ? error.message : String(error) });
}
