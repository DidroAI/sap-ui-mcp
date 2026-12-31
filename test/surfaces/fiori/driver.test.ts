/**
 * The Fiori driver on a fake tab: what it refuses before it touches the page
 * (the logon page), and the screenshot of a tab in the background.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { ActionError, type SessionInfo } from "../../../src/core/types.js";
import { FioriDriver, fioriGridOp } from "../../../src/surfaces/fiori/driver.js";
import { maskCandidates } from "../../../src/surfaces/browser/mask.js";
import { createServer } from "../../../src/mcp/server.js";
import { onFakeClock } from "../../helpers/advancing-fake-clock.js";
import { FakeControl, FakeEl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { surfaceOf } from "../../contract/contract.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { fioriIntentOfOkcode, HOME_INTENT } from "../../../src/surfaces/fiori/open.js";
import { focusIn } from "../../../src/surfaces/fiori/frames.js";
import { ui5RowOf } from "../../../src/surfaces/fiori/page/rows.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Logon } from "../../../src/surfaces/fiori/page/shell.js";

interface Fake {
  /** What `ui5Logon` answers in each frame. */
  logon: boolean[];
  /** Functions the driver ran in the page, by name. */
  ran: string[];
  keys: string[];
  /** Screenshots fail until the tab is brought to the front. */
  background: boolean;
  front: number;
}

function fakeTab(fake: Fake): ChromeTab {
  const frame = (i: number) => ({
    isDetached: () => false,
    parentFrame: () => null,
    url: () => "https://host/sap/bc/ui2/flp",
    evaluate: async (fn: (...a: unknown[]) => unknown) => {
      fake.ran.push(fn.name || "inline");
      if (fn === (ui5Logon as unknown)) return fake.logon[i] ?? false;
      if (fn === (maskCandidates as unknown)) return { items: [], texts: [], groups: [], canvas: 0, vw: 100 };
      return undefined;
    },
    waitForLoadState: async () => {},
  });
  const frames = fake.logon.map((_, i) => frame(i));
  const page = {
    frames: () => frames,
    mainFrame: () => frames[0],
    url: () => "https://host/sap/bc/ui2/flp",
    title: async () => "Logon",
    keyboard: { press: async (k: string) => void fake.keys.push(k) },
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    bringToFront: async () => {
      fake.front++;
      fake.background = false;
    },
    screenshot: async (o: { type: string; timeout?: number }) => {
      if (fake.background) throw new Error(`Timeout ${o.timeout}ms exceeded`);
      return Buffer.from("PNG");
    },
  };
  return { id: "T1", title: "Logon", url: page.url(), page } as unknown as ChromeTab;
}

const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1" };
const driver = (fake: Fake) => new FioriDriver(fakeTab(fake), INFO, 1, { recordReplay: false, idleTimeoutMs: 2000 });
const fresh = (more: Partial<Fake> = {}): Fake => ({ logon: [false], ran: [], keys: [], background: false, front: 0, ...more });

describe("fiori driver: the logon page", () => {
  test("every action is refused, in assess and in act, before anything else runs in the page", async () => {
    const fake = fresh({ logon: [true] });
    const d = driver(fake);
    for (const action of [
      { do: "set", id: "USERNAME_FIELD-inner", value: "ME" },
      { do: "set", id: "PASSWORD_FIELD-inner", value: "secret" },
      { do: "key", key: "Enter" },
      { do: "press", id: "LOGIN_LINK" },
      { do: "okcode", value: "/nVA03" },
    ]) {
      await expect(d.assess(action)).rejects.toThrow("This server never logs on; log on yourself, then ask again");
      await expect(d.act(action)).rejects.toThrow("This server never logs on; log on yourself, then ask again");
      await expect(d.act(action)).rejects.toBeInstanceOf(ActionError);
    }
    expect(fake.keys).toEqual([]);
    expect(new Set(fake.ran)).toEqual(new Set(["ui5Logon"]));
  });

  test("a logon page in a frame of the tab counts too", async () => {
    const d = driver(fresh({ logon: [false, true] }));
    await expect(d.act({ do: "key", key: "Enter" })).rejects.toThrow("never logs on");
  });

  test("a page that is not a logon page is not refused for that reason", async () => {
    const fake = fresh();
    const e = (await driver(fake)
      .act({ do: "key", key: "Enter" })
      .catch((x: unknown) => x)) as Error;
    expect(e.message).not.toContain("never logs on");
    expect(fake.ran[0]).toBe("ui5Logon");
  });
});

describe("fiori driver: open, Back and unknown keys", () => {
  /** A launchpad tab whose page answers each in-page function by name. */
  function shellTab(answers: Record<string, unknown>, ran: string[], clicks: string[], target?: Record<string, unknown>, asked: unknown[] = []): ChromeTab {
    const frame = {
      isDetached: () => false,
      url: () => "https://host/sap/bc/ui2/flp",
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        ran.push(`${fn.name || "inline"}${typeof arg === "string" ? `(${arg})` : ""}`);
        if (fn.name === "ui5Control") asked.push(arg);
        if (fn.name in answers) return answers[fn.name];
        if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
        if (fn.name === "ui5Logon") return false;
        // The frame check: a UI5 frame.
        return fn.name ? undefined : "ui5";
      },
      waitForLoadState: async () => {},
      locator: () => ({ first: () => ({ click: async () => void clicks.push("target"), ...target }) }),
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      url: () => "https://host/sap/bc/ui2/flp",
      title: async () => "Home",
      keyboard: { press: async (k: string) => void clicks.push(k) },
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
    };
    return { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
  }
  const on = (answers: Record<string, unknown>, target?: Record<string, unknown>) => {
    const ran: string[] = [];
    const clicks: string[] = [];
    const asked: unknown[] = [];
    return { d: new FioriDriver(shellTab(answers, ran, clicks, target, asked), INFO, 1, { recordReplay: false, idleTimeoutMs: 2000 }), ran, clicks, asked };
  };

  test("check: the page gets on or off, read as on every surface; a value that is neither is refused before the page is asked", async () => {
    const { d, asked } = on({ ui5Control: { status: "DONE", note: "CheckBox #app--Blocked" } });
    for (const [value, want] of [["on", true], ["", false], [" ", false], ["off", false], [undefined, true]] as const) {
      await d.act({ do: "check", id: "Blocked", ...(value !== undefined ? { value } : {}) });
      expect([value, asked.at(-1)]).toEqual([value, { handle: "Blocked", op: "check", value: want }]);
    }
    const n = asked.length;
    await expect(d.act({ do: "check", id: "Blocked", value: "maybe" })).rejects.toThrow("says neither on nor off");
    expect(asked).toHaveLength(n);
  });

  test("FIORI-05: a field that UI5 draws again while it is filled still gets its key, at once", async () => {
    // The marked element is gone after the fill (a date range that was cleared): the key on it times out.
    const gone = { evaluate: async () => false, fill: async () => {}, press: async () => Promise.reject(new Error("locator.press: Timeout 1500ms exceeded.")), count: async () => 0 };
    const cleared = on({ ui5Control: { status: "TARGET", note: "sap.m.DynamicDateRange app--Date-inner" } }, gone);
    expect(await cleared.d.act({ do: "set", id: "Date-inner", value: "" })).toContain("set sap.m.DynamicDateRange app--Date-inner; idle");
    expect(cleared.clicks).toEqual(["Tab"]);
    // Still there and not taking the key: that is said.
    const covered = on({ ui5Control: { status: "TARGET", note: "sap.m.Input app--X" } }, { ...gone, count: async () => 1 });
    await expect(covered.d.act({ do: "set", id: "X", value: "1" })).rejects.toThrow("it is hidden or not ready, and no popup is open");
  });

  test("open sets the launchpad's hash and is rated before any control is looked up", async () => {
    const { d, ran } = on({ ui5Open: "OK" });
    expect(await d.assess({ do: "open", app: "#SalesOrder-manage" })).toMatchObject({ risk: "navigate" });
    // The launchpad is asked whether it has the app (ui5Apps); no control is looked up.
    expect(ran).toEqual(["ui5Logon", "ui5Apps"]);
    expect(await d.act({ do: "open", app: "SalesOrder-manage" })).toContain("open #SalesOrder-manage; idle");
    expect(ran).toContain("ui5Open(#SalesOrder-manage)");
  });
  test("open refuses a URL, in assess and in act, and a tab without a launchpad", async () => {
    const { d, ran } = on({ ui5Open: "NOSHELL" });
    for (const app of ["https://evil.example/sap/bc/ui2/flp#SalesOrder-manage", "//evil.example", "javascript:alert(1)"]) {
      await expect(d.assess({ do: "open", app })).rejects.toThrow("never a URL");
      await expect(d.act({ do: "open", app })).rejects.toThrow("never a URL");
    }
    expect(ran.some((r) => r.startsWith("ui5Open"))).toBe(false);
    await expect(d.act({ do: "open", app: "#SalesOrder-manage" })).rejects.toThrow("launchpad tab only");
  });
  test("a key the surface does not have fails in assess: the user is not asked to confirm it", async () => {
    const { d } = on({});
    await expect(d.assess({ do: "key", key: "F9" })).rejects.toThrow('Unknown key "F9". Fiori keys: Enter');
  });
  test("Back presses the launchpad's back button; without one it opens the home page, never the browser's earlier site", async () => {
    const shell = on({ ui5Back: "BUTTON" });
    expect(await shell.d.act({ do: "key", key: "Back" })).toContain("key Back: the launchpad's back button");
    expect(shell.clicks).toEqual(["target"]);
    const first = on({ ui5Back: "HOME" });
    expect(await first.d.act({ do: "key", key: 3 })).toContain("the launchpad's home page was opened");
    expect(first.clicks).toEqual([]);
  });

  test("an okcode that names an app opens it; /n opens the home page; a transaction is still refused", async () => {
    for (const [value, intent] of [
      ["/nPurchaseOrder-manage", "#PurchaseOrder-manage"],
      ["#Material-transferStock", "#Material-transferStock"],
      ["/n#SalesOrder-display?SalesOrder=4711", "#SalesOrder-display?SalesOrder=4711"],
      ["/n", "#Shell-home"],
    ] as const) {
      const { d, ran } = on({ ui5Open: "OK" });
      expect(await d.assess({ do: "okcode", value })).toMatchObject({ risk: "navigate" });
      const said = await d.act({ do: "okcode", value });
      expect([value, said]).toEqual([value, expect.stringContaining(`okcode ${value} in a Fiori tab is `)]);
      expect(said).toContain(`open ${intent}; idle`);
      expect(ran).toContain(`ui5Open(${intent})`);
    }
    const { d } = on({ ui5Open: "OK" });
    await expect(d.act({ do: "okcode", value: "/nVA01" })).rejects.toThrow('"okcode" works on SAP GUI screens only');
  });
  test("a grid row selected or opened is the row selected or pressed", async () => {
    const pressed = on({ ui5RowOf: { id: "app--items-row3" }, ui5Control: { status: "TARGET", note: "sap.m.ColumnListItem app--items-row3" } });
    expect(await pressed.d.act({ do: "grid", id: "items", row: 3, how: "double" })).toStartWith("grid row 3 in a Fiori tab is press on the row; press sap.m.ColumnListItem app--items-row3; idle");
    expect(pressed.clicks).toEqual(["target"]);
    const selected = on({ ui5RowOf: { id: "app--items-row0" }, ui5Control: { status: "DONE", note: "sap.m.ColumnListItem app--items-row0 selected" } });
    expect(await selected.d.act({ do: "grid", id: "items", row: 0, how: "select" })).toStartWith("grid row 0 in a Fiori tab is select on the row; select ");
    const missing = on({ ui5RowOf: { why: "row 40 of items is not on screen (rows 0 to 19 are): scroll to it first" } });
    await expect(missing.d.act({ do: "grid", id: "items", row: 40, how: "select" })).rejects.toThrow("row 40 of items is not on screen");
    // A cell, or a grid without a row, has no Fiori meaning.
    await expect(on({}).d.act({ do: "grid", id: "items", row: 1, col: "A", how: "cell" })).rejects.toThrow('"grid" works on SAP GUI screens only');
  });
});

describe("fiori: combo on a button never presses it (review S1)", () => {
  /** sap_act on a fake Fiori draft (Save is #activate), through the guard, with these settings. */
  async function actOn(env: Record<string, string>) {
    const o = await openFiori(ORDER_EN, "draft");
    const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const act = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { o, act };
  }
  test("with writes off, combo on Save is refused as its press is, and nothing is clicked", async () => {
    const { o, act } = await actOn({ SAP_WRITE: "off" });
    for (const args of [{ do: "combo", id: "activate" }, { do: "combo", id: "activate", key: "x" }, { do: "press", id: "activate" }]) {
      const r = await act(args);
      expect([args, r.error, r.text]).toEqual([args, true, expect.stringContaining("writes are off")]);
    }
    expect(o.sent()).toEqual([]);
    expect(o.world.toast).toBe("");
  });
  test("with writes on, combo on Save fails and says to press it; nothing is clicked", async () => {
    const { o, act } = await actOn({ SAP_WRITE: "on" });
    const r = await act({ do: "combo", id: "activate" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('is not a dropdown: combo picks an entry of a list, and nothing was done. To press it, use {"do":"press","id":"activate"}');
    expect(o.sent()).toEqual([]);
    expect(o.world.toast).toBe("");
  });
});

describe("fiori: a launchpad tab whose Web GUI app runs a blocked transaction (review F8)", () => {
  const ADDRESS = "https://fiori.test/sap/bc/ui2/flp?sap-client=100#Shell-startGUI?sap-ui2-tcode=SE38";
  /**
   * The fake tab after a tile opened ADDRESS; `frame`: what its shown Web GUI frame says it runs (none: the frame
   * still loads). `at`: the address of the tab, the path of the frame and the intent, when not those of Shell-startGUI.
   */
  async function startGuiTab(frame?: string, at: { address?: string; frameUrl?: string; intent?: string } = {}) {
    const o = await openFiori(ORDER_EN, "entry");
    const base = o.world.run.bind(o.world);
    o.world.run = (fn, arg) => (fn.name === "ui5Info" ? { ui5: true, launchpad: true, title: "ABAP Editor", intent: at.intent ?? "Shell-startGUI", system: "S4D", client: "100", sources: {} } : base(fn, arg));
    const tab = o.world.tab();
    const page = tab.page as unknown as { url: () => string; frames: () => unknown[] };
    page.url = () => at.address ?? ADDRESS;
    if (frame !== undefined) {
      const top = page.frames();
      const gui = {
        isDetached: () => false,
        url: () => at.frameUrl ?? "https://fiori.test/sap/bc/gui/sap/its/webgui?sap-client=100",
        frameElement: async () => ({ evaluate: async () => true }),
        // A Web GUI page by what it holds (its [lsdata] elements), and the facts its reader gives.
        evaluate: async (fn: (...a: unknown[]) => unknown) => (fn.name === "extractFacts" ? { webgui: true, transaction: frame } : String(fn).includes("lsdata") ? "webgui" : undefined),
        waitForLoadState: async () => {},
      };
      page.frames = () => [...top, gui];
    }
    const d = new FioriDriver(tab, { ...INFO }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
    await d.refresh();
    return { ...o, driver: d };
  }
  test("the session names the transaction inside: from the address while the frame loads, then from the frame", async () => {
    expect((await startGuiTab()).driver.info).toMatchObject({ transaction: "Shell-startGUI", gui: "SE38" });
    expect((await startGuiTab("SE38")).driver.info.gui).toBe("SE38");
    // /n inside Web GUI: the frame is on its start screen while the address still says SE38.
    expect((await startGuiTab("SESSION_MANAGER")).driver.info.gui).toBe("SESSION_MANAGER");
  });
  test("review round 3, FR7: a Web GUI frame under an ICF alias and another intent is known by what it holds", async () => {
    const at = { address: "https://fiori.test/sap/bc/ui2/flp?sap-client=100#ZReport-run", frameUrl: "https://fiori.test/sap/zgui?sap-client=100", intent: "ZReport-run" };
    const o = await startGuiTab("SE38", at);
    expect(o.driver.info).toMatchObject({ transaction: "ZReport-run", gui: "SE38" });
    const { server } = createServer({ policy: policyFromEnv({ SAP_BLOCK_TCODES: "SE38" }), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_act", arguments: { do: "set", id: "order", value: "4711" } })) as { isError?: boolean; content: { text?: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content.map((c) => c.text ?? "").join("\n")).toContain("transaction SE38 (run by the Web GUI app in this launchpad tab) is blocked");
    expect(o.sent()).toEqual([]);
  });
  test("review round 3, FR7: an address with two sap-ui2-tcode values that differ is refused while the frame loads", async () => {
    const address = "https://fiori.test/sap/bc/ui2/flp?sap-client=100#Shell-startGUI?sap-ui2-tcode=VA03&sap-ui2-tcode=SE38";
    const o = await startGuiTab(undefined, { address });
    await expect(o.driver.assess({ do: "set", id: "order", value: "4711" })).rejects.toThrow("starts more than one transaction (VA03, SE38)");
    // Once the frame says which one runs, its own is checked (and the same value twice is one).
    await expect((await startGuiTab("VA03", { address })).driver.assess({ do: "set", id: "order", value: "4711" })).resolves.toBeDefined();
    const same = "https://fiori.test/sap/bc/ui2/flp?sap-client=100#Shell-startGUI?sap-ui2-tcode=VA03&sap-ui2-tcode=va03";
    await expect((await startGuiTab(undefined, { address: same })).driver.assess({ do: "set", id: "order", value: "4711" })).resolves.toBeDefined();
  });
  test("review round 3, verifier: escaped parameter names count; a read is not refused", async () => {
    const address = "https://fiori.test/sap/bc/ui2/flp?sap-client=100#Shell-startGUI?sap%2Dui2%2Dtcode=VA03&sap%2Dui2%2Dtcode=SE38";
    await expect((await startGuiTab(undefined, { address })).driver.assess({ do: "set", id: "order", value: "4711" })).rejects.toThrow("starts more than one transaction (VA03, SE38)");
    await expect((await startGuiTab(undefined, { address })).driver.assess({ do: "scroll" })).resolves.toMatchObject({ risk: "read" });
  });
  test("SAP_BLOCK_TCODES=SE38 refuses sap_act in that tab, and nothing is sent", async () => {
    for (const frame of [undefined, "SE38"]) {
      const o = await startGuiTab(frame);
      const { server } = createServer({ policy: policyFromEnv({ SAP_BLOCK_TCODES: "SE38" }), surfaces: [surfaceOf("fiori", o)] });
      const client = new Client({ name: "t", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const r = (await client.callTool({ name: "sap_act", arguments: { do: "set", id: "order", value: "4711" } })) as { isError?: boolean; content: { text?: string }[] };
      expect(r.isError).toBe(true);
      expect(r.content.map((c) => c.text ?? "").join("\n")).toContain("transaction SE38 (run by the Web GUI app in this launchpad tab) is blocked (SAP_BLOCK_TCODES)");
      expect(o.sent()).toEqual([]);
    }
  });
});

describe("fiori: what SAP GUI actions mean in a Fiori tab", () => {
  test("okcode values that are an app's intent, or the home page", () => {
    expect(fioriIntentOfOkcode("/nPurchaseOrder-manage")).toBe("#PurchaseOrder-manage");
    expect(fioriIntentOfOkcode(" /N#Material-transferStock ")).toBe("#Material-transferStock");
    expect(fioriIntentOfOkcode("#X-y")).toBe("#X-y");
    expect(fioriIntentOfOkcode("/n")).toBe(HOME_INTENT);
    for (const v of ["/nVA01", "VA01", "PurchaseOrder-manage", "/oX-y", "/nhttps://evil.example/x-y", "=SAVE", 3]) expect([v, fioriIntentOfOkcode(v)]).toEqual([v, undefined]);
  });
  test("grid how: select is select, double (and open, press) is a press; others none", () => {
    expect(fioriGridOp({ do: "grid", id: "t", row: 1 })).toBe("select");
    expect(fioriGridOp({ do: "grid", id: "t", row: 1, how: "double" })).toBe("press");
    expect(fioriGridOp({ do: "grid", id: "t", row: 1, how: "cell" })).toBeUndefined();
    expect(fioriGridOp({ do: "grid", id: "t", how: "select" })).toBeUndefined();
  });
  test("ui5RowOf finds the row of a list, of a grid table on screen, through a smart table", () => {
    const ctl = (id: string, more: Record<string, unknown> = {}) => ({ getId: () => id, ...more });
    const rows = [0, 1, 2].map((i) => ctl(`app--grid-rows-row${i}`, { getBindingContext: () => ({}) }));
    const items = [0, 1].map((i) => ctl(`app--list-item${i}`));
    const inner = ctl("app--smart-ui5table", { getItems: () => items });
    const all = [ctl("app--list", { getItems: () => items }), ctl("app--grid", { getRows: () => rows, getFirstVisibleRow: () => 10 }), ctl("app--smart", { getTable: () => inner }), ctl("app--text")];
    const g = globalThis as unknown as { window?: unknown };
    const had = g.window;
    g.window = { sap: { ui: { getCore: () => ({ mElements: Object.fromEntries(all.map((c) => [c.getId(), c])) }) } } };
    try {
      expect(ui5RowOf({ handle: "list", row: 1 })).toEqual({ id: "app--list-item1", table: "app--list" });
      expect(ui5RowOf({ handle: "#grid", row: 11 })).toEqual({ id: "app--grid-rows-row1", table: "app--grid" });
      expect(ui5RowOf({ handle: "grid", row: 3 })).toEqual({ why: 'row 3 of grid is not on screen (rows 10 to 12 are): scroll to it first ({"do":"scroll","id":"grid","to":3})' });
      expect(ui5RowOf({ handle: "smart", row: 0 })).toEqual({ id: "app--list-item0", table: "app--smart" });
      expect(ui5RowOf({ handle: "list", row: 5 })).toEqual({ why: "list has 2 rows loaded; row 5 is not among them" });
      expect(ui5RowOf({ handle: "text", row: 0 })).toEqual({ why: "text is not a table or a list" });
      expect(ui5RowOf({ handle: "nope", row: 0 })).toBeNull();
    } finally {
      g.window = had;
    }
  });
});

describe("fiori driver: a Web GUI frame the launchpad keeps hidden", () => {
  const frame = (answer: boolean | "throws") => ({ frameElement: async () => ({ evaluate: async () => (answer === "throws" ? Promise.reject(new Error("detached")) : answer) }) }) as never;
  test("is not a screen: keys and looks do not go there", async () => {
    const { frameShown } = await import("../../../src/surfaces/fiori/frames.js");
    expect(await frameShown(frame(false))).toBe(false);
    expect(await frameShown(frame(true))).toBe(true);
    // a frame that cannot say is treated as before
    expect(await frameShown(frame("throws"))).toBe(true);
  });
});

describe("fiori driver: screenshot", () => {
  test("a tab in the background is brought to the front, then tried once more", async () => {
    const fake = fresh({ background: true });
    expect((await driver(fake).screenshot()).toString()).toBe("PNG");
    expect(fake.front).toBe(1);
  });
  test("a tab in front is not touched", async () => {
    const fake = fresh();
    expect((await driver(fake).screenshot()).toString()).toBe("PNG");
    expect(fake.front).toBe(0);
  });
});

describe("ui5Logon", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { document: g.document, window: g.window, sap: g.sap };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  });
  const el = (shown = true) => ({ getBoundingClientRect: () => (shown ? { width: 200, height: 30 } : { width: 0, height: 0 }) });
  /** A page with `passwords` password inputs; `known` says whether SAP's logon ids are on it. */
  function page(passwords: unknown[], known: boolean, sap?: unknown): boolean {
    g.document = {
      querySelectorAll: (sel: string) => (sel === "input[type='password']" ? passwords : []),
      querySelector: (sel: string) => (known && sel.includes("#LOGIN_FORM") ? {} : null),
    };
    g.window = g;
    if (sap === undefined) delete g.sap;
    else g.sap = sap;
    return ui5Logon();
  }
  const ui5 = (components: number, launchpad = false) => ({
    ui: {
      getCore: () => ({}),
      require: (n: string) => (n === "sap/ui/core/Component" ? { registry: { all: () => Object.fromEntries(Array.from({ length: components }, (_, i) => [`c${i}`, {}])) } } : n === "sap/ushell/Container" && launchpad ? {} : undefined),
    },
  });

  test("SAP's logon pages: a password input and the logon form", () => {
    expect(page([el()], true)).toBe(true);
    expect(page([el()], true, ui5(1, true))).toBe(true);
  });
  test("a password input on a page that runs no app is a logon page", () => {
    expect(page([el()], false)).toBe(true);
    expect(page([el()], false, ui5(0))).toBe(true);
  });
  test("a password field inside a running app or launchpad is not", () => {
    expect(page([el()], false, ui5(1))).toBe(false);
    expect(page([el()], false, ui5(0, true))).toBe(false);
  });
  test("no visible password input: not a logon page", () => {
    expect(page([], true)).toBe(false);
    expect(page([el(false)], true)).toBe(false);
  });
});

describe("fiori driver: Enter with the app in an iframe of the launchpad (review round 3, FR1)", () => {
  type C = InstanceType<typeof FakeControl>;
  /** The app's controls: a dialog whose default button is Delete, and a field in it. */
  function appControls() {
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "app--confirm", isA: ["sap.m.Dialog"], props: { title: "Item" }, methods: { isOpen: () => true, getButtons: () => [del, cancel] } as never });
    const field = new FakeControl({ type: "sap.m.Input", id: "app--note", isA: ["sap.m.InputBase", "sap.m.Input"], props: { value: "", editable: true }, parent: dlg });
    const del = new FakeControl({ type: "sap.m.Button", id: "app--del", isA: ["sap.m.Button"], props: { text: "Delete", type: "Emphasized", enabled: true }, parent: dlg, handlers: { press: ["onDelete"] } });
    const cancel = new FakeControl({ type: "sap.m.Button", id: "app--cancel", isA: ["sap.m.Button"], props: { text: "Cancel", type: "Default", enabled: true }, parent: dlg });
    for (const k of [field, del, cancel]) (k.dom as FakeEl).parentElement = dlg.dom;
    return { all: [dlg, field, del, cancel] as C[], field };
  }
  function frame(controls: C[], active: () => unknown, url: string) {
    return {
      isDetached: () => false,
      url: () => url,
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        if (fn.name === "ui5Idle") return "idle";
        if (fn.name === "ui5Logon") return false;
        if (fn.name === "ui5Info") return { ui5: true, launchpad: true, title: "Sales Orders", intent: "SalesOrder-manage", system: "S4D", client: "100", user: "T", sources: {} };
        installPage(controls);
        (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement = active();
        try {
          return fn(arg);
        } finally {
          removePage();
        }
      },
      waitForLoadState: async () => {},
    };
  }
  function tab(frames: ReturnType<typeof frame>[]): ChromeTab {
    const page = {
      frames: () => frames,
      mainFrame: () => frames[0],
      url: () => "https://fiori.test/sap/bc/ui2/flp?sap-client=100#SalesOrder-manage",
      title: async () => "Sales Orders",
      keyboard: { press: async () => {} },
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
    };
    return { id: "T1", title: "Sales Orders", url: page.url(), page } as unknown as ChromeTab;
  }
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const SET = normalizeAction({ do: "set", id: "note", value: "x", enter: true });
  const ENTER = normalizeAction({ do: "key", key: "Enter" });
  test("set with enter and key Enter in the app's dialog would press its Delete: refused with writes off", async () => {
    const app = appControls();
    const shell = new FakeControl({ type: "sap.ushell.ui.launchpad.ApplicationContainer", id: "application-SalesOrder-manage" });
    const iframe = new FakeEl("app-frame", "iframe");
    iframe.parentElement = shell.dom;
    const top = frame([shell], () => iframe, "https://fiori.test/sap/bc/ui2/flp?sap-client=100#SalesOrder-manage");
    const inner = frame(app.all, () => app.field.dom, "https://fiori.test/app/index.html");
    const d = new FioriDriver(tab([top, inner]), INFO, 1, { recordReplay: false, idleTimeoutMs: 500 });
    for (const action of [SET, ENTER]) {
      const a = await d.assess(action);
      expect([action.do, a.risk, decide(off, action, a).run]).toEqual([action.do, "commit", false]);
    }
  });
  test("review round 3, verifier: the app's frame does not answer: Enter is not known to land somewhere safe", async () => {
    const app = appControls();
    const shell = new FakeControl({ type: "sap.ushell.ui.launchpad.ApplicationContainer", id: "application-SalesOrder-manage" });
    const iframe = new FakeEl("app-frame", "iframe");
    iframe.parentElement = shell.dom;
    const top = frame([shell], () => iframe, "https://fiori.test/sap/bc/ui2/flp?sap-client=100#SalesOrder-manage");
    const inner = frame(app.all, () => app.field.dom, "https://fiori.test/app/index.html");
    const ask = inner.evaluate;
    inner.evaluate = async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
      if (fn.name === "ui5Control" && (arg as { handle?: string })?.handle === "") throw new Error("Execution context was destroyed");
      return ask(fn, arg);
    };
    const d = new FioriDriver(tab([top, inner]), INFO, 1, { recordReplay: false, idleTimeoutMs: 500 });
    const a = await d.assess(ENTER);
    expect([a.risk, a.reason]).toEqual(["commit", expect.stringContaining("did not answer")]);
    expect(decide(off, ENTER, a).run).toBe(false);
  });
});

describe("fiori driver: a Web Dynpro app in the launchpad", () => {
  test("focusIn: the frame whose iframe has the focus; one that cannot say counts as focused", async () => {
    const frame = (active: boolean | "throws") => ({
      frameElement: async () => ({
        evaluate: async () => {
          if (active === "throws") throw new Error("detached");
          return active;
        },
      }),
    });
    expect(await focusIn([])).toBe(false);
    expect(await focusIn([frame(false) as never])).toBe(false);
    expect(await focusIn([frame(false) as never, frame(true) as never])).toBe(true);
    expect(await focusIn([frame("throws") as never])).toBe(true);
  });
  // Web Dynpro draws with Lightspeed too: its frame has [lsdata], as a Web GUI frame has.
  const tab = (focusInWda: boolean) => {
    const frame = (url: string, kind: string, focused: boolean) => ({
      isDetached: () => false,
      url: () => url,
      evaluate: async (fn: (...a: unknown[]) => unknown) => {
        if (fn === (ui5Logon as unknown)) return false;
        if (fn === (ui5Control as unknown)) return kind === "ui5" ? { status: "FACTS", note: "", language: "en-US" } : { status: "NOUI5", note: "" };
        return kind;
      },
      frameElement: async () => ({ evaluate: async (f: (n: unknown) => unknown) => (String(f).includes("activeElement") ? focused : true) }),
      waitForLoadState: async () => {},
    });
    const frames = [frame("https://host/sap/bc/ui2/flp", "ui5", false), frame("https://host/sap/bc/webdynpro/sap/Z_INBOX?sap-client=001", "webgui", focusInWda)];
    const page = { frames: () => frames, mainFrame: () => frames[0], url: () => "https://host/sap/bc/ui2/flp#Inbox-show", waitForTimeout: async () => {}, waitForLoadState: async () => {} };
    return { id: "T1", title: "Inbox", url: page.url(), page } as never;
  };
  const drive = (focused: boolean) => new FioriDriver(tab(focused), { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  test("its frame is not taken for SAP GUI for HTML: with the focus in it, every key but Tab and Shift+Tab is judged commit", async () => {
    // The Web Dynpro driver judges it; its screen is not read here (the fake frame answers as Web GUI), so blind.
    const enter = await drive(true).assess(normalizeAction({ do: "key", key: "Enter" }));
    expect(enter.risk).toBe("commit");
    expect(enter.reason).toBe("key Enter: the focus is on no control this server reads, so what it does is unknown");
    for (const key of ["Escape", "ArrowDown", "Space"]) expect([key, (await drive(true).assess(normalizeAction({ do: "key", key }))).risk]).toEqual([key, "commit"]);
    expect((await drive(true).assess(normalizeAction({ do: "key", key: "Tab" }))).risk).toBe("read");
    expect((await drive(false).assess(normalizeAction({ do: "key", key: "Enter" }))).risk).toBe("navigate");
  });
  // A frame at any address: its kind comes from the driver's own probe, run against a fake document.
  type Dom = { lsdata?: boolean; okcode?: boolean; sysinfo?: boolean };
  const frameAt = (url: string, how: Dom | "silent", focused: boolean, shown = true) => ({
    isDetached: () => false,
    url: () => url,
    // Of another page than the one around it, with its address: within reach, however long it takes (outOfReach).
    parentFrame: () => ({ url: () => "https://flp.host/" }),
    evaluate: async (fn: (...a: unknown[]) => unknown) => {
      if (fn === (ui5Logon as unknown)) return false;
      if (fn === (ui5Control as unknown)) return { status: "NOUI5", note: "" };
      if (how === "silent") return new Promise(() => {});
      const g = globalThis as Record<string, unknown>;
      const saved = { window: g.window, document: g.document };
      g.window = {};
      g.document = {
        querySelector: (q: string) => (q === "[lsdata]" ? how.lsdata : q.includes("sysInfoAreaMenuItemSAPITS_") ? how.sysinfo : false) || null,
        getElementById: (id: string) => (id === "ToolbarOkCode" && how.okcode) || null,
      };
      try {
        return fn();
      } finally {
        Object.assign(g, saved);
      }
    },
    frameElement: async () => ({ evaluate: async (f: (n: unknown) => unknown) => (String(f).includes("activeElement") ? focused : shown) }),
    waitForLoadState: async () => {},
  });
  const ui5Top = {
    isDetached: () => false,
    url: () => "https://host/sap/bc/ui2/flp",
    evaluate: async (fn: (...a: unknown[]) => unknown) =>
      fn === (ui5Logon as unknown) ? false : fn === (ui5Control as unknown) ? { status: "FACTS", note: "", language: "en-US" } : "ui5",
    frameElement: async () => ({ evaluate: async () => false }),
    waitForLoadState: async () => {},
  };
  const driveWith = (other: ReturnType<typeof frameAt>) => {
    const frames = [ui5Top, other];
    const page = { frames: () => frames, mainFrame: () => frames[0], url: () => "https://host/sap/bc/ui2/flp#Inbox-show", waitForTimeout: async () => {}, waitForLoadState: async () => {} };
    return new FioriDriver({ id: "T1", title: "Inbox", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  };
  test("a Web Dynpro frame at another address ([lsdata] without Web GUI's markers) is not taken for Web GUI either", async () => {
    for (const url of ["https://host/sap/bc/ui2/nwbc/~canvas;window=app/wda/Z_INBOX/?sap-client=001", "https://host/zinbox?sap-client=001"]) {
      const a = await driveWith(frameAt(url, { lsdata: true }, true)).assess(normalizeAction({ do: "key", key: "Enter" }));
      expect([url, a.risk]).toEqual([url, "commit"]);
      expect(a.reason).toContain("a frame this server does not read");
    }
  });
  test("a shown frame that is neither UI5 nor Lightspeed, with the focus in it: Enter is commit; a hidden Web Dynpro frame is not looked at", async () => {
    expect((await driveWith(frameAt("https://host/some/url/app", {}, true)).assess(normalizeAction({ do: "key", key: "Enter" }))).risk).toBe("commit");
    expect((await driveWith(frameAt("https://host/sap/bc/webdynpro/sap/Z_INBOX", { lsdata: true }, true, false)).assess(normalizeAction({ do: "key", key: "Enter" }))).risk).toBe("navigate");
  });
  test("a shown frame that does not answer, with the focus in it: Escape and ArrowDown are commit, not only Enter", async () => {
    // The driver gives a frame 5 s to say what it is: on the fake clock that takes no real time.
    await onFakeClock(async () => {
      for (const key of ["Escape", "ArrowDown"]) {
        const a = await driveWith(frameAt("https://host/zinbox", "silent", true)).assess(normalizeAction({ do: "key", key }));
        expect([key, a.risk]).toEqual([key, "commit"]);
      }
    });
  });
  test("SAP-234: a read of the frames while a key is judged (a person recording's watch reads the page meanwhile) does not change what the judgement counted", async () => {
    await onFakeClock(async () => {
      // The other frame does not answer the judgement's probe, then answers a read that runs meanwhile.
      let probes = 0;
      let concurrent = 0;
      const other = { ...frameAt("https://host/zinbox", {}, false), evaluate: async () => (probes++, concurrent ? "" : new Promise(() => {})) };
      let d: FioriDriver | undefined;
      const top = {
        ...ui5Top,
        evaluate: async (fn: (...a: unknown[]) => unknown) => {
          if (fn === (ui5Control as unknown) && !concurrent++) await (d as unknown as { frames(): Promise<unknown> }).frames();
          return ui5Top.evaluate(fn);
        },
      };
      const frames = [top, other];
      const page = { frames: () => frames, mainFrame: () => frames[0], url: () => "https://host/sap/bc/ui2/flp#Inbox-show", waitForTimeout: async () => {}, waitForLoadState: async () => {} };
      d = new FioriDriver({ id: "T1", title: "Inbox", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
      const a = await d.assess(normalizeAction({ do: "key", key: "Enter" }));
      expect([concurrent > 0, probes > 1, a.risk]).toEqual([true, true, "commit"]);
      expect(a.reason).toContain("did not answer");
      expect(decide(policyFromEnv({ SAP_WRITE: "off" }), normalizeAction({ do: "key", key: "Enter" }), a).run).toBe(false);
    });
  });
  test("Back with the focus in the frame is the launchpad's, not a key into it: it is not refused", async () => {
    const a = await driveWith(frameAt("https://host/sap/bc/webdynpro/sap/Z_INBOX", { lsdata: true }, true)).assess(normalizeAction({ do: "key", key: 3 }));
    expect(a.risk).not.toBe("commit");
  });
});
