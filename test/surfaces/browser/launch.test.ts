/**
 * The SAP window (SAP_BROWSER=launch): where Chrome and its profile are, when a
 * running window is used again and when Chrome is started, and that doctor and
 * SAP_CHROME_CDP start nothing. Chrome is played by a small HTTP server that
 * answers /json/version, and by a starter that writes DevToolsActivePort.
 *
 * With SAP_TEST_CHROME=/path/to/chrome the last block starts a real Chrome.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { chromeDoctor, chromeTabs, disconnectChrome, noSessionHint, openSapWindow, wantInspect } from "../../../src/surfaces/browser/chrome.js";
import {
  browserMode,
  chromeArgs,
  chromeCandidates,
  ensureSapWindow,
  findChrome,
  lastSapAddress,
  rememberSapAddress,
  runningSapWindow,
  sapProfileDir,
  sapWindowStatus,
  startAddressOf,
  startUrl,
  type Starter,
  stateFile,
  trimEndOf,
  whyBrowserEnded,
} from "../../../src/surfaces/browser/launch.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import { Registry } from "../../../src/session/registry.js";
import { NotOpenYet, type SessionInfo, type Surface } from "../../../src/core/types.js";

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sap-gui-mcp-launch-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A "Chrome": answers /json/version with the browser path it was given. */
function fakeChrome(path = "/devtools/browser/fake"): { port: number; path: string; stop: () => void } {
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req): Response => (new URL(req.url).pathname === "/json/version" ? Response.json({ Browser: "Chrome/150.0.0.0", webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}${path}` }) : new Response("no", { status: 404 })),
  });
  const stop = () => server.stop(true);
  cleanups.push(stop);
  return { port: server.port as number, path, stop };
}

const never = new Promise<number | null>(() => {});

describe("SAP_BROWSER", () => {
  test("launch is the default; attach and extension are the other modes; anything else is refused", () => {
    expect(browserMode({})).toBe("launch");
    expect(browserMode({ SAP_BROWSER: " Launch " })).toBe("launch");
    expect(browserMode({ SAP_BROWSER: "attach" })).toBe("attach");
    expect(browserMode({ SAP_BROWSER: "Extension" })).toBe("extension");
    expect(() => browserMode({ SAP_BROWSER: "firefox" })).toThrow("SAP_BROWSER must be launch, attach or extension");
  });
});

describe("finding the installed Chrome", () => {
  test("macOS: Chrome, Edge, Chromium, then Brave; each in /Applications, then the user's Applications", () => {
    expect(chromeCandidates("darwin", {}, "/Users/u")).toEqual([
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Users/u/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Users/u/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Users/u/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Users/u/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ]);
    expect(findChrome("darwin", {}, "/Users/u", (p) => p.startsWith("/Users/u/"))).toBe("/Users/u/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    // Only Edge installed: Edge is started.
    expect(findChrome("darwin", {}, "/Users/u", (p) => p.includes("Edge"))).toBe("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
    // Chrome and Edge: Chrome first.
    expect(findChrome("darwin", {}, "/Users/u", (p) => p.startsWith("/Applications/"))).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  });
  test("Windows: Chrome in Program Files, Program Files (x86), LOCALAPPDATA; then Edge, Chromium and Brave", () => {
    const env = { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
    expect(chromeCandidates("win32", env, "C:\\Users\\u")).toEqual([
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Users\\u\\AppData\\Local\\Chromium\\Application\\chrome.exe",
      "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      "C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      "C:\\Users\\u\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
    ]);
    // A company machine with Edge only: Edge is started, not an error.
    expect(findChrome("win32", env, "C:\\Users\\u", (p) => p.endsWith("msedge.exe"))).toBe("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
    // Chrome and Edge: Chrome first.
    expect(findChrome("win32", env, "C:\\Users\\u", (p) => p.startsWith("C:\\Program Files (x86)"))).toBe("C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe");
    // Without the variables: the usual folders.
    expect(chromeCandidates("win32", {}, "C:\\Users\\u")).toContain("C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe");
    expect(findChrome("win32", env, "C:\\Users\\u", (p) => p.includes("AppData"))).toBe("C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe");
  });
  test("Linux: google-chrome, google-chrome-stable, then chromium, on PATH and in the usual folders", () => {
    const c = chromeCandidates("linux", { PATH: "/opt/bin:/usr/bin" }, "/home/u");
    expect(c[0]).toBe("/opt/bin/google-chrome");
    expect(c.indexOf("/usr/bin/google-chrome-stable")).toBeLessThan(c.indexOf("/opt/bin/chromium"));
    expect(c).toContain("/snap/bin/chromium");
    expect(c).toContain("/opt/google/chrome/chrome");
    expect(findChrome("linux", { PATH: "/opt/bin" }, "/home/u", (p) => p === "/usr/bin/chromium-browser")).toBe("/usr/bin/chromium-browser");
  });
  test("Linux: Edge after Chrome, then Chromium, then Brave", () => {
    const c = chromeCandidates("linux", { PATH: "/opt/bin" }, "/home/u");
    const at = (p: string) => {
      expect(c).toContain(p);
      return c.indexOf(p);
    };
    expect(at("/opt/google/chrome/chrome")).toBeLessThan(at("/opt/bin/microsoft-edge"));
    expect(at("/usr/bin/microsoft-edge-stable")).toBeLessThan(at("/opt/microsoft/msedge/msedge"));
    expect(at("/opt/microsoft/msedge/msedge")).toBeLessThan(at("/opt/bin/chromium"));
    expect(at("/usr/bin/chromium-browser")).toBeLessThan(at("/opt/bin/brave-browser"));
    expect(at("/usr/bin/brave-browser")).toBeLessThan(at("/opt/brave.com/brave/brave"));
    expect(findChrome("linux", {}, "/home/u", (p) => p === "/usr/bin/microsoft-edge-stable" || p === "/usr/bin/brave-browser")).toBe("/usr/bin/microsoft-edge-stable");
    expect(findChrome("linux", {}, "/home/u", (p) => p === "/opt/brave.com/brave/brave")).toBe("/opt/brave.com/brave/brave");
  });
  test("SAP_CHROME_PATH wins, and must exist", () => {
    expect(findChrome("linux", { SAP_CHROME_PATH: "/x/chrome" }, "/home/u", () => true)).toBe("/x/chrome");
    expect(() => findChrome("linux", { SAP_CHROME_PATH: "/x/chrome" }, "/home/u", (p) => p !== "/x/chrome")).toThrow("SAP_CHROME_PATH names /x/chrome, which does not exist");
  });
  test("no browser: the error says to install Chrome or Edge, or to set SAP_CHROME_PATH", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const e = (() => {
        try {
          return findChrome(platform, {}, "/home/u", () => false);
        } catch (x) {
          return (x as Error).message;
        }
      })();
      expect(e).toContain("No Chrome or Edge was found");
      expect(e).toContain("Install Google Chrome (https://www.google.com/chrome/) or Microsoft Edge");
      expect(e).toContain("SAP_CHROME_PATH");
    }
  });
});

describe("the profile directory of the SAP window", () => {
  test("per platform", () => {
    expect(sapProfileDir("darwin", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/sap-ui-automation/chrome");
    expect(sapProfileDir("win32", { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\sap-ui-automation\\chrome");
    expect(sapProfileDir("win32", {}, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\sap-ui-automation\\chrome");
    expect(sapProfileDir("linux", {}, "/home/u")).toBe("/home/u/.local/share/sap-ui-automation/chrome");
    expect(sapProfileDir("linux", { XDG_DATA_HOME: "/data" }, "/home/u")).toBe("/data/sap-ui-automation/chrome");
  });
  test("SAP_CHROME_PROFILE names another one", () => {
    expect(sapProfileDir("linux", { SAP_CHROME_PROFILE: "/tmp/p" }, "/home/u")).toBe("/tmp/p");
    // One profile per brand: Chrome and Edge never share one; Chrome keeps the folder it always had.
    expect(sapProfileDir("win32", { LOCALAPPDATA: "C:\\L" }, "C:\\u", "edge")).toBe("C:\\L\\sap-ui-automation\\edge");
    expect(sapProfileDir("darwin", {}, "/Users/u", "brave")).toBe("/Users/u/Library/Application Support/sap-ui-automation/brave");
    expect(sapProfileDir("linux", {}, "/home/u", "chrome")).toBe("/home/u/.local/share/sap-ui-automation/chrome");
    expect(sapProfileDir("linux", { SAP_CHROME_PROFILE: "/tmp/p" }, "/home/u", "edge")).toBe("/tmp/p");
  });
  test("it is never Chrome's own default directory", () => {
    expect(sapProfileDir("darwin", {}, "/Users/u")).not.toContain("Google");
    expect(sapProfileDir("linux", {}, "/home/u")).not.toContain("google-chrome");
  });
  test("the state file lies next to it", () => {
    expect(stateFile("/data/sap-ui-automation/chrome")).toBe("/data/sap-ui-automation/chrome.json");
    expect(stateFile("C:\\x\\chrome\\")).toBe("C:\\x\\chrome.json");
  });
  test("trailing separators go in linear time, even a long run that does not end the path", () => {
    expect(trimEndOf("http://h:9222//", "/")).toBe("http://h:9222");
    expect(trimEndOf("///", "/")).toBe("");
    const long = `${"/".repeat(100_000)}x`;
    const t0 = performance.now();
    expect(trimEndOf(long, "/")).toBe(long);
    expect(stateFile(long)).toBe(`${long}.json`);
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe("the start address", () => {
  test("a SAP address is kept without its transaction, app or session", () => {
    expect(startAddressOf("https://h:44300/sap/bc/gui/sap/its/webgui?sap-client=800&sap-language=EN&~transaction=VA03&x=1#frag")).toBe("https://h:44300/sap/bc/gui/sap/its/webgui?sap-client=800&sap-language=EN");
    expect(startAddressOf("https://h/sap/bc/ui2/flp#SalesOrder-manage")).toBe("https://h/sap/bc/ui2/flp");
    expect(startAddressOf("chrome://newtab")).toBeUndefined();
  });
  test("the last SAP address, else SAP_START_URL, else an empty tab", async () => {
    const profile = join(await tempDir(), "chrome");
    expect(await startUrl({}, profile)).toBe("about:blank");
    expect(await startUrl({ SAP_START_URL: "https://h/sap/bc/ui2/flp" }, profile)).toBe("https://h/sap/bc/ui2/flp");
    await expect(startUrl({ SAP_START_URL: "javascript:alert(1)" }, profile)).rejects.toThrow("SAP_START_URL must be an http or https address");
    await rememberSapAddress(profile, "http://h:8010/sap/bc/gui/sap/its/webgui?sap-client=800&~okcode=x");
    expect(await lastSapAddress(profile)).toBe("http://h:8010/sap/bc/gui/sap/its/webgui?sap-client=800");
    expect(await startUrl({ SAP_START_URL: "https://h/sap/bc/ui2/flp" }, profile)).toBe("http://h:8010/sap/bc/gui/sap/its/webgui?sap-client=800");
  });
  test("a broken state file is no address", async () => {
    const profile = join(await tempDir(), "chrome");
    await writeFile(stateFile(profile), '{"lastSapUrl":"file:///etc/passwd"}');
    expect(await lastSapAddress(profile)).toBeUndefined();
    await writeFile(stateFile(profile), "not json");
    expect(await lastSapAddress(profile)).toBeUndefined();
  });
});

describe("Chrome's switches", () => {
  test("its own profile, a port Chrome chooses, no first-run pages, no automation bar", () => {
    const args = chromeArgs({}, "/p", "https://h/");
    expect(args).toEqual(["--user-data-dir=/p", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "https://h/"]);
    expect(args.join(" ")).not.toContain("enable-automation");
    expect(chromeArgs({ SAP_CHROME_ARGS: "--headless=new  --no-sandbox" }, "/p", "u").slice(4)).toEqual(["--headless=new", "--no-sandbox", "u"]);
  });
});

describe("the window that runs is used again; else Chrome is started", () => {
  const env = (profile: string) => ({ SAP_CHROME_PROFILE: profile, SAP_CHROME_PATH: "/fake/chrome" });
  const exists = () => true;

  test("a DevToolsActivePort whose port answers as that Chrome: no start", async () => {
    const profile = await tempDir();
    const chrome = fakeChrome();
    await writeFile(join(profile, "DevToolsActivePort"), `${chrome.port}\n${chrome.path}\n`);
    let starts = 0;
    const w = await ensureSapWindow(env(profile), { exists, start: () => (starts++, { exited: never }) });
    expect(w).toEqual({ url: `ws://127.0.0.1:${chrome.port}${chrome.path}`, port: chrome.port, profileDir: profile, launched: false });
    expect(starts).toBe(0);
  });

  test("no file: Chrome is started with the profile, and its port is read when it appears", async () => {
    const profile = join(await tempDir(), "sub", "chrome");
    const chrome = fakeChrome("/devtools/browser/new");
    const calls: { exe: string; args: string[] }[] = [];
    const start: Starter = (exe, args) => {
      calls.push({ exe, args });
      setTimeout(() => void writeFile(join(profile, "DevToolsActivePort"), `${chrome.port}\n${chrome.path}\n`), 150);
      return { exited: never };
    };
    const w = await ensureSapWindow(env(profile), { exists, start });
    expect(w.launched).toBe(true);
    expect(w.url).toBe(`ws://127.0.0.1:${chrome.port}/devtools/browser/new`);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.exe).toBe("/fake/chrome");
    expect(calls[0]?.args[0]).toBe(`--user-data-dir=${profile}`);
    expect(calls[0]?.args).toContain("--remote-debugging-port=0");
    expect(calls[0]?.args.at(-1)).toBe("about:blank");
  });

  test("a stale file (its Chrome has ended): Chrome is started again", async () => {
    const profile = await tempDir();
    await writeFile(join(profile, "DevToolsActivePort"), "1\n/devtools/browser/old\n");
    expect(await runningSapWindow(profile)).toBeUndefined();
    const chrome = fakeChrome("/devtools/browser/again");
    let starts = 0;
    const start: Starter = () => {
      starts++;
      void writeFile(join(profile, "DevToolsActivePort"), `${chrome.port}\n${chrome.path}\n`);
      return { exited: never };
    };
    const w = await ensureSapWindow(env(profile), { exists, start });
    expect(starts).toBe(1);
    expect(w.launched).toBe(true);
    expect(w.port).toBe(chrome.port);
  });

  test("a port that another program took over is not believed", async () => {
    const profile = await tempDir();
    const other = fakeChrome("/devtools/browser/someone-else");
    await writeFile(join(profile, "DevToolsActivePort"), `${other.port}\n/devtools/browser/old\n`);
    expect(await runningSapWindow(profile)).toBeUndefined();
  });

  test("the window opens on the last SAP address", async () => {
    const profile = await tempDir();
    await rememberSapAddress(profile, "https://h/sap/bc/ui2/flp?sap-client=100#Shell-home");
    const chrome = fakeChrome();
    let url: string | undefined;
    const start: Starter = (_exe, args) => {
      url = args.at(-1);
      void writeFile(join(profile, "DevToolsActivePort"), `${chrome.port}\n${chrome.path}\n`);
      return { exited: never };
    };
    await ensureSapWindow(env(profile), { exists, start });
    expect(url).toBe("https://h/sap/bc/ui2/flp?sap-client=100");
  });

  test("a second Chrome that hands over to the running one and ends: the running one's port is read", async () => {
    // Chrome's profile lock: the process we started ends with 0, and the Chrome that holds the profile has the port.
    const profile = await tempDir();
    const chrome = fakeChrome();
    const start: Starter = () => {
      setTimeout(() => void writeFile(join(profile, "DevToolsActivePort"), `${chrome.port}\n${chrome.path}\n`), 300);
      return { exited: Promise.resolve(0) };
    };
    const w = await ensureSapWindow(env(profile), { exists, start, graceMs: 2000 });
    expect(w.port).toBe(chrome.port);
  });

  test("it hands over to a Chrome that opened no port: the error says to close that window", async () => {
    const profile = await tempDir();
    const e = await ensureSapWindow(env(profile), { exists, start: () => ({ exited: Promise.resolve(0) }), graceMs: 200 }).catch((x: Error) => x.message);
    expect(e).toContain("may already use the profile");
    expect(e).toContain("Google Chrome started and ended at once");
    expect(e).toContain("close that window");
  });

  test("Chrome ends with an error, cannot be started, or never opens its port", async () => {
    const profile = await tempDir();
    const crashed = await ensureSapWindow(env(profile), { exists, start: () => ({ exited: Promise.resolve(1) }), graceMs: 100 }).catch((x: Error) => x.message);
    expect(crashed).toContain("Chrome ended at once (exit code 1)");
    const missing = await ensureSapWindow(env(profile), { exists, start: () => ({ exited: Promise.reject(new Error("spawn /fake/chrome ENOENT")) }) }).catch((x: Error) => x.message);
    expect(missing).toContain("The browser could not be started (/fake/chrome): spawn /fake/chrome ENOENT");
    const silent = await ensureSapWindow(env(profile), { exists, start: () => ({ exited: never }), timeoutMs: 300 }).catch((x: Error) => x.message);
    expect(silent).toContain("did not open the SAP window within");
  });

  test("Chrome ends at once and says why: the reason and its step, not \"start it by hand\" (SAP-96)", async () => {
    const profile = await tempDir();
    const sandbox =
      "[3740814:3740814:1219/224107.335917:FATAL:content/browser/zygote_host/zygote_host_impl_linux.cc:145] No usable sandbox! If you are running on Ubuntu 23.10+ ...\nReceived signal 6\n#0 0x59632edbeb83 (/x/chrome+0x670ab82)\n[end of stack trace]\n";
    const e = await ensureSapWindow(env(profile), { exists, start: () => ({ exited: Promise.resolve(null), output: () => sandbox }), graceMs: 100 }).catch((x: Error) => x.message);
    expect(e).toContain("Chrome ended at once (exit code none)");
    expect(e).toContain("No usable sandbox");
    expect(e).toContain("https://www.google.com/chrome/");
    expect(e).toContain("SAP_CHROME_ARGS=--no-sandbox");
    expect(e).not.toContain("Start it by hand");
    const root = await ensureSapWindow(env(profile), { exists, start: () => ({ exited: Promise.resolve(1), output: () => "[1:1:0101/000000.0:ERROR:zygote_host_impl_linux.cc(101)] Running as root without --no-sandbox is not supported. See https://crbug.com/638180.\n" }), graceMs: 100 }).catch((x: Error) => x.message);
    expect(root).toContain("run the server as a normal user");
    // Nothing on stderr: the old step stays.
    const quiet = await ensureSapWindow(env(profile), { exists, start: () => ({ exited: Promise.resolve(1), output: () => "" }), graceMs: 100 }).catch((x: Error) => x.message);
    expect(quiet).toContain("Start it by hand to see why");
  });

  test("headless on macOS: Chrome's mock keychain, so a first start does not wait for a prompt nobody sees", () => {
    expect(chromeArgs({ SAP_CHROME_HEADLESS: "on" }, "/p", "u", "darwin")).toContain("--use-mock-keychain");
    expect(chromeArgs({ SAP_CHROME_HEADLESS: "on" }, "/p", "u", "linux")).not.toContain("--use-mock-keychain");
    expect(chromeArgs({}, "/p", "u", "darwin")).not.toContain("--use-mock-keychain");
  });

  test("whyBrowserEnded: the FATAL line, else the last line, without Chromium's prefix or a stack trace", () => {
    expect(whyBrowserEnded("")).toBeUndefined();
    expect(whyBrowserEnded("[9:9:1219/1.2:ERROR:bus.cc(407)] Failed to connect to the bus\n[9:9:1219/1.2:FATAL:gpu.cc(1)] GPU process isn't usable. Goodbye.\n#0 0x1 (/c+0x1)\nr8: 0000 r9: 0000\n")).toBe('It said: "GPU process isn\'t usable. Goodbye."');
    expect(whyBrowserEnded("[1:1:0101/0:ERROR:ozone_platform_x11.cc(240)] Missing X server or $DISPLAY\n")).toContain("SAP_CHROME_HEADLESS=on");
    expect(whyBrowserEnded("something odd\n")).toBe('It said: "something odd"');
    const lib = whyBrowserEnded("/c/chrome: error while loading shared libraries: libglib-2.0.so.0: cannot open shared object file: No such file or directory\n");
    expect(lib).toContain("lacks the system library libglib-2.0.so.0");
    expect(lib).toContain("ghcr.io/didroai/sap-ui-mcp");
  });

  test("startDetached keeps what a real program wrote to stderr", async () => {
    if (process.platform === "win32") return;
    const { startDetached } = await import("../../../src/surfaces/browser/launch.js");
    const profile = await tempDir();
    const s = startDetached(process.execPath, ["-e", "process.stderr.write('No usable sandbox! test\\n'); process.exit(3)", `--user-data-dir=${profile}`]);
    expect(await s.exited).toBe(3);
    expect(s.output?.()).toContain("No usable sandbox! test");
  });

  test("no Chrome installed: nothing is started, and the error says what to do", async () => {
    const profile = await tempDir();
    let starts = 0;
    const e = await ensureSapWindow({ SAP_CHROME_PROFILE: profile }, { platform: "linux", exists: () => false, start: () => (starts++, { exited: never }) }).catch((x: Error) => x.message);
    expect(e).toContain("No Chrome or Edge was found");
    expect(starts).toBe(0);
  });

  test("launch: false starts nothing and says NotOpenYet", async () => {
    const profile = await tempDir();
    let starts = 0;
    const e = await ensureSapWindow(env(profile), { exists, launch: false, start: () => (starts++, { exited: never }) }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NotOpenYet);
    expect(starts).toBe(0);
  });
});

/** A program that leaves a mark when it is run: the tests below prove that it was not. */
async function markerChrome(): Promise<{ exe: string; ran: () => boolean; profile: string }> {
  const dir = await tempDir();
  const exe = join(dir, "chrome.sh");
  const mark = join(dir, "started");
  await writeFile(exe, `#!/bin/sh\ntouch "${mark}"\n`);
  await chmod(exe, 0o755);
  return { exe, ran: () => existsSync(mark), profile: join(dir, "profile") };
}

describe("what starts no Chrome", () => {
  test("doctor: it says that the window is not open, and where its profile is", async () => {
    const m = await markerChrome();
    const env = { SAP_CHROME_PATH: m.exe, SAP_CHROME_PROFILE: m.profile };
    const checks = await chromeDoctor(env);
    expect(checks.every((c) => c.ok)).toBe(true);
    expect(checks[0]?.detail).toBe(`found at ${m.exe}`);
    expect(checks[1]?.check).toBe("SAP window");
    // Not open is no failure; doctor's route says how to open it.
    expect(checks[1]?.detail).toBe(`not open (profile ${m.profile})`);
    expect(m.ran()).toBe(false);
    expect(existsSync(m.profile)).toBe(false);
    expect((await sapWindowStatus(env)).running).toBeUndefined();
  });

  test("the SAP window's profile follows the browser found: Edge gets its own, Chrome keeps chrome", async () => {
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const onlyEdge = await sapWindowStatus({ LOCALAPPDATA: "C:\\L", PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)" }, { platform: "win32", home: "C:\\u", exists: (p) => p === edge });
    expect(onlyEdge.exe).toBe(edge);
    expect(onlyEdge.profileDir).toBe("C:\\L\\sap-ui-automation\\edge");
    const none = await sapWindowStatus({ LOCALAPPDATA: "C:\\L" }, { platform: "win32", home: "C:\\u", exists: () => false });
    expect(none.exe).toBeUndefined();
    expect(none.problem).toContain("No Chrome or Edge was found");
    expect(none.profileDir).toBe("C:\\L\\sap-ui-automation\\chrome");
  });

  test("doctor without a Chrome: not ok, with the step to take", async () => {
    const m = await markerChrome();
    const checks = await chromeDoctor({ SAP_CHROME_PATH: join(m.profile, "nope"), SAP_CHROME_PROFILE: m.profile });
    expect(checks).toHaveLength(1);
    expect(checks[0]?.ok).toBe(false);
    expect(checks[0]?.detail).toContain("which does not exist");
    expect(checks[0]?.fix).toContain("Set SAP_CHROME_PATH to the program file of your browser");
  });

  test("SAP_CHROME_CDP wins over launch mode and is tried alone", async () => {
    const m = await markerChrome();
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("not found", { status: 404 }) });
    cleanups.push(() => server.stop(true));
    const env = { SAP_CHROME_CDP: `http://127.0.0.1:${server.port}`, SAP_BROWSER: "launch", SAP_CHROME_PATH: m.exe, SAP_CHROME_PROFILE: m.profile };
    const e = await chromeTabs(env).catch((x: Error) => x.message);
    expect(e).toContain("No Chrome answers at SAP_CHROME_CDP");
    expect(m.ran()).toBe(false);
    const doctor = await chromeDoctor(env);
    expect(doctor[0]?.detail).toContain("No Chrome answers at SAP_CHROME_CDP");
    expect(m.ran()).toBe(false);
    await expect(openSapWindow(env)).rejects.toThrow("SAP_CHROME_CDP is set");
  });

  test("attach mode: the everyday Chrome is looked for as before, and nothing is started", async () => {
    const m = await markerChrome();
    const env = { SAP_BROWSER: "attach", SAP_CHROME_PATH: m.exe, SAP_CHROME_PROFILE: m.profile, CHROME_CONFIG_HOME: "/nonexistent-sap-gui-mcp", XDG_CONFIG_HOME: "/nonexistent-sap-gui-mcp" };
    const e = await chromeTabs(env).catch((x: Error) => x.message);
    expect(e).toContain("No Chrome to attach to.");
    expect(e).toContain("chrome://inspect/#remote-debugging");
    const doctor = await chromeDoctor(env);
    expect(doctor[0]?.ok).toBe(false);
    expect(doctor[0]?.fix).toMatch(/chrome:\/\/inspect|quit Chrome completely/);
    expect(m.ran()).toBe(false);
    expect(noSessionHint(env)).toBeUndefined();
    await expect(openSapWindow(env)).rejects.toThrow("SAP_BROWSER=attach");
  });

  test("extension mode: the SAP window command says the extension is used, not attach", async () => {
    await expect(openSapWindow({ SAP_BROWSER: "extension" })).rejects.toThrow("SAP_BROWSER=extension: the server uses your Chrome through the SAP UI MCP extension");
  });

  test("a quiet look for tabs (the registry's first pass) says NotOpenYet", async () => {
    const m = await markerChrome();
    const e = await chromeTabs({ SAP_CHROME_PATH: m.exe, SAP_CHROME_PROFILE: m.profile }, { quiet: true }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NotOpenYet);
    expect(m.ran()).toBe(false);
  });
});

describe("the registry opens the SAP window only when nothing else is open", () => {
  const session = (surface: "sapgui" | "webgui", id: string): SessionInfo => ({ id, surface, where: id, system: "ABA" });
  function web(found: SessionInfo[], hint?: string) {
    const calls: boolean[] = [];
    const s: Surface = {
      name: "webgui",
      discover: async (options) => {
        calls.push(options?.quiet === true);
        if (options?.quiet) throw new NotOpenYet("The SAP window is not running.");
        return found;
      },
      open: async () => {
        throw new Error("no");
      },
      doctor: async () => [],
      whenEmpty: () => hint,
    };
    return { s, calls };
  }
  const gui = (found: SessionInfo[]): Surface => ({ name: "sapgui", discover: async () => found, open: async () => { throw new Error("no"); }, doctor: async () => [] });

  test("SAP GUI has a session: the web surface is asked quietly only, and its closed window is no error", async () => {
    const w = web([session("webgui", "chrome:1")]);
    const r = await new Registry([gui([session("sapgui", "ses[0]")]), w.s], policyFromEnv({})).discover();
    expect(w.calls).toEqual([true]);
    expect(r.sessions.map((x) => x.id)).toEqual(["ses[0]"]);
    expect(r.errors).toEqual([]);
    expect(r.allFailed).toBe(false);
  });

  test("nothing open anywhere: the web surface is asked again and may open its window", async () => {
    const w = web([session("webgui", "chrome:1")]);
    const r = await new Registry([gui([]), w.s], policyFromEnv({})).discover();
    expect(w.calls).toEqual([true, false]);
    expect(r.sessions.map((x) => x.id)).toEqual(["chrome:1"]);
  });

  test("the window is open and empty: the answer tells the agent to ask the user to log on there", async () => {
    const w = web([], "Ask the user to open their SAP address in that window and log on.");
    const registry = new Registry([w.s], policyFromEnv({}));
    const r = await registry.discover();
    expect(r.hint).toContain("log on");
    const e = await registry.session().catch((x: Error) => x.message);
    expect(e).toBe("No open SAP session found. Ask the user to open their SAP address in that window and log on.");
  });
});

const exe = process.env.SAP_TEST_CHROME;
describe.skipIf(!exe)("a real Chrome", () => {
  test("is started once, used again, started again after it ended; only its tabs are seen", async () => {
    const dir = await tempDir();
    const profile = join(dir, "chrome");
    const page = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<title>Start</title>hello", { headers: { "content-type": "text/html" } }) });
    cleanups.push(() => page.stop(true));
    const env = { SAP_CHROME_PATH: exe, SAP_CHROME_PROFILE: profile, SAP_CHROME_ARGS: "--headless=new --no-sandbox", SAP_START_URL: `http://127.0.0.1:${page.port}/` };
    const end = async () => {
      const w = await runningSapWindow(profile);
      if (!w) return;
      const b = await chromium.connectOverCDP(w.url, { noDefaults: true, isLocal: true });
      const s = await b.newBrowserCDPSession();
      await s.send("Browser.close").catch(() => {});
      await b.close().catch(() => {});
      for (let i = 0; i < 50 && (await runningSapWindow(profile)); i++) await Bun.sleep(100);
    };
    cleanups.push(async () => {
      await disconnectChrome();
      await end();
    });

    expect((await chromeDoctor(env))[1]?.detail).toStartWith("not open (profile ");
    expect(await runningSapWindow(profile)).toBeUndefined();

    // 1. The first call starts Chrome, on the start address.
    const waitTabs = async () => {
      for (let i = 0; i < 50; i++) {
        const t = await chromeTabs(env);
        if (t.length) return t;
        await Bun.sleep(100);
      }
      return [];
    };
    const tabs = await waitTabs();
    expect(tabs.map((t) => t.origin)).toEqual([`http://127.0.0.1:${page.port}`]);
    const first = await runningSapWindow(profile);
    expect(first).toBeDefined();
    expect(noSessionHint(env)).toContain("Ask the user to open their SAP address in that window");
    const doctor = await chromeDoctor(env);
    expect(doctor[0]?.detail).toContain("through the SAP window");

    // A second window opened by the source tab carries its CDP opener even after rediscovery.
    const source = tabs[0]!;
    const [popup] = await Promise.all([
      source.page.waitForEvent("popup"),
      source.page.evaluate(() => { window.open("/second"); }),
    ]);
    await popup.waitForLoadState();
    const child = (await chromeTabs(env)).find(t => t.url.endsWith("/second"));
    expect(child?.openerId).toBe(source.id);
    await popup.close();

    // 2. Another connection (as a new server process makes) uses the same Chrome.
    await disconnectChrome();
    expect((await runningSapWindow(profile))?.url).toBe(first!.url);
    const again = await openSapWindow(env);
    expect(again.started).toBe(false);
    expect((await runningSapWindow(profile))?.url).toBe(first!.url);

    // 3. Chrome ends: the next call starts it again.
    await disconnectChrome();
    await end();
    expect(await runningSapWindow(profile)).toBeUndefined();
    expect((await waitTabs()).length).toBe(1);
    const second = await runningSapWindow(profile);
    expect(second).toBeDefined();
    expect(second!.url).not.toBe(first!.url);
  }, 60_000);

  test("doctor opens no window in a SAP window without one; a connection to another browser lets the first go", async () => {
    const dir = await tempDir();
    const profile = join(dir, "chrome");
    const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<title>x</title>", { headers: { "content-type": "text/html" } }) });
    cleanups.push(() => site.stop(true));
    const env = { SAP_CHROME_PATH: exe, SAP_CHROME_PROFILE: profile, SAP_CHROME_ARGS: "--headless=new --no-sandbox", SAP_START_URL: `http://127.0.0.1:${site.port}/` };
    cleanups.push(async () => {
      await disconnectChrome();
      const w = await runningSapWindow(profile);
      if (!w) return;
      const b = await chromium.connectOverCDP(w.url, { noDefaults: true, isLocal: true });
      await (await b.newBrowserCDPSession()).send("Browser.close").catch(() => {});
      await b.close().catch(() => {});
      for (let i = 0; i < 50 && (await runningSapWindow(profile)); i++) await Bun.sleep(100);
    });
    await openSapWindow(env);
    const w = await runningSapWindow(profile);
    expect(w).toBeDefined();
    // The same Chrome reached at its own address: another connection, as SAP_CHROME_CDP makes.
    const other = { SAP_CHROME_CDP: w!.url };
    const first = await chromium.connectOverCDP(w!.url, { noDefaults: true, isLocal: true });
    for (const p of first.contexts().flatMap((c) => c.pages())) await p.close();
    await first.close();
    const doctor = await chromeDoctor(env);
    expect(doctor.find((c) => c.check === "Chrome tabs")?.detail).toBe("no web page open (chrome:// pages are not counted)");
    const look = await chromium.connectOverCDP(w!.url, { noDefaults: true, isLocal: true });
    expect(look.contexts().flatMap((c) => c.pages())).toHaveLength(0);
    await look.close();
    // A connection to another endpoint replaces the SAP window's: the one it replaces is closed.
    const helper = await chromium.connectOverCDP(w!.url, { noDefaults: true, isLocal: true });
    await (await helper.contexts()[0]!.newPage()).goto(`http://127.0.0.1:${site.port}/`);
    await helper.close();
    const before = (await chromeTabs(env, { quiet: true }))[0]?.page.context().browser();
    expect(before?.isConnected()).toBe(true);
    await chromeTabs(other);
    for (let i = 0; i < 50 && before?.isConnected(); i++) await Bun.sleep(20);
    expect(before?.isConnected()).toBe(false);
  }, 30_000);

  test("a quiet and a normal look that race keep one connection: neither closes the other's pages", async () => {
    const dir = await tempDir();
    const profile = join(dir, "chrome");
    const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<title>x</title>", { headers: { "content-type": "text/html" } }) });
    cleanups.push(() => site.stop(true));
    const env = { SAP_CHROME_PATH: exe, SAP_CHROME_PROFILE: profile, SAP_CHROME_ARGS: "--headless=new --no-sandbox", SAP_START_URL: `http://127.0.0.1:${site.port}/` };
    cleanups.push(async () => {
      await disconnectChrome();
      const w = await runningSapWindow(profile);
      if (!w) return;
      const b = await chromium.connectOverCDP(w.url, { noDefaults: true, isLocal: true });
      await (await b.newBrowserCDPSession()).send("Browser.close").catch(() => {});
      await b.close().catch(() => {});
      for (let i = 0; i < 50 && (await runningSapWindow(profile)); i++) await Bun.sleep(100);
    });
    await openSapWindow(env);
    await disconnectChrome();
    // Two connectOverCDP run at once (the quiet one does not share the normal one's pending connection).
    const [quiet, normal] = await Promise.all([chromeTabs(env, { quiet: true }), chromeTabs(env)]);
    const a = quiet[0]!.page;
    const b = normal[0]!.page;
    await Bun.sleep(200);
    expect(a.context().browser()?.isConnected()).toBe(true);
    expect(b.context().browser()?.isConnected()).toBe(true);
    expect(await a.title()).toBe("x");
    expect(await b.title()).toBe("x");
    // Later calls get the connection that was kept.
    expect((await chromeTabs(env, { quiet: true }))[0]!.page.context().browser()).toBe(a.context().browser());
  }, 30_000);

  test("headless with SAP_CHROME_INSPECT: the window's DevTools answer on that port, and the agent is told how the user logs on", async () => {
    const dir = await tempDir();
    const profile = join(dir, "chrome");
    const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = probe.port;
    probe.stop(true);
    const env = { SAP_CHROME_PATH: exe, SAP_CHROME_PROFILE: profile, SAP_CHROME_HEADLESS: "on", SAP_CHROME_ARGS: "--no-sandbox", SAP_CHROME_INSPECT: String(port) };
    cleanups.push(async () => {
      await disconnectChrome();
      const w = await runningSapWindow(profile);
      if (!w) return;
      const b = await chromium.connectOverCDP(w.url, { noDefaults: true, isLocal: true });
      await (await b.newBrowserCDPSession()).send("Browser.close").catch(() => {});
      await b.close().catch(() => {});
      for (let i = 0; i < 50 && (await runningSapWindow(profile)); i++) await Bun.sleep(100);
    });
    // The MCP server relays; doctor and one-shot commands do not.
    wantInspect();
    await chromeTabs(env);
    const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as Record<string, string>;
    expect(version["User-Agent"]).toContain("HeadlessChrome");
    expect(noSessionHint(env)).toContain(`chrome://inspect in their own Chrome (edge://inspect in Edge), add localhost:${port}`);
    expect((await chromeDoctor(env)).find((c) => c.check === "SAP window logon")?.ok).toBe(true);
    // The relay closes with the connection: the window stays.
    await disconnectChrome();
    expect(await fetch(`http://127.0.0.1:${port}/json/version`).then(() => "answered", () => "closed")).toBe("closed");
    expect(await runningSapWindow(profile)).toBeDefined();
  }, 60_000);
});
