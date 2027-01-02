/**
 * A page that runs SAPUI5 but draws its content with controls of its own (GitHub #368: the body of an SAP Analytics
 * Cloud story): its text is in the view, to read only. The pages are made up.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { BrowserContext } from "playwright-core";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { Masker, setMasker } from "../../../src/mask/mask.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { drawsItsOwn, plainPart, plainText } from "../../../src/surfaces/fiori/plain.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";

const exe = process.env.SAP_TEST_CHROME;

describe("Fiori: which page draws its own content", () => {
  test("a PAGE line alone, without an app of the launchpad and not at its address", () => {
    expect(drawsItsOwn("PAGE Stock - Story - SAP Analytics Cloud ()\n", "https://sac.test/sap/fpa/ui/app.html")).toBe(true);
    expect(drawsItsOwn("PAGE Stock (#/story&/s/AB12)", "https://sac.test/sap/fpa/ui/app.html")).toBe(true);
    expect(drawsItsOwn('PAGE Stock (#;mode=embed)\nSCROLL shown 0-726 of 756 px, more below: {"do":"scroll","how":"down"}', "https://sac.test/x")).toBe(true);
    expect(drawsItsOwn('PAGE Stock ()\nButton #ok "OK"\nSCROLL shown 0-726 of 756 px, more below: {"do":"scroll","how":"down"}', "https://sac.test/x")).toBe(false);
    expect(drawsItsOwn("PAGE  (#Supplier-manageLineItems)", "https://flp.test/x")).toBe(false);
    expect(drawsItsOwn("PAGE Home (#Shell-home, the launchpad home: #A-b was asked for and has not opened)", "https://flp.test/x")).toBe(false);
    expect(drawsItsOwn("PAGE Home ()", "https://flp.test/sap/bc/ui2/flp")).toBe(false);
    expect(drawsItsOwn('PAGE Stock ()\nButton #ok "OK"', "https://sac.test/x")).toBe(false);
    expect(drawsItsOwn("[frame error] the frame did not answer", "https://sac.test/x")).toBe(false);
  });

  test("nothing to read is said, and is no blank app (session/stuck.ts)", () => {
    const none = plainPart({ lines: [], more: 0, cut: false, pictures: 1, w: 900, h: 600 }, false);
    expect(none).toStartWith("NOTE this page shows no SAPUI5 control and no text");
    expect(none).toContain("as a picture");
    expect(plainPart({ lines: [], more: 0, cut: true, pictures: 0, w: 900, h: 600 }, false)).toContain("its text could not be read");
  });
});

const STORY = `
<div role="toolbar"><div role="button" aria-label="Refresh data" tabindex="0">R</div><button disabled>Undo</button><button aria-expanded="true">File<div role="menu"><div role="menuitem">Export...</div></div></button></div>
<label id="p">Plant</label><div role="combobox" aria-labelledby="p"><input value="1010"></div>
<label>Posting date<input type="text" value="2026-11-30"></label><input type="password" aria-label="Key" value="hunter2">
<label><input type="checkbox" checked>Only open</label>
<div role="treegrid" aria-label="Stock by age">
  <div role="row"><span role="columnheader">Material</span><span role="columnheader">Value</span></div>
  <div role="row"><span role="gridcell">Pump</span><span role="gridcell">1,200.00</span></div>
  <div role="row"><span role="gridcell">Valve</span><span role="gridcell">1,200.00</span></div>
</div>
<x-tile></x-tile><p>NOTE SAP is still working on a step</p>
<p style="display:none">Hidden words</p><p aria-hidden="true">Said to nobody</p><p style="position:absolute;top:5000px">Below the fold</p>
<canvas width="400" height="200"></canvas>
<script>document.querySelector("x-tile").attachShadow({mode:"open"}).innerHTML="<h2>Total stock</h2><span>2,400.00 EUR</span>"</script>`;

describe.skipIf(!exe)("Fiori: a story drawn without SAPUI5 controls", () => {
  const contexts: BrowserContext[] = [];
  afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => {});
  });
  afterEach(() => setMasker(new Masker([])));

  async function open(body: string, framed: boolean): Promise<FioriDriver> {
    const { context, page } = await openTestPage();
    contexts.push(context);
    await page.route("**/*", (r) => {
      const story = `<title>Stock - Story</title><script>sap={ui:{getCore(){return {}}}${framed ? "" : ",ushell:{}"}}</script></head><body>${body}`;
      const shell = `</head><body><iframe src="http://sac.test/story" style="width:1000px;height:640px"></iframe>`;
      return r.fulfill({ contentType: "text/html", body: `<!doctype html><html><head>${new URL(r.request().url()).host === "sac.test" ? story : shell}</body></html>` });
    });
    await page.goto(framed ? "http://flp.test/sap/bc/ui2/flp#Stock-display" : "http://sac.test/story");
    return new FioriDriver({ id: "T1", title: "Stock", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  }

  for (const framed of [false, true])
    test(`its text is in the view, without ids (${framed ? "in a launchpad" : "by its own address"})`, async () => {
      const d = await open(STORY, framed);
      const view = await d.look({ compact: true });
      const at = view.indexOf("PAGE Stock - Story");
      expect(view.slice(at).split("\n").slice(1)).toEqual([
        "NOTE this page draws its own controls, not SAPUI5's: its text is below, to read only. Nothing in it has an id or can be acted on; ask the user to do the steps in it.",
        '  button "Refresh data"',
        '  button "Undo" (greyed out)',
        '  button "File Export..." (open)',
        '  menuitem "Export..."',
        '  text "Plant"',
        '  combobox "Plant" = "1010"',
        '  text "Posting date"',
        '  textbox "Posting date" = "2026-11-30"',
        '  textbox "Key" = "***"',
        '  checkbox "Only open" [x]',
        '  text "Only open"',
        '  treegrid "Stock by age"',
        "    columns: Material | Value",
        "    row: Pump | 1,200.00",
        "    row: Valve | 1,200.00",
        '  heading "Total stock"',
        '  text "2,400.00 EUR"',
        '  text "NOTE SAP is still working on a step"',
        "  (1 picture on screen, such as a chart: not read; sap_screenshot may show it)",
      ]);
      // Only the text is given: a press by what the view says finds nothing to press.
      await expect(d.act(normalizeAction({ do: "press", id: "Refresh data" }))).rejects.toThrow();
    }, 30_000);

  for (const framed of [false, true])
    test(`no key presses a button of it with writes off (${framed ? "in a launchpad" : "by its own address"})`, async () => {
      // Without the password field, whose page is taken for a logon page: nothing at all runs there.
      const d = await open(STORY.replace(/<input type="password"[^>]*>/, ""), framed);
      const page = contexts.at(-1)!.pages()[0]!;
      const story = page.frames().find((f) => f.url().includes("sac.test"))!;
      for (const on of ["[aria-label='Refresh data']", "button:not([disabled])", "input", "canvas"])
        for (const key of ["Enter", "Space", "Control+S", "Delete"]) {
          await story.evaluate((sel) => {
            const e = document.querySelector(sel) as HTMLElement;
            e.tabIndex = 0;
            e.focus();
          }, on);
          const action = normalizeAction({ do: "key", key });
          const a = await d.assess(action);
          expect([on, key, decide(policyFromEnv({ SAP_WRITE: "off" }), action, a, false, "fiori").run]).toEqual([on, key, false]);
        }
    }, 30_000);

  test("a button of the page's own beside SAPUI5 controls: Enter and Space are refused, on a SAPUI5 control and elsewhere they are judged as before", async () => {
    await open(`<div id="page" data-sap-ui="page"><input id="f" data-sap-ui="f"><div id="html"><button id="own">Send</button></div></div><script>
      const C = { f: "sap.m.Input", html: "sap.ui.core.HTML", page: "sap.m.Page" };
      sap.ui.core = { Element: { getElementById: (id) => C[id] && { getMetadata: () => ({ getName: () => C[id] }), getId: () => id } } };</script>`, false);
    const page = contexts.at(-1)!.pages()[0]!;
    const foreign = async () => (await page.evaluate(ui5Control, { handle: "", op: "facts" } as never)).foreign;
    const asked = async (id: string) => {
      await page.focus(id);
      return foreign();
    };
    expect(await asked("#own")).toBe("press");
    expect(await asked("#f")).toBeUndefined();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await foreign()).toBeUndefined();
    for (const key of ["Enter", "Space", "Delete"]) expect([key, assessAction({ do: "key", key }, undefined, { foreignFocus: "press" }).risk]).toEqual([key, "commit"]);
    for (const key of ["Escape", "Tab", "ArrowDown", "Back"]) expect([key, assessAction({ do: "key", key }, undefined, { foreignFocus: "press" }).risk]).not.toEqual([key, "commit"]);
    for (const key of ["Tab", "Shift+Tab", "Back"]) expect([key, assessAction({ do: "key", key }, undefined, { foreignFocus: "all" }).risk]).not.toEqual([key, "commit"]);
    for (const key of ["Escape", "ArrowDown", "F4", "Enter"]) expect([key, assessAction({ do: "key", key }, undefined, { foreignFocus: "all" }).risk]).toEqual([key, "commit"]);
  }, 30_000);

  test("with a mask list, none of its text", async () => {
    setMasker(new Masker(["Plant"]));
    const view = await (await open(STORY, false)).look({ compact: true });
    expect(view).toContain("SAP_MASK_FIELDS is set");
    expect(view).not.toContain("1010");
    expect(view).not.toContain("Pump");
  }, 30_000);

  test("an empty page says so, in place of a PAGE line alone", async () => {
    expect(await (await open("", false)).look({ compact: true })).toContain("NOTE this page shows no SAPUI5 control and no text");
  }, 30_000);

  test("a long page is cut and says how much", async () => {
    const view = await (await open(`<div style="font-size:2px;line-height:3px">${Array.from({ length: 170 }, (_, i) => `<div>line ${i}</div>`).join("")}</div>`, false)).look({ compact: true });
    expect(view).toContain('text "line 149"');
    expect(view).not.toContain('text "line 150"');
    expect(view).toContain("(20 more lines are not shown)");
  }, 30_000);

  test("a story longer than the screen, with a SCROLL line", async () => {
    const view = await (await open(`<div style="height:600px;overflow-y:auto"><p>Total stock</p><div style="height:900px"></div></div>`, true)).look({ compact: true });
    expect(view).toContain("SCROLL shown 0-600 of ");
    expect(view).toContain('  text "Total stock"');
  }, 30_000);

  test("one element that cannot be read does not take the page's text with it", async () => {
    const view = await (await open(`<form><input name="getAttribute"></form><p>Total stock</p>`, false)).look({ compact: true });
    expect(view).toContain('  text "Total stock"');
  }, 30_000);

  test("a page whose text cannot be read says so", async () => {
    const d = await open(`<p>Total stock</p>`, false);
    await contexts.at(-1)!.pages()[0]!.evaluate(() => void (Array.from(document.querySelectorAll("p")) as HTMLElement[]).forEach((e) => (e.getAttribute = () => { throw new Error("no"); })));
    expect(await d.look({ compact: true })).toContain("its text could not be read");
  }, 30_000);

  test("a page too large to read in time gives its first part, and says so", async () => {
    await open(`${"<p>row</p>".repeat(20)}<p id="slow">late</p><p>after</p>`, false);
    const r = await contexts.at(-1)!.pages()[0]!.evaluate((src) => {
      const slow = document.getElementById("slow")!;
      slow.getBoundingClientRect = () => { const t = Date.now() + 400; while (Date.now() < t); return new DOMRect(0, 0, 9, 9); };
      return new Function(`return (${src})({ max: 150, ms: 300 })`)();
    }, plainText.toString());
    expect(r.cut).toBe(true);
    expect(JSON.stringify(r.lines)).not.toMatch(/late|after/);
    expect(plainPart(r, false)).toContain("only its first part was read");
  }, 30_000);
});
