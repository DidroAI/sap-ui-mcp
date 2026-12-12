/**
 * Files in folders another person may have filled: a cloned repository, an
 * unpacked trace, a shared recordings folder. Nothing here reads or writes
 * through a link. A read opens the file itself only (no link, folder, pipe
 * or device). A write goes to a new temp file next to the target and is
 * renamed over it, which replaces a link there instead of following it.
 *
 * record/code-tools.ts has its own read for workflows (its own messages); it writes with atomicWrite, mode 0600.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The most a recording or trace may hold: far above what a recorder writes. */
export const MAX_RECORDING = 64 * 1024 * 1024;

const code = (e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code;

/** A path that is a link, a folder, a pipe or a device: it is never read. */
export class NotRegularFile extends Error {
  override name = "NotRegularFile";
  constructor(readonly path: string) {
    super(`${path} is a link or not a regular file, so it is not read. Put the file itself there.`);
  }
}

/** The bytes of the regular file at `path`, or undefined when nothing is there. Throws NotRegularFile, or when it is over `maxBytes`. */
export async function readRegularBytes(path: string, maxBytes: number): Promise<Buffer | undefined> {
  let file;
  try {
    // O_NOFOLLOW: a link as the last part of the path fails (ELOOP; EMLINK on FreeBSD). O_NONBLOCK: a FIFO does not hang the open.
    // No O_CREAT, so the mode is never used; CodeQL takes an open() without one for a file creation.
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600);
  } catch (e) {
    if (code(e) === "ENOENT") return undefined;
    if (code(e) === "ELOOP" || code(e) === "EMLINK" || code(e) === "EISDIR") throw new NotRegularFile(path);
    throw e;
  }
  try {
    // Windows has no O_NOFOLLOW: the open follows a link, and lstat then shows it was one.
    const [info, entry] = await Promise.all([file.stat(), lstat(path)]);
    if (!info.isFile() || !entry.isFile() || entry.dev !== info.dev || entry.ino !== info.ino) throw new NotRegularFile(path);
    if (info.size > maxBytes) throw new Error(`${path} is over the ${maxBytes} byte limit, so it is not read.`);
    return await file.readFile();
  } catch (e) {
    if (code(e) === "ENOENT") return undefined;
    throw e;
  } finally {
    await file.close();
  }
}

/** The text of the regular file at `path`, or undefined when nothing is there (see readRegularBytes). */
export async function readRegular(path: string, maxBytes = MAX_RECORDING): Promise<string | undefined> {
  return (await readRegularBytes(path, maxBytes))?.toString("utf8");
}

/** Whether `path` is a link (dangling or not). */
export const isLink = (path: string): Promise<boolean> =>
  lstat(path).then(
    (s) => s.isSymbolicLink(),
    () => false,
  );

/**
 * Writes `data` to `path` in one step: a new temp file next to it (`wx`, so
 * never through a link), renamed over `path`. A link at `path` is replaced,
 * and its target is left as it was. `mode` before the umask.
 */
export async function atomicWrite(path: string, data: string | Uint8Array, mode = 0o666): Promise<void> {
  const temp = join(dirname(path), `.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, data, { flag: "wx", mode });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/** Writes a file that must not exist yet. Anything at `path`, a link included, fails with EEXIST and is left as it was. */
export async function writeNew(path: string, data: string | Uint8Array, mode = 0o666): Promise<void> {
  const file = await open(path, "wx", mode);
  try {
    await file.writeFile(data);
  } catch (e) {
    await file.close();
    // Half a file would read as "exists" next time.
    await rm(path, { force: true });
    throw e;
  }
  await file.close();
}

/** Whether an error is "a file is there already". */
export const exists = (e: unknown): boolean => code(e) === "EEXIST";
