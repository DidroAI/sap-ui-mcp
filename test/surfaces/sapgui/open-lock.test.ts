import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopOpenLockPath, lockDesktopOpen } from "../../../src/surfaces/sapgui/open-lock.js";

const busy = "Another desktop session is opening";
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
// Unique per run, so parallel runs of this file do not meet.
const scope = (n: string) => `open-lock-test-${process.pid}-${Date.now()}-${n}`;

describe("desktop open lock", () => {
  test("without SAP_TEST_OPEN_LOCK_SCOPE the name is one per OS user, as before", () => {
    const user = sha("/home/alice");
    expect(desktopOpenLockPath({}, "linux", "/home/Alice")).toBe(`\0sap-ui-automation-desktop-open-${user}`);
    expect(desktopOpenLockPath({ SAP_TEST_OPEN_LOCK_SCOPE: "" }, "linux", "/home/alice")).toBe(`\0sap-ui-automation-desktop-open-${user}`);
    expect(desktopOpenLockPath({}, "win32", "C:\\Users\\Alice")).toBe(`\\\\.\\pipe\\sap-ui-automation-desktop-open-${sha("c:\\users\\alice")}`);
    expect(desktopOpenLockPath({}, "darwin", "/Users/alice")).toBe(join(tmpdir(), `sap-ui-automation-desktop-open-${sha("/users/alice")}.sock`));
  });

  test("SAP_CLI_STATE_DIR does not split the lock: servers on one desktop take turns whatever their state dir", () => {
    const plain = desktopOpenLockPath({}, "linux", "/home/alice");
    expect(desktopOpenLockPath({ SAP_CLI_STATE_DIR: "/tmp/a" }, "linux", "/home/alice")).toBe(plain);
    expect(desktopOpenLockPath({ SAP_CLI_STATE_DIR: "/tmp/b/" }, "linux", "/home/alice")).toBe(plain);
    expect(desktopOpenLockPath({ SAP_CLI_STATE_DIR: "C:\\S" }, "win32", "C:\\Users\\Alice")).toBe(desktopOpenLockPath({}, "win32", "C:\\Users\\Alice"));
  });

  test("SAP_TEST_OPEN_LOCK_SCOPE gives another name of the same length", () => {
    const plain = desktopOpenLockPath({}, "darwin", "/Users/alice");
    const scoped = desktopOpenLockPath({ SAP_TEST_OPEN_LOCK_SCOPE: "/tmp/a" }, "darwin", "/Users/alice");
    expect(scoped).not.toBe(plain);
    expect(scoped.length).toBe(plain.length);
    expect(desktopOpenLockPath({ SAP_TEST_OPEN_LOCK_SCOPE: "/tmp/a" }, "linux", "/home/alice")).toBe(desktopOpenLockPath({ SAP_TEST_OPEN_LOCK_SCOPE: "/tmp/a" }, "linux", "/home/alice"));
    expect(desktopOpenLockPath({ SAP_TEST_OPEN_LOCK_SCOPE: "/tmp/a" }, "linux", "/home/alice")).not.toBe(desktopOpenLockPath({ SAP_TEST_OPEN_LOCK_SCOPE: "/tmp/b" }, "linux", "/home/alice"));
  });

  test("two different scopes do not block each other", async () => {
    const first = await lockDesktopOpen({ SAP_TEST_OPEN_LOCK_SCOPE: scope("a") });
    try {
      const second = await lockDesktopOpen({ SAP_TEST_OPEN_LOCK_SCOPE: scope("b") });
      await second();
    } finally { await first(); }
  });

  test("the same scope blocks until released", async () => {
    const env = { SAP_TEST_OPEN_LOCK_SCOPE: scope("same") };
    const first = await lockDesktopOpen(env);
    try {
      await expect(lockDesktopOpen(env)).rejects.toThrow(busy);
    } finally { await first(); }
    const again = await lockDesktopOpen(env);
    await again();
  });
});
