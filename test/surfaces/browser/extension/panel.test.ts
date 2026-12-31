/**
 * The side panel as a person uses it (extension/panel.js, and the parts of the service worker it reads), a
 * function at a time: the status and the recording box are drawn every second, and only what changed is
 * written (a button keeps the keyboard focus; a live region is not read again); a note says what went wrong
 * in the user's words, not the agent's; one state request at a time; the steps it shows; an open form that
 * follows the helper. Its look is in panel-style.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { workerSource } from "../../../helpers/extension-worker.js";

const dir = resolve(import.meta.dir, "../../../../extension");
const js = readFileSync(resolve(dir, "panel.js"), "utf8");
const css = readFileSync(resolve(dir, "panel.css"), "utf8");
const bg = workerSource();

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

// The panel polls the extension's state every second and on tab events and actions: one request at a
// time, the last state drawn last. A row's note stays its full time when a newer one replaces it.
describe("the panel's refresh", () => {
  test("one state request at a time; a refresh asked meanwhile runs once after it, and draws the last state", async () => {
    const answers: ((s: number) => void)[] = [];
    let inFlight = 0;
    let most = 0;
    const drawn: number[] = [];
    const send = () =>
      new Promise<number>((r) => {
        most = Math.max(most, ++inFlight);
        answers.push((s) => {
          inFlight--;
          r(s);
        });
      });
    const refresh = new Function("send", "render", "showView", "setStatus", `let activeTabId = 1;\n${slice("let refreshing = null;", "function refresh(")}\nreturn refresh;`)(
      send,
      (s: number) => drawn.push(s),
      () => {},
      () => {},
    ) as () => Promise<void>;
    const first = refresh();
    const second = refresh();
    const third = refresh();
    expect(answers).toHaveLength(1);
    answers[0]!(1);
    await Bun.sleep(0);
    expect(answers).toHaveLength(2);
    answers[1]!(2);
    await Promise.all([first, second, third]);
    expect(most).toBe(1);
    expect(drawn).toEqual([1, 2]);
    // Idle again: the next one asks at once.
    const fourth = refresh();
    expect(answers).toHaveLength(3);
    answers[2]!(3);
    await fourth;
    expect(drawn).toEqual([1, 2, 3]);
  });
});

describe("the panel's notes", () => {
  test("a newer note on the same row is not taken away by the older note's timer", async () => {
    const notes = new Map<string, { text: string }>();
    const flash = new Function("notes", "announce", "render", `let state = null; let editing = null;\n${slice("const noteTimers = new Map();", "function flash(")}\nreturn flash;`)(
      notes,
      () => {},
      () => {},
    ) as (id: string, note: { text: string }, ms: number) => void;
    flash("s1", { text: "Opened." }, 20);
    await Bun.sleep(10);
    const newer = { text: "Logged on." };
    flash("s1", newer, 60);
    await Bun.sleep(25);
    expect(notes.get("s1")).toBe(newer);
    await Bun.sleep(50);
    expect(notes.has("s1")).toBe(false);
  });
});

// The side panel shows two kinds of step: one that ran and one the server refused. Confirm mode is
// gone from the server, so a step in any other state (an older server's `waiting` or `declined`)
// is never recorded: shown as a plain row, it would say a save ran that did not.

/** The worker's onServerNote, run on its own with a stand-in for chrome.storage.session. */
function notes() {
  const start = bg.indexOf("function onServerNote(");
  const fn = bg.slice(start, bg.indexOf("\n}\n", start) + 2);
  const str = bg.match(/^const str = .*$/m)![0];
  const chrome = { storage: { session: { set: () => Promise.resolve() } } };
  return new Function(
    "chrome",
    `const ACTIVITY_MAX = 80; let panelInfo = null; let activity = []; ${str}\n${fn}
     return { note: onServerNote, activity: () => activity, panelInfo: () => panelInfo };`,
  )(chrome) as { note: (m: unknown) => void; activity: () => { state: string; do: string }[]; panelInfo: () => { policy: { write: string } } | null };
}

describe("the panel's steps", () => {
  test("a step that ran or was refused is kept; any other state is dropped", () => {
    const n = notes();
    n.note({ type: "activity", state: "ran", do: "set", label: "Order", value: "4711" });
    n.note({ type: "activity", state: "refused", do: "key", value: "11" });
    for (const state of ["waiting", "declined", undefined, "", 1]) n.note({ type: "activity", state, do: "key", value: "11" });
    expect(n.activity().map((e) => e.state)).toEqual(["ran", "refused"]);
  });

  test("the write policy is on or off; an older server's confirm says nothing", () => {
    const n = notes();
    for (const [write, shown] of [["on", "on"], ["off", "off"], ["confirm", ""], [undefined, ""]] as const) {
      n.note({ type: "panel", agent: "Codex", policy: { write } });
      expect(n.panelInfo()!.policy.write).toBe(shown);
    }
  });

  test("the panel has no row, status or setting left from confirm mode", () => {
    for (const gone of ['"waiting"', '"declined"', "WAIT_MS", "say yes", "wants to save", "confirm: "]) expect(js).not.toContain(gone);
    expect(css).not.toMatch(/\.act-row\.(waiting|declined)/);
  });
});

// First run: the extension comes from the store, then `setup --extension` installs the helper. The
// first system's form is open before the helper exists, and its password field (keychain only) used to
// stay off until the form was closed and opened again. The panel refreshes every second: an open form
// now follows the helper.
describe("first run: the helper installed while a system's form is open", () => {
  const body = (name: string) => {
    const start = js.indexOf(`function ${name}(`);
    return js.slice(start, js.indexOf("\n}\n", start));
  };

  test("render re-checks the password field while a form is open", () => {
    const render = body("render");
    expect(render).toContain("if (editing) updateCredFields();");
    // Only in the main view, after the rows: the form lives there.
    expect(render.indexOf("if (editing) updateCredFields();")).toBeGreaterThan(render.indexOf("renderSystems(s)"));
  });

  test("the field follows the helper's state, and its note is rewritten only when it changes", () => {
    const f = body("updateCredFields");
    expect(f).toContain('$("f-password").disabled = !can;');
    expect(f).toContain("const can = !!(h && h.ok && h.keychain);");
    expect(f).toContain('if ($("pw-where").textContent !== text) $("pw-where").textContent = text;');
    // It never clears what the user typed.
    expect(f).not.toContain('$("f-password").value');
  });

  test("the background asks again for a missing helper after a short while", () => {
    expect(bg).toMatch(/helper\.ok \|\| Date\.now\(\) - helper\.at < 15000/);
  });

  test("pairing through the helper refreshes what the extension knows about it", () => {
    const start = bg.indexOf("async function pairWithHelper(");
    const pair = bg.slice(start, bg.indexOf("\n}\n", start));
    expect(pair.lastIndexOf("await helperInfo(true);")).toBeGreaterThan(pair.indexOf("pairingCode: code"));
  });
});

describe("several copies of the agent (#314)", () => {
  /** connectedTitle with the copies the worker lists. */
  const title = new Function(`${slice("function agentOf(", "function agentOf(")}\n${slice("function copiesOf(", "function copiesOf(")}\n${slice("function connectedTitle(", "function connectedTitle(")}\nreturn connectedTitle;`)() as (s: object) => string;

  test("one copy: as before; two of one agent: connected twice; two agents: both counted", () => {
    expect(title({ agentInfo: { agent: "Claude" }, copies: [{ port: 47823, agent: "Claude" }] })).toBe("Claude is connected");
    expect(title({ agentInfo: null, copies: [] })).toBe("Your agent is connected");
    expect(title({ agentInfo: { agent: "Claude" }, copies: [{ port: 47823, agent: "Claude" }, { port: 47824, agent: "Claude" }] })).toBe("Claude is connected twice");
    expect(title({ agentInfo: { agent: "Codex" }, copies: [{ port: 47823, agent: "Claude" }, { port: 47824, agent: "Codex" }] })).toBe("2 agents are connected");
  });

  test("Settings lists each copy with its port and tabs; one copy keeps its port line", () => {
    const settings = slice("function renderSettings(", "function renderSettings(");
    expect(settings).toContain('copies.map((c) => fact(`${c.agent || "Agent"} on port `, el("b", { class: "mono" }, String(c.port)), c.tabs ?');
    expect(settings).toContain('[fact("Port ", el("b", { class: "mono" }, String(s.port)))]');
    expect(bg).toContain("copies: [...conns.values()].map((c) => ({ port: c.port, agent: c.agent, version: c.version, tabs: [...owners.values()].filter((o) => o === c).length })),");
  });
});
