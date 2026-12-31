/**
 * What a Fiori answer says after an action: the view's changes or the whole view, a popup without the page behind
 * it, the launchpad's shell bar line once, the PAGE line's route, the action log. Answers only: the guard reads
 * controls, not these. Synthetic views and ids; some views are laid out as those of a live run were
 * (test/fixtures/fiori-views.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SLOW_MS, trimNote } from "../../../src/act/batch.js";
import { diffViews, sameApp, sameScreen, whereLine } from "../../../src/view/diff.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import { fioriPopupFirst, Views } from "../../../src/view/views.js";
import { createServer } from "../../../src/mcp/server.js";
import { surfaceOf } from "../../contract/contract.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { poGeneral, poItems, soList, soPopover, soValueHelp } from "../../fixtures/fiori-views.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(removePage);

// ---- The answers on a Fiori page (bench 2026-12-07): a diff counted "48 of 45 lines" (the gone lines with the
// changed ones); a diff where most lines changed was followed by a look; the launchpad's shell bar line came
// again with every whole view. Synthetic views.

const SHELL = 'SHELL #shellbar:toggle-search "Open Search" | #shellbar:help "Help" | #backBtn "Back"';
const page = (title: string, controls: string[]) => ["FIORI  Synthetic-display  system XYZ/100", `PAGE ${title} (#Synthetic-display)`, SHELL, ...controls].join("\n");
const fields = (n: number, value: string, from = 0) => Array.from({ length: n }, (_, i) => `Input #f${i + from} "Field ${i + from}": "${value}"`);

describe("a Fiori diff", () => {
  test('counts the changed lines of the new view, and the gone ones apart ("48 of 45" no more)', () => {
    const before = page("P", [...fields(10, "a"), ...fields(30, "x", 100)]);
    const after = page("P", [...fields(10, "b"), ...fields(5, "y", 200)]);
    const d = diffViews(before, after);
    expect(d.text.split("\n")[0]).toStartWith("CHANGED 15 of 18 lines (30 gone) on ");
    expect(d.changed).toBeLessThanOrEqual(d.total ?? 0);
  });

  test("most lines changed: the page whole; a few: the diff", () => {
    const v = new Views();
    v.present("s", page("P", fields(20, "a")));
    expect(v.acted("s", page("P", [...fields(5, "a"), ...fields(15, "b", 5)]))).toStartWith("This is the whole screen.");
    const few = v.acted("s", page("P", [...fields(5, "a"), ...fields(14, "b", 5), 'Input #f19 "Field 19": "c"']));
    expect(few).toStartWith("CHANGED 1 of 23 lines");
  });

  test("more than half the lines changed, the diff short beside a long unchanged header: the page whole", () => {
    const head = Array.from({ length: 6 }, (_, i) => `Text #h${i}: "${"long unchanged header text ".repeat(12)}"`);
    const v = new Views();
    v.present("s", page("P", [...head, ...fields(11, "a")]));
    const after = page("P", [...head, ...fields(11, "b")]);
    // Only the more-than-half rule sends it whole: the diff is short beside the view.
    const d = diffViews(page("P", [...head, ...fields(11, "a")]), after);
    expect(d.changed * 2).toBeGreaterThan(d.total ?? 0);
    expect(d.text.length).toBeLessThan(after.length * 0.6);
    expect(v.acted("s", after)).toStartWith("This is the whole screen.");
  });
});

describe("the shell bar line", () => {
  test("is said once: a whole view after one with the same shell bar says it is as before", () => {
    const v = new Views();
    const first = v.acted("s", page("One", fields(3, "a")));
    expect(first).toContain(SHELL);
    const second = v.acted("s", page("Two", fields(3, "b", 50)));
    expect(second).toStartWith("This is the whole screen.");
    expect(second).toContain("\nSHELL as before\n");
    expect(second).not.toContain(SHELL);
  });

  test("a changed shell bar comes whole; a diff after an 'as before' does not count the shell bar as changed", () => {
    const v = new Views();
    v.acted("s", page("One", fields(3, "a")));
    v.acted("s", page("Two", fields(8, "b", 50)));
    const d = v.acted("s", page("Two", [...fields(7, "b", 50), 'Input #f57 "Field 57": "c"']));
    expect(d).toStartWith("CHANGED 1 of");
    expect(d).not.toContain("SHELL");
    const other = page("Three", fields(3, "z", 90)).replace(SHELL, 'SHELL #shellbar:help "Help"');
    expect(v.acted("s", other)).toContain('SHELL #shellbar:help "Help"');
  });

  test("an explicit look of the whole screen keeps the line whole", () => {
    const v = new Views();
    v.present("s", page("One", fields(3, "a")));
    expect(v.present("s", page("Two", fields(3, "b", 50)), true)).toContain(SHELL);
  });

  test("a section tab of an object page, fewer than half its lines changed: still the diff", () => {
    const v = new Views();
    v.present("s", poGeneral, true);
    const d = v.acted("s", poItems);
    expect(d).toStartWith("CHANGED 20 of 65 lines (25 gone) on ");
    expect(d.length).toBeLessThan(poItems.length / 2);
  });
});

// ---- Fiori findings of the live test of 2026-11-23 (S/4 2025, purchase and sales orders), F7: answers on one page are
// its changes; a popup comes without the page behind it. The views are synthetic, laid out as the live ones were.

/** The views of the live test by the number of its call. */
const VIEWS: Record<string, string> = { "015": soPopover, "019": poGeneral, "020": poItems, "033": soValueHelp, "040": soList };
const live = (n: string): string => VIEWS[n] ?? "";

describe("F7: answers on one page are its changes; a popup comes without the page behind it", () => {
  test("a section tab on the same object page: the changes, with what left the view on one line (live #20)", () => {
    const views = new Views();
    views.present("s", live("019"), true);
    const answer = views.present("s", live("020"));
    expect(answer).toStartWith('CHANGED 20 of 65 lines (25 gone) on "4500000001 (Standard PO) - Purchase Order" (same screen');
    expect(answer).toContain('~ IconTabFilter #ItemsFacet::Section-anchor "Items" (selected)');
    expect(answer).toMatch(/^- \d+ lines left the view \(scrolled away or closed\): #/m);
    expect(answer.length).toBeLessThan(live("020").length * 0.41);
  });
  test("another page is the whole view", () => {
    const views = new Views();
    views.present("s", live("040"), true);
    expect(views.present("s", live("019"))).toBe(live("019"));
  });
  test("a popup: the popup whole, the page behind it one line (live #33, #15)", () => {
    for (const n of ["033", "015"]) {
      const views = new Views();
      views.present("s", live("040"), true);
      const answer = views.present("s", live(n));
      expect(answer).toContain("POPUP ");
      expect(answer).toMatch(/^\(the page behind the popup: \d+ lines, not repeated here/m);
      expect(answer).not.toContain("ShellBarButton");
      expect(answer.length).toBeLessThan(live(n).length * 0.4);
    }
    // Asked for whole (sap_look), it stays whole.
    expect(new Views().present("s", live("033"), true)).toBe(live("033"));
  });
  test("the popup closed: the changes since the page before it", () => {
    const views = new Views();
    views.present("s", live("040"), true);
    views.present("s", live("015"));
    const answer = views.present("s", live("040"));
    expect(answer).toStartWith("NO CHANGE on");
    expect(answer).toContain('back from the popup');
  });
  test("where a Fiori view is: the page's title and the popup's", () => {
    expect(whereLine(live("033"))).toBe('"Manage Sales Orders - Version 2" · popup "Sold-to Party"');
    expect(diffViews(live("040"), live("040")).text).toStartWith('NO CHANGE on "Manage Sales Orders - Version 2"');
  });
  test("fioriPopupFirst leaves a view without a popup as it is", () => {
    expect(fioriPopupFirst(live("040"))).toBe(live("040"));
  });
});

// ---- A route change inside one Fiori app (a Go, a draft saved) is answered with a diff when most lines are shared
// (bench 2026-12-08: such a step sent the whole ~2k view again); the PAGE line's route is shorter; the action log
// leaves out a wait that ended well and the id the agent wrote. Answers only: the guard reads controls, not
// these. Synthetic ids and routes only.

const HEAD = "FIORI  Customer-manageLineItems  system S4D/100  user U";
const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `  row ${i + from} #r${i + from}: "1000${i + from}" | "EUR"`).join("\n");
const filters = ['SFBMultiInput #Customer "Customer": "17"', 'SFBMultiInput #CompanyCode "Company Code": "1710"', 'DynamicDateRange #KeyDate "Key Date": "Today"', 'Button #btnGo "Go"', 'Button #btnFilters "Adapt Filters"'].join("\n");
const listPage = (route: string, body: string) => `${HEAD}\nPAGE Manage Customer Line Items (${route})\n${filters}\n${body}`;

describe("a route change in the same app", () => {
  test("a Go that adds the inner route: a diff, with the new PAGE line and a header that says the page changed", () => {
    const v = new Views();
    const before = listPage("#Customer-manageLineItems", `Table #Items "Items": columns: Doc | Curr (20 rows)\n${rows(20)}`);
    const after = listPage("#Customer-manageLineItems&/", `Table #Items "Items": columns: Doc | Curr (20 rows)\n${rows(18)}\n${rows(2, 30)}`);
    expect(sameScreen(before, after)).toBe(false);
    expect(sameApp(before, after)).toBe(true);
    expect(v.acted("s", before)).toStartWith("This is the whole screen.");
    const a = v.acted("s", after);
    expect(a).toStartWith("CHANGED ");
    expect(a).toContain("same app, the page changed; every other line is unchanged");
    expect(a).toContain("~ PAGE Manage Customer Line Items (#Customer-manageLineItems&/)");
    expect(a.length).toBeLessThan(after.length * 0.6);
  });

  test("a draft saved: the route and the fields' state change, most lines stay; a diff", () => {
    const v = new Views();
    const head = "FIORI  Customer-manage  system S4D/100  user U";
    const fields = (mode: string) => Array.from({ length: 20 }, (_, i) => `Input #F${i} "Field ${i}": "v${i}"  ${i < 3 ? mode : "(read-only)"}`).join("\n");
    const draft = `${head}\nPAGE New Customer - Customer (#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='',DraftUUID=guid'…c67bb740e000',IsActiveEntity=false))\nDRAFT this page is a draft\n${fields("(edit)")}\nButton #Save "Save"`;
    const saved = `${head}\nPAGE 17300099 - Customer (#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='17300099'))\n${fields("(read-only)")}\nButton #Edit "Edit"`;
    v.acted("s", draft);
    const a = v.acted("s", saved);
    expect(a).toStartWith("CHANGED ");
    expect(a).toContain("~ PAGE 17300099 - Customer (#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='17300099'))");
    expect(a).toContain("- DRAFT this page is a draft");
  });

  test("a list to an object page of the same app (most lines differ): the whole view", () => {
    const v = new Views();
    const head = "FIORI  SalesOrder-manageV2  system S4D/100  user U";
    const list = `${head}\nPAGE Manage Sales Orders (#SalesOrder-manageV2&/)\n${filters}\nTable #Items "Items": columns: Doc | Curr (20 rows)\n${rows(20)}`;
    const obj = `${head}\nPAGE Sales Order 1749 (#SalesOrder-manageV2&/SalesOrderManage('1749'))\n${Array.from({ length: 25 }, (_, i) => `Text #T${i} "Label ${i}": "x${i}"`).join("\n")}`;
    v.acted("s", list);
    expect(v.acted("s", obj)).toStartWith("This is the whole screen.");
  });

  test("another app, another header or other popups: not the same app", () => {
    const a = listPage("#Customer-manageLineItems", "Text #a \"A\"");
    expect(sameApp(a, a.replace("(#Customer-manageLineItems)", "(#Supplier-manageLineItems)"))).toBe(false);
    expect(sameApp(a, a.replace(HEAD, "FIORI  Supplier-manageLineItems  system S4D/100  user U"))).toBe(false);
    expect(sameApp(a, `${a.replace("(#Customer-manageLineItems)", "(#Customer-manageLineItems&/)")}\nPOPUP Dialog #dlg "Pick"`)).toBe(false);
    expect(sameApp(a, a.replace("(#Customer-manageLineItems)", "(#Customer-manageLineItems?Customer=17)"))).toBe(true);
    expect(sameApp(a.replace(/ \(#.*\)$/m, ""), a.replace(/ \(#.*\)$/m, ""))).toBe(false);
    expect(sameApp("TRANSACTION VA03\nWINDOW wnd[0]", "TRANSACTION VA03\nWINDOW wnd[0]")).toBe(false);
  });
});

describe("the PAGE line's route", () => {
  const page = (hash: string) => {
    installPage([new FakeControl({ type: "sap.m.Text", id: "t1", props: { text: "x" } })], { title: "P", hash });
    return /^PAGE .*$/m.exec(ui5Look({ compact: true }))?.[0];
  };

  test("an active entity's null DraftUUID and IsActiveEntity=true go; its keys stay", () => {
    expect(page("#Material-manage&/C_Product(Product='RM15',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)/")).toBe("PAGE P (#Material-manage&/C_Product(Product='RM15')/)");
    expect(page("#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000509',DraftUUID=guid'00000000-0000-0000-0000-000000000000')")).toBe("PAGE P (#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000509'))");
  });

  test("a draft's guid keeps its last group, and still reads as a draft", () => {
    const line = page("#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='',DraftUUID=guid'42010aa4-0003-1fd1-bce2-c67bb740e000',IsActiveEntity=false)");
    expect(line).toBe("PAGE P (#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='',DraftUUID=guid'…c67bb740e000',IsActiveEntity=false))");
    expect(page("#SupplierInvoice-create&/create/isSharedDraft=false/42010aa4-0003-1fd1-bce2-ecd0a8366000")).toBe("PAGE P (#SupplierInvoice-create&/create/isSharedDraft=false/…ecd0a8366000)");
    // An object's own key is kept whole (a RAP app keyed by UUID), and the full view keeps every guid.
    expect(page("#X-manage&/Obj(ID=3fa85f64-5717-4562-b3fc-2c963f66afa6,IsActiveEntity=true)")).toBe("PAGE P (#X-manage&/Obj(ID=3fa85f64-5717-4562-b3fc-2c963f66afa6))");
    expect(page("#X-manage&/Obj(3fa85f64-5717-4562-b3fc-2c963f66afa6)")).toBe("PAGE P (#X-manage&/Obj(3fa85f64-5717-4562-b3fc-2c963f66afa6))");
    installPage([new FakeControl({ type: "sap.m.Text", id: "t1", props: { text: "x" } })], { title: "P", hash: "#C-manage&/X(DraftUUID=guid'42010aa4-0003-1fd1-bce2-899cc5970000')" });
    expect(ui5Look({ compact: false })).toContain("DraftUUID=guid'42010aa4-0003-1fd1-bce2-899cc5970000'");
    // Two drafts of one app keep two PAGE lines.
    expect(page("#C-manage&/X(DraftUUID=guid'42010aa4-0003-1fd1-bce2-899cc5970000')")).not.toBe(page("#C-manage&/X(DraftUUID=guid'42010aa4-0003-1fd1-bce2-c67bb740e000')"));
  });

  test("the launchpad's sap-* parameters go; the app's own parameters and its inner route stay", () => {
    expect(page("#AccountingDocument-manage?AccountingDocument=1800000000&CompanyCode=1710&sap-app-origin-hint=&sap-navigation-scope-filter=x")).toBe("PAGE P (#AccountingDocument-manage?AccountingDocument=1800000000&CompanyCode=1710)");
    expect(page("#SupplierInvoice-display?sap-app-origin-hint=&FiscalYear=2019&/display")).toBe("PAGE P (#SupplierInvoice-display?FiscalYear=2019&/display)");
    expect(page("#A-display?sap-app-origin-hint=&/x")).toBe("PAGE P (#A-display&/x)");
    expect(page("#SalesOrder-manageV2&/")).toBe("PAGE P (#SalesOrder-manageV2&/)");
  });
});

describe("the action log", () => {
  test("a wait that ended well and soon is left out; a slow or troubled one stays", () => {
    expect(trimNote("key Enter; idle (waitForUI5, 1012 ms)", undefined, true)).toBe("key Enter");
    expect(trimNote("key Enter; idle (busy state, 40 ms)", undefined, false)).toBe("key Enter");
    expect(trimNote(`key Enter; idle (waitForUI5, ${SLOW_MS + 10} ms)`, undefined, true)).toBe(`key Enter; idle (waitForUI5, ${SLOW_MS + 10} ms)`);
    for (const n of ["key Enter; idle (busy state; UI5 still waits on a timer, 15020 ms)", "key Enter; idle (requests and busy state, 5100 ms)", "key Enter; idle (waitForUI5, 900 ms; still shown as busy and not waited for: x)", "key Enter; busy: #x after 30000 ms"])
      expect(trimNote(n, undefined, true)).toBe(n);
    expect(trimNote('key Enter; idle (waitForUI5, 1 ms); a "Scan a Barcode" dialog was open: closed, nothing scanned; idle (waitForUI5, 2 ms)', undefined, true)).toBe('key Enter; a "Scan a Barcode" dialog was open: closed, nothing scanned');
  });

  test("Fiori: the type and id go when the id is the agent's, or a tail of it; else they stay", () => {
    expect(trimNote("press Button #btnGo; idle (waitForUI5, 1013 ms)", "btnGo", true)).toBe("press");
    expect(trimNote("press Button #btnGo", "#btnGo", true)).toBe("press");
    expect(trimNote("press Button #btnGo", "app.ex.lineitems.display.SmartFilterBar-btnGo", true)).toBe("press");
    expect(trimNote("check ColumnListItem #it3 -> checked", "it3", true)).toBe("check -> checked");
    // A row of a table, a control other than the one written, a tail not cut at a separator, another surface.
    expect(trimNote("press ColumnListItem #__item7-__clone3", "Items", true)).toBe("press ColumnListItem #__item7-__clone3");
    expect(trimNote("press Button #Field", "X::Field-input", true)).toBe("press Button #Field");
    expect(trimNote("press Button #Go", "btnGo", true)).toBe("press Button #Go");
    expect(trimNote("press Button #btnGo", "btnGo", false)).toBe("press Button #btnGo");
  });

  test("through sap_act: the log line is short; a Save pressed by its short id is still refused under SAP_WRITE=off", async () => {
    const o = await openFiori(ORDER_EN, "draft");
    const LR = "app.ex.lineitems.display";
    const SAVE = "app.ex.obj::ObjectPage--fe::FooterBar::StandardAction::Save";
    o.world.controls = [
      new FakeControl({ type: "sap.m.Button", id: `${LR}.SmartFilterBar-btnGo`, isA: ["sap.m.Button"], props: { text: "Go", enabled: true }, handlers: { press: ["onGo"] } }),
      new FakeControl({ type: "sap.m.Button", id: SAVE, isA: ["sap.m.Button"], props: { text: "Save", enabled: true }, handlers: { press: ["onSave"] } }),
    ];
    installPage(o.world.controls as FakeControl[]);
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const act = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const go = await act({ actions: [{ do: "press", id: "btnGo" }] });
    expect(go.error).toBe(false);
    expect(go.text).toMatch(/^1\. press$/m);
    expect(go.text).not.toContain("idle (");
    for (const id of ["Save", SAVE]) {
      const r = await act({ actions: [{ do: "press", id }] });
      expect([id, r.error, r.text.includes("writes are off")]).toEqual([id, true, true]);
    }
    expect(o.sent()).toEqual([`click ${LR}.SmartFilterBar-btnGo`]);
  });
});
