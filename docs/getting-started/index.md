---
title: "Introduction to SAP UI MCP, the MCP server for SAP screens"
description: "An open-source MCP server that lets Claude, Codex, Cursor and other agents see and drive the SAP screens you have open, as you, under your SAP authorisations."
---

# Introduction

sap-ui-automation is an open-source [MCP](https://modelcontextprotocol.io) server that
lets an agent (Claude, Codex, Cursor and other MCP clients) **see and drive
the SAP screens you already have open**:

- **SAP GUI for Windows**, through SAP GUI scripting (or, experimental,
  without scripting, by reading SAP GUI's network traffic);
- **SAP GUI for HTML (Web GUI)** in Chrome;
- **SAP Fiori** in Chrome, including Web GUI and Web Dynpro apps opened
  inside the launchpad;
- **Web Dynpro ABAP and FPM** apps in Chrome.

It finds your open sessions by itself and works in them as you, under your
SAP authorisations. The server never logs on and never sees a password
(with the optional Chrome extension, the extension logs on for you and
keeps the password in your keychain). Actions that may write to SAP run
by default; `SAP_WRITE=off` makes the server read-only
([Safety model](../concepts/safety.md)).

Not sure which parts you need? [Choose your setup](choose.md) asks four
questions.

> Status: 0.8. It is tested on real ECC and S/4HANA systems, and each guide
> lists the limits of its surface. Experimental: the network reader for SAP
> GUI without scripting. The Chrome extension is in the
> [Chrome Web Store](https://chromewebstore.google.com/detail/ui-automation-for-sap/geglpbkaklfpmnbidfcpflegmdkjodkn). MIT licence.

## Requirements

- **Node.js 22 or later** on the machine where your MCP client runs.
  TypeScript tests and configs (`*.sap.ts`, `sap.config.ts`, `sap_workflow_run`)
  want **22.18 or later**, which loads TypeScript without a flag. The test
  command also works from 22.6 (it re-runs itself with
  `--experimental-strip-types`) and `sap_workflow_run` from 22.13; on an older
  Node they say to use 22.18 instead of failing with "Unknown file
  extension".
- At least one of these, depending on how you use SAP:

| Surface | You need |
| --- | --- |
| SAP GUI for Windows | Windows, SAP GUI for Windows, scripting enabled in SAP GUI **and** allowed on the SAP system ([details](../guides/sap-gui-windows.md)) |
| SAP GUI for Windows without scripting (experimental) | Windows, SAP GUI for Windows, a connection entry you can edit in SAP Logon, no SNC encryption ([details](../guides/network-reader.md)) |
| Web GUI | Google Chrome (or the [Docker image](../guides/docker.md)), and a Web GUI tab open and logged on: its address contains `/sap/bc/gui/sap/its/webgui`. By default the server starts its own Chrome window for this; it can also use your Chrome ([details](../guides/chrome.md#choose-a-browser-mode)) |
| Fiori | The same Chrome (or [Docker](../guides/docker.md)), and a Fiori launchpad tab open and logged on (for example `/sap/bc/ui2/flp`) |
| Web Dynpro | The same Chrome (or [Docker](../guides/docker.md)), and a Web Dynpro or FPM tab open and logged on (for example `/sap/bc/webdynpro/...`), or opened inside the Fiori launchpad ([details](../guides/web-dynpro.md)) |

Web GUI, Fiori and Web Dynpro work from Windows, macOS and Linux. SAP GUI for Java
(macOS, Linux) has no scripting and is not supported.

## What the agent sees

The server reads the screen the way SAP models it and prints one line per
control, with SAP's own ids, the label next to each field, its value and
whether it can be edited:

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

The agent acts on those ids with one small set of JSON actions, the same on
every surface. After an action that leaves it on the same screen, it gets
only what changed:

```
set wnd[0]/usr/ctxtVBAK-VKORG

CHANGED 1 of 18 lines (same screen; every other line is unchanged):
~ ctxtVBAK-VKORG  field  Sales Organization = "1000"  (edit)  (f4)
```

[The screen view](../concepts/screen-view.md) explains every part of it.

## Next

- [Choose your setup](choose.md): which guide fits your SAP front end and
  your agent.
- [Install in your client](installation.md): add the server to Claude Code,
  Codex, Claude Desktop, Cursor, Windsurf or VS Code.
- [Set up with your agent](setup-prompt.md): a prompt that has your agent
  install and check everything for you.
- [Tutorial](tutorial.md): look, act, check, record, replay, break and fix
  a test on your own SAP, in VA03 with writes off.
- [Your first session](first-session.md): open SAP, ask, and see what the
  agent does.
- [Coming from Playwright](../guides/from-playwright.md): move SAP tests
  from Playwright Test to the test runner, with a prompt that has an agent
  do it.
