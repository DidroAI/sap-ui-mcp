/**
 * Fiori speed (SAP-178, SAP-6): where the time of a call goes, by phase; the wait after UI5 is idle only as long as
 * something still moves (ui5Settle) once UI5's autowaiter said so; a look on a page that has not changed since it was
 * read gives that read again. Each gain keeps the reads as late as before: the wait still runs when the autowaiter did
 * not say idle, the read runs again when anything changed, was pending, or could not be told, and after every action.
 * Synthetic: fake tabs and the UI5 stand-in (fiori-fixtures); the real DOM is in surfaces/fiori/speed-chrome.test.ts.
 * On the fake clock: the waits take no real time, and a time measured (a phase, a settle, a press) is the one the code
 * took by its own timers, not what a loaded runner added, so the upper bounds hold there too (Windows CI failed 2 of
 * 8 runs on the phases' order when timers came late).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { Phases } from "../../../src/core/phases.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { ui5Settle } from "../../../src/surfaces/fiori/watch.js";
import { useFakeClock } from "../../helpers/advancing-fake-clock.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
/** The hold after an action, as ui5Idle keeps it in the page. */
const ACT_HOLD_MS = 1500;
afterEach(removePage);
useFakeClock();
// A press another test file made on this global less than 1.5 s ago would hold the idle waits here (page/idle.ts inActHold).
beforeEach(() => {
  delete g.__sapMcpInput;
});

describe("Phases: each phase's own time", () => {
  test("a phase inside another counts once; since leaves out the phases before it", async () => {
    const p = new Phases();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await p.time("look", async () => {
      await wait(10);
      await p.time("idle", () => wait(60), () => "waitForUI5 60 ms");
    });
    const mid = Date.now();
    // Far apart from the look's 10 ms: a CI runner's timers came 12 ms late, and the two swapped places.
    await p.time("act", () => wait(45));
    const all = p.text(0) as string;
    expect(all).toMatch(/^\d+ ms: idle \d+ \(waitForUI5 60 ms\), act \d+, look \d+$/);
    const idle = Number(/idle (\d+)/.exec(all)?.[1]);
    const look = Number(/look (\d+)/.exec(all)?.[1]);
    expect(idle).toBeGreaterThanOrEqual(55);
    // The look's own time: its 10 ms, not the idle inside it.
    expect(look).toBeLessThan(idle);
    expect(p.text(mid)).toMatch(/^\d+ ms: act \d+$/);
    expect(p.text(Date.now() + 1000)).toBeUndefined();
  });

  test("repeated phases are counted", async () => {
    const p = new Phases();
    for (let i = 0; i < 3; i++) await p.time("read", async () => {});
    expect(p.text()).toMatch(/read 3× \d+/);
  });

  test("a full batch on a launchpad of several frames is counted whole; a line whose first phases were dropped says so", async () => {
    const p = new Phases();
    const since = Date.now();
    // 20 steps of a batch, 5 frames: about 30 phases a step.
    for (let i = 0; i < 20 * 30; i++) await p.time(i % 30 === 0 ? "act" : "read", async () => {});
    expect(p.text(since)).toMatch(/act 20× /);
    expect(p.text(since)).not.toContain("not whole");
    for (let i = 0; i < 5000; i++) await p.time("read", async () => {});
    expect(p.text(since)).toEndWith(" (not whole: the first phases were dropped)");
    const later = Date.now() + 1;
    await new Promise((r) => setTimeout(r, 2));
    await p.time("act", async () => {});
    expect(p.text(later)).toMatch(/^\d+ ms: act \d+$/);
  });
});

/** A UI5 page in a fake tab: each in-page function the driver runs is answered by name, and counted. */
class FakePage {
  view = 'PAGE Sales Order 4711 (#SalesOrder-display)\n  Input #name "Name": "A"';
  /** The page's change token (pageWatch); "" when nothing watches it. */
  token = "doc1:1";
  watching = false;
  /** What a quick idle look answers. */
  quick: "idle" | "busy" = "idle";
  idleNote = "idle (waitForUI5, 120 ms)";
  /** What ui5Settle answers; a function to play the page moving meanwhile. */
  settle: number | (() => number) = 3;
  ran: string[] = [];
  sleeps: number[] = [];
  /** What each wait (ui5Idle, not its quick look) was asked with. */
  idleArgs: Record<string, unknown>[] = [];
  /** How long a wait (ui5Idle, not its quick look) takes in the page: ACT_HOLD_MS plays the hold after an action. */
  idleMs = 0;
  /** For how long the hold after an action alone kept that wait going, as the page says it when asked (sayHeld). */
  heldMs = 0;
  /** Run in the middle of a read: the page changes while it is read. */
  duringRead: (() => void) | undefined = undefined;
  readonly frame = {
    isDetached: () => false,
    url: () => "https://host/sap/bc/ui2/flp?sap-client=100#SalesOrder-display",
    evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
      const a = arg as Record<string, unknown> | undefined;
      if (fn.name === "ui5Idle" && !a?.quick) {
        this.idleArgs.push(a ?? {});
        if (this.idleMs) await new Promise((r) => setTimeout(r, this.idleMs));
      }
      return this.run(fn.name, a);
    },
    waitForLoadState: async () => {},
    locator: () => ({ first: () => ({ click: async () => this.ran.push("click"), evaluate: async () => false }) }),
  };
  run(name: string, arg?: Record<string, unknown>): unknown {
    if (name === "ui5Idle") {
      this.ran.push(arg?.quick ? "quick" : "idle");
      if (arg?.quick) return this.quick;
      return arg?.sayHeld && this.heldMs ? this.idleNote.replace(/(?= \[waited on |$)/, ` [held ${this.heldMs} ms]`) : this.idleNote;
    }
    this.ran.push(name || "inline");
    switch (name) {
      case "ui5Settle":
        return typeof this.settle === "function" ? this.settle() : this.settle;
      case "pageWatch":
        if (arg?.op === "start") this.watching = true;
        return this.watching ? this.token : "";
      case "ui5Look": {
        const v = this.view;
        this.duringRead?.();
        return v;
      }
      case "ui5Info":
        return { ui5: true, launchpad: true, title: "Sales Order", intent: "SalesOrder-display", system: "S4D", client: "100", user: "TESTER", sources: {} };
      case "ui5Logon":
        return false;
      case "ui5TablesLoading":
        return [];
      case "ui5Control":
        return { status: "TARGET", note: "Button #b" };
      case "":
        return "ui5";
      default:
        return undefined;
    }
  }
  tab(): ChromeTab {
    const page = {
      frames: () => [this.frame],
      mainFrame: () => this.frame,
      url: () => this.frame.url(),
      title: async () => "Sales Order",
      keyboard: { press: async () => void this.ran.push("key") },
      waitForTimeout: async (ms: number) => void this.sleeps.push(ms),
      waitForLoadState: async () => {},
      context: () => ({ request: { get: async () => ({ status: () => 200, headers: () => ({}), ok: () => true, text: async () => "" }) } }),
    };
    return { id: "T1", title: "Sales Order", url: page.url(), page } as unknown as ChromeTab;
  }
  count(name: string): number {
    return this.ran.filter((x) => x === name).length;
  }
}

const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1", transaction: "SalesOrder-display" };
const driverOn = (p: FakePage) => new FioriDriver(p.tab(), INFO, 1, { recordReplay: true, idleTimeoutMs: 2000 });

describe("idle: the wait after UI5 is idle", () => {
  test("UI5's autowaiter said idle: no fixed 300 ms, the page is asked whether anything still moves", async () => {
    for (const note of ["idle (waitForUI5, 120 ms)", "idle (requests and busy state, 900 ms)"]) {
      const p = new FakePage();
      p.idleNote = note;
      await driverOn(p).act({ do: "key", key: "Enter" });
      expect(p.count("ui5Settle")).toBe(1);
      expect(p.sleeps).toEqual([]);
    }
  });

  test("the busy state alone said idle (RecordReplay off or it ran out), or a frame changed: the fixed 300 ms, as before", async () => {
    for (const note of ["idle (busy state, 40 ms)", "idle (busy state; UI5 still waits on a timer, 15000 ms)", "frame changed (Execution context was destroyed)"]) {
      const p = new FakePage();
      p.idleNote = note;
      await driverOn(p)
        .act({ do: "key", key: "Enter" })
        .catch(() => {});
      expect(p.count("ui5Settle")).toBe(0);
      expect(p.sleeps).toContain(300);
    }
  });

  test("an action that moved the address (an app opening, Back): the fixed 300 ms, for the app's frame to come", async () => {
    const p = new FakePage();
    const tab = p.tab();
    const page = (tab as unknown as { page: { keyboard: { press: () => Promise<void> } } }).page;
    let url = p.frame.url();
    p.frame.url = () => url;
    (page as unknown as { url: () => string }).url = () => url;
    page.keyboard.press = async () => {
      url = url.replace("#SalesOrder-display", "#Shell-startGUI?sap-ui2-tcode=VA03");
    };
    await new FioriDriver(tab, INFO, 1, { recordReplay: true, idleTimeoutMs: 2000 }).act({ do: "key", key: "Enter" });
    expect(p.count("ui5Settle")).toBe(0);
    expect(p.sleeps).toEqual([300]);
  });

  /**
   * A press whose route begins `lateMs` after the press, past the autowaiter's idle (-1: none); real sleeps. `waitMs`:
   * how long the page's wait after the press lasts. `heldMs`: for how long of it the hold after an action alone kept it
   * going, as the page says it (UI5 had nothing to wait for in that time); 0: work ended the wait.
   */
  const press = async (lateMs: number, settle: number | (() => number) = 3, waitMs = 0, heldMs = 0) => {
    const p = new FakePage();
    p.settle = settle;
    p.idleMs = waitMs;
    p.heldMs = heldMs;
    const tab = p.tab();
    const page = (tab as unknown as { page: Record<string, unknown> }).page;
    let url = p.frame.url();
    p.frame.url = () => url;
    page.url = () => url;
    page.waitForTimeout = (ms: number) => {
      p.sleeps.push(ms);
      return new Promise((r) => setTimeout(r, ms));
    };
    p.frame.locator = () => ({
      first: () => ({
        click: async () => {
          if (lateMs >= 0) setTimeout(() => (url = url.replace("#SalesOrder-display", "#SalesOrder-change")), lateMs);
          return p.ran.push("click");
        },
        evaluate: async () => false,
      }),
    });
    const d = new FioriDriver(tab, INFO, 1, { recordReplay: true, idleTimeoutMs: 2000 });
    const t0 = Date.now();
    const said = await d.act({ do: "click", id: "b" });
    // `url`: the address when the press answered.
    return { p, ms: Date.now() - t0, url, said, timing: String(d.timing(t0)) };
  };

  test("a press whose route begins after the autowaiter said idle: still seen, the page waited for again", async () => {
    const { p, url } = await press(150);
    expect(url).toEndWith("#SalesOrder-change");
    // The press's idle, then the route's: two waits, the second for the new route.
    expect(p.count("idle")).toBe(2);
    expect(p.sleeps.filter((ms) => ms === 150).length).toBeGreaterThanOrEqual(2);
  });

  test("a press whose wait no hold kept going and whose route does not change: its address watched as long as the fixed wait left out, then done", async () => {
    const { p, ms } = await press(-1);
    expect(p.count("idle")).toBe(1);
    expect(ms).toBeGreaterThanOrEqual(290);
    expect(ms).toBeLessThan(1000);
    // The fixed wait already ran (the page could not tell): no watch on top of it.
    const fixed = await press(-1, -1);
    expect(fixed.p.sleeps).toEqual([300]);
  });

  // 0.9.0, the hunt's perf finding F8: the 300 ms watch came from the time a wait could end 100 ms after a press. Since
  // #243 the page holds every wait ACT_HOLD_MS from the press. The time that hold alone kept the wait going, UI5 with
  // nothing to wait for, is time the route had to begin: the watch is that much shorter, and a route that began is
  // seen in the address when the wait ends. 2.4 presses a Fiori run paid the 300 ms (timing samples 2026-12-17/18).
  test("a press the hold alone kept waiting (UI5 idle from the first question): the address is read once, no 300 ms watch on top", async () => {
    const { p, ms, said, timing } = await press(-1, 3, ACT_HOLD_MS, 1400);
    expect(p.count("idle")).toBe(1);
    expect(p.sleeps).toEqual([]);
    expect(ms).toBeGreaterThanOrEqual(ACT_HOLD_MS);
    expect(ms).toBeLessThan(ACT_HOLD_MS + 250);
    // What the page said of its hold is for the driver and the timing line: the answer is the one it was.
    expect(p.idleArgs.every((a) => a.sayHeld === true)).toBe(true);
    expect(said).toBe("click Button #b; idle (waitForUI5, 120 ms)");
    expect(timing).toMatch(/\bidle \d+ \(waitForUI5 120 ms \[held 1400 ms\]\)/);
    expect(timing).toMatch(/\broute \d\b/);
  });

  test("a press whose route begins within the hold, by work the autowaiter does not count (FIN-08's kind): seen when the hold ends, the route waited for and the page asked again", async () => {
    for (const late of [400, 1100, 1450]) {
      const { p, url, ms } = await press(late, 3, ACT_HOLD_MS, 1400);
      expect([late, url.endsWith("#SalesOrder-change")]).toEqual([late, true]);
      // The press's wait, then the route's: the address quiet for its 700 ms, and the page asked again.
      expect([late, p.count("idle")]).toEqual([late, 2]);
      expect([late, ms >= ACT_HOLD_MS + 700]).toEqual([late, true]);
    }
  });

  // Review of #343: the hold is no reason to leave the watch out after a wait that work ended. A route may begin when
  // a request has ended, by a step UI5 does not count, as it may after a press (#231): the 300 ms are for that.
  test("a press whose wait work ended, at the hold's end or after it (a request of 1.5 s, of 3 s): watched its 300 ms as before, and a route that begins 100 ms after the wait is waited for", async () => {
    for (const waitMs of [ACT_HOLD_MS, 3000]) {
      const still = await press(-1, 3, waitMs);
      expect([waitMs, still.p.sleeps]).toEqual([waitMs, [150, 150]]);
      expect(still.timing).not.toContain("[held");
      const moved = await press(waitMs + 100, 3, waitMs);
      // The address when the press answered: the new one, its route waited for and the page asked again.
      expect([waitMs, moved.url.endsWith("#SalesOrder-change")]).toEqual([waitMs, true]);
      expect([waitMs, moved.p.count("idle")]).toEqual([waitMs, 2]);
    }
  });

  test("a press whose wait work kept going until shortly before the hold ended: the address is watched for what is left of the 300 ms", async () => {
    // UI5 had work until 200 ms before the wait ended (a popup's timer): 100 ms of the watch are left, one look more.
    const still = await press(-1, 3, ACT_HOLD_MS, 200);
    expect(still.p.sleeps).toEqual([150]);
    // A route that begins in that time is waited for.
    const moved = await press(ACT_HOLD_MS + 60, 3, ACT_HOLD_MS, 200);
    expect(moved.url).toEndWith("#SalesOrder-change");
    expect(moved.p.count("idle")).toBe(2);
    // 300 ms and more of the hold alone: nothing is left to watch.
    expect((await press(-1, 3, ACT_HOLD_MS, 300)).p.sleeps).toEqual([]);
    expect((await press(-1, 3, ACT_HOLD_MS, 299)).p.sleeps).toEqual([150]);
  });

  test("several UI5 frames: the watch is as long as the frame the hold kept going the shortest needs", async () => {
    const twoFrames = async (held: [number, number]) => {
      const p = new FakePage();
      const tab = p.tab();
      const page = (tab as unknown as { page: Record<string, unknown> }).page;
      // A second UI5 frame (an app in its own frame): each frame says how long its own hold kept its wait going.
      const second = { ...p.frame };
      const answers = new Map<unknown, number>([
        [p.frame, held[0]],
        [second, held[1]],
      ]);
      for (const f of [p.frame, second] as (typeof p.frame)[]) {
        const evaluate = f.evaluate;
        f.evaluate = async (fn, arg) => {
          p.heldMs = answers.get(f) ?? 0;
          return evaluate(fn, arg);
        };
      }
      page.frames = () => [p.frame, second];
      page.waitForTimeout = (ms: number) => {
        p.sleeps.push(ms);
        return new Promise((r) => setTimeout(r, ms));
      };
      await new FioriDriver(tab, INFO, 1, { recordReplay: true, idleTimeoutMs: 2000 }).act({ do: "click", id: "b" });
      return p.sleeps;
    };
    // The launchpad's frame got no input (no hold there): the whole watch, as before.
    expect(await twoFrames([0, 1400])).toEqual([150, 150]);
    expect(await twoFrames([1400, 0])).toEqual([150, 150]);
    expect(await twoFrames([1400, 200])).toEqual([150]);
    expect(await twoFrames([1400, 1400])).toEqual([]);
  });

  test("a key (not a press): no watch of the address", async () => {
    const p = new FakePage();
    await driverOn(p).act({ do: "key", key: "Enter" });
    expect(p.sleeps).toEqual([]);
  });

  test("a look's wait (no action running): the page is asked, no fixed 300 ms", async () => {
    const p = new FakePage();
    await driverOn(p).look({ compact: true });
    expect(p.count("ui5Settle")).toBe(1);
    expect(p.sleeps).toEqual([]);
  });

  test("a look's wait asks UI5 at once (the session left the page alone); the wait after an action does not", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    await d.look({ compact: true });
    expect(p.idleArgs.map((a) => a.atOnce)).toEqual([true]);
    await d.act({ do: "key", key: "Enter" });
    await d.act({ do: "key", key: "Tab" });
    expect(p.idleArgs.slice(1).map((a) => a.atOnce)).toEqual([undefined, undefined]);
    // The look right after an action reads without a wait of its own (the action's wait was the page's).
    await d.look({ compact: true });
    expect(p.idleArgs).toHaveLength(3);
    // A look later (the page left alone for a second) waits again, at once.
    await new Promise((r) => setTimeout(r, 1000));
    await d.look({ compact: false });
    expect(p.idleArgs.map((a) => a.atOnce)).toEqual([true, undefined, undefined, true]);
  });

  test("a look that scrolls a table to read its rows moved the page itself: the wait after each scroll is not at once", async () => {
    const p = new FakePage();
    const base = p.run.bind(p);
    let first = 0;
    p.run = (name: string, arg?: Record<string, unknown>) => {
      if (name === "ui5Control" && arg?.op === "scroll") {
        p.ran.push("scroll");
        first = Number(arg.how);
        return { status: "DONE", note: "scrolled" };
      }
      if (name === "ui5Look" && arg?.id === "tbl") {
        p.ran.push("ui5Look");
        const rows = [0, 1].map((i) => `  row ${first + i} #tbl-rows-row${i}: Item="${first + i}"`);
        return [`Table #tbl "Items" (10 rows, 2 drawn)`, ...(first === 0 ? ["NOTE rows 4-5: the table shows rows 0-1 of 10; they are not drawn."] : []), ...rows].join("\n");
      }
      return base(name, arg);
    };
    const view = await driverOn(p).look({ compact: true, id: "tbl", rows: { from: 4, to: 5 } });
    expect(view).toContain('row 4: Item="4"');
    expect(p.count("scroll")).toBe(2);
    // The look's own wait at once; the two after its scrolls (to the rows, and back) as after an action.
    expect(p.idleArgs.map((a) => a.atOnce)).toEqual([true, undefined, undefined]);
  });

  test("the page cannot tell (an older UI5, an error): the fixed 300 ms", async () => {
    for (const settle of [-1, () => {
      throw new Error("Execution context was destroyed");
    }] as (number | (() => number))[]) {
      const p = new FakePage();
      p.settle = settle;
      await driverOn(p).act({ do: "key", key: "Enter" });
      expect(p.count("ui5Settle")).toBe(1);
      expect(p.sleeps).toEqual([300]);
    }
  });
});

describe("look: a page that has not changed since it was read is not read again", () => {
  test("unchanged, nothing pending: the read is given again, without a wait and without reading the page", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    const first = await d.look({ compact: true });
    expect(p.count("ui5Look")).toBe(1);
    expect(p.count("idle")).toBe(1);
    const again = await d.look({ compact: true });
    expect(again).toBe(first);
    expect(p.count("ui5Look")).toBe(1);
    expect(p.count("idle")).toBe(1);
    expect(p.count("quick")).toBe(1);
  });

  test("the page changed (its token), something is pending, or the watch is gone: read again", async () => {
    const cases: [string, (p: FakePage) => void][] = [
      ["a change", (p) => (p.token = "doc1:2")],
      ["a new document", (p) => (p.token = "doc2:1")],
      ["nothing watches it", (p) => (p.watching = false)],
      ["a request open", (p) => (p.token = "busy")],
      ["UI5 busy", (p) => (p.quick = "busy")],
    ];
    for (const [what, change] of cases) {
      const p = new FakePage();
      const d = driverOn(p);
      await d.look({ compact: true });
      change(p);
      p.view = `${p.view}\n  Text #t "${what}"`;
      expect([what, (await d.look({ compact: true })).includes(`Text #t "${what}"`)]).toEqual([what, true]);
      expect([what, p.count("ui5Look")]).toEqual([what, 2]);
    }
  });

  test("the page changed while it was read: that read is not given again", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    p.duringRead = () => {
      p.token = "doc1:2";
      p.view = `${p.view}\n  Text #late "came during the read"`;
      p.duringRead = undefined;
    };
    const first = await d.look({ compact: true });
    expect(first).not.toContain("came during the read");
    expect(await d.look({ compact: true })).toContain("came during the read");
    expect(p.count("ui5Look")).toBe(2);
  });

  test("a request open when the read began: not kept", async () => {
    const p = new FakePage();
    p.token = "busy";
    const d = driverOn(p);
    await d.look({ compact: true });
    p.token = "doc1:1";
    await d.look({ compact: true });
    expect(p.count("ui5Look")).toBe(2);
  });

  test("after an action of the session's own, read again even when the page says it did not change", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    await d.look({ compact: true });
    await d.act({ do: "key", key: "Enter" });
    await d.look({ compact: true });
    expect(p.count("ui5Look")).toBe(2);
  });

  test("another frame, or another address: read again", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    await d.look({ compact: true });
    const url = p.frame.url;
    p.frame.url = () => `${url()}&x=1`;
    await d.look({ compact: true });
    expect(p.count("ui5Look")).toBe(2);
  });

  test("only a plain look is given again, of its own kind: compact and full apart, never one control or rows", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    await d.look({ compact: true });
    await d.look({ compact: false });
    expect(p.count("ui5Look")).toBe(2);
    await d.look({ compact: false });
    await d.look({ compact: true });
    expect(p.count("ui5Look")).toBe(2);
    await d.look({ compact: true, page: true }).catch(() => {});
    await d.look({ compact: true, page: true }).catch(() => {});
    expect(p.count("ui5Look")).toBe(4);
  });
});

describe("timing: where the time of a call went, by phase", () => {
  test("look, idle (with how and how long), settle, read, act; since the call's start only", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    await d.look({ compact: true });
    await new Promise((r) => setTimeout(r, 5));
    const t0 = Date.now();
    await d.act({ do: "key", key: "Enter" });
    await d.look({ compact: true });
    const t = d.timing(t0) as string;
    expect(t).toMatch(/^\d+ ms: /);
    expect(t).toMatch(/\bidle \d+ \(waitForUI5 120 ms\)/);
    expect(t).toMatch(/\bsettle \d+/);
    expect(t).toMatch(/\bact \d+/);
    expect(t).toMatch(/\bread \d+/);
    // The look before the call is not in it: one read, the answer's.
    expect(t).not.toMatch(/read 2×/);
    const all = d.timing(0) as string;
    expect(all).toMatch(/read 2× /);
  });

  test("a look given again says so", async () => {
    const p = new FakePage();
    const d = driverOn(p);
    await d.look({ compact: true });
    await new Promise((r) => setTimeout(r, 5));
    const t0 = Date.now();
    await d.look({ compact: true });
    expect(d.timing(t0)).toMatch(/^\d+ ms: (?:watch \d+, look \d+ \(unchanged\)|look \d+ \(unchanged\), watch \d+)$/);
  });
});

describe("ui5Settle: waits while something moves, not longer", () => {
  /** A page with the animations, jQuery timers and controls given. */
  function moving(o: { animations?: () => unknown[]; jqTimers?: () => unknown[]; controls?: FakeControl[] }) {
    installPage(o.controls ?? []);
    (g.document as Record<string, unknown>).getAnimations = o.animations ?? (() => []);
    if (o.jqTimers) g.jQuery = { get timers() {
      return (o.jqTimers as () => unknown[])();
    } };
  }
  afterEach(() => {
    delete g.jQuery;
  });
  const anim = (until: number, end = 300) => ({ get playState() {
    return Date.now() < until ? "running" : "finished";
  }, effect: { getComputedTiming: () => ({ endTime: end }) } });

  test("nothing moves: back at once (the quiet time only)", async () => {
    moving({});
    const ms = await ui5Settle({ maxMs: 1000, quietMs: 40 });
    expect(ms).toBeGreaterThanOrEqual(40);
    expect(ms).toBeLessThan(400);
  });

  test("a CSS transition running: until it ends", async () => {
    const until = Date.now() + 250;
    moving({ animations: () => [anim(until)] });
    const ms = await ui5Settle({ maxMs: 1000, quietMs: 40 });
    expect(Date.now()).toBeGreaterThanOrEqual(until + 40);
    expect(ms).toBeLessThan(900);
  });

  test("an animation that runs forever (a busy indicator's dots) is no wait", async () => {
    moving({ animations: () => [anim(Date.now() + 60_000, Number.POSITIVE_INFINITY)] });
    expect(await ui5Settle({ maxMs: 1000, quietMs: 40 })).toBeLessThan(400);
  });

  test("a jQuery animation, a popup opening, a NavContainer sliding: until each ends", async () => {
    const until = Date.now() + 200;
    moving({ jqTimers: () => (Date.now() < until ? [{}] : []) });
    await ui5Settle({ maxMs: 1000, quietMs: 40 });
    expect(Date.now()).toBeGreaterThanOrEqual(until + 40);
    removePage();
    const until2 = Date.now() + 200;
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "dlg" });
    (dlg as unknown as { oPopup: unknown }).oPopup = { getOpenState: () => (Date.now() < until2 ? "OPENING" : "OPEN") };
    moving({ controls: [dlg] });
    await ui5Settle({ maxMs: 1000, quietMs: 40 });
    expect(Date.now()).toBeGreaterThanOrEqual(until2 + 40);
    removePage();
    const until3 = Date.now() + 200;
    const nav = new FakeControl({ type: "sap.m.NavContainer", id: "nav", isA: ["sap.m.NavContainer"] });
    Object.defineProperty(nav, "_bNavigating", { get: () => Date.now() < until3 });
    moving({ controls: [nav] });
    await ui5Settle({ maxMs: 1000, quietMs: 40 });
    expect(Date.now()).toBeGreaterThanOrEqual(until3 + 40);
  });

  test("moving for longer than the cap: back at the cap", async () => {
    moving({ animations: () => [anim(Date.now() + 60_000)] });
    const ms = await ui5Settle({ maxMs: 200, quietMs: 40 });
    expect(ms).toBeGreaterThanOrEqual(200);
    expect(ms).toBeLessThan(700);
  });

  test("no UI5: -1 (the driver waits its fixed time)", async () => {
    delete g.sap;
    g.window = g;
    expect(await ui5Settle({ maxMs: 200, quietMs: 40 })).toBe(-1);
  });
});

describe("ui5Idle quick: one look, no wait", () => {
  function page(o: { busyEl?: boolean; hasToWait?: () => boolean; open?: number } = {}) {
    installPage([]);
    const loads: unknown[] = [];
    const sap = g.sap as { ui: { require: (n: unknown, ok?: unknown) => unknown } };
    const base = sap.ui.require;
    sap.ui.require = (n: unknown, ok?: unknown) => {
      if (Array.isArray(n)) {
        loads.push(n);
        return undefined;
      }
      if (n === "sap/ui/test/autowaiter/_autoWaiter") return o.hasToWait ? { hasToWait: o.hasToWait, getWaiters: () => [] } : undefined;
      if (n === "sap/ui/core/Component") return { registry: { all: () => ({}) } };
      return base(n);
    };
    const busy = { offsetWidth: 10, closest: () => null, classList: { contains: () => false } };
    (g.document as Record<string, unknown>).querySelectorAll = (sel: string) => (o.busyEl && sel.includes("sapUiLocalBusyIndicator") ? [busy] : []);
    g.getComputedStyle = () => ({ visibility: "visible" });
    if (o.open !== undefined) g.__sapMcpXhr = { sweep: () => {}, sent: { size: o.open } };
    return { loads };
  }
  afterEach(() => {
    delete g.__sapMcpXhr;
  });

  test("nothing pending: idle, at once, and RecordReplay is not loaded", async () => {
    const { loads } = page();
    const t0 = Date.now();
    expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("idle");
    expect(Date.now() - t0).toBeLessThan(50);
    expect(loads).toEqual([]);
  });

  test("a busy indicator, the autowaiter waiting, a request open: busy", async () => {
    page({ busyEl: true });
    expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
    removePage();
    page({ hasToWait: () => true });
    expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
    removePage();
    page({ hasToWait: () => {
      throw new Error("broken");
    } });
    expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
    removePage();
    page({ open: 1 });
    expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
  });
});

describe("diagnose: what UI5's autowaiter waited on, in the timing line only", () => {
  /** RecordReplay with an autowaiter that waits `ms` on one 1000 ms timer set by `fnBusy`, and logs it as UI5's does at DEBUG. */
  function page(ms: number) {
    installPage([]);
    const until = Date.now() + ms;
    const listeners: { onLogEntry: (e: unknown) => void }[] = [];
    let level = 1;
    const Log = {
      Level: { DEBUG: 4 },
      addLogListener: (l: { onLogEntry: (e: unknown) => void }) => listeners.push(l),
      removeLogListener: (l: unknown) => listeners.splice(listeners.indexOf(l as never), 1),
    };
    const logger = {
      setLevel: (l: number) => (level = l),
      getLevel: () => level,
    };
    const timeoutWaiter = {
      _oHasPendingLogger: logger,
      isEnabled: () => true,
      hasPending: () => {
        const on = Date.now() < until;
        if (on && level >= 4)
          for (const l of listeners)
            l.onLogEntry({
              message: "Found 1 blocking out of 3 tracked timeouts\nTimeout: ID: 77 Type: BLOCKING Status: TRACKED Delay: 1000 Initiator: undefined\nFunction: 'function(){}'\nStack: Error\n    at wrappedSetTimeout (https://host/sap/ui/test/autowaiter/_timeoutWaiter.js:1:2)\n    at fnBusy (https://host/resources/sap/ushell/Thing.js?x=1:120:7)\n    at y (z.js:1:1)",
            });
        return on;
      },
    };
    const AW = { getWaiters: () => [{ name: "timeoutWaiter", waiter: timeoutWaiter }], hasToWait: () => timeoutWaiter.hasPending() };
    const sap = g.sap as { ui: { require: (n: unknown, ok?: (x: unknown) => void) => unknown } };
    const base = sap.ui.require;
    const RR = {};
    sap.ui.require = (n: unknown, ok?: (x: unknown) => void) => {
      if (Array.isArray(n)) return void ok?.(RR);
      if (n === "sap/ui/test/RecordReplay") return RR;
      if (n === "sap/ui/test/autowaiter/_autoWaiter") return AW;
      if (n === "sap/base/Log") return Log;
      if (n === "sap/ui/core/Component") return { registry: { all: () => ({}) } };
      return base(n);
    };
    (g.document as Record<string, unknown>).querySelectorAll = () => [];
    return { level: () => level, listeners };
  }

  test("a wait over half a second says the timer, its delay and where it was set; the log is put back as it was", async () => {
    const p = page(800);
    const r = await ui5Idle({ timeoutMs: 5000, recordReplay: true, diagnose: true });
    expect(r).toMatch(/^idle \(waitForUI5, \d+ ms\) \[waited on a timer; 1000 ms timer set at fnBusy \(Thing\.js:120\)\]$/);
    expect(p.level()).toBe(1);
    expect(p.listeners).toEqual([]);
  });

  test("not asked, or a short wait: the note as before", async () => {
    page(800);
    expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    removePage();
    page(150);
    expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true, diagnose: true })).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
  });

  test("the driver keeps it out of the action's note and puts it in the timing line", async () => {
    const p = new FakePage();
    p.idleNote = "idle (waitForUI5, 1012 ms) [waited on a timer; 1000 ms timer set at fnBusy (Thing.js:120)]";
    const d = new FioriDriver(p.tab(), INFO, 1, { recordReplay: true, idleTimeoutMs: 2000, diagnose: true });
    const t0 = Date.now();
    const note = await d.act({ do: "key", key: "Enter" });
    expect(note).toBe("key Enter; idle (waitForUI5, 1012 ms)");
    expect(d.timing(t0)).toContain("(waitForUI5 1012 ms [waited on a timer; 1000 ms timer set at fnBusy (Thing.js:120)])");
  });

  test("with what the page says of its hold (sayHeld): both in the timing line, neither in the note", async () => {
    const p = new FakePage();
    p.idleNote = "idle (waitForUI5, 1503 ms) [waited on the hold after an action]";
    p.heldMs = 1400;
    const d = new FioriDriver(p.tab(), INFO, 1, { recordReplay: true, idleTimeoutMs: 2000, diagnose: true });
    const t0 = Date.now();
    expect(await d.act({ do: "key", key: "Enter" })).toBe("key Enter; idle (waitForUI5, 1503 ms)");
    expect(d.timing(t0)).toContain("(waitForUI5 1503 ms [held 1400 ms] [waited on the hold after an action])");
    // Only the page's own words after its note are taken for it: not the same words in what the wait was on.
    p.heldMs = 0;
    p.idleNote = "idle (waitForUI5, 1012 ms) [waited on a timer; 1000 ms timer set at f [held 9 ms] (Thing.js:120)]";
    expect(await d.act({ do: "key", key: "Enter" })).toBe("key Enter; idle (waitForUI5, 1012 ms)");
    expect(d.timing(t0)).toContain("; waitForUI5 1012 ms [waited on a timer; 1000 ms timer set at f [held 9 ms] (Thing.js:120)])");
  });
});

test("ui5Settle in a tab that is not shown: -1 (Chrome slows its timers there; the driver waits its fixed time)", async () => {
  installPage([]);
  (g.document as Record<string, unknown>).getAnimations = () => [];
  (g.document as Record<string, unknown>).visibilityState = "hidden";
  const t0 = Date.now();
  expect(await ui5Settle({ maxMs: 1000, quietMs: 40 })).toBe(-1);
  expect(Date.now() - t0).toBeLessThan(20);
});
