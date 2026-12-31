import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeAction, writtenWdaNameOf } from "../../src/guard/action.js";
import { asJudged, CONFIRM_REMOVED, commandFieldRefusal, currentTcode, decide, isCommandField, leavesTransaction, mayDestroy, okcodeKind, orAppOf, policyFromEnv, sessionRefusal, systemAllowed, tcodeOf } from "../../src/guard/guard.js";
import { userSees } from "../../src/mcp/server.js";
import { sapWindowHeadless } from "../../src/surfaces/browser/chrome.js";
import { writeRule } from "../../src/mcp/texts.js";

describe("guard", () => {
  test("writes run by default (on); an empty setting is unset", () => {
    for (const env of [{}, { SAP_WRITE: "" }, { SAP_WRITE: " " }, { SAP_WRITE: "ON" }]) {
      const p = policyFromEnv(env);
      expect(p.write).toBe("on");
      expect(p.confirmRemoved).toBeUndefined();
      expect(decide(p, { do: "key", key: 11 }, { risk: "commit", reason: "Save" })).toEqual({ run: true });
      expect(decide(p, { do: "set", id: "x", value: "1" }, { risk: "navigate", reason: "" })).toEqual({ run: true });
    }
  });
  test("confirm was removed: read as off, never as on, and each write refusal says so", () => {
    for (const env of [{ SAP_WRITE: "confirm" }, { SAP_WRITE: " Confirm " }]) {
      const p = policyFromEnv(env);
      expect(p.write).toBe("off");
      expect(p.confirmRemoved).toBe(true);
      const refused = (v: ReturnType<typeof decide>) => (v.run ? "(ran)" : v.refused);
      const first = refused(decide(p, { do: "key", key: 11 }, { risk: "commit", reason: "Save" }));
      expect(first).toContain("writes are off");
      expect(first).toContain(CONFIRM_REMOVED);
      // The short second refusal says it too, and so does one for an action the server could not judge.
      expect(refused(decide(p, { do: "key", key: 11 }, { risk: "commit", reason: "Save" }, true))).toContain(CONFIRM_REMOVED);
      expect(refused(decide(p, { do: "key", key: 5 }, { risk: "commit", reason: "key 5 has no button, so what it does is unknown" }))).toContain(CONFIRM_REMOVED);
      expect(decide(p, { do: "set", id: "x", value: "1" }, { risk: "navigate", reason: "" })).toEqual({ run: true });
    }
    expect(policyFromEnv({ SAP_WRITE: "off" }).confirmRemoved).toBeUndefined();
  });
  test("a write setting other than on or off is an error that names both", () => {
    for (const w of ["yes", "ask", "true"]) expect(() => policyFromEnv({ SAP_WRITE: w })).toThrow(`SAP_WRITE must be on or off (got "${w}")`);
  });
  test("off is read-only: every write refused, navigation runs", () => {
    const p = policyFromEnv({ SAP_WRITE: "off" });
    expect(decide(p, { do: "key", key: 11 }, { risk: "commit", reason: "Save" })).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
    expect(decide(p, { do: "set", id: "x", value: "1" }, { risk: "navigate", reason: "" })).toEqual({ run: true });
  });
  test("mayDestroy (the destructiveHint): when a write or a log off can run, as by default", () => {
    expect(mayDestroy(policyFromEnv({}))).toBe(true);
    expect(mayDestroy(policyFromEnv({ SAP_WRITE: "confirm" }))).toBe(false);
    expect(mayDestroy(policyFromEnv({ SAP_WRITE: "off" }))).toBe(false);
    expect(mayDestroy(policyFromEnv({ SAP_WRITE: "on" }))).toBe(true);
    expect(mayDestroy(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_LOGOFF: "on" }))).toBe(true);
    expect(mayDestroy(policyFromEnv({ SAP_ALLOW_LOGOFF: "on" }))).toBe(true);
  });
  test("okcode transactions follow allow and block lists", () => {
    expect(tcodeOf({ do: "okcode", value: "/nva01" })).toBe("VA01");
    expect(tcodeOf({ do: "okcode", value: "/11" })).toBeUndefined();
    const p = policyFromEnv({ SAP_BLOCK_TCODES: "SE38,SM30" });
    expect(decide(p, { do: "okcode", value: "/nSE38" }, { risk: "navigate", reason: "" })).toMatchObject({ run: false });
  });
  test("system allow list with client", () => {
    const p = policyFromEnv({ SAP_ALLOW_SYSTEMS: "ABA/800" });
    expect(systemAllowed(p, { id: "1", surface: "webgui", where: "", system: "ABA", client: "800" })).toBe(true);
    expect(systemAllowed(p, { id: "1", surface: "webgui", where: "", system: "ABA", client: "100" })).toBe(false);
    expect(systemAllowed(p, { id: "1", surface: "webgui", where: "" })).toBe(false);
  });
});

describe("okcodes", () => {
  test("every way to open a transaction is read", () => {
    for (const [v, t] of [
      ["/nVA01", "VA01"],
      ["/oVA01", "VA01"],
      ["/OVA01", "VA01"],
      ["/*VA01", "VA01"],
      ["/*va01 VBAK-AUART=OR;", "VA01"],
      ["/n va01", "VA01"],
      ["  /nSE38  ", "SE38"],
      ["/n/SAPAPO/SDP94", "/SAPAPO/SDP94"],
      ["SE38", "SE38"],
      // Up to the first character no transaction has; "*" (SAP's start with parameters) and stacked starts.
      ["/nSE38;foo", "SE38"],
      ["SE38;X", "SE38"],
      ["*SE38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT", "SE38"],
      ["/n*SE38 RS38M-PROGRAMM=Z", "SE38"],
      ["/o * se38", "SE38"],
      ["/nShell-startGUI~1?sap-ui2-tcode=SE38", "SHELL-STARTGUI"],
      // A namespace without "/n" is judged as the transaction too.
      ["/SAPAPO/SDP94", "/SAPAPO/SDP94"],
    ] as const)
      expect([v, tcodeOf({ do: "okcode", value: v })]).toEqual([v, t]);
  });
  test("closing sessions is not a transaction", () => {
    for (const v of ["/nex", "/nEND", "/NEX", "/i", "/i3", "/I", "/nex x", "/n ex x", "/nend;x", "/i 1", "/i1 x", "/n/i"]) {
      expect([v, okcodeKind(v)]).toEqual([v, { kind: "close" }]);
      expect(tcodeOf({ do: "okcode", value: v })).toBeUndefined();
    }
    // Lists do not refuse them: the surface's rules decide.
    const p = policyFromEnv({ SAP_ALLOW_TCODES: "VA03" });
    expect(decide(p, { do: "okcode", value: "/nex" }, { risk: "navigate", reason: "" })).toEqual({ run: true });
  });
  test("commands that open nothing", () => {
    for (const v of ["/n", "/o", "/11", "/00", "/h", "=SAVE", "%pc", "", "11", "P+", "P--", "/n/h"]) expect([v, okcodeKind(v).kind]).toEqual([v, "other"]);
    expect(okcodeKind(11).kind).toBe("other");
  });
  test("the lists apply to /* and /o and to namespaced transactions", () => {
    const p = policyFromEnv({ SAP_BLOCK_TCODES: "SE38,/SAPAPO/SDP94" });
    for (const v of ["/*SE38", "/oSE38", "/ose38", "/n/sapapo/sdp94"])
      expect([v, decide(p, { do: "okcode", value: v }, { risk: "navigate", reason: "" })]).toEqual([v, { run: false, refused: expect.stringContaining("blocked") }]);
    const allow = policyFromEnv({ SAP_ALLOW_TCODES: "VA03" });
    expect(decide(allow, { do: "okcode", value: "/*VA01" }, { risk: "navigate", reason: "" })).toMatchObject({ run: false });
    expect(decide(allow, { do: "okcode", value: "/*VA03" }, { risk: "navigate", reason: "" })).toEqual({ run: true });
  });
});

describe("a Fiori app sent as an okcode meets the lists (review, 2026-11-24)", () => {
  test("the intent is read as open reads it", () => {
    for (const [v, t] of [
      ["#SalesOrder-manage", "SALESORDER-MANAGE"],
      ["/n#SalesOrder-manage", "SALESORDER-MANAGE"],
      ["/N #SalesOrder-manage?sap-ui-tech-hint=GUI", "SALESORDER-MANAGE"],
      ["/nSalesOrder-manage", "SALESORDER-MANAGE"],
      ["/nVA01?x=1", "VA01"],
      ["/nVA01&x", "VA01"],
    ] as const)
      expect([v, tcodeOf({ do: "okcode", value: v })]).toEqual([v, t]);
  });
  test("the block list refuses it, and the allow list must name it", () => {
    const block = policyFromEnv({ SAP_BLOCK_TCODES: "SalesOrder-manage,VA01" });
    for (const v of ["#SalesOrder-manage", "/n#SalesOrder-manage", "/nVA01?x=1"])
      expect([v, decide(block, { do: "okcode", value: v }, { risk: "navigate", reason: "" })]).toEqual([v, { run: false, refused: expect.stringContaining("blocked") }]);
    const allow = policyFromEnv({ SAP_ALLOW_TCODES: "VA03" });
    expect(decide(allow, { do: "okcode", value: "/n#SalesOrder-manage" }, { risk: "navigate", reason: "" })).toMatchObject({ run: false });
  });
});

describe("list settings are checked (review, 2026-11-24)", () => {
  test("a mistyped entry is an error, not a list that matches nothing", () => {
    expect(() => policyFromEnv({ SAP_BLOCK_TCODES: "SE*" })).toThrow(/SAP_BLOCK_TCODES: "SE\*" is not a transaction code/);
    expect(() => policyFromEnv({ SAP_BLOCK_TCODES: "SE38,/nSM30" })).toThrow(/"\/NSM30"/);
    expect(() => policyFromEnv({ SAP_ALLOW_SYSTEMS: "ABA:800" })).toThrow(/SAP_ALLOW_SYSTEMS/);
  });
  test("transactions, namespaced ones, Fiori apps and systems pass", () => {
    const p = policyFromEnv({ SAP_BLOCK_TCODES: "se38 /SAPAPO/SDP94 S_ALR_87012357 #SalesOrder-manage", SAP_ALLOW_SYSTEMS: "ABA/800, S4H" });
    expect(p.blockTcodes).toEqual(["SE38", "/SAPAPO/SDP94", "S_ALR_87012357", "SALESORDER-MANAGE"]);
    expect(p.allowSystems).toEqual(["ABA/800", "S4H"]);
  });
});

describe("the command field", () => {
  test("is recognised in every spelling", () => {
    for (const id of ["okcd", "wnd[0]/tbar[0]/okcd", "tbar[0]/okcd", "/app/con[0]/ses[0]/wnd[0]/tbar[0]/okcd", "wnd[1]/tbar[0]/okcd", " OKCD ", "#ToolbarOkCode", "ToolbarOkCode", "okcode"])
      expect([id, isCommandField(id)]).toEqual([id, true]);
    for (const id of ["ctxtVBAK-AUART", "wnd[0]/usr/txtOKCD_TEXT", "btn[8]", "", undefined, 3]) expect([id, isCommandField(id)]).toEqual([id, false]);
  });
  test("set, focus, dblclick and the rest are refused there; okcode is the way", () => {
    const p = policyFromEnv({ SAP_WRITE: "on" });
    for (const verb of ["set", "focus", "dblclick", "press", "click", "combo", "f4", "select"]) {
      const a = normalizeAction({ do: verb, id: "wnd[0]/tbar[0]/okcd", value: "SE38" });
      expect(commandFieldRefusal(a)).toContain('{"do":"okcode"');
      expect(decide(p, a, { risk: "navigate", reason: "" })).toMatchObject({ run: false, refused: expect.stringContaining("command field") });
    }
    expect(commandFieldRefusal(normalizeAction({ do: "okcode", value: "/nVA03" }))).toBeUndefined();
    expect(commandFieldRefusal(normalizeAction({ do: "set", id: "ctxtVBAK-AUART", value: "OR" }))).toBeUndefined();
    // A line break does not hide the id.
    expect(commandFieldRefusal(normalizeAction({ do: "set", id: "okcd\n", value: "x" }))).toBeDefined();
  });
});

describe("the transaction a session is in", () => {
  test("is read as the lists spell it", () => {
    expect(currentTcode({ transaction: "VA01 (start)" })).toBe("VA01");
    expect(currentTcode({ transaction: "se38" })).toBe("SE38");
    expect(currentTcode({})).toBeUndefined();
  });
  test("block list, allow list, and the start screens", () => {
    const block = policyFromEnv({ SAP_BLOCK_TCODES: "SE38" });
    expect(sessionRefusal(block, { transaction: "SE38" })).toContain("blocked");
    expect(sessionRefusal(block, { transaction: "VA03" })).toBeUndefined();
    const allow = policyFromEnv({ SAP_ALLOW_TCODES: "VA03" });
    expect(sessionRefusal(allow, { transaction: "MM03" })).toContain("SAP_ALLOW_TCODES");
    expect(sessionRefusal(allow, { transaction: "VA03" })).toBeUndefined();
    expect(sessionRefusal(allow, { transaction: "SESSION_MANAGER" })).toBeUndefined();
    expect(sessionRefusal(allow, {})).toBeUndefined();
    // A start screen can still be blocked by name.
    expect(sessionRefusal(policyFromEnv({ SAP_BLOCK_TCODES: "SMEN" }), { transaction: "SMEN" })).toContain("blocked");
  });
  test("a launchpad tab: its app and the transaction its Web GUI app runs are both checked (review F8)", () => {
    const block = policyFromEnv({ SAP_BLOCK_TCODES: "SE38" });
    expect(sessionRefusal(block, { transaction: "Shell-startGUI", gui: "SE38" })).toBe("transaction SE38 (run by the Web GUI app in this launchpad tab) is blocked (SAP_BLOCK_TCODES)");
    expect(sessionRefusal(block, { transaction: "Shell-startGUI", gui: "se38 (start)" })).toContain("blocked");
    expect(sessionRefusal(block, { transaction: "Shell-startGUI", gui: "VA03" })).toBeUndefined();
    // A list that names the intent still catches the tab, whatever runs inside it.
    expect(sessionRefusal(policyFromEnv({ SAP_BLOCK_TCODES: "Shell-startGUI" }), { transaction: "Shell-startGUI", gui: "VA03" })).toBe("transaction SHELL-STARTGUI is blocked (SAP_BLOCK_TCODES)");
    const allow = policyFromEnv({ SAP_ALLOW_TCODES: "Shell-startGUI,VA03" });
    expect(sessionRefusal(allow, { transaction: "Shell-startGUI", gui: "VA03" })).toBeUndefined();
    expect(sessionRefusal(allow, { transaction: "Shell-startGUI", gui: "SE38" })).toBe("transaction SE38 (run by the Web GUI app in this launchpad tab) is not in SAP_ALLOW_TCODES");
    expect(sessionRefusal(allow, { transaction: "Shell-startGUI", gui: "SESSION_MANAGER" })).toBeUndefined();
    expect(sessionRefusal(policyFromEnv({ SAP_ALLOW_TCODES: "VA03" }), { transaction: "Shell-startGUI", gui: "VA03" })).toContain("SHELL-STARTGUI is not in SAP_ALLOW_TCODES");
  });
  test("a launchpad tab: the app of a Web Dynpro frame in it is checked too (SAP-61)", () => {
    const block = policyFromEnv({ SAP_BLOCK_TCODES: "/ZTEST/ORDER" });
    expect(sessionRefusal(block, { transaction: "Shell-startWDA", wda: "/ztest/order" })).toBe("transaction /ZTEST/ORDER (the Web Dynpro app in this launchpad tab) is blocked (SAP_BLOCK_TCODES)");
    expect(sessionRefusal(block, { transaction: "Shell-startWDA", wda: "/ZTEST/OTHER" })).toBeUndefined();
    const allow = policyFromEnv({ SAP_ALLOW_TCODES: "Shell-startWDA,/ZTEST/OTHER" });
    expect(sessionRefusal(allow, { transaction: "Shell-startWDA", wda: "/ZTEST/ORDER" })).toBe("transaction /ZTEST/ORDER (the Web Dynpro app in this launchpad tab) is not in SAP_ALLOW_TCODES");
    expect(sessionRefusal(allow, { transaction: "Shell-startWDA", wda: "/ZTEST/OTHER" })).toBeUndefined();
  });
  test("what leaves a transaction", () => {
    const p = policyFromEnv({ SAP_BLOCK_TCODES: "SE38" });
    expect(leavesTransaction(p, { do: "okcode", value: "/n" })).toBe(true);
    expect(leavesTransaction(p, { do: "okcode", value: "/nVA03" })).toBe(true);
    expect(leavesTransaction(p, { do: "okcode", value: "/nex" })).toBe(true);
    expect(leavesTransaction(p, { do: "okcode", value: "/nSE38" })).toBe(false);
    expect(leavesTransaction(p, { do: "okcode", value: "/nSE38;x" })).toBe(false);
    expect(leavesTransaction(p, { do: "okcode", value: "/n*SE38 RS38M-PROGRAMM=Z" })).toBe(false);
    expect(leavesTransaction(p, { do: "okcode", value: "/nShell-startGUI?sap-ui2-tcode=SE38" })).toBe(false);
    expect(leavesTransaction(p, { do: "okcode", value: "/oVA03" })).toBe(false);
    expect(leavesTransaction(p, { do: "okcode", value: "=SAVE" })).toBe(false);
    expect(leavesTransaction(p, { do: "key", key: 3 })).toBe(false);
  });
});

describe("a second write refusal in a session is one line", () => {
  test("the first says it all; the next one the rule only (live 2026-11-23: 600 characters each time)", () => {
    const policy = policyFromEnv({ SAP_WRITE: "off" });
    const action = normalizeAction({ do: "key", key: 11 });
    const assessment = { risk: "commit" as const, reason: "key 11 is Save" };
    const first = decide(policy, action, assessment);
    const again = decide(policy, action, assessment, true);
    if (first.run || !("refused" in first) || again.run || !("refused" in again)) throw new Error("not refused");
    expect(first.refused).toContain("Only the user can allow writes (SAP_WRITE=on).");
    expect(first.refused).not.toContain("SAP_WRITE=confirm");
    expect(again.refused).toContain("Preserve pre-existing edits");
    expect(again.refused).toContain("Discard only your own disposable input (/n)");
    expect(again.refused).toContain("If unsure, stay and ask");
    expect(again.refused.length).toBeLessThan(first.refused.length / 2);
  });
});

describe("a refusal on Fiori gives Fiori's way out", () => {
  test("Discard Draft, Back or #Shell-home; no okcode, no F3 (live 2026-11-23 #30)", () => {
    const policy = policyFromEnv({ SAP_WRITE: "off" });
    const action = normalizeAction({ do: "press", id: "edit" });
    const assessment = { risk: "commit" as const, reason: 'objectpageheaderactionbutton "Edit": creates a draft on the server' };
    for (const again of [false, true]) {
      const v = decide(policy, action, assessment, again, true);
      if (v.run || !("refused" in v)) throw new Error("not refused");
      expect(v.refused).toContain("Preserve pre-existing");
      expect(v.refused).toContain("Discard Draft");
      expect(v.refused).toContain("#Shell-home");
      expect(v.refused).not.toContain("okcode");
      expect(v.refused).not.toContain("F3");
    }
  });
});

describe("writes off, the agent prepares and the user saves (2026-12-05)", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const on = policyFromEnv({ SAP_WRITE: "on" });
  const save = { do: "key", key: 11 } as const;
  const commit = { risk: "commit", reason: "key 11: Save (Ctrl+S)" } as const;
  const refusedText = (v: ReturnType<typeof decide>) => (v.run ? "" : v.refused);

  test("a visible session: the write still does not run, and it is left for the user", () => {
    for (const fiori of [false, true])
      for (const again of [false, true]) {
        const v = decide(off, save, commit, again, fiori, fiori ? "tab" : "window");
        expect(v.run).toBe(false);
        // Kept: the server marks the session as having had a write refused by this prefix.
        expect(refusedText(v)).toStartWith("this action may write to SAP (key 11: Save (Ctrl+S)) and writes are off");
        expect(refusedText(v)).toMatch(/stop and ask the user to press "Save \(Ctrl\+S\)" in their SAP (tab|window); say what you prepared/i);
        expect(refusedText(v)).toContain("release");
      }
  });
  test("a session nobody sees (DIAG, headless, replay, a script): the old answer, leave to release the lock", () => {
    const v = decide(off, save, commit, false, false, undefined);
    expect(v.run).toBe(false);
    expect(refusedText(v)).toContain('This step is left to the user: tell the user what you prepared (the values), so they can enter it in their own SAP and press "Save (Ctrl+S)". Do not look for another way.');
    expect(refusedText(v)).not.toContain("stop");
    expect(refusedText(v)).not.toContain("left for the user");
    expect(refusedText(decide(off, save, commit))).toBe(refusedText(v));
  });
  test("visibility changes only the words: what runs is the same", () => {
    const cases = [
      { risk: "commit", reason: "key 11: Save (Ctrl+S)" },
      { risk: "commit", reason: "a key with no button, so what it does is unknown" },
      { risk: "navigate", reason: "Enter" },
      { risk: "read", reason: "F4" },
      { risk: "commit", reason: "logs off", closes: true },
    ] as const;
    for (const policy of [off, on])
      for (const a of cases)
        for (const fiori of [false, true])
          for (const seen of ["window", "tab"] as const) expect(decide(policy, save, a, false, fiori, seen).run).toBe(decide(policy, save, a, false, fiori).run);
  });
  test("userSees: the SAP GUI window (scripting or the network reader) and Chrome tabs that show; not a headless window", () => {
    expect(userSees({ id: "sapgui:ses[0]", surface: "sapgui", where: "x" }, false)).toBe("window");
    expect(userSees({ id: "sapgui:ses[0]", surface: "sapgui", where: "x" }, true)).toBe("window");
    // The network reader drives the user's own SAP GUI window (docs/guides/network-reader.md).
    expect(userSees({ id: "diag:1", surface: "sapgui", method: "diag", where: "x" }, false)).toBe("window");
    for (const surface of ["webgui", "fiori"] as const) {
      expect(userSees({ id: "chrome:1", surface, where: "x" }, false)).toBe("tab");
      expect(userSees({ id: "chrome:1", surface, where: "x" }, true)).toBeUndefined();
    }
  });
  test("Web GUI says their SAP tab, SAP GUI their SAP window", () => {
    expect(refusedText(decide(off, save, commit, false, false, "tab"))).toContain('press "Save (Ctrl+S)" in their SAP tab;');
    expect(refusedText(decide(off, save, commit, false, false, "window"))).toContain('press "Save (Ctrl+S)" in their SAP window;');
  });
  test("a headless SAP window: SAP_CHROME_HEADLESS=on or --headless in SAP_CHROME_ARGS; never the user's own Chrome", () => {
    expect(sapWindowHeadless({})).toBe(false);
    expect(sapWindowHeadless({ SAP_CHROME_HEADLESS: "on" })).toBe(true);
    expect(sapWindowHeadless({ SAP_CHROME_ARGS: "--headless=new --window-size=1600,1000" })).toBe(true);
    expect(sapWindowHeadless({ SAP_CHROME_ARGS: "--no-first-run" })).toBe(false);
    expect(sapWindowHeadless({ SAP_BROWSER: "extension", SAP_CHROME_HEADLESS: "on" })).toBe(false);
    expect(sapWindowHeadless({ SAP_CHROME_HEADLESS: "maybe" })).toBe(false);
  });
  test("the instructions with writing off: follow the refusal, stay where it says to stop, tell and leave where it says so", () => {
    const rule = writeRule(off);
    expect(rule).toContain("where it says stop, ask the user to press the control it names and stay;");
    expect(rule).toContain("where it says tell the user, give them your values to enter and save in their own SAP, and leave without saving (okcode /n)");
  });
  test("the instructions with writing on: two entries matching the task are asked, not picked; a proposed value is not (SAP-166, INV-09)", () => {
    const ask = "If the task's words match two entries (two storage locations with the same name), ask the user which before you save; do not pick one.";
    const proposed = "A value SAP proposes is not open.";
    const on = writeRule(policyFromEnv({ SAP_WRITE: "on" }));
    expect(on).toContain("runs: writing is on");
    expect(on).toContain(`${ask} ${proposed}`);
    expect(on.length).toBeLessThan(320);
    // The CLI agent never reads the server instructions: both skills carry the same rule under "on".
    for (const skill of ["plugin/skills/sap-ui-automation/SKILL.md", "plugin/skills/sap-ui-automation-cli/SKILL.md"]) {
      const text = readFileSync(join(import.meta.dir, "../..", skill), "utf8").replace(/\s+/g, " ");
      expect(text).toContain(ask);
      expect(text).toContain(proposed);
    }
    // Writing off: the write is refused anyway and the user saves; the rule stays as it was.
    expect(writeRule(off)).not.toContain(ask);
    expect(writeRule(off)).toContain("is refused: the user has set writing off");
  });
});

describe("an open that may go on to a Web Dynpro application (SAP-139, orApp)", () => {
  const sent = normalizeAction({ do: "open", app: "/SCMTMS/FRE_ORDER" });
  const gui = "#Shell-startGUI?sap-ui2-tcode=%2FSCMTMS%2FFRE_ORDER";
  const wda = "#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER";
  test("the lists judge the application as well as the transaction", () => {
    const a = { risk: "navigate" as const, reason: "open", app: gui, orApp: wda };
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), sent, a).run).toBe(true);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/SCMTMS/FRE_ORDER" }), sent, a).run).toBe(false);
    // An application the lists refuse, after a transaction they allow (a launchpad's own mapping could differ): refused.
    const other = { ...a, orApp: "#Shell-startWDA?sap-ui2-wd-app-id=/ZBLOCKED/APP" };
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/ZBLOCKED/APP" }), sent, other)).toMatchObject({ run: false, refused: expect.stringContaining("/ZBLOCKED/APP is blocked") });
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "/SCMTMS/FRE_ORDER" }), sent, other).run).toBe(false);
  });
  test("the act gets the application from the judgement only, never from the action sent", () => {
    const judged = asJudged(sent, { risk: "navigate", reason: "open", app: gui, orApp: wda });
    expect(judged.app).toBe(gui);
    expect(orAppOf(judged)).toBe(wda);
    const written = normalizeAction({ do: "open", app: gui, orApp: wda });
    expect(orAppOf(written)).toBeUndefined();
    expect(orAppOf(asJudged(written, { risk: "navigate", reason: "open" }))).toBeUndefined();
    // Not for another verb.
    expect(orAppOf(asJudged(normalizeAction({ do: "press", id: "x" }), { risk: "navigate", reason: "x", orApp: wda }))).toBeUndefined();
  });
  test("a Web Dynpro application's name as written", () => {
    expect(writtenWdaNameOf("/SCMTMS/FRE_ORDER")).toBe("/SCMTMS/FRE_ORDER");
    expect(writtenWdaNameOf(" S_EPM_FPM_PO ")).toBe("S_EPM_FPM_PO");
    for (const no of ["MMBE", "Stock", "s_epm_fpm_po", "#Shell-home", "/SCMTMS/FRE ORDER", "/sap/bc/webdynpro/sap/x"]) expect(writtenWdaNameOf(no)).toBeUndefined();
  });
});
