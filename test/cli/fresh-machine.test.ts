/**
 * Fresh-machine install (SAP-95, SAP-96; the install-smoke workflow): what setup writes when it runs
 * from pnpm dlx or bunx, the Node.js line of doctor, doctor --extension with no browser, and the
 * extension's helper for a Chromium or Brave that was installed but never started.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { chromeDoctor, noBrowser } from "../../src/browser/chrome.js";
import { installNativeHost } from "../../src/browser/extension/native.js";
import { doctorReport, nodeCheck } from "../../src/cli/doctor.js";
import { launchCommand, setup } from "../../src/cli/setup.js";
import type { DoctorCheck, Surface } from "../../src/core/types.js";
import { FakeSurface } from "../helpers/fakes.js";

let root: string;
let home: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sap-fresh-machine-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const NPX = ["npx", "-y", "--prefer-offline", "sap-ui-automation"];
const PNPM_LINUX = "/home/u/.cache/pnpm/dlx/0cbe8e15/1a29079ab84-39443d/node_modules/.pnpm/sap-ui-automation@0.8.2/node_modules/sap-ui-automation/dist/cli.js";
const PNPM_WIN = "C:\\Users\\u\\AppData\\Local\\pnpm-cache\\dlx\\0cbe8e15\\1a2-3\\node_modules\\.pnpm\\sap-ui-automation@0.8.2\\node_modules\\sap-ui-automation\\dist\\cli.js";
const BUNX = "/home/u/.bun/install/cache/.bunx-1000/sap-ui-automation@0.8.2/node_modules/sap-ui-automation/dist/cli.js";
const BUNX_TMP = "/tmp/bunx-1000-sap-ui-automation@latest/node_modules/sap-ui-automation/dist/cli.js";
const BUNX_WIN = "C:\\Users\\u\\.bun\\install\\cache\\.bunx-0\\sap-ui-automation@0.8.2\\node_modules\\sap-ui-automation\\dist\\cli.js";
const YARN = "/tmp/xfs-1a2b3c4d/dlx-12345/node_modules/sap-ui-automation/dist/cli.js";

describe("SAP-95: pnpm dlx and bunx write a command that is still there afterwards", () => {
  test("a temporary copy gives the npx command, even when its bin folder is on PATH while it runs", () => {
    for (const argv1 of [PNPM_LINUX, BUNX, BUNX_TMP, YARN]) {
      expect(launchCommand(argv1, "linux", true, "/usr/bin/node")).toEqual(NPX);
      expect(launchCommand(argv1, "darwin", false, "/usr/bin/node")).toEqual(NPX);
    }
    for (const argv1 of [PNPM_WIN, BUNX_WIN]) expect(launchCommand(argv1, "win32", true, "node.exe")).toEqual(["cmd", "/c", ...NPX]);
  });

  test("a global install, or a checkout, keeps its own command", () => {
    expect(launchCommand("/usr/local/lib/node_modules/sap-ui-automation/dist/cli.js", "linux", true, "/usr/bin/node")).toEqual(["sap-ui-automation"]);
    expect(launchCommand("/home/u/.local/share/pnpm/global/5/node_modules/sap-ui-automation/dist/cli.js", "linux", true, "/usr/bin/node")).toEqual(["sap-ui-automation"]);
    expect(launchCommand("/home/u/.bun/install/global/node_modules/sap-ui-automation/dist/cli.js", "linux", true, "/usr/bin/node")).toEqual(["sap-ui-automation"]);
    expect(launchCommand("/home/u/src/dlx/sap/dist/cli.js", "linux", false, "/usr/bin/node")).toEqual(["/usr/bin/node", "/home/u/src/dlx/sap/dist/cli.js"]);
  });

  test("setup run from bunx, with the command on PATH, writes npx into the config", () => {
    mkdirSync(join(home, ".cursor"));
    const was = process.argv[1];
    process.argv[1] = BUNX;
    try {
      setup({ dryRun: false, only: ["cursor"], cwd: root, onPath: () => true, skills: false }, {}, "linux", home);
    } finally {
      process.argv[1] = was as string;
    }
    expect(JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers["sap-ui-automation"]).toEqual({ command: "npx", args: NPX.slice(1) });
  });
});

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
    const t0 = Date.now();
    const checks = await chromeDoctor({ SAP_BROWSER: "extension", SAP_CHROME_PATH: join(root, "no-chrome") });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(checks).toHaveLength(1);
    expect(checks[0]?.ok).toBe(false);
    expect(checks[0]?.detail).toContain("SAP_CHROME_PATH names");
  });
});

describe("SAP-96: the helper is registered for a Chromium or Brave that was never started (Linux)", () => {
  test("its program file is enough; Chrome and Edge keep their fallback", () => {
    const config = join(root, "config");
    const programs = new Set(["/usr/bin/chromium", "/opt/brave.com/brave/brave"]);
    const r = installNativeHost({ platform: "linux", home, env: { XDG_CONFIG_HOME: config }, exists: (p) => programs.has(p) || existsSync(p) });
    const dirs = r.registered.map((f) => f.slice(config.length + 1).split("/NativeMessagingHosts/")[0]);
    expect(dirs).toEqual(["google-chrome", "microsoft-edge", "chromium", "BraveSoftware/Brave-Browser"]);
    for (const f of r.registered) expect(existsSync(f)).toBe(true);
  });

  test("with Chrome's folder there and Chromium installed: both, and no Edge", () => {
    const config = join(root, "config");
    mkdirSync(join(config, "google-chrome"), { recursive: true });
    const r = installNativeHost({ platform: "linux", home, env: { XDG_CONFIG_HOME: config }, exists: (p) => p === "/snap/bin/chromium" || existsSync(p) });
    expect(r.registered.map((f) => f.slice(config.length + 1).split("/NativeMessagingHosts/")[0])).toEqual(["google-chrome", "chromium"]);
  });
});
