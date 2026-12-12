/**
 * Field test of 2026-12-12 (F8): 75 of 94 refusals with SAP_WRITE=off said "The document stays locked until they
 * save" or "release the lock", also on XD03's value help, SUIM, STRUST, the Fiori App Finder and Transfer Stock, where
 * nothing is open for change. Agents took it as wrong. The refusal now says what the screen is (Assessment.editing):
 * the lock and the hand-off of a Save only where a document is open for change, elsewhere that nothing is locked and
 * what to do instead. Text only: every verdict stays as it was. Synthetic screens, no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment } from "../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../src/diag/index.js";
import { ui5Editing } from "../src/fiori/ui5.js";
import { assessDiag, resolveTarget } from "../src/sapgui-diag/index.js";
import { assess } from "../src/sapgui/assess.js";
import type { Control, Screen } from "../src/sapgui/facts.js";
import { resolve } from "../src/sapgui/resolve.js";
import { assessAction } from "../src/webgui/assess.js";
import { openFiori } from "./contract/methods/fiori.js";
import { ORDER_EN } from "./contract/scenario.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const confirm = policyFromEnv({ SAP_WRITE: "confirm" });
/** What a refusal may say only where a document is open for change. */
const LOCK = /lock(?!ed\.)|save or leave|what you entered|will not save|leave without saving|"\/n"|Discard Draft/;

type Surface = boolean | "fiori" | "webdynpro";
const SURFACES: Surface[] = [false, "fiori", "webdynpro"];
const VISIBLE = [undefined, "window", "tab"] as const;

/** Every assessment shape decide words a write refusal for: a known write, one not known to be safe, one with a way round it, on a popup or not. */
const SHAPES: Assessment[] = [
  { risk: "commit", reason: 'button "Create (F6)"' },
  { risk: "commit", reason: 'button "Catalog" is not known to be safe, so it is treated as a write' },
  { risk: "commit", reason: 'button "Catalog" is not known to be safe, so it is treated as a write', popup: "Restrict Value Range" },
  { risk: "commit", reason: 'button "Yes": confirms a question', popup: "Information" },
  { risk: "commit", reason: 'button "Text View" is not known to be safe, so it is treated as a write', instead: "To read, switch to display mode first." },
];
const all = function* () {
  for (const policy of [off, confirm])
    for (const a of SHAPES) for (const surface of SURFACES) for (const visible of VISIBLE) for (const again of [false, true]) yield { policy, a, surface, visible, again };
};

describe("the refusal says what the screen is; the verdict stays", () => {
  test("nothing open for change: no lock, no save, no leaving; nothing is locked and a way on is said", () => {
    for (const { policy, a, surface, visible, again } of all()) {
      const v = decide(policy, { do: "press", id: "x" }, { ...a, editing: false }, again, surface, visible);
      expect(v.run).toBe(false);
      const text = v.run ? "" : v.refused;
      const what = JSON.stringify({ a, surface, visible, again });
      expect([what, text.startsWith(`this action may write to SAP (${a.reason}) and writes are off.`)]).toEqual([what, true]);
      expect([what, LOCK.test(text)]).toEqual([what, false]);
      expect([what, /nothing is locked/.test(text)]).toEqual([what, true]);
      expect([what, /only reads|move or read|To read/.test(text)]).toEqual([what, true]);
      // A popup takes no Back until it is closed: said to close it.
      if (a.popup && surface === false) expect([what, text.includes(`close the popup "${a.popup}" (Cancel/Escape)`)]).toEqual([what, true]);
      if (surface === "fiori") expect([what, text.includes("No draft is open on this page")]).toEqual([what, true]);
      if (policy === confirm && !again) expect(text).toContain("SAP_WRITE=confirm was removed");
    }
  });

  test("a document open for change, or a screen not read: the refusal is the same as before, with the lock", () => {
    for (const { policy, a, surface, visible, again } of all()) {
      const before = decide(policy, { do: "press", id: "x" }, a, again, surface, visible);
      expect(decide(policy, { do: "press", id: "x" }, { ...a, editing: true }, again, surface, visible)).toEqual(before);
    }
    const save = decide(off, { do: "press", id: "x" }, { risk: "commit", reason: 'button "Save (Ctrl+S)"', editing: true }, false, false, "window");
    expect(save.run ? "" : save.refused).toContain("The document stays locked until they save or leave");
  });

  test("editing changes no verdict: reads, writes on, logging off, the surface's own refusal, an unknown effect", () => {
    const cases: [Assessment, boolean][] = [
      [{ risk: "read", reason: "scroll" }, true],
      [{ risk: "navigate", reason: "tab" }, true],
      [{ risk: "commit", reason: "okcode /nex", closes: true }, false],
      [{ risk: "commit", reason: "/h", refusal: "the ABAP Debugger is not started." }, false],
      [{ risk: "commit", reason: "key F7 has no button here, so what it does is unknown" }, false],
      [{ risk: "commit", reason: 'button "Post"' }, false],
    ];
    for (const [a, runs] of cases)
      for (const editing of [undefined, true, false])
        for (const surface of SURFACES)
          for (const visible of VISIBLE) {
            const e = editing === undefined ? a : { ...a, editing };
            expect(decide(off, { do: "press", id: "x" }, e, false, surface, visible).run).toBe(runs);
            expect(decide(on, { do: "press", id: "x" }, e, false, surface, visible).run).toBe(!a.closes);
            // Text other than a write's hand-off (log off, the surface's refusal, an unknown effect) is the same whatever editing says.
            if (a.closes || a.refusal || /unknown/.test(a.reason)) expect(decide(off, { do: "press", id: "x" }, e, false, surface, visible)).toEqual(decide(off, { do: "press", id: "x" }, a, false, surface, visible));
          }
  });
});

// ---- SAP GUI scripting -----------------------------------------------------------------------------

const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, tip: string, changeable = true, text = ""): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable });
const win = (id: string, title: string, controls: Control[]) => ({ id, title, controls: [{ id, type: id === "wnd[0]" ? "GuiMainWindow" : "GuiModalWindow", name: id, text: title, tip: "", changeable: false }, ...controls] });

/** XD03's initial screen (Save greyed out), VA02's items (Save on offer), a report's selection screen (Save keeps a variant), with a popup or not. */
function gui(kind: "display" | "change" | "selection" | "unread", popup = false): Screen {
  const main: Control[] = [
    ...(kind === "unread" ? [] : [btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"), btn("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)", kind !== "display")]),
    ...(kind === "selection" ? [btn("wnd[0]/tbar[1]/btn[8]", "Execute   (F8)"), { id: "wnd[0]/usr/txt%_S_KUNNR_%_APP_%-TEXT", type: "GuiTextField", name: "%_S_KUNNR_%_APP_%-TEXT", text: "Customer", tip: "", changeable: false }] : []),
    btn("wnd[0]/tbar[1]/btn[25]", "Zorbit   (Shift+F1)"),
  ];
  const title = kind === "change" ? "Change Standard Order 4711: Overview" : "Customer List";
  return {
    transaction: kind === "change" ? "VA02" : "ZLIST",
    program: "SAPMZ",
    screen: "0100",
    language: "EN",
    activeWindow: popup ? "wnd[1]" : "wnd[0]",
    windows: [win("wnd[0]", title, main), ...(popup ? [win("wnd[1]", "Restrict Value Range", [btn("wnd[1]/tbar[0]/btn[7]", "Zorbit   (F7)"), btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (F12)")])] : [])],
  };
}
const guiRate = (s: Screen, action: Action) => {
  const a = normalizeAction(action);
  return assess(s, a, a.id ? resolve(s, a.id) : undefined);
};
const refusedText = (a: Assessment, action: Action, visible?: "window" | "tab", surface: Surface = false) => {
  const v = decide(off, normalizeAction(action), a, false, surface, visible);
  expect(v.run).toBe(false);
  return v.run ? "" : v.refused;
};

describe("SAP GUI: the refusal says whether a document is open for change", () => {
  const ZORBIT = { do: "press", id: "wnd[0]/tbar[1]/btn[25]" } as const;
  const POPUP_ZORBIT = { do: "press", id: "wnd[1]/tbar[0]/btn[7]" } as const;
  test("a display screen (Save greyed out) and a value help over it: nothing is locked", () => {
    for (const [s, action] of [
      [gui("display"), ZORBIT],
      [gui("display", true), POPUP_ZORBIT],
      [gui("selection"), ZORBIT],
    ] as const) {
      const a = guiRate(s, action);
      expect(a.risk).toBe("commit");
      expect(a.editing).toBe(false);
      for (const visible of VISIBLE) {
        const text = refusedText(a, action, visible);
        expect(text).not.toMatch(LOCK);
        expect(text).toContain("nothing is locked");
      }
    }
    expect(refusedText(guiRate(gui("display", true), POPUP_ZORBIT), POPUP_ZORBIT, "window")).toContain('close the popup "Restrict Value Range" (Cancel/Escape)');
  });
  test("a change screen (Save on offer), with a popup or not: the lock is said, as before", () => {
    for (const [s, action] of [
      [gui("change"), ZORBIT],
      [gui("change", true), POPUP_ZORBIT],
    ] as const) {
      const a = guiRate(s, action);
      expect(a.editing).toBe(true);
      expect(refusedText(a, action, "window")).toMatch(/lock/);
    }
    expect(refusedText(guiRate(gui("change"), ZORBIT), ZORBIT)).toMatch(/lock/);
  });
  test("a screen whose system toolbar was not read: not known, the text as before", () => {
    const a = guiRate(gui("unread"), ZORBIT);
    expect(a.risk).toBe("commit");
    expect(a.editing).toBeUndefined();
    expect(refusedText(a, ZORBIT, "window")).toContain("The document stays locked");
  });
});

// ---- SAP GUI over DIAG -----------------------------------------------------------------------------

const key = (vkey: number, k: string, text: string, enabled = true): DiagKey => ({ vkey, key: k, text, tooltip: "", icon: "", enabled });
const dwin = (over: Partial<DiagWindow>): DiagWindow =>
  ({ index: 0, modal: false, title: "Customer List", program: "SAPMZ", dynpro: "0100", guiStatus: "A", guiStatusProgram: "SAPMZ", size: { rows: 30, cols: 120 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;
function diag(kind: "display" | "change" | "selection" | "unread"): DiagScreen {
  const keys = [key(3, "F3", "Back"), key(12, "F12", "Cancel"), ...(kind === "display" ? [] : [key(11, "Ctrl+S", "Save")]), key(13, "Shift+F1", "Zorbit")];
  const toolbar = [key(13, "Shift+F1", "Zorbit"), ...(kind === "selection" ? [key(8, "F8", "Execute")] : [])];
  const main = dwin({ toolbar, keys, ...(kind === "unread" ? {} : { keysRead: true }), ...(kind === "change" ? { title: "Change Standard Order 4711: Overview" } : {}) });
  return { mode: 0, step: 1, session: { system: "XYZ", client: "100", user: "U", language: "E", tcode: kind === "change" ? "VA02" : "ZLIST" }, windows: [main] } as DiagScreen;
}

describe("SAP GUI over DIAG: the refusal says whether a document is open for change", () => {
  const action = normalizeAction({ do: "key", key: "Shift+F1" });
  const rate = (s: DiagScreen) => assessDiag(s, action, resolveTarget(s, action));
  test("Save not among the active keys, or a selection screen: nothing is locked", () => {
    for (const s of [diag("display"), diag("selection")]) {
      const a = rate(s);
      expect(a.risk).toBe("commit");
      expect(a.editing).toBe(false);
      expect(refusedText(a, action, "window")).not.toMatch(LOCK);
      expect(refusedText(a, action)).toContain("nothing is locked");
    }
  });
  test("Save active: the lock is said; keys not read whole: not known", () => {
    expect(rate(diag("change")).editing).toBe(true);
    expect(refusedText(rate(diag("change")), action, "window")).toMatch(/lock/);
    expect(rate(diag("unread")).editing).toBeUndefined();
  });
});

// ---- Web GUI ---------------------------------------------------------------------------------------

const lines = (...l: string[]) => l.join("\n");
const webView = (kind: "display" | "change" | "selection" | "unread", popup = false) =>
  lines(
    `TRANSACTION ${kind === "change" ? "VA02" : "ZLIST"}  PROGRAM SAPMZ  SCREEN ${kind === "selection" ? "1000" : "0100"}  SYSTEM XYZ (100) host`,
    `WINDOW wnd[0]  "${kind === "change" ? "Change Standard Order 4711: Overview" : "Customer List"}"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    ...(kind === "unread" ? [] : ["wnd[0]/tbar[0]/btn[3]  button  Back (F3)", `wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)${kind === "display" ? "  (greyed out: SAP does not offer it now)" : ""}`]),
    ...(kind === "selection" ? ["wnd[0]/tbar[1]/btn[8]  button  Execute (F8)"] : []),
    "wnd[0]/tbar[1]/btn[25]  button  Zorbit (Shift+F1)",
    ...(popup ? ['WINDOW wnd[1]  "Restrict Value Range"', "wnd[1]/tbar[0]/btn[7]  button  Zorbit (F7)", "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)"] : []),
  );
const webRate = (action: Action, view: string) => assessAction(normalizeAction(action), view, [], { language: "EN" });

describe("Web GUI: the refusal says whether a document is open for change", () => {
  const ZORBIT = { do: "press", id: "wnd[0]/tbar[1]/btn[25]" } as const;
  const POPUP_ZORBIT = { do: "press", id: "wnd[1]/tbar[0]/btn[7]" } as const;
  test("Save greyed out, a value help over it, a selection screen: nothing is locked", () => {
    for (const [view, action] of [
      [webView("display"), ZORBIT],
      [webView("display", true), POPUP_ZORBIT],
      [webView("selection"), ZORBIT],
    ] as const) {
      const a = webRate(action, view);
      expect(a.risk).toBe("commit");
      expect(a.editing).toBe(false);
      const text = refusedText(a, action, "tab");
      expect(text).not.toMatch(LOCK);
      expect(text).toContain("nothing is locked");
      expect(text).toContain("they can press it in their SAP tab");
    }
  });
  test("Save on offer: the lock is said; no system toolbar shown: not known", () => {
    for (const [view, action] of [
      [webView("change"), ZORBIT],
      [webView("change", true), POPUP_ZORBIT],
    ] as const) {
      const a = webRate(action, view);
      expect(a.editing).toBe(true);
      expect(refusedText(a, action, "tab")).toMatch(/lock/);
    }
    expect(webRate(ZORBIT, webView("unread")).editing).toBeUndefined();
  });
});

// ---- Fiori -----------------------------------------------------------------------------------------

type Fake = { id: string; width?: number; visible?: boolean; type?: string; editable?: boolean };
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location, window: g.window };
/** A launchpad page, as ui5Editing reads it in the browser: its address and the UI5 elements on screen. */
function page(hash: string, elements: Fake[]): void {
  const all = Object.fromEntries(
    elements.map((e) => [
      e.id,
      {
        getId: () => e.id,
        getVisible: () => e.visible !== false,
        getDomRef: () => ({ getBoundingClientRect: () => ({ width: e.width ?? 100 }) }),
        isA: (t: string) => t === e.type,
        getModel: (m: string) => (m === "ui" && e.editable !== undefined ? { getProperty: (p: string) => (p === "/editable" ? e.editable : undefined) } : undefined),
      },
    ]),
  );
  g.location = { hash };
  g.window = { sap: { ui: { getCore: () => ({ mElements: all }), require: () => undefined, core: {} } } };
}
afterEach(() => {
  g.location = saved.location;
  g.window = saved.window;
});

describe("Fiori: the refusal says whether a draft is open", () => {
  test("the App Finder, a list report, a create app's page: no draft, nothing is locked", () => {
    page("#Shell-appfinder&/catalog", [{ id: "catalogButton" }]);
    expect(ui5Editing()).toBe(false);
    page("#Material-transferStock", [{ id: "application-Material-transferStock-component---main--addSloc" }]);
    expect(ui5Editing()).toBe(false);
    // An object page in display mode.
    page("#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000509',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)", [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: false }]);
    expect(ui5Editing()).toBe(false);
    const text = refusedText({ risk: "commit", reason: 'button "Catalog": button that is not known to be safe', editing: false }, { do: "press", id: "catalogButton" }, "tab", "fiori");
    expect(text).toContain("No draft is open on this page, so nothing is locked.");
    expect(text).not.toMatch(LOCK);
  });
  test("a draft by its address or its Discard Draft button, an object page in edit mode: the lock is said", () => {
    page("#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)", []);
    expect(ui5Editing()).toBe(true);
    page("#PurchaseOrder-manage&/C_PurchaseOrderTP('4500000509')", [{ id: "app--fe::FooterBar::StandardAction::Discard" }]);
    expect(ui5Editing()).toBe(true);
    page("#Customer-manage&/Customer('17300031')", [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: true }]);
    expect(ui5Editing()).toBe(true);
    // A Discard button hidden or off screen says nothing.
    page("#Customer-manage", [{ id: "x--discard", visible: false }, { id: "y--discard", width: 0 }]);
    expect(ui5Editing()).toBe(false);
    const text = refusedText({ risk: "commit", reason: 'button "Save": standard action that writes (id)', editing: true }, { do: "press", id: "save" }, "tab", "fiori");
    expect(text).toContain("The document stays locked");
  });
});

describe("Fiori driver: the assessment of a page says whether a draft is open", () => {
  test("Edit on the active object page: no draft yet, nothing is locked; Save on the draft: the lock is said", async () => {
    const edit = normalizeAction({ do: "press", id: "so::Obj--edit" });
    const object = await openFiori(ORDER_EN, "object");
    const a = await object.driver.assess(edit);
    expect(a.risk).toBe("commit");
    expect(a.editing).toBe(false);
    const text = refusedText(a, edit, "tab", "fiori");
    expect(text).toContain("No draft is open on this page, so nothing is locked.");
    // The reason says what Edit would do ("which locks the document"); the rest says no lock is held.
    expect(text.replace(a.reason, "")).not.toMatch(LOCK);
    const save = normalizeAction({ do: "press", id: "so::Obj--activate" });
    const draft = await openFiori(ORDER_EN, "draft");
    const b = await draft.driver.assess(save);
    expect(b.risk).toBe("commit");
    expect(b.editing).toBe(true);
    expect(refusedText(b, save, "tab", "fiori")).toContain("The document stays locked");
  });
});
