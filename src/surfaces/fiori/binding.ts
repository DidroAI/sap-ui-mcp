/**
 * Where a Fiori control's value comes from (SAP-245), for replay --verify: read in the page from UI5, never changed,
 * nothing sent to SAP. The control's own value binding, else that of the field around it (a V2 SmartField around its
 * inner input, a V4 field whose inner control is bound to the field's own model): one property, by a path relative
 * to an object of an OData model of the page's origin. That object is then read by OData (record/odata-proof.ts).
 */
import type { ODataBinding } from "../../core/types.js";

/**
 * In the page: the binding of the control `id`, or why there is none to read; null when this frame has no such control
 * (another frame may). Self-contained (Playwright's evaluate sends its text alone).
 */
export function ui5Binding(id: string): ODataBinding | { why: string } | null {
  // biome-ignore lint/suspicious/noExplicitAny: page objects
  type C = any;
  const w = window as C;
  const sap = w.sap;
  if (!sap?.ui?.getCore) return null;
  const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
  let c: C;
  try {
    c = El?.getElementById ? El.getElementById(id) : sap.ui.getCore().byId(id);
  } catch {
    c = undefined;
  }
  if (!c) return null;
  /** The properties a field shows its value in. */
  const PROPS = ["value", "selectedKey", "selected", "text"];
  let why = "bound to no OData model";
  // The control, then the controls around it: a SmartField, an MDC field, a field wrapper.
  for (let i = 0; c && i < 4; i++, c = c.getParent?.()) {
    for (const p of PROPS) {
      let info: C;
      try {
        info = c.getBindingInfo?.(p);
      } catch {
        info = undefined;
      }
      if (!info) continue;
      const parts: C[] = Array.isArray(info.parts) && info.parts.length ? info.parts : [info];
      // A model of its own (a filter bar's, a field's "$field"): not the app's OData.
      const own = parts.filter((x) => !x?.model);
      if (!own.length) continue;
      if (parts.length > 1) {
        why = "shown from several properties";
        continue;
      }
      const path = String(own[0]?.path ?? "");
      if (!path) continue;
      if (path.startsWith("/")) {
        why = "bound to no object";
        continue;
      }
      if (path.includes("/")) return { why: `bound through a navigation (${path})` };
      let ctx: C;
      try {
        ctx = c.getBindingContext?.();
      } catch {
        ctx = undefined;
      }
      const m: C = ctx?.getModel?.();
      const v4 = !!m?.isA?.("sap.ui.model.odata.v4.ODataModel");
      const v2 = !!m?.isA?.("sap.ui.model.odata.v2.ODataModel") || !!m?.isA?.("sap.ui.model.odata.ODataModel");
      const url = v4 ? m.getServiceUrl?.() : v2 ? m.sServiceUrl : undefined;
      if (typeof url !== "string" || !url) return { why: "bound to no OData model" };
      let at: URL;
      try {
        at = new URL(url, location.href);
      } catch {
        return { why: "its OData service has no address" };
      }
      if (at.origin !== location.origin) return { why: "its OData service is at another origin than the page" };
      const object = String(ctx.getPath?.() ?? "");
      if (!object.startsWith("/")) return { why: "bound to no object" };
      return { service: at.pathname, path: object, property: path };
    }
  }
  return { why };
}
