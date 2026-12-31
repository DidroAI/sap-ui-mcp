/**
 * Actions on Web Dynpro screens (SAP-61 stage 3) in a real Chrome, on made-up pages with a fake of Lightspeed
 * (test/helpers/webdynpro-fixtures.ts FAKE_LS): the click lands on the element the id named (by its stable id, never by a
 * DOM id), a field is left after typing, the action waits for the round trip, and ids that name no control, or
 * several, or a control behind a popup, are refused with the reason.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webdynpro/act.test.ts
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { sinceJudged } from "../../../src/act/batch.js";
import { stillWorking } from "../../../src/view/screen.js";
import { ActionError } from "../../../src/core/types.js";
import { afterFirst, clickFailed, inputFailed, tokensGone } from "../../../src/surfaces/webdynpro/act.js";
import { ACT_ATTR, type MarkRequest, markWda } from "../../../src/surfaces/webdynpro/controls.js";
import { wdaInFlight, wdaWait, watchWda } from "../../../src/surfaces/webdynpro/idle.js";
import { webdynproActInFrame, webdynproAssessInFrame, webdynproLookInFrame } from "../../../src/surfaces/webdynpro/driver.js";
import { WDA_CONFIRM, wdaActPage, wdaKeysPage, wdaTokenPage, FAKE_LS } from "../../helpers/webdynpro-fixtures.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage, rejected } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
// Each action waits for its round trip (150 ms here) and a quiet moment after it.
setDefaultTimeout(30_000);
const off = policyFromEnv({ SAP_WRITE: "off" });

interface Ev {
  type: string;
  dom: string;
  sid: string;
  text: string;
  row: string | null;
  value?: string;
  /** A hotkey pressed: "Ctrl+C". */
  key?: string;
}

/** Controls without a stable id, each labelled as Web Dynpro labels it: by an element beside it, or not at all (the unit). */
const NO_IDS = `<label id="WD70-l" ct="L" lsdata="{1:'WD70',3:'Quantity:'}" for="WD70">Quantity:</label><input id="WD70" ct="I" lsdata="{}" type="text" value="">
<input id="WD71" ct="I" lsdata="{}" type="text" value="">
<label id="WD72-l" ct="L" lsdata="{1:'WD72',3:'Urgent'}" for="WD72">Urgent</label><span id="WD72" ct="C" role="checkbox" aria-checked="false" style="display:inline-block;width:16px;height:16px"></span>
<label id="WD73-l" ct="L" lsdata="{1:'WD73',3:'Status'}" for="WD73">Status</label><input id="WD73" ct="CB" lsdata='{"3":"WD74"}' role="combobox" type="text" readonly value="Open">
<div id="WD74" ct="LIB_P" style="display:none"><div id="WD75" ct="LIB_I" role="option" data-itemvalue1="Open" data-itemkey="O">Open</div><div id="WD76" ct="LIB_I" role="option" data-itemvalue1="Done" data-itemkey="D">Done</div></div>`;

describe.skipIf(!exe)("Web Dynpro actions in a real Chrome", () => {
  let server: ReturnType<typeof Bun.serve>;
  let base = "";
  const pages: Record<string, string> = {
    "/sap/bc/webdynpro/ztest/act": wdaActPage(),
    "/sap/bc/webdynpro/ztest/keys": wdaKeysPage(),
    "/sap/bc/webdynpro/ztest/token": wdaTokenPage(),
    "/sap/bc/webdynpro/ztest/token-stuck": wdaTokenPage({ stuck: true }),
    "/sap/bc/webdynpro/ztest/token-error": wdaTokenPage({ error: true }),
    "/sap/bc/webdynpro/ztest/token-behind": wdaTokenPage({ behind: true }),
    "/sap/bc/webdynpro/ztest/token-two": wdaTokenPage({ tokens: ["*", "4500*"] }),
    "/sap/bc/webdynpro/ztest/token-loses": wdaTokenPage({ losesInput: true }),
    "/sap/bc/webdynpro/ztest/token-covered": wdaTokenPage({ coveredAfter: true }),
    "/sap/bc/webdynpro/ztest/token-locked": wdaTokenPage({ lockedOnClick: true }),
    "/sap/bc/webdynpro/ztest/no-ids": wdaTokenPage({ noIds: true, lifts: true }).replace("</body>", `${NO_IDS}</body>`),
    "/sap/bc/webdynpro/ztest/single": wdaTokenPage({ noIds: true, lifts: true, single: true, tokens: ["0L (Ledger 0L)"] }),
    "/sap/bc/webdynpro/ztest/confirm": WDA_CONFIRM.replace("</body>", `<div id="ur-loading" ct="LA" style="display:none"></div>${FAKE_LS}</body>`),
  };

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        // A round trip: SAP answers after a while.
        if (path === "/wd-post") {
          await Bun.sleep(150);
          return new Response("ok");
        }
        // A request that takes a while: Web Dynpro still working on a step.
        if (path === "/wd-slow") {
          await Bun.sleep(1500);
          return new Response("ok");
        }
        // A stream that stays open (server-sent events): no round trip.
        if (path === "/wd-stream") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("data: hi\n\n")) }), { headers: { "content-type": "text/event-stream" } });
        return new Response(pages[path] ?? "<!doctype html><title>Not SAP</title>", { headers: { "content-type": "text/html" } });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => {
    server?.stop(true);
  });

  // Each test has a context and page of its own on the shared Chrome, so the tests run at once. A test that shortens a
  // wait does it for its page alone (wdaWait.pages).
  const { test: own, current: S } = concurrentTests(() => ({}) as { context?: BrowserContext; page?: Page }, (s) => s.context?.close());
  /** The test's page. */
  const pg = (): Page => {
    const p = S().page;
    if (!p) throw new Error("no page open: open(path) first");
    return p;
  };
  /** Opens `path` in a page of the test's own, in place of the one it had. */
  async function open(path: string): Promise<void> {
    await S().context?.close();
    Object.assign(S(), await openTestPage({ viewport: { width: 1400, height: 2400 } }));
    await pg().goto(`${base}${path}?sap-client=100`);
  }
  /** The tests of a group, each on a page of its own at `path`. */
  const on = (path: string) => (name: string, fn: () => Promise<unknown>, timeout?: number) =>
    own(name, async () => {
      await open(path);
      await fn();
    }, timeout);
  const events = (): Promise<Ev[]> => pg().evaluate(() => (window as unknown as { __events: Ev[] }).__events);
  const posts = (): Promise<{ posts: number; answered: number }> => pg().evaluate(() => ({ posts: (window as unknown as { __posts: number }).__posts, answered: (window as unknown as { __answered: number }).__answered }));
  const act = (raw: Record<string, unknown>) => webdynproActInFrame(pg().mainFrame(), normalizeAction(raw));
  const assess = (raw: Record<string, unknown>) => webdynproAssessInFrame(pg().mainFrame(), normalizeAction(raw));

  describe("the object page", () => {
    const test = on("/sap/bc/webdynpro/ztest/act");

    test("press: the click lands on the control the handle names, and the answer waits for the round trip", async () => {
      expect(await act({ do: "press", id: "fpm_ca_toolbar_element_id_36" })).toBe('press "Copy"; idle');
      const [e] = await events();
      expect(e).toMatchObject({ type: "click", dom: "WD04", sid: "fpm_ovp_component./ztest/order:page_header.fpm_ca_toolbar_element_id_36" });
      // The POST was answered (150 ms) and the busy indicator gone before the action answered.
      expect(await posts()).toEqual({ posts: 1, answered: 1 });
      expect(await pg().locator("#ur-loading").isVisible()).toBe(false);
    });

    test("the judge resolves a handle to the whole stable id; the action with it runs on that control", async () => {
      const a = await assess({ do: "press", id: "fpm_ca_toolbar_element_id_2" });
      expect(a.resolved).toBe("fpm_ovp_component./ztest/order:page_header.fpm_ca_toolbar_element_id_2");
      expect(a.reason).toBe('button "Edit": opens the object for editing');
      expect(decide(off, normalizeAction({ do: "press", id: "fpm_ca_toolbar_element_id_2" }), a).run).toBe(false);
      await act({ do: "press", id: a.resolved });
      expect((await events())[0]?.dom).toBe("WD03");
    });

    test("an id judged is not acted on when the control is gone, even if another now ends the same", async () => {
      const a = await assess({ do: "press", id: "fpm_ca_toolbar_element_id_2" });
      // The screen changes: Edit goes, a control of another view with the same last segment comes.
      await pg().evaluate(() => {
        const old = document.getElementById("WD03") as HTMLElement;
        const n = old.cloneNode(true) as HTMLElement;
        n.removeAttribute(old.getAttributeNames().find((x) => x.startsWith("data-cust-sid")) as string);
        n.setAttribute("data-cust-sidother_view.fpm_ca_toolbar_element_id_2", "");
        n.id = "WD99";
        n.setAttribute("lsdata", '{"0":"Delete"}');
        old.replaceWith(n);
      });
      expect(await rejected(act({ do: "press", id: a.resolved }))).toThrow(/^No control "fpm_ovp_component.*" on this screen/);
      expect(await events()).toEqual([]);
    });

    test("the element of a DOM id is checked before it is marked: a control drawn again under the same DOM id is not used", async () => {
      const req: MarkRequest = { dom: "WD03", sid: "fpm_ovp_component./ztest/order:page_header.fpm_ca_toolbar_element_id_36", kind: "button", label: "Copy", part: "self", attr: ACT_ATTR };
      const r = await pg().evaluate(markWda, req);
      expect(r).toBe("the screen changed under it: look again");
      expect(await pg().locator(`[${ACT_ATTR}]`).count()).toBe(0);
    });

    test("ids that name nothing, several controls, or one rendering's DOM id: refused with the reason", async () => {
      expect(await rejected(act({ do: "press", id: "WD03" }))).toThrow('"WD03" is Web Dynpro\'s id of one rendering: it changes with every round trip. Use an id from sap_look.');
      expect(await rejected(assess({ do: "press", id: "WD03" }))).toThrow("id of one rendering");
      expect(await rejected(act({ do: "press", id: "btn_same" }))).toThrow('"btn_same" names 2 controls on this screen: v_one.btn_same, v_two.btn_same. Use one of these ids.');
      expect(await rejected(act({ do: "press", id: "fpm_ca_toolbar_element_id_99" }))).toThrow(/^No control "fpm_ca_toolbar_element_id_99" on this screen \(closest: /);
      expect(await act({ do: "press", id: "a:v_one.btn_same" })).toBe('press "One"; idle');
      expect(await events()).toHaveLength(1);
    });

    test("greyed out, read-only, and actions a control does not take: refused, nothing clicked", async () => {
      expect(await rejected(act({ do: "press", id: "btn_print" }))).toThrow("button btn_print is greyed out: it cannot be used now.");
      expect(await rejected(act({ do: "set", id: "fgl2_7c3d2f11", value: "SHIP" }))).toThrow("field fgl2_7c3d2f11 is read-only: it cannot be typed into.");
      expect(await rejected(act({ do: "check", id: "chk_hazard", value: false }))).toThrow("checkbox chk_hazard is read-only.");
      expect(await rejected(act({ do: "set", id: "fpm_ca_toolbar_element_id_2", value: "x" }))).toThrow('"set" does not work on button fpm_ca_toolbar_element_id_2. Use press');
      expect(await rejected(act({ do: "okcode", value: "/n" }))).toThrow('"okcode" does not work in a Web Dynpro app.');
      expect(await events()).toEqual([]);
    });

    test("set: types the value and leaves the field with Tab, which is when Web Dynpro takes it; then the focus is back in it", async () => {
      expect(await act({ do: "set", id: "fgl2_20ac4711.1", value: "ZT01" })).toBe('set "Carrier" = "ZT01"; idle');
      expect(await pg().locator("#WD1A").inputValue()).toBe("ZT01");
      // Live, S/4 2026-12-06: after Tab, Enter landed on the control after the field (a link, a dropdown). Back in
      // the field, a key after the set is judged, and lands, in the field the agent set.
      expect(await pg().evaluate(() => document.activeElement?.id)).toBe("WD1A");
      expect((await assess({ do: "key", key: "Enter" })).reason).toContain('in field "Carrier"');
      const ev = await events();
      expect(ev.find((e) => e.type === "change")).toMatchObject({ dom: "WD1A", value: "ZT01" });
      expect(ev.some((e) => e.type === "Enter")).toBe(false);
      expect(await posts()).toEqual({ posts: ev.length, answered: ev.length });
    });

    test("set: a password field is refused, nothing typed (its value would reach the ledger and history)", async () => {
      await pg().evaluate(() => ((document.getElementById("WD1A") as HTMLInputElement).type = "password"));
      expect(await rejected(act({ do: "set", id: "fgl2_20ac4711.1", value: "Hunter2!" }))).toThrow("fgl2_20ac4711.1 is a password field: this server never types a password. Type it yourself.");
      expect(await pg().locator("#WD1A").inputValue()).toBe("");
      expect((await events()).some((e) => e.type === "change")).toBe(false);
    });

    test("f4: F4 in the field the id names", async () => {
      expect(await act({ do: "f4", id: "fgl2_20ac4711.1" })).toBe('f4 on "Carrier"; idle');
      expect((await events()).find((e) => e.type === "F4")?.dom).toBe("WD1A");
      expect(await rejected(act({ do: "f4", id: "fgl2_8d3d2f11" }))).toThrow("has no value help");
    });

    test("f4, and select with an entry, on a dropdown run as its combo, as the judge rated them (MDG inbox field test)", async () => {
      expect(await act({ do: "f4", id: "ddlb_priority" })).toBe("combo ddlb_priority: nothing chosen. Entries: High | Normal | Low");
      const a = await assess({ do: "select", id: "ddlb_priority", value: "Low" });
      expect([a.risk, decide(off, normalizeAction({ do: "select", id: "ddlb_priority", value: "Low" }), a).run]).toEqual(["navigate", true]);
      expect(await act({ do: "select", id: a.resolved ?? "ddlb_priority", value: "Low" })).toBe('combo "Priority" = "Low"; idle');
      expect(await pg().locator("#WD1E").inputValue()).toBe("Low");
    });

    test("a field a frame covers: the set fails in words, not with Playwright's call log (OE-wda-tm-fo-compare)", async () => {
      // As live: an empty frame of Lightspeed's lies over the app and takes the click.
      await pg().evaluate(() => document.body.insertAdjacentHTML("beforeend", '<iframe id="id1797-frame" src="about:blank" style="position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:9999;border:0"></iframe>'));
      wdaWait.pages.set(pg(), { clickMs: 1500 });
      const said = await act({ do: "set", id: "fgl2_20ac4711.1", value: "CARRIER1" }).then(() => "", (e: Error) => e.message);
      expect(said).toBe("The click did not reach the control: a popup or a menu covers it, so nothing was sent. Look again, and close what is on top first.");
      expect(said).not.toContain("Call log");
    }, 30_000);

    test("combo: opens the list and picks the entry; an entry it does not have is said with the entries", async () => {
      expect(await act({ do: "combo", id: "ddlb_priority" })).toBe("combo ddlb_priority: nothing chosen. Entries: High | Normal | Low");
      expect(await act({ do: "combo", id: "ddlb_priority", key: "high" })).toBe('combo "Priority" = "High"; idle');
      expect(await pg().locator("#WD1E").inputValue()).toBe("High");
      expect(await rejected(act({ do: "combo", id: "ddlb_priority", key: "Urgent" }))).toThrow('No entry "Urgent" in dropdown ddlb_priority. Entries: High | Normal | Low.');
    });

    test("combo: a text two entries share chooses neither and names their keys; a key chooses its own entry", async () => {
      // Low (key 3) made a second "Normal": entries may share a text (VF01's G2 and JGL, both "Credit Memo").
      await pg().evaluate(() => {
        const it = document.getElementById("WD22") as HTMLElement;
        it.setAttribute("data-itemvalue1", "Normal");
        it.textContent = "Normal";
      });
      expect(await rejected(act({ do: "combo", id: "ddlb_priority", key: "Normal" }))).toThrow('"Normal" is the text of more than one entry (keys 2, 3): nothing was chosen. Choose by key.');
      expect((await events()).some((e) => e.dom === "WD21" || e.dom === "WD22")).toBe(false);
      expect(await act({ do: "combo", id: "ddlb_priority", key: "3" })).toBe('combo "Priority" = "Normal"; idle');
      expect((await events()).filter((e) => e.dom === "WD21" || e.dom === "WD22").map((e) => e.dom)).toEqual(["WD22"]);
    });

    test("combo: a part of a text chooses the one entry that has it; several are refused by name, and a part of a key names none", async () => {
      await pg().evaluate(() => {
        for (const [dom, key, text] of [["WD20", "ZNLO", "Normal (old)"], ["WD21", "2", "Normal"], ["WD22", "3", "Not urgent"]] as const) {
          const it = document.getElementById(dom) as HTMLElement;
          it.setAttribute("data-itemkey", key);
          it.setAttribute("data-itemvalue1", text);
          it.textContent = text;
        }
      });
      expect(await rejected(act({ do: "combo", id: "ddlb_priority", key: "Nor" }))).toThrow('"Nor" fits more than one entry: "Normal (old)" (ZNLO), "Normal" (2). Nothing was chosen. Choose by key or by the whole text.');
      expect(await rejected(act({ do: "combo", id: "ddlb_priority", key: "ZN" }))).toThrow('No entry "ZN" in dropdown ddlb_priority');
      expect(await act({ do: "combo", id: "ddlb_priority", key: "Normal" })).toBe('combo "Priority" = "Normal"; idle');
      expect(await act({ do: "combo", id: "ddlb_priority", key: "urgent" })).toBe('combo "Priority" = "Not urgent"; idle');
      expect((await events()).filter((e) => /^WD2[012]$/.test(e.dom)).map((e) => e.dom)).toEqual(["WD21", "WD22"]);
    });

    test("check: clicks only when the box is not as asked", async () => {
      expect(await act({ do: "check", id: "chk_urgent", value: true })).toBe('check "Urgent" on; idle');
      expect(await act({ do: "check", id: "chk_urgent", value: true })).toBe('check "Urgent": already checked');
      expect(await pg().locator("#WD80").getAttribute("aria-checked")).toBe("true");
      expect((await events()).filter((e) => e.dom === "WD80")).toHaveLength(1);
      expect(await rejected(act({ do: "check", id: "chk_urgent", value: "maybe" }))).toThrow("says neither on nor off");
      expect(await act({ do: "check", id: "chk_urgent", value: "off" })).toBe('check "Urgent" off; idle');
    });

    test("select a tab by its name; a name it does not have lists the tabs", async () => {
      expect(await act({ do: "select", id: "panel_stack_1_col_1_row_1", value: "items" })).toBe('select tab "Items"; idle');
      expect((await events())[0]).toMatchObject({ type: "click", text: "Items" });
      expect(await rejected(act({ do: "select", id: "panel_stack_1_col_1_row_1", value: "Costs" }))).toThrow("No tab \"Costs\" in panel_stack_1_col_1_row_1. Tabs: General Data | Items | Notes.");
    });

    test("press with button: an entry of the button's menu", async () => {
      expect(await act({ do: "press", id: "fpm_ca_toolbar_element_id_23", button: "consistency" })).toBe('press "Check" > "Consistency"; idle');
      const ev = await events();
      expect(ev.map((e) => e.dom)).toEqual(["WD05", "WD41"]);
      expect(await rejected(act({ do: "press", id: "fpm_ca_toolbar_element_id_36", button: "Once" }))).toThrow("has no menu");
    });

    test("a menu entry is pressed only by its whole text: the judge rated that text", async () => {
      expect(await rejected(act({ do: "press", id: "fpm_ca_toolbar_element_id_23", button: "Consist" }))).toThrow('No entry "Consist" in the menu of fpm_ca_toolbar_element_id_23. Entries: Consistency | Capacity (greyed out).');
      // The menu was opened and closed again: nothing in it was clicked.
      expect((await events()).map((e) => e.dom)).toEqual(["WD05"]);
    });

    test("a greyed-out menu entry is refused at once, not waited for", async () => {
      // Live, S/4 TM 2026-12-06: Check > Document in display waited 8 s for the click to time out. Now the mark says
      // why (not "did not take the click in time"), and no click is tried.
      expect(await rejected(act({ do: "press", id: "fpm_ca_toolbar_element_id_23", button: "Capacity" }))).toThrow('fpm_ca_toolbar_element_id_23: menu entry "Capacity" is greyed out: SAP does not offer it on this screen now, so it was not pressed.');
      expect((await events()).map((e) => e.dom)).toEqual(["WD05"]);
    });

    test("a menu that opens while Web Dynpro is still working: its entry is not clicked, and the answer does not say it was pressed", async () => {
      // The round trip's wait, 1.5 s on this page only (not 60 s): "still working after 2 s".
      wdaWait.pages.set(pg(), { idleMs: 1500 });
      // The busy indicator stays on show after the menu button's click.
      await pg().evaluate(() =>
        document.getElementById("WD05")?.addEventListener("click", () => setInterval(() => ((document.getElementById("ur-loading") as HTMLElement).style.display = "block"), 10)),
      );
      expect(await rejected(act({ do: "press", id: "fpm_ca_toolbar_element_id_23", button: "Consistency" }))).toThrow(
        'The menu of fpm_ca_toolbar_element_id_23 was opened, but then: Web Dynpro is still working after 2 s, so "Consistency" was not pressed. Look again in a moment, then press it again.',
      );
      expect((await events()).map((e) => e.dom)).toEqual(["WD05"]);
    });

    test("a dropdown list that opens while Web Dynpro is still working: its entry is not clicked, and the answer does not say it was chosen", async () => {
      wdaWait.pages.set(pg(), { idleMs: 1500 });
      // The busy indicator stays on show after the dropdown's click.
      await pg().evaluate(() =>
        document.getElementById("WD1E")?.addEventListener("click", () => setInterval(() => ((document.getElementById("ur-loading") as HTMLElement).style.display = "block"), 10)),
      );
      expect(await rejected(act({ do: "combo", id: "ddlb_priority", key: "High" }))).toThrow(
        'The list of dropdown ddlb_priority was opened, but then: Web Dynpro is still working after 2 s, so "High" was not chosen. Look again in a moment, then choose it again.',
      );
      expect((await events()).map((e) => e.dom)).toEqual(["WD1E"]);
      expect(await pg().locator("#WD1E").inputValue()).toBe("Normal");
    });

    test("a stream the page keeps open (server-sent events) does not keep an action waiting for its round trip", async () => {
      // Requests are counted from the first action on: the stream opens after it.
      watchWda(pg());
      await pg().evaluate(() => void ((window as unknown as { __es: EventSource }).__es = new EventSource("/wd-stream")));
      // Open: its request was made (and its event reached watchWda before this answer).
      await pg().waitForFunction(() => (window as unknown as { __es: EventSource }).__es.readyState === EventSource.OPEN);
      expect(wdaInFlight(pg().mainFrame())).toBe(false);
      // Not waited for: a wait on the stream would end at the round trip's timeout (10 s on this page), with "still
      // working" in place of "idle". The answer says so, however long a loaded machine takes to give it.
      wdaWait.pages.set(pg(), { idleMs: 10_000 });
      expect(await act({ do: "press", id: "fpm_ca_toolbar_element_id_36" })).toBe('press "Copy"; idle');
    });

    test("a hotkey goes to the page, and the judge took it for a press of its button", async () => {
      expect(await assess({ do: "key", key: "Ctrl+C" })).toMatchObject({ risk: "commit", reason: 'key Control+c presses button "Copy": names a function that acts ("copy")' });
      expect(await act({ do: "key", key: "Ctrl+C" })).toBe("key Control+c; idle");
      expect(await events()).toEqual([{ type: "hotkey", key: "Ctrl+C" } as Ev]);
    });

    test("dblclick on a button is one click: the judge rated one press", async () => {
      expect(await act({ do: "dblclick", id: "lnk_carrier" })).toBe('press "Carrier Details"; idle');
      expect((await events()).map((e) => e.type)).toEqual(["click"]);
    });

    test("a link", async () => {
      expect(await act({ do: "press", id: "lnk_carrier" })).toBe('press "Carrier Details"; idle');
      expect((await events())[0]?.dom).toBe("WD83");
    });

    test("tree: open and close a node by its row, a leaf says so, select a row by its selector", async () => {
      expect(await act({ do: "tree", id: "dynamic_table", row: 1 })).toBe("tree expand dynamic_table row 1; idle");
      expect(await act({ do: "tree", id: "dynamic_table", row: 1, how: "expand" })).toBe("tree dynamic_table row 1: already open");
      expect(await act({ do: "tree", id: "dynamic_table", node: "0", how: "collapse" })).toBe("tree collapse dynamic_table row 0; idle");
      expect(await act({ do: "tree", id: "dynamic_table", row: 2, how: "expand" })).toBe("tree dynamic_table row 2: a leaf, nothing to expand");
      expect(await act({ do: "select", id: "dynamic_table", row: 2 })).toBe("select dynamic_table row 2; idle");
      expect(await act({ do: "tree", id: "dynamic_table", row: 1, how: "select" })).toBe("select dynamic_table row 1: already selected");
      expect((await events()).map((e) => e.row)).toEqual(["2", "1", "3"]);
      expect(await rejected(act({ do: "tree", id: "dynamic_table", row: 7 }))).toThrow("dynamic_table: the table has 3 rows (0 to 2).");
    });

    test("scroll: to a row, next, last, first; select scrolls to a row not on show itself", async () => {
      // The fake table moves at each wheel turn and asks the server for nothing: no wait of 200 ms after each of the 33
      // rounds of turns for a request that never comes.
      wdaWait.pages.set(pg(), { wheelLeadMs: 20 });
      expect(await act({ do: "scroll", id: "stops", to: 12 })).toBe("scroll stops: rows 12 to 16 of 30 on show");
      expect(await act({ do: "scroll", id: "stops", to: "next" })).toBe("scroll stops: rows 17 to 21 of 30 on show");
      expect(await act({ do: "scroll", id: "stops", to: "last" })).toBe("scroll stops: rows 25 to 29 of 30 on show");
      expect(await act({ do: "scroll", id: "stops", to: "prev" })).toBe("scroll stops: rows 20 to 24 of 30 on show");
      expect(await act({ do: "scroll", id: "stops", to: "first" })).toBe("scroll stops: rows 0 to 4 of 30 on show");
      // Live, S/4 2026-12-06: a row read further down was refused with "scroll to it first"; a scroll only reads.
      expect(await act({ do: "select", id: "stops", row: 8 })).toBe("select stops row 8; idle");
      expect((await events()).at(-1)?.row).toBe("9");
      await act({ do: "scroll", id: "stops", to: "last" });
      expect(await act({ do: "select", id: "stops", row: 2 })).toBe("select stops row 2; idle");
      expect((await events()).at(-1)?.row).toBe("3");
      expect(await rejected(act({ do: "select", id: "stops", row: 30 }))).toThrow("stops: the table has 30 rows (0 to 29).");
    });

    test("a click that fails after select scrolled the table says the table moved, not that nothing was sent", async () => {
      // Something covers the table once it is at row 20: the click on the row cannot land.
      await pg().evaluate(() => {
        const t = document.getElementById("WD90") as HTMLElement;
        new MutationObserver(() => {
          if (t.dataset.first === "20" && !document.getElementById("cover")) document.body.insertAdjacentHTML("beforeend", '<div id="cover" style="position:fixed;inset:0;z-index:9999"></div>');
        }).observe(t, { attributes: true, attributeFilter: ["data-first"] });
      });
      // The click is tried for 3 s, not 8 s, before it fails; no wait for a request after the wheel turns.
      wdaWait.pages.set(pg(), { clickMs: 3000, wheelLeadMs: 20 });
      // Awaited before expect: a long action under expect().rejects starves the event loop in bun.
      const said = await act({ do: "select", id: "stops", row: 20 }).then(() => "", (e: Error) => e.message);
      expect(said).toBe("stops was scrolled to row 20, but then: The click did not reach the control: a popup or a menu covers it. Look again, and close what is on top first.");
    }, 60_000);

    test("sap_look with rows reads the rows asked for", async () => {
      const r = await webdynproLookInFrame(pg().mainFrame(), { id: "stops", rows: { from: 27, to: 40 } });
      expect(r?.split("\n")).toEqual(['stops  table  "Stops"  rows 30 (visible 5); columns: Stop', "  row 27: Stop 27", "  row 28: Stop 28", "  row 29: Stop 29"]);
    });
  });

  describe("split buttons and keys", () => {
    const test = on("/sap/bc/webdynpro/ztest/keys");

    test("a split button's main part runs its own action: judged by its text; its menu opens on its other part", async () => {
      // Live capture, S/4 TM cockpit: ct=B with lsdata 13 and 15, its menu on <id>-sec.
      const a = await assess({ do: "press", id: "fpm_ca_toolbar_element_id_31" });
      expect([a.risk, decide(off, normalizeAction({ do: "press", id: "fpm_ca_toolbar_element_id_31" }), a).run]).toEqual(["commit", false]);
      expect(await webdynproLookInFrame(pg().mainFrame())).toContain("Follow Up  (menu, split)");
      expect(await act({ do: "press", id: "fpm_ca_toolbar_element_id_31", button: "Display Freight Unit" })).toBe('press "Follow Up" > "Display Freight Unit"; idle');
      // The main part was never clicked.
      expect((await events()).map((e) => e.dom)).toEqual(["WD72-sec", "WD74"]);
    });

    test('an empty "button" is a plain press of the split button, judged and run as one', async () => {
      const raw = { do: "press", id: "fpm_ca_toolbar_element_id_31", button: "" };
      const a = await assess(raw);
      expect([a.risk, decide(off, normalizeAction(raw), a).run]).toEqual(["commit", false]);
      expect(await act(raw)).toBe('press "Follow Up"; idle');
      expect((await events()).map((e) => e.dom)).toEqual(["WD72"]);
    });

    test("Space on a button the screen does not read (in a cell, a split button's root) is unknown, not the list's or the tabs'", async () => {
      const space = { do: "key", key: "Space" };
      await pg().focus("#WD77");
      expect(await assess(space)).toMatchObject({ risk: "commit", reason: expect.stringContaining("does not read") });
      await pg().focus("#WD72-r");
      expect((await assess(space)).risk).toBe("commit");
      // A cell's text: Space selects the row.
      await pg().focus("#WD76");
      expect(await assess(space)).toMatchObject({ risk: "navigate", reason: 'key Space in table ""' });
    });
  });

  describe("token fields and the error page (SAP-157)", () => {
    const test = own;
    const look = () => webdynproLookInFrame(pg().mainFrame());
    test('set "" on a token field removes its token, and says so; the view shows the field empty', async () => {
      // Field test 2026-12-16 (wda-epm-po): set "" answered `set "Purchase Order ID" = ""; idle`, and the token "*" stayed.
      await open("/sap/bc/webdynpro/ztest/token");
      expect(await look()).toContain('tk_attr_10  field  Purchase Order ID = "*"  (edit, f4)');
      expect(await act({ do: "set", id: "tk_attr_10", value: "" })).toBe('set "Purchase Order ID" = "" (its token "*" removed); idle');
      expect(await look()).toContain('tk_attr_10  field  Purchase Order ID = ""  (edit, f4)');
      // A field without tokens is set as before.
      expect(await act({ do: "set", id: "tk_attr_3", value: "ACME*" })).toBe('set "Supplier Name" = "ACME*"; idle');
    });

    test("a token Web Dynpro does not remove: the answer says so, with the way that works", async () => {
      await open("/sap/bc/webdynpro/ztest/token-stuck");
      const refusal = (v: string) => `"${v}" was not typed into tk_attr_10: the field still holds "*": Web Dynpro did not remove this token. Open its value help ({"do":"f4","id":"tk_attr_10"}) and remove the condition there.`;
      expect(await rejected(act({ do: "set", id: "tk_attr_10", value: "" }))).toThrow(refusal(""));
      // The same text as the token it could not remove: not "removed" (review of #214: the field then held "*; *").
      expect(await rejected(act({ do: "set", id: "tk_attr_10", value: "*" }))).toThrow(refusal("*"));
      expect(await look()).toContain('tk_attr_10  field  Purchase Order ID = "*"  (edit, f4)');
    });

    test("two tokens: each is removed, and the answer names both", async () => {
      await open("/sap/bc/webdynpro/ztest/token-two");
      expect(await act({ do: "set", id: "tk_attr_10", value: "45*" })).toBe('set "Purchase Order ID" = "45*" (its tokens "*", "4500*" removed); idle');
      expect(await look()).toContain('tk_attr_10  field  Purchase Order ID = "45*"  (edit, f4)');
    });

    test("a step that fails after a token went says that it went, not that nothing was sent", async () => {
      await open("/sap/bc/webdynpro/ztest/token-loses");
      const e = await act({ do: "set", id: "tk_attr_10", value: "45*" }).then(
        () => undefined,
        (x: Error) => x,
      );
      expect(e?.message).toStartWith('its token "*" removed, but then: tk_attr_10: ');
      expect(e?.message).not.toContain("nothing was sent");
    });

    test("an input Playwright cannot give after a token went (the field covered) says the token went, in one line", async () => {
      // Review of #325: the token's round trip went, then a frame over the app made the typing click time out; the
      // answer said "so nothing was sent", without the token.
      await open("/sap/bc/webdynpro/ztest/token-covered");
      wdaWait.pages.set(pg(), { clickMs: 1500 });
      const e = await act({ do: "set", id: "tk_attr_10", value: "45*" }).then(
        () => undefined,
        (x: Error) => x,
      );
      expect(e?.message).toBe('its token "*" removed, but then: The click did not reach the control: a popup or a menu covers it. Look again, and close what is on top first.');
      expect((await posts()).posts).toBeGreaterThan(0);
    });

    test("typing that times out after the action's click made a round trip does not say nothing was sent", async () => {
      await open("/sap/bc/webdynpro/ztest/token-locked");
      wdaWait.pages.set(pg(), { clickMs: 1500 });
      const e = await act({ do: "set", id: "tk_attr_3", value: "ACME*" }).then(
        () => undefined,
        (x: Error) => x,
      );
      expect((await posts()).posts).toBeGreaterThan(0);
      expect(e?.message).toBe("The control did not take the typing in time; a request of this action had gone to SAP before. Look again.");
    });

    test("an error page over the app is in the view, and an action on the app is refused at once, not after a click timed out", async () => {
      // Field test 2026-12-16 (Opus, wda-epm-po): a 500 after Go answered "CHANGED 0 of 31 lines"; the next f4 waited
      // 8 s on "<iframe id="--ls-errorFrame"> intercepts pointer events"; a screenshot showed the error.
      await open("/sap/bc/webdynpro/ztest/token-error");
      await pg().waitForFunction(() => (document.getElementById("--ls-errorFrame") as HTMLIFrameElement).contentDocument?.body?.innerText.includes("500"));
      const view = (await look()) ?? "";
      expect(view.split("\n")[1]).toBe('ERROR PAGE  "500 Internal Server Error Invalid value in OPTION field"  Web Dynpro shows this server error over the app, which takes no input now: start the app again.');
      const t0 = Date.now();
      expect(await rejected(act({ do: "f4", id: "tk_attr_3" }))).toThrow('Nothing was sent: Web Dynpro shows a server error over the app ("500 Internal Server Error Invalid value in OPTION field"), and the app takes no input. Start the app again.');
      // Refused before a click was tried: no wait for the click's 8 s (CLICK_MS) on the error frame (a bound with room
      // for a loaded machine: it was 2 s), and nothing was marked to be clicked.
      expect(Date.now() - t0).toBeLessThan(6000);
      expect(await pg().locator(`[${ACT_ATTR}]`).count()).toBe(0);
      expect(await events()).toEqual([]);
      // A key goes past the error page to the app behind it: refused as well (review of #214: Enter made a round trip).
      await pg().focus("#WD53-input");
      for (const key of ["Enter", "Backspace"]) expect(await rejected(act({ do: "key", key }))).toThrow(/^Nothing was sent: Web Dynpro shows a server error over the app/);
      expect(await posts()).toEqual({ posts: 0, answered: 0 });
    });

    test("a hidden error frame (always in the page) is not an error page", async () => {
      await open("/sap/bc/webdynpro/ztest/token");
      expect(await look()).not.toContain("ERROR PAGE");
      // One with the window's size behind the app covers nothing: the app takes its keys and clicks.
      await open("/sap/bc/webdynpro/ztest/token-behind");
      expect(await look()).not.toContain("ERROR PAGE");
      expect(await act({ do: "set", id: "tk_attr_3", value: "ACME*" })).toBe('set "Supplier Name" = "ACME*"; idle');
      expect(await act({ do: "key", key: "Enter" })).toStartWith("key Enter; ");
    });
  });

  describe("controls without a stable id (#366)", () => {
    const test = on("/sap/bc/webdynpro/ztest/no-ids");
    const fields = async () => ((await webdynproLookInFrame(pg().mainFrame())) ?? "").split("\n").filter((l) => / {2}(field|dropdown|checkbox) {2}/.test(l));

    test("a field, a checkbox and a dropdown labelled by an element beside them are acted on", async () => {
      expect(await act({ do: "set", id: "main/fld[1]", value: "Miller" })).toBe('set "Supplier Name" = "Miller"; idle');
      expect(await act({ do: "set", id: "main/fld[2]", value: "5" })).toBe('set "Quantity" = "5"; idle');
      expect(await act({ do: "set", id: "main/fld[3]", value: "PC" })).toBe('set "Quantity (2)" = "PC"; idle');
      expect(await act({ do: "f4", id: "main/fld[1]" })).toBe('f4 on "Supplier Name"; idle');
      expect(await act({ do: "check", id: "main/chk[0]", value: true })).toBe('check "Urgent" on; idle');
      expect(await act({ do: "combo", id: "main/cmb[0]", key: "Done" })).toContain("Done");
      expect(await fields()).toEqual([
        'main/fld[0]  field  Purchase Order ID = "*"  (edit, f4)',
        'main/fld[1]  field  Supplier Name = "Miller"  (edit, f4)',
        'main/fld[2]  field  Quantity = "5"  (edit)',
        'main/fld[3]  field  Quantity (2) = "PC"  (edit)',
        "main/chk[0]  checkbox  [x] Urgent",
        expect.stringMatching(/^main\/cmb\[0\] {2}dropdown {2}Status = "Done"/),
      ]);
    });

    test("a dropdown as ECC draws it: the chosen entry's key where S/4 names the list, which aria-controls or key 2 names", async () => {
      for (const [ls, controls] of [['{"2":"WD74","3":"O"}', "WD74"], ['{"2":"WD74","3":"O"}', ""]] as const) {
        await pg().evaluate(([l, c]) => {
          const e = document.getElementById("WD73")!;
          e.setAttribute("lsdata", l!);
          if (c) e.setAttribute("aria-controls", c);
          else e.removeAttribute("aria-controls");
        }, [ls, controls]);
        expect(await act({ do: "combo", id: "main/cmb[0]" })).toContain("Entries: Open | Done");
      }
    });

    test("a field in focus lies at the end of the page: it keeps its place id, and so do the fields after it", async () => {
      await act({ do: "set", id: "main/fld[0]", value: "4711" });
      expect(await pg().locator("#WD46-ph").count()).toBe(1);
      expect((await fields()).slice(0, 2)).toEqual(['main/fld[0]  field  Purchase Order ID = "4711"  (edit, f4)', 'main/fld[1]  field  Supplier Name = ""  (edit, f4)']);
      await act({ do: "set", id: "main/fld[1]", value: "Miller" });
      expect(await pg().inputValue("#WD53-input")).toBe("Miller");
      expect(await pg().inputValue("#WD46-input")).toBe("4711");
    });

    test("another label beside the field now: refused, even when the field's value holds the label it had", async () => {
      const req: MarkRequest = { dom: "WD46", sid: "", kind: "field", label: "Purchase Order ID", part: "input", attr: ACT_ATTR };
      expect(await pg().evaluate(markWda, req)).toEqual({ readOnly: false });
      await pg().evaluate(() => {
        (document.getElementById("WD46-l") as HTMLElement).setAttribute("lsdata", '{"1":"WD46","3":"Payment Block"}');
        (document.querySelector("#WD46 [ct=TOKEN]") as HTMLElement).textContent = "Purchase Order ID";
      });
      expect(await pg().evaluate(markWda, req)).toBe("the screen changed under it: look again");
      // A borrowed label, when the field before it is another now.
      const unit: MarkRequest = { ...req, dom: "WD71", label: "Quantity (2)" };
      expect(await pg().evaluate(markWda, unit)).toEqual({ readOnly: false });
      await pg().evaluate(() => (document.getElementById("WD70-l") as HTMLElement).setAttribute("lsdata", "{1:'WD70',3:'Price'}"));
      expect(await pg().evaluate(markWda, unit)).toBe("the screen changed under it: look again");
      expect(await pg().locator(`[${ACT_ATTR}]`).count()).toBe(0);
    });

    own("a field its one token fills: set replaces the token, f4 keeps it", async () => {
      await open("/sap/bc/webdynpro/ztest/single");
      expect(await act({ do: "f4", id: "main/fld[0]" })).toBe('f4 on "Purchase Order ID"; idle');
      expect((await fields())[0]).toBe('main/fld[0]  field  Purchase Order ID = "0L (Ledger 0L)"  (edit, f4)');
      expect(await act({ do: "set", id: "main/fld[0]", value: "2L" })).toBe('set "Purchase Order ID" = "2L" (its token "0L (Ledger 0L)" removed); idle');
      expect((await fields())[0]).toBe('main/fld[0]  field  Purchase Order ID = "2L"  (edit, f4)');
    });
  });

  describe("a popup", () => {
    const test = on("/sap/bc/webdynpro/ztest/confirm");

    test("a control behind the popup is refused; one of the popup is pressed by its place", async () => {
      expect(await rejected(act({ do: "set", id: "inp_ref", value: "A" }))).toThrow('inp_ref: it is behind the popup "Save Changes": close the popup first (or use a control in it).');
      expect(await act({ do: "press", id: "popup1/btn[2]" })).toBe('press "Cancel"; idle');
      expect((await events()).map((e) => e.dom)).toEqual(["WD13"]);
      // The judge's resolved id for a place id is the place id itself.
      expect((await assess({ do: "press", id: "popup1/btn[2]" })).resolved).toBeUndefined();
      expect(decide(off, normalizeAction({ do: "press", id: "popup1/btn[0]" }), await assess({ do: "press", id: "popup1/btn[0]" })).run).toBe(false);
    });

    test("a place id judged as one control is not acted on when another has come to its place", async () => {
      expect((await assess({ do: "press", id: "popup1/btn[2]" })).risk).toBe("navigate");
      // The popup is drawn again before the act: its third button is now a Yes.
      await pg().evaluate(() => {
        const b = document.getElementById("WD13") as HTMLElement;
        b.setAttribute("lsdata", '{"0":"Yes","2":"ACCEPT"}');
        b.textContent = "Yes";
      });
      expect(await rejected(act({ do: "press", id: "popup1/btn[2]" }))).toThrow('popup1/btn[2]: the screen changed under it (it was button "Cancel" when judged and is button "Yes" now), so nothing was done. Look again.');
      expect(await events()).toEqual([]);
      // Judged again, it is what it is now.
      expect((await assess({ do: "press", id: "popup1/btn[2]" })).risk).toBe("commit");
    });

    test("while Web Dynpro works on a step, the view says so: nothing is judged or run on it", async () => {
      const look = async () => (await webdynproLookInFrame(pg().mainFrame())) ?? "";
      const idle = await look();
      expect(stillWorking(idle)).toBe(false);
      // Its busy indicator on show.
      await pg().evaluate(() => {
        (document.getElementById("ur-loading") as HTMLElement).style.display = "block";
      });
      const busy = await look();
      expect(busy.split("\n").at(-1)).toBe("NOTE SAP is still working on a step: this screen is from before it and will change. Look again in a moment, and act when the step has ended.");
      expect(stillWorking(busy)).toBe(true);
      expect(sinceJudged(idle, busy)?.why).toBe("busy");
      // A request of the frame in flight, without the indicator.
      const ended = pg().waitForEvent("requestfinished", (r) => r.url().endsWith("/wd-slow"));
      await pg().evaluate(() => {
        (document.getElementById("ur-loading") as HTMLElement).style.display = "none";
        void fetch("/wd-slow");
      });
      expect(stillWorking(await look())).toBe(true);
      // Its answer (1.5 s): watchWda, listening since the first look, has counted it ended.
      await ended;
      expect(stillWorking(await look())).toBe(false);
    });
  });
});

describe("tokensGone", () => {
  test("counts tokens as a multiset: a token left with the same text is not gone", () => {
    expect(tokensGone(["*", "*"], ["*"])).toEqual(["*"]);
    expect(tokensGone(["*", "45*"], ["*"])).toEqual(["45*"]);
    expect(tokensGone(["*"], ["*"])).toEqual([]);
    expect(tokensGone(["*"], [])).toEqual(["*"]);
  });
});

describe("a click Playwright cannot make", () => {
  test("Web Dynpro's error page over the control is named (SAP-157)", () => {
    const log = 'locator.click: Timeout 8000ms exceeded.\nCall log:\n  - waiting for locator(\'[data-sap-wda-act]\').first()\n      - <iframe id="--ls-errorFrame"></iframe> intercepts pointer events\n    - retrying click action';
    expect(clickFailed(new Error(log))).toBe("The click did not reach the control: Web Dynpro shows a server error page over the app (sap_look shows its text), so nothing was sent. Start the app again.");
  });

  test("any input of an action (a set's click and typing too) is said in words; other errors stay as they are", () => {
    const words = (m: string) => (inputFailed(new Error(m)) as Error).message;
    expect(words('click: Timeout 8000ms exceeded.\nCall log:\n  - <iframe id="id1797-frame"></iframe> intercepts pointer events')).toBe("The click did not reach the control: a popup or a menu covers it, so nothing was sent. Look again, and close what is on top first.");
    expect(words("locator.fill: Timeout 8000ms exceeded.\nCall log:\n  - waiting for locator")).toBe("The control did not take the typing in time, so nothing was sent. Look again.");
    expect(words("locator.press: Timeout 8000ms exceeded.\nCall log:\n  - waiting")).toBe("The control did not take the key in time, so nothing was sent. Look again.");
    expect(inputFailed(new Error("locator.click: Timeout 8000ms exceeded."))).toBeInstanceOf(ActionError);
    const own = new ActionError("ddlb_x is read-only.");
    expect(inputFailed(own)).toBe(own);
    const other = new TypeError("x is not a function");
    expect(inputFailed(other)).toBe(other);
  });

  test("is said in one line, with what to do, not as Playwright's call log", () => {
    // Live, S/4 2026-12-06: a press behind a modal popup timed out with the whole call log in the answer.
    const covered = new Error('locator.click: Timeout 8000ms exceeded.\nCall log:\n  - <div id="urPopupWindowBlockLayer"></div> intercepts pointer events\n  - retrying click action');
    expect(clickFailed(covered)).toBe("The click did not reach the control: a popup or a menu covers it, so nothing was sent. Look again, and close what is on top first.");
    expect(clickFailed(new Error("locator.click: Timeout 8000ms exceeded.\nCall log:\n  - waiting for locator"))).toBe("The control did not take the click in time, so nothing was sent. Look again.");
    expect(clickFailed(new Error("Target page, context or browser has been closed\nmore"))).toBe("Target page, context or browser has been closed");
  });
  test("a raw input error after a first step went is said in one line, with that step, not as \"nothing was sent\"", async () => {
    // Review of #325: afterFirst passed Playwright's errors through, and wdaActing then said "so nothing was sent".
    const raw = (m: string) => () => Promise.reject(new Error(m));
    const covered = 'locator.click: Timeout 8000ms exceeded.\nCall log:\n  - <div id="urPopupWindowBlockLayer"></div> intercepts pointer events';
    await expect(afterFirst('its token "*" removed', raw(covered))).rejects.toThrow('its token "*" removed, but then: The click did not reach the control: a popup or a menu covers it. Look again, and close what is on top first.');
    await expect(afterFirst('its token "*" removed', raw("locator.fill: Timeout 8000ms exceeded.\nCall log:\n  - waiting"))).rejects.toThrow('its token "*" removed, but then: The control did not take the typing in time. Look again.');
    // Not an input's error: as it is.
    const other = new TypeError("x is not a function");
    await expect(afterFirst("done", () => Promise.reject(other))).rejects.toBe(other);
  });

  test("a raw input error after a request of the action went does not say nothing was sent", () => {
    const said = (m: string) => (inputFailed(new Error(m), true) as Error).message;
    expect(said("locator.fill: Timeout 8000ms exceeded.\nCall log:\n  - waiting")).toBe("The control did not take the typing in time; a request of this action had gone to SAP before. Look again.");
    expect(said('click: Timeout 8000ms exceeded.\nCall log:\n  - <iframe id="id1797-frame"></iframe> intercepts pointer events')).toBe("The click did not reach the control: a popup or a menu covers it; a request of this action had gone to SAP before. Look again, and close what is on top first.");
    expect(said("locator.click: Timeout 8000ms exceeded.\nCall log:\n  - waiting")).not.toContain("nothing was sent");
  });

  test("after a first click was sent (a menu opened), a failure says so, not that nothing was sent", async () => {
    const fail = () => Promise.reject(new ActionError(clickFailed(new Error("locator.click: Timeout 8000ms exceeded."))));
    await expect(afterFirst("The menu of btn_x was opened", fail)).rejects.toThrow("The menu of btn_x was opened, but then: The control did not take the click in time. Look again.");
  });
});
