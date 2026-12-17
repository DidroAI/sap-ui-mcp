/**
 * Fiori idle on UI5's real autowaiter (SAP-205): the wait that ends with the launchpad's activity timer still waits
 * for what that timer's second used to cover and UI5 does not count: a poll until ready (timers set again by
 * themselves), a timer chained to one of the same delay, ResizeHandler's call back on IntervalTrigger's tick, an
 * interval. A press that starts nothing ends well before the second.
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
<body class="sapUiBody"><div id="t1">Status: open</div><button id="go" style="width:120px;height:40px">Go</button>
<script>
sap.ui.getCore().attachInit(function () {
  sap.ui.require(["sap/ui/test/RecordReplay", "sap/base/Log", "sap/ui/core/ResizeHandler"], function (RR, Log, RH) {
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
    await p.route("https://flp.test/**", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
  });
  afterAll(async () => {
    await context?.close();
  });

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
    const t0 = Date.now();
    const note = await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, diagnose: true });
    return { note, ms: Date.now() - t0, text: await p.evaluate(() => document.getElementById("t1")?.textContent) };
  }

  test("a press that starts nothing: idle well before the activity timer's second", async () => {
    const r = await run("");
    expect(r.note).toContain("the launchpad's activity timer alone, not waited for");
    expect(r.ms).toBeLessThan(800);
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
});
