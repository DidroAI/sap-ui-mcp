/**
 * The real extension in a real Chromium, and what SAP answers to its logon other than yes: a wrong password (one attempt,
 * and what the side panel offers then), a locked user, an expired password, and single sign-on through an identity
 * provider, where the user signs in. The question about the user's other logons is in pairing-and-logon-chrome.test.ts, a
 * system that does not answer in unreachable-chrome.test.ts.
 *
 * The tests run in order: the panel's test goes on from the wrong password. Runs when SAP_TEST_CHROME names a Chromium
 * binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright-core";
import type { ExtensionRelay } from "../../../../src/surfaces/browser/extension/relay.js";
import { ExtensionInChromium, PASSWORD, refusal, WEBGUI } from "../../../helpers/extension-in-chromium.js";

/** Chrome for Testing or Chromium: see test/helpers/extension-in-chromium.ts. */
const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("the extension in Chromium: SAP's answers to a logon", () => {
  const sap = new ExtensionInChromium();
  const { origins, posts, wire } = sap;
  let relay: ExtensionRelay;
  let panel: Page;
  let pw: Browser;

  beforeAll(async () => {
    await sap.start();
    await sap.ready("Bad", "Locked", "Change", "Sso");
    ({ relay, panel, pw } = sap);
  }, 60_000);

  afterAll(() => sap.close());

  test("a wrong password: one attempt, SAP's answer, and never a second try until the user saves a new one", async () => {
    const before = posts.length;
    const r = await refusal(relay.logon("Bad"));
    expect(r.reason).toBe("wrong_password");
    expect(r.message).toContain("SAP refused the user name or password for BAD on Bad. SAP says: \"Name or password is incorrect (repeat logon)\".");
    expect(r.message).toContain("Do not ask for the password.");
    expect(posts.length).toBe(before + 1);
    // Asked again: nothing typed, nothing sent.
    expect((await refusal(relay.logon("Bad"))).reason).toBe("wrong_password");
    expect(posts.length).toBe(before + 1);
    expect((await relay.systems()).find((x) => x.name === "Bad")?.issue?.reason).toBe("wrong_password");
    // The tab stays at SAP's logon page, where the user may type a password: the server never gets it.
    await new Promise((r) => setTimeout(r, 500));
    expect(pw.contexts().flatMap((c) => c.pages()).filter((p) => p.url().startsWith(origins[2]!))).toEqual([]);
    expect(wire.join("\n")).not.toContain("not it");
  }, 90_000);

  test("the panel says what SAP answered, and offers the one way out: a new password", async () => {
    await sap.panelInFront();
    const row = panel.locator(".item", { hasText: "Bad" });
    await row.locator(".item-note.error").waitFor();
    expect(await row.locator(".item-note").textContent()).toBe("SAP rejected the saved password.");
    // The row's button does not try that password again: it opens the form at the password.
    expect(await row.locator(".go").textContent()).toBe("Update password");
    await row.locator(".go").click();
    expect(await panel.evaluate(() => document.activeElement?.id)).toBe("f-password");
    await panel.fill("#f-password", PASSWORD);
    await panel.click("#save");
    await panel.waitForSelector("#edit-view", { state: "hidden" });
    expect((await relay.systems()).find((x) => x.name === "Bad")?.issue).toBeUndefined();
    expect((await relay.logon("Bad")).state).toBe("logged_on");
    // The tab is the server's now, and the new password did not come with it.
    await sap.pageOf(null, `${origins[2]}${WEBGUI}/app`);
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("a locked user and an expired password: SAP's answer, for the agent to tell the user", async () => {
    const locked = await refusal(relay.logon("Locked"));
    expect(locked.reason).toBe("user_locked");
    expect(locked.message).toContain('SAP says: "User is locked. Please notify the person responsible"');
    const before = posts.length;
    expect((await refusal(relay.logon("Locked"))).reason).toBe("user_locked");
    expect(posts.length).toBe(before);
    const change = await refusal(relay.logon("Change"));
    expect(change.reason).toBe("password_change");
    expect(change.message).toContain("Ask the user to change it in the tab");
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("single sign-on through an identity provider: the user signs in there; the extension types nothing", async () => {
    const before = posts.length;
    const r = await relay.logon("Sso");
    expect(r).toMatchObject({ state: "needs_user", reason: "identity_provider" });
    expect(r.message).toContain("sends the browser to localhost");
    expect(posts.length).toBe(before);
  }, 90_000);
});
