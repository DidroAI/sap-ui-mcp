# Privacy policy: SAP UI MCP

*Last updated: 6 December 2026*

SAP UI MCP ("the extension") is the Chrome extension of
sap-ui-automation, an open-source program by Didro. It lets an AI agent that
runs on your own computer open and work in the SAP systems you register.

## What it handles, and where it stays

| Data | Where it is kept | Who gets it |
| --- | --- | --- |
| The SAP systems you register: name, address, client, language, user | `chrome.storage.local` of your Chrome profile, on this computer | The sap-ui-automation process on this computer (127.0.0.1), which your agent uses |
| SAP passwords you save | Your operating system's keychain, through the extension's helper (macOS Keychain, the Secret Service on Linux, Windows DPAPI) | SAP's logon page only: the extension types it there. Never the server, the agent, Chrome sync or a log |
| The content of the shared tabs (pages of your registered SAP systems) | Not stored by the extension | The sap-ui-automation process on this computer, over an encrypted local connection, while you have not stopped sharing |
| The pairing code | `chrome.storage.local` and a file readable only by you | The extension and the server on this computer |
| What the agent did in SAP (transaction, field label, value typed, at most 80 characters each) and who the agent is, as the local server reports them | In `chrome.storage.session`, the last 80 steps, until you click Clear or Chrome closes | Shown in the side panel only; sent nowhere |
| What you do in SAP while you record (user activity): the transaction, the fields you fill in and their values, the buttons and keys you press, the screens before and after | Only while a recording is on: it starts when you press **Start recording** in the side panel or when your agent starts one. **REC** on the toolbar icon shows it while it runs; **Stop recording** ends it at any time. Your organization can turn both off (policy `recordingDisabled`). Only in tabs of your registered systems. In a Fiori tab the sap-ui-automation process reads them from listeners it puts in the page while the recording runs, and takes them off at Stop. Never a password field: a value typed there is not written. Saved by the sap-ui-automation process as a file in your recordings folder on this computer | The sap-ui-automation process on this computer (127.0.0.1). The extension keeps only the recording's name and step count, in `chrome.storage.session`. Nothing leaves your computer |
| SAP's answer to the last logon (e.g. "password is not correct", at most 300 characters, never the password) | With the system in `chrome.storage.local`, until the next good logon or until you edit the system | Shown in the side panel; the server is told only its kind (`wrong_password`, `user_locked`, `password_change`, `multiple_logon`, `identity_provider`, `page_changed`, `sap_error`, `unreachable`, `timeout`, `refused`) |
| Passwords saved by version 0.2 without the helper | `chrome.storage.local`, in clear | Moved to the keychain and deleted from Chrome as soon as the helper is installed |
| Which tabs are shared or held back (tab ids) | `chrome.storage.session` (gone when Chrome closes) | Nobody |
| Chrome's version (user agent) and the extension's version | Not stored | The server on this computer, when it connects |
| For each system: whether a tab of it is open, and the kind of SAP's last answer | Not stored | The server on this computer (`sap_systems`) |

The extension sends nothing to Didro or any other third party. It has no
analytics, no telemetry, no advertising and no remote code. Its only network
connections are to `127.0.0.1` (the local server) and, through your tabs, to
the SAP systems you registered.

What your agent then does with SAP data is between you and the agent you
chose (for example, a cloud AI model reading the screens it works in): see
that agent's own privacy terms. The extension only lets it reach the tabs of
your registered systems, and never a password.

## Limited use

The use of information received from Chrome APIs adheres to the Chrome Web
Store User Data Policy, including the Limited Use requirements. Data is used
only to provide the extension's single purpose (letting your local agent open,
log on to and work in your registered SAP systems), is not sold, not
transferred to third parties, not used for advertising, credit or lending, and
not read by humans.

## Your control

- Remove a system in the side panel and its saved password is deleted.
- Nothing you do is recorded unless a recording is on. It starts when you
  press **Start recording**, or when your agent starts one. The toolbar
  icon shows **REC** while a recording is on, whoever started it; **Stop
  recording** ends it at any time, also under the policy below. Delete a
  recording by deleting its file. Your organization can turn recording
  off for you and your agent alike (policy `recordingDisabled`).
- **Cancel** on Chrome's "started debugging this browser" bar stops all access by the agent at once, until you click **Share again** in the side panel.
- `npx -y sap-ui-automation extension uninstall` deletes the helper and every
  password the extension saved; then remove the extension in
  `chrome://extensions`. The pairing code stays, for the server; delete the
  `sap-ui-automation` settings folder too if you remove the server.

## Contact

Questions: open an issue at https://github.com/DidroAI/sap-ui-mcp/issues.
