/** Trees: their nodes, and the one with the focus. Runs in the page. */

/** A node of a tree as the page holds it (treeRows). */
export interface TreeRow {
  /** Its line, from 0, as the tree's scrollbar counts. */
  at: number;
  key: string;
  depth: number;
  /** The node's own text: its hierarchy cell's, without the texts of other columns. */
  text: string;
  /** "+" collapsed, "-" expanded, "" a leaf, "?" not readable on this page (GitHub #273). */
  state: string;
  /** Drawn in the tree's frame (Web GUI keeps lines it scrolled away from in the page, without a size). */
  drawn: boolean;
  /** State "?" and not open: the line below it is held and not deeper, or it is the tree's last line. */
  shut?: boolean;
}

/** What treeRows reads. */
export interface TreeRead {
  rows: TreeRow[];
  total: number;
  known: boolean;
  /** The lines of the top nodes, when the tree indexes every line. */
  tops?: number[];
  /** The key of every node the tree indexes, by line, those the page holds no row of too; absent when it indexes none. */
  keys?: string[];
}

/**
 * The nodes tree `sid` holds in the page, drawn or not, in their order, and
 * how many lines the tree has (its scrollbar's count; the nodes held when it
 * has none). For a walk down a path of node texts and for what an expand
 * showed (actions/nodes-and-rows.ts). A text when there is no such tree.
 */
export function treeRows(a: { sid: string }): TreeRead | string {
  // The same reading as extractLook's (each page function closes over nothing).
  const nodeState = (hic: Element | undefined): string => {
    if (!hic) return "?";
    const ls = `${hic.getAttribute("data-ls") ?? ""} ${hic.getAttribute("lsdata") ?? ""}`;
    // Key 5, or sStatus where the page names its keys (S/4HANA 2023 FPS03, GitHub #273).
    const k5 = /[{,]\s*"?(?:5|sStatus)"?\s*:\s*['"]([A-Za-z_]+)['"]/.exec(ls)?.[1]?.toUpperCase();
    if (k5 === "EXPANDED") return "-";
    if (k5 === "COLLAPSED") return "+";
    if (k5 === "INDENT" || k5 === "LEAF") return "";
    const inCell = [hic, ...Array.from(hic.querySelectorAll("[acf],[altaction],[aria-expanded],[class]"))];
    const acts = inCell.map((e) => `${e.getAttribute("altaction") ?? ""} ${e.getAttribute("acf") ?? ""}`).join(" ");
    if (/\bHICEXP\b/.test(acts)) return "+";
    if (/\bHICCOL\b/.test(acts)) return "-";
    const tr = hic.closest("tr");
    const aria = [tr, ...inCell].map((e) => e?.getAttribute("aria-expanded")).find((v) => v === "true" || v === "false");
    if (aria) return aria === "true" ? "-" : "+";
    const cls = inCell.map((e) => e.getAttribute("class") ?? "").join(" ");
    if (/\burSTExpClo\b|\blsSTStatusIcon--collapsed\b/.test(cls)) return "+";
    if (/\burSTExpOp\b|\blsSTStatusIcon--expanded\b/.test(cls)) return "-";
    const st = hic.getAttribute("st");
    if (st === "-") return "+";
    if (st === "+") return "-";
    return "?";
  };
  const execAll = (text: string, re: RegExp): RegExpExecArray[] => {
    const out: RegExpExecArray[] = [];
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (let m = g.exec(text); m; m = g.exec(text)) out.push(m);
    return out;
  };
  const sidOf = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? "";
    return (/OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "").replace(/\\\\/g, "\\");
  };
  const trees = Array.from(document.querySelectorAll("[data-ls*=\"Type:'GuiTree'\"]")).filter((el) => el.getBoundingClientRect().width > 0);
  const root = trees.find((el) => sidOf(el) === a.sid) ?? (a.sid === "" && trees.length === 1 ? trees[0] : undefined);
  if (!root) return `no tree named ${a.sid || "(no id given)"} on this screen`;
  const strip = (s: string) => s.replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  const ls = root.getAttribute("data-ls") ?? "";
  const keys = execAll(/nodeindexes:\[(.*?)\]\]/.exec(ls)?.[1] ?? "", /\['((?:[^'\\]|\\.)*)',/g).map((x) => strip(x[1] ?? ""));
  const box = root.getBoundingClientRect();
  // How many lines the tree has: its scrollbar's count (key 10, or iItemCount where the page names its keys), else
  // the nodes it indexes. NaN when neither says.
  // The bar the tree names (vsbid), else the vertical one whose lsdata names the tree, as the view finds it.
  const owner = (e: Element) => {
    const m = /[{,]\s*"?(?:6|sScrolledElementId)"?\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/.exec(e.getAttribute("data-ls") ?? e.getAttribute("lsdata") ?? "");
    return (m?.[1] ?? m?.[2] ?? "").replace(/\\x([0-9a-fA-F]{2})/g, (_x, h) => String.fromCharCode(parseInt(h, 16)));
  };
  const named = document.getElementById(root.getAttribute("vsbid") ?? "");
  const bar =
    named?.getAttribute("ct") === "SCB"
      ? named
      : Array.from(document.querySelectorAll("[ct='SCB']")).find((e) => owner(e) === root.id && !/HORIZONTAL/.test(`${e.getAttribute("data-ls") ?? e.getAttribute("lsdata") ?? ""} ${e.getAttribute("scd") ?? ""}`));
  const barLs = bar?.getAttribute("ct") === "SCB" ? (bar.getAttribute("lsdata") ?? bar.getAttribute("data-ls") ?? "") : "";
  const counted = Number(/[{,]\s*"?(?:10|iItemCount)"?\s*:\s*(\d+)/.exec(barLs)?.[1] ?? 0);
  const lines = Math.max(counted, keys.length) || NaN;
  // The third value of a line in the index is -1 for a top node.
  const third = execAll(/nodeindexes:\[(.*?)\]\]/.exec(ls)?.[1] ?? "", /\['(?:[^'\\]|\\.)*',\s*-?\d+,\s*(-?\d+)/g).map((x) => Number(x[1]));
  const tops = third.length === lines && third[0] === -1 ? third.flatMap((d, at) => (d === -1 ? [at] : [])) : undefined;
  // A text view's text as its lsdata holds it (key 0, or sText where the page names its keys); undefined when it holds none.
  const lsText = (e: Element): string | undefined => {
    const m = /[{,]\s*["']?(?:0|sText)["']?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/.exec(e.getAttribute("lsdata") ?? "");
    if (!m) return undefined;
    // \xHH and \uHHHH as Web GUI writes them (umlauts, accents), then any other escaped character as itself.
    const unesc = (x: string) =>
      x
        .replace(/\\x([0-9a-fA-F]{2})/g, (_x, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\u([0-9a-fA-F]{4})/g, (_x, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\(.)/g, "$1");
    if (m[1] !== undefined) {
      try {
        return strip(JSON.parse(`"${m[1]}"`) as string);
      } catch {
        return strip(unesc(m[1]));
      }
    }
    return strip(unesc(m[2] ?? ""));
  };
  // An element's text without the placeholders inside it.
  const PLACEHOLDER = "[data-emptytext='true'],[class*='--emptytext']";
  const ownText = (e: Element) => {
    let t = "";
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const ph = n.parentElement?.closest(PLACEHOLDER);
      if (!ph || !e.contains(ph)) t += ` ${n.nodeValue ?? ""}`;
    }
    return strip(t);
  };
  const squeeze = (s: string) => s.replace(/\s+/g, "");
  const held: (TreeRow & { dd: string })[] = [];
  for (const tr of Array.from(root.querySelectorAll("tr[iidx]"))) {
    const at = Number(tr.getAttribute("iidx"));
    const hic = tr.querySelector("td[subct='HIC']");
    if (!hic || Number.isNaN(at)) continue;
    const r = hic.getBoundingClientRect();
    // The node's text: its text views (the text their lsdata holds, else the one they show) and text links. S/4HANA's
    // cell also holds hidden help for screen readers, and on 2023 an "Empty" placeholder before an SAP Easy Access node's text.
    const said = Array.from(hic.querySelectorAll("[ct='TV'],a[ct='LN']"))
      .filter((e) => !e.matches(PLACEHOLDER))
      .map((e) => (e.getAttribute("ct") === "TV" ? lsText(e) : undefined) || ownText(e))
      .filter(Boolean);
    const dd = strip((tr.getAttribute("dddata") ?? "").split("#")[0] ?? "");
    held.push({
      at,
      dd,
      key: dd || (keys[at] ?? ""),
      depth: Number(hic.getAttribute("lv") ?? 0),
      text: said.length ? said.join(" ") : strip(hic.textContent ?? ""),
      state: nodeState(hic),
      drawn: r.height > 0 && r.bottom > box.top + 2 && r.top < box.bottom - 2,
    });
  }
  // The lines of the tree, one row each. The page can hold rows that are no line of it (GitHub #273, SAP Easy Access
  // on S/4HANA 2023 FPS03): rows not drawn past its last line or inside a collapsed node, and more than one row for a
  // line. Read as nodes, they made a name fit several nodes of a path walk, though the view showed it once.
  const agree = (r: { at: number; dd: string }) => !!r.dd && !!keys[r.at] && squeeze(r.dd) === squeeze(keys[r.at] ?? "");
  const best = new Map<number, TreeRow & { dd: string }>();
  for (const r of held) {
    if (!r.drawn && !Number.isNaN(lines) && r.at >= lines) continue;
    const had = best.get(r.at);
    // Of the rows on one line: the one drawn, else the one whose node the tree indexes there, else the first one held
    // (Web GUI adds rows after those it keeps).
    const rank = (x: TreeRow & { dd: string }) => (x.drawn ? 2 : 0) + (agree(x) ? 1 : 0);
    if (!had || rank(r) > rank(had)) best.set(r.at, r);
  }
  const lined = [...best.values()].sort((x, y) => x.at - y.at);
  const rows: TreeRow[] = [];
  let shut: TreeRow | undefined;
  for (const { dd: _dd, ...r } of lined) {
    if (shut && r.depth <= shut.depth) shut = undefined;
    // A row not drawn below a collapsed node, and deeper: no line of the tree (a drawn one says the state is wrong).
    if (shut && !r.drawn) continue;
    rows.push(r);
    if (!shut && r.state === "+") shut = r;
  }
  rows.sort((x, y) => x.at - y.at);
  // A node the page says nothing of: a leaf when the tree says it of other nodes; when it says it of none, a node
  // whose next line is deeper is open (its children are drawn), and the others stay unknown ("?").
  // A node whose next line the page does not hold may be open: its state stays unknown, and not "shut".
  const known = rows.some((r) => r.state !== "?");
  const total = Math.max(Number.isNaN(lines) ? 0 : lines, keys.length, rows.length ? (rows[rows.length - 1] as TreeRow).at + 1 : 0);
  rows.forEach((r, i) => {
    if (r.state !== "?") return;
    const next = rows[i + 1];
    const held = !!next && next.at === r.at + 1;
    if (held && next.depth > r.depth) r.state = "-";
    else if (known) r.state = "";
    else if (held || r.at + 1 >= total) r.shut = true;
  });
  return { rows, total, known, ...(tops ? { tops } : {}), ...(keys.length ? { keys } : {}) };
}

/**
 * The line of tree `sid` that node `node` is on (from 0, as the tree's
 * scrollbar counts), for a scroll that brings the node into view: a read
 * of the whole tree can leave it scrolled past the node (SPRO, Codex,
 * 2026-12-15). The node is found by its key among the nodes the page knows
 * (nodeindexes, also those not drawn). A text when the tree does not know it.
 */
export function nodeLine(a: { sid: string; node: string }): number | string {
  const execAll = (text: string, re: RegExp): RegExpExecArray[] => {
    const out: RegExpExecArray[] = [];
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (let m = g.exec(text); m; m = g.exec(text)) out.push(m);
    return out;
  };
  const sidOf = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? "";
    return (/OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "").replace(/\\\\/g, "\\");
  };
  const trees = Array.from(document.querySelectorAll("[data-ls*=\"Type:'GuiTree'\"]")).filter((el) => el.getBoundingClientRect().width > 0);
  const root = trees.find((el) => sidOf(el) === a.sid) ?? (a.sid === "" && trees.length === 1 ? trees[0] : undefined);
  if (!root) return `no tree named ${a.sid || "(no id given)"} on this screen`;
  const strip = (s: string) => s.replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  const want = strip(String(a.node));
  const keys = execAll(/nodeindexes:\[(.*?)\]\]/.exec(root.getAttribute("data-ls") ?? "")?.[1] ?? "", /\['((?:[^'\\]|\\.)*)',/g).map((x) => strip(x[1] ?? ""));
  const at = keys.indexOf(want);
  if (at >= 0) return at;
  // A row the page holds, drawn or not.
  const tr = Array.from(root.querySelectorAll("tr[iidx]")).find((t) => strip((t.getAttribute("dddata") ?? "").split("#")[0] ?? "") === want);
  const i = Number(tr?.getAttribute("iidx") ?? NaN);
  return Number.isNaN(i) ? `no node ${a.node} in ${sidOf(root)}` : i;
}

/**
 * The tree node that has the keyboard focus (a node just selected keeps it): the tree's id and the node's key,
 * for Right and Left, which open and close a node in SAP GUI but do nothing in a Web GUI tree (GitHub #273).
 * When nothing has the focus (S/4HANA 2023 leaves it on the page after the round trip of an expand), the node
 * SAP holds as selected (selectionState of the tree's lsdata) counts, if one tree of the top window holds one.
 * Undefined when the focus is not on a node of a tree, or is on something else than the page.
 */
export function focusedTreeNode(): { sid: string; node: string; held?: true } | undefined {
  const a = document.activeElement;
  const strip = (s: string) => s.replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  const sidOf = (ls: string) => (/OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "").replace(/\\\\/g, "\\");
  const tree = a?.closest("[data-ls*=\"Type:'GuiTree'\"]");
  const tr = a?.closest("tr[iidx]");
  if (!tree || !tr || !tree.contains(tr)) {
    if (a && a !== document.body && a !== document.documentElement) return undefined;
    // The window on top (as topWindowOpen finds it): a tree behind a popup does not get the key.
    let top = 0;
    for (const el of Array.from(document.querySelectorAll("[data-ls*='wnd[']"))) {
      const m = /wnd\[(\d+)\]/.exec(el.getAttribute("data-ls") ?? "");
      if (m && (el as HTMLElement).offsetWidth > 0) top = Math.max(top, Number(m[1]));
    }
    for (const el of Array.from(document.querySelectorAll("div[ct='PW'][data-ls]"))) {
      const m = /ModalNo:(\d+)/.exec(el.getAttribute("data-ls") ?? "");
      if (m && (el as HTMLElement).offsetWidth > 0) top = Math.max(top, Number(m[1]));
    }
    const held = new Map<string, string>();
    for (const t of Array.from(document.querySelectorAll("[data-ls*=\"Type:'GuiTree'\"]"))) {
      if ((t as HTMLElement).offsetWidth <= 0) continue;
      const ls = t.getAttribute("data-ls") ?? "";
      const sid = sidOf(ls);
      if (Number(/^wnd\[(\d+)\]/.exec(sid)?.[1] ?? -1) !== top) continue;
      const sel = /selectionState:\{([^}]*)\}/.exec(ls)?.[1] ?? "";
      const val = (k: string) => strip(new RegExp(`(?:^|,)${k}:'((?:[^'\\\\]|\\\\.)*)'`).exec(sel)?.[1] ?? "");
      // The node of the selected item (SPRO), or the one selected node (SAP Easy Access). Several selected nodes, or
      // an item on one node and another node selected, name none.
      const item = val("itemNodeKey");
      const one = /^\d+$/.test(val("nodesindexes")) ? val("nodes") : "";
      const node = item && one && item !== one ? "" : item || one;
      if (sid && node) held.set(sid, node);
    }
    const [only] = [...held];
    return held.size === 1 && only ? { sid: only[0], node: only[1], held: true } : undefined;
  }
  const ls = tree.getAttribute("data-ls") ?? "";
  const sid = sidOf(ls);
  const keys: string[] = [];
  const g = /\['((?:[^'\\]|\\.)*)',/g;
  const idx = /nodeindexes:\[(.*?)\]\]/.exec(ls)?.[1] ?? "";
  for (let m = g.exec(idx); m; m = g.exec(idx)) keys.push(strip(m[1] ?? ""));
  const at = Number(tr.getAttribute("iidx"));
  const node = strip((tr.getAttribute("dddata") ?? "").split("#")[0] ?? "") || (keys[at] ?? "");
  return sid && node ? { sid, node } : undefined;
}
