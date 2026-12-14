/**
 * What a Web Dynpro page says about itself: its application and
 * configuration, its title, its language, client and system, and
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
  /**
   * The system ID in the page's form action (sap-contextid "SID:ANON:<host>_<SID>_<nn>:<session>"; only the SID is
   * read): "" when the page has none, its forms disagree, or it is a logon page.
   */
  system: string;
  /** SAP's logon page (a password field in a logon form), or its question about the user's other logons. */
  logon: boolean;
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
  // The system this page's session runs on, from sap-contextid in its form's action, a form of this page's own origin
  // (the instance name ends in _<SID>_<nn>; the host before it may hold underscores). The session part is never kept.
  const sids = new Set<string>();
  if (!logon) {
    const forms = Array.from(document.forms);
    const ssr = forms.filter((f) => f.id === "sap.client.SsrClient.form");
    for (const form of ssr.length ? ssr : forms) {
      const action = form.getAttribute("action") ?? "";
      const raw = /[?&;]sap-contextid=([^&#;]*)/i.exec(action)?.[1];
      if (!raw) continue;
      try {
        if (new URL(action, location.href).origin !== location.origin) continue;
        let id = raw;
        for (let i = 0; i < 3 && !id.includes(":"); i++) id = decodeURIComponent(id);
        const [kind = "", , instance = ""] = id.split(":");
        const m = /^.+_([A-Z][A-Z0-9]{2})_\d{2}$/.exec(instance);
        sids.add(kind === "SID" && m?.[1] ? m[1] : "");
      } catch {
        sids.add("");
      }
    }
  }
  return {
    wda,
    app: app.trim().toUpperCase(),
    config: config.trim().toUpperCase(),
    title,
    language: (q("sap-language") || document.documentElement.lang || "").toUpperCase(),
    client: /^\d{3}$/.test(q("sap-client")) ? q("sap-client") : "",
    system: sids.size === 1 ? ([...sids][0] ?? "") : "",
    logon,
  };
}
