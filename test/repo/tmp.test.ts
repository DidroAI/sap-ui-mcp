/** The temp dirs helper (tmp.ts): the dirs a block made are gone after its tests. */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempDirs } from "../helpers/tmp.js";

const made: string[] = [];

describe("tempDirs, in a block", () => {
  const tmp = tempDirs();
  test("makes dirs under the temp folder, with the prefix", async () => {
    const a = await tmp("sap-tmp-test-");
    const b = tmp.sync("sap-tmp-test-");
    const c = tmp.track(join(tmpdir(), `sap-tmp-test-tracked-${process.pid}`));
    mkdirSync(join(c, "sub"), { recursive: true });
    made.push(a, b, c);
    for (const d of [a, b, c]) expect(existsSync(d)).toBe(true);
    expect(a).not.toBe(b);
    expect(a.startsWith(join(tmpdir(), "sap-tmp-test-"))).toBe(true);
  });
});

test("removes them after the block's tests", () => {
  expect(made.length).toBe(3);
  for (const d of made) expect(existsSync(d)).toBe(false);
});
