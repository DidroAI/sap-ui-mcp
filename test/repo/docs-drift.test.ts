/**
 * Docs that drifted from the code (review of 75cc736, P3): each check reads
 * the code or a second page as the truth, so the drift cannot come back.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

/** The markdown files of a folder, without build output. */
function markdown(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".") || e.name === "dist") continue;
      const path = join(at, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.name.endsWith(".md")) out.push(relative(root, path));
    }
  };
  walk(join(root, dir));
  return out;
}

/** The surface names of src/core/types.ts. */
const SURFACES = [...(/export type SurfaceName = ([^;]+);/.exec(read("src/core/types.ts"))?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1] as string);

describe("the security pages", () => {
  test("SECURITY.md and docs/security.md list the same files and artifacts", () => {
    const table = (text: string) => {
      const lines = text.split("\n");
      const start = lines.findIndex((l) => l.startsWith("| Artifact |"));
      const end = lines.findIndex((l, i) => i > start && !l.startsWith("|"));
      return lines.slice(start, end);
    };
    expect(table(read("SECURITY.md"))).toEqual(table(read("docs/security.md")));
  });

  test("workflow code runs in a worker thread, not in the server's own process", () => {
    for (const p of ["SECURITY.md", "docs/security.md"]) expect([p, flat(read(p)).includes("runs in the server's own process")]).toEqual([p, false]);
  });
});

describe("the surfaces", () => {
  test("there are four", () => expect(SURFACES).toEqual(["sapgui", "webgui", "webdynpro", "fiori"]));

  test("every list of surface names has each of them", () => {
    const manifest = JSON.parse(read("mcpb/manifest.json"));
    const lists: [string, string][] = [
      ["mcpb SAP_SURFACES", manifest.user_config.SAP_SURFACES.description],
      ["file-formats surface", read("docs/reference/file-formats.md").split("\n").find((l) => l.startsWith("| `surface` |")) ?? ""],
      ["file-formats latest.surface", read("docs/reference/file-formats.md").split("\n").find((l) => l.startsWith("| `latest.surface` |")) ?? ""],
      ["test-runner surface", read("docs/reference/test-runner.md").split("\n").find((l) => l.startsWith("| `surface` |")) ?? ""],
      ["first-session sap_use", flat(read("docs/getting-started/first-session.md"))],
    ];
    for (const [where, text] of lists) for (const s of SURFACES) expect([where, s, text.includes(s)]).toEqual([where, s, true]);
  });

  test("each surface's folder is in AGENTS.md and CONTRIBUTING.md, with the DIAG reader's", () => {
    for (const p of ["AGENTS.md", "CONTRIBUTING.md"])
      for (const dir of [...SURFACES.map((s) => `src/${s}`), "src/sapgui-diag", "src/diag"]) expect([p, dir, read(p).includes(dir)]).toEqual([p, dir, true]);
  });

  test("the comparison counts four surfaces, and the ledger is no longer something others have", () => {
    const page = flat(read("docs/comparison.md"));
    expect(page).not.toContain("Three surfaces");
    expect(page).toContain("Four surfaces");
    expect(page).not.toContain("an audit log (kts982)");
  });
});

describe("tools.md against the server", () => {
  const tools = flat(read("docs/reference/tools.md"));
  const server = read("src/server.ts");

  test("every stopped.why the server sends is listed", () => {
    const listed = /`stopped\.why` is one of (.+?)\. A single/.exec(tools)?.[1] ?? "";
    const sent = new Set(
      [server, read("src/batch-runner.ts"), read("src/batch.ts")].flatMap((src) => [...src.matchAll(/why: "(\w+)"/g)].map((m) => m[1] as string)),
    );
    // The batch's own stops (batch.ts) and the screen moving under the guard (sinceJudged).
    for (const w of ["status", "popup", "screen", "expect"]) sent.add(w);
    for (const w of sent) expect([w, listed.includes(`\`${w}\``)]).toEqual([w, true]);
  });

  test("sessionOpen is an object, as structured.ts declares it", () => {
    expect(read("src/structured.ts")).toContain("sessionOpen: z.object(");
    expect(tools).not.toContain("sessionOpen?: boolean");
    expect(tools).toContain("sessionOpen?: {source, child?, outcome}");
  });

  test("rows or cols without id is not an error: the only table is read", () => {
    expect(server).toContain(`is the only control with rows on this screen`);
    expect(tools).not.toContain("without `id` is an error");
  });
});

describe("actions.md against normalizeAction", () => {
  const actions = flat(read("docs/reference/actions.md"));
  const code = read("src/core/action.ts");

  test("SAP's names for function keys are listed", () => {
    const names = /SAP_FUNCTION_KEYS: Record<string, number> = \{([^}]+)\}/.exec(code)?.[1] ?? "";
    for (const [, name] of names.matchAll(/(\w+): \d+/g)) {
      const cap = `${name?.[0]?.toUpperCase()}${name?.slice(1)}`;
      expect([cap, actions.includes(`\`${cap}\``)]).toEqual([cap, true]);
    }
  });

  test("a command typed on the command field runs as okcode", () => {
    expect(code).toContain("COMMAND = /^\\/[nNoO*]/");
    expect(actions).toContain("runs as `okcode`");
  });

  test("config and the Web Dynpro menu button are fields of the action", () => {
    expect(actions).toContain("| `config` | string |");
    expect(actions).toMatch(/\| `button` \| string \| `toolbar`; `press` on a Web Dynpro menu button/);
  });
});

describe("Copilot CLI snippets", () => {
  test("~/.copilot/mcp-config.json entries use \"type\": \"local\", as setup writes them", () => {
    expect(read("src/cli/mcp-config.ts")).toContain(`if (shape === "copilot") return { type: "local"`);
    for (const p of [...markdown("docs"), ...markdown("examples")]) {
      const text = read(p);
      for (const m of text.matchAll(/```json \[~\/\.copilot\/mcp-config\.json\]\n([\s\S]*?)```/g)) expect([p, m[1]?.includes('"type": "stdio"')]).toEqual([p, false]);
    }
    expect(read("examples/clients/vscode.md")).toContain("```json [~/.copilot/mcp-config.json]");
  });
});

describe("small drift", () => {
  test("the CI's Bun is the Docker image's", () => {
    const docker = /oven\/bun:([\d.]+)/.exec(read("Dockerfile"))?.[1];
    for (const p of [".github/workflows/ci.yml", ".github/workflows/release.yml"])
      for (const [, v] of read(p).matchAll(/bun-version: ([\d.]+)/g)) expect([p, v]).toEqual([p, docker]);
  });

  test("the cli page names the sap-gui alias, and the export targets in the example name sap-ts", () => {
    expect(Object.keys(JSON.parse(read("package.json")).bin)).toContain("sap-gui");
    expect(read("docs/reference/cli.md")).toContain("`sap-gui`");
    expect(read("examples/recorded-test/README.md")).toContain("`sap-ts`");
  });

  test("configuration.md names the variables setup and the CLI read", () => {
    const page = read("docs/reference/configuration.md");
    for (const v of ["CLAUDE_CONFIG_DIR", "COPILOT_HOME", "CLINE_MCP_SETTINGS_PATH", "NO_COLOR"]) expect([v, page.includes(`\`${v}\``)]).toEqual([v, true]);
  });
});

describe("SAP_RECORD_TOOLS", () => {
  test("the mcpb bundle offers it, off by default", () => {
    const manifest = JSON.parse(read("mcpb/manifest.json"));
    expect(manifest.user_config.SAP_RECORD_TOOLS.default).toBe("off");
  });

  test("the install page and the README say the record tools are opt-in", () => {
    for (const p of ["docs/getting-started/installation.md", "README.md", "docs/reference/configuration.md", "docs/reference/tools.md"])
      expect([p, read(p).includes("SAP_RECORD_TOOLS=on") || read(p).includes("`SAP_RECORD_TOOLS`")]).toEqual([p, true]);
  });

  test("a client example that asks the agent to record names the flag", () => {
    for (const p of markdown("examples/clients"))
      if (/\brecord yourself|\breplay the test/i.test(read(p))) expect([p, read(p).includes("SAP_RECORD_TOOLS=on")]).toEqual([p, true]);
  });
});
