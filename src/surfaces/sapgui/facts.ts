/**
 * What the PowerShell host (ps/host.ps1) reports: raw facts read through
 * SAP GUI scripting, before any formatting. Texts are as SAP GUI gives them.
 */

/** One control. Which optional facts are present depends on its type. */
export interface Control {
  /** Scripting id inside the session, e.g. "wnd[0]/usr/ctxtVBAK-AUART". */
  id: string;
  /** Scripting type, e.g. "GuiCTextField", "GuiShell". */
  type: string;
  /** SAP field name, e.g. "VBAK-AUART". */
  name: string;
  /** A menu entry as the driver described it (menu entries are not in the screen read): the texts of the menus above it, nearest first. */
  above?: string[];
  text?: string;
  tip?: string;
  /** A field with no text that shows an icon: the icon's name (IconName), e.g. "S_TL_Y". */
  icon?: string;
  changeable?: boolean;
  /** The classic ABAP Debugger's value fields (ABDBG-V1VALUE): typed into since the last roundtrip (GuiVComponent.Modified). */
  modified?: boolean;
  selected?: boolean;
  /** A field or dropdown the user must fill (not read for a table control's cells). */
  required?: boolean;
  /** Text of the label to the left of a field or dropdown. */
  label?: string;
  /** Dropdown: selected key, and every entry as [key, text]. */
  key?: string;
  entries?: [string, string][];
  /** Status bar: S, W, E, A, I or empty. */
  messageType?: string;
  /** Table control. */
  rowCount?: number | null;
  visibleRowCount?: number | null;
  /**
   * Table control, and the cells of its first row: the place on the screen (ScreenLeft, Width, in pixels),
   * which tells the columns scrolled out of view.
   */
  left?: number;
  width?: number;
  /** Table control: the row its first line shows (its scrollbar's position). */
  firstRow?: number;
  columns?: string[];
  /** Table control: its row selector (RowSelectMode: 1 one row, 2 several; absent or 0 none), and the rows selected among those on screen. */
  rowSelect?: number;
  selectedRows?: number[];
  /** User area that scrolls (a classic list): its vertical scrollbar. */
  scroll?: { position: number; maximum: number; pageSize: number };
  /**
   * A classic list scrolled down: its title rows, set by the driver (not read from SAP GUI, which does not say
   * them): measured, or `titlesGuessed` from the screen (surfaces/sapgui/list.ts). The view numbers its rows with them.
   */
  titleRows?: number;
  titlesGuessed?: boolean;
  /** Tab strip: the id of its open tab (GuiTabStrip.SelectedTab), when SAP GUI gives it. */
  selectedTab?: string;
  /** A button of a toolbar that SAP GUI put behind its "More (Alt+F12)": not drawn, still pressed by its id. */
  more?: boolean;
  /** Menu bar: the menus' names. */
  menus?: string[];
  /** GuiShell: GridView, Tree, TextEdit, Toolbar, AbapEditor, HTMLViewer, ... */
  sub?: string;
  /** `rows` are the rows from `first` on (the first row the grid shows; 0 when absent). */
  grid?: {
    cols: string[];
    titles: string[];
    rowCount: number;
    rows: string[][];
    first?: number;
    /** The columns selected (SelectedColumns), by the agent or by a person. */
    selCols?: string[];
    /** The rows selected, as SAP GUI writes them (SelectedRows: "0,2-4"). */
    selRows?: string;
    /** What SAP GUI says of a column, as it says it (GetColumnSortType, GetColumnTotalType, IsColumnFiltered); format.ts words what it knows. */
    marks?: Record<string, { sort?: string; total?: string; filtered?: boolean }>;
    /** Each row read's total level (GetRowTotalLevel, `levels[i]` of `rows[i]`), where a column is totalled. */
    levels?: number[];
  };
  /** `nodes` are the nodes on show from the `first` one on (0 when absent), up to the host's limit. */
  /**
   * `first`: the node the host read from (a long tree is read in parts). `top` and `visible`: where SAP GUI has
   * the tree scrolled to (its top node, as an index among the nodes shown) and about how many nodes it shows;
   * absent when SAP GUI does not say.
   */
  tree?: { shown: number; headers: string[]; nodes: TreeNode[]; first?: number; top?: number; visible?: number };
  /** A toolbar's buttons, or an ALV grid's own toolbar; `type` as SAP GUI names it: Button, Menu, ButtonAndMenu, ... */
  buttons?: { id: string; text: string; tip: string; type?: string; disabled?: boolean }[];
  /**
   * An ABAP editor's source, the visible window only. Lines are numbered from
   * 1 (the editor's gutter): `lines[0]` is the text of line `first`.
   */
  editor?: { lineCount: number; first: number; last: number; cursorLine: number; cursorCol: number; lines: string[] };
  /** A shell that could not be read. */
  error?: string;
}

export interface TreeNode {
  /** As SAP GUI holds it, often padded with spaces. */
  key: string;
  depth: number;
  text: string;
  /** Texts of the item columns of a column tree; null for a simple tree. */
  items: string[] | null;
  /** Tooltips of items that have no text (icons: SPRO's documentation and activity), by column name. */
  tips?: Record<string, string>;
  folder?: boolean;
  expanded?: boolean;
}

export interface WindowFacts {
  id: string;
  title: string;
  /** Every control of the window, the window first, in screen order. */
  controls: Control[];
}

export interface Screen {
  transaction: string;
  program: string;
  screen: string;
  system?: string;
  client?: string;
  /** The logon user (Info.User), for the compact view's header. */
  user?: string;
  /** The window that has the focus: the topmost popup, or "wnd[0]". */
  activeWindow?: string;
  /** Id of the control that has the keyboard focus (the active window's GuiFocus), when SAP GUI gives one. */
  focus?: string;
  /** Logon language of the session (Info.Language), e.g. "EN". */
  language?: string;
  windows: WindowFacts[];
  /** Windows dialog boxes open in SAP GUI's process (a dropped connection is said only there), when there are any. */
  boxes?: BoxFacts[];
  /** The connection's string (/H/host/S/port...), sent with boxes: a box names the partner it lost. */
  connectionString?: string;
  /** The active popup was opened by a value help (F4): not read from SAP GUI, set by the driver from its trail (guard/value-help.ts). */
  valueHelpPopup?: boolean;
}

/** A Windows dialog box (class #32770) of SAP GUI's process, as ps/host-lib.ps1 Box-Facts reads it. */
export interface BoxFacts {
  title: string;
  /** Its static and edit texts, one per line. */
  text: string;
  /** "session": a window of this session owns it; "other": another window does; "": none. */
  owner: "session" | "other" | "";
}

export interface SessionFacts {
  /** "/app/con[0]/ses[1]" */
  id: string;
  busy: boolean;
  system?: string;
  client?: string;
  user?: string;
  transaction?: string;
  program?: string;
  screen?: string;
  sessionNumber?: number;
  language?: string;
  activeWindow?: string;
  windows?: { id: string; title: string }[];
  /** This session is the ABAP Debugger: the session it debugs and where that one stopped. */
  debugger?: DebuggerFacts;
  /** As Screen's: the dialog boxes of SAP GUI's process, and the connection's string with them. */
  boxes?: BoxFacts[];
  connectionString?: string;
}

export interface DebuggerFacts {
  /** The number of the session it debugs (its title, "ABAP Debugger(1)"). */
  session?: number;
  program?: string;
  /** The include of the line, when the program stopped in ABAP code (not a screen's flow logic). */
  include?: string;
  screen?: string;
  line?: string;
  /** "PAI", "PBO" for a screen's flow logic; "MODULE (PAI) BELEG_LESEN" for ABAP code. */
  event?: string;
  /** The classic debugger (SAPMSSY3): in the debugged session's own window, which answers while the program is stopped. */
  classic?: boolean;
  /** The new debugger runs exclusive ("(Exclusive)" in its title): its steps do not commit the program's database work. */
  exclusive?: boolean;
}

export interface SessionsFacts {
  /** Id of the session the user is in, or "". */
  active: string;
  connections: {
    id: string;
    description: string;
    disabledByServer: boolean;
    sessions: SessionFacts[];
    /** Sessions that answer no scripting call (stopped in the ABAP Debugger): the id when the host read it before. */
    stopped?: { id?: string }[];
  }[];
}

export interface DoctorLocal {
  /** PowerShell's language mode in the host: "FullLanguage" when nothing restricts it. */
  languageMode?: string;
  processes: string[];
  settings: Record<string, { value: number; where: string } | null>;
  /** Why SAP GUI's dialog boxes cannot be read (Box-Api did not compile), when they cannot. */
  boxReader?: string;
}

export interface DoctorEngine {
  engine: boolean;
  error?: string;
  connections: { description: string; disabledByServer: boolean; sessions: number }[];
  /**
   * How the host's reads on threads reach SAP GUI's engine (ps/host-lib.ps1 Share-Engine): "git", from COM's Global
   * Interface Table; "bind", each asks SAP GUI again (`why`); "none", no threads (the test fake). `asks`: the
   * GetScriptingEngine calls this host made.
   */
  share?: { via: "git" | "bind" | "none"; asks: number; why?: string };
}

/** record-start: SAP GUI's recorder is on; the name of the script it writes in %APPDATA%\\SAP\\SAP GUI\\Scripts. */
export interface RecordStart {
  file: string;
}

/** record-stop: the recorder is off and the script deleted. */
export interface RecordStop {
  /** This host did not start that recording: the one that did is gone, and SAP GUI ended the recording with it. */
  lost: boolean;
  /** The script, base64: it may hold a typed password. Absent when SAP GUI wrote none that could be read. */
  vbs?: string;
  /** The recorder was off already, or the session closed. */
  early?: boolean;
  /** The script could not be deleted. */
  left?: boolean;
}

/** The channel to the host: one request, one answer. */
/** One request a host answered (or failed): from when it was sent to its end. For the timing line (SAP_TIMINGS=on). */
export interface HostOp {
  op: string;
  session?: string;
  start: number;
  ms: number;
}

export interface Transport {
  request<T>(op: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  /** The requests sent at `since` or later, oldest first (PsHost counts them; a fake may not). */
  ops?(since?: number): HostOp[];
  /** Stops the host. A promise, when it waits for the process to end. */
  close(): void | Promise<void>;
  /** Gives up the request in flight with this error and stops the host (it is stuck in a call that does not return). */
  abort?(e: Error): void;
}
