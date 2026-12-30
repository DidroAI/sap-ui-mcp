/** The export targets of a recorded test. Each is a pure function from the test to a file's text. */
import { type CodeLang, masker } from "../../core/mask.js";
import { maskTest, type SapTest } from "../../screen/format.js";
import { exportCalm } from "./calm.js";
import { exportGherkin } from "./gherkin.js";
import { exportPlaywright } from "./playwright.js";
import { exportSapTs } from "./sap-ts.js";
import { exportVbs } from "./vbs.js";

export const TARGETS = {
  calm: { suffix: ".calm.json", what: "SAP Cloud ALM manual test case, as the input of a Cloud ALM MCP server's calm_create_test_case tool", run: exportCalm, lang: "json" },
  vbs: { suffix: ".vbs", what: "SAP GUI scripting (VBScript), for SAP GUI for Windows", run: exportVbs, lang: "vbs" },
  playwright: { suffix: ".spec.ts", what: "Playwright test for Web GUI (@playwright/test)", run: (t: SapTest) => exportPlaywright(t), lang: "ts" },
  "playwright-sap": { suffix: ".psap.spec.ts", what: "Playwright test with playwright-sap's locateSID", run: (t: SapTest) => exportPlaywright(t, { flavor: "playwright-sap" }), lang: "ts" },
  "sap-ts": { suffix: ".sap.ts", what: "test for this package's own runner (sap-ui-automation/test), written with its scripting API", run: (t: SapTest) => exportSapTs(t), lang: "ts" },
  gherkin: { suffix: ".feature", what: "Gherkin feature (Given / When / Then step list)", run: exportGherkin, lang: "gherkin" },
} as const satisfies Record<string, { suffix: string; what: string; run: (t: SapTest) => string; lang: CodeLang }>;

/** @experimental */
export type Target = keyof typeof TARGETS;
/** @experimental */
export const TARGET_NAMES = Object.keys(TARGETS) as Target[];

/** @experimental */
export function exportTest(test: SapTest, to: string): { text: string; suffix: string; lang: CodeLang } {
  const target = TARGETS[to as Target];
  if (!target) throw new Error(`Unknown export target "${to}". Use one of: ${TARGET_NAMES.join(", ")}.`);
  // SAP_MASK_FIELDS: a recording written before the list still exports no listed value, and asks for each (maskTest).
  // A last pass over the code's strings and comments only: its names, numbers and import paths stay, so it still runs.
  return { text: masker().maskCode(target.run(maskTest(test)), target.lang, true), suffix: target.suffix, lang: target.lang };
}

export { exportCalm, toCalm } from "./calm.js";
export { exportGherkin } from "./gherkin.js";
export { exportPlaywright } from "./playwright.js";
export { exportSapTs } from "./sap-ts.js";
export { exportVbs } from "./vbs.js";
