/**
 * The extension's native messaging host (native-host/host.mjs): installed by
 * `sap-ui-automation extension install`, started by Chrome for this extension
 * only. It hands the extension the pairing code (no copying by hand) and keeps
 * saved SAP passwords in the OS keychain. It does not talk to the server.
 *
 * Installing means: copy host.mjs next to the pairing file, write a launcher
 * that runs it with this Node (or Bun), and register the host with each
 * Chromium browser the user has: a manifest in its NativeMessagingHosts folder
 * (macOS, Linux), or a registry key (Windows).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { pairingFile } from "./pairing.js";

type Env = Record<string, string | undefined>;

/** The host's name, as the extension calls it (chrome.runtime.sendNativeMessage). */
export const NATIVE_HOST = "ai.didro.sap_ui_automation";
/** The extension's page in the Chrome Web Store. Edge and Brave install from it too, with the same id. */
export const STORE_URL = "https://chromewebstore.google.com/detail/ui-automation-for-sap/geglpbkaklfpmnbidfcpflegmdkjodkn";

/**
 * The unpacked extension (its id fixed by `key` in manifest.json, the same on every machine), then the Chrome
 * Web Store's. Another store (Edge Add-ons) would give another id, to be added here.
 */
export const EXTENSION_IDS: readonly string[] = ["ojokfbbfoignpfeamomeappgfhapehma", "geglpbkaklfpmnbidfcpflegmdkjodkn"];

/** Google Chrome and Microsoft Edge: registered for even when no browser folder exists yet. */
const DEFAULT_BROWSERS = new Set(["Google/Chrome", "Microsoft Edge", "google-chrome", "microsoft-edge"]);

/**
 * Linux: the program files of browsers that are not registered for by default, so that one installed but
 * never started (no folder under ~/.config yet) gets the helper too.
 */
const LINUX_PROGRAMS: Record<string, string[]> = {
  chromium: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
  "BraveSoftware/Brave-Browser": ["/usr/bin/brave-browser", "/usr/bin/brave", "/opt/brave.com/brave/brave"],
  vivaldi: ["/usr/bin/vivaldi", "/opt/vivaldi/vivaldi"],
};

/**
 * The browsers' user-level NativeMessagingHosts folders, with the browser folder that must exist for each.
 * `programs` (Linux): the browser's program files, any of which also counts as the browser being there.
 * `fallback`: written when no browser folder exists yet (Chrome and Edge).
 */
export function hostManifestDirs(platform: NodeJS.Platform = process.platform, home: string = homedir(), env: Env = process.env): { browser: string; dir: string; programs?: string[]; fallback?: boolean }[] {
  if (platform === "darwin") {
    const base = posix.join(home, "Library", "Application Support");
    return ["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Canary", "Chromium", "Microsoft Edge", "Microsoft Edge Beta", "Microsoft Edge Dev", "BraveSoftware/Brave-Browser", "Vivaldi"].map((b) => ({
      browser: posix.join(base, b),
      dir: posix.join(base, b, "NativeMessagingHosts"),
      ...(DEFAULT_BROWSERS.has(b) ? { fallback: true } : {}),
    }));
  }
  if (platform === "linux") {
    const base = env.XDG_CONFIG_HOME || posix.join(home, ".config");
    return ["google-chrome", "google-chrome-beta", "chromium", "microsoft-edge", "microsoft-edge-beta", "microsoft-edge-dev", "BraveSoftware/Brave-Browser", "vivaldi"].map((b) => ({
      browser: posix.join(base, b),
      dir: posix.join(base, b, "NativeMessagingHosts"),
      ...(LINUX_PROGRAMS[b] ? { programs: LINUX_PROGRAMS[b] } : {}),
      ...(DEFAULT_BROWSERS.has(b) ? { fallback: true } : {}),
    }));
  }
  return [];
}

/** Windows: the registry keys Chrome, Edge, Chromium and Brave read (HKCU), all written whether or not the browser is installed. */
export const WINDOWS_HOSTS: readonly { browser: string; key: string }[] = [
  { browser: "Google Chrome", key: "Software\\Google\\Chrome" },
  { browser: "Microsoft Edge", key: "Software\\Microsoft\\Edge" },
  { browser: "Chromium", key: "Software\\Chromium" },
  { browser: "Brave", key: "Software\\BraveSoftware\\Brave-Browser" },
].map(({ browser, key }) => ({ browser, key: `HKCU\\${key}\\NativeMessagingHosts\\${NATIVE_HOST}` }));
export const WINDOWS_KEYS: readonly string[] = WINDOWS_HOSTS.map((h) => h.key);

/** Is this registry key there? `reg query`. */
const regKeyExists = (key: string): boolean => spawnSync("reg", ["query", key, "/ve"], { stdio: "ignore", windowsHide: true }).status === 0;

/** Windows: Chrome and Edge, when the helper's registry key for them is missing (a `reg add` that failed). */
export function missingWindowsKeys(exists: (key: string) => boolean = regKeyExists): string[] {
  return WINDOWS_HOSTS.filter((h) => (h.browser === "Google Chrome" || h.browser === "Microsoft Edge") && !exists(h.key)).map((h) => h.browser);
}

/** The host script shipped with the package: <package>/native-host/host.mjs, from src or dist alike. */
export function bundledHostScript(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "native-host", "host.mjs");
}

export interface InstallOptions {
  platform?: NodeJS.Platform;
  home?: string;
  env?: Env;
  /** The runtime the launcher starts host.mjs with; default: this process's (node, or bun). */
  execPath?: string;
  /** Extra NativeMessagingHosts folders, written whether or not their browser exists (tests: a profile's own folder). */
  extraDirs?: string[];
  /** Whether a file or folder exists (tests: a browser's program file). Default: existsSync. */
  exists?: (path: string) => boolean;
}

export interface InstallResult {
  /** Where host.mjs and its launcher are. */
  hostDir: string;
  launcher: string;
  /** Manifests written (or registry keys set on Windows). */
  registered: string[];
}

/** The host's manifest for Chrome. */
export function hostManifest(launcher: string): Record<string, unknown> {
  return {
    name: NATIVE_HOST,
    description: "sap-ui-automation helper: pairing and saved SAP passwords for the browser extension",
    path: launcher,
    type: "stdio",
    allowed_origins: EXTENSION_IDS.map((id) => `chrome-extension://${id}/`),
  };
}

/** Characters cmd.exe reads as more than a path, even in quotes: the launcher's own path may have none. */
const CMD_UNSAFE = /["&|<>^%\r\n]/;

/**
 * host.bat: the Node.js that installed it, else whichever is on PATH (an upgrade may have moved the first).
 * In a .bat file `%` starts a variable even in quotes: it is doubled. A Node.js path with a quote or a line
 * break cannot be written: then node from PATH.
 */
export function windowsLauncher(runtime: string, script: string): string {
  const bat = (x: string) => `"${x.replace(/%/g, "%%")}"`;
  const fallback = `node ${bat(script)} %*\r\n`;
  if (/["\r\n]/.test(runtime)) return `@echo off\r\n${fallback}`;
  return `@echo off\r\nif exist ${bat(runtime)} (\r\n  ${bat(runtime)} ${bat(script)} %*\r\n) else (\r\n  ${fallback})\r\n`;
}

/**
 * host.sh: the Node.js (or Bun) that installed it, else node from the usual places (Homebrew, Volta, the
 * newest nvm version): an upgrade removes the first, and Chrome starts the helper with a bare PATH.
 */
export function posixLauncher(runtime: string, script: string): string {
  const q = (x: string) => `'${x.replace(/'/g, "'\\''")}'`;
  return (
    `#!/bin/sh\n# sap-ui-automation helper for the Chrome extension (written by \`sap-ui-automation extension install\`)\n` +
    `if [ -x ${q(runtime)} ]; then exec ${q(runtime)} ${q(script)} "$@"; fi\n` +
    `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:$HOME/.volta/bin"\n` +
    // nvm keeps each version in its own folder: the newest one. One assignment, so a $HOME with spaces stays whole.
    `if ! command -v node >/dev/null 2>&1; then n="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V -r | head -n 1)"; if [ -n "$n" ]; then PATH="$PATH:$n"; fi; fi\n` +
    `exec node ${q(script)} "$@"\n`
  );
}

/** Copies the host next to the pairing file and registers it with every Chromium browser found. */
export function installNativeHost(options: InstallOptions = {}): InstallResult {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const path = platform === "win32" ? win32 : posix;
  const hostDir = path.join(path.dirname(pairingFile(platform, env, home)), "native-host");
  // Chrome starts host.bat through cmd.exe: a folder cmd would read as more than a path cannot hold it.
  if (platform === "win32" && CMD_UNSAFE.test(hostDir)) throw new Error(`The helper cannot be installed in ${hostDir}: cmd.exe cannot run a file whose path has " & | < > ^ or %`);
  mkdirSync(hostDir, { recursive: true, mode: 0o700 });
  const script = path.join(hostDir, "host.mjs");
  copyFileSync(bundledHostScript(), script);
  const runtime = options.execPath ?? process.execPath;
  let launcher: string;
  if (platform === "win32") {
    launcher = path.join(hostDir, "host.bat");
    writeFileSync(launcher, windowsLauncher(runtime, script));
  } else {
    launcher = path.join(hostDir, "host.sh");
    writeFileSync(launcher, posixLauncher(runtime, script));
    chmodSync(launcher, 0o755);
  }
  const manifest = JSON.stringify(hostManifest(launcher), null, 2);
  const registered: string[] = [];
  if (platform === "win32") {
    const file = path.join(hostDir, `${NATIVE_HOST}.json`);
    writeFileSync(file, manifest);
    for (const key of WINDOWS_KEYS) {
      const r = spawnSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", file, "/f"], { stdio: "ignore", windowsHide: true });
      if (r.status === 0) registered.push(key);
    }
  } else {
    const exists = options.exists ?? existsSync;
    const all = hostManifestDirs(platform, home, env);
    const found = all.filter((d) => exists(d.browser));
    // A browser installed but never started has no folder yet: Chromium, Brave and Vivaldi by their program
    // file; Google Chrome and Microsoft Edge are registered for anyway when no browser folder is there.
    const installed = all.filter((d) => !found.includes(d) && d.programs?.some(exists));
    const dirs = [...new Set([...(found.length ? found : all.filter((d) => d.fallback)), ...installed].map((d) => d.dir).concat(options.extraDirs ?? []))];
    for (const dir of dirs) {
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${NATIVE_HOST}.json`);
      writeFileSync(file, manifest);
      registered.push(file);
    }
  }
  return { hostDir, launcher, registered };
}

/** Every place the host was installed: manifests, Windows keys, its folder. */
export interface UninstallResult {
  removed: string[];
  keychainItems: number;
}

/**
 * Removes the helper: its manifests from every browser, its registry keys (Windows), its folder, and the
 * passwords the extension saved through it (keychain items of the service "sap-ui-automation").
 */
export function uninstallNativeHost(options: { platform?: NodeJS.Platform; home?: string; env?: Env; keychain?: boolean } = {}): UninstallResult {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const path = platform === "win32" ? win32 : posix;
  const removed: string[] = [];
  if (platform === "win32") {
    for (const key of WINDOWS_KEYS) if (spawnSync("reg", ["delete", key, "/f"], { stdio: "ignore", windowsHide: true }).status === 0) removed.push(key);
  } else {
    for (const { dir } of hostManifestDirs(platform, home, env)) {
      const file = path.join(dir, `${NATIVE_HOST}.json`);
      if (existsSync(file)) {
        rmSync(file, { force: true });
        removed.push(file);
      }
    }
  }
  const hostDir = path.join(path.dirname(pairingFile(platform, env, home)), "native-host");
  if (existsSync(hostDir)) {
    rmSync(hostDir, { recursive: true, force: true });
    removed.push(hostDir);
  }
  let keychainItems = 0;
  if (options.keychain !== false) {
    if (platform === "darwin") {
      // One item per saved system: delete until there is none left.
      for (let i = 0; i < 500 && spawnSync("/usr/bin/security", ["delete-generic-password", "-s", "sap-ui-automation"], { stdio: "ignore" }).status === 0; i++) keychainItems++;
    } else if (platform === "linux") {
      if (spawnSync("secret-tool", ["clear", "service", "sap-ui-automation"], { stdio: "ignore" }).status === 0) keychainItems = -1;
    } else if (platform === "win32") {
      const dir = win32.join(win32.dirname(pairingFile(platform, env, home)), "secrets");
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
        removed.push(dir);
        keychainItems = -1;
      }
    }
  }
  return { removed, keychainItems };
}

/**
 * How to run the launcher with `args`. A .bat file runs only through cmd.exe,
 * and a profile path with a space ("C:\Users\Jane Doe\...") broke the
 * unquoted command line: `cmd /d /s /c ""<launcher>" "<arg>""` keeps every
 * part whole (with /s, cmd drops the outer quotes and runs the rest as it
 * is). Node must pass that line unchanged (`verbatim`). Elsewhere the
 * launcher runs directly.
 */
export function launcherCommand(launcher: string, args: string[], platform: NodeJS.Platform = process.platform, env: Env = process.env): { cmd: string; args: string[]; verbatim: boolean } {
  if (platform !== "win32") return { cmd: launcher, args, verbatim: false };
  const quoted = [launcher, ...args].map((a) => `"${a.replace(/"/g, '""')}"`).join(" ");
  return { cmd: env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${quoted}"`], verbatim: true };
}

/**
 * Does the installed helper answer? Runs its launcher with a "hello" message, as Chrome would. On Windows,
 * `missing` names Chrome or Edge when the helper's registry key for it is not there.
 */
export function nativeHostAnswers(platform: NodeJS.Platform = process.platform, home: string = homedir(), env: Env = process.env): { ok: boolean; keychain?: string | null; error?: string; missing?: string[] } {
  let launcher: string | undefined;
  for (const { dir } of hostManifestDirs(platform, home, env)) {
    try {
      launcher = (JSON.parse(readFileSync(posix.join(dir, `${NATIVE_HOST}.json`), "utf8")) as { path?: string }).path;
      if (launcher) break;
    } catch {}
  }
  if (platform === "win32") launcher = win32.join(win32.dirname(pairingFile(platform, env, home)), "native-host", "host.bat");
  if (!launcher || !existsSync(launcher)) return { ok: false, error: "not installed" };
  // The launcher's path comes from a manifest or the profile folder: a path cmd would read as more than a path is refused.
  if (!(win32.isAbsolute(launcher) || posix.isAbsolute(launcher)) || CMD_UNSAFE.test(launcher)) return { ok: false, error: `the helper's path cannot be run safely: ${launcher}` };
  const body = Buffer.from(JSON.stringify({ cmd: "hello" }));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  const run = launcherCommand(launcher, ["chrome-extension://doctor/"], platform, env);
  const r = spawnSync(run.cmd, run.args, { input: Buffer.concat([head, body]), timeout: 10_000, windowsHide: true, windowsVerbatimArguments: run.verbatim });
  try {
    const out = r.stdout as Buffer;
    const answer = JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString("utf8")) as { ok?: boolean; keychain?: string | null };
    if (!answer.ok) return { ok: false, error: "it answered with an error" };
    const missing = platform === "win32" ? missingWindowsKeys() : [];
    return { ok: true, keychain: answer.keychain ?? null, ...(missing.length ? { missing } : {}) };
  } catch {
    return { ok: false, error: `it did not answer (${String(r.stderr ?? "").trim().split("\n")[0] || `exit ${r.status}`}): run install again` };
  }
}

/** Is the host registered for at least one browser? The launcher must exist too. On Windows: the host file, and the key of Chrome or Edge. */
export function nativeHostInstalled(platform: NodeJS.Platform = process.platform, home: string = homedir(), env: Env = process.env, keyExists: (key: string) => boolean = regKeyExists): boolean {
  for (const { dir } of hostManifestDirs(platform, home, env)) {
    const file = posix.join(dir, `${NATIVE_HOST}.json`);
    try {
      const m = JSON.parse(readFileSync(file, "utf8")) as { path?: string };
      if (m.path && existsSync(m.path)) return true;
    } catch {}
  }
  if (platform === "win32") return existsSync(win32.join(win32.dirname(pairingFile(platform, env, home)), "native-host", `${NATIVE_HOST}.json`)) && missingWindowsKeys(keyExists).length < 2;
  return false;
}
