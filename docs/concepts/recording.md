---
title: "How recording and replay work"
description: "The design behind sap_record and sap_replay: what is recorded, how a replay checks each step and finds a control again, data between tests, and what was checked on real systems."
---

# How recording and replay work

This page is the design behind [Recording and replay](../guides/record-replay.md):
what is recorded and why, how a replay judges each step, how it finds a
control again after a screen changed, and what was checked on real
systems. The fields of the file are in [File formats](../reference/file-formats.md).

## Where the recording lives

A tool, `sap_record`, with an environment variable for the directory and for
"record everything". The agent has it with `SAP_RECORD_TOOLS=on`; the CLI
and the extension's Start recording button always record.

| | |
| --- | --- |
| `sap_record {"op":"start","name":"..."}` | starts a recording on the active session; off until then |
| `SAP_RECORD_DIR=./sap-tests` | where recordings and exports are written (default: `sap-tests` in the server's working directory) |
| `SAP_RECORD=on` | records every session from its first action, named `session <time>`, without `start` |

Why a tool and not only an environment variable:

- A test needs **checks**. Only the agent or the user knows that "the status
  bar says the order was saved" is the point of the run. Marking it needs a
  tool call at that moment, on that screen.
- A session holds exploration that is not part of the test. `start`, `stop`
  and `undo` let the agent keep the part that is.
- The variable alone would record everything, always, including typed
  values, without the user choosing it per run.

`SAP_RECORD=on` stays for the other case: keep a trace of whatever the agent
did, and decide afterwards.

The tools take a **name**, never a path. Recordings and exports are read and
written in the one directory, and the name is reduced to letters, digits and
dashes, so an agent cannot name a file elsewhere. A link in that
directory (a cloned or unpacked folder can bring one) does not lead out of
it either: recordings and exports are never written through a link, and
`sap_replay` reads a recording only from a regular file. The command line
takes paths, because the user types them.

## What is recorded

The server calls the recorder around every action it runs
([`src/mcp/act-engine.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/mcp/act-engine.ts), one line in `perform`). While a recording is on, for the
recorded session:

1. read the full view of the screen (before);
2. run the action through the driver, as always;
3. read the full view again (after);
4. add a step: the action as it ran, the control it was done on (full SAP id,
   type, label), the guard's risk class (`read`, `navigate`, `commit`), the
   screen before (transaction, program, screen number, window title) and the
   screen and status bar after.

Rules:

- **Only actions that worked are steps.** An action that failed or was
  refused by the guard is not recorded.
- **Recording never breaks the action.** If a screen cannot be read, the step
  has a gap; the action's answer is unchanged.
- **The file is written after every change**, so a crash loses nothing.
- **One session per recording.** Actions on other sessions run and are
  counted, not recorded.
- **Values are recorded as typed.** Passwords cannot be typed through this
  server at all, but a recording holds business data: treat the file like the
  system's data.

Cost while recording: two extra reads of the screen per action. On Web GUI
(an ECC demo system) a full read took 30 to 50 ms; an `okcode` took about 1.2 s with or
without recording.

## Marking checks, variables and captures

| Operation | Does |
| --- | --- |
| `{"op":"assert","check":"status","contains":"has been saved"}` | the status bar after the last step |
| `{"op":"assert","check":"field","id":"txtVBAK-NETWR","equals":"2.500,00"}` | a control's value. Without `equals`, `contains` or `matches`: its value now |
| `{"op":"assert","check":"title","contains":"Overview"}` | also `transaction`, and `text` (anywhere on the screen) |
| `{"op":"assert","check":"editable","id":"ctxtVBAK-VBELN","equals":"false"}` | also `visible` and `checked`; `statusType` is `S`, `I`, `W`, `E` or `A` |
| `{"op":"assert","check":"cell","id":"cntlGRID1/shell","row":3,"col":"NETWR"}` | a cell of a grid or table; the recorder keeps the row by its cells, not its number |
| `{"op":"variable","name":"order","value":"19097"}` | a value that changes between runs |
| `{"op":"capture","name":"order","from":"status","pattern":"Order (\\d+)"}` | a value SAP produced at the last step; also from a `field` or the `title` |
| `{"op":"note","text":"..."}` | what the last step is for (used by the exports) |
| `{"op":"undo"}` | drops the last step from the recording; SAP is not undone |
| `{"op":"status"}`, `{"op":"stop"}`, `{"op":"list"}`, `{"op":"export","to":"..."}` | |

- **A check is tried on the screen as it is now and refused if it does not
  hold**, with what is there instead. A recording cannot contain a check that
  was false when it was made.
- A check or capture belongs to the last step: it describes the screen that
  step led to. A field check stores the control's full SAP id and its label.
- **A variable** is written `${name}` wherever its value stands alone: in what
  was typed, in what is expected, in the recorded status bar and titles, in
  steps already recorded and in later ones. "Alone" means not inside a longer
  word or number: `19097` is replaced in `Order 19097 saved`, not in `219097`.
- **A capture** is a variable whose value is read from the screen at every
  replay. From the step that captures it on, its recorded value is the
  variable; the step that produced it still types what it typed.
- `stop` answers with hints: typed values that are still fixed, a document
  number in a status bar that later steps reuse without a capture, no check
  at all.

## Why JSON

JSON, not YAML: the server has no YAML dependency, the actions inside are
already JSON (the same objects `sap_act` takes, so a step can be pasted into
a tool call), and SAP ids contain `\`, `[`, `:` and `#`, which YAML quotes in
ways people get wrong. The file is validated with a schema on every load, and
every action in it must be one the server accepts today.

## How a replay runs a step

Replay uses no model. It runs on a session the user has open (it never logs
on), through the same driver as `sap_act` and **the same guard**: the write
setting, the system list and the transaction lists apply to every step.

For each step:

1. fill in the variables. A variable without a value stops the run before
   the first step; it is never an empty string;
2. find the control ([below](#finding-a-control-again));
3. assess the action on the screen as it is now, ask the guard, then run
   it. The file's `risk`, its labels and its notes are the author's text:
   nothing in the replay trusts them;
4. read the screen and check it:
   - the status bar shows no error (`E`) or abort (`A`) message, unless the
     recording did at that step;
   - the screen is the recorded one: same transaction, program and screen
     number. `--loose` (`"screens":"loose"`) makes this a note, for a system
     where screen numbers differ;
   - every capture finds its value; then every check holds. Captures first,
     so a check may use a value captured at the same step.

A window SAP shows after a step that the recording does not have there is
handled by what it asks:

- a popup that only informs (text and Continue, no question, no input): the
  replay confirms it and notes it on the step;
- a screen that offers a choice (availability control: complete delivery,
  delivery proposal, continue without confirming): the step fails and names
  the ways on, and nothing is pressed, because the choice decides what is
  saved. `--continue` (`"choices":"continue"`) makes the replay press the
  neutral Continue instead, and say so;
- a question or a window that takes input: the step fails.

When the replay did anything the recording does not have, the first line of
the result says `PASS ... WITH NOTES` and names the steps.

## Finding a control again

Steps address controls by SAP scripting id, which SAP keeps stable. The id is
a path, and only its last segment names the control:

```
wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/txtVBAK-NETWR
           └ the subscreen it sits in ─────┘ └ the field ─┘
```

A support package, an enhancement or the move to S/4HANA can change the
subscreen or the tab around a field without changing the field. So the
replay looks for the control in this order, and takes a fallback only when
exactly one control matches:

1. the recorded id;
2. the same last segment anywhere on the screen (`txtVBAK-NETWR`);
3. the same field name with another control type (`ctxtVBAK-NETWR`).

A step that used a fallback passes with a note saying which id was found.
Controls that are numbered, not named (`btn[8]`, `menu[1]`, `lbl[1,13]`,
`shell`), are never looked for elsewhere: the same number in another toolbar
is another button. Labels are never used either: two fields can share a
label, and acting on the wrong one is worse than failing.

## Rows of a grid or table

A step on a row of an ALV grid, a table control or a Fiori table keeps the
cells that name the row (`"row": {"table": "...", "key": {"VBELN": "4711"}}`):
up to three, enough to tell it from the other rows on show. Columns with
another text in every row, such as a document number, come first, then the
leftmost ones. A blank cell or a checkbox is kept only when nothing else tells
the row apart. Columns the recording types into are left out. A replay reads
the list and acts on the row that has those cells then, so sorting and new
lines do not matter. The guard judges the row found.

Look at `key` in the file: a row counts as the recorded one when it has these
cells. If they miss the column that names it, add that column. If one of them
changes from day to day (a status, an amount), take it out.

A variable is not put into a row by itself, because equal text is not the same
thing: item 10 with quantity 10. Write `${name}` in the cell when you mean it.
Only a captured document number of five or more characters is put there for you.

It never guesses. The step fails, and nothing is sent, when

- no row has the cells;
- several rows have them: add a column to `key` in the file;
- not every row could be read (over 1,000 rows, or SAP holds the screen), so
  another row may have them too: filter the list in a step before.

Reading a table control past the rows on show scrolls it, and a scroll sends
what was typed. So right after a step that typed a value, a replay takes the
row where the recorded cell is, if it is the only row on show with the cells.
Else it reads on.

A secret typed in the recording, and a column whose name looks secret, are
never in the key. When no other cells name the row, the key says `[masked]`
for them and a replay stops at the step; `stop` says so too.

Still by number: a blank row (a new line to fill), a row of a classic list
without named columns, a button in a table row, and steps recorded before this.

A row of a classic list on SAP GUI for Windows counts from the list's top,
also when the list is scrolled. Up to 0.9.0 it counted the rows on the screen
of a scrolled list. A recording made by 0.9.0 or before fails at such a step
when the list is scrolled, and sends nothing: record the steps again, or set
`row` to the number the view gives the line now.

## Data

- **Values to change:** variables, with the recorded value as default.
  `--var name=value` or `"variables"`. A name no test has is an error.
- **Documents created by earlier steps:** captures. The replay of "create an
  order, then display it" creates a new order and displays that one, not the
  recorded number.
- **Tests that build on each other:** `replay a.saptest.json b.saptest.json`
  runs them in order on one session and hands every variable of `a`,
  captured ones included, to `b`. It stops at the first test that fails.
- **A clean start:** a recording that begins with `/n<transaction>` is its
  own clean start. Otherwise the replay first sends `/n` plus the transaction
  the recording started in, and stops if that does not open the screen the
  recording started on. `start` tells the agent to begin with an okcode.
  On SAP GUI and Web GUI the replay first closes the popups that are open:
  an information popup with its Continue, any other with Cancel (F12).
  Where F12 is off, as in the ALV Details popup, it presses the popup's
  Cancel, Close or Close window toolbar button. It never presses a button of
  a popup that asks a question. A popup it cannot close stops the run, with
  its title and buttons.
  On Fiori the replay closes the popups that are open (Escape, else their
  Cancel or Close).
  The rule for closing a popup is the one of the runner's
  [reset](../reference/test-runner.md#reset): the guard rates each action as
  with writes off, and one that may write is never sent, with writes on too,
  as it would run unrecorded before step 1. The run then stops before step 1
  and names the popup: close it in SAP, then replay again. That holds for an
  information popup's Continue too, which can carry a save on.
  A first step `open` is then sent once, in the tab
  reloaded at its address, so filters, tokens and apps the launchpad kept
  are gone. A recording that begins with another action holds only the name
  of its app: the replay reloads the tab at that app's first page, and stops
  if its title is not the recorded one (numbers aside; with `--loose` a
  note). When the tab is already inside that app (an object's page,
  parameters in the address), or the recording started on a launchpad page,
  it runs from the screen as it is and says so. All of it goes through the
  guard. Nothing is opened when the page holds unsaved
  input, when a popup stays open, or when SAP Companion's tour covers the
  page; the answer says what to do.
- **A clean end:** after a failure the command line leaves the transaction
  with `/n` (unsaved input is dropped; nothing is saved), so the next test
  starts from a known place; `--stay` keeps the failing screen. On Fiori
  it closes the popups and opens the launchpad's home page; an app with
  unsaved input stays open. `sap_replay`
  always stays on the failing screen, because the agent will want to look.
- **Writes:** a step that may write runs under `SAP_WRITE=on`, the
  default, and fails with that reason under `off`. A replay of a test that
  saves saves again: replay it on a test system.

What replay does not do: create the data a test needs (a customer, stock, an
open period), or restore the system afterwards. A test that needs a document
should create it in an earlier step or an earlier test.

## Output

Each step says how long it took, and how long it took when recorded (the
recording keeps `ms` per step). An action that took over twice as long as
recorded, and over a second more, gets a `slower:` line (in JUnit, the
case's `<system-out>`); it never fails the step.

Text (as in the [tutorial](../getting-started/tutorial.md#_5-replay)), `--json` (the result objects), `--junit <file>` (JUnit XML, one
suite per test and one case per step, which CI servers read). Exit code 0
when every test passed, 1 otherwise.

## What was checked

### Live matrix, 2026-12-21

Run on 2026-12-21 on SAP ERP 6.0 (ECC) and SAP S/4HANA lab systems, with
build `1cdce524`. Every replay ran with `SAP_WRITE=off`, except the one
that writes (below). For each run with writes off, the ledger showed no
action that may have written.

The last replay of the day ran after a full logoff (`/nex` in Web GUI,
SAP Logon closed for SAP GUI), in a new browser profile or a new SAP GUI
logon, 9 to 19 minutes after the recording.

On 2026-12-22, a day later, the same recording files were replayed with
build `cd6de660`, writes off, after a full logoff in a new browser profile
or a new SAP GUI logon. Each Web GUI recording passed 3 of 3 steps and its
8 checks, in all three modes, on ECC and on S/4HANA. Each SAP GUI recording
passed 3 of 3 steps and its 4 checks. The recording that writes stopped at
the Save, PREPARED, with no write in the ledger. It was not replayed with
writes on. The Fiori recordings, replayed with build `659c2d62`, stopped
at their first step on an id UI5 generates, sent nothing and said to record
the step again ([Fiori, 2026-12-21 to 2026-12-24](#fiori-2026-12-21-to-2026-12-24)).

The person's input was scripted: keyboard and mouse input in the browser
tab (Playwright), outside sap-ui-automation, stood in for a person.

- **Web GUI, a person's recording, in each browser mode.** The person did
  VA03 by keyboard and mouse: `/nVA03`, the order, Enter. In attach mode
  (`SAP_CHROME_CDP`) and launch mode (`SAP_BROWSER=launch`) the recording
  was started with `record start --person`. In extension mode
  (`SAP_BROWSER=extension`) it was started and stopped with the side
  panel's Start and Stop commands, sent to the extension (the panel page
  itself was not clicked). At Stop, 8 checks were proposed: the status
  bar, the title, the transaction and five fields. All 8 were accepted,
  with `checks --accept all` or with the panel's Add checks command. On ECC
  and on S/4HANA, in all three modes, each recording passed 3 of 3 steps
  and its 8 checks three times: right after the recording, in a new session
  (a new browser and a new logon), and after a full logoff in a new browser
  profile.
- **SAP GUI scripting, an agent's recording.** On SAP GUI 8.00, an agent
  recorded VA03 through the MCP tools, with four checks: the title, the
  transaction and two fields. It was replayed twice with
  `sap-ui-automation replay`, each time in a new SAP GUI logon after SAP
  Logon was closed, about 1 and about 10 minutes after the recording. On
  ECC and on S/4HANA, the recording passed 3 of 3 steps and its 4 checks
  both times.
- **A replay that writes (Web GUI, ECC).** An agent recorded VA01 with
  `SAP_WRITE=on`: the order type and sales area, the sold-to party, the
  purchase order number as a variable, one item, then Save. The recording's
  Save created an order. A capture read the new order number from the
  success message. VA03 then opened that order, with field checks on the
  purchase order number and the sold-to party and a check on the title.
  Replayed with `SAP_WRITE=on` in a new session, all 15 steps passed: the
  Save created a second order, and VA03 showed it with every check
  passing. The ledger lists the Save as run, "may write".
- **The same recording with writes off.** The replay ran steps 1 to 11 and
  stopped at the Save: PREPARED, exit code 1, not a pass. The Save was
  refused and not sent, the session stayed on the order with the input in
  it, and the ledger showed no action that may have written. The person
  then pressed Save (Ctrl+S in the tab, outside sap-ui-automation), which
  created a third order, and `replay --verify` passed: the success message
  showed the save, the capture read the new order number, and VA03 passed
  its checks. Only then did the receipt become passed. In all, three orders
  were created on ECC bench data: by the recording, by the replay with
  writes on, and by the person's Save.
- **Fiori, an agent's recording.** Three apps on S/4HANA, with text and
  transaction checks: a V2 list report with object page, a V4 list report,
  and a freestyle app. The V2 and V4 recordings are refused when a replay
  loads them: a section select is recorded with a target the file check
  rejects. With that target removed, the ids UI5 generates (`__clone…`,
  `__input…`) break the replay in a new session: 2 of 3 failed. Only the V2
  app passed, because its generated row id happened to be the same. In the
  freestyle app, one generated id named another field, and that step was
  reported ok. A second run in another new browser and logon gave the same
  results. With the generated ids replaced by hand, all three passed. The
  fixes and their live runs: [below](#fiori-2026-12-21-to-2026-12-24).

### Fiori, 2026-12-21 to 2026-12-24

The fixes made after the live matrix were run on an S/4HANA lab system,
writes off, each new session in a new browser profile with a new logon. All
on builds before version 0.9.0. Fiori record and replay is in progress for
1.0.

- **Recorded again, 2026-12-21, build `cd6de660`.** A step on an id UI5
  generates (`__input4`, `__clone12`) now keeps the control's UI5 class,
  label and popup, and a replay acts on the one control of that class and
  label in the app on screen, or fails and sends nothing. The three apps
  were recorded again and replayed in the same tab and in a new session,
  with no id changed by hand. The V2 and V4 apps passed. The freestyle app
  passed without its tree-table toggle: the tree's toggles share one label,
  so a replay refuses that step and sends nothing.
- **With field checks, 2026-12-22, build `659c2d62`.** Recorded again with
  field, title, state and text checks: the V2 app with 8 steps and 9
  checks, the V4 app with 14 steps and 7 checks, the freestyle app with 10
  steps and 5 checks. Each passed in the same tab and in a new session. A
  value help's field and OK, whose ids UI5 numbers anew on each load, were
  found by class, label and popup: the material went into Material, not
  Batch. Rows of a V2 grid table and a V4 list were found by their cells.
- **Another day, 2026-12-22, build `659c2d62`.** The three apps recorded on
  2026-12-21 passed: 7 of 7 steps with 6 checks, 14 of 14 with 5, and 10 of
  10 with 3. The copy with the tree-table toggle failed at that step, with
  nothing sent. The recordings of the live matrix, made before the fix,
  failed at their first step on an id UI5 generates, sent nothing, and said
  to record the step again: record such files again.
- **A check on such a control, and a tile, 2026-12-22, build `80225adb`.**
  A checkbox check in a value help (`__box28`) passed in a new session on
  the checkbox of that class and label (`__box0`). A launchpad tile was
  recorded with its header as its label and replayed in a new session: the
  app opened.
- **A person's recording, 2026-12-24, build `c4813d18`.** Manage Purchase
  Orders with `record start --person`; the person's input was scripted in
  the tab (Playwright). The person typed an order number into the filter
  and did not leave the field. The agent's Go then was not sent ("Not run:
  the user acted in the tab after it was judged"), and the value became
  the person's step before it. The person opened an order by its row,
  pressed Edit, which makes a draft, then Discard Draft. The replay with
  writes off stopped at Edit, PREPARED: refused, not sent, no draft made.
  One value the person did not type, put into a field by the Edit page,
  became a step.

### Fiori, 2026-12-26

Build `e7104298`, after version 0.9.0, on the same S/4HANA lab system. Each
replay ran in a new browser profile with a new logon. Writes off, except
for one sales order a person saved and an OData read also run with writes
on.

- **Another day.** The recordings of 2026-12-22 passed again: the V2 app 8
  of 8 steps with 9 checks, the V4 app 14 of 14, the freestyle app without
  its tree-table toggle 10 of 10, the checkbox check in a value help 6 of 6,
  and the tile twice, 3 of 3, landing on its app. The copy with the toggle
  failed at the toggle, and a file recorded by an earlier build at an id
  UI5 numbers anew; neither sent anything.
- **Four more apps, an agent.** Recorded and replayed in a new session:
  Monitor Purchase Order Items (an analytical list page whose row opens
  another app) 4 of 4, Manage Billing Documents 5 of 5 with a section,
  Manage Product Master Data 5 of 5 with a section. Material Documents
  Overview failed at its row: the list held 1,362 rows, a replay reads at
  most 1,000 of them to find a row by its cells, so it could not tell the
  row was the only one. It stopped after 64 s with nothing sent.
- **A person, replayed in a new session.** Manage Purchase Orders started
  in the app passed 3 of 3 steps with 7 checks. Started from its tile it
  passed 5 of 5, the tile recorded as the app's open, when the person
  waited for the launchpad page; when the person clicked the tile while
  the page was still loading, the step before took the app's screen and
  the replay failed at once. Stock - Single Material by hand ran 9 of 10
  steps, then the tree-table toggle was refused, as for an agent. With
  `SAP_MASK_FIELDS`, the value the person typed was in no file, answer or
  ledger line.
- **What a person's recording does not hold yet.** Not recorded, so the
  replay passed without that step: a section picked in a V2 object page's
  anchor bar, and a date picked from a calendar. Recorded in a form the
  replay fails on: a grid table's row action, as an icon with no label; a
  suggestion picked in a V2 filter, as its display text, which SAP
  refused; in a V4 filter, as the typed text, the suggestion's row and the
  display text. A link that opens a contact card was recorded, and the
  replay's guard refused it with writes off.
- **A Save by hand, writes on for the person.** A sales order made in
  Manage Sales Orders - Version 2: the Save was recorded as a write, with
  the save observed. The replay with writes off stopped PREPARED at its
  first step, the list's Create, with nothing sent: in a draft app every
  draft step counts as a write. `--verify` then said it could not see a
  save there. A field the person typed in the Create dialog was missing
  from the recording.
- **OData after the UI.** A test read that sales order by OData from the
  logged-on tab (`sap.odata`, GET only), with writes off and on. With
  either, every request that could write was refused before it was sent:
  DELETE, POST, PATCH, a GET with `X-HTTP-Method`, `$batch` and a V4
  action.

### Earlier runs

Run on an SAP ERP 6.0 demo system through Web GUI in Chrome, read-only
(nothing was saved in SAP):

- **Record:** through the MCP tools, a five-step VA03 run: `/nVA03`, type
  order 19097, Enter, open the tab "Item overview", Back. Checks on the net
  value, the sold-to party, the window title and a table cell; the order as
  a variable; a deliberately false check, which was refused with the actual
  value.
- **Replay:** `sap_replay` and `sap-ui-automation replay` both pass, 5 of 5
  steps in 4.6 to 4.8 s. With `order=19096` it passes (another order, same
  values). With `order=99999999` it fails at step 3 with SAP's message ("SD
  document 99999999 is not in the database or has been archived"), skips the
  rest, shows the screen, exits 1 and leaves the transaction.
- **Export:** all six targets written from that recording.
- **The Playwright spec was run** with `@playwright/test` 1.65 against the
  same ECC: it passes in 9 s, and fails with SAP's message for
  `SAP_VAR_ORDER=99999999`. It ran in the browser that was already logged
  on, with the spec's log-off hook removed. Its own logon from a new browser
  was not verified: during the check the system sent every new logon of the
  test user back to the logon page without an error, for this repository's
  own [`scripts/dev/webgui-logon.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/scripts/dev/webgui-logon.ts) too.

Unit tests ([`test/record/record.test.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/record.test.ts))
run record, replay and the exports against a small SAP in memory
([`test/helpers/record-fakes.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/helpers/record-fakes.ts)), including
what the live check could not: a document created by one step and used by
the next, a field moved to another subscreen, a write refused by the guard,
and two tests in a row.

Not run:

- **The VBS export** was not executed. Record and replay on SAP GUI for
  Windows were run on SAP GUI 8.00 against ECC 6.0, by scripting
  ([SAP GUI for Windows](../guides/sap-gui-windows.md#limits)) and by the network
  reader ([Network reader](../guides/network-reader.md#limits)), but are not
  described step by step here.
- **Parts of the Fiori fixes.** A step fails when it leaves an error
  dialog or a field in error. A field whose data has not come (a section
  the page has not loaded) fails its check and its capture, whatever they
  expect, and `assert` without a value refuses it. Only the part of the
  page in view is read, so scroll to a field before you check it.
  Unit-tested, not run live. The rest ran live:
  [above](#fiori-2026-12-21-to-2026-12-24).
- **Fiori, a person's recording** replayed in a new session, a person's
  Save and `--verify` after it.
- **A replay on another day of a recording with writes on**
  ([above](#live-matrix-2026-12-21)).
- **A replay that writes** through SAP GUI scripting, the network reader,
  Fiori, or a person's recording.
- **An ECC recording replayed on S/4HANA**, and so the claim that
  field-name fallbacks carry an ECC recording over. Each recording above
  was replayed on the system it was made on.
- Creating the exported test case in a Cloud ALM tenant.

## Open questions

1. **Screens that differ by data.** A popup that appears only for some
   customers ("credit limit exceeded") makes a replay land on another
   screen: a failure, or a note with `--loose`. Code handles it: `sap.at`,
   `sap.popup` and `dismissInfo` make such a screen a branch, and a lock
   learns each path that passed ([Lock files](../guides/sdk-tests.md#lock-files)).
   The recording format has no "if", and gets none until real cases ask
   for it.
2. **Trimming.** An agent explores, and the recording keeps every action
   that worked. `undo`, editing the file and the tidied code
   ([Tidy code](../guides/record-replay.md#tidy-code-from-a-recording))
   are the tools today; `stop` names typed values still fixed and checks
   that are missing, but does not propose steps to drop.
3. **Dates and other computed values.** `${today}` and the like are not
   variables yet; a recorded date is a fixed value.
4. **Fiori.** The ids UI5 generates (`__clone…`, `__input…`) change from one
   page load to the next. A step, a check or a capture finds its control by
   class and label, and a control with neither a stable id nor a label of
   its own (a tree's toggle in each row) is refused. Whether that covers
   enough apps is to be seen live.
5. **Format of the view.** Replay reads facts from the text view
   ([`src/view/screen.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/view/screen.ts)).
   If the view changes, that file changes. A structured screen from the
   drivers would be firmer, and is a larger change to the `Driver`
   contract.

## Files

| | |
| --- | --- |
| [`src/view/format.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/view/format.ts) | the file format, its schema, variables |
| [`src/view/screen.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/view/screen.ts) | reads a screen's facts from its text view; finds a control again |
| [`src/record/checks.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/record/checks.ts) | evaluates checks and captures |
| [`src/record/recorder.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/record/recorder.ts) | the recorder |
| [`src/record/replay.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/record/replay.ts) | the replay of one test, or of several in order |
| [`src/record/replay/`](https://github.com/DidroAI/sap-ui-mcp/tree/main/src/record/replay) | its parts: `run.ts` (what they share), `start.ts`, `step.ts`, `send.ts` (the guard and the driver), `popups.ts`, `match.ts` (the screen against the recorded one), `checks.ts`, `end.ts`, `result.ts` and `report.ts` (its text and JUnit output) |
| [`src/record/repair.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/record/repair.ts) | a repair of one step: its rules, the capture, the proposed test |
| [`src/mcp/record-tools.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/mcp/record-tools.ts) | `sap_record`, `sap_replay` and `sap_history` |
| [`src/record/tidy.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/record/tidy.ts) | tidy (the rules, the log, the TODO list) and `verifyTidy` |
| [`src/mcp/code-tools.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/mcp/code-tools.ts) | `sap_library`, `sap_workflow_save` and `sap_workflow_run` (off unless `SAP_CODE_TOOLS=on`) |
| [`src/cli/record.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/cli/record.ts) | `replay`, `export` and `import` on the command line |
| [`src/record/export/`](https://github.com/DidroAI/sap-ui-mcp/tree/main/src/record/export) | `calm.ts`, `vbs.ts`, `playwright.ts`, `sap-ts.ts` (with `sap-ts-tidy.ts`), `gherkin.ts`, and `words.ts` (a step in a tester's words) |
| [`src/mcp/act-engine.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/mcp/act-engine.ts), [`src/cli.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/cli.ts), [`src/index.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/index.ts) | the hook in `perform`, the two commands, the exports of the package |
