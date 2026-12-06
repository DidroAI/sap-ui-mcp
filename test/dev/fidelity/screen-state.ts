/**
 * Where a classic capture landed, and how to get past the popups SAP shows on
 * first use of a transaction (SAP-1 audit harness).
 *
 * The first audit run stopped on such popups in front of the target screen
 * (VA02 "Information", FB60 "Enter Company Code", KS03/KSB1 "Set Controlling
 * Area", CJ20N "Project Builder: Options"). The views were accurate for the
 * state they showed, but not of the target. The runners now clear those
 * popups before the capture, and write the outcome to `meta.json` as
 * `readiness`, which `--skip-existing` requires.
 *
 * Every action returned here passes `assertSafeAction`: Enter, Escape, or a
 * value typed into the popup's own field. "Save as User Parameters" is never
 * pressed.
 */
import { normalizeAction } from "../../../src/core/action.js";
import type { Driver } from "../../../src/core/types.js";
import { assertSafeAction } from "./corpus.js";
import type { AuditAction, AuditMethod, ClassicScreenSpec, ScreenRecord } from "./types.js";

export interface Popup {
  title: string;
  /** The popup's lines, after its WINDOW line. */
  lines: string[];
}

export interface Readiness {
  ready: boolean;
  reason?: string;
  /** Titles of the first-use popups cleared before the capture. */
  dismissed?: string[];
}

/**
 * Organisational values typed into first-use popups. The defaults are keys
 * of a demo system; set them for another system.
 */
export interface PopupValues {
  controllingArea: string;
  companyCode: string;
}

export function popupValuesFromEnv(env: Record<string, string | undefined> = process.env): PopupValues {
  return {
    controllingArea: env.SAP_AUDIT_KOKRS?.trim() || "1000",
    companyCode: env.SAP_AUDIT_BUKRS?.trim() || "1000",
  };
}

/** The topmost popup of a Web GUI or SAP GUI Scripting view (`WINDOW wnd[N]`, N > 0), or of a DIAG view (`WINDOW N popup`). */
export function topPopup(view: string): Popup | undefined {
  const lines = view.split("\n");
  let start = -1;
  let title = "";
  for (let i = 0; i < lines.length; i++) {
    const m = /^WINDOW (?:wnd\[([1-9]\d*)\]|([1-9]\d*) popup)\s+"([^"]*)"/.exec(lines[i] ?? "");
    if (m) {
      start = i;
      title = m[3] ?? "";
    }
  }
  if (start < 0) return undefined;
  return { title, lines: lines.slice(start + 1) };
}

/** Title of the main window. */
export function mainTitle(view: string): string {
  return /^WINDOW (?:wnd\[0\]|0)\s+"([^"]*)"/m.exec(view)?.[1] ?? "";
}

interface PopupButton {
  id: string;
  label: string;
}

function buttonsOf(popup: Popup): PopupButton[] {
  const out: PopupButton[] = [];
  for (const line of popup.lines) {
    const m = /^(\S+)\s+button\s+(.+)$/.exec(line.trim());
    if (m?.[1] && m[2]) out.push({ id: m[1], label: m[2] });
  }
  // DIAG lists a popup's buttons on one line: "toolbar: Continue (Enter) | Cancel (F12)".
  for (const line of popup.lines) {
    const m = /^toolbar:\s+(.+)$/.exec(line.trim());
    if (!m?.[1]) continue;
    for (const label of m[1].split(" | ")) out.push({ id: "", label });
  }
  return out;
}

/** The id of the first editable field in the popup whose id matches `name`. */
function editableField(popup: Popup, name: RegExp): string | undefined {
  for (const line of popup.lines) {
    const m = /^(\S+)\s+field\s.*\(edit\)/.exec(line.trim());
    if (m?.[1] && name.test(m[1])) return m[1];
  }
  return undefined;
}

function hasEditableField(popup: Popup): boolean {
  return popup.lines.some((l) => /^\S+\s+field\s.*\(edit\)/.test(l.trim()) || /=\[[^\]]*\]/.test(l));
}

const CONTINUE = /\bContinue\b.*\(Enter\)|^Continue$|\bOK\b.*\(Enter\)/i;

/**
 * What clears a first-use popup, or undefined when the popup is not one this
 * harness knows (it then stays, and readiness says so).
 */
export function firstUsePopupActions(popup: Popup, values: PopupValues): AuditAction[] | undefined {
  const title = popup.title;
  const buttons = buttonsOf(popup);
  // A popup that asks about saving, posting, deleting or logging off is never a first-use popup.
  if (/\b(?:save|post|delete|log\s*off)\b/i.test(`${title}\n${popup.lines.filter((l) => !/\bbutton\b|^toolbar:/.test(l.trim())).join("\n")}`)) {
    return undefined;
  }

  if (/Set Controlling Area/i.test(title)) {
    const field = editableField(popup, /SVALD-VALUE|KOKRS/i);
    if (!field) return undefined;
    // Enter only: "Save as User Parameters" (F5) would write the user's parameters.
    return [
      { do: "set", id: field, value: values.controllingArea },
      { do: "key", key: 0 },
    ];
  }

  if (/Enter Company Code|Company Code/i.test(title)) {
    const field = editableField(popup, /BUKRS/i);
    if (!field) return undefined;
    return [
      { do: "set", id: field, value: values.companyCode },
      { do: "key", key: 0 },
    ];
  }

  // CJ20N "Project Builder: Options": "Do not set options (Escape)" opens the workbench with standard settings.
  const skip = buttons.find((b) => /\bDo not set\b|\bSkip\b|\bNot now\b|\bLater\b/i.test(b.label) && !/\bsave\b/i.test(b.label));
  if (skip) return [{ do: "key", key: 12 }];

  // Information or warning messages ("Consider the subsequent documents", "Sales area ... redetermined").
  if (!hasEditableField(popup) && buttons.some((b) => CONTINUE.test(b.label))) {
    return [{ do: "key", key: 0 }];
  }
  return undefined;
}

/**
 * Whether a classic view shows the target: no popup left on top (unless the
 * spec captures one on purpose), and the spec's `expect` text when it has one.
 */
export function classicReadiness(view: string, spec: Pick<ClassicScreenSpec, "popupExpected" | "expect">): Readiness {
  if (!view.trim()) return { ready: false, reason: "empty view" };
  const popup = topPopup(view);
  if (popup && !spec.popupExpected) {
    return { ready: false, reason: `popup "${popup.title}" on top of the target` };
  }
  if (spec.expect && !new RegExp(spec.expect, "im").test(view)) {
    return { ready: false, reason: `view lacks /${spec.expect}/ (title "${mainTitle(view)}")` };
  }
  return { ready: true };
}

/**
 * Clears first-use popups until none is left, the popup is one this harness
 * does not know, or `max` rounds have passed. Returns the titles cleared and
 * the last view.
 */
export async function dismissFirstUsePopups(
  driver: Driver,
  values: PopupValues,
  opts: { max?: number; look: () => Promise<string>; act?: (action: AuditAction) => Promise<unknown>; pause?: number },
): Promise<{ dismissed: string[]; view: string; warnings: string[] }> {
  const dismissed: string[] = [];
  const warnings: string[] = [];
  const act = opts.act ?? ((a: AuditAction) => driver.act(normalizeAction(a)));
  let view = await opts.look().catch(() => "");
  for (let round = 0; round < (opts.max ?? 4); round++) {
    const popup = topPopup(view);
    if (!popup) break;
    const actions = firstUsePopupActions(popup, values);
    if (!actions) break;
    for (const a of actions) {
      assertSafeAction(a);
      try {
        await act(a);
      } catch (e) {
        warnings.push(`first-use popup "${popup.title}": ${JSON.stringify(a)} -> ${(e as Error).message.split("\n")[0]}`);
      }
    }
    dismissed.push(popup.title);
    await new Promise((r) => setTimeout(r, opts.pause ?? 600));
    const next = await opts.look().catch(() => "");
    if (next === view) break;
    view = next;
  }
  return { dismissed, view, warnings };
}

/**
 * True when an earlier capture can be kept: it ran, has a view, and the runner
 * judged it to show the target. Captures from before readiness was recorded
 * (some of them shell-only Fiori pages) are retaken.
 */
export function captureIsReusable(meta: Partial<ScreenRecord> | undefined, method: AuditMethod): boolean {
  if (!meta || meta.ok !== true || (meta.metrics?.compactChars ?? 0) <= 0) return false;
  const r = meta.readiness;
  if (!r || r.ready !== true) return false;
  if (method === "fiori" && (r.appLines ?? 0) < 3 && !/frame rendered/.test(r.reason ?? "")) return false;
  return true;
}
