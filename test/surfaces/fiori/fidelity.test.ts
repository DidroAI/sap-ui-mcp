/**
 * What the Fiori reader shows of controls a screen-fidelity audit found missing
 * or wrong. Synthetic controls (test/helpers/fiori-fixtures.ts): no SAP data.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { extractWdaFacts, type WdaFacts } from "../../../src/surfaces/webdynpro/facts.js";
import type { WdaPage } from "../../../src/surfaces/webdynpro/page.js";
import { decide, policyFromEnv, sessionRefusal } from "../../../src/guard/guard.js";
import { FakeControl, FakeEl, installPage, marked, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";
import { ui5Logon } from "../../../src/surfaces/fiori/page/shell.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterAll(removePage);

describe("value help: a field with a value-help icon says (f4)", () => {
  const page = () => {
    const withHelp = new FakeControl({ type: "sap.m.Input", id: "app--Plant", isA: ["sap.m.InputBase"], props: { value: "1010", editable: true }, parts: ["vhi"] });
    const without = new FakeControl({ type: "sap.m.Input", id: "app--Note", isA: ["sap.m.InputBase"], props: { value: "x", editable: true } });
    installPage([withHelp, without]);
    return [withHelp, without];
  };
  test("the marker is on the field with the icon only, in compact and in full", () => {
    page();
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines).toContain('Input #Plant "1010" (f4)');
    expect(lines).toContain('Input #Note "x"');
    expect(ui5Look({ compact: false })).toContain('sap.m.Input id=app--Plant value="1010" (f4)');
  });
  test("an icon that is not drawn (a read-only field) gives no marker", () => {
    const [withHelp] = page();
    withHelp!.part.vhi!.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 });
    expect(ui5Look({ compact: true })).not.toContain("(f4)");
  });
  test("f4 on the handle the view shows marks the icon; f4 is judged a read", () => {
    const controls = page();
    expect(ui5Control({ handle: "Plant", op: "f4" })).toMatchObject({ status: "TARGET", note: "value help of Input #Plant" });
    expect(marked(controls)).toBe("app--Plant-vhi");
    const facts = ui5Control({ handle: "Plant", op: "facts" }).facts;
    expect(assessAction({ do: "f4", id: "Plant" }, facts).risk).toBe("read");
  });
});

describe("a header item whose ariaLabelledBy is a string property", () => {
  test("is read, not printed as a JS error; the number in red says (error)", () => {
    // sap.m.HeaderContainerItemContainer has a string property ariaLabelledBy (often ""), not the association.
    const item = new FakeControl({ type: "sap.m.HeaderContainerItemContainer", id: "__container2", props: { position: 1 }, methods: { getAriaLabelledBy: () => "" } });
    const named = new FakeControl({ type: "sap.m.HeaderContainerItemContainer", id: "__container3", props: { position: 2 }, methods: { getAriaLabelledBy: () => "app--lblA app--lblB" } });
    const lblA = new FakeControl({ type: "sap.m.Text", id: "app--lblA", props: { text: "Open" }, hidden: true });
    const lblB = new FakeControl({ type: "sap.m.Text", id: "app--lblB", props: { text: "Amount" }, hidden: true });
    const num = new FakeControl({ type: "sap.m.ObjectNumber", id: "app--Balance", isA: ["sap.m.ObjectNumber"], parent: item, props: { number: "0.00", unit: "USD", state: "Error" } });
    const amount = new FakeControl({ type: "sap.m.ObjectNumber", id: "app--Open", isA: ["sap.m.ObjectNumber"], parent: named, props: { number: "5.00", state: "None" }, methods: { getAriaLabelledBy: () => ["app--lblA"] } });
    installPage([item, num, named, amount, lblA, lblB]);
    const view = ui5Look({ compact: true });
    expect(view).not.toContain("not read");
    expect(view).toContain('ObjectNumber #Balance number="0.00" unit="USD" (error)');
    expect(view).toContain('ObjectNumber #Open "Open": number="5.00"');
    expect(view).toContain('HeaderContainerItemContainer #__container3 "Open Amount":');
  });
});

describe("compact size: tokenizers, the shell bar, app component prefixes", () => {
  test("a tokenizer has no line of its own; its tokens keep theirs, the full view keeps it", () => {
    // As real tokenizers print: a tooltip and a tokenDelete handler (main printed `Tokenizer #__tokenizer0 tooltip="Selected"`).
    const real = { tooltip: "Selected", handlers: { tokenDelete: ["onDel"] } };
    const multi = new FakeControl({ type: "sap.m.MultiInput", id: "app--Plant", isA: ["sap.m.InputBase", "sap.m.MultiInput"], props: { value: "" } });
    const tok = new FakeControl({ type: "sap.m.Tokenizer", id: "__tokenizer0", isA: ["sap.m.Tokenizer"], parent: multi, ...real, methods: { getTokens: () => [] } });
    const lone = new FakeControl({ type: "sap.m.Tokenizer", id: "__tokenizer1", isA: ["sap.m.Tokenizer"], ...real, methods: { getTokens: () => [] } });
    const multi2 = new FakeControl({ type: "sap.m.MultiInput", id: "app--Org", isA: ["sap.m.InputBase", "sap.m.MultiInput"], props: { value: "" } });
    const token = new FakeControl({ type: "sap.m.Token", id: "__token1", props: { text: "1710" } });
    const tok2 = new FakeControl({ type: "sap.m.Tokenizer", id: "__tokenizer2", isA: ["sap.m.Tokenizer"], parent: multi2, ...real, methods: { getTokens: () => [token] } });
    token.spec.parent = tok2;
    // A tokenizer of its own with tokens: it keeps its line.
    const token3 = new FakeControl({ type: "sap.m.Token", id: "__token3", props: { text: "2000" } });
    const tok3 = new FakeControl({ type: "sap.m.Tokenizer", id: "__tokenizer3", isA: ["sap.m.Tokenizer"], ...real, methods: { getTokens: () => [token3] } });
    token3.spec.parent = tok3;
    installPage([multi, tok, lone, multi2, tok2, token, tok3, token3]);
    const view = ui5Look({ compact: true });
    for (const id of ["__tokenizer0", "__tokenizer1", "__tokenizer2"]) expect(view).not.toContain(`Tokenizer #${id}`);
    expect(view).toContain("Tokenizer #__tokenizer3");
    expect(view).toContain('Token #__token1 "1710"');
    expect(ui5Look({ compact: false })).toContain("sap.m.Tokenizer id=__tokenizer0");
  });

  test("the shell bar is one line; each id on it still resolves", () => {
    const bar = new FakeControl({ type: "sap.ushell.gen.ui5.webcomponents-fiori.dist.ShellBar", id: "__component0---ShellBarView--shellBar" });
    const help = new FakeEl("help-btn", "button");
    help.setAttribute("data-ui5-stable", "help");
    help.setAttribute("tooltip", "Help");
    Object.assign(bar.dom as object, { shadowRoot: { querySelectorAll: () => [help] } });
    const back = new FakeControl({ type: "sap.m.Button", id: "backBtn", isA: ["sap.m.Button"], parent: bar, tooltip: "Back", handlers: { press: ["p"] } });
    const avatar = new FakeControl({ type: "sap.ushell.gen.ui5.webcomponents.dist.Avatar", id: "userActionsMenuHeaderButton", parent: bar, tooltip: "Profile of Test User", handlers: { press: ["p"] } });
    const title = new FakeControl({ type: "sap.ushell.ui.shell.ShellAppTitle", id: "shellAppTitle", parent: bar, props: { text: "Manage Things", title: "Manage Things" }, tooltip: "Navigation menu" });
    const save = new FakeControl({ type: "sap.m.Button", id: "app--Save", isA: ["sap.m.Button"], props: { text: "Save" } });
    installPage([bar, back, avatar, title, save]);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines[1]).toBe('SHELL #shellbar:help "Help" | #backBtn "Back" | #userActionsMenuHeaderButton "Profile of Test User" | #shellAppTitle "Manage Things" tooltip="Navigation menu"');
    expect(lines[2]).toBe('Button #Save "Save"');
    for (const id of ["backBtn", "userActionsMenuHeaderButton", "shellAppTitle"]) expect(ui5Control({ handle: id, op: "facts" }).facts?.id).toBe(id);
    // The guard judges the facts of the control the handle names: the same as before the fold.
    expect(ui5Control({ handle: "#backBtn", op: "facts" }).facts).toMatchObject({ id: "backBtn", type: "sap.m.Button", handlers: ["p"] });
    const full = ui5Look({ compact: false });
    expect(full).toContain("sap.ushell.ShellBarButton id=shellbar:help");
    expect(full).toContain("sap.m.Button id=backBtn");
  });

  test('an app component prefix in a handle is written "~", and the handle resolves to the same control', () => {
    const P = "application-Proc-displayOverviewPage-component---";
    // Ids as an overview page's list cards make them: the prefix twice, the last part the same on every card.
    const mk = (card: string, row: number, cell = "listItem2row2column") =>
      new FakeControl({ type: "sap.m.ObjectStatus", id: `${P}${card}--${cell}-${P}${card}--ovpList-${row}`, isA: ["sap.m.ObjectStatus"], props: { text: `${card}/${cell}/${row}` } });
    const a0 = mk("card03Original_Tab1", 0);
    const a1 = mk("card03Original_Tab1", 1);
    const b0 = mk("card04Original_Tab1", 0);
    const a0b = mk("card03Original_Tab1", 0, "listItem3row2column");
    const a1b = mk("card03Original_Tab1", 1, "listItem3row2column");
    const hiddenTwin = new FakeControl({ type: "sap.m.ObjectStatus", id: `application-Other-display-component---card03Original_Tab1--listItem2row2column-application-Other-display-component---card03Original_Tab1--ovpList-0`, isA: ["sap.m.ObjectStatus"], props: { text: "x" }, hidden: true });
    installPage([a0, a1, b0, a0b, a1b, hiddenTwin]);
    const view = ui5Look({ compact: true });
    expect(view).toContain('ObjectStatus #listItem2row2column-~card03Original_Tab1--ovpList-0 "card03Original_Tab1/listItem2row2column/0"');
    expect(view).not.toContain("application-");
    for (const c of [a0, a1, a0b, a1b]) {
      const h = /#(\S+) "/.exec(view.split("\n").find((l) => l.includes(String(c.props.text)))!)![1]!;
      expect(h).toContain("~");
      expect(ui5Control({ handle: h, op: "facts" }).facts?.id).toBe(c.getId());
      expect(ui5Control({ handle: `#${h}`, op: "click" }).status).toBe("TARGET");
      expect(ui5Look({ compact: true, id: h })).toContain(String(c.props.text));
    }
    // The full view keeps every full id.
    expect(ui5Look({ compact: false })).toContain(`id=${a0.getId()}`);
  });
});

describe("a responsive table's columns: the ones drawn, the ones under each row, the ones hidden for width", () => {
  // Business Partner and City drawn; Street popped in under each row; Role neither drawn nor popped in (hiddenInPopin).
  const col = (id: string, title: string, how: "shown" | "popin" | "hidden") => ({
    getId: () => `app--${id}`,
    getVisible: () => true,
    getHeader: () => ({ getText: () => title }),
    isHidden: () => how !== "shown",
    isPopin: () => how === "popin",
  });
  const cols = [col("BP", "Business Partner", "shown"), col("Street", "Street", "popin"), col("City", "City", "shown"), col("Role", "Role", "hidden")];
  const cell = (t: string) => ({ getDomRef: () => Object.assign(new FakeEl(`c-${t}`, "input"), { value: t, type: "text" }) });
  const page = (rows: string[][]) => {
    const table = new FakeControl({ type: "sap.m.Table", id: "app--table", isA: ["sap.m.Table", "sap.m.ListBase"], props: { text: "" }, methods: { getColumns: () => cols, getMode: () => "None", getItems: () => items } as never });
    const items = rows.map(
      (r, i) => new FakeControl({ type: "sap.m.ColumnListItem", id: `app--table-row${i}`, isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: table, methods: { getCells: () => r.map(cell), getType: () => "Inactive" } as never }),
    );
    installPage([table, ...items]);
  };
  test("an empty table lists the drawn columns, the pop-in ones as such, and the hidden one as hidden (audit: Street and Role on an empty table)", () => {
    page([]);
    const view = ui5Look({ compact: true });
    expect(view).toContain("Table #table columns: Business Partner | City; under each row: Street (hidden for width: Role)");
  });
  test("a row's line holds the cells drawn, in that order; a read by column finds the pop-in one and the hidden one (M5 field test: Net Value)", () => {
    page([["1000", "Main St 1", "Berlin", "Customer"]]);
    const view = ui5Look({ compact: true });
    expect(view).toContain("row: 1000 | Berlin | Main St 1");
    expect(view).toContain('(hidden for width: Role; sap_look {"id":"table","rows":"0-0"} reads their cells)');
    const r = ui5Look({ compact: true, id: "table", cols: ["Street", "Role"] });
    expect(r).not.toContain("NOTE");
    expect(r).toContain("row 0 #row0: Main St 1 | Customer");
    expect(ui5Look({ compact: true, id: "table", cols: ["Country"] })).toContain('NOTE no column "country"; the columns are: Business Partner | City | Street | Role (hidden for width on screen).');
  });
});

describe("a table's search field is in the compact view", () => {
  test("empty, with UI5's own placeholder on its input", () => {
    const sf = new FakeControl({ type: "sap.m.SearchField", id: "app--Table::Toolbar::SearchField", isA: ["sap.m.SearchField"], props: { value: "" }, handlers: { search: ["onSearch"] } });
    const inp = new FakeEl("app--Table::Toolbar::SearchField-I", "input");
    inp.setAttribute("placeholder", "Search");
    (sf.dom as FakeEl).querySelector = (() => inp) as never;
    installPage([sf]);
    expect(ui5Look({ compact: true })).toContain('SearchField #SearchField placeholder="Search"');
    expect(ui5Control({ handle: "SearchField", op: "facts" }).facts).toMatchObject({ search: true, searchHandlers: ["onSearch"] });
  });
});

describe("a Web Dynpro app in the launchpad: one honest line, and keys into it are not judged blind", () => {
  test("the view says the frame is there and is not read", () => {
    const box = new FakeControl({
      type: "sap.ushell.appIntegration.IframeApplicationContainer",
      id: "__container1",
      props: { applicationType: "WDA", currentAppUrl: "/sap/bc/webdynpro/sap/Z_WDA_DEMO?sap-client=001" },
    });
    const web = new FakeControl({ type: "sap.ushell.appIntegration.IframeApplicationContainer", id: "__container2", props: { applicationType: "TR", currentAppUrl: "/sap/bc/gui/sap/its/webgui?~transaction=SU3" } });
    installPage([box, web]);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines).toContain("FRAME Web Dynpro app Z_WDA_DEMO: see WEBDYNPRO FRAME below");
    expect(lines.filter((l) => l.startsWith("FRAME"))).toHaveLength(1);
    expect(ui5Look({ compact: false })).toContain("FRAME Web Dynpro app Z_WDA_DEMO");
  });
  test("with the focus in such a frame every key but Tab and Shift+Tab is refused under writes off", () => {
    // Live 2026-12-06 (a freight order in the launchpad): Enter and F8 reached SAP, Escape fires a dialog's Close, the
    // arrows choose in a dropdown or a radio group with a round trip.
    for (const key of ["Enter", "Space", "Delete", "Backspace", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "Home", "End", "F4", 0, 12]) {
      const a = assessAction({ do: "key", key }, undefined, { unreadFocus: true });
      expect([key, a.risk]).toEqual([key, "commit"]);
      expect(a.reason).toContain("a frame this server does not read");
    }
    // Keys the Fiori surface does not have (F8, Alt combinations) and Control+Enter are commits anyway.
    for (const key of ["F8", "Alt+C", "Control+Enter"]) expect([key, assessAction({ do: "key", key }, undefined, { unreadFocus: true }).risk]).toEqual([key, "commit"]);
    expect(assessAction({ do: "key", key: "Tab" }, undefined, { unreadFocus: true }).risk).toBe("read");
    expect(assessAction({ do: "key", key: "Shift+Tab" }, undefined, { unreadFocus: true }).risk).toBe("read");
    // Back is the launchpad's, not a key into the frame.
    expect(assessAction({ do: "key", key: "Back" }, undefined, { unreadFocus: true }).risk).toBe("navigate");
    expect(assessAction({ do: "key", key: "Enter" }, undefined, {}).risk).toBe("navigate");
  });
});

describe("the driver: a Web Dynpro frame is not taken for SAP GUI for HTML", () => {
  // Web Dynpro draws with Lightspeed too: its frame has [lsdata], as a Web GUI frame has.
  let focusOn: string[] = [];
  const WDA_URL = "https://host/sap/bc/webdynpro/sap/Z_INBOX?sap-client=001";
  const tab = (focusInWda: boolean, wdaUrl = WDA_URL) => {
    const frame = (url: string, kind: string, focused: boolean) => ({
      isDetached: () => false,
      url: () => url,
      evaluate: async (fn: ((...a: unknown[]) => unknown) | string) => {
        if (fn === (ui5Logon as unknown)) return false;
        if (fn === (extractWdaFacts as unknown)) return kind === "ui5" ? { ...WDA_FACTS, wda: false, app: "" } : WDA_FACTS;
        // The Web Dynpro read: its facts and its screen, in one expression.
        if (typeof fn === "string" && fn.includes("extractWdaFacts")) return kind === "ui5" ? { facts: { ...WDA_FACTS, wda: false, app: "" } } : { facts: WDA_FACTS, page: WDA_PAGE };
        if (fn === (ui5Control as unknown)) return kind === "ui5" ? { status: "FACTS", note: "", language: "en-US" } : { status: "NOUI5", note: "" };
        // Where the focus is in the Web Dynpro frame: on Approve when asked.
        if (typeof fn === "function" && fn.name === "focusChain") return kind === "ui5" ? { ids: [], press: false } : { ids: focusOn, press: false };
        return kind;
      },
      frameElement: async () => ({ evaluate: async (f: (n: unknown) => unknown) => (String(f).includes("activeElement") ? focused : true) }),
      waitForLoadState: async () => {},
      page: () => ({ context: () => ({ cookies: async () => [{ name: "SAP_SESSIONID_ZTS_001", value: "x" }] }) }),
    });
    const frames = [frame("https://host/sap/bc/ui2/flp", "ui5", false), frame(wdaUrl, "webdynpro", focusInWda)];
    const page = { frames: () => frames, mainFrame: () => frames[0], url: () => "https://host/sap/bc/ui2/flp#Inbox-show", title: async () => "Inbox", waitForTimeout: async () => {}, waitForLoadState: async () => {} };
    return { id: "T1", title: "Inbox", url: page.url(), page } as never;
  };
  const drive = (focused: boolean, wdaUrl?: string) => new FioriDriver(tab(focused, wdaUrl), { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  test("Enter with the focus in it is judged commit; Tab is a read; with the focus elsewhere Enter is a key", async () => {
    const enter = await drive(true).assess(normalizeAction({ do: "key", key: "Enter" }));
    expect(enter.risk).toBe("commit");
    expect(enter.reason).toBe("key Enter: the focus is on no control this server reads, so what it does is unknown");
    expect((await drive(true).assess(normalizeAction({ do: "key", key: "Tab" }))).risk).toBe("read");
    for (const key of ["Escape", "ArrowDown", "Space"]) expect([key, (await drive(true).assess(normalizeAction({ do: "key", key }))).risk]).toEqual([key, "commit"]);
    expect((await drive(false).assess(normalizeAction({ do: "key", key: "Enter" }))).risk).toBe("navigate");
  });
  test("keys with the focus in it are judged by the Web Dynpro rules: under writes off only what they know to be safe runs (SAP-61 stage 4)", async () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const key of ["Enter", "Space", "Delete", "Backspace", "Control+S", "Ctrl+X", 0, 11]) {
      const action = normalizeAction({ do: "key", key });
      const a = await drive(true).assess(action);
      expect([key, a.risk, decide(off, action, a).run]).toEqual([key, "commit", false]);
    }
    // The focus on no control the reader has: as in a frame this server does not read, only Tab and Shift+Tab run
    // (live 2026-12-06: Escape fires a dialog's Close, the arrows choose in a dropdown with a round trip).
    for (const key of ["Escape", 12, "F4", "PageDown", "Home", "End", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]) {
      const action = normalizeAction({ do: "key", key });
      const a = await drive(true).assess(action);
      expect([key, a.risk, decide(off, action, a).run]).toEqual([key, "commit", false]);
    }
    for (const key of ["Tab", "Shift+Tab"]) {
      const action = normalizeAction({ do: "key", key });
      const a = await drive(true).assess(action);
      expect([key, a.risk, decide(off, action, a).run]).toEqual([key, "read", true]);
    }
    // Back is the launchpad's back button, not a key into the frame: judged by the launchpad, never handed to the frame.
    const back = await drive(true).assess(normalizeAction({ do: "key", key: "Back" }));
    expect([back.risk, decide(off, normalizeAction({ do: "key", key: "Back" }), back).run]).toEqual(["navigate", true]);
    // The focus on Approve in the frame: Enter presses it; the other keys are the Web Dynpro reader's to rate.
    focusOn = ["WD01-inner", "WD01"];
    try {
      const a = await drive(true).assess(normalizeAction({ do: "key", key: "Enter" }));
      expect(a).toEqual({ risk: "commit", reason: 'key Enter presses button "Approve": text says it writes (approve or reject)' });
      for (const [key, risk] of [["Escape", "navigate"], [12, "navigate"], ["F4", "read"], ["PageDown", "read"], ["Tab", "read"], ["Shift+Tab", "read"], ["ArrowDown", "read"], ["ArrowUp", "read"], ["ArrowLeft", "read"], ["ArrowRight", "read"]] as const) {
        const action = normalizeAction({ do: "key", key });
        const b = await drive(true).assess(action);
        expect([key, b.risk, decide(off, action, b).run]).toEqual([key, risk, true]);
      }
    } finally {
      focusOn = [];
    }
  });
  test("an id of the Web Dynpro frame's view is judged there, on its control, and refused under writes off (SAP-61 stage 3)", async () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const focused of [true, false]) {
      const action = normalizeAction({ do: "press", id: "btn_approve" });
      const a = await drive(focused).assess(action);
      expect(a).toEqual({ risk: "commit", reason: 'button "Approve": text says it writes (approve or reject)', resolved: "z_inbox.main:v_main.btn_approve" });
      expect(decide(off, action, a).run).toBe(false);
    }
  });
  test("the session names the frame's app, so SAP_BLOCK_TCODES and SAP_ALLOW_TCODES judge it (SAP-61 stage 6)", async () => {
    const info = await drive(false).refresh();
    expect(info.wda).toBe("Z_INBOX");
    expect(sessionRefusal(policyFromEnv({ SAP_BLOCK_TCODES: "Z_INBOX" }), info)).toBe("transaction Z_INBOX (the Web Dynpro app in this launchpad tab) is blocked (SAP_BLOCK_TCODES)");
    expect(sessionRefusal(policyFromEnv({ SAP_ALLOW_TCODES: `${info.transaction ?? ""},Z_OTHER` }), info)).toBe("transaction Z_INBOX (the Web Dynpro app in this launchpad tab) is not in SAP_ALLOW_TCODES");
    expect(sessionRefusal(policyFromEnv({ SAP_ALLOW_TCODES: `${info.transaction ?? ""},Z_INBOX` }), info)).toBeUndefined();
  });
  test("the look reads the Web Dynpro frame below the launchpad's lines", async () => {
    const view = await drive(false).look({ compact: true });
    expect(view).toContain('WEBDYNPRO FRAME (a Web Dynpro app inside the launchpad)\nWEBDYNPRO Z_INBOX  SYSTEM ZTS (001)\nWINDOW main  "Inbox"\nbtn_approve  button  Approve  (emphasized)');
  });
  test("a frame known only by its hidden fields, at an address without /sap/bc/webdynpro/ (an ICF alias), is judged and read the same", async () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const alias = "https://host/zalias/inbox";
    for (const key of ["Enter", "Escape", "F8"]) {
      const action = normalizeAction({ do: "key", key });
      const a = await drive(true, alias).assess(action);
      expect([key, a.risk, decide(off, action, a).run]).toEqual([key, "commit", false]);
    }
    const tabKey = normalizeAction({ do: "key", key: "Tab" });
    expect(decide(off, tabKey, await drive(true, alias).assess(tabKey)).run).toBe(true);
    expect(await drive(false, alias).look({ compact: true })).toContain("WEBDYNPRO FRAME (a Web Dynpro app inside the launchpad)\nWEBDYNPRO Z_INBOX");
  });
});

describe("the driver: a key goes to the first Web GUI frame wherever the focus is (SAP-10)", () => {
  // Web GUI focuses its own frame before it presses a key (WebGuiSession.pressKey; test/surfaces/fiori/launchpad-frames-chrome.test.ts
  // shows it in Chromium), so the key is judged and pressed in the same frame: the first Web GUI frame, whether the
  // focus was in another Web GUI frame or in none. A Web Dynpro frame with the focus is the Web Dynpro driver's. Each
  // fake frame names itself when it is read or acted on.
  const tab = (focused: string | undefined) => {
    const frame = (url: string, kind: string, name: string) => ({
      isDetached: () => false,
      url: () => url,
      evaluate: async (fn: (...a: unknown[]) => unknown) => {
        if (fn === (ui5Logon as unknown)) return false;
        if (fn === (ui5Control as unknown)) return kind === "ui5" ? { status: "FACTS", note: "", language: "en-US" } : { status: "NOUI5", note: "" };
        if (fn === (ui5Idle as unknown)) return kind === "ui5" ? "idle" : "no UI5";
        if (kind === "webgui" && !String(fn).includes("lsdata")) throw new Error(`Web GUI used frame ${name}`);
        if (String(fn).includes("sapMDialog")) return false;
        return kind;
      },
      frameElement: async () => ({ evaluate: async (f: (n: unknown) => unknown) => (String(f).includes("activeElement") ? focused === name : true) }),
      waitForLoadState: async () => {},
      page: () => {
        throw new Error(`Web GUI used frame ${name}`);
      },
    });
    const frames = [
      frame("https://host/sap/bc/ui2/flp", "ui5", "flp"),
      frame("https://host/sap/bc/gui/sap/its/webgui?sap-client=001&~transaction=VA03", "webgui", "A"),
      frame("https://host/sap/bc/gui/sap/its/webgui?sap-client=001&~transaction=MM03", "webgui", "B"),
      frame("https://host/sap/bc/webdynpro/sap/Z_INBOX?sap-client=001", "webgui", "WDA"),
    ];
    const page = {
      frames: () => frames,
      mainFrame: () => frames[0],
      url: () => "https://host/sap/bc/ui2/flp#Shell-home",
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
      keyboard: {
        press: async () => {
          throw new Error("a key was pressed outside Web GUI");
        },
      },
    };
    return { id: "T1", title: "Home", url: page.url(), page } as never;
  };
  const drive = (focused: string | undefined) => new FioriDriver(tab(focused), { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  test("focus in the Web Dynpro frame: the key is the Web Dynpro driver's, judged and pressed there alike", async () => {
    for (const key of ["Enter", "F8", "Escape"]) {
      const k = normalizeAction({ do: "key", key });
      // The frame's screen cannot be read here (the fake answers as Web GUI): judged blind, so a commit, never in frame A.
      const a = await drive("WDA").assess(k);
      expect([key, a.risk, a.reason]).toEqual([key, "commit", key === "F8" ? "key F8 has no button on this screen, so what it does is unknown" : `key ${key}: the focus is on no control this server reads, so what it does is unknown`]);
      // The fake frame names itself when the key is pressed in it.
      await expect(drive("WDA").act(k)).rejects.toThrow("used frame WDA");
    }
  });
  for (const focused of ["B", "A", undefined]) {
    test(`focus in ${focused ?? "no frame"}: judged and pressed in frame A alike`, async () => {
      for (const key of ["Enter", "F8", "Escape"]) {
        const k = normalizeAction({ do: "key", key });
        await expect(drive(focused).assess(k)).rejects.toThrow("Web GUI used frame A");
        await expect(drive(focused).act(k)).rejects.toThrow("Web GUI used frame A");
      }
    });
  }
});

const WDA_PAGE: WdaPage = { ms: 1, windows: [{ name: "main", title: "", controls: [{ sid: "z_inbox.main:v_main.btn_approve", dom: "WD01", kind: "button", label: "Approve", states: ["emphasized"] }] }] };
const WDA_FACTS: WdaFacts = { wda: true, app: "Z_INBOX", config: "", title: "Inbox", language: "EN", client: "001", system: "", logon: false };
