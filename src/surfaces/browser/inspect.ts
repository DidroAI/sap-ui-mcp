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
 * - The address is 127.0.0.1 unless one is named. Any other is refused unless
 *   the process runs in a container (`/.dockerenv`, `/run/.containerenv`)
 *   with a network namespace of its own: then only Docker's published port
 *   (`-p 127.0.0.1:9222:9222`) leads to it from outside. A container on the
 *   machine's network (`--network host`) is refused: a port there would be
 *   open on every interface of the machine, `-p` does not apply.
 * - A connection from another address of the container's own networks is
 *   refused, unless it is the network's gateway, where Docker's published
 *   port arrives: another container on the same network cannot connect to
 *   the port directly. This is defence in depth, not a boundary: anything
 *   that reaches the published port on the machine's 127.0.0.1 gets in, and
 *   on Docker Desktop other containers can (host.docker.internal).
 * - Whoever reaches the port controls the SAP window, logon included, as with
 *   any DevTools port on the machine.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

function readOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** What ownNetwork reads: Linux's routing tables and network links. Injectable for tests. */
export interface NetworkProbe {
  /** /proc/net/route; undefined when it cannot be read. */
  route(): string | undefined;
  /** /proc/net/ipv6_route; undefined when there is none (no IPv6). */
  route6(): string | undefined;
  /** The links in /sys/class/net; undefined when it cannot be read. */
  links(): string[] | undefined;
  /** /sys/class/net/<link>/<file>, trimmed; undefined when it cannot be read. */
  attr(link: string, file: "iflink" | "ifindex"): string | undefined;
}

export const systemNetwork: NetworkProbe = {
  route: () => readOrUndefined("/proc/net/route"),
  route6: () => readOrUndefined("/proc/net/ipv6_route"),
  links: () => {
    try {
      return readdirSync("/sys/class/net");
    } catch {
      return undefined;
    }
  },
  attr: (link, file) => readOrUndefined(`/sys/class/net/${link}/${file}`)?.trim(),
};

/** The links the default routes go through (IPv4 and IPv6), loopback left out. */
function defaultRouteLinks(route: string, route6: string): string[] {
  const out = new Set<string>();
  for (const line of route.split("\n").slice(1)) {
    const [link, dest, , , , , , mask] = line.trim().split(/\s+/);
    if (link && dest === "00000000" && (mask === undefined || mask === "00000000")) out.add(link);
  }
  for (const line of route6.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f[0] === "0".repeat(32) && f[1] === "00" && f[9]) out.add(f[9]);
  }
  out.delete("lo");
  return [...out];
}

/**
 * Has this process a network namespace of its own, as a container on a
 * bridge network has? Undefined when it has; else why not, for messages.
 *
 * The links of the default routes (every link but loopback when there is
 * none) must all be one end of a veth pair, or another link whose peer is in
 * another namespace: its iflink differs from its ifindex. A machine's own
 * network card, docker0, a bridge, a VPN tunnel (WireGuard, Tailscale) or a
 * tap device have iflink equal to ifindex: that is the machine's network, as
 * in a container started with `--network host`. Anything that cannot be read
 * counts as not: the check fails closed.
 */
export function ownNetwork(probe: NetworkProbe = systemNetwork): string | undefined {
  const route = probe.route();
  if (route === undefined) return "/proc/net/route cannot be read";
  const all = probe.links();
  if (all === undefined) return "/sys/class/net cannot be read";
  let links = defaultRouteLinks(route, probe.route6() ?? "");
  if (!links.length) links = all.filter((l) => l !== "lo");
  if (!links.length) return "it has no network link besides loopback";
  for (const link of links) {
    const iflink = probe.attr(link, "iflink");
    const ifindex = probe.attr(link, "ifindex");
    if (!iflink || !ifindex) return `/sys/class/net/${link} cannot be read`;
    if (iflink === ifindex) return `its network link ${link} is one of the machine's own, not a veth pair: it shares the machine's network, as with --network host`;
  }
  return undefined;
}

/**
 * Why SAP_CHROME_INSPECT may not listen on this address, or undefined when it
 * may. Loopback always may. Another address only in a container that has a
 * network namespace of its own (see ownNetwork); `container` and `network`
 * replace the checks in tests.
 */
export function bindRefusal(address: InspectAddress, deps: { container?: boolean; network?: () => string | undefined } = {}): string | undefined {
  if (isLoopback(address.host)) return undefined;
  if (!(deps.container ?? inContainer()))
    return `SAP_CHROME_INSPECT=${shown(address)} would open the SAP window to other machines: outside a container it listens on 127.0.0.1 only. Set SAP_CHROME_INSPECT=${address.port}.`;
  const why = (deps.network ?? (() => ownNetwork()))();
  if (why)
    return `SAP_CHROME_INSPECT=${shown(address)} would open the SAP window to other machines: this container has no network of its own (${why}), so -p does not limit the port. Set SAP_CHROME_INSPECT=${address.port}, which listens on this machine's own 127.0.0.1.`;
  return undefined;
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
 * another container on that network, connecting directly. Any other peer is
 * let in: Docker's published port arrives from the gateway, or on Docker
 * Desktop from addresses of its own, which are not known here. Anything that
 * is not an IP address is refused. Defence in depth only: the gateway is
 * known by its address alone, and what reaches the published port on the
 * machine's 127.0.0.1 is not told apart.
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
    // Kept after the start: an error later (an accept that failed) must not end the process.
    server.on("error", (e: NodeJS.ErrnoException) => {
      if (status.listening && server.listening) return;
      status.listening = false;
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
export async function startInspect(env: Env, target: () => number | undefined, options: { container?: boolean; network?: () => string | undefined } = {}): Promise<InspectStatus | undefined> {
  let address: InspectAddress | undefined;
  try {
    address = inspectAddress(env);
  } catch (e) {
    await stopInspect();
    return (refusedStatus = { address: { host: "", port: 0 }, listening: false, error: (e as Error).message });
  }
  if (!address) return undefined;
  const refused = bindRefusal(address, options);
  if (refused) {
    // A relay that listens already (the environment does not change in a process, but tests change it) is closed too.
    await stopInspect();
    return (refusedStatus = { address, listening: false, error: refused });
  }
  const same = relay && shown(relay.status.address) === shown(address);
  if (relay && same && relay.status.listening) {
    relay.target = target;
    return relay.status;
  }
  await stopInspect();
  relay = await listen(address, target);
  return relay.status;
}

/** Why the last start did not even try to listen (a wrong value, an address refused). */
let refusedStatus: InspectStatus | undefined;

/** The relay's status, or why there is none, when a start was asked for in this process. */
export const inspectStatus = (): InspectStatus | undefined => relay?.status ?? refusedStatus;

/** Closes the relay and the connections through it. */
export async function stopInspect(): Promise<void> {
  const r = relay;
  relay = undefined;
  refusedStatus = undefined;
  if (!r) return;
  for (const s of r.sockets) s.destroy();
  if (r.status.listening) await new Promise<void>((resolve) => r.server.close(() => resolve()));
}
