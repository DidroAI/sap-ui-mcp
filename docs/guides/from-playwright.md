---
title: "From Playwright to SAP UI MCP: move SAP tests, keep what works"
description: "For teams that test SAP with Playwright: what maps to sap-ui-automation's test runner and SDK, a test before and after, what stays Playwright, and a prompt that has a coding agent migrate a suite with writes off."
---

# Coming from Playwright

This page is for teams that test or automate SAP screens with Playwright
Test. The test runner of this package is shaped like Playwright Test:
`test`, `expect`, a config file, projects, reporters, traces. What changes
is what a test talks to. A Playwright test drives a browser page; a
`*.sap.ts` test drives an SAP session, by SAP's own ids, through the
[guard](../concepts/safety.md).

What you get by moving a test:

- **SAP ids, not DOM selectors.** `sap.field("VBAK-VBELN")` is the order
  field on Web GUI and on SAP GUI for Windows alike
  ([Ids and handles](../concepts/ids.md)).
- **No waits to write.** Each action ends when SAP has answered it.
- **Writes off.** With `write: "off"`, a step that may save throws
  `Refused` instead of running.
- **SAP GUI for Windows**, which no browser tool can drive.
- **Lock files:** a run fails with `Drift` where SAP shows another screen
  than on the runs that passed ([Lock files](sdk-tests.md#lock-files)).

What you give up is listed under [No equivalent](#no-equivalent). Read
that first if your suite logs on, mocks the network or compares
screenshots.

## Install

| Playwright | Here |
| --- | --- |
| `npm install --save-dev @playwright/test` | `npm install --save-dev sap-ui-automation` |
| `npx playwright install` (downloads browsers) | nothing to download: it uses your Google Chrome (or Edge), or SAP GUI for Windows |
| `npm init playwright` | `npx sap-ui-automation init`: `sap.config.ts`, `sap-tests/example.sap.ts`, agent skills, MCP clients |
| `npx playwright init-agents` (planner, generator, healer) | `npx sap-ui-automation install --skills`, or `setup`: the [test agents](test-agents.md) |

```sh
npm install --save-dev sap-ui-automation
npx sap-ui-automation init
npx sap-ui-automation doctor     # until it says Ready.
npx sap-ui-automation sessions   # the SAP sessions a test can attach to
```

Node.js 22.18 or later runs the TypeScript tests as they are.

## The config

`playwright.config.ts` becomes `sap.config.ts`. Fields with the same name
mean the same thing.

| `playwright.config.ts` | `sap.config.ts` |
| --- | --- |
| `testDir`, `testMatch`, `timeout`, `retries`, `outputDir` | the same. `testMatch` defaults to `**/*.sap.{ts,js,mjs}`, `outputDir` to `sap-results`. A run that may have written to SAP is not retried |
| `expect: { timeout }` | `expectTimeout` (default 5000 ms) |
| `reporter` | the same: `list`, `junit`, `json`, `html` |
| `projects: [{ name, use }]` | the same. A project picks a surface or a system, not a browser |
| `workers`, `fullyParallel` | `workers` is always 1: one SAP session is one user's screen |
| `use: { baseURL, browserName, headless, viewport, ... }` | `use: { surface, system, session, write, allowTcodes, blockTcodes, screenshots, lock }` |
| browser settings | environment variables: `SAP_BROWSER`, `SAP_CHROME_CDP`, `SAP_CHROME_HEADLESS` ([Configuration](../reference/configuration.md)) |
| `webServer`, `globalSetup`, `globalTeardown` | none |

```ts
import { defineConfig } from "sap-ui-automation/test";

export default defineConfig({
  testDir: "sap-tests",
  timeout: 60_000,
  expectTimeout: 10_000,
  retries: 1,
  reporter: ["list", ["junit", { outputFile: "sap-results/junit.xml" }]],
  use: { system: "QAS/100", write: "off", screenshots: true },
  projects: [
    { name: "webgui", use: { surface: "webgui" } },
    { name: "sapgui", use: { surface: "sapgui" } },
  ],
});
```

Every field: [defineConfig](../reference/test-runner.md#defineconfig).

## Tests and fixtures

| Playwright Test | Here |
| --- | --- |
| `import { test, expect } from "@playwright/test"` | `import { expect, test } from "sap-ui-automation/test"` |
| `test`, `test.describe`, `test.only`, `test.skip`, `test.beforeEach`, `test.afterEach`, `test.use`, `test.setTimeout`, `test.info()` | the same |
| `test.describe.serial` | the same, but a retry runs only the failing test, and none once a test of the group may have written. Values pass with `output(name, value)` and `input(name)` ([Chains](../reference/test-runner.md#chains)) |
| `test.step(name, fn)` | `sap.step(name, fn)`: the name goes into the trace and into errors |
| `{ page }` | `{ sap }`: the session the test drives |
| `testInfo` | the `info` fixture, or `test.info()` |
| `test.beforeAll`, `test.afterAll`, `test.extend` (custom fixtures), `test.fixme`, `test.fail`, `test.slow` | none |

A test also gets `input(name)` and `output(name, value)`, for tests that
an agent runs again as [workflows](workflows.md). Every member:
[Test runner](../reference/test-runner.md#test).

## Locators

A Playwright locator finds an element in the page. Here a locator finds an
SAP control by its id, the one `look` prints at the start of each line.
Locators read the screen fresh each time, as Playwright's do.

| Playwright | Here |
| --- | --- |
| `page.getByLabel("Order")`, `page.getByRole("textbox", { name: "Order" })` | `sap.field("VBAK-VBELN")`: the SAP field name, the handle (`ctxtVBAK-VBELN`) or the full id |
| `page.locator("#M0:46:::1:34")`, `[lsdata*="..."]` | the SAP id the control carries: find it with `look` |
| `page.getByRole("button", { name: "Continue" })` | `sap.button("Continue")`, or `sap.press("btn[0]")` |
| rows of a table: `page.locator("tr")` | `sap.grid(id)`: `cell(row, col)`, `rowCount()`, `selectRow(row)`; `row({ VBELN: "4711" })` for a row by its cells |
| the message bar | `sap.status()`: `text()`, `type()` |
| UI5 selectors on Fiori | `sap.field(id)` or `sap.click(id)` with the tail of the UI5 id |
| `frameLocator(...)` | none needed: popups are windows, `wnd[1]` |

Labels are not ids. To find a field by what the user sees, read the screen
once and take the id from the line with that label:

```sh
npx sap-ui-automation look --print          # the compact view
npx sap-ui-automation look --full --print   # every full id
```

## Actions

| Playwright | Here |
| --- | --- |
| `page.goto(url)` | none: a test attaches to a session that is open. Go to a transaction with `sap.okcode("/nVA03")`, to a Fiori app with `sap.open("#SalesOrder-manage")` |
| `fill(value)` | `sap.set(id, value)`, or `sap.field(id).set(value)` |
| `click()` on a button | `sap.press(id)`, `sap.button(label).press()`; on Fiori, `sap.click(id)` |
| `click()` on a tab, a radio button, a menu entry | `sap.select(id)` |
| `click()` on a row | `sap.select(id, { row })`, `sap.grid(id).selectRow(row)` |
| `check()`, `uncheck()` | `sap.check(id)`, `sap.check(id, false)` |
| `selectOption(value)` | `sap.combo(id, key)`: the entry's key or its text |
| `press("Enter")`, `keyboard.press("F8")` | `sap.key("Enter")`, `sap.key(8)`. Key 11 is Save |
| `dblclick()` | `sap.dblclick(id)`; a grid cell: `sap.grid(id).double(row, col)` |
| `focus()`, scrolling | `sap.focus(id)`, `sap.scroll(id, "next")` |
| value help (F4) | `sap.f4(id)` |
| typing into the command field | `sap.okcode("/nVA03")`. `set` on the command field is refused, so a command cannot go round the guard |
| `page.screenshot()` | `sap.screenshot()` |

Every action goes through the guard. With `write: "off"`, an action that
may write (Save, Post, Delete, key 11) throws `Refused`; it did not run.
The full list: [SDK reference](../reference/sdk.md#actions).

## Waiting

Remove the waits. An action ends when SAP has answered it, not after a
fixed time: no `waitForTimeout`, `waitForResponse` or busy-indicator
helpers. A slow step waits up to 180 seconds by default, 60 with the
network reader ([Waiting for SAP](../concepts/actions.md#waiting-for-sap)).

`expect` on a locator or the session retries until it holds, as in
Playwright, for `expectTimeout`. For any other condition,
`sap.waitFor((screen) => ...)` re-reads the screen until it is true (experimental).

## Assertions

| Playwright | Here |
| --- | --- |
| `toHaveValue`, `toBeEmpty`, `toBeEditable`, `toBeVisible`, `toBeChecked` | the same, on `sap.field(id)` |
| `toContainText` on an input | `toContainValue` |
| `toHaveText`, `toContainText` on the message bar | `expect(sap.status())`: `toHaveText`, `toContainText`, `toBeSuccess`, `toBeError`, `toHaveType("W")` |
| `toHaveCount(n)` on rows | `expect(sap.grid(id)).toHaveRowCount(n)` |
| `toHaveTitle`, `toHaveURL` | `expect(sap)`: `toHaveTitle`, `toHaveTransaction("VA03")`, `toBeOnScreen({ program, screen })` |
| a value read from the page | `expect(sap.status()).capture(/Order (\d+)/)`: waits, then returns the number |
| `expect.soft`, `expect.poll`, `toHaveScreenshot`, `toMatchAriaSnapshot` | none. `sap.waitFor` polls |

On a table control, SAP draws empty lines to fill the screen and
`toHaveRowCount` counts them. Check the rows you expect with `cell` or
`toContainText` instead. Every matcher: [expect](../reference/sdk.md#expect).

## Codegen, traces, reports

| Playwright | Here |
| --- | --- |
| `npx playwright codegen` | record a run, then write it as a test: `record start`, the actions, `record stop`, then `export --to sap-ts` or the tidied code (below) |
| trace viewer (`npx playwright show-trace`) | `npx sap-ui-automation show-trace <file> --open`. A failed test keeps a trace in `sap-results/<test>/` (`use: { trace: "always" }` for every test, as `trace: "on"`); `use: { screenshots: true }` adds a PNG per step ([Trace viewer](trace-viewer.md)) |
| `--reporter list,junit,json,html` | the same four. No `dot`, `line`, `github` or `blob` |
| `--project`, `--grep`, `--retries`, `--list`, `--config` | the same flags |
| `--update-snapshots` | `--update-locks`: rewrites lock files, not screenshots |
| `--headed`, `--ui`, `--debug`, `--workers`, `--shard` | none. The session is the one on your screen |

From a run you do by hand, or one an agent did:

```sh
npx sap-ui-automation record start "display order"
npx sap-ui-automation okcode /nVA03
npx sap-ui-automation act set ctxtVBAK-VBELN 12345
npx sap-ui-automation act key 0
npx sap-ui-automation record assert '{"check":"field","id":"ctxtKUAGV-KUNNR","equals":"100001"}'
npx sap-ui-automation record stop
npx sap-ui-automation export sap-tests/display-order.saptest.json --to sap-ts
npx sap-ui-automation record code '{"tidy":true,"name":"display order"}' --print
```

`export --to sap-ts` writes the run step for step; `record code` with
`tidy` gives the test a person would write, without the detours
([Tidy code from a recording](record-replay.md#tidy-code-from-a-recording)).

## Before and after

A Playwright test of the kind many SAP suites have: log on, open VA03,
read an order. It needs Web GUI's DOM, its own waits, and a password.

<!-- typecheck: skip -->
```ts
import { expect, test } from "@playwright/test";
import { logon, settle } from "./sap-helpers"; // the suite's own

test("order 12345 shows its sold-to party", async ({ page }) => {
  await logon(page); // SAP_USER, SAP_PASSWORD
  const okcode = page.locator("#ToolbarOkCode");
  await okcode.fill("/nVA03");
  await okcode.press("Enter");
  await settle(page);
  await page.getByRole("textbox", { name: "Order" }).fill("12345");
  await page.keyboard.press("Enter");
  await settle(page);
  await expect(page.getByRole("textbox", { name: "Sold-To Party" })).toHaveValue("100001");
});
```

The same test here, `sap-tests/va03.sap.ts`. It attaches to the Web GUI
or SAP GUI session you are logged on to, and writes are off:

```ts
import { expect, test } from "sap-ui-automation/test";

test.use({ write: "off" });

test("order 12345 shows its sold-to party", async ({ sap }) => {
  await sap.okcode("/nVA03");
  await sap.set("VBAK-VBELN", "12345");
  await sap.key("Enter");
  await expect(sap).toHaveTitle(/12345/);
  await expect(sap.field("KUAGV-KUNNR")).toHaveValue("100001");
  await expect(sap.status()).not.toBeError();
});
```

```sh
npx sap-ui-automation test --list
SAP_WRITE=off npx sap-ui-automation test sap-tests/va03.sap.ts
```

The first pass writes `sap-tests/va03.sap.lock.json`; commit it. Later
runs fail with `Drift` where SAP lands on another screen.

## What stays Playwright

- **Underneath.** Web GUI and Fiori are driven through Playwright: the
  package depends on `playwright-core` and reaches Chrome over the
  DevTools protocol. You do not write Playwright code for them.
- **Logon.** Neither the server, the SDK nor the runner logs on. A test
  attaches to a session that is open and logged on. A suite that logs on
  by itself keeps that part in Playwright, or uses single sign-on.
- **Everything that is not SAP:** other web pages, network mocking
  (`page.route`), API tests (`request`), visual comparisons, Firefox and
  WebKit, mobile emulation.

### Calling the SDK from a Playwright test

A team can keep its Playwright tests and call the SDK from them.
`connect()` attaches to the SAP tab of the Chrome that Playwright
launched, when that Chrome has a debugging port and `SAP_CHROME_CDP`
names it. Playwright keeps the logon; the SAP steps go through the guard.

In `playwright.config.ts`:

<!-- typecheck: skip -->
```ts
import { defineConfig } from "@playwright/test";

export default defineConfig({
  workers: 1, // one debugging port, one SAP session
  use: { launchOptions: { args: ["--remote-debugging-port=9333"] } },
});
```

In a test:

<!-- typecheck: skip -->
```ts
import { test } from "@playwright/test";
import { connect, expect } from "sap-ui-automation";
import { logon } from "./sap-helpers"; // the suite's own

test("order 12345 shows its sold-to party", async ({ page }) => {
  await logon(page); // Playwright opens Web GUI and logs on
  const sap = await connect({
    surface: "webgui",
    write: "off",
    env: { ...process.env, SAP_CHROME_CDP: "http://127.0.0.1:9333" },
  });
  try {
    await sap.okcode("/nVA03");
    await sap.set("VBAK-VBELN", "12345");
    await sap.key("Enter");
    await expect(sap.field("KUAGV-KUNNR")).toHaveValue("100001");
  } finally {
    await sap.close();
  }
});
```

- Import `expect` from one package per file, or rename one: the SDK's
  `expect` takes SAP locators, Playwright's takes pages and locators.
- `connect` takes the first Web GUI tab of that Chrome; give `session` to
  pick another one.
- The guard covers the `sap` calls only. What the test does with `page`
  runs outside it, writes included.
- Closing `sap` leaves the page open for Playwright.
- `connect` options: [SDK reference](../reference/sdk.md#connect-options).

### Or stay in Playwright

`export --to playwright` writes a recording as a stand-alone
`@playwright/test` spec for Web GUI, with its own logon and helpers
([Playwright export](record-replay.md#playwright)). Such a spec runs
outside the guard and outside `SAP_WRITE`.

## No equivalent

| Playwright | Instead |
| --- | --- |
| `page.goto` and logging on | open the session and log on first; keep a Playwright logon and [call the SDK](#calling-the-sdk-from-a-playwright-test) |
| parallel workers, sharding | one test at a time per SAP session |
| `beforeAll`, `afterAll`, `test.extend` | `beforeEach`, `afterEach`, or plain functions that take `sap` |
| network mocking, API requests | none |
| `toHaveScreenshot`, ARIA snapshots | lock files compare screens by program, screen number, popup and status, not by pixels |
| UI mode, `--debug`, the inspector | `look` shows the screen; `show-trace` shows a run step by step |

## In CI

A CI machine needs an SAP session that is open and logged on: a
self-hosted runner kept logged on, a Chrome with a debugging port
(`SAP_CHROME_CDP`), or SAP GUI on a Windows runner. Pin `SAP_WRITE=off`
and `SAP_ALLOW_SYSTEMS` in the job. See [Running in CI](ci.md).

```sh
npx sap-ui-automation test --reporter list,junit,html
```

## A prompt to migrate a suite

Give this to a coding agent (Claude Code, Codex, Cursor...) in the
repository of your Playwright suite, with an SAP session open and logged on
to a test system. Run `npx sap-ui-automation setup` first so the agent has
the skills.

```text
Migrate our Playwright tests of SAP screens to sap-ui-automation's test runner.
Guide: https://docs.didro.ai/sap-ui-automation/guides/from-playwright.md
(after the install, also node_modules/sap-ui-automation/docs/guides/from-playwright.md)
Writes stay off the whole time: every command runs with SAP_WRITE=off, and
sap.config.ts has use: { write: "off" }. Never change SAP_WRITE.

1. Inventory. List every Playwright test that touches SAP (Web GUI, Fiori,
   or SAP GUI through a wrapper). For each: file, title, transactions or
   apps, what it asserts, whether it saves anything, and helpers it uses
   (logon, waits, custom locators). Put non-SAP tests aside: they stay.
2. Set up. npm install --save-dev sap-ui-automation, then
   npx sap-ui-automation init. Check npx sap-ui-automation doctor says
   Ready. and npx sap-ui-automation sessions lists the session.
3. Map. Take the simplest read-only test. Walk its steps by hand with the
   CLI: okcode, then look --print after each step, and note the SAP id of
   every control the test touches. Use the mapping tables of the guide.
4. Convert that one test to sap-tests/<name>.sap.ts: sap.okcode for
   transactions, sap.set, sap.press, sap.key, sap.select, sap.check,
   sap.combo; expect on sap.field, sap.status(), sap.grid and sap. Remove
   every wait, logon and DOM selector.
5. Run it: SAP_WRITE=off npx sap-ui-automation test sap-tests/<name>.sap.ts
   Compare with the Playwright test on the same data: same values checked,
   same result. If a step fails, open the trace with
   npx sap-ui-automation show-trace <file> --open and fix the step.
6. Then the rest, one test at a time, read-only tests first. A test that
   saves: convert it, run it with writes off, and check it stops with
   Refused at the save and nowhere before. Do not run it with writes on.
   Tell me which tests save; I decide when to run them on a test system.

Selectors that do not map:
- A control `look --full --print` does not show: say so in a
  test.skip("reason") and list it; do not click by coordinates or guess.
- Logon, network mocking, screenshot comparison, non-SAP pages: leave
  them in Playwright and say which tests keep a Playwright part.
- A Playwright test that must keep its logon: use connect() with
  SAP_CHROME_CDP from the Playwright test, as the guide shows.

To verify: npx sap-ui-automation test --list shows every converted test;
a full run with SAP_WRITE=off passes; each converted test checks at least
what its Playwright test checked. Commit the *.sap.ts files and their
*.sap.lock.json. Report a table: Playwright test, new test, status,
what did not map and why.
```

The agent's commands are the ones on this page and in
[CLI for coding agents](cli-for-agents.md). It works in your session:
start it on a test system.
