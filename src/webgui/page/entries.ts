/** The entries of a dropdown and of a choice of search helps. Runs in the page. */

/**
 * Every entry of a dropdown the page holds, as key and text: [] when Web GUI
 * has not loaded its list yet (it loads some only when the list opens).
 * A text when the id names no dropdown.
 */
export function comboEntries(sid: string): { key: string; text: string }[] | string {
  const unesc = (s: string) =>
    s
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\(.)/g, "$1");
  const prop = (ls: string, key: number): string => {
    const m = new RegExp(`(?:^|[{,])${key}:'((?:[^'\\\\]|\\\\.)*)'`).exec(ls);
    return m ? unesc(m[1] ?? "") : "";
  };
  const norm = (t: string | null | undefined) => (t ?? "").replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  // An input, or the text box span (ct CB) of a dropdown cell in an S/4HANA table control.
  const el = Array.from(document.querySelectorAll("input[data-ls*=\"Type:'GuiComboBox'\"],span[ct='CB'][role='textbox'][data-ls*=\"Type:'GuiComboBox'\"]")).find((e) => {
    const ls = e.getAttribute("data-ls") ?? "";
    const raw = /OrigID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? /SID:'((?:[^'\\]|\\.)*)'/.exec(ls)?.[1] ?? "";
    return raw.replace(/\\\\/g, "\\") === sid && (e as HTMLElement).offsetWidth > 0;
  });
  if (!el) return `${sid} is not a dropdown on this screen`;
  const ls = el.getAttribute("data-ls") ?? "";
  // S/4HANA 2025 names the list box in aria-controls; ECC in key 2.
  const s4 = /^[A-Z0-9_/]+-[A-Z0-9_]+/.test(prop(ls, 3)) || (!!prop(ls, 3) && el.getAttribute("aria-controls") === prop(ls, 3));
  const lb = document.getElementById(s4 ? (el.getAttribute("aria-controls") ?? "") : prop(ls, 2));
  const out: { key: string; text: string }[] = [];
  for (const it of Array.from(lb?.querySelectorAll("[ct='LIB_I'],[data-itemkey]") ?? [])) {
    const ils = it.getAttribute("data-ls") ?? "";
    const key = it.getAttribute("data-itemkey") ?? (prop(ils, 3) || prop(ils, 1));
    // S/4HANA 2025 (VF01, live 2026-12-14): the entry shows its key; its text is in data-itemvalue2, as extractLook reads it.
    const text = prop(ils, 4) || norm(it.getAttribute("data-itemvalue2")) || norm((it as HTMLElement).innerText);
    if (key || text) out.push({ key, text });
  }
  return out;
}

/** The search helps of a field (the tabs of its value help): Web GUI shows one and keeps the others behind a menu. */
export interface SearchHelps {
  /** DOM id of the button that opens the menu of search helps. */
  opener: string;
  entries: { key: string; text: string; dom: string; selected: boolean }[];
}

/**
 * The search helps the value help of a field offers, for the tab `sid`
 * (the one shown). The key of an entry is the letter SAP puts before its
 * name ("T: Material by Material Type"), else its number from 1. A text
 * when the id names no such tab.
 */
export function searchHelps(sid: string): SearchHelps | string {
  const unesc = (s: string) =>
    s
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\(.)/g, "$1");
  const title = (el: Element) => unesc(/(?:^|[{,])8:'((?:[^'\\]|\\.)*)'/.exec(el.getAttribute("data-ls") ?? "")?.[1] ?? "");
  const page = Array.from(document.querySelectorAll("div[ct='P'][data-ls*=\"Type:'GuiSearchHelpPage'\"]")).find((e) => {
    const raw = /SID:'((?:[^'\\]|\\.)*)'/.exec(e.getAttribute("data-ls") ?? "")?.[1] ?? "";
    return raw.replace(/\\\\/g, "\\") === sid && (e as HTMLElement).offsetWidth > 0;
  });
  const stack = page?.closest("table[ct='PST']");
  if (!page || !stack) return `${sid} is not the tab of a value help on this screen`;
  const entries = Array.from(stack.querySelectorAll("div[ct='P']")).map((e, i) => {
    const text = title(e);
    return { key: /^(\S{1,3}): /.exec(text)?.[1] ?? String(i + 1), text, dom: e.id, selected: e === page };
  });
  return { opener: `${stack.id}-menuOpener`, entries };
}
