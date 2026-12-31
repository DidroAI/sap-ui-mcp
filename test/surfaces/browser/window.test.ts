/**
 * A minimised browser window (GitHub #137): actions failed with "covered, hidden or not ready" or "did not go through
 * within 10 s", and sap_screenshot waited ~16 s, with no word of why. The window's state is asked through CDP: the
 * server's own window is restored and the step tried once more; the user's window gets an answer that says to bring
 * it back; the extension, which has no Browser domain, keeps the old behaviour with a hint. A fake CDP for the
 * decisions, and Chromium (headless keeps a window state too) for the calls themselves.
 */
import { describe, expect, spyOn, test } from "bun:test";
import type { Page } from "playwright-core";
import { COVERED, MINIMISED, screenshotTab, WINDOW_HINT, type WindowAccess, windowAccess, windowCheck, windowNote } from "../../../src/surfaces/browser/window.js";
import { ActionError } from "../../../src/core/types.js";
import { webguiActInFrame } from "../../../src/surfaces/webgui/index.js";
import { RESTORED_LOOK } from "../../../src/surfaces/fiori/driver.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { fastWebGuiFrame } from "../../helpers/shared-chrome.js";
import { openTestPage } from "../../helpers/shared-chrome.js";

function fake(reach: ReturnType<WindowAccess["reach"]>, state: string | Error) {
  const sent: { method: string; params?: Record<string, unknown> }[] = [];
  let detached = 0;
  const access: WindowAccess = {
    reach: () => reach,
    cdp: async () => ({
      send: async (method: string, params?: Record<string, unknown>) => {
        sent.push({ method, ...(params ? { params } : {}) });
        if (state instanceof Error) throw state;
        return method === "Browser.getWindowForTarget" ? { windowId: 7, bounds: { windowState: state } } : {};
      },
      detach: async () => void detached++,
    }),
  };
  return { access, sent, detached: () => detached };
}

describe("windowCheck: what the window's state means", () => {
  test("the server's own window, minimised, is restored", async () => {
    const f = fake("own", "minimized");
    expect(await windowCheck({} as Page, f.access)).toBe("restored");
    expect(f.sent).toEqual([{ method: "Browser.getWindowForTarget" }, { method: "Browser.setWindowBounds", params: { windowId: 7, bounds: { windowState: "normal" } } }]);
    expect(f.detached()).toBe(1);
  });
  test("the user's window is left as it is, and the answer says to bring it back", async () => {
    for (const reach of ["other", undefined] as const) {
      const f = fake(reach, "minimized");
      expect(await windowCheck({} as Page, f.access)).toBe("minimised");
      expect(f.sent.map((x) => x.method)).toEqual(["Browser.getWindowForTarget"]);
    }
    expect(windowNote("minimised")).toBe(MINIMISED);
  });
  test("a window that is shown, or a state that cannot be read, adds nothing; the extension adds the hint", async () => {
    expect(await windowCheck({} as Page, fake("own", "normal").access)).toBe("shown");
    expect(await windowCheck({} as Page, fake("own", "maximized").access)).toBe("shown");
    expect(await windowCheck({} as Page, fake("own", new Error("Browser.getWindowForTarget wasn't found")).access)).toBe("unknown");
    const ext = fake("extension", "minimized");
    expect(await windowCheck({} as Page, ext.access)).toBe("extension");
    expect(ext.sent).toEqual([]);
    expect([windowNote("shown"), windowNote("unknown"), windowNote("restored"), windowNote("extension")]).toEqual(["", "", "", WINDOW_HINT]);
  });
});

describe("screenshotTab: a picture that does not come says why", () => {
  function page(shots: (Buffer | Error)[]) {
    const calls = { shots: 0, front: 0 };
    const p = {
      screenshot: async () => {
        const r = shots[calls.shots++] ?? new Error("page.screenshot: Timeout 8000ms exceeded.");
        if (r instanceof Error) throw r;
        return r;
      },
      bringToFront: async () => void calls.front++,
    };
    return { page: p as unknown as Page, calls };
  }
  const late = () => new Error("page.screenshot: Timeout 8000ms exceeded.");
  const PNG = Buffer.from("PNG");

  test("the server's own window, minimised: restored and taken again, not brought to the front", async () => {
    const p = page([late(), PNG]);
    expect(await screenshotTab(p.page, fake("own", "minimized").access)).toBe(PNG);
    expect(p.calls).toEqual({ shots: 2, front: 0 });
  });
  test("the user's window, minimised: said at once, no third wait", async () => {
    const p = page([late()]);
    await expect(screenshotTab(p.page, fake("other", "minimized").access)).rejects.toThrow(`The screenshot did not come within 8 s. ${MINIMISED}`);
    expect(p.calls.shots).toBe(1);
  });
  test("shown but not painted: brought to the front and taken again; if that fails too, it may be covered", async () => {
    const ok = page([late(), PNG]);
    expect(await screenshotTab(ok.page, fake("other", "normal").access)).toBe(PNG);
    expect(ok.calls).toEqual({ shots: 2, front: 1 });
    await expect(screenshotTab(page([late(), late()]).page, fake("other", "normal").access)).rejects.toThrow(`The screenshot did not come within 8 s. ${COVERED}`);
  });
  test("the extension: as before, brought to the front, then the hint", async () => {
    await expect(screenshotTab(page([late(), late()]).page, fake("extension", "normal").access)).rejects.toThrow(WINDOW_HINT);
  });
  test("Chrome's own refusal for a page it does not paint counts as late", async () => {
    const p = page([new Error("Protocol error (Page.captureScreenshot): Unable to capture screenshot"), PNG]);
    expect(await screenshotTab(p.page, fake("other", "normal").access)).toBe(PNG);
  });
  test("an error that is no timeout (the tab closed) is not dressed up", async () => {
    await expect(screenshotTab(page([new Error("Target page, context or browser has been closed")]).page, fake("own", "normal").access)).rejects.toThrow("has been closed");
  });
});

describe.skipIf(!process.env.SAP_TEST_CHROME)("Chromium: the window's state through CDP", () => {
  test("a minimised window is read as such, and the server's own is restored", async () => {
    const { context, page } = await openTestPage();
    try {
      const cdp = await context.newCDPSession(page);
      const minimise = async () => {
        const w = (await cdp.send("Browser.getWindowForTarget" as never)) as { windowId: number };
        await cdp.send("Browser.setWindowBounds" as never, { windowId: w.windowId, bounds: { windowState: "minimized" } } as never);
      };
      const state = async () => ((await cdp.send("Browser.getWindowForTarget" as never)) as { bounds: { windowState: string } }).bounds.windowState;
      const real = (reach: ReturnType<WindowAccess["reach"]>): WindowAccess => ({ reach: () => reach, cdp: (p) => p.context().newCDPSession(p) });
      expect(await windowCheck(page, real("own"))).toBe("shown");
      await minimise();
      expect(await windowCheck(page, real("other"))).toBe("minimised");
      expect(await state()).toBe("minimized");
      expect(await windowCheck(page, real("own"))).toBe("restored");
      expect(await state()).toBe("normal");
    } finally {
      await context.close();
    }
  }, 20_000);
});

/** Puts `access` in place of the browser connection's for the call. */
async function withAccess<T>(access: WindowAccess, f: () => Promise<T>): Promise<T> {
  const saved = { ...windowAccess };
  Object.assign(windowAccess, access);
  try {
    return await f();
  } finally {
    Object.assign(windowAccess, saved);
  }
}
const failure = (p: Promise<unknown>) =>
  p.then(
    () => "",
    (e: unknown) => (e instanceof ActionError ? e.message : `not an ActionError: ${String(e)}`),
  );

describe("Fiori: a press that does not go through in a minimised window", () => {
  /** The fake tab's click times out once, as Playwright's does over a window Chrome does not paint. */
  async function opened(times = 1, error = "locator.click: Timeout 8000ms exceeded.") {
    const o = await openFiori(ORDER_EN, "object");
    const world = o.world as unknown as { tab: () => unknown };
    const page = (o.driver as unknown as { page: { mainFrame: () => { locator: () => { click: () => Promise<void> } } } }).page;
    const locator = page.mainFrame().locator();
    const click = locator.click.bind(locator);
    let late = times;
    locator.click = async () => {
      if (late-- > 0) throw new Error(error);
      return click();
    };
    return { o, world };
  }
  test("tried once only: a press that fails again after the restore says to look, and clicks nothing", async () => {
    const { o } = await opened(2);
    const msg = await withAccess(fake("own", "minimized").access, () => failure(o.driver.act({ do: "press", id: "edit" })));
    expect(msg).toBe(RESTORED_LOOK);
    expect((o.sent() as string[]).filter((x) => x.startsWith("click")).length).toBe(0);
  });
  test("not tried again once Playwright had begun the click", async () => {
    const { o } = await opened(1, "locator.click: Timeout 8000ms exceeded.\nCall log:\n  - performing click action");
    const msg = await withAccess(fake("own", "minimized").access, () => failure(o.driver.act({ do: "press", id: "edit" })));
    expect(msg).toBe(RESTORED_LOOK);
    expect((o.sent() as string[]).filter((x) => x.startsWith("click")).length).toBe(0);
  });
  test("the server's own window is restored and the press runs once more", async () => {
    const { o } = await opened();
    const f = fake("own", "minimized");
    const said = await withAccess(f.access, () => o.driver.act({ do: "press", id: "edit" }));
    expect(said).toContain("press");
    expect(f.sent.map((x) => x.method)).toEqual(["Browser.getWindowForTarget", "Browser.setWindowBounds"]);
    expect((o.sent() as string[]).filter((x) => x.startsWith("click")).length).toBe(1);
  });
  test("the user's window: the answer says it is minimised, instead of hidden or not ready", async () => {
    const { o } = await opened();
    const msg = await withAccess(fake("other", "minimized").access, () => failure(o.driver.act({ do: "press", id: "edit" })));
    expect(msg).toEndWith(MINIMISED);
    expect(msg).not.toContain("hidden or not ready");
  });
  test("the extension: the old answer, with the hint", async () => {
    const { o } = await opened();
    const msg = await withAccess(fake("extension", "minimized").access, () => failure(o.driver.act({ do: "press", id: "edit" })));
    expect(msg).toContain("hidden or not ready");
    expect(msg).toEndWith(WINDOW_HINT);
  });
});

describe.skipIf(!process.env.SAP_TEST_CHROME)("Web GUI: a click that does not go through in a minimised window", () => {
  const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
  const SCREEN = `<!doctype html><html lang="en"><body>
<div id="cuaheader" lsdata="{1:'SAP\\x20Easy\\x20Access'}">SAP Easy Access</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Back (F3)" onclick="window.back=1" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}">Back</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'SMEN'}"></div>
<div id="layer" style="position:fixed;inset:0;z-index:1000"></div></body></html>`;

  /**
   * A click over the layer waits for its control: 3 s on the first try (firstClickMs), then the page's default, 10 s
   * (WebGuiSession). The test checks both values, then shortens them; the answer names the wait the page had.
   */
  const CLICK_MS = 2000;

  test("the user's window: said, nothing clicked; the server's own: restored, and the click runs", async () => {
    const { context, page } = await openTestPage();
    try {
      const f = page.mainFrame();
      // The production waits, read without waiting them: the session gives the page 10 s, the first try 3 s.
      const setTimeoutSpy = spyOn(page, "setDefaultTimeout");
      const session = fastWebGuiFrame(f);
      expect(setTimeoutSpy).toHaveBeenCalledWith(10_000);
      expect(session.firstClickMs).toBe(3000);
      session.firstClickMs = 500;
      page.setDefaultTimeout(CLICK_MS);
      await page.setContent(SCREEN);
      await page.evaluate("window.back = undefined");
      const msg = await withAccess(fake("other", "minimized").access, () => failure(webguiActInFrame(f, { do: "press", id: "btn[3]" })));
      expect(msg).toBe(`The click on the control did not go through within ${CLICK_MS / 1000} s. ${MINIMISED}`);
      expect(await page.evaluate("window.back")).toBeUndefined();
      // The server's own window: restoring it is what lets the click through (here: the layer goes with it).
      const own = fake("own", "minimized");
      const restoring: WindowAccess = {
        reach: () => "own",
        cdp: async (p) => {
          const c = await own.access.cdp(p);
          return { ...c, send: async (m, params) => (m === "Browser.setWindowBounds" && (await page.evaluate("document.getElementById('layer').remove()")), c.send(m, params)) };
        },
      };
      await withAccess(restoring, () => webguiActInFrame(f, { do: "press", id: "btn[3]" }));
      expect(await page.evaluate("window.back")).toBe(1);
      expect(own.sent.map((x) => x.method)).toEqual(["Browser.getWindowForTarget", "Browser.setWindowBounds"]);
    } finally {
      await context.close();
    }
  }, 20_000);
});
