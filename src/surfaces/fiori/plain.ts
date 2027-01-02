/**
 * The text of a page that runs SAPUI5 but draws its content with controls of its own (GitHub #368: the body of an
 * SAP Analytics Cloud story): what a screen reader is told, to read only. Its lines carry no id, so no action can
 * name anything in it: what its buttons do is not known, and the guard has to know that before one is pressed.
 */
import { isLaunchpadUrl } from "../browser/classify.js";

/** The most lines of such a page in one view. */
export const PLAIN_MAX = 150;
/** How long the page is read for, at most: a large story has tens of thousands of elements. */
export const PLAIN_MS = 2000;

export interface PlainText {
  lines: string[];
  /** Lines left out past the most asked for. */
  more: number;
  /** The read stopped at its time limit: the lines are those read until then. */
  cut: boolean;
  /** Large pictures (canvas) on screen: what they show is in no line. */
  pictures: number;
  /** The page's own size, in CSS pixels. */
  w: number;
  h: number;
}

/**
 * May this part of a view be such a page: its PAGE line, with no line of a control, and no page of the launchpad? A
 * page longer than the screen has a SCROLL line too. A launchpad's app that is still blank is said by blankPageNote
 * (driver.ts).
 */
export function drawsItsOwn(part: string, url: string): boolean {
  const t = part.trimEnd().replace(/\nSCROLL [^\n]*$/, "");
  return /^PAGE [^\n]*$/.test(t) && !/\(#[\w.]+-[\w.]+[^\n]*\)$/.test(t) && !isLaunchpadUrl(url);
}

/** In place of the text when the page did not give it. */
export const PLAIN_FAILED =
  "NOTE this page shows no SAPUI5 control, and its text could not be read. Look again in a few seconds; sap_screenshot may show it. Ask the user to do the steps in it.";

/** The lines of such a page in the view. `masked`: a mask list is set, and fields without a known name cannot be held to it. */
export function plainPart(p: PlainText, masked: boolean): string {
  if (!p.lines.length && p.cut) return PLAIN_FAILED;
  if (!p.lines.length)
    return `NOTE this page shows no SAPUI5 control and no text: it is still loading${p.pictures ? ", or draws its content as a picture" : ", or has nothing to read"}. Look again in a few seconds; sap_screenshot may show it.`;
  const why = "NOTE this page draws its own controls, not SAPUI5's";
  if (masked) return `${why}, and its text is left out because SAP_MASK_FIELDS is set: its fields cannot be held to that list. The steps in it are the user's.`;
  return [
    `${why}: its text is below, to read only. Nothing in it has an id or can be acted on; ask the user to do the steps in it.`,
    ...p.lines.map((l) => `  ${l}`),
    ...(p.more ? [`  (${p.cut ? "at least " : ""}${p.more} more lines are not shown)`] : p.cut ? ["  (the page is large: only its first part was read)"] : []),
    ...(p.pictures ? [`  (${p.pictures} picture${p.pictures === 1 ? "" : "s"} on screen, such as a chart: not read; sap_screenshot may show ${p.pictures === 1 ? "it" : "them"})`] : []),
  ].join("\n");
}

/** Runs in the page, so it uses nothing from outside. Reads, changes nothing. */
export function plainText({ max, ms }: { max: number; ms: number }): PlainText {
  const until = Date.now() + ms;
  let cut = false;
  const late = (): boolean => (cut ||= Date.now() > until);
  const norm = (s: unknown) =>
    String(s ?? "")
      .replace(/\s+/g, " ")
      .trim();
  const short = (s: string) => (s.length > 200 ? `${s.slice(0, 199)}…` : s);
  const q = (s: string) => `"${short(s)}"`;
  const lines: string[] = [];
  /** A line read past the time limit may be half read: not given. */
  const say = (l: string): void => void (late() || lines.push(l));
  let failed = 0;
  let pictures = 0;
  const NATIVE: Record<string, string> = { BUTTON: "button", SELECT: "combobox", TEXTAREA: "textbox", SUMMARY: "button", H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading", TABLE: "table" };
  const INPUT: Record<string, string> = { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button", range: "slider", search: "searchbox" };
  const FIELDS = ["textbox", "searchbox", "combobox", "spinbutton", "slider"];
  const LEAVES = [...FIELDS, "button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "checkbox", "radio", "switch", "option", "heading", "img", "treeitem"];
  const TABLES = ["table", "grid", "treegrid"];
  const roleOf = (e: Element): string => {
    const given = norm(e.getAttribute("role")).split(" ")[0] ?? "";
    if (given) return given;
    if (e.tagName === "INPUT") return INPUT[(e as HTMLInputElement).type] ?? "textbox";
    if (e.tagName === "A") return e.hasAttribute("href") ? "link" : "";
    return NATIVE[e.tagName] ?? "";
  };
  const drawn = (e: Element): boolean => (e as HTMLElement).checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
  const onScreen = (e: Element): boolean => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  const kids = (e: Element): Node[] => {
    if (e.tagName === "SLOT") {
      const given = (e as HTMLSlotElement).assignedNodes();
      if (given.length) return given;
    }
    return Array.from((e.shadowRoot ?? e).childNodes);
  };
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME|HEAD)$/;
  /** The text shown in an element, also in its shadow trees; never what a field holds. */
  const textOf = (n: Node): string => {
    if (late()) return "";
    if (n.nodeType === 3) return n.textContent ?? "";
    if (n.nodeType !== 1) return "";
    const e = n as Element;
    if (SKIP.test(e.tagName) || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || e.getAttribute("aria-hidden") === "true" || !drawn(e)) return "";
    return kids(e).map(textOf).join(" ");
  };
  const nameOf = (e: Element, own: boolean): string => {
    const root = e.getRootNode() as Document | ShadowRoot;
    const by = norm(e.getAttribute("aria-labelledby"));
    const said = by && norm(by.split(" ").map((id) => root.getElementById?.(id)?.textContent ?? "").join(" "));
    const label = Array.from((e as HTMLInputElement).labels ?? []).map((l) => l.textContent ?? "").join(" ");
    return said || norm(e.getAttribute("aria-label")) || norm(label) || (own ? norm(textOf(e)) : "") || norm(e.getAttribute("title")) || norm(e.getAttribute("alt")) || norm(e.getAttribute("placeholder"));
  };
  const valueOf = (e: Element): string => {
    const f = e as HTMLInputElement;
    if (e.tagName === "INPUT" && f.type === "password") return f.value ? "***" : "";
    if (e.tagName === "SELECT") return norm(Array.from((e as HTMLSelectElement).selectedOptions).map((o) => o.textContent ?? "").join(", "));
    if (e.tagName === "INPUT" || e.tagName === "TEXTAREA") return norm(f.value);
    // A field built around an input of its own.
    const inner = e.querySelector("input, textarea");
    if (inner) return valueOf(inner);
    return norm(e.getAttribute("aria-valuetext")) || norm(e.getAttribute("aria-valuenow")) || norm(textOf(e));
  };
  const state = (e: Element): string => {
    const on = e.getAttribute("aria-checked") ?? (/^(checkbox|radio)$/.test((e as HTMLInputElement).type ?? "") ? String((e as HTMLInputElement).checked) : null);
    return [
      on === null ? "" : on === "true" ? " [x]" : on === "mixed" ? " [-]" : " [ ]",
      e.getAttribute("aria-selected") === "true" ? " (selected)" : "",
      e.getAttribute("aria-expanded") === "true" ? " (open)" : "",
      e.getAttribute("aria-disabled") === "true" || (e as HTMLButtonElement).disabled === true ? " (greyed out)" : "",
    ].join("");
  };
  /** The elements of these roles under one, not those of a table inside it. */
  const under = (e: Element, roles: string[], out: Element[] = []): Element[] => {
    for (const k of kids(e)) {
      if (k.nodeType !== 1) continue;
      const el = k as Element;
      const native = el.tagName === "TR" ? "row" : el.tagName === "TD" ? "gridcell" : el.tagName === "TH" ? "columnheader" : "";
      const role = roleOf(el) || native;
      if (roles.includes(role)) out.push(el);
      else if (!TABLES.includes(role) && !SKIP.test(el.tagName)) under(el, roles, out);
    }
    return out;
  };
  const cell = (c: Element): string => {
    const field = c.querySelector("input, select, textarea");
    return short(norm(textOf(c)) || norm(c.getAttribute("aria-label")) || (field ? valueOf(field) : ""));
  };
  // An element that fails (a form whose field is named "getAttribute" hides the method) is left out, not the page.
  const walk = (n: Node): void => {
    if (late()) return;
    try {
      read(n);
    } catch {
      failed++;
    }
  };
  const read = (n: Node): void => {
    if (n.nodeType === 3) {
      const t = norm(n.textContent);
      if (t && n.parentElement && onScreen(n.parentElement)) say(`text ${q(t)}`);
      return;
    }
    if (n.nodeType !== 1) return;
    const e = n as Element;
    if (SKIP.test(e.tagName) || e.getAttribute("aria-hidden") === "true" || !drawn(e)) return;
    if (e.tagName === "CANVAS") {
      const r = e.getBoundingClientRect();
      if (onScreen(e) && r.width >= 100 && r.height >= 50) pictures++;
      return;
    }
    if (e.tagName.toLowerCase() === "svg") {
      const said = norm(e.getAttribute("aria-label"));
      if (said && onScreen(e)) say(`img ${q(said)}`);
      return;
    }
    const role = roleOf(e);
    if (TABLES.includes(role)) {
      const rows = under(e, ["row"]).filter((r) => drawn(r) && onScreen(r));
      if (rows.length) {
        const name = nameOf(e, false);
        say(`${role}${name ? ` ${q(name)}` : ""}`);
        for (const r of rows) {
          const cells = under(r, ["gridcell", "cell", "columnheader", "rowheader"]);
          const heads = cells.length > 0 && cells.every((c) => (roleOf(c) || (c.tagName === "TH" ? "columnheader" : "")) === "columnheader");
          const said = cells.map(cell);
          if (said.some(Boolean)) say(`  ${heads ? "columns" : "row"}: ${said.join(" | ")}`);
        }
        return;
      }
    }
    if (LEAVES.includes(role)) {
      if (onScreen(e)) {
        const field = FIELDS.includes(role);
        const name = nameOf(e, !field);
        const value = field ? valueOf(e) : "";
        if (name || value) say(`${role}${name ? ` ${q(name)}` : ""}${field ? ` = ${q(value)}` : ""}${state(e)}`);
      }
      // A menu or a list that opened inside its button, and the branches of a tree.
      for (const k of Array.from(e.querySelectorAll("[role='menu'], [role='listbox'], [role='group']"))) if (k.parentElement?.closest("[role='menu'], [role='listbox'], [role='group']") === e.closest("[role='menu'], [role='listbox'], [role='group']")) walk(k);
      return;
    }
    for (const k of kids(e)) walk(k);
  };
  if (document.body) walk(document.body);
  if (!lines.length && failed) throw new Error("not read");
  // The same text twice in a row (a label and its tooltip) is said once.
  const all = lines.filter((l, i) => l !== lines[i - 1] || /^ {2}row: /.test(l));
  return { lines: all.slice(0, max), more: Math.max(0, all.length - max), cut, pictures, w: innerWidth, h: innerHeight };
}
