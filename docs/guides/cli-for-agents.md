---
title: "SAP from the command line for coding agents"
description: "The sap-ui-automation command gives coding agents without MCP the same SAP tools: look, act, sessions, with the screen kept in a file until it is needed."
---

# CLI for coding agents

The agent CLI, `sap-ui-automation`, gives coding agents that can run shell commands
(Claude Code, Codex, Cursor) the same tools as shell commands: the agent
runs `sap-ui-automation look`, reads a short answer, and opens the screen file only
when it needs it. This
keeps screens out of the conversation until they matter, and works in
agents that have no MCP support.

## Set up

```sh
npm install -g sap-ui-automation             # puts sap-ui-automation on the PATH
sap-ui-automation install --skills --target all        # in your project: the skills for Claude Code, Codex and Cursor
sap-ui-automation sessions                             # what it finds now
```

`npx -y sap-ui-automation setup` installs the skills for your user instead,
in every coding agent it finds ([setup](../reference/cli.md#setup)). Then open SAP (for Web GUI and Fiori: log on in
the Chrome window it opens, see [Chrome](chrome.md)) and ask your agent to
work in it with `sap-ui-automation`. Without a global install, every command also
runs as `npx -y sap-ui-automation <command>`.

## Commands

With no arguments, `sap-ui-automation` serves MCP over stdio.

| Command | Does | Same as |
| --- | --- | --- |
| `sap-ui-automation sessions` | lists the SAP sessions open now | `sap_sessions` |
| `sap-ui-automation new-session VA03 --session <source-id>` | opens a second SAP GUI or Web GUI session and returns both IDs for use with `--session` | `sap_act` with `newSession` |
| `sap-ui-automation use <ref>` | makes a session the active one | `sap_use` |
| `sap-ui-automation look [--full] [--diff] [--id <id> [--rows 0-50] [--cols A,B]] [--query <text>] [--print]` | writes the screen to a file and prints a few short lines (where the screen is, the status bar) and the file's path (`--print` prints the screen) | `sap_look` |
| `sap-ui-automation act '<json>' [--full]` | runs one action ([actions](../reference/actions.md)) | `sap_act` |
| `sap-ui-automation act '[<json>, ...]' [--full]` | runs one screen's actions in one call | `sap_act` with `actions` |
| `sap-ui-automation act set <id> <value>`, `press <id>`, `key <n>`, `okcode <cmd>`, `select <id>`, `check <id> [true\|false]`, `combo <id> [key]`, `f4 <id>`, `dblclick <id>`, `scroll <id> <to>`, `open <intent>` | shorthand for one action | `sap_act` |
| `sap-ui-automation okcode <cmd>` | same as `act okcode <cmd>`: it submits, no Enter after it | `sap_act` |
| `sap-ui-automation open <intent>` | same as `act open <intent>`: a Fiori app, e.g. `'#SalesOrder-manage'`, or a Web Dynpro app by its name, e.g. `/SCMTMS/FRE_ORDER` | `sap_act` |
| `sap-ui-automation screenshot` | writes a PNG of the window or tab | `sap_screenshot` |
| `sap-ui-automation pick [<label or id>]` | the control with the cursor (or the one named): its id, its locator and SDK lines with its value now, to paste into a test. Reads only | |
| `sap-ui-automation record <op> ['<json>']` | `start <name>`, `assert '{"check":"status","contains":"saved"}'`, `stop`, `list`, ... | `sap_record` |
| `sap-ui-automation record start --person [name]` | records what the user does by hand in the Web GUI tab or the SAP GUI window, until `record stop` ([Record a person](record-a-person.md)) | `sap_record` with `watch` |
| `sap-ui-automation daemon status\|stop` | the background process that keeps the session attached between commands | |

`act`, `okcode` and `open` print the whole answer, as `sap_act` gives it
(the notes, then the lines that changed or the new screen); `look` prints
a short summary. Each also prints the path of a file that holds the whole
answer.
`look`, `act`, `okcode`, `open`, `new-session`, `screenshot`, `pick` and `record` take `--session <ref>`. Exit codes:
0 done, 1 error or refused, 2 usage.

| Variable | Default | Meaning |
| --- | --- | --- |
| `SAP_CLI_DIR` | `.sap-gui/screens` | where answers and screens are written |
| `SAP_CLI_IDLE` | `30` | minutes without a command before the daemon exits |
| `SAP_CLI_SESSION` | one daemon per directory | a name: one daemon for every directory that sets it |
| `SAP_CLI_AGENT` | none: one shared active session | a name for one agent: its own active session and list numbers ([below](#several-agents-in-one-directory)) |

### Several actions in one call

A JSON list in place of one action sends the list as `actions`: up to 20
actions, run in order, with one answer.

```sh
sap-ui-automation act '[{"do":"set","id":"ctxtVBAK-VKORG","value":"1000"},{"do":"set","id":"ctxtVBAK-VTWEG","value":"10"},{"do":"key","key":0}]'
```

Quote the list as one argument. Each entry is an action, and may add
`expect`, `show` and `unseen` ([Several actions in one call](../concepts/actions.md#several-actions-in-one-call)).
The printed summary starts with the `Ran k of n actions.` line, which says
why the batch stopped when it did. The exit codes are the same: a batch
that stops at a popup or a status message exits 0, one where an action
failed or was refused exits 1.

The daemon keeps the `SAP_*` settings it started with. A later command with
different settings is refused: run `sap-ui-automation daemon stop` first.
It also keeps the version it started with: after an upgrade, run
`sap-ui-automation daemon stop`.

The same settings apply as for the MCP server, read from the shell the
command runs in, not from the server's entry (`setup --read-only` leaves
the CLI's writes on): writes run unless `SAP_WRITE=off`, and with
`SAP_WRITE_SYSTEMS` only on its systems
([configuration](../reference/configuration.md)). The CLI
asks nothing itself: your approval of each command is the only question
before a write. The settings are yours: the bundled skill tells the agent
never to set `SAP_*` itself (the [test agents](test-agents.md) only lower
it, with `SAP_WRITE=off`), but an agent with a shell could put
`SAP_WRITE=on` (or an empty `SAP_WRITE_SYSTEMS=`) in front of a command, and only your command approval stops
that ([Security](../security.md#what-the-agent-can-do)).

### Commands at the same time

Commands sent at once to one daemon (two terminals, or an agent's parallel
calls) overlap when they work in different Web GUI, Fiori or Web Dynpro
sessions. Commands on one session run one after the other, in the order
they came. Commands on SAP GUI sessions take turns, by scripting and by
DIAG alike: they share one keyboard and mouse.

A command that names no session waits for the commands before it, because
a `use` or `new-session` among them moves the active session; the commands
sent after it wait with it. Otherwise a command that names its session by
id or list number (`--session chrome:2`) starts at once.

### Several agents in one directory

Agents in one directory share one daemon, and without a name they share one
active session: a `use` sent by one moves where the other's bare `look` and
`act` go. Give each agent a name where it starts, so that every command it
runs carries it:

```sh
SAP_CLI_AGENT=orders claude     # first terminal
SAP_CLI_AGENT=billing codex     # second terminal
```

A subagent shares its parent's environment: put its own name before each of
its commands instead (`SAP_CLI_AGENT=check sap-ui-automation look`).

- Each agent has its own active session. Its `use` and `new-session` move
  only that one, and its commands that name no session go there. An agent
  that has not chosen one starts on the shared active session and keeps it.
- Its list numbers are those of its own last `sessions` list.
- Its commands that name no session wait only for its own commands before
  them, and the commands after them that wait too are its own: two agents'
  commands run at the same time (SAP GUI sessions still take turns).
- A recording holds only the actions of whoever started it: one agent, or
  the commands without a name. Anyone else's action in the recorded session
  is refused, and so is their `record stop` or `note`; they may still look
  there. If the agent that started it is gone, `sap-ui-automation daemon
  stop` ends the recording (saved, marked incomplete).
- Apart from a recording, nothing is held for an agent: another agent can
  work in the same session by naming it, and their calls there take turns.
  An agent that stops sending commands keeps nothing but the name of its
  active session, until the daemon exits (`SAP_CLI_IDLE` minutes after the
  last command of anyone, or `daemon stop`). When that session closes, the
  agent is back on the shared active session.

When no command sets `SAP_CLI_AGENT`, everything works as before. The name
is for agents that cooperate, not a security boundary: every command runs
under the same settings and guard. A daemon started by an older version
does not know the name: an agent's command is refused until you run
`sap-ui-automation daemon stop`.

## Teaching the agent

`sap-ui-automation install --skills` copies the bundled skills, among them
[`sap-ui-automation`](https://github.com/DidroAI/sap-ui-mcp/blob/main/plugin/skills/sap-ui-automation/SKILL.md)
and a `sap-ui-automation-cli` skill on driving SAP through these commands, into the
agent's folder: `.claude/skills` (Claude), `.agents/skills` (Codex) or
`.cursor/rules/<name>.mdc` (Cursor), chosen with
`--target claude|codex|cursor|all` (default `claude`); `--global` uses `~/.claude/skills` and
`~/.agents/skills` instead. `setup` installs them for the user as well. `sap-ui-automation init` does this as part of setting a project
up. For Claude Code, the [test agents](test-agents.md) go to
`.claude/agents` as subagents, not skills. The skill tells the agent
how SAP screens behave: fields take effect on Enter, popups come first,
value help instead of guessed codes, and never work around the write
setting.

## MCP or CLI?

Use MCP when the client supports it: the answers arrive as tool results and
the client can ask you before each `sap_act`. Use the CLI when the agent has
only a shell, or when you want the agent to write SDK scripts and tests
from what it did (while a recording is on, every action also prints its
SDK line, see [Writing tests](sdk-tests.md)).
