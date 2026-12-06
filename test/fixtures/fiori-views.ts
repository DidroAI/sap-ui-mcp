/**
 * Fiori views as the reader writes them (one line per control), for the
 * tests of answers built from views: an object page on two of its sections,
 * a list page, the list page under a popover and under a value-help dialog.
 * Synthetic: the layout follows SAP Fiori elements apps (Manage Purchase
 * Orders, Manage Sales Orders), and every value (documents, partners,
 * amounts, dates, the system and user) is made up.
 */

const head = (app: string, page: string) => [`FIORI  ${app}  system XYZ/100  user TESTER`, `PAGE ${page}`];

const shell = (title: string) => [
  'ShellBarButton #shellbar:toggle-search "Open Search"',
  'ShellBarButton #shellbar:notifications "0 Notifications"',
  'ShellBarButton #shellbar:help "Help"',
  'Avatar #userActionsMenuHeaderButton tooltip="Profile of Test User"',
  'Button #sideMenuExpandCollapseBtn tooltip="Open Menu"',
  'Button #backBtn tooltip="Back"',
  `ShellAppTitle #shellAppTitle "${title}" "${title}" tooltip="Navigation menu"`,
];

// ---- an object page: a purchase order ----

const PO = "4500000001";
const PO_PAGE = `${PO} (Standard PO) - Purchase Order (#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='${PO}',DraftUUID=guid'00000000-0000-0000-0000-000000000000')`;

const SECTIONS = [
  ["GeneralInformationCollectionFacet", "General Information"],
  ["ItemsFacet", "Items"],
  ["LimitItemsFacet", "Limit Items"],
  ["DeliveryInvoiceCollectionFacet", "Delivery and Invoice"],
  ["SupplierAddressCollectionFacet", "Supplier Contact Data"],
  ["ReuseNotesFacet", "Notes"],
  ["ComponentSection", "Attachments"],
] as const;

const field = (id: string, label: string, key: string, text: string) => [`    smartfield.SmartField #${id}::Field "${label}": "${key}"`, `      Text #${id}::Field-text "${label}": "${text}"`];

const smartTable = (facet: string, title: string, columns: string, rows: string[], exportEnabled = true) => [
  `    smarttable.SmartTable #${facet}::Table header="${title}"`,
  `      Table #${facet}::gridTable "${title}": columns: ${columns}`,
  `        Title #${facet}::Table-header "${title}"`,
  `        Text #${facet}::Table-variant-vm-text "Standard"`,
  `        Button #${facet}::Table-variant-vm-trigger "View Standard": tooltip="Select View"`,
  `        OverflowToolbarButton #${facet}::Table-btnCopy "Copy to Clipboard" (disabled)`,
  `        OverflowToolbarButton #${facet}::Table-btnPersonalisation "Settings"`,
  `        OverflowToolbarMenuButton #${facet}::Table-btnExcelExport "Export"${exportEnabled ? "" : " (disabled)"}`,
  `          SplitButton #${facet}::Table-btnExcelExport-internalSplitBtn tooltip="Export Table"${exportEnabled ? "" : " (disabled)"}`,
  `            Button #${facet}::Table-btnExcelExport-internalSplitBtn-textButton icon=excel-attachment`,
  `            Button #${facet}::Table-btnExcelExport-internalSplitBtn-arrowButton tooltip="Open Menu"`,
  ...rows,
];

const ITEM_COLUMNS = "Item | Item Category | Material | Short Text | Material Group | Plant | Order Quantity | Net Order Price | Price Unit";

/** The purchase order's object page: on General Information with its header open, or scrolled to Items with the header collapsed. */
function purchaseOrder(on: "general" | "items"): string {
  const general = on === "general";
  const anchors = SECTIONS.map(([id, text]) => `IconTabFilter #${id}::Section-anchor "${text}"${(general ? id === "GeneralInformationCollectionFacet" : id === "ItemsFacet") ? " (selected)" : ""}`);
  return [
    ...head("PurchaseOrder-manage", PO_PAGE),
    ...shell("Purchase Order"),
    `Title #ObjectPageDynamicHeaderTitle "${PO}"`,
    'Text #__text12 "Standard PO"',
    `ObjectPageHeaderActionButton #edit "Edit" {ctx:/C_PurchaseOrderTP(PurchaseOrder='${PO}')}`,
    'ObjectPageHeaderActionButton #NavToHeaderStatusDetails "Status Details"',
    'ObjectPageHeaderActionButton #changedoccomponent "Display Change Log"',
    'ObjectPageHeaderActionButton #OutputPrintPreview "Output Preview" (disabled)',
    ...(general
      ? [
          'Title #PurchaseOrderStatus::Label "Status"',
          'smartfield.SmartField #PurchaseOrderStatus::Value "Status": "05"',
          '  Text #PurchaseOrderStatus::Value-text "Follow-On Documents"',
          'Title #PurchaseOrderDate::Label "Purchase Order Date"',
          'smartfield.SmartField #PurchaseOrderDate::Value "Purchase Order Date":',
          '  Text #PurchaseOrderDate::Value-text "03/15/2026"',
          'Title #PurchaseOrderNetAmount::Label "Net Value"',
          'smartfield.SmartField #PurchaseOrderNetAmount::Value "Net Value": "250.00"',
          '  Text #PurchaseOrderNetAmount::Value-text "250.00"',
          '  smartfield.SmartField #Value-sfDisp "EUR"',
          '    Text #Value-sfDisp-text "Euro (EUR)"',
          'Button #objectPage-OPHeaderContent-collapseBtn tooltip="Collapse Header"',
          'ToggleButton #objectPage-OPHeaderContent-pinBtn tooltip="Pin Header" (not pressed)',
        ]
      : ['Button #ObjectPageHeader-expandBtn tooltip="Expand Header"']),
    ...anchors,
    `ObjectPageSection #C_PurchaseOrderTP--GeneralInformationCollectionFacet::Section "General Information"${general ? " (selected)" : ""}`,
    '  ObjectPageSubSection #C_PurchaseOrderTP--GeneralInformationCollectionFacet::SubSection "General Information"',
    ...(general
      ? [
          '    Title #C_PurchaseOrderTP--GeneralInformationCollectionFacet::SubSection-headerTitle "General Information"',
          '    Title #__title1 "Basic Data"',
          ...field("PurchaseOrderType", "Purchasing Doc. Type", "NB", "Standard PO (NB)"),
          ...field("Supplier", "Supplier", "SUPP-01", "Example Supplies Ltd (SUPP-01)"),
          ...field("DocumentCurrency", "Currency", "EUR", "Euro (EUR)"),
          ...field("Language", "Language Key", "EN", "English (EN)"),
          '    Title #__title2 "Organization"',
          ...field("PurchasingGroup", "Purchasing Group", "001", "Group 001 (001)"),
          ...field("PurchasingOrganization", "Purchasing Organization", "1000", "Sample Purch. Org. (1000)"),
          ...field("CompanyCode", "Company Code", "1000", "Sample Company (1000)"),
          '    Title #__title3 "Further Information"',
          ...field("CreatedByUser", "Created By", "TESTER", "Test User (TESTER)"),
        ]
      : [...field("Supplier", "Supplier", "SUPP-01", "Example Supplies Ltd (SUPP-01)"), ...field("Language", "Language Key", "EN", "English (EN)"), ...field("PurchasingOrganization", "Purchasing Organization", "1000", "Sample Purch. Org. (1000)"), ...field("CompanyCode", "Company Code", "1000", "Sample Company (1000)")]),
    '    smartfield.SmartField #PurchaseOrderDate::Field "Purchase Order Date":',
    '      Text #PurchaseOrderDate::Field-text "Purchase Order Date": "03/15/2026"',
    '    smartfield.SmartField #ObjPageApprovalStatusName "Approval Status":',
    '      Text #ObjPageApprovalStatusName-text "Approval Status": "–"',
    `ObjectPageSection #ItemsFacet::Section "Items"${general ? "" : " (selected)"}`,
    '  ObjectPageSubSection #ItemsFacet::SubSection "Items"',
    ...smartTable("ItemsFacet", "Items (1)", ITEM_COLUMNS, general ? [] : ["        Row #ItemsFacet::gridTable-rows-row0 row: [ ] 10 | Standard | Synthetic gadget (GADGET-1) | Synthetic gadget | Gadgets (G01) | Sample Plant (1000) | 5 | 50.00 | 1"]),
    ...(general
      ? []
      : ['ObjectPageSection #LimitItemsFacet::Section "Limit Items"', '  ObjectPageSubSection #LimitItemsFacet::SubSection "Limit Items"', ...smartTable("LimitItemsFacet", "Limit Items", "Item | Short Text | Expected Value | Overall Limit", [], false)]),
    general ? 'SCROLL shown 0-705 of 3100 px, more below: {"do":"scroll","how":"down"}' : 'SCROLL shown 494-1199 of 3190 px, more above and below: {"do":"scroll","how":"down"}',
  ].join("\n");
}

/** The object page on General Information, its header open. */
export const poGeneral = purchaseOrder("general");
/** The same page after the Items tab: header collapsed, the items and limit items on show. */
export const poItems = purchaseOrder("items");

// ---- a list page: sales orders ----

const SO_TITLE = "Manage Sales Orders - Version 2";

interface Order {
  no: string;
  party: string;
  ref: string;
  status: string;
  date: string;
  value: string;
}

const ORDERS: Order[] = Array.from({ length: 7 }, (_, i) => ({ no: String(1007 - i), party: "Example Trading Ltd (CUST-01)", ref: `REF-${String(7 - i).padStart(4, "0")}`, status: i === 0 ? "Open" : "Completed", date: "03/15/2026", value: "120.00 EUR" }));

/** The list page: the filter bar, then the sales orders. `n` numbers the generated ids, as UI5 does per rendering. */
function salesOrders(o: { n: number; orders: Order[]; total: string; filter?: string; popup?: string[] }): string {
  const rows = o.orders.flatMap((r, i) => {
    const clone = `__clone${o.n * 100 + i}`;
    return [
      `    ColumnListItem #LineItem-innerTableRow-${clone} row: [ ] ${r.no} | ${r.party} | ${r.ref} | ${r.status} | ${r.date} | ${r.value} | ${r.date}${i === 0 ? "  (press a row to open it; a link in a row opens its own target)" : ""} {ctx:/SalesOrderManage('${r.no}')}`,
      `      Link #__identifier${o.n}-${clone}-link "${r.no}"`,
      `      Link #__link${o.n}-${clone} "${r.party}"`,
      `      Link #overallStatusLink-${clone} "${r.status}"`,
      `    Label #__label${o.n}-${clone} "Document Date"`,
      `    Text #__text${o.n}-${clone} "${r.date}"`,
    ];
  });
  const filter = (id: string, label: string, token?: string) => [`field.FieldMultiInput #${id}-inner "${label}":`, `  Tokenizer #__tokenizer${o.n}${id.length} "${label}":`, ...(token ? [`    Token #${id}-inner-token-0 "${label}": "${token}"`] : [])];
  return [
    ...head("SalesOrder-manageV2", `${SO_TITLE} (#SalesOrder-manageV2&/)`),
    ...(o.popup ?? []),
    ...shell(SO_TITLE),
    'Title #PageVariantManagement-vm-text "Standard"',
    'Button #PageVariantManagement-vm-trigger "View Standard": tooltip="Select View"',
    `OverflowToolbarMenuButton #__button${o.n} "Share"`,
    'SearchField #BasicSearchField-inner placeholder="Search"',
    ...filter("SalesOrder", "Sales Order", o.filter),
    ...filter("SoldToParty", "Sold-to Party"),
    ...filter("PurchaseOrderByCustomer", "Customer Reference"),
    'DynamicDateRange #RequestedDeliveryDate-inner "Requested Delivery Date":',
    ...filter("OverallSDProcessStatus", "Overall Status"),
    ...filter("SalesOrganizationForFilter", "Sales Organization", "Sample Sales Org (1000)"),
    'Button #SalesOrderManage-btnSearch "Go"',
    `Button #SalesOrderManage-btnAdapt "Adapt Filters (${o.filter ? 2 : 1})"`,
    `Button #__header${o.n}-collapseBtn tooltip="Collapse Header"`,
    'Table #LineItem header="Sales Orders"',
    `  Table #LineItem-innerTable "Sales Orders (${o.total})": columns: Sales Order | Sold-to Party | Customer Reference | Overall Status | Requested Delivery Date | Net Value | Document Date (${o.total.replace(",", "")} rows)`,
    `    Title #LineItem-title "Sales Orders (${o.total})"`,
    '    Button #com.sap.gateway.srvd.c_salesordermanage_sd.v0001.SalesOrderManageType "Create"',
    '    MenuButton #BillingBlock "Billing Block"',
    '    MenuButton #DeliveryBlock "Delivery Block"',
    '    OverflowToolbarButton #LineItem-copy "Copy to Clipboard" (disabled)',
    '    OverflowToolbarButton #LineItem-settings "Settings"',
    '    CheckBox #LineItem-innerTable-sa tooltip="Select All" [ ] unchecked',
    ...rows,
    o.orders.length > 1 ? 'SCROLL shown 0-705 of 2125 px, more below: {"do":"scroll","how":"down"}' : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The list page with the first page of orders. */
export const soList = salesOrders({ n: 7, orders: ORDERS, total: "1,250" });
/** The same list page as it came after a tile press: other generated ids, the same app. */
export const soListAfterTile = salesOrders({ n: 8, orders: ORDERS, total: "1,250" });

/** The list filtered to one order, the popover of its customer reference link open. */
export const soPopover = salesOrders({
  n: 1,
  orders: [{ no: "1001", party: "Example Trading Ltd (CUST-01)", ref: "REF-0001", status: "Completed", date: "03/15/2026", value: "120.00 EUR" }],
  total: "1",
  filter: "=1001",
  popup: [
    "POPUP Popover #__link3-__clone105-popover-popover",
    '  Link #__link24 "1001" (goes to #SalesOrder-displayFactSheet?SalesOrder=1001)',
    '  Text #__text285 "Sales Order"',
    '  Link #__link25 "Sales Orders - Actuals" (goes to #SalesOrder-analyzeActuals?SalesOrder=1001)',
    '  Button #idSectionPersonalizationButton "More Links"',
  ],
});

/** The value help of the Sold-to Party filter open over the list page. */
export const soValueHelp = salesOrders({
  n: 3,
  orders: ORDERS,
  total: "1,250",
  popup: [
    'POPUP Dialog #__dialog47-dialog "Sold-to Party": "Sold-to Party"',
    '  Title #__dialog47-dialog-title "Sold-to Party"',
    '  IconTabFilter #__dialog47-ITF-header-0 "Search and Select" (selected)',
    '  IconTabFilter #__dialog47-ITF-header-1 "Define Conditions"',
    '  SearchField #-search-inner placeholder="Search"',
    '  Button #FilterBar-btnSearch "Go"',
    '  Table #::Table header="Items"',
    '    Table #Table-innerTable "Items (3)": columns: Customer | Name | Postal Code | City | Country/Region Key (3 rows)',
    "      Row #Table-innerTable-rows-row0 row: [ ] CUST-01 | Example Trading Ltd | 10000 | Testville | Germany (DE) {ctx:/C_SoldToVH('CUST-01')}",
    "      Row #Table-innerTable-rows-row1 row: [ ] CUST-02 | Sample Retail Inc. | 20000 | Exampleton | USA (US) {ctx:/C_SoldToVH('CUST-02')}",
    "      Row #Table-innerTable-rows-row2 row: [ ] CUST-03 | Demo Wholesale GmbH | 30000 | Musterstadt | Germany (DE) {ctx:/C_SoldToVH('CUST-03')}",
    '  Button #__dialog47-ok "OK"',
    '  Button #__dialog47-cancel "Cancel"',
  ],
});
