import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { matrix } from "./matrix.js";

const README = new URL("./README.md", import.meta.url);
const BLOCK = /<!-- matrix -->\n[\s\S]*?<!-- \/matrix -->/;

test("the README's matrix is the one the fixtures give", () => {
  const text = readFileSync(README, "utf8");
  const now = `<!-- matrix -->\n${matrix()}\n<!-- /matrix -->`;
  if (process.env.UPDATE_MATRIX === "1") writeFileSync(README, text.replace(BLOCK, now));
  expect(BLOCK.exec(readFileSync(README, "utf8"))?.[0]).toBe(now);
});
