---
title: "CLI commands: setup, doctor, sessions and more"
description: "The commands of the sap-ui-automation CLI, what each does and its exit codes."
---

# CLI commands

The package installs one command, `sap-ui-automation` (also as `sap-gui`, the
same program). Without arguments it is the MCP server on stdio; with a
command it does one job and exits.

```sh
npx -y sap-ui-automation <command> [options]
# or, after npm i -g sap-ui-automation:
sap-ui-automation <command> [options]
```

| Command | Does | Exit code |
| --- | --- | --- |
| (none) | starts the stdio MCP server: what MCP clients run | runs until the client closes it |
| [`serve --http`](#serve) | starts the MCP server over HTTP on 127.0.0.1, for clients that take a server by URL | runs until stopped; 1 when the port is in use; 2 for an unknown option |
| [`setup`](#setup) | sets up the coding agents found on this machine: the MCP server and the skills | 0; 1 when cancelled or an agent could not be set up; 2 for an unknown agent or option |
| `init`, `install`, `test`, `show-trace`, `trace`, `ledger`, agent CLI | see the table below | |
| [`doctor`](#doctor) | checks what the server can reach, and says what to change | 0 ready or no check failed; 1 a check shows ✗ and no route read a screen |
| [`browser`](#browser) | opens the SAP window (the Chrome the server starts for Web GUI, Fiori and Web Dynpro) | 0; 1 when Chrome could not start |
| [`extension`](#extension) | installs, pairs or removes the Chrome extension | 0 |
| [`sessions`](#sessions) | lists the SAP sessions found now | 0; 1 when every surface failed |
| [`diag-router`](#diag-router) | the network reader's router (SAP GUI without scripting): `status`, `start`, `stop`, `run` | 0; 1 when it cannot listen or answers an error; 2 for an unknown subcommand |
| [`replay`](#replay) | runs recorded tests on an open session, with no model | 0 all passed, 1 otherwise (a PREPARED run is 0 only with `--until-write`) |
| [`export`](#export) | writes a recorded test in another format | 0 |
| [`import`](#import) | turns a SAP GUI recorder script (`.vbs`) into a recorded test | 0; 1 for a line it cannot map |
| [`checks`](#checks) | lists the checks proposed when a person recording stopped; `--accept` adds them | 0 |
| [`library`](#library) | writes one HTML page that lists your recordings and workflows | 0; 2 for an unknown option |
| `--help`, `-h`, `help` | the usage and the main settings | 0 |
| `--version`, `-v` | the version | 0 |

An unknown command prints the usage and exits with 2. An error (a missing
file, a bad flag) prints its message and exits with 1.

Settings are environment variables, the same for the server and the
commands: [Configuration](configuration.md). `doctor`, `sessions` and
`replay` use `SAP_SURFACES`, `SAP_GUI_METHOD`, `SAP_CHROME_CDP`,
`SAP_ALLOW_SYSTEMS` and the other settings as the server would.

The following commands support project setup, testing, and interactive use:

| Command | Does | Guide |
| --- | --- | --- |
| `init [--yes] [--force] [--dry-run]` | sets a project up: `sap.config.ts`, `sap-tests/example.sap.ts`, agent skills, MCP clients, `.gitignore` | [Writing tests](../guides/sdk-tests.md) |
| `install --skills [--target claude\|codex\|cursor\|all] [--global] [--dry-run]` | copies the bundled agent skills into this project (default target `claude`); for Claude Code the test agents go to `.claude/agents` as subagents instead (`--global`: `~/.claude/agents`) | [CLI for coding agents](../guides/cli-for-agents.md), [Test agents](../guides/test-agents.md) |
| `test [files] [--config f] [--project p] [--reporter list,junit,json,html] [--grep re] [--var name=value] [--retries n] [--trace always\|on-failure\|off] [--session s] [--list] [--update-locks] [--until-write] [--debug]` | runs `*.sap.ts` tests; a test stopped at a write with writes off is `prepared`: exit code 1, 0 with `--until-write`. `--debug` pauses before each action; `test --step <id>` takes one step of a run without a terminal | [Debugging a test](test-runner.md#debugging-a-test) |
| `show-trace <file> [--out <file.html>] [--open]` | writes a recording or trace as one HTML page | [Trace viewer](../guides/trace-viewer.md) |
| `trace summary\|steps\|step <n> <file> [--json]` | reads a trace as text: its summary, one line per step, or one step with its screen | [Trace viewer](../guides/trace-viewer.md) |
| `ledger [--day YYYY-MM-DD] [--writes] [--json] [--path]` | prints a day of the ledger: each action sent to SAP or refused, SAP's status bar after it and the `SAP_WRITE` it ran under; `--writes`: only the actions that may have written | [The ledger](../concepts/safety.md#the-ledger) |
| `sessions`, `look`, `act`, `okcode`, `open`, `new-session`, `use`, `screenshot`, `record`, `daemon` | the agent CLI | [CLI for coding agents](../guides/cli-for-agents.md) |
| `pick [<label or id>] [--session <ref>]` | the control with the cursor in SAP, or the one named: its locator and ready SDK lines with its value now (`sap.set`, `expect`). A read | [CLI for coding agents](../guides/cli-for-agents.md) |
| `record start --person [name]`, `record stop` | records what you do by hand in a Web GUI or Fiori tab or the SAP GUI window, until `record stop`. The CLI's background process holds the recording and does not stop on idle while it runs | [Record a person](../guides/record-a-person.md) |

## The server

```sh
sap-ui-automation
```

Starts the MCP server on stdin and stdout. MCP clients run this; you do not
normally run it yourself. It reads its settings once, at start. It stops
when the client closes stdin, or on SIGINT or SIGTERM, and then disconnects
from Chrome without closing it.

## serve

```sh
sap-ui-automation serve --http [--port <n>]
```

Starts the same MCP server over Streamable HTTP on
`http://127.0.0.1:39017/mcp`, for MCP clients that take a server by URL
only, such as Joule Work Desktop ([MCP clients that take a URL](../guides/http.md)).
The tools, the guard and `SAP_WRITE` are the same as on stdio.

| Option | Effect |
| --- | --- |
| `--http` | serve over HTTP. Without it, `serve` is the stdio server |
| `--port <n>` | the port on 127.0.0.1 (default `SAP_HTTP_PORT`, else 39017) |

It listens on 127.0.0.1 only. Every request needs the header
`Authorization: Bearer <token>`; the token is printed at start and kept
in the state folder (or set `SAP_HTTP_TOKEN`). A request whose Host is not
`127.0.0.1` or `localhost` is refused. One client session at a time: a
client that connects again replaces the session before it. It runs until
Ctrl+C, SIGINT or SIGTERM.

## setup

```sh
sap-ui-automation setup [<agent>...] [--agent <ids>] [--yes] [--dry-run] [--verbose] [--no-skills] [--no-mcp] [--extension] [--read-only]
```

Sets up the coding agents on this machine, the way `npx skills add` does
for skills, but with both parts:

- the MCP server, as `sap-ui-automation`, in each agent's MCP config;
- the skills `sap-ui-automation`, `sap-ui-automation-cli`, `sap-ui-automation-setup`, `sap-ui-workflow-authoring` and the
  [test agents](../guides/test-agents.md) `sap-ui-test-planner`, `sap-ui-test-generator` and `sap-ui-test-healer`, in each
  agent's skills folder, so the agent uses one when a task matches it;
- for Claude Code, the test agents as subagents in `~/.claude/agents`
  instead of skills, so each is listed once.

Run again after an update, it replaces the copies it installed with this
version's, the test agents' too (`doctor` says when a copy of the four
skills differs).

In a terminal it asks which agents to set up: the ones found come first,
ticked, then the others under "Not found" (↑/↓ move, space ticks, `a`
ticks all, Enter confirms). Once answered, the list gives way to one line,
such as "19 agents selected". Then it asks whether the agents get read-only
entries (`SAP_WRITE=off`); Enter without a tick keeps the default, writes on.
With `--yes`, or when it does not run in a
terminal, it prints the agents found on one line and sets up every one.
Names given on the command line win over both.

| Option | Effect |
| --- | --- |
| `<agent>...` | these agents (ids from the table below), found or not |
| `--agent <ids>`, `-a <ids>` | the same, comma-separated or repeated; `'*'` is every agent found |
| `--yes`, `-y` | no question: every agent found |
| `--dry-run` | say what would change, change nothing (the same summary, with "would") |
| `--verbose`, `-v` | one line per agent, with its config file and skills folder, instead of the grouped summary |
| `--no-skills` | the MCP server only |
| `--no-mcp` | the skills only |
| `--extension` | through the Chrome extension: new entries get `SAP_BROWSER=extension`, an existing entry of ours is switched to it (see below), and the extension's helper is installed too |
| `--read-only` | new entries get `SAP_WRITE=off`, and so does an existing entry of ours that sets no `SAP_WRITE` (the same way as `--extension`, below); an entry that sets `SAP_WRITE=on` is named, not changed, and setup exits with 1. `SAP_WRITE=off` wins over an entry's `SAP_WRITE_SYSTEMS`: writes are off on every system. Setup never writes `SAP_WRITE_SYSTEMS`; add it to the entry's `env` yourself |

It prints a short summary, the agents grouped by what they got:

```
✓ Server and skills  Claude Code, Codex, Cursor, Windsurf, Copilot CLI, Gemini CLI, … (14)
✓ Skills only        Roo Code, Crush, Continue, Kilo Code, Trae
  Server added for 9 agents, already there for 2, switched to the extension for Codex, Cursor and Windsurf
  Skills installed in ~/.agents/skills, linked for 15 agents
✓ Chrome helper      installed
```

An agent it could not set up is under "Not set up", one it had nothing to do
for under "Skipped". Then, only when there is something to do by hand, a
"Needs your attention" block, one item per issue with the agents under it:
an entry left under the server's old name, with the command that removes
it; an entry without `SAP_BROWSER=extension` (or `SAP_WRITE=off`) that setup does not change; a
write or a helper install that failed, with what to do instead. Last, the
next steps, numbered. `--verbose` prints one line per agent instead of the
groups, with its config file and skills folder, and the skills' old names
removed in each folder.

Setup exits with 1 when an agent it was asked for was not set up, or, with
`--read-only`, when an agent's entry is not `SAP_WRITE=off` after the run
(the Writes block and "Needs your attention" name it); otherwise with 0.

Colour (a green ✓, a yellow !, dim secondary text) is used only when the
output is a terminal and `NO_COLOR` is not set; the text is the same
without it.

### `--extension` and an entry that is already there

With `--extension`, an existing `sap-ui-automation` entry in a JSON file or
in Codex's `config.toml` gets `SAP_BROWSER=extension` added to its env and
is reported as switched to the extension. Nothing else in the entry or the
file changes: its command, its other variables and fields, the other
servers. A Goose entry gets it when its `envs` is empty (`envs: {}`, as
setup writes it). A variable the entry sets to another value is not changed
and is named under "Needs your attention"; the other variables still go in
(with `--extension --read-only`, an entry with `SAP_BROWSER=launch` still
gets `SAP_WRITE=off`: the summary then says "set to read-only" for it, and
"Needs your attention" names it as without `SAP_BROWSER=extension` only). A Goose entry with other variables and an entry in a
form setup does not read are left as they are and named, with what to add.

Claude Code's entry is read with `claude mcp get sap-ui-automation`.
`claude mcp` cannot change an entry. When the entry is the one setup writes
(its command, no variables, user scope), setup removes it and adds it again
with `SAP_BROWSER=extension`. Any other entry is not touched, because what
`claude mcp get` prints is not enough to re-add it faithfully: setup gives
the command that re-adds it with its own variables kept,
`claude mcp remove ... && claude mcp add ... -e SAP_BROWSER=extension ...`.
Check its arguments before you run it: an argument with a space reads as two.

### The agents

| Agent | Id | Found when | MCP server | Skills folder |
| --- | --- | --- | --- | --- |
| Claude Code | `claude-code` | `claude` on the PATH | `claude mcp add sap-ui-automation --scope user` | `~/.claude/skills` (`$CLAUDE_CONFIG_DIR/skills`) |
| Codex | `codex` | `codex` on the PATH, or `~/.codex` | `[mcp_servers.sap-ui-automation]` in `~/.codex/config.toml` (`$CODEX_HOME`) | `~/.agents/skills` |
| Claude Desktop | `claude-desktop` | its folder (macOS `~/Library/Application Support/Claude`, Windows `%APPDATA%\Claude`) | `mcpServers` in `claude_desktop_config.json` | none |
| Cursor | `cursor` | `~/.cursor`, or `.cursor/mcp.json` in the project | `mcpServers` in the project's `.cursor/mcp.json` when it exists, else `~/.cursor/mcp.json` | `~/.agents/skills` |
| Windsurf (Devin Desktop) | `windsurf` | `~/.config/devin` (`%APPDATA%\devin`) or `~/.codeium/windsurf` | `mcpServers` in `~/.config/devin/mcp_config.json` | `~/.agents/skills` |
| VS Code (GitHub Copilot) | `vscode` | `code` or `code-insiders` on the PATH, its user folder (`~/.config/Code`, `%APPDATA%\Code`, `~/Library/Application Support/Code`), `~/.vscode`, or `.vscode/mcp.json` in the project | `servers` in the project's `.vscode/mcp.json` when it exists (not in the home folder), else `mcpServers` in the Copilot user file `~/.copilot/mcp-config.json` (`$COPILOT_HOME`) | `~/.copilot/skills` |
| GitHub Copilot CLI | `copilot-cli` | `copilot` on the PATH, or `~/.copilot` | `mcpServers` in `~/.copilot/mcp-config.json` (`$COPILOT_HOME`) | `~/.copilot/skills` |
| Gemini CLI | `gemini-cli` | `gemini` on the PATH, or `~/.gemini/settings.json` | `mcpServers` in `~/.gemini/settings.json` | `~/.gemini/skills` |
| Antigravity | `antigravity` | `~/.gemini/antigravity` | `mcpServers` in `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills` |
| OpenCode | `opencode` | `opencode` on the PATH, or `~/.config/opencode` | `mcp.servers` in `~/.config/opencode/opencode.json` (or `.jsonc`) | `~/.config/opencode/skills` |
| Cline | `cline` | `cline` on the PATH, or `~/.cline` | `mcpServers` in `~/.cline/data/settings/cline_mcp_settings.json` | `~/.agents/skills` |
| Roo Code | `roo` | `~/.roo` | not written (see below) | `~/.roo/skills` |
| Kiro | `kiro` | `kiro-cli` on the PATH, or `~/.kiro` | `mcpServers` in `~/.kiro/settings/mcp.json` | `~/.kiro/skills` |
| Zed | `zed` | `~/.config/zed` (Windows `%APPDATA%\Zed`) | `context_servers` in its `settings.json` | `~/.agents/skills` |
| Goose | `goose` | `goose` on the PATH, or `~/.config/goose` (Windows `%APPDATA%\Block\goose\config`) | an `extensions:` entry in `config.yaml` | `~/.config/goose/skills` (Windows `%APPDATA%\Block\goose\config\skills`) |
| Amp | `amp` | `amp` on the PATH, or `~/.config/amp` | `amp.mcpServers` in `~/.config/amp/settings.json` (or `.jsonc`) | `~/.config/agents/skills` |
| Junie | `junie` | `junie` on the PATH, or `~/.junie` | `mcpServers` in `~/.junie/mcp/mcp.json` | `~/.junie/skills` |
| Warp | `warp` | `~/.warp` | `mcpServers` in `~/.warp/.mcp.json` (not on Windows) | `~/.agents/skills` |
| Qwen Code | `qwen-code` | `qwen` on the PATH, or `~/.qwen` | `mcpServers` in `~/.qwen/settings.json` | `~/.qwen/skills` |
| Factory Droid | `droid` | `droid` on the PATH, or `~/.factory` | `mcpServers` in `~/.factory/mcp.json` | `~/.factory/skills` |
| Crush, Augment, Continue, Kilo Code, Trae | `crush`, `augment`, `continue`, `kilo`, `trae` | their folder in the home folder | not written | `~/.config/crush/skills`, `~/.augment/skills`, `~/.continue/skills`, `~/.kilo/skills`, `~/.trae/skills` |

`~` is the home folder (`%USERPROFILE%` on Windows); `~/.config` is
`$XDG_CONFIG_HOME` when it is set. Each MCP format comes from the agent's
own documentation. Where that documentation does not give the file (Roo
Code keeps its in VS Code's storage) or the format (Crush now reads a
`crushrc` file), setup installs the skills only: add the server in the
agent's MCP settings with the command setup prints. The Cline file is the
one its docs name for the Cline CLI; the VS Code extension may keep its own
list.

### How the skills are installed

One real copy goes to `~/.agents/skills/<name>`, which Codex, Cursor,
Windsurf, Cline, Zed and Warp read. Every other agent's folder gets a link
to it (a junction on Windows). Where no link can be made, the folder gets a
copy instead, and the summary says so. Agents that share a folder are written
once. Running setup again updates the copy in place and leaves the links.

Each copy holds a `.sap-ui-automation` marker. A folder of the same name
that is not from this package is never replaced or removed. Copies under
the skills' old names (`sap-gui-drive`, `sap-gui-cli`) are removed only when
they are this package's.

For an agent setup does not know, `npx skills add DidroAI/sap-ui-mcp`
installs the same skills, without the test agents (`plugin/agents/<name>.md`).

Claude Code's subagents are files, `~/.claude/agents/<name>.md`
(`$CLAUDE_CONFIG_DIR/agents`), installed with its skills. Setup replaces a
file only when it carries the line `# Shipped by sap-ui-automation` that
this package writes; another file of the same name, or a link, is left as
it is and named under "Needs your attention". When Claude Code's skills
folder is the same place as another agent's (a link between them), the
test agents are skills there, so setup does not add them as subagents too,
and says so.

### What it never does

- It never replaces an existing `sap-ui-automation` entry; with
  `--extension` it only adds `SAP_BROWSER=extension` to its env (see above),
  with `--read-only` `SAP_WRITE=off`.
- It keeps the rest of a config file as it was: other servers, settings,
  comments (in the JSON files that allow them) and layout.
- It keeps a `.bak` copy of a config file before it first changes it. The
  file keeps its permissions, and a config that is a link (a dotfiles
  repository) stays a link: the file it points to is written.
- A file it cannot read safely is left alone, with the entry to add by hand.
- It names an entry left under the server's old names (`sap-gui-mcp-server`,
  `sap-gui`) and says how to remove it.
- Without `--extension` or `--read-only` it adds no settings: the server
  starts with `SAP_WRITE=on`, the default. Add other variables in the
  agent's configuration.

The command it writes depends on how it was started: `npx -y
--prefer-offline sap-ui-automation` when run through `npx`, `pnpm dlx`,
`bunx` or `yarn dlx` (their copy of the package is temporary),
`sap-ui-automation` when installed on the PATH, else Node with the path of
the script. On Windows it is wrapped in `cmd /c`.

## doctor

```sh
sap-ui-automation doctor [--extension]
```

Checks what the server can reach on this machine: one block per area, one
line per check (`✓` passed, `✗` failed, `–` not checked), and under a failed
check its fix after `→`. When a copy of the skills in a folder `setup` writes
is not this version's (an older version, or edited), a `Skills` block names
it, with the step: `setup` replaces the copies it installed, and leaves a
folder it did not install (delete it first). It never changes the exit code
or the last line. Then the `Route` block (the SAP window, your Chrome
over CDP, the extension, SAP GUI scripting): one read of the current SAP
screen puts each route at `1/4 installed`, `2/4 waiting for sign-in`,
`3/4 attached` or `4/4 first screen read` (with the transaction, the title
and the time it took). A route before `4/4` has one `→` next step under it;
when a failed check holds it back, that check's fix is this step, said only
there. Then the `Writes` block: `SAP_WRITE` and `SAP_WRITE_SYSTEMS` as this shell sets them. Nothing is
wrapped, and paths in your home folder start with `~`. The last line is
`Ready.` once a route has read a screen, else
`Not ready yet: do the → step above, then run doctor again.` The exit code
is 0 after `Ready.`; otherwise it is 1 when a check shows `✗`, else 0 (a
machine with a browser but no SAP window open yet exits 0 and still says
`Not ready yet`). So a Web GUI machine where SAP GUI does not run exits 0
once the SAP window has read a screen. A Node.js older than 22 always
gives 1. Doctor opens
nothing and never logs on.
`--extension` checks the route `setup --extension` set up. `setup` ends with
the same `Route` block, looked at without waiting (its next step is under
`Next`), and a `Writes` block with the mode each agent's MCP entry gives (its `SAP_WRITE`, not its `SAP_WRITE_SYSTEMS`).

| Area | Checks |
| --- | --- |
| Node.js | its version: `✗` under 22, a note under 22.18 (TypeScript tests and workflows) |
| Chrome, `launch` (default) | a browser found (Chrome, else Edge, Chromium or Brave); whether the SAP window runs; then its tabs |
| Chrome, `extension` | a browser installed (else it says so at once); the extension connected (it waits up to 35 s), paired; then the tabs it shares |
| SAP GUI for Windows, scripting (default; not with `SAP_GUI_METHOD=diag`) | PowerShell may run the host; SAP GUI is running; scripting is on in SAP GUI; scripting is allowed on the SAP system; the two "notify" options are off |
| SAP GUI for Windows, network reader (only with `SAP_GUI_METHOD=diag`; else one line says it is not started) | the local router listens; connections go through it; decoding (bytes lost, what was not read, SNC); the router's messages |
| Chrome, `attach` or `SAP_CHROME_CDP` | the browser reachable (Chrome or Edge), its version, `SAP_ALLOW_ORIGINS`, open tabs; the Web GUI, Fiori and Web Dynpro tabs found |

On a machine other than
Windows, SAP GUI for Windows is listed as not checked. In `attach` mode, if the browser asks whether to allow remote
debugging, click Allow.

Every failed check, its cause and its fix: [FAQ and troubleshooting](../faq.md).

## browser

```sh
sap-ui-automation browser [--wait]
```

Opens the SAP window: the Chrome window the server starts for Web GUI,
Fiori and Web Dynpro in the default browser mode (`SAP_BROWSER=launch`), with a profile of
its own. Open your SAP address there and log on once. If the window is
already open, it says so. The agent opens the same window by itself when
it needs SAP, so this command is optional. See
[Chrome](../guides/chrome.md#the-sap-window-launch-the-default).

| Option | Effect |
| --- | --- |
| `--wait` | stay running with the SAP window until stopped (Ctrl+C, `docker stop`), serving its DevTools when `SAP_CHROME_INSPECT` is set: a container that keeps the logon between agent sessions. See [Docker](../guides/docker.md#keep-the-logon-between-agent-sessions) |

With `SAP_CHROME_HEADLESS=on` the window has no screen: log on through
`chrome://inspect` ([Docker](../guides/docker.md#log-on)).

## extension

```sh
sap-ui-automation extension install [dir]
sap-ui-automation extension helper
sap-ui-automation extension pair
sap-ui-automation extension uninstall [dir]
```

| Command | Does |
| --- | --- |
| `install [dir]` | copies the Chrome extension to `dir` (default `~/sap-ui-automation-extension`) to load with **Load unpacked**, and installs its helper: the extension then pairs in one click and keeps saved SAP passwords in the keychain |
| `helper` | installs only the helper, for the extension installed from the Chrome Web Store |
| `pair` | prints the pairing code, to pair the extension by hand |
| `uninstall [dir]` | removes the helper from every browser, the SAP passwords it saved, and the copied extension |

Guide: [Use your everyday Chrome with the extension](../guides/chrome.md#use-your-everyday-chrome-with-the-extension).

## sessions

```sh
sap-ui-automation sessions
```

Lists the SAP sessions the server finds now, in the format of the
`sap_sessions` tool ([MCP tools](tools.md#sap-sessions)), then exits.
Problems of a surface (SAP GUI scripting off, no Chrome) go to stderr. It
exits with 1 only when every surface failed: that is a setup problem, not
"nothing open".

## diag-router

```sh
sap-ui-automation diag-router status|start|stop|run
```

The network reader's DIAG router: the local SAProuter on `127.0.0.1:3298`
(`SAP_DIAG_PORT`) that a routed SAP Logon entry goes through. It is a
background process of its own, one per user and port, shared by every
server, the CLI daemon and `doctor`; the first of them that needs it starts
it. See [The router's lifetime](../guides/network-reader.md#the-router-s-lifetime).

| Subcommand | Does | Exit code |
| --- | --- | --- |
| `status` | who owns the router (pid, version, start time, who started it), the readers attached, the transport (DIAG; SNC is relayed, not read), each connection with its system, client, user and sessions, how the decoding went, and the idle policy. With no router it says so, and on a Remote Desktop, Citrix or SSH session why servers do not start one | 0; 1 when the router answers an error |
| `start` | starts the router when none runs, with this shell's `SAP_DIAG_PORT`, `SAP_DIAG_CAPTURE` and `SAP_DIAG_IDLE`, then prints its status. On a Remote Desktop, Citrix or SSH session without `SAP_DIAG_PORT` it warns that other users' routed entries reach it | 0 when it listens; 1 when it cannot (the port is taken) |
| `stop` | stops it: the SAP GUI logons through it drop. The next reader that needs a router starts a new one; then log on again | 0; 1 when the router answers an error |
| `run` | runs the router in this terminal, its messages on stderr, until Ctrl+C | 0 when stopped, or when one runs already |

`SAP_DIAG_PORT` names the router's port (default 3298): set it as the
server that reads through it does. A port that is not a number, and an
unknown subcommand, exit with 2.

## replay

```sh
sap-ui-automation replay <file>... [--var name=value]... [--session <ref>] [--loose] [--continue] [--stay] [--json] [--junit <file>]
                         [--until-write] [--verify] [--from <step>]
```

Runs recorded tests (`.saptest.json`) on a session you have open, with no
model, under the same guard as `sap_act`. It never logs on.

| Option | Effect |
| --- | --- |
| `<file>...` | one or more recordings. Several run in order on one session; each hands its variables, captured ones included, to the next. The run stops at the first test that fails |
| `--var name=value` | a value for a test variable; repeat for several. A name no test has is an error |
| `--session <ref>` | the session: number, id, system, transaction or surface, as in `sap_use`. Omitted: the first one found. An unavailable explicit target fails; list sessions and verify the intended id before retrying |
| `--loose` | landing on another screen than recorded is a note, not a failure |
| `--continue` | on a screen with a choice the recording does not have (availability control), press its neutral Continue and say so |
| `--stay` | after a failure, stay on the failing screen. Default: leave the transaction with `/n` (unsaved input is dropped); on Fiori, close the popups and open the launchpad's home page. A run with `--verify` or `--from` always stays |
| `--json` | the results as JSON |
| `--junit <file>` | also write JUnit XML: one suite per test, one case per step |
| `--until-write` | a PREPARED run exits with 0, and its step is a skipped case in JUnit. It is still not a pass. With several files, 0 only when the one that stops is the last |
| `--verify` | one file: after the person saved, go on from the step the last run stopped at, PREPARED. That step is not sent again; a status check or a capture from the status bar of its own, or the success message it had when recorded, must show the save (a title, transaction or field check, or a capture from the title or a field, does not). Run before the save, it says `not saved yet`. Give the same `--var` values. Refused on another system, client or surface than the PREPARED run's. On Fiori, once the save's toast is gone, the object the page shows is read by OData (GET only, through the guard) and compared with what the PREPARED run read there before the Save: a value SAP had already shows no save ([Record a person](../guides/record-a-person.md)) |
| `--from <step>` | one file: start at this step, on the screen as it is, with the `--var` values given (none are kept from the run before). With `--verify`, the step the person did |

A value is also given as `--flag=value`. An option the command does not have
is refused before a session is looked for, as in `export`, `import`,
`checks`, `init` and `install`.

Under `SAP_WRITE=off`, or on a system `SAP_WRITE_SYSTEMS` leaves out, a step
that may write is refused, and the run stops there, PREPARED, on that screen
([PREPARED](../guides/record-replay.md#prepared-replay-up-to-the-write)). Each recording's
result is saved for the [library](#library) page. A failed run also writes
`error-context.md` for an agent, and prints its path: the failing step, the
screen at the failure, expected and actual, the write setting on the session, and the next command to
try. It goes next to the result (`replays/<name>-<hash>.error-context.md`); a
later pass or PREPARED run removes it. When the failing step may have written, it
says to check in SAP first, then to go on with `--from <step> --verify`. Its commands
carry the run's `--session` and `--var` values (a secret as `<value>`). Guide:
[Recording and replay](../guides/record-replay.md).

## export

```sh
sap-ui-automation export <file> --to <target> [--out <file>] [--force]
```

Writes one recording in another format.

| Target | File | For |
| --- | --- | --- |
| `calm` | `.calm.json` | SAP Cloud ALM manual test case, as the input of a Cloud ALM MCP server's `calm_create_test_case` tool |
| `vbs` | `.vbs` | SAP GUI scripting (VBScript), for SAP GUI for Windows |
| `playwright` | `.spec.ts` | Playwright test for Web GUI (`@playwright/test`) |
| `playwright-sap` | `.psap.spec.ts` | Playwright test with playwright-sap's `locateSID` |
| `sap-ts` | `.sap.ts` | a test for the SDK's test runner ([Writing tests](../guides/sdk-tests.md)) |
| `gherkin` | `.feature` | Gherkin feature (Given / When / Then step list) |

| Option | Effect |
| --- | --- |
| `--to <target>` | required: one of the targets above |
| `--out <file>` | where to write. `-` prints to stdout. Default: next to the recording, with the target's suffix in place of `.saptest.json` |
| `--force` | write over a file that is there (an earlier export, perhaps edited, or a workflow). Without it the export fails and the file is kept |

It prints the path written.

## import

```sh
sap-ui-automation import <file.vbs> [--out <file>] [--name <name>] [--force]
```

Turns a script that SAP GUI's recorder wrote (Script Recording and
Playback) into a recorded test, `recorded.actor` `"person"`. Replay it
like any other. The mapping:
[Recording and replay](../guides/record-replay.md#import-a-sap-gui-recording).

| Option | Effect |
| --- | --- |
| `--out <file>` | where to write. `-` prints to stdout. Default: next to the script, `.saptest.json` in place of `.vbs` |
| `--name <name>` | the test's name. Default: the file name |
| `--force` | write over a file that is there. Without it the import fails and the file is kept |

A line it cannot map stops the import with its line number. A loop or an
`If` block is left out, and the command prints its lines (on stderr with
`--out -`). It prints the path written and the number of steps. A
password is never imported.

## checks

```sh
sap-ui-automation checks <file> [--accept all|1,3]
```

Lists the checks proposed when a person recording stopped
([Record a person](../guides/record-a-person.md#checks-proposed-at-stop)).
`--accept` adds them to the file: `all`, or their numbers. The others stay
proposed. SAP is not read, and no action is added; an accepted capture
makes the values typed after it `${var}`.

| Option | Effect |
| --- | --- |
| `--accept all\|1,3` | add these proposed checks to the file: all, or their numbers as listed |

## library

```sh
sap-ui-automation library [--open] [--dir <folder>]
```

Writes one HTML page that lists the recordings (`.saptest.json`) and
workflows (`.sap.ts`) in `SAP_RECORD_DIR` (default `./sap-tests`) and its
subfolders. For each one it shows:

- who did its steps: a person or an agent (you or the agent can start
  either kind of recording), or unknown. A workflow exported from a
  recording says it in its first line (`// Recorded by a person on …`),
  never with a name. Unknown: code written another way, or a recording or
  export made before files said;
- when, and on which system, client and transactions;
- the number of steps, and whether it writes: `wrote` when a person's step
  saved, `may write` when a step is rated `commit` or the code calls a save.
  A workflow is never `reads only`: its code can save in ways a read of it
  does not see (a popup's Yes), so with no save call found it says
  `writes: unknown`;
- the last replay (`replay`, `sap_replay`), or a workflow's last run (`test` or
  `sap_workflow_run`, the newer one), with a status badge: passed, prepared,
  failed, drift or never run. A filter next to the search box shows one status;
- a link to its trace page, and its replay and export commands, with a
  Copy button. On Windows a command must be safe in both cmd and
  PowerShell: a path with a `%`, or with one of `& | < > ^` and a `$` or
  backtick, gets no command, and the page says why.

| Option | Effect |
| --- | --- |
| `--dir <folder>` | the folder to list, in place of `SAP_RECORD_DIR` |
| `--open` | open the page in the default browser |

The page and the trace pages go to your local state folder
(`…/sap-ui-automation/library.html` and `library/`, next to the
[ledger](../concepts/safety.md#the-ledger)), never into the recordings
folder. It prints the page's path. Run it again to update the page.

A link, a folder or a file that is not a valid recording is listed as
"not read". No link is followed, and a linked folder is left out. Also left
out: `node_modules`, `sap-results` (the runner's traces) and folders whose
name starts with a dot. `sap_library` and `sap_workflow_run` take the
workflows of `SAP_RECORD_DIR` itself, not of its subfolders.

The page loads nothing from the network, and every text from a file is
shown as text.

`replay` and `sap_replay` save the last result of each recording there
(`replays/`): passed, failed or prepared (with its step), when, the system, the surface,
`SAP_WRITE`, and how many steps passed. A later failure keeps the time of
the last pass. Nothing else from the run is kept. A result is for the file
as it was: once the recording is recorded again or edited, it has no last
replay until it is replayed. A run asked to resume (`from`) or to repair
saves no result, even one that stops before its first step. The one
exception: a verify run from the PREPARED step saves passed or failed.

`test` saves the last result of each test file there too (`tests/`): passed,
failed, drift, or prepared, when, `SAP_WRITE`, and how many tests passed. A
run with `--grep`, `--update-locks`, `test.only` or a part of the projects saves none.
