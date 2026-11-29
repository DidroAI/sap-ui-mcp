/**
 * The SDK's approval wait (G1): under write "confirm", `onConfirm` may take seconds, and SAP may move
 * on meanwhile. The yes is for the action on the screen it was asked about: after it, the SDK reads the
 * session again and runs the action only if the session, the screen and what the action does are still
 * what was asked, and nothing else acted in between. The same rule as sap_act's (test/server.test.ts,
 * "confirm mode with elicitation").
 */
import { describe, expect, test } from "bun:test";
import { changedSince, placeOf, shownOf } from "../src/core/confirm.js";
import type { Action, Assessment } from "../src/core/types.js";
import { parseScreen } from "../src/record/screen.js";
import { type ConfirmRequest, connect, Refused } from "../src/sdk/index.js";
import { FakeSurface, type FakeSession } from "./fakes.js";
import { FakeSap } from "./record-fakes.js";

/** Save (key 11) commits; everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });
const save = { do: "key", key: 11 };

/** A session on a fake surface whose saves land on the document the session shows when the driver acts. */
function order(info: Partial<FakeSession["info"]> = {}) {
  const surface = new FakeSurface("webgui");
  const written: string[] = [];
  const s = surface.add(
    { id: "chrome:1", system: "ABA", client: "800", transaction: "VA02", title: "Change Order 4711", ...info },
    { assess, onAct: (a, at) => void (a.do === "key" && a.key === 11 && written.push(at.info.title ?? "")) },
  );
  return { surface, s, written };
}

const saves = (fake: FakeSap) => fake.acts.filter((a) => a.do === "key" && (a.key === 11 || a.key === "Control+S")).length;

/** FakeSap on ZA01's overview, one Save away from creating order 5001. */
async function overview(onConfirm: (r: ConfirmRequest, fake: FakeSap) => unknown, more: { trace?: { dir: string; name: string } } = {}) {
  const fake = new FakeSap();
  const asked: ConfirmRequest[] = [];
  const sap = await connect({
    surfaces: [fake],
    write: "confirm",
    timeout: 300,
    ...more,
    onConfirm: async (r) => {
      asked.push(r);
      return (await onConfirm(r, fake)) as boolean;
    },
  });
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", "2200");
  await sap.key(0);
  expect(sap.info.title).toBe("Create Order: Overview");
  return { fake, sap, asked };
}

describe("SDK: a stable approval runs the write exactly once", () => {
  test("an approval that takes a while runs Save once, on the screen it was asked about", async () => {
    const { fake, sap, asked } = await overview(() => new Promise((r) => setTimeout(() => r(true), 30)));
    await sap.key(11);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.reason).toBe("key 11: Save");
    expect(asked[0]?.session.transaction).toBe("ZA01");
    expect(saves(fake)).toBe(1);
    expect(fake.orders.size).toBe(2);
    expect(fake.status).toBe("S: Order 5001 has been saved");
    expect(sap.history.filter((h) => h.code === "await sap.key(11);")).toHaveLength(1);
    await sap.close();
  });
  test("with a trace: the yes runs the driver once and the trace has one Save step", async () => {
    const { mkdtemp, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "sdk-confirm-"));
    const { fake, sap } = await overview(() => true, { trace: { dir, name: "save once" } });
    await sap.key(11);
    expect(saves(fake)).toBe(1);
    const { trace } = await sap.close();
    const steps = (JSON.parse(await readFile(trace as string, "utf8")) as { steps: { action: Action }[] }).steps;
    expect(steps.filter((st) => st.action.do === "key" && st.action.key === 11)).toHaveLength(1);
  });
  test("on the fake surface: the yes sends one act, to the document it was asked about", async () => {
    const { surface, written } = order();
    const sap = await connect({ surfaces: [surface], write: "confirm", onConfirm: () => true });
    await sap.act(save);
    expect(surface.acts()).toEqual([{ do: "key", key: 11 }]);
    expect(written).toEqual(["Change Order 4711"]);
  });
});

describe("SDK: no yes, no write", () => {
  test("declined: Refused, and nothing reaches the driver", async () => {
    const { fake, sap } = await overview(() => false);
    const e = await sap.key(11).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Refused);
    expect((e as Error).message).toContain("was not confirmed");
    expect(saves(fake)).toBe(0);
    expect(fake.orders.size).toBe(1);
  });
  test("cancelled (the callback throws): the error goes to the script, and nothing reaches the driver", async () => {
    const { fake, sap } = await overview(() => {
      throw new Error("the user closed the dialog");
    });
    await expect(sap.key(11)).rejects.toThrow("the user closed the dialog");
    expect(saves(fake)).toBe(0);
    expect(fake.orders.size).toBe(1);
  });
  test("an answer that is not true is no: a string, a number, an object, undefined", async () => {
    for (const answer of ["yes", 1, {}, undefined]) {
      const { fake, sap } = await overview(() => answer);
      await expect(sap.key(11)).rejects.toBeInstanceOf(Refused);
      expect(saves(fake)).toBe(0);
    }
  });
  test("write off: onConfirm is never asked and nothing runs", async () => {
    const { surface, written } = order();
    let asked = 0;
    const sap = await connect({ surfaces: [surface], write: "off", onConfirm: () => (asked++, true) });
    await expect(sap.act(save)).rejects.toThrow(/writes are off/);
    expect(asked).toBe(0);
    expect(surface.acts()).toEqual([]);
    expect(written).toEqual([]);
  });
  test("write confirm without onConfirm: refused, nothing runs", async () => {
    const { surface } = order();
    const sap = await connect({ surfaces: [surface], write: "confirm" });
    await expect(sap.act(save)).rejects.toThrow(/needs an onConfirm/);
    expect(surface.acts()).toEqual([]);
  });
});

describe("SDK: SAP moves while onConfirm decides, so the yes does not run the write", () => {
  test("another document is on screen when the yes comes: the old yes does not save it", async () => {
    const { surface, s, written } = order();
    const sap = await connect({
      surfaces: [surface],
      write: "confirm",
      onConfirm: () => {
        // SAP (a timer, another user of the session) moved to another order while the user read the question.
        s.info = { ...s.info, title: "Change Order 9999" };
        return true;
      },
    });
    const e = await sap.act(save).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Refused);
    expect((e as Error).message).toContain('window title was "Change Order 4711", is now "Change Order 9999"');
    expect((e as Error).message).toContain("Nothing was sent");
    expect(surface.acts()).toEqual([]);
    expect(written).toEqual([]);
  });
  for (const [what, change, says] of [
    ["transaction", { transaction: "VA01" }, 'transaction was "VA02", is now "VA01"'],
    ["system", { system: "ABB" }, 'system was "ABA", is now "ABB"'],
    ["client", { client: "100" }, 'client was "800", is now "100"'],
  ] as const)
    test(`a ${what} changed while onConfirm decides: nothing runs`, async () => {
      const { surface, s, written } = order();
      const sap = await connect({
        surfaces: [surface],
        write: "confirm",
        onConfirm: () => {
          s.info = { ...s.info, ...change };
          return true;
        },
      });
      await expect(sap.act(save)).rejects.toThrow(says);
      expect(surface.acts()).toEqual([]);
      expect(written).toEqual([]);
    });
  test("what the action does changed while onConfirm decides (same title, the key now means Delete): nothing runs", async () => {
    const { surface, s, written } = order();
    const sap = await connect({
      surfaces: [surface],
      write: "confirm",
      onConfirm: () => {
        s.assess = () => ({ risk: "commit", reason: 'key 11: button "Delete"' });
        return true;
      },
    });
    await expect(sap.act(save)).rejects.toThrow('what the action does was "commit: key 11: Save", is now "commit: key 11: button "Delete""');
    expect(surface.acts()).toEqual([]);
    expect(written).toEqual([]);
  });
  test("the action no longer writes after the yes (risk changed): still not run on the old yes", async () => {
    const { surface, s } = order();
    const sap = await connect({
      surfaces: [surface],
      write: "confirm",
      onConfirm: () => {
        s.assess = (a) => ({ risk: "navigate", reason: a.do });
        return true;
      },
    });
    await expect(sap.act(save)).rejects.toThrow(/what the action does/);
    expect(surface.acts()).toEqual([]);
  });
  test("another action ran in the session while onConfirm decided: nothing runs", async () => {
    const { surface, written } = order();
    const box: { sap?: Awaited<ReturnType<typeof connect>> } = {};
    box.sap = await connect({
      surfaces: [surface],
      write: "confirm",
      onConfirm: async () => {
        await box.sap!.set("ctxtA", "99");
        return true;
      },
    });
    await expect(box.sap.act(save)).rejects.toThrow("1 other action(s) ran in this session while onConfirm decided");
    expect(surface.acts()).toEqual([{ do: "set", id: "ctxtA", value: "99" }]);
    expect(written).toEqual([]);
  });
  test("an action that slips in after the check that follows the yes, before the driver call: nothing is sent", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { surface, written } = order();
    const box: { sap?: Awaited<ReturnType<typeof connect>>; armed?: boolean } = {};
    box.sap = await connect({ surfaces: [surface], write: "confirm", trace: { dir: await mkdtemp(join(tmpdir(), "sdk-confirm-")), name: "slip" }, onConfirm: () => (box.armed = true) });
    // The trace reads the screen (a full look) just before the driver acts: another call of the script runs to its end there.
    const driver = await box.sap.registry.driver(box.sap.sessionId);
    const look = driver.look.bind(driver);
    driver.look = async (o) => {
      if (box.armed && !o.compact) {
        box.armed = false;
        await box.sap!.set("ctxtA", "99");
      }
      return look(o);
    };
    const e = await box.sap.act(save).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Refused);
    expect((e as Error).message).toContain("another action ran in this session after the yes");
    expect(surface.acts()).toEqual([{ do: "set", id: "ctxtA", value: "99" }]);
    expect(written).toEqual([]);
  });
  for (const [what, lose] of [
    ["gone", (surface: FakeSurface) => void (surface.sessions = [])],
    ["unreadable", (surface: FakeSurface) => void (surface.sessions[0]!.broken = "the tab crashed")],
  ] as const)
    test(`the session is ${what} when the yes comes: Refused, nothing runs`, async () => {
      const { surface } = order();
      const sap = await connect({
        surfaces: [surface],
        write: "confirm",
        onConfirm: () => {
          lose(surface);
          return true;
        },
      });
      const e = await sap.act(save).catch((x: Error) => x);
      expect(e).toBeInstanceOf(Refused);
      expect((e as Error).message).toContain("could not be read again");
      expect(surface.acts()).toEqual([]);
    });
  test("SAP shows another screen (availability control) when the yes comes: nothing is saved", async () => {
    const { fake, sap } = await overview((_r, f) => {
      f.screen = "500";
      return true;
    });
    const e = await sap.key(11).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Refused);
    expect((e as Error).message).toContain('window title was "Create Order: Overview", is now "Create Order: Availability Control"');
    expect(saves(fake)).toBe(0);
    expect(fake.orders.size).toBe(1);
  });
  test("a popup opened in front while onConfirm decided (title and rating unchanged): nothing is sent", async () => {
    const { fake, sap } = await overview((_r, f) => {
      f.popups = [{ title: "Copy items from order 5000?", text: "Copy the items?", question: true }];
      return true;
    });
    const e = await sap.key(11).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Refused);
    expect((e as Error).message).toContain('popup "Copy items from order 5000?"');
    expect(saves(fake)).toBe(0);
    expect(fake.orders.size).toBe(1);
  });
  test("a changed screen refuses once: asked again on the new screen, a yes runs there once", async () => {
    let n = 0;
    const { fake, sap, asked } = await overview((_r, f) => {
      if (n++ === 0) f.popups = [{ title: "Note", text: "Prices were redetermined." }];
      return true;
    });
    await expect(sap.key(11)).rejects.toBeInstanceOf(Refused);
    await sap.key(0); // Continue on the information popup
    await sap.key(11);
    expect(asked).toHaveLength(2);
    expect(saves(fake)).toBe(1);
    expect(fake.orders.size).toBe(2);
  });
});

describe("core/confirm: what a yes is held to", () => {
  const info = { id: "s1", surface: "sapgui" as const, where: "w", system: "ABA", client: "800", transaction: "VA02", title: "T" };
  const key = { do: "key", key: 11 } as const;
  const rate = { risk: "commit" as const, reason: "key 11: Save" };
  test("the place of a screen: transaction, program/dynpro (leading zeros dropped) and each popup in front", () => {
    const main = parseScreen('TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)\nWINDOW wnd[0]  "Change Order 4711"');
    expect(placeOf(main)).toBe("VA02 SAPMV45A/4001");
    const popup = parseScreen('TRANSACTION VA02  PROGRAM SAPLSPO1  SCREEN 0500  SYSTEM ABA (800)\nWINDOW wnd[0]  "Change Order 4711"\nWINDOW wnd[1]  "Save Document"');
    expect(placeOf(popup)).toBe('VA02 SAPLSPO1/500, popup "Save Document"');
  });
  test("the screen is compared only when both sides read it (sap_act's elicitation does not)", () => {
    expect(changedSince(shownOf(info, key, rate, 0), shownOf(info, key, rate, 0, "VA02 SAPMV45A/4001"))).toEqual([]);
    expect(changedSince(shownOf(info, key, rate, 0, "VA02 SAPMV45A/4001"), shownOf(info, key, rate, 0, 'VA02 SAPMV45A/4001, popup "P"'))).toEqual(['screen was "VA02 SAPMV45A/4001", is now "VA02 SAPMV45A/4001, popup "P""']);
  });
  test("the line for other actions names who was asked; sap_act's wording is unchanged", () => {
    expect(changedSince(shownOf(info, key, rate, 1), shownOf(info, key, rate, 3))).toEqual(["2 other action(s) ran in this session while the user was asked"]);
    expect(changedSince(shownOf(info, key, rate, 1), shownOf(info, key, rate, 2), "onConfirm decided")).toEqual(["1 other action(s) ran in this session while onConfirm decided"]);
  });
});
