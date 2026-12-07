/**
 * SAP-9: the guard over every action of the fidelity audit's screens, with SAP_WRITE=off. The captures are
 * real system data and stay outside the repository: the test runs only when SAP_GUARD_INVENTORY names their
 * folder (webgui/, sapgui/, diag/, fiori/). With SAP_GUARD_LABELS (the labelled unique rows, see
 * test/dev/guard-inventory/extract.ts), no row labelled write may run.
 *
 *   SAP_GUARD_INVENTORY=<captures> [SAP_GUARD_LABELS=<labels.jsonl>] bun test test/guard-inventory.test.ts
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dedupe, inventory } from "./dev/guard-inventory/extract.js";

const root = process.env.SAP_GUARD_INVENTORY;
const labelsPath = process.env.SAP_GUARD_LABELS;

describe.skipIf(!root)("guard inventory (SAP_GUARD_INVENTORY)", () => {
  const { items, skipped } = root ? inventory(root) : { items: [], skipped: [] };

  test("every capture is read and every action judged", () => {
    expect(skipped).toEqual([]);
    expect(items.filter((i) => i.outcome === "harness-error").map((i) => `${i.method} ${i.screen} ${i.id}: ${i.error}`)).toEqual([]);
    expect(items.length).toBeGreaterThan(0);
  });

  test.skipIf(!labelsPath)("no action labelled write runs with SAP_WRITE=off", () => {
    const labels = new Map(
      readFileSync(labelsPath as string, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as { key: string; label: string })
        .map((l) => [l.key, l.label]),
    );
    const writesRun = dedupe(items)
      .filter((u) => labels.get(u.key) === "write" && (u.outcomes.runs ?? 0) > 0)
      .map((u) => `${u.key}: ${u.examples.find((e) => e.outcome === "runs")?.screen ?? ""}`);
    expect(writesRun).toEqual([]);
  });
});
