/**
 * Masked screenshots of SAP GUI by scripting: the host (host-lib.ps1,
 * Mask-Walk) says where each password field, and with SAP_MASK_FIELDS each
 * field, text, grid and tree, is on screen; the boxes are drawn here.
 */
import type { Masker } from "../../mask/mask.js";
import { boxPng, type Box, PngError, pngSize } from "../../core/png-box.js";
import { ActionError } from "../../core/types.js";
import type { Control, Screen } from "./facts.js";

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MaskControl extends Rect {
  id: string;
  type: string;
  name?: string;
  tip?: string;
  text?: string;
  label?: string;
  subType?: string;
  columns?: string[];
  titles?: string[];
}

/** A window's user area (`usr`), the part of the screen its fields are drawn in; `vertical`, `horizontal`: it scrolls so. */
type UserArea = Rect & { id: string; vertical?: boolean; horizontal?: boolean };

export interface SapGuiMask {
  /**
   * `title`: the window's title; `inner`: where its content starts, below the title bar; `user`: its user area;
   * `bars`: its other parts (menu bar, toolbars, status bar). The host sends `user` and `bars` only when each part
   * has a place.
   */
  window: Rect & { title?: string; inner?: number; user?: UserArea; bars?: Rect[] };
  controls: MaskControl[];
}

/** What the host is asked for: password fields only, or every field the list may name. */
export function maskAsk(m: Masker): "secret" | "all" {
  return m.on ? "all" : "secret";
}

/** Shells whose content the screen read gives. Any other (HTMLViewer, Chart, Picture, Calendar, ...) may show what no read says. */
const READ_SHELLS = /^(?:GridView|Tree|TextEdit|AbapEditor|Toolbar)$/i;
/** Texts that name something, not a value. */
const CAPTIONS = new Set(["GuiBox", "GuiButton", "GuiCheckBox", "GuiRadioButton", "GuiTab"]);

/** Every text of a control as the screen read gives it: a grid's cells, a tree's nodes, an editor's lines. */
function textsOf(v: unknown): string[] {
  if (typeof v === "string") return [v];
  return v && typeof v === "object" ? Object.values(v).flatMap(textsOf) : [];
}

/** Is everything a shell shows known: read without an error, and of a tree the nodes on screen, not only its first ones? */
function shellRead(c: Control | undefined): c is Control {
  if (!c || c.error) return false;
  const t = c.tree;
  if (!t) return !!(c.grid || c.editor || c.buttons || c.text !== undefined);
  const first = t.first ?? 0;
  const end = first + t.nodes.length;
  if (first === 0 && end >= t.shown) return true;
  // One node more than SAP GUI's own count: the last may show in part.
  return t.top !== undefined && t.visible !== undefined && t.top >= first && Math.min(t.shown, t.top + t.visible + 2) <= end;
}

/**
 * The controls to box: password fields; with a list the listed fields, the grids and trees with a listed column or
 * a listed value in them (`screen`: the screen read, which has their content), each other control whose text holds
 * a listed value, and each shell whose content is not known.
 */
export function maskedControls(mask: SapGuiMask, m: Masker, screen?: Screen): MaskControl[] {
  const holder = (c: MaskControl) => /^Splitter$/i.test(c.subType ?? "") || mask.controls.some((x) => x.id.startsWith(`${c.id}/`));
  const read = new Map((screen?.windows ?? []).flatMap((w) => w.controls.map((c) => [c.id, c] as const)));
  return mask.controls.filter((c) => {
    if (c.type === "GuiPasswordField") return true;
    if (!m.on) return false;
    if (c.type === "GuiShell") {
      // A splitter shows nothing itself: the shells in it are judged one by one.
      if (holder(c)) return false;
      if ((c.columns ?? []).some((id, i) => m.listedColumn(c.titles?.[i], id)) || m.listedId(c.id)) return true;
      const r = read.get(c.id);
      if (!READ_SHELLS.test(c.subType ?? "") || !shellRead(r)) return true;
      return textsOf([r.grid?.rows, r.tree?.nodes, r.editor?.lines, r.text]).some((t) => m.holds(t)) || (r.buttons ?? []).some((b) => m.holds(b.text, true));
    }
    if (m.holds(c.text, CAPTIONS.has(c.type))) return true;
    // A field's own label carries the field's name ("lblVBAK-NETWR"): a name, no value.
    if (CAPTIONS.has(c.type) || (c.type === "GuiLabel" && /\/lbl(?!%)[^/[]*$/.test(c.id))) return false;
    return m.listedId(c.id) || m.listedCell(c.id) || [c.tip, c.label].some((l) => m.listedLabel(l));
  });
}

/**
 * Where the picture starts on screen. SAP GUI's HardCopy writes the window, with or without its frame: a
 * picture narrower than the window lacks the frame, as wide on the left, right and bottom, the title bar on top.
 */
export function pictureOrigin(win: Rect, png: { width: number; height: number }): { x: number; y: number } {
  if (Math.abs(png.width - win.width) <= 2) return { x: win.left, y: win.top + Math.max(0, win.height - png.height) };
  const side = Math.max(0, Math.round((win.width - png.width) / 2));
  return { x: win.left + side, y: win.top + Math.max(0, win.height - png.height - side) };
}

/** What to draw over a control: all of it, but of a group box only its title, on its top line. */
function areaOf(c: MaskControl, controls: MaskControl[]): Rect {
  if (c.type !== "GuiBox") return c;
  const line = Math.max(16, ...controls.filter((x) => /^Gui(?:C?TextField|Label)$/.test(x.type)).map((x) => x.height));
  return { left: c.left, top: c.top, width: c.width, height: Math.min(c.height, Math.round(line * 1.5)) };
}

/** Do two rectangles share a pixel? A part with no size covers nothing. */
function overlaps(a: Rect, b: Rect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

/**
 * The user area, when it is where SAP GUI draws the fields: it scrolls, lies inside the window below the title bar,
 * and covers none of the window's other parts. Otherwise none, and each field is boxed where SAP GUI says it is: a
 * place that is not the area on screen would leave a field on screen without its box.
 */
function userArea(w: SapGuiMask["window"]): UserArea | undefined {
  const u = w.user;
  if (!u || !w.bars || !(u.vertical || u.horizontal) || u.width <= 0 || u.height <= 0) return undefined;
  const inside = u.left >= w.left && u.top >= Math.max(w.top, w.inner ?? w.top) && u.left + u.width <= w.left + w.width && u.top + u.height <= w.top + w.height;
  return inside && !w.bars.some((b) => overlaps(u, b)) ? u : undefined;
}

/**
 * What SAP GUI draws of a control: of a field of the user area, the part in it, in the ways the area scrolls. A field
 * scrolled out of a small window keeps a place above or below the area, over the menu bar, toolbars or status bar, and
 * is not drawn there.
 */
function drawn(r: Rect, id: string, u: UserArea | undefined): Rect | undefined {
  // A field SAP GUI gave no size cannot be told scrolled out: it stays where SAP GUI says.
  if (!u || !id.startsWith(`${u.id}/`) || r.width <= 0 || r.height <= 0) return r;
  const [left, right] = u.horizontal ? [Math.max(r.left, u.left), Math.min(r.left + r.width, u.left + u.width)] : [r.left, r.left + r.width];
  const [top, bottom] = u.vertical ? [Math.max(r.top, u.top), Math.min(r.top + r.height, u.top + u.height)] : [r.top, r.top + r.height];
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : undefined;
}

/** How far a field may reach past the picture's edge: where a frame starts is worked out to the pixel. */
const EDGE = 2;
const OUTSIDE_REFUSAL = "No screenshot: a password or listed field is outside the picture SAP GUI took, so it could not be boxed. Read the screen with sap_look.";

/**
 * The screen read before a picture and the one read after it differ, twice: what the picture shows of its grids and
 * trees is not known, so a listed value in them could not be boxed (SapguiDriver.screenshot).
 */
export const SHOT_MOVING_REFUSAL = "No screenshot: the screen changed while the picture was taken, twice, so a listed value on it could show unboxed. Call sap_screenshot again once the screen is still, or read it with sap_look.";

/**
 * A screen read as one text, to tell whether two reads are the same screen: every fact of it, whatever order the host
 * wrote an object's keys in (two hosts may differ).
 */
export function screenKey(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(screenKey).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${screenKey(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** The picture with its boxes; refused when the host said nothing of where the fields are, or a field to box is not in it. */
export function boxSapGui(png: Buffer, mask: SapGuiMask | undefined, m: Masker, screen?: Screen): Buffer {
  if (!mask) throw new ActionError("No screenshot: SAP GUI did not say where its fields are, so its password and listed fields could not be boxed. Read the screen with sap_look.");
  const w = mask.window;
  const user = userArea(w);
  const fields = maskedControls(mask, m, screen).flatMap((c) => drawn(areaOf(c, mask.controls), c.id, user) ?? []);
  // The title bar is left out of a picture without the window's frame.
  const title: Rect[] = m.holds(w.title) ? [{ left: w.left, top: w.top, width: w.width, height: Math.max(0, (w.inner ?? w.top + 32) - w.top) }] : [];
  if (!fields.length && !title.length) return png;
  try {
    const size = pngSize(png);
    const o = pictureOrigin(w, size);
    if (fields.some((c) => c.left - o.x < -EDGE || c.top - o.y < -EDGE || c.left + c.width - o.x > size.width + EDGE || c.top + c.height - o.y > size.height + EDGE)) throw new ActionError(OUTSIDE_REFUSAL);
    return boxPng(
      png,
      [...fields, ...title].map((c): Box => ({ x: c.left - o.x - 1, y: c.top - o.y - 1, w: c.width + 2, h: c.height + 2 })),
    );
  } catch (e) {
    if (e instanceof PngError) throw new ActionError(`No screenshot: the picture came as ${e.message}, which cannot be boxed. Read the screen with sap_look.`);
    throw e;
  }
}
