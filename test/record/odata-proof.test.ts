/**
 * SAP-245: how replay --verify compares a value a step set on a Fiori page with the value an OData read gives for its
 * property. What it cannot tell is never "same": a date or a number that reads two ways, a masked value, a structure.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { MASKED } from "../../src/mask/mask.js";
import { sameValue } from "../../src/record/odata-proof.js";

describe("a value set on the page against the one OData gives (SAP-245)", () => {
  test("texts: as typed, case aside, a code shown with its text, a number with its leading zeros", () => {
    expect(sameValue("urgent", "urgent")).toBe("same");
    expect(sameValue(" urgent ", "urgent")).toBe("same");
    expect(sameValue("mat-1", "MAT-1")).toBe("same");
    expect(sameValue("Standard PO (NB)", "NB")).toBe("same");
    expect(sameValue("17300001", "0017300001")).toBe("same");
    expect(sameValue("urgent", "later")).toBe("differs");
    expect(sameValue("urgent", "")).toBe("differs");
    expect(sameValue("", null)).toBe("same");
    expect(sameValue("Standard PO (NB)", "FO")).toBe("differs");
  });

  test("yes or no: a checkbox's value against a boolean or ABAP's X", () => {
    expect(sameValue(true, true)).toBe("same");
    expect(sameValue(false, true)).toBe("differs");
    expect(sameValue(true, "X")).toBe("same");
    expect(sameValue(false, "")).toBe("same");
    expect(sameValue(true, "")).toBe("differs");
    expect(sameValue("urgent", true)).toEqual({ skip: "a yes/no value" });
  });

  test("numbers: in the user's notation when known, else only where both notations agree", () => {
    expect(sameValue("10", "10.000")).toBe("same");
    expect(sameValue("10", 10)).toBe("same");
    expect(sameValue("1,000.50", "1000.50")).toBe("same");
    expect(sameValue("1.000,50", "1000.500")).toBe("same");
    expect(sameValue("12,5", "12.5", ",")).toBe("same");
    expect(sameValue("12.5", "12.5", ".")).toBe("same");
    expect(sameValue("11", "10.000")).toBe("differs");
    // "1.000" is a thousand with a decimal comma, one with a point.
    expect(sameValue("1.000", "1000.000", ",")).toBe("same");
    expect(sameValue("1.000", "1000.000", ".")).toBe("differs");
    expect(sameValue("1.000", "1000.000")).toEqual({ skip: "a number that reads two ways" });
  });

  test("dates: OData V2's /Date()/ and V4's ISO date against what was typed; one that reads two ways is not compared", () => {
    const v2 = `/Date(${Date.UTC(2026, 11, 31)})/`;
    expect(sameValue("31.12.2026", v2)).toBe("same");
    expect(sameValue("12/31/2026", v2)).toBe("same");
    expect(sameValue("2026-12-31", "2026-12-31")).toBe("same");
    expect(sameValue("Dec 31, 2026", "2026-12-31")).toBe("same");
    expect(sameValue("31 Dec 2026", "2026-12-31")).toBe("same");
    expect(sameValue("30.12.2026", "2026-12-31")).toBe("differs");
    expect(sameValue("01/02/2026", "2026-01-02")).toEqual({ skip: "a date that reads two ways" });
    expect(sameValue("01/02/2026", "2026-03-04")).toBe("differs");
    expect(sameValue("tomorrow", "2026-12-31")).toEqual({ skip: "a date written in a form not read here" });
    expect(sameValue("31.12.2026 10:00", "2026-12-31T10:00:00Z")).toEqual({ skip: "a time stamp" });
  });

  test("a dropdown's entry, recorded as its text, against the key SAP keeps: the same where a form shows the key, else not compared (review of #350)", () => {
    expect(sameValue("Open", "Open", undefined, true)).toBe("same");
    expect(sameValue("Standard PO (NB)", "NB", undefined, true)).toBe("same");
    expect(sameValue("NB (Standard PO)", "NB", undefined, true)).toBe("same");
    expect(sameValue("NB (Standard PO)", "NB")).toBe("same");
    expect(sameValue("Open", "O", undefined, true)).toEqual({ skip: "a dropdown entry's text, where SAP may keep its key" });
    expect(sameValue("Standard PO", "NB", undefined, true)).toEqual({ skip: "a dropdown entry's text, where SAP may keep its key" });
    // A checkbox's pick stays compared.
    expect(sameValue(true, "", undefined, true)).toBe("differs");
  });

  test("a time of day (V2's Edm.Time, V4's TimeOfDay) is not compared unless written alike (review of #350)", () => {
    expect(sameValue("10:30:00", "PT10H30M00S")).toEqual({ skip: "a time of day" });
    expect(sameValue("10:30 AM", "10:30:00")).toEqual({ skip: "a time of day" });
    expect(sameValue("10:30:00", "10:30:00")).toBe("same");
  });

  test("what cannot be told is never the same: a masked value, a structure, a property OData does not give", () => {
    expect(sameValue("urgent", MASKED)).toEqual({ skip: "masked" });
    expect(sameValue("urgent", { a: 1 })).toEqual({ skip: "a structured value" });
    expect(sameValue("urgent", undefined)).toEqual({ skip: "OData gives no such property" });
  });
});

describe("the page's binding reader (surfaces/fiori/binding.ts)", () => {
  test("holds all it uses: compiled as the package is (tsc), its text alone reads a binding", async () => {
    const ts = (await import("typescript")).default;
    const src = await readFile(new URL("../../src/surfaces/fiori/binding.ts", import.meta.url), "utf8");
    const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    const file = ts.createSourceFile("binding.js", js, ts.ScriptTarget.ES2022, true);
    const decl = file.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === "ui5Binding");
    const text = (decl?.getText(file) ?? "").replace(/^export\s+/, "");
    expect(text.startsWith("function ui5Binding(")).toBe(true);
    const fn = new Function(`return (${text})`)() as (id: string) => unknown;
    const g = globalThis as Record<string, unknown>;
    const saved = { window: g.window, location: g.location };
    const model = { isA: (t: string) => t === "sap.ui.model.odata.v2.ODataModel", sServiceUrl: "/sap/opu/odata/sap/ZORDERS_SRV" };
    const field = { getBindingInfo: (p: string) => (p === "value" ? { parts: [{ path: "Note" }] } : undefined), getBindingContext: () => ({ getPath: () => "/Orders('1')", getModel: () => model }), getParent: () => null };
    g.window = { sap: { ui: { getCore: () => ({ byId: (id: string) => (id === "f" ? field : undefined) }), require: () => undefined } } };
    g.location = { href: "https://fiori.example.com/sap/bc/ui2/flp", origin: "https://fiori.example.com" };
    try {
      expect(fn("f")).toEqual({ service: "/sap/opu/odata/sap/ZORDERS_SRV", path: "/Orders('1')", property: "Note" });
      expect(fn("gone")).toBeNull();
    } finally {
      g.window = saved.window;
      g.location = saved.location;
    }
  });
});
