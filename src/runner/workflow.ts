// The first-line header belongs to the editable script. MCP can inspect it without importing user code.
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { z } from "zod";

const namedFields = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().trim().min(1));

export const workflowSpec = z.object({
  description: z.string().trim().min(1),
  inputs: namedFields,
  outputs: namedFields.optional().describe("Named string results the workflow returns, mapped to descriptions."),
  verifies: z.string().trim().min(1),
}).strict();
export type WorkflowSpec = z.infer<typeof workflowSpec>;
export const workflowPrefix = "// @sap-workflow ";

export function workflowOf(source: string): WorkflowSpec | undefined {
  const line = (source.split("\n", 1)[0] ?? "").replace(/\r$/, "");
  const first = line.trim();
  if (!first.startsWith(workflowPrefix.trimEnd())) return undefined;
  if (/[\r\u2028\u2029]/.test(line)) throw new Error("Keep the @sap-workflow header on one line. Escape line breaks in metadata.");
  try {
    return workflowSpec.parse(JSON.parse(first.slice(workflowPrefix.length)));
  } catch {
    throw new Error("Invalid @sap-workflow header. Supply description, inputs and verifies.");
  }
}

/** Locks and verification receipts belong to the exact source saved under this name. */
export function workflowRevision(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

export function workflowRevisionPath(file: string, source: string): string {
  const name = basename(file, ".sap.ts");
  // Leave room in the filename for both the revision and the optional evidence digest.
  const prefix = Buffer.byteLength(name) > 100 ? workflowRevision(name) + "." : name + "-";
  return join(dirname(file), ".workflows", prefix + workflowRevision(source));
}

export function validateInputs(spec: WorkflowSpec, values: Readonly<Record<string, string>>): void {
  for (const key of Object.keys(spec.inputs)) {
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    if (typeof value !== "string" || !value.trim()) throw new Error(`Missing required workflow input "${key}". Supply a nonempty string.`);
  }
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(spec.inputs, key)) throw new Error(`Unknown workflow input "${key}". Expected: ${Object.keys(spec.inputs).join(", ")}.`);
  }
}
