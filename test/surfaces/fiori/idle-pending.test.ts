/**
 * A change typed into a draft that the app has not sent yet is waited for before the page is read (bench
 * 2026-12-07, MD-02/MD-05: checkboxes nobody touched read as flipped, then flipped back, after Enter on a field of
 * a draft); changes an app holds until Save (unsent and the same for 1 s) are waited for once, not on every call.
 * Synthetic UI5 (fiori-fixtures), on the fake clock: the product's own waits take no real time, and the times measured
 * are those the wait took by its own timers, so the upper bounds hold on a loaded machine too.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { useFakeClock } from "../../helpers/advancing-fake-clock.js";
import { installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";

afterEach(removePage);
useFakeClock();
// A press another test file made on this global less than 1.5 s ago would hold the idle waits here (page/idle.ts inActHold).
beforeEach(() => {
  delete (globalThis as { __sapMcpInput?: unknown }).__sapMcpInput;
});

function withModel(pendingUntil: number, changes: { v: unknown } = { v: { "Order('1')": { Note: "x" } } }) {
  installPage([]);
  const model = {
    getMetadata: () => ({ getName: () => "sap.ui.model.odata.v2.ODataModel" }),
    hasPendingRequests: () => false,
    hasPendingChanges: () => Date.now() < pendingUntil,
    getPendingChanges: () => changes.v,
  };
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

test("changes an app holds until Save: waited for once, about 1 s, not on later calls until they change", async () => {
  const changes = { v: { "Order('1')": { Note: "x" } } as unknown };
  withModel(Date.now() + 60_000, changes);
  let t0 = Date.now();
  expect(await ui5Idle({ timeoutMs: 10_000, recordReplay: false })).toStartWith("idle (busy state");
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1000);
  expect(Date.now() - t0).toBeLessThan(2500);
  t0 = Date.now();
  await ui5Idle({ timeoutMs: 10_000, recordReplay: false });
  expect(Date.now() - t0).toBeLessThan(800);
  changes.v = { "Order('1')": { Note: "xy" } };
  t0 = Date.now();
  await ui5Idle({ timeoutMs: 10_000, recordReplay: false });
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1000);
});
