/**
 * A session whose answers keep saying that it does not answer. Each such answer ends "look again in a moment", and
 * agents did: in the open-ended set of the M5 check, four runs spent 16 to 26 calls on a tab that never came back
 * (a Web GUI page locked after its request failed, a step SAP never answered, a launchpad that stayed blank). From the
 * third such answer in a row, 15 s or more after the first, the answer starts with a line that says to stop.
 */
import { describe, expect, test } from "bun:test";
import { TabFrozen, frozenText } from "../../src/browser/frozen.js";
import { deadState, Stuck, STUCK_AFTER, STUCK_MIN_MS } from "../../src/core/stuck.js";
import { blankPageNote, FRAME_NOT_LOADED } from "../../src/fiori/driver.js";
import { stillWorking } from "../../src/record/screen.js";
import { WDA_BUSY } from "../../src/webdynpro/view.js";
import { STILL_WORKING } from "../../src/webgui/index.js";

const HEAD = "TRANSACTION SMEN  PROGRAM   SCREEN   SYSTEM S4H (300)  USER DEMO";
const LOCKED = `${HEAD}\n${STILL_WORKING} The step (okcode /nVL06O) was sent 182 s ago. Web GUI cannot cancel a running step.`;
const LIVE = `${HEAD}\nWINDOW wnd[0]  "SAP Easy Access"\nokcd  command-field`;
const NOT_RUN = `Not run: SAP is still working on a step sent before {"do":"okcode","value":"/nVL06O"} (waited 15 s). Look at the screen again in a moment (sap_look), then send it again; if it stays busy, the session may have lost its connection to SAP: ask the user to check it.\n\nNO CHANGE on SMEN (2 lines, exactly as in your last view).`;
const BLANK = `FIORI  Shell-startWDA  system S4H/300  user DEMO\nPAGE  (#Shell-startWDA)\n${blankPageNote(["PAGE  (#Shell-startWDA)"])}`;

/** A tracker on a clock the test moves. */
function tracker() {
  let now = 1_000_000;
  const s = new Stuck(() => now);
  return { s, wait: (ms: number) => (now += ms) };
}

describe("which answers say that a session does not answer", () => {
  test("SAP still working on a step: the views of every surface, and the refusals of an action meanwhile", () => {
    for (const view of [LOCKED, `WEBDYNPRO ZAPP  SYSTEM S4H (300)\n${WDA_BUSY}`, `${HEAD}\nNOTE SAP is still working on a step: this screen is from before it and will change. Look again in a moment, and act when the step has ended.`]) {
      expect(stillWorking(view)).toBe(true);
      expect(deadState(view)).toBe("busy");
    }
    expect(deadState(NOT_RUN)).toBe("busy");
    expect(deadState('SAP is still working on the step sent 216 s ago (okcode /nVL06O), so nothing was done. Web GUI cannot cancel a running step. Look again in a moment (sap_look): the screen of that step comes when it ends.')).toBe("busy");
    expect(deadState("SAP is still working on the step before this one, so nothing was done. Look at the screen again in a moment (sap_look). If it stays like this, the page has lost its connection to SAP: ask the user to reload the tab.")).toBe("busy");
    expect(deadState('SAP GUI is still busy with the last step. Look again in a moment (sap_look); a long step can be given more time with "timeout" (seconds).')).toBe("busy");
    expect(deadState('SAP is still working on the last step. Look again in a moment (sap_look); a long step can be given more time with "timeout" (seconds).')).toBe("busy");
  });
  test("a tab that does not answer", () => {
    expect(deadState(new TabFrozen(Date.now() - 191_000).message)).toBe("frozen");
    expect(deadState(frozenText("select tabpTABHDT9", Date.now() - 180_000, true, true))).toBe("frozen");
    expect(deadState(frozenText("key 11", Date.now() - 40_000, false, false))).toBe("frozen");
  });
  test("a page that shows nothing, a Web Dynpro screen or frame that has not loaded", () => {
    expect(deadState(BLANK)).toBe("blank");
    expect(deadState('WEBDYNPRO ZAPP  SYSTEM S4H (300)\nWINDOW main  "x"\nNOTE the screen could not be read (still loading?): look again in a moment. sap_screenshot shows it.')).toBe("blank");
    expect(deadState("The Web Dynpro screen could not be read (still loading?). Look again in a moment.")).toBe("blank");
    expect(deadState(`FIORI  Shell-startWDA  system S4H/300\nPAGE /SCMTMS/FRE_ORDER (#Shell-startWDA)\n${FRAME_NOT_LOADED("FRE_ORDER")}`)).toBe("blank");
  });
  test("not: a screen that is there, a refusal, an error of the call, SAP's own messages", () => {
    for (const text of [
      LIVE,
      "Refused: this action may write to SAP (key 11: Save) and writes are off.",
      '"do" beside newSession: put the actions in "actions". Nothing ran.',
      'No control "btn[99]" (closest: btn[9]).',
      "Ran 2 of 3 actions. Stopped: action 3 did not run: the screen changed after it was judged: it is now VA03.",
      `${HEAD}\nwnd[0]/sbar  status  S: SAP is still working on a step is what a status bar may say`,
      'FIORI  X-y\nText #t "the page shows nothing yet"',
    ])
      expect(deadState(text)).toBeUndefined();
  });
});

describe("from the third such answer in a row, 15 s after the first, the answer says to stop", () => {
  const stops = (text: string) => /^NOTE answer \d+ in a row/.test(text);

  test("the first two answers are as they were; the third starts with the line, and so does every one after it", () => {
    const { s, wait } = tracker();
    expect(STUCK_AFTER).toBe(3);
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
    wait(8000);
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
    wait(8000);
    const third = s.said("chrome:1", LOCKED, LOCKED, "webgui");
    expect(third).toBe(
      `NOTE answer 3 in a row (16 s) that says SAP is still working on a step in this tab, and nothing changed: another look or action will not change it, whatever the text below says. Stop working in this session and tell the user what you did and that the tab still waits for SAP: they wait for it, or reload the tab (input not saved in it is lost). Go on only when they say it answers again.\n${LOCKED}`,
    );
    wait(3000);
    expect(s.said("chrome:1", NOT_RUN, LOCKED, "webgui")).toStartWith("NOTE answer 4 in a row (19 s) that says SAP is still working on a step in this tab");
  });

  test("three answers within 15 s are not enough: a page may take that long", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 3; i++) {
      expect(s.said("chrome:1", BLANK, BLANK, "fiori")).toBe(BLANK);
      wait(3000);
    }
    expect(STUCK_MIN_MS).toBe(15_000);
    wait(6000);
    expect(s.said("chrome:1", BLANK, BLANK, "fiori")).toStartWith(
      "NOTE answer 4 in a row (15 s) that says this page shows nothing, and nothing changed: another look or action will not change it, whatever the text below says. Stop working in this session and tell the user what you did and that the page stays empty: they reload the tab (input not saved in it is lost). Go on only when they say it answers again.\n",
    );
  });

  test("a diff that hides the state counts by the screen read: NO CHANGE on a locked page is the same answer again", () => {
    const { s, wait } = tracker();
    s.said("chrome:1", LOCKED, LOCKED, "webgui");
    wait(10_000);
    s.said("chrome:1", "press\n\nNO CHANGE on SMEN (2 lines, exactly as in your last view).", LOCKED, "webgui");
    wait(10_000);
    expect(stops(s.said("chrome:1", "Unchanged since your last sap_act (same screen)", LOCKED, "webgui"))).toBe(true);
  });

  test("an answer that read no screen and says nothing of it neither counts nor ends the row", () => {
    const { s, wait } = tracker();
    s.said("chrome:1", LOCKED, LOCKED, "webgui");
    wait(10_000);
    const shape = '"do" beside newSession: put the actions in "actions". Nothing ran.';
    expect(s.said("chrome:1", shape, undefined, "webgui")).toBe(shape);
    s.said("chrome:1", LOCKED, LOCKED, "webgui");
    wait(10_000);
    expect(stops(s.said("chrome:1", LOCKED, LOCKED, "webgui"))).toBe(true);
  });

  test("a screen that is there again ends the row: the next busy answers start a new one", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    expect(s.said("chrome:1", LIVE, LIVE, "webgui")).toBe(LIVE);
    for (let i = 0; i < 2; i++) {
      expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
      wait(10_000);
    }
    expect(stops(s.said("chrome:1", LOCKED, LOCKED, "webgui"))).toBe(true);
  });

  test("each session is counted apart", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    expect(s.said("chrome:2", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
    expect(stops(s.said("chrome:1", LOCKED, LOCKED, "webgui"))).toBe(true);
  });

  test("a tab that does not answer, and SAP GUI: the words of each", () => {
    const { s, wait } = tracker();
    const frozen = new TabFrozen(Date.now() - 191_000).message;
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", frozen, undefined, "fiori");
      s.said("sapgui:1", "SAP GUI is still busy with the last step. Look again in a moment (sap_look).", undefined, "sapgui");
      wait(10_000);
    }
    expect(s.said("chrome:1", frozen, undefined, "fiori")).toStartWith(
      "NOTE answer 3 in a row (20 s) that says this tab does not answer, and nothing changed: another look or action will not change it, whatever the text below says. Stop working in this session and tell the user what you did and that the tab does not answer: they wait for it, or reload the tab (input not saved in it is lost). Go on only when they say it answers again.\n",
    );
    expect(s.said("sapgui:1", "SAP GUI is still busy with the last step. Look again in a moment (sap_look).", undefined, "sapgui")).toStartWith(
      "NOTE answer 3 in a row (20 s) that says SAP is still working on a step in this SAP GUI session, and nothing changed: another look or action will not change it, whatever the text below says. Stop working in this session and tell the user what you did and that the session still waits for SAP: they wait for it, or end the session in SAP GUI (input not saved in it is lost). Go on only when they say it answers again.\n",
    );
  });

  test("the line is said once in an answer", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    const third = s.said("chrome:1", LOCKED, LOCKED, "webgui");
    expect(third.match(/NOTE answer \d+ in a row/g)).toHaveLength(1);
  });
});
