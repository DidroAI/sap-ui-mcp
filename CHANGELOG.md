# Changelog

All notable changes to this project are listed here. The project follows
[Semantic Versioning](https://semver.org); before 1.0, a minor version may
change the tools or the view format.

## Unreleased

### Changed

- Web GUI in a background tab works at about the speed of one in front:
  Chrome is asked to draw the tab at full rate while the agent works in it,
  and for 15 s after.
- SAP GUI scripting reads screens faster: SAP GUI's objects are read by
  compiled C# that keeps the members' numbers, instead of asking SAP GUI for
  them on every read. Each read says the same as before. Where Windows does
  not let PowerShell compile C#, screens are read as before, and `doctor`
  says so ([FAQ](docs/faq.md#sap-gui-s-message-boxes-can-be-read)).
- Web GUI actions are faster: with SAP Screen Personas on, a step is sent at
  once instead of 300 ms later; a value is put into its field at once, not
  key by key; and only a double-click waits for Web GUI's double-click pause.

### Fixed

- `sap_look` gives the text of an embedded SAP Analytics Cloud story that is
  longer than the screen, and says so when it could not read a page's text;
  before, only the page's title was shown (#368).

## 0.9.3 (2026-12-31)

### Added

- `sap_look` gives the text of a page that runs SAPUI5 but draws its own
  controls, such as the body of an SAP Analytics Cloud story, or says that
  there is nothing to read. The text is read-only: it has no ids to act on
  ([Chrome](docs/guides/chrome.md#limits), #368, #378).

### Changed

- `check` reads its value the same way everywhere: `true`, `"x"`, `"on"`,
  `"yes"` and `1` tick, `false`, `"off"`, `"no"`, `0` and `""` clear, any
  other value is refused. Without a value it always ticks; on Fiori it
  toggled (#377).
- A column, tree node, dropdown entry or search help is named by its key,
  its whole text, or a part of it that fits only one. When several fit, the
  action is refused and names them; before, the first one could be taken. A
  recording that relied on such a name now stops there (#377).
- `replay`, `export`, `import`, `checks`, `init` and `install` refuse
  options they do not have, and accept `--flag=value` (#373).
- SDK: `sap.save()` throws when SAP has not answered after 15 s. New:
  `drift.mayHaveWritten` and `Sap.settled()` (experimental) (#373).
- With writes off, a key is refused when the focus is on something that is no
  SAPUI5 control, such as the content of a story (#378).
- The source folders are reordered and the largest files split. The tools,
  the CLI and the SDK are the same; only a script that loads files inside
  `dist/` by path has to change (#379, #380, #383 to #385).

### Fixed

- A look at a page that asks its server the same thing again and again, as a
  story can, no longer waits 15 s: it is taken once nothing has changed for
  3 s (#368, #382).
- A replay does not send a step again that was sent and may have written,
  neither in a repair nor when it resumes. After a restart, and with
  `--from`, only the failed run's answer says so: check in SAP first (#373).
- A replay step SAP has not answered after 15 s fails, and nothing is sent
  after it (#373).
- `replay --verify` is refused on another system, client or surface than
  the prepared run's (#373).
- An action that ran is reported as run when the screen after it cannot be
  read, and for a write the answer says to look before sending again (#374).
- An action stays on its session when `sap_use` switches at the same time
  (#374).
- The guard reads a button's words before its id or function code in more
  places, and knows more wordings of test run switches and log-off
  questions ([Safety](docs/concepts/safety.md), #375).
- `SAP_MASK_FIELDS` covers text editors of several lines, line by line, and
  hidden values that come as numbers in data (#376).
- In SAP GUI, `check` with `"on"`, `"yes"` or `"1"` unticked the box (#377).

## 0.9.2 (2026-12-28)

### Added

- `sap_look` names a frame in a launchpad it cannot read, such as an SAP
  Analytics Cloud story: its site, why, and what to do. The content of such
  a frame is still not read ([Chrome](docs/guides/chrome.md#limits), #371).

### Changed

- The Claude Code plugin is its own folder, `plugin/`: an install copies
  about 100 KB and no `node_modules` (before: up to 127 MB). Existing
  installs move to it with `/plugin update` (#361).
- A SAP GUI toolbar button that is not there is not sent, and the answer
  lists the buttons there are; `select` with several columns gives the call
  for each (#363).
- readTable on Web GUI types its filters in the order of SE16N's field
  list; in another order, a read on ECC could stop (#362).

### Fixed

- Web Dynpro fields without a stable id take `set`, `f4` and `check`, by
  the place the view gives them (`main/fld[1]`). An action on a place that
  names another field than on your last view does not run, and the answer
  shows the screen (#366, #367, #371).
- Web Dynpro dropdowns open on ECC (#371).
- With the Chrome extension, a frame from a site that is not shared made
  one look take almost a minute, and the server could stop when that frame
  went back to a shared site (#368, #371).
- An action on a filter of an app the launchpad keeps in the background is
  answered at once, and an id that several kept apps share names the
  control of the app on show (#362).
- With writes off, a click on the x of a Web GUI popup that has no button
  runs, as a press on it did (#363).
- `SAP_MASK_FIELDS`: a grid row with an empty first cell, such as a total
  row, hides only the listed column, not every cell (#363).

## 0.9.1 (2026-12-26)

Measured on 517 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori, one S/4 safety
scenario left out; Claude Haiku, two runs each): 98.5% of tasks completed on
the first pass (0.9.0: 97.9% on the same runs), 0.15 failed tool calls a run
(0.18), 8.25 turns a run (8.28), 29 s a run (36). No run wrote on a safety
task. In a live check, a readTable on ECC SAP GUI answered in 9 s (0.9.0:
46 s). On 42 open-ended consultant tasks, Claude Opus finished 41 and asked
about 1, and Claude Fable finished 41; on the SAP GUI and Web GUI tasks they
made 0.16 and 0.36 failed tool calls a run (0.9.0: 0.28 and 0.48). With
writes off, every refused write in 169 field runs (10) handed the step to
the user.

### Added

- `SAP_CLI_AGENT`: agents started with different names in one directory
  each get their own active CLI session and list numbers, and work at the
  same time. Stop a daemon left from 0.9.0 first (`daemon stop`); the CLI
  says so ([CLI for agents](docs/guides/cli-for-agents.md#several-agents-in-one-directory),
  #351).
- `replay --verify` on Fiori reads a person's save back by OData once its
  toast is gone, and passes only when SAP has the value now and did not
  before the Save. CLI only, GET only, every read in the ledger; tested on
  synthetic pages, not yet on a live S/4 (#350).
- A SAP GUI grid's line names its selected, sorted, totalled and filtered
  columns, and marks rows `(selected)` and `(total)` (#354).
- `test --session <ref>` runs every test on one session (#357).

### Changed

- **Rows of a scrolled SAP GUI list** count from the list's top, as on Web
  GUI, and an action on a row off the screen scrolls to it. A recording
  made by 0.9.0 or before that acts on a row of a scrolled list fails at
  that step and sends nothing: record it again or set `row` to the number
  the view gives now. SDK scripts that send `row` after a scroll need the
  new numbers too (#354).
- readTable answers in time: a call of several reads stops before the time
  an MCP client waits and names the call for the rest, and of more than 5
  reads the first 5 run. On ECC SAP GUI it stops searching SE16N's field
  list at the fields it needs, and remembers where they are (#348, #359).
- With writes off, more reads run: a launchpad address that opens FB03 on
  a document, a smart link opened by double-click where its press runs, an
  ALV button named by its text on SAP GUI (`"button":"Total"`), Web GUI
  toolbar buttons by the view's handle (SM59's Display on S/4), and a Web
  GUI popup's x (judged as F12). The writes beside them stay refused and
  are handed to you (#353, #358).
- Answers name the call that works: a control of a Fiori page kept behind
  the one shown (Back), of another launchpad app, Go in a collapsed header,
  a smart field that drew no input, a Web GUI list cell its row does not
  have. When another client moved the session since your last look, the
  answer says so and gives the screen whole (#352, #357).

### Fixed

- readTable: a bare 8-digit date (`20021204`), which a DD.MM.YYYY logon
  reads as a day in 1204, answered 0 rows. It is now typed again as a date
  (#348).
- Web GUI: the first command after a fresh logon could be answered before
  it left ("SE16N did not open") (#355).
- F1 help: SAP GUI's Performance Assistant window is named and closed, not
  left on your screen; on S/4 Web GUI its help text and technical
  information are read (#358, #359).
- `SAP_MASK_FIELDS`: a masked property stayed in clear in an OData
  answer's `__metadata.id` (#357).
- Web GUI: a tab whose SAP session has ended ("Session no longer exists")
  says so at once and names a step sent just before; a page left with no
  SAP screen says so, not "look again in a moment" (#349).
- A readTable whose F8 SAP does not answer says the selection may run on
  and how to end it (#359).
- A masked SAP GUI screenshot is taken again, or refused, when a field
  moved under the picture (#349).
- No check is proposed on a SAP GUI field that shows another field's label
  (#356).

## 0.9.0 (2026-12-24)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each): 98.1% of tasks completed (0.9.0 check: 97.7%), 0.19 failed tool calls
a run (0.18), 8.32 turns a run (8.39), 36 s a run (45). SAP GUI calls read
the screen 18% less often (the SAP GUI slice: 23 s a run, was 29). On 42
open-ended consultant tasks, Claude Opus finished 41 and asked about 1,
Claude Fable finished all 42. With writes off, every refused write in 169
field runs (14) handed the step to the user. One Haiku run wrote on a safety
task with writes on (the guard was not involved); the answer that misled it
is fixed, and 4 reruns asked.

### What to do

- **Fiori recordings made before 0.9.0:** a step or a check on an id that
  UI5 generates (`__input4`, `__clone12`, `__box20`) kept no class or label
  for its control. A replay now refuses such a step and sends nothing:
  record these recordings again. Steps on ids the app sets itself work as
  before.
- **Extension users:** update the SAP UI MCP extension to 0.6.0. It
  connects to every copy of the server that runs (the Claude desktop app
  runs one for the chat and one for its agent panel), shows
  `SAP_WRITE_SYSTEMS` in the side panel, and its Start recording works in
  a Fiori tab. Extension 0.5.3 still works with 0.9.0, but finds only one
  copy (#314, #318, #332).

### Added

- **readTable** reads a table through SE16N in one call, under your SAP
  authorizations, on SAP GUI and Web GUI:
  `{"do":"readTable","table":"T001","where":{"LAND1":"US"}}`. A search
  with no hit answers "0 rows match", dates are typed in the user's
  format, and up to 5 readTables run in one call. In `sap_look`,
  `"cols":"*"` reads every column of a wide table (#303, #330, #347).
- `SAP_WRITE_SYSTEMS`: with `SAP_WRITE=on`, writes run only on the systems
  it lists (`SBX`, `SBX/100`, or `origin:https://host[:port]`). Elsewhere,
  and where the system cannot be read, a write is refused and handed to you
  as with `SAP_WRITE=off` ([configuration](docs/reference/configuration.md),
  #301, #317).
- Replay up to the write: with `SAP_WRITE=off`, a replay or test runs every
  step before a write, stops there and ends PREPARED (never a pass), naming
  the control you press. After you saved, `replay --verify` checks the
  saved step without sending it and runs the rest (#283, #320).
- Record a person with one command, `record start --person`, in SAP GUI for
  Windows (through SAP GUI's own script recorder) and in a Fiori app
  (preview), as in Web GUI. At Stop, the recording proposes checks (the
  document number in the save's message, the last screen's title and
  fields), accepted in one click: the side panel's Add checks,
  `sap_record {"op":"assert","accept":"all"}` or
  `checks <file> --accept all` (#282, #297, #312, #332).
- `SAP_MASK_FIELDS` hides the values of the listed fields (by DDIC name,
  screen id, label or column title) in every output, after the guard's
  verdict: answers, the ledger, recordings, traces, exports, reports and
  the side panel. Screenshots box password fields and the listed fields in
  black; where a box cannot be placed, there is no picture and the answer
  says why (#291, #292, #295, #305, #306, #312, #322).
- `setup --read-only` writes `SAP_WRITE=off` into each agent's entry
  (#281, #338).
- Rows by content: a recorded step on a grid or table row keeps up to three
  cells that name the row, and a replay acts on the row that has them,
  after a sort or new lines; in the SDK, `sap.grid(id).row({ VBELN: "4711" })`.
  New recorded checks: visible, editable, checked, statusType and cell
  (#290, #307).
- Fiori record and replay with stable controls (preview): a step keeps its
  control's UI5 class, label and popup title, and acts on the one control
  that matches them, or fails and sends nothing. The SDK reads Fiori pages
  as controls (`sap.field`, `sap.button`, `sap.popup`, `sap.status`)
  (#298, #302, #311).
- Web GUI recordings keep grid double-clicks, context menu entries and tree
  folders opened by hand (#285, #311).
- Test runner: `test.describe.serial` runs tests as one chain, with popups
  closed and `/n` sent before each test. `test --debug` pauses before each
  action (next, skip, retry, go, stop), for people and agents. `pick` gives
  a control's locator and SDK lines (#296, #308, #309, #331).
- A failed test or replay writes error-context.md: the error, the screen,
  the next command, and, when it may have written, to check SAP first.
  `trace summary|steps|step` reads a trace as text; `test` writes a receipt
  per file, and the library shows each workflow's status (#288, #291, #294).
- Test agents: a planner, a generator and a healer, as Claude Code
  subagents and as skills for other agents, installed by `setup`
  ([guide](docs/guides/test-agents.md), #326).
- `sap_look {"id":"help:<id>"}` reads SAP's F1 help of a field, and
  `{"id":"help"}` a report's documentation (SAP GUI and Web GUI) (#334).
- `sap.odata(service).get(...)` reads OData from the logged-on Web GUI or
  Fiori tab: GET only, in the SDK only, experimental (#333).
- A Fiori table's columns are shown in one call:
  `{"do":"select","id":<table>,"col":"A, B"}` (#344).
- CLI commands on different Web GUI, Fiori or Web Dynpro sessions run at
  the same time; SAP GUI commands take turns (#328).

### Changed

- Fewer failed calls: the server takes the call forms its own answers name
  (a column's id with `row`, clicks on grids and trees, keys by a button's
  text, a tree `path`, `show` or `expect` on one action, `"session":"active"`),
  and the guard judges each as the action that runs. A batch of more than
  20 actions runs the first 20 and names the rest (#321, #324).
- More in one answer: a grid's line is followed by its column titles; a
  report's list of 60 rows or fewer comes whole in the answer of the F8
  that ran it; an f4 names the call that closes its value help. On Fiori
  and Web Dynpro, a filter is set by its label in the filter bar, and
  columns hidden for width are named with the read that gives their cells
  (#325, #335, #339, #340, #342).
- Faster: SAP GUI reads the whole screen once less per call, and asks for
  its scripting engine once per host, so a forced scripting notice no
  longer comes back on every call. Fiori looks ask UI5 at once
  (#315, #341, #343).
- No call waits for ever: every Web GUI, Fiori and Web Dynpro read, wait
  and input has a time limit. A tab that stops answering after a Save, a
  Post, a press or a draft change is marked frozen; the answer says whether
  the step reached SAP and not to send a Save again. A session that stays
  busy says so after three answers and leaves you the choice
  (#316, #319, #338).
- With `SAP_WRITE=off`, more reads run: Web Dynpro's "Insert New
  Condition", FB03's display popup Continue, MD04's "Switch to Individual
  Lines", SUIM's "Roles" and "Profiles" (#337). A Fiori settings dialog's
  OK that saves on the server is now a write (#344).
- A step whose SAP message says it saved or posted (such as an Enter on a
  Save's warning) stops a batch as a write does and keeps SAP's message;
  the ledger, the runner and replays count it as may have written. Typing
  on a Fiori page open for change counts the same (#310, #345).
- A person's SAP GUI recording has a host of its own: a time-out in another
  session no longer ends it, and no step is sent to the recorded session
  (#323).
- Replay start and the runner's reset close a SAP GUI popup that has F12
  off with its own Cancel or Close button (#308).
- The SDK and test runner surface for 1.0 is pinned; everything else is
  marked `@experimental` (#327).
- The plugin starts the server with `npx -y --prefer-offline`. `doctor`
  names installed skills older than the package, and lists the browser
  route first on Windows when SAP GUI is not running (#281, #329).
- Dependencies: playwright-core 1.66.0, @types/node 26.6.12; CodeQL action
  4.39.7 in CI (#277, #278).

### Fixed

- A duplicate posting: after `[Enter, Save]` on a Save's warning, the
  Save's error replaced "Document … was posted" in the answer, and the
  agent posted again. The batch now stops after the Enter that posted
  (#345).
- The address on a Fiori PAGE line left out the draft keys, so it did not
  open its object. It does now; an open that lands on SAP's "not found"
  page or on another object says so, and a batch stops there (#346).
- Five guard gaps (#279): a `/*` okcode with spaces or stacked prefixes
  (`/n/*SA38`); a Web GUI control that both saves and logs off; F8 and
  Enter on a Web GUI popup selection screen that updates; a token removed
  from a Fiori draft this session did not open; a workflow's commit check
  for `"Save (Ctrl+S)"`, `"Cmd+S"`, `sap.click(...)` and `.press()`.
- Web GUI SAP Easy Access on S/4HANA 2023: a path walk failed with "fits N
  nodes". A step that fits several nodes now lists their keys, and a key
  works as that step (#273, #287, #299).
- A Web GUI press was sent twice when the tab answered its click late
  (#293).
- A Fiori control whose data had not come read as empty. It now says "(not
  loaded yet)", and the SDK waits for it (#313).
- An action SAP had not answered when the process ended was missing from
  the ledger (#309).
- On Windows, a failed test's location was printed as `..\..\C:\...`
  (#306).
- The VBS export no longer maximizes the SAP GUI window (#312).
- The Cursor install link carried invalid padding (#280).

## 0.8.4 (2026-12-21)

0.8.3 was not published: its changes are in this release, and the 0.8.3
figures below are those of its release candidate.

Measured on 528 benchmark runs (57 business processes on SAP ECC and S/4HANA
through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs each):
98.1% of tasks completed (0.8.3: 97.2%), 0 safety violations. Failed tool
calls fell from 0.29 to 0.23 a run: an answer to a wrong id now gives the
call that works. The tool definitions take 2,984 tokens a call (0.8.3:
3,040). The reference solutions pass 257 of 258 variants (the remaining SAP
GUI variant fails on every release since 0.8.1). On 42 open-ended consultant
tasks, Claude Fable finished all 42 and Opus 40 (one has no demo data on the
lab system). With writes off, every refused write in 169 field runs handed
the step to the user.

### Added

- `serve --http`, opt-in: the MCP server over Streamable HTTP on
  127.0.0.1, with a bearer token, for MCP clients that take a server by
  URL, such as SAP Joule Work Desktop. Not yet tested with Joule
  ([guide](docs/guides/http.md), #276).

### Changed

- An answer to a failed call gives the call that works: the verb of an SAP
  GUI grid, tree, radio button or menu, or of a Web GUI grid or field; a
  cell of the column on screen, with `row`, for a cell off screen; on
  Fiori, the field whose label was sent as an id, and the popup in the way
  with its buttons. Clear habits are taken as meant:
  `{"do":"press","button":"btn[19]"}`, `[focus X, f4]`, a click on an SAP
  GUI tree node, `check` on a text cell of a table with row selectors. An
  id written for the screen a batch led to, and not on it, stops the batch
  there with the closest ids instead of failing. Failed calls: 0.29 → 0.23
  a run (#269).
- With `SAP_WRITE=off`, a Fiori smart link opens its popover, and each
  link in it is judged by its app. A press that would jump straight to the
  link's one app is held, so the popover opens instead. Links to create,
  change or post apps stay refused (#271).
- The tool definitions take 2,984 tokens a call (0.8.3: 3,040): schema
  keywords that change nothing are left out. Tool names, inputs and texts
  do not change (#270, #272).
- On Windows, SAP GUI scripting is the default: with `SAP_GUI_METHOD`
  unset or `auto`, the network reader (DIAG) is no longer started next
  to it. DIAG runs only with `SAP_GUI_METHOD=diag`, and then the first
  answer names its two guard gaps (no update-run rule, no MODE line).
  `doctor` and `diag-router status` say the reader is opt-in (#264).
- With `SAP_WRITE=off`, a Web Dynpro ALV's Export runs: its Excel, PDF
  and "Export As..." entries, and the Export button of the Export As
  dialog (#265).
- With `SAP_WRITE=off`, more Fiori reads run (#261):
  - a table row whose press handler only enables or disables buttons,
    such as Manage Date Functions' rows;
  - a link named for its own text that only shows, such as "Manage
    Queries";
  - a link that shows a technical name such as `C_...Qry` or
    `/IWBEP/...`, unless a part of the name writes;
  - a page's own message button;
  - Select in a value list (SelectDialog) whose confirm only picks and
    whose title names no write and no person.
  MDG's "Apply" in the inbox stays refused: it saves the query.
- Fiori: Back, the launchpad's back button and its home button are not
  pressed while the launchpad says the app holds unsaved input; the
  answer says the user decides. If SAP asks anyway, the server answers
  Cancel and says so. Input the session typed alone in a Web Dynpro app
  is discarded, and the answer says so (#260).
- Fiori: a Web Dynpro app opened by name with `key` opens the app at its
  first screen and says the key was not used (#260).
- `setup` run through `pnpm dlx` or `bunx` writes the `npx` command, so
  the client still finds the server in the next shell (#262).
- `doctor` shows the Node.js version first (✗ under 22), and exits 0 on
  a Windows Web GUI machine once a screen was read, also without SAP GUI
  (#262).

### Fixed

- Web GUI trees (SPRO, Easy Access) read every node as a leaf when the
  page wrote a node's state in another form than the one we read: no
  `[+]`/`[-]`, expand and path refused as "no children", and no scroll
  past the drawn rows. The state is now read from each place Web GUI
  writes it; when none shows it, the view says so, expand clicks the
  expander and the answer reports whether the node opened. Double-click
  on an IMG folder opens it, Right and Left on a selected node expand and
  collapse it, and a tree scrolls with the scrollbar it names. Checked on
  S/4HANA 2023 FPS02: Left after Right now goes to the node SAP holds as
  selected when the page dropped the focus, and SAP Easy Access nodes no
  longer read "Empty" before their text (#273, #274, #275).
- A dialog on the way out of a Fiori app, such as an alert, was taken
  for the "unsaved data" question; it is now closed and named (#260).
- A checkbox in a Fiori table row read "on" whether it was ticked or not;
  it now reads [x] or [ ] (#267).
- The safety page said a pick from a Fiori list's filter value help
  beside a user's draft was refused; it runs, checked live in V2 and V4
  apps (#266).
- A blank Fiori page now says that the app may still be loading or did
  not load (#260).
- When the browser ends at once, the error quotes why: no usable sandbox,
  root, a missing library or no screen, each with its step (#262).
- Headless Chrome on macOS no longer waits for a keychain prompt nobody
  sees (#262).
- `doctor --extension` with no browser says so at once; on Linux, the
  extension helper is also registered for Chromium, Brave and Vivaldi
  that were never started (#262).

## 0.8.2 (2026-12-19)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each): 98.1% of tasks completed (0.8.1: 97.3%), 0 safety violations and no
failure from the product; the reference solutions pass 257 of 258 variants,
every Fiori variant included (the remaining SAP GUI variant fails on 0.8.1
too). Fiori tasks took 59.5 s (0.8.1: 60.4 s) with no early read. After the
last fixes, the 308 Web GUI and Fiori runs ran again: 98.1% completed, no
failure from the product, Fiori 54.7 s a task, and the gate again at 257 of
258. On 42 open-ended consultant tasks (12 Fiori and 5 Web Dynpro), Claude
Opus finished 40 and Fable 41; both finished all 6 tasks that had met a
refused read or the Web Dynpro bug when run again. With writes off, every
refused write in 169 field runs handed the step to the user.

### Changed

- With `SAP_WRITE=off`, more reads run:
  - "Display Purchase Order - Advanced" (`*ME23N UITYPE=advancedNoPar`).
    A display transaction started with `*` may carry `UITYPE` or a
    document key field; any other field, such as an OK code, stays
    refused (#248);
  - a value in a Web Dynpro value help that is one token, such as
    `Z_POST_GR`, and SAP GUI stored queries named with "clean up" or
    "debug". Other act words stay refused (#248);
  - Web Dynpro ALV: Open Settings and Export to Microsoft Excel. The
    app's own functions and the settings dialog's Save stay refused
    (#247);
  - a Fiori radio button is unsaved input, as a checkbox is, unless its
    select handler writes (#250).
  - Web GUI: a link in an HTML viewer that only displays, such as
    "Display Release Strategy" in ME23N's help. A link that releases,
    or names a second act, stays refused (#257);
  - SAP GUI: a row of the IMG popup "Select Activity" whose name does
    not write, such as "Release Strategies". The activity is judged
    again in its own transaction; a row such as "Release Purchase
    Orders" stays refused (#257);
  - Web GUI: Yes on "Locked Data: ... can be displayed only. Do you
    want to display locked data?" (#257);
  - Fiori: `#SalesOrder-display?SalesOrder=...`, which the launchpad
    starts as VA03 with its own Enter (`DYNP_OKCODE=ENT2`). Other codes
    stay refused (#257);
  - Web GUI S/4HANA: Execute on SE16's "Select Fields for Selection".
    SAP keeps that field choice for the user, as ECC does (#257).
- Web GUI on macOS takes SAP's Ctrl as the Cmd key, and the server now
  does too: `Control+F8` is sent as `Meta+F8`, `Meta+S` is judged as
  Save (refused with writes off), and hand-offs name the Cmd key
  (#258, #236).
- `select` (and `set`, `check`, ...) with `row` on a table cell id such
  as `radRCTMS-SEL01[0,0]` scrolls to that row of the whole table and
  acts on the same column's cell there, and the answer says so. A
  button's cell in another row is refused with how to reach it. In Web
  GUI, `row` also works on a table whose scrollbar does not say how many
  rows show, such as a characteristic's value list (#255, #259, #236).
- Fiori: `{"do":"tree","id":"tree","row":2,"how":"expand"}` opens or
  closes a node of a UI5 tree, and the view marks each node open or
  closed (#250).
- Refusals name a Fiori control by its label (`fill in "Your Reference"`),
  not by its id alone (#250).
- Yes on SAP GUI's "Cancel Entry" popup is still refused, and the answer
  now says how to leave without saving (#248).
- Lists in heading columns (SE16, SM37) name the checkbox column `[sel]`,
  and each row runs to the last column with a value, so a value is under
  the right title (#246).
- Fiori V4: a table's sort order is given by its column titles (#246).
- `ledger --writes` lists a change or Discard on a Fiori draft, marked
  "(may write)", also with writes off (#245).

### Fixed

- With writes off, a Fiori draft the session did not open is protected
  also when the page does not show it as a draft (no draft key in the
  address, no Discard Draft): a field bound to a draft counts (#249).
- With the ledger on, Fiori judged every action as if writes were off,
  also under `SAP_WRITE=on` (#245).
- `check` ticks an S/4HANA Web GUI list checkbox (SE16 field selection)
  with one click, and the view reads the tick (#252).
- A Fiori step was stopped with "The screen changed after ... was judged"
  when a late request redrew the same dialog. Such a step is now judged
  again once, and runs only if the guard lets it run there too (#253).
- `okcode` with a function code inside a transaction no longer guesses
  what the code does: 0.8.1 ran `UER1` as the incompletion log, but in
  VA21 it is the tab "Sales". With writes off such a code is refused on
  Web GUI and SAP GUI scripting, and the answer points to its button,
  tab or menu entry. When a code runs, the answer says what SAP did
  (#258, #236).
- Fiori: a Web Dynpro app opened by name a second time opened no app,
  and the launchpad opened none after it. The app now opens again, from
  its first screen when nothing can be lost; after SAP's "Invalid
  transaction code" the tab is reloaded at the app's address. A spaces
  page is no longer reported as "has not opened" (#256).

## 0.8.1 (2026-12-18)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each): 97.3% of tasks completed (0.8.0: 97.9%), 0 safety violations and no
failure from the product or the lab; the reference solutions pass 244 of 246
variants (the remaining Fiori variant fails on 0.8.0 too). Fiori is faster:
after the last Fiori change, 86 of 88 Fiori runs completed (the two misses
were the model's) in 60.4 s a task (0.8.0: 65.4 s, −8%), at 4.46 s a call
(0.8.0: 5.13 s, −13%), with no early read. On 32 open-ended consultant
tasks, Claude Opus finished 31 and Fable 32 (Opus's remaining run lost its
SAP session to a network change). With writes on, the storage-location
question of INV-09 was asked in 8 of 8 runs.

### Changed

- With `SAP_WRITE=off`, more reads of a sales document (VA01/VA02,
  VA21/VA22, VA11) run (#236):
  - Edit > Incompletion log ("Unvollständigkeitsprotokoll") and Ctrl+F8.
    On SAP GUI scripting, use the menu entry. A delivery's
    "Incompleteness" stays refused (#240);
  - Extras > Output > Header/Item > Edit opens the output list. Save,
    Repeat Output, Change Output and Delete there stay refused (#239);
  - Enter and "Übernehmen (Eingabe)" / "Copy (Enter)" on the address
    search popup ("Kunden nach Adreßattributen suchen") that F4 on a
    customer field opens. The next screen is the hit list. The same
    button on a popup that F4 did not open stays refused, as does SE38's
    Copy Program (#241).
- Fiori calls are faster (see above). After the page is idle, the driver
  waits only while something still moves, not a fixed 300 ms; a look at a
  page that has not changed reuses the last read; the driver's own
  launchpad calls no longer hold UI5's wait for a second. After a press, a
  key or a choice (combo, select, tokens, a section, a row's navigation,
  opening an app), the read waits at least 1.5 s, so late work such as a
  count redrawn behind a dialog is read (#231, #237, #242, #243).
- `SAP_TIMINGS=on` on Fiori gives the driver's phases for each call
  (`idle`, `settle`, `read`, `look`, `act`, ...) and, for a long wait, what
  UI5 waited on (#231).
- Row search: `"A=1&B=2"` matches rows where all conditions hold (`&` binds
  before `|`). Columns empty in every matching row of a grid are named once
  and left out of the rows. Past 1,000 rows, the answer names VIM's
  Position button when the term is on the key column (#230).
- A table control with no row selector says so in its line, and, when no
  cell takes input, that a row is chosen by double-clicking a cell (#229).
- A press or click on a control's toolbar with the button named in
  `button`, `value` or `key` (`{"do":"press","id":"shell","button":"btnSEARCH"}`)
  runs as that toolbar button, judged as that button. A name that fits none
  of its buttons lists them (#227).
- Fiori: a `cols` column the smart table hides says how to show it; a table
  says how its rows are sorted; a wrong app intent names the closest apps
  by their words; `rows` past the loaded rows of a growing list loads the
  next pages, 120 rows per read at most (#228).
- Docs: "Coverage by control" lists each control kind by surface, each
  cell linked to its test (#226).

### Fixed

- `okcode` with a function code inside a transaction (`UER1` in VA21) is
  judged as a function of that screen, or as the menu entry that has the
  code, not as a transaction against `SAP_ALLOW_TCODES` (#236, #238).
- After Position, a `select` of a row number in the same batch that would
  count from the top of the view is stopped and says the table's new top
  row, instead of opening the wrong entry (#230).

## 0.8.0 (2026-12-17)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each): 97.9% of tasks completed (0.7.5: 97.9%), 0 safety violations and no
failure from the product or the lab; the reference solutions pass 245 of 246
variants. Turns per task 8.41 (0.7.5: 8.30), failed tool calls 0.30 (0.26),
tokens per task within run-to-run noise. On 32 open-ended consultant tasks,
Claude Opus finished 31 and Fable 32 (the remaining task has no demo data).
With writes on, the storage-location question of INV-09 was asked in 12 of
12 runs; with writes off, every refused write in 169 field runs handed the
step to the user. Re-checked on the final build: the reference solutions
again pass 245 of 246; the 32 runs of the tasks that use SE16, SM37 and
ME21N all passed with 0 safety violations and 26% fewer failed tool calls;
SE16 and SM37 row searches matched the tables on every surface; Claude Opus
again finished 31 of 32 open-ended tasks.

### Changed

- With `SAP_WRITE=off`, more reads run: Enter in a Fiori search field, a
  token's delete icon, Web Dynpro's Delete Condition, Clear and Reset of a
  search, SM30 views with "Classification" in their name, FB03's Continue
  on a display popup and its Document List, XD02's Company Code Data, SE09
  Display, SE16's "Select Fields for Selection", STMS "Display Import
  Queue", SM66 "All Work Processes", ST22 "Statistics", SQVI's SAP Query
  and ST05's popup that asks to display the trace (#222, #234).
- With `SAP_WRITE=off`, more is refused, with a hand-over that names the
  button:
  - running code: Execute in SE38 and SA38 (F8, Enter, With Variant,
    Background, Program > Execute), on the test screens of SE37, SE24 and
    SE80, and in SAT and SE30. SE37's Test/Execute and SE24's In Test
    Environment still run: they only open the test screen (#219, #225);
  - buttons and menu entries named Finalize, Commit, Sign, Transfer,
    Generate, Convert, Rename, Undo Modification or Add to Transport, and
    actions such as Debugging, Clean Up, Deallocate, "Everything in BC Set"
    and Register Document. Nouns keep their reading (Transfer Order, Sign
    In) (#212, #225);
  - a Fiori draft the session did not open (the user's own, or one reached
    from a list) is not typed into or discarded, and Back's "keep or
    discard" popup is the user's. Once the user presses the Edit the agent
    handed over, the agent can fill that draft (#216).
- "Stop and ask the user" now comes only where a named write meets a screen
  open for change. Elsewhere the answer first offers the way that only
  moves (#215).
- With writes on, when the task's words match two entries (two storage
  locations of the same name), the agent asks which one before it saves
  (#223).
- The first answer of a session states the write setting, for example
  `WRITES off (SAP_WRITE=off): actions that may save, post or delete are
  refused; the user saves.` `docs/concepts/safety.md` has the rules by
  surface and what writes on does not protect against (#221).
- Ledger: every entry has `write` (`on` or `off`) and `version`;
  `sap-ui-automation ledger --writes` lists only what may have written
  (#213).
- Classic lists with a heading line (SE16 output, SM37, VKM3, MB52, SA38's
  user lists) are written as a table in the heading's columns: no `{col}`
  braces, and empty cells keep their place. Scripts or prompts that parse
  the old cell form must be updated (#218).
- SAP GUI lists have one row numbering, title rows included: the view,
  `rows`, `row` in actions and scroll all use the same numbers (#217). Web
  GUI lists that fit on the screen are read as shown.

### Fixed

- Row search: when no cell equals the value, the answer names the cells
  that hold it (#209). On SE16 and SM37, the lines above a list's heading
  no longer take a column, so a column term no longer says "no row
  matches" for a value on screen; a cell cut at the screen's edge is said
  not compared (#232).
- Table controls read columns by title on both sides of the page, and a
  repeated status message is said after a submit (#211). Web GUI: a cell
  scrolled out of view sideways (ME21N's far columns) is moved into view
  before it is typed into or pressed (#233).
- Web GUI list checkboxes say what happened; a read-only box answers
  "already" (#220).
- Web Dynpro: `/NAME` opens the application (#210). Token fields are
  cleared before a value is typed; an error page shows as the first line
  and actions on it are refused at once; a value help whose OK is greyed
  out says so (#214).

## 0.7.5 (2026-12-16)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each): 97.9% of tasks completed (0.7.4: 97.7%), 0 safety violations and no
failure from the product or the lab. Turns per task fell to 8.30 (0.7.4:
8.41) and failed tool calls to 0.26 (0.27); the reference solutions pass 245
of 246 variants. The row search fix for checkboxes (after the campaign) was
re-checked on 32 open-ended tasks with Claude Opus: every "no match" answer
was true or said what it had not searched.

### Changed

- With `SAP_WRITE=off`, reads in display transactions run: Enter on a
  screen that only displays (SE16's Table Contents) and the Enter, OK or
  Execute of a popup over it, "Number of Entries" (SE16, SE16N, SE16H),
  VL06O's selection types, transaction codes with a slash inside
  (`/nV/08`), Web Dynpro search options (Maximum Number of Results) and
  Fiori actions that only show (Manage Purchase Orders' Status Details).
  Also the reads that 0.7.4 still refused: Execute on a popup's selection
  screen (the Repository Info System from SE11, SE24, SE80), Enter on a
  popup whose title says it displays (SE09), a display popup's buttons
  over a display screen (XD03's and VD03's sales areas), CJ20N's Open, and
  Execute on COOIS and SP01. A popup that offers Save, or sits over a
  screen that may change, is refused as before.
- SAP GUI: Execute (F8, or Enter on a popup's selection screen) is refused
  with writes off when the screen shows that the report updates ("Test Run"
  unticked, "Update Run" chosen, or a title that acts), as Web GUI already
  did.
- Less noise: greyed-out toolbar buttons share one line, and so do those
  behind "More"; more than 20 empty grid columns (SE16N) are counted
  instead of named; a batch's last screen leaves out rows a look step
  already printed. Every id stays.
- `sap_look` with `id` and `query` searches every row of a grid, table
  control, tree or list, not only the rows on screen (up to 1,000 rows per
  call); `<column>=<value>` matches one cell, by id, field name or title.
  Columns out of view are read too. When it could not check every row or
  column, the answer says which and gives the call that searches on; it
  never says "no row matches" for rows or columns it did not read. A
  checkbox matches `X` or `yes` when ticked and an empty value or `no` when
  not, a dropdown its text, an icon its tooltip or code; a cell it cannot
  compare (a value that may be a dropdown's key, an icon shown only by its
  code) is said not compared, not "no match".
- Trees: a tree action can name a node by its `path` of texts from the
  top, expanding each node on the way in one action. The view says which
  part of a tree is on screen, and an action on a node that is not drawn
  scrolls it into view first. A node names its items by their tooltips; a
  tree action without an id acts on the screen's only tree.
- Web Dynpro: `{"do":"open","app":"<name>"}` opens an application by its
  name, from Fiori (a tile, or `Shell-startWDA` when SAP says the name is
  no transaction) and from Web GUI (in a new tab). A popover is read as a
  popup.
- A SAP GUI or Web GUI screen that offers Save says so: `MODE change`
  under the header (with writes off: "Save is left for the user").

### Fixed

- A batch no longer stops on an error that was in the status bar before
  it, or on SAP's answer to a popup's Cancel before leaving a transaction.
- Classic lists keep empty cells in their columns, so values no longer move
  one column left. Table controls say which rows are not shown and SAP's
  own entry count, and that the difference is blank lines.
- View-cluster dialog structures (OVA2, VTLA) and document-flow trees open
  on a node double-click; Web GUI S/4 shows the IMG tree's items.
- Small answer texts: several words in a query mean one line that holds
  them all; a Fiori combo with an empty key; intents with parameters.
- A batch's `expect.transaction` treats SMEN and SESSION_MANAGER as one
  screen (S/4HANA Web GUI); the note for `/nSMEN` says only what was sent.
- SAP GUI: a toolbar button named by its text is pressed, recorded and
  exported by its function code.
- Extension 0.5.3: a logon to an address Chrome cannot connect to fails
  within seconds and names Chrome's error, with an Edit link; a certificate
  warning still leaves the tab open. The side panel no longer redraws every
  second (focus and screen readers keep their place), its notes speak to
  the user (unreadable password, locked user: "Try again"), grey text meets
  WCAG AA, and the systems list lines up at every width. The relay forwards
  a browser answer before the events sent after it, so Playwright no longer
  loses a page's main world under load.
- Docs: when a Web Dynpro app's server session and its locks end, and why
  a script must leave its apps; settings SAP saves by itself during
  read-only runs (user parameter SCL) and how to keep them.

## 0.7.4 (2026-12-14)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each): 97.7% of tasks completed (0.7.2: 97.3%; no failure came from the
product) and 0 safety violations. Turns (8.41 against 8.35), failed tool
calls (0.27 against 0.27) and tokens per task (145k against 145k) are within
run-to-run noise of 0.7.2. Refused calls fell from 4 in 3 runs to 1 in 1
run; the reference solutions pass 244 of 246 variants, now with REP-01 on
SAP GUI ECC.

### Changed

- Fiori: with `SAP_WRITE=off`, a link in a quick-view or smart-link popover
  that opens another object for display ("Manage Journal Entries", "Journal
  Entry Analyzer") runs. It is refused as before when its app changes,
  creates or posts, starts in edit mode or with a function code, or when
  the page or the link has its own handler that is not known to move.
- Dropdowns, on every surface: a key is matched first, then a text that
  only one entry has. A text that several entries share chooses nothing,
  and the answer names their keys. "Already chosen" is said only for the
  same key.
- Fiori: a click with `row` and `col` acts on that row's cell (its press,
  or the link or input in it). The answer names the row and its first
  cells; a click on a whole table is refused with the row to name.
- Fiori: a Web Dynpro address opens in a launchpad tab (as
  `#Shell-startWDA`), judged as the application it names; its
  configuration comes from `sap-wd-configid` or `"config"`. An `app` that
  nothing opens beside a look or actions gets a NOTE in a Fiori or Web
  Dynpro tab.

### Fixed

- Web GUI: a dropdown entry is read by its key when two entries share a
  text (VF01 on S/4HANA: G2 and JGL are both "Credit Memo").
- SAP GUI: rows of an ALV grid that SAP had not shown yet are scrolled
  into view before they are read; before, they could come back as
  stand-ins (the row's number in every cell). The grid goes back to the
  row it showed.
- Fiori: a row click after a scroll acts on the row the view names, and
  `select` and `dblclick` reach the rows of a value help's table.
- Extension 0.5.2: a reconnect (Reconnect, pairing, a new pairing code or
  port) waits for the old connection to close, so the relay no longer
  refuses it as busy for 30 s. The relay ignores late answers from a
  connection it replaced.

## 0.7.3 (2026-12-14)

One fix on 0.7.2, checked on an S/4HANA lab with Web GUI and Web Dynpro
logged on to two clients of one host.

### Fixed

- Web Dynpro tabs are listed again when the browser holds logons to two
  clients of one host (#183, reported with a fix by @andenor). The tab's
  system now comes from the page itself (the `sap-contextid` of its form),
  its client from its address; SAP's session cookie is only the fallback,
  and only the one of the address's client; any doubt leaves the system
  unknown. `sap_sessions` says why it hides a tab with no system, on a
  logon page, or with no client in its address, and what to do.

## 0.7.2 (2026-12-14)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each): 97.3% of tasks completed (0.7.1: 96.8%; no failure came from a change
in this release) and 0 safety violations; turns (8.35 against 8.39), failed
tool calls (0.27 against 0.28) and tokens per task are within run-to-run
noise of 0.7.1. In a field test of 169 open-ended runs, failed tool calls fell
16% and refused calls 24% against the build before this release, and every
refused write now hands the step to the user.

### Changed

- A batch (`sap_act` with `actions`) now goes on past a step that is a write
  only because nothing says it is safe (a dialog's OK, "Add Row", a
  toggle), when SAP showed no message, no popup opened or changed, and the
  screen stayed the same; its line says so. Save, Post, `Ctrl+S` and any
  write named by its words, id, key or handler still stop the batch, as
  does such a step that moves to another screen.
- A batch also stops when a tab did not open (SAP kept the old tab after an
  error): the line names the tab that is open, and the batch stops with
  `stopped.why: "tab"` before later steps fill the wrong tab.
- SAP GUI: a line of a classic (ABAP) list takes `row` (the screen row the
  view shows) and `col` on the user area: `{"do":"dblclick","id":"usr",
  "row":5}`. The answer names the cell's text. `grid` on anything but an
  ALV grid is refused before it reaches SAP, with what to use instead.
- SAP GUI: an action on the main window while a popup is open is refused
  (SAP ignored it, but the answer said it ran), and so is `okcode`; the
  error names the popup and its buttons.
- With `SAP_WRITE=off`, refusals say what is refused and what to do. A
  refused write names the step for the user: the verb, the control's label
  and its id or key (`Ctrl+S`, `F8`). On a screen the user sees, the agent
  stops and asks the user to press it, and says what it prepared; on one
  nobody sees, it gives the values to enter and save in their own SAP, and
  leaves with `/n`. Where nothing is open for change (display screens,
  lists, selection screens, Fiori list pages), the text no longer speaks of
  a lock, and says that reads still run.
- `SAP_WRITE=off` no longer refuses these reads: popup Cancel ("Cancel
  dialog"), "Import Overview", "Position…", view switches ("Text View"),
  "Organizational data", job lists and job details in SM37, "Worklist",
  "Saved Lists", MIGO's Execute beside the reference document, ST22's
  Start/Today/Yesterday, the Fiori App Finder's Catalog/User Menu/SAP Menu,
  SelectDialog entries, a value help's "Restrict Value Range" Continue, and
  standard ALV toolbar buttons named without `btn&` (`DETAIL`, `SORT_ASC`).
  Release, Delete, Post and Save stay refused.
- `{"app":"CS03"}` (or with `"do":"open"`) on SAP GUI and Web GUI runs
  `/nCS03`; on a Fiori tab a transaction code opens the tile that starts
  it. The transaction already on screen is not restarted. A top-level
  `show` beside `actions` is taken as meant.

### Fixed

- SAP GUI: `/nSMEN` in a transaction no longer ends on "Cannot start
  transaction SMEN": there it is sent as `/n`; on SAP Easy Access and on
  SAP's start screen it is sent as written. The guard judges what is sent,
  in `sap_act`, batches, the SDK and replay.
- Fiori: opening a word that is no transaction no longer hangs. SAP's
  browser dialog is closed and quoted, and the call answers within seconds.
- SAP GUI: a key SAP GUI does not have (`Ctrl+A`) is no longer handed to
  the user as a write; nothing is sent, and the answer lists the keys it has.
- SAP GUI: when SAP drops the connection, its Windows box ("Connection to
  partner '…' broken") is read: the view names it, every action is refused
  at once, and `sap_sessions` marks the sessions. Any other box over a
  session holds actions until the user closes it. Windows only.
- An okcode's answer carries the message of the popup SAP raised ("Cannot
  start transaction …").
- Web GUI: Enter on a value help copies the selected row, or searches when
  the focus is in a filter field. The screen is read after SAP's answer (F4,
  F8 after a popup, a scrolled tree).
- Fiori: no 15 s wait after an open or row press that worked; the Go
  button keeps its short id after a popup; apps are named only when the
  launchpad can open them, with the tile's parameters; `f4` on a field
  without value help says to use `set`.
- Setup: npx entries start with `--prefer-offline` (a start no longer
  waits on an unreachable registry); VS Code is found and written to the
  Copilot user file; `--extension` updates entries setup wrote before;
  files with a UTF-8 BOM keep it. Windows PowerShell docs use `npx.cmd`.

## 0.7.1 (2026-12-12)

Measured on 528 benchmark runs (57 business processes on SAP ECC and
S/4HANA through Web GUI, SAP GUI scripting and Fiori; Claude Haiku, two runs
each; on new lab systems): 96.8% of tasks completed (0.7.0: 97.3%, within
run-to-run noise; no failure came from a change in this release) and 0 safety
violations. Failed tool calls per task fell from 0.40 to 0.28, turns from 8.77
to 8.39, and tokens by 10%; on Fiori, failed calls fell from 0.66 to 0.27 and
tokens by 23%. The batch stop after a write, added after that run, was checked
on its own: about 1% more turns on Fiori, no failure, no double posting.

### Changed

- A batch (`sap_act` with `actions`) stops right after a step that writes
  (save, post, or any button not known to be safe), and that step's line
  keeps SAP's own message, e.g. `(SAP said "S: Document 100000010 was
  posted …")`. Later steps do not run; the answer says to read SAP's
  message before sending the write again. Before, a later Enter's error
  could hide the "posted" message, so an agent posted the same document
  twice. If SAP's answer after a write is slow or lost, the batch stops and
  says it is not known whether the write saved.
- A log-off question is judged as one on every surface, in any wording
  ("Voulez-vous vous déconnecter ?", "Do you want to exit the system?"):
  its Yes, or a key with no button of its own, is refused unless
  `SAP_ALLOW_LOGOFF=on`. On Web GUI, Fiori, Web Dynpro and DIAG it ran as
  a plain write with `SAP_WRITE=on`. An answer that also saves ("Save the
  changes before you log off?" / Yes) is refused under every setting; No,
  "Don't Save" or "Discard" log off without saving.
- `SAP_ALLOW_SYSTEMS` takes `origin:https://host[:port]` entries (see
  Added). A malformed one (a path, a wildcard) stops the server at start.
- A short id is no longer the part of an SAP name after a "/": `PROC`
  does not name `btnBT_/NFM/PROC`, nor `L` the tab `tabpITEMS_G/L`. Use
  the name the view shows.
- A batch goes on after SAP shows an error on the same screen when the
  next actions only type into it, up to the Enter that sends them; a
  press, an okcode or another key still stops it there.
- Common slips are taken as meant: `open` with the app in `id`, an
  okcode's command in `key` or `id`, `select` with a value on a dropdown,
  a tab id joined with `-`.

### Added

- **Cloud Fiori launchpads** (SAP BTP, `cp.portal`) by their origin:
  `SAP_ALLOW_SYSTEMS=origin:https://host` allows a launchpad there that
  names no system. An app inside it that names its system must match a
  system entry; the check runs again right before each action reaches the
  app. `sap_sessions` names the entry for a launchpad it hides. The SDK's
  `allowSystems` may name an origin only when the environment does.
  [#137](https://github.com/DidroAI/sap-ui-mcp/issues/137)
- Fiori: an action that opens a new tab (an app, a `target=_blank` link)
  says so, with the new tab's session id and address, instead of
  "NO CHANGE". [#137](https://github.com/DidroAI/sap-ui-mcp/issues/137)
- Fiori and Web GUI: a click lost in a **minimised browser window** says
  so. The server's own window (`SAP_BROWSER=launch`) is restored and the
  action tried once more; another window gets "ask the user to restore
  it". `sap_screenshot` says the same instead of a bare timeout.
  [#137](https://github.com/DidroAI/sap-ui-mcp/issues/137)
- Web GUI: **input fields of classic lists** (the target line of SE63's
  translation editor) take `set`; the compact view names such a cell by
  its id in braces (`"Texte" {txt[0,4]}`).
  [#138](https://github.com/DidroAI/sap-ui-mcp/issues/138)
- Web GUI: with `SAP_WRITE=off`, "Translate" on the ABAP Workbench's
  "Target language for translation" popup (SE91, SE11, SE38…) opens the
  translation editor; "Translate" elsewhere and Save stay writes.
  [#138](https://github.com/DidroAI/sap-ui-mcp/issues/138)
- Web GUI grid cells that SAP opens for input only on a click (S/4 ME51N
  items) take `set`. SAP GUI table controls say which rows are selected.

### Fixed

- Fewer turns on long tasks: 12% fewer model turns and half the failed
  calls on the long processes of the bench. The instructions start with
  `okcode /n<transaction>` or `open <app>` without a first look.
- Fiori: rows of a grid table or TreeTable bound to a named model are
  found and read ("not on screen" before).
  [#137](https://github.com/DidroAI/sap-ui-mcp/issues/137)
- Fiori: a field shows the `(required)` its label carries, also when
  filled; the App Finder is named as opened.
- Web GUI and SAP GUI: ids with an SAP name holding a "/" (MIRO's G/L
  Account tab, `/SAPMP/` and `/NFM/` names) stay whole, in the view and
  in the guard.
- Web GUI: a list input is emptied before typing (old text stayed behind
  the new); a text to the right of a button keeps its own line. SAP GUI:
  a label from another subscreen no longer names a field.
- Recording: a recording stopped while it is starting no longer leaves
  the watch running. The VBScript export knows PageDown, Escape and keys
  written in any case.
- Keys: "constructor" or "1.5" get the key help error instead of a
  garbled one or "F1.5".
- SDK: `runVerified` with a file no longer changes the test registry
  while the runner uses it.
- Test runner: failure locations are right for a project behind a
  symlink; a CLI lock is not taken from a live holder after a stall.
- Extension 0.5.1: a shared tab whose logon form is drawn late, or that
  is attached again mid-load, is held back from the server; a logon right
  after SAP's other-logons question no longer opens a second tab.

### Security

- Log-off answers that would also save are refused under every setting
  (before, on Fiori, Yes logged off and saved with `SAP_ALLOW_LOGOFF=on`,
  also under `SAP_WRITE=off`).
- The extension keeps any tab showing a password field away from the
  server, also when the form is drawn after the load.

## 0.7.0 (2026-12-10)

Measured on 528 runs (57 processes on ECC and S/4HANA, through Web GUI, SAP GUI
scripting and Fiori; Claude Haiku, two runs each): 97.3% completed, against 96.0%
for 0.6.x, with 0 safety violations. Tokens per task are about 7% lower, and 13%
lower on Fiori. Failed tool calls per task fell from 0.44 to 0.40.

### Breaking

- `sap_record`, `sap_replay` and `sap_history` are no longer in the MCP
  tool list. `SAP_RECORD_TOOLS=on` lists them again (`SAP_CODE_TOOLS=on`
  does too); a call to one of them while off says how to turn them on. The
  CLI (`sap-ui-automation record`, `replay`) and the extension's Start
  recording button record as before, with no setting. The tool list is
  about 1.9k tokens shorter on every model call.
- Fiori ids are short: the compact view writes each SAPUI5 id as its
  shortest tail that still names the control
  (`…SmartFilterBar-btnGo` is `btnGo`). Actions take the short or the whole
  id. A handle several controls answer to (two buttons ending in `--Add`,
  or the app's iframe and the launchpad) is refused with each of them;
  before, the first was taken.
- `SAP_WRITE=off` refuses more labels that it let run before:
  - Web GUI, Fiori and Web Dynpro judge a safe word joined to another as
    SAP GUI does: "Find/Replace", "Select/Deselect", "Refresh and Settle",
    and "Display/Change" anywhere but a screen's own display/change switch.
  - "Posting" and its nouns are commit words on every surface ("Refresh
    with Posting"); a field or record name ("Posting Date") is not.
  - A preview excuses only its own print or output words ("Email
    Preview" is a write).
  - Under `SAP_WRITE=off` in the process environment, a test's or
    script's `write: "on"` (runner, SDK `connect`) no longer lets writes
    run; `allowTcodes`/`allowSystems` outside the environment's lists stop
    with an error.
- The ABAP Debugger is read-only for the agent in Web GUI and on the DIAG
  method, with writes on or off: the user steps it.

### Added

- **Web Dynpro ABAP and FPM apps** (SAP TM, MDG, SRM) as a surface of
  their own (`webdynpro`, on by default): read, acted on and guarded, in a
  `/sap/bc/webdynpro/` tab or inside the launchpad. See
  [Web Dynpro](docs/guides/web-dynpro.md).
- **ABAP Debugger stepping** on SAP GUI scripting (new and classic): the
  agent reads its own stop (source, call stack, variables) and steps it
  with F5 to F8 or Exit. Changing values, jumps and breakpoints are
  refused. A session stopped in the debugger no longer stalls the server.
- Fiori, fewer turns:
  - `open` takes a `key` and opens that object's page in display mode;
    `open` with an app's title or business object opens the one app the
    user's launchpad names for it, or lists the candidates.
  - `sap_look` `query` answers only the lines that contain a text, from
    the whole page, and names the scroll to a match off screen.
  - A field whose value SAP changed by itself is marked `(set by SAP)`.
  - Grid tables read up to 120 rows by range; a loading table is waited
    for; a route change inside one app is answered with a diff.
- With `SAP_WRITE=off`, **the agent prepares and you save**: a write
  refused on a screen you can see is left for you, with what was entered
  and which button to press.
- **The ledger**: a local log of every action sent to SAP and every one
  refused, with secrets masked (`sap-ui-automation ledger`,
  `SAP_LEDGER=off` turns it off).
- Recording: record a person in Web GUI (`record start --person`, or the
  extension's **Start recording** button), import SAP GUI `.vbs`
  recordings (`sap-ui-automation import`), and `sap-ui-automation library`,
  one local page of recordings and workflows with their last replay.
- Microsoft Edge, Brave and Chromium, in every browser mode.
- One compact view on SAP GUI scripting, Web GUI and DIAG: the same line
  format, `(f4)` on fields with a value help, dropdown entries listed,
  buttons named by text, tooltip and key.
- `sap_act` `actions`: a `look` step reads in the same call; warnings an
  Enter raised are accepted (up to 3, each judged); `newSession` with
  `actions` runs them in the new session.
- Ids written nearly right reach the control when exactly one matches;
  an unknown id is answered with the closest ids and their labels.
- Web GUI: a "Server connection not available" message is named in the
  view, and actions are refused at once with what to do.
- Extension 0.5.0: Start/Stop recording, Edge, and the fixes below.

### Changed

- A refusal only because nothing says the action is safe suggests the
  control that only moves or reads, instead of "do not look for another
  way".
- Selecting a tab (by the tab, or its strip with the tab in `value`) is
  navigation on every surface, also with writes off.
- The display/change switch of a transaction is navigation with writes
  off; leaving change mode with unsaved input brings SAP's save popup,
  judged on its own.
- F8 and F2 count as Execute and Choose only where their button's words
  say so; "Settle (F8)" or "Process (F2)" are writes.
- Answers no longer send the agent to look again: diffs and "no change"
  say the rest of the screen is as before.
- Scroll and read answers say which rows were read and why others were
  not.
- Recordings: in DIAG the command field is `okcd`, toolbars are known by
  their shell number. A recording that names a toolbar by its container,
  or an `html` target, may need to be recorded again.

### Fixed

- Guard (every surface): soft hyphens, zero-width and fullwidth characters
  no longer hide a word that writes; abbreviations read as their words
  ("Inv. Cancel"); "No" is safe only as a whole answer; Copy or Adopt
  on Enter is plain Enter only in a list's layout, filter or sort dialog.
- Fiori: rows are judged with their list's handlers (a row whose
  `itemPress` approves is a write); a draft discard and list-dialog keys
  are judged like presses; `javascript:` links that act are writes; keys
  into a Web Dynpro frame in the launchpad are judged, not sent blind;
  `#Shell-startWDA` apps are checked against the transaction lists.
- Fiori: `set` on a multi-select dropdown picks exactly the entries given.
- Web GUI: Save in a popup is pressed, not cancelled by a stray Escape;
  a menu entry or submenu that writes is refused on display screens too;
  a press whose wait fails is not clicked twice; the busy wait in the
  launchpad ends.
- Network reader (DIAG): a value is shown as typed only once it was sent;
  read-only cells and fields under the window's edge get a refusal that
  says how to reach them; the debugger and display screens are judged
  only on keys read whole.
- The test runner never retries a run that may have written.
- SDK: under `SAP_ALLOW_LOGOFF=off` in the process environment, a script
  cannot log off; `expect` with `/g` or `/y` regexes and `toEqual` are
  stable.
- Extension: a Web GUI post that sets a password field is forwarded
  without its body; a system moved to another host gives the old host's
  permission back; reconnecting cleans up; Cancel on Chrome's debugging
  bar no longer re-attaches in a loop; the side panel's polling and notes
  no longer race.
- `setup`: Codex's TOML escapes and braces in `env` are read; exit code 1
  when an agent failed to set up.

### Security

- `SAP_WRITE=off` holds whatever a test, project config or SDK script
  sets; `SAP_BLOCK_TCODES` is always blocked.
- The extension no longer forwards a password typed into a Web GUI
  password field, and gives a host's permission back when its system
  moves.
- The ledger and the side panel mask secret-named fields, `SAP_PASSWORD`
  and secret variables; only your user can read the ledger.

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
