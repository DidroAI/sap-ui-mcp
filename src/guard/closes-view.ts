/** Which button texts close a part of the screen and nothing else: Fiori's and Web Dynpro's rule. */
import { viewCloser } from "./safe-text.js";
/**
 * What "Close" may name and still only close a part of the screen (a dialog, a window, a column, the full screen mode),
 * and the articles between. Fiori's own list, which Web Dynpro shares: a page's header, area and section are on it;
 * SAP GUI's list, log, program and transaction (guard/safe-text.ts) are not.
 */
const VIEW_PARTS = [
  ..."dialog|window|popup|pop-up|popover|panel|side panel|pane|column|page|tab|view|full screen|fullscreen|full-screen|screen|mode|menu|bar|toolbar|sidebar|header|area|section".split("|"),
  ..."dialogfenster|fenster|vollbild|vollbildmodus|modus|spalte|seite|registerkarte|ansicht|bereich|seitenbereich|kopfbereich|detailbereich|navigationsbereich|filterbereich|inhaltsbereich|seitenleistenbereich|menü|leiste".split("|"),
  ..."dialogue|fenêtre|plein écran|colonne|onglet|vue|panneau|volet|barre|zone".split("|"),
  ..."diálogo|ventana|pantalla completa|pantalla|modo|columna|página|pestaña|vista|menú|barra|área|sección".split("|"),
  ..."the|this|of|das|den|die|dieses|diese|der|la|le|les|ce|cette|de|du|des|el|los|las|este|esta|del".split("|"),
];
/** A shortcut in parentheses at the end of a text, as SAP writes it: "(Esc)", "(Shift+F3)", "(Strg+F4)". A letter alone needs a modifier. */
const MOD = "(?:Ctrl|Control|Strg|Shift|Umsch|Umschalt|Alt)";
const SHORTCUT_END = new RegExp(`\\(\\s*(?:(?:${MOD}\\s*\\+\\s*)*(?:F(?:[1-9]|1[0-9]|2[0-4])|Enter|Return|Escape|Esc|Tab)|(?:${MOD}\\s*\\+\\s*)+[A-Z0-9])\\s*\\)\\s*$`, "i");
/**
 * "Close", "Close Dialog", "Exit Full Screen Mode", "Fenster schließen" close a part of the screen: every word
 * besides the exit word names one (guard/safe-text.ts viewCloser), or is a safe word that does ("Close Details",
 * "Fermer l'aperçu"; also a list's layout and its selection criteria). "Close Order", "Close Previous Period",
 * "Close Task and Show Next", "Auftrag beenden" act on the object they name; so does what a parenthesis adds
 * ("Close (Posting Period)"): only a shortcut is left out ("Close (Esc)").
 */
export const closesView = viewCloser(
  VIEW_PARTS,
  ["display", "help", "show information", "value help", "filter", "sort", "list layout", "print preview", "preview", "find", "selection criteria and variants"],
  SHORTCUT_END,
);
