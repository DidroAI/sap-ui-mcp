---
title: "MCP tools for SAP: sap_look, sap_act and more"
description: "Every tool of the sap-ui-automation MCP server, what it does and when it is listed."
---

# MCP tools

The server's tools, under the server name `sap-ui-automation`. Five are
always listed: they find the open SAP sessions and read and act on them.
Three turn what the agent did into a test when you turn them on
(`SAP_RECORD_TOOLS=on`): they are off by default because every tool's
description is sent to the model on every call. Two more list and log on
to the systems registered in the Chrome extension (`SAP_BROWSER=extension`),
and three save and run test code when you turn them on (`SAP_CODE_TOOLS=on`,
which lists the record tools too,
[Configuration](configuration.md#recording-and-files)). Without the record
tools, the CLI (`sap-ui-automation record`, `replay`) and the extension's
Start recording button still record.

| Tool | Does | Listed |
| --- | --- | --- |
| [`sap_sessions`](#sap-sessions) | lists the SAP sessions open on this machine | always |
| [`sap_use`](#sap-use) | makes a session the active one | always |
| [`sap_look`](#sap-look) | the screen as text | always |
| [`sap_act`](#sap-act) | one action, or several (`actions`), then the new screen | always |
| [`sap_screenshot`](#sap-screenshot) | a PNG of the window or tab | always |
| [`sap_history`](#sap-history) | the session's recent actions and what each led to | `SAP_RECORD_TOOLS=on` |
| [`sap_record`](#sap-record) | records the run as a test | `SAP_RECORD_TOOLS=on` |
| [`sap_replay`](#sap-replay) | runs a recorded test again, with no model | `SAP_RECORD_TOOLS=on` |
| [`sap_systems`](#sap-systems) | lists the SAP systems registered in the Chrome extension | `SAP_BROWSER=extension` |
| [`sap_logon`](#sap-logon) | opens a registered system and logs on; the server never sees the password | `SAP_BROWSER=extension` |
| [`sap_library`](#sap-library) | find workflows or read their editable TypeScript | `SAP_CODE_TOOLS=on` |
| [`sap_workflow_save`](#sap-workflow-save) | checks and saves a `*.sap.ts` test | `SAP_CODE_TOOLS=on` |
| [`sap_workflow_run`](#sap-workflow-run) | runs a saved `*.sap.ts` test | `SAP_CODE_TOOLS=on` |

Source: [`src/mcp/server.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/mcp/server.ts),
[`src/mcp/record-tools.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/mcp/record-tools.ts)
and [`src/mcp/code-tools.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/mcp/code-tools.ts).
The parameter tables below are the tools' input schemas: a test
([`test/repo/docs-reference.test.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/repo/docs-reference.test.ts))
compares this page with what the server lists over MCP, by default, with
the extension, with `SAP_RECORD_TOOLS=on` and with `SAP_CODE_TOOLS=on`. Older clients can still call
`sap_code_library`, `sap_code_save` and `sap_code_test`: they are the
same tools as `sap_library`, `sap_workflow_save` and `sap_workflow_run`,
and are not listed.

## Annotations

The MCP annotations each tool declares. Clients use them to decide what to
ask the user before a call; the server's own guard does not read them.

| Tool | `readOnlyHint` | `destructiveHint` | `idempotentHint` | `openWorldHint` |
| --- | --- | --- | --- | --- |
| `sap_sessions` | true | | true | false |
| `sap_use` | true | | true | false |
| `sap_look` | true | | true | false |
| `sap_act` | false | see below | | false |
| `sap_screenshot` | true | | true | false |
| `sap_systems` | true | | true | false |
| `sap_logon` | false | false | false | false |
| `sap_history` | true | | | false |
| `sap_record` | false | false | | false |
| `sap_replay` | false | see below | | false |
| `sap_library` | true | | | false |
| `sap_workflow_save` | false | false | | false |
| `sap_workflow_run` | false | see below | | false |

An empty cell means the tool does not set that hint. `destructiveHint` on
`sap_act`, `sap_replay` and `sap_workflow_run` follows the settings: true with
`SAP_WRITE=on` (the default) or `SAP_ALLOW_LOGOFF=on`, where a write or a
log off can run; false under `off` without `SAP_ALLOW_LOGOFF=on`, where
the server refuses them. Clients that ask before each call of a
destructive tool (Codex, for one) then ask before each call of these
tools; the server asks nothing itself. `sap_use` is
read-only for SAP: it changes only which session the other tools use by
default. `openWorldHint` is false because the tools work in one closed SAP
system, not the open web.

## Common rules

- **`session`** (optional on most tools): which session to work in. A number
  from `sap_sessions`, a session id, a system id, a transaction, or a
  surface name (`sapgui`, `webgui`, `webdynpro`, `fiori`). Omit it to use the active session. For targeted work use the exact id on each call. If that id is unavailable, list sessions again and verify the intended target before retrying.
- **One call at a time per session.** A second call on the same session
  waits until the first has ended. When it waited, the first line of its
  answer says how long.
- **Errors** come back as a tool result with `isError: true` and a text
  that says what was wrong and what to do instead.
- **Every tool checks the session against `SAP_ALLOW_SYSTEMS`** each time it
  is called ([Configuration](configuration.md)).
- **Structured output** is off by default. With `SAP_STRUCTURED=on`, see
  [Structured content](#structured-content).

## sap_sessions

Lists the SAP sessions open on this machine: SAP GUI windows, and Web GUI,
Web Dynpro and Fiori tabs in Chrome.

Parameters: none.

Returns: one line per session.

```
1. * webgui ABA (800) DEVELOPER   VA03     "Display Sales Order: Initial Screen"  [browser tab "..."]  origin=https://myhost:44300  id=chrome:...
```

- the number to pass as `session`;
- `*` marks the active session;
- surface, system and client, user, transaction, window title;
- where it is (`[SAP GUI ABA (800), session 1]` or the tab), the origin for
  a browser tab, and the session id;
- with `SAP_WRITE_SYSTEMS` set, `writes off (not in SAP_WRITE_SYSTEMS)` on
  a session of a system it leaves out, or whose system it cannot read. A
  launchpad whose app runs on a system the list leaves out is not marked;
  the write is refused in that app.

It also says when no session was found, how many sessions of systems
outside `SAP_ALLOW_SYSTEMS` are hidden (for a launchpad that names no
system, the `origin:` entry that would allow it), and the reason a surface
could not be searched (for example, SAP GUI scripting is off).

Several sessions can work at once: give each task its own session and
pass its id as `session` on every call. `sap_act` with `newSession` opens
another session of the same logon, and with the extension `sap_logon`
with `newSession: true` logs on in a new window. How, and what to do when
an id expires: [Several sessions at once](../guides/sessions.md).

## sap_use

Makes a session the active one for `sap_look`, `sap_act` and the others.
Every other tool also takes `session` for a single call.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `session` | string | yes | number, id, system or transaction from `sap_sessions`, or a surface name: `sapgui`, `webgui`, `webdynpro`, `fiori` |

Returns: the whole screen of that session, in the compact view.

## sap_look

The current screen as text: a header (transaction or app, program, screen
number, system when known), then one line per control with its id, type,
label, value and state. Tables come as rows; popups as their own windows.
See [The screen view](../concepts/screen-view.md).

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `session` | string | no | the session; default the active one |
| `full` | boolean | no | the full view: every id, every column, each toolbar button and its key on a line of its own. Larger |
| `diff` | boolean | no | only what changed since the view you got last |
| `id` | string | no | one control, whole: all entries of a dropdown, all rows read of a grid, table, tree or list. `"mbar"` lists every menu entry. `"help:<id>"`: SAP's F1 help of that field; `"help"`: a report's documentation (see below) |
| `rows` | string | no | with `id`: a range of rows counted from 0, such as `"120-180"` (also `"120"`, `"120 to 180"`, `"120..180"`). The control is scrolled there. At most 200 rows per call |
| `cols` | string | no | with `id`, for a grid or a table control: only these columns, by id or title, comma-separated (`"VBELN,NETWR"`); `"*"`: every column (a Web GUI table control is scrolled sideways to each), each row once, cut at 30,000 characters with the call that reads on. Without `rows`: rows 0 to 49 |
| `query` | string | no | only the lines that hold this text or a part of an id, in any case (`"a b"`: a line with both, else the lines with either; `"a\|b"`: either; quoted: one text), with the header, the status bar and the lines they sit in. Not in the compact view: the full view, in the same call. With `full`, the full view. With `id` of a grid, table control, tree or list: its rows that hold the text, among all its rows (read as `rows` reads them, 1,000 at most per call); `"BUKRS=1000"` (`<column>=<value>`) matches the rows whose cell in that column is the value; `"VKORG=1710&VTWEG=10"`: both (`&` binds before `\|`). With `rows`, those rows only (`"120"`: row 120). At most 200 rows are shown, without a grid's columns empty in all of them (named in its line); the answer names the call that shows the others, or that searches on, and on a maintenance view with a term on its first column, Position |

Returns: text.

- Without `id`, the whole screen (or with `diff`, the changes). The server
  remembers this view: later `sap_act` answers count changes from it. A
  control shows every row up to 120, else 50, with the `sap_look` call that
  reads the rest.
- With `id`, only that control. What the server holds as "the screen you
  saw last" does not change.
- With `query`, the lines found, under a `QUERY "...": 3 of 120 lines match`
  line; none found says so, with what to try. A table the view shows only
  part of is named, with the `id`, `rows` and `query` that search its rows.
  Like `id`, it does not change
  what the server holds as the screen you saw last. With `id` of a control
  with rows, the rows found, and a last line `(QUERY "...": 3 rows match among
  rows 0 to 259 (all rows read); ...)`. Every column is searched: the columns
  of a Web GUI table control out of view are read too. A longer control is
  searched 1,000 rows at a time; what a search could not check (the rows
  after, rows SAP did not show, columns it could not reach) is said with the
  count, `no match in rows 0 to 999 of 13498, not all searched: rows 1000 to
  13497 are not searched yet, ... searches on`, never as "no row matches".
- `rows` or `cols` without `id` read the only grid, table, tree or list of
  the screen. With several or none, the answer names them and shows the
  screen; it is not an error.
- With `id` `"help:<id>"` (SAP GUI by scripting and Web GUI), SAP's own help
  of a field, read as a person reads it: the cursor on the field, F1, the help
  window's text, its Technical Information (table, field, data element,
  program, screen), then every window it opened closed again. Each of these
  steps is an action the guard judges as it judges `sap_act`, so it runs with
  writes off and stops where the guard refuses; a step rated a write is never
  sent, writes on or off, and nothing else is sent. On SAP GUI a key (F1,
  F12) is sent only when the window it is for is the one that gets keys. A
  window that cannot be closed, or may still open, is said, with the screen,
  as an error; so is a main window that is not as it was before. SAP GUI
  scripting cannot read the help text (it is HTML): the answer says so and
  gives the technical information, or says that it found no Technical
  Information button. With SAP's default F1 setting (Help > Settings > F1
  Help: "in Performance Assistant") SAP GUI shows the help in a window of its
  own, outside the scripting session: the answer names it, says that a Web
  GUI session reads the text ("in Modal Dialog Box" brings a field's
  technical information only), and closes the window its F1 opened, as a
  person's x does (one open before is left). Any other window that opens
  outside the session meanwhile is named and left open. `"help"` presses the documentation button
  of a report's selection screen, reads the documentation and closes it (or
  goes Back from it); a screen without one is said, and nothing is sent. F1
  that leads to another screen is said, with the screen, and not pressed away.
  A whole answer about a control of the main window is kept per session and
  screen: asked again, it comes back without a step (not for a grid, table or
  tree, whose help is the cell's, nor a popup's field). Not in a step of
  `actions`.
- On Fiori, `id` reads one control whole, including the part of a table
  below the fold; with `rows` and `cols`, those rows of a table and its columns by title. A growing list loads the rows of the range first, 120 at most per read. A column the table hides is named, with the call that shows it (`select` with `col`), and a table says the order of its rows (`sorted by Posting Date descending`) when it is known.

## sap_act

One action on the screen, by an id from `sap_look`, or several actions in
one call. Answers with a line that says what was done, then the new screen,
or only what changed when the screen is the same one.

The action's fields go at the top level of the call:

```json
{"do": "set", "id": "ctxtVBAK-AUART", "value": "OR"}
```

| Parameter | Type | Meaning |
| --- | --- | --- |
| `do` | one of `set`, `press`, `click`, `key`, `select`, `check`, `combo`, `okcode`, `f4`, `focus`, `dblclick`, `tree`, `grid`, `toolbar`, `scroll`, `open`, `look`, `readTable` | the verb. Needed for one action; left out with `actions`. `look` is not an action: the answer is the screen. `readTable` reads a table's rows in SE16N, in one call ([Actions reference](actions.md#readtable-rows-of-a-table-in-one-call)) |
| `id` | string | the control, from the view |
| `value` | string, number or boolean | `set`, `check`, `okcode`, `select` with `row` |
| `key` | number, string or object | `key`, `combo`; `open` on Fiori (an object's key) |
| `row` | number | a row of a grid, table, list or Fiori/Web Dynpro tree (from 0); an ABAP editor line for `set` (from 1) |
| `col` | string | a grid column, a tree item |
| `how` | string | `grid`, `tree` |
| `node` | string | `tree` |
| `path` | list of strings, or one string with `>` between them | `tree`: the node texts (or keys) from the top down to the node, in place of `node` |
| `button` | string | `toolbar`; on Web Dynpro, `press` of a menu entry |
| `to` | number or string | `scroll` |
| `app` | string | `open` (Fiori, Web Dynpro) |
| `timeout` | number | seconds the step may take, up to 600 (SAP GUI and Web GUI; default 180, and 60 with the network reader) |
| `newSession` | transaction code | open another SAP GUI or Web GUI session of the source logon, e.g. `VA03`. With `actions`, they run in the new session. |
| `actions` | list of actions, at most 20 | several actions in one call, in place of `do` and its fields ([below](#several-actions-in-one-call)) |
| `session` | string | the session; default the active one |
| `full` | boolean | answer with the whole screen, not the changes |

Every verb and field: [Actions reference](actions.md). No field is required
by the schema; the server checks the rest (a `do` it knows, a whole `row`,
a known `key`) and says what is missing. Sending `do` and `actions` in the
same call is refused, unless the action is a copy of the first step (the
batch runs) or `actions` is empty (the action runs). Beside `actions`, a
`timeout` goes to every step that has none, and an `okcode` runs first, as
step 0 (the answer keeps the numbers of your list). On one action, `show` is ignored (the answer shows the screen),
`expect` runs it as a batch of one step, and `unseen` is refused (it
belongs to a step of `actions`).

With `"timing": true` (or `SAP_TIMINGS=on`) the answer adds a line that
says where the time went; a batch says it with `SAP_TIMINGS=on`, step by
step. `timing` is not in the schema: the input accepts other keys and
passes them on.

Returns: text, in this order:

1. what was done (`set wnd[0]/usr/ctxtVBAK-VKORG`), and the timing line
   when asked for;
2. when the status bar holds an error, a warning or an abort: a line
   `STATUS E: ...` with what to do about it;
3. the `code:` line, while a recording is on (see the tip below);
4. an empty line, then the screen: `This is the whole screen.` and the
   view, or the changes.

The change marks:

| Mark | Line |
| --- | --- |
| `~` | a line whose content changed, as it is now |
| `+` | a new line |
| `-` | a line that is gone |
| `=` | an unchanged line, for context |

The whole screen is sent on a new transaction, screen or popup, when the
changes are not much shorter than the screen, with `full: true`, and always
with `SAP_VIEW=full`.

Other answers:

- **Refused:** `Refused: <reason>` (`isError`). The guard, the command-field
  rule or the transaction lists said no. With writing off, a write on a
  screen the user can see is "left for the user": the agent stops and asks
  the user to press the control the answer names (label and id), and stays
  there; the document stays locked until the user saves or leaves
  ([The agent prepares, you save](../concepts/safety.md#the-agent-prepares-you-save)).
  Where nothing is open for change, the answer says nothing is locked. In a
  headless SAP window the agent tells the user the values it prepared, to
  enter and save in their own SAP, and leaves without saving.
  An action refused only because nothing says it is safe (a button the
  server does not know) instead names the controls that only move or read
  (a tab, Back, Display), each judged on its own; it asks the user without
  telling the agent to stop, so the agent goes on with the task.
  Leaving with `/n` discards unsaved edits: preserve existing work unless
  the user authorizes discarding it.
  With a popup open, the refusal says to close the popup first
  (Cancel/Escape) before leaving: SAP takes no `/n` while it is open.
- **Not run, the screen moved:** `Not run: it may write, and SAP is not on
  the screen you last saw: it is now ...`, then the screen. A write runs
  only on the screen the server last showed the agent; sent again, it runs
  ([Safety model](../concepts/safety.md#a-write-goes-only-to-the-screen-the-agent-saw)).
  This also holds for the first write of a batch.
- **Failed:** the reason, a `Next: ...` line when a field is closed or a
  control does not scroll, then where the session is: one line when the
  screen is as the agent saw it last, otherwise the screen.
- **`/o<transaction>` on SAP GUI and Web GUI:** the new session becomes the
  active one, and the answer says so.
- **Landed in a refused transaction** (through a menu, a favourite or a
  tree): the server leaves it with `/n` and says so (`isError`).

::: tip The SDK line
While a recording is on, every `sap_act` answer of an
action that ran has a line such as `code: await sap.set("VBAK-VBELN", "4711");`:
the [SDK](../guides/sdk-tests.md) call that repeats the action. Without a
recording there is no such line. `SAP_CODE=on` adds it always,
`SAP_CODE=off` never, also while recording. `sap_record {"op":"code"}`
gives the whole script with or without the line.
:::

### Several actions in one call

`actions` runs up to 20 actions in order and answers once (a longer list
is checked whole, its first 20 run, and the answer names the rest to send
next):

```json
{"actions": [
  {"do": "set", "id": "ctxtVBAK-AUART", "value": "OR"},
  {"do": "set", "id": "ctxtVBAK-VKORG", "value": "1000"},
  {"do": "key", "key": 0}]}
```

Each entry takes the fields of one action, plus:

| Field | Type | Meaning |
| --- | --- | --- |
| `expect` | object | what this step knows will happen, so the batch goes on through it: `screen` (the screen number, string or number), `transaction`, `title` (text the title contains), `status` (`S`, `I`, `W`, `E`, `A`, or text of the message), `popup` (true or false) |
| `show` | boolean | add the screen after this step to the answer |
| `unseen` | boolean | let a write run on a screen the batch reached after you sent it |

Before anything runs, the whole batch is read: an entry that is not a valid
action, an unknown key in `expect`, a command the transaction lists refuse,
or a `/o...` command (send it on its own) refuses the batch, and nothing
runs.

Then each action is judged by the guard when its turn comes, on the screen
as it is then, as if it were sent alone. The first one, like a single
action, waits until SAP is done with a step sent before the call (at most
15 s); if SAP is still working, or (network reader) its answer to that step
was lost, nothing runs (`stopped.why` is `busy` or `lost`). The batch holds the session: no
other call runs in between. It ends before the next action when:

- an action fails or is refused;
- a popup opened;
- the status bar shows an error, a warning or a termination (a `set`,
  `check` or `focus` does not end it on a message that was there before);
  a warning an Enter raised on its own screen is first accepted with
  Enter, up to 3 in a row, each judged by the guard as a typed Enter and
  named in the Enter's line. When that Enter fails, the batch ends: it may
  have reached SAP, so look before you send anything. Not a warning that
  was there before the Enter (Save may have raised it), nor one SAP shows
  again, nor after an Enter that may write. An action that may
  write does not run after such warnings in the same batch;
- the screen is another one (transaction, program or screen number; in
  the launchpad's Web GUI frame, also the frame's transaction). The next
  action goes on when its id is on the new screen and it may not write; a
  key names no control there, so it waits: send it in the next call. In a
  later batch, `"expect":{"screen":"*"}` on the action before such a key
  lets it go on;
- a step's `expect` is not met;
- a tab a step selected is not the open tab after it (SAP keeps the tab
  when a field of it is wrong);
- SAP is still working on the step;
- a step names a row of a table control (`"row"`) that an earlier step
  moved and the agent did not (SAP's Position, an Enter), and the row's
  number is below the new top row or below the number of rows in view (a
  number that may count from the top of the view). Rows are numbered from the table's first row, not from
  the top of the view: after Position and Enter, `"row":0` is the table's
  first row, not the one Position found. The line of the step that moved
  the table says where it begins now (`2. key 0 (tblX now starts at row
  164: SaTy=OR; ...)`);
- an action that may write ran: its line keeps SAP's message from right
  after it (`3. key Control+s (SAP said "S: Document 100000010 was
  posted")`), and no later step runs, even when SAP stays on the same
  screen. Read the message before going on. A button that is a write only
  because nothing says it is safe (a dialog's OK, "Add Row", a toggle)
  does not end the batch when SAP shows no message and no new popup after
  it and stays on the same screen: its line says `(SAP showed no message, so the batch went on)`. Save,
  Post, Ctrl+S and other writes named by their words, id or handler always
  end it;
- SAP's message after a step says it saved (posted, saved, created,
  changed...), whatever the guard rated the step: the Enter that accepts a
  Save's warning posts. Its line keeps the message (`1. key 0 (SAP said
  "S: Document 100000104 was posted ...")`), and no later step runs. Any
  other new success or information message is kept on its step's line
  too, and the batch goes on.

`expect` lets the batch go on through what it names: `{"screen":"4001"}`,
`{"popup":true}`, `{"status":"W"}`. None of these end the batch after its
last action. No `expect` lets a batch go on past a write.

An `okcode` that opens a transaction (`/nVA03`, `/*VA03`) needs no
`expect`: the batch goes on into that transaction's first screen, as if
the step said `{"transaction":"VA03"}` (in the launchpad's Web GUI frame, the
frame's transaction meets it). So a batch can start with the
transaction and fill its first screen in the same call. The actions after
it are still checked one by one: an id that is not on that screen fails
and ends the batch, and a write there needs `unseen`. In a transaction,
`/nSMEN` is sent as `/n`: SAP would leave the transaction, then answer
"Cannot start transaction SMEN". On SAP Easy Access and on SAP's start
screen it is sent as written. SAP Easy Access is `SMEN`, `SESSION_MANAGER`
or `S000` depending on the system and the surface: `/nSMEN` and
`/nSESSION_MANAGER` are met by any of them.

**A write never runs on a screen the agent has not seen in the batch.** An
action that may write, after the first, does not run when the screen or
the popups are not the ones the agent saw when it sent the batch (an
`expect` let it go on through a new screen). SAP raises no message for
wrong but valid data, such as another customer or a zero price, so the
stop rules cannot catch it. The answer says so and shows the screen; send
the write again from there, or mark the step `"unseen": true` when you know
that screen. A refusal from the write setting still comes first. The
first action of a batch, when it may write, must find SAP on the screen
the server last showed the agent, as a single write must; otherwise the
batch stops before it (`Ran 0 of N actions. Stopped: action 1 (...) did
not run: ...`) and shows the screen.

The answer:

```
Ran 2 of 3 actions. Stopped: after action 2, the status bar shows E: Fill in all required fields. Action 3 did not run.
1. <what action 1 did>
2. <what action 2 did>
STATUS E: Fill in all required fields  (error: correct the input it names, then Enter)

<the screen>
```

- The first line is `Ran N actions.` when all ran, or
  `Ran K of N actions. Stopped: <why>.` with the actions that did not run.
- `Action N: expected ...` when the last step's `expect` was not met.
- One `n. <note>` line per action that ran, and with `show`, the screen
  after that step between `---` lines.
- While recording: `code:` and one SDK line per action.
- Then the status line and the screen, once.

A batch is an error result when an action failed or was refused.
While a recording is on, each action of a batch is its own step.

When the client sends a `progressToken`, each action that ran is a
`notifications/progress` (`progress` of `total`). When the client cancels
the call, the action running ends and the ones after it do not run.

## sap_screenshot

A PNG of the session's window or tab, for charts, HTML panels and visual
checks.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `session` | string | no | the session; default the active one |

Returns: one image content item (`image/png`, base64). On SAP GUI for
Windows the window must not be minimized.

Password fields are boxed black, and so are the fields that
`SAP_MASK_FIELDS` lists, with their values elsewhere on the screen
([Security](../security.md#screenshots)). With a list, a line of text after
the image says what can still show. Where boxing is not possible, there is
no image and the answer says why.

## sap_history

Listed only with `SAP_RECORD_TOOLS=on` (or `SAP_CODE_TOOLS=on`). The session's recent actions on this server, oldest first, each with what
it led to: the screen and SAP's message, or the error. For an agent that
finished a task and wants to keep the steps that worked
([Reusable workflows](../guides/workflows.md)).

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `session` | string | no | the session; default the active one |
| `lastSteps` | integer, 1–200 | no | only the last N actions; default all this server kept, up to 200 |
| `includeSdk` | boolean | no | add to each entry, in `sdk`, the SDK statement that repeats it, failed attempts included |

Returns: JSON text, `{"entries": [...], "source": {"session", "lastSteps",
"digest"}}`. Each entry pairs the action with the screen and SAP status it
led to, a dispatch error, or a note that the screen could not be read.
Typed values are in it, as typed; a password never is. Pass `source` to
`sap_workflow_save` to keep the reviewed actions with the workflow. The
history is this server's: another server, or this one after a restart,
has none.

## sap_record

Listed only with `SAP_RECORD_TOOLS=on` (or `SAP_CODE_TOOLS=on`). Records what `sap_act` does as a repeatable test, and marks what the test
must check. Explicit recording begins with `start`. Recent history is available after ordinary actions. Guide: [Recording and replay](../guides/record-replay.md).

| Parameter | Type | Used by | Meaning |
| --- | --- | --- | --- |
| `op` | `start`, `watch`, `stop`, `status`, `assert`, `capture`, `variable`, `note`, `undo`, `history`, `code`, `list`, `export`, `help` | all (required) | the operation |
| `name` | string | `start`, `watch`, `export`, `variable`, `capture`, `code` with `tidy` | the recording's name (`start`, `watch`, `export`, `code`), or the variable's name |
| `description` | string | `start`, `watch`, `variable` | a description of the test or the variable |
| `replace` | boolean | `start`, `watch`, `export` | `start`, `watch`: record over a recording of the same name; `export`: write over a file of the same name (a saved workflow or an edited export) |
| `check` | `status`, `field`, `title`, `transaction`, `text`, `visible`, `editable`, `checked`, `statusType`, `cell` | `assert` | what to check |
| `row` | integer or object | `assert` with `cell` | the row: its number now, or its cells (`{"VBELN":"4711"}`) |
| `col` | string | `assert` with `cell` | the column, by id or title |
| `id` | string | `assert` on a control, `capture` on a field | the control id from `sap_look` |
| `equals`, `contains` | string | `assert` | the expected value |
| `matches` | string | `assert` | a regular expression |
| `accept` | string | `assert` after `stop` | `all`, or the numbers (`1,3`) of the checks `stop` proposed for a person recording; `name` for another recording than the one just stopped |
| `value` | string | `variable` | the value it has in this recording |
| `from` | `status`, `field`, `title` | `capture` | where the value is read |
| `pattern` | string | `capture` | a regular expression whose first group is the value |
| `text` | string | `note` | what the last step is for |
| `to` | `calm`, `vbs`, `playwright`, `playwright-sap`, `sap-ts`, `gherkin` | `export` | the format |
| `lastSteps` | integer, 1–200 | `history`, `code` from session history | select the last N actions and return the source reference for `sap_workflow_save` |
| `tidy` | boolean | `code` | the recording tidied: detours, corrections and error round trips dropped, checks from what SAP showed |
| `session` | string | `start`, `watch`, `assert`, `capture`; `history`, `code` from session history | the session; default the active one |

What each operation answers:

| Operation | Answer |
| --- | --- |
| `start` | that recording started; it needs `name`, and says so with an example |
| `watch` | that a person recording started on the Web GUI, Fiori or SAP GUI (scripting) session: what the user does by hand there is recorded until `stop` ([Record a person](../guides/record-a-person.md)). In SAP GUI the steps are read at `stop`. Without `name`, `person <time>` |
| `assert` | the check as stored. Tried on the screen as it is now and refused if it does not hold. A field check without `equals`, `contains` or `matches` takes the field's value now. With `accept`: the proposed checks added, and those still proposed |
| `capture` | the value read; refused if `pattern` finds nothing. Needs `name` and `from` |
| `variable` | the variable and how many recorded steps now use it. Needs `name` and `value` |
| `note`, `undo` | the step it applied to. `undo` drops the last step from the file; SAP is not undone |
| `status` | the steps so far |
| `history` | the last 200 dispatched actions on this session, oldest first. Each entry pairs the action with its observed screen and SAP status, a dispatch error, or an unavailable-screen note. Copy `source` to `sap_workflow_save` to attach the reviewed history. |
| `code` | the recording so far as a `*.sap.ts` test. With no recording on, a draft of the actions this server ran on the session (the last 200) |
| `code` with `"tidy": true` | the recording that is on, or else the one `name` names (default: the one last stopped), tidied, then the removal log and a TODO list ([Tidy code from a recording](../guides/record-replay.md#tidy-code-from-a-recording)) |
| `stop` | where the file was written, with hints (typed values still fixed, a document number reused without a capture, no check at all) |
| `list` | the recordings in the recordings directory |
| `export` | the path written, then the file's text (cut after 6,000 characters). Without `name`, the recording last stopped |
| `help` | every op with an example of its fields |

Recordings are named, never addressed by path: they are read and written in
`SAP_RECORD_DIR` only. Recorded values are written to the file as typed,
except in password fields and fields whose name looks secret: those become
a variable with no value (`${password}`) that a replay asks for.

## sap_replay

Listed only with `SAP_RECORD_TOOLS=on` (or `SAP_CODE_TOOLS=on`). Runs a recording again on the session, step by step, with no model: the
same actions on the same ids, under the same write setting and transaction
lists as `sap_act`.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | no | the recording; default the one just stopped |
| `variables` | object of strings | no | values for the test's variables, such as `{"order": "4711"}` |
| `screens` | `strict`, `loose` | no | `loose`: landing on another screen than recorded is a note, not a failure |
| `choices` | `stop`, `continue` | no | a screen with a choice the recording does not have (availability control). `stop` (default): the step fails and names the ways on. `continue`: press its neutral Continue and say so |
| `from` | whole number, 1 or more | no | resume at this step, on the screen as it is. Without `variables`: with the variables the last run of this recording on this session (and system) in this server ended with; when it kept none (it restarted, or the run was on another session), the answer asks for `variables` again, which the failed run's `Variables` line lists. Refused when it would send a step again that the last run sent and that may have written (known while the server runs, also after the recording was edited) |
| `verify` | boolean | no | with `from`: the user did that step (they saved after a PREPARED run). It is not sent; its screen, checks and captures are judged, and the steps after it run. On Fiori, once the save's toast is gone, it cannot see the save: the CLI's `replay --verify` reads it by OData |
| `repair` | object | no | with `from`: a repair for that one step (below) |
| `format` | `text`, `json` | no | `json`: the result as data |
| `session` | string | no | the session; default the active one |

`repair` takes one of two shapes:

```json
{"why": "SAP asks for the company code first",
 "actions": [{"do": "set", "id": "ctxtBKPF-BUKRS", "value": "1000"}, {"do": "key", "key": 0}],
 "place": "after"}
```

```json
{"why": "a new order number each run",
 "capture": {"var": "order", "from": "status", "pattern": "Order (\\d+)"}}
```

- `actions`: at most 4, as `sap_act` takes them. `place`: `before` (then the
  recorded action runs), `instead` (they replace it), `after` (it already
  ran; they complete it).
- `earlier`: with `after` or a capture, actions an earlier try at this step
  already ran. They are not run again.
- `capture`: `var`, `from` (`status`, `field`, `title`), `id` for a field,
  `pattern`.
- Refused: a write the recorded step does not have, `before` or `instead` of
  a step that was sent and may have written, leaving the
  transaction, a typed value that is neither in the recording nor on the
  screen.

The answer of a failed replay says this shape and how to go on; the tool's
description does not.

Returns: pass or fail per step. The first line says `PASS`, `PASS ... WITH
NOTES` (the replay confirmed an informing popup the recording did not have,
or used a fallback id) or `PASS ... REPAIRED at step N`. On a failure: the
phase (`act`, `landing`, `check`, `refused`), the reason and the screen
there; the session stays on it. The answer ends with how to go on (`from`,
`repair`) and a warning not to replay to retry a failed write. A failed
replay is returned with `isError: true`. With `format: "json"`: the steps,
the phase of a failure, the full screen and the proposed test.

Refused while a recording is on: stop it first. Under `SAP_WRITE=off` a
step that may write is refused.

## sap_systems

Listed only with `SAP_BROWSER=extension`. The SAP systems registered in
the Chrome extension, one per line: name, address, client, saved user and
whether a password is saved for it. A system whose address is outside
`SAP_ALLOW_ORIGINS` says so.

Parameters: none.

Returns: text. With no system registered, it says how the user registers
one (the extension's side panel, Add this SAP page). It never asks for a
password.

## sap_logon

Listed only with `SAP_BROWSER=extension`. Opens a registered system in
Chrome and logs on: the extension fills SAP's logon page with the password
it keeps in the keychain, or SAP logs on by itself (single sign-on). The
server never sees the password.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `system` | string | yes | the system's name, as `sap_systems` lists it |
| `otherLogons` | `keep` | no | only after the user said so: SAP asks whether to end the user's other logons, and `keep` goes on without ending them |
| `newSession` | boolean | no | `true`: another session in a new window, even when one is open |

Returns: text. Logged on, open already, logged on by single sign-on, or
"ask the user to log on" when no password is saved; then the session's id,
whether it is `new` or `reused`, whether SAP shows the logon's system,
client and user (`verified`), and the session list. A rejected password is
left to the user. With `newSession`, an extension too old to open a new
window answers an error that says to update it.

<span id="sap-code-library"></span>

## sap_library

Listed only with `SAP_CODE_TOOLS=on`. Finds the workflows saved in
`SAP_RECORD_DIR`, or shows one.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `query` | string | no | keywords, searched in the names and the workflow headers. Omit it to list all |
| `name` | string | no | one workflow, by its exact name: its source and verification status |

Returns: text. A list: one line per workflow with its purpose, required
string inputs, what it verifies, the latest MCP attempt and the last
passing run of that exact source. Failures and drift stay visible until
the next run; a request refused before it ran (a missing input, a target
that does not match the lock) leaves the status as it was. Scripts without
a header appear by name. With `name`: the first text block is the exact
editable source, the second the verification status of that revision.

<span id="sap-code-save"></span>

## sap_workflow_save

Listed only with `SAP_CODE_TOOLS=on`. Checks a test written with the
[SDK](../guides/sdk-tests.md), then writes it to `<name>.sap.ts` in
`SAP_RECORD_DIR`. To keep a task you just completed, use `sap_history` to review its outcome and choose the steps to save.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | the test's name, as the recording's. A name, never a path |
| `code` | string | yes | the whole `*.sap.ts` file |
| `workflow` | object | no | `description`, `inputs` (required string names mapped to descriptions), and `verifies`. Optional `outputs` maps named string results to descriptions. Saved as a first-line JSON comment in the editable script |
| `source` | object | no | Copy the `session`, `lastSteps` and `digest` object returned by `sap_history` or in the draft’s first comment. Save those reviewed actions from this server in the library’s private `.workflows/` directory. Evidence includes the original typed values |

A successful save returns `Saved <path>` with the checks performed. A rejected save returns
`isError` with diagnostics and preserves the previous file. The checks: syntax, imports
(`expect`, `test`, `ExpectError`, and `type` imports from `sap-ui-automation/test`; `expect`, `ExpectError`, `Refused`, and `type` imports from `sap-ui-automation`), forbidden words, computed member access, and
commit parity (a call that may write only when the recording of the same
name has a write). Save also checks the workflow against the installed SDK types. Details and the risk:
[Reusable workflows](../guides/workflows.md).

<span id="sap-code-test"></span>

## sap_workflow_run

Listed only with `SAP_CODE_TOOLS=on`. Runs a test saved with
`sap_workflow_save` on the session through the test runner.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | the test's name, as saved |
| `variables` | object of strings | no | required named workflow inputs, or overrides for a legacy test’s `const vars` |
| `session` | string | no | the session; default the active one |

On success, the text includes an `Outputs` JSON object for workflows with declared results. With `SAP_STRUCTURED=on`, successful calls also return `structuredContent.outputs`. Inside the workflow, use `output("status", await sap.field(id).value())` while the result is on screen. Each declared name must be emitted exactly once across the workflow’s tests. Failed runs return no output values.

Returns: `PASS` or `FAILED` per test with its time; on a failure the error,
the line of the saved file, the `sap.step` it was in, the trace file and
the screen after the run (`isError`).
A test the guard stopped before its write with writes off is `PREPARED`:
not a pass and no error; the answer names the control the user presses.

- Save type-checks the submitted code and flags discarded promise calls. Await actions and screen assertions so their results count toward the run. Run reads the current file and repeats the syntax, import and write checks before execution.
- Each MCP workflow runs in its own worker. The 120-second limit covers loading the module, running its tests and cleanup. A shorter test deadline also stops the worker. Runs on different sessions can overlap.
- After a timeout, inspect the same session with `sap_look` and check the document status before repeating a posting. SAP can finish a command it already received. Later commands on that session wait for any in-flight driver call to settle.
- Workflows saved with input metadata are verified against a lock for that script revision in `.workflows/`. For older scripts the lock is `<name>.sap.lock.json`, which its first
  pass writes. Where SAP answers otherwise, it fails with `Drift`: the
  step, the action and the screen. Fix the code with `sap_workflow_save` if
  SAP changed ([Lock files](../guides/sdk-tests.md#lock-files)).
- The test runs under the server's `SAP_WRITE`, `SAP_WRITE_SYSTEMS`,
  `SAP_ALLOW_SYSTEMS`, `SAP_ALLOW_TCODES`, `SAP_BLOCK_TCODES` and
  `SAP_ALLOW_LOGOFF`, on the server's session. A test cannot widen them.
- Refused while a recording is on.

## Reading answers from code

Answers are text. Code that reads them without `SAP_STRUCTURED=on` can rely
on this order for `sap_act`, top to bottom (each line only
when it applies).

1. `(This call waited N s for the call before it on this session ...)`:
   another call on the same session ran first.
2. The action's note: `did set`, `pressed btn[8]`, ... For a batch, the
   header line instead: `Ran N actions.` or
   `Ran K of N actions. Stopped: <why>. Actions J to N did not run.`, then `Action N: expected ...` when
   the last step's `expect` was not met, then one `n. <note>` line per
   action that ran. When SAP was not on the screen of your last view (another
   program or person moved it, SAP finished a step after its answer, a replay
   ran), `SAP was not on the screen you last saw: ...` names the screen the
   action ran on (a batch: right after its header line), and the screen below
   is whole. After a readTable, which leaves SAP on SE16N's list, the screen is
   whole without that line.
3. `STATUS E|W|A: <message>  (<what to do>)`: an error, warning or
   termination in the status bar, said before the screen.
4. `code: await sap....;` (one action), or `code:` followed by one line per
   action (a batch): only while recording, or with `SAP_CODE=on`.
5. An empty line, then the screen: `This is the whole screen.` and the
   whole compact view (it starts with `TRANSACTION ...` or the Fiori app's
   header), or on the same screen
   `CHANGED n of m lines (same screen; every other line is unchanged):` (Fiori,
   another route of the same app: `same app, the page changed`) followed
   by `~`, `+`, `-` and `=` lines, or `NO CHANGE on the screen (n lines, exactly as in your last view).`. A
   diff that left out an E, W or A status bar line ends with
   `= sbar  status  <type>: <message>`; after a key, press, okcode or
   click sent to SAP, any status bar message does, also one the same as
   before.

A refusal or a failure is an error result (`isError: true`) whose first
line is `Refused: ...` or the failure; after it, `Next: ...` for a closed
field, then where the session is (`The screen is as you last saw it: ...`)
or the screen. A failed batch puts the header line first, then the screen.

An action that ran, but whose screen could not be read after it, is no error
result: the answer says `It ran, but the screen after it could not be read
(...)` (`It ran and may have written ...` for a write or a change of a
draft) and shows no screen. A batch stops there. Look at the screen before you send anything again.

### Structured content

With `SAP_STRUCTURED=on`, the answers code reads also carry
`structuredContent`, and the tools declare output schemas. The text stays
the same. Off by default: clients differ on an answer with both, and the
default should not cost tokens.

| Tool | `structuredContent` |
| --- | --- |
| `sap_sessions` | `{sessions: [{n, active, id, surface, system, client, user, transaction, title, where}]}` |
| `sap_act` | `{ran, total, stopped?: {why, text}, screen: {transaction, program, number, title, popup}, status?: {type, text}, sessionOpen?: {source, child?, outcome}}` |
| `sap_replay` | `{passed, steps: [{n, outcome, ms, failures}], variables}` |
| `sap_record` | `{recording, name?, steps?}`, after every op |
| `sap_workflow_run` | `{outputs: {name: "value"}}` on success, empty outputs for workflows without declared results |

`stopped.why` is one of `status`, `popup`, `screen`, `expect`, `busy`,
`lost`, `failed`, `refused`, `unseen`, `transaction`, `cancelled`, `closed`
(the action closed the session), `limit` (more than 20 actions: the answer names the ones to send next), `read` (a read step failed before more
actions), `write` (an action that may write ran), `tab` (SAP did not open the tab a step selected), `moved` (a step named a row of a table an earlier step moved, by a number that may count from the top of the view), `listed` (an open by words of a title several apps have: the answer lists them, and is no error), `unread` (the action ran, and the screen after it could not be read; also on a single action). `sessionOpen` comes with `newSession`: `outcome` is `opened`,
`ambiguous`, `timeout`, `limit` or `needs_attention`, `child` the new
session's id. A single action that fails or is refused carries no
structured content, except `sessionOpen` on a `newSession` that did not
open; a batch carries it on a failure too.
