---
title: "Actions reference"
description: "Every action sap_act takes, its fields, and which surface supports it."
---

# Actions reference

This page lists every action `sap_act` takes (16 verbs, and
[readTable](#readtable-rows-of-a-table-in-one-call)), its fields, and which
surface supports it.
For how an action is judged and run, see [Actions](../concepts/actions.md)
and [Safety model](../concepts/safety.md).

Source: [`src/guard/action.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/guard/action.ts)
(the shape every action is brought to) and the surface drivers under
[`src/`](https://github.com/DidroAI/sap-ui-mcp/tree/main/src).

## The shape of an action

An action is a flat JSON object. `sap_act` takes its fields at the top
level of the call, beside `session` and `full`:

```json
{"do": "set", "id": "ctxtVBAK-AUART", "value": "OR"}
```

| Field | Type | Used by |
| --- | --- | --- |
| `do` | one of the 16 verbs below, required | every action |
| `id` | string | the control, as the view shows it (a handle, a full id, or a field's SAP name). Required for `set`, `press`, `click`, `select`, `check`, `combo`, `f4`, `focus`, `dblclick`, `grid`, `toolbar`; `tree` without one acts on the screen's only tree |
| `value` | string, number or boolean | `set`, `check`, `okcode`, `select` with `row`, `select` on a tab strip (the tab) |
| `key` | number, string or object | `key`, `combo`; `open` on Fiori (an object's key) |
| `node` | string | `tree` (a number is turned into text) |
| `path` | list of strings, or one string with `>` between them | `tree`, in place of `node`: the node texts (or keys) from the top down to the node |
| `how` | string | `tree`, `grid` |
| `row` | whole number, 0 or more | `grid`, `select`, `check`, `set` on a grid or ABAP editor (line from 1), `dblclick`, `tree` on Fiori and Web Dynpro |
| `col` | string | `grid`, `tree`, `set` on a grid (a number is turned into text); `select` on a Fiori table (the titles of columns to show) |
| `button` | string | `toolbar`; `press` on a Web Dynpro menu button (the entry) |
| `app` | string | `open` |
| `config` | string | `open` on Web Dynpro (the application configuration) |
| `to` | whole number or string | `scroll` |
| `timeout` | number, in seconds | any action on SAP GUI for Windows and Web GUI: how long to wait for SAP (default 180, and 60 with the network reader), up to 600 |
| `timing` | boolean | any action: add a line that says where the time went (also `SAP_TIMINGS=on`). Not part of the action, and not in the schema |

Before anything reads it, the server brings the action to one shape
([`normalizeAction`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/guard/action.ts)):

- `do` is one of the 16 verbs below, trimmed and lower-cased. Any other
  word is refused with the list of verbs.
- Field values must be a string, a number or a boolean, except `key` on
  `open` (which also accepts an object of key properties) and `path` on
  `tree` (which also accepts an array of strings). Other objects and arrays
  are refused.
- Line breaks are removed from every string, except the `value` of a
  `set`: a text editor has lines. A one-line field gets a space for each
  line break, never the Enter key.
- `row` must be a whole number, 0 or more. On a grid, a table or a list it
  counts from 0. On an ABAP editor it is the line number from 1, the same
  number `line N:` shows.
- A `key` action keeps `key` only: `value` is read as the key and dropped.

## Several actions in one call

`actions` in place of one action's fields runs up to 20 actions in order,
and answers once: what ran, why the batch ended if it ended early, and the
screen after the last action that ran.

```json
{"actions": [
  {"do": "set", "id": "ctxtVBAK-AUART", "value": "OR"},
  {"do": "set", "id": "ctxtVBAK-VKORG", "value": "1000"},
  {"do": "key", "key": 0, "expect": {"screen": "4001"}}]}
```

Each entry is an action as above, with three more fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `expect` | object | what the step knows will happen, so the batch goes on through it. Any of `screen` (the screen number; leading zeros do not count), `transaction`, `title` (text the window title contains), `status` (a message type `S`, `I`, `W`, `E`, `A`, or text the message contains), `popup` (`true`: this step opens one; `false`: none is open after it). When the screen is not what `expect` says, the batch ends there; after a write the batch ends whatever `expect` says |
| `show` | boolean | the answer also holds the screen after this step (to read one tab after another) |
| `unseen` | boolean | this step may write on a screen the batch reached after you sent it |

An `okcode` that opens a transaction (`/nVA03`) needs no `expect`: the
batch goes on into that transaction's first screen, so one call can open
the transaction and fill its first screen.

An entry `{"do":"look"}` (with `id`, `rows`, `cols` as `sap_look` takes
them) is a read, not one of the verbs: it answers as `sap_look` does, on
the screen after the step before it, and the guard does not judge it.

## readTable: rows of a table in one call

`{"do":"readTable"}` is not one of the verbs either: the server runs the
steps a person runs in SE16N, each as an action of its own, and answers
with the rows. It is sent alone: alone in `actions` it runs the same, and
beside `newSession` it reads in the new session. Several readTables in
`actions` run one after another in the one call, each answer whole. The
call ends after 5 of them; before one that would take the call past 40 s
at the pace of the longest so far (an MCP client waits 60 s for an answer
by default); and after one that stops, or whose rows go on (its call that
reads on reads the screen it left). The ones left are given as the call to
send next. One among other steps, or one that is wrong, is refused before
any runs, with the exact calls to send. SAP GUI for Windows (scripting) and
Web GUI only.

```json
{"do": "readTable", "table": "T001", "where": {"LAND1": "US"}, "cols": "BUKRS,BUTXT"}
```

| Field | Meaning |
| --- | --- |
| `table` | the table's name in the ABAP Dictionary; `value` or `id` is taken for it |
| `where` | optional: the field's technical name and its value, as SE16N's From value takes it (`*` for any text: `"A*"`); several fields must all hold. `"LAND1=US&WAERS=USD"` is taken too, and `key` for `where`. `"A..B"` is a range (From and To). On a date, `">=2024-06-01"`, `">"`, `"<="`, `"<"` are ranges to the last or first day and `"*2024"` is the year; dates are typed in the user's date format. SE16N takes no other operator, and none on a field that holds no date: refused, as no bound can be made up for it (send both ends, `"From..To"`). An empty value is refused: SE16N reads it as no filter. So is a value under 3 characters, or a unit, of a field `SAP_MASK_FIELDS` lists: SE16N's field list would show it |
| `cols` | optional: the columns to read, as `sap_look` takes them; `columns` and a list are taken too. Default `"*"`, every column |

The steps: `okcode /nSE16N`, the table's name, Enter, Maximum no. of hits
set to 201, each filter in the From value of its field's row (found by
its technical name in SE16N's field list), F8, then a read of the rows as
`sap_look` with the grid's `id`, `rows` and `cols` answers it. The field
list is read page by page from the top, and no further than the page that
holds the last filter's field; the server keeps the rows it found per
logon and table, and a later readTable reads such a row again to check it
instead of the list. A search still on 30 s into the call (a field deep
in a long list, in a window that shows few of its rows) stops there, once it
has read for 10 s: the answer, not an error, says how far it read, that
nothing was selected, and gives the same call to send next, which reads on
from there. Each step is
judged by the guard on the screen it acts on, and is kept in the history,
the ledger and a recording that is on. readTable only reads: a step the
guard rates as a possible write is not run, whatever `SAP_WRITE` says, and
the run stops there. Your own SAP authorizations apply, as in SE16N by hand.

The answer's first line says how many rows matched (SE16N's Number of
hits) and the filters as typed: `readTable T001 (SE16N, where LAND1=US): 3 rows match.`,
`0 rows match.` when SE16N found none ("No values found" is an answer,
not an error), or `more than 200 rows match; rows 0 to 199 are read`. Every
column of 200 rows is cut at 30,000 characters, with the call that reads
on. Dates are typed in the user's date format: the one SAP took before in
this logon, else the one the agent wrote, else ISO; when SAP answers that a
date is typed wrong it names its format, and the run starts once more with
the dates in it (each step judged again). A value written as a date
(`"2024-06-01"`) is then typed as one in any field; a bare number
(`"20240601"`, a year `"2024"` in a field named as a date) only when it is
the only value that can be one, as `"1000"` or `"80000112"` may be a plant or
a document. A logon in DD.MM.YYYY reads a bare `"20021204"` as 20.02.1204 and
finds nothing: when such numbers find nothing, in fields whose names do not
say they hold dates, the run starts once more with each as the day
(04.12.2002), and the answer is that run's when it finds rows. With two or
more of them, one may be a date and another a number: when neither run finds
rows, the answer says to send each date among them as `YYYY-MM-DD`. A date SAP still does not take,
a field SE16N does not list, a table it does not take, SAP still working
after the wait, or a step that did not run stops the run: the answer says
why and shows the screen (not when SAP is still working: a read would wait
as long again). Without a `timeout` of its own, readTable waits for SAP's
answer to F8 until 50 s into the call (an MCP client waits 60 s). SAP not
done with an F8 it was sent also means SE16N's selection may run on for
minutes (a large table filtered by fields that are not its key), the
session waiting for it: the answer says so, and to read again with more of
the table's key fields. The session stays on SE16N's list.

The batch ends before the next action when an action fails or is
refused; when a popup opens, the status bar shows E, W or
A, or the screen changes, unless `expect` names it; when `expect` is not
met; when SAP is still working; when a step names a row of a table
control that an earlier step moved (SAP's Position, an Enter) and that
row may count from the top of the view or lies above it (rows are numbered from the table's first row; the
moving step's line says where the table begins now); and after an action that may write ran
(its line keeps SAP's message from right after it), unless it is a write
only because nothing says it is safe, SAP showed no message and no new
popup after it, and the screen is the same. A warning an Enter raised on its own
screen is accepted with Enter first (up to 3, each judged by the guard);
an action that may write does not run after it in the same batch, and an
Enter that may write accepts none. An unknown key in `expect`, an entry
that is not a valid action, or a `/o...` command refuses the whole batch
before anything runs.

A write never runs on a screen you have not seen in the batch: an action
that may write, after the first, does not run when the screen or the
popups differ from the ones you saw when you sent the batch. Read the
screen in the answer and send the write again, or mark the step
`"unseen": true` when you know that screen. A write as the first action
needs SAP to be on the screen you were last shown, as a single write does.

How the answer reads: [MCP tools](tools.md#several-actions-in-one-call).

## Verbs

### set

Types a value into a field.

```json
{"do": "set", "id": "ctxtVBAK-AUART", "value": "OR"}
{"do": "set", "id": "cntlGRID1/shell", "row": 0, "col": "SEATSOCC", "value": "12"}
```

- On a checkbox or a radio button it acts as `check`; on a dropdown, as
  `combo` with `key` = `value`.
- In a text editor, `"\n"` in the value is a line break.
- Password fields are never typed into. On the command field (`okcd`), a
  command (`/nVA03`, `/oVA03`, `/*VA03`) runs as `okcode`; anything else
  there is refused: use `okcode`.
- With `row` and `col` on a grid that takes input (an editable ALV), or on
  a table control: that cell. A column's id without its place, with `row`
  (`{"do":"set","id":"ctxtRV45A-MABNR","row":0}`), is that row's cell of the
  one table control that has the column; `combo`, `check`, `focus`,
  `dblclick`, `press` and `click` take it too.
- On an ABAP editor in SAP GUI for Windows, `row` replaces that line
  (from 1). Without `row`, the value is typed at the cursor, or over the
  selection. `row` 0 is refused.
- On SAP GUI for Windows with the network reader, a typed value reaches SAP
  only with the next Enter or function key. Until then the view marks it
  `(typed, sent with the next Enter)`.
- On a Fiori object page, a field's id as the display view shows it
  (`PurchasingGroup::Field`) also takes `set`, `combo` and `check` once
  Edit ran: Edit, the fields and a section select go in one call. Edit
  waits until the page is in edit mode; in display mode the field is
  refused as read-only, and the answer says to press Edit first.
- A Fiori row id the view showed stays good after Edit draws the table
  again: the action goes to the row of the same object.
- On a Fiori list report, a filter of the filter bar by its label
  (`"Journal Entry Date"`) when no control has that id and one filter of
  the bar has that label, also one only in "Adapt Filters" (the set puts it
  in the bar first). Several filters of that label: refused, with their ids.

### press, click

Presses a button.

```json
{"do": "press", "id": "btn[8]"}
```

- `btn[N]` in a toolbar is function key N: `press` on it and `key` N do the
  same.
- `click` is the same as `press` on SAP GUI for Windows (scripting), on
  Fiori and on Web Dynpro. The network reader takes it as a click at the control.
- On SAP GUI for Windows and Web GUI, `press` and `click` act as the control
  takes them, and the guard judges that action: a tab, a radio button or a
  menu entry gets `select`, a field that takes input `focus`, a tree with
  `node` a `select` of that node, and a text of a table control whose rows
  can be selected selects that row.
- A grid or a table control with `row`: the row is selected, and with `col`
  the cursor goes to that cell (on SAP GUI for Windows a grid's row is
  selected then too). Web GUI reads `how` as `grid` does (`double` opens the
  row); SAP GUI for Windows does not: send `grid` with `how`.
- A label or a read-only text outside a table: SAP GUI for Windows refuses
  `press` and `click` (use `dblclick` or `focus`). Web GUI clicks it on
  `press` (a hotspot there runs) and refuses `click`.
- On Web GUI only: a button may be named by its text
  (`{"do":"press","id":"Find"}` presses the one button of the window in front
  with that text; on SAP GUI for Windows, `key` takes a button's text); a
  tree's `value` that names one node selects it; a click on a cell of a
  classic list is a press there; on a value help, `wnd[N]/tbar[0]/btn[12]` is
  its Cancel.
- On Web GUI, `press` (or `click`) on `wnd[N]/close` closes a popup that has
  no button (the x in its title), judged as F12 there; `press` on the status
  bar opens the message's long text.

### key

Sends a key.

```json
{"do": "key", "key": 0}
{"do": "key", "key": "Shift+Tab"}
{"do": "key", "key": 8, "timeout": 300}
```

`key` is an SAP virtual key number from 0 to 99, or a key name:

| Number | Key |
| --- | --- |
| 0 | Enter |
| 3 | Back (F3) |
| 4 | F4 |
| 8 | F8 (Execute) |
| 11 | Save (Ctrl+S) |
| 12 | Cancel (F12) |

Key names: `Enter` (`Return`), `Escape` (`Esc`), `Tab`, `Backspace`,
`Delete` (`Del`), `Insert`, `Space`, `Home`, `End`, `PageUp`, `PageDown`,
`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight` (`Up`, `Down`, `Left`,
`Right`), `Back`, `F1` to `F24`, and SAP's names for function keys:
`Execute` (8), `Save` (11), `Cancel` (12), `Exit` (15, Shift+F3). A key as
the view prints it after a button's text (`"Next page (Shift+F11)"`) is
that key. A button's text of two words or more (`"Post Goods Issue"`)
presses that button, on SAP GUI for Windows and Web GUI, when one button of
the window in front has it. On SAP GUI, `F13` to `F24` are Shift+F1 to
Shift+F12. Modifiers: `Control` (`Ctrl`), `Alt`,
`Shift`, `Meta` (`Cmd`, `Command`), joined with `+`. A letter or a digit is
a key only with Control, Alt or Meta (`Control+S`); alone it would type
text. Names are not case-sensitive.

- Web GUI on macOS takes SAP's Ctrl as the Cmd key (its tooltips say
  `Cmd S`). There `Control+F8` is sent as `Meta+F8`, and `Meta+F8` is
  judged as the `Ctrl+F8` it is: `Meta+S` is Save. A key as macOS prints
  it (`Cmd Shift F9`, `Shift F3`) is that key.
- Enter on a question popup (Yes, No, Cancel in its body) is refused with
  the popup's answers: press the one you mean by its id.
- Escape with a menu or a list open closes that only.
- Each surface accepts the keys it has. SAP GUI for Windows (scripting)
  sends virtual keys only: 1 to 12 are F1 to F12, 13 to 24 Shift+F1 to
  Shift+F12, 25 to 36 Ctrl+F1 to Ctrl+F12, 37 to 48 Ctrl+Shift+F1 to
  Ctrl+Shift+F12; the names it maps are Enter, Escape (12), Back (3),
  Control+S, Control+E, Control+F, Control+G, Control+P, PageUp, PageDown,
  Control+PageUp, Control+PageDown and F1 to F12 with Shift and Control.
  Fiori takes Enter, Space, Escape,
  Tab, Shift+Tab, F4, Delete, Backspace, the arrow keys, PageDown, PageUp,
  Home, End, Back, Control+S, Control+Enter, and SAP GUI's 0, 3, 4, 11 and
  12. On Fiori, `Back` presses the launchpad's back button and never leaves
  the launchpad.

### select

Selects a tab, a radio button, a menu entry, a list item, or an open menu's
entry. With `row`, selects that row of a table control or a grid by its row
selector; `"value": false` deselects it. On a tab strip, `value` names the
tab (its id, name or title): that tab is selected, and judged as that tab.

```json
{"do": "select", "id": "tabpT\\08"}
{"do": "select", "id": "tabsTAXI_TABSTRIP_OVERVIEW", "value": "tabpT\\02"}
{"do": "select", "id": "tblSAPMV45ATCTRL_U_ERF_AUFTRAG", "row": 2}
```

- On a cell id of a table control (`radRCTMS-SEL01[0,0]`, its row counted
  on the screen), `row` counts in the whole table: the table is scrolled
  to that row, and the same column's cell there is acted on (SAP GUI for
  Windows and Web GUI, for `set`, `check` and the other verbs too). A
  button's cell with another row is refused: scroll, then use that row's
  cell id.
- On a Fiori object page, a section by its title (`"Plants"`, from the
  `SECTIONS` line). The page stays on it until what loads above it is
  drawn, and the view starts at the section, so a `look` or a `set` on
  it can follow in the same call.
- On a Fiori table with settings of its own (a smart table, a V4 table),
  `col` with no `row` shows columns the table does not display:
  `{"do": "select", "id": "responsiveTable", "col": "Net Due Date, Days in Arrears"}`.
  The server presses the table's Settings button, ticks each column by
  its title and presses OK, as a person does; the answer shows the table
  with the new columns. A title is taken in any case, or by a part of it
  when one column alone has it; a name that fits none, or several, is not
  guessed: the answer lists the columns that come close. A read by column
  (`sap_look` with `cols`) that misses a column names this call. With the
  table's settings open already, the call goes on in them: its OK also
  confirms the rows you ticked there, and a column a search there hides
  is named in the answer, to send again. It only shows columns; hide one
  in the table's settings. Whether it is a write depends on the table:
  see [Safety](../concepts/safety.md#fiori).

### check

Ticks or clears a checkbox, or chooses a radio button. `value` defaults to
`true`; `"x"`, `"on"`, `"yes"` and `1` tick too, `false`, `"off"`, `"no"`,
`0` and `""` clear, and any other value is refused. Answers the state the
box has after.

```json
{"do": "check", "id": "chkFLAG", "value": true}
```

- Also a list's `chk[col,row]` boxes.
- A radio button is cleared by choosing another one of its group.
- Web GUI: with `row` on a table control or a grid, ticks that row's
  selector, as `select` with `row` does.

### combo

Chooses a dropdown entry, by its key or the text it shows. Without `key`,
lists the entries and changes nothing.

```json
{"do": "combo", "id": "cmbTYPE", "key": "PROG"}
{"do": "combo", "id": "cmbTYPE"}
```

### okcode

Runs a command in the command field. The only way to use the command field.

```json
{"do": "okcode", "value": "/nVA03"}
```

- `/n<tcode>` leaves the transaction (unsaved input is lost) and starts
  another. `/o<tcode>` asks SAP to open a new session on the same logon.
  For a second workspace, use `sap_act {"newSession":"VA03"}` and keep
  both session IDs. See [Working with several sessions](./tools.md#sap-sessions).
- `SAP_ALLOW_TCODES` and `SAP_BLOCK_TCODES` are checked against the command.
- A code without `/n` (`UER1`) starts a transaction only on SAP Easy
  Access. Inside a transaction SAP runs it as a function code of the
  screen: `SAP_ALLOW_TCODES` does not apply, `SAP_BLOCK_TCODES` does.
  The same code can mean different things on different screens and
  systems, so the server does not guess. It names a code only when the
  screen gives it (SAP GUI read from its traffic gives the codes of tabs
  and buttons). With writes off, any other function code is refused: use
  its button, tab or menu entry instead. After a code runs, the answer
  says what SAP did: another screen, a popup, a tab, a message, or
  nothing.
- `/nex`, `/nend` and `/i` end sessions or the logon: refused unless
  `SAP_ALLOW_LOGOFF=on`.

### f4

Opens value help on a field.

```json
{"do": "f4", "id": "ctxtVBAK-VKORG"}
```

On Fiori, a field that has value help shows `(f4)`. On an input without
one, or a search field, `f4` does nothing and says so: type the value
with `set`.

The value help is a popup, and it stays open until a value is chosen or it
is closed: nothing on the screen behind it runs until then. On SAP GUI and
Web GUI, the answer to the `f4` names the call that closes it
(`{"do":"press","id":"btn[12]"}`, `btnCLOSE` in a Web GUI value help), and
says so when the value help only shows values and takes no row. On Fiori,
the answer shows the dialog with its Cancel, and one line for the page
behind it. The server does not close a value help by itself. A cell of a
list that its row does not have is refused with the row's cells.

On a Web Dynpro dropdown, `f4` is its `combo` without an entry (it lists
the entries), and `select` with `value` or `key` is its `combo` with that
entry: judged and run as `combo`.

### focus

Puts the cursor on a field (on the network reader also on a grid row or a
tree node).

```json
{"do": "focus", "id": "ctxtVBAK-VKORG"}
```

### dblclick

Double-clicks a list entry or a label. With `node` it acts as `tree` with
`how: "double"`; with `row`, as `grid` with `how: "double"`.

```json
{"do": "dblclick", "id": "lbl[1,13]"}
```

On SAP GUI for Windows (scripting) it puts the cursor on the control and
sends F2, as a double-click does.

A classic list's line is named by the list, `row` as the view shows it
(`row 27:`) and `col` (the number in braces; without it, the line's first
text). `dblclick` opens the line (F2); `select` puts the cursor on it, so
that Copy or the list's own buttons act on that line.

```json
{"do": "dblclick", "id": "usr", "row": 27}
{"do": "select", "id": "usr", "row": 27, "col": 19}
```

### tree

Acts on a tree node, by the key the view shows as `{node <key>}` (on SAP GUI
for Windows also by its text), or by `path`: the texts of the nodes from the
top down to it. A path expands each node on it, the last one too unless `how`
says otherwise, in one action. Without `id`, the action goes to the screen's
only tree.

A step of a path may also be a node's key. Use it when several nodes have the
same text: the walk then stops, and the error lists the keys of the nodes that
fit (the first ten). On Web GUI, where the page may hold only a part of a long tree, the walk
turns its pages to see whether another node fits too. If it cannot read all of
them, the answer says which node it took and which rows were not read.

```json
{"do": "tree", "id": "shell", "node": "  4", "how": "double"}
{"do": "tree", "id": "shell", "node": "05 3 1", "col": "1"}
{"do": "tree", "path": ["Sales and Distribution", "Sales", "Sales Documents"]}
{"do": "tree", "path": ["User Menu", "0000000042"]}
```

| `how` | Does |
| --- | --- |
| `double` (default) | double-clicks the node (with `col`: that item of the node) |
| `select` | selects the node |
| `expand`, `collapse` | opens or closes the node; a read for the guard |

With `col`, `how` `item`, `click` or `cell` is the same as no `how`: that item
is clicked. A `path` with `col` walks down and clicks the item of its last
node, in one call. A walk stops at a node whose expand did not open it, with
that expand's answer and the path so far.

Node keys are matched with or without their padding spaces. On Web GUI an
item of a node (`col`) is clicked once by default. A column can be named by
its title too (`"Dialog Structure"`). A double-click on a node of a view
cluster's dialog structure (OVA2, VTLA) goes to the node's text, where a
person double-clicks: on SAP GUI for Windows, when the node's double-click
changed nothing (no server communication, the same screen, the node as open
as it was). On Web GUI a `select` stays in the page until the next
button or key, as a row's selection does. After an `expand` whose new nodes
run past the bottom of the tree, Web GUI scrolls the tree so that the answer
lists them.

On Fiori, `tree` opens or closes a node of a UI5 tree (a TreeTable's row,
an item of a `sap.m.Tree`), by the node's id or by the tree's id and `row`;
`how` is `expand` or `collapse`. The view says `(open)` or `(closed)` on
each node, with its level.

```json
{"do": "tree", "id": "tree", "row": 2, "how": "expand"}
```

### grid

Acts on a cell, a row or a column of an ALV grid.

```json
{"do": "grid", "id": "cntlGRID1/shell", "row": 120, "col": "VBELN", "how": "double"}
{"do": "grid", "id": "cntlGRID1/shell", "col": "VBELN", "how": "select"}
```

| `how` | Does |
| --- | --- |
| `double` (default) | double-clicks the cell |
| `select` | selects the row; with `col` and no `row`, selects the column (for the grid's sort or total buttons) |
| `cell` | only puts the cursor on the cell |

A row that is not on screen is scrolled to first. A row the grid does not
have is an error that says how many rows it has. Support differs: see the
table below.

A column selected in SAP GUI for Windows is added to the columns already
selected, and the grid's Total, Sort and Filter take all of them. From the
second column on, the answer lists them (`selected now: KWMENG, NETWR`) with
the call that clears the selection: `select` with `row` and `value: false`,
which clears the grid's rows and columns. In Web GUI the click on a header
selects that column alone, and the grid's line shows it
(`selected columns: NETWR`).

### toolbar

Presses a button of a control's own toolbar (an ALV grid's, for example).

```json
{"do": "toolbar", "id": "cntlGRID1/shell", "button": "&MB_FILTER"}
```

`button` is the id the view shows as `{<id>}`. In Web GUI the function code
alone names the same button (`DETAIL`, `&DETAIL` and `btn&DETAIL` are one),
and so does its text when one button of that toolbar has it; `id` is the
toolbar's handle as the view writes it. SAP GUI for Windows lists an
ALV grid's own buttons on the grid's line, as text `{id}`. A grid with no
button of that name on a full-screen list: one button of the screen with
that text or id ("Total" for `btn[30]`) is pressed when that press only
reads. One that may write ("Save", "Delete") is not: the answer gives its
`press`, with writes on too.
On the network reader it is
the button's text or a known ALV function code (`&SORT_ASC`); a grid's own
toolbar button by its whole name.

### scroll

Moves a grid, table control, tree, list or ABAP editor.

```json
{"do": "scroll", "id": "cntlGRID1/shell", "to": 120}
{"do": "scroll", "id": "cntlGRID1/shell", "to": "next"}
```

| `to` | Moves to |
| --- | --- |
| a whole number | that row, counted from 0. An ABAP editor uses its line number from 1 |
| `next`, `prev` | one page down or up (also `down`, `up`, `previous`) |
| `first`, `last` | the top or the end (also `top`, `bottom`, `start`, `end`) |
| `right`, `left`, `rightmost`, `leftmost` | a table control's or a list's columns, sideways. Web GUI and SAP GUI for Windows |

- Without `to`: `next`.
- Without `id`: the one control of the screen that scrolls; if there are
  several, the answer lists them.
- The answer says which rows are shown (`rows 60 to 84 of 93`).
- A scroll is a read for the guard.
- On Fiori, `scroll` moves a table or the page when the view ends with
  `SCROLL`.

### open

Fiori and Web Dynpro. On Fiori, opens a launchpad app by its intent: the
part of the app's address after `#`, with parameters if needed.

```json
{"do": "open", "app": "#SalesOrder-manage"}
{"do": "open", "app": "#SalesOrder-display?SalesOrder=4711"}
{"do": "open", "app": "#Customer-manage", "key": "USCU_S04"}
{"do": "open", "app": "Customer", "key": {"Customer": "USCU_S04"}}
```

- `key` opens one object of the app: its id, or its properties
  (`"SupplierInvoice=5100000383,FiscalYear=2019"` or an object). The server
  reads the object page's route, the key properties and their types from
  the running app (its router, manifest and OData metadata), reads the
  object once, and opens its page in display mode. A property that is not
  a key finds the one object that has it. When there is no such page or
  object, or the object has a draft, the app's list is filtered by the
  key instead, and the answer says why.
- An address of one object as the PAGE line writes it, without its
  draft keys (`#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='17100013')/`),
  opens that object: when its app needs the draft keys, they are read
  from the app, as `key` does, and its route is opened with them. An
  address with `…` (a part the answer left out) is refused.
- After an open of an object's address, the page must show that object.
  When it shows another object, the answer is an error that says so; a
  batch stops there. When it shows SAP's message page instead ("The
  requested data was not found."), the answer says so, and that this
  does not mean the object is missing unless the app's service says
  there is none; a step after it does not run. An open that may change
  something (edit mode, with writes on) never says that nothing was
  changed, and the object's own draft is where it lands.
- `app` may also be an app's title or a business object (`"Customer"`):
  the server looks it up in the user's own launchpad catalogs and opens
  the one app it names (of a business object, its only app, else its
  "manage" app, else its "display" app). Otherwise the answer lists the
  apps that match, as an answer and not an error; nothing is opened. It
  names the five closest, each once, and says how many there are when it
  leaves some out: more words narrow the list. An intent the launchpad
  does not have is answered with the apps that have its words; when none
  of them is the app, search by words of its title rather than try
  another intent. An intent the launchpad cannot open alone opens as its
  tile does, with the parameters the tile passes. Only apps the launchpad
  says it can open are named.
- A transaction code in capitals (`"MMBE"`) opens the tile of the user's
  catalogs that starts it, else `#Shell-startGUI?sap-ui2-tcode=MMBE` when
  the launchpad can start that and no app's title matches the word (then
  the apps are listed, with that address as one more); the transaction
  lists check it as for any `Shell-startGUI` address. Beside `actions` or
  a look, such an `app` is an echo and opens nothing.

- Never a URL: the server sets the launchpad's hash, so the tab stays on
  its launchpad and its logon.
- Navigation for the guard. `SAP_ALLOW_TCODES` and `SAP_BLOCK_TCODES` are
  checked against the intent (and, for `#Shell-startGUI?sap-ui2-tcode=...`,
  against the decoded transaction code as well). An intent that carries a
  function code or skip-first-screen parameter (`DYNP_OKCODE`, `okcode`,
  `DYNP_NO1ST`, or a `*`-prefixed `sap-ui2-tcode`) counts as a write,
  except a transaction that only displays started with screen fields
  (`*ME23N UITYPE=advancedNoPar;`) or with its own Enter
  (`*VA03 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=...`). So does an
  address that opens edit mode (`preferredMode=edit` or `create`,
  `change_mode=EDIT`, a draft's key such as `IsActiveEntity=false`),
  written or added by the launchpad's target mapping.
- When the user may not open the app, the answer holds the launchpad's
  error popup.
- On a Web Dynpro tab, opens an application by its name at its first
  screen, with `config` for its configuration:
  `{"do": "open", "app": "/SCMTMS/FRE_ORDER", "config": "/SCMTMS/FRE_ORDER_CFG"}`,
  or by a `/sap/bc/webdynpro/...` address carrying only safe query
  parameters (`sap-wd-configid`, `sap-client`, `sap-language`,
  `sap-ui-language`); other parameters are refused. The server builds the
  address on the tab's own host, with its client and language. Navigation
  for the guard; the transaction lists judge the application. Inside a
  Fiori launchpad, `open` opens a Web Dynpro app by name or address via
  `#Shell-startWDA` (when the launchpad supports it).
- On Web GUI, `open` with a Web Dynpro application name or
  `/sap/bc/webdynpro/...` address opens it in a new tab. On SAP GUI and
  Web GUI, `open` with a transaction code is rewritten to `okcode /n<tcode>`;
  any other app is refused (use `okcode` for transactions).

## Support by surface

| Verb | SAP GUI, scripting | SAP GUI, network reader (`diag`) | Web GUI | Fiori | Web Dynpro |
| --- | --- | --- | --- | --- | --- |
| `set` | fields, text editors, an ABAP editor line (`row` from 1), table and grid cells (`row`, `col`) | fields, table cells, grid cells, dropdowns | fields, text editors, grid cells (`row`, `col`), calendars | inputs | fields, dropdowns, checkboxes |
| `press` | buttons; other controls as they take it ([press, click](#press-click)) | buttons, toolbar keys | yes, as the control takes it | yes | buttons, links; a menu entry with `button`; a tab or step by `value` |
| `click` | as `press` | yes | as `press`, but a label outside a table is refused; also HTML viewer elements and browser dialogs | as `press` | as `press` |
| `key` | yes | yes | yes | its own key list | its own key list, and a button's hotkey |
| `select` | yes, also rows | yes, also rows and nodes | yes, also rows, menu paths | yes | tabs and roadmap steps by `value`, radio buttons, rows |
| `check` | yes | checkboxes, radio buttons | yes, also rows | yes | yes |
| `combo` | yes | cached value list by key or text (types when uncached) | yes | yes | yes |
| `okcode` | yes | yes | yes | in a Web GUI app inside the launchpad; elsewhere `/n<intent>` opens that app and `/n` the home page | no |
| `f4` | yes | fields | fields, dropdowns | yes | fields |
| `focus` | yes | fields, grid rows, tree nodes | yes | yes | no |
| `dblclick` | yes (F2) | yes | yes | yes | buttons and links |
| `tree` | yes | yes | yes | a UI5 tree's node: expand, collapse; in a Web GUI app inside the launchpad, all | by `row`: expand, collapse, select |
| `grid` | `double`, `select`, `cell` with `row` and `col`; `select` with `col` alone selects the column | yes | yes | in a Web GUI app inside the launchpad; elsewhere a table row is selected or pressed | no: use `select` with `row` |
| `toolbar` | yes | yes | yes | in a Web GUI app inside the launchpad | no |
| `scroll` | up, down, a table control or a list sideways, and an ABAP editor by line | up and down | up, down, sideways | tables and the page | tables and trees |
| `open` | transaction code rewritten to `okcode /n<tcode>`; other apps no | transaction code rewritten to `okcode /n<tcode>`; other apps no | Web Dynpro app in a new tab; transaction code rewritten to `okcode /n<tcode>` | yes (intents, titles, transactions, Web Dynpro via `#Shell-startWDA`) | yes, by application name or `/sap/bc/webdynpro/...` address |

Web Dynpro's verbs are explained in [Web Dynpro](../guides/web-dynpro.md#actions).

Fiori hands `okcode`, `tree`, `grid` and `toolbar` to the Web GUI screen
when a Web GUI app is open inside the launchpad. Without one, an `okcode`
that names an app (`/nPurchaseOrder-manage`) opens it, `/n` opens the
launchpad's home page, and a `grid` action on a row selects or presses
that row of the table, and a `tree` action opens or closes a node of a
UI5 tree; anything else is refused with the verbs Fiori takes.

### What the network reader refuses

The network reader (experimental) acts with the
keyboard and the mouse, and refuses an action when it cannot be sure what
the input does. Each refusal says what to do instead.

- `focus`, `f4`, `set` and `check` where their first click would press,
  tick or open something: on a push button, a toolbar button, a tab, a list
  line, or an element the reader cannot classify (`focus`, `f4` and `check`
  are also refused on dropdowns; `check` works only on checkboxes and radio
  buttons; `set` works on fields, editable cells, and dropdowns).
- `scroll` while values typed with `set` or boxes ticked with `check` have
  not reached SAP: a page key would send them. `sap_look` with an id
  answers the rows on show then, with the typed values in them, and says
  so.
- Paging a table control whose first row on show has no plain field for
  the cursor.
- Sideways scrolling: the view already has every column SAP sent.
- A grid toolbar button named by part of its name, and a button found for a
  word rated safe whose own name says it writes.
- Anything SAP greys out, and any action on the logon screen.
- Any input when the session's window cannot be told apart from another
  SAP GUI window with the same title, or when it is minimized.
- `{BACK}` and other function codes of toolbar buttons and function keys:
  they are not in the traffic. Name the key by its text, or send the code
  through `okcode`.

The guard rates a network-reader action by the input it sends: a click on
a push button or on a box with a function code is judged as pressing it,
and a click on a button in a table-control row or on an element the reader
cannot classify is treated as a write.

## Key numbers

| Value | Default |
| --- | --- |
| Wait for SAP, SAP GUI scripting and Web GUI | 180 s |
| Wait for SAP, network reader | 60 s for SAP's answer; 3 s for SAP GUI to send a request (`SAP_DIAG_REQUEST_MS`); 60 ms of quiet after the answer (`SAP_DIAG_QUIET_MS`) |
| Wait for the UI5 app to be idle, Fiori | 30 s |
| `timeout` | in seconds, up to 600 |
| Actions per `actions` batch | 20 |
| Rows per `sap_look` with `rows` | 200 |
| Rows with `cols` and no `rows` | 50 (rows 0 to 49) |
| Compact view | every row of a control up to 120, else 50; rows of the longest controls cut beyond 30,000 characters |
| New session after `/o` | looked for during 5 s |
| Repair actions per step | 4 |
