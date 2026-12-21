# Screen fidelity audit harness

Development only. For each screen in a list, it saves what the agent would get
from `sap_look` (compact and full), a screenshot, and the raw page or stream
the view was made from, so that a reviewer can compare view against screen.
Nothing here needs an agent. Linear: SAP-1 (capture), SAP-2 (review).

Captures hold business data. Write them **outside the repository** (for
example `~/sap-audit/<run>`) and never commit them. No file here holds a
system name, a user or a password: log on in the browser or in SAP GUI
yourself before a run.

## Files

| File | What it does |
|---|---|
| `corpus.ts` | The screens: 130 ECC classic, 20 S/4 Web GUI, 65 Fiori apps. Each step passes `assertSafeAction` (no save, post, delete, activate or log-off). |
| `capture.ts` | Web GUI and Fiori runner (Playwright over CDP). |
| `capture-win.ts` | SAP GUI Scripting and DIAG runner, both on the same SAP GUI window (Windows). |
| `guarded.ts` | Runs each action as `sap_act` does: assess, `decide` with writes off, act. |
| `screen-state.ts` | First-use popups, readiness (is this the target?), the `--skip-existing` rule. |
| `raw-extractors.ts` | Raw dumps: Web GUI DOM, UI5 registry, SAP GUI COM tree, DIAG decoder output. Passwords are masked. |
| `analyze.ts` | Token counts, anomaly detectors, guard audit, `manifest.json`. Rows marked `heuristic` (DIAG, Fiori, a toolbar button the view does not show) are rated by the audit's own label rules, not by the product guard; `../guard-inventory` judges with the real `assess` and `decide`. |
| `report.ts`, `bundle-standalone.ts` | HTML report; the same as one self-contained file. |

Every step, popup answer and cleanup passes `assertSafeAction`, then the
product guard under `SAP_WRITE=off` (`guarded.ts`: assess on the surface,
`decide`, act on the control judged). A step the guard refuses is not sent.

## Running

From the repository root.

| Method | Command |
|---|---|
| Web GUI, ECC corpus | `SAP_CHROME_CDP=http://127.0.0.1:9431 bun scripts/dev/fidelity/capture.ts --method webgui --out ~/sap-audit/run1` |
| Web GUI, S/4 corpus | `... capture.ts --method webgui --corpus s4-webgui --system "S/4 300" --out ~/sap-audit/run1` |
| Fiori | `SAP_CHROME_CDP=http://127.0.0.1:9432 bun scripts/dev/fidelity/capture.ts --method fiori --out ~/sap-audit/run1` |
| SAP GUI Scripting and DIAG | `bun build scripts/dev/fidelity/capture-win.ts --target=node --outfile <dir>/capture-win.mjs`, copy it to the Windows machine where SAP GUI is logged on through the DIAG router, then `node capture-win.mjs --out <dir> [--host-script <host-lib.ps1>]`. `SAP_DIAG_PORT` is read from the environment. |
| Finalize (tokens, anomalies, manifest) | `bun scripts/dev/fidelity/analyze.ts ~/sap-audit/run1` |
| HTML report (finalizes too) | `bun scripts/dev/fidelity/report.ts ~/sap-audit/run1` |
| One-file HTML | `bun scripts/dev/fidelity/bundle-standalone.ts ~/sap-audit/run1 ~/sap-audit/run1.html` (WebP with `ffmpeg`, else PNG) |

Runner options: `--only <word|word>` (part of the id, tcode, app or domain), `--limit N`,
`--system <label>` (written to `meta.json`), `--skip-existing`.

Environment:

- `SAP_CHROME_CDP`: the Chrome to attach to (defaults 9431 Web GUI, 9432 Fiori).
- `SAP_AUDIT_USER`: the user SU01 displays (default: `SAP_USER`, the logon user).
- `SAP_AUDIT_KOKRS`, `SAP_AUDIT_BUKRS`: controlling area and company code typed
  into the "Set Controlling Area" and "Enter Company Code" popups (default
  `1000`, keys of a demo system).
- `ANTHROPIC_API_KEY`: `analyze.ts` counts tokens with `count_tokens`
  (see `../tokens.ts`); without it the counts are characters / 4, and
  `manifest.json` says so.

## Readiness and `--skip-existing`

After its steps, a classic runner clears the popups SAP shows on first use
(information messages with Continue, "Set Controlling Area", "Enter Company
Code", "Project Builder: Options"). It never touches a popup that mentions
save, post, delete or log-off, and never presses "Save as User Parameters".
Screens whose target is a popup are marked `popupExpected` in `corpus.ts`.

Each `meta.json` then holds `readiness`:

- classic: `ready` is false when a popup is still on top or the view lacks the
  spec's `expect` text; `dismissed` lists the popups cleared;
- Fiori: from `waitFioriReady`, with `appLines`, the view lines that are not
  launchpad chrome (3 or more needed). Embedded Web GUI and Web Dynpro apps
  also count as ready once their frame has rendered and is stable.

The console prints `OFF` for a capture that ran but is not on the target, and
`analyze.ts` flags it `NOT_TARGET`. `--skip-existing` keeps only captures with
`ok` and `readiness.ready`; captures from before readiness was recorded are
retaken.

## Anomaly codes worth knowing

- `RAW_ORPHAN_TEXT`: visible text in the raw dump that the view does not hold.
  Launchpad shell, web-component internals, offscreen items and container
  text (text of children concatenated) are left out; embedded frames are
  included.
- `EMPTY_SHELL`: a control the view shows without content (HTML viewer,
  toolbar, editor). Picture and logo shells are left out.
- `NOT_TARGET` / `NO_READINESS`: see above.
- `HIGH_TOKEN_DENSITY`: over 45 tokens per element or over 3000 tokens; a
  harness choice, so compare runs with the same thresholds.
