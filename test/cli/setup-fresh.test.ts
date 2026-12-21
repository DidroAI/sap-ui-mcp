/**
 * Setup failures found on fresh machines (setup 0.7.1, 2026-12-12; Linear SAP-91..95):
 * PowerShell blocks npx, no registry means no server, VS Code never found, Claude Code and
 * Goose left behind by --extension, a UTF-8 BOM read as bad JSON.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, type Ctx, detectAgents } from "../../src/cli/agents.js";
import { gooseCommand, jsonCommand, setGooseEnv } from "../../src/cli/mcp-config.js";
import { codexCommand, launchCommand, setup } from "../../src/cli/setup.js";

let root: string;
let home: string;
let cwd: string;
const none = () => false;
const read = (p: string) => readFileSync(p, "utf8");
const BOM = "\uFEFF";
const helper = () => ({ hostDir: "/h", launcher: "/h/x", registered: ["x"] });
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ home, cwd, env: {}, platform: "linux", has: none, ...over });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sap-fresh-"));
  home = join(root, "home");
  cwd = join(root, "proj");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// As if run by npx: the entry's command is then npx.
const viaNpx = <T>(f: () => T): T => {
  const was = process.argv[1];
  process.argv[1] = "/x/_npx/1/node_modules/sap-ui-automation/dist/cli.js";
  try {
    return f();
  } finally {
    process.argv[1] = was as string;
  }
};

describe("SAP-92: the server starts without the npm registry", () => {
  test("npx entries use the cache first (--prefer-offline)", () => {
    expect(launchCommand("/home/u/.npm/_npx/abc/node_modules/sap-ui-automation/dist/cli.js", "linux", false, "/usr/bin/node")).toEqual(["npx", "-y", "--prefer-offline", "sap-ui-automation"]);
    expect(launchCommand("C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\x\\cli.js", "win32", false, "node.exe")).toEqual(["cmd", "/c", "npx", "-y", "--prefer-offline", "sap-ui-automation"]);
  });

  test("what setup writes carries it", () => {
    mkdirSync(join(home, ".cursor"));
    viaNpx(() => setup({ dryRun: false, only: ["cursor"], cwd, onPath: none, skills: false }, {}, "linux", home));
    expect(JSON.parse(read(join(home, ".cursor", "mcp.json"))).mcpServers["sap-ui-automation"]).toEqual({ command: "npx", args: ["-y", "--prefer-offline", "sap-ui-automation"] });
  });

  test("the entry's command is read from each config form", () => {
    expect(jsonCommand('{"mcpServers":{"sap-ui-automation":{"command":"npx","args":["-y","sap-ui-automation"]}}}', ["mcpServers"], false)).toEqual(["npx", "-y", "sap-ui-automation"]);
    expect(jsonCommand('{"mcp":{"sap-ui-automation":{"type":"local","command":["npx","-y","sap-ui-automation"]}}}', ["mcp"], true, true)).toEqual(["npx", "-y", "sap-ui-automation"]);
    expect(jsonCommand('{"mcpServers":{"sap-ui-automation":{"command":"npx","args":[1]}}}', ["mcpServers"], false)).toBeUndefined();
    expect(codexCommand('[mcp_servers.sap-ui-automation]\ncommand = "cmd"\nargs = ["/c", \'npx\', "-y", "sap-ui-automation"] # x\n[other]\n')).toEqual(["cmd", "/c", "npx", "-y", "sap-ui-automation"]);
    expect(codexCommand('[mcp_servers.sap-ui-automation]\ncommand = "sap-ui-automation"\n')).toEqual(["sap-ui-automation"]);
    expect(codexCommand("[mcp_servers.sap-ui-automation]\ncommand = npx\n")).toBeUndefined();
    expect(gooseCommand('extensions:\n  sap-ui-automation:\n    cmd: "npx"\n    args: ["-y", "sap-ui-automation"]\n')).toEqual(["npx", "-y", "sap-ui-automation"]);
    expect(gooseCommand("extensions:\n  sap-ui-automation:\n    cmd: npx\n    args:\n      - -y\n      - sap-ui-automation\n    envs: {}\n")).toEqual(["npx", "-y", "sap-ui-automation"]);
    expect(gooseCommand("extensions:\n  sap-ui-automation:\n    nested:\n      cmd: x\n")).toBeUndefined();
  });

  test("an entry an earlier setup wrote, without --prefer-offline, is named with what to do", () => {
    const cursor = join(home, ".cursor", "mcp.json");
    mkdirSync(join(home, ".cursor"));
    writeFileSync(cursor, '{\n  "mcpServers": {\n    "sap-ui-automation": { "command": "npx", "args": ["-y", "sap-ui-automation"] }\n  }\n}\n');
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.sap-ui-automation]\ncommand = "cmd"\nargs = ["/c", "npx", "-y", "sap-ui-automation"]\n');
    mkdirSync(join(home, ".config", "goose"), { recursive: true });
    writeFileSync(join(home, ".config", "goose", "config.yaml"), 'extensions:\n  sap-ui-automation:\n    cmd: "npx"\n    args: ["-y", "sap-ui-automation"]\n    envs: {}\n');
    const claude = (args: string[]) =>
      args[1] === "get" && args[2] === "sap-ui-automation" ? { status: 0, stdout: "sap-ui-automation:\n  Command: npx\n  Args: -y sap-ui-automation\n\nTo remove this server, run: claude mcp remove sap-ui-automation -s user\n" } : { status: 1 };
    const r = setup({ dryRun: false, only: ["claude-code", "cursor", "codex", "goose"], cwd, onPath: (c) => c === "claude", claude, skills: false }, {}, "linux", home);
    expect(r.changed).toBe(0);
    const at = r.lines.findIndex((l) => l.includes("Entries started by npx without --prefer-offline"));
    expect(at).toBeGreaterThan(-1);
    expect(r.lines.slice(at + 1, at + 5)).toEqual([
      "    Claude Code: claude mcp remove sap-ui-automation -s user, then run setup again",
      "    Codex: codex mcp remove sap-ui-automation, then run setup again",
      `    Cursor: delete "sap-ui-automation" under "mcpServers" in ${join("~", ".cursor", "mcp.json")}, then run setup again`,
      `    Goose: delete "sap-ui-automation" under "extensions" in ${join("~", ".config", "goose", "config.yaml")}, then run setup again`,
    ]);
    // Already with --prefer-offline: nothing to say.
    writeFileSync(cursor, '{"mcpServers": {"sap-ui-automation": { "command": "npx", "args": ["-y", "--prefer-offline", "sap-ui-automation"] }}}');
    const again = setup({ dryRun: false, only: ["cursor"], cwd, onPath: none, skills: false }, {}, "linux", home);
    expect(again.lines.some((l) => l.includes("--prefer-offline"))).toBe(false);
  });
});

describe("SAP-93: VS Code is found, and gets the Copilot user file", () => {
  test("from the home folder, ~/.vscode/mcp.json (where 0.7.1 wrote) is no project file", () => {
    mkdirSync(join(home, ".vscode"));
    const stale = '{\n  "servers": {\n    "sap-ui-automation": { "type": "stdio", "command": "npx", "args": ["-y", "sap-ui-automation"] }\n  }\n}\n';
    writeFileSync(join(home, ".vscode", "mcp.json"), stale);
    const r = setup({ dryRun: false, only: ["vscode"], cwd: home, onPath: none, skills: false, verbose: true }, {}, "linux", home);
    expect(r.lines.some((l) => l.includes(`server added to ${join("~", ".copilot", "mcp-config.json")}`))).toBe(true);
    expect(JSON.parse(read(join(home, ".copilot", "mcp-config.json"))).mcpServers["sap-ui-automation"].type).toBe("local");
    expect(read(join(home, ".vscode", "mcp.json"))).toBe(stale);
  });
  test("found by the code command, code-insiders, or its user folder", () => {
    const vscode = AGENTS.find((a) => a.id === "vscode");
    expect(vscode?.detect(ctx())).toBe(false);
    expect(vscode?.detect(ctx({ has: (c) => c === "code" }))).toBe(true);
    expect(vscode?.detect(ctx({ has: (c) => c === "code-insiders" }))).toBe(true);
    mkdirSync(join(home, ".config", "Code"), { recursive: true });
    expect(detectAgents(ctx())).toEqual(["vscode"]);
    rmSync(join(home, ".config"), { recursive: true });
    mkdirSync(join(home, "AppData", "Roaming", "Code"), { recursive: true });
    expect(detectAgents(ctx({ platform: "win32", env: { APPDATA: join(home, "AppData", "Roaming") } }))).toEqual(["vscode"]);
  });

  test("writes ~/.copilot/mcp-config.json, not a project file", () => {
    const r = viaNpx(() => setup({ verbose: true, dryRun: false, cwd, onPath: (c) => c === "code", skills: false }, {}, "linux", home));
    expect(r.changed).toBe(1);
    expect(JSON.parse(read(join(home, ".copilot", "mcp-config.json"))).mcpServers["sap-ui-automation"]).toEqual({ type: "local", command: "npx", args: ["-y", "--prefer-offline", "sap-ui-automation"], tools: ["*"] });
    expect(() => read(join(cwd, ".vscode", "mcp.json"))).toThrow();
  });

  test("COPILOT_HOME moves it; a project that has .vscode/mcp.json keeps getting that file", () => {
    setup({ dryRun: false, only: ["vscode"], cwd, onPath: none, skills: false }, { COPILOT_HOME: join(root, "cp") }, "linux", home);
    expect(JSON.parse(read(join(root, "cp", "mcp-config.json"))).mcpServers["sap-ui-automation"]).toBeDefined();
    mkdirSync(join(cwd, ".vscode"));
    writeFileSync(join(cwd, ".vscode", "mcp.json"), "{}");
    setup({ dryRun: false, only: ["vscode"], cwd, onPath: none, skills: false }, {}, "linux", home);
    expect(JSON.parse(read(join(cwd, ".vscode", "mcp.json"))).servers["sap-ui-automation"].type).toBe("stdio");
  });
});

describe("SAP-94: --extension after setup switches Claude Code's and Goose's own entries", () => {
  const get = (cmd: string, args: string, env = "", scope = "user") =>
    `sap-ui-automation:\n  Scope: User config (available in all your projects)\n  Status: ✓ Connected\n  Type: stdio\n  Command: ${cmd}\n  Args: ${args}\n${env}\nTo remove this server, run: claude mcp remove sap-ui-automation -s ${scope}\n`;

  const run = (out: string, opts: { dryRun?: boolean; addFails?: boolean } = {}) => {
    const calls: string[][] = [];
    let current: string | undefined = out;
    const claude = (args: string[]) => {
      calls.push(args);
      if (args[1] === "get") return args[2] === "sap-ui-automation" && current ? { status: 0, stdout: current } : { status: 1 };
      if (args[1] === "remove") return (current = undefined), { status: 0 };
      if (args[1] === "add") return opts.addFails ? { status: 1, stderr: "boom" } : { status: 0 };
      return { status: 1 };
    };
    const r = setup({ dryRun: !!opts.dryRun, cwd, onPath: (c) => c === "claude", claude, extension: true, skills: false, verbose: true, installHelper: helper }, {}, "linux", home);
    return { r, calls };
  };

  // An npx entry from 0.7.1 or before comes back with --prefer-offline.
  for (const [cmd, args, again] of [
    ["npx", "-y sap-ui-automation", "npx -y --prefer-offline sap-ui-automation"],
    ["cmd", "/c npx -y sap-ui-automation", "cmd /c npx -y --prefer-offline sap-ui-automation"],
    ["npx", "-y --prefer-offline sap-ui-automation", "npx -y --prefer-offline sap-ui-automation"],
    ["sap-ui-automation", "", "sap-ui-automation"],
  ] as const)
    test(`setup's own entry (${cmd} ${args}) is removed and added again with the variable`, () => {
      const { r, calls } = run(get(cmd, args));
      expect(calls.filter((a) => a[1] !== "get")).toEqual([
        ["mcp", "remove", "sap-ui-automation", "-s", "user"],
        ["mcp", "add", "sap-ui-automation", "--scope", "user", "-e", "SAP_BROWSER=extension", "--", ...again.split(" ")],
      ]);
      expect(r.changed).toBe(1);
      expect(r.lines).toContain("✓ Claude Code: SAP_BROWSER=extension added to its entry (claude mcp).");
      expect(r.lines.some((l) => l.includes("Entries without SAP_BROWSER"))).toBe(false);
    });

  test("a dry run only says it would", () => {
    const { r, calls } = run(get("npx", "-y sap-ui-automation"), { dryRun: true });
    expect(calls.every((a) => a[1] === "get")).toBe(true);
    expect(r.lines).toContain("• Claude Code: would remove its entry and add it again with SAP_BROWSER=extension (claude mcp).");
  });

  test("an entry with its own env, another command or another scope is left, with the command to run", () => {
    for (const out of [get("npx", "-y sap-ui-automation", "  Environment:\n    SAP_WRITE=off\n"), get("node", "/x/cli.js"), get("npx", "-y sap-ui-automation", "", "project")]) {
      const { r, calls } = run(out);
      expect(calls.every((a) => a[1] === "get")).toBe(true);
      expect(r.lines.some((l) => l.startsWith("    Claude Code: re-add it with SAP_BROWSER=extension:"))).toBe(true);
    }
  });

  test("removed but not added again: a failure that gives the command to run", () => {
    const { r } = run(get("npx", "-y sap-ui-automation"), { addFails: true });
    expect(r.failed).toBe(1);
    expect(r.lines.some((l) => l.startsWith("✗ Claude Code: removed its entry, but claude mcp add failed (boom); run: claude mcp add sap-ui-automation --scope user -e SAP_BROWSER=extension -- npx -y --prefer-offline sap-ui-automation"))).toBe(true);
  });

  test("Goose: an entry with envs: {} gets the variable; any other envs is left", () => {
    const text = "extensions:\n  sap-ui-automation:\n    name: sap-ui-automation\n    cmd: \"npx\"\n    envs: {}\n    timeout: 300\n  other:\n    envs: {}\n";
    expect(setGooseEnv(text, { SAP_BROWSER: "extension" })).toEqual({ kind: "set", text: text.replace('"npx"\n    envs: {}', '"npx"\n    envs: { SAP_BROWSER: "extension" }') });
    expect(setGooseEnv("extensions:\n  sap-ui-automation:\n    envs:\n      A: b\n", { SAP_BROWSER: "extension" }).kind).toBe("error");
    expect(setGooseEnv("extensions:\n  sap-ui-automation:\n    cmd: x\n", { SAP_BROWSER: "extension" }).kind).toBe("error");
    // The entry's own envs, not one of a mapping nested in it.
    const nested = "extensions:\n  sap-ui-automation:\n    cmd: npx\n    nested:\n      envs: {}\n    envs: {A: b}\n";
    expect(setGooseEnv(nested, { SAP_BROWSER: "extension" }).kind).toBe("error");
    const after = "extensions:\n  sap-ui-automation:\n    nested:\n      envs: {}\n    envs: {}\n";
    expect(setGooseEnv(after, { SAP_BROWSER: "extension" })).toEqual({ kind: "set", text: after.replace(/envs: \{\}\n$/, 'envs: { SAP_BROWSER: "extension" }\n') });

    mkdirSync(join(home, ".config", "goose"), { recursive: true });
    const file = join(home, ".config", "goose", "config.yaml");
    writeFileSync(file, text.replace(/\r?\n/g, "\r\n"));
    const r = setup({ dryRun: false, only: ["goose"], cwd, onPath: none, extension: true, skills: false, verbose: true, installHelper: helper }, {}, "linux", home);
    expect(r.changed).toBe(1);
    expect(read(file)).toContain('    envs: { SAP_BROWSER: "extension" }\r\n    timeout: 300\r\n  other:\r\n    envs: {}\r\n');
  });
});

describe("SAP-95: a config saved with a UTF-8 BOM", () => {
  const targets: [string, string, string[]][] = [
    ["cursor", ".cursor/mcp.json", ["mcpServers"]],
    ["windsurf", ".config/devin/mcp_config.json", ["mcpServers"]],
    ["cline", ".cline/data/settings/cline_mcp_settings.json", ["mcpServers"]],
    ["zed", ".config/zed/settings.json", ["context_servers"]],
  ];
  for (const [id, rel, key] of targets)
    test(`${id}: read, written with the BOM kept`, () => {
      const file = join(home, ...rel.split("/"));
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, `${BOM}{\n  "${key[0]}": {}\n}\n`);
      const r = setup({ dryRun: false, only: [id], cwd, onPath: none, skills: false }, {}, "linux", home);
      expect(r.failed).toBe(0);
      const text = read(file);
      expect(text.startsWith(BOM)).toBe(true);
      expect(JSON.parse(text.slice(1))[key[0] as string]["sap-ui-automation"]).toBeDefined();
    });

  test("--extension switches an entry in a file with a BOM; Codex's TOML and Goose's YAML too", () => {
    const cursor = join(home, ".cursor", "mcp.json");
    mkdirSync(join(home, ".cursor"));
    writeFileSync(cursor, `${BOM}{\n  "mcpServers": {\n    "sap-ui-automation": { "command": "npx" }\n  }\n}\n`);
    mkdirSync(join(home, ".codex"));
    const codex = join(home, ".codex", "config.toml");
    writeFileSync(codex, `${BOM}model = "x"\n`);
    mkdirSync(join(home, ".config", "goose"), { recursive: true });
    const goose = join(home, ".config", "goose", "config.yaml");
    writeFileSync(goose, `${BOM}GOOSE_MODEL: x\n`);
    const r = setup({ dryRun: false, only: ["cursor", "codex", "goose"], cwd, onPath: none, extension: true, skills: false, installHelper: helper }, {}, "linux", home);
    expect(r.failed).toBe(0);
    expect(JSON.parse(read(cursor).slice(1)).mcpServers["sap-ui-automation"].env).toEqual({ SAP_BROWSER: "extension" });
    expect(read(codex)).toStartWith(`${BOM}model = "x"\n\n[mcp_servers.sap-ui-automation]`);
    expect(read(goose)).toStartWith(`${BOM}GOOSE_MODEL: x\nextensions:\n`);
  });
});

describe("SAP-91: Windows PowerShell blocks npx", () => {
  const docs = ["README.md", "docs/getting-started/installation.md", "docs/getting-started/setup-prompt.md", "docs/agent-setup.md", "skills/sap-ui-automation-setup/SKILL.md", "docs/faq.md"];
  const repo = join(import.meta.dir, "../..");
  test("each page that gives the setup command says npx.cmd for PowerShell", () => {
    for (const p of docs) expect([p, read(join(repo, p)).includes("npx.cmd -y sap-ui-automation")]).toEqual([p, true]);
  });
  test("the FAQ has PowerShell's error, and the offline start", () => {
    const faq = read(join(repo, "docs/faq.md"));
    expect(faq).toContain("cannot be loaded because running scripts is disabled on this system");
    expect(faq).toContain("--prefer-offline");
  });
});
