/**
 * A second Web GUI tab for the same logon (sap_act with newSession). The driver opens Web GUI's clean entry URL
 * and verifies that the child shows the same system, client and user (in a browser: SAP_TEST_CHROME); the server
 * runs the navigation queued for the child only while the child is still that logon (fakes, no browser).
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { chromium } from "playwright-core";
import { disconnectChrome } from "../../../src/surfaces/browser/chrome.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { createServer } from "../../../src/mcp/server.js";
import { notFromHere, webguiSurface } from "../../../src/surfaces/webgui/index.js";
import { devToolsActivePort } from "../../helpers/devtools-port.js";
import { FakeSurface, type FakeSession } from "../../helpers/fakes.js";

test.skipIf(!process.env.SAP_TEST_CHROME)("Web GUI opens the clean entry URL and verifies the child without a visible command field", async () => {
  const html = ["SYSTEM:ABC", "CLIENT:100", "USER:TEST"].map(entry => {
    const [key, value] = entry.split(":");
    return `<span id="sysInfoAreaMenuItemSAPITS_MBAR_${key}" lsdata="{13:'${value}'}"></span>`;
  }).join("");
  let response = html;
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(response, { headers: { "content-type": "text/html" } }) });
  const dir = await mkdtemp(join(tmpdir(), "webgui-session-"));
  try {
    const context = await chromium.launchPersistentContext(dir, {
      executablePath: process.env.SAP_TEST_CHROME!, args: ["--remote-debugging-port=0"],
    });
    try {
      const source = context.pages()[0]!;
      await source.goto(new URL("/sap(state)/bc/gui/sap/its/webgui?sap-language=DE&~transaction=VA02", site.url).href);
      const { port } = await devToolsActivePort(dir);
      const surface = webguiSurface({ SAP_CHROME_CDP: `http://127.0.0.1:${port}` });
      const [info] = await surface.discover();
      const driver = await surface.open(info!);
      const opened = await driver.openWebGuiTab!();
      expect(opened.verified).toBe(true);
      expect(opened.id).not.toBe(info!.id);
      expect(context.pages()[1]?.url()).toBe(new URL("/sap/bc/gui/sap/its/webgui?sap-client=100&sap-language=DE", site.url).href);

      response = html.replace("TEST", "OTHER");
      const otherUser = await driver.openWebGuiTab!();
      expect(otherUser.verified).toBe(false);
      expect(otherUser.id).not.toBe(opened.id);
      // Even if the cached attachment has an identity, do not open from a screen that no longer shows one.
      await source.locator("#sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM").evaluate(el => el.remove());
      const err = await driver.openWebGuiTab!().then(
        () => "",
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      expect(err).toStartWith("No second tab was opened: the tab is still waiting for SAP, so its system cannot be read: wait and look again (sap_look), or ask the user.");
      expect(context.pages()).toHaveLength(3);
    } finally {
      await disconnectChrome();
      await context.close();
    }
  } finally {
    site.stop(true);
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
}, 20_000);

describe("the source tab does not show its logon: the answer names what is missing and the next step (M5, 2026-12-22)", () => {
  const source: SessionInfo = { id: "chrome:1", surface: "webgui", where: "tab", system: "AAA", client: "100", user: "TEST" };
  const facts = { webgui: true, system: "AAA", client: "100", user: "TEST", transaction: "VA03", title: "Display", program: "SAPMV45A", language: "EN", logon: false };
  test("the same logon: nothing to say, the tab opens", () => {
    expect(notFromHere(facts, source)).toBeUndefined();
    expect(notFromHere({ ...facts, user: "test" }, source)).toBeUndefined();
  });
  test("SAP still working (no system, client or program in the header): wait and look again, or ask the user", () => {
    const why = notFromHere({ ...facts, system: "", client: "", program: "" }, source);
    expect(why).toBe("the tab is still waiting for SAP, so its system and client cannot be read: wait and look again (sap_look), or ask the user");
  });
  test("a header that names a program but no client: that fact, and the same next step", () => {
    expect(notFromHere({ ...facts, client: "" }, source)).toBe("the tab's screen does not show its client: wait and look again (sap_look), or ask the user");
  });
  test("SAP's logon page, no Web GUI screen, another logon: each said with what to do", () => {
    expect(notFromHere({ ...facts, logon: true }, source)).toContain("shows SAP's logon page: the user logs on there first");
    expect(notFromHere(undefined, source)).toContain("shows no Web GUI screen now");
    expect(notFromHere({ ...facts, client: "200" }, source)).toBe("the tab shows AAA/200 now, not AAA/100 as sap_sessions listed it: call sap_sessions and name the session to open it from");
    expect(notFromHere({ ...facts, user: "OTHER" }, source)).toBe("the tab shows user OTHER now, not TEST as sap_sessions listed it: call sap_sessions and name the session to open it from");
  });
});

describe("the navigation queued for the new tab: refused unless the tab is still the same logon", () => {
  const logon = { system: "AAA", client: "100", user: "TEST", url: "https://a.example.invalid/sap/bc/gui/sap/its/webgui" };

  async function open(configure: (s: FakeSession) => void, write: "on" | "off" = "off") {
    const surface = new FakeSurface("webgui");
    surface.add({ ...logon, id: "source" }, { openWebGuiTab: async () => {
      const child = surface.add({ ...logon, id: "child", transaction: "VA03" });
      configure(child);
      return { id: "child", verified: true };
    } });
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: write }), structured: true });
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = await client.callTool({ name: "sap_act", arguments: { session: "source", newSession: "VA03" } });
      return { result, actions: surface.acts() };
    } finally {
      await client.close();
      await server.close();
    }
  }

  const changes: Partial<SessionInfo>[] = [
    { surface: "fiori" }, { system: "BBB" }, { client: "200" }, { user: "SECOND" }, { url: "https://b.example.invalid" },
  ];
  for (const change of changes) {
    test("changing verified tab " + Object.keys(change)[0] + " refuses queued navigation", async () => {
      const { result, actions } = await open(child => Object.assign(child.info, change));
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ sessionOpen: { source: "source", child: "child", outcome: "needs_attention" } });
      expect(actions).toEqual([]);
    });
  }

  test("redirect during assessment stops the navigation", async () => {
    const { result, actions } = await open(child => {
      child.assess = () => {
        child.info.url = "https://b.example.invalid";
        return { risk: "navigate", reason: "open" };
      };
    });
    expect(result.isError).toBe(true);
    expect(actions).toEqual([]);
  });

  test("redirect after dispatch cannot be reported as opening the requested transaction", async () => {
    const { result, actions } = await open(child => { child.onAct = () => { child.info.client = "200"; }; });
    expect(actions).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({ sessionOpen: { outcome: "needs_attention" } });
  });

  test("a refused navigation never reports an already-matching transaction as opened", async () => {
    const { result, actions } = await open(child => { child.assess = () => ({ risk: "commit", reason: "may write" }); });
    expect(actions).toEqual([]);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ sessionOpen: { outcome: "needs_attention" } });
  });

  test("with writes on, a redirect before the navigation runs still refuses it: another origin is never acted on", async () => {
    const { result, actions } = await open(child => {
      child.assess = () => {
        child.info.url = "https://b.example.invalid";
        return { risk: "commit", reason: "may write" };
      };
    }, "on");
    expect(actions).toEqual([]);
    expect(result.structuredContent).toMatchObject({ sessionOpen: { outcome: "needs_attention" } });
  });
});
