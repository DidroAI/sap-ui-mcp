---
title: "SAP UI MCP FAQ and troubleshooting"
description: "One entry per check doctor can fail, then common questions: Mac and Linux, SAP GUI for Java, SNC, Edge, logon, where data goes, writes."
---

# FAQ and troubleshooting

This page answers the questions people ask most about setting up and using
sap-ui-automation. Start with `doctor`. It checks what the server can reach
on this machine and says what to change:

```sh
npx -y sap-ui-automation doctor
```

The first part of this page has two problems that come before `doctor`
can run, then one entry per check `doctor` can fail (`✗`), in the order it
prints them. What to do is on a `→` line: under the
`✗`, or, when that check holds a route back, under the route in the
`Route` block (`Routes` on Windows), said once. The second part answers
common questions.

## Troubleshooting: setup

### npx cannot be loaded because running scripts is disabled

**Symptom.** In PowerShell, `npx -y sap-ui-automation setup` stops at once
with `npx : File C:\...\npx.ps1 cannot be loaded because running scripts is disabled on this system`.

**Cause.** PowerShell runs npm's `npx.ps1`, and Windows 10 and 11 forbid
scripts by default. The server is never started.

**Fix.** Type `npx.cmd` instead: `npx.cmd -y sap-ui-automation setup` (and
`npx.cmd -y sap-ui-automation doctor`). Or run the command in Command
Prompt (`cmd`). The entries `setup` writes start `cmd /c npx`, which this
does not affect.

### Node.js is too old

**Symptom.** `✗ Node.js: 20.19.5 is too old: this package needs Node.js 22
or later` from `doctor`. npm itself only warns (`EBADENGINE`) and runs the
package anyway.

**Cause.** The package needs Node.js 22 or later. TypeScript tests and
workflows (`*.sap.ts`, `sap_workflow_run`) want 22.18 or later: doctor notes
it after the version when it is older.

**Fix.** Install Node.js 22 LTS or later from
[nodejs.org](https://nodejs.org), open a new terminal, and run `node -v`.

### The agent cannot connect: the server timed out

**Symptom.** The agent shows the server as failed: `connection timed out
after 30000ms`, `connection closed`, or no `sap_` tools, on a network
without access to the npm registry (proxy, VPN, offline).

**Cause.** An entry with `npx -y sap-ui-automation` asks the registry for
the latest version at every start, and npm waits about 70 seconds before it
takes its cache. The agent gives up first.

**Fix.** Use `npx -y --prefer-offline sap-ui-automation`, which takes the
cached copy (the entries `setup` writes now have it). Run
`npx -y sap-ui-automation setup` again: it names each entry an older
`setup` wrote without it, and how to remove it; then run `setup` once more.
Or install the package once, `npm install -g sap-ui-automation`, and run
`setup`: it then writes the command `sap-ui-automation`. If npm cannot
reach the registry at all, set its proxy (`npm config set proxy ...`) or
your company's registry (`npm config set registry ...`).

## Troubleshooting: SAP GUI for Windows (scripting)

### PowerShell may run the host: Constrained Language mode

**Symptom.** `✗ PowerShell may run the host: no, PowerShell runs in
Constrained Language mode: a Windows policy (AppLocker or App Control)
restricts scripts`.

**Cause.** The server talks to SAP GUI through a Windows PowerShell script
that calls SAP GUI's COM objects. That needs PowerShell's Full Language
mode, and a Windows policy restricts it.

**Fix.** Ask your IT team to allow the server's script: an AppLocker or App
Control rule for its folder (or for its publisher, once it is signed). Or
use Web GUI or Fiori in Chrome, which need no PowerShell.

### PowerShell may run the host: Windows blocked powershell.exe

**Symptom.** `✗ PowerShell may run the host: no, Windows blocked
powershell.exe (...): AppLocker or a software restriction policy stops
it`.

**Cause.** AppLocker or a software restriction policy stops
`powershell.exe` from starting.

**Fix.** As above: an allow rule from your IT team, or Web GUI and Fiori.

### PowerShell host

**Symptom.** `✗ PowerShell host: <error>`, with the step `→ Allow Windows
PowerShell 5.1 (powershell.exe) to run: the server talks to SAP GUI through
it.`

**Cause.** The PowerShell process did not start or did not answer within
30 seconds.

**Fix.** Check that `powershell.exe` runs for your Windows user (open it
from the Start menu). The server looks for it under `%SystemRoot%\System32\WindowsPowerShell\v1.0`.

### SAP GUI's message boxes can be read

**Symptom.** `✗ SAP GUI's message boxes can be read: no (...), so a
connection SAP dropped is not seen, and screens are read more slowly`.

**Cause.** SAP GUI says that SAP dropped the connection only in a Windows
message box. The server reads these boxes, and SAP GUI's screens, with a
little C# that PowerShell compiles on first use (`Add-Type`), and that did
not compile. Screens are then read the slower way, with the same result.

**Fix.** Let Windows PowerShell compile it (your IT team, if a policy
stops it). Until then, the server works, but when an action seems to do
nothing, look in SAP GUI for a message.

### SAP GUI is running

**Symptom.** `✗ SAP GUI is running: no`, and the SAP GUI scripting route's
step `→ Start SAP Logon.`

**Cause.** No SAP GUI process was found.

**Fix.** Start SAP Logon and log on. The server never logs on for you.

### Scripting is on in SAP GUI

**Symptom.** `✗ Scripting is on in SAP GUI: no, it is off`, or `no, SAP GUI
offers no scripting object (...)`.

**Cause.** Scripting is switched off in SAP GUI's options, possibly for the
whole machine by an administrator. Or SAP GUI runs as another Windows user,
in another desktop session, or as administrator, so the server cannot reach
its scripting object.

**Fix.** In SAP Logon > Options > Accessibility & Scripting > Scripting,
tick *Enable scripting*, then restart SAP Logon. Run the server as the same
Windows user, in the same desktop session as SAP GUI, not as administrator.
When `doctor` says the setting is "set machine-wide by an administrator",
ask your IT team.

### Scripting is allowed on the SAP system

**Symptom.** `✗ Scripting is allowed on the SAP system: no, scripting sees
no session on <connection>`. Or `no SAP system is logged on`.

**Cause.** The SAP system does not allow scripting: profile parameter
`sapgui/user_scripting` is not `TRUE`. Test and QA systems often allow it;
production systems often do not. Or no system is logged on yet.

**Fix.** Ask your SAP basis team to set `sapgui/user_scripting = TRUE`
(transaction RZ11, and in the default profile to keep it), then log on
again. If scripting must stay off, use Web GUI in Chrome, which needs none.
The [network reader](guides/network-reader.md) is for systems where scripting
is not available; agree it with your SAP Basis and security teams first. If
no system is logged on, log on in SAP Logon.

### Reads on threads share SAP GUI's engine

**Symptom.** `✗ Reads on threads share SAP GUI's engine: no (...): each
asks SAP GUI again, and a SAP system that forces the scripting notice makes
SAP GUI ask you each time`.

**Cause.** The server asks SAP GUI for its scripting engine once and keeps
it. It reads each session on a thread of its own, so that a session stopped
in the ABAP Debugger cannot hold the server up, and those threads share the
engine through COM's Global Interface Table. Here that did not work: most
often PowerShell may not compile the small C# class it needs (`Add-Type`).
The server then works as before, and each read thread asks SAP GUI again.
That matters when SAP GUI asks you on each attach: with "Notify when a
script attaches to SAP GUI" ticked (next entry), or on a system that forces
that notice.

**Fix.** Let Windows PowerShell compile C# (your IT team, if a policy
stops it). For another reason, report the line.

### Notice "a script is attaching" is off / "a script opens a connection" is off

**Symptom.** `✗ Notice "a script is attaching" is off: no, it is on (SAP
GUI's default), so SAP GUI asks for a click each time`. (The same for "a
script opens a connection".)

**Cause.** SAP GUI asks you to confirm each time a script attaches or opens
a connection. The server would wait on that dialog.

**Fix.** In SAP Logon > Options > Accessibility & Scripting > Scripting,
untick *Notify when a script attaches to SAP GUI* and *Notify when a script
opens a connection*.

A SAP system can force the first notice: with the profile parameter
`sapgui/user_scripting_force_notification = TRUE`, the notice is always
shown, whatever the options above say, and `doctor` cannot see that
parameter. SAP GUI then asks whether to allow scripting when the agent
first works in SAP GUI, and again whenever the server starts a PowerShell
process ([SAP GUI for Windows](guides/sap-gui-windows.md) lists when).
Answer it in SAP GUI. To stop it, ask your SAP basis team to set the
parameter to `FALSE` (in RZ11, and in the default profile to keep it).

### SAP GUI for Windows: needs Windows

**Symptom.** `✗ SAP GUI for Windows: needs Windows`. Or, without
`SAP_SURFACES=sapgui`, `doctor` lists SAP GUI for Windows as "not checked".

**Cause.** The server runs on macOS or Linux. SAP GUI scripting exists only
on Windows.

**Fix.** Run the server on the Windows machine where SAP GUI is open, or
use Web GUI or Fiori in Chrome, which work everywhere.

## Troubleshooting: the network reader

The network reader runs only with `SAP_GUI_METHOD=diag`; without it the
server reads SAP GUI by scripting, and `doctor` says the network reader is
not started. It is experimental and on hold, and two guard rules do not
hold on it ([Safety model](./concepts/safety.md#the-network-reader-is-opt-in)).

### DIAG router

**Symptom.** `✗ DIAG router: <error>` with `→ Port 3298 is taken by
another program or another user's server: …`

**Cause.** Another program, or another user's server, listens on the
router's port. Servers of the same user share one router and never compete
for it. It matters once a SAP Logon entry is routed to `127.0.0.1:3298`:
SAP GUI's traffic, logon included, then goes to that program.

**Fix.** Set `SAP_DIAG_PORT` to a free port, and use that port in the SAP
Logon entry before you log on.

### DIAG router: the shared router is not running

**Symptom.** `✗ DIAG router: the shared router is not running: ...`.

**Cause.** The router process could not start (it runs as a background
process of its own).

**Fix.** Run `npx -y sap-ui-automation diag-router run` in a terminal to
see why, and read its log (the path is in the message). As a workaround,
`SAP_DIAG_ROUTER=process` runs the router inside the server; its logons
then end with the server.

### SAP GUI connections: none through the router yet

**Symptom.** `✗ SAP GUI connections: none through the router yet`.

**Cause.** No SAP GUI connection goes through the DIAG router. The
connection entry does not name it, or you logged on before the router was
running (it starts with the first server that has `SAP_GUI_METHOD=diag`,
or with `sap-ui-automation diag-router start`).

**Fix.** In SAP Logon, edit the connection entry: put
`/H/127.0.0.1/S/3298` (or your `SAP_DIAG_PORT`) at the start of its
SAProuter string, before your company's router if there is one. Start the
server (or the router) first, then log on again. Connections encrypted with
SNC cannot be read.

### SAP GUI connections to read

**Symptom.** `✗ SAP GUI connections to read: connection N ...: more than 64
MB of traffic since its logon`.

**Cause.** The router keeps the last 64 MB of each connection for readers
that attach later. A reader needs a connection from its logon on, so a
server started after that much traffic cannot read it. Servers attached
before go on reading it.

**Fix.** Log on again in SAP GUI.

### DIAG decoding: SNC

**Symptom.** `✗ DIAG decoding: ...` with `→ The connection is encrypted
with SNC, which the DIAG method cannot read (not supported).`

**Cause.** The connection uses SNC encryption.

**Fix.** Use a connection entry without SNC, or another method (scripting,
Web GUI, Fiori). Bytes lost on the connection and notes on what was not
read are listed on this line too; they do not fail the check.

### DIAG router messages

**Symptom.** `✗ DIAG router messages: ...` (at most the last five).

**Cause.** A route was refused (the connection entry's SAProuter string
does not lead on from this router), or the capture folder
(`SAP_DIAG_CAPTURE`) cannot be written. The same messages go to the
router's log and to the log (stderr) of each server reading through it.

**Fix.** Check the SAProuter string of the connection entry, or the
capture folder. SAP GUI's connection is kept even when the reader fails.

## Troubleshooting: Chrome, Web GUI and Fiori

Which checks `doctor` runs depends on the browser mode (`SAP_BROWSER`):
see [Choose a browser mode](guides/chrome.md#choose-a-browser-mode).

### Chrome: No Chrome or Edge was found

**Symptom.** `✗ Chrome: No Chrome or Edge was found on this machine`
(the default mode, `launch`).

**Cause.** The server starts a browser itself and found none in the usual
places. It looks for Google Chrome, then Microsoft Edge, then Chromium,
then Brave.

**Fix.** Install Google Chrome or Microsoft Edge, or set `SAP_CHROME_PATH`
to the program file of a Chromium-based browser. To use a browser that
already runs instead, set `SAP_BROWSER=attach` or `SAP_BROWSER=extension`.

### Chrome ended at once and opened no window

**Symptom.** `Google Chrome ended at once ... and opened no window` (or
`Microsoft Edge ended at once ...`) from `browser`, `sessions` or the agent.
After it, the message quotes what the browser said when it stopped.

**Cause.** Chrome could not start. The usual reasons:

- `No usable sandbox!`: Ubuntu 23.10 and later (AppArmor) do not let
  Chrome for Testing, and some Chromium builds, start their sandbox.
- `Running as root without --no-sandbox`: the server runs as root.
- `error while loading shared libraries`: a browser that was only
  unpacked (Chrome for Testing, a copied Chromium) lacks a system library.
- No screen: a server or a container without a desktop.

**Fix.**

- **No usable sandbox:** install Google Chrome from
  [google.com/chrome](https://www.google.com/chrome/). Its `.deb` package
  brings the AppArmor profile it needs. Then unset `SAP_CHROME_PATH`.
- **Root:** run the server as a normal user.
- For the sandbox or root, in a container only (or a CI machine you throw
  away): set `SAP_CHROME_ARGS=--no-sandbox`.
- **Missing library:** install Google Chrome's package, which brings what
  it needs, or the browser's own dependencies. In a container, use the
  image `ghcr.io/didroai/sap-ui-mcp` ([Docker](guides/docker.md)).
- **No screen:** set `SAP_CHROME_HEADLESS=on` and `SAP_CHROME_INSPECT`.
  Chromium then runs headless, and you log on through `chrome://inspect`
  ([Docker](guides/docker.md#log-on)).
- If the message quotes nothing, run the command it prints to see the
  browser's own error.

### Chrome extension: no extension connected

**Symptom.** `✗ Chrome extension: no SAP UI MCP extension
connected to port 47823 within 35 s` (`SAP_BROWSER=extension`).

**Cause.** The extension is not installed or not paired, or no browser is
running. On macOS and Windows the server starts the browser the extension
last connected from (else Chrome, else Edge) when the agent opens a system;
on Linux it does not.

**Fix.** [Install the extension](guides/chrome.md#install-the-extension),
open Chrome or Edge, click the extension's icon and **Pair**, then run `doctor`
again. If the side panel shows another port, set `SAP_EXTENSION_PORT` to
it.

### Chrome extension: connected to another copy of sap-ui-automation

**Symptom.** `✗ Chrome extension: the SAP UI MCP extension is connected to
another copy of sap-ui-automation (port 47823), not to this one (port
47824)`, or the same from the agent.

**Cause.** The agent app runs more than one copy of the server (the Claude
desktop app runs one for the chat and one for its agent panel), each on its
own port, and the extension is older than 0.6.0: it connects to one copy
only, often not the one the chat uses.

**Fix.** Update the extension to 0.6.0 or later: it connects to every copy.
Chrome updates the store's copy by itself; for an unpacked copy, run
`npx -y sap-ui-automation@latest extension install` and reload it in
`chrome://extensions`. Until then, in the extension's side panel,
**Settings** > **Use a fixed port** with the agent's copy's port (the second
one in the agent's message) moves the extension to that copy, away from the
other one. Clear that field after the update. From `doctor`, which runs a
copy of its own for a few seconds, the message only means the extension is
with your agent app: close the app first to check it with `doctor`.

### Chrome extension: a tab is held by another copy

**Symptom.** `sap_sessions` says `1 SAP tab is held by another copy of
sap-ui-automation (port 47823)`.

**Cause.** Another copy of the server (another chat, the agent panel, or
another agent app) drives that tab: a tab belongs to one copy until that
copy stops.

**Fix.** Let the agent call `sap_logon`: it logs on in a tab of this chat's
own (with `newSession: true`, a window of its own). Or click **Reconnect** in
the extension's side panel (**Settings**, under **Use a fixed port**): every
copy lets go of its tabs, and the next one to ask takes them.

### Chrome: no Chrome with remote debugging allowed

**Symptom.** `✗ Chrome: no Chrome with remote debugging allowed is running
(looked for Chrome, Chrome Beta, Edge, Edge Beta, Chromium and Brave)`.

**Cause.** With `SAP_BROWSER=attach`, the server attaches to the Chrome you
use, once you allow it. Remote debugging is not allowed yet, or Chrome is
older than 144.

**Fix.** In Chrome 144 or later, open `chrome://inspect/#remote-debugging`
(in Edge: `edge://inspect/#remote-debugging`) and tick *Allow remote
debugging for this browser instance*. Run `doctor` again and click Allow
when the browser asks.

### Chrome: something listens on 127.0.0.1:9222

**Symptom.** `✗ Chrome: something listens on 127.0.0.1:9222, but no Chrome
has written its DevToolsActivePort file`.

**Cause.** A browser listens on port 9222, but the server cannot tell it is
your Chrome. It does not attach to port 9222 by itself: a browser there may
belong to another tool.

**Fix.** If it is your Chrome, quit it completely and open it again. If it
is a Chrome you started for testing, name it:
`SAP_CHROME_CDP=http://127.0.0.1:9222`.

### Chrome: macOS does not let this app read DevToolsActivePort

**Symptom.** `✗ Chrome: Chrome allows remote debugging, but macOS does not
let this app read Chrome's DevToolsActivePort file (privacy protection)`.

**Cause.** macOS privacy protection stops the app that runs the server from
reading Chrome's profile folder.

**Fix.** In System Settings > Privacy & Security > Full Disk Access, give
access to the app that runs the server (Terminal or iTerm for `doctor`;
Claude, Codex or your editor for the MCP server). Restart that app, then
run `doctor` again.

### Chrome: no Chrome answers at SAP_CHROME_CDP

**Symptom.** `✗ Chrome: No Chrome answers at SAP_CHROME_CDP=...`, or
`SAP_CHROME_CDP must be an http or ws URL`.

**Cause.** `SAP_CHROME_CDP` names an endpoint where no Chrome listens, or
the value is not a URL.

**Fix.** Check that this Chrome runs with `--remote-debugging-port` and
`--user-data-dir` (since Chrome 136 the port opens only with both), or
unset `SAP_CHROME_CDP` to use the browser mode `SAP_BROWSER` names.

### Fiori tabs

**Symptom.** `✗ Fiori tabs: <error>`.

**Cause.** Reading the tabs failed after Chrome was reached.

**Fix.** Read the error; reload the launchpad tab and run `doctor` again.

### No Web GUI, Fiori or Web Dynpro tab found

**Symptom.** `✓ Web GUI: no Web GUI tab open`, `✓ Fiori tabs: no Fiori
tab now` or `✓ Web Dynpro tabs: no Web Dynpro tab now`. Not a failure, but
`sap_sessions` finds nothing.

**Cause.** A tab counts as Web GUI when its address contains
`/sap/bc/gui/sap/its/webgui` or the page holds Web GUI's controls; as Fiori
when SAPUI5 runs in it and it is a launchpad; as Web Dynpro when its address
contains `/sap/bc/webdynpro/` or the page holds Web Dynpro's controls. With
`SAP_ALLOW_ORIGINS`, only those origins are looked at.

**Fix.** Open the tab and log on. Check `SAP_ALLOW_ORIGINS`.

### The agent does not list the sap-ui-automation tools

**Symptom.** `doctor` ends with `Ready.` (a route has read your SAP
screen), but the agent has no `sap_` tools.

**Fix.** Run `sap-ui-automation setup`, then restart the agent. See
[Install in your client](getting-started/installation.md).

## Common questions

### Does it work on a Mac or on Linux?

Web GUI, Fiori and Web Dynpro, yes: they run in Chrome or Edge on Windows,
macOS and Linux, in all three browser modes. SAP GUI for Windows needs
Windows. SAP GUI for Java (macOS, Linux) has no scripting and is not
supported: on a Mac, use Web GUI, Fiori or Web Dynpro.

### Does it work with SAP GUI for Java?

No. SAP GUI for Java has no scripting interface the server can use.

### Does it work with SNC-encrypted connections?

With SAP GUI scripting, yes: scripting works inside SAP GUI, after
decryption. With the network reader, no: it reads
the traffic, and cannot read SNC-encrypted connections.

### Does it work with Microsoft Edge?

Yes, in all three modes; it is less tested than Chrome. Edge is built on
Chromium, and the server reaches it the same way. The default mode starts
Google Chrome, or Edge when Chrome is not installed (`SAP_CHROME_PATH`
picks another). `attach` finds Edge after Chrome; its switch is at
`edge://inspect/#remote-debugging`. The extension installs in Edge from
the Chrome Web Store, once **Allow extensions from other stores** is on at
`edge://extensions`. Chromium and Brave work the same way. Firefox and
Safari are not supported.

### Does it log on?

The server does not. It never logs on, never stores a password, never
types into a password field, and refuses every action on a logon screen.
It works in sessions you have opened, as you, under your SAP
authorisations. With the Chrome extension (`SAP_BROWSER=extension`), the
extension can log on to a system you registered in it, with the password
it keeps in your keychain; the server and the agent never see that
password ([Chrome](guides/chrome.md#use-your-everyday-chrome-with-the-extension)). The exported Playwright
spec is the one thing that logs on, from `SAP_USER` and `SAP_PASSWORD`: it
is a file you run yourself, not the server.

### Where is my data sent?

The server sends nothing to its authors or to any third party, and has no
telemetry. It answers the MCP client over stdio (or over Streamable HTTP on
`127.0.0.1` with `serve --http`); the
client sends the answers (screen text, screenshots) to the model provider
you configured. Details: [Security and data handling](security.md).

### Can the agent save or post documents?

Yes, by default (`SAP_WRITE=on`), as far as your SAP authorisations allow.
Your MCP client's own approval of each `sap_act` call is the only question
before a write. With `SAP_WRITE=off` every action that may write is refused
(read-only). The rule fails closed, so some harmless buttons are refused
too under `off` (for example "Continue" on a popup the server does not
know as safe). SAP itself still saves some settings of your user during a
read, such as the Workbench's "Last Object Selected" list or, in SE24
and SE80, the ABAP Workbench settings with user parameter SCL
([Settings SAP saves by itself](concepts/safety.md#settings-sap-saves-by-itself)).
For read-only work on production, use an SAP user with display
authorisations only. See [Safety model](concepts/safety.md).

### Web GUI is slow in a background tab

Chrome draws a tab that is not in front about once a second, and hands it
clicks and keys just as slowly. The server notices and waits longer: two to
three seconds per action instead of one. It works, but a tab in front, or a
window of its own, is faster.

### An action timed out, or SAP is still working

An action waits for SAP's answer, not a fixed time: up to 180 seconds on
SAP GUI scripting and Web GUI, 60 seconds with the network reader. Then it
says that SAP is still working; look again with `sap_look` before the next
action. A long step can be given more time with `"timeout"` in seconds, up
to 600:

```json
{"do": "key", "key": 8, "timeout": 300}
```

If the connection to SAP drops, the action says so and that nothing was
sent; a Web GUI page then needs a reload, and SAP GUI a new logon (its
message box is named in the view and in `sap_sessions`). A session that timed out shows as a `WINDOW
browser` with a note.

### SAP GUI did not answer within 60 s

A read waits up to 60 seconds for SAP GUI, an action up to 180 (or its
`timeout`, up to 600). When SAP GUI does not answer in that time, the
server stops its PowerShell process, then reads the dialog boxes SAP GUI
shows, with Windows' own calls, and names them in the answer. One of them
may be what SAP GUI waits on: answer it in SAP GUI, then let the agent go
on. After an action, look (`sap_look`) before sending it again: it may
have reached SAP. When a box looks like SAP GUI's scripting notice, the
next call attaches again and SAP GUI asks once more: answer that one in
time (see [Notice "a script is
attaching"](#notice-a-script-is-attaching-is-off-a-script-opens-a-connection-is-off)).
With no dialog box open, a step may still be running: look again in a
while. `sap_screenshot` does not help here: it goes through SAP GUI
scripting too.

### A session is stopped in the ABAP Debugger

When a step reaches a breakpoint (yours, or after `/h`), SAP GUI answers
no scripting call about that session until the debugger lets it go. The
action says where it stopped and which session is the debugger, and
`sap_sessions` marks the stopped session. The agent reads the debugger
with `sap_look` on its session, and on its own stop may step: F5 to F8,
Debugger > Exit (Application continues running), tabs, scrolling, a
variable name to display. Changing values, jumps, breakpoints and scripts
are refused. A stop is the agent's only while it stays where the agent's
step left it and the server saw it within 60 seconds; otherwise it is yours.
With `SAP_WRITE=off` a non-exclusive debugger (the classic one, or no
"(Exclusive)" in its title) is only read (no step, tab or scroll), and
`/h` is refused. After F8
runs to the end, the idle debugger window stays open until the debugged
session leaves its transaction (`/n`).

In Web GUI and on the DIAG method (network reader) the agent only reads a
debugger screen (new or classic), with writes on or off, and does not step
it; you do. Not every system stops Web GUI in the debugger after `/h`: if
the next step answers as usual, it did not.

### Why was an id refused?

An id that names several controls is refused with the list of them; the
server does not pick one. An id that is not on the screen is refused, and
if the screen is not the one the agent saw last, the answer holds the
screen it is on. See [Ids and handles](concepts/ids.md).

### Can I see SE80's object tree or other HTML panels in SAP GUI?

Not as text: scripting cannot reach HTML panels inside SAP GUI. Use
`sap_screenshot` to see them.

### Which logon languages does the guard know?

Words that may write (Save, Post, Delete...) are known in English, German,
French, Spanish, Portuguese, Italian and Dutch. Words known to be safe are
known in English, German, French and Spanish. In another logon language
only ids, keys and function codes count as safe, so more actions count as
writes.

### A replay fails on a step that writes

Under `SAP_WRITE=off` a step that may write is refused, and the replay
fails there. It needs `SAP_WRITE=on`, the default. See
[Recording and replay](guides/record-replay.md).

### Where can I share an idea or feedback?

In [GitHub Discussions](https://github.com/DidroAI/sap-ui-mcp/discussions). For a
bug or a feature request, [open an issue](https://github.com/DidroAI/sap-ui-mcp/issues/new/choose).
Leave real SAP data out of both.
