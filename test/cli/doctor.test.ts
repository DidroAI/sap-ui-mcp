/**
 * doctor's report (cli/doctor.ts): it stops what its checks started, gives Chrome's checks once and the one fix that
 * holds a route back, shows the home folder as ~, takes SAP GUI read either way, names the Node.js version, ends
 * with a last line its exit code agrees with, and with --extension and no browser says so at once.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { chromeDoctor, noBrowser } from "../../src/surfaces/browser/chrome.js";
import { doctorAndClose, doctorReport, nodeCheck } from "../../src/cli/doctor.js";
import { type DoctorCheck, NotOpenYet, type Surface } from "../../src/core/types.js";
import { FakeSurface } from "../helpers/fakes.js";

const surface = (name: "webgui" | "fiori" | "sapgui", checks: Awaited<ReturnType<Surface["doctor"]>>): Surface => ({
  name,
  discover: async () => [],
  open: async () => {
    throw new Error("no");
  },
  doctor: async () => checks,
});

describe("doctor report", () => {
  test("doctor stops what its checks started: each surface, then the Chrome connection", async () => {
    const closed: string[] = [];
    const s = { ...surface("webgui", [{ ok: true, check: "Chrome", detail: "attached" }]), close: async () => void closed.push("webgui") };
    const r = await doctorAndClose([s], "0.0.0", async () => void closed.push("chrome"), "linux", { env: {} });
    expect(r.text).toContain("Chrome");
    expect(closed).toEqual(["webgui", "chrome"]);
  });
  test("doctor closes even when the report throws, and the doctor command goes through it", async () => {
    const closed: string[] = [];
    const s = { ...surface("webgui", []), close: async () => void closed.push("webgui") };
    // A surface's failed check is a line of the report; a throw elsewhere (here: reading the settings) is not caught.
    const options = {
      get env(): NodeJS.ProcessEnv {
        throw new Error("boom");
      },
    };
    await expect(doctorAndClose([s], "0.0.0", async () => void closed.push("chrome"), "linux", options)).rejects.toThrow("boom");
    expect(closed).toEqual(["webgui", "chrome"]);
    const cli = readFileSync(join(import.meta.dir, "../..", "src", "cli.ts"), "utf8");
    expect(cli).toContain("await doctorAndClose(");
    expect(cli).not.toMatch(/await doctorReport\(/);
  });

  test("Chrome's checks appear once for Web GUI and Fiori; the fix that holds the route back is its one → step", async () => {
    const chrome = { ok: false, check: "Chrome", detail: "no Chrome with remote debugging allowed is running", fix: "open chrome://inspect" };
    const r = await doctorReport([surface("webgui", [chrome]), surface("fiori", [chrome])], "0.0.0", "darwin", { env: {} });
    expect(r.ok).toBe(false);
    expect(r.routes).toEqual([{ route: "launch", label: "SAP window", stage: 1, found: "no Chrome with remote debugging allowed is running", check: "Chrome", next: "Open chrome://inspect." }]);
    // One line per item, nothing wrapped, the fix said once.
    expect(r.text).toBe(
      [
        "sap-ui-automation 0.0.0",
        "",
        "Browser: Web GUI, Fiori, Web Dynpro",
        "  ✗ Chrome: no Chrome with remote debugging allowed is running",
        "",
        "SAP GUI for Windows",
        "  – not checked: it runs only on Windows (Web GUI and Fiori work here)",
        "",
        "Route",
        '  • SAP window  1/4 installed (see "Chrome" above)',
        "    → Open chrome://inspect.",
        "",
        "Writes",
        "  • this shell  on (default; SAP_WRITE=off for read-only). Each agent's MCP entry sets its own.",
        "",
        "Not ready yet: do the → step above, then run doctor again.",
      ].join("\n"),
    );
  });
  test("a failed check that holds no route back keeps its fix under it; paths in the home folder are shown with ~", async () => {
    // A home and paths the platform's way (C:\Users\u\… on Windows).
    const home = process.platform === "win32" ? "C:\\Users\\u" : "/home/u";
    const checks = [
      { ok: true, check: "Chrome", detail: `found at ${join(home, "chrome", "chrome")}` },
      { ok: true, check: "SAP window", detail: `not open (profile ${join(home, ".local", "share", "sap-ui-automation", "chrome")})` },
      { ok: false, check: "Extension helper", detail: "not installed", fix: "Run x." },
    ];
    // The SAP window is not open: discovery would have to open it.
    const closed = { ...surface("webgui", checks), discover: async () => Promise.reject(new NotOpenYet("The SAP window is not running.")) };
    const r = await doctorReport([closed], "0.0.0", "linux", { env: {}, home, windowStatus: async () => ({ exe: join(home, "chrome", "chrome") }) });
    const lines = r.text.split("\n");
    expect(lines.slice(2, 7)).toEqual([
      "Browser: Web GUI, Fiori, Web Dynpro",
      `  ✓ Chrome: found at ${join("~", "chrome", "chrome")}`,
      `  ✓ SAP window: not open (profile ${join("~", ".local", "share", "sap-ui-automation", "chrome")})`,
      "  ✗ Extension helper: not installed",
      "    → Run x.",
    ]);
    expect(lines.filter((l) => l.startsWith("  • SAP window") || l.startsWith("    → Run npx"))).toEqual(['  • SAP window  1/4 installed (see "SAP window" above)', "    → Run npx -y sap-ui-automation browser: it opens the SAP window."]);
  });
  test("~ for the home folder with either separator, wherever doctor runs; not for a path that only starts like it", async () => {
    const checks = [
      { ok: true, check: "Chrome", detail: "found at C:\\Users\\u\\chrome\\chrome.exe" },
      { ok: true, check: "Profile", detail: "C:\\Users\\u/profile, C:\\Users\\u2\\other" },
    ];
    const r = await doctorReport([surface("webgui", checks)], "0.0.0", "win32", { env: {}, home: "C:\\Users\\u" });
    expect(r.text).toContain("\n  ✓ Chrome: found at ~\\chrome\\chrome.exe\n  ✓ Profile: ~/profile, C:\\Users\\u2\\other\n");
  });
  test("SAP GUI read both ways: one that works is enough, either one", async () => {
    const sapgui = (ok: boolean, method?: string) => ({ ...surface("sapgui", [{ ok, check: method ?? "scripting", detail: ok ? "on" : "off" }]), ...(method ? { method } : {}) });
    const scriptingOnly = await doctorReport([sapgui(true), sapgui(false, "diag")], "0.0.0", "win32");
    expect(scriptingOnly.ok).toBe(true);
    expect(scriptingOnly.text).toContain("\nSAP GUI for Windows: network reader (DIAG), or scripting above: one is enough\n  ✗ diag: off\n");
    expect((await doctorReport([sapgui(false), sapgui(true, "diag")], "0.0.0", "win32")).ok).toBe(true);
    expect((await doctorReport([sapgui(false), sapgui(false, "diag")], "0.0.0", "win32")).ok).toBe(false);
    expect((await doctorReport([sapgui(false)], "0.0.0", "win32")).ok).toBe(false);
    // Scripting alone (the default, SAP-168): doctor says the network reader is opt-in, and how to have it.
    const alone = await doctorReport([sapgui(true)], "0.0.0", "win32", { env: { SESSIONNAME: "Console" } });
    expect(alone.ok).toBe(true);
    expect(alone.text).toContain("SAP GUI for Windows: network reader (DIAG)\n  – not started: it is opt-in and experimental: set SAP_GUI_METHOD=diag");
    expect((await doctorReport([sapgui(true, "diag")], "0.0.0", "win32", { env: { SAP_GUI_METHOD: "diag" } })).text).not.toContain("not started");
  });
  test("a check that could not run is marked –, and still counts as not passed", async () => {
    const r = await doctorReport([surface("sapgui", [{ ok: false, check: "Scripting is allowed on the SAP system", detail: "not checked (SAP GUI scripting is not reachable)" }])], "0.0.0", "win32", { env: {} });
    expect(r.text).toContain("\n  – Scripting is allowed on the SAP system: not checked (SAP GUI scripting is not reachable)\n");
    expect(r.ok).toBe(false);
  });
  test("all checks good is not yet a read: the route says how far it is, the write mode of this shell; Not ready yet", async () => {
    const r = await doctorReport([surface("webgui", [{ ok: true, check: "Chrome", detail: "attached" }])], "0.0.0", "linux", { env: {} });
    expect(r.ok).toBe(true);
    expect(r.text).not.toContain("Ready.");
    expect(r.text.split("\n").slice(-8, -1)).toEqual([
      "Route",
      "  • SAP window  2/4 waiting for sign-in: no SAP tab in the SAP window",
      "    → Open your SAP address (Web GUI or Fiori launchpad) in the SAP window and log on.",
      "",
      "Writes",
      "  • this shell  on (default; SAP_WRITE=off for read-only). Each agent's MCP entry sets its own.",
      "",
    ]);
    // The last line, which agents and the docs wait for: Ready only once a screen was read.
    expect(r.text.split("\n").at(-1)).toBe("Not ready yet: do the → step above, then run doctor again.");
  });
});

// The install-smoke workflow (a fresh-machine install as the docs say) found the next three.
describe("SAP-96: doctor names the Node.js version", () => {
  test("✗ under 22, a note under 22.18, ✓ from 22.18", () => {
    const old = nodeCheck("20.19.5");
    expect(old.ok).toBe(false);
    expect(old.detail).toContain("needs Node.js 22 or later");
    expect(old.fix).toContain("https://nodejs.org");
    const mid = nodeCheck("22.12.0");
    expect(mid.ok).toBe(true);
    expect(mid.detail).toContain("want 22.18 or later");
    expect(nodeCheck("v22.18.0")).toEqual({ ok: true, check: "Node.js", detail: "v22.18.0" });
    expect(nodeCheck("24.1.0").ok).toBe(true);
  });

  test("the report shows it first and is not ready on Node 20", async () => {
    const surfaces = [new FakeSurface("webgui")];
    const r20 = await doctorReport(surfaces, "0.0.0", "linux", { env: {}, node: "20.19.5" });
    expect(r20.text).toContain("Node.js\n  ✗ Node.js: 20.19.5 is too old: this package needs Node.js 22 or later\n    → Install Node.js 22 LTS");
    expect(r20.ok).toBe(false);
    const r24 = await doctorReport(surfaces, "0.0.0", "linux", { env: {}, node: "24.1.0" });
    expect(r24.text).toContain("  ✓ Node.js: 24.1.0");
    expect(r24.text.indexOf("Node.js")).toBeLessThan(r24.text.indexOf("Browser: Web GUI"));
    expect((await doctorReport(surfaces, "0.0.0", "linux", { env: {}, node: undefined })).text).not.toContain("Node.js");
  });
});

describe("SAP-96: doctor's exit code agrees with its last line", () => {
  test("Ready on a Windows machine without SAP GUI running: ok, though SAP GUI shows ✗", async () => {
    const webgui = new FakeSurface("webgui");
    webgui.add({ id: "chrome:T1", system: "ABA", client: "800" }, { view: 'TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101\nWINDOW wnd[0]  "SAP Easy Access"' });
    const gui = new FakeSurface("sapgui");
    (gui as Surface).doctor = async (): Promise<DoctorCheck[]> => [{ ok: false, check: "SAP GUI is running", detail: "no", fix: "Start SAP Logon." }];
    const r = await doctorReport([gui, webgui], "0.0.0", "win32", { env: {}, node: "22.18.0" });
    expect(r.text).toContain("✗");
    expect(r.text.split("\n").at(-1)).toStartWith("Ready.");
    expect(r.ok).toBe(true);
    // A Node.js that is too old fails it even then.
    expect((await doctorReport([gui, webgui], "0.0.0", "win32", { env: {}, node: "20.1.0" })).ok).toBe(false);
  });
});

describe("SAP-96: doctor --extension with no browser says so at once", () => {
  let root: string;
  let home: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sap-doctor-"));
    home = join(root, "home");
    mkdirSync(home, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("noBrowser: the step to install one, and nothing when one is there", () => {
    const none = noBrowser({}, "linux", () => false);
    expect(none?.ok).toBe(false);
    expect(none?.detail).toBe("No Chrome or Edge was found on this machine");
    expect(none?.fix).toContain("Install Google Chrome");
    expect(none?.fix).toContain("Then add the extension to it.");
    expect(none?.fix).not.toContain("SAP_BROWSER=attach");
    expect(noBrowser({}, "linux", (p) => p === "/usr/bin/google-chrome")).toBeUndefined();
    expect(noBrowser({ SAP_CHROME_PATH: "/nope/chrome" }, "linux", () => false)?.detail).toContain("SAP_CHROME_PATH names /nope/chrome");
  });

  test("a browser the extension runs in but the server does not start counts: doctor waits for the extension", () => {
    const only = (path: string) => (p: string) => p === path;
    // Linux and macOS paths are posix paths, also when the test runs on Windows.
    // Linux: Vivaldi, Chrome Beta, Edge Dev on PATH or in /opt.
    for (const p of ["/usr/bin/vivaldi", "/usr/bin/google-chrome-beta", "/opt/microsoft/msedge-dev/msedge"]) expect(noBrowser({}, "linux", only(p), home)).toBeUndefined();
    // macOS: Chrome Beta or Canary, Edge Dev, Vivaldi, in /Applications or ~/Applications.
    for (const p of ["/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta", posix.join(home, "Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"), "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"])
      expect(noBrowser({}, "darwin", only(p), home)).toBeUndefined();
    // Windows: Edge Dev, Chrome Canary (SxS), Vivaldi.
    const win = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local", PROGRAMFILES: "C:\\Program Files" };
    for (const p of ["C:\\Program Files\\Microsoft\\Edge Dev\\Application\\msedge.exe", "C:\\Users\\u\\AppData\\Local\\Google\\Chrome SxS\\Application\\chrome.exe", "C:\\Users\\u\\AppData\\Local\\Vivaldi\\Application\\vivaldi.exe"])
      expect(noBrowser(win, "win32", only(p), home)).toBeUndefined();
    // A browser profile folder the helper is registered for (here Edge Beta's), with no program file found.
    expect(noBrowser({ XDG_CONFIG_HOME: posix.join(root, "config") }, "linux", only(posix.join(root, "config", "microsoft-edge-beta")), home)).toBeUndefined();
    // The extension has connected before (its browser is kept next to the pairing code).
    expect(noBrowser({ XDG_CONFIG_HOME: posix.join(root, "config") }, "linux", only(posix.join(root, "config", "sap-ui-automation", "extension-browser")), home)).toBeUndefined();
    // Still nothing of these: the check fails at once.
    expect(noBrowser({ XDG_CONFIG_HOME: posix.join(root, "config") }, "linux", () => false, home)?.ok).toBe(false);
    expect(noBrowser(win, "win32", () => false, home)?.ok).toBe(false);
    expect(noBrowser({}, "darwin", () => false, home)?.ok).toBe(false);
    // SAP_CHROME_PATH naming a missing file is said as it is, whatever else is installed.
    expect(noBrowser({ SAP_CHROME_PATH: "/nope/chrome" }, "linux", only("/usr/bin/vivaldi"), home)?.detail).toContain("SAP_CHROME_PATH names /nope/chrome");
  });

  test("chromeDoctor in extension mode returns without waiting for the extension", async () => {
    if (process.platform === "win32") return;
    // A missing SAP_CHROME_PATH is "no browser" on every machine, with or without Chrome installed.
    const env = { SAP_BROWSER: "extension", SAP_CHROME_PATH: join(root, "no-chrome") };
    const t0 = Date.now();
    const checks = await chromeDoctor(env);
    // The answer is noBrowser's own, given before the extension is asked; the extension would be waited for 35 s
    // (EXTENSION_DOCTOR_WAIT_MS, surfaces/browser/chrome.ts), so a bound well under that holds on a busy machine too.
    expect(checks).toEqual([noBrowser(env)!]);
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(checks).toHaveLength(1);
    expect(checks[0]?.ok).toBe(false);
    expect(checks[0]?.detail).toContain("SAP_CHROME_PATH names");
  });
});
