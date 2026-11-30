/**
 * Whether the network reader may start on its own: not on a Remote Desktop
 * or Citrix session, whose 127.0.0.1 the other users of the machine share
 * (G3 audit, item 6). Windows is asked which session this process runs in,
 * because an MCP client may start the server without SESSIONNAME (the MCP
 * SDK passes a short list of variables). SESSIONNAME counts too.
 */
import { spawnSync } from "node:child_process";

type Env = Record<string, string | undefined>;

/** Asks Windows for this process's session name (Console, RDP-Tcp#3, ICA-tcp#0, Services); undefined when it cannot be told. */
export type SessionProbe = () => string | undefined;

const REMOTE = /^(RDP|ICA)-/i;

/** The session name in tasklist's CSV line for pid: "node.exe","1234","RDP-Tcp#3","2","41,234 K". */
export function sessionFromTasklist(out: string, pid: number): string | undefined {
  for (const line of out.split(/\r?\n/)) {
    const m = /^"[^"]*","(\d+)","([^"]*)",/.exec(line.trim());
    if (m && Number(m[1]) === pid) return m[2] || undefined;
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
 * Says this session when other users of the machine may share its 127.0.0.1: "a Remote Desktop or Citrix session
 * (RDP-Tcp#3)" when SESSIONNAME or Windows says so; on Windows, when neither says which session this is, "a session
 * Windows did not name". Undefined at the console, in a service, and off Windows.
 */
export function sharedSession(env: Env, o: { platform?: NodeJS.Platform; session?: SessionProbe } = {}): string | undefined {
  const named = (env.SESSIONNAME ?? "").trim();
  if (REMOTE.test(named)) return `a Remote Desktop or Citrix session (${named})`;
  if ((o.platform ?? process.platform) !== "win32") return undefined;
  const session = (o.session ?? windowsSession)();
  if (session && REMOTE.test(session)) return `a Remote Desktop or Citrix session (${session})`;
  return !session && !named ? "a session Windows did not name (tasklist found nothing), maybe a Remote Desktop or Citrix one" : undefined;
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
