/**
 * SAP-45: the test agents (planner, generator, healer). Each is one file, plugin/agents/<name>.md. Claude Code gets it
 * as a subagent only, so each is listed once: the plugin reads its agents/, `install --skills` copies it into a project's
 * .claude/agents and setup into ~/.claude/agents. Every other agent gets a skill made from the same file. No model
 * runs here: the files are checked, their names, tools and commands against the server and the CLI, and where they
 * are installed.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type AgentContext, agentCommand } from "../../src/cli/agent.js";
import { startDaemon } from "../../src/cli/daemon.js";
import { setup } from "../../src/cli/setup.js";
import { agentSkills, packageRoot, shippedSkills, skillOfAgent } from "../../src/cli/skills.js";
import { AGENT_MARKER, installAgents, shippedAgents } from "../../src/cli/subagents.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { testCommand } from "../../src/runner/cli.js";
import { NO_WORKAROUND } from "../../src/runner/error-context.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeSap } from "../helpers/record-fakes.js";

const ROOT = packageRoot();
/** The Claude Code plugin's folder: the skills and the test agents are there (SAP-36). */
const PLUGIN_DIR = join(ROOT, "plugin");
const NAMES = ["sap-ui-test-generator", "sap-ui-test-healer", "sap-ui-test-planner"];
/** The server's tools in Claude Code: as setup adds it, and as the plugin does. */
const SERVER = "mcp__sap-ui-automation__";
const PLUGIN = "mcp__plugin_sap-ui-automation_sap-ui-automation__";
const read = (p: string) => readFileSync(p, "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

/** A file's frontmatter (one `key: value` per line; comment lines kept apart) and its body. */
function parse(text: string): { front: Record<string, string>; comments: string[]; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error("no frontmatter");
  const front: Record<string, string> = {};
  const comments: string[] = [];
  for (const line of (m[1] ?? "").split("\n")) {
    if (line.startsWith("#")) comments.push(line);
    else {
      const kv = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
      if (!kv) throw new Error(`not one key per line: ${line}`);
      front[kv[1] as string] = kv[2] as string;
    }
  }
  return { front, comments, body: text.slice(m[0].length) };
}
const agent = (name: string) => parse(read(join(PLUGIN_DIR, "agents", `${name}.md`)));
/** The skill the other agents get: made from the subagent's file. */
const skill = (name: string) => parse(skillOfAgent(read(join(PLUGIN_DIR, "agents", `${name}.md`))));
const tools = (name: string) => (agent(name).front.tools ?? "").split(",").map((t) => t.trim()).filter(Boolean);

/** The server's tools, every one registered, with whether it is marked read-only. */
async function serverTools(): Promise<Map<string, boolean>> {
  const saved = process.env.SAP_CODE_TOOLS;
  process.env.SAP_CODE_TOOLS = "on";
  try {
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [new FakeSurface("webgui")], recordTools: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const list = (await client.listTools()).tools;
    await client.close();
    return new Map(list.map((t) => [t.name, t.annotations?.readOnlyHint === true]));
  } finally {
    if (saved === undefined) delete process.env.SAP_CODE_TOOLS;
    else process.env.SAP_CODE_TOOLS = saved;
  }
}

describe("the files", () => {
  test("three subagents, and for the other agents three skills made from them: the subagent's name, description and text, without its tool list", () => {
    expect(shippedAgents().map((a) => a.name)).toEqual(NAMES);
    expect(agentSkills().map((s) => s.name)).toEqual(NAMES);
    // Not in plugin/skills/, which the Claude Code plugin reads: there each would be listed twice.
    expect(shippedSkills().map((s) => s.name).filter((n) => NAMES.includes(n))).toEqual([]);
    // What every other agent gets: the subagent's name and description, then its text; no tool list, no marker line.
    for (const made of agentSkills()) {
      const a = agent(made.name);
      expect(made.text).toBe(`---\nname: ${made.name}\ndescription: ${a.front.description}\n---\n${a.body}`);
    }
    for (const name of NAMES) {
      const s = skill(name);
      const a = agent(name);
      // The Agent Skills format: a lowercase name of at most 64 characters, the folder's; a one-line description of at most 1024.
      expect(s.front.name).toBe(name);
      expect(name).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(s.front.description?.length).toBeGreaterThan(40);
      expect(s.front.description?.length).toBeLessThanOrEqual(1024);
      expect(s.front.description).toContain("Use when");
      expect(Object.keys(s.front).sort()).toEqual(["description", "name"]);
      // The subagent: the skill's name, description and text, the line that makes it this package's, and for the planner
      // a tool list. The generator and the healer have none: they get every tool, which a list would only repeat in
      // Claude Code's list of subagents, on every call.
      expect(a.front.name).toBe(name);
      expect(a.front.description).toBe(s.front.description as string);
      expect(a.body).toBe(s.body);
      expect(Object.keys(a.front).sort()).toEqual(name === "sap-ui-test-planner" ? ["description", "name", "tools"] : ["description", "name"]);
      expect(a.comments).toEqual([AGENT_MARKER]);
    }
  });

  test("the planner has no tool that sends SAP an action: only tools the server marks read-only, and no shell", async () => {
    const server = await serverTools();
    // Not vacuous: the server marks sap_act as acting, and its read tools as read-only.
    expect(server.get("sap_act")).toBe(false);
    expect(["sap_sessions", "sap_look"].map((t) => server.get(t))).toEqual([true, true]);
    const planner = tools("sap-ui-test-planner");
    const sap = (prefix: string) => planner.filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length)).sort();
    // No sap_use: read-only for SAP, but it moves the server's active session, which the agent that called the planner
    // shares; sap_look takes "session" instead.
    expect(sap(SERVER)).toEqual(["sap_look", "sap_sessions"]);
    // The same tools under the plugin's name; no other server, no wildcard.
    expect(sap(PLUGIN)).toEqual(sap(SERVER));
    expect(planner.filter((t) => t.startsWith("mcp__") && !t.startsWith(SERVER) && !t.startsWith(PLUGIN))).toEqual([]);
    for (const t of sap(SERVER)) expect([t, server.get(t)]).toEqual([t, true]);
    // A shell could run the CLI's act (or put SAP_WRITE=on in front of a command); an agent could hand the work on.
    expect(planner).not.toContain("Bash");
    expect(planner).not.toContain("Agent");
    expect(planner).toEqual(expect.arrayContaining(["Read", "Write"]));
    const body = flat(skill("sap-ui-test-planner").body);
    expect(body).toContain("Read only, with `sap_sessions` and `sap_look`");
    expect(body).toContain("Never use `sap_use`");
  });

  test("the other way: the generator and the healer act: no tool list, so every tool of the conversation (the server's, under any name, and the shell)", () => {
    for (const name of ["sap-ui-test-generator", "sap-ui-test-healer"]) expect(agent(name).front.tools).toBeUndefined();
  });

  test("the generator and the healer carry error-context.md's rule: never work around the guard; the healer never sends again a step that may have written", () => {
    for (const name of ["sap-ui-test-generator", "sap-ui-test-healer"]) expect(flat(skill(name).body)).toContain(NO_WORKAROUND);
    const healer = flat(skill("sap-ui-test-healer").body);
    expect(healer).toContain("error-context.md");
    expect(healer).toContain("Never send again a step that may have written");
    expect(healer).toContain("Do not run this test again yet");
    // The planner: never acts, never invents data; the generator: only data from the plan or the screen.
    expect(flat(skill("sap-ui-test-planner").body)).toContain("never invent");
    expect(flat(skill("sap-ui-test-generator").body)).toContain("Use only the plan's data and values on the screen");
  });

  test("the commands, flags, tools and record ops the skills name exist", () => {
    const docs = ["docs/reference/cli.md", "docs/guides/cli-for-agents.md", "docs/reference/test-runner.md", "docs/guides/record-replay.md", "docs/guides/sdk-tests.md"].map((p) => read(join(ROOT, p))).join("\n");
    const manifest = JSON.parse(read(join(ROOT, "mcpb", "manifest.json"))) as { tools: { name: string }[] };
    const known = new Set(manifest.tools.map((t) => t.name));
    const recordHelp = read(join(ROOT, "src", "mcp", "record-tools.ts"));
    for (const name of NAMES) {
      const body = skill(name).body;
      for (const [, cmd] of body.matchAll(/`(?:SAP_WRITE=off )?sap-ui-automation ([a-z-]+)/g)) expect([name, cmd, docs.includes(`sap-ui-automation ${cmd}`)]).toEqual([name, cmd, true]);
      for (const [flag] of body.matchAll(/--[a-z][a-z-]+/g)) expect([name, flag, docs.includes(flag)]).toEqual([name, flag, true]);
      for (const [tool] of body.matchAll(/\bsap_[a-z_]+/g)) expect([name, tool, known.has(tool)]).toEqual([name, tool, true]);
      for (const [, op] of body.matchAll(/"op":"([a-z]+)"/g)) expect([name, op, recordHelp.includes(`{"op":"${op}"`)]).toEqual([name, op, true]);
      for (const [, other] of body.matchAll(/`(sap-ui-[a-z-]+)`/g)) expect([...shippedSkills(), ...agentSkills()].map((s) => s.name)).toContain(other as string);
    }
  });

  test("the plugin gives Claude Code each test agent once: a subagent from plugin/agents/, no skill from plugin/skills/; the npm package ships both", () => {
    const market = JSON.parse(read(join(ROOT, ".claude-plugin", "marketplace.json"))) as { plugins: Record<string, unknown>[] };
    const plugin = JSON.parse(read(join(PLUGIN_DIR, ".claude-plugin", "plugin.json"))) as Record<string, unknown>;
    expect(market.plugins[0]?.source).toBe("./plugin");
    // No component path in either manifest: Claude Code scans its default folders, skills/ and agents/ (with subfolders).
    for (const key of ["skills", "agents", "commands"]) expect([key, key in plugin, key in (market.plugins[0] ?? {})]).toEqual([key, false, false]);
    const skillsHere = readdirSync(join(PLUGIN_DIR, "skills")).filter((n) => existsSync(join(PLUGIN_DIR, "skills", n, "SKILL.md")));
    const agentsHere = readdirSync(join(PLUGIN_DIR, "agents"), { recursive: true }).map(String);
    for (const name of NAMES) {
      const entries = [skillsHere.includes(name) ? "skill" : "", agentsHere.includes(`${name}.md`) ? "subagent" : ""].filter(Boolean);
      expect([name, entries]).toEqual([name, ["subagent"]]);
    }
    expect(agentsHere.sort()).toEqual(NAMES.map((n) => `${n}.md`));
    const pkg = JSON.parse(read(join(ROOT, "package.json"))) as { files: string[] };
    expect(pkg.files).toContain("plugin/agents");
    expect(pkg.files).toContain("plugin/skills");
  });
});

// Every test below gets its own HOME and project folder, and sees no command on PATH.
let tmp: string;
let home: string;
let cwd: string;
const none = () => false;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "sap-test-agents-"));
  home = join(tmp, "home");
  cwd = join(tmp, "proj");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));
const shipped = (name: string) => read(join(PLUGIN_DIR, "agents", `${name}.md`));

/**
 * Review of #326: the CLI and `sap-ui-automation test` do not follow the MCP server's settings. They take SAP_WRITE
 * from the shell (and the runner from sap.config.ts), and writes run by default; `setup --read-only` sets SAP_WRITE=off
 * in the server's entry only. So the generator and the healer, which act and run tests from the shell, put
 * SAP_WRITE=off in front of every command: it can only lower the user's setting.
 */
describe("writes: the CLI and the runner follow the shell, not the MCP server", () => {
  /** Every command a skill names in a code span: its `VAR=value` prefix and its arguments. */
  const commands = (body: string) =>
    [...body.matchAll(/`([^`]*\bsap-ui-automation [a-z][^`]*)`/g)].map(([, span]) => {
      const m = /^((?:[A-Z_]+=\S+ )*)sap-ui-automation (.*)$/.exec(span as string);
      return { span: span as string, env: Object.fromEntries((m?.[1] ?? "").trim().split(" ").filter(Boolean).map((kv) => kv.split("=") as [string, string])), argv: (m?.[2] ?? "").split(" ") };
    });
  /** The rule, the same words in the generator and the healer. */
  const RULE = "The CLI's `act`, `record`, `replay` and `test` do not follow the MCP server's settings: they take `SAP_WRITE` from the shell and `sap.config.ts`, and run writes by default.";

  test("the default the skills narrow: with no SAP_WRITE in the shell, the CLI's and the runner's writes are on", () => {
    expect(policyFromEnv({}).write).toBe("on");
    expect(policyFromEnv({ SAP_WRITE: "off" }).write).toBe("off");
  });

  test("every sap-ui-automation command the test agents name starts with SAP_WRITE=off, and the generator and the healer say why", () => {
    for (const name of NAMES) {
      const found = commands(skill(name).body);
      expect([name, found.length > 0]).toEqual([name, true]);
      for (const c of found) expect([name, c.span, c.env]).toEqual([name, c.span, { SAP_WRITE: "off" }]);
    }
    for (const name of ["sap-ui-test-generator", "sap-ui-test-healer"]) {
      const body = flat(skill(name).body);
      expect(body).toContain(RULE);
      // Left out only with the user's agreement, and never wider than the server: SAP_WRITE_SYSTEMS is kept.
      expect(body).toContain("Leave it out only when the user agreed to writes on this test system");
      expect(body).toContain("`SAP_WRITE_SYSTEMS=");
    }
  });

  // The generator's flow under a server with SAP_WRITE=off (setup --read-only), a shell with no SAP_WRITE and no
  // sap.config.ts: it records up to the save, adds the save from the plan, and runs the test as its skill says.
  const HEAD = `import { expect, test } from ${JSON.stringify(join(ROOT, "src", "runner", "index.ts"))};\n`;
  const SAVES = `${HEAD}test("creates an order", async ({ sap }) => {
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", "2200");
  await sap.key(0);
  await sap.save();
  await expect(sap.status()).capture(/Order (\\d+)/);
});
`;
  async function runAsSkill(env: Record<string, string>) {
    const dir = join(cwd, "project");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "za01.sap.ts"), SAVES);
    const run = commands(skill("sap-ui-test-generator").body).find((c) => c.argv[0] === "test");
    if (!run) throw new Error("the generator names no test command");
    const saved = { SAP_WRITE: process.env.SAP_WRITE, SAP_WRITE_SYSTEMS: process.env.SAP_WRITE_SYSTEMS };
    delete process.env.SAP_WRITE;
    delete process.env.SAP_WRITE_SYSTEMS;
    Object.assign(process.env, env);
    const fake = new FakeSap();
    const lines: string[] = [];
    try {
      // The session it recorded on, where the skill says <id>.
      const argv = run.argv.slice(2).map((a) => (a === "<id>" ? fake.info.id : a));
      const code = await testCommand(["za01.sap.ts", ...argv], { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) });
      return { code, out: lines.join("\n"), fake, run };
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  test("the generator's test run, as its skill writes it, ends prepared at the save: no document is created", async () => {
    const before = new FakeSap().orders.size;
    const { run } = await runAsSkill({});
    const { code, out, fake } = await runAsSkill(run.env);
    expect(code).toBe(1);
    expect(out).toContain("PREPARED");
    expect(out).toContain("writes are off");
    expect(fake.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
    expect(fake.orders.size).toBe(before);
  }, 60_000);

  test("the other way: the same run without the skill's SAP_WRITE=off saves (what the prefix closes)", async () => {
    const before = new FakeSap().orders.size;
    const { code, fake } = await runAsSkill({});
    expect(code).toBe(0);
    expect(fake.orders.size).toBe(before + 1);
  }, 60_000);

  // The CLI route: record start and act, with the skill's prefix, through the daemon.
  const SCREEN = ["TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Synthetic Order"', "tbar[0]/btn[11]  button  Save (Ctrl+S)", "sbar  status  S: Ready"].join("\n");
  const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });
  async function cliRoute() {
    const surface = new FakeSurface("webgui");
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN, assess });
    const closers: (() => Promise<void>)[] = [];
    const base = { SAP_CLI_STATE_DIR: join(tmp, "state"), SAP_RECORD_DIR: join(tmp, "tests") };
    const call = async (argv: string[], env: Record<string, string>) => {
      const out: string[] = [];
      const ctx: AgentContext = {
        env: { ...base, ...env },
        cwd,
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        start: async (address, c) => {
          const d = await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces: [surface], idleMs: 60_000 });
          closers.push(() => d.close());
        },
        startTimeoutMs: 2000,
      };
      return { code: await agentCommand(argv, ctx), out: out.join("\n") };
    };
    const saves = () => surface.acts().filter((a) => a.do === "key" && a.key === 11).length;
    return { call, saves, close: async () => { for (const c of closers) await c(); } };
  }
  const prefixOf = (op: string) => {
    const c = commands(skill("sap-ui-test-generator").body).find((x) => x.argv[0] === op);
    if (!c) throw new Error(`the generator names no ${op} command`);
    return c.env;
  };

  test("the generator's CLI route, as its skill writes it: the daemon that starts refuses the save", async () => {
    const r = await cliRoute();
    try {
      expect((await r.call(["record", "start", "za01"], prefixOf("record"))).code).toBe(0);
      const save = await r.call(["act", "key", "11"], prefixOf("act"));
      expect(save.code).toBe(1);
      expect(save.out).toContain("writes are off");
      expect(r.saves()).toBe(0);
    } finally {
      await r.close();
    }
  });

  test("a daemon the user started without SAP_WRITE (writes on) refuses the skill's call instead of running it", async () => {
    const r = await cliRoute();
    try {
      expect((await r.call(["look"], {})).code).toBe(0);
      const save = await r.call(["act", "key", "11"], prefixOf("act"));
      expect(save.code).toBe(1);
      expect(save.out).toContain("runs with other settings");
      expect(r.saves()).toBe(0);
    } finally {
      await r.close();
    }
  });
});


describe("install --skills: Claude Code's subagents", () => {
  test("the project's .claude/agents, or ~/.claude/agents with --global ($CLAUDE_CONFIG_DIR); a rerun leaves them", () => {
    const first = installAgents({ cwd, home, env: {} });
    for (const name of NAMES) expect(read(join(cwd, ".claude", "agents", `${name}.md`))).toBe(shipped(name));
    expect(first.lines).toContain(`• Claude Code subagent sap-ui-test-planner: created (${join(".claude", "agents", "sap-ui-test-planner.md")})`);
    const again = installAgents({ cwd, home, env: {} });
    expect(again.lines.every((l) => l.startsWith("✓ ") && l.includes(": unchanged ("))).toBe(true);
    installAgents({ global: true, cwd, home, env: {} });
    expect(read(join(home, ".claude", "agents", "sap-ui-test-healer.md"))).toBe(shipped("sap-ui-test-healer"));
    installAgents({ global: true, cwd, home, env: { CLAUDE_CONFIG_DIR: join(home, "cc") } });
    expect(read(join(home, "cc", "agents", "sap-ui-test-generator.md"))).toBe(shipped("sap-ui-test-generator"));
  });

  test("a file that differs is replaced with overwrite (init --force); without it is kept (init); a dry run writes nothing", () => {
    const file = join(cwd, ".claude", "agents", "sap-ui-test-planner.md");
    mkdirSync(join(cwd, ".claude", "agents"), { recursive: true });
    writeFileSync(file, "mine");
    const kept = installAgents({ cwd, home, env: {}, overwrite: false });
    expect(read(file)).toBe("mine");
    expect(kept.lines.find((l) => l.includes("sap-ui-test-planner"))).toContain("differs, kept");
    const r = installAgents({ cwd, home, env: {} });
    expect(read(file)).toBe(shipped("sap-ui-test-planner"));
    expect(r.lines.find((l) => l.includes("sap-ui-test-planner"))).toContain(": updated (");
    rmSync(join(cwd, ".claude"), { recursive: true, force: true });
    const dry = installAgents({ cwd, home, env: {}, dryRun: true });
    expect(dry.lines.length).toBe(NAMES.length);
    expect(dry.lines.every((l) => l.includes("would be created"))).toBe(true);
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
  });

  test("install and init refuse an option they do not have, with exit 2, and write nothing", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [join(ROOT, "src", "cli.ts"), ...args], { cwd, env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "" }, encoding: "utf8", timeout: 30_000 });
    // .bun is Bun's own cache and Library macOS's own folder, not the command's.
    const made = () => [cwd, home].flatMap((d) => readdirSync(d)).filter((f) => f !== ".bun" && f !== "Library");
    expect(made()).toEqual([]);
    for (const [args, said] of [
      [["install", "--skills", "--dryrun"], "Unknown option --dryrun: did you mean --dry-run?"],
      [["install", "--skills", "--dry-run=yes"], "--dry-run takes no value"],
      [["install", "--skills", "codex"], 'Unexpected "codex".'],
      [["init", "--yes", "--dry-rum"], "Unknown option --dry-rum: did you mean --dry-run?"],
      [["init", "--yes", "--help"], "Usage: sap-ui-automation init"],
    ] as const) {
      const r = run(...args);
      expect([r.status, r.stdout]).toEqual([2, ""]);
      expect(r.stderr).toContain(said);
    }
    expect(made()).toEqual([]);
  }, 60_000);

  test("the command: Claude Code gets each test agent once, as a subagent; Codex and Cursor get their skills; without --skills, the usage and exit 2", () => {
    const cli = join(ROOT, "src", "cli.ts");
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, "install", ...args], { cwd, env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "" }, encoding: "utf8", timeout: 30_000 });
    const dry = run("--skills", "--dry-run");
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("Claude Code subagent sap-ui-test-planner: would be created");
    expect(dry.stdout).toContain("Claude Code skill sap-ui-automation: would be created");
    expect(dry.stdout).not.toContain("Claude Code skill sap-ui-test-");
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
    // Codex alone: its skills, the test agents' among them; no subagent.
    expect(run("--skills", "--target", "codex").status).toBe(0);
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
    for (const name of NAMES) expect(read(join(cwd, ".agents", "skills", name, "SKILL.md"))).toBe(skillOfAgent(shipped(name)));
    const all = run("--skills", "--target", "all");
    expect(all.status).toBe(0);
    for (const name of NAMES) {
      // Claude Code: the subagent, no skill of that name.
      expect(read(join(cwd, ".claude", "agents", `${name}.md`))).toBe(shipped(name));
      expect(existsSync(join(cwd, ".claude", "skills", name))).toBe(false);
      expect(read(join(cwd, ".cursor", "rules", `${name}.mdc`))).toContain(agent(name).body);
    }
    expect(readdirSync(join(cwd, ".claude", "skills")).sort()).toEqual(shippedSkills().map((x) => x.name));
    // A file of the user's and a link of the same name are left, and named; our older copy is updated.
    const own = join(cwd, ".claude", "agents", "sap-ui-test-healer.md");
    writeFileSync(own, "my own healer\n");
    writeFileSync(join(tmp, "elsewhere.md"), "not ours\n");
    rmSync(join(cwd, ".claude", "agents", "sap-ui-test-generator.md"));
    symlinkSync(join(tmp, "elsewhere.md"), join(cwd, ".claude", "agents", "sap-ui-test-generator.md"));
    writeFileSync(join(cwd, ".claude", "agents", "sap-ui-test-planner.md"), `---\n${AGENT_MARKER}\n---\nolder\n`);
    const again = run("--skills");
    expect(again.status).toBe(0);
    expect(read(own)).toBe("my own healer\n");
    expect(read(join(tmp, "elsewhere.md"))).toBe("not ours\n");
    expect(read(join(cwd, ".claude", "agents", "sap-ui-test-planner.md"))).toBe(shipped("sap-ui-test-planner"));
    expect(again.stdout).toContain("Claude Code subagent sap-ui-test-healer: not from this package, left as it is");
    expect(again.stdout).toContain("Claude Code subagent sap-ui-test-generator: not from this package, left as it is");
    const usage = run();
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain("install --skills");
    expect(usage.stderr).not.toContain("--agents");
  }, 60_000);

  test("a link is never followed, in any mode: what it points to is left as it was", () => {
    mkdirSync(join(cwd, ".claude", "agents"), { recursive: true });
    writeFileSync(join(tmp, "mine.md"), "mine\n");
    symlinkSync(join(tmp, "mine.md"), join(cwd, ".claude", "agents", "sap-ui-test-planner.md"));
    for (const overwrite of [true, false, "ours"] as const) {
      const r = installAgents({ cwd, home, env: {}, overwrite });
      expect([overwrite, r.states["sap-ui-test-planner"]]).toEqual([overwrite, "left"]);
      expect(read(join(tmp, "mine.md"))).toBe("mine\n");
    }
  });
});

describe("setup", () => {
  const claude = () => ({ status: 0 });
  const on = (c: string) => c === "claude";
  const dir = () => join(home, ".claude", "agents");

  test("Claude Code gets the subagents in ~/.claude/agents ($CLAUDE_CONFIG_DIR); a rerun leaves them; said in the summary and in --verbose", () => {
    const r = setup({ dryRun: false, cwd, onPath: on, claude }, {}, "linux", home);
    for (const name of NAMES) expect(read(join(dir(), `${name}.md`))).toBe(shipped(name));
    expect(r.lines).toContain(`  Subagents for Claude Code installed in ${join("~", ".claude", "agents")}`);
    expect(r.lines.some((l) => l.includes("Restart your agent apps"))).toBe(true);
    const verbose = setup({ verbose: true, dryRun: false, cwd, onPath: on, claude }, {}, "linux", home);
    expect(verbose.lines.find((l) => l.startsWith("✓ Claude Code:"))).toEndWith(`; subagents up to date in ${join("~", ".claude", "agents")}.`);
    const again = setup({ dryRun: false, cwd, onPath: on, claude }, {}, "linux", home);
    expect(again.lines).toContain(`  Subagents for Claude Code up to date in ${join("~", ".claude", "agents")}`);
    expect(again.lines.some((l) => l.includes("Restart"))).toBe(false);
    setup({ dryRun: false, cwd, onPath: on, claude }, { CLAUDE_CONFIG_DIR: join(home, "cc") }, "linux", home);
    expect(existsSync(join(home, "cc", "agents", "sap-ui-test-planner.md"))).toBe(true);
  });

  test("Claude Code gets each test agent exactly once (a subagent, no skill); Codex and Cursor get the skills; a rerun leaves them", () => {
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".cursor"), { recursive: true });
    const r = setup({ verbose: true, dryRun: false, only: ["claude-code", "codex", "cursor"], cwd, onPath: on, claude }, {}, "linux", home);
    const claudeSkills = join(home, ".claude", "skills");
    const shared = join(home, ".agents", "skills");
    for (const name of NAMES) {
      const entries = [existsSync(join(claudeSkills, name)) ? "skill" : "", existsSync(join(dir(), `${name}.md`)) ? "subagent" : ""].filter(Boolean);
      expect([name, entries]).toEqual([name, ["subagent"]]);
      // Codex and Cursor read ~/.agents/skills: the skill made from the subagent's file, a copy of ours.
      expect(read(join(shared, name, "SKILL.md"))).toBe(skillOfAgent(shipped(name)));
      expect(existsSync(join(shared, name, ".sap-ui-automation"))).toBe(true);
    }
    expect(readdirSync(claudeSkills).sort()).toEqual(shippedSkills().map((x) => x.name));
    expect(r.lines.find((l) => l.startsWith("✓ Claude Code:"))).toEndWith(`skills linked in ${join("~", ".claude", "skills")} → ${join("~", ".agents", "skills")}; subagents installed in ${join("~", ".claude", "agents")}.`);
    expect(r.lines.find((l) => l.startsWith("✓ Codex:"))).toEndWith(`skills installed in ${join("~", ".agents", "skills")}.`);
    const again = setup({ verbose: true, dryRun: false, only: ["claude-code", "codex", "cursor"], cwd, onPath: on, claude }, {}, "linux", home);
    expect(again.lines.find((l) => l.startsWith("✓ Codex:"))).toEndWith(`skills up to date in ${join("~", ".agents", "skills")}.`);
    expect(again.lines.some((l) => l.includes("Restart"))).toBe(false);
    // An older copy of a made skill is updated; one of the user's is left.
    writeFileSync(join(shared, "sap-ui-test-healer", "SKILL.md"), "older");
    rmSync(join(shared, "sap-ui-test-planner"), { recursive: true });
    mkdirSync(join(shared, "sap-ui-test-planner"));
    writeFileSync(join(shared, "sap-ui-test-planner", "SKILL.md"), "---\nname: sap-ui-test-planner\n---\nmine\n");
    const update = setup({ verbose: true, dryRun: false, only: ["codex"], cwd, onPath: none }, {}, "linux", home);
    expect(read(join(shared, "sap-ui-test-healer", "SKILL.md"))).toBe(skillOfAgent(shipped("sap-ui-test-healer")));
    expect(read(join(shared, "sap-ui-test-planner", "SKILL.md"))).toBe("---\nname: sap-ui-test-planner\n---\nmine\n");
    expect(update.lines.find((l) => l.startsWith("✓ Codex:"))).toContain(`skill sap-ui-test-healer updated in ${join("~", ".agents", "skills")}`);
  });

  test("Claude Code's skills folder linked to ~/.agents/skills: the test agents are skills there, so no subagent; said", () => {
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    mkdirSync(join(home, ".claude"), { recursive: true });
    symlinkSync(join(home, ".agents", "skills"), join(home, ".claude", "skills"));
    const r = setup({ dryRun: false, only: ["claude-code", "codex"], cwd, onPath: on, claude }, {}, "linux", home);
    for (const name of NAMES) {
      const entries = [existsSync(join(home, ".claude", "skills", name, "SKILL.md")) ? "skill" : "", existsSync(join(dir(), `${name}.md`)) ? "subagent" : ""].filter(Boolean);
      expect([name, entries]).toEqual([name, ["skill"]]);
    }
    const at = r.lines.findIndex((l) => l.startsWith("! Claude Code's skills folder"));
    expect(r.lines[at]).toBe(`! Claude Code's skills folder ${join("~", ".claude", "skills")} is the same place as another agent's, so it has the test agents as skills; they were not added as its subagents too. For the subagents (the planner with its read-only tool list), make ${join("~", ".claude", "skills")} a folder of its own, then run setup again.`);
    expect(r.failed).toBe(0);
  });

  test("the other way: Gemini CLI's skills folder linked to Claude Code's still gets the test agents' skills, and Claude Code no subagent", () => {
    mkdirSync(join(home, ".gemini"), { recursive: true });
    writeFileSync(join(home, ".gemini", "settings.json"), "{}");
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    symlinkSync(join(home, ".claude", "skills"), join(home, ".gemini", "skills"));
    const r = setup({ dryRun: false, only: ["claude-code", "gemini-cli"], cwd, onPath: on, claude }, {}, "linux", home);
    for (const name of NAMES) expect(read(join(home, ".gemini", "skills", name, "SKILL.md"))).toBe(skillOfAgent(shipped(name)));
    expect(existsSync(dir())).toBe(false);
    expect(r.lines.some((l) => l.startsWith("! Claude Code's skills folder"))).toBe(true);
  });

  test("Claude Code alone keeps the test agents' skills that an earlier setup put in ~/.agents/skills up to date", () => {
    mkdirSync(join(home, ".codex"), { recursive: true });
    setup({ dryRun: false, only: ["codex"], cwd, onPath: none }, {}, "linux", home);
    const file = join(home, ".agents", "skills", "sap-ui-test-healer", "SKILL.md");
    writeFileSync(file, "older");
    setup({ dryRun: false, only: ["claude-code"], cwd, onPath: on, claude }, {}, "linux", home);
    expect(read(file)).toBe(skillOfAgent(shipped("sap-ui-test-healer")));
    // Claude Code itself: the subagents, no skill.
    expect(readdirSync(join(home, ".claude", "skills")).filter((n) => NAMES.includes(n))).toEqual([]);
    expect(existsSync(join(dir(), "sap-ui-test-healer.md"))).toBe(true);
  });

  test("Claude Code alone: no test agent's skill is written anywhere, the subagents are", () => {
    setup({ dryRun: false, cwd, onPath: on, claude }, {}, "linux", home);
    expect(existsSync(join(dir(), "sap-ui-test-planner.md"))).toBe(true);
    expect(readdirSync(join(home, ".agents", "skills")).filter((n) => NAMES.includes(n))).toEqual([]);
    expect(readdirSync(join(home, ".claude", "skills")).filter((n) => NAMES.includes(n))).toEqual([]);
  });

  test("an older copy of ours (its marker in another wording) is updated; a file of the user's, or a link, of the same name is left and named", () => {
    mkdirSync(dir(), { recursive: true });
    writeFileSync(join(dir(), "sap-ui-test-planner.md"), "---\nname: sap-ui-test-planner\n# Shipped by sap-ui-automation: an older sentence.\n---\nolder\n");
    writeFileSync(join(dir(), "sap-ui-test-healer.md"), "---\nname: sap-ui-test-healer\n---\nmy own healer\n");
    writeFileSync(join(tmp, "elsewhere.md"), `${AGENT_MARKER}\n`);
    symlinkSync(join(tmp, "elsewhere.md"), join(dir(), "sap-ui-test-generator.md"));
    const r = setup({ dryRun: false, cwd, onPath: on, claude }, {}, "linux", home);
    expect(read(join(dir(), "sap-ui-test-planner.md"))).toBe(shipped("sap-ui-test-planner"));
    expect(read(join(dir(), "sap-ui-test-healer.md"))).toBe("---\nname: sap-ui-test-healer\n---\nmy own healer\n");
    expect(lstatSync(join(dir(), "sap-ui-test-generator.md")).isSymbolicLink()).toBe(true);
    expect(read(join(tmp, "elsewhere.md"))).toBe(`${AGENT_MARKER}\n`);
    expect(r.lines).toContain(`  Subagents for Claude Code updated in ${join("~", ".claude", "agents")}`);
    expect(r.lines).toContain("Needs your attention");
    const at = r.lines.indexOf("! Subagents of the same name not from this package, left as they are:");
    expect(at).toBeGreaterThan(0);
    expect(r.lines[at + 1]).toBe(`    ${join("~", ".claude", "agents")}: sap-ui-test-generator.md, sap-ui-test-healer.md`);
  });

  test("a folder that cannot hold them is said, with what to check, and counted as failed; nothing is thrown", () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(dir(), "a file where the folder should be");
    const r = setup({ dryRun: false, cwd, onPath: on, claude }, {}, "linux", home);
    expect(r.failed).toBe(1);
    const at = r.lines.findIndex((l) => l.startsWith("✗ Claude Code's subagents could not be written in"));
    expect(r.lines[at]).toBe(`✗ Claude Code's subagents could not be written in ${join("~", ".claude", "agents")}: check that it is a folder you can write to, then run setup again.`);
    expect(r.lines[at + 1]).toStartWith("    sap-ui-test-generator.md: ");
    // The skills still went in.
    expect(existsSync(join(home, ".claude", "skills", "sap-ui-automation", "SKILL.md"))).toBe(true);
    const i = installAgents({ global: true, cwd, home, env: {} });
    expect(i.lines.length).toBe(NAMES.length);
    expect(i.lines.every((l) => l.startsWith("✗ Claude Code subagent ") && l.includes("could not be written"))).toBe(true);
  });

  test("a package without plugin/agents/ says so, as install --skills does without skills", () => {
    const r = installAgents({ cwd, home, env: {}, root: tmp });
    expect(r.lines).toEqual([`✗ Claude Code subagents: none found in ${join(tmp, "plugin", "agents")}.`]);
    expect(r.states).toEqual({});
  });

  test("none without Claude Code, with --no-skills, or when its server could not be added; a dry run writes none", () => {
    mkdirSync(join(home, ".codex"), { recursive: true });
    setup({ dryRun: false, only: ["codex"], cwd, onPath: none }, {}, "linux", home);
    expect(existsSync(dir())).toBe(false);
    setup({ dryRun: false, cwd, onPath: on, claude, skills: false }, {}, "linux", home);
    expect(existsSync(dir())).toBe(false);
    // Named, but no claude command: the server is not added, so neither are the skills or the subagents.
    setup({ dryRun: false, only: ["claude-code"], cwd, onPath: none }, {}, "linux", home);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    const dry = setup({ dryRun: true, cwd, onPath: on, claude }, {}, "linux", home);
    expect(dry.lines).toContain(`  Subagents for Claude Code would be installed in ${join("~", ".claude", "agents")}`);
    expect(existsSync(dir())).toBe(false);
    // --no-mcp: the skills only, and the subagents with them.
    setup({ dryRun: false, cwd, onPath: on, claude, mcp: false }, {}, "linux", home);
    expect(existsSync(join(dir(), "sap-ui-test-planner.md"))).toBe(true);
  });
});
