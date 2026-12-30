---
title: "Record an agent's SAP run and replay it as a test"
description: "Keep an agent's SAP run as a test file, replay it with no model, and export it as a Cloud ALM test case or an SAP GUI script."
---

# Recording and replay

How do you turn an agent's run in SAP into a repeatable test? Record it
with `sap_record`, then run it again with no model with `sap_replay` or
`sap-ui-automation replay`.
Every `sap_act` is already a small, exact instruction: a JSON action on an
SAP control id. Recording keeps those instructions, with what the screen
showed after each one, in one file. `replay` runs the file again;
`export` writes it in formats test teams already use.

```
agent run ──record──▶ <name>.saptest.json ──replay──▶ pass / fail per step
                              │
                              └──export──▶ Cloud ALM test case · SAP GUI script (VBS)
                                           Playwright spec · Gherkin feature
```

The agent's tools for this, `sap_record`, `sap_replay` and `sap_history`,
are listed only with `SAP_RECORD_TOOLS=on` in the server's settings
([Configuration](../reference/configuration.md#recording-and-files)). The
CLI's `record` and `replay` work without it.

To record what a person does by hand in Web GUI or SAP GUI for Windows
instead of an agent: [Record a person](record-a-person.md).

Record and replay have been run against real systems, read-only, on Web
GUI and on SAP GUI for Windows, by scripting and by the [network
reader](network-reader.md#record-and-replay); a replay that writes, on Web
GUI only ([What was checked](../concepts/recording.md#what-was-checked)).
On Fiori, record and replay are in progress for 1.0: the live run of
2026-12-21 failed for 2 of 3 apps. Recorded again after the fixes, the
three apps passed in a new session and on another day (2026-12-22), the
freestyle one without its tree-table toggle, and a person's recording
stopped at its write (2026-12-24), read-only, on builds before 0.9.0
([Fiori runs](../concepts/recording.md#fiori-2026-12-21-to-2026-12-24)). On
2026-12-26, build `e7104298`, those files passed again, three of four more
apps passed in a new session, and a person's recordings made in the app
and from its tile passed in a new session; what a person's recording does
not hold yet is listed there
([Fiori, 2026-12-26](../concepts/recording.md#fiori-2026-12-26)). Exports other than `sap-ts` and
`playwright` are format only, not run. The dated status by method and
export: [Capabilities by method](../reference/capabilities.md#recording-and-replay). For a first
recording step by step, read-only, follow the [tutorial](../getting-started/tutorial.md).

::: warning Recordings hold typed values
A recording holds every value that was typed, as it was typed, and the
status bar and titles of the screens. Passwords cannot be typed through this
server at all, but business data can. Treat recordings like the system's
data: keep them where that data may be kept, and review them before you
commit or share them.
:::

## Record a run

Ask the agent to record, or call the tool yourself. Use a dedicated test session for recording and replay. Verify the system, client
and session id first. Replace `<test-session-id>` with that exact id in the calls below. The transaction command discards any unsaved input.

```
sap_record {"op":"start","session":"<test-session-id>","name":"VA03 display order"}
sap_act    {"session":"<test-session-id>","do":"okcode","value":"/nVA03"}
sap_act    {"session":"<test-session-id>","do":"set","id":"ctxtVBAK-VBELN","value":"19097"}
sap_act    {"session":"<test-session-id>","do":"key","key":0}
sap_record {"op":"stop"}
```

- From `start` on, every `sap_act` that works on that session is a step. An
  action that failed or was refused is not recorded.
- `{"op":"undo"}` drops the last step from the recording. SAP is not
  undone.
- `{"op":"status"}` shows the steps so far, and `{"op":"help"}` every op
  with an example.
- While recording, each `sap_act` answer has a `code:` line: the
  [SDK](sdk-tests.md) call that repeats the action. Each action of a batch
  (`actions`) is its own step.
- `stop` writes `va03-display-order.saptest.json` in the recordings
  directory and gives hints: typed values that are still fixed, a document
  number reused without a capture, a test with no check.
- Recordings go to `SAP_RECORD_DIR` (default `./sap-tests` in the server's
  working directory). The tools take a name, never a path.
- `SAP_RECORD=on` records every session from its first action, without
  `start`: a trace of whatever the agent did, to sort out afterwards.

## Add checks, variables and captures

A test needs checks: what must be true after a step. Mark them on the
screen they are about, right after the step:

```
sap_record {"op":"assert","session":"<test-session-id>","check":"field","id":"txtVBAK-NETWR","equals":"2.500,00"}
sap_record {"op":"assert","session":"<test-session-id>","check":"status","contains":"has been saved"}
sap_record {"op":"assert","session":"<test-session-id>","check":"title","contains":"Overview"}
```

`check` is `status`, `field`, `title`, `transaction` or `text` (anywhere on
the screen). `visible`, `editable` and `checked` are `"true"` or `"false"` for
a control, `statusType` is the message type (`S`, `I`, `W`, `E`, `A`), and
`cell` is one cell of a grid or table:

```
sap_record {"op":"assert","session":"<test-session-id>","check":"cell","id":"cntlGRID1/shell","row":{"VBELN":"4711"},"col":"NETWR","equals":"2.500,00"}
```

`"row"` can also be the row's number now: the recording keeps the cells that
name it. Steps on a row do the same, so a replay finds the row after sorting
or new lines, and fails when no row or several rows match
([how](../concepts/recording.md#rows-of-a-grid-or-table)).

The value is `equals`, `contains` or `matches` (a regular
expression). A check on a control without one of them takes what it is now.
A check is tried at once and refused if it does not hold, so a recording
cannot contain a check that was false when it was made.

Values that change between runs become variables:

```
sap_record {"op":"variable","name":"order","value":"19097"}
```

The value is replaced by `${order}` wherever it stands alone: in what was
typed, in what is expected, in the recorded status bar and titles.

A value SAP makes at a step (a new document number) is a capture: read from
the screen at every replay and used by the steps after it.

```
sap_record {"op":"capture","session":"<test-session-id>","name":"order","from":"status","pattern":"Order (\\d+)"}
```

`{"op":"note","text":"Open the order"}` says what the last step is for; the
exports use it.

## Replay

From the command line:

```sh
sap-ui-automation replay sap-tests/va03-display-order.saptest.json --var order=4711
```

From the agent:

```
sap_replay {"session":"<test-session-id>","name":"VA03 display order","variables":{"order":"4711"}}
```

- Replay runs on a session you have open. It never logs on.
- It uses no model: the same actions on the same ids, through the same
  driver and **the same guard** as `sap_act`. `SAP_WRITE`, the system list
  and the transaction lists apply to every step.
- A step that may write runs under `SAP_WRITE=on`, the default. Under `off`
  the replay stops there, **PREPARED** ([below](#prepared-replay-up-to-the-write)).
- Each step checks that SAP showed no error, that the screen is the recorded
  one, and that every check and capture holds. The first failing step stops
  the run, and the result shows the screen there.
- A popup that only informs, which the recording does not have, is
  confirmed and noted (`PASS ... WITH NOTES`). A question, or a screen that
  offers a choice (availability control), fails the step.

Options:

| Command line | `sap_replay` | Effect |
| --- | --- | --- |
| `--var name=value` | `"variables"` | another value for a variable |
| `--loose` | `"screens":"loose"` | another screen number than recorded is a note, not a failure |
| `--continue` | `"choices":"continue"` | press the neutral Continue on a choice the recording does not have |
| `--stay` | (always) | stay on the failing screen; the command line otherwise leaves with `/n` |
| `--json` | `"format":"json"` | the result as data |
| `--junit <file>` | | JUnit XML, one case per step |
| `--until-write` | | exit code 0 for a PREPARED run (still not a pass), when every file ran |
| `--verify` | `"from"` + `"verify"` | after the person saved: go on from the PREPARED step ([below](#prepared-replay-up-to-the-write)) |
| `--from <step>` | `"from"` | start at this step, on the screen as it is; with `--verify`, the step the person did |
| `--session <ref>` | `"session"` | the session to run on |
| several files | | run in order on one session, handing variables on |
| | `"from"`, `"repair"` | resume at a failed step with a repair ([below](#repairing-one-step-and-going-on)) |

Every flag: [CLI commands](../reference/cli.md#replay). Every parameter:
[MCP tools](../reference/tools.md#sap-replay).

## When a replay fails

The first failing step stops the run; the steps after it are reported as
skipped. The result names the step, the phase it failed in, the reason,
and shows the screen there in the compact view (without the logon user
of its header, as the screens a trace keeps):

| Phase | Means | Look at |
| --- | --- | --- |
| `act` | the action itself failed: a control that is not on the screen, a closed field | the screen: did SAP show another screen or a popup first? |
| `landing` | SAP showed an error or an abort, or the step landed on another screen than recorded | the status bar line and the screen header |
| `check` | the screen is the recorded one, but a check or a capture did not hold | the value on the screen against the check; often test data (a variable) |
| `refused` | the guard refused the step: a transaction outside the lists, an action it cannot judge | the reason; never work around it |

`sap_replay` stays on the failing screen, because the agent will want to
look; the command line leaves the transaction with `/n` unless `--stay`
(on Fiori it closes the popups and opens the launchpad's home page).

When SAP has not answered a step after 15 s, the step fails (`landing`) and
says that whether it saved is not known: nothing is sent after it, `/n`
neither. The same when SAP's answer was lost on the connection (DIAG method).
An action whose screen changed right before it was sent fails too
(`act`), and says that nothing was sent.
A replay that failed on a step that writes may have written already: look
at the document before you replay again. A step that changed a Fiori draft,
or a Fiori object page open for edit, counts as one that writes here. The
[tutorial](../getting-started/tutorial.md#_6-replay-on-another-order-and-read-the-failure) reads a
failed check and a failed landing line by line.

## PREPARED: replay up to the write

Under `SAP_WRITE=off` a recording that saves cannot pass: the guard refuses
the save, as for `sap_act`. The replay then runs every step before the
save, stops at it and ends **PREPARED**:

```text
PREPARED  Create order  on webgui ABA/800  (4/8 steps, 3.1 s)
Stopped before the write at step 5: writes are off, so it was not sent, and the session stays on its screen. Not a pass. Left to the person: press "Save (Ctrl+S)". Once it is saved, verify the rest: replay from step 5 with "verify" and the same variables (CLI: --verify).
```

- The session stays on the save screen with the input in it: no `/n`.
  The person checks the input and saves.
- PREPARED is never a pass. The receipt says `prepared` with the step, and
  the last pass stays as it was. The command line exits with 1, as for a
  failure, unless you pass `--until-write`. In JUnit the step is a failure,
  or a skipped case with `--until-write`.
- After the save, verify the rest. On the command line, run
  `replay <file> --verify`: the PREPARED step comes from the receipt, or
  you give it with `--from <step>`. With `sap_replay`, give `"from"` and
  `"verify": true`. The PREPARED step is not sent again. Its screen, its
  checks and its captures (the new document number) are judged, and the
  steps after it run as recorded. The screen alone does not show a save
  (Back leads there too), nor does a title, transaction, field, visible or
  editable check, or a capture from the title or a field, which holds there
  too: the step needs a status check or a capture from the status bar of
  its own, or SAP must show the success message it showed when recorded
  (numbers may differ). Otherwise the step fails and the
  receipt stays `prepared`. Verify on the system, client and surface of the
  PREPARED run: on another one it is refused, and says both. The receipt is `passed` only after this verify
  run passes.
- A verify run that fails stays on the screen, as `--from` does: no `/n`.
  Run before the save, it says `not saved yet`: save, then verify again.
- Give the same `--var` values again: the receipt keeps no values.
  `sap_replay` keeps the variables of each recording's last run on each
  session in the server, and a `"from"` without `"variables"` on that
  session goes on with them.
- Only a write is PREPARED: a step the recording marked as a write, or in
  a person recording a write the server knows. And only when the guard
  refuses it because writes are off. Every other refusal fails the step:
  the transaction lists, the system list, an action the server cannot
  judge, an agent's step recorded as navigation that is judged a write now.
- The guard does not change. The replay never sends the write, and a verify
  run stops at the next write in the same way.

`sap-ui-automation test` does the same for code tests: a test the guard
stops at a write is `prepared`, not passed and not retried, with exit code
1 unless `--until-write`. Its afterEach hooks and the later tests that may
use its session are not run, so its screen stays for the person
([Reset](../reference/test-runner.md#reset)). With `--until-write` (CI,
where nobody saves) they run, and the next reset drops the input.

### Repairing one step and going on

A replay that fails says where the step failed (`failed (act)`, `(landing)`,
`(check)`, `(refused)`) and leaves the session on that screen. Whoever ran
it can hand back a repair for that one step and let the replay go on:

```json
{"name": "VA03 display order", "from": 3, "variables": {"order": "19126"},
 "repair": {"why": "SAP asks for the company code first",
            "actions": [{"do": "set", "id": "ctxtBKPF-BUKRS", "value": "1000"}, {"do": "key", "key": 0}],
            "place": "after"}}
```

`from` resumes at that step on the screen as it is. Without `variables` it
goes on with the variables the last run of that recording on that session
(and system) in this server ended with, inputs and captures; when the
server has none (it restarted, or the run was on another session),
the answer asks for `variables` again, which the failed run's `Variables`
line lists. On the command line give the same `--var` values again.
`place` says how the actions relate to the recorded
action: `before` (do them, then the recorded action runs), `instead` (they
replace it: its control has another id now), `after` (it already ran; they
complete it: a popup it raised). The other kind of repair is a capture, for
a number SAP makes anew when it saves:
`{"why": "...", "capture": {"var": "order", "from": "status", "pattern": "Order (\\d+) has been saved"}}`.

With `after`, `"earlier": [...]` names the actions an earlier try at the
same step already ran without getting it through: they are not run again,
and the proposed recording holds them before the new ones.

The server calls no model. It carries out the repair under rules the caller
cannot change ([`src/record/repair.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/record/repair.ts)):

- every action passes the guard, as in `sap_act`;
- no write the recording does not have: an action that may write is refused
  unless the recorded step is itself a write, the repair replaces or completes
  it (not `before`), and it is the only one;
- a confirmation is the write it completes: while SAP holds a warning in the
  status bar or a popup that it raised at a write (the step being repaired, or
  the step before it), Enter or a confirming button counts as that write. SAP
  saves on the Enter that acknowledges a warning raised by Save. So it is
  refused on a step that is not that write, refused `before` the recorded
  write, and with writing off the guard refuses it as a write;
- no write sent twice: a step that was sent and may have written takes no
  `before` and no `instead`. After it, a write is only what SAP still asks for
  (the warning, the popup) or a save it refused with an error, while the
  screen still shows that answer: an error an earlier repair led to is none.
  Once SAP said that it saved, whatever the guard rated the action, only a
  popup shown with that message can be answered, and an Enter SAP answered so
  is not sent again. After a `before` repair that saved, the recorded action
  is not sent.
  `sap_replay` remembers these steps for each recording and session while its
  server runs, also when the recording is edited in between or the change a
  repair proposed is written into it, and does not
  resume at or before one either, but with `verify`. After a
  restart, and on the command line (`--from`), only the answer of the failed
  run says so: check in SAP first;
- no leaving the transaction, no other app;
- no invented data: a typed value is in the recording or on the screen;
- a screen that offers a choice (availability control) is not answered;
- at most 4 actions;
- the step is still judged by the recording: the screen it led to and every
  marked check. A capture is allowed on a step that writes only, its value is
  one token of letters and digits, and with the recorded number replaced by
  the variable every check of the step must hold.

A repair that worked is in the result (`repaired:` under the step, `PASS ...
REPAIRED at step N` in the first line) with a proposed change to the test.
With `"format":"json"` the result is data: per step the outcome, the phase of
a failure and the repair; the full screen; and `proposal` (the changes in
words, the recording with them written in, and for each of its steps the
step of the replayed recording it comes from). Nothing is saved: the person
decides whether the proposed recording replaces the old one.

The first failing step stops the run; later steps are reported as skipped.
On the wrong screen or after an SAP error, the marked checks are not run:
they would only repeat the failure. The result holds, per step, pass, fail or
skipped, the time, what held, what failed and why, and **the screen at the
failure** in the compact view an agent or a person can read.

## Export

```sh
sap-ui-automation export sap-tests/va03-display-order.saptest.json --to calm
```

or `sap_record {"op":"export","name":"VA03 display order","to":"calm"}`.

| Target | File | For |
| --- | --- | --- |
| `calm` | `.calm.json` | SAP Cloud ALM manual test case |
| `vbs` | `.vbs` | SAP GUI scripting, for SAP GUI for Windows |
| `playwright` | `.spec.ts` | Playwright test for Web GUI |
| `playwright-sap` | `.psap.spec.ts` | the same with playwright-sap's `locateSID` |
| `gherkin` | `.feature` | a step list in Given / When / Then |
| `sap-ts` | `.sap.ts` | a test for `sap-ui-automation test` ([Writing tests with the SDK](sdk-tests.md)) |

The Playwright spec logs on by itself from `SAP_WEBGUI_URL` (or
`SAP_FIORI_URL`), `SAP_USER` and `SAP_PASSWORD`, and reads variables from
`SAP_VAR_<NAME>`. It is a file you run; the server never logs on. Details
of each target, and whether it was run on a real system, under
[Export targets](#export-targets).

::: warning Exported scripts run outside the guard
The VBS and Playwright exports are programs of their own. Run, they drive
SAP with your rights, outside the server's guard and outside `SAP_WRITE`,
`SAP_ALLOW_SYSTEMS` and the transaction lists; the VBS script attaches to
the first SAP GUI connection it finds, whatever its system. A recording's
text (labels, notes, typed values) becomes part of them: export only
recordings you trust, and read the script before you run it. `sap-ts`
code and `replay` go through the guard.
:::

A secret variable (a password, never in the file) is read from
`SAP_VAR_<NAME>` by the exports that run (`/name:` for VBS), which stop
when it is not given. A [person recording](record-a-person.md) with an
`unmapped` step is refused: the export would skip that step.

### Tidy code from a recording

The `sap-ts` export is the recording step for step, with the agent's
detours, typos and error round trips. The tidied code is the test a person
would have written:

```
sap_record {"op":"code","tidy":true,"name":"VA01 create order"}
```

It takes the recording that is on, or else the one `name` names (default:
the one last stopped). Each rule logs a line with its reason:

| Rule | What it does |
| --- | --- |
| abandoned | drops a `/n<tcode>` visit where nothing was saved, checked, captured or noted, when the next `/n` left it. A visit in a person's recording with a step that has no rating is kept: it may have saved |
| error | drops a key or button that only raised E (or A) and stayed on the screen, when steps follow |
| repeat | keeps the last set, check or dropdown of a control, or tab of a tab strip, before any round trip |
| capture | captures a 5+ digit number of a status bar that later steps type or expect |
| variable | makes each typed value a variable |
| status | checks the success message (S) a save led to |
| title | checks the title a step landed on, when it changed the screen to one not reached before |
| handle | uses the shortest unique id recorded for each control; numbered controls such as `btn[0]` keep their full id |

The code has one `sap.step(...)` block per screen, key names
(`sap.key("Enter")`), `sap.save()` for key 11, and conditions for what SAP
shows for some data only: `sap.dismissInfo()` for an information popup,
`if (await sap.at("SAPLATP4/0500")) await sap.button("Continue").press()`
for the availability screen, `sap.save({ acceptWarnings: true })` for a save
that answered with a warning, and
`const order = await expect(sap.status()).capture(/Order (\d+)/)`. The
helpers are in [Writing tests with the SDK](sdk-tests.md#steps-and-screens-sap-shows-for-some-data-only).

The answer ends with the removal log and a TODO list (what tidy could not
decide). The code is not run: run it before you rely on it. A removal that
was needed shows up as a failure at the step after it. By default every
typed value becomes a variable, and `acceptWarnings` accepts any warning:
read the code before you keep it.

On the fake SAP of the tests, an agent-like run of 23 steps (two wrong
transactions, a forgotten field, a typo, a checkbox toggled, tabs clicked to
and fro) becomes 13 steps; its code passes through the runner on a system
with the availability screen, the save warning and the popup, and on one
without them. The step-for-step export fails on the second.

Internally (`src/record/tidy.ts`, not a public package export),
`verifyTidy(sapOrDriver, recording)` checks the removals on a system: it
replays the tidied recording and, when a step fails, puts back the last
removal before it and runs again (at most 4 runs). Each run is a whole
replay, writes included when the test writes and the policy allows: use a
test system. It verifies the tidied *recording*, not the code: a replay has
no "if", so the conditions above are checked only by running the code.

Once code passes, the runner writes `<name>.sap.lock.json` next to it:
what each screen looked like, per `sap.step`. Later runs compare each
action's landing with it and fail with `Drift` where SAP answers otherwise,
so the code keeps the model-free drift detection of a replay; screens the
code asks about (`sap.at`, `sap.popup`, `dismissInfo`) are branches, not
drift. See [Lock files](sdk-tests.md#lock-files).

To save and run such code from an agent without a file system, see
[Reusable workflows](workflows.md).

While a recording is on, every `sap_act` answer of an
action that ran ends its note with the same line, e.g.
`code: await sap.set("VBAK-VBELN", "4711");` (about ten tokens).
`SAP_CODE=on` adds it without a recording too; `SAP_CODE=off` leaves it out
even while recording.

## Import a SAP GUI recording

[`record start --person`](record-a-person.md#in-sap-gui-for-windows) does this
in one step, with no file to handle. For a script recorded by hand: SAP GUI's own recorder (Customize Local Layout → Script Recording and
Playback) saves what a person does as a `.vbs` file. Turn it into a
recorded test:

```sh
sap-ui-automation import Script1.vbs --name "VA03 display order"
```

It writes `Script1.saptest.json`, with `recorded.actor` `"person"`.
Replay it as any other test, in SAP GUI or in Web GUI (the two name
controls alike): through the guard, so under `SAP_WRITE=off` a step that
may write is refused.

| Script line | Action |
| --- | --- |
| `okcd` `.text = "..."`, then `sendVKey 0` | `okcode` |
| `.text = "..."` | `set` |
| `.press`, `.select` | `press`, `select` |
| `sendVKey n` | `key`; right after `.setFocus` or `caretPosition` on a field, 4 is `f4` and 2 is `dblclick` (on a grid cell they stay keys) |
| `.selected = True`, `.key = "..."` | `check`, `combo` |
| `setCurrentCell` with `selectedRows`, `doubleClickCurrentCell` or both | `grid` (both: a double-click) |
| `selectColumn`, alone or after the cursor on the column's header (`setCurrentCell -1, "COL"`) | `grid` with `col` and no `row`: the column is selected |
| `getAbsoluteRow(n).selected`, `verticalScrollbar.position`, `firstVisibleRow` | `select` a row, `scroll` |
| `pressToolbarButton`, `pressToolbarContextButton` + `selectContextMenuItem` or `selectContextMenuItemByText` | `toolbar` (with the menu entry as `value`) |
| `expandNode`, `collapseNode`, `selectNode`, `selectedNode`, `doubleClickNode`, `doubleClickItem` | `tree` |

The recorder's header, `caretPosition`, `setSelectionIndexes`, `setFocus`,
`maximize` and `resizeWorkingPane` are dropped. A line it cannot map stops
the import with its line number: remove it, import again, and add the step
by hand. So do a password typed into a `pwd` field (type it yourself when
the replay reaches it), a command not sent with Enter, and a menu entry
named by a text in capitals, such as `"PDF"`, which a replay reads as a
function code (name the entry by its code).
A loop or an `If` block is left out; the command prints its lines (on
stderr with `--out -`) and the test's description names them. A script from [our own export](#sap-gui-scripting-vbs)
imports back with its variables, checks and captures.

## Export targets

`sap-ui-automation export <file> --to <target>` or
`sap_record {"op":"export","name":"...","to":"<target>"}`. Each exporter is a
pure function from the recording to a text file.

| Target | File | For | Run on a real system (2026-12-21) |
| --- | --- | --- | --- |
| `calm` | `.calm.json` | SAP Cloud ALM manual test case | format only, not imported |
| `vbs` | `.vbs` | SAP GUI scripting, for SAP GUI for Windows | format only, not run |
| `playwright` | `.spec.ts` | Playwright test for Web GUI | once, undated: unverified |
| `playwright-sap` | `.psap.spec.ts` | the same with playwright-sap's `locateSID` | format only, not run |
| `sap-ts` | `.sap.ts` | a test for this package's runner, written with its scripting API | unverified |
| `gherkin` | `.feature` | a step list in Given / When / Then | format only |

### SAP Cloud ALM

**Manual test cases.** Cloud ALM's test management API creates a manual test
case with `POST calm-testmanagement/v1/ManualTestCases`: a title, activities
(`toActivities`) and, in each, actions (`toActions`) with a title, a
description, an expected result and an evidence flag.

The export is a JSON file shaped as the input of an MCP tool named
`calm_create_test_case`, as `{"tool":"calm_create_test_case","arguments":{...}}`,
with `title`, `activities[].title` and `activities[].steps[]` (`title`,
`description`, `expected`, `evidence`). A Cloud ALM MCP server that offers
such a tool (none ships with this project) can take `arguments` as they are;
otherwise map them to the API fields above. Nothing in this server calls
Cloud ALM.

- One activity per screen the test works on, titled `VA03: Display Sales
  Order: Initial Screen`. Opening a transaction belongs to the screen it
  opens.
- One step per action, in a tester's words: `Enter "<order>" in the field
  "Order" (VBAK-VBELN)`. The label is what the tester sees; the field name is
  what a consultant looks for; the full id is in the description.
- Expected result: the screen that appears, the status bar, the marked
  checks.
- Evidence is asked on steps with a check and on steps that write.
- A first activity, "Preparation", holds the system, the surface and the
  test data (`<order> = 19097`).
- Sizes are kept within 250 and 500 characters for titles, 4000 for
  texts, 50 steps per activity and 30 activities.

**Automated test cases.** Cloud ALM does not store automated tests; it shows
those of a connected test automation tool and starts them there. As far as
public documentation says: an endpoint with the use case "Test Automation"
points to the tool's REST API with OAuth client credentials; Cloud ALM pulls
the tool's test cases into its Test Case Overview, triggers runs and reads
results back. SAP's own providers are the test automation tool for S/4HANA
Cloud and Tricentis Test Automation; UiPath documents the same connection
for its Test Manager. So "export to an automated Cloud ALM test case" is not
a file: it is a service that implements the provider side and runs
`replay`, and it is not part of this server. The exact endpoint
contract was not read (it is on SAP Business Accelerator Hub); sources:
[SAP KBA 3628967](https://userapps.support.sap.com/sap/support/knowledge/en/3628967),
[SAP expert portal, Test Management](https://support.sap.com/en/alm/sap-cloud-alm/implementation/sap-cloud-alm-implementation-expert-portal/testmanagement.html),
[SAP blog on the test automation tool](https://blogs.sap.com/2021/08/16/integrating-sap-cloud-alm-and-the-test-automation-tool-for-sap-s-4-hana-cloud/),
[UiPath Test Manager and SAP Cloud ALM](https://docs.uipath.com/test-manager/automation-cloud/latest/user-guide/sap-cloud-alm).

### SAP GUI scripting (VBS)

Runs outside the guard and outside `SAP_WRITE` ([above](#export)).

A VBScript in the style of SAP GUI's own recorder (Customize Local Layout →
Script Recording and Playback): the recorder's header that attaches to the
running session, then `session.findById("<id>")` calls. Unlike the recorder's
own scripts, it does not maximize the window: SAP GUI would keep it maximized
at later logons on that machine.

| Action | Script |
| --- | --- |
| `okcode` | `findById("wnd[0]/tbar[0]/okcd").text = "/nVA03"`, then `findById("wnd[0]").sendVKey 0` |
| `set`, `press`, `select`, `focus` | `.text = "..."`, `.press`, `.select`, `.setFocus` |
| `key` | `session.ActiveWindow.sendVKey <n>` (key names become their number) |
| `check`, `combo` | `.selected = True`, `.key = "..."` |
| `f4`, `dblclick` | `.setFocus`, then `sendVKey 4` or `2` |
| `tree`, `grid`, `toolbar` | `doubleClickNode`, `setCurrentCell` + `doubleClickCurrentCell` (a column with no row: `selectColumn`), `pressToolbarButton` (a menu entry: `pressToolbarContextButton` + `selectContextMenuItem`) |

These are the calls the server's own SAP GUI driver makes. Beyond the
recorder's style, the script keeps what makes it a test: variables as named
arguments (`cscript //nologo test.vbs /order:4711`), `Landed` after each step
(no `E` or `A` message, the recorded program and screen number), `Expect` for
each check, `Capture` for each capture, exit code 1 at the first failure.

A row of an ALV grid is found by its cells (`RowOf`). A row of a table control
is acted on where it was when recorded, and a comment says so. With a row
number of the whole table (`"row": 12`), it is a TODO in VBS and `test.fixme`
in Playwright.

A Web GUI recording exports to VBS as well, because Web GUI carries the same
scripting ids. A Fiori or Web Dynpro recording does not.

### Playwright

Runs outside the guard and outside `SAP_WRITE` ([above](#export)).

A stand-alone `@playwright/test` spec for Web GUI. It logs on from
`SAP_WEBGUI_URL`, `SAP_USER` and `SAP_PASSWORD`, reads variables from
`SAP_VAR_<NAME>`, and carries its own helpers:

- `sid(page, id)`: a control by its SAP id. Web GUI writes the id into each
  control's `lsdata` attribute, as a JavaScript literal on NetWeaver 7.5
  (`SID:'wnd[0]/...'`) and as JSON on S/4HANA 2025 (`"SID":"wnd[0]/..."`);
  the helper matches both, and takes the field inside a table cell, not the
  cell;
- `settle(page)`: Web GUI answers each action with one POST and shows a
  loading bar meanwhile; the helper waits for both;
- `okcode`, `type` (key events, as Web GUI needs), `noError` (the status bar
  after each step).

Covered: command field, typing, keys, buttons, tabs, radio buttons,
checkboxes, double-click and value help on a control with an id. Tree nodes,
ALV grid cells, toolbars inside controls and dropdown entries have no id of
their own in the page (the server's driver reaches them by node key, row and column);
those steps, and rows of any list, are written as `test.fixme` with the reason, never as a guessed
click. For such tests, `replay` is the runner.

**playwright-sap** ([playwright-sap.dev](https://playwright-sap.dev/)) is an
open-source Playwright fork with SAP locators. `locateSID` takes exactly the
id we record, so the `playwright-sap` target writes the same spec with
`page.locateSID(id)` in place of the spec's own helper. Two limits, seen with version
1.1.6: as shipped its id match expects JSON in
`lsdata` and finds nothing on NetWeaver 7.5; and it has no locator for tree
nodes, grid cells or popup list rows either. The plain target is the default
because it works on both `lsdata` forms and needs no fork.

A Fiori recording is written with UI5 id suffixes (`[id$="..."]`). That
output is a starting point and has not been run.

### sap-ts: the scripting API

`sap-ts` writes the recording as a `*.sap.ts` test that imports
`sap-ui-automation/test` and drives the session through the scripting API:
each step is the SDK line `sap_act` answers with (`await sap.set("VBAK-VBELN",
vars.order);`), the variables are a `const vars = {...}` block with the
recorded values, a capture is a `const` read with its pattern
(`const order = /Order (\d+)/.exec(await sap.status().text())?.[1] ?? "";`)
and used as `order` in the steps after it, and each check is a waiting
`expect` (`toContainText`, `toHaveValue`, `toHaveTitle`, `toHaveTransaction`;
`matches` becomes a regular expression). Notes are comments.

A step that confirmed a popup that only informs is written as
`if (await sap.control("wnd[1]/tbar[0]/btn[0]").exists()) await sap.press(...)`:
a replay skips that step when SAP does not show the popup again, and so does
the test. The checks a replay makes on its own after every step (no error in
the status bar, the recorded screen) are not written; the test checks what
the recording marked.

`sap_record {"op":"code"}` gives the same file for the recording that is on,
or, with none on, a draft of every action the server ran on the session.

### Gherkin, and Tosca-like tools

`gherkin` writes a `Scenario Outline` with the variables as `Examples`. It
is the step list for people and for Cucumber-style tools; its steps are
sentences, not bound to code.

Tricentis Tosca, Worksoft Certify and similar tools keep tests in their own
repositories and scan SAP screens with their own engines; they have no open
file format a recorder can write. What they do take is a step list with
control ids and data, which the recording already is. A converter for one of
them is work to do with a client who owns the tool.

<span id="code-tools-sap-code-save-and-sap-code-test"></span>
<span id="code-tools-sap-workflow-save-and-sap-workflow-run"></span>

## Reuse through MCP

An agent with a file system writes the tidied code to a file and runs it
with `sap-ui-automation test`. Without one, `SAP_CODE_TOOLS=on` gives it
`sap_library`, `sap_workflow_save` and `sap_workflow_run`: it saves the
code in `SAP_RECORD_DIR`, finds it again and runs it with new inputs. That
lets the agent write code the server runs on your machine: read
[Reusable workflows](workflows.md) and its warning before you turn it on.

## In CI

`replay` exits with 0 when every test passed and 1 otherwise, and writes
JUnit XML with `--junit`, which CI servers read:

```sh
sap-ui-automation replay sap-tests/*.saptest.json --junit report.xml
```

It needs a machine where an SAP session is open and logged on, and it
does not create the data a test needs or restore the system afterwards:
run it on a test system. What the machine needs, and the test runner's
reports: [Running in CI](ci.md).

## With the network reader

Recordings made on a session the network reader reads name controls the way that
method's actions do, and record the method, so they are replayed with the
same method and are not exported to VBS. Information popups are passed with
their Enter key. A recorded Enter on a popup that only informed is not sent
when SAP does not show that popup this time (its checks still run); the
recorded answer to a question (Yes, Save, any button of a popup that asks)
is never skipped: if SAP does not show the question, or shows another popup
in its place, the step fails. A screen damaged in transit is never judged:
the replay waits for a whole one, or fails the step with "screen damaged in
transit". Record and replay through the network reader were run against
SAP GUI for Windows 8.00 on ECC 6.0, read-only
([Network reader](network-reader.md#limits)).

## On Web Dynpro

A step on a Web Dynpro screen records the handle the agent wrote in its
action and the whole stable id of the control it acted on in its target.
A replay opens the recorded application fresh at its first screen, unless
the recording starts with an `open`; if it cannot open it, the run stops.
Each step acts on the recorded control when the screen has it, else on
what the handle names now, and says so in a warning. Every step goes
through the guard. A failure leaves the app as it is: a Web Dynpro tab has
no `/n`. The `sap-ts` export starts with `sap.open(app)`; the Playwright and
VBS exports refuse a Web Dynpro recording. Record and replay through the
SDK were run read-only on SAP S/4HANA (SAP TM's display app). See
[Web Dynpro](web-dynpro.md#recording-replay-and-the-sdk).

## How it works

What is recorded and why, how a replay finds a control again, the rules a
repair runs under, what was checked on real systems and the open
questions: [How recording and replay work](../concepts/recording.md). The
fields of the file: [File formats](../reference/file-formats.md).
