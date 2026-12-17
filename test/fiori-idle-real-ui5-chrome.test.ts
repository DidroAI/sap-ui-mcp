/**
 * Fiori idle on UI5's real autowaiter (SAP-205): the wait that ends with the launchpad's activity timer still waits
 * for what that timer's second used to cover and UI5 does not count: a poll until ready (timers set again by
 * themselves), a timer chained to one of the same delay, ResizeHandler's call back on IntervalTrigger's tick, an
 * interval. A press that opens a dialog and is done ends well before the second; a press after which the page shows
 * nothing waits for it, as the page may not have reacted yet.
 *
 * FIN-08 (Manage Journal Entries, Reverse; the 0.8.1 check after SAP-205): the dialog a press opens, or the button a
 * combo's change handler enables, came after the wait had ended, through work the wait did not see in time (a request,
 * IntervalTrigger's ticks). Those steps are here with a real sap.m.Dialog, sap.m.Select and sap.m.Button.
 *
 * Loads OpenUI5 from a CDN, so it runs only when asked:
 *
 *   SAP_TEST_CHROME=/path/to/chrome SAP_TEST_UI5_CDN=https://sdk.openui5.org/1.120.30 bun test test/fiori-idle-real-ui5-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { ui5Idle } from "../src/fiori/ui5.js";
import { openTestPage } from "./shared-chrome.js";

const CDN = process.env.SAP_TEST_UI5_CDN ?? "";

/** sap.m, RecordReplay, a ResizeHandler on #box, and the SessionHandler's activity timer as sap.ushell 1.120 ships it. */
const HTML = `<!doctype html><title>x</title>
<script id="sap-ui-bootstrap" src="${CDN}/resources/sap-ui-core.js" data-sap-ui-libs="sap.m" data-sap-ui-async="true" data-sap-ui-compatVersion="edge"></script>
<body class="sapUiBody"><div id="t1">Status: open</div><button id="go" style="width:120px;height:40px">Go</button><div id="content"></div>
<script>
sap.ui.getCore().attachInit(function () {
  sap.ui.require(["sap/ui/test/RecordReplay", "sap/base/Log", "sap/ui/core/ResizeHandler", "sap/ui/core/IntervalTrigger", "sap/m/Dialog", "sap/m/Select", "sap/m/Button", "sap/ui/core/Item", "sap/m/Text"], function (RR, Log, RH, IT, Dialog, Select, Button, Item) {
    // The launchpad keeps IntervalTrigger running (ResizeHandler, popups): its chain began long before any action. Work
    // that UI5 does on its ticks (a re-layout, a popup that follows its anchor) is a listener of that chain: here one
    // that runs window.later.fn on its n-th tick from now.
    IT.addListener(function () { if (window.later && --window.later.n === 0) { var f = window.later.fn; window.later = null; f(); } });
    window.openDialog = function () {
      new Dialog("dlg", { title: "Reverse", content: [new sap.m.Text({ text: "Reverse the journal entry?" })] }).open();
    };
    // A dropdown and a button of the page (the dialog's, in FIN-08): OK is enabled by the dropdown's change handler.
    var ok = new Button("ok", { text: "OK", enabled: false });
    var sel = new Select("reason", { items: [new Item({ key: "01", text: "Wrong posting" }), new Item({ key: "02", text: "Other" })], change: function () { window.onCombo(); } });
    sel.placeAt("content");
    ok.placeAt("content");
    window.onCombo = function () {};
    // As the driver chooses an entry: through the control's API, no mouse, no key.
    window.combo = function (key) { var it = sel.getItems().filter(function (x) { return x.getKey() === key; })[0]; sel.setSelectedItem(it); sel.fireChange({ selectedItem: it }); };
    window.okEnabled = function () { var b = sap.ui.getCore().byId("ok"); return !!b && b.getEnabled() && !!b.getDomRef() && !b.getDomRef().classList.contains("sapMBtnDisabled"); };
    var box = document.createElement("div"); box.id = "box"; box.style.width = "100px"; box.style.height = "10px"; document.body.appendChild(box);
    RH.register(box, function (e) { if (e.size.width > 150) document.getElementById("t1").textContent = "Status: wide"; });
    function SessionHandler() {
      var that = this;
      this.putTimestampInStorage = function (t) { localStorage.setItem("state.key_-lastActivityTime", JSON.stringify(t)); };
      this._getCurrentDate = function () { return new Date(); };
      this.userActivityHandler = function () {
        if (this.oUserActivityTimer !== undefined) { return; }
        this.oUserActivityTimer = setTimeout(function () {
          Log.debug("SessionHandler.userActivityHandler :: Timed time stamp update", "", "SessionHandler");
          that.putTimestampInStorage(that._getCurrentDate());
          that.oUserActivityTimer = undefined;
        }, 1000);
      };
    }
    var sh = new SessionHandler();
    sh.putTimestampInStorage(sh._getCurrentDate());
    ["mousedown", "mousemove", "keyup", "touchstart"].forEach(function (e) { document.addEventListener(e, sh.userActivityHandler.bind(sh)); });
    window.onPress = function () {};
    document.getElementById("go").addEventListener("click", function () { window.onPress(); });
    window.ready = true;
  });
});
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME || !CDN)("Fiori idle on UI5's real autowaiter (SAP-205)", () => {
  let context: BrowserContext;
  let p: Page;
  beforeAll(async () => {
    ({ context, page: p } = await openTestPage());
    await p.route("https://flp.test/**", (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === "/slow") return new Promise<void>((done) => setTimeout(() => void r.fulfill({ body: "ok" }).then(done, done), Number(u.searchParams.get("ms") ?? 500)));
      return r.fulfill({ contentType: "text/html", body: HTML });
    });
  });
  afterAll(async () => {
    await context?.close();
  });

  const wait = async () => {
    const t0 = Date.now();
    const note = await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, diagnose: true });
    return { note, ms: Date.now() - t0 };
  };
  const autowaiterWaits = () => p.evaluate(() => (window as unknown as { sap: { ui: { require: (n: string) => { hasToWait: () => boolean } } } }).sap.ui.require("sap/ui/test/autowaiter/_autoWaiter").hasToWait());
  const dialogOpen = () => p.evaluate(() => !!(window as unknown as { sap: { ui: { getCore: () => { byId: (id: string) => { isOpen?: () => boolean } | undefined } } } }).sap.ui.getCore().byId("dlg")?.isOpen?.());
  const okEnabled = () => p.evaluate(() => (window as unknown as { okEnabled: () => boolean }).okEnabled());

  /** A fresh page, waited on once as the driver does before each act; then Go pressed and waited on. */
  async function run(onPress: string) {
    await p.goto("about:blank");
    await p.goto("https://flp.test/x");
    await p.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, { timeout: 60_000 });
    await p.waitForTimeout(1200);
    await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    await p.waitForTimeout(400);
    await p.evaluate((src) => ((window as unknown as { onPress: () => void }).onPress = new Function(src) as () => void), onPress);
    await p.click("#go");
    const r = await wait();
    return { ...r, text: await p.evaluate(() => document.getElementById("t1")?.textContent) };
  }

  test("a press that opens a dialog and is done: idle before the activity timer's second", async () => {
    const r = await run("window.openDialog();");
    expect(r.note).toContain("the launchpad's activity timer alone, not waited for");
    expect(r.ms).toBeLessThan(900);
    expect(await dialogOpen()).toBe(true);
  }, 90_000);

  test("a press after which the page shows nothing: the activity timer is waited for", async () => {
    const r = await run("");
    expect(r.ms).toBeGreaterThanOrEqual(900);
    expect(await autowaiterWaits()).toBe(false);
  }, 90_000);

  const cases: [string, string, string][] = [
    ["a timer of 300 ms chained to one of 300 ms", `setTimeout(() => setTimeout(() => { document.getElementById("t1").textContent = "Status: two"; }, 300), 300);`, "Status: two"],
    ["a poll until ready", `let n = 0; (function check() { if (++n < 6) setTimeout(check, 100); else document.getElementById("t1").textContent = "Status: polled"; })();`, "Status: polled"],
    ["a size change ResizeHandler calls back on", `document.getElementById("box").style.width = "300px";`, "Status: wide"],
    ["an interval", `let k = 0; const h = setInterval(() => { if (++k === 3) { clearInterval(h); document.getElementById("t1").textContent = "Status: ticked"; } }, 150);`, "Status: ticked"],
    ["one timer of 800 ms", `setTimeout(() => { document.getElementById("t1").textContent = "Status: one"; }, 800);`, "Status: one"],
  ];
  for (const [name, src, text] of cases)
    test(`${name}: waited for, the change read`, async () => {
      expect((await run(src)).text).toBe(text);
    }, 90_000);

  test("FIN-08: a press whose dialog opens on the third tick of IntervalTrigger's running chain, nothing the wait sees before: the dialog is read open", async () => {
    await run(`window.later = { n: 3, fn: window.openDialog };`);
    expect(await dialogOpen()).toBe(true);
  }, 90_000);

  test("FIN-08: a press whose dialog opens after a fetch: the dialog is read open", async () => {
    await run(`fetch("/slow?ms=500").then(() => window.openDialog());`);
    expect(await dialogOpen()).toBe(true);
  }, 90_000);

  /**
   * FIN-08's steps: Reverse drew something and was done (its wait ends early; the activity timer still runs), then a
   * combo through the Select's API whose change handler does `onCombo`; waited for.
   */
  async function pressThenCombo(onCombo: string, key: string) {
    const first = await run(`document.getElementById("t1").textContent = "Status: dialog"; setTimeout(() => { document.getElementById("t1").textContent = "Status: dialog open"; }, 50);`);
    expect(first.ms).toBeLessThan(900);
    expect(await autowaiterWaits()).toBe(true);
    await p.evaluate((src) => ((window as unknown as { onCombo: () => void }).onCombo = new Function(src) as () => void), onCombo);
    await p.evaluate((k) => (window as unknown as { combo: (k: string) => void }).combo(k), key);
    return wait();
  }

  test("FIN-08: a combo that chooses the entry already chosen: its wait is not over before the page had 350 ms after it, or the activity timer's end", async () => {
    const r = await pressThenCombo("", "01");
    expect(r.note).toMatch(/^idle \(waitForUI5, /);
    // Ended on the activity timer alone only once the Select drew itself again and 350 ms passed; else when it fired.
    if (await autowaiterWaits()) expect(r.ms).toBeGreaterThanOrEqual(350);
  }, 90_000);

  test("FIN-08: a combo whose change handler enables OK on the second tick of IntervalTrigger's running chain: OK is read enabled", async () => {
    await pressThenCombo(`window.later = { n: 2, fn: () => sap.ui.getCore().byId("ok").setEnabled(true) };`, "01");
    expect(await okEnabled()).toBe(true);
  }, 90_000);

  test("FIN-08: a combo whose change handler enables OK after a request, on the chain's next tick: OK is read enabled", async () => {
    await pressThenCombo(`const x = new XMLHttpRequest(); x.open("GET", "/slow?ms=300"); x.onload = () => { window.later = { n: 1, fn: () => sap.ui.getCore().byId("ok").setEnabled(true) }; }; x.send();`, "02");
    expect(await okEnabled()).toBe(true);
  }, 90_000);

  test("FIN-08: a combo whose change handler enables OK after a fetch: OK is read enabled", async () => {
    await pressThenCombo(`fetch("/slow?ms=300").then(() => sap.ui.getCore().byId("ok").setEnabled(true));`, "02");
    expect(await okEnabled()).toBe(true);
  }, 90_000);
});
