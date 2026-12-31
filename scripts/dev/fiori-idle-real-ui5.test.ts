/**
 * Fiori idle on UI5's real autowaiter (SAP-205): the wait for a press waits for the launchpad's activity timer, and
 * with it for what UI5 does not count: a poll until ready (timers set again by themselves), a timer chained to one of
 * the same delay, ResizeHandler's call back on IntervalTrigger's tick, an interval.
 *
 * FIN-08 (Manage Journal Entries, Reverse; the 0.8.1 check after SAP-205): the dialog a press opens came after a wait
 * cut short on the activity timer had ended, through work the wait did not see (IntervalTrigger's ticks, a request).
 * Those steps are here with a real sap.m.Dialog, sap.m.Select and sap.m.Button.
 *
 * Development only: it loads OpenUI5 from a CDN, so no CI job runs it; test/surfaces/fiori/idle-activity-chrome.test.ts runs the
 * same waits on a stand-in for UI5's autowaiter. Run it when the wait for UI5 changes:
 *
 *   SAP_TEST_CHROME=/path/to/chrome SAP_TEST_UI5_CDN=https://sdk.openui5.org/1.120.30 bun test ./scripts/dev/fiori-idle-real-ui5.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { openTestPage } from "../../test/helpers/shared-chrome.js";
import { ui5Idle } from "../../src/surfaces/fiori/page/idle.js";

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

  test("a press that opens a dialog and is done: the activity timer is waited for, the dialog read open", async () => {
    const r = await run("window.openDialog();");
    expect(r.ms).toBeGreaterThanOrEqual(900);
    expect(await autowaiterWaits()).toBe(false);
    expect(await dialogOpen()).toBe(true);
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

  const later: [string, string][] = [
    ["a request answered, then the dialog on the third tick", `const x = new XMLHttpRequest(); x.open("GET", "/slow?ms=100"); x.onload = () => { window.later = { n: 3, fn: window.openDialog }; }; x.send();`],
    ["an interim change 60 ms later, then the dialog on the fourth tick", `setTimeout(() => { document.getElementById("t1").textContent = "Status: checking"; }, 60); window.later = { n: 4, fn: window.openDialog };`],
    ["a fetch answered, then the dialog on the third tick", `fetch("/slow?ms=100").then(() => { window.later = { n: 3, fn: window.openDialog }; });`],
  ];
  for (const [name, src] of later)
    test(`FIN-08: a press, ${name}: the dialog is read open`, async () => {
      await run(src);
      expect(await dialogOpen()).toBe(true);
    }, 90_000);

  // FIN-08 live, 2026-12-18 (UI5 1.136 launchpad): the press started no activity timer (one set by an earlier move was
  // running, so the SessionHandler set none), and Reverse re-read the attachment count 0.7 to 1.1 s after the press,
  // through work the autowaiter does not see, then redrew the page behind its dialog.
  test("FIN-08 live: a press that starts no activity timer, its dialog at once, a request on IntervalTrigger's 4th tick whose answer redraws the page: the wait ends after it", async () => {
    await p.goto("about:blank");
    await p.goto("https://flp.test/x");
    await p.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, { timeout: 60_000 });
    await p.waitForTimeout(1200);
    await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    await p.evaluate(() => {
      (window as unknown as { onPress: () => void }).onPress = () => {
        (window as unknown as { openDialog: () => void }).openDialog();
        (window as unknown as { later: unknown }).later = {
          n: 4,
          fn: () => {
            const x = new XMLHttpRequest();
            x.open("GET", "/slow?ms=100");
            x.onload = () => void ((document.getElementById("t1") as HTMLElement).textContent = "Status: attachments 0");
            x.send();
          },
        };
      };
    });
    await p.mouse.move(400, 300);
    await p.mouse.move(410, 310);
    await p.waitForTimeout(700);
    await p.click("#go");
    const r = await wait();
    expect(r.ms).toBeGreaterThanOrEqual(850);
    expect(await dialogOpen()).toBe(true);
    expect(await p.evaluate(() => document.getElementById("t1")?.textContent)).toBe("Status: attachments 0");
  }, 90_000);

  // A look's wait asks UI5 at once (ui5Idle's atOnce, 0.9.0): the real autowaiter, asked with no 100 ms before it.
  /** A fresh page, waited on once (RecordReplay comes in), left alone; then `before` runs in it and a look's wait is made. */
  async function lookWait(before: () => Promise<unknown> = async () => {}) {
    await p.goto("about:blank");
    await p.goto("https://flp.test/x");
    await p.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, { timeout: 60_000 });
    await p.waitForTimeout(1200);
    await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    await p.waitForTimeout(1600);
    await before();
    const note = await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, diagnose: true, atOnce: true });
    return { note, ms: Number(/, (\d+) ms\)/.exec(note)?.[1] ?? Number.NaN) };
  }

  test("a look's wait on a page with nothing to do: UI5's autowaiter says idle at once", async () => {
    const r = await lookWait();
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeLessThan(90);
  }, 90_000);

  test("a look's wait while a timer of the app runs (300 ms): waited for, its change read", async () => {
    await lookWait(() => p.evaluate(() => void setTimeout(() => ((document.getElementById("t1") as HTMLElement).textContent = "Status: loaded"), 300)));
    expect(await p.evaluate(() => document.getElementById("t1")?.textContent)).toBe("Status: loaded");
  }, 90_000);

  test("a look's wait while a dialog the app opened by itself is still opening: read open", async () => {
    await lookWait(() => p.evaluate(() => (window as unknown as { openDialog: () => void }).openDialog()));
    expect(await dialogOpen()).toBe(true);
    expect(await autowaiterWaits()).toBe(false);
  }, 90_000);

  test("a look's wait while a request of the page is open: waited for", async () => {
    await lookWait(() =>
      p.evaluate(() => {
        const x = new XMLHttpRequest();
        // Asynchronous by its third argument, as UI5's models and jQuery open theirs: UI5's autowaiter counts no other.
        x.open("GET", "/slow?ms=400", true);
        x.onload = () => ((document.getElementById("t1") as HTMLElement).textContent = "Status: answered");
        x.send();
      }),
    );
    expect(await p.evaluate(() => document.getElementById("t1")?.textContent)).toBe("Status: answered");
  }, 90_000);

  test("FIN-08: a look's wait right after a person's press whose dialog opens on IntervalTrigger's third tick: held, the dialog read open", async () => {
    await lookWait(async () => {
      await p.evaluate(() => ((window as unknown as { onPress: () => void }).onPress = () => void ((window as unknown as { later: unknown }).later = { n: 3, fn: (window as unknown as { openDialog: () => void }).openDialog })));
      await p.click("#go");
    });
    expect(await dialogOpen()).toBe(true);
  }, 90_000);

  // Review of #343: for how long the hold after an action alone kept the wait going (ui5Idle's sayHeld; a press's
  // address is watched that much less), on UI5's real autowaiter.
  /** A press on a fresh page whose activity timer `timer` (started by the press, or running since a move 700 ms before); its wait asked with sayHeld. */
  async function pressHeld(onPress: string, timer: "starts" | "runs") {
    await p.goto("about:blank");
    await p.goto("https://flp.test/x");
    await p.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, { timeout: 60_000 });
    await p.waitForTimeout(1200);
    await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    await p.evaluate((src) => ((window as unknown as { onPress: () => void }).onPress = new Function(src) as () => void), onPress);
    if (timer === "runs") {
      await p.mouse.move(400, 300);
      await p.mouse.move(410, 310);
      await p.waitForTimeout(700);
    } else await p.waitForTimeout(400);
    await p.click("#go");
    const note = await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, sayHeld: true });
    return { note, held: Number(/ \[held (\d+) ms\]/.exec(note)?.[1] ?? 0), text: await p.evaluate(() => document.getElementById("t1")?.textContent) };
  }

  test("a press that starts no activity timer and does nothing more: UI5 idle through most of the hold, held 300 ms and more", async () => {
    const r = await pressHeld("", "runs");
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\) \[held \d+ ms\]$/);
    expect(r.held).toBeGreaterThanOrEqual(300);
  }, 90_000);

  test("a press that starts the activity timer (1 s): held from the timer's end to the hold's", async () => {
    const r = await pressHeld("", "starts");
    expect(r.held).toBeGreaterThanOrEqual(200);
    expect(r.held).toBeLessThan(700);
  }, 90_000);

  test("a press whose request ends 1.9 s after it: work ended the wait, nothing held", async () => {
    const r = await pressHeld(`const x = new XMLHttpRequest(); x.open("GET", "/slow?ms=1900", true); x.onload = () => { document.getElementById("t1").textContent = "Status: answered"; }; x.send();`, "runs");
    expect(r.text).toBe("Status: answered");
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
  }, 90_000);

  /** FIN-08's steps: Reverse drew something and was done, then a combo through the Select's API whose change handler does `onCombo`; waited for. */
  async function pressThenCombo(onCombo: string, key: string) {
    const first = await run(`document.getElementById("t1").textContent = "Status: dialog"; setTimeout(() => { document.getElementById("t1").textContent = "Status: dialog open"; }, 50);`);
    expect(first.ms).toBeGreaterThanOrEqual(900);
    expect(await autowaiterWaits()).toBe(false);
    await p.evaluate((src) => ((window as unknown as { onCombo: () => void }).onCombo = new Function(src) as () => void), onCombo);
    await p.evaluate((k) => (window as unknown as { combo: (k: string) => void }).combo(k), key);
    return wait();
  }

  // UI5 waits for fetch from 1.120 on; before, a combo (no mouse, so no activity timer) whose work runs in a fetch was
  // read early as it was before SAP-205.
  const minor = Number(/\/1\.(\d+)\./.exec(CDN)?.[1] ?? 0);
  test.skipIf(minor < 120)("FIN-08: a combo whose change handler enables OK after a fetch: OK is read enabled", async () => {
    await pressThenCombo(`fetch("/slow?ms=300").then(() => sap.ui.getCore().byId("ok").setEnabled(true));`, "02");
    expect(await okEnabled()).toBe(true);
  }, 90_000);
});
