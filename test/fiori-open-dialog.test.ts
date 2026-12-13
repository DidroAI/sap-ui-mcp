/**
 * Release check 0.7.2 (2026-12-13): {"do":"open","app":"S_EPM_FPM_PO"} went to #Shell-startGUI with a word that is no
 * transaction; SAP GUI for HTML in the launchpad raised an alert "Invalid transaction code ...", which blocks the page
 * and every read of it, and the call never answered (two field-test runs, 900 s each). The open now closes a dialog it
 * raised, says what SAP said, and its wait is bounded. A synthetic launchpad in Chromium: the shell's address, and a
 * Web GUI frame that raises the alert as SAP's did; the browser keeps dialogs open for the user as the server's own
 * connection does (browser/chrome.ts keepDialogs).
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori-open-dialog.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../src/browser/chrome.js";
import { ActionError } from "../src/core/types.js";
import { FioriDriver, openDialogText } from "../src/fiori/driver.js";
import { openTestPage } from "./shared-chrome.js";

const SHELL = `<!doctype html><title>Home</title><body><div id="home">Home</div><script>
  window.sap = { ushell: { Container: {} } };
  addEventListener("hashchange", () => {
    document.querySelectorAll("iframe").forEach((f) => f.remove());
    const m = /sap-ui2-tcode=([^&]*)/.exec(location.hash);
    if (!m) return;
    const f = document.createElement("iframe");
    f.src = "/sap/bc/gui/sap/its/webgui?~transaction=" + m[1];
    document.body.appendChild(f);
  });
</script></body>`;
// SAP GUI for HTML: a code that is no transaction raises the alert while the frame loads; once it is closed, the launchpad goes home.
const GUI = (tcode: string) => `<!doctype html><body>${
  tcode === "MMBE"
    ? "Stock Overview"
    : `<script>alert("\\nInvalid transaction code ${tcode}\\nStart of transaction failed (rc=1)."); parent.location.hash = "#Shell-home";</script>`
}</body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: an open that SAP answers with a browser dialog", () => {
  let context: BrowserContext;
  let page: Page;
  let driver: FioriDriver;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    // As the server's connection to the user's Chrome: a listener that leaves dialogs to the user, so Playwright does not close them.
    context.on("dialog", () => {});
    await page.route("**/*", (r) => {
      const u = new URL(r.request().url());
      const body = u.pathname.includes("/its/webgui") ? GUI(u.searchParams.get("~transaction") ?? "") : SHELL;
      return r.fulfill({ contentType: "text/html", body });
    });
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
    const tab = { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
    driver = new FioriDriver(tab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 3000 });
  });
  afterAll(async () => {
    await context?.close();
  });

  const answer = (p: Promise<string>) =>
    Promise.race([
      p.then(
        (ok) => ({ ok }),
        (e: unknown) => ({ error: e }),
      ),
      new Promise<{ hang: true }>((r) => setTimeout(() => r({ hang: true }), 12_000)),
    ]);

  test("no transaction: the dialog is closed, the answer quotes SAP and says nothing was opened, within seconds", async () => {
    const t0 = Date.now();
    const r = await answer(driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=S_EPM_FPM_PO" }));
    expect(r).not.toHaveProperty("hang");
    expect(Date.now() - t0).toBeLessThan(12_000);
    expect("error" in r && r.error instanceof ActionError).toBe(true);
    expect(String((r as { error: Error }).error.message)).toBe(
      'open #Shell-startGUI?sap-ui2-tcode=S_EPM_FPM_PO: SAP answered in a browser dialog "Invalid transaction code S_EPM_FPM_PO Start of transaction failed (rc=1)." (closed by the server), and nothing was opened. S_EPM_FPM_PO is no transaction of this system: search the launchpad for the task\'s words ({"do":"open","app":"<words>"} names its apps).',
    );
    // The page answers again: the launchpad went home.
    await page.waitForFunction(() => location.hash === "#Shell-home", undefined, { timeout: 5000 });
    expect(await page.evaluate(() => document.title)).toBe("Home");
  }, 20_000);

  test("a transaction: opened as before, no dialog", async () => {
    const said = await driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=MMBE" });
    expect(said).toStartWith("open #Shell-startGUI?sap-ui2-tcode=MMBE; ");
  }, 20_000);
});

test("openDialogText: what SAP said; the transaction hint only for a transaction SAP did not start", () => {
  expect(openDialogText("#Shell-startGUI?sap-ui2-tcode=%2FSCMTMS%2FFRE_ORDER", ["Invalid transaction code /SCMTMS/FRE_ORDER Start of transaction failed (rc=1)."])).toContain("/SCMTMS/FRE_ORDER is no transaction of this system");
  expect(openDialogText("#SalesOrder-manage", ["Leave this page?"])).toBe('open #SalesOrder-manage: SAP answered in a browser dialog "Leave this page?" (closed by the server), and nothing was opened. Look at the screen, then choose another app.');
});
