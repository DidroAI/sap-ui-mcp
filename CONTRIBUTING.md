# Contributing

Thank you for helping. Bug reports, fixes, new screens the view gets wrong,
and words in more logon languages are all welcome.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).
Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## Never put SAP data in an issue or a pull request

Screens, recordings, DIAG captures and logs from a real system hold your
company's data, and DIAG captures can hold a logon. Before you paste a
view or attach a file, replace names, numbers, texts, host names and user
names with made-up ones. Captures of any system are never committed: the
DIAG tests run on synthetic traffic written with `test/surfaces/diag/decoder/build.ts`
(whole screens: `test/surfaces/diag/decoder/scenarios.ts`).

## Set up

You need [Bun](https://bun.sh) 1.4.4 or later (the tests and the lockfile;
CI and the Docker image use 1.4.5) and Node.js 22 or later (the built
server runs on plain Node; CI runs 22 and 24).

```sh
git clone https://github.com/DidroAI/sap-ui-mcp.git
cd sap-ui-mcp
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build
node dist/cli.js --help
```

`bunfig.toml` refuses packages published less than seven days ago. Pin new
dependencies to an exact version at least that old.

The build packages the workflow checker from the pinned TypeScript compiler API,
its ES declarations and license notices. When updating the checker, test a
production npm tarball and the extracted Claude Desktop bundle. Both should
type-check workflow saves offline on plain Node.

## How it fits together

```
MCP client (Claude Code, Codex, Cursor, Joule Work Desktop, ...)
   │  stdio (src/mcp/stdio.ts) or Streamable HTTP on 127.0.0.1 (src/mcp/http.ts)
   ▼
src/mcp/server.ts        the MCP tools: sap_sessions, sap_look, sap_act, sap_screenshot, ...
   │                 every action: normalise (src/guard/action.ts) → assess → guard (src/guard/guard.ts) → act; logged to src/act/ledger.ts
   ▼
src/session/registry.ts  sessions across surfaces, one driver per session, SAP_ALLOW_SYSTEMS
   │
   ▼  Surface / Driver (src/core/types.ts), built from SAP_SURFACES in src/surfaces/index.ts
   ├── sapgui        src/surfaces/sapgui/     ──▶ Windows PowerShell host (src/surfaces/sapgui/ps) ──▶ SAP GUI scripting (COM)
   ├── sapgui, diag  src/surfaces/diag/       ──▶ local SAProuter on 127.0.0.1 ──▶ DIAG decoder (src/surfaces/diag/decoder)
   │                                              and keyboard/mouse input through PowerShell
   ├── webgui        src/surfaces/webgui/     ──▶ Chrome DevTools protocol (src/surfaces/browser, playwright-core)
   ├── webdynpro     src/surfaces/webdynpro/  ──▶ Chrome DevTools protocol (src/surfaces/browser, playwright-core)
   └── fiori         src/surfaces/fiori/      ──▶ Chrome DevTools protocol (src/surfaces/browser, playwright-core)
```

- **The server** (`src/mcp/server.ts`) knows only the types in
  `src/core/types.ts`. It never talks to SAP GUI or Chrome itself. Each tool
  is in a file of its own (`act-tools.ts`, `look-tools.ts`, ...); an action is
  judged and run in `act-engine.ts`, and what the tools share is in
  `server-state.ts`.
- **The registry** (`src/session/registry.ts`) asks every surface for its
  sessions, filters them by `SAP_ALLOW_SYSTEMS`, keeps one driver per
  session, and checks the driver is still on its session each time it is
  used.
- **A surface** finds sessions and opens drivers. **A driver** reads one
  session as text and runs actions on it.
- **The guard** (`src/guard/guard.ts`) decides on every action from the
  surface's own classification (`assess`) and the settings: `SAP_WRITE`,
  the transaction lists, the command field rule, `SAP_ALLOW_LOGOFF`.
- **The view.** Each reader produces the same full format (a header line,
  `WINDOW` lines, then one control per line). `src/view/compact.ts` shortens
  it, `src/core/ids.ts` gives the short handles, `src/view/diff.ts` and
  `src/view/views.ts` decide whether an answer holds the whole screen or
  only what changed.
- **Record and replay** (`src/record/`) sit around `perform` in the server
  and drive the same `Driver` through the same guard.

The `diag` method is not a separate surface name: it is a second
implementation of the `sapgui` surface, chosen with `SAP_GUI_METHOD=diag`
in `surfacesFromEnv`.

## Where things are

| Folder | What |
| --- | --- |
| `src/core/` | what everything needs, with no rule about what SAP does: the `Surface` and `Driver` types, ids, keys, notation, files, the per-session queue |
| `src/mask/` | `SAP_MASK_FIELDS`: which values are hidden in what goes out |
| `src/guard/` | whether an action may run: its normal form (`action.ts`), the commit and safe words, what the surfaces' `assess` functions share (what a popup asks: `popup-questions.ts`), the policy (`guard.ts`) |
| `src/view/` | a screen as text and as facts, on every surface: shortened, compared, searched, read by rows; its controls, grids and buttons; the recording's file format and an action as code |
| `src/session/` | the registry of sessions, SAP's own help, a session that stopped answering |
| `src/act/` | what surrounds an action, for the MCP server, the SDK and a replay alike: batches, late changes, OData reads and the action ledger |
| `src/surfaces/index.ts` | which surfaces run on this machine |
| `src/surfaces/browser/`, `extension/`, `native-host/` | the three browser modes; the Chrome extension (its service worker: `background.js` and `worker/`, a file per topic) and its helper |
| `src/surfaces/sapgui/` | SAP GUI for Windows through scripting; `ps/` is the PowerShell host |
| `src/surfaces/diag/`, `src/surfaces/diag/decoder/` | SAP GUI without scripting: the local SAProuter and input through PowerShell; the DIAG decoder, which works without the rest |
| `src/surfaces/webgui/`, `src/surfaces/webdynpro/`, `src/surfaces/fiori/` | Web GUI, Web Dynpro and Fiori in Chrome; what runs inside the page is in `page/` (Web Dynpro: `page.ts`): each function there is sent to the browser as text, so it uses nothing from outside itself. Web GUI: `reader.ts` reads, `act.ts` acts, with one file for each kind of action in `actions/` |
| `src/record/` | record, replay, repair, export |
| `src/sdk/`, `src/runner/`, `src/trace/` | the SDK, the test runner, the trace page |
| `src/mcp/` | the MCP server: its tools, their answers, and the stdio and local Streamable HTTP transports |
| `src/cli.ts`, `src/cli/` | the command line, `setup` and `doctor` |
| `plugin/` | the Claude Code plugin, listed by `.claude-plugin/marketplace.json`: its manifest, `.mcp.json`, and the skills and test agents that setup and the npm package ship too. A plugin install copies only this folder, so keep a `package.json` out of it |
| `plugin/skills/` | the agent skills (`sap-ui-automation`, `sap-ui-automation-cli`, `sap-ui-automation-setup`, `sap-ui-workflow-authoring`) |
| `plugin/agents/` | the test agents `sap-ui-test-planner`, `sap-ui-test-generator`, `sap-ui-test-healer`: Claude Code subagents (the planner's with a tool list); setup makes each a skill for the other agents |
| `docs/` | the documentation site (VitePress); the markdown also ships in the npm package |
| `examples/` | client configurations, prompts and a recorded test |

Folders build on each other, lowest first; a folder imports only from folders
before it:

```
core < mask < guard, surfaces/browser < view, session < act, trace, the other surfaces < record < sdk < runner < mcp < cli
```

`test/repo/import-cycles.test.ts` holds the exact list for each folder and
checks it, and that nothing imports itself back in a circle. What two folders
need goes into one below both. A surface imports another only where the list
names that pair: Fiori reads and judges the Web GUI and Web Dynpro apps the
launchpad shows in a frame, Web Dynpro uses Web GUI's logon cookie, and the
DIAG method uses the PowerShell host of `sapgui`. A type or an `import()` that
goes the other way is named there too, with its reason.

## Where tests go

`test/` has a folder per module, as `src/` has: `core`, `mask`, `guard`,
`view`, `session`, `act`, `surfaces/browser` (with
`surfaces/browser/extension`), one per surface (`surfaces/sapgui`,
`surfaces/webgui`, `surfaces/webdynpro`, `surfaces/fiori`, `surfaces/diag`
with `surfaces/diag/decoder`), `record`, `sdk`, `runner`, `mcp`, `cli`,
`contract` (one scenario on every method) and `repo` (the docs, CI pins and
packaging against the code). Shared fakes and helpers are in `test/helpers`,
fixture files in `test/fixtures`. Development-only scripts are in
`scripts/dev`, not in `test/`.

- A new test goes into the file of the module and topic it tests, next to
  the tests of the same behaviour: a fix to how Web GUI reads a table goes
  with the Web GUI table tests in `test/surfaces/webgui/`. Never a file per ticket,
  date, release or round of fixes: put the ticket or the date in the test's
  or the describe's name, as in `test("rows past the first page are read (SAP-172)", ...)`.
- `test/repo/layout.test.ts` fails on a test file directly in `test/`, in a
  folder not in its list, or outside `test/` and `scripts/dev`; on any other
  file in the `test/` root than `setup.ts` and `timings.json`; and on a test
  file named after a ticket (`sap97`), an issue number (`-236`), a date
  (`1214`), a version (`0-8-2`), a round (`round2`, `gaps`), a live run
  (`live2`) or as scratch (`scratch`, `zz-`). A new `src/` module that needs
  a folder of its own: add it to `FOLDERS` there and to the list above.
- Dev-only test files (they need a lab, a CDN or captures) go in
  `scripts/dev` and run by path, `bun test scripts/dev/<file>`, never with
  `bun run test`.
- Tests that wait on real time (a page's timers, a timeout of the product)
  run at once with `concurrentTests` from `test/helpers/concurrent.ts`: the
  file then takes as long as its slowest test, not the sum. Each test there
  has state of its own. Leave room in an upper bound on time: under load a
  test takes longer.

Run one folder, or only the tests in it whose name matches:

```sh
bun test ./test/surfaces/webgui
bun test ./test/surfaces/webgui -t "radio"
SAP_TEST_CHROME=/path/to/chrome bun test ./test/surfaces/webdynpro
```

A new, moved or renamed file runs at once; `test/timings.json`, which
orders the files for `--parallel`, catches up at the next release
(`bun run test:timings`, below).

## Run it without an SAP system

The Linux Node 24 check installs the Chromium version pinned by Playwright and runs the browser tests. All CI tests run without a live SAP system or SAP GUI:

| What | How | Needs |
| --- | --- | --- |
| Unit tests: view, ids, diff, guard and the commit rule, registry, server, record and replay, DIAG decoder and router | `bun run test` | nothing |
| Web GUI, Web Dynpro, Fiori and the extension in a browser, on synthetic pages (mostly `test/surfaces/webgui/`, `test/surfaces/webdynpro/`, `test/surfaces/fiori/`, `test/surfaces/browser/`) | `SAP_TEST_CHROME=/path/to/chrome bun run test`; `SAP_TEST_EDGE=/path/to/msedge` also runs the extension's store build in Edge | a Chrome or Chromium binary; skipped without it |
| PowerShell scripts parse, and the SAP GUI host and window tests | part of `bun run test` | Windows; skipped elsewhere |
| The built server, its PowerShell host and COM, against a fake SAP GUI | `bun run build && node test/surfaces/sapgui/e2e.mjs` | Windows |
| The documentation site, and every link between its pages | `bun run docs:build` | nothing |
| A fresh-machine install as the docs say: `--version`, doctor, setup, an MCP handshake, `serve --http`, the browser start; then an MCP handshake with the `.mcpb`, the Docker image (Linux) and the plugin's manifest (`install-smoke.yml` on Linux, macOS and Windows after each release, weekly, and by hand) | `node scripts/install-smoke.mjs --spec sap-ui-automation@latest --chrome /path/to/chrome`; a packed branch: `npm pack`, then `--spec ./sap-ui-automation-<version>.tgz`; `--runner bunx` or `pnpm`; `--mcpb <file.mcpb>`, `--docker <image>`, `--plugin .` (with `--steps none`, those alone) | Node 22 or later and the network; Docker for `--docker`, `claude` for `--plugin`; nothing of yours is used (each step gets a new home folder) |

For the browser tests, any Chrome or Chromium works, for example
Playwright's (`npx playwright install chromium`). On Ubuntu 23.10 and
later, a Chromium that is not installed as a package may refuse to start
without a sandbox profile; the tests then fail to launch it, not on the
code.

Tests start without the shell's `SAP_*` settings (`test/setup.ts`). `SAP_TEST_*` and the
variables that switch on opt-in tests stay: `SAP_GUARD_INVENTORY`, `SAP_GUARD_LABELS`, and with
`SAP_CONTRACT_LAB` set every `SAP_*` (the lab smoke logs on with them).
Bun is bumped by hand, in one PR: the three `bun-version:` pins in `ci.yml`, the one in
`release.yml`, the two in `install-smoke.yml`, the Dockerfile's `oven/bun` tag and `@types/bun` (`test/repo/ci-pins.test.ts` checks
they agree; Dependabot leaves bun and `@types/bun` alone).
`test/timings.json` orders the files for `--parallel`. Refresh it only in the release chore
commit, with `bun run test:timings` on Ubuntu with `SAP_TEST_CHROME` set, never in a feature
PR: two refreshes always conflict. A test file it does not list yet runs anyway.

The fakes:

- `test/helpers/fakes.ts`: a surface and driver in memory, for the server and
  registry tests.
- `test/surfaces/sapgui/`: a fake SAP GUI scripting engine and its fixtures,
  described in [test/surfaces/sapgui/README.md](test/surfaces/sapgui/README.md). The text
  view of each fake screen is held to a golden file in
  `test/surfaces/sapgui/fixtures/expected/`; after a change to the format that is
  meant, write them again with
  `UPDATE_EXPECTED=1 bun test test/surfaces/sapgui/format.test.ts` and review the
  diff.
- `test/helpers/fiori-fixtures.ts` and the synthetic pages of the Web GUI tests:
  hand-written HTML that looks to the reader like the real thing.
- `test/surfaces/diag/decoder/build.ts`: synthetic DIAG bytes, built item by item.
- `test/helpers/record-fakes.ts`, `test/helpers/diag-record-fakes.ts`: sessions that record
  and replay without SAP.

To try the server by hand, point an MCP client at your build
(`node /path/to/dist/cli.js`), or use the
[MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```sh
npx @modelcontextprotocol/inspector node dist/cli.js
```

## With an SAP system

If you have a test system, these scripts check against it. They read a
password from a file and never print it, and they write screen content only
where you tell them to: keep that out of Git.

- `scripts/dev/webgui-logon.ts`, `scripts/dev/fiori-logon.ts`: log a throwaway
  Chrome on to a test system.
- `scripts/dev/soak.ts`: walks a logged-on Web GUI session through about sixty
  read-only steps and reports failures, time and tokens per step.
- `scripts/dev/measure.ts`: counts what each rule of the compact view saves.
- `node test/surfaces/sapgui/e2e.mjs --real`: reads (never acts on) the SAP GUI for
  Windows session that is open.
- `scripts/diag-dev/replay.ts`: replays a DIAG capture
  (`SAP_DIAG_CAPTURE`) through the decoder.
- `scripts/diag-dev/router-lab.ts`: checks the shared DIAG router with real
  processes and writes a report: `synthetic` with a fake SAP (any OS),
  `live` with SAP GUI and a person on the Windows lab machine.

The token counts use the Anthropic `count_tokens` API when
`ANTHROPIC_API_KEY` is set. These development scripts are not part of the
npm package; the server itself makes no such call.

## Good first contributions

- A screen the view reads wrong: a fixture with made-up data and the line
  you expected (see `test/surfaces/sapgui/` or the synthetic Web GUI pages).
- Safe and commit words in another logon language (`src/guard/words.ts`),
  with a test.
- A docs page that was wrong or unclear for your setup. Docs-only changes
  need `bun run docs:build` and `bun run test` (which includes `test/repo/docs*.test.ts`) to pass.

Issues labelled
[good first issue](https://github.com/DidroAI/sap-ui-mcp/labels/good%20first%20issue)
are a place to start.

## Add a surface

A surface is a kind of SAP front end, or a second way to reach one. Open an
issue first ("New surface or transaction"): it is a large change, and worth
agreeing on before you write it.

### 1. Implement the interfaces

Both are in [src/core/types.ts](src/core/types.ts).

`Surface`:

- `name`: a `SurfaceName`.
- `discover()`: the sessions open right now, as `SessionInfo` (id, system,
  client, user, transaction, title, where). It never logs on and never
  opens anything.
- `open(session)`: a `Driver` on one of them.
- `doctor()`: setup checks for `sap-ui-automation doctor`, each with what
  was found and, when not ok, the one thing to change.

`Driver`:

- `refresh()`: fresh header facts (system, client, transaction, title).
  The registry and the guard use them on every call.
- `valid()` (optional): is the driver still on its session?
- `look(options)`: the screen as text (step 2).
- `assess(action)`: read, navigate or commit, **before** the action runs
  (step 4).
- `act(action)`: run the action; a one-line note of what was done, or an
  `ActionError` whose message is meant for the model.
- `screenshot()`, `close()`, and `timing()` (optional).

### 2. The reader and the view

Produce the full view format the other readers produce: the header line
(`TRANSACTION ... PROGRAM ... SCREEN ... SYSTEM ...`), a `WINDOW` line per
window, then one control per line, `<id>  <type>  <label and value>
<state>`. Use SAP scripting ids where the front end has them. Then
`look({ compact: true })` is `compact()` from `src/view/compact.ts` on
that, and handles, diffs and recordings work without more code. For long
controls, give `src/view/rows.ts` a way to scroll and read, so `sap_look`
with `rows` works.

### 3. The action driver

Take the normalised actions of `src/guard/action.ts` (`set`, `press`, `click`,
`key`, `select`, `check`, `combo`, `okcode`, `f4`, `focus`, `dblclick`,
`tree`, `grid`, `toolbar`, `scroll`, `open`). Resolve ids with `resolveId` from
`src/core/ids.ts`: a handle that names several controls, or none, is an
error that lists what the screen holds, never a guess. An action returns
when the front end has finished the round trip to SAP, not after a timer.
Document the subset you support; refuse the rest with what to do instead.

### 4. Guard classification

`assess` must fail closed: anything it does not know to be safe is a
commit. Reuse the words in `src/guard/words.ts` and the logon screen check
there. Refuse password fields and logon screens. Rate an action that ends
sessions or the logon with `closes: true`. The guard in
`src/guard/guard.ts` applies `SAP_WRITE`, the transaction lists and
`SAP_ALLOW_LOGOFF` on top; a surface never decides those itself.

### 5. Registration

1. Add its name to `SurfaceName` in `src/core/types.ts` and to
   `SURFACE_NAMES` in `src/session/registry.ts`.
2. Build it in `surfacesFromEnv` in `src/surfaces/index.ts`, and add it to the
   default list for the platforms it runs on.
3. Add it to the `SAP_SURFACES` help in `src/cli.ts`, and its checks to
   `doctor`.
4. Give its folder, `src/surfaces/<name>/`, a row in `FOLDERS` in
   `test/repo/import-cycles.test.ts`, and `test/surfaces/<name>` one in
   `test/repo/layout.test.ts`.

### 6. Fakes and tests

Test without the real front end: a fake of what the surface talks to (see
`test/surfaces/sapgui/` for SAP GUI, synthetic pages for Web GUI, `test/surfaces/diag/decoder/build.ts`
for DIAG traffic, and `test/helpers/fakes.ts` for a surface in memory). Include:

- golden views of a few typical screens (a form, a table, a popup, a tree);
- tests for `assess` on every kind of control, including the ones that must
  be refused with `SAP_WRITE=off`;
- a record and replay round trip;
- a fixture for the contract suite (below).

#### Add a method fixture to the contract suite

`test/contract/` runs one set of business expectations against every method.
Read [test/contract/README.md](test/contract/README.md) first. To add a method:

1. Write `test/contract/methods/<method>.ts`. It builds the screens of
   `test/contract/scenario.ts` in the form your reader receives them
   (facts, traffic, a page), at each `Place`: `entry`, `display`,
   `filtered` and `popup`. It also answers Enter and the popup's No, as SAP
   would. Its `open` returns your real driver on that fake, and `sent()`
   lists what reached the fake. Its `ids` say how your method names the
   scenario's fields and tables. Put no real SAP data in it.
2. Add `test/contract/<method>.test.ts`. It calls `contract(<fixture>)`, then
   tests the cases only your method has. Skip a fixture that needs
   something missing (a browser) with `skip`, and say why.
3. When an expectation fails, either fix the bug or record why in
   `differences`. Use `differs` for a difference that is by nature or on
   purpose. Use `todo` for a gap left for later. Give each one a `check`
   of what the method does today.
4. Add the fixture to `FIXTURES` in `test/contract/matrix.ts`, then run
   `UPDATE_MATRIX=1 bun test test/contract/matrix.test.ts` and review the
   matrix it writes.

When you fix a wrong answer the product gave, add a named test
(`REG-<method>-<n>`) to `test/contract/regressions.test.ts` unless the fix
already has its own test.

### 7. Docs

A guide page in `docs/guides/`, a line in `docs/concepts/surfaces.md`, its
requirements in the README, and a line in `CHANGELOG.md`.

## Documentation site

The site is [VitePress](https://vitepress.dev) in `docs/`, with its own
`package.json` and lockfile. It loads nothing from other sites (no
analytics, no hosted search, no external fonts), with one exception: the
home page embeds the launch video from `youtube-nocookie.com`.

```sh
bun run docs:dev     # local preview with live reload
bun run docs:build   # what CI builds; fails on a dead link
```

The same markdown files ship in the npm package, so agents can read them
offline. Links between pages are relative and end in `.md`
(`concepts/safety.md`); links to repository files use full GitHub URLs.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org), with the area
in brackets, as in `git log`:

```
feat(webgui): read the totals line of an ALV grid
fix(sapgui-diag): row buttons are writes
docs: say which DIAG actions work and which are refused
test(diag): lost bytes, joins, modes, large messages
```

The subject says what the change does, in plain words. The body, if any,
says why.

## Pull requests

- One change per pull request, with tests.
- `bun run typecheck`, `bun run test` and `bun run build` pass; for docs
  changes, `bun run docs:build` too.
- New or changed behaviour has tests on a fake or a synthetic page. No real
  SAP data, host names or user names anywhere in the diff.
- A change to what the guard allows needs a test that shows the actions that
  must stay refused are still refused.
- Say whether it was checked on a real system, and which surface, SAP release
  and front-end version.
- Docs updated where users see a change, and a line in `CHANGELOG.md`
  under "Unreleased".

The [pull request template](.github/PULL_REQUEST_TEMPLATE.md) holds the same
list.

## Releasing (maintainers)

The npm package is `sap-ui-automation`. Its trusted publisher on npm must
point to GitHub repository `DidroAI/sap-ui-mcp`, workflow `release.yml`,
environment `npm`. A maintainer can check it with
`npm trust list sap-ui-automation` before tagging a release.

1. Set the version in `package.json`, `server.json` (three places: top-level
   `version`, npm package `version`, and OCI `identifier` tag),
   `mcpb/manifest.json`, `plugin/.claude-plugin/plugin.json`, and `SERVER_VERSION`
   (`src/core/version.ts`) and `SDK_VERSION` (`src/sdk/session.ts`); a test checks
   they agree. Move the "Unreleased" changelog entries under it.
2. Merge that to `main`, then tag it there: `git tag v0.2.0 && git push origin v0.2.0`.
3. `release.yml` builds and tests, then waits for approval in the `npm`
   environment. Once approved it publishes to npm through trusted publishing
   (no token: npm trusts this workflow and that environment), creates the
   GitHub release with the `.mcpb`, pushes the multi-arch Docker image to
   `ghcr.io/didroai/sap-ui-mcp` (which must be public for MCP Registry OCI
   validation), and lists the version in the MCP Registry. If the registry step
   fails, run the "MCP Registry" workflow by hand.
