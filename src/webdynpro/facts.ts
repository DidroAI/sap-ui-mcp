/**
 * What a Web Dynpro page says about itself: its application and
 * configuration, its title, its language and client, its popups, and
 * whether it is SAP's logon page. Runs in the page (`extractWdaFacts`), so
 * it uses nothing from outside itself.
 */

export interface WdaFacts {
  /** Lightspeed controls with Web Dynpro's hidden fields: a Web Dynpro screen. */
  wda: boolean;
  /** The application as the lists name it: "/SCMTMS/FRE_ORDER", "FPM_TEST_OVP"; "" when the page does not say. */
  app: string;
  /** The application configuration, "" when none. */
  config: string;
  /** The page header's title, else the document's. */
  title: string;
  /** sap-language of the address, else the page's language. */
  language: string;
  /** sap-client of the address, "" when it has none. */
  client: string;
  /** SAP's logon page (a password field in a logon form), or its question about the user's other logons. */
  logon: boolean;
  /** The titles of the popups on show, the top one last. */
  popups: string[];
}

/** Runs in the page. Reads, changes nothing. */
export function extractWdaFacts(): WdaFacts {
  const norm = (s: string | null | undefined) => (s ?? "").replace(/[\s ]+/g, " ").trim();
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    const s = getComputedStyle(e);
    return s.visibility !== "hidden" && s.display !== "none";
  };
  /** Entry `key` of an element's lsdata: strict JSON on S/4HANA ({"1":"x"}), JavaScript on older releases ({1:'x'}). */
  const lsValue = (e: Element | null, key: string): string => {
    const raw = e?.getAttribute("lsdata") ?? "";
    if (!raw) return "";
    try {
      const v = (JSON.parse(raw) as Record<string, unknown>)[key];
      return typeof v === "string" ? v : "";
    } catch {
      const m = new RegExp(`(?:^|[{,])\\s*["']?${key}["']?\\s*:\\s*'((?:[^'\\\\]|\\\\.)*)'`).exec(raw);
      return (m?.[1] ?? "").replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (_, c: string) => (c.length > 1 ? String.fromCharCode(Number.parseInt(c.slice(1), 16)) : c));
    }
  };
  const ls = !!document.querySelector("[lsdata]");
  const gui = !!document.querySelector("[id^='sysInfoAreaMenuItemSAPITS_']") || !!document.getElementById("ToolbarOkCode");
  const fesr = document.getElementById("fesrAppName") as HTMLInputElement | null;
  const wda = ls && !gui && (!!fesr || !!document.getElementById("sap-wd-secure-id"));
  const url = new URL(location.href);
  const q = (name: string) => {
    for (const [k, v] of url.searchParams) if (k.toLowerCase() === name) return v;
    return "";
  };
  // "<APP>~<CONFIG>" in FESR's field; else the address: /sap/bc/webdynpro/<namespace>/<app>, "sap" is no namespace.
  let [app = "", config = ""] = (fesr?.value ?? "").split("~");
  if (!app) {
    const m = /\/sap\/bc\/webdynpro\/([^/?#;]+)\/([^/?#;]+)/i.exec(url.pathname);
    if (m?.[1] && m[2]) {
      const ns = decodeURIComponent(m[1]).toUpperCase();
      const name = decodeURIComponent(m[2]).toUpperCase();
      app = ns === "SAP" ? name : `/${ns}/${name}`;
    }
  }
  config ||= q("sap-wd-configid");
  const header = Array.from(document.querySelectorAll("[ct=PHM]")).find(shown) ?? null;
  const title = norm(lsValue(header, "1")) || norm(document.title);
  const passwords = Array.from(document.querySelectorAll("input[type='password']")).filter(shown);
  const logonForm = !!document.querySelector("#sap-user, [name='sap-user'], [name='sap-password'], #sap-password, form[name='loginForm'], form[name='logonForm'], #LOGON_BUTTON, #LOGIN_FORM");
  // The question after a logon whether to end the user's other logons is the logon's too: the user answers it.
  const logon = (passwords.length > 0 && (logonForm || !wda)) || !!document.getElementById("SESSION_QUERY_CONTINUE_BUTTON");
  const popups = Array.from(document.querySelectorAll("[ct^=PW]:is([role=dialog],[role=alertdialog])"))
    .filter(shown)
    .map((d) => norm(d.querySelector("[id$='-header-title-txt'], [id$='-title']")?.textContent) || norm(d.getAttribute("aria-label")));
  return {
    wda,
    app: app.trim().toUpperCase(),
    config: config.trim().toUpperCase(),
    title,
    language: (q("sap-language") || document.documentElement.lang || "").toUpperCase(),
    client: /^\d{3}$/.test(q("sap-client")) ? q("sap-client") : "",
    logon,
    popups,
  };
}
