/**
 * Other apps' frames inside the launchpad, in Chromium (SAP_TEST_CHROME); the pages are made up: a Web GUI app read and
 * scrolled by id, a key for Web GUI that lands in its frame wherever the focus was, and a frame drawn with Lightspeed
 * that is not Web GUI (BSP), which the server does not read.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/launchpad-frames-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Frame, Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { fastWebGuiFrame, openTestPage, sharedChrome } from "../../helpers/shared-chrome.js";
import { outOfReach, unreadFrameNote } from "../../../src/surfaces/fiori/frames.js";

const exe = process.env.SAP_TEST_CHROME;
const off = policyFromEnv({ SAP_WRITE: "off" });

// ---- A Web GUI app inside the launchpad, read by id (bench 2026-12-07: 16 "No control ... inside the launchpad"
// answers on P2P-01, O2C-01, O2C-07, O2C-08). sap_look with an id, rows and cols goes to the Web GUI reader of
// the frame, as in a Web GUI tab; an id neither the launchpad nor the frame has is refused with the frame's
// closest ids. In Chrome (SAP_TEST_CHROME); the pages are made up.

const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const T = "wnd[0]/usr/tblZVIEWS";

/** A Web GUI screen with a table control of 30 rows, 5 drawn, and a stand-in for its scrollbar object. */
const WEBGUI_TABLE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Select\\x20views'}">Select views</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tbl1" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['MSICHTAUSW-DYTXT','ZX-MAT'],${sid(T, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${T}/colMSICHTAUSW-DYTXT`, "GuiTableColumn")}}">View</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${T}/colZX-MAT`, "GuiTableColumn")}}">Material</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="tbl1-vscroll" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:26,3:5,6:'tbl1',10:30}">&nbsp;</div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'MM03'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPLMGMM/0070'}"></div>
<script>
  window.first = 0;
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw(first) {
    window.first = first;
    var rows = '';
    for (var i = 0; i < 5; i++) {
      var n = first + i;
      rows += '<tr><td subct="SC" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="0" class="urSTSC"><div class="urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon">&nbsp;</div></td>'
        + '<td><span class="lsField lsField--table lsField--readonly"><input readonly value="View ' + n + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/txtMSICHTAUSW-DYTXT[0,' + i + ']', 'GuiTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table"><input value="M-' + n + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/ctxtZX-MAT[1,' + i + ']', 'GuiCTextField') + '}"></span></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    document.getElementById('tbl1-vscroll').setAttribute('lsdata', "{0:" + (first + 1) + ",1:26,3:5,6:'tbl1',10:30}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 26; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; draw(n - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tbl1-vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(0);
  // Enter is a step: one POST to SAP.
  window.posted = [];
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    window.posted.push('vkey/0');
    fetch(location.pathname + '/post', { method: 'POST', body: JSON.stringify([{ post: 'vkey/0/ses[0]' }]) });
  });
</script>
</body></html>`;

describe.skipIf(!exe)("Fiori: a Web GUI app inside the launchpad, read by id", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let d: FioriDriver;
  beforeAll(async () => {
    browser = await sharedChrome();
    context = await browser.newContext({ viewport: { width: 1200, height: 1400 } });
    page = await context.newPage();
    await page.route("**/*", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: new URL(r.request().url()).pathname.startsWith("/sap/bc/gui/sap/its/webgui") ? WEBGUI_TABLE : `<!doctype html><html><body><iframe src="/sap/bc/gui/sap/its/webgui" style="width:1100px;height:1200px"></iframe></body></html>`,
      }),
    );
    await page.goto("http://sap.test/sap/bc/ui2/flp");
    const inner = page.frames().find((f) => f.url().includes("/its/webgui"));
    await inner?.waitForSelector("#ROWS tr");
    if (inner) fastWebGuiFrame(inner);
    d = new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  });
  afterAll(async () => {
    await context?.close().catch(() => {});
  });

  test("a table control of the frame, by its short id: its rows, scrolled to", async () => {
    const out = (await d.look({ compact: true, id: "tblZVIEWS", rows: { from: 10, to: 12 } })).split("\n");
    expect(out.some((l) => /^ {2}row 10: View=View 10/.test(l))).toBe(true);
    expect(out.some((l) => /^ {2}row 12: View=View 12/.test(l))).toBe(true);
    expect(out.some((l) => /^ {2}row 13/.test(l))).toBe(false);
    expect(out.join("\n")).not.toContain("No control");
  }, 30_000);

  test("a table control of the frame, whole, and with columns", async () => {
    expect(await d.look({ compact: true, id: "tblZVIEWS" })).toContain("tblZVIEWS  table");
    const cols = await d.look({ compact: true, id: "tblZVIEWS", rows: { from: 0, to: 1 }, cols: ["Material"] });
    expect(cols).toContain("Material=M-0");
    expect(cols).not.toContain("View=View 0");
  }, 30_000);

  test("an id neither the launchpad nor the frame has: refused with the frame's closest ids", async () => {
    const e = await d.look({ compact: true, id: "tblZVIEW" }).then(
      () => "",
      (x: Error) => x.message,
    );
    expect(e).toStartWith('No control "tblZVIEW" on this screen (closest: tblZVIEWS');
  }, 30_000);

  test("a scroll by id goes to the frame and is a read under SAP_WRITE=off", async () => {
    const action = normalizeAction({ do: "scroll", id: "tblZVIEWS", to: 5 });
    const a = await d.assess(action);
    expect(decide(off, action, a).run).toBe(true);
    expect(await d.act(action)).toContain("rows 5 to 9 of 30");
  }, 30_000);

  test("the frame's last act stayed in the page, or reached SAP: said by the driver as the frame's session knows it (SAP-144)", async () => {
    await d.act(normalizeAction({ do: "key", key: "Tab" }));
    expect(d.stayedInPage()).toBe(true);
    const inner = page.frames().find((f) => f.url().includes("/its/webgui"));
    await d.act(normalizeAction({ do: "key", key: "Enter" }));
    expect(await inner?.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual(["vkey/0"]);
    expect(d.stayedInPage()).toBe(false);
  }, 30_000);
});

// ---- In a launchpad that shows a Web GUI app beside another frame, the Fiori driver judges a key on the Web GUI screen
// and lets Web GUI press it (src/surfaces/fiori/driver.ts toWebgui). That is right only if the key lands in the Web GUI frame
// even when the focus was elsewhere: WebGuiSession.pressKey focuses its frame first. Two same-origin iframes in
// Chromium, synthetic pages.

describe.skipIf(!exe)("Fiori: a key for Web GUI lands in the Web GUI frame wherever the focus was", () => {
  let context: BrowserContext;
  let page: Page;
  let webgui: Frame;
  let other: Frame;
  const got = async (f: Frame) => f.evaluate(() => (window as unknown as { got: string }).got);

  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => {
      const top = new URL(r.request().url()).pathname === "/";
      const body = top
        ? `<!doctype html><iframe name="wg" src="/webgui"></iframe><iframe name="wda" src="/webdynpro"></iframe>`
        : `<!doctype html><input id="i"><script>window.got = ""; document.addEventListener("keydown", (e) => (window.got += e.key));</script>`;
      return r.fulfill({ contentType: "text/html", body });
    });
    await page.goto("https://host.test/");
    await page.waitForFunction(() => document.querySelectorAll("iframe").length === 2);
    webgui = page.frame({ name: "wg" }) as Frame;
    other = page.frame({ name: "wda" }) as Frame;
    await webgui.waitForFunction(() => "got" in window);
    await other.waitForFunction(() => "got" in window);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the focus clicked into the other frame: pressKey still types in Web GUI", async () => {
    await other.click("#i");
    expect(await other.evaluate(() => document.hasFocus())).toBe(true);
    await webguiSessionOf(webgui).pressKey("x");
    expect(await got(webgui)).toBe("x");
    expect(await got(other)).toBe("");
  });

  test("the focus moved there by the page itself: the same", async () => {
    await other.evaluate(() => {
      window.focus();
      (document.getElementById("i") as HTMLElement).focus();
    });
    await webguiSessionOf(webgui).pressKey("y");
    expect(await got(webgui)).toBe("xy");
    expect(await got(other)).toBe("");
  });
});

// ---- SAP-10: frames in the launchpad that are not UI5 and not SAP GUI for HTML. Lightspeed ([lsdata]) is drawn by Web
// Dynpro, BSP (HTMLB) and others, not only by Web GUI: a frame with [lsdata] alone was taken for Web GUI, and keys
// with the focus in it were judged by the Web GUI judge, which found no SAP GUI screen there. Now such a frame is
// one the server does not read, and every key but Tab and Shift+Tab with the focus in it is a write. In Chrome
// (SAP_TEST_CHROME); the pages are made up.

/** A BSP page drawn with Lightspeed (HTMLB): [lsdata], no Web GUI system information, no command field. */
const BSP = `<!doctype html><html><body><div lsdata="{0:'x'}"><input id="F1" lsdata="{0:'x'}"><button id="SAVE" lsdata="{0:'Save'}">Save</button></div></body></html>`;
/** A Web GUI page: [lsdata] and its command field. */
const WEBGUI = `<!doctype html><html><body><div id="cuaheader" lsdata="{1:'Synthetic'}">Synthetic</div><input id="ToolbarOkCode" lsdata="{0:'FREETEXT'}"></body></html>`;

describe.skipIf(!exe)("Fiori: a frame drawn with Lightspeed that is not SAP GUI for HTML", () => {
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
    browser = await sharedChrome();
  });
  afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => {});
  });

  async function launchpad(path: string, body: string): Promise<Page> {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await page.route("**/*", (r) =>
      r.fulfill({ contentType: "text/html", body: new URL(r.request().url()).pathname === path ? body : `<!doctype html><html><body><iframe src="${path}" style="width:600px;height:300px"></iframe></body></html>` }),
    );
    await page.goto("http://sap.test/sap/bc/ui2/flp");
    const inner = page.frames().find((f) => f.url().includes(path));
    await inner?.waitForSelector("#F1, #ToolbarOkCode");
    await inner?.focus("#F1, #ToolbarOkCode");
    return page;
  }
  const driver = (page: Page) => new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });

  test("a BSP frame with the focus in it: Enter, Escape and the arrows are refused under writes off; Tab runs", async () => {
    const d = driver(await launchpad("/sap/bc/bsp/sap/zsynthetic/main.htm", BSP));
    for (const key of ["Enter", "Escape", "ArrowDown", "Space"]) {
      const action = normalizeAction({ do: "key", key });
      const a = await d.assess(action);
      expect([key, a.risk, decide(off, action, a).run]).toEqual([key, "commit", false]);
      expect(a.reason).toContain("a frame this server does not read");
    }
    expect((await d.assess(normalizeAction({ do: "key", key: "Tab" }))).risk).toBe("read");
  }, 30_000);

  test("a Web GUI frame (Lightspeed with its command field) is still judged as Web GUI", async () => {
    const d = driver(await launchpad("/sap/bc/gui/sap/its/webgui", WEBGUI));
    const a = await d.assess(normalizeAction({ do: "key", key: "Enter" })).catch((e: Error) => ({ risk: "error", reason: e.message }));
    expect(a.reason).not.toContain("a frame this server does not read");
  }, 30_000);
});

// ---- #368: a frame the server does not read was not in the view at all (an SAP Analytics Cloud story in the
// launchpad), so the screen looked complete without it. A look names its site. The pages are made up.

describe("Fiori: is a frame that does not answer out of reach (#368)", () => {
  const frame = (url: string, around: string | null, readable = true, own = true) =>
    ({ page: () => ({ context: () => ({ newCDPSession: async () => (own ? { detach: async () => {} } : Promise.reject(new Error("This frame does not have a separate CDP session"))) }) }), url: () => url, parentFrame: () => (around === null ? null : { url: () => around }), frameElement: async () => ({ evaluate: async () => ({ closed: !readable, sandbox: false }) }) }) as unknown as Parameters<typeof outOfReach>[0];
  const FLP = "https://flp.test/sap/bc/ui2/flp";

  test("no address, or its old one, while the page around it cannot read it: yes", async () => {
    expect(await outOfReach(frame("", FLP, false))).toBe(true);
    expect(await outOfReach(frame("https://flp.test/start", FLP, false))).toBe(true);
    expect(await outOfReach(frame("about:blank", FLP, false))).toBe(true);
    // Another site's, with no connection of its own any more.
    expect(await outOfReach(frame("https://other.test/app", FLP, false, false))).toBe(true);
  });

  test("the top frame, a slow frame of the same site, and one of another site with its address: no, they are waited for", async () => {
    expect(await outOfReach(frame("", null))).toBe(false);
    // No address yet: its server has not answered.
    expect(await outOfReach(frame("", FLP))).toBe(false);
    expect(await outOfReach(frame("https://flp.test/app", FLP))).toBe(false);
    expect(await outOfReach(frame("about:blank", FLP))).toBe(false);
    expect(await outOfReach(frame("https://other.test/app", FLP, false))).toBe(false);
  });
});

/** A Web GUI screen with a frame of its own, as an HTML viewer has. */
const VIEWER_SCREEN = WEBGUI.replace("</body>", `<iframe srcdoc="<p>Help</p>" style="width:500px;height:300px"></iframe><iframe src="http://help.test/" style="width:500px;height:300px"></iframe></body>`);

describe.skipIf(!exe)("Fiori: a frame that is not read is named in the view (#368)", () => {
  const contexts: BrowserContext[] = [];
  afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => {});
  });

  async function view(body: string, slowMs = 0): Promise<string> {
    const { context, page } = await openTestPage();
    contexts.push(context);
    await page.route("**/*", async (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === "/ui5") await new Promise((done) => setTimeout(done, slowMs));
      if (u.pathname.includes("/its/webgui")) return r.fulfill({ contentType: "text/html", body: VIEWER_SCREEN });
      const html = u.pathname === "/ui5" ? "<script>sap={ui:{getCore(){return {}}}}</script>" : u.host === "flp.test" ? body : `<button>Export</button><iframe src="http://inner.test/x" style="width:300px;height:200px"></iframe>`;
      return r.fulfill({ contentType: "text/html", body: `<!doctype html><html><body>${html}</body></html>` });
    });
    await page.goto("http://flp.test/sap/bc/ui2/flp", { waitUntil: slowMs ? "commit" : "load" });
    if (slowMs) await page.waitForSelector("iframe");
    const d = new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
    return d.look({ compact: true });
  }

  test("its origin only, once, without the address or the frames inside it", async () => {
    const out = await view(`<iframe src="http://story.test/s?token=secret" style="width:600px;height:300px"></iframe>`);
    expect(out.split("\n").filter((l) => l.startsWith("NOTE a frame"))).toEqual([unreadFrameNote("http://story.test", "page")]);
    expect(out).not.toContain("secret");
  }, 30_000);

  test("not SAP Companion's tour, a transparent frame, or one off the page", async () => {
    const at = (style: string) => `<iframe src="http://a.test/" style="width:600px;height:300px;${style}"></iframe>`;
    expect(await view(`<div class="help4-control-lightbox">${at("")}</div>${at("opacity:0")}${at("position:absolute;left:-9999px")}`)).not.toContain("NOTE a frame");
  }, 30_000);

  test("not a hidden frame, a tiny one, or one that runs SAPUI5", async () => {
    const out = await view(`<iframe src="http://a.test/" style="display:none"></iframe><iframe src="http://b.test/" style="width:1px;height:1px"></iframe><iframe src="http://c.test/ui5" style="width:600px;height:300px"></iframe>`);
    expect(out).not.toContain("NOTE a frame");
  }, 30_000);

  for (const site of ["http://flp.test", "http://c.test"])
    test(`an app whose server takes 4 s to answer (${site}) is waited for, not called out of reach`, async () => {
      const t0 = Date.now();
      const out = await view(`<iframe src="${site}/ui5" style="width:600px;height:300px"></iframe>`, 4000);
      expect(out).not.toContain("NOTE a frame");
      expect(Date.now() - t0).toBeGreaterThan(3500);
    }, 30_000);

  test("not the HTML viewer of a Web GUI app: Web GUI's reader reads it", async () => {
    const out = await view(`<iframe src="/sap/bc/gui/sap/its/webgui" style="width:900px;height:600px"></iframe>`);
    expect(out).toContain("WEBGUI FRAME");
    expect(out).not.toContain("NOTE a frame");
  }, 30_000);
});
