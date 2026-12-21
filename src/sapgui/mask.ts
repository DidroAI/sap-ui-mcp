/**
 * Masked screenshots of SAP GUI by scripting: the host (host-lib.ps1,
 * Mask-Walk) says where each password field, and with SAP_MASK_FIELDS each
 * field, text, grid and tree, is on screen; the boxes are drawn here.
 */
import type { Masker } from "../core/mask.js";
import { boxPng, type Box, PngError, pngSize } from "../core/png-box.js";
import { ActionError } from "../core/types.js";
import type { Screen } from "./facts.js";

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

export interface SapGuiMask {
  /** `title`: the window's title; `inner`: where its content starts, below the title bar. */
  window: Rect & { title?: string; inner?: number };
  controls: MaskControl[];
}

/** What the host is asked for: password fields only, or every field the list may name. */
export function maskAsk(m: Masker): "secret" | "all" {
  return m.on ? "all" : "secret";
}

/** Shells drawn by a program of their own: SAP GUI scripting does not say what they show, or not where. */
const OPAQUE = /^(?:ApoGrid|BarChart|Chart|HTMLViewer|Map|NetChart|OfficeIntegration|Picture)$/i;
/** Texts that name something, not a value. */
const CAPTIONS = new Set(["GuiButton", "GuiCheckBox", "GuiRadioButton", "GuiTab"]);

/** Every text of a control as the screen read gives it: a grid's cells, a tree's nodes, an editor's lines. */
function textsOf(v: unknown): string[] {
  if (typeof v === "string") return [v];
  return v && typeof v === "object" ? Object.values(v).flatMap(textsOf) : [];
}

/**
 * The controls to box: password fields; with a list the listed fields, the grids and trees with a listed column or
 * a listed value in them (`screen`: the screen read, which has their content), each other control whose text holds
 * a listed value, and each shell whose content is not known.
 */
export function maskedControls(mask: SapGuiMask, m: Masker, screen?: Screen): MaskControl[] {
  const read = new Map((screen?.windows ?? []).flatMap((w) => w.controls.map((c) => [c.id, c] as const)));
  return mask.controls.filter((c) => {
    if (c.type === "GuiPasswordField") return true;
    if (!m.on) return false;
    if (c.type === "GuiShell") {
      if (OPAQUE.test(c.subType ?? "") || (c.columns ?? []).some((id, i) => m.listedColumn(c.titles?.[i], id)) || m.listedId(c.id)) return true;
      const { grid, tree, editor, text } = read.get(c.id) ?? {};
      return textsOf([grid?.rows, tree?.nodes, editor?.lines, text]).some((t) => m.holds(t));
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

/** The picture with its boxes; refused when the host said nothing of where the fields are. */
export function boxSapGui(png: Buffer, mask: SapGuiMask | undefined, m: Masker, screen?: Screen): Buffer {
  if (!mask) throw new ActionError("No screenshot: SAP GUI did not say where its fields are, so its password and listed fields could not be boxed. Read the screen with sap_look.");
  const w = mask.window;
  const boxes: Rect[] = maskedControls(mask, m, screen);
  if (m.holds(w.title)) boxes.push({ left: w.left, top: w.top, width: w.width, height: Math.max(0, (w.inner ?? w.top + 32) - w.top) });
  if (!boxes.length) return png;
  try {
    const o = pictureOrigin(mask.window, pngSize(png));
    return boxPng(
      png,
      boxes.map((c): Box => ({ x: c.left - o.x - 1, y: c.top - o.y - 1, w: c.width + 2, h: c.height + 2 })),
    );
  } catch (e) {
    if (e instanceof PngError) throw new ActionError(`No screenshot: the picture came as ${e.message}, which cannot be boxed. Read the screen with sap_look.`);
    throw e;
  }
}
