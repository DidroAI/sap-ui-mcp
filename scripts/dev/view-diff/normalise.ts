/**
 * Parses a compact (or full) screen view into the common model (model.ts):
 * one parser for the line grammar of Web GUI and SAP GUI scripting
 * (`<id>  <type>  <text>`, src/view/compact.ts), one for DIAG's row grammar
 * (`r<row>  label  NAME@col=[value]`, src/surfaces/diag/decoder/view.ts).
 *
 * It reads the views of the 2026-12-04 readers and of today's; what it
 * cannot place goes to `unparsed`. DIAG prints no label next to a field: a
 * field takes the last label before it on its row, which is how SAP draws
 * a label and is also what the other readers do.
 */
import { type Block, type BlockKind, canonKey, emptyModel, type Field, type FieldKind, type Method, norm, type States, type ViewModel } from "./model.js";

/** A function key in parentheses, as the views write it. */
const KEY = String.raw`(?:(?:Ctrl|Shift|Alt)\+)*(?:F\d{1,2}|Enter|Escape|Esc|Page ?up|Page ?down|Del(?:ete)?|Insert|Home|End|[A-Z0-9])|VKey \d+`;
const KEY_AT_END = new RegExp(String.raw`\((${KEY})\)\)?\s*$`, "i");

/** `ctxtVBAK-VBELN` -> `VBAK-VBELN`; `ctxtSVALD-VALUE[0,21]` -> `SVALD-VALUE`. */
export function sapName(id: string): string {
  const last = id.split("/").pop() ?? id;
  return last.replace(/^(ctxt|txt|cmb|chk|rad|pwd|lbl|btn|tabp|tbl|box|cntl|okcd)/, "").replace(/\[[\d,]+\]$/, "");
}

/** The container of a control: `cntlGRID1/shell` -> GRID1; DIAG `GRID1 (shell 102)` -> GRID1. */
function containerOf(id: string): string {
  const m = /cntl([^/]+)/.exec(id);
  if (m) return m[1] as string;
  const d = /^([A-Z0-9_%]+) \(shell/.exec(id);
  return d ? (d[1] as string) : "";
}

const isStates = (s: string): States => ({
  ...(/\(edit\)/.test(s) ? { input: true, readOnly: false } : {}),
  ...(/\(read-only\)/.test(s) ? { readOnly: true, input: false } : {}),
  ...(/(^|\s)required\b|\(required\)/.test(s) ? { required: true } : {}),
  ...(/greyed out|\(disabled\)/.test(s) ? { greyed: true } : {}),
  ...(/\(f4\)|value help/.test(s) ? { f4: true } : {}),
});

/** Gives every key a number when it repeats (step loops, several "to" fields), so the keys stay unique. */
function uniqueKeys<T extends { keys: string[] }>(items: T[]): T[] {
  const seen = new Map<string, number>();
  for (const it of items)
    it.keys = it.keys.map((k) => {
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return n ? `${k}#${n}` : k;
    });
  return items;
}

function finish(m: ViewModel, text: string): ViewModel {
  uniqueKeys(m.fields);
  uniqueKeys(m.buttons);
  uniqueKeys(m.tabs);
  uniqueKeys(m.blocks);
  m.chars = text.length;
  m.lines = text.split("\n").length;
  return m;
}

function header(line: string, m: ViewModel) {
  const get = (k: string) => new RegExp(`${k} (\\S*)`).exec(line)?.[1] ?? "";
  m.header.tcode = get("TRANSACTION");
  m.header.program = get("PROGRAM");
  m.header.screen = get("SCREEN").replace(/^0+(?=\d)/, "");
  m.header.system = /SYSTEM (\S+)/.exec(line)?.[1] ?? "";
  m.header.user = get("USER");
}

function blockKeys(kind: BlockKind, id: string, ordinal: number): string[] {
  const c = containerOf(id);
  return [...(c ? [`${kind}:${c}`] : []), `${kind}#${ordinal}`];
}

// ---------------------------------------------------------------------------------------------------------------
// Web GUI and SAP GUI scripting: `<id>  <type>  <rest>`

export function parseClassic(text: string, method: Method): ViewModel {
  const m = emptyModel(method);
  let win = 0;
  let block: Block | undefined;
  const ordinals = new Map<BlockKind, number>();
  const addBlock = (b: Omit<Block, "keys" | "window">, id: string) => {
    const n = ordinals.get(b.kind) ?? 0;
    ordinals.set(b.kind, n + 1);
    const made: Block = { ...b, keys: blockKeys(b.kind, id, n), window: win };
    block = made;
    m.blocks.push(made);
    return made;
  };
  const diag = method === "diag";
  let inList: Block | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (line.startsWith("TRANSACTION")) {
      header(line, m);
      continue;
    }
    if (line.startsWith("NUMBERS") || line.startsWith("NOTE") || line.startsWith("CHANGED") || line.startsWith("This is")) continue;
    const w = /^WINDOW wnd\[(\d+)\]\s+"(.*)"/.exec(line);
    if (w) {
      win = Number(w[1]);
      // DIAG escapes a quote in a title (\"); the other readers do not.
      m.windows.push({ index: win, title: diag ? (w[2] as string).replace(/\\"/g, '"') : (w[2] as string), popup: win > 0 });
      block = inList = undefined;
      continue;
    }
    // DIAG's compact view (src/surfaces/diag/decoder/view.ts since 2026-12-06): the shared grammar, with DIAG's own control blocks.
    if (diag) {
      if (/^(cursor:|note |\(blocked by the popup| {2}\(\d+ more lines? behind the popup)/.test(line)) continue;
      if (line.startsWith("keys  keys  ")) {
        diagKeyItems(m, line.slice(12).replace(/ {2}\(\d+ more: .*\)$/, ""), win, line);
        continue;
      }
      if (line.startsWith("  ")) {
        const t = line.trim();
        if (block && (/^row \d+/.test(t) || (block.kind === "tree" && !/^\.\.\.|^\(\d+ more nodes/.test(t)))) block.shown++;
        continue;
      }
      if (inList && /^r\d+  /.test(line)) {
        inList.shown++;
        continue;
      }
      const list = /^list  (\d+) rows(?:, (\d+) on show)?/.exec(line);
      if (list) {
        inList = addBlock({ kind: "list", name: "list", total: Number(list[1]), shown: 0, columns: [], line }, "list");
        continue;
      }
      const r = /^(?:r\d+(?: \(scrolled out of view\))?  )?((?:table|grid|tree|text-editor|html|toolbar|control) .*)$/.exec(line);
      if (r && !/^\S+  (?:toolbar|table|grid|tree)  /.test(line)) {
        block = undefined;
        if (parseDiagControl(r[1] as string, line, addBlock, m, win)) continue;
      }
    }
    if (line.startsWith("  ")) {
      const t = line.trim();
      if (/^\(\d+ more lines behind the popup/.test(t)) continue;
      if (!block) {
        m.unparsed.push(line);
        continue;
      }
      if (/^columns: /.test(t)) {
        if (!block.columns.length) block.columns = splitColumns(t.slice(9));
      } else if (/^(row \d+|line \d+:)/.test(t) || (block.kind === "tree" && (/\{node /.test(t) || /^\[[+-]\]/.test(t)))) block.shown++;
      else if (/^\.\.\. (\d+) more rows/.test(t) && block.total === undefined) block.total = block.shown + Number(/(\d+)/.exec(t)?.[1]);
      continue;
    }
    const p = line.split("  ");
    const id = p[0] as string;
    const type = p[1] ?? "";
    const rest = p.slice(2).join("  ");
    block = undefined;
    switch (type) {
      case "command-field":
        m.okcd = true;
        break;
      case "menubar":
        // DIAG has no menu ids: `Sales document, Edit (greyed out), ...  (every entry: ...)`.
        m.menus = rest.includes("{menu[")
          ? [...rest.matchAll(/([^,{]+?) \{menu\[\d+\]\}/g)].map((x) => (x[1] as string).trim())
          : rest.replace(/ {2}\(every entry.*$/, "").split(", ").map((x) => x.replace(/ \(greyed out\)$/, "").trim());
        break;
      case "status": {
        const s = /^(?:([A-Z]): )?(.*?)(?:  \([A-Z0-9/_]+ \d+\))?$/.exec(rest);
        m.status = { type: s?.[1] ?? "", text: (s?.[2] ?? rest).trim() };
        break;
      }
      case "field":
      case "dropdown": {
        const f = /^(.*?) = "((?:[^"\\]|\\.)*)"(.*)$/.exec(rest);
        const label = (f?.[1] ?? rest).trim();
        const value = f?.[2] ?? "";
        const states = isStates(f?.[3] ?? rest);
        pushField(m, { kind: type as FieldKind, name: sapName(id), label, value, states, window: win, line });
        break;
      }
      case "checkbox":
      case "radio": {
        const c = /^\[(.)\]\s*(.*?)(\s{2}\(.*)?$/.exec(rest);
        pushField(m, { kind: type, name: sapName(id), label: (c?.[2] ?? rest).trim(), value: c?.[1] === "x" ? "x" : "", checked: c?.[1] === "x", states: isStates(c?.[3] ?? ""), window: win, line });
        break;
      }
      case "label":
        // A text field of SAP's (txtKUAGV-TXTPA) the reader shows as a label: a read-only field. A plain label is not compared.
        if (/^txt/.test(id.split("/").pop() ?? "")) pushField(m, { kind: "label", name: sapName(id), label: "", value: rest.replace(/\s+\(.*\)$/, "").trim(), states: { readOnly: true, input: false }, window: win, line });
        break;
      case "group":
        m.groups.push(rest.trim());
        break;
      case "tab": {
        const selected = /\(selected\)/.test(rest);
        const t = rest.replace(/\s*\(selected\)/, "").trim();
        m.tabs.push({ keys: [`tab:${sapName(id)}`, `tabtext:${norm(t)}`], window: win, text: t, selected, line });
        break;
      }
      case "button":
        pushClassicButton(m, id, rest, win, line);
        break;
      case "toolbar":
        for (const t of braced(rest)) {
          // The main window's standard toolbar (compact.ts since 2026-12-06): its function keys, `Back {btn[3]} (F3)`.
          if (/(^|\/)tbar\[0\]$/.test(id)) {
            pushClassicButton(m, t.id, `${t.text}${t.notes ? ` ${t.notes}` : ""}`, win, line);
            continue;
          }
          // Web GUI writes such a button as btn<FCODE> (btnLEFT for `Back {LEFT}`).
          const text = shownPart(t.text);
          m.buttons.push({ keys: [`ctl:${norm(text)}`, `btn:${t.id}`], window: win, where: "control", text, states: isStates(t.notes), line });
        }
        break;
      case "tabs":
        // A tab strip on one line (compact.ts since 2026-12-06): `Sales {tabpT\01} (selected), Shipping {tabpT\02}`.
        for (const t of braced(rest)) {
          const selected = /\(selected\)/.test(t.notes);
          m.tabs.push({ keys: [`tab:${sapName(t.id)}`, `tabtext:${norm(t.text)}`], window: win, text: t.text, selected, line });
        }
        break;
      case "table": {
        const r = /rows (\d+|\?) \(visible (\d+|\?)\)(?: "([^"]*)")?/.exec(rest);
        addBlock({ kind: "table", name: id, title: r?.[3], total: r && r[1] !== "?" ? Number(r[1]) : undefined, shown: 0, columns: [], line }, id);
        break;
      }
      case "grid": {
        const r = /^(\d+) rows(?: "([^"]*)")?/.exec(rest);
        const cols = /columns: (.*)$/.exec(rest)?.[1];
        addBlock({ kind: "grid", name: id, title: r?.[2], total: r ? Number(r[1]) : undefined, shown: 0, columns: cols ? splitColumns(cols) : [], line }, id);
        break;
      }
      case "tree": {
        const r = /^(\d+) nodes shown(?: of (\d+))?/.exec(rest);
        const cols = /columns: (.*)$/.exec(rest)?.[1];
        addBlock({ kind: "tree", name: id, total: r ? Number(r[2] ?? r[1]) : undefined, shown: 0, columns: cols ? cols.split(" | ").map((c) => c.trim()) : [], line }, id);
        break;
      }
      case "list": {
        const r = /^(\d+) rows/.exec(rest);
        addBlock({ kind: "list", name: id, total: r ? Number(r[1]) : undefined, shown: 0, columns: [], line }, id);
        break;
      }
      case "text-editor":
      case "abap-editor": {
        const r = /(\d+) lines/.exec(rest);
        addBlock({ kind: "editor", name: id, total: r ? Number(r[1]) : undefined, shown: 0, columns: [], line }, id);
        break;
      }
      case "html-viewer":
        addBlock({ kind: "html", name: id, shown: 0, columns: [], unread: /cannot be read/.test(rest), line }, id);
        break;
      default:
        if (/shell|splitter|picture|container|gos/i.test(type)) break; // layout controls: no content to compare
        m.unparsed.push(line);
    }
  }
  return finish(m, text);
}

/** The items of a line `Text {id} (notes), Text {id}`: a text may hold commas and parentheses, the braces end it. */
function braced(s: string): { text: string; id: string; notes: string }[] {
  return [...s.matchAll(/(?:^|, )(.*?) \{([^{}]+)\}((?: \((?:[^()]|\([^()]*\))*\))*)(?=, |$)/g)].map((x) => ({ text: (x[1] ?? "").trim(), id: x[2] ?? "", notes: (x[3] ?? "").trim() }));
}

function splitColumns(s: string): string[] {
  // `A=Title | B=Title` (grid), `0 Item=txtVBAP-POSNR (read-only), 1 Material=...` or `0 Item, 1 Material; 93 more ...` (table control)
  if (s.includes(" | ")) return s.split(" | ").map((c) => c.replace(/=.*$/, "").trim());
  return s
    .replace(/;.*$/, "")
    .split(/, (?=\d+ )/)
    .map((c) => c.replace(/^\d+ /, "").replace(/=.*$/, "").trim());
}

function pushField(m: ViewModel, f: Omit<Field, "keys">) {
  m.fields.push({ ...f, keys: [`f:${f.name}`, ...(f.label ? [`fl:${norm(f.label)}`] : [])] });
}

/** `Hold: Hold Document`: the text the button shows, before its tooltip (as parseDiag reads `keys:` and `toolbar:`). */
const shownPart = (s: string): string => (s.includes(": ") ? (s.split(": ")[0] as string) : s);

function pushClassicButton(m: ViewModel, id: string, rest: string, win: number, line: string) {
  const states = isStates(rest);
  // Web GUI: `(behind ">>")`, a toolbar button in the overflow menu.
  const body = rest.replace(/\s+\(behind "[^"]*"\)\s*$/, "").replace(/\s+\(greyed out[^)]*\)\s*$/, "");
  const fkey = /^btn\[(\d+)\]$/.test(id.split("/").pop() ?? "");
  const key = KEY_AT_END.exec(body)?.[1];
  // Text: up to two blanks before a parenthesis (the tooltip), or the key in parentheses; `Hold: Hold Document`
  // (compact.ts since 2026-12-06, as DIAG writes it): the text before the tooltip.
  // DIAG writes a screen button's function code after its text: `Display header details {HEAD}`.
  const text = shownPart(body.replace(/\s{2,}\(.*$/, "").replace(KEY_AT_END, "").replace(/\s+$/, "").replace(/\s+\($/, "").replace(/ \{[^{}]+\}$/, ""));
  const multi = /^(.*)\{([^}]+)\}(.*)$/.exec(id);
  if (multi && /Multiple selection/i.test(text)) {
    // SAP GUI folds the multiple selection buttons of a selection screen: one per name in braces.
    for (const _ of (multi[2] as string).split(",")) m.buttons.push({ keys: ["multisel"], window: win, where: "screen", text, states, line });
    return;
  }
  if (/^Multiple selection$/i.test(text) && !fkey) {
    m.buttons.push({ keys: ["multisel"], window: win, where: "screen", text, states, line });
    return;
  }
  // A control's toolbar button as Web GUI writes it: btn&DETAIL (an ALV grid's), dbtn%GOS_TOOLBOX (services for object).
  if (/^(btn&|dbtn|btn%GOS)/.test(id.split("/").pop() ?? "")) {
    m.buttons.push({ keys: [`ctl:${norm(text)}`], window: win, where: "control", text: text.trim(), states, line });
    return;
  }
  if (fkey) {
    // No key in the text (`btn[94]  button  Program Options...`): the virtual key number, as DIAG writes it (VKey 94).
    const k = canonKey(key) ?? `vkey ${/\[(\d+)\]$/.exec(id)?.[1]}`;
    m.buttons.push({ keys: [...(k ? [`key:${k}`] : []), `fk:${norm(text)}`], window: win, where: "fkey", text: text.trim(), key: k, states, line });
  } else m.buttons.push({ keys: [`bt:${norm(text)}`, `btn:${sapName(id)}`], window: win, where: "screen", text: text.trim(), states, line });
}

// ---------------------------------------------------------------------------------------------------------------
// DIAG: header, `WINDOW n`, `menu:`, `keys:`, `toolbar:`, `r<row>  ...` and control blocks

/** One element of a DIAG row line. */
const FIELD_RE = /^([A-Z0-9_%/\-$]+(?:-[A-Z0-9_%/$]+)?)@(\d+)=(?:dropdown )?(\[(.*?)\]|"((?:[^"\\]|\\.)*)")(.*)$/;
const BOX_RE = /^(\[(.)\]|\((.)\)) ?(.*?) ?([A-Z0-9_%/\-]+)@(\d+)(.*)$/;
const PUSH_RE = /^<(.*)>(?:\{([^}]*)\})?@(\d+)(.*)$/;

export function parseDiag(text: string): ViewModel {
  const m = emptyModel("diag");
  let win = 0;
  let block: Block | undefined;
  let inList: Block | undefined;
  const ordinals = new Map<BlockKind, number>();
  const addBlock = (b: Omit<Block, "keys" | "window">, id: string) => {
    const n = ordinals.get(b.kind) ?? 0;
    ordinals.set(b.kind, n + 1);
    block = { ...b, keys: blockKeys(b.kind, id, n), window: win };
    m.blocks.push(block);
    return block;
  };
  const keyItems = (s: string, line: string) => {
    for (const it of s.split(" | ")) {
      const k = new RegExp(String.raw`^(.*?) \((${KEY})\)(.*)$`, "i").exec(it.trim());
      const raw = (k?.[1] ?? it).trim();
      // `Orders: List of sales orders (F7)`: the text, then the tooltip.
      const textPart = raw.includes(": ") ? (raw.split(": ")[0] as string) : raw;
      const key = canonKey(k?.[2]);
      m.buttons.push({ keys: [...(key ? [`key:${key}`] : []), `fk:${norm(textPart)}`], window: win, where: "fkey", text: textPart, key, states: isStates(k?.[3] ?? it), line });
    }
  };
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (line.startsWith("TRANSACTION")) {
      header(line, m);
      continue;
    }
    if (/^(fields |cursor:|note |NUMBERS|NOTE|\(\d+ more keys|\(behind the popup|greyed out \(SAP)/.test(line)) continue;
    if (line.startsWith("sbar  status  ")) {
      const rest = line.slice(14);
      const s = /^(?:([A-Z]): )?(.*?)(?:  \([A-Z0-9/_]+ ?\d*\))?(?:  \((termination|exit) message.*)?$/.exec(rest);
      m.status = { type: s?.[1] ?? "", text: (s?.[2] ?? rest).trim() };
      continue;
    }
    const w = /^WINDOW (\d+)( popup)?\s+"((?:[^"\\]|\\.)*)"/.exec(line);
    if (w) {
      win = Number(w[1]);
      m.windows.push({ index: win, title: (w[3] as string).replace(/\\"/g, '"'), popup: !!w[2] });
      block = inList = undefined;
      continue;
    }
    if (/^\(blocked by the popup/.test(line)) continue;
    if (line === "okcd  command-field") {
      m.okcd = true;
      continue;
    }
    if (line.startsWith("menu: ")) {
      if (win === 0) m.menus = line.slice(6).replace(/\s+\(every entry.*$/, "").split(" | ").map((s) => s.replace(/ \(greyed out\)$/, "").trim());
      continue;
    }
    if (line.startsWith("keys: ")) {
      keyItems(line.slice(6), line);
      continue;
    }
    if (line.startsWith("toolbar: ")) {
      keyItems(line.slice(9), line);
      continue;
    }
    if (line.startsWith("  ")) {
      const t = line.trim();
      if (!block) continue;
      if (/^row \d+/.test(t) || (block.kind === "tree" && !/^\.\.\.|^\(\d+ more nodes/.test(t))) block.shown++;
      continue;
    }
    // A list's rows: `r5  cell | cell` after the `list` line.
    if (inList && /^r\d+  /.test(line)) {
      inList.shown++;
      continue;
    }
    const list = /^list  (\d+) rows(?:, (\d+) on show)?/.exec(line);
    if (list) {
      inList = addBlock({ kind: "list", name: "list", total: Number(list[1]), shown: 0, columns: [], line }, "list");
      continue;
    }
    const r = /^r(\d+)(?: \(scrolled out of view\))?  (.*)$/.exec(line);
    if (!r) {
      m.unparsed.push(line);
      continue;
    }
    const body = r[2] as string;
    block = undefined;
    if (parseDiagControl(body, line, addBlock, m, win)) continue;
    parseDiagRow(body, line, m, win);
  }
  return finish(m, text);
}

function parseDiagControl(body: string, line: string, addBlock: (b: Omit<Block, "keys" | "window">, id: string) => Block, m: ViewModel, win: number): boolean {
  let c: RegExpExecArray | null;
  if ((c = /^tabs ([^:]+): (.*)$/.exec(body))) {
    for (const t of (c[2] as string).split(" | ")) {
      const x = /^(.*?)( \(selected\))? \{([^}]*)\}$/.exec(t.trim());
      const text = (x?.[1] ?? t).trim();
      m.tabs.push({ keys: [`tab:${x?.[3] ?? ""}`, `tabtext:${norm(text)}`], window: win, text, selected: !!x?.[2], line });
    }
    return true;
  }
  if ((c = /^table (\S+)(?: "((?:[^"\\]|\\.)*)")?  (\d+) rows \((\d+) with data on show\), (\d+) columns: (.*)$/.exec(body))) {
    const cols = (c[6] as string).replace(/ \| right of the edge.*$/, "").replace(/ \| \(\d+ more.*$/, "").split(" | ").map((x) => x.replace(/ [A-Z0-9_]+-[A-Z0-9_]+$/, "").trim());
    addBlock({ kind: "table", name: c[1] as string, title: c[2], total: Number(c[3]), shown: 0, columns: cols, line }, `cntl${c[1]}`);
    return true;
  }
  if ((c = /^grid (.*?)  (\d+) rows, \d+ columns: (.*)$/.exec(body))) {
    const cols = (c[3] as string).replace(/; empty in the rows on show: (.*)$/, " | $1").split(/ \| |, /).map((x) => x.replace(/=.*$/, "").trim());
    addBlock({ kind: "grid", name: c[1] as string, total: Number(c[2]), shown: 0, columns: cols, line }, c[1] as string);
    return true;
  }
  if ((c = /^tree (.*?)  (\d+) nodes on show(?:; columns: (.*))?$/.exec(body))) {
    addBlock({ kind: "tree", name: c[1] as string, total: Number(c[2]), shown: 0, columns: c[3] ? c[3].split(" | ").map((x) => x.trim()) : [], line }, c[1] as string);
    return true;
  }
  if ((c = /^text-editor (.*?)(?: \(read-only\))?  "/.exec(body))) {
    addBlock({ kind: "editor", name: c[1] as string, shown: 0, columns: [], line }, c[1] as string);
    return true;
  }
  if ((c = /^html (.*?)  "/.exec(body))) {
    addBlock({ kind: "html", name: c[1] as string, shown: 0, columns: [], line }, c[1] as string);
    return true;
  }
  if ((c = /^toolbar (.*?): (.*)$/.exec(body))) {
    for (const b of (c[2] as string).split(" | ")) {
      const t = b.replace(/^\[x\] /, "").replace(/ \(menu\)/, "");
      const greyed = / \(greyed out\)$/.test(t);
      const text = t.replace(/ \(greyed out\)$/, "").trim();
      m.buttons.push({ keys: [`ctl:${norm(text)}`], window: win, where: "control", text, states: greyed ? { greyed: true } : {}, line });
    }
    return true;
  }
  if ((c = /^control (.*?)  (\S+)/.exec(body))) {
    const type = c[2] as string;
    // An ABAP editor, a toolbar or a picture DIAG does not read: kept as a block the content of which is unread.
    if (/AbapEditor|TextEdit/i.test(type)) addBlock({ kind: "editor", name: c[1] as string, shown: 0, columns: [], unread: true, line }, c[1] as string);
    return true;
  }
  return false;
}

function parseDiagRow(body: string, line: string, m: ViewModel, win: number) {
  let label = "";
  // A checkbox or radio button without a text: `[x]  NAME@0`, one element, not two.
  const parts = body.replace(/(\[.\]|\(.\))  (?=[A-Z0-9_%/-]+@\d)/g, "$1 ").split("  ");
  for (const part of parts) {
    const t = part.trim();
    if (!t) continue;
    let x: RegExpExecArray | null;
    if ((x = FIELD_RE.exec(t))) {
      const input = x[3]?.startsWith("[") ?? false;
      const value = (input ? x[4] : x[5]) ?? "";
      const states: States = { input, readOnly: !input, ...isStates(x[6] ?? "") };
      const kind: FieldKind = /=dropdown /.test(t) ? "dropdown" : "field";
      pushField(m, { kind, name: x[1] as string, label, value: value.replace(/\\"/g, '"'), states, window: win, line });
      continue;
    }
    if ((x = BOX_RE.exec(t))) {
      const mark = x[2] ?? x[3];
      pushField(m, { kind: x[1]?.startsWith("[") ? "checkbox" : "radio", name: x[5] as string, label: (x[4] ?? "").trim(), value: mark === "x" || mark === "o" ? "x" : "", checked: mark === "x" || mark === "o", states: isStates(x[7] ?? ""), window: win, line });
      continue;
    }
    if ((x = PUSH_RE.exec(t))) {
      const text = (x[1] as string).trim();
      const states = isStates(x[4] ?? "");
      if (/^Multiple selection$/i.test(text)) m.buttons.push({ keys: ["multisel"], window: win, where: "screen", text, states, line });
      else m.buttons.push({ keys: [`bt:${norm(text)}`, ...(x[2] ? [`fc:${x[2]}`] : [])], window: win, where: "screen", text, states, line });
      continue;
    }
    const g = /^-- (.*) --$/.exec(t);
    if (g) {
      m.groups.push(g[1] as string);
      continue;
    }
    // Anything else on a row is a text: the label of the fields after it.
    label = t;
  }
}

/** DIAG's `keys  keys  Item (F2), Orders: List of sales orders (F7)`: function keys without a button. */
function diagKeyItems(m: ViewModel, s: string, win: number, line: string) {
  for (const it of s.split(/, (?=[^,]*\()/)) {
    const k = new RegExp(String.raw`^(.*?) \((${KEY})\)(.*)$`, "i").exec(it.trim());
    const textPart = shownPart((k?.[1] ?? it).trim());
    const key = canonKey(k?.[2]);
    m.buttons.push({ keys: [...(key ? [`key:${key}`] : []), `fk:${norm(textPart)}`], window: win, where: "fkey", text: textPart, key, states: isStates(k?.[3] ?? it), line });
  }
}

/** DIAG's compact view is in the shared grammar since 2026-12-06 (`WINDOW wnd[0]`); its full view and older views in its row grammar. */
export function parseView(text: string, method: Method): ViewModel {
  return method === "diag" && !/^WINDOW wnd\[\d+\]/m.test(text) ? parseDiag(text) : parseClassic(text, method);
}
