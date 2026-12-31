/**
 * Fiori sessions: which tabs are launchpads, the session line (system, client and user, the app as its transaction),
 * a dropdown entry picked by its text, and a tab at a launchpad address that shows no launchpad (a logon or password
 * page, or a tab that does not answer). Synthetic facts and tabs.
 */
import { describe, expect, test } from "bun:test";
import { isLaunchpadUrl, isWebguiUrl } from "../../../src/surfaces/browser/classify.js";
import { pickEntry } from "../../../src/surfaces/fiori/driver.js";
import { sessionOf } from "../../../src/surfaces/fiori/session.js";
import type { Ui5Info } from "../../../src/surfaces/fiori/page/shell.js";

const info = (more: Partial<Ui5Info> = {}): Ui5Info => ({ ui5: true, launchpad: true, title: "Manage Things", sources: {}, ...more });

describe("fiori sessions", () => {
  test("launchpad URLs: the ABAP launchpad's two addresses; elsewhere the page's sap.ushell decides (classify.ts)", () => {
    for (const u of ["https://host:44300/sap/bc/ui2/flp?sap-client=100#Shell-home", "https://host/sap/bc/ui5_ui5/ui2/ushell/shells/abap/FioriLaunchpad.html#Thing-display"]) expect(isLaunchpadUrl(u)).toBe(true);
    for (const u of ["https://host/ui#Thing-manage", "https://tenant.launchpad.cfapps.eu10.hana.ondemand.com/site?siteId=1#Shell-home", "https://tenant.cp.portal.example/site#Shell-home", "https://example.com/shop"])
      expect(isLaunchpadUrl(u)).toBe(false);
  });
  test("a tab whose own page is Web GUI is not a Fiori tab", () => {
    expect(isWebguiUrl("https://host:44300/sap/bc/gui/sap/its/webgui?sap-client=100")).toBe(true);
    expect(isWebguiUrl("https://host:44300/SAP/BC/GUI/SAP/ITS/WEBGUI")).toBe(true);
    expect(isWebguiUrl("https://host:44300/sap/bc/ui2/flp#Thing-display")).toBe(false);
  });
  test("a dropdown entry: the whole text first, a part of it only when one entry has it", () => {
    const plants = ["10 Plant Ten", "100 Plant Hundred", "1000 Plant Thousand"];
    expect(pickEntry(plants, "10")).toBe(0);
    expect(pickEntry(plants, "100")).toBe(1);
    expect(pickEntry(plants, "100 plant hundred")).toBe(1);
    expect(pickEntry(plants, "Thousand")).toBe(2);
    // A part of more than one entry picks none, and names them.
    expect(pickEntry(plants, "Plant")).toEqual(plants);
    expect(pickEntry(["100", "10"], "10")).toBe(1);
    expect(pickEntry(["100", "1000"], "10")).toEqual(["100", "1000"]);
    expect(pickEntry(["Open  ", " In Process"], "in process")).toBe(1);
    expect(pickEntry(plants, "Zeta")).toEqual([]);
    expect(pickEntry(plants, " ")).toEqual([]);
    // Two entries of the very same text cannot be told apart: the first.
    expect(pickEntry(["A", "A"], "A")).toBe(0);
  });
  test("session line: system, client and user from the page, the app as transaction", () => {
    const s = sessionOf(
      { id: "T1", title: "tab title", url: "https://host:44300/sap/bc/ui2/flp?sap-client=100&sap-language=EN#Thing-manage&/detail" },
      3,
      info({ system: "XYZ", client: "100", user: "TESTER", intent: "Thing-manage", appId: "F0000" }),
    );
    expect(s).toEqual({
      id: "chrome:T1",
      surface: "fiori",
      where: "browser tab 3",
      title: "Manage Things",
      url: "https://host:44300/sap/bc/ui2/flp",
      system: "XYZ",
      client: "100",
      user: "TESTER",
      transaction: "Thing-manage",
    });
  });
  test("Shell-startGUI: the transaction its Web GUI app runs, from the frame, else from the address (review F8)", () => {
    const url = "https://host:44300/sap/bc/ui2/flp?sap-client=100#Shell-startGUI?sap-ui2-tcode=SE38";
    const i = info({ intent: "Shell-startGUI" });
    expect(sessionOf({ id: "T1", title: "", url }, 1, i)).toMatchObject({ transaction: "Shell-startGUI", gui: "SE38" });
    // Escaped, with a start value and parameters: read as the guard reads an okcode.
    expect(sessionOf({ id: "T1", title: "", url: "https://h/sap/bc/ui2/flp#Shell-startGUI?sap-ui2-tcode=*SE38%20RS38M-PROGRAMM%3DZ&sap-system=LOCAL" }, 1, i).gui).toBe("SE38");
    // The frame's own transaction wins: a /n inside Web GUI leaves SE38 while the address still names it.
    expect(sessionOf({ id: "T1", title: "", url }, 1, i, "SESSION_MANAGER").gui).toBe("SESSION_MANAGER");
    // An app mapped to a GUI transaction: the frame says which one runs.
    expect(sessionOf({ id: "T1", title: "", url: "https://h/sap/bc/ui2/flp#SalesOrder-change" }, 1, info({ intent: "SalesOrder-change" }), "VA02")).toMatchObject({ transaction: "SalesOrder-change", gui: "VA02" });
    expect(sessionOf({ id: "T1", title: "", url: "https://h/sap/bc/ui2/flp#SalesOrder-change" }, 1, info({ intent: "SalesOrder-change" })).gui).toBeUndefined();
  });
  test("a stand-alone app: client from the URL, the app id as transaction, no system", () => {
    const s = sessionOf({ id: "T2", title: "tab title", url: "https://host/sap/bc/ui5_ui5/sap/zapp/index.html?sap-client=200" }, 1, info({ launchpad: false, title: "", appId: "z.app" }));
    expect(s).toMatchObject({ client: "200", transaction: "z.app", title: "tab title" });
    expect(s.system).toBeUndefined();
    expect(s.user).toBeUndefined();
  });
});

describe("FIORI-12: a tab at a launchpad address that shows no launchpad", () => {
  const { PendingTab, pendingSession } = require("../../../src/surfaces/fiori/pending.js") as typeof import("../../../src/surfaces/fiori/pending.js");
  const { ActionError } = require("../../../src/core/types.js") as typeof import("../../../src/core/types.js");
  /** A tab whose page answers `facts`, or never answers. */
  const tab = (facts: { title: string; password: boolean; text: string } | "never") =>
    ({
      id: "T9",
      title: "Change Password",
      url: "https://host:44300/sap/bc/ui2/flp?sap-client=100",
      page: {
        isClosed: () => false,
        url: () => "https://host:44300/sap/bc/ui2/flp?sap-client=100",
        mainFrame: () => ({ evaluate: () => (facts === "never" ? new Promise(() => {}) : Promise.resolve(facts)) }),
      },
    }) as never;
  test("the session line says what the tab is", () => {
    const s = pendingSession({ id: "T9", url: "https://host:44300/sap/bc/ui2/flp?sap-client=100", title: "x" }, { kind: "password", title: "Change Password", text: "" });
    expect(s).toMatchObject({ id: "chrome:T9", surface: "fiori", client: "100", title: "Change Password [no launchpad in this tab: logon or password page]" });
  });
  test("a password page: the look names it and says who has to act; every action is refused", async () => {
    const t = tab({ title: "Change Password", password: true, text: "Change Password | Current Password | New Password" });
    const d = new PendingTab(t, pendingSession(t, { kind: "password", title: "Change Password", text: "" }));
    const view = await d.look();
    expect(view).toContain("PAGE Change Password");
    expect(view).toContain("it asks for a password");
    expect(view).toContain("never types a password: ask the user to finish this page");
    expect(view).toContain("TEXT Change Password | Current Password | New Password");
    await expect(d.assess({ do: "key", key: "Enter" })).rejects.toBeInstanceOf(ActionError);
    await expect(d.act({ do: "set", id: "x", value: "y" })).rejects.toThrow("Nothing was done");
  });
  test("a tab that does not answer is said to be that, within a few seconds", async () => {
    const t = tab("never");
    const d = new PendingTab(t, pendingSession(t, { kind: "silent", title: "Home", text: "" }), 50);
    const t0 = Date.now();
    expect(await d.look()).toContain("the tab does not answer");
    // The read gives up after answerMs, 50 ms here (2.5 s by default, ANSWER_MS); 4 s is room for a loaded machine. A
    // read that never gave up would run into the test's own 8 s.
    expect(Date.now() - t0).toBeLessThan(4000);
  }, 8000);
});
