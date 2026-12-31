/**
 * The functions of the Web GUI reader that run inside the page
 * (frame.evaluate). Each one is self-contained: it closes over nothing in
 * this module, because Playwright sends its source text to the browser.
 *
 * Web GUI replaces `String.prototype.trim` with a regex that backtracks for
 * minutes on long text, and Web GUI of S/4HANA 2025 breaks
 * `String.prototype.matchAll`: this code calls neither.
 *
 * Web GUI writes each control's SAP GUI scripting id and type into `lsdata`
 * (`{SID:'wnd[0]/usr/ctxtVBAK-AUART',Type:'GuiCTextField',ModalNo:0}`), so
 * the ids are those of SAP GUI for Windows. What scripting reads through
 * methods (tree nodes, ALV cells, value-help rows, the menu bar) is read
 * from the rendered page.
 */

export interface LookResult {
  transaction: string;
  program: string;
  /** System, client and server, from the status bar's information area. */
  system: string;
  screen: string;
  /**
   * `named`: the fields and dropdowns that carry the name of a label SAP ties
   * to them (its key 1, or the label of their SAP name). A text drawn before
   * one of them (the plant's name "Dresden" before BOM Usage) is not its
   * label: mergeLabels (field-labels.ts) leaves such a field's name alone.
   */
  windows: { id: string; title: string; lines: string[]; named?: string[] }[];
  /** Buttons the lines name by their tooltip, which starts with the text the button shows ("Hold Document (F5)"): that text ("Hold"), by id. */
  shown?: Record<string, string>;
}

/** The full read of one Web GUI frame: every control as a line, by window. */
export function extractLook(limits: {
  grid: number;
  tree: number;
}): LookResult {
  // Web GUI of S/4HANA 2025 breaks String.prototype.matchAll (as Web GUI breaks trim): loop with exec.
  const execAll = (text: string, re: RegExp): RegExpExecArray[] => {
    const out: RegExpExecArray[] = [];
    const g = new RegExp(
      re.source,
      re.flags.includes("g") ? re.flags : `${re.flags}g`,
    );
    for (let m = g.exec(text); m; m = g.exec(text)) out.push(m);
    return out;
  };
  const norm = (s: string | null | undefined) => {
    const t = (s ?? "").replace(/[\s\u00a0]+/g, " ");
    return t.slice(
      t.startsWith(" ") ? 1 : 0,
      t.endsWith(" ") ? t.length - 1 : t.length,
    );
  };
  /** Do two texts say something alike (guard/words.ts alike; this code runs in the page, so it is written out here). */
  const alikeTexts = (a: string, b: string) => {
    const stop = ["the", "and", "for", "with", "from", "der", "die", "das", "und", "von", "f\u00fcr", "mit"];
    const ws = (s: string) => s.toLowerCase().split(/[^a-z0-9\u00e4\u00f6\u00fc\u00df]+/).filter((w) => w.length > 2 && !stop.includes(w));
    const y = ws(b);
    return ws(a).some((p) => y.some((q) => p === q || (p.length >= 4 && q.length >= 4 && p.slice(0, 4) === q.slice(0, 4))));
  };
  const unesc = (s: string) =>
    s
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) =>
        String.fromCharCode(parseInt(h, 16)),
      )
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) =>
        String.fromCharCode(parseInt(h, 16)),
      )
      .replace(/\\(.)/g, "$1");
  const prop = (ls: string, key: number | string): string => {
    const m = new RegExp(`(?:^|[{,])${key}:'((?:[^'\\\\]|\\\\.)*)'`).exec(ls);
    return m ? unesc(m[1] ?? "") : "";
  };
  /** The popup windows of the page (what the view takes for one, below) and their numbers: read once, when first asked. */
  let popupEls: { el: Element; n: number }[] | undefined;
  /** The number of the highest popup whose element holds `el`; 0 when none does. */
  const heldIn = (el: Element): number => {
    if (!popupEls)
      popupEls = Array.from(document.querySelectorAll("[ct^='PW'][data-ls],[data-ls*=\"Type:'GuiModalWindow'\"]"))
        .map((w) => {
          const wls = w.getAttribute("data-ls") ?? "";
          return { el: w, n: Number(/ModalNo:(\d+)/.exec(wls)?.[1] ?? /SID:'wnd\[(\d+)\]/.exec(wls)?.[1] ?? 0) };
        })
        .filter((w) => w.n > 0);
    let n = 0;
    for (const w of popupEls) if (w.n > n && w.el !== el && w.el.contains(el)) n = w.n;
    return n;
  };
  const info = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? "";
    const raw =
      /OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ??
      /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1];
    const type = /[{,]Type:'([^']*)'/.exec(ls)?.[1] ?? "";
    const own = /ModalNo:(\d+)/.exec(ls)?.[1];
    // lsdata escapes a backslash twice (tabpT\\08 is the id tabpT\08).
    // S/4HANA 2025 writes ModalNo only on the window itself: a control's window is then the one its id names, or the
    // popup that holds it when that one is higher. The Performance Assistant is a popup whose controls keep ids of
    // wnd[0]/dialogshell (M5 check 2026-12-25: read as wnd[0]'s, its help was "no text").
    return {
      ls,
      sid: raw ? raw.replace(/\\\\/g, "\\") : "",
      type,
      modal: own !== undefined ? Number(own) : Math.max(Number(/^wnd\[(\d+)\]/.exec(raw ?? "")?.[1] ?? 0), heldIn(el)),
    };
  };
  /**
   * The text an element shows. S/4HANA 2025 writes a placeholder into a blank text ("Empty", data-emptytext,
   * lsDynproTextField--emptytext) that the screen does not show as a value: it reads as "". S/4HANA 2023 writes
   * one before the text of each SAP Easy Access node: the node reads without it.
   */
  const PLACEHOLDER = "[data-emptytext='true'],[class*='--emptytext']";
  const shownText = (e: Element) => {
    let t = norm((e as HTMLElement).innerText);
    if (!t) return t;
    const phs = e.matches(PLACEHOLDER) ? [e] : Array.from(e.querySelectorAll(PLACEHOLDER));
    const taken = new Map<string, number>();
    for (const ph of phs) {
      const p = norm((ph as HTMLElement).innerText);
      if (!p) continue;
      if (p === t) return "";
      // The placeholder's own words, where they stand as words of the text: the same words that come before it in the
      // element (real text, or a placeholder already taken out) are counted, so that its own occurrence goes.
      const words = (s: string) => {
        const at: number[] = [];
        for (let i = ` ${s} `.indexOf(` ${p} `); i >= 0; i = ` ${s} `.indexOf(` ${p} `, i + 1)) at.push(i);
        return at;
      };
      let seen = 0;
      const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n && !ph.contains(n) && ph.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING; n = walk.nextNode())
        if (n.parentElement?.checkVisibility?.() !== false) seen += words(norm(n.nodeValue)).length;
      const before = seen - (taken.get(p) ?? 0);
      const hits = words(t);
      const at = hits[Math.min(Math.max(before, 0), hits.length - 1)];
      if (at === undefined) continue;
      t = norm(`${t.slice(0, at)} ${t.slice(at + p.length)}`);
      taken.set(p, (taken.get(p) ?? 0) + 1);
    }
    return t;
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if ((el as HTMLElement).checkVisibility?.() === false) return false;
    return true;
  };
  const inView = (el: Element, box?: DOMRect) => {
    const r = el.getBoundingClientRect();
    if (
      r.bottom <= 0 ||
      r.right <= 0 ||
      r.top >= innerHeight ||
      r.left >= innerWidth
    )
      return false;
    if (
      box &&
      (r.bottom <= box.top + 2 ||
        r.top >= box.bottom - 2 ||
        r.right <= box.left + 2 ||
        r.left >= box.right - 2)
    )
      return false;
    return true;
  };
  /**
   * The part of table control `tbl` that shows `el`: the table's box, cut at the sides by each box between them that
   * hides what overflows it sideways. Web GUI draws every column of a table control and scrolls them sideways in such
   * a box, by pixels: a column scrolled out to the left lies under the fixed columns, inside the table's box, and
   * takes no click (ME21N's Purchase Req., SAP-202). A box that scrolls (overflow auto) hides nothing for good.
   */
  const clipsX = new Map<Element, boolean>();
  const shownIn = (el: Element, tbl: Element): DOMRect => {
    const t = tbl.getBoundingClientRect();
    let left = t.left;
    let right = t.right;
    for (let p = el.parentElement; p && p !== tbl; p = p.parentElement) {
      let clips = clipsX.get(p);
      if (clips === undefined) {
        const x = getComputedStyle(p).overflowX;
        clips = x === "hidden" || x === "clip";
        clipsX.set(p, clips);
      }
      if (!clips) continue;
      const r = p.getBoundingClientRect();
      left = Math.max(left, r.left);
      right = Math.min(right, r.right);
    }
    return new DOMRect(left, t.top, Math.max(0, right - left), t.height);
  };
  /**
   * Whether the cell of table control `tbl` that holds `el` shows: judged on the cell, as its column's header is, so a
   * column listed on screen has its cells listed too (an input a few px narrower than its column, at the box's edge,
   * would be left out, and a read of the column say "empty").
   */
  const cellShown = (el: Element, tbl: Element) => {
    const td = el.closest("td[lsmatrixcolindex]");
    const cell = td && tbl.contains(td) ? td : el;
    return inView(cell, shownIn(cell, tbl));
  };
  /**
   * Checked or not. Web GUI draws the state as a class of the control
   * (lsCheckBox--checked, lsRadioButton--unchecked, ...--checked--disabled);
   * the hidden input inside keeps the state the server drew, so a radio
   * clicked away from still has its input checked: the class wins. A list
   * checkbox shows an image (urCImgOn / urCImgOff); on S/4HANA 2025 a span
   * whose class says it (lsAbapListCheckBox--checked), while aria-checked
   * keeps what the server drew until it draws the list again (SAP-186).
   */
  const checkedOf = (el: Element) => {
    const cls =
      typeof (el as HTMLElement).className === "string"
        ? (el as HTMLElement).className
        : "";
    if (/--(unchecked|unselected)\b/.test(cls)) return false;
    if (/--(checked|selected)\b|Sel\b/.test(cls)) return true;
    if (el.querySelector(".urCImgOn,.lsCBImgSel,.lsAbapListCheckBox--checked")) return true;
    if (el.querySelector(".urCImgOff,.lsAbapListCheckBox")) return false;
    const aria = el.getAttribute("aria-checked");
    if (aria) return aria === "true";
    const inp = el.querySelector("input");
    return !!inp && (inp as HTMLInputElement).checked;
  };
  /** A checkbox or radio button that cannot be changed (greyed): Web GUI says so in its class. */
  const selectorLocked = (el: Element) =>
    /--disabled\b|--readonly\b/.test(
      typeof (el as HTMLElement).className === "string" ? (el as HTMLElement).className : "",
    ) || el.getAttribute("aria-disabled") === "true";
  /**
   * An input that cannot be changed. Web GUI marks it on the field's frame
   * (lsField--readonly, lsField--disabled). A dropdown is an <input readonly>
   * by construction (the value is picked, never typed), so for a dropdown the
   * input's own readOnly says nothing.
   */
  const fieldLocked = (el: Element) => {
    const i = el as HTMLInputElement;
    const frameCls = el.closest(".lsField")?.className ?? "";
    if (/lsField--(readonly|disabled)\b/.test(typeof frameCls === "string" ? frameCls : "")) return true;
    if (i.disabled || el.getAttribute("aria-readonly") === "true" || el.getAttribute("aria-disabled") === "true") return true;
    if (/--readonly|--disabled/.test(el.parentElement?.className ?? "")) return true;
    const list =
      el.getAttribute("ct") === "CB" ||
      /lsField--list\b/.test(typeof frameCls === "string" ? frameCls : "") ||
      /Type:'GuiComboBox'/.test(el.getAttribute("data-ls") ?? "");
    return !list && i.readOnly === true;
  };
  /**
   * A tree node's state from its hierarchy cell: "+" collapsed, "-" expanded, "" a leaf, "?" not readable. Web GUI
   * writes it in several places, and which ones a release and theme fill differs (GitHub #273): key 5 of the
   * cell's lsdata, the action its expander runs (altaction, acf: HICEXP expands, HICCOL collapses), aria-expanded,
   * the expander icon's class (urSTExpClo closed, urSTExpOp open), the cell's st ("-" closed, "+" open).
   */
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
  const scrollInfo = (domId: string) => {
    // The control names its vertical scrollbar (vsbid); else the scrollbar names its control's DOM id in key 6
    // (tree#105 written tree\x23105), quoted either way (GitHub #273).
    // Its keys are numbers, or names (S/4HANA 2023 FPS03): 0 iValue, 3 iLargeChange, 6 sScrolledElementId, 10 iItemCount.
    const named = document.getElementById(document.getElementById(domId)?.getAttribute("vsbid") ?? "");
    const owner6 = (ls: string) => unesc(/[{,]\s*"?(?:6|sScrolledElementId)"?\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/.exec(ls)?.slice(1).find((x) => x !== undefined) ?? "");
    const sb = (named?.getAttribute("ct") === "SCB" ? named : undefined) ?? Array.from(document.querySelectorAll("[ct='SCB']")).find(
      (e) =>
        owner6(e.getAttribute("data-ls") ?? e.getAttribute("lsdata") ?? "") === domId &&
        !/HORIZONTAL/.test(`${e.getAttribute("data-ls") ?? e.getAttribute("lsdata") ?? ""} ${e.getAttribute("scd") ?? ""}`),
    );
    const ls = sb?.getAttribute("data-ls") ?? sb?.getAttribute("lsdata") ?? "";
    const num = (k: number, name: string) => Number(new RegExp(`[{,]\\s*"?(?:${k}|${name})"?\\s*:\\s*(\\d+)`).exec(ls)?.[1] ?? NaN);
    // Key 0 is the first row shown, counted from 1.
    const pos = num(0, "iValue");
    return {
      total: num(10, "iItemCount"),
      visible: num(3, "iLargeChange"),
      first: Number.isNaN(pos) ? 0 : Math.max(0, pos - 1),
    };
  };

  // Labels name their field's DOM id in key 1. So does the text SAP writes to the right of a field, the
  // description of its value ("Germany Frankfurt" after sales organization 1000): that one is not the
  // field's name, it goes after the value. And a label can point at a button that stands before its
  // field (XD03, Customer): the field is then named by the label of its own SAP name (lblRF02D-KUNNR).
  const labelFor = new Map<string, string>();
  const labelEl = new Map<string, Element>();
  const describedBy = new Map<string, string>();
  const labelNamed = new Map<string, string>();
  /**
   * The labels SAP ties to a field on screen (not a description written after its field): a field with no label
   * of its own may stand right of one (rowName). Its text is on that field's line already, so the guard reads
   * no word it did not read before (a list choice, a question).
   */
  const rowLabels: { r: DOMRect; modal: number; text: string; sel?: string }[] = [];
  /**
   * A selection screen's texts belong to one criterion ("%_SO_V01_%_APP_%-TEXT", its name; "-TO_TEXT", the "to"
   * before its upper bound), as a field of one (SO_V01-LOW, %_SO_V01_%_APP_%-OPTI_PUSH): its select-option or
   * parameter, else "". A "to" names no other field (KSB1's second column: the field right of a criterion is not its
   * "to"), and a criterion's name no field of another (a field of none, a description, keeps it); see rowName.
   */
  const criterion = (sid: string) => /\/[a-z]+%_(.+)_%_APP_%-[A-Z_]+$/.exec(sid)?.[1] ?? /\/[a-z]+((?:[^/]|\/(?![a-z]))+)-(?:LOW|HIGH)$/.exec(sid)?.[1] ?? "";
  const LABELLED = /^Gui(C?TextField|PasswordField|ComboBox)$/;
  for (const el of Array.from(
    document.querySelectorAll("[data-ls*=\"Type:'GuiLabel'\"]"),
  )) {
    const forId = /^\{1:'((?:[^'\\]|\\.)*)'/.exec(
      el.getAttribute("data-ls") ?? "",
    )?.[1];
    const t = shownText(el);
    if (!t || !visible(el)) continue;
    const own = info(el).sid;
    if (/\/lbl(?:[^/]|\/(?![a-z]))+$/.test(own) && !labelNamed.has(own)) labelNamed.set(own, t);
    const k = forId ? unesc(forId) : "";
    const field = k ? document.getElementById(k) : null;
    const after = !!field && visible(field) && el.getBoundingClientRect().left >= field.getBoundingClientRect().right - 1;
    if (!forId) continue;
    const selText = /%_APP_%-(TO_)?TEXT$/.exec(own);
    if (!after && field && visible(field) && LABELLED.test(info(field).type) && !/\[\d+,\d+\]$/.test(own) && !selText?.[1])
      rowLabels.push({ r: el.getBoundingClientRect(), modal: info(el).modal, text: t, ...(selText ? { sel: criterion(own) } : {}) });
    if (after) {
      describedBy.set(k, describedBy.has(k) ? `${describedBy.get(k)} ${t}` : t);
      continue;
    }
    labelFor.set(k, labelFor.has(k) ? `${labelFor.get(k)} ${t}` : t);
    if (!labelEl.has(k)) labelEl.set(k, el);
  }
  // Radio buttons: a field with no label of its own to the right of one is named by its text
  // (SM30: "( ) Variant [______]", whose field's tooltip is "extended table maintenance: Name of a selection variant").
  // A checkbox's text names the box, not a field after it ("[ ] Test run" then "Posting date").
  // Only one of the field's own window: a popup stands over the screen behind it, whose radio buttons may
  // sit on a popup field's row.
  const selectors = Array.from(document.querySelectorAll("[data-ls*=\"Type:'GuiRadioButton'\"]"))
    .filter((x) => x.tagName !== "INPUT" && !/\[\d+,\d+\]$/.test(info(x).sid) && visible(x))
    .map((x) => {
      const xls = x.getAttribute("data-ls") ?? "";
      return { r: x.getBoundingClientRect(), modal: info(x).modal, text: prop(xls, 4) || norm((x as HTMLElement).innerText) || prop(xls, 5) };
    })
    .filter((x) => x.text);
  /** The text of the radio button of the field's window right before it on its row, if one is there. */
  const besideName = (el: Element) => {
    const f = el.getBoundingClientRect();
    const modal = info(el).modal;
    let best: { gap: number; text: string } | undefined;
    for (const x of selectors) {
      if (x.modal !== modal) continue;
      const gap = f.left - x.r.right;
      const sameRow = x.r.top < f.bottom - 2 && x.r.bottom > f.top + 2;
      if (sameRow && gap >= -1 && gap < 160 && (!best || gap < best.gap)) best = { gap, text: x.text };
    }
    return best?.text ?? "";
  };
  /**
   * The label the screen shows left of a field that has none of its own: the nearest one on its row, in its
   * window, across the fields between (MM03: "Material [M-08] [Flatscreen ...]" names the description field
   * "Material", as SAP GUI's LeftLabel does), rather than the field's dictionary text ("Material Description").
   * Only for a read-only field (the description of the one before it): an input keeps its tooltip, the words of
   * what it takes (FB70's tax code right of "Tax Amount [____]" stays "Tax Code").
   */
  const rowName = (el: Element, sid: string) => {
    const f = el.getBoundingClientRect();
    const modal = info(el).modal;
    const own = criterion(sid);
    let best: { right: number; text: string; mine: boolean } | undefined;
    for (const x of rowLabels) {
      // A selection screen's name of another criterion is not this field's.
      if (x.modal !== modal || x.r.right > f.left + 1 || (own && x.sel !== undefined && x.sel !== own)) continue;
      const sameRow = x.r.top < f.bottom - 2 && x.r.bottom > f.top + 2;
      if (sameRow && (!best || x.r.right > best.right)) best = { right: x.r.right, text: x.text, mine: !!own && x.sel === own };
    }
    return best ?? { text: "", mine: false };
  };
  /**
   * The row label a field or dropdown with no label of its own takes (rowName), or "": only a read-only one, not a
   * cell ([col,row]), and not one whose tooltip asks ("...?"): the guard reads a popup's question from its fields' names
   * (guard/popup-questions.ts). A label drawn apart right before it still names it (field-labels.ts).
   * A field whose tooltip says something else than the row label is not that label's description: it keeps its
   * tooltip (VA03: "Net value [9.018,00] [USD]", the currency is "SD Document Currency", not "Net value"; MM03's
   * description "Material Description" stays "Material"). Same rule as SAP GUI scripting (surfaces/sapgui/format.ts ownLabels):
   * there a LeftLabel is dropped when another field owns it; here every row label is one SAP ties to another field
   * (rowLabels keeps no other), so a text that names no field never names a field here at all.
   */
  const rowNamed = (el: Element, sid: string, tip: string, ro: boolean) => {
    if (!ro || /\[\d+,\d+\]$/.test(sid) || /\?\s*$/.test(tip)) return "";
    // A selection screen's text of the field's own criterion names it whatever its tooltip ("Selection option").
    const { text, mine } = rowName(el, sid);
    return text && tip && !mine && !alikeTexts(tip, text) ? "" : text;
  };
  /** The name of a field: its label, else the label of its SAP name (S/4HANA writes some as lbl*NAME), else "". */
  const nameOf = (el: Element, sid: string) =>
    labelFor.get(el.id) ?? labelNamed.get(sid.replace(/\/[a-z]+((?:[^/]|\/(?![a-z]))*)$/, "/lbl$1")) ?? labelNamed.get(sid.replace(/\/[a-z]+((?:[^/]|\/(?![a-z]))*)$/, "/lbl*$1")) ?? "";

  // SAP's message popup (a message shown in a window of its own): an icon label says its type, and the
  // text is cut over the labels MESSTXT1, MESSTXT2... The view gives it as the status bar's message is
  // given: the type, then the whole text on one line. Type A is a termination: its only button ends the transaction.
  const popupMessage = new Map<number, { first: string; text: string; type: string }>();
  for (const el of Array.from(document.querySelectorAll("[data-ls*=\"Type:'GuiLabel'\"]"))) {
    const i = info(el);
    if (!i.modal || !visible(el)) continue;
    const icon = /\/s_m_(crit|erro|warn|info)\.[a-z]+$/.exec(el.querySelector("img[src]")?.getAttribute("src") ?? "")?.[1];
    const part = /\/usr\/txtMESSTXT\d+$/.test(i.sid) ? norm((el as HTMLElement).innerText) || prop(i.ls, 3) : "";
    if (!icon && !part) continue;
    const m = popupMessage.get(i.modal) ?? { first: "", text: "", type: "" };
    if (icon) m.type = ({ crit: "A", erro: "E", warn: "W", info: "I" } as Record<string, string>)[icon] ?? "";
    if (part) {
      if (!m.first) m.first = i.sid;
      m.text = m.text ? `${m.text} ${part}` : part;
    }
    popupMessage.set(i.modal, m);
  }

  // After an error or a warning SAP puts the cursor on the field the message is about: the view says which.
  const sbarKind = prop(document.getElementById("wnd[0]/sbar_msg")?.getAttribute("data-ls") ?? "", 1).toUpperCase();
  const cursorTold = sbarKind === "ERROR" || sbarKind === "WARNING";
  const lines = new Map<number, string[]>();
  const titles = new Map<number, string>();
  /** By window: the fields named by a label of their own (LookResult). */
  const named = new Map<number, string[]>();
  const nameKept = (modal: number, sid: string) => {
    if (!named.has(modal)) named.set(modal, []);
    named.get(modal)!.push(sid);
  };
  /** Buttons the view names by their tooltip, which starts with the text they show: that text, by id. */
  const shown: Record<string, string> = {};
  const out = (modal: number, line: string) => {
    if (!lines.has(modal)) lines.set(modal, []);
    lines.get(modal)!.push(line);
  };
  /** Containers whose content is read as a whole (trees, grids, value-help lists). */
  const handled: Element[] = [];
  const inHandled = (el: Element) =>
    handled.some((h) => h !== el && h.contains(el));

  // Popups that have the x of a window in their title.
  const closable = new Set<number>();
  // Window titles.
  titles.set(
    0,
    prop(
      document.getElementById("cuaheader")?.getAttribute("data-ls") ?? "",
      1,
    ) || norm(document.title),
  );
  // A popup window is ct="PW" on ECC and ct="PW_standards" on S/4HANA 2025 (its title in the new header):
  // any ct that starts with PW, and any element that says it is a modal window.
  for (const el of Array.from(
    document.querySelectorAll("[ct^='PW'][data-ls],[data-ls*=\"Type:'GuiModalWindow'\"]"),
  )) {
    const i = info(el);
    if (!i.modal || !visible(el)) continue;
    const t = norm(
      (
        (document.getElementById(`${el.id}-ttltxt`) ??
          document.getElementById(`${el.id}-header-title-txt`) ??
          el.querySelector(".urPWTitleText,[role='heading']")) as HTMLElement | null
      )?.innerText,
    );
    if (t && !titles.has(i.modal)) titles.set(i.modal, t);
    const x = document.getElementById(`${el.id}-close`);
    if (x && visible(x)) closable.add(i.modal);
    // A popup with nothing the view lists (a text only) is still a window that blocks the screen.
    if (!lines.has(i.modal)) lines.set(i.modal, []);
  }

  /** A row selector cell (subct SC) shows a selected row with a "Sel" icon class, an unselected one with "UnSel". */
  const selectorOn = (sc: Element) => {
    const cls = `${sc.className} ${sc.firstElementChild?.className ?? ""}`;
    return !/UnSel/.test(cls) && /urSTRowSel|LbSelIcon|Sel2BgColor/.test(cls);
  };
  /**
   * Rows of a Lightspeed smart table (grid, tree, value-help list), merged
   * across its left/right segments, with the state of each row's selector
   * cell. Row 0 is the column header when the table has one; a tree without
   * header (SAP Easy Access) has its first node there.
   */
  const matrix = (root: Element) => {
    const box = root.getBoundingClientRect();
    const rows = new Map<
      number,
      { cells: Map<number, Element>; tr: Element; selector?: Element }
    >();
    const headed = !!root.querySelector("th[lsmatrixrowindex='0'],th[lsmatrixcolindex]");
    for (const td of Array.from(
      root.querySelectorAll("td[lsmatrixrowindex][lsmatrixcolindex]"),
    )) {
      const r = Number(td.getAttribute("lsmatrixrowindex"));
      if (r === 0 && headed) continue;
      const tr = td.closest("tr")!;
      if (!rows.has(r)) rows.set(r, { cells: new Map(), tr });
      if (td.getAttribute("subct") === "SC") {
        rows.get(r)!.selector = td;
        continue;
      }
      const c = Number(td.getAttribute("lsmatrixcolindex"));
      // The row's line is the one of its cells: a row selector can sit in a line of its own (a fixed column at the
      // left: S/4HANA's SPRO tree), and the line read for the node's items must be the one that holds them.
      if (!rows.get(r)!.cells.size) rows.get(r)!.tr = tr;
      rows.get(r)!.cells.set(c, td);
    }
    const heads = new Map<number, Element>();
    for (const th of Array.from(root.querySelectorAll("th[lsmatrixcolindex]")))
      heads.set(Number(th.getAttribute("lsmatrixcolindex")), th);
    return {
      box,
      rows: [...rows.entries()].filter(([, r]) => r.cells.size > 0).sort((a, b) => a[0] - b[0]),
      heads,
      /** The table has a row selector column: rows can be selected. */
      selectable: !!root.querySelector("td[subct='SC']"),
    };
  };
  const cellText = (td: Element) => {
    // A checkbox or radio button in a cell: its state, from its class (its hidden input says "on" whatever the state).
    const sel = td.querySelector("[ct^='C_'],[ct^='R_'],.lsCheckBox,[class*='lsRadioButton'],[class*='lsCheckBox']");
    if (sel) return checkedOf(sel) ? "X" : "";
    const inp = td.querySelector("input,textarea") as HTMLInputElement | null;
    // A password is never written out.
    if (inp) return inp.type === "password" ? (inp.value ? "***" : "") : norm(inp.value);
    const cb = td.querySelector("[data-ls*=\"Type:'GuiCheckBox'\"],[ct^='C']");
    if (cb && /lsCheckBox/.test((cb as HTMLElement).className))
      return checkedOf(cb) ? "X" : "";
    const t = shownText(td);
    if (t) return t;
    // An icon (status light, PO history): its tooltip.
    const icon = td.querySelector("img[title],img[alt],[title]");
    return (
      norm(td.getAttribute("title")) ||
      norm(icon?.getAttribute("title")) ||
      norm(icon?.getAttribute("alt"))
    );
  };
  const headTitle = (th: Element | undefined) =>
    th
      ? norm((th as HTMLElement).innerText) ||
        norm(th.getAttribute("title")) ||
        prop(th.getAttribute("data-ls") ?? "", 7)
      : "";

  for (const el of Array.from(document.querySelectorAll("[data-ls]"))) {
    const { ls, sid, type: ownType, modal } = info(el);
    if (!sid || !ownType) continue;
    // The value help dialog of S/4HANA 2025 types its OK and Cancel buttons as the dialog (GuiSearchHelp, SubType toolbar).
    const type = ownType === "GuiSearchHelp" && el.getAttribute("ct") === "B" ? "GuiButton" : ownType;
    const button = type === "GuiButton" || type === "GuiToggleButton" || type === "GuiDropDownButton";
    // A grid is read whole, except its own toolbar: those buttons are controls of their own.
    if (inHandled(el) && !(button && /\/tbar\/(?:[^/]|\/(?![a-z]))+$/.test(sid))) continue;
    if (sid.includes("sysInfoArea")) continue;
    // A toolbar too narrow for its buttons moves the last ones behind its ">>" button (lsToolbar--item-hidden).
    const overflow = button && !visible(el) && !!el.closest(".lsToolbar--item-hidden") && !!el.closest("[ct='T']") && visible(el.closest("[ct='T']")!);
    if (!visible(el) && !overflow) continue;
    const h = el as HTMLElement & { value?: string };
    const tip = norm(el.getAttribute("title"));
    switch (type) {
      case "GuiCTextField":
      case "GuiTextField":
      case "GuiPasswordField": {
        // S/4HANA 2025 draws a table cell as a text box that is not an input (<span role="textbox">) until it
        // is clicked: it is the field all the same, with its value as its text.
        const drawnAsText = el.tagName !== "INPUT" && el.tagName !== "TEXTAREA";
        if (drawnAsText && el.getAttribute("role") !== "textbox") break;
        let colTitle = "";
        if (/\/tbl(?:[^/]|\/(?![a-z]))+\/(?=[a-z])(?:[^/]|\/(?![a-z]))+\[\d+,\d+\]$/.test(sid)) {
          // A table-control cell (the input inside the cell).
          const tbl = el.closest("[data-ls*=\"Type:'GuiTableControl'\"]");
          if (tbl && !cellShown(el, tbl)) break;
          // S/4HANA 2025 gives a cell no tooltip: it is named by its column's title.
          if (tbl && !tip) {
            const c = el.closest("td[lsmatrixcolindex]")?.getAttribute("lsmatrixcolindex");
            const th = c ? Array.from(tbl.querySelectorAll("th[lsmatrixcolindex]")).find((x) => x.getAttribute("lsmatrixcolindex") === c) : undefined;
            colTitle = headTitle(th);
          }
        }
        const inTable = /\/tbl(?:[^/]|\/(?![a-z]))+\/(?=[a-z])(?:[^/]|\/(?![a-z]))+\[\d+,\d+\]$/.test(sid);
        const own = nameOf(el, sid) || (inTable ? (tip ? "" : colTitle) : besideName(el));
        if (own && !inTable) nameKept(modal, sid);
        const described = describedBy.get(el.id);
        const ro = fieldLocked(el);
        const lab = own || rowNamed(el, sid, tip, ro);
        // A password is never written out, whatever type SAP gives the field.
        const secret =
          type === "GuiPasswordField" ||
          (h as HTMLInputElement).type === "password";
        const val = secret ? (h.value ? "***" : "") : drawnAsText ? shownText(h) : norm(h.value ?? "");
        // A required entry: Web GUI marks the field or its label (aria-required, a --required class); SAP GUI draws a "?" in it.
        const lbl = labelEl.get(el.id);
        const required =
          !ro &&
          (el.getAttribute("aria-required") === "true" ||
            /--required\b|Required\b|urEdf2Req/.test(`${el.closest(".lsField")?.className ?? ""} ${el.className} ${lbl?.className ?? ""} ${lbl?.firstElementChild?.className ?? ""}`));
        // A value help: Web GUI binds F4 to the field itself (lsevents FieldHelpPress sends vkey/4; ECC and S/4HANA 2025,
        // read-only fields too). Its help icon only shows on hover or focus. Table-control and list cells ([col,row]) are
        // left unmarked, as in the SAP GUI view; vkey/40 and up are other keys.
        const ev = el.getAttribute("lsevents") ?? "";
        const help = ev.indexOf("FieldHelpPress");
        const f4 = !/\[\d+,\d+\]$/.test(sid) && help >= 0 && /^[^\]]*vkey\/4(?!\d)/.test(ev.slice(help));
        out(
          modal,
          `${sid}  field  ${lab || tip || norm(el.getAttribute("aria-label")) || norm(el.getAttribute("placeholder"))} = "${val}"${described && !secret ? ` ${described}` : ""}  (${ro ? "read-only" : "edit"})${required ? "  required" : ""}${f4 ? "  (f4)" : ""}${cursorTold && document.activeElement === el ? "  (cursor here)" : ""}`,
        );
        break;
      }
      case "GuiLabel": {
        const forId = unesc(/^\{1:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "");
        // A text in a cell of a table control scrolled out sideways is not on the screen.
        const tblL = el.closest("[data-ls*=\"Type:'GuiTableControl'\"]");
        if (tblL && !cellShown(el, tblL)) break;
        // A blank text with S/4HANA's placeholder in it ("Empty") shows nothing.
        if (h.matches(PLACEHOLDER)) break;
        const t = shownText(h) || prop(ls, 3);
        // A label whose field is on screen is shown on the field's line. A text SAP writes right of a button is no
        // button's name and no field's: it keeps a line (VL03N: the ship-to party's name and address after "Address").
        const target = forId ? document.getElementById(forId) : null;
        const besideButton =
          !!target && info(target).type === "GuiButton" && !/\/lbl(?:[^/]|\/(?![a-z]))+$/.test(sid) && el.getBoundingClientRect().left >= target.getBoundingClientRect().right - 1;
        if (
          target &&
          visible(target) &&
          info(target).type &&
          info(target).type !== "GuiLabel" &&
          !besideButton
        )
          break;
        const pm = popupMessage.get(modal);
        if (pm && /\/usr\/txtMESSTXT\d+$/.test(sid)) {
          if (sid === pm.first)
            out(modal, `${sid}  label  ${pm.type ? `${pm.type}: ` : ""}${pm.text}${pm.type === "A" ? "  (termination message: SAP ends the transaction when it is confirmed, and unsaved input is lost)" : ""}`);
          break;
        }
        if (t) out(modal, `${sid}  label  ${t}`);
        // A label that is an icon (the operator of a selection criterion, a status light): its tooltip says what it shows.
        else if (tip || prop(ls, 0)) out(modal, `${sid}  label  icon "${tip || prop(ls, 0)}"`);
        break;
      }
      case "GuiCheckBox":
      case "GuiRadioButton": {
        if (el.tagName === "INPUT") break;
        const tbl = el.closest("[data-ls*=\"Type:'GuiTableControl'\"]");
        if (tbl && !cellShown(el, tbl)) break;
        const t = prop(ls, 4) || norm(h.innerText) || prop(ls, 5) || tip;
        out(
          modal,
          `${sid}  ${type === "GuiCheckBox" ? "checkbox" : "radio"}  [${checkedOf(el) ? "x" : " "}] ${t}${selectorLocked(el) ? "  (read-only)" : ""}`,
        );
        break;
      }
      case "GuiComboBox": {
        // An input, or in a table control of S/4HANA a text box span (ct CB) that holds the SID and the value
        // in its lsdata (MIRO's Tax Code, cmbDRSEG-MWSKZ): it was skipped, so the column never showed.
        const spanCombo = el.tagName === "SPAN" && el.getAttribute("ct") === "CB" && el.getAttribute("role") === "textbox";
        if (el.tagName !== "INPUT" && !spanCombo) break;
        // A dropdown cell of a table control scrolled out sideways is not on the screen.
        const tblC = el.closest("[data-ls*=\"Type:'GuiTableControl'\"]");
        if (tblC && !cellShown(el, tblC)) break;
        const lab = nameOf(el, sid) || rowNamed(el, sid, tip, fieldLocked(el)) || tip;
        if (nameOf(el, sid)) nameKept(modal, sid);
        // S/4HANA 2025 keeps the field name in key 3 (VBAK-LIFSKSAPMV45A), not the selected key.
        const k3 = prop(ls, 3);
        // S/4HANA 2025: key 3 names the field (VBAK-LIFSKSAPMV45A), key 4 holds
        // the selected key, the input shows the text, and the list box is the
        // element named by aria-controls.
        // Key 3 may also be the list box's own id (PA_LANGURSICFTREE_ei, /SAPMP/SCOPESAPLMEGUI): the input controls it.
        const s4 = /^[A-Z0-9_/]+-[A-Z0-9_]+/.test(k3) || (!!k3 && h.getAttribute("aria-controls") === k3);
        const lb = document.getElementById(
          s4 ? (h.getAttribute("aria-controls") ?? "") : prop(ls, 2),
        );
        const ro = fieldLocked(el);
        const opts: string[] = [];
        // The input shows the entry chosen now; lsdata holds what the server drew last.
        const shown = norm(spanCombo ? h.innerText : (h.value ?? ""));
        // The entry SAP drew: its key (S/4HANA key 4, ECC key 3) and its text (S/4HANA key 5, ECC key 4).
        let key = s4 ? norm(prop(ls, 4)) : k3;
        const drawn = norm(prop(ls, s4 ? 5 : 4));
        let text = s4 ? shown : shown || prop(ls, 4);
        const items = Array.from(
          lb?.querySelectorAll("[ct='LIB_I'],[data-itemkey]") ?? [],
        ).map((it) => {
          const ils = it.getAttribute("data-ls") ?? "";
          return {
            k: it.getAttribute("data-itemkey") ?? (prop(ils, 3) || prop(ils, 1)),
            v:
              prop(ils, 4) ||
              norm(it.getAttribute("data-itemvalue2")) ||
              norm((it as HTMLElement).innerText),
            sel: it.getAttribute("aria-selected") === "true",
          };
        });
        // Entries may share a text (VF01 on S/4HANA: G2 and JGL are both "Credit Memo"): an entry is
        // known by its key, never by the first or last entry with the text the input shows.
        const own = items.find((e) => e.k === key);
        // Chosen by this server in the page and not sent yet (lists.ts chooseEntry marks it): that
        // entry, while SAP has not drawn the dropdown again and the input still shows its text.
        const mark = h.getAttribute("data-sapui-chosen");
        const marked =
          mark !== null &&
          h.getAttribute("data-sapui-drawn") === ls &&
          h.getAttribute("data-sapui-text") === shown
            ? items.find((e) => e.k === mark)
            : undefined;
        if (marked) {
          key = marked.k;
          // S/4HANA shows the chosen entry as key and text ("JGL Credit Memo"): the key is said once.
          text = shown === `${marked.k} ${marked.v}` ? marked.v : shown;
        } else if (
          shown &&
          shown !== drawn &&
          !(own && own.v === shown)
        ) {
          // Chosen in the page and not sent yet: the entry the input shows, when its text names one
          // (S/4HANA shows a chosen entry as key and text: "JGL Credit Memo").
          const hits = items.filter((e) => e.v === shown || `${e.k} ${e.v}` === shown);
          const pick =
            hits.length === 1
              ? hits[0]
              : hits.filter((e) => e.sel).length === 1
                ? hits.find((e) => e.sel)
                : undefined;
          if (pick) {
            key = pick.k;
            text = pick.v;
          } else if (hits.length > 1) {
            key = "";
            text = `${shown} (one of ${hits.map((e) => e.k).join(", ")}, which share this text; not sent yet: choose by key)`;
          }
        }
        // A read-only dropdown (display transactions) cannot change: its entries add only tokens.
        if (!ro) for (const e of items) if (e.k || e.v) opts.push(`${e.k}:${e.v}`);
        out(
          modal,
          `${sid}  dropdown  ${lab} = "${key}" ${text}  (${ro ? "read-only" : "edit"})${opts.length ? `  ${opts.length} options: ${opts.slice(0, 30).join(", ")}${opts.length > 30 ? ", ..." : ""}` : ""}`,
        );
        break;
      }
      case "GuiButton":
      case "GuiToggleButton":
      case "GuiDropDownButton": {
        // The Menu and System buttons of the toolbar have no scripting id (the menu bar line stands for them).
        if (sid.endsWith("/") || /\/\[\d+\]$/.test(sid)) break;
        // A button in a cell of a table control (SE16N's Option and More, FB50's Status): on the screen only when
        // its column is, and named, when it shows an icon only, by the icon's tooltip. With no name of its own it
        // is marked with its column's title: the title says what the column holds, not what the button does,
        // so the guard judges such a button as unknown (assess.ts, ICON_CELL).
        const tblB = /\/tbl(?:[^/]|\/(?![a-z]))+\/(?=[a-z])(?:[^/]|\/(?![a-z]))+\[\d+,\d+\]$/.test(sid) ? el.closest("[data-ls*=\"Type:'GuiTableControl'\"]") : null;
        if (tblB && !cellShown(el, tblB)) break;
        let t = norm(h.innerText) || prop(ls, 4) || prop(ls, 0);
        if (!t && !tip && tblB) {
          const c = el.closest("td[lsmatrixcolindex]")?.getAttribute("lsmatrixcolindex");
          const th = c ? Array.from(tblB.querySelectorAll("th[lsmatrixcolindex]")).find((x) => x.getAttribute("lsmatrixcolindex") === c) : undefined;
          t = norm(el.querySelector("img[title]")?.getAttribute("title"));
          const col = headTitle(th);
          if (!t && col) t = `(icon only; column "${col}")`;
        }
        if (!t && !tip) break;
        // "Back" with tooltip "Back (F3)": one name, with its key.
        const name = tip && (!t || tip.startsWith(t)) ? tip : t;
        // "Hold" with tooltip "Hold Document (F5)": the text it shows, for the compact view (`Hold: Hold Document (F5)`).
        if (t && name === tip && tip !== t) shown[sid] = t;
        // A button SAP shows greyed out takes no click (the role details of a partner that has no role to show).
        const grey = /--disabled\b|Dsbl\b/.test(typeof h.className === "string" ? h.className : "") || el.getAttribute("aria-disabled") === "true";
        out(
          modal,
          `${sid}  button  ${name}${t && tip && !tip.startsWith(t) ? `  (${tip})` : ""}${overflow ? '  (behind ">>")' : ""}${grey ? "  (greyed out: SAP does not offer it now)" : ""}`,
        );
        break;
      }
      case "GuiTab": {
        // A tab that shows an icon only is named by its tooltip.
        const t = norm(prop(ls, 2)) || norm(h.innerText) || tip || norm(el.querySelector("img[title],[title]")?.getAttribute("title"));
        const sel =
          /Sel\b|ItemSel|--selected/.test(h.className) ||
          el.getAttribute("aria-selected") === "true" ||
          // S/4HANA 2025: the selection sits on the tab's inner title element.
          !!el.querySelector("[aria-selected='true']");
        out(modal, `${sid}  tab  ${t}${sel ? " (selected)" : ""}`);
        break;
      }
      case "GuiBox": {
        const t = prop(ls, 1);
        if (t) out(modal, `${sid}  group  ${t}`);
        break;
      }
      case "GuiOKCodeField":
        out(modal, `${sid}  command-field`);
        break;
      case "GuiTextEdit": {
        // Web GUI keeps the whole text in the page (SE38's source: some 1,250 lines), so every line can be read.
        const raw = (h as HTMLTextAreaElement).value ?? h.innerText ?? "";
        const ro = (h as HTMLTextAreaElement).readOnly === true || el.getAttribute("aria-readonly") === "true" || /--readonly\b|Ro\b/.test(typeof h.className === "string" ? h.className : "");
        const state = ro ? "  (read-only)" : "";
        if ((h as HTMLInputElement).type === "password") {
          out(modal, `${sid}  text-editor  "***"${state}`);
          break;
        }
        // Its lines as the editor shows them: indents kept, blanks at the end of a line and at the end of the text gone.
        const all = raw.split(/\r\n?|\n/).map((x) => x.replace(/[\t\u00a0]/g, " ").replace(/\s+$/, ""));
        while (all.length && !all[all.length - 1]) all.pop();
        const quoted = all.map((x) => norm(x)).join("\\n");
        // A short text (a note) on one line, "\n" between its lines (a backslash and an n).
        if (quoted.length <= 2000) {
          out(modal, `${sid}  text-editor  "${quoted}"${state}`);
          break;
        }
        // A long one (a program's source): its line count, then each line under it, numbered from 1 as the
        // editor's gutter numbers them. The lines are indented: none of them is a control line of the view.
        const MAX_LINES = 3000;
        out(modal, `${sid}  text-editor  ${all.length} lines${state}`);
        all.slice(0, MAX_LINES).forEach((x, i) => out(modal, `  line ${i + 1}: ${x.slice(0, 255)}`));
        if (all.length > MAX_LINES) out(modal, `  ... ${all.length - MAX_LINES} more lines: the view reads the first ${MAX_LINES} only`);
        break;
      }
      case "GuiHtmlViewer":
        out(modal, `${sid}  html-viewer`);
        break;
      case "GuiTableControl": {
        const cols =
          /ColumnIds:\[([^\]]*)\]/
            .exec(ls)?.[1]
            ?.split(",")
            .map((x) => unesc(x.replace(/^'|'$/g, ""))) ?? [];
        const byName = new Map<string, string>();
        // The columns whose header is in the table's box: on the screen, whether their cells show a value or
        // not (a column of blank texts, of icon buttons). The others are scrolled out sideways.
        const onScreen: number[] = [];
        for (const th of Array.from(
          el.querySelectorAll("th[data-ls*='GuiTableColumn']"),
        )) {
          const name = /\/col((?:[^/]|\/(?![a-z]))+)$/.exec(info(th).sid)?.[1];
          if (name)
            byName.set(
              name,
              headTitle(th) || prop(th.getAttribute("data-ls") ?? "", 7),
            );
          const at = name ? cols.indexOf(name) : -1;
          if (at >= 0 && visible(th) && inView(th, shownIn(th, el)) && !onScreen.includes(at)) onScreen.push(at);
        }
        onScreen.sort((a, b) => a - b);
        // "0-12" or "0-2,20-30" (fixed columns, then the part scrolled to).
        const ranges: string[] = [];
        for (let i = 0; i < onScreen.length; i++) {
          let j = i;
          while (j + 1 < onScreen.length && onScreen[j + 1] === (onScreen[j] ?? 0) + 1) j++;
          ranges.push(i === j ? `${onScreen[i]}` : `${onScreen[i]}-${onScreen[j]}`);
          i = j;
        }
        const s = scrollInfo(el.id);
        // The table's title sits in a title row above the column headers.
        const capEl = el.querySelector(".urST3Tit [ct='CP']");
        const cap = capEl
          ? prop(capEl.getAttribute("data-ls") ?? "", 1) ||
            norm((capEl as HTMLElement).innerText)
          : "";
        // Row selectors (the column of buttons at the left): which rows are selected, numbered in the whole table
        // as its rows are (the screen row plus where the table is scrolled to).
        const tbox = el.getBoundingClientRect();
        const selectors = Array.from(el.querySelectorAll("td[subct='SC'][lsmatrixrowindex]")).filter(
          (td) => Number(td.getAttribute("lsmatrixrowindex")) > 0 && inView(td, tbox),
        );
        const picked = selectors
          .filter(selectorOn)
          .map((td) => Number(td.getAttribute("lsmatrixrowindex")) - 1 + (Number.isNaN(s.first) ? 0 : s.first))
          .sort((a, b) => a - b);
        const how = /[{,]10:'(MULTI|SINGLE)'/.exec(ls)?.[1];
        // No selector column at all, and rows drawn (SAP-159: the IMG activity popup, OBYC's TKEYS): said up front, as
        // select on such a table fails (view/compact.ts NO_SELECTOR_MARK).
        const selection = selectors.length
          ? `; rows can be selected${how === "SINGLE" ? " (one at a time)" : ""}${picked.length ? `; selected rows ${picked.join(",")}` : ""}`
          : !el.querySelector("td[subct='SC'][lsmatrixrowindex]") && el.querySelector("td[data-ls*=\"Type:'SAPTABLECSCELL'\"]")
            ? "; no row selector"
            : "";
        out(
          modal,
          `${sid}  table  rows ${Number.isNaN(s.total) ? "?" : s.total} (visible ${Number.isNaN(s.visible) ? "?" : s.visible}${s.first ? `, first ${s.first}` : ""})${cap ? ` "${cap}"` : ""}${selection}${ranges.length ? `; columns on screen: ${ranges.join(",")}` : ""}; columns: ${cols.map((c) => byName.get(c) ?? "").join(" | ")}`,
        );
        // Cells come after, as their own controls (inputs, checkboxes; display cells here).
        for (const td of Array.from(
          el.querySelectorAll("td[data-ls*=\"Type:'SAPTABLECSCELL'\"]"),
        )) {
          const ci = info(td);
          // A cell that holds a control of its own (an input, a checkbox, the text box of S/4HANA 2025) is listed as that control.
          if (
            td.querySelector("input,[data-ls*='GuiCheckBox'],[role='textbox'][data-ls*='SID:']") ||
            !inView(td, shownIn(td, el))
          )
            continue;
          const t = shownText(td);
          if (t)
            out(
              ci.modal,
              `${ci.sid}  field  ${byName.get(ci.sid.replace(/.*\/(?=[a-z])[a-z]+((?:[^/[]|\/(?![a-z]))+)\[\d+,\d+\]$/, "$1")) ?? ""} = "${t}"  (read-only)`,
            );
        }
        break;
      }
      case "GuiGridView":
      case "GuiValueHelpResult":
      case "GuiSearchHelpResult": {
        handled.push(el);
        const colIds = (/ColumnI[dD]s:\[([^\]]*)\]/.exec(ls)?.[1] ?? "")
          .split(",")
          .filter(Boolean)
          .map((x) => unesc(x.replace(/^'|'$/g, "")));
        const m = matrix(el);
        const inRows = [
          ...new Set(m.rows.flatMap(([, r]) => [...r.cells.keys()])),
        ].sort((a, b) => a - b);
        // A grid without rows still has its columns: its header names them.
        const colIdx = inRows.length ? inRows : [...m.heads.keys()].sort((a, b) => a - b);
        const names = colIdx.map((c, i) => {
          const th = m.heads.get(c);
          const name =
            /\/col((?:[^/]|\/(?![a-z]))+)$/.exec(th ? info(th).sid : "")?.[1] ??
            colIds[i] ??
            String(c);
          return `${name}=${headTitle(th)}`;
        });
        const s = scrollInfo(el.id);
        // The rows SAP drew in the grid's box, also those above or below the page's view: a grid with no
        // scrollbar of its own holds all its rows, and the page scrolls them (FD10N's 18 rows, 14 in view,
        // read "no rows 14 to 17": bench FIN-03, S/4HANA Web GUI, 2026-12-06).
        const inBox = (tr: Element) => {
          const r = tr.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.bottom > m.box.top + 2 && r.top < m.box.bottom - 2 && r.right > m.box.left + 2 && r.left < m.box.right - 2;
        };
        const shown = m.rows.filter(([, r]) => inBox(r.tr));
        const total = Number.isNaN(s.total) ? m.rows.length : s.total;
        const idOfCol = (c: number, i: number) => /\/col((?:[^/]|\/(?![a-z]))+)$/.exec(m.heads.get(c) ? info(m.heads.get(c)!).sid : "")?.[1] ?? colIds[i] ?? String(c);
        // A title above the column headers (the two lists of "Change Layout").
        const capEl = el.querySelector(".urST3Tit [ct='CP']");
        const cap = capEl ? prop(capEl.getAttribute("data-ls") ?? "", 1) || norm((capEl as HTMLElement).innerText) : "";
        // What the column headers show besides their title: selected (for the toolbar's sort, total, filter), and
        // the icon of a sort, a total or a filter. The icon's file name says which: head + a|d|o (sorted
        // ascending, descending, not) + t|o (totalled or not) + f|o (filtered or not), measured on ECC.
        const picked: string[] = [];
        const marks: string[] = [];
        colIdx.forEach((c, i) => {
          const th = m.heads.get(c);
          if (!th) return;
          const id = idOfCol(c, i);
          if (/\burST3HSel\b/.test(typeof th.className === "string" ? th.className : "")) picked.push(id);
          const icon = /\/head([ado])([a-z])([a-z])\.[a-z]+$/.exec(th.querySelector("img[id$='-HCICO']")?.getAttribute("src") ?? "");
          if (!icon) return;
          const what = [icon[1] === "a" ? "sorted ascending" : icon[1] === "d" ? "sorted descending" : "", icon[2] === "t" ? "totalled" : "", icon[3] === "f" ? "filtered" : ""].filter(Boolean);
          if (what.length) marks.push(`${id} ${what.join(" and ")}`);
        });
        // Cells that take input (an editable ALV): by column, and in which of the rows shown.
        const open = (td: Element | undefined) => {
          if (!td) return false;
          // A checkbox or a radio button in a cell is clicked, not typed into.
          if (td.querySelector("[ct^='C_'],[ct^='R_'],[class*='lsCheckBox'],[class*='lsRadioButton'],input[type=checkbox],input[type=radio]")) return false;
          if (/^\{2:'EDIT'/.test(td.getAttribute("data-ls") ?? "")) return true;
          const inp = td.querySelector("input:not([type=hidden]),textarea") as HTMLInputElement | null;
          return !!inp && !inp.readOnly && !inp.disabled && !/lsField--(readonly|disabled)\b/.test(inp.closest(".lsField")?.className ?? "");
        };
        const rowsShown = shown.slice(0, limits.grid);
        // A row of totals or subtotals is no row of data: SAP marks the summed cell (MARKTOTALS), and draws the
        // whole row in the totals colour. The colour in some cells only is a coloured column (SE16N draws
        // every amount and quantity column in it), so it says nothing about the row.
        const totalColour = (td: Element) => /[{,]\d+:'COL_TOTAL/.test(td.getAttribute("data-ls") ?? "") || /\burColorTotal/.test(typeof td.className === "string" ? td.className : "");
        const totals = (row: { cells: Map<number, Element> }) => {
          const cells = colIdx.map((c) => row.cells.get(c)).filter((td): td is Element => !!td);
          return cells.some((td) => /[{,]\d+:'MARK\w*TOTALS'/.test(td.getAttribute("data-ls") ?? "")) || (cells.length > 1 && cells.every(totalColour));
        };
        const dataRows = rowsShown.filter(([, row]) => !totals(row)).length;
        const editable: string[] = [];
        colIdx.forEach((c, i) => {
          const rows = rowsShown.filter(([, row]) => open(row.cells.get(c))).map(([r]) => r - 1);
          if (!rows.length) return;
          editable.push(rows.length === dataRows ? idOfCol(c, i) : `${idOfCol(c, i)} (rows ${rows.slice(0, 8).join(",")}${rows.length > 8 ? ",..." : ""})`);
        });
        // Grid columns drawn that are not the first ones (scrolled sideways, fixed key columns): their places from 0,
        // as a table's, so that a cell Web GUI sends by its place is not read as another column (observe.ts gridColumns).
        // From the cells of its rows only: a grid without rows has no cell to click.
        const at: string[] = [];
        if (inRows.length && (colIdx[0] ?? 0) >= 1 && colIdx.some((c, i) => c !== i + 1))
          for (let i = 0; i < colIdx.length; i++) {
            let j = i;
            while (j + 1 < colIdx.length && colIdx[j + 1] === (colIdx[j] ?? 0) + 1) j++;
            at.push(i === j ? `${(colIdx[i] ?? 0) - 1}` : `${(colIdx[i] ?? 0) - 1}-${(colIdx[j] ?? 0) - 1}`);
            i = j;
          }
        const state = `${picked.length ? `; selected columns: ${picked.join(", ")}` : ""}${marks.length ? `; ${marks.join(", ")}` : ""}${
          editable.length ? `; cells that take input ("set" with "row" and "col"): ${editable.join(", ")}` : ""
        }${at.length ? `; columns on screen: ${at.join(",")}` : ""}`;
        out(
          modal,
          `${sid}  grid  ${total} rows${cap ? ` "${cap}"` : ""}${total === 0 ? " (the list is empty: SAP found no data for it)" : ""}${m.selectable ? "; rows can be selected" : ""}${state}; columns: ${names.join(" | ")}`,
        );
        for (const [r, row] of rowsShown)
          out(
            modal,
            `  row ${r - 1}${row.selector && selectorOn(row.selector) ? " (selected)" : ""}${totals(row) ? " (total)" : ""}: ${colIdx.map((c) => (row.cells.get(c) ? cellText(row.cells.get(c)!) : "")).join(" | ")}`,
          );
        const first = shown[0]?.[0] ?? 1;
        const rest = total - Math.min(shown.length, limits.grid);
        if (rest > 0)
          out(
            modal,
            shown.length
              ? `  ... ${rest} more rows (shown: ${first - 1} to ${first - 2 + Math.min(shown.length, limits.grid)}; scroll for the others)`
              : `  ... ${rest} rows, none drawn yet`,
          );
        break;
      }
      case "GuiTree": {
        handled.push(el);
        const m = matrix(el);
        // Node keys in display order (rows without a drag-and-drop key take theirs from here).
        const keyOf = new Map<number, string>();
        const idx = /nodeindexes:\[(.*?)\]\]/.exec(ls)?.[1] ?? "";
        let k = 0;
        for (const x of execAll(idx, /\['((?:[^'\\]|\\.)*)',/g))
          keyOf.set(k++, norm(unesc(x[1] ?? "")));
        // The row selector's column (S/4HANA's SPRO: "Column for row selection") holds no value of a node.
        const valueHeads = [...m.heads.entries()].filter(([, th]) => !/SELECTIONCOLUMN/.test(th.getAttribute("data-ls") ?? th.getAttribute("lsdata") ?? ""));
        const heads = valueHeads
          .sort((a, b) => a[0] - b[0])
          .map(([, th]) => headTitle(th))
          .filter(Boolean);
        const nodes: string[] = [];
        // Icons of a node that are links (documentation and activity in the IMG): its items, by name.
        const itemsOf: { name: string; title: string }[][] = [];
        // A tree with columns (MMBE): one value per column, empty ones kept, so each value stays under its title.
        const columns = heads.length > 1 ? Math.max(...valueHeads.map(([c]) => c)) : -1;
        // The first line shown, by its index (iidx): the tree scrolls in the page, with no round trip, and its
        // scrollbar's lsdata keeps the line SAP drew first (bench 2026-12-12: SE80 and SM59 read "first 0" after a scroll).
        let firstShown = Infinity;
        let lastShown = -1;
        // Whether any node's state could be read: when none could, the view says so instead of showing every node as a leaf.
        let stateKnown = false;
        for (const [, row] of m.rows) {
          if (!inView(row.tr, m.box)) continue;
          const key =
            norm((row.tr.getAttribute("dddata") ?? "").split("#")[0]) ||
            (keyOf.get(Number(row.tr.getAttribute("iidx"))) ?? "");
          const cells = [...row.cells.entries()].sort((a, b) => a[0] - b[0]);
          const hier =
            cells.find(([, td]) => td.getAttribute("subct") === "HIC")?.[1] ??
            cells[0]?.[1];
          const depth = Number(hier?.getAttribute("lv") ?? 0);
          const st = nodeState(hier && hier.getAttribute("subct") === "HIC" ? hier : undefined);
          if (st !== "?") stateKnown = true;
          const state = st === "-" ? "[-] " : st === "+" ? "[+] " : "";
          let text: string;
          if (columns >= 0) {
            const vals: string[] = [];
            for (let c = Math.min(...valueHeads.map(([i]) => i)); c <= columns; c++) vals.push(row.cells.get(c) ? shownText(row.cells.get(c) as Element) : "");
            while (vals.length > 1 && !vals[vals.length - 1]) vals.pop();
            text = vals.join(" | ");
          } else
            text = [
              ...new Set(
                cells
                  .map(([, td]) => shownText(td))
                  .filter(Boolean),
              ),
            ].join(" | ");
          // Web GUI keeps empty placeholder rows below the last node: not nodes.
          if (!key && !text.replace(/[ |]/g, "")) continue;
          // The node that was clicked last: Web GUI marks its hierarchy cell (urST4Sel2).
          const picked = /\burST\d+Sel\d*\b/.test(typeof hier?.className === "string" ? hier.className : "");
          itemsOf.push(
            [...row.cells.values()]
              .flatMap((td) => Array.from(td.querySelectorAll("a[ct='LN']")))
              // An icon without a tooltip is a spacer (it keeps the texts aligned): no item.
              .filter((x) => !norm((x as HTMLElement).innerText) && /#[^#]+#i$/.test(x.id) && norm(x.getAttribute("title")))
              .map((x) => ({ name: x.id.split("#").slice(-2)[0] ?? "", title: norm(x.getAttribute("title")) })),
          );
          nodes.push(`  ${"  ".repeat(depth)}${state}${text}${picked ? " (selected)" : ""}  {node ${key}}`);
          const at = Number(row.tr.getAttribute("iidx") ?? NaN);
          if (at >= 0 && at < firstShown) firstShown = at;
          if (at >= 0 && at > lastShown) lastShown = at;
        }
        // Each node names its items by what SAP says they do (their tooltips): "[items 1=IMG activity documentation,
        // 2=IMG - Activity]". A bare "2" that pointed at a legend in the tree's line was not read as the activity (Codex, SPRO).
        itemsOf.forEach((items, i) => {
          if (!items.length) return;
          const said = items.map((it) => `${it.name}=${it.title}`).join(", ");
          nodes[i] = (nodes[i] ?? "").replace(/ {2}\{node ([^}]*)\}$/, ` [items ${said}]  {node $1}`);
        });
        // A path walks down to the node and clicks its item in one call (Opus, SPRO: one expand per turn, never "path").
        const itemsNote = itemsOf.some((x) => x.length) ? `; "tree" with "node" and "col":"<item>" clicks a node's item; "path":["<text>","<text>"] walks down from the top, and with "col":"<item>" clicks that node's item, in one call` : "";
        out(
          modal,
          `${sid}  tree  ${nodes.length} nodes shown${(() => {
            // A tree longer than its frame: the scrollbar counts its lines. The nodes listed are the ones on screen.
            const sc = scrollInfo(el.id);
            // Without a scrollbar that counts its lines, the nodes the tree indexes (nodeindexes) count them.
            if (Number.isNaN(sc.total) && keyOf.size > nodes.length) sc.total = keyOf.size;
            const first = Number.isFinite(firstShown) ? firstShown : sc.first;
            return !Number.isNaN(sc.total) && sc.total > nodes.length
              ? ` of ${sc.total} (rows ${first} to ${lastShown >= first ? lastShown : first + nodes.length - 1} on screen; scroll for the others; an action on any node scrolls to it)`
              : "";
          })()}${itemsNote}${heads.length ? `; columns: ${heads.join(" | ")}` : ""}${
            nodes.length && !stateKnown ? `; which nodes have children cannot be read on this page (no [+]/[-]): "how":"expand" clicks a node's expander` : ""
          }`,
        );
        for (const n of nodes.slice(0, limits.tree)) out(modal, n);
        break;
      }
      case "ABAPLIST": {
        // A classic list: its cells follow, named by column and row like SAP GUI's (lbl[col,row]).
        const sc = scrollInfo(el.id);
        // The lines above the part that scrolls (titles, column heads) stay: the screen shows them and `visible` more.
        let lastLine = -1;
        for (const c of Array.from(el.querySelectorAll("[data-ls*='SID:']"))) {
          const m = /\/usr\/[a-z]+\[\d+,(\d+)\]/.exec(c.getAttribute("data-ls") ?? "");
          if (m) lastLine = Math.max(lastLine, Number(m[1]));
        }
        const fixed = Number.isNaN(sc.visible) ? 0 : Math.max(0, lastLine + 1 - sc.visible);
        out(
          modal,
          `${sid}  list  ${Number.isNaN(sc.total) ? "all rows shown" : `${sc.total} rows (visible ${Number.isNaN(sc.visible) ? "?" : sc.visible}${sc.first ? `, first ${sc.first}` : ""}${fixed ? `, below ${fixed} title rows` : ""}; scroll for the others)`}`,
        );
        break;
      }
      case "ABAPLISTTEXT": {
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
          const i = el as HTMLInputElement;
          const val = i.type === "password" ? (i.value ? "***" : "") : norm(i.value);
          out(
            modal,
            `${sid}  field  ${tip} = "${val}"  (${i.readOnly || i.disabled ? "read-only" : "edit"})`,
          );
          break;
        }
        const t = norm(h.innerText);
        if (t) out(modal, `${sid}  label  ${t}`);
        break;
      }
      case "ABAPLISTIMAGE": {
        // An icon in a list (a status light, a ledger): its tooltip says what it shows.
        const t = tip || norm(el.querySelector("img")?.getAttribute("alt")) || norm(el.querySelector("img")?.getAttribute("title"));
        if (t) out(modal, `${sid}  label  icon "${t}"`);
        break;
      }
      case "ABAPLISTCHECKBOX": {
        out(modal, `${sid}  checkbox  [${checkedOf(el) ? "x" : " "}] ${tip}`);
        break;
      }
      case "GuiSearchHelpPage": {
        // The restrictions of a value help: a panel that opens and closes with the arrow left of its title.
        const t = prop(ls, 8);
        const stack = el.closest("table[ct='PST']");
        const toggle = stack ? document.getElementById(`${stack.id}-tgl`) : null;
        const closed = !!toggle && /TglIconCol\b/.test(toggle.className);
        const chosen = !!stack && prop(stack.getAttribute("data-ls") ?? "", 8) === el.id;
        // The other search helps of the field are behind the button at the right of the title: said once, with the way to them.
        const others = stack ? stack.querySelectorAll("div[ct='P']").length : 0;
        if (t)
          out(
            modal,
            `${sid}  tab  ${t}${closed ? '  (closed: "select" opens it and shows its fields)' : chosen ? " (selected)" : ""}${others > 1 ? `  (1 of ${others} search helps: "combo" on this id lists them, with "key" chooses one)` : ""}`,
          );
        break;
      }
      case "GuiSearchHelpPageItem": {
        // A restriction field of a value help. Its label names it by DOM id (attribute f), with no scripting id.
        if (el.tagName !== "INPUT") break;
        const lab = Array.from(document.querySelectorAll("label[ct='L'][f]")).find((l) => l.getAttribute("f") === el.id);
        const ro = fieldLocked(el);
        out(modal, `${sid}  field  ${norm((lab as HTMLElement | undefined)?.innerText) || tip} = "${norm(h.value ?? "")}"  (${ro ? "read-only" : "edit"})`);
        break;
      }
      case "GuiSearchHelpHeaderItem": {
        // A filter of the value help dialog of S/4HANA 2025: a token field, named in its lsdata (LabelledBy).
        // Its frame carries the same id: the innermost element is the field.
        if (el.querySelector("[data-ls*=\"Type:'GuiSearchHelpHeaderItem'\"]")) break;
        // While the dialog draws, a filter can be in the page twice: it is listed once.
        if (lines.get(modal)?.some((l) => l.startsWith(`${sid}  `))) break;
        // While it holds a value as a token it has no input: the token is its value.
        const inp = el.querySelector("input") as HTMLInputElement | null;
        const lab = unesc(/LabelledBy:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "") || tip;
        const tokens = Array.from(el.querySelectorAll("[ct='TOKEN']")).map((t) => norm((t as HTMLElement).innerText)).filter(Boolean);
        const val = [...tokens, norm(inp?.value)].filter(Boolean).join(", ");
        out(modal, `${sid}  field  ${lab} = "${val}"  (${fieldLocked(inp ?? el) ? "read-only" : "edit"})`);
        break;
      }
      case "GuiCalendar": {
        // The calendar of a date's value help: the date it holds is in its own field, which can be typed into.
        const date = el.querySelector("input[ct='I']") as HTMLInputElement | null;
        if (!date || !visible(date)) break;
        const format = prop(date.getAttribute("data-ls") ?? date.getAttribute("lsdata") ?? "", 9);
        out(modal, `${sid}  field  Date = "${norm(date.value)}"  (edit)  calendar${format ? ` (${format})` : ""}: "set" the date here, then Continue copies it to the field`);
        break;
      }
      default:
        break;
    }
  }

  // Texts of value-help popups outside their list ("291 Entries found").
  for (const area of Array.from(
    document.querySelectorAll("[ct='SL'][data-ls*=\"Type:'GuiSearchHelp'\"]"),
  )) {
    const { sid, modal } = info(area);
    for (const tv of Array.from(area.querySelectorAll("[ct='TV']"))) {
      const t = norm((tv as HTMLElement).innerText);
      if (t && visible(tv) && !inHandled(tv)) out(modal, `${sid}  label  ${t}`);
    }
  }
  // A popup without a button of its own (the error log of an editable grid, a docked list) closes with the x
  // in its title only: that x is its one button. Popups with buttons are closed by those.
  for (const k of closable) {
    const own = lines.get(k);
    if (own && !own.some((l) => / {2}button {2}/.test(l))) own.push(`wnd[${k}]/close  button  Close  (the x in the title of this window: it has no other button)`);
  }
  // Status bar of the main window, with its message type.
  const msg = document.getElementById("wnd[0]/sbar_msg");
  if (msg) {
    const mls = msg.getAttribute("data-ls") ?? "";
    const text = prop(mls, 0) || norm((msg as HTMLElement).innerText);
    const kind = prop(mls, 1).toUpperCase();
    const mt =
      (
        {
          ERROR: "E",
          WARNING: "W",
          SUCCESS: "S",
          OK: "S",
          INFO: "I",
          INFORMATION: "I",
          ABORT: "A",
          STOP: "A",
        } as Record<string, string>
      )[kind] ?? "";
    if (text && kind !== "LOADING")
      out(0, `wnd[0]/sbar  status  ${mt ? `${mt}: ` : ""}${text}`);
  }
  // Menu bar: Web GUI keeps it as an HTML template behind the Menu button.
  let mbarShown = false;
  for (const x of Array.from(document.querySelectorAll(".lsMnu--root xmp"))) {
    const src = x.textContent ?? "";
    if (
      !src.includes("SID:'wnd[0]/mbar'") &&
      !src.includes('"SID":"wnd[0]/mbar"')
    )
      continue;
    const names: string[] = [];
    for (const m of execAll(
      src,
      /lsdata="\{1:'((?:[^'\\]|\\.)*)'[^"]*?SID:'wnd\[0\]\/mbar\/(menu\[\d+\])'/g,
    ))
      names.push(`${unesc(m[1] ?? "")} {${m[2]}}`);
    // S/4HANA 2025 writes the template's lsdata as JSON in single quotes.
    if (!names.length)
      for (const m of execAll(src, /lsdata='(\{[^']*\})'/g)) {
        try {
          const o = JSON.parse(m[1] ?? "") as Record<string, unknown>;
          const sidObj = Object.values(o).find(
            (v) => v && typeof v === "object" && "SID" in (v as object),
          ) as { SID?: string } | undefined;
          const top = /^wnd\[0\]\/mbar\/(menu\[\d+\])$/.exec(sidObj?.SID ?? "");
          if (top && typeof o["1"] === "string")
            names.push(`${o["1"]} {${top[1]}}`);
        } catch {
          /* not JSON */
        }
      }
    // The entries below the top menus are not on this line: the view of the menu bar alone lists them all.
    if (names.length) {
      out(0, `wnd[0]/mbar  menubar  ${names.join(", ")}  (its menus and their entries: sap_look with id "mbar"; one menu whole: id "menu[N]")`);
      mbarShown = true;
    }
    break;
  }
  // A menu that was opened once is a template no more: Web GUI has drawn its rows into the page and keeps
  // them there, far above the window, after the menu is closed (measured on ECC). The line is read from them.
  if (!mbarShown) {
    const tops = Array.from(document.querySelectorAll("tr[ct^='POMN']")).filter((tr) => /^wnd\[0\]\/mbar\/menu\[\d+\]$/.test(tr.id));
    const names = tops.map((tr) => `${prop(tr.getAttribute("data-ls") ?? "", 1) || norm(tr.textContent)} {${tr.id.slice("wnd[0]/mbar/".length)}}`);
    // While the menu is open its rows are in the view as "menu" lines (below).
    if (names.length && !tops.some((tr) => visible(tr) && inView(tr))) out(0, `wnd[0]/mbar  menubar  ${names.join(", ")}  (its menus and their entries: sap_look with id "mbar"; one menu whole: id "menu[N]")`);
  }
  // Open popup menus: rows whose DOM id is the scripting id.
  // A closed menu stays in the page, moved far above the window (top -9999 px): only rows in the window are open.
  // The menu of a dropdown button names its rows u1234 in the page, a new number each time it opens: their
  // scripting id (in lsdata) stays, so that is the id shown.
  for (const tr of Array.from(document.querySelectorAll("tr[ct^='POMN']"))) {
    if (!visible(tr) || !inView(tr) || tr.id.startsWith("sysInfoArea")) continue;
    const text = norm((tr as HTMLElement).innerText);
    const own = tr.id.startsWith("wnd[") ? "" : info(tr).sid;
    // Web GUI's own entries in the menu bar's menu (its file browser, Settings, About) are not SAP's: they have no scripting id of their own.
    if (/^wnd\[\d+\]\/mbar\/(\[\d+\])?$/.test(own)) continue;
    if (text || own) out(0, `${own.startsWith("wnd[") ? own : tr.id}  menu  ${text}`);
  }

  // System information: transaction, program and screen.
  const sys = (k: string) =>
    prop(
      document
        .getElementById(`sysInfoAreaMenuItemSAPITS_MBAR_${k}`)
        ?.getAttribute("data-ls") ?? "",
      13,
    );
  let [program, screen] = sys("DYNPRO").split("/");
  let transaction = sys("TRANSACTION");
  // S/4HANA 2025 has no system information area: the current screen names a
  // style element (customstyle-SAPMV45A4001), and the start transaction is in
  // Web GUI's start configuration (urltxstr:'*VA03 …').
  if (!program) {
    const styles = Array.from(
      document.querySelectorAll("style[id^='customstyle-']"),
    );
    const m = /^customstyle-(.+?)(\d{4})$/.exec(
      styles[styles.length - 1]?.id ?? "",
    );
    if (m) [program, screen] = [m[1], m[2]];
  }
  // Without that area (Web GUI inside the launchpad of S/4HANA 2025), Web GUI's own state names the transaction
  // of the screen (sap.its.arrSystemParams["t-code"], measured: VA03 after /nVA03 from a VA01 tile).
  if (!transaction) {
    const live = (window as unknown as { sap?: { its?: { arrSystemParams?: Record<string, unknown> } } }).sap?.its?.arrSystemParams?.["t-code"];
    if (typeof live === "string" && /^[A-Z0-9_/.]+$/i.test(live)) transaction = live.toUpperCase();
  }
  if (!transaction) {
    // Web GUI's start configuration is a script: read there first, the whole page (costly) only when no script has it,
    // since the transaction lists (SAP_BLOCK_TCODES) check the transaction found.
    const START = /urltxstr:'\*?([A-Z0-9_/]+)/;
    const m = START.exec(Array.from(document.scripts, (x) => x.textContent ?? "").join("\n")) ?? START.exec(document.documentElement.innerHTML);
    if (m?.[1]) transaction = `${m[1]} (start)`;
  }
  const windows = [...lines.keys()]
    .sort((a, b) => a - b)
    .map((k) => ({
      id: `wnd[${k}]`,
      title: titles.get(k) ?? "",
      lines: lines.get(k)!,
      ...(named.has(k) ? { named: named.get(k)! } : {}),
    }));
  const system = Array.from(document.querySelectorAll("#msgarea [ct='TV']"))
    .filter((x) => !x.closest("[id='wnd[0]/sbar_msg']"))
    .map((x) => norm((x as HTMLElement).innerText))
    .filter(Boolean)
    .join(" ");
  return {
    transaction,
    program: program ?? "",
    screen: screen ?? "",
    system,
    windows,
    shown,
  };
}
