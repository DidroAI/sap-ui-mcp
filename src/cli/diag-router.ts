/**
 * `sap-ui-automation diag-router status|start|stop|run`: the shared DIAG
 * router (src/sapgui-diag/shared.ts), the SAProuter on 127.0.0.1 that SAP
 * GUI connects through for the network reader.
 */
import { diagPort } from "../sapgui-diag/port.js";
import { diagNotStarted, type SessionProbe, sharedSession } from "../sapgui-diag/remote-session.js";
import { askRouter, ensureRouter, routerAddress, runRouter, type SpawnRouter, statusLines } from "../sapgui-diag/shared.js";
import type { Env } from "./local.js";

export const DIAG_ROUTER_HELP = `  sap-ui-automation diag-router status|start|stop|run
                                the network reader's SAProuter (SAP GUI without scripting), one for every server:
                                status: who owns it, its readers, connections, decoding and idle policy; start: start
                                it when none runs; stop: stop it, which ends the SAP GUI logons through it; run: run it
                                in this terminal`;

export interface DiagRouterContext {
  env: Env;
  out: (line: string) => void;
  err: (line: string) => void;
  /** How `start` starts it (tests). */
  spawn?: SpawnRouter;
  /** Asks Windows for this session (tests). */
  session?: SessionProbe;
}

const NONE = (port: number) => `No DIAG router runs for port ${port}. The first server that reads SAP GUI through it starts it, or: sap-ui-automation diag-router start`;
/** How this session is asked about (tests pass the answer). */
const probe = (ctx: DiagRouterContext) => (ctx.session ? { session: ctx.session } : {});

export async function diagRouterCommand(argv: string[], ctx: DiagRouterContext): Promise<number> {
  const [sub] = argv;
  let port: number;
  try {
    port = diagPort(ctx.env.SAP_DIAG_PORT);
  } catch (e) {
    ctx.err((e as Error).message);
    return 2;
  }
  if (sub === "run") return runRouter(ctx.env, "sap-ui-automation diag-router run", ctx.err);
  const address = routerAddress(ctx.env, port);
  if (sub === "status") {
    const r = await askRouter(address, { op: "status" });
    if (!r) {
      // On a Remote Desktop or Citrix session no server starts it.
      const why = diagNotStarted(ctx.env, probe(ctx));
      ctx.out(why ? `No DIAG router runs for port ${port}, and servers do not start it on this session: ${why}` : NONE(port));
      return 0;
    }
    if (!r.ok || !("status" in r)) return ctx.err(r.ok ? "The DIAG router answered something unexpected." : r.error), 1;
    for (const l of statusLines(r.status)) ctx.out(l);
    return 0;
  }
  if (sub === "start") {
    const { status, started } = await ensureRouter({ address, env: ctx.env, startedBy: "sap-ui-automation diag-router start", ...(ctx.spawn ? { spawn: ctx.spawn } : {}) });
    ctx.out(started ? "Started the DIAG router." : "The DIAG router already runs.");
    // Started by hand on a session other users share, it serves their routed entries too.
    const shared = (ctx.env.SAP_DIAG_PORT ?? "").trim() ? undefined : sharedSession(ctx.env, probe(ctx));
    if (shared)
      ctx.out(`Careful: this is ${shared}. Another user's SAP Logon entry routed to 127.0.0.1:${port} reaches this router. To keep it yours, run sap-ui-automation diag-router stop, set SAP_DIAG_PORT to a port of your own, and route your entry to it.`);
    for (const l of statusLines(status)) ctx.out(l);
    return status.listening ? 0 : 1;
  }
  if (sub === "stop") {
    const before = await askRouter(address, { op: "status" });
    if (!before) return ctx.out(NONE(port)), 0;
    const r = await askRouter(address, { op: "stop", by: "sap-ui-automation diag-router stop" });
    if (!r) return ctx.out(NONE(port)), 0;
    if (!r.ok) return ctx.err(r.error), 1;
    const n = before.ok && "status" in before ? before.status.connections.length : 0;
    ctx.out(`DIAG router stopped${n ? `: ${n} SAP GUI connection(s) through it ended, log on again once a server (or diag-router start) has started it again` : ""}.`);
    return 0;
  }
  ctx.err(`diag-router takes status, start, stop or run${sub ? `, not "${sub}"` : ""}.`);
  return 2;
}
