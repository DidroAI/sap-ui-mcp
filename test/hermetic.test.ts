import { expect, test } from "bun:test";

// The canary for test/setup.ts: if the preload stops running (bunfig.toml, a bun upgrade, a
// parallel worker that skips it), the shell's SAP_* settings reach the tests again, and this fails.
test("no SAP_* setting from the shell reaches the tests (test/setup.ts preload ran)", () => {
  const leaked = Object.keys(process.env).filter((k) => k.startsWith("SAP_") && !k.startsWith("SAP_TEST_"));
  expect(leaked, "bunfig.toml must keep [test] preload = [\"./test/setup.ts\"]").toEqual([]);
});
