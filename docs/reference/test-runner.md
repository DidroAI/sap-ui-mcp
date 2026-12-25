---
title: "Test runner reference: test, fixtures, sap.config.ts and sap-ui-automation test"
description: "Every part of the sap-ui-automation test runner: test and its hooks, the fixtures a test gets, every config field, every flag of the test command, reporters, lock files and output."
---

# Test runner

The package has a test runner for `*.sap.ts` files. A test file imports `test` and
`expect` from `sap-ui-automation/test`; `sap-ui-automation test` finds the files, runs each
test on an SAP session you have open, and reports. The `sap` a test gets is the SDK's
session: see the [SDK reference](sdk.md). For a walk-through, read
[Writing tests with the SDK](../guides/sdk-tests.md).

```ts
import { expect, test } from "sap-ui-automation/test";

test.use({ system: "DEV/100", write: "off" });

test.describe("display order", () => {
  test.beforeEach(async ({ sap }) => {
    await sap.okcode("/nVA03");
  });

  test("shows the sold-to party of order 12345", async ({ sap }) => {
    await sap.set("ctxtVBAK-VBELN", "12345");
    await sap.key("Enter");
    await expect(sap).toHaveTitle(/Display Standard Order 12345/);
    await expect(sap.field("ctxtKUAGV-KUNNR")).toHaveValue("100001");
  });

  test("refuses an unknown order", { timeout: 30_000 }, async ({ sap, info }) => {
    test.skip(info.project === "fiori", "VA03 is not a Fiori app");
    await sap.set("ctxtVBAK-VBELN", "99999999");
    await sap.key("Enter");
    await expect(sap.status()).toBeError();
  });
});
```

`sap-ui-automation/test` also exports `ExpectError`, the types below, and the runner as a
library (`runTests`, `testCommand`, `configFor`, `findConfig`, `loadConfig`,
`resolveConfig`, `findTestFiles`, `lockKey`, `reporters` and the report writers).
`test`, its fixtures and `sap.config.ts` are stable from 1.0; the runner as a library is
experimental ([What 1.0 keeps stable](sdk.md#what-1-0-keeps-stable)).

Source: [`src/runner/`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/runner/index.ts).

## test

Importing a test file only declares its tests; the runner runs them after, one at a time,
in file order. Calling `test()` outside the runner throws: run the file with
`sap-ui-automation test`.

| Call | Does |
| --- | --- |
| `test(title, fn)` | declares a test. `fn` gets the [fixtures](#fixtures) |
| `test(title, details, fn)` | the same, with `details`: `{ timeout?, use? }` for this test only |
| `test.only(title, [details,] fn)` | when any test or describe is `only`, only those run |
| `test.skip(title, [details,] fn)` | declares a test that is reported as skipped and does not run |
| `test.skip(condition?, reason?)` | inside a test or a `beforeEach` hook: stops the test as skipped when `condition` is true or left out. In a describe body or at the top of a file: skips that group or file |
| `test.describe(title, body)` | groups tests: its title goes into each test's title path, and its hooks and `use` apply to them |
| `test.describe.only(title, body)` | a group that is `only` |
| `test.describe.skip(title, body)` | a group whose tests are skipped |
| `test.describe.serial(title, body)` | a [chain](#chains): its tests pass values on, and the rest does not run after a failure |
| `test.beforeEach(fn)` | runs before each test of this file or describe, with the test's fixtures. Outer ones first |
| `test.afterEach(fn)` | runs after each test of this file or describe, even a failed one; inner ones first. Not after a timeout, and not after a `prepared` test, whose screen is left for the person. An error in it fails a test that passed |
| `test.use(options)` | [`use` options](#use) for the tests of this file or describe, over the config's and the project's |
| `test.setTimeout(ms)` | inside a test: its timeout, counted from its start. Elsewhere: the timeout of this file's or describe's tests |
| `test.info()` | the running test's [`info`](#fixtures). Throws outside a test |

There is no `beforeAll` or `afterAll`. A test's `use` is the config's, then its project's,
then each describe's from the outside in, then its own `details.use`: the last one set
wins. Its timeout is `details.timeout`, else the innermost `test.setTimeout`, else the
config's `timeout`; it covers the hooks.

## Chains

`test.describe.serial(title, body)` runs its tests as one chain, in order. What a test
gives with `output(name, value)` is `input(name)` of the tests after it:

```ts
import { expect, test } from "sap-ui-automation/test";

test.describe.serial("order, then display", () => {
  test("creates an order", { use: { write: "on" } }, async ({ sap, output }) => {
    await sap.okcode("/nVA01");
    // ... fill the order ...
    await sap.save({ acceptWarnings: true });
    output("order", await expect(sap.status()).capture(/Order (\d+)/));
  });

  test("displays it", { use: { write: "off" } }, async ({ sap, input }) => {
    await sap.okcode("/nVA03");
    await sap.set("ctxtVBAK-VBELN", input("order"));
    await sap.key("Enter");
    await expect(sap).toHaveTitle(new RegExp(input("order")));
  });
});
```

- After a test that failed or is `prepared`, the rest of the chain is skipped, and the
  reports say after which test.
- Once any test of the chain has sent an action that may write, no test of the chain is
  retried, not even one that only reads. A changed Fiori draft counts too, and so does a
  change on a Fiori object page open for edit that shows no draft. Before that,
  `retries` runs only the failing test again, not the chain.
- Values are strings, and stay in the chain and the project. `--var order=4711` gives one from
  outside, to run a later test alone with `--grep`.
- A test skipped with `test.skip` does not stop the chain.
- A chain gives no permission to write: under `SAP_WRITE=off` the first test above stops at the save,
  is `prepared`, and the second is skipped.
- In a file with a `@sap-workflow` header, every name given to `output` must be declared in
  its `outputs`, and `sap_workflow_save` takes only declared inputs in `input`: keep a value
  for the next test in a variable of the file.

## Fixtures

A test or hook function gets one object, `{ sap, input, output, info }`.

| Fixture | Type | Meaning |
| --- | --- | --- |
| `sap` | `Sap` | the session the test drives, connected from its `use`, with `expectTimeout` as its timeout, a trace in `info.outputDir`, and its [lock](#lock-files). Closed after the test; the SAP session stays open where it is |
| `input(name)` | `(name: string) => string` | the value the caller gave for `name`: `--var name=value`, or `variables` of `sap_workflow_run`. In a [chain](#chains), also what an earlier test gave. Throws `Missing input "name".` when there is none |
| `output(name, value)` | `(name: string, value: string) => void` | returns a named string to the caller when the test passes. The name must be declared in the file's `@sap-workflow` header, under `outputs`; each name once. In a [chain](#chains) it gives the value to the tests after it, and needs no header |
| `info` | `TestInfo` | about the test that runs, below |

The runner connects to SAP only when the test, or a hook of its file or describes, names
`sap` in its parameters: `async ({ sap }) =>`. A function that takes the fixtures whole also
counts. A test that does not ask runs with no SAP session open; using `sap` there throws:
name it in the test's parameters.

| `info` field | Meaning |
| --- | --- |
| `title` | the test's title |
| `titlePath` | the describe titles, then the test's |
| `file` | the test file's path |
| `project` | the project's name, or `undefined` without projects |
| `retry` | 0 on the first run, 1 on the first retry, and so on |
| `outputDir` | this run's own folder: its trace is written there |
| `timeout` | the test's timeout, in ms |

Outside a chain, `input` and `output` are for saved workflows: a file whose first line is a
`// @sap-workflow` header with its `description`, `inputs`, `verifies` and, optionally,
`outputs`. In such a file every declared input must be given, not empty, and no other:
else the test fails before it connects.

```ts
// @sap-workflow {"description":"Display a sales order","inputs":{"order":"Sales order number"},"outputs":{"soldTo":"Sold-to party of the order"},"verifies":"VA03 shows the order and its sold-to party"}
import { expect, test } from "sap-ui-automation/test";

test("display order", async ({ sap, input, output }) => {
  await sap.okcode("/nVA03");
  await sap.set("ctxtVBAK-VBELN", input("order"));
  await sap.key("Enter");
  const soldTo = sap.field("ctxtKUAGV-KUNNR");
  await expect(soldTo).not.toBeEmpty();
  output("soldTo", await soldTo.value());
});
```

```sh
npx sap-ui-automation test display-order --var order=12345
```

## defineConfig

`defineConfig(config: SapConfig): SapConfig` returns the config as it is: it only gives it
its type. The runner reads `sap.config.ts`, `sap.config.mjs`, `sap.config.js` or
`sap.config.json`, in that order, from the current folder and then each folder above it;
`--config <file>` names one. A module exports the config as its default export. Without a
config file the defaults below apply, in the current folder. Paths in the config are
relative to the folder the config is in.

```ts
import { defineConfig } from "sap-ui-automation/test";

export default defineConfig({
  testDir: "sap-tests",
  timeout: 60_000,
  retries: 1,
  reporter: ["list", ["junit", { outputFile: "sap-results/junit.xml" }]],
  use: { system: "DEV/100", write: "off", screenshots: true },
  projects: [
    { name: "webgui", use: { surface: "webgui" } },
    { name: "sapgui", use: { surface: "sapgui" } },
  ],
});
```

| Field | Default | Meaning |
| --- | --- | --- |
| `testDir` | the config's folder | where test files are looked for. Folders named `node_modules` or starting with `.`, and `outputDir`, are skipped |
| `testMatch` | `**/*.sap.{ts,js,mjs}` | which files are tests: a glob relative to `testDir` (`**`, `*`, `?`, `{a,b}`), a regular expression, or a list of them |
| `timeout` | `60000` | per test, hooks included, in ms |
| `expectTimeout` | `5000` | how long `expect` waits by default, in ms |
| `retries` | `0` | how often a failing test runs again. A test that passes on a retry is flaky. A run that sent an action that may write (Save, Post), or that timed out while SAP was still working on an action, is not run again: a second run could save a second document. Its error says why |
| `workers` | `1` | always 1: tests run one after the other, as one SAP session is one user on one screen. Another value is an error |
| `reporter` | `"list"` | a reporter's name, or a list of names and `[name, { outputFile }]`. See [Reporters](#reporters) |
| `outputDir` | `"sap-results"` | where traces and reports go. See [Output](#output) |
| `use` | none | how each test's `sap` is connected, below |
| `projects` | none | named variants of `use`: each test runs once per project, below |

### use

`UseOptions`: the `connect()` options a config, a project, a describe or a test may set.
Only these reach `connect`; `SAP_ALLOW_SYSTEMS`, `SAP_ALLOW_LOGOFF` and the other settings
come from the environment ([Configuration](configuration.md)).

| Field | Default | Meaning |
| --- | --- | --- |
| `surface` | `SAP_SURFACES`, else every surface this machine can serve | `"sapgui"`, `"webgui"`, `"webdynpro"`, `"fiori"`, or a list |
| `system` | any | `"DEV"` or `"DEV/100"`: the first open session of that system |
| `session` | the first that fits | any session reference `sap_sessions` accepts |
| `write` | `SAP_WRITE`, else `"on"` | actions that may write: `"on"` runs them, `"off"` refuses them (`Refused`). Under `SAP_WRITE=off` they are refused whatever the test says |
| `allowTcodes` | `SAP_ALLOW_TCODES` | the only transactions the test may open or work in; must be within `SAP_ALLOW_TCODES` when that is set |
| `blockTcodes` | `SAP_BLOCK_TCODES` | transactions the test may not open or work in, added to `SAP_BLOCK_TCODES` |
| `screenshots` | `false` | keep a PNG of each step in the trace |
| `trace` | `"on-failure"` | when a test's trace is kept: `"on-failure"` for a run that failed or stopped PREPARED, `"always"` for every run, `"off"` never |
| `reset` | `true` | leave what an earlier test left open, before each test: see [Reset](#reset) |
| `lock` | `"verify"` | `"verify"`, `"write"` or `"off"`: see [Lock files](#lock-files) |

### Reset

Before each test that takes `sap`, and before its hooks, the runner leaves what is open on the session, so
that one broken test does not break the next: it cancels open popups (F12), then sends `/n`
when the session is not on SAP Easy Access or SAP's start screen ("SAP"). **Unsaved input on that
session is dropped.**

- It only cancels popups. It never confirms one, not even a plain information popup, as its Continue
  can carry a save on. Where F12 is off, as in the ALV Details popup, it presses the popup's Cancel,
  Close or Close window toolbar button, but no button of a popup that asks a question. A popup still
  open after that fails the test, with its title and buttons.
- If `/n` does not leave the transaction, such as when SAP asks whether to drop the input, the test fails and does not run.
- Its actions go through the guard, which rates each as with writes off: one that may write is never sent, with
  writes on too, as it would run outside the test. A replay's clean start follows the same rule
  ([recording](../concepts/recording.md)); it also confirms a plain information popup, but only a Continue the guard
  rates no write.
- After a `prepared` test the run sends nothing more on its session: no reset, no later test
  that may use that session (another surface, system or client does not), no afterEach hook.
  Those tests are `skipped`, with the reason `not run: "<title>" is PREPARED and its screen is left
  for the person`, in the list, its summary, JUnit and `results.json`. Not with `--until-write`,
  where nobody saves (CI): the later tests run, and the next reset drops the input.
- It is not part of the test: its actions are in the [ledger](../concepts/safety.md), not in
  the trace or the lock. That holds for a reset cut off by the test's timeout too.
- SAP GUI and Web GUI only. Fiori and Web Dynpro have no `/n`: a test starts on the page that is open.
- `reset: false` starts the test on the screen as it is, such as a test of a chain that
  goes on where the one before ended.
- `sap_workflow_run` does not reset: the session is the agent's.

### projects

`ProjectConfig`: one variant of `use`, such as the same tests in Web GUI and in SAP GUI.
Without projects, each test runs once.

| Field | Default | Meaning |
| --- | --- | --- |
| `name` | required | the project's name: in `--project`, in reports as `[name]`, and in the lock entry. Names must differ |
| `use` | none | `use` options over the config's `use` |

## Command line

```sh
npx sap-ui-automation test [files or filters] [flags]
```

| Flag | Meaning |
| --- | --- |
| `<filter>` | keeps only test files whose path, relative to the config's folder, contains it, is it, or matches it as a regular expression. Several are allowed. With `--list`, the text is looked for in the file's path |
| `--config <file>` | the config file to use, instead of the nearest one |
| `--project <name>` | runs only this project. A comma-separated list, or repeat the flag. An unknown name is an error that lists the projects |
| `--reporter <names>` | `list`, `junit`, `json`, `html`, comma-separated. Replaces the config's reporters, with their default files |
| `--var <name=value>` | a value for `input(name)`; repeat for several. Values stay strings |
| `--grep <re>` | keeps only tests whose title path, joined with spaces, matches this regular expression |
| `--retries <n>` | how often a failing test runs again, instead of the config's `retries`. A whole number, 0 or more. A run that may have written is not run again |
| `--trace <mode>` | `always`, `on-failure` or `off`: when traces are kept, over every `use.trace` |
| `--session <ref>` | every test runs on this session (an id or number `sessions` lists), over every `use.session`. Without it, a test takes the first open session that fits its `use` |
| `--list` | prints the tests that would run and connects to nothing. It imports every test file and the `sap.config.*` it finds, at or above the folder, as a run does: their top-level code runs |
| `--update-locks` | lock mode `write` for every test: compare nothing, add this run's screens to the locks |
| `--debug` | runs step by step: before each action it pauses on the step's SDK line, what the guard would decide and the screen ([Debugging a test](#debugging-a-test)). No retries, no timeout, no lock, no receipt |
| `--step <id> [choice]` | one step of a `--debug` run waiting in the background: `next` (the default at a step), `skip`, `go`, `stop`, or `retry` at a failure. A failure needs a choice: without one, the pause is shown again |
| `--debug-host <id>` | the background run that `--debug` starts without a terminal; not for use by hand |
| `--until-write` | a test the guard stopped at a write, with writes off, is `prepared`: not passed, not retried. The run exits with 1 for it, as for a failure; with this flag, 0. In JUnit it is then a skipped case ([PREPARED](../guides/record-replay.md#prepared-replay-up-to-the-write)). Its session is not held for the person: the later tests run, and their reset drops its input (CI, where nobody saves). Without this flag they are skipped ([Reset](#reset)) |

A flag's value may also follow `=`: `--grep=order`. An unknown flag is an error that prints
the usage; a flag without its value, or a `--var` without `=`, is an error that says so.

```sh
npx sap-ui-automation test                                  # every test under testDir
npx sap-ui-automation test display-order --reporter list,junit
npx sap-ui-automation test --grep "unknown order" --project webgui
npx sap-ui-automation test --list                           # what would run
```

Bun loads TypeScript test files and configs as they are, and so does Node 22.18 or later.
From Node 22.6, the command starts itself again with `--experimental-strip-types`; below
that, `.js` and `.mjs` tests still run, and a `.ts` file fails with a message that says to
use Node 22.18. Test files and configs load as ES modules, even when the project's
`package.json` says `"type": "commonjs"`.

## Debugging a test

`--debug` runs the tests one action at a time. Before each action it shows the
step (its SDK line), what the guard would decide for it on the screen now, and
the screen:

```text
PAUSED before step 4 of orders.sap.ts › creates an order:
  await sap.key(11);
guard: refused: this action may write to SAP (key 11: Save) and writes are off; PREPARED: the person does it: press "Save" (Ctrl+S)
TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 200  SYSTEM ABA (800)
...
```

| Choice | At a step | At a failure |
| --- | --- | --- |
| `next` (Enter) | runs it | |
| `skip` | leaves it out | goes on as if it had passed |
| `go` | runs the rest without pausing; it still pauses at a failure | |
| `retry` | | runs the action or the check again |
| `stop` | ends the run: nothing more is sent, the tests left are not run | the test fails with its error (Enter) |

An action or a check that fails pauses on its screen, so you can fix what is
wrong in SAP and retry. Every action still goes through the guard when it runs:
the `guard:` line is advice, the guard decides at the act. Once the test may
have written, `skip` and `retry` of an action are refused: the steps after a
skipped one would run on a screen the test did not mean, and a retry could send
the write again. A failed check still takes both: it sends nothing. With writes
off, a save is refused: save by hand, then `skip` goes on with the checks after
it. The pauses mask what `SAP_MASK_FIELDS` lists and what the ledger hides:
`SAP_PASSWORD`, secret-named `--var` values, a value typed into a password field.

In a terminal, `--debug` asks at each pause. Without one (an agent's shell),
the run waits in the background and each call does one step:

```sh
npx sap-ui-automation test --debug sap-tests/va03.sap.ts   # prints the first pause and its id
npx sap-ui-automation test --step 3f9c2a                   # next
npx sap-ui-automation test --step 3f9c2a go
```

While it waits, `look` and `act` of the [agent CLI](../guides/cli-for-agents.md)
reach the same SAP session. Through the Chrome extension (`SAP_BROWSER=extension`)
they do not: there a tab belongs to one process at a time. Run
`sap-ui-automation daemon stop` before `test --debug` (else the run finds no
session), and read the screen from each pause; `look` says the run holds the
tab until it ends. A `--step` call under other settings (`SAP_WRITE`,
`SAP_MASK_FIELDS`, ...) than the run started with is refused, as the daemon
refuses one; `stop` is taken. A run with no call for `SAP_CLI_IDLE` minutes (30)
stops. The id names files in the CLI's private state folder, as the daemon's.

## Reporters

| Reporter | Writes | Default file |
| --- | --- | --- |
| `list` | one line per test as it ends, then each failure with its error, where it failed, the drift, the trace and its `error-context.md`, then the counts | none: prints to the terminal |
| `junit` | JUnit XML for CI servers: one suite per file, one case per test and project. A flaky test passes, with a note; a `prepared` one is a failure, or skipped with `--until-write`; the trace and drift go into `system-out` | `<outputDir>/junit.xml` |
| `json` | the whole result: `rootDir`, `config`, `outputDir`, `tests`, `stats`, `ms`, `startedAt`, `ok`. Each test has its `status`, `reason` and `chain` (in a [chain](#chains)), `attempts`, `error`, `trace`, `errorContext`, `drift`, `lock` and `outputs` | `<outputDir>/results.json` |
| `html` | one self-contained page: the counts, then a row per test with its status, time, error and links to its trace page and `error-context.md`. Each trace page is written next to its trace and shows the test's error and drift above the steps | `<outputDir>/index.html` |

`outputFile` is relative to the config's folder. `--reporter` on the command line uses the
default files: set reporters in the config when you need their `outputFile`.

The `list` reporter, for the file at the top of this page with the check
changed to expect the wrong sold-to party (a sample, with made-up data):

```text
  ✘ sap-tests/display-order.sap.ts › display order › shows the sold-to party of order 12345 (7.0s)
  ✓ sap-tests/display-order.sap.ts › display order › refuses an unknown order (1.9s) [3 unverified actions added to the lock]

  1) sap-tests/display-order.sap.ts › display order › shows the sold-to party of order 12345

     expect(control ctxtKUAGV-KUNNR).toHaveValue("100009"): the value is "100001" (waited 5000 ms)
     at sap-tests/display-order.sap.ts:14:48
     trace: sap-results/sap-tests-display-order-display-order-shows-the-sold-to-party-of-order-12345/display-order-shows-the-sold-to-party-of-order-12345.saptest.json
     error context: sap-results/sap-tests-display-order-display-order-shows-the-sold-to-party-of-order-12345/error-context.md

  1 passed, 1 failed (9.0s)
```

A line ends with `flaky, passed on retry 1` for a flaky test, and with what the lock said
when it is worth a look: `[1 repair from the lock, 3 unverified actions added to the lock]`.
A drift adds two lines: the step and action that drifted, and the lock file.

## Lock files

Test code says what to do. A lock file records what the screens looked like on runs that
passed: for each `sap.step` block, each action, the screen it ran on, and the screen, popup
and status it led to. With a lock, each action is checked as a replay checks a recording,
with no model.

- The lock of `display-order.sap.ts` is `display-order.sap.lock.json`, next to it. A file
  with a `@sap-workflow` header has one lock per revision instead: in `.workflows/` next to
  it, named after the file and the SHA-256 of its source. Editing the file starts a new
  lock.
- A test's entry is its title path joined with ` › `, after `[project] ` when there are
  projects: `display order › shows the sold-to party of order 12345`.

| Mode | Does |
| --- | --- |
| `verify` (default) | compares each action with the lock and fails the test with a `Drift` where SAP answers otherwise. A passing test adds what the lock does not have yet, all of it when there is no lock |
| `write` | compares nothing; a passing test adds this run's screens. `--update-locks` sets it for every test |
| `off` | leaves the lock alone |

Set the mode with `use: { lock }` in the config, a project, `test.use` or a test's details;
`--update-locks` wins over all of them.

- An action is compared on its program, screen number and transaction, whether a popup is
  in front, and whether the status bar shows a new error (E or A). The title is not
  compared, nor are typed values.
- When the code asks about the screen right after the action (`sap.at`, `sap.popup`,
  `exists()`, `dismissInfo`, `save({ acceptWarnings })`), a different screen is a branch,
  not drift: the code handles it, and a passing test adds that path to the lock.
- After a `Drift`, every later action and read in the test throws the same error. The
  runner has no fallback: only repairs saved in the lock earlier apply. If the new screen is
  expected, run with `--update-locks` to add it.
- An entry made on another surface or system is not compared and not written in `verify`
  mode; a note in the test's lock report (`json` reporter) says so. In `write` mode the
  entry is replaced.
- The lock is written only when the test passes, and only when something changed: a stable
  lock does not show in diffs. A lock that cannot be written fails the test.

Commit lock files with the tests. To start an entry again, delete it, or the lock.

## Output

The runner does not empty `outputDir` before a run: traces of tests that no longer exist,
or of earlier retries, stay. Delete the folder first when you want only this run.

```text
sap-results/
  junit.xml, results.json, index.html     reports, with their default files
  <test>/                                 one folder per test and project
    <title>.saptest.json                  the trace (by default only of a run that failed)
    <title>.saptest.html                  its page, with the html reporter
    <title>.trace/step-1.png              with use.screenshots
    error-context.md                      a failed test: what an agent needs to fix it
  <test>-retry1/                          the first retry
```

`error-context.md` is written for each failed test, next to the last run's trace. It
holds the error, where it failed (check, drift, refused, timeout), the file and line,
expected and actual, the screen and status bar at the failure, the last SDK lines,
the `SAP_WRITE` mode, and the next command to try. A value an SDK line typed that its
field shows on the screen at the failure is given there only: the line reads `…` in its
place. A value of a field in `SAP_MASK_FIELDS` reads `[masked]` in both. It
ends with a fixed line: never work around a refusal of the guard. When the run may have written to SAP, it says to
check there first instead of running the test again. The next run of the test removes
the old file. It is built from the run's result and trace, after
the run: it reads nothing from SAP.

With `sap-ui-automation test`, each test file's result is also saved for the
[library](cli.md#library) page.

`<test>` is made of the project's name, the file's path without `.sap.ts`, and the title
path; `<title>` of the title path. Both are in lower case, with `-` for anything that is
not a letter or a digit, and at most 80 characters: the test above writes
`sap-results/sap-tests-display-order-display-order-shows-the-sold-to-party-of-order-12345/`. A
second test with the same folder name gets `-2`. Open a trace with the
[trace viewer](../guides/trace-viewer.md).

| Exit code | When |
| --- | --- |
| `0` | no test failed: passed, flaky and skipped tests do not fail the run (`prepared` ones only with `--until-write`). With `--list`, every file loaded |
| `1` | a test failed or is `prepared` (without `--until-write`), a file could not be loaded, no tests were found (`No tests found.`), or the config or a flag is wrong |

A file that fails to load is reported as a failed test named `loading <file>`. A test that
runs past its timeout fails: the SAP action in progress cannot be aborted and may still
finish in SAP, so the `afterEach` hooks are skipped and the next test may find SAP still
busy. The teardown (the hooks, writing the lock, closing the session) gets a time of its own,
as long as the test's.
