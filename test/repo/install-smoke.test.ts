/**
 * SAP-231: install-smoke (.github/workflows/install-smoke.yml, scripts/install-smoke.mjs) starts every package a
 * release publishes (release.yml), each with an MCP handshake and no SAP: the npm package (npx, bunx, pnpm), the
 * Claude Desktop bundle (.mcpb) on every OS its manifest names, the Docker image on Linux, and `serve --http`.
 * The Claude Code plugin is checked by its manifest. The workflow runs on GitHub; this checks it is wired.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const workflow = read(".github/workflows/install-smoke.yml");
const script = read("scripts/install-smoke.mjs");
const release = read(".github/workflows/release.yml");

/** One job of the workflow, as text: from its name to the next job. */
function job(name: string): string {
  const m = new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|$)`).exec(workflow);
  if (!m) throw new Error(`install-smoke.yml has no job "${name}"`);
  return m[1]!;
}

describe("install-smoke starts what a release publishes", () => {
  test("release.yml publishes the npm package, the .mcpb and the Docker image", () => {
    expect(release).toContain("npm publish");
    expect(release).toContain("bun run build:mcpb");
    expect(release).toContain("docker/build-push-action");
  });

  test("the .mcpb: built from the branch or downloaded from the release, started on each OS its manifest names", () => {
    const manifest = JSON.parse(read("mcpb/manifest.json"));
    expect(manifest.compatibility.platforms.sort()).toEqual(["darwin", "linux", "win32"]);
    const smoke = job("smoke");
    expect(smoke).toMatch(/os: \[ubuntu-latest, macos-latest, windows-latest\]/);
    expect(smoke).toContain("--mcpb");
    expect(smoke).toContain("gh release download");
    expect(job("package")).toContain("bun run build:mcpb");
    expect(script).toMatch(/async function stepMcpb\(/);
  });

  test("the Docker image: built from the branch or pulled from GHCR, started on Linux", () => {
    const docker = job("docker");
    expect(docker).toContain("runs-on: ubuntu-latest");
    expect(docker).toContain("docker build");
    expect(docker).toContain("ghcr.io/didroai/sap-ui-mcp:$VERSION");
    expect(docker).toContain("docker pull");
    expect(docker).toContain("--docker");
    expect(script).toMatch(/async function stepDocker\(/);
  });

  test("serve --http runs by default, on each OS of the npx cells", () => {
    expect(script).toMatch(/opt\("steps", "[a-z,]*\bhttp\b[a-z,]*"\)/);
    expect(script).toMatch(/async function stepHttp\(/);
    // The bunx and pnpm cells name their steps; the npx cells take the default.
    expect(job("smoke")).toContain("--steps version,setup,mcp");
  });

  test("the plugin: the marketplace and its plugin folder checked out, validated, and installed by Claude Code from a git copy (SAP-36)", () => {
    const smoke = job("smoke");
    for (const p of ["/.claude-plugin/", "/plugin/"]) expect(smoke).toContain(p);
    expect(smoke).toContain('--plugin "$GITHUB_WORKSPACE"');
    expect(script).toContain('"plugin", "validate"');
    // Installed as a user installs it (marketplace add, plugin install), the copy holds only the plugin's folder.
    expect(script).toContain('"marketplace", "add"');
    expect(script).toContain('"plugin", "install"');
    expect(script).toMatch(/async function stepPlugin\(/);
  });

  test("the mcpb CLI that unpacks the bundle is the version build-mcpb.mjs packs it with", () => {
    const packs = /const MCPB_CLI = "([^"]+)"/.exec(read("scripts/build-mcpb.mjs"))?.[1];
    const unpacks = /^\s*MCPB_CLI: "([^"]+)"/m.exec(workflow)?.[1];
    expect(packs).toMatch(/^@anthropic-ai\/mcpb@\d+\.\d+\.\d+$/);
    expect(unpacks).toBe(packs);
  });

  test("a change to what the new cells start runs the workflow on the pull request", () => {
    const paths = /pull_request:\n\s+paths:\n((?:\s+- .+\n)+)/.exec(workflow)?.[1] ?? "";
    for (const p of ["Dockerfile", "docker/**", "mcpb/**", "scripts/build-mcpb.mjs", "src/mcp/http.ts", ".claude-plugin/**", "plugin/**"]) expect(paths).toContain(`- ${p}\n`);
  });
});
