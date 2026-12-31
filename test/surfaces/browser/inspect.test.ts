/**
 * SAP_CHROME_INSPECT: the relay that lets the user's own Chrome show a
 * headless SAP window in chrome://inspect (src/surfaces/browser/inspect.ts). It must
 * never open the window to another machine: 127.0.0.1 unless named, another
 * address only in a container with a network namespace of its own (never with
 * --network host), and there no direct connection from the container's own
 * networks but the gateway. Also SAP_CHROME_HEADLESS and SAP_CHROME_CDP by a host name
 * (Chrome refuses a Host header that is not an IP address or localhost).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, connect, Server } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { chromeAddress, chromeTabs, headlessLogonCheck, noSessionHint } from "../../../src/surfaces/browser/chrome.js";
import { bindRefusal, defaultGateways, inContainer, inspectAddress, inspectStatus, isLoopback, type NetworkProbe, ownNetwork, peerRefused, startInspect, stopInspect } from "../../../src/surfaces/browser/inspect.js";
import { chromeArgs, chromeHeadless } from "../../../src/surfaces/browser/launch.js";

afterEach(async () => {
  await stopInspect();
});

describe("SAP_CHROME_INSPECT", () => {
  test("a port listens on 127.0.0.1; an address and a port as written; unset is none", () => {
    expect(inspectAddress({})).toBeUndefined();
    expect(inspectAddress({ SAP_CHROME_INSPECT: " " })).toBeUndefined();
    expect(inspectAddress({ SAP_CHROME_INSPECT: "9222" })).toEqual({ host: "127.0.0.1", port: 9222 });
    expect(inspectAddress({ SAP_CHROME_INSPECT: "0.0.0.0:9222" })).toEqual({ host: "0.0.0.0", port: 9222 });
    expect(inspectAddress({ SAP_CHROME_INSPECT: "localhost:9333" })).toEqual({ host: "127.0.0.1", port: 9333 });
    expect(inspectAddress({ SAP_CHROME_INSPECT: "[::]:9222" })).toEqual({ host: "::", port: 9222 });
  });

  test("anything else is an error that names the variable and shows the form", () => {
    for (const bad of ["abc", "0", "70000", "host.example:9222", "9222:0.0.0.0", "http://127.0.0.1:9222", "::1:9222"])
      expect(() => inspectAddress({ SAP_CHROME_INSPECT: bad })).toThrow("SAP_CHROME_INSPECT must be a port, or an IP address and a port, such as 9222 or 0.0.0.0:9222");
  });

  test("loopback, and the marks of a container", () => {
    for (const h of ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1", "localhost"]) expect([h, isLoopback(h)]).toEqual([h, true]);
    for (const h of ["0.0.0.0", "10.0.0.1", "::", "172.17.0.1"]) expect([h, isLoopback(h)]).toEqual([h, false]);
    expect(inContainer((p) => p === "/.dockerenv")).toBe(true);
    expect(inContainer((p) => p === "/run/.containerenv")).toBe(true);
    expect(inContainer(() => false)).toBe(false);
  });
});

describe("a network of its own: may the relay listen beyond 127.0.0.1?", () => {
  const HEAD = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n";
  const DEFAULT = (link: string) => `${link}\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n`;
  /** Made-up /proc and /sys: each link with [iflink, ifindex]; null for what cannot be read. */
  function probe(route: string | null, links: Record<string, [string, string] | null> | null, route6 = ""): NetworkProbe {
    return {
      route: () => (route === null ? undefined : HEAD + route),
      route6: () => route6,
      links: () => (links === null ? undefined : Object.keys(links)),
      attr: (link, file) => {
        const l = links?.[link];
        return l ? (file === "iflink" ? l[0] : l[1]) : undefined;
      },
    };
  }

  test("a container on a bridge network: its eth0 is one end of a veth pair, whose iflink is the host's end", () => {
    // As a container on Docker's default bridge shows it on Linux: eth0 iflink=1234, ifindex=2.
    const bridge = probe(`${DEFAULT("eth0")}eth0\t000011AC\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n`, { lo: ["1", "1"], eth0: ["1234", "2"] });
    expect(ownNetwork(bridge)).toBeUndefined();
  });

  test("--network host: the default route goes through the machine's own card, beside docker0, a VPN and veth host ends: refused", () => {
    const host = probe(DEFAULT("enp3s0"), { lo: ["1", "1"], enp3s0: ["2", "2"], docker0: ["6", "6"], tailscale0: ["9", "9"], veth1a2b: ["31", "40"] });
    expect(ownNetwork(host)).toContain("its network link enp3s0 is one of the machine's own, not a veth pair");
    expect(ownNetwork(host)).toContain("--network host");
  });

  test("no default route: every link but loopback must be a veth; the machine's card or docker0 is not", () => {
    expect(ownNetwork(probe("", { lo: ["1", "1"], eth0: ["50", "2"] }))).toBeUndefined();
    expect(ownNetwork(probe("", { lo: ["1", "1"], docker0: ["6", "6"], eth0: ["2", "2"] }))).toContain("not a veth pair");
    expect(ownNetwork(probe("", { lo: ["1", "1"] }))).toBe("it has no network link besides loopback");
  });

  test("an IPv6 default route counts too; a reject route through lo does not", () => {
    const v6 =
      "00000000000000000000000000000000 00 00000000000000000000000000000000 00 fe800000000000000000000000000001 00000400 00000001 00000000 00000003 wg0\n" +
      "00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 ffffffff 00000001 00000000 00200200 lo\n";
    expect(ownNetwork(probe(DEFAULT("eth0"), { lo: ["1", "1"], eth0: ["1234", "2"], wg0: ["7", "7"] }, v6))).toContain("wg0");
    expect(ownNetwork(probe(DEFAULT("eth0"), { lo: ["1", "1"], eth0: ["1234", "2"] }, v6.split("\n")[1]))).toBeUndefined();
  });

  test("what cannot be read is a refusal: the check fails closed", () => {
    expect(ownNetwork(probe(null, { eth0: ["1234", "2"] }))).toBe("/proc/net/route cannot be read");
    expect(ownNetwork(probe("", null))).toBe("/sys/class/net cannot be read");
    expect(ownNetwork(probe(DEFAULT("eth0"), { lo: ["1", "1"], eth0: null }))).toBe("/sys/class/net/eth0 cannot be read");
  });

  test("bindRefusal: loopback always may; another address only in a container with a network of its own", () => {
    const any = { host: "0.0.0.0", port: 9222 };
    expect(bindRefusal({ host: "127.0.0.1", port: 9222 }, { container: false, network: () => "x" })).toBeUndefined();
    expect(bindRefusal(any, { container: true, network: () => undefined })).toBeUndefined();
    expect(bindRefusal(any, { container: false, network: () => undefined })).toContain("outside a container it listens on 127.0.0.1 only. Set SAP_CHROME_INSPECT=9222.");
    const host = bindRefusal(any, { container: true, network: () => "its network link enp3s0 is one of the machine's own, not a veth pair: it shares the machine's network, as with --network host" });
    expect(host).toContain("SAP_CHROME_INSPECT=0.0.0.0:9222 would open the SAP window to other machines: this container has no network of its own");
    expect(host).toContain("so -p does not limit the port. Set SAP_CHROME_INSPECT=9222, which listens on this machine's own 127.0.0.1.");
  });

  test("the real check reads /proc and /sys: on a Linux machine that is no container, it refuses", () => {
    if (process.platform === "linux" && !inContainer()) expect(ownNetwork()).toBeDefined();
    if (process.platform !== "linux") expect(ownNetwork()).toBe("/proc/net/route cannot be read");
  });
});

describe("who may connect", () => {
  // /proc/net/route and /proc/net/ipv6_route as Linux writes them, inside a container on Docker's default bridge.
  const ROUTE = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\neth0\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\neth0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n";
  const ROUTE6 = "00000000000000000000000000000000 00 00000000000000000000000000000000 00 fd000000000000000000000000000001 00000400 00000001 00000000 00000003 eth0\nfd000000000000000000000000000000 40 00000000000000000000000000000000 00 00000000000000000000000000000000 00000100 00000001 00000000 00000001 eth0\n";
  const gateways = defaultGateways(ROUTE, ROUTE6);
  const nic = (address: string, cidr: string, family: "IPv4" | "IPv6", internal = false) => ({ address, cidr, family, internal, netmask: "", mac: "", scopeid: 0 }) as NetworkInterfaceInfo;
  const nets = { lo: [nic("127.0.0.1", "127.0.0.1/8", "IPv4", true)], eth0: [nic("172.17.0.2", "172.17.0.2/16", "IPv4"), nic("fd00::2", "fd00::2/64", "IPv6")] };

  test("the default routes' gateways are read from /proc", () => {
    expect(gateways).toEqual(["172.17.0.1", "fd00:0000:0000:0000:0000:0000:0000:0001"]);
    expect(defaultGateways("", "")).toEqual([]);
  });

  test("loopback and the gateway, where Docker's published port arrives, are let in", () => {
    for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "172.17.0.1", "::ffff:172.17.0.1", "fd00::1"]) expect([peer, peerRefused(peer, nets, gateways)]).toEqual([peer, false]);
  });

  test("another container of the same network is refused", () => {
    for (const peer of ["172.17.0.3", "::ffff:172.17.0.9", "fd00::3"]) expect([peer, peerRefused(peer, nets, gateways)]).toEqual([peer, true]);
  });

  test("a peer from outside the container's networks (Docker Desktop's forwarder) is let in; what is no address is refused", () => {
    expect(peerRefused("192.168.65.1", nets, gateways)).toBe(false);
    expect(peerRefused("", nets, gateways)).toBe(true);
    expect(peerRefused("not-an-ip", nets, gateways)).toBe(true);
  });
});

/** A "Chrome": a TCP server that answers each line with "chrome:" and the line. */
async function lineServer(): Promise<{ port: number; server: Server }> {
  const server = createServer((s) => s.on("data", (d) => s.write(`chrome:${d}`)));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as { port: number }).port, server };
}
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
/** What a client gets: the answer, "closed" (taken, then dropped: macOS and Windows reset the connection), or "refused" (nothing listens). */
function ask(port: number, line: string): Promise<string> {
  return new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    let got = "";
    s.on("data", (d) => {
      got += d;
      s.end();
    });
    s.on("error", (e: NodeJS.ErrnoException) => resolve(e.code === "ECONNREFUSED" ? "refused" : got || "closed"));
    s.on("close", () => resolve(got || "closed"));
    s.write(line);
  });
}

describe("the relay", () => {
  test("relays to the window's port, and follows it when the window starts again", async () => {
    const a = await lineServer();
    const b = await lineServer();
    const port = await freePort();
    let target = a.port;
    try {
      const status = await startInspect({ SAP_CHROME_INSPECT: String(port) }, () => target);
      expect(status).toEqual({ address: { host: "127.0.0.1", port }, listening: true });
      expect(await ask(port, "one")).toBe("chrome:one");
      target = b.port;
      expect(await ask(port, "two")).toBe("chrome:two");
      // A later start only points it at a new target.
      await startInspect({ SAP_CHROME_INSPECT: String(port) }, () => a.port);
      expect(await ask(port, "three")).toBe("chrome:three");
      expect(inspectStatus()?.listening).toBe(true);
    } finally {
      a.server.close();
      b.server.close();
    }
  });

  test("an error after the start does not end the process; the relay goes on", async () => {
    const a = await lineServer();
    const port = await freePort();
    const listen = Server.prototype.listen;
    let made: Server | undefined;
    Server.prototype.listen = function (this: Server, ...args: unknown[]) {
      made = this;
      return (listen as (...x: unknown[]) => Server).apply(this, args);
    } as typeof listen;
    try {
      await startInspect({ SAP_CHROME_INSPECT: String(port) }, () => a.port);
    } finally {
      Server.prototype.listen = listen;
    }
    try {
      for (let i = 0; i < 2; i++) expect(() => made!.emit("error", Object.assign(new Error("accept EMFILE"), { code: "EMFILE" }))).not.toThrow();
      expect(inspectStatus()).toEqual({ address: { host: "127.0.0.1", port }, listening: true });
      expect(await ask(port, "on")).toBe("chrome:on");
    } finally {
      a.server.close();
    }
  });

  test("no window yet: the connection is closed", async () => {
    const port = await freePort();
    await startInspect({ SAP_CHROME_INSPECT: String(port) }, () => undefined);
    expect(await ask(port, "x")).toBe("closed");
  });

  test("a container on the machine's network (--network host): 0.0.0.0 is refused and nothing listens; 127.0.0.1 still works", async () => {
    const port = await freePort();
    const hostNet = { container: true, network: () => "its network link enp3s0 is one of the machine's own, not a veth pair: it shares the machine's network, as with --network host" };
    const status = await startInspect({ SAP_CHROME_INSPECT: `0.0.0.0:${port}` }, () => 1, hostNet);
    expect(status?.listening).toBe(false);
    expect(status?.error).toContain("this container has no network of its own");
    expect(inspectStatus()?.error).toBe(status?.error);
    expect(await ask(port, "x")).toBe("refused");
    const a = await lineServer();
    try {
      expect((await startInspect({ SAP_CHROME_INSPECT: String(port) }, () => a.port, hostNet))?.listening).toBe(true);
      expect(await ask(port, "y")).toBe("chrome:y");
    } finally {
      a.server.close();
    }
  });

  test("a listening relay closes when a later start is refused", async () => {
    const port = await freePort();
    expect((await startInspect({ SAP_CHROME_INSPECT: `0.0.0.0:${port}` }, () => 1, { container: true, network: () => undefined }))?.listening).toBe(true);
    expect((await startInspect({ SAP_CHROME_INSPECT: `0.0.0.0:${port}` }, () => 1, { container: true, network: () => "no" }))?.listening).toBe(false);
    expect(await ask(port, "x")).toBe("refused");
  });

  test("an address beyond 127.0.0.1 is refused outside a container, and nothing listens", async () => {
    const port = await freePort();
    const status = await startInspect({ SAP_CHROME_INSPECT: `0.0.0.0:${port}` }, () => 1, { container: false });
    expect(status?.listening).toBe(false);
    expect(status?.error).toContain("outside a container it listens on 127.0.0.1 only");
    expect(status?.error).toContain(`Set SAP_CHROME_INSPECT=${port}`);
    expect(await ask(port, "x")).toBe("refused");
  });

  test("a port in use is said, not thrown; a later start tries again", async () => {
    const busy = await lineServer();
    try {
      const status = await startInspect({ SAP_CHROME_INSPECT: String(busy.port) }, () => 1);
      expect(status?.listening).toBe(false);
      expect(status?.inUse).toBe(true);
      expect(status?.error).toContain("is in use");
    } finally {
      await new Promise<void>((r) => busy.server.close(() => r()));
    }
    const again = await startInspect({ SAP_CHROME_INSPECT: String(busy.port) }, () => 1);
    expect(again?.listening).toBe(true);
  });

  test("a wrong value is said in the status; unset starts nothing", async () => {
    expect((await startInspect({ SAP_CHROME_INSPECT: "x" }, () => 1))?.error).toContain("SAP_CHROME_INSPECT must be");
    expect(await startInspect({}, () => 1)).toBeUndefined();
  });

  test("stopping closes the connections through it", async () => {
    const a = await lineServer();
    const port = await freePort();
    try {
      await startInspect({ SAP_CHROME_INSPECT: String(port) }, () => a.port);
      const s = connect(port, "127.0.0.1");
      s.on("error", () => {}); // a reset, on macOS and Windows
      const closed = new Promise<void>((r) => s.on("close", () => r()));
      await new Promise<void>((r) => s.on("connect", () => r()));
      await stopInspect();
      await closed;
      expect(await ask(port, "x")).toBe("refused");
    } finally {
      a.server.close();
    }
  });
});

describe("SAP_CHROME_HEADLESS", () => {
  test("on adds --headless and a desktop-sized window before the user's own switches; off or unset adds nothing", () => {
    expect(chromeHeadless({})).toBe(false);
    for (const v of ["on", "true", "1", "ON"]) expect(chromeHeadless({ SAP_CHROME_HEADLESS: v })).toBe(true);
    for (const v of ["off", "false", "0", ""]) expect(chromeHeadless({ SAP_CHROME_HEADLESS: v })).toBe(false);
    expect(() => chromeHeadless({ SAP_CHROME_HEADLESS: "yes" })).toThrow('SAP_CHROME_HEADLESS must be on or off (got "yes")');
    expect(chromeArgs({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_ARGS: "--lang=de" }, "/p", "u", "linux")).toEqual(["--user-data-dir=/p", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--headless", "--window-size=1440,900", "--lang=de", "u"]);
    expect(chromeArgs({}, "/p", "u")).not.toContain("--headless");
  });

  test("doctor says how to log on in a headless window, and that nobody can without SAP_CHROME_INSPECT", () => {
    expect(headlessLogonCheck({})).toBeUndefined();
    const without = headlessLogonCheck({ SAP_CHROME_HEADLESS: "on" });
    expect(without?.ok).toBe(false);
    expect(without?.detail).toContain("SAP_CHROME_INSPECT is not set: nobody can log on in it");
    expect(without?.fix).toContain("-e SAP_CHROME_INSPECT=0.0.0.0:9222 -p 127.0.0.1:9222:9222");
    const withPort = headlessLogonCheck({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" }, { container: true, network: () => undefined });
    expect(withPort?.ok).toBe(true);
    expect(withPort?.detail).toContain("chrome://inspect");
    expect(withPort?.detail).toContain("localhost:9222");
    expect(headlessLogonCheck({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "nope" })?.ok).toBe(false);
  });

  test("doctor says why 0.0.0.0 is refused with --network host, and what to set instead", () => {
    const c = headlessLogonCheck({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" }, { container: true, network: () => "its network link enp3s0 is one of the machine's own, not a veth pair: it shares the machine's network, as with --network host" });
    expect(c?.ok).toBe(false);
    expect(c?.detail).toContain("this container has no network of its own");
    expect(c?.detail).toContain("--network host");
    expect(c?.fix).toBe("Set SAP_CHROME_INSPECT=9222, which listens on this machine's own 127.0.0.1.");
    expect(headlessLogonCheck({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "9222" }, { container: true, network: () => "anything" })?.ok).toBe(true);
  });

  test("with no SAP window connected there is no hint", () => {
    expect(noSessionHint({ SAP_CHROME_HEADLESS: "on" })).toBeUndefined();
  });
});

describe("SAP_CHROME_CDP by a host name", () => {
  const to = (address: string) => async () => address;
  test("an http or ws endpoint named by a host name is asked at its address: Chrome refuses other Host headers", async () => {
    expect(await chromeAddress("http://host.docker.internal:9222", to("192.168.65.254"))).toBe("http://192.168.65.254:9222");
    expect(await chromeAddress("http://sap-browser:9222/", to("172.18.0.2"))).toBe("http://172.18.0.2:9222/");
    expect(await chromeAddress("ws://host.docker.internal:9222/devtools/browser/abc", to("10.0.0.2"))).toBe("ws://10.0.0.2:9222/devtools/browser/abc");
    expect(await chromeAddress("http://v6host:9222", to("fd00::5"))).toBe("http://[fd00::5]:9222");
  });

  test("a query or a fragment after the port is kept whole", async () => {
    expect(await chromeAddress("http://name:9222?x=1", to("10.0.0.2"))).toBe("http://10.0.0.2:9222/?x=1");
    expect(await chromeAddress("http://name:9222#frag", to("10.0.0.2"))).toBe("http://10.0.0.2:9222/#frag");
    expect(await chromeAddress("ws://name:9222/devtools/browser/x?y=2", to("10.0.0.2"))).toBe("ws://10.0.0.2:9222/devtools/browser/x?y=2");
  });

  test("an address, localhost, https and wss are left as they are", async () => {
    const never = async (): Promise<string> => {
      throw new Error("looked up");
    };
    for (const url of ["http://127.0.0.1:9222", "http://localhost:9222", "ws://[::1]:9222/devtools/browser/x", "https://browser.example.com", "wss://browser.example.com/x"])
      expect(await chromeAddress(url, never)).toBe(url);
  });

  test("a name that does not resolve: the error says what to do in Docker on Linux", async () => {
    const fails = async (): Promise<string> => {
      throw new Error("ENOTFOUND");
    };
    const e = await chromeAddress("http://host.docker.internal:9222", fails).catch((x: Error) => x.message);
    expect(e).toContain("SAP_CHROME_CDP names host.docker.internal, which does not resolve here.");
    expect(e).toContain("On Linux, where Docker does not define that name and Chrome listens on 127.0.0.1 only, start the container with --network host and use http://127.0.0.1:<port> instead.");
    expect(await chromeAddress("http://other:9222", fails).catch((x: Error) => x.message)).toBe("SAP_CHROME_CDP names other, which does not resolve here.");
  });

  // This machine's own address, where no Chrome listens: as a container finds the host's Chrome bound to 127.0.0.1.
  const own = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === "IPv4")?.address;
  test.skipIf(!own)("nothing answers at an address other than 127.0.0.1: the error says that Chrome listens on its own 127.0.0.1 only", async () => {
    const e = await chromeTabs({ SAP_CHROME_CDP: `http://${own}:1` }).catch((x: Error) => x.message);
    expect(e).toContain(`No Chrome answers at SAP_CHROME_CDP=http://${own}:1`);
    expect(e).toContain("Chrome's DevTools port listens on 127.0.0.1 of its own machine only");
    expect(e).toContain("--network host and http://127.0.0.1:<port>");
  }, 20_000);
});
