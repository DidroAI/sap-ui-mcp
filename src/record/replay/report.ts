/** A replay's result as text, and as JUnit XML for CI. */
import { duration } from "../../view/format.js";
import type { ReplayResult } from "./result.js";

/** @experimental */
export function resultText(r: ReplayResult): string {
  // What the replay did that the recording does not have (a popup it confirmed, a control it found elsewhere)
  // is said in the first line too: a PASS with notes is not the recorded run.
  const noted = r.steps.filter((s) => s.warnings.length).map((s) => s.n);
  const notes = noted.length + (r.before?.length ? 1 : 0);
  const repaired = r.steps.filter((s) => s.repair?.outcome === "repaired").map((s) => s.n);
  const lines = [
    `${r.passed ? "PASS" : r.prepared ? "PREPARED" : "FAIL"}  ${r.name}  on ${r.surface} ${r.system}  (${r.steps.filter((s) => s.outcome === "pass").length}/${r.steps.length} steps, ${(r.ms / 1000).toFixed(1)} s)${
      r.passed && repaired.length ? `  REPAIRED at step ${repaired.join(", ")}: this run is not the recorded one (see "repaired:" and the proposed change below)` : ""
    }${
      r.passed && notes ? `  WITH NOTES: this run differed from the recording${noted.length ? ` at step${noted.length > 1 ? "s" : ""} ${noted.join(", ")}` : " before step 1"} (see "note:" below)` : ""
    }`,
  ];
  if (r.aborted) lines.push(`Not run: ${r.aborted}.`);
  if (r.prepared)
    lines.push(
      `Stopped before the write at step ${r.prepared.step}: writes are off, so it was not sent, and the session stays on its screen. Not a pass. Left to the person: ${r.prepared.press}. Once it is saved, verify the rest: replay from step ${r.prepared.step} with "verify" and the same variables (CLI: --verify).`,
    );
  if (r.from !== undefined) lines.push(`Resumed at step ${r.from}, on the screen as it was.`);
  for (const b of r.before ?? []) lines.push(`Before step 1: ${b}.`);
  for (const s of r.steps) {
    const took = s.outcome === "skipped" ? "" : `  (${duration(s.ms)}${s.recordedMs !== undefined ? `; recorded ${duration(s.recordedMs)}` : ""})`;
    lines.push(`${s.outcome === "pass" ? "ok  " : s.outcome === "fail" ? "FAIL" : s.outcome === "prepared" ? "PREP" : "skip"} ${s.n}. ${s.action ?? "(check only)"}${s.note ? `  — ${s.note}` : ""}${took}`);
    if (s.slower) lines.push(`       slower: ${s.slower}`);
    for (const f of s.failures) lines.push(`       failed${s.phase ? ` (${s.phase})` : ""}: ${f}`);
    if (s.repair) lines.push(`       ${s.repair.outcome === "repaired" ? "repaired" : `repair ${s.repair.outcome}`}: ${s.repair.why}${s.repair.did.length ? `  did: ${s.repair.did.join(", ")}${s.repair.place ? ` (${s.repair.place})` : ""}` : ""}${s.repair.captured ? `  ${s.repair.captured}` : ""}`);
    for (const w of s.warnings) lines.push(`       note: ${w}`);
    for (const p of s.passed) lines.push(`       ok: ${p}`);
  }
  const missed = new Set(r.notCaptured ?? []);
  const vars = Object.entries(r.variables);
  if (vars.length) lines.push(`Variables: ${vars.map(([k, v]) => (missed.has(k) ? `\${${k}} not captured in this run (recorded "${v}")` : `\${${k}} = "${v}"`)).join(", ")}`);
  if (r.proposal) lines.push("", "Proposed change to the test (nothing was saved):", ...r.proposal.changes.map((c) => `  ${c}`));
  if (r.screen) lines.push("", r.prepared ? "Screen left for the person:" : "Screen at the failure:", r.screen);
  return lines.join("\n");
}

export const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/**
 * JUnit XML, the format CI servers read: one suite per test, one case per step. A PREPARED step is a failure, so CI
 * never reads it as a pass; with `untilWrite` (the run asked to stop at the write) it is skipped, with the reason.
 * @experimental
 */
export function junit(results: ReplayResult[], options: { untilWrite?: boolean } = {}): string {
  const suites = results.map((r) => {
    const cases = r.steps.map((s) => {
      const head = `    <testcase name="${xml(`${s.n}. ${s.action ?? "check"}`)}" classname="${xml(r.name)}" time="${(s.ms / 1000).toFixed(3)}"`;
      if (s.outcome === "skipped") return `${head}><skipped/></testcase>`;
      if (s.outcome === "prepared") {
        const why = `PREPARED: a write with writes off, not sent. Left to the person: ${s.prepared ?? "the write"}`;
        return options.untilWrite ? `${head}><skipped message="${xml(why)}"/></testcase>` : `${head}><failure type="prepared" message="${xml(why)}">${xml([why, "", r.screen ?? ""].join("\n"))}</failure></testcase>`;
      }
      // The recorded time, and a step much slower than recorded: said in the case's output.
      const said = [s.recordedMs !== undefined ? `recorded ${(s.recordedMs / 1000).toFixed(3)} s` : "", s.slower ? `slower: ${s.slower}` : ""].filter(Boolean).join("\n");
      const out = said ? `<system-out>${xml(said)}</system-out>` : "";
      if (s.outcome === "fail") return `${head}><failure message="${xml(s.failures[0] ?? "failed")}">${xml([...s.failures, "", r.screen ?? ""].join("\n"))}</failure>${out}</testcase>`;
      return out ? `${head}>${out}</testcase>` : `${head}/>`;
    });
    if (r.aborted) cases.unshift(`    <testcase name="start" classname="${xml(r.name)}"><error message="${xml(r.aborted)}"/></testcase>`);
    const prep = r.steps.filter((s) => s.outcome === "prepared").length;
    const fails = r.steps.filter((s) => s.outcome === "fail").length + (options.untilWrite ? 0 : prep);
    return `  <testsuite name="${xml(r.name)}" tests="${cases.length}" failures="${fails}" errors="${r.aborted ? 1 : 0}" skipped="${r.steps.filter((s) => s.outcome === "skipped").length + (options.untilWrite ? prep : 0)}" time="${(r.ms / 1000).toFixed(3)}">\n${cases.join("\n")}\n  </testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${suites.join("\n")}\n</testsuites>\n`;
}
