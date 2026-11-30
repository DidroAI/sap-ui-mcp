/**
 * The business screens every method's contract is checked against, written
 * once. Each method builds its own fixture from these (methods/*.ts): the
 * same order, the same fields and rows, drawn the way that method's reader
 * receives a screen. Synthetic: no data of a real system.
 */

export interface Field {
  /** How the contract names the field, whatever the method calls it. */
  key: string;
  /** The SAP field name: "VBAK-VBELN". */
  name: string;
  label: string;
  value: string;
  editable?: boolean;
}

export interface Items {
  title: string;
  /** The SAP field name of each column. */
  names: string[];
  columns: string[];
  rows: string[][];
}

export interface Scenario {
  /** Logon language as SAP GUI gives it. */
  language: "EN" | "DE";
  /** The decimal sign of the user's notation. */
  decimal: "." | ",";
  transaction: string;
  /** The initial screen: one empty field to fill, then Enter. */
  entry: { title: string; field: Field; value: string };
  /** What Enter leads to. */
  display: {
    title: string;
    header: Field[];
    status: { type: "S" | "I" | "W" | "E"; text: string };
    items: Items;
  };
  /** The same order with a filter on its items: only the rows it leaves are on the screen. */
  filtered: Items;
  /** Back from a changed order: SAP asks whether to save. */
  popup: {
    /** The main window behind it. */
    behind: string;
    title: string;
    lines: string[];
    yes: string;
    no: string;
    cancel: string;
    /** The main window's title once No was answered. */
    after: string;
  };
}

const NAMES = ["VBAP-POSNR", "VBAP-MATNR", "VBAP-KWMENG"];

export const ORDER_EN: Scenario = {
  language: "EN",
  decimal: ".",
  transaction: "VA03",
  entry: {
    title: "Display Sales Order: Initial Screen",
    field: { key: "order", name: "VBAK-VBELN", label: "Order", value: "", editable: true },
    value: "4711",
  },
  display: {
    title: "Display Standard Order 4711: Overview",
    header: [
      { key: "order", name: "VBAK-VBELN", label: "Standard Order", value: "4711" },
      { key: "soldTo", name: "KUAGV-KUNNR", label: "Sold-To Party", value: "1000" },
      { key: "reference", name: "VBKD-BSTKD", label: "Cust. Reference", value: "" },
      { key: "net", name: "VBAK-NETWR", label: "Net Value", value: "1,234.50" },
    ],
    status: { type: "S", text: "Standard Order 4711 is displayed" },
    items: {
      title: "All items",
      names: NAMES,
      columns: ["Item", "Material", "Quantity"],
      rows: [
        ["10", "M-01", "5"],
        ["20", "M-02", "1,250.000"],
        ["30", "M-03", ""],
      ],
    },
  },
  filtered: {
    title: "Items: Material M-02",
    names: NAMES,
    columns: ["Item", "Material", "Quantity"],
    rows: [
      ["20", "M-02", "1,250.000"],
      ["50", "M-02", "2"],
    ],
  },
  popup: {
    behind: "Change Standard Order 4711: Overview",
    title: "Exit Document",
    lines: ["Data will be lost.", "Do you want to save the document?"],
    yes: "Yes",
    no: "No",
    cancel: "Cancel",
    after: "Change Sales Order: Initial Screen",
  },
};

export const ORDER_DE: Scenario = {
  language: "DE",
  decimal: ",",
  transaction: "VA03",
  entry: {
    title: "Kundenauftrag anzeigen: Einstieg",
    field: { key: "order", name: "VBAK-VBELN", label: "Auftrag", value: "", editable: true },
    value: "4711",
  },
  display: {
    title: "Terminauftrag 4711 anzeigen: Übersicht",
    header: [
      { key: "order", name: "VBAK-VBELN", label: "Terminauftrag", value: "4711" },
      { key: "soldTo", name: "KUAGV-KUNNR", label: "Auftraggeber", value: "1000" },
      { key: "reference", name: "VBKD-BSTKD", label: "Bestellnummer", value: "" },
      { key: "net", name: "VBAK-NETWR", label: "Nettowert", value: "1.234,50" },
    ],
    status: { type: "S", text: "Terminauftrag 4711 wird angezeigt" },
    items: {
      title: "Alle Positionen",
      names: NAMES,
      columns: ["Position", "Material", "Menge"],
      rows: [
        ["10", "M-01", "5"],
        ["20", "M-02", "1.250,000"],
        ["30", "M-03", ""],
      ],
    },
  },
  filtered: {
    title: "Positionen: Material M-02",
    names: NAMES,
    columns: ["Position", "Material", "Menge"],
    rows: [
      ["20", "M-02", "1.250,000"],
      ["50", "M-02", "2"],
    ],
  },
  popup: {
    behind: "Terminauftrag 4711 ändern: Übersicht",
    title: "Beleg verlassen",
    lines: ["Daten gehen verloren.", "Wollen Sie den Beleg sichern?"],
    yes: "Ja",
    no: "Nein",
    cancel: "Abbrechen",
    after: "Kundenauftrag ändern: Einstieg",
  },
};

/** Where a fixture starts. */
export type Place = "entry" | "display" | "filtered" | "popup";

export const field = (s: Scenario, key: string): Field => {
  const f = s.display.header.find((x) => x.key === key);
  if (!f) throw new Error(`no field ${key}`);
  return f;
};
