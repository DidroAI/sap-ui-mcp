/**
 * SAP-228: `setup --read-only` writes SAP_WRITE=off into the entry of every agent setup writes one for
 * (claude mcp add, Codex's TOML, each JSON shape, Goose's YAML); an entry of ours without it gets it,
 * an entry that sets SAP_WRITE=on is left and named. The picker asks; without the flag nothing changes.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, type Ctx } from "../../src/cli/agents.js";
import { parseSetupArgs, setup, setupCommand } from "../../src/cli/setup.js";

let root: string;
let home: string;
let cwd: string;
const none = () => false;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sap-readonly-"));
  home = join(root, "home");
  cwd = join(root, "proj");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Claude Desktop has a config on macOS and Windows only. */
const platformOf = (id: string): NodeJS.Platform => (id === "claude-desktop" ? "darwin" : "linux");
const ctx = (platform: NodeJS.Platform): Ctx => ({ home, cwd, env: {}, platform, has: none });

/** The env of our entry in a JSON config, by its key path and env key. */
function jsonEnv(file: string, key: string[], envKey: string): Record<string, string> | undefined {
  let at: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, ""));
  for (const k of key) at = (at as Record<string, unknown> | undefined)?.[k];
  // OpenCode's older form keeps the servers under "mcp" directly.
  const entry = ((at as Record<string, unknown> | undefined)?.["sap-ui-automation"] ?? undefined) as Record<string, unknown> | undefined;
  return entry?.[envKey] as Record<string, string> | undefined;
}

describe("setup --read-only", () => {
  test("the flag is read", () => {
    expect(parseSetupArgs(["--read-only"])).toMatchObject({ readOnly: true });
    expect(parseSetupArgs([])).toMatchObject({ readOnly: false });
  });

  for (const agent of AGENTS.filter((a) => a.mcp)) {
    test(`${agent.id}: a new entry has SAP_WRITE=off; the Writes block says read-only`, () => {
      const platform = platformOf(agent.id);
      const target = agent.mcp?.(ctx(platform));
      expect(target).toBeDefined();
      if (!target) return;
      const calls: string[][] = [];
      const claude = (args: string[]) => (calls.push(args), { status: args[1] === "add" ? 0 : 1 });
      const r = setup({ dryRun: false, only: [agent.id], cwd, onPath: (c) => c === "claude", claude, skills: false, readOnly: true }, {}, platform, home);
      expect(r.failed).toBe(0);
      if (target.kind === "claude") {
        const add = calls.find((a) => a[1] === "add") ?? [];
        expect(add.slice(add.indexOf("-e"), add.indexOf("-e") + 2)).toEqual(["-e", "SAP_WRITE=off"]);
      } else if (target.kind === "toml") {
        expect(readFileSync(target.file, "utf8")).toContain('env = { SAP_WRITE = "off" }');
      } else if (target.kind === "yaml") {
        expect(readFileSync(target.file, "utf8")).toContain('envs: { SAP_WRITE: "off" }');
      } else {
        const envKey = target.shape === "opencode" ? "environment" : "env";
        expect(jsonEnv(target.file, target.key, envKey)).toEqual({ SAP_WRITE: "off" });
      }
      expect(r.lines).toContain(`  • ${agent.short ?? agent.name}  off (SAP_WRITE=off): read-only`);
    });
  }

  test("without the flag the entry is as today: no SAP_WRITE", () => {
    const r = setup({ dryRun: false, only: ["cursor"], cwd, onPath: none, skills: false }, {}, "linux", home);
    expect(r.failed).toBe(0);
    expect(JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers["sap-ui-automation"].env).toBeUndefined();
  });

  test("an entry of ours without SAP_WRITE gets it (JSON, TOML); with --extension both go in", () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    const cursor = join(home, ".cursor", "mcp.json");
    const codex = join(home, ".codex", "config.toml");
    writeFileSync(cursor, JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx", args: ["-y", "sap-ui-automation"] } } }, null, 2));
    writeFileSync(codex, '[mcp_servers.sap-ui-automation]\ncommand = "npx"\nargs = ["-y", "sap-ui-automation"]\n');
    const r = setup({ dryRun: false, only: ["cursor", "codex"], cwd, onPath: none, skills: false, readOnly: true }, {}, "linux", home);
    expect(r.changed).toBe(2);
    expect(r.lines).toContain("  Server set to read-only for Codex and Cursor");
    expect(JSON.parse(readFileSync(cursor, "utf8")).mcpServers["sap-ui-automation"].env).toEqual({ SAP_WRITE: "off" });
    expect(readFileSync(codex, "utf8")).toContain('env = { SAP_WRITE = "off" }');
    expect(r.lines).toContain("  • Codex, Cursor  off (SAP_WRITE=off): read-only");

    writeFileSync(cursor, JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx" } } }));
    const both = setup({ dryRun: false, only: ["cursor"], cwd, onPath: none, skills: false, readOnly: true, extension: true, installHelper: () => ({ hostDir: "/h", launcher: "/h/x", registered: ["x"] }) }, {}, "linux", home);
    expect(both.lines).toContain("  Server switched to the extension and set to read-only for Cursor");
    expect(JSON.parse(readFileSync(cursor, "utf8")).mcpServers["sap-ui-automation"].env).toEqual({ SAP_BROWSER: "extension", SAP_WRITE: "off" });
  });

  test("an entry that sets SAP_WRITE=on is left as it is and named, with what to change", () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    const cursor = join(home, ".cursor", "mcp.json");
    const before = JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx", env: { SAP_WRITE: "on" } } } });
    writeFileSync(cursor, before);
    const r = setup({ dryRun: false, only: ["cursor"], cwd, onPath: none, skills: false, readOnly: true }, {}, "linux", home);
    expect(readFileSync(cursor, "utf8")).toBe(before);
    expect(r.lines).toContain("! Entries without SAP_WRITE=off that setup does not change:");
    expect(r.lines).toContain(`    Cursor: its entry sets SAP_WRITE="on"; set it to "off" in ${join("~", ".cursor", "mcp.json")}`);
    expect(r.lines).toContain("  • Cursor  on (SAP_WRITE=on)");
    expect(r.writesOn).toBe(1);
  });

  test("--extension --read-only: an entry with another SAP_BROWSER still gets SAP_WRITE=off; only SAP_BROWSER is named", () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    const cursor = join(home, ".cursor", "mcp.json");
    const codex = join(home, ".codex", "config.toml");
    writeFileSync(cursor, JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx", env: { SAP_BROWSER: "launch" } } } }, null, 2));
    writeFileSync(codex, '[mcp_servers.sap-ui-automation]\ncommand = "npx"\nenv = { SAP_BROWSER = "launch" }\n');
    const r = setup({ dryRun: false, only: ["cursor", "codex"], cwd, onPath: none, skills: false, readOnly: true, extension: true, installHelper: () => ({ hostDir: "/h", launcher: "/h/x", registered: ["x"] }) }, {}, "linux", home);
    expect(JSON.parse(readFileSync(cursor, "utf8")).mcpServers["sap-ui-automation"].env).toEqual({ SAP_BROWSER: "launch", SAP_WRITE: "off" });
    expect(readFileSync(codex, "utf8")).toContain('env = { SAP_BROWSER = "launch", SAP_WRITE = "off" }');
    expect(r.lines).toContain(`    Cursor: its entry sets SAP_BROWSER="launch"; set it to "extension" in ${join("~", ".cursor", "mcp.json")}`);
    expect(r.lines).toContain(`    Codex: its entry sets SAP_BROWSER="launch"; set it to "extension" in ${join("~", ".codex", "config.toml")}`);
    expect(r.lines).toContain("  • Codex, Cursor  off (SAP_WRITE=off): read-only");
    expect(r.writesOn).toBe(0);
    // The summary says what was set in each entry, not what the flags asked for (0.9.0 hunt: "switched to the
    // extension" for an entry that only got SAP_WRITE=off, then listed as "without ... SAP_WRITE=off").
    expect(r.lines).toContain("  Server set to read-only for Codex and Cursor");
    expect(r.lines.join("\n")).not.toContain("switched to the extension");
    expect(r.lines).toContain("! Entries without SAP_BROWSER=extension that setup does not change:");
    expect(r.lines.join("\n")).not.toContain("Entries without SAP_BROWSER=extension and SAP_WRITE=off");
  });

  test("the summary names per entry what was set: one switched and read-only, one read-only only", () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx" } } }, null, 2));
    writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.sap-ui-automation]\ncommand = "npx"\nenv = { SAP_BROWSER = "launch" }\n');
    const opts = { only: ["cursor", "codex"], cwd, onPath: none, skills: false, readOnly: true, extension: true, installHelper: () => ({ hostDir: "/h", launcher: "/h/x", registered: ["x"] }) };
    const dry = setup({ ...opts, dryRun: true }, {}, "linux", home);
    expect(dry.lines).toContain("  Server would be set to read-only for Codex, would be switched to the extension and set to read-only for Cursor");
    const r = setup({ ...opts, dryRun: false }, {}, "linux", home);
    expect(r.lines).toContain("  Server set to read-only for Codex, switched to the extension and set to read-only for Cursor");
    // Only the entry that keeps another value is named, with the one variable it lacks.
    const at = r.lines.indexOf("! Entries without SAP_BROWSER=extension that setup does not change:");
    expect(at).toBeGreaterThan(-1);
    expect(r.lines[at + 1]).toBe(`    Codex: its entry sets SAP_BROWSER="launch"; set it to "extension" in ${join("~", ".codex", "config.toml")}`);
    expect(r.lines[at + 2]?.startsWith("    ")).not.toBe(true);
  });

  test("entries that lack different variables are named apart, each with what it lacks", () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx", env: { SAP_WRITE: "on" } } } }, null, 2));
    writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.sap-ui-automation]\ncommand = "npx"\nenv = { SAP_BROWSER = "launch", SAP_WRITE = "on" }\n');
    const r = setup({ dryRun: false, only: ["cursor", "codex"], cwd, onPath: none, skills: false, readOnly: true, extension: true, installHelper: () => ({ hostDir: "/h", launcher: "/h/x", registered: ["x"] }) }, {}, "linux", home);
    expect(r.lines).toContain("  Server already there for 1, switched to the extension for Cursor");
    const both = r.lines.indexOf("! Entries without SAP_BROWSER=extension and SAP_WRITE=off that setup does not change:");
    const write = r.lines.indexOf("! Entries without SAP_WRITE=off that setup does not change:");
    expect(r.lines[both + 1]).toStartWith("    Codex: its entry sets SAP_BROWSER=\"launch\"");
    expect(r.lines[write + 1]).toStartWith("    Cursor: its entry sets SAP_WRITE=\"on\"");
  });

  test("--extension --read-only: SAP_WRITE=on blocks neither SAP_BROWSER nor the Writes block's truth", () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    const cursor = join(home, ".cursor", "mcp.json");
    writeFileSync(cursor, JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx", env: { SAP_WRITE: "on" } } } }, null, 2));
    const r = setup({ dryRun: false, only: ["cursor"], cwd, onPath: none, skills: false, readOnly: true, extension: true, installHelper: () => ({ hostDir: "/h", launcher: "/h/x", registered: ["x"] }) }, {}, "linux", home);
    expect(JSON.parse(readFileSync(cursor, "utf8")).mcpServers["sap-ui-automation"].env).toEqual({ SAP_WRITE: "on", SAP_BROWSER: "extension" });
    expect(r.lines).toContain(`    Cursor: its entry sets SAP_WRITE="on"; set it to "off" in ${join("~", ".cursor", "mcp.json")}`);
    expect(r.lines).toContain("  • Cursor  on (SAP_WRITE=on)");
    expect(r.writesOn).toBe(1);
  });

  test("--yes --read-only exits 1 when an agent keeps writes on, 0 when every entry is read-only", async () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    const cursor = join(home, ".cursor", "mcp.json");
    const run = (args: string[]) => setupCommand(args, { out: () => {}, tty: false, home, env: {}, platform: "linux", options: { cwd, onPath: none, skills: false, only: ["cursor"] } });
    writeFileSync(cursor, JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx", env: { SAP_WRITE: "on" } } } }));
    expect(await run(["cursor", "--yes", "--read-only"])).toBe(1);
    expect(await run(["cursor", "--yes"])).toBe(0);
    writeFileSync(cursor, JSON.stringify({ mcpServers: { "sap-ui-automation": { command: "npx" } } }));
    expect(await run(["cursor", "--yes", "--read-only"])).toBe(0);
    expect(await run(["cursor", "--yes", "--read-only"])).toBe(0);
  });

  test("Claude Code: an entry that is not setup's own keeps writes on under --read-only, and the run exits 1", async () => {
    const other = "sap-ui-automation:\n  Scope: User config (available in all your projects)\n  Status: ✓ Connected\n  Type: stdio\n  Command: npx\n  Args: -y sap-ui-automation\n  Environment:\n    SAP_SYSTEM=ABC\n\nTo remove this server, run: claude mcp remove \"sap-ui-automation\" -s user\n";
    const claude = (args: string[]) => ({ status: args[1] === "get" ? (args[2] === "sap-ui-automation" ? 0 : 1) : 0, stdout: args[1] === "get" ? other : "" });
    const r = setup({ dryRun: false, only: ["claude-code"], cwd, onPath: (c) => c === "claude", claude, skills: false, readOnly: true }, {}, "linux", home);
    expect(r.failed).toBe(0);
    expect(r.writesOn).toBe(1);
    const code = await setupCommand(["claude-code", "--yes", "--read-only"], { out: () => {}, tty: false, home, env: {}, platform: "linux", options: { cwd, onPath: (c) => c === "claude", claude, skills: false } });
    expect(code).toBe(1);
  });

  test("Claude Code: setup's own entry is added again with SAP_WRITE=off; another entry gets the command to run", () => {
    const own = "sap-ui-automation:\n  Scope: User config (available in all your projects)\n  Status: ✓ Connected\n  Type: stdio\n  Command: npx\n  Args: -y --prefer-offline sap-ui-automation\n  Environment:\n\nTo remove this server, run: claude mcp remove \"sap-ui-automation\" -s user\n";
    const calls: string[][] = [];
    const claude = (args: string[]) => (calls.push(args), { status: args[1] === "get" ? (args[2] === "sap-ui-automation" ? 0 : 1) : 0, stdout: args[1] === "get" ? own : "" });
    const r = setup({ dryRun: false, only: ["claude-code"], cwd, onPath: (c) => c === "claude", claude, skills: false, readOnly: true }, {}, "linux", home);
    expect(calls.find((a) => a[1] === "add")).toEqual(["mcp", "add", "sap-ui-automation", "--scope", "user", "-e", "SAP_WRITE=off", "--", "npx", "-y", "--prefer-offline", "sap-ui-automation"]);
    expect(r.lines).toContain("  • Claude Code  off (SAP_WRITE=off): read-only");
  });

  test("the picker asks after the agents; ticked: read-only; --read-only or --yes: not asked", async () => {
    mkdirSync(join(home, ".cursor"), { recursive: true });
    const run = async (args: string[], answer: boolean | undefined) => {
      const out: string[] = [];
      let asked = 0;
      const code = await setupCommand(args, {
        out: (l) => out.push(l),
        tty: true,
        pick: async () => ["cursor"],
        askReadOnly: async () => (asked++, answer),
        home,
        env: {},
        platform: "linux",
        options: { cwd, onPath: none, skills: false },
      });
      return { code, out, asked };
    };
    const cursor = join(home, ".cursor", "mcp.json");
    const on = await run([], false);
    expect(on.asked).toBe(1);
    expect(JSON.parse(readFileSync(cursor, "utf8")).mcpServers["sap-ui-automation"].env).toBeUndefined();
    rmSync(cursor);
    const off = await run([], true);
    expect(off.out[1]).toBe("✓ read-only (SAP_WRITE=off)");
    expect(JSON.parse(readFileSync(cursor, "utf8")).mcpServers["sap-ui-automation"].env).toEqual({ SAP_WRITE: "off" });
    rmSync(cursor);
    const cancelled = await run([], undefined);
    expect(cancelled.code).toBe(1);
    expect(cancelled.out).toContain("Cancelled; nothing changed.");
    expect(existsSync(cursor)).toBe(false);
    expect((await run(["--read-only"], false)).asked).toBe(0);
    expect(JSON.parse(readFileSync(cursor, "utf8")).mcpServers["sap-ui-automation"].env).toEqual({ SAP_WRITE: "off" });
    expect((await run(["--yes", "--dry-run"], false)).asked).toBe(0);
    expect((await run(["--no-mcp"], false)).asked).toBe(0);
  });
});
