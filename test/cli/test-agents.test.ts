/**
 * SAP-45: the test agents (planner, generator, healer). Each is a skill (skills/<name>/SKILL.md, for every agent
 * setup knows) and a Claude Code subagent (agents/<name>.md: the same text with a tool list), which the plugin reads
 * from agents/, `install --agents` copies into a project and setup into ~/.claude/agents. No model runs here: the
 * files are checked, their names, tools and commands against the server and the CLI, and where they are installed.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setup } from "../../src/cli/setup.js";
import { packageRoot, shippedSkills } from "../../src/cli/skills.js";
import { AGENT_MARKER, installAgents, shippedAgents } from "../../src/cli/subagents.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { NO_WORKAROUND } from "../../src/runner/error-context.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const ROOT = packageRoot();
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
const skill = (name: string) => parse(read(join(ROOT, "skills", name, "SKILL.md")));
const agent = (name: string) => parse(read(join(ROOT, "agents", `${name}.md`)));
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
  test("three skills and three subagents of the same names; each subagent is its skill with a tool list", () => {
    expect(shippedSkills().map((s) => s.name)).toEqual(expect.arrayContaining(NAMES));
    expect(shippedAgents().map((a) => a.name)).toEqual(NAMES);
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
      // The subagent: the skill's name, description and text, a tool list, and the line that makes it this package's.
      expect(a.front.name).toBe(name);
      expect(a.front.description).toBe(s.front.description as string);
      expect(a.body).toBe(s.body);
      expect(Object.keys(a.front).sort()).toEqual(["description", "name", "tools"]);
      expect(a.comments).toEqual([AGENT_MARKER]);
    }
  });

  test("the planner has no tool that sends SAP an action: only tools the server marks read-only, and no shell", async () => {
    const server = await serverTools();
    // Not vacuous: the server marks sap_act as acting, and its read tools as read-only.
    expect(server.get("sap_act")).toBe(false);
    expect(["sap_sessions", "sap_use", "sap_look"].map((t) => server.get(t))).toEqual([true, true, true]);
    const planner = tools("sap-ui-test-planner");
    const sap = (prefix: string) => planner.filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length)).sort();
    expect(sap(SERVER)).toEqual(["sap_look", "sap_sessions", "sap_use"]);
    // The same tools under the plugin's name; no other server, no wildcard.
    expect(sap(PLUGIN)).toEqual(sap(SERVER));
    expect(planner.filter((t) => t.startsWith("mcp__") && !t.startsWith(SERVER) && !t.startsWith(PLUGIN))).toEqual([]);
    for (const t of sap(SERVER)) expect([t, server.get(t)]).toEqual([t, true]);
    // A shell could run the CLI's act (or put SAP_WRITE=on in front of a command); an agent could hand the work on.
    expect(planner).not.toContain("Bash");
    expect(planner).not.toContain("Agent");
    expect(planner).toEqual(expect.arrayContaining(["Read", "Write"]));
  });

  test("the other way: the generator and the healer act, through the server and its guard (every tool of it, and the CLI)", () => {
    for (const name of ["sap-ui-test-generator", "sap-ui-test-healer"]) {
      expect(tools(name)).toEqual(expect.arrayContaining([`${SERVER}*`, `${PLUGIN}*`, "Bash", "Read", "Edit"]));
    }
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
    const recordHelp = read(join(ROOT, "src", "record", "tools.ts"));
    for (const name of NAMES) {
      const body = skill(name).body;
      for (const [, cmd] of body.matchAll(/`sap-ui-automation ([a-z-]+)/g)) expect([name, cmd, docs.includes(`sap-ui-automation ${cmd}`)]).toEqual([name, cmd, true]);
      for (const [flag] of body.matchAll(/--[a-z][a-z-]+/g)) expect([name, flag, docs.includes(flag)]).toEqual([name, flag, true]);
      for (const [tool] of body.matchAll(/\bsap_[a-z_]+/g)) expect([name, tool, known.has(tool)]).toEqual([name, tool, true]);
      for (const [, op] of body.matchAll(/"op":"([a-z]+)"/g)) expect([name, op, recordHelp.includes(`{"op":"${op}"`)]).toEqual([name, op, true]);
      for (const [, other] of body.matchAll(/`(sap-ui-[a-z-]+)` skill/g)) expect(shippedSkills().map((s) => s.name)).toContain(other as string);
    }
  });

  test("the plugin reads agents/ and skills/ at its root, and the npm package ships agents/", () => {
    const market = JSON.parse(read(join(ROOT, ".claude-plugin", "marketplace.json"))) as { plugins: { source: string }[] };
    expect(market.plugins[0]?.source).toBe("./");
    for (const name of NAMES) {
      expect(existsSync(join(ROOT, "agents", `${name}.md`))).toBe(true);
      expect(existsSync(join(ROOT, "skills", name, "SKILL.md"))).toBe(true);
    }
    const pkg = JSON.parse(read(join(ROOT, "package.json"))) as { files: string[] };
    expect(pkg.files).toContain("agents");
    expect(pkg.files).toContain("skills");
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
const shipped = (name: string) => read(join(ROOT, "agents", `${name}.md`));

describe("install --agents", () => {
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

  test("a file that differs is replaced, as install --skills does; without overwrite it is kept; a dry run writes nothing", () => {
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

  test("the command: install --agents (alone or with --skills); without either, the usage names both and exits 2", () => {
    const cli = join(ROOT, "src", "cli.ts");
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, "install", ...args], { cwd, env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "" }, encoding: "utf8", timeout: 30_000 });
    const agents = run("--agents", "--dry-run");
    expect(agents.status).toBe(0);
    expect(agents.stdout).toContain("Claude Code subagent sap-ui-test-planner: would be created");
    expect(agents.stdout).not.toContain("Claude Code skill ");
    const both = run("--skills", "--agents");
    expect(both.status).toBe(0);
    expect(existsSync(join(cwd, ".claude", "agents", "sap-ui-test-healer.md"))).toBe(true);
    expect(existsSync(join(cwd, ".claude", "skills", "sap-ui-test-healer", "SKILL.md"))).toBe(true);
    const usage = run();
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain("install --skills");
    expect(usage.stderr).toContain("--agents");
  }, 60_000);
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
    expect(existsSync(join(home, ".agents", "skills", "sap-ui-test-planner", "SKILL.md"))).toBe(true);
    const i = installAgents({ global: true, cwd, home, env: {} });
    expect(i.lines.length).toBe(NAMES.length);
    expect(i.lines.every((l) => l.startsWith("✗ Claude Code subagent ") && l.includes("could not be written"))).toBe(true);
  });

  test("a package without agents/ says so, as install --skills does without skills", () => {
    const r = installAgents({ cwd, home, env: {}, root: tmp });
    expect(r.lines).toEqual([`✗ Claude Code subagents: none found in ${join(tmp, "agents")}.`]);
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
