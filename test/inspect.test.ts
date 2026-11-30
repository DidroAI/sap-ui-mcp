/**
 * SAP_CHROME_INSPECT: the relay that lets the user's own Chrome show a
 * headless SAP window in chrome://inspect (src/browser/inspect.ts). It must
 * never open the window to another machine: 127.0.0.1 unless named, another
 * address only inside a container, and there never to other containers of the
 * same network. Also SAP_CHROME_HEADLESS and SAP_CHROME_CDP by a host name
 * (Chrome refuses a Host header that is not an IP address or localhost).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, connect, type Server } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { chromeAddress, chromeTabs, headlessLogonCheck, noSessionHint } from "../src/browser/chrome.js";
import { defaultGateways, inContainer, inspectAddress, inspectStatus, isLoopback, peerRefused, startInspect, stopInspect } from "../src/browser/inspect.js";
import { chromeArgs, chromeHeadless } from "../src/browser/launch.js";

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

  test("no window yet: the connection is closed", async () => {
    const port = await freePort();
    await startInspect({ SAP_CHROME_INSPECT: String(port) }, () => undefined);
    expect(await ask(port, "x")).toBe("closed");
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
    expect(chromeArgs({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_ARGS: "--lang=de" }, "/p", "u")).toEqual(["--user-data-dir=/p", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--headless", "--window-size=1440,900", "--lang=de", "u"]);
    expect(chromeArgs({}, "/p", "u")).not.toContain("--headless");
  });

  test("doctor says how to log on in a headless window, and that nobody can without SAP_CHROME_INSPECT", () => {
    expect(headlessLogonCheck({})).toBeUndefined();
    const without = headlessLogonCheck({ SAP_CHROME_HEADLESS: "on" });
    expect(without?.ok).toBe(false);
    expect(without?.detail).toContain("SAP_CHROME_INSPECT is not set: nobody can log on in it");
    expect(without?.fix).toContain("-e SAP_CHROME_INSPECT=0.0.0.0:9222 -p 127.0.0.1:9222:9222");
    const withPort = headlessLogonCheck({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" });
    expect(withPort?.ok).toBe(true);
    expect(withPort?.detail).toContain("chrome://inspect");
    expect(withPort?.detail).toContain("localhost:9222");
    expect(headlessLogonCheck({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "nope" })?.ok).toBe(false);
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
    expect(e).toContain("--add-host=host.docker.internal:host-gateway");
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
