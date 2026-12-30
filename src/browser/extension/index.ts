/**
 * The SAP UI MCP extension as a way into the user's Chrome or Edge: no remote
 * debugging switch, no "Allow?" prompt per connection, and only the tabs of
 * the sites the user allowed in the extension.
 *
 * One relay per process (relay.ts), started on first use. Its CDP endpoint is
 * handed to Playwright's `connectOverCDP` like any other Chrome endpoint.
 */
import type { DoctorCheck } from "../../core/types.js";
import type { Recorder } from "../../record/recorder.js";
import { type Brand, brandOfPath, brandOfUserAgent, browserName } from "../brand.js";
import type { ChromeEndpoint } from "../chrome.js";
import { allowedOrigins, originAllowed } from "../classify.js";
import { chromeCandidates } from "../launch.js";
import { formatCode, hmac, pairingFile, readOrCreateCode, sameSecret } from "./pairing.js";
import { randomBytes } from "node:crypto";
import { STORE_URL } from "./native.js";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { EXTENSION_PORTS, ExtensionRelay, statusSigned, type CopyStatus, type ExtensionInfo, type ExtensionSystem, type LogonOptions, type LogonResult, type PanelRecordRequest, type PanelRecordResult, type RecordingState } from "./relay.js";

type Env = Record<string, string | undefined>;

/** An MV3 service worker sleeps after 30 s idle; when asleep it reconnects on its next wake-up. */
const DEFAULT_WAIT_S = 35;

/** Edge installs from the Chrome Web Store once this is on; the extension id, and so the helper, stay the same. */
export const IN_EDGE = "In Edge: turn on Allow extensions from other stores at edge://extensions, then install from the Chrome Web Store.";
const INSTALL = `Install the SAP UI MCP extension from the Chrome Web Store (${STORE_URL}), then run \`npx -y sap-ui-automation setup --extension\` and restart your browser once. ${IN_EDGE}`;
const PAIR = `Pair it: click the SAP UI MCP icon in the browser's toolbar and Pair in the side panel (or run \`npx -y sap-ui-automation extension pair\` and paste the code it prints).`;

let relay: ExtensionRelay | undefined;
/** When the relay started listening: the wait for the extension counts from then, not again for every call. */
let startedAt = 0;
/** However long the relay has been waiting already, a call still gives the extension this long. */
const MIN_WAIT_MS = 2000;
let starting: Promise<ExtensionRelay> | undefined;

/** SAP_EXTENSION_WAIT seconds, else 35 s. */
function defaultWaitMs(env: Env): number {
  const s = Number(env.SAP_EXTENSION_WAIT);
  return (Number.isFinite(s) && s >= 0 && env.SAP_EXTENSION_WAIT?.trim() ? s : DEFAULT_WAIT_S) * 1000;
}

function wantedPort(env: Env): number | undefined {
  const raw = env.SAP_EXTENSION_PORT?.trim();
  if (!raw) return undefined;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`SAP_EXTENSION_PORT must be a port number (got "${raw}")`);
  return port;
}

/** The process's relay, started once. */
export async function extensionRelay(env: Env = process.env): Promise<ExtensionRelay> {
  if (relay) return relay;
  if (starting) return starting;
  starting = (async () => {
    const port = wantedPort(env);
    // The server's version goes in the relay's hello. Loaded here, not at the top: server.ts is large.
    const { SERVER_VERSION } = await import("../../mcp/server.js");
    const r = new ExtensionRelay({ code: readOrCreateCode(env).code, version: SERVER_VERSION, ...(port !== undefined ? { port } : {}) });
    await r.start();
    if (panel) r.setPanel(panel);
    if (recordWiring) {
      unwire = recordThrough(r, recordWiring.handler, recordWiring.recorder);
      if (recordWiring.last) r.recording(recordWiring.last);
    }
    startedAt = Date.now();
    relay = r;
    return r;
  })();
  try {
    return await starting;
  } finally {
    starting = undefined;
  }
}

/**
 * How long doctor waits for the extension even after a refusal: on a shared host (Citrix, Remote Desktop) another
 * user's extension tries this relay too, with its own code, before this user's extension connects (it looks at
 * new ports every 10 s).
 */
const REFUSAL_GRACE_MS = 12_000;

/**
 * Waits for the extension. Doctor (`stopOnRefusal`) stops at a refusal (wrong code, busy) once the relay has
 * listened for `graceMs`: the extension tries again only every 30 s, with the same code. The server itself waits
 * on: any local program can send a bad `auth`, and must not be able to cut the server's wait short.
 */
async function connected(r: ExtensionRelay, ms: number, stopOnRefusal = false, graceMs = REFUSAL_GRACE_MS): Promise<boolean> {
  if (r.extensionInfo().connected) return true;
  if (!stopOnRefusal) return r.waitForExtension(ms);
  const refusedNow = () => !!r.extensionInfo().lastRefusal && !r.extensionInfo().connected && Date.now() - startedAt >= graceMs;
  if (refusedNow()) return false;
  let poll: ReturnType<typeof setInterval> | undefined;
  const refused = new Promise<boolean>((resolve) => {
    poll = setInterval(() => {
      if (refusedNow()) resolve(false);
    }, 200);
  });
  try {
    return await Promise.race([r.waitForExtension(ms), refused]);
  } finally {
    clearInterval(poll);
  }
}

/** Another copy of the server on the extension's ports, as it answers GET /status. */
export interface OtherCopy {
  port: number;
  version: string;
  extension: boolean;
  extensionVersion?: string;
}

/** The first extension that connects to every copy of the server, not only to one. */
export const EVERY_COPY_VERSION = "0.6.0";

/** Is extension version `v` at least `min` (major.minor.patch)? An unknown version is not. */
export function versionAtLeast(v: string | undefined, min: string): boolean {
  const a = (v ?? "").split(".").map(Number);
  const b = min.split(".").map(Number);
  if (a.length < 2 || a.some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

/**
 * The other copies of the server on the extension's ports (an agent app may run several: the Claude desktop
 * app runs one per chat and agent panel), and whether the extension is connected to each: GET /status, all
 * ports at once, 1.5 s at most. A copy says it only when asked with this machine's pairing code `code`, and
 * signs its answer: on a shared host another user's copy, or a program squatting on a port, says nothing.
 */
export async function otherCopies(own: number, code: string, ports: readonly number[] = EXTENSION_PORTS, timeoutMs = 1500): Promise<OtherCopy[]> {
  const found = await Promise.all(
    ports
      .filter((p) => p !== own)
      .map(async (port): Promise<OtherCopy | undefined> => {
        try {
          const n = randomBytes(16).toString("base64url");
          const r = await fetch(`http://127.0.0.1:${port}/status?n=${n}&mac=${encodeURIComponent(hmac(code, "sap-gui-status-ask", n, ""))}`, { signal: AbortSignal.timeout(timeoutMs) });
          if (!r.ok) return undefined;
          const j = (await r.json()) as Partial<CopyStatus>;
          if (j?.server !== "sap-ui-automation" || typeof j.version !== "string" || typeof j.extension !== "boolean" || typeof j.mac !== "string") return undefined;
          const said = { version: j.version, extension: j.extension, ...(typeof j.extensionVersion === "string" ? { extensionVersion: j.extensionVersion } : {}) };
          if (!sameSecret(j.mac, hmac(code, "sap-gui-status-say", n, statusSigned(said)))) return undefined;
          // Only a version number goes into what the agent reads.
          const v = (x: unknown) => (typeof x === "string" && /^\d{1,4}(\.\d{1,4}){1,3}([.-][0-9A-Za-z.-]{1,40})?$/.test(x) ? x : undefined);
          const extensionVersion = v(said.extensionVersion);
          return { port, version: v(said.version) ?? "", extension: said.extension, ...(extensionVersion ? { extensionVersion } : {}) };
        } catch {
          return undefined;
        }
      }),
  );
  return found.filter((c): c is OtherCopy => c !== undefined);
}

/** The copy that holds the extension when this one has none (and the relay uses the port range), else undefined. */
async function holder(env: Env, r: ExtensionRelay): Promise<OtherCopy | undefined> {
  if (wantedPort(env) !== undefined || r.extensionInfo().connected) return undefined;
  return (await otherCopies(r.port, readOrCreateCode(env).code)).find((c) => c.extension);
}

/** How the user updates the extension: the store's copy updates by itself, an unpacked one does not. */
const UPDATE = `to ${EVERY_COPY_VERSION} or later (Chrome updates the store's copy by itself; an unpacked copy: \`npx -y sap-ui-automation@latest extension install\`, then reload it in chrome://extensions)`;

/**
 * The extension is connected to another copy of the server (`other`), not to this one (port `own`): what is
 * wrong, why, and what to do. Said by the agent, which asks the user, and by doctor (`doctor`), which runs a
 * copy of its own for a few seconds: a fixed port of its own would leave the extension on a port nobody uses.
 */
export function elsewhereStep(other: OtherCopy, own: number, doctor = false): { what: string; why: string; todo: string } {
  const what = `the SAP UI MCP extension is connected to another copy of sap-ui-automation (port ${other.port}), not to ${doctor ? "doctor's own" : "this one"} (port ${own})`;
  if (versionAtLeast(other.extensionVersion, EVERY_COPY_VERSION))
    return {
      what,
      why: "The extension connects to every copy unless its side panel names a fixed port.",
      todo: "clear Settings > Use a fixed port in the extension's side panel (if your IT set it, ask them), then click Reconnect next to it.",
    };
  const why = `${other.extensionVersion ? `The extension is ${other.extensionVersion}; versions` : "Versions"} before ${EVERY_COPY_VERSION} connect to one copy only, and an agent app may run several.`;
  if (doctor) return { what, why: `That copy can use it; doctor runs a copy of its own. ${why}`, todo: `update the extension ${UPDATE}, or close the agent app first, then run doctor again.` };
  return { what, why, todo: `update the extension ${UPDATE}. Until then, Settings > Use a fixed port ${own} in its side panel moves it to this copy, away from the other; clear that field after the update.` };
}

const capital = (t: string): string => `${t.charAt(0).toUpperCase()}${t.slice(1)}`;

/** The one step to take when no extension is connected. `chromeUp`: is Chrome running (undefined: unknown)? `other`: the copy that holds it. */
function missingStep(info: ExtensionInfo, waitedS: number, chromeUp?: boolean, other?: OtherCopy, own?: number): string {
  if (other && own !== undefined && info.lastRefusal !== "code") {
    const { what, why, todo } = elsewhereStep(other, own);
    return `${capital(what)}. ${why} Ask the user to ${todo}`;
  }
  if (info.lastRefusal === "code")
    return `The SAP UI MCP extension tried to connect with a pairing code that does not match this server's. Ask the user to click the extension's icon in their browser and Pair again (or run \`npx -y sap-ui-automation extension pair\` and paste the code it prints).`;
  if (info.lastRefusal === "busy") return "Another sap-ui-automation is connected to the user's SAP UI MCP extension already (one server at a time). Ask the user to close the other agent app that uses it, then click Reconnect in the extension's Settings.";
  if (info.attempts > 0) return `The SAP UI MCP extension reached the server but did not pair. ${PAIR}`;
  if (chromeUp === false) return `No Chrome or Edge is running, so the extension cannot connect. Ask the user to open their browser (the extension connects within a few seconds), then try again.`;
  return `No SAP UI MCP extension connected within ${waitedS} s${chromeUp ? " although the browser is running" : ""}: it is not installed, switched off in chrome://extensions (edge://extensions in Edge), or in another browser profile. ${INSTALL} Then: ${PAIR}`;
}

/**
 * How to tell whether Chrome, Edge, Brave or Chromium runs: a command, its arguments, and the test of its output.
 * `start`: the brand that would be started. Edge then counts only when it is that brand: Windows keeps
 * msedge.exe running in the background (startup boost), so a closed Chrome would look open.
 */
export function runningProbe(platform: NodeJS.Platform, start?: Brand): readonly [string, readonly string[], (out: string) => boolean] {
  const edge = start === undefined || start === "edge";
  if (platform === "win32") {
    const names = edge ? "chrome|msedge|brave" : "chrome|brave";
    return ["tasklist", ["/NH", "/FO", "CSV"], (out) => new RegExp(`^"(${names})\\.exe"`, "im").test(out)];
  }
  if (platform === "darwin") return ["pgrep", ["-x", edge ? "Google Chrome|Microsoft Edge|Brave Browser|Chromium" : "Google Chrome|Brave Browser|Chromium"], (out) => out.trim() !== ""];
  const names = edge ? "google-chrome|chromium|chrome-linux|/chrome|msedge|microsoft-edge[a-z-]*|brave|brave-browser" : "google-chrome|chromium|chrome-linux|/chrome|brave|brave-browser";
  return ["pgrep", ["-f", `(${names})( |$)`], (out) => out.trim() !== ""];
}

/** Is a Chromium browser the extension may live in running (Chrome, Edge, Brave, Chromium)? undefined when this cannot be told. `start` as in runningProbe. */
export function chromeRunning(platform: NodeJS.Platform = process.platform, start?: Brand): Promise<boolean | undefined> {
  const [cmd, args, test] = runningProbe(platform, start);
  return new Promise((resolve) => {
    execFile(cmd, [...args], { timeout: 3000, windowsHide: true }, (err, out) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return resolve(undefined);
      resolve(test(String(out ?? "")));
    });
  });
}

/** Where the browser the extension last connected from is kept: next to the pairing code. */
export function browserFile(platform: NodeJS.Platform = process.platform, env: Env = process.env, home: string = homedir()): string {
  const paths = platform === "win32" ? win32 : posix;
  return paths.join(paths.dirname(pairingFile(platform, env, home)), "extension-browser");
}

/** The browser the extension last connected from, as kept by rememberBrowser. */
export function rememberedBrowser(platform: NodeJS.Platform = process.platform, env: Env = process.env, home: string = homedir()): Brand | undefined {
  try {
    const brand = readFileSync(browserFile(platform, env, home), "utf8").trim();
    return brand === "edge" || brand === "chrome" ? brand : undefined;
  } catch {
    return undefined;
  }
}

let remembered: string | undefined;
/**
 * Keeps the brand of the extension's browser (from its user agent), so that the next server starts that browser.
 * Best effort; not with SAP_EXTENSION_CODE (tests, CI), where no pairing file is used either.
 */
export function rememberBrowser(userAgent: string | undefined, env: Env = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): void {
  if (!userAgent || env.SAP_EXTENSION_CODE?.trim()) return;
  const brand = brandOfUserAgent(userAgent);
  const file = browserFile(platform, env, home);
  if (remembered === `${file}=${brand}`) return;
  try {
    mkdirSync((platform === "win32" ? win32 : posix).dirname(file), { recursive: true });
    writeFileSync(file, `${brand}\n`);
    remembered = `${file}=${brand}`;
  } catch {
    // Nothing breaks without it: the installed browser is started instead.
  }
}

/**
 * The browser to start for the extension: Edge when the extension last connected from Edge; else the first
 * one installed (Chrome first, chromeCandidates), else Chrome. Brave sends no user agent token of its own.
 */
export function browserToStart(platform: NodeJS.Platform, env: Env, home: string, exists: (path: string) => boolean = existsSync, last: Brand | undefined = rememberedBrowser(platform, env, home)): Brand {
  if (last === "edge") return "edge";
  const found = chromeCandidates(platform, env, home).find(exists);
  return (found && brandOfPath(found)) || "chrome";
}

/** The command that starts the user's own browser of this brand (their profile, no debugging switch). */
export function startCommand(brand: Brand, platform: NodeJS.Platform): [string, string[]] {
  if (platform === "darwin") return ["open", ["-a", { chrome: "Google Chrome", edge: "Microsoft Edge", brave: "Brave Browser", chromium: "Chromium" }[brand]]];
  if (platform === "win32") return ["cmd", ["/c", "start", "", { chrome: "chrome", edge: "msedge", brave: "brave", chromium: "chromium" }[brand]]];
  return [{ chrome: "google-chrome", edge: "microsoft-edge", brave: "brave-browser", chromium: "chromium" }[brand], []];
}

/**
 * Starts the user's own browser (their profile, no debugging switch): the extension connects once it runs.
 * On by default on macOS and Windows, where a desktop is there; SAP_EXTENSION_START_CHROME=on|off decides.
 */
export function mayStartChrome(env: Env, platform: NodeJS.Platform = process.platform): boolean {
  const v = env.SAP_EXTENSION_START_CHROME?.trim().toLowerCase();
  if (v) return /^(on|true|1|yes)$/.test(v);
  return platform === "darwin" || platform === "win32";
}

function startChrome(brand: Brand, platform: NodeJS.Platform = process.platform): boolean {
  const [cmd, args] = startCommand(brand, platform);
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * The CDP endpoint of the extension relay, once the extension is connected
 * (waits up to `waitMs`, by default SAP_EXTENSION_WAIT seconds or 35 s, since
 * the extension's worker may be asleep). Throws with the one step to take.
 */
export async function extensionEndpoint(env: Env = process.env, waitMs: number = defaultWaitMs(env)): Promise<ChromeEndpoint> {
  const r = await extensionRelay(env);
  // The first call waits for the worker to wake; later ones (another surface, the next tool call) do not wait it all again.
  const left = Math.max(MIN_WAIT_MS, startedAt + waitMs - Date.now());
  if (!(await connected(r, Math.min(waitMs, left)))) throw new Error(missingStep(r.extensionInfo(), Math.round((Date.now() - startedAt) / 1000), undefined, await holder(env, r), r.port));
  const userAgent = r.extensionInfo().userAgent;
  rememberBrowser(userAgent, env);
  const version = /(?:Chrome|Chromium)\/([\d.]+)/.exec(userAgent ?? "")?.[1] ?? "";
  const browser = browserName(userAgent);
  return { url: r.cdpUrl, kind: "extension", from: `the SAP UI MCP extension in ${browser}${version ? ` ${version}` : ""} (port ${r.port})`, browser };
}

/**
 * The relay, once the extension is connected (waits like extensionEndpoint). `start`: when no browser is
 * running, start the user's (sap_logon: the agent asked to open a system) instead of only saying so.
 */
async function connectedRelay(env: Env, start = false): Promise<ExtensionRelay> {
  const r = await extensionRelay(env);
  if (r.extensionInfo().connected) return r;
  const waitMs = defaultWaitMs(env);
  // A worker that is awake connects within a second or two; one asleep wakes with its 30 s alarm.
  if (await connected(r, Math.min(3000, waitMs))) return r;
  const brand = browserToStart(process.platform, env, homedir());
  let up = r.extensionInfo().attempts > 0 ? true : await chromeRunning(process.platform, brand);
  if (up === false && start && mayStartChrome(env) && startChrome(brand)) {
    if (await connected(r, Math.max(waitMs, 20000))) return r;
    up = await chromeRunning(process.platform, brand);
  }
  const left = Math.max(MIN_WAIT_MS, startedAt + waitMs - Date.now());
  if (up !== false && (await connected(r, Math.min(waitMs, left)))) return r;
  throw new Error(missingStep(r.extensionInfo(), Math.round((Date.now() - startedAt) / 1000), up, await holder(env, r), r.port));
}

/** What the side panel shows of this server; kept for a relay started later. */
let panel: Record<string, unknown> | undefined;

/** The side panel's view of this server: the agent's name and what it may do. */
export function panelInfo(info: Record<string, unknown>): void {
  panel = info;
  relay?.setPanel(info);
}

/** One step of the agent for the side panel's activity list; dropped while no relay runs. */
export function panelActivity(event: Record<string, unknown>): void {
  relay?.tell(event);
}

type RecordHandler = (req: PanelRecordRequest) => Promise<PanelRecordResult>;
type PanelRecorder = Pick<Recorder, "onChange" | "refusePerson">;

/** The side panel's Start/Stop recording in this process, and the last recording state; kept for a relay started later. */
let recordWiring: { handler: RecordHandler; recorder: PanelRecorder; last?: RecordingState } | undefined;
/** Ends the running relay's subscription to the recorder: a relay that stopped hears no more notes. */
let unwire: (() => void) | undefined;
/** Ends the subscription that keeps the last recording state for a relay started later. */
let unwatch: (() => void) | undefined;

/**
 * Wires a relay to this process's recorder: the side panel's Start and Stop (mcp/record-panel.ts), the
 * "recording" notes, and the extension's managed policy recordingDisabled, which refuses a person
 * recording in the extension's tabs however it is started (the panel, sap_record watch, the CLI).
 */
export function recordThrough(r: ExtensionRelay, handler: RecordHandler, recorder: PanelRecorder): () => void {
  r.onRecord(handler);
  recorder.refusePerson = (info) => (info.id.startsWith("chrome:") ? r.recordingRefused : undefined);
  return recorder.onChange((state) => r.recording(state));
}

/** Lets the side panel start and stop a person recording in this process, now or once the relay runs. */
export function panelRecording(handler: RecordHandler, recorder: PanelRecorder): void {
  const wiring: { handler: RecordHandler; recorder: PanelRecorder; last?: RecordingState } = { handler, recorder };
  recordWiring = wiring;
  unwatch?.();
  unwatch = recorder.onChange((state) => (wiring.last = state));
  if (relay) {
    unwire?.();
    unwire = recordThrough(relay, handler, recorder);
  }
}

/** The SAP systems registered in the extension: what sap_systems lists and sap_logon opens. */
export const extensionSystems = {
  list: async (env: Env = process.env): Promise<ExtensionSystem[]> => (await connectedRelay(env)).systems(),
  logon: async (system: string, env: Env = process.env, options: LogonOptions = {}): Promise<LogonResult> => (await connectedRelay(env, true)).logon(system, options),
};

/**
 * What sap_sessions adds when the extension gave tabs to another copy of the server (another chat or agent panel
 * of the agent app): one copy drives a tab at a time, until it stops. `listed`: sessions are listed above it, so
 * one line is enough. undefined when there are none.
 */
export function elsewhereHint(info: ExtensionInfo | undefined = relay?.extensionInfo(), listed = false): string | undefined {
  const e = info?.elsewhere;
  if (!e?.tabs) return undefined;
  const tabs = e.tabs === 1 ? "1 SAP tab is" : `${e.tabs} SAP tabs are`;
  const where = e.ports.length ? ` (port ${e.ports.join(", ")})` : "";
  if (listed) return `(${e.tabs === 1 ? "1 more SAP tab is" : `${e.tabs} more SAP tabs are`} held by another copy of sap-ui-automation${where}.)`;
  return `${tabs} held by another copy of sap-ui-automation${where}, such as another chat or agent panel: a tab belongs to one copy until that copy stops. sap_logon opens a tab of this chat's own.`;
}

/**
 * Why no session was found (registry, sdk/session.ts connect): the tabs another copy holds, a tab of a chat's own (as
 * elsewhereHint offers it: an MCP chat reads this too), and how each kind of copy lets go of them. The CLI daemon and a
 * paused `test --debug` run are copies too: one holds the tabs the other needs (SAP-48 G6). undefined when no tab is
 * held elsewhere.
 */
export function heldElsewhere(info: ExtensionInfo | undefined = relay?.extensionInfo()): string | undefined {
  const e = info?.elsewhere;
  if (!e?.tabs) return undefined;
  const where = e.ports.length ? ` (port ${e.ports.join(", ")})` : "";
  return `${e.tabs === 1 ? "1 SAP tab is" : `${e.tabs} SAP tabs are`} held by another copy of sap-ui-automation${where}: a tab belongs to one copy until that copy stops. In a chat, sap_logon opens a tab of the chat's own. Else that copy lets go: the CLI daemon with sap-ui-automation daemon stop, a paused test --debug run with sap-ui-automation test --step <id> stop, another chat or agent panel when it ends.`;
}

/** sap_systems and sap_logon's way to the extension (server.ts SystemsAccess), for one environment. */
export function systemsAccess(env: Env) {
  return {
    list: () => extensionSystems.list(env),
    logon: (name: string, options?: LogonOptions) => extensionSystems.logon(name, env, options),
    looksAt: (url: string) => originAllowed(url, allowedOrigins(env)),
    panel: panelInfo,
    activity: panelActivity,
    elsewhere: (listed: boolean) => elsewhereHint(undefined, listed),
  };
}

/** Setup checks: is the extension installed, paired, connected; when not, the one step to take. */
export async function extensionDoctor(env: Env = process.env, waitMs: number = defaultWaitMs(env), graceMs = REFUSAL_GRACE_MS): Promise<DoctorCheck[]> {
  const check = "Chrome extension";
  let r: ExtensionRelay;
  try {
    r = await extensionRelay(env);
  } catch (e) {
    return [{ ok: false, check, detail: (e as Error).message, fix: "Close the other program on the extension's port, or set SAP_EXTENSION_PORT and the same port in the extension's options." }];
  }
  const left = Math.max(MIN_WAIT_MS, startedAt + waitMs - Date.now());
  if (!(await connected(r, Math.min(waitMs, left), true, graceMs))) {
    const info = r.extensionInfo();
    const other = info.lastRefusal === "code" ? undefined : await holder(env, r);
    if (other) {
      const { what, why, todo } = elsewhereStep(other, r.port, true);
      return [{ ok: false, check, detail: what, fix: `${why} ${capital(todo)}` }];
    }
    if (info.lastRefusal === "code") return [{ ok: false, check, detail: "the extension is installed but holds another pairing code", fix: 'Click the extension\'s icon and Pair again (or run `npx -y sap-ui-automation extension pair` and paste the code it prints).' }];
    if (info.attempts > 0) return [{ ok: false, check, detail: "the extension is installed but not paired with this server", fix: PAIR.replace(/^Pair it:/, "Pair the extension:") }];
    return [{ ok: false, check, detail: `no SAP UI MCP extension connected to port ${r.port} within ${Math.round(waitMs / 1000)} s`, fix: `Add the SAP UI MCP extension from the Chrome Web Store (${STORE_URL}), run \`npx -y sap-ui-automation setup --extension\`, restart your browser, then click the extension's icon and Pair. ${IN_EDGE}` }];
  }
  const info = r.extensionInfo();
  rememberBrowser(info.userAgent, env);
  const version = /(?:Chrome|Chromium)\/([\d.]+)/.exec(info.userAgent ?? "")?.[1];
  const systems = await r.systems().catch(() => undefined);
  const { nativeHostAnswers } = await import("./native.js");
  const out: DoctorCheck[] = [
    {
      ok: true,
      check,
      detail: `${info.extensionVersion || "?"}, paired${version ? `, in ${browserName(info.userAgent)} ${version}` : ""} (port ${r.port}); ${info.tabs} tab(s) of its SAP systems open`,
    },
    systems?.length
      ? { ok: true, check: "SAP systems", detail: systems.map((x) => `${x.name}${x.logon === "password" ? " (logs on by itself)" : x.logon === "sso" ? " (single sign-on)" : ""}`).join(", ") }
      : { ok: false, check: "SAP systems", detail: "none registered in the extension", fix: "Open your SAP system in your browser, click the extension's icon and \"Add This SAP Page\"." },
  ];
  const helper = nativeHostAnswers(process.platform, homedir(), env);
  // Windows: a registry key that could not be written. It matters for the browser the extension runs in.
  const runsIn = brandOfUserAgent(info.userAgent) === "edge" ? "Microsoft Edge" : "Google Chrome";
  out.push(
    helper.ok && helper.missing?.includes(runsIn)
      ? { ok: false, check: "Extension helper", detail: `not registered for ${runsIn}, where the extension runs (its registry key is missing)`, fix: "Run `npx -y sap-ui-automation extension install` again, then restart your browser." }
      : helper.ok
        ? { ok: true, check: "Extension helper", detail: `answers; passwords go to ${helper.keychain ?? "no keychain (none found: the extension saves no password)"}${helper.missing?.length ? `; not registered for ${helper.missing.join(" and ")}` : ""}` }
        : { ok: false, check: "Extension helper", detail: `${helper.error ?? "not installed"} (without it the extension saves no password)`, fix: "Run `npx -y sap-ui-automation extension install`, then restart your browser (again after changing Node.js)." },
  );
  return out;
}

/** Stops the relay: the extension and Playwright see their sockets close. */
export async function stopExtensionRelay(): Promise<void> {
  const r = relay ?? (starting ? await starting.catch(() => undefined) : undefined);
  relay = undefined;
  unwire?.();
  unwire = undefined;
  await r?.close();
}

/** What `sap-ui-automation extension pair` prints. */
export function extensionPairCommand(env: Env = process.env): string[] {
  const { code, file } = readOrCreateCode(env);
  return [
    "Pairing code for the SAP UI MCP extension:",
    "",
    `  ${formatCode(code)}`,
    "",
    file ? `It is kept in ${file} (readable only by you).` : "It comes from SAP_EXTENSION_CODE.",
    "In your browser, click the SAP UI MCP extension's icon, open Pair with a code instead and paste the code. Pair once per browser profile.",
    "Not installed yet? Add SAP UI MCP from the Chrome Web Store (" + STORE_URL + "), then run `npx -y sap-ui-automation setup --extension`. " + IN_EDGE,
  ];
}

export { CdpError, ExtensionRelay, type ExtensionInfo, type ExtensionSystem, type LogonOptions, type LogonResult, type PanelRecordRequest, type PanelRecordResult, type RecordingState } from "./relay.js";
export { formatCode, normalizeCode, pairingFile, readOrCreateCode } from "./pairing.js";
