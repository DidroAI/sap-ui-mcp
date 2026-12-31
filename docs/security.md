---
title: "Security and data handling: where SAP screen content goes"
description: "For SAP security, Basis and data protection: what runs where, what leaves the machine, what is written to disk, and what the agent can do under each setting."
---

# Security and data handling

This page is for the people who decide whether an agent may work in SAP:
SAP security, Basis and data protection. It says what runs where, what
leaves the machine, what is written to disk, and what the agent can do
under each setting.

To report a vulnerability, see
[SECURITY.md](https://github.com/DidroAI/sap-ui-mcp/blob/main/SECURITY.md).

## In short

- **It runs locally.** The server is a process on the user's machine,
  started by the user's MCP client over stdio (Claude Code, Codex, Cursor,
  ...) or run locally over Streamable HTTP on `127.0.0.1` with
  `serve --http`. There is no hosted service and no account.
- **No telemetry, no analytics, no update checks.** It sends nothing to
  Didro or to any other third party.
- **It talks only to what the user already uses:** SAP GUI on the same
  machine, Chrome or Edge through its local DevTools endpoint (a window the
  server starts, the user's Chrome or Edge, or the user's browser through
  the extension's local port),
  and, with the network reader only, the SAP system or router SAP GUI is
  already connected to.
- **Screen content goes to the MCP client, and from there to the model
  provider the user chose.** That is the only path off the machine, and
  the user controls it.
- **No credentials.** It never logs on, never stores a password, never
  types into a password field. It works in sessions the user opened. The
  optional Chrome extension is the exception the user chooses: it keeps
  the passwords of the systems registered in it in the system's keychain
  and types them into SAP's logon page itself; the server and the agent
  never see them
  ([extension/PRIVACY.md](https://github.com/DidroAI/sap-ui-mcp/blob/main/extension/PRIVACY.md)).
- **SAP's authorisations are the limit.** Writes are on by default
  (`SAP_WRITE=on`): the agent can change what the SAP user may change, and
  the MCP client's own tool approval is the only question before a write.
  `SAP_WRITE=off` refuses every action that may write. For read-only work
  on production, use an SAP user with display authorisations only.
- **Files are written only to local folders**, named by environment
  variables (with defaults in the working directory): recordings, traces
  and their pages, exports, saved test code, downloads, debug captures,
  the agent CLI's answers and screenshots, and the ledger of actions (in
  the user's local state folder, `SAP_LEDGER=off` to turn it off). Each is in the table under
  [What is stored on disk](#what-is-stored-on-disk).

## What runs where

```
 User's machine                                                                 │  Elsewhere
                                                                                │
 MCP client ──stdio / HTTP (127.0.0.1)──▶ sap-ui-automation ──▶ SAP GUI (script)│─▶ SAP system (as today)
     │                                          │                               │
     │                                          ├──▶ Chrome / Edge (DevTools) ──│─▶ SAP system (as today)
     │                                          │                               │
     │                                          └──▶ DIAG router, 127.0.0.1:3298│─▶ SAP system (Windows, only with SAP_GUI_METHOD=diag)
     │                                                                          │
     └──────────── screen content, screenshots ─────────────────────────────────│─▶ model provider chosen by the user
```

The connection from SAP GUI or the browser to the SAP system is the one the
user already has. The server adds no new path to SAP, except that SAP GUI's traffic passes
through a relay on its way when a connection entry routes through it (the
network reader). The relay, the DIAG router, is a background process of the
user's own that the first server needing it starts; it outlives the servers
so that a logon through it does not drop with a chat. On Windows it listens
on `127.0.0.1:3298` only with `SAP_GUI_METHOD=diag` (it is opt-in); it accepts
connections from this machine only, from any user or program on it, and
relays to the next hop the route request names.
**Not protected against:** on a machine several people log on to,
another user's SAP Logon entry routed to `127.0.0.1:3298` reaches whichever
user's router holds the port, which reads that traffic, logon included.
Give each user their own `SAP_DIAG_PORT` and SAP Logon entry, or use
`SAP_GUI_METHOD=scripting`. Servers read through it over a local
socket in the user's private state folder (on Windows a named pipe of a
random name), with a token in a file only the user can read. That file also
says where the router listens, so no other user can take its place. The router
keeps up to 64 MB of each connection's traffic in memory, logon included,
for a server that attaches later; it writes none of it to disk.

## Data flows

| From | To | What | How | Leaves the machine? |
| --- | --- | --- | --- | --- |
| SAP GUI for Windows | server | the screen's controls, texts and values | SAP GUI scripting, through a Windows PowerShell process the server starts | no |
| Chrome or Edge | server | the content of SAP tabs (Web GUI, Web Dynpro, Fiori) | Chrome DevTools protocol on the local endpoint the browser announces, or the one named in `SAP_CHROME_CDP` | no |
| Chrome extension | server | the DevTools protocol of the tabs of registered systems only (`SAP_BROWSER=extension`) | a WebSocket to the server on `127.0.0.1` (ports 47823 to 47830), after pairing | no |
| the user's Chrome | the SAP window in a container (`SAP_CHROME_INSPECT`) | the user's logon, typed in DevTools, and the picture of the page | the DevTools protocol, through the server's relay, on a port published on `127.0.0.1` | no |
| SAP GUI | DIAG router, then SAP | SAP GUI's DIAG traffic (network reader only) | a SAProuter on `127.0.0.1` that relays to the next hop of the route | only to the SAP system or router, as before |
| DIAG router | server | a copy of that traffic, logon included, for the server to decode | a local socket or named pipe, after the router's token | no |
| server | MCP client | the screen as text, action results, screenshots | stdio, or Streamable HTTP on `127.0.0.1` (`serve --http`, bearer token and `Host` check) | no |
| MCP client | model provider | what the client puts in the model's context | the client's own connection | **yes**, to the provider the user configured |
| server, CLI, SDK | disk | recordings, traces, exports, downloads, CLI answers, debug captures | local files (below) | no |

The server itself calls no model. Replaying a recorded test needs none.

## What is stored on disk

Every file, folder and local endpoint the server, the CLI and the SDK
write, read or open, with what it holds and when code runs from it.
Recordings, trace pages, trace screenshots and exports are never written
through a link: a new file is renamed over the old one, which replaces a
link there instead of following it. An export does not replace a file of
its name unless asked (`"replace": true` in `sap_record`, `--force` on the
command line).

Every export fills in the recorded values as defaults and names the system
and client. Replace them before you share an export as a template.

| Artifact | Where | Can contain | Who reads it | When code runs |
| --- | --- | --- | --- | --- |
| Recording `<slug>.saptest.json` | `SAP_RECORD_DIR` (default `./sap-tests`) for the MCP tools. Any path on the CLI. | Name and description. Who recorded it, and the system and client. The start screen. Variables with the recorded values. For each step: the action with its typed values, the target id and label, a risk label, the screens before and after, the status bar text, checks and capture patterns, and a note. Labels and notes are the author's text. A step's target must name the control its action acts on, or the file is refused. | `sap_replay`, `sap_record` export and code, workflow commit parity, CLI `replay`, `export` and `show-trace`, and people it is shared with. | Never on load. The MCP tools read it only as a regular file, never through a link. Replay drives SAP: first a clean start, then each step. Each step is assessed again on the live screen, and the guard ignores the file's risk label. Patterns are compiled at replay, so a slow pattern stalls the server during that replay. An export turns it into a script or a test: read the export of a recording you were sent before you run it. |
| SAP GUI's raw script `SAPUI<process id>X<8 hex digits>.VBS` | `%APPDATA%\SAP\SAP GUI\Scripts`, written by SAP GUI itself while a person is recorded there (`record start --person`, `sap_record watch`). Deleted when the recording stops or fails, when the server ends, and, after a crash, when the server's PowerShell host next starts. | Everything the person types meanwhile, a password too. | The server's import at stop, once. No answer, log or error repeats its text. | Never. |
| A Fiori person recording's notes | The page's memory, in each UI5 frame of the tab, while a person is recorded there (`record start --person`, `sap_record watch`, the extension's Start). Taken by the server about every 250 ms; stop takes the listeners off, and they take themselves off when the server has not read them for 2 minutes. | The controls clicked, the value of a field when it is left (or, for the field with the focus, when the server acts in the tab or the recording stops), and the keys Enter, Space, Escape, F4 and Ctrl+S. Never a password field's value. | The server's watch, once; then as the recording. | The listeners run in the page on clicks, keys and focus changes. They send nothing. |
| Ledger `<YYYY-MM-DD>.jsonl` | `SAP_LEDGER_DIR`, default the user's local state folder (`ledger --path` prints it). Written by the MCP server, the agent CLI's daemon, `replay` and SDK scripts on the real surfaces. On by default; `SAP_LEDGER=off` writes nothing. | One line per action sent to SAP or refused by the guard, and per OData read of an SDK script or of `replay` on Fiori (`odata GET` and its address, SAP's answer such as `200 OK`): the time, the MCP client's name or `replay`/`sdk`, the session, system, client, SAP user and transaction, the action with its typed values (long texts cut at 300 characters; a value for a secret-named or password field or refused before the field was known, and any text equal to `SAP_PASSWORD`, a secret-named `SAP_VAR_*` or a secret-named replay, workflow or `test` variable, written as `***`, and the values of fields in `SAP_MASK_FIELDS` as `[masked]`; the folder is 0700 and the files 0600), the guard's rating, the driver's note or the refusal, SAP's status bar after it, the `SAP_WRITE` setting it ran under on its system (`off` where `SAP_WRITE_SYSTEMS` leaves the system out) and the package version. | The `ledger` command and people. | Never. Nothing reads it back into SAP. |
| HTTP bearer token `http-token` | The user's local state folder, next to the ledger (folder 0700, file 0600). Created on first `serve --http` when `SAP_HTTP_TOKEN` is unset. | A random 24-byte base64url bearer token required by `Authorization: Bearer <token>` on `http://127.0.0.1:<port>/mcp`. | `serve --http` and the user, who pastes it into the MCP client. | Never. |
| Temp file `.<random>.tmp` | Next to a recording, a trace page, a screenshot or an export that replaces a file, for a moment on each write. | The whole file. | Nothing. It is renamed over the file. | Never. It is always a new file, so nothing is written through a link, and the rename replaces a link at the file's name instead of following it. |
| Trace `<test>.saptest.json` | Runner: `<outputDir>/<test>/` (default `./sap-results`, which `init` git-ignores), kept by default only for a run that failed or stopped PREPARED (`use.trace`: `on-failure`, `always`, `off`). SDK: `connect({ trace })`. `sap_workflow_run`: `SAP_RECORD_DIR/sap-results/`, which it refuses when that is a link. The runner follows a linked `outputDir`, which is your own setting. File modes follow the umask. | Everything a recording holds. Also, for each step: the compact screen after it (visible field values and table rows, with password fields empty or `***`), the SDK code line and a screenshot path. | `show-trace`, the html reporter, `replay` (a trace is also a valid recording), and people. | Never. Replaying it drives SAP through the guard. |
| Step screenshots `<test>.trace/step-N.png` | Next to the trace, in a real folder: a linked `.trace` folder gets none. Only written with `screenshots: true`, which is off by default. | The SAP window after each step, with password fields boxed black. With `SAP_MASK_FIELDS`, none of a screen that shows a listed value. The DIAG fallback copies that area of the screen, so it can catch windows that lie over SAP. | Trace pages and people. | Never. |
| Trace page | `show-trace` writes `<name>.html` next to the JSON, or to `--out`, and replaces any file of that name. It refuses a link there. The html reporter writes `<trace>.saptest.html` next to each trace. | Everything in the trace, with its screenshots inlined. From the html reporter, also the test's error and drift. Only regular PNG, JPEG, GIF or WebP files inside the trace's folder are inlined, never a link. | The person who made it, and anyone they give it to. The guide suggests attaching it to a ticket. | When it is opened: only its own inline script (step keys, diff toggle, Copy prompt), under CSP `default-src 'none'`. No trace text runs. `--open` starts the system's file opener. |
| Test reports | From the runner: `sap-results/index.html`, `junit.xml` and `results.json`. From replay: `replay --junit <file>`. | Test titles and files. Errors and stacks, which can quote SAP text and local paths. Times and trace links. `results.json` adds captured outputs. The replay JUnit file adds the compact screen at a failure. | People and CI servers. | Never. `index.html` has no script and no screenshots. |
| Error context `error-context.md` | Runner: next to the failed test's trace in `<outputDir>/<test>/`, removed when the test runs again. CLI `replay`: `replays/<name>-<hash>.error-context.md` in the user's local state folder (file 0600), removed by a later pass. Never through a link. | The error, the failing step and its SDK line, expected and actual values, the compact screen and status bar at the failure (visible field values, password fields empty), the last SDK lines, file paths and the write setting on the session. | The agent that fixes the test, and people. | Never. |
| Test receipt `tests/<name>-<hash>.json` | The user's local state folder, next to the ledger (folder 0700, files 0600). Written by `test` after a full run (not with `--grep`, `--update-locks`, `test.only` or a part of the projects). | The test file's path and a hash of its source. For the last run and the last pass: when, passed, failed, drift or prepared, `SAP_WRITE`, and how many tests passed. No values, screens or messages. | The `library` command. | Never. |
| Replay result | The `sap_replay` answer, or CLI `--json`. | Step outcomes, variables, the screen at a failure and a proposed repaired recording. Only its receipt is saved. | The agent and CI. | Never. |
| Replay receipt `replays/<name>-<hash>.json` | The user's local state folder, next to the ledger (folder 0700, files 0600). Written by `replay` and `sap_replay` after each full run (not one asked to resume with `from` or to repair, even if it stops before a step), and after a verify run from the PREPARED step. | The recording's path and name, and a hash of its content: a receipt is not shown once the file changes. For the last run and the last pass: when, passed, failed or prepared (with the step), the system and client, the surface, `SAP_WRITE`, and how many steps passed. A Fiori run that stopped prepared also keeps, for each value its steps set, whether SAP had it before the Save, as hashes of the value and of where SAP keeps it. No values, screens or messages. | The `library` command and `replay --verify`. | Never. |
| Library page `library.html` and `library/<name>-<hash>.html` | The user's local state folder, never the recordings folder. Written by `library`. | For each recording and workflow in the folder and its subfolders: its name, description, path, who made it (a person or an agent, no user name), when, system, client, transactions, step count, whether it writes, and its last result with a status badge. A trace page per recording (as `show-trace` writes it). | The person who made it. | When it is opened: only its own inline script (search, status filter, Copy), under CSP `default-src 'none'`. No file text runs. `--open` starts the system's file opener. |
| Cloud ALM export `<slug>.calm.json` | `SAP_RECORD_DIR` from MCP. Next to the file, or `--out`, from the CLI. | A title and steps in words, with labels and control ids. Its Preparation section names the system and client and lists the test data with the recorded values. | A Cloud ALM MCP tool, then Cloud ALM, which the whole project shares. People. | Never. Its evidence flags come from the file's risk labels. |
| Gherkin export `<slug>.feature` | As for Cloud ALM. | Step sentences, labels and an Examples row with the recorded values. | People and Cucumber-style tools. | Only through that tool's step definitions. |
| SAP GUI script export `<slug>.vbs` | As for Cloud ALM. | Recorded values as `Var()` defaults, the system and client in the header, control ids and checks. | `cscript` and SAP GUI script playback. | When it is run, with Windows Script Host rights, outside the guard and outside `SAP_WRITE`. It attaches to the first SAP GUI connection without checking the system. |
| Playwright export `<slug>.spec.ts`, `<slug>.psap.spec.ts` | As for Cloud ALM. | Recorded values as defaults, the system and client in comments, control ids and its own logon helper. | Playwright, run with `SAP_USER` and `SAP_PASSWORD` set. | When it is loaded and run, outside the guard and outside `SAP_WRITE`. |
| SAP test export `<slug>.sap.ts`, and the `sap_record code` answer | `SAP_RECORD_DIR` (the same path as the library workflow of that name), the CLI output path, or the tool answer. | `const vars` with the recorded values. A header with who did the steps (a person or an agent, no user name), the surface, system and client. The description, notes and TODO lines as comments; the TODO lines quote SAP popup titles and status texts. | `sap_library`, `sap_workflow_run`, `sap-ui-automation test` and the agent. | At import and when the test runs. An export does not replace a library workflow of the same name unless `"replace": true` is passed. |
| Workflow `<slug>.sap.ts` | `SAP_RECORD_DIR`, which is also the folder that `init` makes the test folder. | Any TypeScript, with a first-line `// @sap-workflow {…}` header that gives the description, inputs, outputs and checks. | `sap_library` (the list shows the header; inspect sends the full text to the model), `sap_workflow_save`, `sap_workflow_run`, `sap-ui-automation test` and `test --list`, and SDK `runTests()`. | On import only. `sap_workflow_run` imports it after static checks, in a worker thread of the server process, with full Node APIs and only the guard's five settings and `SAP_MASK_FIELDS` in its environment (not the server's). `test` and `test --list` import it with no checks, and so does `runTests()`. Never at save, list, inspect or type check. The checks are best effort, not a sandbox: only the SAP actions the code sends through the SDK go through the guard. |
| Run copy `.sap-code-runs/<slug>-<uuid>.ts` or `.mjs` | `SAP_RECORD_DIR`, mode 0600. | The workflow with its imports pointed at this installation, plus variable overrides. | The workflow worker. | Imported during `sap_workflow_run`, then deleted. It stays on disk if the process dies. |
| Workflow lock | MCP: `.workflows/<name>-<sha256>.sap.lock.json`. CLI and legacy: `<name>.sap.lock.json` next to the test, which is often committed. | For each step: control ids, screens, status messages, typed values, risk and repairs. Also the system, client and surface it was verified on. | The host before a run (target check) and the verifier. | Never runs code. On drift it applies up to 4 stored repair actions that are not in the reviewed source. Each one goes through the guard. |
| Verification receipt `.workflows/<name>-<sha256>.status.json` (legacy `.passed`) | `SAP_RECORD_DIR`. | The latest attempt (time, surface, `SAP_WRITE`, status) and the last pass. | `sap_library`, which shows it as written. Nothing decides on it. | Never. |
| History evidence `.workflows/<name>-<sha256>-<digest>.actions.json` | `SAP_RECORD_DIR/.workflows` (folder 0700, file 0600). Written on `sap_workflow_save` with a source. Server memory also keeps the last 200 actions of each session (`sap_history`). | The reviewed actions with typed values, screens, status texts and errors. | Nothing reads it back. People who have the folder. | Never. |
| Test config `sap.config.ts`, `.js` or `.mjs` | The nearest one at or above the working directory. | Any module code, and `use` options, `write: 'on'` included. | `sap-ui-automation test` and `test --list`. MCP runs do not load it. | Imported on every `test` and `test --list`, even when it is in a parent folder. |
| Type-check input (not a file) | Memory of the type-check worker. | The submitted code. | The TypeScript compiler. It reads only the workflow in memory, this package, the TypeScript lib files and `.d.ts` declarations in its `node_modules`; any other import fails as unresolved. | Never runs workflow code. |
| Workflow worker environment (not a file) | The worker's `process.env`, built from the guard policy and the masked fields alone. | `SAP_WRITE`, `SAP_WRITE_SYSTEMS` (when set), `SAP_ALLOW_LOGOFF`, `SAP_ALLOW_SYSTEMS`, `SAP_ALLOW_TCODES`, `SAP_BLOCK_TCODES` and `SAP_MASK_FIELDS` (not `SAP_PASSWORD`, `SAP_VAR_*` or client tokens). | Any workflow code that gets past the checks. | Not applicable. |
| Downloads | `SAP_DOWNLOAD_DIR` (default `downloads` in `SAP_RECORD_DIR` when set, else `./sap-downloads`). | Files Web GUI exports "to a local file", and browser downloads: whatever SAP exported. | People, and the agent: the action's answer names the file. | Never by the server. |
| DIAG router `127.0.0.1:3298` (`SAP_DIAG_PORT`), not a file | On Windows, only with `SAP_GUI_METHOD=diag`. A background process of the user's own, one per port: the first MCP server, `doctor`, CLI daemon, SDK `connect()` or `test` that needs it starts it (or `diag-router start`), the others attach, and it outlives them all. It exits after `SAP_DIAG_IDLE` minutes with no connection and no reader, or on `diag-router stop`. | The traffic of every SAP GUI connection routed to it. It keeps up to 64 MB of each connection's traffic in memory, logon included, for a server that attaches later, and writes none of it to disk. That traffic becomes sessions and screens for each attached server's agent. | Any local program can connect to it. On Remote Desktop or Citrix hosts, so can any other user. Servers read through its control socket (below), after its token. | On each route request it dials the host and port the request names. Its sessions decide which SAP GUI window the input host acts on. |
| DIAG capture `diag-<epoch ms>-<n>.bin` | The `SAP_DIAG_CAPTURE` folder, only when that variable is set. The DIAG router writes it; a relative path resolves against the working directory of the server that started the router. The folder gets default permissions. The file is mode 0600 on POSIX; on Windows `icacls` limits it to the user. | Every byte in both directions after the route request. That includes the logon with the user and password (compressed, so a text search finds nothing), every screen, table, grid and tree, file uploads and downloads, and other sessions on that connection. It does not hold the route request's hop passwords. On a shared host it can hold other users' traffic. | No shipped code. The dev scripts in `scripts/diag-dev/` read it, and so does anyone who can read the folder. | Never as data. Creating it on Windows runs `icacls`. |
| DIAG dev replay output | Written by `scripts/diag-dev/replay.ts` (not shipped). With no outdir it uses a temp folder (0700); a given outdir gets default permissions. | Full views, and the whole decoded model as JSON, hidden table-cell text included. | A developer. | Never. |
| Logs and doctor output | The MCP server's stderr, the CLI daemon log `<stateDir>/<key>.log` (0600), the DIAG router's log `<stateDir>/diag-<port>.log` (0600), and `doctor`. | Capture warnings and the capture path, `routed to <host>:<port>` lines, and refused routes with SAP host names. The DIAG decoding check names RFC functions and tables, with no field values. | The user, and bug reports. The issue template asks people to replace host and user names. | Never. |
| CLI daemon state `<key>.sock`, `<key>.token` | `SAP_CLI_STATE_DIR`, else a folder of the user under `XDG_RUNTIME_DIR` or the temp folder (0700), or `%LOCALAPPDATA%\sap-ui-automation\daemons` on Windows (a named pipe there). | The daemon's socket and the token a call must send. | The agent CLI and its daemon. | Never. |
| DIAG router state `diag-<port>.sock`, `.token`, `.lock` | The same folder as the CLI daemon's (on Windows a named pipe of a random name). | The router's control socket; the token a reader must send, which also says where the router listens, so no other user can take its place (0600); the start lock (0600) while one starts. | Servers, `doctor`, the CLI daemon and `diag-router`. | Never. |
| Screens in answers | Tool answers and the sessions list. | Screen content, the SAP user, system and client, and (for DIAG) the SAP host and port. The view leaves out hidden fields, but the DIAG in-memory model still holds hidden table-cell text. | The agent and its model provider. | Never. |
| SAP GUI value-list cache (read only) | `%LOCALAPPDATA%\SAP\SAP GUI\Cache\…\DataP_sapvalueset*`. | Dropdown keys and texts. | The input host, for `combo`. The list id must be 32 hex digits. | Never. |
| Agent CLI answers `.sap-gui/screens/<n>-<tag>.txt` or `.png` | `SAP_CLI_DIR` (default `./.sap-gui/screens` in the working directory), mode 0600. The last 200 are kept. With the default, the CLI first writes `.sap-gui/.gitignore` holding `*`, so git leaves the folder out; a folder named in `SAP_CLI_DIR` gets none. | The whole screen of every `look`, `act`, `okcode` and `open`, and every screenshot. | The agent, by reading the files. Anyone with the project folder. | Never. |
| `init` and `setup` | `init`: `sap.config.ts`, `sap-tests/example.sap.ts`, lines in `.gitignore` and the skills, in the working directory. `setup`: the MCP clients' configuration files, each with a `.bak` copy, and the skills in the agents' folders. | Settings, an example test and the skills. No SAP data. | MCP clients, `sap-ui-automation test` and agents. | `sap.config.ts` and the example when `test` runs; the client configuration when the client starts the server. |
| npm package | Run by `npx sap-ui-automation`. Built by the release workflow from a clean tag. | `dist/` (with the PowerShell host scripts and the bundled TypeScript compiler), `plugin/skills/`, `plugin/agents/`, `docs/**/*.md`, `extension/`, `native-host/host.mjs`, README, CHANGELOG and LICENSE. No tests, examples, captures or source maps. | npm, MCP clients and SDK users. | `dist/cli.js` on every start. The `.ps1` scripts on Windows, through an absolute `powershell.exe` path. `host.mjs` when Chrome starts the extension's helper. The compiler when workflows are checked. |
| Claude Desktop bundle `.mcpb` | GitHub release asset. | `dist/`, production `node_modules`, the manifest, README, LICENSE and icon. | Claude Desktop. | When Claude Desktop starts the server. |
| Claude Code plugin | `.claude-plugin/marketplace.json` and the `plugin/` folder in the repository. An install copies only `plugin/`, which has no `package.json`: no packages are installed. | Plugin metadata, the skills and test agents, and an MCP entry `npx -y --prefer-offline sap-ui-automation` with `SAP_WRITE` defaulting to `on`. | Claude Code. | When the plugin starts. It runs the npm version npx keeps in its cache (the latest when first fetched; `npx -y sap-ui-automation` updates it), not the plugin's version. |
| Docker image `ghcr.io/didroai/sap-ui-mcp` | Built by the release workflow from a clean tag, after the npm publish is approved, for `linux/amd64` and `linux/arm64`, with provenance and an SBOM. Or by you, from the `Dockerfile`. | `dist/`, the production `node_modules` of `bun.lock`, the Chromium build of the `playwright-core` version in `bun.lock` with its Debian libraries and fonts, `tini`, README and LICENSE. No tests, docs, examples or captures (`.dockerignore`). Base images pinned by digest. | Docker, and the MCP client that runs it. | `node /app/dist/cli.js` on every start, as user `node` (uid 1000). Chromium, without its own sandbox (Docker's default seccomp profile blocks it), when the agent first needs SAP. |
| SAP window profile in a container, `/home/node/.local/share/sap-ui-automation` | The container's own file system, removed with it (`--rm`), or a named volume mounted there. | Chromium's profile: cookies (the SAP session's, while the window runs), the cache and site storage of the SAP pages, and the last SAP address (`chrome.json`). SAP's standard logon cookies are session cookies, which Chromium drops when it ends. | The container's Chromium, and whoever can read Docker volumes on the machine (root, the `docker` group). | Never. |
| Logon port `SAP_CHROME_INSPECT` (not a file) | Only when it is set. The MCP server, the CLI daemon and `browser --wait` listen there while they run: on `127.0.0.1` unless an address is named, and on another address only in a container with a network namespace of its own (not `--network host`). The Docker guide publishes it as `-p 127.0.0.1:9222:9222`. | The SAP window's DevTools protocol: full control of the window, the SAP logon included. | Anything that reaches the published port on the machine's `127.0.0.1` while the server runs: local programs, and on Docker Desktop other containers too (`host.docker.internal`). Another container on the same Docker network cannot connect to the container's port directly. With `--network host` a non-loopback address is refused. | Whoever connects can run script in the SAP pages, as with any DevTools port. |
| Agent skills `plugin/skills/*/SKILL.md` | The npm package, the plugin and the repository. `setup` copies them into agents' skill folders. | Instructions for the model: running library workflows, recording and replay, CLI use and write-mode rules. | Agent models, on matching tasks. | Never by themselves. They lead the agent to `sap_workflow_run` and to the CLI, which writes answer files. |
| Documentation `docs/**/*.md` | The npm package and the docs site. | Config and code snippets with placeholder hosts and demo system ids. | People, and agents that read `node_modules`. | The `.md` files never. The site config runs only at docs build. |
| Examples and images `examples/`, `assets/` | Repository only. | Synthetic content: a recorded test with navigate steps only, SDK scripts, prompts, client configs, the side-panel image and charts. | People, and the agents they paste prompts into. | SDK scripts run when a person runs them. Prompts shape what an agent does. |
| Test fixtures and fakes `test/fixtures/`, `test/surfaces/sapgui/`, `test/surfaces/diag/decoder/` | Repository only. | Synthetic DIAG traffic, written by the test builders (no captured bytes), synthetic text views laid out as live runs showed them (made-up values), and a made-up SAP GUI world. | `bun test`, and anyone who clones the repository. | During test runs. The COM, PowerShell and `.mjs` fakes run on Windows test runs. `make.py` runs when the fixtures are regenerated. |

`./` is relative to the working directory. The MCP client chooses it when it
starts the server. The `sap_screenshot` tool returns its image to the client;
the agent CLI's `screenshot` saves it in `SAP_CLI_DIR`. Review traces, trace
pages and exports before sharing them. Leave `SAP_DIAG_CAPTURE` unset
outside debugging.

## Masked fields

`SAP_MASK_FIELDS` names fields whose values must not leave the screen:
salaries, bank accounts, personal ids.

```sh
SAP_MASK_FIELDS=PA0008-BETRG,Q0008-BET*,BNKA-IBAN,"Annual Salary"
```

An entry names a field by its DDIC name (`PA0008-BETRG`, or the field
alone, `BETRG`), its screen id or the handle the view shows, its label, or
a table or grid column (title or id). `*` matches any characters. Case
and spaces do not count: the label `Net Value` names the Fiori property
`NetValue` too. A blank next to `*` does count: `Net *` names `Net Price`,
not `Network`. Press F1 on a field, then Technical Information, to read
its DDIC name.

The server still reads the screen as SAP shows it, and the guard judges
that: masking runs on what goes out, after the verdict. With the list and
without it, every action runs or is refused the same. A listed value reads
`[masked]`. Once hidden, a value of 3 characters or more is hidden
wherever it appears again: a window title, the status bar, a note (see the
limits below). A value typed into a listed field is hidden the same way.
Names stay: a field's label, a column title and its tooltip, a button.

A text editor is listed by its id or handle (`cntlREMARK/shell`), by its
container (`REMARK`), or by the label on the line before it. Its text is hidden
whole, on one line or as numbered lines, and each line of it is then hidden
elsewhere like any other value. How many lines it has still shows.

In data (`structuredContent`, reports, OData answers), a number of 3 digits or
more that is a hidden value reads `"[masked]"` too, but not one of the server's
own counts and places: a row, a step, a duration, a port.

`[masked]` is never sent to SAP. A recording and its exports keep a hidden
value as a variable with no value, which a replay asks for
(`--var masked=...`), as for a password: one variable per value, so two
values typed into one field are `${masked}` and `${masked_2}`. A listed field
cleared stays an empty value: there is nothing to hide or ask for. A check of
a listed field by a date's or a time's shape (`^\d{2}\.\d{2}\.\d{4}$`, as
proposed at Stop) holds no value and stays as it is. An action whose value holds
`[masked]` is refused on every surface, by the server, a replay and the SDK,
with a list or without.

| Sink | With `SAP_MASK_FIELDS` |
| --- | --- |
| Tool answers, text and `structuredContent`, and a batch's progress notifications | masked; code (a `sap_library` source, a `sap_record` code draft or export) in its strings, comments, regular expressions and numbers, so it still reads as code |
| Agent CLI: what it prints, `.sap-gui/screens` files | masked |
| Ledger | masked |
| Side panel activity | masked |
| Recordings, traces, trace pages, the library's pages, the `trace` commands | masked, files written before the list too; no step screenshot of a screen with a listed value, and a trace page leaves out one that was not taken with the same list |
| `error-context.md` of a failed test or replay | masked |
| `sap_history` and history evidence (`.actions.json`) | masked |
| Workflow locks | masked |
| Test reports (list output, JUnit, `results.json`, `index.html`), `replay` output and `--junit` | masked |
| Exports (Cloud ALM, Gherkin, VBS, Playwright, SAP test) | masked: the script asks for each hidden value; a row named only by a hidden cell stops with the replay's error |
| Workflow worker | gets `SAP_MASK_FIELDS`, so what it writes is masked |
| `sap_screenshot`, CLI `screenshot`, SDK `screenshot()` | listed fields and their values boxed black, or no picture: see [Screenshots](#screenshots) |
| SDK `odata().get()` answers and errors | masked: a listed property reads `[masked]` (a property counts as a column), and its value is hidden in the other properties |
| `replay` on Fiori, its OData reads before and after a save | a listed field is not read or compared, and its value is in no answer or receipt |
| Downloads, DIAG captures | not masked: SAP's own files and raw traffic |
| Receipts of tests and replays | hold no field values; a recording's name is masked |
| Logs (stderr), doctor output | hold no field values |

**Limits**

- A person recorded in SAP GUI for Windows: the script has no labels, so
  every value typed into a field is kept back, listed or not.
- A person recorded in Fiori: a value typed into a field that no screen read
  around the step shows (a click faster than the read) has no label, so it
  is kept back, listed or not.
- A value shorter than 3 characters is hidden in its own field and column
  only. An error message that quotes it can show it.
- A value is found again as it was shown: `1.234,50` hides neither
  `1234.50` nor `1,234.50`, and `0000004711` does not hide `4711`. A
  number in data is compared as it is written: `5000.00` does not hide `5000`.
- A longer text is found again whole, not in parts. When a listed field
  holds a name, street and city in one text, the name alone in a field that
  is not listed can still show: list that field too. A text of several lines
  is found again by each line too, where the view reads or the agent types
  them as lines: SAP GUI, DIAG and Fiori views show such a text on one line.
- A currency or a unit is hidden in a listed field only: of
  `71.00 United States Dollar (USD)`, the amount is hidden wherever it
  appears again, `USD` and its name are not. So a listed value that is
  itself such a code (a user `TOP`, a supplier `BOX`) shows elsewhere, also
  when it is the key in `Miller (BOX)`.
- A value of one word without a digit (`Miller`) is not hidden inside a
  name: a label, a button, a tab, a column title, a Fiori id.
- A number stays where it names a place, so the agent can still act there:
  a SAP GUI or Web GUI id, a screen or row number, a tree node's key
  (unless it is the hidden value of that node).
- `sap_sessions` shows each session's window title. A value in the title of
  a session whose screen was not read yet is not known, and shows.
- A classic list (`WRITE` output) has no columns the server can match: it
  hides only values already seen in a listed field.
- Checkboxes and radio buttons show their state.
- A value help shows its own list: list its column titles too.
- A Fiori binding path (`{ctx:...}`) is no name to list; secrets by name are
  not covered.
- SDK code that reads a field gets its value (the script is the user's own);
  what the runner writes from it is masked, and so is the value a failed
  check of a listed field expected. An OData read does not get it: a listed
  property reads `[masked]`. In the ledger, a value in an OData address is
  hidden where the address names its property (`Salary gt 5000`,
  `Employee(PersonnelNumber='1001')`, `?Salary=5000`), in every key when one
  of the service's key properties is listed (`Employee('1001')`), and once
  the value was seen. A `$apply` or `$compute` that names a listed property
  is refused: it could give the value under another name.
- A listed value that equals other text on the screen hides that text too,
  and a row whose cells cannot be told apart is hidden whole.
- In code, a value is not hidden in a name (`const order4711`), nor a
  one-word value without a digit beside `_` or `$` (`test` in
  `calm_create_test_case`). An export hides no one-word value without a
  digit (it can be a word of the code: `test`) and no number (a timeout):
  every value of the recording is a variable there.

### Screenshots

Password fields are boxed black in every screenshot, with a list or
without. With `SAP_MASK_FIELDS`, so are:

- each listed field, and each listed column down to the end of its table. In
  SAP GUI for Windows a grid or tree with a listed column is boxed whole,
  and so is a Fiori chart whose data has a listed property;
- each other text that holds a listed value: a page or window title, the
  same value in a field that is not listed, a status bar;
- in SAP GUI for Windows, what the screen read does not give: HTML viewers,
  charts, pictures, a control that could not be read, and a tree scrolled
  past the nodes that were read.

A password field that the page shows as text (a "show password" button) is
known by its `autocomplete`, its name or its id. One that says none of these
is not boxed.

The boxes come from where the page's elements or SAP GUI's controls are.
An SAP GUI field scrolled out of the window's user area is not drawn and
gets no box, if the area scrolls and its place fits the window's menu bar,
toolbars and status bar; otherwise each field is boxed where SAP GUI says.
With a list, the screen is read before and after the picture (in SAP GUI for
Windows: its fields, grid rows and tree nodes): when it changed meanwhile, as
when you scroll a grid, the picture is taken once more. In SAP GUI for
Windows, when the screen has a field to box, a second picture is taken right
after the first, and where SAP GUI says the fields are must be the same for
both: a field you move meanwhile (you scroll the screen, drag a splitter,
resize the window) is not left outside its box.
There is no screenshot, and the answer says why, when a list is set and

- the session is read by the DIAG method, which knows no positions;
- the page draws in a canvas, has a chart whose data could not be read, or
  shows an embedded document (a PDF in a frame, an `<embed>` or an
  `<object>`, as an output preview or an attachment shows it), so a field
  cannot be found.

There is none either, with a list or without, when

- the page or a frame in view cannot be read, or does not answer in 8
  seconds;
- a field to box is on a page zoomed with two fingers, or in a frame that
  CSS scales or turns (the browser's own zoom, Ctrl and +, is fine);
- the screen changed under the picture twice;
- the picture is of a kind that cannot be boxed;
- in SAP GUI for Windows, a field to box is outside the picture SAP GUI
  took.

The first five limits above hold for pictures too: outside its own field
a value under 3 characters, or written another way, can still show. So can
a value inside an image of a web page. The answer says so in one line.

Masking keeps values from the model and from files; the SAP user's
authorisations still decide who can display them.

## What the agent can do

The agent acts as the SAP user whose session it works in. SAP's
authorisations are the real limit. On top of them, the server classifies
every action before it runs as **read** (value help, expanding a tree,
scrolling), **navigate** (typing, Enter, tabs, Back, Execute F8) or
**commit** (anything that may save, and anything not known to be safe).

| `SAP_WRITE` | Read and navigate | Commit (Save, Post, Delete, Release, Yes on a save popup, unknown buttons) |
| --- | --- | --- |
| `on` (default) | allowed | allowed, after the MCP client's own tool approval where it asks |
| `on` with `SAP_WRITE_SYSTEMS` | allowed | allowed on the listed systems only; refused on every other system and on one the server cannot read |
| `off` (read-only) | allowed | refused |

Under every setting:

- the system and client must be in `SAP_ALLOW_SYSTEMS`, when set (a cloud
  launchpad that names no system: its exact origin, `origin:https://host`);
- the transaction must pass `SAP_ALLOW_TCODES` and `SAP_BLOCK_TCODES`;
- browser tabs must be of an origin in `SAP_ALLOW_ORIGINS`, when set;
- the command field is used only through the `okcode` action;
- logging off is refused unless `SAP_ALLOW_LOGOFF=on`;
- password fields and logon screens are refused;
- in the ABAP Debugger (SAP GUI scripting, new or classic) the agent only
  steps (F5 to F8), continues and reads: changing a value, jumps,
  breakpoints and scripts are refused, and a stop the agent did not cause is
  judged a write (so is its own stop once it moved without the agent or went
  unseen for 60 seconds).
  A debugger that is not exclusive (the classic one, or one without
  "(Exclusive)" in its title) releases the program's work process at each
  step, which commits its database work implicitly: with `SAP_WRITE=off`
  the agent only reads such a debugger, and the user steps it. On the DIAG
  method, and in Web GUI, the agent only reads the debugger; the user steps
  it.

With `SAP_WRITE=off` the agent can still **read** everything the SAP user
can display, and can start reports with Execute (F8). Some reports update
the database when executed: block them with `SAP_BLOCK_TCODES`. Execute
where it runs code named on the screen (SE38, SA38, the SE37, SE24 and SE80
test screens, SAT) is left to the user. F8 and F2
count as Execute and Choose only where their button says so; F8 with no
button only on a selection screen. Anywhere else the words decide.
F2 with no words, and a double-click (SAP receives it as F2), still
count as Choose: a program could bind another function to F2 without
showing it. This is an accepted residual risk. DIAG reads the name SAP
gives the key and judges it by that name; SAP GUI and Web GUI see only a
button or menu entry.

With `SAP_CODE_TOOLS=on` (off by default) the agent can also **save and
run test code** on the user's machine: `sap_workflow_save` writes a `*.sap.ts`
file to `SAP_RECORD_DIR`, and `sap_workflow_run` runs it with the user's
rights. The code is checked before it is saved and before it runs
(imports, forbidden words such as `process` and `fetch`, no write the
recording of the same name does not have). These checks are best effort,
not a sandbox: the code runs in a worker thread of the server's process,
with Node's APIs, and only the SAP
actions it sends through the SDK go through the guard, under the server's
`SAP_WRITE` and transaction lists. Text on an SAP screen can try to steer
what the agent writes.
Turn it on only where you would let the agent's author run scripts on that
machine. See [Reusable workflows](guides/workflows.md).

With `on`, the server adds no question of its own: the MCP client's
approval of each `sap_act` call is the only one, and it covers every call,
not only the ones that write. A client set to approve everything (Codex
Full Access, an allow rule in Claude Code) asks nothing
([Approval in the client](concepts/safety.md#approval-in-the-client)).
`off` is a safety net for agent mistakes, not a security boundary: the SAP
user's authorisations and the system the agent works in are.

**The agent CLI and a shell.** The agent CLI follows the same
`SAP_WRITE`: with `on` it writes, and your approval of each command is the
only question before a write. The settings are environment variables. An
agent that can run shell commands (Bash in Claude Code, Codex, Cursor) can
put `SAP_WRITE=on`, or an empty `SAP_WRITE_SYSTEMS=`, in front of a command
and undo your `off` or your list.
The CLI cannot tell who set it. The bundled skills tell the agent never to
set `SAP_*` itself, but only your approval of each command actually stops
it: do not auto-approve `sap-ui-automation` commands, or shell commands in general,
when the agent works on a system where writes matter. The same applies to
an agent that can edit its MCP client's configuration.

**Network reader writes ran on test systems only:** 26 ECC and 12
S/4HANA business processes with writes allowed, on one test system each
(25 and 26 November 2026), none on a production system
([Network reader](guides/network-reader.md#limits)).

More in the [safety model](concepts/safety.md) and the
[configuration reference](reference/configuration.md).

## Recommended settings for production systems

Start with a test or sandbox system. For a production system:

- **A dedicated SAP user with display authorisations only.** The server
  cannot exceed what the user may do; this is the control that holds when
  everything else fails.
- **`SAP_WRITE=off`** (read-only; the default is `on`), as a safety net
  for agent mistakes on top of the display-only user. Leave writes on only
  on systems where a wrong save can be reversed. When one agent works in a
  sandbox and in production, `SAP_WRITE_SYSTEMS=SBX/100` lets it write in
  the sandbox only.
- **`SAP_ALLOW_SYSTEMS=PRD/100`**: name the systems and clients the agent
  may see. Sessions on others are hidden.
- **`SAP_ALLOW_TCODES`** with the transactions the task needs, or at least
  **`SAP_BLOCK_TCODES`** with the ones it must never open: `SE38`, `SA38`,
  `SE16N`, `SM30`, `SE37`, `SM59`, `SU01`, `PFCG`, and your own reports that
  update data on F8.
- **`SAP_ALLOW_ORIGINS`** with the SAP hosts, for Web GUI and Fiori.
- **A separate Chrome profile** for SAP work, so that remote debugging
  does not expose other tabs.
- **A model provider with zero data retention**, or a self-hosted model,
  under a data processing agreement that covers SAP data. Screen content
  reaches the provider; this is where personal data in SAP leaves the
  machine.
- **`SAP_MASK_FIELDS`** with the fields the model must not read (salary,
  bank details): see [Masked fields](#masked-fields).
- **No other MCP servers that can send data out** (web, email, chat) in
  the same client session, if the data must not leave through them.
- **Leave `SAP_DIAG_CAPTURE` unset**, and keep
  `SAP_RECORD` off unless a test is being recorded.
- **Leave `SAP_CODE_TOOLS` off**: it lets the agent run code on the machine.
- **Pin the package version** in the client configuration
  (`sap-ui-automation@0.9.3`), so that the code that runs is the code you
  reviewed.

Example, for a read-only investigation:

```sh
SAP_WRITE=off
SAP_ALLOW_SYSTEMS=PRD/100
SAP_ALLOW_TCODES=VA03,MM03,ME23N,FB03,XD03
SAP_ALLOW_ORIGINS=https://sap.example.com
```

## Threat model, in summary

**Assets:** SAP data on screen; the user's SAP session and authorisations;
recordings, downloads and captures on disk.

**Actors:** the model or agent, mistaken or prompt-injected through text on
an SAP screen; other programs on the same machine, which can reach the
browser's DevTools endpoint, the logon port of `SAP_CHROME_INSPECT` and the
network reader's local port; anyone who gets a recording or a capture.

**Mitigations:** every action rated before it runs, failing closed, and
writes refused with `SAP_WRITE=off`; the client's own approval of each
`sap_act` call; allow lists of
systems, transactions and browser origins on every call; the command field
only through `okcode`; no logon, no passwords; a write runs only on the screen the
agent was last shown; the network reader bound to `127.0.0.1`; `serve --http`
bound to `127.0.0.1` with `Host` validation and a constant-time bearer token
(`http-token` mode 0600); the logon
port of `SAP_CHROME_INSPECT` on `127.0.0.1` outside a container and with
`--network host`, and inside a container with a network of its own closed to
direct connections from the same Docker network; DIAG
captures readable by their owner only; recordings confined to one folder;
recordings, trace pages and exports never written through a link.

**Not protected against:** an agent that passes what it read to another
tool it has; an agent with a shell that sets `SAP_WRITE=on` for the agent
CLI itself, where you approve commands without reading them; a custom
button whose text looks safe but writes; reports that
write on F8; other local programs using the DevTools endpoint; anything the
SAP user's authorisations allow once writes are on. The guard is a safety
net for an agent that makes mistakes, not a security boundary.

The full threat model is in
[SECURITY.md](https://github.com/DidroAI/sap-ui-mcp/blob/main/SECURITY.md).
