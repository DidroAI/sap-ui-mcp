import { open, rename, unlink } from "node:fs/promises";

/** Read and update a file under one exclusive lock, also shared by other MCP processes.
 * Returning undefined leaves the existing file in place. */
export async function updateFileExclusive(file: string, update: () => Promise<string | undefined>, mode?: number, signal?: AbortSignal): Promise<void> {
  const tmp = file + ".pending";
  const until = Date.now() + 10_000;
  let fd;
  for (;;) {
    signal?.throwIfAborted();
    try {
      fd = await open(tmp, "wx", mode);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (Date.now() >= until) throw new Error(`Timed out waiting to write ${file}. Retry after other runs finish. If a writer crashed, remove ${tmp} once all writers have stopped.`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  let published = false;
  try {
    try {
      const value = await update();
      if (value === undefined) return;
      await fd.writeFile(value, "utf8");
    } finally {
      await fd.close();
    }
    signal?.throwIfAborted();
    await rename(tmp, file);
    published = true;
  } finally {
    // The lock goes; a failure to remove it never hides why the update failed.
    if (!published) await unlink(tmp).catch(() => {});
  }
}
