#!/usr/bin/env node
/**
 *   sap-ui-automation            the stdio MCP server (default)
 *   sap-ui-automation serve --http   the MCP server over HTTP on 127.0.0.1, for clients that take a URL (src/mcp/http.ts)
 *   sap-ui-automation setup      sets up the coding agents found here: the MCP server and the skills (src/cli/agents.ts)
 *   sap-ui-automation init       sets a project up: sap.config.ts, an example test, skills, MCP clients
 *   sap-ui-automation install --skills   copies the bundled agent skills into a project (or --global); for Claude Code, the test agents as subagents
 *   sap-ui-automation doctor     checks what the server can reach on this machine
 *   sap-ui-automation sessions   lists the SAP sessions it finds, then exits
 *   sap-ui-automation browser    opens the SAP window (the Chrome the server starts for Web GUI and Fiori)
 *   sap-ui-automation test       runs *.sap.ts tests (src/runner)
 *   sap-ui-automation extension  unpacks and pairs the Chrome extension (src/cli/extension.ts)
 *   sap-ui-automation diag-router  the shared DIAG router: status, start, stop, run (src/cli/diag-router.ts)
 */
import { homedir } from "node:os";
import { disconnectChrome, extensionMode, noBrowser, openSapWindow, wantInspect } from "./surfaces/browser/chrome.js";
import { inspectStatus } from "./surfaces/browser/inspect.js";
import { browserMode, chromeHeadless } from "./surfaces/browser/launch.js";
import { AGENT_COMMANDS, AGENT_HELP, agentCommand, daemonRunning } from "./cli/agent.js";
import { DIAG_ROUTER_HELP, diagRouterCommand } from "./cli/diag-router.js";
import { doctorAndClose, setupSkillDirs } from "./cli/doctor.js";
import { setupRoutes } from "./cli/route.js";
import { EXTENSION_HELP, extensionCommand } from "./cli/extension.js";
import { init } from "./cli/init.js";
import { AGENT_IDS } from "./cli/agents.js";
import { onPath, setupCommand } from "./cli/setup.js";
import { useColor } from "./cli/style.js";
import { installSkills, skillDrift, skillTargetsOf } from "./cli/skills.js";
import { installAgents } from "./cli/subagents.js";
import { policyFromEnv } from "./guard/guard.js";
import { hiddenLines, Registry } from "./session/registry.js";
import { type Args, type Flags, parseFlags } from "./cli/flags.js";
import { checksCommand, exportCommand, importCommand, RECORD_HELP, replayCommand } from "./cli/record.js";
import { TEST_HELP, testCommand } from "./runner/cli.js";
import { serveStdio } from "./mcp/stdio.js";
import { showTraceCommand, TRACE_HELP, traceCommand } from "./trace/cli.js";
import { LEDGER_HELP, ledgerCommand, ledgerFromEnv, stateHome } from "./act/ledger.js";
import { surfacesFromEnv } from "./surfaces/index.js";
import { sessionLine } from "./mcp/texts.js";
import { SERVER_VERSION } from "./core/version.js";

/** Wraps a list for the help text, indented. */
function wrap(text: string, indent: number, width: number): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && indent + line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((l) => " ".repeat(indent) + l).join("\n");
}

const HELP = `sap-ui-automation ${SERVER_VERSION}: an MCP server that sees and drives SAP screens you have open.

Usage:
  sap-ui-automation            start the stdio server (what MCP clients run)
  sap-ui-automation serve [--http [--port <n>]]
                                --http: the server over Streamable HTTP on http://127.0.0.1:39017/mcp, for MCP clients
                                that take a server by URL only (Joule Work Desktop). Every request needs the bearer
                                token it prints; it runs until stopped. Without --http: stdio, as with no command
  sap-ui-automation setup [<agent>...] [--agent <ids>] [--yes] [--dry-run] [--verbose] [--no-skills] [--no-mcp] [--extension] [--read-only]
                                set up the coding agents found on this machine: the MCP server in each one's config,
                                the skills in its skills folder (one copy in ~/.agents/skills, linked), and for Claude
                                Code the test agents as subagents in ~/.claude/agents. In a terminal it asks which
                                agents (the ones found are ticked); --yes, or no terminal: every agent found.
                                --agent claude-code,codex (or '*': every one found) names them. --no-skills /
                                --no-mcp: one part only; --dry-run: say what it would do; --verbose: one line per
                                agent, with its paths. --extension: through the Chrome extension (an entry of ours
                                gets SAP_BROWSER=extension), and installs its helper too. --read-only: entries get
                                SAP_WRITE=off (in a terminal it asks). Agents:
${wrap(AGENT_IDS.join(", "), 32, 118)}
  sap-ui-automation init [--yes] [--force] [--dry-run]
                                set this project up: sap.config.ts, sap-tests/example.sap.ts, agent skills,
                                MCP clients, .gitignore (asks a few questions; --yes takes the defaults)
  sap-ui-automation install --skills [--target claude|codex|cursor|all] [--global] [--dry-run]
                                copy the bundled agent skills to .claude/skills, .agents/skills, .cursor/rules
                                (--global: ~/.claude/skills, ~/.agents/skills); for Claude Code the test agents go
                                to .claude/agents as subagents instead (--global: ~/.claude/agents)
  sap-ui-automation doctor [--extension]
                                check SAP GUI scripting and Chrome access on this machine, then read the SAP screen
                                once: the route is installed, waiting for sign-in, attached or has read a first
                                screen, with the one next step. --extension: the route of setup --extension
  sap-ui-automation sessions   list the SAP sessions found now
${DIAG_ROUTER_HELP}
${EXTENSION_HELP}
  sap-ui-automation browser [--wait]
                                open the SAP window: the Chrome window the server starts for Web GUI and Fiori.
                                Log on to SAP there once; the agent opens it by itself when it needs SAP.
                                --wait: stay until stopped (a container that keeps the SAP window, docs/guides/docker.md)
${RECORD_HELP}
${TRACE_HELP}
${LEDGER_HELP}
${TEST_HELP}
  sap-ui-automation --version | --help

${AGENT_HELP}

Environment:
  SAP_WRITE=on|off              actions that may write to SAP: run (on, the default) or refused (off: read-only)
  SAP_WRITE_SYSTEMS=SBX/100     with writes on, they run only on these systems (and clients); refused on any other
  SAP_ALLOW_SYSTEMS=ABA/800,S4H only these systems (and clients); origin:https://host for a launchpad that names none
  SAP_ALLOW_TCODES / SAP_BLOCK_TCODES   transactions the agent may / may not open or work in
  SAP_ALLOW_ORIGINS=https://myhost:44300  only browser tabs of these origins (comma list)
  SAP_SURFACES=webgui,webdynpro,fiori   which kinds of session to look for (also sapgui)
  SAP_BROWSER=launch|attach|extension   launch (default): the server starts Chrome (else Edge, Chromium or Brave) with a
                                        profile of its own (the SAP window) and works only there. attach: your running
                                        Chrome or Edge that allows remote debugging (chrome://inspect/#remote-debugging,
                                        edge://inspect/#remote-debugging). extension: your everyday Chrome or Edge
                                        through the SAP UI MCP extension (see extension pair).
  SAP_CHROME_PATH=/path/to/chrome       the browser to start (any Chromium-based one), when the server does not find it
  SAP_START_URL=https://myhost/sap/...  the address a new SAP window opens on (after its first use: the last SAP address)
  SAP_CHROME_HEADLESS=on                start the SAP window headless: a machine or container with no screen
  SAP_CHROME_INSPECT=9222               while the server runs, the SAP window's DevTools on this [address:]port, for
                                        chrome://inspect in your own Chrome: how you log on in a headless window
  SAP_CHROME_CDP=http://127.0.0.1:9222  a Chrome DevTools endpoint to attach to; it wins over SAP_BROWSER. A Chrome started
                                        with --remote-debugging-port is used only when named here; Chrome 136+ opens that
                                        port only together with --user-data-dir.
  SAP_VIEW=diff|full                    what an action answers with: only what changed when the screen is the same (default),
                                        or always the whole screen
  SAP_FIORI_WAIT=busy                   faster Fiori waits (busy indicators only, skips UI5 RecordReplay)
  SAP_RECORD_DIR=./sap-tests            where sap_record writes recordings and exports (default: sap-tests in the working directory)
  SAP_DOWNLOAD_DIR=./sap-downloads     Web GUI: where a file SAP exports "to a local file" is copied (default: downloads in SAP_RECORD_DIR when set)
  SAP_RECORD=on                         record every session from its first action, without sap_record start
  SAP_RECORD_TOOLS=on                   list sap_record, sap_replay and sap_history to the agent (off: fewer tokens per call)
  SAP_LEDGER=on|off                     a local log of every action sent to SAP or refused (on, the default); see ledger
  SAP_HTTP_PORT=39017                   serve --http: the port on 127.0.0.1 (--port wins)
  SAP_HTTP_TOKEN=...                    serve --http: the bearer token (default: generated once, kept in the state folder)
  SAP_LEDGER_DIR=/path                  where the ledger goes (default: the user's local state folder)`;

/** serve: stdio, or --http [--port <n>]. Runs until stopped. */
async function serveCommand(args: string[]): Promise<number> {
  let http = false;
  let port: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--http") http = true;
    else if (a === "--port" && args[i + 1] !== undefined) port = args[++i];
    else if (a.startsWith("--port=")) port = a.slice(7);
    else return console.error(`serve: unknown argument "${a}". Usage: sap-ui-automation serve [--http [--port <n>]]`), 2;
  }
  if (port !== undefined && !http) return console.error("serve: --port goes with --http."), 2;
  if (!http) return await serveStdio(), -1;
  try {
    await (await import("./mcp/http.js")).serveHttp(process.env, port);
  } catch (e) {
    return console.error(`serve --http: ${(e as Error).message}`), 1;
  }
  return -1;
}

async function main(argv: string[]): Promise<number> {
  const cmd = argv[0];
  if (cmd === "--version" || cmd === "-v") return console.log(SERVER_VERSION), 0;
  if (cmd === "--help" || cmd === "-h" || cmd === "help") return console.log(HELP), 0;
  if (!cmd) return await serveStdio(), -1;
  if (cmd === "serve") return await serveCommand(argv.slice(1));
  if (cmd === "export") return exportCommand(argv.slice(1));
  if (cmd === "import") return importCommand(argv.slice(1));
  if (cmd === "checks") return checksCommand(argv.slice(1));
  if (cmd === "show-trace") return showTraceCommand(argv.slice(1));
  if (cmd === "trace") return traceCommand(argv.slice(1));
  if (cmd === "library") return (await import("./cli/library.js")).libraryCommand(argv.slice(1));
  if (cmd === "ledger") return ledgerCommand(argv.slice(1));
  if (cmd === "init") return await initCommand(argv.slice(1));
  if (cmd === "install") return installCommand(argv.slice(1));
  if (cmd === "test") return testCommand(argv.slice(1), { state: stateHome() });
  if (cmd === "extension") return extensionCommand(argv.slice(1));
  if (cmd === "diag-router") return diagRouterCommand(argv.slice(1), { env: process.env, out: (l) => console.log(l), err: (l) => console.error(l) });
  const agent = { env: process.env, cwd: process.cwd(), out: (l: string) => console.log(l), err: (l: string) => console.error(l) };
  if (AGENT_COMMANDS.has(cmd)) return agentCommand(argv, agent);
  // With a daemon running, the agent CLI's list: the same numbers, and * on its active session.
  if (cmd === "sessions" && (await daemonRunning(agent))) return agentCommand(argv, agent);
  // Built only for the commands that read SAP: on Windows the DIAG reader starts the shared router.
  // doctor --extension: the route setup --extension chose, whatever this shell's SAP_BROWSER says.
  const env = cmd === "doctor" && argv.includes("--extension") ? { ...process.env, SAP_BROWSER: "extension" } : process.env;
  let built: ReturnType<typeof surfacesFromEnv> | undefined;
  const surfacesOf = () => (built ??= surfacesFromEnv(env));
  if (cmd === "doctor") {
    const surfaces = surfacesOf();
    const attaching = !env.SAP_CHROME_CDP?.trim() && browserMode(env) === "attach";
    if (surfaces.some((s) => s.name !== "sapgui"))
      console.error(
        extensionMode(env) && !noBrowser(env)
          ? "Checking… (waiting up to 35 s for the SAP UI MCP extension in your browser)\n"
          : attaching
            ? "Checking… (if the browser asks whether to allow remote debugging, click Allow)\n"
            : "Checking…\n",
      );
    const skills = skillDrift(setupSkillDirs(env, process.platform, homedir(), (c) => onPath(c, process.platform), process.cwd()));
    const report = await doctorAndClose(surfaces, SERVER_VERSION, disconnectChrome, process.platform, { env, skills });
    console.log(report.text);
    return report.ok ? 0 : 1;
  }
  if (cmd === "setup")
    return setupCommand(argv.slice(1), { out: (l) => console.log(l), tty: !!process.stdin.isTTY && !!process.stdout.isTTY, color: useColor(process.stdout), route: (extension) => setupRoutes(process.env, extension) });
  if (cmd === "browser") {
    // --wait: stay until stopped, relaying SAP_CHROME_INSPECT: the main process of a container that keeps the SAP window.
    const wait = argv.includes("--wait");
    if (wait) wantInspect();
    try {
      const w = await openSapWindow(process.env);
      console.log(w.started ? `Opened the SAP window (${w.browser} ${w.version}).` : `The SAP window is already open (${w.browser} ${w.version}), ${w.tabs.length} tab(s).`);
      const inspect = inspectStatus();
      if (inspect?.listening)
        console.log(`It runs headless: open chrome://inspect in your own Chrome (edge://inspect in Edge), add localhost:${inspect.address.port} (or the host port you published) under Discover network targets, click inspect under the page and log on there.`);
      else if (chromeHeadless(process.env)) console.log("It runs headless: set SAP_CHROME_INSPECT and run browser --wait to log on in it through chrome://inspect (docs/guides/docker.md).");
      else console.log("Open your SAP system there (Web GUI or Fiori launchpad address) and log on. The agent works on the SAP screen in that window.");
      if (inspect?.error) console.error(`SAP_CHROME_INSPECT: ${inspect.error}`);
      console.log(`Profile: ${w.profileDir}`);
      if (wait) {
        console.log("Waiting; Ctrl+C (or docker stop) ends this command and, in a container, the SAP window.");
        await new Promise<void>((resolve) => {
          process.once("SIGINT", resolve);
          process.once("SIGTERM", resolve);
        });
      }
      return 0;
    } finally {
      await disconnectChrome().catch(() => {});
    }
  }
  if (cmd === "sessions") {
    if (argv.length > 1) {
      console.error(`sessions takes no arguments, not "${argv[1]}"; to pick one: sap-ui-automation use <number>.`);
      return 2;
    }
    const policy = policyFromEnv();
    const r = new Registry(surfacesOf(), policy);
    const found = await r.discover();
    const { sessions, errors, allFailed, hint } = found;
    sessions.forEach((s, i) => console.log(sessionLine(s, i, false, policy)));
    for (const l of hiddenLines(found)) console.log(l);
    for (const e of errors) console.error(e);
    if (!sessions.length) console.log(hint ? `No SAP session found. ${hint}` : "No SAP session found.");
    await r.closeAll();
    await disconnectChrome().catch(() => {});
    // Every surface failed: that is a setup problem, not "nothing open".
    return allFailed ? 1 : 0;
  }
  if (cmd === "replay") {
    try {
      const policy = policyFromEnv();
      const ledger = ledgerFromEnv("replay");
      ledger?.runsUnder(policy, SERVER_VERSION);
      return await replayCommand(argv.slice(1), surfacesOf, policy, console.log, ledger, stateHome());
    } finally {
      await disconnectChrome().catch(() => {});
    }
  }
  console.error(`Unknown command "${cmd}".\n\n${HELP}`);
  return 2;
}

/** The options of a command that takes no file; what is wrong with them on stderr, and undefined. */
function optionsOf(args: string[], known: Flags): Args | undefined {
  try {
    const read = parseFlags(args, known);
    if (read.files.length) throw new Error(`Unexpected "${read.files[0]}".\n${known.usage}`);
    return read;
  } catch (e) {
    console.error((e as Error).message);
    return undefined;
  }
}

async function initCommand(args: string[]): Promise<number> {
  if (!optionsOf(args, { switches: ["--yes", "-y", "--force", "--dry-run"], usage: "Usage: sap-ui-automation init [--yes] [--force] [--dry-run]" })) return 2;
  const yes = args.includes("--yes") || args.includes("-y") || !process.stdin.isTTY;
  let ask: ((q: string) => Promise<string>) | undefined;
  let rl: import("node:readline/promises").Interface | undefined;
  if (!yes) {
    const { createInterface } = await import("node:readline/promises");
    rl = createInterface({ input: process.stdin, output: process.stdout });
    ask = (q) => rl!.question(q);
  }
  try {
    const r = await init({ yes, force: args.includes("--force"), dryRun: args.includes("--dry-run"), ask });
    console.log(r.lines.join("\n"));
    return 0;
  } finally {
    rl?.close();
  }
}

function installCommand(args: string[]): number {
  const usage = "Usage: sap-ui-automation install --skills [--target claude|codex|cursor|all] [--global] [--dry-run]";
  if (!args.includes("--skills")) {
    console.error(usage);
    return 2;
  }
  // --target first: its own message lists what it takes.
  const targets = skillTargetsOf(args);
  if ("error" in targets) {
    console.error(targets.error);
    return 2;
  }
  if (!optionsOf(args, { values: ["--target"], switches: ["--skills", "--global", "--dry-run"], usage })) return 2;
  const global = args.includes("--global");
  const dryRun = args.includes("--dry-run");
  // Claude Code: the test agents as subagents, not skills (SAP-45).
  const lines = [...installSkills({ targets, global, dryRun }).lines, ...(targets.includes("claude") ? installAgents({ global, dryRun, overwrite: "ours" }).lines : [])];
  console.log(lines.join("\n"));
  return lines.some((l) => l.startsWith("✗")) ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (e: unknown) => {
    console.error((e as Error).message);
    process.exit(1);
  },
);
