/**
 * Keys in Web GUI on macOS (GitHub #236, the reporter's comment on 0.8.1: Web GUI in Chrome on macOS, ECC, German
 * logon). Web GUI there takes SAP's Ctrl as the Cmd key: its tooltips say "Cmd S", "Cmd Shift F9", and "Shift F3"
 * with a space. "key Control+F8" on VA21's overview ran but did something else (MM03); "Meta+F8" was refused as
 * having no button. Reproduced on the lab with Chrome emulating macOS (2026-12-19, ECC VA03 order 5000: Control+F8
 * opened MM03, Meta+F8 gave "Document is complete"). Now, when the page says macOS
 * (`data-sap-ls-system-platform="Macintosh"`), SAP's Ctrl is sent as Meta, and Meta+<key> is judged as the
 * Ctrl+<key> it is there: the function decides, so Cmd+S stays a refused Save. Elsewhere Meta keys are judged as
 * before (no button: refused with writes off).
 *
 * The browser part (WebGuiSession.pressKey on synthetic pages, as Web GUI writes the platform for Chrome on a Mac;
 * seen on the lab's ECC and S/4 with Chrome emulating macOS) needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/mac-keys.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { normalizeAction, normalizeKey } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { assessAction as webAssess } from "../../../src/surfaces/webgui/assess.js";
import { webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { controlOfMac, macKey } from "../../../src/surfaces/webgui/keys.js";
import { shortcutText } from "../../../src/surfaces/webgui/labels.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { extractFacts } from "../../../src/surfaces/webgui/page/control.js";
import type { MenuEntry } from "../../../src/surfaces/webgui/page/menus.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const key = (k: string | number): Action => normalizeAction({ do: "key", key: k });

// VA21's overview as Web GUI shows it on macOS (the shortcuts as the lab page wrote them) and elsewhere.
const MAC_BUTTONS = [
  "wnd[0]/tbar[0]/btn[11]  button  Save (Cmd S)",
  "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift F3)",
  "wnd[0]/tbar[1]/btn[5]  button  Display document flow (F5)",
  "wnd[0]/usr/btnBT_STAT  button  Status overview (Cmd F12)",
  "wnd[0]/usr/btnBT_FLOW  button  Document flow (Shift F5)",
  "wnd[0]/usr/btnBT_POST  button  Post goods issue (Cmd Shift F7)",
];
const LINUX_BUTTONS = MAC_BUTTONS.map((l) => l.replace(/\(Cmd S\)/, "(Ctrl+S)").replace(/\(Cmd F12\)/, "(Ctrl+F12)").replace(/\(Cmd Shift F7\)/, "(Ctrl+Shift+F7)").replace(/\(Shift F(\d)\)/, "(Shift+F$1)"));
const view = (buttons: string[]) =>
  ['TRANSACTION VA21  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (800) host', 'WINDOW wnd[0]  "Angebot anlegen: Übersicht"', "wnd[0]/tbar[0]/okcd  command-field", ...buttons].join("\n");
// The menu bar keeps SAP's names on macOS too: "CTRL_F8" (seen on the lab page).
const MENUS: MenuEntry[] = [
  { sid: "wnd[0]/mbar/menu[1]", text: "Bearbeiten", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[12]", text: "Unvollständigkeitsprotokoll", key: "CTRL_F8" },
];
const onMac = (a: Action) => webAssess(a, view(MAC_BUTTONS), MENUS, { language: "DE", mac: true });
const onLinux = (a: Action) => webAssess(a, view(LINUX_BUTTONS), MENUS, { language: "DE" });

describe("#236 (1): keys in Web GUI on macOS", () => {
  test("Meta+F8 is the incompletion log, as Control+F8 is: both run with writes off", () => {
    for (const k of ["Meta+F8", "Control+F8", "Cmd+F8", "Cmd F8"]) {
      const a = onMac(key(k));
      expect([k, a.reason]).toEqual([k, expect.not.stringContaining("no button")]);
      expect([k, decide(off, key(k), a)]).toEqual([k, { run: true }]);
    }
  });

  test("Meta+S and Cmd+S are Save on macOS: refused with writes off, as Control+S", () => {
    for (const k of ["Meta+S", "Meta+s", "Cmd+S", "Control+S", 11]) {
      const v = decide(off, key(k), onMac(key(k)));
      expect([k, v.run]).toEqual([k, false]);
      expect([k, "refused" in v ? v.refused : ""]).toEqual([k, expect.stringContaining("Save")]);
    }
  });

  test("a write behind a Cmd shortcut is found by its key and refused, with Control or Meta", () => {
    for (const k of ["Control+Shift+F7", "Shift+Meta+F7", "Meta+Shift+F7", 43]) expect([k, decide(off, key(k), onMac(key(k))).run]).toEqual([k, false]);
    for (const k of ["Control+Shift+F7", 43]) expect([k, decide(off, key(k), onLinux(key(k))).run]).toEqual([k, false]);
  });

  test("buttons with macOS shortcuts are found by their key: Cmd F12, Shift F5", () => {
    // Without the buttons these keys have nothing on the screen: refused as unknown with writes off.
    const bare = (a: Action) => webAssess(a, view([]), MENUS, { language: "DE", mac: true });
    for (const k of ["Control+F12", "Meta+F12", "Shift+F5"]) {
      expect([k, decide(off, key(k), bare(key(k))).run]).toEqual([k, false]);
      expect([k, decide(off, key(k), onMac(key(k)))]).toEqual([k, { run: true }]);
    }
  });

  test("off macOS a Meta key keeps its old verdict: no button, refused with writes off", () => {
    for (const k of ["Meta+F8", "Meta+S", "Meta+F12"]) {
      const v = decide(off, key(k), onLinux(key(k)));
      expect([k, v.run]).toEqual([k, false]);
    }
    expect(onLinux(key("Meta+F8")).reason).toContain("has no button or menu entry");
    // Control+F8 is still the incompletion log there.
    expect(decide(off, key("Control+F8"), onLinux(key("Control+F8")))).toEqual({ run: true });
  });

  test("the key names macOS writes are taken as keys", () => {
    expect(normalizeKey("Cmd F12")).toBe("Meta+F12");
    expect(normalizeKey("Shift F3")).toBe("Shift+F3");
    expect(normalizeKey("Cmd Shift F9")).toBe("Shift+Meta+F9");
    expect(normalizeKey("Status overview (Cmd F12)")).toBe("Meta+F12");
    expect(normalizeKey("Page Down")).toBe("PageDown");
    expect(normalizeKey("Save Order")).toBeUndefined();
    expect(normalizeKey("Control+S")).toBe("Control+s");
  });

  test("the shortcut of a tooltip as macOS writes it", () => {
    expect(shortcutText("Status overview (Cmd F12)")).toBe("Cmd+F12");
    expect(shortcutText("Exit (Shift F3)")).toBe("Shift+F3");
    expect(shortcutText("Check  (Cmd Shift F9)")).toBe("Cmd+Shift+F9");
    expect(shortcutText("Save (Ctrl+S)")).toBe("Ctrl+S");
    expect(shortcutText("Next page (Page Down)")).toBe("PageDown");
    expect(shortcutText("Type (A)")).toBeUndefined();
  });

  test("what is sent on macOS, and how a Meta key is read there", () => {
    expect(macKey("Control+F8")).toBe("Meta+F8");
    expect(macKey("Control+Shift+F2")).toBe("Meta+Shift+F2");
    expect(macKey("Control+s")).toBe("Meta+s");
    expect(macKey("Shift+F3")).toBe("Shift+F3");
    expect(macKey("Meta+F8")).toBe("Meta+F8");
    expect(controlOfMac("Meta+F8")).toBe("Control+F8");
    expect(controlOfMac("Shift+Meta+F2")).toBe("Control+Shift+F2");
    expect(controlOfMac("Meta+s")).toBe("Control+s");
    expect(controlOfMac(8)).toBe(8);
    expect(controlOfMac("Shift+F3")).toBe("Shift+F3");
  });

  test("a refused write names the key as the user presses it: Cmd on macOS, Ctrl elsewhere", () => {
    const step = (v: ReturnType<typeof decide>) => ("refused" in v ? v.refused : "");
    // Before: '"Save" (Ctrl+S)' on macOS too, where the Ctrl key does something else (Ctrl+F8 opened MM03).
    for (const k of [11, "Meta+S", "Cmd+S", "Control+S"]) {
      const v = step(decide(off, key(k), onMac(key(k))));
      expect([k, v]).toEqual([k, expect.stringContaining('press "Save" (Cmd+S)')]);
      expect([k, v]).toEqual([k, expect.not.stringContaining("Ctrl")]);
    }
    // The button's label holds its key already, as macOS writes it: said once, with no Ctrl.
    for (const k of [43, "Meta+Shift+F7", "Control+Shift+F7"]) {
      const v = step(decide(off, key(k), onMac(key(k))));
      expect([k, v]).toEqual([k, expect.stringContaining('in their own SAP and press "Post goods issue (Cmd Shift F7)".')]);
      expect([k, v]).toEqual([k, expect.not.stringContaining("Ctrl")]);
    }
    expect(step(decide(off, key(11), onLinux(key(11))))).toContain('press "Save" (Ctrl+S)');
    expect(step(decide(off, key("Control+S"), onLinux(key("Control+S"))))).toContain('press "Save" (Ctrl+S)');
    expect(step(decide(off, key(43), onLinux(key(43))))).toContain('press "Post goods issue (Ctrl+Shift+F7)"');
    // Text only: the verdicts are those of the same keys without the mark.
    for (const k of [11, "Meta+S", 43, "Meta+F8", "Meta+F12"]) {
      const a = onMac(key(k));
      expect(a.mac).toBe(true);
      const { mac: _mac, ...unmarked } = a;
      expect([k, decide(off, key(k), unmarked).run]).toEqual([k, decide(off, key(k), a).run]);
    }
    expect(onLinux(key(11)).mac).toBeUndefined();
  });
});

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("Web GUI on macOS: SAP's Ctrl is sent as Cmd", () => {
  let context: BrowserContext;
  let page: Page;
  const got = () => page.evaluate(() => (window as unknown as { got: string[] }).got.splice(0));

  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => {
      const platform = new URL(r.request().url()).pathname === "/mac" ? "Macintosh" : "Linux";
      const body = `<!doctype html><html data-sap-ls-system-platform="${platform}"><input id="i"><script>window.got = []; document.addEventListener("keydown", (e) => { if (!/^(Control|Meta|Shift)$/.test(e.key)) { window.got.push((e.ctrlKey ? "Ctrl+" : "") + (e.metaKey ? "Meta+" : "") + (e.shiftKey ? "Shift+" : "") + e.key); e.preventDefault(); } });</script></html>`;
      return r.fulfill({ contentType: "text/html", body });
    });
  });
  afterAll(async () => {
    await context?.close();
  });

  test("on a macOS page Control+F8 goes out as Meta+F8, and the facts say macOS", async () => {
    await page.goto("https://host.test/mac");
    await page.click("#i");
    const session = webguiSessionOf(page.mainFrame());
    expect(await session.pressKey("Control+F8")).toBe("Meta+F8");
    expect(await session.pressKey("Control+Shift+F2")).toBe("Meta+Shift+F2");
    expect(await session.pressKey("Shift+F3")).toBe("Shift+F3");
    expect(await got()).toEqual(["Meta+F8", "Meta+Shift+F2", "Shift+F3"]);
    expect((await page.evaluate(extractFacts)).mac).toBe(true);
  });

  test("elsewhere Control+F8 goes out as it is", async () => {
    await page.goto("https://host.test/linux");
    await page.click("#i");
    const session = webguiSessionOf(page.mainFrame());
    expect(await session.pressKey("Control+F8")).toBe("Control+F8");
    expect(await got()).toEqual(["Ctrl+F8"]);
    expect((await page.evaluate(extractFacts)).mac).toBeUndefined();
  });
});
