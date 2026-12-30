/** Menus and lists that lie over the screen, and the menu bar. Runs in the page. */

/**
 * The DOM id of the open menu row this id names (its DOM id, or its scripting
 * id as the view shows it); "" when no such row is open. A row of a popup
 * menu (a context menu, a dropdown button's menu, the ">>" menu of a
 * toolbar). A closed menu stays in the page far above the window.
 */
export function menuRowOpen(rowId: string): string {
  const open = (tr: Element | null): tr is Element => {
    if (!tr || tr.tagName !== "TR" || !(tr.getAttribute("ct") ?? "").startsWith("POMN")) return false;
    const r = tr.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  };
  const byId = document.getElementById(rowId);
  if (open(byId)) return byId.id;
  if (!rowId.startsWith("wnd[")) return "";
  // A row of a dropdown button's menu is named by its scripting id: lsdata holds it, the DOM id is u1234.
  for (const tr of Array.from(document.querySelectorAll("tr[ct^='POMN']"))) {
    const ls = tr.getAttribute("data-ls") ?? tr.getAttribute("lsdata") ?? "";
    const sid = (/"?SID"?:["']((?:[^'"\\]|\\.)*)["']/.exec(ls)?.[1] ?? "").replace(/\\\\/g, "\\");
    if (sid === rowId && tr.id && open(tr)) return tr.id;
  }
  return "";
}

/** Is an entry below this menu entry open (drawn in the window)? Its submenu is then on screen. */
export function submenuOpen(sid: string): boolean {
  return Array.from(document.querySelectorAll("tr[ct^='POMN']")).some((tr) => {
    if (!tr.id.startsWith(`${sid}/`)) return false;
    const r = tr.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  });
}

/**
 * What is open above the screen and closes with Escape alone: "menubar" for
 * the menu bar's menu, "menu" for another popup menu (a context menu, a
 * dropdown button's menu, the ">>" menu of a toolbar), "list" for the list of a dropdown or of a
 * field's earlier entries that belongs to the control with the focus; "" when nothing is. Web GUI keeps Escape for
 * these and sends SAP nothing (measured on ECC: the menu or list closed, no
 * request). A closed menu stays in the page far above the window.
 */
export function openOverlay(): "menubar" | "menu" | "list" | "" {
  const open = (e: Element): boolean => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(e).visibility === "visible";
  };
  const rows = Array.from(document.querySelectorAll("tr[ct^='POMN']")).filter((tr) => !tr.id.startsWith("sysInfoArea") && open(tr));
  // The menu bar's menu (behind the Menu button) keeps its top level open when Escape closes a submenu.
  if (rows.some((tr) => /^wnd\[0\]\/mbar\/menu\[\d+\]$/.test(tr.id))) return "menubar";
  if (rows.length) return "menu";
  // A list takes Escape only when it belongs to the control with the focus (a dropdown's list, a field's earlier
  // entries) or holds the focus itself. A list still drawn after the focus moved on (Web GUI hides it late in a
  // tab drawn once a second) takes nothing: the Escape went to SAP, and in a popup that is Cancel (SE38's
  // Program Attributes asked "Cancel editing of properties?" after Save, live 2026-12-06, GitHub #80).
  const f = document.activeElement;
  const fid = f && f !== document.body ? f.id : "";
  const owned = (l: Element): boolean => {
    if (!fid || !l.id) return false;
    if (l.contains(f)) return l.getAttribute("ls-layeredcontrol") !== null || /--popup\b/.test(l.className) || /^(absolute|fixed)$/.test(getComputedStyle(l).position);
    if (l.id === `${fid}_TALB`) return true;
    const refs = `${f?.getAttribute("aria-owns") ?? ""} ${f?.getAttribute("aria-controls") ?? ""}`.split(/\s+/);
    if (refs.includes(l.id)) return true;
    // Web GUI names a field's own list in its data: {3:'<field id>_TALB'} (S/4 2025, a text field's input history),
    // ECC a dropdown's in key 2 with escapes ({2:'RMMG1\x2dMBRSHSAPLMGMM'}): read as lists.ts's chooseEntry does.
    const ls = `${f?.getAttribute("data-ls") ?? ""}${f?.getAttribute("lsdata") ?? ""}`;
    return ls.replace(/\\x([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, "$1").includes(`'${l.id}'`);
  };
  if (Array.from(document.querySelectorAll("[role='listbox'],.lsListbox,[ct='LIB']")).some((l) => open(l) && owned(l))) return "list";
  return "";
}

/**
 * A list drawn over the marked control whose field does not have the focus
 * (Web GUI hides it late after the focus moved on): its field is given the
 * focus again, so that an Escape goes to the list and not to SAP as Cancel
 * (GitHub #80). True when that field has the focus now.
 */
export function focusListOwner(): boolean {
  const c = document.querySelector("[data-sap-act]");
  if (!c) return false;
  const r = c.getBoundingClientRect();
  const l = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[role='listbox'],.lsListbox,[ct^='LIB']");
  if (!l?.id || c.contains(l)) return false;
  const plain = (s: string): string => s.replace(/\\x([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, "$1");
  const owner =
    (l.id.endsWith("_TALB") ? document.getElementById(l.id.slice(0, -5)) : null) ??
    Array.from(document.querySelectorAll("[aria-owns],[aria-controls],[data-ls],[lsdata]")).find(
      // Never the list or an entry of it: the Escape must come from the field.
      (e) =>
        !l.contains(e) &&
        (`${e.getAttribute("aria-owns") ?? ""} ${e.getAttribute("aria-controls") ?? ""}`.split(/\s+/).includes(l.id) || plain(`${e.getAttribute("data-ls") ?? ""}${e.getAttribute("lsdata") ?? ""}`).includes(`'${l.id}'`)),
    );
  if (!(owner instanceof HTMLElement)) return false;
  owner.focus();
  return document.activeElement === owner;
}

/** Is a list (a dropdown's, a field's earlier entries) drawn over the middle of the marked control? */
export function listOverMarked(): boolean {
  const c = document.querySelector("[data-sap-act]");
  if (!c) return false;
  const r = c.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!top && !c.contains(top) && !!top.closest("[role='listbox'],.lsListbox,[ct^='LIB']");
}

export interface MenuEntry {
  /** Scripting id: wnd[0]/mbar/menu[0]/menu[3], or a toolbar button's id for entries of the System menu. */
  sid: string;
  text: string;
  /** Shortcut as Web GUI names it: F8, SHIFT_F3, CTRL_S, ESCAPE; "" when none. */
  key: string;
  /** SAP shows the entry greyed out on this screen: choosing it does nothing. */
  disabled?: true;
}

/**
 * Every entry of the menu bar and its submenus, with its shortcut. Web GUI
 * keeps the menus as HTML templates behind the Menu button; each entry's
 * `lsdata` holds its text (key 1), its shortcut (key 15) and its scripting id
 * (key 18). The guard uses this to know what a menu entry or a function key does.
 */
export function extractMenus(): MenuEntry[] {
  const execAll = (text: string, re: RegExp): RegExpExecArray[] => {
    const out: RegExpExecArray[] = [];
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (let m = g.exec(text); m; m = g.exec(text)) out.push(m);
    return out;
  };
  const unesc = (s: string) =>
    s
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\(.)/g, "$1");
  const prop = (ls: string, key: number): string => {
    const m = new RegExp(`(?:^|[{,])${key}:'((?:[^'\\\\]|\\\\.)*)'`).exec(ls);
    return m ? unesc(m[1] ?? "") : "";
  };
  const out: MenuEntry[] = [];
  const seen = new Set<string>();
  const add = (sid: string, text: string, key: string, disabled = false) => {
    if (!sid || !text || seen.has(sid)) return;
    seen.add(sid);
    out.push({ sid, text, key, ...(disabled ? { disabled: true as const } : {}) });
  };
  // An entry SAP greys out: its row says so (aria-disabled, the class urMnuRowDsbl), in a template as in a drawn menu.
  const greyTag = (tag: string) => /aria-disabled="true"|class="[^"]*\burMnuRowDsbl\b/.test(tag);
  for (const x of Array.from(document.querySelectorAll(".lsMnu--root xmp"))) {
    const src = x.textContent ?? "";
    // ECC: lsdata="{1:'Create',15:'F8',18:{ModalNo:0,SID:'wnd[0]/mbar/menu[0]/menu[3]',Type:'GuiMenu'}}"
    for (const m of execAll(src, /lsdata="(\{1:'[^"]*)"/g)) {
      const ls = m[1] ?? "";
      // As in a drawn row below: a backslash escapes one character (\x27, \').
      const sid = /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "";
      add(sid.replace(/\\\\/g, "\\"), prop(ls, 1), prop(ls, 15), greyTag(src.slice(m.index + m[0].length, src.indexOf(">", m.index + m[0].length) + 1)));
    }
    // S/4HANA 2025 writes the template's lsdata as JSON in single quotes.
    for (const m of execAll(src, /lsdata='(\{[^']*\})'/g)) {
      try {
        const o = JSON.parse(m[1] ?? "") as Record<string, unknown>;
        const sidObj = Object.values(o).find((v) => v && typeof v === "object" && "SID" in (v as object)) as { SID?: string } | undefined;
        if (sidObj?.SID && typeof o["1"] === "string") add(sidObj.SID, o["1"], typeof o["15"] === "string" ? o["15"] : "", greyTag(src.slice(m.index + m[0].length, src.indexOf(">", m.index + m[0].length) + 1)));
      } catch {
        /* not JSON */
      }
    }
  }
  // A menu that was opened once is a template no more: Web GUI has drawn its rows into the page and keeps
  // them there, far above the window, after the menu is closed (measured on ECC: the top level and each
  // submenu that was opened). Those entries are read from the rows.
  for (const tr of Array.from(document.querySelectorAll("tr[ct^='POMN'][lsdata]"))) {
    const ls = tr.getAttribute("lsdata") ?? "";
    let sid = "";
    let text = "";
    let key = "";
    if (ls.startsWith('{"')) {
      try {
        const o = JSON.parse(ls) as Record<string, unknown>;
        const sidObj = Object.values(o).find((v) => v && typeof v === "object" && "SID" in (v as object)) as { SID?: string } | undefined;
        sid = sidObj?.SID ?? "";
        text = typeof o["1"] === "string" ? o["1"] : "";
        key = typeof o["15"] === "string" ? o["15"] : "";
      } catch {
        /* not JSON */
      }
    } else {
      sid = (/SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "").replace(/\\\\/g, "\\");
      text = prop(ls, 1);
      key = prop(ls, 15);
    }
    if (/^wnd\[\d+\]\/mbar\/menu\[/.test(sid)) add(sid, text, key, tr.getAttribute("aria-disabled") === "true" || /\burMnuRowDsbl\b/.test(tr.className));
  }
  return out;
}
