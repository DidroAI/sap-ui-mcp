/**
 * Wrong answers the product once gave, each a named test: the fixed ones
 * (CHANGELOG "Fixed", git log) that had no test of their own. The rest are
 * pinned where they were fixed; test/contract/README.md lists where.
 *
 * Name: REG-<method>-<n>, what was wrong, and where it was fixed.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { disconnectChrome } from "../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../src/guard/action.js";
import { DiagDecoder } from "../../src/surfaces/diag/decoder/decoder.js";
import type { DiagTable } from "../../src/surfaces/diag/decoder/index.js";
import type { SessionsFacts, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { parseScreen } from "../../src/view/screen.js";
import { webguiSurface } from "../../src/surfaces/webgui/index.js";
import { cookieIdentity } from "../../src/surfaces/webgui/screen.js";
import { devToolsActivePort } from "../helpers/devtools-port.js";
import { areaLevel, areaName, elem, elementList, END, message, RESET, screenHead, tableControl } from "../surfaces/diag/decoder/build.js";
import { openDiag } from "./methods/diag.js";
import { SapGuiWorld } from "./methods/sapgui.js";
import { CHROME, closeChrome, openWebGui } from "./methods/webgui.js";
import { ORDER_EN } from "./scenario.js";
import { parseGrid } from "../../src/view/grid.js";

afterAll(closeChrome);

describe("SDK", () => {
  test("REG-sdk-1: sap.grid read no rows of a DIAG table control and took 'Item VBAP-POSNR' for a column title (fixed with the contract suite)", () => {
    const text = [
      "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)  USER TESTER  MODE 0",
      'WINDOW 0  "Create Standard Order: Overview"  area 20x100',
      'r8  table TC "All items"  9 rows (2 with data on show), 5 columns: Item VBAP-POSNR | Material VBAP-MATNR | Description VBAP-ARKTX | Description VBAP-KDMAT | VBAP-ZZX | right of the edge, open: Plant | (40 more, empty and read-only in the rows on show)',
      "  row 0 r10: Item=10; Material=[M-01]; Description(VBAP-ARKTX)=Bolt; Description(VBAP-KDMAT)=B-1; (VBAP-ZZX)=x",
      "  row 1 r11: Item=20; Material=[M-02] (typed, sent with the next Enter)",
      "  (7 empty rows below, from r12, open for input)",
    ].join("\n");
    const g = parseGrid(text, "TC");
    expect(g.total).toBe(9);
    expect(g.columns).toEqual(["VBAP-POSNR", "VBAP-MATNR", "VBAP-ARKTX", "VBAP-KDMAT", "VBAP-ZZX"]);
    expect(g.titles).toEqual(["Item", "Material", "Description", "Description", "VBAP-ZZX"]);
    expect(g.rows.map((r) => [r.n, ...r.cells])).toEqual([
      [0, "10", "M-01", "Bolt", "B-1", "x"],
      [1, "20", "M-02", "", "", ""],
    ]);
  });

  /** The items table of the DIAG scenario as sap.grid reads it, through the real decoder, view and driver, after `edit`. */
  async function diagGrid(edit: (t: DiagTable) => void) {
    const o = await openDiag(ORDER_EN, "display");
    const t = o.world.current.windows[0]?.tables[0] as DiagTable;
    edit(t);
    const view = await o.driver.look({ compact: true, id: "TC_ITEMS" });
    const g = parseGrid(view, "TC_ITEMS");
    return { view, titles: g.titles, rows: g.rows.map((r) => r.cells) };
  }
  const col = (t: DiagTable, name: string) => t.columns.find((c) => c.name === name) as DiagTable["columns"][number];
  const ROWS = ORDER_EN.display.items.rows;

  test("REG-sdk-1: a column with an icon or no title, named by its tooltip, keeps its cells (review of #55)", async () => {
    const { view, titles, rows } = await diagGrid((t) => Object.assign(col(t, "VBAP-MATNR"), { title: "", tooltip: "Material" }));
    // The view names the cells as its head names the column.
    expect(view).toContain("Material VBAP-MATNR");
    expect(view).toContain("row 0 r10: Item=10; Material=M-01; Quantity=5");
    expect({ titles, rows }).toEqual({ titles: ["Item", "Material", "Quantity"], rows: ROWS });
  });

  test("REG-sdk-1: a tooltip that is another column's title takes no value of that column, also where its own cell is empty", async () => {
    const { view, rows } = await diagGrid((t) => Object.assign(col(t, "VBAP-KWMENG"), { title: "", tooltip: "Item" }));
    expect(view).toContain("row 0 r10: Item(VBAP-POSNR)=10; Material=M-01; Item(VBAP-KWMENG)=5");
    expect(rows).toEqual(ROWS);
  });

  test("REG-sdk-1: a column with neither title nor tooltip is read by its SAP name", async () => {
    const { view, rows } = await diagGrid((t) => Object.assign(col(t, "VBAP-KWMENG"), { title: "", tooltip: "" }));
    expect(view).toContain("(VBAP-KWMENG)=5");
    expect(rows).toEqual(ROWS);
  });

  test("REG-sdk-1: a cell whose text holds \"; \", or another column's handle, is read whole and overwrites no other column", async () => {
    const { rows } = await diagGrid((t) => {
      Object.assign(t.rows[0]?.cells[1] ?? {}, { text: "Bolt; M8x20; Quantity=9" });
      Object.assign(t.rows[0]?.cells[2] ?? {}, { text: "5; approx." });
      Object.assign(t.rows[1]?.cells[1] ?? {}, { text: "Nut; M8", input: true });
      Object.assign(t.rows[1]?.cells[2] ?? {}, { text: "2; Material=X" });
    });
    expect(rows[0]).toEqual(["10", "Bolt; M8x20; Quantity=9", "5; approx."]);
    expect(rows[1]).toEqual(["20", "Nut; M8", "2; Material=X"]);
  });

  test("REG-sdk-1: a column whose title another column shares, which the head leaves out, keeps its cells (round 2 of #55)", async () => {
    // Quantity takes Material's title, and is empty and read-only in the rows on show: the head leaves it out.
    const { view, rows } = await diagGrid((t) => {
      Object.assign(col(t, "VBAP-KWMENG"), { title: "Material" });
      for (const r of t.rows) Object.assign(r.cells[2] ?? {}, { text: "" });
    });
    expect(view).toContain("3 columns: Item VBAP-POSNR | Material VBAP-MATNR | (1 more, empty and read-only in the rows on show)\n  row 0 r10: Item=10; Material=M-01\n");
    expect(rows).toEqual(ROWS.map((r) => r.slice(0, 2)));
    // The recorder's reader of the DIAG view finds the same cells.
    const o = await openDiag(ORDER_EN, "display");
    Object.assign(col(o.world.current.windows[0]?.tables[0] as DiagTable, "VBAP-KWMENG"), { title: "Material" });
    for (const r of o.world.current.windows[0]?.tables[0]?.rows ?? []) Object.assign(r.cells[2] ?? {}, { text: "" });
    expect(parseScreen(await o.driver.look({ compact: false })).controls.find((c) => c.id === "VBAP-MATNR[0]")?.value).toBe("M-01");
  });

  test("REG-sdk-1: a DIAG head is read in linear time (CodeQL js/polynomial-redos: /^(.*?) ?(\\S+)$/ took seconds)", () => {
    // A long title before the SAP name: the old regex tried every split of it, each running to the end.
    const hostile = `r8  table TC  1 rows (1 with data on show), 2 columns: ${"!".repeat(100_000)} y | ${"! ".repeat(50_000)}x\n  row 0 r10: ${"! ".repeat(50_000)}`;
    const t0 = performance.now();
    const g = parseGrid(hostile, "TC");
    expect(performance.now() - t0).toBeLessThan(500);
    expect(g.columns).toEqual(["y", "x"]);
  });

  test("REG-sdk-2: a Fiori head is read in linear time, with a title of many parentheses and no count", () => {
    for (const fiori of [`Table #t ${"(".repeat(50_000)} columns: ${" (".repeat(50_000)}A (1 rows)`, `Table #t columns: ${" (".repeat(50_000)}A`]) {
      const t0 = performance.now();
      parseGrid(fiori, "t");
      expect(performance.now() - t0).toBeLessThan(500);
    }
    expect(parseGrid(`Table #t columns: ${" (".repeat(5)}A (1 rows)`, "t").total).toBe(1);
  });

  test("REG-sdk-2: sap.grid read no rows of a Fiori table, also for a range: cell() said the row was not there (fixed with the contract suite)", () => {
    const text = [
      "FIORI  SalesOrder-manage  system S4D/100  user TESTER",
      "PAGE Sales Orders",
      "Table #items columns: Sales Order | Net Value | Status (7090 rows, 20 loaded; rows 0-1 here)",
      "  row 0 #items-row-0: 7708 | 35.10 USD | Open",
      "  row 1 #items-row-1: 7707 |  | Completed",
    ].join("\n");
    const g = parseGrid(text, "items");
    expect({ found: g.found, total: g.total, titles: g.titles, columns: g.columns }).toEqual({ found: true, total: 7090, titles: ["Sales Order", "Net Value", "Status"], columns: ["Sales Order", "Net Value", "Status"] });
    expect(g.rows.map((r) => [r.n, ...r.cells])).toEqual([
      [0, "7708", "35.10 USD", "Open"],
      [1, "7707", "", "Completed"],
    ]);
    // Read alone without a range, a Fiori table gives its head: no rows, and not "not found".
    expect(parseGrid("FIORI  X\nTable #items columns: Sales Order | Status (7090 rows)", "items")).toMatchObject({ found: true, rows: [], total: 7090 });
  });

  test("REG-sdk-2: a labelled Fiori table, one without a row count, and one with a note after its count read as the others (review of #55)", () => {
    // Fiori elements labels its tables by their header ("Sales Orders (7,090)"): the label comes before "columns:".
    const labelled = parseGrid('Table #LineItem-innerTable "Sales Orders (7,090)": columns: Sales Order | Net Value (7090 rows)', "LineItem-innerTable");
    expect(labelled).toMatchObject({ found: true, titles: ["Sales Order", "Net Value"], total: 7090, rows: [] });
    // A binding that gives no length: the head says how many rows are loaded, which is no total.
    const loaded = parseGrid(["Table #items columns: Item | Amount (EUR) (2 loaded; rows 0-1 here)", "  row 0 #items-row-0: 10 | 5,00", "  row 1 #items-row-1: 20 | "].join("\n"), "items");
    expect({ titles: loaded.titles, total: loaded.total, rows: loaded.rows.map((r) => r.cells) }).toEqual({ titles: ["Item", "Amount (EUR)"], total: undefined, rows: [["10", "5,00"], ["20", ""]] });
    const stale = parseGrid("Table #table columns: Item | Status (12 rows, 12 loaded) (STALE: the filters changed after these rows were read; press Go to read them again)", "table");
    expect({ titles: stale.titles, total: stale.total }).toEqual({ titles: ["Item", "Status"], total: 12 });
    // A grid table with a total row (bench 2026-12-07): its count, then what it draws; the total row is no row.
    const grid = parseGrid(["AnalyticalTable #items columns: Entry | Amount (30 rows and a total row, 12 drawn; rows 0-0 here)", "  row 0 #items-rows-row0: 94 | 1.00 USD", "  total #items-rows-row12:  | 9.00 USD"].join("\n"), "items");
    expect({ titles: grid.titles, total: grid.total, rows: grid.rows.map((r) => r.cells) }).toEqual({ titles: ["Entry", "Amount"], total: 30, rows: [["94", "1.00 USD"]] });
  });

  test("REG-sdk-1: the SAP GUI and Web GUI formats read as before", () => {
    const grid = parseGrid('wnd[0]/usr/cntlGRID1/shellcont/shell  grid  2 rows, columns: VBELN=Sales Doc. | NETWR=Net Value\n  row 0: 4700 | 100.00\n  row 1: 4701 | 200.00', "GRID1");
    expect(grid.rows.map((r) => r.cells)).toEqual([["4700", "100.00"], ["4701", "200.00"]]);
    const table = parseGrid("tblT  table  rows 2 (visible 2)\n  columns: 0 Item=txtVBAP-POSNR (read-only), 1 Rej=chkVBAP-ABGRU\n  row 0: Item=10; Rej [x]\n  row 1: Item=20", "tblT");
    expect(table.rows.map((r) => r.cells)).toEqual([["10", "true"], ["20", ""]]);
  });
});

describe("Windows scripting", () => {
  test("REG-sapgui-1: a session of a connection opened by connection string was named by its connection id, not its system (4080dc1)", async () => {
    const world = new SapGuiWorld(ORDER_EN, "display");
    const base = world.transport();
    const transport: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        if (op !== "sessions") return base.request<T>(op, params);
        const all = await base.request<SessionsFacts>("sessions");
        return { ...all, connections: all.connections.map((c) => ({ ...c, description: "" })) } as T;
      },
      close() {},
    };
    const [info] = await sapguiSurface({}, { platform: "win32", transport }).discover();
    expect(info?.where).toBe("SAP GUI DEM (100), session 1");
  });
});

describe("DIAG", () => {
  test("REG-diag-1: a popup SAP GUI draws itself, which the traffic does not describe, was not explained (0.3.0)", async () => {
    // The input host finds a second window of SAP GUI it was not told of, and refuses the input there.
    const o = await openDiag(ORDER_EN, "display", (op) => {
      if (op === "act") throw new HostError("POPUP: a popup is open; answer it first");
    });
    const e = (await o.driver.act(normalizeAction({ do: "key", key: 3 })).catch((x: unknown) => x)) as Error;
    expect(e.message).toBe(
      'a popup is open; answer it first. SAP GUI shows a popup this reader did not get from the traffic (a message SAP GUI draws itself): see it with sap_screenshot, and close it with Enter ({"do":"key","key":0}) or Cancel (key 12).',
    );
  });

  test("REG-diag-2: the rows of a table control sit right under its column titles, one row lower when it has a title (0.3.0; the untitled table was not pinned)", () => {
    const rowsOf = (title: string) => {
      const d = new DiagDecoder();
      d.push(
        1,
        message([
          ...screenHead({ tcode: "VA01", program: "SAPMV45A", dynpro: "4001" }),
          RESET,
          elementList(elem.label(2, 1, "Order")),
          RESET,
          areaLevel(5, 5, 1, 60, 6),
          areaName("TC", "SAPMV45A", "4001"),
          ...tableControl({ program: "SAPMV45A", name: "TC", title, columns: [{ name: "VBAP-POSNR", title: "Item", width: 6, etype: 131 }], rows: [{ values: ["10"] }, { values: ["20"] }] }),
          END,
        ]),
      );
      return d.screen()?.windows[0]?.tables[0]?.rows.map((r) => r.row);
    };
    expect(rowsOf("")).toEqual([6, 7]);
    expect(rowsOf("All items")).toEqual([7, 8]);
  });
});

describe("Web GUI, without a browser", () => {
  test("REG-webgui-1: SAP's session cookie names a tab's system only when it is the only one for the address (7dfabb3)", async () => {
    const page = (names: string[]) => ({ context: () => ({ cookies: async () => names.map((name) => ({ name, value: "x" })) }) }) as never;
    expect(await cookieIdentity(page(["SAP_SESSIONID_S4H_300", "sap-usercontext"]), "https://sap.test/")).toEqual({ system: "S4H", client: "300" });
    expect(await cookieIdentity(page(["SAP_SESSIONID_S4H_300", "SAP_SESSIONID_ECC_100"]), "https://sap.test/")).toEqual({});
    expect(await cookieIdentity(page([]), "https://sap.test/")).toEqual({});
  });
  test("REG-webgui-2: two logons to two clients of one host hid the Web Dynpro tab; the address's sap-client names the tab's (GitHub #183)", async () => {
    const page = (names: string[]) => ({ context: () => ({ cookies: async () => names.map((name) => ({ name, value: "x" })) }) }) as never;
    const two = page(["SAP_SESSIONID_DEV_100", "SAP_SESSIONID_DEV_110", "sap-usercontext"]);
    expect(await cookieIdentity(two, "https://sap.test/sap/bc/webdynpro/sap/app?sap-client=110")).toEqual({ system: "DEV", client: "110" });
    expect(await cookieIdentity(two, "https://sap.test/sap/bc/webdynpro/sap/app?SAP-Client=100")).toEqual({ system: "DEV", client: "100" });
    expect(await cookieIdentity(two, "https://sap.test/sap/bc/webdynpro/sap/app")).toEqual({});
    // Two systems with one client on one host: the cookie cannot tell.
    expect(await cookieIdentity(page(["SAP_SESSIONID_DEV_100", "SAP_SESSIONID_QAS_100"]), "https://sap.test/?sap-client=100")).toEqual({});
    // The only cookie is of another client than the address's: another logon's, not this tab's.
    expect(await cookieIdentity(page(["SAP_SESSIONID_DEV_100"]), "https://sap.test/?sap-client=110")).toEqual({});
  });
});

describe.skipIf(!CHROME)("Web GUI", () => {
  test("REG-webgui-1: a logon tab was named after another tab's system from SAP's session cookie ('S4H (300)', live 2026-11-23; 7dfabb3)", async () => {
    const logon = `<!doctype html><html><body><form name="loginForm"><input id="sap-user" name="sap-user"><input type="password" id="sap-password" name="sap-password"></form>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:''}"></div></body></html>`;
    const site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(logon, { headers: { "content-type": "text/html", "set-cookie": "SAP_SESSIONID_S4H_300=abc; Path=/" } }),
    });
    const dir = await mkdtemp(join(tmpdir(), "contract-logon-"));
    try {
      const context = await chromium.launchPersistentContext(dir, { executablePath: CHROME as string, args: ["--remote-debugging-port=0", "--no-sandbox"] });
      try {
        const tab = context.pages()[0] ?? (await context.newPage());
        await tab.goto(new URL("/sap/bc/gui/sap/its/webgui?sap-client=100", site.url).href);
        expect((await context.cookies()).map((c) => c.name)).toContain("SAP_SESSIONID_S4H_300");
        const { port } = await devToolsActivePort(dir);
        const found = await webguiSurface({ SAP_CHROME_CDP: `http://127.0.0.1:${port}` }).discover();
        const info = found.find((s) => s.url?.includes("/sap/bc/gui/sap/its/webgui"));
        expect(info).toBeDefined();
        expect(info?.system).toBeUndefined();
        expect(info?.client).toBe("100");
      } finally {
        await disconnectChrome();
        await context.close();
      }
    } finally {
      site.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("REG-webgui-2: a value help filter drawn twice while the S/4HANA 2025 dialog draws was listed twice (962d772)", async () => {
    const o = await openWebGui(ORDER_EN, "display");
    try {
      const sid = "{ModalNo:1,SID:'wnd[1]/usr/subSEARCH/shlpMATNR',Type:'GuiSearchHelpHeaderItem',LabelledBy:'Material'}";
      const filter = `<div lsdata="{0:'x',20:${sid}}"><input value="M-0*"></div>`;
      await o.page.evaluate((markup) => {
        const p = document.createElement("div");
        p.innerHTML = markup;
        document.body.append(p);
      }, `<div ct="PW" id="P2" lsdata="{0:'x',5:{ModalNo:1,SID:'wnd[1]',Type:'GuiModalWindow'}}"><span class="urPWTitleText">Material</span>${filter}${filter}</div>`);
      const view = (await o.driver.look({ compact: false })).split("\n");
      expect(view.filter((l) => l.startsWith("wnd[1]/usr/subSEARCH/shlpMATNR  field"))).toEqual(['wnd[1]/usr/subSEARCH/shlpMATNR  field  Material = "M-0*"  (edit)']);
    } finally {
      await o.close?.();
    }
  }, 30_000);
});
