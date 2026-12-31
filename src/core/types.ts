/**
 * The contract every SAP surface implements. A surface (SAP GUI for Windows,
 * Web GUI, Web Dynpro, Fiori) discovers the sessions the user already has open, and a
 * driver reads and acts on one of them. The MCP server only talks to these
 * types, so a new surface (or a second method for one, e.g. SAP GUI without
 * scripting) plugs in without touching the server.
 */

export type SurfaceName = "sapgui" | "webgui" | "webdynpro" | "fiori";

/**
 * An app in a launchpad tab (SessionInfo.inner), or where an action goes (Assessment.writesTo).
 * @experimental
 */
export interface InnerApp {
  system?: string;
  client?: string;
  origin?: string;
  /** A system alias of the launchpad (sap-system=PRD): no system id, so no list names it. */
  alias?: string;
  /** For SAP_WRITE_SYSTEMS only: a frame the server does not read, or an alias; SAP_ALLOW_SYSTEMS leaves it out. */
  unread?: true;
}

/**
 * One SAP session the user has open, as discovery found it.
 * @experimental
 */
export interface SessionInfo {
  /** Stable for the life of the session, e.g. "sapgui:ses[0]" or "chrome:<targetId>". */
  id: string;
  /** Browser session that opened this tab, when Chrome supplies one. */
  openerSession?: string;
  surface: SurfaceName;
  /** SAP system id, e.g. "ABA". */
  system?: string;
  client?: string;
  user?: string;
  /** Transaction code shown on screen, e.g. "VA03"; Web Dynpro: the application ("/SCMTMS/FRE_ORDER"). */
  transaction?: string;
  /** Fiori: the transaction a Web GUI app inside the launchpad runs ("SE38" under #Shell-startGUI); the lists check it too. */
  gui?: string;
  /** Fiori: the application a Web Dynpro app inside the launchpad runs ("/SCMTMS/FRE_ORDER" under #Shell-startWDA); the lists check it too. */
  wda?: string;
  /** Window or tab title; Web Dynpro: the page header's title. */
  title?: string;
  /** Browser tabs: it shows SAP's logon page (it belongs to no logon yet, so it names no system). */
  logon?: boolean;
  /** SAP GUI: how the server reads it, when not by SAP GUI scripting ("diag": the DIAG method). */
  method?: string;
  /** Where it lives: "SAP GUI connection 0", "browser tab 'Display Sales Order'", ... */
  where: string;
  /** For browser tabs: the URL without query string or fragment. */
  url?: string;
  /**
   * Fiori: the apps in frames of a launchpad that names no system (a cloud launchpad allowed by its origin), each by
   * the system it names, else by its frame's origin; neither: it could not be read. SAP_ALLOW_SYSTEMS checks each.
   * With SAP_WRITE_SYSTEMS set, also those of a launchpad that names its system, and for the write list only (marked
   * `unread`, which SAP_ALLOW_SYSTEMS leaves out): each shown frame the server does not read, by its origin, and the
   * system alias the app runs on (`alias`: sap-system in the address, or in the address the launchpad starts it with).
   */
  inner?: InnerApp[];
}

/**
 * One action. The vocabulary follows SAP GUI scripting, so an agent learns one
 * set for every surface (each surface documents the subset it supports):
 *
 *   {"do": "set", "id": "ctxtVBAK-AUART", "value": "OR"}   type into a field
 *   {"do": "press", "id": "btn[8]"}                         push a button
 *   {"do": "key", "key": 0}                                 virtual key: 0 Enter, 3 Back, 4 F4, 8 F8, 11 Save, 12 Cancel
 *   {"do": "select", "id": "tabpT\\08"}                     tab, radio button, menu entry
 *   {"do": "check", "id": "...", "value": true}             checkbox
 *   {"do": "combo", "id": "...", "key": "PROG"}             dropdown entry (key or shown text); without a key: lists the entries
 *   {"do": "okcode", "value": "/nVA03"}                     command field
 *   {"do": "f4", "id": "..."}                               value help on a field
 *   {"do": "dblclick", "id": "..."}                         list entry or label
 *   {"do": "tree", "id": "...", "node": "<key>", "how": "double|select|expand|collapse"}
 *   {"do": "grid", "id": "...", "row": 0, "col": "VBELN", "how": "double|select|cell|context"}
 *   {"do": "select", "id": "<table or grid>", "row": 2}          select a row by its row selector
 *   {"do": "toolbar", "id": "...", "button": "<button id>"}
 *   {"do": "scroll", "id": "...", "to": 120}                grid, table control, tree or list: to a row (from 0), "next", "prev", "first" or "last"
 *   {"do": "click", "id": "..."}                            Fiori: any control by UI5 id tail
 */
export interface Action {
  do: string;
  id?: string;
  value?: unknown;
  key?: unknown;
  node?: string;
  how?: string;
  row?: number;
  col?: string;
  button?: string;
  /** scroll: a row counted from 0, or "next", "prev", "first", "last"; sideways "right", "left", "rightmost", "leftmost". */
  to?: number | string;
  [k: string]: unknown;
}

/**
 * What an action may do to the system, from least to most:
 * - read: changes nothing (focus, value help, expand a tree node);
 * - navigate: moves between screens or changes unsaved input (set, Enter, tabs, Back);
 * - commit: saves, posts, deletes, releases or otherwise writes to the database.
 * A surface returns "commit" whenever it cannot rule it out.
 * @experimental
 */
export type Risk = "read" | "navigate" | "commit";

/** @experimental */
export interface Assessment {
  risk: Risk;
  /** Why, in a few words a user can check: 'button "Save (Ctrl+S)"', "okcode /11". */
  reason: string;
  /**
   * The action ends SAP sessions or the whole logon (/nex, /nend, /i, Log Off
   * and Yes on its popup). Such an action is also rated "commit" (unsaved data
   * is lost), but the guard refuses it on its own rule, SAP_ALLOW_LOGOFF,
   * whatever SAP_WRITE allows (guard/guard.ts `decide`).
   */
  closes?: boolean;
  /**
   * The id of the control judged, when the action's id named it only nearly
   * (core/ids.ts `nearMiss`: "txtRF05L-BELNR" for "ctxtRF05L-BELNR"). The
   * server then acts with this id, so the control acted on is the one the
   * guard judged, and the answer says what was read.
   */
  resolved?: string;
  /**
   * A toolbar action's button as the guard judged it, when the action named it by its text (SAP GUI's "Open" for
   * OPEN in CJ20N): the act, the ledger and the recording carry this function code (guard/guard.ts `asJudged`).
   */
  button?: string;
  /**
   * `resolved` is the whole id of the handle the agent wrote (a Fiori id's tail), not an id written nearly right:
   * the answer and the code line keep what the agent wrote.
   */
  named?: boolean;
  /**
   * The id of the control the user presses for this action, when it has one of its own that is not the action's id:
   * a Web GUI toolbar's button (SM59's `.../btnDELETE` for a "toolbar" call on the tree's toolbar). Text only: the
   * hand-over of a refused write names it (guard/guard.ts stepOf); the act keeps the action's id.
   */
  userPresses?: string;
  /**
   * The intent an open action named by an app's title or business object stands for, read from the user's
   * launchpad ("Manage Customer Master" -> "#Customer-manage"). The server opens it, and the transaction lists
   * judge it, as if the agent had written it (guard/guard.ts `asJudged`, `decide`).
   */
  app?: string;
  /**
   * An open of a name that may be a transaction or a Web Dynpro application ("/SCMTMS/FRE_ORDER", no tile starts it):
   * `app` starts the transaction, and this intent (Shell-startWDA) the application, opened only when SAP answers that
   * the name is no transaction. Judged with the open: the lists check both, and the risk is that of both.
   * The act takes it from `asJudged` only (`orAppOf`), never from the action the agent sent.
   */
  orApp?: string;
  /**
   * Where the action goes when that is not the session's own system, as far as the surface can tell (with
   * SAP_WRITE_SYSTEMS set only): a Fiori open or link whose target the launchpad resolves to another origin or a
   * system alias, or does not resolve ({}). SAP_WRITE_SYSTEMS judges a write there by it (guard/guard.ts `decide`).
   */
  writesTo?: InnerApp;
  /**
   * The title of the popup (modal window) the action is judged on, when one is open. SAP takes no command
   * (not /n either) and no Back while it is, so a refusal there says to close it first (guard/guard.ts `decide`).
   */
  popup?: string;
  /**
   * For a function refused only because it is not known to be safe: the way the same function reads, when the
   * surface knows one ("switch to display mode first": a view button of BP's change screen). The refusal says it
   * in place of the general way round it (guard/guard.ts `UNSURE`, `decide`).
   */
  instead?: string;
  /**
   * Whether the screen holds a document or input open for change, when the surface read it: false where the main
   * window's Save is greyed out or missing (a display screen, a list), on a selection screen (its Save keeps a variant)
   * and on a Fiori page with no draft. Text only: a refusal speaks of saving and of a lock only when it is not false
   * (guard/guard.ts decide); no verdict depends on it.
   */
  editing?: boolean;
  /**
   * The action changes or deletes a draft on the server (a Fiori draft keeps each change at once), and the guard runs
   * it as no write: the session's own draft with writes off, any draft with writes on (surfaces/fiori/driver.ts foreignDraft).
   * Ledger only: the ledger marks it "may write" (SAP-199); no verdict depends on it.
   */
  changesDraft?: boolean;
  /**
   * With writes off, the whole refusal in place of the hand-off of a write to the user (guard/guard.ts `decide`):
   * for an action that is no write the user could save, such as /h, which starts the ABAP Debugger.
   */
  refusal?: string;
  /**
   * An okcode of a code alone ("UER1") sent inside a transaction: SAP runs it as a function code of the screen,
   * not as a transaction (that is only on SAP Easy Access and the older start menus, MENU_PROGRAMS). Set by the
   * surface that read the screen's program; SAP_ALLOW_TCODES then does not judge it, SAP_BLOCK_TCODES still does
   * (guard/guard.ts `decide`, SAP-211).
   */
  functionCode?: boolean;
  /**
   * The screen runs as on macOS (Web GUI, surfaces/webgui/keys.ts macPage): SAP's Ctrl is the Cmd key there. Text only: a
   * refusal names a key with Cmd ("Cmd+S"), as the user presses it (guard/guard.ts stepOf); no verdict depends on it.
   */
  mac?: boolean;
}

/** @experimental */
export interface LookOptions {
  /** Compact view (default) or the full view with every id and column. */
  compact: boolean;
  /**
   * Only this control, whole: every row the reader holds and every entry of
   * a dropdown, whatever the compact view leaves out. `id` is an id or a
   * handle from the view.
   */
  id?: string;
  /**
   * With `id`, for a grid, a table control, a tree or a list: these rows
   * (first and last, counted from 0), read by scrolling the control. The
   * control stays scrolled to the last rows read.
   */
  rows?: { from: number; to: number };
  /** With `rows`, for a grid or a table control: only these columns (column ids or titles). */
  cols?: string[];
  /**
   * With `rows`: scroll no further once this is true of the rows read so far (their lines, every column as read). For
   * the server's own reads that look for rows (readTable's field list, SAP-243), not for an agent's.
   */
  until?: (rows: string[]) => boolean;
  /**
   * Without `id`: the whole page, also what is scrolled out of view, for a search (sap_look "query"). A surface
   * whose view already holds the whole screen ignores it; Fiori marks each line drawn outside the viewport
   * (view/query.ts OFF_SCREEN).
   */
  page?: boolean;
  /**
   * A look for the server's own bookkeeping (the recorder), not one the agent reads: it takes nothing as the state.
   * On the DIAG method, a lost answer stays for the agent's next look or action to see (the guard stops on it).
   */
  keep?: boolean;
  /**
   * With `rows`: only the rows the page holds now. A Fiori growing list is not asked for more, so the page does not
   * change. For a read between the guard's judgement and the act (the recorder's): a page changed there refuses the
   * act (batch.ts sinceJudged; SAP-47, defect K).
   */
  asIs?: boolean;
  /**
   * The check right before an action (act-engine.ts actAsJudged, the SDK's): the screen read now, never a read taken
   * before it, so a tick, a button or a field changed since the judge's read refuses the act (batch.ts sinceJudged).
   * A surface that reads anew on every look ignores it.
   */
  fresh?: boolean;
  /**
   * With `fresh`: the read the action was judged on, when the judge took it from before (Driver.recall). The screen
   * read now must be that read, control for control, also in what the view does not say (the control that has the
   * focus): else NotAsRecalled, and the action is judged again.
   */
  recalled?: Recalled;
}

/**
 * A whole read of the screen a driver took before, given to the judge of an action with no new read (Driver.recall).
 * `view`: its compact view. Whose read it is, and the read itself, are the driver's.
 * @experimental
 */
export interface Recalled {
  readonly view: string;
}

/** A live connection to one session. */
/**
 * How an assessment is used. `writes: "on"`: no write is refused, so a surface may skip what only words a refusal
 * (Assessment.editing): Fiori reads every UI5 frame again for it. The verdict depends on it only where nothing is
 * refused anyway: Fiori judges whose draft is typed into (SAP-164) with writes off alone.
 * @experimental
 */
export interface AssessOptions {
  writes?: "on" | "off";
  /** Judge on this read from before (Driver.recall), not on a new one. NotAsRecalled when it is not the driver's last read any more. */
  recalled?: Recalled;
}

/** @experimental */
export interface Driver {
  readonly info: SessionInfo;
  /** Open a fresh Web GUI entry tab and report whether its SAP identity matches the source. */
  openWebGuiTab?(): Promise<{ id: string; verified: boolean }>;
  /** Fresh header facts (system, transaction, title) for guardrails and session lists. */
  refresh(): Promise<SessionInfo>;
  /**
   * Is this driver still on the session it was opened for? False when the tab
   * was closed, the browser connection dropped, or the tab now shows something
   * another surface owns: the registry then drops the driver and opens a new
   * one. A driver without it is checked by `refresh` alone.
   */
  valid?(): Promise<boolean>;
  /** The screen as text: a header line, then one line per control. */
  look(options: LookOptions): Promise<string>;
  /** Once an action closed this driver's own window (the ABAP Debugger's Exit): why, said instead of a screen; it is not read again. */
  closed?(): string | undefined;
  /**
   * SAP GUI scripting, where a read walks every control over COM: the last whole read, for the judge of a call's first
   * action (act-engine.ts judge), when no step was sent since and the session's facts, taken just now (`refresh`), say the
   * same screen; undefined otherwise. It asks SAP GUI nothing. An action judged on it runs only once the check right
   * before the act (`look` with `fresh` and `recalled`) has read the screen whole and found it that very read.
   */
  recall?(): Recalled | undefined;
  /** Classify an action before it runs, from the current screen. The action is normalised (guard/action.ts). */
  assess(action: Action, options?: AssessOptions): Promise<Assessment>;
  /** Run one action, the same normalised object `assess` saw; returns a one-line note of what was done. Throws ActionError when it cannot. */
  act(action: Action): Promise<string>;
  /**
   * Where the time of the last `act` went, as one line ("1306 ms: sap 812, start 40, ..."); surfaces that do not
   * measure have none. `since`: the start of the server's call, for a surface that times each phase of it (Fiori).
   */
  timing?(since?: number): string | undefined;
  /**
   * The last `act` sent SAP nothing: what it did stayed in the page (Web GUI: no request left, its answer says so).
   * The status bar after it is the one from before. False or absent when that is not known.
   */
  stayedInPage?(): boolean;
  /** SAP GUI: the window a key goes to now (the session's active window, which an amodal window may leave behind another). */
  activeWindow?(): Promise<string>;
  /**
   * SAP GUI: its windows outside the session, which scripting does not reach (the Performance Assistant, where F1 help
   * goes with SAP's default setting): an id for each, and its title. A read of Windows' own, nothing sent to SAP.
   */
  outsideWindows?(): Promise<{ id: string; title: string }[]>;
  /**
   * SAP GUI: closes the Performance Assistant by its id, as a person's click on its x; true when it is gone. Any other
   * window is refused. Help only (session/help.ts).
   */
  closeOutside?(id: string): Promise<boolean>;
  /**
   * The user's number and date notation from the user's settings, where the
   * surface can read them (Fiori: the launchpad passes them to UI5); undefined
   * when it cannot. The server asks once per session (core/notation.ts).
   */
  notation?(): Promise<{ sign?: "," | "."; spaced?: boolean; date?: string } | undefined>;
  /** PNG of the session's window or tab. */
  screenshot(): Promise<Buffer>;
  /** The id of the control with the keyboard focus, as the full view writes it; undefined when none (`pick`). A read. */
  focused?(): Promise<string | undefined>;
  /**
   * Web GUI and Fiori: one OData read from inside the tab (surfaces/browser/odata.ts), with its logon; its method is fixed, the
   * only header is the Accept of `as`. Only the SDK's `sap.odata` calls it, after the guard (guard/guard.ts decideOData).
   */
  odataGet?(url: string, as: "json" | "text" | "xml", ms: number): Promise<ODataAnswer>;
  /**
   * Fiori: the OData data the control `id` shows (SAP-245), as the page binds it: a read, nothing is sent to SAP. Only
   * replay --verify asks (record/odata-proof.ts), then reads that object by `odataGet`, after the guard.
   */
  odataBinding?(id: string): Promise<ODataBinding | { why: string }>;
  close(): Promise<void>;
  /**
   * Web GUI, and SAP GUI through scripting: watch what a person does in this
   * session, one observed step at a time (record/recorder.ts `watch`). `busy` says when this
   * server acts on the session itself: what is sent then is not the
   * person's. Resolves once the watch runs; `stop` flushes and ends it.
   * `typed` tells it a value this server typed, which Web GUI may send later.
   */
  watchPerson?(busy: () => boolean, on: (step: ObservedStep) => void | Promise<void>): Promise<PersonWatcher>;
}

/**
 * What the tab's OData read gave (Driver `odataGet`): SAP's answer (`status`, `type`, `body`, `cut` when the body was
 * longer than the most taken), or `redirect` (not followed: often SAP's logon page), or `moved` (the tab is at another
 * origin now: nothing was sent), or `error` (no answer: the network, a timeout).
 * @experimental
 */
export interface ODataAnswer {
  status?: number;
  statusText?: string;
  type?: string;
  body?: string;
  cut?: boolean;
  redirect?: boolean;
  moved?: string;
  error?: string;
}

/**
 * Where a Fiori control's value comes from (Driver `odataBinding`): its OData model's service root as a path
 * ("/sap/opu/odata/sap/ZORDERS_SRV/"), the object's path in it ("/Orders('4711')"), and the property ("Note").
 * @experimental
 */
export interface ODataBinding {
  service: string;
  path: string;
  property: string;
}

/**
 * A watch of what a person does (Driver `watchPerson`).
 * @experimental
 */
export interface PersonWatcher {
  /**
   * Ends the watch, once every step is handed on. Answers what the person should know about it, if anything. Throws
   * RecordingLost when nothing can be read any more; another error of an `atStop` watch: it still runs.
   */
  stop(): Promise<string | void>;
  /** SAP GUI records by itself, and its script is read at `stop`: no step is known before. */
  atStop?: true;
  /** This server typed a value (set, combo): when Web GUI sends it, it is not the person's. */
  typed?(action: Action): void;
}

/**
 * A person recording that ended with nothing to read (surfaces/sapgui/person.ts): the message says why, never what was recorded.
 * @experimental
 */
export class RecordingLost extends Error {
  override name = "RecordingLost";
}

/**
 * One step a person did, as a surface saw it: it had already happened when it was seen.
 * @experimental
 */
export interface ObservedStep {
  /** The action, as `sap_act` takes it; absent when what was sent maps to none (`unmapped`). */
  action?: Action;
  /** What was sent, when it maps to no action: its code and control, never its content. */
  unmapped?: string;
  /** The full view before the step, and after it. */
  before?: string;
  after?: string;
  /** The surface's rating of the action on the screen before it: advice only, the guard did not decide it. */
  risk?: Risk;
  /** When it was done; absent when that is not known (read at stop). */
  at?: Date;
  /** What the person should know about the step. */
  note?: string;
  /** How long SAP took to answer the step; absent for a step that sent nothing of its own (a value typed before the key). */
  ms?: number;
  /** A value SAP had filled in that the person left as it was (`set` on a transaction's first screen). */
  prefilled?: boolean;
  /** The control is a password field: its value is never kept. */
  password?: boolean;
  /** The surface cannot say the field's label (SAP GUI's script has none): with SAP_MASK_FIELDS set, which can list a label, a typed value is not kept. */
  unlabelled?: boolean;
  /** Fiori: what the page said of the control as it was acted on, for a step whose screens do not show it (a fast click). */
  control?: { ui5: string; label?: string; popup?: string };
}

/**
 * One setup check: a short name, what was found, and (when not ok) the one thing to do.
 * @experimental
 */
export interface DoctorCheck {
  ok: boolean;
  check: string;
  detail: string;
  fix?: string;
}

/**
 * Thrown by `discover({ quiet: true })` when the surface would have to open something to find sessions
 * (the SAP window, a Chrome the server starts). The registry asks again, without `quiet`, only when no
 * surface found a session: a user who works in SAP GUI for Windows gets no Chrome window they did not ask for.
 * @experimental
 */
export class NotOpenYet extends Error {
  override name = "NotOpenYet";
}

/** @experimental */
export interface DiscoverOptions {
  /** Open nothing: when the surface's browser window does not run, throw NotOpenYet. */
  quiet?: boolean;
}

/**
 * A surface finds sessions and opens drivers on them.
 * @experimental
 */
export interface Surface {
  readonly name: SurfaceName;
  /** A second way to read the same surface (SAP GUI: "diag"); its sessions carry the same `method`. */
  readonly method?: string | undefined;
  /** Sessions open right now. Never logs on. Opens nothing but, without `quiet`, the SAP window in Chrome. */
  discover(options?: DiscoverOptions): Promise<SessionInfo[]>;
  open(session: SessionInfo): Promise<Driver>;
  /** Setup checks for `doctor`: one each, ok or not, what was found, and what to change when not ok. */
  doctor(): Promise<DoctorCheck[]>;
  /** What the agent should tell the user when no session is found at all, where the surface knows better than the general answer. */
  whenEmpty?(): string | undefined;
  /** Stops what the surface started (host processes, listeners) when the server shuts down. */
  close?(): Promise<void>;
}

/**
 * What a thrown value says: an Error's message, a string as it is, anything else as JSON. Never "undefined".
 * @experimental
 */
export function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e) ?? String(e);
  } catch {
    return String(e);
  }
}

/** An action that could not run: the message is meant for the model. */
export class ActionError extends Error {
  override name = "ActionError";
}

/**
 * An action not sent: SAP moved after the guard judged it (batch.ts `sinceJudged`), or a person recorded in the tab
 * acted there meanwhile (surfaces/fiori/driver.ts). `view`: the screen read then.
 * @experimental
 */
export class NotRun extends ActionError {
  constructor(
    readonly why: string,
    message: string,
    readonly view: string,
  ) {
    super(message);
  }
}

/**
 * The screen is not the read an action was judged on (Driver.recall), or that read is not the last one any more.
 * Nothing was sent. The server judges the action again on a new read; the message is for a caller that does not.
 * @experimental
 */
export class NotAsRecalled extends ActionError {
  override name = "NotAsRecalled";
  constructor() {
    super("The screen is not the one this action was judged on, so nothing was sent. Look at the screen (sap_look), then send the action again.");
  }
}

/**
 * An action that ran nothing because what it asked for is a list, and the answer is that list: an open by words of an
 * app's title that several apps have (surfaces/fiori/driver.ts). Not a failure: the answer is no error (act-engine.ts failedOn,
 * batch-runner.ts). M5 field test: 3 deliberate word searches listed the right apps, each answered as an error.
 * @experimental
 */
export class AppsListed extends ActionError {
  override name = "AppsListed";
}

/**
 * An open of an object's address that shows SAP's message page in place of the object (surfaces/fiori/driver.ts, SAP-256); the
 * message says what the page shows. Nothing follows it in the call: the answer is no error (act-engine.ts failedOn,
 * batch-runner.ts), as the open's answer was before. A step after it does not run, as after any failure.
 * @experimental
 */
export class ObjectNotShown extends ActionError {
  override name = "ObjectNotShown";
}
