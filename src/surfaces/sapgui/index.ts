/**
 * The SAP GUI for Windows surface.
 *
 * It attaches to the SAP GUI the user already has open, through SAP GUI
 * scripting, and never logs on. Scripting is COM: a PowerShell host process
 * (host.ts, ps/host.ps1) reads raw facts, and the text view is formatted
 * here (format.ts) and shortened by view/compact.ts.
 *
 * Actions: set, press, key, select, check, combo (without a key: the
 * entries), okcode, f4, focus, dblclick, tree (double, select, expand,
 * collapse), grid (double, select), toolbar and scroll (a grid, a table
 * control, a list, a long tree, an ABAP editor). "select" with "row"
 * selects a table control's or a grid's row; "set" with "row" and "col"
 * types into a table control's or a grid's cell (table.ts); "set" with
 * "row" replaces one line of an ABAP editor (lines from 1), and without
 * "row" types at its cursor. Tab and Space, which SAP GUI has no
 * virtual key for, become a focus, a tick or a row selection. Ids are the ones the view shows; handles
 * and SAP field names work too (resolve.ts), and an id that names several
 * controls is refused with the list of them.
 */
import { type SessionInfo, type Surface } from "../../core/types.js";
import type { SessionsFacts, Transport } from "./facts.js";
import { HostError, powershellPolicy, PsHost, READ_TIMEOUT_MS } from "./host.js";
import { blockingBox } from "./dropped.js";
import { policyFromEnv, unlistedWriteSystem } from "../../guard/guard.js";
import { type PersonHosts, SCRIPTING_OFF } from "./connection.js";
import { type DebugStops, forget, holdingDebugger, PREFIX, stoppedIds } from "./stops.js";
import { sessionInfo } from "./reader.js";
import { SapguiDriver } from "./driver.js";
import { doctor } from "./doctor.js";

export { RECORDING_REFUSAL, SCRIPTING_OFF } from "./connection.js";
export { DEBUGGER_PROGRAM } from "./debugger.js";
export { doctor, policyCheck } from "./doctor.js";
export { actTimeoutMs } from "./driver.js";
export { mainOf, mainScreen, sapguiIdentity } from "./reader.js";
export { holdingDebugger, OWN_MS, stoppedAt } from "./stops.js";

export interface SapguiOptions {
  /** Default: process.platform. */
  platform?: string;
  /** Default: the PowerShell host. Tests pass a fake. */
  transport?: Transport;
  /** The host that watches an action for a breakpoint. Default: a second PowerShell host. Tests pass a fake. */
  watchTransport?: Transport;
  /** When the watch first asks, then how often, in ms. Default: 2000, 3000. */
  watchMs?: { first: number; every: number };
  /** The host of a person's recording: a new one for each, closed once it stopped. Default: a PowerShell host. Tests pass a fake. */
  recordTransport?: () => Transport;
  /** false: no read from before is given to a judge (Driver.recall), so every judgement reads the screen itself. Tests. */
  recall?: boolean;
}

export function sapguiSurface(env: Record<string, string | undefined>, options: SapguiOptions = {}): Surface {
  const windows = (options.platform ?? process.platform) === "win32";
  let host = options.transport;
  const transport = (): Transport => (host ??= new PsHost(env));
  // The second host that watches an action for a breakpoint: started on the first action that takes a while.
  let side = options.watchTransport;
  const watch = (): Transport => (side ??= new PsHost(env));
  // The hosts of person recordings still open: closed with the surface too.
  const recording = new Set<Transport>();
  const person: PersonHosts = {
    open: () => {
      const h = options.recordTransport?.() ?? new PsHost(env);
      recording.add(h);
      return h;
    },
    close: async (h) => {
      recording.delete(h);
      await h.close();
    },
    recorded: new Map(),
  };
  // Every session id discovery has seen: a host started after a session stopped cannot read that session's id.
  const seen = new Set<string>();
  const debug: DebugStops = { own: new Map(), idle: new Map(), numbers: new Map(), expired: new Set(), exited: new Map() };
  // For the texts of a stop only: the guard decides (guard/guard.ts). Off on a system SAP_WRITE_SYSTEMS does not name.
  const off = (env.SAP_WRITE?.trim() || "on").toLowerCase() !== "on";
  let writeSystems: string[] = [];
  try {
    writeSystems = policyFromEnv(env).writeSystems ?? [];
  } catch {
    // A setting the server does not start with.
  }
  const writesOff = (session: SessionInfo) => off || unlistedWriteSystem({ writeSystems }, session) !== undefined;
  return {
    name: "sapgui",
    async discover() {
      if (!windows) return [];
      let facts: SessionsFacts;
      try {
        facts = await transport().request<SessionsFacts>("sessions", {}, READ_TIMEOUT_MS);
      } catch (e) {
        // No SAP GUI open is not an error: the user may only work in a browser.
        if (e instanceof HostError && e.code === "NO_SAPGUI") return [];
        // SAP GUI is open and gives no scripting object: the user must know, or the answer reads "no SAP session".
        if (e instanceof HostError && (e.code === "SCRIPTING_OFF" || e.code === "NO_ENGINE")) throw new Error(SCRIPTING_OFF);
        throw e;
      }
      // Connections are open, yet scripting sees no session: the SAP system does not allow it.
      const visible = facts.connections.reduce((n, c) => n + c.sessions.length + (c.stopped?.length ?? 0), 0);
      if (!visible && facts.connections.length) throw new Error(SCRIPTING_OFF);
      const out: SessionInfo[] = [];
      for (const con of facts.connections) {
        // A dropped connection is the link of all its sessions, whichever of them shows the box.
        const dropped = con.sessions.map((s) => blockingBox(s.boxes, s.connectionString, s.windows)).find((b) => b?.dropped);
        con.sessions.forEach((s, i) => {
          if (s.sessionNumber) debug.numbers?.set(s.id, s.sessionNumber);
          const n = s.sessionNumber || i + 1;
          // A connection opened by connection string has no description: name it by its system.
          const name = con.description || (s.system ? `${s.system}${s.client ? ` (${s.client})` : ""}` : con.id);
          out.push(sessionInfo(s, `SAP GUI ${name}, session ${n}`, dropped ?? blockingBox(s.boxes, s.connectionString, s.windows)));
        });
        // A session stopped in the ABAP Debugger answers nothing: listed by the id it had, so the agent knows why.
        const stopped = stoppedIds(con, seen);
        for (const id of stopped) {
          const name = con.description || con.id;
          const dbg = holdingDebugger(con, debug.numbers?.get(id));
          const idle = debug.idle.get(id);
          const title = debug.exited?.has(id) ? "(ABAP Debugger closed with Exit; its program runs on)" : idle !== undefined ? `(ABAP Debugger, idle: its program ended; it closes when ${idle ? `${PREFIX}${idle}` : "the debugged session"} leaves its transaction with /n)` : dbg ? `(stopped in the ABAP Debugger, session ${PREFIX}${dbg.id})` : "(does not answer)";
          out.push({ id: PREFIX + id, surface: "sapgui", where: `SAP GUI ${name}`, title });
        }
        forget(debug, con, stopped);
      }
      for (const s of out) seen.add(s.id.slice(PREFIX.length));
      // The session the user is in comes first: the registry makes the first one active.
      const active = PREFIX + facts.active;
      return [...out.filter((s) => s.id === active), ...out.filter((s) => s.id !== active)];
    },
    async open(session) {
      if (!windows) throw new Error("SAP GUI for Windows needs Windows.");
      return new SapguiDriver(session, transport(), watch, options.watchMs, debug, writesOff(session), person, options.recall !== false);
    },
    async doctor() {
      if (!windows)
        return [{ ok: false, check: "SAP GUI for Windows", detail: "needs Windows", fix: "Run the server on the Windows machine where SAP GUI is open (Web GUI and Fiori work everywhere)." }];
      return doctor(transport(), () => powershellPolicy(env));
    },
    async close() {
      await Promise.all([host?.close(), side?.close(), ...[...recording].map((h) => person.close(h))]);
    },
  };
}
