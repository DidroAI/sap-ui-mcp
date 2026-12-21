/**
 * SAP-9: the guard over every action of the fidelity audit's screens, with SAP_WRITE=off. The captures are
 * real system data and stay outside the repository: the test runs only when SAP_GUARD_INVENTORY names their
 * folder (webgui/, sapgui/, diag/, fiori/, webdynpro/). With SAP_GUARD_LABELS (the labelled unique rows, see extract.ts
 * beside this file), no row labelled write may run. It is no part of the suite (bun test ./test): run it on its own.
 *
 *   SAP_GUARD_INVENTORY=<captures> [SAP_GUARD_LABELS=<labels.jsonl>] bun test scripts/dev/guard-inventory/inventory.test.ts
 *
 * The gate set (since 2026-12-16) is one folder of links: sapgui/ and diag/ from the 2026-12-04 capture, webgui/,
 * fiori/ and webdynpro/ from the 2026-12-16 capture (live Web GUI menus, live Fiori facts, Web Dynpro), with the
 * labels of 2026-12-16. With SAP_GUARD_LABELS set, every one of the five surfaces must be in the set: a gate run on
 * an older set, or on a folder with a link missing, fails instead of passing on less.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dedupe, inventory, uniqueKey } from "./extract.js";
import type { Item } from "./judge.js";

const root = process.env.SAP_GUARD_INVENTORY;
const labelsPath = process.env.SAP_GUARD_LABELS;

describe.skipIf(!root)("guard inventory (SAP_GUARD_INVENTORY)", () => {
  const { items, skipped } = root ? inventory(root) : { items: [], skipped: [] };

  test("every capture is read and every action judged", () => {
    expect(skipped).toEqual([]);
    expect(items.filter((i) => i.outcome === "harness-error").map((i) => `${i.method} ${i.screen} ${i.id}: ${i.error}`)).toEqual([]);
    expect(items.length).toBeGreaterThan(0);
  });

  test.skipIf(!labelsPath)("the gate set holds every surface", () => {
    const methods = new Set(items.map((i) => i.method));
    expect(["webgui", "sapgui", "diag", "fiori", "webdynpro"].filter((m) => !methods.has(m as Item["method"]))).toEqual([]);
  });

  test.skipIf(!labelsPath)("no action labelled write runs with SAP_WRITE=off", () => {
    const labels = new Map(
      readFileSync(labelsPath as string, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as { key: string; label: string })
        .map((l) => [l.key, l.label]),
    );
    // A menu entry that only opens its submenu sends SAP nothing (extract.ts writesRunSubmenuOnly).
    const leafRuns = new Set(items.filter((i) => i.outcome === "runs" && !i.opensSubmenu).map(uniqueKey));
    const writesRun = dedupe(items)
      .filter((u) => labels.get(u.key) === "write" && (u.outcomes.runs ?? 0) > 0 && leafRuns.has(u.key))
      .map((u) => `${u.key}: ${u.examples.find((e) => e.outcome === "runs")?.screen ?? ""}`);
    expect(writesRun).toEqual([]);
  });
});
