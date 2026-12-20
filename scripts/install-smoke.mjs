// Fresh-machine install check, with no SAP system: the steps of docs/getting-started/installation.md,
// run the way a new user runs them. The install-smoke workflow runs it on Linux, macOS and Windows
// (CONTRIBUTING.md, "Run it without an SAP system").
//
//   node scripts/install-smoke.mjs [--spec sap-ui-automation@latest | ./sap-ui-automation-x.y.z.tgz]
//                                  [--runner npx|bunx|pnpm] [--version x.y.z] [--chrome <path>]
//                                  [--steps version,doctor,setup,mcp,browser]
//
// Every step runs in a new temporary home folder (HOME, USERPROFILE, APPDATA, LOCALAPPDATA, XDG_*),
// with its own npm cache, so nothing of this machine's own setup is used.
// 1. version: `<runner> <spec> --version` prints the version.
// 2. doctor:  with no browser (SAP_CHROME_PATH naming no file) it exits 1, names the problem and the
//    step, and ends "Not ready yet"; its exit code is 1 exactly when it shows a ✗ and is not Ready;
//    it names Node.js.
// 3. setup:   `setup --yes` for Claude Code (when the claude command is on PATH), Claude Desktop (macOS,
//    Windows) and Cursor writes an entry that starts the server through npx, the skills, no secret, and
//    a second run changes nothing.
// 4. mcp:     the server over stdio, as a client starts it, with SAP_WRITE=off: initialize names the
//    version, tools/list gives the tools the package's docs/reference/tools.md lists as "always", and
//    sap_sessions with no SAP answers in text that says what to do.
// 5. browser: with --chrome, `browser` opens a local page served here in that browser, headless, and
//    doctor then sees it. On a Linux that blocks Chromium's sandbox the error must say so, and the
//    check runs again with SAP_CHROME_ARGS=--no-sandbox, the step that error gives for a CI machine.
// Uses only Node.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const runner = opt("runner", "npx");
let spec = opt("spec", "sap-ui-automation@latest");
if (/\.tgz$/.test(spec)) spec = resolve(spec);
const wantVersion = opt("version", "");
const chromePath = opt("chrome", "");
const steps = new Set(opt("steps", "version,doctor,setup,mcp,browser").split(","));
const win = process.platform === "win32";
const NAME = "sap-ui-automation";

let failures = 0;
const results = [];
function check(what, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n     ${String(detail).slice(0, 2500).replace(/\n/g, "\n     ")}` : ""}`);
  results.push({ what, ok });
  if (!ok) failures++;
}
const t0 = Date.now();
const since = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;

/** A new home folder, and the environment that points every per-user folder into it. */
const roots = [];
function freshHome() {
  const root = mkdtempSync(join(tmpdir(), "sap-install-smoke-"));
  roots.push(root);
  const home = join(root, "home");
  const env = { ...process.env, HOME: home, USERPROFILE: home, npm_config_cache: join(root, "npm-cache"), npm_config_update_notifier: "false", XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local", "state") };
  if (win) Object.assign(env, { APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local") });
  for (const k of ["SAP_WRITE", "SAP_BROWSER", "SAP_CHROME_PATH", "SAP_CHROME_CDP", "SAP_CHROME_ARGS", "SAP_CHROME_HEADLESS", "SAP_START_URL", "BUN_INSTALL_CACHE_DIR"]) delete env[k];
  for (const d of [home, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_CACHE_HOME, ...(win ? [env.APPDATA, env.LOCALAPPDATA] : [])]) mkdirSync(d, { recursive: true });
  return { root, home, env };
}

/** The command line a user types: npx -y <spec>, bunx <spec>, pnpm dlx <spec>. */
function command(args) {
  // A packed checkout (.tgz) is named with --package, as each runner takes a file; the registry spec as the docs say.
  const tgz = /\.tgz$/.test(spec);
  if (runner === "npx") return [win ? "npx.cmd" : "npx", tgz ? ["-y", `--package=${spec}`, NAME, ...args] : ["-y", spec, ...args]];
  // Windows: bun x, the same command (bunx is its alias), as setup-bun may not add bunx.exe there.
  const [bunx, bunArgs] = win ? ["bun.exe", ["x"]] : ["bunx", []];
  if (runner === "bunx") return [bunx, [...bunArgs, ...(tgz ? ["--package", spec, NAME, ...args] : [spec, ...args])]];
  if (runner === "pnpm") return [win ? "pnpm.cmd" : "pnpm", tgz ? [`--package=${spec}`, "dlx", NAME, ...args] : ["dlx", spec, ...args]];
  throw new Error(`--runner must be npx, bunx or pnpm, not ${runner}`);
}

/** Windows runs .cmd files only through cmd.exe: quote what it would split. */
const q = (s) => (win && /[\s&|<>^"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
/** Runs in the home folder's parent: never in a project (this repository is one) that npx or claude would read. */
function spawnIt(file, args, env, stdio = ["ignore", "pipe", "pipe"]) {
  const cwd = env.HOME ? resolve(env.HOME, "..") : tmpdir();
  return win ? spawn([file, ...args].map(q).join(" "), { env, cwd, stdio, shell: true, windowsHide: true }) : spawn(file, args, { env, cwd, stdio });
}

/** Runs the package with these arguments; resolves with its exit code and output. */
function run(args, env, timeoutMs = 240_000) {
  const [file, rest] = command(args);
  return new Promise((done) => {
    const child = spawnIt(file, rest, env);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      err += `\n[install-smoke: killed after ${timeoutMs / 1000} s]`;
      child.kill();
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out, err, all: `${out}\n${err}`.replace(/^npm (notice|warn).*$/gm, "").trim() });
    });
  });
}

/** Text matched as itself inside a RegExp. */
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** x.y.z compared: is a at least b? */
const atLeast = (a, b) => {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return true;
};

let version = wantVersion;
/** Fixes that the published versions before this one lack: checked only from it on. */
const NEW_IN = "0.8.3";
const hasNew = () => /\.tgz$/.test(spec) || (!!version && atLeast(version, NEW_IN));

async function stepVersion() {
  const { env } = freshHome();
  const t = Date.now();
  const r = await run(["--version"], env);
  const printed = r.out.trim().split(/\r?\n/).at(-1) ?? "";
  check(`--version exits 0 (${((Date.now() - t) / 1000).toFixed(1)} s, with the download)`, r.code === 0, r.all);
  check(`--version prints a version (${printed})`, /^\d+\.\d+\.\d+/.test(printed), r.all);
  if (wantVersion) check(`--version is ${wantVersion}`, printed === wantVersion, printed);
  version ||= printed;
}

async function stepDoctor() {
  const { root, env } = freshHome();
  const missing = join(root, "no-browser", win ? "chrome.exe" : "chrome");
  const r = await run(["doctor"], { ...env, SAP_CHROME_PATH: missing }, 180_000);
  check("doctor with no browser exits 1", r.code === 1, `exit ${r.code}\n${r.all}`);
  check("doctor with no browser names it and the step", r.all.includes("SAP_CHROME_PATH names") && r.all.includes("→"), r.all);
  check('doctor with no browser ends "Not ready yet"', /Not ready yet/.test(r.all), r.all);
  check("doctor's exit code is 1 exactly when it shows a ✗ and is not Ready", (r.code === 1) === (r.all.includes("✗") && !/^Ready\./m.test(r.all)), `exit ${r.code}\n${r.all}`);
  if (process.platform !== "win32") check("doctor says SAP GUI for Windows is not checked here", r.all.includes("SAP GUI for Windows") && r.all.includes("only on Windows"), r.all);
  if (hasNew()) {
    const v = escapeRe(process.versions.node);
    // Under 22 (a clean container with Node 20): ✗ and the step; npm itself only warns (EBADENGINE).
    if (Number(process.versions.node.split(".")[0]) < 22) check("doctor says this Node.js is too old, and what to install", new RegExp(`✗ Node\\.js: v?${v} is too old[^\n]*\n\\s*→ Install Node\\.js 22`).test(r.all), r.all);
    else check("doctor names the Node.js version", new RegExp(`✓ Node\\.js: v?${v}`).test(r.all), r.all);
  }
  check("doctor shows the write mode", /Writes\s*\n\s*• this shell\s+on/.test(r.all), r.all);
}

// freshHome puts APPDATA at home\AppData\Roaming.
const CLAUDE_DESKTOP = (home) =>
  process.platform === "darwin" ? join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json") : win ? join(home, "AppData", "Roaming", "Claude", "claude_desktop_config.json") : undefined;

/** Every file under a folder, with its text (configs and skills are small). */
function snapshot(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.name === "node_modules" || p.includes("npm-cache") || p.includes(`${join(".cache")}`) || p.includes(join("AppData", "Local", "npm-cache"))) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const text = readFileSync(p, "utf8");
        if (text.length < 2_000_000) out.set(p, text);
      }
    }
  };
  walk(dir);
  return out;
}

async function stepSetup() {
  const { home, env } = freshHome();
  const claude = await new Promise((done) => {
    const c = spawnIt(win ? "where" : "which", ["claude"], env);
    c.on("close", (code) => done(code === 0));
    c.on("error", () => done(false));
  });
  const desktop = CLAUDE_DESKTOP(home);
  const agents = ["cursor", ...(claude ? ["claude-code"] : []), ...(desktop ? ["claude-desktop"] : [])];
  console.log(`     agents: ${agents.join(", ")}${claude ? "" : " (no claude command on PATH: Claude Code not checked)"}`);
  const args = ["setup", "--yes", "--agent", agents.join(",")];
  const r1 = await run(args, env);
  check("setup exits 0", r1.code === 0, `exit ${r1.code}\n${r1.all}`);
  const npx = win ? ["cmd", "/c", "npx", "-y", "--prefer-offline", NAME] : ["npx", "-y", "--prefer-offline", NAME];
  const entryOf = (file) => {
    try {
      return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")).mcpServers?.[NAME];
    } catch (e) {
      return { error: e.message };
    }
  };
  for (const [label, file] of [["Cursor", join(home, ".cursor", "mcp.json")], ...(desktop ? [["Claude Desktop", desktop]] : [])]) {
    const entry = entryOf(file);
    const cmd = entry && [entry.command, ...(entry.args ?? [])];
    check(`setup wrote ${label}'s entry with the npx command (${cmd?.join(" ")})`, JSON.stringify(cmd) === JSON.stringify(npx), `${file}: ${JSON.stringify(entry)}`);
  }
  if (claude) {
    const got = await new Promise((done) => {
      const c = spawnIt(win ? "claude.cmd" : "claude", ["mcp", "get", NAME], env);
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.stderr.on("data", (d) => (out += d));
      c.on("close", (code) => done({ code, out }));
    });
    check("Claude Code has the server (claude mcp get)", got.code === 0 && got.out.includes("npx") && got.out.includes("--prefer-offline"), got.out);
  }
  const skills = join(home, ".agents", "skills", NAME, "SKILL.md");
  check("setup installed the skills", existsSync(skills), r1.all);
  const before = snapshot(home);
  const secret = [...before].find(([p, text]) => /\.json$|\.toml$|\.ya?ml$/.test(p) && /"(?:password|passwd|secret|token|api[_-]?key)"\s*:/i.test(text));
  check("the configs setup wrote hold no secret", !secret, secret?.[0]);
  const r2 = await run(args, env);
  check("setup run again exits 0", r2.code === 0, `exit ${r2.code}\n${r2.all}`);
  const after = snapshot(home);
  // Claude Code's own state and logs change whenever setup asks it (claude mcp get), and its health check
  // starts the server, which on Windows starts the DIAG router (daemons/): not files setup writes.
  const claudeOwn = /claude\.json\.backup|[\\/]\.claude[\\/]|claude-cli-nodejs|sap-ui-automation[\\/]daemons[\\/]/;
  const changed = [...after].filter(([p, t]) => before.get(p) !== t && !claudeOwn.test(p)).map(([p]) => p);
  check("setup run again changes no file", changed.length === 0, changed.join("\n"));
}

/** An MCP client over the server's stdio: one JSON-RPC message per line. */
function mcpServer(env) {
  const [file, rest] = command([]);
  const child = spawnIt(file, rest, env, ["pipe", "pipe", "pipe"]);
  let buf = "";
  let stderr = "";
  const waiting = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; ) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("{")) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  child.stderr.on("data", (d) => (stderr += d));
  let id = 0;
  const request = (method, params, timeoutMs = 120_000) =>
    new Promise((done, fail) => {
      const n = ++id;
      const timer = setTimeout(() => fail(new Error(`${method}: no answer in ${timeoutMs / 1000} s. stderr: ${stderr.slice(-1500)}`)), timeoutMs);
      waiting.set(n, (m) => (clearTimeout(timer), done(m)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
    });
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`);
  let closed = false;
  child.on("close", (code) => {
    closed = true;
    // The server ended (npx could not install it, or it crashed): every request still waiting fails now.
    for (const [n, answer] of waiting) answer({ id: n, error: { message: `the server ended (exit ${code}). stderr: ${stderr.slice(-1500)}` } });
    waiting.clear();
  });
  const close = () =>
    new Promise((done) => {
      if (closed) return done();
      child.on("close", done);
      child.stdin.end();
      setTimeout(() => (win ? spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }) : child.kill()), 5000).unref();
    });
  return { request, notify, close, stderr: () => stderr };
}

/** The tools the package's own docs list as "always", read from the copy npx downloaded. */
function documentedTools(cache) {
  const find = (d, depth) => {
    if (depth > 8 || !existsSync(d)) return undefined;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory() && e.name === NAME && existsSync(join(p, "docs", "reference", "tools.md"))) return join(p, "docs", "reference", "tools.md");
      if (e.isDirectory()) {
        const f = find(p, depth + 1);
        if (f) return f;
      }
    }
    return undefined;
  };
  const file = runner === "npx" ? find(join(cache, "_npx"), 0) : undefined;
  if (!file) return undefined;
  const rows = readFileSync(file, "utf8").matchAll(/^\| \[`(sap_\w+)`\]\([^)]*\) \| [^|]+ \| always \|$/gm);
  return [...rows].map((m) => m[1]).sort();
}

async function stepMcp() {
  const { root, env } = freshHome();
  const server = mcpServer({ ...env, SAP_WRITE: "off", SAP_CHROME_PATH: join(root, "no-browser", win ? "chrome.exe" : "chrome") });
  try {
    const t = Date.now();
    const init = await server.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "install-smoke", version: "1" } }, 240_000);
    check(`initialize answers (${((Date.now() - t) / 1000).toFixed(1)} s, with the download)`, !!init.result?.serverInfo, JSON.stringify(init).slice(0, 800) + server.stderr().slice(-800));
    if (!init.result) return;
    if (version) check(`serverInfo.version is ${version}`, init.result?.serverInfo?.version === version, JSON.stringify(init.result?.serverInfo));
    server.notify("notifications/initialized");
    const list = await server.request("tools/list", {});
    const names = (list.result?.tools ?? []).map((t) => t.name).sort();
    const docs = documentedTools(join(root, "npm-cache"));
    if (docs) check(`tools/list matches the docs (${names.join(", ")})`, JSON.stringify(names) === JSON.stringify(docs), `listed ${names.join(", ")}; docs ${docs.join(", ")}`);
    else check(`tools/list has the five tools (${names.join(", ")})`, ["sap_act", "sap_look", "sap_screenshot", "sap_sessions", "sap_use"].every((n) => names.includes(n)), names.join(", "));
    const sessions = await server.request("tools/call", { name: "sap_sessions", arguments: {} }, 120_000);
    const text = (sessions.result?.content ?? []).map((c) => c.text ?? "").join("\n");
    check("sap_sessions with no SAP answers as a tool result, not a protocol error", !!sessions.result && !sessions.error, JSON.stringify(sessions).slice(0, 1500));
    check("its answer says what is wrong and what to do (SAP_CHROME_PATH)", text.includes("SAP_CHROME_PATH"), text);
    const act = await server.request("tools/call", { name: "sap_act", arguments: { do: "key", key: "Control+S" } }, 120_000);
    const actText = (act.result?.content ?? []).map((c) => c.text ?? "").join("\n");
    check("sap_act with no session answers in text, and sends nothing", !!act.result && actText.length > 0 && !act.error, JSON.stringify(act).slice(0, 1500));
  } catch (e) {
    check("the MCP exchange finished", false, `${e.message}\n${server.stderr().slice(-1500)}`);
  } finally {
    await server.close();
  }
}

/** A local page for the browser to open. */
function servePage() {
  const html = "<!doctype html><title>install-smoke page</title><h1>install-smoke</h1><p>No SAP here.</p>";
  return new Promise((done) => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
    });
    server.listen(0, "127.0.0.1", () => done(server));
  });
}

/** Reads the window's DevTools port from its profile folder, lists its pages, then closes the browser. */
async function inspectAndClose(profile) {
  const file = join(profile, "DevToolsActivePort");
  if (!existsSync(file)) return { pages: [], error: `no ${file}` };
  const port = Number(readFileSync(file, "utf8").split(/\r?\n/)[0]);
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const { webSocketDebuggerUrl } = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
  await new Promise((done) => {
    const ws = new WebSocket(webSocketDebuggerUrl);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    ws.onmessage = () => (ws.close(), done());
    ws.onerror = () => done();
    setTimeout(done, 5000);
  });
  return { pages };
}

async function stepBrowser() {
  if (!chromePath) return console.log("     browser: skipped (no --chrome)");
  const page = await servePage();
  const url = `http://127.0.0.1:${page.address().port}/`;
  try {
    const { env } = freshHome();
    const base = { ...env, SAP_CHROME_PATH: chromePath, SAP_CHROME_HEADLESS: "on", SAP_START_URL: url, SAP_WRITE: "off" };
    let r = await run(["browser"], base, 180_000);
    let used = base;
    // Versions before the fix say only "ended at once"; from it on, the reason is quoted.
    if (r.code !== 0 && (hasNew() ? /No usable sandbox/ : /ended at once/).test(r.all) && process.platform === "linux") {
      console.log("     this Linux blocks Chromium's sandbox; the error says:");
      console.log(`     ${r.all.split("\n").join("\n     ")}`);
      if (hasNew()) check("the error names the sandbox and its step", r.all.includes("No usable sandbox") && r.all.includes("SAP_CHROME_ARGS=--no-sandbox"), r.all);
      used = { ...base, SAP_CHROME_ARGS: "--no-sandbox" };
      r = await run(["browser"], used, 180_000);
    }
    // From the fix on, headless on macOS passes the mock keychain itself: only older versions get the retry.
    if (!hasNew() && r.code !== 0 && process.platform === "darwin" && /connectOverCDP: Timeout/.test(r.all)) {
      // Seen on macOS runners: Chrome for Testing, headless, opens its port but never answers CDP. Its first
      // start may wait on the keychain ("Chrome Safe Storage"), which nobody can answer there: try a fresh
      // profile with Chrome's mock keychain, and say which one worked.
      console.log(`     macOS: the window did not answer CDP; the error says:\n     ${r.all.split("\n").join("\n     ")}`);
      const again = freshHome();
      used = { ...again.env, SAP_CHROME_PATH: chromePath, SAP_CHROME_HEADLESS: "on", SAP_START_URL: url, SAP_WRITE: "off", SAP_CHROME_ARGS: "--use-mock-keychain" };
      r = await run(["browser"], used, 180_000);
      console.log(`     with SAP_CHROME_ARGS=--use-mock-keychain: exit ${r.code}`);
    }
    check("browser opens the SAP window with the downloaded browser", r.code === 0 && /Opened the SAP window/.test(r.all), `exit ${r.code}\n${r.all}`);
    const profile = /^Profile: (.+)$/m.exec(r.out)?.[1]?.trim();
    const d = await run(["doctor"], used, 180_000);
    check("doctor then sees the window", /✓ Browser: attached to/.test(d.all) && /1 web page tab/.test(d.all), d.all);
    if (profile) {
      const { pages, error } = await inspectAndClose(profile);
      check("the window shows the local page", pages.some((p) => p.type === "page" && p.url === url && p.title === "install-smoke page"), error ?? JSON.stringify(pages));
    } else check("browser names the profile folder", false, r.out);
  } finally {
    page.close();
  }
}

try {
  console.log(`install-smoke: ${runner} ${spec} on ${process.platform}, Node ${process.versions.node}`);
  if (steps.has("version")) await stepVersion();
  if (failures) throw new Error("the package does not run: the other steps are left out");
  if (steps.has("doctor")) await stepDoctor();
  if (steps.has("setup")) await stepSetup();
  if (steps.has("mcp")) await stepMcp();
  if (steps.has("browser")) await stepBrowser();
} catch (e) {
  check("install-smoke ran to the end", false, e.stack);
} finally {
  for (const r of roots) {
    try {
      rmSync(r, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // Windows: a file the browser still holds; the runner throws the folder away.
    }
  }
}
console.log(`\n${results.length - failures} of ${results.length} checks passed in ${since()}.`);
process.exit(failures ? 1 : 0);
