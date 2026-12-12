import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctorAndClose, doctorReport } from "../src/cli/doctor.js";
import { cmdArg, cmdLine, codexHas, codexTable, launchCommand } from "../src/cli/setup.js";
import { NotOpenYet, type Surface } from "../src/core/types.js";

const surface = (name: "webgui" | "fiori" | "sapgui", checks: Awaited<ReturnType<Surface["doctor"]>>): Surface => ({
  name,
  discover: async () => [],
  open: async () => {
    throw new Error("no");
  },
  doctor: async () => checks,
});

describe("setup", () => {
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

describe("doctor report", () => {
  test("doctor stops what its checks started: each surface, then the Chrome connection", async () => {
    const closed: string[] = [];
    const s = { ...surface("webgui", [{ ok: true, check: "Chrome", detail: "attached" }]), close: async () => void closed.push("webgui") };
    const r = await doctorAndClose([s], "0.0.0", async () => void closed.push("chrome"), "linux", { env: {} });
    expect(r.text).toContain("Chrome");
    expect(closed).toEqual(["webgui", "chrome"]);
  });
  test("doctor closes even when the report throws, and the doctor command goes through it", async () => {
    const closed: string[] = [];
    const s = { ...surface("webgui", []), close: async () => void closed.push("webgui") };
    // A surface's failed check is a line of the report; a throw elsewhere (here: reading the settings) is not caught.
    const options = {
      get env(): NodeJS.ProcessEnv {
        throw new Error("boom");
      },
    };
    await expect(doctorAndClose([s], "0.0.0", async () => void closed.push("chrome"), "linux", options)).rejects.toThrow("boom");
    expect(closed).toEqual(["webgui", "chrome"]);
    const cli = readFileSync(join(import.meta.dir, "..", "src", "cli.ts"), "utf8");
    expect(cli).toContain("await doctorAndClose(");
    expect(cli).not.toMatch(/await doctorReport\(/);
  });

  test("Chrome's checks appear once for Web GUI and Fiori; the fix that holds the route back is its one → step", async () => {
    const chrome = { ok: false, check: "Chrome", detail: "no Chrome with remote debugging allowed is running", fix: "open chrome://inspect" };
    const r = await doctorReport([surface("webgui", [chrome]), surface("fiori", [chrome])], "0.0.0", "darwin", { env: {} });
    expect(r.ok).toBe(false);
    expect(r.routes).toEqual([{ route: "launch", label: "SAP window", stage: 1, found: "no Chrome with remote debugging allowed is running", check: "Chrome", next: "Open chrome://inspect." }]);
    // One line per item, nothing wrapped, the fix said once.
    expect(r.text).toBe(
      [
        "sap-ui-automation 0.0.0",
        "",
        "Browser: Web GUI, Fiori, Web Dynpro",
        "  ✗ Chrome: no Chrome with remote debugging allowed is running",
        "",
        "SAP GUI for Windows",
        "  – not checked: it runs only on Windows (Web GUI and Fiori work here)",
        "",
        "Route",
        '  • SAP window  1/4 installed (see "Chrome" above)',
        "    → Open chrome://inspect.",
        "",
        "Writes",
        "  • this shell  on (default; SAP_WRITE=off for read-only). Each agent's MCP entry sets its own.",
        "",
        "Not ready yet: do the → step above, then run doctor again.",
      ].join("\n"),
    );
  });
  test("a failed check that holds no route back keeps its fix under it; paths in the home folder are shown with ~", async () => {
    // A home and paths the platform's way (C:\Users\u\… on Windows).
    const home = process.platform === "win32" ? "C:\\Users\\u" : "/home/u";
    const checks = [
      { ok: true, check: "Chrome", detail: `found at ${join(home, "chrome", "chrome")}` },
      { ok: true, check: "SAP window", detail: `not open (profile ${join(home, ".local", "share", "sap-ui-automation", "chrome")})` },
      { ok: false, check: "Extension helper", detail: "not installed", fix: "Run x." },
    ];
    // The SAP window is not open: discovery would have to open it.
    const closed = { ...surface("webgui", checks), discover: async () => Promise.reject(new NotOpenYet("The SAP window is not running.")) };
    const r = await doctorReport([closed], "0.0.0", "linux", { env: {}, home, windowStatus: async () => ({ exe: join(home, "chrome", "chrome") }) });
    const lines = r.text.split("\n");
    expect(lines.slice(2, 7)).toEqual([
      "Browser: Web GUI, Fiori, Web Dynpro",
      `  ✓ Chrome: found at ${join("~", "chrome", "chrome")}`,
      `  ✓ SAP window: not open (profile ${join("~", ".local", "share", "sap-ui-automation", "chrome")})`,
      "  ✗ Extension helper: not installed",
      "    → Run x.",
    ]);
    expect(lines.filter((l) => l.startsWith("  • SAP window") || l.startsWith("    → Run npx"))).toEqual(['  • SAP window  1/4 installed (see "SAP window" above)', "    → Run npx -y sap-ui-automation browser: it opens the SAP window."]);
  });
  test("~ for the home folder with either separator, wherever doctor runs; not for a path that only starts like it", async () => {
    const checks = [
      { ok: true, check: "Chrome", detail: "found at C:\\Users\\u\\chrome\\chrome.exe" },
      { ok: true, check: "Profile", detail: "C:\\Users\\u/profile, C:\\Users\\u2\\other" },
    ];
    const r = await doctorReport([surface("webgui", checks)], "0.0.0", "win32", { env: {}, home: "C:\\Users\\u" });
    expect(r.text).toContain("\n  ✓ Chrome: found at ~\\chrome\\chrome.exe\n  ✓ Profile: ~/profile, C:\\Users\\u2\\other\n");
  });
  test("SAP GUI read both ways: one that works is enough, either one", async () => {
    const sapgui = (ok: boolean, method?: string) => ({ ...surface("sapgui", [{ ok, check: method ?? "scripting", detail: ok ? "on" : "off" }]), ...(method ? { method } : {}) });
    const scriptingOnly = await doctorReport([sapgui(true), sapgui(false, "diag")], "0.0.0", "win32");
    expect(scriptingOnly.ok).toBe(true);
    expect(scriptingOnly.text).toContain("\nSAP GUI for Windows: network reader (DIAG), or scripting above: one is enough\n  ✗ diag: off\n");
    expect((await doctorReport([sapgui(false), sapgui(true, "diag")], "0.0.0", "win32")).ok).toBe(true);
    expect((await doctorReport([sapgui(false), sapgui(false, "diag")], "0.0.0", "win32")).ok).toBe(false);
    expect((await doctorReport([sapgui(false)], "0.0.0", "win32")).ok).toBe(false);
    // Left out on a Remote Desktop session (G3): doctor says why, and how to have it.
    const rdp = await doctorReport([sapgui(true)], "0.0.0", "win32", { env: { SESSIONNAME: "RDP-Tcp#3" } });
    expect(rdp.ok).toBe(true);
    expect(rdp.text).toContain("SAP GUI for Windows: network reader (DIAG)\n  – not started: this is a Remote Desktop or Citrix session (RDP-Tcp#3)");
    expect(rdp.text).toContain("set SAP_DIAG_PORT to a port of your own");
    expect((await doctorReport([sapgui(true)], "0.0.0", "win32", { env: { SESSIONNAME: "Console" }, session: () => "Console" })).text).not.toContain("not started");
  });
  test("a check that could not run is marked –, and still counts as not passed", async () => {
    const r = await doctorReport([surface("sapgui", [{ ok: false, check: "Scripting is allowed on the SAP system", detail: "not checked (SAP GUI scripting is not reachable)" }])], "0.0.0", "win32", { env: {} });
    expect(r.text).toContain("\n  – Scripting is allowed on the SAP system: not checked (SAP GUI scripting is not reachable)\n");
    expect(r.ok).toBe(false);
  });
  test("all checks good is not yet a read: the route says how far it is, the write mode of this shell; Not ready yet", async () => {
    const r = await doctorReport([surface("webgui", [{ ok: true, check: "Chrome", detail: "attached" }])], "0.0.0", "linux", { env: {} });
    expect(r.ok).toBe(true);
    expect(r.text).not.toContain("Ready.");
    expect(r.text.split("\n").slice(-8, -1)).toEqual([
      "Route",
      "  • SAP window  2/4 waiting for sign-in: no SAP tab in the SAP window",
      "    → Open your SAP address (Web GUI or Fiori launchpad) in the SAP window and log on.",
      "",
      "Writes",
      "  • this shell  on (default; SAP_WRITE=off for read-only). Each agent's MCP entry sets its own.",
      "",
    ]);
    // The last line, which agents and the docs wait for: Ready only once a screen was read.
    expect(r.text.split("\n").at(-1)).toBe("Not ready yet: do the → step above, then run doctor again.");
  });
});

describe("setup finds entries left from before the rename", () => {
  test("in JSON configs and in Codex's config.toml", async () => {
    const { oldCodexEntries } = await import("../src/cli/setup.js");
    const { addToJson } = await import("../src/cli/mcp-config.js");
    const old = (text: string, key: string) => {
      const e = addToJson(text, [key], {}, false);
      return e.kind === "error" ? [] : e.old;
    };
    expect(old(JSON.stringify({ mcpServers: { "sap-gui-mcp-server": {}, "sap-ui-automation": {} } }), "mcpServers")).toEqual(["sap-gui-mcp-server"]);
    expect(old(JSON.stringify({ servers: { "sap-gui": {} } }), "servers")).toEqual(["sap-gui"]);
    expect(old("not json", "mcpServers")).toEqual([]);
    expect(oldCodexEntries('[mcp_servers.sap-ui-automation]\n\n[mcp_servers."sap-gui-mcp-server"]\ncommand = "node"\n')).toEqual(["sap-gui-mcp-server"]);
    expect(oldCodexEntries("[mcp_servers.sap-gui]\n")).toEqual(["sap-gui"]);
    expect(oldCodexEntries("[mcp_servers.sap-ui-automation]\n")).toEqual([]);
  });
});

describe("sessions without a daemon", () => {
  // A cold `bun src/cli.ts` is slow when every core is busy: the test waits as long as the spawn may.
  test("an extra argument is refused, as with a daemon, before any SAP is read", () => {
    const dir = mkdtempSync(join(tmpdir(), "sap-ui-sessions-"));
    try {
      const r = spawnSync(process.execPath, [join(import.meta.dir, "..", "src", "cli.ts"), "sessions", "2"], { cwd: dir, env: { ...process.env, HOME: dir, USERPROFILE: dir, XDG_STATE_HOME: dir }, encoding: "utf8", timeout: 30_000 });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('sessions takes no arguments, not "2"; to pick one: sap-ui-automation use <number>.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
