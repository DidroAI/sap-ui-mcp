/**
 * What the SAP GUI view prints that the host collects (fidelity audit,
 * 2026-12-04): greyed-out state, the open tab, required fields, labels. The
 * screens are synthetic: invented ids, texts and values.
 */
import { describe, expect, test } from "bun:test";
import { compact } from "../../src/core/compact.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { forAgent, fullView, GREYED_BUTTON } from "../../src/sapgui/format.js";
import { resolve } from "../../src/sapgui/resolve.js";

const c = (id: string, type: string, more: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), ...more });

const one = (controls: Control[], transaction = "ZT01"): Screen => ({
  transaction,
  program: "ZPROG",
  screen: "100",
  windows: [{ id: "wnd[0]", title: "Synthetic", controls: [c("wnd[0]", "GuiMainWindow"), ...controls] }],
});

const line = (view: string, id: string) => view.split("\n").find((l) => l.startsWith(`${id}  `)) ?? "";

/** The verdict of every action on the screen, before and after its views are made: the views change none. */
function verdicts(s: Screen, actions: Action[]) {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  return actions.map((a) => {
    const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
    return [a.do, a.id ?? a.key ?? a.value, r.risk, decide(off, a, r).run];
  });
}

describe("greyed out", () => {
  const screen = (): Screen =>
    one([
      c("wnd[0]/tbar[0]/btn[11]", "GuiButton", { text: "", tip: "Save   (Ctrl+S)", changeable: false }),
      c("wnd[0]/tbar[1]/btn[5]", "GuiButton", { text: "Items", tip: "Items", changeable: true }),
      c("wnd[0]/tbar[1]/btn[14]", "GuiButton", { text: "Delete", tip: "Delete", changeable: false }),
      c("wnd[0]/usr/chkZHDR-ON", "GuiCheckBox", { text: "Active", selected: true, changeable: true }),
      c("wnd[0]/usr/chkZHDR-OFF", "GuiCheckBox", { text: "Archived", selected: false, changeable: false }),
      c("wnd[0]/usr/radZHDR-A", "GuiRadioButton", { text: "Gross", selected: true, changeable: true }),
      c("wnd[0]/usr/radZHDR-B", "GuiRadioButton", { text: "Net", selected: false, changeable: false }),
      c("wnd[0]/usr/cmbZHDR-OPEN", "GuiComboBox", { text: "Red", key: "R", label: "Colour", changeable: true, entries: [["R", "Red"], ["G", "Green"]] }),
      c("wnd[0]/usr/cmbZHDR-SHUT", "GuiComboBox", { text: "Small", key: "S", label: "Size", changeable: false, entries: [["S", "Small"]] }),
    ]);

  test("a disabled button, box or dropdown says so; an enabled one does not", () => {
    const full = fullView(screen());
    expect(line(full, "wnd[0]/tbar[0]/btn[11]")).toBe(`wnd[0]/tbar[0]/btn[11]  button  Save   (Ctrl+S)  ${GREYED_BUTTON}`);
    expect(line(full, "wnd[0]/tbar[1]/btn[14]")).toEndWith(GREYED_BUTTON);
    expect(line(full, "wnd[0]/tbar[1]/btn[5]")).toBe("wnd[0]/tbar[1]/btn[5]  button  Items");
    expect(line(full, "wnd[0]/usr/chkZHDR-ON")).toBe("wnd[0]/usr/chkZHDR-ON  checkbox  [x] Active");
    expect(line(full, "wnd[0]/usr/chkZHDR-OFF")).toBe("wnd[0]/usr/chkZHDR-OFF  checkbox  [ ] Archived  (read-only)");
    expect(line(full, "wnd[0]/usr/radZHDR-A")).toBe("wnd[0]/usr/radZHDR-A  radio  [x] Gross");
    expect(line(full, "wnd[0]/usr/radZHDR-B")).toBe("wnd[0]/usr/radZHDR-B  radio  [ ] Net  (read-only)");
    expect(line(full, "wnd[0]/usr/cmbZHDR-OPEN")).toBe('wnd[0]/usr/cmbZHDR-OPEN  dropdown  Colour = "R" Red  (edit)  2 options: R:Red, G:Green');
    expect(line(full, "wnd[0]/usr/cmbZHDR-SHUT")).toBe('wnd[0]/usr/cmbZHDR-SHUT  dropdown  Size = "S" Small  (read-only)  1 options: S:Small');
    const view = compact(fullView(forAgent(screen())));
    expect(view).toContain(`btn[14]  button  Delete  ${GREYED_BUTTON}`);
    expect(view).toContain('cmbZHDR-SHUT  dropdown  Size = "S" Small  (read-only)  (1 options)');
  });

  test("the marks change no verdict: a greyed-out Save is still refused with writes off", () => {
    const actions: Action[] = [
      { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
      { do: "press", id: "wnd[0]/tbar[1]/btn[14]" },
      { do: "press", id: "wnd[0]/tbar[1]/btn[5]" },
      { do: "check", id: "wnd[0]/usr/chkZHDR-OFF" },
      { do: "select", id: "wnd[0]/usr/radZHDR-B" },
      { do: "combo", id: "wnd[0]/usr/cmbZHDR-SHUT", key: "S" },
      { do: "key", key: 11 },
    ];
    const s = screen();
    const before = verdicts(s, actions);
    fullView(s);
    compact(fullView(forAgent(s)));
    expect(verdicts(s, actions)).toEqual(before);
    expect(s).toEqual(screen());
    expect(before[0]).toEqual(["press", "wnd[0]/tbar[0]/btn[11]", "commit", false]);
    expect(before[1]).toEqual(["press", "wnd[0]/tbar[1]/btn[14]", "commit", false]);
  });
});
