/**
 * The contract's matrix: each shared expectation against each method, as
 * the fixtures say (pass, known difference, todo), with the reasons as notes.
 * test/contract/README.md holds it; matrix.test.ts keeps the two equal
 * (UPDATE_MATRIX=1 bun test test/contract/matrix.test.ts writes it).
 */
import { type MethodFixture, NAMES, outcome } from "./contract.js";
import { diag } from "./methods/diag.js";
import { fiori } from "./methods/fiori.js";
import { sapgui } from "./methods/sapgui.js";
import { webgui } from "./methods/webgui.js";

export const FIXTURES: MethodFixture[] = [sapgui, diag, webgui, fiori];

export function matrix(fixtures = FIXTURES): string {
  const notes: string[] = [];
  const note = (why: string) => {
    let i = notes.indexOf(why);
    if (i < 0) i = notes.push(why) - 1;
    return i + 1;
  };
  const head = `| Expectation | ${fixtures.map((f) => f.title).join(" | ")} |`;
  const rule = `| --- |${fixtures.map(() => " --- |").join("")}`;
  const rows = NAMES.map((name) => {
    const cells = fixtures.map((f) => {
      const o = outcome(f, name);
      return o.why ? `${o.is} (${note(o.why)})` : o.is;
    });
    return `| ${name} | ${cells.join(" | ")} |`;
  });
  return [head, rule, ...rows, "", ...notes.map((n, i) => `${i + 1}. ${n}`)].join("\n");
}
