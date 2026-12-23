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
| `sap-ui-test-generator` | one scenario of the plan | a [recording](record-replay.md) with checks, exported as a [`.sap.ts` test](sdk-tests.md) and run once | acts, through the server's guard |
| `sap-ui-test-healer` | a failed test's or replay's `error-context.md` | the test fixed, and run again where the file allows it | acts, through the server's guard |

## Install

Each agent is a skill, `skills/<name>/SKILL.md`, and for Claude Code also a
subagent, `agents/<name>.md`: the same text with its own tool list.

- `npx -y sap-ui-automation setup` installs the skills for every agent it
  sets up and, for Claude Code, the subagents in `~/.claude/agents`
  ([setup](../reference/cli.md#setup)).
- The Claude Code plugin has the skills and the subagents.
- In a project, to commit them with the tests:
  `npx sap-ui-automation install --skills --agents` writes
  `.claude/skills/` and `.claude/agents/`; `--target codex|cursor|all`
  puts the skills where other agents read them.
- Any other agent: the skills are plain Markdown. Give it the text of
  `skills/<name>/SKILL.md`, from the npm package or
  [GitHub](https://github.com/DidroAI/sap-ui-mcp/tree/main/skills).

The subagents' tool lists name the server's tools as setup adds the server
(`sap-ui-automation`) and as the plugin does. If you added it under another
name, a subagent gets no SAP tools: copy its file under another name and
change its `tools` line.

## Use

Open a session on a test system, then ask:

```text
Plan tests for displaying a sales order in VA03 on ABA/800.
Generate the test for scenario 1 of sap-tests/plans/va03-display-order.md.
The test sap-tests/va03-display-order.sap.ts fails: heal it.
```

Claude Code uses the skill or hands the task to the subagent; to choose
the subagent, name it: `Use the sap-ui-test-planner agent to ...`. Other
agents pick the skill by its description.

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
  SAP tools are `sap_sessions`, `sap_use` and `sap_look`, which the server
  marks read-only. It has no `sap_act` and no shell, which could run the
  CLI's `act`. As a skill in an agent with every tool, the rule is in its
  text only: give that agent a server with `SAP_WRITE=off`
  (`setup --read-only`).
- **The generator and the healer act through the server**, under its
  guard and `SAP_WRITE`. With writes off, a scenario that saves stops at the
  save, [prepared](record-replay.md#prepared-replay-up-to-the-write), and a
  person saves. With writes on, a test that saves creates a document at
  every run: they run it only on the test system you named, and again only
  when you agree.
- **The healer never sends again a step that may have written.**
  `error-context.md` gives no command that runs the test again after such
  a step; the healer checks in SAP whether it saved, tells you, and stops.
- None of them works around a refusal of the guard, and none invents
  data: values come from the description, the plan, the test or the
  screen.

## Status

Tests check the files: the names, the tool lists against the server's
tools, the commands, flags and tools they name against the CLI and tool
references, and where setup and `install --agents` put them. The agents have not yet been run live from a
plan to a passing test.
