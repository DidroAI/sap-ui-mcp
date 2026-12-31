/**
 * A popup with key 12 off (SAP-47 O, live ECC VA05, 2026-12-21): SAP GUI's ALV "Details" popup has no F12, so SAP GUI
 * scripting refuses the key ("The virtual key is not enabled"). An agent's Escape failed with only that, and a replay
 * started on the popup failed "could not start" without naming it. Now the key's refusal names the popup and its
 * buttons; a replay start closes it with its button that only closes (Close window), through the real SAP GUI driver
 * and guard, writes off and on. It never presses one that answers (a question's Close, rated navigate) or does more (a
 * Close whose tooltip says "Period close", a write): review of #308. Synthetic screens, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { ActionError } from "../../../src/core/types.js";
import { FORMAT, parseTest } from "../../../src/view/format.js";
import { replay } from "../../../src/record/replay.js";
import type { Control, Screen, SessionFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";

const OFF = policyFromEnv({ SAP_WRITE: "off" });
const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";

const button = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });

/**
 * The popups in front, each with F12 off: the ALV Details popup (Close window, Find), one with Continue in its place, a
 * save question (Yes, No), a question whose Close is an answer (review of #308), and a Close that closes a posting
 * period: in the popup's body, or in its toolbar (its tooltip "Period close" says so).
 */
type Front = "details" | "continue" | "question" | "closeOrder" | "period" | "periodBar";

/** VA05's ALV list, with a popup in front (Front), or none. */
function screen(popup: Front | "none", transaction = "VA05"): Screen {
  const s: Screen = {
    transaction,
    program: "SAPLSLVC_FULLSCREEN",
    screen: "0500",
    system: "DEM",
    client: "100",
    language: "EN",
    activeWindow: popup === "none" ? "wnd[0]" : "wnd[1]",
    windows: [
      {
        id: "wnd[0]",
        title: "List of Sales Orders",
        controls: [
          { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "List of Sales Orders" },
          { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", text: "" },
          button("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
          button("wnd[0]/tbar[1]/btn[39]", "Details   (Ctrl+Shift+F3)", "Details"),
          { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr" },
          { id: GRID, type: "GuiShell", sub: "GridView", name: "shell", grid: { cols: ["VBELN", "KUNNR"], titles: ["Sales Document", "Sold-To Party"], rowCount: 2, rows: [["5000", "2200"], ["5001", "2200"]] } },
        ],
      },
    ],
  };
  const pop = (title: string, controls: Control[]) => s.windows.push({ id: "wnd[1]", title, controls: [{ id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: title }, ...controls] });
  const rows = { id: "wnd[1]/usr/cntlGRID/shellcont/shell", type: "GuiShell", sub: "GridView", name: "shell", grid: { cols: ["COLUMNTEXT", "VALUE"], titles: ["Column", "Cell Content"], rowCount: 2, rows: [["Sales Document", "5000"], ["Sold-To Party", "2200"]] } };
  if (popup === "details") pop("Details", [button("wnd[1]/tbar[0]/btn[0]", "Close window   (Enter)"), button("wnd[1]/tbar[0]/btn[71]", "Find   (Ctrl+F)"), rows]);
  if (popup === "continue") pop("Details", [button("wnd[1]/tbar[0]/btn[0]", "Continue   (Enter)"), button("wnd[1]/tbar[0]/btn[71]", "Find   (Ctrl+F)"), rows]);
  if (popup === "question")
    pop("Save Data", [
      { id: "wnd[1]/usr/txtSPOP-TEXTLINE1", type: "GuiTextField", name: "SPOP-TEXTLINE1", text: "Do you want to save the changed data?", changeable: false },
      button("wnd[1]/usr/btnSPOP-OPTION1", "", "Yes"),
      button("wnd[1]/usr/btnSPOP-OPTION2", "", "No"),
    ]);
  if (popup === "closeOrder")
    pop("Close Order", [
      { id: "wnd[1]/usr/txtSPOP-TEXTLINE1", type: "GuiTextField", name: "SPOP-TEXTLINE1", text: "Do you want to close the order?", changeable: false },
      button("wnd[1]/usr/btnSPOP-OPTION1", "", "Close"),
      button("wnd[1]/usr/btnSPOP-OPTION_CAN", "", "Cancel"),
    ]);
  if (popup === "period") pop("Posting Periods", [button("wnd[1]/usr/btnCLOSE", "Period close", "Close")]);
  if (popup === "periodBar") pop("Posting Periods", [button("wnd[1]/tbar[0]/btn[5]", "Period close", "Close")]);
  return s;
}

/** The buttons of these popups that answer or do more: pressing one is the defect. */
const WRITES: Record<string, string> = {
  "wnd[1]/usr/btnSPOP-OPTION1": "Yes or Close was pressed: that saves, or closes the order",
  "wnd[1]/usr/btnCLOSE": "Close was pressed: that closes the period",
  "wnd[1]/tbar[0]/btn[5]": "Close was pressed: that closes the period",
};

/** A host whose popup has key 12 off: SAP GUI refuses the key, a button named Close window closes the popup, Yes saves. */
async function session(popup: Front) {
  let open: typeof popup | "none" = popup;
  let transaction = "VA05";
  const acts: Record<string, unknown>[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      const now = screen(open, transaction);
      if (op === "screen") return now as T;
      if (op === "describe") return { found: false } as T;
      if (op === "info") {
        const facts: SessionFacts = { id: "/app/con[0]/ses[0]", busy: false, system: "DEM", client: "100", transaction, program: now.program, screen: now.screen, sessionNumber: 1, language: "EN", activeWindow: now.activeWindow ?? "wnd[0]", windows: now.windows.map((w) => ({ id: w.id, title: w.title })) };
        return facts as T;
      }
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        acts.push(a);
        if (a.do === "key" && a.key === 12 && open !== "none") throw new HostError("The virtual key is not enabled.");
        if (a.do === "press" && a.id === "wnd[1]/tbar[0]/btn[0]" && (open === "details" || open === "continue")) open = "none";
        if (a.do === "press" && Object.hasOwn(WRITES, String(a.id))) throw new Error(WRITES[String(a.id)]);
        if (a.do === "okcode") transaction = String(a.value).replace(/^\/n/i, "").toUpperCase() || "SESSION_MANAGER";
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  return { d, acts, popup: () => open };
}

const ON = policyFromEnv({ SAP_WRITE: "on" });

const recording = () =>
  parseTest(JSON.stringify({ format: FORMAT, name: "va05", recorded: { at: "2026-12-22T00:00:00.000Z", surface: "sapgui" }, start: { transaction: "VA05" }, variables: {}, steps: [{ action: { do: "okcode", value: "/nVA05" } }] }));

describe("SAP GUI: a popup with key 12 off", () => {
  test("an agent's Escape: refused by SAP GUI, said with the popup, its buttons and the way out", async () => {
    const { d, acts, popup } = await session("details");
    const a = normalizeAction({ do: "key", key: "Escape" });
    const assessment = await d.assess(a);
    expect(decide(OFF, a, assessment).run).toBe(true);
    const said = await d.act(asJudged(a, assessment)).then(
      () => "acted",
      (e: unknown) => (e instanceof ActionError ? e.message : `not an ActionError: ${String(e)}`),
    );
    expect(said).toBe(
      'SAP GUI refused key 12 (F12): it is off in wnd[1] "Details" (its buttons: wnd[1]/tbar[0]/btn[0] "Close window (Enter)", wnd[1]/tbar[0]/btn[71] "Find (Ctrl+F)"), so nothing was sent. Press one of its buttons instead.',
    );
    expect(acts).toEqual([{ do: "key", key: 12 }]);
    expect(popup()).toBe("details");
  });

  test("the guard: Close window on the Details popup only closes it (runs with writes off); Yes on a save question writes", async () => {
    const details = await session("details");
    const close = normalizeAction({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    expect((await details.d.assess(close, { writes: "off" })).risk).not.toBe("commit");
    const question = await session("question");
    const yes = normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" });
    expect((await question.d.assess(yes, { writes: "off" })).risk).toBe("commit");
  });

  test("the guard: a bare Close answering a question is navigate, a Close with the tooltip Period close a write; neither is for the replay to press", async () => {
    const order = await session("closeOrder");
    expect((await order.d.assess(normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }), { writes: "off" })).risk).toBe("navigate");
    for (const [which, id] of [
      ["period", "wnd[1]/usr/btnCLOSE"],
      ["periodBar", "wnd[1]/tbar[0]/btn[5]"],
    ] as const) {
      const period = await session(which);
      expect((await period.d.assess(normalizeAction({ do: "press", id }), { writes: "off" })).risk).toBe("commit");
    }
  });

  for (const [writes, policy] of [
    ["off", OFF],
    ["on", ON],
  ] as const)
    test(`a replay started on it (writes ${writes}): closed with Close window, then the recording runs`, async () => {
      const { d, acts, popup } = await session("details");
      const r = await replay(d, policy, recording());
      expect(r.aborted).toBeUndefined();
      expect(r.passed).toBe(true);
      expect(r.before).toEqual(['popup "Details" was open: key 12 is off there: pressed Close window']);
      expect(acts).toEqual([{ do: "key", key: 12 }, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, { do: "okcode", value: "/nVA05" }]);
      expect(popup()).toBe("none");
    });

  // Review of #308: a question's Close (rated navigate) and a period's Close (a write, run with writes on) were pressed.
  const stays: [Front, string, string][] = [
    ["continue", 'popup "Details"', "it has no Cancel, Close or Close window button (its buttons: Continue, Find)"],
    ["question", 'popup "Save Data" (Do you want to save the changed data?)', "it asks something: none of its buttons is pressed for you (its buttons: Yes, No)"],
    ["closeOrder", 'popup "Close Order" (Do you want to close the order?)', "it asks something: none of its buttons is pressed for you (its buttons: Close, Cancel)"],
    ["period", 'popup "Posting Periods"', "it asks something: none of its buttons is pressed for you (its buttons: Close (Period close))"],
    ["periodBar", 'popup "Posting Periods"', "it has no Cancel, Close or Close window button (its buttons: Close (Period close))"],
  ];
  for (const [which, what, why] of stays)
    for (const [writes, policy] of [
      ["off", OFF],
      ["on", ON],
    ] as const)
      test(`a replay started on ${which} (writes ${writes}): no button that only closes, so not run, named, nothing answered`, async () => {
        const { d, acts, popup } = await session(which);
        const r = await replay(d, policy, recording());
        expect(r.passed).toBe(false);
        expect(r.aborted).toBe(`${what} is open, and the replay could not close it: key 12 is off there, and ${why}. Close it in SAP, then run the replay again`);
        expect(acts).toEqual([{ do: "key", key: 12 }]);
        expect(popup()).toBe(which);
      });

  test("the fake SAP GUI plays it, and e2e.mjs checks it through the shipped host on the Windows CI job", () => {
    const fake = readFileSync(join(import.meta.dir, "fake-sapgui.wsc"), "utf8");
    expect(fake).toContain('if (o.keysOff[v] == n) throw new Error("The virtual key is not enabled.")');
    expect(fake).toContain("if (o.closes) ses.closeWindow(o.Id)");
    const world = JSON.stringify(JSON.parse(readFileSync(join(import.meta.dir, "fixtures/world.json"), "utf8")));
    expect(world).toContain('"keysOff":[12]');
    expect(world).toContain('"Tooltip":"Close window   (Enter)","Changeable":true,"closes":true');
    const e2e = readFileSync(join(import.meta.dir, "e2e.mjs"), "utf8");
    expect(e2e).toContain(`still.text.includes('WINDOW wnd[1]  "Details"')`);
    expect(e2e).toContain(`'popup "Details" was open: key 12 is off there: pressed Close window'`);
  });
});
