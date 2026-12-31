/**
 * A press that moves the app to another route is waited for until the address has settled (gate 2026-12-08 P9:
 * press("addEntry") in Manage Purchase Orders answered idle after 100 ms while the new draft's address still changed,
 * and the next Enter was refused as "the screen changed after it was judged"). Synthetic tab; no SAP. On the fake
 * clock: the waits take no real time, and a time measured is the one the driver took by its own timers, so the
 * upper bounds (no wait for a route) hold on a loaded machine too.
 */
import { describe, expect, test } from "bun:test";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { useFakeClock } from "../../helpers/advancing-fake-clock.js";

const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "tab", transaction: "PurchaseOrder-manage" };
const LIST = "https://host/sap/bc/ui2/flp#PurchaseOrder-manage";
const DRAFT = `${LIST}&/C_PurchaseOrderTP(PurchaseOrder='',DraftUUID=guid'00000000-0000-0000-0000-000000000001',IsActiveEntity=false)`;

/** A launchpad tab whose address after the click follows `route(ms since the click)`. */
function tab(note: string, route: (ms: number) => string, popup = false, inObjectPage = false): ChromeTab {
  let clicked = 0;
  const url = () => (clicked ? route(Date.now() - clicked) : LIST);
  const frame = {
    isDetached: () => false,
    url,
    evaluate: async (fn: (...a: unknown[]) => unknown) => {
      if (fn.name === "ui5Control") return { status: "TARGET", note };
      if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
      if (fn.name === "ui5PopupOpen") return popup;
      if (fn.name === "ui5Logon") return false;
      return fn.name ? undefined : "ui5";
    },
    waitForLoadState: async () => {},
    locator: () => ({
      first: () => ({
        evaluate: async () => inObjectPage,
        click: async () => {
          clicked = Date.now();
        },
      }),
    }),
  };
  const page = {
    frames: () => [frame],
    mainFrame: () => frame,
    url,
    title: async () => "Purchase Order",
    keyboard: { press: async () => {} },
    waitForTimeout: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    waitForLoadState: async () => {},
  };
  return { id: "T1", title: "Purchase Order", url: LIST, page } as unknown as ChromeTab;
}

const driver = (t: ChromeTab) => new FioriDriver(t, INFO, 1, { recordReplay: false, idleTimeoutMs: 1000 });

useFakeClock();

describe("a press that opens another route answers once the address has settled", () => {
  test("Create: the draft's address, set in two steps after the press answered idle, is waited for", async () => {
    // The route begins 500 ms after the click and changes again at 1000 ms (the draft gets its keys).
    const t = tab("Button #addEntry", (ms) => (ms < 500 ? LIST : ms < 1000 ? `${LIST}&/C_PurchaseOrderTP(PurchaseOrder='',IsActiveEntity=false)` : DRAFT));
    const t0 = Date.now();
    await driver(t).act({ do: "press", id: "addEntry" });
    expect(t.page.url()).toBe(DRAFT);
    // Settled: the last change (1000 ms) and a quiet time after it.
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1600);
  });

  test("another press whose address changed is waited for until it stays the same", async () => {
    const t = tab("Button #nav", (ms) => (ms < 600 ? `${LIST}&/Item(1)` : `${LIST}&/Item(1)/Detail`));
    await driver(t).act({ do: "press", id: "nav" });
    expect(t.page.url()).toBe(`${LIST}&/Item(1)/Detail`);
  });

  test("a press that changes no address costs no wait", async () => {
    const t = tab("Button #go", () => LIST);
    const t0 = Date.now();
    await driver(t).act({ do: "press", id: "go" });
    // idle's own pause after the model settles (300 ms) and nothing more.
    expect(Date.now() - t0).toBeLessThan(700);
  });

  test("Create that opens a dialog (no route): the popup ends the wait", async () => {
    const t = tab("Button #addEntry", () => LIST, true);
    const t0 = Date.now();
    await driver(t).act({ do: "press", id: "addEntry" });
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  test("a table's inline creation inside an object page (a row added in place) costs no wait for a route", async () => {
    for (const id of ["ItemsFacet::addEntry", "Items::StandardAction::Create"]) {
      const t = tab(`Button #${id}`, () => LIST, false, true);
      const t0 = Date.now();
      await driver(t).act({ do: "press", id });
      expect(Date.now() - t0).toBeLessThan(700);
    }
  });

  test("a freestyle button named Create is no list's Create button: no wait for a route", async () => {
    const t = tab('Button #app--Create "Create Item"', () => LIST);
    const t0 = Date.now();
    await driver(t).act({ do: "press", id: "app--Create" });
    expect(Date.now() - t0).toBeLessThan(700);
  });

  test("the launchpad's state keys changing alone are no route", async () => {
    const t = tab("Button #go", (ms) => `${LIST}?sap-iapp-state=AS${Math.floor(ms / 100)}`);
    const t0 = Date.now();
    await driver(t).act({ do: "press", id: "go" });
    expect(Date.now() - t0).toBeLessThan(700);
  });
});
