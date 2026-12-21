/**
 * GitHub #236, the reporter's comment on 0.8.1 (Web GUI in Chrome on macOS, ECC, German logon):
 *
 * 1. Keys on macOS. Web GUI there takes SAP's Ctrl as the Cmd key: its tooltips say "Cmd S", "Cmd Shift F9", and
 *    "Shift F3" with a space. "key Control+F8" on VA21's overview ran but did something else (MM03); "Meta+F8" was
 *    refused as having no button. Reproduced on the lab with Chrome emulating macOS (2026-12-19, ECC VA03 order
 *    5000: Control+F8 opened MM03, Meta+F8 gave "Document is complete"). Now, when the page says macOS
 *    (`data-sap-ls-system-platform="Macintosh"`), SAP's Ctrl is sent as Meta, and Meta+<key> is judged as the
 *    Ctrl+<key> it is there: the function decides, so Cmd+S stays a refused Save. Elsewhere Meta keys are judged
 *    as before (no button: refused with writes off).
 * 2. okcode UER1 ran and only switched VA21's overview to the tab "Verkauf" (Sales); the answer did not name the
 *    menu entry. SAP-211 had assumed UER1 was Edit > Incompletion log. Reproduced on the lab (VA03 overview: UER1
 *    opened the tab "Sales"). Now no code's meaning is assumed: a code alone inside a transaction is named only when
 *    the screen ties it to something (DIAG traffic carries the codes of tabs and push buttons); Web GUI and SAP GUI
 *    scripting show no codes, so with writes off it stays refused there. After a code runs, the answer says what
 *    SAP did, from the screen (another screen, a popup, a tab, the status bar, or nothing).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction, normalizeKey } from "../../src/core/action.js";
import { codeOutcome } from "../../src/core/code-outcome.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assess } from "../../src/sapgui/assess.js";
import { assessDiag } from "../../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { controlOfMac, macKey } from "../../src/webgui/keys.js";
import { shortcutText } from "../../src/webgui/labels.js";
import type { MenuEntry } from "../../src/webgui/page.js";
import { screen } from "../sapgui/fixtures.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const allowOn = policyFromEnv({ SAP_ALLOW_TCODES: "VA21", SAP_WRITE: "on" });
const key = (k: string | number): Action => normalizeAction({ do: "key", key: k });
const okcode = (value: string): Action => normalizeAction({ do: "okcode", value });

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

// ---- (2) okcode with a function code ----------------------------------------------------------------------------

const webOk = (value: string) => webAssess(okcode(value), view(LINUX_BUTTONS), MENUS, { language: "DE" });
const guiOk = (value: string) => assess({ ...screen("va03"), program: "SAPMV45A", transaction: "VA21", language: "DE" }, okcode(value));

type Tab = { text: string; fcode: string };
type Btn = { text: string; fcode: string };
const diag = (tabs: Tab[], buttons: Btn[] = []): DiagScreen =>
  ({
    mode: 0,
    step: 1,
    session: { language: "D", tcode: "VA21" },
    windows: [
      {
        index: 0,
        modal: false,
        title: "Angebot anlegen: Übersicht",
        program: "SAPMV45A",
        dynpro: "4001",
        guiStatus: "",
        guiStatusProgram: "",
        size: { rows: 17, cols: 124 },
        menus: [],
        toolbar: [],
        keys: [],
        elements: buttons.map((b, i) => ({ kind: "button", name: `BT_${i}`, text: b.text, rows: 1, row: 3, col: 2 + i * 10, width: 8, input: true, fcode: b.fcode })),
        tabstrips: tabs.length ? [{ name: "TAXI_TABSTRIP_OVERVIEW", row: 5, col: 1, rows: 10, cols: 120, path: [], tabs: tabs.map((t, i) => ({ id: `T\\0${i + 1}`, name: "", text: t.text, fcode: t.fcode, active: i === 1, index: i, row: 5, col: 2 + i * 12 })) }] : [],
        tables: [],
        controls: [],
        containers: [],
      } as unknown as DiagWindow,
    ],
  }) as DiagScreen;
const OVERVIEW_TABS: Tab[] = [
  { text: "Verkauf", fcode: "UER1" },
  { text: "Positionsübersicht", fcode: "UER2" },
];

describe("#236 (2): okcode with a function code says only what the screen says", () => {
  test("Web GUI and SAP GUI: UER1 in a sales document is not taken for the incompletion log; refused with writes off", () => {
    for (const [surface, a] of [
      ["webgui", webOk("UER1")],
      ["sapgui", guiOk("UER1")],
    ] as [string, Assessment][]) {
      expect([surface, a.reason]).toEqual([surface, expect.not.stringContaining("Unvollständigkeitsprotokoll")]);
      expect([surface, a.reason]).toEqual([surface, expect.not.stringContaining("Incompletion")]);
      const v = decide(off, okcode("UER1"), a);
      expect([surface, v.run]).toEqual([surface, false]);
      expect([surface, "refused" in v ? v.refused : ""]).toEqual([surface, expect.stringContaining("nothing was sent: okcode UER1 is a function code of this screen")]);
      // With writes on it runs, and SAP_ALLOW_TCODES does not judge it as a transaction (SAP-211).
      expect([surface, decide(allowOn, okcode("UER1"), a)]).toEqual([surface, { run: true }]);
    }
  });

  test("the menu entry the refusal points to runs with writes off", () => {
    const entry = normalizeAction({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[12]" });
    expect(decide(off, entry, webAssess(entry, view(LINUX_BUTTONS), MENUS, { language: "DE" }))).toEqual({ run: true });
  });

  test("DIAG: a code the screen gives a tab is that tab, and runs with writes off", () => {
    const a = assessDiag(diag(OVERVIEW_TABS), okcode("UER1"));
    expect(a.reason).toContain('the tab "Verkauf"');
    expect(decide(off, okcode("UER1"), a)).toEqual({ run: true });
    expect(decide(allowOn, okcode("uer1"), assessDiag(diag(OVERVIEW_TABS), okcode("uer1")))).toEqual({ run: true });
  });

  test("DIAG: a code no tab or button of the screen carries stays refused with writes off", () => {
    for (const s of [diag([]), diag(OVERVIEW_TABS)]) {
      const code = s.windows[0]?.tabstrips.length ? "UER9" : "UER1";
      const v = decide(off, okcode(code), assessDiag(s, okcode(code)));
      expect([code, v.run]).toEqual([code, false]);
    }
  });

  test("DIAG: a code the screen gives a push button is judged as that button: a write stays refused", () => {
    const s = diag(OVERVIEW_TABS, [
      { text: "Buchen", fcode: "ZPST" },
      { text: "Anzeigen", fcode: "ZDSP" },
    ]);
    const post = assessDiag(s, okcode("ZPST"));
    expect(post.reason).toContain("Buchen");
    expect(decide(off, okcode("ZPST"), post).run).toBe(false);
    const show = assessDiag(s, okcode("ZDSP"));
    expect(show.reason).toContain("Anzeigen");
    expect(decide(off, okcode("ZDSP"), show)).toEqual({ run: true });
  });
});

describe("#236 (2): the answer says what a function code did", () => {
  const before = [
    "TRANSACTION VA21  PROGRAM SAPMV45A  SCREEN 4001",
    'WINDOW wnd[0]  "Angebot anlegen: Übersicht"',
    "tabsTAXI_TABSTRIP_OVERVIEW  tabs  Verkauf {tabpT\\01}, Positionsübersicht {tabpT\\02} (selected), Positionsdetail {tabpT\\03}",
  ].join("\n");

  test("another tab", () => {
    const after = before.replace(" {tabpT\\02} (selected)", " {tabpT\\02}").replace("Verkauf {tabpT\\01}", "Verkauf {tabpT\\01} (selected)");
    expect(codeOutcome("okcode UER1", before, after)).toBe('(okcode UER1 is a function code of this screen. What it did here: SAP switched to the tab "Verkauf".)');
  });

  test("another tab, one tab a line (SAP GUI's view)", () => {
    const b = ["TRANSACTION VA21  PROGRAM SAPMV45A  SCREEN 4001", 'WINDOW wnd[0]  "x"', "wnd[0]/usr/tabsT/tabpT\\01  tab  Verkauf", "wnd[0]/usr/tabsT/tabpT\\02  tab  Positionsübersicht (selected)"].join("\n");
    const a = ["TRANSACTION VA21  PROGRAM SAPMV45A  SCREEN 4001", 'WINDOW wnd[0]  "x"', "wnd[0]/usr/tabsT/tabpT\\01  tab  Verkauf (selected)", "wnd[0]/usr/tabsT/tabpT\\02  tab  Positionsübersicht"].join("\n");
    expect(codeOutcome("okcode UER1", b, a)).toContain('SAP switched to the tab "Verkauf"');
  });

  test("another screen, a popup, a message, nothing", () => {
    const mm03 = ["TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 4000", 'WINDOW wnd[0]  "Material M-17 anzeigen"'].join("\n");
    expect(codeOutcome("okcode UER1", before, mm03)).toContain('SAP went to another screen, "Material M-17 anzeigen"');
    expect(codeOutcome("okcode UER1", before, `${before}\nWINDOW wnd[1]  "Unvollständigkeit"`)).toContain('SAP opened the popup "Unvollständigkeit"');
    expect(codeOutcome("okcode UER1", before, `${before}\nsbar  status  S: Beleg ist vollständig`)).toBe('(okcode UER1 is a function code of this screen. What it did here: the status bar says "S: Beleg ist vollständig".)');
    expect(codeOutcome("okcode UER1", before, before)).toContain("the screen is as it was");
    expect(codeOutcome("okcode UER1", "", before)).toBe("");
  });

  test("a long tab strip line is read in linear time", () => {
    const long = `tabsX  tabs  ${", + {{".repeat(50_000)}`;
    const t = performance.now();
    expect(codeOutcome("okcode UER1", `${before}\n${long}`, `${before}\n${long}x`)).toContain("the screen is as it was");
    expect(performance.now() - t).toBeLessThan(1000);
  });
});
