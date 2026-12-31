/**
 * The UI5 control-tree reader for Fiori screens. Four functions that run
 * inside the page (Playwright serialises them with toString()), in every
 * frame where SAPUI5 is loaded:
 *
 * - `ui5Look({ compact })`: the screen as text. Every visible control in
 *   reading order with its type, id, texts, value, state and bindings. The
 *   full view keeps every control and every id; the compact view drops
 *   layout-only controls, cuts ids to their shortest unique tail, puts a
 *   field's label on the field's line, writes table rows as one line each
 *   and says what a link or a row does.
 * - `ui5Control(request)`: resolves an id of the view (full id, or the
 *   compact tail) and either describes the control (for the risk rule), marks
 *   the DOM element the driver then clicks or types into with real input
 *   events, or does what only the control's API can do (dropdown entry,
 *   scrolling).
 * - `ui5Idle(options)`: resolves when UI5 is idle.
 * - `ui5Info()`: what the page knows about itself (user, system, client, app).
 *
 * Each function must stay self-contained: no imports, no outer variables. ui5Control takes the matcher of
 * core/match.ts as its second argument, which its source text brings along (carriesMatcher).
 */

// In-page UI5 globals and controls are untyped.
// biome-ignore lint/suspicious/noExplicitAny: UI5 controls
export type C = any;

/** Attribute the driver's locator finds the action target by. */
export const TARGET_ATTR = "data-sap-mcp-target";

/** What the risk rule needs to know about a control (see risk.ts). */
export interface ControlFacts {
  /** UI5 class, e.g. "sap.m.Button". */
  type: string;
  /** Full UI5 id. */
  id: string;
  /** Text, title or, failing those, the tooltip. */
  text: string;
  /**
   * What the view names it by where it has no text: a field's label, a list entry's first line on screen (SAP-201:
   * refusals named "Field-input" and "__item122"). Only for naming it: no rule of risk.ts reads it.
   */
  label?: string;
  icon?: string;
  /** sap.m.ButtonType of a button: Emphasized, Accept, Reject, Default, Transparent, ... */
  buttonType?: string;
  /** A link's address, or a tile's target. */
  href?: string;
  enabled?: boolean;
  /** Inside the footer toolbar of a page. */
  inFooter?: boolean;
  inFilterBar?: boolean;
  inValueHelp?: boolean;
  /**
   * The dialog or popover the control sits in; its icon names the kind of a message box ("sys-help-2": a question,
   * "error"; a dialog's state as its icon). `buttons`: the texts of its buttons, in order. `asks`: its whole text
   * holds a question mark, also where `text` (its start and its end) cuts it out; `semicolon`: a ";" there, which
   * Greek writes for one. `kind`: the popup around it, where that is another control (a ViewSettingsDialog, a
   * SelectDialog around their sap.m.Dialog). `confirms`: for an entry or a button of a SelectDialog, its confirm handlers.
   * `buttonCount`: a popover with no footer buttons, the buttons in its content. `contentButtons`: where
   * `buttons` is missing, the texts of the buttons drawn in the dialog or popover. `hidden`: the places in `buttons` of
   * those the app does not show now.
   */
  dialog?: {
    type: string;
    title: string;
    text: string;
    openedBy?: string;
    icon?: string;
    buttons?: string[];
    buttonCount?: number;
    contentButtons?: string[];
    hidden?: number[];
    asks?: boolean;
    semicolon?: boolean;
    kind?: string;
    confirms?: string[];
    /**
     * The settings dialog (columns, sort, filter, group; a chart's dimensions and measures) of a smart table, a smart
     * chart or a V4 table that keeps its settings for the user on the server as they change (ColumnSettings.keeps
     * "server", or one that does not say): its OK saves them.
     */
    savesSettings?: boolean;
  };
  /** A sap.m.MenuButton whose press only opens its menu (not the split kind, whose main part runs an action). */
  menuOnly?: boolean;
  /** Names of the control's press handlers (a split menu button's default action too), where the page shows them. */
  handlers?: string[];
  /** An input of type Password. */
  password?: boolean;
  /** A sap.m.SearchField, or a subclass: set ends with Enter there (it searches). */
  search?: boolean;
  /**
   * The delete icon of a sap.m.Token whose tokenizer sits in a field (a MultiInput, a MultiComboBox, a filter field):
   * pressing it takes the token out of the field's value, as the Delete key on the token does.
   */
  tokenOfField?: boolean;
  /** A field by its UI5 class (an input, a select, a check box...), whatever the class is named. */
  field?: boolean;
  /** Names of what Enter runs in the field: its submit handlers (Input). "(anonymous)": a handler with no name. */
  enterHandlers?: string[];
  /** Names of a search field's search handlers. */
  searchHandlers?: string[];
  /** Names of a field's change, select, selectionChange and selectionFinish handlers: they run as the value is left, picked or ticked. */
  changeHandlers?: string[];
  /** A node of a tree (a TreeTable's row, a sap.m.Tree's item): the tree verb opens and closes it. */
  node?: boolean;
  /** Names of its tree's toggleOpenState handlers: they run as a node is opened or closed. */
  toggleHandlers?: string[];
  /**
   * A link that UI5 made in a quick view (sap.m.QuickView, QuickViewCard) or in a smart link's popover of navigation
   * targets (sap.ui.comp.navpopover), not one the app put there: the class of that container, and `handlers`, the
   * names of what the page runs there when a link is pressed (navigate, innerNavigate, linkPress, a beforeNavigationCallback).
   */
  quickView?: { type: string; handlers?: string[] };
  /**
   * A smart link of UI5's class (sap.ui.comp.navpopover.SmartLink, not an app's subclass): its semantic object;
   * `popover`, whether a SmartLinkFieldInfo opens its popover (UI5 1.122 and later: a navigation straight to its one
   * app asks its beforeNavigationCallback first, which the driver can hold); `handlers`, the names of what the page
   * runs on its popover's events (beforePopoverOpens, navigationTargetsObtained, innerNavigate, a semantic object
   * controller's navigate) and its beforeNavigationCallback.
   */
  smartLink?: { semanticObject?: string; popover: boolean; handlers?: string[] };
}

export interface ControlRequest {
  /** Id from the view: full id or compact tail, with or without "#". Empty: the focused control. */
  handle: string;
  /** why: after an act that did not land, why the control does not show, and what works instead (ControlResult why). */
  op: "facts" | "columns" | "click" | "dblclick" | "fill" | "select" | "check" | "combo" | "f4" | "focus" | "scroll" | "grow" | "expand" | "collapse" | "why";
  value?: unknown;
  how?: string;
}

/**
 * A table's own column settings, UI5's: those of the smart table (V2) or of the V4 table (sap.ui.mdc.Table) the control
 * named is, or sits in (ui5Control's "columns"). What the driver needs to show columns in one call, and the guard to
 * judge it.
 */
export interface ColumnSettings {
  /** The control named, as the view writes it: "Table #responsiveTable". */
  what: string;
  /** Its own Settings button ("<smart table>-btnPersonalisation", "<V4 table>-settings"), when it has one to press: its whole id. */
  button?: string;
  /**
   * Where the table keeps its settings: "view" (a view the user saves: variant management), "page" (on the page
   * only), "server" (saved for the user on the server as they change: a smart table with a persistency key and no
   * variant management; a V4 table whose persistence provider is global, or automatic with no variant management, as
   * sap.m.p13n decides it), "unknown" (the table does not say). Real SAPUI5 1.71 to 1.154: "server" posts to
   * /sap/bc/lrep on the dialog's OK, "view" and "page" send nothing.
   */
  keeps: "view" | "page" | "server" | "unknown";
  /**
   * Its settings dialog, when open: its OK and Cancel (whole ids), and the rows of its list of columns when that list
   * is the one drawn, each with its title and whether it is ticked. `more`: rows the list has not loaded. `hidden`:
   * columns the list holds and does not list now (a search typed in the dialog, its "Show Selected").
   */
  dialog?: { ok?: string; cancel?: string; rows?: { id: string; title: string; selected: boolean }[]; more?: number; hidden?: number };
}

export interface ControlResult {
  /**
   * TARGET: the element to act on is marked. DONE: the action is done (API).
   * TWOSTEP: marked, open it and pick the option. FOCUSENTER: marked, focus
   * it and press Enter. Others: why not.
   */
  status: "TARGET" | "DONE" | "TWOSTEP" | "FOCUSENTER" | "FACTS" | "SHOWN" | "NOUI5" | "NOTFOUND" | "SEVERAL" | "NODOM" | "NOITEM" | "DISABLED" | "NOTFIT" | "NOMORE" | "HIDDEN" | "UNDRAWN";
  note: string;
  /**
   * HIDDEN (nothing done), and op "why": why the control does not show, with the call that works instead (its page
   * is kept behind the one on show, its page header is collapsed). UNDRAWN (nothing done, brought into view): a smart
   * field that has drawn no input, and what to do if it draws none. Absent: not known.
   */
  why?: string;
  /** op "why": the control holds other controls (a look at it lists them). */
  holds?: boolean;
  facts?: ControlFacts;
  /** For Enter: the default button of the open dialog. */
  dialogDefault?: ControlFacts;
  /** fill: finish with Enter instead of Tab (search fields). */
  enter?: boolean;
  /** fill: the text to type in place of the value (a range in a filter, as UI5 takes it: "a...b"). */
  text?: string;
  /** With facts: the logon language of the page (`sap.ui.getCore().getConfiguration().getLanguage()`), e.g. "en-US". */
  language?: string;
  /** dblclick: the marked element opens what the control opens with one click (a row's navigation arrow, a link): click it once. */
  single?: boolean;
  /** A press of an object page's Edit: the driver waits until the page is in edit mode. */
  edit?: boolean;
  /** select of an object-page section: its id, for the driver to see that the page stays there. */
  section?: string;
  /**
   * FACTS of the focus: it is on no SAPUI5 control, so nobody can say what a key does there (#368). "all": the page
   * draws its own content (no SAPUI5 control is on it), and any key may run something. "press": a button, a link or a
   * field of the page's own beside SAPUI5's controls, or straight in one that only holds others (HTML, a view, a page): Enter and Space press it.
   */
  foreign?: "all" | "press";
  /** FACTS: the whole id of the control a handle names (the one an action on it goes to), or of the focused one. */
  id?: string;
  /** SEVERAL: the controls the handle answers to, as the compact view writes them (type, #handle, text). */
  several?: string[];
  /** SEVERAL, each of an app the launchpad keeps in the background: the app this tab shows, and those apps. */
  kept?: { showing: string; apps: string[] };
  /** "columns" on a table: its own column settings. Absent with FACTS: the control is no table. */
  columns?: ColumnSettings;
}
