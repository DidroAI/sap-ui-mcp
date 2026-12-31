/** The DIAG router's port: SAP_DIAG_PORT, and what to do when it cannot be listened on. */

/** SAP_DIAG_PORT as a port number. Unset or empty is 3298. */
export function diagPort(value: string | undefined): number {
  const v = (value ?? "").trim();
  if (!v) return 3298;
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < 1 || n > 65535) throw new Error(`SAP_DIAG_PORT is "${value}": it must be a port number from 1 to 65535`);
  return n;
}

/** What to do about a router that could not listen. */
export function listenFix(e: unknown, port: number): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EADDRINUSE")
    return `Port ${port} is taken by another program or another user's server: a SAP Logon entry routed to 127.0.0.1:${port} sends your SAP GUI traffic to it. Set SAP_DIAG_PORT to a free port and use it in the entry before you log on.`;
  if (code === "EACCES") return `Port ${port} is not allowed for this user: set SAP_DIAG_PORT to another port.`;
  return "Set SAP_DIAG_PORT to a free port number from 1 to 65535 (default 3298).";
}
