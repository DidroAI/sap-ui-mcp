# Notes for coding agents

This repository is SAP UI MCP: an MCP server, a CLI (`sap-ui-automation`) and an SDK that see and interact with SAP screens. People are in
[CONTRIBUTING.md](CONTRIBUTING.md); this file is the short version for agents.

## Commands

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test          # bun test ./test; no SAP system needed, SAP and Chrome are faked
bun run build
```

Browser tests run only with `SAP_TEST_CHROME=<path to a Chrome or Chromium>`;
without it they are skipped. PowerShell scripts are parse-checked on Windows only.

## Where things are

- `src/mcp/`: the MCP tools, one file each. Every action (`act-tools.ts`, `act-engine.ts`) goes normalise
  (`src/guard/action.ts`) → assess (the surface) → guard (`src/guard/guard.ts`) → act.
- `src/core/`: guard, session registry, views. `src/view`: a view read as facts.
  `src/act`: batches, the ledger, OData reads. `src/surfaces/sapgui`, `src/surfaces/webgui`,
  `src/surfaces/webdynpro`, `src/surfaces/fiori`: one surface each; `src/surfaces/diag` and
  `src/surfaces/diag/decoder`: SAP GUI read from its network traffic (DIAG). `src/cli/`: setup, doctor, daemon, agent CLI.
  `src/record`, `src/runner`, `src/sdk`: recording, tests and the SDK.
- `test/`: a folder per module, as in `src/` (plus `contract`, `repo`); shared fakes in
  `test/helpers`. Development-only scripts and tests (a lab, a CDN; run by path): `scripts/dev`.
- `docs/`: the documentation site; it ships in the npm package.

## Rules

- The guard is the product: no change may let an action that may write run
  under `SAP_WRITE=off`. Add a test for any change near `src/guard/guard.ts`,
  the assess functions or `decide`.
- Errors the agent reads say what was wrong and what to do instead.
- Tool descriptions and answers are read by models on every call: keep them short.
- Never commit SAP passwords, system names of real customers, or captures
  of any system. DIAG tests run on synthetic traffic written with
  `test/surfaces/diag/decoder/build.ts` (whole screens: `test/surfaces/diag/decoder/scenarios.ts`).
- New dependencies: an exact version, published at least seven days ago (`bunfig.toml`).
- A new test goes into the file of the module and topic it tests, never a file per
  ticket, date or round (`test/repo/layout.test.ts` checks it). Tests that wait on
  real time run concurrently (`test/helpers/concurrent.ts`).
