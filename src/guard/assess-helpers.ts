/**
 * Small pieces every surface's assess function builds its verdicts from (src/surfaces/sapgui/assess.ts, src/surfaces/webgui/assess.ts,
 * src/surfaces/diag/index.ts, src/surfaces/fiori/risk.ts, src/surfaces/webdynpro/risk.ts): one copy, so a fix reaches every surface.
 * The rules themselves stay with the surfaces; where they read the same words differently, the difference is a
 * parameter here, with why.
 */
import { ActionError, type Assessment } from "../core/types.js";
import { lastSegment } from "../core/ids.js";

export const commit = (reason: string): Assessment => ({ risk: "commit", reason });
/** Ending the logon: a commit (unsaved data is lost) that the guard also refuses on its own rule (SAP_ALLOW_LOGOFF). */
export const closes = (reason: string): Assessment => ({ risk: "commit", reason, closes: true });
export const notSafe = (what: string) => commit(`${what} is not known to be safe, so it is treated as a write`);
/**
 * An okcode the server cannot read as a transaction, a key or a known function code ("/nVA03 X=1", "=ZPOST"): what it
 * does is unknown, which the guard says as such (guard/guard.ts unknownEffect), not as a write the user saves: no lock,
 * no hand-over (field test 2026-12-15: "/nV/08" was refused as a write that holds "the document" locked).
 */
export const UNCLASSIFIED = (how: string) => `${how} is a command or function code the server cannot classify, so what it does is unknown (a transaction: /n and its code alone, as /nVA03)`;
/**
 * A code alone sent inside a transaction (Assessment.functionCode): SAP runs it as a function code of the screen, and
 * the server cannot classify it (SAP-211). It never guesses what a code means: the same code is a tab on one screen
 * and a menu entry on another (GitHub #236: UER1 opened the tab "Sales" of VA21, not its incompletion log).
 */
export const SCREEN_CODE = (how: string) =>
  `${how} is a function code of this screen, so what it does is unknown (codes differ between screens and systems, and the server does not guess: use its button, tab or menu entry; to open a transaction, /n and its code, as /nVA03)`;
/** A function whose safe word was outweighed (guard/safe-text.ts): a commit that says why. */
export const outweighed = (named: string, why: string) => commit(`${named}: ${why}, so it is treated as a write`);

/**
 * An action that would write and end the logon at once ("Save and Log Off", Yes to "Save the changes before you log
 * off?"). The guard judges writing (SAP_WRITE) and logging off (SAP_ALLOW_LOGOFF) by their own rules and an assessment
 * carries one of them, so it is refused whatever they say: done as two steps, each is judged by its own rule.
 */
export function ending(reason: string, writes: string | undefined): Assessment {
  if (writes)
    throw new ActionError(`Nothing was done: ${reason} would ${writes} and log off at once, and the server lets writing and logging off run only as separate steps. Save on its own first (if writes are allowed), then log off; on a popup, Cancel leaves it.`);
  return closes(reason);
}

/** The function key a toolbar button is bound to, from its id: `wnd[0]/tbar[1]/btn[8]` -> 8. */
export function buttonKey(id: string): number | undefined {
  const m = /^wnd\[\d+\]\/tbar\[\d+\]\/btn\[(\d+)\]$/.exec(id);
  return m ? Number(m[1]) : undefined;
}

/**
 * A control's SAP name: the id's last part without its type prefix and cell index (`.../btnBT_PEIN` -> BT_PEIN).
 * Not view/diff.ts's sapName, which reads only a field's name and gives none for anything else.
 */
export const sapName = (id: string) =>
  lastSegment(id)
    .replace(/^[a-z]+/, "")
    .replace(/\[[\d,]+\]$/, "");

/** A text that is a value, not a word: a document number, a key ("4711000050", "4500001234/10"); not "+1", which may vote or add. */
export const VALUE_TEXT = /^\p{N}[\p{N}\p{P}\s]*$/u;

/** "Yes" in the languages of the word table (guard/words.ts SAFE_LANGUAGES). */
export const YES_WORDS: readonly string[] = ["yes", "ja", "oui", "sí", "si"];
/**
 * A button that says Yes, and nothing else. `more`: words of other languages a surface also takes for Yes. Fiori
 * adds Portuguese and Italian ("sim", "sì"): its dialogs come in any launchpad language and a Yes there is judged by
 * what the dialog says, which fails closed. Web Dynpro keeps to the word table's: a lone Yes there may only
 * acknowledge a popup that informs (navigate), so it takes no word the safe words do not know.
 */
export const yesText = (more: readonly string[] = []) => new RegExp(`^(${[...YES_WORDS, ...more].join("|")})$`, "i");

/**
 * Whether the main window holds a document or input open for change (Assessment.editing), from what a surface read of
 * it: whether its system toolbar was read (`toolbar`), whether Save is on offer there (not greyed out), and whether it
 * is a selection screen or one that runs a search or a report (F8 named Execute in its application toolbar: SE16N), where
 * Save keeps a variant and what is typed are criteria (surfaces/webgui/unsaved.ts, the same rule). Undefined when the toolbar was
 * not read: a missing Save then proves nothing. Text only: no verdict depends on it.
 */
export function editingScreen(f: { toolbar: boolean; save: boolean; selection: boolean }): boolean | undefined {
  if (!f.toolbar) return undefined;
  return f.save && !f.selection;
}

/**
 * F8's button is Execute by its whole name (its text or tooltip, "(F8)" aside): a report or a search runs from this
 * screen (editingScreen). Not "Park (F8)", "Refresh (F8)", nor "Test/Execute (F8)" (SE37's editor, which holds a lock).
 */
export const namesExecute = (...texts: (string | undefined)[]) => texts.some((t) => /^(?:execute|ausführen|exécuter|ejecutar)(?:\s*\(F8\))?$/iu.test(t?.trim() ?? ""));

/**
 * A Save that keeps a variant of the screen's criteria ("Save: Save as Variant (Ctrl+S)" in S/4 SE16N, whose F8 is
 * "Online"): no document is open for change behind it (editingScreen; field test 2026-12-15, "/n releases the lock" on
 * SE16N's selection). Text only.
 */
export const savesVariant = (...texts: (string | undefined)[]) => texts.some((t) => /(?<![\p{L}\p{N}])(?:variant|variante|variantes|varianten)(?![\p{L}\p{N}])/iu.test(t ?? ""));

/** A commit with `editing` (Assessment.editing) when the surface could tell; any other assessment as it is. */
export function withEditing(a: Assessment, editing: boolean | undefined): Assessment {
  return a.risk === "commit" && editing !== undefined && a.editing === undefined ? { ...a, editing } : a;
}

/**
 * The rows of a popup's list that offer a table field to choose: a checkbox, the field's SAP name and its description
 * on one line (SE16's "Select Fields for Selection": "[x] | KUNNR | Customer"). Their cells name fields of the table
 * ("Credit check: Status / block" in T691F, field test 2026-12-17); they say nothing about what the popup does. Cells
 * by their list ids (usr/chk[col,row], usr/lbl[col,row]); `checkbox` says which cells are checkboxes.
 */
export function fieldChoiceRows(cells: { id: string; text: string; checkbox: boolean }[]): Set<string> {
  const at = (id: string) => /\/usr\/(chk|lbl)\[(\d+),(\d+)\]$/.exec(id);
  const boxes = new Set<string>();
  const names = new Set<string>();
  for (const c of cells) {
    const m = at(c.id);
    if (!m) continue;
    if (c.checkbox && m[1] === "chk") boxes.add(m[3]!);
    else if (!c.checkbox && m[1] === "lbl" && /^(?:\/[A-Z0-9_]+\/)?[A-Z][A-Z0-9_]*$/.test(c.text.trim())) names.add(m[3]!);
  }
  return new Set([...boxes].filter((r) => names.has(r)));
}

/** The row of a list cell (usr/lbl[col,row], usr/chk[col,row]), if it is one. */
export const listRow = (id: string): string | undefined => /\/usr\/(?:chk|lbl)\[\d+,(\d+)\]$/.exec(id)?.[1];
