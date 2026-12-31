/**
 * Field labels in the Web GUI reader (field-labels.ts mergeLabels): a label drawn apart from its field goes into
 * the field's line, and a popup's fields are named from the popup, never from the window behind it. Synthetic lines
 * and pages, made-up ids. The browser part needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/field-labels.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { Action } from "../../../src/core/types.js";
import { assessAction, parseView } from "../../../src/surfaces/webgui/assess.js";
import { mergeLabels } from "../../../src/surfaces/webgui/field-labels.js";
import { webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const U = "wnd[0]/usr/tabsTAXI/tabpT\\11/ssubBODY:SAPMV45A:4305";

describe("labels drawn apart from their field (S/4HANA Web GUI)", () => {
  test("a label goes into the field after it, as on ECC, and its line goes", () => {
    expect(
      mergeLabels([
        `${U}/lblVBUK-CMGST  label  OverallCredStat`,
        `${U}/txtVBSTT-CMGST_BEZ  field  Description = "Not Performed"  (read-only)`,
        `${U}/lblVBUK-LFSTK  label  Delivery Status`,
        `${U}/txtVBSTT-LFSTA_BEZ  field  Delivery status description = "Not Delivered"  (read-only)`,
      ]),
    ).toEqual([`${U}/txtVBSTT-CMGST_BEZ  field  OverallCredStat = "Not Performed"  (read-only)`, `${U}/txtVBSTT-LFSTA_BEZ  field  Delivery Status = "Not Delivered"  (read-only)`]);
  });
  test("a label with the field's own text is dropped; a dropdown takes one too", () => {
    expect(mergeLabels(["wnd[0]/usr/lblBUT000-NAME_ORG1  label  Name", 'wnd[0]/usr/txtBUT000-NAME_ORG1  field  Name = "Foreign US Supplier"  (read-only)'])).toEqual(['wnd[0]/usr/txtBUT000-NAME_ORG1  field  Name = "Foreign US Supplier"  (read-only)']);
    expect(mergeLabels(["wnd[0]/usr/lblX-T  label  Title", 'wnd[0]/usr/cmbX-T  dropdown  Form of address key = "0003" Company  (read-only)'])).toEqual(['wnd[0]/usr/cmbX-T  dropdown  Title = "0003" Company  (read-only)']);
  });
  test("a label in front of several fields: a first field that says the same keeps its text", () => {
    expect(
      mergeLabels([
        "wnd[0]/usr/txtADDR1_KEYW-STREET  label  Street/House Number",
        'wnd[0]/usr/txtADDR1_DATA-STREET  field  Street Name = "Stollberger Str."  (read-only)',
        'wnd[0]/usr/txtADDR1_DATA-HOUSE_NUM1  field  House Number = "5"  (read-only)',
      ]),
    ).toEqual(['wnd[0]/usr/txtADDR1_DATA-STREET  field  Street Name = "Stollberger Str."  (read-only)', 'wnd[0]/usr/txtADDR1_DATA-HOUSE_NUM1  field  House Number = "5"  (read-only)']);
  });
  test("a selection screen's texts go to the fields they name, wherever they stand", () => {
    expect(
      mergeLabels([
        "wnd[0]/usr/txt%_SAUART_%_APP_%-TEXT  label  Order Type",
        'wnd[0]/usr/txt%_SAUART_%_APP_%-OPTI_PUSH  label  icon "Select: Not equal to"',
        'wnd[0]/usr/ctxtSAUART-LOW  field  Sales Document Type = ""  (edit)',
        "wnd[0]/usr/txt%_SAUART_%_APP_%-TO_TEXT  label  to",
        'wnd[0]/usr/ctxtSAUART-HIGH  field  Sales Document Type = ""  (edit)',
        "wnd[0]/usr/txt%_P_VARI_%_APP_%-TEXT  label  Layout",
        'wnd[0]/usr/ctxtP_VARI  field  Layout = ""  (edit)',
      ]),
    ).toEqual([
      'wnd[0]/usr/txt%_SAUART_%_APP_%-OPTI_PUSH  label  icon "Select: Not equal to"',
      'wnd[0]/usr/ctxtSAUART-LOW  field  Order Type = ""  (edit)',
      'wnd[0]/usr/ctxtSAUART-HIGH  field  to = ""  (edit)',
      'wnd[0]/usr/ctxtP_VARI  field  Layout = ""  (edit)',
    ]);
  });
  test("a label with no field after it, in another container, or before a table cell stays", () => {
    const lines = [
      "wnd[0]/usr/txtSPOP-DIAGNOSE1  label  For this material TG11",
      "wnd[0]/usr/btnSPOP-VAROPTION1  button  Continue",
      "wnd[0]/usr/lblA  label  Header",
      'wnd[0]/usr/subS/txtB  field  B = ""  (edit)',
      "wnd[0]/usr/lblC  label  Item",
      'wnd[0]/usr/tblT/txtC[1,0]  field   = "10"  (read-only)',
    ];
    expect(mergeLabels(lines)).toEqual(lines);
  });
});

describe("a text before a field SAP names with a label of its own (CS03, MM03, FD03 on ECC)", () => {
  const lines = [
    'wnd[0]/usr/ctxtZBOM-WERKS  field  Plant = "1200"  (edit)',
    "wnd[0]/usr/txtZBOM-WTEXT  label  Plantville",
    'wnd[0]/usr/ctxtZBOM-STLAN  field  Usage = ""  (edit)  required',
  ];
  test("the field keeps its name and the text keeps its line", () => {
    expect(mergeLabels(lines, new Set(["wnd[0]/usr/ctxtZBOM-WERKS", "wnd[0]/usr/ctxtZBOM-STLAN"]))).toEqual(lines);
  });
  test("without the page's word that the field is named, the text is taken for its label (S/4HANA's case)", () => {
    expect(mergeLabels(lines)).toEqual([lines[0] ?? "", 'wnd[0]/usr/ctxtZBOM-STLAN  field  Plantville = ""  (edit)  required']);
  });
  test("a label with the named field's own text still goes", () => {
    expect(mergeLabels(["wnd[0]/usr/lblX-T  label  Title", 'wnd[0]/usr/txtX-T  field  Title = "Mr"  (edit)'], new Set(["wnd[0]/usr/txtX-T"]))).toEqual(['wnd[0]/usr/txtX-T  field  Title = "Mr"  (edit)']);
  });
});

describe("a popup's question stays a label of its own (the guard reads it from the labels)", () => {
  const lines = ["wnd[1]/usr/txtZQ-TEXT  label  Do you want to post the document?", 'wnd[1]/usr/ctxtZQ-F  field   = ""  (edit)'];
  test("a question or a commit word on a popup is not merged into the field after it", () => {
    expect(mergeLabels(lines)).toEqual(lines);
    const post = ["wnd[1]/usr/lblZQ-A  label  Post document", 'wnd[1]/usr/ctxtZQ-A  field  Post document = ""  (edit)'];
    expect(mergeLabels(post)).toEqual(post);
  });
  test("on the main window it is merged as any label", () => {
    expect(mergeLabels(lines.map((l) => l.replace("wnd[1]", "wnd[0]")))).toEqual(['wnd[0]/usr/ctxtZQ-F  field  Do you want to post the document? = ""  (edit)']);
  });
});

describe("a label named for its field (lblNAME, lbl*NAME), not right before it", () => {
  test("goes when the field carries its text", () => {
    const lines = ["wnd[1]/usr/lbl*ZOBJ-LANG  label  Language", "wnd[1]/usr/txtZOBJ-LANG_TEXT  label  English", 'wnd[1]/usr/ctxtZOBJ-LANG  field  Language = "EN"  (edit)'];
    expect(mergeLabels(lines, new Set(["wnd[1]/usr/ctxtZOBJ-LANG"]))).toEqual(lines.slice(1));
  });
  test("stays when the field says something else, or the field is in another container", () => {
    const other = ["wnd[0]/usr/lblZX-A  label  Language", "wnd[0]/usr/txtZX-B  label  English", 'wnd[0]/usr/ctxtZX-A  field  Lang. key = "EN"  (edit)'];
    expect(mergeLabels(other, new Set(["wnd[0]/usr/ctxtZX-A"]))).toEqual(other);
    const apart = ["wnd[0]/usr/lblZX-A  label  Language", "wnd[0]/usr/txtZX-B  label  English", 'wnd[0]/usr/subS/ctxtZX-A  field  Language = "EN"  (edit)'];
    expect(mergeLabels(apart, new Set(["wnd[0]/usr/subS/ctxtZX-A"]))).toEqual(apart);
  });
});

// A popup's fields are named from the popup, never from the window behind it.
//
// S/4HANA's SE38, Create, Save: the popup "Create Object Directory Entry"
// stands over SE38's initial screen. Its labels name no field (an S/4HANA
// label's SID is lbl*NAME), so a field without a name of its own was named by
// the radio button left of it on its row: the radio button of wnd[0] under
// the popup ("Package" read as "Text elements").
const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const radio = (name: string, text: string, top: number) =>
  `<span ct="R_standards" class="lsRadioButton--unchecked" style="position:absolute;top:${top}px;left:20px;width:380px;height:20px" lsdata="{4:'${text.replace(/ /g, "\\x20")}',13:${sid(`wnd[0]/usr/rad${name}`, "GuiRadioButton")}}"><input type="checkbox"><span>${text}</span></span>`;
/** A popup row: S/4HANA's label (key 1 its text, no field named), then the field 10 px right of it. */
const row = (name: string, label: string, value: string, top: number, tip = label) =>
  `<span ct="L" style="position:absolute;top:${top}px;left:10px;width:120px;height:20px" lsdata="{0:'L-${name}',1:'${label.replace(/ /g, "\\x20")}',15:${sid(`wnd[1]/usr/lbl*ZOBJ-${name}`, "GuiLabel", 1)}}">${label}</span>
<input id="F-${name}" style="position:absolute;top:${top}px;left:140px;width:150px;height:20px" value="${value}" title="${tip}" lsdata="{0:'x',20:${sid(`wnd[1]/usr/ctxtZOBJ-${name}`, "GuiCTextField", 1)}}">`;

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body style="margin:0">
<div id="cuaheader" lsdata="{1:'Synthetic\\x20Editor'}">Synthetic Editor</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
${radio("ZF-SOURCE", "Source Code", 200)}
${radio("ZF-TEXT", "Text elements", 260)}
${radio("ZF-DOCU", "Documentation", 290)}
<div ct="PW" id="P1" style="position:absolute;z-index:6;top:190px;left:290px;width:420px;height:200px;background:#fff" lsdata="{0:'x',13:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span class="urPWTitleText" id="P1-ttltxt">Create Synthetic Directory Entry</span>
<div style="position:absolute;top:0;left:0">
<input style="position:absolute;top:10px;left:140px;width:150px;height:20px" value="R3TR" title="Object" lsdata="{0:'x',20:${sid("wnd[1]/usr/ctxtZOBJ-PGMID", "GuiCTextField", 1)}}">
${row("DEVCLASS", "Package", "", 70)}
${row("AUTHOR", "Person Responsible", "SOMEONE", 100, "Person Responsible for an Object")}
<span ct="L" style="position:absolute;top:130px;left:10px;width:80px;height:20px" lsdata="{0:'L-LANG',1:'Language',15:${sid("wnd[1]/usr/lbl*ZOBJ-LANG", "GuiLabel", 1)}}">Language</span>
<span ct="L" style="position:absolute;top:130px;left:300px;width:60px;height:20px" lsdata="{3:'English',15:${sid("wnd[1]/usr/txtZOBJ-LANG_TEXT", "GuiLabel", 1)}}">English</span>
<input style="position:absolute;top:130px;left:140px;width:40px;height:20px" value="EN" lsdata="{0:'x',20:${sid("wnd[1]/usr/ctxtZOBJ-LANG", "GuiCTextField", 1)}}">
</div>
<div title="Save (Enter)" style="position:absolute;top:170px;left:10px" lsdata="{0:'Save',28:${sid("wnd[1]/tbar[0]/btn[0]", "GuiButton", 1)}}">Save</div>
<div title="Local Object (F7)" style="position:absolute;top:170px;left:80px" lsdata="{0:'Local\\x20Object',28:${sid("wnd[1]/tbar[0]/btn[7]", "GuiButton", 1)}}">Local Object</div>
<div title="Cancel (Escape)" style="position:absolute;top:170px;left:200px" lsdata="{0:'Cancel',28:${sid("wnd[1]/tbar[0]/btn[12]", "GuiButton", 1)}}">Cancel</div>
</div>
</body></html>`;

describe.skipIf(!exe)("a popup's labels, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1000, height: 600 } }));
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("a popup field is named by its own label, not by a radio button of the window behind", async () => {
    await page.setContent(PAGE);
    const v = ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
    const at = (id: string) => v.find((l) => l.startsWith(`wnd[1]/usr/${id}  `));
    expect(at("ctxtZOBJ-PGMID")).toBe('wnd[1]/usr/ctxtZOBJ-PGMID  field  Object = "R3TR"  (edit)');
    expect(at("ctxtZOBJ-DEVCLASS")).toBe('wnd[1]/usr/ctxtZOBJ-DEVCLASS  field  Package = ""  (edit)');
    expect(at("ctxtZOBJ-AUTHOR")).toBe('wnd[1]/usr/ctxtZOBJ-AUTHOR  field  Person Responsible = "SOMEONE"  (edit)');
    // Named by its label (lbl*NAME) with no tooltip: the text before it is its value's description.
    expect(at("ctxtZOBJ-LANG")).toBe('wnd[1]/usr/ctxtZOBJ-LANG  field  Language = "EN"  (edit)');
    expect(at("txtZOBJ-LANG_TEXT")).toBe("wnd[1]/usr/txtZOBJ-LANG_TEXT  label  English");
    // Its label goes too: the field's line says it.
    expect(at("lbl*ZOBJ-LANG")).toBeUndefined();
    // The label went into its field's line; no text of wnd[0] is in wnd[1].
    expect(v.some((l) => /^wnd\[1\]\/usr\/lbl\*ZOBJ-(DEVCLASS|AUTHOR) /.test(l))).toBe(false);
    const popup = parseView(v.join("\n")).find((w) => w.number === 1);
    expect(popup?.controls.some((c) => /Source Code|Text elements|Documentation/.test(c.text))).toBe(false);
    // The radio buttons behind keep their own lines in wnd[0].
    expect(v).toContain("wnd[0]/usr/radZF-TEXT  radio  [ ] Text elements");
  });

  test("a field of the window behind is still named by the radio button before it", async () => {
    await page.setContent(`${PAGE.replace(/<div ct="PW"[\s\S]*<\/div>\n<\/body>/, "</body>")}`.replace(
      "</body>",
      `<input style="position:absolute;top:260px;left:420px;width:100px" value="" title="Some field" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZF-VAR", "GuiCTextField")}}"></body>`,
    ));
    const v = ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
    expect(v).toContain('wnd[0]/usr/ctxtZF-VAR  field  Text elements = ""  (edit)');
  });
});

// The guard reads the same popup as the reader showed it before the fix (fields named by wnd[0]'s radio
// buttons, the labels on lines of their own) and after: its verdicts do not depend on those names.
const HEAD = [
  "TRANSACTION ZSE38  PROGRAM ZPROG  SCREEN 0100  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Synthetic Editor"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/usr/radZF-SOURCE  radio  [x] Source Code  (read-only)",
  "wnd[0]/usr/radZF-TEXT  radio  [ ] Text elements  (read-only)",
  "wnd[0]/usr/radZF-DOCU  radio  [ ] Documentation  (read-only)",
  'WINDOW wnd[1]  "Create Synthetic Directory Entry"',
];
const TAIL = ["wnd[1]/tbar[0]/btn[0]  button  Save (Enter)", "wnd[1]/tbar[0]/btn[7]  button  Local Object (F7)", "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)"];
const BEFORE = [
  ...HEAD,
  "wnd[1]/usr/lbl*ZOBJ-DEVCLASS  label  Package",
  'wnd[1]/usr/ctxtZOBJ-DEVCLASS  field  Text elements = ""  (edit)',
  "wnd[1]/usr/lbl*ZOBJ-AUTHOR  label  Person Responsible",
  'wnd[1]/usr/ctxtZOBJ-AUTHOR  field  Documentation = "SOMEONE"  (edit)',
  ...TAIL,
].join("\n");
const AFTER = [
  ...HEAD,
  'wnd[1]/usr/ctxtZOBJ-DEVCLASS  field  Package = ""  (edit)',
  'wnd[1]/usr/ctxtZOBJ-AUTHOR  field  Person Responsible = "SOMEONE"  (edit)',
  ...TAIL,
].join("\n");

describe("the guard on the directory entry popup, before and after the labels fix", () => {
  const cases: [string, Action, string][] = [
    ["Package filled", { do: "set", id: "ctxtZOBJ-DEVCLASS", value: "ZLOCAL" }, "navigate"],
    ["Person Responsible filled", { do: "set", id: "wnd[1]/usr/ctxtZOBJ-AUTHOR", value: "X" }, "navigate"],
    ["Save", { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, "commit"],
    ["Local Object", { do: "press", id: "wnd[1]/tbar[0]/btn[7]" }, "commit"],
    ["F7", { do: "key", key: "F7" }, "commit"],
    ["Enter", { do: "key", key: "Enter" }, "commit"],
    ["Cancel", { do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, "navigate"],
  ];
  for (const [name, action, want] of cases)
    test(name, () => {
      const before = assessAction(action, BEFORE, [], { language: "EN" }).risk;
      const after = assessAction(action, AFTER, [], { language: "EN" }).risk;
      expect([name, before, after]).toEqual([name, want, want]);
    });
});

// A question over a field with no name of its own: the reader keeps it a label (field-labels.ts), and the guard
// also reads it from a field's name, where another reader may have put it.
describe("a popup's question over a field with no name of its own", () => {
  const head = ["TRANSACTION ZX  PROGRAM ZPROG  SCREEN 0100  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Synthetic"', "wnd[0]/tbar[0]/okcd  command-field", 'WINDOW wnd[1]  "Question"'];
  const tail = ["wnd[1]/usr/btnZYES  button  Yes", "wnd[1]/usr/btnZNO  button  No"];
  const raw = [...head, "wnd[1]/usr/txtZQ-TEXT  label  Do you want to post the document?", 'wnd[1]/usr/ctxtZQ-F  field   = ""  (edit)', ...tail];
  const merged = [...head, 'wnd[1]/usr/ctxtZQ-F  field  Do you want to post the document? = ""  (edit)', ...tail].join("\n");
  test("the reader keeps the question on its own line", () => {
    expect(mergeLabels(raw.slice(4, 6))).toEqual(raw.slice(4, 6));
  });
  for (const [name, action] of [
    ["Enter", { do: "key", key: "Enter" }],
    ["Yes", { do: "press", id: "wnd[1]/usr/btnZYES" }],
  ] as [string, Action][])
    test(`${name} is a commit, the question a label or a field's name`, () => {
      expect(assessAction(action, raw.join("\n"), [], { language: "EN" }).risk).toBe("commit");
      expect(assessAction(action, merged, [], { language: "EN" }).risk).toBe("commit");
      // A fullwidth question mark (as Japanese and Chinese popups write it) or fullwidth letters: the view is folded
      // (guard/words.ts visible) before the question is looked for, so it still ends in "?".
      for (const view of [merged.replace("?", "？"), merged.replace("Do you want to post the document?", "Ｄｏ ｙｏｕ ｗａｎｔ ｔｏ ｐｏｓｔ？")])
        expect([view.split("\n")[4], assessAction(action, view, [], { language: "EN" }).risk]).toEqual([view.split("\n")[4], "commit"]);
    });
});
