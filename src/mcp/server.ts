/**
 * The MCP server: seven tools over the registry of open SAP sessions, and two
 * that turn a session into a repeatable test (mcp/record-tools.ts).
 *
 *   sap_sessions    list the SAP sessions open on this machine
 *   sap_use         make one the active session
 *   sap_look        the active screen as compact text (or full)
 *   sap_act         one action (guardrails first), then the new screen
 *   sap_screenshot  a PNG of the session's window or tab
 *   sap_systems     the SAP systems registered in the Chrome extension (SAP_BROWSER=extension)
 *   sap_logon       opens one and logs on: the extension fills SAP's logon page, the server never sees the password
 *
 * The tools are in files of their own. `shared` is what they have in common (server-state.ts); the way of an action is
 * act-tools.ts, then act-engine.ts: normalise, assess, guard, act.
 */
import { userSees } from "../guard/guard.js";
import { RECORD_TOOLS, registerRecordTools } from "./record-tools.js";
import { libraryWriter, panelRecorder } from "./record-panel.js";
import { registerCodeTools } from "./code-tools.js";
import { withoutSdkDefaults } from "./schema.js";
import type { ServerOptions } from "./options.js";
import { serverState } from "./server-state.js";
import { sessionOpener } from "./open-session.js";
import { actEngine } from "./act-engine.js";
import { logonTools } from "./logon-tools.js";
import { lookTool } from "./look-tools.js";
import { actTool } from "./act-tools.js";
import { screenshotTool, sessionsTool, useTool } from "./session-tools.js";

export { labelOn, statusTop, withStatus } from "./answers.js";

// Where the user sees a session (their SAP GUI window, a tab that shows): the guard's, for the server and the SDK.
export { userSees };

/** @experimental */
export function createServer(options: ServerOptions) {
  const shared = serverState(options);
  const opener = sessionOpener(shared);
  const engine = actEngine(shared, opener);
  // Clients list the tools in the order they are registered.
  sessionsTool(shared);
  logonTools(shared);
  useTool(shared);
  const looks = lookTool(shared, engine);
  actTool(shared, opener, engine, looks);
  screenshotTool(shared);
  const { server, registry, policy, recorder, serial, recentActions, structured, queue, state, recordTools, agentOf } = shared;
  const recordControls = registerRecordTools(server, registry, policy, recorder, serial, recentActions, structured, (id) => queue.acting(id), state, recordTools, agentOf);
  registerCodeTools(server, registry, policy, recorder, serial, process.env, recentActions, structured);
  withoutSdkDefaults(server, recordTools ? [] : RECORD_TOOLS);

  // The extension's Start/Stop recording button: the same person recording as sap_record watch.
  return { server, registry, recorder, panelRecord: panelRecorder(registry, recorder, recordControls, state ? libraryWriter(state) : undefined) };
}
