/**
 * The tutorial (docs/getting-started/tutorial.md) runs on the reader's own SAP, so no test can run it. What
 * a test can check: every command the page runs is one the CLI has, with arguments its parsers take; every
 * flag the page names exists; every MCP tool it names is one the server lists, with the fields it shows.
 * A failure names the command or flag: fix the page, or the CLI if the page is right.
 *
 * The same checks run on docs/guides/from-playwright.md, whose migration prompt has agents run these commands,
 * and whose tables name SDK methods and matchers that must exist.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { VERBS } from "../../src/guard/action.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { actionOf, actionsOf, AGENT_COMMANDS } from "../../src/cli/agent.js";
import { TARGET_NAMES } from "../../src/record/export/index.js";
import { parseTestArgs } from "../../src/runner/cli.js";
import { createServer } from "../../src/mcp/server.js";
import { ButtonLocator, ControlLocator, GridLocator, Sap, StatusLocator } from "../../src/sdk/index.js";
import { page, sections, sorted, tables } from "../helpers/docs-helpers.js";
import { FakeSap } from "../helpers/record-fakes.js";

const source = (file: string) => readFileSync(resolve(import.meta.dir, "../../src", file), "utf8");
const strings = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1] ?? "");

/** A shell line's words, as sh splits them: quotes keep JSON and names with spaces whole. */
export function words(line: string): string[] {
  const out: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else word = (word ?? "") + ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      word ??= "";
    } else if (/\s/.test(ch)) {
      if (word !== undefined) out.push(word);
      word = undefined;
    } else word = (word ?? "") + ch;
  }
  if (word !== undefined) out.push(word);
  return out;
}

/** The arguments of every `[VAR=value] npx [-y] sap-ui-automation ...` line in the page's ```sh blocks. */
export function commandsOf(markdown: string): string[][] {
  const out: string[][] = [];
  for (const m of markdown.matchAll(/^ *```sh\n([\s\S]*?)^ *```/gm))
    for (const line of (m[1] ?? "").split("\n")) {
      const w = words(line.replace(/\s#.*$/, ""));
      while (w[0] && /^[A-Z_][A-Z0-9_]*=/.test(w[0])) w.shift();
      if (w[0] !== "npx") continue;
      const rest = w.slice(w[1] === "-y" ? 2 : 1);
      if (rest[0] === "sap-ui-automation") out.push(rest.slice(1));
    }
  return out;
}

const MD = page("getting-started/tutorial.md");
const CLI = source("cli.ts");
const AGENT = source("cli/agent.ts");
const RECORD_CLI = source("cli/record.ts");
const TRACE_CLI = source("trace/cli.ts");
/** The dispatcher's own commands, and the agent CLI's. */
const COMMANDS = new Set([...strings(CLI, /cmd === "([a-z][a-z-]*)"/g), ...AGENT_COMMANDS]);
/** The agent CLI's flags: those that take a value and those that do not. */
const setOf = (name: string) => new Set(strings(/new Set\(\[([^\]]*)\]\)/.exec(AGENT.slice(AGENT.indexOf(`const ${name} =`)))?.[1] ?? "", /"([a-z-]+)"/g));
const AGENT_VALUE = setOf("VALUE_FLAGS");
const AGENT_BOOL = setOf("BOOL_FLAGS");
/** The flags `callOf` lets a command take (okcode and open are act). */
function allowed(cmd: string): string[] {
  const at = AGENT.indexOf(`case "${cmd === "okcode" || cmd === "open" ? "act" : cmd}":`);
  if (at < 0) return [];
  return strings(/only\(p, \[([^\]]*)\]/.exec(AGENT.slice(at))?.[1] ?? "", /"([a-z-]+)"/g);
}

/** What is wrong with one command of the page, or undefined. */
function problem(argv: string[], recordOps: Set<string>, recordFields: Set<string>): string | undefined {
  const [cmd = "", ...rest] = argv;
  if (!COMMANDS.has(cmd)) return `"${cmd}" is not a command of the CLI`;
  const flags = rest.filter((a) => a.startsWith("--"));
  if (AGENT_COMMANDS.has(cmd) || cmd === "sessions") {
    const positional: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (!a.startsWith("--")) positional.push(a);
      else if (AGENT_VALUE.has(a.slice(2))) i++;
      else if (!AGENT_BOOL.has(a.slice(2))) return `${cmd} does not know ${a}`;
      if (a.startsWith("--") && !allowed(cmd).includes(a.slice(2))) return `${cmd} does not take ${a}`;
    }
    if (cmd === "okcode" && positional.length !== 1) return "okcode takes one command";
    if (cmd === "use" && positional.length !== 1) return "use takes one session";
    if (cmd === "act" || cmd === "okcode") {
      try {
        const actions = cmd === "okcode" ? [{ do: "okcode", value: positional[0] }] : (actionsOf(positional) ?? [actionOf(positional)]);
        const unknown = actions.map((a) => String(a.do)).filter((d) => !(VERBS as readonly string[]).includes(d));
        if (unknown.length) return `act: no verb ${unknown.join(", ")}`;
      } catch (e) {
        return `act refuses it: ${(e as Error).message}`;
      }
    }
    if (cmd === "record") {
      const [op = "", arg, ...extra] = positional;
      if (!recordOps.has(op)) return `record has no operation "${op}"`;
      if (extra.length) return `record ${op} takes one argument at most`;
      if (arg?.trimStart().startsWith("{")) {
        let fields: string[];
        try {
          fields = Object.keys(JSON.parse(arg) as object);
        } catch {
          return `record ${op}: the argument is not JSON`;
        }
        const unknown = fields.filter((f) => !recordFields.has(f));
        if (unknown.length) return `record ${op}: sap_record has no ${unknown.join(", ")}`;
      }
    }
    if (cmd === "daemon" && !strings(AGENT, /sub === "([a-z]+)"/g).includes(positional[0] ?? "")) return `daemon has no "${positional[0]}"`;
    return undefined;
  }
  if (cmd === "replay" || cmd === "export") {
    const known = new Set(strings(RECORD_CLI, /"(--[a-z-]+)"/g));
    const unknown = flags.filter((f) => !known.has(f));
    if (unknown.length) return `${cmd} does not know ${unknown.join(", ")}`;
    const to = rest[rest.indexOf("--to") + 1];
    if (cmd === "export" && !(TARGET_NAMES as string[]).includes(to ?? "")) return `export has no target "${to}"`;
    const vars = rest.filter((_, i) => rest[i - 1] === "--var");
    if (vars.some((v) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(v))) return "--var takes name=value";
    return undefined;
  }
  if (cmd === "test") {
    try {
      parseTestArgs(rest);
    } catch (e) {
      return `test refuses it: ${(e as Error).message}`;
    }
    return undefined;
  }
  if (cmd === "show-trace") {
    const known = new Set(strings(TRACE_CLI, /a === "(--[a-z-]+)"/g));
    const unknown = flags.filter((f) => !known.has(f));
    if (unknown.length) return `show-trace does not know ${unknown.join(", ")}`;
    if (rest.filter((a) => !a.startsWith("--")).length !== 1) return "show-trace takes one file";
  }
  return undefined;
}

/** The server's tools as a client lists them, with each one's input fields. */
async function tools(): Promise<Map<string, { properties: Record<string, { enum?: string[] }> }>> {
  // With the record tools (SAP_RECORD_TOOLS=on): the pages record tests, and say to turn them on.
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [new FakeSap()], record: { dir: "/nonexistent-docs-test", auto: false, by: "docs test" }, structured: false, recordTools: true });
  const client = new Client({ name: "docs-test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools: list } = await client.listTools();
  await client.close();
  return new Map(list.map((t) => [t.name, { properties: (t.inputSchema.properties ?? {}) as Record<string, { enum?: string[] }> }]));
}

describe("docs/getting-started/tutorial.md and the CLI", async () => {
  const listed = await tools();
  const record = listed.get("sap_record")?.properties ?? {};
  const recordOps = new Set(record.op?.enum ?? []);
  const recordFields = new Set(Object.keys(record));
  const commands = commandsOf(MD);

  test("the page runs the commands of each step", () => {
    const names = new Set(commands.map((c) => c[0]));
    for (const c of ["browser", "doctor", "sessions", "look", "okcode", "act", "record", "replay", "export", "test", "show-trace"]) expect(names).toContain(c);
    expect(commands.length).toBeGreaterThanOrEqual(20);
  });

  test("every command is one the CLI has, with arguments its parsers take", () => {
    expect(commands.map((c) => ({ command: c.join(" "), problem: problem(c, recordOps, recordFields) })).filter((p) => p.problem)).toEqual([]);
  });

  test("every flag the prose names exists", () => {
    expect(strings(MD, /`(--[a-z-]+)`/g).length).toBeGreaterThan(0);
    expect(unknownFlags(MD)).toEqual([]);
  });

  test("every MCP tool it names is listed, and the actions it shows are verbs the server takes", () => {
    const named = sorted(strings(MD, /`(sap_[a-z_]+)/g));
    expect(named.filter((t) => !listed.has(t))).toEqual([]);
    const verbs = strings(MD, /"do":"([a-z]+)"/g);
    expect(verbs.length).toBeGreaterThan(0);
    expect(verbs.filter((v) => !(VERBS as readonly string[]).includes(v))).toEqual([]);
  });
});

/** The flags the prose of a page names that no parser knows. */
function unknownFlags(markdown: string): string[] {
  const known = new Set([
    ...[...AGENT_VALUE, ...AGENT_BOOL].map((f) => `--${f}`),
    ...[CLI, RECORD_CLI, TRACE_CLI, source("runner/cli.ts")].flatMap((t) => strings(t, /"(--[a-z-]+)"/g)),
  ]);
  return sorted(strings(markdown, /`(--[a-z-]+)`/g)).filter((f) => !known.has(f));
}

describe("docs/guides/from-playwright.md and the CLI and SDK", async () => {
  const md = page("guides/from-playwright.md");
  const listed = await tools();
  const record = listed.get("sap_record")?.properties ?? {};
  const commands = commandsOf(md);

  test("every command is one the CLI has, with arguments its parsers take", () => {
    for (const c of ["init", "doctor", "sessions", "look", "record", "export", "test"]) expect(commands.map((x) => x[0])).toContain(c);
    expect(commands.map((c) => ({ command: c.join(" "), problem: problem(c, new Set(record.op?.enum ?? []), new Set(Object.keys(record))) })).filter((p) => p.problem)).toEqual([]);
  });

  // Playwright's flags (--headed, --ui, ...) are named as having no equivalent, in the tables only.
  test("every flag the prose names outside the mapping tables exists", () => {
    const outside = md.replace(/^\|.*$/gm, "");
    expect(unknownFlags(outside)).toEqual([]);
  });

  test("the right-hand column of each mapping table names SDK methods and matchers that exist", () => {
    const own = (o: object) => new Set(Object.getOwnPropertyNames(o));
    const sapMembers = own(Sap.prototype);
    const locatorMembers = new Set([ControlLocator, GridLocator, StatusLocator, ButtonLocator].flatMap((c) => [...own(c.prototype)]));
    const matchers = new Set(strings(source("sdk/expect.ts"), /^ {2}(?:async )?((?:to[A-Z]|capture)\w*)\(/gm));
    const here = [...sections(md, 2).values()].flatMap((s) => tables(s).filter((t) => t.header[1] === "Here").flatMap((t) => t.rows.map((r) => r[1] ?? "")));
    expect(here.length).toBeGreaterThan(40);
    const text = here.join("\n");
    const missing = [
      ...strings(text, /\bsap\.(\w+)\(/g).filter((m) => !sapMembers.has(m)).map((m) => `sap.${m}`),
      ...strings(text, /\bsap\.\w+\([^)]*\)\.(\w+)\(/g).filter((m) => !locatorMembers.has(m)).map((m) => `locator.${m}`),
      ...strings(text, /\b((?:to[A-Z]|capture)\w*)\(/g).filter((m) => !matchers.has(m)),
    ];
    expect(sorted(missing)).toEqual([]);
  });
});

describe("how the page is read", () => {
  test("shell words keep quoted JSON and names whole", () => {
    expect(words(`act '[{"do":"key","key":0}]' --var order=12346`)).toEqual(["act", '[{"do":"key","key":0}]', "--var", "order=12346"]);
    expect(words(`record start "display order"`)).toEqual(["record", "start", "display order"]);
  });
  test("a command line takes leading settings and npx -y; other lines are not commands", () => {
    const md = "```sh\nmkdir x && cd x\nSAP_WRITE=off npx sap-ui-automation act key 11\nnpx -y sap-ui-automation sessions # list\nclaude mcp add x -- npx -y sap-ui-automation\n```\n";
    expect(commandsOf(md)).toEqual([["act", "key", "11"], ["sessions"]]);
  });
  test("a command the CLI does not have, or a flag it does not take, is a problem", () => {
    expect(problem(["replay", "x.saptest.json", "--vars", "a=1"], new Set(), new Set())).toContain("--vars");
    expect(problem(["look", "--printt"], new Set(), new Set())).toContain("--printt");
    expect(problem(["okcode", "--id", "x", "/n"], new Set(), new Set())).toContain("--id");
    expect(problem(["rec", "start"], new Set(), new Set())).toContain("not a command");
    expect(problem(["record", "begin"], new Set(["start"]), new Set())).toContain("begin");
    expect(problem(["export", "x.saptest.json", "--to", "cypress"], new Set(), new Set())).toContain("cypress");
    expect(problem(["act", "frobnicate", "x"], new Set(), new Set())).toContain("act refuses it");
  });
});
