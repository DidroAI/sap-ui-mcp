// Fresh-machine install check, with no SAP system: the steps of docs/getting-started/installation.md,
// run the way a new user runs them. The install-smoke workflow runs it on Linux, macOS and Windows
// (CONTRIBUTING.md, "Run it without an SAP system").
//
//   node scripts/install-smoke.mjs [--spec sap-ui-automation@latest | ./sap-ui-automation-x.y.z.tgz]
//                                  [--runner npx|bunx|pnpm] [--version x.y.z] [--chrome <path>]
//                                  [--steps version,doctor,setup,mcp,http,browser]
//                                  [--mcpb <file.mcpb>] [--docker <image>] [--plugin <marketplace folder>]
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
// 5. http:    `serve --http`, as a user starts it, with SAP_WRITE=off on a free --port: it prints the URL
//    and a token; a request without the token is refused (401); initialize names the version and
//    tools/list gives the five tools.
// 6. browser: with --chrome, `browser` opens a local page served here in that browser, headless, and
//    doctor then sees it. On a Linux that blocks Chromium's sandbox the error must say so, and the
//    check runs again with SAP_CHROME_ARGS=--no-sandbox, the step that error gives for a CI machine.
// Then, each when its option names it (--steps none: these only, without the package):
// 7. mcpb:    the Claude Desktop bundle, unpacked by the mcpb CLI (MCPB_CLI) and started as its manifest
//    says (node, ${__dirname}, every setting at its default but SAP_WRITE=off): initialize names the
//    bundle's version, tools/list gives the five tools and only tools the manifest lists.
// 8. docker:  the image, as a client starts it (docker run -i --rm --init -e SAP_WRITE=off): initialize
//    names the version, tools/list gives the five tools.
// 9. plugin:  the Claude Code plugin, from the marketplace --plugin names (this repository's root, with
//    .claude-plugin/marketplace.json and the plugin's folder, plugin/): `claude plugin validate` passes on both,
//    .mcp.json starts the server as setup does (npx -y --prefer-offline), and `claude plugin marketplace add` +
//    `claude plugin install` from a git copy served here install the plugin's folder and nothing else: no
//    package.json, so no node_modules, and no note on packages it could not install.
// Uses only Node (and the docker, claude, git and npx commands for 7 to 9).
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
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
const steps = new Set(opt("steps", "version,doctor,setup,mcp,http,browser").split(","));
const mcpbFile = opt("mcpb", "");
const dockerImage = opt("docker", "");
const pluginDir = opt("plugin", "");
/** The mcpb CLI that unpacks the bundle: the workflow pins it to the version scripts/build-mcpb.mjs packs with. */
const MCPB_CLI = process.env.MCPB_CLI || "@anthropic-ai/mcpb@2.1.2";
/** The tools every server lists, whatever its settings. */
const CORE_TOOLS = ["sap_act", "sap_look", "sap_screenshot", "sap_sessions", "sap_use"];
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
  // Claude Code's own settings (CLAUDE_CONFIG_DIR, a session this runs in): its folder is the home's .claude.
  for (const k of Object.keys(env)) if (/^CLAUDE/.test(k)) delete env[k];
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
function spawnIt(file, args, env, stdio = ["ignore", "pipe", "pipe"], detached = false) {
  const cwd = env.HOME ? resolve(env.HOME, "..") : tmpdir();
  return win ? spawn([file, ...args].map(q).join(" "), { env, cwd, stdio, shell: true, windowsHide: true }) : spawn(file, args, { env, cwd, stdio, detached });
}

/** Ends a process and what it started (npx starts the server as a child). */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (win) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill();
    }
  }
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
/** serve --http is in the package from this version on. */
const HTTP_IN = "0.8.4";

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

/** Whether a command is on PATH. */
const onPath = (cmd, env) =>
  new Promise((done) => {
    const c = spawnIt(win ? "where" : "which", [cmd], env);
    c.on("close", (code) => done(code === 0));
    c.on("error", () => done(false));
  });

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
  const claude = await onPath("claude", env);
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

/** An MCP client over the server's stdio: one JSON-RPC message per line. Default: the package, as a client starts it. */
function mcpServer(env, [file, rest] = command([])) {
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

/** initialize, then tools/list: the server names `want` (when given) and lists the five tools. Returns the names listed. */
async function handshake(label, server, want, initTimeoutMs = 120_000) {
  const t = Date.now();
  const init = await server.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "install-smoke", version: "1" } }, initTimeoutMs);
  check(`${label}: initialize answers (${((Date.now() - t) / 1000).toFixed(1)} s)`, !!init.result?.serverInfo, JSON.stringify(init).slice(0, 800) + (server.stderr?.() ?? "").slice(-800));
  if (!init.result) return undefined;
  if (want) check(`${label}: serverInfo.version is ${want}`, init.result.serverInfo?.version === want, JSON.stringify(init.result.serverInfo));
  await server.notify("notifications/initialized");
  const list = await server.request("tools/list", {});
  const names = (list.result?.tools ?? []).map((t) => t.name).sort();
  check(`${label}: tools/list has the five tools (${names.join(", ")})`, CORE_TOOLS.every((n) => names.includes(n)), JSON.stringify(list).slice(0, 800));
  return names;
}

/** A port nothing listens on now, on 127.0.0.1. */
function freePort() {
  return new Promise((done, fail) => {
    const s = createNetServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

/** An MCP client over Streamable HTTP: a JSON-RPC message per POST, answered as JSON or as server-sent events. */
function httpClient(url, token) {
  let session;
  let id = 0;
  const post = async (body, auth = true) => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    if (auth) headers.authorization = `Bearer ${token}`;
    if (session) headers["mcp-session-id"] = session;
    const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
    session = r.headers.get("mcp-session-id") ?? session;
    const text = await r.text();
    const json = /text\/event-stream/.test(r.headers.get("content-type") ?? "")
      ? text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((m) => m.id === body.id)
      : text
        ? JSON.parse(text)
        : undefined;
    return { status: r.status, json, text };
  };
  return {
    post,
    request: async (method, params) => (await post({ jsonrpc: "2.0", id: ++id, method, params })).json ?? { error: { message: `${method}: no answer` } },
    notify: (method) => post({ jsonrpc: "2.0", method }).catch(() => {}),
  };
}

async function stepHttp() {
  if (version && !/\.tgz$/.test(spec) && !atLeast(version, HTTP_IN)) return console.log(`     http: skipped (serve --http is in ${HTTP_IN} and later)`);
  const { root, env } = freshHome();
  const port = await freePort();
  const [file, rest] = command(["serve", "--http", "--port", String(port)]);
  const child = spawnIt(file, rest, { ...env, SAP_WRITE: "off", SAP_CHROME_PATH: join(root, "no-browser", win ? "chrome.exe" : "chrome") }, ["ignore", "pipe", "pipe"], true);
  let said = "";
  child.stdout.on("data", (d) => (said += d));
  child.stderr.on("data", (d) => (said += d));
  let ended = false;
  child.on("close", () => (ended = true));
  try {
    const t = Date.now();
    // The first start downloads the package.
    while (!/Token:\s*\S+/.test(said) && !ended && Date.now() - t < 240_000) await new Promise((r) => setTimeout(r, 250));
    const url = /URL:\s*(\S+)/.exec(said)?.[1];
    const token = /Token:\s*(\S+)/.exec(said)?.[1];
    check(`serve --http prints its URL and a token (${((Date.now() - t) / 1000).toFixed(1)} s, with the download)`, url === `http://127.0.0.1:${port}/mcp` && !!token, said.slice(-1500));
    if (!url || !token) return;
    const client = httpClient(url, token);
    const bare = await client.post({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} }, false);
    check("serve --http refuses a request without the token (401)", bare.status === 401, `${bare.status} ${bare.text.slice(0, 300)}`);
    await handshake("serve --http", client, version);
  } catch (e) {
    check("the HTTP exchange finished", false, `${e.message}\n${said.slice(-1500)}`);
  } finally {
    killTree(child);
  }
}

/** The bundle's folder: the .mcpb unpacked by the mcpb CLI, as Claude Desktop installs it; a folder is taken as it is. */
async function unpackMcpb(file, env) {
  if (statSync(file).isDirectory()) return file;
  const dir = join(resolve(env.HOME, ".."), "mcpb");
  const r = await new Promise((done) => {
    const c = spawnIt(win ? "npx.cmd" : "npx", ["-y", MCPB_CLI, "unpack", resolve(file), dir], env);
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", (code) => done({ code, out }));
  });
  check(`the mcpb CLI unpacks the bundle (${MCPB_CLI})`, r.code === 0 && existsSync(join(dir, "manifest.json")), r.out.slice(-1500));
  return r.code === 0 ? dir : undefined;
}

async function stepMcpb() {
  const { root, env } = freshHome();
  const dir = await unpackMcpb(mcpbFile, env);
  if (!dir) return;
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const cfg = manifest.server.mcp_config;
  // As Claude Desktop fills it in: ${__dirname} is the bundle's folder, each ${user_config.X} the user's value or its default.
  const settings = { SAP_WRITE: "off" };
  const fill = (v) => v.replaceAll("${__dirname}", dir).replace(/\$\{user_config\.([A-Za-z_]+)\}/g, (_, k) => settings[k] ?? String(manifest.user_config?.[k]?.default ?? ""));
  const vars = Object.fromEntries(Object.entries(cfg.env ?? {}).map(([k, v]) => [k, fill(v)]));
  check("the bundle's settings reach the server as set (SAP_WRITE=off)", vars.SAP_WRITE === "off", JSON.stringify(vars));
  const server = mcpServer({ ...env, ...vars, SAP_CHROME_PATH: join(root, "no-browser", win ? "chrome.exe" : "chrome") }, [cfg.command, cfg.args.map(fill)]);
  try {
    const names = await handshake(`.mcpb ${manifest.version}`, server, version || manifest.version);
    if (names) {
      const listed = new Set((manifest.tools ?? []).map((t) => t.name));
      check("the .mcpb lists only tools its manifest names", names.every((n) => listed.has(n)), names.filter((n) => !listed.has(n)).join(", "));
    }
  } catch (e) {
    check("the .mcpb exchange finished", false, `${e.message}\n${server.stderr().slice(-1500)}`);
  } finally {
    await server.close();
  }
}

async function stepDocker() {
  const server = mcpServer(process.env, ["docker", ["run", "-i", "--rm", "--init", "-e", "SAP_WRITE=off", dockerImage]]);
  try {
    await handshake(`docker ${dockerImage}`, server, version, 240_000);
  } catch (e) {
    check("the Docker exchange finished", false, `${e.message}\n${server.stderr().slice(-1500)}`);
  } finally {
    await server.close();
  }
}

/** Runs claude with these arguments; resolves with its exit code and output. */
function claude(args, env, timeoutMs = 120_000) {
  return new Promise((done) => {
    const c = spawnIt(win ? "claude.cmd" : "claude", args, env);
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => {
      out += `\n[install-smoke: killed after ${timeoutMs / 1000} s]`;
      killTree(c);
    }, timeoutMs);
    c.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

/** Runs git; throws with its output when it fails. */
function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.error ?? ""}${r.stdout}${r.stderr}`);
}

/** Serves the bare repositories in a folder over git's smart HTTP (git http-backend), as a git host does. */
function serveGit(dir) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const env = { ...process.env, GIT_PROJECT_ROOT: dir, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: decodeURIComponent(url.pathname), QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers["content-type"] ?? "", REMOTE_ADDR: "127.0.0.1", GIT_PROTOCOL: req.headers["git-protocol"] ?? "" };
    if (req.headers["content-length"]) env.CONTENT_LENGTH = req.headers["content-length"];
    if (req.headers["content-encoding"]) env.HTTP_CONTENT_ENCODING = req.headers["content-encoding"];
    const cgi = spawn("git", ["http-backend"], { env, windowsHide: true });
    req.pipe(cgi.stdin);
    let head = Buffer.alloc(0);
    let body = false;
    cgi.stdout.on("data", (d) => {
      if (body) return res.write(d);
      head = Buffer.concat([head, d]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      let status = 200;
      for (const line of head.subarray(0, end).toString().split("\r\n")) {
        const i = line.indexOf(":");
        const [key, value] = [line.slice(0, i).trim(), line.slice(i + 1).trim()];
        if (key.toLowerCase() === "status") status = Number.parseInt(value, 10);
        else res.setHeader(key, value);
      }
      res.writeHead(status);
      res.write(head.subarray(end + 4));
      body = true;
    });
    cgi.stdout.on("end", () => res.end());
    cgi.on("error", (e) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(e));
    });
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/** Every file under a folder (paths with /), with its text; Claude Code's own markers (.in_use, .orphaned_at) left out. */
function filesOf(dir) {
  const files = {};
  for (const p of readdirSync(dir, { recursive: true }).map(String)) {
    const rel = p.split("\\").join("/");
    if (/^\.(in_use|orphaned_at)(\/|$)/.test(rel) || statSync(join(dir, p)).isDirectory()) continue;
    files[rel] = readFileSync(join(dir, p), "utf8").replace(/\r\n/g, "\n");
  }
  return files;
}

async function stepPlugin() {
  const { root, env } = freshHome();
  if (!(await onPath("claude", env))) return console.log("     plugin: skipped (no claude command on PATH)");
  // --plugin names the marketplace (this repository's root); its entry names the plugin's folder.
  const market = JSON.parse(readFileSync(join(pluginDir, ".claude-plugin", "marketplace.json"), "utf8"));
  const source = market.plugins?.find((p) => p.name === NAME)?.source;
  check("the marketplace lists the plugin in a folder of its own (not the repository root, whose package.json Claude Code would install)", typeof source === "string" && /^\.\/[^./]/.test(source), JSON.stringify(market.plugins));
  if (typeof source !== "string") return;
  const folder = resolve(pluginDir, source);
  for (const [what, dir] of [["the marketplace", pluginDir], ["the plugin's folder", folder]]) {
    const r = await claude(["plugin", "validate", resolve(dir)], env);
    check(`claude plugin validate passes on ${what}`, r.code === 0, r.out.slice(-1500));
  }
  const npx = ["npx", "-y", "--prefer-offline", NAME];
  const entry = JSON.parse(readFileSync(join(folder, ".mcp.json"), "utf8")).mcpServers?.[NAME];
  check("the plugin starts the server as setup does (npx -y --prefer-offline)", JSON.stringify([entry?.command, ...(entry?.args ?? [])]) === JSON.stringify(npx), JSON.stringify(entry));

  // Installed as a user installs it: Claude Code clones the marketplace from git, then copies the plugin's folder and
  // installs the packages of a package.json it finds there. A copy of the marketplace and the plugin's folder, served
  // over HTTP from a local git repository.
  const work = join(root, "marketplace");
  cpSync(join(pluginDir, ".claude-plugin"), join(work, ".claude-plugin"), { recursive: true });
  cpSync(folder, join(work, source), { recursive: true });
  git(["init", "-q"], work);
  git(["add", "-A"], work);
  git(["-c", "user.name=install-smoke", "-c", "user.email=install-smoke@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "plugin"], work);
  const served = join(root, "served");
  mkdirSync(served);
  git(["clone", "-q", "--bare", work, join(served, "marketplace.git")], root);
  const server = await serveGit(served);
  try {
    const url = `http://127.0.0.1:${server.address().port}/marketplace.git`;
    const add = await claude(["plugin", "marketplace", "add", url], env);
    check("claude plugin marketplace add takes the marketplace", add.code === 0, add.out.slice(-1500));
    const id = `${NAME}@${market.name}`;
    const install = await claude(["plugin", "install", id], env);
    check("claude plugin install installs the plugin", install.code === 0, install.out.slice(-1500));
    const list = await claude(["plugin", "list", "--json"], env);
    let it;
    try {
      it = JSON.parse(list.out.slice(list.out.indexOf("["))).find((p) => p.id === id);
    } catch {}
    check("claude plugin list shows it enabled, with no note (none on packages it could not install)", it?.enabled === true && !it.notes?.length, list.out.slice(-1500));
    check("its MCP server is the plugin's: npx -y --prefer-offline", JSON.stringify([it?.mcpServers?.[NAME]?.command, ...(it?.mcpServers?.[NAME]?.args ?? [])]) === JSON.stringify(npx), JSON.stringify(it?.mcpServers));
    if (it?.installPath && existsSync(it.installPath)) {
      const [want, got] = [filesOf(folder), filesOf(it.installPath)];
      const extra = Object.keys(got).filter((f) => !(f in want));
      const missing = Object.keys(want).filter((f) => got[f] !== want[f]);
      check("the installed copy is the plugin's folder, file for file: no package.json, no node_modules, nothing else of the repository", !extra.length && !missing.length, `not in the plugin's folder: ${extra.slice(0, 20).join(", ") || "none"}; missing or changed: ${missing.join(", ") || "none"}`);
    } else check("claude plugin list names the installed copy's folder", false, JSON.stringify(it));
  } finally {
    server.close();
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
  const what = [!steps.has("none") && `${runner} ${spec}`, mcpbFile && `.mcpb ${mcpbFile}`, dockerImage && `docker ${dockerImage}`, pluginDir && `plugin ${pluginDir}`].filter(Boolean);
  console.log(`install-smoke: ${what.join("; ")} on ${process.platform}, Node ${process.versions.node}`);
  if (steps.has("version")) await stepVersion();
  if (failures) throw new Error("the package does not run: the other steps are left out");
  if (steps.has("doctor")) await stepDoctor();
  if (steps.has("setup")) await stepSetup();
  if (steps.has("mcp")) await stepMcp();
  if (steps.has("http")) await stepHttp();
  if (steps.has("browser")) await stepBrowser();
  if (mcpbFile) await stepMcpb();
  if (dockerImage) await stepDocker();
  if (pluginDir) await stepPlugin();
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
