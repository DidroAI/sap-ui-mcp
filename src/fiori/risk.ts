/**
 * What a Fiori action may do to the system: read, navigate or commit.
 *
 * The rule is a table (RULES): the first row that matches the control decides.
 * It reads four things of the control, all found by the in-page reader
 * (ControlFacts in ui5.ts): its id (Fiori elements gives its standard actions
 * stable ids), its press handler names, its text, and its button type with
 * where it sits (page footer, dialog, filter bar, value help).
 *
 * The table fails closed: a button, a menu entry or anything else with a
 * press handler is a commit unless a row says it is safe. Safe by id are the
 * standard actions that do not write (Cancel, Discard, Go, value help, sort,
 * filter...). Safe by text are the words of core/words.ts (Back, Cancel,
 * Display, Find, Refresh, Next, Sort, Filter, Go...), and only when the
 * page's language is one that table covers and no word names a function
 * that acts (Print, Copy, Execute: actWord); in any other language a button
 * is safe by its id alone. OK, Continue, Yes or any other button of a dialog,
 * a message box or a popover is a commit unless the dialog is known to be safe
 * (a message that only tells, with one button; a value help; a filter, sort or
 * layout dialog) or the button declines (No, Cancel, Close), whatever its text
 * asks or says. "Close" is safe only with what names a part of the screen
 * ("Close Dialog", not "Close Previous Period"); a link's press handler only
 * moves when its name says so word for word ("onNavToDetail", not "onReopen",
 * "onPayLinkPress" or a handler with no name), names only the link's own text
 * where that text only shows ("Manage Queries", onManageQueriesPress), or names
 * nothing (no name, a minified one) on a link that shows a value ("4711") or a
 * technical name ("C_SalesOrderQry"). A field's submit handler (Enter) is a
 * commit unless named for searching or moving.
 *
 * set, combo and check on what is not a field land on the control itself
 * (combo opens a dropdown with a click): they are judged as its press.
 *
 * Draft apps: typing into a field of a draft-enabled app saves the draft on
 * the server at once. That is not counted as a commit; activating the draft
 * (Save, Create) is, and so is what creates a draft: Edit (and Create, Copy)
 * stores a draft on the server and locks the document for other users (live
 * 2026-11-23: Edit with writes off left a draft of a purchase order behind).
 * With writes off nothing could be saved from it anyway. Discard Draft and
 * Cancel delete a draft or leave it: they stay allowed on a draft the session
 * opened. On a draft it did not open (the user's own, found on screen or
 * reached from a list), typing into it changes what the server holds and
 * Discard deletes it: with writes off both are refused with a hand-over
 * (draftChange here; the driver tells whose draft it is, SAP-164).
 */
import { decodeRounds } from "../core/guard.js";
import { closes, ending, VALUE_TEXT, yesText } from "../core/assess-helpers.js";
import { actsIn, changesRecord, exitWord, safeTexts, viewCloser } from "../core/safe-text.js";
import { closestText, distance } from "../core/ids.js";
import { ActionError, type Action, type Assessment, type Risk } from "../core/types.js";
import { actWord, asksLogoff, commitBesides, commitWord, discardsInput, displayTransaction, dropsSave, endsLogon, logoffAnswerWrites, folded, languageCovered, removesViewCriterion, safeWord } from "../core/words.js";
import type { ControlFacts } from "./ui5.js";

/** What the rules know beyond the control: the page's language ("en-US"), for the safe words. */
export interface RuleContext {
  language?: string | undefined;
  /** The control is pressed or clicked by its id, or a link double-clicked (not a key on the focused control): the driver can hold what it runs. */
  clicks?: boolean;
}

/** "Yes" to a dialog, also in Portuguese and Italian (core/assess-helpers.ts yesText): the dialog's own text says what that does. */
const YES_TEXT = yesText(["sim", "sì"]);

/** Icons of buttons that have no text, where the icon alone says the button only moves or shows. */
const ICON_SAFE = /^(search|filter|sort|sort-ascending|sort-descending|refresh|nav-back|navigation-(left|right|up|down)-arrow|slim-arrow-(left|right|up|down)|expand|collapse|expand-all|collapse-all|expand-group|collapse-group|full-screen|exit-full-screen|sys-help|sys-help-2|value-help|overflow|menu2|drop-down-list|action-settings)$/i;

/** Standard actions of SAP Fiori elements by id: OData V4 (`fe::…StandardAction::Save`) and V2 (`--save`, `--activate`). */
const ID_COMMIT = /::StandardAction::(Save|Create|Delete|CreateDocument|MassEdit|Paste|Insert)\b|(?:--|::)(save|activate|delete|deleteEntry|addEntry|copy|copyButton|saveAsDraft|saveAndNew|saveAndNext|activateAndNew)$/i;
const ID_SAFE = /::StandardAction::(Cancel|Discard|SwitchToActiveObject|SwitchToDraftObject|SwitchDraftAndActiveObject|FullScreen|EnterFullScreen|ExitFullScreen|Close|Share)\b|(?:--|::)(discard|cancel|close|back|fullScreen|closeColumn|exitFullScreen|share)$/i;
/** Standard actions that create a draft on the server (and lock the document): Edit, by id (V4 and V2). */
const ID_DRAFT = /::StandardAction::Edit\b|(?:--|::)edit$/i;
/** A back-end action behind a button: an OData action or function import (`DataFieldForAction`, `--action::…`). */
const ID_ACTION = /DataFieldForAction::|(?:--|::)action::/i;
// A table's Export (V4 `…::LineItem-export`, V2 `…-btnExcelExport`) is a split menu button: its main part exports
// with the default settings, a read; so do the parts of the split button it renders.
const ID_READ =
  /-btnGo$|-btnSearch$|::FilterBar-btnSearch$|-btn(Filters|Clear|Restore|ShowHide|AdaptFilters)$|::AdaptFilters$|-vhi$|-valueHelp(?:Icon|Button|Dialog(?:-(?:ok|cancel|clear))?)?$|::StandardAction::(Sort|Filter|Group|Personalization|Export|ExportToExcel|ShowDetails|HideDetails)\b|-(btnPersonalisation|settings|btnFullScreen|header-expandBtn|expandBtn|collapseBtn|pinBtn|overflowButton)$|(?:::LineItem(?:::[^:\s-]+)?-export|-btnExcelExport)(?:-internalSplitBtn(?:-textButton|-arrowButton)?)?$|-searchField(?:-(?:I|F|inner|search|reset))?$/i;
/** The part of ID_SAFE and ID_READ that only SAP writes: an app's own control has no such id, so it decides whatever the text says. */
const ID_STANDARD = /::StandardAction::/;
/** What SAP calls a filter bar's Go ("Start", "Lancer", "Ejecutar"): an act word anywhere else. */
const ID_GO = /-btn(Go|Search)$/i;
const GO_NAMES = /^(?:start|starten|ausführen|execute|run|lancer|exécuter|démarrer|ejecutar|iniciar|executar|avvia|avviare|esegui|uitvoeren)$/iu;
/** What SAP calls a filter bar's Clear: it empties the filters. */
const ID_CLEAR = /-btnClear$/i;
const CLEAR_NAMES = /^(?:löschen|effacer|borrar|limpiar|limpar|apagar|eliminar|cancellare|wissen)$/iu;
/** What SAP calls Discard Draft where its word is also a rejection or a deletion: "Rejeter", "Delete Draft". */
const ID_DISCARDS = /(?:--|::)discard$/i;
const DISCARD_NAMES =
  /^(?:rejeter|rejeitar|(?:delete|löschen|rejeter|supprimer|rejeitar|eliminar|excluir|rifiutare|eliminare|elimina)\s.*(?:draft|entwurf|brouillon|version préliminaire|borrador|rascunho|versão preliminar|bozza|versione preliminare)|entwurf löschen|concept verwijderen)$/iu;
/** Discard Changes, on Discard or Cancel (ID_DISCARD), where "cancel" with an object is a commit word: "Cancel Editing", "Annuler les modifications". */
const DISCARD_CHANGES = /^(?:cancel\s+(?:the\s+)?(?:edit|editing|changes)|(?:annuler|anular|cancelar|annullare)\s+(?:(?:les|las|los|as|le)\s+)?(?:modifications|modificaciones|cambios|alterações|modifiche))$/iu;
/** The button that opens the list of messages (errors, warnings) of a page, and an entry of that list. */
const MESSAGES = /\.MessageButton$|\.MessageListItem$|\.MessageItem$/;
const ID_MESSAGES = /(?:--|::)(showMessages|MessageButton)$/;
/** The icons of a page's message button, one per severity of its messages (SAP's message popover pattern). */
const MESSAGE_ICON = /^message-(popup|error|warning|information|success)$/;
/** What a message button's press handler may be named: "onMessagesButtonPress", "handleMessagePopoverPress", "toggleMessages". */
const MESSAGE_HANDLER_WORDS = new Set("message|messages|msg|msgs|button|btn|popover|indicator|list|log|press|pressed|click|clicked|tap|open|show|display|toggle|view".split("|"));
/**
 * A page's own message button, where its id is the app's ("idMessageIndicator", not "--showMessages"): its text a count
 * or none, a message icon, and press handlers all named for showing the messages (Transfer Stock's button "1",
 * onMessagesButtonPress, which only toggles the message popover; field test 0.8.2). Not in a dialog.
 */
const messagesButton = (f: ControlFacts) => {
  const hs = f.handlers ?? [];
  return (
    BUTTON_LIKE.test(f.type) &&
    !/Link$/.test(f.type) &&
    !f.dialog &&
    (f.text.trim() === "" || /^\p{N}+$/u.test(f.text.trim())) &&
    MESSAGE_ICON.test(f.icon ?? "") &&
    hs.length > 0 &&
    hs.every((h) => {
      const w = handlerWords(h);
      return h !== ANONYMOUS && w.some((x) => /^(message|messages|msg|msgs)$/.test(x)) && w.every((x) => MESSAGE_HANDLER_WORDS.has(x));
    })
  );
};
/**
 * The launchpad's own entries that only open something: the user menu's
 * (App Finder, Settings, About, Recent Activities, Frequently Used, Edit
 * Current Page), the side menu, the search, the notifications, the app title
 * menu. By id: the launchpad gives them fixed ids. Sign Out is not here.
 */
const ID_SHELL = /(?:^|-)(openCatalogBtn|userSettingsBtn|recentActivitiesBtn|frequentActivitiesBtn|aboutBtn|ActionModeBtn|sideMenuExpandCollapseBtn)$|^shellbar:(toggle-search|search|notifications|overflow|product-switch)$/;
/**
 * The App Finder's switch between its catalog, user menu and SAP menu: by its whole id (an app's own
 * "…--catalog-button" is not it) and its own label only. A freestyle app's `new Button("catalog-button")` has the
 * same id: "Delete Catalog" on it is not the App Finder's.
 */
const ID_APP_FINDER = /^(catalog|userMenu|sapMenu)-button$/;
const APP_FINDER_LABEL = /^(?:catalog|user menu|sap menu|katalog|benutzermenü|sap-menü|catalogue|menu utilisateur|menu sap|catálogo|menú de usuario|menú sap)$/iu;
/** The Cancel or Discard of a draft page by its id (V4 standard actions, V2 "--discard"): it deletes the draft, or asks first. */
const ID_DISCARD = /::StandardAction::(Cancel|Discard)\b|(?:--|::)(discard|cancel)$/i;
/** "Discard" on the question the Cancel of a draft asks. Fiori elements gives that button no stable id. */
const DISCARD_TEXT = /^(discard|discard draft|discard changes|verwerfen|entwurf verwerfen|änderungen verwerfen|descartar|desechar|rejeter)$/i;
/** The Cancel or Discard of a Fiori elements draft: what it opens is the question "Discard all changes?". */
const FE_LEAVES_DRAFT = /::StandardAction::(Cancel|Discard)\b/;
const HANDLER_COMMIT = /save|create|post|delet|submit|approv|reject|release|activat|commit|send/i;
/** The same stems at the start of a word. */
const COMMIT_STEM = /^(save|create|post|delet|submit|approv|reject|release|activat|commit|send)/i;

/** A button by its class; a radio button is a field (it is chosen as a checkbox is ticked, SAP-193). */
const BUTTON_LIKE = /(?<!Radio)Button$|MenuItem$|ActionListItem$|ActionSelect$|sap\.m\.Link$/;
const ROW_LIKE = /ColumnListItem$|sap\.ui\.table\.Row$|ListItem$|Tile$|TileContent$|IconTabFilter$|SegmentedButtonItem$|ObjectPageSection$|ObjectPageSubSection$|VizInstance|^sap\.ushell\..*\.AppBox(Internal)?$/;
const FIELD_LIKE = /Input$|Field$|TextArea$|Picker$|ComboBox$|Select$|CheckBox$|Switch$|RadioButton$|DynamicDateRange$|DateRangeSelection$|Token$|Tokenizer$|Slider$/;
const STRONG_TYPE = /^(Emphasized|Accept|Reject)$/;

/** The kind of a dialog: the popup the reader found around it (a ViewSettingsDialog around its sap.m.Dialog), else its class. */
const kindOf = (d: NonNullable<ControlFacts["dialog"]>) => d.kind ?? d.type;
/** A dialog whose list entries pick a value or a setting: a select dialog, a value help, a personalization dialog. */
const picksFromList = (f: ControlFacts) => !!f.inValueHelp || !!f.inFilterBar || (!!f.dialog && (p13nType(kindOf(f.dialog)) || /SelectDialog$/.test(kindOf(f.dialog))));
/**
 * A button, a menu entry, or an entry of a popover's or a plain dialog's list (an action list: "Delete", "Approve",
 * "Sign Out"); not the entries of a dialog that picks from its list.
 */
const isButton = (f: ControlFacts) =>
  BUTTON_LIKE.test(f.type) ||
  (/ListItem$/.test(f.type) && /Popover$|ActionSheet$|Menu$/.test(f.dialog?.type ?? "")) ||
  (/(Standard|Custom|Object|Action)ListItem$/.test(f.type) && /Dialog$|MessageBox$/.test(f.dialog?.type ?? "") && !picksFromList(f));
/** Not a button, a row or a field, yet it reacts to a press: an icon, an image, an avatar, a custom control. */
const isPressable = (f: ControlFacts) => (f.handlers ?? []).length > 0;
/**
 * A field by its class: the reader's flag (what the control inherits from), or, where no reader said, a class of
 * SAPUI5 itself named like one. A control with press handlers is pressed, whatever it is named ("z.app.ApproveSelect").
 */
const fieldType = (f: ControlFacts) => (f.field ?? (/^sap\./.test(f.type) && FIELD_LIKE.test(f.type))) && !isPressable(f);
const isField = (f: ControlFacts) => fieldType(f) && !isButton(f);
const commitText = (s: string | undefined) => commitWord(s);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "Terminer", "Finalizar": in a Fiori app the last step of a wizard or a task (Finish), not leaving a screen. */
const FINISH = /(?<![\p{L}\p{N}])(terminer|finalizar)(?![\p{L}\p{N}])/iu;
/**
 * What "Close" may name and still only close a part of the screen (a dialog, a window, a column, the full screen mode),
 * and the articles between. Fiori's own list, which Web Dynpro shares: a page's header, area and section are on it;
 * SAP GUI's list, log, program and transaction (core/safe-text.ts) are not.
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
 * besides the exit word names one (core/safe-text.ts viewCloser), or is a safe word that does ("Close Details",
 * "Fermer l'aperçu"; also a list's layout and its selection criteria). "Close Order", "Close Previous Period",
 * "Close Task and Show Next", "Auftrag beenden" act on the object they name; so does what a parenthesis adds
 * ("Close (Posting Period)"): only a shortcut is left out ("Close (Esc)").
 */
export const closesView = viewCloser(
  VIEW_PARTS,
  ["display", "help", "show information", "value help", "filter", "sort", "list layout", "print preview", "preview", "find", "selection criteria and variants"],
  SHORTCUT_END,
);
/**
 * A safe word, and nothing that acts: "Print Overview", "Copy Details", "Execute Check" name a function that
 * acts (actWord), whatever safe word names its object; a preview issues nothing. "Close Order" closes the order.
 * Without an exit word, the rule of every surface (core safeTexts): each part joined to the safe word is safe too
 * ("Refresh and Settle").
 */
const safeText = (f: ControlFacts, ctx: RuleContext) => {
  if (!safeWord(ctx.language, f.text) || FINISH.test(f.text)) return false;
  if (actsIn(f.text, false)) return false;
  return exitWord(f.text) !== undefined ? closesView(f.text) : safeTexts(ctx.language, f.text) === true;
};
/** "OK" (the same in every language) or "Continue": the button only agrees with what the dialog says. */
const agrees = (f: ControlFacts, ctx: RuleContext) => /^ok$/i.test(f.text.trim()) || (safeWord(ctx.language, f.text) === "enter" && !actWord(f.text));
/** No, Cancel, Back, Close, Help, Show Details: the button declines what a dialog asks, or only shows more of it. */
const DECLINES = new Set(["no", "cancel", "back", "exit", "help", "display"]);
const declines = (f: ControlFacts, ctx: RuleContext) => DECLINES.has(safeWord(ctx.language, f.text) ?? "") && safeText(f, ctx);
const isLink = (f: ControlFacts) => /Link$|ObjectIdentifier$/.test(f.type);
/** The first word of a handler's name that moves or shows: navTo, onNavigate, onShowPopover, openExternalLink. */
const MOVE_VERBS = new Set(["nav", "navigate", "navigation", "go", "goto", "show", "display", "open"]);
/** The other words a handler that moves may hold: where it goes, and what it shows. */
const MOVE_NOUNS = new Set(
  "to|back|with|data|field|path|target|intent|semantic|object|item|detail|details|page|external|internal|cross|app|apps|popover|quick|view|quickview|dialog|info|help|card|contact|contacts|link|links|url|popup|more|related|panel|side|press|pressed|click|clicked|button|event".split("|"),
);
/** A handler's name as words: "onDataFieldWithNavigationPath" -> data field with navigation path. */
const handlerWords = (handler: string) => {
  const words = handler
    .replace(/^bound\s+/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_$.]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  while (words[0] === "on" || words[0] === "handle" || words[0] === "fn") words.shift();
  return words;
};
/** A handler named for a write: HANDLER_COMMIT ("onApprove"), or a commit word in its name read as words ("onCancelInvoice"). */
const handlerWrites = (h: string) => HANDLER_COMMIT.test(h) || !!commitWord(handlerWords(h).join(" "));
/** Words of a handler's name that say which event it answers, or what a Cancel leaves ("onCancelEdit", "onCancelDraft"). */
const ID_EVENT_WORDS = new Set("press|pressed|click|clicked|tap|button|btn|event|edit|editing|changes|draft|input".split("|"));
/**
 * A handler that only closes a dialog, whatever the dialog is for ("onCloseCreateDialog", "onCreateDialogCancel"), or answers
 * a value help, whatever the field is named ("onValueHelpPostingDate", "onReleaseCodeVH").
 */
const CLOSES_OR_HELPS = /(?:^| )(?:value help|vh|f4)(?: |$)|^(?:close|cancel|dismiss|hide) (?:.* )?(?:dialog|popup|popover|fragment)$|(?:^| )(?:dialog|popup|popover|fragment) (?:close|cancel|dismiss)$/;
/** Cancel or Close and no other word, and a handler that says only what such a button leaves: "onCancelCreate", "onCancelSaveVariant". */
const LEAVE_NAMES = /^(?:cancel|close|abbrechen|schließen|annuler|fermer|cancelar|cerrar|fechar|annulla|chiudi|annuleren|sluiten)$/iu;
const LEAVES_WHAT = /^(?:(?:cancel|close) (?:create|creation|save|delete)(?: variant)?|(?:create|creation|save|delete)(?: variant)? (?:cancel|close))$/;
/** What leaving may do without, and what ends an object as "Close" does, at the start of a text: "Exit without saving", "Finish Task". */
const UNSAVED = /(?<![\p{L}\p{N}])(?:without saving|ohne (?:zu )?(?:sichern|speichern)|sans (?:sauvegarder|enregistrer)|sin (?:grabar|guardar))(?![\p{L}\p{N}])/giu;
const ENDS = /^(?:finish|end)(?![\p{L}\p{N}])/iu;
/** "Close Order", "Vorgang beenden", "Finish Task": ends the object it names, not a part of the screen (closesView). */
const closesObject = (text: string) => {
  const t = text.replace(ENDS, "Close").replace(UNSAVED, " ");
  return exitWord(t) !== undefined && !closesView(t);
};
/**
 * May the control's id decide (ID_READ, ID_SAFE)? SAP's own standard actions always. Any other such ending ("--close",
 * "-btnClear") an app may give a control of its own: only where neither its text nor a named press handler writes or acts,
 * and its text closes no object ("Close Order"). A text in no language of the word tables says neither, and the id decides.
 */
const idDecides = (f: ControlFacts) => {
  if (ID_STANDARD.test(f.id)) return true;
  const text = f.text.trim();
  const named = (ID_GO.test(f.id) && !!f.inFilterBar && GO_NAMES.test(text)) || (ID_CLEAR.test(f.id) && !!f.inFilterBar && CLEAR_NAMES.test(text)) || (ID_DISCARDS.test(f.id) && DISCARD_NAMES.test(text)) || (ID_DISCARD.test(f.id) && DISCARD_CHANGES.test(text));
  if (!named && (commitText(text) || actsIn(text, false) || changesRecord(text) || closesObject(text))) return false;
  const leaves = LEAVE_NAMES.test(text);
  return !(f.handlers ?? []).some((h) => {
    const w = handlerWords(h)
      .filter((x) => !ID_EVENT_WORDS.has(x))
      .join(" ");
    return !CLOSES_OR_HELPS.test(w) && !(leaves && LEAVES_WHAT.test(w)) && (HANDLER_COMMIT.test(w) || !!commitWord(w) || !!actWord(w) || !!changesRecord(w));
  });
};
/** Verbs of a handler that sets how buttons look, and the words of that state. */
const STATE_VERBS = new Set(["toggle", "set", "update", "adjust", "refresh", "reset", "enable", "disable"]);
const STATE_WORDS = new Set(["enabled", "enable", "enablement", "disabled", "disable", "visible", "visibility", "state", "status", "states"]);
const BUTTON_WORD = /^(button|buttons|btn|btns)$/;
/** Words that may start the names of the buttons it sets: "…StatusOfEditDeleteButton". */
const BUTTON_NAME_START = new Set(["of", "the", "all"]);
/**
 * A handler named for setting which buttons are enabled or shown: a verb of STATE_VERBS first, then only words of the
 * state and the buttons it sets ("_toggleEnabledStatusOfEditDeleteButton", "setButtonsEnabled", "setPostButtonEnabled";
 * which Manage Date Functions runs when a row is selected: it only calls setEnabled on Edit and Delete; field test 0.8.2).
 * A button's name is the words right before "button", right after the verb or "of"; they are what it enables, not what
 * it does: they are judged when pressed. Any other word ("…ButtonPostItem", "toggleReleaseStatusButton",
 * "setStatusApprovedButtons", "…ButtonAndDelete") is not this.
 */
const setsButtonState = (h: string) => {
  const w = handlerWords(h);
  if (w.length < 3 || !STATE_VERBS.has(w[0] ?? "") || !w.some((x) => BUTTON_WORD.test(x)) || !w.some((x) => STATE_WORDS.has(x))) return false;
  let name: string[] = [];
  for (let i = 1; i < w.length; i++) {
    const x = w[i] ?? "";
    if (BUTTON_WORD.test(x)) {
      // The name must start right after the verb or "of", and name a button ("Delete"), not a past or a doing ("Approved", "Posting").
      const before = w[i - name.length - 1] ?? "";
      if (name.length && ((i - name.length - 1 !== 0 && !BUTTON_NAME_START.has(before)) || name.some((n) => /(ed|ing)$/.test(n)))) return false;
      name = [];
    } else if (STATE_WORDS.has(x) || BUTTON_NAME_START.has(x)) {
      // A name not followed by "button" names no button: "toggleReleaseStatusButton".
      if (name.length) return false;
    } else name.push(x);
  }
  return name.length === 0;
};
/**
 * The same, without the words of the event the handler answers: a SelectDialog's "onConfirm" or "handleValueHelpConfirm"
 * names its confirm, not a write; "onConfirmRelease" still writes.
 */
const handlerWritesBesides = (h: string, event: RegExp) => {
  const w = handlerWords(h)
    .filter((x) => !event.test(x))
    .join(" ");
  return HANDLER_COMMIT.test(w) || !!commitWord(w);
};
const CONFIRM_EVENT = /^confirm(ed)?$/;
const DISCARD_EVENT = /^(confirm(ed)?|discard(ed)?)$/;
/** A listener the page gives no name (an XML handler with arguments, ".onPay($event)"; an arrow function): the reader's mark for it. */
export const ANONYMOUS = "(anonymous)";
/** A link's press that names nothing else: "onLinkPress", "handleLinkPress", "onLinkPressed", "pressLink"; or no name at all. */
const LINK_PRESS = /^(link (press|pressed|click|clicked)|press link)$/;
const genericLinkPress = (handler: string) => handler === ANONYMOUS || LINK_PRESS.test(handlerWords(handler).join(" "));
/** Words that say nothing of what a link-press handler does ("onItemLinkPress", "onRowLinkClicked"): it is as generic as "onLinkPress". */
const LINK_GENERIC = new Set("item|items|event|field|data|button|more|related|popup|click|press|row|cell|column|table|list|line|text|value|my".split("|"));
const plainLinkPress = (handler: string) => {
  const words = handlerWords(handler);
  return words.length > 2 && /^link (press|pressed|click|clicked)$/.test(words.slice(-2).join(" ")) && words.slice(0, -2).every((w) => LINK_GENERIC.has(w));
};
/** What the rest of a link-press handler's name may say and still name where it goes ("onDetailLinkPress"): no "item", "more" or "data", which say nothing. */
const LINK_DESTINATIONS = new Set("nav|navigate|navigation|to|detail|details|draft|contact|contacts|object|quickview|quick|view|external|url|intent|semantic|target|popover|page|app|apps|cross|path".split("|"));
/**
 * Is a press handler named for moving or showing only? Its name read as words ("onDataFieldWithNavigationPath":
 * data field with navigation path): a word that moves (MOVE_VERBS) and only words of where it goes and what it
 * shows (MOVE_NOUNS); or a link's press whose other words are all such ("onDetailLinkPress", "onDraftLinkPressed").
 * "onReopen", "onUnlink", "onLinkDocument", "onOpenPeriod", "onAssignDetail", "onShowAndClaim", "onPayLinkPress"
 * and "onUndoLinkPress" are not: they name what they do, or a word not known to only move.
 */
function movesOnly(handler: string): boolean {
  const words = handlerWords(handler);
  const tail = words.slice(-2).join(" ");
  if (/^link (press|pressed|click|clicked)$/.test(tail) && words.length > 2) return words.slice(0, -2).every((w) => LINK_DESTINATIONS.has(w));
  return words.some((w) => MOVE_VERBS.has(w)) && words.every((w) => MOVE_VERBS.has(w) || MOVE_NOUNS.has(w));
}
/**
 * No press handler, or only handlers named for moving or showing: a link like that only navigates. A link's press
 * that names nothing ("onLinkPress", a handler with no name) or only its object ("onItemLinkPress",
 * "onProductLinkPress") moves only on a link that shows a value ("4711"); on any other text the link is judged by
 * that text, as a button ("Pay Invoice", "Undo Posting", "Retry", and also "Acme Corp": refused with writes off).
 */
const onlyMoves = (f: ControlFacts) =>
  (f.handlers ?? []).every(
    (h) => movesOnly(h) || smartLinkOwn(f, h) || namedForItsText(f, h) || ((genericLinkPress(h) || plainLinkPress(h) || minified(h)) && (VALUE_TEXT.test(f.text) || technicalName(f.text))),
  );
/**
 * A minified handler's name ("o", "e"; jQuery.proxy's wrapper in a production build): it says no more than a handler
 * with no name (field test 0.8.2, the Query Browser's view links, `jQuery.proxy(this._handleViewNavigation)`).
 */
const minified = (h: string) => /^[A-Za-z_$][A-Za-z0-9_$]?$/.test(h);
/**
 * Verbs that write or act, as a technical name writes them: whole, or at the start of a part run together in capitals
 * ("Z_PAYALL", "Z_RESETPWD"). Beyond the words of commitWord and actWord, which read text, not keys.
 */
const KEY_VERBS =
  "save|create|crea|cre|post|delete|delet|del|submit|approve|approv|appr|reject|release|rel|activate|activat|commit|send|cancel|canc|reverse|revers|rev|block|unblock|lock|unlock|update|upd|pay|reset|clear|clr|book|drop|revoke|grant|purge|settle|bill|undo|discard|change|chg|edit|open|close|conf|confirm|transfer|move|copy|assign|add|remove|insert|ins|modify|mod|set|run|exec|execute|start|stop|kill|mass|upload|import|load|migrate|transport|archive|mail|print|notify|invite|share|forward|delegate|merge|replace|link|attach|generate|gen|calc|calculate|park|dunn|dun|write|process|trigger|sync|complete|finish|reopen|convert|split|sign|accept|decline|bulk|dispatch|ship|deliver|receive|issue|zahl|zahlen|loesch|losch|lösch|uebern|buch|buchen|storn|freig|anleg|aender|sperr|entsperr|sichern|weiterleiten|zuordnen|hinzufügen|freigeben|genehmigen"
    .split("|")
    .sort((x, y) => y.length - x.length);
const KEY_VERB_SET = new Set(KEY_VERBS);
/**
 * A technical name, as a list shows it for a key ("C_AcademicEventBookingQry", "BW4_PT_CHART_Q1", "/IWBEP/ADT_ASSIST"):
 * a namespace ("/IWBEP/") or a prefix of one to three capitals or digits and "_" ("C_", "BW4_", "Z_"), then letters
 * and digits joined by "_" or "/". No part may write or act: read as words (commitWord, actWord), as a word of
 * KEY_VERBS ("Z_PAY_ALL"), or, run together in capitals, starting with one ("Z_RELEASEORDERS", "Z_PAYALL", with a "Z" or
 * "Y" before it). Words joined by "_" ("Pay_Now", "Open_Period") and a customer prefix glued on ("ZRELEASE_ORDERS") are
 * no such name: judged as a button.
 */
const technicalName = (t: string) => {
  const s = t.trim();
  if (!/^(?:\/[A-Z0-9]+\/|[A-Z][A-Z0-9]{0,2}_)[\p{L}\p{N}_/]*$/u.test(s) || !/\p{L}/u.test(s.replace(/^\/[A-Z0-9]+\/|^[A-Z][A-Z0-9]{0,2}_/, ""))) return false;
  const parts = handlerWords(s.replace(/[/]/g, "_"));
  if (commitWord(parts.join(" ")) || actWord(parts.join(" ")) || parts.some((w) => COMMIT_STEM.test(w))) return false;
  // Words with their case: a run of capitals stays one word ("RELEASEORDERS", "ACM" of "ACMContr").
  const words = s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_/]+/)
    .filter(Boolean);
  return !words.some((w) => {
    const l = w.toLowerCase();
    if (KEY_VERB_SET.has(l)) return true;
    if (!/^[\p{Lu}\p{N}]+$/u.test(w)) return false;
    const bare = /^[zy]/.test(l) ? [l, l.slice(1)] : [l];
    return bare.some((b) => KEY_VERBS.some((v) => v.length >= 3 && b.startsWith(v)));
  });
};
/** What a link's press handler may add to the link's own text: "on…Press", "handle…LinkClicked". */
const PRESS_WORDS = new Set(["press", "pressed", "click", "clicked", "tap", "link", "on", "handle"]);
/** A word without its plural "s": "Services" and "onManageINAServicePress" name the same thing. */
const singular = (w: string) => (w.length > 3 ? w.replace(/s$/, "") : w);
/**
 * The first words of a link's text that only show. Not DISPLAY_ACTIONS, made for an intent's action: as a link's
 * text, "Report Time", "Track Time", "List Item" and "Monitor Order" may record.
 */
const LINK_SHOWS = new Set("display|show|view|manage|analyze|analyse|browse|explore|search|find|overview".split("|"));
/**
 * A link whose press handler names nothing but the link's own text, and that text starts with a word that only shows
 * (LINK_SHOWS: "Manage Queries" with onManageQueriesPress, "Manage InA Services" with onManageINAServicePress,
 * field test 0.8.2; both only route to the app's list). A handler that adds a word ("onManageQueriesAndPublish") or a
 * text that writes or acts ("Manage and Release") is judged as a button.
 */
const namedForItsText = (f: ControlFacts, h: string) => {
  if (!isLink(f) || h === ANONYMOUS || handlerWrites(h)) return false;
  const text = f.text.trim();
  if (!text || commitWord(text) || actWord(text)) return false;
  const own = text
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => singular(w.toLowerCase()));
  const named = handlerWords(h)
    .filter((w) => !PRESS_WORDS.has(w))
    .map(singular);
  return LINK_SHOWS.has(own[0] ?? "") && own.length === named.length && own.every((w, i) => w === named[i]);
};
/** A smart link's own press handler, which opens its popover of navigation targets (sap.ui.comp: init attaches _linkPressed). */
const smartLinkOwn = (f: ControlFacts, h: string) => f.type === "sap.ui.comp.navpopover.SmartLink" && h === "_linkPressed";
/**
 * An address a link goes to; "javascript:" is none, the press handler does the work. Read as the browser reads
 * it: without tabs and line breaks, and without the spaces and control characters it starts with ("java\tscript:").
 */
const address = (f: ControlFacts) => (f.href && !/^javascript:/i.test(hrefRead(f.href)) ? f.href : undefined);
/** The href as the browser reads it: without tabs and line breaks, and without the spaces and control characters it starts with. */
const hrefRead = (href: string) => href.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
/** A "javascript:" address that does something: anything but "javascript:", "javascript:;", "javascript:void(0)". */
const runsScript = (f: ControlFacts) => {
  const h = f.href ? hrefRead(f.href) : "";
  if (!/^javascript:/i.test(h)) return false;
  let body = h.slice("javascript:".length);
  try {
    body = decodeURIComponent(body);
  } catch {
    return true;
  }
  return !/^\s*(?:void\s*\(?\s*0?\s*\)?)?\s*;?\s*$/i.test(body);
};
/** The launchpad app an address opens ("#SalesOrder-create", "https://host/sap/bc/ui2/flp#SalesOrder-display?..."). */
export const appOf = (href: string | undefined) => (href?.includes("#") ? intentOf(href.slice(href.indexOf("#"))) : undefined);
/**
 * The first word of an intent's action that only shows: "#BillingDocument-displayFactSheet",
 * "#AccountingDocument-manageV2", "#AccountingDocument-analyzeGLLineItem". Not change, create, post, edit, or a word
 * not on the list: those apps may start writing.
 */
const DISPLAY_ACTIONS = new Set("display|show|view|manage|analyze|analyse|list|monitor|track|explore|lookup|look|search|find|browse|overview|report|factsheet|fact|object".split("|"));
/** Does an intent only display ("#BillingDocument-displayFactSheet?…")? Its action starts with a display word and holds no word that writes or acts. */
export function displayIntent(app: string | undefined): boolean {
  const action = /^#[A-Za-z0-9_]+-([A-Za-z0-9_]+)/.exec(app ?? "")?.[1];
  if (!action) return false;
  const words = handlerWords(action);
  return DISPLAY_ACTIONS.has(words[0] ?? "") && !commitWord(words.join(" ")) && !actWord(words.join(" ")) && !words.some((w) => /^(change|edit|create|post|maintain|update|delete|copy)/.test(w));
}
/**
 * A link of a quick view (sap.m.QuickView, QuickViewCard) or of a smart link's popover of navigation targets: UI5
 * makes it from the target's address and presses it with its own handler, which navigates there (one with no name,
 * or "press": seen live). It is judged by that address (a display app: navigation) and by what the page runs on the
 * popover. A handler of the link's own with another name is the app's: the link is judged by the rules below.
 */
export const QUICK_VIEW_RULE = "link of a quick view to a display app";
const quickViewLink = (f: ControlFacts) =>
  isLink(f) &&
  !!f.quickView &&
  displayIntent(appOf(address(f))) &&
  (f.handlers ?? []).every((h) => h === ANONYMOUS || h === "press" || movesOnly(h)) &&
  (f.quickView.handlers ?? []).every(navMovesOnly);
/**
 * The words of what a page runs on a smart link's popover and its navigation may hold, besides MOVE_VERBS and
 * MOVE_NOUNS: the events' own words ("onNavigationTargetsObtainedMainAndAction": navigationTargetsObtained gives the
 * main navigation and the actions, the popover's links; "onPopoverOpened") and a smart link's ("onSmartLinkNavigate").
 * At least one says navigation, a popover or its links. Not "before" or "callback": "onBeforeNavigation" names when
 * it runs, not what it does.
 */
const NAV_EVENT_WORDS = new Set("smart|semantic|opens|opened|navigated|targets|obtained|inner|main|and|action|actions|available".split("|"));
const NAV_SAYS = new Set("nav|navigate|navigated|navigation|popover|link|links|semantic|target|targets".split("|"));
/**
 * Is a handler of a smart link's popover, or of a navigation from it, named for that only? A template handler of SAP
 * Fiori elements (V2), known by the template's own map ("fe:onBeforeSemanticObjectLinkNavigationCallback", ui5.ts
 * navNames): SAP's code for the smart links of its templates, not the app's, unless its name says it writes. Else
 * movesOnly, or its words all of moving and of those events, one of them saying navigation, a popover or its links,
 * and none that writes or acts ("onSmartLinkNavigateAndPost", "onNavigateAndRelease" are not). A handler with no
 * name, or a minified one, says nothing.
 */
function navMovesOnly(handler: string): boolean {
  const fe = /^fe:([A-Za-z_$][\w$]*)$/.exec(handler)?.[1];
  if (fe) return !handlerWrites(fe) && !actWord(handlerWords(fe).join(" "));
  if (movesOnly(handler)) return true;
  const words = handlerWords(handler);
  if (!words.length || handlerWrites(handler) || actWord(words.join(" "))) return false;
  return words.some((w) => NAV_SAYS.has(w)) && words.every((w) => MOVE_VERBS.has(w) || MOVE_NOUNS.has(w) || NAV_EVENT_WORDS.has(w));
}
/**
 * A press of a smart link (sap.ui.comp.navpopover.SmartLink, UI5's class) by its id, as UI5 1.122 and later runs it:
 * its own handler (SmartLink.prototype._onLinkPressed, known by what it is) opens its popover of apps; a navigation
 * straight to its one app asks its beforeNavigationCallback, which the driver holds with writes off, so the popover
 * opens instead (ui5.ts ui5HoldDirect). Judged by what else runs: every handler of its popover's events and its
 * callbacks named for moving or for those events only; and by its own address, if any (the anchor's href is followed
 * unheld): a display app only. The links of the popover are judged by the apps they open
 * (QUICK_VIEW_RULE). By a key, or on an older smart link, its navigation is not held: judged as any control.
 */
export const SMART_LINK_RULE = "smart link: its press opens its popover of apps";
const smartLinkOpens = (f: ControlFacts, ctx: RuleContext) =>
  ctx.clicks === true &&
  f.type === "sap.ui.comp.navpopover.SmartLink" &&
  f.enabled !== false &&
  f.smartLink?.popover === true &&
  (f.handlers ?? []).length > 0 &&
  (f.handlers ?? []).every((h) => h === "ui5:SmartLink._onLinkPressed") &&
  (!address(f) || displayIntent(appOf(address(f)))) &&
  (f.smartLink.handlers ?? []).every(navMovesOnly);
/**
 * Why a smart link of UI5's class is not judged by SMART_LINK_RULE, said in its refusal (SAP-219: the refusals of
 * smart links in table cells in the 0.8.4 to 0.9.0 checks did not say what decided, and no capture held it). Only
 * names and facts the reader read; undefined for any other control.
 */
function smartLinkDoubt(f: ControlFacts, ctx: RuleContext): string | undefined {
  if (f.type !== "sap.ui.comp.navpopover.SmartLink") return undefined;
  const own = (f.handlers ?? []).filter((h) => h !== "ui5:SmartLink._onLinkPressed");
  if (own.length || !f.handlers?.length) return own.length ? `its press runs ${own.join(", ")}` : "UI5's own press handler is not on it";
  if (f.smartLink?.popover !== true) return "an older smart link: its navigation is not held";
  const to = address(f);
  if (to && !displayIntent(appOf(to))) return `it goes to ${appOf(to)?.replace(/\?.*$/, "").slice(0, 60) ?? "an address that is no launchpad app"}`;
  const runs = [...new Set((f.smartLink.handlers ?? []).filter((h) => !navMovesOnly(h)))];
  if (runs.length) return `its popover runs ${runs.slice(0, 4).join(", ")}${runs.length > 4 ? ", …" : ""}`;
  // A key, select, set, check or combo on it: only a press of its id is clicked, with its navigation held (PR #353 review).
  if (ctx.clicks !== true) return "its navigation is held only on a press of its id";
  return undefined;
}
/**
 * A question mark that ends a sentence, in any script: ? ？ ¿ ؟ ՞ ፧ ‽ ⸮ and the Greek one (U+037E). Not the "?" of
 * an address in an error's details ("…/A_SalesOrder?$filter=…"). A fullwidth "？" folded to "?" (assessAction folds
 * the facts) may run straight on into Chinese or Japanese text, or "⁇" become "??". In a language the word table does not cover,
 * also ";", which Greek writes for it.
 */
const QUESTION = /\?(?=[\s"'”’»)\]?!\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]|$)|[？¿؟՞፧‽⸮\u037e⁇⁈⁉﹖]/u;
const QUESTION_SEMICOLON = /;(?=[\s"'”’»)\]]|$)/u;
const QUESTION_ICON = /^(sys-help-2|question-mark|message-question)$/;
const asksIn = (ctx: RuleContext, s: string) => QUESTION.test(s) || (!languageCovered(ctx.language) && QUESTION_SEMICOLON.test(s));
const sentences = (s: string) => s.split(/(?<=[.!?;。！？؟՞፧‽⸮\u037e⁇⁈⁉﹖])\s+|(?<=[。！？])|(?<=[!?])(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/u);
const CLOSERS = new Set(['"', "'", "”", "’", "»", ")", "]"]);
const STOPS = new Set([".", "!", "?", ";", "。", "！", "？", "؟", "՞", "፧", "‽", "⸮", "\u037e", "…"]);
/** Does a sentence end with its punctuation? The labels of a dialog's buttons, last in its text, have none. */
function ended(s: string): boolean {
  let i = s.trimEnd().length - 1;
  while (i >= 0 && CLOSERS.has(s.charAt(i))) i--;
  return i >= 0 && STOPS.has(s.charAt(i));
}
/** A dialog's text without its title, which the reader's text starts with. */
const bodyOf = (d: NonNullable<ControlFacts["dialog"]>) => (d.title && d.text.startsWith(d.title) ? d.text.slice(d.title.length) : d.text);
/**
 * A dialog, popover or action sheet that asks: a question mark in its title or text, or the question icon of
 * MessageBox.confirm. A value help asks nothing.
 */
const asks = (f: ControlFacts, ctx: RuleContext) =>
  !!f.dialog &&
  !f.inValueHelp &&
  (f.dialog.asks === true || (f.dialog.semicolon === true && !languageCovered(ctx.language)) || asksIn(ctx, `${f.dialog.title} ${f.dialog.text}`) || QUESTION_ICON.test(f.dialog.icon ?? ""));
/** A table or a list as a whole: a press on it lands on one of its rows, which opens that row's object. */
const TABLE_LIKE = /\.(Table|List|Tree|TreeTable|AnalyticalTable|GridList|SmartTable)$/;
/**
 * The button of the popover that the Cancel or Discard action of a Fiori elements draft opened (it asks "Discard
 * all changes?" and holds that one button; what opened it decides, in any language), or "Discard" in a popup.
 * Not a button whose text or press handler says it writes ("Save Draft", "onPost"; the French "Rejeter" is
 * Discard there; "onDiscardConfirm" names its event), nor one of several buttons of that popover: judged by the
 * rules below. An app's own "--cancel" may cancel an order: the Yes of its question is judged as any.
 */
const discardsDraft = (f: ControlFacts) =>
  isButton(f) &&
  !!f.dialog &&
  !(f.handlers ?? []).some((h) => handlerWritesBesides(h, DISCARD_EVENT)) &&
  ((/Popover$/.test(f.dialog.type) && FE_LEAVES_DRAFT.test(f.dialog.openedBy ?? "") && (f.dialog.buttons?.length ?? f.dialog.buttonCount ?? 1) <= 1 && (DISCARD_TEXT.test(f.text.trim()) || !commitText(f.text))) ||
    (DISCARD_TEXT.test(f.text.trim()) && !commitText(f.text)));
/** Answers to whether to leave a page and lose its unsaved input: they leave it, or stay. */
const LEAVE_ANSWER =
  /^(leave|leave page|leave this page|leave anyway|stay|stay on page|keep editing|verlassen|seite verlassen|bleiben|auf seite bleiben|weiter bearbeiten|quitter|quitter la page|rester|rester sur la page|salir|salir de la página|abandonar|abandonar página|permanecer|quedarse|discard|discard changes|verwerfen|änderungen verwerfen|rejeter|descartar)$/i;
/** Words that say a dialog is about leaving ("Your entries will be lost when you leave this page."). */
const LEAVE_WORDS = /(?<![\p{L}\p{N}])(leave|leaving|navigate away|verlassen|verlässt|quitter|quittez|salir|sale|abandonar|abandona)(?![\p{L}\p{N}])/iu;
/**
 * Every word a dialog that only asks whether to leave and lose unsaved input may hold, in the languages of the word
 * table, its title and its buttons' labels included ("Warning Your entries will be lost when you leave this page. Do
 * you want to continue? OK Cancel"). A word not on it ("assign", "transfer", "forwards", a number, a name, a word of
 * another language) means the dialog says something else: its OK is judged as any dialog's.
 */
const LEAVE_DIALOG_WORDS = new Set(
  [
    "your|you|the|this|that|all|any|unsaved|entries|entry|changes|change|data|input|inputs|entered|made|have|has|will|be|been|is|are|lost|discarded|when|if|leave|leaving|page|app|application|screen|view|do|want|to|really|still|continue|proceed|sure|navigate|away|from|without|saving|not|saved|would|like|warning|loss|confirmation|question|ok|cancel|yes|no|stay|on|keep|editing|discard|anyway|i",
    "ihre|ihr|sie|die|diese|dieser|der|das|den|eingaben|eingabe|änderungen|daten|nicht|gesicherten|gesicherte|gespeicherten|gespeicherte|ungesicherten|ungesicherte|gehen|geht|verloren|wenn|seite|anwendung|verlassen|verlässt|möchten|wollen|trotzdem|fortfahren|wirklich|warnung|bestätigung|frage|abbrechen|ja|nein|bleiben|auf|weiter|bearbeiten|verwerfen|werden|wird|alle|vorgenommenen",
    "vos|votre|vous|les|la|le|l|cette|ce|toutes|tous|saisies|saisie|modifications|données|non|sauvegardées|enregistrées|seront|sera|perdues|perdus|perdue|perdu|si|quittez|quitter|application|voulez|souhaitez|continuer|vraiment|avertissement|annuler|oui|rester|sur|rejeter",
    "sus|su|usted|las|los|el|esta|este|todas|todos|entradas|entrada|cambios|datos|guardados|guardadas|se|perderán|perderá|sale|salir|de|página|aplicación|desea|quiere|continuar|realmente|advertencia|confirmación|pregunta|aceptar|cancelar|sí|permanecer|quedarse|abandonar|abandona|descartar|en",
  ]
    .join("|")
    .split("|"),
);
/** Does a dialog only ask whether to leave and lose unsaved input? Every word of its title and text is one such a dialog holds. */
const onlyAsksToLeave = (d: NonNullable<ControlFacts["dialog"]>) =>
  `${d.title} ${d.text}`
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((w) => LEAVE_DIALOG_WORDS.has(w));
/** What a handler of a leave dialog's button may be named and only leave, stay or close it ("onLeavePage", "onDiscard", "onCancel"). */
const LEAVE_HANDLER_WORDS = new Set("leave|page|discard|changes|stay|cancel|close|closed|confirm|ok|yes|no|continue|proceed|button|press|pressed|dialog|data|loss|keep|editing|navigate|nav|back|away|unsaved|warning|message|box|action|after|before|popup".split("|"));
/**
 * A button of a question that says unsaved input will be lost, where nothing in it offers to save: "Leave Page",
 * "Stay", "Discard" by their text; OK, Yes or Continue only when the dialog says nothing but that ("Reassign task
 * 4711? Your comments will be lost." and "Leaving this page forwards the task to your manager." say more: their OK is
 * judged as any dialog's). A handler of its own named for anything else ("onSubmitAndLeave", "onTransferStock") is
 * judged as a press of it.
 */
const leavesWithLoss = (f: ControlFacts, ctx: RuleContext) => {
  const d = f.dialog;
  if (!isButton(f) || !d || !/Dialog$|MessageBox$/.test(d.type) || commitText(`${f.text} ${d.title} ${d.text}`) || !discardsInput(d.text)) return false;
  if ((f.handlers ?? []).some((h) => h !== ANONYMOUS && !movesOnly(h) && !handlerWords(h).every((w) => LEAVE_HANDLER_WORDS.has(w)))) return false;
  if (LEAVE_ANSWER.test(f.text.trim())) return true;
  if (!agrees(f, ctx) && !YES_TEXT.test(f.text.trim()) && !/^(proceed|fortfahren)$/i.test(f.text.trim())) return false;
  return LEAVE_WORDS.test(`${d.title} ${d.text}`) && onlyAsksToLeave(d);
};
/** Words that join a second thing to do to a question ("Leave the page and assign the order?"). */
const ALSO = /(?<![\p{L}\p{N}])(and|then|und|dann|et|puis|y|luego|e)(?![\p{L}\p{N}])/iu;

/**
 * A dialog that only changes how a list or a filter bar looks: Adapt Filters, sort, group, columns,
 * view settings. Known by the button that opened it (a filter, sort or personalization button by its id,
 * in any language), or by a title that says so in a covered language and holds no commit word. Its field
 * list is no question: "Release Status" among the filters does not make its OK a release.
 */
const p13nType = (type: string) => /\.p13n\.|P13n/.test(type) || type.endsWith("ViewSettingsDialog");
/** Titles of the dialogs a table's settings open (columns, sort, group, conditions), and of the dialogs that only show. */
const P13N_TITLE =
  /^(view settings|table settings|select columns|columns|column settings|group|grouping|define conditions|personali[sz]ation|personali[sz]e|choose layout|select date|about|ansichtseinstellungen|tabelleneinstellungen|spalten|spalten auswählen|gruppieren|gruppierung|bedingungen definieren|personalisierung|layout auswählen|paramètres de vue|paramètres du tableau|colonnes|sélectionner des colonnes|grouper|regroupement|définir des conditions|personnalisation|configuración de vista|configuración de tabla|columnas|seleccionar columnas|agrupar|agrupación|definir condiciones|personalización)$/i;
const personalizes = (f: ControlFacts, ctx: RuleContext) => {
  const d = f.dialog;
  if (!d || commitText(d.title)) return false;
  if (p13nType(kindOf(d)) || ID_READ.test(d.openedBy ?? "")) return true;
  // A title is the app's own words. A settings title counts only for a dialog that says nothing else ("Select
  // Date" over "New delivery date for order 4711" may reschedule it); a filter or sort title only over a text
  // that asks nothing ("Filter" over "Delete the 20 filtered items?" deletes). Its field list may hold any word
  // ("Release Status", "Approved"): that is no question.
  if (P13N_TITLE.test(d.title.trim())) return saysOnlyTitle(d);
  if (asks(f, ctx)) return false;
  const means = !actWord(d.title) && safeWord(ctx.language, d.title);
  return means === "filter" || means === "sort" || means === "list layout";
};
/** Does the dialog's text hold nothing but its title and the labels of its buttons? Not known when the reader did not list them. */
function saysOnlyTitle(d: NonNullable<ControlFacts["dialog"]>): boolean {
  if (!d.buttons) return !/[\p{L}\p{N}]/u.test(d.text.replace(d.title, " "));
  const rest = [d.title, ...d.buttons].filter((t) => t.trim()).reduce((t, w) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w.trim())}(?![\\p{L}\\p{N}])`, "giu"), " "), d.text);
  return !/[\p{L}\p{N}]/u.test(rest);
}

/** A dialog, a message box or a popover (a responsive popover is a dialog on a phone): not an action sheet or a menu, whose entries are judged by their texts. */
const DIALOG_LIKE = /Dialog$|MessageBox$|Popover$/;
/** The icons of a message that only tells: information, success, error (MessageBox, and a dialog's state). Not a warning. */
const TELLS_ICON = /^(information|message-information|hint|sys-enter-2|message-success|error|message-error)$/;
/**
 * A dialog or popover whose OK is known to be safe: a message that only tells and offers that one button (an
 * information, success or error message; a message box with no icon, as MessageBox.alert shows), a value help, a
 * filter bar's, and a filter, sort, layout or columns dialog. Any other one's OK may do what its text says, in any
 * words or language, also where the text is cut or asks without a question mark. Cancel or Escape closes it.
 */
const safeDialog = (f: ControlFacts, ctx: RuleContext) => {
  if (f.inValueHelp || f.inFilterBar || personalizes(f, ctx)) return true;
  const d = f.dialog;
  if (!d || d.buttons?.length !== 1) return false;
  return TELLS_ICON.test(d.icon ?? "") || (d.type === "sap.m.MessageBox" && !d.icon);
};
/**
 * A SelectDialog that may write when it is confirmed: named for a write or an act ("Assign Processor", "Release To"),
 * a confirm button renamed for an act ("Assign"), or a confirm handler that is ("onAssignEmployee"). A value list
 * ("Select Currency", "Select Tag" with its footer's Cancel) only picks, whatever its confirm handler is called.
 */
function selectDialogWrites(f: ControlFacts): boolean {
  const d = f.dialog;
  if (!d) return true;
  return (
    !!commitText(`${d.title} ${withoutDeclines(d)}`) ||
    !!actWord(d.title) ||
    (d.buttons ?? []).some((b) => !DECLINE_LABEL.test(b.trim()) && !!actWord(b)) ||
    (d.confirms ?? []).some((h) => handlerWritesBesides(h, CONFIRM_EVENT) || !!actWord(handlerWords(h).join(" ")))
  );
}
/** Words of a confirm handler that only takes what was picked: "catalogSelectConfirm", "onValueHelpConfirm". */
const PICK_WORDS = new Set("select|selection|selected|choose|chosen|pick|picked|filter|filters|catalog|catalogs|value|values|help|vh|f4".split("|"));
const PICK_OTHER = new Set("confirm|confirmed|ok|dialog|dlg|press|pressed|list|item|items".split("|"));
/** Who a dialog's choice may give a task or a right to: "Select Approver", "Select Users". */
const PERSON_WORDS = new Set(
  "approver|approvers|substitute|substitutes|recipient|recipients|user|users|member|members|role|roles|owner|owners|processor|processors|agent|agents|responsible|assignee|assignees|reviewer|reviewers|person|persons|people|employee|employees|team|group|groups|genehmiger|vertreter|empfänger|benutzer|mitglieder|rolle|rollen".split("|"),
);
/**
 * A SelectDialog whose confirm only takes the choice: every confirm handler named for picking and nothing else
 * ("catalogSelectConfirm"; "onConfirm" names nothing), and a title with no verb of KEY_VERBS and no one a choice may give
 * something to ("Add Members", "Forward To", "Select Approver").
 */
function selectDialogOnlyPicks(f: ControlFacts): boolean {
  const d = f.dialog;
  if (!d || !Array.isArray(d.confirms)) return false;
  const title = (d.title ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (title.some((w) => KEY_VERB_SET.has(w) || PERSON_WORDS.has(w))) return false;
  return d.confirms.every((h) => {
    if (h === ANONYMOUS || minified(h)) return false;
    const w = handlerWords(h);
    return w.some((x) => PICK_WORDS.has(x)) && w.every((x) => PICK_WORDS.has(x) || PICK_OTHER.has(x));
  });
}
/** A barcode scanner button's text. */
const SCAN_TEXT = /^(scan|scan barcode|barcode|scannen|barcode scannen)$/i;
/** The only words a scan handler's name may hold: a word it lacks ("onScanReceive", "onScanGoodsReceipt") may post. */
const SCAN_HANDLER_WORD = /^(on|handle|scan|scanning|scanner|barcode|qr|code|button|btn|press|pressed|click|clicked|open|dialog)$/;
/** Press handlers, all named, each for scanning and nothing else ("onClickScanningButton", "onScan"): an allow-list. */
const scanOnly = (f: ControlFacts) => {
  const hs = (f.handlers ?? []).filter((h) => h !== "");
  return (
    hs.length > 0 &&
    hs.every((h) => {
      const words = handlerWords(h);
      return h !== ANONYMOUS && words.some((w) => /^scan(ning|ner)?$/.test(w)) && words.every((w) => SCAN_HANDLER_WORD.test(w)) && !namedWrites(h);
    })
  );
};

/** What a refusal of a dialog's button tells the agent to do instead. */
const DIALOG_HINT = "if you only want it gone, press its Cancel or Close, or key Escape";

/** A custom action of a Fiori elements (V2) page by its id: `--action::` and a plain name, not an OData action's qualified one. */
const CUSTOM_ACTION = /--action::([A-Za-z_][A-Za-z0-9_]*)$/;
/** A name (an action's, a handler's) that says it moves or shows: a move verb, and no word that writes or acts. */
const namedToShow = (n: string) => {
  const w = handlerWords(n);
  return n !== ANONYMOUS && w.some((x) => MOVE_VERBS.has(x)) && !handlerWrites(n) && !actWord(w.join(" "));
};
/**
 * A custom action named for opening or showing by its id and by every press handler, with a text that says it only
 * shows: Manage Purchase Orders' "Status Details" (`--action::NavToHeaderStatusDetails`, onCustomActionNavToHeaderStatus,
 * which opens the header's status popover; field test 2026-12-15). An OData action runs through the template's own
 * handler, named for calling an action; a handler with no name or a minified one ("e") says nothing, and stays a write.
 */
const customActionShows = (f: ControlFacts, ctx: RuleContext) => {
  const name = CUSTOM_ACTION.exec(f.id)?.[1];
  const hs = f.handlers ?? [];
  return !!name && hs.length > 0 && isButton(f) && safeText(f, ctx) && namedToShow(name) && hs.every(namedToShow);
};

/** The rule of a settings dialog's OK on a table or a smart chart that saves its settings at once (ColumnSettings.keeps "server"). */
export const SAVES_SETTINGS_RULE = "saves these settings for the user on the server (not in a view the user saves)";

export interface Rule {
  /** Short name, shown in tests and used in the reason. */
  name: string;
  risk: Risk;
  /** What to do instead, added to the reason. */
  hint?: string;
  /** What decided, added to the reason where the rule can say it ("its popover runs onBeforePopoverOpens"). */
  detail?: (f: ControlFacts, ctx: RuleContext) => string | undefined;
  when: (f: ControlFacts, ctx: RuleContext) => boolean;
}

/**
 * The table. Order matters: ids first (the most certain), then rows and
 * fields, then press handlers and the text, then links, then the button
 * type with its place. A link's address or its being a link never outweighs
 * a press handler or a text that writes: the click runs the handler too.
 */
export const RULES: Rule[] = [
  { name: "standard action that writes (id)", risk: "commit", when: (f) => ID_COMMIT.test(f.id) },
  { name: "custom action named for showing (id, handlers and text)", risk: "navigate", when: customActionShows },
  { name: "back-end action (id)", risk: "commit", when: (f) => ID_ACTION.test(f.id) },
  { name: "creates a draft on the server, which locks the document (id)", risk: "commit", when: (f) => ID_DRAFT.test(f.id) },
  { name: "value help, filter or search (id)", risk: "read", when: (f) => ID_READ.test(f.id) && idDecides(f) },
  { name: "standard action that does not write (id)", risk: "navigate", when: (f) => ID_SAFE.test(f.id) && idDecides(f) },
  { name: "message list", risk: "read", when: (f) => MESSAGES.test(f.type) || ID_MESSAGES.test(f.id) },
  { name: "opens the page's messages", risk: "read", when: (f) => messagesButton(f) },
  { name: "launchpad entry that only opens something (id)", risk: "navigate", when: (f) => ID_SHELL.test(f.id) && !endsLogon(f.text) },
  { name: "App Finder's catalog, user menu or SAP menu (id and label)", risk: "navigate", when: (f) => ID_APP_FINDER.test(f.id) && APP_FINDER_LABEL.test((f.text ?? "").trim()) },
  // A link or a tile whose address SAP reads as a function to run ("#Shell-startGUI?sap-ui2-tcode=*VA02%20DYNP_OKCODE=SICH").
  { name: "address carries a function code or does not decode", risk: "commit", when: (f) => !!address(f) && !!runsFunction(address(f) ?? "") },
  // A link or a tile to an address that starts the app in edit or create mode makes a draft at once, as open does.
  { name: "address opens the app in edit mode (a draft)", risk: "commit", when: (f) => !!address(f) && !!opensEditMode(address(f) ?? "") },
  // A "javascript:" address runs its script on the click, whatever the handlers say ("javascript:approve(4711)");
  // only one that does nothing ("javascript:void(0)") leaves the press to the handlers.
  { name: "address runs a script", risk: "commit", when: (f) => runsScript(f) },
  // A row or a tile whose press handler, or its list's or table's, is named for a write ("onApproveItem",
  // "onReleaseOrder"): a press or a select runs it. One that only enables buttons ("…EnabledStatusOfEditDeleteButton") does not.
  { name: "row or tile whose press handler writes", risk: "commit", when: (f) => ROW_LIKE.test(f.type) && (f.handlers ?? []).some((h) => handlerWrites(h) && !setsButtonState(h)) },
  // Choosing an entry of a SelectDialog confirms the dialog, and its confirm handler runs: in a dialog named for a write
  // or an act ("Assign Processor", "Release To"), or whose confirm handler is ("onAssignEmployee"), that is the write.
  // So does a confirm button renamed for an act ("Assign"). A value list ("Select Currency", "Select Tag" with its
  // footer's Cancel) only picks, whatever its confirm handler is called.
  { name: "entry of a select dialog that writes", risk: "commit", when: (f) => ROW_LIKE.test(f.type) && !!f.dialog && /SelectDialog$/.test(kindOf(f.dialog)) && !f.inValueHelp && selectDialogWrites(f) },
  // Its confirm button ("Select", "OK") of a multi-select one confirms the same choice (Intelligent Scenario
  // Management's "Select Packages" filter value list: catalogSelectConfirm puts the packages into the filter field;
  // field test 0.8.2). Only where the reader named the confirm handlers, each named for picking, the title gives
  // nothing to no one (selectDialogOnlyPicks), none of the button's own handlers writes, and nothing in the dialog asks.
  {
    name: "confirms a select dialog that only picks",
    risk: "navigate",
    when: (f, ctx) =>
      isButton(f) &&
      !!f.dialog &&
      /SelectDialog$/.test(kindOf(f.dialog)) &&
      Array.isArray(f.dialog.confirms) &&
      (agrees(f, ctx) || (safeWord(ctx.language, f.text) === "choose or select" && !actWord(f.text) && !commitText(f.text))) &&
      !(f.handlers ?? []).some((h) => handlerWrites(h) || !!actWord(handlerWords(h).join(" "))) &&
      !asks(f, ctx) &&
      !selectDialogWrites(f) &&
      selectDialogOnlyPicks(f),
  },
  { name: "row, tile, tab or list entry", risk: "navigate", when: (f) => ROW_LIKE.test(f.type) && !isButton(f) },
  { name: "field", risk: "navigate", when: (f) => isField(f) },
  { name: "button that only opens its menu", risk: "navigate", when: (f) => f.menuOnly === true },
  { name: "discards a draft", risk: "navigate", when: (f) => discardsDraft(f) },
  { name: "leaves the page, unsaved input is lost", risk: "navigate", when: (f, ctx) => leavesWithLoss(f, ctx) },
  // The delete icon of a token in a field ("Remove" on a filter bar's token, SAP-78): the token leaves the field's value,
  // as the Delete key on the token does (a key the table runs in a token). Its handlers are UI5's own.
  { name: "removes a token from a field's value", risk: "navigate", when: (f) => f.tokenOfField === true && /\.Icon$/.test(f.type) },
  { name: "press handler that writes", risk: "commit", when: (f) => (isButton(f) || isPressable(f)) && (f.handlers ?? []).some((h) => HANDLER_COMMIT.test(h)) },
  // A link to a launchpad app opens it, as open and a tile do ("Create Order" to #SalesOrder-create): the app's own buttons are judged there.
  { name: "link to a launchpad app", risk: "navigate", when: (f) => isLink(f) && onlyMoves(f) && !!appOf(address(f)) },
  // "Remove Condition" in a value help's conditions, a filter bar or a sort dialog: the condition leaves the filter, nothing is deleted.
  { name: "removes a filter condition", risk: "read", when: (f, ctx) => isButton(f) && (!!f.inValueHelp || !!f.inFilterBar || personalizes(f, ctx)) && removesViewCriterion(ctx.language, f.text) },
  { name: "text says it writes", risk: "commit", when: (f) => (isButton(f) || isPressable(f)) && !!commitText(f.text) },
  // A link in a quick view to a display app ("Manage Journal Entries" to #AccountingDocument-manageV2?…; bench 0.7.2,
  // O2C-08 and REP-03): UI5's own press handler only navigates there. Links to change or create apps are judged below.
  { name: QUICK_VIEW_RULE, risk: "navigate", when: quickViewLink },
  { name: SMART_LINK_RULE, risk: "navigate", when: smartLinkOpens },
  { name: "link with an address", risk: "navigate", when: (f) => !!address(f) && onlyMoves(f) },
  { name: "table or list: a press opens one of its rows", risk: "navigate", when: (f) => TABLE_LIKE.test(f.type) && !isButton(f) },
  // The OK of the settings of a table or a chart that keeps them for the user on the server as they change: a smart
  // table or a smart chart with a persistency key and no variant management, a V4 table with a global persistence
  // provider. It saves them at once (real SAPUI5 1.71 to 1.154: POST /sap/bc/lrep/variants or /changes, layer USER).
  // Known by its text or by being the dialog's emphasized button, as UI5 draws it in every language. Cancel, a tick,
  // a tab or a button inside the dialog (Show Selected, Move Up) saves nothing. A table with a view only marks the
  // view changed.
  {
    name: SAVES_SETTINGS_RULE,
    risk: "commit",
    hint: "its Cancel changes nothing",
    when: (f, ctx) => isButton(f) && f.dialog?.savesSettings === true && personalizes(f, ctx) && (agrees(f, ctx) || f.buttonType === "Emphasized"),
  },
  { name: "agrees to a filter, sort or layout dialog", risk: "navigate", when: (f, ctx) => isButton(f) && agrees(f, ctx) && personalizes(f, ctx) },
  // Reset, Back and the like of a dialog that by its class only sorts, filters or lays out a list (ViewSettingsDialog, P13nDialog).
  { name: "button of a filter, sort or layout dialog", risk: "navigate", when: (f) => isButton(f) && !!f.dialog && p13nType(kindOf(f.dialog)) && !commitText(f.text) && !actWord(f.text) },
  {
    name: "agrees to a dialog that writes",
    risk: "commit",
    hint: DIALOG_HINT,
    when: (f, ctx) => isButton(f) && (agrees(f, ctx) || YES_TEXT.test(f.text.trim())) && !!f.dialog && !f.inValueHelp && !!commitText(`${f.dialog.title} ${f.dialog.text}`),
  },
  // OK, Continue or the emphasized button of a question ("Assign order 4711 to supplier 100?", "削除しますか？"), in a
  // dialog, a popover or an action sheet: what it agrees to is not known to be safe. No, Cancel or Close declines it.
  { name: "confirms a question", risk: "commit", when: (f, ctx) => isButton(f) && (agrees(f, ctx) || STRONG_TYPE.test(f.buttonType ?? "")) && !declines(f, ctx) && asks(f, ctx) },
  { name: "agrees to a dialog", risk: "navigate", when: (f, ctx) => isButton(f) && agrees(f, ctx) && !!f.dialog && safeDialog(f, ctx) },
  // OK, Continue or Yes of any other dialog or popover: what it agrees to is not known, whether its text asks or not.
  { name: "agrees to a dialog that is not known to be safe", risk: "commit", hint: DIALOG_HINT, when: (f, ctx) => isButton(f) && (agrees(f, ctx) || YES_TEXT.test(f.text.trim())) && !!f.dialog },
  // Any other of its own buttons ("Go", "Next"; any button where the reader did not name them), or its emphasized one, in a
  // dialog or popover not known to be safe: only No, Cancel, Close, Back, Help or Display decline what it says. The entries
  // of a list in it (a popover's menu) and its links are judged by their texts.
  {
    name: "button of a dialog that is not known to be safe",
    risk: "commit",
    hint: DIALOG_HINT,
    when: (f, ctx) =>
      BUTTON_LIKE.test(f.type) && !/Link$/.test(f.type) && !!f.dialog && DIALOG_LIKE.test(f.dialog.type) && (!f.dialog.buttons || f.dialog.buttons.includes(f.text) || STRONG_TYPE.test(f.buttonType ?? "")) && !declines(f, ctx) && !safeDialog(f, ctx),
  },
  { name: "button of a filter bar or value help", risk: "read", when: (f) => isButton(f) && (!!f.inFilterBar || !!f.inValueHelp) },
  // "Scan" beside a field opens the barcode scanner, which scans into the field; the driver closes it when it runs no
  // app code. Only with press handlers all named for scanning and for nothing that writes (bench 2026-12-07, INV-01:
  // set's Tab put the focus on it, and Enter was refused in every run).
  { name: "opens the barcode scanner", risk: "navigate", when: (f) => isButton(f) && !f.dialog && SCAN_TEXT.test(f.text.trim()) && scanOnly(f) },
  { name: "text says it does not write", risk: "navigate", when: (f, ctx) => (isButton(f) || isPressable(f)) && safeText(f, ctx) },
  { name: "emphasized button of a footer toolbar", risk: "commit", when: (f) => isButton(f) && !!f.inFooter && STRONG_TYPE.test(f.buttonType ?? "") },
  { name: "emphasized button of a dialog", risk: "commit", when: (f) => isButton(f) && !!f.dialog && DIALOG_LIKE.test(f.dialog.type) && STRONG_TYPE.test(f.buttonType ?? "") },
  // A link whose press runs a handler not named for moving ("onAssign") is judged as a button.
  { name: "link", risk: "navigate", when: (f) => isLink(f) && onlyMoves(f) },
  // The main part of a split menu button runs an action: judged as a button.
  { name: "button that opens a menu", risk: "navigate", when: (f) => /MenuButton$/.test(f.type) && f.menuOnly !== false },
  { name: "icon says it does not write", risk: "navigate", when: (f) => (isButton(f) || isPressable(f)) && !f.text && ICON_SAFE.test(f.icon ?? "") },
  { name: "button that is not known to be safe", risk: "commit", when: (f) => isButton(f) },
  { name: "control with a press handler that is not known to be safe", risk: "commit", detail: smartLinkDoubt, when: (f) => isPressable(f) },
];

/**
 * A control as the user knows it: its short class and its text, else its label as the view shows it (a field's label,
 * a list entry's shown text: SAP-201), else its icon, else the end of its id.
 */
const label = (f: ControlFacts) => `${f.type.replace(/^.*\./, "").toLowerCase()} "${f.text || f.label || f.icon || f.id.split(/--|::/).pop()}"`;

/** Pressing, clicking or selecting one control. */
export function assessControl(f: ControlFacts, ctx: RuleContext = {}): Assessment & { rule: string } {
  for (const r of RULES)
    if (r.when(f, ctx)) {
      const said = r.hint ?? r.detail?.(f, ctx);
      return { risk: r.risk, reason: `${label(f)}: ${r.name}${said ? ` (${said})` : ""}`, rule: r.name };
    }
  // A text, a title, a layout: nothing to press.
  return { risk: "navigate", reason: label(f), rule: "default" };
}

/**
 * {"do":"select","id":<table>,"col":"<titles>"}: columns of a smart table or a V4 table shown through the table's own
 * settings (fiori/driver.ts showColumns: its Settings button, a tick on each column's row, OK). `press`: the Settings
 * button as the rules judge it. A change of the view where the table keeps its settings in a view the user saves, or
 * on the page only; a write where it saves them for the user on the server as they change, or does not say where
 * (ColumnSettings.keeps): the dialog's OK is judged the same when it is pressed alone (SAVES_SETTINGS_RULE).
 */
export function assessColumns(press: Assessment, s: { what: string; keeps: "view" | "page" | "server" | "unknown" }, titles: string[]): Assessment {
  const what = `columns ${titles.map((t) => `"${t}"`).join(", ")} of ${s.what}`;
  if (press.risk === "commit") return { ...press, reason: `${what}: its Settings button: ${press.reason}` };
  if (s.keeps === "view") return { risk: "navigate", reason: `${what}: shown through its settings (a change of the view, saved only when the user saves the view)` };
  if (s.keeps === "page") return { risk: "navigate", reason: `${what}: shown through its settings (kept on the page only)` };
  const why = s.keeps === "server" ? "this table saves its settings for the user on the server as they change, not in a view the user saves" : "this table does not say where it keeps its settings, so it may save them for the user on the server";
  return {
    risk: "commit",
    reason: `${what}: ${why}`,
    refusal: `The columns were not shown: ${why}, and writes are off. To prepare it for the user, tick the columns in the table's settings and leave its OK to them; or read the value where it is shown (the row's object page, another app).`,
  };
}

/** The launchpad's Sign Out entry by its id (old and new user menu), in any language. */
const ID_LOGOFF = /(?:^|-)logoutBtn$/;

/**
 * An address that ends the logon: the ICF logoff service, or any path with a step named for logging off
 * ("/sap/bc/ui2/logoff", an alias), a session command that logs off, the launchpad's logout intent.
 */
const LOGOFF_ADDRESS = /\/sap\/public\/bc\/icf\/logoff|\/(log-?off|log-?out|sign-?off|sign-?out)(?:[/?#;.]|$)|sap-sessioncmd\s*=\s*logoff|#Shell-log(?:out|off)\b/i;
/** The launchpad's address, against which a relative link is resolved: the browser resolves it against the page's. */
const FLP_BASE = "https://flp.invalid/sap/bc/ui2/flp";
/**
 * An address as the browser sends it: without tabs and line breaks, "\\" as "/", "." and ".." resolved (against the
 * launchpad's path), "//" as one "/". Undefined when it does not parse.
 */
function sentAs(href: string): string | undefined {
  try {
    const u = new URL(href.replace(/[\t\n\r]/g, "").replace(/\\/g, "/"), FLP_BASE);
    return `${u.pathname.replace(/\/{2,}/g, "/")}${u.search}${u.hash}`;
  } catch {
    return undefined;
  }
}
const logsOffTo = (href: string) => {
  const rounds = decodeRounds(href);
  // What it goes to is not known: it may be the logoff.
  if (rounds === undefined) return true;
  return [href, ...rounds].some((t) => LOGOFF_ADDRESS.test(t) || LOGOFF_ADDRESS.test(sentAs(t) ?? ""));
};
/** A handler named for logging off: "onLogout", "onSignOut", "onSignoff", "handleLogOff". */
const handlerLogsOff = (h: string) => {
  const t = handlerWords(h).join(" ");
  return endsLogon(t) || endsLogon(t.replace(/\b(log|sign)(off|out)\b/g, "$1 $2"));
};
/**
 * A dialog's text without its title and without the labels of the buttons that end it and only decline (Cancel,
 * Close, No): its footer's "Cancel" is no "Select Tag ... Cancel" that cancels a document (field test 2026-12-13, a
 * value list's entry refused). Any other label stays: a SelectDialog's confirm button renamed "Assign" says what its
 * confirm does.
 */
function withoutDeclines(d: NonNullable<ControlFacts["dialog"]>): string {
  let body = bodyOf(d).trimEnd();
  for (const label of [...(d.buttons ?? [])].reverse()) {
    if (!label || !body.endsWith(label) || !DECLINE_LABEL.test(label.trim())) break;
    body = body.slice(0, -label.length).trimEnd();
  }
  return body;
}
/** A button label that only declines, in the languages of the word table. */
const DECLINE_LABEL = /^(?:cancel|close|no|abbrechen|schließen|nein|annuler|fermer|non|cancelar|cerrar|no)$/iu;
/** A dialog's text without its title and without its buttons' labels, which the reader's text ends with. */
function bodyWithoutButtons(d: NonNullable<ControlFacts["dialog"]>): string {
  let body = bodyOf(d).trimEnd();
  for (const label of [...(d.buttons ?? [])].reverse()) if (label && body.endsWith(label)) body = body.slice(0, -label.length).trimEnd();
  return body;
}
/**
 * Does pressing it end the logon? "Sign Out", "Log Off" by its text (a button, a list entry, anything pressed but a
 * field); the launchpad's entry by its id; a handler named for it ("onLogout", "onSignOut"); a link to the logoff
 * address; a button, not known to be safe, of a dialog or popover whose title or one of whose sentences is about
 * signing out ("Sign Out", "Are you sure you want to sign out", "You are about to sign out. Continue?": its OK or
 * Yes; Cancel is safe). The labels of the other buttons, last in its text ("Continue Working Sign Out" of a session
 * timeout), say nothing about what this one does: left out where the reader names them, else a sentence must end.
 */
const endsSession = (f: ControlFacts, risk: Risk, ctx: RuleContext) => {
  if (ID_LOGOFF.test(f.id)) return true;
  if (isField(f)) return false;
  if (endsLogon(f.text) || (f.handlers ?? []).some(handlerLogsOff)) return true;
  const to = address(f);
  if (to && logsOffTo(to)) return true;
  if (!f.dialog || !(isButton(f) || isPressable(f))) return false;
  if (risk !== "commit" && !agrees(f, ctx) && !YES_TEXT.test(f.text.trim()) && !STRONG_TYPE.test(f.buttonType ?? "")) return false;
  // The question in any words SAP asks it ("Voulez-vous vous déconnecter ?"): core/words.ts asksLogoff, every surface's rule.
  if (asksLogoff(f.dialog.title)) return true;
  return f.dialog.buttons ? sentences(bodyWithoutButtons(f.dialog)).some((x) => asksLogoff(x)) : sentences(bodyOf(f.dialog)).some((x) => ended(x) && asksLogoff(x));
};

/** The question of a dialog when it asks whether to log off (its title, else a sentence of its body); undefined otherwise. */
function logoffDialog(d: NonNullable<ControlFacts["dialog"]>): string | undefined {
  if (asksLogoff(d.title)) return [d.title, bodyWithoutButtons(d)].join(" ").trim();
  const body = d.buttons ? bodyWithoutButtons(d) : bodyOf(d);
  return sentences(body).find((x) => asksLogoff(x) && (!!d.buttons || ended(x)));
}

/**
 * A press of one control; ending the logon is refused on its own rule (core/guard.ts, SAP_ALLOW_LOGOFF). An answer to
 * a log-off question that would also save ("Save the changes before you log off?" / Yes, Save) is refused under every
 * policy (ending); No, "Don't Save" or "Discard" to it logs off without saving.
 */
function pressOf(f: ControlFacts, ctx: RuleContext): Assessment {
  const a = assessControl(f, ctx);
  const q = f.dialog && (isButton(f) || isPressable(f)) ? logoffDialog(f.dialog) : undefined;
  if (q && commitBesides(["log off", "confirm"], q) && (dropsSave(f.text) || safeWord(ctx.language, f.text) === "no")) return { ...a, ...closes(`${a.reason} on the dialog "${q.slice(0, 80)}": logs off without saving`) };
  if (!endsSession(f, a.risk, ctx)) return a;
  const writes = q ? logoffAnswerWrites(f.text, q) : commitBesides(["log off"], f.text);
  return { ...a, ...ending(a.reason, writes) };
}

/** Keys the Fiori driver knows, by the name Playwright presses. */
export const KEYS: Record<string, { press: string; risk: Risk }> = {
  enter: { press: "Enter", risk: "navigate" },
  space: { press: "Space", risk: "navigate" },
  escape: { press: "Escape", risk: "navigate" },
  esc: { press: "Escape", risk: "navigate" },
  tab: { press: "Tab", risk: "read" },
  "shift+tab": { press: "Shift+Tab", risk: "read" },
  f4: { press: "F4", risk: "read" },
  arrowdown: { press: "ArrowDown", risk: "read" },
  arrowup: { press: "ArrowUp", risk: "read" },
  arrowleft: { press: "ArrowLeft", risk: "read" },
  arrowright: { press: "ArrowRight", risk: "read" },
  pagedown: { press: "PageDown", risk: "read" },
  pageup: { press: "PageUp", risk: "read" },
  home: { press: "Home", risk: "read" },
  end: { press: "End", risk: "read" },
  back: { press: "Back", risk: "navigate" },
  // In a field or on a token they edit unsaved input; anywhere else they may delete what is selected (see assessAction).
  delete: { press: "Delete", risk: "navigate" },
  backspace: { press: "Backspace", risk: "navigate" },
  "control+s": { press: "Control+s", risk: "commit" },
  "control+enter": { press: "Control+Enter", risk: "commit" },
};
/** SAP GUI virtual keys an agent may send out of habit: 0 Enter, 3 Back, 4 F4, 11 Save, 12 Cancel. */
const VKEYS: Record<number, string> = { 0: "enter", 3: "back", 4: "f4", 11: "control+s", 12: "escape" };

/** The key of a key action, normalised to an entry of KEYS (or undefined). */
export function keyOf(action: Action): { name: string; press: string; risk: Risk } | undefined {
  const k = action.key ?? action.value;
  const raw = typeof k === "number" || /^\d+$/.test(String(k ?? "")) ? VKEYS[Number(k)] : String(k ?? "");
  const name = (raw ?? "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/^ctrl\+/, "control+")
    .replace(/^return$/, "enter");
  const e = KEYS[name];
  return e ? { name, ...e } : undefined;
}

/**
 * A function code in a launchpad or Web GUI address: DYNP_OKCODE, DYNP_NO1ST, okcode=, or a transaction started
 * with "*", which runs its first screen's function (sap-ui2-tcode=*VA02 ..., ~transaction=*SA38 ...).
 */
const FUNCTION_CODE = /dynp_okcode|dynp_no1st|okcode\s*=|(?:sap-ui2-tcode|~?transaction)=[^&]*(%2a|\*)/i;

/**
 * Why an address runs a function, or undefined. Read as SAP may read it, in every round of its escapes undone
 * ("DYNP_OKCOD%45"); one that does not decode fails closed, as what it runs is unknown.
 */
function runsFunction(app: string): string | undefined {
  const rounds = decodeRounds(app);
  if (rounds === undefined) return 'the address does not decode (write a literal "%" as %25, and escape the address once), so what it does is unknown';
  return [app, ...rounds].some((t) => FUNCTION_CODE.test(withoutDisplayStart(t))) ? "the address carries a function code" : undefined;
}

/**
 * A transaction that only displays (core/words.ts DISPLAY_TCODES: ME23N, VA03...) started with "*", as the command
 * "/*ME23N" starts it: its first screen is skipped with Enter, which opens the object for display. The okcode surfaces
 * run "/*ME23N" with writes off; the launchpad's "Display Purchase Order Advanced" (#PurchaseOrder-display?uitype=advanced,
 * which the server proposes for ME23N) may start it so (field test 2026-12-15). Screen fields may follow, with no
 * function code: "Display Purchase Order - Advanced" starts "*ME23N UITYPE=advancedNoPar;" (SAP-190, SAP-200), which
 * fills a field and displays. Taken out before FUNCTION_CODE is matched, its fields kept; a function code after it
 * ("*ME23N DYNP_OKCODE=...", "*ME23N X=1;BDC_OKCODE=..."), a field not on START_FIELD's allow-list ("OK_CODE=", "FCODE=",
 * "SY-UCOMM="), a value that is not a plain word or number, any other
 * transaction ("*VA02 VBAK-VBELN=1"), or an escaped "&" after it keeps the address a function code.
 */
const SP = "(?:[ +]|%(?:25)*20)";
const EQ = "(?:=|%(?:25)*3d)";
const SC = "(?:;|%(?:25)*3b)";
/**
 * One screen field and its value, by an allow-list of names: UITYPE, or a document key of a screen structure
 * ("MEPO_TOPLINE-EBELN"), never a system field (SY-, SYST-). Any other name may be the screen's OK-code field (OK_CODE,
 * FCODE, SY-UCOMM, DYNP_OKCODE, BDC_OKCODE) and keeps the address a function code (SAP-200). The value a plain word or number.
 */
const START_FIELD = `(?:UITYPE|(?!SYST?-)[A-Z][A-Z0-9_]*-(?:${["EBELN", "VBELN", "BELNR", "BUKRS", "GJAHR", "MATNR", "WERKS", "KUNNR", "LIFNR", "AUFNR", "QMNUM", "EQUNR", "BANFN", "MBLNR", "MJAHR"].join("|")}))${EQ}[A-Z0-9_.-]*`;
/**
 * The first screen skipped (DYNP_NO1ST=1), as "*" skips it: with its Enter, which in a display transaction opens the
 * object named in its key fields for display. Alone, as the launchpad's #AccountingDocument-displayDocument starts FB03
 * ("*FB03 DYNP_NO1ST=1;RF05L-BELNR=…;RF05L-BUKRS=…;RF05L-GJAHR=…", release checks 0.8.4 and 0.9.0, SAP-219), or with
 * that Enter by function code: "DYNP_NO1ST=1;DYNP_OKCODE=ENT2", as #SalesOrder-display starts VA03 ("*VA03
 * DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636", release check 0.8.2). ENT2 is the Enter of the sales document's initial
 * screen (SAPMV45A, ENTER_CODES). Any other code, a second code, another value of DYNP_NO1ST or another transaction keeps
 * the address a function code.
 */
const NO1ST = `DYNP_NO1ST${EQ}1`;
const ENTER_OKCODE = `DYNP_OKCODE${EQ}([A-Z0-9_]+)`;
const ENTER_CODES: ReadonlyMap<string, string> = new Map(["VA03", "VA13", "VA23"].map((t) => [t, "ENT2"]));
const START_ITEM = `(?:${START_FIELD}|${NO1ST}|${ENTER_OKCODE})`;
const DISPLAY_START = new RegExp(`((?:sap-ui2-tcode|~?transaction)=)(?:\\*|%2a)([A-Z0-9_]+)((?:${SP}+${START_ITEM}(?:${SC}${SP}*${START_ITEM})*${SC}?)?${SP}*)(?=&|#|$)`, "gi");
const ENTER_OKCODE_G = new RegExp(ENTER_OKCODE, "gi");
const NO1ST_G = new RegExp(NO1ST, "gi");
const withoutDisplayStart = (t: string) =>
  t.replace(DISPLAY_START, (m: string, key: string, code: string, fields: string) => {
    if (!displayTransaction(code)) return m;
    const codes = [...fields.matchAll(ENTER_OKCODE_G)].map((c) => (c[1] ?? "").toUpperCase());
    // At most one function code, the transaction's own Enter (ENTER_CODES); none skips the first screen with Enter.
    if (codes.length > 1 || (codes.length === 1 && ENTER_CODES.get(code.toUpperCase()) !== codes[0])) return m;
    return `${key}${code}${fields.replace(ENTER_OKCODE_G, "").replace(NO1ST_G, "")}`;
  });

/**
 * Fiori elements start an app in edit or create mode when its address says so (preferredMode=edit or create: a
 * draft is made at once), and show a draft in edit mode (IsActiveEntity=false, a DraftUUID that is not all zeros).
 */
const EDIT_MODE = /[?&]preferredMode=(?!display(?:&|$))|[?&]mode=(?:edit|create)\b|[?&]change_mode=edit\b|IsActiveEntity=false|DraftUUID=guid'(?!0{8}-0{4}-0{4}-0{4}-0{12}')/i;

/** Why an address opens an app in edit mode, or undefined; read decoded as runsFunction reads it. Exported for tests. */
export function opensEditMode(app: string): string | undefined {
  const rounds = decodeRounds(app) ?? [];
  return [app, ...rounds].some((t) => EDIT_MODE.test(t)) ? "the address opens the app in edit mode (a draft)" : undefined;
}

/**
 * Why the address the launchpad resolved an intent to (its target mapping's URL, with the mapping's default parameters:
 * "...?preferredMode=create", Web Dynpro's "change_mode=EDIT") starts the app writing, or undefined.
 */
export function targetWrites(url: string): string | undefined {
  const why = runsFunction(url) ?? opensEditMode(url);
  // The address itself is said: what the launchpad resolved the intent to is a fact the agent and a field test can
  // check (ME23N's "Display Purchase Order Advanced", field test 2026-12-15, never showed it). A long one is said by
  // the part that decided, decoded ("~transaction=*MMPURPAMEPO DYNP_NO1ST=1;DYNP_OKCODE=ONLI", SAP-200): cut at 160
  // characters, the escaped address hid it.
  const shown = url.length > 160 ? (decisivePart(url) ?? `${url.slice(0, 159)}…`) : url;
  return why ? `the launchpad starts it with ${why.replace(/^the address /, "an address that ")}: ${shown}` : undefined;
}

/**
 * The part of an address that makes it run a function or open edit mode, in the last round of its escapes undone
 * that shows it, with up to 50 characters on each side: "…~transaction=*MMPURPAMEPO DYNP_NO1ST=1;DYNP_OKCODE=ONLI;…".
 * Undefined when no round shows one.
 */
function decisivePart(url: string): string | undefined {
  const rounds = [url, ...(decodeRounds(url) ?? [])].reverse();
  for (const t of rounds) {
    const fn = FUNCTION_CODE.exec(withoutDisplayStart(t))?.[0];
    // Found again in the round as written: taking out a display start drops its "*".
    const at = fn !== undefined ? t.toLowerCase().indexOf(fn.toLowerCase()) : -1;
    const edit = at < 0 ? EDIT_MODE.exec(t) : null;
    const from = at >= 0 ? at : (edit?.index ?? -1);
    if (from < 0) continue;
    const to = from + (at >= 0 ? (fn as string).length : (edit as RegExpExecArray)[0].length);
    const a = Math.max(0, from - 50);
    const b = Math.min(t.length, to + 50);
    return `${a > 0 ? "…" : ""}${t.slice(a, b)}${b < t.length ? "…" : ""}`;
  }
  return undefined;
}

/**
 * The launchpad intent of an open action: "#SalesOrder-manage", with or
 * without "#", with parameters ("?SalesOrder=4711") and an inner route
 * ("&/Detail/1"). Never a URL: the tab stays on the launchpad it is on.
 */
/** An open action's key as one short text: "USCU_S04", "SalesOrder=4711,Item=10". */
export function keyText(key: unknown): string {
  const t = typeof key === "object" && key ? Object.entries(key).map(([k, v]) => `${k}=${String(v)}`).join(",") : String(key);
  return t.slice(0, 80);
}

export function intentOf(app: unknown): string | undefined {
  if (typeof app !== "string") return undefined;
  const h = app.trim().replace(/^#?/, "#");
  // "'" is allowed: OData keys in an inner route are quoted ("&/C_Customer('USCU_S04')").
  return /^#[A-Za-z0-9_]+-[A-Za-z0-9_]+(?:[?&~/][^\s#]*)?$/.test(h) && !/[<>"`\\]|\/\/|javascript:/i.test(h) ? h : undefined;
}

/**
 * What the page says about the place a key would land: the focused control and the open dialog's default button.
 * `alsoFocused`, `alsoDefaults`: what other frames of the page say, when they say something else: which one gets
 * the key is not known, so each is judged.
 */
export interface KeyContext extends RuleContext {
  focused?: ControlFacts | undefined;
  dialogDefault?: ControlFacts | undefined;
  alsoFocused?: ControlFacts[] | undefined;
  alsoDefaults?: ControlFacts[] | undefined;
  /** UI5 frames of the page that did not answer: what a key lands on there is not known. */
  unanswered?: number | undefined;
  /** The focus is in a frame this server does not read (a BSP page, a Web Dynpro app not recognised as one): only Tab and Shift+Tab are known to stay in the page, and Back is the launchpad's. */
  unreadFocus?: boolean | undefined;
  /** The focus is on no SAPUI5 control (ui5.ts ControlResult.foreign): on a page that draws its own content ("all"), or on a button or field of the page's own beside SAPUI5's ("press"). */
  foreignFocus?: "all" | "press" | undefined;
}

const SEARCH_VERBS = new Set(["search", "filter", "find", "query", "lookup", "suggest"]);
/** Stems of a handler's name that write ("onPostGoodsReceipt", "onSaveChange", "onApproveSelected"). */
const HANDLER_WRITES = /save|create|post(?!al)|delet|approv|reject|release|activat|commit|send/i;
/** Does a handler's name say it writes, acts or does a second thing ("onSearchAndPost", "onFilterThenAssign")? A handler with no name says nothing. */
const namedWrites = (h: string) => {
  if (h === ANONYMOUS) return false;
  // The event a handler is named for ("onSearchFieldSubmit", "onEnter") says nothing of what it does.
  const words = handlerWords(h).filter((w) => !/^(submit|submitted|enter|change|changed|live|press|pressed|select|selected|selection)$/.test(w));
  const t = words.join(" ");
  // A join needs a second thing: a minified name alone ("et", "e", "y") joins nothing (field test 2026-12-16, a table's search).
  return HANDLER_WRITES.test(t) || !!commitWord(t) || !!actWord(t) || (words.length > 1 && ALSO.test(t));
};
/**
 * Does an input's submit handler (what Enter runs) write, as far as is known? Yes unless named for searching or moving
 * ("onSearch", "onSearchProducts", "onFilterInvoices", "onNavToDetail") and for nothing that writes: "onSubmit",
 * "onPostGoodsReceipt" and a handler with no name may post what was scanned. In a filter bar or a value help it
 * searches, unless its name says otherwise.
 */
const submitWrites = (h: string, searchesHere: boolean) => {
  if (namedWrites(h)) return true;
  if (searchesHere) return false;
  if (h === ANONYMOUS) return true;
  return !(movesOnly(h) || handlerWords(h).some((w) => SEARCH_VERBS.has(w)));
};
/**
 * What a field runs that writes, or undefined: its submit handler (Enter), its search handler (a search field: it
 * searches, unless its name says it writes), its change or select handler (Enter and Tab, a pick, a tick: only when
 * its name says it writes, as most of them check or fill in).
 */
function fieldRuns(f: ControlFacts, enter: boolean): string | undefined {
  // A search field searches on Enter by its type (sap.m.SearchField's search event), whatever its handler is called
  // ("et", minified: Fiori elements' table search, field test 2026-12-16); a handler named for a write still counts.
  const searchesHere = !!f.inFilterBar || !!f.inValueHelp || !!f.search;
  if (enter) {
    const submit = (f.enterHandlers ?? []).find((h) => submitWrites(h, searchesHere));
    if (submit) return submit;
    const search = (f.searchHandlers ?? []).find(namedWrites);
    if (search) return search;
  }
  return (f.changeHandlers ?? []).find(namedWrites);
}

/**
 * The popup on top of a compact view, by its kind and title, with its last buttons that have a text (a dialog's footer
 * comes last): for the answer when a popup covers the control asked for (0.8.3 release check: "a popup covers it;
 * answer or close the popup first" named neither). undefined when the view shows no popup.
 */
export function popupInTheWay(view: string): string | undefined {
  const lines = view.split("\n");
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (/^\s*POPUP /.test(lines[i] ?? "")) {
      at = i;
      break;
    }
  if (at < 0) return undefined;
  const head = /^(\s*)POPUP (\S+) #\S+(?: "([^"]*)")?(?:: "([^"]*)")?/.exec(lines[at] ?? "");
  if (!head) return undefined;
  const indent = (head[1] ?? "").length;
  const buttons: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.length - l.trimStart().length <= indent) break;
    const b = /^\s*Button #(\S+)(?: "([^"]*)")?(?:: "([^"]*)")?/.exec(l);
    const text = b && (b[3] ?? b[2]);
    if (b && text) buttons.push(`#${b[1]} "${text}"`);
  }
  const title = head[4] ?? head[3];
  return `${head[2]}${title ? ` "${title}"` : ""} is open${buttons.length ? ` (its buttons: ${buttons.slice(-3).join(", ")})` : ""}`;
}

/**
 * The answer for an id the screen does not have, as the driver gives it when an action cannot find its
 * control. A whole line pasted from sap_look ("navpopover.SmartLink #__link0-__clone1") is named with the
 * id it holds; a text with spaces is told apart from an id.
 */
export function noControl(id: string, close: string[] = []): ActionError {
  const want = id.trim();
  const pasted = /^[\w.$:-]+\s+#(\S+)$/.exec(want)?.[1];
  const hint = pasted
    ? ` "${want}" is a line of sap_look, type and id: the id is the text after #, "${pasted}".`
    : /\s/.test(want)
      ? " An id has no spaces: it is the text after # on the control's line, not the text the control shows."
      : /^(?:wnd\[\d+\]\/)?(?:tbar\[\d\]\/)?btn\[\d+\]$/.test(want)
        ? ` "${want}" is an SAP GUI id: a Fiori page names its buttons by the text after # (Back is #backBtn).`
        : "";
  return new ActionError(`No control "${want}" on this screen${closestText(close)}.${hint} Take the id from sap_look (the text after # in the compact view); the screen may have changed.`);
}

/**
 * The refusal of an id several controls answer to: nothing is guessed, each is named with its handle. `kept`: each is
 * of an app the launchpad keeps in the background, where an action on it is refused too: no id is given, the look is.
 */
export function severalControls(id: string, several: string[], kept?: { showing: string; apps: string[] }): ActionError {
  if (kept)
    return new ActionError(
      `"${id.trim()}" names no control of #${kept.showing}, the app this tab shows: only controls of ${kept.apps.length === 1 ? "an app" : "apps"} the launchpad keeps in the background (${kept.apps.map((a) => `#${a}`).join(", ")}). Nothing was done. The ids of #${kept.showing} are in sap_look.`,
    );
  return new ActionError(`"${id.trim()}" names several controls${several.length ? `: ${several.join(", ")}` : ""}. Nothing was done. Use the id of the one you mean (the text after #).`);
}

/** The ids of a compact Fiori view (the text after #), each with its control's type when the line names one. */
export function viewHandles(view: string): { id: string; type: string; label?: string }[] {
  const out: { id: string; type: string; label?: string }[] = [];
  for (const line of view.split("\n")) {
    if (/^(PAGE|FIORI|FILTERS|DRAFT|SCROLL) /.test(line)) continue;
    for (const m of line.matchAll(/(?:^|\s)(?:([\w.]+) )?#([^\s"]+)(?: "([^"]*)")?/g)) {
      const id = (m[2] ?? "").replace(/[:;,)]+$/, "");
      if (id) out.push({ id, type: m[1] && !/^\d+$/.test(m[1]) ? m[1] : "", ...(m[3] ? { label: m[3] } : {}) });
    }
  }
  return out;
}

/**
 * The `n` ids of a Fiori view closest to `want`, for the refusal of an id that names nothing: first those that end
 * with it at a "-", ":" or "." ("__clone19" for ":ColumnListItem-__clone19"), then those that hold it, then those it
 * holds ("responsiveTable" for "responsiveTable-0"), then by edits of the last part; rows and shorter ids first. With the
 * control's type: ":ColumnListItem-__clone19 (ColumnListItem)".
 */
export function closestFioriIds(handles: { id: string; type: string; label?: string }[], want: string, n = 4): string[] {
  const w = want.trim().replace(/^#/, "").replace(/^:+/, "").toLowerCase();
  if (!w) return [];
  // A row before the controls in it: a "__cloneN" names a row and each of its cells.
  const rowFirst = (h: { type: string }) => (/(ListItem|Row)$/.test(h.type) ? 0 : 1);
  const lastPart = (x: string) => x.slice(Math.max(x.lastIndexOf("-"), x.lastIndexOf(":"), x.lastIndexOf(".")) + 1);
  const seen = new Set<string>();
  // The control a label names: one field of that label only. A dialog's title is also its buttons' and its toolbar's
  // label ("Journal Entry Date" on the value help, its OK and its Cancel): a label shared names none of them.
  const field = (h: { type: string; label?: string }) => !!h.label && !/(Button|Title|Dialog|Popover|Bar|Toolbar|Page|Link)$/.test(h.type);
  const labelled = handles.filter((h) => field(h) && h.label?.trim().toLowerCase() === w);
  const byLabel = new Set(new Set(labelled.map((h) => h.id)).size === 1 ? labelled.map((h) => h.id) : []);
  return handles
    .filter((h) => !seen.has(h.id) && !!seen.add(h.id))
    .map((h) => {
      const id = h.id.toLowerCase().replace(/^:+/, "");
      const at = id.length - w.length - 1;
      const a = lastPart(id);
      const b = lastPart(w);
      const edits = Math.min(distance(id, w) / Math.max(id.length, w.length, 1), 0.05 + distance(a, b) / Math.max(a.length, b.length, 1));
      let d = edits;
      // A control's label written as its id ("Purchasing Document", 4 failed calls in the 0.8.3 release check): that control.
      if (byLabel.has(h.id)) d = 0.01;
      if (id === w) d = 0;
      else if (id.endsWith(w) && at >= 0 && /[-:.~]/.test(id.charAt(at))) d = Math.min(d, 0.02);
      else if (w.length >= 3 && id.includes(w)) d = Math.min(d, 0.1);
      else if (id.length >= 4 && w.includes(id)) d = Math.min(d, 0.2);
      return { h, d };
    })
    .filter((x) => x.d <= 0.5)
    .sort((a, b) => a.d - b.d || rowFirst(a.h) - rowFirst(b.h) || a.h.id.length - b.h.id.length)
    .slice(0, n)
    .map((x) => `${x.h.id}${x.h.type ? ` (${x.h.type}${x.d === 0.01 ? ` "${x.h.label}"` : ""})` : ""}`);
}

/** "expand" or "collapse" of a tree action on a Fiori tab (a UI5 tree's node, SAP-194), else undefined. */
export function fioriTreeHow(action: Action): "expand" | "collapse" | undefined {
  if (action.do !== "tree") return undefined;
  const how = String(action.how ?? "").toLowerCase();
  return how === "expand" || how === "open" ? "expand" : how === "collapse" || how === "close" ? "collapse" : undefined;
}

/**
 * One action, from the facts of its control (undefined when the id is not on
 * the screen: the action fails here with "No control", before any risk is judged).
 */
export function assessAction(action: Action, rawFacts: ControlFacts | undefined, rawCtx: KeyContext = {}): Assessment {
  // Read as the word tables read it: no invisible characters, fullwidth and compatibility letters folded (core/words.ts visible).
  const facts = folded(rawFacts);
  const ctx = folded(rawCtx);
  const d = action.do === "fill" ? "set" : action.do === "double" ? "dblclick" : action.do;
  if (d === "scroll" || d === "f4") return { risk: "read", reason: d === "f4" ? "value help" : "scroll" };
  if (d === "key") {
    const k = keyOf(action);
    if (!k) return { risk: "commit", reason: `key ${JSON.stringify(action.key ?? action.value ?? "")} is not one the Fiori surface knows` };
    if (k.risk === "commit") return { risk: "commit", reason: `key ${k.press} saves in Fiori apps` };
    const focused = [ctx.focused, ...(ctx.alsoFocused ?? [])];
    if ((k.name === "enter" || k.name === "space" || k.name === "delete" || k.name === "backspace") && ctx.unanswered)
      return { risk: "commit", reason: `key ${k.press}: a frame of the page did not answer, so what the key lands on is not known (try again when the page is idle)` };
    // In a frame this server does not read (a BSP page, a Web Dynpro app not recognised as one), every key but Tab and Shift+Tab may reach SAP: Enter and
    // Space press what has the focus, F-keys and Escape run the app's functions (Escape its dialog's Close), the arrows
    // choose in a dropdown or a radio group with a round trip (live 2026-12-06: Enter and F8 in a freight order did).
    // Back is no key into the frame: it presses the launchpad's own back button or goes back in the top frame's history.
    if (ctx.unreadFocus && k.name !== "tab" && k.name !== "shift+tab" && k.name !== "back")
      return { risk: "commit", reason: `key ${k.press}: the focus is in a frame this server does not read, so what the key lands on is not known. To leave it, use key Back or open another app` };
    // The same on what the page draws itself: an SAP Analytics Cloud story's buttons are no SAPUI5 controls (#368).
    if ((ctx.foreignFocus === "all" && k.name !== "tab" && k.name !== "shift+tab" && k.name !== "back") || (ctx.foreignFocus === "press" && /^(enter|space|delete|backspace)$/.test(k.name)))
      return { risk: "commit", reason: `key ${k.press}: the focus is on a part of the page that is no SAPUI5 control, so what the key does there is not known` };
    if (k.name === "delete" || k.name === "backspace") {
      const f = ctx.focused;
      if (f && focused.every((x) => !!x && fieldType(x) && !isButton(x))) return { risk: "navigate", reason: `key ${k.press} in ${label(f)}` };
      return { risk: "commit", reason: `key ${k.press} outside a field or a token may delete what is selected` };
    }
    if (k.name === "enter") {
      // Enter in a field runs its submit, search and change handlers: a press of what they do.
      for (const f of focused) {
        const runs = f && fieldRuns(f, true);
        if (f && runs) return { risk: "commit", reason: `${k.press} in ${label(f)} runs its handler ${runs}, not known to only search or move` };
      }
    }
    // Space ticks the focused checkbox or switch and chooses the focused radio button; an arrow, Home, End, PageUp or
    // PageDown chooses another radio button of the group: the select handlers of the group and its buttons run
    // (SAP-193; the facts of a radio button hold them all).
    if (k.name === "space" || (/^(?:arrow|home$|end$|page)/.test(k.name) && focused.some((f) => !!f && /RadioButton$/.test(f.type)))) {
      for (const f of focused) {
        const runs = f && isField(f) && TOGGLE.test(f.type) ? fieldRuns(f, false) : undefined;
        if (f && runs) return { risk: "commit", reason: `${k.press} on ${label(f)} runs its handler ${runs}, which says it writes` };
      }
    }
    if (k.name === "enter" || k.name === "space") {
      // Enter and Space press the focused button or list entry (a SelectDialog's entry confirms it); Enter also presses the default button of an open dialog.
      for (const f of k.name === "enter" ? [...focused, ctx.dialogDefault, ...(ctx.alsoDefaults ?? [])] : focused) {
        if (!f || !(isButton(f) || isPressable(f) || ROW_LIKE.test(f.type) || ID_LOGOFF.test(f.id))) continue;
        const a = pressOf(f, ctx);
        if (a.risk === "commit") return { risk: "commit", reason: `${k.press} would press ${a.reason}`, ...(a.closes ? { closes: true } : {}) };
      }
    }
    return { risk: k.risk, reason: `key ${k.press}` };
  }
  if (d === "open") {
    const app = intentOf(action.app);
    if (!app) return { risk: "read", reason: "open without a launchpad intent" };
    // A transaction started with a function code runs that function: not a plain navigation.
    const runs = runsFunction(app);
    if (runs) return { risk: "commit", reason: `open ${app.slice(0, 80)}: ${runs}` };
    // Edit mode makes a draft at once: nothing for the user to save on a page they see; said as what to do instead.
    const edits = opensEditMode(app);
    if (edits) return { risk: "commit", reason: `open ${app.slice(0, 80)}: ${edits}`, refusal: `open ${app.slice(0, 80)} was not run: ${edits}. Open the app in display mode: its intent without preferredMode, and "key" for one object.` };
    return { risk: "navigate", reason: `open ${app.slice(0, 80)}${action.key !== undefined ? ` with key ${keyText(action.key)}` : ""}` };
  }
  // A node of a UI5 tree opened or closed (SAP-194): it shows or hides the nodes under it. What the tree runs then
  // (toggleOpenState) is a write only when its name says so, as a field's change handler.
  if (d === "tree" && facts && fioriTreeHow(action)) {
    const how = fioriTreeHow(action) === "expand" ? "open" : "close";
    const runs = (facts.toggleHandlers ?? []).find(namedWrites);
    if (runs) return { risk: "commit", reason: `${how} the node ${label(facts)}: its tree runs ${runs}, which says it writes` };
    return { risk: "read", reason: `${how} the node ${label(facts)}` };
  }
  if (d === "okcode" || d === "tree" || d === "grid" || d === "toolbar") return { risk: "read", reason: `"${d}" needs a Web GUI screen` };
  // An id the screen does not have: said as such, before any risk is judged. Nothing runs, so nothing can be written.
  if (!facts) {
    if (typeof action.id === "string" && action.id.trim()) throw noControl(action.id);
    return d === "press" || d === "click" || d === "select" || d === "dblclick" ? { risk: "commit", reason: `${d} without a control, so what it does is unknown` } : { risk: "read", reason: "no control" };
  }
  if (d === "set" || d === "combo" || d === "check") {
    // On what is not a field (a button, a toggle button, a row, an icon) they land on the control itself: combo
    // opens a dropdown with a click. Judged as a press of it. An action select is a dropdown to combo (its API picks).
    // An input list item holds the input that set types into.
    const field = d === "combo" ? fieldType(facts) : isField(facts) || (d === "set" && /InputListItem$/.test(facts.type));
    const where = facts.inValueHelp ? "value help" : facts.inFilterBar ? "filter" : "";
    const typed: Assessment = !field ? pressOf(facts, ctx) : where ? { risk: "read", reason: `${where} field` } : { risk: "navigate", reason: `unsaved input in ${label(facts)}` };
    // A field's change or select handler runs as the value is left, picked or ticked.
    const changes = field ? fieldRuns(facts, false) : undefined;
    if (changes) return { risk: "commit", reason: `${d} on ${label(facts)} runs its handler ${changes}, which says it writes` };
    // set ends with Enter when asked ("enter": true) and in a search field (the reader's flag, subclasses too):
    // Enter may press the open dialog's default button.
    if (d === "set" && (action.enter === true || facts.search === true || /SearchField$/.test(facts.type))) {
      const enter = assessAction({ do: "key", key: "Enter" }, undefined, { ...ctx, focused: facts, alsoFocused: [] });
      if (enter.risk === "commit") return { ...enter, reason: `set ends with Enter: ${enter.reason}` };
    }
    return typed;
  }
  if (d === "focus") return { risk: "read", reason: "focus" };
  if (d === "press" || d === "click" || d === "select" || d === "dblclick") {
    // A press ticks a checkbox, flips a switch or chooses a radio button; select picks in a field: its change or select
    // handler runs then, as for check (SAP-193).
    const changes = isField(facts) && (TOGGLE.test(facts.type) || d === "select") ? fieldRuns(facts, false) : undefined;
    if (changes) return { risk: "commit", reason: `${d} on ${label(facts)} runs its handler ${changes}, which says it writes` };
    // A double click on a link is its press, once (fiori/ui5.ts ui5Control: one click; SAP-219): a link opens with one.
    return pressOf(facts, d === "press" || d === "click" || (d === "dblclick" && isLink(facts)) ? { ...ctx, clicks: true } : ctx);
  }
  return { risk: "commit", reason: `action "${d}" is not one the Fiori surface knows` };
}

/**
 * What an action does to the draft on screen when the server keeps it (SAP-164), else undefined: a value typed,
 * ticked or picked into a field of the page (a draft sends each change to the server as the field is left), a key
 * that changes the focused field, or the draft's Discard (its Cancel, Discard Draft, the Discard of its question),
 * which deletes it. A search field, a filter bar, a value help's own fields and the settings dialogs of a table only
 * search or change the view; a press that only focuses a field or opens its list changes nothing. Save and Edit are
 * writes by the rules. The driver asks only with writes off, on a page that is a draft the session did not open.
 */
const CHANGES = "it changes a draft this session did not open, which the server saves at once";
/** Keys that leave a focused field's value as it is: they move the focus, open a value help or close a list. */
const KEEPS_VALUE = new Set(["tab", "shift+tab", "f4", "escape", "esc", "back"]);
/** Fields a press changes: it ticks or picks them. */
const TOGGLE = /CheckBox$|Switch$|RadioButton$/;
/** An entry of a list: in a value help or a select dialog, picking it puts its value into a field. */
const ENTRY = (t: string) => (/ListItem$|sap\.ui\.table\.Row$/.test(t) && !/(Action|GroupHeader)ListItem$/.test(t)) || /InputListItem$/.test(t);
export function draftChange(action: Action, rawFacts: ControlFacts | undefined, rawCtx: KeyContext = {}): string | undefined {
  const facts = folded(rawFacts);
  const ctx = folded(rawCtx);
  const d = action.do === "fill" ? "set" : action.do === "double" ? "dblclick" : action.do;
  const typesIn = (f: ControlFacts | undefined) => !!f && isField(f) && !picksFromList(f) && f.search !== true && !/SearchField$/.test(f.type);
  if (d === "key") {
    const k = keyOf(action);
    if (!k || KEEPS_VALUE.has(k.name)) return undefined;
    const focused = [ctx.focused, ...(ctx.alsoFocused ?? [])];
    const field = focused.find((f): f is ControlFacts => typesIn(f));
    if (field) return `key ${k.press} in ${label(field)}: ${CHANGES}`;
    // Enter and Space press what has the focus; Enter also the default button of an open dialog (a value help's OK).
    const pressed = k.name === "enter" ? [...focused, ctx.dialogDefault, ...(ctx.alsoDefaults ?? [])] : k.name === "space" ? focused : [];
    for (const f of pressed) {
      const why = f && draftChange({ do: "press", id: f.id }, f);
      if (why) return `key ${k.press} on ${why.replace(/^press on /, "")}`;
    }
    return undefined;
  }
  if (!facts) return undefined;
  if (d === "set" || d === "combo" || d === "check") return typesIn(facts) || (d === "set" && /InputListItem$/.test(facts.type) && !facts.inFilterBar) ? `${d} on ${label(facts)}: ${CHANGES}` : undefined;
  if (d !== "press" && d !== "click" && d !== "select" && d !== "dblclick") return undefined;
  // A press on an input or a dropdown focuses it or opens its list; a checkbox, a switch or a radio button changes.
  if (typesIn(facts) && (TOGGLE.test(facts.type) || (d === "select" && action.value != null))) return `${d} on ${label(facts)}: ${CHANGES}`;
  // The delete icon of a token inside an editable field of the page (not a filter bar, value help or settings dialog):
  // pressing it removes the token from that field's value.
  if (facts.tokenOfField === true && /\.Icon$/.test(facts.type) && !picksFromList(facts))
    return `${d} on ${label(facts)}: it removes a token from a field, and ${CHANGES}`;
  // An entry of a value help (a dialog's, or the popover of a dropdown or typeahead) or of a select dialog: picking it
  // puts its value into the field the help was opened for. Its transfer button (OK) puts the picked values there.
  const picks = !!facts.inValueHelp || (!!facts.dialog && /SelectDialog$/.test(kindOf(facts.dialog)));
  if (picks && !facts.inFilterBar && ENTRY(facts.type)) return `${d} on ${label(facts)}: its value goes into a field, and ${CHANGES}`;
  if (facts.inValueHelp && !facts.inFilterBar && isButton(facts) && agrees(facts, ctx)) return `${d} on ${label(facts)}: it puts the values picked into a field, and ${CHANGES}`;
  if ((isButton(facts) && !facts.dialog && ID_DISCARD.test(facts.id)) || discardsDraft(facts)) return `${d} on ${label(facts)}: it deletes a draft this session did not open, with the changes in it`;
  return undefined;
}

/**
 * A press that makes a draft on the server: Edit (ID_DRAFT), a list's Create. With writes off it is handed over to
 * the user, and the draft they open with it is the session's to fill in (the driver's `handedOver`, SAP-164).
 */
export function makesDraft(action: Action, facts: ControlFacts | undefined): boolean {
  const d = action.do === "double" ? "dblclick" : action.do;
  return !!facts && (d === "press" || d === "click") && (ID_DRAFT.test(facts.id) || /::StandardAction::Create\b|(?:--|::)addEntry$/i.test(facts.id));
}
