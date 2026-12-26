---
name: sap-ui-automation
description: Uses SAP MCP tools to look up, check, create or change documents on live SAP screens, including VA03 order lookups, ALV lists, Fiori and Web Dynpro apps. Use for interactive SAP work or running an existing workflow with new inputs.
---

# Work in SAP through MCP

Use the tools exposed by the configured SAP server (for example, `sap-ui-automation:sap_look`). They act as the signed-in SAP user.

## Choose the task

- **Work on the current screen.** Start with `sap_look`. If the user names a transaction and the target session is clean, open it with `sap_act` and `{"do":"okcode","value":"/nVA03"}`. A command submits itself. Starting a transaction with `/n` can discard unsaved input.
- **Repeat a task.** Search `sap_library` with a few task keywords such as `sales order`. Use document numbers as run inputs. Read the required inputs and success check. Pass the chosen name, session and new values to `sap_workflow_run`, for example `{"name":"display-sales-order","session":"<id>","variables":{"order":"004711"}}`. Preserve leading zeros. Use the named outputs from a passing run. For additional details on the final screen, call `sap_look` on the same session. If no workflow fits, work interactively.
- **Save what worked.** Use the `sap-ui-workflow-authoring` skill. Read the original session’s `sap_history` with `includeSdk: true` and save the useful steps with `sap_workflow_save`. The library, save and run tools require `SAP_CODE_TOOLS=on`.
- **Record a regression test.** On a clean test session, use `sap_record` to start, perform the steps, assert the expected result and stop. Find recorded tests with `sap_record {"op":"list"}` and repeat them with `sap_replay`. These tools are listed only with `SAP_RECORD_TOOLS=on`; without them, use the CLI (`sap-ui-automation record start`, `replay`). Recorded values and saved history evidence can include what was typed.

## Read and act

Use control IDs from the current screen. Fill related fields together in `sap_act`, then press Enter once. Typing sets the value locally. Enter lets SAP validate it. Use F4 on a field to look up an unknown code.

Act on the screen returned by the action: it is the new screen, whole or what changed, so do not call `sap_look` after it. Call `sap_look` only for what the answer lacks: more rows or columns of a table (its ID with a row range or columns), a menu (ID `mbar`), or an ID it does not list (`full`). To read rows after an action, end the same `sap_act` batch with a step such as `{"do":"look","id":"GRID1","rows":"0-60"}`: it answers as `sap_look` does, in the same call. Handle the frontmost popup first. If a batch stops, check which actions ran and continue from the displayed screen. A previous error may still be visible while you type a corrected value. Check the message again after Enter. A warning an Enter raised is accepted with Enter by the server and named in the answer: check it fits the task before you save. Accept any other warning with Enter only if it fits the task. A field marked `(set by SAP)` is SAP's own default or derivation, as for any user making that entry: not your change, nor an effect to stop or ask about unless the task is about that field.

For a grid, use `sap_look` with its ID and a row range before concluding an entry is missing; `"cols":"*"` reads every column. To look up a table by its name, send `{"do":"readTable","table":"T001","where":{"LAND1":"US"},"cols":"BUKRS,BUTXT"}`: it filters and reads in SE16N in one call. A screen shows up to 120 rows of a list; past that, a `... more rows` line gives the exact `sap_look` call for the others. Interpret amounts using the session's `NUMBERS` line. If the notation is unknown, establish it before interpreting or entering an amount.

## Sessions and sign-in

When several sessions are open, use `sap_sessions` to choose the intended system, client and user. Pass the exact ID on each call when working across sessions. To open an independent transaction, send `sap_act {"newSession":"VA03","session":"<source-id>"}` (optionally with `"actions"` to run in the new session). Verify the child session before using it. If SAP reports a session limit, inspect the source and list available sessions before trying another logon.

If the intended system has no open session, use `sap_systems` and `sap_logon` when available. Otherwise ask the user to open SAP. If sign-in requires attention, relay SAP's message and let the user handle credentials.

## Writes and recovery

Follow the user's configured write mode. Under `off`, actions that may write are refused and the refusal names the control the user presses. Where it says stop, ask them to press it, say what you prepared, stay on the screen, and look again after they say it is done. Otherwise do what it says instead (another tab, Back, Display, close the popup) and go on with the reads of the task. Under `on`, the default, they run: perform only the change the user requested. If the task's words match two entries (two storage locations with the same name), ask the user which before you save; do not pick one. A value SAP proposes is not open. For a requested save, use `sap_act` with `{"do":"key","key":"Save"}` and report the resulting document number or SAP message.

After a refusal or timeout, inspect the outcome before retrying. A submitted write may still finish. Report any unsaved edits or lock, respect the write setting, and discard only input you own or the user authorized you to discard.
