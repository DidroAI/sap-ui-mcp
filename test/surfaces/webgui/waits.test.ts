/**
 * The waits of a Web GUI action on a synthetic page that answers like Web
 * GUI: a key or a click sends one POST (or none), the page is locked
 * (`oLS.bLocked()`) until the answer is in. It needs a Chrome to run in:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/waits.test.ts
 *
 * Without SAP_TEST_CHROME the tests are skipped. No SAP data: the page is made up.
 */
import { describe, expect, test } from "bun:test";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { ActionError } from "../../../src/core/types.js";
import { STILL_WORKING, webguiView } from "../../../src/surfaces/webgui/index.js";
import { SURE_START_MS } from "../../../src/surfaces/webgui/controls.js";
import { assess, look, nothingSent, vkey } from "../../../src/surfaces/webgui/reader.js";
import { inPageOutcome } from "../../../src/surfaces/webgui/keys.js";
import { extractEnded, WebGuiSession } from "../../../src/surfaces/webgui/session.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage, sharedChrome } from "../../helpers/shared-chrome.js";
import { topWindowOpen } from "../../../src/surfaces/webgui/page/popups.js";
import { act } from "../../../src/surfaces/webgui/act.js";
import { VALUE_HELP_MS } from "../../../src/surfaces/webgui/actions/fields.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const URL_ = "http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100";

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20screen'}">Synthetic screen</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div id="CANCEL" title="Cancel (F12)" onclick="post('vkey/12')" lsdata="{0:'Cancel',19:'F12',28:${sid("wnd[0]/tbar[0]/btn[12]", "GuiButton")}}">Cancel</div>
<div id="SAVE" title="Save (Ctrl+S)" onclick="post('vkey/11')" lsdata="{0:'Save',19:'Ctrl+S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<label id="L1" lsdata="{1:'F1',3:'Order',19:${sid("wnd[0]/usr/lblZ-ORDER", "GuiLabel")}}">Order</label>
<input id="F1" value="" aria-owns="LIST" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZ-ORDER", "GuiCTextField")}}">
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT01'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZPROG/0100'}"></div>
<div ct="PW" id="P1" style="display:none" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span class="urPWTitleText">Partner selection</span>
<div id="ROW" ct="ALT" lsdata="{2:${sid("wnd[1]/usr/lbl[4,5]", "ABAPLISTTEXT", 1)}}">1000 Example Trading</div></div>
<table id="CTX" style="position:absolute;top:-9999px;left:20px"><tr ct="POMN" id="u1"><td>Copy text</td></tr><tr ct="POMN" id="u2"><td>Paste</td></tr></table>
<div id="LIST" ct="LIB" class="lsListbox" style="display:none;position:absolute;top:120px;left:20px;width:80px;height:40px">A B</div>
<div id="progressText" style="display:none">Processing...</div>
<script>
  window.posted = [];
  // A tab that takes no typed key (live 2026-11-23, a fresh ECC tab): deaf to keys from the browser, or to all keys.
  window.addEventListener('keydown', function (e) {
    if ((window.deaf && e.isTrusted) || window.deafAll) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  window.keys = [];
  window.addEventListener('keydown', function (e) { window.keys.push(e.key); }, true);
  // Escape with a menu open, or with the focus on the field whose list is open, closes that and goes no further,
  // as in Web GUI. Any other Escape is SAP's Cancel (F12): a list still drawn after the focus left its field
  // does not take it (SE38, GitHub #80).
  window.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var ctx = document.getElementById('CTX'), f = document.activeElement;
    var list = f && f.id ? document.getElementById(f.getAttribute('aria-owns') || f.getAttribute('data-test-list') || f.id + '_TALB') : null;
    if (ctx.style.top !== '-9999px') { ctx.style.top = '-9999px'; e.stopImmediatePropagation(); }
    else if (list && list.style.display !== 'none') { list.style.display = 'none'; e.stopImmediatePropagation(); }
    else post('vkey/12');
  }, true);
  window.oLS = { n: 0, bLocked: function () { return this.n > 0 || window.stuck === true; } };
  function post(what, then) {
    window.oLS.n++;
    window.posted.push(what);
    fetch('/sap/bc/gui/sap/its/webgui/post', { method: 'POST', body: JSON.stringify([{ post: what + '/ses[0]' }]) })
      .then(function () {
        window.oLS.n--;
        if (window.signWhileQueued) document.getElementById('progressText').style.display = 'none';
        // The answer makes the page ask for more (a grid's rows): a second round trip, through the queue.
        if (then) window.UCF_System.oLS.oSemanticEventHandlerObject.enqueueEvent({ sEvName: 'RequestData', post: then });
      });
  }
  // Web GUI's event queue, as with SAP Screen Personas on: a step waits 300 ms in it before it is sent. queueMs: another
  // wait, which the server leaves as it is.
  window.makeQueue = function () {
    var q = [], timer = null;
    var owner = {
      enqueueEvent: function (ev) {
        if (window.oLS.bLocked() && ev.sEvName !== 'RequestData') return;
        if (ev.sEvName === 'FocusChange') return;
        // A fresh logon (live 2026-12-25, ECC with Personas): Web GUI shows its loading sign while the step waits in
        // the queue, its page not locked yet. The sign goes when SAP's answer is in.
        if (window.signWhileQueued) document.getElementById('progressText').style.display = 'block';
        q.push(ev);
        if (!timer) timer = setTimeout(function () { owner.processEventQueue(true); }, window.queueMs || 300);
      },
      // dropQueued: the queue is emptied and nothing leaves (a step that never reaches SAP).
      processEventQueue: function () { timer = null; var ev; while ((ev = q.shift())) if (ev.post && !window.dropQueued) post(ev.post, ev.then); }
    };
    window.UCF_System = { oLS: { oSemanticEventHandlerObject: owner } };
    window.UCF_JsUtil = { mDelayedCalls: {} };
    window.queued = true;
  };
  document.addEventListener('keydown', function (e) {
    // A request that leaves after the queue was seen empty (live 2026-11-20: VA03's first Enter after a logon).
    if (e.key === 'Enter' && window.queued && window.outsideQueue) { setTimeout(function () { post('vkey/0'); }, 200); return; }
    if (window.queued) {
      var owner = window.UCF_System.oLS.oSemanticEventHandlerObject;
      if (e.key === 'Enter') owner.enqueueEvent({ sEvName: 'Hotkey', post: 'vkey/0' });
      if (e.key === 'F8') owner.enqueueEvent({ sEvName: 'Hotkey', post: 'vkey/8', then: 'action/rows' });
      // A field that scrolls into view tells SAP 200 ms later; here that sends nothing.
      if (e.key === 'F7') { window.UCF_JsUtil.mDelayedCalls.d1 = { sMethodName: 'fireScrollSync' }; setTimeout(function () { delete window.UCF_JsUtil.mDelayedCalls.d1; owner.enqueueEvent({ sEvName: 'Scroll', post: 'action/scroll' }); }, 200); }
      return;
    }
    if (e.key === 'Enter' && window.lateEnter) { setTimeout(function () { post('vkey/0'); }, 300); return; }
    if (e.key === 'Enter') {
      if (window.endOnEnter) {
        window.stuck = true;
        document.body.innerHTML = '<p>Goodbye. You have been logged off.</p>';
        return;
      }
      if (window.busyEnter) { var t = Date.now(); while (Date.now() - t < 600) {} }
      setTimeout(function () { post('vkey/0'); }, 40);
    }
    // F2 does nothing on this screen, as on many SAP screens.
  });
  // In the popup's list the first double-click only gives the list the cursor; the next one chooses.
  document.getElementById('ROW').addEventListener('dblclick', function () {
    if (!window.cursor) { window.cursor = true; return; }
    post('action/dblclick');
    document.getElementById('P1').style.display = 'none';
  });
</script>
</body></html>`;

describe.skipIf(!exe)("waits of a Web GUI action", () => {
  // Each test has a browser context of its own, its page and its session in it, so the tests run at once: each waits
  // on its own page's round trips and the session's production waits, which are what this file tests. A few lengthen
  // the one wait they prove is skipped, and those that time a tab in front say it is one (inFront).
  type Tab = { context: BrowserContext; page: Page; session: WebGuiSession };
  const { test, current } = concurrentTests(
    async (): Promise<Tab> => ({ context: await (await sharedChrome()).newContext() }) as Tab,
    (t) => t.context.close(),
  );

  /**
   * The session takes its tab for one in front, as it is: on a loaded machine Chrome can draw two frames of a tab in
   * front later than 200 ms, and the session then takes it for a tab in the background (framesSlow) and waits the long
   * way. For the tests that time the waits of a tab in front.
   */
  const inFront = (session: WebGuiSession): WebGuiSession => {
    session.framesSlow = async () => false;
    return session;
  };

  /** The late watches (sentLate) an action runs: one entry each, true for the long one (an Enter's request). */
  const lateWatches = (session: WebGuiSession): boolean[] => {
    const seen: boolean[] = [];
    const real = session.sentLate.bind(session);
    session.sentLate = (before, requirePost = false, beforeAll) => {
      seen.push(requirePost);
      return real(before, requirePost, beforeAll);
    };
    return seen;
  };

  /** A fresh page of the synthetic screen in the test's context, with a session of its own on it. */
  async function open(): Promise<Tab> {
    const t = current();
    await t.page?.close();
    const page = await t.context.newPage();
    await page.route("**/*", async (r) => {
      if (r.request().method() === "POST") {
        await new Promise((x) => setTimeout(x, 200));
        return r.fulfill({ contentType: "text/plain", body: "ok" });
      }
      return r.fulfill({ contentType: "text/html", body: PAGE });
    });
    await page.goto(URL_);
    t.page = page;
    t.session = new WebGuiSession(page.mainFrame());
    return t;
  }

  const timed = async (f: () => Promise<string>) => {
    const t0 = Date.now();
    const note = await f();
    return { note, ms: Date.now() - t0 };
  };

  // okCode types the command again for 2.6 s (the product's fixed pauses) before it sets the field.
  test("a tab that takes no typed key gets the command set in the field and its Enter sent through the page", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { deaf: boolean }).deaf = true;
    });
    expect(await act(session, { do: "okcode", value: "/nMB51" })).toBe("okcode /nMB51");
    expect(await posted()).toEqual(["vkey/0"]);
  }, 20000);

  test("a tab that takes no key at all says to reload it, not to try again", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { deafAll: boolean }).deafAll = true;
    });
    const e = await act(session, { do: "okcode", value: "/nMB51" }).then(
      () => undefined,
      (x: unknown) => x as Error,
    );
    expect(e?.message).toContain("the tab takes no keyboard input");
    expect(e?.message).toContain("reload it (no logon needed");
    expect(e?.message).not.toContain("try again");
    expect(await page.locator("#ToolbarOkCode").inputValue()).toBe("");
  }, 20000);

  // SM30 (field test 2026-12-12): the read after F4 showed no popup, the next read had it.
  async function f4Answer(popupAfterMs: number | null, message?: string): Promise<void> {
    await current().page.evaluate(([ms, msg]) => {
      const w = window as unknown as { oLS: { n: number }; posted: string[] };
      document.addEventListener("keydown", (e) => {
        if (e.key !== "F4") return;
        w.oLS.n++;
        w.posted.push("vkey/4");
        void fetch("/sap/bc/gui/sap/its/webgui/post", { method: "POST", body: JSON.stringify([{ post: "vkey/4/ses[0]" }]) }).then(() => {
          // The answer is drawn with the round trip: a status message, or the window a moment later.
          if (msg) {
            const m = document.createElement("span");
            m.id = "wnd[0]/sbar_msg";
            m.setAttribute("lsdata", "{1:'ERROR'}");
            m.textContent = msg;
            document.body.appendChild(m);
          }
          w.oLS.n--;
          if (ms !== null) setTimeout(() => ((document.getElementById("P1") as HTMLElement).style.display = "block"), ms as number);
        });
      });
    }, [popupAfterMs, message ?? null] as const);
  }

  test("F4: the value help's window, drawn a moment after the round trip, is waited for", async () => {
    const { page, session } = await open();
    await f4Answer(600);
    expect(await act(session, { do: "f4", id: "ctxtZ-ORDER" })).toBe("value help on wnd[0]/usr/ctxtZ-ORDER");
    expect(await page.evaluate(topWindowOpen)).toBe(1);
    expect(await posted()).toEqual(["vkey/4"]);
  });

  test("F4 that SAP answers with no window waits a moment only", async () => {
    const { session } = await open();
    await f4Answer(null);
    const late = lateWatches(session);
    const r = await timed(() => act(inFront(session), { do: "f4", id: "ctxtZ-ORDER" }));
    expect(r.note).toBe("value help on wnd[0]/usr/ctxtZ-ORDER");
    // It looks for the window for VALUE_HELP_MS, each look a late watch of lateMs: a loaded machine makes fewer, never more.
    expect(late.length).toBeGreaterThan(0);
    expect(late.length).toBeLessThanOrEqual(Math.ceil(VALUE_HELP_MS / session.lateMs));
    // And it ends: 2.7 s alone, 3.8 s after the answer seen on an overloaded machine.
    expect(r.ms).toBeLessThan(10_000);
  });

  test("F4 that SAP answers with a status message in its round trip ends at once, without the wait for a window", async () => {
    const { session } = await open();
    await f4Answer(null, "No input help is available");
    const late = lateWatches(session);
    expect(await act(inFront(session), { do: "f4", id: "ctxtZ-ORDER" })).toBe("value help on wnd[0]/usr/ctxtZ-ORDER");
    // The message is seen at the first look: no late watch, which each look for a window begins with.
    expect(late).toEqual([]);
  });

  test("a list of earlier entries over a button is closed before the click (S/4 input history, live 2026-11-23)", async () => {
    const { page, session } = await open();
    await page.locator("#F1").focus();
    await page.evaluate(() => {
      const r = (document.getElementById("CANCEL") as HTMLElement).getBoundingClientRect();
      const list = document.getElementById("LIST") as HTMLElement;
      Object.assign(list.style, { display: "block", top: `${r.top - 5}px`, left: `${r.left - 5}px`, width: `${r.width + 40}px`, height: `${r.height + 10}px`, background: "white" });
    });
    const r = await timed(() => act(session, { do: "press", id: "btn[12]" }));
    expect(r.note).toStartWith("pressed wnd[0]/tbar[0]/btn[12]");
    expect(await posted()).toEqual(["vkey/12"]);
    // The click waited 10 s for the list before (live 2026-11-23): under that. About 1 s now, 6 s on an overloaded machine.
    expect(r.ms).toBeLessThan(9000);
  });

  // SE38 → Create → Program Attributes (live 2026-12-06, GitHub #80): the title field's list of earlier entries,
  // still drawn after the focus moved to the next field, took no Escape; the Escape went to the popup as Cancel.
  async function attributesPopup(): Promise<void> {
    const { page } = current();
    await page.evaluate(() => {
      const pw = document.getElementById("P1") as HTMLElement;
      pw.style.display = "block";
      pw.insertAdjacentHTML(
        "beforeend",
        `<input id="P1T" value="SAP-39" lsdata="{0:'x',20:{ModalNo:1,SID:'wnd[1]/usr/txtRS38M-REPTI',Type:'GuiTextField'}}" data-ls="{1:'FREETEXT',3:'P1T_TALB'}">
<input id="P1A" value="" lsdata="{0:'x',20:{ModalNo:1,SID:'wnd[1]/usr/ctxtRPY_PATTR-SECU',Type:'GuiCTextField'}}">
<div id="P1T_TALB" ct="LIB_PJS" role="listbox" ls-layeredcontrol="X" class="lsListbox lsListbox--popup lsListbox--suggest" style="position:absolute;top:60px;left:300px;width:200px;height:40px;visibility:visible;display:block">SAP-39 throwaway</div>
<div id="P1SAVE" title="Save (Enter)" onclick="post('vkey/0')" lsdata="{0:'Save',19:'Enter',28:{ModalNo:1,SID:'wnd[1]/tbar[0]/btn[0]',Type:'GuiButton'}}">Save</div>
<div id="P1CAN" title="Cancel (Escape)" onclick="post('vkey/12')" lsdata="{0:'Cancel',19:'Escape',28:{ModalNo:1,SID:'wnd[1]/tbar[0]/btn[12]',Type:'GuiButton'}}">Cancel</div>`,
      );
    });
    await page.locator("#P1A").focus();
  }

  test("Save in a popup with another field's list still drawn sends no Escape: it is pressed, not cancelled (SE38, GitHub #80)", async () => {
    const { page, session } = await open();
    await attributesPopup();
    const note = await act(session, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    expect(note).toStartWith("pressed wnd[1]/tbar[0]/btn[0]");
    expect(await page.evaluate(() => (window as unknown as { keys: string[] }).keys)).not.toContain("Escape");
    expect(await posted()).toEqual(["vkey/0"]);
  });

  test("Escape asked for with another field's list still drawn is Cancel, and not said to have closed a list", async () => {
    const { session } = await open();
    await attributesPopup();
    const note = await act(session, { do: "key", key: "Escape" });
    expect(note).toBe('key Escape (pressed wnd[1]/tbar[0]/btn[12] "Cancel (Escape)")');
    expect(await posted()).toEqual(["vkey/12"]);
  });

  test("another field's list still drawn over Save: its field gets the focus back, the list the Escape, and Save is pressed (GitHub #80)", async () => {
    const { page, session } = await open();
    await attributesPopup();
    const save = await page.locator("#P1SAVE").boundingBox();
    await page.evaluate((r) => Object.assign((document.getElementById("P1T_TALB") as HTMLElement).style, { top: `${(r?.y ?? 0) - 5}px`, left: `${(r?.x ?? 0) - 5}px`, width: `${(r?.width ?? 0) + 40}px`, height: `${(r?.height ?? 0) + 10}px`, background: "white" }), save);
    expect(await act(session, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toStartWith("pressed wnd[1]/tbar[0]/btn[0]");
    expect(await posted()).toEqual(["vkey/0"]);
  });

  test("an ECC dropdown's list (its id escaped in lsdata key 2) is closed by Escape, and SAP gets nothing", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        `<input id="CB1" ct="CB" readonly data-test-list="RMMG1-MBRSHSAPLMGMM" lsdata="{2:'RMMG1\\x2dMBRSHSAPLMGMM',20:{ModalNo:0,SID:'wnd[0]/usr/cmbRMMG1-MBRSH',Type:'GuiComboBox'}}">
<div id="RMMG1-MBRSHSAPLMGMM" ct="LIB_PS" class="lsListbox" style="display:block;visibility:visible"><div ct="LIB_I">Aerospace</div></div>`,
      );
    });
    await page.locator("#CB1").focus();
    expect(await act(session, { do: "key", key: "Escape" })).toBe("key Escape (closed the open list; the screen under it is as it was, nothing was sent to SAP)");
    expect(await posted()).toEqual([]);
  });

  test("a list of the field with the focus that covers nothing of Save gets no Escape before the press", async () => {
    const { page, session } = await open();
    await attributesPopup();
    await page.locator("#P1T").focus();
    expect(await act(session, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toStartWith("pressed wnd[1]/tbar[0]/btn[0]");
    expect(await page.evaluate(() => (window as unknown as { keys: string[] }).keys)).not.toContain("Escape");
    expect(await posted()).toEqual(["vkey/0"]);
  });

  test("the list of the field with the focus is still closed before a press (S/4 input history)", async () => {
    const { page, session } = await open();
    await attributesPopup();
    await page.locator("#P1T").focus();
    const save = await page.locator("#P1SAVE").boundingBox();
    // The list of earlier entries covers Save, as ME23N's covered the button below its field.
    await page.evaluate((r) => Object.assign((document.getElementById("P1T_TALB") as HTMLElement).style, { top: `${(r?.y ?? 0) - 5}px`, left: `${(r?.x ?? 0) - 5}px`, width: `${(r?.width ?? 0) + 40}px`, height: `${(r?.height ?? 0) + 10}px`, background: "white" }), save);
    expect(await act(session, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toStartWith("pressed wnd[1]/tbar[0]/btn[0]");
    expect(await page.evaluate(() => (window as unknown as { keys: string[] }).keys)).toContain("Escape");
    expect(await posted()).toEqual(["vkey/0"]);
  });

  test("Save that SAP answers with Cancel's question is not answered as pressed (SE38, GitHub #80)", async () => {
    const { page, session } = await open();
    await attributesPopup();
    await page.evaluate(() => {
      (document.getElementById("P1SAVE") as HTMLElement).onclick = () => {
        (window as unknown as { post: (w: string) => void }).post("vkey/12");
        document.body.insertAdjacentHTML(
          "beforeend",
          `<div ct="PW" id="P2" lsdata="{0:'x',5:{ModalNo:2,SID:'wnd[2]',Type:'GuiModalWindow'}}"><span class="urPWTitleText">Exit Attribute Editing</span>
<label id="P2Q" lsdata="{3:'Cancel editing of properties?',19:{ModalNo:2,SID:'wnd[2]/usr/txtQUESTION',Type:'GuiLabel'}}">Cancel editing of properties?</label>
<div id="P2Y" lsdata="{0:'Yes',28:{ModalNo:2,SID:'wnd[2]/usr/btnBUTTON_1',Type:'GuiButton'}}">Yes</div>
<div id="P2N" lsdata="{0:'No',28:{ModalNo:2,SID:'wnd[2]/usr/btnBUTTON_2',Type:'GuiButton'}}">No</div></div>`,
        );
      };
    });
    const note = await act(session, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    expect(note).toStartWith('wnd[1]/tbar[0]/btn[0] "Save (Enter)" was clicked, and SAP answered with a question about cancelling: "Cancel editing of properties?" in wnd[2] "Exit Attribute Editing"');
  });

  test("Save (key 11) presses the Save button, not Ctrl+S, which Chrome can keep for itself (live 2026-11-25)", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { deafAll: boolean }).deafAll = true;
    });
    const r = await timed(() => act(session, { do: "key", key: 11 }));
    expect(r.note).toStartWith("key Control+s (pressed wnd[0]/tbar[0]/btn[11])");
    expect(await posted()).toEqual(["vkey/11"]);
  });

  test("an ISO date typed into a date field is typed in the user's format (ECC ME21N refused 2026-11-20, live 2026-11-23)", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      const f = document.createElement("input");
      f.id = "F2";
      f.value = "23.11.2026";
      f.setAttribute("lsdata", "{0:'x',20:{ModalNo:0,SID:'wnd[0]/usr/ctxtZ-BEDAT',Type:'GuiCTextField'}}");
      document.body.insertBefore(f, document.getElementById("sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION"));
    });
    expect(await act(session, { do: "set", id: "ctxtZ-BEDAT", value: "2026-11-20" })).toBe('set wnd[0]/usr/ctxtZ-BEDAT (the date as "20.11.2026", the user\'s format DD.MM.YYYY)');
    expect(await page.locator("#F2").inputValue()).toBe("20.11.2026");
    // Not a date field: the value as given.
    expect(await act(session, { do: "set", id: "ctxtZ-ORDER", value: "2026-11-20" })).toBe("set wnd[0]/usr/ctxtZ-ORDER");
    expect(await page.locator("#F1").inputValue()).toBe("2026-11-20");
  });

  test("Web GUI's own timeout dialog: its buttons have ids and Reload can be pressed (live 2026-11-23: no id, could not be pressed)", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      const d = document.createElement("div");
      d.setAttribute("ct", "PW");
      d.id = "sesTimeoutPopupWindow";
      d.innerHTML = '<span class="urPWTitleText">Session Timeout</span><div class="urPWContent">Session has timed out. Would you like to reload this page?</div><div class="urBtnStd" onclick="window.reloaded=true"><span>Reload</span></div><div class="urBtnStd">Cancel</div>';
      document.body.appendChild(d);
    });
    const v = await look(session);
    expect(v).toContain("browser/btn[0]  button  Reload");
    expect(v).toContain("browser/btn[1]  button  Cancel");
    expect((await assess(session, { do: "press", id: "browser/btn[0]" })).risk).toBe("navigate");
    expect(await act(session, { do: "press", id: "browser/btn[0]" })).toStartWith('pressed browser/btn[0] "Reload"');
    expect(await page.evaluate(() => (window as unknown as { reloaded?: boolean }).reloaded)).toBe(true);
  });

  test("a list that opens over the button after the action began is closed, and the click made again (S/4 ME23N, live 2026-11-23 #11)", async () => {
    const { page, session } = await open();
    await page.locator("#F1").focus();
    await page.evaluate(() => {
      // The list of earlier entries comes with its own round trip, a moment after the field was typed into.
      setTimeout(() => {
        const r = (document.getElementById("CANCEL") as HTMLElement).getBoundingClientRect();
        const list = document.getElementById("LIST") as HTMLElement;
        list.innerHTML = '<span class="entry">4500000028</span>';
        Object.assign(list.style, { display: "block", top: `${r.top - 5}px`, left: `${r.left - 5}px`, width: `${r.width + 40}px`, height: `${r.height + 10}px`, background: "white" });
      }, 150);
    });
    await page.locator("#LIST .entry").waitFor();
    const r = await timed(() => act(session, { do: "press", id: "btn[12]" }));
    expect(r.note).toStartWith("pressed wnd[0]/tbar[0]/btn[12]");
    expect(await posted()).toEqual(["vkey/12"]);
    // The click waited 10 s for the list before (live 2026-11-23): under that. About 1 s now, 6 s on an overloaded machine.
    expect(r.ms).toBeLessThan(9000);
  });

  test("a key that sends nothing answers at once and says so", async () => {
    const { session } = await open();
    const late = lateWatches(session);
    const r = await timed(() => act(inFront(session), { do: "key", key: 2 }));
    expect(r.note).toBe("key F2\nNothing was sent to SAP: this key does nothing on this screen (or the browser kept it). The screen is as it was.");
    // It waited 5 s before (SURE_START_MS, the wait for a key's request): the bound is that wait, not a speed. The answer
    // comes once the page has handled the key and the late watch is over: 1.2 s alone, up to 1.8 s under load.
    expect(r.ms).toBeLessThan(SURE_START_MS);
    // One late watch, the short one: the long one is for an Enter.
    expect(late).toEqual([false]);
  });

  test("a key whose request this session does not count as Web GUI's is never answered with \"Nothing was sent\" (a Web Dynpro frame, live 2026-12-06)", async () => {
    // A Web Dynpro app in the launchpad draws with Lightspeed too ([lsdata]): taken for Web GUI, its frame's round
    // trips are not Web GUI's, and the answer said nothing was sent while Enter had reached SAP.
    const page = await current().context.newPage();
    await page.route("**/*", async (r) => {
      if (r.request().method() === "POST") return r.fulfill({ contentType: "text/plain", body: "ok" });
      if (r.request().url().includes("/webdynpro/")) return r.fulfill({ contentType: "text/html", body: PAGE });
      return r.fulfill({ contentType: "text/html", body: '<!doctype html><html><body><iframe src="/sap/bc/webdynpro/sap/zsynthetic"></iframe></body></html>' });
    });
    await page.goto("http://sap.test/sap/bc/ui2/flp");
    const wda = page.frames().find((f) => f.url().includes("/webdynpro/")) as Frame;
    await wda.waitForSelector("#cuaheader");
    await wda.evaluate(() =>
      document.addEventListener("keydown", (e) => {
        if (e.key === "F2") void fetch("/sap/bc/webdynpro/sap/zsynthetic", { method: "POST", body: "event" });
      }),
    );
    const r = await act(new WebGuiSession(wda), { do: "key", key: 2 });
    expect(r).not.toContain("Nothing was sent");
    expect(r).not.toContain("The screen is as it was");
  }, 20_000);

  test("the same when that request leaves a moment after the key (after run() stopped waiting, within the late watch)", async () => {
    const page = await current().context.newPage();
    let seen = () => {};
    const posted = new Promise<void>((r) => (seen = r));
    await page.route("**/*", async (r) => {
      if (r.request().method() === "POST") {
        seen();
        return r.fulfill({ contentType: "text/plain", body: "ok" });
      }
      if (r.request().url().includes("/webdynpro/")) return r.fulfill({ contentType: "text/html", body: PAGE });
      return r.fulfill({ contentType: "text/html", body: '<!doctype html><html><body><iframe src="/sap/bc/webdynpro/sap/zsynthetic"></iframe></body></html>' });
    });
    await page.goto("http://sap.test/sap/bc/ui2/flp");
    const wda = page.frames().find((f) => f.url().includes("/webdynpro/")) as Frame;
    await wda.waitForSelector("#cuaheader");
    // The request leaves when run() has stopped waiting and the late watch begins: then, not after a fixed time, which
    // a loaded machine puts before or after the watch.
    const session = new WebGuiSession(wda);
    const late = session.sentLate.bind(session);
    session.sentLate = async (before, requirePost = false, beforeAll) => {
      await wda.evaluate(() => void fetch("/sap/bc/webdynpro/sap/zsynthetic", { method: "POST", body: "event" }));
      await posted;
      return late(before, requirePost, beforeAll);
    };
    const r = await act(session, { do: "key", key: 2 });
    expect(r).not.toContain("Nothing was sent");
    expect(r).not.toContain("The screen is as it was");
  }, 20_000);

  test("a key whose request leaves a moment later is waited for, with SAP's part measured", async () => {
    const { page, session } = await open();
    const r = await timed(() => act(session, { do: "key", key: 0 }));
    expect(r.note).toBe("key Enter");
    expect(await page.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual(["vkey/0"]);
    expect(session.timing.posts).toBe(1);
    expect(session.timing.sap).toBeGreaterThanOrEqual(150);
    expect(session.timingText).toMatch(/^\d+ ms: sap \d+, start \d+, settle \d+, wake \d+, other \d+ \(1 request\)$/);
  });

  test("Enter waits for its SAP answer when the page locks briefly before sending the key", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      document.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.stopImmediatePropagation();
        const w = window as unknown as { stuck: boolean; posted: string[] };
        w.stuck = true;
        setTimeout(() => { w.stuck = false; }, 80);
        setTimeout(async () => {
          w.posted.push("vkey/0");
          await fetch("/sap/bc/gui/sap/its/webgui/post", { method: "POST", body: JSON.stringify([{ post: "vkey/0" }]) });
          document.querySelector<HTMLInputElement>("#F1")!.value = "confirmed";
        }, 650);
      }, true);
    });
    expect(await act(session, { do: "key", key: "Enter" })).toBe("key Enter");
    expect(await look(session)).toContain('= "confirmed"');
    expect(await posted()).toEqual(["vkey/0"]);
  });

  test("a page busy with the key is waited for: its request leaves after it has drawn again", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { busyEnter: boolean }).busyEnter = true;
    });
    const r = await timed(() => act(session, { do: "key", key: 0 }));
    expect(r.note).toBe("key Enter");
    expect(session.started).toBe(true);
  });

  const posted = () => current().page.evaluate(() => (window as unknown as { posted: string[] }).posted);

  test("a step Web GUI holds in its event queue is waited for, never answered as nothing sent", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { queueMs: number }).queueMs = 290;
      (window as unknown as { makeQueue: () => void }).makeQueue();
    });
    for (let i = 0; i < 3; i++) {
      const r = await timed(() => act(session, { do: "key", key: 0, timing: true }));
      expect(r.note).toBe("key Enter");
      expect(session.started).toBe(true);
      // The request left 290 ms after the key: "start" is the wait for it, and the request is the step's (one the late
      // watch caught would count none). "start" counts from when the key was handed to the page, which can take 130 ms
      // on a loaded machine.
      expect(session.timing.posts).toBe(1);
      expect(session.timing.start).toBeGreaterThanOrEqual(100);
    }
    expect(await posted()).toEqual(["vkey/0", "vkey/0", "vkey/0"]);
  });

  test("Personas' 300 ms in the queue are left out for the server's input, not for the user's", async () => {
    const { page, session } = await open();
    await page.evaluate(() => (window as unknown as { makeQueue: () => void }).makeQueue());
    await act(session, { do: "key", key: 0 });
    const sentAfter = (prompt: boolean) =>
      page.evaluate(async (prompt) => {
        const w = window as unknown as { posted: string[]; UCF_System: { oLS: { oSemanticEventHandlerObject: { enqueueEvent(e: unknown): void; sapGuiMcpWatch: { prompt: number } } } } };
        const owner = w.UCF_System.oLS.oSemanticEventHandlerObject;
        // The time in which an input of the server's comes: now, or long past.
        owner.sapGuiMcpWatch.prompt = prompt ? Date.now() + 1000 : 0;
        const timer = window.setTimeout;
        w.posted.length = 0;
        owner.enqueueEvent({ sEvName: "Hotkey", post: "vkey/8" });
        const same = window.setTimeout === timer;
        await new Promise((r) => setTimeout(r, 100));
        const sent = w.posted.length;
        await new Promise((r) => setTimeout(r, 500));
        return { same, sent, then: w.posted.length };
      }, prompt);
    expect(await sentAfter(true)).toEqual({ same: true, sent: 1, then: 1 });
    expect(await sentAfter(false)).toEqual({ same: true, sent: 0, then: 1 });
  });

  test("the double-click gate holds up a double-click only", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { makeQueue: () => void }).makeQueue();
      const calls = (window as unknown as { UCF_JsUtil: { mDelayedCalls: Record<string, unknown> } }).UCF_JsUtil.mDelayedCalls;
      calls.g = { sMethodName: "openDelayedDoubleClickGate" };
      const w = window as unknown as { opened: number; clicked: number };
      document.getElementById("F1")!.addEventListener("dblclick", () => (w.clicked = Date.now()));
      setTimeout(() => {
        delete calls.g;
        w.opened = Date.now();
      }, 300);
    });
    await act(session, { do: "dblclick", id: "ctxtZ-ORDER" });
    expect(await page.evaluate(() => (window as unknown as { opened: number; clicked: number }).clicked - (window as unknown as { opened: number }).opened)).toBeGreaterThanOrEqual(0);
  });

  test("a value is put in at once; a field that takes keys only gets it key by key", async () => {
    const { page, session } = await open();
    await page.evaluate(() => ((document.getElementById("F1") as HTMLInputElement).value = "old"));
    const keys = () => page.evaluate(() => (window as unknown as { keys: string[] }).keys.splice(0).filter((k) => /^\d$/.test(k)).length);
    await act(session, { do: "set", id: "ctxtZ-ORDER", value: "4711" });
    expect(await page.locator("#F1").inputValue()).toBe("4711");
    expect(await keys()).toBe(0);
    await page.evaluate(() => {
      const f = document.getElementById("F1") as HTMLInputElement;
      f.addEventListener("beforeinput", (e) => (e as InputEvent).data && (e as InputEvent).data!.length > 1 && e.preventDefault());
    });
    await act(session, { do: "set", id: "ctxtZ-ORDER", value: "4812" });
    expect(await page.locator("#F1").inputValue()).toBe("4812");
    expect(await keys()).toBe(4);
  });

  // Live 2026-12-25 (ECC with SAP Screen Personas, the first command after a fresh logon): Web GUI showed its loading
  // sign while the command waited 300 ms in its queue, the page not locked. The sign was taken for the request: the
  // answer was "okcode /nSE16N" on SAP Easy Access, and the request left after it (5 of 9 fresh logons).
  const freshSign = async (drop = false) => {
    const { page, session } = await open();
    await page.evaluate((drop) => {
      (window as unknown as { makeQueue: () => void }).makeQueue();
      Object.assign(window, { signWhileQueued: true, dropQueued: drop, queueMs: 290 });
    }, drop);
    // The page was loaded seconds before the agent's first call, as after a logon: no traffic of its own is left.
    await page.waitForTimeout(400);
    return { page, session };
  };

  test("the loading sign on an unlocked page, the command still in the queue, is no request: the command's request is waited for", async () => {
    const { session } = await freshSign();
    const note = await act(session, { do: "okcode", value: "/nSE16N" });
    expect(note).toBe("okcode /nSE16N");
    // Answered once the request has left and SAP has answered, never before it.
    expect(await posted()).toEqual(["vkey/0"]);
    expect(session.started).toBe(true);
  });

  test("a key held in the queue under the loading sign is waited for, with the request its answer asks for", async () => {
    const { session } = await freshSign();
    expect(await act(session, { do: "key", key: 8 })).toBe("key F8");
    expect(await posted()).toEqual(["vkey/8", "action/rows"]);
    expect(session.started).toBe(true);
  });

  test("a command that never leaves the page is answered as not sent, also while the loading sign shows", async () => {
    const { session } = await freshSign(true);
    const note = await act(session, { do: "okcode", value: "/nSE16N" });
    expect(note).toStartWith("okcode /nSE16N\nNothing was sent to SAP");
    expect(await posted()).toEqual([]);
    expect(session.started).toBe(false);
  }, 20000);

  test("a command's late watch waits for a request, as Enter's does: only a request says it was sent", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { makeQueue: () => void }).makeQueue();
      Object.assign(window, { dropQueued: true });
    });
    const late = lateWatches(session);
    expect(await act(session, { do: "okcode", value: "/nSE16N" })).toStartWith("okcode /nSE16N\nNothing was sent to SAP");
    expect(late).toEqual([true]);
  }, 20000);

  test("with the queue watched, the step is over when the page is unlocked and the queue is empty: no 300 ms of quiet", async () => {
    const { page, session } = await open();
    await page.evaluate(() => (window as unknown as { makeQueue: () => void }).makeQueue());
    const settles: number[] = [];
    // A quiet period of 3 s, not 300 ms: a wait for it is told from the two looks that end the step, which take 300 ms
    // too on a loaded machine.
    inFront(session).baseQuietMs = 3000;
    for (let i = 0; i < 3; i++) {
      expect(await act(session, { do: "key", key: 0 })).toBe("key Enter");
      settles.push(session.timing.settle);
    }
    // It was the quiet period and more each time.
    expect(settles.sort((a, b) => a - b)[1]).toBeLessThan(1000);
  });

  test("with the queue watched, typing into a field waits for no quiet period", async () => {
    const { page, session } = await open();
    await page.evaluate(() => (window as unknown as { makeQueue: () => void }).makeQueue());
    // Right after an answer: the quiet since the last request is not waited for, nor the lead before it. Made 3 s and 2 s
    // here (300 and 100 ms in production): a wait for either is told from the two looks of a loaded machine.
    inFront(session).baseQuietMs = 3000;
    await act(session, { do: "key", key: 0 });
    session.leadMs = 2000;
    expect(await act(session, { do: "set", id: "ctxtZ-ORDER", value: "4990" })).toBe("set wnd[0]/usr/ctxtZ-ORDER");
    expect(await page.locator("#F1").inputValue()).toBe("4990");
    expect(session.timing.idle).toBeLessThan(1000);
    // Where the queue is not watched, the lead and the quiet period stay.
    const unwatched = (await open()).session;
    await act(unwatched, { do: "set", id: "ctxtZ-ORDER", value: "4990" });
    expect(unwatched.timing.idle).toBeGreaterThanOrEqual(100);
  });

  test("a second round trip the answer starts through the queue belongs to the step", async () => {
    const { page, session } = await open();
    await page.evaluate(() => (window as unknown as { makeQueue: () => void }).makeQueue());
    expect(await act(session, { do: "key", key: 8 })).toBe("key F8");
    // Both were sent, and the second one answered, when the action returned.
    expect(await posted()).toEqual(["vkey/8", "action/rows"]);
    expect(await page.evaluate(() => (window as unknown as { oLS: { bLocked(): boolean } }).oLS.bLocked())).toBe(false);
    expect(session.timing.posts).toBe(2);
  });

  test("with the queue watched, a key that puts nothing in it is answered as soon as the page has handled it", async () => {
    const { page, session } = await open();
    await page.evaluate(() => (window as unknown as { makeQueue: () => void }).makeQueue());
    // The guess of how long a request may take to leave, made 3 s here (450 ms in production): a wait for it is told
    // from the looks at the page, which take 300 ms on a loaded machine.
    inFront(session).leaveMs = 3000;
    const late = lateWatches(session);
    const r = await timed(() => act(session, { do: "key", key: 2 }));
    expect(r.note).toStartWith("key F2\nNothing was sent to SAP");
    // No guess of how long a request may take to leave: the queue is empty.
    expect(session.timing.start).toBeLessThan(1000);
    // The whole action, as for a key that sends nothing where the queue is not watched: under the 5 s it waited before,
    // with one late watch, the short one.
    expect(r.ms).toBeLessThan(SURE_START_MS);
    expect(late).toEqual([false]);
  });

  test("a request that leaves after the queue looked empty is not answered as 'nothing was sent'", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { makeQueue: () => void }).makeQueue();
      (window as unknown as { outsideQueue: boolean }).outsideQueue = true;
    });
    const note = await act(session, { do: "key", key: 0 });
    expect(note).toBe("key Enter");
    expect(await posted()).toEqual(["vkey/0"]);
    expect(session.started).toBe(true);
  });

  test("an event Lightspeed puts in the queue later (a scroll, 200 ms) is waited for too", async () => {
    const { page, session } = await open();
    await page.evaluate(() => (window as unknown as { makeQueue: () => void }).makeQueue());
    const r = await timed(() => act(session, { do: "key", key: 7 }));
    expect(r.note).toBe("key F7");
    expect(await posted()).toEqual(["action/scroll"]);
  });

  test("where the queue cannot be watched, a request that leaves 300 ms after the key is still waited for", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { lateEnter: boolean }).lateEnter = true;
    });
    for (let i = 0; i < 2; i++) expect(await act(session, { do: "key", key: 0 })).toBe("key Enter");
    expect(await posted()).toEqual(["vkey/0", "vkey/0"]);
  });

  test("a key that moves in the page is cheap and says that nothing went to SAP", async () => {
    const { page, session } = await open();
    await page.locator("#F1").focus();
    const late = lateWatches(session);
    const r = await timed(() => act(session, { do: "key", key: "Tab" }));
    expect(r.note).toBe("key Tab\n(A key that moves in the page: nothing was sent to SAP.)");
    // Cheap: no late watch for a request. The time is under the 5 s a key waited before (SURE_START_MS), not a speed:
    // 0.56 s alone, 0.73 s under load.
    expect(late).toEqual([]);
    expect(r.ms).toBeLessThan(SURE_START_MS);
  });

  test("Cancel (12, Escape or F12 by name) on the main window is its Cancel button", async () => {
    const { page, session } = await open();
    for (const key of [12, "Escape", "F12"]) {
      const note = await act(session, { do: "key", key });
      expect(note).toBe("key Escape (pressed wnd[0]/tbar[0]/btn[12])");
    }
    expect(await page.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual(["vkey/12", "vkey/12", "vkey/12"]);
  });

  test("Escape with a menu or a list open closes that only; the next Escape is Cancel (NEW-3)", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (document.getElementById("CTX") as HTMLElement).style.top = "100px";
    });
    expect(await act(session, { do: "key", key: 12 })).toBe("key Escape (closed the open menu; the screen under it is as it was, nothing was sent to SAP)");
    await page.evaluate(() => {
      (document.getElementById("LIST") as HTMLElement).style.display = "block";
    });
    await page.locator("#F1").focus();
    expect(await act(session, { do: "key", key: "Escape" })).toBe("key Escape (closed the open list; the screen under it is as it was, nothing was sent to SAP)");
    // The window's Cancel button was not pressed, and both are closed.
    expect(await posted()).toEqual([]);
    expect(await page.evaluate(() => [(document.getElementById("CTX") as HTMLElement).style.top, (document.getElementById("LIST") as HTMLElement).style.display])).toEqual(["-9999px", "none"]);
    expect(await act(session, { do: "key", key: 12 })).toBe("key Escape (pressed wnd[0]/tbar[0]/btn[12])");
    expect(await posted()).toEqual(["vkey/12"]);
  });

  test("the first double-click on a popup's list row only moves the cursor: it is made again", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (document.getElementById("P1") as HTMLElement).style.display = "block";
    });
    const note = await act(session, { do: "dblclick", id: "wnd[1]/usr/lbl[4,5]" });
    expect(note).toBe("double-clicked wnd[1]/usr/lbl[4,5] (twice: the first double-click only gave the list the cursor)");
    expect(await page.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual(["action/dblclick"]);
  });

  test("a session that ends during a step is said at once, not after the timeout", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { endOnEnter: boolean }).endOnEnter = true;
    });
    const t0 = Date.now();
    const e = await act(session, { do: "key", key: 0 }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ActionError);
    expect((e as Error).message).toStartWith('The SAP session in this tab has ended: the page says "Goodbye. You have been logged off."');
    // Not after the step's timeout (180 s): 0.1 s alone, 0.25 s under load.
    expect(Date.now() - t0).toBeLessThan(4000);
    // The next action and a look say so too, at once.
    expect(((await act(session, { do: "key", key: 0 }).catch((x: unknown) => x)) as Error).message).toContain("has ended");
    expect(await webguiView(session, { compact: true })).toContain("NOTE The SAP session in this tab has ended");
  });

  test("a look while a step still runs says the screen is from before it; an action after it waited is not run", async () => {
    const { page, session } = await open();
    await page.evaluate(() => {
      (window as unknown as { stuck: boolean }).stuck = true;
    });
    expect((await webguiView(session, { compact: true })).split("\n").at(-1)).toBe(STILL_WORKING);
    // The step ends 1.5 s later: the action that waited for it does nothing and says why.
    setTimeout(() => {
      void page.evaluate(() => {
        (window as unknown as { stuck: boolean }).stuck = false;
      });
    }, 1500);
    const e = await act(session, { do: "key", key: 0 }).catch((x: unknown) => x);
    expect((e as Error).message).toMatch(/^SAP was still working on the step before this one; it finished \d\.\d s later/);
    expect(await page.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual([]);
    expect(await webguiView(session, { compact: true })).not.toContain(STILL_WORKING);
  });
});

describe.skipIf(!exe)("waits of a Web GUI action: a tab in front", () => {
  // Not with the tests above, which draw many tabs at once. A tab in front may still draw late once on a loaded machine:
  // it must be taken for one in front within a few actions. Taken for one in the background, every action waits 2.5 s more.
  test("is not taken for a tab in the background", async () => {
    const { context, page } = await openTestPage();
    try {
      await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
      await page.goto(URL_);
      const session = new WebGuiSession(page.mainFrame());
      const slow: boolean[] = [];
      do {
        await act(session, { do: "key", key: "Tab" });
        slow.push(session.slow);
      } while (session.slow && slow.length < 6);
      expect(slow.at(-1)).toBe(false);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const refused of [false, true])
    test(`one Chrome draws slowly is asked for at full rate${refused ? "; refused, its long waits stay" : ", and its long waits are not needed"}`, async () => {
      const { context, page } = await openTestPage();
      try {
        await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
        await page.goto(URL_);
        const session = new WebGuiSession(page.mainFrame());
        // Slow as a tab in the background, until the screencast runs.
        session.framesSlow = async () => true;
        const real = context.newCDPSession.bind(context);
        let casts = 0;
        context.newCDPSession = async (p) => {
          const cdp = await real(p);
          const send = cdp.send.bind(cdp) as (m: string, a?: unknown) => Promise<unknown>;
          cdp.send = ((m: string, a?: unknown) => {
            if (m !== "Page.startScreencast") return send(m, a);
            casts++;
            return refused ? Promise.reject(new Error("not allowed")) : send(m, a);
          }) as typeof cdp.send;
          return cdp;
        };
        await act(session, { do: "key", key: "Tab" });
        expect(casts).toBe(1);
        if (refused) expect(session.slow).toBe(true);
        // A loaded machine can draw late once.
        for (let i = 0; i < 5 && !refused && session.slow; i++) await act(session, { do: "key", key: "Tab" });
        if (!refused) expect(session.slow).toBe(false);
      } finally {
        await context.close();
      }
    }, 60_000);
});

describe.skipIf(!exe)("a press on a tab that freezes after it sent its request", () => {
  // The button's handler sends the request, then the page draws for 4 s: the click's first try (3 s) times out though
  // the click went to SAP. It was clicked once more, and a Save was sent twice.
  const FROZEN = (event: "mousedown" | "click") => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20screen'}">Synthetic screen</div>
<div id="SAVE" title="Save (Ctrl+S)" lsdata="{0:'Save',19:'Ctrl+S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<script>
  window.oLS = { n: 0, bLocked: function () { return this.n > 0; } };
  document.getElementById('SAVE').addEventListener('${event}', function () {
    window.oLS.n++;
    fetch('/sap/bc/gui/sap/its/webgui/post', { method: 'POST', body: JSON.stringify([{ post: 'vkey/11/ses[0]' }]) }).then(function () { window.oLS.n--; });
    var t = Date.now(); while (Date.now() - t < 4000) {}
  });
</script></body></html>`;

  for (const event of ["mousedown", "click"] as const)
    test(`Save is sent once, when the page answers its ${event} late`, async () => {
      const { context, page } = await openTestPage();
      try {
        let posts = 0;
        await page.route("**/*", (r) => {
          if (r.request().method() !== "POST") return r.fulfill({ contentType: "text/html", body: FROZEN(event) });
          posts++;
          return r.fulfill({ contentType: "text/plain", body: "ok" });
        });
        await page.goto(URL_);
        expect(await act(new WebGuiSession(page.mainFrame()), { do: "press", id: "btn[11]" })).toStartWith("pressed wnd[0]/tbar[0]/btn[11]");
        expect(posts).toBe(1);
      } finally {
        await context.close();
      }
    }, 60_000);
});

describe("what an action that sends nothing says", () => {
  test("by kind of action", () => {
    expect(nothingSent({ do: "set", id: "x", value: "1" })).toBeUndefined();
    expect(nothingSent({ do: "combo", id: "x" })).toBeUndefined();
    expect(nothingSent({ do: "key", key: "ArrowDown" })).toContain("moves in the page");
    expect(nothingSent({ do: "key", key: "Shift+Tab" })).toContain("moves in the page");
    expect(nothingSent({ do: "key", key: 81 })).toContain("this key does nothing on this screen");
    expect(nothingSent({ do: "press", id: "btn[8]" })).toContain("Nothing was sent to SAP for this action");
    // A radio button or a checkbox posts nothing until the next step: that is said as the normal case, not as a failure.
    expect(nothingSent({ do: "select", id: "radPVBALL" })).toBe("(Set in the page: SAP gets it with the next Enter or key.)");
    expect(nothingSent({ do: "select", id: "wnd[0]/usr/radPVBALL" })).toContain("SAP gets it with the next Enter");
    expect(nothingSent({ do: "check", id: "chkFLAG", value: true })).toContain("SAP gets it with the next Enter");
    expect(nothingSent({ do: "select", id: "tabpT\\02" })).toContain("Nothing was sent to SAP for this action");
    // A table control row selected (MM02's "Select View(s)"): kept in the page too, sent with the next Enter.
    expect(nothingSent({ do: "select", id: "tblSAPLMGMMTC_VIEW", row: 12 })).toBe("(Set in the page: SAP gets it with the next Enter or key.)");
    // A dropdown entry chosen (VA02's delivery block): the same.
    expect(nothingSent({ do: "combo", id: "cmbVBAK-LIFSK", key: "01" })).toBe("(Set in the page: SAP gets it with the next Enter or key.)");
    expect(nothingSent({ do: "combo", id: "cmbVBAK-LIFSK" })).toBeUndefined();
  });
  test("F12 by name is Cancel, sent as Escape like key 12", () => {
    expect([vkey("F12"), vkey("f12"), vkey(12)]).toEqual(["Escape", "Escape", "Escape"]);
  });
  test("the page after a logoff is an end; Web GUI and the logon page are not", () => {
    // extractEnded runs in the page; here it is checked on a stand-in document.
    const run = (html: string, title = "") => {
      const doc = new DOMParserStandIn(html, title);
      return doc.run(extractEnded);
    };
    expect(run("<p>Goodbye. You have been logged off.</p>")).toBe("Goodbye. You have been logged off.");
    expect(run("<p>Logged off</p><input id='ToolbarOkCode'>")).toBe("");
    expect(run("<p>Log off</p><input type='password'>")).toBe("");
    expect(run("<p>Order 4990</p>")).toBe("");
  });
});

/** Runs a page function against a tiny document stand-in (no browser): querySelector by the few selectors it uses. */
class DOMParserStandIn {
  constructor(
    private html: string,
    private title: string,
  ) {}
  run(f: () => string): string {
    const html = this.html;
    const text = html.replace(/<[^>]+>/g, " ");
    const doc = {
      title: this.title,
      body: { innerText: text },
      querySelector: (sel: string) => {
        if (sel.includes("ToolbarOkCode") && html.includes("ToolbarOkCode")) return {};
        if (sel.includes("password") && html.includes("password")) return {};
        if (sel.includes("wnd[") && html.includes("wnd[")) return {};
        return null;
      },
    };
    const g = globalThis as unknown as { document?: unknown };
    const before = g.document;
    g.document = doc;
    try {
      return f();
    } finally {
      g.document = before;
    }
  }
}

describe("an action SAP did not get, once the page is read again (Astra's review, 2026-11-23)", () => {
  const HEAD = "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host";
  const MAIN = ['WINDOW wnd[0]  "Synthetic"', 'wnd[0]/usr/ctxtZF-VBELN  field  Delivery = ""  (edit)'];
  const FILLED = ['WINDOW wnd[0]  "Synthetic"', 'wnd[0]/usr/ctxtZF-VBELN  field  Delivery = "80000001"  (edit)'];
  const HITS = ['WINDOW wnd[1]  "Delivery (1)  1 Entry found"', "wnd[1]/usr/cntlGRID  grid  1 rows"];
  test("a value help that closed and filled its field: done in the page, not 'nothing was sent'", () => {
    const out = inPageOutcome([HEAD, ...MAIN, ...HITS].join("\n"), [HEAD, ...FILLED].join("\n"));
    expect(out).toBe("(Done in the page: the popup closed. SAP gets what it set with the next Enter or key.)");
  });
  test("a page that changed with no popup closed", () => {
    expect(inPageOutcome([HEAD, ...MAIN].join("\n"), [HEAD, ...FILLED].join("\n"))).toBe("(Done in the page: SAP gets it with the next Enter or key.)");
  });
  test("a page that did not change keeps 'nothing was sent'", () => {
    const v = [HEAD, ...MAIN].join("\n");
    expect(inPageOutcome(v, v)).toBeUndefined();
    expect(inPageOutcome(v, "")).toBeUndefined();
  });
});

describe("wake() busy-before-action guard", () => {
  const fakePage = () => ({
    on: () => {},
    isClosed: () => false,
    setDefaultTimeout: () => {},
    context: () => ({ newCDPSession: async () => { throw new Error("no cdp"); } }),
    bringToFront: async () => {},
  });
  // Each test has a fake page of its own and waits a real second on it: the two run at once.
  const { test, current } = concurrentTests(fakePage, () => {});

  test("a slow initial state check that is never locked does not throw 'SAP was still working'", async () => {
    const page = current();
    const frame = {
      page: () => page,
      evaluate: async (_fn: unknown, arg?: unknown) => {
        if (arg !== undefined) {
          await Bun.sleep(1050);
          return { busy: false, locked: false, queue: "idle", calm: true };
        }
        return false;
      },
    };
    const session = new WebGuiSession(frame as unknown as Frame);
    await expect(session.wake()).resolves.toBeUndefined();
  });

  test("a step that stays locked for 1 s and then clears still throws 'SAP was still working'", async () => {
    const page = current();
    let unlockedAt = 0;
    const frame = {
      page: () => page,
      evaluate: async (fn: unknown, arg?: unknown) => {
        if (arg !== undefined) {
          unlockedAt = Date.now() + 1050;
          return { busy: true, locked: true, queue: "idle", calm: false };
        }
        if (String(fn).includes("bLocked")) return Date.now() < unlockedAt;
        return false;
      },
    };
    const session = new WebGuiSession(frame as unknown as Frame);
    await expect(session.wake()).rejects.toThrow(/^SAP was still working on the step before this one; it finished \d\.\d s later/);
  });
});
