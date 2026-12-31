/**
 * A Web GUI person recording while the server acts: the requests of the server's own step are not the person's, and
 * the screen is read again once after them. One read per step of the server, not one per request it sent: a look that
 * pages a grid sends a request per page (0.9.0 hunt, review-surfaces F6: up to 60 full-page reads in a row).
 */
import { describe, expect, test } from "bun:test";
import type { Action, Assessment, ObservedStep } from "../../../src/core/types.js";
import { PersonWatch, type Post } from "../../../src/surfaces/webgui/observe.js";

const body = (...posts: Post[]) => JSON.stringify(posts);
const scroll: Post = { post: "action/100/wnd[0]/usr/cntlGRID/shellcont/shell", content: "firstvisiblerow=20" };
const screen: Post = { get: "state/ur" };
const enter: Post = { post: "vkey/0/ses[0]" };
const VIEW = (n: number) => `TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 100\nWINDOW wnd[0]  "Orders ${n}"`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function watching() {
  let busy = false;
  let looks = 0;
  let settles = 0;
  let send: ((body: string) => void) | undefined;
  const steps: ObservedStep[] = [];
  const rate = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });
  const w = new PersonWatch(
    {
      look: async () => VIEW(++looks),
      settle: async () => void settles++,
      requests: (cb) => {
        send = cb;
        return () => (send = undefined);
      },
      rate,
    },
    () => busy,
    (s) => void steps.push(s),
  );
  return {
    w,
    steps,
    looks: () => looks,
    settles: () => settles,
    send: (...posts: Post[]) => send?.(body(...posts)),
    busy: (b: boolean) => (busy = b),
  };
}

describe("Web GUI person recording: the screen read after the server's own step", () => {
  test("a server step of many requests (a look that pages a grid) is read once after it, not once per request", async () => {
    const p = watching();
    await p.w.start();
    expect(p.looks()).toBe(1);
    p.busy(true);
    for (let i = 0; i < 40; i++) p.send(scroll, screen);
    p.busy(false);
    await wait(250);
    // One read of the screen the server left; before the fix 40 reads ran back to back.
    expect(p.looks()).toBe(2);
    expect(p.settles()).toBe(1);
    expect(p.steps).toEqual([]);
  });

  test("a second server step after the first was read is read again", async () => {
    const p = watching();
    await p.w.start();
    p.busy(true);
    for (let i = 0; i < 5; i++) p.send(scroll, screen);
    p.busy(false);
    await wait(250);
    expect(p.looks()).toBe(2);
    p.busy(true);
    for (let i = 0; i < 5; i++) p.send(scroll, screen);
    p.busy(false);
    await wait(250);
    expect(p.looks()).toBe(3);
  });

  test("the person's step after the server's is recorded against the screen the server left", async () => {
    const p = watching();
    await p.w.start();
    p.busy(true);
    for (let i = 0; i < 10; i++) p.send(scroll, screen);
    p.busy(false);
    await wait(250);
    p.send(enter, screen);
    await wait(100);
    expect(p.steps.map((s) => s.action)).toEqual([{ do: "key", key: 0 }]);
    // Before: the one read after the server's step (2); after: the read of the person's step (3).
    expect(p.steps[0]?.before).toBe(VIEW(2));
    expect(p.steps[0]?.after).toBe(VIEW(3));
  });

  test("a server step that follows the person's step is read after it, in order", async () => {
    const p = watching();
    await p.w.start();
    p.busy(true);
    p.send(scroll, screen);
    // The server's turn ends and the person acts before the read of it has started; then the server acts again.
    p.busy(false);
    p.send(enter, screen);
    p.busy(true);
    for (let i = 0; i < 10; i++) p.send(scroll, screen);
    p.busy(false);
    await wait(400);
    expect(p.steps.map((s) => s.action)).toEqual([{ do: "key", key: 0 }]);
    // start, the read after the first server step, the person's step, one read after the second server step.
    expect(p.looks()).toBe(4);
  });
});
