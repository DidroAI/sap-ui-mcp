/** The surfaces this machine can serve, from SAP_SURFACES (default: all that apply here). */
import { extensionMode } from "./browser/chrome.js";
import type { Surface, SurfaceName } from "./core/types.js";
import { demoSurface } from "./demo/index.js";
import { fioriSurface } from "./fiori/index.js";
import { sapguiSurface } from "./sapgui/index.js";
import { sapguiDiagSurface } from "./sapgui-diag/index.js";
import { webguiSurface } from "./webgui/index.js";

/**
 * SAP_GUI_METHOD picks how SAP GUI for Windows is read. Unset (auto), both run: scripting sees the sessions SAP GUI
 * scripting offers, the DIAG reader the connections that go through its router, and the agent works in whichever
 * session sap_sessions lists. `scripting` or `diag` keeps to one, for setups where nobody watches the agent.
 */
export const GUI_METHODS = ["auto", "scripting", "diag"] as const;

export function surfacesFromEnv(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): Surface[] {
  const all: SurfaceName[] = platform === "win32" ? ["sapgui", "webgui", "fiori"] : ["webgui", "fiori"];
  // Any case, spaces and empty entries ignored, each once: "WebGUI, fiori," is webgui and fiori.
  const named = [...new Set((env.SAP_SURFACES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))] as SurfaceName[];
  const wanted = named.length ? named : all;
  // The demo is synthetic: it runs alone, so that no list holds it next to a real session.
  if (wanted.includes("demo") && wanted.length > 1) throw new Error(`SAP_SURFACES names demo with ${wanted.filter((n) => n !== "demo").join(", ")}: the demo SAP is synthetic and runs alone. Use SAP_SURFACES=demo, or leave demo out to work in real SAP sessions.`);
  // Nor beside the extension's systems: sap_systems and sap_logon would offer the user's real systems next to it.
  if (wanted.includes("demo") && extensionMode(env)) throw new Error("SAP_SURFACES=demo with SAP_BROWSER=extension: the demo SAP is synthetic and runs alone, and the extension would offer your real SAP systems beside it. Give the demo an MCP entry of its own, with SAP_SURFACES=demo and no SAP_BROWSER.");
  const method = (env.SAP_GUI_METHOD ?? "").trim().toLowerCase() || "auto";
  if (!(GUI_METHODS as readonly string[]).includes(method)) throw new Error(`SAP_GUI_METHOD must be auto, scripting or diag (got "${env.SAP_GUI_METHOD}")`);
  const out: Surface[] = [];
  for (const n of wanted) {
    if (n === "sapgui") {
      if (method !== "diag") out.push(sapguiSurface(env));
      if (method !== "scripting") out.push(sapguiDiagSurface(env));
    }
    else if (n === "webgui") out.push(webguiSurface(env));
    else if (n === "fiori") out.push(fioriSurface(env));
    // A synthetic SAP in memory, for the tutorial: only when named, never by default.
    else if (n === "demo") out.push(demoSurface());
    else throw new Error(`Unknown surface "${n}" in SAP_SURFACES (sapgui, webgui, fiori, demo)`);
  }
  return out;
}
