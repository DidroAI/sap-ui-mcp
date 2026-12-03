/**
 * Does a safe word make a label safe? The rule every surface shares: a label
 * with a safe word (core/words.ts SAFE_WORDS: Display, Close, Details...) is
 * safe only when nothing else in it says it does more.
 * - A word for a function that acts outweighs it (actWord): "Print Overview",
 *   "Copy Details", "Execute Check", "Close Period". A preview shows what
 *   would be printed or issued and issues nothing ("Print preview", "Header
 *   output preview", "Ausgabevorschau"); an act word beside it still counts
 *   ("Preview and print", "Print without preview").
 * - "Close" leaves the screen alone only when every other word names a part
 *   of the screen ("Close", "Close Dialog", "Fenster schließen"). "Close
 *   Order", "Close Task and Show Next" act on what they name.
 * - Only a key in parentheses is taken off a label ("Display   (F7)"). Other
 *   text in parentheses is read with the rest: a tooltip there counts.
 */
import { actWord, SAFE_WORDS, safeWord } from "./words.js";

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The words of these rows of SAFE_WORDS, as patterns. */
const wordsOf = (...means: string[]) =>
  SAFE_WORDS.filter((r) => means.includes(r.means))
    .flatMap((r) => Object.values(r.words).flatMap((ws) => ws ?? []))
    .map((w) => escapeRe(w).replace(/ /g, "\\s+"));

/** A key in parentheses at the end of a label: "(F8)", "(Ctrl+S)", "(Shift+F3)", "(Enter)", "(Strg+Bild↑)". */
const SHORTCUT =
  /\(\s*(?:(?:ctrl|strg|control|shift|umsch|umschalt|alt|maj|mayús|mayus)\s*\+\s*)*(?:f\d{1,2}|enter|eingabe|entrée|intro|esc|escape|page\s*up|page\s*down|bild\s*\S{1,6}|pos1|home|end|entf|del|tab|[a-z0-9])\s*\)\s*$/iu;

/** A label without the key it names at its end: "Display   (F7)" -> "Display". Any other parentheses stay. */
export const withoutShortcut = (text: string | undefined) => clean(text).replace(SHORTCUT, "").trim();

const PREVIEW_WORDS = wordsOf("preview", "print preview");
/**
 * A preview with the words that say what it previews: up to two words before
 * it ("Print preview", "Header output preview"), a German compound
 * ("Ausgabevorschau"), "de impresión" after it ("Vista previa de impresión").
 */
const PREVIEW_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])((?:\\p{L}+[\\s-]+){0,2})\\p{L}*(?:${PREVIEW_WORDS.join("|") || "(?!)"})((?:\\s+(?:of|for|de|del|du|des|d')\\s*(?:la\\s+|l')?\\p{L}+)?)(?![\\p{L}\\p{N}])`,
  "giu",
);
/**
 * The text without its previews: a word for a function that acts which only
 * says what a preview shows ("Print preview") goes with it, any other stays
 * ("Print without preview", "Preview and print", "Execute after preview").
 */
const outsidePreview = (text: string): string =>
  text.replace(PREVIEW_RE, (_m: string, before: string, after: string) => {
    const words = before.split(/[\s-]+/).filter(Boolean);
    while (words.length && actWord(words[words.length - 1])) words.pop();
    return ` ${words.join(" ")} ${actWord(after) ? "" : after} `;
  });

/** Does the text name a function that acts (actWord), a preview's own words aside? The word, or undefined. */
export const actsIn = (text: string | undefined): string | undefined => actWord(outsidePreview(clean(text)));

/** "Exit", "Close", "Schließen", "Cerrar", "Fermer": SAFE_WORDS "exit". */
const EXIT_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${wordsOf("exit").join("|") || "(?!)"})(?![\\p{L}\\p{N}])`, "giu");

/** What "Close" may name and still only close a part of the screen, and the articles between. */
const VIEW_PARTS = [
  ..."dialog|window|popup|pop-up|popover|panel|side panel|pane|column|page|tab|view|full screen|fullscreen|full-screen|screen|mode|menu|bar|toolbar|sidebar|header|area|section".split("|"),
  ..."dialogfenster|fenster|vollbild|vollbildmodus|modus|spalte|seite|registerkarte|ansicht|bereich|seitenbereich|menü|leiste".split("|"),
  ..."dialogue|fenêtre|plein écran|colonne|onglet|vue|panneau|volet|barre|zone".split("|"),
  ..."diálogo|ventana|pantalla completa|pantalla|modo|columna|página|pestaña|vista|menú|barra|área|sección".split("|"),
  ..."the|this|of|das|den|die|dieses|diese|der|la|le|les|ce|cette|de|du|des|el|los|las|este|esta|del".split("|"),
];
/** Safe words that name a part of the screen ("Close Details", "Close Help"); not "Status", which may be set. */
const VIEW_SAFE = SAFE_WORDS.filter((r) => ["display", "help", "show information", "value help", "filter", "sort", "print preview", "preview", "find"].includes(r.means))
  .flatMap((r) => Object.values(r.words).flatMap((ws) => ws ?? []))
  .filter((w) => !/^(status|statut|estado)$/i.test(w));
const VIEW_WORDS = new Set([...VIEW_PARTS, ...VIEW_SAFE].map((w) => w.toLowerCase()));
/** German compounds that name a view ("Positionsübersicht", "Detailansicht", "Druckvorschau"). */
const VIEW_COMPOUND = /^\p{L}+(übersicht|anzeige|ansicht|vorschau|informationen?|historie|dokumentation|hilfe|fenster|bereich|leiste)$/iu;

/** Every word of the label besides its exit words names a part of the screen (VIEW_WORDS). */
function closesView(text: string): boolean {
  const words = text
    .replace(EXIT_RE, " ")
    .replace(/(?<![\p{L}])[ld]['’]/giu, " ")
    .split(/[^\p{L}\p{N}-]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  for (let i = 0; i < words.length; ) {
    const n = [3, 2, 1].find((k) => i + k <= words.length && (VIEW_WORDS.has(words.slice(i, i + k).join(" ")) || (k === 1 && VIEW_COMPOUND.test(words[i] ?? ""))));
    if (!n) return false;
    i += n;
  }
  return true;
}

/**
 * Does a safe word make this label safe? `true` when it does; the reason when
 * the label holds a safe word and still does more; undefined when it holds none.
 */
export function safeText(language: string | undefined | null, text: string | undefined): true | string | undefined {
  const t = withoutShortcut(text);
  if (!t || !safeWord(language, t)) return undefined;
  const act = actsIn(t);
  if (act) return `"${act}" names a function that acts beyond the screen`;
  EXIT_RE.lastIndex = 0;
  const exit = EXIT_RE.exec(t)?.[0];
  if (exit && !closesView(t)) return `"${exit.toLowerCase()}" with another word may close something in SAP (a period, an order), not the screen`;
  return true;
}

/**
 * The same for a control named by several texts (its text and its tooltip):
 * safe when one is and none says it does more. Undefined when none holds a
 * safe word.
 */
export function safeTexts(language: string | undefined | null, ...texts: (string | undefined)[]): true | string | undefined {
  const given = texts.filter((t) => clean(t));
  const judged = given.map((t) => safeText(language, t));
  if (judged.every((r) => r === undefined)) return undefined;
  const why = judged.find((r): r is string => typeof r === "string");
  if (why) return why;
  for (const t of given) {
    const act = actsIn(withoutShortcut(t));
    if (act) return `"${act}" names a function that acts beyond the screen`;
  }
  return true;
}
