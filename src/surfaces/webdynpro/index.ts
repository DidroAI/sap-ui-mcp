/**
 * The Web Dynpro surface: Web Dynpro ABAP and FPM apps in their own Chrome
 * tab (SAP TM, MDG, SRM; /sap/bc/webdynpro/...).
 *
 * Which tabs are Web Dynpro is decided in one place, surfaces/browser/classify.ts. A
 * Web Dynpro app inside a Fiori launchpad (an iframe) belongs to the Fiori
 * surface, which reads it with the `...InFrame` functions of driver.ts.
 *
 * The session's `transaction` is the Web Dynpro application
 * ("/SCMTMS/FRE_ORDER"): SAP_ALLOW_TCODES and SAP_BLOCK_TCODES judge it as a
 * transaction.
 */
import { chromeAttached, chromeDoctor, chromeTabs, noSessionHint, sapTabs, stillOwned } from "../browser/chrome.js";
import type { DiscoverOptions, SessionInfo, Surface } from "../../core/types.js";
import { describeWda, WebDynproDriver, wdaFacts } from "./driver.js";

export { assessWda } from "./assess.js";
export { wdaRead, webdynproActInFrame, webdynproAppInFrame, webdynproAssessInFrame, webdynproHas, webdynproLookInFrame, webdynproPopupInFrame, webdynproSystemInFrame, WebDynproDriver } from "./driver.js";

type Env = Record<string, string | undefined>;

/** The Web Dynpro tabs among the open tabs (the classifier's answer), with their session facts. */
async function discover(env: Env, options: DiscoverOptions = {}): Promise<SessionInfo[]> {
  const mine = (await sapTabs(env, options)).filter((t) => t.owner === "webdynpro");
  return Promise.all(
    mine.map(async ({ tab }) => {
      const info = await describeWda(tab.page, `chrome:${tab.id}`, await wdaFacts(tab.page.mainFrame()));
      if (tab.openerId) info.openerSession = `chrome:${tab.openerId}`;
      return info;
    }),
  );
}

export function webdynproSurface(env: Env): Surface {
  return {
    name: "webdynpro",
    discover: (options) => discover(env, options),
    open: async (session) => {
      const tab = (await chromeTabs(env)).find((t) => `chrome:${t.id}` === session.id);
      if (!tab) throw new Error(`${session.where} is not open any more. Call sap_sessions to list the open sessions.`);
      if (!(await stillOwned(tab.page, "webdynpro", env))) throw new Error(`${session.where} is no longer a Web Dynpro session. Call sap_sessions to list the open sessions.`);
      return new WebDynproDriver(session, tab.page, env);
    },
    doctor: async () => {
      const checks = await chromeDoctor(env);
      // No browser connected (the SAP window is not open yet): nothing to read, and doctor opens nothing.
      if (checks.some((c) => !c.ok) || !chromeAttached()) return checks;
      const found = await discover(env).catch(() => []);
      const what = ({ system, client, transaction }: SessionInfo) => [system ? `${system}${client ? ` (${client})` : ""}` : client ? `client ${client}` : "", transaction].filter(Boolean).join(" ") || "no app";
      if (found.length) checks.push({ ok: true, check: "Web Dynpro", detail: found.map((x) => `${x.where}: ${what(x)}`).join("; ") });
      return checks;
    },
    whenEmpty: () => noSessionHint(env),
  };
}
