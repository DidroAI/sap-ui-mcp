/** SAP GUI's driver says which control has the cursor (Driver `focused`, for `sap-ui-automation pick`): the id its full view writes. */
import { describe, expect, test } from "bun:test";
import { on, one } from "../../helpers/sapgui-one-screen.js";

const FIELD = { id: "wnd[0]/usr/ctxtZSEL-KUNNR", type: "GuiCTextField", name: "ZSEL-KUNNR", text: "2200", changeable: true };
const BOX = { id: "wnd[0]/usr/chkZSEL-RUSH", type: "GuiCheckBox", name: "ZSEL-RUSH", text: "Rush order", selected: true, changeable: true };

describe("SAP GUI: the control with the cursor", () => {
  test("the id GuiFocus names, as the full view writes it; nothing is sent", async () => {
    const { d, acts } = await on({ ...one([FIELD, BOX]), focus: "wnd[0]/usr/chkZSEL-RUSH" });
    expect(await d.focused?.()).toBe("wnd[0]/usr/chkZSEL-RUSH");
    expect(await d.look({ compact: false })).toContain("wnd[0]/usr/chkZSEL-RUSH  checkbox");
    expect(acts).toEqual([]);
  });

  test("no focus: undefined", async () => {
    const { d } = await on(one([FIELD]));
    expect(await d.focused?.()).toBeUndefined();
  });
});
