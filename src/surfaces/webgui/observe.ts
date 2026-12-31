/**
 * What a person does in Web GUI, read from what the page sends SAP.
 *
 * Web GUI sends each round trip as one small JSON list to `.../batch/json`,
 * with SAP GUI's control ids (session.ts `carriesStep` reads the same list):
 *
 *   [{"content":"/nVA03","post":"okcode/ses[0]"},{"post":"vkey/0/ses[0]"},{"get":"state/ur"}]
 *   [{"content":"1","post":"value/wnd[0]/usr/ctxtVBAK-VBELN"},{"post":"vkey/0/ses[0]"},{"get":"state/ur"}]
 *
 * `parseBatch` turns one list into the actions `sap_act` takes. A
 * `PersonWatch` reads the screen before and after each round trip and hands
 * each action on as an observed step (record/recorder.ts `observe`). Nothing
 * is added to the page: the server only reads requests it already sees.
 *
 * The codes, as measured on ECC and S/4HANA Web GUI (2026-12-06):
 *   okcode/ses[0] + content      the command field; its vkey/0 is part of it
 *   vkey/N/wnd[n]                a function key; vkey/4 after a focus is F4 on that field
 *   value/<id> + content         a typed value; a dropdown (cmb...) sends its key
 *   action/3/<id>                a button; <grid>/tbar/btn<code>: the grid's toolbar
 *   action/4/<id>                a tab, or a radio button (sent ahead, marked "ignore")
 *   action/7/<id>                a checkbox ticked or cleared (the new state is not sent)
 *   action/41/<tree> node_key=K  a tree node selected
 *   action/2/<tree> type=OnNodeDoubleClick&node_key=K   a tree node double-clicked
 *   action/8/<tree>, action/9/<tree>   a tree folder opened, closed (its expander; S/4HANA, 2026-12-22). The node is
 *                                the node_key sent with it, else the one node whose [+] or [-] turned between the
 *                                screens before and after; none: a step done by hand
 *   action/2/<grid> row_index=R&column_index=C   a grid cell double-clicked (R and C from 1, C in the
 *                                columns' order on the screen; 0 is the row selector)
 *   action/53/<grid> row_index=R&column_index=C  the grid's cursor; with action/12/<grid> after it, a right-click
 *                                there: the grid's context menu (its entry is action/4/<grid>/mnu/<entry>)
 *   action/11/wnd[n]/shell       Escape in a value help popup: Cancel (key 12)
 *   action/47/<table> rows=...   a table control's row selected (not yet seen live)
 * Dropped: entries marked "ignore" (focus, cursor, typeahead), "get" entries,
 * the grid's cursor and cell selection (action/53, action/48 or 50), its scrolling
 * (action/61, action/710: a replay scrolls to the row it acts on). Anything else
 * becomes an unmapped step: a replay stops there and says so.
 */
import type { Action, Assessment, ObservedStep } from "../../core/types.js";
import { endsWithId, lastSegment } from "../../core/ids.js";

/** One entry of a Web GUI request. */
export interface Post {
  post?: string;
  content?: string;
  logic?: string;
  get?: string;
}

/** What one request (or the entries carried over from requests before it) comes to. */
export interface Observed {
  /**
   * The actions in order; an entry that maps to none is `{ unmapped }`. `toggle`: a tree folder opened or closed
   * without its node key, which the screens before and after it may name (PersonWatch `round`).
   */
  actions: ({ action: Action; password?: boolean } | { unmapped: string; toggle?: { id: string; how: "expand" | "collapse" } })[];
  /** The fields whose value was sent (by full id): a value SAP prefilled is one that was not. */
  posted: string[];
  /** The request held an okcode: the next screen is a transaction's first. */
  okcode: boolean;
}

/** The entries of a request body; undefined when it is not a Web GUI list. */
export function postsOf(body: string | null | undefined): Post[] | undefined {
  if (!body) return undefined;
  try {
    const v = JSON.parse(body) as unknown;
    return Array.isArray(v) && v.every((p) => p !== null && typeof p === "object") ? (v as Post[]) : undefined;
  } catch {
    return undefined;
  }
}

/** A post whose content was kept back: the extension sends a post that carries a password with no body. */
export const WITHHELD = "withheld/";
const WITHHELD_TEXT = "a step whose content was kept back (it may hold a password)";

const segmentOf = lastSegment;
/** "type=node&node_key=0000000005" -> { type: "node", node_key: "0000000005" } */
const params = (content: string | undefined): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const part of (content ?? "").split("&")) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      try {
        out[decodeURIComponent(part.slice(0, eq))] = decodeURIComponent(part.slice(eq + 1));
      } catch {
        out[part.slice(0, eq)] = part.slice(eq + 1);
      }
    }
  }
  return out;
};

/**
 * A grid's column ids in the order the screen `view` shows them (`columns: VBELN=Order | ...`); undefined when the
 * view lists no such grid.
 */
export function gridColumns(view: string, id: string): string[] | undefined {
  const line = view.split("\n").find((l) => l.startsWith(`${id}  grid  `));
  if (!line) return undefined;
  const rest = line.slice(id.length + "  grid  ".length);
  const k = rest.startsWith("columns: ") ? -2 : rest.lastIndexOf("; columns: ");
  if (k === -1) return undefined;
  const names = rest
    .slice(k + "; columns: ".length)
    .split(" | ")
    .map((c) => {
      const eq = c.indexOf("=");
      return (eq > 0 ? c.slice(0, eq) : c).trim();
    });
  // Not the first columns (scrolled sideways, fixed key columns): `columns on screen: 0-1,7-9` gives their places.
  const ranges = /; columns on screen: ([\d,-]+)/.exec(rest.slice(0, Math.max(k, 0)))?.[1];
  if (!ranges) return names;
  const places = ranges.split(",").flatMap((r) => {
    const [a, b] = r.split("-").map(Number);
    return a === undefined || Number.isNaN(a) ? [NaN] : Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i);
  });
  // Places and names that do not pair up are not guessed: the step is one done by hand.
  if (places.length !== names.length || places.some((p) => !Number.isInteger(p) || p < 0)) return undefined;
  const out: string[] = [];
  places.forEach((p, i) => (out[p] = names[i] ?? ""));
  return Array.from(out, (n) => n ?? "");
}

/**
 * One request's entries as actions. `checked` tells a checkbox's state on the
 * screen before (Web GUI sends only that it was clicked), `columns` a grid's
 * column ids there (Web GUI sends a cell's column by its place), `tree` whether
 * a control is a tree there (only a tree's expander is a tree step). Pure.
 */
export function parseBatch(
  posts: Post[],
  checked: (id: string) => boolean | undefined = () => undefined,
  columns: (id: string) => string[] | undefined = () => undefined,
  tree: (id: string) => boolean = () => true,
): Observed {
  const out: Observed = { actions: [], posted: [], okcode: false };
  let focus = "";
  let enterTaken = false;
  // The grid cell the cursor was put on last (action/53): where a right-click opened the context menu.
  let cursor: { id: string; row: number; col: number } | undefined;
  /** A grid cell as an action's row and column: undefined when the column's place is not on the screen before. */
  const cellOf = (id: string, row: number, col: number): { row: number; col?: string } | undefined => {
    if (!Number.isInteger(row) || row < 1 || !Number.isInteger(col) || col < 0) return undefined;
    if (col === 0) return { row: row - 1 };
    const name = columns(id)?.[col - 1];
    return name ? { row: row - 1, col: name } : undefined;
  };
  const state = new Map<string, boolean>();
  const push = (action: Action, password = false) => {
    // A value sent twice (on leaving the field, then with the step) is one step, the last value.
    if ((action.do === "set" || action.do === "combo") && action.id) {
      const i = out.actions.findIndex((x) => "action" in x && x.action.do === action.do && x.action.id === action.id);
      if (i >= 0) out.actions.splice(i, 1);
    }
    // A tree node selected twice (a slow double click) is one selection.
    const prev = out.actions.at(-1);
    if (prev && "action" in prev && JSON.stringify(prev.action) === JSON.stringify(action) && action.do === "tree") return;
    out.actions.push(password ? { action, password } : { action });
  };
  for (const p of posts) {
    const post = typeof p.post === "string" ? p.post : "";
    if (!post) continue;
    const ignore = p.logic === "ignore";
    const m = /^([a-z]+)\/(?:(\d+)\/)?(.*)$/.exec(post);
    if (!m) {
      out.actions.push({ unmapped: post });
      continue;
    }
    const [, kind, num, id = ""] = m;
    if (post === WITHHELD) {
      out.actions.push({ unmapped: WITHHELD_TEXT });
      continue;
    }
    if (kind === "focus") {
      focus = id;
      continue;
    }
    if (kind === "typeahead") continue;
    if (kind === "okcode") {
      push({ do: "okcode", value: p.content ?? "" });
      out.okcode = true;
      enterTaken = false;
      continue;
    }
    if (kind === "vkey") {
      const key = Number(num);
      // The okcode's own Enter.
      if (key === 0 && out.okcode && !enterTaken) {
        enterTaken = true;
        continue;
      }
      if (key === 4 && focus && /^wnd\[\d+\]\/usr\//.test(focus)) push({ do: "f4", id: focus });
      else push({ do: "key", key });
      continue;
    }
    if (kind === "value") {
      const seg = segmentOf(id);
      out.posted.push(id);
      if (/^cmb/.test(seg)) push({ do: "combo", id, key: p.content ?? "" });
      else if (/^pwd/i.test(seg)) push({ do: "set", id, value: p.content ?? "" }, true);
      else push({ do: "set", id, value: p.content ?? "" });
      continue;
    }
    if (kind === "action") {
      const code = Number(num);
      // Radio buttons are sent ahead, marked "ignore"; other actions marked so are the cursor and the like.
      if (code === 4) {
        push({ do: "select", id });
        continue;
      }
      // The grid's cursor: no step, but where a right-click after it opened the context menu (S/4HANA marks it "ignore").
      if (code === 53) {
        const c = params(p.content);
        if (c.row_index !== undefined) cursor = { id, row: Number(c.row_index), col: Number(c.column_index ?? 0) };
        continue;
      }
      if (ignore) continue;
      if (code === 3) {
        const tb = /^(.*\/shell)\/tbar\/btn(.+)$/.exec(id);
        push(tb ? { do: "toolbar", id: tb[1] ?? id, button: tb[2] ?? "" } : { do: "press", id });
        continue;
      }
      if (code === 7) {
        const was = state.get(id) ?? checked(id);
        const now = was === undefined ? true : !was;
        state.set(id, now);
        push({ do: "check", id, value: now });
        continue;
      }
      const q = params(p.content);
      if (code === 41 && q.node_key !== undefined) {
        push({ do: "tree", id, node: q.node_key, how: "select" });
        continue;
      }
      if (code === 2 && q.node_key !== undefined && /doubleclick/i.test(q.type ?? "")) {
        push({ do: "tree", id, node: q.node_key, how: "double" });
        continue;
      }
      // A folder's expander: open (8) or close (9) it, a read. Without its node key, the screens around it tell the node.
      if ((code === 8 || code === 9) && tree(id)) {
        const how = code === 8 ? "expand" : "collapse";
        if (q.node_key !== undefined) push({ do: "tree", id, node: q.node_key, how });
        else out.actions.push({ unmapped: `action/${code}/${id}`, toggle: { id, how } });
        continue;
      }
      // A grid cell double-clicked; a right-click on the cell the cursor is on opens the grid's context menu.
      const at = code === 2 && q.row_index !== undefined ? cellOf(id, Number(q.row_index), Number(q.column_index ?? 0)) : code === 12 && cursor?.id === id ? cellOf(id, cursor.row, cursor.col) : undefined;
      if (at) {
        push({ do: "grid", id, ...at, how: code === 2 ? "double" : "context" });
        continue;
      }
      if (code === 47) {
        const row = /(\d+)/.exec(q.rows ?? "")?.[1];
        if (row !== undefined) {
          push({ do: "select", id, row: Number(row) });
          continue;
        }
      }
      // Escape in a value help popup (a list in a shell): its Cancel.
      if (code === 11 && /^wnd\[[1-9]\d*\]\/shell$/.test(id)) {
        push({ do: "key", key: 12 });
        continue;
      }
      // The grid's selected cells (48; 50 on S/4HANA), its scrolling: sent with the step that follows, nothing of their own.
      if (code === 48 || code === 50 || code === 304 || code === 61 || code === 710) continue;
      out.actions.push({ unmapped: `action/${code}/${id}` });
      continue;
    }
    if (ignore) continue;
    out.actions.push({ unmapped: post });
  }
  return out;
}

/** What a watch needs of a Web GUI session. */
export interface WatchSource {
  /** The full view, as `sap_look` reads it whole. */
  look(): Promise<string>;
  /** Resolves once the round trip under way (and any that follows it) is over. */
  settle(): Promise<void>;
  /** Calls `on` with the body of each Web GUI request the page sends; returns the function that stops it. */
  requests(on: (body: string) => void): () => void;
  /** The guard's rating of an action on a view (advice only here). */
  rate(action: Action, view: string): Assessment;
  now?: () => Date;
}

const STILL = /^NOTE SAP is still working on a step/m;

/** The editable fields of the top window with a value, by id: what SAP may have filled in. */
export function filledFields(view: string): { id: string; value: string }[] {
  const lines = view.split("\n");
  const top = lines.filter((l) => /^WINDOW wnd\[\d+\]/.test(l)).at(-1)?.split(/\s+/)[1] ?? "wnd[0]";
  const out: { id: string; value: string }[] = [];
  for (const l of lines) {
    if (!l.startsWith(`${top}/`)) continue;
    const m = /^(\S+)  field  .*? = "((?:[^"\\]|\\.)*)"  \(edit\)/.exec(l);
    if (!m) continue;
    const value = (m[2] ?? "").replace(/\\(.)/g, "$1");
    // A password field shows "***": never a value to record.
    if (value && value !== "***" && !/^pwd/i.test(segmentOf(m[1] ?? ""))) out.push({ id: m[1] ?? "", value });
  }
  return out;
}

/** Is `id` a tree in the full view? */
const treeIn = (view: string, id: string): boolean => view.split("\n").some((l) => l.startsWith(`${id}  tree  `));

/** The nodes of tree `id` in a full view whose state is shown: key -> "+" (closed) or "-" (open). */
function nodeStates(view: string, id: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = view.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${id}  tree  `));
  if (at < 0) return out;
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith("  ")) break;
    const m = /^ +\[([+-])\] .*\{node ([^}]*)\}$/.exec(l);
    if (m) out.set(m[2] ?? "", m[1] ?? "");
  }
  return out;
}

/** The one node of tree `id` that an expand (closed, then open) or a collapse turned between two views; undefined when not one. */
export function turnedNode(before: string, after: string, id: string, how: "expand" | "collapse"): string | undefined {
  const was = nodeStates(before, id);
  const now = nodeStates(after, id);
  const [from, to] = how === "expand" ? ["+", "-"] : ["-", "+"];
  const turned = [...now].filter(([k, st]) => st === to && was.get(k) === from).map(([k]) => k);
  return turned.length === 1 ? turned[0] : undefined;
}

/** A checkbox's state in a view: "[x]" ticked. */
function checkedIn(view: string, id: string): boolean | undefined {
  const l = view.split("\n").find((x) => x.startsWith(`${id}  checkbox  `));
  return l ? /  checkbox  \[x\]/.test(l) : undefined;
}

/**
 * Watches one Web GUI page for what a person does. Each request that carries
 * a step becomes steps: the values sent before it, then what triggered it.
 * Requests sent while the server acts on the session (`busy`) are the
 * server's own: not recorded here, and the screen is read again after them.
 * A read (a look) sends nothing: `busy` is false then. A value the server
 * typed (`typed`) goes out later, with the next round trip: it is dropped
 * there, not recorded as the person's.
 */
export class PersonWatch {
  private last = "";
  private chain: Promise<void> = Promise.resolve();
  /**
   * A read of the screen after the server's step is the last thing waiting in `chain`: the server's next requests
   * need no read of their own (a look that pages a grid sends one per page, up to 60: 0.9.0 hunt, 60 reads in a row).
   */
  private refreshWaits = false;
  /** Entries sent ahead of a step (a radio button, a value on leaving a field): they go with the next step. */
  private pending: Post[] = [];
  /** The screen in `last` is a transaction's first, right after an okcode. */
  private first = false;
  private off: (() => void) | undefined;
  /** Values the server typed that Web GUI has not sent yet, by field id. */
  private serverValues = new Map<string, string>();

  constructor(
    private readonly source: WatchSource,
    private readonly busy: () => boolean,
    private readonly emit: (s: ObservedStep) => void | Promise<void>,
  ) {}

  private async read(): Promise<string> {
    let v = await this.source.look();
    for (let i = 0; i < 60 && STILL.test(v); i++) {
      await new Promise((r) => setTimeout(r, 250));
      v = await this.source.look();
    }
    return v;
  }

  async start(): Promise<void> {
    this.last = await this.read();
    this.off = this.source.requests((body) => this.seen(body));
  }

  /**
   * The server typed into a field (sap_act set or combo). Web GUI sends the value when the focus leaves the
   * field or with the next round trip, often after the server's turn: then it is not the person's.
   */
  typed(action: Action): void {
    const id = typeof action.id === "string" ? action.id : "";
    const value = action.do === "set" ? action.value : action.do === "combo" ? action.key : undefined;
    if (id && typeof value === "string") this.serverValues.set(id, value);
  }

  /** The server's key for a field id: its id may be short (ctxtVBAK-BSTKD) or full (wnd[0]/usr/ctxtVBAK-BSTKD). */
  private serverKey(id: string): string | undefined {
    return [...this.serverValues.keys()].find((k) => k === id || endsWithId(id, k));
  }

  /** Is this entry the value the server typed, not yet sent? A field the person changed since is theirs. */
  private fromServer(p: Post): boolean {
    const m = /^value\/(.*)$/.exec(typeof p.post === "string" ? p.post : "");
    if (!m) return false;
    const key = this.serverKey(m[1] ?? "");
    if (key === undefined) return false;
    const same = (this.serverValues.get(key) ?? "").trim().toUpperCase() === (p.content ?? "").trim().toUpperCase();
    if (!same) this.serverValues.delete(key);
    return same;
  }

  /** One request the page sent. */
  seen(body: string): void {
    // A post sent with no body: its content was kept back (the extension does that for a password). It is a step all
    // the same, and may have been the round trip itself (a password and Enter go in one post).
    const sent = body ? postsOf(body) : [{ post: WITHHELD, get: "state/ur" }];
    if (!sent) return;
    const at = this.source.now?.() ?? new Date();
    if (this.busy()) {
      // The server's own step: the screen it leads to is the next "before". The values it typed went with it.
      this.pending = [];
      this.first = false;
      this.serverValues.clear();
      if (!this.refreshWaits) {
        this.refreshWaits = true;
        this.chain = this.chain.then(() => this.refresh()).catch(() => {});
      }
      return;
    }
    const posts = sent.filter((p) => !this.fromServer(p));
    // A right-click on a grid (action/12) asks only for the context menu: a step of its own all the same.
    const asksScreen = posts.some((p) => p.get === "state/ur" || (typeof p.post === "string" && p.post.startsWith("action/12/")));
    if (!asksScreen) {
      // Sent ahead: kept for the step it belongs to.
      this.pending.push(...posts.filter((p) => typeof p.post === "string" && (/^value\//.test(p.post) || /^action\/4\//.test(p.post) || p.logic !== "ignore")));
      return;
    }
    // A round trip: every value typed before it went with it.
    const typedIds = new Set(this.serverValues.keys());
    this.serverValues.clear();
    const all = [...this.pending, ...posts];
    this.pending = [];
    // A step of the server after this one is read after it, in order.
    this.refreshWaits = false;
    this.chain = this.chain.then(() => this.round(all, at, typedIds)).catch(() => {});
  }

  private async refresh(): Promise<void> {
    // The server's turn ends before its screen is read: what is read then is where it left the session.
    for (let i = 0; i < 12_000 && this.busy(); i++) await new Promise((r) => setTimeout(r, 50));
    // From here a request of the server is a new step of it, after this read.
    this.refreshWaits = false;
    await this.source.settle();
    this.last = await this.read().catch(() => this.last);
  }

  /** `typedIds`: fields the server typed into, whose value is its step, not one SAP filled in. */
  private async round(posts: Post[], at: Date, typedIds: Set<string> = new Set()): Promise<void> {
    const t0 = Date.now();
    const before = this.last;
    const seen = parseBatch(
      posts,
      (id) => checkedIn(before, id),
      (id) => gridColumns(before, id),
      (id) => treeIn(before, id),
    );
    await this.source.settle();
    const after = await this.read().catch(() => "");
    const ms = Date.now() - t0;
    if (after) this.last = after;
    const steps: ObservedStep[] = [];
    // A transaction's first screen: the values SAP filled in that the person left as they were.
    if (this.first) {
      const posted = new Set(seen.posted);
      const typed = (id: string) => [...typedIds].some((k) => k === id || endsWithId(id, k));
      for (const f of filledFields(before)) if (!posted.has(f.id) && !typed(f.id)) steps.push({ action: { do: "set", id: f.id, value: f.value }, before, after: before, risk: this.rate({ do: "set", id: f.id, value: f.value }, before), at, prefilled: true });
    }
    this.first = seen.okcode;
    seen.actions.forEach((y, n) => {
      const last = n === seen.actions.length - 1;
      const done = last ? after || undefined : before;
      const took = last ? { ms } : {};
      // A folder opened or closed without its node key: the node the screens show turned, if one did.
      const node = "toggle" in y && y.toggle && after ? turnedNode(before, after, y.toggle.id, y.toggle.how) : undefined;
      const x = "toggle" in y && y.toggle && node !== undefined ? { action: { do: "tree", id: y.toggle.id, node, how: y.toggle.how } as Action } : y;
      if ("unmapped" in x) steps.push({ unmapped: x.unmapped, before, ...(done ? { after: done } : {}), risk: "commit", at, ...took });
      else steps.push({ action: x.action, before, ...(done ? { after: done } : {}), risk: this.rate(x.action, before), at, ...took, ...(x.password ? { password: true } : {}) });
    });
    for (const s of steps) await this.emit(s);
  }

  private rate(action: Action, view: string) {
    try {
      return this.source.rate(action, view).risk;
    } catch {
      return "commit" as const;
    }
  }

  /** Ends the watch once what was seen has been handed on. Entries sent ahead of a step that never came are recorded too. */
  async stop(): Promise<void> {
    this.off?.();
    this.off = undefined;
    await this.chain;
    if (this.pending.length) {
      const posts = this.pending;
      this.pending = [];
      const seen = parseBatch(
        posts,
        (id) => checkedIn(this.last, id),
        (id) => gridColumns(this.last, id),
        (id) => treeIn(this.last, id),
      );
      for (const x of seen.actions) {
        const at = this.source.now?.() ?? new Date();
        if ("action" in x) await this.emit({ action: x.action, before: this.last, after: this.last, risk: this.rate(x.action, this.last), at, ...(x.password ? { password: true } : {}) });
      }
    }
  }
}
