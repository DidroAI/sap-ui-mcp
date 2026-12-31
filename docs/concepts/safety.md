---
title: "Safety model: what the agent may do in SAP"
description: "The rules the server enforces whatever the agent decides: no logon, no password fields, a read-only setting, allowed systems and transactions."
---

# Safety model

What stops an agent from saving something wrong in SAP? First, your SAP
authorisations and the system you point it at: a test system is the normal
place to let it write, and for read-only work on production the real answer
is an SAP user with display authorisations only. On top of that, settings
can make the server read-only or limit it to some systems and transactions.
The server enforces these rules whatever the agent decides. They are a
safety net for an agent that makes mistakes, not a security boundary: see
[Security and data handling](../security.md) for what they do not protect
against.

The server works in your own sessions, as you, under your SAP
authorisations. It never logs on and never stores a password. Password
fields cannot be typed into, and nothing runs on a logon screen: log on
yourself. (With the Chrome extension, the extension can log on to a system
you registered, with a password it keeps; the server never sees it.)

## Settings

| Setting | Effect |
| --- | --- |
| `SAP_WRITE=on` (default) | actions that may write (Save, Post, Delete, Release, Approve, "Yes" on a save popup) run. Your MCP client's tool approval is the only question before them ([below](#approval-in-the-client)) |
| `SAP_WRITE=off` | read-only: every such action is refused. Navigation, display transactions, reports, filling fields and value help still run |
| `SAP_WRITE_SYSTEMS=SBX/100` | with `SAP_WRITE=on`, writes run only on these systems; on every other one they are refused as with `SAP_WRITE=off` ([below](#writes-on-some-systems-only)) |
| `SAP_ALLOW_SYSTEMS=ABA/800,S4H` | only these systems, optionally with a client, are visible and usable. A cloud launchpad that names no system: `origin:https://host[:port]`. Checked on every tool, each time: a session that moves to another system is refused from then on |
| `SAP_ALLOW_ORIGINS=https://myhost:44300` | only browser tabs of these origins are looked at |
| `SAP_ALLOW_TCODES=VA03,MM03` | the agent may open and work in only these transactions |
| `SAP_BLOCK_TCODES=SE38,SM30` | the agent may not open or work in these transactions |
| `SAP_ALLOW_LOGOFF=on` | the agent may end SAP sessions or the logon (`/nex`, `/nend`, `/i`, Log Off, Yes on the Log Off popup). Off by default, also with `SAP_WRITE=on`: logging off drops the unsaved work of every session, and only you can log on again |

Lists are separated by commas (or spaces) and are not case-sensitive. A
value of `SAP_WRITE` or `SAP_ALLOW_LOGOFF` the server does not know, or a
malformed list entry, stops it at start. Every setting: [Configuration](../reference/configuration.md).

Writes are on by default. The agent is told the setting in the server's
instructions and on the first line of the server's first answer
(`WRITES on (SAP_WRITE=on): ...`, `WRITES off (SAP_WRITE=off): ...` or
`WRITES on only on SBX/100 (SAP_WRITE_SYSTEMS): ...`).
You see `SAP_WRITE` under `Writes` in `npx sap-ui-automation setup`, for
each agent's MCP entry, which is what the agent's server runs with (setup
does not read an entry's `SAP_WRITE_SYSTEMS`). `doctor` shows only the
setting of the shell it runs in, `SAP_WRITE_SYSTEMS` included; a client
such as Codex does not pass the shell's variables to its server.

### What writes on protects, and what it does not

With `SAP_WRITE=on` these rules still hold: the system, origin and
transaction lists; no logon and no password fields; the command field only
through `okcode`; logging off only with `SAP_ALLOW_LOGOFF=on`; never saving
and logging off in one step; the ABAP Debugger rules
([below](#rules-by-surface)); and a write goes only to the screen the agent
saw ([below](#a-write-goes-only-to-the-screen-the-agent-saw)). A batch stops
after a write, after a step SAP says saved, and at SAP's error messages, and a write after its first one
does not run on a screen the agent has not seen in the batch
([Several actions in one call](../reference/tools.md#several-actions-in-one-call)).

Writes on does not protect against wrong data. An agent that saves the
wrong customer, quantity, price or storage location saves it, as far as
your SAP authorisations allow: SAP raises no message for wrong but valid
data. Your SAP user, a test system and your client's tool approval are what
stand before such a save.

## Approval in the client

With `SAP_WRITE=on` the server asks nothing itself. `sap_act`, `sap_replay`
and `sap_workflow_run` are marked destructive (`destructiveHint`), so a
client that asks before each destructive call (Codex) asks before each of
them. Under `off` they are not, unless `SAP_ALLOW_LOGOFF=on`. That approval
covers every call, not only the ones that write.

- **Claude Code:** leave `mcp__sap-ui-automation__sap_act` (as the plugin:
  `mcp__plugin_sap-ui-automation_sap-ui-automation__sap_act`) out of
  `permissions.allow`, or put it in `ask`.
- **Codex:** set `approval_mode = "prompt"` for that tool. In Full Access
  mode Codex asks nothing.

## Systems

With `SAP_ALLOW_SYSTEMS` set, a session is visible only when its system
(and, when the entry names one, its client) is in the list: `ABA` allows
every client of ABA, `ABA/800` only client 800. Sessions of other systems
are hidden from `sap_sessions`, which says how many were hidden, and every
tool refuses them. A session whose system the server cannot read passes
only when no list is set, or by an origin entry.

A cloud launchpad (SAP BTP, `cp.portal`) names no system and no client.
Allow it by its origin: `SAP_ALLOW_SYSTEMS=origin:https://flp.example.com`
(scheme, host and port, exactly as the tab's address has them; no path,
no wildcards). An origin entry allows only a Fiori launchpad at that
origin that names no system: a session there that names one must match a
system entry. So must every app inside the launchpad (Web GUI, Web Dynpro,
a UI5 app of another origin) that names its system; one that names none
must be at an origin the list names, and one that cannot be read is
refused. A Web GUI or Web Dynpro tab whose system cannot be read is not
allowed by an origin entry. `sap_sessions` names the entry for a hidden
launchpad. A malformed entry stops the server at start.

For browser tabs, `SAP_ALLOW_ORIGINS` narrows what is looked at before any
of this: tabs of other origins are not read at all.

## Writes on some systems only

`SAP_WRITE_SYSTEMS` names the systems where writes run, for an agent that
should post in a sandbox and only look things up elsewhere:

```sh
SAP_WRITE=on                 # the default
SAP_WRITE_SYSTEMS=SBX/100    # writes run only in SBX, client 100
```

On every other system, a write is refused and handed to you exactly as
with `SAP_WRITE=off` ([The agent prepares, you save](#the-agent-prepares-you-save)).
The refusal says why:

```
Refused: this action may write to SAP (key 11: Save (Ctrl+S)) and writes are off on PRD/100. It is left for the user: stop and ask the user to press "Save (Ctrl+S)" in their SAP window; ... SAP_WRITE_SYSTEMS allows writes only on SBX/100; only the user can change it.
```

Reads, navigation, filling fields and value help run on every system.

- **It only narrows.** `SAP_WRITE=off` turns writes off on every system,
  the list or not. Without the list, nothing changes.
- **Entries as in `SAP_ALLOW_SYSTEMS`.** `SBX` is every client of SBX,
  `SBX/100` only client 100. No wildcards. Write each system and client as
  `sap_sessions` shows them: `SBX (100)` is `SBX/100`. SAP GUI also shows
  them in its status bar and under System > Status.
- **Fail closed.** A session whose system the server cannot read, or whose
  client it cannot read for an entry with a client, is not listed: its
  writes are refused. A launchpad whose page and address name no client
  (no `sap-client=`) has none for the server: list its system without a
  client (`SBX`), or open it with `?sap-client=100`.
- **A launchpad that names no system** (a cloud launchpad) is listed only by
  an origin entry of exactly its origin, `origin:https://flp.example.com`,
  as in `SAP_ALLOW_SYSTEMS`. A tab that names its system is judged by its
  system only. A Web GUI or Web Dynpro tab that names none (its logon page,
  a page still loading) is not listed.
- **Apps inside a launchpad.** Each app inside a Fiori launchpad tab is
  judged by its own system, also when the launchpad names a listed system: a
  Web GUI or Web Dynpro app by the system it names, a UI5 app or a page the
  server does not read (a BSP app) of another origin by an origin entry of
  that origin. An app the launchpad starts on a system alias
  (`sap-system=PRD` in its address, or in the address its target mapping
  resolves to) is not listed: no entry can name an alias. An `open` or a
  link whose target the launchpad resolves to another origin, an alias, or
  nothing is judged there.
- **Hub launchpads.** A UI5 app of the launchpad's own origin is judged by
  the launchpad's system. In a hub deployment (a front-end server whose apps
  read and write a back end through a system alias that its addresses do
  not show), list the launchpad's system only if writes may run on every
  back end it reaches.
- **One system at a time.** The list judges the system the session works
  in. A write there that SAP passes on to other systems (an ALE message, a
  transport import, a remote BAPI) is not judged again.
- **Judged on the session as it is now.** Every action is judged on the
  system its session shows at that moment, also each step of a batch: a
  session that moves to another system writes only if that one is listed.
- **Inside `SAP_ALLOW_SYSTEMS`.** When `SAP_ALLOW_SYSTEMS` is set, every
  entry must lie inside it (`SBX/100` inside `SBX`, not `SBX` inside
  `SBX/100`); otherwise the server does not start and says which entry.

It holds for everything that acts: `sap_act` and its batches, the agent
CLI (a daemon started with another list refuses the call), `sap_replay`
and `replay` (a replay that reaches a write on a system the list leaves out
ends PREPARED there), workflows, SDK scripts (`writeSystems`, inside
`SAP_WRITE_SYSTEMS` when the process sets it) and `test`, chains of tests
included. `sap_sessions` marks a session it leaves out with `writes off
(not in SAP_WRITE_SYSTEMS)`; `doctor` shows the setting of its shell; the
side panel shows the systems; the ledger writes `off` for an action on a
system it leaves out. `setup --read-only` writes `SAP_WRITE=off`, which
wins over the list; setup does not write `SAP_WRITE_SYSTEMS`: add it to the
entry's `env` yourself.

## Transactions

The transaction lists apply to commands (`/nSE38`, `/oSE38`, `/*SE38`, or
`SE38` alone, also with parameters after it, as in `*SE38 RS38M-PROGRAMM=Z`)
and to the transaction the session is in. A menu entry, a
favourite or a double-click in a tree can open a transaction without a
command: the server reads the transaction before and after each action. If
an action of `sap_act` lands in a transaction the lists refuse, the server
says so and leaves it with `/n`. A replay judges each step by the same
lists; when a replay fails, `sap_replay` stays on the failing screen so
that the agent can look, and `sap-ui-automation replay` leaves the
transaction with `/n` unless `--stay`. On Fiori it closes the popups and
opens the launchpad's home page instead; an app with unsaved input, and a
page the replay's first `open` could not leave, stay open. If the session is already in one, only a command that
leaves it is accepted. With `SAP_ALLOW_TCODES` set, a session may still sit
on the start screens (`SESSION_MANAGER`, `SMEN`, `S000`, the launchpad
home).

`/nex`, `/nend` and `/i` close sessions, also with text after them
(`/i 1`); they are not transactions, and `SAP_ALLOW_LOGOFF` decides on them.

On Fiori the "transaction" is the app's intent (such as
`SalesOrder-display`), and the lists compare against that. When `open`
starts a Web GUI transaction through `#Shell-startGUI?sap-ui2-tcode=...`,
the lists also check the decoded transaction code (an allow list must allow
both `Shell-startGUI` and the transaction). A Web GUI app open inside the
launchpad is checked too, however it was reached (a tile, a link, a menu
inside it): by the transaction its frame shows or, while the frame loads,
the one its address starts. A list may name either one.
`#Shell-startWDA?sap-ui2-wd-app-id=...` is checked the same way, by its
leading Web Dynpro application name; while a list is set, an address that
names no Web Dynpro application is refused.

On Web Dynpro the "transaction" is the application (such as
`/SCMTMS/FRE_ORDER`), in a tab of its own and inside the launchpad, where
the launchpad's intent is checked as well. A Web Dynpro tab has no `/n`:
from an application the lists refuse, the agent opens one they allow by
its name (`{"do":"open","app":"/NS/APP"}`).

## The command field

The command field (`okcd`) takes commands through `{"do":"okcode"}` only.
`set` with a command that opens a transaction or a session (`/nFB50`,
`/oVA03`, `/*SE38`) is read as that okcode and judged as one. Any other
`set`, `focus` or action on the field itself is refused, on every surface,
so that a command cannot go round the guard: typing `/11` or `=SAVE` there
and pressing Enter would pass none of the rules above.

## OData reads

SDK scripts can read OData from a Web GUI or Fiori tab
([`sap.odata`](../reference/sdk.md#odata), experimental), and so does
the CLI's `replay` on Fiori, to read a person's save back once its toast is
gone: the object the page's bindings name, when the replay stops before the
Save and again in `--verify`. No MCP tool
offers it, `sap_replay` included, and a workflow the server runs may not call it. A request runs
only when it reads, with writes on or off and on any system: a GET of a SAP
Gateway service root (`/sap/opu/odata/<namespace>/<service>`, or a V4 root
below `/sap/opu/odata4/`), at the tab's own origin and in the session's
client, of an entity set or singleton the service's `$metadata` names (its
navigation, a property, `$count`, `$value`), or `$metadata` itself. Refused: any other method, a header or a body, `$batch`, every
function and action import (also those SAP calls with GET), bound
operations, query options a read does not take, and a system alias. The
tab sends the request with the method fixed to GET and follows no
redirect. `SAP_ALLOW_SYSTEMS` applies; the transaction lists do not.

## What counts as a write

Each surface classifies an action before it runs:

- **read:** value help, expanding a tree node, scrolling a list, listing a
  dropdown's entries;
- **navigate:** typing, Enter, tabs, Back, Execute (F8). A `select`,
  `press` or `click` on a tab strip with a tab in `value` is judged as that
  tab;
- **commit:** anything that may save, and anything not known to be safe.

Only commits are subject to `SAP_WRITE`.

The rule fails closed. A button, menu entry, function key or function code
is a commit unless it is known to be safe:

- by its key: Enter, Back, Cancel, F4, paging... (a toolbar button `btn[N]`
  is function key N). A button's words decide before its key: "Close
  Period" on `btn[8]` is a commit though F8 is Execute. Where the words are
  not covered, only Back, Exit and Cancel (F3, F12, Shift+F3) on the system
  toolbar count as safe by their key;
- by its function code, such as the standard functions of ALV grids (sort,
  filter, find, details) and choosing or changing a classic list's layout
  (saving or deleting a layout stays a commit). On a grid's or a tree's
  toolbar (SAP GUI scripting and Web GUI), a text that writes or acts
  decides before the code, and a code an application may reuse (`PICK`,
  `ENTR`, `BACK`) counts only where the text cannot be read; the same holds
  for a push button on DIAG;
- by its menu: entries under a list's Settings > Layout (SAP GUI
  scripting and Web GUI), and on Web GUI further selection criteria or
  dynamic selections;
- by its text, when the logon language is one the word lists cover;
- by its place: a screen that only displays (SAP GUI scripting, Web GUI
  and DIAG; below), and on Web GUI the Goto menu, value help, a message
  popup, a report's selection screen (its own buttons, but not one named for
  a function that acts or changes something).

A text that holds a commit word is a commit even when the rest of it is
safe ("Save and back"). On every surface, a word for a function that acts
beyond the screen (print, issue output, execute, start, assign,
distribute) outweighs a safe word too ("Print Overview", "Show and
Assign"), and so does a verb that changes what the safe word names ("Purge
History", "Reset Status"; "Reset Filter" changes only the view); a preview
excuses only its own print or output words ("Print
preview" is safe, "Preview and Print" and "Email Preview" are not); every
part joined to a safe word must be safe itself on SAP GUI and DIAG
("Refresh and Settle" is a commit there); and "Close" with another word is
a commit unless every other word names a part of the screen ("Close
Period", "Close Order" and "Close and Next" are commits, "Close Side
Panel" and "Close Tree" are not). SAP's `&` mnemonic hides no word: "S&ave
& Exit" is a save, "Log &Off" logs off. A cancel word with an object
("Invoice Cancel", "Cancel: Billing Document") cancels a document and is a
commit; Cancel alone, with its key, leaves the screen. A popup that asks
whether to save, post or delete makes every answer but No and Cancel a
commit; the Enter button of a popup that only informs just acknowledges
it. Enter or Space on a focused button counts as pressing that button.
Enter in a field counts as pressing the button it would press: the default
button of a Fiori dialog or of an HTML form in Web GUI, or, on the network
reader (`diag`), the push button SAP's cursor is on. Typing works only in
fields, never on buttons. An okcode is sent with Enter: with a popup open,
what Enter does on the popup counts too (on SAP GUI, `/nVA03` over "Save
the changes?" is a commit).

Ending sessions or the logon (`/nex`, `/nend`, `/i`, Log Off, Yes on the
Log Off popup) is judged on its own, because it closes sessions and drops
unsaved data: it is refused unless `SAP_ALLOW_LOGOFF=on`, whatever
`SAP_WRITE` says, and runs when it is on. On every surface, an action that
would save and log off at once ("Save and Log Off", Yes to "Save the
changes before you log off?") is refused under every setting: save first,
then log off. To leave a transaction, the agent uses `/n`.

### Safe and commit words

Commit words (save, post, delete, release, approve...) are known in
English, German, French, Spanish, Portuguese, Italian and Dutch. Safe words
(Display, Find, Refresh, Next, Back...) are known in English, German,
French and Spanish. In another logon language, only ids, keys and function
codes count as safe, so more actions count as writes. The lists are in
[`src/guard/words.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/guard/words.ts),
one table for all surfaces.

### The cost of failing closed

Some harmless buttons count as commits too (for example "Continue" on a
popup whose text the server does not know as safe): with `SAP_WRITE=off`
they are refused. The agent is told why, and can tell you. Examples:
"Job Overview", "Display Output", "Display Background Jobs", "Close Detail
Area", ALV's export entries (they write a local file), a Fiori link on a
name (not a number or a technical name) whose press handler has no telling
name, the Apply of a POWL worklist's quick criteria (it keeps them in the
user's query), and on DIAG a "data will be lost" popup over a transaction
that names no editing, back or cancel (taken as the Log Off popup).

### A screen that only displays (SAP GUI, Web GUI, DIAG)

When the title of the main window says "Display ..." and the system toolbar
has no Save, the transaction's own buttons and menu entries count as
navigate (item conditions, schedule lines, a list of orders). Such a screen
has no Save, but some of its own functions can still change data: see
[What it does not catch](#what-it-does-not-catch). Still commits: anything named with a commit word, functions
that act beyond the screen (print, issue output, start, execute...),
"Close" with a word that is not a part of the screen ("Close Order"), a
submenu named for a write (Delete, Issue Output, Background, Generate), the
System and Help menus, and the toolbar buttons of grids and trees.

### HTML viewers (Web GUI)

With `SAP_WRITE=off`, an HTML viewer in Web GUI (a page drawn by the
transaction inside the screen) is read-only except for pressing its buttons
and links by id. Typing, ticking, choosing in its dropdowns, and keys while
the focus is in the viewer (in a popup too) are refused, except Enter or
Space on a button or link and keys that press a popup or toolbar button by
id. The refusal names the toolbar button to press instead.

### Execute (F8)

Execute counts as navigate on purpose. It runs reports and lists (VA05,
ME2N...), which read. F8 counts as Execute only where its button says
Execute, or Execute and the report it runs; with no words (no button, an
icon alone) only on a selection screen. Other words decide by themselves
("Settle (F8)" is a write). On DIAG, an F8 missing from the function keys
read whole is not active and runs nothing. F2 (and a double-click,
which SAP receives as F2) counts as Choose where it has no words or its
words are Choose, Select, Details and what they name; other words decide
("Process (F2)" is a write). On SAP GUI scripting and Web GUI (not on DIAG),
Execute on a selection screen is a commit when the screen shows that the
report updates: a "Test Run" box that is not
ticked (tick it, and the report runs without writing), an "Update Run"
or "No Test Run" choice that is selected, a switch that names a test run but
not clearly which way ("No simulation log") with no test run ticked beside it, or a title that names what the report does and not
a list ("Deletion of Jobs", "Batch Input: Process All Sessions"). A report
that updates without any of these signs still runs: put known update
programs in `SAP_BLOCK_TCODES`.

Screens that run code you name are different. On SE38 and SA38 (a program),
the test screens of SE37, SE24 and SE80 (a function module or method, also
when reached from another workbench transaction), SE80, SAT and SE30, Execute
and its kin (F8, Direct Processing, Debugging, Background, With Variant, unit
tests) run ABAP code the server cannot judge. So do Enter on SA38 and `/*`
before SA38, START_REPORT, SAT or SE30 (it skips their first screen with
Enter). With `SAP_WRITE=off` they are refused, and the refusal names the
control for the user to press; reading the screen and filling in its fields
still run. SE37's "Test/Execute" and SE24's "In Test Environment" only open
the test screen and are judged as before.

`readTable` (the rows of a table in one call, through SE16N) is judged step
by step: the okcode, the table's name, Enter, the filters and F8 (Online)
each go through the guard as the agent's own actions would (also when the
run starts again because SAP named its date format or may have read a bare
number as another day, and when it reads in a new session). It runs no step the guard rates as a possible write, also
with `SAP_WRITE=on`, and sends none of SE16N's own write functions
(Maintain entries, Delete All Entries).

### Display and change mode (SAP GUI, Web GUI, DIAG)

The button that switches a screen between display and change mode
("Switch Between Display and Change" in BP, "Display <-> Change") counts as
navigate when its words say nothing else. It saves nothing: to change mode
SAP locks the object, as "Change (F8)" does, and Save is a step of its own;
leaving change mode with unsaved input brings SAP's "save?" popup, whose Yes
is a commit. Other buttons of a screen in change mode stay commits unless
they are known to be safe. On SAP GUI scripting, with `SAP_WRITE=off`, the
refusal of a view button on a screen in change mode (a "Change" title, Save
on offer) says to switch to display mode first, where the transaction's
buttons read, and to Cancel SAP's save popup rather than answer No.

### Fiori

On Fiori the same rule reads a control's id (Fiori elements gives its
standard actions stable ids, such as Save, Create, Delete, Edit, Cancel),
its text, its press handlers and where it sits. An OData action behind a
button is a commit. In a draft-enabled app, typing into a field saves the
draft on the server at once: on a draft the session opened that is not
counted as a commit; activating the draft (Save, Create) is. A draft the
session did not open (the user's own, on screen when the agent came or
reached from a list) is the user's work: with `SAP_WRITE=off`, typing,
ticking or picking a value into it and its Cancel or Discard Draft are
refused and handed to the user. A value help opened from the list's
filter bar sits in the filter bar's controls, also as a dialog (seen live
in V2 and V4 apps), so a pick from it runs; beside such a draft in a
flexible column layout that is expected but not checked live. With writes
off the session opens no draft itself (Edit and Create are refused); the
draft the user opens when the agent hands Edit or Create over to them is the session's to fill in, unless
the agent itself moved on before the user opened it. Opening an app is
navigation; an intent that
carries a function code for a transaction (`DYNP_OKCODE`; not VA03's own
Enter, `ENT2`, which opens the order for display, nor a display
transaction's first screen skipped with `DYNP_NO1ST=1`, as FB03 opens a
journal entry), or that opens
edit mode (`preferredMode=edit`, a draft's key), counts as a write. So
does an intent the launchpad starts in edit or create mode by its target
mapping's default parameters: the URL it resolves to is judged too, and an
intent the launchpad does not resolve counts as a write. A link or tile to
such an address counts as a write as well. An object opened by its key opens
in display mode, and one with a draft is not opened. It fails closed there too:

- `combo`, `set` and `check` on a control that is not a field are judged
  as pressing it;
- a link or tile whose address carries a function code
  (`sap-ui2-tcode=*...`, `~transaction=*...`, `DYNP_OKCODE`), or does not
  decode, is a write;
- a link whose press handler is not named for navigation (`onPress`,
  `onItemPress`), or has no name, is a write, unless the link shows a value
  (a number, an amount, or a technical name such as `C_SalesOrderQry` with
  no part that writes or acts), or the handler names only the link's own
  text and that text only shows ("Manage Queries", `onManageQueriesPress`;
  not "Report Time");
- a smart link (`sap.ui.comp.navpopover.SmartLink`, UI5 1.122 or later)
  pressed or double-clicked by its id (a double click on a link is one
  press) opens its popover of apps: it runs only when its press
  handler is UI5's own, its own address (if any) is a display app, and every
  handler and callback of the popover is named for navigation or is a
  template handler of SAP Fiori elements. Should it go
  straight to its one app, the server holds that navigation and the popover
  opens instead; each link of the popover is judged by the app it opens.
  A refused smart link says what decided (its popover's handlers, its own);
- a page's own message button (a count with a message icon, its handler
  named for the messages) only shows the messages;
- the Select or OK of a SelectDialog runs the dialog's confirm: it is a
  write when the dialog, a button of it or its confirm handler names a write
  or an act ("Assign Processor", `onAssignEmployee`). It only picks values
  when every confirm handler is named for picking (`catalogSelectConfirm`)
  and the title gives nothing to no one (not "Add Members", "Select
  Approver");
- `set`, `combo` and `check` on a field whose change or select handler is
  named for a write (`onApprove`) are writes;
- in a dialog or popover not known to be safe, every button of its own but
  No, Cancel, Close, Back, Help and Display is a write (OK, Continue, Go,
  Next, the emphasized one). Known to be safe: a message that only tells,
  a value help, a filter bar, and a sort, filter or settings dialog known
  by its class, by the button that opened it, or by a title over a text
  that says nothing else. Close beside a Cancel, a No or a
  "Keep Open" is what the dialog asks about, so it is judged as its OK
  ("Close order 4711?");
- the OK of a table's settings dialog (columns, sort, filter, group)
  changes the view only where the table keeps its settings in a view you
  save (variant management) or on the page: there it runs, the view shows
  as changed, and the view's own Save stays a write. A table that saves
  its settings for your user as they change (a smart table with a
  persistency key and no variant management; a V4 table whose persistence
  provider is global, or automatic with no variant management) posts them
  to the server on that OK: there the OK is a write, and so is `select`
  with `col`, which shows columns through that dialog in one call. A
  table that does not say where it keeps them is judged as one that saves.
  The settings dialog of a chart in a V2 app (a smart chart) is judged by
  the same rule; a chart in a V4 app is not: the OK of its settings runs
  as any sort or filter dialog's. On SAPUI5 1.96 and 1.108 these dialogs
  are plain dialogs: one that belongs to no table and no smart chart is
  not known to be safe, and its OK is a write;
- a link to a logoff address (`/logoff`, `sap-sessioncmd=logoff`,
  `#Shell-logoff`, also written with `\`, `..` or tabs) logs off;
- when a frame does not answer which control has the focus, Enter, Space,
  Delete and Backspace are writes.

### Web Dynpro

On Web Dynpro (SAP TM, MDG, SRM and other FPM apps) the same rule reads
a control's stable id, its text, its design and the window it is in. It
fails closed there too:

- Edit and Change are writes: they lock the object for other users, and
  some apps save a draft. So are SAP TM's planning and charges functions
  (Carrier Selection, Optimizer, Schedule, Assign, Fixing, Calculate,
  Subcontracting...), whatever safe word their text also holds;
- the page footer's main toolbar (Save) and an app's activation functions
  are writes, except their Cancel and Close; so is an emphasized, accept
  or reject button, and Yes, OK or Continue on a popup that asks;
- only FPM's own framework ids count as safe by id (Go, search, expand
  and collapse all, help, settings, export, the wizard's Previous), matched
  whole; an app's own toolbar ids (`fpm_ca_toolbar_element_id_2`) mean
  nothing. The wizard's Next into its last step, where FPM saves, is a
  write;
- the initial screen's Continue, and Enter in its fields, are navigation
  only when the title says the app displays;
- No, Cancel and Close decline a popup; a value help only reads;
- a hotkey counts as pressing its button (Ctrl+E is Edit); Enter in a form
  field outside a search or a value help, Ctrl+S, and a key on a control
  the server does not read are writes;
- a menu entry is a write when the menu's own text writes or acts.

The whole table is in [Web Dynpro](../guides/web-dynpro.md#what-the-guard-allows).

## Rules by surface

Not every rule holds on every surface. DIAG is the network reader
(experimental, [opt-in](#the-network-reader-is-opt-in)): it runs only with
`SAP_GUI_METHOD=diag`, and its sessions follow the DIAG column. "—" means
the surface has no such screen.

| Rule | SAP GUI scripting | Web GUI | Fiori | Web Dynpro | DIAG |
| --- | --- | --- | --- | --- | --- |
| A screen that only displays: the transaction's own buttons count as navigate ([above](#a-screen-that-only-displays-sap-gui-web-gui-diag)) | yes | yes | no: each control is judged by its id, text and handler | only the initial screen's Continue and Enter, when the title says the app displays | yes |
| Update run: Execute on a selection screen that shows the report updates is a commit ([above](#execute-f8)) | yes | yes | — | — | **no** (accepted risk, below) |
| Save and log off in one step: refused under every setting | yes | yes | yes | yes | yes |
| Log off: only with `SAP_ALLOW_LOGOFF=on` | yes | yes | yes | yes | yes |
| `MODE change` line under the header ([screen view](./screen-view.md)) | yes | yes | a `DRAFT` line instead | no | **no** |
| ABAP Debugger | stepped (F5 to F8, Exit); values, jumps, breakpoints and scripts refused; a stop the agent did not cause counts as a write. With writes off, `/h` is refused and a non-exclusive debugger is only read | only read, with writes on or off; `/h` refused with writes off | — | — | only read, with writes on or off; `/h` refused with writes off |
| Handover of a refused write (writes off) | in your SAP GUI window | in your tab; with a headless SAP window, the values to enter yourself | in your tab, or the values; leave by "Discard Draft" for the agent's own draft, else Back | in your tab, or the values; leave by the app's Cancel | in your SAP GUI window |
| Code runners: Execute on the SE37, SE24 and SE80 test screens and on the SE38 and SA38 program entry screen ([above](#execute-f8)) | refused, handed to you | refused, handed to you | — | — | refused, handed to you |

### The network reader is opt-in

On Windows the server reads SAP GUI by scripting. The network reader
(DIAG) runs only with `SAP_GUI_METHOD=diag`, in place of scripting, and its
development is on hold. With it, the server's first answer says so, and
`doctor` shows its checks. Its guard gaps:

- **No update-run rule.** Execute on a selection screen runs even where
  the screen shows that the report updates (an unticked Test Run, a
  selected Update Run). Put such reports in `SAP_BLOCK_TCODES`.
- **No `MODE` line.** A screen in change mode is not marked under the
  header, and a refused view button there does not say to switch to
  display mode first.
- **Not measured with each release.** Release checks and field tests do
  not run on it; its last guard inventory capture is from 4 December 2026.
- **Its router serves the whole machine.** On a machine several people log
  on to, another user's SAP Logon entry routed to its port reaches it
  ([Security](../security.md)).

## A write goes only to the screen the agent saw

Every action first waits until SAP is done with a step sent before it (at
most 15 s), and is judged on that screen. If SAP is still working after
that, or (network reader) its answer to that step was lost, nothing runs
and the answer shows the screen.

Before an action that may write runs, the server compares SAP's screen with
the last one it showed the agent: transaction, program, screen number and
popups. When SAP has moved on (a late answer, a popup, another program
acting on the session), the write does not run, and the answer is the
screen SAP is on now:

```
Not run: it may write, and SAP is not on the screen you last saw: it is now ZA01, program SAPMZA01, screen 100. Read the screen below; send the action again only if it is still what you want here
```

Sent again after that, it runs, because the agent has now seen that
screen.

Right before any action runs (`sap_act`, each step of a batch, the SDK),
the server reads the screen once more without waiting and compares it whole
with the screen the action was judged on: title, toolbar, controls and
popups. On Fiori, that read may be the one the action was judged on when
nothing on the page has changed since: no change to the page, its fields,
frames or address, no request sent, nothing busy or pending in UI5. Any
change, a relock or one popup in place of another, refuses the
action: "Not run: the screen changed after it was judged". Only toast
messages are left out of the comparison. The same rule holds for the first write of a batch; the later
writes of a batch follow the batch's own rule ([Several actions in one
call](../reference/tools.md#several-actions-in-one-call)). Before any
screen was shown there is nothing to compare, and the write runs.

In SAP GUI for Windows a read asks SAP GUI for every control, so the first
action of a call is judged on the screen the server read last (the answer
of the call before), when the server has sent nothing since. The read right
before the action must then find that very screen, control for control,
and the same control with the focus: Enter presses a button that has it.
If anything differs, nothing is sent on that judgement, and the action is
judged again on the screen as it is now.

## The agent prepares, you save

With `SAP_WRITE=off`, the agent can do everything up to the step that
writes, and you do that step. When it presses Save (or Post, or Execute
where that writes), the guard refuses it, and the answer tells the agent to stop and ask
you: say what it prepared, and press the control it names (its label and
key, such as "Save (Ctrl+S)"). On a screen you can see, the agent
stays there. You check the screen and press Save yourself. The agent can then
look again and read SAP's answer ("Standard Order 12345 has been saved").

Only a named write (Save, Post, Create...) on a screen that may be open for
change tells the agent to stop and stay. A button refused only because
nothing says it is safe, or a write where nothing is open for change, still
names the control for you to press if the task needs it, and tells the
agent what it can do instead (a tab, Back, Display), so it goes on with the
rest of the task.

A screen you can see is your SAP GUI window (by scripting or the network
reader, which drives the same window), or a tab in your Chrome or in a SAP
window the server started that shows. In a headless SAP window
(`SAP_CHROME_HEADLESS=on`, or `--headless` in `SAP_CHROME_ARGS`) nobody
sees the screen: the agent tells you the values it prepared, to enter
in your own SAP and save there, and leaves without saving. A Chrome reached with `SAP_CHROME_CDP` counts as one you
see: the server cannot tell whether it has a screen. A replay or a test
that reaches its write ends
[PREPARED](../guides/record-replay.md#prepared-replay-up-to-the-write) on
that screen, and an SDK script's `Refused` says the same as the agent's
refusal: the step is left in your window or tab when you can see it, and
the values to enter yourself when you cannot.

While the work waits for you, SAP keeps the document locked for everyone
else. If you will not save it, tell the agent: it leaves with `/n` (Web GUI
and SAP GUI) or discards its own Fiori draft, which releases the lock.
Leaving can lose earlier work on the same screen, so the agent discards only
input it entered itself or edits you allowed it to discard.

The ledger keeps the refused write as a line: what was left for you.

## The ledger

Every action sent to SAP, and every action the guard refused, is one line
in a local file: when, which agent (the MCP client's name) or `replay` or
`sdk`, the system, client, user and transaction, the action as sent, the
guard's rating, SAP's status bar after it ("Standard Order 12345 has
been saved"), the `SAP_WRITE` setting it ran under on its system (`off`
on a system `SAP_WRITE_SYSTEMS` leaves out) and the version of
sap-ui-automation that sent it. Agents, replays, workflows and SDK scripts all write to it,
and so does each [OData read](#odata-reads) of a script, refused or not.
An action SAP had not answered when the process ended, such as one a test's timeout cut off,
is written then as `sent`, with no answer and the time it was sent; `ledger` lists a day by time.
Steps a person did while a [person recording](../guides/record-a-person.md)
ran are written too, with `person` in place of the agent.

With `SAP_WRITE=off`, the refused writes are the ones left for you: the
agent prepares the screen, you press Save. The ledger shows what it
prepared and what it left.

```sh
npx sap-ui-automation ledger                 # today, one line per action
npx sap-ui-automation ledger --writes        # only the actions that may have written
npx sap-ui-automation ledger --day 2026-12-05 --json
```

`--writes` keeps the actions that ran, failed or were sent with no answer and that the guard rated
"may write", and those nobody rated (a step a person did while recording,
a step the server sent itself): the ledger cannot tell those apart, so it
shows them, marked `(not rated)`. A step a person did while a recording
ran is rated as an agent's would be and marked `person`: a Save done by
hand is listed, a tree folder opened by hand is not. A change to a Fiori draft, or its
Discard, is also marked "may write": the server keeps the draft change at
once, even where the guard lets it run with writes off (a draft you opened
when the agent handed Edit over to you). So is a change or Cancel on a
Fiori object page open for edit that shows no draft (an app that names the
object by its number): the server may keep it there too. An action the
guard rated no write that SAP answered with a message that says it saved
(the Enter that accepts a Save's warning posts the document) is marked
`(SAP says saved)`. The test runner and replay count all of these as "may
have written". Refusals are left out: they never reached SAP.

It is one file per day (`2026-12-05.jsonl`) in your local state folder
(`ledger --path` prints it), never sent anywhere. It holds the values that
were typed, as a recording does: treat it like the system's data.

Secrets are masked as `***` (the value field stays, to show something was
typed): a value typed into a field whose name looks secret (password, pwd,
kennwort, secret, token, api key, credential), a value refused or failed as
a password field, a value refused before SAP was asked what the field is
(a blocked transaction), and any text equal to `SAP_PASSWORD`, to a
`SAP_VAR_<NAME>` whose name looks secret, or to a replay, workflow or `test`
variable whose name looks secret (`--var api_token=...`, `sap_replay` and
`sap_workflow_run` `variables`), in the action, the note and the status bar,
in that line and the lines after it. Every other typed value is kept as sent. Only
your user can read the folder and its files.
`SAP_LEDGER=off` turns it off and `SAP_LEDGER_DIR` moves it
([Configuration](../reference/configuration.md#recording-and-files)). It
records what went through this server; what you do in SAP yourself is in
SAP's own change documents.

## What it does not catch

This is a safety net, not a guarantee. Use a test system and a user with
the authorisations you want the agent to have. These are the kinds of
case, known so far, where an action that may write runs with
`SAP_WRITE=off`, or where a rule does not hold. The list is not complete.
Each is accepted for now, or open as named:

- **A report that updates and shows no sign of it** runs with Execute (F8),
  on every surface. Put known update programs in `SAP_BLOCK_TCODES`.
- **DIAG has no update-run rule and no `MODE` line.** It runs only with
  `SAP_GUI_METHOD=diag` ([its gaps](#the-network-reader-is-opt-in)).
- **A Fiori draft the agent did not open, with writes on.** Typing into a
  field of a draft that is already open (yours, or another user's) saves
  that draft on the server at once, as any typing in a draft app does;
  Discard Draft deletes it. With `SAP_WRITE=on` neither counts as a write.
  With `SAP_WRITE=off` both are refused ([above](#fiori)), on a
  page known to be a draft: by its address, a visible Discard Draft
  button, or a field open for input bound to a draft entity
  (`IsActiveEntity` false). An app that keeps drafts in its own way,
  with none of these, is not known to be one, such as Create Supplier
  Invoice (its draft is bound by a node key), or an app that names the
  object by its number and binds no `IsActiveEntity`, such as Manage
  Sales Orders V2 on S/4HANA 2025 (seen on a new order). The ledger and
  the test runner still count a change there as "may write" when its
  object page is open for edit. In such an app, the
  session's own draft is known by its fields' binding paths and draft
  ids: an item page whose entity names no parent draft id, and whose
  items were not open on the page where the draft was opened, is not
  known to be the session's, and typing there is refused.
- **A function of the transaction on a screen that only displays.** On
  a "Display ..." screen with no Save
  ([above](#a-screen-that-only-displays-sap-gui-web-gui-diag)), the
  transaction's own menu entries and keys run as navigate unless their
  name says they write or act. Names that do are held back: Rename,
  Undo Modification (also Shift+F10), Change Option, Add to Transport,
  Clean Up, Debugging, Everything in BC Set, Deallocate, Register
  Document. A function with another name that changes data or objects
  all the same still runs, such as Restore in the ABAP Workbench (SAP
  greys it out on a display screen). Put such transactions in
  `SAP_BLOCK_TCODES` when this matters.
- **A custom button whose name is on the safe list** can still write.
- **Display and change mode.** Switching a screen to change mode (and
  Edit on Fiori and Web Dynpro, refused with writes off on those two) locks
  the object for other users until the agent leaves. It saves nothing.
- **Settings SAP saves by itself** (below): user settings, not business
  data.
- **What runs outside the guard:** a person's own clicks while a recording
  runs, and exported scripts (`.vbs`, Playwright) run on their own
  ([Record and replay](../guides/record-replay.md)).

### Settings SAP saves by itself

Some reads make SAP store a setting of your user in its own tables. The
server sends no write, so `SAP_WRITE=off` cannot stop them. Business data
does not change. Known cases:

- The Fiori launchpad keeps the apps you opened, what you searched for
  and the state of its Web Assistant in your personalisation (table
  `/UI2/CONTAINER`).
- A Fiori table that saves its settings for your user as they change
  (above) also saves a sort or a grouping chosen from a column header's
  menu. The guard refuses the OK of its settings dialog; a choice in a
  column header's menu still runs, and SAPUI5 saves it as your setting.
- Object value help (F4) in the ABAP Workbench (SE24, SE38, SE80) adds
  what you pick to its "Last Object Selected" list.
- The Object Navigator (SE80) remembers the last object it showed.
- When SAP saves your ABAP Workbench settings (table RSEUMOD), it also
  writes your user parameter SCL (upper and lower case in source code)
  from the Pretty Printer setting. SE24 and SE80 can save these settings
  while they only display a class. On S/4HANA new workbench settings say
  "keyword upper case" (`G`), so SCL can change from `X` to `G` when the
  agent only reads a class. To fix it for good, set the Pretty Printer in
  SE38 (Utilities > Settings) to the case you want (lower case for `X`);
  saving it also writes SCL. Setting SCL in SU3 alone lasts only until
  SAP next saves the workbench settings, which writes `G` again.
