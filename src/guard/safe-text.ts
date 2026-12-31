/**
 * Does a safe word make a label safe? The rule every surface shares: a label
 * with a safe word (guard/words.ts SAFE_WORDS: Display, Close, Details...) is
 * safe only when nothing else in it says it does more.
 * - A word for a function that acts outweighs it (actWord): "Print Overview",
 *   "Copy Details", "Execute Check", "Close Period". A preview shows what
 *   would be printed or issued and issues nothing ("Print preview", "Header
 *   output preview", "Ausgabevorschau"); an act word beside it still counts
 *   ("Preview and print", "Print without preview").
 * - "Close" leaves the screen alone only when every other word names a part
 *   of the screen ("Close", "Close Dialog", "Fenster schließen"). "Close
 *   Order", "Close Task and Show Next" act on what they name.
 * - A verb that changes what the safe word names decides: "Purge History", "Reset Status", "Maintain Details". Taking
 *   back what is only the view's stays safe ("Reset Filter", "Undo Sorting of Selection Fields": changesWhatItNames).
 * - Only a key at its end is taken off a label ("Display   (F7)", "Expand Items
 *   Ctrl+F3"). Other text in parentheses is read with the rest: a tooltip there counts.
 */
import { YES_WORDS } from "./assess-helpers.js";
import { actWord, commitWord, JOINED_RE, languageCovered, outsidePreview, plainText, safeCode, SAFE_WORDS, SHOW_FIRST_RE, SHOW_LAST_RE, safeMeaning, safeWord, withoutTerms, spaced as clean } from "./words.js";

/** A search button's label without its key ("Start   (F8)") and without "Start" alone, which there only starts the search. */
export const searchLabel = (s: string | undefined) => clean(s).replace(/\([^()]*\)\s*$/, "").trim().replace(/^start$/i, "");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The words of these rows of SAFE_WORDS, as patterns. */
const wordsOf = (...means: string[]) =>
  SAFE_WORDS.filter((r) => means.includes(r.means))
    .flatMap((r) => Object.values(r.words).flatMap((ws) => ws ?? []))
    .map((w) => escapeRe(w).replace(/ /g, "\\s+"));

/** The same of these languages only, as one pattern. */
const wordsIn = (languages: readonly ("en" | "de")[], ...means: string[]) =>
  `(?:${SAFE_WORDS.filter((r) => means.includes(r.means))
    .flatMap((r) => languages.flatMap((l) => r.words[l] ?? []))
    .map((w) => escapeRe(w).replace(/ /g, "\\s+"))
    .join("|")})`;

/** A modifier of a key combination: "Ctrl+", "Shift+", "Strg+". */
const MODIFIER = "(?:ctrl|strg|control|shift|umsch|umschalt|alt|maj|mayús|mayus)\\s*\\+\\s*";
const KEY = "(?:f\\d{1,2}|enter|eingabe|entrée|intro|esc|escape|page\\s*up|page\\s*down|bild\\s*(?:↑|↓|auf|ab|hoch|runter)|pos1|home|end|entf|del|tab|[a-z0-9])";
/**
 * A key at the end of a label: in parentheses, "(F8)", "(Ctrl+S)", "(Shift+F3)", "(Enter)", "(Strg+Bild↑)"; or
 * without them, a combination with a modifier after a space, as ME2xN's item area buttons give it ("Expand Items
 * Ctrl+F3", gate 2026-12-07 P3: "F3" was read as a word beside the safe one). Only keys, never other words.
 */
const SHORTCUT = new RegExp(`(?:\\(\\s*(?:${MODIFIER})*${KEY}\\s*\\)|(?<=\\s)(?:${MODIFIER})+${KEY})\\s*$`, "iu");

/** A label without the key it names at its end: "Display   (F7)" -> "Display". Any other parentheses stay. */
export const withoutShortcut = (text: string | undefined) => clean(text).replace(SHORTCUT, "").trim();

/** The modifiers SHORTCUT knows, in SAP's English: "Strg" is Ctrl, "Umsch", "Maj" and "Mayús" are Shift. */
const MODIFIER_NAME: Record<string, string> = { ctrl: "ctrl", strg: "ctrl", control: "ctrl", shift: "shift", umsch: "shift", umschalt: "shift", maj: "shift", mayús: "shift", mayus: "shift", alt: "alt" };
const KEY_NAME: Record<string, string> = { eingabe: "enter", entrée: "enter", intro: "enter", esc: "escape", pos1: "home", entf: "del" };

/**
 * The key a label names at its end, the one withoutShortcut takes off, in SAP's English: "Anzeigen Strg+S" ->
 * "Ctrl+S", "Display   (Umsch+F3)" -> "Shift+F3", "Back (F3)" -> "F3". One parser for both, so a key taken off
 * a label is always read as its key (a Save key is Save in every language).
 */
export function labelKey(text: string | undefined): string | undefined {
  const m = SHORTCUT.exec(clean(text));
  if (!m) return undefined;
  const parts = m[0].replace(/[()\s]/g, "").toLowerCase().split("+");
  const key = parts.pop() ?? "";
  const mods = [...new Set(parts.map((p) => MODIFIER_NAME[p] ?? p))].sort((a, b) => ["ctrl", "shift", "alt"].indexOf(a) - ["ctrl", "shift", "alt"].indexOf(b));
  const k = KEY_NAME[key] ?? key;
  const name = /^bild/.test(k) ? (/[↑]|auf|hoch/.test(k) ? "pageup" : "pagedown") : k;
  return [...mods.map((x) => x[0]!.toUpperCase() + x.slice(1)), name.length === 1 || /^f\d/.test(name) ? name.toUpperCase() : name[0]!.toUpperCase() + name.slice(1)].join("+");
}

/** Does the key at the end of a label save ("... Ctrl+S", "... (Strg+S)")? Its words then cannot make it safe. */
export const labelSaves = (text: string | undefined): boolean => labelKey(text) === "Ctrl+S";

/**
 * "Display Job Log", "Show Print Requests", "Jobprotokoll anzeigen": a label
 * that leads with a display verb (or ends with one, in German), joins no
 * second verb, and whose every act word only qualifies the record it shows
 * (log, details, overview, requests, status, list, history, messages, flow, date). Those
 * act words name what is shown, not what is done. "Display Output" and
 * "Display Background Jobs" keep theirs: the act word is the object itself.
 */
const SHOWN_NOUN = "logs?|details?|overview|requests?|status|list|history|messages?|flow|documents?|dates?|protocol|journal|historial|protokoll|detalles?";
const SHOWN_PAIR_RE = new RegExp(`(?<![\\p{L}\\p{N}])(\\p{L}+)\\s+(?:${SHOWN_NOUN})(?![\\p{L}\\p{N}])`, "giu");
const SHOWN_COMPOUND_RE = /(?<![\p{L}\p{N}])\p{L}+(?:protokoll|übersicht|liste|historie|status|details?)(?![\p{L}\p{N}])/giu;
const withoutShownRecords = (text: string): string => {
  if (!(SHOW_FIRST_RE.test(text) || SHOW_LAST_RE.test(text)) || JOINED_RE.test(text)) return text;
  return text.replace(SHOWN_PAIR_RE, (m: string, word: string) => (actWord(word) ? m.slice(word.length) : m)).replace(SHOWN_COMPOUND_RE, " record ");
};

/**
 * F8 and F2 are counted safe (guard/words.ts SAFE_VKEYS): on a selection screen F8 is Execute, and a report reads;
 * F2 is Choose, which opens what the cursor is on. But both are the program's own keys: a program may bind any
 * function to them ("Settle (F8)", "Process (F8)" in SM35, "Process (F2)"). So the key decides for the button or
 * key bound to it only where the words say no more than the key's own name (ownKeyDecides):
 * - F8: Execute and what it runs: "Execute", "Execute Report", "Execute Transaction" (SUIM), "Test/Execute" (SE37),
 *   "Online" (SE16N), "List" (SM12), "Test" (SE51); Change or Edit alone, or with an object known to switch to
 *   change mode (CHANGE_MODES): "Change (F8)" (XD03's initial popup), "Change Element" (MD04), "Edit cost element"
 *   (FS00); Save is a step of its own. Any other object decides by itself ("Change Price", "Change Password": a write).
 * - F2: F8's names, or Choose, Select, Details, Navigate, Analysis or Item and the objects they name (NAMED), no
 *   other word: "Choose", "Selection Options", "Item Detail", "Select Individual Object", "Analyze session".
 *   "Settle Item (F2)" is not: "settle" is on neither list.
 * - No words at all: F2 opens what the cursor is on (a list's line, a table's row), and stays safe. F8 with no
 *   words (no button, an icon alone) is trusted only on a selection screen (SELECTION_SCREEN_ID): anywhere else
 *   it may be any function, and the screens of SAP's own dialogs bind one there without a button (DIAG reads
 *   "Execute Search" on VA03's initial screen, "Mass Processing" in SE14, "Create" in SM59).
 * On SAP GUI and DIAG, Execute is also known in it, nl, ja and other languages SAP ships (EXECUTES_ELSEWHERE);
 * in a language none of these name, F8 with words decides by them, and words not known to be safe are a write.
 * Any other words decide by themselves (a safe word, or else a write), on every surface. A commit word is judged
 * before the key everywhere ("Change Status", "Release"). The system toolbar's keys (Enter, Back, Exit, Cancel,
 * paging, find) are SAP's own and still decide by the key.
 */
const EXECUTES = new Set("execute|ausführen|exécuter|ejecutar|test|testen|tester|probar|online|list|liste|lista".split("|"));
/**
 * Execute in logon languages the word tables do not cover. SAP GUI and DIAG ran F8 there before the rule
 * above, so they still do (ownKeyDecides); Web GUI, which judges such a language by Back, Exit and Cancel only, does not.
 */
const EXECUTES_ELSEWHERE = new Set("esegui|eseguire|uitvoeren|wykonaj|spustit|provést|végrehajtás|suorita|utför|udfør|utfør|yürüt|выполнить|执行|執行|実行|실행".split("|"));
const PROGRAM_WORDS = new Set(["program", "programm", "programme", "programa", "report", "bericht", "rapport", "informe", "environment", "transaction", "transaktion", "transacción"]);
const CHANGES = new Set(["change", "edit", "ändern", "bearbeiten", "modifier", "modificar", "editar"]);
/** What Change or Edit on F8 may name and still only switch to change mode: MD04's element, FS00's cost element. */
const CHANGE_MODES = new Set(["", "element", "cost element", "kostenart"]);
const PICKS = new Set(
  "choose select selection pick detail details navigate analysis analyze analyse item auswählen auswahl wählen navigieren analysieren choisir sélectionner sélection détail détails naviguer analyser seleccionar selección elegir detalle detalles navegar analizar análisis".split(" "),
);
/** What Change, Edit and F2's names may name besides themselves: objects and the words between, never a verb. */
const NAMED = new Set(
  "options individual object session element of condition document item line entry list cost selected messages the a optionen objekt einzelobjekt element position positionen zeile eintrag beleg der die das des von options objet élément poste ligne entrée de du des la le les opciones objeto elemento posición línea entrada documento del el los las".split(" "),
);

/** A label's words, bare: "Execute   (F8)" -> "execute", "Close  (Period close)" -> "close period close". */
const bareWords = (text: string | undefined): string =>
  withoutShortcut(plainText(text))
    .replace(/[()]/g, " ")
    .replace(/\.\.\.|…/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Bare words (lower case, one space) that are F8's own name: "execute", "execute report", "test/execute", "change element". */
export function namesF8(words: string, elsewhere = false): boolean {
  const w = words.split(/[\s/]+/).filter(Boolean);
  const executes = (x: string) => EXECUTES.has(x) || (elsewhere && EXECUTES_ELSEWHERE.has(x));
  if (w.some(executes) && w.every((x) => executes(x) || PROGRAM_WORDS.has(x))) return true;
  // Change or Edit alone, or with an object known to switch to change mode ("Change Element", "Element ändern").
  if (CHANGES.has(w[0] ?? "")) return CHANGE_MODES.has(w.slice(1).join(" "));
  if (CHANGES.has(w[w.length - 1] ?? "")) return CHANGE_MODES.has(w.slice(0, -1).join(" "));
  return false;
}

/**
 * The names SAP gives Enter's function that are not safe words themselves: "Copy (Enter)" (a hit list, S/4's
 * Change Layout), "Adopt (Enter)" (ALV's Change Layout on ECC: the English of "Übernehmen", as "Copy" is on other
 * releases). Bare words, as namesF8 takes them. They are only Enter where the popup is a list's view dialog or a
 * value help's hit list (each surface's enterNamesHold): in SE38's "Copy Program" popup Enter copies the program.
 */
const ENTER_NAMES = new Set(["copy", "adopt", "übernehmen", "copier", "reprendre", "copiar", "aceptar"]);
export const namesEnter = (words: string): boolean => ENTER_NAMES.has(words);
/** Every text given is empty or Enter's own name (namesEnter): "Copy   (Enter)". */
export const onlyEnterNames = (...texts: (string | undefined)[]): boolean => {
  const words = texts.map(bareWords).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length > 0 && words.every(namesEnter);
};

/**
 * The ABAP Workbench's popup "Target language for translation" (Goto > Translation in SE91, SE11, SE38...): its
 * target language field is RSETX-TARG_LANGU, in every logon language. Its Enter button, "Translate (Enter)", opens
 * the translation editor (SE63) on the object and saves nothing: a translation is saved there, by its own Save. The
 * word alone is no safe word: "Translate" elsewhere may run a currency translation (AW01N's "Translate currency
 * amounts", consolidation's translation tasks), so only this popup's Enter is read as opening the editor.
 */
export const TRANSLATION_TARGET_FIELD = /^wnd\[[1-9]\d*\]\/usr\/ctxtRSETX-TARG_LANGU$/;
const TRANSLATE_NAMES = new Set(["translate", "übersetzen", "traduire", "traducir"]);
/** Every text given is empty or "Translate" (namesF8's bare words), and one is: "Translate   (Enter)". */
export const onlyTranslates = (...texts: (string | undefined)[]): boolean => {
  const words = texts.map(bareWords).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length > 0 && words.every((w) => TRANSLATE_NAMES.has(w));
};

/**
 * The function that switches a screen between display and change mode, and nothing else: "Switch Between Display
 * and Change (F6)" (BP), "Display <-> Change" (VA02, ME23N), "Anzeigen <-> Ändern", "Afficher <-> Modifier". The rule
 * for a change-mode switch is F8's (namesF8: "Change (F8)", "Change Element"): it saves nothing, Save is a step of its
 * own. To change mode SAP locks the object, as "Change (F8)" does; to display mode it releases the lock, and with
 * unsaved input it first asks whether to save, a popup the guard judges on its own (commitQuestion).
 * Every word must be a display word, a change word or the words that join them, with one of each.
 */
const MODE_DISPLAY = new Set("display anzeigen afficher visualiser visualizar mostrar".split(" "));
const MODE_GLUE = new Set(
  "switch toggle between and or mode to <-> <=> -> <- ↔ - wechseln umschalten zwischen und oder modus basculer entre et ou mode cambiar alternar y o modo".split(" "),
);
/** Bare words (namesF8's) that are the display/change switch's own name. */
const switchName = (words: string): boolean => {
  const w = words.split(/[\s/]+/).filter(Boolean);
  return w.some((x) => MODE_DISPLAY.has(x)) && w.some((x) => CHANGES.has(x)) && w.every((x) => MODE_DISPLAY.has(x) || CHANGES.has(x) || MODE_GLUE.has(x)) && !actsIn(words);
};
/** Every text given is empty or the display/change switch's own name, and one is: "", "Switch Between Display and Change   (F6)". */
export const switchesMode = (...texts: (string | undefined)[]): boolean => {
  const words = texts.map(bareWords).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length > 0 && words.every(switchName);
};

/** What a selection screen's own button that runs the report may be named, besides the report: "Execute", "Run", "Start", "Online". */
const RUNS = new Set("execute|run|start|online|ausführen|starten|exécuter|lancer|démarrer|ejecutar|iniciar".split("|"));
const RUN_FILLERS = new Set(["the", "test", "den", "das", "die", "le", "la", "el"]);
/** What running a selection screen's report may also be called: its search, selection, query or simulation. */
const RUN_NAMES = new Set("search|selection|query|simulation|suche|selektion|abfrage|recherche|sélection|requête|búsqueda|selección|consulta|simulación".split("|"));
/** Every text given (a label, its tooltip) is empty or names running the report and nothing else: "Execute", "Run the report". */
export const runsReport = (...texts: (string | undefined)[]): boolean => {
  const words = texts.map(bareWords).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return (
    words.length > 0 &&
    words.every((t) => {
      const w = t.split(/[\s/]+/).filter(Boolean);
      return w.some((x) => RUNS.has(x)) && w.every((x) => RUNS.has(x) || PROGRAM_WORDS.has(x) || RUN_FILLERS.has(x) || RUN_NAMES.has(x));
    })
  );
};

/** "Execute", "Ausführen", "Exécuter", "Ejecutar", "Start", "Run": what F8 does on a selection screen (it runs the report). */
const EXECUTE_RE = /(?<![\p{L}\p{N}])(?:execute|exec\.?|run|start|ausführen|exécuter|ejecutar)(?![\p{L}\p{N}])/giu;
/**
 * The word that acts in the texts of a safe key's button or key, Execute aside (F8 runs the selection): "Print" in
 * "Print (Enter)", "Copy" in "Copy (F2)". The scripting and DIAG surfaces hold such a key back.
 */
export const keyActs = (...texts: (string | undefined)[]): string | undefined => actsIn(texts.map(withoutShortcut).join(" ").replace(EXECUTE_RE, " "));

/** Bare words that are F2's own name: F8's, or "choose", "selection options", "item detail", "analyze session". */
export function namesF2(words: string, elsewhere = false): boolean {
  if (namesF8(words, elsewhere)) return true;
  const w = words.split(/[\s/]+/).filter(Boolean);
  return w.some((x) => PICKS.has(x)) && w.every((x) => PICKS.has(x) || NAMED.has(x)) && !actsIn(words);
}

/**
 * The id or name of a generated selection screen's element: the label of a parameter or a select-option,
 * "%_S_KUNNR_%_APP_%-TEXT" (SAP GUI and Web GUI ids end with it, DIAG names are it).
 */
export const SELECTION_SCREEN_ID = /_%_APP_%-/;

/**
 * Does the key (2 or 8) decide for the control bound to it, or for itself where no control is? Only where each
 * of its texts is empty or the key's own name (namesF8, namesF2, Execute known in more languages: SAP GUI and
 * DIAG); with no words at all, F8 only on a selection screen (`selectionScreen`). Any other key: yes.
 */
export function ownKeyDecides(vkey: number, selectionScreen: boolean, ...texts: (string | undefined)[]): boolean {
  if (vkey !== 2 && vkey !== 8) return true;
  const words = texts.map(bareWords).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (!words.length) return vkey === 2 || selectionScreen;
  return words.every((w) => (vkey === 8 ? namesF8(w, true) : namesF2(w, true)));
}

/**
 * Does the text name a function that acts (actWord), a preview's own words aside? The word, or undefined. An act
 * word that only names the record a display verb shows ("Display Job Log": withoutShownRecords) is not one, except
 * with `shownRecords` false: Web GUI's own rule (surfaces/webgui/assess.ts safeText), which weighs every act word and so
 * holds back more; it has not been given the shown-records rule, and giving it would let more run there.
 */
export const actsIn = (text: string | undefined, shownRecords = true): string | undefined => {
  const t = outsidePreview(clean(text));
  return actWord(shownRecords ? withoutShownRecords(t) : t);
};

/** "Exit", "Close", "Schließen", "Cerrar", "Fermer": SAFE_WORDS "exit". */
const EXIT_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${wordsOf("exit").join("|") || "(?!)"})(?![\\p{L}\\p{N}])`, "giu");
/** The first exit word of a text ("Close", "Schließen"), as it is written; undefined when it has none. */
export const exitWord = (text: string): string | undefined => text.match(EXIT_RE)?.[0];
/** The text with each of its exit words a space. */
export const withoutExits = (text: string): string => text.replace(EXIT_RE, " ");

/**
 * Does every word of a label besides its exit words name a part of the screen (`parts`, or the safe words of the
 * rows `safeMeans` names, or a German compound that names a view)? "Close", "Close Dialog", "Fenster schließen" do;
 * "Close Order", "Close Previous Period" do not. Each surface names what a screen of its own has: core's list
 * (SAP GUI, Web GUI's core rule, DIAG) and Fiori's (Fiori, Web Dynpro: surfaces/fiori/risk.ts closesView). `keyAtEnd`: a
 * key the label names at its end, taken off first ("Close (Esc)"), for a surface whose texts still hold it.
 */
export function viewCloser(parts: readonly string[], safeMeans: readonly string[], keyAtEnd?: RegExp): (text: string) => boolean {
  /** Safe words that name a part of the screen ("Close Details", "Close Help"); not "Status", which may be set. */
  const safe = SAFE_WORDS.filter((r) => safeMeans.includes(r.means))
    .flatMap((r) => Object.values(r.words).flatMap((ws) => ws ?? []))
    .filter((w) => !/^(status|statut|estado)$/i.test(w));
  const words = new Set([...parts, ...safe].map((w) => w.toLowerCase()));
  return (text: string): boolean => {
    const all = withoutExits(keyAtEnd ? text.replace(keyAtEnd, "") : text)
      .replace(/(?<![\p{L}])[ld]['’]/giu, " ")
      .split(/[^\p{L}\p{N}-]+/u)
      .filter(Boolean)
      .map((w) => w.toLowerCase());
    for (let i = 0; i < all.length; ) {
      const n = [3, 2, 1].find((k) => i + k <= all.length && (words.has(all.slice(i, i + k).join(" ")) || (k === 1 && VIEW_COMPOUND.test(all[i] ?? ""))));
      if (!n) return false;
      i += n;
    }
    return true;
  };
}

/** German compounds that name a view ("Positionsübersicht", "Detailansicht", "Druckvorschau"); not "-bereich" ("Periodenbereich" is a range of periods). */
const VIEW_COMPOUND = /^\p{L}+(übersicht|anzeige|ansicht|vorschau|informationen?|historie|dokumentation|hilfe|fenster|leiste)$/iu;

/** What "Close" may name and still only close a part of the screen, and the articles between. */
const VIEW_PARTS = [
  ..."dialog|window|popup|pop-up|popover|panel|side panel|pane|column|page|tab|view|full screen|fullscreen|full-screen|screen|mode|menu|bar|toolbar|sidebar|folder|folders|all folders|node|nodes|all nodes|tree|subtree|list|log|program|transaction|application|navigation|navigation area|navigation pane|document overview|item overview|without saving".split("|"),
  ..."dialogfenster|fenster|vollbild|vollbildmodus|modus|spalte|seite|registerkarte|ansicht|seitenbereich|navigationsbereich|menü|leiste|ordner|knoten|baum|liste|protokoll|programm|transaktion|anwendung|ohne sichern|ohne zu sichern|ohne speichern".split("|"),
  ..."dialogue|fenêtre|plein écran|colonne|onglet|vue|panneau|volet|barre|dossier|nœud|arborescence|liste|programme|transaction|application|sans sauvegarder".split("|"),
  ..."diálogo|ventana|pantalla completa|pantalla|modo|columna|página|pestaña|vista|menú|barra|carpeta|nodo|árbol|lista|programa|transacción|aplicación|sin grabar|sin guardar".split("|"),
  ..."the|this|of|das|den|die|dieses|diese|der|la|le|les|ce|cette|de|du|des|el|los|las|este|esta|del".split("|"),
];
/** What joins two functions in one label: "and", "und", "&", "/", ",". */
const PARTS_RE = /(?<![\p{L}\p{N}])(?:and|und|et|y|e|or|oder|ou|o|then|dann)(?![\p{L}\p{N}])|[&+/,;]/iu;

/** Every word of the label besides its exit words names a part of the screen. */
const closesView = viewCloser(VIEW_PARTS, ["display", "help", "show information", "value help", "filter", "sort", "print preview", "preview", "find"]);

/**
 * Two nouns joined by a "/" that name one object, after a display verb: "Display request/task" (SE09, SE10; field
 * test 2026-12-16) shows a transport request or one of its tasks. Only the pairs listed: an unknown word may be a
 * function ("Display G/L/Settle"), so a "/" before it still joins two functions.
 */
const NOUN_PAIRS = new Set(["request/task", "auftrag/aufgabe", "ordre/tâche", "orden/tarea"]);
const NOUN_PAIR_RE = /(?<![\p{L}\p{N}/])(\p{L}+)\/(\p{L}+)(?![\p{L}\p{N}/])/gu;
function nounPairs(text: string): string {
  if (!(SHOW_FIRST_RE.test(text) || SHOW_LAST_RE.test(text))) return text;
  return text.replace(NOUN_PAIR_RE, (m: string, a: string, b: string) => (NOUN_PAIRS.has(m.toLowerCase()) ? `${a} ${b}` : m));
}

/** One of these words, whole. */
const oneOf = (words: string, flags = "iu") => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, flags);

/** What names SAP or its sessions in a label that leaves them. */
const SYSTEM_NAMES = new Set("sap|gui|sapgui|system|session|sessions|sitzung|sitzungen|système|sesión|sesiones|sistema".split("|"));
/** What may stand beside: articles and their like. */
const ALL_OF_IT = new Set("the|this|your|all|das|die|der|diese|alle|le|la|les|l|cette|toutes|el|las|los|esta|todas".split("|"));
const UNSAVED_RE = oneOf("without saving|ohne (?:zu )?(?:sichern|speichern)|sans (?:enregistrer|sauvegarder)|sin (?:guardar|grabar)", "giu");
/**
 * Does a label say that it leaves SAP or closes its sessions, and nothing else: "Exit SAP", "Close All Sessions",
 * "System verlassen", "Yes, exit"? Every word is known, in every reading of an "&". For the answers to a question to log
 * off (guard/popup-questions.ts); elsewhere "Close Session" may close a session of something else.
 */
export function leavesSap(text: string | undefined): boolean {
  const t = withoutShortcut(text);
  if (!t || labelSaves(text)) return false;
  return [plainText(t), t.replace(/&/g, " ")].every((r) => {
    if (exitWord(r) === undefined) return false;
    const rest = withoutExits(r).replace(UNSAVED_RE, " ").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const names = (w: string) => SYSTEM_NAMES.has(w) || YES_WORDS.includes(w);
    return rest.some(names) && rest.every((w) => names(w) || ALL_OF_IT.has(w));
  });
}

/**
 * Verbs that change what they name, no commit words themselves: beside a safe word they decide ("Purge History",
 * "Maintain Status"). Maintaining a list's layouts or variants opens their dialog, where each step is judged. "Pay" before
 * or after a noun of payroll is no verb ("Pay Scale Details", "Base Pay Overview").
 */
const CHANGES_RE = oneOf(
  "purge|overwrite|void|maintain(?!\\s+(?:the\\s+)?(?:(?:display|selection|list)\\s+)?(?:layouts?|variants?)(?![\\p{L}\\p{N}]))|settle|revoke|(?<!(?:sick|base|basic|total|gross|net|overtime|holiday|vacation|severance)\\s)pay(?!\\s+(?:component|element|rate|scale|grade|group|period|date|type|class|level|slip|stub|statement|run)s?(?![\\p{L}\\p{N}]))" +
    "|überschreiben|(?<!(?:layouts?|varianten?)\\s)pflegen|bezahlen|auszahlen|begleichen|widerrufen|purger|écraser|gérer(?!\\s+(?:(?:les?|la)\\s+)?(?:mises?\\s+en\\s+forme|variantes?)(?![\\p{L}\\p{N}]))|payer|révoquer|purgar|depurar|sobre?escribir|mantener(?!\\s+(?:(?:el|las?|los)\\s+)?(?:layouts?|variantes?|disposición|disposiciones)(?![\\p{L}\\p{N}]))|pagar|liquidar|revocar",
);
/** "Selektion zahlen": the verb is the last word in small letters; "Zahlen" names figures. */
const PAYS_LAST_RE = /(?<=\s)zahlen$/u;
/** Maintaining a layout or a variant and nothing of the record joined to it ("Maintain Layout and Status"). */
const MAINTAINS_RE = oneOf("maintain|pflegen|gérer|mantener");
/** Verbs that take back or empty what they name: a filter, a sort order or a selection is only the view's, a status or a history is not. "Empty" also names what is empty ("Hide Empty Columns"). */
const TAKES_BACK_RE = oneOf(
  "reset|undo|clear|wipe|erase|(?<!(?:show|hide|display)\\s)empty(?!\\s+(?:columns?|rows?|lines?|fields?|cells?|values?)(?![\\p{L}\\p{N}]))|restore|revert|roll\\s*back|reopen|recall|initiali[sz]e|zurücksetzen|resetten|initialisieren|aufheben|rücksetzen|wiederherstellen|wiedereröffnen|rückgängig(?:\\s+machen)?|zurücknehmen|leeren|réinitialiser|remettre\\s+(?:[\\p{L}'’-]+\\s+){0,6}?à\\s+zéro|initialiser|défaire|vider|rétablir|restaurer|rouvrir|restablecer|restaurar|reabrir|reinicializar|inicializar|reponer|revertir|deshacer|vaciar",
);
/** The same said with a noun that leads the label ("Remise à zéro du statut"); after another word it only names what is shown ("Historique de réinitialisation"). */
const TAKING_BACK_RE = /^(?:remise\s+à\s+zéro|réinitialisation|rétablissement|reinicio|reinicialización|restablecimiento|(?:zurück|rück)setzung)\s+(?:d['’]|(?:de|du|des|del|der|von|vom)(?![\p{L}\p{N}]))/iu;
/** Safe words that name the view: "Reset Filter", "Undo Sorting of Selection Fields", "Clear Selection". */
const VIEW_ROWS = ["filter", "sort", "list layout", "selection criteria and variants", "choose or select", "find", "totals", "list columns", "expand or collapse"];
const VIEW_NOUN = `(?:${wordsOf(...VIEW_ROWS).join("|")}|sorting|sortierung|suche|recherche|búsqueda|clasificación)`;
const VIEW_NOUN_RE = oneOf(VIEW_NOUN);
/** Safe words that name a record or its data: "Clear History", "Reset Status". */
const RECORD_NOUN = `(?:\\p{L}*(?:übersicht|historie|status|details?)|${wordsOf("show information").join("|")}|détails?|detalles?)`;
const RECORD_NOUN_RE = oneOf(RECORD_NOUN);
/**
 * Where such a word only says which filter, sort order or selection: right before it in English and German ("Status
 * Filter"), or after "of" and its like ("Sorting of Details", "filtre du statut"). In "Status of Selection", "estado de
 * la selección" and "Status and Filter" the status itself is named.
 */
const OF = "(?:(?:of|for|by|von|für|nach|de|du|des|der|del|par|pour|por|para)\\s+(?:(?:the|den|dem|der|die|das|las?|les?|los|el)\\s+)?|d['’]\\s*|de\\s+l['’]\\s*)";
const RECORD_OF_VIEW_RE = oneOf(`(?:${RECORD_NOUN}[\\s-]+)+(?:sorting|sortierung|${wordsIn(["en", "de"], ...VIEW_ROWS)})|${VIEW_NOUN}\\s+${OF}${RECORD_NOUN}`, "giu");
/** A label that leads with a display verb (in German: ends with one) and joins nothing to it. */
const onlyShows = (t: string) => (SHOW_FIRST_RE.test(t) || SHOW_LAST_RE.test(t)) && !JOINED_RE.test(t);
/** The verb of a label that changes something in SAP whatever stands beside it (CHANGES_RE): "Settle", "Purge Data". */
export const changeVerb = (t: string): string | undefined => (onlyShows(t) ? undefined : (CHANGES_RE.exec(t)?.[0] ?? PAYS_LAST_RE.exec(t)?.[0] ?? (JOINED_RE.test(t) && RECORD_NOUN_RE.test(t) ? MAINTAINS_RE.exec(t)?.[0] : undefined)));
/**
 * The verb of a label that changes what its safe word names, or undefined. Not in a label that shows ("Display Reset
 * History"): there it names what is shown, unless something is joined to it ("Display/Maintain Status").
 */
export function changesWhatItNames(t: string): string | undefined {
  if (onlyShows(t)) return undefined;
  const changes = changeVerb(t);
  if (changes) return changes;
  const back = (TAKES_BACK_RE.exec(t) ?? TAKING_BACK_RE.exec(t))?.[0];
  return back && !(VIEW_NOUN_RE.test(t) && !RECORD_NOUN_RE.test(t.replace(RECORD_OF_VIEW_RE, " "))) ? back : undefined;
}
/** changesWhatItNames where the text need hold no safe word, beside an id or a function code: "Clear" alone changes nothing in SAP. */
export const changesRecord = (t: string): string | undefined => changeVerb(t) ?? (RECORD_NOUN_RE.test(t) ? changesWhatItNames(t) : undefined);
/**
 * The whole label names a setting of the run or its output, not the run: "Output Format", "Print Parameters", "Start Date",
 * "Druckparameter". On a selection screen such a button opens the setting.
 */
export const namesSetting = (t: string): boolean =>
  /^(?:(?:default\s+)?printer|drucker|imprimante|impresora|output\s+(?:fields?|control)|startwerte|(?:output|print|execution|run)\s+(?:format|options?|parameters?|settings?)|start\s+(?:date|time)|(?:ausgabe|druck|ausführungs)(?:format|optionen|parameter|einstellungen)|start(?:datum|zeit|uhrzeit)|(?:format|options?|paramètres?)\s+(?:d['’]\s*(?:impression|édition|exécution)|de\s+sortie)|(?:formato|opciones|parámetros)\s+de\s+(?:salida|impresión|ejecución))[\s.…]*$/iu.test(t.trim());
/** "Maintain Selections", the whole label: on a selection screen it opens the criteria. */
export const maintainsSelection = (t: string): boolean => /^(?:maintain\s+(?:selections?|selection\s+criteria)|(?:selektion(?:en)?|selektionskriterien)\s+pflegen|gérer\s+(?:les?\s+|la\s+)?(?:critères\s+de\s+)?sélections?|mantener\s+(?:l[ao]s?\s+)?(?:criterios\s+de\s+)?selecci(?:ón|ones))[\s.…]*$/iu.test(t.trim());

/**
 * Does a safe word make this label safe? `true` when it does; the reason when
 * the label holds a safe word and still does more; undefined when it holds none.
 */
export function safeText(language: string | undefined | null, text: string | undefined): true | string | undefined {
  const t = withoutShortcut(text);
  if (!t) return undefined;
  if (labelSaves(text) && safeMeaning(language, t)) return `its key ${labelKey(text)} is Save`;
  // SAP's "&" may mark a mnemonic ("Ca&ncel") or join two functions ("Details&Assign"): every reading is
  // judged, and a reason from any of them wins.
  const judged = (t.includes("&") ? [plainText(t), t.replace(/&/g, " ")] : [t]).map((r) => safeReading(language, clean(r)));
  return judged.find((r): r is string => typeof r === "string") ?? (judged.includes(true) ? true : undefined);
}

function safeReading(language: string | undefined | null, t: string): true | string | undefined {
  const means = t ? safeMeaning(language, t) : undefined;
  if (!means) return undefined;
  const act = actsIn(t);
  if (act) return `"${act}" names a function that acts beyond the screen`;
  const changes = changesWhatItNames(t);
  if (changes) return `"${changes.toLowerCase()}" may change what the safe word names`;
  const exit = exitWord(t);
  if (exit && !closesView(t)) return `"${exit.toLowerCase()}" with another word may close something in SAP (a period, an order), not the screen`;
  // "Refresh and Settle", "Details and Assign": every part joined to the safe one must be safe or a part of the screen.
  // A "/" or "+" in a term joins nothing ("Other G/L account", "On/Off", "(Ctrl+F10)": withoutTerms). "No" is safe
  // only as the whole label, its tail only declines ("No, do not save"): nothing is joined to it.
  if (means === "no") return true;
  const joined = nounPairs(withoutTerms(t));
  // A key taken out may have been the only safe word ("Settle Ctrl+Enter Order"): the label's own words must hold one.
  if (!safeMeaning(language, joined)) return "only a key in it is a safe word";
  const parts = joined.split(PARTS_RE);
  const other = parts.length < 2 ? undefined : parts.map((x) => x.trim()).find((x) => /\p{L}/u.test(x) && !safeWord(language, x) && !closesView(x));
  if (other !== undefined) return `"${other}" beside the safe word is not known to be safe`;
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

/** "Delete", "Cancel all the" and their like, before what ALV takes out of the view. */
const TAKE_AWAY = "(?:delete|remove|clear|supprimer|effacer|annuler|borrar|eliminar|suprimir|anular|cancelar|excluir|apagar|cancellare|eliminare|annullare)\\s+(?:(?:all|the|tou(?:s|tes)|les?|la|tod[ao]s|el|los|las|os?|as?|tutt[ie]|il|i)\\s+)*";
/** What ALV itself calls some of its functions with a word that writes or acts anywhere else ("Delete Filter", "List Output"). */
const ALV_NAMES: [codes: RegExp, names: RegExp][] = [
  [
    /^&(?:DELETE_FILTER|ILD)$/,
    new RegExp(`^(?:${TAKE_AWAY}(?:filter(?:s|\\s+criteri(?:on|a))?|(?:critères?\\s+de\\s+|criterios?\\s+de\\s+)?filtr(?:es?|os?|i))|(?:alle\\s+)?filter(?:s|kriterien|kriterium)?\\s+(?:löschen|entfernen|verwijderen|wissen))$`, "iu"),
  ],
  [
    /^&SAL$/,
    new RegExp(`^(?:${TAKE_AWAY}(?:selections?|sélections?|selección|selecciones|seleção|seleções|selezion[ei]|marcas)|(?:alle\\s+)?(?:markierung(?:en)?|selektion(?:en)?|auswahl|selecties?)\\s+(?:löschen|aufheben|entfernen|zurücknehmen|verwijderen|opheffen))$`, "iu"),
  ],
  [/^&REFRESH$/, /^(?:update|mettre à jour|atualizar|aggiornare|aggiorna|bijwerken)$/iu],
  [/^&(?:LOAD|OAD|MB_VARIANT)$/, /^(?:cargar|carregar|caricare)\s+(?:la\s+|o\s+|il\s+)?(?:layout|disposición|disposição|variante)$/iu],
  [/^&(?:PRINT_BACK_PREVIEW|RNT_PREV|MB_VIEW)$/, /^(?:list output|listausgabe|(?:édition|sortie)\s+(?:de\s+|de la\s+)?liste|salida\s+de\s+(?:la\s+)?lista|vista\s+(?:preliminar\s+|previa\s+)?de\s+(?:la\s+)?impresión)$/iu],
];
/**
 * Does the function code of a grid's or a tree's toolbar button decide that it only moves or shows (guard/words.ts
 * SAFE_CODES), given its texts (its text and tooltip)? Never against a text that writes or acts.
 * - A code with "&" or "%" is SAP's own and decides beside any other text, in any language.
 * - A plain code (BACK, ENTR, E, PICK) an application may give a function of its own: where it has words of a language the
 *   tables cover, they decide, PICK named as Choose aside (namesF2).
 */
export function codeDecides(language: string | undefined | null, code: string | undefined, ...texts: (string | undefined)[]): boolean {
  if (!safeCode(code)) return false;
  const c = clean(code).toUpperCase().replace(/^=/, "");
  const named = texts.map((t) => withoutShortcut(plainText(t)).replace(/[\s.…]+$/, "")).filter((t) => /[\p{L}\p{N}]/u.test(t));
  if (named.some((t) => (commitWord(t) || actsIn(t) || changesRecord(t)) && !ALV_NAMES.some(([codes, names]) => codes.test(c) && names.test(t)))) return false;
  if (!named.length || /^[&%]/.test(c) || !languageCovered(language)) return true;
  return c === "PICK" && named.every((t) => namesF2(bareWords(t)));
}
