/**
 * The command an agent's MCP entry starts the server with (cli/setup.ts launchCommand): from a temporary copy
 * (npx, pnpm dlx, bunx, yarn dlx) npx with --prefer-offline, a global install its own command, a checkout node and
 * the file; read back from each config form; quoted for cmd on Windows, and npx.cmd in PowerShell.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gooseCommand, jsonCommand } from "../../src/cli/mcp-config.js";
import { cmdArg, cmdLine, codexCommand, codexHas, codexTable, launchCommand, setup } from "../../src/cli/setup.js";
import { viaNpx } from "../helpers/via-npx.js";

// Every test gets its own HOME and project folder, and sees no command on PATH.
let root: string;
let home: string;
let cwd: string;
const none = () => false;
const read = (p: string) => readFileSync(p, "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sap-launch-"));
  home = join(root, "home");
  cwd = join(root, "proj");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the command follows the install; Codex's table; quoting for cmd", () => {
  test("the command follows how the server is installed", () => {
    expect(launchCommand("/home/u/.npm/_npx/abc/node_modules/sap-ui-automation/dist/cli.js", "darwin", false, "/usr/bin/node")).toEqual(["npx", "-y", "--prefer-offline", "sap-ui-automation"]);
    expect(launchCommand("C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\x\\cli.js", "win32", false, "node.exe")).toEqual(["cmd", "/c", "npx", "-y", "--prefer-offline", "sap-ui-automation"]);
    expect(launchCommand("/usr/local/lib/node_modules/sap-ui-automation/dist/cli.js", "darwin", true, "/usr/bin/node")).toEqual(["sap-ui-automation"]);
    expect(launchCommand("/repo/dist/cli.js", "linux", false, "/usr/bin/node")).toEqual(["/usr/bin/node", "/repo/dist/cli.js"]);
  });
  test("Codex gets a TOML table", () => {
    expect(codexTable(["npx", "-y", "sap-ui-automation"])).toBe('\n[mcp_servers.sap-ui-automation]\ncommand = "npx"\nargs = ["-y", "sap-ui-automation"]\n');
  });
  test("Codex: every form of an existing entry is found; an unknown mention is not guessed", () => {
    expect(codexHas("")).toBe("no");
    expect(codexHas('[mcp_servers.other]\ncommand = "x"\n')).toBe("no");
    expect(codexHas("[mcp_servers.sap-ui-automation]\ncommand = 'x'")).toBe("yes");
    expect(codexHas('[mcp_servers."sap-ui-automation"]\n')).toBe("yes");
    expect(codexHas("[mcp_servers.'sap-ui-automation']\n")).toBe("yes");
    expect(codexHas("  [ mcp_servers . sap-ui-automation ]\n")).toBe("yes");
    expect(codexHas("[mcp_servers.sap-ui-automation.env]\nA = '1'\n")).toBe("yes");
    expect(codexHas('mcp_servers.sap-ui-automation = { command = "x" }\n')).toBe("yes");
    expect(codexHas('[mcp_servers]\nsap-ui-automation = { command = "x" }\n')).toBe("yes");
    expect(codexHas('mcp_servers = { "sap-ui-automation" = { command = "x" } }\n')).toBe("yes");
    expect(codexHas('[mcp_servers.sap]\nargs = ["-y", "sap-ui-automation"]\n')).toBe("unsure");
  });
  test("Windows: arguments are quoted for cmd, so spaces and & stay inside one argument", () => {
    expect(cmdArg("mcp", false)).toBe('^"mcp^"');
    expect(cmdArg("C:\\Program Files\\nodejs\\node.exe", false)).toBe('^"C:\\Program^ Files\\nodejs\\node.exe^"');
    expect(cmdArg("a&b", false)).toBe('^"a^&b^"');
    // a quote is escaped for the program, the backslashes before it doubled
    expect(cmdArg('say "hi"\\', false)).toBe('^"say^ \\^"hi\\^"\\\\^"');
    // a .cmd shim reads its %* once more: escaped twice
    expect(cmdArg("a&b", true)).toBe('^^^"a^^^&b^^^"');
    expect(cmdLine("C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd", ["mcp", "add", "--", "C:\\Program Files\\nodejs\\node.exe"])).toBe(
      'C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd ^^^"mcp^^^" ^^^"add^^^" ^^^"--^^^" ^^^"C:\\Program^^^ Files\\nodejs\\node.exe^^^"',
    );
  });
});

// Found on fresh machines (setup 0.7.1, 2026-12-12): with no npm registry in reach, npx could not start the server.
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

// The install-smoke workflow (a fresh-machine install as the docs say): run from pnpm dlx or bunx, setup wrote a
// path into the agent's config that was gone once the command ended.
const NPX = ["npx", "-y", "--prefer-offline", "sap-ui-automation"];
const PNPM_LINUX = "/home/u/.cache/pnpm/dlx/0cbe8e15/1a29079ab84-39443d/node_modules/.pnpm/sap-ui-automation@0.8.2/node_modules/sap-ui-automation/dist/cli.js";
const PNPM_WIN = "C:\\Users\\u\\AppData\\Local\\pnpm-cache\\dlx\\0cbe8e15\\1a2-3\\node_modules\\.pnpm\\sap-ui-automation@0.8.2\\node_modules\\sap-ui-automation\\dist\\cli.js";
const BUNX = "/home/u/.bun/install/cache/.bunx-1000/sap-ui-automation@0.8.2/node_modules/sap-ui-automation/dist/cli.js";
const BUNX_TMP = "/tmp/bunx-1000-sap-ui-automation@latest/node_modules/sap-ui-automation/dist/cli.js";
const BUNX_WIN = "C:\\Users\\u\\.bun\\install\\cache\\.bunx-0\\sap-ui-automation@0.8.2\\node_modules\\sap-ui-automation\\dist\\cli.js";
const YARN = "/tmp/xfs-1a2b3c4d/dlx-12345/node_modules/sap-ui-automation/dist/cli.js";

describe("SAP-95: pnpm dlx and bunx write a command that is still there afterwards", () => {
  test("a temporary copy gives the npx command, even when its bin folder is on PATH while it runs", () => {
    for (const argv1 of [PNPM_LINUX, BUNX, BUNX_TMP, YARN]) {
      expect(launchCommand(argv1, "linux", true, "/usr/bin/node")).toEqual(NPX);
      expect(launchCommand(argv1, "darwin", false, "/usr/bin/node")).toEqual(NPX);
    }
    for (const argv1 of [PNPM_WIN, BUNX_WIN]) expect(launchCommand(argv1, "win32", true, "node.exe")).toEqual(["cmd", "/c", ...NPX]);
  });

  test("a global install, or a checkout, keeps its own command", () => {
    expect(launchCommand("/usr/local/lib/node_modules/sap-ui-automation/dist/cli.js", "linux", true, "/usr/bin/node")).toEqual(["sap-ui-automation"]);
    expect(launchCommand("/home/u/.local/share/pnpm/global/5/node_modules/sap-ui-automation/dist/cli.js", "linux", true, "/usr/bin/node")).toEqual(["sap-ui-automation"]);
    expect(launchCommand("/home/u/.bun/install/global/node_modules/sap-ui-automation/dist/cli.js", "linux", true, "/usr/bin/node")).toEqual(["sap-ui-automation"]);
    expect(launchCommand("/home/u/src/dlx/sap/dist/cli.js", "linux", false, "/usr/bin/node")).toEqual(["/usr/bin/node", "/home/u/src/dlx/sap/dist/cli.js"]);
  });

  test("setup run from bunx, with the command on PATH, writes npx into the config", () => {
    mkdirSync(join(home, ".cursor"));
    const was = process.argv[1];
    process.argv[1] = BUNX;
    try {
      setup({ dryRun: false, only: ["cursor"], cwd: root, onPath: () => true, skills: false }, {}, "linux", home);
    } finally {
      process.argv[1] = was as string;
    }
    expect(JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers["sap-ui-automation"]).toEqual({ command: "npx", args: NPX.slice(1) });
  });
});

// Found on fresh machines (setup 0.7.1, 2026-12-12): Windows PowerShell blocks npx; the docs say npx.cmd there.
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
