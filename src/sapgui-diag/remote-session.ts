/**
 * Whether the network reader may start on its own: not on a Remote Desktop
 * or Citrix session, in session 0 (SSH, a service) or in a disconnected one,
 * where its router on 127.0.0.1 would serve the SAP GUI of other sessions,
 * which may be other users' (G3 audit, item 6). Windows is asked
 * which session this process runs in, because an MCP client may start the
 * server without SESSIONNAME (the MCP SDK passes a short list of
 * variables). SESSIONNAME counts too.
 */
import { spawnSync } from "node:child_process";

type Env = Record<string, string | undefined>;

/** Asks Windows for this process's session name (Console, RDP-Tcp#3, ICA-tcp#0, Services; "" when disconnected); undefined when it cannot be told. */
export type SessionProbe = () => string | undefined;

const REMOTE = /^(RDP|ICA)-/i;

/** The session name in tasklist's CSV line for pid: "node.exe","1234","RDP-Tcp#3","2","41,234 K". "" for a session with no name (disconnected); undefined with no line for pid. */
export function sessionFromTasklist(out: string, pid: number): string | undefined {
  for (const line of out.split(/\r?\n/)) {
    const m = /^"[^"]*","(\d+)","([^"]*)",/.exec(line.trim());
    if (m && Number(m[1]) === pid) return (m[2] as string).trim();
  }
  return undefined;
}

let asked: { name: string | undefined } | undefined;

/** This process's Windows session, from tasklist (on every edition of Windows), once per process. */
export const windowsSession: SessionProbe = () => {
  asked ??= {
    name: (() => {
      try {
        const r = spawnSync("tasklist", ["/fi", `PID eq ${process.pid}`, "/fo", "csv", "/nh"], { encoding: "utf8", timeout: 5000, windowsHide: true });
        return r.status === 0 ? sessionFromTasklist(r.stdout, process.pid) : undefined;
      } catch {
        return undefined;
      }
    })(),
  };
  return asked.name;
};

/**
 * Says this session when its router would serve other sessions, whose users may be other people: "a Remote Desktop
 * or Citrix session (RDP-Tcp#3)" when SESSIONNAME or Windows says so; on Windows, session 0 (Services: SSH, a remote
 * shell or a service, with no SAP GUI of its own), a disconnected session (tasklist gives it no name), or one neither
 * names. Undefined at the console and off Windows.
 */
export function sharedSession(env: Env, o: { platform?: NodeJS.Platform; session?: SessionProbe } = {}): string | undefined {
  const named = (env.SESSIONNAME ?? "").trim();
  if (REMOTE.test(named)) return `a Remote Desktop or Citrix session (${named})`;
  if ((o.platform ?? process.platform) !== "win32") return undefined;
  const session = (o.session ?? windowsSession)();
  if (session && REMOTE.test(session)) return `a Remote Desktop or Citrix session (${session})`;
  if (session && /^services$/i.test(session)) return "session 0 (Services: SSH, a remote shell or a service), which has no SAP GUI of its own";
  if (session === "") return "a disconnected session (tasklist gives it no name), maybe a Remote Desktop one";
  return session === undefined && !named ? "a session Windows did not name (tasklist did not answer), maybe a Remote Desktop or Citrix one" : undefined;
}

/**
 * Why the network reader does not start on its own, or undefined. Only in auto with no SAP_DIAG_PORT, and only on a
 * session other users may share: `diag` and a port of the user's own always start it.
 */
export function diagNotStarted(env: Env, o: { platform?: NodeJS.Platform; session?: SessionProbe } = {}): string | undefined {
  const method = (env.SAP_GUI_METHOD ?? "").trim().toLowerCase() || "auto";
  if (method !== "auto" || (env.SAP_DIAG_PORT ?? "").trim()) return undefined;
  const shared = sharedSession(env, o);
  return shared ? `this is ${shared}: the other users of this machine can reach its 127.0.0.1. To use it, set SAP_DIAG_PORT to a port of your own and route your SAP Logon entry to 127.0.0.1 on that port.` : undefined;
}
