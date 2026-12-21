/**
 * Exports quote recording text (G3 audit, fix 1). A recording comes from anyone: its notes, names, values,
 * ids and patterns must stay text in every export, never become a statement of the `.sap.ts`, `.spec.ts`
 * or `.vbs` file made from it. Then: only declared names become references, Playwright refuses a DIAG
 * recording, and the words a scroll is said with.
 */
import { describe, expect, test } from "bun:test";
import type { Node } from "typescript";
import { exportTest } from "../../src/record/export/index.js";
import { exportSapTs } from "../../src/record/export/sap-ts.js";
import { vbsString, vbsText } from "../../src/record/export/vbs.js";
import { oneLine } from "../../src/record/export/words.js";
import { FORMAT, parseTest, type SapTest } from "../../src/record/format.js";
import { ts } from "../../src/record/workflow-compiler.js";

/** Every way out of a comment, a string or a template, and a call to find afterwards. */
const H = "\"'`\r\n\u2028\u2029${x}*/ MARK()\rMARK()\u0085MARK() // \\ _";

function hostile(surface: string): SapTest {
  const id = `wnd[0]/usr/${H}`;
  const screen = { transaction: H, program: H, screen: H, title: H };
  const checks = (["status", "field", "title", "transaction", "text"] as const).flatMap((check) =>
    (["equals", "contains", "matches"] as const).map((op) => ({ check, op, value: H, id, label: H, type: H, handle: H })),
  );
  const raw = {
    format: FORMAT,
    name: H,
    description: H,
    recorded: { at: H, by: H, surface, system: H, client: H },
    start: screen,
    variables: { x: { value: H, description: H }, order: { value: H, description: H } },
    steps: [
      { action: { do: "okcode", value: H }, note: H, group: H, risk: H, on: screen, after: { ...screen, status: { type: H, text: H } } },
      { action: { do: "set", id, value: H }, target: { id, type: "field", label: H, handle: H }, note: H },
      {
        action: { do: "key", key: 0 },
        expect: checks,
        capture: [
          { var: "found", from: "status", pattern: H },
          { var: "field1", from: "field", id, label: H, pattern: H, handle: H },
          { var: "title1", from: "title" },
          { var: "star", from: "status", pattern: "*[*/0;x=1;//" },
        ],
      },
      { action: { do: "press", id: H }, target: { id: H, label: H } },
      { action: { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, on: { ...screen, popup: "wnd[1]", message: true } },
      { action: { do: "check", id, value: false }, target: { id, type: "checkbox", label: H } },
      { action: { do: "combo", id, key: H } },
      { action: { do: "tree", id, node: H, how: "expand" } },
      { action: { do: "grid", id, row: 0, col: H } },
      { action: { do: "toolbar", id, button: H } },
      { action: { do: "f4", id } },
      { action: { do: "dblclick", id } },
      { action: { do: "focus", id } },
      { action: { do: "select", id }, target: { id, type: "tab", label: H } },
      { action: { do: "scroll", id, to: "next" } },
      { action: { do: "key", key: 11 }, risk: "commit", on: screen, after: { ...screen, status: { type: "W", text: H } } },
      { action: { do: "key", key: 0 }, on: screen, after: { ...screen, status: { type: "S", text: H } } },
      { action: { do: "open", app: H } },
      { note: H, expect: checks },
    ],
  };
  // As a shared file would arrive: through the parser the tools use.
  const t = parseTest(JSON.stringify(raw));
  // The parser refuses an action the server does not know; exportTest, in the SDK, takes a SapTest as it is.
  t.steps.push({ action: { do: H, id } }, { action: { do: "key", key: H } });
  return t;
}

const lineOf = (text: string, pos: number) => text.slice(0, pos).split("\n").length;

/** What a TypeScript export must not have: a stray line break, a syntax error, or MARK as code. */
function tsProblems(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[\r\u2028\u2029]/g)) out.push(`line ${lineOf(text, m.index)}: a line break other than \\n`);
  const file = ts.createSourceFile("export.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const d of (file as unknown as { parseDiagnostics: { start?: number; messageText: string }[] }).parseDiagnostics)
    out.push(`line ${lineOf(text, d.start ?? 0)}: syntax: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
  const walk = (n: Node): void => {
    if (ts.isIdentifier(n) && n.text === "MARK") out.push(`line ${lineOf(text, n.getStart(file))}: MARK is code`);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === "x") out.push(`line ${lineOf(text, n.getStart(file))}: x is assigned`);
    ts.forEachChild(n, walk);
  };
  walk(file);
  return out;
}

/** What a VBScript export must not have: a stray line break, an unterminated string, or MARK outside strings and comments. */
function vbsProblems(text: string): string[] {
  const out: string[] = [];
  expect(text.endsWith("\r\n")).toBe(true);
  text
    .slice(0, -2)
    .split("\r\n")
    .forEach((line, i) => {
      if (/[\r\n\u2028\u2029\u0085]/.test(line)) out.push(`line ${i + 1}: a stray line break`);
      // VBScript continues a line that ends in " _", a comment too.
      if (/\s_$/.test(line)) out.push(`line ${i + 1}: continues on the next line`);
      let code = "";
      let inString = false;
      for (let k = 0; k < line.length; k++) {
        const c = line[k];
        if (inString) {
          if (c === '"' && line[k + 1] === '"') k++;
          else if (c === '"') inString = false;
          continue;
        }
        if (c === '"') inString = true;
        else if (c === "'") break;
        else code += c;
      }
      if (inString) out.push(`line ${i + 1}: an unterminated string`);
      if (/MARK/.test(code)) out.push(`line ${i + 1}: MARK is code`);
    });
  return out;
}

describe("exports of a hostile recording", () => {
  for (const surface of ["webgui", "sapgui", "fiori"]) {
    test(`${surface}: sap-ts, tidy, playwright and playwright-sap parse, with every recorded text inside a string or a comment`, () => {
      const t = hostile(surface);
      const outputs = {
        "sap-ts": exportTest(t, "sap-ts").text,
        tidy: exportSapTs(t, { tidy: true }),
        playwright: exportTest(t, "playwright").text,
        "playwright-sap": exportTest(t, "playwright-sap").text,
      };
      for (const [name, text] of Object.entries(outputs)) {
        expect([name, tsProblems(text)]).toEqual([name, []]);
        // The text is still there, as text.
        expect(text).toContain("MARK()");
      }
    });
  }

  for (const surface of ["webgui", "sapgui"]) {
    test(`${surface}: vbs keeps every recorded text inside a string or a comment`, () => {
      const text = exportTest(hostile(surface), "vbs").text;
      expect(vbsProblems(text)).toEqual([]);
      expect(text).toContain("MARK()");
    });
  }

  test("a capture pattern that opens a comment exports to a single const", () => {
    const t = parseTest(
      JSON.stringify({
        format: FORMAT,
        name: "capture",
        recorded: { at: "2026-01-02T03:04:05Z", surface: "webgui" },
        start: { transaction: "SMEN" },
        variables: {},
        steps: [{ action: { do: "key", key: 0 }, capture: [{ var: "order", from: "status", pattern: "*[*/0;x=1;//" }] }],
      }),
    );
    const text = exportTest(t, "sap-ts").text;
    expect(tsProblems(text)).toEqual([]);
    const file = ts.createSourceFile("export.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const declared: string[] = [];
    const walk = (n: Node): void => {
      if (ts.isVariableDeclaration(n)) declared.push(n.name.getText(file));
      ts.forEachChild(n, walk);
    };
    walk(file);
    expect(declared).toEqual(["order"]);
    expect(text).toContain('const order = new RegExp("*[*/0;x=1;//").exec(await sap.status().text())?.[0] ?? "";');
    expect(tsProblems(exportSapTs(t, { tidy: true }))).toEqual([]);
  });

  test("valid patterns stay regular expression literals", () => {
    const t = parseTest(
      JSON.stringify({
        format: FORMAT,
        name: "capture",
        recorded: { at: "2026-01-02T03:04:05Z", surface: "webgui" },
        start: { transaction: "SMEN" },
        variables: {},
        steps: [{ action: { do: "key", key: 0 }, capture: [{ var: "order", from: "status", pattern: "Order (\\d+) a/b [/]" }] }],
      }),
    );
    expect(exportTest(t, "sap-ts").text).toContain('const order = /Order (\\d+) a\\/b [/]/.exec(');
  });

  test("the helpers: one line, VBScript strings with their value", () => {
    expect(oneLine("a\r\nb\rc\nd\u2028e\u2029f\u0085g\th")).toBe("a b c d e f g h");
    expect(vbsText('a"b\r\nc')).toBe('"a""b" & ChrW(13) & "" & ChrW(10) & "c"');
    expect(vbsString("x ${order}\ry", new Set(["order"]))).toBe('"x " & v_order & "" & ChrW(13) & "y"');
  });
});

/*
 * Exports read only declared names: the test's variables, and a captured value once its step has run.
 * Any other `${...}` in recorded text is text, as SAP showed it.
 */
function recording(surface = "webgui", method?: string): SapTest {
  const id = "wnd[0]/usr/txtF";
  return parseTest(
    JSON.stringify({
      format: FORMAT,
      name: "vars",
      recorded: { at: "2026-12-09T00:00:00Z", surface, ...(method ? { method } : {}) },
      start: { transaction: "ZA01", program: "P", screen: "100" },
      variables: { order: { value: "19097" } },
      steps: [
        { action: { do: "set", id, value: "${order} ${price} ${later}" }, target: { id } },
        { action: { do: "key", key: 0 }, capture: [{ var: "later", from: "status", pattern: "(\\d+)" }], expect: [{ check: "status", op: "contains", value: "${later} ${cost}" }] },
        { action: { do: "set", id, value: "${later}" }, target: { id } },
      ],
    }),
  );
}

describe("exports: only declared names become references", () => {
  test("Playwright keeps an unknown ${...} as text, and reads a capture only after it", () => {
    const p = exportTest(recording(), "playwright").text;
    expect(p).toContain("await type(page, sid(page, \"wnd[0]/usr/txtF\"), `${vars.order} \\${price} \\${later}`);");
    expect(p).toContain("toContain(`${vars.later} \\${cost}`)");
    expect(p).toContain("await type(page, sid(page, \"wnd[0]/usr/txtF\"), `${vars.later}`);");
    expect(p).not.toContain("vars.price");
    expect(p).not.toContain("vars.cost");
  });

  test("VBScript keeps an unknown ${...} as text, and reads a capture only after it", () => {
    const v = exportTest(recording("sapgui"), "vbs").text;
    expect(v).toContain('.text = v_order & " ${price} ${later}"');
    expect(v).toContain('"contains", v_later & " ${cost}"');
    expect(v).toContain('session.findById("wnd[0]/usr/txtF").text = v_later\r\n');
    expect(v).not.toContain("v_price");
    expect(v).not.toContain("v_cost");
  });

  test("a recorded default is the recorded text, never a reference", () => {
    const t = recording("sapgui");
    t.variables.order = { value: "${price}" };
    expect(exportTest(t, "vbs").text).toContain('v_order = Var("order", "${price}")');
  });
});

describe("Playwright refuses a DIAG recording", () => {
  test("its ids are SAP field names, not scripting ids", () => {
    expect(() => exportTest(recording("sapgui", "diag"), "playwright")).toThrow("DIAG");
    expect(() => exportTest(recording("sapgui", "diag"), "playwright-sap")).toThrow("Export it as sap-ts");
  });
});

describe("the words of a scroll", () => {
  test("say where it goes, from its to", async () => {
    const { doing } = await import("../../src/record/export/words.js");
    const say = (to?: unknown) => doing({ action: { do: "scroll", id: "wnd[0]/usr/tblT", ...(to === undefined ? {} : { to }) } });
    expect([say("prev"), say("first"), say("last"), say(4), say("right"), say()]).toEqual(["Scroll up", "Scroll to the top", "Scroll to the bottom", "Scroll to row 5", "Scroll right", "Scroll down"]);
  });
});
