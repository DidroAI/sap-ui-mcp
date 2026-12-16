/**
 * Code runners (SAP-163): screens whose Execute runs an ABAP program, function module or method the user names
 * there. What that code does is not on the screen, and it may write, so with writes off it is the user's step: the
 * guard hands it over and names the control. Reading the screen, filling in its fields (a program's name, a function
 * module's parameters), value help and leaving still run.
 *
 * Live check 2026-12-16 (Web GUI, ECC 800 and S/4 300, judged only): with writes off the guard ran Execute on SE37's
 * test screen and on SE38's and SA38's start screens, and SE24's "In Test Environment" from a displayed class.
 *
 * The screens, by program, and by transaction where the program is SAP's generic one (SAPMSSY0) or not known:
 * - SAPLWBABAP: SE38's start screen (Execute F8, Debugging, With Variant, Background).
 * - SAPLS38E: the ABAP Editor (Direct Processing F8).
 * - SAPMS38M: SA38 (Execute F8, Background); Enter too, which may start the program named there.
 * - SAPLSEOD: SE24's Class Builder ("In Test Environment" F8: the test environment runs the class's code).
 * - SAPLWB_INITIAL_TOOL: SE80's Object Navigator, whose F8 is the open object's (Direct Processing, Test/Execute).
 * - SAPMSSY0 under SE37, SE24, SE80: their test screens (SE37's "Test Function Module: Initial Screen").
 * - Transactions SAT and SE30 (the runtime analysis runs what it measures) and START_REPORT (a program by its name).
 * Not SE37's Function Builder (SAPLSFUNCTION_BUILDER): its F8 "Test/Execute" only opens the test screen. Not SE93's
 * "Test": it starts a transaction, as /n does, and that transaction's screens are judged on their own.
 */
import type { Action, Assessment } from "./types.js";
import { vkeyName } from "./vkeys.js";

const PROGRAMS: Readonly<Record<string, string>> = {
  SAPLWBABAP: "the ABAP Editor's start screen (SE38)",
  SAPLS38E: "the ABAP Editor (SE38)",
  SAPMS38M: "SA38's start screen",
  SAPLSEOD: "the Class Builder (SE24)",
  SAPLWB_INITIAL_TOOL: "the Object Navigator (SE80)",
};
/** SAPMSSY0 is SAP's generic program (lists, generated screens): a code runner only under these transactions. */
const TEST_FRAMES: Readonly<Record<string, string>> = { SE37: "SE37's test screen", SE24: "SE24's test environment", SE80: "a test screen of SE80" };
const TRANSACTIONS: Readonly<Record<string, string>> = { SAT: "the runtime analysis (SAT)", SE30: "the runtime analysis (SE30)", START_REPORT: "START_REPORT" };

/** The screen as every surface reads it: its transaction and program. */
export interface RunnerScreen {
  tcode: string | undefined;
  program: string | undefined;
}

/** What the screen is, named for the agent, when its Execute runs code the user names; undefined elsewhere. */
export function codeRunner(s: RunnerScreen): string | undefined {
  const program = (s.program ?? "").trim().toUpperCase();
  const tcode = (s.tcode ?? "").trim().toUpperCase();
  return PROGRAMS[program] ?? (program === "SAPMSSY0" ? TEST_FRAMES[tcode] : undefined) ?? TRANSACTIONS[tcode];
}

/**
 * The words of a function that runs the code: Execute, Direct Processing, Debugging, Background, With Variant, the
 * test environment, unit tests, Run, Start, in the logon languages the word tables cover. Not "Variants" (the
 * variant maintenance), "Runtime Analysis" (it opens SAT, a runner of its own), "Test Repository" or "Local Test Classes".
 */
const RUNS =
  /(?<![\p{L}\p{N}])(?:execute|execution|direct processing|debugging|debug|background|with variant|test environment|unit tests?|run|start|ausführen|direktverarbeitung|direkt|debuggen|hintergrund|mit variante|testumgebung|modultests?|exécuter|traitement direct|arrière-plan|avec variante|environnement de test|tests unitaires|ejecutar|procesamiento directo|fondo|con variante|entorno de test|entorno de prueba|pruebas unitarias)(?![\p{L}\p{N}])/iu;

/** What an action invokes on the screen: its virtual key (a key, a toolbar button's btn[N]), the words of its button, key or menu entry. */
export interface Invoked {
  vkey?: number | undefined;
  texts: (string | undefined)[];
  /** The action is on the main window (wnd[0]), not on a popup. */
  main: boolean;
}

/** Does the function run the code here: F8 (whatever its words), a function whose words name running, Enter on SA38's start screen. */
export function runsCode(s: RunnerScreen, inv: Invoked): boolean {
  if (inv.vkey === 8) return true;
  if (inv.vkey === 0 && inv.main && (s.program ?? "").trim().toUpperCase() === "SAPMS38M") return true;
  return inv.texts.some((t) => RUNS.test((t ?? "").replace(/&/g, "")));
}

/** The step the user takes, naming the control: "press F8 (\"Execute\")", "press \"Execute\" (wnd[0]/tbar[1]/btn[8])", "select \"Direct Processing\"". */
function stepOf(action: Action, label: string, vkey: number | undefined): string {
  const quoted = label ? `"${label.length > 60 ? `${label.slice(0, 57)}...` : label}"` : "";
  if (action.do === "okcode") return `enter ${JSON.stringify(String(action.value ?? ""))} in the command field${quoted ? ` (${quoted})` : ""}`;
  if (action.do === "key") {
    const key = vkey !== undefined ? (vkeyName(vkey) ?? `key ${vkey}`) : String(action.key ?? action.value ?? "");
    // The key's own name at the end of its label is said once: press F8 ("Execute").
    const bare = label.replace(/\s*\([^()]*\)\s*$/, "").trim();
    return `press ${key}${bare ? ` ("${bare.slice(0, 60)}")` : ""}`;
  }
  const id = typeof action.id === "string" && action.id ? action.id : typeof action.button === "string" ? action.button : "";
  const verb = action.do === "select" ? "select" : "press";
  if (quoted && id && id !== label) return `${verb} ${quoted} (${id})`;
  return `${verb} ${quoted || id || "it"}`;
}

/**
 * The verdict for an action that runs code on a code runner (runsCode): a write, refused with writes off as a
 * hand-over that names the control; with writes on it runs as before. Undefined where the screen is no code runner
 * or the action runs nothing there.
 */
export function codeRun(s: RunnerScreen, action: Action, inv: Invoked): Assessment | undefined {
  const where = codeRunner(s);
  if (!where || !runsCode(s, inv)) return undefined;
  const label = (inv.texts.map((t) => (t ?? "").replace(/\s+/g, " ").trim()).find(Boolean) ?? "").slice(0, 80);
  const key = inv.vkey !== undefined ? vkeyName(inv.vkey) : undefined;
  const what = label ? `"${label}"` : key ? key : action.do;
  const step = stepOf(action, label, inv.vkey);
  return {
    risk: "commit",
    reason: `${what} on ${where} runs ABAP code the server cannot judge, which may write`,
    editing: false,
    refusal: `Nothing was sent: ${what} on ${where} runs ABAP code (a program, function module or method) the server cannot judge, and it may write, so with writes off it is left to the user: ask them to ${step} in their own SAP and to tell you what it showed. Do not look for another way to run it. Reading this screen and filling in its fields still run; go on with the rest of the task.`,
  };
}
