---
title: "Web Dynpro: SAP TM, MDG, SRM and other FPM apps"
description: "How the server reads and drives Web Dynpro ABAP and FPM apps in Chrome: the view, the ids, the actions, what the guard allows with writes off, recording, and the limits."
---

# Web Dynpro

Web Dynpro ABAP is the web front end of many SAP applications that have no
Fiori app of their own: SAP Transportation Management (freight orders, the
planning cockpit), Master Data Governance, SRM, and most screens built
with the Floorplan Manager (FPM). They run in Chrome, at an address with
`/sap/bc/webdynpro/` in it, or inside the Fiori launchpad.

The server reads such a screen as text, in the same line format as
SAP GUI and Web GUI, and acts on it with the same actions. With
`SAP_WRITE=off`, the guard lets the agent display and search, and refuses
anything that may save, plan, edit or confirm.

## Which tabs are Web Dynpro

A Chrome tab is a Web Dynpro session (`webdynpro` in `sap_sessions`) when
its address contains `/sap/bc/webdynpro/` (in any case), or when its page
holds Web Dynpro's own hidden fields and none of Web GUI's (an app served
under an alias). It is found in the same Chrome as Web GUI and Fiori: see
[Chrome: Web GUI and Fiori](chrome.md#choose-a-browser-mode).

- The session's transaction is the application, such as
  `/SCMTMS/FRE_ORDER`, and its title the page's title.
- The system comes from SAP's session cookie and the client from the
  address. The user is not shown: the page does not say it.
- A tab on SAP's logon page, or on the question about other logons of the
  user, is a logon page: nothing is acted on there. Log on in the tab, then
  call `sap_sessions` again.
- `SAP_SURFACES` lists `webdynpro` by default. `SAP_SURFACES=webgui,fiori`
  leaves Web Dynpro tabs alone.

A Web Dynpro app opened from the launchpad (`#Shell-startWDA`, or a tile)
stays part of the Fiori session. In a launchpad tab, `open` with the app's
address (`{"do":"open","app":"/sap/bc/webdynpro/scmtms/fre_order"}`, also
as a whole URL of the tab's host and client) opens it as
`#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER`; the address may carry
`sap-wd-configid`, no other parameter. The app's name opens it too
(`{"do":"open","app":"/SCMTMS/FRE_ORDER"}`): a tile that starts it, else
`#Shell-startGUI` when the name may be a transaction code, and the
application when SAP answers that it is none (both are judged and checked
against the transaction lists before anything opens). A name no
transaction can have (longer than 20 characters), or one sent with
`"config"`, opens the application at once. In a Web GUI tab the
application opens in a new tab on the same host and client, and the answer
names its session: by its address, by a name no transaction can have, or
with `"config"`. A name that may be a transaction code runs the okcode
first, and opens the application only when SAP answers that no such
transaction exists. Its screen is read below a
`WEBDYNPRO FRAME` line of the launchpad's view, and its ids and keys are
judged by the Web Dynpro rules below. A key there whose control those rules
cannot see (the focus on none they read) may write, but Tab and Shift+Tab.

## The view

```
WEBDYNPRO /ZTEST/ORDER  SYSTEM ZTS (100)
WINDOW main  "Display Test Order 4711"
fpm_ca_toolbar_element_id_2  button  Edit  (Ctrl+E)
fpm_ca_toolbar_element_id_36  button  Copy  (Ctrl+C)
fpm_ca_toolbar_element_id_23  button  Check  (menu)
fpm_ca_toolbar_element_id_3  button  Cancel Document  (greyed out)
panel_stack_1_col_1_row_1  tabs  [General Data] | Items | Notes
SECTION Header
fgl2_7c3d2f11  field  Means of Transport = "TRUCK"  (read-only)
fgl2_20ac4711.1  field  Carrier = ""  (edit, required, f4)
ddlb_priority  dropdown  Priority = "Normal"  (edit)  3 options: High, Normal, Low
chk_hazard  checkbox  [x] Dangerous Goods  (read-only)
fpm_ca_footer_toolbar_main_element_id_1  button  Save  (emphasized, greyed out)
fpm_ca_footer_toolbar_main_element_id_35  button  Cancel
```

- The header names the application, its configuration when it is not the
  application's own (`CONFIG ...`), and the system.
- `WINDOW main` is the page; each popup is a window after it
  (`WINDOW popup1`, `popup2`...), the top one last. Behind a popup, the
  main window keeps only the values it shows.
- Buttons show their hotkey (`Ctrl+E`), `menu` when they open one, their
  design when it is not the standard one (`emphasized`, `accept`,
  `reject`) and `greyed out`. Fields show their label, value and state
  (`edit`, `read-only`, `required`, `f4`). A field with no label of its own
  borrows the one before it, numbered: `Weight (2)`.
- Tables and trees are one line with their title, row count and columns,
  then one line per row: `row 0: [-] Vehicle 0001 | 3,672 | KG`. A tree
  shows its levels by indent and `[+]` or `[-]`; a selected row ends with
  `(selected)`. A column empty in every row is named once (`empty: ...`).
- Tabs (`[General Data]` on show), the wizard's roadmap
  (`Select > [Details] > Review`), section titles and links are lines of
  their own. SAP's messages are one line: `MESSAGES  E: Enter a carrier`.
- A tab panel that is not on show is not read: select the tab first.

Rows are read as Web Dynpro has drawn them. `sap_look` with the table's id
and `rows` scrolls the table to read others (it stays scrolled there).

## Ids

Web Dynpro gives each control a stable id: a path of the component, its
views and the element
(`fpm_ovp_component./ztest/order:page_header.fpm_ca_toolbar_element_id_2`).
The view shows a handle, the shortest end of that path that no other
control of the screen ends with. A generated name that ends with a GUID
(`fgl2_5e7a0c3d...`) is cut to 8 or more of its characters. `full: true`
prints every id whole. Every action takes a handle or the whole id.

- A handle that names several controls is refused with the list of them;
  the server does not pick one.
- A control without a stable id, such as Yes, No and Cancel on Web
  Dynpro's own popups, is named by its window and place:
  `popup1/btn[0]`.
- Web Dynpro's ids of one rendering (`WD0736`) change on every round trip
  and are refused.
- The guard judges the control the id names, and the action runs on that
  control: if it is gone when the action runs, nothing is sent.

## Actions

| Action | On a Web Dynpro screen |
| --- | --- |
| `press` | a button or link; with `"button"`, an entry of the button's menu by its whole text: `{"do":"press","id":"fpm_ca_toolbar_element_id_23","button":"Capacity"}`. A menu button pressed alone opens its menu |
| `set` | types into a field, then Tab, which is when Web Dynpro takes the value. It never presses Enter |
| `select` | a tab or a roadmap step by `"value"` (its name), a radio button, or a row of a table or tree by `"row"` |
| `check` | a checkbox, `"value"` true or false; it clicks only when the box is not already so |
| `combo` | a dropdown entry by its text or key; without one, lists the entries |
| `f4` | the value help of a field. The value help is a popup like any other: `set` its search fields, press Go, `select` a row |
| `tree` | a tree row by `"row"`, `"how"` expand (default), collapse or select |
| `scroll` | a table or tree, `"to"` a row from 0, `next`, `prev`, `first` or `last` |
| `key` | to the focused control: Enter, Space, Escape, Tab, Shift+Tab, F4, the arrows, the page keys, Delete, Backspace; and a button's hotkey (`Ctrl+F`), which presses that button |
| `open` | an application by its name (`{"do":"open","app":"/SCMTMS/FRE_ORDER"}`, optional `"config"`) or `/sap/bc/webdynpro/...` address with safe query parameters only (`sap-wd-configid`, `sap-client`, `sap-language`, `sap-ui-language`), at its first screen |

`okcode`, `grid`, `toolbar` and `focus` belong to SAP GUI screens and are
refused with the actions above. After each action the answer waits for
Web Dynpro's round trip: until no request of the app is in flight, its
busy indicator is hidden and nothing has moved for a moment.

`open` builds the address itself, on the tab's own host, with its client
and language: it takes a name (`/NS/APP` or `APP`; `/APP` is read as `APP`)
with optional `config`, or a `/sap/bc/webdynpro/...` address carrying only
safe query parameters (`sap-wd-configid`, `sap-client`, `sap-language`,
`sap-ui-language`); other parameters are refused. Unsaved input of the app on
screen is dropped, as `/n` drops it in SAP GUI. Inside a Fiori launchpad,
`open` opens a Web Dynpro app by name or address via `#Shell-startWDA` (when
the launchpad supports it); on Web GUI, it opens the Web Dynpro app in a new
tab.

A good order for a display app: `set` the object's number on the initial
screen, press its Continue (or Go), then select tabs and read. Press the
screen's button rather than Enter in a form field: outside a search or a
value help, Enter in a field counts as a write (below).

## What the guard allows

The guard judges every action on the screen just read, and fails closed:
an action that no rule knows to be safe counts as a write ("commit") and,
with `SAP_WRITE=off`, is refused. A greyed-out control is refused before
it is judged: SAP does not offer it.

| Rated a write (commit) | Allowed with writes off |
| --- | --- |
| a text that writes: Save, Delete, Create, Submit, Release... | Display, Search, Refresh, Back, Help and other safe words, in English, German, French or Spanish |
| Edit and Change: they lock the object for other users, and some apps save a draft | FPM's own functions by their stable id: Go and search, expand and collapse all, help, personalisation, export, the wizard's Previous |
| SAP TM's planning and charges: Carrier Selection, Optimizer, Schedule, Assign, Fixing, Calculate, Subcontracting, Tendering, Settlement... | the wizard's Next, except into its last step, where FPM saves |
| functions that act: Copy, Print, Start, Execute | the initial screen's Continue, when the title says the app displays |
| the page footer's main toolbar (Save), except Cancel and Close; an app's activation functions | No, Cancel and Close on a popup; everything in a value help |
| an emphasized, accept or reject button | the only button of a popup that informs (OK) |
| Yes, OK, Continue on a popup that asks | a link that shows a value (a document number) opens it; a menu button opens its menu |
| a button with no rule for it, such as an app's own function with a text not known | typing, ticking, choosing in a dropdown, selecting a tab, a row or a radio button |
| Enter in a form field, outside a search, a value help or a display app's initial screen | value help, expanding a tree node, scrolling, opening an app by name |
| Ctrl+S, Ctrl+Enter, a key on a control the server does not read | Tab, the arrows, the page keys, F4, Escape |

A menu entry is judged by its own text, and is a write when the menu's
text writes or acts (every entry of a Schedule menu). An entry that only
names an object is read with its menu's text: Check > Capacity is "Check
Capacity". A hotkey counts as pressing its button (Ctrl+E is Edit, Ctrl+C
is Copy). Enter and Space on a focused button press it. Log Off ends the
logon and needs `SAP_ALLOW_LOGOFF=on`.

The ids of an app's own toolbar (`fpm_ca_toolbar_element_id_2`) mean
nothing and are never trusted: only FPM's framework ids, matched whole,
count (`fiori_go`, not `my_fiori_go`). In a logon language the word lists
do not cover, only those ids count as safe, so more is refused.

With writes off, a refusal says to leave an object with the app's Cancel
(it leaves edit mode without saving) or a popup's Cancel or No.

`SAP_ALLOW_TCODES` and `SAP_BLOCK_TCODES` judge the application as a
transaction: `SAP_BLOCK_TCODES=/SCMTMS/PLN` keeps the agent out of the TM
planning cockpit, in its own tab and inside the launchpad. `open` of a
listed application is the way out of one the lists refuse.

### Edit is a write

Edit takes an enqueue lock other users see (a planner is blocked until it
ends), and some apps save a draft when it is pressed. A check that only
reads needs the display app. With `SAP_WRITE=on` Edit runs.

### When an app's session ends

A Web Dynpro app keeps its server session, and every lock it holds, as
long as a page shows it. Leaving the app ends the session: the
launchpad's home, `open` of another app in a Web Dynpro tab, or closing
the tab. As it unloads, the app's page itself tells SAP to end that
session; the logon stays. When the agent stops, the server leaves the app
on screen for the user, so its locks stay until the user leaves it or
SAP's session times out. A script or test that opens apps must leave them
at its end (`await sap.open("#Shell-home")` in a launchpad, or `open` of
another app); `sap.close()` does not.

### The planning cockpit

Every planning function of the TM cockpit (VSR, the Optimizer, Carrier
Selection, Schedule, Assign) is a write, and so is the cockpit's emphasized
Continue on its first screen. Use the display apps of the documents to
read with writes off.

## Recording, replay and the SDK

A recorded step keeps the handle the agent used, and the whole stable id
of the control it acted on. A replay opens the recorded app fresh at its
first screen (unless the recording starts with an `open`), acts on the
recorded control when it is on the screen, and on what the handle names
now otherwise, with a warning. Every step goes through the guard. See
[Recording and replay](record-replay.md).

In the SDK, `sap.open("/SCMTMS/FRE_ORDER")` opens an app, locators find
controls by handle or label, `sap.grid()` reads Web Dynpro tables and
trees and `status()` the messages line. The example
[`examples/sdk/cutover-check.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/examples/sdk/cutover-check.ts)
opens a display app for each document of a CSV file and reports the fields
that differ, with writes off. The Playwright and VBS exports refuse Web
Dynpro recordings.

## Limits

- Checked live on SAP S/4HANA (SAP TM display apps, value helps, popups,
  trees, menus), read-only. The planning cockpit and MDG were judged on
  captured screens, not driven.
- The user is not read. The `transaction` of a launchpad tab stays its
  intent; the Web Dynpro app in it is checked by the lists as well.
- A tab panel not on show is not read, and nor is a toolbar's overflow menu.
- A link or button inside a table cell cannot be pressed yet, nor a row
  double-clicked: select the row. Split buttons are not read.
- Older table controls were run on synthetic screens only. `scroll` and
  `sap_look` with `rows` leave the table where they stopped.
- A Web Dynpro tab whose app runs in a frame of its own (some POWL pages)
  is not read: open the app's own address.
- An app that keeps a request open waits for the 60-second limit after
  each action.
- A menu's entries are loaded when it opens; the guard judges an entry by
  the text the agent gives, and only an entry with that whole text is
  pressed.
