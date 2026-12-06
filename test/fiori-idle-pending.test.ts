/**
 * A change typed into a draft that the app has not sent yet is waited for before the page is read (bench
 * 2026-12-07, MD-02/MD-05: checkboxes nobody touched read as flipped, then flipped back, after Enter on a field of
 * a draft); an app that holds its changes until Save is waited for 3 s at most. Synthetic UI5 (fiori-fixtures).
 */
import { afterEach, expect, test } from "bun:test";
import { ui5Idle } from "../src/fiori/ui5.js";
import { installPage, removePage } from "./fiori-fixtures.js";

afterEach(removePage);

function withModel(pendingUntil: number) {
  installPage([]);
  const model = { getMetadata: () => ({ getName: () => "sap.ui.model.odata.v2.ODataModel" }), hasPendingRequests: () => false, hasPendingChanges: () => Date.now() < pendingUntil };
  const g = globalThis as unknown as { sap: { ui: { require: (n: string) => unknown } } };
  const base = g.sap.ui.require;
  g.sap.ui.require = (n: string) => (n === "sap/ui/core/Component" ? { registry: { all: () => ({ app: { oModels: { "": model } } }) } } : base(n));
  (globalThis as unknown as { document: { querySelectorAll: (s: string) => unknown[] } }).document.querySelectorAll = () => [];
}

test("changes not sent yet are waited for", async () => {
  withModel(Date.now() + 700);
  const t0 = Date.now();
  expect(await ui5Idle({ timeoutMs: 10_000, recordReplay: false })).toStartWith("idle (busy state");
  expect(Date.now() - t0).toBeGreaterThanOrEqual(700);
});

test("changes an app holds until Save: waited for 3 s at most", async () => {
  withModel(Date.now() + 60_000);
  const t0 = Date.now();
  expect(await ui5Idle({ timeoutMs: 10_000, recordReplay: false })).toStartWith("idle (busy state");
  expect(Date.now() - t0).toBeLessThan(5000);
});
