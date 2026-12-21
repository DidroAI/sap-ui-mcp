/**
 * The security pages say when the network reader's router runs, and that on
 * a machine several people log on to it serves them all (G3 audit, item 6).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
