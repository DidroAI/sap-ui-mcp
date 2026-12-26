---
title: "Record a person doing a transaction in Web GUI, Fiori or SAP GUI"
description: "Do a transaction by hand in Web GUI, a Fiori app or SAP GUI for Windows while sap-ui-automation records it, then replay the file as a test with no model."
---

# Record a person

You do a transaction by hand, as you always do. The server records each
step you take and writes the same `.saptest.json` file an agent's
recording gives. You then replay it, export it or tidy it as any
[recording](record-replay.md).

A person can be recorded in Web GUI (SAP GUI for HTML), in a
[Fiori app](#in-fiori), and in
[SAP GUI for Windows](#in-sap-gui-for-windows) through scripting. Web Dynpro
and the network reader say "not yet". Status by surface and mode, with dates:
[Capabilities](../reference/capabilities.md#recording-and-replay).

## Start and stop

You or the agent can start the recording, and either can stop it. You,
from the CLI, in the folder where you work:

```sh
sap-ui-automation record start --person "VA03 by hand"
# now work in the Web GUI tab: /nVA03, the order, Enter, a tab, Back ...
sap-ui-automation record stop
```

The agent, from an MCP client, calls:

```json
{"op": "watch", "name": "VA03 by hand"}
```

on `sap_record` (listed with `SAP_RECORD_TOOLS=on`), and `{"op": "stop"}`
when you are done (or runs the same `record start --person` and
`record stop` through the CLI, which needs no setting). The recording
runs on the active Web GUI session (`--session <ref>` or `"session"` for
another).

### From the Chrome extension

With the [Chrome extension](chrome.md) (`SAP_BROWSER=extension`), open
the side panel in the Web GUI or Fiori tab, give the recording a name if you like,
and press **Start recording**. Do the transaction in that tab, then press
**Stop recording**. The panel shows the number of steps while it records,
and the toolbar icon shows **REC**. Stop says where the file was saved,
and **Open the library** shows it in the [library page](#see-all-your-recordings).

The button needs your agent app running: its server holds the recording
and writes the file. The panel says so when no agent is connected, and
says to update sap-ui-automation when the agent's version is too old for
the button (in a Fiori tab: too old to record there). Start in a Fiori tab
needs extension 0.6.0 or later. An older one says "Not yet" there: start
with `sap-ui-automation record start --person` or `sap_record` `watch`
instead, which work in extension mode too. When the agent recorded on its own
(`sap_record` `start`), the panel shows that and leaves Stop to the agent.
An agent can also start a person recording (`watch`) without you asking:
the panel and **REC** show it, and you can stop it from the panel at any
time.

IT can turn recording off, for you and the agent alike, with the
extension's managed policy `recordingDisabled`. The panel then says so, and the server refuses a
person recording in the extension's tabs, also when an agent asks for one,
and stops one that is on. Stop recording still works.

Start with `/n<transaction>` in the command field, so the replay starts
clean. Stop the recording before you replay: while it runs, it also
records what a replay in another process sends to that tab.

The agent may look at the screen while you work: your steps are still
recorded. What the agent does on that session through this server is
recorded as the agent's step, not as yours, also a value it typed that
Web GUI sends with your next step. A look at one table or grid
(`sap_look` with `id`) may scroll it: it counts as the agent acting, so
what is sent meanwhile is not recorded as yours.

The CLI's background process holds the recording. It does not stop on
idle while a recording runs. If the server ends while the recording is on
(the MCP client quits, the daemon is stopped), the file is closed and
marked `"incomplete": true`. The steps until then are all in it.

## In Fiori

The same commands record a person in a Fiori tab of the launchpad:

```sh
sap-ui-automation record start --person "change an order"
# now work in the Fiori tab: the app's tile, the filter, Go, a row, Save ...
sap-ui-automation record stop
```

A Fiori app sends SAP OData, which names no control. So while the recording
runs, the server puts listeners in the page (in each UI5 frame). They note
what you click, pick and type, and the control's UI5 class and text. They
send SAP nothing and change nothing on the page. Stop takes them off, and
they take themselves off when the server has not read them for 2 minutes.
What the server itself does in the tab meanwhile is not noted as yours. An
agent's action that comes while you act in the tab is not sent: it was judged
on the screen before your step. It says so, and the agent reads the screen
again. The screen after each step is read as for an agent's step.

| What you do | Step |
| --- | --- |
| a tile on the launchpad that opens an app | `open` of that app, which a replay starts clean with |
| a value typed into a field, then leaving it | `set`; with Enter, or a search field's magnifier, `set` with `"enter": true` |
| an entry picked in a dropdown or combo box, also with the arrow keys | `combo`, by its text |
| a suggestion or a date picked for a field | `set` of the value the field takes; in a filter's field of tokens, the token's text with `"enter": true` |
| a checkbox, switch or radio button, by click or Space; a row's selection box | `check` |
| a button, a link, a row of a list or table (also Enter on a row) | `press` |
| a tab of a tab bar, a row of a grid table (or its row selector) | `select` |
| a field's value-help icon, or F4 in a field that has a value help | `f4` |
| Enter (no value changed), Escape, Ctrl+S | `key`; the launchpad's Back button is `key` `Back` |

A click on a text, on empty space (a toolbar's), into a field, or on a
control that is disabled, is no step. Each step keeps what a
replay finds its control by, as an agent's Fiori step does: the end of its
id that the app set (`btnGo`), else, for an id UI5 numbers on each load
(`__button12`), its UI5 class, label and the title of the popup it was in.
A row is kept [by its cells](../concepts/recording.md#rows-of-a-grid-or-table).
A Save is rated a write, and a toast that comes after it is its evidence
(`"wrote": "observed"`); a toast already on screen before the step is not. Stop proposes checks from the last screen: the
document number in the toast as a capture, the toast, the title, the app
and the page's fields.

What differs from Web GUI:

- **Start in the app, or on the launchpad.** A recording that starts with a
  tile begins with that app's `open`; one that starts inside an app replays
  from that app's first page.
- **A click faster than the screen's read** (a dialog opened and closed
  within a fraction of a second) keeps what the page said of the control:
  its class, its label for a button, checkbox or tile, and its popup. A
  field acted on that way has no label: stop names its step, and with
  `SAP_MASK_FIELDS` set its value is kept back.
- **Not recorded:** a Web GUI or Web Dynpro app inside the launchpad (stop
  says so: record it in its own tab), the browser's own Back button, a
  token removed from a filter, a link or tile opened with Enter, and a drag.
- **Passwords:** the listeners never take a password field's value. The
  step types `${password}`, which the replay asks for.
- **The extension's Start** in a Fiori tab needs extension 0.6.0 or later
  ([above](#from-the-chrome-extension)). The commands work in every
  browser mode.

The replay is the same as for any recording: with `SAP_WRITE=off` it stops at
your Save as [PREPARED](record-replay.md), for you to save. Then run
`replay <file> --verify`, with the same `--var` values. While the save's
toast shows (UI5 shows it for a few seconds), the toast is the proof. Once
it is gone, OData is:

- **Read twice:** when the replay stops at your Save, it reads what SAP has
  of each value the steps before the Save set on that page (for a draft,
  the object the draft edits). Its receipt keeps, per value, whether SAP
  had it already, as hashes, not values. `--verify` reads the object the
  page shows again. Each read is a GET through the same guard as
  [`sap.odata`](../reference/sdk.md#odata) (writes on or off), in the
  ledger. The object and its service come from the page's UI5 bindings,
  never from the recording.
- **Passes** when values SAP did not have before the Save hold what the
  steps set: `saved, as OData reads it now: Note = "urgent" (step 10)`. The
  toast's checks and its capture are not read then (a note says so). A
  later step that uses that capture fails, as it would act on the recorded
  document.
- **Fails** when SAP holds another value: `OData has Note = "later", step 10
  set "urgent"`.
- **Not shown, never a pass:** SAP had the value before the Save (`SAP had
  Note = "urgent" before the Save already`: a save, a Cancel and a
  discarded draft look alike), the page shows a draft
  (`IsActiveEntity=false`: not saved yet), the stop at the Save read
  nothing (a `sap_replay` run, or `--from` another step), a step's value
  differs from the PREPARED run's (other `--var` values), SAP or the guard
  refused a read, or no value could be compared. Fields in
  `SAP_MASK_FIELDS` are not compared, and their values are in no answer. A
  dropdown's entry is compared only where its text shows the key SAP keeps
  (`Standard PO (NB)`), and a time of day not at all.

`sap_replay` with `"verify"` does not read OData (no MCP tool does): there,
once the toast is gone, it says it cannot see the save.

Tested on synthetic UI5 pages and on real OpenUI5 controls in Chromium:
a value help whose field and OK have ids UI5 generates, a dropdown, a
checkbox, a table row and a Save that shows a toast; a suggestion picked
into a field of tokens, a search field's magnifier, Space on a checkbox
and a grid table's row selector. Each was recorded by hand, then replayed
in the page loaded again, where UI5 numbers its ids anew: writes off
(PREPARED at the Save) and on (saved once). The OData read of a save was
tested on synthetic pages and a synthetic OData service.

Checked live on 2026-12-24 on S/4HANA, writes off, build `c4813d18`: a
recording on Manage Purchase Orders (a row opened by its cells, Edit, Discard
Draft) replayed up to Edit and stopped there, PREPARED; an agent's action
while the person was typing was not sent. One value the page put into a
field became a step
([What was checked](../concepts/recording.md#fiori-2026-12-21-to-2026-12-24)).

Checked live on 2026-12-26 on S/4HANA, build `e7104298`
([Fiori, 2026-12-26](../concepts/recording.md#fiori-2026-12-26)):
recordings made in the app and from its tile passed in a new session,
with their checks; a value listed in `SAP_MASK_FIELDS` was in no file,
answer or ledger line; a Save by hand was recorded as a write, and the
replay with writes off stopped PREPARED at its first step, the list's
Create, since in a draft app every draft step counts as a write. Not
recorded yet, so a replay passes without that step: a section picked in a
V2 object page's anchor bar, and a date picked from a calendar. Recorded in
a form a replay fails on, with nothing sent: a grid table's row action and
a suggestion picked in a filter. Click the next control only once the page
has loaded: a tile pressed while the launchpad page still loads is not
recorded as the app's open.

## In SAP GUI for Windows

The same commands record a person in a SAP GUI window, read through
scripting:

```sh
sap-ui-automation record start --person "VA03 by hand"
# now work in the SAP GUI window: /nVA03, the order, Enter, Back ...
sap-ui-automation record stop
```

The server turns on SAP GUI's own script recorder (the one behind Script
Recording and Playback) in the active session, and reads its script at
stop. Nothing in SAP or in SAP GUI's settings changes. What differs from
Web GUI:

- **The steps come at stop.** Until then `record status` shows none, and a
  check, a note or a variable cannot be added.
- **No agent acts in that session** while it is recorded: SAP GUI would
  record its steps as yours, so every server of this package refuses them,
  also one that another MCP client or the CLI started. An agent can look,
  and act in other sessions.
- **No rating per step**, except a Save by Ctrl+S or its button, which is
  marked as a write. The script holds no screens, so the other steps have
  no `risk` (a save through a menu too), none has a time or label, and the
  ledger lists them at stop as `not rated`. [Tidy](record-replay.md#tidy-code-from-a-recording)
  therefore keeps every visit, and a workflow may hold a save only when the
  recording has a marked one.
- **Rows are recorded by number.** The cursor on a row of a table or list is
  a step before the button or key that acts there. When the script does not
  say the whole cell of a grid, the replay stops at that step.
- **Checks** are proposed from the last screen: stop while the result is
  still on the screen. A document number is captured when the status bar
  shows it then. None is proposed when SAP GUI's recorder was stopped by
  hand before `record stop`.
- **One session.** What you do in a window you open meanwhile (`/o`, or
  System > Create Session) is not recorded. `stop` says so, names the window
  and the step that opened it, and that step carries a note.

**The raw script is deleted.** SAP GUI writes the script to
`%APPDATA%\SAP\SAP GUI\Scripts`, with everything you type in it, a
password too. The server deletes it at stop, when recording fails, and when
the server ends. If the server's PowerShell host was killed, the next one
deletes it when it starts. When it cannot be deleted, `stop` names the file.

A password typed into a password field is dropped, with a note on the step
after it. A value typed into a field whose technical name looks secret, or
into a list cell (which has no name), becomes `${password}` or `${secret}`,
which the replay asks for. The script has no labels: a secret typed into a
field that only its label gives away is written as typed, so check the file
before you share it.

With [`SAP_MASK_FIELDS`](../security.md#masked-fields) set, every value typed
into a field becomes `${masked}`, `${masked_2}` and so on, listed or not: the
list may name a field by its label, which the script does not have. Each
value gets its own variable, also two values of one field; the same value
typed again keeps its variable. The replay asks for each.

**The recording has a PowerShell host of its own**, which is sent nothing
else: a step in another session that runs out of time or stops at a
breakpoint restarts the server's other host, and the recording goes on.
That host attaches to SAP GUI once more at `record start`, so SAP GUI's
notice "a script is attaching", when it is on, asks once more then. If the
recording's own host is killed, SAP GUI ends the recording. `stop` then
says that it is lost: start it again.

The replay is the same as for any recording: with `SAP_WRITE=off` it stops at
your Save as [PREPARED](record-replay.md), for you to save.

Checked live on 2026-12-21 and 2026-12-22 on SAP ECC with SAP GUI 8.00,
writes off, builds `cd6de660`, `659c2d62` and `80225adb`: `record start
--person` and `record stop` on a VA03 done by hand, its checks accepted,
and the replay in a new logon; an agent's okcode during the recording was
refused; a VA01 ended with Ctrl+S stopped the replay as PREPARED; with the
host killed, `stop` said the recording was lost; SAP GUI's recorder
stopped by hand; `SAP_MASK_FIELDS`; a window opened with `/o`. On
2026-12-23 (build `1ee78fef`) a step another process of this package sent
was refused. On 2026-12-25, with version 0.9.0, the VA03 replay in a new
logon passed again, and the VA01 stopped as PREPARED again. Not yet run
live: SAP GUI's notice "a script is attaching" and read-only scripting on
the SAP system (settings the lab does not change), and a step in another
session that times out during a recording, which its own host keeps on.

## Checks proposed at Stop

A replay checks only what you tell it to. At Stop, the server proposes
checks from what the recording saw:

- a document number in the success message after a save, captured as a
  variable (`${order}`): the steps after it use the number SAP makes at
  each replay;
- that success message (a long number in it matches any number);
- the last screen's title and transaction;
- up to five labelled fields with a value on the last screen, read-only
  ones first. A field that shows another field's label gets none: in SAP
  GUI, VA03's currency (VBAK-WAERK) shows "Net value", the label of
  VBAK-NETWR.

A date near the day of the recording that no step typed into that field,
and a time of day, are proposed by their shape, not as recorded: SAP may set
them from the day and time it runs (a requested delivery date, a document
date). The proposal says so, for example `field "Req. deliv.date"
(RV45A-KETDAT) is a date after step 8 (not "23.12.2026": no step typed it
there, and SAP may set it from the day it runs)`. Accepted, the check passes
on any later day. A date typed into a field is checked there as typed: the
replay types it again. With `SAP_MASK_FIELDS` set after the recording, the
proposal of a listed field leaves its date out.

A value with a password or a secret in it is never proposed. Proposals are
saved in the file under `proposed`, and are not checks until you accept
them: a replay and the exports leave them out.

Accept them in one click:

- in the side panel: Stop lists them, each ticked; press **Add checks**
  (or **Skip**);
- from the CLI: `sap-ui-automation checks <file>` lists them, `--accept all`
  (or `--accept 1,3`) adds them;
- the agent: `sap_record {"op": "assert", "accept": "all"}` after `stop`;
- the [library](#see-all-your-recordings) page lists them with the
  `checks` command to copy.

Accepting adds checks and captures to the steps; it adds no action. An
accepted capture makes the values typed after it `${order}`, and a replay
still sends every action, with that value filled in, through the guard. A
check on the document number accepted without its capture matches any
number.

## What is recorded

In Web GUI, the server reads what the page sends SAP at each step (one small
JSON request per round trip, with SAP's control ids). It adds nothing to
the page and reads no keystrokes. Each request becomes steps: the values
you typed, then what sent them (Enter, a button, a key, a tab). The screen
before and after each step is read as for an agent's step.

| What you do | Step |
| --- | --- |
| a command in the command field | `okcode` |
| a value typed into a field | `set` |
| Enter, F3, F8, Escape ... | `key` |
| a button | `press` |
| a tab, a radio button | `select` |
| a checkbox | `check` |
| a dropdown entry | `combo` |
| F4 on a field | `f4` |
| a tree node, selected or double-clicked | `tree` |
| a tree folder opened or closed (its expander) | `tree` with `"how": "expand"` or `"collapse"`, a read |
| a grid cell double-clicked | `grid` with `"how": "double"` |
| a right-click on a grid cell, then an entry of its menu | `grid` with `"how": "context"`, then `select` of the entry |
| a button of a grid's own toolbar | `toolbar` |

Each step is marked `"observed": true`.

A grid cell is recorded by its row and its column id, read from the screen
before the step (on a grid scrolled sideways, by the column's place). The row
is kept [by its cells](../concepts/recording.md#rows-of-a-grid-or-table), so a
replay finds it after sorting or new lines. Scrolling a grid is not a step: the replay scrolls to the row it
acts on. With writes off, a replay opens a context menu and chooses an
entry of a grid's menu by ALV's own function code for showing something
(`&FIND`, `&FILTER`, `&SORT_ASC`) when its text does not write; any other
entry, a tree's menu included, is judged by its text, as for an agent.

Something the server cannot map yet is kept as a step with `unmapped` and
a note. A replay stops there and says
so: do that part by hand, then go on with `"from"`. An export refuses such
a recording: the exported test would skip the step.

### Values SAP filled in

On a transaction's first screen SAP often fills in a value from its
memory, such as the last order in VA03. If you leave it as it is, Web GUI
does not send it. The recording then adds a `set` step marked
`"prefilled": true`, so the replay does not depend on what SAP remembers
on another session.

### Passwords

A value typed into a password field, or a field whose name looks secret,
is never written. The step types a variable with no value, `${password}`,
and the replay asks for it:

```sh
sap-ui-automation replay va03-by-hand.saptest.json --var password=...
```

Where SAP repeats the value (the status bar, the screen a trace keeps),
the file has `***` in its place, and a trace keeps no screenshot of a
screen that shows it.

The replay shows the value as `***`: in its answer, `--json` and the
JUnit report. A value shorter than 3 characters is `***` as the variable
but is not looked for in other text, as in the ledger. Replaying several
files in a row, each gets the real value.

An export reads the value from `SAP_VAR_<NAME>` (`/password:` for VBS)
and stops when it is not given. Cloud ALM and Gherkin write that it must
be given.

Through the [Chrome extension](chrome.md), a request that
carries a password never reaches the server. The step that sent it is kept
as one done by hand, `[not replayable: a step whose content was kept
back]`: a replay stops there. Do that step yourself, then go on from the
next one (`sap_replay` with `from`).

A cell in a list (such as a function module's test screen) has no label:
the texts left of it on its row name it, so a cell on a `PASSWORD` row is
one too. A step done by hand is in the ledger as `by hand`.

Other typed values are written as typed, as in any recording.

## The guard

The guard cannot stop your own click: with `SAP_WRITE=off`, your Save is
"the agent prepares, you save". Each step is still rated on the screen
before it, as advice in `risk`. A step rated `commit` that SAP answered
with a success message is marked `"wrote": "observed"`.

A replay decides every step live, as always: with `SAP_WRITE=off`, a step
that may write is refused at replay, whoever recorded it.

The [ledger](../concepts/safety.md#the-ledger) lists your steps with
`via: "person"`. `ledger --writes` lists those that may have written, such
as a Save you did by hand, marked `person`.

## Replay

```sh
SAP_WRITE=off sap-ui-automation replay va03-by-hand.saptest.json
```

or `sap_replay {"name": "VA03 by hand"}`. A person recording has only the
checks you accepted at Stop ([above](#checks-proposed-at-stop)). Add more
with [tidy](record-replay.md#tidy-code-from-a-recording) or by editing the
file.

Checked live on 2026-12-06, in a browser the server attached to
(`SAP_CHROME_CDP`), on SAP ECC and S/4HANA Web GUI: VA03 done by
keyboard and mouse (the order typed, or left as SAP filled it in), a tab,
Back; F4 and Escape; a checkbox; replayed with `SAP_WRITE=off`, all steps
passed. A person's recording replayed with writes on: unverified.

Checked live on 2026-12-21 on SAP ECC and S/4HANA Web GUI, in the Chrome
the server starts (`SAP_BROWSER=launch`) and through the extension
(`SAP_BROWSER=extension`, Start and Stop in the side panel, the name
field, Open the library): SE16N on a table, a grid cell double-clicked,
Escape, a right-click on a cell and Find in its menu, Escape, Back; 11
steps, none unmapped, each replayed with `SAP_WRITE=off`, all steps
passed. Through the extension, the replay runs once the agent's server
that held the recording has ended: the extension talks to one server at a
time.

Checked live on 2026-12-21 on SAP ECC and S/4HANA Web GUI, in all three
modes (attach, launch, extension): VA03 done by scripted keyboard and
mouse input in the tab, with the 8 checks proposed at Stop accepted
(`checks --accept all`, or the panel's Add checks command). Each recording passed 3 of 3 steps and its 8 checks
with `SAP_WRITE=off`: right after the recording, in a new session, and
after a full logoff in a new browser profile. On 2026-12-22, a day later,
each passed again with build `cd6de660`. Details:
[What was checked](../concepts/recording.md#live-matrix-2026-12-21).

## See all your recordings

```sh
sap-ui-automation library --open
```

writes one page that lists every recording and workflow in
`SAP_RECORD_DIR` and its subfolders: whether a person or an agent did the steps, when, on
which system and transaction, its steps, whether it writes, and its last
replay. Either one can start a recording. Each entry
links to its trace page and gives its replay and export commands. The page
is local and goes to your state folder, not into the recordings folder:
[library](../reference/cli.md#library).
