/**
 * The command line of record and replay:
 *
 *   sap-ui-automation replay <file>... [--var name=value]... [--session <ref>] [--loose] [--continue] [--stay] [--json] [--junit <file>]
 *                            [--until-write] [--verify [--from <step>]]
 *   sap-ui-automation export <file> --to <target> [--out <file>] [--force]
 *   sap-ui-automation import <file.vbs> [--out <file>] [--name <name>] [--force]
 *   sap-ui-automation checks <file> [--accept all|1,3]
 *
 * `replay` runs on a session the user has open, as the server does: it
 * never logs on. Exit code 0 when every test passed, 1 otherwise.
 *
 * PREPARED (SAP-224): with writes off a test that reaches its write stops
 * there, on that screen, for the person to save. Exit code 1, as a failure,
 * unless --until-write asked for that stop. --verify then runs the rest:
 * the PREPARED step is not sent again, its screen and checks are judged.
 */
import { readFile, stat } from "node:fs/promises";
import { masker } from "../mask/mask.js";
import { basename } from "node:path";
import { type Policy, writesOn } from "../guard/guard.js";
import { Registry } from "../session/registry.js";
import type { Surface } from "../core/types.js";
import { exportTest, TARGET_NAMES, TARGETS } from "../record/export/index.js";
import { atomicWrite, exists, MAX_RECORDING, readRegularBytes, writeNew } from "../core/files.js";
import { FILE_SUFFIX, parseTest, serializeTest, type SapTest } from "../view/format.js";
import { importVbs, scriptText } from "../record/import-vbs.js";
import { acceptProposals, acceptWhich, proposalList } from "../record/propose.js";
import type { Ledger } from "../act/ledger.js";
import { errorContextPath, notPreparedHere, readReceipt, receiptsDir, receiptWriter } from "../record/receipts.js";
import { clearErrorContext, replayFailureContext, writeErrorContext } from "../runner/error-context.js";
import { parseFlags } from "./flags.js";
import { privateDir } from "../core/local.js";
import type { SaveBefore } from "../record/odata-proof.js";
import { junit, replayAll, resultText } from "../record/replay.js";

export const LIBRARY_HELP = `  sap-ui-automation library [--open] [--dir <folder>]
                                write one HTML page listing the recordings and workflows in SAP_RECORD_DIR (or --dir):
                                who made each, when, where, steps, writes, last replay; --open shows it`;

export const RECORD_HELP =`  sap-ui-automation replay <file>... [--var name=value] [--session <ref>] [--loose] [--continue] [--stay] [--json] [--junit <file>]
                                run recorded tests (${FILE_SUFFIX}) on an open session, with no model; exit code 1 on a failure.
                                With writes off a test stops before its write: PREPARED, exit code 1 (0 with --until-write);
                                after the person saves, --verify runs the rest from that step (--from <step> to name it)
  sap-ui-automation export <file> --to ${TARGET_NAMES.join("|")} [--out <file>] [--force]
                                write a recorded test in another format; --force writes over a file there
  sap-ui-automation import <file.vbs> [--out <file>] [--name <name>] [--force]
                                turn a script of SAP GUI's recorder into a recorded test (${FILE_SUFFIX})
  sap-ui-automation checks <file> [--accept all|1,3]
                                the checks proposed when a person recording stopped; --accept adds them to the test
${LIBRARY_HELP}`;

const REPLAY = {
  values: ["--var", "--session", "--junit", "--from"],
  switches: ["--loose", "--continue", "--stay", "--json", "--until-write", "--verify"],
  usage: "Usage: sap-ui-automation replay <file>... [--var name=value]... [--session <ref>] [--loose] [--continue] [--stay] [--json] [--junit <file>] [--until-write] [--verify] [--from <step>]",
};
const EXPORT = { values: ["--to", "--out"], switches: ["--force"], usage: `Usage: sap-ui-automation export <file> --to ${TARGET_NAMES.join("|")} [--out <file>] [--force]` };
const IMPORT = {
  values: ["--out", "--name"],
  switches: ["--force"],
  usage: "import takes one .vbs file SAP GUI recorded: sap-ui-automation import <file.vbs> [--out <file>] [--name <name>] [--force]",
};
const CHECKS = { values: ["--accept"], usage: "checks takes one recorded test file: sap-ui-automation checks <file> [--accept all|1,3]" };

async function load(path: string) {
  try {
    return parseTest(await readFile(path, "utf8"));
  } catch (e) {
    throw new Error(`${path}: ${(e as Error).message}`);
  }
}

/**
 * `surfaces`: a function is called once the arguments and the files are read, as building them can start something.
 * `state`: the state folder where each recording's replay receipt goes (receipts.ts); none: no receipts.
 */
export async function replayCommand(argv: string[], surfaces: Surface[] | (() => Surface[]), policy: Policy, out: (s: string) => void = console.log, ledger?: Ledger, state?: string): Promise<number> {
  // The write setting each entry says is the one the replay runs under (the version is the caller's: cli.ts).
  if (ledger) {
    ledger.writes = policy.write;
    ledger.writeSystems = policy.writeSystems ?? [];
  }
  const { files, flags } = parseFlags(argv, REPLAY);
  if (!files.length) throw new Error("replay needs at least one recorded test file");
  const variables: Record<string, string> = {};
  for (const v of flags.get("--var") ?? []) {
    const i = v.indexOf("=");
    if (i < 1) throw new Error(`--var takes name=value (got "${v}")`);
    variables[v.slice(0, i)] = v.slice(i + 1);
  }
  const tests = await Promise.all(files.map(load));
  const verify = flags.has("--verify");
  const untilWrite = flags.has("--until-write");
  const fromFlag = flags.get("--from")?.[0];
  let from: number | undefined;
  if (fromFlag !== undefined) {
    from = Number(fromFlag);
    if (!Number.isInteger(from) || from < 1) throw new Error(`--from takes a step number, from 1 (got "${fromFlag}")`);
  }
  if ((verify || from !== undefined) && files.length !== 1) throw new Error(`${verify ? "--verify" : "--from"} takes one recorded test file`);
  // What SAP had before the person's Save, as the PREPARED run read it on Fiori (SAP-245): --verify compares with it.
  let saveBefore: SaveBefore | undefined;
  // Where that run was: --verify judges no other system, client or surface.
  let preparedOn: { system: string; surface: string } | undefined;
  if (verify) {
    // The step the last run of this file stopped at, PREPARED.
    const r = state ? await readReceipt(state, files[0] as string, tests[0] as SapTest) : undefined;
    if (from === undefined) {
      if (r?.latest.status !== "prepared" || r.latest.prepared === undefined)
        throw new Error(`${files[0]} has no PREPARED run to verify${r ? ` (its last run ${r.latest.status})` : ""}: replay it first with writes off, let the person save, then run --verify. Or name the step the person did: --verify --from <step>`);
      from = r.latest.prepared;
    }
    if (r?.latest.status === "prepared" && r.latest.prepared === from) {
      saveBefore = r.latest.before;
      preparedOn = r.latest;
    }
  }
  const known = new Set(tests.flatMap((t) => Object.keys(t.variables)));
  const unknown = Object.keys(variables).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`no test has a variable ${unknown.join(", ")} (they have: ${[...known].join(", ") || "none"})`);
  // A secret-named variable ("api_token") is *** in the ledger, from --var or the recording.
  for (const t of tests) ledger?.hide(Object.fromEntries(Object.entries(t.variables).map(([k, v]) => [k, v.value])));
  ledger?.hide(variables);
  const registry = new Registry(typeof surfaces === "function" ? surfaces() : surfaces, policy, ledger && ((d) => ledger.watch(d)));
  try {
    const { driver } = await registry.session(flags.get("--session")?.[0]);
    const elsewhere = preparedOn && notPreparedHere(preparedOn, await driver.refresh());
    if (elsewhere) throw new Error(`${files[0]}: ${elsewhere} (--session <ref>; sap-ui-automation sessions lists them).`);
    const json = flags.has("--json");
    const results = await replayAll(driver, policy, tests, {
      variables,
      screens: flags.has("--loose") ? "loose" : "strict",
      ...(flags.has("--continue") ? { choices: "continue" as const } : {}),
      // A verify or resumed run is on the screen as it is: a failure there leaves it so (the PREPARED input is the person's).
      leaveOnFailure: !flags.has("--stay") && !verify && from === undefined,
      ...(from !== undefined ? { from } : {}),
      // On Fiori, the person's save is read by OData (GETs through the guard, SAP-245): before it at a PREPARED stop, and
      // after it by --verify once its toast has gone.
      odata: true,
      ...(verify ? { verify, ...(saveBefore ? { saveBefore } : {}) } : {}),
    });
    // The setting on the session replayed: off on a system SAP_WRITE_SYSTEMS does not name.
    const receipt = receiptWriter(state, writesOn(policy, driver.info));
    for (const [i, r] of results.entries()) await receipt(files[i] as string, tests[i] as SapTest, r, { from, verify });
    // A failed run leaves error-context.md for an agent (SAP-42); a pass or PREPARED run removes a stale one.
    const contexts: string[] = [];
    if (state)
      for (const [i, r] of results.entries()) {
        const at = await errorContextPath(state, files[i] as string).catch(() => undefined);
        if (!at) continue;
        if (r.passed || r.prepared) await clearErrorContext(at).catch(() => {});
        else {
          privateDir(receiptsDir(state), process.platform);
          const written = await writeErrorContext(at, replayFailureContext(files[i] as string, tests[i] as SapTest, r, writesOn(policy, driver.info), { session: flags.get("--session")?.[0] })).catch(() => undefined);
          if (written) contexts.push(written);
        }
      }
    // SAP_MASK_FIELDS: what is printed and the JUnit file hide the listed values (mask/mask.ts).
    if (json) out(JSON.stringify(masker().json(results), null, 2));
    else out([masker().text(results.map(resultText).join("\n\n")), ...contexts.map((c) => `error context: ${c}`)].join("\n\n"));
    const notRun = tests.length - results.length;
    const prepared = results.at(-1)?.prepared !== undefined;
    if (notRun && !json) out(`\n${notRun} test(s) after the ${prepared ? "PREPARED one" : "failure"} were not run${prepared ? ": not a pass. With --until-write, give the test that saves last, or one file per run" : ""}.`);
    const report = flags.get("--junit")?.[0];
    if (report) await atomicWrite(report, junit(masker().json(results), { untilWrite }));
    // PREPARED is never a pass: exit code 0 for it only when --until-write asked to stop at the write, and every file ran.
    const ok = results.length === tests.length && results.every((r) => r.passed || (untilWrite && r.prepared));
    return ok ? 0 : 1;
  } finally {
    await registry.closeAll();
  }
}

export async function exportCommand(argv: string[], out: (s: string) => void = console.log): Promise<number> {
  const { files, flags } = parseFlags(argv, EXPORT);
  const to = flags.get("--to")?.[0];
  if (files.length !== 1 || !to) throw new Error(`export takes one recorded test file and --to <target>:\n${TARGET_NAMES.map((t) => `  ${t.padEnd(15)} ${TARGETS[t].what}`).join("\n")}`);
  const file = files[0] as string;
  const r = exportTest(await load(file), to);
  const dest = flags.get("--out")?.[0];
  if (dest === "-") {
    out(r.text);
    return 0;
  }
  const path = dest ?? `${file.endsWith(FILE_SUFFIX) ? file.slice(0, -FILE_SUFFIX.length) : file}${r.suffix}`;
  // Never through a link, and an earlier export (perhaps edited) or a workflow is replaced only with --force.
  if (flags.has("--force")) await atomicWrite(path, r.text);
  else
    try {
      await writeNew(path, r.text);
    } catch (e) {
      if (!exists(e)) throw e;
      throw new Error(`${path} exists. Pass --force to write over it, or --out <file> for another file.`);
    }
  out(path);
  return 0;
}

/** `err`: where the lines left out are told when the test goes to stdout (`--out -`). */
export async function importCommand(argv: string[], out: (s: string) => void = console.log, err: (s: string) => void = console.error): Promise<number> {
  const { files, flags } = parseFlags(argv, IMPORT);
  if (files.length !== 1) throw new Error(IMPORT.usage);
  const file = files[0] as string;
  const bytes = await readRegularBytes(file, MAX_RECORDING);
  if (!bytes) throw new Error(`${file}: no such file`);
  let r;
  try {
    r = importVbs(scriptText(bytes), { name: flags.get("--name")?.[0] ?? basename(file).replace(/\.vbs$/i, ""), at: (await stat(file)).mtime.toISOString(), file: basename(file) });
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
  const text = serializeTest(r.test);
  const dest = flags.get("--out")?.[0];
  if (dest === "-") {
    for (const s of r.skipped) err(`not imported: ${s}`);
    out(text);
    return 0;
  }
  const path = dest ?? `${file.replace(/\.vbs$/i, "")}${FILE_SUFFIX}`;
  // Never through a link, and a file there (perhaps edited) is replaced only with --force.
  if (flags.has("--force")) await atomicWrite(path, text);
  else
    try {
      await writeNew(path, text);
    } catch (e) {
      if (!exists(e)) throw e;
      throw new Error(`${path} exists. Pass --force to write over it, or --out <file> for another file.`);
    }
  for (const s of r.skipped) out(`not imported: ${s}`);
  out(`${path}: ${r.test.steps.length} steps`);
  return 0;
}

/** `checks <file>`: the checks proposed at Stop (propose.ts); with --accept, adds them to the file. SAP is not read. */
export async function checksCommand(argv: string[], out: (s: string) => void = console.log): Promise<number> {
  const { files, flags } = parseFlags(argv, CHECKS);
  if (files.length !== 1) throw new Error(CHECKS.usage);
  const file = files[0] as string;
  const t = await load(file);
  const given = flags.get("--accept")?.[0];
  if (given === undefined) {
    out(t.proposed?.length ? `Proposed checks in ${file}:\n${masker().text(proposalList(t))}\nAdd them with: sap-ui-automation checks ${file} --accept all (or the numbers, 1,3)` : `${file} has no proposed checks.`);
    return 0;
  }
  let added: string[];
  try {
    added = acceptProposals(t, acceptWhich(given));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
  // Never through a link (core/files.ts).
  await atomicWrite(file, serializeTest(t));
  out([`${added.length} check${added.length === 1 ? "" : "s"} added to ${file}:`, ...added.map((x) => `- ${masker().text(x)}`), ...(t.proposed?.length ? [`Still proposed:\n${masker().text(proposalList(t))}`] : [])].join("\n"));
  return 0;
}
