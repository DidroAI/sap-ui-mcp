/**
 * What the security pages and the examples must say: the files a reviewer
 * needs to know about, and no promise the guard does not keep.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

/** The text files under a folder of the repository, without build output. */
function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "cache" || e.name === "dist") continue;
      const path = join(at, e.name);
      if (e.isDirectory()) walk(path);
      else if (/\.(md|ts|mts|js|mjs)$/.test(e.name)) out.push(relative(root, path));
    }
  };
  walk(join(root, dir));
  return out;
}

describe("the security pages", () => {
  test("docs/security.md lists the trace pages, the reporter's pages, the history evidence, the HTTP token and the CLI answers", () => {
    const page = read("docs/security.md");
    for (const name of ["show-trace", ".saptest.html", ".actions.json", "SAP_CLI_DIR", "http-token"]) expect([name, page.includes(name)]).toEqual([name, true]);
  });
  test("both name SAP_CLI_DIR and http-token", () => {
    for (const page of ["docs/security.md", "SECURITY.md"])
      for (const name of ["SAP_CLI_DIR", "http-token"]) expect([page, name, read(page).includes(name)]).toEqual([page, name, true]);
  });
});

describe("the examples and the docs", () => {
  // Writes off is a safety net, not a guarantee; and the SDK has shipped.
  const PROMISES = ["whatever the agent tries", "any action that might save is refused", "ship with the next version", "new in this version"];
  test("promise nothing the guard does not keep, and no version that is not out", () => {
    const found = [...files("examples"), ...files("docs")].flatMap((f) => {
      const text = read(f).replace(/\s+/g, " ").toLowerCase();
      return PROMISES.filter((p) => text.includes(p)).map((p) => `${f}: "${p}"`);
    });
    expect(found).toEqual([]);
  });
  test("the read-only prompt asks for an SAP user with display authorisations", () => {
    expect(read("examples/prompts/read-only-investigation.md")).toContain("display authorisations");
  });
});
