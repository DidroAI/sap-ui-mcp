/**
 * What a refusal says with writes off; every verdict stays as it was.
 *
 * Field test of 2026-12-12 (F8): 75 of 94 refusals with SAP_WRITE=off said "The document stays locked until they
 * save" or "release the lock", also on XD03's value help, SUIM, STRUST, the Fiori App Finder and Transfer Stock, where
 * nothing is open for change. Agents took it as wrong. The refusal now says what the screen is (Assessment.editing):
 * the lock and the hand-off of a Save only where a document is open for change, elsewhere that nothing is locked and
 * what to do instead. Text only: every verdict stays as it was. Synthetic screens, no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { namesExecute } from "../../src/guard/assess-helpers.js";
import { decide, policyFromEnv, stepOf, UNSURE, unknownEffect } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { refusedOff } from "../helpers/guard-screens.js";
import { ui5Editing } from "../../src/surfaces/fiori/page/draft.js";
import { writeRule } from "../../src/mcp/texts.js";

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
      expect([what, /only read|move or read|To read/.test(text)]).toEqual([what, true]);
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

describe("F8 is Execute by its whole name only", () => {
  test("Execute (F8) is a selection screen; Test/Execute (F8), Park, Refresh are not", () => {
    for (const t of ["Execute", "Execute   (F8)", " Ausführen (F8)", "Exécuter", "ejecutar (F8)"]) expect([t, namesExecute(t)]).toEqual([t, true]);
    for (const t of ["Test/Execute (F8)", "Test/Execute", "Execute in Background", "Park (F8)", "Refresh (F8)", "", undefined]) expect([t, namesExecute(t)]).toEqual([t, false]);
    expect(namesExecute("", "Execute (F8)")).toBe(true);
  });
  // SE37 in change mode: the editor holds the lock, Save is on offer, F8 is "Test/Execute (F8)".
  const editor = "Test/Execute   (F8)";
  test("SAP GUI: an editor whose F8 is Test/Execute holds a document open for change", () => {
    const s = gui("selection");
    const main = s.windows[0] as { controls: Control[] };
    main.controls = main.controls.flatMap((c) => (c.id === "wnd[0]/tbar[1]/btn[8]" ? [{ ...c, tip: editor }] : c.id.includes("%_APP_%") ? [] : [c]));
    const a = guiRate(s, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" });
    expect(a.risk).toBe("commit");
    expect(a.editing).toBe(true);
    expect(refusedText(a, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, "window")).toMatch(/lock/);
  });
  test("DIAG and Web GUI: the same", () => {
    const s = diag("selection");
    const w = s.windows[0] as DiagWindow;
    w.toolbar = w.toolbar.map((k) => (k.vkey === 8 ? { ...k, text: "Test/Execute" } : k));
    const action = normalizeAction({ do: "key", key: "Shift+F1" });
    expect(assessDiag(s, action, resolveTarget(s, action)).editing).toBe(true);
    const view = webView("selection").replace("button  Execute (F8)", "button  Test/Execute (F8)");
    expect(webRate({ do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, view).editing).toBe(true);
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
const webRate = (action: Action, view: string) => webAssess(normalizeAction(action), view, [], { language: "EN" });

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
      // Not known to be safe, and nothing open for change: the user is asked, the agent is not stopped (SAP-162).
      expect(text).toContain(`If it is the step the task needs, ask the user to press "${action.id === POPUP_ZORBIT.id ? "Zorbit (F7)" : "Zorbit (Shift+F1)"}" (${action.id}) in their SAP tab`);
      expect(text).not.toContain("stop and ask");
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

/** A UI5 element: `types` the classes it is (isA), `parent` its parent's id, `editable` its "ui" model (an object page) or its own (a field). */
type Fake = { id: string; width?: number; visible?: boolean; type?: string; types?: string[]; parent?: string; editable?: boolean; enabled?: boolean; open?: boolean };
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location, window: g.window };
/** A launchpad page, as ui5Editing reads it in the browser: its address, the UI5 elements on screen, the launchpad's dirty flag. */
function page(hash: string, elements: Fake[], dirty?: boolean): void {
  const all: Record<string, unknown> = Object.fromEntries(
    elements.map((e) => [
      e.id,
      {
        getParent: () => (e.parent ? all[e.parent] : undefined),
        getEditable: () => e.editable,
        getEnabled: () => e.enabled,
        getId: () => e.id,
        getVisible: () => e.visible !== false,
        getDomRef: () => ({ getBoundingClientRect: () => ({ width: e.width ?? 100 }) }),
        isA: (t: string) => t === e.type || (e.types ?? []).includes(t),
        isOpen: () => e.open === true,
        getModel: (m: string) => (m === "ui" && e.editable !== undefined ? { getProperty: (p: string) => (p === "/editable" ? e.editable : undefined) } : undefined),
      },
    ]),
  );
  g.location = { hash };
  g.window = { sap: { ui: { getCore: () => ({ mElements: all }), require: () => undefined, core: {} }, ...(dirty === undefined ? {} : { ushell: { Container: { getDirtyFlag: () => dirty } } }) } };
}
afterEach(() => {
  g.location = saved.location;
  g.window = saved.window;
});
const DISPLAY_OP = "#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000509',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)";

describe("Fiori: the refusal says whether a draft is open", () => {
  test("the launchpad's home and App Finder, an object page in display mode: nothing is locked", () => {
    page("#Shell-appfinder&/catalog", [{ id: "catalogButton" }]);
    expect(ui5Editing()).toBe("none");
    page("#Shell-home", []);
    expect(ui5Editing()).toBe("none");
    page(DISPLAY_OP, [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: false }]);
    expect(ui5Editing()).toBe("none");
    const text = refusedText({ risk: "commit", reason: 'button "Catalog": button that is not known to be safe', editing: false }, { do: "press", id: "catalogButton" }, "tab", "fiori");
    expect(text).toContain("No draft is open on this page, so nothing is locked.");
    expect(text).not.toMatch(LOCK);
  });
  test("no proof either way: a create app's page, a freestyle form, a dialog over a display page: not known, the hand-off as before", () => {
    // Transfer Stock: the user's input sits on a page with no draft and no object page; Back would lose it.
    page("#Material-transferStock", [{ id: "application-Material-transferStock-component---main--addSloc", type: "sap.m.Input" }]);
    expect(ui5Editing()).toBe("unknown");
    page("#Shell-homeless", []);
    expect(ui5Editing()).toBe("unknown");
    page(DISPLAY_OP, [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: false }, { id: "create", type: "sap.m.Dialog", open: true }]);
    expect(ui5Editing()).toBe("unknown");
    page(DISPLAY_OP, [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: false }, { id: "pop", type: "sap.m.Popover", open: true, width: 0 }]);
    expect(ui5Editing()).toBe("unknown");
    // A display page with a closed dialog left in the registry: nothing open.
    page(DISPLAY_OP, [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: false }, { id: "old", type: "sap.m.Dialog", open: false }]);
    expect(ui5Editing()).toBe("none");
    // An object page hidden (another app on screen) proves nothing.
    page("#Customer-manage", [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: false, width: 0 }]);
    expect(ui5Editing()).toBe("unknown");
    const post = { do: "press", id: "post" } as const;
    const text = refusedText({ risk: "commit", reason: 'button "Post"' }, post, "tab", "fiori");
    expect(text).toContain("Stay on this page");
    expect(text).not.toContain("nothing is locked");
  });
  test("a draft by its address or its Discard Draft button, an object page in edit mode, the dirty flag: the lock is said", () => {
    page("#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)", []);
    expect(ui5Editing()).toBe("open");
    page("#PurchaseOrder-manage&/C_PurchaseOrderTP('4500000509')", [{ id: "app--fe::FooterBar::StandardAction::Discard" }]);
    expect(ui5Editing()).toBe("open");
    page("#Customer-manage&/Customer('17300031')", [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: true }]);
    expect(ui5Editing()).toBe("open");
    page("#Material-transferStock", [], true);
    expect(ui5Editing()).toBe("open");
    // The dirty flag wins over the home page's address, as over a display page.
    page("#Shell-home", [], true);
    expect(ui5Editing()).toBe("open");
    page("#Material-transferStock", [], false);
    expect(ui5Editing()).toBe("unknown");
    // A Discard button hidden or off screen says nothing.
    page("#Customer-manage", [{ id: "x--discard", visible: false }, { id: "y--discard", width: 0 }]);
    expect(ui5Editing()).toBe("unknown");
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
  test("a page with no object page and no draft: not known, the hand-off as before", async () => {
    const edit = normalizeAction({ do: "press", id: "so::Obj--edit" });
    const { driver, world } = await openFiori(ORDER_EN, "object");
    world.controls = world.controls.filter((c) => !c.isA("sap.uxap.ObjectPageLayout"));
    const a = await driver.assess(edit);
    expect(a.risk).toBe("commit");
    expect(a.editing).toBeUndefined();
    const text = refusedText(a, edit, "tab", "fiori");
    expect(text).toContain("Stay on this page");
    expect(text).not.toContain("nothing is locked");
  });
  test("writes on: the page is not read for it, and the verdict is the same", async () => {
    const edit = normalizeAction({ do: "press", id: "so::Obj--edit" });
    const { driver, world } = await openFiori(ORDER_EN, "object");
    const run = world.run.bind(world);
    let asked = 0;
    world.run = (fn, arg) => {
      if (fn.name === "ui5Editing") asked++;
      return run(fn, arg);
    };
    const a = await driver.assess(edit, { writes: "on" });
    expect(a.risk).toBe("commit");
    expect(a.editing).toBeUndefined();
    expect(asked).toBe(0);
    expect(decide(on, edit, a).run).toBe(true);
    const b = await driver.assess(edit, { writes: "off" });
    expect(b.editing).toBe(false);
    expect(asked).toBe(1);
    expect({ ...b, editing: undefined }).toEqual({ ...a, editing: undefined });
    expect(decide(off, edit, b).run).toBe(false);
  });
});

// ---- Fiori list and overview pages (field test rerun 2026-12-13, F8 residue) ------------------------

/** Synthetic pages after the shapes of the rerun's list pages: a table with a search, a filter bar, a select dialog over a list. */
const T = (id: string, extra: Partial<Fake> = {}): Fake => ({ id, types: ["sap.m.Table", "sap.m.ListBase"], ...extra });
const field = (id: string, parent?: string, extra: Partial<Fake> = {}): Fake => ({ id, types: ["sap.m.Input", "sap.m.InputBase"], ...(parent ? { parent } : {}), ...extra });
const select = (id: string, parent?: string): Fake => ({ id, types: ["sap.m.Select"], ...(parent ? { parent } : {}) });

describe("Fiori: a list or overview page holds nothing open for change", () => {
  test("a table with a search field, tables and links, a filter bar, filters in a toolbar, a dropdown outside a form: none", () => {
    // Manage Date Functions: a smart table, its table, a search in its toolbar.
    page("#DateFunction-manage", [{ id: "st", types: ["sap.ui.comp.smarttable.SmartTable"] }, T("tbl", { parent: "st" }), { id: "tb", types: ["sap.m.OverflowToolbar", "sap.m.Toolbar"], parent: "tbl" }, { id: "search", types: ["sap.m.SearchField"], parent: "tb" }]);
    expect(ui5Editing()).toBe("none");
    // An overview: two empty tables and two links.
    page("#AnalyticQuery-manageV2", [{ id: "pg", types: ["sap.m.Page"] }, T("t1", { parent: "pg" }), T("t2", { parent: "pg" }), { id: "l1", types: ["sap.m.Link"], parent: "pg" }]);
    expect(ui5Editing()).toBe("none");
    // A list report: its filter fields sit in a filter bar.
    page("#Supplier-manage", [{ id: "fb", types: ["sap.ui.comp.smartfilterbar.SmartFilterBar", "sap.ui.comp.filterbar.FilterBar"] }, field("f1", "fb"), field("f2", "fb"), T("tbl")]);
    expect(ui5Editing()).toBe("none");
    // A freestyle list: dropdown filters above the table, outside any form.
    page("#IntelligentScenario-manage", [{ id: "pg", types: ["sap.m.Page"] }, { id: "search", types: ["sap.m.SearchField"], parent: "pg" }, select("status", "pg"), select("turnkey", "pg"), T("tbl", { parent: "pg" })]);
    expect(ui5Editing()).toBe("none");
    // A card of an overview page.
    page("#Sales-overview", [{ id: "card", types: ["sap.f.Card"] }]);
    expect(ui5Editing()).toBe("none");
    // A field that is not editable is no input.
    page("#Supplier-manage", [T("tbl"), field("f1", undefined, { editable: false }), field("f2", undefined, { enabled: false })]);
    expect(ui5Editing()).toBe("none");
  });
  test("a select dialog, a value help, a field's dropdown over a list or a display page: the page behind decides", () => {
    const list = [{ id: "pg", types: ["sap.m.Page"] }, T("tbl", { parent: "pg" })];
    // Manage KPIs and Reports: "Select Tag", a SelectDialog around its sap.m.Dialog.
    page("#AnalyticObject-manage", [...list, { id: "sd", types: ["sap.m.SelectDialog", "sap.m.SelectDialogBase"] }, { id: "sd-dialog", types: ["sap.m.Dialog"], parent: "sd", open: true }, { id: "sd-list", types: ["sap.m.List", "sap.m.ListBase"], parent: "sd-dialog" }, field("sd-search", "sd-dialog")]);
    expect(ui5Editing()).toBe("none");
    page(DISPLAY_OP, [{ id: "op", type: "sap.uxap.ObjectPageLayout", editable: false }, { id: "vh", types: ["sap.ui.comp.valuehelpdialog.ValueHelpDialog", "sap.m.Dialog"], open: true }]);
    expect(ui5Editing()).toBe("none");
    page("#Supplier-manage", [...list, select("status", "pg"), { id: "status-popover", types: ["sap.m.Popover"], parent: "status", open: true }]);
    expect(ui5Editing()).toBe("none");
  });
  test("input of a document beside a list, a dropdown in a form or a row, a dialog that is no chooser: not known, as before", () => {
    // A create page: a header field outside any filter bar, and an items table.
    page("#PurchaseRequisition-create", [field("header"), T("items")]);
    expect(ui5Editing()).toBe("unknown");
    page("#Payment-post", [{ id: "form", types: ["sap.ui.layout.form.SimpleForm"] }, select("terms", "form"), T("items")]);
    expect(ui5Editing()).toBe("unknown");
    // Inline editing in a table row.
    page("#Stock-transfer", [T("tbl"), { id: "row", types: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: "tbl" }, field("qty", "row")]);
    expect(ui5Editing()).toBe("unknown");
    page("#Stock-transfer", [T("tbl"), { id: "row", types: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: "tbl" }, select("sloc", "row")]);
    expect(ui5Editing()).toBe("unknown");
    // A create dialog over a list.
    page("#Supplier-manage", [T("tbl"), { id: "create", types: ["sap.m.Dialog"], open: true }, field("name", "create")]);
    expect(ui5Editing()).toBe("unknown");
    // No list, no object page: a freestyle page with nothing to judge by.
    page("#Some-app", [{ id: "pg", types: ["sap.m.Page"] }, { id: "l1", types: ["sap.m.Link"], parent: "pg" }]);
    expect(ui5Editing()).toBe("unknown");
    // A draft or the dirty flag wins over a list.
    page("#Supplier-manage", [T("tbl"), { id: "x--discard" }]);
    expect(ui5Editing()).toBe("open");
    page("#Supplier-manage", [T("tbl")], true);
    expect(ui5Editing()).toBe("open");
  });
});

// ---- the hand-over: every refusal of a write names the control the user presses -------------------

describe("every refusal of a write hands it over: ask the user to press the named control", () => {
  /** The control by its label and, on a screen the user sees, the id the agent addressed it by. */
  const step = (a: Assessment, seen: boolean) => {
    const label = /"([^"]+)"/.exec(a.reason)?.[1];
    return seen ? `ask the user to press "${label}" (x)` : `so they can enter it in their own sap and press "${label}".`;
  };
  test("all shapes, surfaces, places, first and again, whatever the screen holds", () => {
    for (const { policy, a, surface, visible, again } of all())
      for (const editing of [undefined, true, false]) {
        const v = decide(policy, { do: "press", id: "x" }, editing === undefined ? a : { ...a, editing }, again, surface, visible);
        const text = v.run ? "" : v.refused;
        const what = JSON.stringify({ a, surface, visible, again, editing });
        expect([what, text.toLowerCase().includes(step(a, !!visible).toLowerCase())]).toEqual([what, true]);
        if (visible) {
          expect([what, text.includes("say what you prepared") && text.includes(`in their SAP ${visible}`)]).toEqual([what, true]);
          // A write the server knows is the user's step; one only not known to be safe, if it is the step the task needs.
          // Only a named write where something may be open for change stops the agent (SAP-162).
          const unsure = /not known to be safe/.test(a.reason);
          if (!a.instead)
            expect([what, unsure ? /If it is the step (?:the task needs|that saves), ask the user/.test(text) : editing === false ? /left to the user: ask the user/.test(text) : /left (?:to|for) the user: stop/.test(text)]).toEqual([what, true]);
        } else {
          // Nobody sees this session: the user gets the values to enter in their own SAP; nobody is asked to press a
          // control here, and nobody is told to stop where the text then says to leave with /n.
          expect([what, /tell the user what you prepared \(the values\)/i.test(text)]).toEqual([what, true]);
          expect([what, /stop and ask|in SAP;|in their SAP (window|tab)/i.test(text)]).toEqual([what, false]);
        }
      }
  });
  test("a session nobody sees: no stop and no control to press there next to the /n that leaves it", () => {
    const save = { risk: "commit", reason: "key 11: Save (Ctrl+S)" } as Assessment;
    for (const again of [false, true]) {
      const v = decide(off, { do: "key", key: 11 }, save, again, false, undefined);
      const text = v.run ? "" : v.refused;
      expect(text).toContain("/n");
      expect(text).not.toMatch(/stop|in SAP;|in their SAP (window|tab)/i);
      expect(text.toLowerCase()).toContain('tell the user what you prepared (the values), so they can enter it in their own sap and press "save (ctrl+s)".');
    }
    // A button: no GUI id the user could not find in their own SAP.
    const v = decide(off, { do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, { risk: "commit", reason: 'button "Save (Ctrl+S)" is Save' }, false, false, undefined);
    expect(v.run ? "" : v.refused).not.toContain("wnd[0]");
    // On a popup the user does not see: the question is no control to press.
    const q = decide(off, { do: "key", key: 0 }, { risk: "commit", reason: 'Enter on the popup "Save changes to document 4711?"', popup: "Save changes" }, false, false, undefined);
    expect(q.run ? "" : q.refused).toContain('press Enter on the popup "Save changes to document 4711?"');
    expect(q.run ? "" : q.refused).not.toMatch(/stop and ask/);
  });
  test("the step as the user finds it: a key by its button, a command, a resolved id, a label the reason does not quote", () => {
    const say = (action: Action, a: Assessment) => {
      const v = decide(off, normalizeAction(action), a, false, false, "window");
      return v.run ? "" : v.refused;
    };
    expect(say({ do: "key", key: 8 }, { risk: "commit", reason: 'key 8 is the button "Execute (F8)": "Update" is chosen' })).toContain('press "Execute (F8)" in their SAP window');
    expect(say({ do: "key", key: 11 }, { risk: "commit", reason: "key 11: Save (Ctrl+S)" })).toContain('press "Save (Ctrl+S)" in their SAP window');
    // Web GUI's Save key, and a key by the name the user knows, not SAP's number.
    expect(say({ do: "key", key: 11 }, { risk: "commit", reason: "key 11 is Save" })).toContain('press "Save" (Ctrl+S) in their SAP window');
    expect(say({ do: "key", key: 34 }, { risk: "commit", reason: 'key 34 presses the button "Save Layout"' })).toContain('press "Save Layout" (Ctrl+F10) in their SAP window');
    // A key the server does not know may be no step of the task: worded as unsure, by its name.
    const unknown = say({ do: "key", key: 74 }, { risk: "commit", reason: "key 74 is not a key the server knows" });
    expect(unknown).toContain("If it is the step the task needs, ask the user to press Ctrl+N in their SAP window");
    expect(unknown).not.toContain("left to the user");
    expect(say({ do: "okcode", value: "=SAVE" }, { risk: "commit", reason: "okcode =SAVE" })).toContain('ask the user to enter "=SAVE" in the command field in their SAP window');
    expect(say({ do: "press", id: "txtA-B" }, { risk: "commit", reason: 'button "Post"', resolved: "wnd[0]/usr/btnPOST" })).toContain('press "Post" (wnd[0]/usr/btnPOST)');
    expect(say({ do: "press", id: "post" }, { risk: "commit", reason: 'button "Post"', resolved: "app--post", named: true })).toContain('press "Post" (post)');
    expect(say({ do: "press", id: "wnd[0]/usr/shell" }, { risk: "commit", reason: "press on the HTML viewer would click whatever its page shows" })).toContain("ask the user to press wnd[0]/usr/shell in their SAP window");
    expect(say({ do: "select", id: "wnd[0]/usr/radUPD" }, { risk: "commit", reason: 'radio button "Update"' })).toContain('ask the user to select "Update" (wnd[0]/usr/radUPD)');
    // A checkbox says which way; a field says the value.
    expect(say({ do: "check", id: "wnd[0]/usr/chkP", value: true }, { risk: "commit", reason: 'checkbox "Planned"' })).toContain('ask the user to tick "Planned" (wnd[0]/usr/chkP)');
    for (const value of [false, "off", ""]) expect(say({ do: "check", id: "wnd[0]/usr/chkP", value }, { risk: "commit", reason: 'checkbox "Planned"' })).toContain('ask the user to untick "Planned" (wnd[0]/usr/chkP)');
    expect(say({ do: "set", id: "wnd[0]/usr/txtX", value: "5" }, { risk: "commit", reason: 'field "Amount"' })).toContain('ask the user to fill in "Amount" (wnd[0]/usr/txtX) with "5" in their SAP window');
  });
  test("labels as SAP shows them: behind >>, quotes inside, a popup's question that is no control", () => {
    const step = (action: Action, reason: string) => stepOf(normalizeAction(action), { risk: "commit", reason });
    expect(step({ do: "press", id: "wnd[0]/tbar[1]/btn[31]" }, 'button "Post (Ctrl+F7) (behind ">>")" is not known to be safe')).toBe('press "Post (Ctrl+F7)" (wnd[0]/tbar[1]/btn[31])');
    expect(step({ do: "press", id: "wnd[0]/tbar[1]/btn[34]" }, 'button "Save Layout (Ctrl+F10) (behind "More")"')).toBe('press "Save Layout (Ctrl+F10)" (wnd[0]/tbar[1]/btn[34])');
    expect(step({ do: "press", id: "html[5]" }, 'link "Put Incomplete Purchase Orders "On Hold"" is not known to be safe')).toBe('press "Put Incomplete Purchase Orders "On Hold"" (html[5])');
    expect(step({ do: "press", id: "b" }, 'press on button "Save Layout" "Save Layout"')).toBe('press "Save Layout" (b)');
    expect(step({ do: "press", id: "c" }, '"" in row 0')).toBe("press c");
    expect(step({ do: "key", key: 0 }, 'Enter on the popup "Save changes to document 4711?"')).toBe('press Enter on the popup "Save changes to document 4711?"');
    expect(step({ do: "key", key: 11 }, 'key 11 on the popup "Save Changes"')).toBe('press Ctrl+S on the popup "Save Changes"');
  });
  test("the hand-over changes no verdict: what runs and what is refused is the same with every text", () => {
    for (const { policy, a, surface, visible, again } of all()) for (const editing of [undefined, true, false]) expect(decide(policy, { do: "press", id: "x" }, editing === undefined ? a : { ...a, editing }, again, surface, visible).run).toBe(false);
    for (const a of [{ risk: "read", reason: "scroll" }, { risk: "navigate", reason: "tab" }] as Assessment[]) expect(decide(off, { do: "press", id: "x" }, a, false, false, "window").run).toBe(true);
  });
});

// ---- stop and ask the user: only where a named write meets a screen open for change (SAP-162) ------------------------

// SAP-162. "Stop and ask the user" and "stay on this screen" belong only where a named write (Save, Post, Create...) is
// refused on a screen that may be open for change: the user saves there, and the agent must not lose their input. In
// bench P2P-06 the same words on a refused tab-strip select (only not known to be safe) stopped agents one tab away
// from the answer. Every other refusal says what was refused and what to do instead, so the agent goes on with the
// task. Text only: every verdict stays as it was (the last tests). Synthetic assessments, no SAP data.

describe("where the refusal says to stop and ask (SAP-162)", () => {
  /** The words that stop the agent where it is. */
  const STOP = /stop and ask|stay on this|stay there|do not leave|another way/i;
  /** A way to go on: the reads that still run, or the surface's own way round. */
  const GO_ON = /only read|move or read|To read|go on/;

  /** [named write?, assessment]: a write the server knows by its name, and ones only not known to be safe. */
  const SHAPES: [boolean, Assessment][] = [
    [true, { risk: "commit", reason: 'button "Save (Ctrl+S)"' }],
    [true, { risk: "commit", reason: 'button "Yes": confirms a question', popup: "Save changes?" }],
    [false, { risk: "commit", reason: 'select on GuiTabStrip "Item Detail" is not known to be safe, so it is treated as a write' }],
    [false, { risk: "commit", reason: 'button "Catalog" is not known to be safe, so it is treated as a write', popup: "Restrict Value Range" }],
    [false, { risk: "commit", reason: 'button "Text View" is not known to be safe, so it is treated as a write', instead: "To read, switch to display mode first." }],
    [false, { risk: "commit", reason: "key Control+a is not a key the server knows" }],
  ];

  const cases = function* () {
    for (const policy of [off, confirm])
      for (const [named, a] of SHAPES)
        for (const editing of [undefined, true, false])
          for (const surface of SURFACES)
            for (const visible of VISIBLE)
              for (const again of [false, true]) yield { policy, named, a: editing === undefined ? a : { ...a, editing }, editing, surface, visible, again };
  };

  describe('"stop and ask the user" only where a named write meets a screen open for change', () => {
    test("a named write on a screen the user sees, open for change or not read: stop and ask, stay", () => {
      for (const { policy, a, named, editing, surface, visible, again } of cases()) {
        if (!named || editing === false || !visible) continue;
        const v = decide(policy, { do: "press", id: "x" }, a, again, surface, visible);
        const what = JSON.stringify({ a, surface, visible, again });
        expect([what, v.run ? "" : v.refused]).toEqual([what, expect.stringMatching(/stop and ask the user/)]);
        expect([what, v.run ? "" : v.refused]).toEqual([what, expect.stringMatching(/Stay on this/)]);
      }
    });

    test("anything else: no word that stops the agent, and a way to go on", () => {
      for (const { policy, a, named, editing, surface, visible, again } of cases()) {
        if (named && editing !== false) continue;
        const v = decide(policy, { do: "press", id: "x" }, a, again, surface, visible);
        expect(v.run).toBe(false);
        const text = v.run ? "" : v.refused;
        const what = JSON.stringify({ a, surface, visible, again });
        expect([what, STOP.exec(text)?.[0]]).toEqual([what, undefined]);
        expect([what, GO_ON.test(text)]).toEqual([what, true]);
        // The hand-over is kept: the control the user presses is named, as a question for them, not an order to stop.
        if (visible) expect([what, /ask the user to press /.test(text)]).toEqual([what, true]);
      }
    });

    test("a function only not known to be safe, on a screen the user sees: the way that moves first, then the user's step if the task needs it", () => {
      const tab: Assessment = { risk: "commit", reason: 'select on GuiTabStrip "Item Detail" is not known to be safe, so it is treated as a write' };
      const text = (v: ReturnType<typeof decide>) => (v.run ? "" : v.refused);
      const first = text(decide(off, { do: "press", id: "x" }, tab, false, false, "window"));
      expect(first).toContain(UNSURE);
      expect(first).toContain('If it is the step the task needs, ask the user to press "Item Detail" (x) in their SAP window; say what you prepared.');
      expect(first.indexOf(UNSURE)).toBeLessThan(first.indexOf("ask the user"));
      // The lock is still said: the screen may be open for change.
      expect(first).toContain("The document stays locked until they save or leave");
      const again = text(decide(off, { do: "press", id: "x" }, tab, true, false, "window"));
      expect(again).toContain(UNSURE);
      expect(again).toContain("Do not retry it");
    });

    test("a function only not known to be safe on a popup: the way on is the popup's Cancel, on every screen and repeat", () => {
      // UNSURE's controls (a tab, Back) are not there while a popup is open (bench REP-03, REP-07).
      const catalog: Assessment = { risk: "commit", reason: 'button "Catalog" is not known to be safe, so it is treated as a write', popup: "Restrict Value Range" };
      for (const editing of [undefined, true, false])
        for (const visible of VISIBLE)
          for (const again of [false, true]) {
            const a = editing === undefined ? catalog : { ...catalog, editing };
            const v = decide(off, { do: "press", id: "x" }, a, again, false, visible);
            expect(v.run).toBe(false);
            const what = JSON.stringify({ editing, visible, again });
            expect([what, /(go on without it|To leave it), close the popup "Restrict Value Range"/.test(v.run ? "" : v.refused)]).toEqual([what, true]);
          }
    });

    test("a named write on a screen with nothing open for change: the user's step, and the reads go on", () => {
      const save: Assessment = { risk: "commit", reason: 'button "Save (Ctrl+S)"', editing: false };
      for (const visible of ["window", "tab"] as const) {
        const v = decide(off, { do: "press", id: "x" }, save, false, false, visible);
        expect(v.run ? "" : v.refused).toContain(`This step is left to the user: ask the user to press "Save (Ctrl+S)" (x) in their SAP ${visible}`);
        expect(v.run ? "" : v.refused).toContain("actions that only read (Display, Back, another tab or list) still run");
      }
    });

    test("the instructions with writing off: stay only where the refusal says to stop; else do what it says instead and go on", () => {
      const rule = writeRule(off);
      expect(rule).not.toContain("Do not look for another way");
      expect(rule).toContain("where it says stop, ask the user to press the control it names and stay;");
      expect(rule).toContain("leave without saving (okcode /n) to release the lock");
      expect(rule).toContain("else do what it says and go on.");
    });
  });

  describe("the verdicts stay: every write is refused, the read beside it runs", () => {
    test("with writes off each shape is refused on every surface, screen and repeat; a tab or a scroll beside it runs", () => {
      for (const { policy, a, surface, visible, again } of cases()) {
        expect(decide(policy, { do: "press", id: "x" }, a, again, surface, visible).run).toBe(false);
        expect(decide(policy, { do: "select", id: "tab" }, { risk: "navigate", reason: "tab", ...(a.editing === undefined ? {} : { editing: a.editing }) }, again, surface, visible).run).toBe(true);
        expect(decide(policy, { do: "scroll", id: "grid" }, { risk: "read", reason: "scroll" }, again, surface, visible).run).toBe(true);
      }
    });
    test("with writes on each shape runs, as before", () => {
      for (const { a, surface, visible, again } of cases()) expect(decide(on, { do: "press", id: "x" }, a, again, surface, visible).run).toBe(true);
    });
  });
});

// ---- firm for writes, not a dead end (Haiku pilot) -------------------------------------------------------------------

// The Haiku pilot of 2026-11-23: a refusal text that told the agent to give up where the server could not tell what a
// key does.

describe("refusal text: firm for writes, not a dead end for what the server could not tell", () => {
  const refusedText = refusedOff;
  test("a real write still says not to look for another way", () => {
    const save: Assessment = { risk: "commit", reason: "key 11: Save" };
    expect(unknownEffect(save)).toBe(false);
    expect(refusedText(save, { do: "key", key: 11 })).toContain("Do not look for another way");
  });
  test("a key no button carries: what would make it run, no give-up", () => {
    const a: Assessment = { risk: "commit", reason: "key 26 has no button on this screen, so what it does is unknown" };
    expect(unknownEffect(a)).toBe(true);
    const text = refusedText(a, { do: "key", key: 26 });
    expect(text).toContain("nothing was sent");
    expect(text).toContain("a key that has a button there");
    expect(text).not.toContain("another way");
  });
  test("with writes on it runs: the server's rating only refuses under off", () => {
    const a: Assessment = { risk: "commit", reason: "key 26 has no button on this screen, so what it does is unknown" };
    expect(decide(policyFromEnv({ SAP_WRITE: "on" }), normalizeAction({ do: "key", key: 26 }), a)).toEqual({ run: true });
  });
});

// ---- a press on an HTML viewer itself (release check of 0.8.0) -------------------------------------------------------

// Release check of 0.8.0, 2026-12-17 (SAP-203), text only: a press on an HTML viewer itself is still refused, but as
// nothing sent, with the element to press.

describe("SE80: a press on the HTML viewer is refused as nothing sent, with the element to press", () => {
  const VIEWER = "wnd[0]/shellcont/shell/shellcont[0]/shell";
  const se80 = [
    "TRANSACTION SE80  PROGRAM SAPLWB_INITIAL_TOOL  SCREEN 100  SYSTEM ABA (800)  USER U",
    'WINDOW wnd[0]  "Object Navigator"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    `${VIEWER}  html-viewer`,
    "  Development Object",
    "  Program",
    'html[1]  dropdown  Object Category = "O" Class / Interface  options: P:Program, O:Class / Interface',
    'html[2]  field  Object Name = "CL_TREE_MODEL"  (edit)',
    "html[3]  button  Input Help",
    "html[4]  button  Display",
  ];
  const act: Action = { do: "press", id: VIEWER, button: "Input Help" };
  test("still refused with writes off; the refusal names html[3] and hands nothing to the user", () => {
    const a = normalizeAction(act);
    const r = webAssess(a, se80.join("\n"), [], { language: "EN" });
    const d = decide(off, a, r);
    expect(d.run).toBe(false);
    if (d.run) return;
    expect(d.refused).toContain("Nothing was sent");
    expect(d.refused).toContain('{"do":"press","id":"html[3]"}');
    expect(d.refused).not.toContain("may write");
    expect(d.refused).not.toContain("ask the user");
  });
  test("unchanged with writes on: the surface's own check refuses it at the reader", () => {
    const a = normalizeAction(act);
    expect(decide(on, a, webAssess(a, se80.join("\n"), [], { language: "EN" })).run).toBe(true);
  });
});
