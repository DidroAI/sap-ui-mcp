/**
 * SAP_WRITE_SYSTEMS (#301) in a browser: the writes a review of the first version found running on a system the list
 * leaves out, now refused. A launchpad on a listed system with a BSP app of another host, a hub app on a system alias,
 * an open whose target mapping saves on another host, and a Web GUI status message that looks like a system. Two-way:
 * the same writes run with the list naming that system. Synthetic hosts only.
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/guard/write-systems-browser.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv, policyOn, unlistedWriteSystem } from "../../src/guard/guard.js";
import type { Surface } from "../../src/core/types.js";
import { FioriDriver } from "../../src/surfaces/fiori/driver.js";
import { createServer } from "../../src/mcp/server.js";
import { sharedChrome } from "../helpers/shared-chrome.js";
import { sessionOf } from "../../src/surfaces/fiori/session.js";

const exe = process.env.SAP_TEST_CHROME;

/** A launchpad on SBX/100 (its logon system says so) that shows a BSP app served by another host (PRD). */
const LAUNCHPAD = `<!doctype html><html><head><title>Launchpad</title><script>
window.sap = { ui: { version: "1.120.0", getCore: function () { return {}; } },
  ushell: { Container: { getLogonSystem: function () { return { getName: function () { return "SBX"; }, getClient: function () { return "100"; } }; } } } };
</script></head><body><iframe src="http://prd.test/sap/bc/bsp/sap/zcrm/main.htm" style="width:600px;height:300px"></iframe></body></html>`;
/** A BSP page (HTMLB, Lightspeed): Enter submits its form to PRD. */
const BSP = `<!doctype html><html><body><div lsdata="{0:'x'}"><input id="F1" lsdata="{0:'x'}"><button id="SAVE" lsdata="{0:'Save'}">Save</button></div>
<script>document.addEventListener('keydown', function (e) { if (e.key === 'Enter') { window.top.postMessage('PRD-SUBMIT', '*'); fetch('/sap/bc/bsp/sap/zcrm/save', { method: 'POST' }); } });</script></body></html>`;

describe.skipIf(!exe)("an app the server does not read (BSP) inside a launchpad on a listed system", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  const posts: string[] = [];
  beforeAll(async () => {
    browser = await sharedChrome();
    context = await browser.newContext();
    page = await context.newPage();
    await page.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (r.request().method() === "POST") posts.push(`${u.host}${u.pathname}`);
      return r.fulfill({ contentType: "text/html", body: u.host === "prd.test" ? BSP : LAUNCHPAD });
    });
    await page.goto("http://sbx.test/sap/bc/ui2/flp?sap-client=100");
    const inner = page.frames().find((f) => f.url().includes("prd.test"));
    await inner?.waitForSelector("#F1");
    await inner?.focus("#F1");
  });
  afterAll(async () => {
    await context?.close().catch(() => {});
  });

  test("Enter with the focus in the PRD frame: judged a write, refused under the list; it runs when the list names PRD's origin", async () => {
    const d = new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
    d.readsInner = true;
    const info = await d.refresh();
    const listed = policyFromEnv({ SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" });
    // The launchpad names SBX/100, and the PRD frame, which the server does not read, is judged by its origin.
    expect([info.system, info.client, info.inner]).toEqual(["SBX", "100", [{ origin: "http://prd.test", unread: true }]]);
    expect(unlistedWriteSystem(listed, info)).toBe("http://prd.test (a page the server does not read), which the app in this launchpad tab runs on");
    const onSession = policyOn(listed, info);
    const enter = normalizeAction({ do: "key", key: "Enter" });
    const a = await d.assess(enter, { writes: onSession.write });
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain("a frame this server does not read");
    // Refused as under SAP_WRITE=off; with PRD's origin in the list it runs.
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), enter, a).run).toBe(false);
    expect(decide(onSession, enter, a).run).toBe(false);
    expect(decide(policyOn(policyFromEnv({ SAP_WRITE_SYSTEMS: "SBX/100,origin:http://prd.test" }), info), enter, a).run).toBe(true);
  }, 60_000);

  test("through sap_act: the Enter is refused and handed over, and the BSP app on prd.test posts nothing", async () => {
    const d = new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1", system: "SBX", client: "100", url: "http://sbx.test/sap/bc/ui2/flp" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
    // As the registry opens it: the write list has the driver read the apps in its frames.
    const surface: Surface = { name: "fiori", discover: async () => [d.info], open: async () => d, doctor: async () => [] };
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" }), surfaces: [surface], pollMs: 5, busyWaitMs: 500 });
    const client = new Client({ name: "test", version: "0" });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(x), client.connect(y)]);
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    await call("sap_sessions");
    const inner = page.frames().find((f) => f.url().includes("prd.test"));
    await inner?.focus("#F1");
    posts.length = 0;
    const r = await call("sap_act", { session: "chrome:T1", do: "key", key: "Enter" });
    await new Promise((res) => setTimeout(res, 300));
    expect(r.error).toBe(true);
    expect(r.text).toStartWith("Refused: this action may write to SAP");
    expect(r.text).toContain("writes are off on http://prd.test (a page the server does not read)");
    expect(posts).toEqual([]);
  }, 60_000);
});

describe("a hub launchpad: a UI5 app that targets another back end by sap-system", () => {
  test("judged by the alias too: not listed, as no entry can name an alias", () => {
    const info = sessionOf({ id: "T1", title: "Manage Sales Orders", url: "https://fes.example.com/sap/bc/ui2/flp?sap-client=100#SalesOrder-manage?sap-system=PRD" }, 1, { ui5: true, launchpad: true, title: "Manage Sales Orders", sources: {}, system: "FES", client: "100", intent: "SalesOrder-manage" }, undefined, undefined, [], true);
    expect(unlistedWriteSystem(policyFromEnv({ SAP_WRITE_SYSTEMS: "FES/100" }), info)).toBe("the system alias PRD (sap-system), which no entry can name, which the app in this launchpad tab runs on");
  });
});

/** A launchpad on SBX/100 whose target mapping for #SalesOrder-display starts VA02 with a save on prd.test. */
const HUB = `<!doctype html><html><head><title>Launchpad</title><script>
window.sap = { ui: { version: "1.120.0", getCore: function () { return {}; } },
  ushell: { Container: {
    getLogonSystem: function () { return { getName: function () { return "SBX"; }, getClient: function () { return "100"; } }; },
    getServiceAsync: function (name) {
      if (name === "ClientSideTargetResolution") return Promise.resolve({ resolveHashFragment: function () { return Promise.resolve({ url: "https://prd.test/sap/bc/gui/sap/its/webgui?sap-client=100&~transaction=*VA02%20VBAK-VBELN%3D4711%3BDYNP_OKCODE%3DSICH" }); } });
      if (name === "Navigation") return Promise.resolve({ isNavigationSupported: function (l) { return Promise.resolve(l.map(function () { return { supported: true }; })); } });
      return Promise.resolve({});
    } } } };
</script></head><body>Home</body></html>`;

describe.skipIf(!exe)("an open whose target mapping writes on another back end", () => {
  let context: BrowserContext;
  afterAll(async () => {
    await context?.close().catch(() => {});
  });
  test("rated a write (the address it resolves to saves on prd.test), and refused there although the launchpad names SBX/100", async () => {
    const browser = await sharedChrome();
    context = await browser.newContext();
    const page = await context.newPage();
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: HUB }));
    await page.goto("http://sbx.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
    const d = new FioriDriver({ id: "T2", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T2", surface: "fiori", where: "Chrome tab 2" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
    d.readsInner = true;
    const info = await d.refresh();
    const listed = policyFromEnv({ SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" });
    const onSession = policyOn(listed, info);
    expect([info.system, info.client, onSession.write]).toEqual(["SBX", "100", "on"]);
    const open = normalizeAction({ do: "open", app: "#SalesOrder-display" });
    const a = await d.assess(open, { writes: onSession.write });
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain("prd.test");
    expect(a.writesTo).toEqual({ origin: "https://prd.test" });
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), open, a).run).toBe(false);
    const r = decide(onSession, open, a);
    expect(r.run).toBe(false);
    expect(!r.run && r.refused).toContain("Writes are off on https://prd.test (SAP names no system there), where this action goes. SAP_WRITE_SYSTEMS allows writes only on SBX/100");
    // Without the list, writes on: it runs, as before.
    expect(decide(policyFromEnv({ SAP_WRITE: "on" }), open, a).run).toBe(true);
  }, 60_000);
});

/** S/4HANA 2025 Web GUI (no system information items): the system is read from the status bar, not from its message. */
const S4_WEBGUI = `<!doctype html><html><body><div id="cuaheader" lsdata="{1:'Change\\x20Sales\\x20Order'}">Change Sales Order</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT'}">
<div id="msgarea"><span id="wnd[0]/sbar_msg" ct="TV">Material SBX (100) does not exist</span><span ct="TV">PRD (100)</span></div></body></html>`;

describe.skipIf(!exe)("Web GUI facts read from the status bar", () => {
  let context: BrowserContext;
  afterAll(async () => {
    await context?.close().catch(() => {});
  });
  test("a message text that looks like 'SID (client)' is not taken for the system", async () => {
    const { webguiSystemInFrame } = await import("../../src/surfaces/webgui/index.js");
    const browser = await sharedChrome();
    context = await browser.newContext();
    const page = await context.newPage();
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: S4_WEBGUI }));
    await page.goto("http://prd.test/sap/bc/gui/sap/its/webgui");
    const id = await webguiSystemInFrame(page.mainFrame());
    expect(id).toEqual({ system: "PRD", client: "100" });
  }, 60_000);
});
