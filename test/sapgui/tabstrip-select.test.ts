/**
 * A select on a tab strip with the tab in "value" (bench 2026-12-07, P2P-06 scripting: {"do":"select",
 * "id":"tabsITEM_DETAIL","value":"tabpTABIDT16"}). It was refused as a possible write with writes off, and the
 * refusal said "do not look for another way", so the agent gave up while pressing the tab works. Now it is judged
 * as that tab (a click on it, navigation), and the act goes to the tab. Synthetic screens, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { asJudged, decide, policyFromEnv, UNSURE } from "../../src/core/guard.js";
import { normalizeAction } from "../../src/core/action.js";
import { type Action, ActionError } from "../../src/core/types.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const STRIP = "wnd[0]/usr/subSUB0:ZPROG:0010/tabsITEM_DETAIL";

const SCREEN: Screen = {
  transaction: "ZT23",
  program: "ZPROG",
  screen: "0014",
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [
    {
      id: "wnd[0]",
      title: "Synthetic Order 4711",
      controls: [
        { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Synthetic Order 4711" },
        { id: "wnd[0]/tbar[0]/btn[11]", type: "GuiButton", name: "btn[11]", text: "", tip: "Save   (Ctrl+S)", changeable: true },
        { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "", tip: "Back   (F3)" },
        { id: "wnd[0]/tbar[1]/btn[20]", type: "GuiButton", name: "btn[20]", text: "Zorbit", tip: "" },
        { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr" },
        { id: STRIP, type: "GuiTabStrip", name: "ITEM_DETAIL", selectedTab: `${STRIP}/tabpTABIDT1` },
        { id: `${STRIP}/tabpTABIDT1`, type: "GuiTab", name: "TABIDT1", text: "Material Data", selected: true },
        { id: `${STRIP}/tabpTABIDT16`, type: "GuiTab", name: "TABIDT16", text: "Delivery Address" },
        { id: `${STRIP}/tabpTABIDT8`, type: "GuiTab", name: "TABIDT8", text: "Delivery Schedule" },
      ],
    },
  ],
};

const strip = SCREEN.windows[0]?.controls.find((c) => c.id === STRIP) as Control;
const OFF = policyFromEnv({ SAP_WRITE: "off" });

/** A driver over a host that always shows `screen`, and the actions it was sent. */
async function on(screen: Screen) {
  const acts: unknown[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return structuredClone(screen) as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        acts.push(params.action);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  return { d, acts };
}

/** What the server does: assess, decide under writes off on a window the user sees, act with the action judged. */
async function serve(action: Action) {
  const { d, acts } = await on(SCREEN);
  const a = normalizeAction(action);
  const assessment = await d.assess(a);
  const verdict = decide(OFF, a, assessment, false, false, "window");
  if (verdict.run) await d.act(asJudged(a, assessment));
  return { assessment, verdict, acts };
}

const message = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return e instanceof ActionError ? e.message : `not an ActionError: ${String(e)}`;
  }
  return "";
};

describe("a tab strip's select is a click on the tab its value names", () => {
  test("by the tab's id, its name, its full id or its title: navigation, judged as that tab", () => {
    for (const value of ["tabpTABIDT16", "TABIDT16", `${STRIP}/tabpTABIDT16`, "delivery address", "Delivery Add"]) {
      const a = assess(SCREEN, { do: "select", id: STRIP, value }, strip);
      expect([value, a.risk, a.resolved]).toEqual([value, "navigate", `${STRIP}/tabpTABIDT16`]);
    }
    // press and click on the strip with a value mean the same.
    for (const d of ["press", "click"]) expect(assess(SCREEN, { do: d, id: STRIP, value: "tabpTABIDT8" }, strip)).toMatchObject({ risk: "navigate", resolved: `${STRIP}/tabpTABIDT8` });
  });

  test("with writes off it runs, and the act goes to the tab, not the strip (P2P-06)", async () => {
    const { verdict, acts } = await serve({ do: "select", id: "tabsITEM_DETAIL", value: "tabpTABIDT16" });
    expect(verdict).toEqual({ run: true });
    expect(acts).toEqual([{ do: "select", id: `${STRIP}/tabpTABIDT16` }]);
  });

  test("act alone (no guard in front) finds the same tab", async () => {
    const { d, acts } = await on(SCREEN);
    await d.act({ do: "press", id: "tabsITEM_DETAIL", value: "Delivery Schedule" });
    expect(acts).toEqual([{ do: "select", id: `${STRIP}/tabpTABIDT8` }]);
  });

  test("a value that names no tab, or none, is refused with the strip's tabs; nothing is sent", async () => {
    expect(message(() => assess(SCREEN, { do: "select", id: STRIP }, strip))).toBe(
      'tabsITEM_DETAIL is a tab strip: select one of its tabs by its id, e.g. {"do":"select","id":"tabpTABIDT16"}. Tabs: tabpTABIDT1 Material Data (selected), tabpTABIDT16 Delivery Address, tabpTABIDT8 Delivery Schedule.',
    );
    expect(message(() => assess(SCREEN, { do: "select", id: STRIP, value: "Conditions" }, strip))).toStartWith('tabsITEM_DETAIL is a tab strip with no tab "Conditions": ');
    // "Delivery" starts two titles: no guess.
    expect(message(() => assess(SCREEN, { do: "select", id: STRIP, value: "Delivery" }, strip))).toStartWith('tabsITEM_DETAIL is a tab strip with no tab "Delivery": ');
    const { d, acts } = await on(SCREEN);
    await expect(d.assess({ do: "select", id: "tabsITEM_DETAIL", value: "Conditions" })).rejects.toThrow("is a tab strip with no tab");
    await expect(d.act({ do: "select", id: "tabsITEM_DETAIL" })).rejects.toThrow("is a tab strip:");
    expect(acts).toEqual([]);
  });

  test("the value never reaches another control: Save named as the tab is no tab, and is not run", async () => {
    for (const value of ["wnd[0]/tbar[0]/btn[11]", "btn[11]", "Save"]) {
      expect(message(() => assess(SCREEN, { do: "select", id: STRIP, value }, strip))).toStartWith(`tabsITEM_DETAIL is a tab strip with no tab "${value}"`);
    }
    const { d, acts } = await on(SCREEN);
    await expect(d.act({ do: "select", id: "tabsITEM_DETAIL", value: "wnd[0]/tbar[0]/btn[11]" })).rejects.toThrow("is a tab strip with no tab");
    expect(acts).toEqual([]);
  });

  test("a double-click on the strip is still judged by F2, not as the tab", () => {
    expect(assess(SCREEN, { do: "dblclick", id: STRIP, value: "tabpTABIDT16" }, strip).resolved).toBeUndefined();
  });
});

describe("refusals that are not about a write say what to do instead", () => {
  test("select on a kind of control that cannot be selected: said with what to use, not as a write; nothing sent", async () => {
    const usr = SCREEN.windows[0]?.controls.find((c) => c.id === "wnd[0]/usr") as Control;
    const text = message(() => assess(SCREEN, { do: "select", id: "wnd[0]/usr" }, usr));
    expect(text).toBe('wnd[0]/usr is a GuiUserArea, which cannot be selected: "select" takes a tab, a radio button, a menu entry, or a table or grid row with "row". Use "set" for a field, "check" for a checkbox, "dblclick" for a list entry, "focus" to put the cursor on it.');
    expect(text).not.toContain("writes are off");
    const { d, acts } = await on(SCREEN);
    await expect(d.assess({ do: "press", id: "wnd[0]/usr" })).rejects.toThrow("is a GuiUserArea, not a button");
    expect(acts).toEqual([]);
  });

  test("a button not known to be safe is still refused, without forbidding the way that only moves", async () => {
    const { verdict, acts } = await serve({ do: "press", id: "wnd[0]/tbar[1]/btn[20]" });
    expect(verdict.run).toBe(false);
    expect(acts).toEqual([]);
    const text = (verdict as { refused: string }).refused;
    expect(text).toContain("is not known to be safe");
    expect(text).toContain(UNSURE);
    expect(text).toContain('If it is the step the task needs, ask the user to press "Zorbit"');
    expect(text).not.toContain("stop and ask");
    expect(text).not.toContain("another way");
    // Headless (nobody sees the window), and the second refusal: the same, shorter.
    const a = normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[20]" });
    const rated = assess(SCREEN, a, SCREEN.windows[0]?.controls.find((c) => c.id === "wnd[0]/tbar[1]/btn[20]"));
    for (const v of [decide(OFF, a, rated), decide(OFF, a, rated, true), decide(OFF, a, rated, true, false, "window")]) {
      expect(v.run).toBe(false);
      expect((v as { refused: string }).refused).toContain(UNSURE);
      expect((v as { refused: string }).refused).not.toContain("another way");
    }
  });

  test("a real write still says not to look for another way, and is not run", async () => {
    const { verdict, acts } = await serve({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" });
    expect(verdict.run).toBe(false);
    expect(acts).toEqual([]);
    expect((verdict as { refused: string }).refused).toContain("do not leave, discard, retry or look for another way");
    expect((verdict as { refused: string }).refused).not.toContain(UNSURE);
  });
});

describe("a strip id written nearly right", () => {
  test("the act goes to the tab the guard judged, not to the strip", async () => {
    // "ctxtITEM_DETAIL" for "tabsITEM_DETAIL": the driver reads it as the strip, an id written nearly right; the
    // assessment keeps the tab as the control acted on, and the act goes to it.
    const { verdict, acts, assessment } = await serve({ do: "select", id: "ctxtITEM_DETAIL", value: "tabpTABIDT16" });
    expect(assessment.resolved).toBe(`${STRIP}/tabpTABIDT16`);
    expect(verdict).toEqual({ run: true });
    expect(acts).toEqual([{ do: "select", id: `${STRIP}/tabpTABIDT16` }]);
  });
});
