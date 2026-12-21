# Contract suites: one business expectation, every method

Each SAP method has the same small contract here. Each business expectation is written once, in
[`contract.ts`](contract.ts), and runs against each method's own synthetic fixture:

| Method | Fixture | Real code under test |
| --- | --- | --- |
| Windows scripting | [`methods/sapgui.ts`](methods/sapgui.ts): a fake of the PowerShell host. It answers with SAP GUI scripting facts and moves between screens. | `src/sapgui` driver, view and assess |
| DIAG | [`methods/diag.ts`](methods/diag.ts): synthetic DIAG messages ([`../diag/build.ts`](../diag/build.ts)) and a fake input host. | `src/diag` decoder and view, `src/sapgui-diag` driver |
| Web GUI | [`methods/webgui.ts`](methods/webgui.ts): synthetic Web GUI pages in headless Chrome, with a fake SAP behind their POSTs. | `src/webgui` reader, actions and waits |
| Fiori | [`methods/fiori.ts`](methods/fiori.ts): a fake tab that runs the in-page functions on a stand-in for UI5 ([`../helpers/fiori-fixtures.ts`](../helpers/fiori-fixtures.ts)). | `src/fiori` driver, `ui5.ts` and risk rules |

The business data is in [`scenario.ts`](scenario.ts): one sales order, in English and in German. It has
header fields (one of them blank), a status message, items, the same items filtered, and the "save
before leaving?" popup. All of it is made up.

An expectation reads and acts through the SDK (`connect`, `sap.field`, `sap.status`, `sap.grid`,
`sap.popup`, `sap.button`), so the guard decides as it does for a script.

When a method cannot meet an expectation, its fixture records why under `differences`:

- **known difference**: the method does something else, by its nature or on purpose.
- **todo**: a gap or a bug left for later.

Either way, a check pins what the method does today, so any change shows up as a failing test.

```sh
bun test test/contract                         # Web GUI is skipped without Chrome
SAP_TEST_CHROME=/path/to/chrome bun test test/contract
```

## Matrix

Generated from the fixtures by [`matrix.ts`](matrix.ts). To rewrite it, run
`UPDATE_MATRIX=1 bun test test/contract/matrix.test.ts`.

<!-- matrix -->
| Expectation | Windows scripting (fake COM) | DIAG (network reader) | Web GUI (SAP GUI for HTML in Chrome) | Fiori (UI5 in Chrome) |
| --- | --- | --- | --- | --- |
| header fields: label and value | pass | pass | pass | todo (1) |
| blank field reads as blank | pass | pass | pass | todo (2) |
| status bar message and its type | pass | pass | pass | known difference (3) |
| table rows and cells | pass | pass | pass | known difference (4) |
| filtered rows: only those shown, numbered from 0 | pass | pass | pass | known difference (4) |
| non-English logon: labels, values and message verbatim | pass | pass | pass | todo (5) |
| non-English logon: the agent is told the decimal comma | pass | pass | pass | pass |
| fill a field and press Enter | pass | pass | pass | todo (1) |
| writes off: typing and Enter still run | pass | pass | pass | todo (6) |
| popup: on top, with its question and answers | pass | pass | pass | todo (5) |
| popup: Yes to save is a write, No is not | pass | pass | pass | known difference (7) |
| popup: answering No closes it | pass | pass | pass | todo (8) |
| popup in German: Ja to save is a write, Nein is not | pass | pass | pass | known difference (7) |
| writes off: Yes is refused and nothing is sent | pass | pass | pass | known difference (9) |

1. the SDK reads no fields, buttons or popups from a Fiori view (parseScreen reads its app, toasts and text only; backlog L3); sap.screen() has no title on Fiori (the PAGE line is not read)
2. the SDK reads no fields, buttons or popups from a Fiori view (parseScreen reads its app, toasts and text only; backlog L3). The agent's view gives a blank field its label and nothing after it
3. a Fiori message is a toast: it has a text and no type
4. a Fiori table read alone gives its rows for a range only (UI5 loads rows as they are needed): sap.grid(id).state() has none, state({ from, to }) and cell() read them
5. the SDK reads no fields, buttons or popups from a Fiori view (parseScreen reads its app, toasts and text only; backlog L3)
6. sap.screen() has no title on Fiori (the PAGE line is not read)
7. Fiori rates "No" in a dialog a write, as any button its rules do not know (Cancel and Discard are known safe)
8. the SDK reads no fields, buttons or popups from a Fiori view (parseScreen reads its app, toasts and text only; backlog L3): sap.button("No") finds no button; its id does
9. Fiori rates "No" in a dialog a write, as any button its rules do not know (Cancel and Discard are known safe): with writes off No is refused too
<!-- /matrix -->

## What only one method has

| Method | Case | Outcome |
| --- | --- | --- |
| Windows scripting | stale COM session: an action on a closed session says so and sends nothing | pass |
| Windows scripting | stale COM session: a closed session is not replaced by another open one | pass |
| Windows scripting | stale COM session: the driver reads the session as it is now, not its last screen | pass |
| Windows scripting | popup recovery: a call SAP GUI blocks on times out with what to do, and the next look shows the popup | pass |
| Windows scripting | popup recovery: Enter on a question popup is rated by what it asks (save: a write) | pass |
| Windows scripting | popup recovery: F12 and the popup's Cancel are not writes | pass |
| DIAG | focus: the view names the cursor's field | pass |
| DIAG | geometry: a field is clicked at its cell; with SAP GUI's font, by its cells | pass |
| DIAG | geometry: a popup's button is clicked where the popup lies | pass |
| DIAG | pending input: shown as typed until a key sends it; a scroll that would send it is refused; gone after Enter | pass |
| Web GUI | settling: Enter is over when the answer is drawn | pass |
| Web GUI | settling: a look while SAP works says so, and the SDK reads again | pass |
| Web GUI | virtualized rows: drawn rows, then every row by scrolling, then a cell of a row not drawn | pass |
| Fiori | draft vs commit: Edit is a write (draft and lock); on the draft Save is a write and Discard is not; with writes off Edit and Save are refused | pass |
| Fiori | field assertions: the agent's view has label and value; SDK and recorded field checks find no Fiori field (backlog L3) | todo |

## Known wrong answers

[`regressions.test.ts`](regressions.test.ts) names each fixed wrong answer that had no test of its
own:

| Test | Wrong answer | Fixed in |
| --- | --- | --- |
| REG-sdk-1 | `sap.grid` read no rows of a DIAG table control, and took "Item VBAP-POSNR" for a title. It also lost the cells of a column named by its tooltip, or whose title a column left out of the head shares, and cut a cell that held "; " | this suite |
| REG-sdk-2 | `sap.grid` read no rows of a Fiori table, even for a range, so `cell()` said the row was missing. A labelled table, or one without a row count, also failed. Without a count, `toHaveRowCount` now says the count is unknown instead of passing for 0 | this suite |
| REG-sapgui-1 | a session opened by connection string was named by its connection id | 4080dc1 |
| REG-diag-1 | a popup SAP GUI draws itself, outside the traffic, was not explained | 0.3.0 |
| REG-diag-2 | table rows one row off; the untitled table was not pinned | 0.3.0 |
| REG-webgui-1 | a logon tab took another tab's system from SAP's session cookie | 7dfabb3 |
| REG-webgui-2 | a value help filter drawn twice (S/4HANA 2025) was listed twice | 962d772 |

Each of these tests fails when its fix is undone.

Two wrong answers are not pinned yet:

- **Enter's request leaving late on a busy machine** (8db801b). A synthetic busy page did not bring
  the old failure back, because Web GUI's other waits cover it there.
- **A click inside an HTML viewer** (89151dd). Testing it needs a viewer frame that posts to the page
  by message.

Every other fixed wrong answer in `CHANGELOG.md` and the git log already has a test where it was
fixed. For example: `test/sapgui/live-faults.test.ts`, `test/webgui/waits.test.ts`,
`test/webgui/s4.test.ts`, `test/fiori/live2.test.ts`, `test/diag/*`, `test/sapgui-diag/*`,
`test/core/rows-numbering.test.ts`, `test/webgui/bench-reading.test.ts`, `test/core/registry.test.ts` and
`test/server/server.test.ts`.

## Lab smoke set

[`lab.test.ts`](lab.test.ts) runs a few reads against the SAP session that is open now. It never logs
on and sends no action, and writes are off. Each read is compared with a source the SDK's reader does
not parse itself:

- **Fields**: each field the compact view shows with a value must read through the SDK with that value. The fields are picked from the compact view's text, so a field the SDK loses fails too.
- **Tables**: a table's cells against the cells the full view lists one by one.
- **Rows**: a table with rows must give rows.

A check with nothing to read on the screen says "not run". A run is recorded only when every read
check ran, so pick a screen with fields and a table control. On Fiori the SDK reads no controls yet
(backlog L3), so the field check fails there and a Fiori run is not recorded.

It needs one variable to run, and two more to say which system it ran on:

```sh
SAP_CONTRACT_LAB=sapgui \
SAP_CONTRACT_LAB_FAMILY="SAP ECC 6.0" \
SAP_CONTRACT_LAB_LAYOUT="SAP GUI for Windows 8.00, Quartz theme" \
bun test test/contract/lab.test.ts
```

`SAP_CONTRACT_LAB` is the method: `sapgui`, `diag`, `webgui` or `fiori`. The family and the layout
name the system. Add `SAP_CONTRACT_LAB_RECORD=1` to record a passing run in [`lab.json`](lab.json).

Each entry there holds the system's family, its layout and the version last verified:

- **Family**: an SAP product and release, such as `SAP ECC 6.0` or `SAP S/4HANA 2025`.
- **Layout**: the front end, its version and its theme, in a fixed vocabulary, such as
  `SAP GUI for Windows 8.00, Quartz theme`. A system's id (PRD, P01) or a company's name is refused.
- **Refused in both**: other keys, a URL, a host name (also inside a URL or before a path), an IP address,
  a port, an SAP router string, and the words user, client, password, host or system.
