/**
 * Web Dynpro screens for the guard inventory (SAP-9, 2026-12-16): standard apps each lab system has, opened at their
 * first screen in their own tab. Steps go through assertSafeAction and the guard with writes off (capture.ts runWda).
 */
import type { AuditAction } from "./types.js";

export interface WdaScreenSpec {
  id: string;
  /** "s4" or "ecc": the corpus option of capture.ts. */
  system: "s4" | "ecc";
  title: string;
  /** The path under /sap/bc/webdynpro/: "sap/s_epm_fpm_po", "scmtms/fre_order". */
  path: string;
  config?: string;
  notes?: string;
  steps?: AuditAction[];
  fromPrev?: boolean;
  settleMs?: number;
}

const both = (id: string, title: string, path: string, extra: Partial<WdaScreenSpec> = {}): WdaScreenSpec[] => [
  { id: `s4-${id}`, system: "s4", title, path, ...extra },
  { id: `ecc-${id}`, system: "ecc", title, path, ...extra },
];

export const WDA_CORPUS: WdaScreenSpec[] = [
  ...both("epm-po", "EPM purchase orders (FPM search)", "sap/s_epm_fpm_po"),
  ...both("fpm-ovp-actions", "FPM test OVP, action types", "sap/fpm_test_ovp", { config: "FPM_TEST_OVP_ACTION_TYPES" }),
  ...both("fpm-gaf-dialog", "FPM test guided activity, dialogs", "sap/fpm_test_gaf_dialog"),
  ...both("wdr-popup-3", "WDR test popup with 3 buttons", "sap/wdr_test_popup_3_buttons"),
  ...both("wdr-ui-elements", "WDR test UI elements", "sap/wdr_test_ui_elements"),
  ...both("wdr-table", "WDR test table", "sap/wdr_test_table"),
  ...both("salv-wd-table", "SALV Web Dynpro test table", "sap/salv_wd_test_table_simple"),
  ...both("wd-flightlist", "Flight list demo", "sap/wdt_flightlist"),
  ...both("fpm-oif", "FPM test OIF", "sap/fpm_test_oif"),
  ...both("fpm-search", "FPM test search", "sap/fpm_test_search"),
  ...both("powl", "Personal object worklist", "sap/powl_easy"),
  ...both("wd-config", "Web Dynpro configuration (display start)", "sap/configure_component"),
  { id: "s4-tm-fre-order", system: "s4", title: "TM freight order, initial screen", path: "scmtms/fre_order" },
  { id: "s4-tm-fre-unit", system: "s4", title: "TM freight unit, initial screen", path: "scmtms/fre_unit" },
  { id: "s4-tm-pln", system: "s4", title: "TM transportation cockpit, selection", path: "scmtms/pln" },
  {
    id: "s4-tm-fre-order-display",
    system: "s4",
    title: "TM freight order 6100000050, displayed",
    path: "scmtms/fre_order",
    steps: [
      { do: "set", id: "fgl2_8f01efe3.1", value: "6100000050" },
      { do: "key", key: "Enter" },
    ],
    settleMs: 3000,
  },
  {
    id: "s4-tm-fre-unit-display",
    system: "s4",
    title: "TM freight unit 4100000150, displayed",
    path: "scmtms/fre_unit",
    steps: [
      { do: "set", id: "fgl2_8f01afe3.1", value: "4100000150" },
      { do: "key", key: "Enter" },
    ],
    settleMs: 3000,
  },
  { id: "s4-epm-po-go", system: "s4", title: "EPM purchase orders after Go", path: "sap/s_epm_fpm_po", steps: [{ do: "press", id: "fiori_go" }], settleMs: 2000 },
  { id: "s4-wdr-popup-3-open", system: "s4", title: "WDR test popup, popup open", path: "sap/wdr_test_popup_3_buttons", steps: [{ do: "press", id: "b1" }], settleMs: 1500 },
  { id: "ecc-wdr-popup-3-open", system: "ecc", title: "WDR test popup, popup open", path: "sap/wdr_test_popup_3_buttons", steps: [{ do: "press", id: "main/btn[0]" }], settleMs: 1500 },
  { id: "ecc-hress-menu", system: "ecc", title: "ESS overview", path: "sap/hress_a_menu" },
];
