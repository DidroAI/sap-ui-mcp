/** The input of the tools: an action's fields, and what a call that does not fit is told. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { normalizeAction, STEP_VERBS } from "../core/action.js";
import { leanSchema } from "../core/lean-schema.js";

/**
 * The fields of one action, flat: sap_act takes them at the top level, and
 * each entry of "actions" takes them too (its schema does not repeat them:
 * tools/list is in every conversation). Plain types and no union of
 * objects, so the schema converts to OpenAI's strict mode; normalizeAction
 * checks the rest (a whole "row", a known "key", "to" of a scroll). "do"
 * takes "look" too (STEP_VERBS): agents send it, and it is answered, not refused.
 */
const scalar = z.union([z.string(), z.number(), z.boolean()]);
export const actionFields = {
  do: z.enum(STEP_VERBS).describe("One action; several: actions. set types a value, key submits a key, f4 opens field help, readTable reads a table in SE16N (table, where {FIELD:value}, cols)."),
  id: z.string().optional().describe("Control ID from the latest screen; a table cell: table ID, row, col."),
  value: scalar.optional().describe("set: field text (newlines for editors; an ABAP editor's line with row). okcode: a command (/nVA03), sent at once. check: boolean. select: false deselects."),
  key: z.union([z.number(), z.string(), z.record(z.string(), z.string())]).optional().describe("key: Enter, Back, Execute, Save, Cancel, Exit, F1-F24, a shortcut or SAP key number. combo: entry key or text, omit to list choices. open: object id or Name=value."),
  row: z.number().optional().describe("Zero-based row for set, select, grid; an ABAP editor's line from 1."),
  col: z.string().optional().describe("Column ID for a table or grid cell."),
  how: z.string().optional().describe("grid: double, select, cell. tree: double, select, expand, collapse."),
  node: z.string().optional().describe("Tree node key; path: texts from the top."),
  path: z.union([z.array(z.string()), z.string()]).optional(),
  button: z.string().optional().describe("Toolbar button ID; Web Dynpro: a menu entry's text."),
  to: z.union([z.number(), z.string()]).optional().describe("Scroll to a zero-based row (ABAP editor: from 1), next, prev, first, last, left, right."),
  app: z.string().optional().describe("open: a Fiori intent (#SalesOrder-manage) or Web Dynpro app (/SCMTMS/FRE_ORDER)."),
  timeout: z.number().optional().describe("Seconds (default 180)."),
};
/**
 * What a step of "actions" adds to an action (batch.ts reads them). Loose, so
 * that batch.ts, not the schema, refuses a key or a "do" it does not know,
 * with the list of the ones it does ("expect" has no "screeen"), and nothing runs.
 */
export const stepSchema = z
  .object({
    // The action's own fields are those of sap_act (see the top-level fields); normalizeAction checks each step.
    do: z.string().describe("and the fields of one action"),
    expect: z.object({}).passthrough().optional().describe('Continue on an expected change, e.g. {"screen":"4001"}, {"screen":"*"}, {"popup":true} or {"status":"W"}.'),
    show: z.boolean().optional().describe("Include the screen after this step."),
    unseen: z.boolean().optional().describe("Allow a write on a screen first reached in this batch. The write policy still applies."),
  })
  .passthrough();
/** The keys of sap_act's input that are not part of the action. */
export const CALL_KEYS = new Set(["session", "full", "actions", "action"]);

/**
 * Are two actions the same once normalised (normalizeAction), leaving out the fields of a batch step ("expect", "show",
 * "unseen"), with a number for its text (1800000000 is "1800000000")? A copy of the first step of "actions" at the top
 * level is that step (act). Not when either is no valid action.
 */
export function sameAction(a: unknown, b: unknown): boolean {
  const key = (x: unknown): string | undefined => {
    if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
    try {
      const n = normalizeAction(Object.fromEntries(Object.entries(x).filter(([k]) => !["expect", "show", "unseen"].includes(k)))) as Record<string, unknown>;
      return JSON.stringify(Object.keys(n).sort().map((k) => [k, typeof n[k] === "number" ? String(n[k]) : n[k]]));
    } catch {
      return undefined;
    }
  };
  const x = key(a);
  return x !== undefined && x === key(b);
}

/**
 * tools/list without what the SDK adds to every tool and no client needs (and
 * tools/call with plain words for arguments that do not fit): the
 * "$schema" keyword of its JSON Schema conversion, and
 * "execution":{"taskSupport":"forbidden"}, which is the spec's default. Some
 * 25 tokens per tool in every conversation. The SDK has no option for either,
 * so the handler it installed is wrapped (test/mcp/surface.test.ts checks it).
 */
export function withoutSdkDefaults(server: McpServer, unlisted: readonly string[] = []): void {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, ListTools> })._requestHandlers;
  const inner = handlers?.get("tools/list");
  if (!handlers || !inner) return;
  handlers.set("tools/list", async (request, extra) => {
    const out = await inner(request, extra);
    for (const t of out.tools) {
      delete t.inputSchema.$schema;
      // Read on every model call: the same schema, without keywords that change nothing (SAP-34).
      t.inputSchema = leanSchema(t.inputSchema);
      // A tool without parameters says so, as the spec recommends.
      if (t.inputSchema.type === "object" && !Object.keys((t.inputSchema.properties as object | undefined) ?? {}).length) t.inputSchema.additionalProperties = false;
      if (t.outputSchema) delete t.outputSchema.$schema;
      if (t.execution && Object.keys(t.execution).length === 1 && t.execution.taskSupport === "forbidden") delete t.execution;
    }
    return out;
  });
  const call = (handlers as unknown as Map<string, CallTool>).get("tools/call");
  if (call)
    (handlers as unknown as Map<string, CallTool>).set("tools/call", async (request, extra) => {
      const p = request.params;
      // A record tool this server does not list: what turns it on, and how to record without it.
      if (unlisted.includes(p.name)) return { isError: true, content: [{ type: "text", text: recordToolsOff(p.name) }] };
      // Older clients can still call the original names. Advertise only the canonical tools.
      if (p.name === "sap_code_library") p.name = "sap_library";
      else if (p.name === "sap_code_save") p.name = "sap_workflow_save";
      else if (p.name === "sap_code_test") p.name = "sap_workflow_run";
      // sap_record takes "op"; agents send sap_act's "do" to it as well.
      if (p.name === "sap_record" && p.arguments && p.arguments.op === undefined && typeof p.arguments.do === "string") {
        const { do: op, ...rest } = p.arguments;
        p.arguments = { ...rest, op };
      }
      const out = await call(request, extra);
      const first = out.content?.[0];
      if (out.isError && first?.type === "text" && first.text) first.text = plainValidationError(p.name, first.text);
      return out;
    });
}

/**
 * The SDK's answer to arguments that do not fit a tool's schema ("MCP error -32602: Input validation error:
 * Invalid arguments for tool sap_look: Invalid input: expected boolean, received string at full"), said as the
 * other errors are: the field, what is wrong, and where the tool's fields are described.
 */
export function plainValidationError(tool: string, message: string): string {
  const m = /^MCP error -32602: Input validation error: Invalid arguments for tool [\w-]+: ([\s\S]*)$/.exec(message);
  if (!m) return message;
  const parts = (m[1] ?? "").split(/;\s*|\n/).map((x) => x.trim()).filter(Boolean);
  const said = parts.map((x) => {
    const at = / at ([\w.[\]"-]+)$/.exec(x);
    const what = (at ? x.slice(0, at.index) : x).replace(/^Invalid (input|option): /, "");
    return at ? `"${at[1]}": ${what}` : what;
  });
  const help = tool === "sap_record" ? ' {"op":"help"} lists every op with its fields.' : " The tool's description lists its fields.";
  return `${tool} was called with arguments that do not fit: ${said.join("; ")}.${help}`;
}

type ListTools = (request: unknown, extra: unknown) => Promise<{ tools: { inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; execution?: { taskSupport?: string } }[] }>;

type CallTool = (
  request: { params: { name: string; arguments?: Record<string, unknown> } },
  extra: unknown,
) => Promise<{ isError?: boolean; content?: { type: string; text?: string }[] }>;

/** The answer to a call of sap_record, sap_replay or sap_history when they are not listed. */
export function recordToolsOff(tool: string): string {
  return `${tool} is off in this server. The user turns sap_record, sap_replay and sap_history on with SAP_RECORD_TOOLS=on in its settings. Without them, a person records with the Chrome extension's Start recording button or the CLI (sap-ui-automation record start, replay).`;
}

/** Claude Code defers MCP tools until searched for, except those marked so. */
export const ALWAYS_LOAD = { "anthropic/alwaysLoad": true };
