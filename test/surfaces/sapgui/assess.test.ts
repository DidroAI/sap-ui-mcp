import { describe, expect, test } from "bun:test";
import type { Action, Risk } from "../../../src/core/types.js";
import { assess, commitCode, commitWord } from "../../../src/surfaces/sapgui/assess.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { isLogonScreen } from "../../../src/guard/words.js";
import type { Control, Screen } from "../../../src/surfaces/sapgui/facts.js";
import { vkeyNumber } from "../../../src/core/sapgui-keys.js";
import { resolve } from "../../../src/surfaces/sapgui/resolve.js";
import { type Name, screen } from "./fixtures.js";

const TEXTS = "wnd[0]/usr/tabsTAXI_TABSTRIP_HEAD/tabpT\\08/cntlSPLITTER_CONTAINER/shellcont/shell";
const MENU_SAVE: Control = { id: "wnd[0]/mbar/menu[0]/menu[1]", type: "GuiMenu", name: "menu[1]", text: "Save", tip: "" };
const MENU_EXIT: Control = { id: "wnd[0]/mbar/menu[0]/menu[2]", type: "GuiMenu", name: "menu[2]", text: "Exit", tip: "" };

function risk(name: Name, action: Action, target?: Control): Risk {
  const s = screen(name);
  return assess(s, action, target ?? (action.id ? resolve(s, action.id) : undefined)).risk;
}

// One row per case: screen, action, expected risk.
const CASES: [string, Name, Action, Risk][] = [
  // Save, however it is asked for.
  ["key 11", "va01", { do: "key", key: 11 }, "commit"],
  ["okcode /11", "va01", { do: "okcode", value: "/11" }, "commit"],
  ["okcode SAVE", "va03", { do: "okcode", value: "SAVE" }, "commit"],
  ["okcode =SICH", "va03", { do: "okcode", value: "=SICH" }, "commit"],
  ["the Save button, full id", "va01", { do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, "commit"],
  ["the Save button, short id", "va01", { do: "press", id: "tbar[0]/btn[11]" }, "commit"],
  // Buttons by what they say.
  ["button with a delete tooltip", "ask", { do: "press", id: "wnd[0]/tbar[1]/btn[14]" }, "commit"],
  ["its function key", "ask", { do: "okcode", value: "/14" }, "commit"],
  ["button 'Reject document'", "ask", { do: "press", id: "wnd[0]/tbar[1]/btn[20]" }, "commit"],
  ["button 'Activate'", "se80", { do: "press", id: "wnd[0]/tbar[1]/btn[27]" }, "commit"],
  ["key of 'Activate'", "se80", { do: "key", key: 27 }, "commit"],
  ["button 'Create with Reference'", "va01", { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }, "commit"],
  ["its function key F8", "va01", { do: "key", key: 8 }, "commit"],
  ["a button nobody knows ('Sales')", "va01", { do: "press", id: "wnd[0]/tbar[1]/btn[5]" }, "commit"],
  ["a function key with no button", "va01", { do: "key", key: 9 }, "commit"],
  ["okcode of a function key with no button", "va01", { do: "okcode", value: "/9" }, "commit"],
  ["an action nobody knows", "va01", { do: "fly", id: "ctxtVBAK-AUART" }, "commit"],
  ["Back", "va01", { do: "press", id: "wnd[0]/tbar[0]/btn[3]" }, "navigate"],
  ["Back by its key", "va01", { do: "key", key: 3 }, "navigate"],
  ["Back by its key's name", "va01", { do: "key", key: "F3" }, "navigate"],
  ["Exit by its key's name", "va01", { do: "key", key: "Shift+F3" }, "navigate"],
  ["Save by its key's name", "va01", { do: "key", key: "Control+s" }, "commit"],
  ["Enter button", "va01", { do: "press", id: "wnd[0]/tbar[0]/btn[0]" }, "navigate"],
  ["click is press", "va01", { do: "click", id: "wnd[0]/tbar[0]/btn[11]" }, "commit"],
  ["Cancel (F12) leaves, it does not cancel a document", "va01", { do: "press", id: "wnd[0]/tbar[0]/btn[12]" }, "navigate"],
  ["a button that opens details", "va03", { do: "press", id: "btnBT_HEAD" }, "navigate"],
  // The popup that asks whether to save.
  ["Yes on 'Do you want to save'", "ask", { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, "commit"],
  ["Enter on it", "ask", { do: "key", key: 0 }, "commit"],
  ["No on it", "ask", { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }, "navigate"],
  ["Cancel on it", "ask", { do: "press", id: "btnSPOP-OPTION_CAN" }, "navigate"],
  ["F12 on it", "ask", { do: "key", key: 12 }, "navigate"],
  // A value-help popup is not a question.
  ["Copy in the value help", "f4", { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, "navigate"],
  ["Enter in the value help", "f4", { do: "key", key: 0 }, "navigate"],
  ["pick an entry", "f4", { do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" }, "navigate"],
  // Menu entries are read from SAP GUI when asked.
  ["menu entry Save", "va01", { do: "select", id: MENU_SAVE.id }, "commit"],
  ["menu entry Exit", "va01", { do: "select", id: MENU_EXIT.id }, "navigate"],
  // Toolbars inside containers: the button id is the function code.
  ["toolbar button 'Delete text'", "va03-texts", { do: "toolbar", id: `${TEXTS}/shellcont[1]/shell`, button: "TB_DELETE" }, "commit"],
  ["toolbar button 'Detail'", "va03-texts", { do: "toolbar", id: `${TEXTS}/shellcont[1]/shell`, button: "TB_DETAIL" }, "navigate"],
  ["toolbar button by code only", "va05", { do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button: "&DATA_SAVE" }, "commit"],
  // Moving around and typing.
  ["set a field", "va01", { do: "set", id: "ctxtVBAK-AUART", value: "RE" }, "navigate"],
  ["Enter", "va01", { do: "key", key: 0 }, "navigate"],
  ["start a transaction", "va03", { do: "okcode", value: "/nVA05" }, "navigate"],
  ["a transaction code on SAP Easy Access", "easy", { do: "okcode", value: "va03" }, "navigate"],
  ["a harmless function code", "va03", { do: "okcode", value: "BACK" }, "navigate"],
  ["a function code nobody knows", "va03", { do: "okcode", value: "ZZDO" }, "commit"],
  ["a function code with & nobody knows", "va03", { do: "okcode", value: "&XYZ" }, "commit"],
  ["a known ALV function code", "va05", { do: "okcode", value: "&ETA" }, "navigate"],
  ["a plain word outside the menu", "va03", { do: "okcode", value: "VA05" }, "commit"],
  ["/h", "va03", { do: "okcode", value: "/h" }, "commit"],
  ["/nex", "va03", { do: "okcode", value: "/nex" }, "commit"],
  ["/nend", "easy", { do: "okcode", value: "/nend" }, "commit"],
  ["/i", "va03", { do: "okcode", value: "/i" }, "commit"],
  ["/n", "va03", { do: "okcode", value: "/n" }, "navigate"],
  ["a standard ALV toolbar function by code", "va05", { do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button: "&MB_FILTER" }, "navigate"],
  ["a toolbar function nobody knows", "va05", { do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button: "ZDO" }, "commit"],
  ["select a grid row", "va05", { do: "grid", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", row: 1, col: "VBELN", how: "select" }, "navigate"],
  ["double-click a grid row by dblclick", "va05", { do: "dblclick", id: "shell", row: 1, col: "VBELN" }, "navigate"],
  ["Cancel in the value help", "f4", { do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, "navigate"],
  ["a tab", "va03", { do: "select", id: "tabpT\\02" }, "navigate"],
  ["a checkbox", "va03", { do: "check", id: "chkVBAK-AUTLF", value: false }, "navigate"],
  ["a dropdown", "va03", { do: "combo", id: "cmbVBAK-LIFSK", key: "01" }, "navigate"],
  ["open a tree node", "va03-texts", { do: "tree", id: `${TEXTS}/shellcont[0]/shell`, node: "3", how: "double" }, "navigate"],
  ["open a grid row", "va05", { do: "grid", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", row: 0, col: "VBELN" }, "navigate"],
  // Reading.
  ["value help", "va01", { do: "f4", id: "ctxtVBAK-AUART" }, "read"],
  ["F4", "va01", { do: "key", key: 4 }, "read"],
  ["focus", "va01", { do: "focus", id: "ctxtVBAK-AUART" }, "read"],
  ["expand a tree node", "va03-texts", { do: "tree", id: `${TEXTS}/shellcont[0]/shell`, node: "4", how: "expand" }, "read"],
];

describe("sapgui assess", () => {
  for (const [what, name, action, want] of CASES)
    test(`${what} is ${want}`, () => {
      const target = action.id === MENU_SAVE.id ? MENU_SAVE : action.id === MENU_EXIT.id ? MENU_EXIT : undefined;
      expect(risk(name, action, target)).toBe(want);
    });

  test("a key SAP GUI does not have is no action at all: nothing is sent, whatever SAP_WRITE says (the driver turns Space into a tick first)", () => {
    expect(() => assess(screen("va01"), { do: "key", key: "Space" })).toThrow("Space is not a key of SAP GUI, so nothing was sent.");
  });

  test("a menu entry that could not be read is a commit", () => {
    expect(assess(screen("va01"), { do: "select", id: "wnd[0]/mbar/menu[1]/menu[7]" }).risk).toBe("commit");
  });

  test("the reason names what the user would confirm", () => {
    const s = screen("ask");
    expect(assess(s, { do: "press", id: "btnSPOP-OPTION1" }, resolve(s, "btnSPOP-OPTION1")).reason).toBe(
      '"Yes" on the popup "Exit Document Data will be lost. Do you want to save the document?"',
    );
    expect(assess(screen("va01"), { do: "key", key: 11 }).reason).toBe("key 11: Save (Ctrl+S)");
  });
  test("a control that is not on the screen is named as missing, not as a write", () => {
    expect(() => assess(screen("va01"), { do: "press", id: "wnd[0]/usr/btnNOPE" })).toThrow('No control "wnd[0]/usr/btnNOPE"');
    expect(assess(screen("va01"), { do: "okcode", value: "/11" }).reason).toBe("okcode /11: Save (Ctrl+S)");
    const s1 = screen("va01");
    expect(assess(s1, { do: "press", id: "wnd[0]/tbar[1]/btn[5]" }, resolve(s1, "wnd[0]/tbar[1]/btn[5]")).reason).toBe('button "Sales" is not known to be safe, so it is treated as a write');
    expect(assess(screen("va03"), { do: "okcode", value: "/nex" }).reason).toBe("okcode /nex closes SAP sessions; unsaved data is lost");
  });

  test("in a logon language the word table does not cover, a text proves nothing", () => {
    const menu = (text: string): Control => ({ id: "wnd[0]/mbar/menu[0]/menu[2]", type: "GuiMenu", name: "menu[2]", text, tip: "" });
    for (const language of ["JA", "PT", "", undefined]) {
      const s = { ...screen("va03"), language } as Screen;
      // "Display document header details" is safe by its text only.
      expect(assess(s, { do: "press", id: "btnBT_HEAD" }, resolve(s, "btnBT_HEAD")).risk).toBe("commit");
      expect(assess(s, { do: "select", id: "x" }, menu("Exit")).risk).toBe("commit");
      expect(assess(s, { do: "select", id: "x" }, menu("Incompletion log")).risk).toBe("commit");
      // Back, Enter, tabs, typing, value help: by id, key and type.
      expect(assess(s, { do: "press", id: "wnd[0]/tbar[0]/btn[3]" }, resolve(s, "wnd[0]/tbar[0]/btn[3]")).risk).toBe("navigate");
      expect(assess(s, { do: "key", key: 0 }).risk).toBe("navigate");
      expect(assess(s, { do: "select", id: "tabpT\\02" }, resolve(s, "tabpT\\02")).risk).toBe("navigate");
      expect(assess(s, { do: "okcode", value: "BACK" }).risk).toBe("navigate");
      // A commit word is read in every language.
      expect(assess(s, { do: "select", id: "x" }, menu("Gravar")).risk).toBe("commit");
    }
    const en = screen("va03");
    expect(assess(en, { do: "press", id: "btnBT_HEAD" }, resolve(en, "btnBT_HEAD")).risk).toBe("navigate");
    expect(assess(en, { do: "select", id: "x" }, menu("Incompletion log")).risk).toBe("navigate"); // a named display function (SAP-209)
    expect(assess(en, { do: "select", id: "x" }, menu("New Pricing")).risk).toBe("commit");
    expect(assess(en, { do: "select", id: "x" }, menu("Status")).risk).toBe("navigate"); // System > Status only shows
    expect(assess(en, { do: "select", id: "x" }, menu("Change Status")).risk).toBe("commit");
  });

  test("the popup that asks whether to save: only No and Cancel decline, and only where the words can be read", () => {
    const ja = { ...screen("ask"), language: "JA" } as Screen;
    expect(assess(ja, { do: "press", id: "btnSPOP-OPTION2" }, resolve(ja, "btnSPOP-OPTION2")).risk).toBe("commit"); // "No", unreadable
    expect(assess(ja, { do: "press", id: "btnSPOP-OPTION_CAN" }, resolve(ja, "btnSPOP-OPTION_CAN")).risk).toBe("navigate"); // tooltip "(F12)"
    expect(assess(ja, { do: "key", key: 12 }).risk).toBe("navigate");
  });

  test("Enter with the focus on a button is assessed as pressing that button", () => {
    const on = (name: Name, focus: string): Screen => ({ ...screen(name), focus });
    const reject = assess(on("ask", "wnd[0]/tbar[1]/btn[20]"), { do: "key", key: 0 });
    expect(reject.risk).toBe("commit");
    const main = { ...on("ask", "wnd[0]/tbar[1]/btn[20]"), activeWindow: "wnd[0]", windows: screen("ask").windows.slice(0, 1) };
    expect(assess(main, { do: "key", key: 0 }).reason).toBe('key 0 with the focus on the button "Reject document"');
    expect(assess(main, { do: "okcode", value: "/0" }).risk).toBe("commit");
    expect(assess(on("va01", "wnd[0]/tbar[1]/btn[5]"), { do: "key", key: 0 }).risk).toBe("commit"); // "Sales": not known to be safe
    expect(assess(on("va01", "wnd[0]/tbar[1]/btn[5]"), { do: "key", key: "Enter" }).risk).toBe("commit");
    expect(assess(on("va01", "wnd[0]/tbar[0]/btn[3]"), { do: "key", key: 0 }).risk).toBe("navigate"); // Back
    expect(assess(on("va01", "wnd[0]/usr/ctxtVBAK-AUART"), { do: "key", key: 0 }).risk).toBe("navigate"); // a field
    expect(assess(on("va01", "wnd[0]/mbar/menu[0]/menu[1]"), { do: "key", key: 0 }).risk).toBe("commit"); // a menu entry that is not read
    // Other keys do not press the focused control.
    expect(assess(on("va01", "wnd[0]/tbar[1]/btn[5]"), { do: "key", key: 3 }).risk).toBe("navigate");
  });

  test("the logon screen is told from the start menu of the same program", () => {
    expect(isLogonScreen("SAPMSYST", "0020")).toBe(true);
    expect(isLogonScreen("SAPMSYST", "0040")).toBe(false);
  });

  test("words: what a label means", () => {
    expect(commitWord("Save   (Ctrl+S)")).toBe("save");
    expect(commitWord("Sichern")).toBe("save");
    expect(commitWord("Post")).toBe("post");
    expect(commitWord("Buchen")).toBe("post");
    expect(commitWord("", "Delete   (Shift+F2)")).toBe("delete");
    expect(commitWord("Löschen")).toBe("delete");
    expect(commitWord("Release")).toBe("release");
    expect(commitWord("Approve")).toBe("approve or reject");
    expect(commitWord("Reverse")).toBe("reverse");
    expect(commitWord("Cancel document")).toBe("cancel a document");
    expect(commitWord("Cancel")).toBeUndefined();
    expect(commitWord("Cancel   (F12)")).toBeUndefined();
    expect(commitWord("Do not save")).toBeUndefined();
    expect(commitWord("Nicht sichern")).toBeUndefined();
    expect(commitWord("Post without reference")).toBe("post");
    expect(commitWord("Postal code")).toBeUndefined();
    expect(commitWord("Posting date")).toBeUndefined();
    expect(commitWord("Display <-> Change")).toBeUndefined();
    expect(commitWord("Execute   (F8)")).toBeUndefined();
  });

  test("function codes", () => {
    for (const code of ["SAVE", "=SICH", "BU", "&DATA_SAVE", "TB_DELETE", "%_GC_DELE", "FREI"]) expect(commitCode(code)).toBe(true);
    for (const code of ["BACK", "ENTR", "&ETA", "VA03", "TB_DETAIL", ""]) expect(commitCode(code)).toBe(false);
  });

  test("key names give SAP's virtual key numbers", () => {
    const cases: [unknown, number | undefined][] = [[0, 0], ["Enter", 0], ["F8", 8], ["Shift+F3", 15], ["Control+F3", 27], ["Control+Shift+F9", 45], ["Control+s", 11], ["Escape", 12], ["Back", 3], ["PageDown", 82], ["Space", undefined], ["Tab", undefined], [100, undefined], [1.5, undefined]];
    for (const [key, n] of cases) expect([key, vkeyNumber(key)]).toEqual([key, n]);
  });
});

describe("SAP GUI: the popup rules match Web GUI's", () => {
  const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
  const on = (popup: { title: string; controls: Control[] }): Screen => ({
    transaction: "XD02",
    program: "SAPMF02D",
    screen: "7000",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "Change Customer", controls: [ctl("wnd[0]", "GuiMainWindow")] },
      { id: "wnd[1]", title: popup.title, controls: [ctl("wnd[1]", "GuiModalWindow", popup.title), ...popup.controls] },
    ],
  });
  const ERROR = on({
    title: "Error",
    controls: [ctl("wnd[1]/usr/txtMESSTXT1", "GuiTextField", "Specify an account number", { changeable: false }), ctl("wnd[1]/tbar[0]/btn[0]", "GuiButton", "", { tip: "Confirm   (Enter)" })],
  });
  const LOSS = on({
    title: "Cancel Customer",
    controls: [
      ctl("wnd[1]/usr/txtSPOP-DIAGNOSE", "GuiTextField", "Data will be lost.", { changeable: false }),
      ctl("wnd[1]/usr/txtSPOP-TEXTLINE1", "GuiTextField", "Do you want to cancel processing?", { changeable: false }),
      ctl("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", "Yes"),
      ctl("wnd[1]/usr/btnSPOP-OPTION2", "GuiButton", "No"),
    ],
  });
  const LOGOFF = on({
    title: "Log Off",
    controls: [ctl("wnd[1]/usr/txtSPOP-TEXTLINE1", "GuiTextField", "Unsaved data will be lost.", { changeable: false }), ctl("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", "Yes"), ctl("wnd[1]/usr/btnSPOP-OPTION2", "GuiButton", "No")],
  });
  const target = (s: Screen, id: string) => s.windows.flatMap((w) => w.controls).find((c) => c.id === id);
  test("Confirm (Enter) on an error message acknowledges it", () => {
    expect(assess(ERROR, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, target(ERROR, "wnd[1]/tbar[0]/btn[0]")).risk).toBe("navigate");
    expect(assess(ERROR, { do: "key", key: 0 }).risk).toBe("navigate");
  });
  test("Yes on 'Data will be lost' discards input", () => {
    expect(assess(LOSS, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, target(LOSS, "wnd[1]/usr/btnSPOP-OPTION1")).risk).toBe("navigate");
  });
  test("logging off is flagged for the guard", () => {
    expect(assess(LOSS, { do: "okcode", value: "/nex" })).toMatchObject({ risk: "commit", closes: true });
    expect(assess(LOGOFF, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, target(LOGOFF, "wnd[1]/usr/btnSPOP-OPTION1"))).toMatchObject({ risk: "commit", closes: true });
    expect(assess(LOGOFF, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }, target(LOGOFF, "wnd[1]/usr/btnSPOP-OPTION2")).risk).toBe("navigate");
  });
});

describe("SAP GUI: a word that acts outweighs a safe word (the rule of Web GUI and Fiori)", () => {
  const btn = (text: string, tip = ""): Control => ({ id: "wnd[0]/tbar[1]/btn[25]", type: "GuiButton", name: "btn[25]", text, tip });
  const entry = (text: string): Control => ({ id: "wnd[0]/mbar/menu[2]/menu[4]", type: "GuiMenu", name: "menu[4]", text, tip: "" });
  const WRITES = ["Close Order", "Close Period", "Print Overview", "Preview and Print", "Copy Details", "Execute Check", "Close Task and Show Next", "Close (Close Period)", "Display (Print)"];
  const SAFE = ["Close", "Close Dialog", "Exit   (Shift+F3)", "Print Preview", "Header output preview", "Display Details", "Details   (Ctrl+Shift+F3)", "Fenster schließen"];
  const s = screen("va03");
  for (const text of WRITES)
    test(`"${text}" is a write as a button, a tooltip and a menu entry`, () => {
      expect(assess(s, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, btn(text)).risk).toBe("commit");
      expect(assess(s, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, btn("", text)).risk).toBe("commit");
      expect(assess(s, { do: "select", id: "wnd[0]/mbar/menu[2]/menu[4]" }, entry(text)).risk).toBe("commit");
    });
  for (const text of SAFE)
    test(`"${text}" still navigates`, () => {
      expect(assess(s, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, btn(text)).risk).toBe("navigate");
      expect(assess(s, { do: "select", id: "wnd[0]/mbar/menu[2]/menu[4]" }, entry(text)).risk).toBe("navigate");
    });
  test("the reason says which word outweighed the safe one", () => {
    expect(assess(s, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, btn("Close Order")).reason).toBe(
      'button "Close Order": "close" with another word may close something in SAP (a period, an order), not the screen, so it is treated as a write',
    );
  });
  test("a safe text with a tooltip that acts is a write", () => {
    expect(assess(s, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, btn("Display", "Print document")).risk).toBe("commit");
  });
  test("a toolbar button's text: a word that acts outweighs a safe word", () => {
    const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
    const tb = (text: string): Control => ({ id: GRID, type: "GuiShell", name: "shell", text: "", tip: "", sub: "GridView", buttons: [{ id: "ZBTN", text, tip: "", type: "Button" }] });
    for (const text of WRITES) expect([text, assess(screen("va05"), { do: "toolbar", id: GRID, button: "ZBTN" }, tb(text)).risk]).toEqual([text, "commit"]);
    for (const text of ["Close Dialog", "Print Preview", "Display Details"]) expect([text, assess(screen("va05"), { do: "toolbar", id: GRID, button: "ZBTN" }, tb(text)).risk]).toEqual([text, "navigate"]);
  });
  describe("a toolbar button whose function code is a safe one", () => {
    const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
    const judge = (id: string, text: string, tip = "", language = "EN") =>
      assess({ ...screen("va05"), language }, { do: "toolbar", id: GRID, button: id }, { id: GRID, type: "GuiShell", name: "shell", text: "", tip: "", sub: "GridView", buttons: [{ id, text, tip, type: "Button" }] });
    test("its words outweigh the code where they write or act, and a plain code says nothing beside other words", () => {
      for (const id of ["PICK", "E", "ENTR", "BACK", "&DETAIL"])
        for (const text of ["Release", "Post Items", "Print", "Purge", "Reset Status"]) expect([id, text, judge(id, text).risk, judge(id, "", text).risk, judge(id, text, "", "JA").risk]).toEqual([id, text, "commit", "commit", "commit"]);
      expect(judge("PICK", "Settle").risk).toBe("commit");
      // Only what ALV itself calls these functions is excused.
      for (const [id, text] of [["&DELETE_FILTER", "Delete Items"], ["&LOAD", "Delete Layout"], ["&REFRESH", "Update Prices"], ["&SAL", "Delete Selected Items"], ["&DETAIL", "Settle"]] as const) expect([text, judge(id, text).risk]).toEqual([text, "commit"]);
    });
    test("with no words, with its own words, or a code of SAP's own beside words that do not write, it runs", () => {
      for (const id of ["PICK", "BACK", "&DETAIL", "&MB_SUM"]) expect([id, judge(id, "").risk]).toEqual([id, "navigate"]);
      for (const [id, text] of [
        ["BACK", "Back"], ["PICK", "Choose"], ["PICK", "Details"], ["ENTR", "Continue"], ["&DETAIL", "Details"], ["&INFO", "End User Documentation"], ["&DELETE_FILTER", "Delete Filter"],
        ["&DELETE_FILTER", "Filter löschen"], ["&PRINT_BACK_PREVIEW", "List Output"], ["&RNT_PREV", "Print Preview"], ["&SAL", "Anular selección"], ["&LOAD", "Cargar disposición"],
        ["&SAL", "Alle Markierungen löschen"], ["&SAL", "Annuler toutes les sélections"], ["&SAL", "Anular todas las selecciones"], ["&DELETE_FILTER", "Filterkriterien löschen"],
        ["&DELETE_FILTER", "Delete Filter Criterion"], ["&DELETE_FILTER", "Filters verwijderen"], ["&PRINT_BACK_PREVIEW", "Vista preliminar de impresión"], ["&RNT_PREV", "Vista de impresión"],
      ] as const)
        expect([id, text, judge(id, text).risk]).toEqual([id, text, "navigate"]);
      for (const [id, text] of [["BACK", "戻る"], ["&FIND", "検索"], ["&REFRESH", "Atualizar"]] as const) expect([id, text, judge(id, text, "", "JA").risk]).toEqual([id, text, "navigate"]);
    });
    test("Log Off needs its own switch whatever the code, and is never done together with a save", () => {
      for (const id of ["PICK", "ZOFF", "&DETAIL"]) expect([id, judge(id, "Log Off")]).toEqual([id, expect.objectContaining({ risk: "commit", closes: true })]);
      expect(judge("ZOFF", "", "Log Off").closes).toBe(true);
      expect(() => judge("ZOFF", "Save and Log Off")).toThrow("would save and log off at once");
      expect(() => judge("SAVE", "Log Off")).toThrow("and log off at once");
    });
  });
  test("a popup's button that does more than decline ('Close Period' on 'Do you want to save') is a write", () => {
    const ask = screen("ask");
    const b: Control = { id: "wnd[1]/usr/btnSPOP-OPTION3", type: "GuiButton", name: "btnSPOP-OPTION3", text: "Close Period", tip: "" };
    expect(assess(ask, { do: "press", id: b.id }, b).risk).toBe("commit");
  });
});

describe("SAP GUI: logging off under any popup title, and never together with a write", () => {
  const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
  const on = (title: string, lines: string[], buttons = true, main: Control[] = []): Screen => ({
    transaction: "SESSION_MANAGER",
    program: "SAPLSMTR_NAVIGATION",
    screen: "100",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "SAP Easy Access", controls: [ctl("wnd[0]", "GuiMainWindow"), ...main] },
      {
        id: "wnd[1]",
        title,
        controls: [
          ctl("wnd[1]", "GuiModalWindow", title),
          ...lines.map((l, i) => ctl(`wnd[1]/usr/txtSPOP-TEXTLINE${i + 1}`, "GuiTextField", l, { changeable: false })),
          ...(buttons ? [ctl("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", "Yes"), ctl("wnd[1]/usr/btnSPOP-OPTION2", "GuiButton", "No")] : []),
        ],
      },
    ],
  });
  const press = (s: Screen, id: string) => assess(s, { do: "press", id }, s.windows.flatMap((w) => w.controls).find((c) => c.id === id));
  test("a popup titled 'Confirm' that asks to log off: Yes and Enter log off, No and F12 do not", () => {
    const s = on("Confirm", ["Do you want to log off?"]);
    const yes = press(s, "wnd[1]/usr/btnSPOP-OPTION1");
    expect(yes).toMatchObject({ risk: "commit", closes: true });
    // SAP_WRITE=on does not let it run: logging off has its own switch.
    expect(decide(policyFromEnv({ SAP_WRITE: "on" }), { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, yes).run).toBe(false);
    expect(press(s, "wnd[1]/usr/btnSPOP-OPTION2").risk).toBe("navigate");
    expect(assess(s, { do: "key", key: 12 }).risk).toBe("navigate");
    // Answered by its keys only: Enter logs off.
    expect(assess(on("Bestätigen", ["Wollen Sie sich abmelden?"], false), { do: "key", key: 0 })).toMatchObject({ risk: "commit", closes: true });
  });
  test("saving and logging off at once is refused under every setting", () => {
    expect(() => press(on("SAP Easy Access", [], false, [ctl("wnd[0]/tbar[1]/btn[30]", "GuiButton", "Save and Log Off")]), "wnd[0]/tbar[1]/btn[30]")).toThrow("log off at once");
    const main = { ...on("x", [], false, [ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Save and Log Off   (Ctrl+S)" })]), activeWindow: "wnd[0]" };
    main.windows = main.windows.slice(0, 1);
    expect(() => assess(main, { do: "key", key: 11 })).toThrow("log off at once");
    expect(() => assess(main, { do: "select", id: "m" }, ctl("wnd[0]/mbar/menu[0]/menu[3]", "GuiMenu", "Save and Log Off"))).toThrow("log off at once");
    const before = on("Log Off", ["Save the changes before you log off?"]);
    expect(() => press(before, "wnd[1]/usr/btnSPOP-OPTION1")).toThrow("log off at once");
    expect(() => assess(before, { do: "key", key: 0 })).toThrow("log off at once");
    // No logs off without saving.
    expect(press(before, "wnd[1]/usr/btnSPOP-OPTION2")).toMatchObject({ risk: "commit", closes: true });
  });
});

describe("SAP GUI: a toolbar menu entry is judged by its own code or words", () => {
  const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
  const s = screen("va05");
  const at = resolve(s, GRID);
  const entry = (button: string, value: string) => assess(s, { do: "toolbar", id: GRID, button, value }, at).risk;
  test("an entry known as neither safe nor a write is a write, on a safe button too", () => {
    for (const value of ["&AVE", "&ERW", "Overwrite", "Set Default", "%SL", "Print"]) expect([value, entry("&MB_VARIANT", value)]).toEqual([value, "commit"]);
    for (const value of ["&OAD", "&OL0", "Choose Layout...", "Display"]) expect([value, entry("&MB_VARIANT", value)]).toEqual([value, "navigate"]);
  });
  test("an entry on a button whose type was not read: the button must be safe too", () => {
    expect(entry("ZXYZ", "Display")).toBe("commit");
  });
  test("a code-shaped value is judged as the code the host chooses, not as a word", () => {
    expect(entry("&MB_VARIANT", "DISPLAY")).toBe("commit");
  });
});

describe("SAP GUI: round-2 verification, the safe-word rule holds on every path", () => {
  const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
  const display = (...extra: Control[]): Screen => ({
    transaction: "IW33",
    program: "SAPLCOIH",
    screen: "3000",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Display Order 4000123: Central Header",
        controls: [ctl("wnd[0]", "GuiMainWindow"), ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Save   (Ctrl+S)", changeable: false }), ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }), ...extra],
      },
    ],
  });
  test("'Close Order' is a write on a screen that only displays, in the toolbar and in the body", () => {
    for (const id of ["wnd[0]/tbar[1]/btn[25]", "wnd[0]/usr/btnZCLOSE"])
      for (const text of ["Close Order", "Close Task and Show Next", "Display (Close Order)"]) {
        const b = ctl(id, "GuiButton", text);
        expect([id, text, assess(display(b), { do: "press", id }, b).risk]).toEqual([id, text, "commit"]);
      }
    // The display screen still lets its own plain buttons navigate.
    const other = ctl("wnd[0]/tbar[1]/btn[25]", "GuiButton", "Partners");
    expect(assess(display(other), { do: "press", id: other.id }, other).risk).toBe("navigate");
  });
  test("a safe function key does not excuse a label that acts; F8's Execute still navigates", () => {
    const s = screen("va03");
    const on = (id: string, text: string, tip = "") => assess(s, { do: "press", id }, ctl(id, "GuiButton", text, { tip })).risk;
    expect(on("wnd[0]/tbar[1]/btn[8]", "Print Overview")).toBe("commit");
    expect(on("wnd[0]/tbar[1]/btn[8]", "Close Period")).toBe("commit");
    expect(on("wnd[0]/tbar[1]/btn[2]", "Copy Details")).toBe("commit");
    expect(on("wnd[0]/tbar[1]/btn[8]", "Print")).toBe("commit");
    expect(on("wnd[0]/usr/btnX", "", "Close Period   (F8)")).toBe("commit");
    expect(on("wnd[0]/tbar[1]/btn[8]", "", "Execute   (F8)")).toBe("navigate");
    expect(on("wnd[0]/tbar[1]/btn[8]", "Execute")).toBe("navigate");
    expect(on("wnd[0]/tbar[1]/btn[2]", "Choose")).toBe("navigate");
  });
  test("the shared rule: previews, joined verbs, screen parts and keys", () => {
    const s = screen("va03");
    const b = (text: string) => assess(s, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }, ctl("wnd[0]/tbar[1]/btn[25]", "GuiButton", text)).risk;
    for (const text of ["Email Preview", "Execute Print Preview", "Refresh and Settle", "Details and Assign", "Close Area", "Close Header", "Close Section", "Buchungsbereich schließen", "Close (Bild Druck)"])
      expect([text, b(text)]).toEqual([text, "commit"]);
    for (const text of ["Print Preview", "Druckvorschau", "Close Folder", "Close All Folders", "Close Node", "Close Tree", "Close Navigation Area", "Close Document Overview", "Close Item Overview", "Close Log", "Exit List", "Liste verlassen", "Exit Program", "Display Job Log", "Display Print Requests", "Display Execution Log", "Jobprotokoll anzeigen", "Show Start Date", "Sort and Filter"])
      expect([text, b(text)]).toEqual([text, "navigate"]);
  });
  test("'Exit Without Saving' still declines a save question", () => {
    const ask = screen("ask");
    for (const text of ["Exit Without Saving", "Close Without Saving", "Ohne Sichern beenden"]) {
      const x = ctl("wnd[1]/usr/btnSPOP-OPTION3", "GuiButton", text);
      expect([text, assess(ask, { do: "press", id: x.id }, x).risk]).toEqual([text, "navigate"]);
    }
  });
});

describe("SAP GUI: round-2 verification, log-off popups", () => {
  const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
  const on = (title: string, line: string): Screen => ({
    transaction: "SESSION_MANAGER",
    program: "SAPLSMTR_NAVIGATION",
    screen: "100",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "SAP Easy Access", controls: [ctl("wnd[0]", "GuiMainWindow")] },
      { id: "wnd[1]", title, controls: [ctl("wnd[1]", "GuiModalWindow", title), ctl("wnd[1]/usr/txtSPOP-TEXTLINE1", "GuiTextField", line, { changeable: false }), ctl("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", "Yes"), ctl("wnd[1]/usr/btnSPOP-OPTION2", "GuiButton", "No")] },
    ],
  });
  test("an okcode with a log-off popup open is judged on the popup too", () => {
    const s = on("Confirm", "Do you want to log off?");
    expect(assess(s, { do: "okcode", value: "" })).toMatchObject({ risk: "commit", closes: true });
    expect(assess(s, { do: "okcode", value: "/0" })).toMatchObject({ risk: "commit", closes: true });
    expect(assess(s, { do: "okcode", value: "/12" }).risk).toBe("navigate");
  });
  test("any okcode is sent with Enter: with a popup open, what Enter does there counts", () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const value of ["/nVA03", "/n", "BACK", "&ETA"]) {
      const a = assess(screen("ask"), { do: "okcode", value });
      expect([value, a.risk, decide(off, { do: "okcode", value }, a).run]).toEqual([value, "commit", false]);
    }
    const logoff = on("Confirm", "Do you want to log off?");
    for (const value of ["/nVA03", "BACK"]) {
      const a = assess(logoff, { do: "okcode", value });
      expect([value, a.risk, a.closes, decide(policyFromEnv({}), { do: "okcode", value }, a).run]).toEqual([value, "commit", true, false]);
    }
  });
  test("F1 and F4 on a log-off popup are help, not an answer", () => {
    const s = on("Confirm", "Do you want to log off?");
    expect(assess(s, { do: "key", key: 1 }).risk).toBe("read");
    expect(assess(s, { do: "key", key: 4 }).risk).toBe("read");
  });
  test("a log-off question the word table does not name ('Voulez-vous vous déconnecter ?', 'exit the system') still logs off", () => {
    for (const [title, line] of [["Confirmer", "Voulez-vous vous déconnecter ?"], ["Confirm", "Do you want to exit the system?"]]) {
      const s = on(title!, line!);
      const yes = assess(s, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, resolve(s, "wnd[1]/usr/btnSPOP-OPTION1"));
      expect(yes).toMatchObject({ risk: "commit", closes: true });
      expect(decide(policyFromEnv({ SAP_WRITE: "on" }), { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, yes).run).toBe(false);
    }
  });
});

describe("SAP GUI: round-2 verification, toolbar menu entries", () => {
  const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
  const s = screen("va05");
  const at = resolve(s, GRID);
  const entry = (button: string, value: string) => assess(s, { do: "toolbar", id: GRID, button, value }, at).risk;
  test("a value is judged trimmed, as the host chooses it", () => {
    expect(entry("&MB_VARIANT", "CLOSE ")).toBe(entry("&MB_VARIANT", "CLOSE"));
    expect(entry("&MB_VARIANT", "CLOSE ")).toBe("commit");
    expect(entry("&MB_VARIANT", " &AVE")).toBe("commit");
  });
  test("the query menu exception holds only for POWL's Selection variant menu", () => {
    const TB = "wnd[0]/shellcont[1]/shell/shellcont[1]/shell[0]";
    const bar = (b: { id: string; text: string; tip: string; type?: string }): Control => ({ id: TB, type: "GuiShell", name: "shell", text: "", tip: "", sub: "Toolbar", buttons: [b] });
    const powl = bar({ id: "SELECT", text: "", tip: "Selection variant", type: "Menu" });
    const zbar = bar({ id: "SELECT", text: "", tip: "Actions", type: "Menu" });
    const pick = (t: Control, value: string) => assess(s, { do: "toolbar", id: TB, button: "SELECT", value }, t).risk;
    expect(pick(powl, "Purchase orders")).toBe("navigate");
    for (const value of ["Overwrite", "Assign", "Forward", "Substitute"]) expect([value, pick(powl, value)]).toEqual([value, "commit"]);
    for (const value of ["Purchase orders", "Overwrite"]) expect([value, pick(zbar, value)]).toEqual([value, "commit"]);
  });
  test("a button whose type SAP GUI did not give: the entry and the button must both be safe", () => {
    const t = (type?: string): Control => ({ id: GRID, type: "GuiShell", name: "shell", text: "", tip: "", sub: "GridView", buttons: [{ id: "&MB_VARIANT", text: "", tip: "Layout", ...(type === undefined ? {} : { type }) }] });
    expect(assess(s, { do: "toolbar", id: GRID, button: "&MB_VARIANT", value: "Overwrite" }, t("")).risk).toBe("commit");
    expect(assess(s, { do: "toolbar", id: GRID, button: "&MB_VARIANT", value: "Overwrite" }, t()).risk).toBe("commit");
    // A plain button: the host presses it, and the button counts.
    expect(assess(s, { do: "toolbar", id: GRID, button: "&MB_VARIANT", value: "Overwrite" }, t("Button")).risk).toBe("navigate");
  });
  test("ALV's own view entries navigate; Delete Filter by text as by code; export stays a write", () => {
    for (const [b, v] of [["&MB_SUM", "Mean Value"], ["&MB_SUM", "Maximum"], ["&MB_SUM", "&AVERAGE"], ["&MB_VIEW", "List Output"], ["&MB_VARIANT", "Change..."], ["&MB_FILTER", "Delete Filter"], ["&MB_FILTER", "&DELETE_FILTER"]])
      expect([b, v, entry(b!, v!)]).toEqual([b, v, "navigate"]);
    for (const [b, v] of [["&MB_EXPORT", "%PC"], ["&MB_EXPORT", "Spreadsheet..."], ["&MB_SUM", "Overwrite"]]) expect([b, v, entry(b!, v!)]).toEqual([b, v, "commit"]);
  });
  test("a criterion's text takes it out of the view only on ALV's filter menu: elsewhere it may delete a condition", () => {
    const grid = (id: string, text: string): Control => ({ id: GRID, type: "GuiShell", name: "shell", text: "", tip: "", sub: "GridView", buttons: [{ id, text, tip: text, type: "Menu" }] });
    const pick = (id: string, text: string, value: string) => assess(s, { do: "toolbar", id: GRID, button: id, value }, grid(id, text));
    for (const [b, t, v] of [["ZCOND", "Conditions", "Delete Condition"], ["ZCOND", "Conditions", "Remove Conditions"], ["ZACTIONS", "Actions", "Delete Criteria"], ["ZACTIONS", "Actions", "Delete Filter"], ["ZACTIONS", "Actions", "Remove Filter"], ["&MB_FILTER", "Filter", "Delete Filter Variant"]]) {
      const a = pick(b!, t!, v!);
      expect([b, v, a.risk, decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "toolbar", id: GRID, button: b!, value: v! }, a).run]).toEqual([b, v, "commit", false]);
    }
    expect(pick("&MB_FILTER", "Filter", "Delete Filter").risk).toBe("navigate");
  });
});
