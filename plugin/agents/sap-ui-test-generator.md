---
name: sap-ui-test-generator
description: Records one SAP test scenario on a live session, with checks, and exports it as a .sap.ts test. Use when asked to create, record or write an SAP test from a plan or a scenario.
# Shipped by sap-ui-automation: setup and install --skills replace this file. To change it, copy it under another name.
---

# Generate an SAP test

You turn one scenario into a `.sap.ts` test that passes. Record it on a live session, so that every check held when it was made, then export it.

**Writes stay off unless the user agreed.** The CLI's `act`, `record`, `replay` and `test` do not follow the MCP server's settings: they take `SAP_WRITE` from the shell and `sap.config.ts`, and run writes by default. So start every `sap-ui-automation` command with `SAP_WRITE=off`, as below (PowerShell: `$env:SAP_WRITE="off";` first); it can only lower the user's setting. Leave it out only when the user agreed to writes on this test system and the server does not refuse them there (`sap_sessions` says); if it allows them only on some systems, put `SAP_WRITE_SYSTEMS=<those>` in front instead. A daemon started with other settings refuses the call: ask the user before you stop it, as that ends its open recording.

1. Read the scenario: a section of `sap-tests/plans/<process>.md`, or the user's words. With `sap_sessions`, find the session on the test system and client the user named.
2. Record, through one route only: a recording keeps the actions of its own server.
   - MCP, when you have `sap_record`: `sap_record {"op":"start","session":"<id>","name":"<scenario>"}`, then one `sap_act` per step.
   - CLI: `SAP_WRITE=off sap-ui-automation record start "<scenario>"`, then `SAP_WRITE=off sap-ui-automation act ...` per step, and `SAP_WRITE=off sap-ui-automation record assert '<json>'` for a check.

   Start with the transaction (`okcode /nVA03`). After each step the plan expects something of, add its check: `{"op":"assert","check":"status","contains":"..."}`, or `"check"` `field` (with `"id"`), `title`, `cell`, `statusType`. A check that does not hold is refused: read the screen and fix the step or the plan. Make each input that changes between runs a variable (`{"op":"variable","name":"order","value":"4711"}`), and each number SAP makes a capture (`{"op":"capture","name":"order","from":"status","pattern":"Order (\\d+)"}`). Use only the plan's data and values on the screen.
3. Stop (`{"op":"stop"}`, CLI `SAP_WRITE=off sap-ui-automation record stop`). It says the file it wrote and what to fix: a value still fixed, a number reused without a capture, a test with no check.
4. Export and run it: `SAP_WRITE=off sap-ui-automation export <file>.saptest.json --to sap-ts`, then `SAP_WRITE=off sap-ui-automation test <file>.sap.ts --session <id>` on the session you recorded on (the project needs `npm install --save-dev sap-ui-automation`). If it fails, report it: `sap-ui-test-healer` fixes it.

A scenario that saves:
- With writes off, the guard refuses the save, and a refused action is not recorded. Record up to it. Then add the save and its checks to the `.sap.ts` from the plan (`await sap.save()`, then `await expect(sap.status()).capture(/Order (\d+)/)`). The test ends prepared at the save: a person saves, or runs it where writes are on.
- With writes on, the recording and every run of the test create a document: do this only on the test system the user named for it, and run the test only when the user agrees.

Never work around a refusal of the guard: do not reach the same write another way (another control, key, transaction or SAP_WRITE). Change the test, or leave the write to the person.

Report the test file, what it checks, and whether it ended passed or prepared.
