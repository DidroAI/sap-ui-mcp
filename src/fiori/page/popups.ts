/** Dialogs and popovers on top of the page. Runs in the page. */
import type { C } from "./types.js";

/**
 * Closes SAPUI5's own barcode scanner dialog (sap.ndc.BarcodeScanner, "Scan a Barcode"), which an Enter on a Scan
 * button next to a field opens (bench 2026-12-06: INV-01, INV-08, INV-09). The tab has no camera; the dialog only
 * asks for a barcode. Closed with the library's closeScanDialog, as its Cancel button does: that runs none of the app's
 * code (its scan handlers, reached through "/callBackHandler" of the library's model, get no result and no
 * "cancelled"). "KEPT" when that is not certain in this SAPUI5 (closeScanDialog or the dialog's afterClose mentions
 * either, or an app listens to afterClose); "NONE" when no such dialog is open. Runs in the browser.
 */
export function ui5CloseScanner(): "NONE" | "CLOSED" | "KEPT" {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return "NONE";
  try {
    const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
    const dialog: C = El?.getElementById?.("sapNdcBarcodeScannerDialog") ?? sap.ui.getCore().byId?.("sapNdcBarcodeScannerDialog");
    if (!dialog?.isOpen?.()) return "NONE";
    const scanner: C = sap.ui.require?.("sap/ndc/BarcodeScanner");
    const close = scanner?.closeScanDialog;
    if (typeof close !== "function" || !dialog.isA?.("sap.m.Dialog")) return "KEPT";
    const runsApp = (f: unknown) => /callBackHandler|cancelled|onFn(Success|Fail)/.test(String(f));
    const after: C[] = dialog.mEventRegistry?.afterClose ?? [];
    if (runsApp(close) || after.length > 1 || after.some((l: C) => runsApp(l?.fFunction))) return "KEPT";
    close.call(scanner);
    return El?.getElementById?.("sapNdcBarcodeScannerDialog")?.isOpen?.() ? "KEPT" : "CLOSED";
  } catch {
    return "KEPT";
  }
}

/** Does SAP Companion's tour lie over the page (ui5Look's NOTE)? Runs in the browser. */
export function companionTour(): boolean {
  return Array.from(document.querySelectorAll(".help4-control-lightbox")).some((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
  });
}

/** Is a dialog or a popover open in this frame? Runs in the browser. */
export function ui5PopupOpen(): boolean {
  const sap = (window as C).sap;
  try {
    const im: C = sap?.ui?.require?.("sap/m/InstanceManager");
    return !!im && ((im.getOpenDialogs?.() ?? []).length > 0 || (im.getOpenPopovers?.() ?? []).length > 0);
  } catch {
    return false;
  }
}

/**
 * Whether `el` is inside the popup on top (the open dialog or popover drawn highest): then no popup covers it. False
 * when no popup is open or the top one does not hold it. Runs in the browser, on the element the action marked.
 */
export function ui5InTopPopup(el: Element): boolean {
  const sap = (window as C).sap;
  try {
    const im: C = sap?.ui?.require?.("sap/m/InstanceManager");
    const open: C[] = [...(im?.getOpenDialogs?.() ?? []), ...(im?.getOpenPopovers?.() ?? [])];
    let top: Element | null = null;
    let z = Number.NEGATIVE_INFINITY;
    for (const p of open) {
      const d: Element | null = p?.getDomRef?.() ?? null;
      if (!d) continue;
      // UI5 sets the z-index on the popup's own element; a later popup with the same one is drawn above.
      const zi = Number.parseInt(getComputedStyle(d).zIndex, 10);
      const at = Number.isNaN(zi) ? 0 : zi;
      if (at >= z) {
        z = at;
        top = d;
      }
    }
    return !!top && top.contains(el);
  } catch {
    return false;
  }
}
