/**
 * The Web Dynpro judge while it knows no control (SAP-61 stages 1 to 3): with SAP_WRITE=off nothing runs but a
 * key that only moves the focus, also on the controls the reader shows and the actions now run on. Pure: no Chrome.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv, unknownEffect } from "../src/core/guard.js";
import { assessWda } from "../src/webdynpro/driver.js";
import { WDA_OVP_VIEW } from "./webdynpro-fixtures.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

describe("Web Dynpro, stage 1: every action but a focus move is unknown, so refused under writes off", () => {
  const acts = [
    { do: "press", id: "fpm_ca_footer_toolbar_main_element_id_1" },
    { do: "press", id: "btn_fpm_search" },
    { do: "click", id: "x" },
    { do: "set", id: "field", value: "4711" },
    { do: "select", id: "tabs", value: "Items" },
    { do: "check", id: "cb", value: true },
    { do: "combo", id: "dd", key: "A" },
    { do: "f4", id: "field" },
    { do: "scroll", id: "table", to: "next" },
    { do: "tree", id: "tree", node: "1", how: "expand" },
    { do: "grid", id: "table", row: 0, how: "double" },
    { do: "okcode", value: "/n" },
    { do: "open", app: "#Order-display" },
    { do: "dblclick", id: "row" },
    { do: "key", key: "Enter" },
    { do: "key", key: 0 },
    { do: "key", key: "Space" },
    { do: "key", key: "Escape" },
    { do: "key", key: "F4" },
    { do: "key", key: "Delete" },
    { do: "key", key: "Backspace" },
    { do: "key", key: "PageDown" },
    { do: "key", key: "Home" },
    { do: "key", key: "Control+S" },
    { do: "key", key: 11 },
    { do: "key", key: "Ctrl+C" },
  ];
  for (const raw of acts)
    test(JSON.stringify(raw), () => {
      const action = normalizeAction(raw);
      const a = assessWda(action);
      expect(a.risk).toBe("commit");
      expect(unknownEffect(a)).toBe(true);
      const v = decide(off, action, a);
      expect(v.run).toBe(false);
      // With writes on, the user's choice: the guard lets it through.
      expect(decide(on, action, a).run).toBe(true);
    });
  test("Tab, Shift+Tab and arrows only move the focus: reads", () => {
    for (const key of ["Tab", "Shift+Tab", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]) {
      const action = normalizeAction({ do: "key", key });
      const a = assessWda(action);
      expect([key, a.risk, decide(off, action, a).run]).toEqual([key, "read", true]);
    }
  });
});

describe("Web Dynpro, stage 3: the control an action names does not make it known", () => {
  test("every kind of control, every action on it: commit, refused under writes off, with the control in the reason", () => {
    const kinds = ["button", "link", "field", "dropdown", "checkbox", "radio", "text", "tabs", "section", "table", "tree", "roadmap", "message"] as const;
    for (const kind of kinds)
      for (const raw of [{ do: "press", id: "x" }, { do: "set", id: "x", value: "1" }, { do: "select", id: "x", row: 0 }, { do: "check", id: "x" }, { do: "combo", id: "x", key: "A" }, { do: "f4", id: "x" }, { do: "tree", id: "x", row: 0 }, { do: "scroll", id: "x", to: "next" }, { do: "dblclick", id: "x" }]) {
        const action = normalizeAction(raw);
        const a = assessWda(action, { kind, label: "Display" });
        expect([kind, raw, a.risk, unknownEffect(a), decide(off, action, a).run]).toEqual([kind, raw, "commit", true, false]);
        expect(a.reason).toContain(` on ${kind} "Display" in a Web Dynpro app`);
      }
  });
});

describe("Web Dynpro, stage 2: the controls the reader shows are still unknown to the judge", () => {
  // Every id of the object page's view (buttons, fields, the dropdown, the checkbox, the tabs), with every action.
  const ids = WDA_OVP_VIEW.filter((l) => /^\S+ {2}(button|field|dropdown|checkbox|tabs) /.test(l)).map((l) => l.split("  ")[0] as string);
  test("the view has ids to act on", () => {
    expect(ids).toContain("fpm_ca_footer_toolbar_main_element_id_1");
    expect(ids).toContain("fgl2_10184029.1");
    expect(ids.length).toBeGreaterThan(10);
  });
  test("each of them, pressed, set, selected, checked, chosen, double-clicked: commit, refused under writes off", () => {
    for (const id of [...ids, "popup1/btn[0]", "main/btn[3]"])
      for (const raw of [{ do: "press", id }, { do: "set", id, value: "4711" }, { do: "select", id, value: "Items" }, { do: "check", id, value: true }, { do: "combo", id, key: "1" }, { do: "click", id, double: true }, { do: "f4", id }]) {
        const action = normalizeAction(raw);
        const a = assessWda(action);
        expect([raw, a.risk, decide(off, action, a).run]).toEqual([raw, "commit", false]);
      }
  });
});
