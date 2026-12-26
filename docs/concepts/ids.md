---
title: "Ids and handles: how the agent names SAP controls"
description: "How the agent names SAP controls: SAP GUI scripting ids and their short handles, the same ids on Web GUI, SAPUI5 ids on Fiori, stable ids on Web Dynpro, and field names in the network reader."
---

# Ids and handles

Every line of the view starts with the id of its control, and the agent
acts on those ids as the view shows them. This page explains what the ids
are on each surface and how the compact view shortens them.

## Scripting ids and handles

SAP GUI scripting names every control by a path from the window down, such
as `wnd[0]/usr/ctxtVBAK-AUART`. The first letters of the last segment say
what the control is (`ctxt` a field with value help, `txt` a text field,
`btn` a button, `chk` a checkbox, `tabp` a tab, `cntl` a container), and
the rest is SAP's name for it. Web GUI screens are given the same ids, so
an agent sees one kind of id on SAP GUI and Web GUI.

The compact view shortens each id to a **handle**: the last segment when it
is unique on the screen (`ctxtVBAK-AUART`), else the last segment with as
few earlier ones as make it unique (`cntlGRID1/shell`,
`cntlSPLITTER_CONTAINER/shellcont[1]/shell`, `tbar[1]/btn[3]`). A toolbar
button is `btn[N]`, and N is its function key: `btn[8]` is F8, so pressing
it and sending key 8 do the same.

Every action takes a handle, a full id, or a field's SAP name
(`VBAK-AUART`).

- An id that names several controls is refused with the list of them. The
  server does not pick one.
- An id that is not on the screen is refused with the 3 closest ids. If
  the screen is not the one the agent saw last, the answer holds the screen
  it is on, so an id from an earlier screen fails with the current screen
  in the same answer.
- An id written nearly right is taken when exactly one control fits it:
  another type in front (`ctxtRF05L-BELNR` for `txtRF05L-BELNR`), or a
  selection criterion's name (`MS_MATNR` for `MS_MATNR-LOW`, never
  `-HIGH`). It never means a button or a label. The guard judges the
  control the id was read as, the action goes to that control, and the
  answer says so: `set txtRF05L-BELNR (you wrote ctxtRF05L-BELNR)`.

`sap_look` with `full: true` prints the full id of every control.

## Ids inside lists

- A grid's rows are addressed by the grid's id with `row` (counted from 0)
  and `col` (a column id from the grid's line, such as `VBELN`).
- A table control's cells and a classic list's cells (`lbl[col,row]`; an
  input field of the list, which takes `set`: `txt[col,row]`) count
  their rows from the first row on screen, as scripting does: after a
  scroll, the same cell id names another row. The view says where the list
  is scrolled to (`first 60`). On SAP GUI for Windows a list's line is also
  named by the list and `row`, the number the view shows (`row 27:`).
- A tree node is addressed by the tree's id and the node key the view shows
  as `{node <key>}`.
- Buttons that differ only by their field share a line in the compact view:
  `btn%_S{VBELN,AUART}_%_APP_%-VALU_PUSH` stands for
  `btn%_SVBELN_%_APP_%-VALU_PUSH` and `btn%_SAUART_%_APP_%-VALU_PUSH`.
- A menu entry is `menu[...]` under `mbar`; `sap_look` with `id: "mbar"`
  lists every entry with its id (Web GUI and the `diag` method).

## The command field

The command field (`okcd`, Web GUI's `ToolbarOkCode`) takes commands
through `{"do":"okcode"}`. A single-line `set` on the command field whose
value starts with `/n`, `/o` or `/*` is rewritten to `okcode` (and judged by
the guard as `okcode`); any other value or action (`focus`, `press`, ...) on
the command field is refused, on every surface, so that a command cannot go
round the guard.

## Fiori

Fiori controls are named by their SAPUI5 ids. The compact view shortens an
id to its shortest tail, cut at `-`, `:` or `.`, that names that control:
no other control's id ends with it, or no other one on screen
(`fin.ar.lineitems.display.SmartFilterBar-btnGo` is `btnGo`). A control
keeps its handle while the app is the same and the handle still names it.
`full: true` prints the whole id; actions take either, and act on the
whole id of the control the guard judged. A handle that names several
controls is refused with the list of them. A launchpad app is opened by
its intent (`#SalesOrder-manage`), not by an id; see [Chrome and Edge: Web GUI and Fiori](../guides/chrome.md#opening-a-fiori-app).

The launchpad and its apps keep pages behind the one on show: the list
behind an object page, the app opened before. Their controls are not part
of the screen: the view leaves them out, and a handle names the control
of the page on show, also one in a collapsed header. A handle that names
only controls of kept apps is refused with those apps and a look, not a
list of ids. An action on an id of a kept page is not tried; its
answer says where that control is and names what works instead
(`{"do":"key","key":"Back"}`, the page on show's control of that name, or
a look). A control in a page header that is collapsed is answered with
the header's expand button.

UI5 generates some ids (`__input4`, `__clone1198`, `__dialog2-ok`) and
numbers them anew on each page load. A recording keeps the class and label
of the control each step acts on, and a replay acts on the one control of
that class and label in the app on screen, on the page or in the popup of
the recorded title. A row goes by its cells. None or several, or a step
recorded with no class: the step fails, says why, and nothing is sent.
A check or a capture on such a control reads it the same way; the recorder
refuses one on a control a replay could not tell apart (two of that class
and label). A launchpad tile's label is its header and subheader.

## Web Dynpro

Web Dynpro controls are named by their stable ids, a path of the component,
its views and the element
(`fpm_ovp_component./ztest/order:page_header.fpm_ca_toolbar_element_id_2`).
The view shows the shortest end of that path, cut at `.` or `:`, that no
other control's id ends with (`fpm_ca_toolbar_element_id_2`). A generated
name that ends with a GUID is cut to 8 or more of its characters
(`fgl2_20ac4711`). `full: true` prints the whole id; actions take either.

- A control with no stable id, such as Yes, No and Cancel on Web Dynpro's
  own popups, is named by its window and place: `popup1/btn[0]`.
- Web Dynpro's ids of one rendering (`WD0736`) change with every round
  trip and are refused.
- A handle that names several controls is refused with the list of them.
- A recording keeps the handle the agent wrote and the whole stable id of
  the control acted on.

See [Web Dynpro](../guides/web-dynpro.md#ids).

## The network reader

The traffic has no scripting ids, so the network reader makes them from
SAP's names as scripting does: its view writes `ctxtVBAK-VBELN`,
`btnBT_HEAD`, `tabpT\01`, `btn[3]`, and `@row,col` for an element with no
name of its own. SAP field names (`VBAK-VBELN`), function codes in braces
(`{HEAD}`), button texts (`Back`) and `FIELD[n]` table cells work too, and
a whole scripting id when it means one thing. See [Network reader](../guides/network-reader.md#ids).
