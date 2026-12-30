/** Is UI5 done, and have its tables loaded? Runs in the page. */
import type { C } from "./types.js";

export interface IdleOptions {
  timeoutMs: number;
  /** Use sap/ui/test/RecordReplay.waitForUI5 (loads the module into the page once). */
  recordReplay: boolean;
  /**
   * One look and no wait: "idle" when nothing is pending or busy (the busy state, the requests, and the autowaiter if
   * it is in the page already and `recordReplay`), else "busy". Loads nothing into the page.
   */
  quick?: boolean;
  /**
   * When the autowaiter is still waiting after half a second: what on (SAP_TIMINGS), the timers too with their delay
   * and where they were set (read from the autowaiter's own debug log). Added to the note as " [waited on ...]".
   */
  diagnose?: boolean;
  /**
   * A wait before which the session did nothing to the page (the one before a look): UI5's autowaiter is asked at
   * once, not after the first 100 ms. A page it finds idle answers 100 ms sooner; work it has is waited for as ever.
   * Not within the hold after an action (the page got an input less than ACT_HOLD_MS ago, a person's), and not when
   * RecordReplay comes into the page with this call: its autowaiter knows nothing of what began before it.
   */
  atOnce?: boolean;
  /**
   * Say after the note for how long the hold after an action alone kept this wait going (" [held N ms]"): UI5 had
   * nothing to wait for at any question in that time, and nothing was busy when it ended. Nothing is added after a
   * wait that work ended. The driver watches a press's address that much less (its act1), and keeps it out of the
   * answer.
   */
  sayHeld?: boolean;
}

/** Resolves when UI5 is idle, with how it knew; "busy: ..." when the time ran out. */
export async function ui5Idle(o: IdleOptions): Promise<string> {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return "no UI5";
  const t0 = Date.now();
  /** UI5's own busy and pending-request state, then the busy indicators on screen. */
  const busyNow = (): string => {
    try {
      const R = sap.ui.require?.("sap/ui/core/Rendering");
      if (R?.isPending?.() ?? sap.ui.getCore().getUIDirty?.()) return "rendering";
    } catch {
      /* next */
    }
    try {
      if (sap.ui.require?.("sap/ui/core/BusyIndicator")?.oPopup?.isOpen?.()) return "busy indicator";
    } catch {
      /* next */
    }
    try {
      const comps = sap.ui.require?.("sap/ui/core/Component")?.registry?.all?.() ?? {};
      for (const c of Object.values(comps) as C[])
        for (const m of Object.values(c?.oModels ?? {}) as C[])
          if (m?.hasPendingRequests?.()) {
            unsent.clear();
            return "OData request";
          }
      // A change typed into a draft that the app has not sent yet: Fiori elements sends it (and reads its side effects
      // back) a moment after the field is left. Read before, a page showed checkboxes flip and flip back that nobody
      // touched (bench 2026-12-07, MD-02 and MD-05). An app that holds its changes until Save (a deferred group) sends
      // nothing: the same changes, unsent for PENDING_QUIET_MS, are marked on the model as held and not waited for
      // again, by this call or a later one, until they change.
      if (Date.now() - t0 < PENDING_CHANGES_MS)
        for (const c of Object.values(comps) as C[])
          for (const m of Object.values(c?.oModels ?? {}) as C[]) {
            if (!/v2\.ODataModel$/.test(m?.getMetadata?.()?.getName?.() ?? "") || !m.hasPendingChanges?.()) continue;
            let sig = "pending";
            try {
              sig = JSON.stringify(m.getPendingChanges?.() ?? null).slice(0, 4000);
            } catch {
              /* "pending" */
            }
            if (m.__sapMcpHeldChanges === sig) continue;
            const seen = unsent.get(m);
            if (seen?.sig !== sig) unsent.set(m, { sig, since: Date.now() });
            if (Date.now() - (unsent.get(m)?.since ?? 0) < PENDING_QUIET_MS) return "OData change not sent yet";
            m.__sapMcpHeldChanges = sig;
          }
    } catch {
      /* next */
    }
    // The block layer behind a modal dialog (.sapUiBLy) is not a busy sign.
    const b = Array.from(document.querySelectorAll(".sapUiLocalBusyIndicator, .sapMBusyDialog, .sapMBusyIndicator")).filter(
      (e) => (e as HTMLElement).offsetWidth > 0 && getComputedStyle(e).visibility !== "hidden" && !(e as HTMLElement).closest(".sapUiHidden"),
    );
    // A table reading its rows is busy at once; its busy indicator shows only after a delay (1 s by default), and a
    // V4 model has no pending-request state: read before, the table showed no rows.
    try {
      const El = sap.ui.require?.("sap/ui/core/Element");
      for (const e of Array.from(document.querySelectorAll(".sapMList, .sapUiTable")) as HTMLElement[]) {
        if (!(e.offsetWidth > 0) || b.includes(e)) continue;
        const t: C = El?.getElementById?.(e.id) ?? sap.ui.getCore().byId?.(e.id);
        if (t?.getBusy?.() === true || (t?.getBinding?.("items") ?? t?.getBinding?.("rows"))?.bPendingRequest === true) b.push(e);
      }
    } catch {
      /* the busy indicators only */
    }
    // With a popup open, only what is busy inside it holds the user up (a footer button stays busy behind its own popover).
    const popups = Array.from(document.querySelectorAll(".sapMDialog, .sapMPopover")).filter((e) => (e as HTMLElement).offsetWidth > 0);
    const top = popups[popups.length - 1];
    const held = top && !top.classList.contains("sapMBusyDialog") ? b.filter((e) => top.contains(e) || e.classList.contains("sapMBusyDialog")) : b;
    busyIds = held
      .map((e) => (e.closest("[data-sap-ui]") as HTMLElement | null)?.id ?? "")
      .filter(Boolean)
      .slice(0, 3)
      .join(", ");
    return held.length ? "busy control" : "";
  };
  /** The controls that show a busy sign now (their ids), for the note. */
  let busyIds = "";
  /** How long changes the app has not sent are waited for (busyNow), at most. */
  const PENDING_CHANGES_MS = 3000;
  /** Changes unsent and the same this long, with no request, are held by the app until Save: not waited for. */
  const PENDING_QUIET_MS = 1000;
  /** Each model's unsent changes as last seen, and since when they are the same. */
  const unsent = new Map<C, { sig: string; since: number }>();
  /** A busy sign that stays the same this long, with nothing else pending, is not waited for: a tile that never loads, a button kept busy. */
  const SAME_BUSY_MS = 5000;
  let sameSince = 0;
  let sameIds = "";
  let how = "busy state";
  let settled = false;
  const w = window as C;
  /**
   * The hold after an action: a press, a key, or a choice made through a control's API is waited on for ACT_HOLD_MS
   * at least, from when the page got it. The launchpad's activity timer (1,000 ms) stood for this in UI5's autowaiter,
   * but it is set only when none runs, so most presses start none (live, SAP-205). On 0.8.0 the driver's own pending
   * promises held every wait for about a second instead. Work the autowaiter does not see comes in that time: in Manage
   * Journal Entries, Reverse re-reads the attachment count 0.7 to 1.1 s after the press (32 runs, 1,097 ms at most) and
   * redraws the page behind its dialog (FIN-08). 1,500 ms covers that with room. Looks are not held.
   */
  const ACT_HOLD_MS = 1500;
  if (!w.__sapMcpInput?.on && typeof w.addEventListener === "function") {
    const rec = (w.__sapMcpInput ??= { at: 0 });
    const mark = () => void (rec.at = Date.now());
    for (const ev of ["pointerdown", "mousedown", "mouseup", "click", "keydown", "keyup", "touchstart"]) w.addEventListener(ev, mark, { capture: true, passive: true });
    rec.on = true;
  }
  /** The page got a press, a key or an API choice less than ACT_HOLD_MS ago (ui5Control and ui5Open set `at` for those). */
  const inActHold = (): boolean => Date.now() - (w.__sapMcpInput?.at ?? 0) < ACT_HOLD_MS;
  /** The requests sent and not ended (-1: not known). */
  const openRequests = (): number => {
    const t: C = w.__sapMcpXhr;
    if (typeof t?.sweep !== "function") return -1;
    t.sweep();
    return t.sent.size;
  };
  /**
   * The autowaiter waits only on requests that have ended (by their readyState), and nothing else is pending or busy.
   * `look`: without sweeping (the quick look): a request that ended since the last sweep is not known yet to be no
   * logon challenge, so it counts as open; the next wait sweeps it, and sees the challenge.
   */
  const lostOnly = (look = false): boolean => {
    try {
      const ws: C[] = sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter")?.getWaiters?.() ?? [];
      const xhr = ws.find((m) => m?.name === "xhrWaiter")?.waiter;
      if (!xhr?.isEnabled?.()) return false;
      if (!xhr.hasPending()) {
        if (w.__sapMcpXhr) w.__sapMcpXhr.clean = true;
        return false;
      }
      const n = look ? (w.__sapMcpXhr?.sent?.size ?? -1) : openRequests();
      if (!w.__sapMcpXhr?.clean || n !== 0 || (w.__sapMcpXhr?.authAt ?? 0) >= t0 || busyNow()) return false;
      return !ws.some((m) => m?.name !== "xhrWaiter" && m?.waiter?.isEnabled?.() && m.waiter.hasPending?.());
    } catch {
      return false;
    }
  };
  /**
   * What the autowaiter's waiter `name` logs at DEBUG when asked whether it waits (its logger turned up for this one
   * question, then put back): each timer it waits on with its delay, its callback and where it was set; each promise
   * with where it was made. "" when it cannot be asked.
   */
  const debugLog = (name: string, level: "DEBUG" | "TRACE" = "DEBUG"): string => {
    try {
      const ws: C[] = sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter")?.getWaiters?.() ?? [];
      const wt: C = ws.find((m) => m?.name === name)?.waiter;
      const Log: C = sap.ui.require?.("sap/base/Log");
      const lg: C = wt?._oHasPendingLogger;
      if (!wt || !Log?.addLogListener || typeof lg?.setLevel !== "function") return "";
      const got: string[] = [];
      const listener = { onLogEntry: (e: C) => void got.push(`${e?.message ?? ""}\n${e?.details ?? ""}`) };
      const was = lg.getLevel?.();
      Log.addLogListener(listener);
      lg.setLevel(Log.Level[level]);
      try {
        wt.hasPending();
      } finally {
        lg.setLevel(was);
        Log.removeLogListener(listener);
      }
      return got.join("\n");
    } catch {
      return "";
    }
  };
  /** The timers the autowaiter waits on now (debugLog): delay, the callback's source, the stack where it was set. */
  const timersWaited = (): { id: number; delay: number; func: string; stack: string }[] => {
    const out: { id: number; delay: number; func: string; stack: string }[] = [];
    for (const block of debugLog("timeoutWaiter").split(/\nTimeout: /).slice(1)) {
      const head = /^ID: (\d+) Type: BLOCKING Status: \w+ Delay: (\d+)/.exec(block);
      if (head) out.push({ id: Number(head[1]), delay: Number(head[2]), func: /\nFunction: ([\s\S]*?)\nStack: /.exec(block)?.[1] ?? "", stack: /\nStack: ([\s\S]*)$/.exec(block)?.[1] ?? "" });
    }
    return out;
  };
  if (o.quick) {
    if (busyNow() || inActHold()) return "busy";
    try {
      // Nothing swept here: a request that ended as a logon challenge stays for the next wait to see (authAt).
      if ((w.__sapMcpXhr?.sent?.size ?? 0) > 0) return "busy";
      const AW: C = o.recordReplay ? sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter") : null;
      // Requests the autowaiter lost (F14: it counts them open for the page's life) are not a wait here either, as in
      // the full wait: else no read was ever reused on that page again.
      if (typeof AW?.hasToWait === "function" && AW.hasToWait() && !lostOnly(true)) return "busy";
    } catch {
      return "busy";
    }
    return "idle";
  }
  /**
   * A page that asks its server for news all the time (GitHub #368: an SAP Analytics Cloud story) is never idle for the
   * autowaiter, and each look waited its 15 s out. Before a look (atOnce) that is no wait: true once, for POLL_MS, one
   * address was asked and answered twice or more while nothing was drawn and nothing was busy. OData requests are no
   * news: an app that loads its data in turns sends them to one address too. Not known without the page's observers.
   */
  const POLL_MS = 3000;
  const pollWatch = (): { only: () => boolean; stop: () => void } => {
    const answered = new Map<string, number>();
    let since = Date.now();
    const again = (): void => {
      since = Date.now();
      answered.clear();
    };
    const seen: { disconnect(): void }[] = [];
    const stop = (): void => {
      for (const x of seen.splice(0)) x.disconnect();
    };
    try {
      const mo = new MutationObserver(again);
      mo.observe(document.documentElement, { childList: true, characterData: true, subtree: true });
      seen.push(mo);
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as PerformanceResourceTiming[]) {
          const to = e.name.replace(/[?#].*$/, "");
          if (/^(fetch|xmlhttprequest)$/.test(e.initiatorType) && !/odata/i.test(to)) answered.set(to, (answered.get(to) ?? 0) + 1);
        }
      });
      po.observe({ type: "resource" });
      seen.push(po);
    } catch {
      stop();
      return { only: () => false, stop };
    }
    return {
      only: () => {
        if (busyNow()) again();
        return Date.now() - since >= POLL_MS && Math.max(0, ...answered.values()) >= 2;
      },
      stop,
    };
  };
  /** What the autowaiter waited on after half a second (`diagnose`): said after the note. */
  let why = "";
  /** For how long the hold after an action alone kept the wait going (`sayHeld`): said after the note. */
  let heldFor = 0;
  if (o.recordReplay) {
    // The requests this page sent, ended or not by their readyState, not by their events: the launchpad's XHR logon
    // wrapper (it patches XMLHttpRequest's addEventListener) swallows the readyState 4 event of some $batch requests,
    // and RecordReplay's autowaiter, which listens for it, then counts them open for the page's life: every later
    // waitForUI5 ran its 15 s out after a row press or an open that had worked (field test 2026-12-12, F14). Put in
    // before RecordReplay, so that it sees every request the autowaiter sees. Put in only now on a page where
    // RecordReplay already was, it does not know what was sent before: not trusted until the autowaiter has once
    // waited on no request (`clean`).
    const X = w.XMLHttpRequest;
    if (!w.__sapMcpXhr && typeof X?.prototype?.send === "function") {
      const t: C = { sent: new Set<C>(), authAt: 0, clean: !sap.ui.require?.("sap/ui/test/RecordReplay") };
      // Drops the requests that have ended (the set holds only those in flight, not every request and its answer for
      // the tab's life). One that ended as a logon challenge does (401, 403, a network error such as a cross-origin
      // redirect to an IdP, a logon page): the logon library holds its events too, and the driver must ask SAP.
      t.sweep = () => {
        for (const x of Array.from(t.sent) as C[]) {
          if (x.readyState !== 4 && x.readyState !== 0) continue;
          if (x.readyState === 4) {
            let h = "";
            try {
              h = `${x.getResponseHeader?.("content-type") ?? ""} ${x.getResponseHeader?.("x-sap-login-page") ? "login" : ""}`;
            } catch {
              /* no headers */
            }
            if (x.status === 0 || x.status === 401 || x.status === 403 || /html|login/i.test(h)) t.authAt = Date.now();
          }
          t.sent.delete(x);
        }
      };
      const send = X.prototype.send;
      X.prototype.send = function (this: C, ...args: unknown[]) {
        t.sweep();
        t.sent.add(this);
        return send.apply(this, args);
      };
      w.__sapMcpXhr = t;
    }
    // What ended before this wait is dropped now; a logon challenge among it puts this wait on the long way (authAt >= t0).
    w.__sapMcpXhr?.sweep?.();
    /** What the autowaiter still waits on, in words. */
    const pending = (): string => {
      const words: Record<string, string> = {
        xhrWaiter: "a request",
        fetchWaiter: "a request",
        timeoutWaiter: "a timer",
        promiseWaiter: "a promise",
        navigationContainerWaiter: "a navigation",
        UIUpdatesWaiter: "rendering",
        moduleWaiter: "code loading",
        resourceWaiter: "a resource loading",
      };
      try {
        const ws: C[] = sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter")?.getWaiters?.() ?? [];
        const out = new Set<string>();
        for (const m of ws) if (m?.waiter?.isEnabled?.() && m.waiter.hasPending?.()) out.add(words[m.name] ?? "an animation");
        if (out.has("a request") && openRequests() === 0) out.delete("a request");
        if (out.size) return [...out].join(", ");
      } catch {
        /* not known */
      }
      return "work";
    };
    /**
     * What the autowaiter waits on now, in words; its timers with their delay and the first place outside the
     * autowaiter that set them, and the promises it waits on with the place that made them (debugLog).
     */
    const waitedOn = (): string => {
      const out = pending();
      const where = (stack: string): string => {
        const frame = stack
          .split("\n")
          .map((l) => l.trim())
          .find((l) => /^at /.test(l) && !/autowaiter|wrappedSetTimeout|sapMcpSet(?:Timeout|Interval)|resolveStackTrace|_trackPromise|fnWrappedExecutor|WrappedPromise|new Promise \(<anonymous>\)/i.test(l));
        return frame ? frame.replace(/^at /, "").replace(/\(?(?:https?:\/\/[^)\s]*\/)([^/)\s]+?)(?:\?[^:)\s]*)?:(\d+):\d+\)?/, "($1:$2)").slice(0, 120) : "unknown";
      };
      const named: string[] = [];
      try {
        for (const t of timersWaited().slice(0, 3)) named.push(`${t.delay} ms timer set at ${where(t.stack)}`);
        if (out.includes("a promise"))
          for (const block of debugLog("promiseWaiter").split(/\nPromise: Args: /).slice(1, 3)) named.push(`promise made at ${where(/\n ?Stack: ([\s\S]*)$/.exec(block)?.[1] ?? "")}`);
      } catch {
        /* the words alone */
      }
      return named.length ? `${out}; ${named.join("; ")}` : out;
    };
    /** RecordReplay was in the page before this wait: its autowaiter has seen what the page began (atOnce). */
    const had = !!sap.ui.require?.("sap/ui/test/RecordReplay");
    const RR: C = await new Promise((res) => {
      const have = sap.ui.require?.("sap/ui/test/RecordReplay");
      if (have) return res(have);
      try {
        sap.ui.require(["sap/ui/test/RecordReplay"], res, () => res(null));
      } catch {
        res(null);
      }
      setTimeout(() => res(null), 5000);
    });
    const cap = Math.min(o.timeoutMs, 15000);
    const AW: C = RR ? sap.ui.require?.("sap/ui/test/autowaiter/_autoWaiter") : null;
    let done = "";
    if (typeof AW?.hasToWait === "function") {
      // The autowaiter polled here as waitForUI5 polls it, not through waitForUI5: a waitForUI5 left running runs on to
      // its timeout, and every waitForUI5 until then fails at once ("already running").
      const start = Date.now();
      let lost = 0;
      /** Since when the hold alone keeps this wait going: it would have ended at each question since (0: not so). */
      let over = 0;
      // A look's wait asks at once (atOnce); every other wait, and every later question, after 100 ms.
      let now = o.atOnce === true && had && !inActHold();
      const poll = o.atOnce === true ? pollWatch() : undefined;
      for (;;) {
        if (!now) await new Promise((r) => setTimeout(r, 100, "TIMEOUT_WAITER_IGNORE"));
        now = false;
        let free = false;
        try {
          free = !AW.hasToWait();
        } catch {
          break;
        }
        // The autowaiter is asked again until the hold after the action is over: work that starts in it (a request, a
        // timer) is then waited for as any (ACT_HOLD_MS).
        const held = inActHold();
        if (free && !held) {
          if (w.__sapMcpXhr) w.__sapMcpXhr.clean = true;
          done = "ok";
          break;
        }
        if (o.diagnose && !why && Date.now() - start >= 500) why = free ? "the hold after an action" : waitedOn();
        // Requests the autowaiter lost: twice in a row nothing else pending, nothing busy, every request ended.
        lost = !free && lostOnly() ? lost + 1 : 0;
        if (lost >= 2 && !held) {
          done = "lost";
          break;
        }
        if (!free && lost < 2) over = 0;
        else if (!over) over = Date.now();
        if (Date.now() - start > cap || (!free && !held && poll?.only())) {
          done = "out";
          break;
        }
      }
      poll?.stop();
      if (over && (done === "ok" || done === "lost")) heldFor = Date.now() - over;
    } else if (RR?.waitForUI5) {
      try {
        await RR.waitForUI5({ timeout: cap, interval: 100 });
        done = "ok";
      } catch {
        done = "out";
      }
    }
    settled = done === "ok" || done === "lost";
    if (done) how = done === "ok" ? "waitForUI5" : done === "lost" ? "requests and busy state" : `busy state; UI5 still waits on ${pending()}`;
  }
  let quiet = 0;
  let last = "";
  const need = settled ? 1 : 3;
  // A waitForUI5 that ran out used the time up: the busy state still gets its own look (a second), so that a page
  // whose autowaiter never settles (a poll) and that shows nothing busy reads as idle, not as "not settled".
  const deadline = Math.max(t0 + o.timeoutMs, Date.now() + 1000);
  for (;;) {
    last = busyNow();
    quiet = last ? 0 : quiet + 1;
    // Something busy after the hold (a table reading its rows): work ended this wait, not the hold.
    if (last) heldFor = 0;
    if (quiet >= need) return `idle (${how}, ${Date.now() - t0} ms)${o.sayHeld && heldFor > 0 ? ` [held ${heldFor} ms]` : ""}${why ? ` [waited on ${why}]` : ""}`;
    if (last === "busy control") {
      if (busyIds !== sameIds || !sameSince) {
        sameIds = busyIds;
        sameSince = Date.now();
      } else if (Date.now() - sameSince >= SAME_BUSY_MS) return `idle (${how}, ${Date.now() - t0} ms; still shown as busy and not waited for: ${busyIds || "a busy indicator"})`;
    } else sameSince = 0;
    if (Date.now() > deadline) return `busy: ${last === "busy control" && busyIds ? `${busyIds} is busy` : last || "not settled"} after ${Date.now() - t0} ms`;
    await new Promise((r) => setTimeout(r, 150, "TIMEOUT_WAITER_IGNORE"));
  }
}

/**
 * The tables on screen that read as empty only because their rows have not come: still loading (busy, or their OData
 * request out), or not bound yet by an object page's lazy section. Their ids; a look waits for them briefly. With a
 * popup open, only the tables inside it; on an object page, not the ones under its sticky title (they are not shown,
 * and lazy loading skips them).
 */
export function ui5TablesLoading(): string[] {
  const sap = (window as C).sap;
  if (!sap?.ui?.getCore) return [];
  const El = sap.ui.require?.("sap/ui/core/Element");
  const isA = (c: C, t: string) => !!c && typeof c.isA === "function" && c.isA(t);
  const popups = Array.from(document.querySelectorAll(".sapMDialog, .sapMPopover")).filter((e) => (e as HTMLElement).offsetWidth > 0);
  const top = popups[popups.length - 1];
  const out: string[] = [];
  for (const e of Array.from(document.querySelectorAll(".sapMList, .sapUiTable")) as HTMLElement[]) {
    try {
      if (!(e.offsetWidth > 0) || (top && !top.contains(e))) continue;
      const r = e.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight) continue;
      const c: C = El?.getElementById?.(e.id) ?? sap.ui.getCore().byId?.(e.id);
      if (!c) continue;
      const b = c.getBinding?.("items") ?? c.getBinding?.("rows");
      const p = c.getParent?.();
      let opl: C = null;
      let sub = false;
      for (let q = p, i = 0; q && i < 14; q = q.getParent?.(), i++) {
        if (isA(q, "sap.uxap.ObjectPageSubSection")) sub = true;
        if (isA(q, "sap.uxap.ObjectPageLayout")) {
          opl = q;
          break;
        }
      }
      const loading = c.getBusy?.() === true || b?.bPendingRequest === true || ((isA(p, "sap.ui.comp.smarttable.SmartTable") || isA(p, "sap.ui.mdc.Table")) && p.getBusy?.() === true);
      const unloaded = !loading && sub && !b && !(typeof c.getItems === "function" && c.getItems().length) && !c.getBindingContext?.();
      if (!loading && !unloaded) continue;
      // Under the object page's sticky title and anchor bar: not on screen.
      const root: Element | null = opl?.getDomRef?.() ?? null;
      const area = root && !top ? Array.from(root.children).find((k) => k.classList?.contains?.("sapUxAPObjectPageWrapper")) : undefined;
      if (root && area) {
        const ar = area.getBoundingClientRect();
        let covered = ar.top;
        for (const k of Array.from(root.children)) {
          if (k === area) continue;
          const kr = k.getBoundingClientRect();
          if (kr.width > 0 && kr.height > 0 && kr.top <= ar.top + 4 && kr.bottom > covered && kr.bottom < ar.bottom) covered = kr.bottom;
        }
        // Not so in the selected section or one whose heading shows: the view keeps those (ui5Look's covered).
        const sel = opl.getSelectedSection?.() ?? "";
        const kept = (opl.getSections?.() ?? []).some((sec: C) => {
          const sd: Element | null = sec?.getDomRef?.() ?? null;
          return !!sd && sd.contains(e) && (sec.getId?.() === sel || sd.getBoundingClientRect().bottom > covered + 1);
        });
        if (r.bottom <= covered + 8 && !kept) continue;
      }
      out.push(String(c.getId()));
    } catch {
      /* not known: not waited for */
    }
  }
  return out;
}
