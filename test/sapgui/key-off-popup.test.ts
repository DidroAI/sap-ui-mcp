/**
 * A popup with key 12 off (SAP-47 O, live ECC VA05, 2026-12-21): SAP GUI's ALV "Details" popup has no F12, so SAP GUI
 * scripting refuses the key ("The virtual key is not enabled"). An agent's Escape failed with only that, and a replay
 * started on the popup failed "could not start" without naming it. Now the key's refusal names the popup and its
 * buttons; a replay start closes it with its button that only closes (Close window), through the real SAP GUI driver
 * and guard with writes off, and never presses one that answers. Synthetic screens, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import { normalizeAction } from "../../src/core/action.js";
import { ActionError } from "../../src/core/types.js";
import { FORMAT, parseTest } from "../../src/record/format.js";
import { replay } from "../../src/record/replay.js";
import type { Control, Screen, SessionFacts, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const OFF = policyFromEnv({ SAP_WRITE: "off" });
const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";

const button = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });

/** VA05's ALV list, with the popup of a row's Details in front (or a question with F12 off), or none. */
function screen(popup: "details" | "continue" | "question" | "none", transaction = "VA05"): Screen {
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
  return s;
}

/** A host whose popup has key 12 off: SAP GUI refuses the key, a button named Close window closes the popup, Yes saves. */
async function session(popup: "details" | "continue" | "question") {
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
        if (a.do === "press" && a.id === "wnd[1]/tbar[0]/btn[0]" && open !== "question") open = "none";
        if (a.do === "press" && a.id === "wnd[1]/usr/btnSPOP-OPTION1") throw new Error("Yes was pressed: that saves");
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

  test("a replay started on it (writes off): closed with Close window, then the recording runs", async () => {
    const { d, acts, popup } = await session("details");
    const r = await replay(d, OFF, recording());
    expect(r.aborted).toBeUndefined();
    expect(r.passed).toBe(true);
    expect(r.before).toEqual(['popup "Details" was open: key 12 is off there: pressed Close window']);
    expect(acts).toEqual([{ do: "key", key: 12 }, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, { do: "okcode", value: "/nVA05" }]);
    expect(popup()).toBe("none");
  });

  for (const which of ["continue", "question"] as const)
    test(`a replay started on one with no button that only closes (${which === "continue" ? "Continue, Find" : "Yes, No"}): not run, named, nothing answered`, async () => {
      const { d, acts, popup } = await session(which);
      const r = await replay(d, OFF, recording());
      expect(r.passed).toBe(false);
      expect(r.aborted).toStartWith(`popup "${which === "continue" ? "Details" : "Save Data"}`);
      expect(r.aborted).toContain(`is open, and the replay could not close it: key 12 is off there, and it has no Cancel or Close button (its buttons: ${which === "continue" ? "Continue, Find" : "Yes, No"}). Close it in SAP, then run the replay again`);
      expect(acts).toEqual([{ do: "key", key: 12 }]);
      expect(popup()).toBe(which);
    });

  test("the fake SAP GUI plays it, and e2e.mjs checks it through the shipped host on the Windows CI job", () => {
    const fake = readFileSync(join(import.meta.dir, "fake-sapgui.wsc"), "utf8");
    expect(fake).toContain('if (o.keysOff[v] == n) throw new Error(-2147467259, "The virtual key is not enabled.")');
    expect(fake).toContain("if (o.closes) ses.closeWindow(o.Id)");
    const world = JSON.stringify(JSON.parse(readFileSync(join(import.meta.dir, "fixtures/world.json"), "utf8")));
    expect(world).toContain('"keysOff":[12]');
    expect(world).toContain('"Tooltip":"Close window   (Enter)","Changeable":true,"closes":true');
    const e2e = readFileSync(join(import.meta.dir, "e2e.mjs"), "utf8");
    expect(e2e).toContain(`SAP GUI refused key 12 (F12): it is off in wnd[1] "Details"`);
    expect(e2e).toContain(`'popup "Details" was open: key 12 is off there: pressed Close window'`);
  });
});
