import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Risk } from "../../src/core/types.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";

// Field test of 2026-12-12 (F1): F4 on XD03's Customer opens the value help's "Restrict Value Range" popup. Its search
// fields are a step loop: a read-only name cell ("Deletion flag") then an input, and a "Multiple selection" button per
// row in the popup body. The names of its fields and tabs were read as a question, "Deletion flag" as "delete", and
// Continue (Enter) was refused with SAP_WRITE=off. In that popup a field's or a tab's name asks nothing; a
// popup's own question still does. Synthetic screens, built like the live one.

const off = policyFromEnv({ SAP_WRITE: "off" });
const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable: true });
const ro = (id: string, text: string, type = "GuiTextField"): Control => ({ id, type, name: name(id), text, tip: "", changeable: false });
const input = (id: string, text = "", label?: string, type = "GuiTextField"): Control => ({ id, type, name: name(id), text, tip: "", changeable: true, ...(label ? { label } : {}) });

const TAB = "wnd[2]/usr/tabsG_SELONETABSTRIP/tabpTAB001";
const FIELDS = ["Search term", "Country", "Postal Code", "City", "Name", "Customer", "Deletion flag"];
/** The step loop of search fields: SAPLSDH4's subscreen in a value help, another program's in any other popup. */
const loop = (f4: boolean) => `${TAB}/ssubSUBSCR_PRESEL:${f4 ? "SAPLSDH4:0220" : "ZPOPUP:0100"}/sub:${f4 ? "SAPLSDH4:0220" : "ZPOPUP:0100"}`;
const LOOP = loop(true);
const criteria = (f4 = true, typed = "") =>
  FIELDS.map((f, i) => [ro(`${loop(f4)}/txtG_SELFLD_TAB-KEYWORD[${i},0]`, f), input(`${loop(f4)}/ctxtG_SELFLD_TAB-LOW[${i},24]`, i === 4 ? typed : "", undefined, "GuiCTextField"), btn(`${loop(f4)}/btnG_SELFLD_TAB-MORE[${i},56]`, "Multiple selection")]);

function xd03(rows: Control[][] = criteria(), extra: Control[] = [], f4 = true): Screen {
  const main: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Customer Display: Initial Screen", tip: "", changeable: false },
    btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
  ];
  const initial: Control[] = [
    { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Customer Display: Initial Screen", tip: "", changeable: false },
    input("wnd[1]/usr/ctxtRF02D-KUNNR", "", "Customer", "GuiCTextField"),
    btn("wnd[1]/usr/btnSEARCH_CUSTOMER", "Find", "Find"),
  ];
  const popup: Control[] = [
    { id: "wnd[2]", type: "GuiModalWindow", name: "wnd[2]", text: "Restrict Value Range", tip: "", changeable: false },
    btn("wnd[2]/tbar[0]/btn[0]", "Continue   (Enter)"),
    btn("wnd[2]/tbar[0]/btn[2]", "Selection options   (F2)"),
    btn("wnd[2]/tbar[0]/btn[12]", "Cancel   (F12)"),
    { id: "wnd[2]/usr/tabsG_SELONETABSTRIP", type: "GuiTabStrip", name: "G_SELONETABSTRIP", text: "", tip: "", changeable: true },
    { ...ro(TAB, "A: Customers (general)", "GuiTab"), changeable: true },
    { ...ro("wnd[2]/usr/tabsG_SELONETABSTRIP/tabpTAB002", "D: Customers (by company code)", "GuiTab"), changeable: true },
    { ...ro("wnd[2]/usr/tabsG_SELONETABSTRIP/tabpTAB003", f4 ? "Deletion flag set" : "C: Customers (by class)", "GuiTab"), changeable: true },
    ...(f4 ? [ro("wnd[2]/usr/lblDDSHF4CTRL-MAXRECORDS", "Restrict number to", "GuiLabel"), input("wnd[2]/usr/txtDDSHF4CTRL-MAXRECORDS", "500", "Restrict number to")] : []),
    { id: "wnd[2]/usr/chkG_SELPOP_STATE-BUTTON", type: "GuiCheckBox", name: "G_SELPOP_STATE-BUTTON", text: "No restriction", tip: "", changeable: true },
    ...rows.flat(),
    ...extra,
  ];
  return {
    transaction: "XD03",
    program: f4 ? "SAPLSDH4" : "ZPOPUP",
    screen: "0200",
    language: "EN",
    activeWindow: "wnd[2]",
    windows: [
      { id: "wnd[0]", title: "Customer Display: Initial Screen", controls: main },
      { id: "wnd[1]", title: "Customer Display: Initial Screen", controls: initial },
      { id: "wnd[2]", title: "Restrict Value Range", controls: popup },
    ],
  };
}

const risk = (s: Screen, action: Action): Risk => {
  const a = normalizeAction(action);
  return assess(s, a, a.id ? resolve(s, a.id) : undefined).risk;
};
const runs = (s: Screen, action: Action): boolean => {
  const a = normalizeAction(action);
  return decide(off, a, assess(s, a, a.id ? resolve(s, a.id) : undefined)).run;
};

describe("SAP GUI: a value help's Restrict Value Range popup is a search, not a question", () => {
  test("Continue (Enter), its key and Selection options run with writes off", () => {
    // By the active program alone, or by the popup's own fields under another one.
    expect(runs({ ...xd03(criteria(false), [], false), program: "SAPLSDH4" }, { do: "key", key: 0 })).toBe(true);
    expect(runs({ ...xd03(), program: "SAPMF02D" }, { do: "key", key: 0 })).toBe(true);
    const s = xd03();
    expect(risk(s, { do: "press", id: "wnd[2]/tbar[0]/btn[0]" })).not.toBe("commit");
    expect(runs(s, { do: "press", id: "wnd[2]/tbar[0]/btn[0]" })).toBe(true);
    expect(runs(s, { do: "key", key: 0 })).toBe(true);
    expect(runs(s, { do: "press", id: "wnd[2]/tbar[0]/btn[2]" })).toBe(true);
    expect(runs(s, { do: "press", id: `${LOOP}/btnG_SELFLD_TAB-MORE[6,56]` })).toBe(true);
  });

  test("its own buttons are still judged by their words", () => {
    const s = xd03(undefined, [btn("wnd[2]/usr/btnDELETE_ENTRY", "Delete entry", "Delete entry")]);
    expect(risk(s, { do: "press", id: "wnd[2]/usr/btnDELETE_ENTRY" })).toBe("commit");
  });
});

describe("SAP GUI: the same layout in any other popup", () => {
  test("its field names still read as its question: Continue stays a write", () => {
    // Recognised by the value help's own program and fields, not by its layout: elsewhere "Deletion flag" may be what Continue sets.
    const s = xd03(criteria(false), [], false);
    expect(risk(s, { do: "press", id: "wnd[2]/tbar[0]/btn[0]" })).toBe("commit");
    expect(runs(s, { do: "key", key: 0 })).toBe(false);
  });

  test("a value in a field or combo box of any other popup is still read: Continue stays a write", () => {
    // Only the value help's own popup is exempt: elsewhere a field or combo box may pick what Continue does.
    // (A popup asks with buttons in its body: here OK.)
    const pick = (title: string, value: Control, ...buttons: Control[]): Screen => ({
      transaction: "ZPOP",
      program: "ZPOP",
      screen: "0100",
      language: "EN",
      activeWindow: "wnd[1]",
      windows: [
        { id: "wnd[0]", title: "Popup Test", controls: [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Popup Test", tip: "", changeable: false }] },
        { id: "wnd[1]", title, controls: [{ id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: title, tip: "", changeable: false }, ro("wnd[1]/usr/lblACTION", "Action", "GuiLabel"), value, ...buttons] },
      ],
    });
    const continueBtn = btn("wnd[1]/tbar[0]/btn[0]", "Continue   (Enter)");
    const okBtn = btn("wnd[1]/usr/btnOK", "OK", "OK");
    for (const value of [
      input("wnd[1]/usr/cmbACTION", "Delete all items", "Action", "GuiComboBox"),
      input("wnd[1]/usr/cmbACTION", "Post documents", "Action", "GuiComboBox"),
      input("wnd[1]/usr/ctxtACTION", "Delete all items", "Action", "GuiCTextField"),
      input("wnd[1]/usr/txtACTION", "Post documents", "Action"),
    ]) {
      const s = pick("Choose Action", value, continueBtn, okBtn);
      expect(risk(s, { do: "key", key: 0 })).toBe("commit");
      expect(runs(s, { do: "key", key: 0 })).toBe(false);
      expect(runs(pick("Processing", value, okBtn), { do: "key", key: 0 })).toBe(false);
    }
  });
});
