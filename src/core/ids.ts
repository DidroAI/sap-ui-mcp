/**
 * Short handles for SAP scripting ids, and which control a handle means.
 *
 * A scripting id is a path: `wnd[0]/usr/tabsTAB/tabpT\01/ssubBODY:PROG:4400/cntlTREE/shellcont/shell`.
 * The compact view shows a handle instead: the last segment when it is
 * unique on the screen, else the last segment with as few of the earlier
 * segments as make it unique (`cntlTREE/shell`, `shellcont[1]/shell`,
 * `wnd[1]/ctxtX`). A handle names an id when its last segment is the id's
 * last segment and its other segments appear in the id in that order.
 *
 * Every action resolves ids through `resolveId`: a handle that names several
 * controls is an error that lists them, never a guess.
 */

/**
 * Where segments of a scripting id meet: a "/" before a type prefix, which is
 * lower case (`wnd`, `usr`, `ctxt`, `tabp`, `shell`). A "/" before anything
 * else is part of a SAP name, which is upper case: the tab `tabpITEMS_G/L`, the
 * field `ctxt/SCMTMS/TOR_ID`, the subscreen `subA:/CCEE/SAPLYUFI_FOKI:0100`
 * are one segment each. After a control's `shell` every "/" separates: Web GUI writes a toolbar button of a
 * grid by its function code (`.../shell/&MB_FILTER`, `.../shell/ZPOST`).
 */
const SEPARATOR = /\/(?=[a-z])|(?<=(?:^|\/)shell)\//g;

/** Is the "/" at `at` a separator: before a type prefix, or after a control's `shell` (its toolbar's codes: `shell/&MB_FILTER`)? */
const separatorAt = (id: string, at: number): boolean => id[at] === "/" && (/^[a-z]$/.test(id[at + 1] ?? "") || /(?:^|\/)shell$/.test(id.slice(0, at)));

/** The segments of a scripting id or handle (`wnd[0]/usr/tabsX/tabpITEMS_G/L` -> wnd[0], usr, tabsX, tabpITEMS_G/L). */
export const idSegments = (id: string): string[] => id.split(SEPARATOR);

/** The index of the "/" before the last segment of an id, -1 for an id of one segment. */
export function lastSeparator(id: string): number {
  let at = -1;
  for (const m of id.matchAll(SEPARATOR)) at = m.index;
  return at;
}

/** The last segment of an id (`.../tabsX/tabpITEMS_G/L` -> tabpITEMS_G/L); the id itself when it has one segment. */
export const lastSegment = (id: string): string => id.slice(lastSeparator(id) + 1);

/** The id of the container of a control (`.../tabsX/tabpITEMS_G/L` -> .../tabsX); "" for an id of one segment. */
export const parentId = (id: string): string => id.slice(0, Math.max(lastSeparator(id), 0));

/** A segment that only holds others: a "/" after it separates even before an upper-case name. */
const CONTAINER = /^(?:usr|wnd\[\d+\]|tbar\[\d+\]|shellcont(?:\[\d+\])?|tbl[A-Z0-9_]+|s?sub[A-Z0-9_]+:[A-Z0-9_/]+:\d{4})$/i;

/**
 * The last segment of an id as written by an agent, which may leave out a field's type prefix
 * (`wnd[0]/usr/RF05L-BELNR`, `tblSAPMV13ATC/RV130-SELKZ[3,0]`): after a container segment (usr, wnd[n], a table,
 * a subscreen) a "/" separates even before a name. Else as lastSegment (`.../tabpITEMS_G/L` -> tabpITEMS_G/L).
 */
export function writtenLast(id: string): string {
  let last = lastSegment(id);
  for (let at = last.indexOf("/"); at > 0; at = last.indexOf("/", at + 1)) {
    if (!CONTAINER.test(last.slice(0, at))) continue;
    last = last.slice(at + 1);
    at = -1;
  }
  return last;
}

/** Are the last segments of `id` the segments of `tail` (`.../tabsX/tabpITEMS_G/L` ends with `tabpITEMS_G/L`, not with `L`)? */
export const endsWithId = (id: string, tail: string): boolean => id.endsWith(`/${tail}`) && separatorAt(id, id.length - tail.length - 1);

/** A cell of a table control: `.../tblSAPLSKBHTC_FIELD_LIST/txtGT_FIELD_LIST-SELTEXT[0,4]`. */
export const isTableCell = (id: string): boolean => /.\[\d+,\d+\]$/.test(lastSegment(id)) && /^tbl./.test(lastSegment(parentId(id)));

const split = idSegments;

/** Does `handle` name the control `full`? */
export function names(full: string, handle: string): boolean {
  if (full === handle) return true;
  const f = split(full);
  const h = split(handle);
  if (h.length > f.length || f[f.length - 1] !== h[h.length - 1]) return false;
  let i = f.length - 2;
  for (let j = h.length - 2; j >= 0; j--) {
    while (i >= 0 && f[i] !== h[j]) i--;
    if (i < 0) return false;
    i--;
  }
  return true;
}

const windowOf = (id: string): number => Number(/^wnd\[(\d+)\]/.exec(id)?.[1] ?? -1);

export type Resolved = { id: string } | { none: true } | { several: string[] };

/**
 * The one control of `ids` that `ident` means.
 * 1. the id itself;
 * 2. the controls the handle names; of several, those of the topmost window
 *    (a popup is in front of what it covers), then the one whose id ends
 *    with the handle;
 * 3. for a full id that is not on the screen: its last segment, by the same
 *    rule (models rebuild ids and get the path wrong), among the controls of
 *    the window the id names: `wnd[1]/tbar[0]/btn[12]` never means a button
 *    of the main window;
 * 4. a tab written as its strip and its tail (`stripTabs`), or a path through a container of the screen to one
 *    control in it (`inContainer`): the paths agents write for a launchpad's Web GUI and a grid's toolbar;
 * 5. an id written nearly right (`nearly`), when it then names one control.
 */
export function resolveId(ids: Iterable<string>, ident: string): Resolved {
  const all = [...new Set(ids)];
  const want = ident.trim();
  if (!want) return { none: true };
  if (all.includes(want)) return { id: want };
  const pick = (handle: string, among: string[] = all): Resolved => {
    let hits = among.filter((id) => names(id, handle));
    if (!hits.length) return { none: true };
    if (hits.length > 1) {
      const top = Math.max(...hits.map(windowOf));
      hits = hits.filter((id) => windowOf(id) === top);
    }
    if (hits.length > 1) {
      const tail = hits.filter((id) => endsWithId(id, handle));
      if (tail.length === 1) hits = tail;
    }
    return hits.length === 1 ? { id: hits[0] as string } : { several: hits };
  };
  const found = pick(want);
  if (!("none" in found)) return found;
  if (want.startsWith("wnd[")) {
    const wnd = windowOf(want);
    const inWindow = pick(
      writtenLast(want),
      all.filter((id) => windowOf(id) === wnd),
    );
    if (!("none" in inWindow)) return inWindow;
  }
  const tabs = stripTabs(all, want);
  const tab = tabs.filter((id) => tabTail(id, stripTail(want)?.tail ?? ""));
  if (tab.length === 1) return { id: tab[0] as string };
  const boxed = inContainer(all, want);
  if (boxed) return { id: boxed };
  return nearly(all, want);
}

/**
 * A tab written as its strip, a backslash and a tail: `tabsTAXI_TABSTRIP_OVERVIEW\02`, `tabsX\tabpT\07` (the strip, the
 * tail). Read at the first backslash, in one pass: no pattern that backtracks over the id.
 */
function stripTail(ident: string): { strip: string; tail: string } | undefined {
  const at = ident.indexOf("\\");
  if (at < 0) return undefined;
  const strip = ident.slice(0, at);
  const tail = ident.slice(at + 1);
  return tail && /^tabs[A-Z0-9_]+$/i.test(strip.slice(strip.lastIndexOf("/") + 1)) ? { strip, tail } : undefined;
}

/** Does tab `id` end with `tail` (`tabpT\02` ends with `02` and with `tabpT\02`)? */
const tabTail = (id: string, tail: string): boolean => !!tail && (lastSegment(id) === tail || lastSegment(id).endsWith(`\\${tail}`));

/**
 * The tabs of the strip that `ident` names as a strip with a tail (stripTail): a launchpad's Web GUI wrote its tabs so
 * (bench M5: `tabsTAXI_TABSTRIP_OVERVIEW\02`, whose tab is `.../tabsTAXI_TABSTRIP_OVERVIEW/tabpT\02`). resolveId takes
 * the one with that tail; an answer that finds none lists them. [] for any other id.
 */
export function stripTabs(ids: Iterable<string>, ident: string): string[] {
  const m = stripTail(ident.trim());
  if (!m) return [];
  const strip = m.strip.replace(/^wnd\[\d+\]\//, "");
  const wnd = ident.trim().startsWith("wnd[") ? windowOf(ident.trim()) : -1;
  return [...new Set(ids)].filter((id) => /^tabp/.test(lastSegment(id)) && names(parentId(id), strip) && (wnd < 0 || windowOf(id) === wnd));
}

/** Containers that hold too many controls to say which one is meant: the window, its areas and toolbars, a shell. */
const GENERIC_BOX = /^(?:wnd\[\d+\]|usr|mbar|titl|sbar|tbar(?:\[\d+\])?|shell(?:cont)?(?:\[\d+\])?)$/;

/**
 * A path the screen does not have whose first container is on the screen, and whose last segment names one control in
 * that container (bench M5: `cntlX/shell/toolbar/btn&DETAIL` for `.../cntlX/shell/tbar/btn&DETAIL`): that control. SAP
 * GUI's form of a toolbar button's code, `btn[SORT_DSC]`, is read as Web GUI's `btn&SORT_DSC`. Undefined otherwise.
 */
function inContainer(all: string[], want: string): string | undefined {
  const segs = split(want);
  const wnd = want.startsWith("wnd[") ? windowOf(want) : -1;
  const box = segs.slice(0, -1).find((x) => !GENERIC_BOX.test(x));
  const last = (segs[segs.length - 1] ?? "").replace(/^(d?btn)\[([A-Z_&%][^\]]*)\]$/, "$1&$2");
  if (!box || !last) return undefined;
  const hits = all.filter((id) => (wnd < 0 || windowOf(id) === wnd) && lastSegment(id) === last && split(id).slice(0, -1).includes(box));
  return hits.length === 1 ? hits[0] : undefined;
}

/** The last segment of an id without its type prefix (ctxtVBAK-VBELN -> VBAK-VBELN), in lower case. */
const bareName = (segment: string): string => segment.replace(/^[a-z]+/, "").toLowerCase();

/**
 * The SAP name a requested segment means, in lower case: without a field's
 * type prefix as scripting writes it (`ctxtRF05L-BELNR`, `txtX`, `chkX`,
 * `radX`, `cmbX`, `pwdX`, `lblX`). An all-lower-case request keeps its
 * letters (`likp-vbeln` is a name, not a prefix).
 */
const wantedName = (segment: string): string => segment.replace(/^(?:ctxt|txt|chk|rad|cmb|pwd|lbl)(?=[A-Z0-9_%/*])/, "").toLowerCase();

/** The last segment of an id. */
const lastOf = lastSegment;

/** A label or a button: a nearly written id never means one (a label is not what is meant, a button may write). */
const neverNear = (id: string): boolean => /^(lbl|btn)/.test(lastOf(id));

/**
 * 4. An id that names nothing as written, and one control only when read
 *    the way models miswrite ids (measured on agent runs):
 *    - in another case (`likp-vbeln` for `ctxtLIKP-VBELN`): SAP names are upper case;
 *    - with another type in front (`ctxtRF05L-BELNR` for `txtRF05L-BELNR`),
 *      or none (`RF05L-BELNR`, a cell `RV130-SELKZ[3,0]`): the field by its name;
 *    - a selection criterion by its name (`MS_MATNR`, `ctxtMS_MATNR`): its
 *      "from" field, `MS_MATNR-LOW`, never `-HIGH`;
 *    - a table cell with the column counted wrong (`ctxtRV45A-MABNR[3,0]`
 *      where the screen has `ctxtRV45A-MABNR[1,0]`): the field's name and
 *      the row say which cell it is, the column index only where it stands
 *      in this layout of the table;
 *    - a table's own id with a cell's place (`tblX[1,0]`): the cell of that
 *      table at that column and row.
 *    Never a label or a button: a button that fits makes the id name nothing
 *    (pressing a field is not pressing a button). Several candidates are
 *    never guessed among: they are returned, and the action is refused with them.
 */
function nearly(all: string[], want: string): Resolved {
  const wnd = want.startsWith("wnd[") ? windowOf(want) : -1;
  const pool = wnd < 0 ? all : all.filter((id) => windowOf(id) === wnd);
  const tail = writtenLast(want);
  /** One control: resolved; several: returned; none, or a button among them: undefined (the next rule). */
  const one = (hits: string[]): Resolved | undefined => {
    let h = [...new Set(hits)];
    if (!h.length) return undefined;
    if (h.length > 1) {
      const top = Math.max(...h.map(windowOf));
      h = h.filter((id) => windowOf(id) === top);
    }
    if (h.some(neverNear)) return undefined;
    return h.length === 1 ? { id: h[0] as string } : { several: h };
  };
  // Labels share their field's name (lblVBAK-VBELN): the field is meant. A button stays a candidate, so that it refuses.
  // A control whose last segment is the one written was the handle's to name (a path that did not fit names none of them).
  const fields = pool.filter((id) => !/^lbl/.test(lastOf(id)) && lastOf(id) !== tail);
  const low = tail.toLowerCase();
  const name = wantedName(tail);
  const plain = !tail.includes("[");
  // By name, a cell too: `RV130-SELKZ[3,0]` is the cell `radRV130-SELKZ[3,0]` (its column and row as written).
  const sameName = one(fields.filter((id) => lastOf(id).toLowerCase() === low || bareName(lastOf(id)) === name));
  if (sameName) return sameName;
  // A selection criterion by its name: its "from" field (-LOW). -HIGH is never chosen for it.
  if (plain && name && !/-(low|high)$/.test(name)) {
    const from = one(fields.filter((id) => bareName(lastOf(id)) === `${name}-low`));
    if (from) return from;
  }
  const cell = /^(.*)\[(\d+),(\d+)\]$/.exec(tail);
  if (cell) {
    const [, cellName = "", col = "", row = ""] = cell;
    if (/^tbl/.test(cellName)) {
      const inTable = one(fields.filter((id) => id.includes(`/${cellName}/`) && lastOf(id).endsWith(`[${col},${row}]`)));
      if (inTable) return inTable;
    }
    const n = cellName.toLowerCase();
    const sameRow = one(
      fields.filter((id) => {
        const m = /^(.*)\[\d+,(\d+)\]$/.exec(lastOf(id));
        return !!m && m[2] === row && ((m[1] ?? "").toLowerCase() === n || bareName(m[1] ?? "") === n || bareName(m[1] ?? "") === wantedName(cellName));
      }),
    );
    if (sameRow) return sameRow;
  }
  return { none: true };
}

/**
 * Did `wrote` name the control `full` only nearly (another type prefix, -LOW
 * added, another case, a cell's column), not by its id, a handle or its SAP
 * name? Then the guard judged `full`, the act is sent to `full`, and the
 * answer says what was read ("set txtRF05L-BELNR (you wrote ctxtRF05L-BELNR)").
 */
export function nearMiss(full: string, wrote: string): boolean {
  const w = lastOf(wrote.trim());
  const f = lastOf(full);
  return !!w && w !== f && w !== f.replace(/^[a-z]+/, "") && !names(full, wrote.trim());
}

/** Edits between two strings (Levenshtein), in any case. */
export function distance(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length] ?? 0;
}

/**
 * The `n` ids of `ids` closest to `want`, as the compact view names them: for the refusal of an id that names
 * nothing. Closest by the last segment without its type prefix (edits), and before that by the SAP name written
 * as a part of it (`KUNNR` for `ctxtDD_KUNNR-LOW`, `MARA-MATNR` for `ctxtRMMG1-MATNR`) or by the label the screen
 * shows (`labels`, id to label: "Customer" for the field labelled "Customer account"). With a label the id comes
 * with it: `ctxtDD_KUNNR-LOW (Customer account)`. Labels are left out (an action never means one). `within`: the
 * largest share of the name that may differ (0.5: half), so that an id of another screen gets no unrelated ones.
 */
export function closestIds(ids: Iterable<string>, want: string, n = 3, whole = false, labels?: ReadonlyMap<string, string>, within = 1): string[] {
  const all = [...new Set(ids)].filter((id) => !/^lbl/.test(lastOf(id)));
  // `whole`: the ids are already the view's handles (Web Dynpro's "popup1/btn[0]"), not SAP GUI paths to shorten.
  const shown = whole ? new Map<string, string>() : shortIds(all);
  const w = wantedName(lastOf(want.trim()));
  const field = w.includes("-") ? w.slice(w.lastIndexOf("-") + 1) : "";
  const text = want.trim().toLowerCase();
  return all
    .map((id) => {
      const b = bareName(lastOf(id));
      const edits = distance(b, w) / Math.max(b.length, w.length, 1);
      const parts = b.split(/[-_[\],%/]+/);
      const label = labels?.get(id)?.trim() ?? "";
      let d = edits;
      if (w.length >= 3 && parts.includes(w)) d = Math.min(d, 0.05);
      else if (w.length >= 3 && b.includes(w)) d = Math.min(d, 0.15);
      if (field.length >= 3 && parts.includes(field)) d = Math.min(d, 0.2);
      if (text.length >= 3 && label && label.toLowerCase().includes(text)) d = Math.min(d, 0.1);
      return { id: `${shown.get(id) ?? id}${label ? ` (${label})` : ""}`, d, edits };
    })
    .filter((x) => x.d <= within)
    .sort((a, b) => a.d - b.d || a.edits - b.edits)
    .slice(0, n)
    .map((x) => x.id);
}

/** " (closest: a, b, c)" for a refusal, "" when there is none. */
export const closestText = (close: string[]): string => (close.length ? ` (closest: ${close.join(", ")})` : "");

/** The text of the error for a handle that names several controls. */
export function severalText(ident: string, several: string[], shown: Map<string, string> = shortIds(several)): string {
  const list = several.slice(0, 8).map((id) => shown.get(id) ?? id);
  return `"${ident}" names ${several.length} controls on this screen: ${list.join(", ")}${several.length > 8 ? ", ..." : ""}. Use one of these ids.`;
}

/**
 * The handle the compact view shows for each id. Segments that only say
 * where a control sits (`usr`, a `shellcont` without a number) are never
 * added; a `shell` always keeps the container that names it (`cntlGRID/shell`),
 * because "shell" alone means another control on the next screen.
 */
export function shortIds(ids: Iterable<string>): Map<string, string> {
  const all = [...new Set(ids)];
  const lastCount = new Map<string, number>();
  for (const id of all) {
    const last = lastSegment(id);
    lastCount.set(last, (lastCount.get(last) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const id of all) {
    const segs = split(id);
    const n = segs.length;
    const last = segs[n - 1] ?? "";
    if (n < 2 || !last) {
      out.set(id, id);
      continue;
    }
    // A menu entry is named by its whole path below the menu bar (menu[3]/menu[5]): "menu[5]" alone reads as a top menu.
    const menu = id.indexOf("/mbar/menu[");
    if (menu >= 0) {
      out.set(id, id.slice(menu + 6));
      continue;
    }
    const isShell = last === "shell";
    if (!isShell && lastCount.get(last) === 1) {
      out.set(id, last);
      continue;
    }
    const chosen = new Set<number>([n - 1]);
    if (isShell) {
      for (let j = n - 2; j >= 0; j--)
        if (/^cntl/.test(segs[j] ?? "")) {
          chosen.add(j);
          break;
        }
    }
    const handle = () => [...chosen].sort((a, b) => a - b).map((j) => segs[j]).join("/");
    const count = (h: string) => all.reduce((c, other) => c + (names(other, h) ? 1 : 0), 0);
    let c = count(handle());
    for (let j = n - 2; j >= 0 && c > 1; j--) {
      const seg = segs[j] ?? "";
      if (chosen.has(j) || seg === "usr" || seg === "shellcont" || seg === "shell") continue;
      chosen.add(j);
      const c2 = count(handle());
      if (c2 < c) c = c2;
      else chosen.delete(j);
    }
    // Still not unique (two controls with one id): the path below the user area, as before.
    out.set(id, c === 1 ? handle() : id.includes("/usr/") ? id.slice(id.indexOf("/usr/") + 5) : id);
  }
  return out;
}

/**
 * The scripting id of a menu bar entry named the way an agent writes it:
 * "menu[2]/menu[1]" (the view's handle), "mbar/menu[2]/menu[1]" or the whole
 * "wnd[0]/mbar/menu[2]/menu[1]". undefined when the id names no menu entry.
 */
export function menuSid(id: string): string | undefined {
  const m = /^(?:(wnd\[\d+\])\/)?(?:mbar\/)?(menu\[\d+\](?:\/menu\[\d+\])*)$/.exec(id.trim());
  if (!m || (m[1] && !id.includes("/mbar/"))) return undefined;
  return `${m[1] ?? "wnd[0]"}/mbar/${m[2]}`;
}

/** A segment that is only a number in its container (btn[0], tbar[1], menu[3], lbl[1,13]): it names no field. */
export const numberedSegment = (segment: string): boolean => /^[a-z]*\[[\d,]+\]$/.test(segment);

/**
 * The handle code may name `full` by, among the controls `ids` of one
 * screen: its `shortIds` handle, when that is a tail of the id (so every
 * lookup, the replay's `locate` too, finds it the same way). Undefined for a
 * numbered control: `btn[0]` alone also names a popup's Continue, and the
 * next screen's toolbar numbers its buttons anew. Such controls are pressed
 * by their label in code instead.
 */
export function tailHandle(ids: Iterable<string>, full: string): string | undefined {
  const last = lastSegment(full);
  if (lastSeparator(full) < 0 || numberedSegment(last) || last === "shell") return undefined;
  const h = shortIds(ids).get(full);
  if (!h || h === full || !endsWithId(full, h)) return undefined;
  if (split(h).some(numberedSegment)) return undefined;
  return h;
}
