/**
 * Release check 0.7.2 (2026-12-13): {"do":"open","app":"S_EPM_FPM_PO"} went to #Shell-startGUI with a word that is no
 * transaction; SAP GUI for HTML in the launchpad raised an alert "Invalid transaction code ...", which blocks the page
 * and every read of it, and the call never answered (two field-test runs, 900 s each). The open now closes a dialog it
 * raised, says what SAP said, and its wait is bounded. A synthetic launchpad in Chromium: the shell's address, and a
 * Web GUI frame that raises the alert as SAP's did; the browser keeps dialogs open for the user as the server's own
 * connection does (surfaces/browser/chrome.ts keepDialogs).
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/open-dialog.test.ts
 */
import { describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { ActionError } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { FIORI_LOGGED_OFF } from "../../../src/surfaces/fiori/session.js";
import { openDialogText } from "../../../src/surfaces/fiori/open.js";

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
    : tcode === "ASK"
      ? `<script>parent.answered = confirm("Leave this page? Data you entered is lost."); parent.location.hash = parent.answered ? "#Gone-away" : "#Shell-home";</script>`
      : tcode === "LATE"
        ? `<script>setTimeout(() => { alert("\\nInvalid transaction code LATE\\nStart of transaction failed (rc=1)."); parent.location.hash = "#Shell-home"; }, 600);</script>`
        : `<script>alert("\\nInvalid transaction code ${tcode}\\nStart of transaction failed (rc=1)."); parent.location.hash = "#Shell-home";</script>`
}</body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: an open that SAP answers with a browser dialog", () => {
  // Each test has a launchpad tab of its own (a context, a page, a driver), so the tests run at once.
  const { test, current: S } = concurrentTests(
    async (): Promise<{ context: BrowserContext; page: Page; driver: FioriDriver }> => {
      const { context, page } = await openTestPage();
      // As the server's connection to the user's Chrome: a listener that leaves dialogs to the user, so Playwright does not close them.
      context.on("dialog", () => {});
      await page.route("**/*", (r) => {
        const u = new URL(r.request().url());
        const body = u.pathname.includes("/its/webgui") ? GUI(u.searchParams.get("~transaction") ?? "") : SHELL;
        return r.fulfill({ contentType: "text/html", body });
      });
      await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
      const tab = { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
      const driver = new FioriDriver(tab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 3000 });
      return { context, page, driver };
    },
    (s) => s.context.close(),
  );

  const answer = (p: Promise<string>) =>
    Promise.race([
      p.then(
        (ok) => ({ ok }),
        (e: unknown) => ({ error: e }),
      ),
      new Promise<{ hang: true }>((r) => setTimeout(() => r({ hang: true }), 12_000)),
    ]);
  /**
   * The open's own dialog listeners on the page. Once the open has answered there must be none: a listener left behind
   * would close the user's own dialogs from then on. Each test has a page of its own, so each checks it after its opens.
   */
  const dialogListeners = () => (S().page as unknown as { listenerCount: (e: string) => number }).listenerCount("dialog");

  test("no transaction: the dialog is closed, the answer quotes SAP and says nothing was opened, within seconds", async () => {
    const { page, driver } = S();
    const t0 = Date.now();
    const r = await answer(driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=S_EPM_FPM_PO" }));
    expect(r).not.toHaveProperty("hang");
    // The field's call never answered (900 s). The answer comes about a second after the dialog; 12 s, the bound of
    // `answer`, leaves room for a loaded machine, and the message below says the dialog ended the wait.
    expect(Date.now() - t0).toBeLessThan(12_000);
    expect("error" in r && r.error instanceof ActionError).toBe(true);
    expect(String((r as { error: Error }).error.message)).toBe(
      'open #Shell-startGUI?sap-ui2-tcode=S_EPM_FPM_PO: SAP answered in a browser dialog "Invalid transaction code S_EPM_FPM_PO Start of transaction failed (rc=1)." (closed by the server), and nothing was opened. S_EPM_FPM_PO is no transaction of this system. If it is a Web Dynpro application, open it with {"do":"open","app":"#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO"}; else search the launchpad for the task\'s words ({"do":"open","app":"<words>"} names its apps).',
    );
    // The page answers again: the launchpad went home.
    await page.waitForFunction(() => location.hash === "#Shell-home", undefined, { timeout: 5000 });
    expect(await page.evaluate(() => document.title)).toBe("Home");
    expect(dialogListeners()).toBe(0);
  }, 20_000);

  test("an alert that comes after the page looked idle (0.6 s, as in the lab) is the open's too; the next open works", async () => {
    const { driver } = S();
    const r = await answer(driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=LATE" }));
    expect(String((r as { error: Error }).error?.message)).toContain('"Invalid transaction code LATE Start of transaction failed (rc=1)." (closed by the server), and nothing was opened.');
    const next = await answer(driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=MMBE" }));
    expect(next).toHaveProperty("ok");
    expect(dialogListeners()).toBe(0);
  }, 30_000);

  test("a question: answered Cancel, so nothing is left or confirmed, and said", async () => {
    const { page, driver } = S();
    const r = await answer(driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=ASK" }));
    expect(r).not.toHaveProperty("hang");
    expect(String((r as { error: Error }).error?.message)).toContain('SAP answered in a browser dialog "Leave this page? Data you entered is lost." (closed by the server), and nothing was opened.');
    expect(await page.evaluate(() => (window as unknown as { answered: boolean }).answered)).toBe(false);
    await page.waitForFunction(() => location.hash === "#Shell-home", undefined, { timeout: 5000 });
    expect(dialogListeners()).toBe(0);
  }, 20_000);

  test("a transaction: opened as before, no dialog; afterwards the user's dialogs are the user's again", async () => {
    const { driver } = S();
    const said = await driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=MMBE" });
    expect(said).toStartWith("open #Shell-startGUI?sap-ui2-tcode=MMBE; ");
    // Also after the opens SAP answered with a dialog: the tests above check it on their own pages.
    expect(dialogListeners()).toBe(0);
  }, 20_000);

  test("the wait's own error (the logon expired) is said as it is, not as a busy note", async () => {
    const { driver } = S();
    const d = driver as unknown as { idle: () => Promise<string> };
    const idle = d.idle;
    d.idle = async () => {
      throw new ActionError(FIORI_LOGGED_OFF);
    };
    try {
      const r = await answer(driver.act({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=MMBE" }));
      expect(String((r as { error: Error }).error?.message)).toBe(FIORI_LOGGED_OFF);
    } finally {
      d.idle = idle;
    }
  }, 20_000);
});

test("openDialogText: what SAP said; the transaction hint only for a transaction SAP did not start", () => {
  expect(openDialogText("#Shell-startGUI?sap-ui2-tcode=%2FSCMTMS%2FFRE_ORDER", ["Invalid transaction code /SCMTMS/FRE_ORDER Start of transaction failed (rc=1)."])).toContain("/SCMTMS/FRE_ORDER is no transaction of this system");
  expect(openDialogText("#SalesOrder-manage", ["Leave this page?"])).toBe('open #SalesOrder-manage: SAP answered in a browser dialog "Leave this page?" (closed by the server), and nothing was opened. Look at the screen, then choose another app.');
});
