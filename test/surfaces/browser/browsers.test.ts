/**
 * Chrome, Microsoft Edge and the other Chromium browsers: where each is found and keeps its profile,
 * how a running one is found in attach mode (its DevToolsActivePort), what is started, how they are
 * told apart. Fakes only (env, paths, process lists, a port that listens).
 */
import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { brandOfPath, brandOfUserAgent, browserName } from "../../../src/surfaces/browser/brand.js";
import { activePortEndpoints, chromeTabs, chromeUserDataDir, edgeUserDataDir, otherUserDataDir, parseDevToolsActivePort } from "../../../src/surfaces/browser/chrome.js";
import { browserFile, browserToStart, rememberBrowser, rememberedBrowser, runningProbe, startCommand } from "../../../src/surfaces/browser/extension/index.js";
import { hostManifestDirs, missingWindowsKeys, NATIVE_HOST, WINDOWS_HOSTS, WINDOWS_KEYS } from "../../../src/surfaces/browser/extension/native.js";
import { browserOfPath } from "../../../src/surfaces/browser/launch.js";

const EDGE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 Edg/144.0.3719.82";
const CHROME_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36";

describe("which browser", () => {
  test("from the user agent: Edg/ is Edge; Brave and Chromium read as Chrome", () => {
    expect(browserName(EDGE_UA)).toBe("Microsoft Edge");
    expect(brandOfUserAgent(EDGE_UA)).toBe("edge");
    expect(browserName(CHROME_UA)).toBe("Chrome");
    expect(browserName(undefined)).toBe("Chrome");
  });
  test("from the program file", () => {
    expect(brandOfPath("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe")).toBe("edge");
    expect(brandOfPath("/opt/microsoft/msedge/msedge")).toBe("edge");
    expect(brandOfPath("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser")).toBe("brave");
    expect(brandOfPath("C:\\Users\\u\\AppData\\Local\\Chromium\\Application\\chrome.exe")).toBe("chromium");
    expect(brandOfPath("/opt/google/chrome/chrome")).toBe("chrome");
    expect(brandOfPath("/usr/local/bin/my-browser")).toBeUndefined();
    expect(brandOfPath("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")).toBe("edge");
    expect(brandOfPath("/Applications/Chromium.app/Contents/MacOS/Chromium")).toBe("chromium");
    expect(brandOfPath("/usr/bin/google-chrome-stable")).toBe("chrome");
  });
  test("from the program file: the user's folder name does not count", () => {
    // A user named Sedgwick, Hedge or Brave, or a folder named Chromium, with Chrome installed for them only.
    expect(brandOfPath("C:\\Users\\Sedgwick\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe")).toBe("chrome");
    expect(brandOfPath("C:\\Users\\Hedge\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe")).toBe("chrome");
    expect(brandOfPath("C:\\Users\\Chromium\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe")).toBe("chrome");
    expect(brandOfPath("/Users/brave/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")).toBe("chrome");
    expect(brandOfPath("/home/knowledge/chromium/edge/my-browser")).toBeUndefined();
    expect(browserOfPath("C:\\Users\\Sedgwick\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe")).toBe("Google Chrome");
    const env = { LOCALAPPDATA: "C:\\Users\\Sedgwick\\AppData\\Local" };
    expect(browserToStart("win32", env, "C:\\Users\\Sedgwick", (p) => p.startsWith(env.LOCALAPPDATA) && p.endsWith("chrome.exe"), undefined)).toBe("chrome");
    expect(browserOfPath("/usr/bin/microsoft-edge-stable")).toBe("Microsoft Edge");
    expect(browserOfPath("/usr/local/bin/my-browser")).toBe("The browser");
  });
});

describe("Chrome user-data directory", () => {
  test("macOS", () => {
    expect(chromeUserDataDir("darwin", "stable", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/Google/Chrome");
    expect(chromeUserDataDir("darwin", "beta", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/Google/Chrome Beta");
  });
  test("Windows", () => {
    expect(chromeUserDataDir("win32", "stable", { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data");
    expect(chromeUserDataDir("win32", "beta", {}, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\Google\\Chrome Beta\\User Data");
  });
  test("Linux, with CHROME_CONFIG_HOME before XDG_CONFIG_HOME before ~/.config", () => {
    expect(chromeUserDataDir("linux", "stable", {}, "/home/u")).toBe("/home/u/.config/google-chrome");
    expect(chromeUserDataDir("linux", "beta", { XDG_CONFIG_HOME: "/x" }, "/home/u")).toBe("/x/google-chrome-beta");
    expect(chromeUserDataDir("linux", "stable", { XDG_CONFIG_HOME: "/x", CHROME_CONFIG_HOME: "/c" }, "/home/u")).toBe("/c/google-chrome");
  });
  test("other platforms have none", () => {
    expect(chromeUserDataDir("freebsd", "stable", {}, "/home/u")).toBeUndefined();
    expect(edgeUserDataDir("freebsd", {}, "/home/u")).toBeUndefined();
  });
  test("Microsoft Edge, the second browser", () => {
    expect(edgeUserDataDir("win32", { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\User Data");
    expect(edgeUserDataDir("win32", {}, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\User Data");
    expect(edgeUserDataDir("darwin", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/Microsoft Edge");
    expect(edgeUserDataDir("linux", { XDG_CONFIG_HOME: "/x" }, "/home/u")).toBe("/x/microsoft-edge");
  });
});

describe("DevToolsActivePort", () => {
  test("port on the first line, browser path on the second", () => {
    expect(parseDevToolsActivePort("9222\n/devtools/browser/0a1b2c3d\n")).toBe("ws://127.0.0.1:9222/devtools/browser/0a1b2c3d");
    expect(parseDevToolsActivePort("  51234\r\n/devtools/browser/x\r\n")).toBe("ws://127.0.0.1:51234/devtools/browser/x");
  });
  test("anything else is refused", () => {
    for (const bad of ["", "9222", "abc\n/devtools/browser/x", "0\n/devtools/browser/x", "70000\n/devtools/browser/x", "9222\ndevtools"])
      expect([bad, parseDevToolsActivePort(bad)]).toEqual([bad, undefined]);
  });
});

describe("finding a running Chrome", () => {
  test("a DevToolsActivePort whose port listens is an endpoint; a stale one is not", async () => {
    const config = await mkdtemp(join(tmpdir(), "sap-gui-mcp-"));
    const server = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    try {
      await mkdir(join(config, "google-chrome"), { recursive: true });
      await mkdir(join(config, "google-chrome-beta"), { recursive: true });
      await writeFile(join(config, "google-chrome", "DevToolsActivePort"), `${port}\n/devtools/browser/abc\n`);
      await writeFile(join(config, "google-chrome-beta", "DevToolsActivePort"), "1\n/devtools/browser/stale\n");
      const tried: string[] = [];
      const found = await activePortEndpoints({ CHROME_CONFIG_HOME: config, XDG_CONFIG_HOME: config }, tried, "linux", config);
      expect(found.map((e) => e.url)).toEqual([`ws://127.0.0.1:${port}/devtools/browser/abc`]);
      expect(found[0]?.from).toContain("Chrome stable");
      expect(tried.join("\n")).toContain("nothing listens");
    } finally {
      server.close();
      await rm(config, { recursive: true, force: true });
    }
  });
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a file this app may not read is reported to the caller, for this call only", async () => {
    const config = await mkdtemp(join(tmpdir(), "sap-gui-mcp-"));
    try {
      await mkdir(join(config, "google-chrome"), { recursive: true });
      const file = join(config, "google-chrome", "DevToolsActivePort");
      await writeFile(file, "9\n/devtools/browser/x\n");
      await chmod(file, 0o000);
      const env = { CHROME_CONFIG_HOME: config, XDG_CONFIG_HOME: config };
      const blocked: string[] = [];
      expect(await activePortEndpoints(env, [], "linux", config, blocked)).toEqual([]);
      expect(blocked).toEqual([file]);
      // Nothing is kept from one call to the next: a later call starts empty.
      const again: string[] = [];
      await chmod(file, 0o600);
      await activePortEndpoints(env, [], "linux", config, again);
      expect(again).toEqual([]);
    } finally {
      await rm(config, { recursive: true, force: true });
    }
  });
  test("an endpoint says what kind it is", async () => {
    const config = await mkdtemp(join(tmpdir(), "sap-gui-mcp-"));
    const server = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    try {
      await mkdir(join(config, "google-chrome"), { recursive: true });
      await writeFile(join(config, "google-chrome", "DevToolsActivePort"), `${(server.address() as { port: number }).port}\n/devtools/browser/abc\n`);
      const found = await activePortEndpoints({ CHROME_CONFIG_HOME: config, XDG_CONFIG_HOME: config }, [], "linux", config);
      expect(found.map((e) => e.kind)).toEqual(["active-port"]);
    } finally {
      server.close();
      await rm(config, { recursive: true, force: true });
    }
  });
  test("no file, no endpoint", async () => {
    const tried: string[] = [];
    expect(await activePortEndpoints({ CHROME_CONFIG_HOME: "/nonexistent-sap-gui-mcp", XDG_CONFIG_HOME: "/nonexistent-sap-gui-mcp" }, tried, "linux", "/nonexistent-home")).toEqual([]);
    expect(tried).toHaveLength(6);
    expect(tried[2]).toContain("microsoft-edge");
  });
  test("Edge's DevToolsActivePort is an endpoint too, after Chrome's", async () => {
    const config = await mkdtemp(join(tmpdir(), "sap-gui-mcp-"));
    const server = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    try {
      await mkdir(join(config, "microsoft-edge"), { recursive: true });
      await writeFile(join(config, "microsoft-edge", "DevToolsActivePort"), `${port}\n/devtools/browser/edge\n`);
      const found = await activePortEndpoints({ CHROME_CONFIG_HOME: config, XDG_CONFIG_HOME: config }, [], "linux", config);
      expect(found.map((e) => e.url)).toEqual([`ws://127.0.0.1:${port}/devtools/browser/edge`]);
      expect(found[0]?.from).toContain("Microsoft Edge");
    } finally {
      server.close();
      await rm(config, { recursive: true, force: true });
    }
  });
  test("with nothing configured and no browser allowing it, the server attaches to nothing: port 9222 is not tried", async () => {
    const e = await chromeTabs({ SAP_BROWSER: "attach", CHROME_CONFIG_HOME: "/nonexistent-sap-gui-mcp", XDG_CONFIG_HOME: "/nonexistent-sap-gui-mcp", HOME: "/nonexistent-home" }).catch((x: Error) => x.message);
    // Whatever listens on 9222 on this machine, the answer is "no Chrome", with the steps to take.
    expect(e).toContain("No Chrome to attach to.");
    expect(e).toContain("SAP_CHROME_CDP");
    expect(e).toContain("--user-data-dir");
    expect(e).not.toContain("9222: answers");
  });
});

describe("an http endpoint that serves no /json/version", () => {
  // macOS, 2026-11-22: Chrome allowed remote debugging from chrome://inspect, where http://127.0.0.1:9222/json/version
  // is a 404. Playwright's connection then left an unhandled socket error and doctor ended with a Node stack trace.
  test("is refused with the reason, and the process carries on", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("not found", { status: 404 }) });
    try {
      const e = await chromeTabs({ SAP_CHROME_CDP: `http://127.0.0.1:${server.port}` }).catch((x: Error) => x.message);
      expect(e).toContain("No Chrome answers at SAP_CHROME_CDP");
      expect(e).toContain("/json/version answers 404");
      expect(e).toContain("chrome://inspect");
      await Bun.sleep(200);
    } finally {
      server.stop(true);
    }
  });
});

describe("attach mode: Edge Beta, Chromium and Brave", () => {
  test("their user-data folders per OS", () => {
    const local = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
    expect(otherUserDataDir("win32", "edge-beta", local, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge Beta\\User Data");
    expect(otherUserDataDir("win32", "chromium", local, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\Chromium\\User Data");
    expect(otherUserDataDir("win32", "brave", {}, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data");
    expect(otherUserDataDir("darwin", "edge-beta", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/Microsoft Edge Beta");
    expect(otherUserDataDir("darwin", "chromium", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/Chromium");
    expect(otherUserDataDir("darwin", "brave", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/BraveSoftware/Brave-Browser");
    expect(otherUserDataDir("linux", "edge-beta", {}, "/home/u")).toBe("/home/u/.config/microsoft-edge-beta");
    expect(otherUserDataDir("linux", "chromium", { XDG_CONFIG_HOME: "/x" }, "/home/u")).toBe("/x/chromium");
    expect(otherUserDataDir("linux", "brave", {}, "/home/u")).toBe("/home/u/.config/BraveSoftware/Brave-Browser");
    expect(otherUserDataDir("freebsd", "brave", {}, "/home/u")).toBeUndefined();
  });

  test("probed after Chrome and Edge, in order; each endpoint names its browser", async () => {
    const config = await mkdtemp(join(tmpdir(), "sap-browsers-"));
    const server = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    try {
      for (const dir of ["microsoft-edge", "BraveSoftware/Brave-Browser", "chromium"]) {
        await mkdir(join(config, dir), { recursive: true });
        await writeFile(join(config, dir, "DevToolsActivePort"), `${port}\n/devtools/browser/${dir.replace(/\W/g, "")}\n`);
      }
      const tried: string[] = [];
      const found = await activePortEndpoints({ CHROME_CONFIG_HOME: config, XDG_CONFIG_HOME: config }, tried, "linux", config);
      expect(found.map((e) => e.browser)).toEqual(["Microsoft Edge", "Chromium", "Brave"]);
      expect(found[2]?.from).toContain("Brave with remote debugging allowed");
      expect(tried.map((t) => t.split(": ")[0])).toEqual(
        ["google-chrome", "google-chrome-beta", "microsoft-edge", "microsoft-edge-beta", "chromium", "BraveSoftware/Brave-Browser"].map((d) => posix.join(config, d, "DevToolsActivePort")),
      );
    } finally {
      server.close();
      await rm(config, { recursive: true, force: true });
    }
  });
});

describe("extension mode: the browser that runs, the one to start", () => {
  test("running: Chrome, Edge and Brave on Windows", () => {
    const [cmd, args, test] = runningProbe("win32");
    expect([cmd, ...args]).toEqual(["tasklist", "/NH", "/FO", "CSV"]);
    expect(test('"msedge.exe","1234","Console","1","120,000 K"\r\n')).toBe(true);
    expect(test('"brave.exe","1234","Console","1","120,000 K"\r\n')).toBe(true);
    expect(test('"System","4","Services","0","100 K"\r\n"chrome.exe","88","Console","1","9 K"\r\n')).toBe(true);
    expect(test('"msedgewebview2.exe","1234","Console","1","120,000 K"\r\n"explorer.exe","1","Console","1","1 K"\r\n')).toBe(false);
  });
  test("running: Edge in the background does not count when Chrome is the one to start", () => {
    const edgeOnly = '"msedge.exe","1234","Console","1","120,000 K"\r\n';
    expect(runningProbe("win32", "chrome")[2](edgeOnly)).toBe(false);
    expect(runningProbe("win32", "chrome")[2]('"chrome.exe","88","Console","1","9 K"\r\n')).toBe(true);
    expect(runningProbe("win32", "brave")[2](edgeOnly)).toBe(false);
    expect(runningProbe("win32", "edge")[2](edgeOnly)).toBe(true);
    expect(runningProbe("darwin", "chrome")[1]).toEqual(["-x", "Google Chrome|Brave Browser|Chromium"]);
    expect(runningProbe("darwin", "edge")[1]).toEqual(["-x", "Google Chrome|Microsoft Edge|Brave Browser|Chromium"]);
    const linux = new RegExp(runningProbe("linux", "chrome")[1][1]!);
    expect(linux.test("/opt/microsoft/msedge/msedge --no-startup-window")).toBe(false);
    expect(linux.test("/opt/google/chrome/chrome --type=x")).toBe(true);
    expect(new RegExp(runningProbe("linux", "edge")[1][1]!).test("/opt/microsoft/msedge/msedge")).toBe(true);
  });
  test("running: macOS names each app; Linux matches msedge and brave too", () => {
    const [cmd, args] = runningProbe("darwin");
    expect([cmd, ...args]).toEqual(["pgrep", "-x", "Google Chrome|Microsoft Edge|Brave Browser|Chromium"]);
    const pattern = new RegExp(runningProbe("linux")[1][1]!);
    for (const line of ["/opt/google/chrome/chrome --type=x", "/opt/microsoft/msedge/msedge", "/usr/bin/microsoft-edge-stable --flag", "/opt/brave.com/brave/brave --x", "/usr/lib/chromium/chromium"]) expect([line, pattern.test(line)]).toEqual([line, true]);
    expect(pattern.test("/usr/bin/bash")).toBe(false);
  });

  test("start: the brand's own command per OS", () => {
    expect(startCommand("edge", "darwin")).toEqual(["open", ["-a", "Microsoft Edge"]]);
    expect(startCommand("edge", "win32")).toEqual(["cmd", ["/c", "start", "", "msedge"]]);
    expect(startCommand("edge", "linux")).toEqual(["microsoft-edge", []]);
    expect(startCommand("chrome", "darwin")).toEqual(["open", ["-a", "Google Chrome"]]);
    expect(startCommand("chrome", "win32")).toEqual(["cmd", ["/c", "start", "", "chrome"]]);
    expect(startCommand("chrome", "linux")).toEqual(["google-chrome", []]);
    expect(startCommand("brave", "darwin")).toEqual(["open", ["-a", "Brave Browser"]]);
    expect(startCommand("brave", "linux")).toEqual(["brave-browser", []]);
  });

  test("which to start: the extension's last browser when it was Edge, else the first one installed, else Chrome", () => {
    const env = { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
    const edgeOnly = (p: string) => p.endsWith("msedge.exe");
    const both = (p: string) => p.endsWith("msedge.exe") || p.endsWith("chrome.exe");
    // A company machine with Edge only, the extension never seen: Edge.
    expect(browserToStart("win32", env, "C:\\Users\\u", edgeOnly, undefined)).toBe("edge");
    // Chrome and Edge installed: Chrome, unless the extension last ran in Edge.
    expect(browserToStart("win32", env, "C:\\Users\\u", both, undefined)).toBe("chrome");
    expect(browserToStart("win32", env, "C:\\Users\\u", both, "chrome")).toBe("chrome");
    expect(browserToStart("win32", env, "C:\\Users\\u", both, "edge")).toBe("edge");
    // Brave only (its user agent reads as Chrome): Brave.
    expect(browserToStart("darwin", {}, "/Users/u", (p) => p.includes("Brave"), "chrome")).toBe("brave");
    // Nothing found: Chrome, as before.
    expect(browserToStart("linux", {}, "/home/u", () => false, undefined)).toBe("chrome");
  });

  test("the extension's browser is kept next to the pairing file; not with SAP_EXTENSION_CODE", async () => {
    const home = await mkdtemp(join(tmpdir(), "sap-browsers-"));
    try {
      const env = { XDG_CONFIG_HOME: join(home, "cfg") };
      expect(browserFile("linux", env, home)).toBe(posix.join(env.XDG_CONFIG_HOME, "sap-ui-automation", "extension-browser"));
      expect(rememberedBrowser("linux", env, home)).toBeUndefined();
      rememberBrowser(EDGE_UA, env, "linux", home);
      expect(await readFile(browserFile("linux", env, home), "utf8")).toBe("edge\n");
      expect(rememberedBrowser("linux", env, home)).toBe("edge");
      rememberBrowser(CHROME_UA, env, "linux", home);
      expect(rememberedBrowser("linux", env, home)).toBe("chrome");
      const ci = { ...env, XDG_CONFIG_HOME: join(home, "ci"), SAP_EXTENSION_CODE: "x" };
      rememberBrowser(EDGE_UA, ci, "linux", home);
      expect(rememberedBrowser("linux", ci, home)).toBeUndefined();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("the extension's helper: where it is registered", () => {
  test("Windows: the keys of Chrome, Edge, Chromium and Brave", () => {
    const tail = `\\NativeMessagingHosts\\${NATIVE_HOST}`;
    expect(WINDOWS_KEYS).toEqual([
      `HKCU\\Software\\Google\\Chrome${tail}`,
      `HKCU\\Software\\Microsoft\\Edge${tail}`,
      `HKCU\\Software\\Chromium${tail}`,
      `HKCU\\Software\\BraveSoftware\\Brave-Browser${tail}`,
    ]);
    expect(WINDOWS_HOSTS.map((h) => h.browser)).toEqual(["Google Chrome", "Microsoft Edge", "Chromium", "Brave"]);
  });
  test("Windows: a missing key of Chrome or Edge is named (reg query, faked)", () => {
    expect(missingWindowsKeys(() => true)).toEqual([]);
    expect(missingWindowsKeys((key) => !key.includes("Microsoft\\Edge"))).toEqual(["Microsoft Edge"]);
    expect(missingWindowsKeys(() => false)).toEqual(["Google Chrome", "Microsoft Edge"]);
  });
  test("macOS and Linux: Edge Beta and Dev too; Chrome and Edge are the fallback", () => {
    const mac = hostManifestDirs("darwin", "/Users/u", {});
    expect(mac.map((d) => d.browser)).toContain("/Users/u/Library/Application Support/Microsoft Edge Beta");
    expect(mac.map((d) => d.browser)).toContain("/Users/u/Library/Application Support/Microsoft Edge Dev");
    expect(mac.filter((d) => d.fallback).map((d) => d.browser)).toEqual(["/Users/u/Library/Application Support/Google/Chrome", "/Users/u/Library/Application Support/Microsoft Edge"]);
    const linux = hostManifestDirs("linux", "/home/u", {});
    expect(linux.map((d) => d.dir)).toContain("/home/u/.config/microsoft-edge-beta/NativeMessagingHosts");
    expect(linux.map((d) => d.dir)).toContain("/home/u/.config/microsoft-edge-dev/NativeMessagingHosts");
    expect(linux.filter((d) => d.fallback).map((d) => d.browser)).toEqual(["/home/u/.config/google-chrome", "/home/u/.config/microsoft-edge"]);
  });
});
