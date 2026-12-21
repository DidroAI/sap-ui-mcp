---
title: "Surfaces: SAP GUI for Windows, Web GUI, Fiori and Web Dynpro"
description: "The four kinds of SAP screen the server reads and drives, how it reaches each one, and where each runs."
---

# Surfaces

A surface is one kind of SAP screen the server can read and drive. There are
four, and the agent works with all of them through the same tools, the same
view format and the same actions.

| Surface | Name in `sap_sessions` | How the server reaches it | Runs on |
| --- | --- | --- | --- |
| SAP GUI for Windows | `sapgui` | SAP GUI scripting, through Windows PowerShell; or, experimental and only with `SAP_GUI_METHOD=diag`, SAP GUI's network traffic (the network reader) | Windows |
| SAP GUI for HTML (Web GUI) | `webgui` | Chrome, through the DevTools protocol: a Chrome window the server starts, your Chrome with remote debugging, or your Chrome through the extension (`SAP_BROWSER`) | Windows, macOS, Linux |
| SAP Fiori | `fiori` | the same Chrome, through SAPUI5 in the page | Windows, macOS, Linux |
| Web Dynpro ABAP and FPM apps (SAP TM, MDG, SRM) | `webdynpro` | the same Chrome, through the page Web Dynpro draws | Windows, macOS, Linux |

SAP GUI for Java (macOS, Linux) has no scripting and is not supported: on a
Mac, use Web GUI or Fiori.

## Which surfaces are looked for

`SAP_SURFACES` lists the kinds of session to look for, separated by commas.
The default is `sapgui,webgui,webdynpro,fiori` on Windows and
`webgui,webdynpro,fiori` elsewhere. An unknown name is an error at start.

SAP GUI for Windows can be read two ways: SAP GUI scripting, the default,
or the network reader (`diag`), which reads SAP GUI from its network
traffic. The network reader runs only with `SAP_GUI_METHOD=diag`, and then
alone (a session read from the traffic says "through the DIAG router"). It
is experimental and on hold, and two guard rules do not hold on it
([Safety model](./safety.md#the-network-reader-is-opt-in)).

## How sessions are found

The server finds the sessions you have open, each time a tool needs them;
there is nothing to register.

- **SAP GUI for Windows (scripting):** SAP GUI scripting lists every open
  connection and session, with system, client, user and transaction. The
  session you are in comes first and is the active one; the agent can
  switch with `sap_use`. See [SAP GUI for Windows](../guides/sap-gui-windows.md).
- **SAP GUI for Windows (`diag`):** every connection that goes through the
  local DIAG router (a SAProuter every server of the user shares) is
  listed, with each of its SAP GUI sessions.
  See [Network reader](../guides/network-reader.md).
- **Web GUI and Fiori:** the server works in the Chrome `SAP_BROWSER`
  names (by default a Chrome window it starts, the SAP window) and gives
  each tab one owner: a tab whose
  address contains `/sap/bc/gui/sap/its/webgui`, or that holds Web GUI's
  own controls, is Web GUI; a tab that runs SAPUI5 and is a launchpad is
  Fiori; a tab whose address contains `/sap/bc/webdynpro/`, or that
  holds Web Dynpro's own fields, is Web Dynpro; any other tab is left
  alone. See [Chrome and Edge: Web GUI and Fiori](../guides/chrome.md) and
  [Web Dynpro](../guides/web-dynpro.md).

A Web GUI or Web Dynpro app opened inside the Fiori launchpad is driven
as part of the Fiori tab. A Web GUI tab that moves to the launchpad belongs to the Fiori
surface from then on, and the reverse.

With `SAP_ALLOW_SYSTEMS` set, sessions of other systems are hidden, and
`sap_sessions` says how many were hidden ([Safety model](safety.md)).

## What differs between surfaces

The view and the actions are the same; a few things belong to one surface:

- `okcode`, `grid` and `toolbar` need an SAP GUI screen: SAP GUI,
  Web GUI, or a Web GUI app opened inside the Fiori launchpad (on a plain
  Fiori app, `/n<intent>` opens that app and `grid` selects or presses a
  table row; other uses are refused). `tree` works on SAP GUI and Web GUI
  (including inside the launchpad), expands and collapses UI5 `TreeTable`
  and `sap.m.Tree` nodes on plain Fiori, and acts by row on Web Dynpro.
  Web Dynpro refuses `okcode`, `grid` and `toolbar`.
- `open` opens a launchpad app by its intent on Fiori, and an application
  by its name on Web Dynpro (`/SCMTMS/FRE_ORDER`). `click` works
  on Fiori (and SAP GUI) as another name for `press`.
- The menu bar lists every entry with `sap_look` and `id: "mbar"` on Web GUI
  and with the `diag` method.
- `/oVA03` opens a new session on SAP GUI and Web GUI, and the server
  follows it there.
- Fiori reports messages as toasts and popovers, SAP GUI and Web GUI in the
  status bar line, Web Dynpro in a `MESSAGES` line.
- On Web Dynpro, the session's transaction is the application, and the
  transaction lists judge it.

Each guide lists what does not work yet on its surface:
[SAP GUI for Windows](../guides/sap-gui-windows.md#limits),
[Network reader](../guides/network-reader.md#limits),
[Chrome and Edge: Web GUI and Fiori](../guides/chrome.md#limits),
[Web Dynpro](../guides/web-dynpro.md#limits).
