/**
 * The real extension in a real Chromium, with two copies of the server, as the Claude desktop app runs them
 * (one per chat and agent panel, each with its relay on its own port; issue #314). The extension connects to
 * both; a chat on either copy lists the SAP tabs; a tab belongs to one copy at a time, and the other is told
 * which copy holds it; Reconnect connects to both again; a copy that stops and starts again leaves the other
 * working.
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { elsewhereHint } from "../../../../src/surfaces/browser/extension/index.js";
import type { ExtensionRelay } from "../../../../src/surfaces/browser/extension/relay.js";
import { ExtensionInChromium, WEBGUI } from "../../../helpers/extension-in-chromium.js";

/** Chrome for Testing or Chromium: see test/helpers/extension-in-chromium.ts. */
const exe = process.env.SAP_TEST_CHROME;
/** The extension pages' chrome.* API, as the tests call it from the panel page. */
declare const chrome: { runtime: { sendMessage(m: unknown): Promise<any> } };

/** Waits until `f` holds, for `ms` at most. */
async function until(f: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error(`still not so after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** A server's Playwright on a relay, as a chat's copy of the server connects it. */
const connect = (relay: ExtensionRelay): Promise<Browser> => chromium.connectOverCDP(relay.cdpUrl, { noDefaults: true, isLocal: true, timeout: 20_000 });

/** The pages of the made-up SAP's app a server's Playwright has. */
const appPages = (pw: Browser): Page[] => pw.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed() && p.url().includes(`${WEBGUI}/app`));

describe.skipIf(!exe)("the extension in Chromium: two copies of the server (#314)", () => {
  const sap = new ExtensionInChromium({ copies: 2 });
  let a: ExtensionRelay;
  let b: ExtensionRelay;
  const open: Browser[] = [];
  const pwOn = async (relay: ExtensionRelay): Promise<Browser> => {
    const pw = await connect(relay);
    open.push(pw);
    return pw;
  };
  /** What the side panel's worker says of the copies it is connected to. */
  const copies = async (): Promise<{ port: number; tabs: number }[]> => (await sap.panel.evaluate(() => chrome.runtime.sendMessage({ cmd: "state" }))).copies;

  beforeAll(async () => {
    await sap.start();
    // Both relays get the extension, with no click: prepare() waits for each.
    await sap.prepare("Fake ECC");
    [a, b] = sap.relays as [ExtensionRelay, ExtensionRelay];
  }, 60_000);

  afterAll(async () => {
    for (const pw of open) await pw.close().catch(() => {});
    await sap.close();
  });

  test("the extension connects to both copies, and the side panel lists them", async () => {
    expect(a.extensionInfo().connected).toBe(true);
    expect(b.extensionInfo().connected).toBe(true);
    expect((await copies()).map((c) => c.port).sort()).toEqual([a.port, b.port].sort());
    // Settings shows each copy on its own line, with its port.
    await sap.panel.reload();
    await sap.panel.click("#settings-open");
    await until(async () => {
      const about = (await sap.panel.textContent("#about")) ?? "";
      return about.includes(String(a.port)) && about.includes(String(b.port));
    }, 10_000);
    // The relays of this test name no agent: one agent, connected twice.
    expect(await sap.panel.textContent("#agent-line")).toContain("connected twice now: each works in its own tabs.");
    await sap.panel.click("#back");
  }, 30_000);

  test("a chat on either copy lists the tabs, one copy at a time per tab; the other is told which copy holds it", async () => {
    // Copy A logs on: the tab is A's to take first, though copy B's Playwright is connected and takes every new tab.
    const pwB = await pwOn(b);
    const logon = await a.logon("Fake ECC");
    expect(logon.state).toBe("logged_on");
    await new Promise((r) => setTimeout(r, 1500));
    expect(appPages(pwB)).toEqual([]);
    const elsewhere = b.extensionInfo().elsewhere;
    expect(elsewhere).toEqual({ tabs: 1, ports: [a.port] });
    expect(elsewhereHint(b.extensionInfo())).toContain(`held by another copy of sap-ui-automation (port ${a.port})`);
    // Copy A's chat lists it, and drives it.
    const pwA = await pwOn(a);
    await until(() => appPages(pwA).length === 1);
    const pageA = appPages(pwA)[0]!;
    expect(await pageA.evaluate(() => document.title)).toBe("SAP Easy Access");
    expect((await copies()).find((c) => c.port === a.port)?.tabs).toBe(1);
    // Copy A's Playwright goes (the chat's copy let go of its tabs): the tab is offered to copy B, which takes it.
    await pwA.close();
    await until(() => appPages(pwB).length === 1);
    expect(await appPages(pwB)[0]!.evaluate(() => document.title)).toBe("SAP Easy Access");
    expect(b.extensionInfo().elsewhere).toBeUndefined();
    // Now copy A is refused, and told that B holds it; nothing it sends reaches the tab.
    const pwA2 = await pwOn(a);
    await new Promise((r) => setTimeout(r, 1000));
    expect(appPages(pwA2)).toEqual([]);
    expect(a.extensionInfo().elsewhere).toEqual({ tabs: 1, ports: [b.port] });
    // A window B's page opens (an /o session) is B's too, though copy A, which hears of new tabs first, takes every new tab.
    await appPages(pwB)[0]!.evaluate((u) => void window.open(u, "_blank"), `${sap.origins[0]}${WEBGUI}/app?second`);
    await until(() => appPages(pwB).length === 2);
    await new Promise((r) => setTimeout(r, 1000));
    expect(appPages(pwA2)).toEqual([]);
    const second = (await sap.chromeTabs()).find((t) => t.url?.includes("?second"))!;
    await sap.panel.evaluate((id) => (globalThis as any).chrome.tabs.remove(id), second.id);
    await until(() => appPages(pwB).length === 1);
    await pwA2.close();
  }, 60_000);

  test("Reconnect in the side panel connects to both copies again", async () => {
    const pwB = open.find((pw) => pw.isConnected() && appPages(pw).length)!;
    expect(pwB).toBeDefined();
    await sap.panel.evaluate(() => chrome.runtime.sendMessage({ cmd: "reconnect" }));
    // Both relays saw the extension go (B's Playwright with it), and both have it again.
    await until(() => !pwB.isConnected());
    await until(() => a.extensionInfo().connected && b.extensionInfo().connected);
    await until(async () => (await copies()).length === 2);
    // A chat on B lists the tab again.
    const again = await pwOn(b);
    await until(() => appPages(again).length === 1);
  }, 60_000);

  test("a copy that stops and starts again leaves the other working", async () => {
    const pwB = open.at(-1)!;
    const page = appPages(pwB)[0]!;
    // Copy A stops: B goes on in its tab.
    const port = a.port;
    await a.close();
    await until(async () => (await copies()).length === 1);
    expect(await page.evaluate(() => document.title)).toBe("SAP Easy Access");
    expect(b.extensionInfo().connected).toBe(true);
    // Copy A starts again on its port: the extension finds it within its next look (10 s) and connects.
    const a2 = await sap.startRelay(port);
    sap.relays[0] = a2;
    expect(await a2.waitForExtension(30_000)).toBe(true);
    expect(await page.evaluate(() => document.title)).toBe("SAP Easy Access");
    // Copy B stops in turn: its tab goes to A, whose chat lists it.
    await b.close();
    const pwA = await pwOn(a2);
    await until(() => appPages(pwA).length === 1);
    expect(await appPages(pwA)[0]!.evaluate(() => document.title)).toBe("SAP Easy Access");
    a = a2;
  }, 90_000);
});
