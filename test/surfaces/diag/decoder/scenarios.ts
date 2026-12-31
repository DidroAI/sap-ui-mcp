/**
 * Synthetic DIAG traffic for whole screens, in place of captures: the screens
 * the decoder tests (screens.test.ts) and the agent flows
 * (test/surfaces/diag/flows.ts) replay. Written from scratch with the builders
 * of build.ts; no bytes, names or data from any SAP system. The transaction
 * codes and SAP field names are those the screens have in SAP, since agents
 * read and write them; every value (orders, customers, materials, amounts)
 * is made up.
 *
 * Each scenario is the traffic of a few dialog steps, as the router sees it:
 * chunks from SAP (dir 1) and from SAP GUI (dir 0).
 */
import { areaLevel, areaName, elem, elementList, END, idItem, keys, menus, message, Queue, queueAnswer, RESET, rfcItem, screenHead, sessionInfo, tabList, tableControl, type TableColumn, tabstripHeader, windowStart } from "./build.js";

export type Chunk = { dir: 0 | 1; bytes: Buffer };

const sap = (bytes: Buffer): Chunk => ({ dir: 1, bytes });
const gui = (bytes: Buffer): Chunk => ({ dir: 0, bytes });

/** The status bar: type, text, message class and number. */
const status = (type: string, text: string, id: string, number: string): Buffer[] => [sessionInfo(0x0b, `${type}: ${text}`), idItem(0x0c, 0x03, [type, id.padEnd(20), number, " "].join("\0"))];

const ROWS = 26;
const COLS = 185;

/** Head of a sales order screen. */
const head = (tcode: string, program: string, dynpro: string, title: string) => screenHead({ tcode, program, dynpro, title, rows: ROWS, cols: COLS });

const SALES_MENU = menus(1, [
  [[1], "Sales document"],
  [[2], "Edit"],
  [[3], "Goto"],
  [[4], "Extras"],
  [[5], "System"],
  [[6], "Help"],
]);

// ---- VA03, initial screen: a mistyped order, then a number too long ----

const searchElements = (o: { order: string; update?: boolean }) =>
  o.update
    ? elementList(
        elem.unsent(2, 1, 10, { readOnly: true }),
        elem.name(2, 1, "RV45A-TXT_VBELN"),
        elem.field(2, 22, o.order, { width: 10 }),
        elem.name(2, 22, "VBAK-VBELN"),
        elem.unsent(5, 1, 18, { label: true }),
        elem.unsent(5, 22, 20),
        elem.name(5, 22, "RV45S-BSTNK"),
        elem.unsent(6, 1, 13, { label: true }),
        elem.unsent(6, 22, 10),
        elem.name(6, 22, "RV45S-KUNNR"),
      )
    : elementList(
        elem.field(2, 1, "Order", { output: true, width: 10 }),
        elem.name(2, 1, "RV45A-TXT_VBELN"),
        elem.field(2, 22, o.order, { width: 10 }),
        elem.name(2, 22, "VBAK-VBELN"),
        elem.frame(4, 0, 6, 80, "Search Criteria"),
        elem.label(5, 1, "Purchase Order No."),
        elem.field(5, 22, "", { width: 20 }),
        elem.name(5, 22, "RV45S-BSTNK"),
        elem.label(6, 1, "Sold-To Party"),
        elem.field(6, 22, "", { width: 10 }),
        elem.name(6, 22, "RV45S-KUNNR"),
        elem.button(12, 1, "Search", "SUCH"),
        elem.name(12, 1, "BT_SUCH"),
      );

const searchScreen = (order: string) =>
  message(
    [
      ...head("VA03", "SAPMV45A", "0102", "Display Sales Order: Initial Screen"),
      SALES_MENU,
      keys(4, [
        [3, "Back"],
        [4, "Possible Entries"],
        [12, "Cancel"],
        [15, "Exit"],
      ]),
      keys(3, [[5, "Sales", "Sales overview"]]),
      RESET,
      searchElements({ order }),
      END,
    ],
    { compress: true },
  );

/** The same screen again with only what changed: the order number, and the error in the status bar. */
const searchError = (order: string, text: string, id: string, number: string) => message([windowStart({ rows: ROWS, cols: COLS, update: true }), RESET, searchElements({ order, update: true }), ...status("E", text, id, number), END], { compress: true });

/** VA03's initial screen, then two errors on it (SAP sends only what changed). */
export const orderSearch = (): Chunk[] => [
  sap(searchScreen("")),
  sap(searchError("98765432", "Sales document 98765432 is not in the database or has been archived", "V1", "302")),
  sap(searchError("98765432", "Input too long for internal field (length 10)", "SY", "356")),
];

// ---- VA03 / VA02, overview: the item table ----

/** The item table's columns: a few with data, then many SAP sends empty and read-only. */
const ITEM_COLUMNS: TableColumn[] = [
  { name: "VBAP-POSNR", title: "Item", width: 6 },
  { name: "RV45A-MABNR", title: "Material", width: 18 },
  { name: "RV45A-KWMENG", title: "Order Quantity", width: 15 },
  { name: "VBAP-VRKME", title: "Un", width: 3 },
  { name: "VBAP-ARKTX", title: "Description", width: 40 },
  { name: "VBAP-NETWR", title: "Net value", width: 15 },
  { name: "VBAP-WAERK", title: "Doc. Currency", width: 5 },
  ...Array.from({ length: 33 }, (_, i): TableColumn => ({ name: `VBAP-ZZ${String(i + 1).padStart(2, "0")}`, title: `Extra ${i + 1}`, width: 8 })),
];
const ITEMS = [
  ["    10", "WIDGET-A", "300", "PC", "Synthetic widget, large", "4.500.000,00", "EUR"],
  ["    20", "WIDGET-B", "12", "PC", "Synthetic widget, small", "96.000,00", "EUR"],
];
const pad = (values: string[]) => [...values, ...Array.from({ length: ITEM_COLUMNS.length - values.length }, () => "")];
/** Lines of the table with no item: SAP sends them as hidden templates of underscores. */
const template = () => ({ values: ITEM_COLUMNS.map((c) => "_".repeat(c.width)), hidden: true });

const ORDER_MENU = [SALES_MENU, keys(4, [
  [2, "Item"],
  [3, "Back"],
  [11, "Save"],
  [12, "Cancel"],
  [15, "Exit"],
]), keys(3, [[5, "Display document flow"], [6, "Display sold-to party"]])];

function overview(o: { tcode: "VA03" | "VA02"; first: number; rows: { values: string[]; hidden?: boolean; readOnly?: boolean }[] }): Buffer {
  const change = o.tcode === "VA02";
  const title = `${change ? "Change" : "Display"} Standard Order 4711: Overview`;
  const field = (row: number, col: number, name: string, text: string, width: number) => [elem.field(row, col, text, { width, readOnly: !change }), elem.name(row, col, name)];
  const out = (row: number, col: number, name: string, text: string, width: number) => [elem.field(row, col, text, { width, output: true }), elem.name(row, col, name)];
  return message(
    [
      ...head(o.tcode, "SAPMV45A", "4001", title),
      ...ORDER_MENU,
      RESET,
      elementList(
        ...out(0, 0, "RV45A-TXT_VBELN", "Standard Order", 16),
        ...out(0, 17, "VBAK-VBELN", "4711", 10),
        elem.label(0, 40, "Net value"),
        ...out(0, 56, "VBAK-NETWR", "4.596.000,00", 15),
        ...out(0, 78, "VBAK-WAERK", "EUR", 5),
        elem.label(1, 0, "Sold-To Party"),
        ...out(1, 17, "KUAGV-KUNNR", "CUST-01", 10),
        ...out(1, 29, "KUAGV-TXTPA", "Example Trading Ltd / 1 Sample Street / Testville", 50),
        elem.label(3, 0, "Purch. Order No."),
        ...field(3, 17, "VBKD-BSTKD", "PO-0001", 20),
        elem.label(3, 40, "PO Date"),
        ...field(3, 56, "VBKD-BSTDK", "15.03.2026", 10),
      ),
      RESET,
      areaLevel(5, 16, 0, 180, 7),
      areaName("TCTRL_U_ERF_AUFTRAG", "SAPMV45A", "4900"),
      ...tableControl({ program: "SAPMV45A", name: "TCTRL_U_ERF_AUFTRAG", title: "All items", columns: ITEM_COLUMNS, rows: o.rows, total: ITEMS.length + (change ? 1 : 0), first: o.first }),
      ...(change ? [] : status("S", "Consider the subsequent documents", "V1", "081")),
      END,
    ],
    { compress: true },
  );
}

/** VA03's overview: two items, both read-only (they share one cell description), and two empty template lines. */
export const orderItems = (): Chunk[] => [sap(overview({ tcode: "VA03", first: 0, rows: [{ values: pad(ITEMS[0] as string[]), readOnly: true }, { values: pad(ITEMS[1] as string[]), readOnly: true }, template(), template()] }))];

/** VA02's overview scrolled down one line: the first line on show is item 20. */
export const orderChange = (): Chunk[] => [sap(overview({ tcode: "VA02", first: 1, rows: [{ values: pad(ITEMS[1] as string[]) }, template(), template(), template()] }))];

// ---- ME23N: a purchase order in a second session ----

/** ME23N's header and items: a dropdown with a function code, buttons and tabs, an item table without a title with a push button in each row. */
export const purchaseOrder = (): Chunk[] => {
  const columns: TableColumn[] = [
    { name: "MEPO1211-MSG", title: "St", width: 4, etype: 115 },
    { name: "MEPO1211-EBELP", title: "Itm", width: 5 },
    { name: "MEPO1211-EMATN", title: "Material", width: 18 },
    { name: "MEPO1211-TXZ01", title: "Short Text", width: 40 },
    { name: "MEPO1211-MENGE", title: "PO Quantity", width: 13 },
    { name: "MEPO1211-MEINS", title: "OUn", width: 3 },
    { name: "MEPO1211-NETPR", title: "Net Price", width: 13 },
    { name: "MEPO1211-WAERS", title: "Currency", width: 5 },
  ];
  const empty = () => ({ values: columns.map(() => "") });
  const screen = message(
    [
      ...head("ME23N", "SAPLMEGUI", "0014", "Standard PO 4500000001 Created by TESTER"),
      menus(1, [
        [[1], "Purchase Order"],
        [[2], "Edit"],
        [[3], "Goto"],
        [[4], "System"],
        [[5], "Help"],
      ]),
      keys(4, [
        [3, "Back"],
        [12, "Cancel"],
        [29, "Collapse Header"],
      ]),
      keys(3, [[7, "Display/Change"]]),
      RESET,
      elementList(
        elem.dropdown(0, 4, "NB", "0123456789ABCDEF0123456789ABCDEF", "MEDOCTYPE"),
        elem.name(0, 4, "MEPO_TOPLINE-BSART"),
        elem.field(0, 25, "4500000001", { width: 10, output: true }),
        elem.name(0, 25, "MEPO_TOPLINE-EBELN"),
        elem.button(1, 0, "@3T\\QCollapse Header Ctrl+F5@", "MEV4000BUTTON"),
        elem.name(1, 0, "DYN_4000-BUTTON"),
      ),
      RESET,
      areaLevel(8, 1, 2, 120, 8),
      areaName("HEADER_DETAIL", "SAPLMEGUI", "0014"),
      tabstripHeader("HEADER_DETAIL", "TABHDT10", 2),
      tabList(elem.tab(0, "Conditions", "TABHDT2"), elem.tab(1, "Org. Data", "TABHDT10", true)),
      RESET,
      areaLevel(8, 1, 2, 120, 8),
      areaName("HEADER_DETAIL", "SAPLMEGUI", "0014"),
      areaLevel(9, 2, 1, 118, 6),
      areaName("SUB1", "SAPLMEGUI", "1222"),
      elementList(
        elem.label(0, 1, "Purch. Org."),
        elem.field(0, 18, "1000", { width: 4, output: true }),
        elem.name(0, 18, "MEPO1222-EKORG"),
        elem.field(0, 24, "Sample Purchasing Org", { width: 25, output: true }),
        elem.name(0, 24, "MEPO1222-EKOTX"),
      ),
      RESET,
      areaLevel(5, 11, 0, 180, 4),
      areaName("TC_1211", "SAPLMEGUI", "1211"),
      ...tableControl({ program: "SAPLMEGUI", name: "TC_1211", title: "", columns, rows: [{ values: ["@5B@", "    10", "GADGET-1", "Synthetic gadget", "5", "PC", "210,50", "EUR"], readOnly: true }, empty(), empty()], total: 3 }),
      END,
    ],
    { mode: 1, compress: true },
  );
  return [sap(screen)];
};

// ---- MB52: a selection screen with radio buttons ----

/** MB52's selection screen, as SAP sends it again after Execute with the values typed: ranges, a checkbox, and two radio buttons with a function code. */
export const stockSelection = (): Chunk[] => {
  const range = (row: number, name: string, text: string, value: string) => [
    elem.field(row, 2, text, { output: true, width: 30 }),
    elem.name(row, 2, `%_${name}_%_APP_%-TEXT`),
    elem.field(row, 34, value, { width: 18 }),
    elem.name(row, 34, `${name}-LOW`),
    elem.field(row, 59, "", { width: 18 }),
    elem.name(row, 59, `${name}-HIGH`),
  ];
  const screen = message(
    [
      ...head("MB52", "RM07MLBS", "1000", "Display Warehouse Stocks of Material"),
      menus(1, [
        [[1], "Program"],
        [[2], "Edit"],
        [[3], "System"],
      ]),
      keys(4, [
        [3, "Back"],
        [11, "Save as Variant..."],
        [12, "Cancel"],
      ]),
      keys(3, [[8, "Execute"]]),
      RESET,
      elementList(
        elem.frame(0, 0, 4, 100, "Database Selections"),
        ...range(1, "MATNR", "Material", "GADGET-1"),
        ...range(2, "WERKS", "Plant", "1000"),
        elem.check(4, 2, "No zero stock lines", false),
        elem.name(4, 2, "NOZERO"),
        elem.frame(6, 0, 3, 100, "Display Options"),
        elem.boxWithCode(7, 2, "Hierarchical Representation", "ALVV", 40, { checked: true }),
        elem.name(7, 2, "PA_HSQ"),
        elem.boxWithCode(8, 2, "Non-Hierarchical Representation", "ALVV", 40),
        elem.name(8, 2, "PA_FLT"),
      ),
      END,
    ],
    { mode: 1, compress: true },
  );
  return [sap(screen)];
};

// ---- trees ----

interface TreeNode {
  key: string;
  parent: string;
  folder?: boolean;
  items: Record<string, string>;
}

/** A tree control (id `id`) in container `container`, made and filled in one call: nodes, item texts, headings, open folders, the node selected. */
function treeQueue(o: { id: number; container: string; nodes: TreeNode[]; headings?: string[]; expanded?: string[]; selected?: string }): { queue: Queue; answer: Buffer } {
  const q = new Queue();
  const g = q.object("2-");
  q.verb(g, "CreateControl", "C", [101, "SAPGUI.CONTAINERCTRL.1", 0, 10], true);
  q.verb(g, "LinkContainer", "C", [101, o.container]);
  const tree = q.verb(g, "CreateControl", "C", [o.id, o.headings ? "SAP.ColumnTreeControl.1" : "SAP.TableTreeControl.1", 0, 101], true);
  if (o.headings) {
    const headers = q.verb(tree, "Headers", "G", [], true);
    for (const h of o.headings) q.verb(headers, "Heading", "S", [h]);
  }
  q.table(
    "SAPR3://NODES",
    [
      { name: "NODE_KEY", length: 12, type: "C" },
      { name: "RELATKEY", length: 12, type: "C" },
      { name: "RELATSHIP", length: 4, type: "I" },
      { name: "HIDDEN", length: 1, type: "C" },
      { name: "DISABLED", length: 1, type: "C" },
      { name: "ISFOLDER", length: 1, type: "C" },
    ],
    o.nodes.map((n) => [n.key, n.parent, n.parent ? 6 : 0, "", "", n.folder ? "X" : ""]),
  );
  const provider = q.object("2-");
  q.verb(provider, "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://NODES"]);
  q.verb(tree, "AddR3Table", "C", [{ at: q.object("") }]);
  q.table(
    "SAPR3://ITEMS",
    [
      { name: "NODE_KEY", length: 12, type: "C" },
      { name: "ITEM_NAME", length: 12, type: "C" },
      { name: "TEXT", length: 60, type: "C" },
    ],
    o.nodes.flatMap((n) => Object.entries(n.items).map(([item, text]) => [n.key, item, text])),
  );
  q.verb(provider, "SetDataFromUrl", "C", ["APPLICATION", "X-R3TABLE", "SAPR3://ITEMS"]);
  q.verb(tree, "AddItemTable", "C", [{ at: q.object("") }]);
  for (const key of o.expanded ?? []) q.verb(tree, "ABAPExpandNodes", "C", [key, 0]);
  if (o.selected) q.verb(tree, "ABAPSelNodeKey", "S", [o.selected]);
  // SAP GUI's answer: the handles of the container (verb 1) and the tree (verb 3).
  return { queue: q, answer: queueAnswer({ 1: "10", 3: "11" }) };
}

/** The traffic of a screen with a tree: SAP's call, SAP GUI's answer, the screen with the tree's container. */
function treeScreen(o: { tree: ReturnType<typeof treeQueue>; screen: Buffer[]; mode?: number }): Chunk[] {
  const mode = o.mode ?? 0;
  return [sap(message([rfcItem(0, o.tree.queue.build()), END], { mode, info: 2, compress: true })), gui(message([rfcItem(1, o.tree.answer), END], { mode, info: 0 })), sap(message([...o.screen, END], { mode, compress: true }))];
}

/** The start menu: favorites and a large menu tree, its folders closed (their nodes are sent all the same). */
export const startMenu = (): Chunk[] => {
  const folders = ["Office", "Logistics", "Accounting", "Human Resources", "Tools", "Information Systems", "Cross-Application Components", "Service"];
  const nodes: TreeNode[] = [
    { key: "Favo", parent: "", folder: true, items: { "1": "Favorites" } },
    { key: "F00001", parent: "Favo", items: { "1": "ZT01 - Synthetic report" } },
    { key: "F00002", parent: "Favo", items: { "1": "ZT02 - Synthetic list" } },
    { key: "Root", parent: "", folder: true, items: { "1": "SAP Menu" } },
  ];
  folders.forEach((text, f) => {
    const key = `M${String(f + 1).padStart(9, "0")}`;
    nodes.push({ key, parent: "Root", folder: true, items: { "1": text } });
    for (let i = 1; i <= 8; i++) nodes.push({ key: `${key}${i}`, parent: key, items: { "1": `${text}: entry ${i}` } });
  });
  const tree = treeQueue({ id: 105, container: "IMAGE_CONTAINER", nodes, expanded: ["Favo", "Root"] });
  return treeScreen({
    tree,
    screen: [
      ...screenHead({ tcode: "SESSION_MANAGER", program: "SAPLSMTR_NAVIGATION", dynpro: "0100", title: "SAP Easy Access", rows: ROWS, cols: COLS }),
      menus(1, [
        [[1], "Menu"],
        [[2], "Edit"],
        [[3], "Favorites"],
      ]),
      keys(4, [
        [2, "Execute"],
        [15, "Log Off"],
      ]),
      RESET,
      areaLevel(10, 0, 0, 180, 24),
      areaName("IMAGE_CONTAINER", "SAPLSMTR_NAVIGATION", "0100"),
    ],
  });
};

/** A stock overview: a column tree whose keys SAP pads with blanks, its levels closed, a value per column. */
export const stockTree = (): Chunk[] => {
  const key = (n: number) => String(n).padStart(11);
  const level = (n: number, parent: number, text: string, folder = true): TreeNode => ({ key: key(n), parent: parent ? key(parent) : "", folder, items: { "&Hierarchy": text, "C          1": "120,000", "C          2": "0,000" } });
  const tree = treeQueue({
    id: 108,
    container: "CC_CONTAINER",
    headings: ["Client/Company Code/Plant/Storage Location", "Unrestricted use", "Reserved"],
    nodes: [level(1, 0, "Full"), level(2, 1, "1000 Sample Company"), level(3, 2, "1000 Sample Plant"), level(4, 3, "0001 Main Store", false)],
    selected: key(1),
  });
  return treeScreen({
    mode: 1,
    tree,
    screen: [
      ...screenHead({ tcode: "MMBE", program: "RMMMBESTN", dynpro: "0300", title: "Stock Overview: Basic List", rows: ROWS, cols: COLS }),
      menus(1, [
        [[1], "List"],
        [[2], "Edit"],
        [[3], "System"],
      ]),
      keys(4, [
        [12, "Cancel"],
        [15, "Exit"],
      ]),
      keys(3, [[3, "Back"]]),
      RESET,
      elementList(elem.label(1, 0, "Material"), elem.field(1, 22, "GADGET-1", { width: 18 }), elem.name(1, 22, "IO_MATERIAL")),
      RESET,
      areaLevel(10, 6, 0, 180, 18),
      areaName("CC_CONTAINER", "RMMMBESTN", "0300"),
    ],
  });
};
