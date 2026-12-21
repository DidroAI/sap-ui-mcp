import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateFileExclusive } from "../../src/core/file-update.js";

test("an update that fails says its own error, even when its lock file is already gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sap-file-update-"));
  try {
    const file = join(dir, "state.json");
    const failing = updateFileExclusive(file, async () => {
      await rm(`${file}.pending`, { force: true });
      throw new Error("the update failed");
    });
    await expect(failing).rejects.toThrow("the update failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
