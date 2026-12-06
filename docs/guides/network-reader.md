---
title: "SAP GUI for Windows without scripting: the network reader (DIAG)"
description: "Experimental: read SAP GUI for Windows from its network traffic (DIAG) where SAP GUI scripting is not available, through a local SAProuter."
---

# Network reader (no scripting)

::: warning Experimental
This method has run against SAP GUI for Windows on one ECC and one
S/4HANA system, read-only and with writes (business processes run end to
end by an agent), at one screen size and theme. See [Limits](#limits).
:::

The network reader lets the server read and drive SAP GUI for Windows
where SAP GUI scripting is not available, on your PC or on the SAP system. It reads
the traffic between SAP GUI and the SAP system (SAP's DIAG protocol), and
acts with the keyboard and, where SAP GUI has no key, the mouse. On Windows
it runs next to scripting by default (`SAP_GUI_METHOD` unset, `auto`); you
only route a connection entry through it. On a Remote Desktop, Citrix or SSH
session it starts only with `SAP_DIAG_PORT` or `SAP_GUI_METHOD=diag` (see
[Limits](#limits)).

::: tip Agree it first
Scripting is often off on purpose. Before you route a connection through
the network reader, check with your SAP Basis and security teams: it relays
your SAP GUI connection through a router on your PC, which reads it. It
does not read connections encrypted with SNC.
:::

## How it works

A SAProuter runs on your PC: the DIAG router. You point SAP GUI's
connection entry at it; it passes SAP GUI's traffic on to the SAP system,
and the server decodes a copy: the screen as SAP sent it, with SAP's field
names, every row of tables, grids and lists, and tree nodes.

- The bytes go on as they came, except the route request when another
  SAProuter follows, which is passed on one hop further.
- Nothing is loaded into SAP GUI.
- It cannot read connections encrypted with SNC: they are relayed, but not
  read (not supported).
- The router must be running before you log on, since SAP GUI connects
  through it. It starts with the first server that needs it; see
  [The router's lifetime](#the-router-s-lifetime).

### The router's lifetime

The router is a background process of its own, one per user and port. It
belongs to no chat and no server:

- The first reader that needs it starts it: an MCP server, the CLI daemon,
  `doctor`, `sessions`, or `sap-ui-automation diag-router start`. On a
  Remote Desktop, Citrix or SSH session, readers in `auto` start it only with
  `SAP_DIAG_PORT` set (see [Limits](#limits)).
- Every other reader attaches to the router that runs, and reads each
  connection from its logon on. Two chats, or a chat and the agent CLI,
  see the same SAP GUI logon.
- When a chat ends and its server exits, the logon stays, and the other
  readers keep reading it.
- It never exits while a SAP GUI connection goes through it. With no
  connection and no reader, it exits after `SAP_DIAG_IDLE` minutes (30;
  `0` keeps it running).
- `sap-ui-automation diag-router stop` stops it on purpose. The logons
  through it drop and SAP GUI says the connection was lost. The next
  reader that needs a router starts a new one; then log on again.

```sh
npx -y sap-ui-automation diag-router status
```

`status` says who owns the router (its process, its version, who started
it), the readers attached, each connection with its system and sessions,
what it can read (DIAG without SNC), how the reading went, and the idle
policy. The router runs with the `SAP_DIAG_PORT`, `SAP_DIAG_CAPTURE` and
`SAP_DIAG_IDLE` of the reader that started it. `doctor` says when yours
differ. Its log is in the state directory (`%LOCALAPPDATA%\sap-ui-automation\daemons\diag-3298.log`).

The router keeps the traffic of each connection in memory, up to 64 MB, for
readers that attach later. A reader that attaches after more than that has
passed since the logon cannot read that connection: log on again. Readers
attached before go on.

`SAP_DIAG_ROUTER=process` runs the router inside the server instead: its
logons then end when the server exits.

## Setup

1. Nothing to set: on Windows the server runs a SAProuter on
   `127.0.0.1:3298` (`SAP_DIAG_PORT` to change it) next to SAP GUI
   scripting, and the agent sees the sessions of both. Set
   `SAP_GUI_METHOD=diag` only to use the network reader alone, for example
   where nobody watches the agent.
2. In SAP Logon, edit the connection entry: put `/H/127.0.0.1/S/3298` at the
   start of its SAProuter string (before your company's router, if there is
   one), and log on again.

For example, a connection entry with no router of its own gets the
SAProuter string `/H/127.0.0.1/S/3298`; one that had `/H/router.example.com/S/3299`
gets `/H/127.0.0.1/S/3298/H/router.example.com/S/3299`.

To use the network reader alone, set the variable when you add the server,
for example in Claude Code:

```sh
claude mcp add sap-ui-automation --scope user -e SAP_GUI_METHOD=diag -- npx -y sap-ui-automation
```

Then check with `doctor`. It reports scripting and the network reader
apart, and is ready when one of them works:

```sh
npx -y sap-ui-automation doctor
```

It asks the router itself, so it sees the connections every server
reads: who owns the router and who reads through it, that it listens, its
lifetime, the transport it reads, how many SAP GUI connections go through
it, whether they were read well, and what the router reported as going
wrong (a refused route, a capture that failed). A refused route is a
connection entry whose SAProuter string does not lead on from this router.

### Settings

| Variable | Default | Effect |
| --- | --- | --- |
| `SAP_GUI_METHOD` | `auto` | `auto`: scripting and the network reader both run (on a Remote Desktop, Citrix or SSH session, the reader only with `SAP_DIAG_PORT` set); `diag`: the network reader alone; `scripting`: no router |
| `SAP_DIAG_PORT` | `3298` | port of the local SAProuter |
| `SAP_DIAG_IDLE` | `30` | minutes with no SAP GUI connection and no reader before the router exits; `0`: never |
| `SAP_DIAG_ROUTER` | `shared` | `process`: the router runs inside the server, and its logons end with it |
| `SAP_DIAG_CELL` | from the traffic | `cw,ch[,x0,y0]`: the pixel size of SAP GUI's character cell (and the offset of the first one in the screen area), if clicks miss on a theme or scaling |
| `SAP_DIAG_MAXIMIZE` | on | `off`: SAP GUI's session window keeps its size; by default it is maximized once, before the first transaction opened in it, so that fewer fields sit under its edge |
| `SAP_DIAG_REQUEST_MS` | `3000` | how long to wait for SAP GUI to send a request after a key or a click, before saying the input may have missed |
| `SAP_DIAG_QUIET_MS` | `60` | how long the traffic must be quiet after SAP's answer before an action ends |
| `SAP_DIAG_CAPTURE` | off | a folder where the raw traffic is kept, to debug the decoder (see [Capture](#capture)) |

## What the view gives

The same view as the other surfaces ([The screen
view](../concepts/screen-view.md)): one control per line, with ids as SAP
GUI scripting names them:

- the status bar as an `sbar` line (an error or warning comes first in an
  answer);
- the command field as `okcd  command-field` while no popup is open: it
  takes `{"do":"okcode"}`;
- `mbar  menubar` with the menus' names; every entry with `sap_look` and
  `id "mbar"`;
- the standard toolbar on one `tbar[0]` line, the application toolbar's
  and a popup's buttons as `btn[N]` lines, the other function keys on one
  `keys  keys` line;
- a field as `ctxtVBAK-VBELN  field  Order = "4711"  (edit)  (f4)`, with
  `(read-only)`, `required` and `(f4)` as on the other surfaces; a check box
  `chk`, a radio button `rad`, a dropdown `cmb` with its current entry, a
  push button `btn`, a group `box`; an element with no name of its own, or
  one another element shares, by its place `@row,col` (a button with its
  function code: `@4,2  button  Details {DETA}`);
- tabs on one line, `tabsNAME  tabs  Sales {tabpT\01} (selected), ...`;
- what SAP greys out, marked as on the other surfaces;
- controls: a table control, a grid, a tree (its folders open as SAP GUI
  shows them), a text editor, a toolbar control's buttons by text
  (`toolbar BOX (shell 107): Expand subtree | Find`, pressed with
  `{"do":"toolbar"}` on the grid or tree in the same container), an HTML
  page's text (`html`, cut at 400 characters). An ABAP editor's source is
  not read yet: its line says so, and `sap_screenshot` shows it;
- a window behind a popup as on the other surfaces: its values (5
  read-only ones at most), ticked boxes, selected tab and status, the rest
  counted; a popup behind the popup in front keeps its elements, not its
  keys. Actions go to the popup until it closes; an id of a window behind
  it is refused with the popup and its buttons (`sap_look` with
  `full: true` shows it whole).

`sap_look` with `full: true` gives the reader's own view: one line per
screen row, a field as `NAME@col=[value]` (takes input) or
`NAME@col="value"` (read-only), with every key and greyed-out key.

A value typed with `set` reaches SAP (and so the reader) only with the next
Enter or function key: until then the view shows it marked `(typed, sent
with the next Enter)`, and if the field then shows something else, the
answer says so.

When bytes were lost on the connection, or SAP sent something the reader
cannot read yet, a `note` line at the end of the view says so; `doctor`
counts both.

## Ids

The ids the view writes (`ctxtVBAK-VBELN`, `btnBT_HEAD`, `chkVBAK-AUTLF`,
`cmbVBAK-LIFSK`, `tabpT\01`, `btn[3]`, `@row,col`), and the forms below,
which recorded workflows hold, name the same element:

- A SAP field name: `VBAK-VBELN`; one with slashes as `/SCWM/FIELD` or
  `ctxt/SCWM/FIELD`.
- A push button or a tab by its function code in braces: `{HEAD}`. Without
  the braces it is taken too, when it names one button or tab.
- A tree node by its key, as the view writes it after the node (`{1}`).
  SAP pads some keys with blanks (`"          1"`): the view leaves them out,
  and `tree` takes a key with or without them.
- A toolbar button or function key by its text (`Back`), also with the key
  the view prints after it (`Display Document (F2)`), or as scripting names
  it: `btn[N]` is function key N.
- A tab by its function code or by its caption (`Administration`).
- A table cell `FIELD[n]`, with the table's own row number as the view
  prints it. A row not on show is scrolled to first; if it does not come on
  show, nothing is done. The other surfaces' forms work too: the table's
  id with `row` and `col` (a column's SAP name, title or place), or the
  column's field name with `row`. The part the columns' field names share
  stands for the table too (`{"id":"ACGL_ITEM","row":0,"col":"HKONT"}` in
  FB50), when one table has it: the cell is that structure's column
  (`ACGL_ITEM-HKONT`), and a last part several columns share is refused with
  their names.
- A grid cell for `set`: the grid's id with `row` and `col`.
- A position: `@row,col`.
- Grids and trees go by their container name.

An id written nearly right (another case, a scripting id such as
`wnd[0]/usr/ctxtVBAK-VBELN`, a column index) is taken when it means one
thing; in a scripting cell id `FIELD[col,row]` the row counts from the
first row on show, as scripting counts it. A name several controls share is
refused with their places, and an unknown id with the closest ones. A
selection criterion's name (`MS_MATNR`) means its `-LOW` field, and a tab
strip's name with the tab in `value` (`{"do":"select","id":"TAXI_TABSTRIP_HEAD","value":"Administration"}`)
that tab. `btn[N]` for a key the screen does not have is refused with the
keys it has.

Toolbar buttons and function keys have no function code in the traffic, so
`{BACK}` does not name one: the refusal lists the keys of the screen. A
function code can still go through the command field with `okcode`.

## Actions that work

- `okcode`, `key`, `set` (a field, a table cell, a cell of an editable
  grid; on a dropdown, `set` chooses the entry as `combo` does);
- `press`, `click`, `dblclick` and `select` (buttons, tabs, fields, list
  positions, table rows, grid rows, tree nodes);
- `check` (checkboxes and radio buttons), to the state `value` asks for: a
  box already there is not clicked;
- `focus` (a field, a grid row, a tree node);
- `f4` (a field);
- `combo`: SAP sends a dropdown's entries once and then only the list's
  id, but SAP GUI keeps every list in its cache on the PC
  (`%LOCALAPPDATA%\SAP\SAP GUI\Cache`), and the method reads it there.
  Without a key, `combo` lists the entries; with one, it takes a key or a
  text, refuses an entry that is not in the list, and chooses it by its
  place in the list (a click gives the dropdown the focus, Home and Down
  move to the entry, Tab leaves it; no Enter). An empty key (`""`) chooses
  the blank entry. With no cached list it types the text it was given
  (`SAP_DIAG_COMBO=type` types it always);
- `scroll` up and down (table controls, lists, grids, and with id `screen`
  a screen taller than SAP GUI's window: send Enter after it). Over a
  subscreen that scrolls on its own, such as XD01's address tab, `scroll`
  `screen` turns nothing when `set`, `combo`, `check` and `click` reach
  every element there by themselves (see below);
- `tree`, `grid`;
- `toolbar`: the screen's toolbar by text or a known ALV function code
  such as `&SORT_ASC`; a grid's own toolbar by a button's whole name;
- `sap_look` with `id`, `rows` and `cols`.

Keyboard first: function keys and the command field for buttons, Ctrl+Home
and the arrow keys to a grid cell or a tree node, Page Down and Page Up for
table controls and lists. The mouse goes only where SAP GUI has no key
(into a field, a dropdown, a row selector, a grid's column header to give
it the focus), at a point computed from the cell size SAP GUI reports in
the traffic, so SAP GUI's window must be on the screen.

## Actions that are refused, and why

Each refusal says what to do instead.

- `focus`, `f4`, `set` and `check` where their first click would press,
  tick or open something: on a push button, a toolbar button, a tab, a list
  line, or an element the reader cannot classify (`focus`, `f4` and `check`
  are also refused on dropdowns; `check` works only on checkboxes and radio
  buttons; `set` works on fields, editable cells, and dropdowns).
- `scroll` while values typed with `set` or boxes ticked with `check` have
  not reached SAP: a page key would send them. The view marks them
  `(typed, …)` and `(ticked, …)`. `sap_look` with an id answers the rows
  on show then, with those values in them.
- A table control is not paged when its first row on show has no plain
  field to put the cursor in.
- A click into a table cell right of what SAP GUI shows of the table (its
  columns beyond the window's width): it would land in another cell. `set`
  reaches such a cell with Tab from the leftmost cell on show that takes
  text, as a person does, in the tables where the Tab stops were checked
  (FB50's G/L items, ME21N's items); SAP GUI then scrolls the table
  sideways, and the table's other cells are refused until SAP's next screen
  (send Enter), except the next ones in the same row (Tab or Shift+Tab on
  from the cell typed last). Elsewhere it is refused.
  The fixed columns stay on show and stay in reach (FB50's G/L account, D/C
  and amount), and the view follows the scroll. Before typing, the driver
  checks that a text cursor shows on the cell's row (none shows on a button
  or a box), else it types nothing; after such a `set`, Enter is judged as
  after a Tab of the agent's.
- A click on an element of a subscreen scrolled out of view (the view marks
  its row `(scrolled out of view)`): the refusal gives the scroll.
- A click at a row under the window's scroll bars (the last row of a screen
  taller or wider than the window): the refusal gives the scroll that brings
  a table row up.
- `scroll` sideways (the view already has every column SAP sent).
- A grid toolbar button named by part of its name, and a button found for a
  word rated safe whose own name says it writes.
- Anything SAP greys out, and any action on the logon screen.
- Any input when the session's window cannot be told apart without doubt
  from another SAP GUI window with the same title (one that may not go
  through the router), or when that window is minimised.

On a screen that only displays (its title says so, and none of its keys is
an offered Save), a button whose text does not act moves to another view,
as on the scripting surface; so does a button named as the start of a
search (BP's locator "Start").

The guard rates an action by the input it sends: any click on a push
button or a box with a function code is judged as pressing it, and a click
on a button in a table-control row or on an element the reader cannot
classify is treated as a write ([Safety model](../concepts/safety.md)).

## Waits

An action ends when SAP has answered the request its last input made (and
every request before it), as seen in the traffic, not after a fixed time.
If SAP GUI sent nothing after a key or a click, or SAP has not answered
within the action's `timeout` (60 seconds by default, up to 600), the
answer says so; `sap_look` during a step still running says the screen
will change.

If SAP's answer was lost or could not be read on the connection, the action
says the session state is unknown; the next action is refused until any
`sap_look` (with or without an id), which takes the last screen read whole
as the state. Bytes lost on the connection that cannot be told to one
session never cut another session's step short.

## Windows

Several sessions (`/o`) are matched to their windows by title, by the
system and client in the status bar's system field (never read from the
status message), by the status bar's message, and by the window each was
first matched to without doubt. Showing the system and client in SAP GUI's
status bar helps when several windows share a title.

A session's id is `sapgui:diag:<connection>:<mode>`, for example
`sapgui:diag:0:1` for the second session of the first logon. Pass that id
as `session`: a bare number is a place in `sap_sessions`' list, not a
session number. The answer to `/o` names both ids.

## Record and replay

`sap_record` and `sap_replay` work with this method: a test names controls
the way the actions do and records the method, so it is replayed with the
same method (and not exported to VBS).

- Information popups are passed with their Enter key. A recorded Enter on a
  popup that only informed is not sent when SAP does not show that popup
  this time (its checks still run).
- The recorded answer to a question (Yes, Save, any button of a popup that
  asks) is never skipped: if SAP does not show the question, or shows
  another popup in its place, the step fails.
- A screen damaged in transit is never judged: the replay waits for a
  whole one, or fails the step with "screen damaged in transit".

See [Recording and replay](record-replay.md).

## Robustness

Lost or garbled bytes do not blind the connection: the decoder finds its
place again and marks the screens that may miss parts. A compressed block
that says it holds more than 64 MB is not read. The router keeps SAP GUI's
connection even if a reader fails, and writes what went wrong (a refused
route, a reader or capture that failed) to its log, to the readers' logs
(stderr) and to `doctor`. A reader whose link to the router breaks
attaches again and goes on where it was.

## Capture

`SAP_DIAG_CAPTURE=<folder>` keeps a copy of the raw traffic to debug the
decoder (off by default).

::: warning
The file holds everything SAP GUI sent and received, your logon included.
Keep it local and delete it after use.
:::

The router writes the capture, one file per connection, so the setting
counts where the router was started: with a router already running, run
`sap-ui-automation diag-router stop` (it ends the logons through it), set
the variable, and start the server again.

The file is made readable by its owner only where the system allows it. A
capture that cannot be written is stopped and reported; reading and the
logon go on.

## Limits

- **Live status.** Run against SAP GUI for Windows 8.00, Quartz theme at
  100%, a maximized window on a 1280x800 desktop, on one ECC 6.0 system
  (client 800) and, on 26 November 2026, one S/4HANA system:
  - 20 and 25 November 2026, read-only: selection screens, VA03 and VA02
    with their item table controls (scrolled too), VA05's grid, ME23N's
    item table and header tabs, MMBE's stock tree, MB52's list, the SAP menu
    tree, a second session with `/o`, batches, the guard, record and
    replay;
  - 25 November 2026, an agent (Claude Haiku) running 26 business processes
    with writes allowed, three times over while the method was fixed:
    G/L postings (FB50), transfer postings (MB1B), customers (XD01, XD02),
    sales orders to invoices (VA01, VL01N, VF01), requisitions to orders
    (ME51N's editable grid, ME21N), dropdowns, tables scrolled sideways,
    screens taller than the window, and the guard on change and safety
    tasks. The bench checked in the database what was saved;
  - 26 November 2026, by hand and in three more rounds of the same 26 ECC
    and 12 S/4HANA processes (23 of 26 and 11 of 12 passed in the last):
    FB50's whole entry in one batch (dropdowns, a cost center by Tab),
    ME21N's requisition reference by Tab, VA01's delivery block (an entry
    and the blank one), XD01's address tab scrolled, BP's Find on S/4HANA
    with writes off, ME2L's list paged;
  - not tried: S/4HANA beyond two rounds, other themes, scalings and
    screen sizes (expect to set `SAP_DIAG_CELL`), SNC, several SAP GUI
    connections at once.
- **Click points are measured on one layout.** The middle of a row is
  taken 30 px below its top at Quartz 100% (between a window maximized and
  one that is not); the Tab stops of a table row (input cells and buttons)
  and the fixed columns of a table scrolled sideways were checked on FB50,
  VA01 and ME21N only. Across a wide table control a click drifts to the
  right (ME21N draws its columns a little wider than their characters), so
  far cells are reached with Tab from the first column.
- **A subscreen that scrolls on its own** (XD01's address tab, its sales
  area data): SAP GUI may scroll it by itself, so the rows the view gives
  can be off. `set`, `combo`, `check` and `click` there first turn the
  mouse wheel up to the subscreen's top, then down by whole notches, and
  act at the row that brings; a `set` still checks the caret on that row
  before it types. Near the content's end, where the wheel may stop a row
  short, a click or a dropdown is refused, and a `set` goes only where a
  click a row off would change nothing. This needs Windows' mouse wheel at
  3 lines per notch (the default): otherwise nothing is done
  (`WHEEL_LINES`). A dropdown whose click brought no caret between its
  edges gets no key (`NOT_DROPDOWN`).
- **Tab pages SAP GUI switches itself** (MIGO's item detail: Transfer
  Posting, Material, Quantity, Where) come all at once, and the view lays
  their fields over each other on the same rows.
- **Dropdown entries come from SAP GUI's cache.** When a list is not in the
  cache (SAP GUI's cache off), `combo` types the text it is given and checks
  the key SAP received after the next step.
- **A screen taller than the window**, and a subscreen that scrolls on its
  own, scroll with the mouse wheel; SAP GUI says where to with the next step
  only, so send Enter after scrolling.
- **The compact view leaves things out** that the full view (`full`) and a
  look by id keep: a grid's other column titles and the ids of its empty
  columns, the SAP names of a table's open columns right of its edge, the
  function keys every screen has, all keys on SAP Easy Access, the keys
  after the first 12 (a line says how many), what SAP greys out (pressing
  it is refused with that reason), and a selection screen's generated
  function code of a multiple selection button (`<Multiple selection>@78`:
  the button is pressed by its place, `@row,col`).
- **Popups SAP GUI draws itself** (some termination messages) are not in
  the traffic: an action refused with "a popup is open" says so; close it
  with Enter.
- **A double-click in VA05 opens the order in change mode (VA02).** That
  is VA05's own behaviour, not the reader's: to read an order, open it with
  `/nVA03`.
- **Small trees are shown whole.** A tree of up to 40 nodes shows the nodes
  in closed folders too, marked `(in a closed folder)`: SAP sends them, and
  MMBE's stock levels can be read without opening the folders.
- **The router outlives the servers, not its own process or your Windows
  session.** Stopping it (`diag-router stop`, ending its process) drops the
  logons through it, and so does signing out of Windows; after the next
  sign-in, the first reader starts a new one. Over SSH it ends with the SSH
  session. Tried on Windows Server 2025 with SAP GUI 8.00: the router and
  the logon stay when the MCP client quits and its server ends with it,
  when the client ends its server's whole process tree (`taskkill /T`), and
  with the server under Electron and `ELECTRON_RUN_AS_NODE`, as Claude
  Desktop runs an MCPB server. A client that holds its server in a Windows
  job object that ends every process in it and lets none leave, as the MCP
  Python SDK's stdio client does, ends the router with it. With such a
  client, start the router first in a terminal (`sap-ui-automation
  diag-router start`): its servers attach to that router, and it stays.
- **A machine several people log on to shares its `127.0.0.1`.** On a
  Remote Desktop or Citrix host, another user's SAP Logon entry routed to
  `127.0.0.1:3298` reaches whichever user's router holds that port, which
  reads that traffic, logon included. Give each user their own
  `SAP_DIAG_PORT` and SAP Logon entry, or use `SAP_GUI_METHOD=scripting`.
  In `auto`, the router does not start on such a session unless
  `SAP_DIAG_PORT` is set. The server asks Windows which session it runs in
  (`tasklist`), since an MCP client may start it without `SESSIONNAME`;
  `SESSIONNAME` counts too. A session named `RDP-…` or `ICA-…`, session 0
  (`Services`: SSH, a remote shell or a service, which has no SAP GUI of
  its own), a disconnected session, or one that neither names counts as
  shared.
- **The view is bounded by SAP GUI's window.** SAP sends a screen sized to
  the window, so a small window gives a short, narrow view, and lists are
  cut at its width. Maximise SAP GUI.
- **What reached SAP is checked.** SAP GUI sends the table cells typed into
  with its request, and the reader reads them: a value that did not reach
  its cell is said as such ("SAP GUI did not send ..."), with the cell it
  went into instead, apart from one SAP changed or refused. A `set` checks
  that the text cursor came into the field (between its edges) before it
  types. When it did not come, nothing was typed and the view shows no
  `(typed, …)` for it; a caret on another row of the same table gets one
  click aimed again by that row difference. A read-only field is refused
  with the error or warning that closed it and the field beside it that
  takes input. In FB50's and ME21N's item tables, a cell more than three
  columns right of the row's first input on show is reached with Tab from
  that input.
- **Inputs can miss.** An Enter or a double-click that SAP GUI did not turn
  into a request within `SAP_DIAG_REQUEST_MS` is answered "SAP GUI sent
  nothing to SAP ... the input may have missed": look, then send it again.
- It needs SAP GUI's window on the screen (not minimised), since it acts
  with the keyboard and mouse.
- It cannot read connections encrypted with SNC.
- It runs on Windows, like SAP GUI for Windows.
- Lists do not scroll sideways; the view already has every column SAP sent.
