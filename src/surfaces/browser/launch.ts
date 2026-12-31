/**
 * The SAP window: a Chrome the server starts itself, so that the user sets
 * nothing up in Chrome (no chrome://inspect, no --remote-debugging-port).
 *
 * `SAP_BROWSER=launch` (the default) starts the installed Google Chrome (or,
 * without it, Microsoft Edge, Chromium or Brave: `chromeCandidates`) with
 * a profile directory of the server's own and a DevTools port that Chrome
 * chooses (`--remote-debugging-port=0`). Chrome writes the port and its
 * browser path to `DevToolsActivePort` in that directory; the server reads
 * the file, as it does for the user's everyday Chrome in attach mode.
 *
 * - Chrome is started detached and is never closed by the server: every new
 *   agent session starts a new server process, and the SAP logon must stay.
 * - A server that starts while the window runs finds it through the same file
 *   and connects to it. A file left by a Chrome that has ended is not
 *   believed: its port must answer as that Chrome (`/json/version`).
 * - Two servers that start at the same moment both start Chrome; Chrome's own
 *   profile lock makes the second one hand over to the first and end, and
 *   both servers read the first one's port.
 * - The window opens on the last SAP address the server saw in it (kept in a
 *   small JSON file next to the profile), else on `SAP_START_URL`, else on a
 *   local page that says what to do.
 *
 * With `SAP_CHROME_HEADLESS=on` the window has no window: on a machine or in
 * a container with no screen. The user then logs on through `chrome://inspect`
 * in their own Chrome (`SAP_CHROME_INSPECT`, inspect.ts).
 *
 * `SAP_BROWSER=attach` is the other mode: the user's everyday Chrome, found
 * as before (see chrome.ts). `SAP_CHROME_CDP`, when set, wins over both.
 *
 * Nothing here talks CDP: this file finds Chrome, starts it and names its
 * endpoint. chrome.ts connects.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { NotOpenYet } from "../../core/types.js";
import { type Brand, BRAND_NAMES, brandOfPath } from "./brand.js";
import { originOf } from "./classify.js";

type Env = Record<string, string | undefined>;

export type BrowserMode = "launch" | "attach" | "extension";

/** `SAP_BROWSER`: launch (default), attach, or extension (src/surfaces/browser/extension/). */
export function browserMode(env: Env): BrowserMode {
  const raw = (env.SAP_BROWSER ?? "").trim().toLowerCase();
  if (!raw || raw === "launch") return "launch";
  if (raw === "attach") return "attach";
  if (raw === "extension") return "extension";
  throw new Error(`SAP_BROWSER must be launch, attach or extension (got "${env.SAP_BROWSER}")`);
}

const paths = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

/**
 * Where an installed Chromium browser can be, in the order tried: Google
 * Chrome, then Microsoft Edge, then Chromium, then Brave.
 */
export function chromeCandidates(platform: NodeJS.Platform, env: Env, home: string = homedir()): string[] {
  if (platform === "darwin") {
    const apps: [string, string][] = [
      ["Google Chrome.app", "Google Chrome"],
      ["Microsoft Edge.app", "Microsoft Edge"],
      ["Chromium.app", "Chromium"],
      ["Brave Browser.app", "Brave Browser"],
    ];
    return apps.flatMap(([app, exe]) => {
      const tail = posix.join(app, "Contents", "MacOS", exe);
      return [posix.join("/Applications", tail), posix.join(home, "Applications", tail)];
    });
  }
  if (platform === "win32") {
    const programFiles = env.PROGRAMFILES || "C:\\Program Files";
    const programFilesX86 = env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
    const at = (roots: string[], ...tail: string[]) => roots.map((r) => win32.join(r, ...tail));
    return [
      ...new Set([
        ...at([programFiles, programFilesX86, localAppData], "Google", "Chrome", "Application", "chrome.exe"),
        // Edge is installed under Program Files (x86), even on 64-bit Windows.
        ...at([programFilesX86, programFiles, localAppData], "Microsoft", "Edge", "Application", "msedge.exe"),
        ...at([localAppData], "Chromium", "Application", "chrome.exe"),
        ...at([programFiles, programFilesX86, localAppData], "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      ]),
    ];
  }
  // Linux and the like: the names on PATH and in the usual folders (a client started from the desktop may have a short PATH), then each browser's own folder.
  const dirs = [...(env.PATH ?? "").split(":").filter(Boolean), "/usr/bin", "/usr/local/bin", "/snap/bin"];
  const onPath = (...names: string[]) => names.flatMap((n) => dirs.map((d) => posix.join(d, n)));
  return [
    ...new Set([
      ...onPath("google-chrome", "google-chrome-stable"),
      "/opt/google/chrome/chrome",
      ...onPath("microsoft-edge", "microsoft-edge-stable"),
      "/opt/microsoft/msedge/msedge",
      ...onPath("chromium", "chromium-browser"),
      ...onPath("brave-browser"),
      "/opt/brave.com/brave/brave",
    ]),
  ];
}

/** The browser a program file belongs to, for messages. */
export function browserOfPath(exe: string): string {
  const brand = brandOfPath(exe);
  // SAP_CHROME_PATH may name any program file.
  return brand ? BRAND_NAMES[brand] : "The browser";
}

/** What to do when no browser is found; doctor and the route show it as the fix. */
export const INSTALL_BROWSER = "Install Google Chrome (https://www.google.com/chrome/) or Microsoft Edge, or set SAP_CHROME_PATH to the program file of a Chromium-based browser.";

/** The Chrome to start: `SAP_CHROME_PATH` when set (it must exist), else the first candidate that exists. Throws with the step to take. */
export function findChrome(platform: NodeJS.Platform, env: Env, home: string = homedir(), exists: (path: string) => boolean = existsSync): string {
  const named = env.SAP_CHROME_PATH?.trim();
  if (named) {
    if (!exists(named)) throw new Error(`SAP_CHROME_PATH names ${named}, which does not exist. Set SAP_CHROME_PATH to the program file of your browser, or unset it to let the server find Chrome or Edge.`);
    return named;
  }
  const found = chromeCandidates(platform, env, home).find(exists);
  if (found) return found;
  throw new Error(
    `No Chrome or Edge was found on this machine. ${INSTALL_BROWSER} To use a browser that already runs, set SAP_BROWSER=attach.`,
  );
}

/**
 * The profile directory of the SAP window: `SAP_CHROME_PROFILE` when set, else a folder of the server's own,
 * one per brand. Two brands never share a profile (Chrome and Edge each change its files in their own way);
 * Chrome keeps "chrome", the folder it always had, so its logons stay.
 */
export function sapProfileDir(platform: NodeJS.Platform, env: Env, home: string = homedir(), brand: Brand = "chrome"): string {
  const named = env.SAP_CHROME_PROFILE?.trim();
  if (named) return named;
  const app = "sap-ui-automation";
  if (platform === "win32") return win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), app, brand);
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", app, brand);
  return posix.join(env.XDG_DATA_HOME || posix.join(home, ".local", "share"), app, brand);
}

/** The browser the SAP window starts and its profile directory; `exe` is undefined (with `problem`) when none is installed. */
function sapBrowser(platform: NodeJS.Platform, env: Env, home: string, exists?: (path: string) => boolean): { exe?: string; problem?: Error; profileDir: string } {
  try {
    const exe = findChrome(platform, env, home, exists);
    return { exe, profileDir: sapProfileDir(platform, env, home, brandOfPath(exe) ?? "chrome") };
  } catch (e) {
    return { problem: e as Error, profileDir: sapProfileDir(platform, env, home) };
  }
}

/** `s` without the characters of `chars` at its end. A loop: a regex such as /\/+$/ is slow on a long run of them that does not end the string. */
export function trimEndOf(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s.charAt(end - 1))) end--;
  return s.slice(0, end);
}

/** The small JSON file next to the profile directory: the last SAP address seen in the window. */
export const stateFile = (profileDir: string): string => `${trimEndOf(profileDir, "\\/")}.json`;
/**
 * The part of a SAP address worth opening again: origin and path, with the
 * client and the language. The rest of the query and the hash are dropped
 * (they name a transaction, an app or a session, not the system).
 */
export function startAddressOf(url: string): string | undefined {
  if (!originOf(url)) return undefined;
  const u = new URL(url);
  const keep = new URLSearchParams();
  for (const k of ["sap-client", "sap-language"]) {
    const v = u.searchParams.get(k);
    if (v) keep.set(k, v);
  }
  const q = keep.toString();
  return `${u.origin}${u.pathname}${q ? `?${q}` : ""}`;
}

/** The last SAP address the server saw in the window, if the file holds one. */
export async function lastSapAddress(profileDir: string): Promise<string | undefined> {
  try {
    const state = JSON.parse(await readFile(stateFile(profileDir), "utf8")) as { lastSapUrl?: unknown };
    return typeof state.lastSapUrl === "string" && originOf(state.lastSapUrl) ? state.lastSapUrl : undefined;
  } catch {
    return undefined;
  }
}

const remembered = new Map<string, string>();

/** Keeps the address of a SAP tab of the window for the next start. Writes only when it changed; never throws. */
export async function rememberSapAddress(profileDir: string, url: string): Promise<void> {
  const address = startAddressOf(url);
  if (!address || remembered.get(profileDir) === address) return;
  remembered.set(profileDir, address);
  try {
    await writeFile(stateFile(profileDir), `${JSON.stringify({ lastSapUrl: address }, null, 2)}\n`);
  } catch {
    remembered.delete(profileDir);
  }
}

/** What the window opens on: the last SAP address, else SAP_START_URL, else an empty tab for the user to type the address in. */
export async function startUrl(env: Env, profileDir: string): Promise<string> {
  const last = await lastSapAddress(profileDir);
  if (last) return last;
  const named = env.SAP_START_URL?.trim();
  if (named) {
    if (!originOf(named)) throw new Error(`SAP_START_URL must be an http or https address (got "${named}")`);
    return named;
  }
  return "about:blank";
}

/** `DevToolsActivePort`: the port on the first line, the browser's WebSocket path on the second. */
function parseActivePort(content: string): { port: number; path: string } | undefined {
  const [rawPort, rawPath] = content
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!rawPort || !rawPath || !/^\d+$/.test(rawPort) || !rawPath.startsWith("/")) return undefined;
  const port = Number(rawPort);
  return port > 0 && port <= 65535 ? { port, path: rawPath } : undefined;
}

export interface SapWindowEndpoint {
  /** ws://127.0.0.1:<port>/devtools/browser/<id> */
  url: string;
  port: number;
  /** The browser's user agent, from /json/version: says whether it is Chrome or Edge. */
  userAgent?: string;
}

/**
 * The endpoint of the Chrome that runs on this profile directory, or
 * undefined: no `DevToolsActivePort`, or one left by a Chrome that has ended.
 * The port must answer `/json/version` with the browser path the file names,
 * so a port that another program took over since is not mistaken for Chrome.
 */
export async function runningSapWindow(profileDir: string, platform: NodeJS.Platform = process.platform): Promise<SapWindowEndpoint | undefined> {
  let content: string;
  try {
    content = await readFile(paths(platform).join(profileDir, "DevToolsActivePort"), "utf8");
  } catch {
    return undefined;
  }
  const named = parseActivePort(content);
  if (!named) return undefined;
  try {
    const r = await fetch(`http://127.0.0.1:${named.port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return undefined;
    const version = (await r.json()) as { webSocketDebuggerUrl?: unknown; "User-Agent"?: unknown };
    if (typeof version.webSocketDebuggerUrl !== "string" || new URL(version.webSocketDebuggerUrl).pathname !== named.path) return undefined;
    const userAgent = version["User-Agent"];
    return { url: `ws://127.0.0.1:${named.port}${named.path}`, port: named.port, ...(typeof userAgent === "string" ? { userAgent } : {}) };
  } catch {
    return undefined;
  }
}

/** `SAP_CHROME_HEADLESS`: start the SAP window without a window (a machine or container with no screen). Off by default. */
export function chromeHeadless(env: Env): boolean {
  const raw = (env.SAP_CHROME_HEADLESS ?? "").trim().toLowerCase();
  if (!raw || raw === "off" || raw === "false" || raw === "0") return false;
  if (raw === "on" || raw === "true" || raw === "1") return true;
  throw new Error(`SAP_CHROME_HEADLESS must be on or off (got "${env.SAP_CHROME_HEADLESS}")`);
}

/** Is the SAP window used: launch mode, and no endpoint named in SAP_CHROME_CDP? */
export const usesSapWindow = (env: Env): boolean => !env.SAP_CHROME_CDP?.trim() && browserMode(env) === "launch";

/**
 * The SAP window this server starts has no screen (SAP_CHROME_HEADLESS=on, or --headless in SAP_CHROME_ARGS):
 * nobody can see its tabs, so a write refused there cannot be left on the screen for the user. False for the
 * user's own Chrome (extension), and for a Chrome reached with SAP_CHROME_CDP, whose window the server cannot
 * tell (docs/concepts/safety.md).
 */
export function sapWindowHeadless(env: Env): boolean {
  try {
    // SAP_CHROME_ARGS comes after the server's own switches and wins (chromeArgs).
    return usesSapWindow(env) && (chromeHeadless(env) || /(^|\s)--headless(=\S*)?(\s|$)/.test(env.SAP_CHROME_ARGS ?? ""));
  } catch {
    // A wrong value is said by doctor and by the first answer that needs Chrome.
    return false;
  }
}

/** The switches Chrome is started with. No --enable-automation: the window shows no "controlled by automated test software" bar. */
export function chromeArgs(env: Env, profileDir: string, url: string, platform: NodeJS.Platform = process.platform): string[] {
  const extra = (env.SAP_CHROME_ARGS ?? "").split(/\s+/).filter(Boolean);
  // Headless, the window is 800x600 unless told: Web GUI then draws fewer rows of a list or a tree. SAP_CHROME_ARGS comes after, and wins.
  // On macOS a headless Chrome's first start can wait for a keychain prompt ("Chrome Safe Storage") that nobody
  // sees: it opens its port but never answers (macOS CI runners, Chrome for Testing). Chrome's mock keychain then.
  const headless = chromeHeadless(env) ? ["--headless", "--window-size=1440,900", ...(platform === "darwin" ? ["--use-mock-keychain"] : [])] : [];
  return [`--user-data-dir=${profileDir}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", ...headless, ...extra, url];
}

/** A started Chrome, as much as the launcher needs of it. */
export interface Started {
  /** Resolves with the exit code when the process ends, and rejects when it could not be started. */
  exited: Promise<number | null>;
  /** What the browser wrote to stderr, once it has ended: the reason it gave. */
  output?: () => string;
}
export type Starter = (exe: string, args: string[]) => Started;

/**
 * Starts Chrome detached, with no pipes to this process: it lives on when the server ends. Its stderr goes
 * to a file in its own profile folder (a pipe would break when the server ends; the folder is the user's,
 * made by the server), read only when it ends at once.
 */
export const startDetached: Starter = (exe, args) => {
  const profile = args.find((a) => a.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length);
  const log = profile ? join(profile, "sap-ui-automation-start.log") : undefined;
  let fd: number | "ignore" = "ignore";
  try {
    if (log) fd = openSync(log, "w", 0o600);
  } catch {
    // The folder cannot take the file: the browser's reason is lost, the start is not.
  }
  const child = spawn(exe, args, { detached: true, stdio: ["ignore", "ignore", fd], windowsHide: false });
  if (typeof fd === "number") closeSync(fd);
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  child.unref();
  const output = () => {
    try {
      return log ? readFileSync(log, "utf8") : "";
    } catch {
      return "";
    }
  };
  return { exited, output };
};

/**
 * Why a browser that ended at once ended, from its stderr, as the step to take. Chromium's usual
 * reasons on Linux (sandbox, root, a missing library, no screen) get their fix; anything else is its last line, quoted. Undefined when it said nothing.
 */
export function whyBrowserEnded(output: string): string | undefined {
  if (/No usable sandbox/i.test(output))
    return "It said \"No usable sandbox!\": this Linux (Ubuntu 23.10 or later, through AppArmor) does not let it start its sandbox, as with Chrome for Testing and some Chromium builds. Install Google Chrome from https://www.google.com/chrome/ (its .deb brings the AppArmor profile it needs) and unset SAP_CHROME_PATH. In a container only, set SAP_CHROME_ARGS=--no-sandbox.";
  if (/Running as root without --no-sandbox/i.test(output))
    return "It said \"Running as root without --no-sandbox\": run the server as a normal user. In a container only, set SAP_CHROME_ARGS=--no-sandbox.";
  const lib = /error while loading shared libraries: (\S+?):/.exec(output);
  if (lib)
    return `It lacks the system library ${lib[1]}. Install Google Chrome from https://www.google.com/chrome/ (its package brings what it needs), or install the browser's dependencies (for Chrome for Testing: npx @puppeteer/browsers install chrome@stable --install-deps, as root). In a container, the image ghcr.io/didroai/sap-ui-mcp has them.`;
  if (/Missing X server or \$DISPLAY|cannot open display/i.test(output)) return "It found no screen (no X server or $DISPLAY): set SAP_CHROME_HEADLESS=on on a machine without a screen.";
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^#\d+ 0x|^\[end of stack trace\]|^Received signal|^(r\w{1,2}|trp|cr2|msk|err|eflags|gs|fs|ss|cs):/i.test(l));
  const last = lines.findLast((l) => /:FATAL:/.test(l)) ?? lines.at(-1);
  if (!last) return undefined;
  // Chromium's log prefix: [pid:tid:date/time:LEVEL:file.cc(line)]
  const text = last.replace(/^\[\d+:\d+:[^\]]*\]\s*/, "");
  return `It said: "${text.length > 300 ? `${text.slice(0, 300)}…` : text}"`;
}

export interface LaunchOptions {
  platform?: NodeJS.Platform;
  home?: string;
  start?: Starter;
  exists?: (path: string) => boolean;
  /** How long Chrome has to write its port. */
  timeoutMs?: number;
  /** false: only a window that runs already is used; none is started (doctor). */
  launch?: boolean;
  /** How long after Chrome's process ended its port is still waited for (a Chrome that handed over to a running one). */
  graceMs?: number;
}

export interface SapWindow extends SapWindowEndpoint {
  profileDir: string;
  /** true when this call started Chrome; false when the window ran already. */
  launched: boolean;
}

/** Said when a call that must not start Chrome finds no SAP window. */
export const NOT_RUNNING = "The SAP window is not running.";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The SAP window's endpoint: the Chrome that already runs on the profile
 * directory, else a Chrome started now. Throws with the step to take when
 * Chrome is not installed, cannot start, or does not open its port.
 */
export async function ensureSapWindow(env: Env, options: LaunchOptions = {}): Promise<SapWindow> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const found = sapBrowser(platform, env, home, options.exists);
  const { profileDir } = found;
  const running = await runningSapWindow(profileDir, platform);
  if (running) return { ...running, profileDir, launched: false };
  if (options.launch === false) throw new NotOpenYet(NOT_RUNNING);
  if (!found.exe) throw found.problem ?? new Error("No Chrome or Edge was found on this machine.");
  const exe = found.exe;
  await mkdir(profileDir, { recursive: true });
  const url = await startUrl(env, profileDir);
  let ended: { code: number | null; at: number } | undefined;
  let failed: Error | undefined;
  const started = (options.start ?? startDetached)(exe, chromeArgs(env, profileDir, url, platform));
  started.exited.then(
    (code) => {
      ended = { code, at: Date.now() };
    },
    (e: unknown) => {
      failed = e as Error;
    },
  );

  const timeoutMs = options.timeoutMs ?? 30_000;
  const graceMs = options.graceMs ?? 4000;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const up = await runningSapWindow(profileDir, platform);
    if (up) return { ...up, profileDir, launched: true };
    if (failed) throw new Error(`The browser could not be started (${exe}): ${failed.message}. Set SAP_CHROME_PATH to the program file of your browser.`);
    if (ended && Date.now() - ended.at > graceMs) {
      if (ended.code === 0)
        throw new Error(
          `${browserOfPath(exe)} started and ended at once without opening the SAP window's port. Another window of that browser, which this server cannot reach, may already use the profile ${profileDir}: close that window, then try again.`,
        );
      const why = whyBrowserEnded(started.output?.() ?? "");
      throw new Error(
        `${browserOfPath(exe)} ended at once (exit code ${ended.code ?? "none"}) and opened no window. ${why ?? `Start it by hand to see why: "${exe}" --user-data-dir="${profileDir}".${chromeHeadless(env) ? "" : " On a machine without a screen the browser cannot open a window: set SAP_CHROME_HEADLESS=on there."}`}`,
      );
    }
    if (Date.now() > deadline) throw new Error(`${browserOfPath(exe)} was started (${exe}) but did not open the SAP window within ${Math.round(timeoutMs / 1000)} s. Look for a browser window that waits for an answer, then try again.`);
    await sleep(100);
  }
}

export interface SapWindowStatus {
  profileDir: string;
  /** The Chrome that would be started; undefined when none is found (see `problem`). */
  exe?: string;
  problem?: string;
  /** The window, when it runs now. */
  running?: SapWindowEndpoint;
}

/** What doctor says about the SAP window. Starts nothing. */
export async function sapWindowStatus(env: Env, options: Pick<LaunchOptions, "platform" | "home" | "exists"> = {}): Promise<SapWindowStatus> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const found = sapBrowser(platform, env, home, options.exists);
  const { profileDir } = found;
  const out: SapWindowStatus = { profileDir };
  if (found.exe) out.exe = found.exe;
  if (found.problem) out.problem = found.problem.message;
  const running = await runningSapWindow(profileDir, platform);
  if (running) out.running = running;
  return out;
}
