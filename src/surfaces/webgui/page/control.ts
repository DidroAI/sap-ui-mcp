/** One control: found and marked for the driver, its facts, and what has the focus. Runs in the page. */

/**
 * Web GUI of ECC writes `lsdata` as a JavaScript object literal
 * (`{SID:'wnd[0]/usr/ctxtVBAK-AUART',Type:'GuiCTextField'}`); Web GUI of
 * S/4HANA 2025 writes strict JSON (`{"SID":"wnd[0]/usr/…","Type":"…"}`,
 * measured on a 2025 system). This copies every `lsdata` into `data-ls` in the ECC form, so the
 * reader reads one form. Web GUI's own attribute is left as it is. Runs in
 * the frame before each read; elements already copied are skipped.
 */
export function normalizeLsdata(): number {
  const lit = (v: unknown): string => {
    if (typeof v === "string") {
      // S/4HANA 2025 writes the ids of a table cell's input as JSON inside a string ("21":"{\"SID\":...}").
      if (v.startsWith('{"SID":')) {
        try {
          return lit(JSON.parse(v));
        } catch {
          /* a text that only looks like it */
        }
      }
      return `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    }
    if (Array.isArray(v)) return `[${v.map(lit).join(",")}]`;
    if (v && typeof v === "object")
      return `{${Object.entries(v as Record<string, unknown>)
        .map(([k, x]) => `${k}:${lit(x)}`)
        .join(",")}}`;
    return String(v);
  };
  /** A cell of a classic list by the kind of its element: text, icon, checkbox. */
  const LIST_CELL_TYPES: Record<string, string> = { ALT: "ABAPLISTTEXT", ALI: "ABAPLISTIMAGE", ALC: "ABAPLISTCHECKBOX" };
  let n = 0;
  for (const el of Array.from(document.querySelectorAll("[lsdata]"))) {
    const ls = el.getAttribute("lsdata") ?? "";
    if (el.getAttribute("data-ls-src") === ls) continue;
    let out = ls;
    if (ls.startsWith('{"')) {
      try {
        out = lit(JSON.parse(ls));
      } catch {
        /* keep the original */
      }
    }
    // S/4HANA 2025 does not type the cells of a classic list (only {"SID":"wnd[1]/usr/lbl[1,4]"}): the element's
    // own kind says what the cell is, as ECC's Type does. Without it no row of such a list was read.
    const cell = LIST_CELL_TYPES[el.getAttribute("ct") ?? ""];
    if (cell && /SID:'/.test(out) && !/[{,]Type:'/.test(out)) out = out.replace(/SID:'((?:[^'\\]|\\.)*)'/, `SID:'$1',Type:'${cell}'`);
    el.setAttribute("data-ls", out);
    el.setAttribute("data-ls-src", ls);
    n++;
  }
  return n;
}

export interface MarkedControl {
  sid: string;
  type: string;
  modal: number;
  checked: boolean;
  readonly: boolean;
  tag: string;
  /** For an input element: its type ("text", "password", ...); "" otherwise. */
  inputType: string;
  /** A toolbar button behind the toolbar's ">>" button: the DOM id of that ">>" button (of the toolbar when it shows none); "" otherwise. */
  overflow: string;
  /** The button's DOM id ("" when not a button): its entry in the ">>" menu is "<id>-BtnMenu". */
  dom: string;
  /** A field drawn as text until it is clicked (a table cell of S/4HANA 2025, <span role="textbox">): a click makes it an input. */
  drawnAsText: boolean;
  /** A button, tab or menu entry SAP shows greyed out: a click on it does nothing. */
  disabled: boolean;
  /**
   * A list checkbox's look: the classes of its images, their sources, aria-checked and an input's checked state
   * (hover and focus left out); "" for other controls. A click that changed it reached the box, whatever the state reads.
   */
  face: string;
}

/** Runs in the Web GUI frame: marks the control an id names and describes it. */
export function markControl(ident: string): MarkedControl | string {
  for (const e of Array.from(document.querySelectorAll("[data-sap-act]")))
    e.removeAttribute("data-sap-act");
  // The popup windows of the page and their numbers, as extractLook reads them.
  const popups = Array.from(document.querySelectorAll("[ct^='PW'][data-ls],[data-ls*=\"Type:'GuiModalWindow'\"]"))
    .map((w) => {
      const wls = w.getAttribute("data-ls") ?? "";
      return { el: w, n: Number(/ModalNo:(\d+)/.exec(wls)?.[1] ?? /SID:'wnd\[(\d+)\]/.exec(wls)?.[1] ?? 0) };
    })
    .filter((w) => w.n > 0);
  const info = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? "";
    const raw =
      /OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ??
      /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1];
    const own = /ModalNo:(\d+)/.exec(ls)?.[1];
    // S/4HANA 2025 writes ModalNo only on the window itself: the control's window is the one its id names, or the
    // popup that holds it when that one is higher (the Performance Assistant's controls keep ids of wnd[0]: extractLook).
    let held = 0;
    if (own === undefined) for (const w of popups) if (w.n > held && w.el !== el && w.el.contains(el)) held = w.n;
    return {
      sid: raw ? raw.replace(/\\\\/g, "\\") : "",
      type: /[{,]Type:'([^']*)'/.exec(ls)?.[1] ?? "",
      modal: own !== undefined ? Number(own) : Math.max(Number(/^wnd\[(\d+)\]/.exec(raw ?? "")?.[1] ?? 0), held),
    };
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      (el as HTMLElement).checkVisibility?.() !== false
    );
  };
  /** A toolbar button moved behind the toolbar's ">>" button: its ">>" button, else null. */
  const overflowOf = (el: Element): Element | null => {
    if (!/Type:'Gui(Button|ToggleButton|DropDownButton)'/.test(el.getAttribute("data-ls") ?? "")) return null;
    if (!el.closest(".lsToolbar--item-hidden")) return null;
    const bar = el.closest("[ct='T']");
    if (!bar || !visible(bar)) return null;
    // ECC names the ">>" button <toolbar>-hiddenOpener; S/4HANA 2025 puts a button in an item of its own
    // (lsToolbar--overflowButton). A toolbar that shows neither still hides the button: the toolbar stands in.
    const named = document.getElementById(`${bar.id}-hiddenOpener`);
    if (named && visible(named)) return named;
    const own = Array.from(bar.querySelectorAll(".lsToolbar--overflowButton [ct='B'],.lsToolbar--overflowButton [role='button']")).find(visible);
    return own ?? named ?? bar;
  };
  const all = Array.from(document.querySelectorAll("[data-ls*='SID:']"))
    .map((el) => ({ el, ...info(el) }))
    .filter((x) => x.sid && (visible(x.el) || overflowOf(x.el)));
  // Table cells: the input or checkbox inside the cell, not the cell itself.
  const pick = (xs: typeof all) => {
    const inner = xs.filter(
      (x) => x.type !== "SAPTABLECSCELL" && x.type !== "GuiGridViewCell",
    );
    // A field and its label share the SAP name (ctxtVBAK-VKORG, lblVBAK-VKORG): the id means the field.
    const controls = (inner.length ? inner : xs).filter((x) => x.type !== "GuiLabel");
    return controls.length ? controls : inner.length ? inner : xs;
  };
  // An id's last segment, as core/ids.ts lastSegment: a "/" before a lower-case type prefix or after `shell` separates (`tabpITEMS_G/L` is one).
  const sepAt = (id: string, at: number) => id[at] === "/" && (/^[a-z]$/.test(id[at + 1] ?? "") || /(?:^|\/)shell$/.test(id.slice(0, at)));
  const lastSeg = (id: string) => {
    let last = -1;
    for (let at = id.indexOf("/"); at >= 0; at = id.indexOf("/", at + 1)) if (sepAt(id, at)) last = at;
    return id.slice(last + 1);
  };
  let want = ident.replace(/^ +| +$/g, "");
  let hits = pick(all.filter((x) => x.sid === want));
  // An id that names its window (wnd[1]/...) means a control of that window only.
  let pool = all;
  if (!hits.length && want.startsWith("wnd[")) {
    const wnd = want.slice(0, want.indexOf("]") + 1);
    pool = all.filter((x) => x.sid.startsWith(`${wnd}/`));
    want = lastSeg(want);
    // Written without a type prefix after a container (wnd[0]/usr/RF05L-BELNR): the name, as core/ids.ts writtenLast.
    for (let at = want.indexOf("/"); at > 0; at = want.indexOf("/", at + 1)) {
      if (!/^(?:usr|wnd\[\d+\]|tbar\[\d+\]|shellcont(?:\[\d+\])?|tbl[A-Z0-9_]+|s?sub[A-Z0-9_]+:[A-Z0-9_/]+:\d{4})$/i.test(want.slice(0, at))) continue;
      want = want.slice(at + 1);
      at = -1;
    }
  }
  if (!hits.length) hits = pick(pool.filter((x) => x.sid.endsWith(`/${want}`) && sepAt(x.sid, x.sid.length - want.length - 1)));
  if (!hits.length) {
    // A field's SAP name (VBAK-AUART): the id's last segment without its type prefix.
    hits = pick(
      pool.filter(
        (x) =>
          lastSeg(x.sid).replace(/^[a-z]+/, "") ===
          want,
      ),
    );
  }
  if (!hits.length) return `no control named ${ident}`;
  const top = Math.max(...hits.map((h) => h.modal));
  hits = hits.filter((h) => h.modal === top);
  const clsOf = (el: Element | null | undefined) => {
    const c = (el as HTMLElement | null | undefined)?.className;
    return typeof c === "string" ? c : "";
  };
  // Read-only as Web GUI marks it: on the field's frame (lsField--readonly), on a checkbox's class
  // (lsCheckBox--checked--disabled). A dropdown is an <input readonly> by construction: its readOnly says nothing.
  const ro = (el: Element) => {
    const i = el as HTMLInputElement;
    const ls = el.getAttribute("data-ls") ?? "";
    if (/Type:'Gui(CheckBox|RadioButton)'/.test(ls)) return /--disabled\b|--readonly\b/.test(clsOf(el)) || el.getAttribute("aria-disabled") === "true";
    // A list checkbox SAP only shows (SM37's status columns): lsdata key 2 is true and its images are the "Ro" ones.
    if (/Type:'ABAPLISTCHECKBOX'/.test(ls))
      return /[{,]2:true[,}]/.test(ls) || !!el.querySelector(".lsCBImgStdRO,.urCImgOnRo,.urCImgOffRo") || /--disabled\b|--readonly\b/.test(clsOf(el)) || el.getAttribute("aria-disabled") === "true";
    const frame = clsOf(el.closest(".lsField"));
    if (/lsField--(readonly|disabled)\b/.test(frame)) return true;
    if (i.disabled === true || el.getAttribute("aria-readonly") === "true" || el.getAttribute("aria-disabled") === "true") return true;
    if (/--readonly|--disabled/.test(clsOf(el.parentElement))) return true;
    const list = el.getAttribute("ct") === "CB" || /lsField--list\b/.test(frame) || /Type:'GuiComboBox'/.test(ls);
    return !list && i.readOnly === true;
  };
  hits.sort((a, b) => Number(ro(a.el)) - Number(ro(b.el)));
  // A filter of the value help dialog of S/4HANA 2025 and its frame share the id: the token field itself is meant.
  const h = hits.find((x) => x.type === "GuiSearchHelpHeaderItem" && x.el.getAttribute("ct") === "TOKENIZER") ?? hits[0]!;
  // What a click or typing goes to. The closed restrictions panel of a value help opens with the arrow
  // left of its title (a click on the title does nothing); a calendar is typed into in its date field.
  let target = h.el;
  if (h.type === "GuiSearchHelpPage") {
    const stack = h.el.closest("table[ct='PST']");
    const toggle = stack ? document.getElementById(`${stack.id}-tgl`) : null;
    if (toggle && /TglIconCol\b/.test(clsOf(toggle))) target = toggle;
  } else if (h.type === "GuiCalendar") target = h.el.querySelector("input[ct='I']") ?? h.el;
  else if (h.type === "GuiStatusBar") {
    // The status bar is clicked on its message: that opens the message's long text. (Its middle holds the SAP
    // logo, whose double-click starts a support message.) Web GUI sends the click only when the text it drew
    // is the text SAP sent, character by character, and it draws several spaces in a row as "&nbsp;": the
    // text is written back as SAP sent it, which looks the same.
    const msg = document.getElementById(`${h.sid}_msg`);
    const txt = document.getElementById(`${h.sid}_msg-txt`);
    const sent = /applicationText:'((?:[^'\\]|\\.)*)'/.exec(msg?.getAttribute("data-ls") ?? msg?.getAttribute("lsdata") ?? "")?.[1];
    if (txt && sent !== undefined && txt.innerHTML !== sent && txt.innerHTML.replace(/&nbsp;/g, " ") === sent) txt.textContent = sent;
    target = txt ?? msg ?? h.el;
  }
  // A filter of the value help dialog of S/4HANA 2025 is a token field: its input is typed into.
  else if (h.type === "GuiSearchHelpHeaderItem") target = h.el.querySelector("input") ?? h.el;
  const typed = h.type === "GuiSearchHelpHeaderItem" ? target : h.el;
  target.setAttribute("data-sap-act", "1");
  const cls = clsOf(h.el);
  // The class says the state the page shows; the hidden input keeps what the server drew.
  let checked: boolean;
  if (/--(unchecked|unselected)\b/.test(cls)) checked = false;
  else if (/--(checked|selected)\b/.test(cls)) checked = true;
  else if (h.el.querySelector(".urCImgOn,.lsCBImgSel,.lsAbapListCheckBox--checked")) checked = true;
  // S/4HANA 2025's list checkbox: the span's class is the page's state; aria-checked stays as the server drew it (SAP-186).
  else if (h.el.querySelector(".urCImgOff,.lsAbapListCheckBox")) checked = false;
  else if (h.el.getAttribute("aria-checked")) checked = h.el.getAttribute("aria-checked") === "true";
  else checked = (h.el.querySelector("input") as HTMLInputElement | null)?.checked === true;
  const opener = overflowOf(h.el);
  return {
    sid: h.sid,
    type: h.type,
    modal: h.modal,
    checked,
    readonly: ro(typed),
    tag: typed.tagName,
    inputType:
      typed.tagName === "INPUT" ? (typed as HTMLInputElement).type || "text" : "",
    overflow: opener && !visible(h.el) ? opener.id : "",
    dom: h.el.id,
    drawnAsText: h.el.tagName !== "INPUT" && h.el.tagName !== "TEXTAREA" && h.el.getAttribute("role") === "textbox" && /^Gui(C?Text|Password)Field$/.test(h.type),
    // The value help dialog of S/4HANA 2025 types its OK and Cancel buttons as the dialog (GuiSearchHelp): a button all the same
    // (SAP-158: its OK greyed out was clicked, and the click waited 10 s).
    disabled: (/^Gui(Button|ToggleButton|DropDownButton|Tab)$/.test(h.type) || (h.type === "GuiSearchHelp" && h.el.getAttribute("ct") === "B")) && (/--disabled\b|Dsbl\b/.test(cls) || h.el.getAttribute("aria-disabled") === "true"),
    face:
      h.type === "ABAPLISTCHECKBOX"
        ? [h.el, ...Array.from(h.el.querySelectorAll("*"))]
            .map((e) => {
              // Only what draws the tick: the images' classes (not the item's own cursor or selection classes); on
              // S/4HANA 2025 the span lsAbapListCheckBox (SAP-186).
              const img = e.tagName === "IMG" || /CB?Img/.test(clsOf(e)) || clsOf(e).split(/\s+/).includes("lsAbapListCheckBox");
              const own = img ? clsOf(e).split(/\s+/).filter((k) => k && !/hover|focus|active|Hvr?$|Foc$/i.test(k)).join(".") : "";
              return `${own}|${e.getAttribute("aria-checked") ?? ""}|${e.getAttribute("src") ?? ""}|${e.tagName === "INPUT" ? (e as HTMLInputElement).checked : ""}`;
            })
            .join(";")
        : "",
  };
}

/**
 * The row selector of a row (the button at the left of a grid, table
 * control or value-help list row), marked for Playwright, and whether its row
 * is selected now. `row` counts as the view does: from 0, on screen for a
 * table control, in the whole list for a grid. A text when there is none.
 */
export function markSelector(a: { sid: string; row: number }): { selected: boolean } | string {
  for (const e of Array.from(document.querySelectorAll("[data-sap-act]")))
    e.removeAttribute("data-sap-act");
  const sidOf = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? "";
    return (
      /OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ??
      /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ??
      ""
    ).replace(/\\\\/g, "\\");
  };
  const root = Array.from(
    document.querySelectorAll(
      "[data-ls*=\"Type:'GuiGridView'\"],[data-ls*=\"Type:'GuiTableControl'\"],[data-ls*=\"Type:'GuiSearchHelpResult'\"],[data-ls*=\"Type:'GuiValueHelpResult'\"]",
    ),
  ).find((el) => el.getBoundingClientRect().width > 0 && sidOf(el) === a.sid);
  if (!root) return `no grid or table named ${a.sid} on this screen`;
  const cells = Array.from(root.querySelectorAll("td[subct='SC'][lsmatrixrowindex]"));
  if (!cells.length) return `the rows of ${a.sid} cannot be selected (it has no row selector)`;
  const box = root.getBoundingClientRect();
  const sc = cells.find((td) => {
    if (Number(td.getAttribute("lsmatrixrowindex")) !== a.row + 1) return false;
    const r = td.getBoundingClientRect();
    return r.height > 0 && r.bottom > box.top + 2 && r.top < box.bottom - 2;
  });
  if (!sc) return `row ${a.row} is not on screen`;
  sc.setAttribute("data-sap-act", "selector");
  const cls = `${sc.className} ${sc.firstElementChild?.className ?? ""}`;
  return { selected: !/UnSel/.test(cls) && /urSTRowSel|LbSelIcon|Sel2BgColor/.test(cls) };
}

export interface PageFacts {
  /** True when the frame holds a Web GUI screen. */
  webgui: boolean;
  system: string;
  client: string;
  user: string;
  transaction: string;
  title: string;
  /** Program of the current screen (SAPMV45A), "" when the page does not say. */
  program: string;
  /** Logon language: the `sap-language` of the address, else the page's `lang`. "" when neither says. */
  language: string;
  /** The page is SAP's logon page, or the logon screen inside Web GUI. */
  logon: boolean;
  /** Web GUI runs as on macOS (keys.ts macPage): SAP's Ctrl is the Cmd key there. */
  mac?: boolean;
}

/**
 * Is this frame Web GUI, and whose session is it: system, client, user and
 * transaction from Web GUI's system information items, the title from the
 * window header. Reads `lsdata` directly, so it needs no normalizeLsdata.
 */
export function extractFacts(): PageFacts {
  const unesc = (s: string) =>
    s
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\(.)/g, "$1");
  const norm = (s: string | null | undefined) => (s ?? "").replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  /** A value of an lsdata, in the ECC form ({13:'VA03'}) or the S/4HANA 2025 form ({"13":"VA03"}). */
  const prop = (ls: string, key: number): string => {
    if (ls.startsWith('{"')) {
      try {
        const v = (JSON.parse(ls) as Record<string, unknown>)[String(key)];
        return typeof v === "string" ? v : "";
      } catch {
        return "";
      }
    }
    const m = new RegExp(`(?:^|[{,])${key}:'((?:[^'\\\\]|\\\\.)*)'`).exec(ls);
    return m ? unesc(m[1] ?? "") : "";
  };
  const sys = (k: string) => norm(prop(document.getElementById(`sysInfoAreaMenuItemSAPITS_MBAR_${k}`)?.getAttribute("lsdata") ?? "", 13));
  const hasSysInfo = !!document.querySelector("[id^='sysInfoAreaMenuItemSAPITS_']");
  const hasOkCode = !!document.getElementById("ToolbarOkCode");
  const webgui = !!document.querySelector("[lsdata]") && (hasSysInfo || hasOkCode);
  let system = sys("SYSTEM");
  let client = sys("CLIENT");
  // Without the system information items (S/4HANA 2025): the status bar shows "S4H (100)".
  if (!system) {
    // Not the message: "Material SBX (100) does not exist" names no system of this session (as extractLook).
    const bar = Array.from(document.querySelectorAll("#msgarea [ct='TV']"))
      .filter((x) => !x.closest("[id='wnd[0]/sbar_msg']"))
      .map((x) => norm((x as HTMLElement).innerText))
      .join(" ");
    const m = /\b([A-Z][A-Z0-9]{2}) ?\((\d{3})\)/.exec(bar);
    if (m) {
      system = m[1] ?? "";
      client ||= m[2] ?? "";
    }
  }
  // The System item can carry the client too: "ABA (800)".
  const both = /^(\S+) ?\((\d{3})\)$/.exec(system);
  if (both) {
    system = both[1] ?? "";
    client ||= both[2] ?? "";
  }
  let transaction = sys("TRANSACTION");
  if (!transaction && webgui) {
    const live = (window as unknown as { sap?: { its?: { arrSystemParams?: Record<string, unknown> } } }).sap?.its?.arrSystemParams?.["t-code"];
    if (typeof live === "string" && /^[A-Z0-9_/.]+$/i.test(live)) transaction = live.toUpperCase();
  }
  if (!transaction && webgui) {
    // Web GUI's start configuration is a script: read there first, the whole page (costly) only when no script has it,
    // since the transaction lists (SAP_BLOCK_TCODES) check the transaction found.
    const START = /urltxstr:'\*?([A-Z0-9_/]+)/;
    const m = START.exec(Array.from(document.scripts, (x) => x.textContent ?? "").join("\n")) ?? START.exec(document.documentElement.innerHTML);
    if (m?.[1]) transaction = `${m[1]} (start)`;
  }
  const program = sys("DYNPRO").split("/")[0] ?? "";
  let language = "";
  try {
    language = new URLSearchParams(location.search).get("sap-language") ?? "";
  } catch {
    /* no address to read */
  }
  language ||= document.documentElement.getAttribute("lang") ?? "";
  // SAP's logon page: a password input in a logon form, on a page that is not a Web GUI screen;
  // or the logon screen inside Web GUI (program SAPMSYST).
  const shown = (e: Element) => (e as HTMLElement).offsetWidth > 0 || (e as HTMLElement).offsetHeight > 0;
  const passwords = Array.from(document.querySelectorAll("input[type='password']")).filter(shown);
  const logonForm = !!document.querySelector("#sap-user, [name='sap-user'], [name='sap-password'], #sap-password, form[name='loginForm'], form[name='logonForm'], #LOGON_BUTTON");
  // Screen 40 of SAPMSYST is the old start menu, shown after logon.
  const screenNo = Number(sys("DYNPRO").split("/")[1] ?? NaN);
  const logon = (program === "SAPMSYST" && screenNo !== 40) || (passwords.length > 0 && (logonForm || !webgui));
  return {
    webgui,
    system,
    client,
    user: sys("USER"),
    transaction,
    title: prop(document.getElementById("cuaheader")?.getAttribute("lsdata") ?? "", 1) || norm(document.title),
    program,
    language,
    logon,
    // As keys.ts macPage, inline: this function runs in the page.
    ...(/mac/i.test(document.documentElement.getAttribute("data-sap-ls-system-platform") ?? navigator.platform) ? { mac: true } : {}),
  };
}

export interface FocusedControl {
  /** Scripting id of the control that has the focus, "" when it has none. */
  sid: string;
  /** Scripting type; "frame" when the focus is inside a frame (an HTML viewer); "browser" for an element without a scripting id. */
  type: string;
  /** For "browser": a button or a link. */
  pressable: boolean;
  text: string;
}

/**
 * The control that has the keyboard focus, or null when nothing has it.
 * Enter and Space press that control, so the guard needs to know it. Runs in
 * the Web GUI frame after normalizeLsdata.
 */
export function focusedControl(): FocusedControl | null {
  const norm = (s: string | null | undefined) => (s ?? "").replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  const ae = document.activeElement;
  if (!ae || ae === document.body || ae === document.documentElement) return null;
  const facts = (el: Element) => {
    const ls = el.getAttribute("data-ls") ?? el.getAttribute("lsdata") ?? "";
    const raw = /"?OrigID"?:["']((?:[^'"\\]|\\.)*)["']/.exec(ls)?.[1] ?? /"?SID"?:["']((?:[^'"\\]|\\.)*)["']/.exec(ls)?.[1];
    return { sid: raw ? raw.replace(/\\\\/g, "\\") : "", type: /[{,]"?Type"?:["']([^'"]*)["']/.exec(ls)?.[1] ?? "" };
  };
  if (ae.tagName === "IFRAME" || ae.tagName === "FRAME") return { sid: facts(ae).sid, type: "frame", pressable: false, text: "" };
  for (let el: Element | null = ae; el; el = el.parentElement) {
    // A row of an open menu.
    if (el.tagName === "TR" && (el.getAttribute("ct") ?? "").startsWith("POMN")) {
      // As the view names the row: its DOM id when that is a scripting id, else the scripting id in its lsdata.
      const own = el.id.startsWith("wnd[") ? "" : facts(el).sid;
      return { sid: own.startsWith("wnd[") ? own : el.id, type: "GuiMenu", pressable: true, text: norm((el as HTMLElement).innerText) };
    }
    const f = facts(el);
    if (f.sid && f.type) return { sid: f.sid, type: f.type, pressable: /Button$/.test(f.type) && f.type !== "GuiRadioButton", text: norm((el as HTMLElement).innerText) || norm(el.getAttribute("title")) };
  }
  // No scripting id: one of Web GUI's own dialogs, or the Menu button.
  let pressable = false;
  for (let el: Element | null = ae; el && !pressable; el = el.parentElement) {
    const role = el.getAttribute("role") ?? "";
    const type = (el as HTMLInputElement).type ?? "";
    pressable = el.tagName === "BUTTON" || el.tagName === "A" || role === "button" || role === "menuitem" || role === "link" || el.getAttribute("ct") === "B" || (el.tagName === "INPUT" && /^(button|submit|image|reset)$/.test(type));
  }
  return { sid: "", type: "browser", pressable, text: norm((ae as HTMLElement).innerText) || norm(ae.getAttribute("title")) || norm(ae.getAttribute("aria-label")) };
}
