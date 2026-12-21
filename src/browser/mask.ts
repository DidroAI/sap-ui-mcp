/**
 * Masked screenshots of a browser tab (Web GUI, Fiori, Web Dynpro), boxed black from rectangles in the DOM of
 * every frame: password fields always; with SAP_MASK_FIELDS each listed field and column, by its ids and labels,
 * and each text on the page that holds a value the masker hides (a title, the same value in an unlisted field).
 * Where boxing is not possible (a frame that cannot be read, a listed field that may be drawn in a canvas, a
 * screen that moves under the picture) there is no picture, and the answer says why.
 */
import type { Frame, Page } from "playwright-core";
import { type Masker, masker } from "../core/mask.js";
import { boxPng, type Box, PngError, pngSize } from "../core/png-box.js";
import { ActionError } from "../core/types.js";
import { screenshotTab } from "./window.js";

/** A control that may be boxed, in its frame's CSS pixels. */
export interface MaskCandidate extends Box {
  ids: string[];
  labels: string[];
  secret: boolean;
  /** A column, or a cell of it: matched by its title or its id as a column. */
  column: boolean;
}

/** A text drawn on the page. `p`: the group it stands in (an index in `groups`, -1 for none). */
export interface MaskText extends Box {
  t: string;
  p: number;
  /** A button's, a tab's, a label's text: a name, no value. */
  caption: boolean;
}

export interface MaskFound {
  items: MaskCandidate[];
  texts: MaskText[];
  /** Elements that hold several texts, each by the index of the one it stands in (-1 for none): always before it. */
  groups: number[];
  canvas: number;
  vw: number;
}

/**
 * Runs in the page (frame.evaluate): self-contained. The controls that a list
 * entry may name, each with its ids, its labels and its rectangle; the columns
 * and their cells; the canvases shown; and, with `all`, every text drawn.
 * Web GUI breaks String.prototype.trim: not called.
 */
export function maskCandidates(all: boolean): MaskFound {
  const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").replace(/^ | $/g, "");
  type Area = { l: number; t: number; r: number; b: number };
  const cut = (a: Area, b: Area | null): Area => (b ? { l: Math.max(a.l, b.l), t: Math.max(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) } : a);
  const area = (el: Element | Range): Area => {
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom };
  };
  const box = (a: Area) => ({ x: a.l, y: a.t, w: a.r - a.l, h: a.b - a.t });
  const some = (a: Area) => a.r - a.l > 0 && a.b - a.t > 0;
  const shown = (el: Element) => some(area(el)) && (el as HTMLElement).checkVisibility?.() !== false;
  const up = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;
  // The part of the page an element's content can show in: what its scrolling and clipping ancestors leave. When in
  // doubt (position: fixed) the whole page: a box too many, never one too few.
  const clips = new Map<Element, Area | null>();
  const clipOf = (el: Element | null): Area | null => {
    if (!el || el === document.body || el === document.documentElement) return null;
    const had = clips.get(el);
    if (had !== undefined) return had;
    const st = getComputedStyle(el);
    const from = st.position === "fixed" ? null : clipOf(st.position === "absolute" ? (el as HTMLElement).offsetParent : up(el));
    const own = st.display !== "inline" && st.display !== "contents" && (st.overflowX !== "visible" || st.overflowY !== "visible") ? area(el) : null;
    const c = own ? cut(own, from) : from;
    clips.set(el, c);
    return c;
  };
  const placed = (el: Element) => box(cut(area(el), clipOf(el)));

  // The document and the shadow roots in it (UI5 web components).
  const roots: (Document | ShadowRoot)[] = [document];
  for (let i = 0; i < roots.length; i++) for (const el of Array.from((roots[i] as Document).querySelectorAll("*"))) if (el.shadowRoot) roots.push(el.shadowRoot);
  const find = (sel: string): Element[] => roots.flatMap((r) => Array.from(r.querySelectorAll(sel)));

  const unesc = (s: string) =>
    s
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\(.)/g, "$1");
  // Web GUI's lsdata, as Web GUI writes it (ECC: {SID:'...'}; S/4HANA 2025: JSON) or as the reader copied it (data-ls).
  const lsOf = (el: Element) => el.getAttribute("data-ls") ?? el.getAttribute("lsdata") ?? "";
  const prop = (ls: string, key: string) =>
    new RegExp(`(?:^|[{,])\\\\?["']?${key}\\\\?["']?:\\\\?["']((?:[^'"\\\\]|\\\\[^"'])*)`).exec(ls)?.[1] ?? "";
  const isSecret = (el: Element) => (el as HTMLInputElement).type === "password" || prop(lsOf(el), "Type") === "GuiPasswordField";

  const labels = new Map<Element, string[]>();
  const label = (el: Element | null | undefined, t: string | null | undefined) => {
    const s = norm(t);
    if (!el || !s) return;
    const had = labels.get(el);
    if (had) had.push(s);
    else labels.set(el, [s]);
  };
  for (const l of find("label[for]")) label(document.getElementById(l.getAttribute("for") ?? ""), l.textContent);
  // Web GUI: a label names its field in lsdata ({1:'<field element id>',...}).
  for (const l of find("[data-ls*='GuiLabel'],[lsdata*='GuiLabel']")) {
    const ls = lsOf(l);
    if (prop(ls, "Type") !== "GuiLabel") continue;
    const f = prop(ls, "1");
    if (f) label(document.getElementById(unesc(f)), l.textContent);
  }
  // Fiori: a form's label and the fields beside it; a value under a table row; a header's "<id>::Label" and "<id>::Value".
  for (const l of find(".sapUiFormCLElement .sapMLabel,.sapUiFormElement .sapMLabel")) {
    const e = l.closest(".sapUiFormCLElement,.sapUiFormElement");
    for (const x of Array.from(e?.children ?? [])) if (!x.contains(l)) label(x, l.textContent);
  }
  for (const h of find(".sapMListTblSubCntHdr")) label(h.parentElement?.querySelector(":scope > .sapMListTblSubCntVal"), h.textContent);
  for (const l of find("[id$='::Label']")) label(document.getElementById(l.id.replace(/::Label$/, "::Value")), l.textContent);
  // UI5 knows which fields a label names when the page does not say (a field shown as text).
  try {
    // biome-ignore lint/suspicious/noExplicitAny: UI5's own objects
    const ui = (globalThis as any).sap?.ui;
    const E = ui?.require?.("sap/ui/core/Element");
    const reg = E?.registry ?? ui?.getCore?.()?.mElements;
    // biome-ignore lint/suspicious/noExplicitAny: UI5's own objects
    const controls: any[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
    for (const c of controls) {
      try {
        if (c.isA?.("sap.m.Label") && c.getLabelFor?.()) label(document.getElementById(c.getLabelFor()), c.getText());
        if (c.isA?.(["sap.ui.layout.form.FormElement", "sap.ui.comp.smartform.GroupElement"])) {
          const t = c.getLabelText?.() || c.getLabelControl?.()?.getText?.();
          for (const f of c.getFields?.() ?? c.getElements?.() ?? []) label(f.getDomRef?.(), t);
        }
      } catch {
        /* a control that cannot answer is skipped */
      }
    }
  } catch {
    /* no UI5 on this page */
  }
  // What only holds other controls: a dialog or a table that a listed word names is no field.
  const HOLDER = /^(?:alertdialog|application|banner|button|columnheader|complementary|contentinfo|dialog|document|form|grid|group|heading|img|list|listbox|log|main|menu|menubar|menuitem|navigation|region|row|rowgroup|search|tab|table|tablist|tabpanel|toolbar|tree|treegrid)$/;
  const CAPTION = "button,label,th,[role=button],[role=tab],[role=menuitem],[role=columnheader],.sapMLabel,.sapMListTblSubCntHdr";
  const els = new Set<Element>(
    find("input,textarea,select,[role=textbox],[role=combobox],[role=spinbutton],[contenteditable=''],[contenteditable=true],[data-ls],[lsdata],[aria-labelledby],[aria-label]"),
  );
  for (const el of labels.keys()) els.add(el);
  const items: MaskCandidate[] = [];
  for (const el of els) {
    if (!shown(el)) continue;
    const ls = lsOf(el);
    const sid = prop(ls, "OrigID") || prop(ls, "SID");
    const type = prop(ls, "Type");
    // Web GUI's own label of a field ("lblVBAK-NETWR") carries the field's name: a name, no value.
    if (type === "GuiLabel" && /\/lbl[^/]*$/.test(sid) && !/\/lbl%|\[\d+,\d+\]$/.test(sid)) continue;
    const own = [...(labels.get(el) ?? [])];
    const holder = HOLDER.test(el.getAttribute("role") ?? "") || el.matches("button,section,nav,main,header,footer,table,form,ul,ol");
    if (holder && !ls && !own.length) continue;
    if (!holder) {
      for (const id of (el.getAttribute("aria-labelledby") ?? "").split(" ")) if (id && id !== el.id) own.push(norm(document.getElementById(id)?.textContent));
      own.push(norm(el.getAttribute("aria-label")), norm(el.getAttribute("title")));
    }
    // A UI5 input's inner element (<id>-inner): the whole control is boxed, with the tokens a multi-input shows.
    const root = el.matches("input,textarea,select,[role=textbox],[role=combobox],[role=spinbutton]") ? el.closest("[data-sap-ui]") : null;
    const whole = root && root !== el && root.id && el.id.startsWith(`${root.id}-`) ? root : el;
    items.push({
      ids: [el.id, el.getAttribute("name") ?? "", sid.replace(/\\\\/g, "\\")].filter(Boolean),
      labels: own.filter(Boolean),
      secret: isSecret(el),
      column: false,
      ...placed(whole),
    });
  }
  // A column title: its whole column, from the title down to the end of its table.
  for (const th of find("th,[role=columnheader]")) {
    if (!shown(th)) continue;
    // sap.ui.table draws its headings in a table of their own.
    const table = th.closest(".sapUiTable") ?? th.closest("[role=grid],[role=treegrid],[role=table]") ?? th.closest("table");
    const names = { ids: [th.id].filter(Boolean), labels: [norm((th as HTMLElement).innerText), norm(th.getAttribute("title"))].filter(Boolean), secret: false, column: true };
    const x = cut(area(th), clipOf(th));
    const y = table ? cut(area(table), clipOf(table)) : x;
    items.push({ ...names, ...box({ l: x.l, r: x.r, t: x.t, b: Math.max(x.b, y.b) }) });
    // Web GUI draws the headings and the rows in tables of their own: each cell of the column, by its number.
    const n = th.getAttribute("lsmatrixcolindex");
    if (!n) continue;
    let grid = th.parentElement;
    while (grid && grid !== document.body && !/^Gui(?:TableControl|GridView|Shell|SearchHelpResult|ValueHelpResult)$/.test(prop(lsOf(grid), "Type")) && !grid.querySelector(`td[lsmatrixcolindex="${n}"]`)) grid = grid.parentElement;
    for (const td of Array.from(grid?.querySelectorAll(`td[lsmatrixcolindex="${n}"]`) ?? [])) if (td.getAttribute("subct") !== "SC" && shown(td)) items.push({ ...names, ...placed(td) });
  }
  const canvas = find("canvas").filter((c) => {
    const r = c.getBoundingClientRect();
    return r.width > 16 && r.height > 16 && shown(c);
  }).length;

  const texts: MaskText[] = [];
  const groups: number[] = [];
  if (all) {
    const range = document.createRange();
    const add = (t: string, el: Element, a: Area, p: number) => {
      const s = norm(t);
      const at = s ? cut(a, clipOf(el)) : a;
      if (s && some(at)) texts.push({ t: s, p, caption: !!el.closest(CAPTION), ...box(at) });
    };
    const walk = (el: Element, p: number) => {
      if (/^(?:script|style|noscript|template|iframe)$/i.test(el.tagName) || (el as HTMLElement).checkVisibility?.({ visibilityProperty: true }) === false) {
        // A hidden element may hold a shown one (visibility), or draw nothing itself (display: contents).
        if (/^(?:script|style|noscript|template|iframe)$/i.test(el.tagName) || getComputedStyle(el).display === "none") return;
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        // A password is not read.
        if (!isSecret(el) && shown(el)) add(el.value, el, area(el), p);
        return;
      }
      if (el instanceof HTMLSelectElement) {
        if (shown(el)) add(el.selectedOptions[0]?.textContent ?? "", el, area(el), p);
        return;
      }
      const kids: Node[] = [...Array.from(el.shadowRoot?.childNodes ?? []), ...Array.from(el.childNodes)].filter((n) => n.nodeType === 1 || (n.nodeType === 3 && /\S/.test(n.nodeValue ?? "")));
      const g = kids.length > 1 ? groups.push(p) - 1 : p;
      for (const k of kids) {
        if (k.nodeType === 1) walk(k as Element, g);
        else if (getComputedStyle(el).visibility !== "hidden") {
          range.selectNodeContents(k);
          add(k.nodeValue ?? "", el, area(range), g);
        }
      }
    };
    if (document.body) walk(document.body, -1);
  }
  return { items, texts, groups, canvas, vw: window.innerWidth };
}

/** A group with more text than this is no field: a value drawn over several elements stands closer together. */
const GROUP_MAX = 400;

/** The texts that hold a value the masker hides, one drawn over several elements too ("1.250,00" and "EUR"). */
export function heldTexts(m: Masker, found: Pick<MaskFound, "texts" | "groups">): MaskText[] {
  const held = new Set(found.texts.filter((x) => m.holds(x.t, x.caption)));
  const inGroup: MaskText[][] = found.groups.map(() => []);
  for (const x of found.texts) if (!x.caption) for (let g = x.p; g >= 0; g = found.groups[g] ?? -1) inGroup[g]?.push(x);
  const joined = (xs: MaskText[]) => ["", " "].some((by) => m.holds(xs.map((x) => x.t).join(by)));
  // The smallest groups first: they come last.
  for (const group of inGroup.reverse()) {
    let rest = group.filter((x) => !held.has(x));
    while (rest.length > 1 && rest.reduce((n, x) => n + x.t.length + 1, 0) <= GROUP_MAX && joined(rest)) {
      let run = rest;
      while (run.length > 1 && joined(run.slice(1))) run = run.slice(1);
      while (run.length > 1 && joined(run.slice(0, -1))) run = run.slice(0, -1);
      for (const x of run) held.add(x);
      rest = rest.filter((x) => !held.has(x));
    }
  }
  return [...held];
}

export const CANVAS_REFUSAL =
  "No screenshot: SAP_MASK_FIELDS is set and this screen draws part of itself in a canvas (a chart), where a listed field cannot be found to be boxed. Read the screen with sap_look.";
export const FRAME_REFUSAL = "No screenshot: a frame of this page could not be read, so its password and listed fields could not be boxed. Read the screen with sap_look.";
export const MOVING_REFUSAL = "No screenshot: the screen changed while the picture was taken, twice, so its boxes could be out of place. Call sap_screenshot again once the screen is still.";

/** Where a frame's content starts in the page, and the part of the page it shows; undefined: the frame is not shown. */
async function placeOf(frame: Frame): Promise<{ x: number; y: number; clip: Box } | undefined> {
  const parent = frame.parentFrame();
  if (!parent) return { x: 0, y: 0, clip: { x: -1e9, y: -1e9, w: 2e9, h: 2e9 } };
  const up = await placeOf(parent);
  if (!up) return undefined;
  const el = await frame.frameElement();
  try {
    const r = await el.evaluate((n) => {
      const e = n as HTMLElement;
      const b = e.getBoundingClientRect();
      const shown = b.width > 0 && b.height > 0 && e.checkVisibility?.() !== false;
      return shown ? { x: b.left + e.clientLeft, y: b.top + e.clientTop, w: e.clientWidth, h: e.clientHeight } : undefined;
    });
    if (!r) return undefined;
    const x = up.x + r.x;
    const y = up.y + r.y;
    return { x, y, clip: intersect({ x, y, w: r.w, h: r.h }, up.clip) };
  } finally {
    await el.dispose().catch(() => {});
  }
}

function intersect(a: Box, b: Box): Box {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return { x, y, w: Math.max(0, w), h: Math.max(0, h) };
}

/** Is this control or column listed? */
function named(m: Masker, c: MaskCandidate): boolean {
  if (c.column) return c.labels.some((l) => m.listedColumn(l)) || c.ids.some((id) => m.listedColumn(undefined, id));
  return c.labels.some((l) => m.listedLabel(l)) || c.ids.some((id) => m.listedId(id) || m.listedCell(id));
}

/** The boxes to draw over the tab, in the main frame's CSS pixels, and its viewport width. Throws a refusal. */
export async function maskBoxes(page: Page, m: Masker): Promise<{ boxes: Box[]; vw: number }> {
  const boxes: Box[] = [];
  let vw = 0;
  for (const frame of page.frames()) {
    let found: MaskFound;
    let place: Awaited<ReturnType<typeof placeOf>>;
    try {
      place = await placeOf(frame);
      if (!place) continue;
      found = await frame.evaluate(maskCandidates, m.on);
    } catch {
      if (frame.isDetached()) continue;
      throw new ActionError(FRAME_REFUSAL);
    }
    if (frame === page.mainFrame()) vw = found.vw;
    if (m.on && found.canvas) throw new ActionError(CANVAS_REFUSAL);
    const want: Box[] = [...found.items.filter((c) => c.secret || (m.on && named(m, c))), ...(m.on ? heldTexts(m, found) : [])];
    for (const c of want) {
      if (c.w <= 0 || c.h <= 0) continue;
      // A pixel more on each side: a field's border and its focus ring.
      const b = intersect({ x: place.x + c.x - 1, y: place.y + c.y - 1, w: c.w + 2, h: c.h + 2 }, place.clip);
      if (b.w > 0 && b.h > 0) boxes.push(b);
    }
  }
  return { boxes, vw };
}

const same = (a: Box[], b: Box[]) => JSON.stringify(a.map((x) => [x.x, x.y, x.w, x.h].map(Math.round))) === JSON.stringify(b.map((x) => [x.x, x.y, x.w, x.h].map(Math.round)));

/**
 * The tab's picture from `take`, with password fields and listed fields boxed.
 * `look` is the driver's full view: read first, so that the masker knows the
 * listed values of this screen. View and boxes are read before and after the
 * picture: when the boxes differ, the picture is taken once more, then refused.
 */
export async function maskedShot(page: Page, take: () => Promise<Buffer>, m: Masker = masker(), look?: () => Promise<string>): Promise<Buffer> {
  const learn = async () => {
    if (m.on && look) m.learnView(await look());
  };
  await learn();
  for (let i = 0; i < 2; i++) {
    const before = await maskBoxes(page, m);
    const png = await take();
    await learn();
    const after = await maskBoxes(page, m);
    if (!same(before.boxes, after.boxes)) continue;
    if (!before.boxes.length) return png;
    try {
      const scale = before.vw > 0 ? pngSize(png).width / before.vw : 1;
      return boxPng(
        png,
        before.boxes.map((b) => ({ x: b.x * scale, y: b.y * scale, w: b.w * scale, h: b.h * scale })),
      );
    } catch (e) {
      if (e instanceof PngError) throw new ActionError(`No screenshot: the picture came as ${e.message}, which cannot be boxed. Read the screen with sap_look.`);
      throw e;
    }
  }
  throw new ActionError(MOVING_REFUSAL);
}

/** screenshotTab, masked: what every browser surface's sap_screenshot, trace and recording takes. */
export function maskedScreenshotTab(page: Page, look?: () => Promise<string>, m: Masker = masker()): Promise<Buffer> {
  return maskedShot(page, () => screenshotTab(page), m, look);
}
