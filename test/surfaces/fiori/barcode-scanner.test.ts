/**
 * The barcode scanner of a Fiori app (sap.ndc.BarcodeScanner), from the bench:
 * - 2026-12-07: Enter after a set whose Tab landed on the "Scan" button beside the field was refused as a write
 *   (INV-01, every run). Pressing that button only opens the scanner: it runs under SAP_WRITE=off.
 * - 2026-12-06: the "Scan a Barcode" dialog an Enter opens is closed, without running the app's code (INV-01, INV-08,
 *   INV-09).
 * Synthetic facts, a fake launchpad tab (test/helpers/fiori-tabs.ts) and a fake SAPUI5 in the page.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { scriptedDriver as driver } from "../../helpers/fiori-tabs.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import { ui5CloseScanner } from "../../../src/surfaces/fiori/page/popups.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

describe("the barcode scanner button", () => {
  const scan = (more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: "app--idScanningButton", text: "Scan", handlers: ["onClickScanningButton"], ...more });
  const judge = (action: Record<string, unknown>, facts: ControlFacts | undefined, ctx = {}) => {
    const a = normalizeAction(action);
    const r = assessAction(a, facts, ctx);
    return [r.risk, decide(off, a, r).run];
  };
  test("pressed, or Enter with the focus on it after a set: it opens the scanner, and runs under SAP_WRITE=off", () => {
    expect(judge({ do: "press", id: "idScanningButton" }, scan())).toEqual(["navigate", true]);
    expect(judge({ do: "key", key: "Enter" }, undefined, { focused: scan() })).toEqual(["navigate", true]);
    expect(judge({ do: "press", id: "idScanningButton" }, scan({ text: "Scan Barcode", handlers: ["onScan"] }))).toEqual(["navigate", true]);
  });
  test("a scan handler that also writes, a handler with no name, another text, or a dialog's Scan: still refused", () => {
    expect(judge({ do: "press", id: "b" }, scan({ handlers: ["onScanAndPost"] }))).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ handlers: ["(anonymous)"] }))).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ handlers: [] }))).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ text: "Scan and Post" }))).toEqual(["commit", false]);
    expect(judge({ do: "key", key: "Enter" }, undefined, { focused: scan({ handlers: ["onScanPostGoodsReceipt"] }) })).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ dialog: { type: "sap.m.Dialog", title: "Receive", text: "Scan" } }))).toEqual(["commit", false]);
  });
  test("only the scan rule decides: a scan handler with any word not known to only scan is refused", () => {
    for (const h of ["onScanReceive", "onScanPick", "onScanPutaway", "onScanGR", "onScanPay", "onScanCount", "onScanMove", "onScanAdd", "onScanAndAssign", "onScanConfirm", "onScanGoodsReceipt", "onScanUpdate", "onScanBook"]) {
      expect([h, ...judge({ do: "press", id: "b" }, scan({ handlers: [h] }))]).toEqual([h, "commit", false]);
      expect([h, ...judge({ do: "key", key: "Enter" }, undefined, { focused: scan({ handlers: [h] }) })]).toEqual([h, "commit", false]);
    }
    expect(judge({ do: "press", id: "b" }, scan({ handlers: ["onScanButtonPress", "onBarcodeScan"] }))).toEqual(["navigate", true]);
  });
});

describe('fiori: the "Scan a Barcode" dialog an Enter opened is closed (INV-01, INV-08, INV-09)', () => {
  test("after a key that opened it: closed, and the answer says so", async () => {
    const { d, keys, ran } = driver((name) => (name === "ui5PopupOpen" ? false : name === "ui5CloseScanner" ? "CLOSED" : undefined));
    const said = await d.act(normalizeAction({ do: "key", key: "Enter" }));
    expect(keys).toEqual(["Enter"]);
    expect(said).toContain('a "Scan a Barcode" dialog was open: closed, nothing scanned');
    expect(ran.map((r) => r.fn)).toContain("ui5CloseScanner");
  });
  test("a popup open before the key (the agent at work in the scanner, or any dialog) is left alone", async () => {
    const { d, ran } = driver((name) => (name === "ui5PopupOpen" ? true : name === "ui5CloseScanner" ? "CLOSED" : undefined));
    expect(await d.act(normalizeAction({ do: "key", key: "Enter" }))).not.toContain("Scan a Barcode");
    expect(ran.map((r) => r.fn)).not.toContain("ui5CloseScanner");
  });

  /** SAPUI5 in the page, as far as ui5CloseScanner reads it: the scanner dialog and the library. */
  type W = { window?: unknown };
  afterEach(() => {
    delete (globalThis as W).window;
  });
  function page(opts: { open?: boolean; close?: () => void; afterClose?: unknown[] }) {
    const dialog = { open: opts.open ?? true, isOpen: () => dialog.open, isA: (t: string) => t === "sap.m.Dialog", mEventRegistry: { afterClose: opts.afterClose ?? [{ fFunction: () => void 0 }] } };
    const closed: string[] = [];
    const scanner = { closeScanDialog: opts.close ?? (() => void ((dialog.open = false), closed.push("closed"))) };
    const El = { getElementById: (id: string) => (id === "sapNdcBarcodeScannerDialog" ? dialog : undefined) };
    (globalThis as W).window = {
      sap: { ui: { getCore: () => ({}), require: (n: string) => (n === "sap/ui/core/Element" ? El : n === "sap/ndc/BarcodeScanner" ? scanner : undefined) } },
    };
    return { dialog, closed };
  }
  test("closed with the library's closeScanDialog, which runs none of the app's code", () => {
    const p = page({});
    expect(ui5CloseScanner()).toBe("CLOSED");
    expect([p.closed, p.dialog.open]).toEqual([["closed"], false]);
  });
  test("kept when closing could run the app's scan handlers, or an app listens to the dialog closing", () => {
    // An SAPUI5 whose closeScanDialog hands the app a result ("cancelled").
    const handsResult = page({ close: () => void ((globalThis as unknown as { r: unknown }).r = { cancelled: true }) });
    expect(ui5CloseScanner()).toBe("KEPT");
    expect(handsResult.dialog.open).toBe(true);
    const app = page({ afterClose: [{ fFunction: () => void 0 }, { fFunction: function onScanClosed() {} }] });
    expect(ui5CloseScanner()).toBe("KEPT");
    expect(app.closed).toEqual([]);
    page({ open: false });
    expect(ui5CloseScanner()).toBe("NONE");
  });
});
