/**
 * A cell of the coverage matrix (docs/reference/coverage.md) that had no test on Web Dynpro: radio buttons. A made-up
 * page in the shape Web Dynpro ABAP draws (role="radio", a stable id) with the fake Lightspeed of
 * test/helpers/webdynpro-fixtures.ts, in a real Chrome.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webdynpro/radio.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { webdynproActInFrame, webdynproAssessInFrame, webdynproLookInFrame } from "../../src/webdynpro/driver.js";
import { FAKE_LS } from "../helpers/webdynpro-fixtures.js";

const exe = process.env.SAP_TEST_CHROME;
setDefaultTimeout(30_000);
const off = policyFromEnv({ SAP_WRITE: "off" });

const V = "ztest_order.main:v_settings";
const sid = (s: string) => `data-cust-sid${`${V}.${s}`.replace(/\//g, "&#x2f;").replace(/:/g, "&#x3a;")}=""`;

/** A settings form: a group of two radio buttons (Gross chosen), and Save. */
const PAGE = `<!doctype html><html lang="en"><head><title>Display Test Order 4711</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="ZTEST_ORDER~ZTEST_ORDER">
<div id="WD01" ct="PHM" lsdata='{"1":"Display Test Order 4711"}'>Display Test Order 4711</div>
<div id="WD10" ct="RBG" role="radiogroup">
  <span ${sid("rb_gross")} id="WD11" ct="RB" lsdata='{}' role="radio" aria-checked="true" tabindex="0">Gross</span>
  <span ${sid("rb_net")} id="WD12" ct="RB" lsdata='{}' role="radio" aria-checked="false" tabindex="-1">Net</span>
</div>
<div ${sid("btn_save")} id="WD20" ct="B" lsdata='{"0":"Save","2":"EMPHASIZED"}' role="button">Save</div>
<div id="ur-loading" ct="LA" style="display:none"></div>
${FAKE_LS}
</body></html>`;

describe.skipIf(!exe)("Web Dynpro radio buttons in a real Chrome", () => {
  let browser: Browser;
  let server: ReturnType<typeof Bun.serve>;
  let page: Page;
  let base = "";

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        if (new URL(req.url).pathname === "/wd-post") {
          await Bun.sleep(50);
          return new Response("ok");
        }
        return new Response(PAGE, { headers: { "content-type": "text/html" } });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    browser = await chromium.launch({ executablePath: exe!, headless: true, args: ["--no-sandbox"] });
  });
  afterAll(async () => {
    await browser?.close();
    server?.stop(true);
  });
  beforeEach(async () => {
    await page?.close();
    page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.goto(`${base}/sap/bc/webdynpro/ztest/order?sap-client=100`);
  });

  const events = (): Promise<{ type: string; dom: string; sid: string }[]> => page.evaluate(() => (window as unknown as { __events: { type: string; dom: string; sid: string }[] }).__events);

  test("the view says which radio button is chosen", async () => {
    const view = (await webdynproLookInFrame(page.mainFrame(), { compact: true })) ?? "";
    expect(view).toContain("rb_gross  radio  [x] Gross");
    expect(view).toContain("rb_net  radio  [ ] Net");
  });

  test("select on a radio button clicks that button, by its stable id", async () => {
    expect(await webdynproActInFrame(page.mainFrame(), normalizeAction({ do: "select", id: "rb_net" }))).toBe('select "Net"; idle');
    expect((await events()).filter((e) => e.type === "click")).toEqual([expect.objectContaining({ dom: "WD12", sid: `${V}.rb_net` })]);
  });

  test("the guard both ways: choosing a radio button runs with writes off, Save does not", async () => {
    const judge = async (raw: Record<string, unknown>) => {
      const action = normalizeAction(raw);
      const a = await webdynproAssessInFrame(page.mainFrame(), action);
      return [a.risk, decide(off, action, a).run];
    };
    expect(await judge({ do: "select", id: "rb_net" })).toEqual(["navigate", true]);
    expect(await judge({ do: "press", id: "btn_save" })).toEqual(["commit", false]);
  });
});
