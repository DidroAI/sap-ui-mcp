/**
 * Reads the full text view of the DIAG method (SAP_GUI_METHOD=diag,
 * src/surfaces/diag/decoder/view.ts), the one the recorder and the replay read, into the same
 * ParsedScreen they read from SAP GUI scripting and Web GUI views. DIAG's
 * compact view is in the grammar of those (see isDiagView).
 *
 * Controls get the ids the DIAG method's actions take
 * (src/surfaces/diag/index.ts `resolveTarget`), so a recorded step and a check
 * name a control the way the agent did:
 *   VBAK-VBELN            a field, checkbox, radio button or dropdown: its SAP field name
 *   {T\01}  {HEAD}        a tab or a push button: its function code
 *   VBAP-POSNR[0]         a cell of a table control: field name and row
 *   GRID1  GRID1[3]       a grid and one of its rows; GRID1[3].VBELN a cell (checks only)
 *   {0000000042}          a tree node: its key
 *   @5,1                  a list cell: row and column
 *   Back                  a function key or toolbar button: its text (the action
 *                         may also be {"do":"key","key":3}); `vkey` holds the number
 * Windows are named as SAP GUI names them (wnd[0], wnd[1] for the first
 * popup), so what the replay knows about popups holds for both methods.
 *
 * The view is read leniently: an element it does not know is a label, and
 * notes in parentheses after an element ("(required)", "(f4)", "(greyed
 * out)", a newer note) are kept in `rest`. Lines that are not elements of a
 * row (the `fields` legend, `(N more keys ...)`, `(blocked by the popup ...)`,
 * `greyed out (...)`, `note` lines) give no control; `okcd  command-field`,
 * `toolbar` and `html` lines give one each.
 */
import { isLogonScreen } from "../guard/words.js";
import { keyName } from "../core/diag-text.js";
import { DAMAGED_NOTE } from "./compact.js";
import type { Control, ParsedScreen } from "./screen.js";

/**
 * Lines of the DIAG full view start their windows with `WINDOW <n>`; scripting and Web GUI with `WINDOW wnd[<n>]`,
 * and so does DIAG's compact view (since 2026-12-06): it is in their grammar, with ids DIAG's actions take too
 * (`ctxtVBAK-VBELN`, `btnBT_HEAD`, `@3,25`), and screen.ts reads it as theirs.
 */
export const isDiagView = (text: string): boolean => /^WINDOW \d+(?: popup)? {2}"/m.test(text);

const VKEYS = new Map<string, number>();
for (let v = 0; v < 100; v++) VKEYS.set(keyName(v).toLowerCase(), v);
/** The virtual key of a key name the view writes ("Shift+F3", "Enter", "VKey 94"). */
export const vkeyOfName = (name: string): number | undefined => VKEYS.get(name.trim().toLowerCase());

const unquote = (s: string) => s.replace(/\\(.)/g, "$1");
const NOTES = "((?: \\([^()]*\\))*)";
const END = "(?=  |$)";
const NAME = "([^\\s@=<>\\[\\]]+)@(\\d+)";
const TOKENS: { kind: string; re: RegExp }[] = [
  { kind: "box", re: new RegExp(`(\\[[x ]\\]|\\([o ]\\)) {1,2}(.*?) ?${NAME}${NOTES}${END}`, "y") },
  { kind: "dropdown", re: new RegExp(`${NAME}=dropdown (?:\\[(.*?)\\]|"((?:[^"\\\\]|\\\\.)*)")${NOTES}${END}`, "y") },
  { kind: "input", re: new RegExp(`${NAME}=\\[(.*?)\\]${NOTES}${END}`, "y") },
  { kind: "output", re: new RegExp(`${NAME}="((?:[^"\\\\]|\\\\.)*)"${NOTES}${END}`, "y") },
  { kind: "button", re: new RegExp(`<(.*?)>(?:\\{([^}]*)\\})?@(\\d+)${NOTES}${END}`, "y") },
  { kind: "group", re: new RegExp(`-- (.*?) --${END}`, "y") },
  { kind: "other", re: new RegExp(`${NAME} (.+?)${END}`, "y") },
  { kind: "label", re: /(.+?)(?= {2}|$)/y },
];

const readOnly = (notes: string) => /\(read-only\)/.test(notes);

/** The elements of one screen row (`r3  label  NAME@17="v"  <Text>{FC}@40`), as controls. */
function rowControls(row: number, text: string, window: string, scrolled: boolean): Control[] {
  const out: Control[] = [];
  const where = scrolled ? " (scrolled out of view)" : "";
  let p = 0;
  let k = 0;
  let previous: Control | undefined;
  while (p < text.length) {
    while (text[p] === " ") p++;
    if (p >= text.length) break;
    let hit: { kind: string; m: RegExpExecArray } | undefined;
    for (const t of TOKENS) {
      t.re.lastIndex = p;
      const m = t.re.exec(text);
      if (m?.[0].length) {
        hit = { kind: t.kind, m };
        break;
      }
    }
    if (!hit) break;
    p += hit.m[0].length;
    const m = hit.m;
    // A field's label is the label right before it on the row, or a read-only text field named ..TXT.. (SAP's own labels).
    const labelBefore = previous && /\p{L}/u.test(previous.value) && (previous.type === "label" || (previous.type === "field" && /TXT/.test(previous.id) && readOnly(previous.rest))) ? previous.value : "";
    let c: Control | undefined;
    switch (hit.kind) {
      case "box": {
        const checkbox = (m[1] ?? "").startsWith("[");
        c = { id: m[3] ?? "", type: checkbox ? "checkbox" : "radio", rest: `${m[0]}${where}`, label: (m[2] ?? "").trim(), value: /x|o/.test(m[1] ?? "") ? "true" : "false", window };
        break;
      }
      case "dropdown": {
        const input = m[3] !== undefined;
        c = { id: m[1] ?? "", type: "dropdown", rest: `${m[0]}${input ? "" : " (read-only)"}${where}`, label: labelBefore, value: input ? (m[3] ?? "") : unquote(m[4] ?? ""), window };
        break;
      }
      case "input":
        c = { id: m[1] ?? "", type: "field", rest: `${m[0]}${where}`, label: labelBefore, value: m[3] ?? "", window };
        break;
      case "output":
        c = { id: m[1] ?? "", type: "field", rest: `${m[0]} (read-only)${where}`, label: labelBefore, value: unquote(m[3] ?? ""), window };
        break;
      case "button":
        c = { id: m[2] ? `{${m[2]}}` : `@${row},${m[3]}`, type: "button", rest: `${m[0]}${where}`, label: m[1] ?? "", value: m[1] ?? "", window, zone: "area" };
        break;
      case "group":
        c = { id: `r${row}#${k}`, type: "box", rest: m[0], label: m[1] ?? "", value: m[1] ?? "", window };
        break;
      case "other":
        c = { id: m[1] ?? "", type: "other", rest: `${m[0]}${where}`, label: labelBefore, value: m[3] ?? "", window };
        break;
      default:
        c = { id: `r${row}#${k}`, type: "label", rest: m[0], label: m[1] ?? "", value: m[1] ?? "", window };
    }
    k++;
    out.push(c);
    previous = c;
  }
  return out;
}

/** `Save (Ctrl+S)`: the whole text, the text before the last ` (...)`, and what that holds. */
function lastParen(t: string): [string, string, string] | undefined {
  if (!t.endsWith(")")) return undefined;
  const i = t.lastIndexOf(" (");
  if (i < 0) return undefined;
  const inner = t.slice(i + 2, -1);
  return /[()]/.test(inner) ? undefined : [t, t.slice(0, i), inner];
}

/** `Name (selected)  {id}` (gap "  ") or `Name (selected) {id}` (gap " ") → [name, selected, id]. */
function namedId(t: string, gap: string): [string, boolean, string] | undefined {
  if (!t.endsWith("}")) return undefined;
  const k = t.indexOf(`${gap}{`);
  if (k < 0 || k + gap.length + 1 > t.length - 1) return undefined;
  const name = t.slice(0, k);
  const selected = name.endsWith(" (selected)");
  return [selected ? name.slice(0, -" (selected)".length) : name, selected, t.slice(k + gap.length + 1, -1)];
}

/** The head's groups, then the text up to the first ` columns: ` and the text after it; undefined when there is none. */
function afterColumns(head: RegExpExecArray | null, body: string): (string | undefined)[] | undefined {
  if (!head) return undefined;
  const rest = body.slice(head[0].length);
  const k = rest.indexOf(" columns: ");
  if (k < 0) return undefined;
  return [...head, rest.slice(0, k), rest.slice(k + 10)];
}

/** A tree node's text without the notes the view writes after it: `(selected)`, `(greyed out)`, `(in a closed folder)`. */
function nodeText(t: string): string {
  for (;;) {
    const note = [" (selected)", " (greyed out)", " (in a closed folder)"].find((x) => t.endsWith(x));
    if (!note) return t;
    t = t.slice(0, -note.length);
  }
}

/** A table head's columns, without `| right of the edge, open: ...` and `| (N more, empty and read-only ...)`. */
function headColumns(t: string): string[] {
  const cols = t.split(" | ");
  const last = cols.at(-1) ?? "";
  if (last.startsWith("(") && last.endsWith(" more, empty and read-only in the rows on show)")) cols.pop();
  const edge = cols.findIndex((c) => c.startsWith("right of the edge, open: "));
  return edge < 0 ? cols : cols.slice(0, edge);
}

/** `Display document flow (F5) | Orders: List of sales orders (F7)`: the function keys or toolbar of a window. */
function keyControls(list: string, window: string, bar: string): Control[] {
  const out: Control[] = [];
  for (const part of list.split(" | ")) {
    const m = lastParen(part.trim());
    const label = (m?.[1] ?? part).trim();
    const vkey = m ? vkeyOfName(m[2] ?? "") : undefined;
    // The key's own text is the part before the tooltip ("Orders: List of sales orders"): what a press by text matches.
    const text = label.includes(": ") ? (label.split(": ")[0] ?? label) : label;
    out.push({ id: text, type: "button", rest: `${part.trim()}  (${bar})`, label, value: label, window, zone: "bar", ...(vkey !== undefined ? { vkey } : {}) });
  }
  return out;
}

/** Splits `Item=10; Material=[M-08]; D=[x]` at the column handles the header defined. */
function tableCells(text: string, handles: string[]): [string, string][] {
  if (!handles.length) return [];
  const alt = [...handles].sort((a, b) => b.length - a.length).map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(?:^|; )(${alt.join("|")})=`, "g");
  const hits = [...text.matchAll(re)];
  return hits.map((h, i) => {
    const start = (h.index ?? 0) + h[0].length;
    const end = hits[i + 1]?.index ?? text.length;
    return [h[1] ?? "", text.slice(start, end)];
  });
}

interface Table {
  name: string;
  window: string;
  columns: { title: string; name: string; handle: string }[];
  lastIndex: number;
}

/** The DIAG view as a ParsedScreen. */
export function parseDiagView(text: string): ParsedScreen {
  const lines = text.split("\n");
  const out: ParsedScreen = { windows: [], controls: [], logon: false, text, method: "diag" };
  const h = /^TRANSACTION (.*?) {2}PROGRAM (.*?) {2}SCREEN (\S*)(?: {2}SYSTEM (.*?))?(?: {2}USER (\S*))?(?: {2}MODE (\d+))?$/.exec(lines[0] ?? "");
  const put = (k: "transaction" | "program" | "screen" | "system", v: string | undefined) => {
    const t = (v ?? "").trim();
    if (t) out[k] = t;
  };
  if (h) {
    put("transaction", h[1]?.split(/\s+/)[0]);
    put("program", h[2]);
    put("screen", h[3]);
    put("system", h[4]);
  }
  let window = "";
  let block: "area" | "table" | "grid" | "tree" | "list" = "area";
  let table: Table | undefined;
  let grid: { name: string; columns: string[] } | undefined;
  let listColumns: number[] | undefined;
  const add = (c: Control) => out.controls.push(c);
  for (const l of lines.slice(1)) {
    const st = /^(?:(?:wnd\[\d+\]\/)?sbar {2})?status {2}(?:([A-Z]): )?(.*?)(?: {2}\(([^()]*)\))?$/.exec(l);
    if (st && !out.status) {
      out.status = { ...(st[1] ? { type: st[1] } : {}), text: (st[2] ?? "").trim() };
      add({ id: "status", type: "status", rest: l.replace(/^.*?status {2}/, ""), label: "", value: out.status.text, window: window || "wnd[0]" });
      continue;
    }
    const w = /^WINDOW (\d+)( popup)? {2}"((?:[^"\\]|\\.)*)"(?: {2}(\S+) (\S+))?/.exec(l);
    if (w) {
      window = `wnd[${w[1]}]`;
      out.windows.push({ id: window, title: unquote(w[3] ?? "") });
      block = "area";
      continue;
    }
    if (l.startsWith("menu: ") || l.startsWith("cursor: ") || l.startsWith("(behind the popup")) {
      if (l.startsWith("cursor: ")) block = "area";
      continue;
    }
    const keys = /^(keys|toolbar): (.*)$/.exec(l);
    if (keys) {
      for (const c of keyControls(keys[2] ?? "", window, keys[1] ?? "")) add(c);
      continue;
    }
    if (l.startsWith("  ")) {
      const inner = l.slice(2);
      if (block === "table" && table) {
        const r = /^row (\d+) r(\d+): (.*)$/.exec(inner);
        if (r) {
          const index = Number(r[1]);
          table.lastIndex = Math.max(table.lastIndex, index);
          for (const [handle, raw] of tableCells(r[3] ?? "", table.columns.map((c) => c.handle))) {
            const col = table.columns.find((c) => c.handle === handle);
            if (!col) continue;
            // A value or a tick typed and not sent yet keeps its note in `rest`; the value is what the cell holds.
            const cell = raw.replace(/ \((?:typed|ticked), sent with the next Enter\)$/, "");
            const input = /^\[.*\]$/.test(cell);
            // A tick note marks a checkbox, ticked or unticked by the user (`[ ] (ticked, ...)`).
            const box = cell === "[x]" || raw.endsWith("(ticked, sent with the next Enter)");
            add({
              id: `${col.name}[${index}]`,
              type: box ? "checkbox" : "field",
              rest: `${raw}${input && !box ? "" : " (read-only)"}`,
              label: `${col.title || col.name}, row ${index + 1}`,
              value: box ? String(cell === "[x]") : input ? cell.slice(1, -1) : cell,
              window: table.window,
            });
          }
          continue;
        }
        // `(2 empty rows below, from r18, open for input)`: the lines a user types new rows into.
        const e = /^\((\d+) empty rows? below, from r\d+(, open for input)?\)/.exec(inner);
        if (e?.[2]) {
          for (let i = 1; i <= Number(e[1]); i++)
            for (const col of table.columns) add({ id: `${col.name}[${table.lastIndex + i}]`, type: "field", rest: "[] (empty row)", label: `${col.title || col.name}, row ${table.lastIndex + i + 1}`, value: "", window: table.window });
        }
        continue;
      }
      if (block === "grid" && grid) {
        const r = /^row (\d+): (.*)$/.exec(inner);
        if (r) {
          const index = Number(r[1]);
          const cells = (r[2] ?? "").split(" | ");
          add({ id: `${grid.name}[${index}]`, type: "row", rest: r[2] ?? "", label: `row ${index + 1}`, value: r[2] ?? "", window });
          const g = grid;
          if (cells.length === g.columns.length) for (const [i, v] of cells.entries()) add({ id: `${g.name}[${index}].${g.columns[i]}`, type: "cell", rest: v, label: `${g.columns[i]}, row ${index + 1}`, value: v, window });
        }
        continue;
      }
      if (block === "tree") {
        const t = inner.trimStart();
        // The same match as /^\s*(?:\[([+-])\] )?(.*?)( \(selected\))? {2}\{(.*)\}$/, without its slow backtracking.
        const n = (/^\[[+-]\] /.test(t) ? namedId(t.slice(4), "  ") : undefined) ?? namedId(t, "  ") ?? (inner.slice(0, inner.length - t.length).endsWith("  ") ? namedId(`  ${t}`, "  ") : undefined);
        // `[+] Text (selected) (greyed out) (in a closed folder)  {key}`: the notes are not the node's text.
        const text = n ? nodeText(n[0]) : "";
        if (n) add({ id: `{${n[2]}}`, type: "node", rest: inner.trim(), label: text, value: text, window });
        continue;
      }
      continue;
    }
    const r = /^r(\d+)( \(scrolled out of view\))? {2}(.*)$/.exec(l);
    if (r && block === "list") {
      const row = Number(r[1]);
      const cells = (r[3] ?? "").split(" | ");
      for (const [i, cell] of cells.entries()) {
        const at = /^(.*)@(\d+)$/.exec(cell);
        const col = at ? Number(at[2]) : (listColumns?.[i] ?? i);
        const v = at ? (at[1] ?? "") : cell;
        add({ id: `@${row},${col}`, type: "text", rest: v, label: v, value: v, window });
      }
      continue;
    }
    if (l.startsWith("list  ")) {
      block = "list";
      const cols = /columns at ((?:c\d+ ?)+)/.exec(l)?.[1];
      listColumns = cols ? cols.trim().split(" ").map((c) => Number(c.slice(1))) : undefined;
      add({ id: "list", type: "list", rest: l.slice(6), label: "", value: "", window });
      continue;
    }
    // The main window's command field ({"do":"okcode"} types into it), as scripting names it a command-field.
    if (l === "okcd  command-field") {
      add({ id: "okcd", type: "command-field", rest: "", label: "", value: "", window });
      continue;
    }
    // A control with no place on the dynpro (the value help's hit list) has no r<row> before its line.
    const bare = !r && /^(?:grid|tree|text-editor|control|toolbar|html) /.test(l) ? l : undefined;
    if (!r && bare === undefined) continue;
    const row = r ? Number(r[1]) : 0;
    const body = r ? (r[3] ?? "") : (bare ?? "");
    block = "area";
    const tabs = /^tabs (\S+): (.*)$/.exec(body);
    if (tabs) {
      for (const part of (tabs[2] ?? "").split(" | ")) {
        const m = namedId(part, " ");
        if (m) add({ id: `{${m[2]}}`, type: "tab", rest: part, label: m[0], value: m[1] ? "selected" : "", window });
      }
      continue;
    }
    const tbl = afterColumns(/^table (\S+)(?: "((?:[^"\\]|\\.)*)")? {2}/.exec(body), body);
    if (tbl) {
      // The head ends with what is not a column of its own: `| right of the edge, open: A, B` (compact: titles of
      // columns an action reaches by title) and `| (N more, empty and read-only in the rows on show)`.
      const cols = headColumns(tbl[4] ?? "").map((c) => {
        const i = c.lastIndexOf(" ");
        return i < 0 ? { title: "", name: c } : { title: c.slice(0, i), name: c.slice(i + 1) };
      });
      const count = new Map<string, number>();
      for (const c of cols) count.set(c.title, (count.get(c.title) ?? 0) + 1);
      table = { name: tbl[1] ?? "", window, lastIndex: -1, columns: cols.map((c) => ({ ...c, handle: c.title && count.get(c.title) === 1 ? c.title : `${c.title}(${c.name})` })) };
      add({ id: table.name, type: "table", rest: `${body.slice(6 + table.name.length).trim()}; columns: ${cols.map((c) => c.title || c.name).join(" | ")}`, label: unquote(tbl[2] ?? ""), value: "", window });
      block = "table";
      continue;
    }
    const g = afterColumns(/^grid (?:(\S+) )?\(shell (\d+)\) {2}/.exec(body), body);
    if (g) {
      const name = g[1] ?? `shell ${g[2]}`;
      grid = { name, columns: (g[4] ?? "").split(" | ").map((c) => c.split("=")[0] ?? c) };
      add({ id: name, type: "grid", rest: body, label: "", value: "", window });
      block = "grid";
      continue;
    }
    const tree = /^tree (?:(\S+) )?\(shell (\d+)\)/.exec(body);
    if (tree) {
      add({ id: tree[1] ?? `shell ${tree[2]}`, type: "tree", rest: body, label: "", value: "", window });
      block = "tree";
      continue;
    }
    const te = /^text-editor (?:(\S+) )?\(shell (\d+)\)( \(read-only\))? {2}"((?:[^"\\]|\\.)*)"$/.exec(body);
    if (te) {
      add({ id: te[1] ?? `shell ${te[2]}`, type: "textedit", rest: `${te[3] ? "(read-only) " : ""}${te[4]}`, label: "", value: unquote(te[4] ?? ""), window });
      continue;
    }
    const ctl = /^control (?:(\S+) )?\(shell (\d+)\) {2}(.*)$/.exec(body);
    if (ctl) {
      add({ id: ctl[1] ?? `shell ${ctl[2]}`, type: "control", rest: ctl[3] ?? "", label: "", value: "", window });
      continue;
    }
    // A toolbar control: its buttons by text. {"do":"toolbar"} names the grid or tree it belongs to, so the line is
    // known by its shell number: a container it shares with that grid or tree keeps naming the grid or tree.
    const tb = /^toolbar (?:(\S+) )?\(shell (\d+)\): (.*)$/.exec(body);
    if (tb) {
      const buttons = tb[3] ?? "";
      add({ id: `shell ${tb[2]}`, type: "toolbar", rest: buttons, label: tb[1] ?? "", value: buttons.endsWith("  (read only)") ? buttons.slice(0, -"  (read only)".length) : buttons, window });
      continue;
    }
    // An HTML control: the text it shows, maybe cut (`(N characters more: ...)` after it).
    const html = /^html (?:(\S+) )?\(shell (\d+)\) {2}"((?:[^"\\]|\\.)*)"(?: {2}(.*))?$/.exec(body);
    if (html) {
      add({ id: html[1] ?? `shell ${html[2]}`, type: "html-viewer", rest: body, label: "", value: unquote(html[3] ?? ""), window });
      continue;
    }
    if (!r) continue;
    for (const c of rowControls(row, body, window, !!r[2])) add(c);
  }
  const top = out.windows.at(-1);
  if (top?.title) out.title = top.title;
  if (lines.some((l) => l.startsWith(DAMAGED_NOTE))) out.damaged = true;
  const main = /^WINDOW 0 /m.test(text);
  if (main && isLogonScreen(out.program, out.screen)) out.logon = true;
  return out;
}
