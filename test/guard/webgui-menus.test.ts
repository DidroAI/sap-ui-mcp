/**
 * SAP-10 / SAP-9 guard inventory: Web GUI menu entries that write and ran under SAP_WRITE=off. The rule "an
 * entry of the transaction's own menus on a screen that only displays navigates" let VF03's
 * "ReleaseToAccounting" (camel case hid "release"), SE24's "Regenerate sections", SCC4's "Include in Request"
 * and SE37's "Reset Modification" run; a submenu was always "only opens", also "Issue Output To" (VF03, VK13),
 * "Background" (SM35), "Generate Version" (SE24), "Delete" (SE41), "Log Off User" (SM04), "Restart After Error"
 * (SM50). Synthetic screens; the entries' texts as SAP shows them.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { assessAction } from "../../src/webgui/assess.js";
import type { MenuEntry } from "../../src/webgui/page.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const DISPLAY = [
  "TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Display Synthetic Invoice 1: Overview"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
].join("\n");
const TOPS: MenuEntry[] = ["Invoice", "Edit", "Goto", "Environment", "System", "Help"].map((text, i) => ({ sid: `wnd[0]/mbar/menu[${i}]`, text, key: "" }));
const entry = (text: string, sid = "wnd[0]/mbar/menu[0]/menu[9]"): MenuEntry => ({ sid, text, key: "" });
/** The entry chosen on the display screen; `children`: it opens a submenu with these entries. */
function judged(text: string, children: string[] = []) {
  const e = entry(text);
  const menus = [...TOPS, e, ...children.map((c, i) => entry(c, `${e.sid}/menu[${i}]`))];
  const action = normalizeAction({ do: "select", id: e.sid });
  const a = assessAction(action, DISPLAY, menus, { language: "EN" });
  return { a, run: decide(off, action, a).run };
}

describe("Web GUI menus: what writes is refused, on a screen that only displays too", () => {
  test("entries whose words write are not excused by the display screen", () => {
    for (const text of ["ReleaseToAccounting", "Regenerate sections", "Include in Request", "Reset Modification", "Restart After Error"]) {
      const { a, run } = judged(text);
      expect([text, a.risk, run]).toEqual([text, "commit", false]);
    }
  });
  test("a submenu named for what each entry does is judged as they are", () => {
    for (const text of ["Issue Output To", "Background", "Generate Version", "Delete", "Restart After Error"]) {
      const { a, run } = judged(text, ["Printer", "Screen"]);
      expect([text, a.risk, run]).toEqual([text, "commit", false]);
    }
    // "Log Off User" ends sessions: refused even with writes on, unless SAP_ALLOW_LOGOFF.
    const { a, run } = judged("Log Off User", ["Local", "Global"]);
    expect([a.closes, run]).toEqual([true, false]);
  });
  test("other submenus and display entries still only open or move (no friction added)", () => {
    for (const text of ["Assign contract", "Jobs", "Block/Delete", "Create (special)", "Header", "Delivery Output"]) expect([text, judged(text, ["A", "B"]).run]).toEqual([text, true]);
    for (const text of ["Header", "Partners", "Accounting Overview"]) expect([text, judged(text).run]).toEqual([text, true]);
  });
});
