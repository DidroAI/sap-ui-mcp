/**
 * How far a route is from a first verified read, for `doctor` and `setup`.
 * A route is the way the server reaches SAP: the SAP window it starts, your
 * own Chrome over CDP, the Chrome extension, or SAP GUI scripting. Each route
 * is at one of four stages, and each stage has one next action:
 *
 *   1 installed            the server cannot reach the browser or SAP GUI yet
 *   2 waiting for sign-in  it reaches them, but no logged-on SAP screen is there
 *                          (none open, one at its logon, one whose session ended)
 *   3 attached             it holds a logged-on session, but reading its screen failed
 *   4 first screen read    a real read returned the screen's transaction and title
 *
 * The probe opens nothing (no SAP window, no Chrome) and never logs on. With
 * `quick` (setup) it also asks and waits for nothing: a route that would have
 * to (your Chrome asks "Allow remote debugging?", the extension may take 30 s
 * to wake) stays at installed, and doctor finds out the rest.
 *
 * The DIAG network reader is not a route here yet: its router (with a
 * lifetime of its own since PR #47) is not probed, so doctor shows its
 * own checks for it instead.
 */
import { chromeTabs, disconnectChrome, extensionMode } from "../surfaces/browser/chrome.js";
import { allowedOrigins, classify, isLaunchpadUrl, originAllowed, tabSigns } from "../surfaces/browser/classify.js";
import { STORE_URL } from "../surfaces/browser/extension/native.js";
import { inspectAddress } from "../surfaces/browser/inspect.js";
import { browserMode, chromeHeadless, INSTALL_BROWSER, sapWindowStatus } from "../surfaces/browser/launch.js";
import { ORIGIN, originOf, type Policy, policyFromEnv, systemAllowed, unnamedLaunchpad } from "../guard/guard.js";
import { type DoctorCheck, NotOpenYet, type SessionInfo, type Surface } from "../core/types.js";
import { isLogonScreen } from "../guard/words.js";
import { fioriSurface } from "../surfaces/fiori/index.js";
import { sapguiSurface } from "../surfaces/sapgui/index.js";
import { webguiSurface } from "../surfaces/webgui/index.js";
import { webdynproSurface } from "../surfaces/webdynpro/index.js";
import { type Style, style } from "./style.js";

type Env = Record<string, string | undefined>;

export type RouteId = "launch" | "attach" | "extension" | "scripting";
export const STAGES = ["installed", "waiting for sign-in", "attached", "first screen read"] as const;
export type Stage = 1 | 2 | 3 | 4;

export interface RouteState {
  route: RouteId;
  /** "SAP window": which route, in a few words. */
  label: string;
  stage: Stage;
  /** What was found, one short clause: the screen read, the tab at its logon, what failed. */
  found?: string;
  /** The doctor check that says why (its fix is `next`): doctor names it instead of saying `found` again. */
  check?: string;
  /** The one thing to do next. */
  next: string;
  /** Time to the first screen read, in milliseconds (stage 4). */
  ms?: number;
}

const PACKAGE = "sap-ui-automation";
export const ASK_AGENT = "Ask your agent to look at your SAP screen.";
export const PAIR_STEP = `In Chrome or Edge: add the extension (${STORE_URL}; in Edge, first turn on Allow extensions from other stores at edge://extensions), click its icon, Pair, and add your SAP systems.`;
const READ_TIMEOUT_MS = 20_000;
/** At most this many sessions are read, the first ones listed (the one the user is in comes first). */
const MAX_READS = 4;

/**
 * Checks that say the server does not reach the browser or SAP GUI at all (src/surfaces/browser/chrome.ts,
 * src/surfaces/browser/extension/index.ts, src/surfaces/sapgui/doctor.ts): when one failed, the route is at installed
 * and its fix is the next action. Others (the extension's helper, SAP GUI's notices) do not keep a read from working.
 */
const REACH_CHECKS = new Set(["Browser", "Chrome", "Chrome extension", "PowerShell may run the host", "PowerShell host", "SAP GUI is running", "Scripting is on in SAP GUI"]);
/**
 * Checks whose fix is the step to a session the route can see: the extension shows only tabs of the
 * systems it knows; nobody can log on in a headless SAP window without SAP_CHROME_INSPECT.
 */
const SIGN_IN_CHECKS = new Set(["SAP systems", "SAP window logon"]);
/** Checks that say why the sessions could not be listed (the SAP system does not allow scripting). */
const LIST_CHECKS = new Set(["Scripting is allowed on the SAP system"]);
const CDP_STEP = "Start the Chrome at SAP_CHROME_CDP with --remote-debugging-port and --user-data-dir, or unset SAP_CHROME_CDP.";

/** The browser route the environment selects; `extension`: setup --extension, whatever the environment says. */
export function browserRoute(env: Env, extension = false): RouteId {
  if (extension) return "extension";
  if (env.SAP_CHROME_CDP?.trim()) return "attach";
  if (extensionMode(env)) return "extension";
  try {
    return browserMode(env) === "attach" ? "attach" : "launch";
  } catch {
    return "launch"; // a SAP_BROWSER the server refuses: probeRoute says so
  }
}

export function routeLabel(route: RouteId, env: Env): string {
  if (route === "launch") return "SAP window";
  if (route === "extension") return "Chrome extension";
  if (route === "scripting") return "SAP GUI scripting";
  return env.SAP_CHROME_CDP?.trim() ? "Chrome at SAP_CHROME_CDP" : "Your Chrome";
}

/** The user picked a browser route: setup --extension (doctor --extension), SAP_BROWSER or SAP_CHROME_CDP. */
export const browserChosen = (env: Env, extension = false): boolean => extension || !!env.SAP_BROWSER?.trim() || !!env.SAP_CHROME_CDP?.trim();

/** The routes these surfaces serve: the browser's first when the user picked it, else SAP GUI scripting (Windows) first. */
export function routesOf(surfaces: Surface[], env: Env, extension = false): RouteId[] {
  const out: RouteId[] = [];
  if (surfaces.some((s) => s.name === "sapgui" && !s.method)) out.push("scripting");
  if (surfaces.some((s) => s.name === "webgui" || s.name === "webdynpro" || s.name === "fiori")) out.push(browserRoute(env, extension));
  return browserChosen(env, extension) ? out.reverse() : out;
}

/** The surfaces a route reads through. */
export const surfacesOf = (route: RouteId, surfaces: Surface[]): Surface[] => surfaces.filter((s) => (route === "scripting" ? s.name === "sapgui" && !s.method : s.name === "webgui" || s.name === "webdynpro" || s.name === "fiori"));

/** A sentence that ends with a period and starts with a capital. */
function sentence(text: string): string {
  const t = text.trim().replace(/[.;:,]+$/, "");
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`;
}

/** The first sentence of an error, what went wrong, for `found`: never cut inside quoted page text or parentheses. */
function firstSentence(text: string): string {
  for (const m of text.matchAll(/\. /g)) {
    const before = text.slice(0, m.index);
    const open = (before.match(/\(/g) ?? []).length - (before.match(/\)/g) ?? []).length;
    if ((before.match(/"/g) ?? []).length % 2 === 0 && open <= 0) return before;
  }
  return text.replace(/\.$/, "");
}

/** What to do about a failed check: its fix, else the instruction after the colon of its detail. */
function checkStep(c: DoctorCheck): string {
  if (c.check === "SAP GUI is running") return "Start SAP Logon.";
  if (c.fix) return sentence(c.fix);
  const at = c.detail.indexOf(": ");
  return sentence(at > 0 ? c.detail.slice(at + 2) : c.detail);
}

/** An error that says what is wrong, then what to do: the two apart; one with no step gets the route's. */
function errorStep(route: RouteId, env: Env, message: string): { found: string; next: string } {
  const found = firstSentence(message);
  const rest = message.slice(found.length).replace(/^\.\s*/, "");
  if (rest) return { found, next: sentence(rest) };
  if (route === "attach" && env.SAP_CHROME_CDP?.trim()) return { found, next: CDP_STEP };
  return { found, next: sentence(message) };
}

/**
 * What a failed check found, as a clause that stands on its own (setup prints it without the check):
 * "SAP GUI is not running", not "SAP GUI is running: no". Without a fix, the instruction checkStep took is left out.
 */
function checkFound(c: DoctorCheck): string {
  const at = c.detail.indexOf(": ");
  const d = c.fix || at < 0 ? firstSentence(c.detail) : c.detail.slice(0, at);
  if (c.check === "SAP GUI is running") return "SAP GUI is not running";
  if (c.check === "SAP systems") return "no SAP system is registered in the extension";
  if (c.check === "PowerShell host") return `the PowerShell host does not start: ${d}`;
  if (c.check === "Scripting is on in SAP GUI" && d.startsWith("no, it is off")) return `scripting is off in SAP GUI${d.slice("no, it is off".length)}`;
  return d.replace(/^no, /, "");
}

/**
 * A headless SAP window (SAP_CHROME_HEADLESS=on) has no window to log on in: the user logs on through
 * chrome://inspect, at the port of SAP_CHROME_INSPECT, which the MCP server relays while it runs.
 */
function inspectAt(route: RouteId, env: Env): string | undefined {
  if (route !== "launch") return undefined;
  try {
    const a = chromeHeadless(env) ? inspectAddress(env) : undefined;
    return a ? `localhost:${a.port}` : undefined;
  } catch {
    return undefined;
  }
}

/** " through chrome://inspect (…)" for a headless SAP window, else "". */
const via = (route: RouteId, env: Env) => {
  const at = inspectAt(route, env);
  return at ? ` through chrome://inspect (${at}, while the MCP server runs)` : "";
};

/** Where to log on, by route. */
function signInStep(route: RouteId, env: Env): string {
  const at = inspectAt(route, env);
  if (at) return `While the MCP server runs, open chrome://inspect in your own Chrome (edge://inspect in Edge), add ${at} (or the host port you published) under Discover network targets, click inspect under the SAP window's page, open your SAP address there and log on.`;
  if (route === "launch") return "Open your SAP address (Web GUI or Fiori launchpad) in the SAP window and log on.";
  if (route === "attach") return `Open your SAP address (Web GUI or Fiori launchpad) in ${env.SAP_CHROME_CDP?.trim() ? "the Chrome at SAP_CHROME_CDP" : "your Chrome"} and log on.`;
  if (route === "extension") return "Open a SAP system the extension knows in your browser and log on (to add one: its icon, Add This SAP Page).";
  return "Log on to a system in SAP Logon.";
}

/** A route that cannot be reached without asking or waiting, in quick mode: what the user does first. */
function firstStep(route: RouteId): string {
  if (route === "extension") return PAIR_STEP;
  return `Run npx -y ${PACKAGE} doctor; click Allow when the browser asks.`;
}

export interface ScreenRead {
  /** ended: the SAP session in the tab ended (logged off, timed out); the user logs on again. */
  kind: "read" | "logon" | "ended" | "unread";
  transaction?: string;
  title?: string;
  /** unread: why not, in a few words. */
  why?: string;
}

/**
 * What one look (compact) at a session shows: a screen with its transaction and title, SAP's logon
 * screen, or a screen that does not say what it is. SAP GUI and Web GUI views start with
 * `TRANSACTION x  PROGRAM y  SCREEN z` and a `WINDOW wnd[0]  "title"` line; Fiori's with `FIORI <app>`
 * and a `PAGE <title>` line.
 */
export function readOf(view: string, info: Pick<SessionInfo, "title">): ScreenRead {
  const lines = view.split("\n");
  const head = lines[0] ?? "";
  const note = lines.find((l) => l.startsWith("NOTE "))?.slice(5);
  const gui = /^TRANSACTION (\S*)\s+PROGRAM (\S*)\s+SCREEN (\S*)/.exec(head);
  if (gui) {
    const [, transaction = "", program = "", screen = ""] = gui;
    if (isLogonScreen(program, screen) || /SAP logon screen/.test(note ?? "")) return { kind: "logon" };
    if (note?.startsWith("The SAP session in this tab has ended")) return { kind: "ended" };
    const title = lines.map((l) => /^WINDOW wnd\[0\]\s+"(.*)"/.exec(l)?.[1]).find((t) => t !== undefined) ?? info.title ?? "";
    if (transaction && title) return { kind: "read", transaction, title };
    return { kind: "unread", why: note ? firstSentence(note) : transaction ? "the screen has no title" : "the screen shows no transaction" };
  }
  if (/^FIORI\b/.test(head)) {
    const pending = lines.find((l) => l.startsWith("[This tab is at a launchpad address"));
    if (head.includes("(no launchpad in this tab)")) {
      if (/asks for a password/.test(pending ?? "")) return { kind: "logon" };
      return { kind: "unread", why: /, but (.*?)\. /.exec(pending ?? "")?.[1] ?? "no launchpad in this tab" };
    }
    const app = head.split(/ {2,}/)[1] ?? "";
    const transaction = /^(system|client|user) /.test(app) ? "" : app;
    const title = (lines.map((l) => /^PAGE (.*)/.exec(l)?.[1]).find(Boolean) ?? info.title ?? "").replace(/\s*\(#[^)]*\)$/, "");
    if (transaction && title) return { kind: "read", transaction, title };
    return { kind: "unread", why: transaction ? "the page has no title" : "the launchpad shows no app" };
  }
  const wda = /^WEBDYNPRO (\S+)/.exec(head);
  if (wda) {
    if (/SAP logon page/.test(note ?? "")) return { kind: "logon" };
    const app = wda[1] === "?" ? "" : (wda[1] ?? "");
    const title = lines.map((l) => /^WINDOW main\s+"(.*)"/.exec(l)?.[1]).find((t) => t !== undefined) ?? info.title ?? "";
    if (app && title) return { kind: "read", transaction: app, title };
    return { kind: "unread", why: app ? "the page has no title" : "the page does not name its Web Dynpro app" };
  }
  return { kind: "unread", why: "the view does not name a transaction" };
}

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

export interface ProbeOptions {
  env: Env;
  /** Doctor's checks of the route's surfaces, when it ran them: a failed one that keeps the route from SAP gives the next action. */
  checks?: DoctorCheck[];
  /** Setup: ask nothing and wait for nothing. */
  quick?: boolean;
  /** Milliseconds already spent on this route (doctor's checks reach Chrome first): counted into the time to the first read. */
  spentMs?: number;
  /** Is Chrome installed, does the SAP window run (tests replace it). */
  windowStatus?: (env: Env) => Promise<{ exe?: string; problem?: string }>;
  /** With SAP_ALLOW_ORIGINS: the origins of SAP tabs it leaves out (tests replace it). */
  outsideOrigins?: (env: Env) => Promise<string[]>;
  now?: () => number;
}

/** How far `route` is, through these surfaces (all of them: the route's own are picked). */
export async function probeRoute(route: RouteId, surfaces: Surface[], o: ProbeOptions): Promise<RouteState> {
  const now = o.now ?? Date.now;
  const start = now() - (o.spentMs ?? 0);
  const label = routeLabel(route, o.env);
  const at = (stage: Stage, next: string, found?: string, ms?: number): RouteState => ({ route, label, stage, next, ...(found ? { found } : {}), ...(ms !== undefined ? { ms } : {}) });
  /** At a stage because of a check: its fix is the step, doctor shows the check. */
  const by = (stage: Stage, c: DoctorCheck): RouteState => ({ ...at(stage, checkStep(c), checkFound(c)), check: c.check });

  let policy: Policy;
  try {
    policy = policyFromEnv(o.env);
    if (route !== "scripting") browserMode(o.env);
    // The SAP window's own settings: a headless one needs a valid SAP_CHROME_INSPECT to be logged on in.
    if (route === "launch" && chromeHeadless(o.env)) inspectAddress(o.env);
  } catch (e) {
    return at(1, sentence(`Fix the setting: ${(e as Error).message}`), "the server does not start with this setting");
  }
  const mine = surfacesOf(route, surfaces);
  let checks = o.checks;
  // Setup has no doctor checks: SAP GUI's own tell whether SAP GUI runs, which its session list does not.
  if (!checks && route === "scripting") checks = (await Promise.all(mine.map((s) => s.doctor().catch((e: Error) => [{ ok: false, check: "PowerShell host", detail: e.message }])))).flat();
  const blocked = (checks ?? []).find((c) => !c.ok && REACH_CHECKS.has(c.check));
  if (blocked) return by(1, blocked);
  if (o.quick && (route === "extension" || (route === "attach" && !o.env.SAP_CHROME_CDP?.trim()))) return at(1, firstStep(route));

  // 1. Reach the browser or SAP GUI, and list its sessions; nothing is opened.
  const listed = await Promise.allSettled(mine.map((s) => s.discover({ quiet: true })));
  const failures = listed.flatMap((r) => (r.status === "rejected" ? [r.reason as Error] : []));
  if (failures.length === listed.length) {
    if (route === "launch" && failures.some((e) => e instanceof NotOpenYet)) {
      const status = await (o.windowStatus ?? sapWindowStatus)(o.env).catch(() => ({}) as { exe?: string; problem?: string });
      if (!status.exe) {
        const e = errorStep(route, o.env, status.problem ?? `No Chrome or Edge was found. ${INSTALL_BROWSER}`);
        return at(1, e.next, e.found);
      }
      return { ...at(1, `Run npx -y ${PACKAGE} browser: it opens the SAP window.`, "the SAP window is not open"), check: "SAP window" };
    }
    const listing = (checks ?? []).find((c) => !c.ok && LIST_CHECKS.has(c.check));
    if (listing) return by(1, listing);
    const e = errorStep(route, o.env, failures[0]?.message ?? "No answer.");
    return at(1, e.next, e.found);
  }
  const sessions = listed.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const allowed = sessions.filter((s) => systemAllowed(policy, s));

  // 2. No session of a system the server may touch: the user logs on.
  if (!allowed.length) {
    if (sessions.length) {
      // A session that names no system (a cloud launchpad) is allowed by its origin (origin:https://host).
      const systems = [...new Set(sessions.map((x) => (x.system ? `${x.system}${x.client ? `/${x.client}` : ""}` : unnamedLaunchpad(x) ? `${ORIGIN}${originOf(x)}` : "")).filter(Boolean))];
      const add = systems.length ? `add ${systems.join(", ")} to SAP_ALLOW_SYSTEMS` : "add their system to SAP_ALLOW_SYSTEMS";
      return at(2, `Log on to ${policy.allowSystems.join(", ")} (SAP_ALLOW_SYSTEMS), or ${add}.`, `${sessions.length} session(s), none of a system in SAP_ALLOW_SYSTEMS`);
    }
    const origins = route === "scripting" ? undefined : allowedOrigins(o.env);
    if (origins) {
      // Discovery looks only at these origins: SAP tabs elsewhere are not "no SAP tab".
      const outside = await (o.outsideOrigins ?? sapTabsOutside)(o.env).catch(() => []);
      if (outside.length) return at(2, `Add ${outside.join(", ")} to SAP_ALLOW_ORIGINS, or log on to SAP at ${origins.join(", ")}.`, `SAP tabs at ${outside.join(", ")}, outside SAP_ALLOW_ORIGINS`);
      return at(2, `Open SAP at ${origins.join(", ")} and log on, or add your SAP address's origin to SAP_ALLOW_ORIGINS.`, `no SAP tab at ${origins.join(", ")} (SAP_ALLOW_ORIGINS)`);
    }
    const known = (checks ?? []).find((c) => !c.ok && SIGN_IN_CHECKS.has(c.check));
    if (known) return by(2, known);
    return at(2, signInStep(route, o.env), route === "scripting" ? "SAP GUI runs, no system is logged on" : route === "launch" ? "no SAP tab in the SAP window" : "no SAP tab");
  }

  // 3. Read the screen of each session in turn, until one names its transaction and title.
  let logon: { info: SessionInfo; ended: boolean } | undefined;
  let unread: { info: SessionInfo; why: string } | undefined;
  for (const info of allowed.slice(0, MAX_READS)) {
    const surface = mine.find((s) => s.name === info.surface && s.method === info.method) ?? mine.find((s) => s.name === info.surface);
    if (!surface) continue;
    let view: string;
    let fresh = info;
    try {
      // As the agent's first look goes (session/registry.ts): open the session, check it is still there, read it.
      const driver = await within(surface.open(info), READ_TIMEOUT_MS, info.where);
      try {
        fresh = await within(driver.refresh(), READ_TIMEOUT_MS, info.where);
        view = await within(driver.look({ compact: true }), READ_TIMEOUT_MS, info.where);
      } finally {
        await driver.close().catch(() => {});
      }
    } catch (e) {
      const message = (e as Error).message;
      // A launchpad whose logon expired says so (surfaces/fiori/session.ts FIORI_LOGGED_OFF): the user logs on again.
      if (/not logged on to SAP any more/.test(message)) logon ??= { info, ended: true };
      else unread ??= { info, why: firstSentence(message) };
      continue;
    }
    const r = readOf(view, fresh);
    if (r.kind === "read") {
      const system = fresh.system ? ` on ${fresh.system}${fresh.client ? `/${fresh.client}` : ""}` : "";
      return at(4, ASK_AGENT, `${r.transaction} "${r.title}"${system}`, Math.max(0, now() - start));
    }
    if (r.kind === "logon" || r.kind === "ended") logon ??= { info, ended: r.kind === "ended" };
    else unread ??= { info, why: r.why ?? "" };
  }
  if (unread)
    return at(
      3,
      // The step names the tab or session: setup prints it under Next, away from the route's line.
      route === "scripting" ? `Bring ${unread.info.where} to a screen with a transaction (no dialog in front), then run doctor again.` : `Bring ${unread.info.where} to a SAP screen (a transaction open, no dialog in front), then run doctor again.`,
      `${unread.info.where}: ${unread.why}`,
    );
  const where = logon?.info.where ?? "a session";
  if (logon?.ended) return at(2, `Log on to SAP again in ${where}${via(route, o.env)} (reload it, or open your SAP address there).`, `${where}: the SAP session ended (logged off or timed out)`);
  return at(2, route === "scripting" ? `Log on in ${where}, which shows SAP's logon screen.` : `Log on to SAP in ${where}${via(route, o.env)}.`, `${where} shows SAP's logon screen`);
}

/** The origins of SAP tabs (Web GUI, a launchpad address, a UI5 launchpad) that SAP_ALLOW_ORIGINS leaves out. Opens nothing. */
async function sapTabsOutside(env: Env): Promise<string[]> {
  const allowed = allowedOrigins(env);
  const tabs = await chromeTabs({ ...env, SAP_ALLOW_ORIGINS: undefined }, { quiet: true });
  const out = new Set<string>();
  for (const t of tabs) {
    if (originAllowed(t.url, allowed)) continue;
    if (isLaunchpadUrl(t.url) || classify(t.url, await tabSigns(t.page)) !== null) out.add(t.origin);
  }
  return [...out];
}

/**
 * Setup's look at the routes, right after it set the agents up: quick (asks and waits for nothing),
 * through surfaces of its own that it closes again. SAP GUI's DIAG reader is left out: making one
 * starts its router.
 */
export async function setupRoutes(env: Env, extension: boolean, platform: NodeJS.Platform = process.platform): Promise<RouteState[]> {
  const e = extension ? { ...env, SAP_BROWSER: "extension" } : env;
  const named = (env.SAP_SURFACES ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const want = (n: string) => !named.length || named.includes(n);
  const surfaces: Surface[] = [];
  if (platform === "win32" && want("sapgui") && (env.SAP_GUI_METHOD ?? "").trim().toLowerCase() !== "diag") surfaces.push(sapguiSurface(e));
  if (want("webgui")) surfaces.push(webguiSurface(e));
  if (want("webdynpro")) surfaces.push(webdynproSurface(e));
  if (want("fiori")) surfaces.push(fioriSurface(e));
  try {
    return await Promise.all(routesOf(surfaces, e, extension).map((r) => probeRoute(r, surfaces, { env: e, quick: true })));
  } finally {
    for (const s of surfaces) await s.close?.().catch(() => {});
    await disconnectChrome().catch(() => {});
  }
}

/** What actions that may write do under one SAP_WRITE; ok false: the server does not start with it. */
export interface WriteMode {
  ok: boolean;
  text: string;
}

/**
 * The write mode of a SAP_WRITE value: of this shell, or of an agent's MCP entry (undefined or "": none set; null: the
 * entry could not be read). `env`: the rest of that environment, for SAP_WRITE_SYSTEMS (and SAP_ALLOW_SYSTEMS, which it
 * must lie inside); setup reads only SAP_WRITE of an entry.
 */
export function writeMode(value: string | null | undefined, env: Record<string, string | undefined> = {}): WriteMode {
  if (value === null) return { ok: true, text: "not read: see SAP_WRITE in its entry" };
  let listed: string[] = [];
  try {
    listed = policyFromEnv({ SAP_WRITE_SYSTEMS: env.SAP_WRITE_SYSTEMS, SAP_ALLOW_SYSTEMS: env.SAP_ALLOW_SYSTEMS }).writeSystems ?? [];
  } catch (e) {
    return { ok: false, text: `${(e as Error).message.replace(/\.$/, "")}: the server does not start` };
  }
  const only = listed.length ? `on only on ${listed.join(", ")} (SAP_WRITE_SYSTEMS); off on every other system` : "";
  if (!value?.trim()) return { ok: true, text: only ? `${only} (SAP_WRITE=off for read-only everywhere)` : "on (default; SAP_WRITE=off for read-only)" };
  try {
    const p = policyFromEnv({ SAP_WRITE: value });
    const ignored = listed.length ? "; SAP_WRITE_SYSTEMS has no effect" : "";
    if (p.confirmRemoved) return { ok: true, text: `off: SAP_WRITE=confirm was removed and reads as off${ignored}` };
    return p.write === "off" ? { ok: true, text: `off (SAP_WRITE=off): read-only${ignored}` } : { ok: true, text: only || "on (SAP_WRITE=on)" };
  } catch {
    return { ok: false, text: `SAP_WRITE=${value.trim()} is not on or off: the server does not start` };
  }
}

const duration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The stage, as doctor and setup show it: "2/4 waiting for sign-in", "4/4 first screen read in 23 ms". */
export const stageText = (s: RouteState) => `${s.stage}/4 ${STAGES[s.stage - 1]}${s.stage === 4 && s.ms !== undefined ? ` in ${duration(s.ms)}` : ""}`;

/** A route's text after its label: the stage, then what was found, or the check above that says it (`shown`: the checks printed). */
export function routeText(s: RouteState, shown: ReadonlySet<string> = new Set()): string {
  if (s.check && shown.has(s.check)) return `${stageText(s)} (see "${s.check}" above)`;
  return `${stageText(s)}${s.found ? `: ${s.found}` : ""}`;
}

/** Rows under a heading: a mark, the label padded to the longest, the text. */
function block(head: string, rows: { mark: string; label: string; text: string; after?: string[] }[], st: Style): string[] {
  const width = Math.max(0, ...rows.map((r) => r.label.length));
  return [st.bold(head), ...rows.flatMap((r) => [`  ${r.mark} ${r.label.padEnd(width)}  ${r.text}`, ...(r.after ?? [])])];
}

/**
 * The Route block of doctor and setup: one row per route (✓ at 4/4, • before), its stage and what was found.
 * With `steps` (doctor) each route before 4/4 gets its one next action on a → line under it.
 */
export function routeBlock(states: RouteState[], o: { steps?: boolean; shown?: ReadonlySet<string>; style?: Style } = {}): string[] {
  const st = o.style ?? style(false);
  if (!states.length) return [];
  return block(
    states.length > 1 ? "Routes" : "Route",
    states.map((r) => ({ mark: r.stage === 4 ? st.green("✓") : "•", label: r.label, text: routeText(r, o.shown), ...(o.steps && r.stage < 4 ? { after: [`    → ${r.next}`] } : {}) })),
    st,
  );
}

/** The Writes block: one row per SAP_WRITE source (this shell, or the agents whose entries share a mode). */
export function writesBlock(rows: { label: string; mode: WriteMode }[], st: Style = style(false)): string[] {
  return block("Writes", rows.map((r) => ({ mark: r.mode.ok ? "•" : st.red("✗"), label: r.label, text: r.mode.text })), st);
}
/** The route furthest along (the first listed of those). */
export const furthest = (states: RouteState[]): RouteState | undefined => states.reduce<RouteState | undefined>((best, s) => (!best || s.stage > best.stage ? s : best), undefined);

/** SAP GUI scripting held at "SAP GUI is not running": no sign of a SAP GUI user, most of whom have it open. */
const guiIdle = (s: RouteState) => s.route === "scripting" && s.stage === 1 && s.check === "SAP GUI is running";

/**
 * The routes in the order doctor lists their steps: as listed, but SAP GUI scripting last when SAP GUI
 * is not running (SAP-229: a browser user on Windows gets the browser step first, not "Start SAP Logon").
 */
export function orderRoutes(states: RouteState[], env: Env, extension = false): RouteState[] {
  if (browserChosen(env, extension)) return states;
  return [...states.filter((s) => !guiIdle(s)), ...states.filter(guiIdle)];
}

/** The route whose next action setup gives: the browser route the user picked, else the one furthest along. */
export function chosenRoute(states: RouteState[], env: Env, extension = false): RouteState | undefined {
  return (browserChosen(env, extension) ? states.find((s) => s.route !== "scripting") : undefined) ?? furthest(orderRoutes(states, env, extension));
}
