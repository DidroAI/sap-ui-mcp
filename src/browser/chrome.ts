/**
 * The Chrome the server works in, found without configuration, and its tabs.
 *
 * Order of attempts:
 * 1. `SAP_CHROME_CDP`, an http or ws DevTools endpoint, when set (nothing else is tried then);
 * 2. with `SAP_BROWSER=launch` (the default): the SAP window, a Chrome the
 *    server starts itself with a profile of its own, the first time a tool
 *    needs the browser (see launch.ts). Only that window's tabs are seen;
 * 3. with `SAP_BROWSER=attach`: the running Chrome that allows remote debugging (Chrome 144+, switched on
 *    once at chrome://inspect/#remote-debugging). Chrome then writes its port
 *    and browser path to `DevToolsActivePort` in its user-data directory; we
 *    read that file for Chrome stable and beta, as chrome-devtools-mcp's
 *    `--autoConnect` (Puppeteer's `channel` connect) does, then for Microsoft
 *    Edge. In this mode Chrome serves no http endpoints (`/json/version`),
 *    only the WebSocket, and asks the user to allow each new connection: so
 *    we keep one connection.
 *
 * With SAP_BROWSER=extension, none of these: the server reaches Chrome through the
 * SAP UI MCP extension and its local relay (src/browser/extension/).
 *
 * Nothing else is tried. In attach mode in particular the server does not attach to
 * 127.0.0.1:9222 on its own: a browser listening there may be another tool's
 * (a test runner's, another agent's), not the user's. A Chrome started with
 * `--remote-debugging-port` is named with `SAP_CHROME_CDP`.
 *
 * Only http and https tabs are listed, and with SAP_ALLOW_ORIGINS only those
 * of the listed origins.
 *
 * The connection is Playwright's `connectOverCDP` with `noDefaults`, so the
 * user's browser keeps its own settings. We never close the browser: we only
 * disconnect.
 */
import { lookup } from "node:dns/promises";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { connect, isIP } from "node:net";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { BRAND_NAMES, brandOfPath, browserName } from "./brand.js";

/** "found Microsoft Edge at <path>" for doctor; "found at <path>" when the file name does not tell the browser. */
const foundAt = (exe: string): string => {
  const b = brandOfPath(exe);
  return b ? `found ${BRAND_NAMES[b]} at ${exe}` : `found at ${exe}`;
};
import { allowedOrigins, classify, originAllowed, originOf, type TabOwner, type TabSigns, tabSigns } from "./classify.js";
import { bindRefusal, inspectAddress, inspectStatus, isLoopback, startInspect, stopInspect } from "./inspect.js";
import { browserMode, chromeHeadless, ensureSapWindow, findChrome, INSTALL_BROWSER, rememberSapAddress, sapWindowStatus, startUrl, trimEndOf } from "./launch.js";
import { keepFocused, within } from "./tab.js";
import { hostManifestDirs } from "./extension/native.js";
import { pairingFile } from "./extension/pairing.js";
import type { DoctorCheck } from "../core/types.js";

export interface ChromeTab {
  /** The CDP target id, stable for the life of the tab. */
  id: string;
  openerId?: string;
  title: string;
  url: string;
  /** "https://myhost:44300". */
  origin: string;
  page: Page;
}

type Env = Record<string, string | undefined>;

/** Chrome's remote debugging switch at chrome://inspect/#remote-debugging exists since this version. */
export const MIN_CHROME_AUTO_CONNECT = 144;
/** Since Chrome 136, --remote-debugging-port is ignored on the default profile: it needs --user-data-dir with it. */
export const MIN_CHROME_PORT_NEEDS_DATA_DIR = 136;

const HOW_TO_ALLOW = `In Chrome ${MIN_CHROME_AUTO_CONNECT} or newer, open chrome://inspect/#remote-debugging (Edge: edge://inspect/#remote-debugging) and tick "Allow remote debugging for this browser instance"; the browser then asks you to allow the connection. Or start the browser with --remote-debugging-port=<port> and set SAP_CHROME_CDP=http://127.0.0.1:<port>: since Chrome ${MIN_CHROME_PORT_NEEDS_DATA_DIR} the port only opens together with --user-data-dir=<a directory other than Chrome's default>. The server does not try port 9222 by itself.`;

export type ChromeChannel = "stable" | "beta";

/** Chrome's default user-data directory for a channel, as Puppeteer resolves it. */
export function chromeUserDataDir(platform: NodeJS.Platform, channel: ChromeChannel, env: Env, home: string = homedir()): string | undefined {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
    return win32.join(local, "Google", channel === "stable" ? "Chrome" : "Chrome Beta", "User Data");
  }
  if (platform === "darwin")
    return posix.join(home, "Library", "Application Support", "Google", channel === "stable" ? "Chrome" : "Chrome Beta");
  if (platform === "linux") {
    const config = env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || posix.join(home, ".config");
    return posix.join(config, channel === "stable" ? "google-chrome" : "google-chrome-beta");
  }
  return undefined;
}

/** Microsoft Edge's default user-data directory (the stable channel). */
export function edgeUserDataDir(platform: NodeJS.Platform, env: Env, home: string = homedir()): string | undefined {
  if (platform === "win32") return win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), "Microsoft", "Edge", "User Data");
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", "Microsoft Edge");
  if (platform === "linux") return posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), "microsoft-edge");
  return undefined;
}

/** Where the other Chromium browsers keep their default user data, for attach mode: Edge Beta, Chromium and Brave. */
export type OtherBrowser = "edge-beta" | "chromium" | "brave";

/** The default user-data directory of Edge Beta, Chromium or Brave. */
export function otherUserDataDir(platform: NodeJS.Platform, browser: OtherBrowser, env: Env, home: string = homedir()): string | undefined {
  const folder = {
    "edge-beta": { win32: ["Microsoft", "Edge Beta", "User Data"], darwin: ["Microsoft Edge Beta"], linux: ["microsoft-edge-beta"] },
    chromium: { win32: ["Chromium", "User Data"], darwin: ["Chromium"], linux: ["chromium"] },
    brave: { win32: ["BraveSoftware", "Brave-Browser", "User Data"], darwin: ["BraveSoftware", "Brave-Browser"], linux: ["BraveSoftware", "Brave-Browser"] },
  }[browser];
  if (platform === "win32") return win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), ...folder.win32);
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", ...folder.darwin);
  if (platform === "linux") return posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), ...folder.linux);
  return undefined;
}

/** `DevToolsActivePort` holds the port on its first line and the browser's WebSocket path on the second. */
export function parseDevToolsActivePort(content: string): string | undefined {
  const [rawPort, rawPath] = content
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!rawPort || !rawPath || !/^\d+$/.test(rawPort) || !rawPath.startsWith("/")) return undefined;
  const port = Number(rawPort);
  if (port <= 0 || port > 65535) return undefined;
  return `ws://127.0.0.1:${port}${rawPath}`;
}

function portOpen(host: string, port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/** Where an endpoint came from: SAP_CHROME_CDP, the extension's relay, the SAP window, or a running Chrome's DevToolsActivePort. */
export type EndpointKind = "explicit" | "extension" | "sap-window" | "active-port";

export interface ChromeEndpoint {
  url: string;
  kind: EndpointKind;
  /** How it was found, for doctor and error messages. */
  from: string;
  /** The browser's name when known ("Chrome", "Microsoft Edge", ...), for doctor. */
  browser?: string;
}

/**
 * The address to ask Chrome at. Chrome answers on its DevTools port only when
 * the Host header is an IP address or localhost (a guard against DNS
 * rebinding): http://host.docker.internal:9222 gets a 500, from a container.
 * So an http or ws endpoint named by another name is looked up here, and
 * Chrome is asked at the address. https and wss are left alone: a proxy in
 * front of Chrome needs its name for TLS.
 */
export async function chromeAddress(url: string, resolve: (host: string) => Promise<string> = async (h) => (await lookup(h)).address): Promise<string> {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!/^(http|ws):$/.test(u.protocol) || isIP(host) || host === "localhost") return url;
  let address: string;
  try {
    address = await resolve(host);
  } catch {
    throw new Error(
      `SAP_CHROME_CDP names ${host}, which does not resolve here.${host === "host.docker.internal" ? " On Linux, where Docker does not define that name and Chrome listens on 127.0.0.1 only, start the container with --network host and use http://127.0.0.1:<port> instead." : ""}`,
    );
  }
  u.hostname = isIP(address) === 6 ? `[${address}]` : address;
  // URL writes a bare origin with a "/": leave it out again when that is all there is after the port.
  return u.pathname === "/" && !u.search && !u.hash && !url.endsWith("/") ? u.href.slice(0, -1) : u.href;
}

/** The explicit endpoint, when SAP_CHROME_CDP is set. */
function explicitEndpoint(env: Env): ChromeEndpoint | undefined {
  const explicit = env.SAP_CHROME_CDP?.trim();
  if (!explicit) return undefined;
  if (!/^(https?|wss?):\/\//.test(explicit)) throw new Error(`SAP_CHROME_CDP must be an http or ws URL (got "${explicit}")`);
  return { url: explicit, kind: "explicit", from: "SAP_CHROME_CDP" };
}

/**
 * Running browsers that allow remote debugging, from the `DevToolsActivePort`
 * file of Chrome stable, Chrome beta, Microsoft Edge, Edge Beta, Chromium and
 * Brave, in that order. Reads
 * files and checks that the port listens; connects to nothing. `tried` says
 * what was looked at, for messages; `blocked` gets the files that exist but
 * that this app may not read (macOS privacy protection).
 */
export async function activePortEndpoints(
  env: Env,
  tried: string[] = [],
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  blocked: string[] = [],
): Promise<ChromeEndpoint[]> {
  const found: ChromeEndpoint[] = [];
  const browsers: { name: string; browser: string; dir: string | undefined }[] = [
    { name: "Chrome stable", browser: "Chrome", dir: chromeUserDataDir(platform, "stable", env, home) },
    { name: "Chrome beta", browser: "Chrome", dir: chromeUserDataDir(platform, "beta", env, home) },
    { name: "Microsoft Edge", browser: "Microsoft Edge", dir: edgeUserDataDir(platform, env, home) },
    { name: "Microsoft Edge Beta", browser: "Microsoft Edge", dir: otherUserDataDir(platform, "edge-beta", env, home) },
    { name: "Chromium", browser: "Chromium", dir: otherUserDataDir(platform, "chromium", env, home) },
    { name: "Brave", browser: "Brave", dir: otherUserDataDir(platform, "brave", env, home) },
  ];
  for (const { name, browser, dir } of browsers) {
    if (!dir) continue;
    const file = (platform === "win32" ? win32 : posix).join(dir, "DevToolsActivePort");
    let content: string | undefined;
    try {
      content = await readFile(file, "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        // macOS privacy protection: the file is there, but this app may not read another app's data. Without
        // it there is no way in: a Chrome that allows remote debugging from chrome://inspect answers only on
        // the WebSocket path the file names, and its /json/version is a 404 (live on macOS, 2026-11-22: the
        // fallback to http://127.0.0.1:9222 that stood here got that 404, and Playwright's error ended the process).
        blocked.push(file);
        tried.push(`${file}: macOS does not let this app read it`);
        continue;
      }
      tried.push(`${file}: not there (${name} is not running, or remote debugging is not allowed)`);
      continue;
    }
    const url = parseDevToolsActivePort(content);
    if (!url) {
      tried.push(`${file}: unreadable content`);
      continue;
    }
    // A browser that crashed leaves the file behind: nothing listens on its port then.
    if (!(await portOpen("127.0.0.1", Number(new URL(url).port)))) {
      tried.push(`${file}: names port ${new URL(url).port}, where nothing listens (left by an earlier ${name})`);
      continue;
    }
    tried.push(`${file}: port ${new URL(url).port}`);
    found.push({ url, kind: "active-port", from: `${name} with remote debugging allowed (${file})`, browser });
  }
  return found;
}

interface Connection {
  browser: Browser;
  endpoint: ChromeEndpoint;
  key: string;
  /** Set when this is the SAP window the server starts itself (SAP_BROWSER=launch): its profile directory and DevTools port. */
  sapWindow?: { profileDir: string; launched: boolean; port: number };
}

/** Is the SAP window used: launch mode, and no endpoint named in SAP_CHROME_CDP? */
const usesSapWindow = (env: Env): boolean => !env.SAP_CHROME_CDP?.trim() && browserMode(env) === "launch";

/**
 * The SAP window this server starts has no screen (SAP_CHROME_HEADLESS=on, or --headless in SAP_CHROME_ARGS):
 * nobody can see its tabs, so a write refused there cannot be left on the screen for the user. False for the
 * user's own Chrome (extension), and for a Chrome reached with SAP_CHROME_CDP, whose window the server cannot
 * tell (docs/concepts/safety.md).
 */
export function sapWindowHeadless(env: Env): boolean {
  try {
    // SAP_CHROME_ARGS comes after the server's own switches and wins (launch.ts chromeArgs).
    return usesSapWindow(env) && (chromeHeadless(env) || /(^|\s)--headless(=\S*)?(\s|$)/.test(env.SAP_CHROME_ARGS ?? ""));
  } catch {
    // A wrong value is said by doctor and by the first answer that needs Chrome.
    return false;
  }
}

/** A call that must not start Chrome (doctor) says so. */
interface OpenOptions {
  launch?: boolean;
}
let connection: Connection | undefined;
let connecting: { key: string; promise: Promise<Connection> } | undefined;
type TabTarget = Pick<ChromeTab, "id" | "openerId">;
const targets = new WeakMap<Page, TabTarget>();

/**
 * Playwright dismisses JavaScript dialogs (alert, confirm, "Leave site?") when nobody listens.
 * This is the user's browser: with a listener that does nothing, their dialogs stay for them to answer.
 * Called for every context each time tabs are listed, so a context that appears later is covered too.
 */
const quietContexts = new WeakSet<BrowserContext>();
function keepDialogs(browser: Browser): void {
  for (const context of browser.contexts()) {
    if (quietContexts.has(context)) continue;
    quietContexts.add(context);
    context.on("dialog", () => {});
  }
}

/** The relay was started for this process (SAP_BROWSER=extension): disconnectChrome stops it. */
let relayStarted = false;

/** No Chrome could be reached. `blocked`: the DevToolsActivePort files macOS did not let this app read, for doctor. */
class NoChromeError extends Error {
  constructor(
    message: string,
    readonly blocked: string[] = [],
  ) {
    super(message);
  }
}

/** The time the user has to answer Chrome's "Allow remote debugging?" prompt (`ms`); tests shorten it. */
export const connectWait = { ms: 45_000 };

/** How long each tab is given to answer when a connection to Chrome timed out (frozenTabs). */
const TAB_PROBE_MS = 3000;

/** Does a tab's page answer an evaluation within `ms`, on a DevTools socket of its own? A socket that fails cannot tell: yes. */
function pageAnswers(socketUrl: string, ms: number): Promise<boolean> {
  return new Promise((done) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(socketUrl);
    } catch {
      return done(true);
    }
    const end = (answers: boolean) => {
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* closed already */
      }
      done(answers);
    };
    const timer = setTimeout(() => end(false), ms);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "1" } }));
    socket.onmessage = () => end(true);
    socket.onerror = () => end(true);
  });
}

/**
 * Chrome's tabs whose page does not answer (SAP-235). Playwright's connection attaches to every tab and waits until
 * each has answered, so one tab that holds its script (a Save waiting for SAP) keeps a new connection from coming up.
 * Asked once a connection timed out, where Chrome lists its tabs (/json/list: the SAP window, an http endpoint; not a
 * Chrome that allows debugging from chrome://inspect), with one evaluation each. Their titles and addresses, without
 * the query; [] when none is known not to answer.
 */
export async function frozenTabs(endpointUrl: string, ms = TAB_PROBE_MS): Promise<{ title: string; url: string }[]> {
  let base: string;
  try {
    const u = new URL(endpointUrl);
    base = `${u.protocol === "https:" || u.protocol === "wss:" ? "https" : "http"}://${u.host}`;
  } catch {
    return [];
  }
  type Listed = { type?: unknown; title?: unknown; url?: unknown; webSocketDebuggerUrl?: unknown };
  const listed: unknown = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(ms) }).then(
    (r) => (r.ok ? r.json() : []),
    () => [],
  );
  const pages = (Array.isArray(listed) ? (listed as Listed[]) : []).filter((t) => t.type === "page" && typeof t.webSocketDebuggerUrl === "string" && /^https?:/.test(String(t.url ?? "")));
  const answers = await Promise.all(pages.map((t) => pageAnswers(String(t.webSocketDebuggerUrl), ms)));
  return pages.filter((_, i) => !answers[i]).map((t) => ({ title: String(t.title ?? ""), url: String(t.url).replace(/[?#].*$/, "") }));
}

/** Why a connection to Chrome timed out, when tabs of it do not answer: they are named, and what to do. */
export function frozenTabsText(tabs: { title: string; url: string }[]): string {
  const named = tabs.map((t) => `"${t.title.slice(0, 80) || t.url}" (${t.url})`).join(", ");
  const one = tabs.length === 1;
  return `Chrome's tab${one ? "" : "s"} ${named} ${one ? "does" : "do"} not answer: ${one ? "its page is" : "their pages are"} held (waiting for SAP, or a browser dialog is open). The server connects to all of the browser's tabs at once, so it cannot connect while ${one ? "that tab holds" : "they hold"}. Wait for SAP and try again in a minute; if ${one ? "the tab stays" : "they stay"} frozen, ask the user to check ${one ? "it" : "them"}.`;
}

async function open(env: Env, key: string, options: OpenOptions = {}): Promise<Connection> {
  const tried: string[] = [];
  const errors: string[] = [];
  const attach = async (endpoint: ChromeEndpoint): Promise<Connection | undefined> => {
    try {
      // An http endpoint must serve /json/version, where Playwright finds the WebSocket. Asked first here: when
      // it does not (a Chrome that allows debugging from chrome://inspect answers 404), Playwright's own
      // request leaves an error on its socket that nothing handles, and the process ends.
      if (/^https?:/.test(endpoint.url)) {
        const r = await fetch(`${trimEndOf(endpoint.url, "/")}/json/version`, { signal: AbortSignal.timeout(5000) });
        if (!r.ok)
          throw new Error(
            `${endpoint.url}/json/version answers ${r.status}: this is not a Chrome started with --remote-debugging-port. A Chrome that allows remote debugging from chrome://inspect is reached at the ws:// address its DevToolsActivePort file names`,
          );
        const userAgent = ((await r.json().catch(() => ({}))) as { "User-Agent"?: unknown })["User-Agent"];
        if (!endpoint.browser && typeof userAgent === "string") endpoint = { ...endpoint, browser: browserName(userAgent) };
      }
      const browser = await chromium.connectOverCDP(endpoint.url, { noDefaults: true, isLocal: true, timeout: connectWait.ms });
      keepDialogs(browser);
      const c: Connection = { browser, endpoint, key };
      browser.on("disconnected", () => {
        if (connection === c) connection = undefined;
      });
      return c;
    } catch (e) {
      // A connection that timed out: a tab that does not answer keeps it from coming up (SAP-235). That tab is named,
      // and the answer says what to do (not "close the browser", which would lose what the tab holds).
      if (endpoint.kind !== "extension" && /Timeout \d+ms exceeded/.test((e as Error).message ?? "")) {
        const held = await frozenTabs(endpoint.url).catch(() => []);
        if (held.length) throw new Error(frozenTabsText(held));
      }
      // The extension relay's CDP path is its secret: Playwright's errors repeat the URL.
      const code = ((e as Error).cause as NodeJS.ErrnoException | undefined)?.code;
      errors.push(`${endpoint.from}: ${(e as Error).message.split("\n")[0]?.replace(/\/cdp\/[0-9a-f]+/g, "/cdp/…")}${code ? ` (${code})` : ""}`);
      return undefined;
    }
  };
  // 1. The endpoint the user named; nothing else is tried then.
  const explicit = explicitEndpoint(env);
  if (explicit) {
    const c = await attach({ ...explicit, url: await chromeAddress(explicit.url) });
    if (c) return c;
    // Chrome's DevTools port listens on 127.0.0.1 of its own machine: at another address nothing answers (refused, or
    // a firewall's timeout). A Chrome that answered with an HTTP error was reached, so this is not said then.
    const elsewhere = !isLoopback(new URL(explicit.url).hostname.replace(/^\[|\]$/g, "")) && !errors.some((x) => / answers \d{3}\b/.test(x));
    throw new Error(
      `No Chrome answers at SAP_CHROME_CDP=${explicit.url} (${errors.join("; ")}).${elsewhere ? " Chrome's DevTools port listens on 127.0.0.1 of its own machine only: from a container, use host.docker.internal on Docker Desktop, or --network host and http://127.0.0.1:<port> on Linux." : ""}`,
    );
  }
  // >>> SAP_BROWSER=extension: the extension's relay is the endpoint (src/browser/extension/); nothing else is tried (SAP_CHROME_CDP wins, as over the other modes).
  if (extensionMode(env)) {
    const { extensionEndpoint } = await import("./extension/index.js");
    relayStarted = true;
    const endpoint = await extensionEndpoint(env);
    const c = await attach(endpoint);
    if (c) return c;
    throw new Error(`The SAP UI MCP extension is connected, but the server could not attach through it (${errors.join("; ")}).`);
  }
  // <<< SAP_BROWSER=extension
  // 2. The SAP window: the one that runs, else a Chrome started now.
  if (browserMode(env) === "launch") {
    const window = await ensureSapWindow(env, options.launch === false ? { launch: false } : {});
    const c = await attach({ url: window.url, kind: "sap-window", from: `the SAP window (${window.launched ? "started now" : "already open"}, profile ${window.profileDir})`, browser: browserName(window.userAgent) });
    if (c) {
      c.sapWindow = { profileDir: window.profileDir, launched: window.launched, port: window.port };
      windowPort = window.port;
      return c;
    }
    throw new Error(`The SAP window runs, but the connection to it failed (${errors.join("; ")}). Close that browser window and try again.`);
  }
  // 3. The running Chrome that allows remote debugging.
  const blocked: string[] = [];
  for (const endpoint of await activePortEndpoints(env, tried, process.platform, homedir(), blocked)) {
    const c = await attach(endpoint);
    if (c) return c;
  }
  throw new NoChromeError(
    errors.length
      ? `A browser was found but the connection failed (${errors.join("; ")}). If it asks "Allow remote debugging?", click Allow, then try again.`
      : `No Chrome to attach to. ${HOW_TO_ALLOW} Looked at: ${tried.join("; ")}.`,
    blocked,
  );
}

/**
 * How the server reaches the browser now: "own", the SAP window it starts and keeps (SAP_BROWSER=launch); "extension",
 * through the extension's relay, which has no Browser domain; "other", the user's Chrome (attach, SAP_CHROME_CDP);
 * undefined when not connected. Only its own window may the server restore (browser/window.ts).
 */
export function browserReach(): "own" | "extension" | "other" | undefined {
  if (!connection?.browser.isConnected()) return undefined;
  if (connection.endpoint.kind === "extension") return "extension";
  return connection.sapWindow ? "own" : "other";
}

/** SAP_BROWSER=extension: Chrome is reached through the SAP UI MCP extension (src/browser/extension/). */
export const extensionMode = (env: Env): boolean => env.SAP_BROWSER?.trim().toLowerCase() === "extension" && !env.SAP_CHROME_CDP?.trim();

/** The SAP window's DevTools port, as last seen: where SAP_CHROME_INSPECT relays to. */
let windowPort: number | undefined;
/** Does this process relay SAP_CHROME_INSPECT? The MCP server and `browser` do; doctor and one-shot commands do not. */
let inspectWanted = false;
const inspectReported = new Set<string>();

/** Called by the MCP server and `browser`: while they run, they relay SAP_CHROME_INSPECT to the SAP window (inspect.ts). */
export function wantInspect(): void {
  inspectWanted = true;
}

async function chrome(env: Env, options: OpenOptions = {}): Promise<Connection> {
  const c = await connected(env, options);
  if (inspectWanted && c.sapWindow) {
    const status = await startInspect(env, () => windowPort);
    // Said once in the client's server log; the agent reads it in noSessionHint.
    if (status?.error && !inspectReported.has(status.error)) {
      inspectReported.add(status.error);
      process.stderr.write(`sap-ui-automation: SAP_CHROME_INSPECT: ${status.error}\n`);
    }
  }
  return c;
}

async function connected(env: Env, options: OpenOptions = {}): Promise<Connection> {
  const cdp = env.SAP_CHROME_CDP?.trim() ?? "";
  // The key names the browser: the extension, the endpoint, the SAP window of a profile directory, or the everyday Chrome ("").
  const key = cdp || (extensionMode(env) ? "extension|" : browserMode(env) === "launch" ? `launch|${env.SAP_CHROME_PROFILE?.trim() ?? ""}` : "");
  if (connection?.key === key && connection.browser.isConnected()) return connection;
  // A call that may not start Chrome and one that may do not share a pending connection.
  const pending = options.launch === false ? `${key}|quiet` : key;
  if (connecting?.key === pending) return connecting.promise;
  const mine = {
    key: pending,
    promise: open(env, key, options).then(
      (c) => {
        const before = connection;
        // A quiet and a normal call for the same browser race: the first live connection stays (its caller uses its pages); this one is let go.
        if (before && before.key === c.key && before.browser !== c.browser && before.browser.isConnected()) {
          if (c.sapWindow?.launched && before.sapWindow) before.sapWindow.launched = true;
          void c.browser.close().catch(() => {});
          return before;
        }
        // One browser at a time: one for another environment is let go, so its socket does not keep the process alive.
        connection = c;
        if (before && before.browser !== c.browser && before.browser.isConnected()) void before.browser.close().catch(() => {});
        return c;
      },
    ),
  };
  connecting = mine;
  try {
    return await mine.promise;
  } finally {
    if (connecting === mine) connecting = undefined;
  }
}

export async function targetOf(page: Page): Promise<TabTarget | undefined> {
  const known = targets.get(page);
  if (known) return known;
  try {
    const session = await page.context().newCDPSession(page);
    try {
      const { targetInfo } = await session.send("Target.getTargetInfo");
      const target = { id: targetInfo.targetId, ...(targetInfo.openerId ? { openerId: targetInfo.openerId } : {}) };
      targets.set(page, target);
      return target;
    } finally {
      // Not awaited: a tab whose page holds its script never answers the detach (SAP-235).
      void session.detach().catch(() => {});
    }
  } catch {
    return undefined; // the tab closed meanwhile
  }
}

/** A tab Chrome has frozen or discarded never answers: its title is "" after this long. */
const TITLE_TIMEOUT_MS = 800;

/** The tab's title; "" for a tab Chrome has frozen or discarded, which never answers. */
function titleOf(page: Page): Promise<string> {
  return within(page.title(), TITLE_TIMEOUT_MS, "");
}

const allPages = (browser: Browser): Page[] => browser.contexts().flatMap((context) => context.pages());

/** When a window was last opened in the SAP window's Chrome, so that two calls close together open one. */
let windowOpenedAt = 0;

/**
 * The SAP window's Chrome can run with no window at all (on macOS, closing
 * the last window leaves Chrome running). Then a window is opened on the
 * start address, as a start of Chrome would. Answers whether it opened one.
 */
async function ensureWindow(c: Connection, env: Env): Promise<boolean> {
  if (!c.sapWindow || allPages(c.browser).length > 0 || Date.now() - windowOpenedAt < 5000) return false;
  windowOpenedAt = Date.now();
  try {
    const url = await startUrl(env, c.sapWindow.profileDir);
    const session = await c.browser.newBrowserCDPSession();
    try {
      await session.send("Target.createTarget", { url, newWindow: true });
    } finally {
      await session.detach().catch(() => {});
    }
    return true;
  } catch {
    return false; // the next call tries again
  }
}

export interface TabsOptions {
  /** Start nothing: when the SAP window does not run, throw NotOpenYet (see Surface.discover). */
  quiet?: boolean;
}

/**
 * The tabs the server may look at, in the order the connection reports them:
 * http and https pages only (never chrome://, DevTools, extensions or the
 * new-tab page), and with SAP_ALLOW_ORIGINS only those origins. Ids and titles
 * are asked from all tabs at once. Throws, with the step to take, when no
 * Chrome can be reached.
 */
export async function chromeTabs(env: Record<string, string | undefined>, options: TabsOptions = {}): Promise<ChromeTab[]> {
  const allowed = allowedOrigins(env);
  const c = await chrome(env, options.quiet ? { launch: false } : {});
  const { browser } = c;
  keepDialogs(browser);
  if (!options.quiet) await ensureWindow(c, env);
  const pages = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((page) => !page.isClosed() && originAllowed(page.url(), allowed));
  const tabs = await Promise.all(
    pages.map(async (page): Promise<ChromeTab | undefined> => {
      const [target, title] = await Promise.all([targetOf(page), titleOf(page)]);
      const url = page.url();
      const origin = originOf(url);
      // The tab may have closed or moved to another address while we asked.
      if (!target || !origin || !originAllowed(url, allowed)) return undefined;
      return { ...target, title, url, origin, page };
    }),
  );
  return tabs.filter((t) => t !== undefined);
}

export interface SapTab {
  tab: ChromeTab;
  owner: Exclude<TabOwner, null>;
  signs: TabSigns;
}

/** The tabs that are SAP's, each with the one surface that owns it (see classify.ts). */
export async function sapTabs(env: Record<string, string | undefined>, options: TabsOptions = {}): Promise<SapTab[]> {
  const tabs = await chromeTabs(env, options);
  const window = connection?.sapWindow;
  const found = await Promise.all(
    tabs.map(async (tab): Promise<SapTab | undefined> => {
      const signs = await tabSigns(tab.page);
      const owner = classify(tab.page.url(), signs);
      // Key presses reach a page only while it has focus (see keepFocused).
      if (owner) await keepFocused(tab.page);
      return owner ? { tab, owner, signs } : undefined;
    }),
  );
  const mine = found.filter((t) => t !== undefined);
  // The SAP window opens on this address the next time it is started.
  if (window && mine[0]) await rememberSapAddress(window.profileDir, mine[0].tab.url);
  return mine;
}

/**
 * Is this page still what a driver was opened for: open, on a live browser
 * connection, at an allowed origin, and owned by the same surface? A Web GUI
 * tab that went to the launchpad is the Fiori surface's from then on.
 */
export async function stillOwned(page: Page, owner: Exclude<TabOwner, null>, env: Record<string, string | undefined>): Promise<boolean> {
  try {
    if (page.isClosed()) return false;
    const browser = page.context().browser();
    if (browser && !browser.isConnected()) return false;
    if (!originAllowed(page.url(), allowedOrigins(env))) return false;
    return classify(page.url(), await tabSigns(page)) === owner;
  } catch {
    return false;
  }
}

/** Drops the connection, and closes SAP_CHROME_INSPECT. The browser and its tabs stay as they are. */
export async function disconnectChrome(): Promise<void> {
  const c = connection;
  connection = undefined;
  await stopInspect();
  // On a browser reached with connectOverCDP, close() disconnects; it does not end the browser.
  if (c?.browser.isConnected()) await c.browser.close().catch(() => {});
  // >>> SAP_BROWSER=extension: the relay's port is closed too, so the process can end; also when the attach through it failed.
  if (relayStarted || c?.endpoint.kind === "extension") {
    relayStarted = false;
    await (await import("./extension/index.js")).stopExtensionRelay().catch(() => {});
  }
  // <<< SAP_BROWSER=extension
}

/** The first sentence of a message, without its period: never cut inside parentheses (an error quoted in it). */
function firstSentence(text: string): string {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === "." && depth === 0 && text[i + 1] === " ") return text.slice(0, i);
  }
  return text.replace(/\.$/, "");
}

/** Doctor gives an asleep extension worker one wake-up (Chrome's alarms fire every 30 s at most). */
const EXTENSION_DOCTOR_WAIT_MS = 35_000;

/**
 * Browsers the extension also runs in that the server does not start itself (other channels, Vivaldi):
 * their program files, so that doctor --extension does not call such a machine browserless.
 */
export function extensionOnlyBrowsers(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string = homedir()): string[] {
  if (platform === "darwin") {
    const apps: [string, string][] = [
      ["Google Chrome Beta.app", "Google Chrome Beta"],
      ["Google Chrome Dev.app", "Google Chrome Dev"],
      ["Google Chrome Canary.app", "Google Chrome Canary"],
      ["Microsoft Edge Beta.app", "Microsoft Edge Beta"],
      ["Microsoft Edge Dev.app", "Microsoft Edge Dev"],
      ["Microsoft Edge Canary.app", "Microsoft Edge Canary"],
      ["Vivaldi.app", "Vivaldi"],
    ];
    return apps.flatMap(([app, exe]) => ["/Applications", posix.join(home, "Applications")].map((d) => posix.join(d, app, "Contents", "MacOS", exe)));
  }
  if (platform === "win32") {
    const programFiles = env.PROGRAMFILES || "C:\\Program Files";
    const programFilesX86 = env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
    const roots = [programFiles, programFilesX86, localAppData];
    return [
      ...["Chrome Beta", "Chrome Dev", "Chrome SxS"].flatMap((c) => roots.map((r) => win32.join(r, "Google", c, "Application", "chrome.exe"))),
      ...["Edge Beta", "Edge Dev", "Edge SxS"].flatMap((c) => roots.map((r) => win32.join(r, "Microsoft", c, "Application", "msedge.exe"))),
      ...roots.map((r) => win32.join(r, "Vivaldi", "Application", "vivaldi.exe")),
    ];
  }
  const dirs = [...new Set([...(env.PATH ?? "").split(":").filter(Boolean), "/usr/bin", "/usr/local/bin", "/snap/bin"])];
  return [
    ...["google-chrome-beta", "google-chrome-unstable", "microsoft-edge-beta", "microsoft-edge-dev", "vivaldi", "vivaldi-stable"].flatMap((n) => dirs.map((d) => posix.join(d, n))),
    "/opt/google/chrome-beta/chrome",
    "/opt/google/chrome-unstable/chrome",
    "/opt/microsoft/msedge-beta/msedge",
    "/opt/microsoft/msedge-dev/msedge",
    "/opt/vivaldi/vivaldi",
  ];
}

/**
 * doctor --extension: the check that fails at once when no browser the extension can live in is on this
 * machine (or SAP_CHROME_PATH names a missing file); undefined when one may be, and doctor waits for the extension.
 * A browser counts when the server could start it, when its profile folder or program file is one the helper
 * is registered for, when it is another channel or Vivaldi, or when the extension has connected before.
 */
export function noBrowser(env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync, home: string = homedir()): DoctorCheck | undefined {
  let failure: DoctorCheck;
  try {
    findChrome(platform, env, home, exists);
    return undefined;
  } catch (e) {
    const [detail, ...fix] = (e as Error).message.split(/(?<=\.) /);
    const rest = fix.join(" ");
    const attach = rest.indexOf(" To use a browser that already runs");
    failure = { ok: false, check: "Browser", detail: (detail ?? "").replace(/\.$/, ""), fix: `${(attach >= 0 ? rest.slice(0, attach) : rest) || INSTALL_BROWSER} Then add the extension to it.` };
  }
  // SAP_CHROME_PATH names a file that is not there: said as it is.
  if (env.SAP_CHROME_PATH?.trim()) return failure;
  const other = [
    ...hostManifestDirs(platform, home, env).flatMap((d) => [d.browser, ...(d.programs ?? [])]),
    ...extensionOnlyBrowsers(platform, env, home),
    // The file the extension writes when it connects (extension/index.ts browserFile).
    (platform === "win32" ? win32 : posix).join((platform === "win32" ? win32 : posix).dirname(pairingFile(platform, env, home)), "extension-browser"),
  ];
  return other.some(exists) ? undefined : failure;
}

/** Setup checks: is there a Chrome we can attach to, which version, how many tabs; when not, the one step to take. */
export async function chromeDoctor(env: Record<string, string | undefined>): Promise<DoctorCheck[]> {
  const check = "Browser";
  // >>> SAP_BROWSER=extension: is the extension installed, paired and connected; then the same checks as below.
  if (extensionMode(env)) {
    // No browser to hold the extension: said now, not after waiting for one.
    const none = noBrowser(env);
    if (none) return [none];
    const { extensionDoctor } = await import("./extension/index.js");
    relayStarted = true;
    const checks = await extensionDoctor(env, EXTENSION_DOCTOR_WAIT_MS);
    if (!checks.every((x) => x.ok)) return checks;
  }
  // <<< SAP_BROWSER=extension
  let c: Connection;
  if (usesSapWindow(env)) {
    // Doctor starts nothing: it says whether the SAP window runs, and connects only to one that does.
    const status = await sapWindowStatus(env);
    if (!status.running) {
      if (!status.exe) {
        // The first sentence says what is wrong, the rest what to do.
        const [detail, ...fix] = (status.problem ?? "No Chrome or Edge was found on this machine.").split(/(?<=\.) /);
        return [{ ok: false, check, detail: (detail ?? "").replace(/\.$/, ""), fix: fix.join(" ") || INSTALL_BROWSER }];
      }
      const logon = headlessLogonCheck(env);
      return [
        { ok: true, check, detail: foundAt(status.exe) },
        // Not open is no failure: it opens the first time the agent needs SAP (doctor's route says how to open it now).
        { ok: true, check: "SAP window", detail: `not open (profile ${status.profileDir})` },
        ...(logon ? [logon] : []),
      ];
    }
  }
  try {
    c = await chrome(env, { launch: false });
  } catch (e) {
    const message = (e as Error).message;
    const blocked = e instanceof NoChromeError ? e.blocked : [];
    if (extensionMode(env)) return [{ ok: false, check, detail: message }];
    if (env.SAP_CHROME_CDP)
      return [{ ok: false, check, detail: firstSentence(message), fix: "Check that the Chrome at SAP_CHROME_CDP runs with --remote-debugging-port and --user-data-dir, or unset SAP_CHROME_CDP to use your everyday Chrome." }];
    if (usesSapWindow(env)) return [{ ok: false, check, detail: message, fix: "Close the SAP window (the Chrome that this server opened), then run npx -y sap-ui-automation browser." }];
    if (blocked.length)
      return [
        {
          ok: false,
          check,
          detail: `Chrome may allow remote debugging, but macOS does not let this app read Chrome's DevToolsActivePort file (privacy protection), and the server cannot reach Chrome without it`,
          fix: `Give the app that runs the server (Terminal or iTerm for doctor; Claude, Codex or your editor for the MCP server) access in System Settings > Privacy & Security > Full Disk Access, restart that app, then run doctor again. Or set SAP_CHROME_CDP to ws://127.0.0.1:<port><path> from the two lines of that file (it changes each time Chrome starts).`,
        },
      ];
    const busy = await portOpen("127.0.0.1", 9222);
    return [
      {
        ok: false,
        check,
        detail: busy
          ? "something listens on 127.0.0.1:9222, but no Chrome has written its DevToolsActivePort file, so the server cannot tell it is your Chrome"
          : "no Chrome with remote debugging allowed is running (looked for Chrome, Chrome Beta, Edge, Edge Beta, Chromium and Brave)",
        fix: busy
          ? `If the program on 127.0.0.1:9222 is your Chrome: quit Chrome completely and open it again, then run doctor again. If it is a Chrome you started for testing: set SAP_CHROME_CDP=http://127.0.0.1:9222.`
          : `In Chrome ${MIN_CHROME_AUTO_CONNECT} or later, open chrome://inspect/#remote-debugging (Edge: edge://inspect/#remote-debugging) and tick "Allow remote debugging for this browser instance". Then run doctor again and click Allow when the browser asks.`,
      },
    ];
  }
  const version = c.browser.version();
  const out: DoctorCheck[] = [{ ok: true, check, detail: `attached to ${c.endpoint.browser ?? "Chrome"} ${version} through ${c.endpoint.from}` }];
  const logon = c.sapWindow ? headlessLogonCheck(env) : undefined;
  if (logon) out.push(logon);
  const major = Number(/^(\d+)\./.exec(version)?.[1] ?? NaN);
  if (!c.sapWindow && major < MIN_CHROME_AUTO_CONNECT)
    out.push({
      ok: true,
      check: "Chrome version",
      detail: `${major}, older than ${MIN_CHROME_AUTO_CONNECT} (no chrome://inspect switch): keep starting it with --remote-debugging-port${major >= MIN_CHROME_PORT_NEEDS_DATA_DIR ? " and --user-data-dir" : ""}`,
    });
  const origins = allowedOrigins(env);
  if (origins) out.push({ ok: true, check: "Origins", detail: `only tabs of ${origins.join(", ")} are looked at (SAP_ALLOW_ORIGINS)` });
  // Quiet: doctor opens no window in a SAP window's Chrome that runs without one.
  const tabs = await chromeTabs(env, { quiet: true }).catch(() => []);
  out.push({ ok: true, check: "Chrome tabs", detail: tabs.length ? `${tabs.length} web page tab(s) open${origins ? " at these origins" : ""}` : "no web page open (chrome:// pages are not counted)" });
  return out;
}

/** Is a browser connected now? Doctor reads tabs only then: it must not start the SAP window by asking for them. */
export const chromeAttached = (): boolean => connection?.browser.isConnected() === true;

/**
 * What to tell the agent when no SAP session is found and the browser is the
 * SAP window: the user has to open SAP there and log on. undefined in attach
 * mode, with SAP_CHROME_CDP, and while no window is connected (the error of
 * the failed start says more then).
 */
export function noSessionHint(env: Record<string, string | undefined>): string | undefined {
  try {
    if (!usesSapWindow(env) || !connection?.sapWindow || !connection.browser.isConnected()) return undefined;
  } catch {
    return undefined;
  }
  if (!chromeHeadless(env))
    return "The server has a Chrome window open for SAP (the SAP window), and no SAP screen is in it. Ask the user to open their SAP address in that window (Web GUI or the Fiori launchpad) and log on, then call sap_sessions again. This server never logs on.";
  const inspect = inspectStatus();
  if (inspect?.listening || inspect?.inUse)
    return `The server's SAP window runs headless (no screen), and no SAP screen is in it. ${howToInspect(inspect.address.port)} Then call sap_sessions again. This server never logs on.`;
  return `The server's SAP window runs headless (no screen), so nobody can log on in it${inspect?.error ? ` (SAP_CHROME_INSPECT: ${inspect.error})` : ""}. ${NO_INSPECT}`;
}

const howToInspect = (port: number) =>
  `Ask the user to open chrome://inspect in their own Chrome (edge://inspect in Edge), add localhost:${port} (or the host port they published) under Discover network targets if it is not listed, click inspect under the SAP page and log on there.`;
const NO_INSPECT = "Ask the user to set SAP_CHROME_INSPECT and restart the agent (docs/guides/docker.md), or to set SAP_CHROME_CDP to a Chrome they are logged on in. This server never logs on.";

/**
 * For the server's instructions: where the user logs on when the SAP window is
 * headless (SAP_CHROME_HEADLESS=on, as in the Docker image). Undefined when the
 * window shows, or the server works in another Chrome.
 */
export function headlessLogon(env: Env, deps: Parameters<typeof bindRefusal>[1] = {}): string | undefined {
  try {
    if (!usesSapWindow(env) || !chromeHeadless(env)) return undefined;
    const address = inspectAddress(env);
    const refused = address && bindRefusal(address, deps);
    if (refused) return `The SAP window runs headless and nobody can log on in it: ${refused} Ask the user to change it and restart the agent. This server never logs on.`;
    if (address) return `The SAP window runs headless: when SAP shows its logon page, ${howToInspect(address.port).replace(/^Ask/, "ask")}`;
  } catch {
    // A wrong value is said by doctor and by the first answer that needs Chrome.
  }
  return `The SAP window runs headless and nobody can log on in it. ${NO_INSPECT}`;
}

/** Doctor's word on how the user logs on in a headless SAP window: through SAP_CHROME_INSPECT. Undefined for a window that shows. */
export function headlessLogonCheck(env: Env, deps: Parameters<typeof bindRefusal>[1] = {}): DoctorCheck | undefined {
  if (!chromeHeadless(env)) return undefined;
  const check = "SAP window logon";
  let address;
  try {
    address = inspectAddress(env);
  } catch (e) {
    return { ok: false, check, detail: (e as Error).message.replace(/\.$/, ""), fix: "Set SAP_CHROME_INSPECT=9222, or 0.0.0.0:9222 in a container published with -p 127.0.0.1:9222:9222." };
  }
  if (!address)
    return {
      ok: false,
      check,
      detail: "the SAP window runs headless (SAP_CHROME_HEADLESS=on) and SAP_CHROME_INSPECT is not set: nobody can log on in it",
      fix: "Set SAP_CHROME_INSPECT (in a container: -e SAP_CHROME_INSPECT=0.0.0.0:9222 -p 127.0.0.1:9222:9222) and log on through chrome://inspect in your Chrome, or set SAP_CHROME_CDP to a Chrome you are logged on in. See docs/guides/docker.md.",
    };
  // An address the relay would refuse: said here, before the agent finds nobody can log on.
  const refused = bindRefusal(address, deps);
  if (refused) {
    const [detail, fix] = refused.split(/(?<=\.) (?=Set )/);
    return { ok: false, check, detail: (detail ?? refused).replace(/\.$/, ""), fix: fix ?? "Set SAP_CHROME_INSPECT=9222." };
  }
  // What was found; how to log on there is the route's → step (src/cli/route.ts).
  return { ok: true, check, detail: `through chrome://inspect at localhost:${address.port} (the window is headless; the MCP server relays it while it runs)` };
}

export interface OpenedWindow {
  /** true when the browser was started by this call. */
  started: boolean;
  /** "Chrome", "Microsoft Edge", ... */
  browser: string;
  version: string;
  profileDir: string;
  /** The addresses of the tabs open in the window. */
  tabs: string[];
}

/**
 * `sap-ui-automation browser`: opens the SAP window, or brings it to the
 * front when it runs. Only for SAP_BROWSER=launch without SAP_CHROME_CDP.
 */
export async function openSapWindow(env: Record<string, string | undefined>): Promise<OpenedWindow> {
  if (!usesSapWindow(env))
    throw new Error(
      env.SAP_CHROME_CDP?.trim()
        ? "SAP_CHROME_CDP is set: the server uses that Chrome and opens no window of its own."
        : extensionMode(env)
          ? "SAP_BROWSER=extension: the server uses your Chrome through the SAP UI MCP extension and opens no window of its own. Open SAP in that Chrome."
          : "SAP_BROWSER=attach: the server uses your everyday Chrome and opens no window of its own.",
    );
  const c = await chrome(env);
  if (!c.sapWindow) throw new Error("The SAP window could not be opened.");
  const opened = await ensureWindow(c, env);
  let pages = allPages(c.browser);
  // A window opened just now, or by Chrome's start, shows up a moment later.
  for (let i = 0; i < 30 && !pages.length; i++) {
    await new Promise((r) => setTimeout(r, 100));
    pages = allPages(c.browser);
  }
  const front = pages.find((p) => originOf(p.url())) ?? pages[0];
  await front?.bringToFront().catch(() => {});
  return { started: c.sapWindow.launched || opened, browser: c.endpoint.browser ?? "Chrome", version: c.browser.version(), profileDir: c.sapWindow.profileDir, tabs: pages.map((p) => p.url()) };
}
