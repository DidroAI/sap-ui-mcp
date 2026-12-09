import { expect, test } from "bun:test";
import { policyFromEnv } from "../src/core/guard.js";
import { Registry } from "../src/core/registry.js";
import type { Driver, SessionInfo } from "../src/core/types.js";
import { FakeSurface } from "./fakes.js";

/** A surface whose first discovery is slow: it read the tabs before X opened, and answers after a later discovery found X. */
function slowFirst() {
  const surface = new FakeSurface("webgui");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const fast = surface.discover.bind(surface);
  let calls = 0;
  surface.discover = async (): Promise<SessionInfo[]> => {
    calls++;
    if (calls === 1) {
      const before = await fast();
      await gate;
      return before;
    }
    return fast();
  };
  const closed: string[] = [];
  const open = surface.open.bind(surface);
  surface.open = async (info: SessionInfo): Promise<Driver> => {
    const d = await open(info);
    d.close = async () => void closed.push(info.id);
    return d;
  };
  return { surface, release, closed };
}

test("a slow discovery that read the tabs earlier does not close a driver a later one opened, nor forget its session", async () => {
  const { surface, release, closed } = slowFirst();
  const registry = new Registry([surface], policyFromEnv({}));
  const slow = registry.discover();
  surface.add({ id: "chrome:X", system: "ABA", client: "800", transaction: "VA03" });
  const hit = await registry.session("chrome:X");
  expect(hit.info.id).toBe("chrome:X");
  release();
  await slow;
  expect(closed).toEqual([]);
  // The session is still known and the same driver serves it.
  const again = await registry.session("chrome:X");
  expect(again.driver).toBe(hit.driver);
  expect(surface.opened).toBe(1);
  expect(registry.active).toBe("chrome:X");
});

test("the older discovery answers the newer list: a list number names the session resolve finds by it", async () => {
  const { surface, release } = slowFirst();
  const registry = new Registry([surface], policyFromEnv({}));
  const slow = registry.discover();
  surface.add({ id: "chrome:X", system: "ABA", client: "800", transaction: "VA03" });
  await registry.discover();
  release();
  const listed = await slow;
  expect(listed.sessions.map((s) => s.id)).toEqual(["chrome:X"]);
  expect(registry.resolve("1")?.id).toBe("chrome:X");
});
