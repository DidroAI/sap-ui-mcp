/**
 * A tab whose page stops answering after a Save or a Post (SAP-235). Seen live in the launchpad (bench M5, 2026-12-22):
 * the page sent the step's request and then held its script until SAP answered, and SAP never did. Every read of the
 * page then waited for good, and the tool call never answered. Here the page holds its script on a synchronous
 * request that the test answers late, or never: the renderer takes no read and no input meanwhile, as live.
 *
 * Needs a Chrome for most tests: SAP_TEST_CHROME=/path/to/chrome. The pages are made up, in Web GUI's markup.
 */
import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import type { Driver, SessionInfo, Surface } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { targetOf } from "../../../src/surfaces/browser/chrome.js";
import { keepFocused } from "../../../src/surfaces/browser/tab.js";
import { connect } from "../../../src/sdk/index.js";
import { ledgerWithTestSurfaces } from "../../../src/sdk/session.js";
import { webguiView } from "../../../src/surfaces/webgui/index.js";
import { assess } from "../../../src/surfaces/webgui/reader.js";
import { frozenAt, TabFrozen, WebGuiSession } from "../../../src/surfaces/webgui/session.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";
import { tempDirs } from "../../helpers/tmp.js";
import { act } from "../../../src/surfaces/webgui/act.js";

const tmp = tempDirs();

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const URL_ = "http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100";

/**
 * Save sends its step from a timer, as Web GUI's event queue does; Post Goods Receipt (Shift+F8, and its button) too.
 * "Hold" holds the page inside the click's own handler (mousedown): the click itself does not come back (#293's path);
 * so does Enter in the command field, inside its key handler.
 * Each request is synchronous: the page takes nothing until it is answered.
 */
const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Std\\x20Returns\\x20Delivery\\x20Change'}">Std Returns Delivery Change</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div id="SAVE" title="Save (Ctrl+S)" lsdata="{0:'Save',19:'Ctrl+S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<div id="POST" title="Post Goods Receipt (Shift+F8)" lsdata="{0:'Post\\x20Goods\\x20Receipt',19:'Shift+F8',28:${sid("wnd[0]/tbar[1]/btn[20]", "GuiButton")}}">Post Goods Receipt</div>
<div id="HOLD" title="Hold (F5)" lsdata="{0:'Hold',19:'F5',28:${sid("wnd[0]/tbar[1]/btn[5]", "GuiButton")}}">Hold</div>
<label id="L1" lsdata="{1:'F1',3:'Delivery',19:${sid("wnd[0]/usr/lblLIKP-VBELN", "GuiLabel")}}">Delivery</label>
<input id="F1" value="84000001" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtLIKP-VBELN", "GuiCTextField")}}">
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'VL02N'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPMV50A/1000'}"></div>
<div id="wnd[0]/sbar_msg" lsdata="{}"></div>
<table id="CTX" ct="POMN" style="position:absolute;top:400px;left:20px;background:#fff">
  <tr id="u9001" ct="POMNI" lsdata="{1:'Post',18:${sid("wnd[0]/usr/cntlGRID/shellcont/shell/mnu/menuPOST", "GuiMenu")}}"><td>Post</td></tr>
</table>
<script>
  window.oLS = { n: 0, bLocked: function () { return this.n > 0; } };
  function send(what) {
    window.oLS.n++;
    var x = new XMLHttpRequest();
    x.open('POST', '/sap/bc/gui/sap/its/webgui/batch/json', false);
    try { x.send(JSON.stringify([{ post: what + '/ses[0]' }])); } catch (e) {}
    window.oLS.n--;
    document.getElementById('wnd[0]/sbar_msg').textContent = 'Document 84000001 has been saved';
  }
  document.getElementById('SAVE').addEventListener('click', function () { setTimeout(function () { send('vkey/11'); }, 0); });
  document.getElementById('POST').addEventListener('click', function () { setTimeout(function () { send('vkey/20'); }, 0); });
  document.getElementById('HOLD').addEventListener('mousedown', function () { send('vkey/5'); });
  document.getElementById('u9001').addEventListener('mousedown', function () { send('action/POST'); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'F8' && e.shiftKey) setTimeout(function () { send('vkey/20'); }, 0);
  });
  document.getElementById('ToolbarOkCode').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') send('okcode/' + e.target.value);
  });
</script>
</body></html>`;

/**
 * PAGE with Web GUI's event queue (its timer sends a step 300 ms after it went in, as with SAP Screen Personas): "Queued"
 * puts its step in the queue, then the page holds its script for 4 s with no request under way. The queue's timer runs
 * only after that.
 */
const QUEUE_PAGE = PAGE.replace(
  "</body></html>",
  `<div id="QUEUED" title="Queued (F6)" lsdata="{0:'Queued',19:'F6',28:${sid("wnd[0]/tbar[1]/btn[6]", "GuiButton")}}">Queued</div>
<script>
  var owner = { q: [], timer: null,
    enqueueEvent: function (ev) { this.q.push(ev); var o = this; if (!this.timer) this.timer = setTimeout(function () { o.processEventQueue(); }, 300); },
    processEventQueue: function () {
      this.timer = null; var ev;
      while ((ev = this.q.shift())) {
        window.oLS.n++;
        fetch('/sap/bc/gui/sap/its/webgui/batch/json', { method: 'POST', body: JSON.stringify([{ post: ev.post + '/ses[0]' }]) }).then(function () { window.oLS.n--; });
      }
    } };
  window.UCF_System = { oLS: { oSemanticEventHandlerObject: owner } };
  window.UCF_JsUtil = { mDelayedCalls: {} };
  document.getElementById('QUEUED').addEventListener('mousedown', function () {
    window.UCF_System.oLS.oSemanticEventHandlerObject.enqueueEvent({ sEvName: 'Press', post: 'vkey/6' });
    var t = Date.now(); while (Date.now() - t < 4000) {}
  });
</script></body></html>`,
);

/**
 * A tab of its own on PAGE (or in a launchpad's frame), whose step requests are answered after `answerMs`, or never.
 * `answer()` answers those held now. `posts` counts the step requests that reached the server.
 */
interface Tab {
  context: BrowserContext;
  page: Page;
  frame: Frame;
  posts: () => number;
  answer: () => void;
  close: () => Promise<void>;
}

async function openTab(answerMs: number | "never", launchpad = false, body = PAGE): Promise<Tab> {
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
      return r.fulfill({ contentType: "text/plain", body: "ok" }).catch(() => {});
    }
    const webgui = new URL(r.request().url()).pathname.startsWith("/sap/bc/gui/sap/its/webgui");
    return r.fulfill({ contentType: "text/html", body: webgui || !launchpad ? body : `<!doctype html><html><body><iframe src="${URL_}" style="width:1100px;height:900px"></iframe></body></html>` });
  });
  await page.goto(launchpad ? "http://sap.test/sap/bc/ui2/flp?sap-client=100" : URL_);
  const frame = launchpad ? (page.frames().find((f) => f.url().includes("/its/webgui")) as Frame) : page.mainFrame();
  await frame.waitForSelector("#cuaheader");
  const answer = () => {
    for (const go of held.splice(0)) go();
  };
  return {
    context,
    page,
    frame,
    posts: () => posts,
    answer,
    close: async () => {
      answer();
      await context.close().catch(() => {});
    },
  };
}

/** A session whose reads are given the action's own timeout (no MIN_ANSWER_MS floor): the tests take seconds. */
const quick = <S extends WebGuiSession>(session: S): S => {
  session.minAnswerMs = 0;
  return session;
};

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

describe.skipIf(!exe)("a Web GUI tab that stops answering after a Save or a Post (SAP-235)", () => {
  test.concurrent(
    "a Save whose request holds the page: the press answers after its timeout, says the request went to SAP and may have saved, and is sent once",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        const r = await outcome(act(session, { do: "press", id: "btn[11]", timeout: 3 }), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).toContain("press wnd[0]/tbar[0]/btn[11]");
        expect(r.error).toContain("its request went to SAP");
        expect(r.error).toContain("it may have saved: do not send it again");
        expect(r.error).toContain("sap_look");
        expect(r.s).toBeLessThan(20);
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "Post Goods Receipt as a key (Shift+F8): the same answer, sent once",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        const r = await outcome(act(session, { do: "key", key: "Shift+F8", timeout: 3 }), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).toContain("key Shift+F8");
        expect(r.error).toContain("its request went to SAP");
        expect(r.error).toContain("do not send it again");
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "a page that holds the click itself (#293's path: the click's first try times out): answered, and the button is not clicked again",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        const r = await outcome(act(session, { do: "press", id: "btn[5]", timeout: 3 }), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).toContain("press wnd[0]/tbar[1]/btn[5]");
        expect(r.error).toContain("do not send it again");
        expect(tab.posts()).toBe(1);
        // The tab answers again: the first click's request was the only one, and nothing clicks a second time.
        tab.answer();
        await new Promise((r) => setTimeout(r, 1500));
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "a command whose Enter holds the page in its key handler: not \"did not go through\", but sent and not to be sent again",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        const r = await outcome(act(session, { do: "okcode", value: "/nVL02N", timeout: 3 }), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).not.toContain("did not go through");
        expect(r.error).toContain("okcode /nVL02N was sent, and its request went to SAP");
        expect(r.error).toContain("do not send it again");
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "a context menu's row whose click holds the page: not \"nothing was chosen\", but sent and not to be sent again",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        const r = await outcome(act(session, { do: "select", id: "wnd[0]/usr/cntlGRID/shellcont/shell/mnu/menuPOST", timeout: 3 }), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).not.toContain("Nothing was chosen");
        expect(r.error).toContain("its request went to SAP");
        expect(r.error).toContain("do not send it again");
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "guard, both ways: Save is judged a write on the tab that answers; on the frozen tab nothing is judged (TabFrozen)",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        expect((await assess(session, { do: "press", id: "btn[11]" })).risk).toBe("commit");
        await outcome(act(session, { do: "press", id: "btn[11]", timeout: 3 }), 40_000);
        const judged = await outcome(assess(quick(new WebGuiSession(tab.frame)), { do: "press", id: "btn[11]" }), 30_000);
        expect(judged.ok).toBeUndefined();
        expect(judged.error).toStartWith("The tab does not answer");
        expect(judged.s).toBeLessThan(8);
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "SAP gets the step after the input's own time limit, within the action's: \"was sent\", never \"did not go through\" or \"nothing was chosen\"",
    async () => {
      // The command's Enter is held 12 s (its press waits 10 s); the menu row's click 4 s (it waits 2 s).
      for (const [ms, action, words] of [
        [12_000, { do: "okcode", value: "/nVL02N", timeout: 60 }, "okcode /nVL02N was sent"],
        [4000, { do: "select", id: "wnd[0]/usr/cntlGRID/shellcont/shell/mnu/menuPOST", timeout: 60 }, "select wnd[0]/usr/cntlGRID/shellcont/shell/mnu/menuPOST was sent"],
      ] as const) {
        const tab = await openTab(ms);
        try {
          const r = await outcome(act(quick(new WebGuiSession(tab.frame)), action), 40_000);
          expect(r.hung).toBeUndefined();
          expect(r.error ?? r.ok).not.toMatch(/did not go through|Nothing was chosen/);
          expect(r.error).toContain(words);
          expect(r.error).toContain("do not send it again");
          expect(tab.posts()).toBe(1);
        } finally {
          await tab.close();
        }
      }
    },
    90_000,
  );

  test.concurrent(
    "#293's path, a click whose step waits in Web GUI's queue while the page holds its script: not clicked again",
    async () => {
      const tab = await openTab(100, false, QUEUE_PAGE);
      try {
        const r = await outcome(act(quick(new WebGuiSession(tab.frame)), { do: "press", id: "btn[6]", timeout: 30 }), 40_000);
        expect(r.error).toBeUndefined();
        expect(r.ok).toStartWith("pressed wnd[0]/tbar[1]/btn[6]");
        await new Promise((x) => setTimeout(x, 1000));
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "a tab that stops answering before the server ever kept it focused: focus emulation and its target are asked within a time limit",
    async () => {
      const tab = await openTab("never");
      try {
        // The Save's request holds the page; no server call has been made on this tab yet.
        await tab.frame.locator("#SAVE").click({ timeout: 2000 }).catch(() => {});
        await new Promise((x) => setTimeout(x, 300));
        const focus = await outcome(keepFocused(tab.page), 20_000);
        expect(focus.hung).toBeUndefined();
        expect(focus.ok).toBe("false");
        const target = await outcome(targetOf(tab.page), 20_000);
        expect(target.hung).toBeUndefined();
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "the next calls on the frozen tab answer at once: a look says the tab does not answer, an action says it was not sent",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        await outcome(act(session, { do: "press", id: "btn[11]", timeout: 3 }), 40_000);
        const look = await outcome(webguiView(session, { compact: true }), 30_000);
        expect(look.hung).toBeUndefined();
        expect(look.error).toStartWith("The tab does not answer");
        expect(look.s).toBeLessThan(8);
        // A new session on the same tab (a new server, the frame read anew) knows it too.
        const again = await outcome(act(quick(new WebGuiSession(tab.frame)), { do: "press", id: "btn[11]" }), 30_000);
        expect(again.hung).toBeUndefined();
        expect(again.error).toContain("so press btn[11] was not sent");
        expect(again.s).toBeLessThan(8);
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "a tab that answers late, within the wait: the press gets SAP's answer, sent once",
    async () => {
      const tab = await openTab(2500);
      try {
        const session = quick(new WebGuiSession(tab.frame));
        const r = await outcome(act(session, { do: "press", id: "btn[11]", timeout: 20 }), 40_000);
        expect(r.error).toBeUndefined();
        expect(r.ok).toStartWith("pressed wnd[0]/tbar[0]/btn[11]");
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "a tab that answers after the call gave up: the next look reads it again, and nothing was sent twice",
    async () => {
      const tab = await openTab("never");
      try {
        const session = quick(new WebGuiSession(tab.frame));
        const r = await outcome(act(session, { do: "press", id: "btn[5]", timeout: 3 }), 40_000);
        expect(r.error).toContain("do not send it again");
        tab.answer();
        const look = await outcome(webguiView(session, { compact: false }), 30_000);
        expect(look.error).toBeUndefined();
        expect(look.ok).toContain("Document 84000001 has been saved");
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "in the launchpad's frame: a Save that holds the page answers, sent once, and the next look says the tab does not answer",
    async () => {
      const tab = await openTab("never", true);
      try {
        quick(fastWebGuiFrame(tab.frame));
        const d = new FioriDriver({ id: "T1", title: "Launchpad", url: tab.page.url(), page: tab.page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
        const r = await outcome(d.act(normalizeAction({ do: "press", id: "wnd[0]/tbar[0]/btn[11]", timeout: 3 })), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).toContain("press wnd[0]/tbar[0]/btn[11]");
        expect(r.error).toContain("do not send it again");
        expect(r.s).toBeLessThan(20);
        const look = await outcome(d.look({ compact: true }), 30_000);
        expect(look.hung).toBeUndefined();
        expect(look.error).toStartWith("The tab does not answer");
        expect(look.s).toBeLessThan(8);
        const again = await outcome(d.act(normalizeAction({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" })), 30_000);
        expect(again.error).toStartWith("The tab does not answer");
        expect(again.s).toBeLessThan(8);
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "in the launchpad: a tab that froze outside the server's own calls is found by the launchpad's reads, said at once after",
    async () => {
      const tab = await openTab("never", true);
      try {
        quick(fastWebGuiFrame(tab.frame));
        const d = new FioriDriver({ id: "T1", title: "Launchpad", url: tab.page.url(), page: tab.page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
        await tab.frame.locator("#SAVE").click({ timeout: 2000 }).catch(() => {});
        await new Promise((x) => setTimeout(x, 300));
        const info = await outcome(d.refresh(), 30_000);
        expect(info.hung).toBeUndefined();
        expect(info.s).toBeLessThan(15);
        const look = await outcome(d.look({ compact: true }), 30_000);
        expect(look.error).toStartWith("The tab does not answer");
        expect(look.s).toBeLessThan(8);
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );

  test.concurrent(
    "in the launchpad's frame: a Save the page holds for a moment gets SAP's answer, sent once",
    async () => {
      const tab = await openTab(2500, true);
      try {
        quick(fastWebGuiFrame(tab.frame));
        const d = new FioriDriver({ id: "T1", title: "Launchpad", url: tab.page.url(), page: tab.page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
        const r = await outcome(d.act(normalizeAction({ do: "press", id: "wnd[0]/tbar[0]/btn[11]", timeout: 20 })), 40_000);
        expect(r.error).toBeUndefined();
        expect(r.ok).toStartWith("pressed wnd[0]/tbar[0]/btn[11]");
        const look = await outcome(d.look({ compact: false }), 30_000);
        expect(look.ok).toContain("Document 84000001 has been saved");
        expect(tab.posts()).toBe(1);
      } finally {
        await tab.close();
      }
    },
    60_000,
  );
});

describe.skipIf(!exe)("a script's Save on a tab that stops answering (SAP-235)", () => {
  /** The synthetic tab as a surface of its own: the SDK judges, guards and acts on it as on a Web GUI tab. */
  const surfaceOn = (frame: Frame): Surface => {
    const session = quick(new WebGuiSession(frame));
    const info: SessionInfo = { id: "chrome:frozen", surface: "webgui", system: "XYZ", client: "100", where: "synthetic tab", transaction: "VL02N" };
    const driver: Driver = {
      info,
      refresh: async () => info,
      valid: async () => true,
      look: (o) => webguiView(session, o),
      assess: (a) => assess(session, a),
      act: (a) => act(session, a),
      screenshot: async () => Buffer.from(""),
      close: async () => {},
    };
    return { name: "webgui", discover: async () => [info], open: async () => driver, doctor: async () => [] };
  };

  test("the runner's mayHaveWritten is set, and the ledger has the Save as failed, with what was sent", async () => {
    const tab = await openTab("never");
    const ledger = await tmp("sap-235-ledger-");
    ledgerWithTestSurfaces(true);
    try {
      const sap = await connect({ surfaces: [surfaceOn(tab.frame)], write: "on", env: { SAP_LEDGER_DIR: ledger } });
      const r = await outcome(sap.act({ do: "press", id: "btn[11]", timeout: 3 }), 40_000);
      expect(r.hung).toBeUndefined();
      expect(r.error).toContain("do not send it again");
      expect(sap.mayHaveWritten).toContain("btn[11]");
      expect(tab.posts()).toBe(1);
      await sap.close();
      const day = (await readdir(ledger)).find((f) => f.endsWith(".jsonl")) ?? "";
      const lines = (await readFile(join(ledger, day), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { outcome: string; risk?: string; action: { id?: string }; note?: string });
      const save = lines.filter((l) => l.action.id?.endsWith("btn[11]"));
      expect(save.map((l) => [l.outcome, l.risk])).toEqual([["failed", "commit"]]);
      expect(save[0]?.note).toContain("its request went to SAP");
    } finally {
      ledgerWithTestSurfaces(false);
      await tab.close();
    }
  }, 60_000);
});

describe("a frame whose reads never answer (SAP-235)", () => {
  const fakePage = () => ({
    on: () => {},
    isClosed: () => false,
    setDefaultTimeout: () => {},
    context: () => ({ newCDPSession: async () => ({ send: async () => {}, detach: async () => {} }) }),
    bringToFront: async () => {},
    mainFrame: () => undefined,
  });
  const never = () => new Promise<never>(() => {});

  test("the wait for a step's answer ends after the session's timeout, with TabFrozen", async () => {
    const page = fakePage();
    const session = quick(new WebGuiSession({ page: () => page, evaluate: never } as unknown as Frame));
    session.idleTimeoutMs = 300;
    const r = await outcome(session.waitRoundtrip(200), 5000);
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith("The tab does not answer");
    await expect(session.waitRoundtrip(200)).rejects.toBeInstanceOf(TabFrozen);
  });

  test("Web GUI's lock, asked after a click that timed out, ends with TabFrozen; once known, the next call knows at once", async () => {
    const page = fakePage();
    const session = quick(new WebGuiSession({ page: () => page, evaluate: never } as unknown as Frame));
    session.idleTimeoutMs = 300;
    expect((await outcome(session.locked(), 5000)).error).toStartWith("The tab does not answer");
    const t0 = Date.now();
    // A session of another frame of the same tab: the tab is the one that does not answer.
    const other = quick(new WebGuiSession({ page: () => page, evaluate: never } as unknown as Frame));
    const r = await outcome(other.wake(), 10_000);
    expect(r.error).toStartWith("The tab does not answer");
    expect(Date.now() - t0).toBeLessThan(4500);
  });

  test("only an answer says the tab answers again: an error does not (Playwright's own timeouts end in one on a frozen tab)", async () => {
    const page = fakePage();
    const session = quick(new WebGuiSession({ page: () => page, evaluate: never } as unknown as Frame));
    session.idleTimeoutMs = 200;
    await outcome(session.locked(), 5000);
    const at = frozenAt(page as never);
    expect(at).toBeNumber();
    await session.answer(Promise.reject(new Error("locator.evaluate: Timeout 1000ms exceeded."))).catch(() => {});
    await Bun.sleep(10);
    expect(frozenAt(page as never)).toBe(at);
    // Nothing is given to it meanwhile: no key, no read.
    await expect(session.pressKey("F8")).rejects.toBeInstanceOf(TabFrozen);
    await session.answer(Promise.resolve(true)).catch(() => {});
    await Bun.sleep(10);
    expect(frozenAt(page as never)).toBeUndefined();
  });
});
