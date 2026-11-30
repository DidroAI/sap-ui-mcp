/**
 * `SAP_CHROME_INSPECT`: the SAP window's DevTools on a port that the user's
 * own Chrome opens in `chrome://inspect`, so that the user sees the window and
 * logs on in it. Made for a window nobody can see: a headless one
 * (`SAP_CHROME_HEADLESS=on`), as in the Docker image.
 *
 * Chrome's own DevTools port listens on 127.0.0.1 only (Chrome ignores
 * `--remote-debugging-address` now), so from outside a container nothing
 * reaches it. The server relays the bytes: `[address:]port` to
 * `127.0.0.1:<the window's port>`. Chrome itself still checks the Host header
 * of each request: the user's Chrome sends `localhost:<port>`, which it takes.
 *
 * - The address is 127.0.0.1 unless one is named. Any other is refused outside
 *   a container. Inside one (`/.dockerenv`, `/run/.containerenv`) Docker
 *   publishes the port on the host's 127.0.0.1 (`-p 127.0.0.1:9222:9222`).
 * - A connection from another address of the container's own networks is
 *   refused, unless it is the network's gateway, where Docker's published
 *   port arrives: other containers on the same network get nothing.
 * - Whoever reaches the port controls the SAP window, logon included, as with
 *   the window's own DevTools port: it is never meant for another machine.
 */
import { existsSync, readFileSync } from "node:fs";
import { BlockList, connect, createServer, isIP, type Server, type Socket } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

type Env = Record<string, string | undefined>;

export interface InspectAddress {
  host: string;
  port: number;
}

/** `SAP_CHROME_INSPECT`: a port (on 127.0.0.1), or an IP address and a port (`[::1]:9222` for IPv6). Undefined when unset. */
export function inspectAddress(env: Env): InspectAddress | undefined {
  const raw = env.SAP_CHROME_INSPECT?.trim();
  if (!raw) return undefined;
  const m = /^(?:(\[[0-9a-fA-F:.]+\]|[^:[\]]+):)?(\d{1,5})$/.exec(raw);
  const port = Number(m?.[2]);
  const host = (m?.[1] ?? "127.0.0.1").replace(/^\[|\]$/g, "");
  if (!m || port < 1 || port > 65535 || (host !== "localhost" && !isIP(host)))
    throw new Error(`SAP_CHROME_INSPECT must be a port, or an IP address and a port, such as 9222 or 0.0.0.0:9222 (got "${raw}").`);
  return { host: host === "localhost" ? "127.0.0.1" : host, port };
}

/** `host:port` for messages, with brackets around an IPv6 address. */
export const shown = (a: InspectAddress): string => `${a.host.includes(":") ? `[${a.host}]` : a.host}:${a.port}`;

/** 127.0.0.0/8, ::1 and localhost, also written as an IPv4-mapped IPv6 address. */
export function isLoopback(host: string): boolean {
  const h = host.replace(/^::ffff:/i, "");
  return h === "localhost" || h === "::1" || /^127\./.test(h);
}

/** Does this process run in a container? Docker writes /.dockerenv, Podman /run/.containerenv. */
export function inContainer(exists: (path: string) => boolean = existsSync): boolean {
  return exists("/.dockerenv") || exists("/run/.containerenv");
}

function readOr(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** The gateways of the default routes, from /proc/net/route and /proc/net/ipv6_route (Linux; elsewhere none). */
export function defaultGateways(route = readOr("/proc/net/route"), route6 = readOr("/proc/net/ipv6_route")): string[] {
  const out: string[] = [];
  for (const line of route.split("\n").slice(1)) {
    const [, dest, gw] = line.trim().split(/\s+/);
    if (dest !== "00000000" || !gw || !/^[0-9A-Fa-f]{8}$/.test(gw) || gw === "00000000") continue;
    // Little-endian hex: 0100A8C0 is 192.168.0.1.
    out.push([6, 4, 2, 0].map((i) => parseInt(gw.slice(i, i + 2), 16)).join("."));
  }
  for (const line of route6.split("\n")) {
    const [dest, bits, , , gw] = line.trim().split(/\s+/);
    if (dest !== "0".repeat(32) || bits !== "00" || !gw || !/^[0-9a-f]{32}$/i.test(gw) || /^0+$/.test(gw)) continue;
    out.push(gw.match(/.{4}/g)!.join(":").toLowerCase());
  }
  return out;
}

const family = (address: string): "ipv4" | "ipv6" => (isIP(address) === 6 ? "ipv6" : "ipv4");

/**
 * Is a connection from `peer` refused? Loopback is let in. A peer in one of
 * the container's own networks is refused unless it is a gateway: it is
 * another container on that network. Any other peer arrived through Docker's
 * published port (Docker Desktop forwards from addresses of its own) and is
 * let in. Anything that is not an IP address is refused.
 */
export function peerRefused(peer: string, nets: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(), gateways: string[] = defaultGateways()): boolean {
  const address = peer.replace(/^::ffff:/i, "");
  if (!isIP(address)) return true;
  if (isLoopback(address)) return false;
  const gateway = new BlockList();
  for (const g of gateways) if (isIP(g)) gateway.addAddress(g, family(g));
  if (gateway.check(address, family(address))) return false;
  const own = new BlockList();
  for (const info of Object.values(nets).flat()) {
    if (!info || info.internal || !info.cidr) continue;
    const [net, bits] = info.cidr.split("/");
    if (net && bits) own.addSubnet(net, Number(bits), info.family === "IPv6" ? "ipv6" : "ipv4");
  }
  return own.check(address, family(address));
}

export interface InspectStatus {
  address: InspectAddress;
  /** Listening now. */
  listening: boolean;
  /** The port was taken: most likely by another server in the same container (`browser --wait`), which relays it. */
  inUse?: boolean;
  /** Why it does not listen. */
  error?: string;
}

interface Relay {
  server: Server;
  sockets: Set<Socket>;
  status: InspectStatus;
  target: () => number | undefined;
}
let relay: Relay | undefined;

function listen(address: InspectAddress, target: () => number | undefined): Promise<Relay> {
  const status: InspectStatus = { address, listening: false };
  const server = createServer((client) => {
    const port = r.target();
    if (!port || peerRefused(client.remoteAddress ?? "")) {
      client.destroy();
      return;
    }
    const chrome = connect(port, "127.0.0.1");
    for (const s of [client, chrome]) {
      r.sockets.add(s);
      s.on("error", () => {}).on("close", () => {
        r.sockets.delete(s);
        client.destroy();
        chrome.destroy();
      });
    }
    client.pipe(chrome).pipe(client);
  });
  // The handler reads r.target on each connection: a later startInspect points it at a new port.
  const r: Relay = { server, sockets: new Set(), status, target };
  return new Promise((resolve) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE") status.inUse = true;
      status.error = status.inUse ? `port ${shown(address)} is in use (by another server in this container, or another program)` : `cannot listen on ${shown(address)}: ${e.message}`;
      resolve(r);
    });
    server.listen(address.port, address.host, () => {
      status.listening = true;
      // The relay never keeps a CLI command alive by itself.
      server.unref();
      resolve(r);
    });
  });
}

/**
 * Relays `SAP_CHROME_INSPECT` to the SAP window's DevTools port, which
 * `target` names (the window may be started again, on another port). One
 * relay per process; a later call points it at the new target, and listens
 * again when the port was in use before. Never throws: an address that is
 * refused or a port in use is said in the status, which doctor and the
 * agent's answers repeat. Undefined when SAP_CHROME_INSPECT is not set.
 */
export async function startInspect(env: Env, target: () => number | undefined, options: { container?: boolean } = {}): Promise<InspectStatus | undefined> {
  let address: InspectAddress | undefined;
  try {
    address = inspectAddress(env);
  } catch (e) {
    return { address: { host: "", port: 0 }, listening: false, error: (e as Error).message };
  }
  if (!address) return undefined;
  if (!isLoopback(address.host) && !(options.container ?? inContainer()))
    return { address, listening: false, error: `SAP_CHROME_INSPECT=${shown(address)} would open the SAP window to other machines: outside a container it listens on 127.0.0.1 only. Set SAP_CHROME_INSPECT=${address.port}.` };
  const same = relay && shown(relay.status.address) === shown(address);
  if (relay && same && relay.status.listening) {
    relay.target = target;
    return relay.status;
  }
  await stopInspect();
  relay = await listen(address, target);
  return relay.status;
}

/** The relay's status, when one was started in this process. */
export const inspectStatus = (): InspectStatus | undefined => relay?.status;

/** Closes the relay and the connections through it. */
export async function stopInspect(): Promise<void> {
  const r = relay;
  relay = undefined;
  if (!r) return;
  for (const s of r.sockets) s.destroy();
  if (r.status.listening) await new Promise<void>((resolve) => r.server.close(() => resolve()));
}
