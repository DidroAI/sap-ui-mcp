/** The launchpad's shell: who is logged on, which app is open, open one, go back. Runs in the page. */
import type { C } from "./types.js";

/**
 * Opens a launchpad app by its intent ("#SalesOrder-manage"): sets the
 * launchpad's hash, as a bookmark of the app does. The page and its origin
 * stay; the launchpad asks before unsaved input is lost, as on any navigation.
 */
export function ui5Open(hash: string): "OK" | "SAME" | "NOSHELL" {
  const sap = (window as C).sap;
  let container: C = null;
  try {
    container = sap?.ui?.require?.("sap/ushell/Container") ?? sap?.ushell?.Container ?? null;
  } catch {
    /* no launchpad */
  }
  if (!container) return "NOSHELL";
  // An address that does not decode (a "%" alone) is compared as it is.
  const decoded = (h: string) => {
    try {
      return decodeURIComponent(h);
    } catch {
      return h;
    }
  };
  if (decoded(location.hash) === decoded(hash)) return "SAME";
  // Held as an action (ui5Idle's ACT_HOLD_MS).
  ((window as C).__sapMcpInput ??= { at: 0 }).at = Date.now();
  location.hash = hash;
  return "OK";
}

/**
 * The app the launchpad shows, and its address: its home page, else the component of the app (none for a Web GUI or
 * Web Dynpro start). `notOpened` compares two of these around an open.
 */
export function ui5CurrentApp(): CurrentApp {
  let home = false;
  let component: string | undefined;
  // Unsaved input the launchpad knows of (its dirty flag): not known is taken as some.
  let dirty = true;
  try {
    type App = { homePage?: boolean; componentInstance?: { getId?: () => string } };
    type Shell = { getService?: (n: string) => { getCurrentApplication?: () => App | undefined }; getDirtyFlag?: () => boolean };
    const container = (window as unknown as { sap?: { ushell?: { Container?: Shell } } }).sap?.ushell?.Container;
    const app = container?.getService?.("AppLifeCycle")?.getCurrentApplication?.();
    home = app?.homePage === true;
    const id = app?.componentInstance?.getId?.();
    if (typeof id === "string" && id) component = id;
    if (typeof container?.getDirtyFlag === "function") dirty = container.getDirtyFlag() === true;
  } catch {
    /* not known */
  }
  return { hash: location.hash, home, dirty, ...(component ? { component } : {}) };
}

export type CurrentApp = { hash: string; home: boolean; dirty: boolean; component?: string };

/**
 * Back in a launchpad: marks the shell's back button when it shows (the
 * driver clicks it). Without one: "HISTORY" when the tab has an earlier
 * launchpad page. When the page before this one in the tab's history is not
 * the launchpad (the app is the first page of the tab: what was there before
 * is about:blank or another site), neither the button nor the history is
 * used, both would leave SAP and lose the session: the home page is opened
 * ("HOME"), or nothing is done on the home page itself ("ATHOME").
 */
export async function ui5Back(attr: string): Promise<"BUTTON" | "HISTORY" | "HOME" | "ATHOME"> {
  const sap = (window as C).sap;
  let container: C = null;
  try {
    container = sap?.ui?.require?.("sap/ushell/Container") ?? sap?.ushell?.Container ?? null;
  } catch {
    /* no launchpad */
  }
  if (!container) return "HISTORY";
  for (const old of Array.from(document.querySelectorAll(`[${attr}]`))) old.removeAttribute(attr);
  // Does one step back in the tab's history leave the launchpad? The browser's own list of this tab's entries
  // says it (the Navigation API lists the entries of this site only: no entry before this one means that the
  // step back goes elsewhere). undefined when the browser has no such list.
  let leaves: boolean | undefined;
  try {
    const nav: C = (window as C).navigation;
    const entries: C[] = nav.entries();
    const prev = entries[nav.currentEntry.index - 1];
    if (!prev) leaves = true;
    else {
      const u = new URL(String(prev.url));
      leaves = u.origin !== location.origin || u.pathname !== location.pathname;
    }
  } catch {
    leaves = undefined;
  }
  const btn = document.getElementById("backBtn");
  const button = !!btn && btn.getBoundingClientRect().width > 0 && (btn as C).checkVisibility?.() !== false;
  if (leaves === undefined) {
    // No list of entries: the launchpad says whether this app is the first one it opened in this tab.
    try {
      // The timeout ends with the answer: a promise left pending holds UI5's autowaiter (ui5Info).
      const nav: C = await new Promise((done, fail) => {
        const t = setTimeout(() => done(null), 2000);
        Promise.resolve(container.getServiceAsync?.("CrossApplicationNavigation")).then(
          (v) => (clearTimeout(t), done(v)),
          (e) => (clearTimeout(t), fail(e)),
        );
      });
      leaves = ((await nav?.isInitialNavigationAsync?.()) ?? nav?.isInitialNavigation?.() ?? false) && !button;
    } catch {
      leaves = false;
    }
  }
  if (leaves) {
    if (/^#?(Shell-home)?$/.test(location.hash)) return "ATHOME";
    location.hash = "#Shell-home";
    return "HOME";
  }
  if (button && btn) {
    btn.setAttribute(attr, "1");
    return "BUTTON";
  }
  return "HISTORY";
}

export interface Ui5Info {
  ui5: boolean;
  version?: string;
  /** A launchpad (sap.ushell) runs in the page. */
  launchpad: boolean;
  user?: string;
  system?: string;
  client?: string;
  /** "#SalesOrder-manage" -> "SalesOrder-manage". */
  intent?: string;
  /** Fiori app id (F1873) or the component name of the app. */
  appId?: string;
  title: string;
  /** Where each fact came from, for the doctor and the report. */
  sources: Record<string, string>;
}

export async function ui5Info(): Promise<Ui5Info> {
  const w = window as C;
  const sap = w.sap;
  const out: Ui5Info = { ui5: !!sap?.ui?.getCore, launchpad: false, title: document.title, sources: {} };
  const set = (k: "user" | "system" | "client" | "appId", v: unknown, src: string) => {
    const s = typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
    if (s && !out[k]) {
      out[k] = s;
      out.sources[k] = src;
    }
  };
  // Its timeout ends with the answer: a promise left pending holds UI5's autowaiter (it waits on every pending promise
  // for up to 1,000 ms), and with it the next wait for UI5 (SAP-205).
  const within = <T>(p: Promise<T> | T, ms: number): Promise<T | undefined> =>
    new Promise<T | undefined>((done, fail) => {
      const t = setTimeout(() => done(undefined), ms);
      Promise.resolve(p).then(
        (v) => (clearTimeout(t), done(v)),
        (e) => (clearTimeout(t), fail(e)),
      );
    });
  const intent = /^#([A-Za-z0-9_]+-[A-Za-z0-9_]+)/.exec(location.hash)?.[1];
  if (intent) out.intent = intent;
  if (!out.ui5) {
    set("client", new URLSearchParams(location.search).get("sap-client"), "URL sap-client");
    return out;
  }
  try {
    out.version = String(sap.ui.version ?? sap.ui.getVersionInfo?.()?.version ?? "");
  } catch {
    /* optional */
  }
  let container: C = null;
  try {
    container = sap.ui.require?.("sap/ushell/Container") ?? sap.ushell?.Container ?? null;
  } catch {
    /* no launchpad */
  }
  if (container) {
    out.launchpad = true;
    try {
      set("user", container.getUser?.()?.getId?.(), "sap.ushell.Container.getUser().getId()");
    } catch {
      /* next */
    }
    try {
      const s = container.getLogonSystem?.();
      set("system", s?.getName?.(), "sap.ushell.Container.getLogonSystem().getName()");
      set("client", s?.getClient?.(), "sap.ushell.Container.getLogonSystem().getClient()");
    } catch {
      /* next */
    }
    try {
      const ui = (await within(container.getServiceAsync?.("UserInfo"), 2000)) as C;
      set("user", ui?.getId?.(), "UserInfo service getId()");
    } catch {
      /* next */
    }
    try {
      const life = (await within(container.getServiceAsync?.("AppLifeCycle"), 2000)) as C;
      const app = life?.getCurrentApplication?.();
      if (app && !app.homePage) {
        const ids = (await within(app.getTechnicalParameter?.("sap-fiori-id"), 2000)) as string[] | undefined;
        set("appId", ids?.[0], "AppLifeCycle sap-fiori-id");
        set("appId", app.componentInstance?.getManifestEntry?.("/sap.app/id"), "app manifest sap.app/id");
      }
    } catch {
      /* next */
    }
  }
  // The launchpad's start-up configuration names the system too.
  try {
    const sys = w["sap-ushell-config"]?.services?.Container?.adapter?.config;
    set("system", sys?.systemProperties?.SID ?? sys?.system, "sap-ushell-config system");
    set("client", sys?.systemProperties?.client ?? sys?.client, "sap-ushell-config client");
    set("user", sys?.id, "sap-ushell-config user id");
  } catch {
    /* next */
  }
  set("client", new URLSearchParams(location.search).get("sap-client"), "URL sap-client");
  if (!out.appId) {
    // A stand-alone app: the first component that is an application.
    try {
      const comps = Object.values(sap.ui.require?.("sap/ui/core/Component")?.registry?.all?.() ?? {}) as C[];
      const app = comps.find((c) => c.getManifestEntry?.("/sap.app/type") === "application" && !/^sap\.ushell/.test(c.getManifestEntry?.("/sap.app/id") ?? ""));
      set("appId", app?.getManifestEntry?.("/sap.app/id"), "component manifest sap.app/id");
    } catch {
      /* optional */
    }
  }
  return out;
}

/**
 * Is this page a logon page? Runs in the top frame, with or without UI5.
 * A logon page shows a password input and either carries the names SAP's
 * logon pages use (the ABAP system logon, the Fiori logon, SAP Identity
 * Authentication, the Java logon), or runs no app at all (no UI5 component,
 * no launchpad). A password field inside a running app is not a logon page:
 * the reader masks it and "set" refuses it.
 */
export function ui5Logon(): boolean {
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const passwords = Array.from(document.querySelectorAll("input[type='password']")).filter(shown);
  if (!passwords.length) return false;
  const known =
    "#LOGIN_FORM, #LOGIN_MAIN, #LOGIN_SUBMIT_BLOCK, #USERNAME_FIELD-inner, #PASSWORD_FIELD-inner, #LOGIN_LINK, #sap-user, #sap-password, [name='sap-user'], [name='sap-password'], form[name='loginForm'], form[name='logonForm'], #logOnForm, #logOnFormSubmit, [name='j_username'], [name='j_password'], #j_username, #j_password";
  if (document.querySelector(known)) return true;
  // biome-ignore lint/suspicious/noExplicitAny: UI5 globals
  const sap = (window as any).sap;
  if (!sap?.ui?.getCore) return true;
  try {
    if (sap.ui.require?.("sap/ushell/Container") ?? sap.ushell?.Container) return false;
    const comps = Object.values(sap.ui.require?.("sap/ui/core/Component")?.registry?.all?.() ?? {});
    return comps.length === 0;
  } catch {
    return true;
  }
}
