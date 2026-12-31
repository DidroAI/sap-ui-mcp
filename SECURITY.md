# Security

## Report a vulnerability

Please do not open a public issue. Report it privately through GitHub:
[Security → Report a vulnerability](https://github.com/DidroAI/sap-ui-mcp/security/advisories/new).

Without a GitHub account, email pierre@didro.ai.

Say what you did, what happened, and which version, surface (SAP GUI for
Windows, the `diag` method, Web GUI, Web Dynpro, Fiori) and MCP client you used. Leave
real SAP data out: made-up values reproduce most problems.

We aim to answer within a week, and to fix a confirmed issue in the latest
version. We will agree a disclosure date with you, and credit you in the
advisory unless you ask us not to.

## Supported versions

| Version | Supported |
| --- | --- |
| latest 0.x release | yes |
| older releases | no: please update first |

Before 1.0, only the latest published version gets fixes.

## What we want to hear about

- an action that writes to SAP while `SAP_WRITE=off`, or on a system
  `SAP_WRITE_SYSTEMS` leaves out;
- a way round `SAP_ALLOW_SYSTEMS`, `SAP_ALLOW_TCODES`, `SAP_BLOCK_TCODES`,
  `SAP_ALLOW_ORIGINS` or `SAP_ALLOW_LOGOFF`;
- typing into a password field, acting on a logon screen, or a password
  reaching the agent, a log or a recording;
- the server reading browser tabs that are not SAP tabs;
- the local SAProuter of the `diag` method reachable from another machine;
- with the Chrome extension: a tab of a system you did not register shared
  with the server, the extension's local port answering a web page or an
  unpaired client, or a saved SAP password reaching the server, the agent
  or a log;
- a recording, a trace or a tool argument that makes the server read or
  write a file outside its directory, or through a link;
- any network connection the server makes that this page does not list.

## Data handling

The server runs on your machine, as a process your MCP client starts. It
has no server side, and no account.

- **No telemetry, no analytics, no update checks.** The server opens no
  connection other than the ones listed next.
- **Network connections.** The server connects only to:
  - your SAP front end on this machine: SAP GUI for Windows through SAP GUI
    scripting (a Windows PowerShell process it starts), or Chrome or Edge
    through the DevTools protocol on `127.0.0.1` (the Chrome window it
    starts itself in the default `SAP_BROWSER=launch`, your Chrome's
    endpoint from its `DevToolsActivePort` file with `attach`, or the one
    you name in `SAP_CHROME_CDP`);
  - with `SAP_BROWSER=extension` only: it listens on `127.0.0.1` (the
    first free port of 47823–47830, or `SAP_EXTENSION_PORT`) for the UI
    Automation for SAP extension, which must prove the pairing code before
    it is used;
  - on Windows, only with `SAP_GUI_METHOD=diag` (also for `doctor`, the
    CLI daemon and SDK runs): it listens on `127.0.0.1` (port 3298, or
    `SAP_DIAG_PORT`) and relays SAP GUI's traffic to the next hop the route
    request names, which your SAP Logon entry sets to your SAP system or
    router; any program on this machine can name another;
  - with `SAP_CHROME_INSPECT` only: it listens on that port and relays each
    connection to the SAP window's DevTools port, so that you can log on in
    a headless window through `chrome://inspect`. It listens on `127.0.0.1`
    unless an address is named, and on another address only in a container
    with a network namespace of its own (never with `--network host`). There
    it refuses peers on the container's own networks other than the
    gateway; whatever reaches the port published on the host's `127.0.0.1`
    gets in;
  - with `serve --http` only: it listens on `127.0.0.1` (port 39017, or
    `--port` / `SAP_HTTP_PORT`) and serves `/mcp` over Streamable HTTP.
    Every request must send a local `Host` header (blocking DNS rebinding)
    and a bearer token compared in constant time (`Authorization: Bearer
    <token>`, read from `SAP_HTTP_TOKEN` or generated once in `http-token`
    in the user's state folder, mode 0600);
  - with `SAP_CHROME_CDP` naming a host (`host.docker.internal`): it looks
    the name up, and connects to the address.
  It sends nothing to Didro or to any other third party.
- **The only path off your machine is the one you chose.** The server
  answers the MCP client that started it, over stdio (or over Streamable
  HTTP on `127.0.0.1` with `serve --http`). The client sends
  what the server answers (screen content, screenshots) to the model
  provider you configured in it. Choose that provider, and its data
  retention, as you would for any tool that sees your SAP data.
- **The server calls no model.** Replay and the repair of a replay step
  run without one.
- **No credentials.** The server never logs on, never stores a password,
  never types into a password field, and acts on no logon screen. It works
  in sessions you have already opened. With the optional Chrome extension,
  the extension logs on to the systems you registered in it, keeps their
  passwords in your system's keychain through its helper, and types them
  into SAP's logon page itself; the server only learns whether the logon
  worked ([extension/PRIVACY.md](extension/PRIVACY.md)). The exported Playwright spec is the
  one exception, and it is not the server: it is a file you run yourself,
  and it reads `SAP_USER` and `SAP_PASSWORD` from your environment.
- **On disk.** The server, the CLI and the SDK write files only where
  [Files and artifacts](#files-and-artifacts) says. `./` is the working
  directory, which your MCP client chooses for the server. DIAG captures
  are created readable by their owner only (mode 0600, where the file
  system honours it). Recordings, traces and downloads get your default
  file permissions.
- **Screenshots** from `sap_screenshot` go to the MCP client; the server
  does not save them. The agent CLI's `screenshot` saves one in
  `SAP_CLI_DIR`, and the SDK saves them in a trace when asked.

## Files and artifacts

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

## Threat model

### What we protect

- **SAP data on screen**: everything your SAP user can display.
- **Your SAP session and authorisations**: the agent acts as you, in the
  sessions you have open.
- **Files on disk**: recordings, downloads and captures, which hold
  business data and, for DIAG captures, the logon.

### Who might misuse it

- **The model or agent**, by mistake, or because text on an SAP screen (a
  long text, a note on an order) holds instructions aimed at it: prompt
  injection through screen content.
- **Other programs on the same machine**, which can reach the browser's
  DevTools endpoint, the logon port of `SAP_CHROME_INSPECT`, and, with
  `SAP_GUI_METHOD=diag` on Windows, the local SAProuter port.
- **People who get a recording, a download or a capture.**

### Mitigations

- **Writes can be turned off.** Each surface classifies an action as
  read, navigate or commit before it runs, and fails closed: anything not
  known to be safe is a commit. Commits run (`SAP_WRITE=on`, the default)
  or are refused (`off`: read-only). Under `on`, `sap_act` is marked
  destructive, so clients that ask before each destructive call (Codex)
  ask before each one.
- **Where:** allow lists of systems and clients (`SAP_ALLOW_SYSTEMS`), of
  browser origins (`SAP_ALLOW_ORIGINS`), and allow and block lists of
  transactions (`SAP_ALLOW_TCODES`, `SAP_BLOCK_TCODES`), checked on every
  call, also against a Web GUI or Web Dynpro app inside a Fiori launchpad. A session that
  moves to another system is refused from then on.
- **The command field** takes commands only through the `okcode` action, so
  a command cannot go round the transaction lists.
- **Logging off** (`/nex`, `/nend`, `/i`, Log Off) is refused unless
  `SAP_ALLOW_LOGOFF=on`, also with `SAP_WRITE=on`.
- **Logons:** password fields cannot be typed into, and nothing runs on a
  logon screen.
- **Chrome:** the server attaches only to a Chrome that announces remote
  debugging in its own profile, or to the endpoint you name. It does not
  try port 9222 on its own. It lists only http and https tabs it recognises
  as SAP, and only `SAP_ALLOW_ORIGINS` when set.
- **The DIAG router** listens on `127.0.0.1` only, which every user of the
  machine can reach (see the non-goals).
- **`serve --http`** binds `127.0.0.1` only, validates the `Host` header
  against DNS rebinding, and requires a bearer token (`Authorization:
  Bearer <token>`, compared in constant time; `<state>/http-token` is
  created mode 0600).
- **The Docker image** runs as a non-root user. Its logon port
  (`SAP_CHROME_INSPECT`) listens beyond `127.0.0.1` only in a container with
  a network namespace of its own (not `--network host`), and is published on
  the host's `127.0.0.1` in every example. A container on the same Docker
  network cannot connect to it directly; anything that reaches the host's
  `127.0.0.1:9222` can, on Docker Desktop other containers included.
  `SAP_WRITE` is not set in the image: it behaves as on any machine.
- **Recordings** are read and written in one directory; tools take a name,
  never a path. Recordings, trace pages, trace screenshots and exports are
  never written through a link, and a recording is read only from a
  regular file.

### Not protected against (non-goals)

The guard is a safety net for an agent that makes mistakes. It is not a
security boundary against a determined attacker, and it does not replace
SAP's own authorisations.

- **Your SAP authorisations are the real limit.** The agent can do
  everything your user can do once writes are on, and can read everything
  your user can read, with writes off too. Use a test system and a user
  with only the authorisations you want the agent to have.
- **The classification is a heuristic.** It knows buttons, keys, function
  codes and words in a few logon languages. A custom button whose text is
  on the safe list can still write. **Execute (F8)** counts as navigate,
  and a report started with it can update the database. Put such programs
  in `SAP_BLOCK_TCODES`.
- **The server asks nothing before a write.** With `SAP_WRITE=on`, the
  default, the only check left is your client's own approval of each
  `sap_act` call, which you configure in the client. A client that
  approves everything (Codex Full Access) asks nothing, and the agent CLI
  asks nothing itself. `off` is a safety net for agent mistakes: for
  read-only work on production, use an SAP user with display
  authorisations only.
- **An agent with a shell can widen its own settings.** The settings are
  environment variables: an agent that runs shell commands can start the
  agent CLI with `SAP_WRITE=on`, or an empty `SAP_WRITE_SYSTEMS=`, in front
  of the command, and undo your `off` or your list. The bundled skills
  forbid it, but only your approval of each command stops it.
- **A write runs only on the screen the agent was last shown.** When SAP
  has moved on, the write does not run and the agent gets the current
  screen; a write that did not run tells the agent to leave the
  transaction without saving, so SAP releases the document's lock.
- **Network reader writes ran on test systems only:** 26 ECC and 12
  S/4HANA business processes with writes allowed, on one test system each
  (25 and 26 November 2026), none on a production system
  ([Network reader](docs/guides/network-reader.md#limits)).
- **What the agent reads leaves the server.** Screen content goes to your
  MCP client and the model behind it. The guard does not stop the agent
  from passing what it read to other tools it has (a web search, a file
  write, another MCP server).
- **Screen content is not trusted input.** The guard still applies to every
  action, but read-only access to data can be misused by an agent that
  follows instructions found on a screen.
- **Remote debugging opens the whole browser.** The server reads only SAP
  tabs, but any program that can reach the browser's DevTools endpoint can
  read every tab. Use a separate Chrome profile for SAP work.
- **The `diag` method** reads SAP GUI traffic in the clear, which is why it
  cannot work with SNC. Any program on the same machine can connect to its
  router and pass traffic to the next hop of a route. `SAP_DIAG_CAPTURE`
  writes that traffic to disk, logon included: use it only to debug, on
  your own machine, and delete the files afterwards.
- **A machine several people log on to shares its `127.0.0.1`.** On a
  Remote Desktop or Citrix host, another user's SAP Logon entry routed to
  `127.0.0.1:3298` reaches whichever user's router holds that port. That
  router reads their SAP GUI traffic, logon included, and captures it when
  `SAP_DIAG_CAPTURE` is set. Give each user their own `SAP_DIAG_PORT` and
  SAP Logon entry, or use `SAP_GUI_METHOD=scripting`.
- **Recordings hold what was typed.** Treat `SAP_RECORD_DIR` and
  `SAP_DOWNLOAD_DIR` like the system's data.
- **The server process runs as you.** On Windows it starts Windows
  PowerShell to reach SAP GUI; `setup` edits your MCP clients'
  configuration files (keeping a `.bak`).
- **Installing it.** `npx -y sap-ui-automation` fetches the package from
  the npm registry when it is not cached. That is npm, not the server. Pin
  a version in your client configuration if you want the same code every
  time.
