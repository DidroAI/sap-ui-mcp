/**
 * How far each route is from a first verified read (src/cli/route.ts): installed, waiting for
 * sign-in, attached, first screen read, and the one next action of each, for the SAP window
 * (launch), your Chrome over CDP (attach), the Chrome extension and SAP GUI scripting. The
 * browser routes run on FakeSurface (test/helpers/fakes.ts), SAP GUI scripting on the fake SAP GUI host
 * (test/surfaces/sapgui/fixtures.ts). Then doctor and setup show it, with the write mode.
 *
 * The DIAG network reader is not covered: it is not a route yet (src/cli/route.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctorReport } from "../../src/cli/doctor.js";
import { ASK_AGENT, browserRoute, chosenRoute, PAIR_STEP, probeRoute, readOf, type RouteState, routeBlock, routesOf, routeText, writeMode, writesBlock } from "../../src/cli/route.js";
import { setupCommand } from "../../src/cli/setup.js";
import { NotOpenYet, type Surface } from "../../src/core/types.js";
import type { Screen, SessionsFacts, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { doctor, SCRIPTING_OFF, sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { FakeSurface } from "../helpers/fakes.js";
import { endedView } from "../../src/surfaces/webgui/index.js";
import { fakeHost, sessions as guiSessions } from "../surfaces/sapgui/fixtures.js";
import { FIORI_LOGGED_OFF } from "../../src/surfaces/fiori/session.js";

const VA03 = 'TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 0102  SYSTEM ABA (800)\nWINDOW wnd[0]  "Display Sales Order: Initial Screen"\nwnd[0]/usr/ctxtVBAK-VBELN  field  Order = ""  (edit)';
const LOGON = 'TRANSACTION   PROGRAM SAPMSYST  SCREEN \nWINDOW wnd[0]  "Logon"\nNOTE this is the SAP logon screen. This server never logs on; log on yourself, then ask again.';
/** Web GUI's own view of a tab whose session ended, with the page text of test/surfaces/webgui/waits.test.ts. */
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
    const ext: RouteState = { route: "extension", label: "Chrome extension", stage: 1, next: PAIR_STEP };
    const launch: RouteState = { route: "launch", label: "SAP window", stage: 2, next: "x" };
    expect(chosenRoute([gui(4), ext], {}, true)).toBe(ext);
    expect(chosenRoute([gui(1), ext], {}, true)).toBe(ext);
    expect(chosenRoute([gui(1), launch], {})).toBe(launch);
    expect(chosenRoute([gui(4), launch], {})?.route).toBe("scripting");
    expect(chosenRoute([gui(4), launch], { SAP_BROWSER: "launch" })).toBe(launch);
    // SAP-229: SAP GUI not running and the browser route at the same stage: the browser's step.
    const notRunning: RouteState = { ...gui(1), check: "SAP GUI is running" };
    const closed: RouteState = { route: "launch", label: "SAP window", stage: 1, next: "y" };
    expect(chosenRoute([notRunning, closed], {})).toBe(closed);
    expect(chosenRoute([gui(1), closed], {})?.route).toBe("scripting");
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
    // Doctor's "SAP window" check says it is not open: doctor names that check instead of saying it again.
    expect(await probe("launch", surfaces)).toEqual({ route: "launch", label: "SAP window", stage: 1, found: "the SAP window is not open", check: "SAP window", next: "Run npx -y sap-ui-automation browser: it opens the SAP window." });
    const none = await probe("launch", surfaces, {}, { windowStatus: async () => ({ problem: "Google Chrome was not found on this machine. Install Google Chrome (https://www.google.com/chrome/), or set SAP_CHROME_PATH" }) });
    expect(none).toMatchObject({ stage: 1, found: "Google Chrome was not found on this machine", next: "Install Google Chrome (https://www.google.com/chrome/), or set SAP_CHROME_PATH." });
    // Doctor's failed check wins: the route does not reach Chrome, and that check's fix is the step.
    const checked = await probe("launch", surfaces, {}, { checks: [{ ok: false, check: "Chrome", detail: "Google Chrome was not found on this machine", fix: "Install Google Chrome, or set SAP_CHROME_PATH." }] });
    expect(checked).toMatchObject({ stage: 1, found: "Google Chrome was not found on this machine", check: "Chrome", next: "Install Google Chrome, or set SAP_CHROME_PATH." });
  });
  test("2 waiting for sign-in: no SAP tab; a tab at SAP's logon page", async () => {
    const { webgui, surfaces } = browser();
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 2, found: "no SAP tab in the SAP window", next: "Open your SAP address (Web GUI or Fiori launchpad) in the SAP window and log on." });
    webgui.add({ id: "chrome:T1", where: "browser tab 'Logon'" }, { view: LOGON });
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 2, found: "browser tab 'Logon' shows SAP's logon screen", next: "Log on to SAP in browser tab 'Logon'." });
  });
  test("2 waiting for sign-in: the session in the tab ended; a launchpad whose logon expired", async () => {
    const { webgui, fiori, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "browser tab 'Logged off'" }, { view: ENDED });
    const ended = { stage: 2, found: "browser tab 'Logged off': the SAP session ended (logged off or timed out)", next: "Log on to SAP again in browser tab 'Logged off' (reload it, or open your SAP address there)." };
    expect(await probe("launch", surfaces)).toMatchObject(ended);
    webgui.sessions = [];
    fiori.add({ id: "chrome:T2", system: "S4H", client: "100", where: "browser tab 'Home'" }).broken = FIORI_LOGGED_OFF;
    expect(await probe("launch", surfaces)).toMatchObject({ ...ended, found: "browser tab 'Home': the SAP session ended (logged off or timed out)", next: "Log on to SAP again in browser tab 'Home' (reload it, or open your SAP address there)." });
  });
  test("3 attached: the session is held, but its screen cannot be read or does not say what it is", async () => {
    const { webgui, surfaces } = browser();
    const s = webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "browser tab 'Display Sales Order'" }, { view: VA03 });
    s.broken = "Execution context was destroyed, most likely because of a navigation. Try again.";
    expect(await probe("launch", surfaces)).toMatchObject({
      stage: 3,
      found: "browser tab 'Display Sales Order': Execution context was destroyed, most likely because of a navigation",
      // The step names the tab: setup prints it under Next, away from the route's line.
      next: "Bring browser tab 'Display Sales Order' to a SAP screen (a transaction open, no dialog in front), then run doctor again.",
    });
    delete s.broken;
    s.view = "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 0102";
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 3, found: "browser tab 'Display Sales Order': the screen has no title" });
  });
  test("what was found is never cut inside the page's own quoted text, or inside parentheses", async () => {
    const { webgui, surfaces } = browser();
    const tab = webgui.add({ id: "chrome:T1", where: "browser tab" });
    tab.broken = 'The page says "Wait. Please." and nothing more. Reload it.';
    expect((await probe("launch", surfaces)).found).toBe('browser tab: The page says "Wait. Please." and nothing more');
    tab.broken = "No answer (ECONNREFUSED: Unable to connect. Is the computer able to access the url?). Start it.";
    expect((await probe("launch", surfaces)).found).toBe("browser tab: No answer (ECONNREFUSED: Unable to connect. Is the computer able to access the url?)");
  });
  test("4 first screen read: transaction and title, and how long it took", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "browser tab 'Display Sales Order'" }, { view: VA03 });
    const times = [1000, 1450];
    const r = await probe("launch", surfaces, {}, { spentMs: 300, now: () => times.shift() ?? 0 });
    expect(r).toEqual({ route: "launch", label: "SAP window", stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800', next: ASK_AGENT, ms: 750 });
    expect(routeText(r)).toBe('4/4 first screen read in 750 ms: VA03 "Display Sales Order: Initial Screen" on ABA/800');
    expect(routeText({ ...r, ms: 12_345 })).toContain("first screen read in 12.3 s:");
  });
  test("a tab at its logon does not hide a logged-on one behind it; a failed one neither", async () => {
    const { webgui, fiori, surfaces } = browser();
    webgui.add({ id: "chrome:T1", where: "browser tab 'Logon'" }, { view: LOGON });
    webgui.add({ id: "chrome:T2", where: "browser tab 'Broken'" }, { failAct: new Error("x") }).broken = "x";
    fiori.add({ id: "chrome:T3", system: "S4H", client: "100", where: "browser tab 'Sales Order'" }, { view: FIORI });
    expect(await probe("launch", surfaces)).toMatchObject({ stage: 4, found: 'SalesOrder-display "Sales Order 4711" on S4H/100' });
  });
});

describe("a headless SAP window (SAP_CHROME_HEADLESS=on)", () => {
  const headless = { SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" };
  test("2 waiting for sign-in: the steps log on through chrome://inspect, at SAP_CHROME_INSPECT's port", async () => {
    const { webgui, surfaces } = browser();
    expect((await probe("launch", surfaces, headless)).next).toBe(
      "While the MCP server runs, open chrome://inspect in your own Chrome (edge://inspect in Edge), add localhost:9222 (or the host port you published) under Discover network targets, click inspect under the SAP window's page, open your SAP address there and log on.",
    );
    webgui.add({ id: "chrome:T1", where: "browser tab 'Logon'" }, { view: LOGON });
    expect((await probe("launch", surfaces, headless)).next).toBe("Log on to SAP in browser tab 'Logon' through chrome://inspect (localhost:9222, while the MCP server runs).");
  });
  test("without SAP_CHROME_INSPECT nobody can log on: doctor's SAP window logon check is the step", async () => {
    const { surfaces } = browser();
    const logon = { ok: false, check: "SAP window logon", detail: "the SAP window runs headless (SAP_CHROME_HEADLESS=on) and SAP_CHROME_INSPECT is not set: nobody can log on in it", fix: "Set SAP_CHROME_INSPECT and log on through chrome://inspect." };
    expect(await probe("launch", surfaces, { SAP_CHROME_HEADLESS: "on" }, { checks: [logon] })).toMatchObject({ stage: 2, check: "SAP window logon", next: "Set SAP_CHROME_INSPECT and log on through chrome://inspect." });
  });
  test("a SAP_CHROME_HEADLESS or SAP_CHROME_INSPECT the server refuses is the step", async () => {
    const { surfaces } = browser();
    expect(await probe("launch", surfaces, { SAP_CHROME_HEADLESS: "yes" })).toMatchObject({ stage: 1, next: 'Fix the setting: SAP_CHROME_HEADLESS must be on or off (got "yes").' });
    expect((await probe("launch", surfaces, { SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "nope" })).next).toStartWith("Fix the setting: SAP_CHROME_INSPECT must be a port");
  });
});

describe("your Chrome over CDP (attach)", () => {
  const cdp = { SAP_CHROME_CDP: "http://127.0.0.1:9" };
  test("1 installed: Chrome does not answer; doctor's fix, else the error", async () => {
    const { webgui, fiori, surfaces } = browser();
    webgui.failWith = fiori.failWith = "No Chrome answers at SAP_CHROME_CDP=http://127.0.0.1:9 (connect ECONNREFUSED). Start it with --remote-debugging-port";
    expect(await probe("attach", surfaces, cdp)).toEqual({
      route: "attach",
      label: "Chrome at SAP_CHROME_CDP",
      stage: 1,
      found: "No Chrome answers at SAP_CHROME_CDP=http://127.0.0.1:9 (connect ECONNREFUSED)",
      next: "Start it with --remote-debugging-port.",
    });
    // An error that says only what is wrong: the route's own step.
    webgui.failWith = fiori.failWith = "No Chrome answers at SAP_CHROME_CDP=http://127.0.0.1:9 (connect ECONNREFUSED).";
    expect((await probe("attach", surfaces, cdp)).next).toBe("Start the Chrome at SAP_CHROME_CDP with --remote-debugging-port and --user-data-dir, or unset SAP_CHROME_CDP.");
    const fix = "Check that the Chrome at SAP_CHROME_CDP runs with --remote-debugging-port and --user-data-dir, or unset SAP_CHROME_CDP to use your everyday Chrome.";
    expect((await probe("attach", surfaces, cdp, { checks: [{ ok: false, check: "Chrome", detail: "No Chrome answers", fix }] })).next).toBe(fix);
    // Setup asks nothing: your everyday Chrome would ask "Allow remote debugging?", so it stays at installed.
    expect(await probe("attach", surfaces, { SAP_BROWSER: "attach" }, { quick: true })).toMatchObject({ label: "Your Chrome", stage: 1, next: "Run npx -y sap-ui-automation doctor; click Allow when the browser asks." });
  });
  test("2 waiting for sign-in, 3 attached, 4 read", async () => {
    const { webgui, surfaces } = browser();
    expect(await probe("attach", surfaces, cdp)).toMatchObject({ stage: 2, found: "no SAP tab", next: "Open your SAP address (Web GUI or Fiori launchpad) in the Chrome at SAP_CHROME_CDP and log on." });
    const s = webgui.add({ id: "chrome:T1", system: "ABA", client: "800", where: "browser tab" }, { view: "TRANSACTION   PROGRAM SAPLSMTR_NAVIGATION  SCREEN 0100\nWINDOW wnd[0]  \"SAP Easy Access\"" });
    expect(await probe("attach", surfaces, cdp)).toMatchObject({ stage: 3, found: "browser tab: the screen shows no transaction" });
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
      label: "Chrome extension",
      stage: 1,
      found: "the extension is installed but not paired with this server",
      check: "Chrome extension",
      next: pair,
    });
    expect(await probe("extension", surfaces, ext, { quick: true })).toMatchObject({ stage: 1, next: PAIR_STEP });
  });
  test("2 waiting for sign-in: no system registered, no tab of one; 3 attached; 4 read", async () => {
    const { webgui, surfaces } = browser();
    const none = { ok: false, check: "SAP systems", detail: "none registered in the extension", fix: 'Open your SAP system in Chrome, click the extension\'s icon and "Add This SAP Page".' };
    const helper = { ok: false, check: "Extension helper", detail: "not installed", fix: "Run `npx -y sap-ui-automation extension install`" };
    expect(await probe("extension", surfaces, ext, { checks: [helper, none] })).toMatchObject({ stage: 2, check: "SAP systems", next: 'Open your SAP system in Chrome, click the extension\'s icon and "Add This SAP Page".' });
    // The helper keeps passwords; without it a read still works, so it is not the next step.
    expect(await probe("extension", surfaces, ext, { checks: [helper] })).toMatchObject({ stage: 2, next: "Open a SAP system the extension knows in your browser and log on (to add one: its icon, Add This SAP Page)." });
    const s = webgui.add({ id: "chrome:5", system: "ABA", client: "800", where: "browser tab 5" }, { view: VA03 });
    s.broken = "browser tab 5 is not open any more. Call sap_sessions to list the open sessions.";
    expect(await probe("extension", surfaces, ext, { checks: [helper] })).toMatchObject({ stage: 3, found: "browser tab 5: browser tab 5 is not open any more" });
    delete s.broken;
    expect(await probe("extension", surfaces, ext, { checks: [helper] })).toMatchObject({ stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800' });
  });
});

describe("SAP_ALLOW_SYSTEMS and settings the server refuses", () => {
  test("sessions of other systems only: log on to an allowed one", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "XYZ", client: "100" }, { view: VA03 });
    expect(await probe("launch", surfaces, { SAP_ALLOW_SYSTEMS: "ABA/800" })).toMatchObject({ stage: 2, found: "1 session(s), none of a system in SAP_ALLOW_SYSTEMS", next: "Log on to ABA/800 (SAP_ALLOW_SYSTEMS), or add XYZ/100 to SAP_ALLOW_SYSTEMS." });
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

/** The fake SAP GUI host (test/surfaces/sapgui/fixtures.ts), with doctor's answers and a few changes. */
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
    expect(await probe("scripting", gui({ running: false }))).toEqual({ route: "scripting", label: "SAP GUI scripting", stage: 1, found: "SAP GUI is not running", check: "SAP GUI is running", next: "Start SAP Logon." });
    expect(await probe("scripting", gui({ scripting: false }))).toMatchObject({
      stage: 1,
      found: "scripting is off in SAP GUI",
      next: 'Tick "Enable scripting" in SAP Logon > Options > Accessibility & Scripting > Scripting, then restart SAP Logon.',
    });
    const blocked = guiSessions();
    for (const c of blocked.connections) c.sessions = [];
    expect(await probe("scripting", gui({ sessions: blocked }), {}, { checks: [] })).toMatchObject({ stage: 1, next: `${SCRIPTING_OFF}.` });
    // With SAP GUI's own checks (setup asks them; doctor has them): the one that says why.
    expect(await probe("scripting", gui({ sessions: blocked, allowed: false }))).toMatchObject({
      stage: 1,
      found: "scripting sees no session on DEM demo system, Server without scripting",
      check: "Scripting is allowed on the SAP system",
      next: "Set profile parameter sapgui/user_scripting = TRUE on DEM demo system, Server without scripting (transaction RZ11, and the default profile to keep it), then log on again.",
    });
  });
  test("2 waiting for sign-in: SAP Logon has no connection; one at its logon screen", async () => {
    expect(await probe("scripting", gui({ sessions: { active: "", connections: [] } }))).toMatchObject({ stage: 2, found: "SAP GUI runs, no system is logged on", next: "Log on to a system in SAP Logon." });
    const logon: Screen = { transaction: "S000", program: "SAPMSYST", screen: "20", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "SAP", controls: [] }] };
    expect(await probe("scripting", gui({ screen: logon }))).toMatchObject({ stage: 2, found: "SAP GUI DEM demo system, session 2 shows SAP's logon screen", next: "Log on in SAP GUI DEM demo system, session 2, which shows SAP's logon screen." });
  });
  test("3 attached: the session does not answer a read", async () => {
    expect(await probe("scripting", gui({ screen: new HostError("BUSY: the session is busy") }))).toMatchObject({
      stage: 3,
      next: "Bring SAP GUI DEM demo system, session 2 to a screen with a transaction (no dialog in front), then run doctor again.",
    });
  });
  test("4 first screen read: the session the user is in", async () => {
    expect(await probe("scripting", gui())).toMatchObject({ stage: 4, found: 'VA03 "Display Standard Order 4711: Overview" on DEM/100', next: ASK_AGENT });
  });
});

describe("the write mode", () => {
  test("on by default, off, the removed confirm, a value the server refuses, an entry not read", () => {
    expect(writeMode(undefined)).toEqual({ ok: true, text: "on (default; SAP_WRITE=off for read-only)" });
    expect(writeMode("")).toEqual({ ok: true, text: "on (default; SAP_WRITE=off for read-only)" });
    expect(writeMode("On").text).toBe("on (SAP_WRITE=on)");
    expect(writeMode("OFF").text).toBe("off (SAP_WRITE=off): read-only");
    expect(writeMode("confirm").text).toBe("off: SAP_WRITE=confirm was removed and reads as off");
    expect(writeMode("maybe")).toEqual({ ok: false, text: "SAP_WRITE=maybe is not on or off: the server does not start" });
    expect(writeMode(null).text).toBe("not read: see SAP_WRITE in its entry");
  });
  test("the Writes block: a mark, the labels padded, ✗ for a value the server does not start with", () => {
    expect(writesBlock([{ label: "Codex", mode: writeMode("off") }, { label: "Claude Code", mode: writeMode("maybe") }])).toEqual([
      "Writes",
      "  • Codex        off (SAP_WRITE=off): read-only",
      "  ✗ Claude Code  SAP_WRITE=maybe is not on or off: the server does not start",
    ]);
  });
});

describe("the Route block", () => {
  const read: RouteState = { route: "scripting", label: "SAP GUI scripting", stage: 4, found: 'VA03 "Display Standard Order 4711: Overview" on DEM/100', next: ASK_AGENT, ms: 2 };
  const closed: RouteState = { route: "launch", label: "SAP window", stage: 1, found: "the SAP window is not open", check: "SAP window", next: "Run npx -y sap-ui-automation browser: it opens the SAP window." };
  test("doctor: ✓ at 4/4, • before, with the one → step; the check shown above is named, not said again", () => {
    expect(routeBlock([read, closed], { steps: true, shown: new Set(["SAP window"]) })).toEqual([
      "Routes",
      '  ✓ SAP GUI scripting  4/4 first screen read in 2 ms: VA03 "Display Standard Order 4711: Overview" on DEM/100',
      '  • SAP window         1/4 installed (see "SAP window" above)',
      "    → Run npx -y sap-ui-automation browser: it opens the SAP window.",
    ]);
  });
  test("setup: no checks shown, no steps (they are under Next)", () => {
    expect(routeBlock([closed])).toEqual(["Route", "  • SAP window  1/4 installed: the SAP window is not open"]);
    expect(routeBlock([])).toEqual([]);
  });
});

describe("doctor", () => {
  test("ends with the Routes block (the one → step of each route before 4/4), the Writes block, and Ready", async () => {
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800" }, { view: VA03 });
    const gui = new FakeSurface("sapgui");
    const r = await doctorReport([gui, ...surfaces], "0.0.0", "win32", { env: { SAP_WRITE: "off" } });
    expect(r.routes.map((x) => [x.route, x.stage])).toEqual([
      ["scripting", 2],
      ["launch", 4],
    ]);
    const tail = r.text.split("\n").slice(-9);
    expect(tail).toEqual([
      "Routes",
      "  • SAP GUI scripting  2/4 waiting for sign-in: SAP GUI runs, no system is logged on",
      "    → Log on to a system in SAP Logon.",
      // At 4/4 the step is the Ready line's.
      expect.stringMatching(/^ {2}✓ SAP window {9}4\/4 first screen read in \d+ ms: VA03 "Display Sales Order: Initial Screen" on ABA\/800$/),
      "",
      "Writes",
      "  • this shell  off (SAP_WRITE=off): read-only. Each agent's MCP entry sets its own.",
      "",
      // The last line, which agents and the docs wait for.
      "Ready. Ask your agent to look at your SAP screen. (Agent does not list the sap-ui-automation tools? Run npx -y sap-ui-automation setup, then restart the agent.)",
    ]);
  });
  test("SAP-229, Windows: SAP GUI not running puts the browser step first; SAP GUI running keeps SAP GUI first", async () => {
    const notRunning = () => {
      const gui = new FakeSurface("sapgui");
      (gui as Surface).doctor = async () => [{ ok: false, check: "SAP GUI is running", detail: "no", fix: "Start SAP Logon and log on to a system." }];
      return gui;
    };
    // A browser user: the SAP window is not open and SAP GUI does not run. The browser step comes first.
    const closed = browser().surfaces;
    closed.forEach(notOpen);
    const r = await doctorReport([notRunning(), ...closed], "0.0.0", "win32", { env: {}, windowStatus: chromeFound });
    expect(r.routes.map((x) => x.route)).toEqual(["launch", "scripting"]);
    expect(r.text.split("\n").filter((l) => l.startsWith("    → "))).toEqual(["    → Run npx -y sap-ui-automation browser: it opens the SAP window.", "    → Start SAP Logon."]);
    // A SAP GUI user: SAP GUI runs, no system logged on. SAP GUI's step stays first.
    const open = browser().surfaces;
    open.forEach(notOpen);
    const running = await doctorReport([new FakeSurface("sapgui"), ...open], "0.0.0", "win32", { env: {}, windowStatus: chromeFound });
    expect(running.routes.map((x) => x.route)).toEqual(["scripting", "launch"]);
    // A browser route further along goes first too.
    const { webgui, surfaces } = browser();
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800" }, { view: LOGON });
    const tab = await doctorReport([notRunning(), ...surfaces], "0.0.0", "win32", { env: {}, windowStatus: chromeFound });
    expect(tab.routes.map((x) => [x.route, x.stage])).toEqual([["launch", 2], ["scripting", 1]]);
  });
  test("no route read yet: Not ready yet, pointing at the steps; one → per route", async () => {
    const { surfaces } = browser();
    const r = await doctorReport([new FakeSurface("sapgui"), ...surfaces], "0.0.0", "win32", { env: {} });
    expect(r.text.split("\n").at(-1)).toBe("Not ready yet: do one of the → steps above, then run doctor again.");
    expect(r.text.split("\n").filter((l) => l.startsWith("    → "))).toHaveLength(2);
    expect(r.ok).toBe(true);
  });
  test("a SAP_WRITE the server does not start with: the route's step, and ✗ in Writes", async () => {
    const { surfaces } = browser();
    const r = await doctorReport(surfaces, "0.0.0", "linux", { env: { SAP_WRITE: "maybe" } });
    expect(r.text).toContain('\n  • SAP window  1/4 installed: the server does not start with this setting\n    → Fix the setting: SAP_WRITE must be on or off (got "maybe").\n');
    expect(r.text).toContain("\n  ✗ this shell  SAP_WRITE=maybe is not on or off: the server does not start. Each agent's MCP entry sets its own.\n");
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
  /** The lines of one block: its heading to the blank line after it. */
  const section = (out: string[], head: string) => {
    const at = out.indexOf(head);
    if (at < 0) return [];
    const end = out.indexOf("", at);
    return out.slice(at, end < 0 ? undefined : end);
  };
  const at1: RouteState = { route: "launch", label: "SAP window", stage: 1, found: "the SAP window is not open", next: "Run npx -y sap-ui-automation browser: it opens the SAP window." };
  const pairStep = /^ {2}2\. In Chrome or Edge: add the extension \(https:\/\/chromewebstore\.google\.com\/\S+; in Edge, first turn on Allow extensions from other stores at edge:\/\/extensions\), restart your browser, click its icon, Pair, and add your SAP systems\.$/;

  test("the Route and Writes blocks doctor prints, then the route's one next action after the restart; doctor shows the one after", async () => {
    const { out, asked } = await run([], [at1]);
    expect(asked).toEqual([false]);
    expect(out).toEqual([
      "Setting up: Codex.",
      "",
      "✓ Server only        Codex",
      "  Server added for 1 agent",
      "",
      "Route",
      "  • SAP window  1/4 installed: the SAP window is not open",
      "",
      "Writes",
      "  • Codex  on (default; SAP_WRITE=off for read-only)",
      "",
      "Next",
      "  1. Restart your agent apps (a new Codex session).",
      "  2. Run npx -y sap-ui-automation browser: it opens the SAP window.",
      "  3. Run npx -y sap-ui-automation doctor: it reads your SAP screen and gives the next step.",
    ]);
  });
  test("read already: ask the agent; the extension's first step keeps its Chrome restart", async () => {
    const read: RouteState = { ...at1, stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800', next: ASK_AGENT, ms: 1200 };
    const done = await run([], [read]);
    expect(section(done.out, "Route")).toEqual(["Route", '  ✓ SAP window  4/4 first screen read in 1.2 s: VA03 "Display Sales Order: Initial Screen" on ABA/800']);
    expect(done.out.slice(-2)).toEqual(["  2. Ask your agent to look at your SAP screen.", "  3. Not working? npx -y sap-ui-automation doctor"]);

    const ext = await run(["--extension"], [{ route: "extension", label: "Chrome extension", stage: 1, next: PAIR_STEP }]);
    expect(ext.asked).toEqual([true]);
    expect(ext.out.slice(-2)).toEqual([expect.stringMatching(pairStep), "  3. Run npx -y sap-ui-automation doctor --extension: it reads your SAP screen and gives the next step."]);
  });
  test("a step that is doctor already is not followed by doctor again", async () => {
    const { out } = await run([], [{ route: "attach", label: "Your Chrome", stage: 1, next: "Run npx -y sap-ui-automation doctor; click Allow when Chrome asks." }]);
    expect(out.slice(-2)).toEqual(["  1. Restart your agent apps (a new Codex session).", "  2. Run npx -y sap-ui-automation doctor; click Allow when Chrome asks."]);
  });
  test("Windows, --extension: the extension first in Routes, its pairing step and doctor --extension, whatever SAP GUI's route says", async () => {
    const ext: RouteState = { route: "extension", label: "Chrome extension", stage: 1, next: PAIR_STEP };
    for (const gui of [
      { route: "scripting", label: "SAP GUI scripting", stage: 1, found: "SAP GUI is not running", check: "SAP GUI is running", next: "Start SAP Logon." },
      { route: "scripting", label: "SAP GUI scripting", stage: 4, found: 'VA03 "Display Standard Order 4711: Overview" on DEM/100', next: ASK_AGENT, ms: 2 },
    ] satisfies RouteState[]) {
      const { out } = await run(["--extension"], [gui, ext], {}, { platform: "win32" });
      expect(section(out, "Routes")).toEqual(["Routes", "  • Chrome extension   1/4 installed", `  ${gui.stage === 4 ? "✓" : "•"} SAP GUI scripting  ${gui.stage === 4 ? '4/4 first screen read in 2 ms: VA03 "Display Standard Order 4711: Overview" on DEM/100' : "1/4 installed: SAP GUI is not running"}`]);
      expect(out.slice(-2)).toEqual([expect.stringMatching(pairStep), "  3. Run npx -y sap-ui-automation doctor --extension: it reads your SAP screen and gives the next step."]);
    }
  });
  test("the write mode comes from each agent's entry, not from this shell", async () => {
    // The entry sets off; the shell sets nothing.
    const entry = '[mcp_servers.sap-ui-automation]\ncommand = "npx"\nargs = ["-y", "sap-ui-automation"]\nenv = { SAP_WRITE = "off" }\n';
    const off = await run([], [at1], {}, { codex: entry });
    expect(off.out).toContain("  Server already there for 1");
    expect(section(off.out, "Writes")).toEqual(["Writes", "  • Codex  off (SAP_WRITE=off): read-only"]);
    // The shell sets off; the entry setup writes has no SAP_WRITE, and Codex passes no shell variable to its server.
    const shell = await run([], [at1], { SAP_WRITE: "off" }, { codex: "" });
    expect(readFileSync(join(shell.home, ".codex", "config.toml"), "utf8")).not.toContain("SAP_WRITE");
    expect(section(shell.out, "Writes")).toEqual(["Writes", "  • Codex  on (default; SAP_WRITE=off for read-only)"]);
    // No entry set up (--no-mcp): this shell's, said so.
    const none = await run(["--no-mcp"], undefined, { SAP_WRITE: "off" });
    expect(section(none.out, "Writes")).toEqual(["Writes", "  • this shell  off (SAP_WRITE=off): read-only"]);
  });
  test("--dry-run looks at no route; the write mode is still said", async () => {
    const { out, asked } = await run(["--dry-run"], [at1]);
    expect(asked).toEqual([]);
    expect(out.some((l) => l.includes("Route"))).toBe(false);
    expect(section(out, "Writes")).toEqual(["Writes", "  • Codex  on (default; SAP_WRITE=off for read-only)"]);
  });
});

test.todo("the DIAG route: installed, waiting for sign-in, attached, first screen read, and a different process owning the router port (once the DIAG router, separate since PR #47, is probed as a route)");
