/**
 * The common model of a screen view, the same for every method, so that the
 * views of one screen read on Web GUI, SAP GUI scripting and DIAG can be
 * compared item by item (diff.ts). Parsed from the text views by
 * normalise.ts; nothing here reads SAP.
 */

export type Method = "webgui" | "sapgui" | "diag";
export const METHODS: readonly Method[] = ["webgui", "sapgui", "diag"];
export const SHORT: Record<Method, string> = { webgui: "W", sapgui: "S", diag: "D" };

/** What a field-like control can say about itself. `undefined`: the view does not say. */
export interface States {
  input?: boolean;
  readOnly?: boolean;
  required?: boolean;
  greyed?: boolean;
  f4?: boolean;
  selected?: boolean;
}

export type FieldKind = "field" | "dropdown" | "checkbox" | "radio" | "label";

export interface Field {
  /** Matching keys, strongest first: the SAP name (VBAK-VBELN), then the label. */
  keys: string[];
  window: number;
  kind: FieldKind;
  name: string;
  label: string;
  value: string;
  /** checkbox / radio */
  checked?: boolean | undefined;
  states: States;
  line: string;
}

export type ButtonWhere = "fkey" | "screen" | "control";

export interface Button {
  keys: string[];
  window: number;
  where: ButtonWhere;
  text: string;
  /** Canonical function key, F12 for Escape. */
  key?: string | undefined;
  states: States;
  line: string;
}

export interface Tab {
  keys: string[];
  window: number;
  text: string;
  selected: boolean;
  line: string;
}

export type BlockKind = "table" | "grid" | "tree" | "list" | "editor" | "html" | "other";

export interface Block {
  keys: string[];
  window: number;
  kind: BlockKind;
  name: string;
  title?: string | undefined;
  /** Rows (nodes, lines) the control says it has. */
  total?: number | undefined;
  /** Row (node, line) lines the view prints. */
  shown: number;
  columns: string[];
  /** The content is not read (DIAG `control ... its content is not read`, SAP GUI html-viewer). */
  unread?: boolean | undefined;
  line: string;
}

export interface Win {
  index: number;
  title: string;
  popup: boolean;
}

export interface Header {
  tcode: string;
  program: string;
  screen: string;
  system: string;
  user: string;
}

export interface ViewModel {
  method: Method;
  header: Header;
  windows: Win[];
  fields: Field[];
  buttons: Button[];
  tabs: Tab[];
  blocks: Block[];
  groups: string[];
  menus: string[];
  okcd: boolean;
  status?: { type: string; text: string };
  /** Lines the parser did not place (for tuning the parser; listed in the viewer). */
  unparsed: string[];
  chars: number;
  lines: number;
}

export const emptyModel = (method: Method): ViewModel => ({
  method,
  header: { tcode: "", program: "", screen: "", system: "", user: "" },
  windows: [],
  fields: [],
  buttons: [],
  tabs: [],
  blocks: [],
  groups: [],
  menus: [],
  okcd: false,
  unparsed: [],
  chars: 0,
  lines: 0,
});

/** Labels and texts compared loosely: case, blanks, a trailing colon or dots. */
export const norm = (s: string | undefined): string =>
  (s ?? "")
    .toLowerCase()
    .replace(/[\s ]+/g, " ")
    .replace(/[:.\s]+$/, "")
    .trim();

/** A function key as one spelling: "Escape" is F12, "Shift+F3", "Ctrl+Shift+F1", "Page up". */
export function canonKey(k: string | undefined): string | undefined {
  if (!k) return undefined;
  let s = k.trim().replace(/\s*\+\s*/g, "+");
  if (/^(escape|esc)$/i.test(s)) s = "F12";
  if (/^enter$/i.test(s)) s = "Enter";
  s = s.replace(/page ?up/i, "PageUp").replace(/page ?down/i, "PageDown");
  // Save is virtual key 11: SAP GUI and Web GUI name it Ctrl+S, DIAG F11.
  if (/^ctrl\+s$/i.test(s)) s = "F11";
  return s.toLowerCase();
}
