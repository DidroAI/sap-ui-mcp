/**
 * One call at a time per SAP session.
 *
 * A session is one screen, one keyboard and one mouse: two calls that run
 * at once type into each other's fields and press keys on each other's
 * screens (measured in Web GUI: a `set` sent without waiting for it, then
 * Enter, was wrong 10 times out of 10). The server therefore runs the calls
 * that touch a session in the order they arrived, each after the one before
 * has answered. Reads wait too: a look during an action would show the
 * screen from before it.
 */

export interface Turn {
  /** Keep this session busy after answering while an already-dispatched driver call settles. */
  holdUntil?: (operation: Promise<unknown>) => void;
  /** How long the call waited for the calls before it, in milliseconds. */
  waited: number;
  /** What ran before it, when it waited: the label of the call it waited for last. */
  after: string | undefined;
}

export class SessionQueue {
  private tails = new Map<string, { done: Promise<void>; label: string }>();
  /** The call running on each key, and whether it only reads. */
  private running = new Map<string, { reads: boolean }>();

  /**
   * Runs `f` once every call queued before it on `key` has ended (answered or failed). `reads`: the call
   * only reads the session (a look at the whole screen, a screenshot) and sends SAP nothing.
   */
  async run<T>(key: string, label: string, f: (turn: Turn) => Promise<T>, options: { reads?: boolean } = {}): Promise<T> {
    const before = this.tails.get(key);
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = { done: (before?.done ?? Promise.resolve()).then(() => mine), label };
    this.tails.set(key, tail);
    const t0 = Date.now();
    if (before) await before.done;
    const pending: Promise<unknown>[] = [];
    const me = { reads: options.reads === true };
    this.running.set(key, me);
    try {
      return await f({ holdUntil: operation => { pending.push(operation); }, waited: Date.now() - t0, after: before?.label });
    } finally {
      const finish = () => {
        if (this.running.get(key) === me) this.running.delete(key);
        release();
        if (this.tails.get(key) === tail) this.tails.delete(key);
      };
      if (pending.length) void Promise.allSettled(pending).then(finish);
      else finish();
    }
  }

  /** Is a call running or waiting on `key`? */
  busy(key: string): boolean {
    return this.tails.has(key);
  }

  /** Is a call that may send SAP something running on `key` now? Reads and calls still waiting are not. */
  acting(key: string): boolean {
    const r = this.running.get(key);
    return !!r && !r.reads;
  }
}

/** The line a call that had to wait starts with; empty when it did not wait long enough to matter. */
export function waitedLine(turn: Turn): string {
  if (turn.waited < 100) return "";
  return `(This call waited ${(turn.waited / 1000).toFixed(1)} s for the call before it on this session${turn.after ? ` (${turn.after})` : ""}: calls on one session run one after the other.)`;
}
