/**
 * Where a driver's time went, by phase (SAP-6): each phase's own time, without the phases inside it, summed over the
 * calls since a moment (the start of the server's call). Said in the timing line of an answer (SAP_TIMINGS=on, or
 * "timing":true): "1840 ms: idle 2× 1410 (waitForUI5 1012 ms; 398 ms), read 2× 260, look 1× 3 (unchanged), act 120".
 */

interface Done {
  name: string;
  /** When it began. */
  start: number;
  /** Its own time, without the phases inside it. */
  self: number;
  /** A word on it (an idle wait's note, "unchanged"). */
  note?: string;
}

interface Open {
  name: string;
  start: number;
  inner: number;
}

/** The phases kept, at most: older ones are dropped (a batch of 20 steps on a launchpad of several frames keeps all its own). */
const KEEP = 5000;

export class Phases {
  private done: Done[] = [];
  private open: Open[] = [];
  /** When the newest phase dropped began: a line from then on says it is not whole. */
  private droppedAt = -1;

  /** Runs `fn` as the phase `name`; `note` says a word on its result. */
  async time<T>(name: string, fn: () => Promise<T>, note?: (r: T) => string | undefined): Promise<T> {
    const me: Open = { name, start: Date.now(), inner: 0 };
    this.open.push(me);
    let r: T | undefined;
    let ok = false;
    try {
      r = await fn();
      ok = true;
      return r;
    } finally {
      const total = Date.now() - me.start;
      const at = this.open.lastIndexOf(me);
      if (at >= 0) this.open.splice(at, 1);
      const parent = this.open.at(-1);
      if (parent) parent.inner += total;
      let said: string | undefined;
      try {
        said = ok ? note?.(r as T) : undefined;
      } catch {
        said = undefined;
      }
      this.done.push({ name, start: me.start, self: Math.max(0, total - me.inner), ...(said ? { note: said } : {}) });
      if (this.done.length > KEEP) for (const d of this.done.splice(0, this.done.length - KEEP)) this.droppedAt = Math.max(this.droppedAt, d.start);
    }
  }

  /** The phases that began at `since` or later, as one line; undefined when there are none. */
  text(since = 0): string | undefined {
    const mine = this.done.filter((d) => d.start >= since);
    if (!mine.length) return undefined;
    const by = new Map<string, { n: number; ms: number; notes: string[] }>();
    for (const d of mine) {
      const s = by.get(d.name) ?? { n: 0, ms: 0, notes: [] };
      s.n++;
      s.ms += d.self;
      if (d.note) s.notes.push(d.note);
      by.set(d.name, s);
    }
    const total = mine.reduce((a, d) => a + d.self, 0);
    const parts = [...by.entries()]
      .sort((a, b) => b[1].ms - a[1].ms)
      .map(([k, s]) => `${k} ${s.n > 1 ? `${s.n}× ` : ""}${s.ms}${s.notes.length ? ` (${s.notes.slice(0, 4).join("; ")}${s.notes.length > 4 ? "; …" : ""})` : ""}`);
    return `${total} ms: ${parts.join(", ")}${this.droppedAt >= since ? " (not whole: the first phases were dropped)" : ""}`;
  }
}
