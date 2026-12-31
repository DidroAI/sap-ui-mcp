/**
 * The reference pages say what the code does: each check reads a page and the code it describes, and
 * fails with what is missing or extra on the page. When one fails after a change to the code, the page is
 * what to update; when it fails after a change to the page, the page is wrong.
 *
 * The same holds for the names the code keeps in step across pages (the surfaces, SAP_RECORD_TOOLS, the
 * Copilot CLI config). The checks of single sentences and names came from docs that drifted from the code
 * (review of 75cc736, P3): each reads the code or a second page as the truth, so the drift cannot come back.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { VERBS } from "../../src/guard/action.js";
import { AGENT_COMMANDS } from "../../src/cli/agent.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { createServer } from "../../src/mcp/server.js";
import { anchors, firstColumn, links, names, page, pages, sections, sorted, tables } from "../helpers/docs-helpers.js";
import type { SystemsAccess } from "../../src/mcp/options.js";

const REPO = resolve(import.meta.dir, "../..");
const BLOB = "https://github.com/DidroAI/sap-ui-mcp/blob/main/";
/** Whitespace as one space: a quote may wrap where the file does not. */
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
/** A file of the repository, as text. */
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

/** The markdown files of a folder, without build output. */
function markdown(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".") || e.name === "dist") continue;
      const path = join(at, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.name.endsWith(".md")) out.push(relative(REPO, path));
    }
  };
  walk(join(REPO, dir));
  return out;
}

/** The surface names of src/core/types.ts. */
const SURFACES = [...(/export type SurfaceName = ([^;]+);/.exec(read("src/core/types.ts"))?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1] as string);

interface Tool {
  name: string;
  inputSchema: { properties?: Record<string, { enum?: string[]; items?: { properties?: Record<string, unknown> } }> };
  outputSchema?: unknown;
  annotations?: Record<string, boolean | undefined>;
}

/** The registry's view of the extension: enough for sap_systems and sap_logon to be listed. */
const systems: SystemsAccess = { list: async () => [], logon: async () => ({ state: "needs_user", system: "x" }) as never };

/** tools/list as a client sees it, for one configuration of the server. */
async function discover(o: { write?: "on" | "off"; extension?: boolean; codeTools?: boolean; recordTools?: boolean; structured?: boolean } = {}): Promise<Tool[]> {
  const before = process.env.SAP_CODE_TOOLS;
  if (o.codeTools) process.env.SAP_CODE_TOOLS = "on";
  else delete process.env.SAP_CODE_TOOLS;
  try {
    const { server } = createServer({
      policy: policyFromEnv({ SAP_WRITE: o.write ?? "on" }),
      surfaces: [new FakeSap()],
      record: { dir: "/nonexistent-docs-test", auto: false, by: "docs test" },
      structured: o.structured ?? false,
      ...(o.extension ? { systems } : {}),
      ...(o.recordTools ? { recordTools: true } : {}),
    });
    const client = new Client({ name: "docs-test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    await client.close();
    return tools as unknown as Tool[];
  } finally {
    if (before === undefined) delete process.env.SAP_CODE_TOOLS;
    else process.env.SAP_CODE_TOOLS = before;
  }
}

describe("docs/reference/tools.md and MCP discovery", async () => {
  const md = page("reference/tools.md");
  const byName = sections(md, 2);
  const plain = await discover();
  const extension = await discover({ extension: true });
  const record = await discover({ recordTools: true });
  const code = await discover({ codeTools: true });
  const off = [...(await discover({ write: "off", extension: true })), ...(await discover({ write: "off", codeTools: true }))];
  const structured = await discover({ structured: true, codeTools: true });
  const all = new Map<string, Tool>([...plain, ...extension, ...record, ...code].map((t) => [t.name, t]));
  const listed = (name: string) => (plain.some((t) => t.name === name) ? "always" : extension.some((t) => t.name === name) ? "SAP_BROWSER=extension" : record.some((t) => t.name === name) ? "SAP_RECORD_TOOLS=on" : "SAP_CODE_TOOLS=on");

  test("the first table lists every tool, and when it is listed", () => {
    const [overview] = tables(md);
    const rows = (overview?.rows ?? []).map((r) => [names(r[0] ?? "")[0] ?? "", r.at(-1) ?? ""] as const);
    expect(sorted(rows.map((r) => r[0]))).toEqual(sorted(all.keys()));
    for (const [name, when] of rows) expect([name, when.replace(/`/g, "")]).toEqual([name, listed(name)]);
  });

  test("each tool has a section, and its parameter table is its input schema", () => {
    for (const [name, tool] of all) {
      const body = byName.get(name);
      expect([name, body !== undefined]).toEqual([name, true]);
      const own = (body ?? "").split(/^### /m)[0] ?? "";
      const documented = firstColumn(own, ["Parameter"]);
      const schema = Object.keys(tool.inputSchema.properties ?? {});
      expect([name, sorted(documented)]).toEqual([name, sorted(schema)]);
      if (!schema.length) expect([name, /Parameters: none\./.test(own)]).toEqual([name, true]);
    }
  });

  test("sap_act's verbs and the fields of a batch step are the schema's", () => {
    const act = all.get("sap_act");
    const verbs = act?.inputSchema.properties?.do?.enum ?? [];
    const doRow = tables(byName.get("sap_act") ?? "").flatMap((t) => t.rows).find((r) => names(r[0] ?? "")[0] === "do");
    expect(sorted(names(doRow?.[1] ?? ""))).toEqual(sorted(verbs));
    const batch = sections(byName.get("sap_act") ?? "", 3).get("Several actions in one call") ?? "";
    const step = Object.keys(act?.inputSchema.properties?.actions?.items?.properties ?? {}).filter((k) => k !== "do");
    expect(sorted(firstColumn(batch, ["Field"]))).toEqual(sorted(step));
  });

  test("the annotations table is what each tool declares; 'see below' where it follows SAP_WRITE", () => {
    const table = tables(byName.get("Annotations") ?? "")[0];
    const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
    expect(sorted((table?.rows ?? []).map((r) => names(r[0] ?? "")[0] ?? ""))).toEqual(sorted(all.keys()));
    for (const row of table?.rows ?? []) {
      const name = names(row[0] ?? "")[0] ?? "";
      const tool = all.get(name);
      const whenOff = off.find((t) => t.name === name) ?? tool;
      hints.forEach((hint, i) => {
        const cell = (row[i + 1] ?? "").trim();
        const on = tool?.annotations?.[hint];
        const varies = on !== whenOff?.annotations?.[hint];
        const said = cell === "see below" ? "varies" : cell === "" ? undefined : cell === "true";
        expect([name, hint, said]).toEqual([name, hint, varies ? "varies" : on]);
      });
    }
  });

  test("the structured content table names the tools that declare an output schema", () => {
    const table = tables(sections(byName.get("Reading answers from code") ?? "", 3).get("Structured content") ?? "")[0];
    expect(sorted((table?.rows ?? []).map((r) => names(r[0] ?? "")[0] ?? ""))).toEqual(sorted(structured.filter((t) => t.outputSchema).map((t) => t.name)));
  });
});

describe("docs/reference/tools.md against the server's code", () => {
  const tools = flat(read("docs/reference/tools.md"));
  const server = readdirSync(new URL("../../src/mcp", import.meta.url)).map((f) => read(`src/mcp/${f}`)).join("\n");

  test("every stopped.why the server sends is listed", () => {
    const listed = /`stopped\.why` is one of (.+?)\. A single/.exec(tools)?.[1] ?? "";
    const sent = new Set(
      [server, read("src/mcp/batch-runner.ts"), read("src/act/batch.ts")].flatMap((src) => [...src.matchAll(/why: "(\w+)"/g)].map((m) => m[1] as string)),
    );
    // The batch's own stops (batch.ts) and the screen moving under the guard (sinceJudged).
    for (const w of ["status", "popup", "screen", "expect"]) sent.add(w);
    for (const w of sent) expect([w, listed.includes(`\`${w}\``)]).toEqual([w, true]);
  });

  test("sessionOpen is an object, as structured.ts declares it", () => {
    expect(read("src/mcp/structured.ts")).toContain("sessionOpen: z.object(");
    expect(tools).not.toContain("sessionOpen?: boolean");
    expect(tools).toContain("sessionOpen?: {source, child?, outcome}");
  });

  test("rows or cols without id is not an error: the only table is read", () => {
    expect(server).toContain(`is the only control with rows on this screen`);
    expect(tools).not.toContain("without `id` is an error");
  });
});

describe("docs/reference/actions.md and the verbs", () => {
  const md = page("reference/actions.md");
  test("one section per verb, and the support table has a row for each", () => {
    const verbs = sections(sections(md, 2).get("Verbs") ?? "", 3);
    expect(sorted([...verbs.keys()].flatMap((t) => t.split(",").map((v) => v.trim())))).toEqual(sorted(VERBS));
    expect(sorted(firstColumn(sections(md, 2).get("Support by surface") ?? "", ["Verb"]))).toEqual(sorted(VERBS));
  });
  test("the concepts page's verb table names the same verbs", () => {
    expect(sorted(firstColumn(page("concepts/actions.md"), ["Verb"]))).toEqual(sorted(VERBS));
  });
});

describe("docs/reference/actions.md against normalizeAction", () => {
  const actions = flat(read("docs/reference/actions.md"));
  const code = read("src/guard/action.ts");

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

/** Every file under src, as text. */
function sources(dir = resolve(import.meta.dir, "../../src")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith(".ts") ? [readFileSync(join(dir, e.name), "utf8")] : []));
}

describe("docs/reference/configuration.md and the settings the code reads", () => {
  // Names that look like settings and are not: a table of keys, SAP's session cookie, the CLI's prefix.
  const NOT_SETTINGS = new Set(["SAP_FUNCTION_KEYS"]);
  // In this block `read` is the settings the source reads, not the file reader at the top.
  const read = sorted(sources().flatMap((s) => [...s.matchAll(/\bSAP_[A-Z][A-Z0-9_]*[A-Z0-9]\b/g)].map((m) => m[0])).filter((n) => !NOT_SETTINGS.has(n)));
  const documented = sorted(firstColumn(page("reference/configuration.md"), ["Variable"]).map((n) => n.replace(/<.*$/, "")));
  test("every SAP_* setting in the source has a row", () => {
    expect(read.filter((n) => !documented.includes(n) && !documented.includes(`${n}_`))).toEqual([]);
  });
  test("every row is a setting the source reads", () => {
    const tests = ["SAP_TEST_CHROME"]; // read by the repository's tests, not by src
    expect(documented.filter((n) => n.startsWith("SAP_") && !read.includes(n) && !read.includes(n.replace(/_$/, "")) && !tests.includes(n) && n !== "SAP_VAR_")).toEqual([]);
  });
});

describe("docs/reference/configuration.md and the variables setup and the CLI read", () => {
  test("configuration.md names the variables setup and the CLI read", () => {
    const page = read("docs/reference/configuration.md");
    for (const v of ["CLAUDE_CONFIG_DIR", "COPILOT_HOME", "CLINE_MCP_SETTINGS_PATH", "NO_COLOR"]) expect([v, page.includes(`\`${v}\``)]).toEqual([v, true]);
  });
});

describe("docs/reference/cli.md and the commands", () => {
  const cli = readFileSync(resolve(import.meta.dir, "../../src/cli.ts"), "utf8");
  const top = [...cli.matchAll(/cmd === "([a-z][a-z-]*)"/g)].map((m) => m[1] ?? "").filter((c) => c !== "help");
  const md = page("reference/cli.md");
  const mentioned = new Set(tables(md).flatMap((t) => t.rows.flatMap((r) => names(r[0] ?? "").concat(...(r[0] ?? "").split(",").map((p) => names(p)[0] ?? "")))));
  test("every command has a row in a table", () => {
    expect(sorted([...top, ...AGENT_COMMANDS]).filter((c) => !mentioned.has(c))).toEqual([]);
  });
  test("every flag the dispatcher reads itself is on the page", () => {
    const flags = sorted([...cli.matchAll(/"(--[a-z-]+)"/g)].map((m) => m[1] ?? ""));
    expect(flags.length).toBeGreaterThan(3);
    expect(flags.filter((f) => !md.includes(f))).toEqual([]);
  });
  test("the replay, export, import and checks sections list every flag their parser takes", () => {
    const parser = readFileSync(resolve(import.meta.dir, "../../src/cli/record.ts"), "utf8");
    const flags = sorted([...parser.matchAll(/"(--[a-z-]+)"/g)].map((m) => m[1] ?? ""));
    const s = sections(md, 2);
    const shown = new Set(["replay", "export", "import", "checks"].flatMap((name) => firstColumn(s.get(name) ?? "", ["Option"])));
    expect(flags.filter((f) => !shown.has(f))).toEqual([]);
  });
  test("the cli page names the sap-gui alias, and the export targets in the example name sap-ts", () => {
    expect(Object.keys(JSON.parse(read("package.json")).bin)).toContain("sap-gui");
    expect(read("docs/reference/cli.md")).toContain("`sap-gui`");
    expect(read("examples/recorded-test/README.md")).toContain("`sap-ts`");
  });
});

describe("docs/reference/capabilities.md: every claim has evidence", () => {
  const md = page("reference/capabilities.md");
  /** The file a link points to, in this checkout: a page of the site, or a file of the repository. */
  const fileOf = (href: string) => {
    const path = href.split("#")[0] ?? "";
    if (href.startsWith(BLOB)) return resolve(REPO, path.slice(BLOB.length));
    return resolve(REPO, "docs/reference", path);
  };
  test("every cell of every method links to a test, a dated run, or what says no", () => {
    const empty: string[] = [];
    for (const t of tables(md).filter((t) => t.header[0] === "Capability"))
      for (const row of t.rows) row.slice(1).forEach((cell, i) => (links(cell).some((l) => l.title) ? undefined : empty.push(`${row[0]} / ${t.header[i + 1]}`)));
    expect(empty).toEqual([]);
  });
  test("a lab-verified cell cites public, dated evidence only: the benchmarks, the network reader's limits, the changelog", () => {
    const allowed = /^(\.\.\/benchmarks\.md#|\.\.\/guides\/network-reader\.md#limits$|https:\/\/github\.com\/DidroAI\/sap-ui-mcp\/blob\/main\/CHANGELOG\.md)/;
    const lab = links(md).filter((l) => l.text.startsWith("lab-verified"));
    expect(lab.length).toBeGreaterThan(5);
    expect(lab.filter((l) => !allowed.test(l.href) || !/\d{4}-\d{2}-\d{2}/.test(l.text)).map((l) => l.href)).toEqual([]);
  });
  test("every quote is in the file its link names", () => {
    const missing: string[] = [];
    for (const l of links(md).filter((l) => l.title)) {
      let text = "";
      try {
        text = readFileSync(fileOf(l.href), "utf8");
      } catch {
        missing.push(`${l.href}: no such file`);
        continue;
      }
      if (!flat(text).includes(flat(l.title ?? ""))) missing.push(`${l.href}: "${l.title}"`);
    }
    expect(missing).toEqual([]);
  });
});

describe("links between pages", () => {
  test("no page has the same id twice: an old anchor must name one place", () => {
    const twice = pages().flatMap((p) => {
      const ids = [...page(p).matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]);
      return ids.filter((id, i) => ids.indexOf(id) !== i).map((id) => `${p}: ${id}`);
    });
    expect(twice).toEqual([]);
  });
  test("every #anchor of a link to a page of the site is a heading or an id on that page", () => {
    const broken: string[] = [];
    for (const from of pages()) {
      for (const l of links(page(from))) {
        if (/^[a-z]+:/i.test(l.href) || !l.href.includes("#")) continue;
        const [path = "", anchor = ""] = l.href.split("#");
        const target = path ? join(dirname(from), path).replace(/\\/g, "/") : from;
        const file = target.endsWith(".md") ? target : `${target}.md`;
        let text: string;
        try {
          text = page(file);
        } catch {
          continue; // a page that does not exist: the docs build fails on it
        }
        if (!anchors(text).has(anchor)) broken.push(`${from}: ${l.href}`);
      }
    }
    expect(broken).toEqual([]);
  });
});

describe("the markdown files outside docs/ name files that exist", () => {
  // Tracked files only (a note of yours is not judged); docs/ has its own build, and the changelog names files as they were.
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.md", ":!docs", ":!CHANGELOG.md"], { cwd: REPO });
  const files = listed.stdout.toString().split("\0").filter((f) => f !== "" && existsSync(join(REPO, f)));

  test("the files are found", () => {
    expect(files).toContain("test/contract/README.md");
    expect(files).toContain("test/surfaces/sapgui/README.md");
  });
  test("every relative link", () => {
    const broken = files.flatMap((f) =>
      links(read(f))
        .map((l) => l.href)
        .filter((href) => !/^(?:[a-z]+:|#|\/)/i.test(href) && !existsSync(join(REPO, dirname(f), href.split("#")[0] ?? "")))
        .map((href) => `${f}: ${href}`),
    );
    expect(broken).toEqual([]);
  });
  test("every path of a source, test or script file, in commands too, with either slash", () => {
    const gone = files.flatMap((f) =>
      [...read(f).matchAll(/(?<![\w./\\-])(?:src|test|scripts)[/\\][\w./\\-]*\.(?:ts|js|mjs|ps1|py|sh)\b/g)]
        .map((m) => m[0].replaceAll("\\", "/"))
        .filter((path) => !existsSync(join(REPO, path)))
        .map((path) => `${f}: ${path}`),
    );
    expect(gone).toEqual([]);
  });
});

describe("docs/faq.md: the SAP GUI symptoms are what doctor prints", () => {
  const code = ["index.ts", "doctor.ts"].map((f) => readFileSync(resolve(import.meta.dir, "../../src/surfaces/sapgui", f), "utf8")).join("\n");
  const section = sections(page("faq.md"), 2).get("Troubleshooting: SAP GUI for Windows (scripting)") ?? "";
  /** Every `✗ <check>: <detail>` the section quotes, its line breaks undone. */
  const quoted = [...section.replace(/\s*\n\s*/g, " ").matchAll(/`✗ ([^:`]+): ([^`]+)`/g)].map((m) => ({ check: m[1] ?? "", detail: m[2] ?? "" }));
  test("the section quotes the checks", () => {
    expect(quoted.length).toBeGreaterThanOrEqual(8);
  });
  test("each check is one doctor has, and each detail starts as the code writes it", () => {
    // The fixed start of a detail: up to a placeholder (<...>, (...), ...) the page puts where the text varies.
    const start = (d: string) => (d.split(/<|\(|\.\.\./)[0] ?? "").trim();
    // The code's strings, each cut into the fixed pieces around its ${...} parts.
    const strings = [...code.matchAll(/`((?:[^`\\]|\\.)*)`|"((?:[^"\\]|\\.)*)"/g)].map((m) => (m[1] ?? m[2] ?? "").split(/\$\{[^}]*\}/));
    // A detail fits a string that it equals, or that it begins as far as the string is fixed.
    const fits = (d: string) =>
      strings.some((pieces) => {
        const head = pieces[0] ?? "";
        if (pieces.length === 1) return head === d;
        return head.trim().length > 0 && (d.startsWith(head) || (head.startsWith(d) && d.length >= 12));
      });
    // A detail that starts with a placeholder (`<error>`): the fixed text after it must be in one of the strings.
    const after = (d: string) => (d.replace(/^<[^>]*>/, "").split(/<|\(|\.\.\./)[0] ?? "").trim();
    const ok = (d: string) => (start(d) ? fits(start(d)) : !after(d) || strings.some((pieces) => pieces.some((p) => p.includes(after(d)))));
    const wrong = [
      ...quoted.filter((q) => !code.includes(`"${q.check}"`) && !code.includes(`'${q.check}'`)).map((q) => `check "${q.check}"`),
      ...quoted.filter((q) => !ok(q.detail)).map((q) => `${q.check}: "${start(q.detail) || after(q.detail)}"`),
    ];
    expect(wrong).toEqual([]);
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
      for (const dir of [...SURFACES.map((s) => `src/surfaces/${s}`), "src/surfaces/diag", "src/surfaces/diag/decoder"]) expect([p, dir, read(p).includes(dir)]).toEqual([p, dir, true]);
  });

  test("the comparison counts four surfaces, and the ledger is no longer something others have", () => {
    const page = flat(read("docs/comparison.md"));
    expect(page).not.toContain("Three surfaces");
    expect(page).toContain("Four surfaces");
    expect(page).not.toContain("an audit log (kts982)");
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
