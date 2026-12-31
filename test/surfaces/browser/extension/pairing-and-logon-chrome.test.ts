/**
 * The real extension in a real Chromium, from its first start to a logged-on tab, against made-up SAP systems: it pairs
 * through its helper (no code copied), systems are registered in its side panel, the server lists them and asks it to
 * log on, SAP asks about the user's other logons, and a tab that comes back to SAP's logon page (a timeout) is held back
 * from the server. The password must never cross the relay: not in the extension's messages, not in the CDP traffic
 * Playwright gets, while Playwright is connected the whole time.
 *
 * One scenario in order: each test starts where the one before it ended. The other *-chrome.test.ts files here start
 * paired, with their systems saved. Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { ExtensionRelay } from "../../../../src/surfaces/browser/extension/relay.js";
import { ExtensionInChromium, PASSWORD, refusal, WEBGUI } from "../../../helpers/extension-in-chromium.js";

/** Chrome for Testing or Chromium: see test/helpers/extension-in-chromium.ts. */
const exe = process.env.SAP_TEST_CHROME;
/** The extension pages' chrome.* API, as the tests call it from the panel page. */
declare const chrome: {
  storage: { local: { get(k: null): Promise<Record<string, any>> } };
  runtime: { sendMessage(m: unknown): Promise<any> };
};

describe.skipIf(!exe)("the extension in Chromium: pairing and logon", () => {
  const sap = new ExtensionInChromium();
  const { origins, posts, wire } = sap;
  let relay: ExtensionRelay;
  let panel: Page;
  let pw: Browser;

  beforeAll(async () => {
    await sap.start();
    ({ relay, panel } = sap);
  }, 60_000);

  afterAll(() => sap.close());

  test("pairs through its helper: no code copied", async () => {
    const stop = { done: false };
    const clicker = (async () => {
      while (!stop.done) {
        const btn = panel.locator("#pair");
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 1000 }).catch(() => {});
          return;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    try {
      expect(await relay.waitForExtension(20_000)).toBe(true);
    } finally {
      stop.done = true;
      await clicker;
    }
    await panel.waitForFunction(async () => (await chrome.runtime.sendMessage({ cmd: "state" })).status === "connected", undefined, { timeout: 10_000 });
    // No system yet: the panel asks for the first one.
    expect(await panel.textContent("#status-title")).toBe("Add your first SAP system");
  }, 40_000);

  test("a system is registered in the panel; its password goes to the keychain", async () => {
    // No system yet: the empty state's one button.
    expect(await panel.isVisible("#add")).toBe(false);
    // No system yet: the form is open by itself.
    await panel.waitForSelector("#f-name");
    await panel.fill("#f-name", "Fake ECC");
    await panel.fill("#f-url", `${origins[0]}${WEBGUI}`);
    await panel.fill("#f-client", "800");
    await panel.fill("#f-language", "en");
    await panel.fill("#f-user", "jdoe");
    await panel.fill("#f-password", PASSWORD);
    await panel.click("#save");
    await panel.waitForSelector("#edit-view", { state: "hidden" });
    await panel.waitForSelector(".item");
    expect(await panel.locator(".item .item-line").allTextContents()).toEqual(["Client 800; User JDOE"]);
    expect(await panel.getAttribute(".item .item-title", "title")).toBe(`${origins[0]}${WEBGUI}`);
    expect(await panel.textContent(".item .go")).toBe("Log on");
    const stored = await panel.evaluate(() => chrome.storage.local.get(null));
    expect(JSON.stringify(stored)).not.toContain(PASSWORD);
    expect(stored.systems[0]).toMatchObject({ name: "Fake ECC", client: "800", language: "EN", user: "JDOE", passwordIn: "keychain" });
    expect(readFileSync(join(sap.dir, "keychain", stored.systems[0].id), "utf8")).toBe(PASSWORD);
    // More: a user SAP asks about other logons for, a wrong password, a locked user, an expired password,
    // and a single sign-on system that sends the browser to an identity provider.
    for (const [name, user, site, sso] of [
      ["Multi", "MULTI", origins[1]],
      ["Bad", "BAD", origins[2]],
      ["Locked", "LOCKED", origins[3]],
      ["Change", "CHANGE", origins[4]],
      ["Sso", "", `${origins[5]}`, true],
    ] as [string, string, string, boolean?][]) {
      await panel.click("#add");
      await panel.fill("#f-name", name);
      await panel.fill("#f-url", `${site}${WEBGUI}${sso ? "?idp=1" : ""}`);
      if (sso) await panel.check("#f-sso");
      else {
        await panel.fill("#f-user", user);
        await panel.fill("#f-password", user === "BAD" ? "not it" : PASSWORD);
      }
      await panel.click("#save");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
    }
  }, 30_000);

  test("the server lists the systems, never a password", async () => {
    const systems = await relay.systems();
    expect(systems.map((x) => [x.name, x.kind, x.client, x.user, x.logon])).toEqual([
      ["Fake ECC", "webgui", "800", "JDOE", "password"],
      ["Multi", "webgui", "", "MULTI", "password"],
      ["Bad", "webgui", "", "BAD", "password"],
      ["Locked", "webgui", "", "LOCKED", "password"],
      ["Change", "webgui", "", "CHANGE", "password"],
      ["Sso", "webgui", "", "", "sso"],
    ]);
    expect(JSON.stringify(systems)).not.toContain(PASSWORD);
  });

  test("logon: the extension fills SAP's page; the server gets the tab after, and never the password", async () => {
    pw = await sap.connectServer();
    const r = await relay.logon("fake ecc");
    expect(r).toMatchObject({ system: "Fake ECC", state: "logged_on", user: "JDOE", client: "800" });
    expect(typeof r.targetId).toBe("string");
    expect(posts.at(-1)).toMatchObject({ "sap-user": "JDOE", "sap-password": PASSWORD, "sap-client": "800", "sap-language": "EN" });
    // The tab comes back to the server once the logon page is gone.
    const page = await waitForPage(pw, `${WEBGUI}/app`);
    expect(await page.title()).toBe("SAP Easy Access");
    // A second logon finds the open tab.
    const again = await relay.logon("Fake ECC");
    expect(again.state).toBe("already");
    expect(again.targetId).toBe(r.targetId);
    // Parallel work: newSession opens another session in a window of its own, even with one open; two at once.
    const [one, two] = await Promise.all([relay.logon("Fake ECC", { newSession: true }), relay.logon("Fake ECC", { newSession: true })]);
    expect([one.state, two.state]).toEqual(["logged_on", "logged_on"]);
    expect(new Set([r.targetId, one.targetId, two.targetId]).size).toBe(3);
    // The server gets all three once SAP shows the system: the first tab and the two new windows.
    const apps = await waitForPages(pw, (p) => p.url().endsWith(`${WEBGUI}/app`), 3);
    expect(apps.length).toBe(3);
    // The spy saw the traffic (the page's title went by), and no password in it.
    expect(wire.join("\n")).toContain("SAP Easy Access");
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("SAP asks about the user's other logons: the agent asks the user; only then are they kept, never ended", async () => {
    const asked = await refusal(relay.logon("Multi"));
    expect(asked.reason).toBe("multiple_logon");
    expect(asked.message).toContain('Ask the user what they want');
    expect(asked.message).toContain('otherLogons: "keep"');
    expect(posts.at(-1)).not.toMatchObject({ stage: "multi" });
    // The user said to keep them, before the agent asked (a scripted run): the answer comes at once, while the relay
    // may still be attaching the question's tab, which has no password field and is the server's again. The logon
    // waits for that attach and answers in the same tab: no second password, no second tab, no question left open.
    const before = posts.length;
    const answer = relay.logon("Multi", { otherLogons: "keep" });
    const ofMulti = async () => (await sap.chromeTabs()).filter((t) => t.url?.startsWith(`${origins[1]}${WEBGUI}`));
    const question = await ofMulti();
    expect(question.length).toBe(1);
    const r = await answer;
    expect(r.state).toBe("logged_on");
    expect(r.tabId).toBe(question[0]!.id);
    expect(posts.slice(before)).toEqual([expect.objectContaining({ stage: "multi", choice: "keep" })]);
    expect((await ofMulti()).map((t) => t.url)).toEqual([`${origins[1]}${WEBGUI}/app`]);
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("a shared tab that comes to SAP's logon page (a timeout): the user logs on in a new tab the server never had", async () => {
    expect(await sap.sharedTabTo(origins[1]!, WEBGUI)).toEqual({ fresh: 1, serverPages: [] });
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("an unknown system: the extension names the registered ones", async () => {
    const r = await refusal(relay.logon("nope"));
    expect(r.reason).toBe("not_registered");
    expect(r.message).toContain('No system named "nope" is registered in the extension. Registered: Fake ECC, Multi, Bad, Locked, Change, Sso.');
    expect(r.message).toContain("Never ask the user for a password.");
  });
});

async function waitForPages(b: Browser, match: (p: Page) => boolean, n: number, ms = 20_000): Promise<Page[]> {
  const end = Date.now() + ms;
  for (;;) {
    const pages = b.contexts().flatMap((c) => c.pages()).filter(match);
    if (pages.length >= n || Date.now() > end) return pages;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function waitForPage(b: Browser, path: string): Promise<Page> {
  const [p] = await waitForPages(b, (x) => x.url().includes(path), 1);
  if (!p) throw new Error(`no page at ${path}: ${b.contexts().flatMap((c) => c.pages()).map((x) => x.url())}`);
  return p;
}
