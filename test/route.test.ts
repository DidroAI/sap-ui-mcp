/**
 * How far each route is from a first verified read (src/cli/route.ts): installed, waiting for
 * sign-in, attached, first screen read, and the one next action of each, for the SAP window
 * (launch), your Chrome over CDP (attach), the Chrome extension and SAP GUI scripting. The
 * browser routes run on FakeSurface (test/fakes.ts), SAP GUI scripting on the fake SAP GUI host
 * (test/sapgui/fixtures.ts). Then doctor and setup show it, with the write mode.
 *
 * The DIAG network reader is not covered: PR #47 rewrites its router and who owns it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctorReport } from "../src/cli/doctor.js";
import { ASK_AGENT, browserRoute, chosenRoute, entryWriteMode, PAIR_STEP, probeRoute, readOf, type RouteState, routeLine, routesOf, writeMode } from "../src/cli/route.js";
import { setupCommand } from "../src/cli/setup.js";
import { NotOpenYet, type Surface } from "../src/core/types.js";
import type { Screen, SessionsFacts, Transport } from "../src/sapgui/facts.js";
import { HostError } from "../src/sapgui/host.js";
import { doctor, SCRIPTING_OFF, sapguiSurface } from "../src/sapgui/index.js";
import { FakeSurface } from "./fakes.js";
import { FIORI_LOGGED_OFF } from "../src/fiori/driver.js";
import { endedView } from "../src/webgui/index.js";
import { fakeHost, sessions as guiSessions } from "./sapgui/fixtures.js";

const VA03 = 'TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 0102  SYSTEM ABA (800)\nWINDOW wnd[0]  "Display Sales Order: Initial Screen"\nwnd[0]/usr/ctxtVBAK-VBELN  field  Order = ""  (edit)';
const LOGON = 'TRANSACTION   PROGRAM SAPMSYST  SCREEN \nWINDOW wnd[0]  "Logon"\nNOTE this is the SAP logon screen. This server never logs on; log on yourself, then ask again.';
/** Web GUI's own view of a tab whose session ended, with the page text of test/webgui-waits.test.ts. */
const ENDED = endedView("Goodbye. You have been logged off.");
const FIORI = "FIORI  SalesOrder-display  system S4H/100  user TESTER\nPAGE Sales Order 4711 (#SalesOrder-display)\nHeader";
const FIORI_PASSWORD =
  "FIORI  (no launchpad in this tab)  client 100\nPAGE Logon\n[This tab is at a launchpad address, but it asks for a password (SAP's logon page, or its page to change the password). This server never logs on and never types a password: ask the user to finish this page in the browser, then look again.]";

/** The Web GUI and Fiori surfaces of a browser route, faked. */
function browser() {
  const webgui = new FakeSurface("webgui");
  const fiori = new FakeSurface("fiori");
  return { webgui, fiori, surfaces: [webgui, fiori] as Surface[] };
}

const chromeFound = async () => ({ exe: "/usr/bin/chrome" });
const probe = (route: Parameters<typeof probeRoute>[0], surfaces: Surface[], env: Record<string, string | undefined> = {}, more: Partial<Parameters<typeof probeRoute>[2]> = {}) =>
  probeRoute(route, surfaces, { env, windowStatus: chromeFound, ...more });

const notOpen = (s: Surface) => {
  s.discover = async () => {
    throw new NotOpenYet("The SAP window is not running.");
  };
};

describe("the route the environment selects", () => {
  test("SAP_CHROME_CDP wins, then the extension, attach, and the SAP window by default", () => {
    expect(browserRoute({})).toBe("launch");
    expect(browserRoute({ SAP_BROWSER: "attach" })).toBe("attach");
    expect(browserRoute({ SAP_BROWSER: "extension" })).toBe("extension");
    expect(browserRoute({ SAP_BROWSER: "extension", SAP_CHROME_CDP: "http://127.0.0.1:9222" })).toBe("attach");
    expect(browserRoute({}, true)).toBe("extension");
    // A value the server refuses is not a crash here: the probe says what to fix.
    expect(browserRoute({ SAP_BROWSER: "firefox" })).toBe("launch");
  });
  test("SAP GUI scripting comes first where it is read, unless the user picked the browser route; the DIAG reader is no route here", () => {
    const { surfaces } = browser();
    const all = [new FakeSurface("sapgui"), new FakeSurface("sapgui", "diag"), ...surfaces];
    expect(routesOf(all, {})).toEqual(["scripting", "launch"]);
    expect(routesOf(all, {}, true)).toEqual(["extension", "scripting"]);
    expect(routesOf(all, { SAP_BROWSER: "extension" })).toEqual(["extension", "scripting"]);
    expect(routesOf(all, { SAP_CHROME_CDP: "http://127.0.0.1:9222" })).toEqual(["attach", "scripting"]);
    expect(routesOf([new FakeSurface("sapgui", "diag")], {})).toEqual([]);
  });
  test("the route whose step setup gives: the one picked, else the one furthest along", () => {
    const gui = (stage: 1 | 4): RouteState => ({ route: "scripting", label: "SAP GUI scripting", stage, next: stage === 4 ? ASK_AGENT : "Start SAP Logon." });
    const ext: RouteState = { route: "extension", label: "Chrome extension (SAP_BROWSER=extension)", stage: 1, next: PAIR_STEP };
    const launch: RouteState = { route: "launch", label: "SAP window (SAP_BROWSER=launch)", stage: 2, next: "x" };
    expect(chosenRoute([gui(4), ext], {}, true)).toBe(ext);
    expect(chosenRoute([gui(1), ext], {}, true)).toBe(ext);
    expect(chosenRoute([gui(1), launch], {})).toBe(launch);
    expect(chosenRoute([gui(4), launch], {})?.route).toBe("scripting");
    expect(chosenRoute([gui(4), launch], { SAP_BROWSER: "launch" })).toBe(launch);
  });
});

describe("a screen read", () => {
  test("names its transaction and title, or says why not", () => {
    expect(readOf(VA03, {})).toEqual({ kind: "read", transaction: "VA03", title: "Display Sales Order: Initial Screen" });
    expect(readOf(LOGON, {})).toEqual({ kind: "logon" });
    expect(readOf("TRANSACTION S000  PROGRAM SAPMSYST  SCREEN 0020\nWINDOW wnd[0]  \"SAP\"", {}).kind).toBe("logon");
    // Screen 40 of the logon program is the old start menu, after logon.
    expect(readOf("TRANSACTION S000  PROGRAM SAPMSYST  SCREEN 0040\nWINDOW wnd[0]  \"SAP\"", {})).toEqual({ kind: "read", transaction: "S000", title: "SAP" });
    expect(readOf(ENDED, {})).toEqual({ kind: "ended" });
    expect(readOf("TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 0102", {})).toEqual({ kind: "unread", why: "the screen has no title" });
    expect(readOf(FIORI, {})).toEqual({ kind: "read", transaction: "SalesOrder-display", title: "Sales Order 4711" });
    expect(readOf(FIORI_PASSWORD, {})).toEqual({ kind: "logon" });
    expect(readOf("FIORI  system S4H/100\nPAGE Home", {})).toEqual({ kind: "unread", why: "the launchpad shows no app" });
  });
});

describe("the SAP window (launch)", () => {
  test("1 installed: the window is not open; Chrome is not found", async () => {
    const { surfaces } = browser();
    surfaces.forEach(notOpen);
    expect(await probe("launch", surfaces)).toEqual({ route: "launch", label: "SAP window (SAP_BROWSER=launch)", stage: 1, found: "the SAP window is not open", next: "Run npx -y sap-ui-automation browser: it opens the SAP window." });
    const none = await probe("launch", surfaces, {}, { windowStatus: async () => ({ problem: "Google Chrome was not found on this machine. Install Google Chrome (https://www.google.com/chrome/), or set SAP_CHROME_PATH" }) });
    expect(none).toMatchObject({ stage: 1, found: "Google Chrome was not found on this machine", next: "Install Google Chrome (https://www.google.com/chrome/), or set SAP_CHROME_PATH." });
    // Doctor's failed check wins: the route does not reach Chrome, and that check's fix is the step.
    const checked = await probe("launch", surfaces, {}, { checks: [{ ok: false, check: "Chrome", detail: "Google Chrome was not found on this machine", fix: "Install Google Chrome, or set SAP_CHROME_PATH." }] });
    expect(checked).toMatchObject({ stage: 1, found: "Chrome: Google Chrome was not found on this machine", next: "Install Google Chrome, or set SAP_CHROME_PATH." });
  });
  test("2 waiting for sign-in: no SAP tab; a tab at SAP's logon page", async () => {
    const { webgui, surfaces } = browser();
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 2, found: "no SAP tab in the SAP window", next: "Open your SAP address (Web GUI or Fiori launchpad) in the SAP window and log on." });
    webgui.add({ id: "chrome:T1", where: "Chrome tab 'Logon'" }, { view: LOGON });
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 2, found: "Chrome tab 'Logon' shows SAP's logon screen", next: "Log on to SAP in that tab." });
  });
  test("2 waiting for sign-in: the session in the tab ended; a launchpad whose logon expired", async () => {
    const { webgui, fiori, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "Chrome tab 'Logged off'" }, { view: ENDED });
    const ended = { stage: 2, found: "Chrome tab 'Logged off': its SAP session has ended (logged off or timed out)", next: "Log on to SAP again in that tab (reload it, or open your SAP address there)." };
    expect(await probe("launch", surfaces)).toMatchObject(ended);
    webgui.sessions = [];
    fiori.add({ id: "chrome:T2", system: "S4H", client: "100", where: "Chrome tab 'Home'" }).broken = FIORI_LOGGED_OFF;
    expect(await probe("launch", surfaces)).toMatchObject({ ...ended, found: "Chrome tab 'Home': its SAP session has ended (logged off or timed out)" });
  });
  test("3 attached: the session is held, but its screen cannot be read or does not say what it is", async () => {
    const { webgui, surfaces } = browser();
    const s = webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "Chrome tab 'Display Sales Order'" }, { view: VA03 });
    s.broken = "Execution context was destroyed, most likely because of a navigation. Try again.";
    expect(await probe("launch", surfaces)).toMatchObject({
      stage: 3,
      found: "Chrome tab 'Display Sales Order': Execution context was destroyed, most likely because of a navigation",
      next: "Bring that tab to a SAP screen (a transaction open, no dialog in front), then run doctor again.",
    });
    delete s.broken;
    s.view = "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 0102";
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 3, found: "Chrome tab 'Display Sales Order': the screen has no title" });
  });
  test("what was found is never cut inside the page's own quoted text", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", where: "Chrome tab" }).broken = 'The page says "Wait. Please." and nothing more. Reload it.';
    expect((await probe("launch", surfaces)).found).toBe('Chrome tab: The page says "Wait. Please." and nothing more');
  });
  test("4 first screen read: transaction and title, and how long it took", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "Chrome tab 'Display Sales Order'" }, { view: VA03 });
    const times = [1000, 1450];
    const r = await probe("launch", surfaces, {}, { spentMs: 300, now: () => times.shift() ?? 0 });
    expect(r).toEqual({ route: "launch", label: "SAP window (SAP_BROWSER=launch)", stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800', next: ASK_AGENT, ms: 750 });
    expect(routeLine(r)).toBe('SAP window (SAP_BROWSER=launch): 4/4 first screen read in 750 ms: VA03 "Display Sales Order: Initial Screen" on ABA/800');
    expect(routeLine({ ...r, ms: 12_345 })).toContain("first screen read in 12.3 s:");
  });
  test("a tab at its logon does not hide a logged-on one behind it; a failed one neither", async () => {
    const { webgui, fiori, surfaces } = browser();
    webgui.add({ id: "chrome:T1", where: "Chrome tab 'Logon'" }, { view: LOGON });
    webgui.add({ id: "chrome:T2", where: "Chrome tab 'Broken'" }, { failAct: new Error("x") }).broken = "x";
    fiori.add({ id: "chrome:T3", system: "S4H", client: "100", where: "Chrome tab 'Sales Order'" }, { view: FIORI });
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 4, found: 'SalesOrder-display "Sales Order 4711" on S4H/100' });
  });
});

describe("your Chrome over CDP (attach)", () => {
  const cdp = { SAP_CHROME_CDP: "http://127.0.0.1:9" };
  test("1 installed: Chrome does not answer; doctor's fix, else the error", async () => {
    const { webgui, fiori, surfaces } = browser();
    webgui.failWith = fiori.failWith = "No Chrome answers at SAP_CHROME_CDP=http://127.0.0.1:9 (connect ECONNREFUSED). Start it with --remote-debugging-port";
    expect(await probe("attach", surfaces, cdp)).toEqual({
      route: "attach",
      label: "your Chrome at SAP_CHROME_CDP",
      stage: 1,
      found: "No Chrome answers at SAP_CHROME_CDP=http://127.0.0.1:9 (connect ECONNREFUSED)",
      next: "Start it with --remote-debugging-port.",
    });
    // An error that says only what is wrong: the route's own step.
    webgui.failWith = fiori.failWith = "No Chrome answers at SAP_CHROME_CDP=http://127.0.0.1:9 (connect ECONNREFUSED).";
    expect((await probe("attach", surfaces, cdp)).next).toBe("Start that Chrome with --remote-debugging-port and --user-data-dir, or unset SAP_CHROME_CDP.");
    const fix = "Check that this Chrome runs with --remote-debugging-port and --user-data-dir, or unset SAP_CHROME_CDP to use your everyday Chrome.";
    expect((await probe("attach", surfaces, cdp, { checks: [{ ok: false, check: "Chrome", detail: "No Chrome answers", fix }] })).next).toBe(fix);
    // Setup asks nothing: your everyday Chrome would ask "Allow remote debugging?", so it stays at installed.
    expect(await probe("attach", surfaces, { SAP_BROWSER: "attach" }, { quick: true })).toMatchObject({ label: "your Chrome (SAP_BROWSER=attach)", stage: 1, next: "Run npx -y sap-ui-automation doctor; click Allow when Chrome asks." });
  });
  test("2 waiting for sign-in, 3 attached, 4 read", async () => {
    const { webgui, surfaces } = browser();
    expect(await probe("attach", surfaces, cdp)).toMatchObject({ stage: 2, found: "no SAP tab", next: "Open your SAP address (Web GUI or Fiori launchpad) in that Chrome and log on." });
    const s = webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "Chrome tab" }, { view: "TRANSACTION   PROGRAM SAPLSMTR_NAVIGATION  SCREEN 0100\nWINDOW wnd[0]  \"SAP Easy Access\"" });
    expect(await probe("attach", surfaces, cdp)).toMatchObject({ stage: 3, found: "Chrome tab: the screen shows no transaction" });
    s.view = VA03;
    // Setup reads too when SAP_CHROME_CDP names the Chrome: nothing asks there.
    expect(await probe("attach", surfaces, cdp, { quick: true })).toMatchObject({ stage: 4, next: ASK_AGENT });
  });
});

describe("the Chrome extension", () => {
  const ext = { SAP_BROWSER: "extension" };
  test("1 installed: not connected or not paired; setup gives the pairing step", async () => {
    const { surfaces } = browser();
    const pair = 'Pair it: click the SAP UI MCP icon in Chrome\'s toolbar and Pair in the side panel (or run `npx -y sap-ui-automation extension pair` and paste the code it prints).';
    expect(await probe("extension", surfaces, ext, { checks: [{ ok: false, check: "Chrome extension", detail: "the extension is installed but not paired with this server", fix: pair }] })).toEqual({
      route: "extension",
      label: "Chrome extension (SAP_BROWSER=extension)",
      stage: 1,
      found: "Chrome extension: the extension is installed but not paired with this server",
      next: pair,
    });
    expect(await probe("extension", surfaces, ext, { quick: true })).toMatchObject({ stage: 1, next: PAIR_STEP });
  });
  test("2 waiting for sign-in: no system registered, no tab of one; 3 attached; 4 read", async () => {
    const { webgui, surfaces } = browser();
    const none = { ok: false, check: "SAP systems", detail: "none registered in the extension", fix: 'Open your SAP system in Chrome, click the extension\'s icon and "Add This SAP Page".' };
    const helper = { ok: false, check: "Extension helper", detail: "not installed", fix: "Run `npx -y sap-ui-automation extension install`" };
    expect(await probe("extension", surfaces, ext, { checks: [helper, none] })).toMatchObject({ stage: 2, next: 'Open your SAP system in Chrome, click the extension\'s icon and "Add This SAP Page".' });
    // The helper keeps passwords; without it a read still works, so it is not the next step.
    expect(await probe("extension", surfaces, ext, { checks: [helper] })).toMatchObject({ stage: 2, next: "Open a SAP system the extension knows in Chrome and log on (to add one: its icon → Add This SAP Page)." });
    const s = webgui.add({ id: "chrome:5", system: "ABA", client: "800", where: "Chrome tab 5" }, { view: VA03 });
    s.broken = "Chrome tab 5 is not open any more. Call sap_sessions to list the open sessions.";
    expect(await probe("extension", surfaces, ext, { checks: [helper] })).toMatchObject({ stage: 3, found: "Chrome tab 5: Chrome tab 5 is not open any more" });
    delete s.broken;
    expect(await probe("extension", surfaces, ext, { checks: [helper] })).toMatchObject({ stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800' });
  });
});

describe("SAP_ALLOW_SYSTEMS and settings the server refuses", () => {
  test("sessions of other systems only: log on to an allowed one", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "XYZ", client: "100" }, { view: VA03 });
    expect(await probe("launch", surfaces, { SAP_ALLOW_SYSTEMS: "ABA/800" })).toMatchObject({ stage: 2, found: "1 session(s), none of a system in SAP_ALLOW_SYSTEMS", next: "Log on to ABA/800 (SAP_ALLOW_SYSTEMS), or add the system to SAP_ALLOW_SYSTEMS." });
  });
  test("SAP_ALLOW_ORIGINS leaves every SAP tab out: it is named, with the tabs it left out", async () => {
    const { surfaces } = browser();
    const env = { SAP_ALLOW_ORIGINS: "https://sap.example.com" };
    expect(await probe("attach", surfaces, env, { outsideOrigins: async () => ["http://127.0.0.1:8000"] })).toMatchObject({
      stage: 2,
      found: "SAP tabs at http://127.0.0.1:8000, outside SAP_ALLOW_ORIGINS",
      next: "Add http://127.0.0.1:8000 to SAP_ALLOW_ORIGINS, or log on to SAP at https://sap.example.com.",
    });
    expect(await probe("extension", surfaces, env, { outsideOrigins: async () => [] })).toMatchObject({
      stage: 2,
      found: "no SAP tab at https://sap.example.com (SAP_ALLOW_ORIGINS)",
      next: "Open SAP at https://sap.example.com and log on, or add your SAP address's origin to SAP_ALLOW_ORIGINS.",
    });
  });
  test("a setting the server does not start with is the step, before anything is reached", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800" }, { view: VA03 });
    expect(await probe("launch", surfaces, { SAP_WRITE: "maybe" })).toMatchObject({ stage: 1, next: 'Fix the setting: SAP_WRITE must be on or off (got "maybe").' });
    expect(await probe("launch", surfaces, { SAP_BROWSER: "firefox" })).toMatchObject({ stage: 1, next: 'Fix the setting: SAP_BROWSER must be launch, attach or extension (got "firefox").' });
    expect(webgui.discovered).toBe(0);
  });
});

/** The fake SAP GUI host (test/sapgui/fixtures.ts), with doctor's answers and a few changes. */
function gui(o: { running?: boolean; scripting?: boolean; allowed?: boolean; sessions?: SessionsFacts; screen?: Screen | Error } = {}) {
  const base = fakeHost().host;
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
      if (op === "doctor-local") return { languageMode: "FullLanguage", processes: o.running === false ? [] : ["saplogon.exe"], settings: { UserScripting: { value: o.scripting === false ? 0 : 1, where: "HKCU" } } } as T;
      if (op === "doctor-engine") return { engine: o.scripting !== false, connections: (o.sessions ?? guiSessions()).connections.map((c) => ({ description: c.description, disabledByServer: o.allowed === false, sessions: c.sessions.length })) } as T;
      if (op === "sessions") {
        if (o.running === false) throw new HostError("NO_SAPGUI: SAP GUI is not running");
        if (o.scripting === false) throw new HostError("SCRIPTING_OFF: no scripting engine");
        if (o.sessions) return o.sessions as T;
      }
      if (op === "screen" && o.screen) {
        if (o.screen instanceof Error) throw o.screen;
        return o.screen as T;
      }
      return base.request<T>(op, params, timeoutMs);
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  // SAP GUI's own checks on this host; without asking PowerShell for its execution policy, which would start powershell.exe on Windows.
  surface.doctor = () => doctor(host);
  return [surface];
}

describe("SAP GUI scripting", () => {
  test("1 installed: SAP GUI does not run; scripting is off; the system does not allow it", async () => {
    // Setup: no doctor checks given, SAP GUI's own are asked.
    expect(await probe("scripting", gui({ running: false }))).toEqual({ route: "scripting", label: "SAP GUI scripting", stage: 1, found: "SAP GUI is running: not running", next: "Start SAP Logon." });
    expect(await probe("scripting", gui({ scripting: false }))).toMatchObject({
      stage: 1,
      found: "Scripting is on in SAP GUI: off",
      next: 'Tick "Enable scripting" in SAP Logon > Options > Accessibility & Scripting > Scripting, then restart SAP Logon.',
    });
    const blocked = guiSessions();
    for (const c of blocked.connections) c.sessions = [];
    expect(await probe("scripting", gui({ sessions: blocked }), {}, { checks: [] })).toMatchObject({ stage: 1, next: `${SCRIPTING_OFF}.` });
    // With SAP GUI's own checks (setup asks them; doctor has them): the one that says why.
    expect(await probe("scripting", gui({ sessions: blocked, allowed: false }))).toMatchObject({
      stage: 1,
      found: "Scripting is allowed on the SAP system: DEM demo system, Server without scripting",
      next: "No session is visible to scripting. Set profile parameter sapgui/user_scripting = TRUE on that system (transaction RZ11, and the default profile to keep it), then log on again.",
    });
  });
  test("2 waiting for sign-in: SAP Logon has no connection; one at its logon screen", async () => {
    expect(await probe("scripting", gui({ sessions: { active: "", connections: [] } }))).toMatchObject({ stage: 2, found: "SAP GUI runs, no system is logged on", next: "Log on to a system in SAP Logon." });
    const logon: Screen = { transaction: "S000", program: "SAPMSYST", screen: "20", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "SAP", controls: [] }] };
    expect(await probe("scripting", gui({ screen: logon }))).toMatchObject({ stage: 2, found: "SAP GUI DEM demo system, session 2 shows SAP's logon screen", next: "Log on in the SAP GUI window that shows the logon screen." });
  });
  test("3 attached: the session does not answer a read", async () => {
    expect(await probe("scripting", gui({ screen: new HostError("BUSY: the session is busy") }))).toMatchObject({
      stage: 3,
      next: "Bring that session to a screen with a transaction (no dialog in front), then run doctor again.",
    });
  });
  test("4 first screen read: the session the user is in", async () => {
    expect(await probe("scripting", gui())).toMatchObject({ stage: 4, found: 'VA03 "Display Standard Order 4711: Overview" on DEM/100', next: ASK_AGENT });
  });
});

describe("the write mode", () => {
  test("on by default, off, the removed confirm, a value the server refuses", () => {
    expect(writeMode({})).toBe("on, the default: actions that may write run (SAP_WRITE=off: read-only)");
    expect(writeMode({ SAP_WRITE: "" })).toBe("on, the default: actions that may write run (SAP_WRITE=off: read-only)");
    expect(writeMode({ SAP_WRITE: "On" })).toBe("on (SAP_WRITE=on): actions that may write run");
    expect(writeMode({ SAP_WRITE: "off" })).toBe("off (SAP_WRITE=off): every action that may write is refused");
    expect(writeMode({ SAP_WRITE: "confirm" })).toBe("off: SAP_WRITE=confirm was removed and now means off. Set SAP_WRITE=on to allow writes, or off to drop this note.");
    expect(writeMode({ SAP_WRITE: "maybe" })).toBe('SAP_WRITE must be on or off (got "maybe"): the server does not start. Set SAP_WRITE=on or off');
  });
});

describe("doctor", () => {
  test("ends with each route, its one next action, and the write mode", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800" }, { view: VA03 });
    const gui = new FakeSurface("sapgui");
    const r = await doctorReport([gui, ...surfaces], "0.0.0", "win32", 200, { env: { SAP_WRITE: "off" } });
    expect(r.routes.map((x) => [x.route, x.stage])).toEqual([
      ["scripting", 2],
      ["launch", 4],
    ]);
    const tail = r.text.split("\n").slice(-7);
    expect(tail[0]).toBe("Routes");
    expect(tail[1]).toBe("  SAP GUI scripting: 2/4 waiting for sign-in: SAP GUI runs, no system is logged on");
    expect(tail[2]).toBe("    → Log on to a system in SAP Logon.");
    // At 4/4 the step is the Ready line's.
    expect(tail[3]).toMatch(/^ {2}SAP window \(SAP_BROWSER=launch\): 4\/4 first screen read in \d+ ms: VA03 "Display Sales Order: Initial Screen" on ABA\/800$/);
    expect(tail[4]).toBe("  Writes in this shell: off (SAP_WRITE=off): every action that may write is refused. An agent's MCP entry sets its own SAP_WRITE.");
    expect(tail[5]).toBe("");
    // The last line, which agents and the docs wait for.
    expect(tail[6]).toBe("Ready. Ask your agent to look at your SAP screen (no SAP tools in it? npx -y sap-ui-automation setup, then restart it).");
  });
  test("no route read yet: Not ready yet, pointing at the steps", async () => {
    const { surfaces } = browser();
    const r = await doctorReport([new FakeSurface("sapgui"), ...surfaces], "0.0.0", "win32", 200, { env: {} });
    expect(r.text.split("\n").at(-1)).toBe("Not ready yet: do one of the → steps above, then run doctor again.");
    expect(r.ok).toBe(true);
  });
});

describe("setup", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const run = async (args: string[], routes: RouteState[] | undefined, env: Record<string, string> = {}, o: { platform?: NodeJS.Platform; codex?: string } = {}) => {
    const home = mkdtempSync(join(tmpdir(), "sap-route-"));
    dirs.push(home);
    if (o.codex !== undefined) {
      mkdirSync(join(home, ".codex"));
      writeFileSync(join(home, ".codex", "config.toml"), o.codex);
    }
    const out: string[] = [];
    const asked: boolean[] = [];
    await setupCommand(["--agent", "codex", ...(args.includes("--no-mcp") ? [] : ["--no-skills"]), ...args], {
      out: (l) => out.push(l),
      tty: false,
      home,
      env,
      platform: o.platform ?? "linux",
      options: { cwd: home, onPath: () => false, installHelper: () => ({ hostDir: home, registered: ["x"] }) as never },
      ...(routes ? { route: async (extension: boolean) => (asked.push(extension), routes) } : {}),
    });
    return { out, asked, home };
  };
  const at1: RouteState = { route: "launch", label: "SAP window (SAP_BROWSER=launch)", stage: 1, found: "the SAP window is not open", next: "Run npx -y sap-ui-automation browser: it opens the SAP window." };

  test("the route's one next action is the step after the restart; doctor shows the one after", async () => {
    const { out, asked } = await run([], [at1]);
    expect(asked).toEqual([false]);
    expect(out).toContain("• Route              SAP window (SAP_BROWSER=launch): 1/4 installed: the SAP window is not open");
    expect(out).toContain("• Writes             Codex: on, the default (no SAP_WRITE in the entry; SAP_WRITE=off there: read-only)");
    expect(out.slice(-4)).toEqual([
      "Next",
      "  1. Restart your agent apps (a new Codex session).",
      "  2. Run npx -y sap-ui-automation browser: it opens the SAP window.",
      "  3. Then: npx -y sap-ui-automation doctor reads your SAP screen and gives the next step.",
    ]);
  });
  test("read already: ask the agent; the extension's first step keeps its Chrome restart", async () => {
    const read: RouteState = { ...at1, stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800', next: ASK_AGENT, ms: 1200 };
    const done = await run([], [read]);
    expect(done.out).toContain('✓ Route              SAP window (SAP_BROWSER=launch): 4/4 first screen read in 1.2 s: VA03 "Display Sales Order: Initial Screen" on ABA/800');
    expect(done.out.slice(-2)).toEqual(["  2. Ask your agent to look at your SAP screen.", "  3. Not working? npx -y sap-ui-automation doctor"]);

    const ext = await run(["--extension"], [{ route: "extension", label: "Chrome extension (SAP_BROWSER=extension)", stage: 1, next: PAIR_STEP }]);
    expect(ext.asked).toEqual([true]);
    expect(ext.out.slice(-2)).toEqual([
      expect.stringMatching(/^ {2}2\. In Chrome: add the extension \(https:\/\/chromewebstore\.google\.com\/\S+\), restart Chrome, click its icon → Pair, add your SAP systems\.$/),
      "  3. Then: npx -y sap-ui-automation doctor --extension reads your SAP screen and gives the next step.",
    ]);
  });
  test("a step that is doctor already is not followed by doctor again", async () => {
    const { out } = await run([], [{ route: "attach", label: "your Chrome (SAP_BROWSER=attach)", stage: 1, next: "Run npx -y sap-ui-automation doctor; click Allow when Chrome asks." }]);
    expect(out.slice(-2)).toEqual(["  1. Restart your agent apps (a new Codex session).", "  2. Run npx -y sap-ui-automation doctor; click Allow when Chrome asks."]);
  });
  test("Windows, --extension: the extension's pairing step and doctor --extension, whatever SAP GUI's route says", async () => {
    const ext: RouteState = { route: "extension", label: "Chrome extension (SAP_BROWSER=extension)", stage: 1, next: PAIR_STEP };
    for (const gui of [
      { route: "scripting", label: "SAP GUI scripting", stage: 1, next: "Start SAP Logon." },
      { route: "scripting", label: "SAP GUI scripting", stage: 4, found: 'VA03 "Display Standard Order 4711: Overview" on DEM/100', next: ASK_AGENT },
    ] satisfies RouteState[]) {
      const { out } = await run(["--extension"], [gui, ext], {}, { platform: "win32" });
      expect(out.filter((l) => l.startsWith("• Route") || l.startsWith("✓ Route"))[0]).toBe("• Route              Chrome extension (SAP_BROWSER=extension): 1/4 installed");
      expect(out.slice(-2)).toEqual([
        expect.stringMatching(/^ {2}2\. In Chrome: add the extension \(https:\/\/chromewebstore\.google\.com\/\S+\), restart Chrome, click its icon → Pair, add your SAP systems\.$/),
        "  3. Then: npx -y sap-ui-automation doctor --extension reads your SAP screen and gives the next step.",
      ]);
    }
  });
  test("the write mode comes from each agent's entry, not from this shell", async () => {
    // The entry sets off; the shell sets nothing.
    const entry = '[mcp_servers.sap-ui-automation]\ncommand = "npx"\nargs = ["-y", "sap-ui-automation"]\nenv = { SAP_WRITE = "off" }\n';
    const off = await run([], [at1], {}, { codex: entry });
    expect(off.out).toContain("  Server already there for 1");
    expect(off.out).toContain("• Writes             Codex: off (SAP_WRITE=off in the entry)");
    // The shell sets off; the entry setup writes has no SAP_WRITE, and Codex passes no shell variable to its server.
    const shell = await run([], [at1], { SAP_WRITE: "off" }, { codex: "" });
    expect(readFileSync(join(shell.home, ".codex", "config.toml"), "utf8")).not.toContain("SAP_WRITE");
    expect(shell.out).toContain("• Writes             Codex: on, the default (no SAP_WRITE in the entry; SAP_WRITE=off there: read-only)");
    // No entry set up (--no-mcp): this shell's, said so.
    const none = await run(["--no-mcp"], undefined, { SAP_WRITE: "off" });
    expect(none.out).toContain("• Writes             in this shell: off (SAP_WRITE=off): every action that may write is refused");
  });
  test("each entry's SAP_WRITE, as the Writes row says it", () => {
    expect(entryWriteMode("")).toBe("on, the default (no SAP_WRITE in the entry; SAP_WRITE=off there: read-only)");
    expect(entryWriteMode("on")).toBe("on (SAP_WRITE=on in the entry)");
    expect(entryWriteMode("OFF")).toBe("off (SAP_WRITE=off in the entry)");
    expect(entryWriteMode("confirm")).toBe("off (SAP_WRITE=confirm in the entry, read as off)");
    expect(entryWriteMode("maybe")).toBe("SAP_WRITE=maybe in the entry is not on or off: the server does not start");
    expect(entryWriteMode(null)).toBe("not read (see SAP_WRITE in its entry)");
  });
  test("--dry-run looks at no route; the write mode is still said", async () => {
    const { out, asked } = await run(["--dry-run"], [at1]);
    expect(asked).toEqual([]);
    expect(out.some((l) => l.includes("Route"))).toBe(false);
    expect(out).toContain("• Writes             Codex: on, the default (no SAP_WRITE in the entry; SAP_WRITE=off there: read-only)");
  });
});

test.todo("the DIAG route: installed, waiting for sign-in, attached, first screen read, and a different process owning the router port (PR #47 rewrites the router and its ownership)");
