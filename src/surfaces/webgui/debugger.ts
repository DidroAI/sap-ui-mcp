/**
 * The ABAP Debugger and Web GUI.
 *
 * On the ECC checked (2026-12-07, Web GUI of kernel 7.53) "/h" answers "Debugging switched on", and the steps
 * after it run on as usual: Web GUI did not stop in the debugger, opened no window, and nothing hung. Where a
 * debugger does show in a Web GUI tab (the new one, RSTPDAMAIN, or the classic one, SAPMSSY3, in the debugged
 * tab itself), it is read-only for the agent: every action there is refused, with writes on or off.
 */
import { isDebuggerScreen } from "../../guard/words.js";
import { programOf } from "./assess.js";

/** Is this view (the reader's full or compact text) the ABAP Debugger's screen? By its program, else its main window's title. */
export function debuggerView(view: string): boolean {
  const title = /^WINDOW wnd\[0\]\s+"([^"]*)"/m.exec(view)?.[1];
  return isDebuggerScreen(programOf(view), title);
}

/** Every action in the ABAP Debugger of a Web GUI tab is refused: the agent reads it, the user steps it. */
export const WEBGUI_IN_DEBUGGER =
  "This is the ABAP Debugger in Web GUI: the agent only reads it here (sap_look); the user steps it. Tell them what you see; they continue (F8) or exit it.";

/** Said with "/h" in Web GUI: whether SAP stops at all is the system's choice, and the next step's answer shows it. */
export const WEBGUI_DEBUG_NOTE = "(Web GUI may not stop in the debugger; if the next step answers as usual, it did not.)";
