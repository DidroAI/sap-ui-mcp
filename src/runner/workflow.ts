// The first-line header belongs to the editable script. MCP can inspect it without importing user code.
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { z } from "zod";

export const workflowSpec = z.object({
  description: z.string().trim().min(1),
  inputs: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().trim().min(1)),
  verifies: z.string().trim().min(1),
}).strict();
export type WorkflowSpec = z.infer<typeof workflowSpec>;
export const workflowPrefix = "// @sap-workflow ";

export function workflowOf(source: string): WorkflowSpec | undefined {
  const first = source.split("\n", 1)[0]?.trim();
  if (!first?.startsWith(workflowPrefix.trimEnd())) return undefined;
  try {
    return workflowSpec.parse(JSON.parse(first.slice(workflowPrefix.length)));
  } catch {
    throw new Error("Invalid @sap-workflow header. Supply description, inputs and verifies.");
  }
}

/** Locks and verification receipts belong to the exact source saved under this name. */
export function workflowRevisionPath(file: string, source: string): string {
  const revision = createHash("sha256").update(source).digest("hex");
  return join(dirname(file), ".workflows", basename(file, ".sap.ts") + "-" + revision);
}

export function validateInputs(spec: WorkflowSpec, values: Readonly<Record<string, string>>): void {
  for (const key of Object.keys(spec.inputs)) {
    if (!Object.hasOwn(values, key) || !values[key]?.trim()) throw new Error(`Missing required workflow input "${key}". Supply a nonempty string.`);
  }
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(spec.inputs, key)) throw new Error(`Unknown workflow input "${key}". Expected: ${Object.keys(spec.inputs).join(", ")}.`);
  }
}
