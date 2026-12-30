/**
 * The tool definitions every model call carries (SAP-34): the same input shapes and the rules the model must know,
 * without schema keywords that change nothing. The 0.8.3 schemas are kept in fixtures/input-schemas-0.8.3.json: every input valid there is valid
 * now, and every input refused there is refused now.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Ajv } from "ajv";
import { policyFromEnv } from "../../src/core/guard.js";
import { leanSchema } from "../../src/core/lean-schema.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import OLD from "../fixtures/input-schemas-0.8.3.json" with { type: "json" };
import { writeRule } from "../../src/mcp/texts.js";

type Schema = Record<string, unknown>;

async function listed(env: Record<string, string> = {}) {
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [new FakeSurface("webgui")], recordTools: false });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { tools: (await client.listTools()).tools, instructions: client.getInstructions() ?? "" };
}

/** Each schema compiled once, by an Ajv of its own: compiling is what takes time, and every schema has many inputs. */
const compiled = new WeakMap<Schema, (value: unknown) => unknown>();
const valid = (schema: Schema, value: unknown) => {
  let v = compiled.get(schema);
  if (!v) compiled.set(schema, (v = new Ajv({ strict: false, allErrors: false }).compile(schema)));
  return v(value) as boolean;
};

/** Inputs agents send (bench transcripts, 0.8.x) and inputs the schema refuses. */
const INPUTS: Record<string, unknown[]> = {
  sap_act: [
    {},
    { do: "okcode", value: "/nVA03" },
    { do: "set", id: "wnd[0]/usr/ctxtVBAK-VBELN", value: "4711" },
    { do: "set", id: "tbl", row: 3, col: "MATNR", value: 12 },
    { do: "check", id: "chk", value: true },
    { do: "key", key: "Enter" },
    { do: "key", key: 11 },
    { do: "open", app: "#SalesOrder-manage", key: { Customer: "USCU_S04" } },
    { do: "open", key: { Customer: 7 } },
    { do: "tree", id: "tree", node: "N1", how: "expand" },
    { do: "tree", id: "tree", path: ["A", "B"] },
    { do: "tree", id: "tree", path: "A/B" },
    { do: "tree", id: "tree", path: 5 },
    { do: "scroll", id: "grid", to: "last" },
    { do: "scroll", id: "grid", to: 40 },
    { do: "scroll", id: "grid", to: true },
    { do: "toolbar", id: "shell", button: "&MB_FILTER" },
    { do: "press", id: "btn", timeout: 30, timing: true },
    { do: "press", id: "btn", timeout: "30" },
    { do: "look" },
    { do: "bogus" },
    { do: 3 },
    { do: "key", key: [1] },
    { do: "key", key: null },
    { do: "set", id: 5 },
    { do: "set", value: { a: 1 } },
    { action: { do: "key", key: "Enter" } },
    { actions: [{ do: "set", id: "f", value: "1" }, { do: "key", key: "Enter", expect: { screen: "4001" }, show: true }] },
    { actions: [{ do: "press", id: "b", unseen: true }] },
    { actions: [{ do: "look", id: "tbl", rows: "0-50" }] },
    { actions: [{ id: "f" }] },
    { actions: [{ do: "key", expect: "popup" }] },
    { actions: [{ do: "key", show: "yes" }] },
    { actions: "x" },
    { newSession: "VA03" },
    { newSession: "/SCWM/MON" },
    { newSession: "VA03 order" },
    { newSession: "" },
    { session: "2", full: true },
    { session: 2 },
    { full: "yes" },
  ],
  sap_look: [{}, { id: "tbl", rows: "120-180", cols: "VBELN,NETWR" }, { full: true }, { diff: true }, { query: "A=1&B=2" }, { session: "fiori" }, { rows: 5 }, { full: "x" }, { other: 1 }],
  sap_use: [{ session: "2" }, {}, { session: 2 }],
  sap_screenshot: [{}, { session: "1" }, { session: 1 }],
  sap_sessions: [{}, { x: 1 }],
};

/** Every property name, nested ones too: what an agent may send by name. */
function names(s: unknown, at = ""): string[] {
  if (!s || typeof s !== "object") return [];
  const o = s as Schema;
  const own = Object.entries((o.properties as Schema | undefined) ?? {}).flatMap(([k, v]) => [`${at}${k}`, ...names(v, `${at}${k}.`)]);
  return [...own, ...names(o.items, `${at}[].`), ...(Array.isArray(o.anyOf) ? o.anyOf.flatMap((b) => names(b, at)) : [])];
}

describe("tool diet: the same inputs as 0.8.3", () => {
  test("every input valid against the 0.8.3 schemas is valid now, and every one refused is refused", async () => {
    for (const write of ["off", "on"]) {
      const { tools } = await listed({ SAP_WRITE: write });
      expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(OLD).sort());
      for (const t of tools) {
        const old = (OLD as Record<string, Schema>)[t.name]!;
        for (const input of INPUTS[t.name] ?? []) expect([t.name, input, valid(t.inputSchema as Schema, input)]).toEqual([t.name, input, valid(old, input)]);
      }
    }
  });
  test("the same property names, and the same verbs for do", async () => {
    const { tools } = await listed();
    for (const t of tools) expect([t.name, names(t.inputSchema).sort()]).toEqual([t.name, names((OLD as Record<string, Schema>)[t.name]).sort()]);
    const act = tools.find((t) => t.name === "sap_act")!.inputSchema.properties as Record<string, { enum?: string[] }>;
    // One verb more than 0.8.3: readTable (GitHub #303), with its fields in the call (the schema lets them pass).
    expect(act.do?.enum).toEqual([...(OLD.sap_act.properties.do as { enum: string[] }).enum, "readTable"]);
  });
  test("readTable and its fields are a valid call", async () => {
    const { tools } = await listed();
    const act = tools.find((t) => t.name === "sap_act")!;
    expect(valid(act.inputSchema as Schema, { do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS,BUTXT" })).toBe(true);
    expect(valid(act.inputSchema as Schema, { do: "readTable", table: "T001", where: "LAND1=US", columns: ["BUKRS"] })).toBe(true);
  });
});

describe("tool diet: the rules the model must know stay", () => {
  test("the instructions say the write setting and the hand-over, whole", async () => {
    for (const write of ["off", "on"]) {
      const { instructions } = await listed({ SAP_WRITE: write });
      expect(instructions).toContain(writeRule(policyFromEnv({ SAP_WRITE: write })));
    }
    const { instructions } = await listed({ SAP_WRITE: "off" });
    for (const w of ["is refused", "ask the user to press the control it names", "give them your values to enter and save in their own SAP", "okcode /n"]) expect([w, instructions.includes(w)]).toEqual([w, true]);
  });
  test("sap_act says whether a write runs; unseen says the write policy still applies", async () => {
    for (const [write, says] of [["off", "Actions that may write are refused."], ["on", "Actions that may write run."]] as const) {
      const { tools } = await listed({ SAP_WRITE: write });
      const act = tools.find((t) => t.name === "sap_act")!;
      expect(act.description).toContain(says);
      const step = (act.inputSchema.properties as Record<string, { items: { properties: Record<string, { description: string }> } }>).actions!.items.properties;
      expect(step.unseen!.description).toContain("write policy still applies");
    }
  });
});

describe("tool diet: the 0.8.3 texts, which models act on as meant", () => {
  // The shorter texts of #270, measured on the 0.8.4 check (528 Haiku runs): a look step with "full" 0.05 -> 1.5 a run,
  // sap_look calls up, "do" beside "actions" and "session":"active" failing; 143k -> 183k tokens a run. Back to 0.8.3.
  test("sap_act says its answer is the screen; full says it is larger; do says one action; session says where it comes from", async () => {
    for (const write of ["off", "on"]) {
      const { tools, instructions } = await listed({ SAP_WRITE: write });
      const act = tools.find((t) => t.name === "sap_act")!;
      const look = tools.find((t) => t.name === "sap_look")!;
      const p = (t: typeof act) => t.inputSchema.properties as Record<string, { description?: string }>;
      expect(act.description).toContain("Returns the resulting screen or what changed: act on the answer; do not call sap_look.");
      expect(p(look).full?.description).toContain("(larger)");
      expect(p(act).do?.description).toStartWith("One action; several: actions.");
      expect(p(act).session?.description).toStartWith("from sap_sessions:");
      expect(instructions).toContain("Each sap_act answer is the new screen, whole or what changed: act again from it");
    }
  });
});

describe("tool diet: the forms models copy stay in the text", () => {
  test('expect shows {"screen":"*"} whole, a look step its fields, session its forms', async () => {
    const { tools } = await listed();
    const props = (name: string) => tools.find((t) => t.name === name)!.inputSchema.properties as Record<string, { description?: string; items?: { properties: Record<string, { description: string }> } }>;
    const act = props("sap_act");
    // A bare "*" is refused by the schema, and the whole call with it: the example is the object (bench: 50 of 76 expect values).
    expect(act.actions!.items!.properties.expect!.description).toContain('{"screen":"*"}');
    expect(act.actions!.description).toContain('{"do":"look","id":...,"rows":...}');
    for (const name of ["sap_act", "sap_look", "sap_screenshot"]) expect([name, props(name).session?.description]).toEqual([name, "from sap_sessions: id, number, system, transaction or surface; default: the active session"]);
  });
  test("no type list that 0.8.3 did not send: an anyOf stays an anyOf", async () => {
    // zod writes a union of scalars (value, to) as a type list, as every release did; key and path stay anyOf.
    const lists = (schemas: Record<string, unknown>) => {
      const at: string[] = [];
      const walk = (x: unknown, path: string) => {
        if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${path}[${i}]`));
        else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) { if (k === "type" && Array.isArray(v)) at.push(path); walk(v, `${path}.${k}`); }
      };
      for (const [name, schema] of Object.entries(schemas)) walk(schema, name);
      return at.sort();
    };
    const { tools } = await listed();
    const now = lists(Object.fromEntries(tools.map((t) => [t.name, t.inputSchema])));
    expect(now).toEqual(lists(OLD as Record<string, unknown>));
    expect(now).toEqual(["sap_act.properties.to", "sap_act.properties.value"]);
  });
});

describe("tool diet: the cost", () => {
  test("tools/list and the instructions stay within their budget", async () => {
    for (const write of ["off", "on"]) {
      const { tools, instructions } = await listed({ SAP_WRITE: write });
      // 0.8.3: 6,347 characters of tools and 1,143 of instructions, 3,040 tokens a call in Claude Code (Haiku 5.5).
      expect(JSON.stringify(tools).length).toBeLessThanOrEqual(BUDGET.tools);
      expect(instructions.length).toBeLessThanOrEqual(BUDGET.instructions);
    }
  });
});

/**
 * 4,523 and 840 characters when set (SAP-34): 2,365 tokens a call in Claude Code, of which 335 are the API's own for
 * any tool. 4,856 after review. Back to the 0.8.3 texts after the 0.8.4 check (more tokens a run, not fewer), with
 * leanSchema kept: 2,984 tokens a call (0.8.3: 3,040).
 */
const BUDGET = { tools: 6_250, instructions: 1_150 };

describe("leanSchema", () => {
  const SCHEMAS: Schema[] = [
    { type: "object", properties: { k: { anyOf: [{ type: "number" }, { type: "string" }, { type: "object", propertyNames: { type: "string" }, additionalProperties: { type: "string" } }] } } },
    { type: "object", properties: { p: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }] } }, additionalProperties: {} },
    { type: "object", properties: { e: { type: "object", properties: {}, additionalProperties: {} } }, required: ["e"] },
    // Kept as they are: an anyOf stays an anyOf (some clients do not take a type list).
    { anyOf: [{ type: "string", minLength: 2 }, { type: "number" }] },
    { anyOf: [{ type: "object", required: ["a"] }, { type: "array", items: { type: "number" } }] },
  ];
  const VALUES: unknown[] = [null, true, 0, 1.5, -3, "", "a", "abc", [], ["x"], [1], {}, { k: 1 }, { k: "s" }, { k: { a: "b" } }, { k: { a: 1 } }, { k: [] }, { p: ["a"] }, { p: "a" }, { p: [1] }, { p: 2 }, { e: {} }, { e: { x: 1 } }, { a: 1 }, { e: 1 }];
  test("a value is valid against the lean schema exactly when it is valid against the schema given", () => {
    for (const s of SCHEMAS) {
      const lean = leanSchema(s);
      for (const v of VALUES) expect([s, v, valid(lean, v)]).toEqual([s, v, valid(s, v)]);
    }
  });
  test("shorter where it can be, untouched where it cannot", () => {
    expect(leanSchema(SCHEMAS[0]!)).toEqual({ type: "object", properties: { k: { anyOf: [{ type: "number" }, { type: "string" }, { type: "object", additionalProperties: { type: "string" } }] } } });
    expect(leanSchema(SCHEMAS[1]!)).toEqual({ type: "object", properties: { p: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }] } } });
    expect(leanSchema(SCHEMAS[2]!)).toEqual({ type: "object", properties: { e: { type: "object" } }, required: ["e"] });
    for (const s of SCHEMAS.slice(3)) expect(leanSchema(s)).toEqual(s);
    // The top level keeps "properties", even empty: clients read it.
    expect(leanSchema({ type: "object", properties: {}, additionalProperties: false })).toEqual({ type: "object", properties: {}, additionalProperties: false });
  });
});
