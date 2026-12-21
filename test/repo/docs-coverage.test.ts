/**
 * docs/reference/coverage.md, the coverage matrix (SAP-171): every cell of every surface is proven by a test, refused
 * by a text of the code, marked n/a by a page of the docs, or names the open issue that tracks it. The links stay
 * valid: each quote is in the file its link names, a link that says read or act goes to a test, and † marks exactly
 * the browser tests. A renamed test or a reworded refusal fails here; fix the page.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { links, page, sections, tables } from "../helpers/docs-helpers.js";

const REPO = resolve(import.meta.dir, "../..");
const BLOB = "https://github.com/DidroAI/sap-ui-mcp/blob/main/";
const SURFACES = ["SAP GUI scripting", "Web GUI", "Fiori", "Web Dynpro"];
const CONTROLS = ["Field", "Checkbox", "Radio button", "Dropdown", "Value help (F4)", "Table control", "ALV grid", "Classic list", "Tree", "Tab", "Popup", "Toolbar and menu", "Smart table", "FPM list and form"];
/** Whitespace as one space: a quote may wrap where the file does not. */
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

const md = page("reference/coverage.md");
const matrix = tables(sections(md, 2).get("The matrix") ?? "")[0];
const cells = (matrix?.rows ?? []).flatMap((r) => r.slice(1).map((cell, i) => ({ where: `${r[0]} / ${matrix?.header[i + 1]}`, cell })));

/** The repository file a link names: a file on GitHub's main branch, or a page of the site next to this one. */
function fileOf(href: string): string {
  const path = href.split("#")[0] ?? "";
  return href.startsWith(BLOB) ? resolve(REPO, path.slice(BLOB.length)) : resolve(REPO, "docs/reference", path);
}

/**
 * Whether the test a quote names runs only with SAP_TEST_CHROME: it, or a describe around it, is skipped without a
 * browser (`skipIf`). The blocks around a line are the describe, test, for and if lines above it with less
 * indentation; a closing line with less indentation ends the block at its level. Other lines (a page's HTML in a
 * template literal) are not code and say nothing.
 */
function inBrowserTest(text: string, quote: string): boolean | undefined {
  const lines = text.split("\n");
  let i = lines.findIndex((l) => l.includes(quote.slice(0, 40)));
  if (i < 0) return undefined;
  const indent = (l: string) => l.length - l.trimStart().length;
  let level = indent(lines[i] ?? "");
  if (/\bskipIf\b/.test(lines[i] ?? "")) return true;
  for (i--; i >= 0 && level > 0; i--) {
    const l = lines[i] ?? "";
    if (!l.trim() || indent(l) >= level) continue;
    const opens = /^\s*(describe|test|it|for|if)\b/.test(l);
    if (!opens && !/^\s*[}\])]/.test(l)) continue;
    level = indent(l);
    if (opens && /\bskipIf\b/.test(l)) return true;
  }
  return false;
}

describe("docs/reference/coverage.md: the coverage matrix", () => {
  test("one row per control kind, one column per surface", () => {
    expect(matrix?.header).toEqual(["Control", ...SURFACES]);
    expect((matrix?.rows ?? []).map((r) => r[0])).toEqual(CONTROLS);
    expect((matrix?.rows ?? []).filter((r) => r.length !== SURFACES.length + 1).map((r) => r[0])).toEqual([]);
  });

  test("every cell links a test, a refusal or the page that says n/a, or names the open issue", () => {
    const bare = cells.filter(({ cell }) => !links(cell).some((l) => l.title) && !/\buntested\b.*\(SAP-\d+\)/.test(cell));
    expect(bare.map((c) => c.where)).toEqual([]);
  });

  test("a cell that says untested or refused names its issue", () => {
    // What the reader sees: the links' texts, not their addresses and quotes.
    const seen = (cell: string) => cell.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
    const silent = cells.filter(({ cell }) => /\buntested\b|\brefused\b|not supported/.test(seen(cell)) && !/\(SAP-\d+\)/.test(cell));
    expect(silent.map((c) => c.where)).toEqual([]);
  });

  test("every quote is in the file its link names", () => {
    const missing: string[] = [];
    for (const l of links(md).filter((l) => l.title)) {
      const file = fileOf(l.href);
      if (!existsSync(file)) missing.push(`${l.href}: no such file`);
      else if (!flat(readFileSync(file, "utf8")).includes(flat(l.title ?? ""))) missing.push(`${l.href}: "${l.title}"`);
    }
    expect(missing).toEqual([]);
  });

  test("read and act go to a test; not supported to the code; n/a to a page of the docs", () => {
    const wrong: string[] = [];
    for (const { where, cell } of cells)
      for (const l of links(cell).filter((l) => l.title)) {
        const kind = l.text.replace(/\s*†$/, "");
        const path = l.href.startsWith(BLOB) ? l.href.slice(BLOB.length) : "";
        const ok = /^(read|act\b)/.test(kind) || kind.startsWith("refused") ? /^test\/.*\.test\.ts$/.test(path) : kind === "not supported" ? path.startsWith("src/") : kind === "surfaces" || kind === "names only" ? !path : false;
        if (!ok) wrong.push(`${where}: [${l.text}](${l.href})`);
      }
    expect(wrong).toEqual([]);
  });

  test("† marks exactly the tests that run in a browser", () => {
    const wrong: string[] = [];
    for (const l of links(md).filter((l) => l.title && l.href.startsWith(`${BLOB}test/`))) {
      const browser = inBrowserTest(readFileSync(fileOf(l.href), "utf8"), l.title ?? "");
      if (browser === undefined) wrong.push(`${l.href}: "${l.title}" is not on one line of the file`);
      else if (browser !== l.text.endsWith("†")) wrong.push(`${l.href}: "${l.title}" ${browser ? "needs" : "has"} †`);
    }
    expect(wrong).toEqual([]);
  });
});

describe("inBrowserTest", () => {
  const file = ["describe.skipIf(!exe)(\"in Chrome\", () => {", "  const page = `", "<div>html</div>", "`;", "  test(\"a\", () => {});", "});", "describe(\"plain\", () => {", "  test(\"b\", () => {});", "  for (const x of [1]) {", "    describe.skipIf(!exe)(`c ${x}`, () => {", "      test(\"d\", () => {});", "    });", "  }", "});", "test.skipIf(!exe)(\"e\", () => {});"].join("\n");
  test("a test inside a skipped describe, nested or not, or skipped itself, is a browser test; others are not", () => {
    expect(["a", "b", "d", "e", "zz"].map((q) => inBrowserTest(file, `"${q}"`))).toEqual([true, false, true, true, undefined]);
  });
});
