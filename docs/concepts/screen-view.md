---
title: "The screen view: an SAP screen as text for an agent"
description: "How the server prints an SAP screen: a header, then one line per control with SAP's own id, type, label, value and state."
---

# The screen view

What does the agent see? The server reads the screen the way SAP models it
and prints it as text: a header that says where the session is, then one
line per control, with SAP's own id, its type, the label next to it, its
value and its state.

```
TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 101  SYSTEM ABA (800)  USER JDOE
WINDOW wnd[0]  "Create Sales Order: Initial Screen"
okcd  command-field
tbar[0]  toolbar  Back {btn[3]} (F3), Exit {btn[15]} (Shift+F3), Cancel {btn[12]} (F12)
btn[8]  button  Create with Reference (F8)
ctxtVBAK-AUART  field  Order Type = "OR"  (edit)  (f4)
boxTEXT  group  Organizational Data
ctxtVBAK-VKORG  field  Sales Organization = ""  (edit)  (f4)
ctxtVBAK-VTWEG  field  Distribution Channel = ""  (edit)  (f4)
ctxtVBAK-SPART  field  Division = ""  (edit)  (f4)
mbar  menubar  Sales document {menu[0]}, Edit {menu[1]}, Goto {menu[2]}, ...
```

(Web GUI, transaction VA01.) SAP's messages appear as a `sbar  status`
line. Checkbox states, tree nodes, ALV grid cells, table controls and
popups, with what is behind them, are all part of the view. The standard
toolbar (the buttons SAP offers), each tab strip and each control's own
toolbar (an ALV grid's, Services for Object) are one line, each item as
`Text {id}`: the id in braces is the one to press or select. A button is
named by the text the screen shows, then its tooltip when that adds words,
then its key: `Hold: Hold Document (F5)`. A field is named by its own
label, else by its tooltip; a read-only field with neither of its own
(a description) by the label on its row. Under a popup, the header
names the main window's program and screen (SAP GUI scripting: when it has
read that window before).
An ABAP editor is an `abap-editor` line, then its visible source as
`line N:` with N from 1 (a Web GUI text editor of several lines too). A popup is a window of its own (`WINDOW wnd[1]`) after the main one. The ids are
explained in [Ids and handles](ids.md).

The network reader (DIAG) writes its compact view in the same lines, with
ids as SAP GUI scripting names them (`ctxtVBAK-VBELN`, `btnBT_HEAD`,
`tabpT\01`, `cntlGRID1/shell`, `tblSAPMV45ATCTRL_U_ERF_AUFTRAG`), or
`@row,col` for an element without a name of its own; a read-only text right
before a field is that field's label. Function keys
without a button are one `keys  keys` line. Its full view keeps one line per
screen row (`r3  label  NAME@col="value"`). The ids of both views, and SAP
names alone (`VBAK-VBELN`, `{HEAD}`), name the same element.

A Web Dynpro app is printed in the same line format. Its header names the
application, and its windows are `main` and the popups (`popup1`...):

```
WEBDYNPRO /ZTEST/ORDER  SYSTEM ZTS (100)
WINDOW main  "Display Test Order 4711"
fpm_ca_toolbar_element_id_2  button  Edit  (Ctrl+E)
panel_stack_1_col_1_row_1  tabs  [General Data] | Items | Notes
fgl2_20ac4711.1  field  Carrier = ""  (edit, required, f4)
MESSAGES  E: Enter a carrier
```

See [Web Dynpro](../guides/web-dynpro.md#the-view).

### States

| State | SAP GUI scripting, Web GUI, network reader (compact) | Network reader, full view | Fiori |
| --- | --- | --- | --- |
| takes input | `(edit)` | `NAME@col=[value]` | no mark |
| read-only | `(read-only)` | `NAME@col="value"`; a box `(read-only)` | `(read-only)` |
| must be filled | `required` | `(required)` | `(required)` |
| has a value help (`{"do":"f4"}`) | `(f4)`, not on table or list cells | `(f4)` | `(f4)` |
| greyed out, takes no click | the buttons of a window share a line, `greyed out (SAP does not offer these now): Text {id}, ...` (full view: a line each); in a toolbar's line `(greyed out)` | `(greyed out)` | `(disabled)`; the buttons of one parent share a line, `DISABLED #id "text", ...` (compact) |
| the open tab | `(selected)` | `(selected)` | `(selected)` |
| an icon (a field that shows one too) | `label  icon "<tooltip>"` | the icon code | |
| table columns out of view | `off screen: columns 6-9` (scripting), `columns on screen: 1-5` (Web GUI), `right of the edge, open: <titles>` (network reader) | named with the columns on show | columns UI5 hides for width: `(hidden for width: <titles>; sap_look {"id":...,"rows":"0-9"} reads their cells)`; a read of rows gives them as columns |
| dropdown entries | `N options: K:Text, ...` (network reader: the current key only; SAP does not send the texts) | `sap_look` with its id | |

The network reader marks fewer fields: only those SAP's screen data flags
for a value help. A field without `(f4)` there can still have one.

## Asking for a view

`sap_look` returns the view of the active session (or of `session`):

| Argument | Gives |
| --- | --- |
| none | the whole screen, compact |
| `full: true` | every id, every column, each toolbar button and its key on a line of its own (larger) |
| `diff: true` | only what changed since the view the agent got last |
| `id` | one control, whole: all the entries of a dropdown, all the rows read of a grid, table, tree or list; `id: "mbar"` lists every menu entry |
| `id` and `rows: "120-180"` | those rows of a grid, table control, tree or list, counted from 0. An ABAP editor's lines are counted from 1, the same numbers as `line N:`. The control is scrolled there (200 rows at most per call: a longer range is cut, with a note) |
| `id` and `cols: "VBELN,NETWR"` | only these columns of a grid or table control, by id, title, field part (`POSNR` for `VBAP-POSNR`) or position from 0; without `rows`, the first 50 rows. A name that matches no column gives every column, with a note |
| `id` and `cols: "*"` | every column, each row once: SAP GUI's grids and table controls and Web GUI's grids hold them all; a Web GUI table control, which draws the columns in view only, is scrolled sideways to the others. An answer past 30,000 characters is cut after a whole row, with the call that reads on |
| `rows` or `cols` without `id` | the only grid, table, tree or list of the screen; with several, the screen and their ids |
| `query: "Payment Terms"` | only the lines that hold the text or a part of an id, in any case (`"a\|b"`: either), with the header, the status bar and the lines they sit in (a section, a form, a table above its rows). Not in the compact view: the full view, in the same call. With `full`, the full view |
| `id` and `query: "BUKRS=1000"` | the rows of a grid, table control, tree or list that hold the text, among all its rows: the server reads them as `rows` does (1,000 at most per call, some 30 s on a table control; the answer says which rows or columns it did not search, and names the call that searches on; on a maintenance view whose first column a term names, also SAP's Position, which goes to a key at once), and answers only those, with their numbers. A grid's columns empty in every row found are named in its line, not repeated as empty cells. Every column is searched, those of a Web GUI table control out of view too. `<column>=<value>` matches the rows whose cell in that column is the value (any case, `*` for any text; a checkbox is ticked by `x` or `yes`, not ticked by an empty value or `no`; a dropdown by the text it shows; an icon by its tooltip, or a grid's by its code `@08@`); the column by id, field name or title, as `cols` names it. `&` joins terms that must all hold (`VKORG=1710&VTWEG=10&SPART=00`, a composite key); `|` joins groups of which one must (`A=1&B=2|A=3`). A cell the search cannot compare (a word a checkbox cannot hold, a value that may be a dropdown's key, an icon shown by its code only, a blank cell asked for as `no`) is said not compared, never "no match". When no cell is the value, the cells that hold it as a word (`Accounting 1`) or with leading zeros (`0000000100` for `100`) are named, with the term that finds them (`View=Accounting*`). With `rows`, only those rows are searched |

The same reads run inside `sap_act`: a step `{"do":"look","id":"GRID1","rows":"0-60"}`
answers as `sap_look` does, on the screen after the step before it. It is
never judged by the guard, and changes no other step's verdict. When the
screen has not changed since, the screen at the end of the answer leaves out
the rows the step printed as the screen shows them (`(rows 0 to 20: unchanged
since step 2, which read them above)`); not after a step with `cols` or
`query`, nor for a classic list. After a step with `full` and nothing else,
the answer says the screen is unchanged since that step.

`sap_look` with an `id` reads one control, and with a `query` part of the
screen: neither counts as a view of the screen: the next diff is still counted from the last whole view.
On a Fiori page a `query` searches the whole page, also the part scrolled out
of view: a line drawn off screen ends with `(off screen: below)` (or `above`),
and the answer names the scroll that brings it into view. When nothing
matches and some sections have not loaded their tables yet, the answer names
them. The rows of a table the last view showed stay in the compact view when
a scroll or taller rows take them out of the viewport, marked the same way,
while their table is on screen; a diff does not count the mark as a change.
The bar read alone (`sap_look` with a filter bar's id) lists the filters that
are not in it one per line, so a `query` keeps only the ones it names.

## What an answer holds

`sap_act` answers with a line that says what was done, then
`This is the whole screen.` and the screen. When the action left the
session on the same screen (same transaction,
program, screen number and windows) and the changes are clearly shorter
than the screen, the answer holds the changes only:

```
set wnd[0]/usr/ctxtVBAK-VKORG

CHANGED 1 of 18 lines (same screen; every other line is unchanged):
~ ctxtVBAK-VKORG  field  Sales Organization = "1000"  (edit)  (f4)
```

| Mark | Line |
| --- | --- |
| `~` | a line whose content changed, as it is now |
| `+` | a new line |
| `-` | a line that is gone |
| `=` | an unchanged line, for context: the control whose rows follow |

Everything not in the answer is as the agent last saw it: the agent acts
on the answer and does not look again. `sap_look` is for what an answer
does not hold: more rows or columns of a table, a menu, or an id the
compact view leaves out.

- A control whose rows changed for the most part (a list that was scrolled)
  is given whole.
- Fiori: a step that changes the route but not the app (Go, a draft saved)
  is answered with a diff too when most lines are shared. Its header says
  `(same app, the page changed; ...)` and its `~ PAGE` line shows the new
  page. The PAGE line's route leaves out the launchpad's `sap-*`
  parameters and an active entity's null `DraftUUID` and
  `IsActiveEntity=true`; a draft's guid keeps its last group
  (`guid'…c67bb740e000'`). An object's address so written still opens
  it (open reads the draft keys from the app); where a part is left out
  of an item's route, or a long address is cut, `…` marks it, and open
  refuses such an address.
- Each action's `n. <note>` line leaves out a wait that ended in under 5 s
  (`; idle (waitForUI5, 1012 ms)`). On Fiori it leaves out the type and id
  of the control when the id is the one the agent wrote: `1. press`.
- A field whose value differs from the last value the agent saw on the
  same page or screen, which the agent did not enter, ends with
  `(set by SAP)`: SAP's own defaulting or derivation, not the agent's
  doing. It is marked also when it first comes back into view after a
  section select, a tab or a scroll of the page, and a line under the
  answer says what the mark means: SAP's doing, as for any user making
  that entry, so no reason to stop or ask unless the task is about the
  field. Not marked: a field not seen before on the page, a read-only
  field, the agent's own entry (also as SAP formats it on Enter), and what
  changed after a press or a click (the values seen before it are not
  compared).
- The whole screen is always sent on a new transaction, a new screen or a
  new popup, and when the changes are not much shorter than it (a diff
  longer than 60% of the whole view, or longer than the view it would
  replace, is not used).
- An action's answer does not give again what the agent was given on a
  visit to a screen while it stays the same. A window's menu bar, standard
  toolbar and `keys` line, and on the network reader (DIAG) a table's or a
  grid's columns, say `as listed before` (`columns as before` in a diff) when
  they are the ones given last; another screen, or other ones in between, and
  they come whole.
  On Web GUI and SAP GUI scripting, a table's or grid's columns and a list's
  row hint are said once per visit. `sap_look`, `"full": true` and
  `SAP_VIEW=full` give the network reader's screen whole, and the CLI's
  screen files are whole on every surface.
- The `NUMBERS` line the server adds to an answer that shows an amount is
  whole the first time in a session, then the notation alone
  (`NUMBERS 1.234,56  (decimal comma)`) while it stays the same.
- A SAP GUI or Web GUI screen that offers Save in its system toolbar (a
  "Change View" of the IMG, a document in change or create mode) has a
  `MODE change` line under the header; with `SAP_WRITE=off` it reads
  `MODE change  (writes are off: Save is left for the user)`. Selection
  screens, reports, lists and a Save that keeps a variant have none.
- The header counts the changed lines of the new view against its lines;
  lines that are gone are counted apart: `CHANGED 15 of 18 lines (30 gone)`.
- On Fiori, a page where more than half the lines changed (a section tab, a
  scroll) comes whole, and a whole view after one with the same launchpad
  shell bar says `SHELL as before` in place of that line.
- A full Fiori view past the view budget is cut at a line and ends with
  `NOTE the full view has … characters, cut after the first …`: it names the
  control the cut falls in and the ids after it; `sap_look` with each `id`
  reads the rest.
- After a popup closes, the changes are counted from the view the agent got
  before the popup, and the header says so.
- When the status bar holds an error, a warning or a termination, that is
  said first, right under the action's line, with what to do about it
  (`STATUS E: ...  (error: correct the input it names, then Enter)`), and
  it is added at the end of a diff that left it out.

`sap_look` always shows the whole screen. `"full": true` on `sap_act` sends
the whole screen for one action, and `SAP_VIEW=full` for all of them.

### What it costs

On one read-only flow of 51 steps on Web GUI (VA01 without saving, VA03,
VA05, SE16N, SE16, MM03;
[`scripts/dev/soak.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/scripts/dev/soak.ts),
one run, tokens counted with the Anthropic `count_tokens` API), the answers
cost 58k tokens in all, and 73k with `SAP_VIEW=full`, where every action
answers with the whole screen. Typing into a field answers with about 50
tokens instead of the screen.

## What the compact view folds, and how to get it

Nothing the screen shows is left out without a way to get it:

| In the compact view | To get the rest |
| --- | --- |
| Buttons that differ only by their field (`Multiple selection` on a selection screen) share a line: `btn%_S{VBELN,AUART}_%_APP_%-VALU_PUSH` | one id per name in braces: `btn%_SVBELN_%_APP_%-VALU_PUSH` |
| The standard toolbar, a tab strip, a control's toolbar: one line each, `Text {id}`; a greyed-out button of the standard toolbar is left out | `full: true` gives a line per button or tab |
| The other greyed-out buttons of a window share one line, `greyed out (SAP does not offer these now): Text {id}, ...`; the buttons behind the toolbar's "More" or ">>" another, `behind "More": Text {id} (key), ...` | each keeps its id; `full: true` gives a line per button |
| An empty read-only text field that only names what another field holds (no label of its own, or that of a field with a value or input) is left out | `full: true` |
| A table control's legend names the columns that hold a value in the rows shown, take input or hold buttons, with their ids; the others by title only | `sap_look` with the table's `id`, or `full: true` |
| A dropdown shows its current entry and, with up to 12 entries, the entries; a longer one their number: `(31 options)` | `{"do":"combo","id":...}` without a key, or `sap_look` with the dropdown's `id` |
| A table control shows one line per row, with the cells that hold a value | `full: true` gives every cell with its id |
| A classic list shows one line per row, each cell with its column; a cell that takes input with its id instead (`"Texte" {txt[0,4]}`). A list with a heading line (SE16) is written in the heading's columns: the heading and each row under it without braces, an empty cell holding its place (` \| \| `), up to the last column any row shown has a value in; the heading names a column of checkboxes left of its titles `[sel]`; a read of rows and a row search write it so too. Without a heading, rows that share their columns are written without them | cells are `lbl[col,row]`, input cells `txt[col,row]`; `full: true` gives one line per cell |
| A grid names the columns that are empty in every row shown once, with their titles; more than 20 are counted, not named | `sap_look` with the grid's `id` and `cols` reads any of them; `full: true` gives every cell |
| Behind a popup, the main window keeps values (5 read-only ones at most), checked boxes, the selected tab and the status bar; a popup behind the popup in front keeps its elements, not its keys | `full: true`; nothing behind the popup in front can be used until it closes |
| A grid, table control or list shows every row up to 120; a longer one shows 50. A view longer than 30,000 characters cuts the rows of its longest controls. Each cut says how many rows are left out | the exact `sap_look` call that reads them, on the line after the rows |
| The menu bar is one line with the menus' names | Web GUI (and the `diag` method): `sap_look` with `id: "mbar"` lists every entry with its id |
| Network reader: the function keys without a button, the first 12, on one `keys` line | `full: true` lists every key |

## Long lists

A grid, a table control, a tree or a classic list shows the rows SAP has
drawn, and says how many there are:

```
cntlGRID1/shell  grid  93 rows; columns: VBELN=Sales Document | AUDAT=Doc. Date | ...
  (each row: Sales Document | Doc. Date | ...)
  row 0: 4711 | 02.01.2024 | ...
  ... 68 more rows (shown: 0 to 24): sap_look {"id":"cntlGRID1/shell","rows":"25-92"} reads them
```

- An ALV grid's line names each column as `id=Title`; the id is what `col`
  takes. With four columns or more, the titles alone stand under that line,
  one per cell of a row (`each row: ...`), so that a cell is read under its
  own title. Two columns with one title keep their ids there
  (`MENGE=Quantity | LAGMG=Quantity`). The line comes with the columns: an
  answer that says them `as listed before` does not repeat it.
- `{"do":"scroll","id":"cntlGRID1/shell","to":60}` moves the list to a row
  (counted from 0), or by a page with `"next"` and `"prev"`, or to
  `"first"` and `"last"`. The answer says which rows are shown, and lists
  up to 15 of them when the rest of the answer does not.
- `sap_look` with `"id": "cntlGRID1/shell", "rows": "30-59"` reads those
  rows, scrolling as far as needed (200 rows at most per call).
- A `grid` action on a row that is not drawn scrolls to it first. A row
  the list does not have is an error that says so.
- A table control and a classic list count their rows on the screen: after
  a scroll the view says where they are scrolled to (`first 60`), and cell
  ids still count from the first row on screen.
- A classic list numbers each row once, in the view, in `"rows"`, in
  `row` of an action and in scroll `to` and its answer, wherever the list
  is scrolled. On SAP GUI for Windows a row keeps the number the screen
  gives it with the list at its top, title rows included: ME2L's first
  order is row 5 in the view and in a read, also once the list is
  scrolled down (a cell id still counts rows on the screen; the list's
  line says how: `row N is usr/lbl[col,N-16] now`). On Web GUI the rows count
  from the first line below the title rows, which show as `title N`. The
  list's line gives the call that reads all its rows. A list that fits on
  the screen is read as it is shown.
- An action on a row of a classic list that is not on the screen scrolls
  to it first, on SAP GUI for Windows and on Web GUI; the answer names the
  row's text and says it scrolled. SAP GUI does not say how many title rows
  a list has: the server measures them (a read of rows does, and so does a
  scroll or the first action on a row off the screen). A list someone else
  scrolled is numbered with a count taken from the screen until then; an
  action on a row that count put on another line than the measure does is
  not sent, and the answer says to look at the list again.
- A report's list of 60 rows or fewer comes whole in the answer of the
  action that led to it (F8 on a selection screen): the server reads it as
  `sap_look` with `rows` would, by scrolling, and puts the list back at its
  top. The list's line keeps its hints, and the note after the rows says
  which rows were read and how they are numbered. A list is read so once:
  when the same rows are on show again (Back from a line's document), the
  answer shows the screen's rows and the call. A longer list keeps the rows
  on the screen and the call that reads the others. So does a list whose
  rows take more than 16,000 characters, a list in or behind a popup, a
  list on a screen with an error or a warning in the status bar, a screen
  SAP may still be working on (its `NOTE` line, or the action's note that
  its step may not be over), and a list that an action judged a write led
  to, or whose message says SAP saved: the server sends SAP nothing on its
  own after a write.
- When that read does not finish (SAP GUI stops answering in the middle of
  it), the list may stand where the read left it. The server then reads
  the screen again and answers that screen, with a line above it that says
  the read did not finish: the rows an answer names are the rows on the
  screen.
- A table control with rows above or below the ones on screen says so on
  the line after its rows, with the call that reads them. A maintenance
  view (SM30, OBA4) counts its entries itself (`Entry 1 of 260`), while
  its table counts blank lines for new entries too (`rows 268`): the line
  gives SAP's count, and says the other rows are blank.

  ```
  (rows 0 to 8 of 260 shown; 9 to 259 below: sap_look {"id":"tblSAPL0F00TCTRL_V_T043T","rows":"9-208"} reads them, "query":"<column>=<value>" in place of "rows" finds rows in all; SAP counts 260 entries ("Entry 1 of 260"), the other 8 rows are blank)
  ```
- `sap_look` with the control's `id` and `query` finds rows among all of
  them: `{"id":"tblSAPL0F00TCTRL_V_T043T","query":"BUKRS=1000"}` answers the
  rows of company code 1000, wherever they are, with their numbers.
- A query reads 1,000 rows a call. On a maintenance view with more entries
  than that and a Position button, the line says so and gives the batch
  that goes to a key at once, through Position's popup:
  `{"actions":[{"do":"press","id":"btnVIM_POSI_PUSH"},{"do":"set","id":"ctxtSVALD-VALUE[0,21]","value":"<first key>"},{"do":"key","key":"Enter"}]}`.

An agent should not conclude from the rows on screen that an entry is
missing.

A table control's line says how its rows are chosen: `rows can be selected`
where it has row selectors (`select` ticks one), and `no row selector:
choose a row by double-clicking one of its cells` where it has none, the
view holds cells of every column, and none of them takes input, as in the
IMG's "Select Activity" popup. Otherwise it says `no row selector` only.

Limits of long lists:

- Lists scroll down and up, not sideways: a grid wider than the screen
  shows the columns SAP has drawn. A table control's columns scroll with
  `"right"` and `"left"`.
- Web GUI draws only the tree nodes in view; a node further down is reached
  by scrolling the tree first.
- On Fiori, `sap_look` with an `id` reads that one control whole (also the
  part of a table below the fold); with `rows` and `cols`, those rows of a table and its columns by title. A growing list loads the rows of the range first, 120 at most per read. A column the table hides is named, with the call that shows it (`select` with `col`), and a table says the order of its rows (`sorted by Posting Date descending`) when it is known.
- On Fiori, a table whose rows have not come yet does not read as empty:
  one still loading says `(loading: its rows are not read yet; look again)`,
  and one an object page's lazy section has not bound yet says `(rows not
  loaded yet: select its section)`, where a loaded table gives its row count.
  A look waits up to 3 s for such tables on screen first. A field or text
  whose data has not come shows no value and says `(not loaded yet: select its
  section)`, or `(not loaded yet: look again)` outside an object page section.
- On Web Dynpro, a table or tree shows the rows the page has drawn;
  `sap_look` with its `id` and `rows` scrolls it there to read others, and
  leaves it scrolled.
- On SAP GUI for Windows (scripting), long lists were run on SAP GUI 8.00
  against ECC 6.0: an ALV grid of 162 rows and a classic list of 501 lines
  ([SAP GUI for Windows](../guides/sap-gui-windows.md#limits)).

## When the text is not enough

`sap_screenshot` returns a PNG of the session's window or tab: for charts,
HTML panels the text view cannot read, or to check a result by eye.
