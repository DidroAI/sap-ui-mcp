/**
 * The side panel as a person uses it: the status and the recording box are drawn every second, and only
 * what changed is written (a button keeps the keyboard focus; a live region is not read again); a note says
 * what went wrong in the user's words, not the agent's; grey text is readable (WCAG AA); a disabled
 * primary button looks disabled; a command is shown whole.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dir = resolve(import.meta.dir, "../../../extension");
const js = readFileSync(resolve(dir, "panel.js"), "utf8");
const css = readFileSync(resolve(dir, "panel.css"), "utf8");

/** The source from `from` to the end of the function `fn` (a top-level function ends at "\n}\n"). */
function slice(from: string, fn: string): string {
  const start = js.indexOf(from);
  const end = js.indexOf("\n}\n", js.indexOf(fn, start));
  expect(start).toBeGreaterThanOrEqual(0);
  return js.slice(start, end + 2);
}

/** A DOM node that counts the writes the panel makes to it. */
function node() {
  const n = {
    writes: 0,
    _text: "",
    _class: "",
    hidden: false,
    disabled: false,
    dataset: {} as Record<string, string>,
    classList: { toggle: () => {} },
    replaceChildren: () => n.writes++,
    get textContent() {
      return n._text;
    },
    set textContent(v: string) {
      n.writes++;
      n._text = v;
    },
    get className() {
      return n._class;
    },
    set className(v: string) {
      n.writes++;
      n._class = v;
    },
  };
  return n;
}
type Node = ReturnType<typeof node>;
function dom() {
  const nodes = new Map<string, Node>();
  const $ = (id: string) => nodes.get(id) ?? nodes.set(id, node()).get(id)!;
  const writes = () => [...nodes.values()].reduce((a, n) => a + n.writes, 0);
  return { $, writes };
}
const button = (label: string) => ({ textContent: label });

describe("the panel's status, drawn every second", () => {
  const make = () => {
    const d = dom();
    const setStatus = new Function("$", "setIcon", `${slice("const WRITE_LINE", "function setStatus(")}\nreturn setStatus;`)(d.$, () => {}) as (o: object) => void;
    return { ...d, setStatus };
  };
  const busy = () => ({ dot: "accent", tone: "accent", title: "Your agent is connected to another Chrome", detail: "It works with one Chrome at a time.", actions: [button("Reconnect")] });

  test("the same status is not written again: its button keeps the focus, the live region is not read again", () => {
    const s = make();
    s.setStatus(busy());
    const first = s.writes();
    expect(first).toBeGreaterThan(0);
    // The poll builds a new button each time; the same label is the same status.
    for (let i = 0; i < 3; i++) s.setStatus(busy());
    expect(s.writes()).toBe(first);
    expect(s.$("status-actions").writes).toBe(1);
  });

  test("a status that changed is drawn: another title, detail or button", () => {
    const s = make();
    s.setStatus(busy());
    let n = s.writes();
    for (const o of [{ ...busy(), title: "Sharing stopped" }, { ...busy(), title: "Sharing stopped", detail: "" }, { ...busy(), title: "Sharing stopped", detail: "", actions: [button("Share again")] }]) {
      s.setStatus(o);
      expect(s.writes()).toBeGreaterThan(n);
      n = s.writes();
    }
    expect(s.$("status-title").textContent).toBe("Sharing stopped");
  });
});

describe("the recording box, drawn every second", () => {
  test("only what changed is written", () => {
    const d = dom();
    let view: { hidden: boolean; on: boolean; title: string; detail: string; button: { label: string; action: string; disabled: boolean }; checks?: { n: number; text: string }[] } = { hidden: false, on: true, title: "Recording", detail: "4 steps", button: { label: "Stop", action: "stop", disabled: false } };
    const el = () => ({ append: () => {} });
    const renderRecord = new Function("$", "recordView", "document", `let recordSaid = ""; let recordLibrary = false; let recordBusy = false; let recordProposed = null; let recordChecksKey = "";\n${slice("function put(", "function renderRecord(")}\nreturn renderRecord;`)(d.$, () => view, { createElement: el, createTextNode: el }) as (
      s: object,
    ) => void;
    renderRecord({});
    const first = d.$("record-title").writes + d.$("record-detail").writes + d.$("record-btn").writes + d.$("record-dot").writes;
    renderRecord({});
    renderRecord({});
    expect(d.$("record-title").writes + d.$("record-detail").writes + d.$("record-btn").writes + d.$("record-dot").writes).toBe(first);
    view = { ...view, detail: "5 steps" };
    renderRecord({});
    expect(d.$("record-detail").textContent).toBe("5 steps");
    expect(d.$("record-title").writes).toBe(1);
    // The proposed checks after Stop: drawn once, so the boxes keep what the user ticked.
    view = { hidden: false, on: false, title: "Recording saved", detail: "Saved.", button: { label: "Add checks", action: "accept", disabled: false }, checks: [{ n: 1, text: "the transaction is \"ZA03\"" }] };
    renderRecord({});
    const drawn = d.$("record-checks").writes;
    renderRecord({});
    renderRecord({});
    expect(d.$("record-checks").writes).toBe(drawn);
  });
});

describe("a system's notes, in the user's words", () => {
  type Sys = { id: string; name: string; user?: string; passwordIn?: string | null; sso?: boolean; open?: boolean; loggingOn?: boolean; logonIssue?: { reason: string; message?: string } };
  const issues = new Function(`const opening = new Set(); const startEdit = () => {};\n${slice("const ISSUE = {", "function primaryOf(")}\nreturn { issueOf, primaryOf };`)() as {
    issueOf: (x: Sys) => { text: string } | null;
    primaryOf: (x: Sys) => { label: string };
  };

  /** openSystem, with the extension's answer `r` and the state it has after (`after`; null: the refresh failed). */
  async function open(r: object, after: Sys | null, x: Sys = after!, menuOpen = false) {
    const flashed: { text: string; type: string }[] = [];
    const said: string[] = [];
    const drawn: number[] = []; // how many notes there were at each draw of the rows
    let renders = 0; // whole-panel draws: they draw the status too
    const openSystem = new Function(
      "send",
      "flash",
      "announce",
      "after",
      "render",
      "renderSystems",
      "$",
      `const opening = new Set(); const notes = new Map(); const startEdit = () => {}; let editing = null;
       let state = { systems: [{ id: ${JSON.stringify(x.id)} }] };
       const refresh = async () => { if (after) state = { systems: [after] }; };
       ${slice("const ISSUE = {", "function issueOf(")}
       ${slice("async function openSystem(", "async function openSystem(")}
       return openSystem;`,
    )(
      async () => r,
      (_id: string, note: { text: string; type: string }) => flashed.push(note),
      (text: string) => said.push(text),
      after,
      () => renders++,
      () => drawn.push(flashed.length),
      () => ({ hidden: !menuOpen }),
    ) as (x: Sys) => Promise<void>;
    await openSystem({ id: x.id, name: x.name });
    // Only the rows are drawn after a failure: render(state) would draw the status of an older state too.
    expect(renders).toBe(1); // the "Logging on" draw, before the answer
    // A note is drawn: the last draw comes after it (none while the menu is open: it keeps its anchor).
    if (flashed.length) expect(drawn.length ? drawn.at(-1) : -1).toBe(menuOpen ? -1 : flashed.length);
    return { flashed, said };
  }

  test("a password the keychain could not give: the note says what to type here, not what the agent should ask", async () => {
    const agentText = "The saved password of ECC Dev could not be read from the keychain. Ask the user to open the extension's side panel, edit ECC Dev and save its password again.";
    const { flashed } = await open({ ok: false, reason: "password_unreadable", error: agentText }, { id: "e", name: "ECC Dev" });
    // "Save it again" kept the unreadable password: the form's password field is empty ("Saved"), and an empty one keeps it.
    expect(flashed).toEqual([{ text: "The saved password could not be read. Edit the system and type its password again.", type: "error" }]);
  });

  test("the same answer again (a user still locked): no note on top of the row, and it is said again", async () => {
    const locked: Sys = { id: "e", name: "ECC Dev", passwordIn: "keychain", logonIssue: { reason: "user_locked", message: "User is locked" } };
    const { flashed, said } = await open({ ok: false, reason: "user_locked", error: "SAP says ..." }, locked);
    expect(flashed).toEqual([]);
    expect(said).toEqual([issues.issueOf(locked)!.text]);
  });

  test("the refresh after a failure failed: only the rows are drawn, the status keeps its error", async () => {
    const x: Sys = { id: "e", name: "ECC Dev" };
    const { flashed } = await open({ ok: false, error: "Extension context invalidated." }, null, x);
    expect(flashed).toEqual([{ text: "Extension context invalidated.", type: "error" }]);
    // With the menu open the rows stay as they are, so it keeps its anchor.
    await open({ ok: false, error: "Extension context invalidated." }, null, x, true);
  });

  test("SAP's answer is kept in the row: no note on top of it", async () => {
    const { flashed, said } = await open({ ok: false, reason: "wrong_password", error: "SAP refused..." }, { id: "e", name: "ECC Dev", logonIssue: { reason: "wrong_password" } });
    expect(flashed).toEqual([]);
    expect(said).toEqual(["SAP rejected the saved password."]);
  });

  test("an error with no reason the panel knows: its own text", async () => {
    const { flashed } = await open({ ok: false, error: "Chrome could not open https://ecc.example.com" }, { id: "e", name: "ECC Dev" });
    expect(flashed).toEqual([{ text: "Chrome could not open https://ecc.example.com", type: "error" }]);
  });

  test('a locked user: "SAP says" once, SAP\'s own words, and the button tries again', () => {
    const x: Sys = { id: "e", name: "ECC Dev", passwordIn: "keychain", logonIssue: { reason: "user_locked", message: "User is locked. Please notify the person responsible" } };
    expect(issues.issueOf(x)!.text).toBe('The user is locked. SAP says: "User is locked. Please notify the person responsible". Try again once it\'s unlocked.');
    expect(issues.issueOf(x)!.text.match(/SAP says/g)).toHaveLength(1);
    expect(issues.primaryOf(x).label).toBe("Try again");
    expect(issues.issueOf({ ...x, logonIssue: { reason: "user_locked" } })!.text).toBe("The user is locked. Try again once it's unlocked.");
    // Any other row: as before.
    expect(issues.primaryOf({ id: "f", name: "S4", passwordIn: "keychain" }).label).toBe("Log on");
  });
});

describe("the status when the agent already has another Chrome", () => {
  test("the title says so, and the detail says what to do", () => {
    const busy = slice('  if (s.status === "busy") {', '  if (s.status === "busy") {');
    expect(busy).toContain('title: "Your agent is connected to another Chrome"');
    expect(busy).toContain("Close the other Chrome or profile, then click Reconnect.");
    expect(js).not.toContain("Another agent app is connected");
  });
});

// WCAG 2 contrast of two #rrggbb colours.
function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("the panel's look, read by a person", () => {
  const darkAt = css.indexOf("@media (prefers-color-scheme: dark)");
  const light = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
  const dark = css.slice(darkAt, css.indexOf("}", darkAt));
  const token = (block: string, name: string) => block.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))![1]!;
  const rule = (sel: string) => css.slice(css.indexOf(`\n${sel}`), css.indexOf("}", css.indexOf(`\n${sel}`)));

  test("grey text reads at WCAG AA (4.5:1) on the canvas, surfaces and wells, light and dark", () => {
    for (const [mode, block] of [
      ["light", light],
      ["dark", dark],
    ] as const)
      for (const on of ["bg", "surface", "well"]) {
        const ratio = contrast(token(block, "muted"), token(block, on));
        expect({ mode, on, ok: ratio >= 4.5 }).toEqual({ mode, on, ok: true });
      }
  });

  test("text a person reads is muted at the faintest: activity times and placeholders", () => {
    expect(rule(".act-time {")).toContain("color: var(--muted)");
    expect(rule(".input::placeholder")).toContain("color: var(--muted)");
  });

  test("a disabled primary button loses its dark fill", () => {
    const r = rule(".btn.primary:disabled");
    expect(r).toContain("background: var(--well)");
    expect(r).toContain("color: var(--faint)");
  });

  test("a command to copy is shown whole: wrapped, not cut with an ellipsis", () => {
    const r = rule(".copy-line code {");
    expect(r).not.toContain("ellipsis");
    expect(r).not.toContain("nowrap");
    expect(r).toContain("overflow-wrap: anywhere");
  });
});
