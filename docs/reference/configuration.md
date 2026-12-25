---
title: "Configuration: SAP_WRITE, SAP_BROWSER and other settings"
description: "Every environment variable of the sap-ui-automation server: writes, allowed systems and transactions, browser mode, recordings."
---

# Configuration

Every setting is an environment variable of the server process. Set it in
your MCP client's `env` block, or in the shell before a CLI command:

```sh
claude mcp add sap-ui-automation --scope user -e SAP_WRITE=off -- npx -y sap-ui-automation
SAP_ALLOW_SYSTEMS=ABA/800 npx -y sap-ui-automation sessions
```

A value the server cannot read (`SAP_WRITE=yes`, an unknown surface, an
origin that is not `http` or `https`) is an error with a message that
names the variable. `SAP_WRITE`, `SAP_WRITE_SYSTEMS`, `SAP_ALLOW_LOGOFF`, `SAP_ALLOW_SYSTEMS`,
`SAP_ALLOW_TCODES`, `SAP_BLOCK_TCODES`, `SAP_SURFACES`, `SAP_GUI_METHOD`,
`SAP_VIEW`, `SAP_RECORD`, `SAP_LEDGER`, and (with `serve --http`)
`SAP_HTTP_PORT` and `SAP_HTTP_TOKEN` are read when the server starts: a
wrong value there stops it.

Lists are separated by commas or spaces and are not case-sensitive.

## Safety

| Variable | Default | Values | Effect |
| --- | --- | --- | --- |
| `SAP_WRITE` | `on` | `on`, `off` | what happens to actions that may write to SAP: run (`on`, also when empty; your MCP client's tool approval is the only question before them) or refused (`off`: read-only). The server's first answer starts with the setting (`WRITES on` or `WRITES off`). `confirm` was removed and now means `off`: write refusals and the server's first answer say so. See [Safety model](../concepts/safety.md) |
| `SAP_WRITE_SYSTEMS` | all | `SBX/100,DEV` | with `SAP_WRITE=on`, actions that may write run only on these systems, written as in `SAP_ALLOW_SYSTEMS`: `SBX` is every client of SBX, `SBX/100` only client 100, `origin:https://host[:port]` a Fiori launchpad at exactly that origin that names no system, and the apps of that origin inside a launchpad. On any other system, and on one whose system or client the server cannot read, a write is refused and handed to you as with `SAP_WRITE=off`; reads run everywhere. It only narrows: `SAP_WRITE=off` turns writes off everywhere, list or not. With `SAP_ALLOW_SYSTEMS` set, every entry must lie inside it, or the server does not start. The first answer says `WRITES on only on SBX/100`. See [Safety model](../concepts/safety.md#writes-on-some-systems-only) |
| `SAP_ALLOW_SYSTEMS` | all | `ABA/800,S4H` | only these systems, optionally with a client, are visible and usable. A cloud launchpad names no system: allow it by its origin, `origin:https://host[:port]` (scheme, host and port exactly; no path, no wildcards). Such an entry allows only a Fiori launchpad there that names no system; an app inside it (Web GUI, Web Dynpro, a UI5 app of another origin) that names a system must match a system entry, and one that names none must be at a listed origin. Checked on every tool call: a session that moves to another system is refused from then on |
| `SAP_ALLOW_TCODES` | all | `VA03,MM03` | the only transactions the agent may open or work in. On Fiori, app intents (`SalesOrder-display`). On Web Dynpro, application names (`/SCMTMS/FRE_ORDER`), also inside the launchpad and in a `#Shell-startWDA` address. A `#Shell-startGUI?sap-ui2-tcode=VA03` address is checked by its app and by the transaction it starts, so list both: `Shell-startGUI,VA03` |
| `SAP_BLOCK_TCODES` | none | `SE38,SM30` | transactions the agent may not open or work in, also as the `sap-ui2-tcode` of a Fiori `Shell-startGUI` address, and Web Dynpro applications (`/SCMTMS/PLN`). While either list is set, such an address that does not decode is refused |
| `SAP_ALLOW_ORIGINS` | all | `https://myhost:44300` | only browser tabs of these origins are looked at |
| `SAP_ALLOW_LOGOFF` | `off` | `off`, `on` | `on`: the agent may end sessions or the logon (`/nex`, `/nend`, `/i`, Log Off, Yes on the Log Off popup). Off also with `SAP_WRITE=on` |

## Where the server looks

| Variable | Default | Values | Effect |
| --- | --- | --- | --- |
| `SAP_SURFACES` | `sapgui,webgui,webdynpro,fiori` on Windows, `webgui,webdynpro,fiori` elsewhere | any of `sapgui`, `webgui`, `webdynpro`, `fiori` | which kinds of session to look for, in any case. `webdynpro`: Web Dynpro ABAP and FPM apps in a Chrome tab of their own ([Web Dynpro](../guides/web-dynpro.md)) |
| `SAP_GUI_METHOD` | `auto` | `auto`, `scripting`, `diag` | how SAP GUI for Windows is read. `auto` and `scripting`: SAP GUI scripting. `diag`: the network reader (experimental, on hold) in place of scripting; two guard rules do not hold on it, and the first answer says so ([Safety model](../concepts/safety.md#the-network-reader-is-opt-in)). Any other value is an error at start. See [Network reader](../guides/network-reader.md) |
| `SAP_CHROME_CDP` | none | `http://127.0.0.1:9333` | a Chrome DevTools endpoint (`http`, `https`, `ws` or `wss`). When set, it wins over `SAP_BROWSER` and nothing else is tried. An `http` or `ws` endpoint named by a host name (`http://host.docker.internal:9333`) is looked up and asked at its address, since Chrome answers only to an IP address or `localhost`. See [Chrome](../guides/chrome.md#a-chrome-started-with-a-debugging-port) |
| `SAP_BROWSER` | `launch` | `launch`, `attach`, `extension` | `launch`: the server starts Google Chrome (else Microsoft Edge, Chromium or Brave) with a profile of its own (the SAP window) and looks only at its tabs. `attach`: your running Chrome or Edge, with remote debugging allowed in `chrome://inspect` (`edge://inspect`). `extension`: your everyday Chrome, Edge or Brave through the SAP UI MCP extension. `SAP_CHROME_CDP` wins over it. See [Choose a browser mode](../guides/chrome.md#choose-a-browser-mode) |
| `SAP_CHROME_PATH` | found: Google Chrome, then Microsoft Edge, then Chromium, then Brave, in the usual places | a program file | `launch`: the browser to start (any Chromium-based one) |
| `SAP_START_URL` | the last SAP address the window showed, else an empty tab | an `http` or `https` address | `launch`: the address a new SAP window opens on |
| `SAP_CHROME_PROFILE` | `sap-ui-automation/chrome` in the user's data folder | a folder | `launch`: the SAP window's profile folder |
| `SAP_CHROME_ARGS` | none | Chrome switches, separated by spaces | `launch`: extra switches for the Chrome it starts |
| `SAP_CHROME_HEADLESS` | `off` (`on` in the Docker image) | `on`, `off` | `launch`: start the SAP window headless, at 1440×900, for a machine or container with no screen. You then log on through `SAP_CHROME_INSPECT`. On macOS it also uses Chrome's mock keychain (`--use-mock-keychain`): no keychain prompt that nobody sees. See [Docker](../guides/docker.md) |
| `SAP_CHROME_INSPECT` | none | a port (`9222`), or an IP address and a port (`0.0.0.0:9222`) | `launch`: while the MCP server, the CLI daemon or `browser --wait` runs, the SAP window's DevTools on this address, for `chrome://inspect` in your own Chrome: how you log on in a headless window. The address is `127.0.0.1` unless named. Another one is refused outside a container, and in a container without a network of its own (`--network host`). Anything that reaches the port published on your machine's `127.0.0.1` controls the SAP window; on Docker Desktop that includes other containers. See [Docker](../guides/docker.md#in-the-container-s-window-through-chrome-inspect) |
| `SAP_EXTENSION_PORT` | first free of 47823–47830 | a port | with `SAP_BROWSER=extension`, the local port where the extension connects |
| `SAP_EXTENSION_WAIT` | `35` | seconds | with `SAP_BROWSER=extension`, how long to wait for the extension to connect |
| `SAP_EXTENSION_START_CHROME` | `on` on macOS and Windows, `off` elsewhere | `on`, `off` | with `SAP_BROWSER=extension`, start your browser when none is running, so the extension can connect: the one the extension last connected from when that was Edge, else the first installed of Chrome, Edge, Chromium and Brave |

## Network reader

These apply when the network reader runs: with `SAP_GUI_METHOD=diag`, on
Windows. On a machine several people log on to, give
each user their own `SAP_DIAG_PORT`.

| Variable | Default | Values | Effect |
| --- | --- | --- | --- |
| `SAP_DIAG_PORT` | `3298` | a port | where the local SAProuter listens, on `127.0.0.1`. Put `/H/127.0.0.1/S/<port>` at the start of the connection's SAProuter string in SAP Logon |
| `SAP_DIAG_IDLE` | `30` | minutes, `0` | how long the shared DIAG router waits with no SAP GUI connection and no reader before it exits. It never exits while a connection goes through it. `0`: it never exits by itself |
| `SAP_DIAG_ROUTER` | `shared` | `shared`, `process` | `shared`: one router per user and port, a background process that outlives the servers that read through it (`sap-ui-automation diag-router status\|start\|stop`). `process`: the router runs inside the server, and its logons end with the server |
| `SAP_DIAG_CELL` | from the traffic | `cw,ch[,x0,y0]` | the pixel size of SAP GUI's character cell, and the offset of the first one in the screen area. Set it when clicks miss on a theme or a display scaling. `cw` at least 3, `ch` at least 6 |
| `SAP_DIAG_MAXIMIZE` | on | `off` | the SAP GUI session window is maximized once, before the first transaction opened in it (an okcode such as `/nVA01`), so that fewer fields sit under its bottom edge. Never a popup, nor a window that is maximized or minimized already, and never again once the user restores it. `off`: the window keeps its size |
| `SAP_DIAG_REQUEST_MS` | `3000` | milliseconds | how long to wait for SAP GUI to send a request after a key or a click, before the answer says the input may have missed |
| `SAP_DIAG_QUIET_MS` | `60` | milliseconds | how long the traffic must be quiet after SAP's answer before an action ends |
| `SAP_DIAG_COMBO` | arrows | `type`, `arrows+<n>` | how `combo` picks a dropdown entry. By default it goes to the entry's place in SAP GUI's cached list with the arrow keys (typing the text missed where entries share a first letter), and types the text when the list is not cached. `type`: always type the text. `arrows+1` (a digit 0 to 9): count that many more lines above the cached entries, when the arrows land off by that many |
| `SAP_DIAG_CAPTURE` | off | a folder | keeps a copy of the raw traffic, to debug the decoder. It holds everything SAP GUI sent and received, your logon included. The file is created readable by its owner only, where the system allows it. Keep it local and delete it after use |

## Answers and waits

| Variable | Default | Values | Effect |
| --- | --- | --- | --- |
| `SAP_VIEW` | `diff` | `diff`, `full` | `full`: every action answers with the whole screen. `diff`: only what changed, when the screen is the same and the changes are shorter |
| `SAP_FIORI_WAIT` | full waits | `busy` | faster Fiori waits: busy indicators only, without UI5's RecordReplay |
| `SAP_CODE` | while recording | `on`, `off` (also `true`, `1`, `false`, `0`) | the `code:` line in `sap_act` answers: the SDK call that repeats the action. Unset, it is there only while a recording is on. `on`: always. `off`: never, also while recording |
| `SAP_STRUCTURED` | `off` | `on` (also `true`, `1`) | answers that code reads (`sap_sessions`, `sap_act`, `sap_replay`, `sap_record`, `sap_workflow_run`) also carry `structuredContent`, and these tools declare output schemas. The text is the same. See [MCP tools](tools.md#structured-content) |
| `SAP_TIMINGS` | off | `on`, `true`, `1` | every `sap_act` answer adds a line that says where the time went: each step of a batch, and on Fiori each phase (idle waits, reads, the action). A long Fiori wait also says what UI5 waited on. One action can ask with `"timing": true` |

## Recording and files

| Variable | Default | Values | Effect |
| --- | --- | --- | --- |
| `SAP_RECORD_DIR` | `./sap-tests` (in the server's working directory) | a folder | where `sap_record` writes recordings and exports, and `sap_workflow_save` writes tests |
| `SAP_RECORD_TOOLS` | `off` | `on` | lists `sap_record`, `sap_replay` and `sap_history`, so the agent can record, replay and review its actions. Off by default: their descriptions cost about 1,750 tokens on every model call. Without them, the CLI (`sap-ui-automation record`, `replay`) and the extension's Start recording button still record. `SAP_CODE_TOOLS=on` lists them too |
| `SAP_RECORD` | `off` | `off`, `on` | `on`: record every session from its first action, without `sap_record start` |
| `SAP_LEDGER` | `on` | `on`, `off` | a local log of every action sent to SAP or refused, one JSON line each: see [The ledger](../concepts/safety.md#the-ledger). `off`: nothing is written |
| `SAP_LEDGER_DIR` | Windows `%LOCALAPPDATA%\sap-ui-automation\ledger`, macOS `~/Library/Logs/sap-ui-automation/ledger`, Linux `~/.local/state/sap-ui-automation/ledger` | a folder | where the ledger is written, one file per day (`2026-12-05.jsonl`) |
| `SAP_MASK_FIELDS` | none | fields, by DDIC name (`PA0008-BETRG`, or `BETRG`), screen id, label or table column, separated by commas; `*` matches any characters; `"..."` keeps a comma | their values read `[masked]` in answers, the CLI's files, the ledger, recordings, traces, exports, reports, locks and the side panel, and are boxed black in screenshots. The guard still reads the screen as it is. See [Masked fields](../security.md#masked-fields) |
| `SAP_DOWNLOAD_DIR` | `downloads` in `SAP_RECORD_DIR` when that is set, else `./sap-downloads` | a folder | Web GUI: where a file SAP writes "to a local file" (List > Export > Local File) is copied. Web GUI keeps such a file inside the browser; the action's answer names the copy |
| `SAP_CODE_TOOLS` | `off` | `on` | enables `sap_library`, `sap_workflow_save` and `sap_workflow_run`: the agent can save a `*.sap.ts` test in `SAP_RECORD_DIR` and run it on this machine. Only `on` turns them on. Read [Reusable workflows](../guides/workflows.md) first |

Recordings hold the values that were typed (but those of fields in
`SAP_MASK_FIELDS`): treat them like the system's data.

## Server over HTTP

Read by `sap-ui-automation serve --http` ([MCP clients that take a URL](../guides/http.md)).

| Variable | Default | Effect |
| --- | --- | --- |
| `SAP_HTTP_PORT` | `39017` | the port on 127.0.0.1; `--port` wins |
| `SAP_HTTP_TOKEN` | generated once, kept in `http-token` in the state folder (Windows `%LOCALAPPDATA%\sap-ui-automation`, macOS `~/Library/Logs/sap-ui-automation`, Linux `~/.local/state/sap-ui-automation`) | the bearer token every request must send; at least 16 characters |

## Agent CLI

| Variable | Default | Effect |
| --- | --- | --- |
| `SAP_CLI_DIR` | `.sap-gui/screens` | where the agent CLI writes answers and screens |
| `SAP_CLI_IDLE` | `30` | minutes without a command before the daemon exits |
| `SAP_CLI_SESSION` | one daemon per directory | a name: one daemon for every directory that sets it |
| `SAP_CLI_AGENT` | none: one shared active session | a name for one agent (letters, digits, `.`, `_`, `-`): its own active session and list numbers ([several agents in one directory](../guides/cli-for-agents.md#several-agents-in-one-directory)) |

See [CLI for coding agents](../guides/cli-for-agents.md).

## Read by exported tests, not by the server

The Playwright specs that `export --to playwright` writes read these when
they run. The server itself never reads a password.

| Variable | Effect |
| --- | --- |
| `SAP_WEBGUI_URL` | the Web GUI address the spec logs on to |
| `SAP_FIORI_URL` | the launchpad address, for a Fiori recording |
| `SAP_USER`, `SAP_PASSWORD` | the user and password the spec logs on with |
| `SAP_VAR_<NAME>` | the value of the test's variable `<name>` (upper case) |

## Other variables the server reads

These are standard variables of the operating system or of other tools.
You do not normally set them for this server.

| Variable | Used for |
| --- | --- |
| `LOCALAPPDATA` (Windows), `XDG_CONFIG_HOME`, `CHROME_CONFIG_HOME` (Linux) | where Chrome's profile, and so its `DevToolsActivePort` file, is (and `XDG_CONFIG_HOME` for the extension pairing file and native-host manifests) |
| `XDG_STATE_HOME` (Linux) | where the local state folder (`ledger`, `replays`, `library.html`, `http-token`) is (default `~/.local/state`) |
| `XDG_DATA_HOME` (Linux) | where the launched SAP window's Chrome profile is (default `~/.local/share`) |
| `XDG_RUNTIME_DIR` (Linux) | where the CLI daemon and DIAG router sockets and tokens live (falls back to the temp folder) |
| `SystemRoot`, `windir` | the path to Windows PowerShell (`powershell.exe`) |
| `APPDATA` | `setup`: where Claude Desktop's config is on Windows |
| `CODEX_HOME` | `setup`: where Codex's `config.toml` is (default `~/.codex`) |
| `CLAUDE_CONFIG_DIR` | `setup`: where Claude Code's folder is, for its skills (default `~/.claude`) |
| `COPILOT_HOME` | `setup`: where the Copilot CLI's `mcp-config.json` and skills are (default `~/.copilot`) |
| `CLINE_MCP_SETTINGS_PATH` | `setup`: Cline's MCP settings file (default `~/.cline/data/settings/cline_mcp_settings.json`) |
| `NO_COLOR` | the CLI: no colour in its output |

## For development only

| Variable | Effect |
| --- | --- |
| `SAP_TEST_CHROME` | the repository's tests: a Chrome to run browser tests against |
| `SAP_EXTENSION_CODE` | a fixed pairing code for the extension, for tests and CI; otherwise the code is kept in a file only you can read |
| `SAP_CLI_STATE_DIR` | where the agent CLI keeps its daemon's state, for tests |
| `SAP_TEST_OPEN_LOCK_SCOPE` | the repository's tests: a desktop-open lock of their own, so test workers do not block each other or a live server; never set it for a real server, because servers on one desktop must share the lock |
| `SAP_TEST_STRIP_TYPES` | set by `sap-ui-automation test` itself when it runs again with `--experimental-strip-types` on a Node older than 22.18; do not set it |

`sap-ui-automation --help` lists the commands and the main settings
([CLI commands](cli.md)).
