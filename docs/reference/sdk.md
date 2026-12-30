---
title: "SDK reference: connect, Sap, locators, expect and runVerified"
description: "Every export of the sap-ui-automation TypeScript library: connect options, the Sap class, locators, assertions that wait, verified runs and the errors they throw."
---

# SDK reference

The npm package is also a TypeScript library. A script attaches to an SAP session that is
open now, runs actions on it through the same guard as the MCP server, and checks the screen
with assertions that wait. For a walk-through, read
[Writing tests with the SDK](../guides/sdk-tests.md); for `*.sap.ts` tests, the
[Test runner reference](test-runner.md).

Source: [`src/sdk/index.ts`](https://github.com/DidroAI/sap-ui-mcp/blob/main/src/sdk/index.ts)
and the files it exports from. What stays stable from 1.0, and what is experimental:
[What 1.0 keeps stable](#what-1-0-keeps-stable).

## connect(options)

`connect(options?: ConnectOptions): Promise<Sap>` attaches to an SAP session that is open
now. It never logs on. With `session`, it takes that session; otherwise the first one found
that fits `surface` and `system`.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `signal` | `AbortSignal` | none | once it aborts, no new action is sent: the next one throws the abort reason. SAP may still finish an action already sent |
| `surface` | `"sapgui"`, `"webgui"`, `"webdynpro"`, `"fiori"`, or a list of them | `SAP_SURFACES`, else every surface this machine can serve | where to look for sessions |
| `system` | string | any | `"DEV"` or `"DEV/100"`: the first session of that system, and client |
| `session` | string | the first that fits | any reference `sap_sessions` accepts: a list number, an id, a transaction, part of a title. It must also fit `surface` and `system` |
| `write` | `"on"` or `"off"` | `SAP_WRITE`, else `"on"` | actions that may write: run (`on`) or throw `Refused` (`off`). Under `SAP_WRITE=off` in the process environment they are refused whatever `write` or `env` says |
| `writeSystems` | string[] | `SAP_WRITE_SYSTEMS` | with `write` `"on"`, the only systems writes run on (`"SBX"`, `"SBX/100"`, `"origin:https://host"`); on any other, and on one whose system is not known, they throw `Refused` as with `"off"`. Must be within `SAP_WRITE_SYSTEMS` when the process environment sets it, and within `allowSystems`. An empty list sets no limit of its own (the environment's still applies) |
| `allowTcodes` | string[] | `SAP_ALLOW_TCODES` | the only transactions the script may open or work in; must be within `SAP_ALLOW_TCODES` when that is set |
| `blockTcodes` | string[] | `SAP_BLOCK_TCODES` | transactions the script may not open or work in, added to `SAP_BLOCK_TCODES` |
| `allowSystems` | string[] | `SAP_ALLOW_SYSTEMS` | the only systems (`"DEV"`, `"DEV/100"`, or a launchpad that names none, `"origin:https://host"`) whose sessions are used; must be within `SAP_ALLOW_SYSTEMS` when that is set (an origin entry only if it names the same origin) |
| `allowLogoff` | boolean | `SAP_ALLOW_LOGOFF`, else `false` | may the script end sessions or the logon (`/nex`, Log Off). Under `SAP_ALLOW_LOGOFF=off` in the process environment it stays off whatever `allowLogoff` or `env` says |
| `timeout` | number | `5000` | default timeout of `expect` and `waitFor`, in ms |
| `trace` | `{ dir, name, screenshots? }` | none | record the run as a trace (a `.saptest.json` named after `name`, in `dir`, with step timings and screens); `screenshots: true` adds a PNG per step. See [Trace viewer](../guides/trace-viewer.md) |
| `verify` | `VerifyOptions` | none | verified mode: compare each action with a lock file. See [Verified mode in a script](#verified-mode-in-a-script) |
| `env` | `Record<string, string \| undefined>` | `process.env` | the environment the defaults above are read from |
| `surfaces` | `Surface[]` | the real ones | surfaces to use instead of the real ones, for tests of your own code |

Lists are not case-sensitive. `connect` throws an `Error` when no open session fits: the
message lists the sessions open now; open and log on to the session first, or change
`surface`, `system` or `session`. It also throws when `write` is not `"on"` or `"off"`
(`"confirm"` and `onConfirm` were removed), and when a list holds something that is not a
transaction code, a Fiori app or a system.

## Sap

What `connect` returns: one SAP session, driven from code. It works on one session id and
never moves to another one by itself. You do not construct it yourself.

### Properties

| Member | Type | Meaning |
| --- | --- | --- |
| `history` | `Done[]` | every action run so far, in order: `{ action, code, note, ms, step? }` |
| `mayHaveWritten` | `string \| undefined` | the first action sent to SAP that may write (the guard rated it a commit and let it run), as code: `sap.key(11)`. The test runner does not retry a run that has one |
| `inFlight` | `string \| undefined` | the action sent to SAP and not answered yet, as code. A timeout cannot stop it |
| `timeout` | number | the default timeout of `expect` and `waitFor` (the `timeout` option) |
| `sessionId` | string | the id of the session it works on |
| `policy` | `Policy` | the guard's settings in force: `write`, `writeSystems`, `allowSystems`, `allowTcodes`, `blockTcodes`, `allowLogoff` |
| `writes` | `"on"` or `"off"` | the write setting on the session as last refreshed: `write`, and `"off"` on a system `writeSystems` leaves out |
| `registry` | `Registry` | the session registry it runs over, the same as the MCP server's |
| `info` | `SessionInfo` | the session as last refreshed: surface, system, client, user, transaction, title |
| `traceFile` | `string \| undefined` | the trace file, while one is being written |
| `lock` | `Verifier \| undefined` | the verifier, when verified mode is on: its `result`, and `finish(passed)` |
| `currentStep` | `string \| undefined` | the `step` block that runs now; nested names joined with ` › ` |

### Reading the screen and locators

The locators (`field`, `control`, `grid`, `status`, `button`) hold no screen: they read it
fresh each time they are used, so they stay valid across actions.

On native Fiori pages (preview: unit-tested, not run live) `screen()` holds the controls in view;
one that is scrolled away is not on the screen. Name a control by its id as `look()` shows it. A
filter's value is its tokens ("=7000"), a display field's value the text shown. `popup()` is the
dialog or popover in front. `status()` is a toast, or with type E an error dialog or a field in
error. A Web GUI app inside the launchpad reads as Web GUI.

A control whose data has not come yet (on an object page, a field of a section the page has not
loaded) is on the screen with `loaded: false` and no value, never `""`. A reader of its value
(`value()`, `editable()`, `cell`, `rowCount`, a row, a button's label, `popup()`) reads again
until it has come, up to `timeout`, then throws an `Error` that says what to do (often: select
its section). An `expect` matcher on it does not pass, negated or not, except `toBeVisible`.

| Member | Returns | Does |
| --- | --- | --- |
| `look(options?)` | `Promise<string>` | the screen as text, compact by default (what an agent reads). `full: true` for every id and column; `id` for one control whole; with `id`, `rows: { from, to }` and `cols: string[]`; `query` for only the lines that hold a text, with their containers; with `id` of a control with rows, its rows that hold it among all of them, or among `rows` (`"BUKRS=1000"`: that value in that column) |
| `screen()` | `Promise<ParsedScreen>` | the screen parsed, once it has settled: `transaction`, `program`, `screen`, `title`, `status`, `windows`, `controls`, `text` |
| `screenshot()` | `Promise<Buffer>` | a PNG of the session's window or tab |
| `at(place)` | `Promise<boolean>` | is the session on this screen now? `"SAPMV45A/4001"` (program and screen number; leading zeros do not count) or `{ program?, screen?, transaction? }`. Only the parts given are compared. Reads once, never waits |
| `popup()` | `Promise<{ title, text } \| undefined>` | the popup in front, with its title and text. Throws when what it shows has not loaded by `timeout` |
| `waitFor(f, timeout?)` | `Promise<ParsedScreen>` | re-reads the screen every 200 ms until `f(screen)` is true. Throws an `Error` that names the screen when it is not true within `timeout` ms (default: `sap.timeout`) |
| `field(id)` | `ControlLocator` | a field, checkbox, dropdown or button by its id. Short ids work: `"VBAK-VBELN"`, `"ctxtVBAK-VBELN"`, `"btn[8]"` ([Ids and handles](../concepts/ids.md)) |
| `control(id)` | `ControlLocator` | the same as `field`, for controls that are not fields |
| `grid(id)` | `GridLocator` | an ALV grid, a table control, a tree or a list |
| `status()` | `StatusLocator` | the status bar |
| `button(label)` | `ButtonLocator` | a button by its label, in the popup in front first |

### Actions

Each action goes through the guard ([Safety model](../concepts/safety.md)) and resolves with
the driver's one-line note, such as `set wnd[0]/usr/ctxtVBAK-VBELN`. `more` adds fields of
the action, as `sap_act` takes them ([Actions reference](actions.md)).

| Member | Does |
| --- | --- |
| `act(action)` | runs any action `sap_act` takes: `sap.act({ do: "grid", id, row: 0, col: "MENGE", how: "double" })` |
| `okcode(value)` | types a command into the command field: `"/nVA03"`, `"/n"`, `"/11"` |
| `set(id, value, more?)` | types into a field; `value` is a string, number or boolean. For a grid cell, `more` is `{ row, col }` |
| `press(id, more?)` | pushes a button |
| `click(id, more?)` | clicks a control by its id (works across surfaces; on Fiori, by the tail of its UI5 id; on SAP GUI, Web Dynpro and supported Web GUI controls, as `press` / `select`) |
| `key(key)` | a virtual key (0 Enter, 3 Back, 11 Save, 12 Cancel) or a key name (`"Enter"`, `"F8"`, `"Control+S"`) |
| `select(id, more?)` | selects a tab, radio button, menu entry or list item; with `{ row }`, a row of a table or grid |
| `check(id, value?, more?)` | ticks a checkbox, or clears it with `false`. Default `true` |
| `combo(id, key, more?)` | picks a dropdown entry by its key or its text |
| `f4(id, more?)` | opens the value help of a field |
| `dblclick(id, more?)` | double-clicks a list entry or a label |
| `focus(id, more?)` | puts the cursor on a control |
| `scroll(id, to, more?)` | scrolls a grid, table control, tree or list to a row, or to `"next"`, `"prev"`, `"first"`, `"last"` |
| `open(app, { config, key }?)` | Fiori: opens a launchpad app by its intent (`"#SalesOrder-manage"`), and with `key` one object of it in display mode (`{ key: "4711" }`). Web Dynpro: opens an application by its name (`"/SCMTMS/FRE_ORDER"`) at its first screen, with `config` its configuration; Fiori opens it so too, and Web GUI in a new tab (a name that may be a transaction code there by its address or with `config`). Elsewhere it throws `ActionError`: use `okcode("/n<transaction>")` |
| `save(options?)` | presses key 11 and returns the status bar (`StatusState`). With `acceptWarnings: true`, while the status bar shows a warning (W) it presses Enter, at most `max` times (default 3); a warning still there after that throws an `Error`. So does a save SAP has not answered after 15 s: whether it saved is then not known |
| `dismissInfo()` | confirms the popup in front when it only informs (text and Continue, no question, no input), by the rule a replay uses. `true` when it confirmed one; `false`, pressing nothing, when there is no popup or it asks something |

An action throws `Refused` when the guard says no: a write with `write: "off"`, a log off
without `allowLogoff`, a transaction the lists refuse, or any action on the command field
other than `okcode`. In a transaction the lists refuse, only leaving it runs; an action that
leads into one is left with `/n`, then throws. It throws `ActionError` when it cannot run on
this screen (the message says what to do instead), and `Drift` in verified mode where SAP
answers otherwise than the lock says.

### OData reads (experimental)

| Member | Returns | Does |
| --- | --- | --- |
| `odata(service)` | `OData` | reads from an OData service in this session's Web GUI or Fiori tab, with its logon: `sap.odata("/sap/opu/odata/sap/API_SALES_ORDER_SRV")`. GET only, see [OData](#odata) |

### Steps, code and lifetime

| Member | Returns | Does |
| --- | --- | --- |
| `step(name, fn)` | what `fn` returns | runs `fn` as one named step. Its actions carry the name in the trace and in `history`; an error thrown inside ends with `(in step "name")`. Steps nest |
| `settled()` | `Promise<boolean>` | is SAP done with the last action sent? Reads the screen only when none was read since; `false` when SAP is still working after 15 s |
| `asks(fn)` | what `fn` returns | runs `fn` as a question about the screen. In verified mode, a landing other than the lock's is then a branch the code handles, not drift. `at`, `popup`, `dismissInfo`, `exists()` and `save({ acceptWarnings })` ask this way |
| `code()` | `string[]` | the script so far, one SDK line per action: `await sap.okcode("/nVA03");` |
| `draft(name?)` | string | the actions so far as a whole `*.sap.ts` test file. Default name `"recorded"` |
| `attach()` | `Promise<void>` | opens the driver and, when asked, starts the trace and verified mode. `connect` calls it |
| `useLock(options)` | `Promise<Verifier \| undefined>` | turns verified mode on from the next action (`VerifyOptions`), off (`undefined`, or `mode: "off"`), or puts back a `Verifier` that was on |
| `close()` | `Promise<{ trace? }>` | ends the trace, if any, and lets the session go. SAP is not touched: the session stays open where it is. Returns the trace's path |
| `[Symbol.asyncDispose]()` | `Promise<void>` | calls `close()`: `await using sap = await connect()` closes it at the end of the block |

```ts
import { expect, type Sap } from "sap-ui-automation";
declare const sap: Sap;

await sap.okcode("/nVA01");
const order = await sap.step("Create the order", async () => {
  await sap.set("ctxtVBAK-AUART", "OR");
  await sap.key("Enter");
  await sap.set("ctxtKUAGV-KUNNR", "100001");
  await sap.set("txtVBKD-BSTKD", "PO-4471");
  await sap.key("Enter");
  if (await sap.at("SAPLATP4/0500")) await sap.button("Continue").press();
  await sap.save({ acceptWarnings: true });
  return await expect(sap.status()).capture(/Standard Order (\d+) has been saved/);
});
console.log(order);
```

## ControlLocator

What `sap.field(id)` and `sap.control(id)` return. The control is found on each read by its
exact id, else as the same field elsewhere on the screen (the lookup a replay uses).

| Member | Returns | Does |
| --- | --- | --- |
| `kind` | `"control"` | what kind of locator it is |
| `sap` | `Sap` | the session it reads |
| `id` | string | the id it was given |
| `toString()` | string | `control <id>`, as error messages name it |
| `on(screen)` | `ControlState` | the control on a parsed screen, without reading SAP |
| `state()` | `Promise<ControlState>` | reads the screen: `{ found, id, type?, label?, value?, editable?, loaded?, rest? }`. `found` is false when the control is not on the screen; `editable` is missing when the view does not say; `loaded` is `false` when its data has not come, and `value` and `editable` are then missing |
| `value()` | `Promise<string>` | a field's text, `"true"` or `"false"` for a checkbox, a button's text. Throws an `Error` when the control is not on the screen, or when its value has not loaded by `sap.timeout` |
| `exists()` | `Promise<boolean>` | is the control on the screen? Asks as `sap.asks` does |
| `editable()` | `Promise<boolean>` | `true` only when the view says the control takes input. Throws when its data has not loaded by `sap.timeout` |
| `set(value)` | `Promise<string>` | `sap.set(id, value)` |
| `press()` | `Promise<string>` | `sap.press(id)` |
| `select()` | `Promise<string>` | `sap.select(id)` |
| `check(value?)` | `Promise<string>` | `sap.check(id, value)`; default `true` |
| `f4()` | `Promise<string>` | `sap.f4(id)` |

## GridLocator

What `sap.grid(id)` returns: an ALV grid, a table control, a tree or a list. Rows are
counted from 0.

| Member | Returns | Does |
| --- | --- | --- |
| `kind` | `"grid"` | what kind of locator it is |
| `sap` | `Sap` | the session it reads |
| `id` | string | the id it was given |
| `toString()` | string | `grid <id>` |
| `state(range?)` | `Promise<GridState>` | the rows on screen, or rows `from` to `to` (the control is scrolled there): `{ found, id, columns, titles, total?, rows, text, loaded? }`, each row `{ n, cells, text }`. `loaded` is `false` when a Fiori table's rows have not come yet; `rows` and `total` are then empty. A missing control (`ActionError` starting with `No control `) returns `found: false`; other errors (`Drift`, a closed session) are rethrown |
| `rowCount()` | `Promise<number \| undefined>` | the number of rows the control says it has; undefined when it does not say. Throws when its rows have not loaded by `sap.timeout` |
| `cell(row, col)` | `Promise<string>` | one cell's text, by row and column id or title. A row not on screen is scrolled to. Throws an `Error` for a row or column it does not have (the message lists the columns), or when its rows have not loaded by `sap.timeout` |
| `row(key)` | `RowLocator` | the row whose cells are these ([below](#rowlocator)): `sap.grid(id).row({ VBELN: "4711" })` |
| `where(key)` | `Promise<RowsFound>` | the numbers of every row with these cells: `{ found, rows, read, total?, complete, loaded? }`; `complete` is `false` when not every row could be read, `loaded` is `false` when the rows had not come by `sap.timeout` |
| `selectRow(row)` | `Promise<string>` | selects a row |
| `double(row, col)` | `Promise<string>` | double-clicks a cell; on most reports it opens the document behind it |
| `setCell(row, col, value)` | `Promise<string>` | types into a cell of a grid that takes input |
| `scroll(to)` | `Promise<string>` | `sap.scroll(id, to)` |

On a table control, SAP draws empty lines to fill the visible area, and the count may
include them. Check the rows you expect with `cell` or `toContainText` instead.

## RowLocator

What `sap.grid(id).row({ VBELN: "4711", POSNR: "10" })` returns: a row named by
its cells, by column id or title. The text is the whole cell as the view shows
it. The row is looked for each time it is used, so it is the same row after
sorting or new lines. No row, several rows, or a list too long to read whole
(the first 1,000 rows): an `Error` that says so, and nothing is done. Looking
for a row reads the whole list. In a table control that scrolls it, which sends
what was typed before.

| Member | Returns | Does |
| --- | --- | --- |
| `kind` | `"row"` | what kind of locator it is |
| `grid` | `GridLocator` | the grid or table it is a row of |
| `key` | object | the cells it was given |
| `toString()` | string | `row VBELN=4711 of grid <id>` |
| `index()` | `Promise<number>` | the row's number now |
| `count()` | `Promise<number>` | how many of the rows read have these cells. Throws when the rows have not loaded by `sap.timeout` |
| `cell(col)` | `Promise<string>` | one cell of the row |
| `select()` | `Promise<string>` | selects the row |
| `double(col)` | `Promise<string>` | double-clicks one of its cells |
| `setCell(col, value)` | `Promise<string>` | types into one of its cells |
| `act(action)` | `Promise<string>` | any action on the row, through the guard: `id` defaults to the grid's, `row` is the row's number now |

## StatusLocator

What `sap.status()` returns.

| Member | Returns | Does |
| --- | --- | --- |
| `kind` | `"status"` | what kind of locator it is |
| `sap` | `Sap` | the session it reads |
| `toString()` | string | `status bar` |
| `on(screen)` | `StatusState` | the status bar of a parsed screen: `{ type?, text }` |
| `state()` | `Promise<StatusState>` | reads the screen. `type` is S success, I information, W warning, E error or A abort; missing when the view does not say |
| `text()` | `Promise<string>` | the message, `""` when there is none |
| `type()` | `Promise<string \| undefined>` | the message type |

## ButtonLocator

What `sap.button(label)` returns: a button found by its label, for buttons whose id is only
a number in a toolbar (`wnd[0]/tbar[1]/btn[0]`). Within a window it tries the exact label,
then the label without the key SAP shows after it (`Continue` for `Continue (Enter)`), then
either one in any case: in the popup in front first, then anywhere.

| Member | Returns | Does |
| --- | --- | --- |
| `kind` | `"button"` | what kind of locator it is |
| `sap` | `Sap` | the session it reads |
| `label` | string | the label it was given |
| `toString()` | string | `button "<label>"` |
| `find(screen)` | `Control` | the button on a parsed screen. Throws an `Error` when no button has the label (the message lists the buttons) or several do (use `sap.press` with one of the ids it names), or when none has it and a button's label has not loaded |
| `exists()` | `Promise<boolean>` | is exactly one such button found? Asks as `sap.asks` does. When none is and a button's label has not loaded, reads again up to `sap.timeout`, then throws |
| `press()` | `Promise<string>` | finds the button on the screen now and presses it, through the guard like any action |

## OData

What `sap.odata(service)` returns. Experimental. It reads OData from the session's Web GUI or
Fiori tab, so the user's logon, client and SAP authorisations apply and no password is needed.
Use it for test setup and checks, for example to see that a document exists after a UI flow. It is
for SDK scripts only: no MCP tool offers it, and a workflow the server runs may not call it.

| Member | Returns | Does |
| --- | --- | --- |
| `service` | string | the service root, as given |
| `get(resource, query?)` | `Promise<any>` | one GET below the service. `resource` is an entity set (`"A_SalesOrder"`, gives an array), an entity (`"A_SalesOrder('4711')"`, gives an object), its navigation or a property, `".../$count"` (a number), `".../$value"` (a text) or `"$metadata"` (its XML). `query` holds the read options: `$filter`, `$select`, `$expand`, `$orderby`, `$top`, `$skip`, `$search`, `$apply`, `$format` (JSON only), `sap-language`, `search`. `$inlinecount`, `$count` and `$skiptoken` are refused, as `get` gives the data alone: read `".../$count"`. Throws `Refused` when the guard says no, and an `Error` with SAP's message when SAP answers with an error (a 404 for an entity that does not exist) or a logon page |

```ts
import { expect, type Sap } from "sap-ui-automation";
declare const sap: Sap;

const orders = sap.odata("/sap/opu/odata/sap/API_SALES_ORDER_SRV");
const order = await orders.get("A_SalesOrder('4711')");
expect(order.SoldToParty).toBe("17100001");
const open = await orders.get("A_SalesOrder", { $filter: "OverallSDProcessStatus eq 'A'", $top: 5 });
console.log(open.length, await orders.get("A_SalesOrder/$count"));
```

The guard ([Safety model](../concepts/safety.md#odata-reads)) lets a request run only when it
reads, with `write: "on"` or `"off"`:

- the method is GET. A request that asks for another method, a header or a body is refused;
- the service is a SAP Gateway root, the service alone: `/sap/opu/odata/<namespace>/<service>` or
  `/sap/opu/odata4/<namespace>/<group>/<repository>/<namespace>/<service>/<version>`, at the tab's own
  origin, in the session's client (`sap-client` is added when you give none). A system alias (`;o=`)
  is refused, and so is a tab that shows SAP's logon page;
- it starts with an entity set or singleton that the service's `$metadata` names. The first read
  of an `OData` object reads `$metadata` once. Function and action imports are refused, also those
  SAP calls with GET, and so are bound operations, `$batch` and query options not listed above;
- `allowSystems` applies to the session as for actions. `allowTcodes` and `blockTcodes` do not: a
  service is no transaction.

Each request, the `$metadata` read and each refusal is one line in the ledger (`odata GET ...`,
rated a read). With `SAP_MASK_FIELDS`, a listed property reads `[masked]` in the answer. In the
ledger and in error messages its value is hidden where the address names it (`$filter`, a key, an
option), and every key is hidden when one of the service's key properties is listed. A `$apply` or
`$compute` that names a listed property is refused: it could give the value under another name. A
property counts as a column: `NetAmount` is listed by `Net Amount`, `Netwr` by `VBAK-NETWR`.

Limits: one page of results, as SAP sends it for one request (`$top` and `$skip` page through);
`$value` reads text, not media; requests are not in the trace; Web Dynpro and SAP GUI sessions
cannot read OData. A logon that expired gives SAP's 401 as an `Error`; through the extension
(`SAP_BROWSER=extension`), Chrome may show its password prompt in the tab instead. A GET runs whatever the service's own code does on a read: SAP's services only
read there, a custom one is not checked. On a hub (front-end) system the service may read from the
back-end system its alias names; `allowSystems` is checked against the session's system.

## expect

`expect(subject, options?)` picks its matchers by the subject. On a locator or on `sap`, a
matcher re-reads the screen every 200 ms until it holds or `options.timeout` ms have passed
(default: `sap.timeout`), then throws `ExpectError` with what it last read. A reading that
fails is tried again; a `Drift` is thrown at once. These matchers also take their own
`{ timeout }` as their last argument, and return a promise: `await` them.

```ts
import { expect, type Sap } from "sap-ui-automation";
declare const sap: Sap;

await expect(sap).toHaveTitle(/Display Standard Order 12345/);
await expect(sap.field("ctxtKUAGV-KUNNR"), { timeout: 10_000 }).toHaveValue("100001");
await expect(sap.status()).not.toBeError();
expect(await sap.field("ctxtKUAGV-KUNNR").value()).toMatch(/^\d+$/);
```

A text argument is a string or a regular expression, except where the table says string. A
string must equal the whole value (both trimmed) for the `toHave...` matchers, and be part
of it for the `toContain...` ones.

While SAP still works on a step (each read waits for it, at most 15 s), the screen is the one
from before that step: no matcher passes on it, negated or not, `toBeVisible` neither.

### Controls: `expect(sap.field(id))`

| Matcher | Passes when |
| --- | --- |
| `toHaveValue(text)` | the value is `text` |
| `toContainValue(string)` | the value contains `string` |
| `toBeEmpty()` | the value is empty or blank |
| `toBeEditable()` | the view says the control takes input |
| `toBeReadOnly()` | the view says the control is read-only |
| `toBeVisible()` | the control is on the screen |
| `toBeChecked()` | the checkbox is ticked |
| `toHaveLabel(text)` | the label is `text` |

Each needs the control on the screen to pass, negated or not: `.not.toBeChecked()` fails
while the box is gone, as a replay does. Only `.not.toBeVisible()` passes when the control is
gone. On a control whose data has not come (`loaded: false`), none passes, negated or not,
except `toBeVisible`; the error says so.

### Status bar: `expect(sap.status())`

| Matcher | Passes when |
| --- | --- |
| `toHaveText(text)` | the message is `text` |
| `toContainText(string)` | the message contains `string` |
| `toBeSuccess()` | the type is S |
| `toBeError()` | the type is E or A |
| `toHaveType(type)` | the type is `type`: `"S"`, `"I"`, `"W"`, `"E"` or `"A"` |
| `toBeEmpty()` | there is no message |
| `capture(re)` | the message matches `re`. Resolves with its first group, or the whole match when `re` has no group: a number SAP made, for the steps after. It cannot be negated |

### Grids: `expect(sap.grid(id))`

| Matcher | Passes when |
| --- | --- |
| `toHaveRowCount(n)` | the control says it has `n` rows; when it does not say, `n` rows were read |
| `toContainText(text, { rows? })` | a row read contains `text`. With `rows: { from, to }`, those rows are read |
| `toBeVisible()` | the control is on the screen |

On a Fiori table whose rows have not come (`loaded: false`), none passes, negated or not,
except `toBeVisible`.

### Session: `expect(sap)`

| Matcher | Passes when |
| --- | --- |
| `toHaveTransaction(code)` | the transaction is `code`, in any case |
| `toHaveTitle(text)` | the title of the window in front is `text` |
| `toBeOnScreen({ program?, screen? })` | the program and screen number are the ones given, spelt as the view shows them (`sap.at` ignores leading zeros) |
| `toContainText(text)` | the full view of the screen contains `text` |

### Plain values: `expect(value)`

Any other subject gets matchers that check at once, take no options, and return nothing.

| Matcher | Passes when |
| --- | --- |
| `toBe(want)` | the value is `want` (`Object.is`) |
| `toEqual(want)` | the value deeply equals `want` (key order free; `Map`, `Date`, `NaN` count; a key holding `undefined` counts as missing) |
| `toContain(item)` | the string contains `item`, or the array holds it |
| `toMatch(re)` | the value is a string that matches `re` |
| `toBeTruthy()` | the value is truthy |
| `toBeGreaterThan(n)` | the value is a number above `n` |
| `toBeLessThan(n)` | the value is a number below `n` |

### `.not` and options

| Item | Does |
| --- | --- |
| `.not` | turns any matcher above around: `expect(sap.status()).not.toBeError()`. Not on `capture`, which throws `ExpectError` |
| `{ timeout }` | `ExpectOptions`: how long a matcher waits, in ms. On `expect(subject, { timeout })` for all its matchers, or as a matcher's last argument for that one |

## runVerified

Runs a recording, or code, with no model: it calls `fallback` only where SAP drifts from
what is known to work. It has two forms. Verified mode is experimental: it may change in a
minor version.

### A recording

`runVerified(sap, recording, options?): Promise<RunVerifiedResult>`, where `recording` is a
`.saptest.json` path or a parsed test. The replay stops on the first step that drifts and
calls `fallback`; a repair that works is written into a new version of the recording and the
replay goes on. A step the guard refuses is never repaired.

| Option | Default | Meaning |
| --- | --- | --- |
| `variables` | none | values for the recording's variables |
| `fallback` | none | `(drift) => repair or undefined`, called only on drift. `drift` holds `test`, `step` (from 1), `recorded`, `phase`, `failures`, `screen`, `remaining`, `attempt`, `variables`, and `mayHaveWritten` when the step was sent and may have written: only a repair `after` it, or a capture, is then allowed. `undefined` gives up |
| `maxRepairs` | `5` | at most this many fallback calls in one run, and 2 per step |
| `save` | `false` | write the repaired recording back: `true` for the file it was read from, or a path. Only when the run passed with a repair |
| `screens` | `"strict"` | `"strict"`: another program or screen number after a step fails it; `"loose"`: it is a warning |

The result: `passed`, `runs` (each replay segment), `fallbacks` (0 when the recording held),
`changes` (the repairs, in words), `repaired` (the new recording), `saved` (its path) and
`ms`.

### Code

`runVerified(sap, code, params, options?): Promise<RunVerifiedCodeResult>` runs
`code(sap, params)` in verified mode against its lock. `code` is a function, or
`{ file, export? }` for a module's function export (default `"default"`; the file's own
`test(...)` declarations are ignored). String and number `params` are values a repair may
type.

| Option | Default | Meaning |
| --- | --- | --- |
| `lock` | next to `file` (`x.sap.ts` → `x.sap.lock.json`) | the lock file. Needed with a function |
| `key` | the export's name, else the function's, else `"default"` | the entry in the lock |
| `fallback` | none | `(drift: Drift) => repair or undefined`, called on drift no repair saved in the lock fixes |
| `maxRepairs` | `5` | at most this many fallback calls, and 2 per action |
| `save` | `true` | write the lock when the run passes |
| `mode` | `"verify"` | `"write"` compares nothing and only records, as `--update-locks` |

A repair is `{ why, place, actions }`: why, in one sentence; `place` `"before"`, `"instead"`
or `"after"` the action that drifted; and the actions, as `sap_act` takes them. It runs
under the repair rules: at most 4 actions, no write the action does not make, no write sent twice, no leaving the
transaction, no value that is in neither the lock, the params nor the screen. A repair that
works is saved in the lock and applied with no model the next time the same drift shows. The
code is never changed: `patches` proposes the change for a person to review.

```ts
import { connect, expect, runVerified, type Sap } from "sap-ui-automation";

async function displayOrder(sap: Sap, p: { order: string }) {
  await sap.okcode("/nVA03");
  await sap.set("ctxtVBAK-VBELN", p.order);
  await sap.key("Enter");
  await expect(sap.field("ctxtKUAGV-KUNNR")).toHaveValue("100001");
}

const sap = await connect({ system: "DEV/100", write: "off" });
const r = await runVerified(sap, displayOrder, { order: "12345" }, {
  lock: "sap-tests/display-order.sap.lock.json",
  fallback: (drift) =>
    drift.screen.includes("WINDOW wnd[1]")
      ? { why: "an information popup before the overview", place: "after", actions: [{ do: "key", key: 0 }] }
      : undefined,
});
console.log(r.passed, r.verified, r.unverified, r.fallbacks, r.patches);
await sap.close();
```

The result: `passed`; `value` (what the code returned); `error` and, when drift is why,
`drift`; `ms`; and the lock's summary: `lock`, `key`, `mode`, `verified` (actions found as
the lock says), `unverified` (actions the lock had nothing for), `fallbacks`, `repairs`,
`patches`, `notes` and `written`. An error in the code does not throw: it is in `error`. A
function without `lock`, or a file without the export, throws before anything runs.

### Verified mode in a script

`connect({ verify })` or `sap.useLock(options)` turn verified mode on for a script of your
own. The lock is written only by `sap.lock.finish(true)`: the runner calls it after a test
passes; a script calls it itself.

| Option | Default | Meaning |
| --- | --- | --- |
| `lock` | required | the lock file |
| `key` | `"default"` | the test's entry in it |
| `mode` | `"verify"` | `"verify"`, `"write"` or `"off"`: see [Lock files](test-runner.md#lock-files) |
| `fallback` | none | `(drift: Drift) => repair or undefined`, on drift no saved repair fixes |
| `maxRepairs` | `5` | at most this many fallback calls in one run, and 2 per action |
| `variables` | none | values the run was given, which a repair may type |
| `writeEntry` | the SDK's | how the entry is written; the MCP server sets it. Leave it unset |

```ts
import { connect } from "sap-ui-automation";

const lock = "sap-tests/display-order.sap.lock.json";
const sap = await connect({ system: "DEV/100", write: "off", verify: { lock, key: "display order" } });
await sap.okcode("/nVA03");
await sap.set("ctxtVBAK-VBELN", "12345");
await sap.key("Enter");
const summary = await sap.lock?.finish(true); // writes the lock; throws Drift if the last action drifted
console.log(summary?.verified, summary?.unverified, summary?.written);
await sap.close();
```

## Errors

| Error | Thrown by | Means | What to do |
| --- | --- | --- | --- |
| `Refused` | actions, `odata().get` | the guard said no: the action or request did not run. The message gives the reason | do not look for another way. Let a person do it, or change `write` or the lists when the system is meant to be changed |
| `ExpectError` | `expect` matchers | the assertion did not hold: `expect(control ctxtKUAGV-KUNNR).toHaveValue("100001"): the value is "100002" (waited 5000 ms)` | check the screen in the trace; raise `timeout` only when SAP is slow |
| `Drift` | actions, reads, `expect` and `sap.lock.finish` in verified mode | SAP answered otherwise than the lock says. Every later action and read throws the same `Drift` | if the new screen is expected (other data, a branch the lock has not seen), run with `--update-locks`, or `mode: "write"`, to add it |

`Refused`, `ExpectError` and `Drift` are classes: test with `instanceof`, or by `name`. An
action that cannot run on this screen throws `ActionError`, which the package also exports.

A `Drift` names where and what:

| Field | Meaning |
| --- | --- |
| `step`, `ordinal` | the `sap.step` block (`""` outside any) and which run of it, from 1 |
| `actionIndex` | the action's place in that block, from 0 |
| `phase` | `act`: the action could not run; `landing`: it led elsewhere, or it may have written and then ended with an error; `check`: the screen is the same, with a new error (E or A) in the status bar |
| `code`, `site` | the SDK line of the action, and `file:line` where the code ran it |
| `expected`, `actual` | the lock's entry for the action, and the screen and status it led to |
| `screen` | the screen now, compact, as an agent reads it |
| `variables`, `lock` | the run's values, and the lock file |
| `attempt`, `tried` | fallback calls made for this action, and the repairs tried with why each did not do |
| `toJSON()` | these fields, for reports |

## Other exports

All experimental, except `LOCK_FORMAT`.

| Export | Does |
| --- | --- |
| `isAt(screen, place)` | `sap.at` on a parsed screen: `true` when every part `place` gives matches; `false` when it gives none |
| `policyOf(options)` | the guard settings `connect` would use for these options. Throws as `connect` does on a wrong `write` or `onConfirm` |
| `SDK_VERSION` | the SDK's version, written into traces |
| `codeOf(action, on?)` | the SDK statement that repeats an action: `await sap.okcode("/nVA03");`. `on` names the variable, default `"sap"` |
| `callOf(action, on?)` | the same expression without `await` and `;` |
| `draftTest({ name, lines, from? })` | a whole `*.sap.ts` file with one test made of these lines. `from` is where it imports from, default `"sap-ui-automation/test"` |
| `bareLabel(label)` | a button's label without the key SAP shows after it: `"Continue (Enter)"` → `"Continue"` |
| `findButton(screen, label)` | the lookup `sap.button` uses: `{ control }`, `{ several }`, `{ unloaded }` when none has the label and these buttons have not loaded theirs (whether it is there is not known yet), or `{}` when none |
| `parseGrid(text, id)` | reads the text of one control, as `look({ id })` gives it, into a `GridState` |
| `Verifier` | the class of `sap.lock`: `result` (the summary so far), `finish(passed)`, `settle()`, `key`, `mode` |
| `LOCK_FORMAT` | `"sap-gui-lock/1"`, the format of lock files |
| `emptyLock()` | a lock with no tests |
| `parseLock(json, file?)` | reads a lock's text. Throws an `Error` that names `file` when it is not JSON or not a lock |
| `readLock(file)` | the lock at `file`, or `undefined` when there is none |
| `serializeLock(lock)` | a lock as the text the SDK writes |
| `lockPathFor(file)` | where a file's lock is: `orders.sap.ts` → `orders.sap.lock.json`, `x.ts` → `x.lock.json` |
| `identity(action)` | what makes two actions the same action of a step (verb, control, key, row; for `okcode` the command; not a typed value): `"key:0"` |

## What 1.0 keeps stable

From 1.0, the parts in the Stable column change only in a major version. A minor version may
add to them (an option, a member, a matcher, a file field) but removes or changes nothing.
The rest of what the package exports is experimental: it may change in a minor version, and
its declaration says `@experimental`, which your editor shows. A test pins the stable parts:
[`test/sdk/contract.txt`](https://github.com/DidroAI/sap-ui-mcp/blob/main/test/sdk/contract.txt).

| Part | Stable | Experimental |
| --- | --- | --- |
| Connecting | `connect`, `ConnectOptions` | the `verify`, `env` and `surfaces` options |
| The session | `Sap`: `look`, `screenshot`, `at`, `popup`, the locators, the actions, `save`, `dismissInfo`, `step`, `close`, `timeout`, `sessionId`; `Place`, `Action` | `history`, `mayHaveWritten`, `inFlight`, `info`, `policy`, `writes`, `registry`, `screen`, `waitFor`, `asks`, `settled`, `code`, `draft`, `currentStep`, `traceFile`, `lock`, `useLock`, `attach`, `odata`, the `test --debug` hook (`DebugHook`) |
| Locators | `ControlLocator`, `GridLocator`, `RowLocator`, `StatusLocator`, `ButtonLocator`, `ControlState`, `GridState`, `StatusState`, `RowKey` | `on(screen)`, `find(screen)`, `ControlState.rest`, `working` on the three states |
| Assertions | `expect` with every matcher on this page, `ExpectOptions` | `ExpectError.parts` |
| Errors | `Refused`, `ActionError`, `ExpectError`: their class and `name` | `Refused.prepared`, `Drift`, `AppsListed` (a Fiori `open` by words that lists apps), `ObjectNotShown` (a Fiori `open` of an object's address that shows SAP's message page instead), `NotAsRecalled` (the screen is not the read an action was judged on; nothing was sent), `NotRun` (SAP moved, or a person recorded in the tab acted, after the action was judged; nothing was sent) |
| Tests | `test` with `only`, `skip`, `describe` (`only`, `skip`, `serial`), `beforeEach`, `afterEach`, `use`, `setTimeout`, `info`; `Fixtures`, `TestInfo`, `TestDetails`, `TestFn`, `HookFn` | the runner as a library: `runTests`, `testCommand`, `configFor`, `findConfig`, `loadConfig`, `resolveConfig`, `findTestFiles`, `lockKey`, `reporters` and the report writers |
| `sap.config.ts` | `defineConfig`, `SapConfig`, `UseOptions`, `ProjectConfig`, `ReporterName`, `ReporterOptions`, `ReporterSpec`; the config's file names and defaults | |
| Files | recordings and traces (`.saptest.json`, `FORMAT`: `sap-gui-test/1`) and lock files (`.sap.lock.json`, `LOCK_FORMAT`: `sap-gui-lock/1`), every field [File formats](file-formats.md) names | reading and writing them from code: `parseTest`, `serializeTest`, `parseLock`, `readLock`, `serializeLock`, `emptyLock`, `lockPathFor`, `identity`, the `SapTest` and `Lock` types |
| Types the above use | `SurfaceName`, `WriteMode` | |
| Everything else | | verified mode (`runVerified`, `Verifier`, `VerifyOptions`, `Drift`), `codeOf`, `callOf`, `draftTest`, `isAt`, `policyOf`, `findButton`, `parseGrid`, `bareLabel`, `SDK_VERSION`; OData reads (`OData`, `ODataAnswer`); the server's parts (`createServer`, `Registry`, `Recorder`, `replay`, `exportTest`, `decide`, the surface types); the `test` command's flags and reports; the `@sap-workflow` header |
