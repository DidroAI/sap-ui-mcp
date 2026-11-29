/**
 * The security pages say when the network reader's router runs, and that on
 * a machine several people log on to it serves them all (G3 audit, item 6).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pages = ["SECURITY.md", "docs/security.md"].map((p) => [p, readFileSync(join(import.meta.dir, "..", p), "utf8").replace(/\s+/g, " ")] as const);

describe("the security pages on the DIAG router", () => {
  for (const [name, text] of pages)
    test(`${name}: it runs by default on Windows, and a shared machine is a non-goal`, () => {
      expect(text).not.toContain("`SAP_GUI_METHOD=diag` only");
      expect(text).not.toContain("diag method only");
      expect(text).toContain("unless `SAP_GUI_METHOD=scripting`");
      expect(text).toContain("Give each user their own `SAP_DIAG_PORT` and SAP Logon entry, or use `SAP_GUI_METHOD=scripting`.");
    });
});
