/**
 * `sap-ui-automation pick [<label or id>]` (SAP-48): the control with the cursor, or the one named, as the SDK names
 * it, with ready lines that use its value now:
 *
 *   field "Customer" = "2200" (wnd[0]/usr/ctxtZORD-KUNNR)
 *   sap.field("ctxtZORD-KUNNR")
 *   await sap.set("ctxtZORD-KUNNR", "2200");
 *   await expect(sap.field("ctxtZORD-KUNNR")).toHaveValue("2200");
 *
 * Read from the full view (the daemon reads it, masked, with the focused control's id: cli/daemon.ts). Nothing is
 * sent to SAP. A listed field's value (SAP_MASK_FIELDS) is already MASKED in the view, so in no line.
 */
import { closestText, distance, endsWithId, lastSegment } from "../core/ids.js";
import { masker, MASKED } from "../core/mask.js";
import { generatedId } from "../screen/fiori-screen.js";
import { type Control, handleOn, locate, type ParsedScreen, parseScreen } from "../screen/screen.js";
import { literal as q } from "../screen/code.js";
import { bareLabel, findButton } from "../screen/buttons.js";

const READ_ONLY = /\((?:read-only|disabled)\)/;

/** The control `name` names: by its id (whole, a tail, the field's name), else by its label. Throws when none or several do. */
function named(screen: ParsedScreen, name: string): Control {
  const want = name.trim();
  const byId = locate(screen, want)?.control;
  if (byId) return byId;
  const low = want.toLowerCase();
  const ids = screen.controls.filter((c) => c.id === want || endsWithId(c.id, want) || lastSegment(c.id) === want);
  const labelled = screen.controls.filter((c) => c.label.trim().toLowerCase() === low || (c.type === "button" && bareLabel(c.label).toLowerCase() === low));
  const hits = ids.length ? ids : labelled;
  if (hits.length === 1) return hits[0] as Control;
  if (hits.length > 1) throw new Error(`"${want}" names ${hits.length} controls: ${hits.map((c) => c.id).join(", ")}. Pick one by its id.`);
  // The closest labels and ids, a few letters off at most.
  const near = screen.controls
    .flatMap((c) => [...(c.label ? [{ key: c.label, said: `${c.label} (${c.id})` }] : []), { key: lastSegment(c.id), said: c.id }])
    .map((x) => ({ ...x, d: distance(x.key.toLowerCase(), low) }))
    .filter((x) => x.d <= Math.max(2, Math.floor(want.length / 3)))
    .sort((a, b) => a.d - b.d);
  const close = [...new Set(near.map((x) => x.said))].slice(0, 3);
  throw new Error(`No control "${want}" on this screen${closestText(close)}. Name it by its label or id (sap-ui-automation look --full lists them).`);
}

/**
 * The id code names a control by: its short handle when that finds it alone, else the whole id. Fiori: what follows the
 * app's "--", when no other control on the screen ends with it (the driver refuses a handle several answer to: page/look.ts idsOf).
 */
function handleOf(screen: ParsedScreen, c: Control): string {
  if (screen.surface !== "fiori") return handleOn(screen, c.id) ?? c.id;
  const tail = c.id.includes("--") ? c.id.slice(c.id.lastIndexOf("--") + 2) : "";
  const answers = (id: string) => id === tail || (id.endsWith(tail) && "-:.".includes(id.charAt(id.length - tail.length - 1)));
  return tail && !screen.controls.some((x) => x.id !== c.id && answers(x.id)) ? tail : c.id;
}

/** The lines for `c`: what it is, its locator, and the SDK lines that act on it and check it with its value now. */
function linesOf(screen: ParsedScreen, c: Control): string[] {
  const listed = masker().listed(c.id, c.label);
  const value = listed ? MASKED : c.value;
  const h = q(handleOf(screen, c));
  const label = c.label ? ` "${c.label}"` : "";
  const readOnly = READ_ONLY.test(c.rest);
  const ticked = c.value === "true";
  const out: string[] = [];
  const note = screen.surface === "fiori" && generatedId(c.id) ? [`// ${c.id} is a number UI5 gives anew on each load: a line by it may find another control, or none, next time.`] : [];
  switch (c.type) {
    case "field":
    case "dropdown":
      out.push(`${c.type}${label} = ${q(value)}${readOnly ? ", read-only" : ""} (${c.id})`, ...note, `sap.field(${h})`);
      if (!readOnly) out.push(c.type === "dropdown" ? `await sap.combo(${h}, ${q(value)});` : `await sap.set(${h}, ${q(value)});`);
      out.push(`await expect(sap.field(${h})).toHaveValue(${q(value)});`);
      return out;
    case "checkbox":
    case "radio":
      out.push(`${c.type}${label}, ${ticked ? "ticked" : "not ticked"} (${c.id})`, ...note, `sap.field(${h})`);
      if (!readOnly) out.push(c.type === "radio" ? `await sap.select(${h});` : `await sap.check(${h}, ${ticked});`);
      out.push(`await expect(sap.field(${h}))${ticked ? "" : ".not"}.toBeChecked();`);
      return out;
    case "button": {
      // By its label when that finds it alone (a toolbar's btn[11] is another button on the next screen), else by its id.
      const by = [bareLabel(c.label), c.label].find((l) => l && findButton(screen, l).control?.id === c.id);
      if (by) return [`button${label} (${c.id})`, `sap.button(${q(by)})`, `await sap.button(${q(by)}).press();`];
      return [`button${label} (${c.id})`, ...note, `sap.control(${h})`, `await sap.press(${h});`];
    }
    case "tab":
    case "section":
      return [`${c.type}${label}${c.value === "selected" ? ", selected" : ""} (${c.id})`, ...note, `sap.control(${h})`, `await sap.select(${h});`];
    case "status":
      return [`status bar ${q(c.rest)}`, "sap.status()", `await expect(sap.status()).toHaveText(${q(value)});`];
    case "grid":
    case "table":
    case "tree":
    case "list":
      return [`${c.type}${label} (${c.id})`, ...note, `sap.grid(${h})`];
    default:
      return [`${c.type}${label}${value && value !== c.label ? ` = ${q(value)}` : ""} (${c.id})`, ...note, `sap.control(${h})`, ...(value ? [`await expect(sap.control(${h})).toHaveValue(${q(value)});`] : [])];
  }
}

/**
 * The lines `pick` prints for the control `target` names on the screen of `view` (a full view), or for the one with
 * the cursor (`{ focus }`, the driver's id). Throws an Error that says what to do when there is none.
 */
export function pickLines(view: string, target: string | { focus: string }): string[] {
  const screen = parseScreen(view);
  if (typeof target === "string") return linesOf(screen, named(screen, target));
  const c = screen.controls.find((x) => x.id === target.focus) ?? locate(screen, target.focus)?.control;
  // A table's cell, or a part of a control the view writes inside its parent's line.
  if (!c) return [`${target.focus} (in the view as part of another control)`, `sap.field(${q(handleOn(screen, target.focus) ?? target.focus)})`];
  return linesOf(screen, c);
}
