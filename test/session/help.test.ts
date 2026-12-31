/**
 * SAP-24: SAP's own help on request (sap_look id "help:<id>" and "help"), read from the full views around the steps
 * that open and close it. Synthetic views in the formats of SAP GUI scripting and Web GUI; no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { closeSteps, controlOf, docButton, keptControl, fieldHelp, helpTarget, helpText, type HelpSteps, newWindow, screenHelp, type Stopped, techButton, techFields, windowsOf } from "../../src/session/help.js";

const lines = (...l: string[]) => l.join("\n");

const MAIN = lines(
  "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 101  SYSTEM ABA (800)",
  'WINDOW wnd[0]  "Create Sales Order: Initial Screen"',
  "wnd[0]  mainwindow  Create Sales Order: Initial Screen",
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[12]  button  Cancel   (F12)",
  'wnd[0]/usr/ctxtVBAK-AUART  field  Order Type = ""  (edit)',
);

// SAP GUI scripting: the Performance Assistant's text is an HTML viewer it cannot read; its buttons are a dialog's.
const SAPGUI_HELP = lines(
  'WINDOW wnd[1]  "Performance Assistant"',
  "wnd[1]  modalwindow  Performance Assistant",
  "wnd[1]/usr/cntlCONTAINER/shellcont/shell  html-viewer  (its content cannot be read through SAP GUI scripting)",
  "wnd[1]/tbar[0]/btn[0]  button  Continue   (Enter)",
  "wnd[1]/tbar[0]/btn[9]  button  Technical Information   (F9)",
);
const SAPGUI_TECH = lines(
  'WINDOW wnd[2]  "Technical Information"',
  "wnd[2]  modalwindow  Technical Information",
  'wnd[2]/usr/txtTCURSOR-PROGRAM  field  Program Name = "SAPMV45A"  (read-only)',
  'wnd[2]/usr/txtTCURSOR-DYNPRO  field  Screen Number = "0101"  (read-only)',
  'wnd[2]/usr/txtTCURSOR-TABNAME  field  Table Name = "VBAK"  (read-only)',
  'wnd[2]/usr/txtTCURSOR-FIELDNAME  field  Field Name = "AUART"  (read-only)',
  'wnd[2]/usr/txtTCURSOR-ROLLNAME  field  Data Element = "AUART"  (read-only)',
  'wnd[2]/usr/txtTCURSOR-SUPPL  field  DE Supplement = ""  (read-only)',
  'wnd[2]/usr/txtTCURSOR-PROGRAM2  field  Program Name = "SAPMV45A"  (read-only)',
  "wnd[2]/tbar[0]/btn[0]  button  Continue   (Enter)",
  "wnd[2]/tbar[0]/btn[12]  button  Cancel   (F12)",
);

// Web GUI: the help text is read from the viewer's frame; the Performance Assistant's Close is the dialog shell's.
const WEBGUI_HELP = lines(
  'WINDOW wnd[1]  "Performance Assistant"',
  "wnd[1]/usr/cntlHELP/shellcont/shell  html-viewer",
  "  Sales Document Type",
  "  A classification that distinguishes between different types of sales document.",
  "  ... 1200 more characters of text: sap_look with this viewer's id shows it",
  "wnd[1]/usr/cntlHELP/shellcont/shell/html[1]  link  Technical Information",
  "wnd[1]/usr/cntlHELP/shellcont/shell/html[2]  link  Glossary",
  "wnd[0]/dialogshell/shell/shellcont[0]/shell/btnCLOSE  button  Close",
);

describe("help: the look target", () => {
  test('"help:<id>" is a field\'s help, "help" (or "help:") the screen\'s; anything else is no help', () => {
    expect(helpTarget("help:ctxtVBAK-AUART")).toEqual({ field: "ctxtVBAK-AUART" });
    expect(helpTarget(' HELP: "wnd[0]/usr/ctxtVBAK-AUART" ')).toEqual({ field: "wnd[0]/usr/ctxtVBAK-AUART" });
    expect(helpTarget("help")).toEqual({});
    expect(helpTarget("help:")).toEqual({});
    for (const id of [undefined, "", "mbar", "helpdesk", "btnHELP", "wnd[0]/usr/ctxtHELP"]) expect([id, helpTarget(id)]).toEqual([id, undefined]);
  });
});

describe("help: reading the windows", () => {
  test("the window a step opened is the new top one; the same top is none", () => {
    const v1 = lines(MAIN, SAPGUI_HELP);
    expect(windowsOf(v1).map((w) => [w.id, w.title])).toEqual([["wnd[0]", "Create Sales Order: Initial Screen"], ["wnd[1]", "Performance Assistant"]]);
    expect(newWindow(MAIN, v1)?.title).toBe("Performance Assistant");
    expect(newWindow(v1, lines(v1, SAPGUI_TECH))?.id).toBe("wnd[2]");
    expect(newWindow(v1, v1)).toBeUndefined();
    expect(newWindow(v1, MAIN)).toBeUndefined();
  });

  test("Web GUI: the viewer's text, without its controls and without the line about the rest", () => {
    const w = newWindow(MAIN, lines(MAIN, WEBGUI_HELP));
    expect(helpText(w!)).toEqual({ lines: ["Sales Document Type", "A classification that distinguishes between different types of sales document."], unread: false });
  });

  test("SAP GUI: an HTML viewer it cannot read is said; labels of one list row are one line; a text editor and read-only fields are text", () => {
    expect(helpText(newWindow(MAIN, lines(MAIN, SAPGUI_HELP))!)).toEqual({ lines: [], unread: true });
    const classic = lines(
      MAIN,
      'WINDOW wnd[1]  "Order Type"',
      "wnd[1]/usr/lbl[1,1]  label  Sales Document Type",
      "wnd[1]/usr/lbl[1,3]  label  A classification that",
      "wnd[1]/usr/lbl[23,3]  label  distinguishes sales documents.",
      'wnd[1]/usr/lbl[1,5]  label  icon "Information"',
      'wnd[1]/usr/cntlTEXT/shellcont/shell  text-editor  "Use\\nThe type decides the screens."',
      'wnd[1]/usr/txtLINE  field   = "Example: OR"  (read-only)',
      "wnd[1]/tbar[0]/btn[0]  button  Continue   (Enter)",
    );
    expect(helpText(newWindow(MAIN, classic)!)).toEqual({ lines: ["Sales Document Type", "A classification that distinguishes sales documents.", "Use", "The type decides the screens.", "Example: OR"], unread: false });
  });

  test("Web GUI's text editors: a read-only one, and a long one whose lines are under it", () => {
    const ro = lines(MAIN, 'WINDOW wnd[1]  "Help"', 'wnd[1]/usr/cntlEDIT/shellcont/shell  text-editor  "Order type\\nUsed to "group" documents"  (read-only)');
    expect(helpText(newWindow(MAIN, ro)!).lines).toEqual(["Order type", 'Used to "group" documents']);
    const long = lines(MAIN, 'WINDOW wnd[1]  "Help"', "wnd[1]/usr/cntlEDIT/shellcont/shell  text-editor  3 lines  (read-only)", "  line 1: Order type", "  line 2: ", "  line 3: Used to group documents", "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)");
    expect(helpText(newWindow(MAIN, long)!).lines).toEqual(["Order type", "Used to group documents"]);
  });

  test("the control a help is about: its whole id from a short one, its kind and label; none when a short id names two", () => {
    expect(controlOf(MAIN, "ctxtVBAK-AUART")).toEqual({ id: "wnd[0]/usr/ctxtVBAK-AUART", kind: "field", label: "Order Type" });
    expect(controlOf(MAIN, "ctxtVBAK-NONE")).toBeUndefined();
    const two = lines(MAIN, 'WINDOW wnd[1]  "Values"', 'wnd[1]/usr/ctxtVBAK-AUART  field  Order Type = ""  (edit)');
    expect(controlOf(two, "ctxtVBAK-AUART")).toBeUndefined();
    expect(controlOf(two, "wnd[1]/usr/ctxtVBAK-AUART")?.id).toBe("wnd[1]/usr/ctxtVBAK-AUART");
  });

  test("kept answers: for one control of the main window whose help is its own; not a popup's field, a grid, or a short id that names two", () => {
    const view = lines(MAIN, "wnd[0]/usr/cntlGRID/shellcont/shell  grid  2 rows; columns: VBELN=Sales Document", 'WINDOW wnd[1]  "Values"', 'wnd[1]/usr/sub:SAPLSPO4:0300/txtSVALD-VALUE[0,21]  field  Value = ""  (edit)');
    expect(keptControl(view, "ctxtVBAK-AUART")).toBe("wnd[0]/usr/ctxtVBAK-AUART");
    expect(keptControl(view, "cntlGRID/shellcont/shell")).toBeUndefined();
    expect(keptControl(view, "txtSVALD-VALUE[0,21]")).toBeUndefined();
    expect(keptControl(lines(view, 'wnd[1]/usr/ctxtVBAK-AUART  field  Order Type = ""  (edit)'), "ctxtVBAK-AUART")).toBeUndefined();
  });

  test("a long text is cut, and says so", () => {
    const long = lines(MAIN, 'WINDOW wnd[1]  "Help"', "wnd[1]/usr/cntlH/shellcont/shell  html-viewer", ...Array.from({ length: 40 }, (_, i) => `  Paragraph ${i}: ${"word ".repeat(20)}`));
    const t = helpText(newWindow(MAIN, long)!);
    expect(t.lines.join("\n").length).toBeLessThan(1600);
    expect(t.lines.at(-1)).toBe("(cut: the help text goes on)");
  });

  test("technical information: every field with a value, once, as Label: value", () => {
    const w = newWindow(lines(MAIN, SAPGUI_HELP), lines(MAIN, SAPGUI_HELP, SAPGUI_TECH))!;
    expect(techFields(w)).toBe("Program Name: SAPMV45A; Screen Number: 0101; Table Name: VBAK; Field Name: AUART; Data Element: AUART");
  });
});

describe("help: the controls it presses", () => {
  test("Technical Information: a button, a link of the viewer, or a toolbar's button; never one greyed out", () => {
    expect(techButton(newWindow(MAIN, lines(MAIN, SAPGUI_HELP))!)).toEqual({ do: "press", id: "wnd[1]/tbar[0]/btn[9]" });
    expect(techButton(newWindow(MAIN, lines(MAIN, WEBGUI_HELP))!)).toEqual({ do: "press", id: "wnd[1]/usr/cntlHELP/shellcont/shell/html[1]" });
    const bar = lines(MAIN, 'WINDOW wnd[1]  "Performance Assistant"', "wnd[1]/usr/cntlTB/shellcont/shell  toolbar  Help on Help {HELP}, Technische Information {TECHINFO}");
    expect(techButton(newWindow(MAIN, bar)!)).toEqual({ do: "toolbar", id: "wnd[1]/usr/cntlTB/shellcont/shell", button: "TECHINFO" });
    const grey = lines(MAIN, 'WINDOW wnd[1]  "Help"', "wnd[1]/tbar[0]/btn[9]  button  Technical Information  (greyed out)");
    expect(techButton(newWindow(MAIN, grey)!)).toBeUndefined();
  });

  test("closing a window: its Cancel or Close by id first, then F12, then its Continue; never Web GUI's x (F12 is that x)", () => {
    expect(closeSteps(newWindow(lines(MAIN, SAPGUI_HELP), lines(MAIN, SAPGUI_HELP, SAPGUI_TECH))!)).toEqual([{ do: "press", id: "wnd[2]/tbar[0]/btn[12]" }, { do: "key", key: "F12" }, { do: "press", id: "wnd[2]/tbar[0]/btn[0]" }]);
    expect(closeSteps(newWindow(MAIN, lines(MAIN, SAPGUI_HELP))!)).toEqual([{ do: "key", key: "F12" }, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }]);
    expect(closeSteps(newWindow(MAIN, lines(MAIN, WEBGUI_HELP))!)).toEqual([{ do: "press", id: "wnd[0]/dialogshell/shell/shellcont[0]/shell/btnCLOSE" }, { do: "key", key: "F12" }]);
    // A Close whose tooltip says more ("Period close") or a button in the window's body (a question's answer) is never pressed.
    const more = lines(MAIN, 'WINDOW wnd[1]  "Help"', "wnd[1]/tbar[0]/btn[5]  button  Close  (Period close)", "wnd[1]/usr/btnSPOP-OPTION1  button  Close", "wnd[1]/tbar[0]/btn[7]  button  Type (A)");
    expect(closeSteps(newWindow(MAIN, more)!)).toEqual([{ do: "key", key: "F12" }]);
    const x = lines(MAIN, 'WINDOW wnd[1]  "Help"', "wnd[1]/close  button  Close  (the x in the title of this window: it has no other button)");
    expect(closeSteps(newWindow(MAIN, x)!)).toEqual([{ do: "key", key: "F12" }]);
  });

  test("the documentation button: the main window's application toolbar, named documentation", () => {
    const report = lines(MAIN.replace("SAPMV45A  SCREEN 101", "RVAUFTRA  SCREEN 1000"), "wnd[0]/tbar[1]/btn[8]  button  Execute   (F8)", "wnd[0]/tbar[1]/btn[17]  button  Program Documentation");
    expect(docButton(report)).toEqual({ do: "press", id: "wnd[0]/tbar[1]/btn[17]" });
    expect(docButton(report.replace("Program Documentation", "Programmdokumentation"))).toEqual({ do: "press", id: "wnd[0]/tbar[1]/btn[17]" });
    // Not a menu entry, not a button of the body (SE38's Documentation is a radio button and Change edits it), not greyed out.
    expect(docButton(lines(MAIN, "wnd[0]/usr/radRS38M-FUNC_DOCU  radio  [ ] Documentation", "wnd[0]/usr/btnDOCU  button  Documentation"))).toBeUndefined();
    expect(docButton(report.replace("Program Documentation", "Program Documentation  (greyed out)"))).toBeUndefined();
    expect(docButton(MAIN)).toBeUndefined();
  });
});

/**
 * A session in views: each step moves it to the view `on` answers, or fails with its error (an Error: refused, nothing
 * sent; a Stopped with `sent`, and a view or not: its act failed after it may have reached SAP). Steps that ran are
 * `sent`, every one `tried`.
 */
function scripted(start: string, on: (step: Record<string, unknown>, view: string) => string | Error | (Stopped & { then?: string }) | undefined) {
  let view = start;
  const sent: Record<string, unknown>[] = [];
  const tried: Record<string, unknown>[] = [];
  const io: HelpSteps = {
    full: async () => view,
    step: async (s) => {
      tried.push(s);
      const next = on(s, view);
      if (next instanceof Error) return { why: next.message };
      if (typeof next === "object") {
        if (next.then !== undefined) view = next.then;
        return { why: next.why, ...(next.sent ? { sent: true } : {}) };
      }
      sent.push(s);
      if (next !== undefined) view = next;
      return undefined;
    },
    wait: async () => {},
  };
  return { io, sent, tried, now: () => view, set: (v: string) => void (view = v) };
}

const V1 = lines(MAIN, SAPGUI_HELP);
const V2 = lines(MAIN, SAPGUI_HELP, SAPGUI_TECH);

/** SAP GUI's help: F1 opens it, Technical Information opens its window, Cancel closes that, Continue the help. */
const sapguiHelp = (s: Record<string, unknown>, view: string): string | Error | undefined => {
  if (s.do === "focus") return undefined;
  if (s.do === "key" && s.key === "F1") return V1;
  if (s.do === "press" && s.id === "wnd[1]/tbar[0]/btn[9]") return V2;
  if (s.do === "press" && s.id === "wnd[2]/tbar[0]/btn[12]") return V1;
  if (s.do === "key" && s.key === "F12") return new Error("The virtual key is not enabled");
  if (s.do === "press" && s.id === "wnd[1]/tbar[0]/btn[0]") return view === V1 ? MAIN : new Error("not this window");
  return new Error(`unexpected ${JSON.stringify(s)}`);
};

describe("help: a field's F1 help, start to end", () => {
  test("F1 on the field, its technical information, and every window it opened closed again", async () => {
    const s = scripted(MAIN, sapguiHelp);
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.sent).toEqual([
      { do: "focus", id: "ctxtVBAK-AUART" },
      { do: "key", key: "F1" },
      { do: "press", id: "wnd[1]/tbar[0]/btn[9]" },
      { do: "press", id: "wnd[2]/tbar[0]/btn[12]" },
      { do: "press", id: "wnd[1]/tbar[0]/btn[0]" },
    ]);
    expect(s.now()).toBe(MAIN);
    expect(r).toEqual({
      closed: true,
      keep: true,
      text: lines(
        'F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type" (SAP\'s help window, closed again):',
        "(Its text is HTML, which SAP GUI scripting cannot read.)",
        "Technical information: Program Name: SAPMV45A; Screen Number: 0101; Table Name: VBAK; Field Name: AUART; Data Element: AUART",
      ),
    });
  });

  test("Web GUI: the help text, its technical information, Close by the dialog's button", async () => {
    const W1 = lines(MAIN, WEBGUI_HELP);
    const W2 = lines(W1, 'WINDOW wnd[2]  "Technical Information"', 'wnd[2]/usr/txtTABNAME  field  Table Name = "VBAK"  (read-only)', 'wnd[2]/usr/txtROLLNAME  field  Data Element = "AUART"  (read-only)', "wnd[2]/tbar[0]/btn[12]  button  Cancel (Escape)");
    const s = scripted(MAIN, (st) => (st.do === "focus" ? undefined : st.do === "key" && st.key === "F1" ? W1 : String(st.id).endsWith("html[1]") ? W2 : st.id === "wnd[2]/tbar[0]/btn[12]" ? W1 : String(st.id).endsWith("btnCLOSE") ? MAIN : new Error("no")));
    const r = await fieldHelp(s.io, "wnd[0]/usr/ctxtVBAK-AUART");
    expect(r.closed).toBe(true);
    expect(r.text).toBe(
      lines(
        'F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type" (SAP\'s help window, closed again):',
        "Sales Document Type",
        "A classification that distinguishes between different types of sales document.",
        "Technical information: Table Name: VBAK; Data Element: AUART",
      ),
    );
    expect(s.now()).toBe(MAIN);
  });

  test("Technical Information refused: the help window is still closed, and the answer says why it has none", async () => {
    const s = scripted(MAIN, (st, v) => (st.do === "press" && st.id === "wnd[1]/tbar[0]/btn[9]" ? new Error("Refused: this action may write to SAP") : sapguiHelp(st, v)));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.sent.map((x) => x.id ?? x.key)).toEqual(["ctxtVBAK-AUART", "F1", "wnd[1]/tbar[0]/btn[0]"]);
    expect(r.closed).toBe(true);
    expect(r.keep).toBe(false);
    expect(r.text).toContain("(Technical Information was not pressed: Refused: this action may write to SAP)");
    expect(s.now()).toBe(MAIN);
  });

  test("F1 refused: nothing more is sent, and the answer says why", async () => {
    const s = scripted(MAIN, (st) => (st.do === "key" ? new Error("Refused: this action may write to SAP (key F1)") : undefined));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.sent).toEqual([{ do: "focus", id: "ctxtVBAK-AUART" }]);
    expect(r).toEqual({ closed: true, keep: false, text: 'No F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type": Refused: this action may write to SAP (key F1)' });
  });

  test("F1 whose act failed after it reached SAP: the window it opened is read and closed all the same", async () => {
    const s = scripted(MAIN, (st, v) => (st.do === "key" && st.key === "F1" ? { why: "timed out waiting for the page", sent: true, then: V1 } : sapguiHelp(st, v)));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r.closed).toBe(true);
    expect(r.text).toContain("Technical information: Program Name: SAPMV45A");
    expect(s.now()).toBe(MAIN);
  });

  test("F1 whose act failed and nothing opened yet: an answer that says a window may still open, not one that says it is closed", async () => {
    const s = scripted(MAIN, (st) => (st.do === "key" ? { why: "SAP was still working on it after 15 s", sent: true } : undefined));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r).toEqual({ closed: false, keep: false, text: 'F1 on wnd[0]/usr/ctxtVBAK-AUART "Order Type" did not finish: SAP was still working on it after 15 s. A window may still open: look at the screen before anything else.' });
  });

  test("a help window that showed no text in time, or technical information with no field: answered, never kept", async () => {
    const empty = lines(MAIN, 'WINDOW wnd[1]  "Performance Assistant"', "wnd[1]/usr/cntlHELP/shellcont/shell  html-viewer", "wnd[0]/dialogshell/shell/shellcont[0]/shell/btnCLOSE  button  Close");
    const s = scripted(MAIN, (st) => (st.do === "focus" ? undefined : st.do === "key" && st.key === "F1" ? empty : String(st.id).endsWith("btnCLOSE") ? MAIN : new Error("no")));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r).toEqual({ closed: true, keep: false, text: lines('F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type" (SAP\'s help window, closed again):', "(The help window shows no text.)", "(No Technical Information button found in the help window.)") });
    const bare = lines(MAIN, SAPGUI_HELP, 'WINDOW wnd[2]  "Technical Information"', "wnd[2]/tbar[0]/btn[12]  button  Cancel   (F12)");
    const t = scripted(MAIN, (st, v) => (st.id === "wnd[1]/tbar[0]/btn[9]" ? bare : st.id === "wnd[2]/tbar[0]/btn[12]" ? V1 : sapguiHelp(st, v)));
    const u = await fieldHelp(t.io, "ctxtVBAK-AUART");
    expect([u.closed, u.keep]).toEqual([true, false]);
    expect(u.text).toEndWith("(Its Technical Information window shows no field.)");
  });

  test("a help window without a Technical Information button the help knows: said, and not kept", async () => {
    // SAP GUI's text is HTML it cannot read: without the technical information the answer would hold nothing.
    const other = V1.replace("Technical Information   (F9)", "Technical Data   (F9)");
    const s = scripted(MAIN, (st, v) => (st.do === "key" && st.key === "F1" ? other : st.id === "wnd[1]/tbar[0]/btn[0]" ? MAIN : sapguiHelp(st, v)));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r).toEqual({
      closed: true,
      keep: false,
      text: lines('F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type" (SAP\'s help window, closed again):', "(Its text is HTML, which SAP GUI scripting cannot read.)", "(No Technical Information button found in the help window.)"),
    });
    expect(s.sent.map((x) => x.id ?? x.key)).toEqual(["ctxtVBAK-AUART", "F1", "wnd[1]/tbar[0]/btn[0]"]);
  });

  test("keys go where SAP GUI sends them: F12 only to a help window that gets keys; else its own buttons by id", async () => {
    // An amodal help window with the main window active: F12 would cancel the main screen. Never sent; Continue by id closes it.
    const s = scripted(MAIN, sapguiHelp);
    s.io.front = async () => "wnd[0]";
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.tried.filter((x) => x.do === "key").map((x) => x.key)).toEqual(["F1"]);
    expect(s.sent.map((x) => x.id ?? x.key)).toEqual(["ctxtVBAK-AUART", "F1", "wnd[1]/tbar[0]/btn[9]", "wnd[2]/tbar[0]/btn[12]", "wnd[1]/tbar[0]/btn[0]"]);
    expect([r.closed, r.keep]).toEqual([true, true]);
    // With the help window the one that gets keys, F12 is tried there first, as before.
    const t = scripted(MAIN, sapguiHelp);
    t.io.front = async () => (t.now() === V2 ? "wnd[2]" : t.now() === V1 ? "wnd[1]" : "wnd[0]");
    await fieldHelp(t.io, "ctxtVBAK-AUART");
    expect(t.tried.filter((x) => x.key === "F12")).toHaveLength(1);
    // Where keys go cannot be read: F12 is not sent, the buttons by id are.
    const u = scripted(MAIN, sapguiHelp);
    u.io.front = async () => (u.now() === MAIN ? "wnd[0]" : Promise.reject(new Error("host gone")));
    const v = await fieldHelp(u.io, "ctxtVBAK-AUART");
    expect(u.tried.filter((x) => x.key === "F12")).toHaveLength(0);
    expect(v.closed).toBe(true);
  });

  test("F1 only where keys reach the field's window: another active window gets nothing, and the answer says so", async () => {
    const s = scripted(MAIN, sapguiHelp);
    s.io.front = async () => "wnd[1]";
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.sent).toEqual([{ do: "focus", id: "ctxtVBAK-AUART" }]);
    expect(r).toEqual({ closed: true, keep: false, text: 'No F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type": F1 not sent: keys go to wnd[1], not to wnd[0].' });
  });

  test("a main window that is not as before once the help closed: said with the screen, never kept", async () => {
    const left = MAIN.replace('"Create Sales Order: Initial Screen"', '"SAP Easy Access"');
    const s = scripted(MAIN, (st, v) => (st.id === "wnd[1]/tbar[0]/btn[0]" && v === V1 ? left : sapguiHelp(st, v)));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect([r.closed, r.keep]).toEqual([false, false]);
    expect(r.text).toEndWith('NOT AS BEFORE: the main window shows "SAP Easy Access" now, not "Create Sales Order: Initial Screen". Look at the screen before anything else.');
    expect(r.text).toContain("Technical information: Program Name: SAPMV45A");
  });

  test("no window after F1: said, with the status bar's message", async () => {
    const after = lines(MAIN, "wnd[0]/sbar  status  I: No documentation available");
    const s = scripted(MAIN, (st) => (st.do === "key" ? after : undefined));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r).toEqual({ closed: true, keep: false, text: 'F1 on wnd[0]/usr/ctxtVBAK-AUART "Order Type" showed no help window in this session. Status bar: I: No documentation available' });
  });

  test("a help window nothing closes: the answer says it is open, with its buttons, and nothing else is tried", async () => {
    const stuck = (st: Record<string, unknown>, v: string) => (st.do === "focus" ? undefined : st.do === "key" && st.key === "F1" ? V1 : st.id === "wnd[1]/tbar[0]/btn[9]" ? new Error("no") : st.id === "wnd[1]/tbar[0]/btn[0]" ? v : new Error("The virtual key is not enabled"));
    const s = scripted(MAIN, stuck);
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r.closed).toBe(false);
    expect(r.text).toContain('NOT CLOSED: wnd[1] "Performance Assistant" is still open (wnd[1]/tbar[0]/btn[0] left it open). Close it before anything else.');
    expect(s.sent.map((x) => x.id ?? x.key)).toEqual(["ctxtVBAK-AUART", "F1", "wnd[1]/tbar[0]/btn[0]"]);
  });

  test("F12 is sent only to the window it means: one that went away by itself is not cancelled again", async () => {
    // The technical information's Cancel is refused, and its window closes by itself meanwhile.
    const s = scripted(MAIN, (st, v) => {
      if (st.do === "press" && st.id === "wnd[2]/tbar[0]/btn[12]") {
        s.set(V1);
        return new Error("Refused");
      }
      return sapguiHelp(st, v);
    });
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    // F12 was tried once, on the help window (where SAP GUI does not take it), never on the window that had gone.
    expect(s.tried.filter((x) => x.key === "F12")).toHaveLength(1);
    expect(s.sent.map((x) => x.id ?? x.key)).toEqual(["ctxtVBAK-AUART", "F1", "wnd[1]/tbar[0]/btn[9]", "wnd[1]/tbar[0]/btn[0]"]);
    expect(r.closed).toBe(true);
    expect(s.now()).toBe(MAIN);
  });

  test("closing stops at a window the help did not open: one SAP shows in the help window's place gets no press", async () => {
    // F12 is refused; Continue closes the help, and SAP shows another wnd[1] at once.
    const other = lines(MAIN, 'WINDOW wnd[1]  "Information"', "wnd[1]/tbar[0]/btn[0]  button  Continue   (Enter)");
    const s = scripted(MAIN, (st, v) => (st.id === "wnd[1]/tbar[0]/btn[9]" ? new Error("no") : st.id === "wnd[1]/tbar[0]/btn[0]" && v === V1 ? other : sapguiHelp(st, v)));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r.closed).toBe(false);
    expect(r.text).toContain('NOT CLOSED: wnd[1] "Performance Assistant" is still open (wnd[1]/tbar[0]/btn[0] left wnd[1] "Information" in front).');
    expect(s.tried.filter((x) => x.id === "wnd[1]/tbar[0]/btn[0]")).toHaveLength(1);
  });

  test("F1 that leads to a screen of its own: not pressed away, said, with the screen", async () => {
    const page = lines("TRANSACTION VA01  PROGRAM ZHELP  SCREEN 200  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Order Types Explained"');
    const s = scripted(MAIN, (st) => (st.do === "key" ? page : undefined));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r).toEqual({ closed: false, keep: false, text: 'F1 on wnd[0]/usr/ctxtVBAK-AUART "Order Type" led to another screen, "Order Types Explained". Look at it before anything else.' });
    expect(s.sent.map((x) => x.do)).toEqual(["focus", "key"]);
  });

  test("Web GUI: a viewer whose text comes after its window is read once it came", async () => {
    const empty = lines(MAIN, 'WINDOW wnd[1]  "Performance Assistant"', "wnd[1]/usr/cntlHELP/shellcont/shell  html-viewer", "wnd[0]/dialogshell/shell/shellcont[0]/shell/btnCLOSE  button  Close");
    const filled = lines(MAIN, WEBGUI_HELP);
    let waits = 0;
    const s = scripted(MAIN, (st) => (st.do === "focus" ? undefined : st.do === "key" && st.key === "F1" ? empty : String(st.id).endsWith("btnCLOSE") ? MAIN : String(st.id).endsWith("html[1]") ? new Error("no") : new Error("no")));
    const full = s.io.full;
    s.io.full = async () => (waits >= 2 && (await full()) === empty ? filled : full());
    s.io.wait = async () => {
      waits++;
    };
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(waits).toBe(2);
    expect(r.text).toContain("Sales Document Type");
  });
});

describe("help: a report's documentation", () => {
  const REPORT = lines(
    "TRANSACTION ZREP  PROGRAM ZREPORT  SCREEN 1000  SYSTEM ABA (800)",
    'WINDOW wnd[0]  "Open Orders"',
    "wnd[0]/tbar[0]/btn[3]  button  Back   (F3)",
    "wnd[0]/tbar[1]/btn[8]  button  Execute   (F8)",
    "wnd[0]/tbar[1]/btn[17]  button  Program Documentation",
    'wnd[0]/usr/ctxtS_VKORG-LOW  field  Sales Organization = "1000"  (edit)',
  );

  test("no documentation button: said, and nothing sent", async () => {
    const s = scripted(MAIN, () => new Error("no step"));
    const r = await screenHelp(s.io);
    expect(s.sent).toEqual([]);
    expect(r).toEqual({ closed: true, keep: false, text: 'VA01 has no documentation button on this screen (SAP offers one on a report\'s selection screen). A field\'s F1 help: id "help:<field id>".' });
  });

  test("the documentation in a window: read, and the window closed", async () => {
    const doc = lines(REPORT, 'WINDOW wnd[1]  "Open Orders"', "wnd[1]/usr/lbl[1,1]  label  Lists the open sales orders of a sales organization.", "wnd[1]/tbar[0]/btn[12]  button  Cancel   (F12)");
    const s = scripted(REPORT, (st) => (st.id === "wnd[0]/tbar[1]/btn[17]" ? doc : st.id === "wnd[1]/tbar[0]/btn[12]" ? REPORT : new Error("no")));
    const r = await screenHelp(s.io);
    expect(r).toEqual({ closed: true, keep: true, text: lines("Documentation of ZREP (SAP's window, closed again):", "Lists the open sales orders of a sales organization.") });
    expect(s.now()).toBe(REPORT);
  });

  test("the documentation window closed, and the selection screen is not as before: said, never kept", async () => {
    const doc = lines(REPORT, 'WINDOW wnd[1]  "Open Orders"', "wnd[1]/usr/lbl[1,1]  label  Lists the open sales orders.", "wnd[1]/tbar[0]/btn[12]  button  Cancel   (F12)");
    const left = lines("TRANSACTION ZREP  PROGRAM SAPMSYST  SCREEN 40  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Open Orders"');
    const s = scripted(REPORT, (st) => (st.id === "wnd[0]/tbar[1]/btn[17]" ? doc : st.id === "wnd[1]/tbar[0]/btn[12]" ? left : new Error("no")));
    const r = await screenHelp(s.io);
    expect([r.closed, r.keep]).toEqual([false, false]);
    expect(r.text).toEndWith("NOT AS BEFORE: the main window is on another screen now (TRANSACTION ZREP  PROGRAM SAPMSYST  SCREEN 40  SYSTEM ABA (800)). Look at the screen before anything else.");
  });

  test("the documentation on a screen of its own: read, then Back, and the selection screen is there again", async () => {
    const page = lines("TRANSACTION ZREP  PROGRAM SAPLSHL2  SCREEN 100  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Display Documentation"', "wnd[0]/tbar[0]/btn[3]  button  Back   (F3)", "wnd[0]/usr/lbl[1,1]  label  Lists the open sales orders.");
    const s = scripted(REPORT, (st) => (st.id === "wnd[0]/tbar[1]/btn[17]" ? page : st.do === "key" && st.key === "F3" ? REPORT : new Error("no")));
    const r = await screenHelp(s.io);
    expect(s.sent).toEqual([{ do: "press", id: "wnd[0]/tbar[1]/btn[17]" }, { do: "key", key: "F3" }]);
    expect(r).toEqual({ closed: true, keep: true, text: lines("Documentation of ZREP (SAP's screen, left again with Back):", "Lists the open sales orders.") });
  });

  test("the documentation on a screen of its own whose viewer fills in late: read once it came", async () => {
    const head = "TRANSACTION ZREP  PROGRAM SAPLSHL2  SCREEN 100  SYSTEM ABA (800)";
    const empty = lines(head, 'WINDOW wnd[0]  "Display Documentation"', "wnd[0]/usr/cntlDOC/shellcont/shell  html-viewer");
    const filled = lines(empty, "  Lists the open sales orders.");
    let waited = 0;
    const s = scripted(REPORT, (st) => (st.id === "wnd[0]/tbar[1]/btn[17]" ? empty : st.do === "key" && st.key === "F3" ? REPORT : new Error("no")));
    s.io.wait = async () => {
      waited++;
      if (s.now() === empty) s.set(filled);
    };
    const r = await screenHelp(s.io);
    expect(waited).toBe(1);
    expect(r).toEqual({ closed: true, keep: true, text: lines("Documentation of ZREP (SAP's screen, left again with Back):", "Lists the open sales orders.") });
  });

  test("Back that does not lead back: said, not tried again", async () => {
    const page = lines("TRANSACTION ZREP  PROGRAM SAPLSHL2  SCREEN 100  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Display Documentation"', "wnd[0]/usr/lbl[1,1]  label  Lists the open sales orders.");
    const elsewhere = lines("TRANSACTION ZREP  PROGRAM SAPMSYST  SCREEN 40  SYSTEM ABA (800)", 'WINDOW wnd[0]  "SAP Easy Access"');
    const s = scripted(REPORT, (st) => (st.id === "wnd[0]/tbar[1]/btn[17]" ? page : st.do === "key" ? elsewhere : new Error("no")));
    const r = await screenHelp(s.io);
    expect(r.closed).toBe(false);
    expect(r.text).toContain('NOT BACK: Back led to "SAP Easy Access", not to "Open Orders".');
    expect(s.sent.filter((x) => x.do === "key")).toHaveLength(1);
  });
});

/**
 * SAP GUI with SAP's default F1 setting (Help > Settings > F1 Help: "in Performance Assistant"): F1 and a report's
 * documentation button open the Performance Assistant as an amodal window of SAP GUI's own, outside the scripting
 * session, which stays on wnd[0] alone (live, ECC and S/4, M5 checks 2026-12-25). The session's view shows nothing new;
 * SAP GUI's windows outside it are listed by `outside` and one is closed by `closeOutside`, as a person's x does.
 */
describe("help: SAP GUI's Performance Assistant outside the session", () => {
  const PA = { id: "185205382", title: "Performance Assistant" };
  /** A session whose F1 (or documentation button) opens `opens` outside it; `before`: windows outside it already. */
  function outside(start: string, opens: { id: string; title: string } | undefined, before: { id: string; title: string }[] = [], { closes = true, late = 0 } = {}) {
    const open = [...before];
    let lists = 0;
    let pending = 0;
    const closed: string[] = [];
    const s = scripted(start, (st) => {
      if ((st.do === "key" && st.key === "F1") || (st.do === "press" && /tbar\[1\]\/btn\[\d+\]$/.test(String(st.id)))) {
        if (opens && !open.some((w) => w.id === opens.id)) pending = late + 1;
        return undefined;
      }
      return st.do === "focus" ? undefined : new Error(`unexpected ${JSON.stringify(st)}`);
    });
    s.io.outside = async () => {
      lists++;
      // The window comes `late` lists after the step (SAP GUI draws it a moment after the roundtrip).
      if (pending && --pending === 0 && opens) open.push(opens);
      return open.map((w) => ({ ...w }));
    };
    s.io.closeOutside = async (id) => {
      closed.push(id);
      const i = open.findIndex((w) => w.id === id);
      if (closes && i >= 0) open.splice(i, 1);
      return closes && i >= 0;
    };
    return { ...s, closed, open, lists: () => lists };
  }
  const NAME = 'wnd[0]/usr/ctxtVBAK-AUART "Order Type"';
  // "in Modal Dialog Box" brings F1 into the session, but its text is HTML all the same: only the technical information.
  const WHAT = 'With Help > Settings > F1 Help "in Modal Dialog Box", SAP GUI reads only the field\'s technical information; a Web GUI session reads the help text.';
  const DOC = "A Web GUI session reads the documentation.";

  test("F1 opens it: named, closed again, and the answer says why nothing is read and what to do", async () => {
    const s = outside(MAIN, PA);
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.sent).toEqual([{ do: "focus", id: "ctxtVBAK-AUART" }, { do: "key", key: "F1" }]);
    expect(s.closed).toEqual([PA.id]);
    expect(s.open).toEqual([]);
    expect(r).toEqual({ closed: true, keep: false, text: `F1 on ${NAME} showed its help in SAP GUI's "Performance Assistant", a window outside this session that SAP GUI scripting cannot read (closed again). ${WHAT}` });
  });

  test("the window comes a moment after F1: waited for, then closed", async () => {
    const s = outside(MAIN, PA, [], { late: 2 });
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.closed).toEqual([PA.id]);
    expect(r.text).toContain('"Performance Assistant", a window outside this session');
  });

  test("one that does not close: said to be open still, never said closed", async () => {
    const s = outside(MAIN, PA, [], { closes: false });
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.open).toEqual([PA]);
    expect(r.keep).toBe(false);
    expect(r.text).toBe(`F1 on ${NAME} showed its help in SAP GUI's "Performance Assistant", a window outside this session that SAP GUI scripting cannot read (still open on the user's screen: it did not close). ${WHAT}`);
  });

  test("one open before the F1 (the person's; SAP GUI shows the help in it again): named, and left open", async () => {
    const s = outside(MAIN, undefined, [PA]);
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.closed).toEqual([]);
    expect(s.open).toEqual([PA]);
    expect(r).toEqual({ closed: true, keep: false, text: `F1 on ${NAME} showed no help window in this session. SAP GUI shows "Performance Assistant" outside it, which SAP GUI scripting cannot read: F1 help goes there while Help > Settings > F1 Help is "in Performance Assistant". ${WHAT}` });
  });

  test("only a window the help's own step opened is ever closed: another one outside, open before, is not touched", async () => {
    const other = { id: "77", title: "Display Document" };
    const s = outside(MAIN, PA, [other]);
    await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.closed).toEqual([PA.id]);
    expect(s.open).toEqual([other]);
    // Nothing new, and the one there is no Performance Assistant: the answer is the one without it.
    const t = outside(MAIN, undefined, [other]);
    const r = await fieldHelp(t.io, "ctxtVBAK-AUART");
    expect(t.closed).toEqual([]);
    expect(r.text).toBe(`F1 on ${NAME} showed no help window in this session.`);
  });

  // Its x raises the window's close event, which the ABAP program that owns it handles: of the Performance Assistant
  // that is SAP's help, of any other window the application's own code (a custom POH's, another session's), outside the
  // guard. Such a window is named and left open, whatever step opened it.
  test("a new window outside that is not the Performance Assistant: named and left open, never closed", async () => {
    const other = { id: "77", title: "Display Document" };
    const LEFT = 'SAP GUI opened "Display Document" outside this session meanwhile, which SAP GUI scripting cannot read: not the Performance Assistant, so left open.';
    const s = outside(MAIN, other);
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.closed).toEqual([]);
    expect(s.open).toEqual([other]);
    expect(r).toEqual({ closed: true, keep: false, text: `F1 on ${NAME} showed no help window in this session. ${LEFT}` });
    // With the Performance Assistant, which comes later: waited for, and it alone is closed.
    const t = outside(MAIN, PA, [], { late: 2 });
    const step = t.io.step;
    t.io.step = async (st) => {
      const stopped = await step(st);
      if (st.do === "key") t.open.push(other);
      return stopped;
    };
    const u = await fieldHelp(t.io, "ctxtVBAK-AUART");
    expect(t.closed).toEqual([PA.id]);
    expect(t.open).toEqual([other]);
    expect(u.text).toBe(`F1 on ${NAME} showed its help in SAP GUI's "Performance Assistant", a window outside this session that SAP GUI scripting cannot read (closed again). ${WHAT} ${LEFT}`);
    // With the person's Performance Assistant, open before: neither is closed.
    const v = outside(MAIN, other, [PA]);
    const w = await fieldHelp(v.io, "ctxtVBAK-AUART");
    expect(v.closed).toEqual([]);
    expect(w.text).toBe(
      `F1 on ${NAME} showed no help window in this session. SAP GUI shows "Performance Assistant" outside it, which SAP GUI scripting cannot read: F1 help goes there while Help > Settings > F1 Help is "in Performance Assistant". ${WHAT} ${LEFT}`,
    );
    // The documentation button the same: a report's own window is not the help's to close.
    const REPORT = lines("TRANSACTION ZREP  PROGRAM ZREP  SCREEN 1000  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Own Report"', "wnd[0]/tbar[1]/btn[25]  button  Program Documentation");
    const x = outside(REPORT, { id: "78", title: "" });
    const y = await screenHelp(x.io);
    expect(x.closed).toEqual([]);
    expect(y.text).toBe("The documentation button of ZREP opened nothing in this session. SAP GUI opened a window with no title outside this session meanwhile, which SAP GUI scripting cannot read: not the Performance Assistant, so left open.");
  });

  test("F1 refused or not sent: no window outside is looked for or closed", async () => {
    const s = outside(MAIN, PA);
    const step = s.io.step;
    s.io.step = async (st) => (st.do === "key" ? { why: "Refused: this action may write to SAP (key F1)" } : step(st));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(s.closed).toEqual([]);
    expect(r.text).toBe(`No F1 help of ${NAME}: Refused: this action may write to SAP (key F1)`);
    const t = outside(MAIN, PA);
    t.io.front = async () => "wnd[1]";
    await fieldHelp(t.io, "ctxtVBAK-AUART");
    expect([t.closed, t.lists()]).toEqual([[], 0]);
  });

  test("a surface without windows outside (Web GUI) answers as before", async () => {
    const s = scripted(MAIN, (st) => (st.do === "key" ? lines(MAIN, "wnd[0]/sbar  status  I: No documentation available") : undefined));
    const r = await fieldHelp(s.io, "ctxtVBAK-AUART");
    expect(r.text).toBe(`F1 on ${NAME} showed no help window in this session. Status bar: I: No documentation available`);
  });

  test("a report's documentation button that opens it: named, closed again, with what to do", async () => {
    const REPORT = lines("TRANSACTION F.13  PROGRAM SAPF124  SCREEN 1000  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Automatic Clearing"', "wnd[0]/tbar[1]/btn[8]  button  Execute   (F8)", "wnd[0]/tbar[1]/btn[25]  button  Program Documentation");
    const s = outside(REPORT, PA);
    const r = await screenHelp(s.io);
    expect(s.sent).toEqual([{ do: "press", id: "wnd[0]/tbar[1]/btn[25]" }]);
    expect(s.closed).toEqual([PA.id]);
    expect(r).toEqual({ closed: true, keep: false, text: `The documentation button of F.13 showed its text in SAP GUI's "Performance Assistant", a window outside this session that SAP GUI scripting cannot read (closed again). ${DOC}` });
    // The F1 setting gives nothing of a report's documentation that scripting can read: not offered.
    expect(r.text).not.toContain("Modal Dialog Box");
  });
});
