/**
 * In-page functions the Fiori driver uses to wait less (SAP-178): each runs in a frame of the tab (Playwright's
 * evaluate), so each is self-contained.
 *
 * - `pageWatch`: a token that changes with anything on the page a read could see. A look whose token is the same
 *   as at the last read, with nothing pending, gives that read again instead of waiting and reading the page anew.
 * - `ui5Settle`: waits while an animation still moves the page (a dialog opening, a page sliding in), instead of a
 *   fixed 300 ms after every wait.
 *
 * Both answer "" (pageWatch) or -1 (ui5Settle) when the page cannot tell: the driver then reads and waits as before.
 */

// biome-ignore lint/suspicious/noExplicitAny: page objects
type C = any;

export interface WatchOptions {
  /** "start": put the watch in (once per document) and give the token; "check": the token, or "" when there is none. */
  op: "start" | "check";
  /** An attribute the driver sets itself (the target mark): its changes are not the page's. */
  ignore: string;
}

/**
 * The page's change token: this document, how many changes it saw (DOM mutations, also in open shadow roots; input,
 * keys, clicks, focus, scrolling, resizing, address changes; loads of the page, its stylesheets, images, frames and fonts; requests sent), the values of its fields (a value
 * set by script fires no event and changes no attribute), its address and size. "" when nothing watches this
 * document (a new one, or no MutationObserver); "busy" when a request is still open or an animation still runs: the
 * page is about to change.
 */
export function pageWatch(o: WatchOptions): string {
  const w = window as C;
  try {
    let t: C = w.__sapMcpWatch;
    if (!t) {
      if (o.op !== "start" || typeof MutationObserver !== "function" || !document?.documentElement) return "";
      t = { id: Math.random().toString(36).slice(2, 10), n: 0, open: 0, xhrs: new Set<C>(), roots: [] as Node[], seen: new WeakSet<Node>() };
      const bump = () => {
        t.n++;
      };
      t.mo = new MutationObserver((recs: MutationRecord[]) => {
        if (recs.some((r) => !(r.type === "attributes" && r.attributeName === o.ignore))) bump();
      });
      for (const e of ["input", "change", "keydown", "keyup", "mousedown", "mouseup", "click", "focusin", "focusout", "scroll", "resize", "hashchange", "popstate", "load", "error", "transitionrun", "animationstart", "toggle"])
        w.addEventListener(e, bump, { capture: true, passive: true });
      // The load or error of an element (a stylesheet, an image, a frame) never reaches the window, not even in
      // capture (the DOM's event path stops at the document for "load"); a stylesheet that comes after a read can
      // hide or move controls with no DOM change. A web font that comes changes sizes the same way.
      for (const e of ["load", "error"]) document.addEventListener(e, bump, { capture: true, passive: true });
      try {
        (document as C).fonts?.addEventListener?.("loadingdone", bump);
      } catch {
        /* no font events */
      }
      const X = w.XMLHttpRequest;
      if (typeof X?.prototype?.send === "function") {
        const send = X.prototype.send;
        X.prototype.send = function (this: C, ...args: unknown[]) {
          bump();
          for (const x of Array.from(t.xhrs) as C[]) if (x.readyState === 4 || x.readyState === 0) t.xhrs.delete(x);
          t.xhrs.add(this);
          return send.apply(this, args);
        };
      }
      if (typeof w.fetch === "function") {
        const f = w.fetch;
        w.fetch = function (this: C, ...args: unknown[]) {
          bump();
          t.open++;
          const p = f.apply(this ?? w, args);
          const done = () => {
            t.open--;
            bump();
          };
          Promise.resolve(p).then(done, done);
          return p;
        };
      }
      w.__sapMcpWatch = t;
    }
    // Open shadow roots not watched yet: watched from now on. One attached to an element already there (a web
    // component that upgrades, as the shell bar) changes no DOM the observer sees: found here, it is a change.
    let fresh = false;
    const observe = (root: Node) => {
      if (t.seen.has(root)) return;
      t.seen.add(root);
      if (root !== document) {
        t.roots.push(root);
        fresh = true;
      }
      t.mo.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    };
    const walk = (root: Document | ShadowRoot) => {
      observe(root);
      for (const el of Array.from(root.querySelectorAll("*"))) if ((el as C).shadowRoot) walk((el as C).shadowRoot);
    };
    walk(document);
    if (fresh) t.n++;
    if (t.mo.takeRecords().some((r: MutationRecord) => !(r.type === "attributes" && r.attributeName === o.ignore))) t.n++;
    for (const x of Array.from(t.xhrs) as C[]) if (x.readyState === 4 || x.readyState === 0) t.xhrs.delete(x);
    if (t.xhrs.size || t.open > 0) return "busy";
    const moving = (document as C).getAnimations?.().some((a: C) => {
      if (a.playState !== "running" && a.pending !== true) return false;
      const end = a.effect?.getComputedTiming?.().endTime;
      return typeof end === "number" && Number.isFinite(end);
    });
    if (moving) return "busy";
    // The fields' values, as a short hash.
    let h = 0;
    const add = (s: string) => {
      for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
    };
    for (const root of [document, ...t.roots] as (Document | ShadowRoot)[]) {
      if (!root.isConnected && root !== document) continue;
      for (const el of Array.from(root.querySelectorAll("input, textarea, select")) as C[]) add(`${el.value}\u0001${el.checked ? 1 : 0}\u0001${el.selectedIndex ?? ""}\u0002`);
    }
    return `${t.id}:${t.n}:${h}:${innerWidth}x${innerHeight}:${location.href}`;
  } catch {
    return "";
  }
}

export interface SettleOptions {
  /** The longest wait, in ms. */
  maxMs: number;
  /** How long nothing must move before the page counts as settled, in ms. */
  quietMs: number;
}

/**
 * Waits while something still moves the page: a CSS animation or transition that ends (one that runs forever, a busy
 * indicator's dots, is no wait), a jQuery animation, a popup opening or closing, a NavContainer page sliding in.
 * Until nothing has moved for `quietMs`, at most `maxMs`. The ms it waited; -1 when it cannot tell (no UI5), or when
 * the tab is not shown: Chrome then runs a page's timers once a second, and draws no animation to its end.
 */
export async function ui5Settle(o: SettleOptions): Promise<number> {
  const w = window as C;
  const sap = w.sap;
  if (!sap?.ui?.getCore) return -1;
  if (document.visibilityState !== undefined && document.visibilityState !== "visible") return -1;
  const t0 = Date.now();
  // Not a timer the UI5 autowaiter counts (its own word for that): this wait is not the app's work.
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms, "TIMEOUT_WAITER_IGNORE"));
  const moving = (): boolean => {
    try {
      const css = (document as C).getAnimations?.().some((a: C) => {
        if (a.playState !== "running" && a.pending !== true) return false;
        const end = a.effect?.getComputedTiming?.().endTime;
        return typeof end === "number" && Number.isFinite(end);
      });
      if (css) return true;
    } catch {
      /* next */
    }
    try {
      const jq = w.jQuery ?? sap.ui.require?.("sap/ui/thirdparty/jquery");
      if (Array.isArray(jq?.timers) && jq.timers.length > 0) return true;
    } catch {
      /* next */
    }
    try {
      const El = sap.ui.require?.("sap/ui/core/Element") ?? sap.ui.core?.Element;
      const reg = El?.registry ?? sap.ui.getCore().mElements;
      const all: C[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
      for (const x of all) {
        const p = x?.oPopup ?? x?._oPopup;
        const s = typeof p?.getOpenState === "function" ? String(p.getOpenState()) : "";
        if (s === "OPENING" || s === "CLOSING") return true;
        if (x?._bNavigating === true && typeof x.isA === "function" && x.isA("sap.m.NavContainer")) return true;
      }
    } catch {
      /* nothing more to ask */
    }
    return false;
  };
  let quietSince = moving() ? 0 : Date.now();
  for (;;) {
    if (quietSince && Date.now() - quietSince >= o.quietMs) return Date.now() - t0;
    if (Date.now() - t0 >= o.maxMs) return Date.now() - t0;
    await sleep(16);
    if (moving()) quietSince = 0;
    else if (!quietSince) quietSince = Date.now();
  }
}
