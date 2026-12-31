/**
 * The real extension in a real Chromium, and systems it cannot reach: a host DNS does not know, a port nothing listens on
 * (said within seconds to the agent and in the side panel, with the way to edit the system), and an address that does
 * answer, with an error status and no page.
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { Page } from "playwright-core";
import type { ExtensionRelay } from "../../../../src/surfaces/browser/extension/relay.js";
import { ExtensionInChromium, GONE, PASSWORD, refusal, WEBGUI } from "../../../helpers/extension-in-chromium.js";

/** Chrome for Testing or Chromium: see test/helpers/extension-in-chromium.ts. */
const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("the extension in Chromium: systems that cannot be reached", () => {
  const sap = new ExtensionInChromium();
  const { posts, wire } = sap;
  let relay: ExtensionRelay;
  let panel: Page;

  beforeAll(async () => {
    await sap.start();
    // One system is there: the panel has its Add button, not the first system's form.
    await sap.ready("Fake ECC");
    ({ relay, panel } = sap);
  }, 60_000);

  afterAll(() => sap.close());

  test("a system that is not reachable (no such host, nothing listening): said within seconds, with the way to edit it", async () => {
    // A port nothing listens on any more: Chrome's "This site can't be reached" (connection refused).
    const closed = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => closed.once("listening", r));
    const port = (closed.address() as { port: number }).port;
    await new Promise((r) => closed.close(r));
    const before = posts.length;
    for (const [name, url, host] of [
      ["Gone", `http://${GONE}${WEBGUI}`, GONE],
      ["Closed", `http://127.0.0.1:${port}${WEBGUI}`, `127.0.0.1:${port}`],
    ] as const) {
      await sap.panelInFront();
      await panel.click("#add");
      await panel.fill("#f-name", name);
      await panel.fill("#f-url", url);
      await panel.fill("#f-user", "jdoe");
      await panel.fill("#f-password", PASSWORD);
      await panel.click("#save");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
      // The agent asks: a precise reason, at once, not after the minute a logon may take. The reason says which way
      // the logon ended (no timeout, no wait for an identity provider); the bound is a third of that minute, as it
      // takes under 1 s and a loaded machine (a helper process started, Chrome busy) may take a few times that.
      const start = Date.now();
      const r = await refusal(relay.logon(name));
      expect(Date.now() - start).toBeLessThan(20_000);
      expect(r.reason).toBe("unreachable");
      expect(r.message).toContain(`${name} is not reachable at ${host}`);
      expect(r.message).toMatch(name === "Gone" ? /ERR_NAME_NOT_RESOLVED/ : /ERR_CONNECTION_REFUSED/);
      expect((await relay.systems()).find((x) => x.name === name)?.issue?.reason).toBe("unreachable");
      // The tab it opened showed only Chrome's error page: closed, not left for the user to find.
      expect((await sap.chromeTabs()).filter((t) => t.url?.includes(host))).toEqual([]);
      // The user clicks Log on in the panel: the row says it as soon (the same bound, for the same reason), and offers Edit.
      await sap.panelInFront();
      const row = panel.locator(".item", { hasText: name });
      const clicked = Date.now();
      await row.locator(".go").click();
      await row.locator(".item-note.error", { hasText: "not reachable" }).waitFor({ timeout: 20_000 });
      expect(Date.now() - clicked).toBeLessThan(20_000);
      await sap.panelInFront();
      const said = `${name} is not reachable at ${host} (${name === "Gone" ? "ERR_NAME_NOT_RESOLVED" : "ERR_CONNECTION_REFUSED"}). Check the address, or edit or remove the system.`;
      expect(await row.locator(".item-note").textContent()).toContain(said);
      // A screen reader hears it: the tab that opened is gone at once.
      await panel.waitForFunction((t) => document.getElementById("announcer")?.textContent === t, said, { timeout: 5_000 });
      await row.locator(".item-note button", { hasText: "Edit" }).click();
      expect(await panel.evaluate(() => document.activeElement?.id)).toBe("f-url");
      await panel.click("#cancel");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
    }
    // Nothing was typed anywhere: no page took a password.
    expect(posts.length).toBe(before);
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("an address that answers with an error status and no page (a proxy's 502): not 'unreachable', the tab stays for the user", async () => {
    // Chrome shows its own error page (net::ERR_HTTP_RESPONSE_CODE_FAILURE), as for a certificate warning: the host answered.
    const proxy = createServer((_req, res) => res.writeHead(502).end()).listen(0, "127.0.0.1");
    await new Promise((r) => proxy.once("listening", r));
    const host = `127.0.0.1:${(proxy.address() as { port: number }).port}`;
    try {
      const before = posts.length;
      await sap.panelInFront();
      await panel.click("#add");
      await panel.fill("#f-name", "Proxy");
      await panel.fill("#f-url", `http://${host}${WEBGUI}`);
      await panel.fill("#f-user", "jdoe");
      await panel.fill("#f-password", PASSWORD);
      await panel.click("#save");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
      const r = await refusal(relay.logon("Proxy"));
      expect(r.reason).not.toBe("unreachable");
      expect(["identity_provider", "timeout"]).toContain(r.reason ?? "");
      // The tab was left open, in front, for the user to see what the address answered.
      expect((await sap.chromeTabs()).filter((t) => t.url?.includes(host)).length).toBe(1);
      expect(posts.length).toBe(before);
    } finally {
      await new Promise((r) => proxy.close(r));
    }
  }, 90_000);
});
