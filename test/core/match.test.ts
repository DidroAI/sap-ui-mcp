/** Which item an action names (src/core/match.ts): a column, a tree node, a dropdown's entry. */
import { describe, expect, test } from "bun:test";
import { carriesMatcher, matchNamed } from "../../src/core/match.js";

const items = [
  { key: "2", texts: ["Two"] },
  { key: "STREET2", texts: ["Street 2"] },
  { key: "NETPR", texts: ["Net Price"] },
  { key: "NETPR_OLD", texts: ["Net Price (old)"] },
  { key: "BRTWR", texts: ["Gross  Price"] },
  { key: "", texts: ["Remark"] },
];
const hits = (want: string, upTo?: "text" | "start" | "part") => matchNamed(items, want, upTo).hits;

describe("matchNamed", () => {
  test("the exact key, then the exact text, then the only start, then the only part", () => {
    expect(hits("2")).toEqual([0]);
    expect(hits("street2")).toEqual([1]);
    expect(hits("net price")).toEqual([2]);
    expect(hits(" Gross Price ")).toEqual([4]);
    expect(hits("Str")).toEqual([1]);
    expect(hits("(old)")).toEqual([3]);
    expect(hits("NETP")).toEqual([]);
    expect(hits("Weight")).toEqual([]);
    expect(hits(" ")).toEqual([]);
  });

  test("several that fit are all given, and named for the refusal", () => {
    expect(matchNamed(items, "Net")).toEqual({ hits: [2, 3], several: '"Net Price" (NETPR), "Net Price (old)" (NETPR_OLD)' });
    expect(hits("price")).toEqual([2, 3, 4]);
    // Listed twice, one item.
    expect(matchNamed([{ key: "A", texts: ["Alpha"] }, { key: "A", texts: ["Alpha"] }], "A").hits).toEqual([0]);
    const many = Array.from({ length: 11 }, (_, i) => ({ key: `K${i}`, texts: ["Item"] }));
    expect(matchNamed(many, "item").several).toEndWith('"Item" (K7) and 3 more');
  });

  test("upTo leaves out the looser rules; the very case asked for goes first", () => {
    expect(hits("Str", "text")).toEqual([]);
    expect(hits("old", "start")).toEqual([]);
    expect(matchNamed([{ key: "a", texts: [] }, { key: "A", texts: [] }], "A").hits).toEqual([1]);
  });

  test("a page function that carries the matcher has it in its source text", () => {
    function pageFn(a: string, match = matchNamed): number[] {
      return match([{ key: "A", texts: ["Alpha"] }], a).hits;
    }
    carriesMatcher(pageFn);
    expect(pageFn.name).toBe("pageFn");
    expect((new Function(`return (${pageFn})("alp")`) as () => number[])()).toEqual([0]);
  });
});
