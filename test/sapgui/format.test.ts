import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { compact } from "../../src/core/compact.js";
import { controlLines, esc, fullView, shownTexts } from "../../src/sapgui/format.js";
import { mainOf, mainScreen, sapguiIdentity } from "../../src/sapgui/index.js";
import { expected, NAMES, screen } from "./fixtures.js";

describe("sapgui full view", () => {
  // expected/*.txt is the full view of each fixture screen, kept in the repository and read by people:
  // a change of format shows as a diff there. UPDATE_EXPECTED=1 writes the files again.
  for (const name of NAMES)
    test(`${name}: the full view is the one in fixtures/expected`, () => {
      if (process.env.UPDATE_EXPECTED) writeFileSync(new URL(`./fixtures/expected/${name}.txt`, import.meta.url), `${fullView(screen(name))}\n`);
      expect(fullView(screen(name))).toBe(expected(name));
    });

  test("a password field never shows its content", () => {
    const view = fullView(screen("va01"));
    expect(view).toContain('pwdDEMO-SECRET  field  Secret = ""  (edit)');
    expect(JSON.stringify(screen("va01"))).not.toContain("****");
  });

  test("a grid shows 50 rows and says how many more there are", () => {
    const view = fullView(screen("va05"));
    expect(view).toContain("grid  52 rows; columns: VBELN=Sales Doc. | AUDAT=Doc. Date | NETWR=Net value");
    expect(view).toContain("  row 49: 4749 | 01.02.2005 | 5000.00");
    expect(view).toContain("  ... 2 more rows");
  });

  test("a tree shows what the user sees: nodes under a closed folder are left out", () => {
    const view = fullView(screen("va03-texts"));
    expect(view).toContain("  [-] Header texts  {node 1}\n    Form Header  {node 2}");
    expect(view).toContain("  [+] Other  {node 4}");
    expect(view).not.toContain("Hidden under a closed folder");
  });

  test("a shell that could not be read says so", () => {
    expect(controlLines({ id: "wnd[0]/usr/shell", type: "GuiShell", name: "shell", sub: "Tree", error: "no\naccess" })).toEqual(["wnd[0]/usr/shell  shell error no access"]);
  });

  test("texts become one line", () => {
    expect(esc("  a\nb \r\n")).toBe("a b");
    expect(esc(undefined)).toBe("");
  });

  test("the compact view keeps the content and shortens ids and table rows", () => {
    const view = compact(fullView(screen("va03")));
    expect(view).toContain('txtVBAK-VBELN  field  Standard Order = "4711"  (read-only)');
    expect(view).toContain("row 1: Item=20; Material=M-02; Order Quantity=1; Rej [x]");
    expect(view.length).toBeLessThan(fullView(screen("va03")).length / 2);
  });
});

describe("sapgui view: what Web GUI's view says too (view-diff 2026-12-06)", () => {
  test("a read-only field that shows an icon is named by its tooltip, as Web GUI writes it", () => {
    // Synthetic: a traffic light with a label of its own, as SAP GUI gives it (IconName, no text).
    const light = { id: "wnd[0]/usr/txtZHDR-LIGHT", type: "GuiTextField", name: "ZHDR-LIGHT", text: "", tip: "Balance not yet determined", label: "Bal.", icon: "S_TL_Y", changeable: false };
    expect(controlLines(light)).toEqual(['wnd[0]/usr/txtZHDR-LIGHT  label  icon "Balance not yet determined"']);
    // A field without an icon, or one that holds a value or takes input, stays a field.
    const { icon: _icon, ...plain } = light;
    expect(controlLines(plain)).toEqual(['wnd[0]/usr/txtZHDR-LIGHT  field  Bal. = ""  (read-only)']);
    expect(controlLines({ ...light, changeable: true })).toEqual(['wnd[0]/usr/txtZHDR-LIGHT  field  Bal. = ""  (edit)']);
  });

  test("a control toolbar's greyed-out button says so", () => {
    const bar = { id: "wnd[0]/usr/cntlBAR/shellcont/shell", type: "GuiShell", name: "shell", sub: "Toolbar", buttons: [{ id: "SHOW", text: "Show", tip: "" }, { id: "COMPARE", text: "Compare", tip: "", disabled: true }] };
    expect(controlLines(bar)).toEqual(["wnd[0]/usr/cntlBAR/shellcont/shell  toolbar  Show {SHOW}, Compare {COMPARE} (greyed out)"]);
  });

  test("a button named by its tooltip keeps the text it shows for the compact view", () => {
    const s = {
      transaction: "ZT01",
      program: "ZPROG",
      screen: "0100",
      windows: [
        {
          id: "wnd[0]",
          title: "Synthetic",
          controls: [
            { id: "wnd[0]/tbar[1]/btn[5]", type: "GuiButton", name: "btn[5]", text: "Hold", tip: "Hold Entry   (F5)", changeable: true },
            { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "", tip: "Back   (F3)", changeable: true },
          ],
        },
      ],
    };
    expect(shownTexts(s)).toEqual({ "wnd[0]/tbar[1]/btn[5]": "Hold" });
    expect(compact(fullView(s), { shown: shownTexts(s) })).toContain("btn[5]  button  Hold: Hold Entry (F5)");
  });
});

describe("sapgui header: the main window's place under a popup", () => {
  const main = { transaction: "ZT01", program: "ZMAIN", screen: "0100", windows: [{ id: "wnd[0]", title: "Synthetic Main", controls: [] }] };
  const popup = { ...main, program: "ZPOPUP", screen: "0300", activeWindow: "wnd[1]", windows: [...main.windows, { id: "wnd[1]", title: "Synthetic Question", controls: [] }] };

  test("a read with no popup open remembers the main window; under a popup of the same screen its program is the header's", () => {
    const last = mainOf(main);
    expect(last).toEqual({ transaction: "ZT01", program: "ZMAIN", screen: "0100", title: "Synthetic Main" });
    expect(mainOf(popup)).toBeUndefined();
    expect(mainScreen(popup, last)).toEqual({ program: "ZMAIN", screen: "0100" });
    expect(compact(fullView(popup), { identity: sapguiIdentity(popup, { id: "", surface: "sapgui", where: "" }, mainScreen(popup, last)) }).split("\n")[0]).toBe("TRANSACTION ZT01  PROGRAM ZMAIN  SCREEN 100");
  });

  test("another transaction or another main window: unknown, the header keeps the popup's", () => {
    const last = mainOf(main);
    expect(mainScreen({ ...popup, transaction: "ZT02" }, last)).toBeUndefined();
    expect(mainScreen({ ...popup, windows: [{ id: "wnd[0]", title: "Other Screen", controls: [] }, popup.windows[1] as never] }, last)).toBeUndefined();
    expect(mainScreen(popup, undefined)).toBeUndefined();
    expect(mainScreen(main, last)).toBeUndefined();
  });

  test("the user comes from the screen read, else from the session", () => {
    const info = { id: "", surface: "sapgui" as const, where: "", user: "SESSUSER" };
    expect(sapguiIdentity({ ...main, user: "READUSER" }, info).user).toBe("READUSER");
    expect(sapguiIdentity(main, info).user).toBe("SESSUSER");
  });
});
