---
title: "Capabilities by method: SAP GUI scripting, the network reader, Web GUI, Fiori and Web Dynpro"
description: "What each way of reaching SAP can do (reads, edits, new sessions, recording, replay, recovery, restrictions), and whether each is lab-verified, implemented or unsupported, with the test or dated run behind it."
---

# Capabilities by method

What each method can do, and how sure that is. A method is a way the
server reaches SAP ([Surfaces](../concepts/surfaces.md)): SAP GUI for
Windows through **scripting**, SAP GUI for Windows through the **network
reader** (DIAG, experimental), **Web GUI** in Chrome, and **Fiori** in
Chrome; **Web Dynpro** in Chrome has a table of its own
([below](#web-dynpro)). Every cell links to its evidence: a test, a dated run on a real
system, or the code or page that says no.

| Mark | Means |
| --- | --- |
| **lab-verified** | run against a real SAP system; the date is the run's, and the link goes to what was run |
| **implemented** | in the code and covered by a test on synthetic screens; not yet run live, or not recorded as run |
| **unsupported** | the method refuses it, or it does not apply; the link goes to the code or the page that says so |
| **reported live, undated** | a run on a real system is described on a public page of these docs, without a date; the tests are on synthetic screens |
| **not checked** | no test and no recorded run found: it may work, but nothing here shows it |
| **reported live, dated** | a run on a real system is described, with its date, on a public page of these docs |
| **unverified** | in the recording tables: no dated run on a real system |
| **format only, not run** | an export: the file is written and tested, but was never run or imported on a real system |
| **in progress for 1.0** | not ready yet; it is planned for version 1.0 |

A link's title (hover over it) quotes the test's name or the sentence it
points to. A test ([`test/repo/docs-reference.test.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/repo/docs-reference.test.ts))
checks that every quote is in the file the link names and that every cell
has a link, so a renamed test or a rewritten observation fails CI. Tests
marked † are browser tests: they run in CI with Chromium, and are skipped
on a machine without `SAP_TEST_CHROME`. A date comes only from public
evidence: the [benchmarks](../benchmarks.md), the network reader's
[limits](../guides/network-reader.md#limits) and the [changelog](https://github.com/DidroAI/sap-ui-mcp/blob/main/CHANGELOG.md).
Real systems were SAP ERP 6.0 (ECC) and S/4HANA; no customer system is
named here.

## Reads

| Capability | Scripting | Network reader | Web GUI | Fiori |
| --- | --- | --- | --- | --- |
| List the open sessions | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/surface.test.ts "discovery lists every session, the user's own first") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/core/registry.test.ts "each session opens through the reader that found it") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/browser/classify.test.ts "Web GUI by its path, in any case, or by its content") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/session.test.ts "session line: system, client and user from the page, the app as transaction") |
| The screen view (`sap_look`) | [lab-verified, 2026-11-25](../benchmarks.md#_3-sap-ui-automation-mcp-by-surface "Runs of 2026-11-25 and 2026-11-26, before and after this week's fixes to SAP GUI scripting and the network reader") | [lab-verified, 2026-11-20 and 25](../guides/network-reader.md#limits "20 and 25 November 2026, read-only: selection screens, VA03 and VA02") | [lab-verified, 2026-11-23](../benchmarks.md#_1-web-gui-all-methods "Pilot of 2026-11-23. 57 process scenarios on ECC and S/4HANA Web GUI") | [implemented, on pages built from a live run](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/answers.test.ts "Fiori findings of the live test of 2026-11-23 (S/4 2025") |
| One control by id, with `rows` and `cols` | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/scroll.test.ts "rows of a grid are read by scrolling, page by page"), [reported live, undated](../guides/sap-gui-windows.md#limits "Long lists were run live on SAP GUI 8.00 (ECC 6.0): an ALV grid of 162 rows and a classic list of 501 lines") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui-diag/rows.test.ts "grid rows SAP has not sent: the grid is scrolled there, then read") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/lists.test.ts "a range of rows is read by scrolling") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/table-rows.test.ts "read alone with rows and cols: the rows asked for, the columns by title") |
| Every column of a table (`cols: "*"`) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/core/read-every-column.test.ts "a SAP GUI table control gives the cells of the columns off screen") | [not checked: every column it has](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/server.ts "any other reader gives every column it has") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/core/read-every-column.test.ts "a Web GUI table control of 30 columns that draws 10") | [not checked: every column it has](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/server.ts "any other reader gives every column it has") |
| A table's rows in one call (`readTable`, SE16N) | [implemented, the guard's rating](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/guard/read-table.test.ts "each step on SE16N's selection screen, SAP GUI scripting") | [unsupported](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/read-table.ts "SAP GUI read by DIAG") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/server/read-table.test.ts "T001 where LAND1 = US") | [unsupported](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/server/read-table.test.ts "a Fiori session: says where readTable runs") |
| Long lists (scroll, row ranges) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/scroll.test.ts "a grid scrolls to a row, and the view then holds the rows from there"), [reported live, undated](../guides/sap-gui-windows.md#limits "an ALV grid of 162 rows and a classic list of 501 lines, scrolled and read by row ranges") | [lab-verified, 2026-11-26](../guides/network-reader.md#limits "ME2L's list paged") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/core/rows.test.ts "every row once, under its own number, across the page boundary") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/table-rows.test.ts "rows 0-60 of 74, 20 loaded: the next pages are asked for, then the rows are read, with no note to scroll") |
| Every menu entry (`id: "mbar"`) | [unsupported: menu names only](../concepts/screen-view.md#what-the-compact-view-folds-and-how-to-get-it "The menu bar is one line with the menus' names") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/diag/view.test.ts "every menu entry, with what is greyed out") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/menus.test.ts "open a menu, read it, choose an entry of it") | [unsupported: no menu bar](../concepts/surfaces.md#what-differs-between-surfaces "The menu bar lists every entry with") |
| Screenshot (`sap_screenshot`) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/surface.test.ts "screenshot") | [not checked](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/sapgui-diag/index.ts "screenshot") | [implemented, through the Fiori test](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/driver.test.ts "a tab in the background is brought to the front, then tried once more") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/driver.test.ts "a tab in the background is brought to the front, then tried once more") |

## Edits

| Capability | Scripting | Network reader | Web GUI | Fiori |
| --- | --- | --- | --- | --- |
| Type into fields (`set`) | [lab-verified, 2026-11-25](../benchmarks.md#_3-sap-ui-automation-mcp-by-surface "Runs of 2026-11-25 and 2026-11-26, before and after this week's fixes to SAP GUI scripting and the network reader") | [lab-verified, 2026-11-25, with writes](../guides/network-reader.md#limits "25 November 2026, an agent (Claude Haiku) running 26 business processes with writes allowed") | [lab-verified, 2026-11-23](../benchmarks.md#_1-web-gui-all-methods "Pilot of 2026-11-23. 57 process scenarios on ECC and S/4HANA Web GUI") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/reader.test.ts "fill marks the input; a disabled control is refused") |
| Table and grid cells | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/table.test.ts "modifies the cell by row and column id or title") | [lab-verified, 2026-11-25](../guides/network-reader.md#limits "ME51N's editable grid, ME21N), dropdowns, tables scrolled sideways") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/edge-controls.test.ts "ECCSCR-05: set with row and col types into a cell of a grid") | [implemented, rows only](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/driver.test.ts "a grid row selected or opened is the row selected or pressed"); typing into a cell: not checked |
| Dropdowns (`combo`) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/scroll.test.ts "combo without a key lists every entry, changes nothing, and is a read") | [lab-verified, 2026-11-26](../guides/network-reader.md#limits "VA01's delivery block (an entry and the blank one)") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/controls.test.ts "combo chooses from the dropdown's own list") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/reader.test.ts "a dropdown entry is chosen through the control's API, by key or text") |
| Checkboxes (`check`) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/table.test.ts "a button is pressed, a checkbox ticked") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui-diag/plan.test.ts "a box already in that state is not clicked") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/controls.test.ts "check: refused on a greyed box") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/reader.test.ts "check clicks only when the state has to change") |
| Value help (`f4`) | [implemented, the guard's rating](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/assess.test.ts "value help") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui-diag/plan.test.ts "the value help's hit list: Down and Enter, no mouse") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/s4.test.ts "the value help dialog is used: a filter is typed into, a row selected, OK pressed") | [implemented, the guard's rating](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/risk.test.ts "filters and value helps change nothing") |
| Trees (`tree`) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/scroll.test.ts "a tree longer than one read is paged, until an action moves on") | [lab-verified, 2026-11-20 and 25](../guides/network-reader.md#limits "MMBE's stock tree, MB52's list, the SAP menu tree") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/edge-controls.test.ts "ECCSCR-09") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/tree.test.ts "tree by the table's id and a row, or by the row's id: judged a read, run with writes off, and the node opens") (UI5 `TreeTable` and `sap.m.Tree` expand/collapse; full `tree` inside a Web GUI app) |
| A control's own toolbar (`toolbar`) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/toolbar.test.ts "without an entry: the host is asked for the menu, and the answer lists its entries") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui-diag/plan.test.ts "a grid's own toolbar") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/controls.test.ts "a toolbar button behind >> is listed and pressed through the >> menu") | [unsupported outside a Web GUI app](actions.md#support-by-surface "in a Web GUI app inside the launchpad") |
| Several actions in one call (`actions`) | [implemented, for every surface](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/batch/batch.test.ts "a whole transaction in one call: every action runs in order, the screen comes once") | [lab-verified, 2026-11-26](../guides/network-reader.md#limits "FB50's whole entry in one batch") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/batch/batch.test.ts "a whole transaction in one call: every action runs in order, the screen comes once") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/short-ids.test.ts "after a tile press the next step's id is on the new app") |

## New sessions

| Capability | Scripting | Network reader | Web GUI | Fiori |
| --- | --- | --- | --- | --- |
| `newSession` on `sap_act` | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/server/sessions.test.ts "SAP rejecting a desktop open wins over an unrelated matching new window") | [not checked: the code takes its ids, no test](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/server.ts "function desktopLogon(s: SessionInfo)") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/server/sessions.test.ts "a fresh Web GUI tab receives the guarded navigation") | [unsupported: the answer gives the open that works in the tab](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/server.ts "No second session opens from a Fiori tab.") |
| `/o<transaction>` | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/server/sessions.test.ts "a desktop open in another process blocks /o until the first process releases it") | [lab-verified, 2026-11-20 and 25](../guides/network-reader.md#limits "the SAP menu tree, a second session with") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/server/sessions.test.ts "in Web GUI follows the new browser window SAP opened, as in SAP GUI") | [unsupported](actions.md#support-by-surface "in a Web GUI app inside the launchpad; elsewhere") |
| `sap_logon` with `newSession` (extension) | [unsupported: browser only](../guides/chrome.md#use-your-everyday-chrome-with-the-extension "Use your everyday Chrome with the extension") | [unsupported: browser only](../guides/chrome.md#use-your-everyday-chrome-with-the-extension "Use your everyday Chrome with the extension") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/browser/extension/systems.test.ts "sap_logon newSession: a new session, its id, and SAP's system, client and user checked") | [not checked: tested on a Web GUI tab](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/browser/extension/systems.test.ts "sap_logon newSession") |

How to use them: [Several sessions at once](../guides/sessions.md).

## Recording and replay

Status on 2026-12-22. Every cell has a date or says unverified.

| Capability | Scripting | Network reader | Web GUI | Fiori |
| --- | --- | --- | --- | --- |
| An agent's recording, replayed with writes off on a real system | [reported live, dated 2026-12-21, read-only](../concepts/recording.md#live-matrix-2026-12-21 "the recording passed 3 of 3 steps and its 4 checks both times") | [lab-verified, 2026-11-20 and 25, read-only](../guides/network-reader.md#limits "a second session with `/o`, batches, the guard, record and replay") | [reported live, dated 2026-12-21: PREPARED at the save; `--verify` passed after a person saved](../concepts/recording.md#live-matrix-2026-12-21 "The replay ran steps 1 to 11 and stopped at the Save") | [in progress for 1.0: run live 2026-12-21, 2 of 3 fail in a new session](../concepts/recording.md#live-matrix-2026-12-21 "break the replay in a new session: 2 of 3 failed") |
| A person's recording (`record start --person`, the extension's button), replayed with writes off | [reported live, dated 2026-12-21 and 2026-12-22, read-only](../guides/record-a-person.md#in-sap-gui-for-windows "a VA01 ended with Ctrl+S stopped the replay as PREPARED") | [unsupported: scripting only](../guides/record-a-person.md "Fiori, Web Dynpro and the network reader say") | [reported live, dated 2026-12-06](../guides/record-a-person.md#replay "Checked live on 2026-12-06") and [2026-12-21, attach, launch and extension, read-only](../concepts/recording.md#live-matrix-2026-12-21 "in all three modes, each recording passed 3 of 3 steps") | [in progress for 1.0: refused today](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/person.test.ts "a surface that cannot be watched is named in the refusal, Web Dynpro too") |
| A replay that writes, on a real system | [unverified](../concepts/recording.md#what-was-checked "through SAP GUI scripting, the network reader, Fiori, or a person's recording") | [unverified](../concepts/recording.md#what-was-checked "through SAP GUI scripting, the network reader, Fiori, or a person's recording") | [reported live, dated 2026-12-21, ECC](../concepts/recording.md#live-matrix-2026-12-21 "Replayed with `SAP_WRITE=on` in a new session, all 15 steps passed") | [in progress for 1.0](../concepts/recording.md#what-was-checked "through SAP GUI scripting, the network reader, Fiori, or a person's recording") |
| Record and replay on synthetic screens | [not checked: only the VBS export](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/record.test.ts "SAP GUI scripting: findById on full ids") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/diag-record.test.ts "the same screens: passes, with the checks and the capture judged") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/record.test.ts "runs the same actions with no model and passes; a created document flows to the later steps") | [in progress for 1.0: with field checks, not run live](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/fiori-replay.test.ts "field, title, visible, editable and checked checks hold and replay") |

### Live matrix, 2026-12-21

Each person's recording in Web GUI was replayed three times on the day it
was made: right after the recording, in a new session (a new browser and a
new logon), and after a full logoff in a new browser profile. The person's
input was scripted keyboard and mouse input in the tab. The other
rows say which replays ran. The column "Another day" is a replay on
2026-12-22, with build `cd6de660`. Writes were off unless the row says
otherwise.

| Capability | Record, then replay (2026-12-21) | Another day |
| --- | --- | --- |
| Web GUI, a person, attach mode (`SAP_CHROME_CDP`), ECC and S/4HANA: VA03, 8 checks accepted at Stop | [passed 3 of 3 steps and 8 checks, all three times](../concepts/recording.md#live-matrix-2026-12-21 "each recording passed 3 of 3 steps and its 8 checks three times") | [passed 3 of 3 steps and 8 checks on 2026-12-22](../concepts/recording.md#live-matrix-2026-12-21 "Each Web GUI recording passed 3 of 3 steps and its 8 checks, in all three modes, on ECC and on S/4HANA") |
| Web GUI, a person, launch mode (`SAP_BROWSER=launch`), ECC and S/4HANA: VA03, 8 checks | [passed 3 of 3 steps and 8 checks, all three times](../concepts/recording.md#live-matrix-2026-12-21 "each recording passed 3 of 3 steps and its 8 checks three times") | [passed 3 of 3 steps and 8 checks on 2026-12-22](../concepts/recording.md#live-matrix-2026-12-21 "Each Web GUI recording passed 3 of 3 steps and its 8 checks, in all three modes, on ECC and on S/4HANA") |
| Web GUI, a person, extension mode (`SAP_BROWSER=extension`, the panel's Start, Stop and Add checks commands), ECC and S/4HANA: VA03, 8 checks | [passed 3 of 3 steps and 8 checks, all three times](../concepts/recording.md#live-matrix-2026-12-21 "each recording passed 3 of 3 steps and its 8 checks three times") | [passed 3 of 3 steps and 8 checks on 2026-12-22](../concepts/recording.md#live-matrix-2026-12-21 "Each Web GUI recording passed 3 of 3 steps and its 8 checks, in all three modes, on ECC and on S/4HANA") |
| SAP GUI scripting, an agent, ECC and S/4HANA: VA03, 4 checks | [passed 3 of 3 steps and 4 checks, twice, each in a new logon after SAP Logon was closed](../concepts/recording.md#live-matrix-2026-12-21 "the recording passed 3 of 3 steps and its 4 checks both times") | [passed 3 of 3 steps and 4 checks on 2026-12-22, in a new logon](../concepts/recording.md#live-matrix-2026-12-21 "Each SAP GUI recording passed 3 of 3 steps and its 4 checks") |
| Web GUI, an agent, writes on, ECC: VA01 with a capture of the new order, then VA03 with 3 checks | [recorded with writes on; passed 15 of 15 steps in a new session; each Save created an order](../concepts/recording.md#live-matrix-2026-12-21 "Replayed with `SAP_WRITE=on` in a new session, all 15 steps passed") | [not run: replayed with writes off only](../concepts/recording.md#live-matrix-2026-12-21 "It was not replayed with writes on") |
| The same recording, `SAP_WRITE=off` | [PREPARED at the Save, not a pass, no write in the ledger; after the person saved, `--verify` passed](../concepts/recording.md#live-matrix-2026-12-21 "stopped at the Save: PREPARED, exit code 1, not a pass") | [PREPARED at the Save on 2026-12-22, no write in the ledger](../concepts/recording.md#live-matrix-2026-12-21 "The recording that writes stopped at the Save, PREPARED, with no write in the ledger") |
| Fiori, an agent, S/4HANA: three apps (V2, V4, freestyle), text and transaction checks | [2 of 3 refused when loaded; in a new session only the V2 app passed](../concepts/recording.md#live-matrix-2026-12-21 "Only the V2 app passed, because its generated row id happened to be the same") | [not run](../concepts/recording.md#live-matrix-2026-12-21 "The Fiori recordings were not replayed on another day") |

On native Fiori pages the SDK reads the fields, buttons and popups in view
(`sap.field`, `sap.button`, `sap.popup`), and recordings take field checks:
a preview, unit-tested, not run live. The live row above is from before
that. A Web GUI app inside the launchpad reads as Web GUI. Fiori record and
replay is in progress for 1.0. Guide: [Recording and replay](../guides/record-replay.md).

### Exports

Every export runs outside the guard and outside `SAP_WRITE`
([Export](../guides/record-replay.md#export)).

| Capability | Status on 2026-12-21 |
| --- | --- |
| `sap-ts` (this package's runner) | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/record.test.ts "sap-ts: the generated tests type-check against the SDK and pass on the fake SAP"); on a real system: unverified |
| `playwright` | [unverified: run once live, undated; its own logon not verified](../concepts/recording.md#what-was-checked "The Playwright spec was run") |
| `playwright-sap` | [format only, not run](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/record.test.ts "Playwright: controls by SAP id, variables from the environment, checks as expect") |
| `vbs` (SAP GUI scripting) | [format only, not run](../concepts/recording.md#what-was-checked "was not executed") |
| `calm` (SAP Cloud ALM) | [format only, not imported in a tenant](../concepts/recording.md#what-was-checked "Creating the exported test case in a Cloud ALM tenant.") |
| `gherkin` | [format only: a step list, nothing runs it](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/record.test.ts "Gherkin: a scenario outline with the variables as examples") |

## Recovery

| Capability | Scripting | Network reader | Web GUI | Fiori |
| --- | --- | --- | --- | --- |
| Repair one step of a replay (`from`, `repair`) | [implemented, for every surface](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/repair.test.ts "after: the popup is answered, the step is judged by the recording, the rest runs as recorded") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/diag-record.test.ts "a repair answers the question and the recorded checks judge the step: a proposed test") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/repair.test.ts "after: the popup is answered, the step is judged by the recording, the rest runs as recorded") | [not checked](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/record.test.ts "a recording of another surface is not run") |
| Replay up to the write with writes off (PREPARED, then `verify`) | [implemented, for every surface](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/replay-prepared.test.ts "two-way: the steps before the save run, the save is never sent, the session stays on its screen; PREPARED, not passed") | [implemented, for every surface](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/replay-prepared.test.ts "two-way: the steps before the save run, the save is never sent, the session stays on its screen; PREPARED, not passed") | [reported live, dated 2026-12-21](../concepts/recording.md#live-matrix-2026-12-21 "created a third order, and `replay --verify` passed") | [not checked](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/record/replay-prepared.test.ts "Synthetic sessions only (FakeSap)") |
| Lock files, `Drift` and `runVerified` | [implemented, for every surface](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sdk/lock.test.ts "drift: the fallback is called once at the drifting step, its repair is saved") | [implemented, for every surface](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sdk/lock.test.ts "drift: the fallback is called once at the drifting step, its repair is saved") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sdk/lock.test.ts "a Web GUI error on the old dynpro still reports drift when the expected landing appears later") | [implemented, for every surface](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sdk/lock.test.ts "drift: the fallback is called once at the drifting step, its repair is saved") |
| Waits, timeouts, "SAP is still working" | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/surface.test.ts "reads get 60 s; an action 180 s, or its own timeout up to 600 s") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui-diag/wait.test.ts "SAP does not answer in time") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/running.test.ts "while Web GUI is locked, the next action is refused at once") | [not checked: the tests stub UI5's idle wait](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/driver.test.ts "ui5Idle") |

"For every surface" marks code that does not depend on the surface (the
batch runner, the replay's repair rules, the lock), tested once on
synthetic screens.

## Restrictions

| Capability | Scripting | Network reader | Web GUI | Fiori |
| --- | --- | --- | --- | --- |
| Writes refused under `SAP_WRITE=off` | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/surface.test.ts "Save is refused while writes are off, in every form") | [lab-verified, 2026-11-20 and 25](../guides/network-reader.md#limits "batches, the guard, record and replay") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/assess.test.ts "a button that is not known to be safe is a commit") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/risk.test.ts "a Save button is refused with writes off and runs with writes on") |
| Nothing runs on a logon screen | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/surface.test.ts "on the logon screen every action is refused, in assess and in act") | [implemented, the logon program only](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/guard/word-tables.test.ts "program SAPMSYST, but not its start menu (screen 40)") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/reader.test.ts "the logon page: nothing is read out, and every action is refused") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/driver.test.ts "every action is refused, in assess and in act") |
| A password field is never typed into | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui/surface.test.ts "a password field is never typed into") | [not checked: the view hides it](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/diag/view.test.ts "hidden content is not in the view") | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webgui/reader.test.ts "set never types a password") | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/reader.test.ts "a password input is never typed into") |
| What the method refuses | [lists do not scroll sideways](../concepts/screen-view.md#long-lists "Lists scroll down and up, not sideways") | [inputs it cannot be sure of](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sapgui-diag/guard-input.test.ts "focus, f4, check and set on a button are refused before any input"): [the list](actions.md#what-the-network-reader-refuses "refuses an action when it cannot be sure what") | [`click` on a label or a read-only text outside a table](actions.md#press-click "Web GUI clicks it on `press` (a hotspot there runs) and refuses `click`") | [verbs Fiori has no control for](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/fiori/driver.ts "for Fiori. Use set, press (or click), dblclick, select, check, combo, key, f4, focus, scroll or open.") |
| SNC-encrypted connections | [not checked](../faq.md#does-it-work-with-snc-encrypted-connections "Does it work with SNC-encrypted connections?") | [unsupported](../guides/network-reader.md#limits "It cannot read connections encrypted with SNC.") | [unsupported: not SAP GUI](../concepts/surfaces.md "SAP GUI for HTML (Web GUI)") | [unsupported: not SAP GUI](../concepts/surfaces.md "SAP Fiori") |
| Where it runs | [Windows only](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/cli/surfaces.test.ts "not on Windows: no SAP GUI surface unless named") | [Windows only](../guides/network-reader.md#limits "It runs on Windows, like SAP GUI for Windows.") | [Windows, macOS, Linux; Chrome, not Firefox or Safari](../guides/chrome.md#limits "Firefox and Safari are not"); [in Docker, headless](../guides/docker.md "with a headless Chromium for SAP GUI for HTML (Web GUI), SAP Fiori and Web Dynpro") | [Windows, macOS, Linux; Chrome, not Firefox or Safari](../guides/chrome.md#limits "Firefox and Safari are not"); [in Docker, headless](../guides/docker.md "with a headless Chromium for SAP GUI for HTML (Web GUI), SAP Fiori and Web Dynpro") |

## Web Dynpro

Web Dynpro ABAP and FPM apps in Chrome ([Web Dynpro](../guides/web-dynpro.md)).
Its live checks, read-only on SAP S/4HANA, are not dated here yet.

| Capability | Web Dynpro |
| --- | --- |
| List the open sessions | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/surface.test.ts "a Web Dynpro tab is listed as webdynpro, with its app, title, system and client") |
| The screen view (`sap_look`) | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/reader.test.ts "an object page: toolbar with hotkeys and a menu, tabs, a form with labels"), [reported live, undated](../guides/web-dynpro.md#limits "Checked live on SAP S/4HANA (SAP TM display apps, value helps, popups, trees, menus), read-only.") |
| One control by id, with `rows` | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/act.test.ts "sap_look with rows reads the rows asked for") |
| Type, tick, choose, select | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/act.test.ts "set: types the value and leaves the field with Tab, which is when Web Dynpro takes it; then the focus is back in it") |
| Value help | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/guard.test.ts "a value help reads: its Go, its fields, its rows, its other buttons; a commit word still commits") |
| Open an app (`open`) | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/surface.test.ts "open: an application at its first screen, on the tab's host, with its client and language; it runs with writes off") |
| A new session (`newSession`, `/o`) | [unsupported](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/server.ts "A Web Dynpro tab runs one app and has no transactions") |
| Recording | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/sdk.test.ts "the recording keeps handles in its actions and the stable ids whole in its targets"); on a real system: unverified |
| Replay | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/sdk.test.ts "it replays with writes off: the app opened fresh first, each control found by its stable id"); on a real system: unverified |
| Export | [sap-ts and tidy; Playwright and VBS refuse](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/sdk.test.ts "exported as a *.sap.ts test: opens the app, then the handles") |
| Writes refused under `SAP_WRITE=off` | [implemented](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/guard.test.ts "every rule that commits refuses; every press of the object page is judged") |
| Nothing runs on a logon screen | [implemented †](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/surface.test.ts "SAP's logon page at a Web Dynpro address: listed without a system, read as the logon, nothing acted on") |
| `SAP_ALLOW_TCODES`, `SAP_BLOCK_TCODES` | [implemented, by application](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/webdynpro/sdk.test.ts "SAP_BLOCK_TCODES and SAP_ALLOW_TCODES judge the application opened") |
| Inside the Fiori launchpad | [implemented, as part of the Fiori session](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/fiori/fidelity.test.ts "the look reads the Web Dynpro frame below the launchpad's lines") |

The guard and what it catches: [Safety model](../concepts/safety.md).
What each verb does on each surface: [Actions](actions.md#support-by-surface).
Which kinds of control each surface reads and acts on (fields, tables,
trees, popups and more): [Coverage by control](coverage.md).
