import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORMAT, parseTest, type SapTest, serializeTest } from "../src/record/format.js";
import { commandsOf, libraryCommand, scanLibrary, shellArg } from "../src/record/library.js";
import { fullPath, writeReceipt } from "../src/record/receipts.js";
import { esc } from "../src/trace/html.js";
import type { ReplayResult } from "../src/record/replay.js";

/** A synthetic recording: no real system, values made up. */
function recording(name: string, more: Partial<SapTest["recorded"]> = {}, steps: SapTest["steps"] = []): SapTest {
  return {
    format: FORMAT,
    name,
    recorded: { at: "2026-12-01T10:00:00.000Z", by: "test", surface: "webgui", system: "ABA", client: "800", ...more },
    start: { transaction: "ZA03" },
    variables: {},
    steps: steps.length
      ? steps
      : [
          { action: { do: "okcode", value: "/nZA03" }, risk: "navigate", on: { transaction: "SESSION_MANAGER" }, after: { transaction: "ZA03" } },
          { action: { do: "set", id: "ctxtZORD-VBELN", value: "5001" }, risk: "navigate", on: { transaction: "ZA03" } },
          { action: { do: "key", key: 0 }, risk: "read", on: { transaction: "ZA03" } },
        ],
  };
}

const result = (name: string, passed: boolean, steps: number): ReplayResult => ({
  name,
  passed,
  system: "ABA/800",
  surface: "webgui",
  steps: Array.from({ length: steps }, (_, i) => ({ n: i + 1, outcome: passed || i < steps - 1 ? "pass" : "fail", ms: 1, failures: [], warnings: [], passed: [] })),
  variables: {},
  ms: 10,
});

async function folder() {
  const root = await mkdtemp(join(tmpdir(), "saplib-"));
  const dir = join(root, "sap-tests");
  const state = join(root, "state");
  await mkdir(dir);
  return { root, dir, state };
}

/** Makes a link; false on Windows without the right to make one. */
async function linked(target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path);
    return true;
  } catch (e) {
    if (process.platform === "win32" && (e as NodeJS.ErrnoException).code === "EPERM") return false;
    throw e;
  }
}

describe("library", () => {
  test("lists recordings and workflows: who, when, where, steps, writes, last replay", async () => {
    const { dir, state } = await folder();
    const display = parseTest(serializeTest(recording("Display order", { actor: "agent" })));
    await writeFile(join(dir, "display.saptest.json"), serializeTest(display));
    const person = recording("Change by hand", { actor: "person", at: "2026-12-03T09:00:00.000Z" }, [
      { action: { do: "okcode", value: "/nZA02" }, observed: true, risk: "navigate", after: { transaction: "ZA02" } },
      { action: { do: "key", key: 11 }, observed: true, risk: "commit", wrote: "observed", on: { transaction: "ZA02" } },
    ]);
    await writeFile(join(dir, "change.saptest.json"), serializeTest(person));
    await writeFile(join(dir, "old.saptest.json"), serializeTest(recording("Old one", {}, [{ action: { do: "key", key: 11 }, risk: "commit" }])));
    await writeFile(join(dir, "lookup.sap.ts"), `// @sap-workflow {"description":"Look up an order","inputs":{},"verifies":"it opens"}\nimport { test } from "sap-ui-automation/test";\ntest("x", async ({ sap }) => { await sap.okcode("/nZA03"); });\n`);
    await writeFile(join(dir, "notes.txt"), "not listed");
    await writeReceipt(state, join(dir, "display.saptest.json"), display, result("Display order", true, 3), "off");
    await writeReceipt(state, join(dir, "display.saptest.json"), display, result("Display order", false, 2), "off");

    const entries = await scanLibrary(dir, state);
    expect(entries.map((e) => e.name).sort()).toEqual(["Change by hand", "Display order", "Old one", "lookup"]);
    const by = Object.fromEntries(entries.map((e) => [e.name, e]));
    expect(by["Change by hand"]).toMatchObject({ kind: "recording", actor: "person", writes: "wrote", steps: 2, transactions: ["ZA03", "ZA02"], system: "ABA", client: "800" });
    expect(by["Display order"]).toMatchObject({ actor: "agent", transactions: ["ZA03"], steps: 3, last: { status: "failed", system: "ABA/800", steps: { passed: 1, total: 3 } } });
    expect(by["Display order"]?.writes).toBeUndefined();
    expect(by["Display order"]?.last?.lastPass).toBeDefined();
    expect(by["Old one"]).toMatchObject({ actor: "unknown", writes: "may write" });
    expect(by.lookup).toMatchObject({ kind: "workflow", actor: "unknown", description: "Look up an order", transactions: ["ZA03"] });
    expect(by.lookup?.writes).toBeUndefined();
    // Newest first: the workflow was saved just now.
    expect(entries.map((e) => e.name)).toEqual(["lookup", "Change by hand", "Display order", "Old one"]);
  });

  test("a replay result is for the content it ran: recorded again at the same path, the recording has no last replay", async () => {
    const { dir, state } = await folder();
    const path = join(dir, "check.saptest.json");
    const first = parseTest(serializeTest(recording("Check")));
    await writeFile(path, serializeTest(first));
    await writeReceipt(state, path, first, result("Check", true, 3), "off");
    expect((await scanLibrary(dir, state))[0]?.last).toMatchObject({ status: "passed", steps: { passed: 3, total: 3 } });
    const again = recording("Check", { system: "XYZ", at: "2026-12-04T10:00:00.000Z" }, [{ action: { do: "okcode", value: "/nZA03" }, risk: "navigate" }]);
    await writeFile(path, serializeTest(again));
    expect((await scanLibrary(dir, state))[0]?.last).toBeUndefined();
    // A failure of the new content does not carry the old content's pass.
    await writeReceipt(state, path, parseTest(serializeTest(again)), result("Check", false, 1), "off");
    const last = (await scanLibrary(dir, state))[0]?.last;
    expect(last).toMatchObject({ status: "failed", steps: { passed: 0, total: 1 } });
    expect(last?.lastPass).toBeUndefined();
  });

  test("a resumed or repaired run writes no receipt: the file as saved did not run end to end", async () => {
    const { dir, state } = await folder();
    const path = join(dir, "check.saptest.json");
    const t = parseTest(serializeTest(recording("Check")));
    await writeFile(path, serializeTest(t));
    await writeReceipt(state, path, t, { ...result("Check", true, 2), from: 2 }, "off");
    const repaired = result("Check", true, 3);
    repaired.steps[0]!.repair = { why: "a popup", outcome: "repaired", did: [] };
    await writeReceipt(state, path, t, repaired, "off");
    expect((await scanLibrary(dir, state))[0]?.last).toBeUndefined();
  });

  test("the page: one file in the state folder, trace pages beside it, nothing written in the recordings folder", async () => {
    const { dir, state } = await folder();
    await writeFile(join(dir, "display.saptest.json"), serializeTest(recording("Display order", { actor: "person" })));
    await writeFile(join(dir, "gone.saptest.json"), serializeTest(recording("Gone")));
    const before = await readdir(dir);
    const out: string[] = [];
    let opened: string | undefined;
    expect(await libraryCommand(["--dir", dir, "--open"], { state, out: (s) => out.push(s), err: () => {}, open: (p) => (opened = p), env: {} })).toBe(0);
    const page = join(state, "library.html");
    expect(out).toEqual([page]);
    expect(opened).toBe(page);
    expect(await readdir(dir)).toEqual(before);
    const html = await readFile(page, "utf8");
    expect(html).toContain("made by a person");
    expect(html).toContain("Last replay: none yet");
    // The path with links resolved (macOS /private/var, Windows short names).
    expect(html).toContain(`sap-ui-automation replay ${esc(shellArg(await fullPath(join(dir, "display.saptest.json"))))}`);
    expect(html).toContain("--to vbs");
    const traces = await readdir(join(state, "library"));
    expect(traces.length).toBe(2);
    expect(html).toContain(`href="library/${traces.find((t) => t.startsWith("display-"))}"`);
    // No network: nothing loaded from anywhere, a CSP that allows none.
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/https?:\/\//);
    // A recording removed: its trace page goes at the next run.
    await rm(join(dir, "gone.saptest.json"));
    expect(await libraryCommand(["--dir", dir], { state, out: () => {}, err: () => {}, env: {} })).toBe(0);
    expect((await readdir(join(state, "library"))).length).toBe(1);
  });

  test("every text from a file is escaped: a name with <script> stays text", async () => {
    const { dir, state } = await folder();
    const evil = `<script>alert("x")</script><img src=x onerror=alert(1)>`;
    await writeFile(join(dir, "evil.saptest.json"), serializeTest({ ...recording(evil, { system: `"><script>1</script>` }), description: "</style><script>2</script>" }));
    // Windows refuses < and > in a file name.
    const odd = process.platform === "win32" ? "it's & $x.saptest.json" : "it's <b>.saptest.json";
    await writeFile(join(dir, odd), serializeTest(recording("quote")));
    expect(await libraryCommand(["--dir", dir], { state, out: () => {}, err: () => {}, env: {} })).toBe(0);
    const html = await readFile(join(state, "library.html"), "utf8");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
    expect(html.match(/<script[\s>]/gi)?.length).toBe(1); // the page's own
    expect(html).not.toContain("</style><script>");
    // The path with a quote and <: escaped in the page, quoted for the shell.
    expect(html).toContain(process.platform === "win32" ? "it&#39;s &amp; $x.saptest.json" : "it&#39;s &lt;b&gt;.saptest.json");
  });

  test("a link, a broken file and a folder are listed as not read; the link's target is never read", async () => {
    const { root, dir, state } = await folder();
    const secret = join(root, "secret.saptest.json");
    await writeFile(secret, serializeTest(recording("Not mine")));
    const made = await linked(secret, join(dir, "link.saptest.json"));
    await writeFile(join(dir, "broken.saptest.json"), "{ not json");
    await mkdir(join(dir, "folder.saptest.json"));
    const entries = await scanLibrary(dir, state);
    const by = Object.fromEntries(entries.map((e) => [e.name, e]));
    if (made) expect(by["link.saptest.json"]).toMatchObject({ error: "a link: not read", file: join(dir, "link.saptest.json") });
    expect(entries.some((e) => e.name === "Not mine")).toBe(false);
    expect(by["broken.saptest.json"]?.error).toContain("not JSON");
    expect(by["folder.saptest.json"]?.error).toBe("not a regular file: not read");
    expect(await libraryCommand(["--dir", dir], { state, out: () => {}, err: () => {}, env: {} })).toBe(0);
    const html = await readFile(join(state, "library.html"), "utf8");
    expect(html).toContain("Not listed:");
    // The page does not name where the link points.
    expect(html).not.toContain("secret.saptest.json");
  });

  test("SAP_RECORD_DIR is the default folder; an empty one says so; an unknown option is refused", async () => {
    const { root, dir, state } = await folder();
    const err: string[] = [];
    expect(await libraryCommand([], { state, cwd: root, env: { SAP_RECORD_DIR: dir }, out: () => {}, err: (s) => err.push(s) })).toBe(0);
    expect(err[0]).toContain(`No recordings or workflows in ${dir}`);
    expect(await readFile(join(state, "library.html"), "utf8")).toContain("No recordings or workflows here yet");
    expect(await libraryCommand(["--nope"], { state, env: {}, out: () => {}, err: (s) => err.push(s) })).toBe(2);
    expect(err.at(-1)).toContain("Unknown option --nope");
  });

  test("commands: quoted for the shell when the path needs it", () => {
    expect(shellArg("/a/b.saptest.json", "linux")).toBe("/a/b.saptest.json");
    expect(shellArg("/a b/it's.saptest.json", "linux")).toBe(`'/a b/it'\\''s.saptest.json'`);
    expect(shellArg("/a/$(rm).json", "linux")).toBe(`'/a/$(rm).json'`);
    expect(shellArg("C:\\a\\b.saptest.json", "win32")).toBe("C:\\a\\b.saptest.json");
    expect(shellArg("C:\\my tests\\x.json", "win32")).toBe('"C:\\my tests\\x.json"');
    // PowerShell runs $(...), $var and backtick escapes in double quotes: a literal in single quotes then.
    expect(shellArg("C:\\rec\\x$(Start-Process calc).saptest.json", "win32")).toBe("'C:\\rec\\x$(Start-Process calc).saptest.json'");
    expect(shellArg("C:\\rec\\it's `n $env:X.json", "win32")).toBe("'C:\\rec\\it''s `n $env:X.json'");
    expect(shellArg("C:\\rec\\a\u2019b$x.json", "win32")).toBe("'C:\\rec\\a\u2019\u2019b$x.json'");
    // cmd expands %VAR% even in double quotes, and splits words at , ; and =.
    expect(shellArg("C:\\rec\\%PATH%.json", "win32")).toBe("'C:\\rec\\%PATH%.json'");
    expect(shellArg("C:\\rec\\a,b=c.json", "win32")).toBe('"C:\\rec\\a,b=c.json"');
    const c = commandsOf({ kind: "workflow", file: "/t/x.sap.ts", name: "x", actor: "unknown", transactions: [] }, "linux");
    expect(c).toEqual({ run: "sap-ui-automation test /t/x.sap.ts", exports: [] });
  });
});
