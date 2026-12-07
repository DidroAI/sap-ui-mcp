/** The surfaces this machine can serve, from SAP_SURFACES (default: all that apply here). */
import type { Surface, SurfaceName } from "./core/types.js";
import { fioriSurface } from "./fiori/index.js";
import { sapguiSurface } from "./sapgui/index.js";
import { sapguiDiagSurface } from "./sapgui-diag/index.js";
import { diagNotStarted, type SessionProbe } from "./sapgui-diag/remote-session.js";
import { webdynproSurface } from "./webdynpro/index.js";
import { webguiSurface } from "./webgui/index.js";

/**
 * SAP_GUI_METHOD picks how SAP GUI for Windows is read. Unset (auto), both run: scripting sees the sessions SAP GUI
 * scripting offers, the DIAG reader the connections that go through its router, and the agent works in whichever
 * session sap_sessions lists. `scripting` or `diag` keeps to one, for setups where nobody watches the agent.
 */
export const GUI_METHODS = ["auto", "scripting", "diag"] as const;

export { diagNotStarted } from "./sapgui-diag/remote-session.js";

/**
 * The surfaces to serve. In auto, the network reader starts only where diagNotStarted has no reason against it: not on
 * a Remote Desktop or Citrix session (asked of Windows, `session` in tests), unless SAP_DIAG_PORT is set.
 */
export function surfacesFromEnv(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform, o: { session?: SessionProbe } = {}): Surface[] {
  const all: SurfaceName[] = platform === "win32" ? ["sapgui", "webgui", "webdynpro", "fiori"] : ["webgui", "webdynpro", "fiori"];
  // Any case, spaces and empty entries ignored, each once: "WebGUI, fiori," is webgui and fiori.
  const named = [...new Set((env.SAP_SURFACES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))] as SurfaceName[];
  const wanted = named.length ? named : all;
  const method = (env.SAP_GUI_METHOD ?? "").trim().toLowerCase() || "auto";
  if (!(GUI_METHODS as readonly string[]).includes(method)) throw new Error(`SAP_GUI_METHOD must be auto, scripting or diag (got "${env.SAP_GUI_METHOD}")`);
  const out: Surface[] = [];
  for (const n of wanted) {
    if (n === "sapgui") {
      if (method !== "diag") out.push(sapguiSurface(env));
      if (method === "diag" || (method === "auto" && !diagNotStarted(env, { platform, ...o }))) out.push(sapguiDiagSurface(env));
    }
    else if (n === "webgui") out.push(webguiSurface(env));
    else if (n === "webdynpro") out.push(webdynproSurface(env));
    else if (n === "fiori") out.push(fioriSurface(env));
    else throw new Error(`Unknown surface "${n}" in SAP_SURFACES (sapgui, webgui, webdynpro, fiori)`);
  }
  return out;
}
