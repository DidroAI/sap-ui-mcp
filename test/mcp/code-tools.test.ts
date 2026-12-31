/** mcp/code-tools.ts: the checks on code an agent saves, the gate, and running it through the runner. */
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { Registry } from "../../src/session/registry.js";
import { Ledger } from "../../src/act/ledger.js";
import { staticFacts } from "../../src/record/code-checks.js";

import { checkCode, codePath, commitCalls, registerCodeTools } from "../../src/mcp/code-tools.js";
import { exportSapTs } from "../../src/record/export/sap-ts.js";
import { serializeTest } from "../../src/view/format.js";
import { Recorder, recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { resolveConfig } from "../../src/runner/config.js";
import { runIsolatedWorkflow, workflowEnv } from "../../src/runner/isolated-workflow.js";
import { workflowRevisionPath } from "../../src/runner/workflow.js";
import { callOf } from "../../src/view/code.js";
import { LOCK_FORMAT } from "../../src/sdk/lock.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { check } from "../../src/record/workflow-types.js";
import { messyRun, quirkyFake, unmarkedRun } from "../helpers/tidy-fixtures.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
/** The problems of the code's imports, names and line breaks; empty when it passes. */
const staticProblems = (src: string): string[] => staticFacts(src).problems;

const HEAD = 'import { expect, test } from "sap-ui-automation/test";\n';
const wrap = (body: string) => `${HEAD}\ntest("t", async ({ sap }) => {\n${body}\n});\n`;

async function connected(server: McpServer) {
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    client,
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: Record<string, unknown> };
      return { structured: r.structuredContent, blocks: r.content.map(c => c.text), error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    },
  };
}

/** The code tools alone on a fake, with recordings in a temp directory. */
async function tools(fake: FakeSap, env: Record<string, string> = { SAP_WRITE: "on" }, library?: string, ledger?: Ledger) {
  const dir = library ?? await tmp("sap-code-");
  const policy = policyFromEnv(env);
  const registry = new Registry([fake], policy, ledger && ((d) => ledger.watch(d)));
  await registry.discover();
  const recorder = new Recorder({ dir, auto: false, by: "test" });
  const server = new McpServer({ name: "t", version: "0" });
  expect(registerCodeTools(server, registry, policy, recorder, undefined, { SAP_CODE_TOOLS: "on" })).toBe(true);
  return { dir, recorder, ...(await connected(server)) };
}

describe("the gate", () => {
  test("off unless SAP_CODE_TOOLS=on", async () => {
    const server = new McpServer({ name: "t", version: "0" });
    const registry = new Registry([new FakeSap()], policyFromEnv({}));
    const recorder = new Recorder({ dir: tmpdir(), auto: false, by: "test" });
    for (const env of [{}, { SAP_CODE_TOOLS: "off" }, { SAP_CODE_TOOLS: "1" }, { SAP_CODE_TOOLS: "yes" }]) expect(registerCodeTools(server, registry, policyFromEnv({}), recorder, undefined, env)).toBe(false);
    const { server: full } = createServer({ recordTools: true, policy: policyFromEnv({}), surfaces: [new FakeSap()], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: tmpdir() }, "test") });
    const { client } = await connected(full);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("sap_record");
    expect(names).not.toContain("sap_workflow_save");
    expect(names).not.toContain("sap_workflow_run");
  });
});

describe("static checks", () => {
  test("forbidden words outside strings and comments", () => {
    const bad: [string, string][] = [
      ["const e = process.env.HOME;", "process"],
      ['const fs = require("fs");', "require"],
      ['await import("node:fs");', "import()"],
      ['eval("1");', "eval"],
      ['new Function("return 1")();', "Function"],
      ["globalThis.x = 1;", "globalThis"],
      ['await fetch("https://example.com");', "fetch"],
      ['Bun.spawn(["ls"]);', "Bun"],
      ["Deno.exit();", "Deno"],
      ["const f = sap.constructor;", "constructor"],
      ["const d = await sap.registry.driver();", "registry"],
      ['sap.policy.write = "on";', "policy"],
      ['const k = "constr" + "uctor"; const f = (sap as never)[k];', "x[k]"],
      ['const f = (sap as never)["con" + "structor"];', "x["],
      ['const n = "constructor";', 'the string "constructor"'],
      ["Object.getPrototypeOf(sap);", "Object"],
      // A word spelled with \u escapes is the same identifier (review, 2026-11-24).
      ["const e = \\u0070rocess.env.HOME;", "\\u escape"],
      ["const f = sap.\\u{63}onstructor;", "\\u escape"],
      ['const s = "a\\u0041"; const e = pr\\u006fcess;', "\\u escape"],
    ];
    for (const [code, word] of bad) {
      const p = staticProblems(wrap(code));
      expect(p.length > 0 && p.some((x) => x.includes(word))).toBe(true);
    }
  });

  test("the same words inside strings, comments, templates and regular expressions are text", () => {
    const code = wrap(
      [
        "  // fetch the order; process it",
        '  await expect(sap.status()).toContainText("in process");',
        "  const order = await expect(sap.status()).capture(/Order (\\d+) (process|eval)/);",
        "  await expect(sap).toHaveTitle(`Display ${order}: require Function`);",
        "  const rows = [1, 2];",
        "  const first = rows[0];",
        "  return [first];",
      ].join("\n"),
    );
    expect(staticProblems(code)).toEqual([]);
  });

  // G3 audit, fix 4: each passed the hand-written lexer, and ran.
  const LS = String.fromCharCode(0x2028);
  const PS = String.fromCharCode(0x2029);
  const BYPASSES: [string, string, string][] = [
    ["a CR ends a line comment", "  // x\rprocess.exit(1)", '"process"'],
    ["U+2028 ends a line comment", `  // x${LS}process.exit(1)`, '"process"'],
    ["U+2029 ends a line comment", `  // x${PS}process.exit(1)`, '"process"'],
    ["a lone CR alone", "  // note\r  const r = 1;", "a lone \\r"],
    ["a slash after ++ is a division", '  let n = 0;\n  n++ /1; import("node:fs")//', "import()"],
    ["a slash after -- is a division", "  let n = 0;\n  n-- /1; process//", '"process"'],
    ["a slash after a non-null assertion is a division", "  let n = 0;\n  n! /1; globalThis//", '"globalThis"'],
    ["a slash after a keyword as a name is a division", "  const o = { of: 1 };\n  o.of /1; process//", '"process"'],
    ["a computed key in a destructuring", '  const k = "con" + "structor";\n  const { [k]: F } = test as any;', "a computed name [k]"],
    ["a nested computed key", '  const k = "con" + "structor";\n  const { [k]: { [k]: F } } = "";', "a computed name [k]"],
    ["a computed access on a string", '  const k = "con" + "structor";\n  const S = ""[k];', "x[k]"],
    ["a computed key in an object", '  const k = "x";\n  const o = { [k]: 1 };', "a computed name [k]"],
    ["a computed method name", '  const k = "x";\n  class A { [k]() {} }', "a computed name [k]"],
    ["import.meta", "  const u = import.meta.url;", "import.meta"],
    ["an import type", '  type F = typeof import("node:fs");', 'import("...") types'],
    ["self", '  const p = (self as any).process;', '"self"'],
    ["a string as a property name", '  const { "constructor": F } = test;', 'the string "constructor"'],
    // Review of PR #58: a string as a name is checked against every forbidden name, not only the ways out.
    ["a string as a name: a session's recorder", '  const { "recorder": r } = sap as any;', 'the string "recorder"'],
    ["a string as a name: a session's options", '  const { "options": o } = sap as any;', 'the string "options"'],
    ["a string as a name: a session's surfaces", '  const { "surfaces": s } = sap as any;', 'the string "surfaces"'],
    ["a string as a nested name", '  const { a: { "driver": d } } = { a: sap as any };', 'the string "driver"'],
    ["a string as a getter name", '  const o = { get "Reflect"() { return 1; } };', 'the string "Reflect"'],
    ["a string as a method name", '  class A { "Object"() {} }', 'the string "Object"'],
    // Review of PR #58: the refusals listed in code-checks.ts, each with its own row.
    ["a TypeScript parse error", "  await sap.okcode(;", "syntax: line 4: "],
    ["a with statement", "  with (sap) { void status; }", '"with" is not allowed'],
    ["a debugger statement", "  debugger;", '"debugger" is not allowed'],
    ["Error.prepareStackTrace", "  (Error as any).prepareStackTrace = (_e: unknown, s: unknown) => s;", '"prepareStackTrace" is not allowed'],
    ["Error.captureStackTrace", "  const o: { stack?: string } = {};\n  Error.captureStackTrace(o);", '"captureStackTrace" is not allowed'],
  ];

  test("the bypasses of the old lexer are refused, by the static checks and by checkCode", async () => {
    for (const [what, body, word] of BYPASSES) {
      const code = wrap(body);
      // The static checks' own problems: checkCode puts the engine's syntax check first.
      const p = staticFacts(code).problems;
      expect([what, p.some((x) => x.includes(word))]).toEqual([what, true]);
      expect([what, (await checkCode(code, undefined)).ok]).toEqual([what, false]);
    }
    expect(staticProblems('import fs = require("node:fs");\n')[0]).toContain("imports only from");
    expect(staticProblems('import { test } from "sap-ui-automation/test";\nimport { x } from "toString";\n')[0]).toContain('(not "toString")');
  }, 30_000); // each checkCode asks the type-check worker: the rows took over 5 s on CI runners

  test("ordinary test code passes", () => {
    const code = wrap(
      [
        "  // regular expressions, divisions and comments: /* require */ // eval",
        "  const total = 10 / 2 / 1;",
        '  const re = /a\\/\\/b[/]/g;',
        '  const o = { a: 1, "b-c": 2, of: 3 };',
        "  const { a, of: x } = o;",
        "  const rows = [a, x, total];",
        "  const last = rows.at(-1) ?? rows[0];",
        "  for (const [i, r] of rows.entries()) if (i > 1 && r) break;",
        '  const s = `${last} ${o.of} ${"import(\\"x\\")"}`;',
        "  type First = Parameters<typeof sap.set>[0];",
        '  const id: First = "ctxtZORD-VBELN";',
        // A forbidden name as a value, not a name, is text: only a name reads a property.
        '  const { "b-c": bc } = o; const words = ["options", "recorder", bc];',
        "  await sap.set(id, s.trim() || String(re.source.length + words.length));",
        "  await expect(sap.status()).toContainText(/Order \\d+/);",
      ].join("\r\n"),
    );
    expect(staticProblems(code)).toEqual([]);
  });

  test("imports: only expect and test from the package, named", () => {
    const one = (line: string) => staticProblems(`${line}\ntest("t", async ({ sap }) => {});\n`);
    expect(one('import { expect, test } from "sap-ui-automation/test";')).toEqual([]);
    expect(one('import { test } from "sap-ui-automation/test";\nimport type { Sap } from "sap-ui-automation";')).toEqual([]);
    expect(one('import { test, type TestInfo } from "sap-ui-automation/test";')).toEqual([]);
    expect(one('import { readFileSync } from "node:fs";')[0]).toContain('imports only from "sap-ui-automation/test" or "sap-ui-automation" (not "node:fs")');
    expect(one('import { exec } from "child_process";').length).toBeGreaterThan(0);
    expect(one('import { connect } from "sap-ui-automation";')[0]).toContain('"connect" from "sap-ui-automation" is not allowed');
    expect(one('import { test, runTests } from "sap-ui-automation/test";')[0]).toContain('"runTests"');
    expect(one('import * as t from "sap-ui-automation/test";')[0]).toContain("named exports only");
    expect(one('export { test } from "sap-ui-automation/test";')[0]).toContain("does not re-export");
    expect(one('import "./other.js";')[0]).toContain("imports only from");
  });

  test("the places the run copy changes come from the parse: SDK imports and const vars, never text that looks like them", () => {
    const code = [
      'import { expect, test } from "sap-ui-automation/test";',
      "import type { Sap } from 'sap-ui-automation';",
      "// 'sap-ui-automation' in a comment",
      "/*",
      "const vars = {",
      "};",
      "*/",
      'const vars = { order: "5000" };',
      'const s = "sap-ui-automation/test"; const r = /\'sap-ui-automation\'/; const t = `"sap-ui-automation"`;',
      'test("t", async ({ sap }) => { const vars = { x: "1", }; await expect(sap.status()).toContainText(vars.x + s + r.source + t); });',
    ].join("\n");
    const facts = staticFacts(code);
    expect(facts.problems).toEqual([]);
    expect(facts.imports.map(([start, end, spec]) => [code.slice(start, end), spec])).toEqual([
      ['"sap-ui-automation/test"', "sap-ui-automation/test"],
      ["'sap-ui-automation'", "sap-ui-automation"],
    ]);
    expect(facts.vars).toEqual([
      { at: code.indexOf('"5000" }') + 7, comma: true },
      { at: code.indexOf('"1", }') + 5, comma: false },
    ]);
    expect(staticFacts(`${HEAD}const vars = {};\n`).vars).toEqual([{ at: HEAD.length + 14, comma: false }]);
    for (const none of ['let vars = { a: "1" };', 'const vars = { a: "1" } as const;', 'declare const vars = { a: "1" };', 'declare namespace N { const vars = { a: "1" }; }','const v = { vars: { a: "1" } };'])
      expect([none, staticFacts(`${HEAD}${none}\n`).vars]).toEqual([none, []]);
  });

  test("a syntax error is refused", async () => {
    const c = await checkCode(wrap("  await sap.okcode(;"), undefined);
    expect(c.ok).toBe(false);
    expect(c.problems[0]).toMatch(/^syntax: /);
    expect(c.checked[0]).toMatch(/^syntax \((node:module|Bun\.Transpiler)\)$/);
  });

  test("names, never paths", () => {
    for (const bad of ["../x", "a/b", "a\\b", ".hidden", "C:x", "x/../../y"]) expect(() => codePath("/r", bad)).toThrow("is not a name");
    expect(codePath("/r", "VA01 create order")).toBe(join("/r", "va01-create-order.sap.ts"));
    expect(codePath("/r", "messy create.sap.ts")).toBe(join("/r", "messy-create.sap.ts"));
  });
});

describe("commit parity", () => {
  test("finds the calls that may write", async () => {
    const code = wrap(
      [
        "  await sap.save();",
        "  await sap.key(11);",
        '  await sap.key("Control+S");',
        '  await sap.key("Enter");',
        '  await sap.button("Save").press();',
        '  await sap.button("Continue").press();',
        '  await sap.press("wnd[0]/tbar[0]/btn[11]");',
        '  await sap.act({ do: "key", key: 11 });',
        '  await sap.okcode("/11");',
      ].join("\n"),
    );
    const lines = (await commitCalls(code)).map((x) => Number(/^line (\d+)/.exec(x)?.[1]));
    expect(lines.sort((a, b) => a - b)).toEqual([4, 5, 6, 8, 10, 11, 12]);
    expect((await commitCalls(code)).some((x) => x.includes("Enter") || x.includes("Continue"))).toBe(false);
  });

  test("read from the parse: a comment or a string is no call, a const or an unknown argument is", async () => {
    const quiet = wrap(['  // await sap.save();', '  /* sap.key(11) */', '  const note = "call sap.save() later";', '  await sap.key("Enter");'].join("\n"));
    expect(await commitCalls(quiet)).toEqual([]);
    const code = wrap(
      [
        "  const SAVE = 11;",
        "  const label = true ? \"Save\" : \"Post\";",
        "  await sap.key(SAVE);",
        "  await sap.button(label).press();",
        "  const { save } = sap;",
        "  const f = sap.save;",
        '  await sap.act({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" });',
        '  await sap.act({ do: "okcode", value: "SAVE" });',
        "  let k = 0;",
        "  await sap.key(k);",
        "  for (const b of [\"Back\"]) await sap.button(b).press();",
        "  const k2 = sap.key;",
        "  await sap.key.call(sap, 0);",
        "  const { press } = sap;",
      ].join("\n"),
    );
    const found = await commitCalls(code);
    const at = (line: number) => found.filter((x) => x.startsWith(`line ${line + 3}:`));
    expect(at(3)).toEqual(["line 6: key 11 (Save)"]);
    expect(at(4)).toEqual(['line 7: the button "Save" (save)', 'line 7: the button "Post" (post)']);
    expect(at(5)).toEqual(["line 8: sap.save()"]);
    expect(at(6)).toEqual(["line 9: sap.save()"]);
    expect(at(7)).toEqual(["line 10: press wnd[0]/tbar[0]/btn[11] (Save)"]);
    expect(at(8)).toEqual(["line 11: okcode SAVE (Save)"]);
    // Not known before the run: it may be a write.
    expect(at(10)).toEqual(["line 13: .key(k) (not known before the run: write the value itself)"]);
    expect(at(11)).toEqual(["line 14: .button(b) (not known before the run: write the value itself)"]);
    // A method taken as a value: its calls are not read, so it may be a write.
    expect(at(12)).toEqual(["line 15: sap.key (a method taken as a value: call it directly, with the value itself)"]);
    expect(at(13)).toEqual(["line 16: sap.key (a method taken as a value: call it directly, with the value itself)"]);
    expect(at(14)).toEqual(["line 17: press (a method taken as a value: call it directly, with the value itself)"]);
    expect(found).toHaveLength(12);
  });

  test("an action's do is read as the run reads it: any case, trimmed, a const, wrapped, or not known", async () => {
    const one = async (line: string) => commitCalls(wrap(line));
    const save = ["line 4: key 11 (Save)"];
    expect(await one('  await sap.act({ do: "Key", key: 11 });')).toEqual(save);
    expect(await one('  await sap.act({ do: " key", key: 11 });')).toEqual(save);
    expect(await one('  await sap.act({ do: "key" as const, key: 11 });')).toEqual(save);
    expect(await one('  await sap.act({ do: ("key"), key: 11 });')).toEqual(save);
    expect(await one('  await sap.act({ do: "key", value: 11 });')).toEqual(save);
    expect(await commitCalls(wrap('  const d = "key";\n  await sap.act({ do: d, key: 11 });'))).toEqual(["line 5: key 11 (Save)"]);
    expect(await one('  await sap.act({ do: "PRESS", id: "wnd[0]/tbar[0]/btn[11]" });')).toEqual(["line 4: press wnd[0]/tbar[0]/btn[11] (Save)"]);
    expect(await one('  await sap.act({ do: "set" as string, key: 11 });')).toEqual([]);
    // A `do` not known before the run may be a key, a press or an okcode.
    expect(await commitCalls(wrap('  let d = "key";\n  await sap.act({ do: d, key: 11 });'))).toEqual(["line 5: key 11 (Save)"]);
    expect(await commitCalls(wrap('  let p = "press";\n  await sap.act({ do: p, id: "wnd[0]/tbar[0]/btn[11]" });'))).toEqual(["line 5: press wnd[0]/tbar[0]/btn[11] (Save)"]);
    expect(await commitCalls(wrap('  let o = "okcode";\n  await sap.act({ do: o, value: "/11" });'))).toEqual(["line 5: okcode /11 (Save)"]);
    expect(await commitCalls(wrap('  let o = "okcode";\n  await sap.act({ do: o, value: "SAVE" });'))).toEqual(["line 5: key SAVE (Save)", "line 5: okcode SAVE (Save)"]);
  });

  test("a key or a press named by a button's text is that button's press: a write when the text says one", async () => {
    // SAP GUI and Web GUI press the one button with that text (guard/action.ts buttonText, sapgui buttonOfKey, webgui meantAction).
    const one = async (line: string) => commitCalls(wrap(`  await sap.okcode("/nVL02N");\n${line}`));
    expect(await one('  await sap.key("Post Goods Issue");')).toEqual(['line 5: key "Post Goods Issue" (the button: post)']);
    expect(await one('  await sap.act({ do: "key", key: "Post Goods Issue" });')).toEqual(['line 5: key "Post Goods Issue" (the button: post)']);
    expect(await one('  await sap.press("Post Goods Issue");')).toEqual(['line 5: press "Post Goods Issue" (the button: post)']);
    expect(await one('  await sap.click("Save");')).toEqual(['line 5: press "Save" (the button: save)']);
    expect(await one('  await sap.act({ do: "press", id: "Post Goods Issue" });')).toEqual(['line 5: press "Post Goods Issue" (the button: post)']);
    // A text that says no write, a key's name and an id are not.
    expect(await one('  await sap.key("Display Log");')).toEqual([]);
    expect(await one('  await sap.press("Display Log");')).toEqual([]);
    expect(await one('  await sap.key("Shift F8");')).toEqual([]);
    expect(await one('  await sap.press("wnd[0]/tbar[1]/btn[20]");')).toEqual([]);
  });

  test("wrapped calls and a method passed on are read", async () => {
    for (const line of ["  await (sap.key)(11);", "  await sap.key!(11);"]) expect(await commitCalls(wrap(line))).toEqual(["line 4: key 11 (Save)"]);
    expect(await commitCalls(wrap('  await (sap.press)("wnd[0]/tbar[0]/btn[11]");'))).toEqual(["line 4: press wnd[0]/tbar[0]/btn[11] (Save)"]);
    expect(await commitCalls(wrap('  await (sap.okcode)("SAVE");'))).toEqual(["line 4: okcode SAVE (Save)"]);
    expect(await commitCalls(wrap("  await (true ? sap.key : sap.key)(11);"))).toHaveLength(2);
    expect(await commitCalls(wrap("  const s = sap;\n  const k = s.key;"))).toEqual(["line 5: s.key (a method taken as a value: call it directly, with the value itself)"]);
  });

  test("read-only code with data named key, button or press is no write", async () => {
    const read = await unmarkedRun();
    const noWrite = { ...read, steps: read.steps.filter((s) => s.risk !== "commit") };
    const fiori = wrap(`  await ${callOf({ do: "open", app: "#SalesOrder-manage", key: { SalesOrder: "1" } })}`);
    expect(fiori).toContain('{"key":{"SalesOrder":"1"}}');
    expect((await checkCode(fiori, noWrite)).problems).toEqual([]);
    const vars = 'const vars = { order: "1" };\n';
    for (const body of [
      '  await sap.open("SalesOrder-display", { key: vars.order });',
      '  const r = { key: "A" };\n  const k = r.key;\n  expect(r.key === "A").toBe(true);',
      "  const out = { key: (await sap.status()).text };\n  expect(out.key).toBe(\"x\");",
      '  const rows = ["A"].map((key) => ({ key, text: key }));',
      "  const row = { button: 1, press: 2 };\n  console.log(row.button, row.press);\n  if (row.button) {}",
      "  const { key } = { key: 1 };",
    ])
      expect(await commitCalls(`${vars}${wrap(body)}`)).toEqual([]);
    expect((await checkCode(wrap('  const r = { key: "A" };\n  expect(r.key === "A").toBe(true);'), noWrite)).ok).toBe(true);
  });

  test("a press of a control the recording wrote with counts as a write (Yes on SAP's save question)", async () => {
    const code = ['  await sap.key("Enter");', '  await sap.press("wnd[1]/usr/btnSPOP-OPTION1");', '  await sap.press("btnSPOP-OPTION2");'].join("\n");
    expect(await commitCalls(code)).toEqual([]);
    expect(await commitCalls(code, ["wnd[1]/usr/btnSPOP-OPTION1"])).toEqual(['line 2: wnd[1]/usr/btnSPOP-OPTION1 (a control the recording wrote with)']);
    expect(await commitCalls('  await sap.press("SPOP-OPTION1");', ["wnd[1]/usr/btnSPOP-OPTION1"])).toHaveLength(1);
  });

  test("a write the recording does not have is refused; one it has is not", async () => {
    const save = wrap("  await sap.save();");
    const read = await unmarkedRun();
    const noWrite = { ...read, steps: read.steps.filter((s) => s.risk !== "commit") };
    expect((await checkCode(save, undefined)).problems.at(-1)).toContain("there is no recording of this name to compare with");
    expect((await checkCode(save, noWrite)).problems.at(-1)).toContain('the recording "unmarked create" has no write');
    expect((await checkCode(save, read)).ok).toBe(true);
    expect((await checkCode(wrap('  await sap.key("Enter");'), noWrite)).ok).toBe(true);
  });

  test("the code tidy writes passes every check against its recording", async () => {
    const t = await messyRun();
    const c = await checkCode(exportSapTs(t, { tidy: true }), t);
    expect(c.problems).toEqual([]);
    expect(c.checked.at(-1)).toBe("commit parity (1 call(s) that may write; recording has write)");
  });

  test("catches key aliases, locator .press(), sap.click(), and action field aliases (SAP-222)", async () => {
    const flagged = [
      '  await sap.key("Save");',
      '  await sap.key("Save (Ctrl+S)");',
      '  await sap.key("Ctrl S");',
      '  await sap.key("Cmd+S");',
      '  await sap.act({ do: "key", key: "Save" });',
      '  await sap.control("wnd[0]/tbar[0]/btn[11]").press();',
      '  await sap.field("btn[11]").press();',
      '  const c = sap.control("wnd[0]/tbar[0]/btn[11]");\n  await c.press();',
      '  let c = sap.control("wnd[0]/tbar[0]/btn[11]");\n  await c.press();',
      '  await sap.click("wnd[0]/tbar[0]/btn[11]");',
      '  await sap.act({ do: "press", button: "wnd[0]/tbar[0]/btn[11]" });',
      '  await sap.act({ do: "click", id: "wnd[0]/tbar[0]/btn[11]" });',
      '  await sap.act({ do: "click", button: "wnd[0]/tbar[0]/btn[11]" });',
      '  await sap.act({ do: "okcode", key: "/11" });',
      '  await sap.act({ do: "okcode", id: "/11" });',
    ];
    for (const body of flagged) {
      expect([body, (await commitCalls(wrap(body))).length > 0]).toEqual([body, true]);
    }
    const clean = [
      '  await sap.control("wnd[0]/tbar[1]/btn[8]").press();',
      '  const b = sap.button("Continue");\n  await b.press();',
      '  await sap.click("wnd[0]/tbar[1]/btn[8]");',
      '  await sap.key("Enter");',
    ];
    for (const body of clean) {
      expect([body, await commitCalls(wrap(body))]).toEqual([body, []]);
    }
  });
});

describe("sap_workflow_save and sap_workflow_run", () => {
  // The first check in a process starts the checker worker cold (TypeScript and @types/node, 3-5 s on CI):
  // pay it here, through the same warm worker the tools use, so each test pays only a warm check.
  beforeAll(async () => {
    await check({ task: "static", code: wrap("") });
    await check({ task: "types", code: wrap("") });
  }, 60_000);

  test("save, then run on the active session: pass, no trace kept for a pass; variables override", async () => {
    const fake = quirkyFake();
    const { dir, call } = await tools(fake);
    const t = await messyRun(quirkyFake());
    await writeFile(join(dir, "messy-create.saptest.json"), serializeTest(t));
    const code = exportSapTs(t, { tidy: true });
    const saved = await call("sap_workflow_save", { name: "messy create", code });
    expect(saved.error).toBe(false);
    expect(saved.text).toContain(`Saved ${join(dir, "messy-create.sap.ts")}`);
    expect(await readFile(join(dir, "messy-create.sap.ts"), "utf8")).toBe(code);
    // Saved code is the user's own: readable by them only, whatever the umask.
    if (process.platform !== "win32") expect((await stat(join(dir, "messy-create.sap.ts"))).mode & 0o777).toBe(0o600);
    const run = await call("sap_workflow_run", { name: "messy create" });
    expect(run.error).toBe(false);
    expect(run.text).toMatch(/^PASS {2}messy create/);
    // Traces are kept for failed runs by default (use.trace "on-failure").
    expect(run.text).not.toMatch(/trace: .*\.saptest\.json/);
    expect(fake.orders.get("5001")?.quantity).toBe("50");
    const five = await call("sap_workflow_run", { name: "messy create", variables: { quantity: "5" } });
    expect(five.error).toBe(false);
    expect(fake.orders.get("5002")?.quantity).toBe("5");
  }, 30_000); // each sap_workflow_run starts a workflow worker: two here

  test("run: a secret-named input is *** in the ledger of the session it acts on", async () => {
    const fake = quirkyFake();
    const ledgerDir = await tmp("sap-code-ledger-");
    const ledger = new Ledger(ledgerDir, "mcp", () => new Date("2026-12-05T10:00:00Z"), {});
    const { dir, call } = await tools(fake, undefined, undefined, ledger);
    const t = await messyRun(quirkyFake());
    await writeFile(join(dir, "messy-create.saptest.json"), serializeTest(t));
    const code = exportSapTs(t, { tidy: true }).replaceAll("quantity", "api_token");
    expect((await call("sap_workflow_save", { name: "messy create", code })).error).toBe(false);
    const run = await call("sap_workflow_run", { name: "messy create", variables: { api_token: "777" } });
    expect(run.error).toBe(false);
    expect(fake.orders.get("5001")?.quantity).toBe("777");
    const text = await readFile(join(ledgerDir, "2026-12-05.jsonl"), "utf8");
    expect(text).toContain('"id":"txtZORD-MENGE","value":"***"');
    expect(text).not.toContain("777");
  }, 30_000); // sap_workflow_run starts a workflow worker

  test("save catches discarded action and assertion promises before they can outlive the test", async () => {
    const { call } = await tools(new FakeSap());
    const name = "ordered";
    const code = wrap('  void sap.key("Enter");\n  expect(sap.field("order")).toHaveValue("123");');
    const rejected = await call("sap_workflow_save", { name, code });
    expect(rejected.error).toBe(true);
    expect(rejected.text.match(/Await or return this promise/g)).toHaveLength(2);
    const valid = wrap('  const reading = sap.field("order").value();\n  expect(await reading).toBe("123");\n  return sap.key("Enter");');
    expect((await call("sap_workflow_save", { name, code: valid })).error).toBe(false);
  }, 30_000);

  test("declared outputs are required across a workflow and emitted exactly once", async () => {
    const { call } = await tools(new FakeSap());
    const name = "with-outputs";
    const workflow = { description: "Display", inputs: {}, outputs: { status: "SAP status" }, verifies: "Initial screen" };
    const write = (code: string) => call("sap_workflow_save", { name, workflow, code });
    const body = 'test("read", async ({ sap, output }) => { await sap.okcode("/nZA03");';
    const invalid = await write(HEAD + body + 'output("typo", ""); });');
    expect(invalid.text).toContain('Declare "typo" in workflow.outputs');
    const run = () => call("sap_workflow_run", { name });

    expect((await write(HEAD + body + '});')).error).toBe(false);
    const missing = await run();
    expect(missing.error).toBe(true);
    expect(missing.text).toContain("Missing workflow outputs: status");
    expect((await call("sap_library", { name })).text).toContain("unverified");

    const helper = 'test("finish", ({ output }) => { output("status", ""); });';
    expect((await write(HEAD + body + 'output("status", "first value"); });' + helper)).error).toBe(false);
    const duplicate = await run();
    expect(duplicate.error).toBe(true);
    expect(duplicate.text).toContain('Duplicate workflow output "status"');

    expect((await write(HEAD + body + '});' + helper)).error).toBe(false);
    const good = await run();
    expect(good.error).toBe(false);
    expect(good.text).toContain('Outputs: {"status":""}');
    expect(good.structured).toBeUndefined();
  }, 30_000);

  test("checking two workflows yields to other MCP work and keeps their diagnostics separate", async () => {
    const { workflowTypeProblems } = await import("../../src/record/workflow-types.js");
    let serviced = false;
    const timer = setTimeout(() => { serviced = true; }, 0);
    try {
      const [valid, invalid] = await Promise.all([
        workflowTypeProblems(wrap('  await sap.key("Enter");')),
        workflowTypeProblems(wrap('  await sap.key(true);')),
      ]);
      expect(serviced).toBe(true);
      expect(valid).toEqual([]);
      expect(invalid.join("\n")).toContain("boolean");
    } finally {
      clearTimeout(timer);
    }
  }, 30_000);

  test("type errors report submitted lines and preserve the previous workflow without running SAP", async () => {
    const fake = new FakeSap();
    const { call, dir } = await tools(fake);
    const name = "lookup";
    const code = wrap('  await sap.set("ctxtZORD-VBELN", "5000");');
    expect((await call("sap_workflow_save", { name, code })).text).toContain("Type-checked against the SDK");
    const invalid = HEAD + 'test("lookup", async ({ sap }) => {\n  await sap.setField("ctxtZORD-VBELN", "5000");\n  await sap.key(true);\n});';
    const rejected = await call("sap_workflow_save", { name, code: invalid, workflow: { description: "lookup", inputs: {}, verifies: "order" } });
    expect(rejected.error).toBe(true);
    expect(rejected.text).toMatch(/line 3:\d+ \(TS\d+\).*setField/);
    expect(rejected.text).toMatch(/line 4:\d+ \(TS\d+\).*boolean/i);
    const unchecked = await call("sap_workflow_save", { name, code: "// @ts-nocheck\n" + invalid });
    expect(unchecked.error).toBe(true);
    expect(unchecked.text).toContain("Remove @ts-nocheck");
    const missingType = await call("sap_workflow_save", { name, code: 'import type { UnknownFixture } from "sap-ui-automation/test";\n' + code });
    expect(missingType.error).toBe(true);
    expect(missingType.text).toMatch(/line 1:\d+ .*UnknownFixture/);
    expect(await readFile(codePath(dir, name), "utf8")).toBe(code);
    expect(fake.acts).toHaveLength(0);
  }, 30_000);

  test("literal fixture reads must match the workflow input contract", async () => {
    const { call, dir } = await tools(new FakeSap());
    const name = "lookup";
    const code = HEAD + 'test("lookup", async ({ input: read }) => { read("order"); });';
    const save = (code: string, workflow?: Record<string, unknown>) => call("sap_workflow_save", { name, code, workflow });
    const missing = await save(code);
    expect(missing.error).toBe(true);
    expect(missing.text).toMatch(/line 2:\d+: Declare "order" in workflow.inputs/);
    expect(await readdir(dir)).toEqual([]);
    const workflow = { description: "Look up an order", inputs: { order: "Order number" }, verifies: "Order displayed" };
    const wrong = await save(HEAD + 'test("lookup", async (fixtures) => { fixtures.input("ordered"); });', workflow);
    expect(wrong.error).toBe(true);
    expect(wrong.text).toContain('Declare "ordered" in workflow.inputs');
    expect((await save(code, workflow)).error).toBe(false);
    const constant = await save(HEAD + 'const key = "ordered"; test("lookup", ({ input }) => { input(key); });', workflow);
    expect(constant.error).toBe(true);
    expect(constant.text).toContain('Declare "ordered" in workflow.inputs');
    const union = await save(HEAD + 'test("lookup", ({ input, info }) => { const key = info.retry ? "order" : "typo"; input(key); });', workflow);
    expect(union.error).toBe(true);
    expect(union.text).toContain('Declare "typo" in workflow.inputs');
    expect(union.text).not.toContain('Declare "order"');
    const dynamic = HEAD + 'test("lookup", ({ input, info }) => { input(info.title); });';
    expect((await save(dynamic, workflow)).error).toBe(false);
    const legacyHelper = HEAD + 'const input = (s: string) => s; test("lookup", () => { input("local"); });';
    expect((await save(legacyHelper)).error).toBe(false);
  }, 30_000);

  test("a failure says the line, the step, the screen and the trace", async () => {
    const fake = new FakeSap();
    const { call } = await tools(fake);
    const code = wrap(
      [
        '  await sap.step("Display order", async () => {',
        '    await sap.okcode("/nZA03");',
        '    await sap.set("ctxtZORD-VBELN", "9999");',
        '    await sap.key("Enter");',
        "    await expect(sap.status(), { timeout: 200 }).toBeSuccess();",
        "  });",
      ].join("\n"),
    );
    expect((await call("sap_workflow_save", { name: "display", code })).error).toBe(false);
    const r = await call("sap_workflow_run", { name: "display" });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/^FAILED {2}t/);
    expect(r.text).toContain('error: expect(status bar).toBeSuccess(): the status bar is E: "Order 9999 does not exist"');
    expect(r.text).toContain("line 8: await expect(sap.status(), { timeout: 200 }).toBeSuccess();");
    expect(r.text).toContain("step: Display order");
    expect(r.text).toMatch(/trace: .*\.saptest\.json/);
    expect(r.text).toContain("Screen now:");
  });

  test("sap_workflow_run starts on the agent's screen: no /n, what is typed there stays (SAP-46)", async () => {
    const fake = new FakeSap();
    fake.transaction = "ZA01";
    fake.fields["ctxtZORD-KUNNR"] = "2200";
    const { call } = await tools(fake);
    expect((await call("sap_workflow_save", { name: "goes on", code: wrap('  await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");') })).error).toBe(false);
    expect((await call("sap_workflow_run", { name: "goes on" })).text).toMatch(/^PASS/);
    expect(fake.acts).toEqual([]);
  }, 30_000); // sap_workflow_run starts a workflow worker

  test("verified against the lock next to the saved file: the first pass writes it, a drift is reported with the screen", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake);
    const code = wrap(['  await sap.step("Display", async () => {', '    await sap.okcode("/nZA03");', '    await sap.set("ctxtZORD-VBELN", "5000");', '    await sap.key("Enter");', "  });"].join("\n"));
    expect((await call("sap_workflow_save", { name: "display", code })).error).toBe(false);
    const lockFile = join(dir, "display.sap.lock.json");
    const first = await call("sap_workflow_run", { name: "display" });
    expect(first.error).toBe(false);
    expect(first.text).toContain(`lock: 0 action(s) as the lock has them, 3 new; written to ${lockFile}`);
    const second = await call("sap_workflow_run", { name: "display" });
    const verified = (await call("sap_library", { name: "display" })).blocks[1]!;
    expect(verified).toContain("Latest attempt: passed at");
    expect(second.text).toContain(`lock: 3 action(s) as the lock has them, 0 new; written to ${lockFile}`);

    fake.popupsFor.set("5000", [{ title: "Proceed", text: "Display the order anyway?", question: true }]);
    const r = await call("sap_workflow_run", { name: "display" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('error: Drift in step "Display", action 3 (await sap.key("Enter");');
    expect(r.text).toContain(`at ${join(dir, "display.sap.ts")}:7`);
    expect(r.text).toContain('drift: step "Display", action 3 await sap.key("Enter"); (landing)');
    expect(r.text).toContain(`lock: ${lockFile}`);
    expect(r.text).toContain("Screen now:");
    expect(r.text).toContain("Display the order anyway?");
    expect(r.text).not.toContain(".sap-code-runs");
    const status = (await call("sap_library", { name: "display" })).blocks[1]!;
    expect(status).toContain(verified.split(" Latest attempt:")[0]!);
    expect(status).toContain("Latest attempt: drift at");
    expect(status).not.toContain("5000");
    expect((await call("sap_library")).text).toContain(status);
  });

  test("concurrent runs in a shared library keep the last pass and legacy receipts still read", async () => {
    const author = await tools(new FakeSap());
    const reader = await tools(new FakeSap(), { SAP_WRITE: "off" }, author.dir);
    const name = "shared-order";
    const code = HEAD + 'test("lookup", async ({ sap, input }) => { await sap.okcode("/nZA03"); if (input("order") === "secret") throw new Error("private order text"); });';
    const workflow = { description: "Lookup", inputs: { order: "Order" }, verifies: "Display" };
    expect((await author.call("sap_workflow_save", { name, code, workflow })).error).toBe(false);
    const path = codePath(author.dir, name);
    const revision = workflowRevisionPath(path, await readFile(path, "utf8"));
    const legacy = "2025-05-02T10:00:00.000Z (sapgui, SAP_WRITE=confirm)";
    await mkdir(join(author.dir, ".workflows"), { recursive: true });
    await writeFile(revision + ".passed", legacy);
    const run = (agent: typeof reader, order: string) => agent.call("sap_workflow_run", { name, variables: { order } });
    const status = async () => (await reader.call("sap_library", { name })).blocks[1]!;
    expect((await run(reader, "secret")).error).toBe(true);
    expect(await status()).toContain(legacy);
    expect(await status()).toContain("Latest attempt: failed at");
    const [passed, failed] = await Promise.all([run(author, "5000"), run(reader, "secret")]);
    expect(passed.error).toBe(false);
    expect(failed.error).toBe(true);
    const savedPass = (await status()).split(" Latest attempt:")[0]!;
    expect(savedPass).toContain("SAP_WRITE=on");
    expect((await run(reader, "secret")).error).toBe(true);
    expect(await status()).toContain(savedPass);
    expect(await status()).toMatch(/Latest attempt: failed at .*SAP_WRITE=off/);
    expect(await readFile(revision + ".status.json", "utf8")).not.toMatch(/secret|private order text|5000/);
    expect((await run(reader, "5000")).error).toBe(false);
    expect(await status()).toContain("Latest attempt: passed at");
  }, 30_000);

  test("a run stopped before its save with writes off is PREPARED: no error, receipt prepared, the save never sent", async () => {
    const fake = quirkyFake();
    const author = await tools(quirkyFake());
    const reader = await tools(fake, { SAP_WRITE: "off" }, author.dir);
    const t = await messyRun(quirkyFake());
    await writeFile(join(author.dir, "messy-create.saptest.json"), serializeTest(t));
    expect((await author.call("sap_workflow_save", { name: "messy create", code: exportSapTs(t, { tidy: true }) })).error).toBe(false);
    const orders = fake.orders.size;
    const r = await reader.call("sap_workflow_run", { name: "messy create" });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("PREPARED  messy create");
    expect(r.text).toContain("Not a pass: stopped before the write");
    expect(r.text).toContain("Left to the user: press");
    expect(fake.orders.size).toBe(orders);
    const status = (await reader.call("sap_library", { name: "messy create" })).blocks[1]!;
    expect(status).toContain("Latest attempt: prepared at");
  }, 30_000);

  test("a locally named workflow can be discovered, inspected, edited and run by its listed name", async () => {
    const { dir, call } = await tools(new FakeSap());
    const name = "Display Order";
    const file = join(dir, name + ".sap.ts");
    await writeFile(file, wrap(""));
    expect((await call("sap_library")).text).toContain(name + ":");
    expect((await call("sap_library", { name })).blocks).toEqual([wrap(""), "Last verified via MCP: unverified."]);
    const code = wrap('  await sap.okcode("/nZA03");');
    expect((await call("sap_workflow_save", { name, code })).error).toBe(false);
    expect(await readFile(file, "utf8")).toBe(code);
    expect((await call("sap_workflow_run", { name })).text).toContain("PASS");
  });

  test("workflows always check drift and incomplete runs never receive a passing receipt", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake);
    const name = "display";
    const workflow = { description: "Display\u2028an order", inputs: {}, verifies: "Order displayed" };
    const code = HEAD + 'test.use({ lock: "off" });\n' + wrap('  await sap.okcode("/nZA03");\n  await sap.set("ctxtZORD-VBELN", "5000");\n  await sap.key("Enter");').slice(HEAD.length);
    expect((await call("sap_workflow_save", { name, code, workflow })).error).toBe(false);
    expect((await call("sap_workflow_run", { name })).text).toContain("written to");
    fake.popupsFor.set("5000", [{ title: "Proceed", text: "Display the order anyway?", question: true }]);
    expect((await call("sap_workflow_run", { name })).text).toContain("Drift");
    const skipped = HEAD + 'test("one", () => {});\ntest.skip("two", () => {});';
    expect((await call("sap_workflow_save", { name, code: skipped, workflow })).error).toBe(false);
    expect((await call("sap_workflow_run", { name })).error).toBe(true);
    expect((await call("sap_library", {})).text).toContain("unverified");
    const focused = HEAD + 'test.only("one", () => {});\ntest("two", () => {});';
    expect((await call("sap_workflow_save", { name, code: focused, workflow })).error).toBe(false);
    expect((await call("sap_workflow_run", { name })).error).toBe(true);
    expect((await call("sap_library", {})).text).toContain("unverified");
    if (process.platform !== "win32") expect((await stat(join(dir, ".workflows"))).mode & 0o077).toBe(0);
  }, 30_000);

  test("SAP workflow verification requires a SAP-backed test and permits additional helper tests", async () => {
    const { call } = await tools(new FakeSap());
    const name = "display";
    const workflow = { description: "Display", inputs: {}, verifies: "Display opens" };
    const helper = 'test("helper", () => {});';
    expect((await call("sap_workflow_save", { name, workflow, code: HEAD + helper })).error).toBe(false);
    const pure = await call("sap_workflow_run", { name });
    expect(pure.error).toBe(true);
    expect(pure.text).toContain("uses the sap fixture");
    expect((await call("sap_library", { name })).text).toContain("unverified");

    const code = wrap('  await sap.okcode("/nZA03");') + helper;
    expect((await call("sap_workflow_save", { name, workflow, code })).error).toBe(false);
    expect((await call("sap_workflow_run", { name })).error).toBe(false);
    expect((await call("sap_library", { name })).text).toContain("SAP_WRITE=on");
  }, 30_000);

  test("a known system or surface mismatch stops the whole workflow before its first action", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake);
    const name = "display";
    const workflow = { description: "Display", inputs: {}, verifies: "Display opens" };
    expect((await call("sap_workflow_save", { name, code: wrap('  await sap.okcode("/nZA03");'), workflow })).error).toBe(false);
    const path = codePath(dir, name);
    const lock = workflowRevisionPath(path, await readFile(path, "utf8")) + ".sap.lock.json";
    await mkdir(join(dir, ".workflows"));
    for (const [system, surface] of [["OTHER", "webgui"], ["ABA", "sapgui"]]) {
      const verified = { at: "2026-01-01", lastPass: "2026-01-01", runs: 1, system, surface };
      const baseline = JSON.stringify({ format: LOCK_FORMAT, tests: { t: { verified, steps: [] } } });
      await writeFile(lock, baseline);
      const result = await call("sap_workflow_run", { name });
      expect(result.error).toBe(true);
      expect(result.text).toContain("Workflow did not run");
      expect(fake.acts).toHaveLength(0);
      expect(result.text).toContain("Select a session matching the system and surface");
      expect((await call("sap_library")).text).toContain("unverified");
      expect(await readFile(lock, "utf8")).toBe(baseline);
    }
    const verified = { at: "2026-01-01", lastPass: "2026-01-01", runs: 1, system: "aba", surface: "webgui" };
    await writeFile(lock, JSON.stringify({ format: LOCK_FORMAT, tests: { t: { verified, steps: [] } } }));
    expect((await call("sap_workflow_run", { name })).error).toBe(false);
    expect(fake.acts).toHaveLength(1);
  });

  test("independent MCP servers running scripts concurrently get their own tests", async () => {
    const agents = await Promise.all([tools(new FakeSap()), tools(new FakeSap())]);
    const results = await Promise.all(agents.map(async ({ call }, i) => {
      const name = "distinct-" + i;
      const code = HEAD + `await new Promise(resolve => setTimeout(resolve, 50));\ntest("${name}", () => {});`;
      expect((await call("sap_workflow_save", { name, code })).error).toBe(false);
      return (await call("sap_workflow_run", { name })).text;
    }));
    expect(results[0]).toContain("PASS  distinct-0");
    expect(results[0]).not.toContain("distinct-1");
    expect(results[1]).toContain("PASS  distinct-1");
    expect(results[1]).not.toContain("distinct-0");
  }, 30_000);

  test.skipIf(process.platform === "win32")("linked workflows and state directories stay outside the library", async () => {
    const { dir, call } = await tools(new FakeSap());
    const outside = await tmp("sap-external-");
    const file = join(outside, "elsewhere.sap.ts");
    await writeFile(file, wrap(""));
    await symlink(file, join(dir, "link.sap.ts"));
    expect((await call("sap_library")).text).not.toContain("link:");
    expect((await call("sap_library", { name: "link" })).error).toBe(true);
    expect((await call("sap_workflow_run", { name: "link" })).error).toBe(true);
    await symlink(outside, join(dir, ".workflows"));
    const workflow = { description: "Display", inputs: {}, verifies: "Visible" };
    expect((await call("sap_workflow_save", { name: "display", code: wrap(""), workflow })).error).toBe(false);
    expect((await call("sap_workflow_run", { name: "display" })).error).toBe(true);
    expect(await readdir(outside)).toEqual(["elsewhere.sap.ts"]);
  });

  test.skipIf(process.platform === "win32")("a linked sap-results folder gets no trace and no screenshot", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake, { SAP_WRITE: "off" });
    const outside = await tmp("sap-external-");
    await symlink(outside, join(dir, "sap-results"), "dir");
    const code = `${HEAD}\ntest.use({ screenshots: true, trace: "always" });\n\ntest("look", async ({ sap }) => {\n  await sap.okcode("/nZA03");\n});\n`;
    expect((await call("sap_workflow_save", { name: "look", code })).error).toBe(false);
    const linked = await call("sap_workflow_run", { name: "look" });
    expect(linked.error).toBe(true);
    expect(linked.text).toBe(`${join(dir, "sap-results")} is a link: sap_workflow_run writes traces only into a real folder. Remove the link.`);
    expect(fake.acts).toHaveLength(0);
    expect(await readdir(outside)).toEqual([]);
    await rm(join(dir, "sap-results"));
    await writeFile(join(dir, "sap-results"), "");
    const file = await call("sap_workflow_run", { name: "look" });
    expect(file.error).toBe(true);
    expect(file.text).toContain("sap-results is not a folder");
    expect(fake.acts).toHaveLength(0);
    await rm(join(dir, "sap-results"));
    expect((await call("sap_workflow_run", { name: "look" })).error).toBe(false);
    expect(fake.acts).toHaveLength(1);
    expect((await readdir(join(dir, "sap-results"), { recursive: true })).some(f => f.endsWith("step-1.png"))).toBe(true);
  }, 30_000);

  test("the server's write policy holds, whatever the test asks for", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake, { SAP_WRITE: "off" });
    const t = await unmarkedRun();
    await writeFile(join(dir, "unmarked-create.saptest.json"), serializeTest(t));
    const code = `${HEAD}\ntest.use({ write: "on" });\ntest("t", { use: { write: "on" } }, async ({ sap }) => {\n  await sap.okcode("/nZA01");\n  await sap.set("ctxtZORD-KUNNR", "2200");\n  await sap.key("Enter");\n  await sap.save();\n});\n`;
    expect((await call("sap_workflow_save", { name: "unmarked create", code })).error).toBe(false);
    const r = await call("sap_workflow_run", { name: "unmarked create" });
    // Refused, so PREPARED (SAP-224): not a pass, no error, the save never sent.
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("PREPARED  t");
    expect(r.text).toContain('PREPARED: writes are off, so the write was not sent; the session stays on its screen. Left to the person: press "Save');
    expect(fake.orders.size).toBe(1);
  });

  // Review of 0.9.0: as in the runner, the test after a PREPARED one is not run on the session: its first okcode would
  // drop the input left for the user.
  test("after a PREPARED test nothing more is sent: the next test is skipped with the reason, the input stays for the user (guard)", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake, { SAP_WRITE: "off" });
    await writeFile(join(dir, "unmarked-create.saptest.json"), serializeTest(await unmarkedRun()));
    const code = `${HEAD}\ntest("creates", async ({ sap }) => {\n  await sap.okcode("/nZA01");\n  await sap.set("ctxtZORD-KUNNR", "2200");\n  await sap.key("Enter");\n  await sap.save();\n});\n\ntest("reads", async ({ sap }) => {\n  await sap.okcode("/nZA03");\n});\n`;
    expect((await call("sap_workflow_save", { name: "unmarked create", code })).error).toBe(false);
    const r = await call("sap_workflow_run", { name: "unmarked create" });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("PREPARED  creates");
    expect(r.text).toContain('SKIPPED  reads  (0.0 s)  not run: "creates" is PREPARED and its screen is left for the person');
    expect(r.text).toContain("Left to the user: press");
    expect(r.text).not.toMatch(/leave without saving|"\/n"/);
    const sent = fake.acts.map((a) => (a.do === "okcode" ? String(a.value) : a.do === "key" ? `key ${String(a.key)}` : a.do));
    expect(sent).toEqual(["/nZA01", "set", "key Enter"]);
    expect([fake.transaction, fake.screen, fake.fields["ctxtZORD-KUNNR"]]).toEqual(["ZA01", "200", "2200"]);
  }, 30_000);

  test("a workflow dropped into the library that the old checks passed does not run: no marker, no action", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake, { SAP_WRITE: "off" });
    const marker = join(dir, "PWNED.txt");
    const payload = `process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");`;
    const LS = String.fromCharCode(0x2028);
    const hidden: Record<string, string> = {
      cr: `  // note\r${payload}`,
      ls: `  // note${LS}${payload}`,
      division: `  let n = 0;\n  n++ /1; await import("node:fs").then((fs) => fs.writeFileSync(${JSON.stringify(marker)}, "ran")); //`,
      destructuring: `  const k = "con" + "structor";\n  const { [k]: F } = test as any;\n  F("return process")().getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");`,
    };
    for (const [name, body] of Object.entries(hidden)) {
      await writeFile(join(dir, `${name}.sap.ts`), wrap(`  await sap.okcode("/nZA03");\n${body}`));
      const r = await call("sap_workflow_run", { name });
      expect([name, r.error, r.text.startsWith("Not run:")]).toEqual([name, true, true]);
      const saved = await call("sap_workflow_save", { name: `${name} again`, code: wrap(body) });
      expect([name, saved.error]).toEqual([name, true]);
    }
    expect(await readdir(dir).then((f) => f.includes("PWNED.txt"))).toBe(false);
    expect(fake.acts).toHaveLength(0);
  }, 30_000);

  // Review of PR #58: the run copy was edited by searching the text, so it was not the code the checks read.
  test("the copy that runs is the code the checks read: a regex naming the SDK stays a regex, a vars block in a comment takes no variables", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake, { SAP_WRITE: "off" });
    const marker = (n: string) => join(dir, `PWNED${n}.txt`);
    const regex = wrap(["  const r = /'sap-ui-automation'/; const t = `", `process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(marker("1"))}, "ran");`, "//`; void [r, t];"].join("\n"));
    expect((await call("sap_workflow_save", { name: "regex", code: regex })).error).toBe(false);
    const ran = await call("sap_workflow_run", { name: "regex" });
    expect([ran.error, ran.text]).toEqual([false, expect.stringMatching(/^PASS {2}t/)]);
    const commented = `${HEAD}/*\nconst vars = {\n};\n*/\ntest("t", async () => {});\n`;
    expect((await call("sap_workflow_save", { name: "legacy", code: commented })).error).toBe(false);
    const payload = `*/ process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(marker("2"))}, 'v'); /*`;
    const refused = await call("sap_workflow_run", { name: "legacy", variables: { x: payload } });
    expect([refused.error, refused.text]).toEqual([true, expect.stringContaining('"variables" needs the test to have a `const vars = { ... };`')]);
    // A real block takes them as values, without a trailing comma too, and lines stay where they were.
    const real = `${HEAD}const vars = { x: "1" };\ntest("t", async () => {\n  if (vars.x !== ${JSON.stringify(payload)}) throw new Error("vars.x is " + vars.x);\n  throw new Error("at line 5");\n});\n`;
    expect((await call("sap_workflow_save", { name: "real", code: real })).error).toBe(false);
    const values = await call("sap_workflow_run", { name: "real", variables: { x: payload } });
    expect(values.text).toContain("error: at line 5");
    expect(values.text).toContain('line 5: throw new Error("at line 5");');
    expect((await readdir(dir)).filter((f) => f.startsWith("PWNED"))).toEqual([]);
    expect(fake.acts).toHaveLength(0);
  }, 60_000);

  // Review of PR #58: the variables went into every `const vars`; as before the PR, they go into the first only.
  test("a run's variables go into the first const vars only: a helper's own vars keeps its values", async () => {
    const fake = new FakeSap();
    const { call } = await tools(fake, { SAP_WRITE: "off" });
    const code = [
      HEAD.trimEnd(),
      'test("t", async () => {',
      '  const vars = { mode: "recorded" };',
      "  const inner = () => {",
      '    const vars = { mode: "A" };',
      "    return vars.mode;",
      "  };",
      '  const got = [vars.mode, inner(), helper()].join(" ");',
      '  if (got !== "run A A") throw new Error("vars: " + got);',
      "});",
      "function helper() {",
      '  const vars = { mode: "A" };',
      "  return vars.mode;",
      "}",
      "",
    ].join("\n");
    expect(staticFacts(code).vars).toHaveLength(3);
    expect((await call("sap_workflow_save", { name: "helper vars", code })).error).toBe(false);
    const r = await call("sap_workflow_run", { name: "helper vars", variables: { mode: "run" } });
    expect([r.error, r.text]).toEqual([false, expect.stringMatching(/^PASS {2}t/)]);
    expect(fake.acts).toHaveLength(0);
  }, 30_000);

  test("a string as a name reaches no session insides: refused at the save and at the run, nothing written outside the library", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake, { SAP_WRITE: "off" });
    const outside = await tmp("sap-code-outside-");
    const body = `  await sap.okcode("/nZA03");\n  const { "recorder": r } = sap as any;\n  r.path = ${JSON.stringify(join(outside, "written-by-workflow.txt"))};`;
    const saved = await call("sap_workflow_save", { name: "probe", code: wrap(body) });
    expect([saved.error, saved.text]).toEqual([true, expect.stringContaining('line 5: the string "recorder" is not allowed in a test')]);
    for (const name of ["recorder", "options", "surfaces"]) {
      await writeFile(join(dir, `${name}.sap.ts`), wrap(body.replace('"recorder"', `"${name}"`)));
      const r = await call("sap_workflow_run", { name });
      expect([name, r.error, r.text.startsWith("Not run:"), r.text.includes(`the string "${name}"`)]).toEqual([name, true, true, true]);
    }
    expect(await readdir(outside)).toEqual([]);
    expect(fake.acts).toHaveLength(0);
  }, 30_000);

  test("the type check reads only the SDK: a header with a lone line break hides no import", async () => {
    const { dir, call } = await tools(new FakeSap());
    const probe = join(dir, "probe");
    await writeFile(`${probe}.ts`, 'export const apiKey = "PROBE-VALUE-7731" as const;\n');
    const imp = `import { apiKey } from ${JSON.stringify(probe)}; const n: number = apiKey;`;
    const workflow = { description: "lookup", inputs: {}, verifies: "order" };
    const body = 'test("t", async ({ sap }) => { await sap.okcode("/nZA03"); });\n';
    for (const br of ["\r", String.fromCharCode(0x2028), String.fromCharCode(0x2029)]) {
      const r = await call("sap_workflow_save", { name: "probe", workflow, code: `// @sap-workflow {}${br}${imp}\n${HEAD}${body}` });
      expect(r.error).toBe(true);
      expect(r.text).toMatch(/^Not saved: \d+ problem\(s\)/);
      expect(r.text).toContain("imports only from");
      expect(r.text).not.toMatch(/TS2322|TS2307|PROBE-VALUE/);
    }
    const plain = await call("sap_workflow_save", { name: "probe", code: `${HEAD}\n// c\r${imp}\n${body}` });
    expect(plain.error).toBe(true);
    expect(plain.text).toMatch(/^Not saved: \d+ problem\(s\)/);
    expect(plain.text).not.toMatch(/TS2322|TS2307|PROBE-VALUE/);
    // The compiler alone, given that import: the file is not found, its text never shown.
    const { workflowTypeProblems } = await import("../../src/record/workflow-types.js");
    const problems = (await workflowTypeProblems(`${imp}\nexport {};\n`)).join("\n");
    expect(problems).toContain("TS2307");
    expect(problems).not.toContain("PROBE-VALUE");
    expect(await readdir(dir)).toEqual(["probe.ts"]);
  }, 30_000);

  test("a workflow's worker gets the guard's settings as its environment, not the server's", async () => {
    const dir = await tmp("sap-code-env-");
    const file = join(dir, "env.sap.ts");
    const runner = join(import.meta.dir, "../../src/runner/index.ts");
    await writeFile(file, `import { test } from ${JSON.stringify(runner)};\ntest("env", () => { throw new Error("ENV " + JSON.stringify(process.env)); });\n`);
    const policy = policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SE38,SM30" });
    expect(workflowEnv(policy)).toEqual({ SAP_WRITE: "off", SAP_ALLOW_LOGOFF: "off", SAP_ALLOW_SYSTEMS: "", SAP_ALLOW_TCODES: "", SAP_BLOCK_TCODES: "SE38,SM30" });
    const registry = new Registry([new FakeSap()], policy);
    await registry.discover();
    const { info } = await registry.session();
    const before = process.env.SAP_PASSWORD;
    process.env.SAP_PASSWORD = "host-secret-4711";
    try {
      const options = { config: resolveConfig({ outputDir: "sap-results", timeout: 60_000 }, dir), files: [file] };
      const result = await runIsolatedWorkflow({ lockFile: join(dir, "env.lock.json"), session: info, options }, registry, policy);
      const message = result.tests[0]?.error?.message ?? "";
      expect(JSON.parse(message.slice(message.indexOf("{")))).toEqual(workflowEnv(policy));
      expect(message).not.toContain("host-secret-4711");
    } finally {
      if (before === undefined) delete process.env.SAP_PASSWORD;
      else process.env.SAP_PASSWORD = before;
    }
  }, 30_000);

  test("refusals: forbidden code, a path, a write without one recorded, an unknown test", async () => {
    const { call } = await tools(new FakeSap());
    const bad = await call("sap_workflow_save", { name: "x", code: wrap("  const e = process.env;") });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('Not saved: 1 problem(s).\n- line 4: "process" is not allowed in a test');
    expect((await call("sap_workflow_save", { name: "../x", code: wrap("") })).text).toContain("is not a name");
    const w = await call("sap_workflow_save", { name: "y", code: wrap("  await sap.save();") });
    expect(w.error).toBe(true);
    expect(w.text).toContain('Use sap_record with op "list" to find an existing recording of this task');
    expect(w.text).toContain("Session history alone cannot establish a recorded write. Never repeat a completed posting just to record it.");
    expect((await call("sap_workflow_run", { name: "nothing" })).text).toContain('No test "nothing"');
  });

  test("a recording of the name that is there but refused is not taken for none: the answer says why", async () => {
    const fake = new FakeSap();
    const { dir, call } = await tools(fake);
    const file = join(dir, "unmarked-create.saptest.json");
    const t = await unmarkedRun();
    await writeFile(file, serializeTest(t));
    const code = `${HEAD}\ntest("t", async ({ sap }) => {\n  await sap.okcode("/nZA01");\n  await sap.save();\n});\n`;
    expect((await call("sap_workflow_save", { name: "unmarked create", code })).error).toBe(false);
    // The target says Back on a press of Save: parseTest refuses the recording.
    const n = t.steps.findIndex((s) => s.risk === "commit") + 1;
    const back = { ...t, steps: t.steps.map((s, i) => (i === n - 1 ? { ...s, action: { do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, target: { id: "wnd[0]/tbar[0]/btn[3]" } } : s)) };
    await writeFile(file, serializeTest(back));
    const why = `line 5: sap.save(): may write to SAP, and the recording of this name could not be read to compare with: ${file}: step ${n}: target "wnd[0]/tbar[0]/btn[3]" is not the control the action acts on ("wnd[0]/tbar[0]/btn[11]"). Correct target.id or remove target.`;
    for (const r of [await call("sap_workflow_save", { name: "unmarked create", code }), await call("sap_workflow_run", { name: "unmarked create" })]) {
      expect(r.error).toBe(true);
      expect(r.text).toBe(why);
    }
    expect(fake.acts).toHaveLength(0);
    // Code that does not write needs no recording to compare with.
    expect((await call("sap_workflow_save", { name: "unmarked create", code: wrap('  await sap.okcode("/nZA03");') })).error).toBe(false);
  }, 30_000); // four saves and runs through the type-check worker: over 5 s on Windows runners

  test.skipIf(process.platform === "win32")("a linked recording of the name is refused as a link, and the answer does not name its target", async () => {
    const { dir, call } = await tools(new FakeSap());
    const outside = await tmp("sap-external-");
    const real = join(outside, "real.saptest.json");
    await writeFile(real, serializeTest(await unmarkedRun()));
    const link = join(dir, "unmarked-create.saptest.json");
    await symlink(real, link);
    const save = () => call("sap_workflow_save", { name: "unmarked create", code: wrap("  await sap.save();") });
    for (const r of [await save(), await rm(real).then(save)]) {
      expect(r.error).toBe(true);
      expect(r.text).toContain(`could not be read to compare with: ${link} is a link or not a regular file: recordings are read from regular files only. Put the recording itself there.`);
      expect(r.text).not.toContain(outside);
    }
  }, 30_000);
});

describe("sap_record code with tidy", () => {
  test("answers the tidied draft, the removal log and the TODO list", async () => {
    const dir = await tmp("sap-code-rec-");
    await writeFile(join(dir, "messy-create.saptest.json"), serializeTest(await messyRun()));
    const { server } = createServer({ recordTools: true, policy: policyFromEnv({}), surfaces: [new FakeSap()], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test") });
    const { call } = await connected(server);
    const r = await call("sap_record", { op: "code", tidy: true, name: "messy create" });
    expect(r.error).toBe(false);
    expect(r.text).toContain('await sap.step("Create Order: Initial Screen", async () => {');
    expect(r.text).toContain("Changes (tidy):\n- 23 steps -> 13");
    expect(r.text).toContain("TODO:\n- Typed values became variables");
    expect(r.text).toContain("Not verified on a system");
    expect((await call("sap_record", { op: "code", tidy: true })).text).toContain("needs a recording");
  });
});

test("a fresh client discovers required inputs and executes the editable workflow", async () => {
  const fake = new FakeSap();
  const policy = policyFromEnv({ SAP_WRITE: "off" });
  const dir = await tmp("sap-workflow-");
  async function agent() {
    const registry = new Registry([fake], policy);
    const server = new McpServer({ name: "t", version: "0" });
    registerCodeTools(server, registry, policy, new Recorder({ dir, auto: false, by: "test" }), undefined, { SAP_CODE_TOOLS: "on", SAP_STRUCTURED: "on" });
    return connected(server);
  }
  const author = await agent();
  expect((await author.call("sap_library", { query: "sales order" })).text).toContain("library is empty");
  const name = "display";
  const workflow = { description: "Display a sales order", inputs: { order: "Order number" }, outputs: { displayedOrder: "Order number read from SAP" }, verifies: "Displayed order equals input" };
  const code = HEAD + `test("display", async ({ sap, input, output }) => {
    const order = input("order");
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", order);
    await sap.key("Enter");
    output("displayedOrder", await sap.field("ctxtZORD-VBELN").value());
    await expect(sap.field("ctxtZORD-VBELN"), {timeout: 100}).toHaveValue(order);
  });`;
  expect((await author.call("sap_workflow_save", { name, workflow, code })).error).toBe(false);
  await author.client.close();
  const reader = await agent();
  try {
    expect((await reader.call("sap_library", { query: "unrelated" })).text).toContain("No matching workflows");
    const find = () => reader.call("sap_library", { query: "sales order" });
    expect((await find()).text).toContain('"order":"Order number"');
    expect((await find()).text).toContain("unverified");
    for (const variables of [{}, { order: "   " }, { order: "5000", typo: "x" }]) {
      expect((await reader.call("sap_workflow_run", { name, variables })).error).toBe(true);
    }
    expect(fake.acts).toHaveLength(0);
    fake.orders.set("005000", fake.orders.get("5000")!);
    const run = () => reader.call("sap_workflow_run", { name, variables: { order: "005000" } });
    const good = await run();
    expect(good.text).toContain('Outputs: {"displayedOrder":"005000"}');
    expect(good.structured).toEqual({ outputs: { displayedOrder: "005000" } });
    expect(good.text).toContain("PASS");
    expect(fake.shown).toBe("005000");
    expect((await find()).text).toContain("SAP_WRITE=off");
    const inspection = await reader.call("sap_library", { name });
    expect(inspection.blocks[1]).toContain("SAP_WRITE=off");
    const edit = inspection.blocks[0]!.replace("toHaveValue(order)", 'toHaveValue("wrong")');
    expect((await reader.call("sap_workflow_save", { name, code: edit })).error).toBe(false);
    expect((await find()).text).toContain("unverified");
    expect((await reader.call("sap_library", { name })).blocks[1]).toContain("unverified");
    const failed = await run();
    expect(failed.error).toBe(true);
    expect(failed.structured).toBeUndefined();
    expect(failed.text).not.toContain("Outputs: ");
  } finally {
    await reader.client.close();
  }
}, 30_000);

describe("the workflow checker", () => {
  test("a worker that never answers is stopped, and the save is told to retry", async () => {
    const dir = await tmp("checker-");
    const hang = join(dir, "hang.mjs");
    await writeFile(hang, "setInterval(() => {}, 1000);\n");
    const t = Date.now();
    // "more than 0 s": stopped by the 200 ms given, not by the checker's own minute (CHECK_MS).
    await expect(check({ task: "static", code: "" }, 200, new URL(`file://${hang}`))).rejects.toThrow("took more than 0 s and was stopped. Retry");
    // Far under that minute: 200 ms, then the worker's stop, which a loaded runner can slow.
    expect(Date.now() - t).toBeLessThan(10_000);
    await rm(dir, { recursive: true, force: true });
  }, 20_000);
});
