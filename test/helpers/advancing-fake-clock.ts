/**
 * Bun's fake timers, moved on while a test awaits: setTimeout, setInterval, Date.now and performance.now run on a
 * clock that goes 1 ms forward each time the event loop has nothing else to do, as on a machine with no load. A wait
 * of the product's own (a 5 s probe, a 1 s quiet time, a 600 ms idle timeout) then takes no real time, and what a test
 * measures with Date.now() is what the code waited by its own timers, not what a busy runner added: a lower bound
 * proves the wait as before, and an upper bound holds under load.
 *
 *   useFakeClock();                            // every test of the file (or of the describe)
 *   await onFakeClock(async () => { ... });    // one test, or a part of it
 *
 * For code that runs in Node on fakes only: no Chrome, no I/O, no MCP transport with timeouts of its own (their
 * timers would run out at once). Timers left when a test ends are dropped, not fired into the next test.
 */
import { afterEach, beforeEach, jest } from "bun:test";

/** The real setImmediate: Bun's fake timers do not replace it; taken before any test turns them on, in case one does. */
const realSetImmediate = globalThis.setImmediate;
/** Stops the running clock's ticks; undefined when the real clock runs. */
let stopTicks: (() => void) | undefined;

export function startFakeClock(): void {
  if (stopTicks) throw new Error("the fake clock already runs: stopFakeClock first");
  jest.useFakeTimers();
  // Each clock its own flag: a tick of the clock before, still queued, does not move this one.
  let on = true;
  const tick = () => {
    if (!on || !jest.isFakeTimers()) return;
    jest.advanceTimersByTime(1);
    realSetImmediate(tick);
  };
  realSetImmediate(tick);
  stopTicks = () => {
    on = false;
  };
}

export function stopFakeClock(): void {
  stopTicks?.();
  stopTicks = undefined;
  if (jest.isFakeTimers()) {
    jest.clearAllTimers();
    jest.useRealTimers();
  }
}

/** The fake clock for each test of the file, or of the describe it is called in. */
export function useFakeClock(): void {
  beforeEach(startFakeClock);
  afterEach(stopFakeClock);
}

/** Runs `fn` on the fake clock, then puts the real one back. */
export async function onFakeClock<T>(fn: () => Promise<T>): Promise<T> {
  startFakeClock();
  try {
    return await fn();
  } finally {
    stopFakeClock();
  }
}
