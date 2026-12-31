/**
 * Shared headless Chromium instance and fast-wait helper for synthetic Web GUI
 * browser tests. Each test file still gets its own isolated BrowserContext and
 * closes that context in afterAll. Never used for wait-timing tests
 * (surfaces/webgui/waits.test.ts uses real production WebGuiSession timings).
 */
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Frame, type Page } from "playwright-core";
import { webguiSessionOf } from "../../src/surfaces/webgui/index.js";
import type { WebGuiSession } from "../../src/surfaces/webgui/session.js";

let browserPromise: Promise<Browser> | undefined;

/** One lazily-launched headless Chromium shared across non-persistent browser test files. */
export async function sharedChrome(): Promise<Browser> {
  if (!browserPromise) {
    const exe = process.env.SAP_TEST_CHROME;
    if (!exe) throw new Error("SAP_TEST_CHROME is not set");
    browserPromise = chromium.launch({ executablePath: exe, headless: true, args: ["--no-sandbox"] }).then((b) => {
      b.once("disconnected", () => {
        browserPromise = undefined;
      });
      return b;
    });
  }
  return browserPromise;
}

/** Creates an isolated BrowserContext and single Page on the shared Chromium. */
export async function openTestPage(options?: BrowserContextOptions): Promise<{ context: BrowserContext; page: Page }> {
  const browser = await sharedChrome();
  const context = await browser.newContext(options);
  const page = await context.newPage();
  return { context, page };
}

/**
 * Configures a WebGuiSession on a synthetic in-memory page to use short waits
 * instead of real SAP round-trip/debounce timers. Do not use in tests that
 * specifically verify production wait durations.
 */
export function fastWebGuiSession(session: WebGuiSession, overrides?: Partial<Pick<WebGuiSession, "leaveMs" | "lateMs" | "requirePostMs" | "baseQuietMs" | "leadMs" | "pollMs" | "frontMs" | "uiScale">>): WebGuiSession {
  session.leaveMs = overrides?.leaveMs ?? 20;
  session.lateMs = overrides?.lateMs ?? 20;
  session.requirePostMs = overrides?.requirePostMs ?? 80;
  session.baseQuietMs = overrides?.baseQuietMs ?? 15;
  session.quietMs = session.baseQuietMs;
  session.leadMs = overrides?.leadMs ?? 5;
  session.pollMs = overrides?.pollMs ?? 5;
  session.frontMs = overrides?.frontMs ?? 20;
  session.uiScale = overrides?.uiScale ?? 0.05;
  return session;
}

/** Applies fastWebGuiSession to the WebGuiSession bound to `frame` (used by webguiActInFrame). */
export function fastWebGuiFrame(frame: Frame, overrides?: Parameters<typeof fastWebGuiSession>[1]): WebGuiSession {
  return fastWebGuiSession(webguiSessionOf(frame), overrides);
}

/**
 * A promise's outcome as a function for `toThrow`: `expect(await rejected(p)).toThrow(msg)`. In Bun 1.4,
 * `expect(promise).rejects` keeps the event loop busy while Playwright's IPC needs it, so a refused action takes seconds
 * (as in the scrolled-table test of surfaces/webdynpro/act.test.ts). A promise that resolves gives a function that does not throw: the test fails.
 */
export const rejected = (p: Promise<unknown>) =>
  p.then(
    () => () => {},
    (e) => () => {
      throw e;
    },
  );
