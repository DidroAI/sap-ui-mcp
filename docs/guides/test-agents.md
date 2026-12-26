---
title: "Test agents: plan, generate and heal SAP tests with a coding agent"
description: "Three agents for Claude Code, Codex and other coding agents: a planner writes a test plan from a process description, a generator records a scenario as a .sap.ts test, a healer fixes a failing test from its error-context.md."
---

# Test agents

Three agents take a coding agent from a description of an SAP process to
passing tests, as Playwright's test agents do for web apps:

| Agent | Takes | Gives | In SAP |
| --- | --- | --- | --- |
| `sap-ui-test-planner` | a process description, a ticket, a Cloud ALM test case | `sap-tests/plans/<process>.md`: scenarios, positive and negative, each with its data, steps, expected results and the step that writes | reads the screen only |
| `sap-ui-test-generator` | one scenario of the plan | a [recording](record-replay.md) with checks, exported as a [`.sap.ts` test](sdk-tests.md) and run once | acts, with writes off unless you agreed |
| `sap-ui-test-healer` | a failed test's or replay's `error-context.md` | the test fixed, and run again where the file allows it | acts, with writes off unless you agreed |

## Install

Each agent is one file, `plugin/agents/<name>.md`. Claude Code gets it as a
subagent only, so each agent is listed once; the other agents get it as a
skill made from the same file (its name, description and text, without the
planner's tool list).

- `npx -y sap-ui-automation setup` installs them for every agent it sets
  up: for Claude Code as subagents in `~/.claude/agents`, for the others as
  skills ([setup](../reference/cli.md#setup)).
- The Claude Code plugin has them as subagents. With both the plugin and
  setup, Claude Code lists each twice (once as
  `sap-ui-automation:<name>`): with the plugin, leave Claude Code out of
  setup (`setup --agent <the others>`).
- In a project, to commit them with the tests:
  `npx sap-ui-automation install --skills` writes the subagents to
  `.claude/agents/` (a file of the same name that is not this package's,
  or a link, is left as it is); `--target codex|cursor|all` puts the
  skills where other agents read them.
- Any other agent: the files are plain Markdown. Give it the text of
  `plugin/agents/<name>.md`, from the npm package or
  [GitHub](https://github.com/DidroAI/sap-ui-mcp/tree/main/plugin/agents).

The planner's tool list names the server's tools as setup adds the server
(`sap-ui-automation`) and as the plugin does. If you added it under another
name, the planner gets no SAP tools: copy its file under another name and
change its `tools` line. The generator and the healer have every tool of
the conversation.

## Use

Open a session on a test system, then ask:

```text
Plan tests for displaying a sales order in VA03 on ABA/800.
Generate the test for scenario 1 of sap-tests/plans/va03-display-order.md.
The test sap-tests/va03-display-order.sap.ts fails: heal it.
```

Claude Code hands the task to the subagent; to be sure, name it:
`Use the sap-ui-test-planner agent to ...`. Other agents pick the skill by
its description.

- The planner writes only what the description or the screen gives, and
  lists the rest under Open questions. A scenario says which step writes.
- The generator records through one route, the MCP tools or the CLI, adds
  a check after each step the plan expects something of, makes inputs
  variables and new numbers captures, and exports the recording with
  `export --to sap-ts`.
- The healer reads `error-context.md` and does what its Next lines say: it
  changes an expected value, fixes a step, or updates the lock when the
  screen is right.

## What keeps them safe

- **The planner sends SAP nothing.** As a Claude Code subagent its only
  SAP tools are `sap_sessions` and `sap_look`, which the server marks
  read-only. It has no `sap_act`, no `sap_use` (which would move the
  session of the agent that called it) and no shell, which could run the
  CLI's `act`. In other agents it is a skill, run with every tool of the
  conversation: there the rule is in its text only.
- **The CLI and `sap-ui-automation test` do not follow the MCP server's
  settings.** `setup --read-only` sets `SAP_WRITE=off` in the server's
  entry only. The CLI's `act`, `record`, `replay` and `test` take
  `SAP_WRITE` and `SAP_WRITE_SYSTEMS` from the shell they run in, and the
  test runner from `sap.config.ts` as well: with neither, writes run. The
  generator and the healer act and run tests from the shell, so they put
  `SAP_WRITE=off` in front of every command, unless you agreed to writes
  on that test system and the server allows them there. That is their
  text, not a check: to hold it without the agent, start the agent from a
  shell with `SAP_WRITE=off`, or keep `write: "off"` in `sap.config.ts`
  (`init` writes it).
- **With writes off**, a scenario that saves stops at the save,
  [prepared](record-replay.md#prepared-replay-up-to-the-write), and a
  person saves. With writes on, a test that saves creates a document at
  every run: they run it only on the test system you named, and again only
  when you agree.
- **The healer never sends again a step that may have written.**
  `error-context.md` gives no command that runs the test again after such
  a step; the healer checks in SAP whether it saved, tells you, and stops.

The rest are rules in the agents' text, not checks: none works around a
refusal of the guard, and none invents data. Nothing compares a healed
`.sap.ts` with its recording: the guard judges each action when the test
runs, so with writes off a save the healer added is refused, but a value
it made up is typed. A repair through `sap_replay` (`repair`) is checked:
no new write, no invented value.

## Status

Tests check the files: the names, the planner's tool list against the
server's tools, the commands, flags and tools they name against the CLI and
tool references, and where setup and `install --skills` put them: Claude
Code gets each agent once, as a subagent, and the other agents get the
skills. On a fake
SAP, the generator's commands as written, with no `SAP_WRITE` in the shell
and no `sap.config.ts`, end prepared at a save. The agents have not yet
been run live from a plan to a passing test.
