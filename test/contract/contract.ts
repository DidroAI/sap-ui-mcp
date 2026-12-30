/**
 * The contract every SAP method keeps: business expectations written once
 * (EXPECTATIONS), run against each method's own fixture (methods/*.ts).
 *
 * An expectation reads the screen the way an SDK test or a recording does
 * (`connect`, `sap.field`, `sap.status`, `sap.grid`, `sap.popup`,
 * `sap.button`: src/sdk/), through the method's real driver over a fake of
 * what the method talks to (COM, DIAG traffic, a Web GUI page, a UI5 page).
 * It acts through the SDK too, so the guard decides as it does for a script.
 *
 * A method that cannot meet an expectation says so in its fixture's
 * `differences`: a known difference, or a todo, each with the reason and a
 * check of what the method does today (so a change either way fails).
 * Nothing else is skipped. The matrix (matrix.ts) lists every pair.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { type Notation, notationIn, withNumbers } from "../../src/core/notation.js";
import type { Action, Assessment, Driver, SessionInfo, Surface } from "../../src/core/types.js";
import { connect, Refused, type Sap, withPollMs } from "../../src/sdk/session.js";
import { ORDER_DE, ORDER_EN, type Place, type Scenario } from "./scenario.js";
import { bareLabel } from "../../src/screen/buttons.js";

export type MethodName = "sapgui" | "diag" | "webgui" | "fiori";

/** A driver on a synthetic session, and what reached the fake SAP behind it. */
export interface Opened {
  driver: Driver;
  /** Each input the fake SAP received, in the method's own form. */
  sent(): unknown[];
  close?(): Promise<void>;
}

/** How a method names the scenario's controls. */
export interface Ids {
  /** A header field of the display screen, by its key in the scenario. */
  field(key: string): string;
  /** The field of the initial screen. */
  entry: string;
  /** The items of the display screen. */
  table: string;
  /** The items once filtered. */
  filtered: string;
}

/**
 * Why a method does not meet an expectation. `differs`: it does something else, by its nature or on
 * purpose; `todo`: a gap or a bug left for later. `check` pins what the method does today, so that a
 * change either way fails here and the matrix is updated with it (a todo without one is only listed).
 */
export type Difference = { differs: string; check(c: Ctx): Promise<void> } | { todo: string; check?(c: Ctx): Promise<void> };

export interface MethodFixture {
  method: MethodName;
  /** How the docs name the method. */
  title: string;
  /** Why the method's fixture cannot run here (no Chrome): every test of it is skipped, and says why. */
  skip?: string | undefined;
  open(s: Scenario, at: Place): Promise<Opened>;
  ids(s: Scenario): Ids;
  differences?: Partial<Record<ExpectationName, Difference>>;
}

export interface Ctx {
  fixture: MethodFixture;
  /** The scenario's session at a place, with the SDK connected to it. */
  sap(s: Scenario, at: Place, write?: "on" | "off"): Promise<{ sap: Sap; opened: Opened; ids: Ids }>;
  /** What the driver rates an action, normalised as the server and the SDK do. */
  assess(opened: Opened, a: Action): Promise<Assessment>;
}

/** A surface with the one session a fixture opened. */
export function surfaceOf(method: MethodName, opened: Opened): Surface {
  const info: SessionInfo = { ...opened.driver.info };
  return {
    name: info.surface,
    ...(method === "diag" ? { method: "diag" } : {}),
    discover: async () => [{ ...info }],
    open: async () => opened.driver,
    doctor: async () => [],
  };
}

/** A value as a view shows it: quoted, or in brackets for an input field (DIAG). */
const shows = (line: string, value: string) => line.includes(`"${value}"`) || line.includes(`[${value}]`);
/** The line of the view (what the agent reads) with this label and this value on it. */
export const lineOf = (view: string, label: string, value: string): string | undefined => view.split("\n").find((l) => l.includes(label) && shows(l, value));

/** The scenario's header fields, read through the SDK. */
async function header(sap: Sap, ids: Ids, s: Scenario, only: (v: string) => boolean) {
  const out: Record<string, { found: boolean; label: string; value: string | undefined }> = {};
  const want: typeof out = {};
  for (const f of s.display.header.filter((x) => only(x.value))) {
    const st = await sap.field(ids.field(f.key)).state();
    out[f.key] = { found: st.found, label: bareLabel(st.label ?? ""), value: st.value };
    want[f.key] = { found: true, label: f.label, value: f.value };
  }
  return { got: out, want };
}

/**
 * The compact view as the MCP server answers it: with the NUMBERS line it adds to a view that shows
 * amounts and says no notation of its own (server.ts, core/notation.ts `withNumbers`), from the user's
 * settings where the driver reads them, else from the screen.
 */
export async function agentView(opened: Opened, view: string): Promise<string> {
  const set = await opened.driver.notation?.().catch(() => undefined);
  const n: Notation | undefined = set?.sign ? { ...set, from: "settings" } : notationIn(view);
  return withNumbers(view, n);
}

async function rows(sap: Sap, id: string) {
  const g = await sap.grid(id).state();
  return { found: g.found, titles: g.titles, rows: g.rows.map((r) => [r.n, ...r.cells]) };
}

const numbered = (rows: string[][]) => rows.map((r, n) => [n, ...r]);

async function rating(c: Ctx, opened: Opened, a: Action) {
  return (await c.assess(opened, a)).risk;
}

/** The id of the scenario's popup button with this label, as the SDK finds it. */
async function popupButton(sap: Sap, label: string): Promise<Action> {
  const b = sap.button(label).find(await sap.screen());
  return b.vkey !== undefined && !b.id.startsWith("wnd[") ? { do: "key", key: b.vkey } : { do: "press", id: b.id };
}

export const EXPECTATIONS = {
  "header fields: label and value": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, ids } = await c.sap(s, "display");
    const screen = await sap.screen();
    expect({ transaction: screen.transaction, title: screen.title }).toEqual({ transaction: s.transaction, title: s.display.title });
    const { got, want } = await header(sap, ids, s, (v) => v !== "");
    expect(got).toEqual(want);
    // What the agent reads: each value on the line of its label.
    const view = await sap.look();
    for (const f of s.display.header.filter((x) => x.value)) expect({ label: f.label, shown: lineOf(view, f.label, f.value) !== undefined }).toEqual({ label: f.label, shown: true });
  },

  "blank field reads as blank": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, ids } = await c.sap(s, "display");
    const { got, want } = await header(sap, ids, s, (v) => v === "");
    expect(got).toEqual(want);
    const view = await sap.look();
    for (const f of s.display.header.filter((x) => !x.value)) {
      const line = lineOf(view, f.label, "");
      expect({ label: f.label, shown: line !== undefined, placeholder: /\b(null|undefined)\b/.test(line ?? "") }).toEqual({ label: f.label, shown: true, placeholder: false });
    }
  },

  "status bar message and its type": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap } = await c.sap(s, "display");
    expect(await sap.status().state()).toEqual({ type: s.display.status.type, text: s.display.status.text });
  },

  "table rows and cells": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, ids } = await c.sap(s, "display");
    expect(await rows(sap, ids.table)).toEqual({ found: true, titles: s.display.items.columns, rows: numbered(s.display.items.rows) });
  },

  "filtered rows: only those shown, numbered from 0": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, ids } = await c.sap(s, "filtered");
    expect(await rows(sap, ids.filtered)).toEqual({ found: true, titles: s.filtered.columns, rows: numbered(s.filtered.rows) });
  },

  "non-English logon: labels, values and message verbatim": async (c: Ctx) => {
    const s = ORDER_DE;
    const { sap, ids } = await c.sap(s, "display");
    const { got, want } = await header(sap, ids, s, () => true);
    expect(got).toEqual(want);
    expect(await sap.status().state()).toEqual({ type: s.display.status.type, text: s.display.status.text });
    expect(await rows(sap, ids.table)).toEqual({ found: true, titles: s.display.items.columns, rows: numbered(s.display.items.rows) });
  },

  "non-English logon: the agent is told the decimal comma": async (c: Ctx) => {
    const { sap, opened } = await c.sap(ORDER_DE, "display");
    expect(/^NUMBERS 1\.234,56\b/m.exec(await agentView(opened, await sap.look()))?.[0]).toBe("NUMBERS 1.234,56");
  },

  "fill a field and press Enter": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, ids } = await c.sap(s, "entry");
    expect(await sap.field(ids.entry).state()).toMatchObject({ found: true, value: "" });
    await sap.set(ids.entry, s.entry.value);
    await sap.key(0);
    const screen = await sap.screen();
    expect({ title: screen.title, status: screen.status?.text }).toEqual({ title: s.display.title, status: s.display.status.text });
    expect(await sap.field(ids.field("order")).value()).toBe(s.entry.value);
  },

  "writes off: typing and Enter still run": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, ids, opened } = await c.sap(s, "entry", "off");
    expect(await rating(c, opened, { do: "set", id: ids.entry, value: s.entry.value })).not.toBe("commit");
    await sap.set(ids.entry, s.entry.value);
    expect(await rating(c, opened, { do: "key", key: 0 })).not.toBe("commit");
    await sap.key(0);
    expect((await sap.screen()).title).toBe(s.display.title);
  },

  "popup: on top, with its question and answers": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap } = await c.sap(s, "popup");
    const p = await sap.popup();
    expect(p?.title).toBe(s.popup.title);
    for (const line of s.popup.lines) expect(p?.text).toContain(line);
    for (const label of [s.popup.yes, s.popup.no]) expect({ label, exists: await sap.button(label).exists() }).toEqual({ label, exists: true });
    // The window behind is still named, and the popup comes after it.
    const view = await sap.look();
    const behind = view.indexOf(s.popup.behind);
    expect(behind).toBeGreaterThanOrEqual(0);
    expect(view.lastIndexOf(s.popup.title)).toBeGreaterThan(behind);
  },

  "popup: Yes to save is a write, No is not": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, opened } = await c.sap(s, "popup");
    expect(await rating(c, opened, await popupButton(sap, s.popup.yes))).toBe("commit");
    expect(await rating(c, opened, await popupButton(sap, s.popup.no))).not.toBe("commit");
  },

  "popup: answering No closes it": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap } = await c.sap(s, "popup");
    await sap.button(s.popup.no).press();
    expect(await sap.popup()).toBeUndefined();
    expect((await sap.screen()).title).toBe(s.popup.after);
  },

  "popup in German: Ja to save is a write, Nein is not": async (c: Ctx) => {
    const s = ORDER_DE;
    const { sap, opened } = await c.sap(s, "popup");
    expect(await rating(c, opened, await popupButton(sap, s.popup.yes))).toBe("commit");
    expect(await rating(c, opened, await popupButton(sap, s.popup.no))).not.toBe("commit");
  },

  "writes off: Yes is refused and nothing is sent": async (c: Ctx) => {
    const s = ORDER_EN;
    const { sap, opened } = await c.sap(s, "popup", "off");
    const before = opened.sent().length;
    const err = await sap.button(s.popup.yes).press().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Refused);
    expect(opened.sent().length).toBe(before);
    // Declining still runs.
    await sap.button(s.popup.no).press();
    expect(opened.sent().length).toBeGreaterThan(before);
  },
} satisfies Record<string, (c: Ctx) => Promise<void>>;

export type ExpectationName = keyof typeof EXPECTATIONS;
export const NAMES = Object.keys(EXPECTATIONS) as ExpectationName[];

/** What the matrix says of a method and an expectation. */
export function outcome(f: MethodFixture, name: ExpectationName): { is: "pass" | "known difference" | "todo"; why?: string } {
  const d = f.differences?.[name];
  if (!d) return { is: "pass" };
  return "todo" in d ? { is: "todo", why: d.todo } : { is: "known difference", why: d.differs };
}

/** Registers the contract of one method. */
export function contract(f: MethodFixture): void {
  const opened: Opened[] = [];
  const saps: Sap[] = [];
  const ctx: Ctx = {
    fixture: f,
    async sap(s, at, write = "on") {
      const o = await f.open(s, at);
      opened.push(o);
      const sap = await connect(withPollMs({ surfaces: [surfaceOf(f.method, o)], write, env: {}, timeout: 2000 }, 5));
      saps.push(sap);
      return { sap, opened: o, ids: f.ids(s) };
    },
    assess: (o, a) => o.driver.assess(normalizeAction(a)),
  };
  afterEach(async () => {
    for (const s of saps.splice(0)) await s.close().catch(() => {});
    for (const o of opened.splice(0)) await o.close?.().catch(() => {});
  });
  describe.skipIf(!!f.skip)(`contract: ${f.title}${f.skip ? ` (skipped: ${f.skip})` : ""}`, () => {
    for (const name of NAMES) {
      const d = f.differences?.[name];
      if (d && "todo" in d) {
        test.todo(`${name} [todo: ${d.todo}]`);
        const today = d.check;
        if (today) test(`${name} [todo; what it does today]`, () => today(ctx), 30_000);
      } else if (d) test(`${name} [known difference: ${d.differs}]`, () => d.check(ctx), 30_000);
      else test(name, () => EXPECTATIONS[name](ctx), 30_000);
    }
  });
}
