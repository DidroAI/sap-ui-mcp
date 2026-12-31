/**
 * The real extension in a real Chromium, and passwords in a page the server already holds: a form that sends one keeps its
 * body in the browser, also from a client that asks Chrome for it, and a logon form drawn long after the page loaded
 * is held back from the server. A logon form that is there at once is in pairing-and-logon-chrome.test.ts, one drawn
 * after the server took the tab again in sharing-paused-chrome.test.ts.
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { ExtensionInChromium, PASSWORD, WEBGUI } from "../../../helpers/extension-in-chromium.js";

/** Chrome for Testing or Chromium: see test/helpers/extension-in-chromium.ts. */
const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("the extension in Chromium: passwords in a shared page", () => {
  const sap = new ExtensionInChromium();
  const { origins, wire } = sap;
  /** The Fake ECC tab the server logged on in; the system has a second session open in a window of its own. */
  let eccTarget = "";

  beforeAll(async () => {
    await sap.start();
    await sap.ready("Fake ECC");
    const [first] = await Promise.all([sap.relay.logon("Fake ECC"), sap.relay.logon("Fake ECC", { newSession: true })]);
    eccTarget = first.targetId!;
  }, 60_000);

  afterAll(() => sap.close());

  test("a shared page that sends a password field (a logon form resent): the body stays in the browser", async () => {
    const page = await sap.pageOf(eccTarget, `${WEBGUI}/app`);
    // The agent's own page script fills the field here: what matters is what comes back over the relay.
    const [request] = await Promise.all([page.waitForRequest((r) => r.url().endsWith("/echo")), resend(page, "Second-secret 2!")]);
    expect(request.postData()).toBeNull();
    expect(wire.filter((w) => w.includes("Network.requestWillBeSent") && w.includes("/echo")).length).toBeGreaterThan(0);
    // The page script above went to the extension, not back from it: the event carries no body.
    expect(wire.filter((w) => w.includes("requestWillBeSent")).join("\n")).not.toContain("Second-secret");
    await backToApp(page);
  }, 60_000);

  test("a client that asks Chrome to leave bodies out still cannot fetch a password form's body", async () => {
    const page = await sap.pageOf(eccTarget, `${WEBGUI}/app`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable", { maxPostDataSize: 0 });
    const mark = wire.length - 1;
    await Promise.all([page.waitForRequest((r) => r.url().endsWith("/echo")), resend(page, "Third-secret 3!")]);
    // The event as the relay got it: no body, and the body cannot be fetched by its id.
    const ev = wire.map((w) => JSON.parse(w) as { method?: string; params?: { requestId?: string; request?: { url?: string; postData?: string } } }).find((m) => m.method === "Network.requestWillBeSent" && m.params?.request?.url?.endsWith("/echo") && wire.indexOf(JSON.stringify(m)) > mark);
    expect(ev?.params?.request?.postData).toBeUndefined();
    const postErr = await cdp.send("Network.getRequestPostData", { requestId: ev!.params!.requestId! }).then(
      () => "",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(postErr).toMatch(/password/);
    expect(wire.join("\n")).not.toContain("Third-secret");
    await cdp.detach();
    await backToApp(page);
  }, 60_000);

  test("a logon form drawn well after the page loaded (SAP's UI5 logon, a busy tab) is held back the same way", async () => {
    expect(await sap.sharedTabTo(origins[0]!, `${WEBGUI}?late=1`)).toEqual({ fresh: 1, serverPages: [] });
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);
});

/** The page's script fills the form's password and sends it. The form's navigation may end the evaluate's context first. */
function resend(page: Page, secret: string): Promise<void> {
  return page
    .evaluate((s) => {
      (document.getElementById("again-pw") as HTMLInputElement).value = s;
      (document.getElementById("again") as HTMLFormElement).submit();
    }, secret)
    .catch((e: unknown) => {
      if (!/Execution context was destroyed/.test(String(e))) throw e;
    });
}

/** From the form's answer back to the app page, as the next test expects it (the extension has no history commands). */
async function backToApp(page: Page): Promise<void> {
  await page.waitForURL((u) => u.pathname.endsWith("/echo"));
  await page.goto(new URL(`${WEBGUI}/app`, page.url()).href, { waitUntil: "load" });
  expect(page.url()).toEndWith("/app");
}
