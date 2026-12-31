/**
 * The packages a release ships, and how each is set up: the Claude Desktop extension (mcpb/manifest.json),
 * the MCP Registry entry (server.json), the plugin manifest, the npm package and the Chrome Web Store zip
 * (scripts/pack-extension.mjs). The manifests carry the package's version, and a setting left blank in
 * Claude Desktop means the same as one not set.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { allowedOrigins } from "../../src/surfaces/browser/classify.js";
import { browserMode } from "../../src/surfaces/browser/launch.js";
import { shippedAgents, shippedSkills } from "../../src/cli/skills.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { createServer } from "../../src/mcp/server.js";
import { surfacesFromEnv } from "../../src/surfaces/index.js";
import { downloadDir } from "../../src/surfaces/webgui/files.js";
import { FakeSurface } from "../helpers/fakes.js";

const root = join(import.meta.dir, "../..");
const manifest = JSON.parse(readFileSync(join(root, "mcpb", "manifest.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** The env Claude Desktop starts the server with: each ${user_config.X} replaced by the value, or the default. */
function envFor(values: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(manifest.server.mcp_config.env as Record<string, string>)) {
    env[k] = v.replace(/\$\{user_config\.([A-Z_]+)\}/g, (_, key: string) => values[key] ?? manifest.user_config[key].default);
  }
  return env;
}

describe("Claude Desktop extension manifest", () => {
  test("every user_config option is mapped into env under its own name, with a default", () => {
    for (const [key, option] of Object.entries(manifest.user_config as Record<string, { default?: unknown; required?: boolean }>)) {
      expect(manifest.server.mcp_config.env[key]).toBe(`\${user_config.${key}}`);
      // An option without a default would reach the server as the literal "${user_config.X}".
      expect(option.default).toBeDefined();
      expect(option.required).toBe(false);
    }
  });

  test("its name and version follow package.json, and it runs dist/cli.js", () => {
    expect(manifest.name).toBe(pkg.name);
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.server.entry_point).toBe("dist/cli.js");
    expect(manifest.server.mcp_config.args).toEqual(["${__dirname}/dist/cli.js"]);
  });

  test("the server and the SDK report the package's version (--version, serverInfo, recordings)", async () => {
    const { SERVER_VERSION } = await import("../../src/core/version.js");
    const { SDK_VERSION } = await import("../../src/sdk/session.js");
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(SDK_VERSION).toBe(pkg.version);
    // The plugin's version: a new one is what makes /plugin update fetch it.
    const plugin = JSON.parse(readFileSync(join(import.meta.dir, "../..", "plugin", ".claude-plugin", "plugin.json"), "utf8"));
    expect(plugin.version).toBe(pkg.version);
  });

  test("server.json (the MCP Registry entry) names the npm and OCI packages at this version", () => {
    const server = JSON.parse(readFileSync(join(import.meta.dir, "../..", "server.json"), "utf8"));
    const dockerfile = readFileSync(join(import.meta.dir, "../..", "Dockerfile"), "utf8");
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    const npmPkg = server.packages.find((p: { registryType: string }) => p.registryType === "npm");
    const ociPkg = server.packages.find((p: { registryType: string }) => p.registryType === "oci");
    expect(npmPkg).toMatchObject({ registryType: "npm", identifier: pkg.name, version: pkg.version });
    expect(ociPkg).toMatchObject({
      registryType: "oci",
      identifier: `ghcr.io/didroai/sap-ui-mcp:${pkg.version}`,
      runtimeHint: "docker",
      transport: { type: "stdio" },
    });
    // MCP Registry 2025-12-11 rejects version/registryBaseUrl/fileSha256 on OCI packages (canonical ref carries the tag).
    expect(ociPkg.version).toBeUndefined();
    expect(ociPkg.registryBaseUrl).toBeUndefined();
    expect(ociPkg.fileSha256).toBeUndefined();
    expect(dockerfile).toContain(`io.modelcontextprotocol.server.name="${pkg.mcpName}"`);
    // The registry refuses a longer description (422, v0.1.0).
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  test("settings left blank mean the same as unset", () => {
    const env = envFor();
    expect(env.SAP_WRITE).toBe("on");
    expect(policyFromEnv(env)).toEqual(policyFromEnv({}));
    expect(surfacesFromEnv(env).map((s) => s.name)).toEqual(surfacesFromEnv({}).map((s) => s.name));
    expect(allowedOrigins(env)).toBeUndefined();
    expect(recorderOptionsFromEnv(env, "t", "/w").dir).toBe(join("/w", "sap-tests"));
    expect(downloadDir(env, "/w")).toBe(downloadDir({}, "/w"));
    expect(browserMode(env)).toBe(browserMode({}));
  });

  test("SAP_BROWSER is a setting, and SAP_CHROME_CDP left blank leaves the choice to it", () => {
    expect(manifest.user_config.SAP_BROWSER).toBeDefined();
    expect(browserMode(envFor({ SAP_BROWSER: "extension" }))).toBe("extension");
    expect(manifest.user_config.SAP_CHROME_CDP.description).not.toContain("the running Chrome");
  });

  test("the tools list names every tool the server can register (extension and workflow tools included)", async () => {
    const saved = process.env.SAP_CODE_TOOLS;
    process.env.SAP_CODE_TOOLS = "on";
    try {
      const systems = { list: async () => [], logon: async () => { throw new Error("not in this test"); } };
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [new FakeSurface("webgui")], systems: systems as never });
      const client = new Client({ name: "test", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const registered = (await client.listTools()).tools.map((t) => t.name).sort();
      await client.close();
      expect((manifest.tools as { name: string }[]).map((t) => t.name).sort()).toEqual(registered);
    } finally {
      if (saved === undefined) delete process.env.SAP_CODE_TOOLS;
      else process.env.SAP_CODE_TOOLS = saved;
    }
  });

  test("an empty SAP_WRITE is the default (on), not an error", () => {
    expect(policyFromEnv({ SAP_WRITE: "" }).write).toBe("on");
    expect(policyFromEnv({ SAP_WRITE: " " }).write).toBe("on");
    expect(policyFromEnv({ SAP_ALLOW_LOGOFF: "" }).allowLogoff).toBe(false);
    expect(() => policyFromEnv({ SAP_WRITE: "yes" })).toThrow(/SAP_WRITE/);
  });

  test("values set in Claude Desktop reach the server; a stored confirm (removed) starts read-only", () => {
    expect(policyFromEnv(envFor({ SAP_WRITE: "confirm" }))).toMatchObject({ write: "off", confirmRemoved: true });
    const env = envFor({ SAP_WRITE: "off", SAP_ALLOW_SYSTEMS: "ABA/800, S4H", SAP_BLOCK_TCODES: "SE38" });
    const p = policyFromEnv(env);
    expect(p.write).toBe("off");
    expect(p.allowSystems).toEqual(["ABA/800", "S4H"]);
    expect(p.blockTcodes).toEqual(["SE38"]);
  });
});

// SAP-231, SAP-36: install-smoke validates and installs the plugin with Claude Code; this checks what it does not.
describe("the Claude Code plugin (plugin/, listed in .claude-plugin/marketplace.json)", () => {
  const dir = join(root, "plugin");
  const json = (...p: string[]) => JSON.parse(readFileSync(join(...p), "utf8"));
  const market = json(root, ".claude-plugin", "marketplace.json");

  test("the marketplace's plugin is plugin/, which holds only what the plugin uses: no package.json, so an install adds no node_modules (SAP-36)", () => {
    // Claude Code copies the plugin's folder at install, and installs the packages of a package.json it finds there
    // (the repository root's: 109 MB of node_modules the plugin never used; without bun, a warning instead).
    expect(market.plugins).toEqual([expect.objectContaining({ name: pkg.name, source: "./plugin" })]);
    expect(readdirSync(dir).sort()).toEqual([".claude-plugin", ".mcp.json", "agents", "skills"]);
    expect(readdirSync(join(dir, ".claude-plugin"))).toEqual(["plugin.json"]);
    // The repository root is the marketplace only, not a plugin too.
    expect(readdirSync(join(root, ".claude-plugin"))).toEqual(["marketplace.json"]);
    // No link: a Windows clone (core.symlinks off) makes each a small text file, and the plugin would lose what it links to.
    const links = readdirSync(dir, { recursive: true }).map(String).filter((p) => lstatSync(join(dir, p)).isSymbolicLink());
    expect(links).toEqual([]);
  });

  test("the npm package ships the plugin's skills and test agents, which setup and install --skills copy", () => {
    expect(pkg.files).toContain("plugin/skills");
    expect(pkg.files).toContain("plugin/agents");
    expect(pkg.files).not.toContain("skills");
    expect(pkg.files).not.toContain("agents");
    expect(shippedSkills().map((s) => s.dir)).toEqual(readdirSync(join(dir, "skills")).sort().map((n) => join(dir, "skills", n)));
    expect(shippedAgents().map((a) => a.path)).toEqual(readdirSync(join(dir, "agents")).sort().map((f) => join(dir, "agents", f)));
  });

  test("it starts the server as setup writes it: npx from the cache first (--prefer-offline), SAP_WRITE from the environment", async () => {
    const { launchCommand } = await import("../../src/cli/setup.js");
    const mcp = json(dir, ".mcp.json");
    const entry = mcp.mcpServers[pkg.name];
    expect([entry.command, ...entry.args]).toEqual(launchCommand("/home/u/.npm/_npx/abc/node_modules/sap-ui-automation/dist/cli.js", "linux", false, "/usr/bin/node"));
    expect(entry.args).toContain("--prefer-offline");
    expect(entry.env).toEqual({ SAP_WRITE: "${SAP_WRITE:-on}" });
    expect(Object.keys(mcp.mcpServers)).toEqual([pkg.name]);
  });

  test("the install page tells plugin users that it runs npx's cached copy, and how to update it (not /plugin update)", () => {
    const page = readFileSync(join(root, "docs", "getting-started", "installation.md"), "utf8").replace(/\s+/g, " ");
    const plugin = page.slice(page.indexOf("The **plugin** includes"), page.indexOf("## Claude Desktop"));
    expect(plugin).toContain("npx -y --prefer-offline sap-ui-automation");
    expect(plugin).toContain("It runs the copy npx keeps, and `/plugin update` does not change that copy: `npx -y sap-ui-automation doctor` (or `setup`) updates it.");
  });

  test("the plugin has the package's name, and every skill in it is named as its folder", () => {
    expect(json(dir, ".claude-plugin", "plugin.json").name).toBe(pkg.name);
    const skills = readdirSync(join(dir, "skills")).filter((d) => existsSync(join(dir, "skills", d, "SKILL.md")));
    expect(skills.length).toBeGreaterThanOrEqual(4);
    for (const s of skills) expect(readFileSync(join(dir, "skills", s, "SKILL.md"), "utf8")).toMatch(new RegExp(`^---\\r?\\nname: ${s}\\r?\\n`));
  });
});

describe("the npm package", () => {
  test("the npm package leaves out the docs site's build (docs/.vitepress/dist holds built .md pages)", () => {
    expect(pkg.files).toContain("docs/**/*.md");
    expect(pkg.files).toContain("!docs/.vitepress/**");
  });
});

describe("the Chrome Web Store zip (scripts/pack-extension.mjs)", () => {
  const script = join(import.meta.dir, "../..", "scripts", "pack-extension.mjs");
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const pack = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  test("pack-extension: a flag without its value stops it, and no zip is written", () => {
    const dir = mkdtempSync(join(tmpdir(), "sap-pack-"));
    dirs.push(dir);
    const out = join(dir, "x.zip");
    for (const args of [["--out", out, "--key"], ["--key", "--out", out], ["--out", out, "--bogus"]]) {
      const r = pack(...args);
      expect([args, r.status]).toEqual([args, 2]);
      expect(r.stderr).toContain("Usage:");
      expect(existsSync(out)).toBe(false);
    }
    const ok = pack(`--out=${out}`);
    expect(ok.status).toBe(0);
    expect(existsSync(out)).toBe(true);
  }, 30_000); // four bun processes, each up to 3 s to start when every core is busy
});
