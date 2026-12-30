/** Lock files and verified mode (sdk/lock.ts, sdk/verify.ts), and runVerified (sdk/cached.ts) over code and over a recording, on the fake SAP. */
import { describe, expect as bunExpect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ActionError } from "../../src/core/types.js";
import { FORMAT, parseTest, type SapTest, serializeTest } from "../../src/record/format.js";
import { connect, Drift, expect, identity, lockPathFor, parseLock, type ReplayDrift, runVerified, type Sap } from "../../src/sdk/index.js";
import { configFor } from "../../src/runner/config.js";
import { runTests } from "../../src/runner/run.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const temp = tempDirs();

const quick = { timeout: 300 };
const tmp = () => temp("sap-lock-");
const lockOf = async (file: string) => parseLock(await readFile(file, "utf8"));
const never = () => {
  throw new Error("the fallback must not be called");
};

/** ZA03: open, display an order, tick the rush box by its full id (a screen that moves its fields breaks it). */
async function display(sap: Sap, p: { order: string }) {
  await sap.step("Open", () => sap.okcode("/nZA03"));
  await sap.step("Display", async () => {
    await sap.set("ctxtZORD-VBELN", p.order);
    await sap.key("Enter");
  });
  await sap.step("Rush", () => sap.check("wnd[0]/usr/subHEAD:SAPMZA03:0301/chkZORD-RUSH"));
  await expect(sap.field("ZORD-KUNNR"), quick).toHaveValue("2200");
}

/** ZA01: create an order; `rush` ticks the box, a branch. */
async function create(sap: Sap, p: { customer: string; quantity: string; rush?: boolean }) {
  await sap.step("Open", () => sap.okcode("/nZA01"));
  await sap.step("Create", async () => {
    await sap.set("ctxtZORD-KUNNR", p.customer);
    await sap.set("txtZORD-MENGE", p.quantity);
    if (p.rush) await sap.check("chkZORD-RUSH");
    await sap.key("Enter");
  });
  await sap.step("Save", () => sap.save());
}

async function session(fake = new FakeSap()) {
  return { fake, sap: await connect({ surfaces: [fake], write: "on", ...quick }) };
}

describe("writing and verifying a lock", () => {
  test("a passing run writes the lock; the next run is verified with no fallback", async () => {
    const dir = await tmp();
    const lock = join(dir, "display.sap.lock.json");
    // With a trace (as the runner runs tests), the lock also holds the screen each action was done on.
    const sap = await connect({ surfaces: [new FakeSap()], write: "on", trace: { dir, name: "display" }, ...quick });
    const r1 = await runVerified(sap, display, { order: "5000" }, { lock, fallback: never });
    bunExpect(r1.passed).toBe(true);
    bunExpect(r1.written).toBe(true);
    bunExpect([r1.verified, r1.unverified]).toEqual([0, 4]);
    const l = await lockOf(lock);
    const entry = l.tests.display;
    bunExpect(l.format).toBe("sap-gui-lock/1");
    bunExpect(entry?.verified).toMatchObject({ system: "ABA", client: "800", surface: "webgui", runs: 1 });
    bunExpect(entry?.steps.map((s) => [s.step, s.ordinal, s.paths.length])).toEqual([
      ["Open", 1, 1],
      ["Display", 1, 1],
      ["Rush", 1, 1],
    ]);
    const enter = entry?.steps[1]?.paths[0]?.[1];
    bunExpect(enter?.action).toEqual({ do: "key", key: "Enter" });
    bunExpect(enter?.after).toMatchObject({ transaction: "ZA03", program: "SAPMZA03", screen: "300" });
    bunExpect(entry?.steps[1]?.paths[0]?.[0]?.on).toMatchObject({ program: "SAPMZA03", screen: "100" });

    const written = await readFile(lock, "utf8");
    const { sap: sap2 } = await session();
    const r2 = await runVerified(sap2, display, { order: "5000" }, { lock, fallback: never });
    bunExpect(r2.passed).toBe(true);
    bunExpect([r2.verified, r2.unverified, r2.fallbacks]).toEqual([4, 0, 0]);
    // A pass that confirms the lock as it is leaves the file alone: no diff in the repository.
    bunExpect(await readFile(lock, "utf8")).toBe(written);
    bunExpect((await lockOf(lock)).tests.display?.verified.runs).toBe(1);
  });

  test("connect({ verify }) checks each action; the availability screen appearing throws Drift at its action", async () => {
    const dir = await tmp();
    const lock = join(dir, "create.sap.lock.json");
    const first = await connect({ surfaces: [new FakeSap()], write: "on", verify: { lock, key: "create" }, ...quick });
    await create(first, { customer: "2200", quantity: "50" });
    await first.lock?.finish(true);

    const fake = new FakeSap();
    fake.available = 10;
    const sap = await connect({ surfaces: [fake], write: "on", verify: { lock, key: "create" }, ...quick });
    const e = await create(sap, { customer: "2200", quantity: "50" }).catch((x: unknown) => x);
    bunExpect(e).toBeInstanceOf(Drift);
    const d = e as Drift;
    bunExpect([d.step, d.ordinal, d.actionIndex, d.phase]).toEqual(["Create", 1, 2, "landing"]);
    bunExpect(d.expected.after.program).toBe("SAPMZA01");
    bunExpect(d.actual.after).toMatchObject({ program: "SAPLATP4", screen: "500" });
    bunExpect(d.screen).toContain("Availability Control");
    bunExpect(d.code).toBe('await sap.key("Enter");');
    bunExpect(d.site).toContain("lock.test.ts:");
    bunExpect(d.message).toContain('Drift in step "Create", action 3 (await sap.key("Enter");');
    bunExpect(d.message).toContain("--update-locks");
    bunExpect(JSON.parse(JSON.stringify(d))).toMatchObject({ step: "Create", phase: "landing", lock });
    // Nothing was saved: the code stopped at the drift.
    bunExpect(fake.orders.size).toBe(1);
  });

  test("a new error in the status bar is drift of phase check", async () => {
    const dir = await tmp();
    const lock = join(dir, "x.lock.json");
    const { sap } = await session();
    const fn = async (s: Sap) => s.step("Display", async () => {
      await s.okcode("/nZA03");
      await s.set("ctxtZORD-VBELN", "5000");
      await s.key("Enter");
    });
    bunExpect((await runVerified(sap, fn, {}, { lock })).passed).toBe(true);
    // The same screen, with an error SAP did not show when the lock was written.
    class Blocked extends FakeSap {
      override view(): string {
        return `${super.view()}${this.transaction === "ZA03" && this.screen === "300" ? "\nwnd[0]/sbar  status  E: Order 5000 is blocked" : ""}`;
      }
    }
    const r = await runVerified((await session(new Blocked())).sap, fn, {}, { lock });
    bunExpect(r.passed).toBe(false);
    bunExpect(r.drift?.phase).toBe("check");
    bunExpect(r.drift?.actual.status).toEqual({ type: "E", text: "Order 5000 is blocked" });
    bunExpect(r.drift?.message).toContain("SAP answered with E: Order 5000 is blocked");
    bunExpect(r.written).toBe(false);
    // An order that does not exist: ZA03 stays on its first screen, so the landing differs first.
    const fake = new FakeSap();
    fake.orders.delete("5000");
    const r2 = await runVerified((await session(fake)).sap, fn, {}, { lock });
    bunExpect(r2.drift?.phase).toBe("landing");
    bunExpect(r2.drift?.actual.status).toEqual({ type: "E", text: "Order 5000 does not exist" });
  });
});

describe("drift, fallback and overlays", () => {
  test("an extra popup: the fallback's repair runs inside the action, is saved as an overlay, and the next run needs no model", async () => {
    const dir = await tmp();
    const lock = join(dir, "display.sap.lock.json");
    await runVerified((await session()).sap, display, { order: "5000" }, { lock });

    const popup = () => {
      const f = new FakeSap();
      f.popupsFor.set("5000", [{ title: "Proceed", text: "Display the order anyway?", question: true }]);
      return f;
    };
    const seen: Drift[] = [];
    const r = await runVerified((await session(popup())).sap, display, { order: "5000" }, {
      lock,
      fallback: (d) => {
        seen.push(d);
        return { why: "SAP asks before it shows the order", place: "after", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }] };
      },
    });
    bunExpect(r.passed).toBe(true);
    bunExpect(seen.length).toBe(1);
    bunExpect([seen[0]?.step, seen[0]?.actionIndex, seen[0]?.phase]).toEqual(["Display", 1, "landing"]);
    bunExpect(seen[0]?.screen).toContain("Display the order anyway?");
    bunExpect(r.fallbacks).toBe(1);
    bunExpect(r.repairs).toEqual([{ step: "Display", ordinal: 1, actionIndex: 1, place: "after", why: "SAP asks before it shows the order", by: "fallback", did: ['{"do":"press","id":"wnd[1]/usr/btnSPOP-OPTION1"}'] }]);
    bunExpect(r.patches[0]).toContain('In step "Display", after action 2 (await sap.key("Enter");');
    bunExpect(r.patches[0]).toContain('await sap.press("wnd[1]/usr/btnSPOP-OPTION1");');
    const step = (await lockOf(lock)).tests.display?.steps.find((s) => s.step === "Display");
    bunExpect(step?.repairs).toMatchObject([{ index: 1, on: identity({ do: "key", key: "Enter" }), place: "after", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }] }]);
    // The run's own path is the lock's: the overlay is not a new path.
    bunExpect(step?.paths.length).toBe(1);

    // The same popup: the overlay answers it; the fallback is never asked.
    const again = await runVerified((await session(popup())).sap, display, { order: "5000" }, { lock, fallback: never });
    bunExpect(again.passed).toBe(true);
    bunExpect(again.fallbacks).toBe(0);
    bunExpect(again.repairs.map((x) => x.by)).toEqual(["lock"]);
    // No popup: the overlay is not needed and not applied.
    const plain = await runVerified((await session()).sap, display, { order: "5000" }, { lock, fallback: never });
    bunExpect(plain.passed).toBe(true);
    bunExpect(plain.repairs).toEqual([]);
  });

  test("a control that moved: act-phase drift, an 'instead' repair, applied from the lock next time", async () => {
    const dir = await tmp();
    const lock = join(dir, "display.sap.lock.json");
    await runVerified((await session()).sap, display, { order: "5000" }, { lock });
    const moved = () => {
      const f = new FakeSap();
      f.moved = true;
      return f;
    };
    const r = await runVerified((await session(moved())).sap, display, { order: "5000" }, {
      lock,
      fallback: (d) => {
        bunExpect([d.step, d.phase]).toEqual(["Rush", "act"]);
        return { why: "the header moved into another subscreen", place: "instead", actions: [{ do: "check", id: "wnd[0]/usr/subNEW:SAPMZA03:0310/chkZORD-RUSH", value: true }] };
      },
    });
    bunExpect(r.passed).toBe(true);
    bunExpect(r.patches[0]).toContain('replace action 1 (await sap.check("wnd[0]/usr/subHEAD:SAPMZA03:0301/chkZORD-RUSH");');
    const again = await runVerified((await session(moved())).sap, display, { order: "5000" }, { lock, fallback: never });
    bunExpect(again.passed).toBe(true);
    bunExpect(again.repairs.map((x) => [x.by, x.place])).toEqual([["lock", "instead"]]);
  });

  test("a repair that adds a write is refused, and the run fails with the Drift", async () => {
    const dir = await tmp();
    const lock = join(dir, "display.sap.lock.json");
    await runVerified((await session()).sap, display, { order: "5000" }, { lock });
    const fake = new FakeSap();
    fake.popupsFor.set("5000", [{ title: "Proceed", text: "Display?", question: true }]);
    let calls = 0;
    const r = await runVerified((await session(fake)).sap, display, { order: "5000" }, {
      lock,
      fallback: () => (calls++, { why: "save it", place: "after", actions: [{ do: "key", key: 11 }] }),
    });
    bunExpect(r.passed).toBe(false);
    bunExpect(calls).toBe(2);
    bunExpect(r.drift?.tried.join("\n")).toContain("a repair adds no write");
    bunExpect(r.error?.message).toContain("Tried: repair \"save it\": refused:");
    bunExpect(fake.acts.some((a) => a.do === "key" && (a.key === 11 || a.key === "11"))).toBe(false);
    bunExpect((await lockOf(lock)).tests.display?.steps[1]?.repairs).toBeUndefined();
  });

  test("an invented value and a wrong place are refused", async () => {
    const dir = await tmp();
    const lock = join(dir, "display.sap.lock.json");
    await runVerified((await session()).sap, display, { order: "5000" }, { lock });
    const fake = new FakeSap();
    fake.moved = true;
    const answers = [
      { why: "x", place: "after" as const, actions: [{ do: "check", id: "chkZORD-RUSH" }] },
      { why: "y", place: "before" as const, actions: [{ do: "set", id: "ctxtZORD-VBELN", value: "777777" }] },
    ];
    const r = await runVerified((await session(fake)).sap, display, { order: "5000" }, { lock, fallback: () => answers.shift() });
    bunExpect(r.passed).toBe(false);
    bunExpect(r.drift?.tried[0]).toContain('the action did not run: a repair is "before"');
    bunExpect(r.drift?.tried[1]).toContain('"777777" is neither in the recording nor on the screen');
  });
});

/** A verified recording of ZA03 on order 5000, made by a script with a trace. */
async function recorded(): Promise<{ test: SapTest; file: string }> {
  const dir = await temp("cached-");
  const sap = await connect({ surfaces: [new FakeSap()], trace: { dir, name: "display order" } });
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "5000");
  await sap.key(0);
  const { trace } = await sap.close();
  return { test: parseTest(await readFile(trace as string, "utf8")), file: trace as string };
}

describe("runVerified of a recording: the cache, and the fallback at drift", () => {
  test("the cache holds: no fallback call", async () => {
    const { test: t } = await recorded();
    const sap = await connect({ surfaces: [new FakeSap()] });
    let called = 0;
    const r = await runVerified(sap, t, { fallback: () => (called++, undefined) });
    bunExpect(r.passed).toBe(true);
    bunExpect(r.fallbacks).toBe(0);
    bunExpect(called).toBe(0);
  });

  test("drift: the fallback is called once at the drifting step, its repair is saved", async () => {
    const { file } = await recorded();
    const fake = new FakeSap();
    // SAP now asks a question after Enter that the recording does not have.
    fake.popupsFor.set("5000", [{ title: "Proceed", text: "Display the order anyway?", question: true }]);
    const sap = await connect({ surfaces: [fake] });
    const seen: ReplayDrift[] = [];
    const r = await runVerified(sap, file, {
      fallback: (d) => {
        seen.push(d);
        return { why: "SAP asks to confirm before showing the order", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }], place: "after" };
      },
      save: true,
    });
    bunExpect(seen.length).toBe(1);
    bunExpect(seen[0]?.step).toBe(3);
    bunExpect(seen[0]?.screen).toContain("Display the order anyway?");
    bunExpect(r.passed).toBe(true);
    bunExpect(r.saved).toBe(file);
    const saved = parseTest(await readFile(file, "utf8"));
    bunExpect(saved.steps.length).toBe(4);
    bunExpect(saved.steps[3]?.action).toEqual({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" });

    // The next run with the same popup is model-free again.
    const again = new FakeSap();
    again.popupsFor.set("5000", [{ title: "Proceed", text: "Display the order anyway?", question: true }]);
    const sap2 = await connect({ surfaces: [again] });
    const r2 = await runVerified(sap2, file, { fallback: () => { throw new Error("must not be called"); } });
    bunExpect(r2.passed).toBe(true);
    bunExpect(r2.fallbacks).toBe(0);
  });

  test("a save that ran and drifted: the fallback is told it may have written, and no repair of it saves again", async () => {
    const fake = new FakeSap();
    const at = { format: FORMAT, name: "create", recorded: { at: "2026-01-02T03:04:05.000Z", surface: "webgui" }, start: {}, variables: {} } as const;
    const t: SapTest = {
      ...at,
      steps: [
        { action: { do: "okcode", value: "/nZA01" } },
        { action: { do: "set", id: "ctxtZORD-KUNNR", value: "2200" } },
        { action: { do: "key", key: 0 } },
        { action: { do: "key", key: 11 }, risk: "commit", expect: [{ check: "status", op: "equals", value: "Order 4999 has been saved" }] },
      ],
    };
    const orders = fake.orders.size;
    const sap = await connect({ surfaces: [fake], write: "on" });
    const seen: ReplayDrift[] = [];
    const r = await runVerified(sap, t, {
      fallback: (d) => {
        seen.push(d);
        return { why: "save it", actions: [{ do: "key", key: 11 }], place: d.attempt ? "before" : "instead" };
      },
    });
    bunExpect(r.passed).toBe(false);
    bunExpect(seen.map((d) => [d.step, d.phase, d.mayHaveWritten, d.attempt])).toEqual([
      [4, "check", true, 0],
      [4, bunExpect.any(String), true, 1],
    ]);
    bunExpect(seen[1]?.failures[0]).toContain("this step was sent and may have written to SAP");
    bunExpect(fake.orders.size).toBe(orders + 1);
    await sap.close();
  });

  test("two repairs after a save that ran: the error the first led to is no answer to the save, and the second does not save again", async () => {
    const fill = [{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }, { do: "key", key: 11 }];
    const answers = () => {
      const left = [{ why: "go on", place: "after" as const, actions: [{ do: "key", key: 0 }] }, { why: "fill it in", place: "after" as const, actions: fill }];
      return () => left.shift();
    };
    const steps = [{ action: { do: "okcode", value: "/nZA01" } }, { action: fill[0] }, { action: fill[1] }, { action: fill[2], risk: "commit", expect: [{ check: "status", op: "equals", value: "Order 4999 has been saved" }] }];
    const t = { format: FORMAT, name: "create", recorded: { at: "2026-01-02T03:04:05.000Z", surface: "webgui" }, start: {}, variables: {}, steps } as unknown as SapTest;
    const fake = new FakeSap();
    const orders = fake.orders.size;
    const r = await runVerified(await connect({ surfaces: [fake], write: "on" }), t, { fallback: answers() });
    bunExpect([r.passed, r.fallbacks, fake.orders.size]).toEqual([false, 2, orders + 1]);
    // Code against its lock: the save leads to another screen than the lock holds.
    const lock = join(await tmp(), "save.sap.lock.json");
    const code = async (sap: Sap) => {
      await sap.okcode("/nZA01");
      await sap.set("ctxtZORD-KUNNR", "2200");
      await sap.key(0);
      await sap.key(11);
    };
    bunExpect((await runVerified(await connect({ surfaces: [new FakeSap()], write: "on" }), code, {}, { lock })).passed).toBe(true);
    const held = JSON.parse(await readFile(lock, "utf8"));
    const [entry] = Object.values(held.tests) as { steps: { paths: { after: { screen: string } }[][] }[] }[];
    entry!.steps.at(-1)!.paths[0]!.at(-1)!.after.screen = "900";
    await writeFile(lock, JSON.stringify(held));
    const other = new FakeSap();
    const c = await runVerified(await connect({ surfaces: [other], write: "on" }), code, {}, { lock, fallback: answers() });
    bunExpect([c.passed, c.fallbacks, other.orders.size]).toEqual([false, 2, orders + 1]);
    bunExpect(c.drift?.tried[1]).toContain("the recorded write already ran");
  });

  const ENTER = { do: "key", key: 0 };
  const FILL = [{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, ENTER, { do: "key", key: 11 }];
  const inTurn = (...repairs: { place: "before" | "instead" | "after"; actions: Record<string, unknown>[] }[]) => {
    const left = repairs.map((x) => ({ why: "x", ...x }));
    return () => left.shift();
  };
  /** okcode, customer, Enter, Save; `last` for the save. */
  const creating = (...last: SapTest["steps"]): SapTest =>
    ({ format: FORMAT, name: "create", recorded: { at: "2026-01-02T03:04:05.000Z", surface: "webgui" }, start: {}, variables: {}, steps: [{ action: { do: "okcode", value: "/nZA01" } }, { action: FILL[0] }, ...last] }) as SapTest;
  const number = [{ check: "status" as const, op: "equals" as const, value: "Order 4999 has been saved" }];

  test("a repair's write counts whatever the guard rated it, or when a popup came with the save: a second repair does not save again", async () => {
    // An Enter that posts, answered with an error at first.
    const enters = new FakeSap();
    let refused = false;
    enters.acting = (a, act) => {
      if (a.do !== "key" || a.key !== 0) return act(a);
      if (!refused) {
        refused = true;
        enters.status = "E: Try again";
        return "key Enter";
      }
      const note = act(a);
      return enters.screen === "200" ? act({ do: "key", key: 11 }) : note;
    };
    const seen: ReplayDrift[] = [];
    const next = inTurn({ place: "after", actions: [ENTER] }, { place: "instead", actions: [FILL[0]!, ENTER] });
    const one = await connect({ surfaces: [enters], write: "on" });
    const r = await runVerified(one, creating({ action: ENTER, risk: "navigate", expect: number }), { fallback: (d) => (seen.push(d), next()) });
    bunExpect([r.passed, r.fallbacks, enters.orders.size]).toEqual([false, 2, 2]);
    bunExpect(seen.map((d) => d.mayHaveWritten)).toEqual([undefined, true]);
    bunExpect(one.mayHaveWritten).toBe("sap.key(0)");
    // The save message with a question, whose answer leads to an error.
    const asks = new FakeSap();
    asks.acting = (a, act) => {
      const open = asks.popups.length;
      const note = act(a);
      if (a.do === "key" && a.key === 11) asks.popups = [{ title: "Output", text: "Print the order now?", question: true }];
      if (open && !asks.popups.length) asks.status = "E: No printer is set for this user";
      return note;
    };
    const answered = await runVerified(await connect({ surfaces: [asks], write: "on" }), creating({ action: ENTER }, { action: FILL[2]!, risk: "commit", after: { transaction: "ZA01", program: "SAPMZA01", screen: "100" } }), {
      fallback: inTurn({ place: "after", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }] }, { place: "after", actions: FILL }),
    });
    bunExpect([answered.passed, answered.fallbacks, asks.orders.size]).toEqual([false, 2, 2]);
  });

  test("code against its lock: a write counts from when it is sent, and by SAP's message that it saved", async () => {
    const dir = await tmp();
    const run = async (name: string, code: (sap: Sap) => Promise<void>, acting: (fake: FakeSap) => FakeSap["acting"], fallback: ReturnType<typeof inTurn>) => {
      const lock = join(dir, `${name}.sap.lock.json`);
      bunExpect((await runVerified((await session()).sap, code, {}, { lock })).passed).toBe(true);
      const { fake, sap } = await session();
      fake.acting = acting(fake);
      return { fake, r: await runVerified(sap, code, {}, { lock, fallback }) };
    };
    const save = async (sap: Sap) => {
      await sap.okcode("/nZA01");
      await sap.set("ctxtZORD-KUNNR", "2200");
      await sap.key(0);
      await sap.key(11);
    };
    const isSave = (a: { do: string; key?: unknown }) => a.do === "key" && a.key === 11;
    // The code's own save went through and then ended in an error.
    const own = await run("own", save, () => (a, act) => {
      const note = act(a);
      if (isSave(a)) throw new Error("timed out");
      return note;
    }, inTurn({ place: "instead", actions: FILL }, { place: "after", actions: FILL }));
    bunExpect([own.r.passed, own.r.fallbacks, own.fake.orders.size]).toEqual([false, 2, 2]);
    bunExpect(own.r.drift?.message).toContain("it was sent and ended with an error (timed out)");
    bunExpect(own.r.drift?.tried[1]).toContain("SAP said that it saved");
    // The key was off, so nothing was sent: a repair stands in for it. Its save went through and ended in an error.
    let saves = 0;
    const repairs = await run("repair", save, () => (a, act) => {
      if (isSave(a) && !saves++) throw new ActionError("SAP GUI refused: The virtual key is not enabled.");
      const note = act(a);
      if (isSave(a)) throw new Error("timed out");
      return note;
    }, inTurn({ place: "instead", actions: [FILL[2]!] }, { place: "instead", actions: FILL }));
    bunExpect([repairs.r.passed, repairs.r.fallbacks, repairs.fake.orders.size]).toEqual([false, 2, 2]);
    bunExpect(repairs.r.drift?.tried[1]).toContain('a repair of where it led is "after"');
    // An Enter that posts: the repair's saved, the next repair does not send it again.
    let enters = 0;
    const posts = await run("posts", async (sap) => {
      await sap.okcode("/nZA01");
      await sap.set("ctxtZORD-KUNNR", "2200");
      await sap.key(0);
    }, (fake) => (a, act) => {
      if (a.do !== "key" || a.key !== 0) return act(a);
      if (!enters++) {
        fake.status = "E: Try again";
        return "key Enter";
      }
      const note = act(a);
      return fake.screen === "200" ? act({ do: "key", key: 11 }) : note;
    }, inTurn({ place: "after", actions: [ENTER] }, { place: "after", actions: FILL.slice(0, 2) }));
    bunExpect([posts.r.passed, posts.r.fallbacks, posts.fake.orders.size]).toEqual([false, 2, 2]);
    bunExpect(posts.r.drift?.tried[1]).toContain("sending it again could save twice");
    // The same Enter in the code, that saved and then ended in an error.
    const threw = await run("threw", async (sap) => {
      await sap.okcode("/nZA01");
      await sap.set("ctxtZORD-KUNNR", "2200");
      await sap.key(0);
    }, () => (a, act) => {
      if (a.do !== "key" || a.key !== 0) return act(a);
      act(a);
      act({ do: "key", key: 11 });
      throw new Error("timed out");
    }, inTurn({ place: "instead", actions: FILL.slice(0, 2) }, { place: "after", actions: FILL.slice(0, 2) }));
    bunExpect([threw.r.passed, threw.r.fallbacks, threw.fake.orders.size]).toEqual([false, 2, 2]);
  });

  test("a runner test whose runVerified of a recording saved and then failed is not retried", async () => {
    const dir = await tmp();
    const file = join(dir, "create.saptest.json");
    await writeFile(file, serializeTest(creating({ action: ENTER }, { action: FILL[2]!, risk: "commit", expect: number })));
    const [RUNNER, SDK] = ["runner", "sdk"].map((x) => JSON.stringify(join(import.meta.dir, `../../src/${x}/index.ts`)));
    await writeFile(
      join(dir, "create.sap.ts"),
      `import { test } from ${RUNNER};\nimport { runVerified } from ${SDK};\ntest("creates", async ({ sap }) => {\n  const r = await runVerified(sap, ${JSON.stringify(file)});\n  if (!r.passed) throw new Error("failed");\n});\n`,
    );
    const fake = new FakeSap();
    const r = await runTests({ config: { ...(await configFor(dir)), use: { write: "on" } }, surfaces: [fake], retries: 1 });
    bunExpect([r.tests[0]?.attempts.length, fake.orders.size]).toEqual([1, 2]);
    bunExpect(r.tests[0]?.attempts[0]?.noRetry).toContain("it sent sap.key(11), which may have written to SAP");
  });

  test("no fallback, or a fallback that gives up: the run fails at the drifting step", async () => {
    const { test: t } = await recorded();
    const fake = new FakeSap();
    fake.popupsFor.set("5000", [{ title: "Proceed", text: "Display?", question: true }]);
    const sap = await connect({ surfaces: [fake] });
    const r = await runVerified(sap, t, { fallback: () => undefined });
    bunExpect(r.passed).toBe(false);
    bunExpect(r.fallbacks).toBe(1);
    bunExpect(r.repaired).toBeUndefined();
  });
});

describe("branches and modes", () => {
  test("a branch the lock has not seen is unverified, then recorded as a second path", async () => {
    const dir = await tmp();
    const lock = join(dir, "create.sap.lock.json");
    const plain = await runVerified((await session()).sap, create, { customer: "2200", quantity: "3" }, { lock, key: "create" });
    bunExpect(plain.passed).toBe(true);
    const rush = await runVerified((await session()).sap, create, { customer: "2200", quantity: "3", rush: true }, { lock, key: "create", fallback: never });
    bunExpect(rush.passed).toBe(true);
    // The check and the Enter after it: the lock had no path with a check there.
    bunExpect(rush.unverified).toBe(2);
    const paths = (await lockOf(lock)).tests.create?.steps.find((s) => s.step === "Create")?.paths;
    bunExpect(paths?.map((p) => p.map((a) => a.action.do))).toEqual([
      ["set", "set", "key"],
      ["set", "set", "check", "key"],
    ]);
    const again = await runVerified((await session()).sap, create, { customer: "2200", quantity: "3", rush: true }, { lock, key: "create", fallback: never });
    bunExpect([again.passed, again.unverified]).toEqual([true, 0]);
    const back = await runVerified((await session()).sap, create, { customer: "2200", quantity: "3" }, { lock, key: "create", fallback: never });
    bunExpect([back.passed, back.unverified]).toEqual([true, 0]);
  });

  test("code that asks about the screen (at, save with acceptWarnings) branches on it: a new screen there is a new path, not drift", async () => {
    const dir = await tmp();
    const lock = join(dir, "create.sap.lock.json");
    const handles = async (sap: Sap, p: { quantity: string }) => {
      await sap.step("Create", async () => {
        await sap.okcode("/nZA01");
        await sap.set("ctxtZORD-KUNNR", "2200");
        await sap.set("txtZORD-MENGE", p.quantity);
        await sap.key("Enter");
        if (await sap.at("SAPLATP4/0500")) await sap.button("Continue").press();
      });
      await sap.step("Save", () => sap.save({ acceptWarnings: true }));
    };
    const quirky = () => {
      const f = new FakeSap();
      f.available = 10;
      f.saveWarning = "Credit limit nearly reached";
      return f;
    };
    // Written on 5 pieces with no warning: no availability screen, Save goes straight through.
    bunExpect((await runVerified((await session()).sap, handles, { quantity: "5" }, { lock, key: "c" })).passed).toBe(true);
    // 50 pieces on a system with a credit warning: both are screens the code asks about.
    const r = await runVerified((await session(quirky())).sap, handles, { quantity: "50" }, { lock, key: "c", fallback: never });
    bunExpect(r.passed).toBe(true);
    bunExpect(r.drift).toBeUndefined();
    bunExpect(r.unverified).toBe(4);
    const steps = (await lockOf(lock)).tests.c?.steps;
    bunExpect(steps?.map((s) => s.paths.length)).toEqual([2, 2]);
    const again = await runVerified((await session(quirky())).sap, handles, { quantity: "50" }, { lock, key: "c", fallback: never });
    bunExpect([again.passed, again.unverified]).toEqual([true, 0]);
  });

  test("write mode compares nothing and adds the new screens; a failing run writes nothing", async () => {
    const dir = await tmp();
    const lock = join(dir, "create.sap.lock.json");
    await runVerified((await session()).sap, create, { customer: "2200", quantity: "50" }, { lock, key: "create" });
    const fake = new FakeSap();
    fake.available = 10;
    // The code does not handle the availability screen: it fails in write mode too, and writes nothing.
    const failed = await runVerified((await session(fake)).sap, create, { customer: "2200", quantity: "50" }, { lock, key: "create", mode: "write" });
    bunExpect(failed.passed).toBe(false);
    bunExpect(failed.drift).toBeUndefined();
    bunExpect(failed.written).toBe(false);
    const handles = async (sap: Sap) => {
      await sap.step("Open", () => sap.okcode("/nZA01"));
      await sap.step("Create", async () => {
        await sap.set("ctxtZORD-KUNNR", "2200");
        await sap.set("txtZORD-MENGE", "50");
        await sap.key("Enter");
        if (await sap.at("SAPLATP4/0500")) await sap.button("Continue").press();
      });
      await sap.step("Save", () => sap.save());
    };
    const fake2 = new FakeSap();
    fake2.available = 10;
    const w = await runVerified((await session(fake2)).sap, handles, {}, { lock, key: "create", mode: "write" });
    bunExpect([w.passed, w.written]).toEqual([true, true]);
    const fake3 = new FakeSap();
    fake3.available = 10;
    const v = await runVerified((await session(fake3)).sap, handles, {}, { lock, key: "create", fallback: never });
    bunExpect([v.passed, v.verified, v.unverified]).toEqual([true, 6, 0]);
  });

  test("a module export runs with its lock next to it; a lock of another system is not used", async () => {
    const dir = await tmp();
    const file = join(dir, "flow.sap.ts");
    const SDK = JSON.stringify(join(import.meta.dir, "../../src/sdk/index.ts"));
    await Bun.write(file, `import type { Sap } from ${SDK};\nexport async function show(sap: Sap, p: { order: string }) {\n  await sap.okcode("/nZA03");\n  await sap.set("ctxtZORD-VBELN", p.order);\n  await sap.key("Enter");\n}\n`);
    const r = await runVerified((await session()).sap, { file, export: "show" }, { order: "5000" });
    bunExpect(r.passed).toBe(true);
    bunExpect(r.lock).toBe(lockPathFor(file));
    bunExpect(r.lock).toBe(join(dir, "flow.sap.lock.json"));
    bunExpect(Object.keys((await lockOf(r.lock)).tests)).toEqual(["show"]);
    const other = await runVerified((await session(new FakeSap("webgui", "XYZ"))).sap, { file, export: "show" }, { order: "5000" }, { fallback: never });
    bunExpect(other.passed).toBe(true);
    bunExpect(other.written).toBe(false);
    bunExpect(other.notes[0]).toContain("verified on system ABA");
  });

  test("a *.sap.ts that also declares runner tests runs by its export; its tests are not kept", async () => {
    // Live 2026-11-21: the tidied test file exports the flow and calls it from test(...); the import threw.
    const dir = await tmp();
    const file = join(dir, "flow.sap.ts");
    const SDK = JSON.stringify(join(import.meta.dir, "../../src/sdk/index.ts"));
    const RUNNER = JSON.stringify(join(import.meta.dir, "../../src/runner/index.ts"));
    await Bun.write(
      file,
      `import type { Sap } from ${SDK};\nimport { test } from ${RUNNER};\nexport async function show(sap: Sap, p: { order: string }) {\n  await sap.okcode("/nZA03");\n  await sap.set("ctxtZORD-VBELN", p.order);\n  await sap.key("Enter");\n}\ntest.describe("orders", () => {\n  test("shows 5000", async ({ sap }) => show(sap, { order: "5000" }));\n});\n`,
    );
    const { registry } = await import("../../src/runner/collect.js");
    const r = await runVerified((await session()).sap, { file, export: "show" }, { order: "5000" });
    bunExpect(r.error?.message).toBeUndefined();
    bunExpect(r.passed).toBe(true);
    bunExpect([registry().tests.length, registry().suite, registry().file]).toEqual([0, undefined, undefined]);
  });
});

describe("runVerified of a file and the test runner share the test registry in turn", () => {
  // Review P2 (0.7.0): importCode swapped the registry's file and suite with no turn of its own, so an SDK import
  // during a collection or a run corrupted it; and a runner test's own runVerified must not wait for its run.
  const SDK = JSON.stringify(join(import.meta.dir, "../../src/sdk/index.ts"));
  const RUNNER = JSON.stringify(join(import.meta.dir, "../../src/runner/index.ts"));
  // The flow lives outside the runner's project: only the project's own files are its tests.
  const flow = async () => {
    const file = join(await tmp(), "flow.sap.ts");
    await Bun.write(file, `import type { Sap } from ${SDK};\nimport { test } from ${RUNNER};\nexport async function show(sap: Sap, p: { order: string }) {\n  await sap.okcode("/nZA03");\n  await sap.set("ctxtZORD-VBELN", p.order);\n  await sap.key("Enter");\n}\ntest("declared by the flow", async () => {});\n`);
    return file;
  };

  test("a runner test that runs a flow file verified goes on at once (it holds the turn)", async () => {
    const dir = await tmp();
    const file = await flow();
    await Bun.write(
      join(dir, "tests", "uses.sap.ts"),
      `import { test } from ${RUNNER};\nimport { runVerified } from ${SDK};\ntest("runs the flow", async ({ sap }) => {\n  const r = await runVerified(sap, { file: ${JSON.stringify(file)}, export: "show" }, { order: "5000" });\n  if (!r.passed) throw new Error(String(r.error?.message));\n});\n`,
    );
    // A short test timeout: if the flow waited for its own run, the run ends there and gives the turn back.
    const r = await Promise.race([
      runTests({ config: { ...(await configFor(dir)), timeout: 5_000 }, surfaces: [new FakeSap()] }),
      new Promise<null>((ok) => setTimeout(() => ok(null), 10_000)),
    ]);
    bunExpect(r?.tests.map((t) => [t.title, t.status, t.error?.message])).toEqual([["runs the flow", "passed", undefined]]);
  }, 20_000);

  test("outside a run, the import waits for the run that holds the turn", async () => {
    const dir = await tmp();
    const file = await flow();
    const g = globalThis as Record<symbol, unknown>;
    const gate = Symbol.for("sap-ui-automation/test-gate");
    let open!: () => void;
    g[gate] = { started: false, open: new Promise<void>((ok) => (open = ok)) };
    await Bun.write(
      join(dir, "tests", "waits.sap.ts"),
      `import { test } from ${RUNNER};\ntest("waits", async () => { const g = (globalThis as any)[Symbol.for("sap-ui-automation/test-gate")]; g.started = true; await g.open; });\n`,
    );
    try {
      const order: string[] = [];
      const run = runTests({ config: await configFor(dir), surfaces: [new FakeSap()] }).then((x) => (order.push("run"), x));
      while (!(g[gate] as { started: boolean }).started && !order.length) await Bun.sleep(10); // the run holds the turn
      const outside = runVerified((await session()).sap, { file, export: "show" }, { order: "5000" }).then((x) => (order.push("import"), x));
      await Bun.sleep(300);
      bunExpect(order).toEqual([]);
      open();
      const [ran, verified] = await Promise.all([run, outside]);
      bunExpect(order).toEqual(["run", "import"]);
      bunExpect(ran.tests.map((t) => [t.title, t.status])).toEqual([["waits", "passed"]]);
      bunExpect(verified.passed).toBe(true);
    } finally {
      // A failed expectation must not leave the run holding the process-wide turn for every later test.
      open();
      delete g[gate];
    }
  }, 20_000);
});

class LateEnter extends FakeSap {
  transientError = false;

  override driver() {
    const driver = super.driver();
    const { look, act } = driver;
    driver.act = async action => {
      this.lag = action.do === "key" ? 1 : 0;
      return act(action);
    };
    driver.look = async options => {
      const view = await look(options);
      const marker = view.indexOf("\nNOTE SAP is still working");
      if (marker < 0) return view;
      // The old screen can remain visible without a busy marker.
      return view.slice(0, marker) + (this.transientError ? "\nwnd[0]/sbar  status  E: Order is blocked" : "");
    };
    return driver;
  }
}

async function displayLateOrder(sap: Sap) {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "5000");
  await sap.key("Enter");
  await expect(sap).toHaveTitle(/Display Order 5000/);
}

for (const traced of [true, false]) {
  test(`a late Web GUI render learns and verifies the landing with tracing ${traced ? "on" : "off"}`, async () => {
    const dir = await tmp();
    const lock = join(dir, "late.sap.lock.json");
    for (let pass = 0; pass < 2; pass++) {
      const fake = new LateEnter();
      const sap = await connect({ surfaces: [fake], write: "off", ...quick, ...(traced ? { trace: { dir, name: "late" } } : {}) });
      try {
        const result = await runVerified(sap, displayLateOrder, {}, { lock, key: "late" });
        bunExpect(result.passed).toBe(true);
        bunExpect(fake.acts.filter(a => a.do === "key")).toHaveLength(1);
        bunExpect((await lockOf(lock)).tests.late?.steps[0]?.paths[0]?.at(-1)?.after.screen).toBe("300");
        if (pass) bunExpect(result.verified).toBe(3);
      } finally {
        await sap.close();
      }
    }
  });
}

test("a Web GUI error on the old dynpro still reports drift when the expected landing appears later", async () => {
  const lock = join(await tmp(), "late.sap.lock.json");
  const baseline = await session();
  const first = await runVerified(baseline.sap, displayLateOrder, {}, { lock });
  bunExpect(first.passed).toBe(true);
  const fake = new LateEnter();
  fake.transientError = true;
  const replay = await session(fake);
  const result = await runVerified(replay.sap, displayLateOrder, {}, { lock });
  bunExpect(result.drift?.actual).toMatchObject({ after: { screen: "100" }, status: { type: "E", text: "Order is blocked" } });
  bunExpect(result.written).toBe(false);
  bunExpect(fake.acts.filter(a => a.do === "key")).toHaveLength(1);
});

test("independent processes writing different test entries preserve every entry", async () => {
  const file = join(await tmp(), "concurrent.sap.lock.json");
  const modulePath = new URL("../../src/sdk/lock.ts", import.meta.url).href;
  const children = Array.from({ length: 4 }, (_, i) => Bun.spawn([process.execPath, "-e", `
    import { writeLockEntry } from ${JSON.stringify(modulePath)};
    await writeLockEntry(${JSON.stringify(file)}, "test${i}", {
      verified: { at: "", surface: "webgui", runs: 1, lastPass: "" }, steps: []
    }, undefined);
  `], { stderr: "pipe" }));
  await Promise.all(children.map(async child => {
    const error = await new Response(child.stderr).text();
    bunExpect(await child.exited, error).toBe(0);
  }));
  bunExpect(Object.keys((await lockOf(file)).tests).sort()).toEqual(["test0", "test1", "test2", "test3"]);
}, 30_000); // four bun processes, each up to 3 s to start when every core is busy

test("overlapping runs cannot install conflicting initial baselines for the same test", async () => {
  const lock = join(await tmp(), "race.sap.lock.json");
  const first = await session();
  const second = await session();
  let started = 0;
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const run = (sap: Sap, transaction: string) => runVerified(sap, async s => {
    await s.okcode("/n" + transaction);
    if (++started === 2) unblock();
    await gate;
  }, {}, { lock, key: "workflow" });
  const results = await Promise.all([run(first.sap, "ZA03"), run(second.sap, "ZA01")]);
  bunExpect(results.filter(r => r.passed)).toHaveLength(1);
  const failed = results.find(r => !r.passed);
  bunExpect(failed?.error?.message).toContain("changed during this run");
  bunExpect(failed?.written).toBe(false);
  bunExpect(first.sap.lock).toBeUndefined();
  bunExpect(second.sap.lock).toBeUndefined();
  const winner = results[0]?.passed ? "ZA03" : "ZA01";
  bunExpect((await lockOf(lock)).tests.workflow?.steps[0]?.paths[0]?.[0]?.after.transaction).toBe(winner);
});

test("two first lookups with different order values can confirm the same route", async () => {
  const lock = join(await tmp(), "lookups.sap.lock.json");
  const a = await session(), b = await session();
  b.fake.orders.set("4993", b.fake.orders.get("5000")!);
  await b.sap.okcode("/nZA03");
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const lookup = (sap: Sap, order: string) => runVerified(sap, async s => {
    await s.okcode("/nZA03");
    await s.set("ctxtZORD-VBELN", order);
    await s.key("Enter");
    await expect(s.field("ctxtZORD-VBELN"), quick).toHaveValue(order);
    if (++started === 2) release();
    await gate;
  }, {}, { lock, key: "workflow" });
  const results = await Promise.all([lookup(a.sap, "5000"), lookup(b.sap, "4993")]);
  bunExpect(results.map(r => r.error?.message)).toEqual([undefined, undefined]);
  bunExpect(results.every(r => r.passed && r.written)).toBe(true);
  bunExpect((await lockOf(lock)).tests.workflow?.steps[0]?.paths).toHaveLength(1);
});
