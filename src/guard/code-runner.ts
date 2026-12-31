/**
 * Code runners (SAP-163): screens whose Execute runs an ABAP program, function module or method the user names
 * there. What that code does is not on the screen, and it may write, so with writes off it is the user's step: the
 * guard hands it over (guard/guard.ts decide) and names the control. Reading the screen, filling in its fields (a
 * program's name, a function module's parameters), value help and leaving still run.
 *
 * Live check 2026-12-16 (Web GUI, ECC 800 and S/4 300, judged only): with writes off the guard ran Execute on SE37's
 * test screen and on SE38's and SA38's start screens.
 *
 * The screens, by program, and by transaction where the program is SAP's generic one (SAPMSSY0) or not known:
 * - SAPLWBABAP: SE38's start screen (Execute F8, Debugging, With Variant, Background).
 * - SAPLS38E: the ABAP Editor (Direct Processing F8).
 * - SAPMS38M: SA38 (Execute F8, Background); Enter too (its key, /0, ENTR and the other Enter codes, PICK), which
 *   may start the program named there.
 * - SAPLSEOD: SE24's Class Builder (Unit Tests). Its "In Test Environment" (F8) only opens the test environment.
 * - SAPLWB_INITIAL_TOOL: SE80's Object Navigator: its F8 is the open object's (Direct Processing runs, Test/Execute
 *   only opens the test screen), so the words decide there.
 * - SAPMSSY0 under SE37, SE24, SE80 and the other workbench transactions (TEST_FRAMES): the test screens, reached
 *   directly or by forward navigation (a double-click on a CALL FUNCTION in SE38).
 * - Transactions SAT and SE30 (the runtime analysis runs what it measures) and START_REPORT (a program by its name);
 *   "/*" before SA38, START_REPORT, SAT or SE30 skips their first screen with Enter, which runs the program.
 * Not SE37's Function Builder (SAPLSFUNCTION_BUILDER): its F8 "Test/Execute" only opens the test screen. Not SE93's
 * "Test": it starts a transaction, as /n does, and that transaction's screens are judged on their own.
 * Only the main window: a popup over these screens (Program Attributes, Register Developer) is judged as any popup.
 */
import type { Action, Assessment } from "../core/types.js";
import { okcodeStart, visible } from "./words.js";

/** Programs that run code, and whether their F8 with no words is Execute (not on SE24's and SE80's, where it may only open a test screen). */
const PROGRAMS: Readonly<Record<string, { where: string; f8: boolean }>> = {
  SAPLWBABAP: { where: "the ABAP Editor's start screen (SE38)", f8: true },
  SAPLS38E: { where: "the ABAP Editor (SE38)", f8: true },
  SAPMS38M: { where: "SA38's start screen", f8: true },
  SAPLSEOD: { where: "the Class Builder (SE24)", f8: false },
  SAPLWB_INITIAL_TOOL: { where: "the Object Navigator (SE80)", f8: false },
};
/**
 * SAPMSSY0 is SAP's generic program (lists, generated screens): a code runner only under these transactions, where it
 * is a test screen (SE37's "Test Function Module", SE24's test environment), reached directly or by forward navigation
 * from another workbench transaction, which stays sy-tcode. A report's list under SE38 is taken for one too: only its
 * Execute words and F8 are refused there.
 */
const WORKBENCH = "SE37 SE24 SE80 SE38 SE84 SE11 SE15 SE18 SE19 SE39 SE41 SE51 SE09 SE10 SE03 SE90".split(" ");
const TEST_FRAMES: Readonly<Record<string, string>> = Object.fromEntries(
  WORKBENCH.map((t) => [t, t === "SE37" ? "SE37's test screen" : t === "SE24" ? "SE24's test environment" : `a test screen of ${t}`]),
);
const TRANSACTIONS: Readonly<Record<string, string>> = { SAT: "the runtime analysis (SAT)", SE30: "the runtime analysis (SE30)", START_REPORT: "START_REPORT" };
/** Transactions whose first screen, skipped with "/*" (SAP processes it as Enter), runs the program the user's last entry named. */
const SKIP_RUNS: Readonly<Record<string, string>> = { SA38: "SA38's start screen", START_REPORT: "START_REPORT", SAT: "the runtime analysis (SAT)", SE30: "the runtime analysis (SE30)" };

/**
 * Where a popup is open, SAP GUI and Web GUI name the popup's program, not the main window's: SE38's start screen with
 * its "Program Attributes" popup open reads as SAPLSKEY. A function of the main window acted on there is judged by the
 * transaction (UNDER_POPUP): SA38 and the workbench transactions stay sy-tcode on all their screens (SAP-9 inventory
 * 2026-12-16, SE38's Program > Execute > With Variant on SAP GUI; SE80's editor has the same menu).
 */
const UNDER_POPUP: Readonly<Record<string, string>> = {
  SA38: "a screen of SA38 (a popup is open over it)",
  ...Object.fromEntries(WORKBENCH.map((t) => [t, `a screen of ${t} (a popup is open over it)`])),
};

/** The screen as every surface reads it: its transaction and program. */
export interface RunnerScreen {
  tcode: string | undefined;
  program: string | undefined;
  /** A popup is open and `program` is the popup's: the main window's program is not known. */
  popupProgram?: boolean;
}

const up = (t: string | undefined) => (t ?? "").trim().toUpperCase();

/** What the screen is, named for the agent, when its Execute runs code the user names; undefined elsewhere. */
export function codeRunner(s: RunnerScreen): string | undefined {
  const program = up(s.program);
  const tcode = up(s.tcode);
  return PROGRAMS[program]?.where ?? (program === "SAPMSSY0" ? TEST_FRAMES[tcode] : undefined) ?? TRANSACTIONS[tcode] ?? (s.popupProgram ? UNDER_POPUP[tcode] : undefined);
}

/**
 * The words of a function that runs the code: Execute, Direct Processing, Debugging, Background, With Variant, unit
 * tests, in the logon languages the word tables cover. Not "Run", "Start" or "Debug" alone: they name cursor moves
 * ("Go to Start of Unit") and the System menu's debugger ("Debug ABAP"), judged as before. Not "Variants" (the variant
 * maintenance), "Runtime Analysis" (it opens SAT, a runner of its own), "Test Repository" or "Local Test Classes".
 */
const RUNS =
  /(?<![\p{L}\p{N}])(?:execute|execution|direct processing|debugging|background|with variant|unit tests?|ausführen|direktverarbeitung|debuggen|hintergrund|mit variante|modultests?|exécuter|traitement direct|arrière-plan|avec variante|tests unitaires|ejecutar|procesamiento directo|fondo|con variante|pruebas unitarias)(?![\p{L}\p{N}])/iu;
/** Words of a function that only opens a test screen or the test environment, where the user then runs the code (refused there). */
const OPENS_TEST =
  /test\s*\/\s*(?:execute|ausführen|exécuter|ejecutar)|test environment|testumgebung|environnement de test|entorno de (?:test|prueba)/iu;
/** Function codes SAP processes as Enter (guard/words.ts SAFE_CODES), and PICK (F2), which SA38 may take as Enter too. */
const ENTER_CODES: ReadonlySet<string> = new Set(["ENTR", "ENTE", "ENTER", "E", "PICK"]);

/** What an action invokes on the screen: its virtual key (a key, a toolbar button's btn[N]), the words of its button, key or menu entry. */
export interface Invoked {
  vkey?: number | undefined;
  texts: (string | undefined)[];
  /** The action is on the main window (wnd[0]), not on a popup. */
  main: boolean;
}

/**
 * Does the function run the code here: on the main window, a function whose words name running, F8 with no words
 * where F8 is Execute, Enter on SA38's start screen (its key or a function code SAP takes as Enter). Words that only
 * open a test screen ("Test/Execute", "In Test Environment") run nothing.
 */
export function runsCode(s: RunnerScreen, inv: Invoked, action?: Action): boolean {
  if (!inv.main) return false;
  const texts = inv.texts.map((t) => (t ?? "").replace(/&/g, "")).filter((t) => t.trim());
  if (texts.some((t) => OPENS_TEST.test(t))) return false;
  if (texts.some((t) => RUNS.test(t))) return true;
  const program = up(s.program);
  if (inv.vkey === 8) return PROGRAMS[program]?.f8 ?? true;
  if (program !== "SAPMS38M") return false;
  if (inv.vkey === 0) return true;
  return action?.do === "okcode" && ENTER_CODES.has(up(visible(String(action.value ?? ""))).replace(/^=/, ""));
}

/**
 * The verdict for an action that runs code on a code runner (runsCode): a write on a screen with nothing open for
 * change, so with writes off decide hands it over and names the control (stepOf), on a popup or not, repeated or not;
 * with writes on it runs as before. Also "/*" before a transaction whose skipped first screen runs a program (SKIP_RUNS).
 * Undefined where the screen is no code runner or the action runs nothing there.
 */
export function codeRun(s: RunnerScreen, action: Action, inv: Invoked | undefined): Assessment | undefined {
  if (action.do === "okcode") {
    const { starts, name } = okcodeStart(String(action.value ?? ""));
    const where = starts.includes("/*") ? SKIP_RUNS[name] : undefined;
    if (where) return { risk: "commit", reason: `"/*" skips ${where} with Enter, which runs ABAP code (the program named there) the server cannot judge, which may write`, editing: false };
  }
  const where = codeRunner(s);
  if (!where || !inv || !runsCode(s, inv, action)) return undefined;
  const label = (inv.texts.map((t) => (t ?? "").replace(/\s+/g, " ").trim()).find(Boolean) ?? "").slice(0, 80);
  const key = inv.vkey === 8 ? "F8" : inv.vkey === 0 ? "Enter" : undefined;
  const what = label ? `"${label}"` : action.do === "okcode" ? `the function code ${JSON.stringify(up(String(action.value ?? "")))}` : (key ?? action.do);
  return { risk: "commit", reason: `${what} on ${where} runs ABAP code the server cannot judge, which may write`, editing: false };
}
