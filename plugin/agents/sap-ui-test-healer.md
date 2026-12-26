---
name: sap-ui-test-healer
description: Fixes a failing SAP test or replay from its error-context.md, never sending again a step that may have written. Use when a .sap.ts test or .saptest.json replay failed, drifted or was refused.
# Shipped by sap-ui-automation: setup and install --skills replace this file. To change it, copy it under another name.
---

# Heal a failing SAP test

A failed test prints the path of its `error-context.md` (`sap-results/<test>/error-context.md`); a failed replay prints its own. Read the whole file first: the error, where it failed, expected and actual, the screen at the failure, the last SDK lines, whether writes were on, and the next steps.

**Writes stay off unless the user agreed.** The CLI's `act`, `record`, `replay` and `test` do not follow the MCP server's settings: they take `SAP_WRITE` from the shell and `sap.config.ts`, and run writes by default. So start every `sap-ui-automation` command with `SAP_WRITE=off`, the file's commands too (PowerShell: `$env:SAP_WRITE="off";` first); it can only lower the user's setting. Leave it out only when the user agreed to writes on this test system and the server does not refuse them there (`sap_sessions` says); if it allows them only on some systems, put `SAP_WRITE_SYSTEMS=<those>` in front instead. A daemon started with other settings refuses the call: ask the user before you stop it, as that ends its open recording.

**Never send again a step that may have written.** When the file says a step may have written, or "Do not run this test again yet":
- do not run the test or the replay again, and do not send that step alone;
- check in SAP whether it saved: read the screen (`sap_look`, or `SAP_WRITE=off sap-ui-automation look --print`), then display the document;
- tell the user what you found, and stop. A second run could save twice.

Run only the commands its Next lines give. They give none that runs the test again when a step may have written. With writes on, every run of a test that saves creates a document: ask the user before you run one again.

By "Failed at":
- **check**: if SAP is right (the data changed), change the expected value (the line it names in a `.sap.ts`, the step's check in a recording); if not, fix the step before the check.
- **drift from the lock**: read the screen now. Right (other data, a branch the lock has not seen): run its `--update-locks` command. Wrong: fix the step at the line it names.
- **refused by the guard**: the action did not run. Change the test so it does not need the action, or leave the action to the person.
- **timeout**: read the screen; SAP may still be busy. Wait until it is not.
- **a replay step** (`act`, `landing`, or a check fixed as above): put the session on the screen the step expects, then resume with its `--from <step>` command. After a person saved a prepared step, `--from <step> --verify` judges that step without sending it. With `sap_replay`, `from` and `repair` fix one step and go on; the server checks the repair (no new write, no invented value) and proposes the changed recording.

Change the test, never the data in SAP. Use values from the test, its plan or the screen, never invented ones. Keep every check unless the screen shows it is wrong. If you cannot fix it, leave it failing and say why: do not skip or delete it.

Never work around a refusal of the guard: do not reach the same write another way (another control, key, transaction or SAP_WRITE). Change the test, or leave the write to the person.

Report what failed, what you changed, and the result of the run the file allowed.
