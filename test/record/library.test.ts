/**
 * The library (cli/library.ts): the page that lists recordings and workflows with their last run (receipts), and the
 * commands it shows; then the side panel's way to it: the recording's name before Start, the link after Stop.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FORMAT, parseTest, type SapTest, serializeTest } from "../../src/view/format.js";
import { commandsOf, libraryCommand, NO_COMMAND, renderLibraryHtml, scanLibrary, shellArg, type LibraryEntry, writeLibrary } from "../../src/cli/library.js";
import { exportSapTs } from "../../src/record/export/sap-ts.js";
import { libraryWriter, panelRecorder } from "../../src/mcp/record-panel.js";
import { fullPath, receiptWriter, writeReceipt } from "../../src/record/receipts.js";
import { workflowRevisionPath } from "../../src/runner/workflow.js";
import { esc } from "../../src/trace/html.js";
import type { ReplayResult } from "../../src/record/replay.js";
import { tempDirs } from "../helpers/tmp.js";
import { Masker, masker, resetMasker, setMasker } from "../../src/mask/mask.js";
import { workerSource } from "../helpers/extension-worker.js";

const tmp = tempDirs();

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
  const root = await tmp("saplib-");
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
    // Code is never "reads only": a read of it cannot prove it does not save.
    expect(by.lookup?.writes).toBe("unknown");
    // Newest first: the workflow was saved just now.
    expect(entries.map((e) => e.name)).toEqual(["lookup", "Change by hand", "Display order", "Old one"]);
  });

  test("a workflow exported from a recording says who did its steps, from recorded.actor and nothing more (SAP-177)", async () => {
    const { dir, state } = await folder();
    const by = "user-name-of-somebody";
    const files = {
      person: exportSapTs(recording("p", { actor: "person", by })),
      "person-tidy": exportSapTs(recording("p", { actor: "person", by }), { tidy: true }),
      agent: exportSapTs(recording("a", { actor: "agent", by })),
      // Saved by the agent with a header line in front: the line still counts.
      headed: `// @sap-workflow {"description":"Look up","inputs":{},"verifies":"it opens"}\n${exportSapTs(recording("h", { actor: "person", by }))}`,
      // A recording made before files said, and code nobody recorded.
      old: exportSapTs({ ...recording("o", { by }), description: "Recorded by a person on webgui" }),
      hand: `import { test } from "sap-ui-automation/test";\ntest("x", async ({ sap }) => { await sap.okcode("/nZA03"); });\n// Recorded by a person on webgui.\n`,
    };
    for (const [name, code] of Object.entries(files)) {
      expect(code).not.toContain(by);
      await writeFile(join(dir, `${name}.sap.ts`), code);
    }
    const entries = await scanLibrary(dir, state);
    expect(Object.fromEntries(entries.map((e) => [e.name, e.actor]))).toEqual({ person: "person", "person-tidy": "person", agent: "agent", headed: "person", old: "unknown", hand: "unknown" });
    const html = renderLibraryHtml(entries.filter((e) => e.name === "person"), { dir, at: new Date(0), linkDir: "library", platform: "linux" });
    expect(html).toContain("made by a person");
  });

  test("subfolders are read: recordings and workflows, each with its own path, receipt and screenshots (SAP-177)", async () => {
    const { dir, state } = await folder();
    const sub = join(dir, "sales", "orders");
    await mkdir(join(sub, "check.trace"), { recursive: true });
    const png = Buffer.from("89504e470d0a1a0a00", "hex");
    await writeFile(join(sub, "check.trace", "step-1.png"), png);
    const t = parseTest(serializeTest(recording("Sub check", { actor: "person" }, [{ action: { do: "okcode", value: "/nZA03" }, risk: "navigate", shot: "check.trace/step-1.png" }])));
    await writeFile(join(sub, "check.saptest.json"), serializeTest(t));
    await writeReceipt(state, join(sub, "check.saptest.json"), t, result("Sub check", true, 1), "off");
    await writeFile(join(sub, "check.sap.ts"), exportSapTs(t));
    await writeFile(join(dir, "check.sap.ts"), exportSapTs(recording("Top")));
    // Not the library's: the runner's traces, the workflow copies and receipts, packages.
    for (const skipped of ["sap-results", ".sap-code-runs", ".workflows", "node_modules"]) {
      await mkdir(join(dir, "sales", skipped), { recursive: true });
      await writeFile(join(dir, "sales", skipped, "x.saptest.json"), serializeTest(recording("Not listed")));
    }
    expect(await libraryCommand(["--dir", dir], { state, out: () => {}, err: () => {}, env: {} })).toBe(0);
    const entries = await scanLibrary(dir, state);
    const real = await fullPath(sub);
    expect(entries.map((e) => e.file).sort()).toEqual([await fullPath(join(dir, "check.sap.ts")), join(real, "check.sap.ts"), join(real, "check.saptest.json")].sort());
    expect(entries.find((e) => e.kind === "recording")).toMatchObject({ name: "Sub check", last: { status: "passed" } });
    const [page] = await readdir(join(state, "library"));
    expect(await readFile(join(state, "library", page as string), "utf8")).toContain(`data:image/png;base64,${png.toString("base64")}`);
  });

  test("a linked folder is not read, inside or outside the library, and a loop ends (SAP-177)", async () => {
    const { root, dir, state } = await folder();
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.saptest.json"), serializeTest(recording("Not mine")));
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "sub", "mine.saptest.json"), serializeTest(recording("Mine")));
    // A junction on Windows needs no right to make links.
    await symlink(outside, join(dir, "sub", "out"), "junction");
    await symlink(dir, join(dir, "sub", "loop"), "junction");
    await linked(join(outside, "secret.saptest.json"), join(dir, "sub", "link.saptest.json"));
    const entries = await scanLibrary(dir, state);
    expect(entries.filter((e) => !e.error).map((e) => e.name)).toEqual(["Mine"]);
    for (const e of entries.filter((x) => x.error)) expect(e).toMatchObject({ name: "link.saptest.json", error: "a link: not read" });
    expect(JSON.stringify(entries)).not.toContain("secret");
    // The library folder itself may be a link: it is the one that was asked for.
    await symlink(dir, join(root, "lib"), "junction");
    expect((await scanLibrary(join(root, "lib"), state)).filter((e) => !e.error).map((e) => e.name)).toEqual(["Mine"]);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a subfolder that cannot be read is named, and the rest is listed (SAP-177)", async () => {
    const { dir, state } = await folder();
    const shut = join(dir, "shut");
    await mkdir(shut);
    await writeFile(join(dir, "mine.saptest.json"), serializeTest(recording("Mine")));
    await chmod(shut, 0o000);
    try {
      const entries = await scanLibrary(dir, state);
      expect(entries.map((e) => e.name).sort()).toEqual(["Mine", "shut"]);
      expect(entries.find((e) => e.name === "shut")).toMatchObject({ kind: "folder", error: expect.stringContaining("EACCES") });
    } finally {
      await chmod(shut, 0o700);
    }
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

  test("checks proposed at Stop: listed with the command that adds them (SAP-225)", async () => {
    const { dir, state } = await folder();
    const t = recording("By hand", { actor: "person" });
    t.proposed = [{ step: 3, expect: { check: "transaction", op: "equals", value: "ZA03" } }, { step: 3, expect: { check: "title", op: "equals", value: "<b>Display</b>" } }];
    await writeFile(join(dir, "by-hand.saptest.json"), serializeTest(t));
    await writeFile(join(dir, "plain.saptest.json"), serializeTest(recording("Plain")));
    const [a, b] = (await scanLibrary(dir, state)).sort((x, y) => x.name.localeCompare(y.name));
    expect(a?.proposed).toEqual(['the transaction is "ZA03" after step 3', 'the window title is "<b>Display</b>" after step 3']);
    expect(b?.proposed).toBeUndefined();
    const html = renderLibraryHtml([a as LibraryEntry, b as LibraryEntry], { dir, at: new Date(0), linkDir: "library", platform: "linux" });
    expect(html).toContain("2 checks proposed, not added yet");
    expect(html).toContain(esc(`sap-ui-automation checks ${shellArg(a?.file ?? "", "linux")} --accept all`));
    expect(html).toContain("&lt;b&gt;Display&lt;/b&gt;");
    expect(html.match(/checks proposed/g)?.length).toBe(1);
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
    // cmd expands %VAR% in double quotes and anywhere outside them: no command.
    expect(shellArg("C:\\rec\\%PATH%.json", "win32")).toBeUndefined();
    expect(shellArg("C:\\rec\\a,b=c.json", "win32")).toBe('"C:\\rec\\a,b=c.json"');
    // & | < > ^ are text in double quotes, for both shells.
    expect(shellArg("C:\\rec\\a&b|c^d.json", "win32")).toBe('"C:\\rec\\a&b|c^d.json"');
    // cmd does not take ' as a quote: with a $ (PowerShell) and an & (cmd), no quoting is safe in both.
    expect(shellArg("C:\\sap-tests\\a$&calc&.saptest.json", "win32")).toBeUndefined();
    expect(shellArg("C:\\sap-tests\\a`|calc.saptest.json", "win32")).toBeUndefined();
    expect(shellArg("C:\\sap-tests\\a$^b.saptest.json", "win32")).toBeUndefined();
    expect(shellArg("C:\\sap-tests\\a$<b.saptest.json", "win32")).toBeUndefined();
    const c = commandsOf({ kind: "workflow", file: "/t/x.sap.ts", name: "x", actor: "unknown", transactions: [] }, "linux");
    expect(c).toEqual({ run: "sap-ui-automation test /t/x.sap.ts", exports: [] });
  });
  test("Windows commands: every word shown runs nothing in cmd or in PowerShell", () => {
    // How each shell reads the word, from its own rules: what it would run or expand.
    const cmdRuns = (w: string) => (w.startsWith('"') ? /[%"]/.test(w.slice(1, -1)) : /[&|<>^%"]/.test(w));
    const psRuns = (w: string) =>
      w.startsWith('"') ? /[$`"\u201c\u201d\u201e]/.test(w.slice(1, -1)) : w.startsWith("'") ? /(^|[^'\u2018\u2019\u201a\u201b])['\u2018\u2019\u201a\u201b]([^'\u2018\u2019\u201a\u201b]|$)/.test(w.slice(1, -1)) : /[^A-Za-z0-9_.:\\/-]/.test(w);
    const chars = ["a", " ", "$", "`", "%", "&", "|", "<", ">", "^", "'", "\u2019", "(", ")", "!", ";", ",", "=", "\u201c"];
    let shown = 0;
    let hidden = 0;
    for (const x of chars)
      for (const y of chars) {
        const w = shellArg(`C:\\rec\\${x}b${y}.saptest.json`, "win32");
        if (w === undefined) {
          hidden++;
          continue;
        }
        shown++;
        expect([w, cmdRuns(w)]).toEqual([w, false]);
        expect([w, psRuns(w)]).toEqual([w, false]);
      }
    expect(shown).toBeGreaterThan(0);
    expect(hidden).toBeGreaterThan(0);
  });

  test("a path no command is safe for gets no command and says why", () => {
    const e: LibraryEntry = { kind: "recording", file: "C:\\sap-tests\\a$&calc&.saptest.json", name: "x", actor: "person", transactions: [], steps: 1 };
    expect(commandsOf(e, "win32")).toBeUndefined();
    const html = renderLibraryHtml([e], { dir: "C:\\sap-tests", at: new Date("2026-12-06T00:00:00Z"), linkDir: "library", platform: "win32" });
    expect(html).not.toContain("sap-ui-automation replay");
    expect(html).not.toContain("--to vbs");
    expect(html).not.toContain('class="copy"');
    expect(html).toContain(esc(NO_COMMAND));
    // The same path on Linux is one quoted word.
    expect(commandsOf({ ...e, file: "/t/a$&calc&.saptest.json" }, "linux")?.run).toBe("sap-ui-automation replay '/t/a$&calc&.saptest.json'");
  });

  test("a workflow is never 'reads only': a press of a popup's Yes saves and its code does not say so", async () => {
    const { dir, state } = await folder();
    const head = `import { test } from "sap-ui-automation/test";\n`;
    await writeFile(join(dir, "popup.sap.ts"), `${head}test("x", async ({ sap }) => { await sap.okcode("/nZA02"); await sap.press("wnd[1]/usr/btnSPOP-OPTION1"); });\n`);
    await writeFile(join(dir, "save.sap.ts"), `${head}test("x", async ({ sap }) => { await sap.okcode("/nZA02"); await sap.press("wnd[0]/tbar[0]/btn[11]"); });\n`);
    const by = Object.fromEntries((await scanLibrary(dir, state)).map((e) => [e.name, e]));
    expect(by.popup?.writes).toBe("unknown");
    expect(by.save?.writes).toBe("may write");
    expect(await libraryCommand(["--dir", dir], { state, out: () => {}, err: () => {}, env: {} })).toBe(0);
    const html = await readFile(join(state, "library.html"), "utf8");
    expect(html).not.toContain("reads only");
    expect(html).toContain("writes: unknown");
    expect(html.match(/class="entry writes"/g)?.length).toBe(1);
  });

  test("a workflow shows its last sap_workflow_run, from its receipt in .workflows beside it", async () => {
    const { dir, state } = await folder();
    const file = join(dir, "lookup.sap.ts");
    const src = `import { test } from "sap-ui-automation/test";\ntest("x", async ({ sap }) => { await sap.okcode("/nZA03"); });\n`;
    await writeFile(file, src);
    await mkdir(join(dir, ".workflows"));
    const ctx = { surface: "webgui", write: "off" };
    const receipt = { latest: { ...ctx, at: "2026-12-05T10:00:00.000Z", status: "failed" }, lastPass: { ...ctx, at: "2026-12-04T10:00:00.000Z" } };
    await writeFile(`${workflowRevisionPath(await fullPath(file), src)}.status.json`, JSON.stringify(receipt));
    const [e] = await scanLibrary(dir, state);
    expect(e?.last).toEqual({ status: "failed", at: "2026-12-05T10:00:00.000Z", via: "sap_workflow_run", lastPass: "2026-12-04T10:00:00.000Z" });
    expect(await libraryCommand(["--dir", dir], { state, out: () => {}, err: () => {}, env: {} })).toBe(0);
    expect(await readFile(join(state, "library.html"), "utf8")).toContain("Last run (sap_workflow_run): <span class=\"fail\">failed</span> 2026-12-05T10:00:00.000Z. Last passed 2026-12-04T10:00:00.000Z");
  });

  test("a resumed or repaired run that stops before any step writes no receipt: it is decided from what was asked", async () => {
    const { dir, state } = await folder();
    const path = join(dir, "check.saptest.json");
    const t = parseTest(serializeTest(recording("Check")));
    await writeFile(path, serializeTest(t));
    // What replay() answers when "from" is out of range: no from in the result, no steps.
    const stopped: ReplayResult = { ...result("Check", false, 0), aborted: '"from" is a step of the test, 1 to 3 (got 99)' };
    await writeReceipt(state, path, t, stopped, "off", new Date(), { from: 99 });
    await writeReceipt(state, path, t, stopped, "off", new Date(), { repair: { why: "x" } });
    expect((await scanLibrary(dir, state))[0]?.last).toBeUndefined();
    const write = receiptWriter(state, "off");
    await write(path, t, stopped, { from: 99 });
    expect((await scanLibrary(dir, state))[0]?.last).toBeUndefined();
    // Asked nothing: the same stop is a failed full run.
    await write(path, t, stopped);
    expect((await scanLibrary(dir, state))[0]?.last).toMatchObject({ status: "failed", steps: { passed: 0, total: 3 } });
  });

  test("a receipt that cannot be written never fails the replay, and is said once", async () => {
    const { root, dir } = await folder();
    const path = join(dir, "check.saptest.json");
    const t = parseTest(serializeTest(recording("Check")));
    await writeFile(path, serializeTest(t));
    // The state folder is a file: no folder can be made in it.
    const state = join(root, "state-is-a-file");
    await writeFile(state, "x");
    const warned: string[] = [];
    const write = receiptWriter(state, "off", (s) => warned.push(s));
    await write(path, t, result("Check", true, 3));
    await write(path, t, result("Check", false, 3));
    expect(warned.length).toBe(1);
    expect(warned[0]).toContain("could not be saved");
    expect(warned[0]).toContain("library page will not show it");
  });
});

/*
 * The side panel after SAP-177 (d): a field that names the recording before Start, and after Stop a link to
 * the library page that lists it. The server writes the page (cli/library.ts writeLibrary) and names it as a
 * file:// URL; the extension keeps only a local file named library.html and opens it in a tab.
 */
const ext = resolve(import.meta.dir, "../../extension");
const record = (await import(resolve(ext, "record.js"))) as {
  recordView(s: unknown, said?: string, proposed?: { name: string; checks: { n: number; text: string }[] } | null, library?: boolean): { hidden: boolean; on: boolean; name: boolean; library: boolean; button: { action: string; disabled: boolean } | null; checks?: { n: number; text: string }[] };
};
const bg = workerSource();
const from = bg.indexOf("function libraryUrl(");
const libraryUrl = new Function(`${bg.slice(from, bg.indexOf("\n}\n", from) + 3)}\nreturn libraryUrl;`)() as (u: unknown) => string;

describe("the panel's recording box", () => {
  const tab = { tabId: 5, shared: true, system: "s1", kind: "webgui" };
  const base = { status: "connected", currentTab: tab, recording: null, recordingDisabled: false, serverRecords: true };

  test("the name field shows with a Start that can be pressed, not while recording or when Start is off", () => {
    expect(record.recordView(base).name).toBe(true);
    expect(record.recordView({ ...base, status: "disconnected" }).name).toBe(false);
    expect(record.recordView({ ...base, currentTab: { ...tab, kind: "fiori" } }).name).toBe(false);
    expect(record.recordView({ ...base, recording: { state: "on", name: "x", steps: 1, actor: "person", tabId: 5 } }).name).toBe(false);
  });

  test("the library link shows after a Stop that named the page, until a recording runs again", () => {
    const said = "Saved 3 steps to /x/a.saptest.json.";
    expect(record.recordView(base, said, null, true).library).toBe(true);
    expect(record.recordView({ ...base, currentTab: null }, said, null, true)).toMatchObject({ hidden: false, library: true });
    expect(record.recordView(base, said, null, false).library).toBe(false);
    expect(record.recordView(base, "", null, true).library).toBe(false);
    expect(record.recordView({ ...base, recording: { state: "on", name: "x", steps: 0, actor: "person", tabId: 5 } }, said, null, true).library).toBe(false);
    // With checks proposed at the same Stop: the boxes and the link, both.
    expect(record.recordView(base, said, { name: "a", checks: [{ n: 1, text: "status bar says saved" }] }, true)).toMatchObject({ library: true, button: { action: "accept" }, checks: [{ n: 1 }] });
  });

  test("the panel sends the name with Start and opens the library through the extension", () => {
    const panel = readFileSync(resolve(ext, "panel.js"), "utf8");
    expect(panel).toContain("recordView(s, recordSaid, recordProposed, recordLibrary)");
    expect(panel).toContain('send({ cmd: "record", action, tabId: activeTabId, ...(name ? { name } : {}) })');
    expect(panel).toContain('send({ cmd: "openLibrary" })');
    const html = readFileSync(resolve(ext, "panel.html"), "utf8");
    expect(html).toContain('id="record-name"');
    expect(html).toContain('maxlength="80"');
    expect(html).toContain('id="record-library"');
  });
});

describe("the library page the extension opens", () => {
  test("only a local file named library.html", () => {
    expect(libraryUrl("file:///home/u/.local/state/sap-ui-automation/library.html")).toBe("file:///home/u/.local/state/sap-ui-automation/library.html");
    expect(libraryUrl("file:///C:/Users/u/AppData/Local/sap-ui-automation/library.html")).toBe("file:///C:/Users/u/AppData/Local/sap-ui-automation/library.html");
    for (const u of ["https://evil.example/library.html", "file:///etc/passwd", "file:///x/library.html?x=1", "file://host/share/library.html", "javascript:alert(1)//library.html", 7, undefined])
      expect(libraryUrl(u)).toBe("");
  });
});

describe("the server's answer to Stop", () => {
  const recorder = (file: string) => ({ current: { name: "by hand", recorded: { actor: "person" }, steps: [{}, {}] }, file });
  const controls = { stop: async () => ({ content: [{ type: "text", text: "Saved." }] }) };

  test("names the library page the writer made for the recording's folder", async () => {
    const folders: string[] = [];
    const stop = panelRecorder({ target: async () => ({}) as never }, recorder("/rec/sap-tests/by-hand.saptest.json") as never, controls as never, async (folder) => {
      folders.push(folder);
      return "file:///state/library.html";
    });
    expect(await stop({ action: "stop" })).toEqual({ state: "off", name: "by hand", steps: 2, message: "Saved 2 steps to /rec/sap-tests/by-hand.saptest.json.", library: "file:///state/library.html" });
    expect(folders).toEqual(["/rec/sap-tests"]);
  });

  test("SAP_MASK_FIELDS: a hidden value is not in what the panel shows, and the link stays", async () => {
    setMasker(new Masker(["customer"]));
    try {
      masker().learn("CUST-7781-X");
      const t = { current: { name: "for CUST-7781-X", recorded: { actor: "person" }, steps: [{}], proposed: [] }, file: "/rec/a.saptest.json" };
      const stop = panelRecorder({ target: async () => ({}) as never }, t as never, controls as never, async () => "file:///state/library.html");
      const r = await stop({ action: "stop" });
      expect(r).toMatchObject({ name: "for [masked]", library: "file:///state/library.html" });
    } finally {
      resetMasker();
    }
  });

  test("no writer, or one that fails: no link, the recording is still saved", async () => {
    const none = panelRecorder({ target: async () => ({}) as never }, recorder("/rec/a.saptest.json") as never, controls as never);
    expect((await none({ action: "stop" })).library).toBeUndefined();
    const failing = panelRecorder({ target: async () => ({}) as never }, recorder("/rec/a.saptest.json") as never, controls as never, async () => {
      throw new Error("disk full");
    });
    expect(await failing({ action: "stop" })).toMatchObject({ state: "off", message: "Saved 2 steps to /rec/a.saptest.json." });
  });

  test("the page lists the recording, in the state folder, not the recordings folder", async () => {
    const dir = await tmp("sap-lib-rec-");
    const state = await tmp("sap-lib-state-");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "va03-by-hand.saptest.json"), JSON.stringify({ format: FORMAT, name: "VA03 by hand", recorded: { at: "2026-12-21T10:00:00Z", surface: "webgui", actor: "person" }, start: {}, variables: {}, steps: [{ action: { do: "okcode", value: "/nVA03" } }] }));
    const url = await libraryWriter(state)(dir);
    expect(url).toBe(pathToFileURL(join(state, "library.html")).href);
    expect(libraryUrl(url)).toBe(url);
    expect(await readFile(join(state, "library.html"), "utf8")).toContain("VA03 by hand");
    expect((await writeLibrary(dir, state)).count).toBe(1);
  });
});
