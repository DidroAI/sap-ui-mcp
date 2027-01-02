/**
 * A browser tab as the surfaces drive it (src/surfaces/browser/tab.ts): an answer within a set time, and the
 * focus emulation that makes a background tab behave as the focused one. Fake pages only.
 */
import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { drawFully, keepDrawn, keepFocused, within } from "../../../src/surfaces/browser/tab.js";

describe("within: an answer, or the fallback after a set time", () => {
  test("the answer when it comes in time, the fallback when it fails or is late", async () => {
    expect(await within(Promise.resolve(1), 1000, 0)).toBe(1);
    expect(await within(Promise.reject(new Error("closed")), 1000, 0)).toBe(0);
    expect(await within(new Promise<number>(() => {}), 20, 0)).toBe(0);
  });
  test("the timer is cleared when the answer comes first", async () => {
    const set = globalThis.setTimeout;
    const cleared: unknown[] = [];
    const clear = globalThis.clearTimeout;
    let made: unknown;
    globalThis.setTimeout = ((fn: () => void, ms: number) => (made = set(fn, ms))) as typeof setTimeout;
    globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => {
      cleared.push(t);
      clear(t);
    }) as typeof clearTimeout;
    try {
      expect(await within(Promise.resolve("x"), 60_000, "late")).toBe("x");
    } finally {
      globalThis.setTimeout = set;
      globalThis.clearTimeout = clear;
    }
    expect(cleared).toContain(made);
  });
});

describe("keepFocused: one focus emulation per tab", () => {
  function fakePage(fail = false, sendFails = false) {
    const state = { sessions: 0, sent: [] as string[], detached: 0 };
    const page = {
      context: () => ({
        newCDPSession: async () => {
          state.sessions++;
          await new Promise((r) => setTimeout(r, 10));
          if (fail) throw new Error("Target closed");
          return {
            send: async (method: string) => {
              state.sent.push(method);
              if (sendFails) throw new Error("Emulation not allowed");
            },
            detach: async () => void state.detached++,
          };
        },
      }),
    } as unknown as Page;
    return { page, state };
  }

  test("calls that come together open one CDP session; later calls open none", async () => {
    const { page, state } = fakePage();
    expect(await Promise.all([keepFocused(page), keepFocused(page), keepFocused(page)])).toEqual([true, true, true]);
    expect(await keepFocused(page)).toBe(true);
    expect(state.sessions).toBe(1);
    expect(state.sent).toEqual(["Emulation.setFocusEmulationEnabled"]);
  });

  test("a tab that refused is asked again on the next call", async () => {
    const { page, state } = fakePage(true);
    expect(await Promise.all([keepFocused(page), keepFocused(page)])).toEqual([false, false]);
    expect(state.sessions).toBe(1);
    expect(await keepFocused(page)).toBe(false);
    expect(state.sessions).toBe(2);
  });

  test("a CDP session that refused focus emulation is detached", async () => {
    const { page, state } = fakePage(false, true);
    expect(await keepFocused(page)).toBe(false);
    expect(state.detached).toBe(1);
    expect(await keepFocused(page)).toBe(false);
    expect(state.sessions).toBe(2);
    expect(state.detached).toBe(2);
  });
});

describe("drawFully: a background tab drawn at full rate while the agent works in it", () => {
  function fakePage(refuse = false) {
    const state = { sessions: 0, sent: [] as string[], detached: 0 };
    const page = {
      context: () => ({
        newCDPSession: async () => {
          state.sessions++;
          return {
            on: () => {},
            send: async (method: string) => {
              state.sent.push(method);
              if (refuse) throw new Error("not allowed");
            },
            detach: async () => void state.detached++,
          };
        },
      }),
    } as unknown as Page;
    return { page, state };
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("one small screencast, which ends by itself after the last action", async () => {
    const { page, state } = fakePage();
    expect(await drawFully(page, 80)).toBe(true);
    await wait(50);
    expect(await drawFully(page, 80)).toBe(true);
    await wait(50);
    expect(state.sent).toEqual(["Page.startScreencast"]);
    await wait(80);
    expect(state.sent).toEqual(["Page.startScreencast", "Page.stopScreencast"]);
    expect(state).toMatchObject({ sessions: 1, detached: 1 });
    // The next action in it starts one again.
    expect(await drawFully(page, 10)).toBe(true);
    expect(state.sessions).toBe(2);
  });

  test("a browser that refuses leaves no session behind, and the caller is told", async () => {
    const { page, state } = fakePage(true);
    expect(await drawFully(page)).toBe(false);
    expect(state.detached).toBe(1);
  });

  test("keepDrawn starts nothing in a tab that is not drawn so", () => {
    const { page, state } = fakePage();
    keepDrawn(page);
    expect(state.sessions).toBe(0);
  });
});
