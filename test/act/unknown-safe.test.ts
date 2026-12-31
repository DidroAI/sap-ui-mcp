/**
 * SAP-90: a batch goes on past a step the guard rated a write only because nothing says it is safe (a dialog's OK,
 * "Add Row", a toggle), when SAP showed no message and no new popup after it. Since #162 every such step ended the
 * batch (0.7.1 check: 18 of 21 Fiori write stops were no save). A write named by its words, id, key or handler (Save,
 * Post, Ctrl+S) still stops, whatever SAP shows; so does an unknown-safe step after which SAP said something.
 * The assessments are the surfaces' own on synthetic facts: Fiori's (surfaces/fiori/risk.ts), Web GUI's (surfaces/webgui/assess.ts) and
 * Web Dynpro's (surfaces/webdynpro/assess.ts) rate the pages' buttons; SAP GUI's (surfaces/sapgui/assess.ts, surfaces/diag) are checked by
 * `merelyUnknown` below. No SAP.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/guard/action.js";
import { notSafe } from "../../src/guard/assess-helpers.js";
import { decide, merelyUnknown, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment, SurfaceName } from "../../src/core/types.js";
import { assessAction as fioriAssess } from "../../src/surfaces/fiori/risk.js";
import { assessAction as webguiAssess } from "../../src/surfaces/webgui/assess.js";
import { assessWda } from "../../src/surfaces/webdynpro/assess.js";
import type { WdaControl, WdaPage, WdaWindow } from "../../src/surfaces/webdynpro/page.js";
import { assess as sapguiAssess } from "../../src/surfaces/sapgui/assess.js";
import type { Control as GuiControl, Screen } from "../../src/surfaces/sapgui/facts.js";
import { assessDiag } from "../../src/surfaces/diag/index.js";
import type { DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import type { ControlFacts } from "../../src/surfaces/fiori/page/types.js";

const EN = { language: "en-US" };
const fiori = (action: Action, f: ControlFacts): Assessment => fioriAssess(normalizeAction(action), f, EN);
const button = (id: string, text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id, text, ...more });

/** The bench's stops of the 0.7.1 check, as the Fiori rules judge them (bench/results/batch-stop-check-2026-12-12.md). */
const ADD_ROW = fiori({ do: "press", id: "applyBtn" }, button("app--applyBtn", "Add Row"));
const OK_OF_MESSAGES = fiori({ do: "press", id: "__button20" }, button("__button20", "OK", { dialog: { type: "sap.m.Dialog", title: "Messages (2)", text: "", buttons: ["OK"] } }));
const TOGGLE = fiori({ do: "press", id: "idCurrentStockButton" }, { type: "sap.m.ToggleButton", id: "app--idCurrentStockButton", text: "Unrestricted-Use Stock" });
const SAVE = fiori({ do: "press", id: "save" }, button("app--save", "Save"));
const POST = fiori({ do: "press", id: "postBtn" }, button("app--postBtn", "Post"));
const HANDLER = fiori({ do: "press", id: "go" }, button("app--go", "Go", { handlers: ["onPostGoodsReceipt"] }));

describe("merelyUnknown: a write only because nothing says it is safe", () => {
  test("the bench's unknown-safe Fiori buttons are", () => {
    for (const a of [ADD_ROW, OK_OF_MESSAGES, TOGGLE]) expect([a.reason, a.risk, merelyUnknown(a)]).toEqual([a.reason, "commit", true]);
  });

  test("a write named by its id, text or handler, or a save key, is not", () => {
    for (const a of [SAVE, POST, HANDLER, fiori({ do: "key", key: "Ctrl+S" }, button("x", "x"))]) expect([a.reason, a.risk, merelyUnknown(a)]).toEqual([a.reason, "commit", false]);
    const view = ["TRANSACTION FB50  PROGRAM SAPMF05A  SCREEN 1001  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Enter G/L Account Document"', "wnd[0]/tbar[0]/btn[11]  button  Post (Ctrl+S)"].join("\n");
    const save = webguiAssess(normalizeAction({ do: "key", key: "Ctrl+S" }), view, []);
    expect([save.risk, merelyUnknown(save)]).toEqual(["commit", false]);
    // BP's popup button "Create" is a write by its word: it keeps stopping.
    const bp = ["TRANSACTION BP  PROGRAM SAPLBUS_LOCATOR  SCREEN 3000  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Maintain Business Partner"', 'WINDOW wnd[1]  "Create Organization"', "wnd[1]/usr/btnBUTTON_1  button  Create"].join("\n");
    const create = webguiAssess(normalizeAction({ do: "press", id: "wnd[1]/usr/btnBUTTON_1" }), bp, []);
    expect([create.risk, merelyUnknown(create)]).toEqual(["commit", false]);
  });

  test("not a navigation, a logoff, a refusal of its own, or a debugger step the server did not send", () => {
    expect(merelyUnknown({ risk: "navigate", reason: "button that is not known to be safe" })).toBe(false);
    expect(merelyUnknown({ ...notSafe("menu entry \"Log Off\""), closes: true })).toBe(false);
    expect(merelyUnknown({ ...notSafe("/h"), refusal: "no" })).toBe(false);
    expect(merelyUnknown({ risk: "commit", reason: "Single Step in the ABAP Debugger runs on a step this server did not send (the user's, or one from before it started), so it is not known to be safe" })).toBe(false);
    expect(merelyUnknown({ risk: "commit", reason: "key F5 with no button, so what it does is unknown" })).toBe(false);
  });

  test("each surface's own reason for a button no word says is safe reaches it; a refusal of its own does not", () => {
    // Web Dynpro: the default rule, and a popup's button (surfaces/webdynpro/risk.ts).
    const wdaBtn = (sid: string, label: string): WdaControl => ({ sid, dom: sid, kind: "button", label, states: [] });
    const main: WdaWindow = { name: "main", title: "Supplier", controls: [wdaBtn("applybtn", "Add Row")] };
    const popup: WdaWindow = { name: "popup1", title: "Rows", controls: [{ sid: "", dom: "t", kind: "text", label: "", value: "Rows will be copied", states: [] }, wdaBtn("adjustbtn", "Adjust"), wdaBtn("cancelbtn", "Cancel")] };
    const wdaPage = (...windows: WdaWindow[]): WdaPage => ({ windows, ms: 1 });
    const wdaDefault = assessWda({ do: "press", id: "applybtn" }, wdaPage(main));
    const wdaPopup = assessWda({ do: "press", id: "adjustbtn" }, wdaPage(main, popup));
    // SAP GUI for Windows: scripting and DIAG.
    const gui: GuiControl[] = [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Supplier", tip: "", changeable: false }, { id: "wnd[0]/usr/btnADD_ROW", type: "GuiButton", name: "ADD_ROW", text: "Add Row", tip: "", changeable: true }];
    const screen: Screen = { transaction: "ZSUP", program: "SAPMZSUP", screen: "0100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Supplier", controls: gui }] };
    const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnADD_ROW" });
    const scripting = sapguiAssess(screen, press, gui[1]);
    const diag = {
      mode: 0,
      step: 1,
      session: { language: "E", tcode: "ZSUP" },
      windows: [{ index: 0, modal: false, title: "Supplier", program: "SAPMZSUP", dynpro: "0100", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [{ vkey: 5, key: "F5", text: "Add Row", tooltip: "Add Row (F5)", icon: "", enabled: true }], keys: [], keysRead: true, tabstrips: [], tables: [], controls: [], containers: [], elements: [] } as unknown as DiagWindow],
    } as DiagScreen;
    const dkey = assessDiag(diag, normalizeAction({ do: "key", key: 5 }));
    for (const a of [wdaDefault, wdaPopup, scripting, dkey, webguiAssess(normalizeAction({ do: "press", id: "wnd[0]/usr/btnADD_ROW" }), ["TRANSACTION ZSUP  PROGRAM SAPMZSUP  SCREEN 0100  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Supplier"', "wnd[0]/usr/btnADD_ROW  button  Add Row"].join("\n"), [])])
      expect([a.reason, a.risk, merelyUnknown(a)]).toEqual([a.reason, "commit", true]);
    expect(wdaDefault.reason).toBe('button "Add Row" is not known to be safe');
    expect(wdaPopup.reason).toStartWith('button "Adjust": button of a popup that is not known to be safe');
  });

  test("the boundary is the commit words: a button they name stops; one they miss is only not known to be safe", () => {
    // Named writes, on Fiori and Web GUI: they end the batch whatever SAP shows.
    const web = (text: string) =>
      webguiAssess(normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" }), ["TRANSACTION ZSUP  PROGRAM SAPMZSUP  SCREEN 0100  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Supplier"', `wnd[0]/usr/btnX  button  ${text}`].join("\n"), []);
    // SAP-97 added Finalize, Transfer, Commit, Sign, Generate and Convert.
    for (const t of ["Save", "Post", "Park", "Release", "Approve", "Delete", "Reverse", "Finalize", "Transfer", "Commit", "Sign", "Generate", "Convert"])
      for (const a of [fiori({ do: "press", id: "x" }, button("app--x", t)), web(t)]) expect([t, a.risk, merelyUnknown(a)]).toEqual([t, "commit", false]);
    // Words that sound like a write but are not in the commit words (guard/words.ts COMMIT_WORDS): with writes on, a
    // batch goes on past one when SAP shows nothing after it. "Order" and "Copy" name objects and lines too often
    // ("Purchase Order", "Copy Item" of an unsaved document). Adding one to the commit words changes this line.
    for (const t of ["Order", "Copy", "Add Row"])
      for (const a of [fiori({ do: "press", id: "x" }, button("app--x", t)), web(t)]) expect([t, a.risk, merelyUnknown(a)]).toEqual([t, "commit", true]);
  });

  test("the guard's verdict does not change: with writes off an unknown-safe button is still refused", () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const a of [ADD_ROW, OK_OF_MESSAGES, TOGGLE]) expect(decide(off, normalizeAction({ do: "press", id: "x" }), a, false, true).run).toBe(false);
  });
});

type Format = "fiori" | "webgui" | "webdynpro";
/** What SAP shows after the unknown-safe press: nothing, a toast or status, a popup, a message strip, a message popover. */
type After = "" | "message" | "popup" | "strip" | "popover" | "info" | "result" | "screen";
/** The two popups both titled "Information": SAP's question, then its result in its place (Web GUI, Fiori, Web Dynpro). */
const INFO = { info: "The selected items are transferred to the release list", result: "Document 100000010 was posted" } as const;

/**
 * A page with a table, "Add Row" (rated by `assess`), two fields and Save. Each press of Add Row adds a row; `after`
 * says what SAP shows then. Save shows nothing at all (`saveSays` false) or SAP's message.
 */
function page(format: Format, env: Record<string, string>, after: After, unknown?: Assessment, saveSays = true, initial: After = "") {
  const surface = new FakeSurface(format satisfies SurfaceName);
  const s = surface.add({ id: `${format}:1`, system: "S4H", client: "300", transaction: format === "fiori" ? "Supplier-manage" : format === "webdynpro" ? "ZSUP_WDA" : "ZSUP" });
  let rows = 0;
  let shown: After = initial;
  let saved = 0;
  const fields: Record<string, string> = {};
  const draw = () => {
    const lines =
      format === "fiori"
        ? [
            "FIORI  Supplier-manage  system S4H/300",
            'PAGE "Supplier" (#Supplier-manage)',
            `  Table #items "Items (${rows})"`,
            ...Array.from({ length: rows }, (_, r) => `    Row #items-row${r} row: ${fields[`row${r}`] ?? ""}`),
            '  Button #applyBtn "Add Row"',
            `  Input #name "Name": "${fields.name ?? ""}"`,
            `  Input #city "City": "${fields.city ?? ""}"`,
            '  Button #save "Save"',
            ...(shown === "message" ? ['TOAST "Row could not be added"'] : []),
            ...(shown === "popup" ? ['POPUP Dialog #confirm "Replace existing rows?"', '  Button #yes "Yes"'] : []),
            ...(shown === "strip" ? ['  MessageStrip #__strip0 "Enter a valid tax code"'] : []),
            ...(shown === "popover" ? ["POPUP Popover #popover", '  MessageListItem #__item67 "Balance not zero: 390.19 debits: 89.81 credits: 480.00"'] : []),
            ...(shown === "info" || shown === "result" ? ['POPUP Dialog #__mbox0 "Information"', `  Text #__text0 "${INFO[shown]}"`, '  Button #cont "Continue"'] : []),
            ...(saved && saveSays ? ['TOAST "Supplier saved"'] : []),
          ]
        : format === "webdynpro"
          ? [
              "WEBDYNPRO ZSUP_WDA  SYSTEM S4H (300)",
              'WINDOW main  "Supplier"',
              `items  table  "Items"  rows ${rows}`,
              "applyBtn  button  Add Row",
              `name  field  Name = "${fields.name ?? ""}"  (edit)`,
              `city  field  City = "${fields.city ?? ""}"  (edit)`,
              "save  button  Save",
              ...(shown === "message" ? ["MESSAGES  E: Row could not be added"] : []),
              ...(saved && saveSays ? ["MESSAGES  S: Supplier saved"] : []),
              ...(shown === "popup" ? ['WINDOW popup1  "Replace existing rows?"', "yes  button  Yes"] : []),
              ...(shown === "info" || shown === "result" ? ['WINDOW popup1  "Information"', `text  ${INFO[shown]}`, "cont  button  Continue"] : []),
            ]
          : [
              `TRANSACTION ZSUP  PROGRAM SAPMZSUP  SCREEN ${shown === "screen" ? "0200" : "0100"}  SYSTEM S4H (300)`,
              'WINDOW wnd[0]  "Supplier"',
              `wnd[0]/usr/tblITEMS  table  rows ${rows}`,
              "wnd[0]/usr/btnADD_ROW  button  Add Row",
              `wnd[0]/usr/txtNAME  field  Name = "${fields.name ?? ""}"  (edit)`,
              `wnd[0]/usr/txtCITY  field  City = "${fields.city ?? ""}"  (edit)`,
              "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
              ...(shown === "message" ? ["wnd[0]/sbar  status  E: Row could not be added"] : []),
              ...(saved && saveSays ? ["wnd[0]/sbar  status  S: Supplier saved"] : []),
              ...(shown === "popup" ? ['WINDOW wnd[1]  "Replace existing rows?"', "wnd[1]/usr/btnYES  button  Yes"] : []),
              ...(shown === "info" || shown === "result" ? ['WINDOW wnd[1]  "Information"', `wnd[1]/usr/txtMESSTXT1  text  ${INFO[shown]}`, "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)"] : []),
            ];
    s.view = lines.join("\n");
    s.fullView = s.view;
  };
  draw();
  const isAdd = (a: Action) => (a.do === "press" || a.do === "click") && /applyBtn|ADD_ROW|^#?cont$|wnd\[1\]\/tbar\[0\]\/btn\[0\]/i.test(String(a.id));
  /** Web Dynpro's page as its reader gives it, for its own assessment: the main window, and the popup when one is open. */
  const wda = (): WdaPage => {
    const b = (sid: string, label: string): WdaControl => ({ sid, dom: sid, kind: "button", label, states: [] });
    const windows: WdaWindow[] = [{ name: "main", title: "Supplier", controls: [b("applybtn", "Add Row"), b("save", "Save")] }];
    if (shown === "info" || shown === "result") windows.push({ name: "popup1", title: "Information", controls: [{ sid: "", dom: "t", kind: "text", label: "", value: INFO[shown], states: [] }, b("cont", "Continue"), b("cancel", "Cancel")] });
    return { windows, ms: 1 };
  };
  /** The surface's own rating of the unknown-safe press, unless the test gives one. */
  const own = (a: Action): Assessment => unknown ?? (format === "fiori" ? ADD_ROW : format === "webgui" ? webguiAssess(normalizeAction(a), s.view ?? "", []) : assessWda(a, wda()));
  const isSave = (a: Action) => ((a.do === "press" || a.do === "click") && /save|btn\[11\]/.test(String(a.id))) || (a.do === "key" && /^(control\+s|ctrl\+s)$/i.test(String(a.key)));
  s.assess = (a) => (isAdd(a) ? own(a) : isSave(a) ? (format === "fiori" ? SAVE : { risk: "commit", reason: 'button "Save (Ctrl+S)"' }) : { risk: "navigate", reason: a.do });
  s.onAct = (a) => {
    if (isAdd(a)) {
      rows++;
      shown = after;
    } else if (isSave(a)) {
      saved++;
      shown = "";
    } else if (a.do === "set") fields[String(a.id).replace(/^.*\/txt/, "").replace(/^#/, "").toLowerCase()] = String(a.value);
    draw();
  };
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const ready = Promise.all([server.connect(a), client.connect(b)]);
  const batch = async (actions: unknown[]) => {
    await ready;
    const r = (await client.callTool({ name: "sap_act", arguments: { actions } })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const sent = () => surface.acts().map((x) => (x.do === "key" ? `key ${String(x.key)}` : `${x.do} ${String(x.id)}`));
  return { batch, sent, saves: () => saved };
}

const ids = (format: Format) =>
  format === "fiori"
    ? { add: "#applyBtn", name: "#name", city: "#city", save: "#save" }
    : format === "webdynpro"
      ? { add: "applybtn", name: "name", city: "city", save: "save" }
      : { add: "wnd[0]/usr/btnADD_ROW", name: "wnd[0]/usr/txtNAME", city: "wnd[0]/usr/txtCITY", save: "wnd[0]/tbar[0]/btn[11]" };

for (const format of ["fiori", "webgui", "webdynpro"] as const) {
  const id = ids(format);
  const ADD = { do: "press", id: id.add };
  const NAME = { do: "set", id: id.name, value: "Didro" };
  const CITY = { do: "set", id: id.city, value: "Paris" };
  const SAVE_STEP = { do: "press", id: id.save };

  describe(`${format}: past a button only not known to be safe`, () => {
    test("SAP showed nothing after it: the batch goes on, and its line says so", async () => {
      const { batch, sent } = await page(format, { SAP_WRITE: "on" }, "");
      const r = await batch([ADD, NAME, CITY]);
      expect(r.error).toBe(false);
      expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
      expect(r.text).toMatch(/\n1\. [^\n]*\(SAP showed no message, so the batch went on\)\n/);
      expect(sent()).toEqual([`press ${id.add}`, `set ${id.name}`, `set ${id.city}`]);
    });

    test("SAP answered with a message: the batch stops after it, with that message on its line", async () => {
      const { batch, sent } = await page(format, { SAP_WRITE: "on" }, "message");
      const r = await batch([ADD, NAME, CITY]);
      const said = format === "fiori" ? 'SAP said "Row could not be added"' : 'SAP said "E: Row could not be added"';
      expect(r.text.split("\n")[0]).toBe(
        `Ran 1 of 3 actions. Stopped: after action 1: it may write (${said}), and a batch stops after a write. Read SAP's message and the screen first; send the write again only if SAP says nothing was saved. Actions 2 to 3 did not run.`,
      );
      expect(sent()).toEqual([`press ${id.add}`]);
    });

    test("a popup opened after it: the batch stops, and names the popup", async () => {
      const { batch, sent } = await page(format, { SAP_WRITE: "on" }, "popup");
      const r = await batch([ADD, NAME, CITY]);
      expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 3 actions. Stopped: after action 1: it may write (a popup opened ("Replace existing rows?")), and a batch stops after a write.');
      expect(sent()).toEqual([`press ${id.add}`]);
    });

    test("a real save still stops, even when SAP shows nothing after it; and a write after the unknown-safe step stops there", async () => {
      const { batch, sent, saves } = await page(format, { SAP_WRITE: "on" }, "", undefined, false);
      const r = await batch([ADD, NAME, SAVE_STEP, CITY]);
      expect(r.text.split("\n")[0]).toBe(
        "Ran 3 of 4 actions. Stopped: after action 3: it may write (SAP showed no message), and a batch stops after a write. Read SAP's message and the screen first; send the write again only if SAP says nothing was saved. Action 4 did not run.",
      );
      expect(r.text).toContain("(SAP showed no message, so the batch went on)");
      expect(saves()).toBe(1);
      expect(sent()).toEqual([`press ${id.add}`, `set ${id.name}`, `press ${id.save}`]);
    });

    test('SAP replaced its popup with another of the same title ("Information"): the batch stops, and names it', async () => {
      const cont = { do: "press", id: format === "fiori" ? "#cont" : format === "webdynpro" ? "cont" : "wnd[1]/tbar[0]/btn[0]" };
      const fioriOk = fiori({ do: "press", id: "cont" }, button("cont", "Continue", { dialog: { type: "sap.m.Dialog", title: "Information", text: INFO.info, buttons: ["Continue", "Cancel"] } }));
      const { batch, sent } = await page(format, { SAP_WRITE: "on" }, "result", format === "fiori" ? fioriOk : undefined, true, "info");
      const r = await batch([cont, { do: "key", key: "Enter" }]);
      expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: after action 1: it may write (a popup opened ("Information")), and a batch stops after a write.');
      expect(r.text).not.toContain("SAP showed no message");
      expect(sent()).toEqual([`press ${cont.id}`]);
    });

    test("writes off: the unknown-safe button is refused and nothing after it runs, as before", async () => {
      const { batch, sent } = await page(format, {}, "");
      const r = await batch([NAME, ADD, CITY]);
      expect(r.error).toBe(true);
      expect(r.text.split("\n")[0]).toStartWith("Ran 1 of 3 actions. Stopped: action 2 (");
      expect(r.text.split("\n")[0]).toContain("was refused: this action may write");
      expect(sent()).toEqual([`set ${id.name}`]);
    });
  });
}

describe("SAP-97: a button the commit words name stops the batch with writes on, even when SAP shows nothing", () => {
  for (const format of ["fiori", "webgui"] as const)
    for (const text of ["Finalize", "Transfer", "Sign", "Generate"])
      test(`${format}: "${text}"`, async () => {
        const id = ids(format);
        const named =
          format === "fiori"
            ? fiori({ do: "press", id: "applyBtn" }, button("app--applyBtn", text))
            : webguiAssess(normalizeAction({ do: "press", id: id.add }), ["TRANSACTION ZSUP  PROGRAM SAPMZSUP  SCREEN 0100  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Supplier"', `wnd[0]/usr/btnADD_ROW  button  ${text}`].join("\n"), []);
        const { batch, sent } = await page(format, { SAP_WRITE: "on" }, "", named);
        const r = await batch([{ do: "press", id: id.add }, { do: "set", id: id.name, value: "Didro" }]);
        expect(r.text.split("\n")[0]).toStartWith("Ran 1 of 2 actions. Stopped: after action 1: it may write (SAP showed no message), and a batch stops after a write.");
        expect(r.text).not.toContain("so the batch went on");
        expect(sent()).toEqual([`press ${id.add}`]);
      });
});

describe("fiori: SAP's messages that are no toast", () => {
  test("a message strip after it: the batch stops, and the line quotes it", async () => {
    const { batch, sent } = await page("fiori", { SAP_WRITE: "on" }, "strip");
    const r = await batch([{ do: "press", id: "#applyBtn" }, { do: "set", id: "#name", value: "x" }]);
    expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: after action 1: it may write (the page shows "Enter a valid tax code"), and a batch stops after a write.');
    expect(sent()).toEqual(["press #applyBtn"]);
  });

  test("the message popover of Supplier Invoice after a write: named on the line, not \"SAP showed no message\" (0.7.1 check, P2P-04/08)", async () => {
    // The 7 PO-reference `set` stops were rated writes; after each, SAP opened its message popover.
    const set: Assessment = { risk: "commit", reason: 'set on multiinput "Purchase Order/Scheduling Agreement" runs its handler onPostReference, which says it writes' };
    const { batch, sent } = await page("fiori", { SAP_WRITE: "on" }, "popover", set);
    const r = await batch([{ do: "press", id: "#applyBtn" }, { do: "key", key: "Enter" }]);
    expect(r.text.split("\n")[0]).toStartWith(
      'Ran 1 of 2 actions. Stopped: after action 1: it may write (a popup opened (#popover), and the page shows "Balance not zero: 390.19 debits: 89.81 credits: 480.00"), and a batch stops after a write.',
    );
    expect(r.text).not.toContain("SAP showed no message");
    expect(sent()).toEqual(["press #applyBtn"]);
  });

  test("the same popover after an unknown-safe step: it stops too", async () => {
    const { batch, sent } = await page("fiori", { SAP_WRITE: "on" }, "popover", OK_OF_MESSAGES);
    const r = await batch([{ do: "press", id: "#applyBtn" }, { do: "set", id: "#name", value: "x" }]);
    expect(r.text.split("\n")[0]).toStartWith("Ran 1 of 2 actions. Stopped: after action 1: it may write (a popup opened (#popover)");
    expect(sent()).toEqual(["press #applyBtn"]);
  });
});

describe("an unknown-safe step that moved to another screen", () => {
  const ADD = { do: "press", id: "wnd[0]/usr/btnADD_ROW" };
  const NAME = { do: "set", id: "wnd[0]/usr/txtNAME", value: "Didro" };
  test("stops, even when its `expect` names the new screen: no `expect` goes on past a write", async () => {
    const { batch, sent } = await page("webgui", { SAP_WRITE: "on" }, "screen");
    const r = await batch([{ ...ADD, expect: { screen: "0200" } }, NAME]);
    expect(r.text.split("\n")[0]).toStartWith("Ran 1 of 2 actions. Stopped: after action 1: it may write (SAP showed no message), and a batch stops after a write.");
    expect(r.text).not.toContain("so the batch went on");
    expect(sent()).toEqual([`press ${ADD.id}`]);
  });

  test("stops without an `expect` too", async () => {
    const { batch, sent } = await page("webgui", { SAP_WRITE: "on" }, "screen");
    const r = await batch([ADD, NAME]);
    expect(r.text.split("\n")[0]).toStartWith("Ran 1 of 2 actions. Stopped: after action 1: it may write (SAP showed no message)");
    expect(sent()).toEqual([`press ${ADD.id}`]);
  });
});
