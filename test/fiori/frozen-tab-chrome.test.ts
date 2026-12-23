/**
 * A Fiori tab whose page stops answering after a press, a draft change or a Save (SAP-235, the Fiori side of #316). The
 * page sends the step's request and holds its script until SAP answers: the renderer takes no read and no input
 * meanwhile, as the launchpad's tab did live (bench M5, 2026-12-22). Here the request is synchronous and the test
 * answers it late, or never. Every read and input of the Fiori driver has a time limit: the call answers, says what
 * was sent and that a step that may have saved is not to be sent again, and sends nothing more to the tab.
 *
 * A synthetic UI5 app (a minimal stand-in of its controls), on its own (stand-alone) and in a launchpad's frame:
 * - Save sends its step from a timer, as UI5 does after a press: the click comes back, then the page holds;
 * - Release holds the page in the click's own handler: the click does not come back (Playwright's 8 s);
 * - the note field is a draft's: Tab ends it, and its change holds the page (a draft's PATCH), so the Tab does not come back.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori/frozen-tab-chrome.test.ts
 */
import { describe, expect } from "bun:test";
import { test as bunTest } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Frame, Page } from "playwright-core";
import type { ChromeTab } from "../../src/browser/chrome.js";
import { normalizeAction } from "../../src/core/action.js";
import type { Driver, SessionInfo, Surface } from "../../src/core/types.js";
import { FioriDriver } from "../../src/fiori/driver.js";
import { connect } from "../../src/sdk/index.js";
import { ledgerWithTestSurfaces } from "../../src/sdk/session.js";
import { frozenAt } from "../../src/webgui/session.js";
import { concurrentTests } from "../helpers/concurrent.js";
import { openTestPage } from "../helpers/shared-chrome.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const exe = process.env.SAP_TEST_CHROME;

const APP_PATH = "/sap/bc/ui5_ui5/sap/zorder/index.html";
/** The app's page: a draft (IsActiveEntity=false), so that a change of its note field changes the draft on the server. */
const APP_HASH = "#/Order(ID='4711',IsActiveEntity=false)";

/**
 * The app. Each step's request is a synchronous POST of the OData batch, as a draft's PATCH or a Save sends it: the
 * page takes nothing until it is answered. `window.sent` counts the steps the page took.
 */
const APP = `<!doctype html><html lang="en"><head><title>Order 4711</title></head><body>
<button id="save" style="width:80px;height:30px">Save</button>
<button id="release" style="width:80px;height:30px">Release</button>
<div style="position:relative;width:80px;height:30px"><button id="post" style="width:80px;height:30px">Post</button><div style="position:absolute;inset:0;z-index:5"></div></div>
<div id="note"><input id="note-inner" value=""></div>
<div id="status" data-sap-ui="status">Order 4711</div>
<script>
  const ctl = (id, type, p) => ({ getId: () => id, isA: (t) => t === type, getDomRef: () => document.getElementById(id), getFocusDomRef: () => document.getElementById(id === "note" ? "note-inner" : id),
    getVisible: () => true, getEnabled: () => true, getEditable: () => true, getParent: () => null, getTooltip_AsString: () => "", getText: () => p.text, getValue: () => document.getElementById("note-inner").value,
    getMetadata: () => ({ getName: () => type, getAllProperties: () => Object.fromEntries(Object.keys(p).map((k) => [k, {}])), getAllAggregations: () => ({}) }), getProperty: (k) => (k === "text" && id === "status" ? document.getElementById("status").textContent : p[k]) });
  const all = { save: ctl("save", "sap.m.Button", { text: "Save" }), release: ctl("release", "sap.m.Button", { text: "Release" }), post: ctl("post", "sap.m.Button", { text: "Post" }), note: ctl("note", "sap.m.Input", { value: "", editable: true, enabled: true }), status: ctl("status", "sap.m.Text", { text: "" }) };
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id] }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" } };
  window.sent = 0;
  function send(what) {
    window.sent++;
    const x = new XMLHttpRequest();
    x.open("POST", "/sap/opu/odata/sap/ZORDER_SRV/$batch", false);
    try { x.send(what); } catch (e) {}
    document.getElementById("status").textContent = "Order 4711: " + what + " done";
  }
  document.getElementById("save").addEventListener("click", () => setTimeout(() => send("save"), 0));
  document.getElementById("release").addEventListener("mousedown", () => send("release"));
  document.getElementById("note-inner").addEventListener("change", () => send("note"));
  // The app's own reads: a batch every 300 ms, as a list that refreshes its count does (OData's reads are POSTs too).
  window.poll = () => setInterval(() => fetch("/sap/opu/odata/sap/ZORDER_SRV/$batch", { method: "POST", body: "read" }), 300);
</script></body></html>`;

/** The launchpad around the app: UI5 and its shell in the top frame, the app in a frame of the same site. */
const SHELL = `<!doctype html><html><head><title>Home</title></head><body><div id="shell">Launchpad</div>
<iframe src="${APP_PATH}?sap-client=100${APP_HASH}" style="width:1000px;height:700px"></iframe>
<script>
  const Element = { registry: { all: () => ({}) }, getElementById: () => undefined };
  window.sap = { ui: { getCore: () => ({ byId: () => undefined }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" }, ushell: { Container: { getDirtyFlag: () => false } } };
</script></body></html>`;

type Where = "stand-alone" | "launchpad";

/** One tab of its own: the app stand-alone or in the launchpad, its step requests answered after `answerMs`, or never. */
interface Tab {
  context: BrowserContext;
  page: Page;
  /** The app's frame. */
  app: Frame;
  driver: FioriDriver;
  /** The step requests that reached the server. */
  posts: () => number;
  /** Answers the requests held now. */
  answer: () => void;
}

async function openTab(where: Where, answerMs: number | "never", tabs: Tab[]): Promise<Tab> {
  const { context, page } = await openTestPage();
  let posts = 0;
  const held: (() => void)[] = [];
  await page.route("**/*", async (r) => {
    if (r.request().method() === "POST") {
      posts++;
      await new Promise<void>((go) => {
        held.push(go);
        if (answerMs !== "never") setTimeout(go, answerMs);
      });
      return r.fulfill({ contentType: "application/json", body: "{}" }).catch(() => {});
    }
    const app = new URL(r.request().url()).pathname === APP_PATH;
    return r.fulfill({ contentType: "text/html", body: app || where === "stand-alone" ? APP : SHELL });
  });
  await page.goto(where === "launchpad" ? "https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage" : `https://flp.test${APP_PATH}?sap-client=100${APP_HASH}`);
  if (where === "launchpad") await page.waitForFunction(() => !!document.querySelector("iframe")?.contentDocument?.getElementById("save"), undefined, { timeout: 10_000 });
  const app = where === "launchpad" ? (page.frames().find((f) => f.url().includes(APP_PATH)) as Frame) : page.mainFrame();
  await app.waitForSelector("#save");
  const driver = new FioriDriver({ id: "T1", title: "Order", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", system: "S4D", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  // Reads and inputs are given the action's own wait (2 s here, or its "timeout"): the tests take seconds, not 30 s each.
  (driver as unknown as { minAnswerMs: number }).minAnswerMs = 0;
  const answer = () => {
    for (const go of held.splice(0)) go();
  };
  const tab = { context, page, app, driver, posts: () => posts, answer };
  tabs.push(tab);
  return tab;
}

/** How a promise ended, and when: a call that hangs ends as "hung" after `ms`, so that a test fails and does not hang. */
async function outcome(p: Promise<unknown>, ms: number): Promise<{ ok?: string; error?: string; hung?: true; s: number }> {
  const t0 = Date.now();
  const r = await Promise.race([
    p.then(
      (v) => ({ ok: String(v) }),
      (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }),
    ),
    new Promise<{ hung: true }>((done) => setTimeout(() => done({ hung: true }), ms)),
  ]);
  return { ...r, s: (Date.now() - t0) / 1000 };
}

const act = (tab: Tab, raw: Record<string, unknown>) => outcome(tab.driver.act(normalizeAction(raw)), 40_000);
/** The steps the app took (its own count): a step sent twice would be taken twice. */
const taken = (tab: Tab) => tab.app.evaluate(() => (window as unknown as { sent: number }).sent);

const SAVE = { do: "press", id: "save" };
const RELEASE = { do: "press", id: "release" };
const NOTE = { do: "set", id: "note", value: "deliver on Monday" };

describe.skipIf(!exe)("a Fiori tab that stops answering after a press, a draft change or a Save (SAP-235)", () => {
  const { test, current } = concurrentTests(
    () => ({ tabs: [] as Tab[] }),
    async (s) => {
      for (const t of s.tabs) {
        t.answer();
        await t.context.close().catch(() => {});
      }
    },
  );
  const open = (where: Where, answerMs: number | "never") => openTab(where, answerMs, current().tabs);

  for (const where of ["stand-alone", "launchpad"] as const) {
    test(`${where}: a Save whose request holds the page answers, says its request went to SAP and may have saved, and is sent once`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, SAVE);
      expect(r.hung).toBeUndefined();
      expect(r.error).toStartWith("press save was sent, and its request went to SAP; then the tab stopped answering");
      expect(r.error).toContain("it may have saved: do not send it again");
      expect(r.error).toContain("sap_look");
      expect(r.s).toBeLessThan(20);
      expect(tab.posts()).toBe(1);
    });

    test(`${where}: a press held in its own handler (the click does not come back): answered, sent once, not clicked again when the tab answers`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, RELEASE);
      expect(r.hung).toBeUndefined();
      expect(r.error).toStartWith("press release was sent, and its request went to SAP; then the tab stopped answering");
      expect(r.error).toContain("do not send it again");
      expect(r.error).not.toContain("Could not");
      expect(r.s).toBeLessThan(25);
      // The tab answers again: the press was taken once, and nothing presses it a second time.
      tab.answer();
      await new Promise((x) => setTimeout(x, 1500));
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });

    test(`${where}: a draft change whose request holds the page (its Tab does not come back): answered, sent once`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, NOTE);
      expect(r.hung).toBeUndefined();
      expect(r.error).toStartWith("set note was sent, and its request went to SAP; then the tab stopped answering");
      expect(r.error).toContain("changes a draft, it may have saved: do not send it again");
      expect(r.s).toBeLessThan(20);
      tab.answer();
      await new Promise((x) => setTimeout(x, 1000));
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });

    test(`${where}: the next calls on the frozen tab answer at once and send nothing: a look, a judgement, an action`, async () => {
      const tab = await open(where, "never");
      await act(tab, SAVE);
      const look = await outcome(tab.driver.look({ compact: true }), 30_000);
      expect(look.error).toStartWith("The tab does not answer");
      expect(look.s).toBeLessThan(8);
      const judged = await outcome(tab.driver.assess(normalizeAction(SAVE), { writes: "on" }), 30_000);
      expect(judged.error).toStartWith("The tab does not answer");
      expect(judged.s).toBeLessThan(8);
      const again = await act(tab, SAVE);
      expect(again.error).toStartWith("The tab does not answer");
      expect(again.error).toContain("so press save was not sent");
      expect(again.s).toBeLessThan(8);
      // A new driver on the same tab (a new call of the server) knows it too.
      const next = new FioriDriver({ id: "T1", title: "Order", url: tab.page.url(), page: tab.page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
      const other = await outcome(next.act(normalizeAction(NOTE)), 30_000);
      expect(other.error).toContain("so set note was not sent");
      expect(other.s).toBeLessThan(8);
      tab.answer();
      await new Promise((x) => setTimeout(x, 1000));
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });

    test(`${where}: guard, both ways: the Save is judged a write on the tab that answers; on the frozen tab nothing is judged`, async () => {
      const tab = await open(where, "never");
      expect((await tab.driver.assess(normalizeAction(SAVE), { writes: "off" })).risk).toBe("commit");
      expect((await tab.driver.assess(normalizeAction(NOTE), { writes: "on" })).changesDraft).toBe(true);
      await act(tab, SAVE);
      const judged = await outcome(tab.driver.assess(normalizeAction(SAVE), { writes: "off" }), 30_000);
      expect(judged.ok).toBeUndefined();
      expect(judged.error).toStartWith("The tab does not answer");
      expect(tab.posts()).toBe(1);
    });

    test(`${where}: a tab that answers late, within the wait: the press, the draft change and the Save get their answers, each sent once`, async () => {
      // Within the inputs' own limits too (the Tab's is 1.5 s): past them, see the next test.
      const tab = await open(where, 1200);
      for (const [raw, said] of [
        [RELEASE, "press Button #release"],
        [NOTE, "set Input #note"],
        [SAVE, "press Button #save"],
      ] as const) {
        const r = await act(tab, { ...raw, timeout: 20 });
        expect(r.error).toBeUndefined();
        expect(r.ok).toStartWith(said);
      }
      expect(tab.posts()).toBe(3);
      expect(await taken(tab)).toBe(3);
      const look = await outcome(tab.driver.look({ compact: true }), 30_000);
      expect(look.ok).toContain("save done");
    });

    test(`${where}: SAP gets the step after the input's own time limit, within the action's: "was sent", never "Could not"; sent once`, async () => {
      // The click's own limit is 8 s, the Tab's 1.5 s: the press is held 10 s, the draft change 3 s.
      for (const [ms, raw, words] of [
        [10_000, RELEASE, "press release was sent, and its request went to SAP, though the page took it late"],
        [3000, NOTE, "set note was sent, and its request went to SAP, though the page took it late"],
      ] as const) {
        const tab = await open(where, ms);
        const r = await act(tab, { ...raw, timeout: 20 });
        expect(r.hung).toBeUndefined();
        expect(r.error ?? r.ok).not.toContain("Could not");
        expect(r.error).toStartWith(words);
        expect(r.error).toContain("do not send it again");
        expect(tab.posts()).toBe(1);
        expect(await taken(tab)).toBe(1);
        expect(frozenAt(tab.page)).toBeUndefined();
      }
    });

    test(`${where}: a tab that answers after the call gave up: the next look reads it again, and nothing was sent twice`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, SAVE);
      expect(r.error).toContain("do not send it again");
      tab.answer();
      await new Promise((x) => setTimeout(x, 500));
      const look = await outcome(tab.driver.look({ compact: false }), 30_000);
      expect(look.error).toBeUndefined();
      expect(look.ok).toContain("save done");
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });
  }

  test("a click that never reached the page (a cover over the button) while the app sends its own batches: still \"Could not\", nothing said sent", async () => {
    const tab = await open("stand-alone", 50);
    await tab.app.evaluate(() => (window as unknown as { poll: () => void }).poll());
    const r = await act(tab, { do: "press", id: "post", timeout: 20 });
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith('Could not press "post"');
    expect(r.error).not.toContain("was sent");
    expect(tab.posts()).toBeGreaterThan(3);
    expect(await taken(tab)).toBe(0);
  });

  test("launchpad: a tab that froze outside the server's own calls is found by the next look, and said within the wait", async () => {
    const tab = await open("launchpad", "never");
    // Under load the Save's timer can hold the page before the click itself has come back.
    await tab.app.locator("#save").click({ timeout: 2000 }).catch(() => {});
    await new Promise((x) => setTimeout(x, 300));
    const look = await outcome(tab.driver.look({ compact: true }), 40_000);
    expect(look.hung).toBeUndefined();
    expect(look.error).toStartWith("The tab does not answer");
    const again = await outcome(tab.driver.look({ compact: true }), 30_000);
    expect(again.error).toStartWith("The tab does not answer");
    expect(again.s).toBeLessThan(8);
    expect(tab.posts()).toBe(1);
  });
});

describe.skipIf(!exe)("a script's Save and draft change on a Fiori tab that stops answering (SAP-235)", () => {
  /** The synthetic tab as a surface of its own: the SDK judges, guards and acts on it as on a Fiori tab. */
  const surfaceOn = (tab: Tab): Surface => {
    const info: SessionInfo = { id: "chrome:frozen", surface: "fiori", system: "S4D", client: "100", where: "synthetic tab", transaction: "Order-manage" };
    const d = tab.driver;
    const driver: Driver = {
      info,
      refresh: async () => info,
      valid: async () => true,
      look: (o) => d.look(o),
      assess: (a, o) => d.assess(a, o),
      act: (a) => d.act(a),
      screenshot: async () => Buffer.from(""),
      close: async () => {},
    };
    return { name: "fiori", discover: async () => [info], open: async () => driver, doctor: async () => [] };
  };

  for (const [what, raw, id] of [
    ["the Save", SAVE, "save"],
    ["the draft change", NOTE, "note"],
  ] as const)
    bunTest(`the runner's mayHaveWritten is set, and the ledger has ${what} as failed, with what was sent`, async () => {
      const tabs: Tab[] = [];
      const tab = await openTab("stand-alone", "never", tabs);
      const ledger = await tmp("sap-235-fiori-ledger-");
      ledgerWithTestSurfaces(true);
      try {
        const sap = await connect({ surfaces: [surfaceOn(tab)], write: "on", env: { SAP_LEDGER_DIR: ledger } });
        const r = await outcome(sap.act(raw), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).toContain("do not send it again");
        expect(sap.mayHaveWritten).toContain(id);
        expect(tab.posts()).toBe(1);
        await sap.close();
        const day = (await readdir(ledger)).find((f) => f.endsWith(".jsonl")) ?? "";
        const lines = (await readFile(join(ledger, day), "utf8"))
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as { outcome: string; risk?: string; draft?: boolean; action: { id?: string }; note?: string });
        const step = lines.filter((l) => l.action.id === id);
        expect(step.map((l) => l.outcome)).toEqual(["failed"]);
        expect(step[0]?.risk === "commit" || step[0]?.draft === true).toBe(true);
        expect(step[0]?.note).toContain("was sent, and its request went to SAP");
      } finally {
        ledgerWithTestSurfaces(false);
        for (const t of tabs) {
          t.answer();
          await t.context.close().catch(() => {});
        }
      }
    }, 60_000);
});
