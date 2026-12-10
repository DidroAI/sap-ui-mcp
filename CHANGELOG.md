# Changelog

All notable changes to this project are listed here. The project follows
[Semantic Versioning](https://semver.org); before 1.0, a minor version may
change the tools or the view format.

## Unreleased

### Added

- Web Dynpro ABAP and FPM apps (SAP TM, MDG, SRM): read and act, guarded.
  A Chrome tab at a `/sap/bc/webdynpro/` address is a session of its own
  (`webdynpro`, on by default in `SAP_SURFACES` and in the Docker image),
  its transaction the application (`/SCMTMS/FRE_ORDER`). The view prints
  its buttons with hotkeys and menus, fields, tabs, tables and trees,
  popups and messages in the usual line format, with handles of Web
  Dynpro's stable ids (`popup1/btn[0]` for a popup button that has none;
  ids of one rendering, `WD0736`, are refused). `press` (with `button` for
  a menu entry), `set`, `select`, `check`, `combo`, `f4`, `tree`, `scroll`,
  `key` and `open` (an application by its name) run on it and wait for its
  round trip. The guard fails closed: Edit, Save, SAP TM's planning and
  charges functions, the page footer's Save, Yes and OK on a popup that
  asks, emphasized buttons, Enter in a form field and anything unknown are
  writes; FPM's own search, help and export functions, value helps,
  Cancel and No are not. On an initial screen not for display, picking in
  a value help (a row, its OK, a value link) is a write: SAP TM opens the
  object picked for editing. A Web Dynpro app inside the launchpad is read and
  judged by the same rules, and the transaction lists check its
  application too; a key there whose control its reader does not see (the
  focus on none it reads) is refused under writes off, but Tab, Shift+Tab
  and Back. Recording, replay, the SDK (`sap.open(app)`) and the
  `sap-ts` export cover it; see [Web Dynpro](docs/guides/web-dynpro.md).
  Tabs of Edge and other Chromium browsers are classified the same way.
- `doctor`: the browser block is headed `Browser: Web GUI, Fiori, Web Dynpro`
  and names the Web Dynpro tabs it finds.
- Fiori: `focus` puts the focus on a control's input, a read. `open` with an
  app's title, or with an intent the launchpad cannot open, opens nothing and
  names the apps of that title or with those words, each with its `open`. A
  `set` on a filter that is not in the filter bar adds it to the bar first;
  date ranges are set as one value. A grid table (`sap.ui.table`) reads rows
  by range, up to 120 per read: rows off screen are scrolled to and read, and
  the table goes back; those rows carry no id (scroll to one, then act on it
  with `{"id":<table>,"row":n}`). An analytical table's total row is said as
  such and not counted; a plain table's row fixed at the bottom is a row.
  The full view of a Fiori page past the view budget is cut at a line, with a
  `NOTE` that names the control the cut falls in and the ids after it, each
  read whole with `sap_look` `id`.
- SAP GUI: `scroll` `right`, `left`, `rightmost` and `leftmost` move a
  table control's or a list's columns by a screen; a grid answers that its
  view reads every column. Toolbar buttons SAP GUI puts behind "More
  (Alt+F12)" are read, marked `(behind "More")`, and can be pressed.

### Changed

- **Breaking for agents that record:** `sap_record`, `sap_replay` and
  `sap_history` are no longer listed by default. They were called 0 times
  in 176 Fiori bench runs, yet their descriptions cost about 1,750 tokens
  on every model call. `SAP_RECORD_TOOLS=on` lists them again
  (`SAP_CODE_TOOLS=on` does too: a workflow starts from `sap_history`).
  A call to one of them while off says how to turn them on. The CLI
  (`sap-ui-automation record`, `replay`) and the extension's Start
  recording button record as before, with no setting. `sap_act`'s schema
  says the same in fewer words (ABAP editor notes shortened, the session
  field's text shared by `sap_look` and `sap_screenshot` cut by half).
  tools/list is 6,008 characters instead of 10,377, and the instructions
  1,138 instead of 1,240 (writes off): about 1.95k tokens less on every model call,
  ~24k per run on the Fiori bench (12.4 calls per run).

- Fiori: the compact view writes each SAPUI5 id as its shortest tail cut
  at `-`, `:` or `.` (was `--` or `::` only) that names the control:
  `fin.ar.lineitems.display.SmartFilterBar-btnGo` is `btnGo`,
  `…SmartFilterBar-filterItemControl_BASIC-Customer` is `Customer`. A
  control keeps its handle while the app is the same and the handle still
  names it. Actions take the short or the whole id; the server acts with
  the whole id of the control the guard judged. A handle several controls
  answer to (two visible buttons ending in `--Add`) is refused with each of
  them, where before the first was taken; a row and the controls in it
  name the row (`__clone19`), and a handle two UI5 frames answer to (the
  app's iframe and the launchpad) is refused with both. A table's short id
  with `row` or `col` is resolved before the guard too. `sap_history` and
  recordings keep the handle the agent wrote; a recorded step's target has
  the whole id. Ids were 28-39% of a Fiori view's tokens; this cuts them by
  about a third, ~14k tokens per run on the Fiori bench.

- Fiori compact view: lines the agent never used in 88 bench runs are left
  out, and the full view keeps them all. A split menu button's inner split
  button, main part and arrow have no line: the menu button's line names
  the arrow, `(menu: #arrowButton)`. A filter bar item's wrapper, whose
  field's line has the same label, has none, nor the launchpad's side menu
  toggle. Disabled buttons of one parent share one line with their ids,
  `DISABLED #ChangeButton "Edit Line Items", #ButtonBlockDunning "Block for
  Dunning"`. A type is its class alone (`SFBMultiInput`, was
  `smartfilterbar.SFBMultiInput`). Every control still resolves by its id,
  and the guard judges it as before. About 8% fewer view characters, ~10k
  tokens per run on the Fiori bench.

- Fiori: a step that changes the route inside one app (Go, a draft saved)
  is answered with a diff when most lines of both views are shared, where
  before the whole view went out again. The diff's header says `same app,
  the page changed`, and its `~ PAGE` line names the new page. The PAGE
  line's route is shorter: no `sap-*` launchpad parameters, no null
  `DraftUUID` or `IsActiveEntity=true`, and in the compact view a draft's
  guid cut to its last group (an object's own key, a UUID too, stays whole,
  and the full view keeps every guid). Each `DISABLED` line of a diff pairs
  with the line of the same first button. An action's log line leaves out a wait that ended in under 5 s,
  and on Fiori the control's type and id when they are the ones the agent
  wrote (`1. press`); a type in a note is its class alone.

- `SAP_WRITE=off`: a refusal only because nothing says the action is safe
  no longer says "do not look for another way". It says to use the
  control that only moves or reads (a tab, Back, Display), each judged on
  its own; a real write still says it.
- `SAP_WRITE=off` on Fiori: a button whose text is Scan (or Barcode) and whose
  press handlers are all named for scanning only (`onScan`,
  `onClickScanningButton`) opens the barcode scanner and runs. A handler with
  any other word (`onScanReceive`, `onScanGoodsReceipt`), with no name, or a
  Scan button in a dialog is still a write.
- The diff header counts the lines of the new view and the gone ones apart:
  `CHANGED 15 of 18 lines (30 gone)`. A Fiori page where more than half the
  lines changed comes whole. A whole Fiori view after one with the same
  launchpad shell bar says `SHELL as before`.
- Fiori waits for a change typed into a draft that the app has not sent yet
  before it reads; changes the app holds until Save are waited for once.

- `SAP_WRITE=off`: the button that switches a screen between display and
  change mode ("Switch Between Display and Change" in BP, "Display/Change",
  "Display <-> Edit") is navigate on SAP GUI, Web GUI and DIAG when its
  words say nothing else and no popup is open. It saves nothing: to change
  mode SAP takes the lock, and leaving change mode with unsaved input brings
  SAP's save popup, judged on its own (Yes is a write). On SAP GUI
  scripting, a refused view button of a screen in change mode ("Change ..."
  title, Save on offer) says to switch to display mode first.
- Fiori: `sap_act` with `app` and no `do`, with a look, or beside `actions`
  opens the app first (only in a Fiori or Web Dynpro tab; an app already on
  screen is not opened again). `select`, `press`, `click`, `dblclick` and
  `check` with a table's id and `row` are judged and act on that row. After
  a key that opened SAPUI5's "Scan a Barcode" dialog, the dialog is closed
  when that runs none of the app's code, and the answer says so.
- Web GUI: `click` on a checkbox or dropdown names the action to use
  (`check`, `combo`).
- Scroll and read answers changed wording: "moved X to rows a to b of N",
  "X is already there", "X did not move ... not row K" with the status-bar
  message that holds the screen, "(the end)" on the last row; a read names
  the rows it did not read and why, and "the control has no rows". SAP GUI
  reads the position back after the roundtrip. Web GUI reads every row a
  grid drew, also below the page's view and past 120 rows of a grid with no
  scrollbar.
- DIAG: the menu line ends `(every entry: sap_look with id "mbar")`.
- Recorder and replay: in DIAG, the command field is `okcd`; a toolbar
  control is known by its shell number (`shell 102`, the container's name
  is its label); an HTML control is `html-viewer`; a control with no place
  on the screen (a value help's hit list) is read, and a popup holding one
  stops the replay instead of pressing Enter; tab, tree node and table cell
  notes (`(selected)`, `(typed, sent with the next Enter)`, `(ticked, ...)`)
  are not part of the value. In SAP GUI, an icon is an `icon`, not a label.
  A recording that names a toolbar by its container, or an `html` target,
  may need to be recorded again.
- `SAP_WRITE=off`, F8: F8 counts as Execute only where its button says
  Execute (or nothing, or Execute and the report it runs), F8's name in
  SAP's own tools (SE16N "Online", SM12 "List", SE37 "Test/Execute", SE51
  "Test"), or Change/Edit alone or with MD04's "Element" or FS00's "cost
  element". Any other words decide by themselves, so "Settle (F8)",
  "Execute Payment Run", "Change Price (F8)" and DIAG's SM35 "Process" are
  refused. In Web GUI, "Online", "List", "Test", "Change Element" and "Edit
  cost element" on F8 now run. In SAP GUI and DIAG, Execute is also known
  in Italian, Dutch, Japanese and other languages; in a language none of the
  tables cover, F8 with words that are not known to be safe is refused.
- `SAP_WRITE=off`: the agent prepares, you save. A write refused on a
  screen you can see (your SAP GUI window, by scripting or the network
  reader, a tab in your Chrome or in a SAP window that shows) is left for
  you: the agent is told to stay on it, say
  what it entered and which button to press, and not to leave or retry.
  The document stays locked until you save or leave; if you will not save,
  the agent leaves with `/n` or discards its own Fiori draft. The server's
  instructions say the same. In a headless SAP window the answer is as
  before: say what would have been saved, and leave. What runs is
  unchanged.
- The SAP GUI scripting view says more: `required` on required fields and
  dropdowns, the open tab as `(selected)` with each tab strip's tabs kept
  together, `(read-only)` on greyed-out boxes and radio buttons and
  `(edit)`/`(read-only)` on dropdowns, greyed-out buttons, an icon as
  `icon "tooltip"`, a button's text once when its tooltip repeats it, a
  field with no label named by the caption right before it, a note that an
  HTML viewer's content is not read, a list tree's items, a column tree's
  values under their own titles, and a table control's off-screen columns
  folded into `off screen: columns ...`.
- The DIAG view says more: an `okcd` line for the command field, a
  `fields` line that says once how fields read, `(f4)` on fields with value
  help, a toolbar control's buttons (read only) and an HTML control's text,
  and the folders SAP opened in a tree. Behind a popup, the compact view
  names the window only, then `(blocked by the popup: ...)`. The compact view folds keys
  past the first 12, leaves out greyed-out keys and shows multiple
  selection buttons without their function code. With a toolbar or HTML
  control docked beside a main window, Enter after Tab is now rated a
  write.
- The Fiori view: `(f4)` on fields with a value help; `(error)`,
  `(warning)`, `(success)` or `(information)` on an ObjectNumber or
  ObjectStatus; header items named by a string `ariaLabelledBy`. The
  compact view folds tokenizers into their field, shows the launchpad's
  shell bar as one `SHELL` line, shortens long app ids to `~` handles,
  lists a responsive table's drawn columns with pop-in columns under their
  row, and shows a table's search field.
- The Web GUI view: table controls give `columns on screen: ...` and list
  their button cells (an icon button with no name of its own shows as
  `(icon only; column "...")` and is always rated a write); a long text
  editor gives `N lines`, its read-only state and `  line N:` rows, read
  with `rows`; names and values come from what the screen shows, not from
  tooltips, list-box ids or placeholders such as "Empty"; a radio button
  names the field right after it on its row; a text before a field with a
  label of its own no longer renames it.
- On every surface, a dropdown with up to 12 entries lists them in the
  compact view; a longer one shows its count.
- DIAG guard: a dropdown chosen with the arrows, or set to its blank
  entry, is left with Tab, and the Enter after it is judged as after Tab
  (as pressing the riskiest button), so `SAP_WRITE=off` refuses it when
  that button may write. Where the Tabs end with a field's caret, Enter is
  a plain Enter again.
- DIAG: `set`, `combo`, `check` and `click` in a subscreen that scrolls on
  its own (XD01's address tab, its sales area data) turn the mouse wheel to
  it themselves; `scroll` `screen` there turns nothing. This needs Windows'
  wheel at 3 lines per notch (the default), else nothing is done
  (`WHEEL_LINES`).
- The server's instructions: start with `/n<transaction>` only on a
  session the agent opened or one with no unsaved input.

### Added

- `sap-ui-automation library [--open] [--dir <folder>]`: one local HTML
  page that lists the recordings and workflows in `SAP_RECORD_DIR`. For
  each: whether a person or an agent did the steps (unknown for older
  files and for workflows), when, system, client and transactions, steps,
  whether it writes (`wrote` when a person's step saved, `may write` when
  a step is rated `commit` or the code calls a save; a workflow is never
  `reads only`, only `writes: unknown`), and its last replay or
  `sap_workflow_run`. Each entry links to its trace page and gives its
  replay and export commands to copy; on Windows only when the path can be
  quoted safely for both cmd and PowerShell. The page goes to your
  local state folder, never into the recordings folder; it follows no
  link, loads nothing from the network and shows every text from a file as
  text.
- `replay` and `sap_replay` save a small receipt per recording in the
  local state folder: passed or failed, when, the system, the surface,
  `SAP_WRITE`, and how many steps passed. A later failure keeps the time of
  the last pass. Nothing else from the run is kept. A run asked to resume
  (`from`) or to repair saves none, even when it stops before a step.
- Record a person in Web GUI. `sap-ui-automation record start --person
  [name]`, or `sap_record {"op":"watch"}`, records what the user does by
  hand in the Web GUI tab until `record stop`: the same `.saptest.json` an
  agent's recording gives, with `recorded.actor: "person"` and each step
  `observed`. The server reads the requests the page sends SAP; it adds
  nothing to the page. Values SAP filled in on a transaction's first screen
  become `set` steps marked `prefilled`. A password, or a field whose name
  looks secret, becomes a variable with no value that a replay asks for
  (in an agent's recording too); where SAP repeats it (status bar, trace
  screen) the file has `***`, and a replay shows its value as `***`
  (3 characters or longer in other text, as the ledger) while each file of
  a multi-file replay gets the real value. Exports read a secret from
  `SAP_VAR_<NAME>` and stop without it. A step the server cannot map yet is kept
  as `unmapped`: a replay stops there and an export refuses the recording.
  You or the agent can start and stop the recording. A `sap_look` at one
  control (it may scroll) counts as the agent acting, not as the person. The ledger lists the steps with
  `via: "person"`. The CLI's daemon does
  not stop on idle while a recording runs; a server that ends mid-recording
  marks the file `incomplete`. Agent recordings now say `actor: "agent"`.
  Checked live on ECC and S/4HANA Web GUI: VA03 by keyboard and mouse,
  replayed with `SAP_WRITE=off`. Fiori and SAP GUI for Windows: not yet.
- `sap-ui-automation import <file.vbs>`: a script from SAP GUI's own
  recorder becomes a recorded test (`recorded.actor: "person"`) that
  `replay` runs through the guard. A line it cannot map stops the import
  with its line number; loops and `If` blocks are left out and listed.
  The VBS export now writes a toolbar menu entry
  (`pressToolbarContextButton` + `selectContextMenuItem`) and a grid
  `"cell"` step as the cursor only, so an export imports back the same.
- Extension 0.4.7: a **Start recording** button in the side panel. In a
  Web GUI tab it starts the same person recording as `sap_record watch`,
  held by the agent's server; **Stop recording** saves it and says where.
  The agent can start the same recording too (`sap_record watch`). The
  panel shows the step count while one runs, whoever started it, and the
  toolbar icon shows **REC**; Stop ends it at any time. A Fiori tab says
  "not yet", and an agent too old for the button says to update
  sap-ui-automation (the relay's `hello` now lists the requests it
  answers). The managed policy `recordingDisabled` turns recording off:
  the panel says so, and the server refuses a person recording in the
  extension's tabs, also when an agent asks for one. A policy that comes
  while a recording starts leaves no empty file behind. New in the protocol: a request from the extension
  (`{"type":"request","op":"record"}`) with its reply, the server's
  `recording` note, and the extension's `settings` note. PRIVACY.md and
  the store text list the new data: what you do in SAP, only while you
  recorded, kept on this computer.
- Microsoft Edge and other Chromium browsers. Edge works in every browser
  mode, checked live on Windows with Edge 158 (launch, attach and the
  extension, Web GUI); it is less tested than Chrome.
  - `launch` (the default) starts Google Chrome, else Microsoft Edge, else
    Chromium, else Brave, on Windows, macOS and Linux. Before, a machine
    with only Edge got "Google Chrome was not found". `SAP_CHROME_PATH`
    still picks another.
  - `attach` also finds Edge Beta, Chromium and Brave by their
    `DevToolsActivePort` file, after Chrome and Edge. Messages name
    `edge://inspect/#remote-debugging` beside `chrome://inspect`.
  - `extension`: the server sees Edge and Brave running, and starts the
    browser the extension last connected from when that was Edge, else the
    first one installed (before: always Google Chrome). The helper is also
    registered for Edge Beta and Dev on macOS and Linux, and for Edge as
    well as Chrome when no browser folder exists yet. On Windows, doctor
    says when the helper's registry key for Chrome or Edge is missing.
  - The SAP window has a profile per browser: Edge's is `…/sap-ui-automation/edge`
    (Chromium and Brave alike); Chrome keeps `…/chrome`, so its logons stay.
    Two browsers never share one profile.
  - Doctor and `browser` name the browser: `found Microsoft Edge at …`,
    `attached to Microsoft Edge 144…`, `Opened the SAP window (Microsoft
    Edge 144…)`. Doctor's check is now `Browser` and its block
    `Browser: Web GUI and Fiori`; sessions are a `browser tab`, not a
    `Chrome tab`.
  - Extension 0.4.6: it waits up to 10 s (was 3 s) for the helper's
    connection to open, which a slow machine needed.
  - "Google Chrome was not found" is now "No Chrome or Edge was found";
    the fix names both, and `SAP_CHROME_PATH`.
- The ledger: a local log of every action sent to SAP and every action the
  guard refused, one JSON line each in a file per day. It says who asked
  (the MCP client, `replay` or `sdk`), where (system, client, user,
  transaction), what was sent, the guard's rating, and SAP's status bar
  after it. With `SAP_WRITE=off` the refused writes show what was left for
  you to do. `sap-ui-automation ledger` prints a day. On by default and
  never sent anywhere; `SAP_LEDGER=off` turns it off, `SAP_LEDGER_DIR`
  moves it. Secrets are masked as `***`: values for fields whose names look
  secret, that were refused as password fields or refused before the field
  was known, and any text equal to `SAP_PASSWORD`, a secret-named
  `SAP_VAR_*` or a secret-named replay, workflow or `test` variable
  (`--var api_token=...`, `sap_replay` and `sap_workflow_run` `variables`).
  Other typed values are kept.
  Only your user can read the ledger.
- With `SAP_WRITE=off` and a popup open, a refused write says how to go on
  without it: close the popup first (Cancel/Escape), never `/n` or Back,
  which SAP does not take while a popup is open. A write the user can see is
  still left for them on the screen.
- `set` on the command field with a command (`/nFB50`, `/oVA03`, `/*SE38`)
  runs it as `{"do":"okcode"}`, judged by the guard as one, and the answer's
  line says so (no Enter needed). Anything else typed there is still
  refused, and the refusal's example is the agent's own command.
- DIAG (network reader), compact view: the lines of SAP GUI scripting and
  Web GUI, one control per line, `ctxtVBAK-VBELN  field  Order = "5000"
  (read-only)  (f4)`, in place of a line per screen row. Ids as scripting
  names them (`btnBT_HEAD`, `chkVBAK-AUTLF`, `tabpT\01`), `@row,col` for an
  element with no name of its own; the ids written before (`VBAK-VBELN`,
  `{HEAD}`, `{T\01}`) still name the same element, so recorded workflows run
  as before. `WINDOW wnd[N]`; the menu bar as `mbar  menubar`; the standard
  toolbar on one line; application toolbar keys as `btn[N]  button` lines;
  the keys with no button on one `keys` line; a read-only text right before
  a field is its label; a dropdown shows its key, never its list's internal
  id; an icon is `icon "<quick info>"`; a popup's keys are `btn[N]` under
  its `WINDOW` line; a button shows its function code only when it goes by
  its place; a greyed-out button and a window behind a popup are said as on
  the other surfaces. The header no longer says MODE, and the `fields` line
  is gone. The full view is unchanged. A name with slashes
  (`ctxt/SCWM/FIELD`) names that element, never one named by its last part.
  An unknown id is answered with the closest ids as the view writes them.
- Every surface: a window's menu bar, standard toolbar and keys line say
  `as listed before` in an action's answer when given unchanged on the same
  visit to a screen; the activity line and the ledger still name the button
  pressed there.
- SAP GUI scripting and Web GUI, compact view: the header names the system,
  client and user as on DIAG; the standard toolbar (the buttons SAP offers),
  each tab strip and each control's toolbar are one line, `Text {id}`; an
  empty read-only text field that only names another field's value is left
  out; a table's legend names the columns that are empty and read-only in
  the rows shown by title only; a control's dropdown button says `(menu)`
  and Cancel is `(F12)` on Web GUI too. The full view is unchanged. A
  recording's screens and a run's failure screen leave the header's user
  out.
- SAP GUI scripting and Web GUI, compact view: a button is named by the text
  it shows, then its tooltip when that adds words, then its key
  (`Hold: Hold Document (F5)`), as on DIAG. SAP GUI scripting: the header
  names the logon user from the screen read, and under a popup the main
  window's program and screen when it read that window before; a read-only
  field that shows an icon is `label  icon "<tooltip>"`, and a control
  toolbar's greyed-out button says `(greyed out)`, as on Web GUI.
- Web GUI: a read-only field with no label of its own is named by the
  label SAP shows on its row (MM03's description field: Material), as SAP
  GUI scripting names it, not by its dictionary text. A field that takes
  input keeps its tooltip (FB70's Tax Code), and so does one whose tooltip
  asks a question. SAP GUI scripting: a field that takes input and whose
  left label is another field's is named by its tooltip when it has one; a
  selection screen's text of another criterion ("to") names no field.
- SAP GUI scripting and Web GUI: a field with a value help ends in `(f4)`,
  as on DIAG and Fiori (`{"do":"f4"}` opens it); not on table or list cells.
- `sap_act` with `actions`: a warning (W) that an Enter raised on its own
  screen is accepted with Enter, up to 3 in a row, each judged by the
  guard as a typed Enter and named in the Enter's line. Not a warning that
  was there before the Enter (Save may have raised it), nor one SAP shows
  again. An action that may write does not run after such warnings in the
  same batch.
- Web GUI: `click` on a button presses it, on a tab or a radio button
  selects it, and on a read-only cell of a table control selects its row.
- Web GUI: a read with `cols` scrolls a table control sideways to the
  columns it names; the table's legend says that `set` and `sap_look` reach
  columns out of view by title. A column asked for with no value in a row
  is said empty (`Cost center=""`).
- Web GUI: a long read of a grid waits for the rows it scrolled to (it ended
  short); a classic list's line names the read of all its rows (200 at a time), and a
  read to the list's end says which row is its last line with anything in it.
- A read of `wnd[N]` answers with the screen, of `sbar` with the status line.
- Instructions: when the task names the transaction, start with its okcode,
  not with `sap_look`.

### Fixed

- SAP GUI on the DIAG method: the ABAP Debugger (new and classic) is
  read-only, with writes on or off, as in Web GUI: the agent reads it and
  the user steps it. A display screen counts as one only when its function
  keys were read whole, nothing was damaged and no menu entries are unread.
  A grid toolbar button found for a safe code is refused when its own words
  write ("Refresh and Close Period", "Details and Print").
- Fiori: `open` of `#Shell-startWDA?sap-ui2-wd-app-id=...` checks the Web
  Dynpro application it starts against `SAP_BLOCK_TCODES` and
  `SAP_ALLOW_TCODES` before the launchpad opens it, as `Shell-startGUI`
  checks its transaction. Only the leading application name counts
  (`/ZTEST/ORDER/`, `/ZTEST/ORDER;x` and `ZTEST/ORDER` are `/ZTEST/ORDER`).
  An address that does not decode, or names no Web Dynpro application, is
  refused while a list is set.
- SDK: under `SAP_ALLOW_LOGOFF=off` in the process environment,
  `connect({ allowLogoff: true })` or an `env` saying on no longer lets a
  script log off. Unset, it stays a default the options may change.
- SDK: `sap.grid(id)` is "not visible" only when the grid is not on the
  screen; a look that fails otherwise (`Drift`, a closed session) throws, so
  `.not.toBeVisible()` no longer passes on it. A regex with `/g` or `/y` in
  `expect` gives the same answer on every reading (`/y` stays anchored at
  the start), and `toEqual` compares values (key order, `Map`, `Date`,
  `NaN`), not their JSON; a key that holds `undefined` still counts as
  missing.
- Fiori: `set` on a multi-select dropdown (`MultiComboBox`, a filter bar's
  multi-select) picks its entries through the control; `"a, b"` picks each and
  `""` clears them. The field then holds exactly those entries: one chosen
  before (by a variant) is removed, and the answer names it. It typed the
  value, which the control dropped, and said nothing. A value it has no
  entry for fails with the entries. The guard reads such a control's
  `selectionFinish` handler as a change handler.
- `sap_look` with `query`: a text found only in the status bar (or the
  `PAGE` or `WINDOW` line) is said to be there, not "no line matches".
- Guard, every surface: a preview excuses only the print or output words
  that say what it shows. "Email Preview", "Execute Print Preview",
  "Preview of Email" and "Mailvorschau" are writes under `SAP_WRITE=off`
  (Fiori, Web Dynpro and the safe-word check let some of them run). One
  rule in `core/words.ts` (`outsidePreview`) replaces four copies. Web
  Dynpro and Web GUI judge a safe word as SAP GUI and DIAG do ("Refresh
  and Settle" is a write; Web GUI let it run, and now refuses
  "Display/Change" or "Find/Replace" as SAP GUI does). On a display screen,
  "Display order/delete", "Display order, save" or "Display order&post"
  no longer pass as a button that only shows: any join (`/`, `+`, `&`,
  `,`, `;`, "or", "then", "with") counts, as in the safe-word check. A
  key combination ("Display deletion log Ctrl+F5") is no join.
- Guard, every surface: "posting" and its nouns ("Buchung",
  "comptabilisation", "contabilización", "lançamento", "boeking") are
  commit words, so "Refresh with Posting" is a write under
  `SAP_WRITE=off`; one that names a field or the record shown ("Posting
  Date", "Posting Details") is not. Fiori judges a safe word as the other
  surfaces do: "Refresh and Settle" is a write there too. A "/" or "+"
  inside a term joins nothing: "Other G/L account", "Transaction Code
  Display On/Off" and a key combination inside a label read again; "Ctrl+S"
  stays a save.
- SAP GUI: `select` (or `press`) on a tab strip with a tab in `value`
  (`{"do":"select","id":"tabsITEM_DETAIL","value":"tabpTABIDT16"}`, its
  name or title) selects that tab and is judged as that tab: navigation,
  also with `SAP_WRITE=off`. A value that names no tab is refused with the
  strip's tabs, as Web GUI does. `press` or `select` on a control that
  takes neither (a user area, a container) says what to use instead,
  not that it may write.
- Web GUI: a "Server connection not available" message drawn over the
  screen is named in the view, right below its header, and an action is
  refused at once with what happened and what to do (ask the user to
  reload the tab), not after "The click on the control did not go
  through within 10 s".
- SAP GUI: a table cell named by its SAP name with column and row, no type
  prefix (`RV130-SELKZ[3,0]`), names that cell.
- Fiori: a table cell that shows only an icon gives the icon's tooltip.
- `SAP_WRITE=off`: a key written after a space at the end of a label
  (ME2xN's "Expand Items Ctrl+F3") is the button's key, not a word, so
  those buttons run; a Save key there (`... Ctrl+S`, `... Strg+S`, with
  or without parentheses) is Save on every surface. The popup that chooses
  a selection option ("Define Selection Options") runs its Copy (Enter)
  and Enter; its Delete Row stays a write.
- `SAP_WRITE=off`: soft hyphens and zero-width characters no longer hide
  a word that writes ("Save" with a soft hyphen inside).
- `SAP_WRITE=off`: abbreviations read as the words they stand for when
  checking for a write ("Inv. Cancel", "Rev. Document", "Del. Item",
  "Storn."). An abbreviation never makes a label safe: "Canc." and "Disp."
  stay unknown.
- Web GUI, `SAP_WRITE=off`: a menu entry that writes is refused on display
  screens too, and so is a submenu named for a write (Delete, Issue Output,
  Background, Generate).
- Fiori, `SAP_WRITE=off`: a link whose `javascript:` address does something
  (`javascript:approve(4711)`) is a write, and so is choosing an entry of a
  SelectDialog named for a write or an act ("Assign Processor").
- DIAG recordings: the recorder's own looks no longer use up the "SAP's
  answer was lost" note; the agent's next look or action still sees it.
- Web GUI: a read with `rows` or `cols` scrolls nothing while the status
  bar shows a warning (a scroll would confirm it), and where Web GUI gives
  no scrollbar object it reads what is on show instead of failing; the
  answer names the rows and columns not read.
- DIAG: a dropdown whose click brought no caret into it gets no key
  (`NOT_DROPDOWN`); a table cell closed after an error, and a field under
  the window's edge on ME51N/ME21N, get a refusal that says how to reach
  them.
- Fiori: a press, select or click on a table or list row is judged with
  what its list or table runs: the list's `itemPress` and
  `selectionChange`, the grid table's `cellClick`, `rowSelectionChange`
  and the Navigation item of its row action, and the row's own press
  handler. A plain cell of a row (a text, no press of its own) and an
  item's selection or delete control are judged as their row; a list or
  table itself with its selection handlers. Before, a row of a table
  whose `itemPress` is `onApproveItem` (or a row whose own press writes)
  ran under `SAP_WRITE=off` as a navigation. A row whose list only
  navigates (`onNavToDetail`) or listens to nothing still runs.
- Extension: a Web GUI post that sets a password field
  (`{"post":"value/wnd[1]/usr/pwdRSYST-BCODE","content":"..."}`, a field
  whose id has a part starting with `pwd`) is now forwarded without its
  body, like a logon form. Before, it passed whole, so the server could
  read a password typed into Web GUI.
- `SAP_WRITE=off`: "No" (and "Nein", "Non") counts as a safe answer only as
  a popup button's whole label, with its key, or with a tail that only
  declines ("No to All", "Nein, nicht sichern"). In a longer text it is a
  prefix or a number ("Non-Validating Action", "Apply (Non-Validating)",
  "Doc. No. Ranges"), and such a button could run with writes off on every
  surface. It is now judged by its other words. A test repair reads popup
  buttons the same way.
- Web GUI: Save in a popup is pressed, not cancelled. In SE38's Program
  Attributes popup, Save could end in "Cancel editing of properties?"
  while the answer said "pressed" (#80): before a click, an Escape meant
  for a list that Web GUI had not hidden yet went to SAP as Cancel. A list
  takes Escape only from the field it belongs to: before a click, a list
  over the button has its field focused again, then gets the Escape. ECC
  dropdown lists, whose ids Web GUI escapes, count as their field's. A
  press that SAP answers with a question to cancel or exit says so, with
  the question and its buttons.
- The test runner no longer retries a run that may have written. A test
  that sent an action that may write (Save, Post) and then failed, or that
  timed out while SAP was still working on an action, ran again with
  `retries` and could save a second document. Now it fails once and its
  error says why: `Not retried: it sent sap.key(11), which may have written
  to SAP`. Runs that only read and navigate, and saves the guard refused,
  are retried as before.
- Guard, with `SAP_WRITE=off`: dialogs that only change what a list shows
  run. Execute (Enter) in ALV's filter values ("Determine Values for Filter
  Criteria"), Copy (Enter) in S/4's Change Layout (its field list of column
  names was read as a question), ALV's Add Up Values on ALV's own list, and
  MB51's Material Document and Accounting Document. Saving a layout or a
  variant, and a popup that asks to save, are still writes.
- Guard, with `SAP_WRITE=off`: Enter named Copy or Adopt counts as plain
  Enter only in a list's view dialog (Change Layout, Filter, Sort) or a value
  help's hit list. Elsewhere, such as SE38's "Copy Program" popup, it does
  the copy and is a write, on SAP GUI, Web GUI and DIAG. DIAG also holds back
  an Enter whose words act ("Print (Enter)"), as SAP GUI does.
- An id that names nothing is answered with the closest ids of the screen,
  by the SAP name written as a part of one (`KUNNR`: `ctxtDD_KUNNR-LOW`)
  and by the label the screen shows, each with its label:
  `(closest: ctxtDD_KUNNR-LOW (Customer account))`. Web GUI says it for an
  action too, not only for `sap_look`; an id of another screen gets none.
  On an action, only ids that differ by at most half their name are named.
- `sap_act` with `newSession` and `actions`: the actions run in the new
  session once it is open, guarded as any batch. The call was refused, and
  the agent opened the session and acted in two calls. A step the batch
  refuses (a `/o`, a command or list the policy refuses, a step that does
  not parse) is refused before the session opens.
- Web GUI: `select` on a tab strip (`tabsTABSPR1`) with a tab's id or title
  as `value` selects that tab, judged as that tab. Without one it is refused
  with the strip's tabs; it answered "selected" and nothing changed. `press`
  on a tab selects it, with select's second click when the first is lost.
  An action on the toolbar (`tbar[0]`) is refused with its buttons. The
  handles the compact view prints for a tab strip and the toolbar
  (`tabsITEM_DETAIL`, `tbar[0]`) are read by `sap_look`. `set` on a radio
  button chooses it; errors for the wrong verb write out the right action
  (`{"do":"select","id":"tabpT\02"}`).
- Web GUI and SAP GUI: a read-only field with no label of its own takes the
  label on its row only when its tooltip says something alike (MM03's
  description stays "Material"). VA03's currency right of "Net value" is
  "SD Document Currency" again, MIRO's right of "Amount" its currency.
- DIAG: a checkbox or radio button with a function code shows its whole
  text: "Database table", not "Datab" (SE11, PA20, SE09). Its text was cut
  by the code's length. The compact view shortens the main window behind a
  popup as the other surfaces do (its values, ticked boxes, selected tab),
  and a popup behind the popup in front keeps its elements. An id of a
  window behind the popup is refused with the popup and its buttons.
- Compact view, every surface: a popup behind the popup in front leaves
  out its keys (they take nothing until it closes), a table's rows behind a
  popup go with the table's line, and "1 more line behind the popup".
- Guard, DIAG: an action on a dropdown with `row` is judged as on the
  dropdown: with a function code, choosing an entry is a write, as it is
  without `row` (it was rated as selecting a table row).
- Guard: F8 and F2 count as Execute and Choose only where every word of
  their button or key is that name or what it names; other words decide
  ("Process (F2)", "Settle Item (F2)" are writes). F8 with no button is
  trusted only on a selection screen: DIAG
  showed functions on F8 that SAP GUI and Web GUI do not show (SE14's Mass
  Processing, SM59's Create). DIAG: an F8 missing from function keys read
  whole runs nothing.
- Web GUI: a popup's fields are named only from the popup, never by a radio
  button of the window behind. S/4HANA's `lbl*NAME` labels are read. A
  popup's question stays its own label, so the guard reads it.
- DIAG answers and refusals:
  - mouse wheel (`scroll screen`, or a subscreen that scrolls on its own)
    while the cursor is in a table: refused, nothing sent. `The cursor is
    in table T now`: send Enter first;
  - a cell named by a row not on show: `Row N of table T is not on show
    (rows a to b are)`, with the scroll that brings it up;
  - a cell typed whose table SAP GUI's request carried nothing of: `SAP GUI
    sent nothing of table T`, not "SAP did not take it";
  - after an error, typing goes to the only open field, where SAP put the
    cursor; at the cursor only where its row is known;
  - a grid or tree docked to the screen shows even when its content came
    before the screen; one whose content is not read is named;
  - ME51N collapses its header even where SAP says the screen scrolls, so
    a field under the window's edge comes into view.
- Guard: fullwidth and compatibility letters ("Ｓａｖｅ", "ﬁ") are folded
  before words are matched, on every surface; "Ｐｏｓｔ" was no commit word.
  DIAG finds a key by its text folded the same way ("明細（Ｆ５）", "Find…").
- Network reader: a `set` whose text cursor never came to the field typed
  nothing, yet the view showed the value as `(typed, …)` and agents sent
  Enter for it. A value is now kept as typed only once every input of its
  `set` was sent. The error says that nothing was typed and nothing of it
  is pending, names values typed before that still are, names a window
  SAP GUI shows over the session's when there is one, and gives the next
  call. A caret on another row of the same table gets one click aimed
  again by that row difference, the caret checked at the cell's own row.
- Network reader: `sap_look` with an id while values are typed answers the
  rows on show with the typed values in them; it refused. `scroll` still
  refuses.
- Network reader: a read-only field or table cell is refused with the E or
  W message that closed it and the input field beside it (MIGO's
  `GOITEM-LGOBE` for `GOITEM-LGORT`). A read-only cell on show was clicked
  and answered "no text cursor appeared".
- Network reader: in FB50's and ME21N's item tables, a cell more than
  three columns right of the row's first input on show is reached with Tab
  from that input, as cells right of the table's edge are; a click there
  drifted into the next cell.
- Network reader: a field or cell reached with Tab is typed into only when
  the click it starts from brought the text cursor to that row and, after
  the Tabs, a text cursor shows (on the cell's row in a table): SAP GUI
  shows none on a button or a box, where a typed space would press or tick
  it. It is refused while a window SAP GUI drew itself is on top. After
  such a `set`, typed or not, Enter is judged as after the agent's own Tab
  (as pressing the riskiest button the cursor may be on).

- Test runner and SDK: the process environment is a ceiling for the guard.
  Under `SAP_WRITE=off`, a test's `test.use({ write: "on" })`, a project's
  or config's `use`, or `connect({ write: "on" })` or
  `connect({ env: { SAP_WRITE: "on" } })` in a script let actions that may
  write run (`sap-ui-automation test` passed the test's setting through).
  They are now refused. `SAP_BLOCK_TCODES` is always blocked, and an
  `allowTcodes` or `allowSystems` outside `SAP_ALLOW_TCODES` or
  `SAP_ALLOW_SYSTEMS` stops with an error that names it.
- Fiori: a Web Dynpro app opened from the launchpad (`#Shell-startWDA`,
  the MDG inbox, a TM freight order) was taken for SAP GUI for HTML, as
  both draw with Lightspeed, and keys into it were judged blind: with
  `SAP_WRITE=off`, Enter and F8 with the focus in the app reached SAP, and
  the answer said nothing was sent. Its frame is no longer taken for Web
  GUI: it is read and judged as a Web Dynpro app (see Added: Web Dynpro).
  Web GUI says "Nothing was sent to SAP" only when no frame of the page
  sent a request.
- Answers: an action's answer no longer sends the agent to look again. The
  diff header says `every other line is unchanged` and `NO CHANGE` says the
  screen is `exactly as in your last view`, where both said `sap_look shows
  it`; an action's answer that gives the whole screen starts with `This is
  the whole screen.`. The `sap_act` and `sap_look` descriptions, the server
  instructions and the skills say when a look is worth a call.
- Ids written nearly right (SAP-56): `ctxtX` for `txtX`, or `MS_MATNR`
  for `MS_MATNR-LOW`, reaches that control when exactly one control
  matches. The guard judges that control and the act goes to it; the
  answer says `(you wrote …)`. When several controls match, the id is
  refused with the list. A table column's field name with `row` still
  reaches that row's cell.
- Network reader (SAP-55): SAP GUI's session window is maximized once,
  before the first transaction opened in it, so that fewer fields sit
  under its edge. `SAP_DIAG_MAXIMIZE=off` keeps the window's size. Tab and
  Shift+Tab are keys that run under `SAP_WRITE=off`; an Enter after them
  is judged as pressing any push button the cursor may be on, and as a
  write when the window has a grid, tree or toolbar control.
- Reads in one call (SAP-58): a step `{"do":"look","id":…,"rows":…}` in
  `sap_act`'s `actions` answers as `sap_look`, and a failed read keeps the
  reason the batch stopped. A scroll's answer lists the rows it brought
  into view, and a `set` on a table cell is read back when the answer does
  not show its row. A read lists every row up to 120 and gives the exact
  call past that. `rows` is tolerant: a reversed range is turned round, a
  range over 200 rows is cut with a note, and `rows` or `cols` without an
  id read the only table of the screen.
- Guard: `Adopt (Enter)` in ALV's Change Layout dialog (Web GUI ECC) now
  runs under `SAP_WRITE=off`, as Enter. `Adopt` on a button not bound to
  Enter stays a write. A refusal of an action the server could not
  classify now ends `Tell the user which step was refused`.
- Web GUI: rows of a table control below the bottom of the page are read:
  the page is moved to show them. A cell a look showed with the page moved
  is judged as that cell, not as unknown.
- SAP GUI scripting: a session stopped in the ABAP Debugger no longer
  stops the server. SAP GUI answers no scripting call about such a session,
  and every tool waited on it: `sap_sessions` said "No SAP session found"
  after a minute, and the action that hit the breakpoint waited 180 s and
  then called it a long-running report. Sessions are now read with a time
  limit. The action that stops at a breakpoint returns in a few seconds and
  says where it stopped (program, screen, line); `sap_sessions` lists the
  debugger and the stopped session; a look or action on the stopped
  session says so at once. The agent can read the debugger with `sap_look`
  (source, call stack, variables). With writes off, `/h` gets a refusal
  of its own (what it does; the user switches it on), not the hand-off of
  a document to save.
- SAP GUI scripting: the agent steps through its own stop in the ABAP
  Debugger (new and classic): F5 to F8, Debugger > Exit (Application
  continues running), tabs, scrolling, a variable name to display; each
  step answers with the place and the source. Changing values, jumps,
  breakpoints and scripts are refused. A stop is the agent's only while it
  stays where the agent's step left it and was seen within 60 s. With
  writes off a non-exclusive debugger (implicit commits) is only read.
  Tested on ECC only, not on S/4.
- Web GUI: the ABAP Debugger (new, or classic in the same tab) is
  read-only for the agent, unlike SAP GUI: every action on its screen is
  refused, with writes on or off; you step it. A press whose wait ends
  with an error (still working, network, session ended) is no longer
  clicked a second time. `/h` notes that Web GUI may not stop in the
  debugger.
- Web Dynpro: `lsdata` cut short or malformed in an array no longer hangs
  the read of the page. A menu or a dropdown list that opens while the
  app is still working closes again, and its entry is not clicked nor
  said as pressed or chosen. A
  stream the page keeps open (server-sent events) no longer holds every
  action for 60 s.
- Web GUI: a list over the screen gets its Escape from its own field, never
  from an entry of the list. A greyed-out button pressed with `toolbar` is
  refused at once, not clicked or waited for. A dropdown whose entries
  could not be read first takes only the entry `key` or `value` names: a
  start or a part that several entries share is refused with the entries,
  not taken as the first. A menu entry whose id holds an escape is read
  from the menu's template. The start transaction is read from Web GUI's
  script, without serialising the whole page on every read.
- The ledger keeps the guard's rating ("may write") of an action whose id
  was written nearly right or whose app was named by its title: the entry
  for the act on the judged id had lost it.
- The side panel's activity masks values as the ledger does (a secret-named
  field, SAP_PASSWORD, a value typed before into a secret field, a refused
  action never rated) and shows a combo's key.
- A batch: an action after a `look` step that scrolled a table is no longer
  stopped as "the screen changed after it was judged". A `look` step that
  left a popup, another screen or a new status bar ends the batch before the
  next action.
- Two calls that list sessions at once: the slower one no longer closes a
  session the other one opened, and list numbers stay those of the newest
  list.
- A refusal said before an action is queued (the command field, a batch
  refused up front) answers at once; its ledger line is written in the
  session's turn, not during another call's action.
- A table read that SAP did not scroll back says where the table is, so a
  cell id counts from the right row.
- An error that is not an Error object is said, not "undefined".
- Workflow checks: a checker worker that ends while idle is replaced
  instead of hanging the next save, and checks run one at a time.
- `setup` exits 1 when an agent it was asked to set up failed, and prints
  usage errors on stderr.
- `setup` for Codex reads TOML's own escapes (`\e`, `\xHH`, `\UXXXXXXXX`)
  in an env value instead of failing, and a `}` in a value or a comment
  no longer ends the inline `env = { ... }`. `--agent=` with no ids is an
  error, as `--agent` with none.

## 0.6.2 (2026-12-04)

### Fixed

- `sap_act`: an action, alone or first in a batch, waits until SAP is done
  with a step sent before it (at most 15 s) and is judged on that screen.
  It could be judged on the screen from before that step, where F8 is
  Execute, and run on the next one, where F8 is Post, with writes off
  (notably while recording). When SAP is still busy, or on the network
  reader its answer to that step was lost, nothing runs (`stopped.why`
  `busy` or `lost`). The SDK does the same.
- Guard: the command field is read once, by its first word, as SAP reads
  it. `/nex x`, `/n ex`, `/i 1`, `/oex` and a `/IWFND/...` command without
  `/n` end sessions and need `SAP_ALLOW_LOGOFF=on`; they ran with writes on.
  `*SE38 RS38M-PROGRAMM=Z`, `/n*SE38 ...` and `/nSE38;x` are SE38 for
  `SAP_ALLOW_TCODES` and `SAP_BLOCK_TCODES`, which they passed.
- Fiori: a launchpad tab whose Web GUI app runs a transaction the lists
  refuse is refused, however it got there (a tile or link to
  `#Shell-startGUI?sap-ui2-tcode=SE38`, a menu inside Web GUI). The lists
  checked only `Shell-startGUI`.
- Fiori: `combo`, `set` and `check` on a button, row or link are judged as
  pressing it, and `combo` on a control that is no dropdown is refused.
  `combo` on Save pressed it with writes off.
- Fiori: Enter after `set` (`"enter": true`) or on a focused field is
  judged as the dialog's default button it presses; it ran as typing.
- Fiori: OK, Continue or the emphasized button of a dialog, popover or
  action sheet that asks a question ("Reassign task 4711? Your comments
  will be lost.") is a write; it ran as agreeing to a dialog.
- Fiori: a link whose press handler is not named for navigation
  (`onPress`, `onUnlink`, `onAssignDetail`), the main part of a split menu
  button, and a link or tile address with a function code
  (`sap-ui2-tcode=*...`, `~transaction=*...`) are writes. They ran as
  navigation.
- Fiori: OK on a sign-out question in a popover, and Enter or Space on the
  launchpad's focused sign-out button, log off: refused unless
  `SAP_ALLOW_LOGOFF=on`. They ran.
- Web GUI and Fiori: a word for a function that acts beyond the screen
  outweighs a safe word ("Print Overview", "Exec. Check", "Display Job
  Log"), a preview excuses only its own words ("Preview and Print"), and
  "Close" with another word is a write unless that word names a part of the
  screen ("Close Posting Period", "Periode schließen"). They ran with
  writes off. "Ausführliche Informationen" is no longer taken for
  "ausführen".
- Web GUI: `focus` and `f4` on an HTML viewer element click nothing, a
  click on the viewer itself is refused (press an element by its `html[n]`
  id), and Enter in a viewer form is judged as the form's default button.
  With writes off, `focus` pressed a viewer's button, `f4` followed its
  link, and Enter submitted its form.
- Web GUI: a key given by name (`"F8"`, `"Escape"`, `"F12"`) is judged as
  the toolbar button it presses, also on a popup. `"F8"` on a btn[8] "Post"
  ran with writes off while `8` was refused.
- Network reader (DIAG): Log Off, Yes or Enter on a log-off popup (with any
  title, "Confirm" too) and Shift+F3 on the SAP menu log off: refused
  unless `SAP_ALLOW_LOGOFF=on`. They ran as plain writes with writes on. An
  action that would save and log off at once is refused under every
  setting.
- Network reader (DIAG): Enter with SAP's cursor on a push button is judged
  as pressing it (Enter on "Post" ran with writes off), and Yes on a
  "Data will be lost" popup runs with writes off.
- Network reader (DIAG): an action runs only on the screen it was judged
  on. When SAP draws another screen between the judgement and the first
  input, nothing is sent and the answer says to look again.
- Network reader (DIAG): the decoder bounds what one message may unpack
  and build (8 MB and 262,144 objects) and what a connection keeps across
  messages (texts cut at 2,048 characters, the oldest rows of the largest
  grids dropped first, with a note). A few KB of traffic routed through the
  DIAG router could make it allocate gigabytes and drop every session.
- Chrome extension: a cookie command must name a shared site by its domain
  as well as its url, and `Browser.*` commands are refused. A paired server
  could set or delete another site's cookies.
- Chrome extension: a tab on a site shared by policy alone is held back
  while it shows SAP's logon page, and replaced as on a granted site. It
  stayed attached and shared.
- `setup`: a config file keeps its permissions, and one that is a link (a
  dotfiles repository) stays a link. A 0600 config came back 0664 under
  umask 002, and a link was replaced by a regular file.
- Guard, every surface: a word for a function that acts outweighs a safe
  word ("Show and Assign", "Check and Distribute", "Exe. Check"), SAP's `&`
  mnemonic hides no word ("S&ave & Exit" saves, "Log &Off" and "Sign&out"
  log off), and a cancel word with an object ("Invoice Cancel", "Document:
  Cancel") is a write. They ran with writes off. "Log-Off", "Signout" and
  "Fin de session" end the logon.
- Guard, SAP GUI (COM) and DIAG: a button's words decide before its key
  ("Close Period" or "Print" on `btn[8]`), "Close" with an object ("Close
  Order", "Close and Next") is a write also on a screen that only displays,
  and every part joined to a safe word must be safe ("Refresh and Settle").
  They ran with writes off. "Display Job Log" and "Close Tree" still
  navigate.
- SAP GUI (COM): an okcode sent with a popup open is judged by what its
  Enter does there. `/nVA03` or `BACK` over a save question ran with writes
  off, and over a log-off popup could log off. A toolbar entry is judged as
  the host chooses it (trimmed), and a toolbar query menu counts as safe
  only on POWL's Selection variant menu.
- Web GUI: a button's words decide before its key. In a logon language the
  words do not cover, only Back, Exit and Cancel on the system toolbar are
  safe by their key; "Chiudi periodo (F8)" ran with writes off. "Close"
  stands only beside window words ("Close Message", "Close Log" and "Close
  List" are writes).
- Web GUI: with writes off, an HTML viewer is read-only but for pressing
  its buttons and links: typing, ticking, choosing and keys in it are
  refused, also in a popup, and the refusal names the toolbar button to
  press instead. Enter in a viewer field posted its form.
- Web GUI: a bare SAP name that fits several controls of the top window is
  refused with their full ids; it acted on the first.
- Fiori: in a dialog or popover not known to be safe, every button of its
  own but No, Cancel, Close, Back, Help and Display is a write (OK, Go,
  Next, the emphasized one), list entries of a plain dialog are judged as
  buttons, and a leave-page dialog counts as safe only when every word of it
  is about leaving. A settings title ("Group", "About") makes OK safe only
  over a text that says nothing else. They ran with writes off.
- Fiori: a link or input whose handler has no name, or a generic one, is a
  write unless the link shows a value; a change or select handler named for
  a write (`onApprove`) makes `set`, `combo` and `check` a write; and when a
  frame does not answer which control has the focus, Enter, Space, Delete
  and Backspace are writes.
- Fiori: logoff addresses are read as the browser sends them (`\`, `..`,
  tabs, `//`), and `/logout`, `/signoff`, `sap-sessioncmd=logoff` anywhere
  and `#Shell-logoff` log off.
- Network reader (DIAG): a "data will be lost" popup over a transaction is
  a plain discard only when it names the editing, back or cancel; one that
  ends the session or SAP is the Log Off popup, refused unless
  `SAP_ALLOW_LOGOFF=on`. Back, Cancel or Exit on SAP Easy Access marks the
  popup that follows as the Log Off popup.
- Network reader (DIAG): the decoder no longer keeps destroyed grids, so
  memory stays flat when a transaction redraws large grids, and an idle
  connection gives its decode slot to a new one. `status` says when a
  connection is not read.
- `sap_act`, batches and the SDK: right before an action runs, the screen
  is read again and compared whole with the one it was judged on (title,
  toolbar, controls, popups). Any change refuses it; the same screen with
  another title or one popup in place of another ran.
- `sap-ui-automation` CLI: an answer longer than the pipe buffer is written
  whole; the type check of a workflow stops after 60 s instead of hanging;
  a test glob with an unclosed `{` no longer hangs.
- Chrome extension: a wrong pairing code or a busy relay is retried after
  30 s instead of every few seconds, and private tabs wait for leftover
  tabs to be released at start.
- Chrome extension helper: DPAPI runs the system's `powershell.exe` by its
  full path, calls `.NET`'s `ProtectedData` directly over base64 stdio
  (preserving non-ASCII passwords like `äöüß` and `€` and avoiding PowerShell 7
  `PSModulePath` conflicts), macOS Keychain encodes non-ASCII and
  control-character passwords safely for `security -w`, and `pair` tightens
  existing pairing files to mode `0600` on POSIX.

### Added

- SAP GUI for Windows: an ALV grid's own toolbar buttons are listed on the
  grid, each with the id to press.
- SAP GUI for Windows: an ABAP editor shows the visible source as `line N:`
  (numbered from 1). `set` with `row` replaces that line; without `row` it
  types at the cursor. `scroll` and `sap_look` with `rows` use those line
  numbers.
- Guide: [Coming from Playwright](docs/guides/from-playwright.md) maps
  Playwright Test's config, fixtures, locators, actions, waits, assertions,
  codegen, traces and CI to the runner and SDK, shows a VA03 test before and
  after with writes off, and ends with a prompt that migrates a suite.
- Claude Desktop bundle: the browser mode setting (`SAP_BROWSER`), and the
  tools for systems, logon, the library and workflows in its tool list.

### Changed

- Chrome extension: the side panel shows whether logging off is allowed;
  its homepage is the Chrome guide; `Page.getNavigationHistory` and
  `DOM.setFileInputFiles` are refused. `pack:extension` writes
  `sap-ui-automation-extension-<version>.zip`.
- `init`: installs skills only for the agents chosen; it installed Claude
  Code's when another client was chosen.
- The CLI's daemon names itself `sap-ui-automation CLI` as an MCP client,
  so the extension's side panel shows that name.
- The npm package no longer ships `docs/.vitepress`, and the Sora font
  carries its licence.

## 0.6.1 (2026-12-01)

### Added

- Official MCP Registry (`server.json`): lists the multi-arch Docker image
  (`ghcr.io/didroai/sap-ui-mcp:0.6.1`) alongside the npm package.

### Changed

- Refreshed v0.6.0 guides and documentation site assets, including `.md`
  mirrors and updated setup references.

## 0.6.0 (2026-11-30)

### Added

- Documentation: a tutorial on your own SAP, in VA03 with writes off: look,
  act, a check, record, replay on another order, a failure read line by
  line and its fix, the code export and the trace. Capabilities by method,
  with the test or dated run behind each; references for the SDK, the test
  runner and the file formats; guides for several sessions, reusable
  workflows and CI. Tests compare the reference pages with the tools the
  server lists, the settings, commands, SDK members and file schemas, check
  that every command and flag the tutorial uses exists, and type-check the
  docs' TypeScript.
- **Docker image** for Web GUI and Fiori: the MCP server on stdio with a
  headless Chromium, as `docker run -i --rm --init ghcr.io/didroai/sap-ui-mcp`.
  It runs as a non-root user; `SAP_WRITE` works as on any machine. Releases
  push it to `ghcr.io/didroai/sap-ui-mcp` for amd64 and arm64. You log on
  through `chrome://inspect` in your own Chrome, or the server works in your
  Chrome over CDP. Guide: `docs/guides/docker.md`.
- `SAP_CHROME_HEADLESS=on` starts the SAP window headless, for a machine with
  no screen.
- `SAP_CHROME_INSPECT=[address:]port` serves the SAP window's DevTools on a
  port while the server runs, for `chrome://inspect`: how you log on in a
  headless window. It listens on `127.0.0.1` unless an address is named;
  another address only in a container with a network namespace of its own,
  never with `--network host`, where `doctor` and the agent's answers say
  why and what to set. The server's instructions, `sap_sessions` and a
  refusal on SAP's logon page say where the user logs on.
- `sap-ui-automation browser --wait` keeps running with the SAP window: a
  container that holds the logon between agent sessions (`docker exec`).
- The network reader's DIAG router runs as a background process of its
  own, one per user and port, so a SAP GUI logon through it no longer drops
  when the chat or server that started it ends. Servers, the CLI daemon and
  `doctor` attach to it and read each connection from its logon on.
  `sap-ui-automation diag-router status|start|stop|run` shows who owns it,
  its readers, connections, decoding and idle policy, and stops it on
  purpose. `SAP_DIAG_IDLE` (minutes, default 30) is how long it waits with
  no connection and no reader before it exits; `SAP_DIAG_ROUTER=process`
  keeps the router inside the server. The router is started through a
  process that exits at once, so a client that ends its server's whole
  process tree (`taskkill /T`) does not end it.
- `sap_history` shows recent actions and their observed outcomes. Request
  `includeSdk` to see the corresponding TypeScript statement for each action.
- Workflows can return named string outputs. The library lists the outputs, the
  most recent execution outcome and the last successful verification for the saved revision.
- Workflow saves check SDK types and named inputs before replacing a library
  entry. The new workflow authoring skill shows how to turn a successful run
  into an editable, parameterized test.
- `doctor` and `setup` end with the route (the SAP window, your Chrome over
  CDP, the extension, SAP GUI scripting) at one of four stages: installed,
  waiting for sign-in, attached, or first screen read (a real read that names
  the transaction and title, with the time it took). Each stage gives one next
  step. Doctor's last line is `Ready.` once a route has read a screen. Setup
  shows the write mode each agent's MCP entry gives (`SAP_WRITE`), doctor the
  one of its shell. `doctor --extension` checks the route `setup --extension`
  set up. Both print one line per item, nothing wrapped, with the same
  `Route` and `Writes` blocks; a failed check's fix is said once.

### Changed

- On a Remote Desktop, Citrix or SSH session (session 0) and in a
  disconnected one, `auto` no longer starts the network reader's router
  unless `SAP_DIAG_PORT` is set (or `SAP_GUI_METHOD=diag`): its router
  would serve the SAP GUI of other sessions, and other users of the machine
  share its `127.0.0.1`. The server asks Windows which session it runs
  in, so this holds when an MCP client starts it without `SESSIONNAME`.
  `doctor` and `diag-router status` say so, and `diag-router start` warns.
  A port taken now tells you that a SAP Logon entry routed to it sends
  your SAP GUI traffic to that program.
- **`SAP_WRITE=on` is the default**: actions that may write run unless you set
  `off` (read-only). The test runner, `sap_replay` and MCP workflow runs follow
  it, so they write by default too. `sap_act`, `sap_replay` and
  `sap_workflow_run` are marked destructive by default, so clients that ask
  before each destructive call (Codex) ask before each of them.
- `SAP_WRITE=confirm` still starts, read as `off`: no write runs for someone
  who chose to be asked. The server's first answer, its log and each write
  refusal say how to allow writes (`on`) or drop the note (`off`).
- SDK code that passes `onConfirm` or `write: "confirm"` gets an error from
  `connect()` that says what to use instead.
- `doctor`'s "Scripting is allowed on the SAP system" passes when scripting
  sees a session on one system, as discovery does, and names the systems
  where it sees none. SAP GUI's checks answer their name ("SAP GUI is
  running: no") and put what to do on a `→` line.
- `SAP_ALLOW_TCODES` and `SAP_BLOCK_TCODES` also check the transaction a Fiori
  `#Shell-startGUI?sap-ui2-tcode=...` address starts, read decoded and without
  a leading `*`, `/n` or `/o`. An allow list must name both `Shell-startGUI`
  and that transaction. While a list is set, such an address that does not
  decode is refused.
- MCP workflows on separate sessions can run concurrently. A host-enforced
  120-second deadline covers module loading, execution and teardown.
- Discover editable workflows with `sap_library`, save with `sap_workflow_save`
  and execute with `sap_workflow_run`. Existing clients can use the previous tool names.
- Installation and connection troubleshooting have a dedicated setup skill.
- Answers to actions on the network reader (DIAG) repeat less: a table's
  columns and a window's menu, keys and toolbar that are the ones the agent
  was given last on the visit to a screen say `as listed before`
  (`columns as before` in a diff). `sap_look`, `"full": true` and
  `SAP_VIEW=full` stay whole, and the CLI's screen files are whole on every
  surface, the `NUMBERS` line included. The `NUMBERS` line's examples come
  once per session. On the six offline DIAG tasks of
  `test/dev/diag-tokens.ts` that finish on main too, the answers are 4%
  shorter.
- The CLI's `act` prints a list line too long for it (a Web GUI list's
  explanation of its row numbers) in short, with the cell id of row N and
  the columns of rows without braces; the screen file has it whole.
- On every surface, a diff is weighed against the whole view before its
  hints, and is used only when it is also shorter than the view it would
  replace: a hint no longer turns a shorter diff into a whole view.
- The product is now called SAP UI MCP, and the repository is
  DidroAI/sap-ui-mcp. The npm package, the commands, the skills and the MCP
  server id keep the name `sap-ui-automation`, so existing setups keep working.
- Docs, CLI help and agent skills use `sap-ui-automation` for shell commands.
- Chrome extension 0.4.4: named SAP UI MCP, with the new icon.
- `export` fails when its file is there, such as a workflow saved with
  `sap_workflow_save` or an edited export: pass `--force` (CLI) or
  `"replace": true` (`sap_record`) to write over it.
- `sap_workflow_run` refuses a `sap-results` folder that is a link, so a
  shared recordings folder cannot send its traces and screenshots elsewhere.
- A recording whose step names another control as its target than the one
  its action acts on is refused when it is read: correct `target.id` or
  remove `target`.

### Removed

- **Confirm mode.** `SAP_WRITE` has two values, `on` and `off`. The server no
  longer asks before a write (MCP elicitation), and the SDK's `onConfirm` and
  `ConfirmRequest` are gone. Your SAP authorisations and the system you point
  the agent at are the boundary; the client's own tool approval is the only
  question before a write.
- Chrome extension 0.4.5: the side panel drops what confirm mode showed (a
  save waiting for your yes, a save you declined, "Saves ask you first").
  Its steps are ones that ran or were refused; a step an older server sends
  in another state is not shown.

### Fixed

- Linear-time string parsing in the compact view, decimal-notation parser,
  row reader and SAP GUI table cell parser (clears all 23 CodeQL
  `js/polynomial-redos` alerts).
- Web GUI `wake()` no longer raises `"SAP was still working on the step
  before this one"` when the initial lock check itself takes over 1 s on a
  slow host without SAP ever reporting locked.
- Guard: double-clicking a control that triggers `F2` is rated as key 2 on
  SAP GUI, Web GUI and DIAG; Fiori `open` decodes escaped intents before
  checking write risk.
- `SAP_CHROME_CDP` with a host name (`http://host.docker.internal:9333`):
  Chrome refuses a Host header that is not an IP address or `localhost`, so
  the server looks the name up and asks Chrome at the address. When nothing
  answers at an address other than `127.0.0.1`, the error says that Chrome
  listens on its own `127.0.0.1` only, and what to use from a container.
- In extension mode, the side panel learns the agent's name when the client
  connects: the server log's confirm note no longer replaced that handler.
- Network reader (DIAG): a table cell named by its columns' field names
  (`{"id":"ACGL_ITEM","row":0,"col":"HKONT"}`, or
  `{"id":"ACGL_ITEM-HKONT","row":0,"col":"G/L acct"}`) reaches that cell, the
  named structure's own column first. It stopped FB50 batches at the first
  item.
- `sap.grid()` reads the rows of a DIAG table control and of a Fiori table.
  It read none, and on DIAG took "Item VBAP-POSNR" for a column title. A
  Fiori table gives its rows for a range: `cell()` and `state({ from, to })`
  read them, also for a labelled table or one without a row count. A cell
  text that holds "; " stays whole.
- The DIAG view names the cells of a column without a title (an icon) by its
  tooltip, as its head does. They were named "(VBAP-MATNR)", which neither
  `sap.grid()` nor a recording read. A title that only a column left out of
  the head shares no longer makes the cells "Title(NAME)".
- `expect(grid).toHaveRowCount(n)` fails, saying the count is unknown, on a
  table that gives no row count and no rows read alone (a Fiori table whose
  binding gives no length): it passed for 0.
- A link in a shared recordings or trace folder no longer leads reads and
  writes out of it. `show-trace` refuses to write its page through a link,
  and a trace page inlines only regular image files inside the trace's
  folder. Recordings, trace screenshots, reporter pages and exports never
  write through a link, and `sap_replay` reads a recording only from a
  regular file.
- The agent CLI writes `.sap-gui/.gitignore` (`*`) before its first answer
  file, so git leaves the saved screens out. A folder set with
  `SAP_CLI_DIR` gets none.
- Exports quote recording text. A note, name, id or value with a lone CR,
  U+2028 or a quote, or a capture pattern that opens a comment, no longer
  becomes a statement of the `.sap.ts`, `.spec.ts` or `.vbs` file. A pattern
  that cannot be a `/.../` literal is written `new RegExp("...")`.
- Workflow code checks read the code with TypeScript's parser, at the save and
  again before each run: a CR in a comment, a division after `n++` or a
  computed key no longer hides code from them. A lone CR, U+2028 or U+2029 is
  refused. A workflow's worker gets only the guard's settings as its
  environment, not the server's (`SAP_PASSWORD`, `SAP_VAR_*`, tokens).
  The copy that runs changes the code only where that parse found the SDK
  imports and the first `const vars = {...}`: a regex or a comment that names
  the SDK or holds a `vars` block stays as it was, and so does a helper's own
  `vars` further on. A string as a name
  (`const { "recorder": r } = sap`) is checked against every forbidden name.
- The save-time type check reads the text that is saved, and only the SDK,
  its declarations and TypeScript's library: an import of another file is not
  found, and no error quotes it.

## 0.5.1

### Fixed

- A tool call that names an unavailable SAP session now asks the agent to
  select an open session before continuing.
- Setup preserves customized, unmarked skills when installing or migrating
  the bundled SAP skills.
- First-run instructions explain client approval behavior and how to
  preserve unsaved work when opening a transaction.
- The Linux Node 24 CI check runs the browser tests against Chromium.
- Extension 0.4.3: on first run, the first system's password field stayed
  off when the helper was installed after the extension (the usual order:
  extension from the store, then `setup --extension`). An open form now
  follows the helper, and the field opens up within seconds.

### Changed

- The extension (0.4.2) links to its guide on docs.didro.ai from Chrome's
  menu (right-click the icon, then its name), instead of the repository.

### Documentation

- The Chrome extension is public in the Chrome Web Store; the docs no
  longer call it unlisted.

## 0.5.0 (2026-11-26)

### Fixed

- Network reader (SAP GUI without scripting), from the failing and the
  expensive runs of the last round (Claude Haiku, ECC and S/4HANA):
  - `set` on a dropdown chooses its entry, as on the other surfaces (FB50's
    D/C was refused as "does not take text").
  - After a cell right of a table's edge was reached with Tab, the table's
    fixed columns (FB50's G/L account, D/C, amount) stay in reach; only the
    columns that moved wait for SAP's next screen.
  - BP's locator "Start" (`BUS_LOCA_SRCH01-GO`) is a search, by the rule the
    scripting and Web GUI surfaces already apply to a button named as the
    start of a search; with `SAP_WRITE=off` it was refused as a write.
  - A dropdown key SAP sends without the list's leading zeros (BP's "1" for
    01) is the same entry: it was chosen again, then reported as not taken.
  - A subscreen that scrolls on its own (XD01's address tab): an action on
    an element scrolled out of view is refused with the scroll that brings
    it up (the click landed elsewhere), and `scroll` with id `screen` turns
    the wheel over that subscreen.
  - A classic list's page says the line it starts at (ME2L: 0, 25, 50): every
    page looked like the first, so scrolls answered "did not move" and a look
    with rows never got past the first page.
  - A scroll to rows after the page on show works when the last page starts
    on it (MM01's Select View(s): 17 of 28 on show answered "already there").
  - A grid read by range says which rows it shows ("(rows 49 to 70 of 71)"),
    not "49 more rows (22 sent so far)".
  - A key SAP shows with its text ("1000 EXAMPLE SUPPLIES" for "1000") is not
    reported as a value SAP did not take.
  - A `set` after a dropdown choice on the same row typed into the dropdown
    (the click only closed it, and the caret check passed on the dropdown's
    caret): FB50's amounts never reached SAP. The caret must now be inside
    the field, and a second click waits out the double-click time (two quick
    clicks on a table cell chose it, and SAP dumped).
  - A dropdown's entry is chosen by its place in SAP GUI's cached list, with
    no Enter (typing the text missed when entries share first letters, and
    the Enter could reach SAP); an empty key chooses the blank entry, as on
    the other surfaces.
  - ME21N's requisition and its item are reached with Tab: from the first
    column (a click drifts right across the table), the Tabs 80 ms apart
    (SAP GUI dropped a burst); a cell left of the one typed last goes back
    with Shift+Tab.
  - SAP GUI's request is read for the table cells it sends: a value that did
    not reach its cell is said so, with the cell it went into instead.
  - A dropdown choice whose Enter went to SAP is said so.
  - What an update keeps of a container that scrolled on its own moves with
    it (XD01's labels stayed at their old rows).
  - `scroll` with id `screen` works when a field lies under the window's
    edge, whatever SAP's scroll item said (VA05).
  - Each action's line says the success message of the screen it ended on:
    in a batch FB50's "Document ... was posted" (the answer to Enter at its
    tax warning) was lost under the next action's "Enter valid date".
  - A `set` into a read-only field names the open field beside or above it
    (MIGO takes the storage location typed into GOITEM-LGOBE, and on S/4 the
    material into GODYNPRO-MAKTX).
  - Buttons on a screen that only displays (its title says so, its keys
    were read, none is an offered Save) move to other views, as on the
    scripting surface: BP's "Company Code" in "Display Organization" was
    refused with writes off.
  - The session window, and a popup's area, are found by the dynpro's own
    title when a value help's caption replaced it (S/4 ME2N: every action
    failed with "No SAP GUI window titled ...").
  - The field SAP put the cursor on is typed into without a click when
    nothing was input since SAP's screen, also where the view lays it out
    of view (XD01's country after "Fill out all required entry fields":
    SAP GUI scrolls to the cursor, SAP's own count does not say so).
  - A field scrolled out of view in a subscreen that scrolls on its own is
    reached with Tab from the field on show before it, when only input
    fields lie between (XD01's country).
- A batch goes on after a `scroll` that leaves the status bar's error as it
  was, as after `set`, `check` and `focus` (shared batch rule).
- A key written as the views print it, with its button's text first
  ("Next page (Shift+F11)"), is that key, on every surface.

### Changed

- **`SAP_WRITE=confirm` is the default**, instead of `off`. Each action
  that may write waits for your yes, asked in the client (MCP elicitation)
  or, in a script, by `onConfirm`. A client that cannot ask (Claude
  Desktop, Cursor, `claude -p`, `codex exec`), the agent CLI (`sap-gui`),
  and a test or script without `onConfirm` still get every write refused;
  the refusal and the server's log say how to get writes.
- To keep the old behaviour, set `SAP_WRITE=off`: read-only, every write
  refused, no question and no note. `on` is unchanged.
- In Codex's Full Access mode (approvals set to never), Codex accepts the
  question without showing it, so `confirm` protects nothing there: use
  `off`.
- `sap_act`, `sap_replay` and `sap_code_test` are marked destructive only
  with `SAP_WRITE=on` or `SAP_ALLOW_LOGOFF=on`. Under `confirm` the server
  asks before each write itself, so clients such as Codex do not also ask
  before every navigation.

- Network reader: a shorter compact view. A grid names each column by one
  title and its empty columns by id only; a table control names its open
  columns right of the edge by title only; the keys every screen has, and on
  SAP Easy Access all keys, are left out; a selection screen's texts show as
  text; an icon with a quick info shows the text. 17% fewer characters over
  the screens of two captured runs (46% on Easy Access). The full view and a
  look by id keep everything.

## 0.4.1 (2026-11-26)

### Changed

- The extension (0.4.1) shows `npx -y sap-ui-automation setup --extension`
  as its one setup command, in the first-run steps and wherever it says
  how to install the helper.
- `setup` prints a short summary instead of a line per agent: the agents
  grouped by what they got (server and skills, server only, skills only,
  not set up, skipped), counts instead of paths, short names. What needs
  doing by hand comes in one "Needs your attention" block, one item per
  issue with the agents under it, and the next steps are numbered. The old
  per-agent lines, with their paths, are behind the new `--verbose`.
- The picker lists the agents found first and the others under "Not
  found", and leaves one line ("19 agents selected") once answered.
- Colour on a terminal (a green ✓, a yellow !, dim secondary text), none
  when `NO_COLOR` is set or the output is not a terminal.
- `setup --extension` switches an existing `sap-ui-automation` entry to the
  extension: in a JSON file or Codex's `config.toml` it adds
  `SAP_BROWSER=extension` to the entry's env and changes nothing else. For
  Claude Code it gives the command that re-adds the entry with it.

## 0.4.0 (2026-11-26)

### Changed

- `setup` works like `npx skills add`, with the MCP server too: it lists the
  coding agents it finds, asks in a terminal which to set up (the ones found
  are ticked), and gives each one the server and the skills. It knows 25
  agents: besides Claude Code, Codex, Claude Desktop, Cursor, Windsurf and
  VS Code, now GitHub Copilot CLI, Gemini CLI, Antigravity, OpenCode, Cline,
  Kiro, Zed, Goose, Amp, Junie, Warp, Qwen Code and Factory Droid (server
  and skills), and Roo Code, Crush, Augment, Continue, Kilo Code and Trae
  (skills only). See the table in [CLI commands](docs/reference/cli.md#the-agents).
- New options: `--agent <ids>` / `-a` (`'*'`: every agent found), `--yes` /
  `-y` (no question), `--no-mcp` (the skills only). Names given as before
  (`setup codex cursor`) still work.
- The skills get one copy in `~/.agents/skills` and a link to it in each
  other agent's folder (a copy where no link can be made). A rerun updates
  the copy in place.
- Config files keep their comments and layout where setup adds the server.
- For agents setup does not know, `npx skills add DidroAI/sap-ui-mcp`
  installs the skills.

## 0.3.1 (2026-11-26)

### Changed

- `setup --extension` installs the extension's helper too: one command sets
  up the agent apps, the skills and the helper. Its closing lines say what
  to do in Chrome, with the store's link.

### Documentation

- The Chrome extension is in the Chrome Web Store (unlisted):
  https://chromewebstore.google.com/detail/ui-automation-for-sap/geglpbkaklfpmnbidfcpflegmdkjodkn.
  The guides and the server's messages install it from there, with
  `extension helper`; loading it unpacked stays for developers.

## 0.3.0 (2026-11-26)

### Fixed

- SAP GUI for Windows: `set` into a field SAP keeps closed says why (after
  an error or a warning SAP opens only the fields its message names)
  instead of "The method got an invalid argument".
- SAP GUI for Windows: a click on an ALV grid's or a table control's row
  selects the row; it was refused as "not a button", and under
  `SAP_WRITE=off` as a possible write.
- SAP GUI for Windows: a field's id with another type in front
  (`ctxtRF05L-BELNR` for `txtRF05L-BELNR`), a selection criterion's name
  (`MS_MATNR`) and a table column written as the legend shows it
  (`txtKONP-KBETR`) find their control.
- SAP GUI for Windows: a table column's id with a `row` (`set` on
  `txtRV45A-KWMENG` with row 1) is that row's cell; a dropdown in a table
  cell takes `row` and `col`; `press` on a tab selects it; an ALV grid takes
  `"how":"cell"`; `WERKS-LOW` finds `MS_WERKS-LOW` when only one field ends
  so; the rows of a list without a scrollbar are read instead of refused.
- An Enter right after an okcode that only expects "any screen" or "a
  popup" is skipped like a bare one; it ran on the empty initial screen
  ("Enter valid date").
- `sap_act` with `actions` and a top-level `expect`, `"do":"look"` or `app`
  runs the actions (the `expect` goes to the last one) instead of refusing
  "one action or actions, not both"; an empty `sap_act` answers with the
  screen.
- After a table's columns were said once ("as listed before"), the next
  change on that screen came back as the whole view: the diff printed the
  old column legend as removed. It is now the changed lines only (VA02: 5.4k
  characters to 170), on every surface.
- The number notation is read from grouped quantities with three decimals
  (`9.983,000`) and from tree nodes too (MMBE's stock overview said
  `NUMBERS unknown`).
- Network reader (SAP GUI without scripting), from the first end-to-end runs
  with writes (ECC, Claude Haiku):
  - `check` sets a box to the state asked for; a box already there is not
    clicked (it was toggled whatever the value said).
  - The Enter of a message popup (an error or information with only text,
    labelled "Confirm") acknowledges it, as on the other surfaces; with
    `SAP_WRITE=off` it was refused as a write.
  - A table cell can be named the way `sap_act` describes it, the table's id
    with `row` and `col`, or a column's field name with `row`.
  - A table's head names the columns open for input even while they are
    empty.
  - A screen SAP sends again with only what changed (FB50 after a warning)
    keeps the fields' texts, the values typed included, and its tabs; they
    showed as empty read-only fields.
  - `btn[N]`, a toolbar button's text with its key ("Display Document
    (F2)") and a tab's caption are ids, as on the other surfaces.
  - Dropdowns: the entries are read from SAP GUI's own cache on the PC, so
    `combo` lists them, takes a key or a text, refuses one that is not there,
    and chooses in one input (the list closed before when another window was
    brought forward); a choice shows as typed until the next Enter.
  - `set` in a cell of an editable ALV grid (ME51N's items).
  - A table cell right of what SAP GUI shows is reached with Tab from the
    nearest cell on show (SAP GUI scrolls the table sideways); the reader
    follows a table scrolled sideways (its fixed columns stay). Other actions
    on such a cell are refused: a click there typed into another cell.
  - Table rows were placed one row too high in tables with a title, and the
    click point of a row was at its upper edge: clicks into item tables
    missed. A row under the window's scroll bars is refused, with the scroll
    that brings it up.
  - A step whose answer goes through more than one screen keeps the status
    messages of the screens before the last: FB50's "Document ... was
    posted" was replaced by the next screen's error, and the agent posted
    again.
  - A screen taller than SAP GUI's window scrolls (`scroll` with id
    `screen`, the mouse wheel); clicks follow the scroll SAP reports, and a
    field under the window's edge is refused with that scroll instead of
    being clicked where another field is.
  - A popup SAP sends again as an update (after SAP GUI's type-ahead call)
    keeps its fields; it came back empty.
  - `set` clicks again when a dropdown chosen just before swallowed the click,
    and types nothing when the cursor still did not come; a second cell
    further right in a row reached with Tab goes on with Tab.
  - When SAP GUI shows a popup the traffic did not describe, the refusal
    says so and how to close it.

### Changed

- SAP GUI for Windows: the compact view leaves out SAP GUI's window line,
  the status bar's panes, its own toolbar buttons (new window, shortcut,
  settings, More, Enter), labels repeated on their fields and a selection
  screen's text fields. The full view keeps them.
- SAP GUI for Windows: typing into fields and moving the cursor no longer
  read the screen again, and the guard judges an action on the read of the
  moment before; a table control's cells are read without their tooltip
  and label. Batches that fill a form are several times faster.

## 0.2.1 (2026-11-25)

### Fixed

- `--version`, the MCP server's `serverInfo` and new recordings said
  0.1.0 in the 0.2.0 release.

### Documentation

- A "Choose your setup" page sends each reader to the right guide in four
  questions, with a table of which surface runs on which system.
- The Chrome guide starts with the three browser modes (`launch`, the
  default; `attach`; `extension`). It described `attach` as the default.
  One section says how to install the extension, which is in review in
  the Chrome Web Store.
- The README is shorter: what it is, where it runs, a quick start per way
  of working, status and limits.
- Added: the `browser` and `extension` commands, `export --to sap-ts`, the
  variables `SAP_CHROME_PATH`, `SAP_START_URL`, `SAP_CHROME_PROFILE`,
  `SAP_CHROME_ARGS`, `SAP_EXTENSION_WAIT` and `SAP_EXTENSION_START_CHROME`,
  FAQ entries for the launch and extension modes, and the install step the
  SDK needs in a project.
- Security pages cover the extension's local port and its passwords.
- A "Setup problem" issue template that asks for the output of `doctor`.

## 0.2.0 (2026-11-25)

### Fixed

- Log on from the extension's side panel failed with "The logon page looks
  different from SAP's": the panel keeps the window's focus, so the logon page
  never had it and the extension refused to type. The logon tab now gets focus
  for typing.
- Save (key 11) in Web GUI presses the Save button: Chrome could keep
  Ctrl+S for itself, and the key did nothing.
- SAP GUI for Windows: a selection screen (VA05, MMBE, ME23N) no longer
  shows a 785-row list; only a classic list is a list.
- A session opened with `/o` knows the number notation its sibling of the
  same logon already showed, instead of `NUMBERS unknown`.
- SAP GUI for Windows: buttons of a toolbar control (ME23N's document
  overview) are pressed again; SAP GUI refused them. Menu buttons list
  their entries and choose one with `"value"`.
- Table rows whose only cells are unticked checkboxes read as empty rows.
- A grid read with `cols` says which names matched no column.

### Changed

- The helper (`extension helper`) accepts the Chrome Web Store's copy of
  the extension (`geglpbkaklfpmnbidfcpflegmdkjodkn`) as well as the
  unpacked one.
- SAP GUI for Windows is read both ways at once by default
  (`SAP_GUI_METHOD` unset, or `auto`): SAP GUI scripting, and the network
  reader for connections logged on through its router. `sap_sessions`
  lists the sessions of both, and the agent works in the one it needs.
  `SAP_GUI_METHOD=scripting` or `diag` keeps to one, for setups where
  nobody watches the agent. `doctor` reports the two apart and is ready
  when one works.
- The skills carry the product's name: `sap-gui-drive` is now
  `sap-ui-automation`, `sap-gui-cli` is now `sap-ui-automation-cli`. Their
  descriptions name the transaction codes, business objects and phrasings
  that should make an agent pick them. `setup` and `install --skills` remove
  the copies they wrote under the old names, so the agent does not see each
  skill twice.
- `setup` installs the skills too, as the Cloud ALM server's setup does:
  for Claude Code (`~/.claude/skills`), Codex (`~/.agents/skills`) and
  Cursor, marked so that the next setup updates them; `--no-skills` leaves
  them out. `install --skills --global` puts Codex's in `~/.agents/skills`,
  where Codex reads a user's skills (was `~/.codex/skills`).
- Parallel sessions: `sap_sessions` tells the agent how to work in several
  sessions at once (one per task, `session` on every call). `sap_logon` has
  `newSession: true`: another session in a new window, on the same system
  or another, even when one is open. In Web GUI, `/o<tcode>` is followed
  into the new browser window, as in SAP GUI. A call that waits for its
  session's turn keeps to that session, even when another one becomes the
  active one meanwhile.
- `sap_logon` says whether the session is new or reused, its id, and
  whether SAP shows the logon's system, client and user. An extension too
  old for `newSession` is an error, not a reused tab that looks new.
- `sap_sessions` marks a Web GUI tab SAP shows no system for yet as not
  verified. At SAP's limit of sessions per logon, `/o` says so and points to
  another logon.
- The `sap-gui-drive` skill has a section on working in several sessions at
  once.
- The `sap-gui-drive` and `sap-gui-cli` skills are rewritten to follow the
  Agent Skills authoring guidance: a description that says what the skill
  does and when to use it, numbered steps, and current rules for sessions
  (`/o` in Web GUI too and sent on its own, "not verified", SAP's limit of
  sessions), numbers and Save.
- The SAP window opens on an empty tab the first time, instead of a local
  page; after that it opens the last SAP address, as before.
- `setup`, `doctor` and the error texts print commands as `npx -y
  sap-ui-automation ...`, which work without a global install.
- `setup` points out entries left under the server's old names
  (`sap-gui-mcp-server`, `sap-gui`), which give the agent the tools twice.
- The Chrome extension is now **UI Automation for SAP** (0.4.0) and opens
  as a side panel beside the page instead of a popup. The panel names the
  agent, says whether saves wait for your yes, lists each step the agent
  takes in SAP (transaction, field, value), turns amber while a save waits
  for your answer, and marks the system the agent works in. Systems are
  cards that open in place to add or edit; each step of the activity is one
  line that opens on a click. Settings gives the one command that connects
  an agent, and shows what the agent may do, as set in the agent. The Pause
  Sharing switch is gone:
  Cancel on Chrome's debugging bar still stops sharing, and the panel offers
  Share again.
- `setup --extension` adds the server with `SAP_BROWSER=extension`, for
  agents that should reach Chrome through the extension; an entry that is
  already there is named, with what to add to its env.
- With `SAP_BROWSER=extension`, the server sends the panel the agent's name,
  its write policy and each step (`panel` and `activity` notes on the relay;
  extension/PROTOCOL.md).

Preparing the first public release.

### Security

- A Fiori app sent as an okcode (`#SalesOrder-manage`,
  `/n#SalesOrder-manage`) now meets `SAP_ALLOW_TCODES` and
  `SAP_BLOCK_TCODES`, as `open` does.
- The active session stays where it is when its surface fails one
  discovery; before, the next call without a session named could run in
  another tab, on another system.
- Code tools refuse `\u` escapes outside strings, and `test.use` can no
  longer set `onConfirm`, `allowLogoff`, `allowSystems` or `env`.
- The extension relay answers a malformed request path with 400 instead
  of ending the server, and takes only small frames before pairing.
- The DIAG router no longer ends the server when SAP GUI resets its
  connection while the onward one is being dialled.
- `SAP_ALLOW_TCODES`, `SAP_BLOCK_TCODES` and `SAP_ALLOW_SYSTEMS` refuse
  entries that match nothing (`SE*`, `/nSE38`) when the server starts.
- A session reference such as `ABA` that fits several sessions is an
  error listing them, unless the active session is one of them.
- A confirmed write does not run when another call acted in the session
  while the user was asked; a queued `sap_act` keeps to its session when
  `sap_use` runs meanwhile; a new logon in the same SAP GUI session slot
  starts without what the server kept for the old one.

### For agents

- The server names itself (title, description, website) when a client
  connects.
- `destructiveHint` on `sap_act`, `sap_replay` and `sap_code_test` is
  false with `SAP_WRITE=off` and `SAP_ALLOW_LOGOFF` off, so clients that
  ask before every destructive call stop asking on each navigation.
- Arguments that do not fit a tool's schema are answered in plain words;
  `sap_record` accepts `do` for `op`; `sap_look` and `sap_act` are marked
  to load up front in Claude Code.
- A batch reports progress per action and stops when the client cancels.
- Batch-step fields (`expect`, `show`, `unseen`) on a single action are
  refused instead of ignored.
- `AGENTS.md`; the docs add the server under one name,
  `sap-ui-automation`, everywhere.

### Documentation

- A documentation site in `docs/` (VitePress): getting started, concepts,
  guides per surface, reference, security and data handling. It loads
  nothing from other sites. The same markdown ships in the npm package, so
  agents can read it offline.
- `CONTRIBUTING.md` describes the surface abstraction and how to add a
  surface; `SECURITY.md` has a threat model and a data-handling statement.
- `examples/`: MCP client configurations, prompts for common tasks, and a
  synthetic recorded test to replay and export.

### Install

- A Claude Desktop extension (`.mcpb`), built with `bun run build:mcpb` and
  attached to each release.
- Install docs with copy-paste snippets and install links for Cursor,
  VS Code, Windsurf and Codex.

### Fixes

- `sap-gui test` loads `sap.config.ts` and `*.sap.ts` as ES modules in a
  project whose `package.json` says `"type": "commonjs"` (what `npm init`
  writes). It used to fail with "Cannot use import statement outside a
  module".
- `init` creates a `.gitignore` in a git project that has none, so traces
  and results, which hold screens of business data, are not committed.
- zod 4.6.7 (GHSA-mrhx-c7xc-m3w5).
- With `SAP_WRITE=off`, changing or choosing a list layout (`&OL0`, `&OAD`,
  Settings > Layout) and further selection criteria or dynamic selections
  navigate instead of being refused. Saving or deleting a layout is still a
  write.
- A classic list's row range (`look` with `rows`) no longer reads a row twice
  or loses one at a page boundary.
- With `SAP_WRITE=off`, BP's Open BP and the locator's Start, and OK in
  Fiori's Adapt Filters dialog, navigate instead of being refused.
- Web GUI on S/4HANA reads dropdown cells of a table control (the Tax Code
  column in MIRO).

### Project

- CI runs on Linux, Windows and macOS with Node 22 and 24, checks what the
  npm package holds, runs the built command on plain Node, sets up a fresh
  project from the packed tarball (`init --yes`, `test --list`), and builds
  the docs site.
- CodeQL and Dependabot.
- Releases are published from a tag only, by a workflow, with npm
  provenance.
- Issue templates for bugs, features and new surfaces or transactions, each
  asking that business data be removed first.

## 0.1.0 (2026-11-24)

The first public version.

### Surfaces

- **SAP GUI for Windows**, through SAP GUI scripting, driven from Windows
  PowerShell (nothing else to install).
- **SAP GUI for HTML (Web GUI)** and **SAP Fiori** in Chrome. The server
  starts the installed Google Chrome itself, with a profile of its own (the
  SAP window), the first time the agent needs SAP: you log on there once,
  and nothing has to be set up in Chrome. The window stays open between
  agent sessions and is found again; `sap-ui-automation browser` opens it
  by hand; `doctor` says whether it runs. `SAP_CHROME_PATH` names the
  Chrome to start, `SAP_START_URL` the address a new window opens on.
- `SAP_BROWSER=attach` uses the browser you already work in instead
  (Chrome or Edge, once remote debugging is allowed at `chrome://inspect`).
  A DevTools endpoint named in `SAP_CHROME_CDP` wins over both.
- `SAP_BROWSER=extension` reaches your everyday Chrome through the **Agent
  Connector for SAP Systems** extension (`extension/`) instead: no remote
  debugging switch, only the tabs of the SAP systems registered in the
  extension are shared. The extension is a list of your systems (name, Web
  GUI or launchpad address, client, language, user) in SAP Fiori's Horizon
  look, with its own mark (no SAP artwork): *Add This SAP Page* fills one in
  from the current tab, *Log On* (or *Open*, *Show Tab*) opens it, and the
  More menu edits, forgets the password or removes it. With a saved password
  it logs on by itself, filling SAP's logon page like a password manager in
  a new private tab, from an isolated script world, on the system's own host
  only: the server and the agent never see the password. The agent gets
  `sap_systems` and `sap_logon`; `sap_logon` answers each outcome with what
  to ask the user (wrong password, locked user, new password needed, SAP's
  question about other logons, an identity provider, SAP's error page,
  paused, not registered, Chrome closed), never retries a refused password,
  and never ends the user's other logons (only `otherLogons: "keep"`, after
  the user said so). A tab that shows a password field is never shared with
  the server. On macOS and Windows the server starts Chrome when it is
  closed. `sap-ui-automation extension install` copies the extension and
  installs its helper (a native messaging host): the extension pairs in one
  click and keeps passwords only in the macOS Keychain, the Secret Service
  or Windows DPAPI; `extension uninstall` removes it all. The link to the
  server is a local WebSocket, paired with a code and encrypted (AES-GCM).
  See `extension/PROTOCOL.md`, `extension/PRIVACY.md` and the design and
  security review in `extension/REVIEW.md`.
- **SAP GUI without scripting (experimental)**: `SAP_GUI_METHOD=diag` reads
  the screen from SAP GUI's DIAG traffic through a local SAProuter, and acts
  with the keyboard and mouse (see below).
- Sessions are found by themselves; `sap_use` switches between them.

### Tools

- `sap_sessions`, `sap_use`, `sap_look`, `sap_act`, `sap_screenshot`,
  `sap_record`, `sap_replay`.
- One set of JSON actions on every surface: `set`, `press`, `key`,
  `select`, `check`, `combo`, `okcode`, `f4`, `focus`, `dblclick`, `tree`,
  `grid`, `toolbar`, `scroll` (and `click` on Fiori).

### The view

- A compact text view with one line per control, SAP's ids shortened to
  unique handles, labels paired with values, checkbox states, tree nodes,
  ALV grid cells, table controls, classic lists and popups.
- After an action that leaves the session on the same screen, only what
  changed (`SAP_VIEW=full` for the whole screen each time).
- Long lists: `scroll`, and `sap_look` with `id` and `rows` to read a range.
- An id that names several controls, or none, is refused with what the
  screen holds; the server never picks the nearest match.

### Safety

- Writes are off by default (`SAP_WRITE=off`); `confirm` asks the user
  for each one through MCP elicitation, and refuses it when the client
  cannot ask.
- Every action is classified as read, navigate or commit, failing closed.
- Allow and block lists for systems, transactions and browser origins.
- Never logs on, never types into password fields, never acts on a logon
  screen.

### Record and replay (prototype)

- `sap_replay` can resume at a failed step with a repair for that one step
  (`from`, `repair`, `"format":"json"`): a few actions or a capture, carried
  out under fixed rules (no added write, no leaving, no invented data, the
  recorded checks still judge), with a proposed change to the test in the
  result. The server calls no model.
- `sap_record` keeps a run as a test file; `sap_replay` and
  `sap-ui-automation replay` run it again with no model.
- `export` writes a SAP Cloud ALM manual test case, a SAP GUI script (VBS),
  a Playwright spec, or a Gherkin feature.

### SAP GUI without scripting (DIAG method, experimental)

- **Reading.** The decoder is our own (MIT), written from the traffic
  between SAP GUI and SAP as SAP GUI sends and receives it. On the ECC
  screens it was built on, the view held nearly all the texts and values that SAP GUI
  scripting reads of the same screens, including ALV cells, tree nodes,
  table-control columns and popup entries. Controls of an ended
  transaction no longer show on the next one.
- **The view, as on the other surfaces.** The status bar is the `sbar` line,
  so errors and warnings come first in an answer; greyed-out buttons, keys,
  menus and tree nodes are marked, and `sap_look` with `id "mbar"` lists
  every menu entry; empty read-only fields show as `NAME@col=""`; a value
  typed with `set` shows as typed until SAP gets it with the next Enter,
  and a field that then shows something else is reported.
- **Ids.** A field name, `{FCODE}` of a push button or tab, a toolbar
  button or key by its text, `FIELD[n]` (the table's own row number, as the
  view prints it; a row not on show is scrolled to, and nothing is done if
  it does not come) or `@row,col`. Scripting cell ids `FIELD[col,row]`
  count the row from the first row on show. Toolbar buttons and function
  keys carry no function code in the traffic, so `{CODE}` does not name
  them: the refusal lists the screen's keys.
- **Actions.** `okcode`, `key`, `set`, `press`, `click`, `dblclick`,
  `select`, `check`, `focus` (fields), `f4` (fields), `combo`, vertical
  `scroll`, `tree`, `grid`, `toolbar`, and `sap_look` with `id`, `rows` and
  `cols`. Refused, with what to do instead: `focus`, `f4`, `set` or
  `check` where their first click would press, tick or open something;
  scrolling or reading other rows while typed values have not reached SAP;
  sideways scrolling; a grid toolbar button named by part of its name;
  input to a window that cannot be told apart without doubt from another
  SAP GUI window. The guard judges the input sent: a click on a push button
  or a box with a function code is rated as pressing it, a click on an
  element the reader cannot classify as a write.
- **Waits.** An action ends when SAP has answered the request of its last
  input, read from the traffic, not after a timer; `timing` says where the
  time went. A lost or unreadable answer ends the wait with "session state
  unknown", and the next `sap_look` recovers.
- **Record and replay.** Tests name controls the way the actions do and
  record the method (a `diag` test is not replayed through scripting, nor
  exported to VBS). Information popups are passed with their Enter key; a
  recorded Enter on a popup that only informed is not sent when SAP does
  not show it; the answer to a question is never skipped (the step fails);
  a screen damaged in transit is never judged.
- **Robustness.** Lost or garbled bytes no longer blind the connection: the
  decoder finds its place again (in linear time), and the view says when a
  screen may miss parts or holds something it cannot read yet. Compressed
  blocks over 64 MB are refused. The relay outlives a failing reader or
  capture, closed connections are let go, router messages go to stderr,
  and `doctor` reports what was lost or not read, and SNC (not readable).
- **Not verified live yet:** the actions, waits, cell sizes, window
  matching and record/replay ran against synthetic traffic and captures
  only, not against SAP GUI.

### Command line

- `setup` adds the server to Claude Code, Codex and Claude Desktop;
  `doctor` checks what the server can reach and says what to change;
  `sessions` lists the SAP sessions found.

### Also in the repository

- `skills/sap-gui-drive`, a skill for agents working in SAP screens, also
  shipped in the npm package and as a Claude Code plugin.
