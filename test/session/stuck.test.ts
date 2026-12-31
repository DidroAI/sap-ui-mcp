/**
 * A session whose answers keep saying that it does not answer. Each such answer ends "look again in a moment", and
 * agents did: in the open-ended set of the M5 check, four runs spent 16 to 26 calls on a tab that never came back
 * (a Web GUI page locked after its request failed, a step SAP never answered, a launchpad that stayed blank). From the
 * third such answer in a row on one screen, 15 s or more after the first, the answer starts with a line that says so
 * and leaves the agent the choice: wait as long as the step may take and look once more, or stop and tell the user.
 */
import { describe, expect, test } from "bun:test";
import { TabFrozen, frozenText } from "../../src/surfaces/browser/frozen.js";
import { deadAnswer, deadView, Stuck, STUCK_AFTER, STUCK_MIN_MS } from "../../src/session/stuck.js";
import { stillWorking } from "../../src/view/screen.js";
import { WDA_BUSY } from "../../src/surfaces/webdynpro/view.js";
import { STILL_WORKING } from "../../src/surfaces/webgui/index.js";
import { blankPageNote } from "../../src/surfaces/fiori/open.js";
import { FRAME_NOT_LOADED } from "../../src/surfaces/fiori/frames.js";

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
      expect(deadView(view)).toBe("busy");
    }
    expect(deadAnswer(NOT_RUN)).toBe("busy");
    expect(deadAnswer('SAP is still working on the step sent 216 s ago (okcode /nVL06O), so nothing was done. Web GUI cannot cancel a running step. Look again in a moment (sap_look): the screen of that step comes when it ends.')).toBe("busy");
    expect(deadAnswer("SAP is still working on the step before this one, so nothing was done. Look at the screen again in a moment (sap_look). If it stays like this, the page has lost its connection to SAP: ask the user to reload the tab.")).toBe("busy");
    expect(deadAnswer('SAP GUI is still busy with the last step. Look again in a moment (sap_look); a long step can be given more time with "timeout" (seconds).')).toBe("busy");
    expect(deadAnswer('SAP is still working on the last step. Look again in a moment (sap_look); a long step can be given more time with "timeout" (seconds).')).toBe("busy");
  });
  test("a tab that does not answer", () => {
    expect(deadAnswer(new TabFrozen(Date.now() - 191_000).message)).toBe("frozen");
    expect(deadAnswer(frozenText("key 11", Date.now() - 40_000, false, false))).toBe("frozen");
    expect(deadAnswer(frozenText("select tabpTABHDT9", Date.now() - 180_000, true, false))).toBe("frozen");
    // "<the action> was sent, and its request went to SAP; then the tab stopped answering": its first words are the
    // action's label, which may hold a text of the screen (a button's, a link's). Not counted; the answers after it are.
    expect(deadAnswer(frozenText('press "Save"', Date.now() - 180_000, true, true))).toBeUndefined();
  });
  test("a page that shows nothing, a Web Dynpro screen or frame that has not loaded", () => {
    expect(deadView(BLANK)).toBe("blank");
    expect(deadView('WEBDYNPRO ZAPP  SYSTEM S4H (300)\nWINDOW main  "x"\nNOTE the screen could not be read (still loading?): look again in a moment. sap_screenshot shows it.')).toBe("blank");
    expect(deadAnswer("The Web Dynpro screen could not be read (still loading?). Look again in a moment.")).toBe("blank");
    expect(deadView(`FIORI  Shell-startWDA  system S4H/300\nPAGE /SCMTMS/FRE_ORDER (#Shell-startWDA)\n${FRAME_NOT_LOADED("FRE_ORDER")}`)).toBe("blank");
  });
  test("an answer's own words start it: after the line of a call that waited, and in a batch after the action that stopped it", () => {
    const waited = "(This call waited 1.2 s for the call before it on this session (sap_look): calls on one session run one after the other.)";
    expect(deadAnswer(`${waited}\n${NOT_RUN}`)).toBe("busy");
    expect(deadAnswer('Ran 0 of 2 actions. Stopped: action 1 ({"do":"okcode","value":"/nVA03"}) did not run: SAP is still working on a step sent before it (waited 15 s). Look at the screen again in a moment (sap_look), then send the actions. Actions 1 to 2 did not run.')).toBe("busy");
    expect(deadAnswer(`Ran the okcode and 1 of 3 actions. Stopped: action 2 ({"do":"key","key":"Enter"}) failed: ${frozenText("key Enter", Date.now() - 40_000, false, false)}. Action 3 did not run.`)).toBe("frozen");
    expect(deadAnswer('Ran 0 of 1 actions. Stopped: action 1 ({"do":"press","id":"b"}) failed: SAP GUI is still busy with the last step. Look again in a moment (sap_look).')).toBe("busy");
  });
  test("not: a screen that is there, a refusal, an error of the call", () => {
    for (const text of [
      LIVE,
      "Refused: this action may write to SAP (key 11: Save) and writes are off.",
      '"do" beside newSession: put the actions in "actions". Nothing ran.',
      'No control "btn[99]" (closest: btn[9]).',
      "Ran 2 of 3 actions. Stopped: action 3 did not run: the screen changed after it was judged: it is now VA03.",
    ]) {
      expect(deadAnswer(text)).toBeUndefined();
      expect(deadView(text)).toBeUndefined();
    }
  });
  // Review of #338: the patterns were tested anywhere in the answer and the view, so a customer name or a PO text that
  // reads like the server's words made every answer on that screen start with the line, on a session that answers.
  test("not: text of the SAP screen that reads like the server's words (a field's value, a list cell, a status message)", () => {
    const words = [
      "SAP is still working on the last step",
      "SAP is still working on a step sent before this action (waited 15 s)",
      "SAP GUI is still busy with the last step",
      "The tab does not answer (no answer for 30 s)",
      "The tab stopped answering while key 11 ran (no answer for 30 s)",
      "the screen could not be read (still loading?)",
      "The Web Dynpro screen could not be read (still loading?)",
      "NOTE SAP is still working on a step",
      "NOTE the page shows nothing yet",
      "FRAME Web Dynpro app ZAPP: its frame has not loaded yet",
    ];
    for (const w of words) {
      const view = `${HEAD}\nWINDOW wnd[0]  "Display Sales Order"\nwnd[0]/usr/txtVBAK-BSTKD  text  "${w}"  label "PO number"\nwnd[0]/usr/lbl[3,4]  label  ${w}\nwnd[0]/sbar  status  S: ${w}`;
      expect(deadView(view)).toBeUndefined();
      // The answers that show it: a look, an action that ran with SAP's message in its first line, a batch, a read of one control, a failed action that quotes SAP.
      for (const answer of [
        view,
        `key Enter; S: ${w}\n\nThis is the whole screen.\n${view}`,
        `Ran 2 actions.\n1. set ctxtVBAK-AUART\n2. key Enter; S: ${w}\n\n${view}`,
        `Ran 1 of 2 actions. Stopped: action 2 ({"do":"key","key":"Enter"}) did not run: SAP shows "E: ${w}" and it does more than type into that screen. Read the screen below, then send it again. Action 2 did not run.\n1. set x\n\n${view}`,
        `Ran 0 of 1 actions. Stopped: action 1 ({"do":"press","id":"b"}) was refused: nothing was sent: "press" on ${w}) failed: ${w}`,
        `wnd[0]/usr/txtVBAK-BSTKD  text  "${w}"`,
        `No control "${w}" on this screen. Use an id from sap_look (the screen may have changed).\nThe screen is as you last saw it: ${HEAD}`,
      ])
        expect(deadAnswer(answer)).toBeUndefined();
    }
    expect(deadView('FIORI  X-y\nText #t "the page shows nothing yet"')).toBeUndefined();
  });
});

describe("from the third such answer in a row on one screen, 15 s after the first, the answer says so", () => {
  const says = (text: string) => /^NOTE answer \d+ in a row/.test(text);
  const LINE_BUSY = (n: number, s: number) =>
    `NOTE answer ${n} in a row (${s} s) that says SAP is still working on a step in this tab, on the same screen: looking again at once has not helped. A long step (a report) may still end: wait about as long as it may take, then look once more; or stop working in this session and tell the user what you did and that the tab still waits for SAP: they wait for it, or reload the tab (input not saved in it is lost).`;

  test("the first two answers are as they were; the third starts with the line, and so does every one after it", () => {
    const { s, wait } = tracker();
    expect(STUCK_AFTER).toBe(3);
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
    wait(8000);
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
    wait(8000);
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(`${LINE_BUSY(3, 16)}\n${LOCKED}`);
    wait(3000);
    expect(s.said("chrome:1", NOT_RUN, LOCKED, "webgui")).toBe(`${LINE_BUSY(4, 19)}\n${NOT_RUN}`);
  });

  // Review of #338: the line said "nothing changed: another look or action will not change it, whatever the text below
  // says ... Go on only when they say it answers again", which the server does not know: a step of 20 s gets the line
  // too (an action's own wait for SAP is 15 s), and an agent that obeyed gave up a task the step would have finished.
  test("the line says what is known and leaves the choice: no word that nothing will change it, none to wait for the user", () => {
    const { s, wait } = tracker();
    const frozen = new TabFrozen(Date.now() - 191_000).message;
    const lines: string[] = [];
    for (const [session, answer, view, surface] of [
      ["a", LOCKED, LOCKED, "webgui"],
      ["b", frozen, undefined, "fiori"],
      ["c", BLANK, BLANK, "fiori"],
      ["d", "SAP GUI is still busy with the last step. Look again in a moment (sap_look).", undefined, "sapgui"],
    ] as const) {
      for (let i = 0; i < 2; i++) s.said(session, answer, view, surface);
    }
    wait(20_000);
    for (const [session, answer, view, surface] of [
      ["a", LOCKED, LOCKED, "webgui"],
      ["b", frozen, undefined, "fiori"],
      ["c", BLANK, BLANK, "fiori"],
      ["d", "SAP GUI is still busy with the last step. Look again in a moment (sap_look).", undefined, "sapgui"],
    ] as const)
      lines.push(s.said(session, answer, view, surface).split("\n")[0] as string);
    expect(lines).toEqual([
      LINE_BUSY(3, 20),
      // No screen can be read of a tab that does not answer, nor of a busy SAP GUI session: nothing is said of one.
      "NOTE answer 3 in a row (20 s) that says this tab does not answer: looking again at once has not helped. SAP may still answer: wait a minute, then look once more; or stop working in this session and tell the user what you did and that the tab does not answer: they wait for it, or reload the tab (input not saved in it is lost).",
      "NOTE answer 3 in a row (20 s) that says this page shows nothing, on the same screen: looking again at once has not helped. The app may still load: wait some seconds, then look once more; or stop working in this session and tell the user what you did and that the page stays empty: they reload the tab (input not saved in it is lost).",
      "NOTE answer 3 in a row (20 s) that says SAP is still working on a step in this SAP GUI session: looking again at once has not helped. A long step (a report) may still end: wait about as long as it may take, then look once more; or stop working in this session and tell the user what you did and that the session still waits for SAP: they wait for it, or end the session in SAP GUI (input not saved in it is lost).",
    ]);
    for (const l of lines) expect(l).not.toMatch(/nothing changed|will not change|whatever the text|Go on only/);
  });

  test("three answers within 15 s are not enough: a page may take that long", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 3; i++) {
      expect(s.said("chrome:1", BLANK, BLANK, "fiori")).toBe(BLANK);
      wait(3000);
    }
    expect(STUCK_MIN_MS).toBe(15_000);
    wait(6000);
    expect(s.said("chrome:1", BLANK, BLANK, "fiori")).toStartWith("NOTE answer 4 in a row (15 s) that says this page shows nothing, on the same screen: looking again at once has not helped.");
  });

  test("a diff that hides the state counts by the screen read: NO CHANGE on a locked page is the same answer again", () => {
    const { s, wait } = tracker();
    s.said("chrome:1", LOCKED, LOCKED, "webgui");
    wait(10_000);
    s.said("chrome:1", "press\n\nNO CHANGE on SMEN (2 lines, exactly as in your last view).", LOCKED, "webgui");
    wait(10_000);
    expect(says(s.said("chrome:1", "Unchanged since your last sap_act (same screen)", LOCKED, "webgui"))).toBe(true);
  });

  test("the seconds a running step's NOTE counts do not make it another screen", () => {
    const { s, wait } = tracker();
    const at = (n: number) => `${HEAD}\n${STILL_WORKING} The step (okcode /nVL06O) was sent ${n} s ago. Web GUI cannot cancel a running step.`;
    s.said("chrome:1", at(180), at(180), "webgui");
    wait(8000);
    s.said("chrome:1", at(188), at(188), "webgui");
    wait(8000);
    expect(says(s.said("chrome:1", at(196), at(196), "webgui"))).toBe(true);
  });

  // Review of #338: any mix of the three states counted as one row, and the screens were never compared. A Web Dynpro
  // app that starts slowly in the launchpad (the page empty, then its frame there and not loaded, then its first
  // screen while its first step runs) got "nothing changed ... Stop working in this session" on its third answer.
  test("a page that moves on through screens that are not ready gets no line: each is a new row", () => {
    const { s, wait } = tracker();
    const head = "FIORI  Shell-startWDA  system S4H/300  user DEMO";
    const empty = `${head}\nPAGE  (#Shell-startWDA)\n${blankPageNote(["PAGE  (#Shell-startWDA)"])}`;
    const frame = `${head}\nPAGE ZAPP (#Shell-startWDA)\n${FRAME_NOT_LOADED("ZAPP")}`;
    const first = `${head}\nPAGE ZAPP (#Shell-startWDA)\nFRAME Web Dynpro app ZAPP: see WEBDYNPRO FRAME below\nWEBDYNPRO FRAME (a Web Dynpro app inside the launchpad)\nWEBDYNPRO ZAPP  SYSTEM S4H (300)\nWINDOW main  "Orders"\nWD12  field  Order = ""\n${WDA_BUSY}`;
    for (const view of [empty, frame, first]) {
      expect(s.said("chrome:1", view, view, "fiori")).toBe(view);
      wait(8000);
    }
    // The same state on another screen is a new row too (a step that runs on each screen of a wizard).
    const next = first.replace('Order = ""', 'Order = "4711"');
    expect(s.said("chrome:1", next, next, "fiori")).toBe(next);
    wait(8000);
    expect(s.said("chrome:1", next, next, "fiori")).toBe(next);
    wait(8000);
    // Three in a row on that screen, over 16 s: now it says so.
    expect(s.said("chrome:1", next, next, "fiori")).toStartWith("NOTE answer 3 in a row (16 s) that says SAP is still working on a step in this tab, on the same screen:");
  });

  test("an answer that read no screen keeps to the row's screen: an action refused meanwhile, a tab that does not answer", () => {
    const { s, wait } = tracker();
    s.said("chrome:1", LOCKED, LOCKED, "webgui");
    wait(8000);
    // failedOn: "The screen is as you last saw it", no view given again.
    s.said("chrome:1", "SAP is still working on the step before this one, so nothing was done. Look at the screen again in a moment (sap_look).\nThe screen is as you last saw it: TRANSACTION SMEN", undefined, "webgui");
    wait(8000);
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toStartWith("NOTE answer 3 in a row (16 s) that says SAP is still working on a step in this tab, on the same screen:");
  });

  test("an answer that read no screen and says nothing of it neither counts nor ends the row", () => {
    const { s, wait } = tracker();
    s.said("chrome:1", LOCKED, LOCKED, "webgui");
    wait(10_000);
    const shape = '"do" beside newSession: put the actions in "actions". Nothing ran.';
    expect(s.said("chrome:1", shape, undefined, "webgui")).toBe(shape);
    s.said("chrome:1", LOCKED, LOCKED, "webgui");
    wait(10_000);
    expect(says(s.said("chrome:1", LOCKED, LOCKED, "webgui"))).toBe(true);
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
    expect(says(s.said("chrome:1", LOCKED, LOCKED, "webgui"))).toBe(true);
  });

  // Review of #338: only a whole view or a diff ended a row. Reads of one control or by a query, the usual step after
  // a report, left it open, and the first busy answer of a later step said "answer 3 in a row ... nothing changed".
  test("a read of one control or of a query's lines ends the row too: its screen was read, and said no such state", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    const rows = 'wnd[0]/usr/cntlGRID/shellcont/shell  grid  rows 0-1 of 1135\n  0: 4711 | OR';
    expect(s.said("chrome:1", rows, rows, "webgui")).toBe(rows);
    wait(60_000);
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
    wait(10_000);
    // A query on a screen that is still locked answers lines without its NOTE: the screen read says it, and it counts.
    const hit = `QUERY "okcd": 1 of 3 lines match.\n${HEAD}\nokcd  command-field`;
    expect(s.said("chrome:1", hit, LOCKED, "webgui")).toBe(hit);
    wait(10_000);
    expect(says(s.said("chrome:1", LOCKED, LOCKED, "webgui"))).toBe(true);
  });

  test("another state starts a new row: a locked page whose tab then stops answering", () => {
    const { s, wait } = tracker();
    const frozen = new TabFrozen(Date.now() - 30_000).message;
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    expect(s.said("chrome:1", frozen, undefined, "webgui")).toBe(frozen);
    wait(10_000);
    expect(s.said("chrome:1", frozen, undefined, "webgui")).toBe(frozen);
    wait(10_000);
    expect(s.said("chrome:1", frozen, undefined, "webgui")).toStartWith("NOTE answer 3 in a row (20 s) that says this tab does not answer: looking again at once has not helped.");
  });

  test("each session is counted apart", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    expect(s.said("chrome:2", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
    expect(says(s.said("chrome:1", LOCKED, LOCKED, "webgui"))).toBe(true);
  });

  test("a new logon in the session starts its count anew", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    s.forget("chrome:1");
    expect(s.said("chrome:1", LOCKED, LOCKED, "webgui")).toBe(LOCKED);
  });

  test("the line is said once in an answer", () => {
    const { s, wait } = tracker();
    for (let i = 0; i < 2; i++) {
      s.said("chrome:1", LOCKED, LOCKED, "webgui");
      wait(10_000);
    }
    const third = s.said("chrome:1", LOCKED, LOCKED, "webgui");
    expect(third.match(/NOTE answer \d+ in a row/g)).toHaveLength(1);
    expect(s.said("chrome:1", third, LOCKED, "webgui")).toBe(third);
  });
});
