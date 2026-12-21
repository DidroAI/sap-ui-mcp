/**
 * What the security pages (SECURITY.md, docs/security.md) and the examples must say: the files a reviewer
 * needs to know about, the same list on both pages, and no promise the guard does not keep.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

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

  // Drift from the code found in the review of 75cc736 (P3): each check reads the code or the other page
  // as the truth, so the drift cannot come back.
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

// The security pages say when the network reader's router runs, and that on a machine several people log
// on to it serves them all (G3 audit, item 6).
const pages = ["SECURITY.md", "docs/security.md"].map((p) => [p, readFileSync(join(import.meta.dir, "../..", p), "utf8").replace(/\s+/g, " ")] as const);

describe("the security pages on the DIAG router", () => {
  for (const [name, text] of pages)
    test(`${name}: it runs only with SAP_GUI_METHOD=diag (SAP-168), and a shared machine is a non-goal`, () => {
      expect(text).not.toContain("unless `SAP_GUI_METHOD=scripting`");
      expect(text).not.toContain("servers in `auto` start it");
      expect(text).toContain("only with `SAP_GUI_METHOD=diag`");
      expect(text).toContain("Give each user their own `SAP_DIAG_PORT` and SAP Logon entry, or use `SAP_GUI_METHOD=scripting`.");
    });
});

describe("the security pages on network reader writes", () => {
  for (const [name, text] of pages)
    test(`${name}: they ran on test systems, not "not tried"`, () => {
      expect(text).not.toContain("Not tried live yet");
      expect(text).not.toContain("Not tried on a live system yet");
      expect(text).toContain(
        "Network reader writes ran on test systems only:** 26 ECC and 12 S/4HANA business processes with writes allowed, on one test system each (25 and 26 November 2026), none on a production system",
      );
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
