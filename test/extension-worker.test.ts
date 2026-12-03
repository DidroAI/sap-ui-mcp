/**
 * The extension's service worker (extension/background.js), a function at a time, with stand-ins
 * for chrome.*: how it boots after a restart and how often it asks a relay that said no.
 * extension-chrome.test.ts runs the whole worker in Chromium.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const bg = readFileSync(resolve(import.meta.dir, "../extension/background.js"), "utf8");

/** The source of a top-level function of background.js. */
function source(name: string): string {
  const start = bg.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  expect(start).toBeGreaterThanOrEqual(0);
  return bg.slice(start, bg.indexOf("\n}\n", start) + 2);
}
/** The top-level `const` lines of background.js with these names (those that exist). */
const consts = (...names: string[]) => names.map((n) => bg.match(new RegExp(`^const ${n} = .*$`, "m"))?.[0] ?? "").join("\n");
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("worker restart", () => {
  test("held tabs are held at once, and watched only after the earlier worker's attachments are released", async () => {
    const privateTabs = new Set<number>();
    const guarded: number[] = [];
    const chrome = { storage: { session: { get: async () => ({ privateTabs: [7, "x", 9] }) } } };
    const restorePrivate = new Function("chrome", "privateTabs", "guardTab", `${source("restorePrivate")}\nreturn restorePrivate;`)(chrome, privateTabs, (id: number) => guarded.push(id)) as (
      released: Promise<unknown>,
    ) => Promise<void>;
    let release!: () => void;
    const done = restorePrivate(new Promise<void>((r) => (release = r)));
    await flush();
    // Released after the guard attached, the release would detach the guard's own session.
    expect([...privateTabs]).toEqual([7, 9]);
    expect(guarded).toEqual([]);
    release();
    await done;
    expect(guarded).toEqual([7, 9]);
  });

  test("the boot hands the release to restorePrivate and does not release twice", () => {
    const boot = bg.slice(bg.indexOf("const bootInfo = "));
    expect(boot).toMatch(/const leftoversReleased = releaseLeftovers\(\)/);
    expect(boot).toMatch(/restorePrivate\(leftoversReleased\)/);
    expect(boot.match(/releaseLeftovers\(\)/g)).toHaveLength(1);
  });
});

describe("looking for the server", () => {
  /** ensureConnected and scheduleRetry, with a scan that ends in `reason`; returns the delay to the next try. */
  async function retryAfter(reason: string): Promise<number> {
    const delays: number[] = [];
    const run = new Function(
      "scanResult",
      "setTimeout",
      `${consts("MAX_BACKOFF_MS", "MAX_REFUSED_BACKOFF_MS", "REFUSALS")}
       let ws = null, connecting = null, failures = 0, retryTimer = null, nextScanAt = 0;
       const status = { state: "starting" };
       async function scan() { status.state = scanResult; return false; }
       ${source("scheduleRetry")}
       ${source("ensureConnected")}
       return ensureConnected({ force: true });`,
    );
    await run(reason, (_f: unknown, ms: number) => (delays.push(ms), 0));
    return delays.at(-1)!;
  }

  test("a wrong pairing code or a busy relay waits 30 s before the next try", async () => {
    expect(await retryAfter("wrong_code")).toBe(30000);
    expect(await retryAfter("busy")).toBe(30000);
  });

  test("no server yet: the next try is within 3 s", async () => {
    expect(await retryAfter("not_found")).toBeLessThanOrEqual(3000);
  });
});

describe("leftovers", () => {
  test("no write-only state, unused list or ignored argument; the side panel is not called a popup", () => {
    expect(bg).not.toMatch(/\bwsPort\b/);
    expect(bg).not.toMatch(/^const KINDS = /m);
    expect(bg).not.toMatch(/noteAgentTab\([^)]*,/);
    expect(bg).not.toMatch(/popup/i);
  });
});
