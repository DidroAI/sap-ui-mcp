/**
 * Two SAP GUI scripting views of a change screen, before and after a dropdown
 * was cleared: the first lists the item table's columns in full, the second
 * says they are as listed before. Synthetic: every value is made up; the
 * table is wide (100 columns), as SAP's sales order items are.
 */

const COLUMNS = 100;
const legend = Array.from({ length: COLUMNS }, (_, i) => `${i} Column ${i}=txtZITEM-F${String(i).padStart(3, "0")}${i % 3 === 0 ? " (read-only in rows 0)" : ""}`).join(", ");

const view = (block: string, columns: string) =>
  [
    "TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 4001",
    'NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312)',
    'WINDOW wnd[0]  "Change Standard Order 4711: Overview"',
    "mbar  menubar  Sales document {menu[0]}, Edit {menu[1]}, Goto {menu[2]}, System {menu[3]}, Help {menu[4]}",
    "btn[11]  button  Save   (Ctrl+S)",
    "btn[3]  button  Back  (Back   (F3))",
    "btn[15]  button  Exit  (Exit   (Shift+F3))",
    "btn[12]  button  Cancel  (Cancel   (F12))",
    "okcd  command-field",
    "btn[5]  button  Display document flow   (F5)",
    "btn[6]  button  Display sold-to party   (F6)",
    'txtRV45A-TXT_VBELN  field   = "Standard Order"  (read-only)',
    'ctxtVBAK-VBELN  field  Standard Order = "4711"  (read-only)',
    'txtVBAK-NETWR  field  Net value = "250,00"  (read-only)',
    'ctxtVBAK-WAERK  field  Net value = "EUR"  (read-only)',
    'txtVBKD-BSTKD  field  Purch. Order No. = "PO-0001"  (edit)',
    'ctxtVBKD-BSTDK  field  PO Date = ""  (edit)',
    'ctxtKUAGV-KUNNR  field  Sold-To Party = "CUST-01"  (read-only)',
    'txtKUAGV-TXTPA  field  Sold-To Party = "Example Trading Ltd / 1 Sample Street / Testville"  (read-only)',
    "tabpT\\01  tab  Sales",
    'ctxtRV45A-KETDAT  field  Req. deliv.date = "15.03.2026"  (edit)',
    "chkVBAK-AUTLF  checkbox  [ ] Complete dlv.",
    'cmbVBAK-LIFSK  dropdown  Delivery block = ""  (16 options)',
    `cmbVBAK-FAKSK  dropdown  Billing block = ${block}  (14 options)`,
    'ctxtVBKD-PRSDT  field  Pricing Date = "15.03.2026"  (edit)',
    'ctxtVBKD-ZTERM  field  Payment terms = "T030"  (edit)',
    'txtTVZBT-VTEXT  field  Payment terms = "30 days net"  (read-only)',
    'ctxtVBAK-VKORG  field  Sales area = "1000"  (read-only)',
    "tblSAPMV45ATCTRL_U_ERF_AUFTRAG  table  rows 2 (visible 2)  (cell id: <id>[col,row], e.g. txtVBAP-POSNR[0,0])",
    `  columns: ${columns}`,
    "  row 0: Column 0=10; Column 1=WIDGET-A; Column 2=1; Column 3=PC; Column 4=Synthetic widget; Column 5=250,00; Column 6=EUR",
    "  row 1: Column 0=; Column 1=; Column 3=",
    "btnBT_ITEM  button  Display item details",
    "btnBT_POAN  button  Create item",
    "btnBT_POLO  button  Delete item",
    "tabpT\\02  tab  Item overview",
    "tabpT\\03  tab  Item detail",
    "tabpT\\04  tab  Shipping",
    "",
  ].join("\n");

/** The billing block set, the table's columns in full. */
export const va02Before = view('"08" Check credit memo', legend);
/** The billing block cleared, the table's columns as listed before. */
export const va02After = view('""', "as listed before");
