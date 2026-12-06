/**
 * The Web Dynpro judge while its screens are not read (SAP-61 stage 1): with SAP_WRITE=off nothing runs but a
 * key that only moves the focus. Pure: no Chrome.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv, unknownEffect } from "../src/core/guard.js";
import { assessWda, wdaView } from "../src/webdynpro/driver.js";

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
      // With writes on, the user's choice: the guard lets it through (the driver itself runs keys only).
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

describe("the skeleton view", () => {
  const facts = { wda: true, app: "/ZTEST/ORDER", config: "/ZTEST/ORDER", title: 'Order "4711"', language: "EN", client: "100", logon: false, popups: ["Confirm"] };
  test("header, main window, popups, and what is not read", () => {
    expect(wdaView(facts, "ZTS (100)").split("\n")).toEqual([
      "WEBDYNPRO /ZTEST/ORDER  SYSTEM ZTS (100)",
      "WINDOW main  \"Order '4711'\"",
      'WINDOW popup1  "Confirm"',
      "NOTE Web Dynpro screens are not read yet: only the app, its title and its popups. sap_screenshot shows the screen. Only keys can be sent (Tab, Shift+Tab and arrows move the focus; any other key may write).",
    ]);
  });
  test("an app it cannot name, the logon page", () => {
    expect(wdaView({ ...facts, app: "", config: "", popups: [] })).toStartWith("WEBDYNPRO ?\n");
    expect(wdaView({ ...facts, logon: true })).toContain("NOTE this is the SAP logon page.");
  });
});
