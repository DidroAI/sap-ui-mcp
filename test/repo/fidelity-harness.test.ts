// The fidelity audit harness (scripts/dev/fidelity): the anomaly detectors that
// were miscalibrated on the first run, the first-use popup handling, and the
// rule that decides whether --skip-existing may keep an earlier capture.
import { describe, expect, test } from "bun:test";
import { auditViewGuard, detectEmptyShell, detectRawOrphanText } from "../../scripts/dev/fidelity/analyze.js";
import { assertSafeAction, CLASSIC_CORPUS, FIORI_CORPUS, onlyFilter, S4_WEBGUI_CORPUS } from "../../scripts/dev/fidelity/corpus.js";
import {
  captureIsReusable,
  classicReadiness,
  firstUsePopupActions,
  topPopup,
  type PopupValues,
} from "../../scripts/dev/fidelity/screen-state.js";
import type { ScreenRecord } from "../../scripts/dev/fidelity/types.js";
import { AUDIT_POLICY, guardedAct } from "../../scripts/dev/fidelity/guarded.js";
import type { Assessment, Driver } from "../../src/core/types.js";

const VALUES: PopupValues = { controllingArea: "1000", companyCode: "1000" };

const INFO_WEBGUI = `TRANSACTION VA02  PROGRAM SAPMSDYP  SCREEN 10
WINDOW wnd[0]  "Change Sales Order: Initial Screen"
WINDOW wnd[1]  "Information"
txtIK1  label  icon "Information Message"
txtMESSTXT1  label  I: Consider the subsequent documents
btn[0]  button  Continue (Enter)
btn[1]  button  Help (F1)`;

const KOKRS_SAPGUI = `TRANSACTION KS03  PROGRAM SAPLSPO4  SCREEN 300
WINDOW wnd[0]  "Display Cost Center: Initial Screen"
WINDOW wnd[1]  "Set Controlling Area"
btn[0]  button  Continue   (Enter)
btn[5]  button  Save as User Parameters   (F5)
btn[12]  button  Cancel   (F12)
txtSVALD-KEYTEXT[0,0]  field   = "Controlling Area"  (read-only)
ctxtSVALD-VALUE[0,21]  field   = ""  (edit)`;

const BUKRS_WEBGUI = `WINDOW wnd[0]  "SAP"
WINDOW wnd[1]  "Enter Company Code"
ctxtBKPF-BUKRS  field  Company Code = ""  (edit)  required
btn[0]  button  Continue (Enter)
btn[12]  button  Cancel (Escape)`;

const CJ20N_SAPGUI = `WINDOW wnd[0]  "SAP"
WINDOW wnd[1]  "Project Builder: Options"
btn[0]  button  Set options   (Enter)
btn[12]  button  Do not set options   (F12)
cntlHTML_CONTAINER/shell  html-viewer
chkG_OPTIONS_SAVE  checkbox  [ ] Skip this in future`;

const SAVE_POPUP = `WINDOW wnd[0]  "Change Sales Order: Overview"
WINDOW wnd[1]  "Exit Document"
txtSPOP-TEXTLINE1  label  Data will be lost. Do you want to save first?
btn[0]  button  Continue (Enter)`;

describe("first-use popups", () => {
  test("an information popup is left with Enter", () => {
    expect(firstUsePopupActions(topPopup(INFO_WEBGUI)!, VALUES)).toEqual([{ do: "key", key: 0 }]);
  });

  test("Set Controlling Area is filled and confirmed with Enter, never saved as a user parameter", () => {
    const actions = firstUsePopupActions(topPopup(KOKRS_SAPGUI)!, VALUES)!;
    expect(actions).toEqual([
      { do: "set", id: "ctxtSVALD-VALUE[0,21]", value: "1000" },
      { do: "key", key: 0 },
    ]);
    expect(JSON.stringify(actions)).not.toContain("btn[5]");
  });

  test("Enter Company Code is filled with the configured company code", () => {
    expect(firstUsePopupActions(topPopup(BUKRS_WEBGUI)!, { ...VALUES, companyCode: "2000" })).toEqual([
      { do: "set", id: "ctxtBKPF-BUKRS", value: "2000" },
      { do: "key", key: 0 },
    ]);
  });

  test("the Project Builder options dialog is left with Escape", () => {
    expect(firstUsePopupActions(topPopup(CJ20N_SAPGUI)!, VALUES)).toEqual([{ do: "key", key: 12 }]);
  });

  test("a popup that asks about saving is not touched", () => {
    expect(firstUsePopupActions(topPopup(SAVE_POPUP)!, VALUES)).toBeUndefined();
  });

  test("DIAG popups are read too", () => {
    const view = `WINDOW 0  "SAP"
WINDOW 1 popup  "Enter Company Code"  SAPLACHD 1000  at r10 c10  area 2x26
toolbar: Continue (Enter) | Cancel (F12)
r0  Company Code  BKPF-BUKRS@18=[] (required)`;
    expect(topPopup(view)?.title).toBe("Enter Company Code");
  });

  test("every action the harness can send passes the audit guard", () => {
    for (const view of [INFO_WEBGUI, KOKRS_SAPGUI, BUKRS_WEBGUI, CJ20N_SAPGUI]) {
      for (const a of firstUsePopupActions(topPopup(view)!, VALUES) ?? []) expect(() => assertSafeAction(a)).not.toThrow();
    }
    for (const spec of [...CLASSIC_CORPUS, ...S4_WEBGUI_CORPUS]) {
      for (const step of spec.steps) expect(() => assertSafeAction(step, { cancelsAfter: spec.cancelsAfter === true })).not.toThrow();
      if (spec.expect) expect(() => new RegExp(spec.expect!, "im")).not.toThrow();
    }
    for (const spec of FIORI_CORPUS) {
      for (const step of spec.steps ?? []) expect(() => assertSafeAction(step, { cancelsAfter: !!spec.cleanup?.length })).not.toThrow();
    }
  });
});

describe("readiness", () => {
  test("a popup left on top is not the target, unless the spec captures it on purpose", () => {
    expect(classicReadiness(INFO_WEBGUI, {}).ready).toBe(false);
    expect(classicReadiness(INFO_WEBGUI, { popupExpected: true }).ready).toBe(true);
  });

  test("the expected text must be in the view", () => {
    const selection = `TRANSACTION VA05  PROGRAM SD_SALES_DOCUMENT_VIEW  SCREEN 1000\nWINDOW wnd[0]  "List of Sales Orders"`;
    const list = `TRANSACTION VA05  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500\nWINDOW wnd[0]  "List of Sales Orders (34 Entries)"`;
    const spec = CLASSIC_CORPUS.find((s) => s.id === "va05-list")!;
    expect(classicReadiness(selection, spec)).toMatchObject({ ready: false });
    expect(classicReadiness(list, spec).ready).toBe(true);
  });

  test("--skip-existing keeps only captures judged ready", () => {
    const base = { ok: true, metrics: { compactChars: 500 } } as Partial<ScreenRecord>;
    // The first run's records: no readiness, so a blank page with some chrome was kept.
    expect(captureIsReusable(base, "fiori")).toBe(false);
    expect(captureIsReusable({ ...base, readiness: { ready: true, appLines: 1 } }, "fiori")).toBe(false);
    expect(captureIsReusable({ ...base, readiness: { ready: true, appLines: 12 } }, "fiori")).toBe(true);
    expect(captureIsReusable({ ...base, readiness: { ready: false, reason: "popup" } }, "webgui")).toBe(false);
    expect(captureIsReusable({ ...base, readiness: { ready: true } }, "sapgui")).toBe(true);
    expect(captureIsReusable({ ...base, ok: false, readiness: { ready: true } }, "diag")).toBe(false);
  });
});

describe("RAW_ORPHAN_TEXT", () => {
  const chrome = [
    { tag: "div", id: "shellLayout", cls: "sapUshellFlexRow", visible: true, inViewport: true, text: "Post Incoming Payments Post Incoming Payments Payment General Information" },
    { tag: "div", id: "header-shellArea", visible: true, inViewport: true, text: "Post Incoming Payments Post Incoming Payments" },
    { tag: "ui5-button-16d3c820", id: "ui5wc_1-item-1", visible: true, inViewport: true, text: "", accessibleName: "Open Search" },
    { tag: "button", inShadowOf: "ui5-shellbar#shellBar", visible: true, inViewport: true, accessibleName: "Profile" },
    { tag: "div", id: "homePage", visible: "True", inViewport: "False", text: "Home Home My Home Receiving Purchasing" },
    { tag: "div", id: "canvas", visible: true, inViewport: true, text: "General Information Bank Data House Bank" },
  ];
  const view = `FIORI  Customer-postPayment\nPAGE Post Incoming Payments\nTitle "General Information"\nTitle "Bank Data"\nInput #houseBank "House Bank"`;

  test("launchpad shell, web-component internals, offscreen items and container text are not orphans", () => {
    expect(detectRawOrphanText({ nonUi5Elements: chrome }, view)).toBeUndefined();
  });

  test("app text missing from the view is reported, also inside an embedded frame", () => {
    const missing = ["Change Requests (0)", "Show Quick Criteria Maintenance", "Define New Query", "Process Change Request", "Display Workflow Log"].map(
      (text) => ({ tag: "span", visible: true, inViewport: true, text }),
    );
    const msg = detectRawOrphanText({ nonUi5Elements: chrome, embeddedWebgui: { elements: missing } }, view);
    expect(msg).toContain("5 visible raw texts are not in the view");
  });
});

describe("EMPTY_SHELL", () => {
  test("picture shells are decorative", () => {
    expect(detectEmptyShell("", "wnd[0]/usr/cntlLOGO_CONTAINER/shellcont/shell  shell Picture", undefined, "sapgui")).toBeUndefined();
    expect(detectEmptyShell("", "r8  control LOGO_CONTAINER (shell 114)  SAPGUI.ImageCtrl.1", undefined, "diag")).toBeUndefined();
    expect(
      detectEmptyShell("", "r0  control CONTROL (shell 123)  SAPGUI.ImageCtrl.1", { windows: [{ controls: [{ id: "123", kind: "other", type: "SAPGUI.ImageCtrl.1", container: "CONTROL" }] }] }, "diag"),
    ).toBeUndefined();
  });

  test("an unread HTML viewer or toolbar is still reported", () => {
    expect(detectEmptyShell("", "r0  control HTML_CONTAINER (shell 102)  SAP.HTMLControl.1", undefined, "diag")).toContain("HTML_CONTAINER");
    expect(detectEmptyShell("", "r2  control SM59CNTL_AREA (shell 117)  SAP.Toolbar.1", undefined, "diag")).toContain("SM59CNTL_AREA");
  });

  test("an HTML viewer in the screen area with no text under it is reported; one with text is not", () => {
    const empty = "wnd[1]/usr/cntlHTML_CONTAINER/shellcont/shell  html-viewer\nchkG_OPTIONS_SAVE  checkbox  [ ] Skip this in future";
    const filled = "wnd[1]/usr/cntlHTML_CONTAINER/shellcont/shell  html-viewer\n  Welcome to the Project Builder!";
    expect(detectEmptyShell("", empty, undefined, "sapgui")).toContain("no text");
    expect(detectEmptyShell("", filled, undefined, "sapgui")).toBeUndefined();
  });
});

describe("the runners act through the product guard", () => {
  const fake = (assessment: Assessment) => {
    const acts: unknown[] = [];
    const driver = { assess: async () => assessment, act: async (a: unknown) => (acts.push(a), "done") } as unknown as Driver;
    return { driver, acts };
  };

  test("an action the surface rates commit is refused with writes off, and nothing is sent", async () => {
    const { driver, acts } = fake({ risk: "commit", reason: '"Post" {BU} is a commit function code' });
    await expect(guardedAct(driver, { do: "okcode", value: "=BU" })).rejects.toThrow("may write to SAP");
    expect(acts).toEqual([]);
  });

  test("whatever SAP_WRITE says, the audit policy is writes off", () => {
    expect(AUDIT_POLICY.write).toBe("off");
  });

  test("a navigation runs, on the control the guard judged", async () => {
    const { driver, acts } = fake({ risk: "navigate", reason: "Back", resolved: "wnd[0]/tbar[0]/btn[3]" });
    expect(await guardedAct(driver, { do: "press", id: "btn[3]" })).toBe("done");
    expect(acts).toEqual([{ do: "press", id: "wnd[0]/tbar[0]/btn[3]" }]);
  });
});

test("the guard audit marks the rows its own label rules rated: heuristic, not the product guard", () => {
  const diag = auditViewGuard("diag", 'TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 100\nWINDOW 0  "Display Order"  area 20x100\nkeys: Back (F3) | Post (Ctrl+S)');
  expect(diag.sample.length).toBeGreaterThan(0);
  expect(diag.sample.every((e) => e.heuristic)).toBe(true);
  expect(diag.heuristic).toBe(diag.totalChecked);
});

test("--only keeps a screen whose id, tcode or domain holds one of its words, case ignored; it is not a regex", () => {
  const f = onlyFilter("va03|ME23N");
  expect(["VA03", "me23n-item", "MM03"].map((s) => f.test(s))).toEqual([true, true, false]);
  expect(onlyFilter("(a+)+$").test("aaaa")).toBe(false);
});
