/**
 * serve --http (src/mcp/http.ts): the server over Streamable HTTP for clients that take a URL (Joule Work Desktop).
 * The host check, the bearer token, the session replaced by a new initialize, and the guard unchanged.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { bearerOk, httpPort, httpToken, localHost, mcpHttpHandler } from "../../src/mcp/http.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const TOKEN = "t".repeat(32);
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c().catch(() => {});
});

/** The server over HTTP on a free port, one session whose okcode /nZPOST commits. */
async function serve(env: Record<string, string> = {}) {
  const surface = new FakeSurface("webgui");
  surface.add({ id: "s1", system: "ABA", client: "800", transaction: "SMEN" }, { assess: (a) => (a.do === "okcode" && a.value === "/nZPOST" ? { risk: "commit", reason: "ZPOST posts" } : { risk: "navigate", reason: a.do }) });
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surface], pollMs: 5 });
  const http: Server = createHttpServer();
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as AddressInfo).port;
  const handler = mcpHttpHandler(server, TOKEN, port);
  http.on("request", (req, res) => void handler(req, res));
  closers.push(() => new Promise((r) => http.close(r)), () => server.close());
  return { port, url: `http://127.0.0.1:${port}/mcp`, surface };
}

async function connect(url: string, token = TOKEN) {
  const client = new Client({ name: "joule-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  closers.push(() => client.close());
  return client;
}

const text = (r: unknown) => (r as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } } };
const post = (url: string, headers: Record<string, string>) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(initialize) });

describe("serve --http", () => {
  test("a client with the token lists the tools and reads the session", async () => {
    const { url } = await serve();
    const client = await connect(url);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("sap_look");
    expect(names).toContain("sap_act");
    expect(text(await client.callTool({ name: "sap_sessions", arguments: {} }))).toContain("ABA");
  });

  test("without the token, or with another, the request is refused with 401 and says what to send", async () => {
    const { url } = await serve();
    for (const auth of [undefined, "Bearer wrong", `Basic ${TOKEN}`, `Bearer ${TOKEN}x`]) {
      const r = await post(url, auth ? { authorization: auth } : {});
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toContain("Bearer");
      expect(await r.text()).toContain("Authorization: Bearer");
    }
    await expect(connect(url, "nope".repeat(8))).rejects.toThrow();
  });

  test("a Host that is not this machine is refused, even with the token (DNS rebinding)", async () => {
    const { port } = await serve();
    // fetch sets Host from the URL; node:http lets the test send another.
    const status = await new Promise<number>((resolve, reject) => {
      const req = require("node:http").request(
        { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { host: `evil.example:${port}`, authorization: `Bearer ${TOKEN}`, "content-type": "application/json" } },
        (res: { statusCode: number; resume(): void }) => (res.resume(), resolve(res.statusCode)),
      );
      req.on("error", reject);
      req.end(JSON.stringify(initialize));
    });
    expect(status).toBe(403);
  });

  test("another path is 404; a body that is not JSON is 400", async () => {
    const { port, url } = await serve();
    expect((await post(`http://127.0.0.1:${port}/other`, { authorization: `Bearer ${TOKEN}` })).status).toBe(404);
    const r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: "{not json" });
    expect(r.status).toBe(400);
  });

  test("a client that starts again gets a new session; the old session id is refused", async () => {
    const { url } = await serve();
    const first = await connect(url);
    await first.listTools();
    const second = await connect(url);
    expect((await second.listTools()).tools.length).toBeGreaterThan(0);
    await expect(first.listTools()).rejects.toThrow();
  });

  test("SAP_WRITE=off refuses a commit over HTTP as on stdio", async () => {
    const { url, surface } = await serve({ SAP_WRITE: "off" });
    const client = await connect(url);
    const r = (await client.callTool({ name: "sap_act", arguments: { do: "okcode", value: "/nZPOST" } })) as { isError?: boolean };
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/SAP_WRITE=off|refused/i);
    expect(surface.log.some((l) => l.op === "act")).toBe(false);
  });
});

describe("helpers", () => {
  test("localHost takes this machine on the port only", () => {
    expect(localHost("127.0.0.1:39017", 39017)).toBe(true);
    expect(localHost("LOCALHOST:39017", 39017)).toBe(true);
    expect(localHost("[::1]:39017", 39017)).toBe(true);
    for (const h of [undefined, "127.0.0.1", "127.0.0.1:80", "evil.example:39017", "127.0.0.1.evil.example:39017"]) expect(localHost(h, 39017)).toBe(false);
  });

  test("bearerOk", () => {
    expect(bearerOk(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerOk(`bearer  ${TOKEN} `, TOKEN)).toBe(true);
    for (const h of [undefined, "", TOKEN, `Bearer ${TOKEN.slice(1)}`, `Bearer ${TOKEN} extra`]) expect(bearerOk(h, TOKEN)).toBe(false);
  });

  test("httpPort: --port, SAP_HTTP_PORT, the default; refuses what is no port", () => {
    expect(httpPort({})).toBe(39017);
    expect(httpPort({ SAP_HTTP_PORT: "4000" })).toBe(4000);
    expect(httpPort({ SAP_HTTP_PORT: "4000" }, "5000")).toBe(5000);
    for (const p of ["0", "70000", "abc", "1.5"]) expect(() => httpPort({}, p)).toThrow(/port/);
  });

  test("httpToken: made once, kept readable by the user only; SAP_HTTP_TOKEN wins and must be long", () => {
    const home = mkdtempSync(join(tmpdir(), "sap-http-"));
    const env = { XDG_STATE_HOME: home, LOCALAPPDATA: home };
    const a = httpToken(env);
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(httpToken(env)).toBe(a);
    const file = process.platform === "darwin" ? undefined : join(home, "sap-ui-automation", "http-token");
    if (file) {
      expect(readFileSync(file, "utf8").trim()).toBe(a);
      if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
    }
    expect(httpToken({ ...env, SAP_HTTP_TOKEN: TOKEN })).toBe(TOKEN);
    expect(() => httpToken({ ...env, SAP_HTTP_TOKEN: "short" })).toThrow(/16/);
  });
});
