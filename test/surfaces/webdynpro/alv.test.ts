/**
 * The Web Dynpro ALV (SALV_WD_TABLE, SAP-195) in a real Chrome, on a made-up page in the shape ALV draws
 * (test/helpers/webdynpro-fixtures.ts wdaAlvPage, with the fake of Lightspeed): its rows by number, its toolbar (View,
 * Export, Open Settings) and its settings dialog, and the guard both ways under SAP_WRITE=off.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webdynpro/alv.test.ts
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { webdynproActInFrame, webdynproAssessInFrame, webdynproLookInFrame } from "../../../src/surfaces/webdynpro/driver.js";
import { wdaAlvPage } from "../../helpers/webdynpro-fixtures.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
setDefaultTimeout(30_000);
const off = policyFromEnv({ SAP_WRITE: "off" });

describe.skipIf(!exe)("Web Dynpro ALV (SALV_WD_TABLE) in a real Chrome", () => {
  let server: ReturnType<typeof Bun.serve>;
  let base = "";
  const pages: Record<string, string> = {
    "/sap/bc/webdynpro/ztest/orders": wdaAlvPage(),
    "/sap/bc/webdynpro/ztest/orders-settings": wdaAlvPage({ settings: true }),
    "/sap/bc/webdynpro/ztest/orders-export-as": wdaAlvPage({ exportAs: true }),
  };

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        // A round trip: SAP answers after a while.
        if (path === "/wd-post") {
          await Bun.sleep(100);
          return new Response("ok");
        }
        return new Response(pages[path] ?? "<!doctype html><title>Not SAP</title>", { headers: { "content-type": "text/html" } });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => {
    server?.stop(true);
  });

  // Each test has a context and page of its own on the shared Chrome, so the tests run at once.
  const { test: own, current: S } = concurrentTests(() => openTestPage({ viewport: { width: 1400, height: 2400 } }), (s: { context: BrowserContext }) => s.context.close());
  const page = (): Page => S().page;
  /** The tests of a group, each on a page of its own at `path`. */
  const on = (path: string) => (name: string, fn: () => Promise<unknown>) =>
    own(name, async () => {
      await page().goto(`${base}${path}?sap-client=100`);
      await fn();
    });
  const act = (raw: Record<string, unknown>) => webdynproActInFrame(page().mainFrame(), normalizeAction(raw));
  /** Does the action run under SAP_WRITE=off? Judged on the page as it is, as the server does before acting. */
  const runsOff = async (raw: Record<string, unknown>) => {
    const a = normalizeAction(raw);
    return decide(off, a, await webdynproAssessInFrame(page().mainFrame(), a)).run;
  };
  const clicked = () => page().evaluate(() => (window as unknown as { __events: { type: string; dom: string; row: string | null }[] }).__events.filter((e) => e.type === "click").map((e) => e.dom));

  describe("the list and its toolbar", () => {
    const test = on("/sap/bc/webdynpro/ztest/orders");

    test("read: the toolbar's controls by ALV's ids, the table with its title, rows and columns", async () => {
      const view = (await webdynproLookInFrame(page().mainFrame(), { compact: true }))?.split("\n") ?? [];
      expect(view).toContain('salv_wd_view_list  dropdown  View = "[Standard View]"  (edit)  2 options: [Standard View], Open Orders');
      expect(view).toContain("salv_wd_export  button  Export  (menu)");
      expect(view).toContain("salv_wd_settings  button  Open Settings");
      expect(view).toContain("f_delete  button  Delete");
      expect(view).toContain('salv_wd_uie_table  table  "Orders (30)"  rows 30 (visible 5); columns: Order | Customer | Status');
      expect(view).toContain("  row 0: 4711000 | Customer 0 | Done");
    });

    test("rows by number: a range read, the list scrolled, a row selected", async () => {
      const r = await webdynproLookInFrame(page().mainFrame(), { id: "salv_wd_uie_table", rows: { from: 12, to: 14 } });
      expect(r?.split("\n")).toEqual([
        'salv_wd_uie_table  table  "Orders (30)"  rows 30 (visible 5); columns: Order | Customer | Status',
        "  row 12: 4711012 | Customer 12 | Done",
        "  row 13: 4711013 | Customer 13 | Open",
        "  row 14: 4711014 | Customer 14 | Done",
      ]);
      expect(await runsOff({ do: "scroll", id: "salv_wd_uie_table", to: 12 })).toBe(true);
      expect(await act({ do: "scroll", id: "salv_wd_uie_table", to: 12 })).toBe("scroll salv_wd_uie_table: rows 12 to 16 of 30 on show");
      expect(await runsOff({ do: "select", id: "salv_wd_uie_table", row: 13 })).toBe(true);
      expect(await act({ do: "select", id: "salv_wd_uie_table", row: 13 })).toBe("select salv_wd_uie_table row 13; idle");
      const ev = await page().evaluate(() => (window as unknown as { __events: { type: string; row: string | null }[] }).__events.filter((e) => e.type === "click"));
      expect(ev.map((e) => e.row)).toEqual(["14"]);
    });

    test("toolbar: Open Settings, Export and its export to a file, and the View run with writes off", async () => {
      expect(await runsOff({ do: "press", id: "salv_wd_settings" })).toBe(true);
      expect(await act({ do: "press", id: "salv_wd_settings" })).toBe('press "Open Settings"; idle');
      expect(await runsOff({ do: "press", id: "salv_wd_export", button: "Microsoft Excel (*.xlsx)" })).toBe(true);
      expect(await act({ do: "press", id: "salv_wd_export", button: "Microsoft Excel (*.xlsx)" })).toBe('press "Export" > "Microsoft Excel (*.xlsx)"; idle');
      expect(await runsOff({ do: "combo", id: "salv_wd_view_list", key: "Open Orders" })).toBe(true);
      expect(await act({ do: "combo", id: "salv_wd_view_list", key: "Open Orders" })).toBe('combo "View" = "Open Orders"; idle');
      expect(await clicked()).toEqual(["WD0D", "WD08", "WD0E", "WD04", "WD07"]);
    });

    test("toolbar: the app's functions that write are refused with writes off; Refresh runs", async () => {
      expect(await runsOff({ do: "press", id: "f_delete" })).toBe(false);
      expect(await runsOff({ do: "press", id: "f_complete" })).toBe(false);
      expect(await runsOff({ do: "press", id: "salv_wd_export", button: "Send by Email" })).toBe(false);
      expect(await runsOff({ do: "press", id: "f_refresh" })).toBe(true);
    });
  });

  describe("the Export As dialog (SAP-214)", () => {
    const test = on("/sap/bc/webdynpro/ztest/orders-export-as");

    test("read: its file name, format, worksheet, Export and Cancel", async () => {
      const view = (await webdynproLookInFrame(page().mainFrame(), { compact: true }))?.split("\n") ?? [];
      expect(view).toContain('WINDOW popup1  "Export As"');
      expect(view).toContain('filename.1  field  File Name = "export_20261220_093804"  (edit)');
      expect(view).toContain("popup1/btn[0]  button  Export  (emphasized)");
      expect(view).toContain("popup1/btn[1]  button  Cancel");
    });

    test("its format and its Export run with writes off; the app's Delete behind it does not", async () => {
      expect(await runsOff({ do: "combo", id: "file_format", key: "Portable Document Format (*.pdf)" })).toBe(true);
      expect(await act({ do: "combo", id: "file_format", key: "Portable Document Format (*.pdf)" })).toBe('combo "Format" = "Portable Document Format (*.pdf)"; idle');
      expect(await runsOff({ do: "press", id: "popup1/btn[0]" })).toBe(true);
      expect(await act({ do: "press", id: "popup1/btn[0]" })).toBe('press "Export"; idle');
      expect(await clicked()).toEqual(["WDX6", "WDX9", "WDXC"]);
      expect(await runsOff({ do: "press", id: "f_delete" })).toBe(false);
    });
  });

  describe("the settings dialog", () => {
    const test = on("/sap/bc/webdynpro/ztest/orders-settings");

    test("read: its tabs, the view's name, Save, OK, Cancel; the list behind it is said to be behind", async () => {
      const view = (await webdynproLookInFrame(page().mainFrame(), { compact: true }))?.split("\n") ?? [];
      expect(view).toContain('WINDOW popup1  "Settings"');
      expect(view).toContain("tabstrip  tabs  [Column Selection] | Sort | Filter | Display");
      expect(view).toContain('view_name  field  View = "My Orders"  (edit)');
      expect(view).toContain("btn_save  button  Save");
      expect(view).toContain("popup1/btn[0]  button  OK  (emphasized)");
      expect(view).toContain("popup1/btn[1]  button  Cancel");
    });

    test("a tab and Cancel run with writes off; Save and OK do not", async () => {
      expect(await runsOff({ do: "select", id: "tabstrip", value: "Sort" })).toBe(true);
      expect(await act({ do: "select", id: "tabstrip", value: "Sort" })).toBe('select tab "Sort"; idle');
      expect(await runsOff({ do: "press", id: "popup1/btn[1]" })).toBe(true);
      expect(await runsOff({ do: "press", id: "btn_save" })).toBe(false);
      expect(await runsOff({ do: "press", id: "popup1/btn[0]" })).toBe(false);
    });
  });
});
